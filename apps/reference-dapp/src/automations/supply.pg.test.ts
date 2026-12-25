// SPDX-License-Identifier: AGPL-3.0-only
/**
 * KAN-114 on a disposable loopback PostgreSQL: a recurring Aave V3 deposit through the schedule, worker, occurrences and approval model every automation already uses, with the real shared
 * platform and an engine runtime with no execution path. The reserve's state is scripted (evidence MOCKED); nothing is simulated, signed or sent.
 *
 *   100 USDC every Friday at 14:30 UTC on Base → one occurrence per slot, whoever evaluates it → the owner opens it → a handoff only the owner's wallet claims → FloFi's own ADD_SUPPLY command,
 *   credited to that same wallet → applied → the occurrence completes.
 */
import { readFile } from 'node:fs/promises';
import { createLogger, createPostgresWorkQueue, createWorker } from '@defi-workflow-engine/cloud-runtime';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestDatabase, type TestDatabase } from '../../../../packages/cloud-runtime/test/pg-harness.ts';
import { aaveYieldId, type YieldMarket, type YieldReadPort } from '../domain/yield-market.ts';
import { composeStrategy } from '../engine/strategy-engine';
import { applyApproval, claimApproval, PlatformRefusal, type WalletRef } from '../platform/index.ts';
import { automationHarness, ORIGIN, OWNER_A, OWNER_B, weeklyDca, type Harness } from './automation.test-harness.ts';
import { dispatchAutomations } from './dispatch.ts';
import { evaluateRule } from './evaluator.ts';
import type { Owner } from './store.ts';
import { supplyReserve, type ReserveReader, type ReserveState } from './supply.ts';
import { automationWorkerParts } from './worker.ts';

let t: TestDatabase;
beforeAll(async () => { t = await createTestDatabase(); });
afterAll(async () => { await t?.drop(); });
beforeEach(async () => { await t.db.query('TRUNCATE automation_notifications, automation_evaluations, automation_occurrences, automation_rules, work_items, saved_workflows, mcp_handoffs, mcp_rate_limits CASCADE'); });

const silent = createLogger({ service: 'test', sink: () => undefined });
const dispatch = (h: Harness, worker = 'w', db = t.db) => dispatchAutomations(h.rt(db), createPostgresWorkQueue({ db, ownerId: worker, tenantId: 'default' }), silent, worker);
const wallet = (owner: Owner): WalletRef => ({ namespace: owner.namespace, address: owner.address });
const secretOf = (url: string) => decodeURIComponent(new URL(url).hash.slice(1));
const refusal = async (work: Promise<unknown>) => { try { await work; return 'NO_REFUSAL'; } catch (e) { return e instanceof PlatformRefusal || e instanceof Error ? e.message : String(e); } };
const SOLANA_OWNER: Owner = { namespace: 'solana', address: '9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM' };
const occurrences = (ruleId: string) => t.db.query<{ trigger_key: string; state: string; kind: string; spend_asset: string | null; spend_amount: string | null; strategy: unknown }>(
  'SELECT trigger_key, state, kind, spend_asset, spend_amount::text, strategy FROM automation_occurrences WHERE rule_id = $1 ORDER BY created_at', [ruleId]).then(r => r.rows);
const handoffs = () => t.db.query<{ status: string; strategy: unknown }>('SELECT status, strategy FROM mcp_handoffs ORDER BY created_at').then(r => r.rows);
const outcomes = async (h: Harness, ruleId: string) => (await h.service().history(OWNER_A, ruleId)).entries.map(entry => entry.outcome);

const deposit = (patch: Record<string, unknown> = {}, action: Record<string, unknown> = {}) => weeklyDca({ name: 'Friday deposit', schedule: { frequency: 'WEEKLY', weekday: 5, time: '14:30', timezone: 'UTC' },
  action: { kind: 'SUPPLY', protocol: 'AAVE_V3', network: 'base', asset: 'USDC', amount: '100', ...action },
  limits: { maxAmountPerExecution: '100', maxAmountPerPeriod: null, maxOccurrencesPerPeriod: null, cooldownMinutes: 0, maxSlippageBps: null }, ...patch });
/** The reserve as a test says it is, and what was asked. */
const reserve = (state: ReserveState = { state: 'OPEN' }) => { const asked: string[] = [], held = { state }; return { asked, set: (next: ReserveState) => { held.state = next; }, read: async ({ network, asset }: { readonly network: string; readonly asset: string }) => { asked.push(`${network}:${asset}`); return held.state; } }; };
const MAINNETS = ['base', 'ethereum', 'arbitrum-one'];
const harness = (state = reserve()) => ({ state, h: automationHarness(t.db, { mainnetNetworks: MAINNETS, reserves: state.read }) });
const SPEC = { version: 1, action: 'supply', network: 'base', asset: 'USDC', amount: '100', beneficiary: OWNER_A.address };
// 2026-10-08 (the harness's start) is a Thursday: the first slot is the next day.
const FRIDAY = '2026-10-09T14:30:20Z';

describe('KAN-114 a recurring Aave V3 deposit', () => {
  it('100 USDC every Friday at 14:30 UTC on Base: one occurrence and one approval, credited to the owner, signed by nobody but them', async () => {
    const { h } = harness(), rule = await h.service().create(OWNER_A, deposit());
    expect(rule).toMatchObject({ kind: 'SCHEDULED_DCA', executionMode: 'CONFIRM_EACH_TIME', nextEvaluationAt: '2026-10-09T14:30:00.000Z', schedule: { frequency: 'WEEKLY', weekday: 5, time: '14:30' }, timezone: 'UTC',
      action: { protocol: 'AAVE_V3', network: 'base', networkLabel: 'Base', inputAsset: 'USDC', amount: '100', slippageBps: null, side: null, fundsClass: 'REAL_FUNDS' } });
    // Stored with the tables as they are: no migration, and the wallet credited is the rule's own owner.
    expect((await t.db.query('SELECT kind, execution_mode, action_strategy, definition FROM automation_rules WHERE rule_id = $1', [rule.ruleId])).rows[0]).toMatchObject({ kind: 'SCHEDULED_DCA', execution_mode: 'CONFIRM_EACH_TIME', action_strategy: SPEC,
      definition: { condition: null, watch: null, schedule: { frequency: 'WEEKLY', weekday: 5, time: '14:30', timezone: 'UTC' } } });
    h.set('2026-10-09T14:29:50Z'); await dispatch(h);
    expect(await occurrences(rule.ruleId)).toEqual([]);

    h.set(FRIDAY);
    await Promise.all([dispatch(h, 'one', t.open(3)), dispatch(h, 'two', t.open(3)), dispatch(h, 'three', t.open(3))]);
    await dispatch(h);
    expect(await occurrences(rule.ruleId)).toEqual([{ trigger_key: 'slot:2026-10-09T14:30', state: 'PENDING_OWNER', kind: 'SCHEDULE', spend_asset: 'USDC', spend_amount: '100.000000000000000000', strategy: SPEC }]);
    expect(await handoffs()).toEqual([]);

    const [occurrence] = (await h.service().overview(OWNER_A)).pending, opened = await h.service().open(OWNER_A, occurrence!.occurrenceId);
    expect(await handoffs()).toEqual([{ status: 'PENDING', strategy: SPEC }]);
    const surface = h.surface(), secret = secretOf(opened.approvalUrl);
    expect(await refusal(claimApproval(surface, secret, [wallet(OWNER_B)], false, h.now()))).toBe('AUTOMATION_OWNER_MISMATCH');
    const claimed = await claimApproval(surface, secret, [wallet(OWNER_A)], false, h.now());
    expect(claimed.command).toMatchObject({ type: 'ADD_SUPPLY', input: { network: 'Base', asset: 'USDC', amount: '100', beneficiary: OWNER_A.address } });
    expect(claimed.view.automationOwner).toBe(OWNER_A.address);
    const canonical = composeStrategy(SPEC), elsewhere = composeStrategy({ ...SPEC, beneficiary: OWNER_B.address });
    if (!canonical.ok || !elsewhere.ok) throw new Error('NOT_COMPOSED');
    expect(await refusal(applyApproval(surface, secret, [wallet(OWNER_A)], elsewhere.workflow, h.now()))).toBe('HANDOFF_WORKFLOW_MISMATCH');
    expect((await applyApproval(surface, secret, [wallet(OWNER_A)], canonical.workflow, h.now())).status).toBe('APPLIED');
    await dispatch(h); await dispatch(h);
    const history = await h.service().history(OWNER_A, rule.ruleId);
    expect(history.occurrences).toHaveLength(1);
    expect(history.occurrences[0]).toMatchObject({ state: 'COMPLETED', outcome: 'APPROVAL_APPLIED', action: { protocol: 'AAVE_V3', inputAsset: 'USDC', amount: '100' } });
    expect(history.entries.find(entry => entry.outcome === 'TRIGGERED')?.detail).toEqual({ action: 'Deposit 100 USDC in Aave V3 on Base' });
    // The next Friday is another slot, and so another proposal.
    h.set('2026-10-16T14:31:00Z'); await dispatch(h);
    expect((await occurrences(rule.ruleId)).map(o => o.trigger_key)).toEqual(['slot:2026-10-09T14:30', 'slot:2026-10-16T14:30']);
  });

  it('its hours are on the clock it names: 14:30 in Lisbon is 13:30 UTC in summer time and 14:30 in winter', async () => {
    const { h } = harness(), rule = await h.service().create(OWNER_A, deposit({ schedule: { frequency: 'WEEKLY', weekday: 5, time: '14:30', timezone: 'Europe/Lisbon' } }));
    expect(rule.nextEvaluationAt).toBe('2026-10-09T13:30:00.000Z');
    h.set('2026-10-26T00:00:00Z');
    expect((await h.service().create(OWNER_A, deposit({ name: 'Winter', schedule: { frequency: 'WEEKLY', weekday: 5, time: '14:30', timezone: 'Europe/Lisbon' } }))).nextEvaluationAt).toBe('2026-10-30T14:30:00.000Z');
    expect((await h.service().create(OWNER_A, deposit({ name: 'Daily', schedule: { frequency: 'DAILY', weekday: null, time: '14:30', timezone: 'UTC' } }))).nextEvaluationAt).toBe('2026-10-26T14:30:00.000Z');
  });

  it('what is not exactly an Aave deposit of the owner is refused: another wallet kind, network, reserve, amount, or a credited account the client names', async () => {
    const { h } = harness(), create = (input: unknown, owner: Owner = OWNER_A) => refusal(h.service().create(owner, input));
    expect(await create(deposit(), SOLANA_OWNER)).toBe('AUTOMATION_WALLET_NAMESPACE_MISMATCH');
    for (const network of ['base-sepolia', 'ethereum-sepolia', 'robinhood', 'solana', 'polygon']) expect(await create(deposit({}, { network }))).toBe('AUTOMATION_INPUT_INVALID');
    for (const asset of ['ETH', 'BRS', 'usdc', '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913']) expect(await create(deposit({}, { asset }))).toBe('AUTOMATION_SUPPLY_ASSET_UNSUPPORTED');
    // A reserve of one market is not one of another.
    expect(await create(deposit({}, { asset: 'ARB' }))).toBe('AUTOMATION_SUPPLY_ASSET_UNSUPPORTED');
    expect(await create(deposit({}, { amount: '0' }))).toBe('AUTOMATION_AMOUNT_INVALID');
    expect(await create(deposit({}, { amount: '1.0000001' }))).toBe('SUPPLY_AMOUNT_INVALID');
    expect(await create(deposit({}, { beneficiary: OWNER_B.address }))).toBe('AUTOMATION_INPUT_INVALID');
    expect(await create(deposit({}, { protocol: 'KAMINO' }))).toBe('AUTOMATION_INPUT_INVALID');
    for (const kind of ['BORROW', 'REPAY', 'WITHDRAW']) expect(await create(deposit({}, { kind }))).toBe('AUTOMATION_INPUT_INVALID');
    expect(await create(deposit({ limits: { maxAmountPerExecution: '100', maxAmountPerPeriod: null, maxOccurrencesPerPeriod: null, cooldownMinutes: 0, maxSlippageBps: 50 } }))).toBe('AUTOMATION_LIMITS_INVALID');
    expect(await create(deposit({ limits: { maxAmountPerExecution: '99', maxAmountPerPeriod: null, maxOccurrencesPerPeriod: null, cooldownMinutes: 0, maxSlippageBps: null } }))).toBe('LIMIT_AMOUNT_PER_EXECUTION');
    expect(await refusal(automationHarness(t.db, { mainnetNetworks: ['ethereum'], reserves: reserve().read }).service().create(OWNER_A, deposit()))).toBe('MAINNET_HANDOFF_DISABLED_BY_POLICY');
    expect((await t.db.query('SELECT count(*)::int AS n FROM automation_rules')).rows[0]!.n).toBe(0);
  });

  it('is offered per market, with the registry\'s own reserves, to an EVM wallet only', async () => {
    const h = automationHarness(t.db, { mainnetNetworks: ['base'], reserves: reserve().read }), { supplies } = (await h.service().overview(OWNER_A)).capabilities;
    expect(supplies!.map(({ network, networkLabel, executable, reason }) => ({ network, networkLabel, executable, reason }))).toEqual(expect.arrayContaining([{ network: 'base', networkLabel: 'Base', executable: true, reason: null },
      { network: 'ethereum', networkLabel: 'Ethereum', executable: false, reason: 'MAINNET_HANDOFF_DISABLED_BY_POLICY' }, { network: 'arbitrum-one', networkLabel: 'Arbitrum One', executable: false, reason: 'MAINNET_HANDOFF_DISABLED_BY_POLICY' }]));
    expect(supplies).toHaveLength(3); expect(supplies!.find(({ network }) => network === 'base')!.assets).toEqual(expect.arrayContaining(['USDC', 'WETH', 'cbBTC']));
    expect((await h.service().overview(SOLANA_OWNER)).capabilities.supplies!.map(({ reason }) => reason)).toEqual(['AUTOMATION_WALLET_NAMESPACE_MISMATCH', 'AUTOMATION_WALLET_NAMESPACE_MISMATCH', 'AUTOMATION_WALLET_NAMESPACE_MISMATCH']);
  });

  it('a limit is counted in the asset deposited, and blocks the slot that would pass it', async () => {
    const { h } = harness(), rule = await h.service().create(OWNER_A, deposit({ limits: { maxAmountPerExecution: '100', maxAmountPerPeriod: { amount: '150', period: 'MONTH' }, maxOccurrencesPerPeriod: null, cooldownMinutes: 0, maxSlippageBps: null } }));
    for (const at of [FRIDAY, '2026-10-16T14:30:20Z']) {
      h.set(at); await dispatch(h);
      const [open] = (await h.service().overview(OWNER_A)).pending;
      if (open) await h.service().open(OWNER_A, open.occurrenceId);
    }
    expect((await occurrences(rule.ruleId)).map(o => o.trigger_key)).toEqual(['slot:2026-10-09T14:30']);
    expect((await h.service().history(OWNER_A, rule.ruleId)).entries.find(entry => entry.outcome === 'LIMIT_BLOCKED')?.detail).toEqual({ code: 'LIMIT_PERIOD_AMOUNT' });
  });
  it('a limit counts a deposit that a worker of the earlier release recorded without its amount', async () => {
    const { h } = harness(), rule = await h.service().create(OWNER_A, deposit({ limits: { maxAmountPerExecution: '100', maxAmountPerPeriod: { amount: '150', period: 'MONTH' }, maxOccurrencesPerPeriod: null, cooldownMinutes: 0, maxSlippageBps: null } }));
    h.set(FRIDAY); await dispatch(h); await h.service().open(OWNER_A, (await h.service().overview(OWNER_A)).pending[0]!.occurrenceId);
    // The row cannot be changed after it is written: this is what that worker would have written.
    await t.db.query('ALTER TABLE automation_occurrences DISABLE TRIGGER USER'); await t.db.query('UPDATE automation_occurrences SET spend_asset = NULL, spend_amount = NULL WHERE rule_id = $1', [rule.ruleId]); await t.db.query('ALTER TABLE automation_occurrences ENABLE TRIGGER USER');
    h.set('2026-10-16T14:30:20Z'); await dispatch(h);
    expect((await occurrences(rule.ruleId)).map(o => o.trigger_key)).toEqual(['slot:2026-10-09T14:30']);
    expect((await h.service().history(OWNER_A, rule.ruleId)).entries.find(entry => entry.outcome === 'LIMIT_BLOCKED')?.detail).toEqual({ code: 'LIMIT_PERIOD_AMOUNT' });
  });
});

describe('KAN-114 ending or changing one', () => {
  it('paused, archived or dismissed: no proposal, and an approval that was open stops working', async () => {
    const { h } = harness(), service = h.service(), rule = await service.create(OWNER_A, deposit()), paused = await service.setState(OWNER_A, rule.ruleId, rule.version, 'PAUSE');
    h.set(FRIDAY); await dispatch(h);
    expect(await occurrences(rule.ruleId)).toEqual([]);
    const resumed = await service.setState(OWNER_A, rule.ruleId, paused.version, 'RESUME');
    expect(resumed.nextEvaluationAt).toBe('2026-10-16T14:30:00.000Z');
    h.set('2026-10-16T14:30:20Z'); await dispatch(h);
    const [first] = (await service.overview(OWNER_A)).pending, link = await service.open(OWNER_A, first!.occurrenceId);
    expect((await service.dismiss(OWNER_A, first!.occurrenceId)).state).toBe('DISMISSED');
    expect(await refusal(claimApproval(h.surface(), secretOf(link.approvalUrl), [wallet(OWNER_A)], false, h.now()))).toBe('HANDOFF_REVOKED');
    expect(await refusal(service.open(OWNER_A, first!.occurrenceId))).toBe('AUTOMATION_OCCURRENCE_DISMISSED');
    // A slot that was answered is not proposed again.
    await dispatch(h); h.advance(60_000); await dispatch(h);
    expect((await occurrences(rule.ruleId)).map(o => [o.trigger_key, o.state])).toEqual([['slot:2026-10-16T14:30', 'DISMISSED']]);
    h.set('2026-10-23T14:30:20Z'); await dispatch(h);
    const [second] = (await service.overview(OWNER_A)).pending, open = await service.open(OWNER_A, second!.occurrenceId);
    expect((await service.setState(OWNER_A, rule.ruleId, resumed.version, 'ARCHIVE')).state).toBe('ARCHIVED');
    expect(await refusal(claimApproval(h.surface(), secretOf(open.approvalUrl), [wallet(OWNER_A)], false, h.now()))).toMatch(/^(?:HANDOFF_REVOKED|AUTOMATION_)/);
    h.set('2026-10-30T14:30:20Z'); await dispatch(h);
    expect(await occurrences(rule.ruleId)).toHaveLength(2);
  });

  it('a new day or time is a new rule with the same deposit, and the old one ends', async () => {
    const { h } = harness(), service = h.service(), rule = await service.create(OWNER_A, deposit());
    const { created, archived } = await service.replace(OWNER_A, rule.ruleId, rule.version, { schedule: { frequency: 'WEEKLY', weekday: 1, time: '09:00' } });
    expect(created).toMatchObject({ schedule: { weekday: 1, time: '09:00' }, nextEvaluationAt: '2026-10-12T09:00:00.000Z', action: { protocol: 'AAVE_V3', network: 'base', inputAsset: 'USDC', amount: '100' } }); expect(archived.state).toBe('ARCHIVED');
    h.set(FRIDAY); await dispatch(h); h.set('2026-10-12T09:00:20Z'); await dispatch(h);
    expect(await occurrences(rule.ruleId)).toEqual([]); expect(await occurrences(created.ruleId)).toMatchObject([{ trigger_key: 'slot:2026-10-12T09:00', strategy: SPEC }]);
  });
  it('accepting it again keeps exactly the same deposit, ends the open proposal and its link, and is refused while its reserve is closed', async () => {
    const { h, state } = harness(), service = h.service(), rule = await service.create(OWNER_A, deposit()); h.set(FRIDAY); await dispatch(h);
    const link = await service.open(OWNER_A, (await service.overview(OWNER_A)).pending[0]!.occurrenceId);
    state.set({ state: 'CLOSED', code: 'RESERVE_PAUSED' }); expect(await refusal(service.rebind(OWNER_A, rule.ruleId, rule.version))).toBe('RESERVE_PAUSED'); expect((await service.overview(OWNER_A)).pending).toHaveLength(1);
    state.set({ state: 'OPEN' }); const rebound = await service.rebind(OWNER_A, rule.ruleId, rule.version);
    expect(rebound).toMatchObject({ version: rule.version + 1, action: rule.action, attention: null }); expect((await service.overview(OWNER_A)).pending).toEqual([]);
    expect(await refusal(claimApproval(h.surface(), secretOf(link.approvalUrl), [wallet(OWNER_A)], false, h.now()))).toMatch(/^(?:HANDOFF_REVOKED|AUTOMATION_)/);
    h.set('2026-10-16T14:30:20Z'); await dispatch(h); expect((await occurrences(rule.ruleId)).at(-1)).toMatchObject({ trigger_key: 'slot:2026-10-16T14:30', state: 'PENDING_OWNER', strategy: SPEC });
  });
  it.each(['PAUSE', 'ARCHIVE'] as const)('%s while the reserve is being read: what was read is about a rule that no longer runs, and proposes nothing', async action => {
    let during: (() => Promise<unknown>) | null = null; const read: ReserveReader = async () => { const work = during; during = null; await work?.(); return { state: 'OPEN' }; };
    const h = automationHarness(t.db, { mainnetNetworks: MAINNETS, reserves: read }), rule = await h.service().create(OWNER_A, deposit());
    h.set(FRIDAY); during = () => h.service().setState(OWNER_A, rule.ruleId, rule.version, action); await dispatch(h); await dispatch(h);
    expect(during).toBeNull(); expect(await occurrences(rule.ruleId)).toEqual([]); expect((await h.service().history(OWNER_A, rule.ruleId)).rule.state).toBe(action === 'PAUSE' ? 'PAUSED' : 'ARCHIVED');
  });
  it.each(['UNREAD', 'OPEN'] as const)('two workers on one slot, one that could not read it and one that found it open (%s answers first): one proposal', async first => {
    const h = automationHarness(t.db, { mainnetNetworks: MAINNETS, reserves: async () => ({ state: 'OPEN' }) }), rule = await h.service().create(OWNER_A, deposit()), gates: Record<string, () => void> = {}; h.set(FRIDAY);
    const evaluate = (state: 'UNREAD' | 'OPEN', held = true) => evaluateRule({ store: h.store, price: h.prices.source, log: h.log, now: h.now, newId: kind => `${kind}_${'abcdefghijklmnopqrstuvwxyz'.slice(state === 'OPEN' ? 0 : 1).padEnd(26, 'a')}`, tokens: null,
      reserves: async () => { if (held) await new Promise<void>(open => { gates[state] = open; }); return { state }; } }, rule.ruleId);
    const second = first === 'OPEN' ? 'UNREAD' : 'OPEN', work = { UNREAD: evaluate('UNREAD'), OPEN: evaluate('OPEN') };
    await expect.poll(() => Object.keys(gates).sort()).toEqual(['OPEN', 'UNREAD']); gates[first]!(); await work[first]; gates[second]!(); await work[second];
    h.set('2026-10-09T14:35:10Z'); await evaluate('OPEN', false); await evaluate('UNREAD', false);
    expect(await occurrences(rule.ruleId)).toMatchObject([{ trigger_key: 'slot:2026-10-09T14:30', state: 'PENDING_OWNER' }]); expect((await h.service().history(OWNER_A, rule.ruleId)).rule).toMatchObject({ lastOutcome: 'TRIGGERED', nextEvaluationAt: '2026-10-16T14:30:00.000Z' });
  });
});

describe('KAN-114 the reserve as it is now', () => {
  it.each(['RESERVE_FROZEN', 'RESERVE_PAUSED', 'RESERVE_INACTIVE', 'SUPPLY_CAP_REACHED'] as const)('%s: refused at creation, and a slot that finds it so proposes nothing and says why', async code => {
    const { h, state } = harness(reserve({ state: 'CLOSED', code }));
    expect(await refusal(h.service().create(OWNER_A, deposit()))).toBe(code);
    state.set({ state: 'OPEN' });
    const rule = await h.service().create(OWNER_A, deposit());
    state.set({ state: 'CLOSED', code }); h.set(FRIDAY); await dispatch(h); h.advance(10 * 60_000); await dispatch(h);
    expect(await occurrences(rule.ruleId)).toEqual([]); expect(await handoffs()).toEqual([]);
    const view = await h.service().history(OWNER_A, rule.ruleId);
    expect(view.rule).toMatchObject({ state: 'ACTIVE', lastOutcome: code, attention: null, nextEvaluationAt: '2026-10-16T14:30:00.000Z' }); expect(view.entries.filter(entry => entry.outcome === code)).toHaveLength(1);
    // The next one finds it open again.
    state.set({ state: 'OPEN' }); h.set('2026-10-16T14:30:20Z'); await dispatch(h);
    expect((await occurrences(rule.ruleId)).map(o => o.trigger_key)).toEqual(['slot:2026-10-16T14:30']);
  });

  it('a state that could not be read proves nothing: the rule is saved, the slot waits, and it is proposed once when the read answers', async () => {
    const { h, state } = harness(reserve({ state: 'UNREAD' })), rule = await h.service().create(OWNER_A, deposit());
    h.set(FRIDAY); await dispatch(h); await dispatch(h);
    expect(await occurrences(rule.ruleId)).toEqual([]);
    expect((await h.service().history(OWNER_A, rule.ruleId)).rule).toMatchObject({ lastOutcome: 'RESERVE_NOT_READ', nextEvaluationAt: '2026-10-09T14:35:00.000Z' });
    h.set('2026-10-09T14:35:10Z'); await dispatch(h);
    state.set({ state: 'OPEN' }); h.set('2026-10-09T14:40:10Z'); await dispatch(h); await dispatch(h);
    expect(await occurrences(rule.ruleId)).toMatchObject([{ trigger_key: 'slot:2026-10-09T14:30', state: 'PENDING_OWNER' }]);
    // Recorded once, however often it was tried.
    expect((await outcomes(h, rule.ruleId)).filter(outcome => outcome === 'RESERVE_NOT_READ')).toHaveLength(1);
  });

  it('a slot whose state was never read ends as missed, not in silence', async () => {
    const { h } = harness(reserve({ state: 'UNREAD' })), rule = await h.service().create(OWNER_A, deposit());
    h.set(FRIDAY); await dispatch(h); h.set('2026-10-09T21:00:00Z'); await dispatch(h);
    expect(await occurrences(rule.ruleId)).toEqual([]); // FloFi was there the whole time, so it never says that it was unavailable.
    const found = await outcomes(h, rule.ruleId); expect(found).toEqual(expect.arrayContaining(['RESERVE_NOT_READ', 'MISSED_RESERVE_NOT_READ'])); expect(found).not.toContain('MISSED'); expect((await h.service().history(OWNER_A, rule.ruleId)).rule.lastOutcome).toBe('MISSED_RESERVE_NOT_READ');
    // A later slot that passes while nothing runs is FloFi's own absence again, also after a pause that no evaluation followed.
    h.set('2026-10-16T21:00:00Z'); await dispatch(h); expect((await h.service().history(OWNER_A, rule.ruleId)).rule.lastOutcome).toBe('MISSED');
  });
  it('an unread slot that a pause ended says nothing of the next one, which FloFi missed by itself', async () => {
    const { h } = harness(reserve({ state: 'UNREAD' })), rule = await h.service().create(OWNER_A, deposit()); h.set(FRIDAY); await dispatch(h);
    const paused = await h.service().setState(OWNER_A, rule.ruleId, rule.version, 'PAUSE'); await h.service().setState(OWNER_A, rule.ruleId, paused.version, 'RESUME');
    h.set('2026-10-16T21:00:00Z'); await dispatch(h); expect((await h.service().history(OWNER_A, rule.ruleId)).rule.lastOutcome).toBe('MISSED');
  });
  it('a network this deployment has switched off is said as that: no proposal, no closed reserve, and the slot goes on if it is switched on in time', async () => {
    const { h, state } = harness(reserve({ state: 'OFF' })), rule = await h.service().create(OWNER_A, deposit());
    h.set(FRIDAY); await dispatch(h); expect(await occurrences(rule.ruleId)).toEqual([]); expect((await h.service().history(OWNER_A, rule.ruleId)).rule).toMatchObject({ lastOutcome: 'RESERVE_NETWORK_OFF', nextEvaluationAt: '2026-10-09T14:35:00.000Z' });
    state.set({ state: 'OPEN' }); h.set('2026-10-09T14:35:10Z'); await dispatch(h); expect(await occurrences(rule.ruleId)).toMatchObject([{ trigger_key: 'slot:2026-10-09T14:30' }]);
    state.set({ state: 'OFF' }); h.set('2026-10-16T14:30:20Z'); await dispatch(h); h.set('2026-10-16T21:00:00Z'); await dispatch(h);
    expect((await h.service().history(OWNER_A, rule.ruleId)).rule.lastOutcome).toBe('MISSED_RESERVE_NETWORK_OFF'); expect(await occurrences(rule.ruleId)).toHaveLength(1);
  });

  it('closed after it was proposed: opening it prepares nothing, and says why', async () => {
    const { h, state } = harness(), rule = await h.service().create(OWNER_A, deposit());
    h.set(FRIDAY); await dispatch(h);
    const [occurrence] = (await h.service().overview(OWNER_A)).pending, before = await h.service().open(OWNER_A, occurrence!.occurrenceId);
    state.set({ state: 'CLOSED', code: 'RESERVE_PAUSED' });
    expect(await refusal(h.service().open(OWNER_A, occurrence!.occurrenceId))).toBe('RESERVE_PAUSED');
    // Nor does the link of a moment ago still work.
    expect(await refusal(claimApproval(h.surface(), secretOf(before.approvalUrl), [wallet(OWNER_A)], false, h.now()))).toBe('HANDOFF_REVOKED');
    // Nobody knows: Simulate reads it again, so the owner goes on.
    state.set({ state: 'UNREAD' });
    expect((await h.service().open(OWNER_A, occurrence!.occurrenceId)).approvalUrl).toContain('/approve#'); expect((await occurrences(rule.ruleId))).toHaveLength(1);
  });

  it('one that a worker of the earlier release proposed without that check is not opened, its earlier link ends, and it can be dismissed', async () => {
    const { h } = harness(), service = h.service(), rule = await service.create(OWNER_A, deposit()); h.set(FRIDAY); await dispatch(h);
    const { occurrenceId } = (await service.overview(OWNER_A)).pending[0]!, before = await service.open(OWNER_A, occurrenceId);
    await t.db.query('ALTER TABLE automation_occurrences DISABLE TRIGGER USER'); await t.db.query('UPDATE automation_occurrences SET spend_asset = NULL, spend_amount = NULL WHERE rule_id = $1', [rule.ruleId]); await t.db.query('ALTER TABLE automation_occurrences ENABLE TRIGGER USER');
    expect(await refusal(service.open(OWNER_A, occurrenceId))).toBe('STRATEGY_STALE'); expect((await handoffs()).map(o => o.status)).toEqual(['REVOKED']);
    expect(await refusal(claimApproval(h.surface(), secretOf(before.approvalUrl), [wallet(OWNER_A)], false, h.now()))).toBe('HANDOFF_REVOKED'); expect((await service.dismiss(OWNER_A, occurrenceId)).state).toBe('DISMISSED');
  });

  it('the Railway worker reads it itself, through the deployment\'s yield port, and needs no approval key for it', async () => {
    const { h } = harness(), rule = await h.service().create(OWNER_A, deposit()), id = aaveYieldId('base', supplyReserve('base', 'USDC')!.asset), asked: string[][] = [];
    let execution: YieldMarket['execution'] = { kind: 'CLOSED_NOW', reason: 'RESERVE_PAUSED' }, depositRoom: string | undefined;
    const yields: YieldReadPort = { byId: async ids => { asked.push([...ids]); return { markets: [{ id, execution, ...depositRoom ? { depositRoom } : {} } as YieldMarket], total: 1, sources: [], observedAt: '' }; }, markets: async () => { throw new Error('UNASKED'); }, history: async () => { throw new Error('UNASKED'); } };
    const parts = automationWorkerParts({ FLOFI_AUTOMATIONS: 'enabled', FLOFI_PUBLIC_ORIGIN: ORIGIN, FLOFI_AUTOMATION_PRICE_SOURCE: 'off' }, t.db, 'default', silent, { now: h.now, yields });
    if ('disabled' in parts) throw new Error(parts.disabled);
    const kinds = Object.keys(parts.handlers), queue = createPostgresWorkQueue({ db: t.db, ownerId: 'railway', tenantId: 'default' }), worker = createWorker({ queue: { ...queue, claim: limit => queue.claim(limit, kinds) }, handlers: parts.handlers, logger: silent, workerId: 'railway', concurrency: 2 });
    const pass = async () => { await parts.sweep(); while (await worker.drainOnce() > 0); };
    h.set(FRIDAY); await pass(); await pass();
    expect(asked).toEqual([[id]]); expect(await occurrences(rule.ruleId)).toEqual([]); expect((await h.service().history(OWNER_A, rule.ruleId)).rule.lastOutcome).toBe('RESERVE_PAUSED');
    execution = { kind: 'EXECUTABLE', action: 'supply', network: 'base', asset: 'USDC', protocol: 'aave-v3', market: null, request: '' };
    // Open, with room for 99.99 USDC under its cap: a deposit of 100 would be refused by Aave, so it is not proposed.
    depositRoom = '99990000'; h.set('2026-10-16T14:30:20Z'); await pass(); await pass(); expect(await occurrences(rule.ruleId)).toEqual([]); expect((await h.service().history(OWNER_A, rule.ruleId)).rule.lastOutcome).toBe('SUPPLY_CAP_EXCEEDED');
    depositRoom = '100000000'; h.set('2026-10-23T14:30:20Z'); await pass(); await pass();
    expect(await occurrences(rule.ruleId)).toMatchObject([{ trigger_key: 'slot:2026-10-23T14:30', state: 'PENDING_OWNER', strategy: SPEC }]); expect(await handoffs()).toEqual([]);
  });

  it('no swap or watch ever asks for it', async () => {
    const { h, state } = harness();
    await h.service().create(OWNER_A, weeklyDca()); h.set('2026-10-12T08:00:30Z'); await dispatch(h);
    expect(state.asked).toEqual([]); expect((await t.db.query('SELECT count(*)::int AS n FROM automation_occurrences')).rows[0]!.n).toBe(1);
  });
});

/** Last: the optional migration 0048 changes the schema of this disposable database. */
describe('KAN-114 editing one in place (migration 0048)', () => {
  it('amount, asset, network and schedule change like a purchase\'s: the open proposal ends, and the next slot proposes the new deposit', async () => {
    await t.db.query(await readFile(new URL('../../../../packages/cloud-runtime/optional-migrations/0048_automation_edits.sql', import.meta.url), 'utf8'));
    const { h } = harness(), service = h.service(), rule = await service.create(OWNER_A, deposit());
    expect(rule.editSupply).toEqual({ kind: 'SUPPLY', protocol: 'AAVE_V3', network: 'base', asset: 'USDC', amount: '100' });
    h.set(FRIDAY); await dispatch(h);
    const edited = await service.edit(OWNER_A, rule.ruleId, rule.version, deposit({ limits: { maxAmountPerExecution: '0.5', maxAmountPerPeriod: null, maxOccurrencesPerPeriod: null, cooldownMinutes: 0, maxSlippageBps: null } }, { network: 'arbitrum-one', asset: 'WETH', amount: '0.5' }), true);
    expect(edited).toMatchObject({ ruleId: rule.ruleId, action: { network: 'arbitrum-one', inputAsset: 'WETH', amount: '0.5' }, editSupply: { network: 'arbitrum-one', asset: 'WETH', amount: '0.5' } });
    expect((await service.overview(OWNER_A)).pending).toEqual([]);
    const moved = await service.editSchedule(OWNER_A, rule.ruleId, edited.version, { schedule: { frequency: 'DAILY', weekday: null, time: '15:00' } }, null);
    expect(moved).toMatchObject({ schedule: { frequency: 'DAILY', time: '15:00' }, action: { protocol: 'AAVE_V3', network: 'arbitrum-one' }, nextEvaluationAt: '2026-10-09T15:00:00.000Z' });
    h.set('2026-10-09T15:00:20Z'); await dispatch(h);
    expect((await occurrences(rule.ruleId)).at(-1)).toMatchObject({ trigger_key: 'slot:2026-10-09T15:00', state: 'PENDING_OWNER', strategy: { ...SPEC, network: 'arbitrum-one', asset: 'WETH', amount: '0.5' } });
  });
  it('a paused reserve keeps nobody from renaming it, muting it or moving its hour: only another deposit is asked about', async () => {
    const { h, state } = harness(), service = h.service(), rule = await service.create(OWNER_A, deposit()); state.set({ state: 'CLOSED', code: 'RESERVE_PAUSED' }); state.asked.length = 0;
    const named = await service.edit(OWNER_A, rule.ruleId, rule.version, deposit({ name: 'Savings' }), true); expect(named.name).toBe('Savings');
    const muted = await service.edit(OWNER_A, rule.ruleId, named.version, deposit({ name: 'Savings' }), false); expect(muted.telegramEnabled).toBe(false);
    const moved = await service.editSchedule(OWNER_A, rule.ruleId, muted.version, { schedule: { frequency: 'WEEKLY', weekday: 5, time: '16:00' } }, null); expect(moved.schedule).toMatchObject({ time: '16:00' }); expect(state.asked).toEqual([]);
    const { created } = await service.replace(OWNER_A, rule.ruleId, moved.version, { schedule: { frequency: 'WEEKLY', weekday: 5, time: '17:00' } }); expect(created.schedule).toMatchObject({ time: '17:00' });
    expect(await refusal(service.edit(OWNER_A, created.ruleId, created.version, deposit({ name: 'Savings', limits: { maxAmountPerExecution: '200', maxAmountPerPeriod: null, maxOccurrencesPerPeriod: null, cooldownMinutes: 0, maxSlippageBps: null } }, { amount: '200' }), true))).toBe('RESERVE_PAUSED');
  });
  it('an edit made while the reserve is being read is what is proposed next, never the deposit that was read about', async () => {
    let during: (() => Promise<unknown>) | null = null; const read: ReserveReader = async () => { const work = during; during = null; await work?.(); return { state: 'OPEN' }; };
    const h = automationHarness(t.db, { mainnetNetworks: MAINNETS, reserves: read }), rule = await h.service().create(OWNER_A, deposit()), half = { maxAmountPerExecution: '50', maxAmountPerPeriod: null, maxOccurrencesPerPeriod: null, cooldownMinutes: 0, maxSlippageBps: null };
    h.set(FRIDAY); during = () => h.service().edit(OWNER_A, rule.ruleId, rule.version, deposit({ limits: half }, { amount: '50' }), true); await dispatch(h); await dispatch(h);
    // The in-flight evaluation of 100 is discarded (EDITED). The slot is still due, so the next pass proposes 50 from a fresh reserve read.
    expect(await occurrences(rule.ruleId)).toMatchObject([{ trigger_key: 'slot:2026-10-09T14:30', strategy: { ...SPEC, amount: '50' } }]);
  });
});
