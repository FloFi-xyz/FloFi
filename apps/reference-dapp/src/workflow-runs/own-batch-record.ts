// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-WALLET-PARITY-MASTER-002 (P01): the durable record of a FloFi Wallet batch, written BEFORE FloFi sends it (`app/flofi-wallet-action.ts`
 * `floFiEvmBroadcast`). The group moves from the exact preparation the owner confirmed straight to SUBMITTED, with the request's EIP-5792 id and the
 * transaction's hash, in one transaction under the run's lock. So a lost answer, a closed tab or a stopped process never loses a sent batch, and the
 * page's own report of it later is a repeat that changes nothing.
 *
 * False: the group is no longer that preparation (prepared again, answered, stopped, the run ended), or its calls' deadline is too close for the next block
 * (`OWN_BATCH_SEND_MARGIN_MS`): the caller must not send.
 */
import type { eip5792 } from '@defi-workflow-engine/reference-compiler';
import { OWN_BATCH_SEND_MARGIN_MS, ownBatchOf } from '../user-funded/own-batch.ts';
import type { WorkflowRunStore } from './pg-store.ts';

export async function recordOwnBatch(store: Pick<WorkflowRunStore, 'atomically' | 'advanceLater' | 'byId' | 'automationRequestRefusal'>, runId: string, input: { readonly groupIndex: number; readonly preparationId: string;
  readonly hash: string }, now: Date): Promise<boolean> {
  if (!/^0x[0-9a-f]{64}$/.test(input.hash)) return false;
  // BUILD-FLOFI-AUTOMATION-COMPLETE-001: nothing is sent for an automation that was paused, ended or withdrawn since it was prepared.
  const run = await store.byId(runId);
  if (!run || await store.automationRequestRefusal(run, now)) return false;
  const recorded = await store.atomically(runId, async scope => {
    if (scope.run.mode !== 'USER_FUNDED' || !['RUNNING', 'ATTENTION'].includes(scope.run.state)) return null;
    const g = (await scope.groups(runId)).find(x => x.groupIndex === input.groupIndex), request = g?.prepared?.request as eip5792.SendCallsRequest | undefined;
    if (!g || g.state !== 'PREPARED' || g.authorization || g.submission || !request?.id || ownBatchOf(g.prepared)?.preparationId !== input.preparationId
      || !g.validUntil || g.validUntil.getTime() - OWN_BATCH_SEND_MARGIN_MS <= now.getTime()) return null;
    const at = now.toISOString(), kind = 'EVM_WALLET_BATCH' as const;
    const answered = await scope.groupTransition(runId, g.groupIndex, ['PREPARED'], 'AUTHORIZED', { authorization: { kind, batchId: request.id, at } }, 'GROUP_AUTHORIZED', g.version);
    return answered && await scope.groupTransition(runId, g.groupIndex, ['AUTHORIZED'], 'SUBMITTED', { submission: { kind, batchId: request.id, hashes: [input.hash], submittedAt: at } },
      'GROUP_STATE', answered.version) ? true : null;
  });
  // The worker observes it even if nobody comes back to the page. A failed enqueue changes nothing: the sweep re-arms open runs.
  if (recorded) await store.advanceLater(runId).catch(() => undefined);
  return recorded === true;
}
