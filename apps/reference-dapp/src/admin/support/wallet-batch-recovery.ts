// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-EXECUTION-RECONCILIATION-003 (P04, P07): the historical procedure for runs that closed with a wallet batch of unknown outcome (admin CLI
 * `settle-wallet-batches`). A run that is still open never needs it: the worker reads the chain itself before it closes one (`workflow-runs/lost-batch-answer.ts`).
 *
 *   dry run   (default) lists every such run with its last audited Support check (`wallet-batch-investigation.ts`, read-only). Writes nothing
 *   apply     needs an approval reference and one run. Only a run whose last check proved non-execution is accepted; it is queued, with an audit event, for the
 *             worker, which reads the chain AGAIN with the deployment's own providers and adds the fact beside the closed records only if it proves it itself
 *
 * Neither step decides anything by hand: an operator cannot state an outcome, close a run or change a record, and an outcome the chain does not settle stays
 * unknown. No transaction, signature or resend is possible here.
 */
import type { Database } from '@defi-workflow-engine/cloud-runtime';
import { WALLET_BATCH_OUTCOME_UNKNOWN, WORKFLOW_RUN_ADVANCE_KIND } from '../../workflow-runs/state-machine.ts';
import { recordAudit } from '../store.ts';

export const WALLET_BATCH_SETTLEMENT_AUDIT_KIND = 'SUPPORT_WALLET_BATCH_SETTLEMENT';
const APPROVAL = /^[A-Za-z0-9][A-Za-z0-9._:/-]{2,127}$/, RUN_ID = /^wfr_[a-z2-7]{26}$/;
export type WalletBatchCandidate = { readonly runId: string; readonly state: string; readonly runCode: string | null; readonly unknownSteps: number; readonly updatedAt: string;
  /** The last finished check of the run in Support, or null: run it first (it is read-only and audited). */
  readonly lastCheck: { readonly finding: string; readonly code: string | null; readonly block: string | null; readonly at: string } | null;
  readonly eligible: boolean; /** When this run was last queued by an approved apply; the worker's own proof decides what followed. */ readonly requestedAt: string | null };
export type WalletBatchSettlement = { readonly mode: 'DRY_RUN' | 'APPLY'; readonly candidates: readonly WalletBatchCandidate[]; readonly queued: readonly string[];
  readonly skipped: readonly { readonly runId: string; readonly code: string }[]; readonly note: string };
type Row = { run_id: string; state: string; code: string | null; unknown: number; updated_at: Date; finding: string | null; check_code: string | null; block: string | null; at: Date | null; requested_at: Date | null };

export async function settleWalletBatches(host: { readonly db: Database; readonly tenantId: string }, input: { readonly limit: number; readonly runId?: string; readonly now: Date;
  readonly apply?: { readonly approvalRef: string; readonly actor: string } }): Promise<WalletBatchSettlement> {
  if (!Number.isSafeInteger(input.limit) || input.limit < 1 || input.limit > 500 || input.runId !== undefined && !RUN_ID.test(input.runId)) throw new Error('WALLET_BATCH_SETTLEMENT_REQUEST_INVALID');
  // One run at a time: each has its own evidence, and its own approval.
  if (input.apply && input.runId === undefined) throw new Error('ARGUMENT_REQUIRED: --run');
  if (input.apply && !APPROVAL.test(input.apply.approvalRef)) throw new Error('WALLET_BATCH_SETTLEMENT_APPROVAL_REQUIRED');
  const { rows } = await host.db.query<Row>(`SELECT r.run_id, r.state, r.code, count(s.step_index)::int AS unknown, r.updated_at, a.detail->>'finding' AS finding, a.code AS check_code,
      a.detail->>'block' AS block, a.at,
      (SELECT max(q.at) FROM admin_audit_events q WHERE q.tenant_id = r.tenant_id AND q.kind = $5 AND q.outcome = 'OK' AND q.target = 'wfr:' || r.run_id) AS requested_at
    FROM workflow_runs r JOIN workflow_run_steps s ON s.tenant_id = r.tenant_id AND s.run_id = r.run_id AND s.code = $2
    LEFT JOIN LATERAL (SELECT e.code, e.detail, e.at FROM admin_audit_events e WHERE e.tenant_id = r.tenant_id AND e.kind = 'SUPPORT_WALLET_BATCH_CHECK' AND e.outcome = 'OK'
      AND e.target = 'wfr:' || r.run_id AND e.detail ? 'finding' ORDER BY e.event_id DESC LIMIT 1) a ON true
    WHERE r.tenant_id = $1 AND r.state IN ('HALTED', 'CANCELLED') AND ($3::text IS NULL OR r.run_id = $3)
    GROUP BY r.tenant_id, r.run_id, r.state, r.code, r.updated_at, a.detail, a.code, a.at ORDER BY r.updated_at DESC LIMIT $4`, [host.tenantId, WALLET_BATCH_OUTCOME_UNKNOWN, input.runId ?? null, input.limit, WALLET_BATCH_SETTLEMENT_AUDIT_KIND]);
  const candidates = rows.map((r): WalletBatchCandidate => ({ runId: r.run_id, state: r.state, runCode: r.code, unknownSteps: r.unknown, updatedAt: r.updated_at.toISOString(),
    lastCheck: r.finding && r.at ? { finding: r.finding, code: r.check_code, block: r.block, at: r.at.toISOString() } : null, eligible: r.finding === 'PROVEN_NON_EXECUTION', requestedAt: r.requested_at?.toISOString() ?? null }));
  const queued: string[] = [], skipped: { runId: string; code: string }[] = [];
  if (input.apply) {
    if (!candidates.length) skipped.push({ runId: input.runId!, code: 'WALLET_BATCH_NOT_UNKNOWN' });
    for (const candidate of candidates) {
      if (!candidate.eligible) { skipped.push({ runId: candidate.runId, code: candidate.lastCheck ? 'WALLET_BATCH_CHECK_NOT_CONCLUSIVE' : 'WALLET_BATCH_CHECK_REQUIRED' }); continue; }
      const refused = await host.db.transaction(async (tx): Promise<string | null> => {
        const item = await tx.query<{ id: string }>(`INSERT INTO work_items (tenant_id, kind, dedupe_key, run_id, payload, state, available_at)
          VALUES ($1, $2, $3, NULL, jsonb_build_object('runId', $3::text, 'closedBatches', 'approved'), 'READY', now())
          ON CONFLICT (tenant_id, kind, dedupe_key) WHERE state IN ('READY', 'LEASED') DO NOTHING RETURNING id::text AS id`, [host.tenantId, WORKFLOW_RUN_ADVANCE_KIND, candidate.runId]);
        if (!item.rows[0]) {
          const pending = await tx.query<{ approved: boolean }>(`SELECT payload->>'closedBatches' = 'approved' AS approved FROM work_items
            WHERE tenant_id = $1 AND kind = $2 AND dedupe_key = $3 AND state IN ('READY', 'LEASED') LIMIT 1`, [host.tenantId, WORKFLOW_RUN_ADVANCE_KIND, candidate.runId]);
          return pending.rows[0]?.approved ? 'WALLET_BATCH_SETTLEMENT_ALREADY_QUEUED' : 'WORKFLOW_RUN_OBSERVATION_PENDING';
        }
        await recordAudit(tx, host.tenantId, { actor: input.apply!.actor, kind: WALLET_BATCH_SETTLEMENT_AUDIT_KIND, outcome: 'OK', target: `wfr:${candidate.runId}`,
          detail: { runId: candidate.runId, approvalRef: input.apply!.approvalRef, workItemId: item.rows[0].id, checkCode: candidate.lastCheck!.code, block: candidate.lastCheck!.block, at: input.now.toISOString() } });
        return null;
      });
      if (refused === null) queued.push(candidate.runId); else skipped.push({ runId: candidate.runId, code: refused });
    }
  }
  return { mode: input.apply ? 'APPLY' : 'DRY_RUN', candidates, queued, skipped,
    note: 'A queued run is read again on chain by the worker, which records only what it proves itself. Closed records, balances and transactions are never changed; an unproven outcome stays unknown. '
      + 'This list cannot show what the worker found (this login reads no run event): a run with requestedAt set is settled when its incident is gone from Support, and still unknown while it is there.' };
}
