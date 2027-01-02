// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-AUTOMATION-001: `AutomationStore` on PostgreSQL (migration 0010). See `store.ts` for the contract. Concurrency comes from the
 * database, never process memory: the rule row lock serializes evaluators and owner changes of one rule (rule first, then its
 * occurrences — one lock order everywhere), the unique `(rule, trigger_key)` key makes an occurrence exactly-once, compare-and-set on
 * `version` protects owner edits, `SKIP LOCKED` keeps sweeps from blocking each other, and the triggers of 0010 refuse any backwards
 * state move. Every query names the tenant; every owner query names the owner too.
 */
import type { Database, Queryable, Row } from '@defi-workflow-engine/cloud-runtime';
import type { StrategyInput } from '../engine/strategy-spec';
import type { Binding, WorkflowSource } from './binding.ts';
import type { Definition } from './definition.ts';
import { formatScaled, parseScaled, AMOUNT_SCALE } from './decimal.ts';
import type { TriggerState } from './trigger.ts';
import { parseGuardian } from './guardian.ts';
import { accountLinksAvailable, HELD_WALLETS } from './subscriptions.ts';
import { WALLET_BATCH_PARTIALLY_EXECUTED } from '../workflow-runs/state-machine.ts';
import { OPEN_OCCURRENCE, RULES_LISTED, type AutomationStore, type EvaluationReads, type EvaluationRecord, type OccurrenceRecord, type Owner, type RuleRecord } from './store.ts';

const date = (value: unknown) => value instanceof Date ? value : new Date(String(value));
const maybeDate = (value: unknown) => value === null || value === undefined ? null : date(value);
const refuse = (code: string): never => { throw new Error(code); };
/** A numeric(48,18) as the shortest exact decimal string. */
const decimalOf = (value: unknown) => {
  const text = String(value), trimmed = text.includes('.') ? text.replace(/0+$/, '').replace(/\.$/, '') : text;
  const units = parseScaled(trimmed, AMOUNT_SCALE);
  return units === null ? null : formatScaled(units, AMOUNT_SCALE);
};

function ruleOf(row: Row): RuleRecord {
  // Keep the creation metadata in the immutable JSON, separate from the normalized definition used for evaluation and replacement.
  const { proposal, ...definition } = row.definition as Definition & Pick<RuleRecord, 'proposal'>;
  const binding: Binding | null = row.action_strategy ? { strategy: row.action_strategy as StrategyInput, workflowHash: String(row.action_workflow_hash),
    engineVersion: String(row.engine_version), source: row.source_workflow_id ? { workflowId: String(row.source_workflow_id), workflowHash: String(row.source_workflow_hash),
      version: Number(row.source_workflow_version) } : null } : null;
  return { ...typeof row.telegram_enabled === 'boolean' ? { telegramEnabled: row.telegram_enabled } : {},
    ruleId: String(row.rule_id), owner: { namespace: row.owner_namespace as Owner['namespace'], address: String(row.owner_account) }, name: String(row.display_name),
    kind: row.kind as RuleRecord['kind'], state: row.state as RuleRecord['state'], executionMode: row.execution_mode === 'DELEGATED_WITH_LIMITS' ? 'DELEGATED_WITH_LIMITS' : 'CONFIRM_EACH_TIME',
    authorizationId: row.authorization_id ? String(row.authorization_id) : null, definition, ...proposal ? { proposal } : {}, binding,
    timezone: String(row.timezone), nextEvaluationAt: maybeDate(row.next_evaluation_at), scheduleCursor: maybeDate(row.schedule_cursor),
    lastEvaluationAt: maybeDate(row.last_evaluation_at), lastOutcome: row.last_outcome === null ? null : String(row.last_outcome),
    lastObservation: (row.last_observation ?? null) as RuleRecord['lastObservation'], triggerState: row.trigger_state as TriggerState,
    attention: (row.attention ?? null) as RuleRecord['attention'], expiresAt: maybeDate(row.expires_at), version: Number(row.version), createdAt: date(row.created_at),
    updatedAt: date(row.updated_at) };
}
function occurrenceOf(row: Row): OccurrenceRecord {
  return { occurrenceId: String(row.occurrence_id), ruleId: String(row.rule_id), owner: { namespace: row.owner_namespace as Owner['namespace'], address: String(row.owner_account) },
    triggerKey: String(row.trigger_key), kind: row.kind as OccurrenceRecord['kind'], state: row.state as OccurrenceRecord['state'],
    strategy: (row.strategy ?? null) as StrategyInput | null, workflowHash: row.workflow_hash === null ? null : String(row.workflow_hash),
    spend: row.spend_asset === null ? null : { asset: String(row.spend_asset), amount: decimalOf(row.spend_amount)! },
    observation: (row.observation ?? null) as OccurrenceRecord['observation'], dueAt: date(row.due_at), expiresAt: date(row.expires_at),
    handoffId: row.handoff_id === null ? null : String(row.handoff_id), outcome: row.outcome === null ? null : String(row.outcome), decidedAt: maybeDate(row.decided_at),
    createdAt: date(row.created_at), updatedAt: date(row.updated_at), ...row.running === true ? { running: true as const } : {} };
}
const evaluationOf = (row: Row): EvaluationRecord => ({ evaluationId: String(row.evaluation_id), ruleId: String(row.rule_id), at: date(row.at), outcome: String(row.outcome),
  triggerKey: row.trigger_key === null ? null : String(row.trigger_key), occurrenceId: row.occurrence_id === null ? null : String(row.occurrence_id),
  observation: (row.observation ?? null) as EvaluationRecord['observation'], detail: (row.detail ?? null) as EvaluationRecord['detail'] });
/** An open occurrence past its expiry reads as EXPIRED (the scheduler writes it; reads never wait for it). */
const lapsed = (o: OccurrenceRecord, now: Date): OccurrenceRecord => OPEN_OCCURRENCE.includes(o.state) && !o.running && o.expiresAt <= now
  ? { ...o, state: 'EXPIRED', outcome: 'OCCURRENCE_EXPIRED', decidedAt: o.expiresAt } : o;
/** How long a Guardian that could not be read waits before a process tries again, at most: the shortest time a Guardian can have between two checks. */
const UNSUPPORTED_RETRY_MINUTES = 5;
const OPEN = `state IN ('PENDING_OWNER', 'APPROVAL_CREATED')`;
/**
 * BUILD-FLOFI-AUTOMATION-COMPLETE-001: whether the workflow run of an occurrence's applied approval has begun. Such an occurrence ends as its run did (`dispatch.ts`), never by the hour its proposal would
 * have lapsed: a transaction of it may already be onchain. (Its first wallet request still needs the proposal to be open: `workflow-runs/external-step.ts`.)
 */
const RUNNING = `EXISTS (SELECT 1 FROM workflow_runs w JOIN mcp_handoffs a ON a.tenant_id = w.tenant_id AND a.handoff_id = w.handoff_id WHERE w.tenant_id = automation_occurrences.tenant_id
  AND w.handoff_id = automation_occurrences.handoff_id AND w.requester_kind = 'AUTOMATION_RULE' AND w.mode IS NOT NULL AND a.status = 'APPLIED')`;
/** Occurrences a limit counts: open, taken up, or opened by the owner before they expired (their approval may still have been used). */
/** What an occurrence spends. KAN-114: a worker of the release before recurring deposits writes one without its amount, and the row keeps it that way, so a limit reads it from the deposit itself. */
const SPENT = (column: 'spend_amount' | 'spend_asset', field: string) => `coalesce(${column}, CASE WHEN strategy->>'action' = 'supply' THEN (strategy->>'${field}')${column === 'spend_amount' ? '::numeric' : ''} END)`;
const SPENT_AMOUNT = SPENT('spend_amount', 'amount'), SPENT_ASSET = SPENT('spend_asset', 'asset');
const COUNTED = `(state IN ('PENDING_OWNER', 'APPROVAL_CREATED', 'COMPLETED', 'DELEGATED') OR (state = 'EXPIRED' AND handoff_id IS NOT NULL))`;
const NOTIFY_KIND = 'automation.notify', EVALUATE_KIND = 'automation.evaluate';
/** BUILD-AUTOMATION-002: the delegated executor's work kind (`delegation/executor.ts`); queued with a delegated occurrence, atomically. */
export const DELEGATION_EXECUTE_KIND = 'delegation.execute';
const json = (value: unknown) => value === null || value === undefined ? null : JSON.stringify(value);

/** At most how many rules a rule's lineage holds, itself included (a bound, not a product limit: `replace` only ever makes a linear chain). */
const MAX_LINEAGE_RULES = 64;

/**
 * A chat notification item, only for an owner with a live linked chat: the in-app proposal needs none, and an item nobody can deliver is never left in the queue.
 * BUILD-FLOFI-TOKEN-SELECTOR-WORKSPACE-001 (P06): with 0044, the chat linked by the FloFi account that verifiably holds the owner's wallet now counts too
 * (`subscriptions.ts`), saved or signed in with (P06, `HELD_WALLETS`). `event`: what happened to an occurrence that was notified before, under a key of its own.
 */
export async function enqueueNotice(tx: Queryable, tenantId: string, rule: Pick<RuleRecord, 'owner' | 'telegramEnabled'>, occurrenceId: string, now: Date, event?: string, code?: string | null): Promise<void> {
  if (rule.telegramEnabled === false) return;
  const accounts = await accountLinksAvailable(tx);
  await tx.query(`INSERT INTO work_items (tenant_id, kind, dedupe_key, run_id, payload, state, available_at)
    SELECT $1, $2, $3, NULL, $4::jsonb, 'READY', now() WHERE EXISTS (SELECT 1 FROM automation_notification_targets t
      JOIN channel_conversations c ON c.tenant_id = t.tenant_id AND c.conversation_id = t.conversation_id
      WHERE t.tenant_id = $1 AND t.owner_namespace = $5 AND t.owner_account = $6 AND t.expires_at > $7 AND c.status = 'ACTIVE')${accounts ? `
      OR EXISTS (WITH ${HELD_WALLETS} SELECT 1 FROM held_wallets w
        JOIN automation_account_notification_targets a ON a.tenant_id = $1 AND a.account_id = w.account_id
        JOIN channel_conversations c ON c.tenant_id = a.tenant_id AND c.conversation_id = a.conversation_id
        WHERE w.ecosystem = (CASE $5 WHEN 'eip155' THEN 'EVM' ELSE 'SOLANA' END) AND w.address = $6 AND a.expires_at > $7
          AND c.status = 'ACTIVE')` : ''}
    ON CONFLICT (tenant_id, kind, dedupe_key) WHERE state IN ('READY', 'LEASED') DO NOTHING`,
  [tenantId, NOTIFY_KIND, event ? `${occurrenceId}:${event.toLowerCase()}` : occurrenceId, JSON.stringify({ occurrenceId, ...event ? { event } : {}, ...code ? { code } : {} }), rule.owner.namespace, rule.owner.address, now]);
}
export function createPgAutomationStore(db: Database, tenantId: string): AutomationStore {
  /**
   * The rule and every rule it replaced, transitively (`replace` = a schedule change): the replacement link recorded by `archiveReplaced` in
   * the new rule's history (`AUTOMATION_REPLACEMENT`, detail `{ replaces }`). Followed only to the same owner's rules in this tenant.
   * BUILD-FLOFI-AUTOMATION-COMPLETE-001: a rule its owner started again from an ended one is linked the same way (`AUTOMATION_REUSE`, detail `{ reuses }`,
   * `linkReused`), so ending a rule and starting it again never resets what it already did in a period.
   * The recursion is a UNION over `rule_id` alone, so a rule already reached is never expanded again: duplicated or cyclic link rows (which
   * `replace` never writes) cannot multiply rows or loop, and each rule appears once. The rows are read lazily and at most MAX_LINEAGE_RULES
   * of them (the rule itself first, then the nearest replaced rules), a hard cap on the work. History retention (90 days, `purge`) cannot
   * cut a link that matters: a link is purged only when the rule it names was archived more than 90 days ago, so all its occurrences are
   * older than any period (≤ a month) or cooldown (≤ 31 days). For the results of a strategy (`continuations`) it does cut: past it the rule it took the place of is a strategy of its own, that ended.
   */
  const lineage = async (tx: Queryable, rule: Pick<RuleRecord, 'ruleId' | 'owner'>): Promise<string[]> => (await tx.query<{ ids: string[] }>(`WITH RECURSIVE lineage (rule_id) AS (
        SELECT $2::text
        UNION
        SELECT replaced.rule_id FROM lineage
          JOIN automation_evaluations e ON e.tenant_id = $1 AND e.rule_id = lineage.rule_id AND e.outcome IN ('AUTOMATION_REPLACEMENT', 'AUTOMATION_REUSE')
          JOIN automation_rules replaced ON replaced.tenant_id = $1 AND replaced.rule_id = coalesce(e.detail->>'replaces', e.detail->>'reuses')
            AND replaced.owner_namespace = $3 AND replaced.owner_account = $4)
      SELECT array_agg(rule_id) AS ids FROM (SELECT rule_id FROM lineage LIMIT $5) capped`,
  [tenantId, rule.ruleId, rule.owner.namespace, rule.owner.address, MAX_LINEAGE_RULES])).rows[0]!.ids;
  const reads = (tx: Queryable, rule: RuleRecord): EvaluationReads => ({
    // A schedule change keeps the same limits: usage counts the occurrences of the rule's whole lineage, not only its own.
    async usage(starts, except, asset) {
      const rules = await lineage(tx, rule);
      const counted = (await tx.query<{ n: number; total: string; assets: string[] | null }>(`SELECT
          count(*) FILTER (WHERE $3::timestamptz IS NOT NULL AND due_at >= $3)::int AS n,
          coalesce(sum(${SPENT_AMOUNT}) FILTER (WHERE $4::timestamptz IS NOT NULL AND due_at >= $4 AND ($6::text IS NULL OR ${SPENT_ASSET} = $6)), 0)::text AS total,
          array_agg(DISTINCT ${SPENT_ASSET}) FILTER (WHERE $4::timestamptz IS NOT NULL AND due_at >= $4 AND ${SPENT_ASSET} IS NOT NULL AND ($6::text IS NULL OR ${SPENT_ASSET} = $6)) AS assets
        FROM automation_occurrences WHERE tenant_id = $1 AND rule_id = ANY($2::text[]) AND ${COUNTED} AND occurrence_id <> $5`,
      [tenantId, rules, starts.count, starts.amount, except ?? '', asset ?? null])).rows[0]!;
      const last = (await tx.query<{ at: Date | null }>(`SELECT max(due_at) AS at FROM automation_occurrences WHERE tenant_id = $1 AND rule_id = ANY($2::text[])
        AND occurrence_id <> $3`, [tenantId, rules, except ?? ''])).rows[0]!.at;
      const assets = counted.assets ?? [];
      return { countPeriod: starts.count ? counted.n : null, lastOccurrenceAt: last ? date(last).getTime() : null,
        amountPeriod: starts.amount ? { sum: decimalOf(counted.total) ?? '0', asset: assets.length === 1 ? assets[0]! : assets.length ? 'MIXED' : null } : null };
    },
    async source(owner: Owner, source: WorkflowSource) {
      const row = (await tx.query<{ workflow_hash: string; version: string }>(`SELECT workflow_hash, version::text FROM saved_workflows
        WHERE tenant_id = $1 AND owner_namespace = $2 AND owner_account = $3 AND workflow_id = $4`, [tenantId, owner.namespace, owner.address, source.workflowId])).rows[0];
      return row ? { workflowHash: row.workflow_hash, version: Number(row.version) } : null;
    },
  });
  const ownerRule = async (tx: Queryable, owner: Owner, ruleId: string, lock: boolean) => {
    const row = (await tx.query(`SELECT * FROM automation_rules WHERE tenant_id = $1 AND owner_namespace = $2 AND owner_account = $3 AND rule_id = $4${lock ? ' FOR UPDATE' : ''}`,
      [tenantId, owner.namespace, owner.address, ruleId])).rows[0];
    return row ? ruleOf(row) : null;
  };
  const ownerOccurrence = async (tx: Queryable, owner: Owner, occurrenceId: string, lock: boolean) => {
    const row = (await tx.query(`SELECT *, ${RUNNING} AS running FROM automation_occurrences WHERE tenant_id = $1 AND owner_namespace = $2 AND owner_account = $3 AND occurrence_id = $4${lock ? ' FOR UPDATE' : ''}`,
      [tenantId, owner.namespace, owner.address, occurrenceId])).rows[0];
    return row ? occurrenceOf(row) : null;
  };
  /** Lazy rule expiry under the rule lock: a rule past its `expires_at` becomes EXPIRED before anything else happens to it. */
  const expireRuleIfLapsed = async (tx: Queryable, rule: RuleRecord, now: Date) => {
    if ((rule.state !== 'ACTIVE' && rule.state !== 'PAUSED') || !rule.expiresAt || rule.expiresAt > now) return rule;
    const row = (await tx.query(`UPDATE automation_rules SET state = 'EXPIRED', last_outcome = 'AUTOMATION_EXPIRED' WHERE tenant_id = $1 AND rule_id = $2 RETURNING *`,
      [tenantId, rule.ruleId])).rows[0]!;
    await tx.query(`INSERT INTO automation_evaluations (tenant_id, rule_id, at, outcome) VALUES ($1, $2, $3, 'AUTOMATION_EXPIRED')`, [tenantId, rule.ruleId, now]);
    return ruleOf(row);
  };
  // One whose run has begun is not ended with its rule: a transaction of it may be onchain, and only its run knows. Nothing new is asked of a wallet for it (`workflow-runs/automation-gate.ts`).
  const endOpen = (tx: Queryable, ruleId: string, outcome: string, now: Date) => tx.query(`UPDATE automation_occurrences SET state = 'EXPIRED', decided_at = $3, outcome = $4
    WHERE tenant_id = $1 AND rule_id = $2 AND ${OPEN} AND NOT ${RUNNING}`, [tenantId, ruleId, now, outcome]);
  const enqueueNotify = (tx: Queryable, rule: RuleRecord, occurrenceId: string, now: Date, event?: 'cleared') => enqueueNotice(tx, tenantId, rule, occurrenceId, now, event);
  /** Alerts of a Guardian that are over, by trigger key: the ones their owner did not decide. Returns their ids. */
  const endAlerts = async (tx: Queryable, ruleId: string, keys: readonly string[], outcome: string, now: Date): Promise<readonly string[]> => !keys.length ? []
    : (await tx.query<{ occurrence_id: string }>(`UPDATE automation_occurrences SET state = 'COMPLETED', decided_at = $3, outcome = $4
      WHERE tenant_id = $1 AND rule_id = $2 AND trigger_key = ANY($5::text[]) AND state = 'PENDING_OWNER' RETURNING occurrence_id`, [tenantId, ruleId, now, outcome, [...keys]])).rows.map(row => String(row.occurrence_id));

  return {
    async schemaInstalled() {
      return (await db.query<{ ok: boolean }>(`SELECT to_regclass('automation_rules') IS NOT NULL AND to_regclass('automation_occurrences') IS NOT NULL AS ok`)).rows[0]?.ok === true;
    },
    editRule: (next, expectedVersion, telegramEnabled, changed, now, recheck = changed) => db.transaction(async tx => {
      const { ruleId, owner, binding: b } = next;
      // Same lock order as evaluation and approval. Never invalidate a handoff while its owner may be signing.
      const current = await ownerRule(tx, owner, ruleId, true) ?? refuse('AUTOMATION_NOT_FOUND');
      if (current.version !== expectedVersion) refuse('AUTOMATION_VERSION_CONFLICT');
      if (current.telegramEnabled === undefined || current.executionMode !== 'CONFIRM_EACH_TIME' || next.kind !== current.kind ||
          current.attention || !['ACTIVE', 'PAUSED'].includes(current.state) || current.expiresAt && current.expiresAt <= now) refuse('AUTOMATION_REPLACE_UNSUPPORTED');
      if (changed && (await tx.query(`SELECT 1 FROM automation_occurrences WHERE tenant_id=$1 AND rule_id=$2
        AND state='APPROVAL_CREATED' AND expires_at > $3 FOR UPDATE`, [tenantId, ruleId, now])).rowCount) refuse('AUTOMATION_VERSION_CONFLICT');
      await tx.query("SELECT set_config('flofi.edit_rule', $1, true)", [ruleId]);
      const row = (await tx.query(`UPDATE automation_rules SET version=version+1, display_name=$3, telegram_enabled=$4,
        definition=$5::jsonb, timezone=$6, action_strategy=$7::jsonb, action_workflow_hash=$8, engine_version=$9,
        next_evaluation_at=CASE WHEN NOT $10 THEN next_evaluation_at WHEN state='ACTIVE' THEN $11 ELSE NULL END,
        schedule_cursor=CASE WHEN $10 THEN $12 ELSE schedule_cursor END,
        trigger_state=CASE WHEN $13 THEN jsonb_set(trigger_state,'{armed}','null') - 'guard' ELSE trigger_state END,
        last_observation=CASE WHEN $13 THEN NULL ELSE last_observation END
        WHERE tenant_id=$1 AND rule_id=$2 RETURNING *`, [tenantId, ruleId, next.name, telegramEnabled,
        JSON.stringify({ ...next.definition, proposal: current.proposal }), next.timezone, json(b?.strategy), b?.workflowHash ?? null,
        b?.engineVersion ?? null, recheck, next.nextEvaluationAt, next.scheduleCursor, changed && current.kind === 'PRICE_TRIGGER'])).rows[0]!;
      // A handoff can still reconcile after expiry. Only withdraw proposals that have never been opened.
      if (changed) await tx.query(`UPDATE automation_occurrences SET state='EXPIRED', decided_at=$3, outcome='AUTOMATION_EDITED'
        WHERE tenant_id=$1 AND rule_id=$2 AND state='PENDING_OWNER'`, [tenantId, ruleId, now]);
      await tx.query(`INSERT INTO automation_evaluations (tenant_id,rule_id,at,outcome,detail) VALUES ($1,$2,$3,'AUTOMATION_EDITED',$4::jsonb)`,
        [tenantId, ruleId, now, JSON.stringify({ version: expectedVersion + 1, changed })]);
      return ruleOf(row);
    }),
    createRule: (rule, now, maxRules, within) => db.transaction(async tx => {
      // One owner's creations serialize, so the cap is exact.
      await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`flofi.automation/${tenantId}/${rule.owner.namespace}/${rule.owner.address}`]);
      // A retry can outlive the API idempotency window or reach another replica after commit but before the first response.
      // Resolve it inside the same owner lock and before applying the live-rule cap. Never reactivate an archived rule.
      if (rule.proposal) {
        const previous = (await tx.query(`SELECT * FROM automation_rules WHERE tenant_id = $1 AND owner_namespace = $2 AND owner_account = $3
          AND definition->'proposal'->>'id' = $4`, [tenantId, rule.owner.namespace, rule.owner.address, rule.proposal.id])).rows[0];
        if (previous) {
          const existing = ruleOf(previous);
          if (existing.proposal?.digest !== rule.proposal.digest) refuse('IDEMPOTENCY_KEY_REUSED');
          return existing;
        }
      }
      const live = (await tx.query<{ n: number }>(`SELECT count(*)::int AS n FROM automation_rules WHERE tenant_id = $1 AND owner_namespace = $2 AND owner_account = $3
        AND state <> 'ARCHIVED'`, [tenantId, rule.owner.namespace, rule.owner.address])).rows[0]!.n;
      if (live >= maxRules) refuse('AUTOMATION_RULE_LIMIT');
      const b = rule.binding;
      // A delegated rule starts PAUSED: nothing evaluates until its owner signs the authorization (BUILD-AUTOMATION-002).
      const row = (await tx.query(`INSERT INTO automation_rules (tenant_id, rule_id, owner_namespace, owner_account, display_name, kind, state, definition, action_strategy,
          action_workflow_hash, engine_version, source_workflow_id, source_workflow_hash, source_workflow_version, timezone, next_evaluation_at, schedule_cursor, expires_at,
          created_at, updated_at, execution_mode, authorization_id)
        VALUES ($1, $2, $3, $4, $5, $6, $19, $7::jsonb, $8::jsonb, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $18, $20, $21) RETURNING *`,
      [tenantId, rule.ruleId, rule.owner.namespace, rule.owner.address, rule.name, rule.kind, JSON.stringify({ ...rule.definition, proposal: rule.proposal }), json(b?.strategy), b?.workflowHash ?? null,
        b?.engineVersion ?? null, b?.source?.workflowId ?? null, b?.source?.workflowHash ?? null, b?.source?.version ?? null, rule.timezone, rule.nextEvaluationAt,
        rule.scheduleCursor, rule.expiresAt, now, rule.delegated || rule.paused ? 'PAUSED' : 'ACTIVE', rule.delegated ? 'DELEGATED_WITH_LIMITS' : 'CONFIRM_EACH_TIME',
        rule.delegated?.authorizationId ?? null])).rows[0]!;
      await tx.query(`INSERT INTO automation_evaluations (tenant_id, rule_id, at, outcome) VALUES ($1, $2, $3, 'AUTOMATION_CREATED')`, [tenantId, rule.ruleId, now]);
      const created = ruleOf(row);
      if (within) await within(tx, created);
      return created;
    }),
    async listRules(owner) {
      return (await db.query(`SELECT * FROM automation_rules WHERE tenant_id = $1 AND owner_namespace = $2 AND owner_account = $3 ORDER BY created_at DESC, rule_id LIMIT ${RULES_LISTED}`,
        [tenantId, owner.namespace, owner.address])).rows.map(ruleOf);
    },
    getRule: (owner, ruleId) => ownerRule(db, owner, ruleId, false),
    async continuations(owner) {
      return (await db.query<{ rule_id: string; before: string }>(`SELECT DISTINCT r.rule_id, b.rule_id AS before, r.created_at FROM automation_rules r
        JOIN automation_evaluations e ON e.tenant_id = r.tenant_id AND e.rule_id = r.rule_id AND e.outcome IN ('AUTOMATION_REPLACEMENT', 'AUTOMATION_REUSE')
        JOIN automation_rules b ON b.tenant_id = r.tenant_id AND b.rule_id = coalesce(e.detail->>'replaces', e.detail->>'reuses') AND b.rule_id <> r.rule_id AND b.owner_namespace = $2 AND b.owner_account = $3
        WHERE r.tenant_id = $1 AND r.owner_namespace = $2 AND r.owner_account = $3 ORDER BY r.created_at, r.rule_id LIMIT 400`, [tenantId, owner.namespace, owner.address])).rows.map(row => ({ ruleId: row.rule_id, before: row.before }));
    },
    setState: (owner, ruleId, expectedVersion, next, now, resume) => db.transaction(async tx => {
      let rule = await ownerRule(tx, owner, ruleId, true) ?? refuse('AUTOMATION_NOT_FOUND');
      if (rule.version !== expectedVersion) refuse('AUTOMATION_VERSION_CONFLICT');
      rule = await expireRuleIfLapsed(tx, rule, now);
      if (rule.state === 'EXPIRED' && next !== 'ARCHIVED') refuse('AUTOMATION_EXPIRED');
      if (rule.state === next) return rule;
      if (next === 'ACTIVE' && !resume) refuse('AUTOMATION_RESUME_INVALID');
      // Resuming re-arms a price condition from the next observation: a condition met while paused waits for a fresh crossing. What a Guardian told its owner of
      // (`trigger_state.guard`) stays, so resuming it repeats nothing; only its clocks belong to the version that ends here.
      const row = (await tx.query(`UPDATE automation_rules SET state = $3, version = version + 1,
          next_evaluation_at = CASE WHEN $3 = 'ACTIVE' THEN $4 ELSE next_evaluation_at END,
          schedule_cursor = CASE WHEN $3 = 'ACTIVE' THEN $5 ELSE schedule_cursor END,
          trigger_state = CASE WHEN $3 = 'ACTIVE' THEN jsonb_set(trigger_state, '{armed}', 'null'::jsonb) ELSE trigger_state END
        WHERE tenant_id = $1 AND rule_id = $2 RETURNING *`, [tenantId, ruleId, next, resume?.nextEvaluationAt ?? null, resume?.scheduleCursor ?? null])).rows[0]!;
      if (next === 'ARCHIVED') await endOpen(tx, ruleId, 'AUTOMATION_ARCHIVED', now);
      await tx.query(`INSERT INTO automation_evaluations (tenant_id, rule_id, at, outcome) VALUES ($1, $2, $3, $4)`,
        [tenantId, ruleId, now, next === 'ACTIVE' ? 'AUTOMATION_RESUMED' : next === 'PAUSED' ? 'AUTOMATION_PAUSED' : 'AUTOMATION_ARCHIVED']);
      return ruleOf(row);
    }),
    async archiveReplaced(tx, owner, ruleId, expectedVersion, replacement, now, maxRules) {
      // Lock order: the owner's creation lock (taken by createRule), then this rule, then its occurrences — as everywhere else.
      let rule = await ownerRule(tx, owner, ruleId, true) ?? refuse('AUTOMATION_NOT_FOUND');
      if (rule.version !== expectedVersion) refuse('AUTOMATION_VERSION_CONFLICT');
      if (rule.executionMode !== 'CONFIRM_EACH_TIME') refuse('DELEGATED_REAUTHORIZATION_REQUIRED');
      rule = await expireRuleIfLapsed(tx, rule, now);
      if (rule.state !== 'ACTIVE' && rule.state !== 'PAUSED') refuse(`AUTOMATION_${rule.state}`);
      // Re-checked under the lock (as `attachHandoff` does): an evaluation may have marked the rule after the service read it, and a
      // replacement must never carry a stale or drifted action forward — the owner rebinds first.
      if (rule.attention) refuse(`AUTOMATION_${rule.attention}`);
      if (replacement.ruleId === ruleId || replacement.kind !== rule.kind || replacement.owner.namespace !== owner.namespace || replacement.owner.address !== owner.address)
        refuse('AUTOMATION_REPLACE_UNSUPPORTED');
      const row = (await tx.query(`UPDATE automation_rules SET state = 'ARCHIVED', version = version + 1 WHERE tenant_id = $1 AND rule_id = $2 RETURNING *`,
        [tenantId, ruleId])).rows[0]!;
      // Proposals of the replaced rule are withdrawn: nothing old is proposed once its schedule changed.
      await endOpen(tx, ruleId, 'AUTOMATION_REPLACED', now);
      await tx.query(`INSERT INTO automation_evaluations (tenant_id, rule_id, at, outcome, detail) VALUES ($1, $2, $3, 'AUTOMATION_REPLACED', $4::jsonb),
        ($1, $5, $3, 'AUTOMATION_REPLACEMENT', $6::jsonb)`, [tenantId, ruleId, now, JSON.stringify({ replacedBy: replacement.ruleId }), replacement.ruleId,
        JSON.stringify({ replaces: ruleId })]);
      const live = (await tx.query<{ n: number }>(`SELECT count(*)::int AS n FROM automation_rules WHERE tenant_id = $1 AND owner_namespace = $2 AND owner_account = $3
        AND state <> 'ARCHIVED'`, [tenantId, owner.namespace, owner.address])).rows[0]!.n;
      if (live > maxRules) refuse('AUTOMATION_RULE_LIMIT');
      return ruleOf(row);
    },
    rebind: (owner, ruleId, expectedVersion, binding, now) => db.transaction(async tx => {
      const rule = await ownerRule(tx, owner, ruleId, true) ?? refuse('AUTOMATION_NOT_FOUND');
      if (rule.version !== expectedVersion) refuse('AUTOMATION_VERSION_CONFLICT');
      if (rule.state === 'ARCHIVED' || rule.state === 'EXPIRED') refuse(`AUTOMATION_${rule.state}`);
      if (!rule.binding) refuse('AUTOMATION_ACTION_UNSUPPORTED');
      const row = (await tx.query(`UPDATE automation_rules SET action_strategy = $3::jsonb, action_workflow_hash = $4, engine_version = $5, source_workflow_id = $6,
          source_workflow_hash = $7, source_workflow_version = $8, attention = NULL, version = version + 1 WHERE tenant_id = $1 AND rule_id = $2 RETURNING *`,
      [tenantId, ruleId, JSON.stringify(binding.strategy), binding.workflowHash, binding.engineVersion, binding.source?.workflowId ?? null,
        binding.source?.workflowHash ?? null, binding.source?.version ?? null])).rows[0]!;
      // Proposals made under the previous binding are withdrawn: nothing old is proposed after an explicit rebind.
      await endOpen(tx, ruleId, 'AUTOMATION_REBOUND', now);
      await tx.query(`INSERT INTO automation_evaluations (tenant_id, rule_id, at, outcome) VALUES ($1, $2, $3, 'AUTOMATION_REBOUND')`, [tenantId, ruleId, now]);
      return ruleOf(row);
    }),
    async listOccurrences(owner, filter, now) {
      const rows = (await db.query(`SELECT *, ${RUNNING} AS running FROM automation_occurrences WHERE tenant_id = $1 AND owner_namespace = $2 AND owner_account = $3
          AND ($4::text IS NULL OR rule_id = $4) AND (NOT $5 OR (${OPEN} AND (expires_at > $6 OR ${RUNNING})))
          AND (NOT $8 OR (state = 'COMPLETED' AND handoff_id IS NOT NULL AND expires_at > $6))
          ORDER BY created_at DESC, occurrence_id LIMIT $7`,
      [tenantId, owner.namespace, owner.address, filter.ruleId ?? null, filter.open === true, now, Math.min(Math.max(1, filter.limit), 200), filter.applied === true])).rows;
      return rows.map(occurrenceOf).map(o => lapsed(o, now));
    },
    async actedOccurrences(owner, ruleIds, perRule, total, now) {
      if (!ruleIds.length) return [];
      return (await db.query(`SELECT * FROM (SELECT automation_occurrences.*, ${RUNNING} AS running, row_number() OVER (PARTITION BY rule_id ORDER BY due_at DESC, occurrence_id) AS place FROM automation_occurrences
          WHERE tenant_id = $1 AND owner_namespace = $2 AND owner_account = $3 AND rule_id = ANY($4::text[]) AND strategy IS NOT NULL) latest
        WHERE place <= $5 ORDER BY due_at DESC, occurrence_id DESC LIMIT $6`, [tenantId, owner.namespace, owner.address, [...ruleIds], perRule, total])).rows.map(occurrenceOf).map(o => lapsed(o, now)).reverse();
    },
    async getOccurrence(owner, occurrenceId, now) {
      const o = await ownerOccurrence(db, owner, occurrenceId, false);
      return o ? lapsed(o, now) : null;
    },
    async lastTaken(owner, ruleId) {
      const at = (await db.query<{ at: Date | string | null }>(`SELECT max(o.due_at) AS at FROM automation_occurrences o LEFT JOIN mcp_handoffs h ON h.tenant_id = o.tenant_id AND h.handoff_id = o.handoff_id
          WHERE o.tenant_id = $1 AND o.owner_namespace = $2 AND o.owner_account = $3 AND o.rule_id = ANY($4::text[]) AND o.kind <> 'WATCH'
          AND (o.state IN ('COMPLETED', 'DELEGATED') OR h.status = 'APPLIED' AND o.state <> 'DISMISSED')`, [tenantId, owner.namespace, owner.address, await lineage(db, { ruleId, owner })])).rows[0]?.at;
      return at ? date(at) : null;
    },
    async unsettled(owner, workflowHash, except) {
      return (await db.query(`SELECT 1 FROM automation_occurrences o JOIN workflow_runs w ON w.tenant_id = o.tenant_id AND w.handoff_id = o.handoff_id AND w.requester_kind = 'AUTOMATION_RULE'
          WHERE o.tenant_id = $1 AND o.owner_namespace = $2 AND o.owner_account = $3 AND o.workflow_hash = $4 AND o.occurrence_id <> $5 AND o.state = 'APPROVAL_CREATED'
          AND (EXISTS (SELECT 1 FROM workflow_run_steps s WHERE s.tenant_id = w.tenant_id AND s.run_id = w.run_id AND s.state = 'UNCERTAIN' AND s.code IS DISTINCT FROM $6)
            OR EXISTS (SELECT 1 FROM execution_runs e WHERE e.tenant_id = w.tenant_id AND e.workflow_id IN (SELECT w.run_id || '-step-' || n FROM generate_series(0, 7) AS n) AND e.needs_observation)
            OR EXISTS (SELECT 1 FROM workflow_run_groups g WHERE g.tenant_id = w.tenant_id AND g.run_id = w.run_id AND g.code IS DISTINCT FROM $6 AND (g.state IN ('AUTHORIZED', 'SUBMITTED', 'UNCERTAIN')
              OR g.state = 'PREPARED' AND (g.prepared->>'kind' = 'SOLANA_SIGN_ALL' OR g.strategy = 'EVM_WALLET_BATCH' AND g.owner_authorization IS NULL
                AND (g.prepared->'self' IS NULL OR g.prepared->'self' = 'null'::jsonb OR jsonb_typeof(g.prepared->'superseded') = 'array' AND g.prepared->'superseded' <> '[]'::jsonb))))) LIMIT 1`,
      [tenantId, owner.namespace, owner.address, workflowHash, except, WALLET_BATCH_PARTIALLY_EXECUTED])).rows.length > 0;
    },
    async linkReused(tx, owner, ruleId, created, now) {
      const rule = await ownerRule(tx, owner, ruleId, true) ?? refuse('AUTOMATION_NOT_FOUND');
      if (rule.state !== 'ARCHIVED' && rule.state !== 'EXPIRED' || rule.kind !== created.kind) refuse('AUTOMATION_REUSE_UNSUPPORTED');
      await tx.query(`INSERT INTO automation_evaluations (tenant_id, rule_id, at, outcome, detail) VALUES ($1, $2, $3, 'AUTOMATION_REUSED', $4::jsonb), ($1, $5, $3, 'AUTOMATION_REUSE', $6::jsonb)`,
        [tenantId, ruleId, now, JSON.stringify({ reusedBy: created.ruleId }), created.ruleId, JSON.stringify({ reuses: ruleId })]);
    },
    async history(owner, ruleId, limit, outcomes) {
      return (await db.query(`SELECT e.* FROM automation_evaluations e JOIN automation_rules r ON r.tenant_id = e.tenant_id AND r.rule_id = e.rule_id
          WHERE e.tenant_id = $1 AND r.owner_namespace = $2 AND r.owner_account = $3 AND e.rule_id = $4 AND ($6::text[] IS NULL OR e.outcome = ANY($6)) ORDER BY e.at DESC, e.evaluation_id DESC LIMIT $5`,
      [tenantId, owner.namespace, owner.address, ruleId, Math.min(Math.max(1, limit), 200), outcomes ? [...outcomes] : null])).rows.map(evaluationOf);
    },
    async lastEdits(owner, ruleId) {
      // An edit recorded before `changed` was says nothing about it: it counts as one.
      return new Map((await db.query<{ rule_id: string; at: Date | string }>(`SELECT e.rule_id, max(e.at) AS at FROM automation_evaluations e JOIN automation_rules r ON r.tenant_id = e.tenant_id AND r.rule_id = e.rule_id
          WHERE e.tenant_id = $1 AND r.owner_namespace = $2 AND r.owner_account = $3 AND ($4::text IS NULL OR e.rule_id = $4) AND e.outcome = 'AUTOMATION_EDITED'
          AND e.detail->>'changed' IS DISTINCT FROM 'false' GROUP BY e.rule_id`, [tenantId, owner.namespace, owner.address, ruleId ?? null])).rows.map(row => [String(row.rule_id), date(row.at)]));
    },
    async notifications(owner, occurrenceIds) {
      if (!occurrenceIds.length) return [];
      return (await db.query(`SELECT n.* FROM automation_notifications n JOIN automation_occurrences o ON o.tenant_id = n.tenant_id AND o.occurrence_id = n.occurrence_id
          WHERE n.tenant_id = $1 AND o.owner_namespace = $2 AND o.owner_account = $3 AND n.occurrence_id = ANY($4::text[])`,
      [tenantId, owner.namespace, owner.address, [...occurrenceIds]])).rows.map(row => ({ occurrenceId: String(row.occurrence_id), channel: String(row.channel),
        status: row.status as 'QUEUED', code: row.code === null ? null : String(row.code), updatedAt: date(row.updated_at) }));
    },
    decide: (owner, occurrenceId, state, outcome, now, expectedHandoffId) => db.transaction(async tx => {
      const found = await ownerOccurrence(tx, owner, occurrenceId, false) ?? refuse('AUTOMATION_OCCURRENCE_NOT_FOUND');
      await tx.query(`SELECT 1 FROM automation_rules WHERE tenant_id = $1 AND rule_id = $2 FOR UPDATE`, [tenantId, found.ruleId]);
      const o = await ownerOccurrence(tx, owner, occurrenceId, true) ?? refuse('AUTOMATION_OCCURRENCE_NOT_FOUND');
      if (!OPEN_OCCURRENCE.includes(o.state)) refuse(`AUTOMATION_OCCURRENCE_${o.state}`);
      if (expectedHandoffId !== undefined && o.handoffId !== expectedHandoffId) refuse('AUTOMATION_OCCURRENCE_CHANGED');
      if (o.expiresAt <= now && !o.running) {
        await tx.query(`UPDATE automation_occurrences SET state = 'EXPIRED', decided_at = $3, outcome = 'OCCURRENCE_EXPIRED' WHERE tenant_id = $1 AND occurrence_id = $2`,
          [tenantId, occurrenceId, now]);
        refuse('AUTOMATION_OCCURRENCE_EXPIRED');
      }
      const row = (await tx.query(`UPDATE automation_occurrences SET state = $3, decided_at = $4, outcome = $5 WHERE tenant_id = $1 AND occurrence_id = $2 RETURNING *`,
        [tenantId, occurrenceId, state, now, outcome])).rows[0]!;
      await tx.query(`INSERT INTO automation_evaluations (tenant_id, rule_id, at, outcome, trigger_key, occurrence_id) VALUES ($1, $2, $3, $4, $5, $6)`,
        [tenantId, o.ruleId, now, outcome, o.triggerKey, o.occurrenceId]);
      return occurrenceOf(row);
    }),
    attachHandoff: (owner, occurrenceId, expected, handoffId, now, check) => db.transaction(async tx => {
      const found = await ownerOccurrence(tx, owner, occurrenceId, false);
      if (!found) return { ok: false, code: 'AUTOMATION_OCCURRENCE_NOT_FOUND' } as const;
      let rule = await ownerRule(tx, owner, found.ruleId, true);
      if (!rule) return { ok: false, code: 'AUTOMATION_NOT_FOUND' } as const;
      rule = await expireRuleIfLapsed(tx, rule, now);
      const o = (await ownerOccurrence(tx, owner, occurrenceId, true))!;
      if (!OPEN_OCCURRENCE.includes(o.state)) return { ok: false, code: `AUTOMATION_OCCURRENCE_${o.state}` } as const;
      if (o.expiresAt <= now) return { ok: false, code: 'AUTOMATION_OCCURRENCE_EXPIRED' } as const;
      if (o.handoffId !== expected.handoffId) return { ok: false, code: 'AUTOMATION_OCCURRENCE_CHANGED' } as const;
      if (rule.state !== 'ACTIVE') return { ok: false, code: `AUTOMATION_${rule.state}` } as const;
      if (rule.version !== expected.ruleVersion) return { ok: false, code: 'AUTOMATION_VERSION_CONFLICT' } as const;
      if (rule.attention) return { ok: false, code: `AUTOMATION_${rule.attention}` } as const;
      const refused = await check(rule, o, reads(tx, rule));
      if (refused) return { ok: false, code: refused } as const;
      const row = (await tx.query(`UPDATE automation_occurrences SET state = 'APPROVAL_CREATED', handoff_id = $3 WHERE tenant_id = $1 AND occurrence_id = $2 RETURNING *`,
        [tenantId, occurrenceId, handoffId])).rows[0]!;
      await tx.query(`INSERT INTO automation_evaluations (tenant_id, rule_id, at, outcome, trigger_key, occurrence_id) VALUES ($1, $2, $3, 'APPROVAL_REQUESTED', $4, $5)`,
        [tenantId, o.ruleId, now, o.triggerKey, o.occurrenceId]);
      return { ok: true, occurrence: occurrenceOf(row) } as const;
    }),

    async ruleById(ruleId) {
      const row = (await db.query('SELECT * FROM automation_rules WHERE tenant_id = $1 AND rule_id = $2', [tenantId, ruleId])).rows[0];
      return row ? ruleOf(row) : null;
    },
    async occurrenceById(occurrenceId) {
      const row = (await db.query('SELECT * FROM automation_occurrences WHERE tenant_id = $1 AND occurrence_id = $2', [tenantId, occurrenceId])).rows[0];
      return row ? occurrenceOf(row) : null;
    },
    async enqueueDue(now, limit) {
      // An older process that evaluates a Guardian cannot read it and puts it off by up to an hour. The first process that can takes it from there: one whose last answer was that it could not
      // be read is due again after the shortest time between two checks. One that this process cannot read either costs that look and is put off again.
      await db.query(`UPDATE automation_rules SET next_evaluation_at = $2 WHERE (tenant_id, rule_id) IN (SELECT r.tenant_id, r.rule_id FROM automation_rules r WHERE r.tenant_id = $1 AND r.state = 'ACTIVE'
        AND r.last_outcome = 'CONDITION_UNSUPPORTED' AND r.definition ? 'guardian' AND r.next_evaluation_at > $2 AND r.last_evaluation_at <= $2::timestamptz - make_interval(mins => $3)
        ORDER BY r.next_evaluation_at LIMIT $4 FOR UPDATE SKIP LOCKED)`, [tenantId, now, UNSUPPORTED_RETRY_MINUTES, limit]);
      // Lock the selected rule version before inserting: a stale MVCC snapshot must not recreate a slot after its open dedupe key retires.
      // Busy due rules are left for the next sweep; the lock covers only this statement and the selected rules.
      const { rowCount } = await db.query(`INSERT INTO work_items (tenant_id, kind, dedupe_key, run_id, payload, state, available_at)
        SELECT r.tenant_id, $4, r.rule_id || ':' || (extract(epoch FROM r.next_evaluation_at) * 1000)::bigint, NULL,
          jsonb_build_object('ruleId', r.rule_id), 'READY', now()
        FROM automation_rules r WHERE r.tenant_id = $1 AND r.state = 'ACTIVE' AND r.next_evaluation_at <= $2
        ORDER BY r.next_evaluation_at, r.rule_id LIMIT $3 FOR UPDATE SKIP LOCKED
        ON CONFLICT (tenant_id, kind, dedupe_key) WHERE state IN ('READY', 'LEASED') DO NOTHING`, [tenantId, now, limit, EVALUATE_KIND]);
      return rowCount;
    },
    async recordPrepared(owner, ruleId, occurrenceId, detail, now) {
      await db.query(`INSERT INTO automation_evaluations (tenant_id, rule_id, at, outcome, occurrence_id, detail) SELECT r.tenant_id, r.rule_id, $5, 'GUARDIAN_PREPARED', $6, $7::jsonb
        FROM automation_rules r WHERE r.tenant_id = $1 AND r.owner_namespace = $2 AND r.owner_account = $3 AND r.rule_id = $4`, [tenantId, owner.namespace, owner.address, ruleId, now, occurrenceId, json(detail)]);
    },
    evaluate: (ruleId, now, decide, observedVersion) => db.transaction(async tx => {
      const row = (await tx.query('SELECT * FROM automation_rules WHERE tenant_id = $1 AND rule_id = $2 FOR UPDATE', [tenantId, ruleId])).rows[0];
      if (!row) return { kind: 'SKIPPED', reason: 'NOT_FOUND' } as const;
      if (observedVersion !== undefined && observedVersion !== Number(row.version)) return { kind: 'SKIPPED', reason: 'EDITED' } as const;
      const rule = await expireRuleIfLapsed(tx, ruleOf(row), now);
      if (rule.state !== 'ACTIVE') return { kind: 'SKIPPED', reason: 'NOT_ACTIVE' } as const;
      if (!rule.nextEvaluationAt || rule.nextEvaluationAt > now) return { kind: 'SKIPPED', reason: 'NOT_DUE' } as const;
      // The rule's lapsed proposals end first (a DCA proposal lapses at the next slot, so a new slot never stacks on an old one).
      await tx.query(`UPDATE automation_occurrences SET state = 'EXPIRED', decided_at = $3, outcome = 'OCCURRENCE_EXPIRED'
        WHERE tenant_id = $1 AND rule_id = $2 AND ${OPEN} AND expires_at <= $3 AND NOT ${RUNNING}`, [tenantId, ruleId, now]);
      const commit = await decide(rule, reads(tx, rule));
      let occurrence: OccurrenceRecord | null = null, duplicate = false;
      if (commit.occurrence) {
        const o = commit.occurrence, delegated = rule.executionMode === 'DELEGATED_WITH_LIMITS';
        // A delegated rule's occurrence goes to the delegated executor in the same transaction (never to the owner, never silently both).
        const inserted = (await tx.query(`INSERT INTO automation_occurrences (tenant_id, occurrence_id, rule_id, owner_namespace, owner_account, trigger_key, kind, state, strategy,
            workflow_hash, spend_asset, spend_amount, observation, due_at, expires_at, created_at, updated_at, decided_at, outcome)
          VALUES ($1, $2, $3, $4, $5, $6, $7, $16, $8::jsonb, $9, $10, $11::numeric, $12::jsonb, $13, $14, $15, $15, $17, $18)
          ON CONFLICT (tenant_id, rule_id, trigger_key) DO NOTHING RETURNING *`,
        [tenantId, o.occurrenceId, ruleId, rule.owner.namespace, rule.owner.address, o.triggerKey, o.kind, json(o.strategy), o.workflowHash, o.spend?.asset ?? null,
          o.spend?.amount ?? null, json(delegated ? { ...o.observation, ruleVersion: rule.version } : o.observation), o.dueAt, o.expiresAt, now, delegated ? 'DELEGATED' : 'PENDING_OWNER', delegated ? now : null,
          delegated ? 'DELEGATED_EXECUTION_QUEUED' : null])).rows[0];
        if (inserted && delegated) {
          occurrence = occurrenceOf(inserted);
          await tx.query(`INSERT INTO work_items (tenant_id, kind, dedupe_key, run_id, payload, state, available_at) VALUES ($1, $2, $3, NULL, $4::jsonb, 'READY', now())
            ON CONFLICT (tenant_id, kind, dedupe_key) WHERE state IN ('READY', 'LEASED') DO NOTHING`,
          [tenantId, DELEGATION_EXECUTE_KIND, occurrence.occurrenceId, JSON.stringify({ occurrenceId: occurrence.occurrenceId, authorizationId: rule.authorizationId })]);
        } else if (inserted) {
          occurrence = occurrenceOf(inserted);
          await enqueueNotify(tx, rule, occurrence.occurrenceId, now);
        } else duplicate = true;
      }
      // A Guardian's earlier alerts that are over end here, with the check that saw it: two evaluators or a retry can neither end them twice nor tell of it twice.
      const cleared = await endAlerts(tx, ruleId, commit.cleared ?? [], 'CONDITION_CLEARED', now);
      if (parseGuardian(rule.definition.guardian)?.recovery) for (const occurrenceId of cleared) await enqueueNotify(tx, rule, occurrenceId, now, 'cleared');
      if (commit.ended) await endAlerts(tx, ruleId, commit.ended.keys, commit.ended.outcome, now);
      if (commit.replaced) await endAlerts(tx, ruleId, commit.replaced, 'POSITION_LIQUIDATED', now);
      if (commit.pause) await endOpen(tx, ruleId, commit.lastOutcome, now);
      for (const e of commit.evaluations) await tx.query(`INSERT INTO automation_evaluations (tenant_id, rule_id, at, outcome, trigger_key, occurrence_id, observation, detail)
        VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8::jsonb)`, [tenantId, ruleId, e.at, duplicate && e.occurrenceId ? 'DUPLICATE_TRIGGER' : e.outcome, e.triggerKey,
        e.occurrenceId && occurrence ? occurrence.occurrenceId : null, json(e.observation), json(e.detail)]);
      const updated = (await tx.query(`UPDATE automation_rules SET next_evaluation_at = $3, schedule_cursor = coalesce($4, schedule_cursor),
          trigger_state = coalesce($5::jsonb, trigger_state), last_evaluation_at = CASE WHEN $14 THEN last_evaluation_at ELSE $6 END, last_outcome = CASE WHEN $14 THEN last_outcome ELSE $7 END,
          last_observation = CASE WHEN $8 THEN $9::jsonb ELSE last_observation END,
          attention = CASE WHEN $10 THEN $11 ELSE attention END, state = CASE WHEN $12 THEN 'EXPIRED' WHEN $13 THEN 'PAUSED' ELSE state END
        WHERE tenant_id = $1 AND rule_id = $2 RETURNING *`,
      [tenantId, ruleId, commit.nextEvaluationAt, commit.scheduleCursor ?? null, json(commit.triggerState), now, duplicate ? 'DUPLICATE_TRIGGER' : commit.lastOutcome,
        commit.lastObservation !== undefined, json(commit.lastObservation), commit.attention !== undefined, commit.attention ?? null, commit.expire === true, commit.pause === true, commit.postponed === true])).rows[0]!;
      return { kind: 'COMMITTED', rule: ruleOf(updated), occurrence, duplicate } as const;
    }),
    async expireLapsed(now, limit) {
      const occurrences = (await db.query(`UPDATE automation_occurrences SET state = 'EXPIRED', decided_at = $2, outcome = 'OCCURRENCE_EXPIRED'
        WHERE (tenant_id, occurrence_id) IN (SELECT tenant_id, occurrence_id FROM automation_occurrences WHERE tenant_id = $1 AND ${OPEN} AND expires_at <= $2 AND NOT ${RUNNING}
          ORDER BY expires_at LIMIT $3 FOR UPDATE SKIP LOCKED)`, [tenantId, now, limit])).rowCount;
      const rules = (await db.query(`WITH ended AS (UPDATE automation_rules SET state = 'EXPIRED', last_outcome = 'AUTOMATION_EXPIRED'
          WHERE (tenant_id, rule_id) IN (SELECT tenant_id, rule_id FROM automation_rules WHERE tenant_id = $1 AND state IN ('ACTIVE', 'PAUSED') AND expires_at <= $2
            ORDER BY expires_at LIMIT $3 FOR UPDATE SKIP LOCKED) RETURNING rule_id)
        INSERT INTO automation_evaluations (tenant_id, rule_id, at, outcome) SELECT $1, rule_id, $2, 'AUTOMATION_EXPIRED' FROM ended`, [tenantId, now, limit])).rowCount;
      return { occurrences, rules };
    },
    async awaitingApproval(limit, pass) {
      // Those that were applied first, in another order at every pass: more of them than one pass reads never keep the same ones waiting.
      return (await db.query(`SELECT * FROM automation_occurrences WHERE tenant_id = $1 AND state = 'APPROVAL_CREATED'
        ORDER BY EXISTS (SELECT 1 FROM mcp_handoffs h WHERE h.tenant_id = automation_occurrences.tenant_id AND h.handoff_id = automation_occurrences.handoff_id AND h.status = 'APPLIED') DESC,
          md5(occurrence_id || $3::text) LIMIT $2`, [tenantId, limit, String(pass)])).rows.map(occurrenceOf);
    },
    completeApproval: (occurrenceId, handoffId, now, outcome, state) => db.transaction(async tx => {
      const row = (await tx.query(`UPDATE automation_occurrences SET state = $6, decided_at = $4, outcome = $5
        WHERE tenant_id = $1 AND occurrence_id = $2 AND handoff_id = $3 AND state = 'APPROVAL_CREATED' RETURNING rule_id, trigger_key`, [tenantId, occurrenceId, handoffId, now, outcome ?? 'APPROVAL_APPLIED', state ?? 'COMPLETED'])).rows[0];
      if (!row) return false;
      await tx.query(`INSERT INTO automation_evaluations (tenant_id, rule_id, at, outcome, trigger_key, occurrence_id) VALUES ($1, $2, $3, $6, $4, $5)`,
        [tenantId, row.rule_id, now, row.trigger_key, occurrenceId, outcome ?? 'APPROVAL_APPLIED']);
      return true;
    }),
    async recordNotification(occurrenceId, channel, status, code, now) {
      await db.query(`INSERT INTO automation_notifications (tenant_id, occurrence_id, channel, status, code, updated_at) VALUES ($1, $2, $3, $4, $5, $6)
        ON CONFLICT (tenant_id, occurrence_id, channel) DO UPDATE SET status = EXCLUDED.status, code = EXCLUDED.code, updated_at = EXCLUDED.updated_at`,
      [tenantId, occurrenceId, channel, status, code, now]);
    },
    async purge(now) {
      const ago = (days: number) => new Date(now.getTime() - days * 86_400_000);
      await db.query('DELETE FROM automation_evaluations WHERE tenant_id = $1 AND at < $2', [tenantId, ago(90)]);
      await db.query(`DELETE FROM automation_occurrences WHERE tenant_id = $1 AND state IN ('COMPLETED', 'DISMISSED', 'EXPIRED') AND updated_at < $2`, [tenantId, ago(400)]);
      await db.query('DELETE FROM automation_link_codes WHERE tenant_id = $1 AND (expires_at < $2 OR consumed_at IS NOT NULL)', [tenantId, ago(1)]);
    },
  };
}
