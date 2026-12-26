// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-STRATEGY-INTELLIGENCE-002 (P05, P09) on a disposable loopback PostgreSQL at schema 48: a Guardian of an allocation from the request to its prepared swaps. What the wallets hold and what builds a workflow are
 * scripted (evidence MOCKED); nothing here can sign or submit.
 *
 *   whose        every wallet of the portfolio is the account's, asked for as it is saved, at each check and as a workflow is prepared
 *   when         on its schedule, in its own time zone; a check that read nothing tries again within the hour, and never a month later
 *   preparing    one wallet on one network, chosen by its owner when there are several; exactly the swaps of the read made then, or the ones they pressed
 */
import { readFile } from 'node:fs/promises';
import { CERTIFIED_FORWARD_MIGRATIONS, createLogger, createPostgresWorkQueue, forwardMigrationSqlUrl, loadMigrations, migrate, type Migration } from '@defi-workflow-engine/cloud-runtime';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestDatabase, type TestDatabase } from '../../../../packages/cloud-runtime/test/pg-harness.ts';
import { guardianAutomation } from '../domain/guardian-view.ts';
import { automationHarness, OWNER_A, OWNER_B } from './automation.test-harness.ts';
import { dispatchAutomations } from './dispatch.ts';
import { scriptedGuardians, target, unavailable } from './guardian-evaluator.test-harness.ts';
import { guardianPreset, targetMark, type AllocationSwaps, type Guardian, type GuardianObserved, type GuardianOwner, type GuardianScope } from './guardian.ts';
import { runAutomationOperation } from './operations.ts';
import type { PreparationRefused, PrepareGuardian } from './service.ts';
import type { Owner } from './store.ts';
import type { PreparedWorkflowView } from './views.ts';

const OWNER_C: Owner = { namespace: 'eip155', address: '0x' + 'c3'.repeat(20) };
const ACCOUNT = `acct_${'1'.repeat(32)}`, OTHER = `acct_${'2'.repeat(32)}`, silent = createLogger({ service: 'test', sink: () => undefined }), USDC = 'base:0x833589fcd6edb6e08f4c7c32d4f71b54bda02913', MARK = targetMark('portfolio');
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
  await t.db.query(`INSERT INTO flofi_accounts (tenant_id, account_id) VALUES ('default', $1), ('default', $2)`, [ACCOUNT, OTHER]);
});
const hold = (owner: Owner, account = ACCOUNT) => t.db.query(`INSERT INTO flofi_account_wallets (tenant_id, ecosystem, address, account_id, origin, provider, provider_name, export, label)
  VALUES ('default', 'EVM', $1, $2, 'EXTERNAL', 'io.metamask', 'MetaMask', 'NONE', 'MetaMask')`, [owner.address, account]);
const leave = (owner: Owner) => t.db.query('DELETE FROM flofi_account_wallets WHERE address = $1', [owner.address]);
const refusal = (work: Promise<unknown>) => work.then(() => 'NO_REFUSAL', (e: Error) => e.message);
const own = ({ namespace, address }: Owner): GuardianOwner => ({ namespace: namespace as GuardianOwner['namespace'], address }), A = own(OWNER_A), B = own(OWNER_B);
const scope = (...wallets: GuardianOwner[]): GuardianScope => ({ kind: 'PORTFOLIO', wallets, target: [{ coin: 'BTC', bps: 5_000 }, { coin: 'ETH', bps: 3_000 }, { coin: 'SOL', bps: 2_000 }], only: false });
let id = 0;
const input = (over: Partial<Guardian> = {}, timezone = 'America/Sao_Paulo') => guardianAutomation({ name: 'Allocation Guardian', timezone, type: 'ALLOCATION', ...guardianPreset('ALLOCATION'), mode: 'PREPARE', scope: scope(A), recipe: { kind: 'ALLOCATE', slippageBps: 50 },
  schedule: { frequency: 'MONTHLY', weekday: null, time: '09:00', monthDays: [1] }, ...over }, `grd_${String.fromCharCode(97 + (id++ % 26)).repeat(26)}`);
const swapsOf = (wallet: GuardianOwner, network: string, units = '3000000000'): AllocationSwaps => ({ wallet, network, usd: '3000.00', label: 'USDC → ETH', swaps: [{ sell: USDC.replace('base', network), buy: `${network}:native`, units }] });
/** What a check finds: how far the portfolio is, and the swaps there would be. */
const found = (drift: string | null, ...swaps: readonly AllocationSwaps[]): GuardianObserved => ({ scan: 'COMPLETE', code: null, swaps, targets: [target({ key: 'portfolio', label: '50% BTC, 30% ETH, 20% SOL', network: 'portfolio', protocol: null, positionId: null, asset: null, symbol: 'ETH' }, { c1: drift })] });
function start() {
  const guardians = scriptedGuardians(), prepare = vi.fn<PrepareGuardian>(async asked => ({ ok: true, value: { recipe: asked.recipe.kind, owner: asked.owner, network: asked.target.network, command: { kind: 'CREATE' } as never, stage: { step: 1, of: 1 }, steps: [], figures: [], limits: [], observedAt: asked.now.toISOString() } satisfies PreparedWorkflowView }));
  const h = automationHarness(t.db, { guardians: guardians.observer, prepareGuardian: prepare }), service = h.service(), row = async (ruleId: string) => (await t.db.query<{ at: Date; outcome: string; state: string }>('SELECT next_evaluation_at AS at, last_outcome AS outcome, state FROM automation_rules WHERE rule_id = $1', [ruleId])).rows[0]!;
  const check = async (ruleId: string, seen?: GuardianObserved) => { if (seen) guardians.see(seen); h.set((await row(ruleId)).at); await dispatchAutomations(h.rt(), createPostgresWorkQueue({ db: t.db, ownerId: 'w', tenantId: 'default' }), silent, 'w'); return row(ruleId); };
  const alerts = async (ruleId: string) => (await t.db.query<{ state: string }>('SELECT state FROM automation_occurrences WHERE rule_id = $1 ORDER BY created_at', [ruleId])).rows.map(o => o.state);
  return { h, guardians, prepare, service, check, row, alerts };
}

describe('whose wallets a portfolio is of', () => {
  it('the rule\'s own and others of the same account, never one that is not', async () => {
    const { service, guardians } = start(); guardians.see(found('2')); await hold(OWNER_A); await hold(OWNER_B, OTHER);
    // Somebody else's wallet: another account's, or asked for without an account at all. Nothing is read of it.
    expect(await refusal(service.create(OWNER_A, input({ scope: scope(A, B) }), undefined, ACCOUNT))).toBe('GUARDIAN_WALLET_NOT_IN_ACCOUNT'); expect(await refusal(service.create(OWNER_A, input({ scope: scope(A, B) })))).toBe('GUARDIAN_WALLET_NOT_IN_ACCOUNT');
    expect(await refusal(service.create(OWNER_A, input({ scope: scope(B) }), undefined, ACCOUNT))).toBe('GUARDIAN_SCOPE_INVALID'); expect(await refusal(service.preview(OWNER_A, input({ scope: scope(A, B) }), ACCOUNT))).toBe('GUARDIAN_WALLET_NOT_IN_ACCOUNT');
    expect(guardians.calls).toEqual([]); expect((await t.db.query('SELECT 1 FROM automation_rules')).rowCount).toBe(0);
    await leave(OWNER_B); await hold(OWNER_B);
    const sent = input({ scope: scope(A, B) }), { ruleId } = await service.create(OWNER_A, sent, undefined, ACCOUNT); expect((await service.overview(OWNER_B)).rules).toEqual([]); expect((await service.overview(OWNER_A)).rules.map(rule => rule.ruleId)).toEqual([ruleId]);
    // An edit brings in no wallet a creation could not.
    // Whoever proved this wallet alone changes nothing of the others, and is not told which address is of the account: the account on record is no proof of who asks.
    const more = { ...sent, guardian: { ...sent.guardian, scope: scope(A, own(OWNER_C)) } }, calls = guardians.calls.length; for (const [value, account] of [[more, null], [more, OTHER], [{ ...sent, guardian: { ...sent.guardian, scope: scope(A) } }, null]] as const) expect(await refusal(service.edit(OWNER_A, ruleId, 1, value, true, account))).toBe('ACCOUNT_SESSION_REQUIRED');
    expect(guardians.calls).toHaveLength(calls);
    await leave(OWNER_B); expect(await refusal(service.edit(OWNER_A, ruleId, 1, { ...sent, guardian: { ...sent.guardian, mode: 'NOTIFY', recipe: null } }, true, ACCOUNT))).toBe('GUARDIAN_WALLET_NOT_IN_ACCOUNT');
  });
  it('one that left the account ends it at the next check, whole: a share of what is left would be another number', async () => {
    const { service, guardians, check, row, alerts } = start(); guardians.see(found('2')); await hold(OWNER_A); await hold(OWNER_B);
    const { ruleId } = await service.create(OWNER_A, input({ scope: scope(A, B) }), undefined, ACCOUNT); await leave(OWNER_B); guardians.calls.length = 0;
    await check(ruleId, found('30')); expect(guardians.calls).toEqual([]); expect(await row(ruleId)).toMatchObject({ state: 'PAUSED', outcome: 'GUARDIAN_WALLET_REVOKED' }); expect(await alerts(ruleId)).toEqual([]);
    expect(await refusal(service.guardianPrepare(OWNER_A, { from: 'RULE', ruleId, target: MARK }, ACCOUNT))).toBe('GUARDIAN_WALLET_REVOKED');
    // Its own wallet never left: it still says why it stopped, until every one is back.
    const attention = async () => (await service.overview(OWNER_A, ACCOUNT)).rules[0]!.guardian!.attention; expect(await attention()).toBe('REVOKED'); await hold(OWNER_B); expect(await attention()).toBeNull();
  });
});

describe('when it looks', () => {
  it('first at the next run of its schedule, in its own zone, and then once a month: one alert for each run that finds it away', async () => {
    const { service, h, guardians, check, row, alerts } = start(); guardians.see(found('12.5'));
    const { ruleId } = await service.create(OWNER_A, input()); expect(h.now().toISOString()).toBe('2026-10-08T10:00:00.000Z'); expect((await row(ruleId)).at.toISOString()).toBe('2026-11-01T12:00:00.000Z');
    expect((await check(ruleId)).at.toISOString()).toBe('2026-12-01T12:00:00.000Z'); expect(await alerts(ruleId)).toEqual(['PENDING_OWNER']);
    // The worker that runs twice for the same moment does nothing the second time.
    await dispatchAutomations(h.rt(), createPostgresWorkQueue({ db: t.db, ownerId: 'w2', tenantId: 'default' }), silent, 'w2'); expect(await alerts(ruleId)).toHaveLength(1);
    await check(ruleId); expect((await alerts(ruleId)).filter(state => state === 'PENDING_OWNER')).toHaveLength(1); expect(await alerts(ruleId)).toHaveLength(2);
    await check(ruleId, found('1')); expect(await alerts(ruleId)).toHaveLength(2); expect((await alerts(ruleId)).includes('PENDING_OWNER')).toBe(false);
  });
  it('again within the hour when it could not read everything, and tells nobody of what it does not know', async () => {
    const { service, guardians, check, alerts } = start(); guardians.see(found('1')); const { ruleId } = await service.create(OWNER_A, input());
    const blind = await check(ruleId, unavailable()); expect(blind).toMatchObject({ outcome: 'CONDITION_UNKNOWN' }); expect(blind.at.toISOString()).toBe('2026-11-01T13:00:00.000Z'); expect(await alerts(ruleId)).toEqual([]);
    expect((await check(ruleId, found('9'))).at.toISOString()).toBe('2026-12-01T12:00:00.000Z'); expect(await alerts(ruleId)).toEqual(['PENDING_OWNER']);
    // A day of tries and no more: then it waits for its next run.
    let last = await check(ruleId, unavailable()); for (let i = 1; i < 12; i++) last = await check(ruleId); expect(last.at.toISOString()).toBe('2026-12-02T00:00:00.000Z'); expect((await check(ruleId)).at.toISOString()).toBe('2027-01-01T12:00:00.000Z');
    // The next run has tries of its own.
    expect((await check(ruleId)).at.toISOString()).toBe('2027-01-01T13:00:00.000Z');
  });
  it('a change that leaves the schedule alone takes nothing from a run that is being tried again', async () => {
    const { service, guardians, check, row } = start(); guardians.see(found('1')); const sent = input(), { ruleId } = await service.create(OWNER_A, sent); await check(ruleId, unavailable()); expect((await row(ruleId)).at.toISOString()).toBe('2026-11-01T13:00:00.000Z'); guardians.see(found('1'));
    const wider = { ...sent, guardian: { ...sent.guardian, recipe: { kind: 'ALLOCATE' as const, slippageBps: 100 } } }, { version } = await service.edit(OWNER_A, ruleId, 1, wider, true); expect((await row(ruleId)).at.toISOString()).toBe('2026-11-01T13:00:00.000Z');
    await service.edit(OWNER_A, ruleId, version, { ...wider, guardian: { ...wider.guardian, schedule: { frequency: 'MONTHLY', weekday: null, time: '09:00', monthDays: [20] } } }, true); expect((await row(ruleId)).at.toISOString()).toBe('2026-11-20T12:00:00.000Z');
  });
  it('every day, and still away: the earlier alert lapsed when the next one is told, and nobody reads of a liquidation', async () => {
    const { service, guardians, check } = start(); guardians.see(found('12')); const { ruleId } = await service.create(OWNER_A, input({ schedule: { frequency: 'DAILY', weekday: null, time: '09:00' } }));
    for (let day = 0; day < 4; day++) await check(ruleId, found('12')); const { rows } = await t.db.query<{ state: string; outcome: string | null }>('SELECT state, outcome FROM automation_occurrences WHERE rule_id = $1 ORDER BY created_at', [ruleId]);
    expect(rows).toHaveLength(2); expect(rows[0]).toEqual({ state: 'EXPIRED', outcome: 'OCCURRENCE_EXPIRED' }); expect(rows[1]).toMatchObject({ state: 'PENDING_OWNER' });
  });
  it('what it found before its wallets changed is told of no more: those figures were of another portfolio', async () => {
    const { h, service, guardians, check } = start(); guardians.see(found('1')); await hold(OWNER_A); await hold(OWNER_B); const sent = input({ scope: scope(A, B) }), { ruleId } = await service.create(OWNER_A, sent, undefined, ACCOUNT); await check(ruleId, found('31.7')); h.advance(60_000);
    const figures = async () => JSON.stringify([await service.history(OWNER_A, ruleId), await service.overview(OWNER_A, ACCOUNT)]); expect(await figures()).toContain('31.7'); guardians.see(found('1'));
    await service.edit(OWNER_A, ruleId, 1, { ...sent, guardian: { ...sent.guardian, scope: scope(A) } }, true, ACCOUNT); expect(await figures()).not.toContain('31.7'); expect((await service.history(OWNER_A, ruleId)).entries.map(entry => entry.outcome)).toContain('TRIGGERED');
  });
  it('a new target, a new day and a pause are kept, and resuming waits for the next run', async () => {
    const { service, guardians, row } = start(); guardians.see(found('1')); const sent = input(), { ruleId } = await service.create(OWNER_A, sent);
    const edited = await service.edit(OWNER_A, ruleId, 1, { ...sent, guardian: { ...sent.guardian, schedule: { frequency: 'MONTHLY', weekday: null, time: '18:30', monthDays: [15] }, scope: { ...scope(A), target: [{ coin: 'BTC', bps: 4_000 }, { coin: 'ETH', bps: 6_000 }] } } }, true);
    expect(edited.guardian).toMatchObject({ scope: { target: [{ coin: 'BTC', bps: 4_000 }, { coin: 'ETH', bps: 6_000 }] }, schedule: { monthDays: [15] } }); expect((await row(ruleId)).at.toISOString()).toBe('2026-10-15T21:30:00.000Z');
    const paused = await service.setState(OWNER_A, ruleId, edited.version, 'PAUSE'); await service.setState(OWNER_A, ruleId, paused.version, 'RESUME'); expect((await row(ruleId)).at.toISOString()).toBe('2026-10-15T21:30:00.000Z');
  });
});

describe('preparing its swaps', () => {
  const alerted = async (...places: readonly AllocationSwaps[]) => { const s = start(); s.guardians.see(found('1')); await hold(OWNER_A); await hold(OWNER_B); const { ruleId } = await s.service.create(OWNER_A, input({ scope: scope(A, B) }), undefined, ACCOUNT);
    await s.check(ruleId, found('30', ...places)); const [alert] = (await s.service.overview(OWNER_A)).pending; return { ...s, ruleId, from: { from: 'OCCURRENCE' as const, occurrenceId: alert!.occurrenceId, target: null } }; };
  it('reads everything again and prepares exactly the swaps of now, in the wallet that holds what is sold', async () => {
    const s = await alerted(swapsOf(B, 'base')); s.guardians.see(found('28', swapsOf(B, 'base', '2500000000')));
    // The other wallet's swaps are for the account that holds both, never for whoever proved one of them.
    for (const account of [null, OTHER]) expect(await refusal(s.service.guardianPrepare(OWNER_A, s.from, account))).toBe('ACCOUNT_SESSION_REQUIRED'); expect(s.prepare).not.toHaveBeenCalled();
    expect(await s.service.guardianPrepare(OWNER_A, s.from, ACCOUNT)).toMatchObject({ recipe: 'ALLOCATE', owner: B, network: 'base' });
    expect(s.prepare).toHaveBeenCalledTimes(1); expect(s.prepare.mock.calls[0]![0]).toMatchObject({ owner: B, recipe: { kind: 'ALLOCATE', slippageBps: 50 }, swaps: [{ sell: USDC, buy: 'base:native', units: '2500000000' }] });
    // What is kept of it has no amount, asset or wallet of theirs.
    expect(JSON.stringify((await t.db.query(`SELECT detail FROM automation_evaluations WHERE outcome = 'WORKFLOW_PREPARED' OR detail::text LIKE '%ALLOCATE%'`)).rows)).not.toMatch(/2500000000|833589|0x/i); expect(s.h.lines.join('\n')).not.toMatch(/2500000000|USDC|3000\.00/);
  });
  it('asks which first when there are several, and prepares nothing that is not there any more, or is back inside what they accept', async () => {
    const s = await alerted(swapsOf(A, 'base'), swapsOf(B, 'arbitrum-one')), ask = (market?: string) => s.service.guardianPrepare(OWNER_A, { ...s.from, ...market ? { choice: { asset: null, market } } : {} }, ACCOUNT);
    const open = await ask().then(() => null, (error: PreparationRefused) => [error.message, error.detail.choices?.map(({ market, label }) => [market, label.EN])]); expect(open).toEqual(['GUARDIAN_PREPARE_CHOOSE_PLACE', [[`base|eip155:${A.address}`, 'Base: USDC → ETH'], [`arbitrum-one|eip155:${B.address}`, 'Arbitrum One: USDC → ETH']]]);
    expect(await ask(`arbitrum-one|eip155:${B.address}`)).toMatchObject({ owner: B, network: 'arbitrum-one' }); expect(await refusal(ask(`ethereum|eip155:${B.address}`))).toBe('GUARDIAN_PREPARE_PLACE_GONE');
    s.guardians.see(found('30')); expect(await refusal(ask())).toBe('GUARDIAN_PREPARE_NO_SWAP'); s.guardians.see(found('2', swapsOf(A, 'base'))); expect(await refusal(ask())).toBe('CONDITION_NO_LONGER_MET'); expect(s.prepare).toHaveBeenCalledTimes(1);
  });
  it('nothing for another owner, for a wallet that left, or for an alert that ended', async () => {
    const s = await alerted(swapsOf(B, 'base')); expect(await refusal(s.service.guardianPrepare(OWNER_B, s.from))).toBe('AUTOMATION_OCCURRENCE_NOT_FOUND');
    await leave(OWNER_B); expect(await refusal(s.service.guardianPrepare(OWNER_A, s.from, ACCOUNT))).toBe('GUARDIAN_WALLET_REVOKED'); await hold(OWNER_B);
    await s.service.dismiss(OWNER_A, s.from.occurrenceId); expect(await refusal(s.service.guardianPrepare(OWNER_A, s.from))).toBe('AUTOMATION_OCCURRENCE_DISMISSED'); expect(s.prepare).not.toHaveBeenCalled();
  });
  it('the swaps a person pressed on a card go as they were shown, while what they were worked out from is recent, and only in their own closed shape', async () => {
    const { service, prepare, h } = start(), swaps = swapsOf(A, 'base').swaps, observedAt = h.now().toISOString(), pressed = { from: 'ALLOCATION', network: 'base', swaps, observedAt }, ask = (request: unknown, owner: Owner = OWNER_A) => runAutomationOperation(service, owner, 'guardianPrepare', [request]);
    expect(await ask(pressed)).toMatchObject({ recipe: 'ALLOCATE', owner: A }); expect(prepare.mock.calls[0]![0]).toMatchObject({ swaps, target: { network: 'base' } });
    for (const wrong of [{ ...pressed, owner: B }, { ...pressed, swaps: [] }, { ...pressed, swaps: [{ ...swaps[0], units: '1e9' }] }, { ...pressed, network: 'solana' }, { ...pressed, observedAt: 'now' }, { ...pressed, choice: { asset: null, market: `base|eip155:${A.address}` } }, { ...pressed, recipe: { kind: 'ALLOCATE', slippageBps: 9_999 } },
      { from: 'POSITION', network: 'base', protocol: 'Aave V3', positionId: 'eip155:8453:Aave V3', asset: null, recipe: { kind: 'ALLOCATE', slippageBps: 50 } }]) expect(await refusal(ask(wrong)), JSON.stringify(wrong)).toBe('AUTOMATION_INPUT_INVALID');
    h.advance(16 * 60_000); expect(await refusal(ask(pressed))).toBe('GUARDIAN_PREPARE_PLAN_OLD'); expect(await refusal(ask({ ...pressed, observedAt: '2027-01-01T00:00:00Z' }))).toBe('GUARDIAN_PREPARE_PLAN_OLD'); expect(prepare).toHaveBeenCalledTimes(1);
  });
});
