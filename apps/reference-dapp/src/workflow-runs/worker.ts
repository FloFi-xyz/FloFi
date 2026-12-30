// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-CHAT-E2E-001: workflow runs on a worker process (`backend/main.ts worker` with FLOFI_WORKFLOW_RUNS=enabled). The `workflow-run.advance`
 * handler observes in-flight owner-signed steps through the worker's own flow services (read-only, as the step's wallet) and mirrors delegated
 * executions into their runs; it never signs or submits, and it never makes a step READY (that needs the requester surface's own policy, so it
 * happens when the owner continues in FloFi). The sweep expires runs that never started and re-arms open runs whose work item is missing.
 *
 * BUILD-FLOFI-UNIVERSAL-WORKFLOW-002 (reviewed boundary change): for USER_FUNDED runs the worker also RELAYS what the owner's wallet already
 * signed and is due — an owner-signed ERC-4337 user operation (to a bundler, after its simulation) or owner-signed Solana transactions (fee
 * payer = owner, asserted before each send) — and reconciles groups from the chain. It holds no signer and can create no transaction; the
 * flow services keep their observe-only transports.
 */
import type { Database, Logger, WorkHandler } from '@defi-workflow-engine/cloud-runtime';
import { createPgDelegationStore } from '../delegation/pg-store.ts';
import type { McpRuntime as EngineRuntime } from '../mcp/runtime.ts';
import { createPgWorkflowRunStore, type WorkflowRunStore } from './pg-store.ts';
import { advanceRun, type RunnerDeps } from './runner.ts';
import { batchAnswerLost, settleClosedBatches, verifiedDeclinesOf } from './lost-batch-answer.ts';
import { ADVANCE_TRANSIENT_RETRY_MS, ADVANCE_TRANSIENT_WINDOW_MS, WALLET_REQUEST_REJECTED, TERMINAL_RUN, WORKFLOW_RUN_ADVANCE_KIND } from './state-machine.ts';
import { backoffMs } from '@defi-workflow-engine/cloud-runtime';
import { userFundedRuntime } from '../user-funded/runtime.ts';
import { createPgHandoffStore } from '../platform/handoff-store.ts';
import { bitcoinOriginReader, type BitcoinOriginReader } from './bitcoin-origin-step.ts';

type Env = Readonly<Record<string, string | undefined>>;
const RUN_ID = /^wfr_[a-z2-7]{26}$/;
export const WORKFLOW_RUN_WORK_KINDS = Object.freeze([WORKFLOW_RUN_ADVANCE_KIND] as const);

/**
 * KAN-31 (FIX-01, production 2026-11-28): a pass that only waits — for the owner's signature, a delivery not readable yet, a read the chain or a
 * provider cannot answer — keeps its own short cadence (15 s – 5 min) while the run is moving. Once nothing of the run (run, step or group) has
 * changed for STALLED_AFTER_MS, the same wait is retried at least every STALLED_RETRY_MS instead: production re-ran four such waits 295–458
 * times each, every 15–60 s for days, through re-armed work items. Observation never stops: an open run keeps its item and its expiry pass
 * (the wait is never scheduled past the run's expiry), the first change makes it prompt again, and an owner action advances the run itself.
 * Deliberately tight cadences (below 15 s: a Solana submission sending its next transaction, a Solana batch's chain proof inside its window)
 * keep their own timing; 15 s waits (a submitted group's receipt, a bridge delivery, an operator pause) are paced like any other once stalled.
 * An owner action re-arms the run's job sooner (`enqueue` only ever moves a READY job earlier; one that is being processed keeps the delay
 * its pass settles, so an action landing in that instant waits at most that delay).
 */
export const STALLED_AFTER_MS = 60 * 60_000, STALLED_RETRY_MS = 10 * 60_000;
/**
 * BUILD-FLOFI-EXECUTION-RECONCILIATION-002: a run unchanged for a day is looked at every 30 minutes (48 passes a day instead of 144). Its expiry
 * pass still runs on time (never scheduled past the expiry), its first change makes it prompt again, and an owner action advances it at once.
 */
export const LONG_STALLED_AFTER_MS = 24 * 3_600_000, LONG_STALLED_RETRY_MS = 30 * 60_000;
export function stalledRetryMs(retryMs: number, facts: { readonly lastProgressAt: Date | null; readonly expiresAt: Date | null; readonly open: boolean }, now: Date): number {
  if (retryMs < 15_000 || retryMs >= STALLED_RETRY_MS || !facts.lastProgressAt) return retryMs;
  const quiet = now.getTime() - facts.lastProgressAt.getTime();
  if (quiet < STALLED_AFTER_MS) return retryMs;
  const untilExpiry = facts.open && facts.expiresAt && facts.expiresAt > now ? facts.expiresAt.getTime() - now.getTime() + 1_000 : Number.POSITIVE_INFINITY;
  return Math.max(retryMs, Math.min(quiet >= LONG_STALLED_AFTER_MS ? LONG_STALLED_RETRY_MS : STALLED_RETRY_MS, untilExpiry));
}
/**
 * BUILD-FLOFI-EXECUTION-RECONCILIATION-003 (P05): whether a pass ended on an answer rather than on a read nobody could make. A run in ATTENTION for what the
 * chain or its own record says (a mismatch, a delivery not observed) gets the same answer from the same facts: it was asked every 20 seconds for its first
 * hour, 180 times. A read that failed says nothing, and keeps the run's own short cadence.
 */
const UNANSWERED = /(?:_UNAVAILABLE|_RATE_LIMITED|_TIMEOUT|_INCOMPLETE)$|^RECONCILIATION_FAILED$/;
export const answered = (result: { readonly state: string; readonly code: string | null }): boolean => result.state === 'ATTENTION' && result.code !== null && !UNANSWERED.test(result.code);
/** The same answer again waits a quarter of the time nothing has changed (about 20 looks in the first hour), up to the stalled cadence. Never a give-up. */
export const answeredRetryMs = (retryMs: number, quietMs: number): number => Math.max(retryMs, Math.min(STALLED_RETRY_MS, Math.round(quietMs / 4)));
export async function pacedRetryMs(deps: RunnerDeps, runId: string, retryMs: number, result?: { readonly state: string; readonly code: string | null }): Promise<number> {
  try {
    const [run, lastProgressAt] = await Promise.all([deps.store.byId(runId), deps.store.lastProgressAt(runId)]);
    if (!run) return retryMs;
    const open = run.state === 'PENDING' || run.state === 'RUNNING' || run.state === 'ATTENTION', since = lastProgressAt ?? run.updatedAt, now = deps.now();
    const own = result && answered(result) ? answeredRetryMs(retryMs, now.getTime() - since.getTime()) : retryMs;
    return stalledRetryMs(own, { lastProgressAt: since, expiresAt: run.expiresAt, open }, now);
  } catch { return retryMs; } // pacing is advisory: a failed read keeps the pass's own cadence
}

/** The advance handler: at-least-once, idempotent; a wait is a retry of the same item, an owner wait completes it (the owner's action re-arms). */
export function workflowRunHandlers(deps: RunnerDeps): Record<(typeof WORKFLOW_RUN_WORK_KINDS)[number], WorkHandler> {
  return {
    [WORKFLOW_RUN_ADVANCE_KIND]: async (item, settle) => {
      const runId = item.payload.runId;
      if (typeof runId !== 'string' || !RUN_ID.test(runId)) { await settle({ outcome: 'DEAD', reason: 'WORK_PAYLOAD_INVALID' }); return; }
      // BUILD-FLOFI-EXECUTION-RECONCILIATION-003 (P04), -RELIABILITY-004 (P01): read the chain for a run that closed with an unknown wallet batch, asked by the sweep or by an operator.
      if (item.payload.closedBatches === 'approved' || item.payload.closedBatches === 'automatic') {
        const run = await deps.store.byId(runId);
        const { unread } = run && ['HALTED', 'CANCELLED'].includes(run.state)
          ? await settleClosedBatches({ store: deps.store, userFunded: deps.userFunded ?? null, now: deps.now, log: deps.log }, run, await deps.store.groups(runId)) : { unread: false };
        // The chain could not be read: an operator's request is asked again for an hour, then it ends unanswered (the outcome stays unknown and it may be asked again).
        // The sweep's own is asked again by a later sweep (`CLOSED_BATCH_RETRY_MS`), never meanwhile.
        if (unread && item.payload.closedBatches === 'approved' && deps.now().getTime() - item.createdAt.getTime() < ADVANCE_TRANSIENT_WINDOW_MS) {
          await settle({ outcome: 'RETRY', delayMs: Math.min(backoffMs(item.deliveries), ADVANCE_TRANSIENT_RETRY_MS), reason: 'WALLET_BATCH_WINDOW_UNREADABLE' });
          return;
        }
        if (!run || TERMINAL_RUN.includes(run.state)) { await settle({ outcome: 'DONE' }); return; }
      }
      let result: Awaited<ReturnType<typeof advanceRun>>;
      try {
        // A single wallet batch may have been rejected while the tab was closing. The report alone proves nothing.
        // Reuse the owner's guarded closure only after the on-chain window and margin, for the exact unchanged preparation.
        const current = deps.userFunded && await deps.store.byId(runId);
        if (current?.mode === 'USER_FUNDED' && current.state === 'RUNNING' && current.stepCount === 1) {
          const [group] = await deps.store.groups(runId);
          if (group && batchAnswerLost(group, deps.now())) {
            const { verified } = await verifiedDeclinesOf(deps, current);
            if (verified.has(group.groupIndex)) {
              await deps.store.cancel(runId, current.version, WALLET_REQUEST_REJECTED, deps.now(), { verifiedDeclines: verified, onlyIfDeclineVerified: true });
              await settle({ outcome: 'DONE' });
              return;
            }
          }
        }
        result = await advanceRun(deps, runId);
      }
      catch (error) {
        // A transient failure inside the window is retried within a minute (`ADVANCE_TRANSIENT_RETRY_MS`); outside it, the worker's own backoff.
        // Nothing was signed or submitted by the failed pass; the next one re-reads the run (idempotent, at-least-once).
        if (deps.now().getTime() - item.createdAt.getTime() >= ADVANCE_TRANSIENT_WINDOW_MS) throw error;
        const code = error instanceof Error && /^[A-Z][A-Z0-9_]{2,80}$/.test(error.message) ? error.message : 'WORKFLOW_RUN_ADVANCE_FAILED';
        deps.log('workflow_run.advance_failed', { run: runId, code });
        await settle({ outcome: 'RETRY', delayMs: Math.min(backoffMs(item.deliveries), ADVANCE_TRANSIENT_RETRY_MS), reason: code });
        return;
      }
      deps.log('workflow_run.advanced', { run: runId, state: result.state, code: result.code });
      if (result.retryMs === null) { await settle({ outcome: 'DONE' }); return; }
      // `advanceRun` returns after a pass that made no progress; progress in this call appended an event, which keeps the cadence prompt.
      const delayMs = await pacedRetryMs(deps, runId, result.retryMs, result);
      if (delayMs !== result.retryMs) deps.log('workflow_run.stalled_wait', { run: runId, code: result.code, retry_ms: delayMs });
      await settle({ outcome: 'RETRY', delayMs, reason: 'WORKFLOW_RUN_WAITING' });
    },
  };
}

/** Expires runs that never started and re-arms open runs without a pending advance item (defense in depth after a crash). */
export async function sweepWorkflowRuns(store: WorkflowRunStore, db: Database, tenantId: string, now: Date): Promise<{ readonly expired: number; readonly rearmed: number }> {
  const expired = (await db.query(`SELECT run_id, version FROM workflow_runs WHERE tenant_id = $1 AND state = 'PENDING' AND expires_at <= $2 LIMIT 100`, [tenantId, now])).rows;
  let n = 0;
  for (const row of expired) if (await store.transition(String(row.run_id), { version: Number(row.version), from: ['PENDING'] }, 'EXPIRED', { code: 'WORKFLOW_RUN_EXPIRED' })) n++;
  // BUILD-FLOFI-EXECUTION-RECONCILIATION-002: a stopped (DEAD) run is re-armed only for a legitimate recovery condition (`openWithoutWork`).
  const open = await store.openWithoutWork(100, now);
  for (const runId of open) await store.advanceLater(runId);
  // BUILD-FLOFI-EXECUTION-RELIABILITY-004 (P01): a run that stopped while nobody could read the chain is not left unknown for good. A few at a time: each reads history.
  for (const runId of await store.closedBatchesToRead(3, now)) await store.readClosedBatches(runId);
  return { expired: n, rearmed: open.length };
}

/** `capabilities`: what this runner can do beyond observing owner steps, for its startup log (`enabled`, or the closed code that disabled it). */
export type WorkflowRunWorkerParts = { readonly handlers: Readonly<Record<string, WorkHandler>>; readonly sweep: () => Promise<{ readonly expired: number; readonly rearmed: number }>;
  readonly capabilities: { readonly userFunded: string; readonly delegation: boolean } };
/**
 * `bitcoinBridgeRecord` (BUILD-BITCOIN-CROSSCHAIN-004-COMPLETION): this worker's own read-only load of a Bitcoin-origin (`btcx-`) run. A Bitcoin run
 * belongs to a FloFi account, never to a wallet principal, so the worker reads only a run id the step's approval handoff bound (its claimant's
 * account-scoped Simulate did), and only one whose Review names that handoff and matches the step (`bitcoin-origin-step.ts`). Absent: Bitcoin-origin
 * steps are not observed here (they wait; the owner's own status poll observes them).
 */
export function workflowRunWorkerParts(env: Env, db: Database, tenantId: string, logger: Logger, runtime: EngineRuntime,
  bitcoinBridgeRecord?: BitcoinOriginReader['record']): WorkflowRunWorkerParts | { readonly disabled: string; readonly reason: string | null } {
  if (env.FLOFI_WORKFLOW_RUNS !== 'enabled') return { disabled: 'WORKFLOW_RUNS_NOT_ENABLED', reason: null };
  const store = createPgWorkflowRunStore(db, tenantId);
  const delegation = env.FLOFI_DELEGATION === 'enabled' ? createPgDelegationStore(db, tenantId) : null;
  const userFunded = userFundedRuntime(env, fetch, { db, tenantId });
  const deps: RunnerDeps = { store, runtime, delegation, policyFor: () => null, now: () => new Date(), log: (event, fields) => logger.info(event, fields),
    userFunded: userFunded.deps, ...bitcoinBridgeRecord ? { bitcoinOrigin: bitcoinOriginReader(createPgHandoffStore(db, tenantId), bitcoinBridgeRecord) } : {} };
  return { handlers: workflowRunHandlers(deps), sweep: () => sweepWorkflowRuns(store, db, tenantId, new Date()),
    capabilities: { userFunded: userFunded.deps ? 'enabled' : userFunded.facts.code ?? 'USER_FUNDED_NOT_ENABLED', delegation: delegation !== null } };
}
