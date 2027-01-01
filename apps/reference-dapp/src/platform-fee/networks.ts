// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-AVALANCHE-001: where FloFi collects nothing at all. A registered mainnet outside `INTEGRATED_FEE_NETWORKS` carries no fee, so none is announced, held back or asked for there. Every other chain
 * is as the policy says, a test network and Solana included.
 */
import { EVM_NETWORKS } from '@defi-workflow-engine/action-registry';
import { INTEGRATED_FEE_NETWORKS } from './integrated-leg.ts';
import { platformFeeAmount } from './policy.ts';

export const feeless = (chain: string): boolean => EVM_NETWORKS.of(chain) !== null && !Object.hasOwn(INTEGRATED_FEE_NETWORKS, chain);
/** The fee added on top of an exact payment of `units` on `chain` (CAIP-2). */
export const feeOnTopOf = (units: bigint, chain: string): bigint => feeless(chain) ? 0n : platformFeeAmount(units);
