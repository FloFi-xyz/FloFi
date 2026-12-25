// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-DEVELOPER-001: webhook events are DERIVED from FloFi's own state — the approval handoff and the runs its owner shares — never
 * reported by anyone. Each event has a dedupe key (`<type>:<approval or execution id>`), so deriving again adds nothing: convergent,
 * idempotent and safe for concurrent serverless instances. Events are notifications only: no FloFi state transition reads them.
 *
 *   approval.claimed       a wallet proved ownership and loaded the proposal in FloFi
 *   approval.applied       the proposal is in the owner's FloFi workflow (Review and signature still ahead)
 *   approval.ended         EXPIRED, SUPERSEDED, REVOKED or STALE (`data.status`)
 *   execution.started      a run of this approval was first seen (only while the owner shares status)
 *   execution.failed       that run ended with an error, unreconciled
 *   execution.reconciled   that run reconciled, with its evidence environment, outcome and bundle hash (never upgraded)
 *
 * Payloads carry ids, states and evidence facts only: never a wallet, a secret, calldata or a transaction.
 */
import { approvalWorkflowResults, sharedRunsRead, TERMINAL, type ApprovalRunReader, type EngineRuntime, type HandoffRecord, type HandoffStore, type RunProgress } from '../platform/index.ts';
import { mayHavePaid } from '../domain/bitcoin-transfer-status.ts';
import { isBitcoinApproval } from '../platform/approvals.ts';
import { developerRequesterRef, type ApprovalBinding, type DeveloperEventType, type DeveloperStore, type NewEvent } from './store.ts';

/** An APPLIED approval keeps being watched for runs this long; after that (or once it ended) it is settled. */
export const APPLIED_WATCH_MS = 7 * 86_400_000;
/**
 * BUILD-FLOFI-E2E-RELIABILITY-001 (developers review): how much longer an applied approval whose run reads keep failing is followed. It settles
 * by then (21 days after it was applied), well inside the 30-day event retention, so a read that never recovers can never outlive its own
 * recorded events and re-emit them under new ids; the purge also keeps the events of approvals still being followed.
 */
export const INCOMPLETE_READ_GRACE_MS = 14 * 86_400_000;

export function deriveEvents(binding: ApprovalBinding, h: HandoffRecord, runs: readonly RunProgress[] | null): readonly NewEvent[] {
  const events: NewEvent[] = [], base = { approvalId: h.handoffId, strategyId: binding.strategyId, workflowHash: h.workflowHash };
  const add = (type: DeveloperEventType, key: string, data: Record<string, unknown>) =>
    events.push({ type, dedupeKey: `${type}:${key}`, approvalId: h.handoffId, data: { ...base, ...data } });
  if (h.claimedAt) add('approval.claimed', h.handoffId, { status: 'CLAIMED' });
  if (h.appliedAt) add('approval.applied', h.handoffId, { status: 'APPLIED' });
  if (TERMINAL.includes(h.status)) add('approval.ended', h.handoffId, { status: h.status });
  for (const run of runs ?? []) {
    add('execution.started', run.executionId, { executionId: run.executionId });
    if (run.reconciled && run.evidenceEnvironment && run.evidenceOutcome && run.evidenceBundleHash)
      add('execution.reconciled', run.executionId, { executionId: run.executionId, status: run.status,
        evidence: { environment: run.evidenceEnvironment, outcome: run.evidenceOutcome, bundleHash: run.evidenceBundleHash } });
    // BUILD-BITCOIN-WALLET-005: not executed because another transaction already paid the recipients: "failed" would ask a partner to pay them again.
    else if (run.terminal && run.errorCode && !mayHavePaid(run.errorCode)) add('execution.failed', run.executionId, { executionId: run.executionId, status: run.status, errorCode: run.errorCode });
  }
  return events;
}

export async function exactRunProgress(h: HandoffRecord, reader: ApprovalRunReader) {
  const found = await approvalWorkflowResults(h, reader);
  const runs: RunProgress[] | null = found ? found.steps.flatMap(step => step.outcome?.kind === 'OWNER_RUN' ? [{
    executionId: step.outcome.executionId, flow: step.outcome.flow!, status: step.outcome.status,
    terminal: ['RECONCILED', 'FAILED', 'SKIPPED'].includes(step.state), reconciled: step.state === 'RECONCILED',
    errorCode: step.code, evidenceEnvironment: step.outcome.evidence?.environment ?? null, evidenceOutcome: step.outcome.evidence?.outcome ?? null,
    evidenceBundleHash: step.outcome.evidence?.bundleHash ?? null, updatedAt: step.updatedAt.toISOString(),
  }] : []) : null;
  return { found, runs };
}

export type SyncDeps = { readonly store: DeveloperStore; readonly handoffs: HandoffStore; readonly runtime: EngineRuntime; readonly now: Date; readonly workflowRuns?: ApprovalRunReader };
export type SyncFilter = Parameters<DeveloperStore['approvalsToSync']>[0];
/**
 * Re-derives the events of up to `limit` open developer approvals (least recently synced first) and records the new ones, fanned out to
 * their project's subscribed endpoints. Run reads happen as the claimant owner, only while the owner shares them. Returns how many
 * approvals were synced.
 */
export async function syncDeveloperApprovals(deps: SyncDeps, filter: SyncFilter, limit: number): Promise<number> {
  const bindings = await deps.store.approvalsToSync(filter, limit, deps.now);
  for (const binding of bindings) {
    const scope = { projectId: binding.projectId, environment: binding.environment };
    const h = await deps.handoffs.forRequester(binding.handoffId, { kind: 'DEVELOPER_PROJECT', ref: developerRequesterRef(scope.projectId, scope.environment) }, deps.now);
    if (!h) { await deps.store.markSynced(binding.handoffId, true, deps.now); continue; }
    // A runtime failure leaves the runs for the next sweep; the approval's own events are still derived. BUILD-FLOFI-E2E-RELIABILITY-001: a run
    // read that failed (or was incomplete) never lets the approval settle, so its run events are synced later instead of being lost.
    const live = binding.environment === 'production' && !isBitcoinApproval(h.plan);
    const read = live
      ? await (deps.workflowRuns ? exactRunProgress(h, deps.workflowRuns) : Promise.reject(new Error('WORKFLOW_READ_UNAVAILABLE'))).catch(() => undefined)
      : await sharedRunsRead(h, deps.runtime, deps.handoffs).catch(() => undefined);
    const readFailed = read === undefined || read !== null && 'complete' in read && !read.complete;
    const runs = read?.runs ?? null;
    const recorded = await deps.store.recordEvents(scope, deriveEvents(binding, h, runs), deps.now);
    const liveRun = read && 'found' in read ? read.found?.run : null;
    const exactSteps = read && 'found' in read ? read.found?.steps : undefined;
    for (const event of recorded) {
      if (event.type !== 'execution.reconciled') continue;
      const index = live ? exactSteps?.find(step => step.outcome?.executionId === event.data.executionId)?.stepIndex : 0;
      const step = index === undefined ? undefined : h.plan.steps[index];
      await deps.store.incrementUsage(scope, 'execution.reconciled', step ? `${step.network}:${step.protocol}` : '', deps.now);
    }
    const watchFrom = live ? (liveRun?.completedAt ?? liveRun?.expiresAt ?? h.expiresAt) : h.appliedAt;
    const applied = watchFrom === null ? null : deps.now.getTime() - watchFrom.getTime();
    const settled = TERMINAL.includes(h.status) && !readFailed && (!liveRun || ['CANCELLED', 'COMPLETED', 'FAILED', 'EXPIRED'].includes(liveRun.state))
      || applied !== null && applied > APPLIED_WATCH_MS + (readFailed ? INCOMPLETE_READ_GRACE_MS : 0);
    await deps.store.markSynced(binding.handoffId, settled, deps.now);
  }
  return bindings.length;
}
