// SPDX-License-Identifier: AGPL-3.0-only
/**
 * V2 home market cards (Build 10): total crypto market cap, BTC/ETH/SOL prices and the Fear & Greed index, read from CoinGecko by the
 * server with the owner's key and served by `GET /api/market/overview`. Informational only: no quote, simulation, review, signature or
 * execution reads these values.
 *
 * - `COINGECKO_API_KEY` is named here alone (`provider-boundary.test.ts`) and sent only as CoinGecko's key header, from the server; the
 *   browser receives the validated values. `COINGECKO_API_PLAN` names the key's plan: `demo` (default, api.coingecko.com) or `pro`
 *   (pro-api.coingecko.com). Without a usable key or with any other plan, nothing is requested and the cards say the data is unavailable.
 * - One read per window per server instance, shared by concurrent requests; a read with a missing part is retried after a shorter window.
 * - The two sources are read independently: one failing leaves the other's cards shown. A missing or malformed value is null, never filled in.
 */
import { MARKET_ASSETS, marketFromGlobal, pricesFromSimplePrice, type MarketOverview } from '../domain/market-overview';

type Env = Readonly<Record<string, string | undefined>>;
type Fetch = (url: string, init: RequestInit) => Promise<Response>;

const PLANS = {
  demo: { base: 'https://api.coingecko.com/api/v3', header: 'x-cg-demo-api-key' },
  pro: { base: 'https://pro-api.coingecko.com/api/v3', header: 'x-cg-pro-api-key' },
} as const;
/** A complete read is kept 5 minutes (two CoinGecko calls per window); a partial or failed one is retried after 1 minute. */
export const MARKET_WINDOW_MS = 5 * 60_000;
export const MARKET_RETRY_MS = 60_000;
const TIMEOUT_MS = 5_000;
const PRICES_PATH = `/simple/price?ids=${MARKET_ASSETS.map(asset => asset.id).join(',')}&vs_currencies=usd&include_24hr_change=true`;

export type CoinGeckoConfig = { readonly base: string; readonly header: string; readonly key: string };

/** The configured key and plan, or null (not configured, or unusable: never another plan or endpoint guessed). */
export function coinGeckoConfig(env: Env): CoinGeckoConfig | null {
  const key = env.COINGECKO_API_KEY ?? '', plan = env.COINGECKO_API_PLAN ?? 'demo';
  if (!/^[\x21-\x7e]{8,256}$/.test(key) || (plan !== 'demo' && plan !== 'pro')) return null;
  return { ...PLANS[plan], key };
}

/** Whether every card has its value (such a read is kept for the full window). */
export const completeOverview = (overview: MarketOverview) =>
  Boolean(overview.marketCap && overview.fearGreed && overview.prices?.length === MARKET_ASSETS.length);

export function createMarketOverviewReader({ env, fetcher = fetch, now = Date.now }: { env: Env; fetcher?: Fetch; now?: () => number }) {
  let kept: { overview: MarketOverview; until: number } | null = null, pending: Promise<MarketOverview> | null = null;

  async function read(config: CoinGeckoConfig, path: string): Promise<unknown> {
    const response = await fetcher(`${config.base}${path}`, {
      headers: { accept: 'application/json', [config.header]: config.key }, cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!response.ok) throw new Error('MARKET_SOURCE_FAILED');
    return response.json();
  }

  async function refresh(config: CoinGeckoConfig): Promise<MarketOverview> {
    const [global, prices] = await Promise.allSettled([read(config, '/global'), read(config, PRICES_PATH)]);
    const overview: MarketOverview = {
      ...(global.status === 'fulfilled' ? marketFromGlobal(global.value) : { marketCap: null, fearGreed: null }),
      prices: prices.status === 'fulfilled' ? pricesFromSimplePrice(prices.value) : null,
    };
    kept = { overview, until: now() + (completeOverview(overview) ? MARKET_WINDOW_MS : MARKET_RETRY_MS) };
    return overview;
  }

  /** The kept read while its window lasts, else one shared refresh; null when CoinGecko is not configured. */
  return async function readMarketOverview(): Promise<MarketOverview | null> {
    const config = coinGeckoConfig(env);
    if (!config) return null;
    if (kept && now() < kept.until) return kept.overview;
    pending ??= refresh(config).finally(() => { pending = null; });
    return pending;
  };
}

export const readMarketOverview = createMarketOverviewReader({ env: process.env });
