// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-EXECUTION-RECONCILIATION-002: an execution's `attention_required` flag is written only by the queue's dead-letter (`work-queue.ts`
 * `dead()`), and it is the flag the owner's Portfolio reads. When every task that ever stopped for a run was an `evidence.archive` and the run's
 * Evidence Bundle is now in the evidence store, the condition that set the flag is resolved by durable evidence (Support's lifecycle calls this
 * "verified resolved": the stopped archive's bundle is in the store). Production kept such a flag on a reconciled Jupiter swap for weeks after its
 * evidence was archived, so the owner's Portfolio still listed the swap as needing attention.
 *
 * The release is deliberately narrow and evidence-driven:
 *   - no attempt awaits reconciliation (a divergent result stays an active incident in Support);
 *   - the run no longer needs observation and its status is a settled one (RECONCILED, or a composition's COMPLETED / Pix's PAYMENT_SETTLED, which
 *     carry evidence): nothing about its transaction outcome is open;
 *   - its Evidence Bundle row exists in `evidence_objects` (archived);
 *   - at least one task stopped for it, and every stopped task is an `evidence.archive`, or (BUILD-FLOFI-EXECUTION-RECONCILIATION-003) a `reconcile` that ran
 *     out of its observation budget and whose LATER check of the same run finished: the question it stopped on is answered by the reconciled outcome.
 *     A `reconcile` nothing answered after it, one that stopped for any other reason, or any other kind keeps the flag;
 *   - no `evidence.archive` task is queued or running for it.
 * Nothing else changes: the run's status, error code, attempts, journal, evidence and stopped tasks stay exactly as recorded. A repair (CLI) release
 * is audited with its approval reference; the worker's automatic release is logged and reconstructable from the same durable rows. It never
 * touches a run that may still have an unknown financial outcome.
 */
import type { Database } from '@defi-workflow-engine/cloud-runtime';
import { recordAudit } from '../store.ts';

export const ATTENTION_RELEASE_AUDIT_KIND = 'SUPPORT_ATTENTION_RELEASE';
/** What answered the tasks that had stopped, by their kinds: the archive that later succeeded, the check that a later one finished, or both. */
export const attentionReleaseBasis = (kinds: readonly string[]) => !kinds.includes('reconcile') ? 'EVIDENCE_ARCHIVED_AFTER_ARCHIVE_STOP'
  : kinds.every(kind => kind === 'reconcile') ? 'CHECK_COMPLETED_AFTER_CHECK_STOP' : 'CHECK_AND_ARCHIVE_COMPLETED_AFTER_STOP';
const APPROVAL = /^[A-Za-z0-9][A-Za-z0-9._:/-]{2,127}$/;
const RUN_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

/** The predicate, over `execution_runs r`: shared by the worker, the dry run and the apply, so they can never disagree. */
const RESOLVED = `r.attention_required AND NOT r.needs_observation AND r.status IN ('RECONCILED', 'COMPLETED', 'PAYMENT_SETTLED')
  AND EXISTS (SELECT 1 FROM evidence_objects e WHERE e.tenant_id = r.tenant_id AND e.run_id = r.run_id)
  AND NOT EXISTS (SELECT 1 FROM execution_attempts a WHERE a.tenant_id = r.tenant_id AND a.run_id = r.run_id AND a.state = 'RECONCILIATION_REQUIRED')
  AND EXISTS (SELECT 1 FROM work_items d WHERE d.tenant_id = r.tenant_id AND d.run_id = r.run_id AND d.state = 'DEAD')
  AND NOT EXISTS (SELECT 1 FROM work_items d WHERE d.tenant_id = r.tenant_id AND d.run_id = r.run_id AND d.state = 'DEAD' AND d.kind <> 'evidence.archive'
    AND NOT (d.kind = 'reconcile' AND d.last_error = 'OBSERVATION_BUDGET_EXHAUSTED' AND EXISTS (SELECT 1 FROM work_items n WHERE n.tenant_id = d.tenant_id
      AND n.kind = d.kind AND n.dedupe_key = d.dedupe_key AND n.id > d.id AND n.state = 'DONE')))
  AND NOT EXISTS (SELECT 1 FROM work_items o WHERE o.tenant_id = r.tenant_id AND o.run_id = r.run_id AND o.state IN ('READY', 'LEASED')
    AND o.kind = 'evidence.archive' AND o.id::text IS DISTINCT FROM $3::text)`;

export type AttentionReleaseCandidate = { readonly runId: string; readonly flow: string; readonly status: string; readonly provenance: string;
  readonly errorCode: string | null; readonly stoppedTasks: readonly string[]; readonly basis: ReturnType<typeof attentionReleaseBasis>; readonly evidenceArchivedAt: string };
export type AttentionRelease = { readonly mode: 'DRY_RUN' | 'APPLY'; readonly candidates: readonly AttentionReleaseCandidate[];
  readonly released: readonly string[]; readonly skipped: readonly { readonly runId: string; readonly code: string }[]; readonly note: string };

type Row = { run_id: string; flow: string; status: string; provenance: string; error_code: string | null; stopped: string[]; kinds: string[]; archived_at: Date };
const SELECT = `SELECT r.run_id, r.flow, r.status, r.provenance, r.error_code,
    ARRAY(SELECT d.id::text FROM work_items d WHERE d.tenant_id = r.tenant_id AND d.run_id = r.run_id AND d.state = 'DEAD' ORDER BY d.id) AS stopped,
    ARRAY(SELECT DISTINCT d.kind FROM work_items d WHERE d.tenant_id = r.tenant_id AND d.run_id = r.run_id AND d.state = 'DEAD') AS kinds,
    (SELECT min(e.created_at) FROM evidence_objects e WHERE e.tenant_id = r.tenant_id AND e.run_id = r.run_id) AS archived_at
  FROM execution_runs r`;
const candidateOf = (row: Row): AttentionReleaseCandidate => ({ runId: row.run_id, flow: row.flow, status: row.status, provenance: row.provenance,
  errorCode: row.error_code, stoppedTasks: row.stopped, basis: attentionReleaseBasis(row.kinds), evidenceArchivedAt: row.archived_at.toISOString() });

/**
 * The worker's own release, right after an `evidence.archive` task archived a run's bundle (one statement, the same predicate). Returns whether the
 * flag was released; the caller logs it (`evidence.attention_released`). The admin audit table accepts only administrators and the CLI as actors,
 * so the automatic release is not written there: its basis stays reconstructable from durable rows (the archived bundle in `evidence_objects`
 * and the stopped `evidence.archive` tasks, which are never pruned), exactly the facts Support's lifecycle reads as "verified resolved".
 */
export async function releaseResolvedArchiveAttention(db: Database, tenantId: string, runId: string, currentWorkId: string | null = null): Promise<boolean> {
  // `currentWorkId`: the archive task running this release (still LEASED until it settles) is not an open archive of the run.
  // The run row is locked first, then the predicate is read in a new statement: a concurrent dead-letter (which locks the same row) is either
  // fully visible (its stopped task keeps the flag) or waits for this transaction (it then sets the flag again).
  return db.transaction(async tx => {
    if (!(await tx.query('SELECT 1 FROM execution_runs WHERE tenant_id = $1 AND run_id = $2 FOR UPDATE', [tenantId, runId])).rows.length) return false;
    const { rows } = await tx.query<{ run_id: string }>(`UPDATE execution_runs r SET attention_required = false
      WHERE r.tenant_id = $1 AND r.run_id = $2 AND ${RESOLVED} RETURNING r.run_id`, [tenantId, runId, currentWorkId]);
    return rows.length === 1;
  });
}

/**
 * The historical repair (admin CLI `release-attention`): a dry run lists every run the predicate selects now; `apply` (with an approval reference)
 * releases them one transaction per run — row locked, predicate re-checked under the lock, flag released, audit event written. Idempotent: a run
 * already released no longer matches and is skipped with its code; running it again releases nothing more.
 */
export async function releaseResolvedAttention(host: { readonly db: Database; readonly tenantId: string }, input: {
  readonly limit: number; readonly runId?: string; readonly now: Date;
  readonly apply?: { readonly approvalRef: string; readonly actor: string } }): Promise<AttentionRelease> {
  if (!Number.isSafeInteger(input.limit) || input.limit < 1 || input.limit > 500 || input.runId !== undefined && !RUN_ID.test(input.runId))
    throw new Error('ATTENTION_RELEASE_REQUEST_INVALID');
  if (input.apply && !APPROVAL.test(input.apply.approvalRef)) throw new Error('ATTENTION_RELEASE_APPROVAL_REQUIRED');
  const { rows } = await host.db.query<Row>(`${SELECT} WHERE r.tenant_id = $1 AND ($2::text IS NULL OR r.run_id = $2) AND ${RESOLVED}
    ORDER BY r.run_id LIMIT $4`, [host.tenantId, input.runId ?? null, null, input.limit]);
  const candidates = rows.map(candidateOf), released: string[] = [], skipped: { runId: string; code: string }[] = [];
  if (input.apply) for (const candidate of candidates) {
    const done = await host.db.transaction(async tx => {
      // Lock first, then read the predicate in a fresh statement (a concurrent dead-letter is never half-seen).
      await tx.query('SELECT 1 FROM execution_runs WHERE tenant_id = $1 AND run_id = $2 FOR UPDATE', [host.tenantId, candidate.runId]);
      const locked = await tx.query<Row>(`${SELECT} WHERE r.tenant_id = $1 AND r.run_id = $2 AND ${RESOLVED}`, [host.tenantId, candidate.runId, null]);
      if (!locked.rows[0]) return false;
      await tx.query(`UPDATE execution_runs SET attention_required = false WHERE tenant_id = $1 AND run_id = $2`, [host.tenantId, candidate.runId]);
      await recordAudit(tx, host.tenantId, { actor: input.apply!.actor, kind: ATTENTION_RELEASE_AUDIT_KIND, outcome: 'OK', target: `run:${candidate.runId}`,
        detail: { runId: candidate.runId, basis: attentionReleaseBasis(locked.rows[0].kinds), automatic: false, approvalRef: input.apply!.approvalRef,
          stoppedTasks: locked.rows[0].stopped.join(','), status: locked.rows[0].status, at: input.now.toISOString() } });
      return true;
    });
    if (done) released.push(candidate.runId); else skipped.push({ runId: candidate.runId, code: 'ATTENTION_RELEASE_NO_LONGER_ELIGIBLE' });
  }
  return { mode: input.apply ? 'APPLY' : 'DRY_RUN', candidates, released, skipped,
    note: 'Releases only flags whose every stopped task was an evidence archive, or a check that ran out of attempts and was finished by a later one, on runs no longer '
      + 'observed whose bundle is now archived. '
      + 'Status, error code, attempts, evidence and stopped tasks are unchanged. Every applied release is audited with its approval reference.' };
}
