// SPDX-License-Identifier: AGPL-3.0-only
/**
 * CG-003 — contracts and readers of CoinGecko's onchain history, trades and top holders (`server/coingecko-onchain.ts` requests them).
 * Informational only, like the rest of the onchain data; no key and no endpoint here, so the browser may import it.
 *
 * - Every answer must be about the token asked: a chart whose base token is another address, a holder list for another token, or a trade
 *   that neither sends nor receives the token is refused or left out (counted), never attributed to it.
 * - A malformed candle, trade or holder is left out and counted; nothing is filled in. A stated zero stays 0.
 */
import { onchainPoolAddress, onchainAddress, onchainNetwork, onchainValues, type OnchainTokenIdentity } from './onchain-market';

const { record, decimal, usd, text, isoDate, resourceAddress } = onchainValues;

/** CoinGecko's OHLCV timeframes and their aggregates (seconds are not asked). */
export const OHLCV_AGGREGATES = Object.freeze({ day: [1], hour: [1, 4, 12], minute: [1, 5, 15] } as const);
export type OhlcvTimeframe = keyof typeof OHLCV_AGGREGATES;
export const OHLCV_MAX_CANDLES = 1000;
export type OhlcvRequest = { readonly timeframe: OhlcvTimeframe; readonly aggregate: number; readonly limit: number };
export const DEFAULT_OHLCV_REQUEST: OhlcvRequest = Object.freeze({ timeframe: 'day', aggregate: 1, limit: 30 });

/** The caller's history request when well formed (defaults filled in), else null. */
export function ohlcvRequest(value: unknown): OhlcvRequest | null {
  if (value === undefined) return DEFAULT_OHLCV_REQUEST;
  const asked = record(value);
  if (!asked || Object.keys(asked).some(key => !['timeframe', 'aggregate', 'limit'].includes(key))) return null;
  const timeframe = asked.timeframe ?? DEFAULT_OHLCV_REQUEST.timeframe, aggregate = asked.aggregate ?? 1, limit = asked.limit ?? DEFAULT_OHLCV_REQUEST.limit;
  if (typeof timeframe !== 'string' || !Object.hasOwn(OHLCV_AGGREGATES, timeframe)) return null;
  if (!(OHLCV_AGGREGATES[timeframe as OhlcvTimeframe] as readonly number[]).includes(aggregate as number)) return null;
  if (!Number.isInteger(limit) || (limit as number) < 1 || (limit as number) > OHLCV_MAX_CANDLES) return null;
  return { timeframe: timeframe as OhlcvTimeframe, aggregate: aggregate as number, limit: limit as number };
}

/** One candle, prices and volume in USD. */
export type Candle = { readonly time: string; readonly open: number; readonly high: number; readonly low: number; readonly close: number;
  readonly volumeUsd: number };
export type OhlcvSeries = {
  readonly timeframe: OhlcvTimeframe; readonly aggregate: number;
  /** Oldest first. Intervals without swaps are absent (CoinGecko skips them), never filled in. */
  readonly candles: readonly Candle[];
  readonly omitted: number;
  /** The chart's base (the token asked) and quote token addresses, as CoinGecko states them. */
  readonly base: string; readonly quote: string | null;
};

/** `…/ohlcv/{timeframe}` for this token, or null (another token's chart, or not that shape). */
export function ohlcvFrom(body: unknown, identity: OnchainTokenIdentity, request: OhlcvRequest): OhlcvSeries | null {
  const network = onchainNetwork(identity.chain), answer = record(body), list = record(record(answer?.data)?.attributes)?.ohlcv_list;
  if (!network || !answer || !Array.isArray(list)) return null;
  const meta = record(answer.meta), base = onchainAddress(network, record(meta?.base)?.address);
  if (base !== identity.address) return null;
  const parsed = list.map(entry => {
    if (!Array.isArray(entry) || entry.length !== 6) return null;
    const [time, open, high, low, close, volume] = [decimal(entry[0]), usd(entry[1]), usd(entry[2]), usd(entry[3]), usd(entry[4]), usd(entry[5])];
    if (time === null || !Number.isSafeInteger(time) || time <= 0 || open === null || high === null || low === null || close === null || volume === null) return null;
    if (low > Math.min(open, close) || high < Math.max(open, close)) return null;
    return { seconds: time, candle: { time: new Date(time * 1000).toISOString(), open, high, low, close, volumeUsd: volume } };
  });
  const valid = parsed.filter(entry => entry !== null);
  // Two candles for one interval cannot both be right: both are left out.
  const counts = new Map<number, number>();
  for (const entry of valid) counts.set(entry.seconds, (counts.get(entry.seconds) ?? 0) + 1);
  const candles = valid.filter(entry => counts.get(entry.seconds) === 1).sort((a, b) => a.seconds - b.seconds).map(entry => entry.candle);
  return { timeframe: request.timeframe, aggregate: request.aggregate, candles, omitted: list.length - candles.length, base,
    quote: onchainAddress(network, record(meta?.quote)?.address) };
}

export type OnchainTrade = {
  readonly id: string; readonly poolAddress: string | null; readonly dexId: string | null;
  readonly blockNumber: number | null; readonly txHash: string | null; readonly trader: string | null;
  /** From the token's side: `buy` when the trade received it, `sell` when it sent it. */
  readonly side: 'buy' | 'sell';
  readonly volumeUsd: number | null; readonly tokenAmount: number | null; readonly tokenPriceUsd: number | null;
  readonly timestamp: string; readonly anomalous: boolean | null;
};
export type TradeList = {
  /** Newest first, one entry per trade id. */
  readonly trades: readonly OnchainTrade[];
  /** Entries left out: malformed, repeated, or not involving the token. */
  readonly omitted: number;
  /** Whether CoinGecko offered another page. */
  readonly morePages: boolean;
};
const SLUG = /^[a-z0-9][a-z0-9_.-]{0,99}$/i;

/** `…/pools/{pool}/trades` or `…/tokens/{address}/trades` for this token, or null when not that shape. */
export function tradesFrom(body: unknown, identity: OnchainTokenIdentity, pool: string | null = null): TradeList | null {
  const network = onchainNetwork(identity.chain), answer = record(body);
  if (!network || !answer || !Array.isArray(answer.data)) return null;
  const seen = new Set<string>();
  const trades = answer.data.map((entry): OnchainTrade | null => {
    const trade = record(entry), attributes = record(trade?.attributes), id = text(trade?.id, 300);
    if (trade?.type !== 'trade' || !attributes || !id || seen.has(id)) return null;
    const from = onchainAddress(network, attributes.from_token_address), to = onchainAddress(network, attributes.to_token_address);
    const timestamp = isoDate(attributes.block_timestamp);
    if (!from || !to || from === to || (from !== identity.address && to !== identity.address) || !timestamp) return null;
    const side = to === identity.address ? 'buy' : 'sell', block = decimal(attributes.block_number);
    const stated = attributes.pool_address === undefined ? pool : onchainPoolAddress(network, attributes.pool_address);
    if (attributes.pool_address !== undefined && !stated) return null;
    seen.add(id);
    return { id, poolAddress: stated, dexId: typeof attributes.pool_dex === 'string' && SLUG.test(attributes.pool_dex) ? attributes.pool_dex : null,
      blockNumber: block !== null && Number.isSafeInteger(block) && block >= 0 ? block : null, txHash: text(attributes.tx_hash, 200),
      trader: onchainAddress(network, attributes.tx_from_address), side, volumeUsd: usd(attributes.volume_in_usd),
      tokenAmount: usd(side === 'buy' ? attributes.to_token_amount : attributes.from_token_amount),
      tokenPriceUsd: usd(side === 'buy' ? attributes.price_to_in_usd : attributes.price_from_in_usd), timestamp,
      anomalous: typeof attributes.is_anomalous === 'boolean' ? attributes.is_anomalous : null };
  }).filter(trade => trade !== null).sort((a, b) => Date.parse(b.timestamp) - Date.parse(a.timestamp));
  const cursor = record(answer.meta)?.next_cursor;
  return { trades, omitted: answer.data.length - trades.length, morePages: typeof cursor === 'string' && cursor.length > 0 };
}

export type TopHolder = {
  readonly rank: number; readonly address: string; readonly label: string | null;
  readonly amount: number | null;
  /** Share of total supply, as CoinGecko states it. */
  readonly percentage: number | null; readonly valueUsd: number | null;
};
export type TopHolders = { readonly lastUpdatedAt: string | null; readonly holders: readonly TopHolder[]; readonly omitted: number };

/** `…/tokens/{address}/top_holders` for this token (one entry per holder address, by rank), or null. */
export function topHoldersFrom(body: unknown, identity: OnchainTokenIdentity): TopHolders | null {
  const network = onchainNetwork(identity.chain), data = record(record(body)?.data), attributes = record(data?.attributes);
  if (!network || !data || !attributes || resourceAddress(network, data.id) !== identity.address || !Array.isArray(attributes.holders)) return null;
  const list = attributes.holders;
  const parsed = list.map((entry): TopHolder | null => {
    const holder = record(entry), rank = holder?.rank, address = onchainAddress(network, holder?.address);
    if (!holder || typeof rank !== 'number' || !Number.isSafeInteger(rank) || rank < 1 || !address) return null;
    const share = decimal(holder.percentage);
    return { rank, address, label: text(holder.label, 100), amount: usd(holder.amount), percentage: share !== null && share >= 0 && share <= 100 ? share : null,
      valueUsd: usd(holder.value) };
  }).filter(holder => holder !== null).sort((a, b) => a.rank - b.rank);
  // One address is one holder: a repeated address is counted once (its best rank), never twice.
  const seen = new Set<string>(), holders = parsed.filter(holder => !seen.has(holder.address) && Boolean(seen.add(holder.address)));
  return { lastUpdatedAt: isoDate(attributes.last_updated_at), holders, omitted: list.length - holders.length };
}
