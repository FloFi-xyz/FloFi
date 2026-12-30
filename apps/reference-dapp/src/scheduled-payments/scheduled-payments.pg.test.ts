// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-AUTOMATION-SOLANA-003 (ADR-0014): scheduled Solana payments from the plan to the deposits back, on disposable PostgreSQL with schema 52: the real service, vault, store and runner. The network is an
 * in-memory double (MOCKED evidence) that runs the transactions FloFi really builds and fails them as Solana does.
 */
import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { certifiedForwardHistory, forwardMigrationSqlUrl, loadMigrations, migrate } from '@defi-workflow-engine/cloud-runtime';
import { createTestDatabase, type TestDatabase } from '../../../../packages/cloud-runtime/test/pg-harness.ts';
import { createAccountStore } from '../accounts/account-store.ts';
import { scheduledPaymentRoutes, scheduledPaymentSweep } from './host.ts';
import { solanaNetwork, solanaTestKey, USDC, walletSigns, type TestKey } from './network.test-harness.ts';
import { NONCE_DEPOSIT, PAYMENT_FEE } from './payment.ts';
import { createScheduledPaymentStore } from './pg-store.ts';
import { createScheduledPaymentRunner } from './runner.ts';
import { createScheduledPaymentService } from './service.ts';
import { paymentVault } from './vault.ts';
import type { PaymentInput } from './views.ts';

const HOUR = 3_600, DAY = 86_400, SOL = 10n ** 9n, tenantId = 'default';
let t: TestDatabase;
beforeEach(async () => {
  t = await createTestDatabase({ migrated: false });
  await migrate(t.db, [...await loadMigrations(), ...await Promise.all(certifiedForwardHistory(false).map(async m => ({ ...m, sql: await readFile(forwardMigrationSqlUrl(m), 'utf8') })))]);
  await t.db.query("INSERT INTO tenants (tenant_id) VALUES ('default') ON CONFLICT DO NOTHING");
});
afterEach(async () => { await t.drop(); });

function setup() {
  let at = Date.parse('2027-01-10T08:00:00Z') / 1000; const chain = solanaNetwork(() => at), owner = solanaTestKey(), payee = solanaTestKey(), key = randomBytes(32), logs: string[] = [], held: { code: string | null } = { code: null };
  chain.fund(owner.address, SOL, 100_000_000n); chain.fund(payee.address, SOL);
  const parts = { store: createScheduledPaymentStore(t.db, tenantId), vault: paymentVault(key, tenantId), rpc: chain.rpc, now: () => new Date(at * 1000) }, service = createScheduledPaymentService(parts);
  const newRunner = () => createScheduledPaymentRunner({ ...parts, paused: () => held.code, log: (event, fields) => { logs.push(JSON.stringify([event, fields])); } }), runner = newRunner();
  const input = (over: Partial<PaymentInput> = {}, dates: Partial<PaymentInput['dates']> = {}): PaymentInput => ({ recipient: payee.address, mint: USDC, amount: '25', ...over, dates: { first: '2027-01-11', time: '09:00', timezone: 'UTC', repeat: 'DAILY', count: 3, ...dates } });
  const step = async (planId: string, wallet: TestKey = owner) => { const asked = await service.prepare(owner.address, planId); return { asked, signed: asked.transactions.map(wire => walletSigns(wallet, wire)) }; };
  const setAside = async (planId: string) => { const { asked, signed } = await step(planId); expect(asked.kind).toBe('OPEN'); await service.submit(owner.address, planId, signed); expect(await service.status(owner.address, planId)).toMatchObject({ ready: true, plan: { state: 'SIGNING' } }); };
  const active = async (raw = input()) => { const { planId } = await service.create(owner.address, raw); await setAside(planId); const { asked, signed } = await step(planId); expect(asked.kind).toBe('PAY'); expect((await service.submit(owner.address, planId, signed)).state).toBe('ACTIVE'); return { planId, signed }; };
  const plan = async (planId: string) => { const found = (await service.overview(owner.address)).plans.find(p => p.planId === planId)!; return { ...found, states: found.payments.map(p => p.state), codes: found.payments.map(p => p.code) }; };
  const cipher = async () => (await t.db.query<{ signed: string | null }>('SELECT signed FROM scheduled_payments ORDER BY plan_id,position')).rows.map(r => r.signed !== null);
  return { chain, owner, payee, key, parts, service, runner, newRunner, input, step, setAside, active, plan, cipher, logs, held, /** Goes to `seconds` after the first payment's time. */ until: (seconds: number) => { at = Date.parse('2027-01-11T09:00:00Z') / 1000 + seconds; }, pass: (seconds: number) => { at += seconds; } };
}

describe('scheduled Solana payments', { timeout: 60_000 }, () => {
  it('signs every payment at once, sends each on its day and only then, and gives the deposits back', async () => {
    const s = setup(), before = s.chain.lamports(s.owner.address), { planId } = await s.active();
    expect(s.chain.nonces()).toBe(3); expect(s.chain.usdc(s.owner.address)).toBe(100_000_000n);
    // What is stored is not the signed payment, and nothing a page or a log is given has it either.
    const rows = JSON.stringify((await t.db.query('SELECT * FROM scheduled_payments')).rows); expect(rows).toContain('v1.'); expect(await s.cipher()).toEqual([true, true, true]);
    s.until(-60); await s.runner.run(); expect(s.chain.usdc(s.payee.address)).toBe(0n);
    for (let day = 0; day < 3; day++) {
      s.until(day * DAY + 5); await s.runner.run(); expect(s.chain.usdc(s.payee.address)).toBe(BigInt(day + 1) * 25_000_000n);
      s.pass(40); await s.runner.run(); expect((await s.plan(planId)).states[day]).toBe('PAID');
      const sent = s.chain.state.sends; await s.runner.run(); expect(s.chain.state.sends).toBe(sent);
    }
    expect(await s.cipher()).toEqual([false, false, false]); expect((await s.plan(planId)).state).toBe('FINISHED');
    const { asked, signed } = await s.step(planId); expect(asked.kind).toBe('RETURN'); await s.service.submit(s.owner.address, planId, signed);
    expect(await s.service.status(s.owner.address, planId)).toMatchObject({ ready: true, plan: { state: 'CLOSED' } }); expect(s.chain.nonces()).toBe(0);
    // Fees and the recipient's token account, and nothing else, are gone.
    expect(before - s.chain.lamports(s.owner.address)).toBe(PAYMENT_FEE * 5n + 2_039_280n);
    expect(s.logs.join()).not.toMatch(new RegExp([s.owner.address, s.payee.address, ...signed].join('|')));
  });
  it('pays once: for two workers, for an answer that was lost, and for bytes sent again by anyone', async () => {
    const s = setup(), { planId, signed } = await s.active(); s.until(5); s.chain.state.mute = true;
    await Promise.all([s.runner.run(), s.newRunner().run(), s.newRunner().run()]);
    expect(s.chain.usdc(s.payee.address)).toBe(25_000_000n); expect((await s.plan(planId)).states[0]).toBe('SENT');
    s.chain.state.mute = false; s.chain.send(signed[0]!); s.pass(40); await Promise.all([s.runner.run(), s.newRunner().run()]); s.chain.send(signed[0]!);
    expect((await s.plan(planId)).states[0]).toBe('PAID'); expect(s.chain.usdc(s.payee.address)).toBe(25_000_000n);
    // The bytes of the second day do nothing on the first, whoever sends them.
    expect(s.chain.landed.size).toBeGreaterThan(0); const { err } = (await s.chain.rpc('simulateTransaction', [signed[1]]) as { value: { err: unknown } }).value; expect(err).toEqual({ InstructionError: [3, { Custom: 6001 }] });
  });
  it('sends the same bytes again when they were lost, and never after the window', async () => {
    const s = setup(), { planId } = await s.active(s.input({}, { repeat: 'ONCE', count: 1 })); s.until(5); s.chain.state.lose = true;
    await s.runner.run(); s.pass(40); await s.runner.run(); expect(s.chain.state.sends).toBeGreaterThan(1); expect((await s.plan(planId)).states).toEqual(['SENT']);
    s.until(12 * HOUR + 60); await s.runner.run(); const sent = s.chain.state.sends; expect((await s.plan(planId)).states).toEqual(['SENT']);
    s.pass(20 * 60); s.chain.state.lose = false; await s.runner.run();
    expect(await s.plan(planId)).toMatchObject({ state: 'FINISHED', states: ['MISSED'], codes: ['NOT_ACCEPTED'] }); expect(s.chain.state.sends).toBe(sent); expect(s.chain.usdc(s.payee.address)).toBe(0n);
  });
  it('waits for the balance inside the window, without spending a fee, and says why it was not made', async () => {
    const s = setup(), { planId } = await s.active(s.input({ amount: '80' }, { count: 2 })); s.until(5); await s.runner.run(); s.pass(40); await s.runner.run();
    const sent = s.chain.state.sends, lamports = s.chain.lamports(s.owner.address);
    s.until(DAY + 5); await s.runner.run(); expect(await s.plan(planId)).toMatchObject({ states: ['PAID', 'WAITING'], codes: [null, 'BALANCE_LOW'] });
    s.until(DAY + 12 * HOUR + 1); await s.runner.run(); expect(await s.plan(planId)).toMatchObject({ state: 'FINISHED', states: ['PAID', 'MISSED'], codes: [null, 'BALANCE_LOW'] });
    expect(s.chain.state.sends).toBe(sent); expect(s.chain.lamports(s.owner.address)).toBe(lamports); expect(await s.cipher()).toEqual([false, false]);
  });
  it('pays when the money arrives later the same day', async () => {
    const s = setup(), { planId } = await s.active(s.input({ amount: '150' }, { repeat: 'ONCE', count: 1 })); s.until(5); await s.runner.run(); expect((await s.plan(planId)).codes).toEqual(['BALANCE_LOW']);
    s.chain.fund(s.owner.address, s.chain.lamports(s.owner.address), 200_000_000n); s.until(2 * HOUR); await s.runner.run(); expect(s.chain.usdc(s.payee.address)).toBe(150_000_000n);
  });
  it('pauses in FloFi, goes on, and does not catch up on what was missed', async () => {
    const s = setup(), { planId } = await s.active(); await s.service.setPaused(s.owner.address, planId, true); s.until(5); await s.runner.run(); expect(s.chain.usdc(s.payee.address)).toBe(0n);
    s.until(12 * HOUR + 1); await s.runner.run(); expect(await s.plan(planId)).toMatchObject({ state: 'PAUSED', states: ['MISSED', 'WAITING', 'WAITING'], codes: ['PLAN_PAUSED', null, null] });
    await s.service.setPaused(s.owner.address, planId, false); s.until(DAY + 5); await s.runner.run(); expect(s.chain.usdc(s.payee.address)).toBe(25_000_000n);
    await expect(s.service.setPaused(s.owner.address, planId, false)).rejects.toThrow('SCHEDULED_PAYMENT_CHANGED');
  });
  it('cancels: erased here at once, void on the network after the wallet confirms, deposits back', async () => {
    const s = setup(), { planId, signed } = await s.active(); await s.service.stop(s.owner.address, planId);
    expect(await s.cipher()).toEqual([false, false, false]); expect((await s.plan(planId)).states).toEqual(['REVOKED', 'REVOKED', 'REVOKED']);
    s.until(5); await s.runner.run(); expect(s.chain.usdc(s.payee.address)).toBe(0n);
    const back = await s.step(planId); expect(back.asked.kind).toBe('RETURN'); await s.service.submit(s.owner.address, planId, back.signed); expect((await s.service.status(s.owner.address, planId)).plan.state).toBe('CANCELLED');
    // A copy of what was signed, kept by anyone, is worth nothing now.
    s.chain.send(signed[0]!); expect(s.chain.usdc(s.payee.address)).toBe(0n); expect(s.chain.nonces()).toBe(0);
    await expect(s.service.stop(s.owner.address, planId)).rejects.toThrow('SCHEDULED_PAYMENT_CHANGED'); expect((await s.service.prepare(s.owner.address, planId)).kind).toBe('NONE');
  });
  it('a payment being sent while it is cancelled is followed to its end, and is not sent twice', async () => {
    const s = setup(), { planId } = await s.active(); s.until(5); s.chain.state.lag = 5; await s.runner.run(); await s.service.stop(s.owner.address, planId);
    expect((await s.plan(planId)).states).toEqual(['SENT', 'REVOKED', 'REVOKED']); s.chain.blocks(10); s.pass(60); await s.runner.run(); expect(await s.plan(planId)).toMatchObject({ state: 'CANCELLING', states: ['PAID', 'REVOKED', 'REVOKED'] });
  });
  it('accepts a plan whole and unchanged, from its owner’s wallet, or not at all', async () => {
    const s = setup(), { planId } = await s.service.create(s.owner.address, s.input()); await s.setAside(planId);
    const { asked, signed } = await s.step(planId), submit = (raw: readonly unknown[]) => s.service.submit(s.owner.address, planId, raw);
    await expect(submit(signed.slice(0, 2))).rejects.toThrow('SIGNATURE_INVALID'); await expect(submit([signed[1], signed[0], signed[2]])).rejects.toThrow('CHANGED_BY_WALLET'); await expect(submit([signed[0], signed[1], asked.transactions[2]])).rejects.toThrow('SIGNATURE_INVALID');
    expect((await s.plan(planId)).state).toBe('SIGNING'); expect(await s.cipher()).toEqual([false, false, false]);
    // Asking again makes a new request: what was signed for the one before is not taken.
    const again = await s.step(planId); await expect(submit(signed)).rejects.toThrow('CHANGED_BY_WALLET'); s.pass(11 * 60); await expect(submit(again.signed)).rejects.toThrow('REQUEST_OVER');
    const last = await s.step(planId); expect((await submit(last.signed)).state).toBe('ACTIVE'); await expect(submit(last.signed)).rejects.toThrow('REQUEST_OVER');
    // FloFi Wallet's screen is written from the plan, only for a transaction it waits for.
    const { planId: next } = await s.service.create(s.owner.address, s.input()); await s.setAside(next); const pay = await s.service.prepare(s.owner.address, next);
    expect(await s.service.signing(s.owner.address, next, pay.transactions[1])).toMatchObject({ title: 'Scheduled payment 2 of 3', action: 'Pay 25 USDC', description: expect.stringContaining(s.payee.address) });
    await expect(s.service.signing(s.owner.address, next, asked.transactions[0])).rejects.toThrow('CHANGED_BY_WALLET');
  });
  it('belongs to one wallet: another person finds nothing and can do nothing', async () => {
    const s = setup(), { planId } = await s.active(), other = solanaTestKey().address;
    expect((await s.service.overview(other)).plans).toEqual([]);
    for (const attempt of [() => s.service.prepare(other, planId), () => s.service.submit(other, planId, []), () => s.service.status(other, planId), () => s.service.stop(other, planId), () => s.service.setPaused(other, planId, true), () => s.service.signing(other, planId, 'AAAA')]) await expect(attempt()).rejects.toThrow('SCHEDULED_PAYMENT_NOT_FOUND');
    expect(await createScheduledPaymentStore(t.db, 'another').plans(s.owner.address)).toEqual([]);
  });
  it('finishes an opening that was cut short, and gives back what was opened when the plan is dropped', async () => {
    const s = setup(), { planId } = await s.service.create(s.owner.address, s.input({}, { count: 6 })), { asked, signed } = await s.step(planId); expect(asked.transactions).toHaveLength(2);
    s.chain.send(signed[0]!); expect((await s.service.status(s.owner.address, planId)).ready).toBe(false); expect(s.chain.nonces()).toBe(4);
    const rest = await s.step(planId); expect(rest.asked).toMatchObject({ kind: 'OPEN' }); expect(rest.asked.transactions).toHaveLength(1);
    s.chain.state.lose = true; await s.service.submit(s.owner.address, planId, rest.signed); await expect(s.service.prepare(s.owner.address, planId)).rejects.toThrow('CONFIRMING');
    // Cancelled while it may still arrive: the plan is not closed before that is known.
    await s.service.stop(s.owner.address, planId); await expect(s.service.prepare(s.owner.address, planId)).rejects.toThrow('CONFIRMING'); s.chain.state.lose = false; s.pass(200);
    const back = await s.step(planId); expect(back.asked.kind).toBe('RETURN'); await s.service.submit(s.owner.address, planId, back.signed); expect((await s.service.status(s.owner.address, planId)).plan.state).toBe('CANCELLED'); expect(s.chain.nonces()).toBe(0);
  });
  it('refuses before anything is asked of the wallet', async () => {
    const s = setup(), refused = async (raw: PaymentInput, code: string) => expect(s.service.create(s.owner.address, raw)).rejects.toThrow(code);
    await refused(s.input({ recipient: USDC }), 'RECIPIENT'); await refused(s.input({ recipient: s.owner.address }), 'RECIPIENT_INVALID'); await refused(s.input({ mint: null, amount: '0.0001', recipient: solanaTestKey().address }), 'BELOW_NEW_WALLET'); await refused(s.input({}, { first: '2027-01-10', time: '08:05' }), 'TOO_SOON');
    expect(await s.service.preview(s.owner.address, s.input({ amount: '50' }))).toMatchObject({ total: '150', deposit: '0.00434304', short: true, accountRent: '0.00203928' });
    s.chain.fund(s.owner.address, 3n * NONCE_DEPOSIT, 100_000_000n); await refused(s.input(), 'SOL_LOW'); expect((await s.service.overview(s.owner.address)).plans).toEqual([]);
  });
  it('sends nothing it cannot read back as the payment in its row, and nothing while FloFi is paused', async () => {
    const s = setup(), { planId } = await s.active(); s.until(5); s.held.code = 'EXECUTION_PAUSED'; await s.runner.run(); expect((await s.plan(planId)).codes[0]).toBe('EXECUTION_PAUSED'); s.held.code = null;
    await t.db.query('UPDATE scheduled_payment_plans SET amount=90000000'); s.pass(90); await s.runner.run(); expect((await s.plan(planId)).codes[0]).toBe('SCHEDULED_PAYMENT_CHANGED_BY_WALLET');
    await t.db.query('UPDATE scheduled_payment_plans SET amount=25000000'); await t.db.query('UPDATE scheduled_payments a SET signed=b.signed FROM scheduled_payments b WHERE a.position=0 AND b.position=1'); s.pass(90); await s.runner.run(); expect((await s.plan(planId)).codes[0]).toBe('SCHEDULED_PAYMENT_SEALED_INVALID');
    s.chain.state.down = true; s.pass(400); await s.runner.run(); expect((await s.plan(planId)).codes[0]).toBe('NETWORK_UNAVAILABLE'); expect(s.chain.usdc(s.payee.address)).toBe(0n);
  });
  it('does not pay an account the recipient handed over', async () => {
    const s = setup(), { planId } = await s.active(); s.chain.fund(s.payee.address, SOL, 0n); s.chain.handOver(s.payee.address, solanaTestKey().address); s.until(5); await s.runner.run();
    expect(await s.plan(planId)).toMatchObject({ states: ['WAITING', 'WAITING', 'WAITING'], codes: ['RECIPIENT_ACCOUNT_CHANGED', null, null] });
  });
  it('deleting the FloFi account erases what its wallet signed, and the wallet still gets its deposits back', async () => {
    const s = setup(), accounts = createAccountStore(t.db, tenantId), account = await accounts.signInPrivy({ privyUser: 'did:privy:person01', identities: [], method: 'google' }), { planId } = await s.active();
    await t.db.query("INSERT INTO flofi_account_identities (tenant_id,account_id,kind,subject) VALUES ($1,$2,'SOLANA',$3)", [tenantId, account.accountId, s.owner.address]);
    await accounts.deleteAccount(account.accountId); expect(await s.cipher()).toEqual([false, false, false]); expect(await s.plan(planId)).toMatchObject({ state: 'CANCELLING', codes: ['ACCOUNT_DELETED', 'ACCOUNT_DELETED', 'ACCOUNT_DELETED'] });
    const back = await s.step(planId); await s.service.submit(s.owner.address, planId, back.signed); expect(s.chain.nonces()).toBe(0);
  });
  it('is served by the API and the worker only where it is turned on', async () => {
    const s = setup(), env = { FLOFI_SCHEDULED_PAYMENTS: 'enabled', FLOFI_SCHEDULED_PAYMENTS_KEY: s.key.toString('base64'), GRYLOO_SOLANA_RPC_URL: 'https://rpc.invalid' }, seams = { rpc: s.chain.rpc, now: s.parts.now }, logger = { info: () => undefined };
    const call = async (on: Record<string, string>, method: string, args: readonly unknown[], owner?: string) => { const [route] = scheduledPaymentRoutes(on, { db: t.db, tenantId }, seams); return route!.handler({ body: { args }, headers: owner ? { 'x-flofi-workflow-owner': owner } : {} } as never, [`/v1/scheduled-payments/${method}`, method] as never); };
    expect(await call({}, 'availability', [])).toMatchObject({ body: { value: { enabled: false } } }); expect(await call({}, 'overview', [], `solana:${s.owner.address}`)).toMatchObject({ body: { ok: false, code: 'SCHEDULED_PAYMENTS_NOT_ENABLED' } });
    expect(await call(env, 'availability', [])).toMatchObject({ body: { value: { enabled: true } } }); await expect(call(env, 'overview', [])).rejects.toMatchObject({ status: 401 }); await expect(call(env, 'send', [], `solana:${s.owner.address}`)).rejects.toMatchObject({ status: 404 });
    expect(await call(env, 'create', [{ ...s.input(), owner: 'x' }], `solana:${s.owner.address}`)).toMatchObject({ body: { ok: false, code: 'SCHEDULED_PAYMENT_INPUT_INVALID' } }); expect(await call(env, 'create', [s.input()], `solana:${s.owner.address}`)).toMatchObject({ body: { ok: true, value: { state: 'DRAFT' } } });
    expect(await call(env, 'overview', [], 'eip155:0x' + '1'.repeat(40))).toMatchObject({ body: { ok: false, code: 'SCHEDULED_PAYMENT_SOLANA_WALLET_REQUIRED' } });
    expect(await scheduledPaymentSweep({}, t.db, tenantId, logger, seams)).toMatchObject({ disabled: 'SCHEDULED_PAYMENTS_NOT_ENABLED' });
    const { planId } = await s.active(); s.until(5); const worker = await scheduledPaymentSweep(env, t.db, tenantId, logger, seams); if (!('sweep' in worker)) throw new Error(worker.disabled); await worker.sweep(); expect((await s.plan(planId)).states[0]).toBe('SENT');
  });
});
