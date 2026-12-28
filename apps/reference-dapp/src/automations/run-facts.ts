// SPDX-License-Identifier: AGPL-3.0-only
/**
 * Issue #149: the recorded facts the Automations History needs to say what really happened in a run started from a proposal — whether it
 * was only simulated, refused, submitted, confirmed onchain or reconciled — read from the owner's own durable run (its attempts and its
 * observation flag), never from a provider answer. A read only: nothing here signs, submits, claims, applies, observes or decides anything.
 */
import type { EngineRuntime } from '../platform/index.ts';
import type { JupiterRecord } from '../server/jupiter-service';
import type { PublicRun } from '../server/public-testnet-service';
import type { RunAttemptView } from './views.ts';

/** One read of each run per view: the shared-runs lookup reads the run, and its attempts come from that same answer (no second read). */
export function onceEachRun(runtime: EngineRuntime): EngineRuntime {
  const reads = new Map<string, ReturnType<EngineRuntime['run']>>();
  const record = runtime.record, runs = runtime.runs;
  const records = new Map<string, ReturnType<NonNullable<typeof record>>>();
  const listings = new Map<string, ReturnType<NonNullable<typeof runs>>>();
  return { ...runtime, ...runs && { runs: (flow, owner) => {
    const key = JSON.stringify([flow, owner]);
    if (!listings.has(key)) listings.set(key, runs(flow, owner));
    return listings.get(key)!;
  } }, ...record && { record: (flow, id, owner) => {
    const key = JSON.stringify([flow, id, owner]);
    if (!records.has(key)) records.set(key, record(flow, id, owner));
    return records.get(key)!;
  } }, run: (runId, owner) => {
    const key = `${owner}\n${runId}`;
    if (!reads.has(key)) reads.set(key, runtime.run(runId, owner));
    return reads.get(key)!;
  } };
}

const text = (value: unknown) => typeof value === 'string' && value.length > 0 ? value : null;
// A projected PREPARED row can outlive a cancellation. Cross-check the record that sharedRunsRead
// already matched to the owner's approved workflow. Never expose the review or its signed contents.
function unsignedDeadline(value: unknown, owner: string, id: string, state: string) {
  if (!value || typeof value !== 'object') return;
  if ('review' in value) {
    const run = value as JupiterRecord;
    if (run.id === id && run.format === 'gryloo.jupiter-run.v1' && run.verdict === 'PENDING' && run.review?.owner === owner &&
        run.authorization && run.authorization === run.review.commitment && state === 'PREPARED' && run.attempt?.state === state &&
        run.attempt.signature === null && run.attempt.transaction === null) return run.review.expiresAt;
    return;
  }
  const run = value as PublicRun;
  if (run.quote?.executionId !== id || !run.reviewedManifestHash || run.reviewedManifestHash !== run.quote.manifestHash || run.divergence || run.outcome) return;
  const gasless = run.gasless?.at(-1);
  const attempt = gasless ?? run.attempts?.at(-1);
  // BUILD-FLOFI-UFA-005 (P05): a gasless request is SIGNING in the record and PREPARED in its row, as any other request a wallet has not answered.
  if (!attempt || (gasless?.state === 'SIGNING' ? 'PREPARED' : attempt.state) !== state || attempt.account !== owner || attempt.executionId !== id || attempt.manifestHash !== run.reviewedManifestHash ||
      attempt.txHash !== null || attempt.submittedAt !== null) return;
  if (gasless ? gasless.state === 'SIGNING' && gasless.signedAt === null : state === 'PREPARED') return run.quote.expiresAt;
}

/**
 * The run's public attempt facts (step, state, whether a hash is recorded as the hash itself, reconciled) and whether FloFi still observes it.
 * `null` when the run cannot be read: the History then says only what the run summary proves.
 */
export async function recordedRunFacts(reads: Pick<EngineRuntime, 'run' | 'record'>, executionId: string, owner: string):
  Promise<{ readonly reviewExpiresAt?: string; readonly needsObservation: boolean | null; readonly attempts: readonly RunAttemptView[] | null }> {
  const read = await reads.run(executionId, owner).catch(() => null);
  const run = read?.ok ? read.value : null;
  if (!run || run.runId !== executionId) return { needsObservation: null, attempts: null };
  // A record without an attempts list proves nothing about what was sent (an older API, a projector that omits it): unknown, never "none".
  if (!Array.isArray(run.attempts)) return { needsObservation: run.needsObservation === true, attempts: null };
  const all = run.attempts.flatMap((a): RunAttemptView[] => {
    const row = a && typeof a === 'object' ? a as Record<string, unknown> : {}, step = text(row.step), state = text(row.state);
    return step && state ? [{ step, state, transactionHash: text(row.transactionHash), reconciled: row.reconciled === true }] : [];
  });
  // The newest 64 (attempts are recorded oldest first; the lifecycle reads the latest), plus every attempt that landed, in order: an approval
  // recorded long before is never cut away, so the History never says "nothing was sent" for a run whose approval is confirmed onchain.
  const attempts = all.filter((a, i) => i >= all.length - 64 || a.state === 'CONFIRMED' || a.reconciled);
  // The approval page can apply an intention before the wallet is asked. Only the current, durable
  // review can establish the lifetime of an unsigned request. Reuse sharedRunsRead's cached record.
  const state = attempts.at(-1)?.state;
  if (reads.record && all.length === run.attempts.length && state === 'PREPARED' &&
      !run.attentionRequired && run.needsObservation === false && !run.hasEvidence && run.ownerAccount === owner) {
    const result = await reads.record(run.flow as Parameters<typeof reads.record>[0], executionId, owner);
    const deadline = result.ok ? unsignedDeadline(result.value, owner, executionId, state) : undefined;
    if (typeof deadline === 'string' && Number.isFinite(Date.parse(deadline))) return { needsObservation: false, attempts, reviewExpiresAt: deadline };
  }
  return { needsObservation: run.needsObservation === true, attempts };
}
