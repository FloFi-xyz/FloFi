// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-PHANTOM-STRATEGY-MONITORING-001 (P02) on a disposable loopback PostgreSQL: which executions are a strategy's own, read from the rows its schedule, approvals, workflow runs and automatic executions
 * leave. Every row is written here as those flows write it (evidence MOCKED); nothing is signed or sent. What the amounts come to is `domain/strategy-performance.test.ts`.
 */
import { randomBytes } from 'node:crypto';
import { hashArtifactBytes } from '@defi-workflow-engine/workflow-contracts';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestDatabase, type TestDatabase } from '../../../../packages/cloud-runtime/test/pg-harness.ts';
import { performanceOf, type Closes, type StrategiesFacts, type StrategyFacts } from '../domain/strategy-performance.ts';
import { DAY_MS } from '../domain/price-series.ts';
import { automationHarness, OWNER_A, OWNER_B } from './automation.test-harness.ts';
import { composeStrategy } from '../engine/strategy-engine';
import { runAutomationOperation } from './operations.ts';
import { PERFORMANCE_LIMITS } from './performance.ts';
import type { Owner } from './store.ts';

let t: TestDatabase;
beforeAll(async () => { t = await createTestDatabase(); });
afterAll(async () => { await t?.drop(); });
beforeEach(async () => { await t.db.query('TRUNCATE automation_notifications, automation_evaluations, automation_occurrences, automation_rules, work_items, mcp_handoffs, workflow_runs, execution_runs, execution_logs, execution_log_segments CASCADE'); });

const USDC = '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913', WETH = '0x4200000000000000000000000000000000000006', BASE = 'eip155:8453', ALPHABET = 'abcdefghijklmnopqrstuvwxyz234567';
const id = (prefix: string) => `${prefix}_${[...randomBytes(26)].map(byte => ALPHABET[byte % 32]).join('')}`, hex = () => `0x${randomBytes(32).toString('hex')}`;
/** One purchase, as the engine composes it, under a name of its own. */
const workflowOf = (name: string) => { const made = composeStrategy({ action: 'swap', network: 'base', inputAsset: 'USDC', outputAsset: 'WETH', amount: '100', slippageBps: 50 }); if (!made.ok) throw new Error(made.code); return { ...made.workflow, workflowId: `wf-${name.replaceAll(' ', '-')}` }; }, hashOf = (workflow: object) => hashArtifactBytes('semantic-workflow', new TextEncoder().encode(JSON.stringify(workflow)));
const SWAP = { version: 1, action: 'swap', network: 'base', inputAsset: 'USDC', outputAsset: 'WETH', amount: '100', slippageBps: 50 }, WEEKLY = { frequency: 'WEEKLY', weekday: 1, time: '10:00', timezone: 'UTC' };
const setup = () => { const h = automationHarness(t.db, { start: new Date('2026-12-31T12:00:00Z'), mainnetNetworks: ['base'] });
  const read = (owner: Owner = OWNER_A) => (runAutomationOperation(h.service(), owner, 'performance', []) as Promise<StrategiesFacts>).then(({ strategies }) => strategies); return { h, read }; };

/** A rule of the store as its creation leaves it. */
async function rule(name: string, owner: Owner = OWNER_A, patch: { readonly strategy?: object; readonly state?: string; readonly created?: string; readonly workflow?: object; readonly version?: number } = {}) {
  const ruleId = id('aut'), strategy = patch.strategy ?? SWAP, hash = hashOf(patch.workflow ?? workflowOf(name));
  await t.db.query(`INSERT INTO automation_rules (tenant_id, rule_id, owner_namespace, owner_account, display_name, kind, state, execution_mode, definition, action_strategy, action_workflow_hash, engine_version, timezone, next_evaluation_at, created_at)
    VALUES ('default', $1, $2, $3, $4, 'SCHEDULED_DCA', 'ACTIVE', 'CONFIRM_EACH_TIME', $5::jsonb, $6::jsonb, $7, 'e1', 'UTC', '2027-01-04T10:00:00Z', $8)`, [ruleId, owner.namespace, owner.address, name, JSON.stringify({ version: 1, kind: 'SCHEDULED_DCA', schedule: WEEKLY, condition: null, watch: null, limits: { maxAmountPerExecution: null, maxAmountPerPeriod: null, maxOccurrencesPerPeriod: null, cooldownMinutes: 0, maxSlippageBps: null } }), JSON.stringify(strategy), hash, patch.created ?? '2026-12-01T00:00:00Z']);
  if (patch.version) await t.db.query('UPDATE automation_rules SET version = $2 WHERE rule_id = $1', [ruleId, patch.version]);
  if (patch.state === 'ARCHIVED') await t.db.query(`UPDATE automation_rules SET state = 'ARCHIVED', next_evaluation_at = NULL WHERE rule_id = $1`, [ruleId]);
  return { ruleId, owner, strategy, hash };
}
type Rule = Awaited<ReturnType<typeof rule>>;
/** One date of it, and the approval its owner claimed for it. */
async function occurrence(of: Rule, due: string, state: string, approval: { readonly runs?: readonly string[]; readonly tracked?: boolean; readonly flow?: string; readonly context?: object } | null = {}, outcome: string | null = null) {
  const occurrenceId = id('occ'), handoffId = approval && id('apr'), at = `${due}T10:00:00Z`, open = state === 'PENDING_OWNER' || state === 'APPROVAL_CREATED';
  if (handoffId) await t.db.query(`INSERT INTO mcp_handoffs (tenant_id, handoff_id, client_id, client_name, secret_digest, strategy, workflow_hash, engine_version, network_environment, funds_class, plan, status, claimed_namespace, claimed_address, run_ids, expires_at, claim_expires_at, claimed_at, applied_at, requester_kind, requester_id, requester_context)
    VALUES ('default', $1, 'flofi-automations', 'FloFi Automations', $2, $3::jsonb, $4, 'e1', 'MAINNET', 'REAL_FUNDS', $5::jsonb, 'APPLIED', $6, $7, $8, $9::timestamptz + interval '1 hour', $9::timestamptz + interval '1 hour', $9, $9, 'AUTOMATION_RULE', $10, $11::jsonb)`,
  [handoffId, randomBytes(32), JSON.stringify(of.strategy), of.hash, JSON.stringify({ flow: approval?.flow ?? 'base-swap' }), of.owner.namespace, of.owner.address, approval?.runs ?? [], at, of.ruleId, JSON.stringify({ occurrenceId, ...approval?.tracked ? { tracksSettlement: true } : {}, ...approval?.context })]);
  await t.db.query(`INSERT INTO automation_occurrences (tenant_id, occurrence_id, rule_id, owner_namespace, owner_account, trigger_key, kind, state, strategy, workflow_hash, due_at, expires_at, handoff_id, outcome, decided_at, created_at)
    VALUES ('default', $1, $2, $3, $4, $5, 'SCHEDULE', $6, $7::jsonb, $8, $9, $9::timestamptz + make_interval(days => $13), $10, $11, $12, $9)`, [occurrenceId, of.ruleId, of.owner.namespace, of.owner.address, `slot:${due}`, state, JSON.stringify(of.strategy), of.hash, at, handoffId, outcome, open ? null : at, open ? 90 : 1]);
  return { occurrenceId, handoffId };
}
/** A swap the owner signed, as its flow leaves it: 100 USDC for 0.05 WETH, with its gas. */
async function swapRun(owner: Owner, workflow: object, at: string, patch: { readonly status?: string; readonly observing?: boolean; readonly got?: string; readonly hour?: string } = {}) {
  const runId = `pub-${randomBytes(8).toString('hex')}`, log = `${runId}.jsonl`, status = patch.status ?? 'RECONCILED', done = status === 'RECONCILED', when = `${at}T${patch.hour ?? '10:05'}:00Z`;
  const record = { workflow, quote: { executionId: runId, chainId: 8453, inputToken: USDC, outputToken: WETH, inputSymbol: 'USDC', outputSymbol: 'WETH', inputDecimals: 6, outputDecimals: 18, amountIn: '99200000', expectedOut: '50100000000000000', platformFee: { policyId: 'p', treasury: '0x' + 'f'.repeat(40), amount: '800000' } },
    attempts: [{ step: 'swap', account: owner.address, state: done ? 'CONFIRMED' : 'REVERTED', receipt: { transactionHash: hex(), gasCostWei: '1000000000000000' } }],
    ...done ? { outcome: { inputSpent: '100000000', outputReceived: patch.got ?? '50000000000000000', evidence: { observedAt: when }, platformFee: { policyId: 'p', treasury: '0x' + 'f'.repeat(40), amount: '800000', verified: true, transactionHash: hex() } } } : {} };
  await t.db.query(`INSERT INTO workflows (tenant_id, workflow_id) VALUES ('default', 'wf-1') ON CONFLICT DO NOTHING`);
  await t.db.query(`INSERT INTO execution_logs (tenant_id, namespace, name, kind, version, segment_count, byte_length, content_sha256) VALUES ('default', 'base-swap', $1, 'RUN', 1, 1, 2, $2)`, [log, 'b'.repeat(64)]);
  await t.db.query(`INSERT INTO execution_log_segments (tenant_id, namespace, name, seq, bytes, segment_sha256, content_sha256) VALUES ('default', 'base-swap', $1, 1, $2, $3, $3)`, [log, Buffer.from(`${JSON.stringify(record)}\n`), 'b'.repeat(64)]);
  await t.db.query(`INSERT INTO execution_runs (tenant_id, run_id, namespace, log_name, workflow_id, flow, status, provenance, owner_account, needs_observation, has_evidence, log_version, created_at, updated_at) VALUES ('default', $1, 'base-swap', $2, 'wf-1', 'base-swap', $3, 'PUBLIC_MAINNET', $4, $5, $6, 1, $7, $7)`,
    [runId, log, status, owner.address, patch.observing ?? false, done, when]);
  return runId;
}
const day = (date: string) => Date.parse(`${date}T00:00:00Z`) / DAY_MS, PRICES: Closes = new Map([['ETH', Array.from({ length: 31 }, (_, i) => ({ day: day('2026-12-01') + i, price: i === 30 ? 3000 : 2000 }))]]);
const of = (facts: readonly StrategyFacts[], name: string) => { const found = facts.find(item => item.name === name)!; return { facts: found, result: performanceOf(found, PRICES, Date.parse('2026-12-31T12:00:00Z')) }; };

describe('which executions are a strategy\'s own', () => {
  it('a recurring swap: each date with the run its owner made for it, its fee and its gas once, and dates nobody carried out', async () => {
    const { read } = setup(), weekly = await rule('ETH weekly'), plan = workflowOf('ETH weekly');
    for (const date of ['2026-12-07', '2026-12-14']) { await occurrence(weekly, date, 'COMPLETED'); await swapRun(OWNER_A, plan, date); }
    await occurrence(weekly, '2026-12-21', 'EXPIRED', null, 'OCCURRENCE_EXPIRED'); await occurrence(weekly, '2026-12-22', 'DISMISSED', null, 'OWNER_DISMISSED'); await occurrence(weekly, '2026-12-28', 'PENDING_OWNER', null);
    const { result } = of(await read(), 'ETH weekly');
    expect(result).toMatchObject({ status: 'MEASURED', measured: 2, counts: { COMPLETED: 2, MISSED: 1, CANCELLED: 1, PENDING: 1, FAILED: 0 } });
    // 200 dollars for 0.1 ETH at 3,000, less two fees of 0.001 ETH at 2,000. FloFi's 1.60 is inside the 200.
    expect(result.figures).toMatchObject({ investedUsd: '200', entries: 2, holdings: [{ symbol: 'ETH', amount: '0.1' }], value: { usd: '300', netUsd: '96' }, costs: { network: { usd: '4' }, platform: { usd: '1.6' } } });
  });
  it('what the same wallet does outside it, and what another wallet or strategy does, never enters', async () => {
    const { read } = setup(), mine = await rule('Mine'), other = await rule('Other'), theirs = await rule('Theirs', OWNER_B);
    for (const [strategy, name] of [[mine, 'Mine'], [other, 'Other'], [theirs, 'Theirs']] as const) { await occurrence(strategy, '2026-12-07', 'COMPLETED'); await swapRun(strategy.owner, workflowOf(name), '2026-12-07', { got: name === 'Mine' ? '50000000000000000' : '10000000000000000' }); }
    await swapRun(OWNER_A, workflowOf('by hand'), '2026-12-08'); // the owner's own swap, of no strategy
    await swapRun(OWNER_A, workflowOf('Mine'), '2026-12-01'); // one like it, from before the approval
    const a = await read(), b = await read(OWNER_B);
    expect(a.map(item => item.name).sort()).toEqual(['Mine', 'Other']); expect(b.map(item => item.name)).toEqual(['Theirs']);
    expect([of(a, 'Mine'), of(a, 'Other'), of(b, 'Theirs')].map(({ result }) => [result.measured, result.figures!.investedUsd, result.figures!.holdings[0]!.amount])).toEqual([[1, '100', '0.05'], [1, '100', '0.01'], [1, '100', '0.01']]);
  });
  it('two strategies of exactly the same plan: each run goes to the approval that came right before it, and never to both', async () => {
    const { read } = setup(), plan = workflowOf('same'), one = await rule('One', OWNER_A, { workflow: plan }), two = await rule('Two', OWNER_A, { workflow: plan });
    await occurrence(one, '2026-12-07', 'COMPLETED'); await swapRun(OWNER_A, plan, '2026-12-07'); await occurrence(two, '2026-12-14', 'COMPLETED'); await swapRun(OWNER_A, plan, '2026-12-14');
    const facts = await read(); expect(['One', 'Two'].map(name => of(facts, name).result.figures!.investedUsd)).toEqual(['100', '100']);
    expect(new Set(facts.flatMap(item => item.movements.map(movement => movement.id))).size).toBe(2);
  });
  it('a run two strategies are bound to is counted by neither, and that is said', async () => {
    const { read } = setup(), one = await rule('One'), two = await rule('Two'), shared = await swapRun(OWNER_A, workflowOf('x'), '2026-12-07');
    for (const strategy of [one, two]) await occurrence(strategy, '2026-12-07', 'COMPLETED', { runs: [shared], tracked: true });
    for (const name of ['One', 'Two']) expect(of(await read(), name).result).toMatchObject({ status: 'NOT_MEASURED', figures: null, notMeasured: { SHARED: 1 }, counts: { COMPLETED: 1 } });
  });
  it('a run named by two dates of one strategy is counted once', async () => {
    const { read } = setup(), weekly = await rule('ETH weekly'), run = await swapRun(OWNER_A, workflowOf('x'), '2026-12-07');
    for (const date of ['2026-12-07', '2026-12-14']) await occurrence(weekly, date, 'COMPLETED', { runs: [run], tracked: true });
    expect(of(await read(), 'ETH weekly').result).toMatchObject({ measured: 1, counts: { COMPLETED: 1, MISSED: 1 }, figures: { investedUsd: '100' } });
  });
  it('a reverted run is a failure that cost its gas; one still being read is pending and counts nothing', async () => {
    const { read } = setup(), weekly = await rule('ETH weekly');
    const [good, reverted, open] = [await swapRun(OWNER_A, workflowOf('x'), '2026-12-07'), await swapRun(OWNER_A, workflowOf('x'), '2026-12-14', { status: 'REVERTED' }), await swapRun(OWNER_A, workflowOf('x'), '2026-12-21', { status: 'SUBMITTED', observing: true })];
    await occurrence(weekly, '2026-12-07', 'COMPLETED', { runs: [good], tracked: true }); await occurrence(weekly, '2026-12-14', 'DISMISSED', { runs: [reverted], tracked: true }, 'EXECUTION_FAILED'); await occurrence(weekly, '2026-12-21', 'APPROVAL_CREATED', { runs: [open], tracked: true });
    expect(of(await read(), 'ETH weekly').result).toMatchObject({ measured: 1, counts: { COMPLETED: 1, FAILED: 1, PENDING: 1 }, figures: { investedUsd: '100', costs: { network: { usd: '4' } } } });
  });
  it('a new schedule is the same strategy: what the rule it took the place of did stays its own', async () => {
    const { read } = setup(), before = await rule('ETH weekly', OWNER_A, { state: 'ARCHIVED' }), now = await rule('ETH monthly', OWNER_A, { created: '2026-12-10T00:00:00Z' }), again = await rule('Started again', OWNER_A, { created: '2026-12-20T00:00:00Z' });
    await occurrence(before, '2026-12-07', 'COMPLETED', { runs: [await swapRun(OWNER_A, workflowOf('x'), '2026-12-07')], tracked: true }); await occurrence(now, '2026-12-14', 'COMPLETED', { runs: [await swapRun(OWNER_A, workflowOf('x'), '2026-12-14')], tracked: true });
    for (const [ruleId, outcome, detail] of [[now.ruleId, 'AUTOMATION_REPLACEMENT', { replaces: before.ruleId }], [again.ruleId, 'AUTOMATION_REUSE', { reuses: before.ruleId }]] as const)
      await t.db.query(`INSERT INTO automation_evaluations (tenant_id, rule_id, at, outcome, detail) VALUES ('default', $1, now(), $2, $3::jsonb)`, [ruleId, outcome, JSON.stringify(detail)]);
    const facts = await read(); expect(facts.map(item => item.name).sort()).toEqual(['ETH monthly', 'Started again']);
    expect(of(facts, 'ETH monthly').result.figures).toMatchObject({ investedUsd: '200', entries: 2 }); expect(of(facts, 'Started again').result.status).toBe('NONE');
  });
  it('a strategy nobody has carried out yet is there, empty; a watch and an ended one without a date are not strategies', async () => {
    const { h, read } = setup(); await rule('New'); await rule('Ended', OWNER_A, { state: 'ARCHIVED' });
    await h.service().create(OWNER_A, { version: 1, kind: 'DAILY_WATCH', name: 'Report', schedule: { frequency: 'DAILY', weekday: null, time: '08:00', timezone: 'UTC' }, watch: { assets: ['ETH'] }, expiresAt: null });
    const facts = await read(); expect(facts).toMatchObject([{ name: 'New', about: { kind: 'RECURRING_TRADE', assets: ['ETH', 'WETH'] }, occurrences: [], movements: [] }]); expect(of(facts, 'New').result).toMatchObject({ status: 'NONE', figures: null });
    expect(await read(OWNER_B)).toEqual([]);
  });
});

describe('what an approval without a binding may take', () => {
  /** An approval of another requester of the same wallet, taken up. */
  const approved = (of: Rule, date: string, hour: string, runs: readonly string[] = []) => t.db.query(`INSERT INTO mcp_handoffs (tenant_id, handoff_id, client_id, client_name, secret_digest, strategy, workflow_hash, engine_version, network_environment, funds_class, plan, status, claimed_namespace, claimed_address, run_ids, expires_at, claim_expires_at, claimed_at, applied_at, requester_kind, requester_id, created_at)
    VALUES ('default', $1, 'assistant', 'Assistant', $2, $3::jsonb, $4, 'e1', 'MAINNET', 'REAL_FUNDS', '{"flow":"base-swap"}'::jsonb, 'APPLIED', $5, $6, $7, $8::timestamptz + interval '1 hour', $8::timestamptz + interval '1 hour', $8, $8, 'CHANNEL_CONVERSATION', 'telegram:1', $8)`, [id('apr'), randomBytes(32), JSON.stringify(of.strategy), of.hash, of.owner.namespace, of.owner.address, runs, `${date}T${hour}:00Z`]);
  it('one purchase: the same swap made again by hand later is not the strategy\'s', async () => {
    const { read } = setup(), weekly = await rule('ETH weekly'), plan = workflowOf('ETH weekly'); await occurrence(weekly, '2026-12-07', 'COMPLETED');
    await swapRun(OWNER_A, plan, '2026-12-07', { status: 'FAILED' }); await swapRun(OWNER_A, plan, '2026-12-07', { hour: '10:20' }); await swapRun(OWNER_A, plan, '2026-12-09');
    expect(of(await read(), 'ETH weekly').result).toMatchObject({ measured: 1, counts: { COMPLETED: 1 }, figures: { investedUsd: '100', entries: 1, costs: { network: { usd: '4' } } } });
  });
  it('the same plan approved for an assistant is that approval\'s, shared with it or not', async () => {
    for (const shared of [false, true]) {
      await t.db.query('TRUNCATE automation_occurrences, automation_rules, mcp_handoffs, execution_runs, execution_logs, execution_log_segments CASCADE');
      const { read } = setup(), weekly = await rule('ETH weekly'), plan = workflowOf('ETH weekly'); await occurrence(weekly, '2026-12-07', 'COMPLETED');
      const run = await swapRun(OWNER_A, plan, '2026-12-09'); await approved(weekly, '2026-12-09', '10:00', shared ? [run] : []);
      expect(of(await read(), 'ETH weekly').result).toMatchObject({ status: 'NONE', counts: { COMPLETED: 0, MISSED: 1 } });
    }
  });
});

describe('what became of a date', () => {
  it('follows what the store settled of it, and never calls a failure or a date nobody took up what may have moved money', async () => {
    const { read } = setup(), weekly = await rule('ETH weekly');
    const diverged = await swapRun(OWNER_A, workflowOf('x'), '2026-12-10', { status: 'DIVERGENT' }), reverted = await swapRun(OWNER_A, workflowOf('x'), '2026-12-11', { status: 'DIVERGENT' }); await t.db.query(`UPDATE execution_runs SET error_code = 'SUPPLY_REVERTED' WHERE run_id = $1`, [reverted]);
    for (const [date, state, approval, outcome] of [['2026-12-01', 'COMPLETED', {}, 'EXECUTION_RECONCILED'], ['2026-12-02', 'COMPLETED', {}, 'EXECUTION_PARTIAL'], ['2026-12-03', 'DISMISSED', {}, 'EXECUTION_EXPIRED'], ['2026-12-04', 'DISMISSED', {}, 'EXECUTION_REFUNDED'],
      ['2026-12-05', 'EXPIRED', null, 'AUTOMATION_REPLACED'], ['2026-12-06', 'EXPIRED', null, 'OCCURRENCE_EXPIRED'], ['2026-12-10', 'COMPLETED', { runs: [diverged], tracked: true }, null], ['2026-12-11', 'COMPLETED', { runs: [reverted], tracked: true }, null]] as const) await occurrence(weekly, date, state, approval, outcome);
    const { facts, result } = of(await read(), 'ETH weekly'); expect(facts.occurrences.map(item => [item.dueAt.slice(8, 10), item.status, item.notMeasured ?? null])).toEqual([['01', 'COMPLETED', 'RECORD'], ['02', 'PARTIAL', 'RECORD'], ['03', 'MISSED', null], ['04', 'FAILED', null], ['05', 'CANCELLED', null], ['06', 'MISSED', null], ['10', 'PENDING', null], ['11', 'FAILED', null]]);
    expect(result).toMatchObject({ status: 'NOT_MEASURED', figures: null });
  });
  it('once its approval is gone, what the store settled stays what it was and is not told as unproven; a date that ended is left out, and the plan is not compared', async () => {
    const { read } = setup(), weekly = await rule('ETH weekly'); for (const [date, state, outcome] of [['2026-12-07', 'COMPLETED', 'EXECUTION_RECONCILED'], ['2026-12-14', 'EXPIRED', 'OCCURRENCE_EXPIRED']] as const) await occurrence(weekly, date, state, {}, outcome); await occurrence(weekly, '2026-12-21', 'EXPIRED', null, 'OCCURRENCE_EXPIRED');
    expect((await read())[0]!.buys).toBeDefined(); await t.db.query('DELETE FROM mcp_handoffs');
    const { facts } = of(await read(), 'ETH weekly'); expect(facts).toMatchObject({ truncated: true, occurrences: [{ status: 'COMPLETED' }, { status: 'MISSED' }] }); expect(facts.occurrences.map(item => item.notMeasured)).toEqual([undefined, undefined]); expect(facts.buys).toBeUndefined();
  });
  it('an approval that is not kept any more leaves its date out, and the strategy says that it is not whole', async () => {
    const { read } = setup(), weekly = await rule('ETH weekly'), { handoffId } = await occurrence(weekly, '2026-12-07', 'COMPLETED'); await occurrence(weekly, '2026-12-14', 'COMPLETED', { runs: [await swapRun(OWNER_A, workflowOf('x'), '2026-12-14')], tracked: true });
    expect((await read())[0]!.truncated).toBeUndefined(); await t.db.query('DELETE FROM mcp_handoffs WHERE handoff_id = $1', [handoffId]);
    expect(of(await read(), 'ETH weekly')).toMatchObject({ facts: { truncated: true, occurrences: [{ status: 'COMPLETED' }] }, result: { truncated: true, measured: 1, counts: { MISSED: 0 } } });
  });
});

it('past the runs one read opens, the latest are measured, the older ones are said to be missing, and none is told as not carried out', async () => {
  const { read } = setup(), rules = [await rule('One', OWNER_A, { created: '2026-06-01T00:00:00Z' }), await rule('Two', OWNER_A, { created: '2026-06-01T00:00:00Z' })], days = Array.from({ length: 102 }, (_, i) => new Date(Date.parse('2026-09-20T00:00:00Z') + i * DAY_MS).toISOString().slice(0, 10));
  for (const own of rules) for (const date of days) await occurrence(own, date, 'COMPLETED', { runs: [await swapRun(OWNER_A, workflowOf('x'), date)], tracked: true });
  const facts = await read(); expect(facts.reduce((sum, item) => sum + item.movements.length, 0)).toBe(PERFORMANCE_LIMITS.records);
  for (const item of facts) { expect(item.truncated).toBe(true); expect(item.occurrences.every(({ status, notMeasured }) => status === 'COMPLETED' && notMeasured === undefined)).toBe(true); expect(item.movements.at(-1)!.at.slice(0, 10)).toBe(days.at(-1)); expect(item.movements.every(({ at }) => at.slice(0, 10) >= days[2]!)).toBe(true); }
});

describe('the plan a strategy is compared with', () => {
  it('is its own from its first date to now: not of one that was changed, paused, ended or started from another', async () => {
    const { read } = setup(); await rule('Same'); await rule('Changed', OWNER_A, { version: 2 }); const old = await rule('Old', OWNER_A, { state: 'ARCHIVED' }), next = await rule('Next'); await occurrence(old, '2026-12-07', 'EXPIRED', null, 'OCCURRENCE_EXPIRED');
    await t.db.query(`INSERT INTO automation_evaluations (tenant_id, rule_id, at, outcome, detail) VALUES ('default', $1, now(), 'AUTOMATION_REUSE', $2::jsonb)`, [next.ruleId, JSON.stringify({ reuses: old.ruleId })]);
    expect((await read()).map(item => [item.name, item.buys !== undefined]).sort()).toEqual([['Changed', false], ['Next', false], ['Same', true]]);
  });
  it('a strategy started again as an alert stays the one it was', async () => {
    const { read } = setup(), buys = await rule('Dips', OWNER_A, { state: 'ARCHIVED' }), alert = await rule('Only tell me'); await occurrence(buys, '2026-12-07', 'COMPLETED', { runs: [await swapRun(OWNER_A, workflowOf('x'), '2026-12-07')], tracked: true });
    await t.db.query('UPDATE automation_rules SET action_strategy = NULL, action_workflow_hash = NULL, engine_version = NULL WHERE rule_id = $1', [alert.ruleId]).catch(() => t.db.query('DELETE FROM automation_rules WHERE rule_id = $1', [alert.ruleId]));
    await t.db.query(`INSERT INTO automation_evaluations (tenant_id, rule_id, at, outcome, detail) SELECT 'default', rule_id, now(), 'AUTOMATION_REUSE', $2::jsonb FROM automation_rules WHERE rule_id = $1`, [alert.ruleId, JSON.stringify({ reuses: buys.ruleId })]);
    expect((await read()).map(item => item.name)).toEqual(['Dips']);
  });
});

describe('a plan of several steps', () => {
  const PLAN = { version: 2, steps: [{ action: 'bridge', sourceNetwork: 'solana', destinationNetwork: 'base', asset: 'USDC', amount: '100' }, { action: 'swap', network: 'base', inputAsset: 'USDC', outputAsset: 'WETH', amount: '99', slippageBps: 50 }] };
  /** The workflow run of an approval, with what each of its steps settled. */
  async function flowRun(handoffId: string, of: Rule, state: string, steps: readonly { readonly state: string; readonly outcome?: object }[], wallets: Readonly<Record<string, string>> = { [of.owner.namespace]: of.owner.address }) {
    const runId = id('wfr');
    await t.db.query(`INSERT INTO workflow_runs (tenant_id, run_id, handoff_id, requester_kind, requester_ref, owner_namespace, owner_account, wallets, strategy, workflow_hash, engine_version, step_count, mode, state, current_step, expires_at, completed_at)
      VALUES ('default', $1, $2, 'AUTOMATION_RULE', $3, $4, $5, $12::jsonb, $6::jsonb, $7, 'e1', $8, 'CONFIRM_EACH_STEP', $9, $10, now() + interval '1 day', $11)`, [runId, handoffId, of.ruleId, of.owner.namespace, of.owner.address, JSON.stringify(of.strategy), of.hash, steps.length, state, Math.max(0, steps.length - 1), state === 'COMPLETED' ? new Date() : null, JSON.stringify(wallets)]);
    for (const [index, step] of steps.entries()) await t.db.query(`INSERT INTO workflow_run_steps (tenant_id, run_id, step_index, state, strategy, workflow_hash, flow, outcome) VALUES ('default', $1, $2, $3, '{}'::jsonb, $5, 'base-swap', $4::jsonb)`, [runId, index, step.state, step.outcome ? JSON.stringify(step.outcome) : null, of.hash]);
  }
  const batch = (k: number, spent: object, received: object, patch: object = {}) => ({ kind: 'USER_FUNDED_GROUP', executionId: `g${k}`, flow: null, status: 'RECONCILED', transactions: [{ chain: BASE, hash: hex() }], evidence: null, spent: [spent], received: [received], observedAt: `2026-12-07T10:0${k}:00Z`, ...patch });
  const usdcMint = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', sol = `solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp/token:${usdcMint}`, gas = { payer: OWNER_A.address, amount: '1000000000000000', unit: 'wei', source: 'RECEIPT', group: 2 };
  it('a bridge then a purchase is one amount put in, with the cost of the bridge, and FloFi\'s fee beside the step joins what left the wallet', async () => {
    const { read } = setup(), plan = await rule('Bridge and buy', OWNER_A, { strategy: PLAN }), { handoffId } = await occurrence(plan, '2026-12-07', 'COMPLETED', {}, 'EXECUTION_RECONCILED');
    await flowRun(handoffId!, plan, 'COMPLETED', [{ state: 'RECONCILED', outcome: batch(1, { asset: sol, amount: '100000000' }, { asset: `${BASE}/erc20:${USDC}`, amount: '99000000' }) },
      { state: 'RECONCILED', outcome: batch(2, { asset: `${BASE}/erc20:${USDC}`, amount: '98208000' }, { asset: `${BASE}/erc20:${WETH}`, amount: '49000000000000000' }, { gasPaid: gas, platformFee: { policyId: 'p', treasury: '0x1', transaction: hex(), verified: true, legs: [{ token: USDC, amount: '792000' }] } }) }]);
    expect(of(await read(), 'Bridge and buy').result).toMatchObject({ measured: 1, counts: { COMPLETED: 1 }, figures: { investedUsd: '100', entries: 1, realizedUsd: '-1', holdings: [{ symbol: 'ETH', amount: '0.049' }], value: { usd: '147', netUsd: '45' }, costs: { bridgeUsd: '1', platform: { usd: '0.792' }, network: { usd: '2' } } } });
  });
  it('one that stopped after its bridge is partial, keeps what arrived, and the step that failed moved nothing', async () => {
    const { read } = setup(), plan = await rule('Bridge and buy', OWNER_A, { strategy: PLAN }), { handoffId } = await occurrence(plan, '2026-12-07', 'COMPLETED', {}, 'EXECUTION_PARTIAL');
    await flowRun(handoffId!, plan, 'FAILED', [{ state: 'RECONCILED', outcome: batch(1, { asset: sol, amount: '100000000' }, { asset: `${BASE}/erc20:${USDC}`, amount: '99000000' }) }, { state: 'FAILED' }]);
    expect(of(await read(), 'Bridge and buy').result).toMatchObject({ measured: 1, counts: { PARTIAL: 1, COMPLETED: 0 }, figures: { investedUsd: '100', holdings: [{ symbol: 'USDC', amount: '99' }], value: { netUsd: '-1' } } });
  });
  it('each step is signed by the wallet of its own network: a run of that wallet is read, one of any other is not; a step that failed still cost its gas', async () => {
    const evm = `0x${'e5'.repeat(20)}`, main: Owner = { namespace: 'solana', address: '9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM' };
    const execute = async (signer: string, last: 'RECONCILED' | 'FAILED') => {
      await t.db.query('TRUNCATE automation_occurrences, automation_rules, mcp_handoffs, workflow_runs, execution_runs, execution_logs, execution_log_segments CASCADE');
      const { read } = setup(), plan = await rule('Bridge and buy', main, { strategy: PLAN }), { handoffId } = await occurrence(plan, '2026-12-07', 'COMPLETED', {}, last === 'FAILED' ? 'EXECUTION_PARTIAL' : 'EXECUTION_RECONCILED'), swap = await swapRun({ namespace: 'eip155', address: signer }, workflowOf('x'), '2026-12-07', { status: last === 'FAILED' ? 'REVERTED' : 'RECONCILED' });
      await flowRun(handoffId!, plan, last === 'FAILED' ? 'FAILED' : 'COMPLETED', [{ state: 'RECONCILED', outcome: batch(1, { asset: sol, amount: '100000000' }, { asset: `${BASE}/erc20:${USDC}`, amount: '100000000' }) }, { state: last, outcome: { kind: 'OWNER_RUN', executionId: swap, flow: 'base-swap', status: last, transactions: [], evidence: null, spent: [], received: [], observedAt: '2026-12-07T10:05:00Z' } }], { solana: main.address, eip155: evm });
      return of(await read(main), 'Bridge and buy').result;
    };
    expect(await execute(evm, 'RECONCILED')).toMatchObject({ measured: 1, figures: { investedUsd: '100', holdings: [{ symbol: 'ETH', amount: '0.05' }] } });
    expect(await execute(OWNER_B.address, 'RECONCILED')).toMatchObject({ measured: 0, notMeasured: { RECORD: 1 }, figures: null });
    expect(await execute(evm, 'FAILED')).toMatchObject({ counts: { PARTIAL: 1 }, figures: { holdings: [{ symbol: 'USDC', amount: '100' }], costs: { network: { usd: '2' } } } });
  });
  it('a plan that also pays somebody is counted and not measured, none of its steps alone', async () => {
    const { read } = setup(), strategy = { version: 2, steps: [PLAN.steps[1], { action: 'transfer', network: 'base', asset: 'WETH', amount: '0.01', recipient: OWNER_B.address }] }, plan = await rule('Buy and pay', OWNER_A, { strategy }), { handoffId } = await occurrence(plan, '2026-12-07', 'COMPLETED', {}, 'EXECUTION_RECONCILED');
    await flowRun(handoffId!, plan, 'COMPLETED', [{ state: 'RECONCILED', outcome: batch(1, { asset: `${BASE}/erc20:${USDC}`, amount: '99000000' }, { asset: `${BASE}/erc20:${WETH}`, amount: '49000000000000000' }) }, { state: 'RECONCILED', outcome: batch(2, { asset: `${BASE}/erc20:${WETH}`, amount: '1' }, { asset: `${BASE}/erc20:${WETH}`, amount: '1' }) }]);
    expect(of(await read(), 'Buy and pay').result).toMatchObject({ status: 'NOT_MEASURED', notMeasured: { OPERATION: 1 }, counts: { COMPLETED: 1 }, figures: null });
  });
});

it('a Bitcoin conversion, whose run keeps no wallet, is an approval\'s only when its own Review names that approval, its account and its wallet', async () => {
  const { read } = setup(), BTC = { version: 1, action: 'bridge', sourceNetwork: 'bitcoin', destinationNetwork: 'base', asset: 'BTC', amount: '0.001' }, sale = await rule('Sell BTC', OWNER_A, { strategy: BTC }), run = `btcx-${randomBytes(16).toString('hex')}`;
  const { handoffId } = await occurrence(sale, '2026-12-07', 'COMPLETED', { runs: [run], tracked: true, flow: 'bitcoin-transfer', context: { bitcoinAccount: 'acct_1', bitcoinSource: 'bc1q' } });
  const write = async (record: object) => { await t.db.query('TRUNCATE execution_runs, execution_logs, execution_log_segments CASCADE'); await t.db.query(`INSERT INTO workflows (tenant_id, workflow_id) VALUES ('default', 'wf-1') ON CONFLICT DO NOTHING`);
    await t.db.query(`INSERT INTO execution_logs (tenant_id, namespace, name, kind, version, segment_count, byte_length, content_sha256) VALUES ('default', 'bitcoin-transfer', 'l', 'RUN', 1, 1, 2, $1)`, ['b'.repeat(64)]); await t.db.query(`INSERT INTO execution_log_segments (tenant_id, namespace, name, seq, bytes, segment_sha256, content_sha256) VALUES ('default', 'bitcoin-transfer', 'l', 1, $1, $2, $2)`, [Buffer.from(`${JSON.stringify(record)}\n`), 'b'.repeat(64)]);
    await t.db.query(`INSERT INTO execution_runs (tenant_id, run_id, namespace, log_name, workflow_id, flow, status, provenance, owner_account, needs_observation, has_evidence, log_version) VALUES ('default', $1, 'bitcoin-transfer', 'l', 'wf-1', 'bitcoin-transfer', 'RECONCILED', 'PUBLIC_MAINNET', NULL, false, true, 1)`, [run]); };
  const review = { handoffId, owner: 'bc1q' };
  for (const [record, done] of [[{ account: 'acct_1', review }, 1], [{ account: 'acct_2', review }, 0], [{ account: 'acct_1', review: { ...review, owner: 'bc1other' } }, 0], [{ account: 'acct_1', review: { ...review, handoffId: 'apr_x' } }, 0]] as const) { await write(record); expect(of(await read(), 'Sell BTC').result.counts.COMPLETED, JSON.stringify(record)).toBe(done); }
});

it('reading it writes nothing and takes no argument', async () => {
  const { h, read } = setup(), weekly = await rule('ETH weekly'); await occurrence(weekly, '2026-12-07', 'COMPLETED'); await swapRun(OWNER_A, workflowOf('ETH weekly'), '2026-12-07');
  const state = async () => JSON.stringify((await t.db.query(`SELECT (SELECT json_agg(h ORDER BY handoff_id) FROM mcp_handoffs h) AS h, (SELECT json_agg(o ORDER BY occurrence_id) FROM automation_occurrences o) AS o, (SELECT json_agg(r ORDER BY rule_id) FROM automation_rules r) AS r, (SELECT count(*) FROM automation_evaluations) AS e`)).rows);
  const before = await state(); await read(); expect(await state()).toBe(before);
  await expect(runAutomationOperation(h.service(), OWNER_A, 'performance', [weekly.ruleId])).rejects.toThrow('AUTOMATION_INPUT_INVALID');
});
