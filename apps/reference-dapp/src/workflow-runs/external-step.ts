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
/** The calls after which a transaction can reach the chain: the wallet is asked to send it (`handoff`), or FloFi sends what the wallet signed. An automation's step is held at these too. */
const SENDS = new Set(['handoff', 'submit', 'submitGasless']);
export const sendsWalletRequest = (method: string) => SENDS.has(method);
const stepHash = (workflow: Workflow) => hashArtifactBytes('semantic-workflow', new TextEncoder().encode(JSON.stringify(workflow)));
/** Whether this step is of an automation's run. */
export const isAutomationStep = async (db: Pick<Database, 'query'>, tenantId: string, workflowId: string): Promise<boolean> => { const run = EXTERNAL_WORKFLOW.exec(workflowId)?.[1];
  return run !== undefined && (await db.query("SELECT 1 FROM workflow_runs WHERE tenant_id = $1 AND run_id = $2 AND requester_kind = 'AUTOMATION_RULE'", [tenantId, run])).rows.length > 0; };
/** Every code `externalWalletRequestRefusal` returns. Each precedes any wallet request, so signing classifies it as a refusal. */
export const EXTERNAL_STEP_REFUSALS = ['LIVE_MODE_DISABLED', 'WALLET_SESSION_REQUIRED', 'HANDOFF_WORKFLOW_MISMATCH',
  'DEVELOPER_PROJECT_DISABLED', 'WORKFLOW_RUN_EXPIRED', 'WORKFLOW_RUN_NO_STEP', 'AUTOMATION_OCCURRENCE_NOT_OPEN', 'AUTOMATION_PAUSED', 'AUTOMATION_NOT_ACTIVE', 'AUTOMATION_OPEN_ELSEWHERE'] as const;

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
  readonly load: () => Promise<unknown>; readonly now?: Date;
}): Promise<string | null> {
  const [{ createPgWorkflowRunStore }, { boundDeliveryRefusal, deliverySettlingRefusal, EARLIER_STEP_FAILED }] = await Promise.all([import('./pg-store.ts'), import('./received-amounts.ts')]);
  const store = createPgWorkflowRunStore(db, input.tenantId);
  const steps = await store.loadedBoundSteps(input.owner, input.flow, input.createdAt);
  if (!steps.length) return null;
  const record = await input.load();
  const hashes = new Set(recordWorkflows(record).filter(w => w.workflowId === input.workflowId).map(stepHash));
  // The same step of a workflow that goes on speaks for the request, not the one a stopped workflow left behind.
  const same = steps.filter(step => step.workflowHash && hashes.has(step.workflowHash)), open = same.filter(step => step.state !== 'BLOCKED' && step.code !== EARLIER_STEP_FAILED);
  for (const step of open.length ? open : same) {
    if (input.flow === 'crosschain-universal') {
      const run = await store.byId(step.runId);
      const refusal = run ? destinationRefusal(input.flow, record, run.wallets) : null;
      if (refusal) return refusal;
    }
    // BUILD-FLOFI-WORKFLOW-FAST-CONTINUATION-001: read at every wallet request, so a delivery the network took back holds the step here.
    const all = await store.steps(step.runId), refusal = deliverySettlingRefusal(all, step, input.now ?? new Date()) ?? boundDeliveryRefusal(step.bound, all);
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
  /** Whether a transaction can reach the chain after this call (`sendsWalletRequest`); else it only prepares the request. */ readonly sends?: boolean;
  /** Whether the wallet refused what another run of the same step asked it (`refusedByWallet`). Absent: that is not known, and a request that may be out holds the step. */
  readonly refused?: (executionId: string) => Promise<boolean>;
}): Promise<string | null> {
  const match = EXTERNAL_WORKFLOW.exec(input.workflowId);
  if (!match) return null;
  const kind = (await db.query<{ requester_kind: string }>('SELECT requester_kind FROM workflow_runs WHERE tenant_id = $1 AND run_id = $2', [input.tenantId, match[1]])).rows[0]?.requester_kind;
  if (kind === 'AUTOMATION_RULE') return await automationStepRefusal(db, input, match[1]!, Number(match[2])) ?? claimStepRequest(db, input, match[1]!, Number(match[2]));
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

/** What a wallet answered, when it said that it sent nothing: its own refusal code, recorded by the flow. A page that only says it never asked the wallet is another page's word about a prompt that may be open. */
export function refusedByWallet(record: unknown): boolean {
  const { notSubmitted, walletDiagnostic } = (record ?? {}) as { readonly notSubmitted?: unknown; readonly walletDiagnostic?: { readonly rejectionCode?: unknown } | null };
  return notSubmitted === true && typeof walletDiagnostic?.rejectionCode === 'number';
}
/** An approval of a token moves nothing: whatever became of it, the payment after it is another request. */
export const isApprovalAttempt = (step: unknown): boolean => typeof step === 'string' && /APPROV/i.test(step);
/** How long a request that was let through to a wallet is waited for before its run says so: the flow writes that in the same call. */
const HANDOFF_SETTLE_SECONDS = 120;
/**
 * One wallet request at a time for a step of an automation. Its approval can be open in two browsers, each with a run of its own, and nothing in a flow knows of the other: two identical payments are two
 * runs there. The step's request belongs to the run that asked last (`STEP_REQUEST_CLAIMED`), and only that one is let through to the chain (`STEP_REQUEST_ISSUED`), under the lock of the workflow run.
 * It passes to another run only while nothing of the other ones can land: prepared and never let through, cancelled, or refused by the wallet itself.
 */
async function claimStepRequest(db: Database, input: Parameters<typeof externalWalletRequestRefusal>[1], runId: string, stepIndex: number): Promise<string | null> {
  const others = (tx: Pick<Database, 'query'>) => tx.query<{ run_id: string; attempts: readonly { readonly step: string; readonly state: string }[]; observed: boolean }>(`
    SELECT e.run_id, e.needs_observation AS observed, coalesce(jsonb_agg(jsonb_build_object('step', a.step, 'state', a.state)) FILTER (WHERE a.attempt_id IS NOT NULL), '[]'::jsonb) AS attempts
    FROM execution_runs e LEFT JOIN execution_attempts a ON a.tenant_id = e.tenant_id AND a.run_id = e.run_id
    WHERE e.tenant_id = $1 AND e.workflow_id = $2 AND e.run_id <> $3 GROUP BY e.run_id, e.needs_observation`, [input.tenantId, input.workflowId, input.executionId]).then(result => result.rows);
  // A refusal is final, so it is read before the lock: nothing else is loaded while it is held.
  const refused = new Set<string>();
  for (const other of await others(db)) if (other.attempts.some(a => a.state === 'NOT_FOUND') && await input.refused?.(other.run_id).catch(() => false)) refused.add(other.run_id);
  return db.transaction(async tx => {
    await tx.query('SELECT 1 FROM workflow_runs WHERE tenant_id = $1 AND run_id = $2 FOR UPDATE', [input.tenantId, runId]);
    const { rows: [last] } = await tx.query<{ kind: string; execution_id: string; recent: boolean }>(`SELECT kind, detail->>'executionId' AS execution_id, at > clock_timestamp() - make_interval(secs => $4) AS recent
      FROM workflow_run_events WHERE tenant_id = $1 AND run_id = $2 AND step_index = $3 AND kind IN ('STEP_REQUEST_CLAIMED', 'STEP_REQUEST_ISSUED') ORDER BY event_id DESC LIMIT 1`, [input.tenantId, runId, stepIndex, HANDOFF_SETTLE_SECONDS]);
    const mine = last?.execution_id === input.executionId;
    for (const other of await others(tx)) {
      const states = other.attempts.filter(a => !isApprovalAttempt(a.step)).map(a => a.state);
      if (other.observed && !other.attempts.length || states.some(state => !['PREPARED', 'CANCELLED'].includes(state) && !(state === 'NOT_FOUND' && refused.has(other.run_id)))) return 'AUTOMATION_OPEN_ELSEWHERE';
    }
    // Let through a moment ago and not written yet by its flow: it may be in front of a wallet.
    if (last && !mine && last.kind === 'STEP_REQUEST_ISSUED' && last.recent && !refused.has(last.execution_id)) return 'AUTOMATION_OPEN_ELSEWHERE';
    if (input.sends && last && !mine) return 'AUTOMATION_OPEN_ELSEWHERE';
    const kind = input.sends ? 'STEP_REQUEST_ISSUED' : 'STEP_REQUEST_CLAIMED';
    if (!mine || last.kind !== kind) await tx.query(`INSERT INTO workflow_run_events (tenant_id, run_id, step_index, kind, detail) VALUES ($1, $2, $3, $4, jsonb_build_object('executionId', $5::text))`,
      [input.tenantId, runId, stepIndex, kind, input.executionId]);
    return null;
  });
}
