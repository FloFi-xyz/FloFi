// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-PRODUCT-RELIABILITY-REVENUE-001 (WS-REVENUE): the canonical FloFi platform fee.
 *
 * One fee per successfully completed workflow execution: 80 basis points (0.80%) of the execution's feeable principal, the capital the
 * owner independently introduced into the workflow. Integer arithmetic only (native units of each asset, floor division, so the fee is
 * never rounded up). Gas, provider and protocol fees are never part of the basis; neither is collateral, a position's value or a borrowed
 * amount. Every surface and the ledger read this module; nothing else carries a rate.
 *
 * This module defines what is owed. Whether it is collected is a separate, fail-closed activation decision (`activation.ts`).
 */
import type { StrategyAction } from '../engine/strategy-spec';

/** 80 basis points = 0.80%. */
export const PLATFORM_FEE_BPS = 80;
export const PLATFORM_FEE_DENOMINATOR = 10_000n;
/**
 * The identity of the fee policy an execution was authorized under. Any change to the rate, the basis, the applicability table or how the fee
 * is collected below is a new identity, and an execution authorized under another identity must be reviewed again (`policyChanged`).
 *
 * v3 (BUILD-FLOFI-INTEGRATED-FEE-UX-POLISH-001): the same 80 bps of the same principal, now collected INSIDE the execution the owner signs
 * (`PLATFORM_FEE_TREATMENT`): an operation with a gross spending budget (swap, bridge, supply) receives the budget minus the fee; an exact-value
 * operation (transfer, Batch Payment) keeps every recipient's exact amount and the fee is added on top. v2 charged the fee after completion, on
 * top of every operation; it never collected anything (collection was never activated) and stays a recognised historical identity.
 */
export const PLATFORM_FEE_POLICY_ID = 'flofi-platform-fee/v3-80bps-integrated';
/** Earlier identities, still valid on their own historical records (never applied to a new execution). */
export const PLATFORM_FEE_HISTORICAL_POLICY_IDS: readonly string[] = Object.freeze(['flofi-platform-fee/v2-80bps']);
/**
 * The first instant this policy applies to (an execution created earlier was reviewed under an earlier one). Accounting never starts before it
 * (`activation.ts`), so an execution is only ever accounted under the policy in force when it was created. A new policy changes the id AND this
 * instant together; executions created before the new instant are then never accounted under the new policy (F15).
 */
export const PLATFORM_FEE_POLICY_EFFECTIVE_FROM = new Date('2026-11-30T00:00:00.000Z');
/** The rate as the product shows it: "0.80%" (English) / "0,80%" (Portuguese). */
export const PLATFORM_FEE_PERCENT_LABEL = '0.80%';
export const PLATFORM_FEE_PERCENT_LABEL_PT = '0,80%';

/** floor(principal × 80 / 10 000), in the principal's native units. */
export function platformFeeAmount(principal: string | bigint): bigint {
  const n = typeof principal === 'bigint' ? principal : /^(0|[1-9][0-9]{0,77})$/.test(principal) ? BigInt(principal) : -1n;
  if (n < 0n) throw new Error('PLATFORM_FEE_PRINCIPAL_INVALID');
  return (n * BigInt(PLATFORM_FEE_BPS)) / PLATFORM_FEE_DENOMINATOR;
}

/**
 * How each action's wallet input counts towards the principal.
 *   FEEABLE         the owner's own capital enters the workflow (swap, bridge, supply, a transfer or a Batch Payment leg)
 *   NOT_APPLICABLE  no approved accounting policy yet: repay (debt service), borrow and withdraw (no wallet input; their output is
 *                   capital the workflow did not receive from the owner's wallet), liquidity management and the Base Sepolia
 *                   lending composition. Never charged; their outputs still cover later steps, so nothing downstream is charged twice.
 * Stock-token swaps are NOT_APPLICABLE as well (classified per asset in `principal.ts`).
 */
export const ACTION_FEE_POLICY: Readonly<Record<StrategyAction, 'FEEABLE' | 'NOT_APPLICABLE'>> = Object.freeze({
  swap: 'FEEABLE', bridge: 'FEEABLE', supply: 'FEEABLE', transfer: 'FEEABLE', batch_payment: 'FEEABLE',
  repay: 'NOT_APPLICABLE', borrow: 'NOT_APPLICABLE', withdraw: 'NOT_APPLICABLE', add_liquidity: 'NOT_APPLICABLE', lending_composition: 'NOT_APPLICABLE',
});

/** Whether an execution authorized under `authorizedPolicyId` must be reviewed again because the fee policy changed since. */
export const policyChanged = (authorizedPolicyId: string | null | undefined): boolean =>
  typeof authorizedPolicyId === 'string' && authorizedPolicyId !== PLATFORM_FEE_POLICY_ID;

/**
 * How the integrated collection takes the fee of a FEEABLE action (v3):
 *   DEDUCTED  the owner's amount is a gross budget: the fee is taken from it and the operation receives the rest (100 USDC → fee 0.80 USDC, the
 *             swap spends 99.20 USDC); the total wallet debit is the budget itself.
 *   ON_TOP    the amount is an exact value a recipient must receive (a transfer, each Batch Payment leg): it is never reduced; the fee is added and
 *             the total wallet debit is the amount plus the fee.
 * Either way the fee is floor(principal × 80 / 10 000) of the same principal (the amount the owner entered), never more than the Review showed.
 */
export const PLATFORM_FEE_TREATMENT: Readonly<Partial<Record<StrategyAction, 'DEDUCTED' | 'ON_TOP'>>> = Object.freeze({
  swap: 'DEDUCTED', bridge: 'DEDUCTED', supply: 'DEDUCTED', transfer: 'ON_TOP', batch_payment: 'ON_TOP',
});
/** The four amounts the Review distinguishes, in the asset's native units: gross budget, feeable principal, net operation amount, wallet debit. */
export function platformFeeAmounts(entered: bigint, treatment: 'DEDUCTED' | 'ON_TOP'): { readonly gross: bigint; readonly principal: bigint; readonly fee: bigint;
  readonly net: bigint; readonly debit: bigint } {
  if (entered < 0n) throw new Error('PLATFORM_FEE_PRINCIPAL_INVALID');
  const fee = platformFeeAmount(entered);
  return treatment === 'DEDUCTED' ? { gross: entered, principal: entered, fee, net: entered - fee, debit: entered }
    : { gross: entered + fee, principal: entered, fee, net: entered, debit: entered + fee };
}
