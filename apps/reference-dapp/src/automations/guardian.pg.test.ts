// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-POSITION-GUARDIAN-001 on a disposable loopback PostgreSQL at schema 48: Guardians through the existing automation lifecycle (service, scheduler, evaluator, occurrences and
 * notification items). What the wallet holds is scripted (evidence MOCKED); nothing here can sign or submit. What the stepper decides is in `guardian-evaluator.test.ts`, what a chat reads in
 * `notify.pg.test.ts`, and what an owner may save and prepare in `guardian-service.pg.test.ts`.
 *
 *   once            one alert per crossing, also with two evaluators at the same moment, a worker that died before its commit, and a new process at every check
 *   ownership       a wallet that left the account is not read again; a database that does not answer never looks like that
 *   nothing private no log line, and no other owner, ever sees an address, a position or a figure
 */
import { readFile } from 'node:fs/promises';
import { CERTIFIED_FORWARD_MIGRATIONS, createLogger, createPostgresWorkQueue, forwardMigrationSqlUrl, loadMigrations, migrate, type Database, type Migration } from '@defi-workflow-engine/cloud-runtime';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestDatabase, type TestDatabase } from '../../../../packages/cloud-runtime/test/pg-harness.ts';
import { automationAnalytics } from '../admin/analytics/automations.ts';
import { guardianAutomation } from '../domain/guardian-view.ts';
import { automationHarness, OWNER_A, OWNER_B, type Harness } from './automation.test-harness.ts';
import { dispatchAutomations } from './dispatch.ts';
import { evaluateRule, OCCURRENCE_TTL, type EvaluatorDeps } from './evaluator.ts';
import { GUARDIAN_LIMITS, guardianPreset, type Guardian, type GuardianObserved, type GuardianType } from './guardian.ts';
import { GUARD_BYTES, jsonbBytes, REPORT_BYTES } from './guardian-evaluator.ts';
import { aave, all, any, busy, coin, held, is, observed, partial, pool, scriptedGuardians, target, tree, unavailable } from './guardian-evaluator.test-harness.ts';
import { NO_LIMITS } from './limits.ts';
import { newAutomationId } from './runtime.ts';
import type { Owner, RuleRecord } from './store.ts';

const ACCOUNT = `acct_${'1'.repeat(32)}`, OTHER_ACCOUNT = `acct_${'2'.repeat(32)}`, MIN = 60_000, silent = createLogger({ service: 'test', sink: () => undefined });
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
  await t.db.query(`TRUNCATE automation_notifications, automation_evaluations, automation_occurrences, automation_rules, automation_notification_targets, work_items, mcp_rate_limits, channel_conversations, flofi_accounts CASCADE`);
  await t.db.query(`INSERT INTO flofi_accounts (tenant_id, account_id) VALUES ('default', $1), ('default', $2)`, [ACCOUNT, OTHER_ACCOUNT]);
});
const hold = (owner: Owner, account = ACCOUNT) => t.db.query(`INSERT INTO flofi_account_wallets (tenant_id, ecosystem, address, account_id, origin, provider, provider_name, export, label)
  VALUES ('default', 'EVM', $1, $2, 'EXTERNAL', 'io.metamask', 'MetaMask', 'NONE', 'MetaMask')`, [owner.address, account]);
const release = (owner: Owner) => t.db.query(`DELETE FROM flofi_account_wallets WHERE address = $1`, [owner.address]);
/** A chat that receives this wallet's alerts: without one, no item is queued at all. */
async function linkChat(owner: Owner, letter = 'a') {
  await t.db.query(`INSERT INTO channel_conversations (tenant_id, conversation_id, channel, business_id, subject_digest) VALUES ('default', $1, 'TELEGRAM', 'bot', $2)`, [`chc_${letter.repeat(26)}`, Buffer.alloc(32, letter)]);
  await t.db.query(`INSERT INTO automation_notification_targets (tenant_id, owner_namespace, owner_account, channel, conversation_id, linked_at, expires_at) VALUES ('default', $1, $2, 'TELEGRAM', $3, '2026-10-01', '2027-10-01')`, [owner.namespace, owner.address, `chc_${letter.repeat(26)}`]);
}
type Row = { definition: Record<string, unknown>; trigger_state: Record<string, unknown> & { guard?: Record<string, unknown>; epoch: number }; state: string; version: string; last_outcome: string | null; last_evaluation_at: Date | null; last_observation: Record<string, unknown> | null; next_evaluation_at: Date | null };
const row = (ruleId: string) => t.db.query<Row>('SELECT definition, trigger_state, state, version, last_outcome, last_evaluation_at, last_observation, next_evaluation_at FROM automation_rules WHERE rule_id = $1', [ruleId]).then(r => r.rows[0]!);
const alerts = (ruleId: string) => t.db.query<{ occurrence_id: string; trigger_key: string; kind: string; state: string; outcome: string | null; strategy: unknown; due_at: Date; expires_at: Date; observation: { t: unknown[] } }>(
  'SELECT occurrence_id, trigger_key, kind, state, outcome, strategy, due_at, expires_at, observation FROM automation_occurrences WHERE rule_id = $1 ORDER BY created_at, trigger_key', [ruleId]).then(r => r.rows);
const outcomes = (ruleId: string) => t.db.query<{ outcome: string }>('SELECT outcome FROM automation_evaluations WHERE rule_id = $1 ORDER BY evaluation_id', [ruleId]).then(r => r.rows.map(e => e.outcome));
const told = () => t.db.query<{ dedupe_key: string; payload: Record<string, unknown> }>(`SELECT dedupe_key, payload FROM work_items WHERE kind = 'automation.notify' ORDER BY created_at, dedupe_key`).then(r => r.rows);
const refusal = (work: Promise<unknown>) => work.then(() => 'NO_REFUSAL', (e: Error) => e.message);
const dispatch = (h: Harness, db: Database = t.db, worker = 'w1') => dispatchAutomations(h.rt(db), createPostgresWorkQueue({ db, ownerId: worker, tenantId: 'default' }), silent, worker);

let id = 0;
/** What the web server sends for a Guardian: its type's starting point, on the whole wallet, unless said otherwise. */
const input = (type: GuardianType = 'LENDING', over: Partial<Guardian> = {}, name = 'My loan') => guardianAutomation({ name, timezone: 'America/Sao_Paulo', type, mode: 'NOTIFY', scope: { kind: 'WALLET', networks: [], protocols: [], assets: [] }, recipe: null,
  ...guardianPreset(type, { aave: true }), cooldownMinutes: 0, ...over }, `grd_${String.fromCharCode(97 + (id++ % 26)).repeat(26)}`);
/** The wallet's Aave account on Base with this health factor. */
const health = (value: string | null, network = 'base') => target(aave(network), { c1: value });
function start(options: Parameters<typeof automationHarness>[1] = {}) {
  const guardians = scriptedGuardians(), h = automationHarness(t.db, { guardians: guardians.observer, ...options });
  /** The next check of a rule at the moment it is due, in a process that holds nothing from the one before. */
  const check = async (ruleId: string, seen?: GuardianObserved) => { if (seen) guardians.see(seen); h.set((await row(ruleId)).next_evaluation_at!); await dispatch(h); return (await row(ruleId)).last_outcome; };
  const deps = (over: Partial<EvaluatorDeps> = {}, db: Database = t.db): EvaluatorDeps => { const rt = h.rt(db); return { store: rt.store, price: rt.price, guardians: guardians.observer, authorized: rt.authorized!, log: rt.log, now: rt.now, newId: newAutomationId, ...over }; };
  /** Nothing about whose wallet it is, where, or what was in it. */
  const quiet = () => { for (const line of h.lines) expect(line).not.toMatch(/0x[0-9a-f]{4}|eip155|acct_|grd_|"base"|Aave|Uniswap|USDC|My loan|\b\d+\.\d+\b/i); };
  return { h, guardians, check, deps, quiet, service: h.service() };
}

describe('from its creation to its alert', () => {
  it('is stored closed under the account that holds the wallet, and its first check alerts about what already holds, once', async () => {
    await hold(OWNER_A); await linkChat(OWNER_A);
    const { h, guardians, check, service, quiet } = start(), sent = input();
    guardians.see(observed(health('1.31'), target(aave('ethereum'), { c1: '2.4' })));
    const created = await service.create(OWNER_A, sent, undefined, ACCOUNT);
    expect((await row(created.ruleId)).definition).toEqual({ schedule: null, condition: null, watch: null, limits: NO_LIMITS, guardian: { version: 1, account: ACCOUNT, ...sent.guardian } });
    // What was read while saving is shown, and says that nobody was told of it yet.
    expect(created).toMatchObject({ kind: 'PRICE_TRIGGER', condition: null, action: null, state: 'ACTIVE', guardian: { id: sent.guardian.id, type: 'LENDING', mode: 'NOTIFY', text: { EN: 'health factor is below 1.5', PT: 'fator de saúde está abaixo de 1,5' }, attention: 'ALERT',
      report: { scan: 'COMPLETE', untracked: 0, targets: [{ network: 'base', truth: 'TRUE', alerted: false, readings: [{ metric: 'HEALTH_FACTOR', value: '1.31' }] }, { network: 'ethereum', truth: 'FALSE' }] } } });
    expect(created).not.toHaveProperty('expression');
    expect(await alerts(created.ruleId)).toEqual([]);

    expect(await check(created.ruleId)).toBe('TRIGGERED');
    const [alert, ...more] = await alerts(created.ruleId);
    expect(more).toEqual([]);
    expect(alert).toMatchObject({ trigger_key: 'price:1', kind: 'PRICE', state: 'PENDING_OWNER', strategy: null });
    expect(alert!.expires_at.getTime() - alert!.due_at.getTime()).toBe(OCCURRENCE_TTL.guardianMs);
    // Of the two loans, the alert is about the one that crossed.
    const { pending: [shown], rules: [rule] } = await service.overview(OWNER_A, ACCOUNT);
    expect(shown!.guardian).toEqual({ prepare: null, targets: [expect.objectContaining({ network: 'base', protocol: 'Aave V3', truth: 'TRUE', alerted: true })] });
    expect(rule!.guardian).toMatchObject({ attention: 'ALERT', report: { targets: [{ alerted: true }, { alerted: false }] } });
    expect(rule).toMatchObject({ pending: 1, lastOutcome: 'TRIGGERED', lastObservation: null });
    expect(await told()).toEqual([{ dedupe_key: alert!.occurrence_id, payload: { occurrenceId: alert!.occurrence_id } }]);

    // While it keeps holding nobody is told again; the other loan is told on its own.
    expect([await check(created.ruleId), await check(created.ruleId, observed(health('1.2'), target(aave('ethereum'), { c1: '1.1' })))]).toEqual(['CONDITION_STILL_MET', 'TRIGGERED']);
    expect((await alerts(created.ruleId)).map(a => [a.trigger_key, a.observation.t.length])).toEqual([['price:1', 1], ['price:2', 1]]);
    expect(await outcomes(created.ruleId)).toEqual(['AUTOMATION_CREATED', 'TRIGGERED', 'CONDITION_STILL_MET', 'TRIGGERED']);
    const { entries } = await service.history(OWNER_A, created.ruleId);
    expect(entries.filter(e => e.outcome === 'TRIGGERED').map(e => e.targets!.map(item => item.network))).toEqual([['ethereum'], ['base']]);
    // Every read was for the rule's own owner, and nothing of it reached a log.
    expect(new Set(guardians.calls.map(call => call.owner))).toEqual(new Set([OWNER_A.address]));
    expect(h.lines.length).toBeGreaterThan(3); quiet();
  });

  it('two evaluators at the same moment, or one that died before its commit, make one alert and one message', async () => {
    await linkChat(OWNER_A);
    const { h, guardians, check, deps, service } = start();
    guardians.see(observed(health('2')));
    const { ruleId } = await service.create(OWNER_A, input('LENDING', { recovery: true }));
    await check(ruleId);
    guardians.see(observed(health('1.1'))); h.set((await row(ruleId)).next_evaluation_at!);
    const many = deps({}, t.open(4)), results = await Promise.all(Array.from({ length: 8 }, () => evaluateRule(many, ruleId)));
    expect(results.filter(result => result.kind === 'COMMITTED')).toHaveLength(1);
    expect([await alerts(ruleId), await told()].map(list => list.length)).toEqual([1, 1]);

    // Everything was read, and the process ended before anything was written: the next one starts over.
    await check(ruleId, observed(health('2')));
    guardians.see(observed(health('1.1'))); h.set((await row(ruleId)).next_evaluation_at!);
    await expect(evaluateRule(deps({ store: { ...many.store, evaluate: async () => { throw new Error('connection lost'); } } }), ruleId)).rejects.toThrow('connection lost');
    expect(await alerts(ruleId)).toHaveLength(1);
    await dispatch(h, t.db, 'w2');
    expect((await alerts(ruleId)).map(a => a.trigger_key)).toEqual(['price:1', 'price:2']);
    // The end of the first alert was told once as well.
    expect((await told()).map(item => item.payload.event ?? 'alert').sort()).toEqual(['alert', 'alert', 'cleared']);
  });

  it('a condition that has to last is timed target by target across processes, and pausing starts the time again', async () => {
    const { h, check, service } = start(), depeg = input('STABLECOIN', { expression: tree(held('s1', 30, is('c1', 'PEG_DEVIATION', 'GT', '0.5')), 5) }, 'My dollars');
    const usdt = coin('base:0xfde4c96c8593536e31f229ea8f37b2ada2699bb2', 'USDT'), off = (a: string, b: string) => observed(target(coin(), { c1: a }), target(usdt, { c1: b }));
    const { ruleId } = await service.create(OWNER_A, depeg);
    await check(ruleId, off('0.9', '0.1'));
    await check(ruleId, off('0.9', '0.9'));
    const until = async (when: number, seen: GuardianObserved) => { while ((await row(ruleId)).next_evaluation_at!.getTime() <= when) await check(ruleId, seen); };
    const began = h.now().getTime() - 5 * MIN;
    await until(began + 29 * MIN, off('0.9', '0.9'));
    expect(await alerts(ruleId)).toEqual([]);
    await until(began + 31 * MIN, off('0.9', '0.9'));
    expect((await alerts(ruleId)).map(a => a.observation.t.length)).toEqual([1]);
    // The other one began five minutes later, and is told five minutes later.
    await check(ruleId, off('0.9', '0.9'));
    expect(await alerts(ruleId)).toHaveLength(2);

    const other = await service.create(OWNER_A, { ...depeg, name: 'Again', guardian: { ...depeg.guardian, id: `grd_${'z'.repeat(26)}` } });
    for (let i = 0; i < 4; i++) await check(other.ruleId, off('0.9', '0.1'));
    const paused = await service.setState(OWNER_A, other.ruleId, 1, 'PAUSE');
    h.advance(60 * MIN);
    await service.setState(OWNER_A, other.ruleId, paused.version, 'RESUME');
    // Nobody watched while it was paused: the half hour begins now.
    await check(other.ruleId, off('0.9', '0.1')); await check(other.ruleId, off('0.9', '0.1'));
    expect(await alerts(other.ruleId)).toEqual([]);
  });

  it('MONITOR records what crossed and what is over, and leaves nothing for its owner to open and nobody to tell', async () => {
    await linkChat(OWNER_A);
    const { check, service } = start(), { ruleId } = await service.create(OWNER_A, input('LENDING', { mode: 'MONITOR', recovery: true }));
    expect([await check(ruleId, observed(health('1.2'))), await check(ruleId), await check(ruleId, observed(health('2')))]).toEqual(['CONDITION_MET', 'CONDITION_STILL_MET', 'REARMED']);
    expect([await alerts(ruleId), await told()]).toEqual([[], []]);
    const { entries } = await service.history(OWNER_A, ruleId);
    expect(entries.map(e => [e.outcome, e.targets?.[0]?.readings[0]?.value ?? null])).toEqual([['REARMED', '2'], ['CONDITION_STILL_MET', '1.2'], ['CONDITION_MET', '1.2'], ['AUTOMATION_CREATED', null]]);
  });

  it('what crosses during the cooldown is told when it ends, not lost', async () => {
    const { h, check, service } = start(), { ruleId } = await service.create(OWNER_A, input('LENDING', { cooldownMinutes: 60 }));
    await check(ruleId, observed(health('1.2')));
    const first = h.now().getTime();
    await check(ruleId, observed(health('2')));
    expect(await check(ruleId, observed(health('1.2')))).toBe('COOLDOWN');
    expect(await alerts(ruleId)).toHaveLength(1);
    while ((await alerts(ruleId)).length < 2) await check(ruleId, observed(health('1.2')));
    const waited = (h.now().getTime() - first) / MIN;
    expect(waited).toBeGreaterThanOrEqual(60); expect(waited).toBeLessThanOrEqual(75);
  });
});

describe('the end of an alert', () => {
  it('closes it when every target it listed is clear again, and tells a linked chat once, only when asked to', async () => {
    await linkChat(OWNER_A);
    const { check, service } = start(), both = (a: string, b: string) => observed(health(a), health(b, 'ethereum'));
    const loud = await service.create(OWNER_A, input('LENDING', { recovery: true })), silentOne = await service.create(OWNER_A, input('LENDING', { recovery: false }, 'Quiet'));
    await check(loud.ruleId, both('1.2', '1.2'));
    const [alert] = await alerts(loud.ruleId);
    expect(alert!.observation.t).toHaveLength(2);
    // One of the two is still in danger, so the alert is not over; one that could not be read is not over either.
    await check(loud.ruleId, both('2', '1.2')); await check(loud.ruleId, observed(health('2'), health(null, 'ethereum')));
    expect((await alerts(loud.ruleId))[0]).toMatchObject({ state: 'PENDING_OWNER' });
    expect(await check(loud.ruleId, both('2', '2'))).toBe('REARMED');
    expect(await alerts(loud.ruleId)).toMatchObject([{ state: 'COMPLETED', outcome: 'CONDITION_CLEARED' }]);
    const cleared = { dedupe_key: `${alert!.occurrence_id}:cleared`, payload: { occurrenceId: alert!.occurrence_id, event: 'cleared' } };
    expect((await told()).filter(item => item.payload.event)).toEqual([cleared]);
    await check(loud.ruleId);
    expect((await told()).filter(item => item.payload.event)).toEqual([cleared]);
    // Without it the alert ends just the same, and nobody is told.
    expect(await alerts(silentOne.ruleId)).toMatchObject([{ state: 'COMPLETED', outcome: 'CONDITION_CLEARED' }]);
  });

  it('one its owner dismissed stays dismissed, and its end is no news', async () => {
    await linkChat(OWNER_A);
    const { check, service } = start(), { ruleId } = await service.create(OWNER_A, input('LENDING', { recovery: true }));
    await check(ruleId, observed(health('1.2')));
    await service.dismiss(OWNER_A, (await alerts(ruleId))[0]!.occurrence_id);
    expect(await check(ruleId, observed(health('2')))).toBe('REARMED');
    expect(await alerts(ruleId)).toMatchObject([{ state: 'DISMISSED' }]);
    expect((await told()).filter(item => item.payload.event)).toEqual([]);
  });

  it('a position that is gone ends its alert as closed, never as recovered, and only a whole scan says that it is gone', async () => {
    await linkChat(OWNER_A);
    const { check, service } = start(), mine = pool(4021), { ruleId } = await service.create(OWNER_A, input('LIQUIDITY', { recovery: true }, 'My pools'));
    const out = target(mine, { c1: '0' });
    await check(ruleId, observed(out, target(pool(5), { c1: '1' })));
    for (const seen of [partial(target(pool(5), { c1: '1' })), unavailable()]) await check(ruleId, seen);
    expect((await alerts(ruleId))[0]).toMatchObject({ state: 'PENDING_OWNER' });
    expect(await check(ruleId, observed(target(pool(5), { c1: '1' })))).toBe('CONDITION_NOT_MET');
    expect(await alerts(ruleId)).toMatchObject([{ state: 'COMPLETED', outcome: 'GUARDIAN_POSITION_CLOSED' }]);
    expect((await told()).filter(item => item.payload.event)).toEqual([]);
    expect(await outcomes(ruleId)).toEqual(['AUTOMATION_CREATED', 'TRIGGERED', 'CONDITION_UNKNOWN', 'GUARDIAN_POSITION_CLOSED']);
  });

  it('a Guardian of one position says once that it is closed, and stays there for its owner to decide', async () => {
    const { guardians, check, service } = start(), mine = pool(4021), { network, protocol, positionId } = mine;
    guardians.see(observed(target(mine, { c1: '1' })));
    const { ruleId } = await service.create(OWNER_A, input('LIQUIDITY', { scope: { kind: 'POSITION', network, protocol: protocol!, positionId: positionId!, asset: null } }));
    await check(ruleId);
    expect([await check(ruleId, observed()), await check(ruleId)]).toEqual(['GUARDIAN_POSITION_CLOSED', 'GUARDIAN_POSITION_CLOSED']);
    expect((await outcomes(ruleId)).filter(outcome => outcome === 'GUARDIAN_POSITION_CLOSED')).toHaveLength(1);
    expect((await service.overview(OWNER_A)).rules[0]).toMatchObject({ state: 'ACTIVE', guardian: { attention: 'CLOSED', report: { targets: [{ state: 'CLOSED', network: 'base' }] } } });
  });
});

describe('whose wallet it is', () => {
  it('a wallet that left the account is not read again: the Guardian stops, its alert ends, and it resumes only when the wallet is back', async () => {
    await hold(OWNER_A); await linkChat(OWNER_A);
    const { h, guardians, check, service, quiet } = start(), { ruleId } = await service.create(OWNER_A, input('LENDING', { recovery: true }), undefined, ACCOUNT);
    await check(ruleId, observed(health('1.2')));
    await release(OWNER_A);
    const reads = guardians.calls.length;
    expect(await check(ruleId)).toBe('GUARDIAN_WALLET_REVOKED');
    expect(guardians.calls).toHaveLength(reads);
    expect(await row(ruleId)).toMatchObject({ state: 'PAUSED', last_outcome: 'GUARDIAN_WALLET_REVOKED', trigger_state: { epoch: 1 } });
    expect(await alerts(ruleId)).toMatchObject([{ outcome: 'GUARDIAN_WALLET_REVOKED' }]);
    expect((await alerts(ruleId))[0]!.state).not.toBe('PENDING_OWNER');
    expect((await told()).filter(item => item.payload.event)).toEqual([]);
    expect((await service.overview(OWNER_A)).rules[0]!.guardian).toMatchObject({ attention: 'REVOKED' });
    const version = Number((await row(ruleId)).version);
    expect(await refusal(service.setState(OWNER_A, ruleId, version, 'RESUME'))).toBe('GUARDIAN_WALLET_REVOKED');
    // In another account it is as gone as in none.
    await hold(OWNER_A, OTHER_ACCOUNT);
    expect(await refusal(service.setState(OWNER_A, ruleId, version, 'RESUME'))).toBe('GUARDIAN_WALLET_REVOKED');
    h.advance(120 * MIN); await dispatch(h);
    expect(guardians.calls).toHaveLength(reads);

    await release(OWNER_A); await hold(OWNER_A);
    expect((await service.overview(OWNER_A)).rules[0]!.guardian).toMatchObject({ attention: null });
    expect(await service.setState(OWNER_A, ruleId, version, 'RESUME')).toMatchObject({ state: 'ACTIVE' });
    // What it had told of was already told: resuming repeats nothing.
    expect(await check(ruleId)).toBe('CONDITION_STILL_MET');
    expect(h.lines.filter(line => line.includes('automation.guardian_revoked'))).toEqual([JSON.stringify({ event: 'automation.guardian_revoked', rule: ruleId, guardian: 'LENDING' })]);
    quiet();
  });

  it('a database that does not answer is asked again: nothing is read, stopped or recorded', async () => {
    await hold(OWNER_A);
    const { h, guardians, check, deps, service } = start();
    guardians.see(observed(health('2')));
    const { ruleId } = await service.create(OWNER_A, input(), undefined, ACCOUNT);
    await check(ruleId);
    guardians.see(observed(health('1.1'))); h.set((await row(ruleId)).next_evaluation_at!);
    const before = [await row(ruleId), await outcomes(ruleId), guardians.calls.length];
    await expect(evaluateRule(deps({ authorized: async () => { throw new Error('connection refused'); } }), ruleId)).rejects.toThrow('connection refused');
    expect([await row(ruleId), await outcomes(ruleId), guardians.calls.length]).toEqual(before);
    // A process that was never told how to ask does not read the wallet either, and does not say that it left.
    const untold: Partial<EvaluatorDeps> & EvaluatorDeps = deps(); Reflect.deleteProperty(untold, 'authorized');
    await evaluateRule(untold, ruleId);
    expect([await row(ruleId), guardians.calls.length]).toMatchObject([{ state: 'ACTIVE', last_outcome: 'CONDITION_UNKNOWN' }, before[2]]);
    expect(await check(ruleId)).toBe('TRIGGERED');
  });

  it('two owners with the same Guardian id share nothing: each one has its own rule, reads, alerts and history', async () => {
    const { guardians, check, service } = start(), shared = input();
    guardians.see(observed(health('2')));
    const mine = await service.create(OWNER_A, shared), theirs = await service.create(OWNER_B, shared);
    expect(mine.guardian!.id).toBe(theirs.guardian!.id);
    guardians.calls.length = 0;
    guardians.see(observed(health('1.2')));
    await check(mine.ruleId);
    // Both were due in this sweep, each by itself.
    expect(guardians.calls.map(call => call.owner).sort()).toEqual([OWNER_A.address, OWNER_B.address]);
    const [alert] = await alerts(mine.ruleId), seen = await service.overview(OWNER_B);
    expect([seen.rules.map(rule => rule.ruleId), seen.pending.map(o => o.ruleId)]).toEqual([[theirs.ruleId], [theirs.ruleId]]);
    expect(await Promise.all([service.history(OWNER_B, mine.ruleId), service.setState(OWNER_B, mine.ruleId, 1, 'PAUSE'), service.edit(OWNER_B, mine.ruleId, 1, shared, true), service.dismiss(OWNER_B, alert!.occurrence_id)].map(refusal)))
      .toEqual(['AUTOMATION_NOT_FOUND', 'AUTOMATION_NOT_FOUND', 'AUTOMATION_NOT_FOUND', 'AUTOMATION_OCCURRENCE_NOT_FOUND']);
    expect(await row(mine.ruleId)).toMatchObject({ state: 'ACTIVE', version: '1' });
  });
});

describe('what an operator sees', () => {
  it('a Guardian doing its work is no issue; one that cannot read its wallet is, and neither says whose it is', async () => {
    await hold(OWNER_A);
    const { h, check, service } = start(), { ruleId } = await service.create(OWNER_A, input('LIQUIDITY', { mode: 'MONITOR' }), undefined, ACCOUNT), out = (value: string) => observed(target(pool(4021), { c1: value }));
    const told = await service.create(OWNER_A, input('LIQUIDITY', { recovery: true }), undefined, ACCOUNT), from = h.now(), seen = async () => automationAnalytics(t.db, 'default', { from, to: new Date(h.now().getTime() + MIN) }, h.now());
    await check(ruleId, out('0')); await check(ruleId, out('1')); await check(ruleId, observed()); await check(told.ruleId, out('0')); await check(told.ruleId, out('1'));
    await h.store.recordPrepared(OWNER_A, told.ruleId, null, { recipe: 'EXIT', target: '1a2b3c4d' }, h.now());
    await release(OWNER_A); await check(ruleId); await check(told.ruleId);
    const quiet = await seen();
    expect(quiet.evaluations.byOutcome.map(item => item.key)).toEqual(expect.arrayContaining(['CONDITION_MET', 'REARMED', 'GUARDIAN_POSITION_CLOSED', 'TRIGGERED', 'GUARDIAN_PREPARED', 'GUARDIAN_WALLET_REVOKED']));
    expect(quiet.issues.filter(issue => !issue.code.startsWith('AUTOMATION_'))).toEqual([]);
    const other = await service.create(OWNER_B, input());
    await check(other.ruleId, unavailable());
    const later = await seen();
    expect(later.issues.filter(issue => !issue.code.startsWith('AUTOMATION_'))).toEqual([{ source: 'EVALUATION', code: 'CONDITION_UNKNOWN', count: 1, lastAt: h.now().toISOString() }]);
    expect(JSON.stringify(later)).not.toMatch(/0x|acct_|grd_|aut_|occ_/);
  });
});

describe('what is kept and what starts over', () => {
  it('pausing and resuming tell nobody again; changing the condition does; a new name neither reads nor forgets', async () => {
    const { h, guardians, check, service } = start(), sent = input(), { ruleId } = await service.create(OWNER_A, sent);
    await check(ruleId, observed(health('1.2')));
    const guard = (await row(ruleId)).trigger_state.guard;
    let { version } = await service.setState(OWNER_A, ruleId, 1, 'PAUSE');
    h.advance(30 * MIN);
    ({ version } = await service.setState(OWNER_A, ruleId, version, 'RESUME'));
    expect((await row(ruleId)).trigger_state.guard).toEqual(guard);
    expect(await check(ruleId)).toBe('CONDITION_STILL_MET');

    const reads = guardians.calls.length, renamed = await service.edit(OWNER_A, ruleId, version, { ...sent, name: 'The loan' }, true);
    expect(renamed).toMatchObject({ name: 'The loan', guardian: { attention: 'ALERT' } });
    expect(guardians.calls).toHaveLength(reads);
    expect(await check(ruleId)).toBe('CONDITION_STILL_MET');
    expect(await alerts(ruleId)).toMatchObject([{ trigger_key: 'price:1', state: 'PENDING_OWNER' }]);

    // "Below 1.4" is another question, so its answer is news. The alert of the old one ended with the edit.
    const changed = { ...sent, name: 'The loan', guardian: { ...sent.guardian, expression: tree(is('c1', 'HEALTH_FACTOR', 'LT', '1.4')) } };
    expect(await service.edit(OWNER_A, ruleId, renamed.version, changed, true)).toMatchObject({ guardian: { text: { EN: 'health factor is below 1.4' }, report: { targets: [{ alerted: false }] } } });
    expect((await row(ruleId)).trigger_state).not.toHaveProperty('guard');
    expect(await check(ruleId)).toBe('TRIGGERED');
    // Numbered on from the ones before: a key is never used twice.
    expect(await alerts(ruleId)).toMatchObject([{ trigger_key: 'price:1', outcome: 'AUTOMATION_EDITED' }, { trigger_key: 'price:2', state: 'PENDING_OWNER' }]);
  });

  it('a liquidation is an alert of its own, and ends the one about the danger before it', async () => {
    await linkChat(OWNER_A);
    const { check, service, quiet } = start(), { ruleId } = await service.create(OWNER_A, input('LENDING', { cooldownMinutes: 360 }));
    await check(ruleId, observed(health('1.2')));
    expect(await check(ruleId, observed(target(aave(), { c1: { ok: false, code: 'POSITION_LIQUIDATED' } }, 'LIQUIDATED')))).toBe('TRIGGERED');
    expect(await alerts(ruleId)).toMatchObject([{ trigger_key: 'price:1', state: 'COMPLETED', outcome: 'POSITION_LIQUIDATED' }, { trigger_key: 'price:2', state: 'PENDING_OWNER' }]);
    // Two alerts are told, and nothing of the first one is said to be back to normal.
    expect((await told()).map(item => item.payload)).toEqual((await alerts(ruleId)).map(alert => ({ occurrenceId: alert.occurrence_id })));
    quiet();
  });

  it('a log says that a Guardian was checked and never what the check found', async () => {
    const { h, check, service } = start(), { ruleId } = await service.create(OWNER_A, input()), from = h.lines.length;
    for (const seen of [observed(health('2')), observed(health('1.2')), observed(health('1.1')), partial(health(null)), observed(health('1.9')), observed()]) await check(ruleId, seen);
    const lines = h.lines.slice(from).map(line => JSON.parse(line) as { event: string; outcome?: string; rule?: string }).filter(line => line.rule === ruleId);
    expect(new Set(lines.map(line => `${line.event} ${line.outcome}`))).toEqual(new Set(['automation.evaluated GUARDIAN_CHECKED']));
    expect(lines).toHaveLength(6);
    for (const line of lines) expect(line).not.toHaveProperty('duplicate');
  });

  it('what its owner did to it is read by itself, however much its checks recorded since', async () => {
    const { service } = start(), { ruleId, version } = await service.create(OWNER_A, input()), paused = await service.setState(OWNER_A, ruleId, version, 'PAUSE');
    await service.setState(OWNER_A, ruleId, paused.version, 'RESUME');
    const steps = async () => (await service.history(OWNER_A, ruleId)).steps!.map(step => step.outcome), before = await steps();
    expect(before).toEqual(['AUTOMATION_RESUMED', 'AUTOMATION_PAUSED']);
    await t.db.query(`INSERT INTO automation_evaluations (tenant_id, rule_id, at, outcome) SELECT 'default', $1, now() + make_interval(mins => n), CASE n % 2 WHEN 0 THEN 'REARMED' ELSE 'TRIGGERED' END FROM generate_series(1, 120) n`, [ruleId]);
    const history = await service.history(OWNER_A, ruleId);
    expect([history.entries.length, history.entries.some(entry => entry.outcome === 'AUTOMATION_PAUSED')]).toEqual([100, false]);
    expect(await steps()).toEqual(before);
  });

  it('one that an older worker put off is taken up again by the next sweep of a worker that can read it, and never in a loop', async () => {
    const { h, guardians, service } = start(), { ruleId } = await service.create(OWNER_A, input());
    guardians.see(observed(health('1.2')));
    // What the older worker leaves: checked now, not understood, and again in an hour.
    const older = async () => { await t.db.query(`UPDATE automation_rules SET last_outcome = 'CONDITION_UNSUPPORTED', last_evaluation_at = $2, next_evaluation_at = $3 WHERE rule_id = $1`, [ruleId, h.now(), new Date(h.now().getTime() + 3_600_000)]); };
    await older();
    h.advance(4 * 60_000); await dispatch(h);
    expect((await row(ruleId)).last_outcome).toBe('CONDITION_UNSUPPORTED');
    h.advance(60_000); await dispatch(h);
    expect((await row(ruleId)).last_outcome).toBe('TRIGGERED');
    // One that this worker cannot read either is looked at every five minutes, and reads no wallet.
    const future = { ...(await row(ruleId)).definition.guardian as object, version: 2 };
    await t.db.transaction(async tx => { await tx.query(`SELECT set_config('flofi.edit_rule', $1, true)`, [ruleId]); await tx.query(`UPDATE automation_rules SET definition = jsonb_set(definition, '{guardian}', $2::jsonb), version = version + 1 WHERE rule_id = $1`, [ruleId, JSON.stringify(future)]); });
    await older();
    const reads = guardians.calls.length, looks = [];
    for (let i = 0; i < 6; i++) { h.advance(2 * 60_000); await dispatch(h); looks.push((await row(ruleId)).last_evaluation_at!.getTime()); }
    expect([new Set(looks).size, guardians.calls.length - reads]).toEqual([3, 0]);
  });

  it('an older process answers that it needs a newer one and changes nothing; so does this one for a Guardian from the future', async () => {
    const { h, guardians, check, deps, service } = start(), { ruleId } = await service.create(OWNER_A, input());
    await check(ruleId, observed(health('1.2')));
    const { trigger_state, last_observation } = await row(ruleId), reads = guardians.calls.length;
    // What an evaluator from before Guardians finds in the row: no condition, no expression, and a key it does not know.
    const store = deps().store, hide = <T extends RuleRecord | null>(rule: T): T => { const copy = structuredClone(rule); if (copy) Reflect.deleteProperty(copy.definition, 'guardian'); return copy; };
    const older: EvaluatorDeps = { ...deps(), store: { ...store, ruleById: async key => hide(await store.ruleById(key)), evaluate: (key, now, decide, ...rest) => store.evaluate(key, now, (locked, reads_) => decide(hide(locked), reads_), ...rest) } };
    h.set((await row(ruleId)).next_evaluation_at!);
    await evaluateRule(older, ruleId);
    expect(await row(ruleId)).toMatchObject({ state: 'ACTIVE', last_outcome: 'CONDITION_UNSUPPORTED', trigger_state, last_observation });
    expect(guardians.calls).toHaveLength(reads);
    // The new process takes over where the last one that understood it left off.
    expect(await check(ruleId)).toBe('CONDITION_STILL_MET');
    expect(await alerts(ruleId)).toHaveLength(1);

    const future = { ...(await row(ruleId)).definition.guardian as object, version: 2, somethingNew: true };
    await t.db.transaction(async tx => { await tx.query(`SELECT set_config('flofi.edit_rule', $1, true)`, [ruleId]); await tx.query(`UPDATE automation_rules SET definition = jsonb_set(definition, '{guardian}', $2::jsonb), version = version + 1 WHERE rule_id = $1`, [ruleId, JSON.stringify(future)]); });
    expect(await check(ruleId, observed(health('1.1')))).toBe('CONDITION_UNSUPPORTED');
    expect((await row(ruleId)).trigger_state).toEqual(trigger_state);
    const { rules: [rule] } = await service.overview(OWNER_A);
    expect(rule).toMatchObject({ ruleId, guardian: null });
    // It is listed and can be stopped; it is never overwritten by what this version understands of it.
    expect(await refusal(service.edit(OWNER_A, ruleId, rule!.version, input(), true))).toBe('CONDITION_UNSUPPORTED');
    expect(await service.setState(OWNER_A, ruleId, rule!.version, 'ARCHIVE')).toMatchObject({ state: 'ARCHIVED' });
  });

  it('a process with no room to read asks again in a minute and says nothing; after three times it says what it could not read', async () => {
    const { h, guardians, check, service } = start(), { ruleId } = await service.create(OWNER_A, input());
    await check(ruleId, observed(health('2')));
    const { last_evaluation_at, last_observation } = await row(ruleId);
    for (let i = 0; i < 3; i++) {
      expect(await check(ruleId, busy())).toBe('CONDITION_NOT_MET');
      expect(await row(ruleId)).toMatchObject({ last_evaluation_at, last_observation });
      expect((await row(ruleId)).next_evaluation_at!.getTime() - h.now().getTime()).toBe(MIN);
    }
    expect(await check(ruleId)).toBe('CONDITION_UNKNOWN');
    expect(await outcomes(ruleId)).toEqual(['AUTOMATION_CREATED', 'CONDITION_NOT_MET', 'CONDITION_UNKNOWN']);
    guardians.see(observed(health('1.2')));
    expect(await check(ruleId)).toBe('TRIGGERED');
  });

  it('one that could not read three times in a row says so, still says what it had told of, and goes quiet again with the first reading', async () => {
    const { check, service } = start(), calm = await service.create(OWNER_A, input()), told = await service.create(OWNER_A, input('LENDING', { expression: tree(is('c1', 'HEALTH_FACTOR', 'LT', '2.5')) }, 'Told'));
    // Two rules of one wallet, due together: each sweep checks both.
    const after = async (seen: GuardianObserved, times: number) => { for (let i = 0; i < times; i++) await check(calm.ruleId, seen); expect((await row(told.ruleId)).last_evaluation_at).toEqual((await row(calm.ruleId)).last_evaluation_at);
      return Object.fromEntries((await service.overview(OWNER_A)).rules.map(rule => [rule.name, rule.guardian!.attention])); };
    expect(await after(observed(health('2')), 1)).toEqual({ 'My loan': null, Told: 'ALERT' });
    expect(await after(unavailable(), 2)).toEqual({ 'My loan': null, Told: 'ALERT' });
    expect(await after(unavailable(), 1)).toEqual({ 'My loan': 'UNREAD', Told: 'ALERT' });
    expect(await after(observed(health('3')), 1)).toEqual({ 'My loan': null, Told: null });
  });

  it('the most a Guardian can hold fits the row PostgreSQL keeps, by its own count of bytes', async () => {
    const { guardians, check, service } = start();
    // Ten pools, each with a clock running, a figure to compare a change with, an alert that was told and a cooldown; long ids, and more pools than are followed.
    const root = any('o', all('a', held('s', 60, is('c1', 'POSITION_USD', 'GT', '1')), is('c2', 'POOL_TVL_USD', 'LTE', '-10', { change: true })), is('c3', 'IN_RANGE', 'LT', '1'));
    const { ruleId } = await service.create(OWNER_A, input('LIQUIDITY', { expression: tree(root, 15), cooldownMinutes: 1_440, recovery: true }));
    const wide = (n: number) => target(pool(`1000000${n}`, 'arbitrum-one'), { c1: `123456789.12345${n}`, c2: `98765.12345${n}`, c3: '0' });
    guardians.see({ ...observed(...Array.from({ length: GUARDIAN_LIMITS.targets + 5 }, (_, n) => wide(n))) });
    await check(ruleId); await check(ruleId);
    const { rows: [size] } = await t.db.query<{ state: number; report: number }>('SELECT octet_length(trigger_state::text) AS state, octet_length(last_observation::text) AS report FROM automation_rules WHERE rule_id = $1', [ruleId]);
    const { trigger_state, last_observation, last_outcome } = await row(ruleId);
    expect(last_outcome).toBe('CONDITION_STILL_MET');
    // The count this code makes before it writes is the one the table checks.
    expect([size!.state, size!.report]).toEqual([jsonbBytes(trigger_state), jsonbBytes(last_observation)]);
    expect(size!.state).toBeLessThanOrEqual(GUARD_BYTES); expect(size!.report).toBeLessThanOrEqual(REPORT_BYTES);
    const { report } = (await service.overview(OWNER_A)).rules[0]!.guardian!;
    expect([report!.targets.length + report!.untracked, report!.targets.every(item => item.alerted && item.readings.length === 3)]).toEqual([15, true]);
  });
});
