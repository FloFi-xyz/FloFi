// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-AUTOMATION-DELEGATED-EXECUTION-003 (ADR-0012): whether the FloFi fee an automation wallet's swap carries is still the one FloFi collects. The rate, the treasuries, the activation and
 * the kill switch are those of every other execution (`platform-fee/`); nothing here decides an amount.
 *
 * The owner accepts the fee once, with the rest of the limits, and the policy at Privy is made for exactly it. So a run never charges anything else: with the collection switched off, another treasury
 * another fee policy or another rate, the grant's own bytes are no longer what FloFi would ask for, and nothing is signed or sent (asked before every signature and again before every broadcast). A grant without
 * a fee was accepted without one and is never charged.
 */
import { collectionBlocker, type Env } from '../platform-fee/activation.ts';
import { sameTreasury } from '../platform-fee/integrated-leg.ts';
import { PLATFORM_FEE_POLICY_ID } from '../platform-fee/policy.ts';
import type { AutomationWalletScope } from './automation-wallet.ts';
import { feeFits } from './automation-wallet-swap.ts';

/** Null while the fee these calls carry is the one of now, or there is none; otherwise why a run stops. */
export function feeProblem(scope: Pick<AutomationWalletScope, 'calls'>, now: Date, env: Env = process.env): 'PLATFORM_FEE_CHANGED' | null {
  const swap = scope.calls.at(-1), fee = swap?.kind === 'UNISWAP_V3_SWAP' ? swap.fee : undefined;
  return !fee || swap?.kind !== 'UNISWAP_V3_SWAP' || collectionBlocker(env, now.getTime()) === null && fee.policyId === PLATFORM_FEE_POLICY_ID && feeFits(swap, fee) && sameTreasury(env.FLOFI_PLATFORM_FEE_TREASURY_EVM!.trim(), fee.treasury) ? null : 'PLATFORM_FEE_CHANGED';
}
