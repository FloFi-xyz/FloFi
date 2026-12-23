// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-WALLET-PARITY-MASTER-002 (P01, P06): whether ONE card on the Canvas, whose owner uses FloFi Wallet from an address that can batch, may run as that one batch
 * without a FloFi fee being lost by it. A step of an open workflow run is never charged by its own flow (`backend/integrated-fee.ts`: its workflow decides),
 * so batching a run's steps loses nothing. One card is the exception: without a batch it goes through its own flow, outside any run, and that flow collects.
 *
 * Decided here from the server's own configuration and the card's own workflow (`UserFundedDeps.platformFee`), never from the browser. The Editor's
 * Review and the run's start ask the same question, so the plan the owner read is the plan that starts.
 */
import type { WorkflowRequirement } from '../delegation/steps.ts';
import type { WorkflowComposition } from '../engine/strategy-engine';
import { isSingleEvmTransfer, type WalletProfile } from '../workflow-runs/execution-groups.ts';
import type { UserFundedDeps } from './groups.ts';

/** FREE: no FloFi fee is owed (or collected here). CHARGED: the batch carries it. OWN_FLOW: only the card's own flow would collect it. Null: not one such card. */
export type FloFiCardFee = 'FREE' | 'CHARGED' | 'OWN_FLOW' | null;
export async function floFiCardFee(deps: Pick<UserFundedDeps, 'platformFee'> | null | undefined, composition: WorkflowComposition, requirement: WorkflowRequirement,
  wallets: WalletProfile, input: { readonly runId: string; readonly feePayer: string }): Promise<FloFiCardFee> {
  const evm = wallets.eip155, step = requirement.steps[0];
  if (requirement.steps.length !== 1 || !step || evm?.wallet !== 'FLOFI_WALLET' || evm.atomic[step.chain] !== 'supported' || isSingleEvmTransfer(requirement)) return null;
  try {
    const fee = await deps?.platformFee?.({ composition, requirement, group: { runId: input.runId, groupIndex: 0, strategy: 'EVM_WALLET_BATCH', chain: step.chain, feePayer: input.feePayer,
      stepFrom: 0, stepTo: 0, preview: true, wallet: 'FLOFI_WALLET' } }) ?? null;
    return fee === null ? 'FREE' : fee.kind === 'COLLECT' ? 'CHARGED' : 'OWN_FLOW';
  } catch { return 'OWN_FLOW'; }
}
