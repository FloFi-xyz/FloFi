// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-DEFI-INTELLIGENCE-001 on a disposable loopback PostgreSQL: condition expressions through the existing automation lifecycle (service, scheduler,
 * evaluator, occurrences, approval). Every reading is scripted (evidence MOCKED); the engine runtime stub has no execution path.
 */
import { readFile } from 'node:fs/promises';
import { createLogger, createPostgresWorkQueue, type Database } from '@defi-workflow-engine/cloud-runtime';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestDatabase, type TestDatabase } from '../../../../packages/cloud-runtime/test/pg-harness.ts';
import { createBaseSepoliaReviewContext } from '@defi-workflow-engine/reference-linter';
import { editorReducer, initialEditor } from '../domain/editor';
import { validateSavedWorkflow } from '../domain/saved-workflow';
import { createSavedWorkflowStore } from '../server/saved-workflow-store';
import { resetNetworkCatalogs } from '../domain/asset-catalogs.ts';
import { claimApproval } from '../platform/index.ts';
import { baseCatalog } from '../server/base-mainnet.test-harness.ts';
import { automationHarness, ethDip, OWNER_A, OWNER_B, type Harness } from './automation.test-harness.ts';
import { notificationReply } from './copy.ts';
import { dispatchAutomations } from './dispatch.ts';
import { evaluateRule } from './evaluator.ts';
import { explainRuleStatus, observedLines, ruleSummary } from './explain.ts';
import { METRICS, type ConditionNode, type Predicate } from './expression.ts';
import { all, any, apy, balance, expression, held, LARGEST, not, price, read, scriptedConditions } from './expression.test-harness.ts';
import { runAutomationOperation } from './operations.ts';
import { newAutomationId } from './runtime.ts';
import type { Owner } from './store.ts';

// The official Base token list as this deployment would read it: available, or temporarily unreadable (never the network).
const official = vi.hoisted(() => ({ available: true }));
vi.mock('../server/catalog-networks.ts', async original => {
  const actual = await original<typeof import('../server/catalog-networks.ts')>();
  return { ...actual, CATALOG_NETWORKS: { ...actual.CATALOG_NETWORKS, base: { ...actual.CATALOG_NETWORKS.base, mode: () => 'live' as const, catalogFor: () => async () => {
    if (!official.available) throw new Error('BASE_TOKEN_LIST_UNAVAILABLE');
    return baseCatalog();
  } } } };
});

let t: TestDatabase;
beforeAll(async () => { t = await createTestDatabase(); });
afterAll(async () => { await t?.drop(); });
beforeEach(async () => { await t.db.query('TRUNCATE automation_notifications, automation_evaluations, automation_occurrences, automation_rules, work_items, saved_workflows, mcp_handoffs, mcp_rate_limits CASCADE'); });

const MIN = 60_000, silent = createLogger({ service: 'test', sink: () => undefined });
const dispatch = (h: Harness, db: Database = t.db, worker = 'w1') => dispatchAutomations(h.rt(db), createPostgresWorkQueue({ db, ownerId: worker, tenantId: 'default' }), silent, worker);
const NO_LIMITS = { maxAmountPerExecution: null, maxAmountPerPeriod: null, maxOccurrencesPerPeriod: null, cooldownMinutes: 0, maxSlippageBps: null };
const rule = (root: ConditionNode, patch: Record<string, unknown> = {}, every = 15) => ({ version: 1, kind: 'PRICE_TRIGGER', name: 'Dip with yield', timezone: 'Europe/Lisbon', expression: expression(root, every), action: null, limits: NO_LIMITS, expiresAt: null, ...patch });
const swap = { action: { kind: 'ROUTE', asset: 'WETH', side: 'BUY', network: 'base-sepolia', amount: '100', slippageBps: 50 }, limits: { ...NO_LIMITS, maxAmountPerExecution: '100' } };
const row = (ruleId: string) => t.db.query<{ definition: Record<string, unknown>; trigger_state: Record<string, unknown>; last_outcome: string; last_observation: Record<string, unknown> | null; version: string }>(
  'SELECT definition, trigger_state, last_outcome, last_observation, version FROM automation_rules WHERE rule_id = $1', [ruleId]).then(r => r.rows[0]!);
const occurrences = (ruleId: string) => t.db.query<{ occurrence_id: string; trigger_key: string; state: string; kind: string; observation: Record<string, unknown> }>(
  'SELECT occurrence_id, trigger_key, state, kind, observation FROM automation_occurrences WHERE rule_id = $1 ORDER BY created_at', [ruleId]).then(r => r.rows);
const outcomes = (ruleId: string) => t.db.query<{ outcome: string }>('SELECT outcome FROM automation_evaluations WHERE rule_id = $1 ORDER BY evaluation_id', [ruleId]).then(r => r.rows.map(e => e.outcome));
const refusal = (work: Promise<unknown>) => work.then(() => 'NO_REFUSAL', (e: Error) => e.message);
/** ETH below $3,000 and (Aave USDC at or above 4%, or a balance over 1,000 USDC). */
const DIP = all('r', price('eth', 'ETH', 'LT', '3000'), any('o', apy('rate', 'GTE', '4'), balance('usdc', 'GT', '1000')));
function start(options: Parameters<typeof automationHarness>[1] = {}, offered = METRICS) {
  const conditions = scriptedConditions(offered), h = automationHarness(t.db, { conditions: conditions.observer, ...options });
  /** One check, fifteen minutes after the previous one unless said otherwise, on a new runtime each time: nothing a process holds matters. */
  const check = async (readings: Readonly<Record<string, string | null>>, minutes = 15) => {
    h.advance(minutes * MIN);
    for (const [id, value] of Object.entries(readings)) if (value === null) conditions.fail(id); else conditions.set(id, value);
    await dispatch(h);
  };
  return { h, conditions, check, service: h.service() };
}

describe('an expression rule from creation to its proposal', () => {
  it('is stored beside a null condition, returns its first reading, and proposes once per crossing with its evidence', async () => {
    const { h, conditions, check, service } = start();
    conditions.set('eth', '3100'); conditions.set('rate', '3.2'); conditions.set('usdc', '1500');
    const created = await service.create(OWNER_A, rule(DIP, swap));
    expect(created).toMatchObject({ kind: 'PRICE_TRIGGER', condition: null, armed: null, lastOutcome: null, expression: expression(DIP), action: { amount: '100', outputAsset: 'WETH' },
      report: { truth: 'FALSE', leaves: [{ id: 'eth', truth: 'FALSE', value: '3100', private: false }, { id: 'rate', truth: 'FALSE', value: '3.2' }, { id: 'usdc', truth: 'TRUE', value: '1500', private: true }] } });
    expect(created.expressionText!.EN).toBe('the ETH price is below $3,000 and (the APY of Aave V3 USDC on Base is at or above 4% or your wallet balance of USDC (0x83…2913) on Base is above 1,000 USDC)');
    expect((await row(created.ruleId)).definition).toEqual({ schedule: null, condition: null, watch: null, expression: expression(DIP), limits: swap.limits });
    // The first reading decided nothing: the rule arms at its first check.
    expect(await outcomes(created.ruleId)).toEqual(['AUTOMATION_CREATED']);

    await dispatch(h);
    await check({ eth: '3050' }); await check({ eth: '2950' }); await check({ eth: '2900' }); await check({ eth: '3200' }); await check({ eth: '2999.99' });
    expect(await outcomes(created.ruleId)).toEqual(['AUTOMATION_CREATED', 'ARMED', 'CONDITION_NOT_MET', 'TRIGGERED', 'CONDITION_STILL_MET', 'REARMED', 'TRIGGERED']);
    const found = await occurrences(created.ruleId);
    expect(found.map(o => [o.trigger_key, o.kind, o.state])).toEqual([['price:1', 'PRICE', 'PENDING_OWNER'], ['price:2', 'PRICE', 'PENDING_OWNER']]);
    expect(found[0]!.observation).toMatchObject({ kind: 'EXPRESSION', truth: 'TRUE', leaves: [{ id: 'eth', metric: 'PRICE', truth: 'TRUE', value: '2950', source: 'FIXTURE' }, { id: 'rate', truth: 'FALSE', value: '3.2' }, { id: 'usdc', truth: 'TRUE', value: '1500' }] });
    // Every comparison was read once per evaluation, for the rule's own owner.
    expect(conditions.calls.every(call => call.owner === OWNER_A.address && call.ids.join() === 'eth,rate,usdc')).toBe(true);

    // Independent evidence and notification queries should share one round trip on the overview's critical path.
    let editing = false, overlap = false;
    const db: Database = { ...t.db, query: async <R extends Record<string, unknown>>(sql: string, values?: readonly unknown[], timeout?: number) => {
      if (sql.includes('max(e.at) AS at')) {
        editing = true;
        try { return await t.db.query<R>(sql, values, timeout); } finally { editing = false; }
      }
      if (sql.includes('FROM automation_notifications n')) overlap = editing;
      return t.db.query<R>(sql, values, timeout);
    } };
    const overview = await h.service(db).overview(OWNER_A), view = overview.rules[0]!;
    expect(overlap).toBe(true);
    expect(h.lines.map(line => JSON.parse(line))).toContainEqual({ event: 'automation.overview_read', kind: 'EDITS', duration_ms: expect.any(Number) });
    expect(view).toMatchObject({ lastOutcome: 'TRIGGERED', armed: false, report: { truth: 'TRUE', asOf: h.now().toISOString() }, lastObservation: null, nextEvaluationAt: '2026-10-08T11:30:00.000Z' });
    expect(overview.pending[0]).toMatchObject({ observations: [], report: { truth: 'TRUE' } });
    expect(overview.capabilities.conditionMetrics).toEqual([...METRICS]);
    const history = await service.history(OWNER_A, created.ruleId);
    expect(history.entries.find(e => e.outcome === 'REARMED')).toMatchObject({ observation: null, report: { truth: 'FALSE', leaves: [{ value: '3200' }, {}, {}] }, detail: { nodes: { r: 'FALSE', eth: 'FALSE' } } });
    // Another owner sees nothing of it.
    expect((await h.service().overview(OWNER_B)).rules).toEqual([]);
    expect(await refusal(h.service().history(OWNER_B, created.ruleId))).toBe('AUTOMATION_NOT_FOUND');
  });

  it('an unknown reading changes nothing: it does not fire, rearm or use up the crossing', async () => {
    const { h, check, service, conditions } = start();
    conditions.set('eth', '3100'); conditions.set('rate', '5'); conditions.fail('usdc', 'POSITION_NOT_FOUND');
    const { ruleId } = await service.create(OWNER_A, rule(DIP));
    await dispatch(h);
    const armed = (await row(ruleId)).trigger_state;
    expect(armed).toMatchObject({ armed: true, epoch: 1 });
    await check({ eth: null }); await check({ eth: null }); await check({ eth: '2900', rate: null });
    expect(await row(ruleId)).toMatchObject({ last_outcome: 'CONDITION_UNKNOWN', trigger_state: armed, last_observation: { truth: 'UNKNOWN', leaves: [{ truth: 'TRUE' }, { truth: 'UNKNOWN', code: 'PRICE_SOURCE_TIMEOUT', value: null }, { code: 'POSITION_NOT_FOUND' }] } });
    expect(await occurrences(ruleId)).toEqual([]);
    // Recorded once, not at every check.
    expect(await outcomes(ruleId)).toEqual(['AUTOMATION_CREATED', 'ARMED', 'CONDITION_UNKNOWN']);
    // The crossing is still there when the value is read again.
    await check({ rate: '5' });
    expect((await occurrences(ruleId)).map(o => o.trigger_key)).toEqual(['price:1']);
    // Fired, then unknown, then still met: no second proposal; unknown is not "stopped being met".
    await check({ eth: null }); await check({ eth: '2900' });
    expect((await occurrences(ruleId))).toHaveLength(1);
    // A part that settles the whole does not wait for the unread one: FALSE AND UNKNOWN is FALSE.
    await check({ eth: '3300', rate: null });
    expect((await row(ruleId)).last_outcome).toBe('REARMED');
    const { rules } = await service.overview(OWNER_A), text = explainRuleStatus(rules[0]!, (await service.history(OWNER_A, ruleId)).entries, [], 'EN').text;
    expect(text).toContain('FloFi could not read a value the condition needs, so nothing changed and nothing was proposed. Read: The ETH price: The price could not be read;');
  });

  it('competing evaluators and a retried work item make one proposal', async () => {
    const { h, check, conditions, service } = start();
    conditions.set('eth', '3100'); conditions.set('rate', '5'); conditions.set('usdc', '0');
    const { ruleId } = await service.create(OWNER_A, rule(DIP));
    await dispatch(h);
    h.advance(15 * MIN); conditions.set('eth', '2900');
    const rt = h.rt(t.open(4)), deps = { store: rt.store, price: rt.price, conditions: conditions.observer, log: rt.log, now: rt.now, newId: newAutomationId };
    const results = await Promise.all(Array.from({ length: 8 }, () => evaluateRule(deps, ruleId)));
    expect(results.filter(r => r.kind === 'COMMITTED')).toHaveLength(1);
    expect(await evaluateRule(deps, ruleId)).toEqual({ kind: 'SKIPPED', reason: 'NOT_DUE' });
    expect((await occurrences(ruleId)).map(o => o.trigger_key)).toEqual(['price:1']);
    // A worker that died after reading and before the commit left nothing behind: the next one reads and decides again.
    await check({ eth: '3100' });
    h.advance(15 * MIN); conditions.set('eth', '2900');
    await expect(evaluateRule({ ...deps, store: { ...rt.store, evaluate: async () => { throw new Error('connection lost'); } } }, ruleId)).rejects.toThrow('connection lost');
    await dispatch(h, t.db, 'w2');
    expect((await occurrences(ruleId)).map(o => o.trigger_key)).toEqual(['price:1', 'price:2']);
  });

  it('a cooldown and a limit use up the crossing, exactly like a price rule', async () => {
    const { h, check, conditions, service } = start();
    conditions.set('eth', '3100'); conditions.set('rate', '5'); conditions.set('usdc', '0');
    const cooling = await service.create(OWNER_A, rule(DIP, { limits: { ...NO_LIMITS, cooldownMinutes: 60 } }));
    const limited = await service.create(OWNER_A, rule(DIP, { name: 'Once a day', limits: { ...NO_LIMITS, maxOccurrencesPerPeriod: { count: 1, period: 'DAY' } } }));
    await dispatch(h);
    for (const eth of ['2900', '3100', '2900', '2900', '2900', '3100', '2900']) await check({ eth });
    expect(await outcomes(cooling.ruleId)).toEqual(['AUTOMATION_CREATED', 'ARMED', 'TRIGGERED', 'REARMED', 'COOLDOWN', 'CONDITION_STILL_MET', 'REARMED', 'TRIGGERED']);
    expect(await outcomes(limited.ruleId)).toEqual(['AUTOMATION_CREATED', 'ARMED', 'TRIGGERED', 'REARMED', 'LIMIT_BLOCKED', 'CONDITION_STILL_MET', 'REARMED', 'LIMIT_BLOCKED']);
    expect([(await occurrences(cooling.ruleId)).length, (await occurrences(limited.ruleId)).length]).toEqual([2, 1]);
  });
});

describe('an action on an asset the condition does not compare', () => {
  it('keeps the exact token it buys, and a crossing waits while its official swap catalog cannot be read', async () => {
    official.available = true; resetNetworkCatalogs();
    const { h, check, conditions, service } = start({ mainnetNetworks: ['base'] }), token = { network: 'base', mint: '0xcbb7c0000ab88b473b1f5afd9ef808440eed33bf', decimals: 8, symbol: 'cbBTC' };
    conditions.set('eth', '3100'); conditions.set('rate', '5');
    const root = all('r', price('eth', 'ETH', 'LT', '3000'), held('s', 15, apy('rate', 'GT', '4')));
    const created = await service.create(OWNER_A, rule(root, { action: { kind: 'ROUTE', asset: 'TOKEN', token, side: 'BUY', network: 'base', amount: '10', slippageBps: 50 }, limits: { ...NO_LIMITS, maxAmountPerExecution: '10' } }));
    expect(created).toMatchObject({ condition: null, action: { network: 'base', inputAsset: 'USDC', outputAsset: 'cbBTC', side: 'BUY', token } });
    await dispatch(h); await check({});
    resetNetworkCatalogs(); official.available = false;
    const armed = (await row(created.ruleId)).trigger_state;
    await check({ eth: '2900' });
    // Met, but nothing could be prepared from a stale registration: the trigger is as it was and only the clock went on.
    expect(await row(created.ruleId)).toMatchObject({ last_outcome: 'ASSET_CATALOG_UNAVAILABLE', trigger_state: { ...armed, clocks: { version: 1, nodes: { s: { seen: h.now().getTime() } } } }, last_observation: { truth: 'TRUE' } });
    expect(await occurrences(created.ruleId)).toEqual([]);
    official.available = true;
    await check({});
    expect((await occurrences(created.ruleId)).map(o => [o.trigger_key, o.state])).toEqual([['price:1', 'PENDING_OWNER']]);
    expect((await service.overview(OWNER_A)).pending[0]).toMatchObject({ action: { outputAsset: 'cbBTC', token } });
  });
});

describe('a condition that must hold at every check', () => {
  const LOW = held('s', 30, price('eth', 'ETH', 'LT', '3000'));
  it('fires after the whole time across worker restarts, and downtime is not proof', async () => {
    const { h, check, conditions, service } = start();
    conditions.set('eth', '2900');
    const { ruleId } = await service.create(OWNER_A, rule(LOW));
    await dispatch(h);
    await check({}); // 15 minutes
    expect((await row(ruleId)).trigger_state).toMatchObject({ armed: true, clocks: { version: 1, nodes: { s: { since: Date.parse('2026-10-08T10:00:00Z'), seen: Date.parse('2026-10-08T10:15:00Z') } } } });
    expect((await service.overview(OWNER_A)).rules[0]!.report).toMatchObject({ truth: 'FALSE', sustained: [{ id: 's', minutes: 30, since: '2026-10-08T10:00:00.000Z' }] });
    expect(await occurrences(ruleId)).toEqual([]);
    await check({});
    expect((await occurrences(ruleId)).map(o => o.trigger_key)).toEqual(['price:1']);
    // Three hours without a worker, still below: nobody saw it hold, and nobody saw it clear. No second proposal.
    await check({}, 180); await check({}); await check({}); await check({});
    expect(await outcomes(ruleId)).toEqual(['AUTOMATION_CREATED', 'ARMED', 'CONDITION_NOT_MET', 'TRIGGERED', 'CONDITION_UNKNOWN', 'CONDITION_STILL_MET']);
    expect(await occurrences(ruleId)).toHaveLength(1);
    // One check above clears it; below again it needs its whole time.
    await check({ eth: '3100' }); await check({ eth: '2900' }); await check({});
    expect(await occurrences(ruleId)).toHaveLength(1);
    await check({});
    expect((await occurrences(ruleId)).map(o => o.trigger_key)).toEqual(['price:1', 'price:2']);
  });
  it('a resume after it fired waits for a new crossing: staying true through the pause is not one', async () => {
    const { h, check, conditions, service } = start(); conditions.set('eth', '2900');
    const created = await service.create(OWNER_A, rule(LOW)); await dispatch(h); await check({}); await check({}); expect(await occurrences(created.ruleId)).toHaveLength(1);
    const paused = await service.setState(OWNER_A, created.ruleId, created.version, 'PAUSE'); await service.setState(OWNER_A, created.ruleId, paused.version, 'RESUME'); await dispatch(h);
    for (let checks = 0; checks < 4; checks++) await check({}); expect(await occurrences(created.ruleId)).toHaveLength(1); expect(await row(created.ruleId)).toMatchObject({ last_outcome: 'CONDITION_STILL_MET' });
    await check({ eth: '3100' }); await check({ eth: '2900' }); await check({}); await check({}); expect((await occurrences(created.ruleId)).map(o => o.trigger_key)).toEqual(['price:1', 'price:2']);
  });
  it('"unless it held for two hours" proposes nothing until that is known', async () => {
    const { h, check, conditions, service } = start(); conditions.set('eth', '3100'); conditions.set('rate', '6');
    const created = await service.create(OWNER_A, rule(all('r', price('eth', 'ETH', 'LT', '3000'), { op: 'NOT', id: 'no', node: held('s', 120, apy('rate', 'GT', '5')) }))); await dispatch(h);
    await check({ eth: '2900' }); expect(await occurrences(created.ruleId)).toEqual([]); expect(await row(created.ruleId)).toMatchObject({ last_outcome: 'CONDITION_UNKNOWN' });
    // Seen at 4%, it did not hold: known, and the price is still below.
    await check({ rate: '4' }); expect(await occurrences(created.ruleId)).toHaveLength(1);
  });
  it('a pause starts the time again, and nothing is read or proposed while it lasts', async () => {
    const { h, check, conditions, service } = start();
    conditions.set('eth', '2900');
    const created = await service.create(OWNER_A, rule(LOW));
    await dispatch(h); await check({});
    const paused = await service.setState(OWNER_A, created.ruleId, created.version, 'PAUSE'), reads = conditions.calls.length;
    await check({}); await check({});
    expect([conditions.calls.length, (await occurrences(created.ruleId)).length]).toEqual([reads, 0]);
    await service.setState(OWNER_A, created.ruleId, paused.version, 'RESUME');
    await dispatch(h);
    // It held for 45 minutes on the clock, but this version of the rule watched it for none of them.
    expect(await row(created.ruleId)).toMatchObject({ last_outcome: 'ARMED', trigger_state: { clocks: { version: 3, nodes: { s: { since: h.now().getTime() } } } } });
    await check({}); expect(await occurrences(created.ruleId)).toHaveLength(0);
    await check({}); expect(await occurrences(created.ruleId)).toHaveLength(1);
  });
});

describe('the owner opens a proposal', () => {
  const wallet = (owner: Owner) => ({ namespace: owner.namespace, address: owner.address }), secretOf = (url: string) => decodeURIComponent(new URL(url).hash.slice(1));
  async function triggered(root: ConditionNode = DIP) {
    const s = start();
    s.conditions.set('eth', '3100'); s.conditions.set('rate', '5'); s.conditions.set('usdc', '0');
    const created = await s.service.create(OWNER_A, rule(root, swap));
    await dispatch(s.h); await s.check({ eth: '2900' });
    for (let i = 0; i < 3 && !(await occurrences(created.ruleId)).length; i++) await s.check({});
    const [occurrence] = await occurrences(created.ruleId);
    return { ...s, ruleId: created.ruleId, occurrenceId: occurrence!.occurrence_id };
  }
  const handoffs = () => t.db.query<{ status: string }>('SELECT status FROM mcp_handoffs ORDER BY created_at').then(r => r.rows.map(h => h.status));
  it('reads the condition again: met prepares the review, not met and unknown refuse and leave no usable link', async () => {
    const { h, conditions, service, occurrenceId } = await triggered();
    const reads = conditions.calls.length, opened = await service.open(OWNER_A, occurrenceId);
    expect(conditions.calls.length).toBe(reads + 1);
    expect(opened.approvalUrl).toContain('/approve#');
    // The price recovered: opening again withdraws the earlier link and prepares nothing.
    conditions.set('eth', '3400');
    expect(await refusal(service.open(OWNER_A, occurrenceId))).toBe('CONDITION_NO_LONGER_MET');
    expect(await handoffs()).toEqual(['REVOKED']);
    expect(await refusal(claimApproval(h.surface(), secretOf(opened.approvalUrl), [wallet(OWNER_A)], false, h.now()))).toBe('HANDOFF_REVOKED');
    conditions.fail('eth');
    expect(await refusal(service.open(OWNER_A, occurrenceId))).toBe('CONDITION_UNKNOWN');
    expect(await handoffs()).toEqual(['REVOKED']);
    // Nothing about the proposal or the trigger moved: met again, it opens.
    conditions.set('eth', '2800');
    await service.open(OWNER_A, occurrenceId);
    expect(await handoffs()).toEqual(['REVOKED', 'PENDING']);
    expect(h.lines.filter(line => line.includes('open_refused')).map(line => JSON.parse(line).code)).toEqual(['CONDITION_NO_LONGER_MET', 'CONDITION_UNKNOWN']);
  });
  it('a sustained condition counts the clocks its checks left, and without them nobody knows', async () => {
    const { h, service, occurrenceId, ruleId } = await triggered(held('s', 30, price('eth', 'ETH', 'LT', '3000')));
    h.advance(5 * MIN);
    expect((await service.open(OWNER_A, occurrenceId)).approvalUrl).toContain('/approve#');
    // The state its owner left behind by pausing and resuming: the same condition, never watched under this version.
    const before = (await row(ruleId)).trigger_state;
    const paused = await service.setState(OWNER_A, ruleId, 1, 'PAUSE');
    expect(await refusal(service.open(OWNER_A, occurrenceId))).toBe('AUTOMATION_PAUSED');
    await service.setState(OWNER_A, ruleId, paused.version, 'RESUME');
    expect(await refusal(service.open(OWNER_A, occurrenceId))).toBe('CONDITION_UNKNOWN');
    expect((await row(ruleId)).trigger_state).toEqual({ ...before, armed: null });
  });
  it('a rule without an expression opens as before, whatever its price does now', async () => {
    const { h, service, conditions } = start();
    h.prices.set('ETH', '3100', h.now());
    const plain = await service.create(OWNER_A, ethDip());
    await dispatch(h); h.advance(15 * MIN); h.prices.set('ETH', '2900', h.now()); await dispatch(h);
    h.prices.set('ETH', '5000', h.now());
    const [occurrence] = await occurrences(plain.ruleId);
    expect((await service.open(OWNER_A, occurrence!.occurrence_id)).approvalUrl).toContain('/approve#');
    expect(conditions.calls).toEqual([]);
    // And its row, view and history carry nothing new.
    expect(Object.keys((await row(plain.ruleId)).definition).sort()).toEqual(['condition', 'limits', 'schedule', 'watch']);
    expect(Object.keys((await row(plain.ruleId)).trigger_state).sort()).toEqual(['armed', 'cooldownUntil', 'epoch', 'lastTriggeredAt']);
    const history = await service.history(OWNER_A, plain.ruleId);
    for (const view of [history.rule, ...history.entries, ...history.occurrences]) expect(Object.keys(view).filter(key => /expression|report/.test(key))).toEqual([]);
  });
});

describe('what is refused before it is saved', () => {
  it('a metric nobody can read here, another wallet\'s network, an asset without a source and a comparison no source will answer', async () => {
    const { service, conditions } = start({}, METRICS.filter(metric => metric !== 'TVL' && metric !== 'IN_RANGE'));
    for (const [id, value] of [['eth', '3100'], ['rate', '5'], ['usdc', '0']] as const) conditions.set(id, value);
    const create = (root: ConditionNode, owner = OWNER_A) => refusal(service.create(owner, rule(root)));
    const tvl: Predicate = { ...apy('t', 'LT', '1000'), metric: 'TVL' } as Predicate;
    expect(await create(all('r', price('eth', 'ETH', 'LT', '3000'), tvl))).toBe('CONDITION_METRIC_UNAVAILABLE');
    expect(await create({ ...balance('usdc', 'GT', '1'), subject: { network: 'solana', address: null, symbol: 'SOL', decimals: 9 } } as Predicate)).toBe('CONDITION_WALLET_NETWORK_MISMATCH');
    expect(await create({ ...price('eth', 'ETH', 'LT', '1'), comparison: 'LTE', subject: { asset: 'USDC' } } as Predicate)).toBe('PRICE_ASSET_NOT_OBSERVABLE');
    conditions.fail('rate', 'YIELD_MARKET_NOT_FOUND');
    expect(await create(DIP)).toBe('YIELD_MARKET_NOT_FOUND');
    expect(await create(all('r', price('eth', 'ETH', 'LT', '0'), apy('rate', 'GT', '1')))).toBe('CONDITION_THRESHOLD_INVALID');
    expect((await t.db.query('SELECT count(*)::int AS n FROM automation_rules')).rows[0]!.n).toBe(0);
    // A lending receipt is not a wallet balance, whatever the wallet holds.
    conditions.set('rate', '5'); conditions.fail('usdc', 'HOLDING_IS_POSITION');
    expect(await create(DIP)).toBe('HOLDING_IS_POSITION');
    // No check would ever fall inside this window: once a day is midnight in UTC, one in the morning in Lisbon.
    conditions.set('usdc', '0');
    const window = { op: 'DURING', id: 'w', weekdays: [1, 2, 3, 4, 5], from: '09:00', to: '17:00' } as const;
    expect(await refusal(service.create(OWNER_A, rule(all('r', price('eth', 'ETH', 'LT', '3000'), window), {}, 1_440)))).toBe('CONDITION_WINDOW_NEVER_CHECKED');
    expect((await t.db.query('SELECT count(*)::int AS n FROM automation_rules')).rows[0]!.n).toBe(0);
    // A source that failed for now does not refuse: the rule waits as unknown.
    conditions.fail('rate', 'YIELD_SOURCE_UNAVAILABLE');
    expect(await service.create(OWNER_A, rule(DIP))).toMatchObject({ report: { truth: 'FALSE', leaves: [{ value: '3100' }, { code: 'YIELD_SOURCE_UNAVAILABLE', value: null }, {}] } });
  });
  it('a deployment without an observer saves none, and evaluates a stored one as unknown', async () => {
    const { h, service, conditions } = start();
    conditions.set('eth', '3100'); conditions.set('rate', '5'); conditions.set('usdc', '0');
    const { ruleId } = await service.create(OWNER_A, rule(DIP)), rt = h.rt();
    await evaluateRule({ store: rt.store, price: rt.price, log: rt.log, now: rt.now, newId: newAutomationId }, ruleId);
    expect(await row(ruleId)).toMatchObject({ last_outcome: 'CONDITION_UNKNOWN', trigger_state: { armed: null }, last_observation: { leaves: [{ code: 'CONDITION_SOURCE_OFF' }, {}, {}] } });
    await evaluateRule({ store: rt.store, price: rt.price, log: rt.log, now: () => new Date(rt.now().getTime() + 15 * MIN), newId: newAutomationId,
      conditions: { metrics: () => new Set(METRICS), observe: async () => { throw new Error('https://key@host'); } } }, ruleId);
    expect((await row(ruleId)).last_observation).toMatchObject({ leaves: [{ code: 'READING_FAILED' }, {}, {}] });
  });
  it('a preview reads the same and saves nothing; first readings are bounded per owner', async () => {
    const { h, service, conditions } = start();
    conditions.set('eth', '2900'); conditions.set('rate', '5'); conditions.set('usdc', '0');
    const preview = await runAutomationOperation(service, OWNER_A, 'preview', [rule(DIP, swap)]);
    expect(preview).toMatchObject({ expression: expression(DIP), condition: null, checkEveryMinutes: 15, report: { truth: 'TRUE' }, action: { outputAsset: 'WETH', amount: '100' }, text: { PT: expect.stringContaining('o preço de ETH está abaixo de $3.000 e (') } });
    // One price comparison previews with its value, though it will be stored as the single condition it is.
    expect(await service.preview(OWNER_A, rule(price('eth', 'ETH', 'LT', '3000')))).toMatchObject({ condition: { type: 'PRICE_BELOW', threshold: '3000' }, report: { truth: 'TRUE', leaves: [{ value: '2900' }] } });
    expect(await refusal(service.preview(OWNER_A, { version: 1, kind: 'DAILY_WATCH', name: 'x', schedule: { frequency: 'DAILY', weekday: null, time: '09:00', timezone: 'UTC' }, watch: { assets: ['ETH'] }, expiresAt: null }))).toBe('AUTOMATION_PREVIEW_UNSUPPORTED');
    expect((await t.db.query('SELECT count(*)::int AS n FROM automation_rules')).rows[0]!.n).toBe(0);
    for (let i = 0; i < 58; i++) await service.preview(OWNER_A, rule(DIP));
    expect(await refusal(service.preview(OWNER_A, rule(DIP)))).toBe('AUTOMATION_PRICE_CHECK_LIMITED');
    expect(await service.preview(OWNER_B, rule(DIP))).toMatchObject({ report: { truth: 'TRUE' } });
    h.advance(60 * MIN);
    expect(await service.preview(OWNER_A, rule(DIP))).toMatchObject({ report: { truth: 'TRUE' } });
  });
  it('a saved workflow that trades another asset than the one compared keeps the expression; the old condition still refuses it', async () => {
    const { h, service, conditions } = start(), workflows = createSavedWorkflowStore(t.db, 'default', OWNER_A);
    const workflow = validateSavedWorkflow(editorReducer(initialEditor(), { type: 'ADD_TESTNET_SWAP', direction: 'USDC_TO_WETH', amount: '50', slippage: '50',
      source: 'CANVAS', baseRevision: 0 }, createBaseSepoliaReviewContext()).workflow);
    await workflows.save({ workflow, name: 'Buy', expectedVersion: 0 });
    conditions.set('btc', '90000'); conditions.set('eth', '3100'); h.prices.set('ETH', '3100', h.now());
    const saved = { action: { kind: 'SAVED_WORKFLOW', workflowId: workflow.workflowId } };
    expect(await service.create(OWNER_A, rule(price('btc', 'BTC', 'LT', '80000'), saved))).toMatchObject({ condition: null, expression: { root: { id: 'btc' } }, source: { workflowId: workflow.workflowId } });
    expect(await service.create(OWNER_A, rule(price('eth', 'ETH', 'LT', '3000'), saved))).toMatchObject({ condition: { type: 'PRICE_BELOW', asset: 'ETH' }, source: { workflowId: workflow.workflowId } });
    expect(await refusal(service.create(OWNER_A, ethDip({ ...saved, condition: { type: 'PRICE_BELOW', asset: 'BTC', threshold: '80000', checkEveryMinutes: 15 } })))).toBe('AUTOMATION_ACTION_ASSET_MISMATCH');
  });
  it('one price comparison saved as an expression is the rule the old form makes', async () => {
    const { h, service } = start();
    h.prices.set('ETH', '3100', h.now());
    const { expression: sent, ...rest } = rule(price('a', 'ETH', 'LT', '3000'), swap), asExpression = await service.create(OWNER_A, { ...rest, expression: sent });
    const asCondition = await service.create(OWNER_A, { ...rest, condition: { type: 'PRICE_BELOW', asset: 'ETH', threshold: '3000', checkEveryMinutes: 15 } });
    expect((await row(asExpression.ruleId)).definition).toEqual((await row(asCondition.ruleId)).definition);
    expect(asExpression).not.toHaveProperty('expression');
    await dispatch(h); h.advance(15 * MIN); h.prices.set('ETH', '2900', h.now()); await dispatch(h);
    expect([(await occurrences(asExpression.ruleId))[0]!.observation, (await occurrences(asExpression.ruleId)).length]).toEqual([(await occurrences(asCondition.ruleId))[0]!.observation, 1]);
  });
});

describe('stored rows', () => {
  it('the largest expression, its clocks and its evidence fit every column', async () => {
    const { h, conditions, service } = start({ tokens: { id: 'fixture', maxAgeMs: 1, observe: async () => new Map() } });
    for (const p of METRICS) conditions.set(p, '-1');
    const long = read(`-${'9'.repeat(18)}.${'1'.repeat(30)}`, undefined, 'X'.repeat(41));
    const { ruleId } = await service.create(OWNER_A, rule(LARGEST.root, { name: 'x'.repeat(80) }, 1_440), 'p'.repeat(256)), rt = h.rt();
    const deps = { store: rt.store, price: rt.price, log: rt.log, now: rt.now, newId: newAutomationId, conditions: { metrics: () => new Set(METRICS), observe: async ({ predicates }: { predicates: readonly Predicate[] }) => new Map(predicates.map(p => [p.id, long])) } };
    expect(await evaluateRule(deps, ruleId)).toMatchObject({ kind: 'COMMITTED' });
    h.advance(24 * 60 * MIN);
    // Every comparison TRUE: seven clocks run at once.
    const high = { ...long, value: '999999999999999999' } as typeof long;
    expect(await evaluateRule({ ...deps, conditions: { ...deps.conditions, observe: async ({ predicates }) => new Map(predicates.map(p => [p.id, high])) } }, ruleId)).toMatchObject({ kind: 'COMMITTED' });
    const sizes = (await t.db.query<Record<string, number>>(`SELECT octet_length(definition::text) AS definition, octet_length(trigger_state::text) AS state, octet_length(last_observation::text) AS observation,
      (SELECT max(octet_length(detail::text)) FROM automation_evaluations e WHERE e.rule_id = r.rule_id) AS detail FROM automation_rules r WHERE rule_id = $1`, [ruleId])).rows[0]!;
    expect(sizes.definition).toBeGreaterThan(4_000); expect(sizes.definition).toBeLessThanOrEqual(8_192);
    expect(sizes.state).toBeLessThanOrEqual(1_024); expect(sizes.observation).toBeLessThanOrEqual(4_096); expect(sizes.detail).toBeLessThanOrEqual(1_024);
  });
  it('an expression this version cannot read is never evaluated and breaks nobody\'s page', async () => {
    const { h, conditions, service, check } = start();
    conditions.set('eth', '3100'); conditions.set('rate', '5'); conditions.set('usdc', '0');
    const { ruleId } = await service.create(OWNER_A, rule(DIP)), other = await service.create(OWNER_A, rule(DIP, { name: 'Other' }));
    // A definition is immutable, so the row a newer version would have written is inserted as such.
    await t.db.query(`INSERT INTO automation_rules (tenant_id, rule_id, owner_namespace, owner_account, display_name, kind, state, definition, timezone, next_evaluation_at)
      SELECT tenant_id, 'aut_' || repeat('a', 26), owner_namespace, owner_account, 'Newer', kind, state, jsonb_set(definition, '{expression,version}', '2'), timezone, next_evaluation_at FROM automation_rules WHERE rule_id = $1`, [ruleId]);
    const newer = 'aut_' + 'a'.repeat(26), reads = conditions.calls.length;
    await dispatch(h); await check({ eth: '2900' });
    expect(await row(newer)).toMatchObject({ last_outcome: 'CONDITION_UNSUPPORTED', last_observation: null, trigger_state: { armed: null, epoch: 0 } });
    expect(await outcomes(newer)).toEqual(['CONDITION_UNSUPPORTED']);
    expect(conditions.calls.length - reads).toBe(4);
    const view = (await service.overview(OWNER_A)).rules.find(r => r.ruleId === newer)!;
    expect(view).toMatchObject({ expression: null, condition: null });
    expect(ruleSummary(view, 'EN')).toContain('This condition needs a newer version of FloFi');
    expect(await occurrences(other.ruleId)).toHaveLength(1);
  });
  it('logs and notifications carry no figure of the owner\'s wallet', async () => {
    const { h, conditions, service, check } = start();
    conditions.set('eth', '3100'); conditions.set('rate', '3'); conditions.set('usdc', '987654.321');
    const { ruleId } = await service.create(OWNER_A, rule(DIP, swap));
    await dispatch(h); await check({ eth: '2950.5' });
    const occurrence = (await h.store.listOccurrences(OWNER_A, { ruleId, limit: 1 }, h.now()))[0]!, stored = (await h.store.ruleById(ruleId))!;
    expect(notificationReply('EN', stored, occurrence).text.split('\n')).toEqual(['FloFi automation “Dip with yield”: your condition is met.',
      'Condition: the ETH price is below $3,000 and (the APY of Aave V3 USDC on Base is at or above 4% or your wallet balance of USDC (0x83…2913) on Base is above 1,000 USDC)',
      '• The ETH price: $2,950.50', '• The APY of Aave V3 USDC on Base: 3%', '• Your wallet balance of USDC (0x83…2913) on Base: read in your wallet, shown only in FloFi',
      'Wallet: EVM 0xa1a1…a1a1 · Network: Base Sepolia', 'Prepare 100 USDC → WETH on Base Sepolia?', 'Nothing is authorized: open FloFi, run a fresh simulation, review the Strategy Manifest and sign with your own wallet.']);
    expect(notificationReply('PT', stored, occurrence).text).toContain('• O preço de ETH: $2.950,50\n• O APY de Aave V3 USDC na Base: 3%\n• Seu saldo na carteira de USDC (0x83…2913) na Base: lido na sua carteira, mostrado só no FloFi');
    const log = h.lines.join('\n');
    expect(log).toContain('"predicates":3,"unread":0');
    for (const secret of ['987654', '2950', OWNER_A.address, 'aave-v3']) expect(log, secret).not.toContain(secret);
    const view = (await service.overview(OWNER_A)).rules[0]!, history = await service.history(OWNER_A, ruleId);
    for (const language of ['EN', 'PT'] as const) for (const text of [ruleSummary(view, language), explainRuleStatus(view, history.entries, history.occurrences, language).text]) expect(text).not.toMatch(/987|654/);
  });
});

/** Last: the optional migration 0048 changes the schema of this disposable database. */
describe('editing an expression in place (migration 0048)', () => {
  it('replaces the condition, arms again, forgets the clocks, and marks older evidence', async () => {
    const { h, conditions, service, check } = start();
    await t.db.query(await readFile(new URL('../../../../packages/cloud-runtime/optional-migrations/0048_automation_edits.sql', import.meta.url), 'utf8'));
    conditions.set('eth', '2900'); conditions.set('rate', '5');
    const created = await service.create(OWNER_A, rule(held('s', 30, price('eth', 'ETH', 'LT', '3000'))));
    await dispatch(h); await check({}); await check({});
    expect(await occurrences(created.ruleId)).toHaveLength(1);
    const next = all('r', not('n', price('eth', 'ETH', 'GTE', '2500')), apy('rate', 'GT', '4')), current = (await service.overview(OWNER_A)).rules[0]!;
    h.advance(MIN);
    const edited = await service.edit(OWNER_A, created.ruleId, current.version, rule(next), true);
    expect(edited).toMatchObject({ version: current.version + 1, armed: null, expression: expression(next), report: { truth: 'FALSE', leaves: [{ value: '2900' }, { value: '5' }] } });
    // The proposal of the old condition is gone, and its evidence no longer names today's comparisons.
    expect((await occurrences(created.ruleId)).map(o => o.state)).toEqual(['EXPIRED']);
    const history = await service.history(OWNER_A, created.ruleId);
    expect(history.entries.filter(e => e.report).every(e => e.report!.earlier === true)).toBe(true);
    expect(explainRuleStatus(history.rule, history.entries, history.occurrences, 'EN').text).not.toContain('AUTOMATION_EDITED');
    await dispatch(h);
    expect(await row(created.ruleId)).toMatchObject({ last_outcome: 'ARMED', trigger_state: { armed: true } });
    expect((await row(created.ruleId)).trigger_state).not.toHaveProperty('clocks');
    await check({ eth: '2400' });
    expect((await occurrences(created.ruleId)).map(o => o.state)).toEqual(['EXPIRED', 'PENDING_OWNER']);
    // A new name is not a crossing: the condition held before and after it, and only its clock started again.
    const root = held('s', 30, price('eth', 'ETH', 'LT', '3000')), low = await service.edit(OWNER_A, created.ruleId, edited.version, rule(root), true);
    await dispatch(h); await check({}); await check({});
    expect((await occurrences(created.ruleId)).filter(o => o.state === 'PENDING_OWNER')).toHaveLength(1);
    const proposals = (await occurrences(created.ruleId)).length;
    expect(await service.edit(OWNER_A, created.ruleId, low.version, rule(root, { name: 'Renamed' }), true)).toMatchObject({ name: 'Renamed', armed: false, report: { truth: 'FALSE' } });
    await check({});
    expect((await row(created.ruleId)).last_outcome).toBe('CONDITION_UNKNOWN');
    await check({}); await check({});
    expect(await row(created.ruleId)).toMatchObject({ last_outcome: 'CONDITION_STILL_MET', trigger_state: { armed: false } });
    expect(await occurrences(created.ruleId)).toHaveLength(proposals);
    // The evidence of the same condition is still its own: a new name does not make it older than the rule.
    expect((await service.overview(OWNER_A)).pending.map(o => o.report!.earlier)).toEqual([undefined]);
    // A single condition and an expression are the same kind of rule: one can become the other.
    const plain = await service.edit(OWNER_A, created.ruleId, low.version + 1, { ...ethDip({ name: 'Dip with yield', action: null, limits: NO_LIMITS }) }, true);
    expect(plain).toMatchObject({ condition: { type: 'PRICE_BELOW' } });
    expect(plain).not.toHaveProperty('expression');
  });
  it('a renamed rule whose next check cannot be read makes no second proposal, and its first one is not refused as over', async () => {
    const { h, conditions, service, check } = start(), root = held('s', 30, price('eth', 'ETH', 'LT', '3000'));
    conditions.set('eth', '3100');
    const { ruleId } = await service.create(OWNER_A, rule(root, swap));
    await dispatch(h);
    for (let i = 0; i < 4; i++) await check({ eth: '2900' });
    const [first] = await occurrences(ruleId), { version } = (await service.overview(OWNER_A)).rules[0]!;
    await service.edit(OWNER_A, ruleId, version, rule(root, { ...swap, name: 'Renamed' }), true);
    // ETH never leaves 2,900. This version of the rule has read nothing yet, and what it could not read is no proof either way.
    await check({ eth: null });
    expect((await row(ruleId)).trigger_state).toMatchObject({ armed: false, epoch: 1, clocks: { version: version + 1, nodes: {}, unproven: ['s'] } });
    conditions.set('eth', '2900');
    expect(await refusal(service.open(OWNER_A, first!.occurrence_id))).toBe('CONDITION_UNKNOWN');
    for (let i = 0; i < 4; i++) await check({ eth: '2900' });
    expect(await row(ruleId)).toMatchObject({ last_outcome: 'CONDITION_STILL_MET', trigger_state: { armed: false, epoch: 1 } });
    expect((await row(ruleId)).trigger_state.clocks).not.toHaveProperty('unproven');
    expect((await occurrences(ruleId)).map(o => [o.trigger_key, o.state])).toEqual([['price:1', 'PENDING_OWNER']]);
    expect((await service.open(OWNER_A, first!.occurrence_id)).approvalUrl).toContain('/approve#');
  });
  it('the overview and the history both say which evidence is older than the condition', async () => {
    const { h, conditions, service, check } = start(), of = (asset: 'ETH' | 'BTC', below: string) => all('g', price('a', asset, 'LT', below), price('b', 'SOL', 'GT', '1'));
    conditions.set('a', '3100'); conditions.set('b', '150');
    const { ruleId } = await service.create(OWNER_A, rule(of('ETH', '3000')));
    await dispatch(h); await check({ a: '2950' });
    const earlier = async () => { const overview = await service.overview(OWNER_A), history = await service.history(OWNER_A, ruleId); return [overview, history].map(view => ('recent' in view ? [...view.pending, ...view.recent] : view.occurrences).map(o => o.report!.earlier ?? false)); };
    expect(await earlier()).toEqual([[false], [false]]);
    h.advance(MIN); conditions.set('a', '70000');
    await service.edit(OWNER_A, ruleId, (await service.overview(OWNER_A)).rules[0]!.version, rule(of('BTC', '60000')), true);
    // The leaf keeps its id and its metric, and is about another asset: $2,950 is never shown as the BTC price.
    expect(await earlier()).toEqual([[true], [true]]);
    const { rules, recent } = await service.overview(OWNER_A);
    expect(observedLines(rules[0]!.expression!, recent[0]!.report!, 'EN')).toEqual([]);
    // Another owner's edits are nobody else's.
    expect([(await h.store.lastEdits(OWNER_A)).size, (await h.store.lastEdits(OWNER_B)).size, (await h.store.lastEdits(OWNER_B, ruleId)).size]).toEqual([1, 0, 0]);
  });
});
