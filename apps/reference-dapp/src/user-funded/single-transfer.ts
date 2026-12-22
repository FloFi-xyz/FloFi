// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-PRODUCT-FIX (P02): whether ONE EVM transfer is still worth a wallet batch.
 *
 * A single transfer is one plain transaction of the owner's own wallet. Wrapped in an EIP-5792 batch it also needed the wallet to accept the batch,
 * and a plain account to accept an EIP-7702 upgrade, for nothing in return. So it runs through its own transfer flow, unless this read-only preview
 * of the batch finds something a plain transaction cannot carry:
 *   - a FloFi fee leg (collection active, on the owner's verified smart account);
 *   - its network fee paid in USDC through Circle, because the owner's native coin is short;
 *   - a sponsorship the transfer needs, because that native coin is short (an optional one is no reason to require a batch).
 * Any refusal or failed read answers null: the transfer's own flow then checks, simulates and reviews it. Nothing is stored, signed or sent.
 */
import type { WorkflowRequirement } from '../delegation/steps.ts';
import type { WorkflowComposition } from '../engine/strategy-engine';
import { isSingleEvmTransfer, type ExecutionGroup } from '../workflow-runs/execution-groups.ts';
import { circleFactsOf } from './circle-gas.ts';
import { prepareGroup, preparedPlatformFee, type GroupInput, type UserFundedDeps } from './groups.ts';

type Preview = Awaited<ReturnType<typeof prepareGroup>> & { readonly ok: true };

/** The previewed batch of a single transfer when it carries one of the above, or null: the transfer runs through its own flow. */
export async function singleTransferBatch(deps: UserFundedDeps, composition: WorkflowComposition, requirement: WorkflowRequirement,
  /** The transfer's group planned as a batch (`batchSingleTransfer`): null or another strategy when this wallet cannot batch it. */
  group: ExecutionGroup | null, input: Pick<GroupInput, 'runId' | 'feePayer' | 'wallet' | 'feeAuthorization'>): Promise<Preview | null> {
  if (!isSingleEvmTransfer(requirement) || group?.strategy !== 'EVM_WALLET_BATCH') return null;
  const g: GroupInput = { ...input, groupIndex: 0, strategy: group.strategy, chain: group.chain, stepFrom: 0, stepTo: 0, preview: true };
  try {
    const fee = await deps.platformFee?.({ composition, requirement, group: g });
    if (fee?.kind !== 'COLLECT' && !deps.sponsorship && !deps.circle?.chains.includes(group.chain)) return null;
    const r = await prepareGroup(deps, composition, requirement, g);
    if (!r.ok) return null;
    return preparedPlatformFee(r.value.prepared) || circleFactsOf(r.value.prepared) || (r.value.prepared.sponsorship as { readonly required?: boolean } | null | undefined)?.required ? r : null;
  } catch { return null; }
}
