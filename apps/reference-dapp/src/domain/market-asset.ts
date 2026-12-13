// SPDX-License-Identifier: AGPL-3.0-only
/**
 * Build 14 — market information for one token of the V2 token selector (the hover preview): CoinGecko's price, 24h change, 24h volume, market
 * cap and last-24-hours prices, read by the server (`server/market-asset.ts`) for an asset named by its canonical identity — the network's chain
 * and the asset's contract (or the network's native coin) — never by its ticker. Informational only: no quote, simulation, review, signature or
 * execution reads these values. This module holds no key and no endpoint, so the browser may import it.
 */
import { SOLANA_MAINNET_CHAIN } from '@defi-workflow-engine/action-registry';
import { BITCOIN_MAINNET } from '@defi-workflow-engine/workflow-contracts';

/**
 * The networks whose assets can be looked up, by chain: CoinGecko's asset platform (contract lookups) and the platform's native coin, as
 * CoinGecko's own `/asset_platforms` lists them (read 2026-12-07: ethereum 1, base 8453, arbitrum-one 42161 and robinhood 4663 have the native
 * coin `ethereum`; solana has `solana`). Bitcoin has no contracts; its native coin is `bitcoin`. Test networks have no market data.
 */
export const MARKET_ASSET_PLATFORMS: Readonly<Record<string, { readonly platform: string | null; readonly native: string }>> = Object.freeze({
  'eip155:1': { platform: 'ethereum', native: 'ethereum' },
  'eip155:8453': { platform: 'base', native: 'ethereum' },
  'eip155:42161': { platform: 'arbitrum-one', native: 'ethereum' },
  'eip155:4663': { platform: 'robinhood', native: 'ethereum' },
  [SOLANA_MAINNET_CHAIN]: { platform: 'solana', native: 'solana' },
  [BITCOIN_MAINNET]: { platform: null, native: 'bitcoin' },
});
/** At most this many of CoinGecko's 24h price points are drawn (every n-th of its five-minute points, the last always kept). */
export const PRICE_HISTORY_POINTS = 72;

export type MarketAssetIdentity = { readonly chain: string; readonly asset: 'native' | string; readonly decimals: number | null };
export type MarketAsset = {
  /** CoinGecko's coin id and the slug of its page (https://www.coingecko.com/en/coins/<slug>). */
  readonly id: string; readonly slug: string;
  readonly usd: number | null; readonly change24h: number | null; readonly volume24hUsd: number | null; readonly marketCapUsd: number | null;
  /** CoinGecko's USD prices over the last 24 hours, oldest first; null when it sent none. */
  readonly history: readonly number[] | null;
  /** When CoinGecko last updated these figures (`market_data.last_updated`, ISO); null or absent when it stated none. */
  readonly updatedAt?: string | null;
};
/** `updatedAt` when CoinGecko stated a valid time (absent otherwise, so earlier answers keep their exact shape). */
const updated = (value: unknown): { readonly updatedAt?: string } =>
  typeof value === 'string' && value.length <= 40 && Number.isFinite(Date.parse(value)) ? { updatedAt: new Date(value).toISOString() } : {};

const EVM_ADDRESS = /^0x[0-9a-fA-F]{40}$/, SOLANA_MINT = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/, SLUG = /^[a-z0-9][a-z0-9-]{0,99}$/;
const record = (value: unknown): Record<string, unknown> | null =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
const positive = (value: unknown): number | null => typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null;
const finite = (value: unknown): number | null => typeof value === 'number' && Number.isFinite(value) ? value : null;

/** The identity a request names, or null (an unknown network, a malformed contract, or a contract on a network without contracts). */
export function marketAssetIdentity(chain: unknown, asset: unknown, decimals: unknown): MarketAssetIdentity | null {
  if (typeof chain !== 'string' || !Object.hasOwn(MARKET_ASSET_PLATFORMS, chain) || typeof asset !== 'string') return null;
  const places = decimals === null || decimals === undefined || decimals === '' ? null : Number(decimals);
  if (places !== null && !(Number.isInteger(places) && places >= 0 && places <= 36)) return null;
  if (asset === 'native') return { chain, asset, decimals: places };
  const { platform } = MARKET_ASSET_PLATFORMS[chain]!;
  if (!platform) return null;
  const valid = chain === SOLANA_MAINNET_CHAIN ? SOLANA_MINT.test(asset) : EVM_ADDRESS.test(asset);
  return valid ? { chain, asset: chain === SOLANA_MAINNET_CHAIN ? asset : asset.toLowerCase(), decimals: places } : null;
}
export const marketAssetKey = (identity: MarketAssetIdentity) => `${identity.chain}|${identity.asset}|${identity.decimals ?? ''}`;
export const coinGeckoAssetPage = (slug: string) => `https://www.coingecko.com/en/coins/${slug}`;

/**
 * CoinGecko's coin data (`/coins/{id}` or `/coins/{platform}/contract/{address}`) for this identity, or null. A contract is accepted only when
 * CoinGecko lists exactly that contract on that platform, and with the same decimals when it states them (a verified mapping); a native coin
 * only when CoinGecko answered for the platform's native coin id.
 */
export function marketAssetFromCoin(body: unknown, identity: MarketAssetIdentity): Omit<MarketAsset, 'history'> | null {
  const coin = record(body), id = coin?.id, entry = MARKET_ASSET_PLATFORMS[identity.chain];
  if (!coin || !entry || typeof id !== 'string' || !SLUG.test(id)) return null;
  if (identity.asset === 'native') { if (id !== entry.native) return null; } else {
    const listed = record(coin.platforms)?.[entry.platform ?? ''], detail = record(record(coin.detail_platforms)?.[entry.platform ?? '']);
    const same = typeof listed === 'string' && (identity.chain === SOLANA_MAINNET_CHAIN ? listed === identity.asset : listed.toLowerCase() === identity.asset);
    const places = detail?.decimal_place;
    if (!same || (typeof places === 'number' && identity.decimals !== null && places !== identity.decimals)) return null;
  }
  const market = record(coin.market_data), usd = (field: string) => positive(record(market?.[field])?.usd);
  const slug = typeof coin.web_slug === 'string' && SLUG.test(coin.web_slug) ? coin.web_slug : id;
  return { id, slug, usd: usd('current_price'), change24h: finite(market?.price_change_percentage_24h), volume24hUsd: usd('total_volume'),
    marketCapUsd: usd('market_cap'), ...updated(market?.last_updated ?? coin.last_updated) };
}

/** CoinGecko's `/coins/{id}/market_chart?vs_currency=usd&days=1` prices, oldest first, thinned to every n-th point (the last kept), or null. */
export function priceHistoryFrom(body: unknown): readonly number[] | null {
  const points = record(body)?.prices;
  if (!Array.isArray(points) || points.length < 2) return null;
  const pairs = points.map(point => Array.isArray(point) && point.length === 2 ? [positive(point[0]), positive(point[1])] as const : [null, null] as const);
  if (pairs.some(([time, price]) => time === null || price === null)) return null;
  const sorted = [...pairs as (readonly [number, number])[]].sort((a, b) => a[0] - b[0]);
  if (sorted.some((point, index) => index > 0 && point[0] === sorted[index - 1]![0])) return null;
  const step = Math.ceil(sorted.length / PRICE_HISTORY_POINTS);
  return sorted.filter((_, index) => index % step === 0 || index === sorted.length - 1).map(([, price]) => price);
}

/** The route's own answer, read back in the browser with the same rules. */
export function marketAssetFrom(value: unknown): MarketAsset | null {
  const asset = record(value), id = asset?.id, slug = asset?.slug, history = asset?.history;
  if (typeof id !== 'string' || !SLUG.test(id) || typeof slug !== 'string' || !SLUG.test(slug)) return null;
  const points = Array.isArray(history) && history.length >= 2 && history.length <= PRICE_HISTORY_POINTS + 1 && history.every(point => positive(point) !== null)
    ? history as number[] : null;
  return { id, slug, usd: positive(asset?.usd), change24h: finite(asset?.change24h), volume24hUsd: positive(asset?.volume24hUsd),
    marketCapUsd: positive(asset?.marketCapUsd), history: points, ...updated(asset?.updatedAt) };
}
