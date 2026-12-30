// SPDX-License-Identifier: AGPL-3.0-only
/** BUILD-FLOFI-AUTOMATION-SOLANA-003 (ADR-0014): the signed payment itself, its dates, its vault and the switch that turns all of it on. */
import { randomBytes, sign } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { base58Encode, decompileMessageV0, fromBase64, parseMessageV0, parseTransaction, readU64, serializeSignedTransaction, toBase64 } from '@defi-workflow-engine/reference-compiler';
import { accountOf } from '../delegation/automation-wallet-solana.ts';
import { paymentWindows, WINDOW_SECONDS, type PaymentDates } from './calendar.ts';
import { readScheduledPaymentsConfig } from './config.ts';
import { solanaTestKey, USDC, walletSigns } from './network.test-harness.ts';
import { checkedTerms, LIGHTHOUSE, MOST_PAYMENTS, NONCE_DEPOSIT, nonceAccount, OPENED_AT_ONCE, openNonces, ownerSigned, PAYMENT_FEE, paymentMessage, sealedForWallet, setupMessage, takeBackNonces, type PaymentTerms } from './payment.ts';
import { whyItFails } from './runner.ts';
import { decimal, native } from './service.ts';
import { paymentVault } from './vault.ts';

const owner = solanaTestKey(), payee = solanaTestKey(), seal = solanaTestKey(), stranger = solanaTestKey(), PLAN = 'sp_abcdefghjkmnpqrs', T0 = 1_800_000_000;
const terms = (over: Partial<PaymentTerms> = {}): PaymentTerms => ({ owner: owner.address, recipient: payee.address, mint: USDC, decimals: 6, amount: '25000000', ...over });
const nonce = { account: nonceAccount(owner.address, PLAN, 0), value: base58Encode(randomBytes(32)) }, window = { from: T0 + 86_400, until: T0 + 86_400 + WINDOW_SECONDS };
const sealSigns = (message: Uint8Array) => sealedForWallet(message, new Uint8Array(sign(null, message, seal.key)));

describe('the payment the main wallet signs in advance', () => {
  it.each([['a token', terms(), 7], ['SOL', terms({ mint: null, decimals: 9 }), 6]] as const)('says one payment and nothing else (%s)', (_name, t, count) => {
    const message = parseMessageV0(paymentMessage(t, window, nonce, seal.address)), list = decompileMessageV0(message, {});
    expect(list).toHaveLength(count);
    expect(message.blockhash).toBe(nonce.value); expect(message.staticKeys.slice(0, message.header[0])).toEqual([owner.address, seal.address]);
    // Its nonce first, then the fee, then the two dates: the seal signs only the first of them, and can spend nothing.
    expect(list[0]!.accounts[0]!.pubkey).toBe(nonce.account); expect([...list[1]!.data].slice(0, 1)).toEqual([2]); expect([...list[2]!.data].slice(0, 1)).toEqual([3]);
    expect([list[3]!, list[4]!].map(ix => [ix.programId, Number(readU64(ix.data, 3)), ix.data[11]])).toEqual([[LIGHTHOUSE, window.from, 4], [LIGHTHOUSE, window.until, 3]]);
    expect(list.flatMap((ix, i) => ix.accounts.filter(a => a.pubkey === seal.address).map(a => [i, a.isSigner, a.isWritable]))).toEqual([[3, true, false]]);
    const pay = list.at(-1)!;
    if (t.mint) { expect(pay.accounts.map(a => a.pubkey)).toEqual([accountOf(owner.address, USDC), USDC, accountOf(payee.address, USDC), owner.address]); expect(readU64(pay.data, 1)).toBe(25_000_000n); expect(list[5]!.accounts[2]!.pubkey).toBe(payee.address); }
    else { expect(pay.accounts.map(a => a.pubkey)).toEqual([owner.address, payee.address]); expect(readU64(pay.data, 4)).toBe(25_000_000n); }
    // A wallet that finds both fee instructions has none to add.
    expect(PAYMENT_FEE).toBe(22_000n);
  });
  it('is taken from the wallet only as it was asked for', () => {
    const message = paymentMessage(terms(), window, nonce, seal.address), wire = sealSigns(message), signed = walletSigns(owner, wire);
    const read = ownerSigned(signed, message, owner.address, seal.address);
    expect(read.raw).toBe(signed); expect(read.signature).toBe(base58Encode(parseTransaction(fromBase64(signed)).signatures[0]!));
    // A wallet that changes a byte and signs its own version: the seal is not on it.
    const other = paymentMessage(terms({ amount: '25000001' }), window, nonce, seal.address), kept = parseTransaction(fromBase64(wire)).signatures[1]!;
    const changed = toBase64(serializeSignedTransaction([new Uint8Array(sign(null, other, owner.key)), kept], other));
    expect(() => ownerSigned(changed, message, owner.address, seal.address)).toThrow('SCHEDULED_PAYMENT_CHANGED_BY_WALLET');
    expect(() => ownerSigned(changed, other, owner.address, seal.address)).toThrow('SCHEDULED_PAYMENT_SIGNATURE_INVALID');
    for (const bad of [wire, walletSigns({ ...stranger, address: owner.address }, wire), '', 'AAAA', null]) expect(() => ownerSigned(bad, message, owner.address, seal.address)).toThrow(/^SCHEDULED_PAYMENT_/);
  });
  it('refuses terms that are not a payment', () => {
    for (const [bad, code] of [[terms({ recipient: owner.address }), 'RECIPIENT'], [terms({ recipient: accountOf(payee.address, USDC) }), 'RECIPIENT'], [terms({ recipient: '1'.repeat(32) }), 'RECIPIENT'], [terms({ amount: '0' }), 'AMOUNT'], [terms({ amount: '-1' }), 'AMOUNT'], [terms({ amount: (2n ** 63n).toString() }), 'AMOUNT'],
      [terms({ decimals: 9 }), 'ASSET'], [terms({ mint: stranger.address }), 'ASSET'], [terms({ mint: null }), 'ASSET']] as const) expect(() => checkedTerms(bad), code).toThrow(`SCHEDULED_PAYMENT_${code}`);
    expect(() => paymentMessage(terms(), { from: window.until, until: window.from }, nonce, seal.address)).toThrow('WINDOW_INVALID');
    for (const who of [owner.address, payee.address, nonce.account]) expect(() => paymentMessage(terms(), window, nonce, who)).toThrow('SEAL_INVALID');
  });
  it('opens and takes back every nonce account of the longest plan within the size of a transaction', () => {
    const blockhash = nonce.value, indexes = Array.from({ length: MOST_PAYMENTS }, (_, i) => i);
    const open = setupMessage(owner.address, openNonces(owner.address, PLAN, indexes.slice(-OPENED_AT_ONCE)), blockhash, seal.address, T0), back = setupMessage(owner.address, takeBackNonces(owner.address, indexes.map(i => ({ account: nonceAccount(owner.address, PLAN, i), lamports: NONCE_DEPOSIT }))), blockhash, seal.address, T0);
    for (const message of [open, back]) expect(fromBase64(sealSigns(message)).length).toBeLessThanOrEqual(1_232);
    expect(new Set(indexes.map(i => nonceAccount(owner.address, PLAN, i))).size).toBe(MOST_PAYMENTS);
  });
});

describe('its dates', () => {
  const dates = (over: Partial<PaymentDates> = {}): PaymentDates => ({ first: '2027-01-31', time: '09:00', timezone: 'America/Sao_Paulo', repeat: 'MONTHLY', count: 3, ...over }), now = Date.parse('2027-01-20T00:00:00Z');
  it('are fixed when it is signed, in the person’s own time zone, and end with the month', () => {
    expect(paymentWindows(dates(), now).map(w => new Date(w.from * 1000).toISOString())).toEqual(['2027-01-31T12:00:00.000Z', '2027-02-28T12:00:00.000Z', '2027-03-31T12:00:00.000Z']);
    expect(paymentWindows(dates({ repeat: 'BIWEEKLY', count: 2 }), now).map(w => new Date(w.from * 1000).toISOString().slice(0, 10))).toEqual(['2027-01-31', '2027-02-14']);
    expect(paymentWindows(dates(), now).every(w => w.until - w.from === WINDOW_SECONDS)).toBe(true);
  });
  it('are refused when nothing could be signed for them', () => {
    for (const bad of [dates({ count: 0 }), dates({ count: MOST_PAYMENTS + 1 }), dates({ repeat: 'ONCE', count: 2 }), dates({ first: '2027-02-30' }), dates({ time: '9' }), dates({ timezone: 'Mars/Base' })]) expect(() => paymentWindows(bad, now)).toThrow('DATES_INVALID');
    expect(() => paymentWindows(dates({ first: '2027-01-19' }), now)).toThrow('TOO_SOON');
    expect(() => paymentWindows(dates({ first: '2028-02-01', count: 12 }), now)).toThrow('TOO_LATE');
  });
});

describe('at rest', () => {
  const key = randomBytes(32), at = { owner: owner.address, planId: PLAN, index: 3 };
  it('opens only where it was put, with the key it was put there with', () => {
    const vault = paymentVault(key, 'default'), sealed = vault.seal(at, 'signed bytes');
    expect(vault.open(at, sealed)).toBe('signed bytes'); expect(sealed).not.toContain('signed'); expect(vault.seal(at, 'signed bytes')).not.toBe(sealed);
    for (const other of [{ ...at, index: 4 }, { ...at, planId: 'sp_other' }, { ...at, owner: payee.address }]) expect(() => vault.open(other, sealed)).toThrow('SEALED_INVALID');
    expect(() => paymentVault(key, 'other').open(at, sealed)).toThrow('SEALED_INVALID'); expect(() => paymentVault(randomBytes(32), 'default').open(at, sealed)).toThrow('KEY_CHANGED');
    expect(() => vault.open(at, sealed.slice(0, -4) + 'AAAA')).toThrow('SEALED_INVALID'); expect(() => vault.open(at, '')).toThrow('SEALED_INVALID');
  });
  it('is off by default, and off when anything it needs is missing or wrong', () => {
    const good = { FLOFI_SCHEDULED_PAYMENTS: 'enabled', FLOFI_SCHEDULED_PAYMENTS_KEY: key.toString('base64'), GRYLOO_SOLANA_RPC_URL: 'https://rpc.invalid/key' };
    expect(readScheduledPaymentsConfig({})).toEqual({ enabled: false, code: 'SCHEDULED_PAYMENTS_NOT_ENABLED', reason: null });
    expect(readScheduledPaymentsConfig(good)).toMatchObject({ enabled: true, mocked: false });
    for (const [patch, reason] of [[{ FLOFI_SCHEDULED_PAYMENTS: 'yes' }, 'FLOFI_SCHEDULED_PAYMENTS'], [{ FLOFI_SCHEDULED_PAYMENTS_KEY: '' }, 'FLOFI_SCHEDULED_PAYMENTS_KEY'], [{ FLOFI_SCHEDULED_PAYMENTS_KEY: Buffer.alloc(32).toString('base64') }, 'FLOFI_SCHEDULED_PAYMENTS_KEY'],
      [{ GRYLOO_SOLANA_RPC_URL: undefined }, 'GRYLOO_SOLANA_RPC_URL'], [{ GRYLOO_SOLANA_RPC_URL: 'http://rpc.invalid' }, 'GRYLOO_SOLANA_RPC_URL'], [{ FLOFI_SCHEDULED_PAYMENTS_TEST_RPC: 'https://rpc.invalid' }, 'FLOFI_SCHEDULED_PAYMENTS_TEST_RPC'],
      [{ FLOFI_SCHEDULED_PAYMENTS_TEST_RPC: 'http://127.0.0.1:9', VERCEL: '1' }, 'FLOFI_SCHEDULED_PAYMENTS_TEST_RPC']] as const) expect(readScheduledPaymentsConfig({ ...good, ...patch })).toEqual({ enabled: false, code: 'SCHEDULED_PAYMENTS_CONFIGURATION_INVALID', reason });
  });
});

describe('amounts and reasons', () => {
  it('reads and writes amounts exactly', () => {
    expect([native('1.5', 9), native('0.000001', 6), native('10.50', 1)]).toEqual(['1500000000', '1', '105']); expect([decimal(1_500_000_000n, 9), decimal(1n, 6), decimal(100n, 0)]).toEqual(['1.5', '0.000001', '100']);
    for (const bad of ['', '1,5', '01', '1.0000001', '-1', '1e3', 5]) expect(() => native(bad, 6)).toThrow('AMOUNT_INVALID');
  });
  it('says why the network would refuse a payment', () => {
    expect([[{ InstructionError: [6, { Custom: 1 }] }, 6], [{ InstructionError: [5, { Custom: 1 }] }, 5], [{ InstructionError: [5, { Custom: 1 }] }, 6], [{ InstructionError: [5, 'IllegalOwner'] }, 6], [{ InstructionError: [3, { Custom: 6001 }] }, 6], [{ InstructionError: [4, { Custom: 6001 }] }, 5], ['BlockhashNotFound', 5], ['InsufficientFundsForFee', 5], [{ InstructionError: [6, { Custom: 17 }] }, 6], ['AccountInUse', 5], [{ InsufficientFundsForRent: { account_index: 0 } }, 5], [{ InsufficientFundsForRent: { account_index: 4 } }, 5]]
      .map(([err, last]) => whyItFails(err, last as number))).toEqual(['BALANCE_LOW', 'BALANCE_LOW', 'SOL_LOW', 'RECIPIENT_ACCOUNT_CHANGED', 'NOT_YET', 'WINDOW_OVER', 'NONCE_CHANGED', 'SOL_LOW', 'ACCOUNT_FROZEN', 'SIMULATION_FAILED', 'SOL_LOW', 'RECIPIENT_BELOW_RENT']);
  });
});
