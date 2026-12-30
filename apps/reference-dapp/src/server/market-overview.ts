// SPDX-License-Identifier: AGPL-3.0-only
/**
 * V2 home market cards (Build 10, Build 13, Build 14): the global crypto market (cap, 24h change and volume, BTC dominance, the last 24 hours of
 * market cap, CoinGecko's own Fear & Greed index) and BTC/ETH/SOL prices from CoinGecko, read by the server with the owner's key, served by
 * `GET /api/market/overview`. (Build 14: the index is CoinGecko's, consistent with the CoinGecko page the card links to; Alternative.me is no
 * longer read.) Informational only: no quote, simulation, review, signature or execution reads these values.
 *
 * - `COINGECKO_API_KEY` is named here alone (`provider-boundary.test.ts`) and sent only as CoinGecko's key header, from the server; the
 *   browser receives the validated values. `COINGECKO_API_PLAN` names the key's plan: `demo` (default, api.coingecko.com) or `pro`
 *   (pro-api.coingecko.com, every paid plan). It must match the key: CoinGecko refuses a paid key on the Demo host (HTTP 400, error 10010).
 *   Without a usable key or with any other plan, nothing is requested and the cards say the data is unavailable.
 * - Each source is read through Next's shared Data Cache (`force-cache`: on Vercel, shared by the deployment's instances; concurrent misses wait
 *   on one lock; only 200 answers are kept; a stale answer is served while one refresh runs): CoinGecko at most once per 15 minutes per source.
 *   Each instance also holds each source's last read 5 minutes and shares one refresh between concurrent requests.
 * - A refusal (400 — CoinGecko's answer to a key on the wrong plan's host —, 401, 403, 429) leaves that source alone for 15 minutes (or its
 *   longer `Retry-After`, at most 1 hour); any other failure is retried after 2 minutes. Other sources are unaffected.
 * - The sources are independent: one failing leaves the others' cards shown. A missing or malformed value is null, never filled in. The
 *   market-cap history comes only from CoinGecko's chart, which paid plans offer; without it the card shows BTC dominance instead.
 */
import { MARKET_ASSETS, fearGreedFromGlobal, marketCapHistoryFrom, marketFromGlobal, pricesFromSimplePrice, type MarketOverview }
  from '../domain/market-overview';
import { QUOTA_HEADER, quotaFetch } from './coingecko-quota';
import { isHostedDeployment } from './deployment';

type Env = Readonly<Record<string, string | undefined>>;
type Fetch = (url: string, init: RequestInit) => Promise<Response>;

const PLANS = {
  demo: { base: 'https://api.coingecko.com/api/v3', header: 'x-cg-demo-api-key' },
  pro: { base: 'https://pro-api.coingecko.com/api/v3', header: 'x-cg-pro-api-key' },
} as const;
/** CoinGecko's answers are shared for 15 minutes and held by an instance 5 minutes; a failed read is held per its kind. */
export const MARKET_SHARED_REVALIDATE_S = 15 * 60;
/** On the Demo plan the cards' shared answers last twice as long: its month has 10,000 calls (`coingecko-quota.ts`). */
export const DEMO_SHARED_REVALIDATE_S = 30 * 60;
export const MARKET_WINDOW_MS = 5 * 60_000;
export const MARKET_RETRY_MS = 2 * 60_000;
export const MARKET_LIMITED_MS = 15 * 60_000;
const MARKET_LIMITED_MAX_MS = 60 * 60_000;
const TIMEOUT_MS = 5_000;
const PRICES_PATH = `/simple/price?ids=${MARKET_ASSETS.map(asset => asset.id).join(',')}&vs_currencies=usd&include_24hr_change=true&include_last_updated_at=true`;

/**
 * CG-009: the loopback fixture server of the browser tests (`e2e/coingecko-harness.mjs`, `FLOFI_COINGECKO_HARNESS=MOCKED_LOOPBACK_ONLY`): MOCKED data
 * on a fixed loopback port, refused on every hosted deployment, and never evidence of live market data.
 */
export const COINGECKO_HARNESS_BASE = 'http://127.0.0.1:8572/api/v3';
export type CoinGeckoConfig = { readonly base: string; readonly header: string; readonly key: string };

/** The configured key and plan, or null (not configured, or unusable: never another plan or endpoint guessed). */
export function coinGeckoConfig(env: Env): CoinGeckoConfig | null {
  const key = env.COINGECKO_API_KEY ?? '', plan = env.COINGECKO_API_PLAN ?? 'demo';
  if (plan !== 'demo' && plan !== 'pro') return null;
  // CG-009: the browser tests' fixture server stands in for CoinGecko on loopback; a hosted deployment never uses it (then: not configured).
  if (env.FLOFI_COINGECKO_HARNESS === 'MOCKED_LOOPBACK_ONLY')
    return isHostedDeployment(env) ? null : { base: COINGECKO_HARNESS_BASE, header: PLANS[plan].header, key: 'mocked-loopback-harness' };
  if (!/^[\x21-\x7e]{8,256}$/.test(key)) return null;
  return { ...PLANS[plan], key };
}
/** Whether this process reads the browser tests' fixture server in place of CoinGecko: what it then reads is MOCKED evidence, never a public read. */
export const coinGeckoHarness = (env: Env) => coinGeckoConfig(env)?.base === COINGECKO_HARNESS_BASE;

/** Whether every card has its value (the market-cap history is optional: plans without CoinGecko's chart never have it). */
export const completeOverview = (overview: MarketOverview) =>
  Boolean(overview.marketCap && overview.fearGreed && overview.prices?.length === MARKET_ASSETS.length);

/** A source's refusal: how long to leave it alone (rate limit, quota, key or plan: 15 minutes or its longer `Retry-After`, at most 1 hour). */
// Erasable syntax only (no parameter property): the Railway API and worker load this module on plain Node type stripping (CG-008).
class SourceRefused extends Error {
  readonly pause: number;
  constructor(pause: number) { super('MARKET_SOURCE_FAILED'); this.pause = pause; }
}
export function refusalPause(response: Pick<Response, 'status' | 'headers'>): number {
  if (![400, 401, 403, 429].includes(response.status) || response.headers.has(QUOTA_HEADER)) return MARKET_RETRY_MS;
  const after = Number(response.headers.get('retry-after'));
  return Math.min(Math.max(MARKET_LIMITED_MS, Number.isFinite(after) ? after * 1000 : 0), MARKET_LIMITED_MAX_MS);
}

type SourceKey = 'global' | 'history' | 'prices';
type Source = { readonly key: SourceKey; readonly hold: number; readonly revalidate: number; url(config: CoinGeckoConfig): string;
  headers(config: CoinGeckoConfig): Record<string, string>; parse(body: unknown): unknown };
const coinGecko = (key: SourceKey, path: string, parse: (body: unknown) => unknown): Source => ({ key, hold: MARKET_WINDOW_MS,
  revalidate: MARKET_SHARED_REVALIDATE_S, url: config => `${config.base}${path}`, headers: config => ({ [config.header]: config.key }), parse });
const SOURCES: readonly Source[] = [
  // One read of /global gives the market-cap card and the Fear & Greed card; either part may be missing on its own.
  coinGecko('global', '/global', body => { const marketCap = marketFromGlobal(body), fearGreed = fearGreedFromGlobal(body);
    return marketCap || fearGreed ? { marketCap, fearGreed } : null; }),
  coinGecko('history', '/global/market_cap_chart?days=1', marketCapHistoryFrom),
  coinGecko('prices', PRICES_PATH, pricesFromSimplePrice),
];

export function createMarketOverviewReader({ env, fetcher = fetch, now = Date.now }: { env: Env; fetcher?: Fetch; now?: () => number }) {
  const held = new Map<SourceKey, { readonly value: unknown; readonly until: number }>();
  let pending: Promise<MarketOverview> | null = null;

  async function read(source: Source, config: CoinGeckoConfig): Promise<unknown> {
    const response = await fetcher(source.url(config), {
      headers: { accept: 'application/json', ...source.headers(config) }, cache: 'force-cache', next: { revalidate: demo() ? DEMO_SHARED_REVALIDATE_S : source.revalidate },
      redirect: 'error', signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!response.ok) throw new SourceRefused(refusalPause(response));
    return source.parse(await response.json());
  }
  const value = (key: SourceKey) => held.get(key)?.value ?? null;
  const overview = (): MarketOverview => {
    const global = value('global') as Pick<MarketOverview, 'marketCap' | 'fearGreed'> | null;
    return { marketCap: global?.marketCap ?? null, marketCapHistory: value('history') as MarketOverview['marketCapHistory'],
      prices: value('prices') as MarketOverview['prices'], fearGreed: global?.fearGreed ?? null };
  };
  // The market-cap chart is a paid endpoint: on the Demo plan it is never asked (a refusal costs a call), and the card shows BTC dominance.
  const demo = () => (env.COINGECKO_API_PLAN ?? 'demo') === 'demo' && !coinGeckoHarness(env);
  const due = () => SOURCES.filter(source => !(demo() && source.key === 'history') && !(now() < (held.get(source.key)?.until ?? 0)));

  async function refresh(config: CoinGeckoConfig): Promise<MarketOverview> {
    await Promise.all(due().map(async source => {
      try {
        const parsed = await read(source, config);
        held.set(source.key, { value: parsed, until: now() + (parsed === null ? MARKET_RETRY_MS : source.hold) });
      } catch (error) {
        held.set(source.key, { value: null, until: now() + (error instanceof SourceRefused ? error.pause : MARKET_RETRY_MS) });
      }
    }));
    return overview();
  }

  /** Each source's held read while it lasts, else one shared refresh of the sources that are due; null when CoinGecko is not configured. */
  return async function readMarketOverview(): Promise<MarketOverview | null> {
    const config = coinGeckoConfig(env);
    if (!config) return null;
    if (!due().length) return overview();
    pending ??= refresh(config).finally(() => { pending = null; });
    return pending;
  };
}

export const readMarketOverview = createMarketOverviewReader({ env: process.env, fetcher: quotaFetch(url => url.includes('/simple/price?') ? 'ESSENTIAL' : 'OPEN') });
