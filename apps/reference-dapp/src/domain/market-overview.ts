// SPDX-License-Identifier: AGPL-3.0-only
/**
 * V2 home market cards (Build 10): the values the server reads from CoinGecko (`server/market-overview.ts`) and the browser shows below
 * "Build on the canvas". Informational only: no quote, simulation, review, signature or execution reads them. This module holds no key and
 * no endpoint, so the browser may import it.
 */
export const MARKET_ASSETS = [
  { id: 'bitcoin', symbol: 'BTC', name: 'Bitcoin' },
  { id: 'ethereum', symbol: 'ETH', name: 'Ethereum' },
  { id: 'solana', symbol: 'SOL', name: 'Solana' },
] as const;
export type MarketAssetSymbol = (typeof MARKET_ASSETS)[number]['symbol'];

/** CoinGecko's Fear & Greed sentiments (0–30, 31–45, 46–55, 56–70, 71–100), as its `/global` names them. */
export const FEAR_GREED_SENTIMENTS = ['extreme_fear', 'fear', 'neutral', 'greed', 'extreme_greed'] as const;
export type FearGreedSentiment = (typeof FEAR_GREED_SENTIMENTS)[number];

export type MarketPrice = { readonly symbol: MarketAssetSymbol; readonly usd: number; readonly change24h: number | null };
/** Each part is null when its source failed or answered something malformed: its card then says so, never an estimate. */
export type MarketOverview = {
  readonly marketCap: { readonly usd: number; readonly change24h: number | null } | null;
  readonly prices: readonly MarketPrice[] | null;
  readonly fearGreed: { readonly value: number; readonly sentiment: FearGreedSentiment } | null;
};

const record = (value: unknown): Record<string, unknown> | null =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
const positive = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value > 0;
const change = (value: unknown): number | null => typeof value === 'number' && Number.isFinite(value) ? value : null;
const isSentiment = (value: unknown): value is FearGreedSentiment => FEAR_GREED_SENTIMENTS.includes(value as FearGreedSentiment);
const indexValue = (value: unknown): value is number => Number.isInteger(value) && (value as number) >= 0 && (value as number) <= 100;

const fearGreed = (index: Record<string, unknown> | null): MarketOverview['fearGreed'] => {
  const value = index?.value, label = index?.sentiment;
  return indexValue(value) && isSentiment(label) ? { value, sentiment: label } : null;
};

/** CoinGecko `GET /global`: `data.total_market_cap.usd`, `data.market_cap_change_percentage_24h_usd`, `data.fear_and_greed_index`. */
export function marketFromGlobal(body: unknown): Pick<MarketOverview, 'marketCap' | 'fearGreed'> {
  const data = record(record(body)?.data);
  const usd = record(data?.total_market_cap)?.usd;
  return {
    marketCap: positive(usd) ? { usd, change24h: change(data?.market_cap_change_percentage_24h_usd) } : null,
    fearGreed: fearGreed(record(data?.fear_and_greed_index)),
  };
}

/** CoinGecko `GET /simple/price?ids=bitcoin,ethereum,solana&vs_currencies=usd&include_24hr_change=true`; an asset without a price is left out. */
export function pricesFromSimplePrice(body: unknown): MarketOverview['prices'] {
  const root = record(body);
  const prices = MARKET_ASSETS.flatMap(asset => {
    const entry = record(root?.[asset.id]), usd = entry?.usd;
    return positive(usd) ? [{ symbol: asset.symbol, usd, change24h: change(entry?.usd_24h_change) }] : [];
  });
  return prices.length ? prices : null;
}

/** The route's own answer, read back in the browser with the same rules (anything else: the cards say the data is unavailable). */
export function marketOverviewFrom(value: unknown): MarketOverview | null {
  const root = record(value);
  if (!root) return null;
  const cap = record(root.marketCap), capUsd = cap?.usd;
  const prices = Array.isArray(root.prices) ? root.prices.flatMap((item: unknown) => {
    const entry = record(item), usd = entry?.usd, symbol = MARKET_ASSETS.find(asset => asset.symbol === entry?.symbol)?.symbol;
    return symbol && positive(usd) ? [{ symbol, usd, change24h: change(entry?.change24h) }] : [];
  }) : [];
  return {
    marketCap: positive(capUsd) ? { usd: capUsd, change24h: change(cap?.change24h) } : null,
    prices: prices.length ? prices : null,
    fearGreed: fearGreed(record(root.fearGreed)),
  };
}
