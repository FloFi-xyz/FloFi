// SPDX-License-Identifier: AGPL-3.0-only
// The backend imports this module under plain Node: runtime imports carry `.ts` and avoid the engine facade, whose imports
// are extensionless. The step hash is the canonical semanticWorkflowHash, computed as the flows compute it (router-service.ts).
import { hashArtifactBytes } from '@defi-workflow-engine/workflow-contracts';
import type { Composition } from '../engine/strategy-engine';
import type { Workflow } from '../domain/initial-workflow';
import type { Database } from '@defi-workflow-engine/cloud-runtime';
import { normalizePrincipal } from '../server/run-ownership.ts';
import type { RunRecord } from './pg-store.ts';

const EXTERNAL_WORKFLOW = /^(wfr_[a-z2-7]{26})-step-([0-7])$/;
export const isExternalStepWorkflow = (workflowId: string) => EXTERNAL_WORKFLOW.test(workflowId);
// The bearer-authenticated BFF supplies this from server configuration, never from the browser.
export const DEVELOPER_LIVE_HEADER = 'x-flofi-developer-live';
const ISSUES_WALLET_REQUEST = new Set(['begin', 'beginGasless', 'beginSwap', 'beginLiquidity', 'handoff']);
export const issuesWalletRequest = (method: string) => ISSUES_WALLET_REQUEST.has(method);
const stepHash = (workflow: Workflow) => hashArtifactBytes('semantic-workflow', new TextEncoder().encode(JSON.stringify(workflow)));
/** Every code `externalWalletRequestRefusal` returns. Each precedes any wallet request, so signing classifies it as a refusal. */
export const EXTERNAL_STEP_REFUSALS = ['LIVE_MODE_DISABLED', 'WALLET_SESSION_REQUIRED', 'HANDOFF_WORKFLOW_MISMATCH',
  'DEVELOPER_PROJECT_DISABLED', 'WORKFLOW_RUN_EXPIRED', 'WORKFLOW_RUN_NO_STEP', 'AUTOMATION_OCCURRENCE_NOT_OPEN', 'AUTOMATION_PAUSED', 'AUTOMATION_NOT_ACTIVE'] as const;

export function isLiveDeveloperRun(run: Pick<RunRecord, 'requester'>): boolean {
  return run.requester.kind === 'DEVELOPER_PROJECT' && run.requester.ref.endsWith('.production');
}

/**
 * BUILD-FLOFI-AUTOMATION-COMPLETE-001: a run whose steps carry an identity of their own (`executionStep`): a live partner's, and an automation's, because a rule asks its owner for the same
 * operation again and again. Two occurrences of one payment have one strategy hash; the run a wallet made for one of them is then never read as the other's.
 */
export const hasOwnStepIdentity = (run: Pick<RunRecord, 'requester'>): boolean => isLiveDeveloperRun(run) || run.requester.kind === 'AUTOMATION_RULE';

/** The approved strategy retains its canonical hash. The hosted step has an additional server-assigned identity so
 * the same owner executing identical strategies for two projects cannot settle the other project's workflow. */
export function executionStep(run: Pick<RunRecord, 'runId' | 'requester'>, stepIndex: number, composition: Composition): Composition {
  if (!hasOwnStepIdentity(run)) return composition;
  const workflow = { ...composition.workflow, workflowId: `${run.runId}-step-${stepIndex}` };
  return { ...composition, workflow, workflowHash: stepHash(workflow) };
}

function recordWorkflows(record: unknown): readonly Workflow[] {
  const r = record as { readonly workflow?: Workflow; readonly review?: { readonly workflow?: Workflow };
    readonly prepared?: { readonly workflow?: Workflow }; readonly reviews?: readonly { readonly workflow?: Workflow }[] } | null;
  return [r?.workflow, r?.review?.workflow, r?.prepared?.workflow, r?.reviews?.[0]?.workflow]
    .filter((w): w is Workflow => typeof w?.workflowId === 'string');
}

export function externalStepWorkflow(record: unknown, workflowId?: string): Workflow | undefined {
  return recordWorkflows(record).find(w => workflowId === undefined ? isExternalStepWorkflow(w.workflowId) : w.workflowId === workflowId);
}

function destinationRefusal(flow: string, record: unknown, wallets: RunRecord['wallets']): string | null {
  if (flow !== 'crosschain-universal') return null;
  const review = (record as { review?: { recipientKind?: string; recipient?: string; route?: { destinationChain?: string } } } | null)?.review;
  if (review?.recipientKind !== 'CONNECTED_DESTINATION_WALLET') return null;
  const chain = review.route?.destinationChain;
  const wallet = chain?.startsWith('solana:') ? wallets.solana : chain?.startsWith('eip155:') ? wallets.eip155 : null;
  return wallet && normalizePrincipal(review.recipient) !== wallet ? 'HANDOFF_WORKFLOW_MISMATCH' : null;
}

/** Older owner proposals have an ordinary workflow ID. Apply the same wallet, flow, claim time and exact reviewed hash used by observation. */
export async function loadedOwnerStepDeliveryRefusal(db: Database, input: {
  readonly tenantId: string; readonly flow: string; readonly owner: string; readonly createdAt: Date; readonly workflowId: string;
  readonly load: () => Promise<unknown>;
}): Promise<string | null> {
  const [{ createPgWorkflowRunStore }, { boundDeliveryRefusal }] = await Promise.all([import('./pg-store.ts'), import('./received-amounts.ts')]);
  const store = createPgWorkflowRunStore(db, input.tenantId);
  const steps = await store.loadedBoundSteps(input.owner, input.flow, input.createdAt);
  if (!steps.length) return null;
  const record = await input.load();
  const hashes = new Set(recordWorkflows(record).filter(w => w.workflowId === input.workflowId).map(stepHash));
  for (const step of steps) {
    if (!step.workflowHash || !hashes.has(step.workflowHash)) continue;
    if (input.flow === 'crosschain-universal') {
      const run = await store.byId(step.runId);
      const refusal = run ? destinationRefusal(input.flow, record, run.wallets) : null;
      if (refusal) return refusal;
    }
    const refusal = boundDeliveryRefusal(step.bound, await store.steps(step.runId));
    if (refusal) return refusal;
  }
  return null;
}

/** The existing flow owns its wallet request. A live external step also needs a current, applied approval
 * for this exact reviewed workflow and wallet. Issued requests can still report and reconcile. */
export async function externalWalletRequestRefusal(db: Database, input: {
  readonly tenantId: string; readonly workflowId: string; readonly flow: string; readonly executionId: string;
  readonly principal: string | null; readonly live: boolean; readonly record: unknown;
  /** The wallet the request names, for a review bound to one only at its first request. */ readonly claimant?: string | null;
}): Promise<string | null> {
  const match = EXTERNAL_WORKFLOW.exec(input.workflowId);
  if (!match) return null;
  const kind = (await db.query<{ requester_kind: string }>('SELECT requester_kind FROM workflow_runs WHERE tenant_id = $1 AND run_id = $2', [input.tenantId, match[1]])).rows[0]?.requester_kind;
  if (kind === 'AUTOMATION_RULE') return automationStepRefusal(db, input, match[1]!, Number(match[2]));
  if (!input.live) return 'LIVE_MODE_DISABLED';
  const principal = normalizePrincipal(input.principal);
  if (!principal) return 'WALLET_SESSION_REQUIRED';
  const workflow = externalStepWorkflow(input.record, input.workflowId);
  if (!workflow) return 'HANDOFF_WORKFLOW_MISMATCH';
  const { rows: [step] } = await db.query<{ active: boolean; expired: boolean; signable: boolean; wallets: RunRecord['wallets'] }>(`
    SELECT p.status = 'ACTIVE' AS active, r.expires_at <= clock_timestamp() AS expired, r.wallets,
      (r.mode = 'CONFIRM_EACH_STEP' AND r.state IN ('RUNNING', 'ATTENTION') AND r.current_step = s.step_index
        AND (s.state = 'AWAITING_OWNER' OR (s.state = 'UNCERTAIN' AND s.outcome->>'kind' = 'OWNER_RUN'
          AND s.outcome->>'executionId' = $7))) AS signable
    FROM workflow_runs r
    JOIN workflow_run_steps s USING (tenant_id, run_id)
    JOIN mcp_handoffs h USING (tenant_id, handoff_id)
    JOIN developer_approvals a USING (tenant_id, handoff_id)
    JOIN developer_projects p USING (tenant_id, project_id)
    WHERE r.tenant_id = $1 AND r.run_id = $2 AND s.step_index = $3 AND s.flow = $4 AND s.workflow_hash = $5
      AND r.wallets->>(CASE WHEN left($6::text, 2) = '0x' THEN 'eip155' ELSE 'solana' END) = $6
      AND r.requester_kind = 'DEVELOPER_PROJECT' AND r.requester_ref = a.project_id || '.production'
      AND a.environment = 'production' AND a.workflow_hash = r.workflow_hash AND h.workflow_hash = r.workflow_hash
      AND h.requester_kind = r.requester_kind AND h.requester_ref = r.requester_ref AND h.funds_class = 'REAL_FUNDS'
      AND h.claimed_namespace = r.owner_namespace AND h.claimed_address = r.owner_account AND h.status = 'APPLIED'`,
  [input.tenantId, match[1], Number(match[2]), input.flow, stepHash(workflow), principal, input.executionId]);
  if (!step) return 'HANDOFF_WORKFLOW_MISMATCH';
  if (!step.active) return 'DEVELOPER_PROJECT_DISABLED';
  if (step.expired) return 'WORKFLOW_RUN_EXPIRED';
  if (!step.signable) return 'WORKFLOW_RUN_NO_STEP';
  return destinationRefusal(input.flow, input.record, step.wallets);
}

/**
 * The same for a step of an automation's occurrence: its approval was applied by the rule's owner, this is the step their run waits for, and the wallet is the run's own. Its first request is
 * issued only while the occurrence is open and its rule is active; an occurrence whose first step may already be onchain goes on to its end, whatever happens to the rule. No partner
 * switch is involved, and a flow that proves no session (`principal` null) is held to the wallet its own run belongs to, exactly as an ordinary step is.
 */
async function automationStepRefusal(db: Database, input: Parameters<typeof externalWalletRequestRefusal>[1], runId: string, stepIndex: number): Promise<string | null> {
  const principal = normalizePrincipal(input.principal), workflow = externalStepWorkflow(input.record, input.workflowId);
  if (!workflow) return 'HANDOFF_WORKFLOW_MISMATCH';
  const { rows: [step] } = await db.query<{ state: string; started: boolean; expired: boolean; signable: boolean; open: boolean; rule: string | null; owned: boolean; wallets: RunRecord['wallets'] }>(`
    SELECT s.state, r.expires_at <= clock_timestamp() AS expired, r.wallets,
      ($6::text IS NULL OR r.wallets->>(CASE WHEN left($6::text, 2) = '0x' THEN 'eip155' ELSE 'solana' END) = $6)
        AND EXISTS (SELECT 1 FROM execution_runs e WHERE e.tenant_id = r.tenant_id AND e.run_id = $7 AND e.flow = s.flow
          AND coalesce(e.owner_account, $8) IN (r.wallets->>'eip155', r.wallets->>'solana')) AS owned,
      (r.mode IN ('CONFIRM_EACH_STEP', 'USER_FUNDED') AND r.state IN ('RUNNING', 'ATTENTION') AND r.current_step = s.step_index
        AND (s.state = 'AWAITING_OWNER' OR (s.state = 'UNCERTAIN' AND s.outcome->>'kind' = 'OWNER_RUN' AND s.outcome->>'executionId' = $7))) AS signable,
      EXISTS (SELECT 1 FROM workflow_run_steps p WHERE p.tenant_id = r.tenant_id AND p.run_id = r.run_id AND p.state IN ('RECONCILED', 'UNCERTAIN')) AS started,
      (o.state = 'APPROVAL_CREATED' AND o.expires_at > clock_timestamp()) AS open, a.state AS rule
    FROM workflow_runs r
    JOIN workflow_run_steps s USING (tenant_id, run_id)
    JOIN mcp_handoffs h USING (tenant_id, handoff_id)
    JOIN automation_occurrences o ON o.tenant_id = r.tenant_id AND o.handoff_id = h.handoff_id AND o.occurrence_id = h.requester_context->>'occurrenceId'
    LEFT JOIN automation_rules a ON a.tenant_id = o.tenant_id AND a.rule_id = o.rule_id
    WHERE r.tenant_id = $1 AND r.run_id = $2 AND s.step_index = $3 AND s.flow = $4 AND s.workflow_hash = $5
      AND r.requester_kind = 'AUTOMATION_RULE' AND r.requester_ref = o.rule_id AND o.workflow_hash = r.workflow_hash AND h.workflow_hash = r.workflow_hash
      AND h.requester_kind = r.requester_kind AND h.requester_ref = r.requester_ref
      AND h.claimed_namespace = r.owner_namespace AND h.claimed_address = r.owner_account AND h.status = 'APPLIED'`,
  [input.tenantId, runId, stepIndex, input.flow, stepHash(workflow), principal, input.executionId, principal ?? normalizePrincipal(input.claimant ?? null)]);
  if (!step || !step.owned) return 'HANDOFF_WORKFLOW_MISMATCH';
  if (step.expired && step.state === 'AWAITING_OWNER') return 'WORKFLOW_RUN_EXPIRED';
  if (!step.signable) return 'WORKFLOW_RUN_NO_STEP';
  if (!step.started) {
    if (!step.open) return 'AUTOMATION_OCCURRENCE_NOT_OPEN';
    if (step.rule !== 'ACTIVE') return step.rule === 'PAUSED' ? 'AUTOMATION_PAUSED' : 'AUTOMATION_NOT_ACTIVE';
  }
  return destinationRefusal(input.flow, input.record, step.wallets);
}
