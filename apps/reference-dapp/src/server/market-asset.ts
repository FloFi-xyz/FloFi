// SPDX-License-Identifier: AGPL-3.0-only
/**
 * Build 14 — CoinGecko market information for one asset of the V2 token selector (`GET /api/market/asset`), read on demand when the owner
 * lingers on a token, with the configuration, shared cache and refusal rules of the home market cards (`server/market-overview.ts`; the key is
 * named there alone and sent only as CoinGecko's header). Informational only: no quote, simulation, review, signature or execution reads it.
 *
 * - The asset is named by its canonical identity (`domain/market-asset.ts`): a native coin is CoinGecko's native coin of that platform; a
 *   contract is looked up by platform and address and accepted only when CoinGecko lists exactly that contract (and its decimals, when stated).
 * - Two reads per asset, each through Next's shared Data Cache for 15 minutes: the coin (price, 24h change, volume, market cap) and its 24h
 *   prices. Each instance holds an asset 5 minutes (an asset CoinGecko does not list, 1 hour), shares one read between concurrent requests and
 *   keeps at most 300 assets.
 * - A refusal (400, 401, 403, 429) pauses every asset read of this instance for 15 minutes (or a longer `Retry-After`, at most 1 hour): hovering
 *   many tokens never turns into many refused requests. Another failure is retried after 2 minutes. The chart is optional: without it the
 *   preview shows the rest.
 */
import { marketAssetFromCoin, marketAssetKey, MARKET_ASSET_PLATFORMS, priceHistoryFrom, type MarketAsset, type MarketAssetIdentity }
  from '../domain/market-asset';
import { quotaFetch } from './coingecko-quota';
import { coinGeckoConfig, MARKET_RETRY_MS, MARKET_SHARED_REVALIDATE_S, MARKET_WINDOW_MS, refusalPause, type CoinGeckoConfig } from './market-overview';

type Env = Readonly<Record<string, string | undefined>>;
type Fetch = (url: string, init: RequestInit) => Promise<Response>;
export type MarketAssetRead = { readonly kind: 'FOUND'; readonly asset: MarketAsset } | { readonly kind: 'UNMAPPED' } | { readonly kind: 'UNAVAILABLE' };

export const MARKET_ASSET_UNMAPPED_MS = 60 * 60_000;
const MARKET_ASSET_ENTRIES = 300;
const TIMEOUT_MS = 5_000;
const LEAN = 'localization=false&tickers=false&community_data=false&developer_data=false&sparkline=false';

// Fields declared and assigned by hand: the worker loads this module on plain Node, which refuses TypeScript parameter properties.
class Refused extends Error {
  readonly status: number;
  readonly pause: number;
  constructor(status: number, pause: number) { super('MARKET_ASSET_SOURCE_FAILED'); this.status = status; this.pause = pause; }
}

export function createMarketAssetReader({ env, fetcher = fetch, now = Date.now }: { env: Env; fetcher?: Fetch; now?: () => number }) {
  const held = new Map<string, { readonly read: MarketAssetRead; readonly until: number }>();
  const pending = new Map<string, Promise<MarketAssetRead>>();
  let pausedUntil = 0;

  async function get(config: CoinGeckoConfig, path: string): Promise<unknown> {
    const response = await fetcher(`${config.base}${path}`, {
      headers: { accept: 'application/json', [config.header]: config.key }, cache: 'force-cache', next: { revalidate: MARKET_SHARED_REVALIDATE_S },
      redirect: 'error', signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!response.ok) throw new Refused(response.status, refusalPause(response));
    return response.json();
  }
  const hold = (key: string, read: MarketAssetRead, ms: number) => {
    held.delete(key);
    held.set(key, { read, until: now() + ms });
    while (held.size > MARKET_ASSET_ENTRIES) held.delete(held.keys().next().value!);
    return read;
  };

  async function lookup(config: CoinGeckoConfig, identity: MarketAssetIdentity, key: string): Promise<MarketAssetRead> {
    const { platform, native } = MARKET_ASSET_PLATFORMS[identity.chain]!;
    try {
      const coin = marketAssetFromCoin(await get(config, identity.asset === 'native' ? `/coins/${native}?${LEAN}`
        : `/coins/${platform}/contract/${identity.asset}?${LEAN}`), identity);
      if (!coin) return hold(key, { kind: 'UNMAPPED' }, MARKET_ASSET_UNMAPPED_MS);
      const history = await get(config, `/coins/${coin.id}/market_chart?vs_currency=usd&days=1`).then(priceHistoryFrom, (error: unknown) => {
        if (error instanceof Refused && error.pause > MARKET_RETRY_MS) pausedUntil = Math.max(pausedUntil, now() + error.pause);
        return null;
      });
      return hold(key, { kind: 'FOUND', asset: { ...coin, history } }, MARKET_WINDOW_MS);
    } catch (error) {
      // CoinGecko answers 404 for a contract it does not list.
      if (error instanceof Refused && error.status === 404) return hold(key, { kind: 'UNMAPPED' }, MARKET_ASSET_UNMAPPED_MS);
      const pause = error instanceof Refused ? error.pause : MARKET_RETRY_MS;
      if (pause > MARKET_RETRY_MS) pausedUntil = Math.max(pausedUntil, now() + pause);
      return hold(key, { kind: 'UNAVAILABLE' }, pause);
    }
  }

  /** The held read while it lasts, else one shared lookup; null when CoinGecko is not configured. */
  return async function readMarketAsset(identity: MarketAssetIdentity): Promise<MarketAssetRead | null> {
    const config = coinGeckoConfig(env);
    if (!config) return null;
    const key = marketAssetKey(identity), kept = held.get(key);
    if (kept && now() < kept.until) return kept.read;
    if (now() < pausedUntil) return { kind: 'UNAVAILABLE' };
    let read = pending.get(key);
    if (!read) {
      read = lookup(config, identity, key).finally(() => pending.delete(key));
      pending.set(key, read);
    }
    return read;
  };
}

/** A native coin's own price values balances; a contract's preview and every chart are browsing. */
export const readMarketAsset = createMarketAssetReader({ env: process.env, fetcher: quotaFetch(url => /\/coins\/[a-z0-9-]+\?/.test(url) ? 'ESSENTIAL' : 'OPEN') });
