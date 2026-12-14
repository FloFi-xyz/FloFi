// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-FINOPS-AUTOMATED-SYNC-002 P0: historical reconciliation of mainnet executions whose settlement the earlier verifier could not
 * prove (for example a Relay native fill paid through RelayRouter: UNIVERSAL_DELIVERY_NOT_INDEPENDENTLY_VERIFIABLE).
 *
 * Read-only on chain by construction. It never prepares, signs, submits, replays or replaces a transaction and moves no funds: for each
 * candidate it only applies the registered `execution.resume-observation` recovery (`registry.ts`), which re-queues the run's own
 * `reconcile` task under its original identity. The worker then re-observes the run with the current verifier; a delivery is recorded
 * only from transaction-specific on-chain evidence, never from a provider status.
 *
 *   dry run (default)  lists the candidates and each one's eligibility; writes nothing.
 *   apply              requires an approval reference and a reason; each run goes through `executeRecovery` (state token, per-tenant
 *                      lock, idempotency key derived from the approval reference, rate limit, audit record). Reruns are safe: an
 *                      already queued run is reported, and a repeated key returns the first result.
 */
import { createHash } from 'node:crypto';
import type { Database } from '@defi-workflow-engine/cloud-runtime';
import { freeText } from './diagnostics.ts';
import { auditRecoveryRefusal, executeRecovery, previewRecovery, RECOVERY_RATE_LIMIT, RecoveryRefusal, RUN_ID } from './recovery.ts';

const ACTION = 'execution.resume-observation' as const;
/** One apply never takes the whole tenant recovery budget: interactive Support & Recovery keeps headroom during an incident. */
export const HISTORICAL_BATCH_LIMIT = Math.max(1, RECOVERY_RATE_LIMIT - 10);
const FLOW = /^[a-z][a-z0-9-]{2,63}$/, CODE = /^[A-Z][A-Z0-9_]{2,80}$/, APPROVAL = /^[A-Za-z0-9._:#-]{3,80}$/;
/** The settlement codes the 2026-11-18 incident class leaves on a still-pending execution. */
export const HISTORICAL_SETTLEMENT_CODES = Object.freeze(['UNIVERSAL_DELIVERY_NOT_INDEPENDENTLY_VERIFIABLE', 'UNIVERSAL_DELIVERY_ORDER_NOT_BOUND',
  'UNIVERSAL_DELIVERY_DELAYED', 'UNIVERSAL_DESTINATION_PENDING', 'UNIVERSAL_REFUND_NOT_OBSERVED']);

export type HistoricalDisposition = 'ELIGIBLE' | 'QUEUED' | 'REPLAYED' | 'ALREADY_OBSERVING' | 'REFUSED' | 'RATE_LIMITED';
export type HistoricalCandidate = { readonly runId: string; readonly flow: string; readonly status: string; readonly errorCode: string | null;
  readonly attentionRequired: boolean; readonly disposition: HistoricalDisposition; readonly code: string | null };
export type HistoricalReconciliation = { readonly mode: 'DRY_RUN' | 'APPLY'; readonly flow: string; readonly codes: readonly string[];
  readonly candidates: readonly HistoricalCandidate[]; readonly queued: number; readonly remaining: number;
  readonly next: string | null; readonly excludedRunIds: number; readonly workflowRuns: readonly OpenWorkflowRun[]; readonly workflowRunsTruncated: boolean;
  readonly note: string };

/**
 * KAN-31 (FIX-01): the open mainnet workflow runs and their `workflow-run.advance` job, read-only. No recovery action applies to them: the
 * workflow worker observes each one until it settles or (for what nobody signed) its expiry, and the sweep re-arms a missing job. This lists
 * why each is still open so an operator never has to read job delivery counters to tell a wait from a stuck read.
 */
export type OpenWorkflowRunClass = 'NOT_STARTED' | 'OPEN_UNTIL_EXPIRY' | 'ATTENTION_OBSERVED' | 'EXPIRY_DUE' | 'HALTED_OWNER_DECIDES';
export type OpenWorkflowRun = { readonly runId: string; readonly requesterKind: string; readonly mode: string | null; readonly state: string; readonly code: string | null;
  readonly createdAt: string; readonly lastRunChangeAt: string; readonly expiresAt: string; readonly idleHours: number;
  readonly job: { readonly state: string; readonly deliveries: number; readonly nextAt: string | null } | null;
  readonly classification: OpenWorkflowRunClass; readonly nextStep: string };
const OPEN_RUN_NEXT: Readonly<Record<OpenWorkflowRunClass, string>> = {
  NOT_STARTED: 'Never started: the sweep expires it at its expiry. Nothing to recover.',
  // The run row alone cannot say whether its current step was already handed to the owner's wallet (steps and groups are not read here).
  OPEN_UNTIL_EXPIRY: 'In progress, observed by the worker. At expiry a step not yet handed to the wallet is blocked; a step or wallet batch already handed to the '
    + 'owner stays observed (confirm each step) or halts with its outcome unknown (wallet batch). Inspect its steps before concluding.',
  ATTENTION_OBSERVED: 'Something of it may be in flight: the worker keeps observing it and never expires it. Operator: inspect its groups and steps in Support & Recovery.',
  EXPIRY_DUE: 'Past its expiry while open: a step not yet handed to the wallet is blocked on the next worker pass; a step loaded for the owner whose flow '
    + 'never prepared a request for it is blocked a day after the expiry; one with a prepared or sent request stays observed or halts with its outcome '
    + 'unknown. Inspect its steps.',
  HALTED_OWNER_DECIDES: 'Stopped: its owner resumes or ends it. Nothing is observed automatically. If a wallet batch outcome is unknown, it is listed in '
    + 'Support as such: run the read-only wallet batch check.',
};
export async function openWorkflowRuns(db: Database, tenantId: string, now: Date, limit = 100): Promise<{ readonly runs: OpenWorkflowRun[]; readonly truncated: boolean }> {
  const bounded = Math.min(Math.max(1, limit), 500);
  const { rows } = await db.query<{ run_id: string; requester_kind: string; mode: string | null; state: string; code: string | null; created_at: Date; updated_at: Date;
    expires_at: Date; job_state: string | null; deliveries: number | null; available_at: Date | null }>(
    `SELECT r.run_id, r.requester_kind, r.mode, r.state, r.code, r.created_at, r.updated_at, r.expires_at, w.state AS job_state, w.deliveries, w.available_at
       FROM workflow_runs r JOIN mcp_handoffs h ON h.tenant_id = r.tenant_id AND h.handoff_id = r.handoff_id
       LEFT JOIN LATERAL (SELECT state, deliveries, available_at FROM work_items w WHERE w.tenant_id = r.tenant_id AND w.kind = 'workflow-run.advance'
         AND w.dedupe_key = r.run_id ORDER BY w.id DESC LIMIT 1) w ON true
      WHERE r.tenant_id = $1 AND h.network_environment = 'MAINNET' AND r.state IN ('PENDING', 'RUNNING', 'ATTENTION', 'HALTED')
      ORDER BY r.created_at, r.run_id LIMIT $2`, [tenantId, bounded + 1]);
  return { truncated: rows.length > bounded, runs: rows.slice(0, bounded).map(r => {
    const expired = r.expires_at.getTime() <= now.getTime();
    const classification: OpenWorkflowRunClass = r.state === 'HALTED' ? 'HALTED_OWNER_DECIDES' : r.state === 'ATTENTION' ? 'ATTENTION_OBSERVED'
      : r.state === 'PENDING' ? 'NOT_STARTED' : expired ? 'EXPIRY_DUE' : 'OPEN_UNTIL_EXPIRY';
    return { runId: r.run_id, requesterKind: r.requester_kind, mode: r.mode, state: r.state, code: r.code, createdAt: r.created_at.toISOString(),
      lastRunChangeAt: r.updated_at.toISOString(), expiresAt: r.expires_at.toISOString(),
      idleHours: Math.max(0, Math.floor((now.getTime() - r.updated_at.getTime()) / 3_600_000)),
      job: r.job_state ? { state: r.job_state, deliveries: Number(r.deliveries), nextAt: r.available_at?.toISOString() ?? null } : null,
      classification, nextStep: OPEN_RUN_NEXT[classification] };
  }) };
}

/**
 * KAN-31: a dry run reads ONE `REPEATABLE READ READ ONLY` snapshot. The database it hands `work` runs every query, and every nested
 * transaction, inside that snapshot (a write fails with SQLSTATE 25006), and cannot close the pool.
 */
export function readOnlySnapshot<T>(db: Database, work: (snapshot: Database) => Promise<T>): Promise<T> {
  return db.transaction(async tx => {
    await tx.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
    return work({ query: tx.query, transaction: inner => inner(tx), close: async () => { throw new Error('HISTORICAL_RECONCILIATION_READ_ONLY'); } });
  });
}

export async function historicalReconciliation(host: { readonly db: Database; readonly tenantId: string }, input: {
  readonly flow: string | null; readonly codes?: readonly string[]; readonly limit: number; readonly now: Date;
  readonly after?: string; readonly runId?: string;
  readonly apply?: { readonly approvalRef: string; readonly reason: string; readonly actor: string; readonly textRetentionDays?: number };
}): Promise<HistoricalReconciliation> {
  const codes = input.codes?.length ? [...new Set(input.codes)] : input.flow === 'crosschain-universal' && !input.runId ? [...HISTORICAL_SETTLEMENT_CODES] : [];
  if (input.flow !== null && !FLOW.test(input.flow) || !codes.every(code => CODE.test(code)) || !Number.isSafeInteger(input.limit) || input.limit < 1 || input.limit > 500
    || input.after !== undefined && !RUN_ID.test(input.after) || input.runId !== undefined && !RUN_ID.test(input.runId) || input.after && input.runId)
    throw new Error('HISTORICAL_RECONCILIATION_REQUEST_INVALID');
  const reason = input.apply ? freeText(input.apply.reason, 3, 200) : null;
  if (input.apply && (!APPROVAL.test(input.apply.approvalRef) || !reason)) throw new Error('HISTORICAL_RECONCILIATION_APPROVAL_REQUIRED');
  // An apply re-queues either the incident-class codes (the default for crosschain-universal), the codes named with --code, or one named run:
  // never every observed run of a flow (or of all flows) at once.
  if (input.apply && codes.length === 0 && !input.runId) throw new Error('HISTORICAL_RECONCILIATION_RUN_REQUIRED');
  // Only public mainnet runs that still ask for observation: a terminal run is never reopened by this procedure.
  const { rows } = await host.db.query<{ run_id: string; flow: string; status: string; error_code: string | null; attention_required: boolean }>(
    `SELECT run_id, flow, status, error_code, attention_required FROM execution_runs
      WHERE tenant_id = $1 AND provenance = 'PUBLIC_MAINNET' AND needs_observation
        AND run_id ~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$' AND run_id !~* '^0x'
        AND ($2::text IS NULL OR flow = $2) AND (cardinality($3::text[]) = 0 OR error_code = ANY($3::text[]))
        AND ($5::text IS NULL OR run_id > $5) AND ($6::text IS NULL OR run_id = $6)
      ORDER BY run_id LIMIT $4`, [host.tenantId, input.flow, codes, input.limit + 1, input.after ?? null, input.runId ?? null]);
  const candidates: HistoricalCandidate[] = [];
  let queued = 0, limited = false;
  for (const row of rows.slice(0, input.limit)) {
    const base = { runId: row.run_id, flow: row.flow, status: row.status, errorCode: row.error_code, attentionRequired: row.attention_required };
    if (!RUN_ID.test(row.run_id)) { candidates.push({ ...base, disposition: 'REFUSED', code: 'SUPPORT_RUN_ID_INVALID' }); continue; }
    if (limited) { candidates.push({ ...base, disposition: 'RATE_LIMITED', code: 'SUPPORT_RECOVERY_RATE_LIMITED' }); continue; }
    const preview = await previewRecovery(host, row.run_id, ACTION, input.now);
    if (!preview) { candidates.push({ ...base, disposition: 'REFUSED', code: 'SUPPORT_RUN_NOT_FOUND' }); continue; }
    if (!preview.eligibility.eligible) {
      // A queued or running check already re-observes the run with the current verifier after deployment.
      const observing = preview.eligibility.code === 'SUPPORT_ALREADY_SCHEDULED';
      candidates.push({ ...base, disposition: observing ? 'ALREADY_OBSERVING' : 'REFUSED', code: preview.eligibility.code });
      continue;
    }
    if (!input.apply) { candidates.push({ ...base, disposition: 'ELIGIBLE', code: null }); continue; }
    if (queued >= HISTORICAL_BATCH_LIMIT) { candidates.push({ ...base, disposition: 'RATE_LIMITED', code: 'HISTORICAL_BATCH_LIMIT' }); continue; }
    const idempotencyKey = 'hist-' + createHash('sha256').update(input.apply.approvalRef + '\0' + row.run_id).digest('hex').slice(0, 40);
    try {
      const result = await executeRecovery(host, input.apply.actor, { runId: row.run_id, action: ACTION, stateToken: preview.stateToken, idempotencyKey,
        reason: reason! }, input.now, input.apply.textRetentionDays);
      if (!result.replayed) queued++;
      candidates.push({ ...base, disposition: result.replayed ? 'REPLAYED' : 'QUEUED', code: null });
    } catch (cause) {
      if (!(cause instanceof RecoveryRefusal)) throw cause;
      // Every refused recovery is audited, as interactive refusals are (closed code and run id only).
      await auditRecoveryRefusal(host.db, host.tenantId, input.apply.actor, cause.code, { action: ACTION, runId: row.run_id, idempotencyKey }, input.now);
      limited = cause.code === 'SUPPORT_RECOVERY_RATE_LIMITED';
      candidates.push({ ...base, disposition: limited ? 'RATE_LIMITED' : cause.code === 'SUPPORT_ALREADY_SCHEDULED' ? 'ALREADY_OBSERVING' : 'REFUSED', code: cause.code });
    }
  }
  const remaining = candidates.filter(c => c.disposition === 'ELIGIBLE' || c.disposition === 'RATE_LIMITED').length;
  // Read-only and tenant-wide (whatever --flow/--code/--run select), only on the first page: never repeated per cursor page.
  const inventory = input.after ? { runs: [], truncated: false } : await openWorkflowRuns(host.db, host.tenantId, input.now);
  // Execution ids shaped like a hash are never candidates (they cannot be addressed by the recovery registry); they are counted, never hidden.
  const excludedRunIds = Number((await host.db.query<{ n: number }>(`SELECT count(*)::int AS n FROM execution_runs WHERE tenant_id = $1
    AND provenance = 'PUBLIC_MAINNET' AND needs_observation AND ($2::text IS NULL OR flow = $2) AND NOT (run_id ~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$' AND run_id !~* '^0x')`,
  [host.tenantId, input.flow])).rows[0]?.n ?? 0);
  return { mode: input.apply ? 'APPLY' : 'DRY_RUN', flow: input.flow ?? 'all', codes, candidates, queued, remaining,
    next: remaining && input.apply ? null : rows.length > input.limit ? rows[input.limit - 1]!.run_id : null, excludedRunIds,
    workflowRuns: inventory.runs, workflowRunsTruncated: inventory.truncated,
    note: 'Eligibility is permission to re-observe, not an on-chain outcome. The canonical worker records changes from verified evidence. '
      + 'Remaining counts this page only. If an apply page has remaining records, repeat it before following a cursor. '
      + 'A dry run reads only durable records. A recovery queues reads; it never prepares, signs, submits or replays a transaction.' };
}
