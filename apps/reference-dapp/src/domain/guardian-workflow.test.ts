// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-POSITION-GUARDIAN-001: how much each step of a prepared workflow spends, and what pays for it. The rules are checked over many deterministic values; that the engine builds these
 * steps, on every network, is in `server/guardian-prepare.test.ts` and `server/guardian-prepare-pools.test.ts`.
 */
import { describe, expect, it } from 'vitest';
import { platformFeeAmount } from '../platform-fee/policy';
import { bridgeStep, chained, draftStrategy, freeOf, fundedBy, grossOf, lendingStep, openStep, rebalanceDraft, swapStep, withdrawOptions, type DraftToken } from './guardian-workflow';
import type { LoanAsset, LoanView } from './lending-restore';
import type { RebalancePlan } from './liquidity-rebalance';

/** A deterministic stream: the same values on every run. */
function stream(seed: bigint) {
  let state = seed;
  const next = () => (state = (state * 6364136223846793005n + 1442695040888963407n) & ((1n << 64n) - 1n)) >> 11n;
  return (limit: bigint) => next() % limit;
}
const BASE = 'eip155:8453', OWNER = `0x${'2'.repeat(40)}`;
const USDC: DraftToken = { chain: BASE, network: 'base', address: '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913', symbol: 'USDC', decimals: 6 };
const WETH: DraftToken = { chain: BASE, network: 'base', address: '0x4200000000000000000000000000000000000006', symbol: 'WETH', decimals: 18 };
const words = { EN: 'x', PT: 'x' };

describe('the steps', () => {
  it('name a token of a swap by its address, so no other one with its symbol can take its place', () => {
    const { strategy, moves, delivers } = swapStep({ token: USDC, units: 1_500_001n }, WETH, 50);
    expect(strategy).toEqual({ action: 'swap', network: 'base', inputAsset: `${USDC.address}@6`, outputAsset: `${WETH.address}@18`, amount: '1.500001', slippageBps: 50 });
    expect([moves, delivers]).toEqual([[{ token: USDC, units: 1_500_001n }], WETH]);
  });
  it('serve the wallet itself, in the position it named', () => {
    const aave = { label: 'Aave V3 (Base)', protocol: 'aave-v3' } as const;
    const kamino = { label: 'Kamino Main Market', protocol: 'kamino-lend', market: 'kamino-main-usdc', position: 'obligation' } as const;
    const earn = { label: 'Jupiter Lend Earn · USDC', protocol: 'jupiter-lend', market: 'jupiter-lend-earn-usdc', position: null } as const;
    const move = { token: USDC, units: 7n }, of = (kind: Parameters<typeof lendingStep>[0], place: Parameters<typeof lendingStep>[1], whole = false) => lendingStep(kind, place, move, OWNER, whole);
    expect(of('repay', aave).strategy).toEqual({ action: 'repay', network: 'base', asset: 'USDC', amount: '0.000007', beneficiary: OWNER });
    expect(of('collateral', aave).strategy).toEqual({ action: 'supply', network: 'base', asset: 'USDC', amount: '0.000007', beneficiary: OWNER });
    // A withdrawal goes to the wallet that signs it: there is nobody to name.
    expect(of('withdraw', aave).strategy).toEqual({ action: 'withdraw', network: 'base', asset: 'USDC', amount: '0.000007' });
    expect(of('repay', kamino).strategy).toEqual({ action: 'repay', network: 'base', asset: 'USDC', amount: '0.000007', protocol: 'kamino', market: 'kamino-main-usdc', position: 'obligation' });
    expect(of('withdraw', earn, true).strategy).toEqual({ action: 'withdraw', network: 'base', asset: 'USDC', amount: '0.000007', protocol: 'jupiter-lend', market: 'jupiter-lend-earn-usdc', mode: 'FULL' });
    // Only a withdrawal brings something a later step can spend.
    expect([of('withdraw', aave).delivers, of('repay', aave).delivers, of('supply', kamino).delivers]).toEqual([USDC, null, null]);
    expect([of('collateral', aave).words.EN, of('supply', earn).words.PT]).toEqual(['Add 0.000007 USDC as collateral on Aave V3 (Base)', 'Depositar 0,000007 USDC em Jupiter Lend Earn · USDC']);
  });
  it('are one strategy, each paid by the one before it, or one by itself', () => {
    const far = { ...USDC, chain: 'eip155:42161', network: 'arbitrum-one', address: '0xaf88d065e77c8cc2239327c5edb3a432268e5831' };
    const first = lendingStep('withdraw', { label: 'A', protocol: 'aave-v3' }, { token: USDC, units: 5n }, OWNER);
    const bridge = bridgeStep({ token: USDC, units: 5n }, far, ['Base', 'Arbitrum One']);
    const draft = chained([first, bridge, lendingStep('supply', { label: 'B', protocol: 'aave-v3' }, { token: far, units: 5n }, OWNER)]);
    expect(draft.bindings).toEqual([{ step: 1, amountFrom: 0 }, { step: 2, amountFrom: 1 }]);
    expect(draftStrategy(draft)).toEqual({ version: 2, steps: draft.steps.map(step => step.strategy), bindings: draft.bindings });
    expect([bridge.strategy, bridge.delivers, bridge.words.EN]).toEqual([{ action: 'bridge', sourceNetwork: 'base', destinationNetwork: 'arbitrum-one', asset: 'USDC', outputAsset: 'USDC', amount: '0.000005' }, far, 'Bridge 0.000005 USDC from Base to Arbitrum One']);
    expect(draftStrategy(chained([first]))).toEqual({ version: 1, ...first.strategy });
  });
  it('open the new position with the bought coin from the swap, and with no swap from both coins alone', () => {
    const open = openStep([WETH, USDC], [10n ** 18n, 3_000_000_000n], { tickLower: -200, tickUpper: 200 }, 500, 500, 50, words);
    const plan = (swap: RebalancePlan['swap']): RebalancePlan => ({ swap, maxima: [10n ** 18n, 3_000_000_000n], deposit: [0n, 0n], left: [0n, 0n] });
    expect(open.strategy).toEqual({ action: 'add_liquidity', network: 'base', maxAmounts: { WETH: '1', USDC: '3000' }, range: { unit: 'tick', lower: '-200', upper: '200' }, feeTier: 500, slippageBps: 50 });
    expect(rebalanceDraft([WETH, USDC], plan(null), open, 50)).toEqual({ steps: [open], bindings: [] });
    const { steps, bindings } = rebalanceDraft([WETH, USDC], plan({ sells: 1, amountIn: 3_000_000n, out: 10n ** 15n }), open, 50);
    expect([steps[0]!.moves, steps[0]!.delivers, steps[1], bindings]).toEqual([[{ token: USDC, units: 3_000_000n }], WETH, open, [{ step: 1, amountFrom: 0 }]]);
    // Orca's pool says its own fee.
    expect(openStep([WETH, USDC], [1n, 1n], { tickLower: -64, tickUpper: 64 }, null, 3_000, 50, words)).toMatchObject({ strategy: expect.not.objectContaining({ feeTier: expect.anything() }), range: { feeTier: 3_000 } });
  });
});

describe('which one, when several would do', () => {
  const [a, b] = [{ units: 10n }, { units: 20n }], held = (...balances: (bigint | null)[]) => (option: { units: bigint }) => balances[[a, b].indexOf(option as typeof a)]!;
  it('is the one that can be paid, and otherwise a question', () => {
    expect(fundedBy([a], () => 10n)).toEqual({ kind: 'ONE', option: a });
    expect(fundedBy([a], () => 9n)).toEqual({ kind: 'SHORT' });
    expect(fundedBy([a, b], held(9n, 20n))).toEqual({ kind: 'ONE', option: b });
    expect(fundedBy([a, b], held(10n, 20n))).toEqual({ kind: 'CHOOSE', options: [a, b] });
    expect(fundedBy([a, b], held(0n, 0n))).toEqual({ kind: 'SHORT' });
  });
  it('is not decided on a balance nobody read', () => {
    expect(fundedBy([a], () => null)).toEqual({ kind: 'UNREAD' });
    // The other one can be paid, and this one perhaps too: then there would be something to choose.
    expect(fundedBy([a, b], held(null, 20n))).toEqual({ kind: 'UNREAD' });
    expect(fundedBy([a, b], held(null, 0n))).toEqual({ kind: 'UNREAD' });
  });
});

describe('what can leave a position', () => {
  const asset = (units: bigint, change: Partial<LoanAsset> = {}): LoanAsset => ({ address: WETH.address, market: null, symbol: 'WETH', decimals: 18, leg: { units, num: 3_000n * 10n ** 8n, den: 10n ** 18n, weightBps: 8_300n }, takes: null, gives: null, ...change });
  const loan = (deposit: LoanAsset, debt: bigint, idle: readonly LoanAsset[] = []): LoanView => ({ loan: { worth: deposit.leg.units * deposit.leg.num / deposit.leg.den, debt, thresholdBps: 8_300n }, debts: [], collateral: [deposit], idle });
  it('is never more than the deposit, the market or the margin allow, over many loans', () => {
    const random = stream(7n);
    let partial = 0, whole = 0, none = 0;
    for (let round = 0; round < 400; round += 1) {
      const units = random(50n * 10n ** 18n) + 1n, deposit = asset(units, random(3n) === 0n ? { gives: random(2n * units) } : {});
      const worth = deposit.leg.units * deposit.leg.num / deposit.leg.den, debt = random(4n) === 0n ? 0n : random(worth + 1n), aave = random(2n) === 1n;
      const view: LoanView = debt === 0n ? { loan: { worth: 0n, debt: 0n, thresholdBps: 0n }, debts: [], collateral: [], idle: [deposit] } : loan(deposit, debt), [option] = withdrawOptions(view, aave);
      if (!option) { none += 1; continue; }
      expect(option.units, `${round}`).toBeGreaterThan(0n);
      expect(option.units, `${round}`).toBeLessThanOrEqual(aave ? units - 10n : units);
      if (deposit.gives !== null) expect(option.units, `${round}`).toBeLessThanOrEqual(deposit.gives);
      if (debt > 0n) expect(((units - option.units) * 3_000n * 10n ** 8n / 10n ** 18n) * 8_300n, `${round}`).toBeGreaterThanOrEqual(2n * 10_000n * debt);
      // "Everything" is one instruction only where the protocol has one, and only when it is everything.
      expect(option.whole, `${round}`).toBe(!aave && debt === 0n && option.units === units);
      if (option.whole) whole += 1; else partial += 1;
    }
    expect([partial > 40, whole > 20, none > 20]).toEqual([true, true, true]);
  });
  it('says why less than all of it comes out', () => {
    const deposit = asset(10n ** 19n), limits = (view: LoanView, aave: boolean) => withdrawOptions(view, aave).map(option => option.limits);
    const free = (item: LoanAsset): LoanView => ({ loan: { worth: 0n, debt: 0n, thresholdBps: 0n }, debts: [], collateral: [], idle: [item] });
    expect(limits(free(deposit), false)).toEqual([[]]);
    expect(limits(free(deposit), true)).toEqual([['GUARDIAN_LIMIT_DUST']]);
    expect(limits(free(asset(10n ** 19n, { gives: 10n ** 18n })), true)).toEqual([['GUARDIAN_LIMIT_MARKET_LIQUIDITY']]);
    expect(limits(loan(deposit, 5_000n * 10n ** 8n), true)).toEqual([['GUARDIAN_LIMIT_MARGIN_KEPT']]);
    // A loan below FloFi's margin gives nothing back, not even a deposit that backs nothing: the Guardian proposes nothing out of a position at risk.
    expect(limits(loan(deposit, 20_000n * 10n ** 8n, [asset(5n * 10n ** 18n)]), true)).toEqual([]);
    expect(limits(loan(deposit, 5_000n * 10n ** 8n, [asset(5n * 10n ** 18n)]), true)).toEqual([['GUARDIAN_LIMIT_MARGIN_KEPT'], ['GUARDIAN_LIMIT_DUST']]);
  });
});

describe('what is free, and what has to be handed over', () => {
  it('is never negative, and leaves everything that was to stay', () => {
    const random = stream(3n);
    for (let round = 0; round < 500; round += 1) {
      const balance = random(10n ** 12n), kept = { keep: random(10n ** 12n), reserve: random(10n ** 9n), committed: random(10n ** 11n) }, free = freeOf(balance, kept);
      const stays = kept.keep + kept.reserve + kept.committed;
      expect(free).toBe(balance > stays ? balance - stays : 0n);
    }
  });
  it('is the least amount that still arrives whole after FloFi\'s own fee', () => {
    const random = stream(5n), arrives = (gross: bigint) => gross - platformFeeAmount(gross);
    for (let round = 0; round < 2_000; round += 1) {
      const net = random(round % 3 === 0 ? 2_000n : 10n ** 15n) + 1n, gross = grossOf(net, 80n);
      expect(arrives(gross), `${net}`).toBeGreaterThanOrEqual(net);
      expect(arrives(gross - 1n), `${net} least`).toBeLessThan(net);
      expect(grossOf(net, 0n)).toBe(net);
    }
  });
});
