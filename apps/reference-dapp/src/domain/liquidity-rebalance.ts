// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-POSITION-GUARDIAN-001 (P03): where a position goes when it is opened again around the pool's price, and what of it can go there. Integer arithmetic on the pool's
 * own square-root price, with the protocols' own formulas: no float, and no price from anywhere else.
 *
 * The new range is the owner's choice: the same width as the old one, moved so the price is in the middle, or a percentage on each side. FloFi never says one is better.
 *
 * A position in range needs both coins, and a position that left its range holds one. So part of it is swapped, and how much is searched to the unit: the split that puts the
 * most liquidity into the new range at the pool's price, after the pool's fee and FloFi's own. Two things follow from how FloFi's steps are bound to each other, and are kept
 * here rather than hidden:
 *   the step that opens the position takes of the bought coin what the swap itself delivers, never the wallet's balance. What the exit had already paid in it stays in the wallet
 *   a swap costs a fee and gas, so it is only used when it puts clearly more into the position than the two coins as they are
 *
 * The price moves before the owner signs, so every amount of the second workflow but the ones the exit delivered is an estimate; Simulate computes the ones that are signed. Pure.
 */
import { orcaAlignPriceRange, orcaLiquidityForMaxima, orcaPriceBandAround, orcaSqrtPriceAtTick, sqrtRatioAtTick, UNISWAP_Q96, uniswapBandAroundSqrtPriceIn, uniswapComposition,
  uniswapUsableTicks, type UniswapPriceOrientation } from '@defi-workflow-engine/reference-compiler';
import { ORCA_WHIRLPOOLS_MAINNET_LIQUIDITY as ORCA } from '@defi-workflow-engine/action-registry';
import type { GuardianRecipe } from '../automations/guardian.ts';
import type { LiquidityPositionProtocol, LiquidityPositionToken } from './liquidity-positions.ts';

/** A pool as it is now. */
export type RebalancePool = { readonly protocol: LiquidityPositionProtocol; readonly tick: number; readonly tickSpacing: number;
  readonly token0: LiquidityPositionToken; readonly token1: LiquidityPositionToken;
  /** token1 per token0 in base units: Q64.96 on Uniswap, Q64.64 on Orca. */ readonly sqrtPrice: bigint; /** Hundredths of a basis point. */ readonly feeTier: number;
  /** The direction its price is read in, which a percentage is about. */ readonly orientation: UniswapPriceOrientation };
export type TickRange = { readonly tickLower: number; readonly tickUpper: number };
export type RangeChoice = Extract<GuardianRecipe, { readonly kind: 'REBALANCE' }>['range'];
export type RangeRead = { readonly ok: true; readonly range: TickRange }
  | { readonly ok: false; readonly code: 'GUARDIAN_PREPARE_RANGE_FULL' | 'GUARDIAN_PREPARE_RANGE_UNCHANGED' | 'GUARDIAN_PREPARE_RANGE_OUT_OF_BOUNDS' };

/** Ticks are whole numbers, and so is every step here: the quotient rounded down, also below zero. */
const floorDiv = (a: number, b: number): number => (a - ((a % b) + b) % b) / b;
function usable(pool: RebalancePool): { readonly min: number; readonly max: number } {
  if (pool.protocol === 'UNISWAP_V3') return uniswapUsableTicks(pool.tickSpacing);
  return { min: -floorDiv(-ORCA.minTick, pool.tickSpacing) * pool.tickSpacing, max: floorDiv(ORCA.maxTick, pool.tickSpacing) * pool.tickSpacing };
}
/** A percentage of at most two decimals as basis points, or null. */
function basisPoints(percent: string): number | null {
  const match = /^(0|[1-9][0-9]?)(?:\.([0-9]{1,2}))?$/.exec(percent), bps = match ? Number.parseInt(match[1]! + (match[2] ?? '').padEnd(2, '0'), 10) : 0;
  return bps >= 1 && bps <= 9_000 ? bps : null;
}
/**
 * Around the price: the old width, to the tick, or the percentage. The price is always inside, because a range is only moved or opened outward to the pool's own grid. `closed`: the old
 * position is gone already, so opening the same range again is a position and not a waste.
 */
export function newRange(pool: RebalancePool, old: TickRange, choice: RangeChoice, closed = false): RangeRead {
  const { min, max } = usable(pool), refused = (code: Extract<RangeRead, { ok: false }>['code']): RangeRead => ({ ok: false, code });
  if (old.tickLower <= min && old.tickUpper >= max) return refused('GUARDIAN_PREPARE_RANGE_FULL');
  let range: TickRange;
  if (choice.kind === 'KEEP_WIDTH') {
    const width = old.tickUpper - old.tickLower, tickLower = floorDiv(2 * pool.tick - width + pool.tickSpacing, 2 * pool.tickSpacing) * pool.tickSpacing;
    range = { tickLower, tickUpper: tickLower + width };
  } else {
    const bps = basisPoints(choice.percent);
    if (bps === null) return refused('GUARDIAN_PREPARE_RANGE_OUT_OF_BOUNDS');
    try {
      const { sqrtPrice, tickSpacing, token0, token1 } = pool, band = pool.protocol === 'ORCA' ? orcaPriceBandAround(sqrtPrice, bps, token0.decimals, token1.decimals) : null;
      range = band ? orcaAlignPriceRange(band.lowerPrice, band.upperPrice, tickSpacing, token0.decimals, token1.decimals)
        : uniswapBandAroundSqrtPriceIn(sqrtPrice, bps, tickSpacing, pool.orientation);
    } catch { return refused('GUARDIAN_PREPARE_RANGE_OUT_OF_BOUNDS'); }
  }
  const { tickLower, tickUpper } = range, holdsPrice = tickLower <= pool.tick && pool.tick < tickUpper;
  if (tickLower < min || tickUpper > max || !holdsPrice) return refused('GUARDIAN_PREPARE_RANGE_OUT_OF_BOUNDS');
  return !closed && tickLower === old.tickLower && tickUpper === old.tickUpper ? refused('GUARDIAN_PREPARE_RANGE_UNCHANGED') : { ok: true, range };
}

type Pair = readonly [bigint, bigint];
export type RebalancePlan = {
  /** `sells`: the index of the coin that is sold. `out`: what it buys at the pool's price, after both fees. */
  readonly swap: { readonly sells: 0 | 1; readonly amountIn: bigint; readonly out: bigint } | null;
  /** The most of each coin the new position may take. Of the bought one, a little more than expected: the step still takes no more than the swap delivers. */ readonly maxima: Pair;
  /** What it takes at the pool's price now, and what is left over of what was put in. */ readonly deposit: Pair; readonly left: Pair;
};
const MILLION = 1_000_000n, BPS = 10_000n;
/** A swap has to put at least a twentieth more into the position than leaving the coins as they are. */
const WORTH = { n: 105n, d: 100n };
/**
 * The split of `amounts` that puts the most liquidity into the range. `slippageBps` is the owner's, and only widens the cap of the bought coin; `feeBps` is FloFi's own fee on a
 * swap. Null: the amounts are too small for any liquidity.
 */
export function planRebalance(pool: RebalancePool, range: TickRange, amounts: Pair, options: { readonly slippageBps: number; readonly feeBps: bigint }): RebalancePlan | null {
  const uniswap = pool.protocol === 'UNISWAP_V3', q = uniswap ? UNISWAP_Q96 : 1n << 64n, at = uniswap ? sqrtRatioAtTick : orcaSqrtPriceAtTick;
  const s = pool.sqrtPrice, a = at(range.tickLower), b = at(range.tickUpper);
  // The protocols' own liquidity of one coin alone; null when this range needs none of it at this price.
  const liquidity = (coin: 0 | 1, amount: bigint): bigint | null => coin === 0 ? s >= b ? null : amount * s * b / ((b - s) * q) : s <= a ? null : amount * q / (s - a);
  const both = ([x, y]: Pair): bigint => { const l0 = liquidity(0, x), l1 = liquidity(1, y); return l0 === null ? l1 ?? 0n : l1 === null || l0 < l1 ? l0 : l1; };
  const bought = (sells: 0 | 1, amount: bigint): bigint => {
    const net = (amount - (amount * options.feeBps + BPS - 1n) / BPS) * (MILLION - BigInt(pool.feeTier)) / MILLION;
    return net <= 0n ? 0n : sells === 0 ? net * s * s / (q * q) : net * q * q / (s * s);
  };
  const split = (sells: 0 | 1, amountIn: bigint): Pair => { const kept = amounts[sells] - amountIn, out = bought(sells, amountIn); return sells === 0 ? [kept, out] : [out, kept]; };
  /** More sold is more of the coin that is bought and less of the one that is kept: the best split is where the two meet, or the unit before it. */
  const best = (sells: 0 | 1): { readonly sells: 0 | 1; readonly amountIn: bigint; readonly liquidity: bigint } | null => {
    if (amounts[sells] < 2n || liquidity(sells === 0 ? 1 : 0, 1n) === null) return null;
    let low = 1n, high = amounts[sells] - 1n;
    while (low < high) {
      const middle = (low + high) / 2n, pair = split(sells, middle), gained = liquidity(sells === 0 ? 1 : 0, pair[sells === 0 ? 1 : 0])!, kept = liquidity(sells, pair[sells]);
      if (kept === null || gained >= kept) high = middle; else low = middle + 1n;
    }
    const candidates = [low, low - 1n].filter(amount => amount >= 1n).map(amountIn => ({ sells, amountIn, liquidity: both(split(sells, amountIn)) }));
    return candidates.reduce((one, other) => other.liquidity > one.liquidity ? other : one);
  };
  const plain = both(amounts), swaps = [best(0), best(1)].filter(item => item !== null).sort((one, other) => one.liquidity > other.liquidity ? -1 : 1);
  const chosen = swaps[0] && swaps[0].liquidity * WORTH.d > plain * WORTH.n ? swaps[0] : null, out = chosen ? bought(chosen.sells, chosen.amountIn) : 0n;
  const put = chosen ? split(chosen.sells, chosen.amountIn) : amounts, deposit = depositOf(pool, range, put);
  if (!deposit) return null;
  if (!chosen) return { swap: null, maxima: amounts, deposit, left: [amounts[0] - deposit[0], amounts[1] - deposit[1]] };
  const { sells, amountIn } = chosen, roof = (out * (BPS + BigInt(options.slippageBps)) + BPS - 1n) / BPS, moved = (coin: 0 | 1) => coin === sells ? -amountIn : out;
  return { swap: { sells, amountIn, out }, maxima: sells === 0 ? [put[0], roof] : [roof, put[1]], deposit,
    left: [amounts[0] + moved(0) - deposit[0], amounts[1] + moved(1) - deposit[1]] };
}
/** What a position over the range takes of these maxima, by the protocol's own arithmetic; null when they are too small for one. */
export function depositOf(pool: RebalancePool, range: TickRange, maxima: Pair): Pair | null {
  try {
    const made = pool.protocol === 'UNISWAP_V3' ? uniswapComposition(pool.sqrtPrice, pool.tick, range.tickLower, range.tickUpper, maxima[0], maxima[1])
      : orcaLiquidityForMaxima({ tickCurrentIndex: pool.tick, sqrtPrice: pool.sqrtPrice }, range.tickLower, range.tickUpper, maxima[0], maxima[1]);
    return made.liquidity > 0n ? [made.amount0, made.amount1] : null;
  } catch { return null; }
}
