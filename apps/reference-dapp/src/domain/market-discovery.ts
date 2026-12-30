// SPDX-License-Identifier: AGPL-3.0-only
/**
 * CG-002 — Market Discovery contracts and the rules that filter, sort and group discovered pools (`server/market-discovery.ts` reads them
 * from CoinGecko's onchain data). Informational only: discovery proposes nothing, decides nothing and gates nothing; every criterion is the
 * caller's, none is imposed. This module holds no key and no endpoint, so the browser may import it.
 *
 * - A pool keeps its own figures; a token is grouped by its canonical identity (network and exact address) and points at the pools it is
 *   in, never at a merged figure. Two tokens with the same symbol stay two tokens.
 * - A criterion over a figure CoinGecko did not state is not met (the pool is left out and counted), unless the caller keeps such pools:
 *   then the pool says which criteria it could not be checked against. A stated zero is a value like any other.
 * - Unset figures sort last whichever the direction.
 */
import type { MarketProvider } from './market-provider';
import { ONCHAIN_WINDOWS, type OnchainPool, type OnchainToken, type OnchainWindow } from './onchain-market';

export type DiscoveryMode = 'trending' | 'new' | 'search' | 'screen';
/** `top`: the most traded pools (CoinGecko's list, or the pairs of the network's own coin and dollar on DEX Screener). */
export type DiscoverySourceKind = 'trending' | 'new' | 'search' | 'top' | 'megafilter';
export type DiscoveryRange = { readonly min?: number; readonly max?: number };
export type DiscoveryCriteria = {
  readonly liquidityUsd?: DiscoveryRange; readonly fdvUsd?: DiscoveryRange; readonly marketCapUsd?: DiscoveryRange;
  /** Volume over a window (default `h24`). */
  readonly volumeUsd?: DiscoveryRange & { readonly window?: OnchainWindow };
  /** Price change percentage over a window (default `h24`). */
  readonly priceChangePercentage?: DiscoveryRange & { readonly window?: OnchainWindow };
  /** Pool age in hours, at the time CoinGecko produced the answer. */
  readonly poolAgeHours?: DiscoveryRange;
  /** Keep pools whose figure for a criterion is not stated (marked in `uncheckedCriteria`) instead of leaving them out. Default false. */
  readonly keepUnstated?: boolean;
};
export const DISCOVERY_CRITERIA = ['liquidityUsd', 'fdvUsd', 'marketCapUsd', 'volumeUsd', 'priceChangePercentage', 'poolAgeHours'] as const;
export type DiscoveryCriterion = (typeof DISCOVERY_CRITERIA)[number];
export const DISCOVERY_SORT_FIELDS = ['liquidityUsd', 'fdvUsd', 'marketCapUsd', 'volumeUsd', 'priceChangePercentage', 'poolCreatedAt'] as const;
export type DiscoverySortField = (typeof DISCOVERY_SORT_FIELDS)[number];
export type DiscoverySort = { readonly by: DiscoverySortField; readonly direction?: 'asc' | 'desc'; readonly window?: OnchainWindow };

export type DiscoveredPool = OnchainPool & {
  /** Which lists the pool came from. */
  readonly sources: readonly DiscoverySourceKind[];
  readonly ageHours: number | null;
  /** Criteria this pool could not be checked against because CoinGecko did not state the figure (only with `keepUnstated`). */
  readonly uncheckedCriteria: readonly DiscoveryCriterion[];
};
export type DiscoveredToken = {
  readonly token: OnchainToken;
  /** The returned pools this token is in, in result order, with its side of each pair. Figures stay on the pools. */
  readonly pools: readonly { readonly address: string; readonly role: 'base' | 'quote' }[];
};
export type DiscoverySourceReport = {
  readonly source: DiscoverySourceKind; readonly page: number;
  /** Who produced this page (absent: CoinGecko). */ readonly provider?: MarketProvider;
  readonly outcome: 'OK' | 'NOT_FOUND' | 'UNAVAILABLE';
  readonly reason: string | null; readonly status: number | null;
  readonly retrievedAt: string | null; readonly stale: boolean;
  /** Pools read from this page, and entries left out because they failed validation. */
  readonly pools: number; readonly omitted: number;
};
export type DiscoveryCoverage = {
  /**
   * `PROVIDER_FILTERED`: CoinGecko applied the criteria and order it supports across the network's pools (megafilter); any others are
   *   in `appliedLocally`, applied to the pages read.
   * `LOCAL_SAMPLE`: criteria or order were applied here, to the pages read only.
   * `UNFILTERED_LIST`: the list's pages as CoinGecko ranks them, with no criteria or order applied.
   */
  readonly kind: 'PROVIDER_FILTERED' | 'LOCAL_SAMPLE' | 'UNFILTERED_LIST';
  /** True only when CoinGecko applied every criterion and the order across the network and every page asked was read. */
  readonly comprehensive: boolean;
  /** Criteria (and `sort`) applied here over the pages read rather than by CoinGecko. */
  readonly appliedLocally: readonly (DiscoveryCriterion | 'sort')[];
  /** Whether CoinGecko's own filtering was used, and if not, why. */
  readonly providerFiltering: 'USED' | 'NOT_APPLICABLE' | 'PLAN_REQUIRED' | 'UNAVAILABLE';
  /** Whether a source's last page read was full, so more pools may exist beyond the pages read. */
  readonly morePages: boolean;
};
export type DiscoveryCounts = {
  readonly scanned: number; readonly matched: number; readonly returned: number;
  readonly excludedByCriteria: number; readonly excludedForUnstated: number;
};
export type DiscoveryResult = {
  readonly mode: DiscoveryMode; readonly chain: string; readonly network: string;
  readonly pools: readonly DiscoveredPool[]; readonly tokens: readonly DiscoveredToken[];
  readonly coverage: DiscoveryCoverage; readonly counts: DiscoveryCounts; readonly sources: readonly DiscoverySourceReport[];
  /** Who produced the pages used, when it was not CoinGecko alone. */ readonly providers?: readonly MarketProvider[];
  /** The earliest time CoinGecko produced one of the answers used. */
  readonly retrievedAt: string;
  /** Whether an answer used was served stale, and whether a source failed while others answered. */
  readonly stale: boolean; readonly degraded: boolean;
};

const record = (value: unknown): Record<string, unknown> | null =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
const finiteOrUnset = (value: unknown) => value === undefined || (typeof value === 'number' && Number.isFinite(value));
const isWindow = (value: unknown): value is OnchainWindow => typeof value === 'string' && (ONCHAIN_WINDOWS as readonly string[]).includes(value);

function validRange(value: unknown, windowed: boolean, nonNegative: boolean): boolean {
  const range = record(value);
  if (!range || Object.keys(range).some(key => !['min', 'max', ...windowed ? ['window'] : []].includes(key))) return false;
  if (!finiteOrUnset(range.min) || !finiteOrUnset(range.max) || (range.min === undefined && range.max === undefined)) return false;
  if (typeof range.min === 'number' && typeof range.max === 'number' && range.min > range.max) return false;
  if (nonNegative && [range.min, range.max].some(bound => typeof bound === 'number' && bound < 0)) return false;
  return range.window === undefined || isWindow(range.window);
}
/** The caller's criteria when well formed (known criteria only, finite bounds, min not above max), else null. Nothing is added. */
export function discoveryCriteria(value: unknown): DiscoveryCriteria | null {
  if (value === undefined) return {};
  const criteria = record(value);
  if (!criteria || Object.keys(criteria).some(key => !(DISCOVERY_CRITERIA as readonly string[]).includes(key) && key !== 'keepUnstated')) return null;
  if (criteria.keepUnstated !== undefined && typeof criteria.keepUnstated !== 'boolean') return null;
  const ok = DISCOVERY_CRITERIA.every(name => criteria[name] === undefined
    || validRange(criteria[name], name === 'volumeUsd' || name === 'priceChangePercentage', name !== 'priceChangePercentage'));
  return ok ? criteria as DiscoveryCriteria : null;
}
/** The caller's order when well formed, else null. */
export function discoverySort(value: unknown): DiscoverySort | null | undefined {
  if (value === undefined) return undefined;
  const sort = record(value);
  if (!sort || Object.keys(sort).some(key => !['by', 'direction', 'window'].includes(key))) return null;
  if (!(DISCOVERY_SORT_FIELDS as readonly unknown[]).includes(sort.by)) return null;
  if (sort.direction !== undefined && sort.direction !== 'asc' && sort.direction !== 'desc') return null;
  if (sort.window !== undefined && (!isWindow(sort.window) || (sort.by !== 'volumeUsd' && sort.by !== 'priceChangePercentage'))) return null;
  return sort as DiscoverySort;
}
export const activeCriteria = (criteria: DiscoveryCriteria): DiscoveryCriterion[] => DISCOVERY_CRITERIA.filter(name => criteria[name] !== undefined);

/** The pool's age in hours when CoinGecko produced the answer, or null. */
export function poolAgeHours(pool: OnchainPool, retrievedAt: number): number | null {
  const created = pool.createdAt ? Date.parse(pool.createdAt) : NaN;
  return Number.isFinite(created) ? Math.max(0, retrievedAt - created) / 3_600_000 : null;
}
function figure(pool: DiscoveredPool | (OnchainPool & { ageHours: number | null }), name: DiscoveryCriterion | DiscoverySortField,
  window: OnchainWindow = 'h24'): number | null {
  switch (name) {
    case 'liquidityUsd': return pool.liquidityUsd;
    case 'fdvUsd': return pool.fdvUsd;
    case 'marketCapUsd': return pool.marketCapUsd;
    case 'volumeUsd': return pool.volumeUsd[window];
    case 'priceChangePercentage': return pool.priceChangePercentage[window];
    case 'poolAgeHours': return pool.ageHours;
    case 'poolCreatedAt': return pool.createdAt ? Date.parse(pool.createdAt) : null;
  }
}

/** The pools that meet every criterion (or, with `keepUnstated`, could not be checked against some), and what was left out. */
export function applyCriteria(pools: readonly (OnchainPool & { sources: readonly DiscoverySourceKind[]; ageHours: number | null })[],
  criteria: DiscoveryCriteria): { pools: DiscoveredPool[]; excludedByCriteria: number; excludedForUnstated: number } {
  const kept: DiscoveredPool[] = [];
  let excludedByCriteria = 0, excludedForUnstated = 0;
  for (const pool of pools) {
    const unchecked: DiscoveryCriterion[] = [];
    let failed = false;
    for (const name of activeCriteria(criteria)) {
      const range = criteria[name]!, value = figure(pool, name, 'window' in range ? range.window : undefined);
      if (value === null) unchecked.push(name);
      else if ((range.min !== undefined && value < range.min) || (range.max !== undefined && value > range.max)) failed = true;
    }
    if (failed) excludedByCriteria += 1;
    else if (unchecked.length && !criteria.keepUnstated) excludedForUnstated += 1;
    else kept.push({ ...pool, uncheckedCriteria: unchecked });
  }
  return { pools: kept, excludedByCriteria, excludedForUnstated };
}

/** A stable order by one figure; pools without it come last whichever the direction. */
export function sortPools<T extends DiscoveredPool>(pools: readonly T[], sort: DiscoverySort): T[] {
  const sign = sort.direction === 'asc' ? 1 : -1;
  return pools.map((pool, index) => ({ pool, index, value: figure(pool, sort.by, sort.window) }))
    .sort((a, b) => a.value === null || b.value === null ? (a.value === null ? 1 : 0) - (b.value === null ? 1 : 0) || a.index - b.index
      : (a.value - b.value) * sign || a.index - b.index)
    .map(entry => entry.pool);
}

/** Pools merged across lists by address (first figures kept, sources joined): one pool is one entry. */
export function mergePools(lists: readonly { source: DiscoverySourceKind; retrievedAt: number; pools: readonly OnchainPool[] }[]) {
  const merged = new Map<string, OnchainPool & { sources: DiscoverySourceKind[]; ageHours: number | null }>();
  for (const list of lists) for (const pool of list.pools) {
    const kept = merged.get(pool.chain + '|' + pool.address);
    if (kept) { if (!kept.sources.includes(list.source)) kept.sources.push(list.source); }
    else merged.set(pool.chain + '|' + pool.address, { ...pool, sources: [list.source], ageHours: poolAgeHours(pool, list.retrievedAt) });
  }
  return [...merged.values()];
}

/** The tokens of these pools, one per canonical identity, each pointing at its pools; a token's name is the first one CoinGecko stated. */
export function tokensOf(pools: readonly DiscoveredPool[]): DiscoveredToken[] {
  const tokens = new Map<string, { token: OnchainToken; pools: { address: string; role: 'base' | 'quote' }[] }>();
  for (const pool of pools) for (const [role, token] of [['base', pool.baseToken], ['quote', pool.quoteToken]] as const) {
    if (!token) continue;
    const key = `${token.chain}|${token.address}`, kept = tokens.get(key);
    if (!kept) tokens.set(key, { token, pools: [{ address: pool.address, role }] });
    else {
      kept.pools.push({ address: pool.address, role });
      if (kept.token.symbol === null && token.symbol !== null) kept.token = token;
    }
  }
  return [...tokens.values()];
}
