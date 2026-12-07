// SPDX-License-Identifier: AGPL-3.0-only
/**
 * V2 home market cards (Build 10): total crypto market cap, BTC/ETH/SOL prices and the Fear & Greed index, read from CoinGecko by the
 * server with the owner's key and served by `GET /api/market/overview`. Informational only: no quote, simulation, review, signature or
 * execution reads these values.
 *
 * - `COINGECKO_API_KEY` is named here alone (`provider-boundary.test.ts`) and sent only as CoinGecko's key header, from the server; the
 *   browser receives the validated values. `COINGECKO_API_PLAN` names the key's plan: `demo` (default, api.coingecko.com) or `pro`
 *   (pro-api.coingecko.com). Without a usable key or with any other plan, nothing is requested and the cards say the data is unavailable.
 * - Build 11: CoinGecko is asked at most once per 15 minutes per source through Next's shared Data Cache (`force-cache`, revalidate 15 min: on
 *   Vercel, shared by the deployment's instances; concurrent misses wait on one lock; only 200 answers are kept, and a stale answer is served
 *   while one refresh runs). Each instance also keeps its read for 5 minutes and shares one refresh between concurrent requests, so it consults
 *   the shared cache, and through it CoinGecko, at most once per window.
 * - A rate-limit, quota or key refusal (429, 401, 403) is not retried for 15 minutes (or the source's longer `Retry-After`, at most 1 hour);
 *   any other failure after 2 minutes.
 * - The two sources are read independently: one failing leaves the other's cards shown. A missing or malformed value is null, never filled in.
 */
import { MARKET_ASSETS, marketFromGlobal, pricesFromSimplePrice, type MarketOverview } from '../domain/market-overview';

type Env = Readonly<Record<string, string | undefined>>;
type Fetch = (url: string, init: RequestInit) => Promise<Response>;

const PLANS = {
  demo: { base: 'https://api.coingecko.com/api/v3', header: 'x-cg-demo-api-key' },
  pro: { base: 'https://pro-api.coingecko.com/api/v3', header: 'x-cg-pro-api-key' },
} as const;
/** CoinGecko's answers are shared for 15 minutes; an instance keeps a complete read 5 minutes, a failed one per its kind. */
export const MARKET_SHARED_REVALIDATE_S = 15 * 60;
export const MARKET_WINDOW_MS = 5 * 60_000;
export const MARKET_RETRY_MS = 2 * 60_000;
export const MARKET_LIMITED_MS = 15 * 60_000;
const MARKET_LIMITED_MAX_MS = 60 * 60_000;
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

/** A source's refusal: how long to leave it alone (rate limit, quota or key: 15 minutes or its longer `Retry-After`, at most 1 hour). */
class SourceRefused extends Error {
  constructor(readonly pause: number) { super('MARKET_SOURCE_FAILED'); }
}
export function refusalPause(response: Pick<Response, 'status' | 'headers'>): number {
  if (response.status !== 429 && response.status !== 401 && response.status !== 403) return MARKET_RETRY_MS;
  const after = Number(response.headers.get('retry-after'));
  return Math.min(Math.max(MARKET_LIMITED_MS, Number.isFinite(after) ? after * 1000 : 0), MARKET_LIMITED_MAX_MS);
}

export function createMarketOverviewReader({ env, fetcher = fetch, now = Date.now }: { env: Env; fetcher?: Fetch; now?: () => number }) {
  let kept: { overview: MarketOverview; until: number } | null = null, pending: Promise<MarketOverview> | null = null;

  async function read(config: CoinGeckoConfig, path: string): Promise<unknown> {
    const response = await fetcher(`${config.base}${path}`, {
      headers: { accept: 'application/json', [config.header]: config.key }, cache: 'force-cache', next: { revalidate: MARKET_SHARED_REVALIDATE_S },
      redirect: 'error', signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!response.ok) throw new SourceRefused(refusalPause(response));
    return response.json();
  }

  async function refresh(config: CoinGeckoConfig): Promise<MarketOverview> {
    const [global, prices] = await Promise.allSettled([read(config, '/global'), read(config, PRICES_PATH)]);
    const overview: MarketOverview = {
      ...(global.status === 'fulfilled' ? marketFromGlobal(global.value) : { marketCap: null, fearGreed: null }),
      prices: prices.status === 'fulfilled' ? pricesFromSimplePrice(prices.value) : null,
    };
    const pauses = [global, prices].flatMap(result => result.status === 'rejected' ? [result.reason instanceof SourceRefused ? result.reason.pause : MARKET_RETRY_MS] : []);
    kept = { overview, until: now() + (pauses.length ? Math.max(...pauses) : completeOverview(overview) ? MARKET_WINDOW_MS : MARKET_RETRY_MS) };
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
