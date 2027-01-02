// SPDX-License-Identifier: AGPL-3.0-only
/** BUILD-FLOFI-UNIVERSAL-ONRAMP-001: purchases on PostgreSQL: one press is one purchase, one transfer is one delivery, and one account never sees another's. The network and the provider are closed stand-ins. */
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { certifiedForwardHistory, forwardMigrationSqlUrl, loadMigrations, migrate } from '@defi-workflow-engine/cloud-runtime';
import { createTestDatabase, type TestDatabase } from '../../../../packages/cloud-runtime/test/pg-harness.js';
import { createAccountStore } from '../accounts/account-store';
import { decidePrivacyRequest, openPrivacyRequest, placeLegalHold, privacyAccess, privacyErase, releaseLegalHold, walletSubject } from '../admin/privacy-ops';
import type { Delivery, DeliveryReader, DeliveryWatch } from './delivery';
import { rampSweep } from './host';
import { createRampStore } from './pg-store';
import { PRIVY_MOONPAY, rampProvider } from './providers';
import { createRampService, type AccountWallet } from './service';

const TENANT = 'default', ANA = `acct_${'a'.repeat(32)}`, BIA = `acct_${'b'.repeat(32)}`, A = `0x${'1'.repeat(40)}`, B = `0x${'2'.repeat(40)}`, T0 = Date.parse('2027-01-02T12:00:00Z');
const anas: readonly AccountWallet[] = [{ namespace: 'eip155', address: A, label: 'Main' }], bias: readonly AccountWallet[] = [{ namespace: 'eip155', address: B, label: 'Other' }];
/** A transfer into the wallet, at a block after the purchase began. */
const at = (n: number, amount = '88000000', index = 0, position = 1_500): Delivery => ({ tx: `0x${n.toString(16).padStart(64, '0')}`, index, amount, position });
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
  const store = createRampStore(test.db, TENANT), chain: { found: Delivery[]; fails: boolean; head: number } = { found: [], fails: false, head: 2_000 }, lines: string[] = [];
  const reader = { position: vi.fn(async () => chain.head - 1_000), read: vi.fn(async (_: unknown, { from, fits }: DeliveryWatch) => { if (chain.fails) throw new Error('PUBLIC_RPC_UNAVAILABLE'); return { found: chain.found.filter(item => item.position >= from && fits(BigInt(item.amount), item.tx)), through: chain.head }; }) } satisfies DeliveryReader;
  const service = createRampService({ store, reader, ramps: [{ provider: rampProvider(PRIVY_MOONPAY)!, environment }], now: () => new Date(clock), log: (event, fields) => lines.push(JSON.stringify({ event, ...fields })) });
  const paid = async (n: number, over = {}) => { const { id } = await service.start(ANA, key(n), ask(over), anas); await service.bind(ANA, id, `ses-${n}`); return service.report(ANA, id, { signal: 'PAID', transaction: null }); };
  /** What a page reads, after the look it causes: the action answers first and looks then. */
  const list = async () => { await service.settle(ANA); return (await service.overview(ANA, anas, null)).operations; };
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
    clock += 16_000; chain.found = [at(1, '88000000', 3, 2_500)]; chain.head = 3_000;
    expect((await list())[0]).toMatchObject({ id, state: 'DELIVERED', received: '88000000', tx: hash(1) });
    await service.report(ANA, id, { signal: 'REFUNDED', transaction: null }); expect((await list())[0]!.state).toBe('DELIVERED');
    // The same transfer is never the delivery of the next purchase.
    await paid(2); expect((await list()).find(item => item.id !== id)).toMatchObject({ state: 'PAID', received: null });
  });
  it('chooses nothing by guessing: two transfers that fit leave it undecided, and the one the provider named decides', async () => {
    const two = [at(1, '88000000', 0), at(2, '80000000', 0)], first = setup(); first.chain.found = two;
    await first.paid(1); expect((await first.list())[0]).toMatchObject({ state: 'PAID', received: null, code: 'RAMP_DELIVERY_AMBIGUOUS' }); clock += 86_400_000; await first.list(); expect(first.reader.read).toHaveBeenCalledTimes(1);
    await test.db.query('DELETE FROM ramp_operations'); clock = T0;
    const named = setup(), { id } = await named.service.start(ANA, key(1), ask(), anas); named.chain.found = two; await named.service.bind(ANA, id, 'ses-1'); await named.service.report(ANA, id, { signal: 'PAID', transaction: hash(1) }); expect((await named.list())[0]).toMatchObject({ state: 'DELIVERED', received: '88000000' });
  });
  it('takes no dust and no other money for it, and goes on looking', async () => {
    const { chain, paid, list } = setup(); await paid(1); chain.found = [at(8, '1'), at(9, '5000000000')]; expect((await list())[0]).toMatchObject({ state: 'PAID', received: null, code: null });
    chain.found = [at(8, '1'), at(1, '88000000', 0, 2_400)]; chain.head = 3_000; clock += 16_000; expect((await list())[0]).toMatchObject({ state: 'DELIVERED', received: '88000000', tx: hash(1) });
  });
  it('is not given up because the network did not answer, and is once it did not for a week', async () => {
    const { chain, paid, list } = setup(); await paid(1); chain.fails = true; for (let day = 0; day < 3; day++) { clock += 86_400_000; await list(); } expect((await list())[0]).toMatchObject({ state: 'PAID', code: null });
    chain.fails = false; chain.found = [at(1)]; clock += 31 * 60_000; expect((await list())[0]).toMatchObject({ state: 'DELIVERED', received: '88000000' });
    await test.db.query('DELETE FROM ramp_operations'); const lost = setup(); await lost.paid(2); lost.chain.fails = true; clock += 7 * 86_400_000; await lost.list(); expect((await lost.list())[0]).toMatchObject({ state: 'PAID', code: 'RAMP_DELIVERY_NOT_SEEN' });
  });
  it('says so, and frees the wallet, where nothing here ever looked for it', async () => {
    const { paid, service } = setup(); await paid(1); const shown = async () => (await service.overview(ANA, anas, null)).operations[0]!; clock += 7 * 86_400_000; expect((await shown()).code).toBeNull(); clock += 2 * 86_400_000; expect(await shown()).toMatchObject({ state: 'PAID', code: 'RAMP_DELIVERY_NOT_SEEN' }); expect(await code(service.start(ANA, key(2), ask(), anas))).toBe('OK');
  });
  it('is not held back by another purchase that this transfer cannot be of', async () => {
    const { chain, service, list } = setup(), small = await service.start(ANA, key(1), ask({ amount: '50.00' }), anas); await service.bind(ANA, small.id, 'ses-1'); await service.cancel(ANA, small.id); const big = await service.start(ANA, key(2), ask({ amount: '5000.00' }), anas); await service.bind(ANA, big.id, 'ses-2');
    for (const { id } of [small, big]) await service.report(ANA, id, { signal: 'PAID', transaction: null }); chain.found = [at(1, '900000000')]; await list(); clock += 16_000; expect((await list()).find(({ id }) => id === big.id)).toMatchObject({ state: 'DELIVERED', received: '900000000' });
  });
  it('waits for the very transaction the provider named, whatever else arrives', async () => {
    const { chain, service, list } = setup(), { id } = await service.start(ANA, key(1), ask(), anas); await service.bind(ANA, id, 'ses-1'); await service.report(ANA, id, { signal: 'PAID', transaction: hash(7) }); chain.found = [at(1)];
    expect((await list())[0]).toMatchObject({ state: 'PAID', received: null, code: null }); chain.found = [at(1), at(7, '91000000', 2, 2_500)]; chain.head = 3_000; clock += 16_000; expect((await list())[0]).toMatchObject({ state: 'DELIVERED', received: '91000000', tx: hash(7) });
  });
  it('gives one transfer to neither of two payments that wait for it, whoever is read first', async () => {
    const { chain, service, list } = setup(), first = await service.start(ANA, key(1), ask(), anas); await service.bind(ANA, first.id, 'ses-1'); await service.cancel(ANA, first.id); const second = await service.start(ANA, key(2), ask(), anas); await service.bind(ANA, second.id, 'ses-2');
    for (const { id } of [first, second]) await service.report(ANA, id, { signal: 'PAID', transaction: null }); chain.found = [at(1)]; await list(); clock += 16_000; await list();
    expect((await list()).map(({ state, received, code: why }) => [state, received, why])).toEqual([['PAID', null, 'RAMP_DELIVERY_AMBIGUOUS'], ['PAID', null, 'RAMP_DELIVERY_AMBIGUOUS']]);
  });
  it('one that is over, in any way, never stands in the way of the next', async () => {
    const undecided = setup(); undecided.chain.found = [at(1), at(2, '80000000')]; await undecided.paid(1); expect((await undecided.list())[0]!.code).toBe('RAMP_DELIVERY_AMBIGUOUS'); expect(await code(undecided.service.start(ANA, key(2), ask(), anas))).toBe('OK');
    await test.db.query('DELETE FROM ramp_operations'); const unseen = setup(); await unseen.paid(3); for (let n = 0; n < 60; n++) { clock += 30 * 60_000; await unseen.list(); } expect(await code(unseen.service.start(ANA, key(4), ask(), anas))).toBe('OK');
    await test.db.query('DELETE FROM ramp_operations'); const trial = setup('sandbox'); await trial.paid(5); expect(await code(trial.service.start(ANA, key(6), ask(), anas))).toBe('OK');
    // One that is still looked for does.
    await test.db.query('DELETE FROM ramp_operations'); const waiting = setup(); await waiting.paid(7); expect(await code(waiting.service.start(ANA, key(8), ask(), anas))).toBe('RAMP_ALREADY_OPEN');
  });
  it('a browser that says "paid" of many ended purchases has no more looked for than an account may have open', async () => {
    const { service, store } = setup(), ids: string[] = []; for (let n = 1; n <= 8; n++) { const { id } = await service.start(ANA, key(n), ask(), anas); await service.bind(ANA, id, `ses-${n}`); await service.cancel(ANA, id); ids.push(id); }
    for (const id of ids) await service.report(ANA, id, { signal: 'PAID', transaction: null }); expect((await store.list(ANA, 20)).filter(item => item.state === 'PAID')).toHaveLength(5); expect(await store.due(new Date(clock), 50, 1_000)).toHaveLength(5);
    // Said again, and contradicted: nothing starts the search from the beginning.
    await service.report(ANA, ids[0]!, { signal: 'FAILED', transaction: null }); await service.report(ANA, ids[0]!, { signal: 'PAID', transaction: null }); expect(await store.due(new Date(clock), 50, 1_000)).toEqual([]);
  });
  it('an unreadable network delays it and loses nothing, and the search ends', async () => {
    const { chain, paid, list } = setup(); chain.fails = true; await paid(1); expect((await list())[0]).toMatchObject({ state: 'PAID', code: null });
    chain.fails = false; chain.found = [at(1, '88000000', 0)]; clock += 16_000; expect((await list())[0]!.state).toBe('DELIVERED');
    await test.db.query('DELETE FROM ramp_operations'); clock = T0; chain.found = []; await paid(2); for (let n = 0; n < 60; n++) { clock += 30 * 60_000; await list(); } expect((await list())[0]).toMatchObject({ state: 'PAID', code: 'RAMP_DELIVERY_NOT_SEEN' });
  });
  it('ends in every other way, tells them apart, and lets the next one start', async () => {
    const { service, list } = setup(), open = async (n: number) => { const { id } = await service.start(ANA, key(n), ask(), anas); await service.bind(ANA, id, `ses-${n}`); return id; };
    const first = await open(1); expect(await code(service.start(ANA, key(2), ask(), anas))).toBe('RAMP_ALREADY_OPEN'); expect((await service.cancel(ANA, first)).state).toBe('CANCELLED');
    for (const [n, signal] of [[3, 'FAILED'], [4, 'REFUNDED'], [5, 'EXPIRED']] as const) expect((await service.report(ANA, await open(n), { signal, transaction: null })).state).toBe(signal);
    const stuck = await open(9); await service.report(ANA, stuck, { signal: 'PROCESSING', transaction: null }); clock += 8 * 86_400_000; expect((await list()).find(item => item.id === stuck)).toMatchObject({ state: 'EXPIRED', code: 'RAMP_NOT_CONFIRMED' });
    const unpaid = await open(6); clock += 25 * 3_600_000; expect((await list()).find(item => item.id === unpaid)).toMatchObject({ state: 'EXPIRED', code: 'RAMP_NO_PAYMENT_SEEN' });
    // Paid after all: it goes on.
    expect((await service.report(ANA, unpaid, { signal: 'PAID', transaction: null })).state).toBe('PAID'); expect(await code(service.cancel(ANA, unpaid))).toBe('RAMP_CANNOT_CANCEL');
  });
  it('a test payment never reads the network and is never a delivery', async () => {
    const { chain, paid, list, reader } = setup('sandbox'); chain.found = [at(1, '88000000', 0)]; expect(await paid(1)).toMatchObject({ state: 'PAID', test: true }); clock += 60_000; expect((await list())[0]!.state).toBe('PAID'); expect(reader.read).not.toHaveBeenCalled(); expect(reader.position).not.toHaveBeenCalled();
  });
  it('the worker finishes what its owner left, tells the linked chat once, and forgets what is long over', async () => {
    const { chain, paid, reader, store } = setup(), sent: string[] = [], lines: string[] = []; await paid(1); chain.found = [at(1, '88000000', 0)];
    const chat = `chc_${'c'.repeat(26)}`; await test.db.query("INSERT INTO channel_conversations (tenant_id,conversation_id,channel,business_id,subject_digest) VALUES ('default',$1,'TELEGRAM','bot',decode(repeat('ab',32),'hex'))", [chat]);
    await test.db.query("INSERT INTO automation_account_notification_targets (tenant_id,account_id,channel,conversation_id,linked_at,expires_at) VALUES ('default',$1,'TELEGRAM',$2,$3,$3::timestamptz+interval '90 days')", [ANA, chat, new Date(clock - 1_000)]);
    const notifier = { channel: 'TELEGRAM' as const, send: async (to: string, dedupe: string, reply: (language: 'EN' | 'PT') => { text: string }) => { sent.push(`${to === chat} ${dedupe.replace(/ramp_[a-z2-7]{26}/, 'ID')} ${reply('PT').text}`); return { queued: true, code: null, report: null }; } };
    const env = { FLOFI_RAMP_PRIVY_MOONPAY: 'sandbox', FLOFI_PUBLIC_ORIGIN: 'http://127.0.0.1:3000' }, parts = await rampSweep(env, test.db, TENANT, { info: (event, fields) => { lines.push(JSON.stringify({ event, ...fields })); }, warn: () => undefined }, { reader, notifier, now: () => new Date(clock) });
    if ('disabled' in parts) throw new Error(parts.disabled);
    await Promise.all([parts.sweep(), parts.sweep()]); await parts.sweep();
    const [row] = await store.list(ANA, 5); expect(row).toMatchObject({ state: 'DELIVERED' }); expect(reader.read).toHaveBeenCalledTimes(1); expect(sent).toEqual(['true ramp:ID:delivered O USDC que você comprou chegou na Base.']);
    // Nothing of a person is in a log line.
    expect(lines.join('\n')).not.toMatch(new RegExp(`${A}|${hash(1)}|${ANA}|500`));
    expect(await store.prune(new Date(clock - 1))).toBe(0); await paid(7); expect(await store.prune(new Date(clock + 1))).toBe(2); expect(await store.list(ANA, 5)).toEqual([]);
    // Stopped again: nothing new starts, and what was paid is still found.
    expect(await rampSweep({ FLOFI_RAMP_PRIVY_MOONPAY: 'disabled' }, test.db, TENANT, { info: () => undefined, warn: () => undefined }, { reader, notifier: null })).toHaveProperty('sweep');
    expect(await rampSweep({}, test.db, TENANT, { info: () => undefined, warn: () => undefined })).toMatchObject({ disabled: 'RAMP_NOT_ENABLED' });
  });
  it('sends a message Telegram did not take yet again, and says what became of each', async () => {
    const { chain, paid, reader } = setup(), lines: string[] = [], answers = [{ queued: true, code: null, report: { sent: 0, failed: 0, skipped: 0, retrying: 1, uncertain: 0 } }, { queued: true, code: 'SUBSCRIBER_DUPLICATE', report: { sent: 0, failed: 0, skipped: 0, retrying: 0, uncertain: 0 } }, { queued: true, code: 'SUBSCRIBER_DUPLICATE', report: { sent: 1, failed: 0, skipped: 0, retrying: 0, uncertain: 0 } }], send = vi.fn(async () => answers[Math.min(send.mock.calls.length - 1, 2)]!);
    await paid(1); chain.found = [at(1)]; const chat = `chc_${'d'.repeat(26)}`; await test.db.query("INSERT INTO channel_conversations (tenant_id,conversation_id,channel,business_id,subject_digest) VALUES ('default',$1,'TELEGRAM','bot',decode(repeat('cd',32),'hex'))", [chat]);
    await test.db.query("INSERT INTO automation_account_notification_targets (tenant_id,account_id,channel,conversation_id,linked_at,expires_at) VALUES ('default',$1,'TELEGRAM',$2,$3,$3::timestamptz+interval '90 days')", [ANA, chat, new Date(clock - 1_000)]);
    const parts = await rampSweep({ FLOFI_RAMP_PRIVY_MOONPAY: 'sandbox', FLOFI_PUBLIC_ORIGIN: 'http://127.0.0.1:3000' }, test.db, TENANT, { info: (event, fields) => { if (event === 'ramp.notification_attempted') lines.push(`${String(fields?.status)} ${String(fields?.code ?? '-')}`); }, warn: () => undefined }, { reader, notifier: { channel: 'TELEGRAM', send }, now: () => new Date(clock) });
    if ('disabled' in parts) throw new Error(parts.disabled); expect(parts.messages).toBe('TELEGRAM');
    for (let pass = 0; pass < 4; pass++) await parts.sweep(); expect(lines).toEqual(['RETRYING -', 'RETRYING SUBSCRIBER_DUPLICATE', 'QUEUED SUBSCRIBER_DUPLICATE']); expect(send).toHaveBeenCalledTimes(3);
  });
  it('a network that does not answer holds back neither the other one nor the rest of its own schedule', async () => {
    const SOL = 'So11111111111111111111111111111111111111112', { service, chain, reader, store } = setup(), both: readonly AccountWallet[] = [...anas, ...bias, { namespace: 'solana', address: SOL, label: 'Sol' }];
    for (const [n, over] of [[1, {}], [2, { wallet: B }], [3, { route: 'solana-usdc', wallet: SOL }]] as const) { const { id } = await service.start(ANA, key(n), ask(over), both); await service.bind(ANA, id, `ses-${n}`); await service.report(ANA, id, { signal: 'PAID', transaction: null }); clock += 1_000; }
    const read = reader.read.getMockImplementation()!; chain.found = [at(5)]; const asked: string[] = [], deaf: DeliveryReader = { ...reader, read: async (route, watch) => { asked.push(route.id); if (route.ecosystem === 'evm') throw new Error('PUBLIC_RPC_UNAVAILABLE'); return read(route, watch); } };
    const parts = await rampSweep({ FLOFI_RAMP_PRIVY_MOONPAY: 'sandbox' }, test.db, TENANT, { info: () => undefined, warn: () => undefined }, { reader: deaf, notifier: null, now: () => new Date(clock) }); if ('disabled' in parts) throw new Error(parts.disabled); expect(parts.messages).toBe('NONE');
    await parts.sweep(); expect(asked).toEqual(['base-usdc', 'solana-usdc']); expect((await store.list(ANA, 5)).map(({ state, checks }) => [state, checks]).sort()).toEqual([['DELIVERED', expect.any(Number)], ['PAID', 0], ['PAID', 1]]);
  });
  it('a page that has no endpoint to search a network leaves it to the worker', async () => {
    const { store, reader, paid } = setup(); await paid(1); const page = createRampService({ store, reader: { ...reader, blind: [rampProvider(PRIVY_MOONPAY)!.routes[0]!.network] }, ramps: [], now: () => new Date(clock), log: () => undefined });
    await page.settle(ANA); expect(reader.read).not.toHaveBeenCalled(); expect(await store.due(new Date(clock), 5, 1_000)).toHaveLength(1);
  });
  it('a privacy request counts the purchases of a wallet, erases those that are over, and keeps the one still under way', async () => {
    const { service, paid } = setup(), admin = Buffer.alloc(32, 7), request = async (kind: 'ACCESS' | 'ERASURE') => { const { requestId } = await openPrivacyRequest(test.db, TENANT, kind, { kind: 'WALLET', ref: walletSubject(admin, A).ref }) as { requestId: string }; await decidePrivacyRequest(test.db, TENANT, requestId, 'APPROVED', 'IDENTITY_VERIFIED', 'PRIV-1'); return requestId; };
    const { id } = await service.start(ANA, key(1), ask(), anas); await service.cancel(ANA, id); await paid(2); const { id: other } = await service.start(BIA, key(1), ask({ wallet: B }), bias); await service.cancel(BIA, other);
    const report = await privacyAccess(test.db, TENANT, await request('ACCESS'), admin, A, false); expect(report).toMatchObject({ fiatPurchases: [{ state: 'CANCELLED', count: 1 }, { state: 'PAID', count: 1 }] });
    expect(await privacyErase(test.db, TENANT, await request('ERASURE'), admin, A)).toMatchObject({ fiatPurchasesErased: 1, fiatPurchasesKept: 1, fiatPurchasesKeptByLegalHold: 0 }); expect((await test.db.query('SELECT state, wallet FROM ramp_operations ORDER BY state')).rows).toEqual([{ state: 'CANCELLED', wallet: B }, { state: 'PAID', wallet: A }]);
    // No longer looked for, it is over, and goes too. A hold over the tenant keeps it until it is released.
    await test.db.query('UPDATE ramp_operations SET next_check_at=NULL'); const hold = await placeLegalHold(test.db, TENANT, { scope: 'TENANT', value: null, reasonCode: 'LITIGATION', approvalRef: 'PRIV-2' }) as { holdId: string };
    expect(await privacyErase(test.db, TENANT, await request('ERASURE'), admin, A)).toMatchObject({ fiatPurchasesErased: 0, fiatPurchasesKept: 1, fiatPurchasesKeptByLegalHold: 1 }); await releaseLegalHold(test.db, TENANT, hold.holdId, 'PRIV-3');
    expect(await privacyErase(test.db, TENANT, await request('ERASURE'), admin, A)).toMatchObject({ fiatPurchasesErased: 1, fiatPurchasesKept: 0 });
  });
  it('an account that bought something is not an empty duplicate, and its purchases go with it', async () => {
    const { paid } = setup(), accounts = createAccountStore(test.db, TENANT); expect(await accounts.retirementBlockers(ANA)).not.toContain('PURCHASES'); await paid(1); expect(await accounts.retirementBlockers(ANA)).toContain('PURCHASES'); expect(await accounts.retirementBlockers(BIA)).not.toContain('PURCHASES');
    await test.db.query("DELETE FROM flofi_accounts WHERE account_id=$1", [ANA]); expect((await test.db.query('SELECT 1 FROM ramp_operations')).rowCount).toBe(0);
  });
});
