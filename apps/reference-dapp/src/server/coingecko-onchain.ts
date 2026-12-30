// SPDX-License-Identifier: AGPL-3.0-only
/**
 * CG-001 — CoinGecko's onchain (GeckoTerminal) market data, read by the server with the owner's CoinGecko key and plan
 * (`coinGeckoConfig` in `server/market-overview.ts`, where the key alone is named). Informational only: no quote, simulation, review,
 * signature or execution reads it, and its reference prices never replace an executable protocol quote. No route serves it yet.
 *
 * Endpoints (each answer's contract is in `domain/onchain-market.ts`). Demo and paid plans:
 * - `trending_pools`: `/onchain/networks/{network}/trending_pools` (pages 1 to 10; later pages need CoinGecko's Analyst plan).
 * - `token`: `/onchain/networks/{network}/tokens/{address}?include=top_pools` (token market data and its most liquid pools).
 * - `token_info`: `/onchain/networks/{network}/tokens/{address}/info` (token metadata).
 * - CG-002 `new_pools`: `/onchain/networks/{network}/new_pools` (pools created in the past 48 hours; pages 1 to 10).
 * - `top_pools`: `/onchain/networks/{network}/pools?sort=h24_volume_usd_desc` (the network's most traded pools; pages 1 to 10).
 * - CG-002 `search_pools`: `/onchain/search/pools?query=…&network=…` (by pool address, token name, symbol or address; pages 1 to 10).
 * - CG-003 `token_pools`: `/onchain/networks/{network}/tokens/{address}/pools` (a token's top pools by liquidity and 24h volume).
 * - CG-003 `pool_ohlcv`: `/onchain/networks/{network}/pools/{pool}/ohlcv/{timeframe}` (one pool's chart, for the token asked).
 * - CG-003 `pool_trades`: `/onchain/networks/{network}/pools/{pool}/trades` (a pool's last 300 trades of the past 24 hours).
 * Analyst plan and above only (CoinGecko's Analyst, Lite, Pro, Enterprise; never asked on the Demo plan, and a paid plan below Analyst
 * answers "paid plan required"):
 * - CG-002 `megafilter`: `/onchain/pools/megafilter?networks=…` (CoinGecko's own filtering and sorting of a network's pools).
 * - CG-003 `token_ohlcv`: `/onchain/networks/{network}/tokens/{address}/ohlcv/{timeframe}` (the token's chart, from its most liquid pool).
 * - CG-003 `token_trades`: `/onchain/networks/{network}/tokens/{address}/trades` (the token's trades across its pools, past 24 hours).
 * - CG-003 `top_holders`: `/onchain/networks/{network}/tokens/{address}/top_holders` (beta; at most 40 holders on Solana).
 * - CG-006 `wallet_pnl`: `/onchain/wallets/{address}/pnl?networks=…` (a wallet's realized and unrealized PnL, all-time, per token).
 * CG-006, every plan: `token_price`: `/onchain/simple/networks/{network}/token_price/{addresses}` (reference prices of up to
 * TOKEN_PRICE_BATCH tokens at once, with their 24h change).
 *
 * Reliability, per answer kind (`ONCHAIN_CACHE_POLICIES`): each read goes through Next's shared Data Cache for the endpoint's window, an
 * instance holds the answer as long and shares one request between concurrent callers. A timeout, network failure or 5xx is retried once
 * after a short wait; any failure is then held 2 minutes. A key-level refusal (401, 403, 429, or CoinGecko's 400 for a key on the other
 * plan's host) pauses every onchain read for 15 minutes or its longer `Retry-After` (at most 1 hour, `refusalPause`); CoinGecko's "paid plan
 * required" answer pauses only that endpoint. While a read cannot be refreshed, its last valid answer is served marked stale up to the
 * endpoint's limit, then the read is unavailable; nothing is ever synthesized. Each answer states when CoinGecko produced it.
 * Outcomes carry reason codes and HTTP statuses only: never the key, a request header or CoinGecko's error text.
 */
import {
  ONCHAIN_NETWORKS, TRENDING_DURATIONS, TRENDING_MAX_PAGE, onchainPoolAddress, onchainAddress, onchainNetwork, onchainTokenIdentity, poolPageFrom, tokenMarketFrom, tokenMetadataFrom,
  trendingPoolsFrom, type OnchainPoolList, type OnchainPoolPage, type OnchainTokenIdentity, type OnchainTokenMarket, type OnchainTokenMetadata,
  type TrendingDuration,
} from '../domain/onchain-market';
import { ohlcvFrom, ohlcvRequest, topHoldersFrom, tradesFrom, type OhlcvRequest, type OhlcvSeries, type TopHolders, type TradeList } from '../domain/onchain-activity';
import { metered } from '../platform/operation-meter';
import { tokenPricesFrom, walletPnlFrom, type OnchainTokenPrices, type OnchainWalletPnl } from '../domain/onchain-portfolio';
import { MARKET_ASSETS, pricesFromSimplePrice, type MarketOverview } from '../domain/market-overview';
import type { MarketProvider } from '../domain/market-provider';
import { countsAgainstQuota, deploymentCoinGeckoQuota, type CoinGeckoQuota } from './coingecko-quota';
import { coinGeckoConfig, coinGeckoHarness, MARKET_LIMITED_MS, MARKET_RETRY_MS, refusalPause, type CoinGeckoConfig } from './market-overview';

type Env = Readonly<Record<string, string | undefined>>;
type Fetch = (url: string, init: RequestInit) => Promise<Response>;

export type OnchainEndpoint = 'trending_pools' | 'token' | 'token_info' | 'new_pools' | 'search_pools' | 'megafilter'
  | 'top_pools' | 'token_pools' | 'pool_ohlcv' | 'token_ohlcv' | 'pool_trades' | 'token_trades' | 'top_holders' | 'token_price' | 'coin_price' | 'wallet_pnl';
/** Endpoints CoinGecko serves only to its Analyst plan and above: never requested on the Demo plan. */
export const ANALYST_ENDPOINTS: readonly OnchainEndpoint[] = ['megafilter', 'token_ohlcv', 'token_trades', 'top_holders', 'wallet_pnl'];
export type OnchainCachePolicy = {
  /** How long an answer is served as fresh (and Next's shared cache keeps it, in seconds). */
  readonly freshMs: number; readonly sharedRevalidateS: number;
  /** How long after CoinGecko produced it a valid answer may still be served, marked stale, while refreshes fail. */
  readonly maxStaleMs: number;
  /** How long "not listed" is held. */
  readonly notFoundMs: number;
};
/** CoinGecko refreshes trending pools every 60 s on Demo (30 s paid), token data every 60 s (10 s paid), token info every 60 s. */
export const ONCHAIN_CACHE_POLICIES: Readonly<Record<OnchainEndpoint, OnchainCachePolicy>> = Object.freeze({
  trending_pools: { freshMs: 60_000, sharedRevalidateS: 60, maxStaleMs: 10 * 60_000, notFoundMs: 10 * 60_000 },
  token: { freshMs: 30_000, sharedRevalidateS: 30, maxStaleMs: 5 * 60_000, notFoundMs: 10 * 60_000 },
  token_info: { freshMs: 60 * 60_000, sharedRevalidateS: 60 * 60, maxStaleMs: 24 * 60 * 60_000, notFoundMs: 60 * 60_000 },
  // CG-002: new pools and search refresh every 60 s on Demo (30 s paid); megafilter every 30 s.
  new_pools: { freshMs: 60_000, sharedRevalidateS: 60, maxStaleMs: 10 * 60_000, notFoundMs: 10 * 60_000 },
  search_pools: { freshMs: 60_000, sharedRevalidateS: 60, maxStaleMs: 10 * 60_000, notFoundMs: 10 * 60_000 },
  top_pools: { freshMs: 60_000, sharedRevalidateS: 60, maxStaleMs: 10 * 60_000, notFoundMs: 10 * 60_000 },
  megafilter: { freshMs: 30_000, sharedRevalidateS: 30, maxStaleMs: 5 * 60_000, notFoundMs: 10 * 60_000 },
  // CG-003: charts and top pools a minute, trades 30 s, top holders (beta, slow-moving) 10 minutes.
  token_pools: { freshMs: 60_000, sharedRevalidateS: 60, maxStaleMs: 10 * 60_000, notFoundMs: 10 * 60_000 },
  pool_ohlcv: { freshMs: 60_000, sharedRevalidateS: 60, maxStaleMs: 10 * 60_000, notFoundMs: 10 * 60_000 },
  token_ohlcv: { freshMs: 60_000, sharedRevalidateS: 60, maxStaleMs: 10 * 60_000, notFoundMs: 10 * 60_000 },
  pool_trades: { freshMs: 30_000, sharedRevalidateS: 30, maxStaleMs: 5 * 60_000, notFoundMs: 10 * 60_000 },
  token_trades: { freshMs: 30_000, sharedRevalidateS: 30, maxStaleMs: 5 * 60_000, notFoundMs: 10 * 60_000 },
  top_holders: { freshMs: 10 * 60_000, sharedRevalidateS: 600, maxStaleMs: 60 * 60_000, notFoundMs: 60 * 60_000 },
  // CG-006: token prices refresh every 60 s on Demo (real time on paid plans); wallet PnL every 60 s.
  token_price: { freshMs: 60_000, sharedRevalidateS: 60, maxStaleMs: 5 * 60_000, notFoundMs: 10 * 60_000 },
  // The listed coins (BTC, ETH, SOL) by CoinGecko id: refreshed every 60 s on Demo.
  coin_price: { freshMs: 60_000, sharedRevalidateS: 60, maxStaleMs: 5 * 60_000, notFoundMs: 10 * 60_000 },
  wallet_pnl: { freshMs: 60_000, sharedRevalidateS: 60, maxStaleMs: 10 * 60_000, notFoundMs: 10 * 60_000 },
});
/** Reads a balance's value or an automation's comparison needs: they keep the Demo month's reserve. */
const ESSENTIAL: ReadonlySet<OnchainEndpoint> = new Set(['token_price', 'coin_price']);
const PRICES: ReadonlySet<OnchainEndpoint> = new Set(['token_price', 'coin_price']);
/** CoinGecko returns at most 40 top holders on Solana (50 elsewhere). */
export const TOP_HOLDERS_MAX = 40;
/** CoinGecko's megafilter sort orders (docs.coingecko.com, read 2026-12-10). */
export const MEGAFILTER_SORTS = ['m5_trending', 'h1_trending', 'h6_trending', 'h24_trending', 'h24_tx_count_desc', 'h24_tx_count_asc',
  'h24_volume_usd_desc', 'h24_volume_usd_asc', 'm5_price_change_percentage_asc', 'h1_price_change_percentage_asc', 'h6_price_change_percentage_asc',
  'h24_price_change_percentage_asc', 'm5_price_change_percentage_desc', 'h1_price_change_percentage_desc', 'h6_price_change_percentage_desc',
  'h24_price_change_percentage_desc', 'fdv_usd_asc', 'fdv_usd_desc', 'reserve_in_usd_asc', 'reserve_in_usd_desc', 'price_asc', 'price_desc',
  'pool_created_at_desc'] as const;
export type MegafilterSort = (typeof MEGAFILTER_SORTS)[number];
/** The megafilter range parameters this provider sends (others, such as taxes or holders, are not used). */
export const MEGAFILTER_RANGES = ['fdv_usd_min', 'fdv_usd_max', 'reserve_in_usd_min', 'reserve_in_usd_max', 'h24_volume_usd_min', 'h24_volume_usd_max',
  'pool_created_hour_min', 'pool_created_hour_max', 'price_change_percentage_min', 'price_change_percentage_max'] as const;
export type MegafilterRange = (typeof MEGAFILTER_RANGES)[number];
export type MegafilterQuery = {
  readonly sort?: MegafilterSort; readonly ranges?: Partial<Record<MegafilterRange, number>>;
  readonly priceChangeDuration?: TrendingDuration;
};
export const SEARCH_QUERY_MAX = 100;
/**
 * CG-006: tokens per `token_price` request. CoinGecko documents up to 100 addresses on its Analyst plan and above and states no figure for the
 * others here, so FloFi asks for 30 at a time on every plan.
 */
export const TOKEN_PRICE_BATCH = 30;
/** CG-006: token entries read from one `wallet_pnl` page (CoinGecko's largest page). */
export const WALLET_PNL_PER_PAGE = 300;
export const ONCHAIN_TIMEOUT_MS = 5_000;
export const ONCHAIN_ATTEMPTS = 2;
export const ONCHAIN_RETRY_BACKOFF_MS = 300;
const ONCHAIN_ENTRIES = 500;

export type OnchainUnavailableReason =
  /** The Demo plan's month: this read is past its share of it (`coingecko-quota.ts`); nothing was asked. */ | 'QUOTA_RESERVED'
  | 'NOT_CONFIGURED' | 'UNSUPPORTED_PLAN' | 'PLAN_MISMATCH' | 'PLAN_REQUIRED' | 'UNAUTHORIZED' | 'FORBIDDEN' | 'RATE_LIMITED'
  | 'UPSTREAM_ERROR' | 'REJECTED' | 'TIMEOUT' | 'NETWORK_ERROR' | 'INVALID_RESPONSE';
export type OnchainUnsupportedReason = 'UNSUPPORTED_NETWORK' | 'INVALID_ADDRESS' | 'INVALID_PARAMETER';
export type OnchainSource = { readonly provider: MarketProvider; readonly api: 'onchain' | 'coins' | 'dex' | 'rpc'; readonly endpoint: OnchainEndpoint; readonly network: string };
export type OnchainRead<T> =
  | {
    readonly kind: 'OK'; readonly data: T; readonly source: OnchainSource;
    /** When CoinGecko produced the answer (its `Date`, never later than receipt), and its age at this read. */
    readonly retrievedAt: string; readonly ageMs: number;
    /** CG-008: whether `retrievedAt` is CoinGecko's own `Date` (false: the time FloFi received the answer, CoinGecko stated none). */
    readonly dated?: boolean;
    /** True when a refresh failed and this is the last valid answer; `staleReason` says why. */
    readonly stale: boolean; readonly staleReason: OnchainUnavailableReason | null;
  }
  | { readonly kind: 'NOT_FOUND'; readonly source: OnchainSource }
  | { readonly kind: 'UNSUPPORTED'; readonly reason: OnchainUnsupportedReason }
  | {
    readonly kind: 'UNAVAILABLE'; readonly reason: OnchainUnavailableReason; readonly status: number | null;
    /** When a new request may be made, when known. */
    readonly retryAfterMs: number | null; readonly source: OnchainSource | null;
  };
/** A sanitized failure event: reason code and HTTP status only. */
export type OnchainFailureEvent = { readonly endpoint: OnchainEndpoint; readonly network: string; readonly reason: OnchainUnavailableReason;
  readonly status: number | null };

type Good = { readonly value: unknown; readonly retrievedAt: number; readonly dated: boolean; readonly freshUntil: number; readonly staleUntil: number };
type Failure = { readonly reason: OnchainUnavailableReason; readonly status: number | null; readonly until: number };
type Entry = { good?: Good; notFoundUntil?: number; failure?: Failure };
type Fetched = { readonly ok: true; readonly body: unknown; readonly retrievedAt: number; readonly dated: boolean } | { readonly ok: false; readonly notFound: true }
  | { readonly ok: false; readonly notFound?: false; readonly reason: OnchainUnavailableReason; readonly status: number | null;
    readonly pause: number; readonly keyWide: boolean };

const KEY_WIDE: readonly OnchainUnavailableReason[] = ['PLAN_MISMATCH', 'UNAUTHORIZED', 'FORBIDDEN', 'RATE_LIMITED'];
const RETRYABLE: readonly OnchainUnavailableReason[] = ['TIMEOUT', 'NETWORK_ERROR', 'UPSTREAM_ERROR'];
const NOT_FOUND = Symbol('NOT_FOUND');

/** CoinGecko's numeric error code from a refusal body (read bounded; nothing else of the body is kept). */
async function errorCode(response: Response): Promise<number | null> {
  try {
    const parsed: unknown = JSON.parse((await response.text()).slice(0, 4096));
    const body = parsed !== null && typeof parsed === 'object' ? parsed as Record<string, unknown> : {};
    const status = body.status !== null && typeof body.status === 'object' ? body.status as Record<string, unknown> : {};
    const code = status.error_code ?? body.error_code;
    return typeof code === 'number' && Number.isInteger(code) ? code : null;
  } catch { return null; }
}
/** The reason of a non-2xx answer other than 404. CoinGecko: 10010/10011 key on the other plan's host, 10005 paid plan required. */
function refusalReason(status: number, code: number | null): OnchainUnavailableReason {
  if (code === 10010 || code === 10011) return 'PLAN_MISMATCH';
  if (code === 10005) return 'PLAN_REQUIRED';
  if (status === 401) return 'UNAUTHORIZED';
  if (status === 403) return 'FORBIDDEN';
  if (status === 429) return 'RATE_LIMITED';
  return status >= 500 ? 'UPSTREAM_ERROR' : 'REJECTED';
}
const timedOut = (error: unknown) => {
  const name = (error as { name?: unknown } | null)?.name;
  return name === 'TimeoutError' || name === 'AbortError';
};

/** Why no configuration is usable: a plan other than `demo`/`pro` is unsupported; otherwise the key is missing or malformed. */
function configurationProblem(env: Env): OnchainUnavailableReason {
  const plan = env.COINGECKO_API_PLAN ?? 'demo';
  return plan === 'demo' || plan === 'pro' ? 'NOT_CONFIGURED' : 'UNSUPPORTED_PLAN';
}

export function createCoinGeckoOnchainProvider({ env, fetcher = fetch, now = Date.now, sleep = (ms: number) => new Promise<void>(done => setTimeout(done, ms)),
  timeoutMs = ONCHAIN_TIMEOUT_MS, report = () => {}, sharedCache = true, quota = null }: {
  env: Env; fetcher?: Fetch; now?: () => number; sleep?: (ms: number) => Promise<void>; timeoutMs?: number; report?: (event: OnchainFailureEvent) => void;
  /**
   * False for a reader that needs the price as of now (an automation's check): Next's shared Data Cache answers with the stored response while it
   * refreshes in the background, so a check every few minutes would always be handed the previous check's price. This provider's own cache, shared
   * requests and pauses still apply.
   */
  sharedCache?: boolean;
  /** The Demo month's count of this process's deployment. Absent (tests): no read is held back. */
  quota?: (() => CoinGeckoQuota) | null;
}) {
  const entries = new Map<string, Entry>();
  const pending = new Map<string, Promise<OnchainRead<unknown>>>();
  let paused: Failure | null = null;
  /** Endpoints CoinGecko answered "paid plan required" for, until when. */
  const endpointPaused = new Map<OnchainEndpoint, Failure>();

  const entry = (key: string): Entry => {
    const kept = entries.get(key) ?? {};
    entries.delete(key);
    entries.set(key, kept);
    while (entries.size > ONCHAIN_ENTRIES) entries.delete(entries.keys().next().value!);
    return kept;
  };

  /** A wallet's PnL and a person's search text are never kept in the platform's shared Data Cache (outside FloFi's retention): this provider's
   * own short in-process cache still shares one request between concurrent callers. */
  const personal = (path: string) => path.startsWith('/onchain/wallets/') || path.startsWith('/onchain/search/');
  async function fetchOnce(config: CoinGeckoConfig, path: string, policy: OnchainCachePolicy, shared = sharedCache): Promise<Fetched> {
    let response: Response;
    const askedAt = Date.now();
    try {
      response = await metered('provider', () => fetcher(`${config.base}${path}`, {
        headers: { accept: 'application/json', [config.header]: config.key },
        ...shared && !personal(path) ? { cache: 'force-cache' as const, next: { revalidate: policy.sharedRevalidateS } } : { cache: 'no-store' as const },
        redirect: 'error', signal: AbortSignal.timeout(timeoutMs),
      }));
    } catch (error) {
      quota?.().spent();
      return { ok: false, reason: timedOut(error) ? 'TIMEOUT' : 'NETWORK_ERROR', status: null, pause: MARKET_RETRY_MS, keyWide: false };
    }
    if (countsAgainstQuota(response, askedAt, shared && !personal(path) ? policy.sharedRevalidateS : undefined)) quota?.().spent();
    if (response.status === 404) return { ok: false, notFound: true };
    if (!response.ok) {
      const reason = refusalReason(response.status, await errorCode(response));
      const keyWide = KEY_WIDE.includes(reason);
      return { ok: false, reason, status: response.status, keyWide,
        pause: keyWide || reason === 'PLAN_REQUIRED' ? Math.max(refusalPause(response), MARKET_RETRY_MS) : MARKET_RETRY_MS };
    }
    try {
      const body: unknown = await response.json();
      const stated = Date.parse(response.headers.get('date') ?? ''), received = now();
      return { ok: true, body, retrievedAt: Number.isFinite(stated) ? Math.min(stated, received) : received, dated: Number.isFinite(stated) };
    } catch (error) {
      return { ok: false, reason: timedOut(error) ? 'TIMEOUT' : 'INVALID_RESPONSE', status: response.status, pause: MARKET_RETRY_MS, keyWide: false };
    }
  }
  async function fetchBounded(config: CoinGeckoConfig, path: string, policy: OnchainCachePolicy, shared = sharedCache): Promise<Fetched> {
    for (let attempt = 1; ; attempt += 1) {
      const fetched = await fetchOnce(config, path, policy, shared);
      if (fetched.ok || fetched.notFound || !RETRYABLE.includes(fetched.reason) || attempt >= ONCHAIN_ATTEMPTS) return fetched;
      await sleep(ONCHAIN_RETRY_BACKOFF_MS * attempt);
    }
  }

  function served<T>(good: Good, source: OnchainSource, staleReason: OnchainUnavailableReason | null): OnchainRead<T> {
    return { kind: 'OK', data: good.value as T, source, retrievedAt: new Date(good.retrievedAt).toISOString(), ageMs: Math.max(0, now() - good.retrievedAt),
      dated: good.dated, stale: staleReason !== null, staleReason };
  }
  /** The last valid answer, marked stale, while it is within its limit; else the failure. */
  function fallback<T>(kept: Entry, failure: Failure, source: OnchainSource): OnchainRead<T> {
    if (kept.good && now() < kept.good.staleUntil) return served(kept.good, source, failure.reason);
    return { kind: 'UNAVAILABLE', reason: failure.reason, status: failure.status, retryAfterMs: Math.max(0, failure.until - now()), source };
  }

  async function refresh<T>(config: CoinGeckoConfig, key: string, path: string, source: OnchainSource,
    parse: (body: unknown) => T | null | typeof NOT_FOUND): Promise<OnchainRead<T>> {
    const policy = ONCHAIN_CACHE_POLICIES[source.endpoint];
    let fetched = await fetchBounded(config, path, policy);
    // The shared Data Cache hands over what it kept, however old, while it asks again behind it. A price past its own limit values nothing, so the first person to look after a quiet while
    // would see assets without a price: a price that old is asked for once more, from CoinGecko itself.
    if (sharedCache && PRICES.has(source.endpoint) && fetched.ok && now() - fetched.retrievedAt > policy.maxStaleMs) { const again = await fetchBounded(config, path, policy, false); if (again.ok) fetched = again; }
    const kept = entry(key);
    const fail = (reason: OnchainUnavailableReason, status: number | null, pause: number, keyWide: boolean) => {
      const failure: Failure = { reason, status, until: now() + pause };
      if (keyWide) paused = paused && paused.until > failure.until ? paused : failure;
      else if (reason === 'PLAN_REQUIRED') endpointPaused.set(source.endpoint, failure);
      else kept.failure = failure;
      report({ endpoint: source.endpoint, network: source.network, reason, status });
      return fallback<T>(kept, failure, source);
    };
    if (!fetched.ok && fetched.notFound) {
      delete kept.good; delete kept.failure;
      kept.notFoundUntil = now() + policy.notFoundMs;
      return { kind: 'NOT_FOUND', source };
    }
    if (!fetched.ok) return fail(fetched.reason, fetched.status, fetched.pause, fetched.keyWide);
    const value = parse(fetched.body);
    if (value === NOT_FOUND) {
      delete kept.good; delete kept.failure;
      kept.notFoundUntil = now() + policy.notFoundMs;
      return { kind: 'NOT_FOUND', source };
    }
    if (value === null) return fail('INVALID_RESPONSE', 200, MARKET_RETRY_MS, false);
    const good: Good = { value, retrievedAt: fetched.retrievedAt, dated: fetched.dated, freshUntil: now() + policy.freshMs, staleUntil: fetched.retrievedAt + policy.maxStaleMs };
    kept.good = good; delete kept.failure; delete kept.notFoundUntil;
    return served(good, source, null);
  }

  /** The held answer while fresh, else one shared request (unless paused or recently failed: then the stale answer or the failure). */
  async function read<T>(endpoint: OnchainEndpoint, network: string, path: string, parse: (body: unknown) => T | null | typeof NOT_FOUND,
    essential = ESSENTIAL.has(endpoint)): Promise<OnchainRead<T>> {
    const source: OnchainSource = { provider: 'coingecko', api: endpoint === 'coin_price' ? 'coins' : 'onchain', endpoint, network };
    const config = coinGeckoConfig(env);
    if (!config) return { kind: 'UNAVAILABLE', reason: configurationProblem(env), status: null, retryAfterMs: null, source };
    if (ANALYST_ENDPOINTS.includes(endpoint) && plan() === 'demo') return { kind: 'UNAVAILABLE', reason: 'PLAN_REQUIRED', status: null, retryAfterMs: null, source };
    const key = `${network}|${endpoint}|${path}`, kept = entries.get(key), at = now();
    if (kept?.good && at < kept.good.freshUntil) return served(kept.good, source, null);
    if (kept?.notFoundUntil && at < kept.notFoundUntil) return { kind: 'NOT_FOUND', source };
    const planRefused = endpointPaused.get(endpoint);
    const blocked = paused && at < paused.until ? paused : planRefused && at < planRefused.until ? planRefused
      : kept?.failure && at < kept.failure.until ? kept.failure : null;
    if (blocked) return fallback(kept ?? {}, blocked, source);
    if (quota && !pending.has(key) && !quota().allows(essential ? 'ESSENTIAL' : 'OPEN'))
      return fallback(kept ?? {}, { reason: 'QUOTA_RESERVED', status: null, until: at + MARKET_LIMITED_MS }, source);
    let request = pending.get(key) as Promise<OnchainRead<T>> | undefined;
    if (!request) {
      request = refresh(config, key, path, source, parse).finally(() => pending.delete(key));
      pending.set(key, request);
    }
    return request;
  }

  const validPage = (page: number) => Number.isInteger(page) && page >= 1 && page <= TRENDING_MAX_PAGE;
  function plan(): 'demo' | 'pro' | null {
    return coinGeckoConfig(env) ? env.COINGECKO_API_PLAN === 'pro' ? 'pro' : 'demo' : null;
  }

  /** `data: null` is CoinGecko's way of not knowing an address; any other shape goes to the parser. */
  const tokenParse = <T>(parse: (body: unknown, identity: OnchainTokenIdentity) => T | null, identity: OnchainTokenIdentity) =>
    (body: unknown): T | null | typeof NOT_FOUND => body !== null && typeof body === 'object' && 'data' in body && body.data === null
      ? NOT_FOUND : parse(body, identity);
  const tokenRequest = <T>(chain: string, address: string, endpoint: 'token' | 'token_info',
    parse: (body: unknown, identity: OnchainTokenIdentity) => T | null): Promise<OnchainRead<T>> => {
    if (!onchainNetwork(chain)) return Promise.resolve({ kind: 'UNSUPPORTED', reason: 'UNSUPPORTED_NETWORK' });
    const identity = onchainTokenIdentity(chain, address);
    if (!identity) return Promise.resolve({ kind: 'UNSUPPORTED', reason: 'INVALID_ADDRESS' });
    const path = `/onchain/networks/${identity.network}/tokens/${identity.address}${endpoint === 'token' ? '?include=top_pools' : '/info'}`;
    return read(endpoint, identity.network, path, tokenParse(parse, identity));
  };

  return {
    /** Trending pools of a network (20 per page), with their tokens and DEX. */
    trendingPools({ chain, duration = '24h', page = 1 }: { chain: string; duration?: TrendingDuration; page?: number }): Promise<OnchainRead<OnchainPoolList>> {
      const network = onchainNetwork(chain);
      if (!network) return Promise.resolve({ kind: 'UNSUPPORTED', reason: 'UNSUPPORTED_NETWORK' });
      if (!TRENDING_DURATIONS.includes(duration) || !validPage(page))
        return Promise.resolve({ kind: 'UNSUPPORTED', reason: 'INVALID_PARAMETER' });
      return read('trending_pools', network.network,
        `/onchain/networks/${network.network}/trending_pools?include=base_token,quote_token,dex&duration=${duration}&page=${page}`,
        body => trendingPoolsFrom(body, network, duration, page));
    },
    /** One token's market data (token-level figures and its top pools' pool-level figures), by network and address. */
    tokenMarket: ({ chain, address }: { chain: string; address: string }): Promise<OnchainRead<OnchainTokenMarket>> =>
      tokenRequest(chain, address, 'token', tokenMarketFrom),
    /** One token's metadata, by network and address. */
    tokenMetadata: ({ chain, address }: { chain: string; address: string }): Promise<OnchainRead<OnchainTokenMetadata>> =>
      tokenRequest(chain, address, 'token_info', tokenMetadataFrom),
    /** CG-002: pools created on a network in the past 48 hours, newest first (20 per page). */
    newPools({ chain, page = 1 }: { chain: string; page?: number }): Promise<OnchainRead<OnchainPoolPage>> {
      const network = onchainNetwork(chain);
      if (!network) return Promise.resolve({ kind: 'UNSUPPORTED', reason: 'UNSUPPORTED_NETWORK' });
      if (!validPage(page)) return Promise.resolve({ kind: 'UNSUPPORTED', reason: 'INVALID_PARAMETER' });
      return read('new_pools', network.network, `/onchain/networks/${network.network}/new_pools?include=base_token,quote_token,dex&page=${page}`,
        body => poolPageFrom(body, network, page));
    },
    /** CG-002: pools on a network matching a pool address, token name, symbol or address (20 per page). A symbol can match several tokens. */
    /** `essential`: an automation's own read of one pool, which browsing must not hold back. */
    searchPools({ chain, query, page = 1, essential = false }: { chain: string; query: string; page?: number; essential?: boolean }): Promise<OnchainRead<OnchainPoolPage>> {
      const network = onchainNetwork(chain);
      if (!network) return Promise.resolve({ kind: 'UNSUPPORTED', reason: 'UNSUPPORTED_NETWORK' });
      const text = typeof query === 'string' ? query.trim() : '';
      if (!validPage(page) || !text || text.length > SEARCH_QUERY_MAX || [...text].some(char => char.charCodeAt(0) < 0x20 || char.charCodeAt(0) === 0x7f))
        return Promise.resolve({ kind: 'UNSUPPORTED', reason: 'INVALID_PARAMETER' });
      return read('search_pools', network.network,
        `/onchain/search/pools?query=${encodeURIComponent(text)}&network=${network.network}&include=base_token,quote_token,dex&page=${page}`,
        body => poolPageFrom(body, network, page), essential);
    },
    /** The network's pools by 24h volume (20 per page), every plan: part of a screen's sample where the paid filter is not available. */
    topPools({ chain, page = 1 }: { chain: string; page?: number }): Promise<OnchainRead<OnchainPoolPage>> {
      const network = onchainNetwork(chain);
      if (!network) return Promise.resolve({ kind: 'UNSUPPORTED', reason: 'UNSUPPORTED_NETWORK' });
      if (!validPage(page)) return Promise.resolve({ kind: 'UNSUPPORTED', reason: 'INVALID_PARAMETER' });
      return read('top_pools', network.network, `/onchain/networks/${network.network}/pools?include=base_token,quote_token,dex&sort=h24_volume_usd_desc&page=${page}`,
        body => poolPageFrom(body, network, page));
    },
    /**
     * CG-002: CoinGecko's own filtering and sorting of a network's pools (20 per page). Analyst plan and above: on the Demo plan nothing is
     * asked and the answer is `PLAN_REQUIRED`; a paid plan below Analyst gets the same answer from CoinGecko.
     */
    megafilterPools({ chain, page = 1, query = {} }: { chain: string; page?: number; query?: MegafilterQuery }): Promise<OnchainRead<OnchainPoolPage>> {
      const network = onchainNetwork(chain);
      if (!network) return Promise.resolve({ kind: 'UNSUPPORTED', reason: 'UNSUPPORTED_NETWORK' });
      const ranges = Object.entries(query.ranges ?? {}).sort(([a], [b]) => a.localeCompare(b));
      if (!validPage(page) || (query.sort !== undefined && !MEGAFILTER_SORTS.includes(query.sort))
        || (query.priceChangeDuration !== undefined && !TRENDING_DURATIONS.includes(query.priceChangeDuration))
        || ranges.some(([name, value]) => !MEGAFILTER_RANGES.includes(name as MegafilterRange) || typeof value !== 'number' || !Number.isFinite(value)))
        return Promise.resolve({ kind: 'UNSUPPORTED', reason: 'INVALID_PARAMETER' });
      const parameters = [`networks=${network.network}`, 'include=base_token,quote_token,dex', `page=${page}`,
        ...query.sort ? [`sort=${query.sort}`] : [], ...ranges.map(([name, value]) => `${name}=${value}`),
        ...query.priceChangeDuration ? [`price_change_percentage_duration=${query.priceChangeDuration}`] : []];
      return read('megafilter', network.network, `/onchain/pools/megafilter?${parameters.join('&')}`, body => poolPageFrom(body, network, page));
    },
    /** CG-003: a token's top pools (by liquidity and 24h volume, 20 per page). Pools that do not hold the token are left out (counted). */
    tokenPools({ chain, address, page = 1 }: { chain: string; address: string; page?: number }): Promise<OnchainRead<OnchainPoolPage>> {
      const identity = onchainTokenIdentity(chain, address), network = onchainNetwork(chain);
      if (!network) return Promise.resolve({ kind: 'UNSUPPORTED', reason: 'UNSUPPORTED_NETWORK' });
      if (!identity) return Promise.resolve({ kind: 'UNSUPPORTED', reason: 'INVALID_ADDRESS' });
      if (!validPage(page)) return Promise.resolve({ kind: 'UNSUPPORTED', reason: 'INVALID_PARAMETER' });
      return read('token_pools', network.network, `/onchain/networks/${network.network}/tokens/${identity.address}/pools?include=base_token,quote_token,dex&page=${page}`,
        body => {
          const list = poolPageFrom(body, network, page);
          if (!list) return null;
          const holding = list.pools.filter(pool => pool.baseToken?.address === identity.address || pool.quoteToken?.address === identity.address);
          return { ...list, pools: holding, omitted: list.omitted + list.pools.length - holding.length };
        });
    },
    /** CG-003: one pool's OHLCV for the token asked (USD), or the token's own chart from its most liquid pool (`pool` omitted; Analyst+). */
    ohlcv({ chain, address, pool, request }: { chain: string; address: string; pool?: string; request?: Partial<OhlcvRequest> }): Promise<OnchainRead<OhlcvSeries>> {
      const identity = onchainTokenIdentity(chain, address), network = onchainNetwork(chain);
      if (!network) return Promise.resolve({ kind: 'UNSUPPORTED', reason: 'UNSUPPORTED_NETWORK' });
      const poolAddress = pool === undefined ? null : onchainPoolAddress(network, pool);
      if (!identity || (pool !== undefined && !poolAddress)) return Promise.resolve({ kind: 'UNSUPPORTED', reason: 'INVALID_ADDRESS' });
      const asked = ohlcvRequest(request);
      if (!asked) return Promise.resolve({ kind: 'UNSUPPORTED', reason: 'INVALID_PARAMETER' });
      const query = `aggregate=${asked.aggregate}&limit=${asked.limit}&currency=usd`;
      return poolAddress
        ? read('pool_ohlcv', network.network, `/onchain/networks/${network.network}/pools/${poolAddress}/ohlcv/${asked.timeframe}?${query}&token=${identity.address}`,
          body => ohlcvFrom(body, identity, asked))
        : read('token_ohlcv', network.network, `/onchain/networks/${network.network}/tokens/${identity.address}/ohlcv/${asked.timeframe}?${query}`,
          body => ohlcvFrom(body, identity, asked));
    },
    /** CG-003: one pool's last trades (up to 300, past 24 hours), or the token's trades across its pools (`pool` omitted; Analyst+). */
    trades({ chain, address, pool }: { chain: string; address: string; pool?: string }): Promise<OnchainRead<TradeList>> {
      const identity = onchainTokenIdentity(chain, address), network = onchainNetwork(chain);
      if (!network) return Promise.resolve({ kind: 'UNSUPPORTED', reason: 'UNSUPPORTED_NETWORK' });
      const poolAddress = pool === undefined ? null : onchainPoolAddress(network, pool);
      if (!identity || (pool !== undefined && !poolAddress)) return Promise.resolve({ kind: 'UNSUPPORTED', reason: 'INVALID_ADDRESS' });
      return poolAddress
        ? read('pool_trades', network.network, `/onchain/networks/${network.network}/pools/${poolAddress}/trades?token=${identity.address}`,
          body => tradesFrom(body, identity, poolAddress))
        : read('token_trades', network.network, `/onchain/networks/${network.network}/tokens/${identity.address}/trades`, body => tradesFrom(body, identity));
    },
    /** CG-003: the token's top holders (beta; Analyst+), at most 40 on Solana. */
    topHolders({ chain, address, holders = TOP_HOLDERS_MAX }: { chain: string; address: string; holders?: number }): Promise<OnchainRead<TopHolders>> {
      const identity = onchainTokenIdentity(chain, address), network = onchainNetwork(chain);
      if (!network) return Promise.resolve({ kind: 'UNSUPPORTED', reason: 'UNSUPPORTED_NETWORK' });
      if (!identity) return Promise.resolve({ kind: 'UNSUPPORTED', reason: 'INVALID_ADDRESS' });
      if (!Number.isInteger(holders) || holders < 1 || holders > TOP_HOLDERS_MAX) return Promise.resolve({ kind: 'UNSUPPORTED', reason: 'INVALID_PARAMETER' });
      return read('top_holders', network.network, `/onchain/networks/${network.network}/tokens/${identity.address}/top_holders?holders=${holders}`,
        body => topHoldersFrom(body, identity));
    },
    /**
     * CG-006: reference USD prices of 1 to TOKEN_PRICE_BATCH tokens by exact address, with their 24h change, market cap, volume and reserve.
     * Addresses CoinGecko does not know have no entry. The addresses are asked in a stable order, so the same set shares one cache entry.
     */
    tokenPrices({ chain, addresses }: { chain: string; addresses: readonly string[] }): Promise<OnchainRead<OnchainTokenPrices>> {
      const network = onchainNetwork(chain);
      if (!network) return Promise.resolve({ kind: 'UNSUPPORTED', reason: 'UNSUPPORTED_NETWORK' });
      const canonical = Array.isArray(addresses) ? addresses.map(address => onchainAddress(network, address)) : [];
      if (!canonical.length || canonical.some(address => address === null)) return Promise.resolve({ kind: 'UNSUPPORTED', reason: 'INVALID_ADDRESS' });
      const asked = [...new Set(canonical as string[])].sort();
      if (asked.length > TOKEN_PRICE_BATCH) return Promise.resolve({ kind: 'UNSUPPORTED', reason: 'INVALID_PARAMETER' });
      return read('token_price', network.network, `/onchain/simple/networks/${network.network}/token_price/${asked.join(',')}?include_market_cap=true`
        + '&include_24hr_vol=true&include_24hr_price_change=true&include_total_reserve_in_usd=true', body => tokenPricesFrom(body, network, asked));
    },
    /**
     * The USD prices of the home cards' coins (BTC, ETH, SOL) with CoinGecko's own update time, for automation checks: the coin itself, never a wrapped
     * token's price. The key, pauses, retries and shared requests are this provider's.
     */
    coinPrices: (): Promise<OnchainRead<NonNullable<MarketOverview['prices']>>> => read('coin_price', 'coins',
      `/simple/price?ids=${MARKET_ASSETS.map(asset => asset.id).join(',')}&vs_currencies=usd&include_last_updated_at=true`, pricesFromSimplePrice),
    /**
     * CG-006: CoinGecko's realized and unrealized PnL of one wallet on this network (all-time, with per-token statistics; the first
     * WALLET_PNL_PER_PAGE tokens). Analyst plan and above: on the Demo plan nothing is asked and the answer is `PLAN_REQUIRED`.
     */
    walletPnl({ chain, address }: { chain: string; address: string }): Promise<OnchainRead<OnchainWalletPnl>> {
      const network = onchainNetwork(chain);
      if (!network) return Promise.resolve({ kind: 'UNSUPPORTED', reason: 'UNSUPPORTED_NETWORK' });
      const wallet = onchainAddress(network, address);
      if (!wallet) return Promise.resolve({ kind: 'UNSUPPORTED', reason: 'INVALID_ADDRESS' });
      return read('wallet_pnl', network.network, `/onchain/wallets/${wallet}/pnl?networks=${network.network}&per_page=${WALLET_PNL_PER_PAGE}&page=1`,
        body => walletPnlFrom(body, network, wallet, WALLET_PNL_PER_PAGE));
    },
    /** The configured plan (`demo` or `pro`, every paid plan), or null when no usable configuration exists. */
    plan,
    /** Whether this provider reads the browser tests' loopback fixture server: what it reads is then MOCKED evidence, never a public read. */
    mocked: () => coinGeckoHarness(env),
    /** The networks this provider reads, by FloFi chain id. */
    networks: () => Object.keys(ONCHAIN_NETWORKS),
  };
}

export type CoinGeckoOnchainProvider = ReturnType<typeof createCoinGeckoOnchainProvider>;
export const coinGeckoOnchain = createCoinGeckoOnchainProvider({ env: process.env, quota: () => deploymentCoinGeckoQuota(process.env) });
