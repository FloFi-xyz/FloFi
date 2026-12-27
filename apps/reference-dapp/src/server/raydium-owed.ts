// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-AUTOMATION-SOLANA-DEFI-002 (P02): what a Raydium position is owed now, by the program's own arithmetic (github.com/raydium-io/raydium-clmm: `get_fee_growth_inside`,
 * `get_reward_growths_inside`, `update_reward_infos`, `calculate_latest_token_fees`, `PersonalPositionState::update_rewards`), with its rounding and its wrap-around. Pure: the pool, the position,
 * its two ticks and the clock are read together by `raydium-positions.ts`, at one slot. A growth of one moment beside a tick of another is no figure at all.
 */
const WRAP = 1n << 128n, U64_MAX = (1n << 64n) - 1n;
const minus = (a: bigint, b: bigint) => ((a - b) % WRAP + WRAP) % WRAP;

export const RAYDIUM_TICKS_PER_ARRAY = 60;
/** First tick of the array that holds `tick` (`get_array_start_index`). */
export const raydiumArrayStart = (tick: number, spacing: number): number => { const span = RAYDIUM_TICKS_PER_ARRAY * spacing; return Math.floor(tick / span) * span; };

export type RaydiumPoolReward = { readonly mint: string; readonly vault: string; readonly open: bigint; readonly end: bigint; readonly updated: bigint; readonly perSecond: bigint;
  readonly emitted: bigint; readonly growth: bigint };
/** Growth per unit of liquidity on the other side of a tick: of each token's fees, and of each reward. */
export type RaydiumTick = { readonly tick: number; readonly fees: readonly [bigint, bigint]; readonly rewards: readonly bigint[] };
export type RaydiumGrowthPool = { readonly tick: number; readonly liquidity: bigint; readonly feeGrowth: readonly [bigint, bigint]; readonly rewards: readonly (RaydiumPoolReward | null)[] };
export type RaydiumOwedPosition = { readonly liquidity: bigint; readonly feeGrowthLast: readonly [bigint, bigint]; readonly owed: readonly [bigint, bigint];
  readonly rewards: readonly { readonly last: bigint; readonly owed: bigint }[] };

/** What the program would find had it been called at `now`: a reward grows with time, a fee only with swaps. */
function rewardGrowth({ liquidity }: RaydiumGrowthPool, reward: RaydiumPoolReward, now: bigint): bigint {
  if (reward.emitted === U64_MAX || now <= reward.open || liquidity === 0n) return reward.growth;
  const until = now < reward.end ? now : reward.end, seconds = until > reward.updated ? until - reward.updated : 0n;
  if (seconds === 0n) return reward.growth;
  const spent = (seconds * reward.perSecond + (1n << 64n) - 1n) >> 64n, remains = U64_MAX - reward.emitted, delta = (spent <= remains ? seconds * reward.perSecond : remains << 64n) / liquidity;
  return delta >= WRAP ? reward.growth : (reward.growth + delta) % WRAP;
}
const inside = (current: number, global: bigint, lower: readonly [number, bigint], upper: readonly [number, bigint]): bigint =>
  minus(minus(global, current >= lower[0] ? lower[1] : minus(global, lower[1])), current < upper[0] ? upper[1] : minus(global, upper[1]));
/** What a growth earned the position since it was last touched. The program drops an amount that no longer fits its counter, and so does this. */
const earned = (now: bigint, last: bigint, liquidity: bigint): bigint => { const units = minus(now, last) * liquidity >> 64n; return units > U64_MAX ? 0n : units; };
/** Fees and rewards owed, in base units. `lower` and `upper`: the position's own two ticks. */
export function raydiumOwed(pool: RaydiumGrowthPool, position: RaydiumOwedPosition, lower: RaydiumTick, upper: RaydiumTick, now: bigint): { readonly fees: readonly [bigint, bigint]; readonly rewards: readonly bigint[] } {
  const fee = (side: 0 | 1) => position.owed[side] + earned(inside(pool.tick, pool.feeGrowth[side], [lower.tick, lower.fees[side]], [upper.tick, upper.fees[side]]), position.feeGrowthLast[side], position.liquidity);
  const rewards = pool.rewards.map((reward, i) => !reward ? 0n
    : position.rewards[i]!.owed + earned(inside(pool.tick, rewardGrowth(pool, reward, now), [lower.tick, lower.rewards[i]!], [upper.tick, upper.rewards[i]!]), position.rewards[i]!.last, position.liquidity));
  const fees = [fee(0), fee(1)] as const;
  if ([...fees, ...rewards].some(units => units > U64_MAX)) throw new Error('RAYDIUM_OWED_INVALID');
  return { fees, rewards };
}
