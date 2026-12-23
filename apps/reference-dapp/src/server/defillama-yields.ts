// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-DEFI-INTELLIGENCE-001 (B01): DefiLlama's yield list and pool history, read by the server. The one module that names the provider's host
 * and sends its key (`provider-boundary.test.ts`). Information only: no quote, simulation, review, signature or execution reads it, and it never says what FloFi can execute.
 *
 * OFF by default. The provider is retiring its free yield endpoints, and its terms do not allow a commercial product to use or republish the data without written
 * consent, so turning it on is the owner's decision:
 *
 *   FLOFI_YIELD_PROVIDER      off (default) | defillama-free | defillama-pro (`yield-provider-config.ts`)
 *   FLOFI_DEFILLAMA_API_KEY   secret, for defillama-pro only, sent as the `x-api-key` header to that one host
 *
 * Reliability:
 *  - The pool list is about 13 MB, more than Next's Data Cache accepts, so it is read with `no-store`, streamed under a byte cap, reduced at once to FloFi's networks
 *    above a TVL floor (plus the markets FloFi can lend into, whatever their size) and held in this process: fresh for 1 hour, served as stale for up to 6 hours after it
 *    was received, then unavailable. Nothing older is ever shown as current. A refresh sends the last `ETag`; "not modified" costs no download, and once the list is too
 *    old to show it proves that the source stopped: the next question then waits 15 minutes.
 *  - A list in which more than a fifth of FloFi's rows cannot be read, or that holds less than half of the one in hand, is refused as unreadable and the one in hand stays.
 *  - Concurrent callers share one request. A caller waits a bounded time: the refresh goes on without it and the next caller finds it done.
 *  - A timeout, network failure or 5xx is retried twice with a growing pause. A failure is held 2 minutes; the third in a row opens the circuit for 15 minutes, then
 *    longer, up to an hour. The pool list and each chart count their own; the chart endpoint rests as a whole once three different pools failed in a row, and never the
 *    list with it. A refusal (401, 402, 403, 429) is about FloFi and not about what was asked: it pauses every read for 15 minutes or its longer `Retry-After`, at most an
 *    hour, and no answer to an earlier request ends that pause. A retired list pauses every read for an hour.
 *  - Answers carry closed codes only: never the key, a URL, a header or the provider's text.
 */
import { HISTORY_POINTS_MAX, decimalAtLeast, parseProviderChart, parseProviderRows, type ProviderYieldRow, type YieldPoint } from '../domain/yield-market.ts';
import { identifyYieldRow } from '../domain/yield-execution.ts';
import { yieldProviderConfig, type YieldProviderConfig, type YieldProviderMode, type YieldProviderOff } from './yield-provider-config.ts';
export { yieldProviderMode, type YieldProviderMode, type YieldProviderOff } from './yield-provider-config.ts';

type Env = Readonly<Record<string, string | undefined>>;
type Fetch = (url: string, init: RequestInit) => Promise<Response>;

const BASES: Readonly<Record<YieldProviderConfig['mode'], string>> = Object.freeze({ 'defillama-free': 'https://yields.llama.fi', 'defillama-pro': 'https://pro-api.llama.fi/yields/v1' });
type Config = YieldProviderConfig & { readonly base: string };
const configOf = (env: Env): Config | YieldProviderOff => { const config = yieldProviderConfig(env); return typeof config === 'string' ? config : { ...config, base: BASES[config.mode] }; };

/** The smallest market the list keeps, in USD, unless FloFi can lend into it. */
export const YIELD_TVL_FLOOR = '100000';
export const YIELD_FRESH_MS = 60 * 60_000;
export const YIELD_MAX_STALE_MS = 6 * 60 * 60_000;
export const YIELD_HOLD_MS = 2 * 60_000;
export const YIELD_PAUSE_MS = 15 * 60_000;
export const YIELD_PAUSE_MAX_MS = 60 * 60_000;
export const YIELD_ATTEMPTS = 3;
/** One in this many of FloFi's rows may be unreadable. In a list the provider means to serve none is; past this share its schema has changed. */
const UNREADABLE_ONE_IN = 5;
const CIRCUIT_AFTER = 3, BACKOFF_MS = 500;
const POOLS = { bytes: 40_000_000, timeoutMs: 30_000 }, CHART = { bytes: 4_000_000, timeoutMs: 8_000 };
/** How long a caller waits for a request it shares: with nothing to show, and with an older answer in hand. Both stay under the 8 s a chat tool has. */
const WAIT_MS = { cold: 6_000, held: 2_500 };
const CHARTS_KEPT = 200, CHARTS_IN_FLIGHT = 4, WATCHED = 500;

export type YieldProviderReason = 'TIMEOUT' | 'NETWORK_ERROR' | 'UPSTREAM_ERROR' | 'INVALID_RESPONSE' | 'TOO_LARGE' | 'UNAUTHORIZED' | 'PLAN_REQUIRED' | 'FORBIDDEN' | 'RATE_LIMITED'
  | 'SOURCE_RETIRED' | 'REJECTED' | 'REFRESHING' | 'BUSY'
  /** The source answers, and its list has not changed for longer than one may be shown. */ | 'SOURCE_STALLED';
export type YieldProviderRead<T> =
  /** `stale`: a refresh is due and has not succeeded; `reason` says why. `retrievedAt` is when FloFi received the data, never when the provider measured it. */
  | { readonly kind: 'OK'; readonly data: T; readonly retrievedAt: string; readonly stale: boolean; readonly reason: YieldProviderReason | null }
  | { readonly kind: 'UNAVAILABLE'; readonly reason: YieldProviderReason }
  | { readonly kind: 'DISABLED'; readonly reason: YieldProviderOff };
/** What one request did: closed values and counts only, never a pool, an address or a URL. */
export type YieldProviderEvent = { readonly endpoint: 'pools' | 'chart'; readonly outcome: 'OK' | 'NOT_MODIFIED' | 'FAILED'; readonly reason: YieldProviderReason | null; readonly status: number | null;
  readonly rows: number | null; readonly durationMs: number };
export type YieldProviderHealth = {
  readonly mode: YieldProviderMode; readonly status: 'DISABLED' | 'IDLE' | 'OK' | 'STALE' | 'UNAVAILABLE'; readonly code: YieldProviderOff | YieldProviderReason | null;
  readonly retrievedAt: string | null; readonly rows: number | null; readonly dropped: { readonly otherNetwork: number; readonly malformed: number; readonly belowFloor: number } | null;
  readonly failures: number; /** When the next request may be made, while reads are paused. */ readonly pausedUntil: string | null;
};
export type YieldProvider = {
  readonly mode: YieldProviderMode;
  readonly pools: () => Promise<YieldProviderRead<readonly ProviderYieldRow[]>>;
  /** A pool's daily history, oldest first; empty when the provider holds none. Ask only for a pool the list holds. */ readonly chart: (pool: string) => Promise<YieldProviderRead<readonly YieldPoint[]>>;
  /** Pools a saved condition names: the next full read keeps them even below the floor, so that a falling TVL can still be read. */ readonly watch: (pools: readonly string[]) => void;
  readonly health: () => YieldProviderHealth;
};

type Failure = { readonly reason: YieldProviderReason; readonly until: number };
type Good<T> = { readonly value: T; readonly retrievedAt: number; freshUntil: number };
/** What one address of the provider last gave, how often it failed in a row, and until when it rests. */
type Slot<T> = { good: Good<T> | null; failure: Failure | null; failures: number; pending: Promise<void> | null };
type PoolsState = Slot<readonly ProviderYieldRow[]> & { dropped: YieldProviderHealth['dropped']; etag: string | null };
type ChartState = Slot<readonly YieldPoint[]>;
type State = { readonly pools: PoolsState; readonly charts: Map<string, ChartState>; /** A refusal: every read rests. */ refused: Failure | null;
  /** The pools whose chart request failed since one last worked, and the rest of the chart endpoint once they are three. */ readonly chartless: Set<string>; chartsRest: Failure | null;
  readonly watched: Set<string>; unseen: boolean };
export type YieldProviderStore = Map<string, State>;
const STORE = Symbol.for('flofi.defillama-yields');
/** One held copy per process, shared by every bundle that loads this module (a page, a route and an action are built apart). */
function processStore(): YieldProviderStore { const holder = globalThis as unknown as Record<symbol, YieldProviderStore | undefined>; return holder[STORE] ??= new Map(); }
const newState = (): State => ({ pools: { good: null, dropped: null, etag: null, failure: null, failures: 0, pending: null }, charts: new Map(), refused: null, chartless: new Set(), chartsRest: null,
  watched: new Set(), unseen: false });
/** The rest after this many failures in a row: two minutes, and from the third on an open circuit, longer each time. */
const restMs = (failures: number) => failures < CIRCUIT_AFTER ? YIELD_HOLD_MS : Math.min(YIELD_PAUSE_MS * 2 ** (failures - CIRCUIT_AFTER), YIELD_PAUSE_MAX_MS);

const timedOut = (error: unknown) => { const name = (error as { name?: unknown } | null)?.name; return name === 'TimeoutError' || name === 'AbortError'; };
class TooLarge extends Error {}
/** The body as JSON, refused as soon as it passes the cap: the declared length is a hint (it counts compressed bytes and is often absent). */
async function readJson(response: Response, limit: number): Promise<unknown> {
  if (!response.body) throw new Error('EMPTY');
  if (Number(response.headers.get('content-length') ?? 0) > limit) { await response.body.cancel().catch(() => undefined); throw new TooLarge(); }
  const reader = response.body.getReader(), decoder = new TextDecoder('utf-8', { fatal: true }), parts: string[] = [];
  let length = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > limit) throw new TooLarge();
      parts.push(decoder.decode(value, { stream: true }));
    }
  } catch (error) { await reader.cancel().catch(() => undefined); throw error; }
  parts.push(decoder.decode());
  return JSON.parse(parts.join(''));
}
const PAUSING: Readonly<Record<number, YieldProviderReason>> = { 401: 'UNAUTHORIZED', 402: 'PLAN_REQUIRED', 403: 'FORBIDDEN', 429: 'RATE_LIMITED', 404: 'SOURCE_RETIRED', 410: 'SOURCE_RETIRED' };
const RETRYABLE: readonly YieldProviderReason[] = ['TIMEOUT', 'NETWORK_ERROR', 'UPSTREAM_ERROR'];
type Fetched = { readonly kind: 'BODY'; readonly body: unknown; readonly etag: string | null } | { readonly kind: 'NOT_MODIFIED' } | { readonly kind: 'NONE' }
  | { readonly kind: 'FAILED'; readonly reason: YieldProviderReason; readonly status: number | null; /** Every read stops this long. */ readonly pauseMs: number };

export function createDefiLlamaYields({ env, fetcher = (url, init) => fetch(url, init), now = Date.now, sleep = (ms: number) => new Promise<void>(done => { setTimeout(done, ms); }),
  report = () => {}, store = processStore(), waitMs = WAIT_MS }: {
  readonly env: Env; readonly fetcher?: Fetch; readonly now?: () => number; readonly sleep?: (ms: number) => Promise<void>; readonly report?: (event: YieldProviderEvent) => void;
  /** The held data; tests pass their own. */ readonly store?: YieldProviderStore; readonly waitMs?: { readonly cold: number; readonly held: number };
}): YieldProvider {
  const config = configOf(env);
  if (typeof config === 'string') return { mode: 'off', pools: async () => ({ kind: 'DISABLED', reason: config }), chart: async () => ({ kind: 'DISABLED', reason: config }), watch: () => {},
    health: () => ({ mode: 'off', status: 'DISABLED', code: config, retrievedAt: null, rows: null, dropped: null, failures: 0, pausedUntil: null }) };
  const source: Config = config, state: State = store.get(source.mode) ?? newState();
  store.set(source.mode, state);

  async function once(endpoint: 'pools' | 'chart', path: string, etag: string | null): Promise<Fetched> {
    const { bytes, timeoutMs } = endpoint === 'pools' ? POOLS : CHART;
    const failed = (reason: YieldProviderReason, status: number | null, pauseMs = 0): Fetched => ({ kind: 'FAILED', reason, status, pauseMs });
    let response: Response;
    try {
      response = await fetcher(`${source.base}${path}`, { method: 'GET', cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(timeoutMs),
        headers: { accept: 'application/json', ...source.key ? { 'x-api-key': source.key } : {}, ...etag ? { 'if-none-match': etag } : {} } });
    } catch (error) { return failed(timedOut(error) ? 'TIMEOUT' : 'NETWORK_ERROR', null); }
    if (response.status !== 200) {
      await response.body?.cancel().catch(() => undefined);
      if (response.status === 304 && etag) return { kind: 'NOT_MODIFIED' };
      // A pool the provider does not chart is an answer about that pool, not a failure of the source.
      if (endpoint === 'chart' && (response.status === 400 || response.status === 404)) return { kind: 'NONE' };
      const pausing = PAUSING[response.status], after = Number(response.headers.get('retry-after')) * 1000;
      if (pausing) return failed(pausing, response.status, pausing === 'SOURCE_RETIRED' ? YIELD_PAUSE_MAX_MS : Math.min(Math.max(YIELD_PAUSE_MS, Number.isFinite(after) ? after : 0), YIELD_PAUSE_MAX_MS));
      return failed(response.status >= 500 ? 'UPSTREAM_ERROR' : 'REJECTED', response.status);
    }
    try {
      const body = await readJson(response, bytes), stated = response.headers.get('etag') ?? '';
      return { kind: 'BODY', body, etag: /^(?:W\/)?"[\x21\x23-\x7e]{1,200}"$/.test(stated) ? stated : null };
    } catch (error) { return failed(error instanceof TooLarge ? 'TOO_LARGE' : timedOut(error) ? 'TIMEOUT' : 'INVALID_RESPONSE', 200); }
  }
  async function bounded(endpoint: 'pools' | 'chart', path: string, etag: string | null): Promise<Fetched> {
    for (let attempt = 1; ; attempt += 1) {
      const fetched = await once(endpoint, path, etag);
      if (fetched.kind !== 'FAILED' || !RETRYABLE.includes(fetched.reason) || attempt >= YIELD_ATTEMPTS) return fetched;
      await sleep(BACKOFF_MS * attempt * attempt);
      // Refused meanwhile, on another request: this one does not ask again either.
      if (resting(state.refused)) return fetched;
    }
  }
  /** The first of these rests that is not over. A rest ends by its own time alone: nothing is asked during it, so whatever succeeds meanwhile was asked before it. */
  const resting = (...rests: readonly (Failure | null)[]): Failure | null => rests.find(rest => rest !== null && now() < rest.until) ?? null;
  /** Records a failure of one read. A refusal, or the list's own retirement (`everything`), rests every other read too. */
  function fail(slot: Slot<unknown>, reason: YieldProviderReason, pauseMs = 0, everything = false): void {
    slot.failures += 1;
    slot.failure = { reason, until: now() + Math.max(pauseMs, restMs(slot.failures)) };
    if (pauseMs > 0 && everything && !(state.refused && state.refused.until > slot.failure.until)) state.refused = slot.failure;
  }
  const succeeded = (slot: Slot<unknown>) => { slot.failures = 0; slot.failure = null; };
  /** Age counts from when the data arrived, not from the last "not modified": a list that has not changed for hours is a source that stopped, not a current one. */
  const expired = (good: Good<unknown>) => now() >= good.retrievedAt + YIELD_MAX_STALE_MS;
  /** Fresh for an hour more, and never beyond the age at which it may still be shown. */
  const freshFrom = (retrievedAt: number) => Math.min(now() + YIELD_FRESH_MS, retrievedAt + YIELD_MAX_STALE_MS);
  function answer<T>(good: Good<T> | null, reason: YieldProviderReason | null): YieldProviderRead<T> {
    if (good && !expired(good)) {
      const stale = reason !== null || now() >= good.freshUntil;
      return { kind: 'OK', data: good.value, retrievedAt: new Date(good.retrievedAt).toISOString(), stale, reason: stale ? reason ?? 'REFRESHING' : null };
    }
    return { kind: 'UNAVAILABLE', reason: reason ?? 'REFRESHING' };
  }
  /** Whether the shared request ended within the caller's patience. */
  async function within(pending: Promise<void>, ms: number): Promise<boolean> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try { return await Promise.race([pending.then(() => true), new Promise<boolean>(resolve => { timer = setTimeout(() => { resolve(false); }, ms); })]); } finally { clearTimeout(timer); }
  }
  async function shared<T>(slot: Slot<T>, refresh: () => Promise<void>, rest: () => Failure | null): Promise<YieldProviderRead<T>> {
    const fresh = () => slot.good !== null && now() < slot.good.freshUntil;
    if (fresh()) return answer(slot.good, null);
    const held = rest();
    if (held) return answer(slot.good, held.reason);
    // A request never rejects to its callers: anything unforeseen is an unreadable answer, held like any other.
    slot.pending ??= refresh().catch(() => { fail(slot, 'INVALID_RESPONSE'); }).finally(() => { slot.pending = null; });
    // Data too old to show is no answer in hand: its caller waits as if there were none.
    if (!await within(slot.pending, slot.good && !expired(slot.good) ? waitMs.held : waitMs.cold)) return answer(slot.good, 'REFRESHING');
    return answer(slot.good, fresh() ? null : rest()?.reason ?? null);
  }
  const kept = (row: ProviderYieldRow): boolean => {
    if (decimalAtLeast(row.tvlUsd, YIELD_TVL_FLOOR) || state.watched.has(row.pool)) return true;
    const { execution } = identifyYieldRow(row);
    return execution.kind === 'EXECUTABLE' && (execution.action === 'supply' || execution.protocol === 'orca-dex');
  };

  const poolsRest = () => resting(state.refused, state.pools.failure);
  async function refreshPools(): Promise<void> {
    const slot = state.pools, started = now();
    // A newly watched pool may have been dropped below the floor: only a full answer brings it back.
    const fetched = await bounded('pools', '/pools', slot.good && !state.unseen ? slot.etag : null);
    const done = (outcome: YieldProviderEvent['outcome'], reason: YieldProviderReason | null, status: number | null) =>
      { report({ endpoint: 'pools', outcome, reason, status, rows: slot.good?.value.length ?? null, durationMs: Math.max(0, now() - started) }); };
    if (fetched.kind === 'FAILED' || fetched.kind === 'NONE') {
      const [reason, status, pauseMs] = fetched.kind === 'FAILED' ? [fetched.reason, fetched.status, fetched.pauseMs] as const : ['INVALID_RESPONSE', null, 0] as const;
      fail(slot, reason, pauseMs, true); done('FAILED', reason, status); return;
    }
    // The same list as the one in hand, whether the source sent it again or only said so: as old as when it first arrived.
    const same = slot.good && (fetched.kind === 'NOT_MODIFIED' || fetched.etag !== null && fetched.etag === slot.etag) ? slot.good : null, answered = fetched.kind === 'BODY' ? 200 : 304;
    if (same && expired(same)) {
      succeeded(slot); slot.failure = { reason: 'SOURCE_STALLED', until: now() + YIELD_PAUSE_MS }; done('FAILED', 'SOURCE_STALLED', answered); return;
    }
    if (fetched.kind === 'NOT_MODIFIED') { slot.good!.freshUntil = freshFrom(slot.good!.retrievedAt); succeeded(slot); done('NOT_MODIFIED', null, answered); return; }
    const parsed = parseProviderRows(fetched.body, now()), unreadable = parsed?.dropped.malformed ?? 0;
    const before = slot.good && !expired(slot.good) ? slot.good.value.length + (slot.dropped?.belowFloor ?? 0) : 0;
    if (!parsed || unreadable * UNREADABLE_ONE_IN > parsed.rows.length + unreadable || parsed.rows.length * 2 < before) { fail(slot, 'INVALID_RESPONSE'); done('FAILED', 'INVALID_RESPONSE', answered); return; }
    const rows = parsed.rows.filter(kept), retrievedAt = same?.retrievedAt ?? now();
    slot.good = { value: rows, retrievedAt, freshUntil: freshFrom(retrievedAt) };
    slot.dropped = { ...parsed.dropped, belowFloor: parsed.rows.length - rows.length };
    slot.etag = fetched.etag; state.unseen = false; succeeded(slot); done('OK', null, answered);
  }
  async function refreshChart(pool: string, slot: ChartState): Promise<void> {
    const started = now(), fetched = await bounded('chart', `/chart/${pool}`, null);
    const points = fetched.kind === 'NONE' ? [] : fetched.kind === 'BODY' ? parseProviderChart(fetched.body, now()) : null;
    const done = (outcome: 'OK' | 'FAILED', reason: YieldProviderReason | null, status: number | null) =>
      { report({ endpoint: 'chart', outcome, reason, status, rows: points?.length ?? null, durationMs: Math.max(0, now() - started) }); };
    if (!points) {
      const [reason, status, pauseMs] = fetched.kind === 'FAILED' ? [fetched.reason, fetched.status, fetched.pauseMs] as const : ['INVALID_RESPONSE', 200, 0] as const;
      fail(slot, reason, pauseMs, reason !== 'SOURCE_RETIRED');
      // One pool's chart says nothing about the others, however often it is asked for, and an unreadable one says nothing about the endpoint.
      if (reason !== 'INVALID_RESPONSE' && reason !== 'TOO_LARGE') state.chartless.add(pool);
      if (state.chartless.size >= CIRCUIT_AFTER && !resting(state.chartsRest)) state.chartsRest = { reason, until: now() + restMs(state.chartless.size) };
      done('FAILED', reason, status); return;
    }
    const at = now();
    slot.good = { value: points.slice(-HISTORY_POINTS_MAX), retrievedAt: at, freshUntil: freshFrom(at) }; succeeded(slot); state.chartless.clear(); done('OK', null, 200);
  }

  return {
    mode: source.mode,
    pools: () => shared(state.pools, refreshPools, poolsRest),
    async chart(pool) {
      if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(pool)) return { kind: 'UNAVAILABLE', reason: 'REJECTED' };
      let slot = state.charts.get(pool);
      if (!slot) {
        if ([...state.charts.values()].filter(item => item.pending).length >= CHARTS_IN_FLIGHT) return { kind: 'UNAVAILABLE', reason: 'BUSY' };
        slot = { good: null, failure: null, failures: 0, pending: null };
      }
      const held = slot;
      // Most recently asked last: the oldest is the one let go.
      state.charts.delete(pool); state.charts.set(pool, held);
      for (const [key, item] of state.charts) { if (state.charts.size <= CHARTS_KEPT) break; if (!item.pending) state.charts.delete(key); }
      return shared(held, () => refreshChart(pool, held), () => resting(state.refused, state.chartsRest, held.failure));
    },
    watch(pools) {
      for (const pool of pools) {
        if (state.watched.has(pool)) continue;
        state.watched.add(pool);
        if (state.pools.good && !state.pools.good.value.some(row => row.pool === pool)) state.unseen = true;
        if (state.watched.size > WATCHED) state.watched.delete(state.watched.values().next().value!);
      }
    },
    health() {
      const { good, dropped, failures } = state.pools, rest = poolsRest(), read = answer(good, good && now() < good.freshUntil ? null : rest?.reason ?? null);
      // With no list that may still be shown and no failure, nobody has asked for one: that is idle, not broken.
      const idle = !rest && (!good || expired(good));
      return { mode: source.mode, status: idle ? 'IDLE' : read.kind === 'OK' ? read.stale ? 'STALE' : 'OK' : 'UNAVAILABLE', code: idle || read.kind === 'DISABLED' ? null : read.reason,
        retrievedAt: good ? new Date(good.retrievedAt).toISOString() : null, rows: good?.value.length ?? null, dropped, failures,
        pausedUntil: rest ? new Date(rest.until).toISOString() : null };
    },
  };
}
