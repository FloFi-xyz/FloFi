// SPDX-License-Identifier: AGPL-3.0-only
/**
 * CG-003 — Token Intelligence contracts and the computations over CoinGecko's onchain data (`server/token-intelligence.ts` gathers it).
 * Research informs; it decides nothing: no score, no threshold, no recommendation and no restriction comes out of it. This module holds no key
 * and no endpoint, so the browser may import it.
 *
 * Counting rules:
 * - Token figures (CoinGecko's own price, market cap, FDV, reserve across all pools, 24h volume) are never rebuilt from pool figures, and pool
 *   figures are never summed into a token figure. A DEX distribution sums each pool once, over the pools read only (a sample).
 * - Holder shares are summed once per holder address, over the holders CoinGecko listed only; CoinGecko's bucket distribution and its top-
 *   holder list are two views of one supply and are never added together.
 * - Trade figures count each trade id once, over the trades read only. Buy and sell counts of different pools add up (a trade happens in one
 *   pool); unique buyers and sellers of different pools do not (one wallet trades in many), so they are never summed.
 */
import type { MarketProvider } from './market-provider';
import type { Candle, OhlcvTimeframe, OnchainTrade, TopHolder } from './onchain-activity';
import type { OnchainPool, OnchainToken, OnchainTokenIdentity, OnchainTokenMetadata } from './onchain-market';

export type ResearchSection = 'market' | 'metadata' | 'pools' | 'topHolders' | 'history' | 'trades';
export type SectionReport = {
  readonly section: ResearchSection; readonly endpoint: string | null;
  /** Who answered (absent: CoinGecko). */ readonly provider?: MarketProvider;
  readonly outcome: 'OK' | 'NOT_FOUND' | 'UNAVAILABLE' | 'NOT_APPLICABLE';
  /** Why not OK (CoinGecko's outcome reason, `PLAN_REQUIRED` included), or the stale reason of an OK answer. */
  readonly reason: string | null; readonly status: number | null;
  readonly retrievedAt: string | null; readonly stale: boolean;
};
/** Token-level figures, as CoinGecko states them for the token (not derived from its pools). */
export type TokenMarketFigures = {
  readonly priceUsd: number | null; readonly marketCapUsd: number | null; readonly fdvUsd: number | null;
  /** The token's own reserve across all its pools (one side of each pair). */
  readonly totalReserveUsd: number | null; readonly volume24hUsd: number | null;
};
export type ResearchPool = { readonly pool: OnchainPool; readonly side: 'base' | 'quote' };
export type DexShare = {
  readonly dexId: string; readonly dexName: string | null; readonly pools: number;
  /** Sum of the stated reserves (both sides of each pair) of this DEX's pools read; null when none was stated. */
  readonly liquidityUsd: number | null;
  /** This DEX's share of the stated reserves of all pools read, in percent. */
  readonly liquiditySharePercentage: number | null;
  readonly volume24hUsd: number | null;
  /** Pools of this DEX whose reserve was not stated (not counted as zero). */
  readonly unstatedLiquidityPools: number;
};
export type HolderConcentration = {
  readonly holdersListed: number;
  /** Share of supply of the largest holder, the 10 largest and all holders listed; null when a share needed is not stated, or too few. */
  readonly top1Percentage: number | null; readonly top10Percentage: number | null; readonly listedPercentage: number | null;
  /** False when the listed shares add up to more than the whole supply: then no sum is given. */
  readonly consistent: boolean;
};
export type TradeSummary = {
  readonly trades: number; readonly buys: number; readonly sells: number;
  readonly volumeUsd: number | null; readonly buyVolumeUsd: number | null; readonly sellVolumeUsd: number | null;
  readonly unstatedVolumeTrades: number; readonly uniqueTraders: number; readonly anomalous: number;
  readonly from: string | null; readonly to: string | null; readonly largestTradeUsd: number | null;
};
export type HistorySummary = {
  readonly candles: number; readonly from: string | null; readonly to: string | null;
  readonly open: number | null; readonly close: number | null; readonly changePercentage: number | null;
  readonly high: number | null; readonly low: number | null; readonly volumeUsd: number | null;
};
export type ResearchObservation = { readonly code: string; readonly text: string; readonly values: Readonly<Record<string, number | string | boolean | null>> };
export type ResearchNotice = { readonly code: string; readonly text: string };

export type TokenResearch = {
  readonly identity: OnchainTokenIdentity;
  /** Name, symbol and decimals as CoinGecko states them for exactly this address. */
  readonly token: OnchainToken | null;
  readonly market: TokenMarketFigures | null;
  readonly metadata: OnchainTokenMetadata | null;
  readonly pools: {
    readonly source: 'token_pools' | 'token';
    readonly pools: readonly ResearchPool[]; readonly dexDistribution: readonly DexShare[];
    /** Buy and sell counts over 24h summed across the pools read (each trade is in one pool); unique wallets are per pool only. */
    readonly transactions24h: { readonly buys: number | null; readonly sells: number | null };
    readonly pagesRead: number; readonly morePages: boolean; readonly omitted: number;
  } | null;
  readonly holders: {
    readonly count: number | null; readonly distribution: OnchainTokenMetadata['holderDistribution']; readonly distributionUpdatedAt: string | null;
    readonly top: { readonly holders: readonly TopHolder[]; readonly concentration: HolderConcentration; readonly lastUpdatedAt: string | null;
      readonly omitted: number } | null;
  } | null;
  readonly history: {
    readonly source: 'token_ohlcv' | 'pool_ohlcv'; readonly poolAddress: string | null; readonly timeframe: OhlcvTimeframe; readonly aggregate: number;
    readonly candles: readonly Candle[]; readonly summary: HistorySummary; readonly omitted: number;
  } | null;
  readonly trades: {
    readonly source: 'token_trades' | 'pool_trades'; readonly poolAddress: string | null;
    readonly trades: readonly OnchainTrade[]; readonly summary: TradeSummary; readonly omitted: number; readonly morePages: boolean;
  } | null;
  readonly observations: readonly ResearchObservation[];
  readonly limitations: readonly ResearchNotice[];
  readonly notices: readonly ResearchNotice[];
  readonly sections: readonly SectionReport[];
  /** The earliest time CoinGecko produced one of the answers used, and whether one was served stale. */
  readonly retrievedAt: string; readonly stale: boolean;
  readonly source: { readonly provider: MarketProvider; readonly api: 'onchain' | 'dex' | 'rpc'; /** Every provider used, when it was not CoinGecko alone. */ readonly providers?: readonly MarketProvider[] };
};
/** Who answered a section: CoinGecko unless its report says otherwise. */
export const sectionProvider = (research: Pick<TokenResearch, 'sections'>, section: ResearchSection): MarketProvider =>
  research.sections.find(report => report.section === section && report.outcome === 'OK')?.provider ?? 'coingecko';

/** Always part of a research answer. */
export const RESEARCH_NOTICES: readonly ResearchNotice[] = Object.freeze([
  { code: 'INFORMATIONAL_ONLY', text: 'Market research from CoinGecko onchain data. It is not a recommendation, an executable quote or a safety assessment.' },
  { code: 'ABSENCE_IS_NOT_SAFETY', text: 'An indicator that is absent or not stated is not evidence that the token is safe.' },
  { code: 'CONCENTRATION_IS_NOT_FRAUD', text: 'Holder concentration counts exchanges, liquidity pools and treasuries too, and does not by itself show fraud or intent.' },
]);

const sumStated = (values: readonly (number | null)[]) => values.some(value => value !== null)
  ? values.reduce<number>((total, value) => total + (value ?? 0), 0) : null;
const round = (value: number, places = 2) => Math.round(value * 10 ** places) / 10 ** places;

/** The pools read, each once, with the token's side; pools that do not hold the token are not part of it. */
export function researchPools(pools: readonly OnchainPool[], identity: OnchainTokenIdentity): ResearchPool[] {
  const seen = new Set<string>();
  return pools.flatMap(pool => {
    if (seen.has(pool.address)) return [];
    const side = pool.baseToken?.address === identity.address ? 'base' : pool.quoteToken?.address === identity.address ? 'quote' : null;
    if (!side) return [];
    seen.add(pool.address);
    return [{ pool, side }];
  });
}

/** Per DEX, over the pools read: pool count, stated reserves and their share, stated 24h volume. */
export function dexDistribution(pools: readonly ResearchPool[]): DexShare[] {
  const total = sumStated(pools.map(({ pool }) => pool.liquidityUsd));
  const groups = new Map<string, { name: string | null; pools: OnchainPool[] }>();
  for (const { pool } of pools) {
    const id = pool.dex?.id ?? 'unknown', group = groups.get(id) ?? { name: pool.dex?.name ?? null, pools: [] };
    group.pools.push(pool);
    groups.set(id, group);
  }
  return [...groups.entries()].map(([dexId, group]) => {
    const liquidity = sumStated(group.pools.map(pool => pool.liquidityUsd));
    return { dexId, dexName: group.name, pools: group.pools.length, liquidityUsd: liquidity,
      liquiditySharePercentage: liquidity !== null && total ? round(liquidity / total * 100) : null,
      volume24hUsd: sumStated(group.pools.map(pool => pool.volumeUsd.h24)), unstatedLiquidityPools: group.pools.filter(pool => pool.liquidityUsd === null).length };
  }).sort((a, b) => (b.liquidityUsd ?? -1) - (a.liquidityUsd ?? -1));
}

/** Concentration over the holders listed (one per address, by rank). No sum when a share is unstated or the shares exceed 100%. */
export function holderConcentration(holders: readonly TopHolder[]): HolderConcentration {
  const shares = holders.map(holder => holder.percentage);
  const all = shares.every(share => share !== null) ? (shares as number[]).reduce((total, share) => total + share, 0) : null;
  const consistent = all === null || all <= 100.5;
  const top = (count: number) => holders.length >= count && consistent && shares.slice(0, count).every(share => share !== null)
    ? round((shares.slice(0, count) as number[]).reduce((total, share) => total + share, 0), 4) : null;
  return { holdersListed: holders.length, top1Percentage: top(1), top10Percentage: top(10), listedPercentage: consistent && all !== null ? round(all, 4) : null,
    consistent };
}

/** Over the trades read only (each id once). */
export function tradeSummary(trades: readonly OnchainTrade[]): TradeSummary {
  const times = trades.map(trade => Date.parse(trade.timestamp)).sort((a, b) => a - b);
  const volumes = trades.map(trade => trade.volumeUsd);
  return { trades: trades.length, buys: trades.filter(trade => trade.side === 'buy').length, sells: trades.filter(trade => trade.side === 'sell').length,
    volumeUsd: sumStated(volumes), buyVolumeUsd: sumStated(trades.filter(trade => trade.side === 'buy').map(trade => trade.volumeUsd)),
    sellVolumeUsd: sumStated(trades.filter(trade => trade.side === 'sell').map(trade => trade.volumeUsd)),
    unstatedVolumeTrades: volumes.filter(volume => volume === null).length,
    uniqueTraders: new Set(trades.map(trade => trade.trader).filter(trader => trader !== null)).size,
    anomalous: trades.filter(trade => trade.anomalous === true).length,
    from: times.length ? new Date(times[0]!).toISOString() : null, to: times.length ? new Date(times.at(-1)!).toISOString() : null,
    largestTradeUsd: volumes.some(volume => volume !== null) ? Math.max(...volumes.filter(volume => volume !== null)) : null };
}

/** Over the candles read: first open, last close, change, extremes and volume. */
export function historySummary(candles: readonly Candle[]): HistorySummary {
  if (!candles.length) return { candles: 0, from: null, to: null, open: null, close: null, changePercentage: null, high: null, low: null, volumeUsd: null };
  const open = candles[0]!.open, close = candles.at(-1)!.close;
  return { candles: candles.length, from: candles[0]!.time, to: candles.at(-1)!.time, open, close,
    changePercentage: open > 0 ? round((close - open) / open * 100, 4) : null, high: Math.max(...candles.map(candle => candle.high)),
    low: Math.min(...candles.map(candle => candle.low)), volumeUsd: candles.reduce((total, candle) => total + candle.volumeUsd, 0) };
}

const usdText = (value: number) => `$${value.toLocaleString('en-US', { maximumFractionDigits: value < 1 ? 8 : 0 })}`;

/** Facts read off the research, each with its values. None of them is a judgment, and their absence says nothing. */
export function researchObservations(research: Omit<TokenResearch, 'observations' | 'limitations' | 'notices'>): ResearchObservation[] {
  const facts: ResearchObservation[] = [];
  const note = (code: string, text: string, values: ResearchObservation['values']) => facts.push({ code, text, values });
  const { market, metadata, holders, pools, history, trades } = research;
  if (market?.marketCapUsd === null && market.fdvUsd !== null)
    note('MARKET_CAP_NOT_VERIFIED', `${sectionProvider(research, 'market') === 'dexscreener' ? 'DEX Screener does not verify the supply, so no market cap is stated' : 'CoinGecko states no verified market cap'} for this token; its FDV is ${usdText(market.fdvUsd)}.`, { fdvUsd: market.fdvUsd });
  if (market?.totalReserveUsd != null && market.fdvUsd)
    note('RESERVE_TO_FDV', `The token's reserve across its pools is ${round(market.totalReserveUsd / market.fdvUsd * 100)}% of its FDV.`,
      { totalReserveUsd: market.totalReserveUsd, fdvUsd: market.fdvUsd, percentage: round(market.totalReserveUsd / market.fdvUsd * 100) });
  if (market?.volume24hUsd != null && market.totalReserveUsd)
    note('VOLUME_TO_RESERVE_24H', `24h volume is ${round(market.volume24hUsd / market.totalReserveUsd, 2)} times the token's reserve across its pools.`,
      { volume24hUsd: market.volume24hUsd, totalReserveUsd: market.totalReserveUsd });
  for (const [field, label] of [['mintAuthority', 'mint'], ['freezeAuthority', 'freeze']] as const) {
    const value = metadata?.[field];
    if (value != null) note(value ? `${label.toUpperCase()}_AUTHORITY_PRESENT` : `${label.toUpperCase()}_AUTHORITY_ABSENT`,
      `CoinGecko reports that the mint ${value ? 'has' : 'has no'} ${label} authority.`, { [field]: value });
  }
  if (metadata?.honeypot === 'yes' || metadata?.honeypot === 'unknown')
    note(`HONEYPOT_${metadata.honeypot.toUpperCase()}`, `CoinGecko's honeypot flag for this token is "${metadata.honeypot}".`, { honeypot: metadata.honeypot });
  if (metadata?.verified != null) note(metadata.verified ? 'GT_VERIFIED' : 'GT_NOT_VERIFIED',
    `CoinGecko ${metadata.verified ? 'marks' : 'does not mark'} this token as GT Verified; unverified metadata is not vetted by CoinGecko.`, { verified: metadata.verified });
  if (metadata?.gtScore != null) note('GT_SCORE', `CoinGecko's GT Score for this token is ${round(metadata.gtScore)} out of 100.`, { gtScore: metadata.gtScore });
  if (metadata?.developerHoldingPercentage != null)
    note('DEVELOPER_HOLDING', `CoinGecko reports that the developer address holds ${metadata.developerHoldingPercentage}% of supply.`,
      { percentage: metadata.developerHoldingPercentage, developerAddress: metadata.developerAddress });
  if (metadata?.launchpad?.completed === false)
    note('LAUNCHPAD_NOT_GRADUATED', `The token is still on its launchpad bonding curve (${metadata.launchpad.graduationPercentage ?? 'unknown'}% graduated).`,
      { graduationPercentage: metadata.launchpad.graduationPercentage });
  const top10 = holders?.distribution?.find(bucket => bucket.bucket === 'top_10')?.percentage;
  if (top10 != null) note('TOP10_DISTRIBUTION', `CoinGecko's distribution puts ${top10}% of supply with the 10 largest holders (all wallet types).`, { percentage: top10 });
  const concentration = holders?.top?.concentration;
  if (concentration?.top1Percentage != null)
    note('LARGEST_HOLDER', `The largest listed holder has ${concentration.top1Percentage}% of supply.`, { percentage: concentration.top1Percentage,
      address: holders!.top!.holders[0]!.address, label: holders!.top!.holders[0]!.label });
  if (concentration && !concentration.consistent)
    note('HOLDER_SHARES_INCONSISTENT', 'The listed holder shares add up to more than the total supply; no concentration sum is given.', {});
  const largest = pools?.dexDistribution[0];
  if (pools && pools.pools.length > 1 && largest?.liquiditySharePercentage != null)
    note('DEX_LIQUIDITY_SHARE', `${largest.dexName ?? largest.dexId} holds ${largest.liquiditySharePercentage}% of the stated liquidity of the ${pools.pools.length} pools read.`,
      { dexId: largest.dexId, percentage: largest.liquiditySharePercentage, poolsRead: pools.pools.length });
  const created = pools?.pools.map(({ pool }) => pool.createdAt).filter(date => date !== null).sort()[0];
  if (created) note('OLDEST_POOL_READ', `The oldest pool read was created on ${created}; the token itself may be older.`, { createdAt: created });
  if (history && history.summary.changePercentage !== null)
    note('PRICE_CHANGE_OVER_HISTORY', `Over the ${history.summary.candles} candles read (${history.summary.from} to ${history.summary.to}), the price changed by ${history.summary.changePercentage}%.`,
      { changePercentage: history.summary.changePercentage, from: history.summary.from, to: history.summary.to });
  if (trades && trades.summary.trades > 0)
    note('RECENT_TRADES', `Of the ${trades.summary.trades} recent trades read, ${trades.summary.buys} bought and ${trades.summary.sells} sold the token, from ${trades.summary.uniqueTraders} wallets.`,
      { trades: trades.summary.trades, buys: trades.summary.buys, sells: trades.summary.sells, uniqueTraders: trades.summary.uniqueTraders, volumeUsd: trades.summary.volumeUsd });
  return facts;
}

/** What the research does not cover, from what was read. */
export function researchLimitations(research: Omit<TokenResearch, 'observations' | 'limitations' | 'notices'>): ResearchNotice[] {
  const limits: ResearchNotice[] = [];
  const limit = (code: string, text: string) => limits.push({ code, text });
  // A section read another way (a pool's chart or trades in place of the token's) is covered; one with no answer at all is not.
  const answered = new Set(research.sections.filter(section => section.outcome === 'OK').map(section => section.section));
  for (const section of research.sections) if (!answered.has(section.section) && section.outcome !== 'OK' && section.outcome !== 'NOT_APPLICABLE') {
    const code = `${section.section.toUpperCase()}_${section.reason === 'PLAN_REQUIRED' ? 'PLAN_REQUIRED' : section.outcome}`;
    if (!limits.some(known => known.code === code)) limit(code, section.reason === 'PLAN_REQUIRED'
      ? `${section.section} (${section.endpoint}): needs a paid CoinGecko plan (Analyst or above).`
      : `${section.section} (${section.endpoint}): ${section.outcome === 'NOT_FOUND' ? 'CoinGecko has no data' : `not available (${section.reason ?? 'unknown'})`}.`);
  }
  if (research.pools) limit('POOLS_SAMPLED', `Pool figures and the DEX distribution cover the ${research.pools.pools.length} top pools read${research.pools.morePages ? '; more pools exist' : ''}, not every pool.`);
  if (research.trades) limit('TRADES_SAMPLED', research.trades.source === 'pool_trades'
    ? 'Recent trades are the last ones (at most 300, past 24 hours) of the most liquid pool read only.'
    : `Recent trades are the token's last ones across its pools (at most 300, past 24 hours)${research.trades.morePages ? '; more exist' : ''}.`);
  if (research.history) limit('HISTORY_SINGLE_POOL', research.history.source === 'pool_ohlcv'
    ? 'Price history is the chart of one pool (the most liquid read), not an aggregate of every pool.'
    : 'Price history is CoinGecko\'s token chart, taken from its most liquid pool.');
  const chainHolders = research.holders?.top && sectionProvider(research, 'topHolders') === 'solana-rpc';
  if (chainHolders) limit('TOP_HOLDERS_LARGEST_ACCOUNTS', `Holder concentration covers the ${research.holders!.top!.holders.length} owners of the token's 20 largest accounts, read from Solana. Exchanges and pools among them are not labelled.`);
  if (research.holders?.distribution || research.holders?.top && !chainHolders) limit('HOLDERS_BETA', 'CoinGecko\'s holder data is in beta; coverage and update frequency vary.');
  if (research.holders?.top && !chainHolders) limit('TOP_HOLDERS_LISTED_ONLY', `Holder concentration covers the ${research.holders.top.holders.length} holders CoinGecko listed only.`);
  return limits;
}
