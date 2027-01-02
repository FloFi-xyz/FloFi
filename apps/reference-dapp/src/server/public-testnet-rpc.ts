// SPDX-License-Identifier: AGPL-3.0-only
/**
 * Read-only Base Sepolia JSON-RPC clients for the public Uniswap v3 swap and liquidity flows, shared by the in-process
 * server actions and the cloud backend. Only allowlisted read methods; no send, sign or wallet method exists.
 */
import { BASE_SEPOLIA, ETHEREUM_SEPOLIA_SWAP } from '../domain/public-testnet-swap.ts';
import type { Rpc, RpcContext } from './public-testnet-service.ts';
import { meter, metered } from '../platform/operation-meter.ts';
import { AsyncLocalStorage } from 'node:async_hooks';

/**
 * P0 catalog reliability: the code of a read whose caller stopped waiting before it could start (or between its retries). Never sent to a node;
 * never retried. Distinct from PUBLIC_RPC_UNAVAILABLE: the node was not asked, so this says nothing about its health.
 */
export const READ_ABANDONED = 'RPC_READ_ABANDONED';
const abandoned = (context: RpcContext | undefined) => context?.signal?.aborted === true;
/** A retry backoff that ends early when the read's caller stops waiting (the loop then drops the read instead of retrying it). */
function backoff(sleep: (ms: number) => Promise<void>, ms: number, context: RpcContext | undefined): Promise<void> {
  const signal = context?.signal;
  if (!signal) return sleep(ms);
  if (signal.aborted) return Promise.resolve();
  let done: () => void = () => undefined;
  const ended = new Promise<void>(resolve => { done = resolve; signal.addEventListener('abort', done, { once: true }); });
  return Promise.race([sleep(ms), ended]).finally(() => signal.removeEventListener('abort', done));
}

const SEND_METHODS = new Set(['eth_sendTransaction', 'eth_sendRawTransaction', 'eth_sendUserOperation', 'sendTransaction', 'eth_sign', 'eth_signTransaction', 'personal_sign']);
export const RPC_METHOD_UNAVAILABLE = 'PUBLIC_RPC_METHOD_UNAVAILABLE';
/** HTTP answers whose body may name a refused log range or result size (never a rate limit or a server fault). */
const LOG_REFUSAL_STATUS: ReadonlySet<number> = new Set([400, 413, 422]);
/** JSON-RPC codes a provider uses for a block range or result size it will not answer, when its message does not say so. */
const LOG_RANGE_CODES: readonly number[] = [-32005, -32600, -32602, -32614];
/** The provider's own words named the range or the result size: the same window is never answered, so it is not asked again. */
export const logRangeNamed = (cause: unknown): boolean => cause instanceof Error && (cause as { rpcRangeRefused?: unknown }).rpcRangeRefused === true;
/** A refusal that a narrower `eth_getLogs` window may avoid: a range or result-size limit, never an outage, a rate limit or a revert. */
export function logRangeRefused(cause: unknown): boolean {
  if (!(cause instanceof Error)) return false;
  const { rpcErrorCode: code, rpcReverted } = cause as { rpcErrorCode?: unknown; rpcReverted?: unknown };
  return rpcReverted !== true && (logRangeNamed(cause) || typeof code === 'number' && LOG_RANGE_CODES.includes(code)
    && (cause.message === 'PUBLIC_RPC_RESPONSE_INVALID' || cause.message === 'PUBLIC_RPC_UNAVAILABLE'));
}
/** A JSON-RPC error that says "come back later", whatever code the provider gives it. */
export const throttledAnswer = (code: unknown, message: string): boolean => [-32005, -32007, -32011, -32016, 429].includes(Number(code)) || /rate limit|request limit|too many requests/i.test(message);
function rpcResult(result: unknown, read?: { readonly method: string; readonly params: readonly unknown[]; readonly status: number;
  readonly historicalTransaction: boolean }): unknown {
  const error = result && typeof result === 'object' && 'error' in result && result.error && typeof result.error === 'object'
    ? result.error as { code?: unknown; message?: unknown } : null;
  const code = error && 'code' in error ? Number(error.code) : undefined, message = error && typeof error.message === 'string' ? error.message : '';
  // BUILD-FLOFI-EXECUTION-RECONCILIATION-003: a log query refused for its block range or result size, whatever code the provider uses (`rpcRangeRefused`).
  const rangeRefused = (!read || read.method === 'eth_getLogs') && /(?:block )?range (?:is )?too (?:large|wide)|(?:max(?:imum)?|limit(?:ed)?|exceed)[^.]*block range|up to an? [\d,]+ block range|block range (?:exceeds|is limited)|query returned more than|log response size exceeded/i.test(message);
  // BUILD-FLOFI-EXECUTION-PERFORMANCE-001: an error carries the node's JSON-RPC code (`rpcErrorCode`) so a caller can tell an answer about the call
  // from no usable answer; the provider's text never leaves this client. A lagging backend (no such block yet) is missing history, an
  // explicit revert is an answer (never retried as an outage, whatever code the provider uses for it), and a rate limit reported in the body
  // is an outage like an HTTP 429.
  if (error && (code === 3 || /revert/i.test(message))) throw Object.assign(new Error('PUBLIC_RPC_RESPONSE_INVALID'), { rpcErrorCode: code, rpcReverted: true });
  if (error && read && /insufficient funds|intrinsic gas|gas required exceeds allowance|nonce too (?:low|high)|fee cap|underpriced/i.test(message))
    throw Object.assign(new Error('PUBLIC_RPC_RESPONSE_INVALID'), { rpcErrorCode: code });
  if (error && (/missing trie node|historical state (?:is )?(?:unavailable|not available)|state .* is not available|header not found|unknown block|block not found/i.test(message)
    || read && (/pruned|archive (?:node|state|data)|(?:header|block) unavailable|block not (?:yet )?(?:available|synced)/i.test(message)
      || (read.method === 'debug_traceTransaction' || read.method === 'trace_transaction'
        || read.historicalTransaction && (read.method === 'eth_getTransactionReceipt' || read.method === 'eth_getTransactionByHash'))
        && /(?:transaction|tx) (?:was )?not found|unknown (?:transaction|tx)/i.test(message))))
    throw Object.assign(new Error('PUBLIC_RPC_HISTORY_UNAVAILABLE'), { rpcErrorCode: code });
  if (error && (throttledAnswer(code, message)
    || code === -32603 && (!read || /^internal(?: json-rpc| server)? error[.!]?$/i.test(message))
    || read && ([401, 403, 408, 429].includes(read.status) || read.status >= 500
      || /timed out|request timeout|deadline exceeded|service unavailable|bad gateway|upstream (?:error|unavailable)|server overloaded/i.test(message))
    // BUILD-NORA-002: a log-range refusal is a capacity answer for that endpoint, also on clients that carry no read context (the bridge read pool), so
    // the pool tries its next endpoint instead of failing the delivery scan; the messages are specific to log queries.
    || rangeRefused))
    throw Object.assign(new Error('PUBLIC_RPC_UNAVAILABLE'), { rpcErrorCode: code, ...rangeRefused ? { rpcRangeRefused: true } : {} });
  if (error && read && (code === -32601 || code === -32004
    || /method not found|unknown method|unsupported method|(?:method|eth_\w+|trace_\w+|debug_\w+)[^.]*(?:not supported|unsupported|does not exist|not available|not enabled|not allowed)/i.test(message)
    || read.method === 'eth_getBlockByNumber' && (read.params[0] === 'safe' || read.params[0] === 'finalized')
      && /invalid (?:argument|block tag)|unsupported (?:block tag|finality)/i.test(message)))
    throw Object.assign(new Error(RPC_METHOD_UNAVAILABLE), { rpcErrorCode: code });
  if (error) throw Object.assign(new Error('PUBLIC_RPC_RESPONSE_INVALID'), { rpcErrorCode: code });
  if (!result || typeof result !== 'object' || !('result' in result) || 'error' in result) throw new Error('PUBLIC_RPC_RESPONSE_INVALID');
  return result.result;
}
export function createBaseSepoliaReadRpc(url: string, methods: readonly string[], timeoutMs = 10_000,
  failover?: { readonly fetch: typeof fetch; readonly maxResponseChars?: number }): Rpc {
  if (methods.some(method => SEND_METHODS.has(method) || /^(?:wallet_|personal_|eth_send|eth_sign)/.test(method))) throw new Error('PUBLIC_RPC_METHOD_DENIED');
  const allowed = new Set(methods);
  return async (method, params, context) => {
    if (!allowed.has(method)) throw new Error('PUBLIC_RPC_METHOD_DENIED');
    if (abandoned(context)) throw new Error(READ_ABANDONED);
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), timeoutMs);
    // The caller's cancellation also ends a read in flight (its answer would be discarded anyway).
    const signal = context?.signal ? AbortSignal.any([controller.signal, context.signal]) : controller.signal;
    try {
      const response = await (failover?.fetch ?? fetch)(url, { method: 'POST', cache: 'no-store', signal,
        ...failover ? { redirect: 'error' } : {},
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) }).catch(() => {
          throw new Error(abandoned(context) ? READ_ABANDONED : 'PUBLIC_RPC_UNAVAILABLE');
        });
      // BUILD-FLOFI-EXECUTION-RECONCILIATION-003: some providers refuse a log range with HTTP 400 and say so only in the JSON-RPC body. Dropped with the
      // body, that refusal read as an outage: the window was never narrowed and the scan never advanced.
      const refusal = !response.ok && !failover && method === 'eth_getLogs' && LOG_REFUSAL_STATUS.has(response.status);
      if (!response.ok && !refusal && (!failover || response.status === 429))
        throw Object.assign(new Error('PUBLIC_RPC_UNAVAILABLE'), { rpcErrorCode: response.status });
      const text = await response.text();
      const limit = failover?.maxResponseChars ?? 1_048_576;
      if (text.length > limit) throw new Error('PUBLIC_RPC_RESPONSE_TOO_LARGE');
      const result: unknown = JSON.parse(text);
      if (!response.ok && (!result || typeof result !== 'object' || !('error' in result))) throw new Error('PUBLIC_RPC_UNAVAILABLE');
      if (refusal) {
        // It is this endpoint's refusal, as before, whatever its words and code: the pool asks the next one. Only what it says about the range is taken from it, for a caller that can narrow.
        let said: { readonly rpcErrorCode?: unknown; readonly rpcRangeRefused?: unknown } = { rpcErrorCode: response.status };
        try { rpcResult(result); } catch (cause) { if (logRangeRefused(cause)) said = { rpcErrorCode: (cause as { rpcErrorCode?: unknown }).rpcErrorCode, ...logRangeNamed(cause) || (cause as Error).message === 'PUBLIC_RPC_RESPONSE_INVALID' ? { rpcRangeRefused: true } : {} }; }
        throw Object.assign(new Error('PUBLIC_RPC_UNAVAILABLE'), said);
      }
      return rpcResult(result, failover ? { method, params, status: response.status, historicalTransaction: context?.historicalTransaction === true } : undefined);
    } catch (cause) {
      if (cause instanceof Error && /^[A-Z_]+$/.test(cause.message)) throw cause;
      if (abandoned(context)) throw new Error(READ_ABANDONED, { cause });
      throw new Error('PUBLIC_RPC_UNAVAILABLE', { cause });
    } finally { clearTimeout(timeout); }
  };
}
const PUBLIC_SWAP_RPC_METHODS = Object.freeze(['eth_chainId', 'eth_blockNumber', 'eth_getBlockByNumber', 'eth_getCode',
  'eth_call', 'eth_getBalance', 'eth_estimateGas', 'eth_gasPrice', 'eth_getTransactionReceipt', 'eth_getTransactionByHash']);

const QUOTE_READ_METHODS = ['eth_chainId', 'eth_getBlockByNumber', 'eth_getCode', 'eth_getStorageAt', 'eth_call'] as const;
const BATCH_LIMIT = 16;
const BATCH_REQUEST = 'quote.batch';
type PendingRead = { method: string; params: readonly unknown[]; resolve: (value: unknown) => void; reject: (reason: unknown) => void };
type QuoteRpcMetrics = {
  logical_calls: number;
  wire_calls: number;
  requests: number;
  batch_requests: number;
  fallbacks: number;
  provider_ms: number;
  paced_ms: number;
};
const quoteRpcMetrics = new AsyncLocalStorage<QuoteRpcMetrics>();
// The Aave client uses a serial queue rather than JSON-RPC envelopes. Share only the enclosing operation's counters.
export const currentReadMetrics = () => quoteRpcMetrics.getStore();
export async function measureQuoteRpc<T>(run: () => Promise<T>, log: (metrics: QuoteRpcMetrics) => void): Promise<T> {
  const metrics: QuoteRpcMetrics = { logical_calls: 0, wire_calls: 0, requests: 0, batch_requests: 0, fallbacks: 0, provider_ms: 0, paced_ms: 0 };
  try { return await quoteRpcMetrics.run(metrics, run); }
  finally { log(metrics); }
}

/** Coalesce independent reads from one indicative quote into a paced HTTP envelope. */
export function createCatalogQuoteReadRpc(url: string, chainId: number, pacing: ReturnType<typeof readPacingFor>): Rpc {
  return coalescingReadRpc(url, chainId, pacing, { methods: QUOTE_READ_METHODS, coalesced: QUOTE_READ_METHODS, retries: 2 });
}
/**
 * State reads small enough to share an envelope. Receipts, transactions and logs (large, and read one at a time by observation) and anything
 * else a caller allowlists are always sent alone, exactly as on the regular transport.
 */
const REVIEW_COALESCED_METHODS = Object.freeze(['eth_chainId', 'eth_getBlockByNumber', 'eth_getCode', 'eth_getStorageAt', 'eth_call', 'eth_getBalance',
  'eth_getTransactionCount', 'eth_estimateGas', 'eth_gasPrice', 'eth_maxPriorityFeePerGas']);
/**
 * BUILD-FLOFI-PERFORMANCE-AND-ENGINEERING-OPTIMIZATION-002: the Review and Execute read client of a catalog network. The same node, the same
 * allowlisted read methods, the same pacing and the same retries as the regular transport (`pacedReadRpc(createBaseSepoliaReadRpc(...))`); the
 * one difference is that state reads a caller asks for at the same moment travel in one paced JSON-RPC envelope instead of one pacing slot
 * each (production, public pacing: a Review's reads waited 250 ms each, while the indicative quote's 17 reads took 5 envelopes). A read asked
 * alone is sent alone. Observation and reconciliation use this client too: where they already asked several pinned-block reads at once,
 * those reads now share an envelope as well, with the same validation and the same fallback to single reads (reads that carry no cancellation signal and are
 * asked in the very same microtask by unrelated callers of this one transport can share an envelope: their answers stay bound by id, they
 * only share the envelope's fate). Every item of an envelope is validated by id and by
 * the single-read result rules; an envelope the provider does not answer completely is never used: its reads are asked again one by one.
 *
 * The envelope is only a faster way to ask. Where it does not get through (the node refuses or rate-limits batches, or one deadline is too
 * short for many reads at once), a Review must not fail where single reads would have answered: after `REVIEW_ENVELOPE_ATTEMPTS` unanswered
 * attempts the envelope is given up, batching pauses for 30 s and every read is asked alone with the regular transport's own deadline and
 * retries, which is exactly the transport the Review had before. An item the node left unanswered inside an answered envelope is asked alone
 * as well; an item refused for missing history is refused at once, as a single read is. A block read that returns full transactions is never put in an envelope (its size could void the whole envelope).
 */
const REVIEW_ENVELOPE_ATTEMPTS = 3;
export function createCatalogReviewReadRpc(url: string, chainId: number, pacing: ReturnType<typeof readPacingFor>, methods: readonly string[]): Rpc {
  return coalescingReadRpc(url, chainId, pacing, { methods, coalesced: REVIEW_COALESCED_METHODS.filter(method => methods.includes(method)),
    envelopeAttempts: REVIEW_ENVELOPE_ATTEMPTS });
}
/** The answers of an envelope of `count` reads by id (from 1), or null when it is incomplete, rejected or ambiguous: then no item of it is used. */
function envelopeAnswers(result: unknown, count: number): ReadonlyMap<number, unknown> | null {
  const byId = new Map<number, unknown>();
  if (Array.isArray(result)) for (const item of result) {
    if (!item || typeof item !== 'object' || item.jsonrpc !== '2.0' || !Number.isSafeInteger(item.id) || item.id < 1 || item.id > count || byId.has(item.id)
      || ('result' in item) === ('error' in item) || ('error' in item && (!item.error || typeof item.error !== 'object'))) return null;
    byId.set(item.id, item);
  }
  return byId.size === count ? byId : null;
}
/**
 * BUILD-FLOFI-EXECUTION-RELIABILITY-004 (P02): one endpoint of the bridges' read pool (`bridge-read-rpc.ts`). Measured in production on 2026-12-28: a bridge's
 * begin made 33 reads that took 0.8 s on the wire and 9.3 s waiting for their turn, one read every 250 ms. The pace stays; what changes is what one turn
 * carries: every small state read that is waiting when the turn comes travels in it, in one JSON-RPC envelope, and the same read asked twice is sent once.
 *
 *   validation   each item is bound to its read by id and judged by the rules of a single read; an incomplete or ambiguous envelope is never used
 *   refusal      an endpoint that refuses envelopes (or rate-limits them) is asked read by read, and envelopes pause there for 30 s
 *   pace         one queue per endpoint in the process: two flows that read the same endpoint at once never add up their paces
 *   outage       one attempt, as every read of this pool: the pool asks its next endpoint, and envelopes pause here for 30 s. Read by read, the first unanswered read ends the rest at once, so a
 *                dead endpoint never holds the queue for all of them
 *
 * Receipts, transactions, logs and simulations always travel alone. Reads only: no send method passes through here.
 */
const endpointTurns = new WeakMap<typeof fetch, Map<string, Rpc>>();
function sharedTurns(url: string, pacing: ReturnType<typeof readPacingFor>): Rpc {
  const turns = endpointTurns.get(fetch) ?? new Map<string, Rpc>(), key = JSON.stringify([url, pacing]);
  endpointTurns.set(fetch, turns);
  const turn = turns.get(key) ?? pacedReadRpc((_method, params) => (params[0] as () => Promise<unknown>)(), { retries: 0, ...pacing });
  turns.delete(key);
  if (turns.size >= 64) turns.delete(turns.keys().next().value!);
  turns.set(key, turn);
  return turn;
}
export function createPooledReadRpc(url: string, chainId: number, pacing: ReturnType<typeof readPacingFor>, methods: readonly string[], timeoutMs: number): Rpc {
  const single = createBaseSepoliaReadRpc(url, methods, timeoutMs), allowed = new Set(methods), joins = new Set(REVIEW_COALESCED_METHODS);
  const limit = chainId === 8453 && !pacing.maxInFlight ? 5 : BATCH_LIMIT;
  type Envelope = { open: boolean; readonly entries: (PendingRead & { readonly key: string })[] };
  const waiting = new Map<AbortSignal | undefined, Envelope>();
  let pausedUntil = 0;
  const travels: Rpc = async (method, params, context) => {
    if (method !== BATCH_REQUEST) return single(method, params, context);
    const envelope = params[0] as Envelope;
    close(envelope, context);
    if (envelope.entries.length === 1) return single(envelope.entries[0]!.method, envelope.entries[0]!.params, context);
    const deadline = AbortSignal.timeout(timeoutMs), signal = context?.signal ? AbortSignal.any([context.signal, deadline]) : deadline;
    const unanswered = () => new Error(abandoned(context) ? READ_ABANDONED : 'PUBLIC_RPC_UNAVAILABLE');
    const response = await fetch(url, { method: 'POST', cache: 'no-store', signal, headers: { 'content-type': 'application/json' },
      body: JSON.stringify(envelope.entries.map((entry, index) => ({ jsonrpc: '2.0', id: index + 1, method: entry.method, params: entry.params }))) }).catch(() => { throw unanswered(); });
    if ([400, 404, 405, 413, 415, 422, 429].includes(response.status)) return null;
    if (!response.ok) throw unanswered();
    const body = await response.text().catch(() => { throw unanswered(); });
    if (body.length > 1_048_576) return null;
    try { return JSON.parse(body) as unknown; } catch { return null; }
  };
  const turn = sharedTurns(url, pacing), paced: Rpc = (method, params, context) => turn(method, [() => travels(method, params, context)], context);
  /** Read by read, in order; the first one nobody answered ends the rest. */
  const alone = async (entries: readonly PendingRead[], context: RpcContext | undefined) => {
    let unanswered: unknown = null;
    for (const entry of entries) {
      if (unanswered !== null) { entry.reject(unanswered); continue; }
      try { entry.resolve(await paced(entry.method, entry.params, context)); }
      catch (cause) { entry.reject(cause); if (cause instanceof Error && (cause.message === 'PUBLIC_RPC_UNAVAILABLE' || cause.message === READ_ABANDONED)) unanswered = cause; }
    }
  };
  const close = (envelope: Envelope, context: RpcContext | undefined) => { envelope.open = false; if (waiting.get(context?.signal) === envelope) waiting.delete(context?.signal); };
  const travel = async (envelope: Envelope, context: RpcContext | undefined) => {
    const { entries } = envelope;
    let result: unknown;
    if (Date.now() < pausedUntil) { await Promise.resolve(); close(envelope, context); await alone(entries, context); return; }
    try { result = await paced(BATCH_REQUEST, [envelope], context); }
    catch (cause) {
      // Abandoned before its turn: the envelope never closed on the wire.
      close(envelope, context);
      // It may only refuse envelopes, with a status or a silence of its own: what is asked of it next is asked read by read. A dead endpoint is left at once all the same.
      if (entries.length > 1 && cause instanceof Error && cause.message === 'PUBLIC_RPC_UNAVAILABLE') pausedUntil = Date.now() + 30_000;
      for (const entry of entries) entry.reject(cause);
      return;
    }
    if (entries.length === 1) { entries[0]!.resolve(result); return; }
    const byId = envelopeAnswers(result, entries.length);
    if (!byId) { pausedUntil = Date.now() + 30_000; await alone(entries, context); return; }
    const again: PendingRead[] = [];
    for (const [index, entry] of entries.entries()) {
      try { entry.resolve(rpcResult(byId.get(index + 1))); }
      // Only an item the endpoint did not answer (a rate limit inside the envelope) is asked again, alone; missing history goes to the pool's next endpoint.
      catch (cause) { if (cause instanceof Error && cause.message === 'PUBLIC_RPC_UNAVAILABLE') again.push(entry); else entry.reject(cause); }
    }
    if (again.length) await alone(again, context);
  };
  return async (method, params, context) => {
    if (!allowed.has(method)) throw new Error('PUBLIC_RPC_METHOD_DENIED');
    if (!joins.has(method) || method === 'eth_getBlockByNumber' && params[1] === true) return paced(method, params, context);
    return new Promise<unknown>((resolve, reject) => {
      const scope = context?.signal, key = JSON.stringify([method, params]);
      const envelope = waiting.get(scope);
      if (envelope?.open) {
        const same = envelope.entries.find(entry => entry.key === key);
        if (same) {
          const first = { resolve: same.resolve, reject: same.reject };
          same.resolve = value => { first.resolve(value); resolve(value); };
          same.reject = reason => { first.reject(reason); reject(reason); };
          return;
        }
        if (envelope.entries.length < limit) { envelope.entries.push({ method, params, resolve, reject, key }); return; }
      }
      const next: Envelope = { open: true, entries: [{ method, params, resolve, reject, key }] };
      waiting.set(scope, next);
      void travel(next, context);
    });
  };
}
/** An envelope given up after its attempts: never retried by the pacing queue; its reads are asked alone instead. */
const ENVELOPE_GIVEN_UP = 'RPC_ENVELOPE_GIVEN_UP';
function coalescingReadRpc(url: string, chainId: number, pacing: ReturnType<typeof readPacingFor>,
  options: { readonly methods: readonly string[]; readonly coalesced: readonly string[]; readonly retries?: number; readonly envelopeAttempts?: number }): Rpc {
  const single = createBaseSepoliaReadRpc(url, options.methods), allowed = new Set(options.methods), coalesced = new Set(options.coalesced);
  const pending = new Map<AbortSignal | undefined, (PendingRead & { readonly key: string })[]>();
  // Public Base counts items even when they arrive in one envelope (25/second limit).
  const batchLimit = chainId === 8453 && !pacing.maxInFlight ? 5 : BATCH_LIMIT;
  let batchDisabledUntil = 0;
  // Unanswered attempts per envelope (keyed by the envelope's own item list, which the pacing queue passes again on each retry).
  const envelopeFailures = new WeakMap<object, number>();
  const send: Rpc = async (method, params, context) => {
    if (method !== BATCH_REQUEST) return single(method, params, context);
    const deadline = AbortSignal.timeout(10_000);
    const signal = context?.signal ? AbortSignal.any([context.signal, deadline]) : deadline;
    const response = await fetch(url, { method: 'POST', cache: 'no-store', signal,
      headers: { 'content-type': 'application/json' }, body: JSON.stringify(params) }).catch(() => {
      throw new Error(abandoned(context) ? READ_ABANDONED : 'PUBLIC_RPC_UNAVAILABLE');
    });
    if ([400, 405, 413, 415, 422].includes(response.status)) return null;
    if (!response.ok) throw new Error('PUBLIC_RPC_UNAVAILABLE');
    const body = await response.text().catch(() => {
      throw new Error(abandoned(context) ? READ_ABANDONED : 'PUBLIC_RPC_UNAVAILABLE');
    });
    if (body.length > 1_048_576) return null;
    try { return JSON.parse(body) as unknown; } catch { return null; }
  };
  const paced = pacedReadRpc(async (method, params, context) => {
    const metrics = quoteRpcMetrics.getStore(), start = performance.now();
    if (metrics) {
      metrics.requests++;
      metrics.wire_calls += method === BATCH_REQUEST ? params.length : 1;
      if (method === BATCH_REQUEST) metrics.batch_requests++;
    }
    try { return await send(method, params, context); }
    catch (cause) {
      if (method === BATCH_REQUEST && options.envelopeAttempts !== undefined && cause instanceof Error && cause.message === 'PUBLIC_RPC_UNAVAILABLE') {
        const failures = (envelopeFailures.get(params) ?? 0) + 1;
        envelopeFailures.set(params, failures);
        if (failures >= options.envelopeAttempts) throw new Error(ENVELOPE_GIVEN_UP, { cause });
      }
      throw cause;
    }
    finally { if (metrics) metrics.provider_ms += Math.round(performance.now() - start); }
  }, { ...pacing, ...options.retries === undefined ? {} : { retries: options.retries } });
  const dispatch: Rpc = async (method, params, context) => {
    const metrics = quoteRpcMetrics.getStore(), start = performance.now();
    try { return await paced(method, params, context); }
    finally { if (metrics) metrics.paced_ms += Math.round(performance.now() - start); }
  };
  async function flush(entries: PendingRead[], context: RpcContext | undefined) {
    const metrics = quoteRpcMetrics.getStore();
    const solo = (entry: PendingRead) => dispatch(entry.method, entry.params, context).then(entry.resolve, entry.reject);
    if (Date.now() < batchDisabledUntil || entries.length === 1) { await Promise.all(entries.map(solo)); return; }
    try {
      const result = await dispatch(BATCH_REQUEST, entries.map(({ method, params }, index) => ({ jsonrpc: '2.0', id: index + 1, method, params })), context);
      const byId = envelopeAnswers(result, entries.length);
      // Treat incomplete, rejected and ambiguous envelopes as provider incompatibility. No item from one is used.
      if (!byId) {
        batchDisabledUntil = Date.now() + 30_000;
        if (metrics) metrics.fallbacks += entries.length;
        await Promise.all(entries.map(solo));
        return;
      }
      await Promise.all(entries.map(async (entry, index) => {
        try { entry.resolve(rpcResult(byId.get(index + 1))); }
        catch (cause) {
          // The Review client answers an item as the regular transport answers a read: missing history (a lagging backend) is refused at
          // once, never asked again in the hope of another backend; only an item the node did not answer at all is asked alone.
          const historyRefused = options.envelopeAttempts !== undefined && cause instanceof Error && cause.message === 'PUBLIC_RPC_HISTORY_UNAVAILABLE';
          if (!readNotAnswered(cause) || historyRefused) { entry.reject(cause); return; }
          if (metrics) metrics.fallbacks++;
          await solo(entry);
        }
      }));
    } catch (cause) {
      const givenUp = cause instanceof Error && cause.message === ENVELOPE_GIVEN_UP;
      if (givenUp && !abandoned(context)) {
        batchDisabledUntil = Date.now() + 30_000;
        if (metrics) metrics.fallbacks += entries.length;
        await Promise.all(entries.map(solo));
        return;
      }
      // The caller left while the envelope was being given up: its reads are abandoned, never answered with the transport's internal code.
      const reason = givenUp ? new Error(READ_ABANDONED, { cause }) : cause;
      for (const entry of entries) entry.reject(reason);
    }
  }
  return chainBoundRpc(async (method, params, context) => {
    if (!allowed.has(method)) throw new Error('PUBLIC_RPC_METHOD_DENIED');
    const metrics = quoteRpcMetrics.getStore();
    if (metrics) metrics.logical_calls++;
    if (Date.now() < batchDisabledUntil || !coalesced.has(method) || method === 'eth_getBlockByNumber' && params[1] === true) return dispatch(method, params, context);
    const scope = context?.signal;
    return new Promise<unknown>((resolve, reject) => {
      let queue = pending.get(scope);
      if (!queue) {
        queue = [];
        pending.set(scope, queue);
        queueMicrotask(() => {
          const entries = pending.get(scope)!;
          pending.delete(scope);
          for (let start = 0; start < entries.length; start += batchLimit) void flush(entries.slice(start, start + batchLimit), context);
        });
      }
      // The same read (method, parameters and block) of the same caller, asked in the same moment, travels once: every one who asked gets that one answer, or that one failure.
      const key = JSON.stringify([method, params]), same = queue.find(entry => entry.key === key);
      if (same) {
        const first = { resolve: same.resolve, reject: same.reject };
        same.resolve = value => { first.resolve(value); resolve(value); };
        same.reject = reason => { first.reject(reason); reject(reason); };
        return;
      }
      queue.push({ method, params, resolve, reject, key });
    });
  }, chainId);
}
/**
 * BUILD-CLOUD-PARITY-001: the Base Sepolia read client of the public swap, at the public endpoint or the deployment's HTTPS override
 * `GRYLOO_BASE_SEPOLIA_RPC_URL` (the one Base Sepolia endpoint setting every Base Sepolia flow shares), bound to chain 84532 and paced
 * like the Router's: from a serverless platform's shared egress the public endpoint drops read bursts (measured on the Preview).
 */
export function baseSepoliaSwapRpc(override: string | undefined): Rpc {
  return chainBoundRpc(pacedReadRpc(createBaseSepoliaReadRpc(httpsRpcUrl(override, BASE_SEPOLIA.rpcUrl, 'PUBLIC_RPC_CONFIGURATION_INVALID'), PUBLIC_SWAP_RPC_METHODS)), BASE_SEPOLIA.chainId);
}
/** The live Base Sepolia read client of the Uniswap liquidity flow: the same endpoint setting, paced (see `pacedReadRpc`). */
export function baseSepoliaLiquidityRpc(override: string | undefined): Rpc {
  return pacedReadRpc(createBaseSepoliaReadRpc(baseSepoliaRpcUrl(override), UNISWAP_LIQUIDITY_RPC_METHODS));
}
/** The liquidity flow additionally simulates call sequences and discovers owner transactions by nonce. */
export const UNISWAP_LIQUIDITY_RPC_METHODS = Object.freeze(['eth_chainId', 'eth_blockNumber', 'eth_getBlockByNumber', 'eth_getCode', 'eth_call',
  'eth_getBalance', 'eth_getTransactionCount', 'eth_maxPriorityFeePerGas', 'eth_simulateV1', 'eth_getTransactionReceipt', 'eth_getTransactionByHash']);
/** A read client bound to one chain: any `eth_chainId` for another chain is refused, never followed. */
export function chainBoundRpc(rpc: Rpc, chainId: number): Rpc {
  return async (method, params, context) => {
    const result = await (context ? rpc(method, params, context) : rpc(method, params));
    if (method === 'eth_chainId' && (typeof result !== 'string' || !/^0x[0-9a-fA-F]{1,16}$/.test(result) || BigInt(result) !== BigInt(chainId))) throw new Error('WRONG_PROVIDER_CHAIN');
    return result;
  };
}
/**
 * BUILD-ETHEREUM-001: the Ethereum Sepolia read client of the public swap, at the public endpoint or the server-side HTTPS override
 * `GRYLOO_ETHEREUM_SEPOLIA_RPC_URL`. Never a fallback for Base Sepolia, and never one for Ethereum Mainnet.
 */
export function ethereumSepoliaSwapRpc(override: string | undefined, methods: readonly string[] = PUBLIC_SWAP_RPC_METHODS): Rpc {
  return chainBoundRpc(createBaseSepoliaReadRpc(httpsRpcUrl(override, ETHEREUM_SEPOLIA_SWAP.rpcUrl, 'PUBLIC_RPC_CONFIGURATION_INVALID'), methods), ETHEREUM_SEPOLIA_SWAP.chainId);
}
function httpsRpcUrl(override: string | undefined, fallback: string, code: string): string {
  if (override === undefined || override === '') return fallback;
  let url: URL;
  try { url = new URL(override); } catch { throw new Error(code); }
  if (url.protocol !== 'https:' || url.username || url.password || url.hash) throw new Error(code);
  return url.href;
}
/** Optional HTTPS override (e.g. a keyed provider for rate limits); anything else is a configuration error. */
export function baseSepoliaRpcUrl(override: string | undefined): string {
  if (override === undefined || override === '') return BASE_SEPOLIA.rpcUrl;
  let url: URL;
  try { url = new URL(override); } catch { throw new Error('UNISWAP_LIQUIDITY_RPC_CONFIGURATION_INVALID'); }
  if (url.protocol !== 'https:' || url.username || url.password || url.hash) throw new Error('UNISWAP_LIQUIDITY_RPC_CONFIGURATION_INVALID');
  return url.href;
}
/**
 * BUILD-FLOFI-EXECUTION-PERFORMANCE-001: a read that got no usable answer from the node — the transport failed (HTTP error, timeout, refused
 * connection), the node reported a rate, capacity or internal limit, or it does not have the pinned block yet (missing history, a lagging
 * backend). Distinct from an answer about the call itself (a revert, or another error the node returned for the call: PUBLIC_RPC_RESPONSE_INVALID).
 */
export function readNotAnswered(cause: unknown): boolean {
  return cause instanceof Error && (cause.message === 'PUBLIC_RPC_HISTORY_UNAVAILABLE' || cause.message === 'PUBLIC_RPC_UNAVAILABLE');
}
/** The transport's retries, or fewer when the caller handles an unanswered read itself (`RpcContext.retries`). */
const allowedRetries = (retries: number, context: RpcContext | undefined): number =>
  context?.retries === undefined || !Number.isFinite(context.retries) ? retries : Math.max(0, Math.min(retries, Math.floor(context.retries)));
/**
 * Public endpoints rate-limit bursts (public Base answered HTTP 429 "over rate limit" to the router's parallel Review reads
 * during the BUILD-ROUTER-001 preflight). Every router RPC is a read, so calls are paced through one queue per transport and
 * transport failures are retried with backoff. An answer the node gave (including a JSON-RPC error) is never retried.
 */
export function pacedReadRpc(rpc: Rpc, options: { minIntervalMs?: number; retries?: number; sleep?: (ms: number) => Promise<void>; maxInFlight?: number } = {}): Rpc {
  // Measured on public Base (2026-10-04): a burst of ~5 eth_call succeeds, then HTTP 429 for several seconds.
  const minIntervalMs = options.minIntervalMs ?? 250, retries = options.retries ?? 6;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms)));
  const maxInFlight = options.maxInFlight ?? 1;
  if (!Number.isSafeInteger(maxInFlight) || maxInFlight < 1 || maxInFlight > 8) throw new Error('RPC_PACING_INVALID');
  if (maxInFlight > 1) return concurrentPacedRpc(rpc, minIntervalMs, retries, sleep, maxInFlight);
  let queue: Promise<unknown> = Promise.resolve(), last = 0;
  return (method, params, context) => {
    const asked = performance.now();
    const run = queue.then(async () => {
      for (let attempt = 0; ; attempt++) {
        // P0 catalog reliability: a read whose caller is gone takes no pacing slot and no retry; the next caller's read starts at once.
        if (abandoned(context)) throw new Error(READ_ABANDONED);
        const wait = last + minIntervalMs - Date.now();
        if (wait > 0) await sleep(wait);
        if (abandoned(context)) throw new Error(READ_ABANDONED);
        last = Date.now();
        // What a slow Review waited for: its turn in the pacing queue (once, before the first request) and each request itself.
        if (attempt === 0) meter('rpc_wait', asked);
        try { return await metered('rpc', () => rpc(method, params, context)); }
        catch (cause) {
          if (!(cause instanceof Error && cause.message === 'PUBLIC_RPC_UNAVAILABLE') || logRangeNamed(cause) || attempt >= allowedRetries(retries, context) || abandoned(context)) throw cause;
          await backoff(sleep, 500 * 2 ** attempt, context);
        }
      }
    });
    queue = run.catch(() => undefined);
    return run;
  };
}
/**
 * BUILD-FLOFI-EXECUTION-PERFORMANCE-001: the dedicated-endpoint variant. Starts stay at least `minIntervalMs` apart, at most `maxInFlight` reads
 * run at once, and a transport failure pauses every later start for its backoff (the shared pause the one-at-a-time queue gives today). Same
 * retry rule: only PUBLIC_RPC_UNAVAILABLE is retried; an answer the node gave never is. Reads only; no send method passes through here.
 */
function concurrentPacedRpc(rpc: Rpc, minIntervalMs: number, retries: number, sleep: (ms: number) => Promise<void>, maxInFlight: number): Rpc {
  const { acquire, release, pause } = readTurns(minIntervalMs, maxInFlight, sleep);
  return async (method, params, context) => {
    const asked = performance.now();
    for (let attempt = 0; ; attempt++) {
      await acquire(context);
      // Last moment: the caller may have left while this read was being admitted.
      if (abandoned(context)) { release(); throw new Error(READ_ABANDONED); }
      if (attempt === 0) meter('rpc_wait', asked);
      try { return await metered('rpc', () => rpc(method, params, context)); }
      catch (cause) {
        const unanswered = cause instanceof Error && cause.message === 'PUBLIC_RPC_UNAVAILABLE' && !logRangeNamed(cause);
        // An unanswered read pauses the later starts for its backoff even when it is not retried itself (a one-attempt client, review: the
        // pause was skipped with `retries: 0`, so a rate-limited endpoint kept receiving six reads at once).
        if (unanswered) pause(500 * 2 ** attempt);
        if (!unanswered || attempt >= allowedRetries(retries, context) || abandoned(context)) throw cause;
      } finally { release(); }
    }
  };
}
/** The turns of a dedicated endpoint, shared by every client shape that reads one (the catalog clients above, the Aave client): when a read may start, and a pause for all of them. */
export function readTurns(minIntervalMs: number, maxInFlight: number, sleep: (ms: number) => Promise<void> = ms => new Promise<void>(resolve => setTimeout(resolve, ms))) {
  let last = 0, pausedUntil = 0, active = 0;
  const waiting: (() => void)[] = [];
  // P0 catalog reliability (review): a read whose caller left never takes a slot or a pacing turn, and a wake-up it received is passed on to the
  // next waiter, so an abandoned read cannot stall a live one.
  const acquire = async (context: RpcContext | undefined) => {
    for (;;) {
      // Also after a pause: a read woken by a release and abandoned while it waited out a throttle still holds the only wake-up there was.
      if (abandoned(context)) { if (active < maxInFlight) waiting.shift()?.(); throw new Error(READ_ABANDONED); }
      if (active < maxInFlight) {
        const wait = Math.max(last + minIntervalMs, pausedUntil) - Date.now();
        if (wait <= 0) { active++; last = Date.now(); return; }
        await backoff(sleep, wait, context);
      } else {
        await new Promise<void>(resolve => waiting.push(resolve));
      }
    }
  };
  const release = () => { active--; waiting.shift()?.(); };
  const pause = (ms: number) => { pausedUntil = Math.max(pausedUntil, Date.now() + ms); };
  return { acquire, release, pause };
}
/**
 * BUILD-FLOFI-EXECUTION-PERFORMANCE-001: read pacing for an operator-configured RPC endpoint. The public endpoints keep the measured
 * one-at-a-time, 250 ms pacing. `GRYLOO_RPC_READ_PROFILE=dedicated` declares that the operator's endpoints — a configured
 * `GRYLOO_<NETWORK>_RPC_URL`, the router's fallback URLs and its keyed Alchemy URL — are providers with capacity for parallel reads
 * (25 ms between starts, at most 6 in flight); it never applies to a public default URL.
 */
export function readPacingFor(env: Readonly<Record<string, string | undefined>>, operatorEndpoint: boolean): { minIntervalMs?: number; maxInFlight?: number } {
  return operatorEndpoint && env.GRYLOO_RPC_READ_PROFILE === 'dedicated' ? { minIntervalMs: 25, maxInFlight: 6 } : {};
}
