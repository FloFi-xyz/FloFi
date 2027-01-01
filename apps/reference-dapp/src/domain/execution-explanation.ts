// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-PRODUCT-FIX-002 (P06): every failed, expired, partially completed or unresolved execution answers three questions in one short,
 * plain message — what happened, whether funds moved, and what to do now — from the run's own recorded operation states (never a guess):
 *
 *   not submitted / declined   nothing reached the network: no funds moved; review again and sign when ready
 *   expired                    the request can no longer execute (Solana: past its last valid block height without landing; an order: unfilled
 *                              at its deadline): no funds moved; refresh the quote and sign again
 *   reverted                   it reached the network and was undone: the amount did not move but the network fee was charged; review first
 *   unresolved                 neither confirmed nor ruled out: the outcome is unverified; do not sign it again, FloFi keeps checking
 *   partial                    some steps are confirmed (their funds moved as recorded): review the rest before resuming; nothing confirmed repeats
 *
 * KAN-158: each of these is about the requests it was given. A step-by-step workflow runs each step on its own, so a step that was not sent says that of itself, never of "this run": the steps before it may have
 * moved funds (`workflowPaused` says where the workflow stands).
 *
 * It never claims that funds did not move unless every request of the run is established as not executed, and never recommends repeating a request
 * that may have executed. Settlement still waiting (pending, settling, observed on the destination) is not a failure and gets no explanation here.
 */
import type { LifecycleOperation } from './execution-lifecycle';

export type ExecutionOutcome = 'NOT_SUBMITTED' | 'DECLINED' | 'EXPIRED' | 'REVERTED' | 'UNRESOLVED' | 'PARTIAL' | 'INCOMPLETE';
export const EXECUTION_EXPLANATIONS: Readonly<Record<ExecutionOutcome, string>> = Object.freeze({
  NOT_SUBMITTED: 'This request was not sent, so it moved no funds. Review it again and sign when you are ready.',
  DECLINED: 'You declined the request in your wallet, so it was not sent and moved no funds. Nothing is retried automatically. Review it again and sign when you are ready.',
  EXPIRED: 'The request expired before the network included it and can no longer execute. It moved no funds and cost no network fee. Refresh the quote and sign again if you still want it.',
  REVERTED: 'The transaction reached the network but was reverted, so the amount did not move. The network fee for the attempt was still charged. Review the workflow before you try again.',
  UNRESOLVED: 'FloFi cannot yet confirm whether the transaction executed, so the outcome is still unverified. Do not sign it again: FloFi keeps checking the network. Check the transaction status for the latest.',
  PARTIAL: 'Some steps are confirmed and their funds moved as recorded; the next step did not complete. Review the remaining steps before you continue. Confirmed steps are never repeated.',
  INCOMPLETE: 'A step did not complete. Any confirmed steps stay recorded and nothing is retried automatically. Check the step for details before you continue.',
});
const DECLINED_LABEL = 'Wallet request declined';
/** The outcome of a run that needs attention or is unresolved, from its operations; null when nothing failed (in progress, complete, settling). */
export function executionOutcome(operations: readonly Pick<LifecycleOperation, 'state' | 'hash' | 'label' | 'approval' | 'chain' | 'intent'>[],
  options: { readonly uncertain?: boolean; readonly declined?: (operation: number) => boolean } = {}): ExecutionOutcome | null {
  if (options.uncertain || operations.some(op => op.state === 'uncertain')) return 'UNRESOLVED';
  const ended = operations.map((op, index) => ({ op, index })).filter(({ op }) => ['failed', 'cancelled', 'expired', 'not-submitted'].includes(op.state));
  if (!ended.length) return null;
  // Confirmed business actions (not only an approval) mean funds moved for those steps.
  if (operations.some(op => !op.approval && op.state === 'confirmed')) return 'PARTIAL';
  const declined = ({ op, index }: (typeof ended)[number]) => !op.hash && (op.label === DECLINED_LABEL || options.declined?.(index) === true);
  if (ended.every(declined)) return 'DECLINED';
  if (ended.some(({ op }) => op.state === 'failed' && op.hash && op.label !== DECLINED_LABEL)) return 'REVERTED';
  // Expired: a Solana request past its last valid block height (it never landed, so no fee) or an order unfilled at its deadline (gasless).
  if (ended.some(({ op }) => op.state === 'expired') && ended.every(({ op }) => op.state === 'expired' ? op.intent || op.chain.startsWith('solana:') || !op.hash
    : !op.hash && (op.state === 'not-submitted' || op.state === 'cancelled'))) return 'EXPIRED';
  if (ended.every(({ op }) => !op.hash && ['not-submitted', 'cancelled'].includes(op.state) || declined({ op, index: -1 }))) return 'NOT_SUBMITTED';
  return 'INCOMPLETE';
}
