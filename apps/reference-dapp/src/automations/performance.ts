// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-PHANTOM-STRATEGY-MONITORING-001 (P02): the facts behind how the owner's strategies did, read from what is already stored. Read-only: it writes nothing, binds nothing, asks no provider and
 * changes no state.
 *
 *   a strategy      an automation with an action, and every one it took the place of or started again from (the lineage its limits already follow): a new schedule is the same strategy
 *   its executions  the workflow run of an occurrence's approval, its automatic execution, or the runs bound to that approval. Always of the owner's own wallets, which every query names
 *   one owner each  within a strategy a run is counted once. Named by two strategies, nobody can say whose it is, so neither counts it (SHARED)
 *   no binding      the approval of most swaps keeps none (`tracksSettlement`). Its run is the owner's, of exactly the approved workflow, begun after that approval and before the next one of the same
 *                   workflow, whoever asked for it (an assistant, a channel, another automation), and only up to the first that settled: one approval is one purchase
 *   what is unread  is said (`truncated`), and never told as something that did not happen. What the store already settled of an occurrence is its status, whatever can still be read of its run
 *
 * What each execution moved is `movements.ts`; what it all comes to is `domain/strategy-performance.ts`.
 */
import type { Database } from '@defi-workflow-engine/cloud-runtime';
import { hashArtifactBytes } from '@defi-workflow-engine/workflow-contracts';
import { lastRecordLine } from '../admin/analytics/actions.ts';
import { readRunRecord } from '../admin/analytics/indexer.ts';
import type { Movement, NotMeasured, OccurrenceStatus, RecurringBuy, StrategyAbout, StrategyFacts, StrategyOccurrence } from '../domain/strategy-performance.ts';
import { stepsOf } from './plan.ts';
import type { StepOutcome } from '../workflow-runs/pg-store.ts';
import { reviewedWorkflows } from '../workflow-runs/approval-page-origin.ts';
import { feesOfBatch, feesOfRecord, feesOfSettled, measurableKind, movementOfRecord, movementOfSettled, movementsOfBatch, type MovementName } from './movements.ts';
import type { OccurrenceRecord, Owner, RuleRecord } from './store.ts';
import type { MarketToken } from './trigger.ts';

/** `occurrences`: of each rule, the latest. `acted`: of all of them together. `records`: the runs whose record is opened, the latest. */
export const PERFORMANCE_LIMITS = Object.freeze({ strategies: 40, occurrences: 120, acted: 2_000, records: 200, batch: 20, approvals: 2_000 });
/** An ended occurrence is kept this long (`purge` of the store): a strategy that began before it lacks its first ones. */
const KEPT_MS = 400 * 86_400_000;
/** What a strategy is in the store: its rule, and the ids of the rules it continues. */
export type Lineage = { readonly rule: RuleRecord; readonly ruleIds: readonly string[] };
type Run = { readonly runId: string; readonly account: string | null; readonly flow: string; readonly status: string; readonly observing: boolean; readonly attention: boolean; readonly error: string | null; readonly at: Date; readonly created: Date; readonly namespace: string; readonly log: string };
type Handoff = { readonly id: string; readonly status: string; readonly claimedAt: Date | null; readonly runIds: readonly string[]; readonly flow: string | null; readonly hash: string;
  /** What it is bound to was bound to it before the wallet was asked (`bindAutomationRun`, `bindDepositRun`). Without that, a binding was worked out later from the owner's activity. */ readonly exact: boolean;
  /** Of a Bitcoin conversion: the account and the Bitcoin wallet it was approved for, which its run has to name. */ readonly bitcoin: { readonly account: string | null; readonly source: string | null } };
type FlowRun = { readonly runId: string; readonly handoffId: string; readonly state: string; /** Each namespace's wallet, proven at the claim: a step is signed by the one of its own network. */ readonly wallets: readonly string[];
  readonly steps: readonly { readonly index: number; readonly state: string; readonly outcome: StepOutcome | null; readonly at: string }[] };
type Automatic = { readonly id: string; readonly occurrenceId: string; readonly state: string; readonly steps: readonly { readonly index: number; readonly state: string; readonly chain: string; readonly settled: unknown; readonly at: string }[] };

const ENDED_BADLY = ['FAILED', 'NOT_EXECUTED', 'REJECTED', 'CANCELLED', 'REVERTED', 'REFUNDED', 'EXPIRED'];
/** Sent, and nobody can say yet what came of it: open, as its own settlement treats it (`dispatch.ts`). */
const UNRESOLVED = ['DIVERGENT', 'UNKNOWN', 'SUBMISSION_RESULT_UNKNOWN'];
/** A deposit that the network reverted keeps the verdict of its reconciler, and nothing looks at it again: it ended. */
const REVERTED = /^(?:APPROVAL|SUPPLY)_REVERTED$|_(?:SWAP|TRANSACTION)_FAILED$/;
const isSettled = (run: Run): boolean => !run.observing && run.error === null && (run.status === 'RECONCILED' || run.status === 'COMPLETED');
const date = (value: unknown): Date => value instanceof Date ? value : new Date(String(value));
const hashOf = (workflow: unknown): string | null => { try { return hashArtifactBytes('semantic-workflow', new TextEncoder().encode(JSON.stringify(workflow))); } catch { return null; } };
const exists = async (db: Database, table: 'workflow_runs' | 'delegated_executions'): Promise<boolean> => Boolean((await db.query<{ ok: boolean }>(`SELECT to_regclass('${table}') IS NOT NULL AS ok`)).rows[0]?.ok);

type HandoffRow = { handoff_id: string; status: string; claimed_at: Date | null; run_ids: string[]; flow: string | null; workflow_hash: string; exact: boolean; bitcoin_account: string | null; bitcoin_source: string | null };
const HANDOFF_COLUMNS = `handoff_id, status, claimed_at, run_ids, plan->>'flow' AS flow, workflow_hash, requester_context->>'bitcoinAccount' AS bitcoin_account, requester_context->>'bitcoinSource' AS bitcoin_source,
  coalesce(requester_kind <> 'AUTOMATION_RULE' OR requester_context->>'tracksSettlement' = 'true' OR strategy->>'action' = 'supply' OR plan->>'flow' = 'bitcoin-transfer', false) AS exact`;
const handoffOf = (row: HandoffRow): Handoff => ({ id: row.handoff_id, status: row.status, claimedAt: row.claimed_at && date(row.claimed_at), runIds: row.run_ids, flow: row.flow, hash: row.workflow_hash, exact: row.exact, bitcoin: { account: row.bitcoin_account, source: row.bitcoin_source } });
async function readHandoffs(db: Database, tenantId: string, owner: Owner, ids: readonly string[]): Promise<ReadonlyMap<string, Handoff>> {
  if (!ids.length) return new Map();
  const { rows } = await db.query<HandoffRow>(`SELECT ${HANDOFF_COLUMNS} FROM mcp_handoffs WHERE tenant_id = $1 AND handoff_id = ANY($2::text[]) AND requester_kind = 'AUTOMATION_RULE'
    AND (claimed_address IS NULL OR claimed_namespace = $3 AND claimed_address = $4)`, [tenantId, [...ids], owner.namespace, owner.address]);
  return new Map(rows.map(row => [row.handoff_id, handoffOf(row)]));
}
/** The workflow runs of these approvals. A deployment without their tables has none. */
async function readFlowRuns(db: Database, tenantId: string, owner: Owner, handoffs: readonly string[]): Promise<readonly FlowRun[]> {
  if (!handoffs.length || !await exists(db, 'workflow_runs')) return [];
  return (await db.query<{ run_id: string; handoff_id: string; state: string; wallets: Record<string, string>; steps: FlowRun['steps'] }>(`SELECT r.run_id, r.handoff_id, r.state, r.wallets, (SELECT coalesce(jsonb_agg(jsonb_build_object('index', s.step_index, 'state', s.state, 'outcome', s.outcome, 'at', s.updated_at) ORDER BY s.step_index), '[]')
      FROM workflow_run_steps s WHERE s.tenant_id = r.tenant_id AND s.run_id = r.run_id) AS steps
    FROM workflow_runs r WHERE r.tenant_id = $1 AND r.handoff_id = ANY($2::text[]) AND r.owner_namespace = $3 AND r.owner_account = $4 AND r.requester_kind = 'AUTOMATION_RULE'`, [tenantId, [...handoffs], owner.namespace, owner.address])).rows
    .map(row => ({ runId: row.run_id, handoffId: row.handoff_id, state: row.state, wallets: Object.values(row.wallets), steps: row.steps }));
}
async function readAutomatic(db: Database, tenantId: string, owner: Owner, occurrences: readonly string[]): Promise<readonly Automatic[]> {
  if (!occurrences.length || !await exists(db, 'delegated_executions')) return [];
  return (await db.query<{ execution_id: string; occurrence_id: string; state: string; steps: Automatic['steps'] }>(`SELECT e.execution_id, e.occurrence_id, e.state, (SELECT coalesce(jsonb_agg(jsonb_build_object('index', s.step_index, 'state', s.state, 'chain', s.chain, 'settled', s.reconciliation, 'at', s.updated_at) ORDER BY s.step_index), '[]')
      FROM delegated_execution_steps s WHERE s.tenant_id = e.tenant_id AND s.execution_id = e.execution_id) AS steps
    FROM delegated_executions e WHERE e.tenant_id = $1 AND e.occurrence_id = ANY($2::text[]) AND e.owner_namespace = $3 AND e.owner_account = $4 ORDER BY e.created_at`, [tenantId, [...occurrences], owner.namespace, owner.address])).rows
    .map(row => ({ id: row.execution_id, occurrenceId: row.occurrence_id, state: row.state, steps: row.steps }));
}
const RUN_COLUMNS = 'run_id, owner_account, flow, status, needs_observation, attention_required, error_code, updated_at, created_at, namespace, log_name';
type RunRow = { run_id: string; owner_account: string | null; flow: string; status: string; needs_observation: boolean; attention_required: boolean; error_code: string | null; updated_at: Date; created_at: Date; namespace: string; log_name: string };
const runOf = (row: RunRow): Run => ({ runId: row.run_id, account: row.owner_account, flow: row.flow, status: row.status, observing: row.needs_observation, attention: row.attention_required, error: row.error_code, at: date(row.updated_at), created: date(row.created_at), namespace: row.namespace, log: row.log_name });
/** Runs by id, of these wallets alone. A Bitcoin-origin run keeps no wallet: it comes without one, and only the approval it names itself may have it (`namesApproval`). */
async function readRuns(db: Database, tenantId: string, accounts: readonly string[], ids: readonly string[]): Promise<readonly Run[]> {
  if (!ids.length) return [];
  return (await db.query<RunRow>(`SELECT ${RUN_COLUMNS} FROM execution_runs WHERE tenant_id = $1 AND run_id = ANY($2::text[]) AND (owner_account = ANY($3::text[]) OR owner_account IS NULL AND flow = 'bitcoin-transfer')`, [tenantId, [...ids], [...accounts]])).rows.map(runOf);
}
/** The durable records of runs, a few at a time. One that cannot be read is absent, and its execution is then not measured. */
async function readRecords(db: Database, tenantId: string, runs: readonly Run[]): Promise<ReadonlyMap<string, unknown>> {
  const records = new Map<string, unknown>();
  for (let from = 0; from < runs.length; from += PERFORMANCE_LIMITS.batch) {
    const batch = runs.slice(from, from + PERFORMANCE_LIMITS.batch), last = new Map((await db.query<{ namespace: string; name: string; bytes: Buffer }>(`SELECT l.namespace, l.name, s.bytes FROM unnest($2::text[], $3::text[]) AS l (namespace, name)
      JOIN LATERAL (SELECT bytes FROM execution_log_segments WHERE tenant_id = $1 AND namespace = l.namespace AND name = l.name ORDER BY seq DESC LIMIT 1) s ON true`, [tenantId, batch.map(run => run.namespace), batch.map(run => run.log)])).rows.map(row => [`${row.namespace}\n${row.name}`, row.bytes]));
    for (const run of batch) {
      const bytes = last.get(`${run.namespace}\n${run.log}`);
      try { records.set(run.runId, lastRecordLine(new Uint8Array(bytes!))); } catch { await readRunRecord(db, tenantId, run.namespace, run.log).then(record => { records.set(run.runId, record); }, () => undefined); }
    }
  }
  return records;
}
/** A Bitcoin conversion is an approval's only when its own Review names that approval, its account and its wallet, as its settlement requires (`dispatch.ts`). */
function namesApproval(record: unknown, { id, bitcoin }: Handoff): boolean {
  const { account, review } = (record ?? {}) as { readonly account?: unknown; readonly review?: { readonly handoffId?: unknown; readonly owner?: unknown } | null };
  return review?.handoffId === id && bitcoin.account !== null && account === bitcoin.account && bitcoin.source !== null && review.owner === bitcoin.source;
}

type Unbound = { readonly runs: readonly Run[]; /** Runs begun before this were not read. Null: all were. */ readonly since: Date | null; /** What is bound somewhere for certain: never inferred. */ readonly taken: ReadonlySet<string>;
  readonly assign: (records: ReadonlyMap<string, unknown>) => ReadonlyMap<string, readonly string[]> };
/** The owner's own runs for the approvals that keep no binding, each given to the latest approval of exactly its workflow that was claimed before it began, if that one is an automation's. */
async function unboundRuns(db: Database, tenantId: string, owner: Owner, approvals: readonly Handoff[]): Promise<Unbound> {
  const open = approvals.filter(h => h.status === 'APPLIED' && h.claimedAt && h.flow), flows = [...new Set(open.map(h => h.flow!))];
  if (!open.length) return { runs: [], since: null, taken: new Set(), assign: () => new Map() };
  const first = new Date(Math.min(...open.map(h => h.claimedAt!.getTime())) - 1_000), limit = PERFORMANCE_LIMITS.records;
  const latest = (await db.query<RunRow>(`SELECT ${RUN_COLUMNS} FROM execution_runs WHERE tenant_id = $1 AND owner_account = $2 AND flow = ANY($3::text[]) AND created_at >= $4 ORDER BY created_at DESC LIMIT $5`, [tenantId, owner.address, flows, first, limit])).rows.map(runOf);
  // Every approval this wallet took up in that time, whoever asked: an assistant's purchase of the same plan is not the automation's.
  const all = (await db.query<HandoffRow>(`SELECT ${HANDOFF_COLUMNS} FROM mcp_handoffs WHERE tenant_id = $1 AND created_at >= $2::timestamptz - interval '1 day' AND claimed_namespace = $3 AND claimed_address = $4 AND status = 'APPLIED' AND claimed_at IS NOT NULL
    ORDER BY created_at DESC LIMIT $5`, [tenantId, first, owner.namespace, owner.address, PERFORMANCE_LIMITS.approvals])).rows.map(handoffOf);
  const taken = new Set(all.flatMap(h => h.exact ? h.runIds : [])), runs = latest.reverse().filter(run => !taken.has(run.runId)), rivals = [...new Map([...all, ...open].map(h => [h.id, h])).values()], ours = new Set(open.map(h => h.id));
  return { runs, since: latest.length >= limit ? latest[0]!.created : null, taken, assign: records => { const given = new Map<string, string[]>(), done = new Set<string>();
    for (const run of runs) {
      const hashes = reviewedWorkflows(records.get(run.runId)).map(hashOf), last = rivals.filter(h => h.flow === run.flow && hashes.includes(h.hash) && h.claimedAt!.getTime() - 1_000 <= run.created.getTime()).sort((a, b) => b.claimedAt!.getTime() - a.claimedAt!.getTime())[0];
      if (!last || !ours.has(last.id) || done.has(last.id)) continue;
      given.set(last.id, [...given.get(last.id) ?? [], run.runId]); if (isSettled(run)) done.add(last.id);
    }
    return given; } };
}

type Standing = 'OPEN' | 'ENDED' | 'NONE';
/** When an execution was settled, as its own evidence says. The run's row also changes when something only reads it again. */
function settledAt(record: unknown): string | null {
  const { evidence, outcome } = (record ?? {}) as { readonly evidence?: { readonly bundle?: { readonly observedAt?: unknown } } | null; readonly outcome?: { readonly evidence?: { readonly observedAt?: unknown } } | null };
  const at = evidence?.bundle?.observedAt ?? outcome?.evidence?.observedAt;
  return typeof at === 'string' && Number.isFinite(Date.parse(at)) ? at : null;
}
/**
 * What became of an occurrence: what the store settled of it first, then what was carried out. An end its store calls partial may have moved money nobody could prove, so it is never told as a failure, and
 * nothing that was sent is told as not carried out.
 */
function statusOf(o: OccurrenceRecord, done: number, standing: Standing, whole: boolean, now: Date): OccurrenceStatus {
  if (o.outcome === 'EXECUTION_RECONCILED') return 'COMPLETED';
  if (o.outcome === 'EXECUTION_PARTIAL') return 'PARTIAL';
  if (done) return whole ? 'COMPLETED' : standing === 'OPEN' ? 'PENDING' : 'PARTIAL';
  if (o.state === 'DISMISSED') return o.outcome === 'OWNER_DISMISSED' || o.outcome === 'EXECUTION_CANCELLED' ? 'CANCELLED' : o.outcome === 'EXECUTION_EXPIRED' ? 'MISSED' : 'FAILED';
  if (standing !== 'NONE') return standing === 'OPEN' ? 'PENDING' : 'FAILED';
  // Ended by what its owner did to the automation, or by its time.
  if (o.state === 'EXPIRED') return o.outcome === null || o.outcome === 'OCCURRENCE_EXPIRED' || o.outcome === 'AUTOMATION_EXPIRED' ? 'MISSED' : 'CANCELLED';
  // An approval taken up, or an automatic date, without anything sent: it may still be while its time lasts.
  return o.state === 'PENDING_OWNER' || o.state === 'APPROVAL_CREATED' || o.expiresAt > now ? 'PENDING' : 'MISSED';
}
/**
 * A plan that buys one asset with dollars on a calendar, which is what the existing backtest answers about. Only of an automation that is running and was never changed, paused or started from another: the
 * same plan from its first date to now. Its test counts whole days, so not of one that buys more than once a day.
 */
function recurringBuy({ rule, ruleIds }: Lineage): RecurringBuy | null {
  const [step, ...more] = rule.binding ? stepsOf(rule.binding.strategy) : [], schedule = rule.definition.schedule, [route = null] = tokensOf([rule]);
  if (ruleIds.length > 1 || rule.state !== 'ACTIVE' || rule.version !== 1 || (schedule?.times?.length ?? 0) > 1) return null;
  if (!step || more.length || !schedule || step.action !== 'swap' || !DOLLARS.has(step.inputAsset)) return null;
  const coin = step.outputAsset === 'ETH' || step.outputAsset === 'WETH' ? 'ETH' : step.outputAsset === 'SOL' ? 'SOL' : null, asset = coin ? { asset: coin } as const : route ? { asset: 'TOKEN', token: route } as const : null;
  return asset && { asset, amount: step.amount, schedule };
}
/** What a request can name it by: the coin a sale or a purchase is about, a wrapped one under both of its names, and a token by symbol or contract. */
function aboutOf(rule: RuleRecord): StrategyAbout {
  const steps = rule.binding ? stepsOf(rule.binding.strategy) : [], [only] = steps, tokens = tokensOf([rule]);
  const names = [...new Set(steps.flatMap(step => { const { inputAsset, outputAsset, asset } = step as { readonly inputAsset?: string; readonly outputAsset?: string; readonly asset?: string }; return [outputAsset, inputAsset, asset]; }).filter((name): name is string => typeof name === 'string'))];
  const traded = names.filter(name => !DOLLARS.has(name)).flatMap(name => name === 'WETH' ? ['ETH', name] : [name]);
  return { kind: rule.kind === 'PRICE_TRIGGER' ? 'CONDITION' : steps.length !== 1 || !measurableKind(only!.action) ? 'RECURRING_PLAN' : only!.action === 'supply' ? 'RECURRING_DEPOSIT' : 'RECURRING_TRADE',
    assets: [...new Set([...traded.length ? traded : names, ...tokens.flatMap(({ symbol, mint }) => symbol ? [symbol, mint] : [mint])])] };
}
const DOLLARS: ReadonlySet<string> = new Set(['USDC', 'USDT', 'USDG']);
const tokensOf = (rules: readonly RuleRecord[]): readonly MarketToken[] => rules.flatMap(({ definition: { token, condition } }) => [...token ? [token] : [], ...condition?.asset === 'TOKEN' ? [condition.token] : []]);

/**
 * The strategies among the owner's rules: every rule with an action that no later strategy continues, with the rules it continues. A rule is continued by one other at most, the first that did, so what it
 * carried out is never counted in two strategies; one started again as an alert is continued by nobody, and stays what it was. Live ones first, then the latest.
 */
export function lineagesOf(rules: readonly RuleRecord[], continuations: readonly { readonly ruleId: string; readonly before: string }[]): readonly Lineage[] {
  const acts = (rule: RuleRecord | undefined): boolean => Boolean(rule?.binding) && rule!.definition.guardian === undefined, byId = new Map(rules.map(rule => [rule.ruleId, rule])), heir = new Map<string, string>(), live = (rule: RuleRecord) => rule.state === 'ACTIVE' || rule.state === 'PAUSED' ? 0 : 1;
  for (const { ruleId, before } of continuations) if (!heir.has(before) && acts(byId.get(ruleId))) heir.set(before, ruleId);
  return rules.filter(rule => acts(rule) && !heir.has(rule.ruleId)).sort((a, b) => live(a) - live(b) || b.createdAt.getTime() - a.createdAt.getTime()).map(rule => {
    const ruleIds = [rule.ruleId];
    for (let i = 0; i < ruleIds.length; i++) for (const [before, by] of heir) if (by === ruleIds[i] && !ruleIds.includes(before)) ruleIds.push(before);
    return { rule, ruleIds };
  });
}

/** `cut`: the strategies some of whose dates were not read. */
export async function strategyFacts(db: Database, tenantId: string, owner: Owner, lineages: readonly Lineage[], rules: readonly RuleRecord[], occurrences: readonly OccurrenceRecord[], cut: ReadonlySet<string>, now: Date): Promise<readonly StrategyFacts[]> {
  const tokens = tokensOf(rules), strategyOf = new Map(lineages.flatMap(({ rule, ruleIds }) => ruleIds.map(id => [id, rule.ruleId] as const))), partial = new Set(cut);
  const acted = occurrences.filter(o => o.strategy && o.kind !== 'WATCH' && strategyOf.has(o.ruleId)), approvals = acted.flatMap(o => o.handoffId ? [o.handoffId] : []), handoffs = await readHandoffs(db, tenantId, owner, approvals);
  const flowRuns = await readFlowRuns(db, tenantId, owner, approvals), automatic = await readAutomatic(db, tenantId, owner, acted.filter(o => o.state === 'DELEGATED').map(o => o.occurrenceId));
  const flowOf = new Map(flowRuns.map(run => [run.handoffId, run])), automaticOf = new Map(automatic.map(run => [run.occurrenceId, run]));
  const single = acted.flatMap(o => { const h = o.handoffId && !flowOf.has(o.handoffId) ? handoffs.get(o.handoffId) : undefined; return h ? [h] : []; });
  // What an approval is bound to is its own. The rest is asked for only where there is no binding.
  const free = await unboundRuns(db, tenantId, owner, single.filter(h => !h.exact)), ownSteps = flowRuns.flatMap(run => run.steps.flatMap(step => step.outcome?.kind === 'OWNER_RUN' ? [step.outcome.executionId] : []));
  const bound = [...await readRuns(db, tenantId, [owner.address], [...new Set(single.flatMap(h => h.runIds))]), ...await readRuns(db, tenantId, [...new Set(flowRuns.flatMap(run => run.wallets))], [...new Set(ownSteps)])];
  const runs = new Map([...bound, ...free.runs].map(run => [run.runId, run])), latest = [...runs.values()].sort((a, b) => b.created.getTime() - a.created.getTime()), opened = latest.slice(0, PERFORMANCE_LIMITS.records), unopened = new Set(latest.slice(PERFORMANCE_LIMITS.records).map(run => run.runId));
  const records = await readRecords(db, tenantId, opened), given = free.assign(records), seen = new Set(free.runs.map(run => run.runId));
  // What the store inferred for an approval before counts only where this reading could not look for itself, and by the same rule: up to the first that settled.
  const runsOf = (h: Handoff): readonly string[] => {
    if (h.exact) return h.runIds;
    const own = [...given.get(h.id) ?? [], ...h.runIds.filter(id => !seen.has(id) && !free.taken.has(id))].flatMap(id => runs.get(id) ?? []).sort((a, b) => a.created.getTime() - b.created.getTime()), last = own.findIndex(isSettled);
    return (last < 0 ? own : own.slice(0, last + 1)).map(run => run.runId);
  };
  /** The strategies that name each run. */
  const named = new Map<string, Set<string>>();
  for (const o of acted) { const h = o.handoffId ? handoffs.get(o.handoffId) : undefined; if (h && !flowOf.has(h.id)) for (const id of runsOf(h)) named.set(id, (named.get(id) ?? new Set()).add(strategyOf.get(o.ruleId)!)); }

  const facts = new Map(lineages.map(({ rule }) => [rule.ruleId, { occurrences: [] as StrategyOccurrence[], movements: [] as Movement[] }])), claimed = new Set<string>();
  for (const o of acted) {
    const strategyId = strategyOf.get(o.ruleId)!, out = facts.get(strategyId)!, steps = stepsOf(o.strategy!), moved: (Movement | null)[] = [], costs: (Movement | null)[] = [], reasons = new Set<NotMeasured>();
    const kinds = steps.map(step => measurableKind(step.action)), name = (id: string, k: number, at: string | Date): MovementName => ({ id, occurrenceId: o.occurrenceId, at: date(at).toISOString(), kind: kinds[k] ?? 'TRADE' });
    let done = 0, standing: Standing = 'NONE', whole = false, unread = false;
    const h = o.handoffId ? handoffs.get(o.handoffId) : undefined, flow = o.handoffId ? flowOf.get(o.handoffId) : undefined, own = automaticOf.get(o.occurrenceId), alive = o.state === 'PENDING_OWNER' || o.state === 'APPROVAL_CREATED';
    if (flow) {
      const settled = flow.steps.filter(step => step.state === 'RECONCILED'), failed = flow.steps.filter(step => step.state === 'FAILED'); done = settled.length; whole = flow.state === 'COMPLETED';
      standing = flow.state === 'RUNNING' || flow.state === 'ATTENTION' || flow.state === 'HALTED' && alive && !done ? 'OPEN' : flow.state === 'PENDING' ? 'NONE' : 'ENDED';
      if (settled.some(step => !kinds[step.index])) reasons.add('OPERATION');
      const batches = new Map<string, typeof settled>(), recordOf = (id: string) => { const run = runs.get(id); if (unopened.has(id)) unread = true; return run?.account && flow.wallets.includes(run.account) ? records.get(id) : undefined; };
      for (const step of settled) if (step.outcome?.kind === 'USER_FUNDED_GROUP') batches.set(step.outcome.executionId, [...batches.get(step.outcome.executionId) ?? [], step]);
      for (const batch of batches.values()) moved.push(...movementsOfBatch(batch.map(step => ({ outcome: step.outcome!, name: name(`${flow.runId}:${step.index}`, step.index, step.outcome!.observedAt) })), tokens));
      for (const step of settled.filter(item => item.outcome?.kind !== 'USER_FUNDED_GROUP')) moved.push(step.outcome ? movementOfRecord(recordOf(step.outcome.executionId), name(step.outcome.executionId, step.index, step.outcome.observedAt), tokens) : null);
      // A step that failed paid its network all the same. Of a batch, once.
      const failedBatches = new Set<string>();
      for (const { outcome, index, at } of failed) {
        if (outcome?.kind === 'OWNER_RUN') costs.push(feesOfRecord(recordOf(outcome.executionId), name(outcome.executionId, index, outcome.observedAt ?? at), tokens));
        else if (outcome?.kind === 'USER_FUNDED_GROUP' && !batches.has(outcome.executionId) && !failedBatches.has(outcome.executionId)) { failedBatches.add(outcome.executionId); costs.push(feesOfBatch(outcome, name(`${flow.runId}:${index}`, index, outcome.observedAt ?? at), tokens)); }
      }
    } else if (own) {
      const settled = own.steps.filter(step => step.state === 'RECONCILED'); done = settled.length; whole = own.state === 'SETTLED';
      // Blocked before anything was sent is a date that was not carried out, not one that failed.
      standing = own.state === 'BLOCKED' ? 'NONE' : ['SETTLED', 'HALTED', 'FAILED'].includes(own.state) ? 'ENDED' : 'OPEN';
      if (settled.some(step => !kinds[step.index])) reasons.add('OPERATION');
      moved.push(...settled.map(step => movementOfSettled(step.settled, step.chain, name(`${own.id}:${step.index}`, step.index, step.at), tokens)));
      costs.push(...own.steps.filter(step => step.state === 'REVERTED').map(step => feesOfSettled(step.settled, step.chain, name(`${own.id}:${step.index}`, step.index, step.at))));
    } else if (h) {
      for (const id of runsOf(h)) {
        const run = runs.get(id);
        // A deposit run inside a Bitcoin conversion is part of it, and a run that was counted already is not counted again.
        if (!run || run.flow === 'bitcoin-transfer' && !run.runId.startsWith('btcx-') || claimed.has(`${strategyId}:${id}`)) continue;
        if (run.account === null && !unopened.has(id) && !namesApproval(records.get(id), h)) continue;
        claimed.add(`${strategyId}:${id}`);
        const at = settledAt(records.get(id)) ?? run.at, settled = isSettled(run);
        if (settled) { done += 1; whole = true; } else if (!run.observing && REVERTED.test(run.error ?? '')) { if (standing === 'NONE') standing = 'ENDED'; } else if (run.observing || UNRESOLVED.includes(run.status) || run.attention && !ENDED_BADLY.includes(run.status)) standing = 'OPEN'; else if (ENDED_BADLY.includes(run.status) && standing === 'NONE') standing = 'ENDED';
        if (unopened.has(id)) { unread = true; continue; }
        if (named.get(id)!.size > 1) { if (settled) reasons.add('SHARED'); continue; }
        if (settled && !kinds[0]) reasons.add('OPERATION');
        if (settled) moved.push(movementOfRecord(records.get(id), name(id, 0, at), tokens)); else if (!run.observing) costs.push(feesOfRecord(records.get(id), name(id, 0, at), tokens));
      }
      if (!h.exact && !done && free.since && h.claimedAt && h.claimedAt < free.since) unread = true;
    }
    const known = o.outcome === 'EXECUTION_RECONCILED' || o.outcome === 'EXECUTION_PARTIAL';
    // Its approval is not kept any more (the platform deletes one 30 days old), or its run is older than what was read: what it did is not known here, so it is left out and that is said. Never told as a
    // date nobody carried out, nor what the store settled of it as something its record does not prove.
    const gone = o.handoffId !== null && !h && !flow; unread ||= gone;
    if (!done && !known && unread && (o.state === 'COMPLETED' || gone && o.state === 'EXPIRED')) { partial.add(strategyId); continue; }
    if (unread) partial.add(strategyId);
    // An execution is measured whole or not at all: half of a plan that also pays somebody is no result of the plan.
    else if (!reasons.size && (moved.some(movement => movement === null) || known && !done)) reasons.add('RECORD');
    const [reason] = reasons;
    out.occurrences.push({ id: o.occurrenceId, dueAt: o.dueAt.toISOString(), status: statusOf(o, done, standing, whole, now), ...reason ? { notMeasured: reason } : {} });
    if (!reason && !unread) out.movements.push(...moved as Movement[]);
    out.movements.push(...costs.filter((movement): movement is Movement => movement !== null));
  }
  const byId = new Map(rules.map(rule => [rule.ruleId, rule]));
  return lineages.map(lineage => { const { rule, ruleIds } = lineage, own = facts.get(rule.ruleId)!, buys = recurringBuy(lineage), old = ruleIds.some(id => now.getTime() - byId.get(id)!.createdAt.getTime() > KEPT_MS);
    const truncated = old || partial.has(rule.ruleId);
    // What is missing of it is not missing of the plan, so the two are not compared.
    return { strategyId: rule.ruleId, name: rule.name, state: rule.state, createdAt: rule.createdAt.toISOString(), about: aboutOf(rule), occurrences: own.occurrences, movements: own.movements, ...truncated ? { truncated: true as const } : buys ? { buys } : {} }; });
}
