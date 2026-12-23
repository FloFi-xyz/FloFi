// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-AUTOMATION-001: deterministic price conditions and their edge semantics — pure. A price observation feeds a comparison and
 * nothing else; it never becomes authority.
 *
 *   PRICE_BELOW    price <  threshold
 *   PRICE_ABOVE    price >  threshold
 *   PERCENT_DROP   price <= reference × (1 − percent/100)   (threshold rounded down: at least the full drop)
 *   PERCENT_RISE   price >= reference × (1 + percent/100)   (threshold rounded up: at least the full rise)
 *
 * Edge semantics (`trigger_state`): a condition fires on the transition from "not met" to "met", once.
 *
 *   first observation     arms the rule when the condition is NOT met; when it is already met, the rule waits (CONDITION_ALREADY_MET):
 *                         creating "below $3,000" while the price is $2,900 does not fire until the price crosses back and down again
 *   armed + met           TRIGGERED with key `price:<epoch>`; disarmed; the cooldown starts
 *   disarmed + not met    REARMED: the epoch advances, so the next crossing has a new identity
 *   disarmed + met        CONDITION_STILL_MET (ten checks below the threshold are not ten proposals)
 *   armed + met, cooling  COOLDOWN: the crossing is consumed (disarmed) without a proposal — no burst when the cooldown ends
 *   stale / failed read   OBSERVATION_STALE: no state change at all
 *
 * The caller may also consume a crossing without a proposal for its own reasons (a limit), exactly like COOLDOWN.
 */
import { divCeil, divFloor, parseScaled, PERCENT_SCALE, PRICE_SCALE, TOKEN_PRICE_SCALE } from './decimal.ts';
import type { SustainState } from './expression.ts';
import type { StoredGuard } from './guardian-evaluator.ts';

export const OBSERVED_ASSETS = ['ETH', 'BTC', 'SOL'] as const;
export type ObservedAsset = (typeof OBSERVED_ASSETS)[number];
export const isObservedAsset = (value: unknown): value is ObservedAsset => (OBSERVED_ASSETS as readonly unknown[]).includes(value);
export type ConditionType = 'PRICE_BELOW' | 'PRICE_ABOVE' | 'PERCENT_DROP' | 'PERCENT_RISE';
/**
 * CG-008: a token named by its exact network and address (Market Intelligence: discovery, research, a portfolio holding), observed through CoinGecko's
 * onchain reference price. `symbol` is display only (CoinGecko's or the token list's); identity is the network and the mint, and `decimals` the
 * mint's own (verified on chain at Simulate when a swap of it is prepared).
 */
export const MARKET_NETWORKS = ['solana', 'base', 'ethereum', 'arbitrum-one', 'robinhood'] as const;
/** The v1 JSON field mint holds a Solana mint or a normalized ERC-20 contract on the named network. */
export type MarketToken = { readonly network: (typeof MARKET_NETWORKS)[number]; readonly mint: string; readonly decimals: number; readonly symbol: string | null };
/** Preserve the original watch history keys for Solana. EVM addresses are only unique within one network. */
export const marketTokenKey = (token: MarketToken) => token.network === 'solana' ? token.mint : `${token.network}:${token.mint.toLowerCase()}`;
/** CG-008: a token by exact network and address, as a person reads it: its display symbol and its address, shortened (the full one is in the rule). */
export const tokenLabel = (token: { readonly network?: string; readonly mint: string; readonly symbol: string | null }) => `${token.symbol ?? 'Token'} (${token.mint.slice(0, 4)}…${token.mint.slice(-4)})${token.network && token.network !== 'solana' ? ' · ' + token.network : ''}`;
/** What a condition observes: an asset of the deployment's price source, or an exact token (`asset` 'TOKEN'). */
export type ConditionSubject = { readonly asset: ObservedAsset; readonly token?: never } | { readonly asset: 'TOKEN'; readonly token: MarketToken };
export type AbsoluteCondition = ConditionSubject & { readonly type: 'PRICE_BELOW' | 'PRICE_ABOVE'; readonly threshold: string };
export type PercentCondition = ConditionSubject & { readonly type: 'PERCENT_DROP' | 'PERCENT_RISE'; readonly reference: string; readonly percent: string };
/** The scale a condition's prices are compared at: 18 decimals for a token by mint, PRICE_SCALE (8) for ETH, BTC and SOL, as before. */
export const conditionScale = (condition: ConditionSubject): number => condition.asset === 'TOKEN' ? TOKEN_PRICE_SCALE : PRICE_SCALE;
export type PriceCondition = AbsoluteCondition | PercentCondition;
export const isPercentCondition = (c: PriceCondition): c is PercentCondition => c.type === 'PERCENT_DROP' || c.type === 'PERCENT_RISE';
export type TriggerState = { readonly armed: boolean | null; readonly epoch: number; readonly cooldownUntil: string | null; readonly lastTriggeredAt: string | null;
  /** The sustained clocks of an expression rule (`expression.ts`), stamped with the rule version they were counted under. Absent for every other rule. */
  readonly clocks?: SustainState;
  /** What a Guardian remembers of each of its targets (`guardian-evaluator.ts`); its `epoch` counts alerts. Absent for every other rule. An edit of the rule removes it, a pause does not. */
  readonly guard?: StoredGuard };
export const INITIAL_TRIGGER_STATE: TriggerState = Object.freeze({ armed: null, epoch: 0, cooldownUntil: null, lastTriggeredAt: null });

/** A price observation as the comparison needs it: the price at PRICE_SCALE and when the source says it was true. */
export type PricePoint = { readonly priceUsd: string; readonly observedAt: string };
export type TriggerOutcome = 'ARMED' | 'CONDITION_ALREADY_MET' | 'TRIGGERED' | 'CONDITION_NOT_MET' | 'REARMED' | 'CONDITION_STILL_MET' | 'COOLDOWN' | 'OBSERVATION_STALE';
export type TriggerStep = { readonly outcome: TriggerOutcome; readonly state: TriggerState; readonly triggerKey: string | null; readonly met: boolean | null };

/** The effective threshold at the condition's scale (`conditionScale`), or `AUTOMATION_CONDITION_INVALID`. */
export function conditionThreshold(condition: PriceCondition): bigint {
  const scale = conditionScale(condition);
  if (!isPercentCondition(condition)) {
    const threshold = parseScaled(condition.threshold, scale);
    if (threshold === null || threshold <= 0n) throw new Error('AUTOMATION_CONDITION_INVALID');
    return threshold;
  }
  const reference = parseScaled(condition.reference, scale), percent = parseScaled(condition.percent, PERCENT_SCALE);
  if (reference === null || reference <= 0n || percent === null || percent <= 0n) throw new Error('AUTOMATION_CONDITION_INVALID');
  // 100 % = 10_000 at PERCENT_SCALE. A drop must leave a positive threshold; a rise is bounded at +1000 %.
  if (condition.type === 'PERCENT_DROP') {
    if (percent >= 10_000n) throw new Error('AUTOMATION_CONDITION_INVALID');
    const threshold = divFloor(reference * (10_000n - percent), 10_000n);
    // CG-008: a token drop whose threshold rounds to zero at its scale would never be met: refused, never silently changed (ETH, BTC and SOL
    // conditions keep their existing behaviour).
    if (threshold <= 0n && condition.asset === 'TOKEN') throw new Error('AUTOMATION_CONDITION_INVALID');
    return threshold;
  }
  if (percent > 100_000n) throw new Error('AUTOMATION_CONDITION_INVALID');
  return divCeil(reference * (10_000n + percent), 10_000n);
}
/** Whether the condition holds for `price` (at the condition's scale, `conditionScale`). */
export function conditionMet(condition: PriceCondition, price: bigint): boolean {
  const threshold = conditionThreshold(condition);
  switch (condition.type) {
    case 'PRICE_BELOW': return price < threshold;
    case 'PRICE_ABOVE': return price > threshold;
    case 'PERCENT_DROP': return price <= threshold;
    case 'PERCENT_RISE': return price >= threshold;
  }
}

/**
 * One evaluation of a rule whose condition currently reads `met`: the edge semantics above, whatever the condition is (a price, or an expression of
 * `expression.ts`). `met` null is an unknown condition: nothing changes, so it can neither fire, rearm nor use up a crossing. `cooldownMs` starts at
 * each trigger.
 */
export function stepMet(met: boolean | null, state: TriggerState, now: number, cooldownMs: number): TriggerStep {
  if (met === null) return { outcome: 'OBSERVATION_STALE', state, triggerKey: null, met: null };
  if (state.armed === null) return { outcome: met ? 'CONDITION_ALREADY_MET' : 'ARMED', met, triggerKey: null,
    state: { ...state, armed: !met, epoch: met ? state.epoch : state.epoch + 1 } };
  if (state.armed && met) {
    if (state.cooldownUntil !== null && now < Date.parse(state.cooldownUntil)) return { outcome: 'COOLDOWN', met, triggerKey: null, state: { ...state, armed: false } };
    return { outcome: 'TRIGGERED', met, triggerKey: `price:${state.epoch}`, state: { ...state, armed: false, lastTriggeredAt: new Date(now).toISOString(),
      cooldownUntil: cooldownMs > 0 ? new Date(now + cooldownMs).toISOString() : null } };
  }
  if (state.armed) return { outcome: 'CONDITION_NOT_MET', met, triggerKey: null, state };
  if (!met) return { outcome: 'REARMED', met, triggerKey: null, state: { ...state, armed: true, epoch: state.epoch + 1 } };
  return { outcome: 'CONDITION_STILL_MET', met, triggerKey: null, state };
}
/** One evaluation of a price rule. `fresh` is false for an observation older than the source's maximum age (or absent): nothing changes. */
export function stepTrigger(condition: PriceCondition, state: TriggerState, point: PricePoint | null, fresh: boolean, now: number, cooldownMs: number): TriggerStep {
  const price = point ? parseScaled(point.priceUsd, conditionScale(condition)) : null;
  return stepMet(!point || !fresh || price === null || price <= 0n ? null : conditionMet(condition, price), state, now, cooldownMs);
}
/** A crossing consumed without a proposal (a limit refused it): disarmed like a trigger, no cooldown, no occurrence. */
export const consumeCrossing = (state: TriggerState): TriggerState => ({ ...state, armed: false });

export function validTriggerState(value: unknown): value is TriggerState {
  const s = value as Partial<TriggerState> | null;
  return !!s && typeof s === 'object' && (s.armed === null || typeof s.armed === 'boolean') && Number.isSafeInteger(s.epoch) && s.epoch! >= 0
    && (s.cooldownUntil === null || (typeof s.cooldownUntil === 'string' && !Number.isNaN(Date.parse(s.cooldownUntil))))
    && (s.lastTriggeredAt === null || (typeof s.lastTriggeredAt === 'string' && !Number.isNaN(Date.parse(s.lastTriggeredAt))));
}
