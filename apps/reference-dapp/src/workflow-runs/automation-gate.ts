// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-AUTOMATION-COMPLETE-001: what ties the workflow run of an automation's occurrence to that occurrence, for the requests that go through no flow of their own (execution groups).
 * A step that has a flow is held by `external-step.ts`, with the same rule.
 *
 *   taken up once    starting groups consumes the approval, in the transaction that starts them. From then on the occurrence cannot be opened again, and it ends as its run does.
 *   first request    a wallet is asked for the first time only while the occurrence is open and its rule is active. One that may already have moved something goes on to its end.
 */
import type { Queryable } from '@defi-workflow-engine/cloud-runtime';
import type { RunRecord } from './pg-store.ts';

type Facts = { readonly status: string; readonly claim_open: boolean; readonly open: boolean; readonly rule: string | null; readonly started: boolean };
const refuse = (code: string): never => { throw new Error(code); };
/** The approval, the occurrence and the rule behind a run, as one read. Null: this run is not the one of the approval its occurrence has now. */
async function factsOf(db: Queryable, tenantId: string, run: RunRecord, now: Date, lock: boolean): Promise<Facts | null> {
  const { rows: [facts] } = await db.query<Facts>(`SELECT h.status, coalesce(h.claim_expires_at > $6, false) AS claim_open, (o.state = 'APPROVAL_CREATED' AND o.expires_at > $6) AS open, a.state AS rule,
      (EXISTS (SELECT 1 FROM workflow_run_steps s WHERE s.tenant_id = h.tenant_id AND s.run_id = $2 AND s.state IN ('RECONCILED', 'UNCERTAIN'))
        OR EXISTS (SELECT 1 FROM workflow_run_groups g WHERE g.tenant_id = h.tenant_id AND g.run_id = $2 AND (g.state IN ('SUBMITTED', 'UNCERTAIN', 'RECONCILED')
          OR g.state = 'AUTHORIZED' AND g.strategy = 'EVM_WALLET_BATCH'))) AS started
    FROM mcp_handoffs h
    JOIN automation_occurrences o ON o.tenant_id = h.tenant_id AND o.handoff_id = h.handoff_id AND o.occurrence_id = h.requester_context->>'occurrenceId' AND o.workflow_hash = h.workflow_hash
    LEFT JOIN automation_rules a ON a.tenant_id = o.tenant_id AND a.rule_id = o.rule_id
    WHERE h.tenant_id = $1 AND h.handoff_id = $3 AND h.requester_kind = 'AUTOMATION_RULE' AND h.claimed_namespace = $4 AND h.claimed_address = $5${lock ? ' FOR UPDATE OF h' : ''}`,
  [tenantId, run.runId, run.handoffId, run.owner.namespace, run.owner.address, now]);
  return facts ?? null;
}
const closed = ({ open, rule }: Facts): string | null => !open ? 'AUTOMATION_OCCURRENCE_NOT_OPEN' : rule === 'ACTIVE' ? null : rule === 'PAUSED' ? 'AUTOMATION_PAUSED' : 'AUTOMATION_NOT_ACTIVE';

/** Consumes the approval of an automation's run, inside the transaction that starts its groups. A withdrawn or lapsed approval, a closed occurrence or a rule that is not active starts nothing. */
export async function takeUpAutomation(tx: Queryable, tenantId: string, run: RunRecord, now: Date): Promise<void> {
  if (run.requester.kind !== 'AUTOMATION_RULE') return;
  const facts = await factsOf(tx, tenantId, run, now, true) ?? refuse('HANDOFF_NOT_FOUND'), refusal = closed(facts);
  if (facts.status !== 'APPLIED' && (facts.status !== 'CLAIMED' || !facts.claim_open)) refuse(facts.status === 'CLAIMED' || facts.status === 'EXPIRED' ? 'AUTOMATION_APPROVAL_LAPSED' : 'AUTOMATION_APPROVAL_WITHDRAWN');
  if (refusal) refuse(refusal);
  if (facts.status === 'CLAIMED') await tx.query(`UPDATE mcp_handoffs SET status = 'APPLIED', applied_at = $3, signing_digest = NULL, signing_expires_at = NULL
    WHERE tenant_id = $1 AND handoff_id = $2 AND status = 'CLAIMED'`, [tenantId, run.handoffId, now]);
}
/** Why no group of this run may be put in front of a wallet now, or null. Asked before each request, never about the answer to one already made. */
export async function automationRequestRefusal(db: Queryable, tenantId: string, run: RunRecord, now: Date): Promise<string | null> {
  if (run.requester.kind !== 'AUTOMATION_RULE') return null;
  const facts = await factsOf(db, tenantId, run, now, false);
  return !facts || facts.status !== 'APPLIED' ? 'AUTOMATION_OCCURRENCE_NOT_OPEN' : facts.started ? null : closed(facts);
}
/** How long after an occurrence closed a step its owner never sent waits, so that a request made in its last moment is read before the run ends. */
const SETTLE_MS = 3_600_000;
/** Whether the first step of this run can never be asked of a wallet again: its occurrence is over and nothing was sent for it. */
export async function automationFirstStepClosed(db: Queryable, tenantId: string, run: RunRecord, now: Date): Promise<boolean> {
  if (run.requester.kind !== 'AUTOMATION_RULE') return false;
  const facts = await factsOf(db, tenantId, run, new Date(now.getTime() - SETTLE_MS), false);
  return facts !== null && !facts.started && !facts.open;
}
