// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-PERFORMANCE-AND-ENGINEERING-OPTIMIZATION-002: independent reads started together and judged in their written order.
 *
 * A Review reads two chains and a provider that do not depend on each other. Awaiting them one after another makes the person wait for the
 * sum of their answers; starting them together makes the wait the slowest one. What must not change is the verdict: when several reads fail,
 * the failure the caller sees is the one the sequential code would have reported (the first in written order), never the one that happened to
 * arrive first. Both helpers keep that rule, and neither leaves a rejection unobserved when an earlier read already failed.
 *
 * Reads only. A step with an effect (a save, a claim, an invalidation) is never started ahead of the verdicts that precede it.
 */
import { started } from '../platform/bounded-reads.ts';
import type { Rpc } from './public-testnet-service.ts';

// One definition of an in-flight read for the platform and the server layer (the platform never imports the server layer).
export { started, type Started } from '../platform/bounded-reads.ts';

/**
 * Judges the reads in argument order: returns every value in that order, or throws the first failure in that order as soon as it and the reads
 * before it are known. It does not wait for the reads after a failure (their outcomes are observed, never left unhandled), so a failed
 * operation answers when the sequential code would have, not after every other read gave up.
 */
export async function inOrder<const T extends readonly unknown[]>(reads: { readonly [K in keyof T]: Promise<T[K]> | T[K] }): Promise<T> {
  const judged = (reads as readonly unknown[]).map(read => started(Promise.resolve(read))), values: unknown[] = [];
  for (const judge of judged) values.push(await judge());
  return values as unknown as T;
}

/**
 * The reads of one operation share one cancellation. Reads started ahead of an earlier verdict are still queued behind the transport's pacing,
 * or between its retries, when that verdict fails; ending the scope drops them (`RPC_READ_ABANDONED`: never sent, never retried) instead of
 * leaving them to ask a node for answers nobody will read. A caller's own signal still applies; the joined signal is one object per caller
 * signal, so reads of one operation keep sharing an envelope on a coalescing transport.
 */
export async function withReadScope<T>(run: (bind: (rpc: Rpc) => Rpc) => Promise<T>): Promise<T> {
  const scope = new AbortController(), joined = new WeakMap<AbortSignal, AbortSignal>();
  const signalFor = (caller: AbortSignal | undefined): AbortSignal => {
    if (!caller) return scope.signal;
    let signal = joined.get(caller);
    if (!signal) { signal = AbortSignal.any([caller, scope.signal]); joined.set(caller, signal); }
    return signal;
  };
  // BUILD-FLOFI-AGENTIC-PERFORMANCE-001: a caller's retry cap travels with the read (review), as its signal does.
  try { return await run(rpc => (method, params, context) => rpc(method, params, { signal: signalFor(context?.signal),
    ...context?.retries === undefined ? {} : { retries: context.retries } })); }
  finally { scope.abort(); }
}
