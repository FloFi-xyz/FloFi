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
import type { Composition, WorkflowComposition } from '../engine/strategy-engine';
import type { WorkflowRequirement } from '../delegation/steps.ts';
import type { PlatformFeeLeg } from '../user-funded/evm-calls.ts';
import { workflowFeeBasis, type FeeLine } from './principal';
import { collectionBlocker, type Env } from './activation';
import { PLATFORM_FEE_POLICY_ID, PLATFORM_FEE_TREATMENT, platformFeeAmounts } from './policy';
import { nodeFeeAction, semanticWorkflowFeeBasis } from './semantic-basis';
import { INTEGRATED_FEE_NETWORKS, sameTreasury, type IntegratedFeePlan } from './integrated-leg.ts';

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

/** The authorization a run recorded at creation (0038), as the group planner needs it: absent means the run was never authorized to be charged. */
export type GroupFeeAuthorization = { readonly policyId: string; readonly status: string; readonly lines: readonly FeeLine[] };

/**
 * The fee decision for ONE user-funded execution group (an EIP-5792 wallet batch or the owner's own user operation): COLLECT only when
 *   - the group IS the whole workflow (every step, one EVM chain, one atomic transaction: a failed workflow can never have paid), with no bridge
 *     (its delivery can still be refunded after the source batch landed);
 *   - the run was AUTHORIZED to be charged under this policy at its creation (0038), with exactly these lines (`authorization`; a Review preview
 *     passes `'PREVIEW'`: the run records its authorization when it is created, while collection is active);
 *   - every line's treatment resolves unambiguously: the whole principal of that asset is ONE gross-budget step's own input (swap, supply), no
 *     fixed or exact consumer spending its output, so the fee is DEDUCTED from it; or every step introducing that asset is an exact-value step
 *     (transfer, Batch Payment leg), so the fee is added ON TOP. Anything else (both treatments on one asset, a partly derived input) is not
 *     collected and says why: never a budget silently paying another step's fee.
 * The legs equal the workflow's canonical per-asset lines exactly, so what is collected is exactly what the ledger owes. Pure (the caller proves
 * the account kind).
 */
export function groupFeePlan(env: Env, input: { readonly composition: WorkflowComposition; readonly requirement: WorkflowRequirement;
  readonly group: { readonly chain: string; readonly stepFrom: number; readonly stepTo: number }; readonly authorization?: GroupFeeAuthorization | 'PREVIEW' | null },
  now?: number):
  { readonly kind: 'COLLECT'; readonly policyId: string; readonly treasury: string; readonly legs: readonly PlatformFeeLeg[] } | { readonly kind: 'NOT_COLLECTED'; readonly code: string } | null {
  if (collectionBlocker(env, now) !== null) return null;
  const basis = workflowFeeBasis(input.composition);
  if (basis.status !== 'FEEABLE') return basis.status === 'UNSUPPORTED' ? { kind: 'NOT_COLLECTED', code: basis.reason ?? 'PLATFORM_FEE_BASIS_UNSUPPORTED' } : null;
  const { composition, requirement, group } = input;
  if (group.stepFrom !== 0 || group.stepTo !== composition.steps.length - 1) return { kind: 'NOT_COLLECTED', code: 'PLATFORM_FEE_NOT_ONE_TRANSACTION' };
  if (INTEGRATED_FEE_NETWORKS[group.chain] !== 'eip155') return { kind: 'NOT_COLLECTED', code: 'PLATFORM_FEE_NETWORK_NOT_COLLECTABLE' };
  if (basis.lines.some(line => line.chainId !== group.chain)) return { kind: 'NOT_COLLECTED', code: 'PLATFORM_FEE_NOT_ONE_TRANSACTION' };
  if (requirement.steps.some(s => s.action === 'bridge' || s.destinationChain !== null)) return { kind: 'NOT_COLLECTED', code: 'PLATFORM_FEE_BRIDGE_NOT_INTEGRATED' };
  const authorization = input.authorization ?? null;
  if (authorization !== 'PREVIEW') {
    const sameLines = authorization !== null && authorization.lines.length === basis.lines.length && basis.lines.every(line => authorization.lines.some(a =>
      a.chainId === line.chainId && a.address.toLowerCase() === line.address.toLowerCase() && a.decimals === line.decimals && a.fee === line.fee));
    if (!authorization || authorization.status !== 'FEEABLE' || authorization.policyId !== PLATFORM_FEE_POLICY_ID || !sameLines)
      return { kind: 'NOT_COLLECTED', code: 'PLATFORM_FEE_NOT_AUTHORIZED' };
  }
  const NATIVE = '0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee';
  const treatmentOf = new Map(basis.steps.map(s => [s.step, s.treatment]));
  const legs: PlatformFeeLeg[] = [];
  for (const line of basis.lines) {
    const fee = BigInt(line.fee), address = line.address.toLowerCase();
    const of = (s: WorkflowRequirement['steps'][number]) => s.inputs.some(i => i.chain === line.chainId && i.address.toLowerCase() === address && i.decimals === line.decimals);
    const introducing = requirement.steps.filter(s => of(s) && treatmentOf.get(s.index) !== 'NOT_APPLICABLE' && treatmentOf.get(s.index) !== 'NO_WALLET_INPUT');
    const own = introducing.filter(s => treatmentOf.get(s.index) === 'PRINCIPAL' && s.inputs.length === 1 && !requirement.bindings.some(b => b.step === s.index));
    const ownTotal = own.reduce((sum, s) => sum + s.inputs[0]!.amount, 0n);
    if (own.length !== introducing.length || ownTotal !== BigInt(line.principal)) return { kind: 'NOT_COLLECTED', code: 'PLATFORM_FEE_TREATMENT_UNRESOLVED' };
    const treatments = new Set(own.map(s => PLATFORM_FEE_TREATMENT[s.action]));
    if (treatments.size === 1 && treatments.has('ON_TOP')) { legs.push({ token: address === NATIVE ? null : address, decimals: line.decimals, amount: fee, deductFrom: null }); continue; }
    const target = own.length === 1 && treatments.has('DEDUCTED') ? own[0]! : null;
    // A fixed or exact consumer of the deducted step's output would no longer be covered by its (net) minimum: never deducted under it.
    // Followed through every later step fed (directly or not) by the target's output: a smaller output passes down the whole chain.
    const fed = new Set(target ? [target.index] : []);
    let fixedConsumer = false;
    for (const b of [...requirement.bindings].sort((x, y) => x.step - y.step)) if (fed.has(b.amountFrom)) {
      if (b.exact === true || b.consume === 'FIXED') fixedConsumer = true;
      fed.add(b.step);
    }
    if (!target || target.inputs[0]!.amount <= fee || fixedConsumer) return { kind: 'NOT_COLLECTED', code: 'PLATFORM_FEE_TREATMENT_UNRESOLVED' };
    legs.push({ token: address === NATIVE ? null : address, decimals: line.decimals, amount: fee, deductFrom: target.index });
  }
  const treasury = env.FLOFI_PLATFORM_FEE_TREASURY_EVM!.trim();
  return { kind: 'COLLECT', policyId: PLATFORM_FEE_POLICY_ID, treasury, legs };
}

/**
 * A group's frozen fee leg is still what FloFi would collect NOW (the kill switch and every activation condition, the policy identity and the
 * configured EVM treasury). Checked before the server accepts the owner's signature for a prepared operation and again before it relays one: a
 * leg reviewed before the switch went off or the treasury changed is never sent (the owner prepares again; the new preparation decides afresh).
 */
export function groupFeeStillCollectable(env: Env, fee: { readonly policyId: string; readonly treasury: string }, now?: number): boolean {
  return collectionBlocker(env, now) === null && fee.policyId === PLATFORM_FEE_POLICY_ID && sameTreasury(env.FLOFI_PLATFORM_FEE_TREASURY_EVM!.trim(), fee.treasury);
}
