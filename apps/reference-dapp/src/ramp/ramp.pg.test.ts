// SPDX-License-Identifier: AGPL-3.0-only
/** BUILD-FLOFI-UNIVERSAL-ONRAMP-001: purchases on PostgreSQL: one press is one purchase, one transfer is one delivery, and one account never sees another's. The network and the provider are closed stand-ins. */
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { certifiedForwardHistory, forwardMigrationSqlUrl, loadMigrations, migrate } from '@defi-workflow-engine/cloud-runtime';
import { createTestDatabase, type TestDatabase } from '../../../../packages/cloud-runtime/test/pg-harness.js';
import { createAccountStore } from '../accounts/account-store';
import { decidePrivacyRequest, openPrivacyRequest, privacyAccess, privacyErase, walletSubject } from '../admin/privacy-ops';
import type { Delivery, DeliveryReader } from './delivery';
import { rampSweep } from './host';
import { createRampStore } from './pg-store';
import { PRIVY_MOONPAY, rampProvider } from './providers';
import { createRampService, type AccountWallet } from './service';

const TENANT = 'default', ANA = `acct_${'a'.repeat(32)}`, BIA = `acct_${'b'.repeat(32)}`, A = `0x${'1'.repeat(40)}`, B = `0x${'2'.repeat(40)}`, T0 = Date.parse('2027-01-02T12:00:00Z');
const anas: readonly AccountWallet[] = [{ namespace: 'eip155', address: A }], bias: readonly AccountWallet[] = [{ namespace: 'eip155', address: B }];
const ask = (over = {}) => ({ provider: PRIVY_MOONPAY, fiat: 'BRL', amount: '500.00', method: 'PIX', route: 'base-usdc', wallet: A, ...over }), key = (n: number) => `press-${String(n).padStart(12, '0')}`, hash = (n: number) => `0x${n.toString(16).padStart(64, '0')}`;
let test: TestDatabase, clock = T0;
beforeAll(async () => {
  test = await createTestDatabase({ migrated: false });
  const forward = await Promise.all(certifiedForwardHistory(false).map(async identity => { const sql = await readFile(forwardMigrationSqlUrl(identity), 'utf8'); expect(createHash('sha256').update(sql).digest('hex')).toBe(identity.sha256); return { ...identity, sql }; }));
  await migrate(test.db, [...await loadMigrations(), ...forward]);
  await test.db.query("INSERT INTO tenants (tenant_id) VALUES ('default') ON CONFLICT DO NOTHING");
}, 120_000);
afterAll(async () => { await test?.drop(); });
beforeEach(async () => { clock = T0; await test.db.query('DELETE FROM flofi_accounts'); for (const id of [ANA, BIA]) await test.db.query("INSERT INTO flofi_accounts (tenant_id,account_id) VALUES ('default',$1)", [id]); });

function setup(environment: 'production' | 'sandbox' = 'production') {
  const store = createRampStore(test.db, TENANT), chain: { found: Delivery[]; fails: boolean } = { found: [], fails: false }, lines: string[] = [];
  const reader = { position: vi.fn(async () => 1_000), read: vi.fn(async () => { if (chain.fails) throw new Error('PUBLIC_RPC_UNAVAILABLE'); return { found: chain.found, through: 2_000 }; }) } satisfies DeliveryReader;
  const service = createRampService({ store, reader, ramps: [{ provider: rampProvider(PRIVY_MOONPAY)!, environment }], now: () => new Date(clock), log: (event, fields) => lines.push(JSON.stringify({ event, ...fields })) });
  const paid = async (n: number, over = {}) => { const { id } = await service.start(ANA, key(n), ask(over), anas); await service.bind(ANA, id, `ses-${n}`); return service.report(ANA, id, { signal: 'PAID', transaction: null }); };
  const list = async () => (await service.overview(ANA, anas, null)).operations;
  return { store, chain, reader, service, lines, paid, list };
}
const code = (work: Promise<unknown>) => work.then(() => 'OK', (cause: Error) => cause.message);

describe('BUILD-FLOFI-UNIVERSAL-ONRAMP-001 (PostgreSQL)', { timeout: 60_000 }, () => {
  it('writes a purchase down once for a press, however often it is sent, and refuses the same press for something else', async () => {
    const { service, list } = setup(), all = await Promise.all([1, 1, 1].map(n => service.start(ANA, key(n), ask(), anas)));
    expect(new Set(all.map(item => item.id)).size).toBe(1); expect(all[0]).toMatchObject({ state: 'CREATED', amount: '500.00', fiat: 'BRL', method: 'PIX', wallet: A, received: null, test: false }); expect(await list()).toHaveLength(1);
    expect(await code(service.start(ANA, key(1), ask({ amount: '900.00' }), anas))).toBe('RAMP_REQUEST_KEY_REUSED');
  });
  it('sends only to a wallet of the account, and refuses what no provider here sells', async () => {
    const { service, reader } = setup();
    expect(await code(service.start(ANA, key(1), ask({ wallet: B }), anas))).toBe('RAMP_WALLET_NOT_YOURS'); expect(await code(service.start(ANA, key(1), ask({ route: 'solana-usdc' }), anas))).toBe('RAMP_WALLET_NOT_YOURS');
    for (const over of [{ route: 'arbitrum-usdc' }, { method: 'CARD' }, { fiat: 'USD' }]) expect(await code(service.start(ANA, key(1), ask(over), anas))).toBe('RAMP_COMBINATION_UNSUPPORTED');
    expect(await code(service.start(ANA, key(1), ask({ provider: 'nora' }), anas))).toBe('RAMP_PROVIDER_NOT_ENABLED'); expect(await code(service.start(ANA, key(1), ask({ amount: '0' }), anas))).toBe('RAMP_AMOUNT_INVALID'); expect(await code(service.start(ANA, key(1), ask({ amount: '100000.01' }), anas))).toBe('RAMP_AMOUNT_TOO_HIGH');
    reader.position.mockRejectedValueOnce(new Error('PUBLIC_RPC_UNAVAILABLE')); expect(await code(service.start(ANA, key(1), ask(), anas))).toBe('RAMP_NETWORK_UNAVAILABLE');
  });
  it('another account finds, moves, binds and cancels nothing of it', async () => {
    const { service } = setup(), { id } = await service.start(ANA, key(1), ask(), anas);
    expect((await service.overview(BIA, bias, null)).operations).toEqual([]);
    expect(await code(service.report(BIA, id, { signal: 'PAID', transaction: null }))).toBe('RAMP_OPERATION_NOT_FOUND'); expect(await code(service.cancel(BIA, id))).toBe('RAMP_OPERATION_NOT_FOUND');
    expect(await code(service.bind(BIA, id, 'ses-x'))).toBe('RAMP_OPERATION_CHANGED');
    await service.bind(ANA, id, 'ses-1'); const other = await service.start(BIA, key(1), ask({ wallet: B }), bias); expect(other.id).not.toBe(id); expect(await code(service.bind(BIA, other.id, 'ses-1'))).toBe('RAMP_REFERENCE_TAKEN');
  });
  it('is one payment: a second reference is refused, and nothing is believed of a purchase the provider never opened', async () => {
    const { service } = setup(), { id } = await service.start(ANA, key(1), ask(), anas);
    expect((await service.report(ANA, id, { signal: 'PAID', transaction: null })).state).toBe('CREATED');
    expect(await service.bind(ANA, id, 'ses-1')).toMatchObject({ state: 'AWAITING_PAYMENT', reference: 'ses-1' }); expect((await service.bind(ANA, id, 'ses-1')).state).toBe('AWAITING_PAYMENT'); expect(await code(service.bind(ANA, id, 'ses-2'))).toBe('RAMP_OPERATION_CHANGED');
  });
  it('a confirmed payment is not money yet: only the transfer on the network delivers it, once', async () => {
    const { chain, paid, list, reader, service } = setup(), { id, state, received } = await paid(1);
    expect({ state, received }).toEqual({ state: 'PAID', received: null }); expect((await list())[0]).toMatchObject({ state: 'PAID', received: null });
    // Asked again at once, by this page and by others: the network is read only when it is due.
    await Promise.all([list(), list(), list()]); expect(reader.read).toHaveBeenCalledTimes(1);
    clock += 16_000; chain.found = [{ tx: hash(1), index: 3, amount: '88000000' }];
    expect((await list())[0]).toMatchObject({ id, state: 'DELIVERED', received: '88000000', tx: hash(1) });
    await service.report(ANA, id, { signal: 'REFUNDED', transaction: null }); expect((await list())[0]!.state).toBe('DELIVERED');
    // The same transfer is never the delivery of the next purchase.
    await paid(2); expect((await list()).find(item => item.id !== id)).toMatchObject({ state: 'PAID', received: null });
  });
  it('chooses nothing by guessing: two transfers that fit leave it undecided, and the one the provider named decides', async () => {
    const two = [{ tx: hash(1), index: 0, amount: '88000000' }, { tx: hash(2), index: 0, amount: '5000000' }], first = setup(); first.chain.found = two;
    await first.paid(1); expect((await first.list())[0]).toMatchObject({ state: 'PAID', received: null, code: 'RAMP_DELIVERY_AMBIGUOUS' }); clock += 86_400_000; await first.list(); expect(first.reader.read).toHaveBeenCalledTimes(1);
    await test.db.query('DELETE FROM ramp_operations'); clock = T0;
    const named = setup(), { id } = await named.service.start(ANA, key(1), ask(), anas); named.chain.found = two; await named.service.bind(ANA, id, 'ses-1'); await named.service.report(ANA, id, { signal: 'PAID', transaction: hash(1) }); expect((await named.list())[0]).toMatchObject({ state: 'DELIVERED', received: '88000000' });
  });
  it('an unreadable network delays it and loses nothing, and the search ends', async () => {
    const { chain, paid, list } = setup(); chain.fails = true; await paid(1); expect((await list())[0]).toMatchObject({ state: 'PAID', code: null });
    chain.fails = false; chain.found = [{ tx: hash(1), index: 0, amount: '88000000' }]; clock += 16_000; expect((await list())[0]!.state).toBe('DELIVERED');
    await test.db.query('DELETE FROM ramp_operations'); clock = T0; chain.found = []; await paid(2); for (let n = 0; n < 60; n++) { clock += 30 * 60_000; await list(); } expect((await list())[0]).toMatchObject({ state: 'PAID', code: 'RAMP_DELIVERY_NOT_SEEN' });
  });
  it('ends in every other way, tells them apart, and lets the next one start', async () => {
    const { service, list } = setup(), open = async (n: number) => { const { id } = await service.start(ANA, key(n), ask(), anas); await service.bind(ANA, id, `ses-${n}`); return id; };
    const first = await open(1); expect(await code(service.start(ANA, key(2), ask(), anas))).toBe('RAMP_ALREADY_OPEN'); expect((await service.cancel(ANA, first)).state).toBe('CANCELLED');
    for (const [n, signal] of [[3, 'FAILED'], [4, 'REFUNDED'], [5, 'EXPIRED']] as const) expect((await service.report(ANA, await open(n), { signal, transaction: null })).state).toBe(signal);
    const unpaid = await open(6); clock += 25 * 3_600_000; expect((await list()).find(item => item.id === unpaid)).toMatchObject({ state: 'EXPIRED', code: 'RAMP_NO_PAYMENT_SEEN' });
    // Paid after all: it goes on.
    expect((await service.report(ANA, unpaid, { signal: 'PAID', transaction: null })).state).toBe('PAID'); expect(await code(service.cancel(ANA, unpaid))).toBe('RAMP_CANNOT_CANCEL');
  });
  it('a test payment never reads the network and is never a delivery', async () => {
    const { chain, paid, list, reader } = setup('sandbox'); chain.found = [{ tx: hash(1), index: 0, amount: '88000000' }]; expect(await paid(1)).toMatchObject({ state: 'PAID', test: true }); clock += 60_000; expect((await list())[0]!.state).toBe('PAID'); expect(reader.read).not.toHaveBeenCalled(); expect(reader.position).not.toHaveBeenCalled();
  });
  it('the worker finishes what its owner left, tells the linked chat once, and forgets what is long over', async () => {
    const { chain, paid, reader, store } = setup(), sent: string[] = [], lines: string[] = []; await paid(1); chain.found = [{ tx: hash(1), index: 0, amount: '88000000' }];
    const chat = `chc_${'c'.repeat(26)}`; await test.db.query("INSERT INTO channel_conversations (tenant_id,conversation_id,channel,business_id,subject_digest) VALUES ('default',$1,'TELEGRAM','bot',decode(repeat('ab',32),'hex'))", [chat]);
    await test.db.query("INSERT INTO automation_account_notification_targets (tenant_id,account_id,channel,conversation_id,linked_at,expires_at) VALUES ('default',$1,'TELEGRAM',$2,$3,$3::timestamptz+interval '90 days')", [ANA, chat, new Date(clock - 1_000)]);
    const notifier = { channel: 'TELEGRAM' as const, send: async (to: string, dedupe: string, reply: (language: 'EN' | 'PT') => { text: string }) => { sent.push(`${to === chat} ${dedupe.replace(/ramp_[a-z2-7]{26}/, 'ID')} ${reply('PT').text}`); return { queued: true, code: null, report: null }; } };
    const env = { FLOFI_RAMP_PRIVY_MOONPAY: 'sandbox', FLOFI_PUBLIC_ORIGIN: 'http://127.0.0.1:3000' }, parts = await rampSweep(env, test.db, TENANT, { info: (event, fields) => { lines.push(JSON.stringify({ event, ...fields })); }, warn: () => undefined }, { reader, notifier, now: () => new Date(clock) });
    if ('disabled' in parts) throw new Error(parts.disabled);
    await Promise.all([parts.sweep(), parts.sweep()]); await parts.sweep();
    const [row] = await store.list(ANA, 5); expect(row).toMatchObject({ state: 'DELIVERED' }); expect(reader.read).toHaveBeenCalledTimes(1); expect(sent).toEqual(['true ramp:ID:delivered 88 USDC chegaram na Base.']);
    // Nothing of a person is in a log line.
    expect(lines.join('\n')).not.toMatch(new RegExp(`${A}|${hash(1)}|${ANA}|500`));
    expect(await store.prune(new Date(clock - 1))).toBe(0); await paid(7); expect(await store.prune(new Date(clock + 1))).toBe(2); expect(await store.list(ANA, 5)).toEqual([]);
    expect(await rampSweep({}, test.db, TENANT, { info: () => undefined, warn: () => undefined })).toMatchObject({ disabled: 'RAMP_NOT_ENABLED' });
  });
  it('a privacy request counts the purchases of a wallet, erases those that are over, and keeps the one still under way', async () => {
    const { service, paid } = setup(), admin = Buffer.alloc(32, 7), request = async (kind: 'ACCESS' | 'ERASURE') => { const { requestId } = await openPrivacyRequest(test.db, TENANT, kind, { kind: 'WALLET', ref: walletSubject(admin, A).ref }) as { requestId: string }; await decidePrivacyRequest(test.db, TENANT, requestId, 'APPROVED', 'IDENTITY_VERIFIED', 'PRIV-1'); return requestId; };
    const { id } = await service.start(ANA, key(1), ask(), anas); await service.cancel(ANA, id); await paid(2); const { id: other } = await service.start(BIA, key(1), ask({ wallet: B }), bias); await service.cancel(BIA, other);
    const report = await privacyAccess(test.db, TENANT, await request('ACCESS'), admin, A, false); expect(report).toMatchObject({ fiatPurchases: [{ state: 'CANCELLED', count: 1 }, { state: 'PAID', count: 1 }] });
    expect(await privacyErase(test.db, TENANT, await request('ERASURE'), admin, A)).toMatchObject({ fiatPurchasesErased: 1, fiatPurchasesKept: 1 }); expect((await test.db.query('SELECT state, wallet FROM ramp_operations ORDER BY state')).rows).toEqual([{ state: 'CANCELLED', wallet: B }, { state: 'PAID', wallet: A }]);
  });
  it('an account that bought something is not an empty duplicate, and its purchases go with it', async () => {
    const { paid } = setup(), accounts = createAccountStore(test.db, TENANT); expect(await accounts.retirementBlockers(ANA)).not.toContain('PURCHASES'); await paid(1); expect(await accounts.retirementBlockers(ANA)).toContain('PURCHASES'); expect(await accounts.retirementBlockers(BIA)).not.toContain('PURCHASES');
    await test.db.query("DELETE FROM flofi_accounts WHERE account_id=$1", [ANA]); expect((await test.db.query('SELECT 1 FROM ramp_operations')).rowCount).toBe(0);
  });
});
