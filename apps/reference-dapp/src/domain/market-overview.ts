// SPDX-License-Identifier: AGPL-3.0-only
/**
 * V2 home market cards (Build 10, Build 13): the values the server reads (`server/market-overview.ts`) and the browser shows below "Build on the
 * canvas": CoinGecko's global market (cap, 24h change and volume, BTC dominance, the last 24 hours of market cap) and prices, and Alternative.me's
 * Fear & Greed index. Informational only: no quote, simulation, review, signature or execution reads them. This module holds no key and no
 * endpoint, so the browser may import it.
 */
export const MARKET_ASSETS = [
  { id: 'bitcoin', symbol: 'BTC', name: 'Bitcoin' },
  { id: 'ethereum', symbol: 'ETH', name: 'Ethereum' },
  { id: 'solana', symbol: 'SOL', name: 'Solana' },
] as const;
export type MarketAssetSymbol = (typeof MARKET_ASSETS)[number]['symbol'];

/** The Fear & Greed classifications, as Alternative.me names them (shown translated, never derived from the number here). */
export const FEAR_GREED_SENTIMENTS = ['extreme_fear', 'fear', 'neutral', 'greed', 'extreme_greed'] as const;
export type FearGreedSentiment = (typeof FEAR_GREED_SENTIMENTS)[number];
const ALTERNATIVE_CLASSIFICATIONS: Readonly<Record<string, FearGreedSentiment>> = {
  'Extreme Fear': 'extreme_fear', 'Fear': 'fear', 'Neutral': 'neutral', 'Greed': 'greed', 'Extreme Greed': 'extreme_greed',
};
/** At most this many points of market-cap history are kept (CoinGecko's one-day chart has about 25 hourly points). */
const HISTORY_POINTS = 400;

export type MarketPrice = { readonly symbol: MarketAssetSymbol; readonly usd: number; readonly change24h: number | null };
export type MarketCap = { readonly usd: number; readonly change24h: number | null; readonly volume24hUsd: number | null; readonly btcDominance: number | null };
/** Each part is null when its source failed or answered something malformed: its card then says so, never an estimate. */
export type MarketOverview = {
  readonly marketCap: MarketCap | null;
  /** The global market cap in USD over the last 24 hours, oldest first (CoinGecko's chart, on plans that offer it); null otherwise. */
  readonly marketCapHistory: readonly number[] | null;
  readonly prices: readonly MarketPrice[] | null;
  readonly fearGreed: { readonly value: number; readonly sentiment: FearGreedSentiment } | null;
};

const record = (value: unknown): Record<string, unknown> | null =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
const positive = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value > 0;
const finite = (value: unknown): number | null => typeof value === 'number' && Number.isFinite(value) ? value : null;
const share = (value: unknown): number | null => typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 100 ? value : null;
const isSentiment = (value: unknown): value is FearGreedSentiment => FEAR_GREED_SENTIMENTS.includes(value as FearGreedSentiment);
const indexValue = (value: unknown): value is number => Number.isInteger(value) && (value as number) >= 0 && (value as number) <= 100;
const optional = (value: unknown): number | null => positive(value) ? value : null;

const marketCap = (cap: Record<string, unknown> | null): MarketCap | null => {
  const usd = cap?.usd;
  return positive(usd) ? { usd, change24h: finite(cap?.change24h), volume24hUsd: optional(cap?.volume24hUsd), btcDominance: share(cap?.btcDominance) } : null;
};
const history = (values: readonly unknown[]): readonly number[] | null =>
  values.length >= 2 && values.length <= HISTORY_POINTS && values.every(positive) ? values as number[] : null;
const fearGreed = (index: Record<string, unknown> | null): MarketOverview['fearGreed'] => {
  const value = index?.value, label = index?.sentiment;
  return indexValue(value) && isSentiment(label) ? { value, sentiment: label } : null;
};

/** CoinGecko `GET /global`: `total_market_cap.usd`, `market_cap_change_percentage_24h_usd`, `total_volume.usd`, `market_cap_percentage.btc`. */
export function marketFromGlobal(body: unknown): MarketCap | null {
  const data = record(record(body)?.data);
  return marketCap({ usd: record(data?.total_market_cap)?.usd, change24h: data?.market_cap_change_percentage_24h_usd,
    volume24hUsd: record(data?.total_volume)?.usd, btcDominance: record(data?.market_cap_percentage)?.btc });
}

/** CoinGecko `GET /global/market_cap_chart?days=1` (`market_cap_chart.market_cap`: `[ms, usd]` pairs): the values, oldest first, or null. */
export function marketCapHistoryFrom(body: unknown): readonly number[] | null {
  const points = record(record(body)?.market_cap_chart)?.market_cap;
  if (!Array.isArray(points) || points.some(point => !Array.isArray(point) || point.length !== 2 || !positive(point[0]))) return null;
  const sorted = [...points as [number, unknown][]].sort((a, b) => a[0] - b[0]);
  return sorted.some((point, index) => index > 0 && point[0] === sorted[index - 1]![0]) ? null : history(sorted.map(point => point[1]));
}

/** CoinGecko `GET /simple/price?ids=bitcoin,ethereum,solana&vs_currencies=usd&include_24hr_change=true`; an asset without a price is left out. */
export function pricesFromSimplePrice(body: unknown): MarketOverview['prices'] {
  const root = record(body);
  const prices = MARKET_ASSETS.flatMap(asset => {
    const entry = record(root?.[asset.id]), usd = entry?.usd;
    return positive(usd) ? [{ symbol: asset.symbol, usd, change24h: finite(entry?.usd_24h_change) }] : [];
  });
  return prices.length ? prices : null;
}

/** Alternative.me `GET /fng/?limit=1`: `data[0].value` (an integer 0–100, sent as text) and `data[0].value_classification`. */
export function fearGreedFromAlternative(body: unknown): MarketOverview['fearGreed'] {
  const root = record(body), latest = Array.isArray(root?.data) && root.data.length === 1 ? record(root.data[0]) : null;
  if (!latest || record(root?.metadata)?.error != null) return null;
  const text = latest.value, label = latest.value_classification;
  return fearGreed({ value: typeof text === 'string' && /^\d{1,3}$/.test(text) ? Number(text) : null,
    sentiment: typeof label === 'string' && Object.hasOwn(ALTERNATIVE_CLASSIFICATIONS, label) ? ALTERNATIVE_CLASSIFICATIONS[label] : null });
}

/** The route's own answer, read back in the browser with the same rules (anything else: the cards say the data is unavailable). */
export function marketOverviewFrom(value: unknown): MarketOverview | null {
  const root = record(value);
  if (!root) return null;
  const prices = Array.isArray(root.prices) ? root.prices.flatMap((item: unknown) => {
    const entry = record(item), usd = entry?.usd, symbol = MARKET_ASSETS.find(asset => asset.symbol === entry?.symbol)?.symbol;
    return symbol && positive(usd) ? [{ symbol, usd, change24h: finite(entry?.change24h) }] : [];
  }) : [];
  return {
    marketCap: marketCap(record(root.marketCap)),
    marketCapHistory: Array.isArray(root.marketCapHistory) ? history(root.marketCapHistory) : null,
    prices: prices.length ? prices : null,
    fearGreed: fearGreed(record(root.fearGreed)),
  };
}
