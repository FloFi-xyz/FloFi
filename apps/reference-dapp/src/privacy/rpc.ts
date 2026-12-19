// SPDX-License-Identifier: AGPL-3.0-only
import * as sdk from '@cloak.dev/sdk';

import { createSolanaRpcFromTransport, isJsonRpcPayload, SolanaError, SOLANA_ERROR__RPC__TRANSPORT_HTTP_ERROR, type RpcTransport } from '@solana/kit';

export const CLOAK_RPC_PATH = '/api/privacy/solana-rpc';
let cached: { origin: string; rpc: sdk.CloakRpc } | undefined;

const READS_BLOCKED = 'CLOAK_READS_BLOCKED';
/** The code a failed read is reported under: the sign-in wall is told apart from Solana or FloFi being unavailable. */
export const readFailureCode = (cause: unknown) => cause instanceof Error && cause.message === READS_BLOCKED ? READS_BLOCKED : 'CLOAK_RPC_UNAVAILABLE';
let linked: { readonly until: AbortSignal; readonly scope: string } | undefined;
/** The person's choice for one unlocked account, in memory only: it ends when that account locks and is never restored. */
export function allowLinkedReads(untilLock: AbortSignal, scope: string) {
  if (untilLock.aborted) return;
  const choice = linked = { until: untilLock, scope };
  untilLock.addEventListener('abort', () => { if (linked === choice) linked = undefined; }, { once: true });
}

/**
 * BUILD-PRIVACY-010 P07: reads leave the browser without the FloFi session cookie. A signed-in request first obtains a read pass that is
 * the same for everyone signed in during that minute and carries no submission authority; every read then goes out cookie-free with it.
 * This keeps the session out of read requests. It does not hide the account from FloFi or make reads unlinkable: FloFi's route still sees
 * the caller's network address and browser headers, the timing and the RPC parameters, the pass request that carried the session came
 * from the same address just before, and some parameters identify the account by themselves (the owner's public address in a balance
 * read is a wallet FloFi has on record). A deployment whose edge demands a sign-in cookie for every request (a protected Preview) answers
 * cookie-free reads itself; that is reported as CLOAK_READS_BLOCKED, and only the person's explicit choice sends reads with the session,
 * until the account locks. Submissions (owner-signed public deposits) always use the session: the route binds them to the account's wallet.
 */
function privacyRpc(endpoint: string): sdk.CloakRpc {
  let pass: { until: number; pending: Promise<string> } | undefined;
  async function post(body: string, ticket: string | null, signal?: AbortSignal, consent?: NonNullable<typeof linked>) {
    // The pass is minted at the protected origin. Only reads can leave it, without credentials or redirects.
    const remote = ticket && !consent && process.env.FLOFI_CLOAK_READ_ENDPOINT;
    const response = await fetch(remote ? remote + CLOAK_RPC_PATH : endpoint, { method: 'POST', credentials: ticket && !consent ? 'omit' : 'same-origin',
      cache: 'no-store', referrerPolicy: 'no-referrer', redirect: ticket && !consent ? 'manual' : 'error', body, ...(consent ? { signal: signal ? AbortSignal.any([signal, consent.until]) : consent.until } : signal ? { signal } : {}),
      headers: { 'content-type': 'application/json', ...(consent ? { 'x-flofi-linked-read': consent.scope } : ticket ? { 'x-flofi-read-pass': ticket } : {}) } });
    // FloFi's route answers 401 to nothing: a sign-in wall in front of it did. Not transient, so it is not retried.
    if (ticket && !consent && (response.type === 'opaqueredirect' || response.status === 401)) throw new Error(READS_BLOCKED);
    if (!response.ok) throw new SolanaError(SOLANA_ERROR__RPC__TRANSPORT_HTTP_ERROR,
      { headers: new Headers(), statusCode: response.status, message: 'CLOAK_RPC_UNAVAILABLE' });
    // Preserve the original u64 lexeme before Kit applies its method-specific transforms.
    // Older engines without JSON source context fail closed on unsafe integer values.
    const result = JSON.parse(await response.text(), (_key: string, value: unknown, context?: { source?: string }) => {
      if (typeof value !== 'number' || !Number.isInteger(value) || Number.isSafeInteger(value)) return value;
      if (!context?.source || !/^-?\d+$/.test(context.source)) throw new Error('CLOAK_RPC_INTEGER_INVALID');
      return BigInt(context.source);
    });
    if (result?.error) return { jsonrpc: '2.0', id: 1, error: {
      code: Number.isSafeInteger(result.error.code) ? result.error.code : -32000, message: 'CLOAK_RPC_UNAVAILABLE' } };
    return result;
  }
  async function issue(): Promise<string> {
    const reply = await post(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'flofiReadPass', params: [] }), null, AbortSignal.timeout(10_000));
    if (typeof reply?.result !== 'string' || !/^[\w-]{43}$/.test(reply.result)) throw new Error('CLOAK_RPC_UNAVAILABLE');
    return reply.result;
  }
  const transport: RpcTransport = async ({ payload, signal }) => {
    if (!isJsonRpcPayload(payload)) throw new Error('CLOAK_RPC_INPUT_INVALID');
    const authenticated = payload.method === 'sendTransaction' || payload.method === 'simulateTransaction';
    const consent = authenticated ? undefined : linked;
    if (!authenticated && !consent && (!pass || pass.until <= Date.now())) {
      const current = { until: Date.now() + 45_000, pending: issue() };
      pass = current;
      void current.pending.catch(() => { if (pass === current) pass = undefined; });
    }
    const ticket = authenticated || consent ? null : await pass!.pending;
    // Kit's request transformer rejects integer overflow before the transport.
    // Use one fixed id so request counters cannot link reads across sessions.
    const body = JSON.stringify({ ...payload, id: 1 }, (_key, value: unknown) => typeof value === 'bigint' ? Number(value) : value);
    return post(body, ticket, signal, consent);
  };
  // Preserve the actual endpoint used by the SDK's relay-origin guard.
  return new Proxy(createSolanaRpcFromTransport(transport), {
    get: (target, key, receiver) => key === 'endpoint' ? endpoint : Reflect.get(target, key, receiver),
    has: (target, key) => key === 'endpoint' || Reflect.has(target, key),
  }) as unknown as sdk.CloakRpc;
}
export function cloakRpc(): sdk.CloakRpc {
  const origin = location.origin;
  if (cached?.origin !== origin) cached = { origin, rpc: privacyRpc(new URL(CLOAK_RPC_PATH, origin).toString()) };
  return cached.rpc;
}

const sleepFor = (ms: number, signal?: AbortSignal) => new Promise<void>((resolve, reject) => {
  if (signal?.aborted) return reject(signal.reason);
  const timer = setTimeout(() => { signal?.removeEventListener('abort', stop); resolve(); }, ms);
  const stop = () => { clearTimeout(timer); reject(signal!.reason); };
  signal?.addEventListener('abort', stop, { once: true });
});
/** Transient for a SAFE READ only: a transport failure, a rate limit or an upstream node behind the requested slot. */
export const transientRead = (cause: unknown) => sdk.isRpcTransportError(cause) || sdk.isMinContextSlotNotReached(cause);
/**
 * Bounded retries for a safe read (never a submission or a signature prompt): three attempts, 0.4 s then 1.2 s apart. The server route
 * retries the upstream on its side too; this covers the hop between the browser and FloFi and slot-floor misses on a load-balanced RPC.
 */
export async function retryRead<T>(read: () => Promise<T>, signal?: AbortSignal, delays: readonly number[] = [400, 1_200]): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try { return await read(); }
    catch (cause) {
      if (attempt >= delays.length || signal?.aborted || !transientRead(cause)) throw cause;
      await sleepFor(delays[attempt]!, signal);
    }
  }
}
