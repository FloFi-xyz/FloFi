// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-INTEGRATED-FEE-UX-POLISH-001 (WS01): integrated collection of the FloFi platform fee, the server side.
 *
 * The fee is collected INSIDE the execution the owner signs (one more exact debit of the operation's own asset to the configured treasury), never
 * by a separate payment afterwards. This module decides, for one reviewed execution, whether and how much:
 *   COLLECT        the execution is one atomic transaction (or atomic batch) of a supported flow; its Review carries the leg, its bytes contain it,
 *                  and the leg lands with the operation or not at all (a failed, rejected or expired execution never pays)
 *   NOT_COLLECTED  feeable, but this combination cannot carry the leg safely (reason given): the operation stays available, its Review says the
 *                  fee is not charged, nothing is recorded as owed by the owner and there is no Pay step to fall back to
 *   INACTIVE       collection is not active (the kill switch or any activation condition); nothing is collected
 *   NONE           nothing feeable (borrow, withdraw, a Stock Token swap, a principal below one unit of fee)
 * The treasury comes ONLY from the trusted server configuration (`FLOFI_PLATFORM_FEE_TREASURY_EVM` / `_SOLANA`, validated by `activation.ts`),
 * never from a client, a model or the workflow; the amount ONLY from the canonical policy over the server-held reviewed workflow.
 */
import type { Composition } from '../engine/strategy-engine';
import { collectionBlocker, type Env } from './activation';
import { PLATFORM_FEE_POLICY_ID, PLATFORM_FEE_TREATMENT, platformFeeAmounts } from './policy';
import { nodeFeeAction, semanticWorkflowFeeBasis } from './semantic-basis';
import { INTEGRATED_FEE_NETWORKS, type IntegratedFeePlan } from './integrated-leg.ts';

export { INTEGRATED_FEE_NETWORKS, SOLANA_MAINNET_CHAIN, collectedFeeOf, legStillAuthorized, reviewedFeeLeg, sameTreasury, type CollectedFee, type IntegratedFeePlan,
  type ReviewedFeeLeg } from './integrated-leg.ts';

/**
 * The plan for ONE isolated execution of `workflow` (a single-card flow: exactly one financial node). `flow`: the executing flow, so a flow
 * that does not compose the leg yet is NOT_COLLECTED with its reason (never a silent charge elsewhere).
 */
export function integratedFeePlan(env: Env, workflow: Composition['workflow'] | null, options: { readonly supported: boolean; readonly unsupportedCode?: string;
  readonly now?: number } = { supported: false }): IntegratedFeePlan {
  const blocker = collectionBlocker(env, options.now);
  if (blocker !== null) return { kind: 'INACTIVE', code: blocker };
  const basis = semanticWorkflowFeeBasis(workflow);
  if (basis.status === 'UNSUPPORTED') return { kind: 'NOT_COLLECTED', code: basis.reason ?? 'PLATFORM_FEE_BASIS_UNSUPPORTED', line: null };
  if (basis.status !== 'FEEABLE') return { kind: 'NONE', code: basis.reason ?? 'PLATFORM_FEE_NO_FEEABLE_PRINCIPAL' };
  const nodes = (workflow?.nodes ?? []).filter(node => !node.actionType.startsWith('mock-'));
  if (nodes.length !== 1 || basis.lines.length !== 1) return { kind: 'NOT_COLLECTED', code: 'PLATFORM_FEE_NOT_ONE_TRANSACTION', line: basis.lines[0] ?? null };
  const line = basis.lines[0]!, action = nodeFeeAction(nodes[0]!.actionType);
  const treatment = action && action !== 'NOT_APPLICABLE' ? PLATFORM_FEE_TREATMENT[action] : undefined;
  if (!treatment) return { kind: 'NOT_COLLECTED', code: 'PLATFORM_FEE_ACTION_NOT_COLLECTABLE', line };
  const namespace = INTEGRATED_FEE_NETWORKS[line.chainId];
  if (!namespace) return { kind: 'NOT_COLLECTED', code: 'PLATFORM_FEE_NETWORK_NOT_COLLECTABLE', line };
  if (!options.supported) return { kind: 'NOT_COLLECTED', code: options.unsupportedCode ?? 'PLATFORM_FEE_FLOW_NOT_INTEGRATED', line };
  const treasury = (namespace === 'solana' ? env.FLOFI_PLATFORM_FEE_TREASURY_SOLANA : env.FLOFI_PLATFORM_FEE_TREASURY_EVM)!.trim();
  const amounts = platformFeeAmounts(BigInt(line.principal), treatment);
  if (amounts.fee.toString() !== line.fee || amounts.fee <= 0n) return { kind: 'NOT_COLLECTED', code: 'PLATFORM_FEE_BASIS_INCONSISTENT', line };
  return { kind: 'COLLECT', policyId: PLATFORM_FEE_POLICY_ID, namespace, treasury, line, treatment, gross: amounts.gross.toString(), net: amounts.net.toString(),
    debit: amounts.debit.toString() };
}

/** A flow's planner over the server's own environment (what a coordinator re-evaluates at Simulate and again before the wallet is asked). */
export const integratedFeePlanner = (env: Env, supported = true) => async (workflow: Composition['workflow'] | null): Promise<IntegratedFeePlan> =>
  integratedFeePlan(env, workflow, { supported });
/**
 * The same planner for a coordinator that runs under plain Node (the API's flow registry): the policy modules load on first use through the
 * backend's source-resolution hook, never at startup.
 */
export type LazyFeePlanner = (workflow: Composition['workflow'] | null) => Promise<IntegratedFeePlan>;
