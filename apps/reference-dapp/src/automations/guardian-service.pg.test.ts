// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-POSITION-GUARDIAN-001 on a disposable loopback PostgreSQL at schema 48: what an owner may save, change, try and prepare. What the wallet holds and what builds a workflow are
 * scripted (evidence MOCKED); nothing here can sign or submit.
 *
 *   saving      what could never work is refused before anything is read or stored; what failed for now is not
 *   editing     a Guardian changes through a Guardian's own edit only, keeps its identity, its type and its account
 *   preparing   the condition is asked again, for one target of the owner's own alert, and the alert stays open; no figure, amount or strategy is ever stored
 */
import { readFile } from 'node:fs/promises';
import { CERTIFIED_FORWARD_MIGRATIONS, createLogger, createPostgresWorkQueue, forwardMigrationSqlUrl, loadMigrations, migrate, type Migration } from '@defi-workflow-engine/cloud-runtime';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestDatabase, type TestDatabase } from '../../../../packages/cloud-runtime/test/pg-harness.ts';
import { guardianAutomation } from '../domain/guardian-view.ts';
import { automationHarness, ethDip, OWNER_A, OWNER_B } from './automation.test-harness.ts';
import { dispatchAutomations } from './dispatch.ts';
import { GUARDIAN_METRICS, guardianPreset, targetMark, type Guardian, type GuardianMetric, type GuardianObserved, type GuardianRecipe, type GuardianScope, type GuardianType } from './guardian.ts';
import { aave, all, BASE_USDC, deposit, held, is, markOf, observed, partial, pool, subject, scriptedGuardians, target, tree, unavailable } from './guardian-evaluator.test-harness.ts';
import { runAutomationOperation } from './operations.ts';
import type { PreparationRefused, PrepareGuardian } from './service.ts';
import { MAX_RULES_PER_OWNER, type Owner } from './store.ts';
import type { PreparedWorkflowView } from './views.ts';

const ACCOUNT = `acct_${'1'.repeat(32)}`, SOLANA: Owner = { namespace: 'solana', address: '9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM' }, silent = createLogger({ service: 'test', sink: () => undefined });
let t: TestDatabase;
beforeAll(async () => {
  t = await createTestDatabase({ migrated: false });
  const certificate = CERTIFIED_FORWARD_MIGRATIONS.find(c => c.base.version === 28)!;
  const forward: Migration[] = await Promise.all(certificate.migrations.map(async m => ({ ...m, sql: await readFile(forwardMigrationSqlUrl(m), 'utf8') })));
  await migrate(t.db, [...(await loadMigrations()).slice(0, 28), ...forward]);
  await t.db.query(`INSERT INTO tenants (tenant_id) VALUES ('default') ON CONFLICT DO NOTHING`);
});
afterAll(async () => { await t?.drop(); });
beforeEach(async () => {
  await t.db.query(`TRUNCATE automation_notifications, automation_evaluations, automation_occurrences, automation_rules, work_items, mcp_rate_limits, mcp_handoffs, flofi_accounts CASCADE`);
  await t.db.query(`INSERT INTO flofi_accounts (tenant_id, account_id) VALUES ('default', $1)`, [ACCOUNT]);
});
const hold = (owner: Owner) => t.db.query(`INSERT INTO flofi_account_wallets (tenant_id, ecosystem, address, account_id, origin, provider, provider_name, export, label)
  VALUES ('default', 'EVM', $1, $2, 'EXTERNAL', 'io.metamask', 'MetaMask', 'NONE', 'MetaMask')`, [owner.address, ACCOUNT]);
const refusal = (work: Promise<unknown>) => work.then(() => 'NO_REFUSAL', (e: Error) => e.message);
const count = async (table: 'automation_rules' | 'automation_occurrences' | 'mcp_handoffs') => Number((await t.db.query<{ n: string }>(`SELECT count(*) AS n FROM ${table}`)).rows[0]!.n);

let id = 0;
const WALLET: GuardianScope = { kind: 'WALLET', networks: [], protocols: [], assets: [] };
const input = (type: GuardianType = 'LENDING', over: Partial<Guardian> = {}, name = 'My loan') => guardianAutomation({ name, timezone: 'America/Sao_Paulo', type, mode: 'NOTIFY', scope: WALLET, recipe: null, ...guardianPreset(type, { aave: true }), cooldownMinutes: 0, ...over },
  `grd_${String.fromCharCode(97 + (id++ % 26)).repeat(26)}`);
const position = ({ network, protocol, positionId, asset }: ReturnType<typeof aave>): GuardianScope => ({ kind: 'POSITION', network, protocol: protocol!, positionId: positionId!, asset });
const AAVE_ETHEREUM = 'aave-v3:ethereum:0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48';
const REPAY: GuardianRecipe = { kind: 'REPAY', target: { metric: 'HEALTH_FACTOR', value: '1.8' } }, MIGRATE: GuardianRecipe = { kind: 'MIGRATE' };
const health = (value: string | null, network = 'base') => target(aave(network), { c1: value });
/** A draft as the preparation answers it, for whatever it was asked. */
const draft = (asked: Parameters<PrepareGuardian>[0]): PreparedWorkflowView => ({ recipe: asked.recipe.kind, owner: asked.owner, network: asked.target.network, command: { kind: 'CREATE' } as never, stage: { step: 1, of: 1 }, steps: [{ EN: 'Repay 120.5 USDC', PT: 'Pagar 120,5 USDC' }], figures: [], limits: [], observedAt: asked.now.toISOString() });
function start(offered: readonly GuardianMetric[] = GUARDIAN_METRICS) {
  const guardians = scriptedGuardians(offered), prepare = vi.fn<PrepareGuardian>(async asked => ({ ok: true, value: draft(asked) })), h = automationHarness(t.db, { guardians: guardians.observer, prepareGuardian: prepare }), service = h.service();
  const check = async (ruleId: string, seen?: GuardianObserved) => { if (seen) guardians.see(seen); h.set((await t.db.query<{ at: Date }>('SELECT next_evaluation_at AS at FROM automation_rules WHERE rule_id = $1', [ruleId])).rows[0]!.at);
    await dispatchAutomations(h.rt(), createPostgresWorkQueue({ db: t.db, ownerId: 'w', tenantId: 'default' }), silent, 'w'); };
  return { h, guardians, prepare, service, check };
}

describe('what may be saved', () => {
  it('what could never work is refused before the wallet is read, and leaves nothing behind', async () => {
    const { guardians, service } = start(), only = start(['IN_RANGE', 'HEALTH_FACTOR']), sent = input();
    const kamino: GuardianScope = { ...WALLET, protocols: ['Kamino Lend'] } as GuardianScope, distance = tree(is('c1', 'LIQUIDATION_DISTANCE', 'LT', '20'));
    const cases: readonly (readonly [string, Owner, unknown])[] = [
      ['CONDITION_WALLET_NETWORK_MISMATCH', OWNER_A, input('LENDING', { scope: { ...WALLET, networks: ['base', 'solana'] } as GuardianScope })],
      ['CONDITION_WALLET_NETWORK_MISMATCH', SOLANA, input('LENDING', { expression: distance, scope: position(aave()) })],
      ['CONDITION_WALLET_NETWORK_MISMATCH', SOLANA, input('STABLECOIN', { scope: { ...WALLET, assets: [BASE_USDC] } as GuardianScope })],
      // Aave alone states a health factor, and there is no Aave on Solana.
      ['POSITION_RISK_NOT_STATED', SOLANA, input()], ['POSITION_RISK_NOT_STATED', OWNER_A, input('LENDING', { scope: kamino })],
      ['GUARDIAN_RECIPE_UNSUPPORTED', SOLANA, input('LENDING', { expression: distance, mode: 'PREPARE', recipe: REPAY })],
      ['GUARDIAN_RECIPE_UNSUPPORTED', OWNER_A, input('LIQUIDITY', { scope: { ...WALLET, protocols: ['Orca Whirlpools'] } as GuardianScope, mode: 'PREPARE', recipe: { kind: 'EXIT' } })],
      ['GUARDIAN_RECIPE_UNSUPPORTED', SOLANA, input('STABLECOIN', { mode: 'PREPARE', recipe: { kind: 'CONVERT', to: { base: BASE_USDC }, slippageBps: 50 } })],
      ['GUARDIAN_RECIPE_UNSUPPORTED', OWNER_A, input('STABLECOIN', { mode: 'PREPARE', scope: { ...WALLET, networks: ['ethereum'] } as GuardianScope, recipe: { kind: 'CONVERT', to: { base: BASE_USDC }, slippageBps: 50 } })],
      // Two minutes a day, and one check a day at another time.
      ['CONDITION_WINDOW_NEVER_CHECKED', OWNER_A, input('LENDING', { expression: tree(all('a', is('c1', 'HEALTH_FACTOR', 'LT', '1.5'), { op: 'DURING', id: 'w', weekdays: [1, 2, 3, 4, 5, 6, 7], from: '09:01', to: '09:03' }), 1_440) })],
      // The identity and the account are the server's to give.
      ['GUARDIAN_INVALID', OWNER_A, { ...sent, guardian: { ...sent.guardian, account: ACCOUNT } }], ['GUARDIAN_INVALID', OWNER_A, { ...sent, guardian: { ...sent.guardian, version: 1 } }],
      ['AUTOMATION_LIMITS_INVALID', OWNER_A, { ...sent, limits: { ...sent.limits, cooldownMinutes: 30 } }], ['AUTOMATION_INPUT_INVALID', OWNER_A, { ...sent, condition: ethDip().condition }],
      ['AUTOMATION_INPUT_INVALID', OWNER_A, { ...sent, action: ethDip().action }],
    ];
    for (const [code, owner, value] of cases) for (const ask of [() => service.create(owner, value), () => service.preview(owner, value)]) expect([code, await refusal(ask())]).toEqual([code, code]);
    expect(await refusal(only.service.create(OWNER_A, input('LIQUIDITY', { expression: tree(is('c1', 'POOL_TVL_USD', 'LT', '1000000')) })))).toBe('CONDITION_METRIC_UNAVAILABLE');
    expect([guardians.calls, only.guardians.calls, await count('automation_rules')]).toEqual([[], [], 0]);
    // A deployment that watches nothing says so instead of saving something nobody will ever check.
    expect(await refusal(automationHarness(t.db).service().create(OWNER_A, sent))).toBe('CONDITION_METRIC_UNAVAILABLE');
  });

  it('one position has to be in the wallet, and to have something to compare with; a whole wallet may hold nothing yet', async () => {
    const { guardians, service } = start(), one = (over: Partial<Guardian> = {}) => input('LENDING', { scope: position(aave()), ...over }), create = async (seen: GuardianObserved, sent = one()) => { guardians.see(seen); return refusal(service.create(OWNER_A, sent)); };
    expect(await create(observed(health('2', 'ethereum')))).toBe('POSITION_NOT_FOUND');
    for (const seen of [unavailable(), partial()]) expect(await create(seen)).toBe('POSITIONS_UNAVAILABLE');
    const better = () => input('YIELD', { scope: position(deposit()) }), never = { ok: false, code: 'NO_OTHER_MARKET' } as const;
    expect(await create(observed(target(deposit(), { c1: never })), better())).toBe('NO_OTHER_MARKET');
    expect(await count('automation_rules')).toBe(0);
    // For a whole wallet another deposit may have one, so it is saved and says which one has none.
    guardians.see(observed(target(deposit(), { c1: never }), target(deposit('ethereum', 'ethereum:0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48'), { c1: '3' })));
    expect(await service.create(OWNER_A, input('YIELD'))).toMatchObject({ guardian: { report: { targets: [{ readings: [{ code: 'NO_OTHER_MARKET' }] }, {}] } } });
    expect(await create(observed(health('2')))).toBe('NO_REFUSAL');
    // A figure that could not be read for now is no reason to refuse a position that is there.
    expect(await create(observed(health(null)))).toBe('NO_REFUSAL');
    guardians.see(observed());
    expect(await service.create(OWNER_A, input())).toMatchObject({ state: 'ACTIVE', guardian: { attention: null, report: { scan: 'COMPLETE', targets: [] } } });
    guardians.see(unavailable());
    expect(await service.create(OWNER_A, input())).toMatchObject({ guardian: { attention: null, report: { scan: 'UNAVAILABLE', code: 'PORTFOLIO_UNAVAILABLE', targets: [] } } });
  });

  it('is bound to the account of the session only when that account holds the wallet, and an edit without the account keeps it', async () => {
    const { guardians, service } = start(), stored = async (ruleId: string) => (await t.db.query<{ account: string | null }>(`SELECT definition->'guardian'->>'account' AS account FROM automation_rules WHERE rule_id = $1`, [ruleId])).rows[0]!.account;
    guardians.see(observed(health('2')));
    const sent = input(), { ruleId } = await service.create(OWNER_A, sent, undefined, ACCOUNT);
    expect(await stored(ruleId)).toBeNull();
    await hold(OWNER_A);
    const changed = { ...sent, guardian: { ...sent.guardian, recovery: !sent.guardian.recovery } };
    await service.edit(OWNER_A, ruleId, 1, changed, true, ACCOUNT);
    expect(await stored(ruleId)).toBe(ACCOUNT);
    // From a session that only proved the wallet: still the account's.
    await service.edit(OWNER_A, ruleId, 2, sent, true, null);
    expect(await stored(ruleId)).toBe(ACCOUNT);
    expect(await stored((await service.create(OWNER_A, input(), undefined, 'acct_not-one')).ruleId)).toBeNull();
    // It never leaves the server.
    expect(JSON.stringify([await service.overview(OWNER_A, ACCOUNT), await service.history(OWNER_A, ruleId)])).not.toContain(ACCOUNT);
  });

  it('trying one stores nothing and tells nobody, shares the limit of readings with saving, and an owner at the limit of rules is not read for', async () => {
    const { h, guardians, service } = start(), sent = input('LENDING', { expression: tree(held('s1', 30, is('c1', 'HEALTH_FACTOR', 'LT', '1.5')), 5) });
    guardians.see(observed(health('1.2')));
    const view = await service.preview(OWNER_A, sent);
    // Below 1.5 now, but not for half an hour: the condition as a whole does not hold.
    expect(view).toEqual({ expression: null, text: null, condition: null, report: null, action: null, checkEveryMinutes: 5, guardian: expect.objectContaining({ type: 'LENDING', attention: null, report: expect.objectContaining({
      targets: [expect.objectContaining({ truth: 'FALSE', alerted: false, readings: [expect.objectContaining({ value: '1.2', truth: 'TRUE' })] })] }) }) });
    expect([await count('automation_rules'), await count('automation_occurrences')]).toEqual([0, 0]);
    for (let i = 1; i < 60; i++) await service.preview(OWNER_A, sent);
    expect(guardians.calls).toHaveLength(60);
    expect(await Promise.all([refusal(service.preview(OWNER_A, sent)), refusal(service.create(OWNER_A, sent))])).toEqual(['AUTOMATION_PRICE_CHECK_LIMITED', 'AUTOMATION_PRICE_CHECK_LIMITED']);
    expect(guardians.calls).toHaveLength(60);
    // Another wallet has its own.
    expect(await refusal(service.preview(OWNER_B, sent))).toBe('NO_REFUSAL');
    h.advance(61 * 60_000);
    for (let i = 0; i < MAX_RULES_PER_OWNER; i++) await service.create(OWNER_A, input());
    const reads = guardians.calls.length;
    expect(await refusal(service.create(OWNER_A, input()))).toBe('AUTOMATION_RULE_LIMIT');
    expect(guardians.calls).toHaveLength(reads);
  });
});

describe('what may be changed', () => {
  it('a Guardian and a plain automation never become each other, and a Guardian keeps its identity and its type', async () => {
    const { h, guardians, service } = start(), sent = input();
    guardians.see(observed(health('2'))); h.prices.set('ETH', '3100', h.now());
    const { ruleId } = await service.create(OWNER_A, sent), plain = await service.create(OWNER_A, ethDip({ action: null, limits: sent.limits })), before = (await t.db.query('SELECT * FROM automation_rules ORDER BY rule_id')).rows;
    const edits: readonly (readonly [string, string, unknown])[] = [['GUARDIAN_EDIT_REQUIRED', ruleId, ethDip({ action: null, limits: sent.limits })], ['GUARDIAN_EDIT_REQUIRED', plain.ruleId, sent], ['GUARDIAN_EDIT_REQUIRED', ruleId, null],
      ['GUARDIAN_INVALID', ruleId, { ...sent, guardian: { ...sent.guardian, id: `grd_${'7'.repeat(26)}` } }], ['GUARDIAN_TYPE_FIXED', ruleId, { ...input('LIQUIDITY'), guardian: { ...input('LIQUIDITY').guardian, id: sent.guardian.id } }]];
    for (const [code, rule, value] of edits) expect(await refusal(service.edit(OWNER_A, rule, 1, value, true))).toBe(code);
    // Its schedule cannot be changed by the path of a recurring purchase either.
    expect(await refusal(service.replace(OWNER_A, ruleId, 1, { schedule: { frequency: 'DAILY', weekday: null, time: '10:00' } }))).toMatch(/^AUTOMATION_/);
    expect((await t.db.query('SELECT * FROM automation_rules ORDER BY rule_id')).rows).toEqual(before);
  });

  it('a condition can still be changed when the position it watches is closed or cannot be read, but not moved to one that is not there', async () => {
    const { guardians, service } = start(), sent = input('LENDING', { scope: position(aave()) });
    guardians.see(observed(health('2')));
    const { ruleId } = await service.create(OWNER_A, sent), to = (over: Partial<Guardian>) => ({ ...sent, guardian: { ...sent.guardian, ...over } });
    const below = (value: string) => ({ expression: tree(is('c1', 'HEALTH_FACTOR', 'LT', value)) });
    guardians.see(observed());
    expect(await service.edit(OWNER_A, ruleId, 1, to(below('1.4')), true)).toMatchObject({ version: 2, guardian: { attention: 'CLOSED', text: { EN: 'health factor is below 1.4' } } });
    guardians.see(unavailable());
    expect(await service.edit(OWNER_A, ruleId, 2, to(below('1.3')), true)).toMatchObject({ version: 3, guardian: { attention: null, report: { scan: 'UNAVAILABLE' } } });
    expect(await refusal(service.edit(OWNER_A, ruleId, 3, to({ scope: position(aave('ethereum')) }), true))).toBe('POSITIONS_UNAVAILABLE');
    guardians.see(observed(health('2')));
    expect(await refusal(service.edit(OWNER_A, ruleId, 3, to({ scope: position(aave('ethereum')) }), true))).toBe('POSITION_NOT_FOUND');
    expect(await refusal(service.edit(OWNER_A, ruleId, 2, to({ cooldownMinutes: 30 }), true))).toBe('AUTOMATION_VERSION_CONFLICT');
  });
});

describe('what an edit starts over', () => {
  const alerting = async (over: Partial<Guardian> = {}) => {
    const s = start(), sent = input('LENDING', { cooldownMinutes: 60, ...over }); s.guardians.see(observed(health('1.2')));
    const { ruleId } = await s.service.create(OWNER_A, sent); await s.check(ruleId); s.guardians.calls.length = 0;
    let version = 1; const row = async () => (await t.db.query<{ trigger_state: { guard?: { t: object } }; next: Date; outcome: string }>('SELECT trigger_state, next_evaluation_at AS next, last_outcome AS outcome FROM automation_rules WHERE rule_id = $1', [ruleId])).rows[0]!;
    const alerts = async () => (await t.db.query<{ state: string }>('SELECT state FROM automation_occurrences WHERE rule_id = $1 ORDER BY created_at', [ruleId])).rows.map(o => o.state);
    const save = async (patch: Partial<Guardian>, timezone = sent.timezone) => { const view = await s.service.edit(OWNER_A, ruleId, version, { ...sent, timezone, guardian: { ...sent.guardian, ...patch } }, true); version = view.version; return view; };
    return { ...s, sent, ruleId, row, alerts, save };
  };
  it('how often it looks and tells, what it prepares and where its clock is change nothing that was told: no reading, no second alert, and the open one can be prepared', async () => {
    const { h, guardians, ruleId, row, alerts, save, check, service, prepare } = await alerting(), told = (await row()).trigger_state.guard;
    for (const patch of [{ cooldownMinutes: 120 }, { recovery: false }, { expression: tree(is('c1', 'HEALTH_FACTOR', 'LT', '1.5'), 5) }, { mode: 'PREPARE', recipe: REPAY }, { mode: 'PREPARE', recipe: { kind: 'WITHDRAW' } }] as Partial<Guardian>[]) {
      expect(await save(patch), JSON.stringify(patch)).toMatchObject({ guardian: { ...patch, report: { targets: [{ alerted: true, readings: [{ value: '1.2' }] }] } } });
      // A shorter interval counts from now, not from when the long one would have ended.
      expect([(await row()).trigger_state.guard, (await row()).next]).toEqual([told, h.now()]);
    }
    await save({ mode: 'PREPARE', recipe: REPAY }, 'Asia/Tokyo');
    expect([guardians.calls, await alerts()]).toEqual([[], ['PENDING_OWNER']]);
    await check(ruleId);
    expect([(await row()).outcome, await alerts()]).toEqual(['CONDITION_STILL_MET', ['PENDING_OWNER']]);
    const { pending: [alert] } = await service.overview(OWNER_A);
    expect(alert!.guardian!.prepare).toBe('REPAY');
    await service.guardianPrepare(OWNER_A, { from: 'OCCURRENCE', occurrenceId: alert!.occurrenceId, target: null });
    expect(prepare).toHaveBeenCalledTimes(1);
  });
  it('another question does: what it compares, where it looks, the hours it is about, and whether anybody is told at all', async () => {
    const hours = { expression: tree(all('a', is('c1', 'HEALTH_FACTOR', 'LT', '1.5'), { op: 'DURING', id: 'w', weekdays: [1, 2, 3, 4, 5, 6, 7], from: '00:00', to: '23:00' }), 15) } as Partial<Guardian>;
    for (const [before, after, zone] of [[{}, { expression: tree(is('c1', 'HEALTH_FACTOR', 'LTE', '1.5')) }], [{}, { scope: { ...WALLET, networks: ['base'] } as GuardianScope }], [{}, { mode: 'MONITOR' }], [hours, hours, 'Asia/Tokyo']] as [Partial<Guardian>, Partial<Guardian>, string?][]) {
      const { guardians, alerts, row, save } = await alerting(before);
      expect(await alerts()).toEqual(['PENDING_OWNER']);
      expect(await save(after, zone), JSON.stringify(after)).toMatchObject({ guardian: { report: { targets: [{ alerted: false }] } } });
      expect([guardians.calls.length, await alerts(), (await row()).trigger_state.guard]).toEqual([1, ['EXPIRED'], undefined]);
    }
    // One that only recorded told nobody: from now on it does, also of what it had recorded already.
    const quiet = await alerting({ mode: 'MONITOR' });
    expect([(await quiet.row()).outcome, await quiet.alerts()]).toEqual(['CONDITION_MET', []]);
    await quiet.save({ mode: 'NOTIFY' }); await quiet.check(quiet.ruleId);
    expect([(await quiet.row()).outcome, await quiet.alerts()]).toEqual(['TRIGGERED', ['PENDING_OWNER']]);
  });
  it('a Guardian that joins an account by an edit tells nobody again', async () => {
    const { h, sent, ruleId, alerts, row, check, service } = await alerting();
    await hold(OWNER_A);
    await service.edit(OWNER_A, ruleId, 1, { ...sent, name: 'Renamed' }, true, ACCOUNT);
    expect((await t.db.query(`SELECT definition->'guardian'->>'account' AS account FROM automation_rules`)).rows).toEqual([{ account: ACCOUNT }]);
    h.advance(60_000); await check(ruleId);
    expect([(await row()).outcome, await alerts()]).toEqual(['CONDITION_STILL_MET', ['PENDING_OWNER']]);
  });
});

describe('preparing a workflow', () => {
  const mark = markOf(aave()), other = markOf(aave('ethereum'));
  /** A loan Guardian with this recipe, after an alert about whatever crossed. */
  async function alerted(over: Partial<Guardian> = {}, seen: GuardianObserved = observed(health('1.2'), health('2.5', 'ethereum'))) {
    const s = start(); s.guardians.see(seen);
    const { ruleId } = await s.service.create(OWNER_A, input('LENDING', { mode: 'PREPARE', recipe: REPAY, ...over }));
    await s.check(ruleId);
    const [alert] = (await s.service.overview(OWNER_A)).pending;
    s.guardians.calls.length = 0;
    return { ...s, ruleId, occurrenceId: alert!.occurrenceId, alert: alert! };
  }

  it('asks the condition again for that target only, passes on what the scan named and leaves the alert open, with one line of history and no figure', async () => {
    const { h, guardians, prepare, service, ruleId, occurrenceId, alert } = await alerted();
    expect(alert.guardian).toMatchObject({ prepare: 'REPAY', targets: [{ network: 'base' }] });
    expect((await service.overview(OWNER_A)).rules[0]!.guardian).toMatchObject({ attention: 'PREPARE' });
    const prepared = await service.guardianPrepare(OWNER_A, { from: 'OCCURRENCE', occurrenceId, target: null });
    expect(prepared).toMatchObject({ recipe: 'REPAY', network: 'base', owner: OWNER_A, steps: [{ EN: 'Repay 120.5 USDC' }] });
    const { network, protocol, positionId, asset } = aave();
    expect(prepare.mock.calls).toEqual([[{ owner: OWNER_A, recipe: REPAY, target: { network, protocol, positionId, asset }, now: h.now() }]]);
    expect(guardians.calls).toEqual([{ owner: OWNER_A.address, scope: position(aave()) }]);
    // Opened twice, computed twice: nothing of the first one was kept.
    await service.guardianPrepare(OWNER_A, { from: 'OCCURRENCE', occurrenceId, target: mark });
    await service.guardianPrepare(OWNER_A, { from: 'RULE', ruleId, target: mark });
    expect(prepare).toHaveBeenCalledTimes(3);
    const { entries, occurrences } = await service.history(OWNER_A, ruleId), lines = entries.filter(e => e.outcome === 'GUARDIAN_PREPARED');
    expect(lines.map(e => [e.occurrenceId, e.detail, e.observation, e.targets])).toEqual([[null, { recipe: 'REPAY', target: mark }, null, undefined], ...[1, 2].map(() => [occurrenceId, { recipe: 'REPAY', target: mark }, null, undefined])]);
    expect(occurrences[0]).toMatchObject({ occurrenceId, state: 'PENDING_OWNER', action: null, approval: null });
    // No strategy, no approval link: the draft goes to the owner's own editor.
    expect([await count('mcp_handoffs'), (await t.db.query('SELECT 1 FROM automation_occurrences WHERE strategy IS NOT NULL OR handoff_id IS NOT NULL')).rowCount]).toEqual([0, 0]);
    expect(await refusal(service.open(OWNER_A, occurrenceId))).toBe('AUTOMATION_OCCURRENCE_HAS_NO_ACTION');
    for (const line of h.lines) expect(line).not.toMatch(/120|0x[0-9a-f]{4}|Aave|USDC|1\.2/);
  });

  it('prepares nothing when the condition is over, cannot be told, or the position is gone or was liquidated', async () => {
    const { h, guardians, prepare, service, ruleId, occurrenceId } = await alerted(), ask = (seen: GuardianObserved) => { guardians.see(seen); return refusal(service.guardianPrepare(OWNER_A, { from: 'OCCURRENCE', occurrenceId, target: mark })); };
    expect(await ask(observed(health('1.6')))).toBe('CONDITION_NO_LONGER_MET');
    for (const seen of [observed(health(null)), partial(), unavailable()]) expect(await ask(seen)).toBe('CONDITION_UNKNOWN');
    expect(await ask(observed())).toBe('POSITION_NOT_FOUND');
    expect(await ask(observed(target(aave(), { c1: { ok: false, code: 'POSITION_LIQUIDATED' } }, 'LIQUIDATED')))).toBe('POSITION_LIQUIDATED');
    expect(prepare).not.toHaveBeenCalled();
    // The alert is as it was, and each refusal was said without a figure.
    expect((await service.overview(OWNER_A)).pending).toHaveLength(1);
    expect((await service.history(OWNER_A, ruleId)).entries.some(e => e.outcome === 'GUARDIAN_PREPARED')).toBe(false);
    // A log does not say what became of the position: over, gone and liquidated are one code there.
    expect(h.lines.filter(line => line.includes('automation.open_refused')).map(line => JSON.parse(line) as object)).toEqual(['GUARDIAN_PREPARE_REFUSED', 'CONDITION_UNKNOWN', 'CONDITION_UNKNOWN', 'CONDITION_UNKNOWN', 'GUARDIAN_PREPARE_REFUSED', 'GUARDIAN_PREPARE_REFUSED']
      .map(code => ({ event: 'automation.open_refused', rule: ruleId, occurrence: occurrenceId, guardian: 'LENDING', code })));
    // What the preparation itself refuses is said as it said it, with what it says is missing or can be picked, and is not history either.
    const words = (text: string) => ({ EN: text, PT: text }), choices = [{ asset: BASE_USDC, market: null, label: words('USDC'), detail: words('120.5 USDC') }], figures = [{ label: words('Missing'), value: words('20.5 USDC'), kind: 'EXACT' as const }];
    guardians.see(observed(health('1.2'))); prepare.mockResolvedValueOnce({ ok: false, code: 'GUARDIAN_PREPARE_CHOOSE_ASSET', choices, figures: [] }).mockResolvedValueOnce({ ok: false, code: 'GUARDIAN_PREPARE_BALANCE_SHORT', figures });
    const refused = () => service.guardianPrepare(OWNER_A, { from: 'OCCURRENCE', occurrenceId, target: mark }).then(() => null, (error: PreparationRefused) => [error.message, error.detail]);
    expect([await refused(), await refused()]).toEqual([['GUARDIAN_PREPARE_CHOOSE_ASSET', { choices }], ['GUARDIAN_PREPARE_BALANCE_SHORT', { figures }]]);
    for (const line of h.lines) expect(line).not.toMatch(/20\.5|120|USDC/);
    expect((await service.history(OWNER_A, ruleId)).entries.some(e => e.outcome === 'GUARDIAN_PREPARED')).toBe(false);
  });

  it('the second half of a rebalance starts from the position its first half closed, and no other recipe does', async () => {
    const REBALANCE: GuardianRecipe = { kind: 'REBALANCE', range: { kind: 'KEEP_WIDTH' }, slippageBps: 50 }, mine = pool(7), mark = markOf(mine), out = target(mine, { c1: '0' });
    const opened = async (recipe: GuardianRecipe) => {
      const s = start(); s.guardians.see(observed(out));
      const { ruleId } = await s.service.create(OWNER_A, input('LIQUIDITY', { mode: 'PREPARE', recipe, scope: position(mine) }));
      await s.check(ruleId);
      return { ...s, ruleId };
    };
    const { guardians, check, prepare, service, ruleId } = await opened(REBALANCE), from = { from: 'RULE' as const, ruleId, target: mark };
    await service.guardianPrepare(OWNER_A, from);
    await check(ruleId, observed());
    expect((await service.overview(OWNER_A)).rules[0]!.guardian).toMatchObject({ attention: 'CLOSED' });
    await service.guardianPrepare(OWNER_A, from);
    const { network, protocol, positionId, asset } = mine;
    expect(prepare.mock.calls.map(([asked]) => [asked.recipe, asked.target])).toEqual([0, 1].map(() => [REBALANCE, { network, protocol, positionId, asset }]));
    // Also when neither a check nor an alert names it any more: the Guardian's own scope does.
    await t.db.query('UPDATE automation_rules SET last_observation = NULL WHERE rule_id = $1', [ruleId]);
    await service.guardianPrepare(OWNER_A, from);
    expect(prepare.mock.calls.at(-1)![0].target).toMatchObject({ network, protocol, positionId, asset });
    // Not proved gone is not gone, and what a reconciled exit cannot confirm is the builder's own refusal.
    guardians.see(partial());
    expect(await refusal(service.guardianPrepare(OWNER_A, from))).toBe('CONDITION_UNKNOWN');
    guardians.see(observed()); prepare.mockResolvedValueOnce({ ok: false, code: 'GUARDIAN_PREPARE_EXIT_NOT_FOUND' });
    expect(await refusal(service.guardianPrepare(OWNER_A, from))).toBe('GUARDIAN_PREPARE_EXIT_NOT_FOUND');
    const exit = await opened({ kind: 'EXIT' });
    await exit.check(exit.ruleId, observed());
    expect(await refusal(exit.service.guardianPrepare(OWNER_A, { from: 'RULE', ruleId: exit.ruleId, target: mark }))).toBe('POSITION_NOT_FOUND');
  });

  it('the second half of a rebalance is still offered by a Guardian of the whole wallet some checks later', async () => {
    const REBALANCE: GuardianRecipe = { kind: 'REBALANCE', range: { kind: 'KEEP_WIDTH' }, slippageBps: 50 }, mine = pool(7), next = target(pool(8), { c1: '1' }), s = start();
    s.guardians.see(observed(target(mine, { c1: '0' })));
    const { ruleId } = await s.service.create(OWNER_A, input('LIQUIDITY', { mode: 'PREPARE', recipe: REBALANCE }));
    await s.check(ruleId);
    for (const seen of [observed(next), observed(next), observed(next)]) await s.check(ruleId, seen);
    const { rules: [rule] } = await s.service.overview(OWNER_A);
    expect(rule!.guardian).toMatchObject({ attention: null, report: { targets: [{ state: 'OPEN' }, { state: 'CLOSED', positionId: mine.positionId }] } });
    await s.service.guardianPrepare(OWNER_A, { from: 'RULE', ruleId, target: markOf(mine) });
    const { network, protocol, positionId, asset } = mine;
    expect(s.prepare.mock.lastCall![0]).toMatchObject({ recipe: REBALANCE, target: { network, protocol, positionId, asset } });
  });

  it('a condition that has to last is asked with the time its checks have counted, not from the beginning', async () => {
    const s = start(), lasting = tree(held('s1', 30, is('c1', 'HEALTH_FACTOR', 'LT', '1.5')), 5);
    s.guardians.see(observed(health('1.2')));
    const { ruleId } = await s.service.create(OWNER_A, input('LENDING', { mode: 'PREPARE', recipe: REPAY, expression: lasting }));
    await s.check(ruleId);
    expect(await refusal(s.service.guardianPrepare(OWNER_A, { from: 'RULE', ruleId, target: mark }))).toBe('CONDITION_NO_LONGER_MET');
    for (let i = 0; i < 7; i++) await s.check(ruleId);
    s.h.advance(2 * 60_000);
    expect(await s.service.guardianPrepare(OWNER_A, { from: 'RULE', ruleId, target: mark })).toMatchObject({ recipe: 'REPAY' });
  });

  it('an alert is about the targets it listed: with two its owner says which, and never one that it did not name', async () => {
    const { prepare, service, ruleId, occurrenceId } = await alerted({}, observed(health('1.2'), health('1.1', 'ethereum'), health('3', 'arbitrum-one'))), ask = (target: string | null) => refusal(service.guardianPrepare(OWNER_A, { from: 'OCCURRENCE', occurrenceId, target }));
    expect([await ask(null), await ask(markOf(aave('arbitrum-one'))), await ask('ffffffff')]).toEqual(['GUARDIAN_TARGET_REQUIRED', 'GUARDIAN_TARGET_NOT_FOUND', 'GUARDIAN_TARGET_NOT_FOUND']);
    expect(await ask(other)).toBe('NO_REFUSAL');
    expect(prepare.mock.calls.map(([asked]) => asked.target.network)).toEqual(['ethereum']);
    // The Guardian itself also knows the one that is fine, and finds that there is nothing to do about it.
    expect(await refusal(service.guardianPrepare(OWNER_A, { from: 'RULE', ruleId, target: markOf(aave('arbitrum-one')) }))).toBe('CONDITION_NO_LONGER_MET');
  });

  it('what the owner picked among several ways goes along, and cannot turn the alert into one about something else', async () => {
    const { guardians, check, prepare, service, occurrenceId } = await alerted(), WETH = 'base:0x4200000000000000000000000000000000000006', pick = (asset: string | null, market: string | null = null) => service.guardianPrepare(OWNER_A, { from: 'OCCURRENCE', occurrenceId, target: mark, choice: { asset, market } });
    await pick(WETH);
    expect(prepare.mock.lastCall![0].target).toEqual({ network: 'base', protocol: 'Aave V3', positionId: aave().positionId, asset: WETH });
    expect(prepare.mock.lastCall![0]).not.toHaveProperty('market');
    expect(await refusal(pick('ethereum:0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48'))).toBe('GUARDIAN_TARGET_NOT_FOUND');
    // The deposit an alert named is the one that moves; only where to is a choice.
    guardians.see(observed(target(deposit(), { c1: '3' })));
    const { ruleId } = await service.create(OWNER_A, input('YIELD', { expression: tree(is('c1', 'BETTER_APY', 'GTE', '2', { market: { networks: [], minTvlUsd: null } }), 60), mode: 'PREPARE', recipe: MIGRATE })), dep = markOf(deposit());
    await check(ruleId);
    await service.guardianPrepare(OWNER_A, { from: 'RULE', ruleId, target: dep, choice: { asset: null, market: AAVE_ETHEREUM } });
    expect(prepare.mock.lastCall![0]).toMatchObject({ recipe: MIGRATE, target: { asset: BASE_USDC }, market: AAVE_ETHEREUM });
    // With the markets the condition counts, which are the only ones it may go to.
    expect(prepare.mock.lastCall![0].markets).toEqual([{ networks: [], minTvlUsd: null }]);
    expect(await refusal(service.guardianPrepare(OWNER_A, { from: 'RULE', ruleId, target: dep, choice: { asset: WETH, market: null } }))).toBe('GUARDIAN_TARGET_NOT_FOUND');
  });

  it('only its own owner, only while the alert is open and the Guardian runs, and only with a recipe', async () => {
    const { h, prepare, service, ruleId, occurrenceId, guardians } = await alerted(), from = { from: 'OCCURRENCE', occurrenceId, target: null } as const, rule = { from: 'RULE', ruleId, target: mark } as const;
    expect([await refusal(service.guardianPrepare(OWNER_B, from)), await refusal(service.guardianPrepare(OWNER_B, rule))]).toEqual(['AUTOMATION_OCCURRENCE_NOT_FOUND', 'AUTOMATION_NOT_FOUND']);
    const paused = await service.setState(OWNER_A, ruleId, 1, 'PAUSE');
    expect(await refusal(service.guardianPrepare(OWNER_A, rule))).toBe('AUTOMATION_PAUSED');
    await service.setState(OWNER_A, ruleId, paused.version, 'RESUME');
    await service.dismiss(OWNER_A, occurrenceId);
    expect(await refusal(service.guardianPrepare(OWNER_A, from))).toBe('AUTOMATION_OCCURRENCE_DISMISSED');
    const quiet = await service.create(OWNER_A, input('LENDING', {}, 'Only tells me')); h.prices.set('ETH', '3100', h.now());
    const plain = await service.create(OWNER_A, ethDip({ action: null, limits: input().limits }));
    expect(await refusal(service.guardianPrepare(OWNER_A, { from: 'RULE', ruleId: quiet.ruleId, target: mark }))).toBe('GUARDIAN_HAS_NO_RECIPE');
    expect(await refusal(service.guardianPrepare(OWNER_A, { from: 'RULE', ruleId: plain.ruleId, target: mark }))).toBe('GUARDIAN_NOT_FOUND');
    expect([prepare.mock.calls, guardians.calls.length]).toEqual([[], 1]);
    expect(await refusal(automationHarness(t.db, { guardians: guardians.observer }).service().guardianPrepare(OWNER_A, rule))).toBe('GUARDIAN_PREPARE_UNAVAILABLE');
  });

  it('just after it was saved, before any check, it is looked for in everything the Guardian watches', async () => {
    const { guardians, prepare, service } = start(), { ruleId } = await (guardians.see(observed(health('1.2'), health('3', 'ethereum'))), service.create(OWNER_A, input('LENDING', { mode: 'PREPARE', recipe: REPAY })));
    guardians.calls.length = 0;
    expect(await service.guardianPrepare(OWNER_A, { from: 'RULE', ruleId, target: mark })).toMatchObject({ recipe: 'REPAY' });
    expect([guardians.calls, prepare.mock.lastCall![0].target.network]).toEqual([[{ owner: OWNER_A.address, scope: WALLET }], 'base']);
    // A mark that names nothing in the wallet is not there, which only a whole scan says.
    expect(await refusal(service.guardianPrepare(OWNER_A, { from: 'RULE', ruleId, target: 'ffffffff' }))).toBe('POSITION_NOT_FOUND');
    guardians.see(partial(health('1.2')));
    expect(await refusal(service.guardianPrepare(OWNER_A, { from: 'RULE', ruleId, target: 'ffffffff' }))).toBe('CONDITION_UNKNOWN');
  });

  it('a wallet that left the account prepares nothing, whether or not a check has seen it yet; one that is back only has to be resumed', async () => {
    await hold(OWNER_A);
    const s = start(); s.guardians.see(observed(health('1.2')));
    const { ruleId } = await s.service.create(OWNER_A, input('LENDING', { mode: 'PREPARE', recipe: REPAY }), undefined, ACCOUNT);
    await s.check(ruleId); await t.db.query('DELETE FROM flofi_account_wallets'); s.guardians.calls.length = 0;
    expect(await refusal(s.service.guardianPrepare(OWNER_A, { from: 'RULE', ruleId, target: mark }))).toBe('GUARDIAN_WALLET_REVOKED');
    await s.check(ruleId);
    expect(await refusal(s.service.guardianPrepare(OWNER_A, { from: 'RULE', ruleId, target: mark }))).toBe('GUARDIAN_WALLET_REVOKED');
    await hold(OWNER_A);
    expect(await refusal(s.service.guardianPrepare(OWNER_A, { from: 'RULE', ruleId, target: mark }))).toBe('AUTOMATION_PAUSED');
    expect([s.guardians.calls, s.prepare.mock.calls]).toEqual([[], []]);
  });

  it('fees that are sent on: for 72 hours after the alert, and with the fees gone, only what the collection paid is asked for', async () => {
    const recipe = { kind: 'COLLECT_BRIDGE', to: 'arbitrum-one:native' } as const, place = { network: 'solana', protocol: 'Meteora DLMM', positionId: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp:Meteora DLMM:9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM', asset: null }, sol = subject({ label: 'SOL/USDC', ...place, symbol: null });
    const s = start(), fees = (value: string) => observed(target(sol, { c1: value })), rewards = (over: Partial<Guardian> = {}) => input('REWARDS', { mode: 'PREPARE', recipe, expression: tree(is('c1', 'FEES_USD', 'GTE', '2')), ...over }), view = async () => (await s.service.overview(SOLANA)).rules[0]!.guardian!;
    // Not of a wallet, or a protocol, whose fees FloFi cannot send on.
    expect(await refusal(s.service.create(OWNER_A, rewards()))).toBe('GUARDIAN_RECIPE_UNSUPPORTED'); expect(await refusal(s.service.create(SOLANA, rewards({ scope: { ...WALLET, protocols: ['Raydium CLMM'] } as GuardianScope })))).toBe('GUARDIAN_RECIPE_UNSUPPORTED');
    s.guardians.see(fees('1.4')); const { ruleId } = await s.service.create(SOLANA, rewards()), ask = () => s.service.guardianPrepare(SOLANA, { from: 'RULE', ruleId, target: targetMark(sol.key) }); await s.check(ruleId); expect((await view()).toldAt).toBeUndefined();
    await s.check(ruleId, fees('2.3')); expect((await view()).toldAt).toBeTruthy(); await ask(); expect(s.prepare.mock.lastCall![0]).toMatchObject({ recipe, target: place }); expect(s.prepare.mock.lastCall![0]).not.toHaveProperty('second');
    // Collected: the condition is over. What is asked for now is the second half, which the builder makes of the collection's own record or refuses.
    s.guardians.see(fees('0')); await ask(); expect(s.prepare.mock.lastCall![0]).toMatchObject({ recipe, target: place, second: true });
    expect(await count('mcp_handoffs')).toBe(0);
  });

  it('one position asked for directly has no condition, only a recipe its protocol can do, and the same limit an hour', async () => {
    const { guardians, prepare, service } = start(), { network, protocol, positionId } = aave(), direct = (over: object = {}) => ({ from: 'POSITION', network, protocol: protocol!, positionId: positionId!, asset: null, recipe: REPAY, ...over }) as const;
    expect(await service.guardianPrepare(OWNER_A, direct())).toMatchObject({ recipe: 'REPAY' });
    expect([guardians.calls, prepare.mock.calls.length, await count('automation_rules')]).toEqual([[], 1, 0]);
    const orca = { network: 'solana', protocol: 'Orca Whirlpools', positionId: 'solana:Orca Whirlpools:9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM' };
    expect(await refusal(service.guardianPrepare(OWNER_A, direct({ ...orca, recipe: { kind: 'EXIT' } })))).toBe('CONDITION_WALLET_NETWORK_MISMATCH');
    for (const recipe of [{ kind: 'COLLECT' }, { kind: 'SUPPLY', keep: '0' }, { kind: 'CONVERT', to: { base: BASE_USDC }, slippageBps: 50 }]) expect(await refusal(service.guardianPrepare(OWNER_A, direct({ recipe })))).toBe('GUARDIAN_RECIPE_UNSUPPORTED');
    expect(await refusal(service.guardianPrepare(SOLANA, direct({ ...orca, recipe: { kind: 'EXIT' } })))).toBe('NO_REFUSAL');
    for (let i = 1; i < 60; i++) await service.guardianPrepare(OWNER_A, direct());
    expect(await refusal(service.guardianPrepare(OWNER_A, direct()))).toBe('AUTOMATION_PRICE_CHECK_LIMITED');
    expect(await refusal(service.guardianPrepare(OWNER_B, direct()))).toBe('NO_REFUSAL');
  });

  it('through the operation, every key of a request is checked before anything is looked up', async () => {
    const { service, occurrenceId, prepare, guardians } = await alerted(), ask = (request: unknown) => refusal(runAutomationOperation(service, OWNER_A, 'guardianPrepare', [request])), from = { from: 'OCCURRENCE', occurrenceId, target: mark };
    const { network, protocol, positionId } = aave(), direct = { from: 'POSITION', network, protocol, positionId, asset: null, recipe: REPAY };
    for (const request of [null, 'OCCURRENCE', [], {}, { from: 'WALLET' }, { ...from, owner: OWNER_B }, { ...from, target: 'base' }, { ...from, target: undefined }, { from: 'OCCURRENCE', occurrenceId }, { from: 'RULE', ruleId: 'aut', target: null }, { ...from, market: 'x' },
      { ...from, choice: null }, { ...from, choice: { asset: null, market: null } }, { ...from, choice: { asset: 'USDC', market: null } }, { ...from, choice: { asset: null, market: 'aave-v3:ethereum:usdc' } }, { ...from, choice: { asset: null, market: AAVE_ETHEREUM, wallet: 'y' } },
      { ...direct, recipe: { ...REPAY, amount: '1' } }, { ...direct, recipe: null }, { ...direct, positionId: '<script>' }, { ...direct, network: 'mars' }, { ...direct, asset: 'usdc' }]) expect([request, await ask(request)]).toEqual([request, 'AUTOMATION_INPUT_INVALID']);
    expect(await refusal(runAutomationOperation(service, OWNER_A, 'guardianPrepare', [from, from]))).toBe('AUTOMATION_INPUT_INVALID');
    expect([prepare.mock.calls, guardians.calls]).toEqual([[], []]);
    expect([await ask(from), await ask(direct), await ask({ ...from, choice: { asset: BASE_USDC, market: null } })]).toEqual(['NO_REFUSAL', 'NO_REFUSAL', 'NO_REFUSAL']);
  });
});
