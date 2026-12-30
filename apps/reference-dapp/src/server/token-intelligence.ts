// SPDX-License-Identifier: AGPL-3.0-only
/**
 * CG-003 — Token Intelligence: research on one token, by canonical network and exact address (never by symbol), from CoinGecko's onchain
 * data through the CG-001 provider (its key, plan, cache, retries and pauses; this module holds no key and no endpoint).
 *
 * Reads, in parallel: token market data with top pools, token info, the token's top pools (1 to 3 pages), top holders, the token's OHLCV
 * and the token's trades. The last three need CoinGecko's Analyst plan or above; when the token's OHLCV or trades are not available, the
 * chart and trades of the most liquid pool read (available on every plan) are read instead, and said so.
 *
 * Each section stands on its own: one that fails leaves the others, and its report says why (`PLAN_REQUIRED` for a paid-plan capability).
 * Nothing is substituted for a missing answer, and nothing here scores, ranks, restricts or recommends.
 */
import { ohlcvRequest, type OhlcvRequest, type OhlcvSeries, type TopHolders, type TradeList } from '../domain/onchain-activity';
import { onchainNetwork, onchainTokenIdentity, POOLS_PER_PAGE, type OnchainPoolPage, type OnchainTokenIdentity, type OnchainTokenMarket,
  type OnchainTokenMetadata } from '../domain/onchain-market';
import { dexDistribution, historySummary, holderConcentration, RESEARCH_NOTICES, researchLimitations, researchObservations, researchPools,
  tradeSummary, type ResearchSection, type SectionReport, type TokenResearch } from '../domain/token-intelligence';
import { marketProviders } from '../domain/market-provider';
import { marketData } from './market-data';
import { TOP_HOLDERS_MAX, type CoinGeckoOnchainProvider, type OnchainEndpoint, type OnchainRead } from './coingecko-onchain';

export const RESEARCH_MAX_POOL_PAGES = 3;
export type TokenResearchRequest = {
  readonly chain: string; readonly address: string;
  /** The price history to read; defaults to 30 daily candles. */
  readonly history?: Partial<OhlcvRequest>;
  /** Pages of the token's top pools to read (20 pools each), 1 to 3; defaults to 1. */
  readonly poolPages?: number;
  /** Top holders to read, 1 to 40; defaults to 40. */
  readonly holders?: number;
};
export type TokenResearchOutcome =
  /** OK: every section answered (possibly through a pool fallback); PARTIAL: at least one did, and the others' reports say why not. */
  | { readonly kind: 'OK' | 'PARTIAL'; readonly research: TokenResearch; readonly plan: 'demo' | 'pro' | null }
  /** CoinGecko does not know the token: no market data, no info and no pool. */
  | { readonly kind: 'NOT_FOUND'; readonly identity: OnchainTokenIdentity; readonly sections: readonly SectionReport[] }
  | { readonly kind: 'UNSUPPORTED'; readonly reason: 'UNSUPPORTED_NETWORK' | 'INVALID_ADDRESS' | 'INVALID_PARAMETER' }
  /** No section answered; the reports say why (not configured, plan, rate limit, upstream failure...). */
  | { readonly kind: 'UNAVAILABLE'; readonly identity: OnchainTokenIdentity; readonly sections: readonly SectionReport[]; readonly plan: 'demo' | 'pro' | null };

type Provider = Pick<CoinGeckoOnchainProvider, 'tokenMarket' | 'tokenMetadata' | 'tokenPools' | 'ohlcv' | 'trades' | 'topHolders' | 'plan'>;

function report(section: ResearchSection, endpoint: OnchainEndpoint, read: OnchainRead<unknown>): SectionReport {
  const by = read.kind !== 'UNSUPPORTED' && read.source && read.source.provider !== 'coingecko' ? { provider: read.source.provider } : {};
  switch (read.kind) {
    case 'OK': return { section, endpoint, ...by, outcome: 'OK', reason: read.staleReason, status: null, retrievedAt: read.retrievedAt, stale: read.stale };
    case 'NOT_FOUND': return { section, endpoint, ...by, outcome: 'NOT_FOUND', reason: null, status: null, retrievedAt: null, stale: false };
    case 'UNSUPPORTED': return { section, endpoint, outcome: 'UNAVAILABLE', reason: read.reason, status: null, retrievedAt: null, stale: false };
    default: return { section, endpoint, ...by, outcome: 'UNAVAILABLE', reason: read.reason, status: read.status, retrievedAt: null, stale: false };
  }
}
const ok = <T>(read: OnchainRead<T>): T | null => read.kind === 'OK' ? read.data : null;

export function createTokenIntelligence({ provider = marketData }: { provider?: Provider } = {}) {
  /** The token's top pools, page by page; a page that is not full, or fails, ends the reading. */
  async function poolPages(identity: OnchainTokenIdentity, pages: number) {
    const reads: OnchainRead<OnchainPoolPage>[] = [];
    for (let page = 1; page <= pages; page += 1) {
      const read = await provider.tokenPools({ chain: identity.chain, address: identity.address, page });
      reads.push(read);
      if (read.kind !== 'OK' || read.data.pools.length + read.data.omitted < POOLS_PER_PAGE) break;
    }
    return reads;
  }

  return {
    async research({ chain, address, history, poolPages: pages = 1, holders = TOP_HOLDERS_MAX }: TokenResearchRequest):
      Promise<TokenResearchOutcome> {
      if (!onchainNetwork(chain)) return { kind: 'UNSUPPORTED', reason: 'UNSUPPORTED_NETWORK' };
      const identity = onchainTokenIdentity(chain, address);
      if (!identity) return { kind: 'UNSUPPORTED', reason: 'INVALID_ADDRESS' };
      const chart = ohlcvRequest(history);
      if (!chart || !Number.isInteger(pages) || pages < 1 || pages > RESEARCH_MAX_POOL_PAGES
        || !Number.isInteger(holders) || holders < 1 || holders > TOP_HOLDERS_MAX) return { kind: 'UNSUPPORTED', reason: 'INVALID_PARAMETER' };
      const token = { chain: identity.chain, address: identity.address };

      const [marketRead, metadataRead, poolReads, holdersRead, tokenHistoryRead, tokenTradesRead] = await Promise.all([
        provider.tokenMarket(token), provider.tokenMetadata(token), poolPages(identity, pages), provider.topHolders({ ...token, holders }),
        provider.ohlcv({ ...token, request: chart }), provider.trades(token)]);
      const sections: SectionReport[] = [report('market', 'token', marketRead), report('metadata', 'token_info', metadataRead),
        ...poolReads.map(read => report('pools', 'token_pools', read)), report('topHolders', 'top_holders', holdersRead),
        report('history', 'token_ohlcv', tokenHistoryRead), report('trades', 'token_trades', tokenTradesRead)];

      const market: OnchainTokenMarket | null = ok(marketRead), metadata: OnchainTokenMetadata | null = ok(metadataRead);
      const pagesRead = poolReads.filter(read => read.kind === 'OK').map(read => (read as { data: OnchainPoolPage }).data);
      const pools = pagesRead.length
        ? { source: 'token_pools' as const, pools: researchPools(pagesRead.flatMap(page => page.pools), identity) }
        : market?.topPools.length ? { source: 'token' as const, pools: researchPools(market.topPools, identity) } : null;

      // The most liquid pool read stands in for the token's own chart and trades when those are not available.
      const topPool = pools?.pools.toSorted((a, b) => (b.pool.liquidityUsd ?? -1) - (a.pool.liquidityUsd ?? -1))[0]?.pool.address ?? null;
      let historyRead: OnchainRead<OhlcvSeries> = tokenHistoryRead, historySource: 'token_ohlcv' | 'pool_ohlcv' = 'token_ohlcv';
      let tradesRead: OnchainRead<TradeList> = tokenTradesRead, tradesSource: 'token_trades' | 'pool_trades' = 'token_trades';
      const [poolHistoryRead, poolTradesRead] = await Promise.all([
        topPool && tokenHistoryRead.kind !== 'OK' ? provider.ohlcv({ ...token, pool: topPool, request: chart }) : null,
        topPool && tokenTradesRead.kind !== 'OK' ? provider.trades({ ...token, pool: topPool }) : null]);
      if (poolHistoryRead) { sections.push(report('history', 'pool_ohlcv', poolHistoryRead)); historyRead = poolHistoryRead; historySource = 'pool_ohlcv'; }
      if (poolTradesRead) { sections.push(report('trades', 'pool_trades', poolTradesRead)); tradesRead = poolTradesRead; tradesSource = 'pool_trades'; }

      const plan = provider.plan();
      if (marketRead.kind === 'NOT_FOUND' && metadataRead.kind === 'NOT_FOUND' && !pools?.pools.length)
        return { kind: 'NOT_FOUND', identity, sections };
      const answered = sections.filter(section => section.outcome === 'OK');
      if (!answered.length) return { kind: 'UNAVAILABLE', identity, sections, plan };

      const providers = marketProviders(answered.map(section => section.provider ?? 'coingecko'));
      const series = ok(historyRead), tradeList = ok(tradesRead), top: TopHolders | null = ok(holdersRead);
      const lastPage = poolReads.at(-1)!;
      const base: Omit<TokenResearch, 'observations' | 'limitations' | 'notices'> = {
        identity,
        // DEX Screener states no decimals: CoinGecko's, read for the same address, complete the identity.
        token: market?.token ? { ...market.token, decimals: market.token.decimals ?? metadata?.token?.decimals ?? null } : metadata?.token ?? null,
        market: market && { priceUsd: market.priceUsd, marketCapUsd: market.marketCapUsd, fdvUsd: market.fdvUsd, totalReserveUsd: market.totalReserveUsd,
          volume24hUsd: market.volume24hUsd },
        metadata,
        pools: pools && {
          source: pools.source, pools: pools.pools, dexDistribution: dexDistribution(pools.pools),
          transactions24h: {
            buys: sum(pools.pools.map(({ pool }) => pool.transactions.h24?.buys ?? null)),
            sells: sum(pools.pools.map(({ pool }) => pool.transactions.h24?.sells ?? null)) },
          pagesRead: pagesRead.length,
          // More pools exist when the last page read was full, or a later page could not be read.
          morePages: pools.source === 'token' || lastPage.kind !== 'OK' || lastPage.data.pools.length + lastPage.data.omitted >= POOLS_PER_PAGE,
          omitted: pagesRead.reduce((total, page) => total + page.omitted, 0),
        },
        holders: metadata || top ? {
          count: metadata?.holdersCount ?? null, distribution: metadata?.holderDistribution ?? null, distributionUpdatedAt: metadata?.holdersUpdatedAt ?? null,
          top: top && { holders: top.holders, concentration: holderConcentration(top.holders), lastUpdatedAt: top.lastUpdatedAt, omitted: top.omitted },
        } : null,
        history: series && { source: historySource, poolAddress: historySource === 'pool_ohlcv' ? topPool : null, timeframe: series.timeframe,
          aggregate: series.aggregate, candles: series.candles, summary: historySummary(series.candles), omitted: series.omitted },
        trades: tradeList && { source: tradesSource, poolAddress: tradesSource === 'pool_trades' ? topPool : null, trades: tradeList.trades,
          summary: tradeSummary(tradeList.trades), omitted: tradeList.omitted, morePages: tradeList.morePages },
        sections,
        retrievedAt: answered.map(section => section.retrievedAt!).sort()[0]!,
        stale: answered.some(section => section.stale),
        source: providers.length === 1 && providers[0] === 'coingecko' ? { provider: 'coingecko', api: 'onchain' }
          : { provider: providers[0]!, api: providers[0] === 'coingecko' ? 'onchain' : providers[0] === 'dexscreener' ? 'dex' : 'rpc', providers },
      };
      const research: TokenResearch = { ...base, observations: researchObservations(base), limitations: researchLimitations(base), notices: RESEARCH_NOTICES };
      const covered = new Set(answered.map(section => section.section));
      const complete = (['market', 'metadata', 'pools', 'topHolders', 'history', 'trades'] as const).every(section => covered.has(section));
      return { kind: complete ? 'OK' : 'PARTIAL', research, plan };
    },
  };
}

const sum = (values: readonly (number | null)[]) => values.some(value => value !== null)
  ? values.reduce<number>((total, value) => total + (value ?? 0), 0) : null;

export type TokenIntelligence = ReturnType<typeof createTokenIntelligence>;
export const tokenIntelligence = createTokenIntelligence();
