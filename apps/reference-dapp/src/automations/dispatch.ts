// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-AUTOMATION-001: one bounded scheduler pass over the deployment's automations — in production by the Railway worker's sweep
 * (`sweepAutomations`, every 60 s; its own claim loop drains), and optionally by any scheduler through the embedded web runtime's
 * `/api/automations/dispatch` (Previews, no worker, recovery). Every step is idempotent and
 * safe to run concurrently with another pass, another replica, the Railway worker and the owner's own actions:
 *
 *   1. expire     open occurrences past their expiry, rules past their `expires_at` (SKIP LOCKED batches)
 *   2. discover   one `automation.evaluate` work item per due ACTIVE rule (deduplicated by rule and due time)
 *   3. drain      claim ONLY automation work items (fenced leases) and run their handlers until the budget ends
 *   4. approvals  sync applied proposals and independently reconciled Bitcoin and SOL runs
 *   5. retention  history, ended occurrences, link codes and the automation abuse-limit buckets
 *
 * Nothing here signs, submits, claims or approves: the handlers write proposals and notifications for the owner, nothing else.
 */
import { createWorker, type Logger, type WorkQueue } from '@defi-workflow-engine/cloud-runtime';
import { sweepPrivateSchedules } from './private-schedules.ts';
import { notificationLinkLabel } from './copy.ts';
import { chatKey, occurrenceLink } from './notify.ts';
import { targetsOf } from './subscriptions.ts';
import type { OccurrenceRecord } from './store.ts';
import { handoffTracksSettlement, ruleScope } from './approval.ts';
import { runsAsWorkflow } from './plan.ts';
import { EARLIER_REQUEST_STOPS, WALLET_BATCH_OUTCOME_UNKNOWN } from '../workflow-runs/state-machine.ts';
import { AUTOMATION_WORK_KINDS, automationHandlers, type AutomationRuntime, type AutomationWorkRuntime } from './runtime.ts';

export type DispatchLimits = { readonly enqueue: number; readonly expire: number; readonly approvals: number; readonly budgetMs: number; readonly batch: number };
export const DISPATCH_LIMITS: DispatchLimits = Object.freeze({ enqueue: 100, expire: 200, approvals: 50, budgetMs: 45_000, batch: 4 });
export type DispatchSummary = { readonly expiredOccurrences: number; readonly expiredRules: number; readonly enqueued: number; readonly processed: number;
  readonly synced: number; readonly truncated: boolean };

/** The work queue limited to automation work: a scheduler pass never runs another service's items. */
export const automationQueue = (queue: WorkQueue): WorkQueue => ({ ...queue, claim: limit => queue.claim(limit, AUTOMATION_WORK_KINDS) });

const eventCopy = {
  SIGNATURE: ['Waiting for your wallet signature.', 'Aguardando a assinatura da sua carteira.'],
  OBSERVING: ['Settlement is still being verified. Do not send again.', 'A liquidação está em verificação. Não envie novamente.'],
  REFUNDED: ['The refund was verified.', 'O reembolso foi verificado.'],
  FAILED: ['Execution failed. Review the receipt in FloFi.', 'A execução falhou. Consulte o recibo na FloFi.'],
  RECONCILED: ['Execution reconciled.', 'Execução conciliada.'],
  // Of a workflow run (BUILD-FLOFI-AUTOMATION-COMPLETE-001).
  NEXT_STEP: ['The next step is ready. Open FloFi to review and sign it.', 'A próxima etapa está pronta. Abra a FloFi para revisar e assinar.'],
  HALTED: ['A step stopped. Open FloFi to continue or end it.', 'Uma etapa parou. Abra a FloFi para continuar ou encerrar.'],
  PARTIAL: ['Execution ended before its last step. What was done is in FloFi.', 'A execução terminou antes da última etapa. O que foi feito está na FloFi.'],
} as const;

type Event = keyof typeof eventCopy;
/** Tells the linked chats, once for each `key`. False while a chat that cannot be reached now is still to be told. */
async function told(rt: AutomationWorkRuntime, o: OccurrenceRecord, event: Event, suffix = event.toLowerCase()): Promise<boolean> {
  let waiting = false;
  if (rt.notifier) for (const target of await targetsOf(rt.host.db, rt.host.tenantId, o.owner, rt.now())) {
    if (target.channel !== 'TELEGRAM') continue;
    // The outbox takes lowercase keys only (migration 0009): an event named as it is written here was refused, and with it every message and every completion.
    const key = await chatKey(rt.host.db, rt.host.tenantId, `automation:${o.occurrenceId}:${suffix}`, target.conversationId);
    const sent = await rt.notifier.send(target.conversationId, key, language => ({
      text: eventCopy[event][language === 'PT' ? 1 : 0], choices: [],
      link: { label: notificationLinkLabel(language), url: occurrenceLink(rt.origin, o.occurrenceId) } }));
    // One chat that cannot be reached now holds the completion back, never another chat's message.
    if (sent.report?.retrying || sent.code === 'SUBSCRIBER_ADDRESS_UNREADABLE') waiting = true;
  }
  return !waiting;
}
/**
 * BUILD-FLOFI-AUTOMATION-COMPLETE-001: the occurrence of a repeated operation or workflow follows the one workflow run of its approval. Each step's own flow reconciled it before the run counts it,
 * so a run that COMPLETED is the execution, reconciled. An outcome nobody knows yet stays open, and with it everything it counts against. A run that ended with nothing sent lets the
 * occurrence go; one that ended after a step was done, or after a request that may have been executed, is complete in part, and is never offered again.
 *
 * `sent`: something may have moved that no reconciled step says. A wallet batch without an answer, an earlier Solana request that landed or cannot be ruled out, and a step that failed with a
 * transaction the network did not revert (it executed, and not as it was reviewed).
 */
const MAY_HAVE_EXECUTED: readonly string[] = [WALLET_BATCH_OUTCOME_UNKNOWN, ...EARLIER_REQUEST_STOPS];
async function syncRun(rt: AutomationWorkRuntime, o: OccurrenceRecord) {
  const { db, tenantId } = rt.host;
  const run = (await db.query<{ state: string; code: string | null; current: number; step: string | null; done: number; sent: boolean; over: boolean }>(`SELECT r.state, r.code, r.current_step AS current, r.expires_at <= $8 AS over,
      (SELECT s.state FROM workflow_run_steps s WHERE s.tenant_id = r.tenant_id AND s.run_id = r.run_id AND s.step_index = r.current_step) AS step,
      (SELECT count(*)::int FROM workflow_run_steps s WHERE s.tenant_id = r.tenant_id AND s.run_id = r.run_id AND s.state = 'RECONCILED') AS done,
      (EXISTS (SELECT 1 FROM workflow_run_steps s WHERE s.tenant_id = r.tenant_id AND s.run_id = r.run_id AND (s.state = 'UNCERTAIN' OR s.code = ANY($9::text[])
          OR s.state = 'FAILED' AND s.outcome->>'kind' = 'OWNER_RUN' AND EXISTS (SELECT 1 FROM execution_attempts t WHERE t.tenant_id = s.tenant_id AND t.run_id = s.outcome->>'executionId'
            AND t.transaction_hash IS NOT NULL AND t.state NOT IN ('REVERTED', 'EXPIRED', 'REJECTED', 'CANCELLED'))))
        OR EXISTS (SELECT 1 FROM workflow_run_groups g WHERE g.tenant_id = r.tenant_id AND g.run_id = r.run_id AND g.code = ANY($9::text[]))) AS sent
    FROM mcp_handoffs h JOIN workflow_runs r ON r.tenant_id = h.tenant_id AND r.handoff_id = h.handoff_id
    WHERE h.tenant_id = $1 AND h.handoff_id = $2 AND h.requester_kind = 'AUTOMATION_RULE' AND h.requester_id = $3 AND h.status = 'APPLIED' AND h.requester_context->>'occurrenceId' = $4
      AND h.workflow_hash = $5 AND r.workflow_hash = $5 AND r.requester_kind = 'AUTOMATION_RULE' AND r.owner_namespace = $6 AND r.owner_account = $7`,
  [tenantId, o.handoffId, o.ruleId, o.occurrenceId, o.workflowHash, o.owner.namespace, o.owner.address, rt.now(), [...MAY_HAVE_EXECUTED]])).rows[0];
  if (!run) return false;
  const ended = (outcome: 'EXECUTION_PARTIAL' | 'EXECUTION_FAILED' | 'EXECUTION_CANCELLED' | 'EXECUTION_EXPIRED') =>
    rt.store.completeApproval(o.occurrenceId, o.handoffId!, rt.now(), run.done || run.sent ? 'EXECUTION_PARTIAL' : outcome, run.done || run.sent ? 'COMPLETED' : 'DISMISSED');
  switch (run.state) {
    case 'COMPLETED': return await told(rt, o, 'RECONCILED') && rt.store.completeApproval(o.occurrenceId, o.handoffId!, rt.now(), 'EXECUTION_RECONCILED');
    // Nobody signed it in time: there is no failure to tell, and nothing to look at.
    case 'FAILED': if (run.code === 'WORKFLOW_RUN_EXPIRED' && !run.done && !run.sent) return ended('EXECUTION_EXPIRED');
      return await told(rt, o, run.done || run.sent ? 'PARTIAL' : 'FAILED') && ended('EXECUTION_FAILED');
    // Its owner ended it, or never began: they know.
    case 'CANCELLED': return (!run.done && !run.sent || await told(rt, o, 'PARTIAL')) && ended('EXECUTION_CANCELLED');
    case 'EXPIRED': return ended('EXECUTION_EXPIRED');
    case 'ATTENTION': await told(rt, o, 'OBSERVING', `observing-${run.current}`); return false;
    // Past its time a stopped run cannot be resumed: what it did is what there is.
    case 'HALTED': if (run.over) return ended('EXECUTION_EXPIRED');
      await told(rt, o, 'HALTED', `halted-${run.current}`); return false;
    case 'RUNNING':
      if (run.step === 'UNCERTAIN') await told(rt, o, 'OBSERVING', `observing-${run.current}`);
      else if (run.current > 0 ? ['PENDING', 'READY', 'AWAITING_OWNER'].includes(run.step ?? '') : run.step === 'AWAITING_OWNER') await told(rt, o, run.current > 0 ? 'NEXT_STEP' : 'SIGNATURE', `${run.current > 0 ? 'next' : 'signature'}-${run.current}`);
      return false;
    default: return false;
  }
}

/** The worker reads only a server-bound run. The BTC deposit alone is never settlement.
 * Keep using the channel outbox so racing workers and retries share the same event key. */
async function syncExecution(rt: AutomationWorkRuntime, o: OccurrenceRecord) {
  if (runsAsWorkflow(o.strategy)) return syncRun(rt, o);
  const { db, tenantId } = rt.host;
  const row = (await db.query<{ status: string; observing: boolean; reconciled: boolean; refunded: boolean }>(`
    SELECT r.status, r.needs_observation AS observing,
      (r.has_evidence AND NOT r.needs_observation AND r.error_code IS NULL AND r.status IN ('RECONCILED','COMPLETED')
       AND d.rec->>'verdict'='RECONCILED' AND d.rec #>> '{evidence,bundle,outcome}'='RECONCILED'
       AND length(d.rec #>> '{evidence,bundleHash}')>0 AND length(d.rec #>> '{evidence,bundle,environment}')>0) AS reconciled,
      (NOT r.needs_observation AND r.status='REFUNDED' AND d.rec->>'verdict'='REFUNDED'
       AND CASE WHEN r.flow='bitcoin-transfer' THEN d.rec #>> '{source,final}'='true' AND d.rec #>> '{refund,final}'='true'
         AND d.rec #>> '{refund,orderBound}'='true' AND d.rec #>> '{refund,txid}' IS NOT NULL AND d.rec #>> '{evidence,bundle,outcome}'='REFUNDED'
         ELSE d.rec #>> '{source,final}'='true' AND d.rec #>> '{refund,transactionHash}' IS NOT NULL END) AS refunded
    FROM mcp_handoffs h JOIN execution_runs r ON r.tenant_id=h.tenant_id AND r.run_id=ANY(h.run_ids) AND r.flow=h.plan->>'flow'
    JOIN LATERAL (SELECT split_part(convert_from(bytes,'UTF8'), E'\\n', 1)::jsonb AS rec FROM execution_log_segments
      WHERE tenant_id=r.tenant_id AND namespace=r.namespace AND name=r.log_name ORDER BY seq DESC LIMIT 1) d ON true
    WHERE h.tenant_id=$1 AND h.handoff_id=$2 AND h.requester_kind='AUTOMATION_RULE' AND h.requester_id=$3 AND h.status='APPLIED'
      AND h.requester_context->>'occurrenceId'=$4 AND h.workflow_hash=$5 AND h.claimed_namespace=$6 AND h.claimed_address=$7
      AND d.rec->>'id'=r.run_id AND ((r.flow IN ('jupiter-swap','crosschain-universal') AND r.owner_account=$7)
        OR (r.flow='bitcoin-transfer' AND r.run_id LIKE 'btcx-%' AND d.rec #>> '{review,handoffId}'=h.handoff_id
          AND d.rec->>'account'=h.requester_context->>'bitcoinAccount' AND d.rec #>> '{review,owner}'=h.requester_context->>'bitcoinSource'))`,
  [tenantId, o.handoffId, o.ruleId, o.occurrenceId, o.workflowHash, o.owner.namespace, o.owner.address])).rows[0];
  if (!row) return false;
  const event = row.reconciled ? 'RECONCILED' : row.refunded ? 'REFUNDED'
    : ['PREPARED', 'SIGNING', 'AWAITING_SIGNATURE'].includes(row.status) ? 'SIGNATURE'
    : row.observing || ['DIVERGENT', 'UNKNOWN', 'SUBMISSION_RESULT_UNKNOWN'].includes(row.status) ? 'OBSERVING'
    : ['FAILED', 'NOT_EXECUTED', 'REJECTED', 'CANCELLED'].includes(row.status) ? 'FAILED' : null;
  if (!event) return false;
  if (!await told(rt, o, event)) return false;
  if (event === 'RECONCILED') return rt.store.completeApproval(o.occurrenceId, o.handoffId!, rt.now(), 'EXECUTION_RECONCILED');
  if (event === 'FAILED' || event === 'REFUNDED') {
    await rt.store.decide(o.owner, o.occurrenceId, 'DISMISSED', `EXECUTION_${event}`, rt.now(), o.handoffId);
    return true;
  }
  return false;
}

/**
 * Steps 1, 2, 4 and 5 (no draining): also the Railway worker's sweep (`worker.ts`), whose own loop then processes the work items. `prune`: whether this
 * pass applies retention too; a caller that sweeps every minute does so less often.
 */
export async function sweepAutomations(rt: AutomationWorkRuntime, limits: DispatchLimits = DISPATCH_LIMITS, deadline = Date.now() + limits.budgetMs, prune = true) {
  const now = rt.now();
  const expired = await rt.store.expireLapsed(now, limits.expire);
  const enqueued = await rt.store.enqueueDue(now, limits.enqueue);
  let synced = 0, truncated = false;
  const awaiting = await rt.store.awaitingApproval(limits.approvals, Math.floor(now.getTime() / 60_000));
  // All of them in one read. One that fails syncs nothing now, and the next pass asks again.
  const applied = await rt.handoffs.appliedFor(awaiting.map(o => ({ handoffId: o.handoffId!, requester: ruleScope(o.ruleId) })), rt.now()).catch(() => new Map<string, never>());
  for (const o of awaiting) {
    if (Date.now() >= deadline) { truncated = true; break; }
    const h = applied.get(o.handoffId!);
    if (!h) continue;
    if (handoffTracksSettlement(h)) {
      // Tried again at the next pass, and never in silence: what failed here once was every one of these messages.
      if (await syncExecution(rt, o).catch(() => { rt.log.warn('automation.settlement_sync_failed', { occurrence: o.occurrenceId }); return false; })) synced++;
    } else if (await rt.store.completeApproval(o.occurrenceId, h.handoffId, rt.now())) synced++;
  }
  if (prune) {
    await rt.store.purge(rt.now()).catch(() => undefined);
    await rt.host.db.query(`DELETE FROM mcp_rate_limits WHERE tenant_id = $1 AND (bucket LIKE 'automation:%' OR bucket LIKE 'handoff:automation:%') AND window_start < $2`,
      [rt.host.tenantId, new Date(rt.now().getTime() - 86_400_000)]).catch(() => undefined);
  }
  if (rt.privateSchedules && Date.now() < deadline) {
    try { await sweepPrivateSchedules(rt, now, limits.enqueue); }
    catch { rt.log.info('automation.private_sweep_failed', {}); }
  }
  return { expired, enqueued, synced, truncated };
}

export async function dispatchAutomations(rt: AutomationRuntime, queue: WorkQueue, logger: Logger, workerId: string, limits: DispatchLimits = DISPATCH_LIMITS): Promise<DispatchSummary> {
  const started = Date.now(), deadline = started + limits.budgetMs;
  const before = await sweepAutomations(rt, limits, deadline);
  const worker = createWorker({ queue: automationQueue(queue), handlers: automationHandlers(rt), logger, workerId, concurrency: limits.batch });
  let processed = 0, truncated = before.truncated;
  for (;;) {
    if (Date.now() >= deadline) { truncated = true; break; }
    const n = await worker.drainOnce();
    processed += n;
    if (n === 0) break;
  }
  const summary = { expiredOccurrences: before.expired.occurrences, expiredRules: before.expired.rules, enqueued: before.enqueued, processed, synced: before.synced, truncated };
  rt.log.info('automation.dispatch', { expired: before.expired.occurrences + before.expired.rules, enqueued: before.enqueued, processed, synced: before.synced, truncated,
    duration_ms: Date.now() - started });
  return summary;
}
