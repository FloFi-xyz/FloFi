// SPDX-License-Identifier: AGPL-3.0-only
import { isMeteoraLiquidityProfile, solanaLiquidityProfile, type SolanaLiquidityProfile } from '@defi-workflow-engine/action-registry';
import type { SemanticWorkflow } from '@defi-workflow-engine/workflow-contracts';
import { assertMeteoraLiquidityReview, inspectMeteoraPosition, meteoraLiquidityIntentProfile, meteoraPriceOfBin, readMeteoraLiquidityPrice, simulateMeteoraLiquidity, type MeteoraLiquidityReview } from './meteora-dlmm.js';
import { assertOrcaLiquidityReview, inspectOrcaPosition, orcaLiquidityIntentProfile, orcaPriceFromSqrtPrice, orcaSqrtPriceAtTick, readOrcaLiquidityPrice, simulateOrcaLiquidity, type OrcaLiquidityRequest,
  type OrcaLiquidityReview } from './orca-liquidity.js';
import type { SolanaRpc } from './solana-swap.js';

/**
 * BUILD-FLOFI-CLAIM-AND-YIELD-AUTOMATION-001: the two Solana engines of the canonical concentrated-liquidity action behind one interface. The Review's own
 * `format` (or the profile's protocol) selects the engine; nothing falls back from one to the other.
 */
export type SolanaLiquidityReview = OrcaLiquidityReview | MeteoraLiquidityReview;
export const isMeteoraReview = (review: SolanaLiquidityReview): review is MeteoraLiquidityReview => review.format === 'flofi.meteora-liquidity-review.v1';
/** The runtime a stored Review was made by, or null for a Review of neither engine. */
export function profileOfLiquidityReview(review: { format?: unknown; chain?: unknown } | null | undefined): SolanaLiquidityProfile | null {
  const chain = typeof review?.chain === 'string' ? review.chain : null;
  return solanaLiquidityProfile(chain, review?.format === 'gryloo.orca-liquidity-review.v1' ? 'orca-whirlpools' : review?.format === 'flofi.meteora-liquidity-review.v1' ? 'meteora-dlmm' : null);
}
/** Prefix of the journal entries and artifact ids of a Review's engine. */
export const liquidityEnginePrefix = (review: { format: string }) => review.format === 'flofi.meteora-liquidity-review.v1' ? 'meteora-liquidity' : 'orca-liquidity';
export function solanaLiquidityIntentProfile(workflow: SemanticWorkflow, owner: string, profile: SolanaLiquidityProfile) {
  return isMeteoraLiquidityProfile(profile) ? meteoraLiquidityIntentProfile(workflow, owner) : orcaLiquidityIntentProfile(workflow, owner);
}
export function simulateSolanaLiquidity(profile: SolanaLiquidityProfile, workflow: SemanticWorkflow, owner: string, request: OrcaLiquidityRequest, rpc: SolanaRpc, now?: number): Promise<SolanaLiquidityReview> {
  return isMeteoraLiquidityProfile(profile) ? simulateMeteoraLiquidity(workflow, owner, request, rpc, now) : simulateOrcaLiquidity(workflow, owner, request, rpc, now);
}
export function assertSolanaLiquidityReview(review: SolanaLiquidityReview, workflow: SemanticWorkflow, owner: string, blockHeight: number, now?: number): void {
  if (isMeteoraReview(review)) assertMeteoraLiquidityReview(review, workflow, owner, blockHeight, now); else assertOrcaLiquidityReview(review, workflow, owner, blockHeight, now);
}
export const inspectSolanaPosition = (rpc: SolanaRpc, owner: string, position: string, profile: SolanaLiquidityProfile) =>
  isMeteoraLiquidityProfile(profile) ? inspectMeteoraPosition(rpc, owner, position, profile) : inspectOrcaPosition(rpc, owner, position, profile);
export const readSolanaLiquidityPrice = (rpc: SolanaRpc, profile: SolanaLiquidityProfile) => isMeteoraLiquidityProfile(profile) ? readMeteoraLiquidityPrice(rpc, profile) : readOrcaLiquidityPrice(rpc, profile);
/** The human price of a canonical tick on a runtime: a Whirlpools tick or a DLMM bin id. */
export const solanaLiquidityTickPrice = (tick: number, profile: SolanaLiquidityProfile) => isMeteoraLiquidityProfile(profile) ? meteoraPriceOfBin(tick, profile)
  : orcaPriceFromSqrtPrice(orcaSqrtPriceAtTick(tick), profile.token0.decimals, profile.token1.decimals);
