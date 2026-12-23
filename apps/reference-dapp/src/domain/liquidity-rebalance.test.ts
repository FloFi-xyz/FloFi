// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-POSITION-GUARDIAN-001 (P03): the range and the split of a rebalance, against every unit there is (small amounts, every split tried) and against the protocols' own liquidity
 * arithmetic (`uniswapComposition`, `orcaLiquidityForMaxima`). Pure: no network, no wallet.
 */
import { describe, expect, it } from 'vitest';
import { ORCA_WHIRLPOOLS_MAINNET_LIQUIDITY as ORCA } from '@defi-workflow-engine/action-registry';
import { orcaLiquidityForMaxima, orcaPriceFromSqrtPrice, orcaSqrtPriceAtTick, sqrtRatioAtTick, uniswapComposition, uniswapPriceAtSqrt, uniswapPriceAtTick, uniswapUsableTicks } from '@defi-workflow-engine/reference-compiler';
import { depositOf, newRange, planRebalance, type RebalancePool, type TickRange } from './liquidity-rebalance';

function stream(seed: bigint) {
  let state = seed;
  const next = () => (state = (state * 6364136223846793005n + 1442695040888963407n) & ((1n << 64n) - 1n)) >> 11n;
  return { between: (low: number, high: number) => low + Number(next() % BigInt(high - low + 1)), big: (low: bigint, high: bigint) => low + next() % (high - low + 1n), pick: <T,>(list: readonly T[]) => list[Number(next() % BigInt(list.length))]! };
}
const WETH = { symbol: 'WETH', address: '0x4200000000000000000000000000000000000006', decimals: 18 }, USDC = { symbol: 'USDC', address: '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913', decimals: 6 };
const SPACING: Readonly<Record<number, number>> = { 100: 1, 500: 10, 3_000: 60, 10_000: 200 };
/** A pool a little above `tick`, inside it. */
const uniswap = (tick: number, feeTier = 500, part = 3n): RebalancePool => ({ protocol: 'UNISWAP_V3', tick, tickSpacing: SPACING[feeTier]!, feeTier, token0: WETH, token1: USDC, orientation: 'TOKEN1_PER_TOKEN0',
  sqrtPrice: sqrtRatioAtTick(tick) + (sqrtRatioAtTick(tick + 1) - sqrtRatioAtTick(tick)) / part });
const orca = (tick: number, part = 3n): RebalancePool => ({ protocol: 'ORCA', tick, tickSpacing: 64, feeTier: 400, token0: { symbol: 'SOL', address: ORCA.token0.mint, decimals: 9 }, token1: { symbol: 'USDC', address: ORCA.token1.mint, decimals: 6 },
  orientation: 'TOKEN1_PER_TOKEN0', sqrtPrice: orcaSqrtPriceAtTick(tick) + (orcaSqrtPriceAtTick(tick + 1) - orcaSqrtPriceAtTick(tick)) / part });
const KEEP = { kind: 'KEEP_WIDTH' } as const, rangeOf = (read: ReturnType<typeof newRange>): TickRange => { if (!read.ok) throw new Error(read.code); return read.range; };
const OPTIONS = { slippageBps: 100, feeBps: 0n } as const;

describe('the new range', () => {
  it('keeps the old width to the tick, on the grid, with the price inside and at most half a step from the middle', () => {
    const random = stream(3n);
    for (let round = 0; round < 600; round += 1) {
      const pool = random.pick([() => uniswap(random.between(-300_000, 300_000), random.pick([100, 500, 3_000, 10_000])), () => orca(random.between(-60_000, 60_000))])(), step = pool.tickSpacing;
      const width = random.between(1, 400) * step, lower = random.between(-300, 300) * step, read = newRange(pool, { tickLower: lower, tickUpper: lower + width }, KEEP);
      if (!read.ok) { expect(read.code).toBe('GUARDIAN_PREPARE_RANGE_UNCHANGED'); continue; }
      const { tickLower, tickUpper } = read.range;
      expect([tickUpper - tickLower, Math.abs(tickLower % step), Math.abs(tickUpper % step)], `${round}`).toEqual([width, 0, 0]);
      expect(tickLower <= pool.tick && pool.tick < tickUpper, `${round}`).toBe(true);
      expect(Math.abs(tickLower + tickUpper - 2 * pool.tick), `${round}`).toBeLessThanOrEqual(step);
    }
    // One step wide, at both edges of a step and below zero.
    for (const [tick, lower] of [[10, 10], [19, 10], [0, 0], [-1, -10], [-10, -10]] as const) expect(rangeOf(newRange(uniswap(tick), { tickLower: 5_000, tickUpper: 5_010 }, KEEP)), `${tick}`).toEqual({ tickLower: lower, tickUpper: lower + 10 });
  });
  it('opens a percentage of the price in the direction the pool is read, outward to the grid', () => {
    const pool = uniswap(-196_250), { tickLower, tickUpper } = rangeOf(newRange(pool, { tickLower: 0, tickUpper: 10 }, { kind: 'PERCENT', percent: '2.5' }));
    const price = (tick: number) => Number(uniswapPriceAtTick(tick, 18, 6, 'TOKEN1_PER_TOKEN0', 12)), now = Number(uniswapPriceAtSqrt(pool.sqrtPrice, 18, 6, 'TOKEN1_PER_TOKEN0', 12));
    expect([price(tickLower) <= now * 0.975, price(tickLower + 10) > now * 0.975, price(tickUpper) >= now * 1.025, price(tickUpper - 10) < now * 1.025]).toEqual([true, true, true, true]);
    const sol = orca(-26_500), band = rangeOf(newRange(sol, { tickLower: 0, tickUpper: 64 }, { kind: 'PERCENT', percent: '10' }));
    const at = (tick: number) => Number(orcaPriceFromSqrtPrice(orcaSqrtPriceAtTick(tick), 9, 6)), spot = Number(orcaPriceFromSqrtPrice(sol.sqrtPrice, 9, 6));
    expect([at(band.tickLower) <= spot * 0.9 + 1e-6, at(band.tickLower + 64) > spot * 0.9, at(band.tickUpper) >= spot * 1.1 - 1e-6, at(band.tickUpper - 64) < spot * 1.1]).toEqual([true, true, true, true]);
  });
  it('refuses a range that covers everything, one that would not move, and one past the end of the grid', () => {
    const { min, max } = uniswapUsableTicks(10), pool = uniswap(1_004);
    expect(newRange(pool, { tickLower: min, tickUpper: max }, KEEP)).toEqual({ ok: false, code: 'GUARDIAN_PREPARE_RANGE_FULL' });
    expect(newRange(orca(0), { tickLower: -443_584, tickUpper: 443_584 }, KEEP)).toEqual({ ok: false, code: 'GUARDIAN_PREPARE_RANGE_FULL' });
    expect(newRange(pool, { tickLower: 900, tickUpper: 1_100 }, KEEP)).toEqual({ ok: false, code: 'GUARDIAN_PREPARE_RANGE_UNCHANGED' });
    expect(newRange(uniswap(887_000), { tickLower: 0, tickUpper: 2_000 }, KEEP)).toEqual({ ok: false, code: 'GUARDIAN_PREPARE_RANGE_OUT_OF_BOUNDS' });
    for (const percent of ['0', '0.001', '90.01', '100', '-1', '5e0', '']) expect(newRange(pool, { tickLower: 0, tickUpper: 10 }, { kind: 'PERCENT', percent }), percent).toEqual({ ok: false, code: 'GUARDIAN_PREPARE_RANGE_OUT_OF_BOUNDS' });
  });
});

describe('the split', () => {
  /** What the chosen maxima are worth to the pool: the protocols' own liquidity. */
  const liquidityOf = (pool: RebalancePool, range: TickRange, x: bigint, y: bigint): bigint => {
    try { return pool.protocol === 'UNISWAP_V3' ? uniswapComposition(pool.sqrtPrice, pool.tick, range.tickLower, range.tickUpper, x, y).liquidity
      : orcaLiquidityForMaxima({ tickCurrentIndex: pool.tick, sqrtPrice: pool.sqrtPrice }, range.tickLower, range.tickUpper, x, y).liquidity; } catch { return 0n; }
  };
  /** The swap a pool gives at its price: token1 per token0 is the square of the root. */
  const bought = (pool: RebalancePool, sells: 0 | 1, amount: bigint, feeBps = 0n): bigint => {
    const q = pool.protocol === 'UNISWAP_V3' ? 1n << 96n : 1n << 64n, net = (amount - (amount * feeBps + 9_999n) / 10_000n) * (1_000_000n - BigInt(pool.feeTier)) / 1_000_000n;
    return sells === 0 ? net * pool.sqrtPrice * pool.sqrtPrice / (q * q) : net * q * q / (pool.sqrtPrice * pool.sqrtPrice);
  };
  it('finds the best split there is: every other one gives the position no more', () => {
    const random = stream(7n);
    let swapped = 0;
    for (let round = 0; round < 60; round += 1) {
      const pool = random.pick([() => uniswap(random.between(-20_000, 20_000), random.pick([500, 3_000])), () => orca(random.between(-20_000, 20_000))])(), step = pool.tickSpacing;
      const width = random.between(2, 60) * step;
      const range = rangeOf(newRange(pool, { tickLower: 400_000 - 400_000 % step, tickUpper: 400_000 - 400_000 % step + width }, KEEP));
      const amounts = [random.big(0n, 700n) * BigInt(random.between(0, 1)), random.big(0n, 700n)] as const, plan = planRebalance(pool, range, amounts, OPTIONS);
      const tried = [0, 1].flatMap(sells => Array.from({ length: Math.max(Number(amounts[sells]!) - 1, 0) }, (_, i) => { const x = BigInt(i + 1), out = bought(pool, sells as 0 | 1, x), kept = amounts[sells]! - x; return liquidityOf(pool, range, ...(sells === 0 ? [kept, out] : [out, kept]) as [bigint, bigint]); }));
      const most = tried.reduce((one, other) => other > one ? other : one, 0n), plain = liquidityOf(pool, range, ...amounts);
      if (!plan) { expect([most, plain].every(value => value === 0n) || most * 100n <= plain * 105n && plain === 0n, `${round}`).toBe(true); continue; }
      if (!plan.swap) { expect(most * 100n, `${round}`).toBeLessThanOrEqual(plain * 105n); expect(plan.maxima).toEqual(amounts); continue; }
      swapped += 1;
      const { sells, amountIn, out } = plan.swap, kept = amounts[sells] - amountIn;
      expect(out).toBe(bought(pool, sells, amountIn));
      expect(liquidityOf(pool, range, ...(sells === 0 ? [kept, out] : [out, kept]) as [bigint, bigint]), `${round}`).toBe(most);
    }
    expect(swapped).toBeGreaterThan(25);
  });
  it('spends exactly what came in, never more than each maximum, and says all that is left, over many real amounts', () => {
    const random = stream(19n);
    for (let round = 0; round < 400; round += 1) {
      const solana = round % 3 === 0, pool = solana ? orca(random.between(-32_000, -20_000)) : uniswap(random.between(-202_000, -190_000), random.pick([500, 3_000, 10_000]));
      const step = pool.tickSpacing, feeBps = round % 2 ? 80n : 0n;
      const range = rangeOf(newRange(pool, { tickLower: 0, tickUpper: random.between(2, 90) * step }, KEEP)), one = random.big(10n ** 7n, solana ? 10n ** 12n : 10n ** 21n);
      const two = random.big(10n ** 4n, 10n ** 12n);
      const amounts = random.pick([[one, 0n], [0n, two], [one, two]] as const), plan = planRebalance(pool, range, amounts, { slippageBps: 50, feeBps });
      if (!plan) continue;
      const sold = (coin: 0 | 1) => plan.swap?.sells === coin ? plan.swap.amountIn : 0n, got = (coin: 0 | 1) => plan.swap && plan.swap.sells !== coin ? plan.swap.out : 0n;
      for (const coin of [0, 1] as const) {
        expect(plan.left[coin], `${round}`).toBeGreaterThanOrEqual(0n);
        expect(plan.deposit[coin] + plan.left[coin] + sold(coin), `${round}`).toBe(amounts[coin] + got(coin));
        expect(plan.deposit[coin], `${round}`).toBeLessThanOrEqual(plan.maxima[coin]);
      }
      if (plan.swap) {
        const { sells, amountIn, out } = plan.swap, buys = sells === 0 ? 1 : 0;
        // Of the sold coin, exactly what is not sold. Of the bought one, the swap's own delivery with the owner's slippage on top, and what the exit paid in it stays in the wallet.
        expect([plan.maxima[sells], plan.maxima[buys]], `${round}`).toEqual([amounts[sells] - amountIn, (out * 10_050n + 9_999n) / 10_000n]);
        expect(plan.left[buys], `${round}`).toBeGreaterThanOrEqual(amounts[buys]);
        expect(depositOf(pool, range, sells === 0 ? [amounts[0] - amountIn, out] : [out, amounts[1] - amountIn])).toEqual(plan.deposit);
      }
    }
  });
  it('sells about half of a position that left its range, and almost nothing is left of either coin', () => {
    const pool = uniswap(-196_250), range = rangeOf(newRange(pool, { tickLower: -199_000, tickUpper: -197_000 }, KEEP)), plan = planRebalance(pool, range, [0n, 10_000_000_000n], OPTIONS)!;
    expect(plan.swap!.sells).toBe(1);
    expect([plan.swap!.amountIn > 4_900_000_000n, plan.swap!.amountIn < 5_100_000_000n]).toEqual([true, true]);
    expect([plan.left[1] < 10_000_000_000n / 10_000n, plan.left[0] < plan.swap!.out / 10_000n]).toEqual([true, true]);
  });
  it('leaves two balanced coins as they are: a swap has to earn its cost', () => {
    const pool = uniswap(-196_250), range: TickRange = { tickLower: -197_250, tickUpper: -195_250 }, whole = depositOf(pool, range, [10n ** 18n, 10n ** 12n])!;
    expect(planRebalance(pool, range, whole, OPTIONS)).toMatchObject({ swap: null, maxima: whole });
    // One coin a tenth larger is still not worth a swap: what does not fit is left and said.
    const plan = planRebalance(pool, range, [whole[0], whole[1] * 11n / 10n], OPTIONS)!;
    expect(plan.swap).toBeNull();
    expect(plan.left[1]).toBeGreaterThan(whole[1] / 11n);
  });
  it('has nothing to open with amounts of a unit or of none', () => {
    const pool = uniswap(0, 3_000), range: TickRange = { tickLower: -600, tickUpper: 600 };
    expect([planRebalance(pool, range, [0n, 0n], OPTIONS), planRebalance(pool, range, [1n, 0n], OPTIONS), planRebalance(orca(0), { tickLower: -640, tickUpper: 640 }, [0n, 1n], OPTIONS)]).toEqual([null, null, null]);
  });
});
