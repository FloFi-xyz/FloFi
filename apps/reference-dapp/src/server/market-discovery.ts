// SPDX-License-Identifier: AGPL-3.0-only
/**
 * CG-002 — Market Discovery over CoinGecko's onchain data (`server/coingecko-onchain.ts`: its key, plan, caching, request sharing, retries,
 * pauses and stale answers are reused unchanged). Informational only: it finds pools and tokens for the caller's criteria; it proposes no
 * trade, imposes no threshold and is read by no quote, simulation, review, signature or execution. No route, chat or MCP tool calls it yet.
 *
 * Modes (Solana Mainnet first; any network of the provider's registry):
 * - `trending`: trending pools (`trending_pools`), `new`: pools created in the past 48 hours (`new_pools`), `search`: pools matching a pool
 *   address, token name, symbol or address (`search/pools`). Criteria and order, when given, are applied here to the pages read: the result
 *   says so (`LOCAL_SAMPLE`, never comprehensive).
 * - `screen`: on a paid plan, CoinGecko's own megafilter applies the criteria and order it supports across the network's pools; whatever it
 *   does not support (market cap, volume or price change over other windows, keeping unstated figures, some orders) is applied here and
 *   named in `coverage.appliedLocally`. Every criterion is checked again here on what CoinGecko returned. On the Demo plan, or when
 *   CoinGecko refuses or fails the megafilter, trending, new and most traded pools are read and filtered here instead (`LOCAL_SAMPLE`), and the result
 *   says why (`providerFiltering`).
 *
 * Outcomes are distinct: `OK` (pools found), `EMPTY` (sources answered, nothing met the criteria), `UNSUPPORTED` (the request itself: network,
 * criteria, order, pages, query) and `UNAVAILABLE` (no source answered: not configured, plan, refusal, failure). Pools of one answer that
 * failed while others answered are reported (`degraded`) and the result is never comprehensive then.
 */
import {
  activeCriteria, applyCriteria, discoveryCriteria, discoverySort, mergePools, sortPools, tokensOf, type DiscoveryCriteria, type DiscoveryCriterion,
  type DiscoveryCoverage, type DiscoveryMode, type DiscoveryResult, type DiscoverySort, type DiscoverySourceKind, type DiscoverySourceReport,
} from '../domain/market-discovery';
import { marketProviders } from '../domain/market-provider';
import { marketData } from './market-data';
import { POOLS_PER_PAGE, onchainNetwork, type OnchainNetwork, type OnchainPoolPage, type TrendingDuration } from '../domain/onchain-market';
import {
  SEARCH_QUERY_MAX, type CoinGeckoOnchainProvider, type MegafilterQuery, type MegafilterRange, type MegafilterSort,
  type OnchainRead, type OnchainUnavailableReason,
} from './coingecko-onchain';

export const DISCOVERY_MAX_PAGES = 5;
export const DISCOVERY_DEFAULT_LIMIT = 20;
export const DISCOVERY_MAX_LIMIT = 100;

export type DiscoveryRequest = {
  readonly chain: string; readonly criteria?: DiscoveryCriteria; readonly sort?: DiscoverySort;
  /** Pages read from each source (default 1, at most 5; 20 pools a page). */
  readonly pages?: number;
  /** Pools returned at most (default 20, at most 100). */
  readonly limit?: number;
};
export type DiscoveryRead =
  | { readonly kind: 'OK' | 'EMPTY'; readonly result: DiscoveryResult }
  | { readonly kind: 'UNSUPPORTED'; readonly reason: 'UNSUPPORTED_NETWORK' | 'INVALID_CRITERIA' | 'INVALID_SORT' | 'INVALID_PARAMETER' }
  | {
    readonly kind: 'UNAVAILABLE'; readonly reason: OnchainUnavailableReason | 'NOT_FOUND'; readonly status: number | null;
    readonly retryAfterMs: number | null; readonly sources: readonly DiscoverySourceReport[];
  };

type Read = { readonly source: DiscoverySourceKind; readonly page: number; readonly read: () => Promise<OnchainRead<OnchainPoolPage>> };
type Collected = {
  readonly reports: DiscoverySourceReport[];
  readonly lists: { source: DiscoverySourceKind; page: number; retrievedAt: number; stale: boolean; pools: OnchainPoolPage['pools']; full: boolean }[];
  readonly failures: { reason: OnchainUnavailableReason | 'NOT_FOUND'; status: number | null; retryAfterMs: number | null }[];
  unsupported: boolean;
};
type Validated = { network: OnchainNetwork; criteria: DiscoveryCriteria; sort: DiscoverySort | undefined; pages: number; limit: number };

const PRICE_CHANGE_DURATIONS: Readonly<Partial<Record<string, TrendingDuration>>> = { m5: '5m', h1: '1h', h6: '6h', h24: '24h' };

function validate(request: DiscoveryRequest): Validated | Extract<DiscoveryRead, { kind: 'UNSUPPORTED' }> {
  const network = onchainNetwork(request?.chain);
  if (!network) return { kind: 'UNSUPPORTED', reason: 'UNSUPPORTED_NETWORK' };
  const criteria = discoveryCriteria(request.criteria);
  if (!criteria) return { kind: 'UNSUPPORTED', reason: 'INVALID_CRITERIA' };
  const sort = discoverySort(request.sort);
  if (sort === null) return { kind: 'UNSUPPORTED', reason: 'INVALID_SORT' };
  const pages = request.pages ?? 1, limit = request.limit ?? DISCOVERY_DEFAULT_LIMIT;
  if (!Number.isInteger(pages) || pages < 1 || pages > DISCOVERY_MAX_PAGES || !Number.isInteger(limit) || limit < 1 || limit > DISCOVERY_MAX_LIMIT)
    return { kind: 'UNSUPPORTED', reason: 'INVALID_PARAMETER' };
  return { network, criteria, sort, pages, limit };
}
const pageNumbers = (pages: number) => Array.from({ length: pages }, (_, index) => index + 1);

async function collect(reads: readonly Read[]): Promise<Collected> {
  const answers = await Promise.all(reads.map(read => read.read()));
  const collected: Collected = { reports: [], lists: [], failures: [], unsupported: false };
  answers.forEach((answer, index) => {
    const { source, page } = reads[index]!;
    const by = answer.kind !== 'UNSUPPORTED' && answer.source && answer.source.provider !== 'coingecko' ? { provider: answer.source.provider } : {};
    const empty = { source, page, ...by, retrievedAt: null, stale: false, pools: 0, omitted: 0 };
    if (answer.kind === 'OK') {
      collected.reports.push({ source, page, ...by, outcome: 'OK', reason: answer.staleReason, status: null, retrievedAt: answer.retrievedAt, stale: answer.stale,
        pools: answer.data.pools.length, omitted: answer.data.omitted });
      collected.lists.push({ source, page, retrievedAt: Date.parse(answer.retrievedAt), stale: answer.stale, pools: answer.data.pools,
        full: answer.data.pools.length + answer.data.omitted >= POOLS_PER_PAGE });
    } else if (answer.kind === 'NOT_FOUND') {
      collected.reports.push({ ...empty, outcome: 'NOT_FOUND', reason: 'NOT_FOUND', status: 404 });
      collected.failures.push({ reason: 'NOT_FOUND', status: 404, retryAfterMs: null });
    } else if (answer.kind === 'UNAVAILABLE') {
      collected.reports.push({ ...empty, outcome: 'UNAVAILABLE', reason: answer.reason, status: answer.status });
      collected.failures.push({ reason: answer.reason, status: answer.status, retryAfterMs: answer.retryAfterMs });
    } else collected.unsupported = true;
  });
  return collected;
}

/** Whether each source's last page read was full (more pools may exist). */
const morePages = (collected: Collected) => [...new Set(collected.lists.map(list => list.source))].some(source => {
  const last = collected.lists.filter(list => list.source === source).sort((a, b) => b.page - a.page)[0];
  return Boolean(last?.full);
});

function finish(mode: DiscoveryMode, valid: Validated, collected: Collected, coverage: Omit<DiscoveryCoverage, 'morePages' | 'comprehensive'> & {
  readonly comprehensive: boolean; readonly sortHere: boolean; readonly extraReports?: readonly DiscoverySourceReport[];
}): DiscoveryRead {
  const reports = [...coverage.extraReports ?? [], ...collected.reports];
  if (collected.unsupported) return { kind: 'UNSUPPORTED', reason: 'INVALID_PARAMETER' };
  if (!collected.lists.length) {
    const failure = collected.failures.find(item => item.reason !== 'NOT_FOUND') ?? collected.failures[0]
      ?? { reason: 'INVALID_RESPONSE' as const, status: null, retryAfterMs: null };
    return { kind: 'UNAVAILABLE', ...failure, sources: reports };
  }
  const merged = mergePools([...collected.lists].sort((a, b) => a.page - b.page));
  const filtered = applyCriteria(merged, valid.criteria);
  const ordered = coverage.sortHere && valid.sort ? sortPools(filtered.pools, valid.sort) : filtered.pools;
  const pools = ordered.slice(0, valid.limit);
  // A refused or failed megafilter that was replaced by a local sample is explained by `providerFiltering`, not counted as degraded.
  const degraded = collected.failures.length > 0, providers = marketProviders(collected.reports.filter(report => report.outcome === 'OK').map(report => report.provider ?? 'coingecko'));
  const result: DiscoveryResult = {
    mode, chain: valid.network.chain, network: valid.network.network, pools, tokens: tokensOf(pools),
    coverage: { kind: coverage.kind, comprehensive: coverage.comprehensive && !degraded, appliedLocally: coverage.appliedLocally,
      providerFiltering: coverage.providerFiltering, morePages: morePages(collected) },
    counts: { scanned: merged.length, matched: filtered.pools.length, returned: pools.length, excludedByCriteria: filtered.excludedByCriteria,
      excludedForUnstated: filtered.excludedForUnstated },
    sources: reports, ...providers.length > 1 || providers[0] !== 'coingecko' ? { providers } : {}, retrievedAt: new Date(Math.min(...collected.lists.map(list => list.retrievedAt))).toISOString(),
    stale: collected.lists.some(list => list.stale), degraded,
  };
  return { kind: pools.length ? 'OK' : 'EMPTY', result };
}
/** A list read here: criteria and order (when given) are applied to the pages read only. */
function listed(mode: DiscoveryMode, valid: Validated, collected: Collected): DiscoveryRead {
  const appliedLocally: (DiscoveryCriterion | 'sort')[] = [...activeCriteria(valid.criteria), ...valid.sort ? ['sort' as const] : []];
  return finish(mode, valid, collected, { kind: appliedLocally.length ? 'LOCAL_SAMPLE' : 'UNFILTERED_LIST', comprehensive: false, appliedLocally,
    providerFiltering: 'NOT_APPLICABLE', sortHere: true });
}

/**
 * The megafilter query for these criteria and order, and what it cannot express (applied here). With `keepUnstated`, nothing is sent: how
 * CoinGecko treats an unstated figure is not documented, so every criterion is applied here.
 */
export function megafilterPlan(criteria: DiscoveryCriteria, sort: DiscoverySort | undefined): { query: MegafilterQuery; appliedLocally: (DiscoveryCriterion | 'sort')[] } {
  const ranges: Partial<Record<MegafilterRange, number>> = {}, appliedLocally: (DiscoveryCriterion | 'sort')[] = [];
  let priceChangeDuration: TrendingDuration | undefined;
  const send = (prefix: string, range: { min?: number; max?: number }) => {
    if (range.min !== undefined) ranges[`${prefix}_min` as MegafilterRange] = range.min;
    if (range.max !== undefined) ranges[`${prefix}_max` as MegafilterRange] = range.max;
  };
  for (const name of activeCriteria(criteria)) {
    const range = criteria[name]!, window = 'window' in range ? range.window ?? 'h24' : 'h24';
    if (criteria.keepUnstated) appliedLocally.push(name);
    else if (name === 'liquidityUsd') send('reserve_in_usd', range);
    else if (name === 'fdvUsd') send('fdv_usd', range);
    else if (name === 'poolAgeHours') send('pool_created_hour', range);
    else if (name === 'volumeUsd' && window === 'h24') send('h24_volume_usd', range);
    else if (name === 'priceChangePercentage' && PRICE_CHANGE_DURATIONS[window]) {
      send('price_change_percentage', range);
      priceChangeDuration = PRICE_CHANGE_DURATIONS[window];
    } else appliedLocally.push(name);
  }
  let order: MegafilterSort | undefined;
  if (sort) {
    const direction = sort.direction ?? 'desc', window = sort.window ?? 'h24';
    order = sort.by === 'liquidityUsd' ? `reserve_in_usd_${direction}` : sort.by === 'fdvUsd' ? `fdv_usd_${direction}`
      : sort.by === 'volumeUsd' && window === 'h24' ? `h24_volume_usd_${direction}`
        : sort.by === 'priceChangePercentage' && PRICE_CHANGE_DURATIONS[window] ? `${window as 'm5' | 'h1' | 'h6' | 'h24'}_price_change_percentage_${direction}`
          : sort.by === 'poolCreatedAt' && direction === 'desc' ? 'pool_created_at_desc' : undefined;
    if (!order) appliedLocally.push('sort');
  }
  return { query: { ...order ? { sort: order } : {}, ...Object.keys(ranges).length ? { ranges } : {}, ...priceChangeDuration ? { priceChangeDuration } : {} },
    appliedLocally };
}

export function createMarketDiscovery({ provider = marketData }: { provider?: CoinGeckoOnchainProvider } = {}) {
  const trendingReads = (valid: Validated, duration: TrendingDuration) => pageNumbers(valid.pages).map(page =>
    ({ source: 'trending' as const, page, read: () => provider.trendingPools({ chain: valid.network.chain, duration, page }) }));
  const topReads = (valid: Validated) => pageNumbers(valid.pages).map(page =>
    ({ source: 'top' as const, page, read: () => provider.topPools({ chain: valid.network.chain, page }) }));
  const newReads = (valid: Validated) => pageNumbers(valid.pages).map(page =>
    ({ source: 'new' as const, page, read: () => provider.newPools({ chain: valid.network.chain, page }) }));

  return {
    /** Trending pools (CoinGecko's ranking over `duration`, default 24h), optionally filtered and ordered here. */
    async trending(request: DiscoveryRequest & { readonly duration?: TrendingDuration }): Promise<DiscoveryRead> {
      const valid = validate(request);
      if ('kind' in valid) return valid;
      return listed('trending', valid, await collect(trendingReads(valid, request.duration ?? '24h')));
    },
    /** Pools created in the past 48 hours, newest first, optionally filtered and ordered here. */
    async newPools(request: DiscoveryRequest): Promise<DiscoveryRead> {
      const valid = validate(request);
      if ('kind' in valid) return valid;
      return listed('new', valid, await collect(newReads(valid)));
    },
    /** Pools matching a pool address, token name, symbol or address. A symbol can match several tokens: each stays its own identity. */
    async search(request: DiscoveryRequest & { readonly query: string }): Promise<DiscoveryRead> {
      const valid = validate(request);
      if ('kind' in valid) return valid;
      const query = typeof request.query === 'string' ? request.query.trim() : '';
      if (!query || query.length > SEARCH_QUERY_MAX) return { kind: 'UNSUPPORTED', reason: 'INVALID_PARAMETER' };
      return listed('search', valid, await collect(pageNumbers(valid.pages).map(page =>
        ({ source: 'search' as const, page, read: () => provider.searchPools({ chain: valid.network.chain, query, page }) }))));
    },
    /** The network's pools that meet the criteria, in the order asked: CoinGecko's megafilter where the plan allows it, else a local sample. */
    async screen(request: DiscoveryRequest): Promise<DiscoveryRead> {
      const valid = validate(request);
      if ('kind' in valid) return valid;
      let providerFiltering: DiscoveryCoverage['providerFiltering'] = 'PLAN_REQUIRED', extraReports: DiscoverySourceReport[] = [];
      if (provider.plan() === 'pro') {
        const plan = megafilterPlan(valid.criteria, valid.sort);
        const collected = await collect(pageNumbers(valid.pages).map(page =>
          ({ source: 'megafilter' as const, page, read: () => provider.megafilterPools({ chain: valid.network.chain, page, query: plan.query }) })));
        if (collected.unsupported) return { kind: 'UNSUPPORTED', reason: 'INVALID_PARAMETER' };
        if (collected.lists.length === collected.reports.length)
          return finish('screen', valid, collected, { kind: 'PROVIDER_FILTERED', comprehensive: plan.appliedLocally.length === 0,
            appliedLocally: plan.appliedLocally, providerFiltering: 'USED', sortHere: plan.appliedLocally.includes('sort') });
        providerFiltering = collected.failures.some(failure => failure.reason === 'PLAN_REQUIRED') ? 'PLAN_REQUIRED' : 'UNAVAILABLE';
        extraReports = collected.reports;
      }
      const collected = await collect([...trendingReads(valid, '24h'), ...newReads(valid), ...topReads(valid)]);
      const appliedLocally: (DiscoveryCriterion | 'sort')[] = [...activeCriteria(valid.criteria), ...valid.sort ? ['sort' as const] : []];
      return finish('screen', valid, collected, { kind: appliedLocally.length ? 'LOCAL_SAMPLE' : 'UNFILTERED_LIST', comprehensive: false,
        appliedLocally, providerFiltering, sortHere: true, extraReports });
    },
  };
}

export type MarketDiscovery = ReturnType<typeof createMarketDiscovery>;
export const marketDiscovery = createMarketDiscovery();
