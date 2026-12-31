// SPDX-License-Identifier: AGPL-3.0-only
/** BUILD-FLOFI-WORKFLOW-FAST-CONTINUATION-001: what a credit allows, and that nothing malformed, lost or changed ever allows anything. Pure. */
import { describe, expect, it } from 'vitest';
import { ZEROX_GASLESS_CHAINS } from '../gas-abstraction/config.ts';
import { CREDIT_FRESH_MS, creditAllows as allows, creditedRecord, creditFollows, creditOf, exactSpend, RELAYED_SWAP_CHAINS, type CreditLevel, type DeliveryCredit } from './delivery-credit.ts';

const AT = '2026-12-31T12:00:00.000Z', TOKEN = '0x' + 'a'.repeat(40), WRAPPED = '0x' + 'b'.repeat(40);
const credit = (level: CreditLevel, others: string | null = '0'): DeliveryCredit => ({ level, others, at: AT });
const creditAllows = (of: DeliveryCredit | null, exact: string | null, after = 0) => allows(of, exact, new Date(Date.parse(AT) + after));

describe('when the next step may be signed', () => {
  it('a delivery with depth only: for an exact amount of the token that the wallet does not hold beside it', () => {
    expect(creditAllows(credit('CONFIRMED', '0'), '10')).toBe(true);
    expect(creditAllows(credit('CONFIRMED', '9'), '10')).toBe(true);
    // The wallet could pay without the delivery: its own funds would be spent if the network went back.
    expect(creditAllows(credit('CONFIRMED', '10'), '10')).toBe(false);
    expect(creditAllows(credit('CONFIRMED', '11'), '10')).toBe(false);
    expect(creditAllows(credit('CONFIRMED', null), '10')).toBe(false);
    expect(creditAllows(credit('CONFIRMED', '0'), null)).toBe(false);
  });
  it('posted on Ethereum or final: for any step; lost or absent: for none', () => {
    for (const level of ['POSTED', 'FINAL'] as const) for (const exact of ['10', null]) expect(creditAllows(credit(level, '999'), exact)).toBe(true);
    for (const exact of ['10', null]) { expect(creditAllows(credit('LOST'), exact)).toBe(false); expect(creditAllows(null, exact)).toBe(false); }
  });
  it('a delivery with depth only counts while what the wallet holds was read lately; a posted one needs no other look', () => {
    expect(creditAllows(credit('CONFIRMED'), '10', CREDIT_FRESH_MS)).toBe(true);
    expect(creditAllows(credit('CONFIRMED'), '10', CREDIT_FRESH_MS + 1)).toBe(false);
    expect(creditAllows(credit('POSTED'), null, 3_600_000)).toBe(true);
  });
  it('an exact amount is a token transfer, swap, supply or bridge; never the network\'s own coin, a repayment, a pool, or a bridge that may unwrap first', () => {
    const step = (action: string, address: string | null = TOKEN, chain = 'eip155:42161') => exactSpend({ action, chain, address, amount: '7' }, WRAPPED);
    for (const action of ['transfer', 'swap', 'supply', 'bridge']) { expect(step(action)).toBe('7'); expect(step(action, null)).toBeNull(); }
    for (const action of ['repay', 'add_liquidity', 'withdraw', 'borrow', 'unknown']) expect(step(action)).toBeNull();
    expect(step('bridge', WRAPPED.toUpperCase().replace('0X', '0x'))).toBeNull();
    expect(step('supply', WRAPPED)).toBe('7');
    // A swap a relayer may send later could still run once the delivery is gone, with other funds.
    expect(RELAYED_SWAP_CHAINS).toEqual(ZEROX_GASLESS_CHAINS);
    for (const action of ['swap', 'asset.swap.exact-input']) expect(step(action, TOKEN, RELAYED_SWAP_CHAINS[0])).toBeNull();
    expect(step('transfer', TOKEN, RELAYED_SWAP_CHAINS[0])).toBe('7');
  });
});
describe('the record of a credit', () => {
  it('is read only when well formed', () => {
    expect(creditOf({ ...credit('POSTED'), more: 1 })).toEqual(credit('POSTED'));
    for (const bad of [null, 'FINAL', [], {}, { ...credit('FINAL'), level: 'SAFE' }, { ...credit('FINAL'), others: '-1' }, { ...credit('FINAL'), others: 1 }, { ...credit('FINAL'), others: undefined },
      { ...credit('FINAL'), at: 'soon' }]) expect(creditOf(bad)).toBeNull();
  });
  it('only ever moves forward, and what the wallet held never falls', () => {
    expect(creditFollows(credit('CONFIRMED', '5'), credit('CONFIRMED', '6'))).toBe(true);
    expect(creditFollows(credit('CONFIRMED', '5'), credit('LOST', '5'))).toBe(true);
    expect(creditFollows(credit('CONFIRMED', null), credit('POSTED', null))).toBe(true);
    for (const [before, after] of [[credit('POSTED'), credit('CONFIRMED')], [credit('LOST'), credit('FINAL')], [credit('CONFIRMED', '5'), credit('POSTED', '4')], [credit('CONFIRMED', '5'), credit('POSTED', null)],
      [credit('CONFIRMED'), null]] as const) expect(creditFollows(before, after)).toBe(false);
  });
  const universal = { format: 'flofi.universal-run.v1', verdict: 'PENDING', source: { final: false }, destination: { amount: '10', orderBound: true, final: false }, credit: credit('CONFIRMED') };
  it('gives the readers of a delivered amount the shape they check, and changes nothing of the record', () => {
    const before = JSON.stringify(universal), read = creditedRecord(universal)!;
    expect(read.record).toMatchObject({ verdict: 'RECONCILED', source: { final: true }, destination: { amount: '10', final: true }, received: '10' });
    expect(JSON.stringify(universal)).toBe(before);
    // Mayan: the delivery is not on the record until it is final.
    expect(creditedRecord({ ...universal, destination: null, credit: { ...credit('POSTED'), delivery: universal.destination } })!.record).toMatchObject({ destination: { amount: '10', final: true } });
  });
  it('gives nothing for a record that ended, was refunded, lost its delivery, or names no order', () => {
    for (const patch of [{ verdict: 'RECONCILED' }, { verdict: 'DIVERGENT' }, { verdict: 'REFUNDED' }, { source: null }, { refund: { amount: '10' } }, { credit: credit('LOST') }, { credit: undefined },
      { destination: null }, { destination: { ...universal.destination, orderBound: false } }]) expect(creditedRecord({ ...universal, ...patch })).toBeNull();
  });
});
