// SPDX-License-Identifier: AGPL-3.0-only
/** BUILD-FLOFI-UFA-005: how one step's network fee is paid, told apart by operation, deployment, wallet and network, and what it is about. Exact integers: the figures here are worked out by hand. */
import { describe, expect, it } from 'vitest';
import { feeWay, networkFee, networkLines, totalOf, usdOf, wayRank, type FeeStep, type FeeWallet, type NetworkFeeFacts } from './network-fees';
import { networkOfCopilot } from './network-registry';

const base = networkOfCopilot('BASE'), ethereum = networkOfCopilot('ETHEREUM'), arbitrum = networkOfCopilot('ARBITRUM'), robinhood = networkOfCopilot('ROBINHOOD'), solana = networkOfCopilot('SOLANA');
const USDC = { base: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913', solana: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v' }, USDG = '0x5fc5360d0400a0fd4f2af552add042d716f1d168';
const asset = (network: typeof base, address: string | null, symbol = address ? 'USDC' : 'ETH', decimals = address ? 6 : 18) => ({ network, address, symbol, decimals });
const facts: NetworkFeeFacts = { gasPrice: { 'eip155:1': '10000000', 'eip155:8453': '10000000', 'eip155:42161': '10000000', 'eip155:4663': '10000000' }, circle: ['eip155:8453'], kora: ['USDC'], gasless: ['eip155:4663'], bridges: ['eip155:8453>eip155:42161'] }, prices = { ETH: '4000', SOL: '150' };
const off: NetworkFeeFacts = { ...facts, circle: [], kora: [], gasless: [] };
const step = (more: Partial<FeeStep> = {}): FeeStep => ({ action: 'TRANSFER', network: base, spends: asset(base, USDC.base) as never, amount: 100_000_000n, inPlan: true, ...more });
const swap = (more: Partial<FeeStep> = {}) => step({ action: 'SWAP', network: solana, spends: asset(solana, USDC.solana) as never, inPlan: false, ...more });
const wallet = (native: bigint | null, free = 0n, address = USDC.base): FeeWallet => ({ native, tokens: [{ address, symbol: 'USDC', decimals: 6, free }] });

describe('what a fee is about', () => {
  it('money is rounded up, and what has no price has no value', () => {
    expect(usdOf(1n, 18, '4000')).toBe(1n); expect(usdOf(1_500_000n, 6, '1')).toBe(1_500_000n); expect(usdOf(1n, 0, '0.0000001')).toBe(1n);
    for (const price of [undefined, '0', '', '-1', '1e3', 'NaN']) expect(usdOf(1n, 6, price)).toBeNull();
  });
  it('the gas of the step at the price of now; where posting costs gas, half as much again', () => {
    expect(networkFee(step({ network: ethereum }), facts, prices)).toEqual({ native: 650_000_000_000n, usd: 2_600n, most: 3_750_000_000_000n, asks: 0n });
    for (const network of [base, arbitrum, robinhood]) expect(networkFee(step({ network }), facts, prices).native).toBe(975_000_000_000n);
    expect(networkFee(step({ network: ethereum, spends: asset(ethereum, null) as never }), facts, prices).native).toBe(210_000_000_000n);
    expect(networkFee(step({ asks: 5n }), facts, prices).native).toBe(975_000_000_005n);
    expect(networkFee(swap(), null, prices)).toEqual({ native: 105_000n, usd: 15_750n, most: 210_000n, asks: 0n }); expect(networkFee(swap({ opensAccount: true }), null, prices).native).toBe(2_144_280n);
  });
  it('unknown without a gas price or with one that is not a number, never zero', () => {
    expect(networkFee(step(), null, prices)).toEqual({ native: null, usd: null, most: null, asks: 0n });
    for (const price of ['0', '-1', '0x10', '']) expect(networkFee(step(), { ...facts, gasPrice: { 'eip155:8453': price } }, prices).native).toBeNull();
    expect(networkFee(step(), facts, {})).toEqual({ native: 975_000_000_000n, usd: null, most: 4_725_000_000_000n, asks: 0n });
  });
});
describe('BUILD-FLOFI-UFA-006: how much of it has to be there', () => {
  const ETHEREUM_USDC = '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48', gwei = (price: string) => ({ ...facts, circle: ['eip155:1', 'eip155:8453'], gasPrice: { 'eip155:1': price, 'eip155:8453': price } });
  it('what Circle is asked to cover is set aside whole: its fixed limits, and the calls, at the price it signs', () => {
    // 755,000 and 1.8 times 65,000, at 3.04 gwei and 4,000 dollars. The permit of a payment asks for no less than its fixed limits: 695,000 at the same price.
    const way = feeWay(step({ network: ethereum, spends: asset(ethereum, ETHEREUM_USDC) as never }), wallet(0n, 900_000_000n, ETHEREUM_USDC), gwei('1000000000'), prices); expect(way).toMatchObject({ kind: 'TOKEN', mechanism: 'CIRCLE_USDC_PAYMASTER', keep: 10_603_520n }); expect(way.kind === 'TOKEN' && way.keep!).toBeGreaterThan(695_000n * 264n * 4_000n / 100_000n);
  });
  it('what was agreed is kept while it is at least four fifths of that, and no longer', () => {
    const paid = (agreed: bigint, free = 100_000_000n + agreed) => feeWay(step({ network: ethereum, spends: asset(ethereum, ETHEREUM_USDC) as never, agreed }), wallet(0n, free, ETHEREUM_USDC), gwei('1000000000'), prices);
    expect(paid(9_000_000n)).toMatchObject({ kind: 'TOKEN', keep: 9_000_000n }); expect(paid(8_482_816n)).toMatchObject({ kind: 'TOKEN', keep: 8_482_816n }); expect(paid(8_482_815n)).toMatchObject({ kind: 'NONE', reason: 'NO_BALANCE' });
  });
  it('the most of the coin has what a route charges and the rent a payment of a token on Solana is prepared with', () => {
    expect(networkFee(step({ asks: 5n }), facts, prices)).toMatchObject({ native: 975_000_000_005n, most: 4_725_000_000_005n, asks: 5n });
    const pays = step({ network: solana, spends: asset(solana, USDC.solana) as never }); expect(networkFee(pays, facts, prices).most).toBe(210_000n + 2_039_280n); expect(networkFee({ ...pays, spends: asset(solana, null, 'SOL', 9) as never }, facts, prices).most).toBe(210_000n);
  });
});
describe('what pays it', () => {
  it('the own coin first, even where a token could', () => {
    expect(feeWay(step(), wallet(1_950_000_000_000n, 900_000_000n), facts, prices)).toMatchObject({ kind: 'NATIVE', sure: true });
    // Less than twice an ordinary fee: the token pays, and without one the coin that may fall short.
    expect(feeWay(step(), wallet(1_949_999_999_999n, 900_000_000n), facts, prices)).toMatchObject({ kind: 'TOKEN' }); expect(feeWay(step(), wallet(1_949_999_999_999n), facts, prices)).toMatchObject({ kind: 'NATIVE', sure: false });
  });
  it('Solana: what an account keeps and the rent a payment of a token must be able to pay are there in full, beside twice the fee', () => {
    const paid = (native: bigint, more: Partial<FeeStep> = {}, on = off) => feeWay(swap({ action: 'TRANSFER', ...more }), wallet(native, 900_000_000n, USDC.solana), on, prices);
    expect(paid(3_140_160n)).toMatchObject({ kind: 'NATIVE', sure: true, native: 105_000n }); expect(paid(3_140_159n)).toMatchObject({ kind: 'NATIVE', sure: false });
    // Fourteen times an ordinary fee, and the payment is refused all the same: it is said to be missing, and a token pays where one can.
    expect(paid(1_500_000n)).toMatchObject({ kind: 'NONE', reason: 'NOT_CONFIGURED' }); expect(paid(1_500_000n, {}, facts)).toMatchObject({ kind: 'TOKEN', mechanism: 'PIMLICO_KORA_SPL_FEE' });
    expect(paid(1_100_880n, { action: 'SWAP' })).toMatchObject({ kind: 'NATIVE', sure: true }); expect(paid(3_140_160n, { action: 'SWAP', opensAccount: true })).toMatchObject({ sure: true, native: 2_144_280n });
    // A rent is no estimate: a quarter of it opens nothing.
    expect(paid(600_000n, { action: 'SWAP', opensAccount: true })).toMatchObject({ kind: 'NONE' });
  });
  it('without a price for the coin, whether a token pays is unknown when there is one, and never that nothing does', () => {
    const blind = { ...facts, gasPrice: {} };
    expect(feeWay(step(), wallet(0n, 900_000_000n), blind, prices)).toMatchObject({ kind: 'UNKNOWN', empty: true }); expect(feeWay(swap(), wallet(0n, 900_000_000n, USDC.solana), facts, {})).toMatchObject({ kind: 'UNKNOWN', empty: true });
    expect(feeWay(step(), wallet(0n), blind, prices)).toMatchObject({ kind: 'NONE', reason: 'NO_BALANCE' });
  });
  it('a coin that was not read is unknown, never missing', () => { expect(feeWay(step(), wallet(null), facts, prices)).toMatchObject({ kind: 'UNKNOWN', empty: false }); expect(feeWay(step(), wallet(0n), null, prices)).toMatchObject({ kind: 'UNKNOWN', empty: true }); });
  it('Circle: USDC, in a plan, with room beside what the step spends, and only if the wallet can sign it', () => {
    expect(feeWay(step(), wallet(0n, 100_500_000n), facts, prices)).toMatchObject({ kind: 'TOKEN', mechanism: 'CIRCLE_USDC_PAYMASTER', symbol: 'USDC', keep: 500_000n, depends: true, more: 1 });
    expect(feeWay(step(), wallet(0n, 100_499_999n), facts, prices)).toMatchObject({ kind: 'NONE', reason: 'NO_BALANCE' });
    expect(feeWay(step({ inPlan: false }), wallet(0n, 900_000_000n), facts, prices)).toMatchObject({ kind: 'NONE', reason: 'NEEDS_PLAN' });
    expect(feeWay(step(), wallet(0n, 900_000_000n), off, prices)).toMatchObject({ kind: 'NONE', reason: 'NOT_CONFIGURED' });
    expect(feeWay(step({ spends: asset(base, null) as never }), wallet(0n, 900_000_000n), facts, prices)).toMatchObject({ kind: 'NONE', reason: 'NOT_COMPATIBLE' });
  });
  it('Circle: a bridge only where a group carries it, and never one that asks for the coin', () => {
    const bridge = (more: Partial<FeeStep>) => feeWay(step({ action: 'BRIDGE', to: 'eip155:42161', grouped: true, ...more }), wallet(0n, 900_000_000n), facts, prices);
    expect(bridge({})).toMatchObject({ kind: 'TOKEN' }); for (const more of [{ grouped: false }, { to: 'eip155:1' }, { asks: 1n }]) expect(bridge(more)).toMatchObject({ kind: 'NONE', reason: 'NOT_COMPATIBLE' });
  });
  it('Kora: a swap or a payment of a token on Solana, never a bridge, with a token it takes', () => {
    const paid = (more: Partial<FeeStep>, on = facts, free = 900_000_000n) => feeWay(swap(more), wallet(0n, free, USDC.solana), on, prices);
    expect(paid({})).toMatchObject({ kind: 'TOKEN', mechanism: 'PIMLICO_KORA_SPL_FEE', symbol: 'USDC', depends: false, more: 0 }); expect(paid({ action: 'TRANSFER' })).toMatchObject({ kind: 'TOKEN' });
    expect(paid({ action: 'BRIDGE', to: 'eip155:8453' })).toMatchObject({ kind: 'NONE', reason: 'NOT_COMPATIBLE' }); expect(paid({}, off)).toMatchObject({ kind: 'NONE', reason: 'NOT_CONFIGURED' });
    expect(paid({}, { ...facts, kora: ['USDT'] })).toMatchObject({ kind: 'NONE', reason: 'NO_BALANCE' }); expect(paid({}, facts, 100_000_000n)).toMatchObject({ kind: 'NONE', reason: 'NO_BALANCE' });
  });
  it('0x on Robinhood Chain: a token for a token, out of the trade, if the wallet can sign it, and nothing else', () => {
    const paid = (more: Partial<FeeStep>, on = facts) => feeWay(step({ action: 'SWAP', network: robinhood, spends: asset(robinhood, USDG, 'USDG') as never, brings: asset(robinhood, '0x00000000000000000000000000000000000000aa', 'TSLA', 18) as never, inPlan: false, ...more }), { native: 0n, tokens: [] }, on, prices);
    const way = paid({}); expect(way).toMatchObject({ kind: 'TOKEN', mechanism: 'ZEROX_GASLESS_SWAP', keep: null, symbol: null, depends: true, more: 0 });
    // It is not free: what it is about is unknown until it is quoted, and it is inside the trade.
    expect(networkLines([way])).toEqual([{ kind: 'NETWORK', certainty: 'UNKNOWN', usd: null, inside: true, paid: null }]);
    // Buying the coin with none of it is what somebody without it asks for, and 0x never does it.
    for (const brings of [asset(robinhood, null) as never, undefined]) expect(paid({ brings })).toMatchObject({ kind: 'NONE', reason: 'NOT_COMPATIBLE' });
    expect(paid({ action: 'TRANSFER' })).toMatchObject({ kind: 'NONE', reason: 'NOT_COMPATIBLE' }); expect(paid({ spends: asset(robinhood, null) as never })).toMatchObject({ kind: 'NONE' }); expect(paid({}, off)).toMatchObject({ kind: 'NONE', reason: 'NOT_CONFIGURED' });
  });
  it('a token that only shares the name pays nothing', () => { expect(feeWay(step(), wallet(0n, 900_000_000n, '0x000000000000000000000000000000000000dEaD'), facts, prices)).toMatchObject({ kind: 'NONE', reason: 'NO_BALANCE' }); });
  it('the surest first', () => {
    const rank = (native: bigint | null, on: NetworkFeeFacts | null, free = 0n) => wayRank(feeWay(step(), wallet(native, free), on, prices));
    expect([rank(10n ** 18n, facts), rank(0n, facts, 900_000_000n), rank(10n ** 12n, off), rank(null, facts), rank(0n, off)]).toEqual([0, 2, 3, 4, 5]);
  });
});
it('a total is every line, or nothing', () => {
  const line = { kind: 'NETWORK', certainty: 'ESTIMATED', usd: 5n, inside: false, paid: null } as const; expect(totalOf([line, { ...line, usd: 7n }])).toBe(12n); expect(totalOf([line, { ...line, certainty: 'UNKNOWN', usd: null }])).toBeNull();
});
