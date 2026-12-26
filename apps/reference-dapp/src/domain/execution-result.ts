// SPDX-License-Identifier: AGPL-3.0-only
/** Result presentation only. Completion and uncertainty come from the existing lifecycle. */
import type { ExecutionLifecycle, LifecycleOperation } from './execution-lifecycle';
import { shellChainLabel } from './product-shell';
import { walletNonceMessage } from './wallet-nonce';
import { EXECUTION_EXPLANATIONS, executionOutcome } from './execution-explanation';

export type ExecutionResult = {
  label: string;
  message: string;
  tone: 'ready' | 'attention' | 'neutral';
  completed: number;
  total: number;
  countLabel: string;
  networks: string[];
};

/** EXEC-01: a Review that expired before the next wallet request, after confirmed steps (kept) or before any (nothing sent). */
export const REVIEW_EXPIRED_CONTINUE = 'Your Review expired before FloFi asked your wallet for the next request, so nothing more was sent. The confirmed steps stay recorded and are not repeated. Simulate again to refresh the Review of the same run, then authorize it to continue.';
export const REVIEW_EXPIRED_NOTHING_SENT = 'Your Review expired before FloFi asked your wallet, so nothing was sent. Simulate again to refresh the Review, then authorize it to continue.';
/** EXEC-01: the refusal itself, whatever the run already did: never claims confirmed steps that may not exist. */
export const REVIEW_EXPIRED_REFRESH = 'Your Review expired before FloFi asked your wallet, so nothing was sent. Simulate again to refresh the Review of the same run, then authorize it to continue. Anything already confirmed stays recorded and is not repeated.';
export function projectExecutionResult(progress: ExecutionLifecycle | null | undefined): ExecutionResult | null {
  if (!progress?.started || progress.state === 'idle' || progress.state === 'active') return null;
  const completed = progress.completed, total = progress.steps.length;
  const countLabel = progress.planUnavailable ? 'Recorded actions confirmed' : 'Steps confirmed';
  const networks = [...new Set(progress.steps.flatMap(step => step.operations.map(operation => operation.chain)).filter(Boolean))].map(shellChainLabel);
  if (progress.state === 'refunded') return { label: 'Refunded', message: progress.message, tone: 'neutral', completed, total, countLabel, networks };
  if (progress.state === 'complete') return {
    label: progress.planUnavailable ? 'Recorded requests confirmed' : progress.evidence?.attention.length ? 'Execution completed with attention' : 'Execution completed',
    message: progress.planUnavailable ? 'The saved requests are confirmed. Original workflow details remain unavailable.' : progress.evidence?.attention.length ? 'All workflow steps are confirmed. A recorded allowance still needs attention.' : 'All workflow steps are confirmed in the current execution record.',
    tone: progress.evidence?.attention.length ? 'attention' : 'ready', completed, total, countLabel, networks,
  };
  // P06 (BUILD-FLOFI-PRODUCT-FIX-002): what happened, whether funds moved and what to do, from the recorded states.
  if (progress.state === 'uncertain') return {
    label: 'Execution status unresolved',
    message: EXECUTION_EXPLANATIONS.UNRESOLVED,
    tone: 'attention', completed, total, countLabel, networks,
  };
  const operations = progress.steps.flatMap(step => step.operations);
  const failed = operations.filter(operation => operation.state === 'failed');
  const incomplete = operations.filter(operation => ['failed', 'cancelled', 'not-submitted'].includes(operation.state));
  const declined = incomplete.length > 0 && incomplete.every(operation => !operation.hash && (operation.label === 'Wallet request declined' || progress.evidence?.operations[operation.id]?.failure === 'declined'));
  const definitiveFailure = failed.some(operation => operation.label !== 'Wallet request declined');
  const confirmedApproval = operations.some(operation => operation.approval && operation.state === 'confirmed');
  const confirmedActions = operations.some(operation => !operation.approval && operation.state === 'confirmed');
  // Every incomplete request ended before submission (recorded as not submitted): nothing of this run reached the network.
  const nothingSent = !(completed > 0 || confirmedActions || confirmedApproval) && incomplete.length > 0 && incomplete.every(operation => !operation.hash && operation.state === 'not-submitted');
  const approvalOnly = confirmedApproval && !confirmedActions && incomplete.length > 0 && incomplete.every(operation => !operation.hash && ['not-submitted', 'failed', 'cancelled'].includes(operation.state));
  // BUILD-P0-MAINNET-EXECUTION-RELIABILITY: a request FloFi stopped before the wallet because the wallet's transaction number disagreed says so.
  const nonceReason = incomplete.map(operation => operation.state === 'not-submitted' && !operation.hash && operation.reason ? walletNonceMessage(operation.reason) : null).find(Boolean) ?? null;
  // BUILD-FLOFI-LIQUIDITY-EXECUTION-UX-FIX-001 (EXEC-01): a request stopped because its Review expired before the wallet was asked says exactly
  // that, and how to continue — never "declined" or "cancelled", which would describe something the owner did.
  const expiredReview = incomplete.some(operation => operation.state === 'not-submitted' && !operation.hash && /_REVIEW_EXPIRED$/.test(operation.reason ?? ''));
  // P06 (BUILD-FLOFI-PRODUCT-FIX-002): an expired request (it was left out above, so the card said only "needs attention") and every other ending
  // explain what happened, whether funds moved and the safe next step.
  const outcome = executionOutcome(operations, { declined: index => progress.evidence?.operations[operations[index]!.id]?.failure === 'declined' });
  const partial = completed > 0 || confirmedActions || confirmedApproval;
  return {
    label: partial ? 'Execution partially completed' : outcome === 'EXPIRED' ? 'Transaction expired' : declined || nothingSent ? 'Transaction not submitted'
      : definitiveFailure ? 'Execution failed' : 'Execution needs attention',
    message: expiredReview ? (partial ? REVIEW_EXPIRED_CONTINUE : REVIEW_EXPIRED_NOTHING_SENT)
      : approvalOnly ? 'An earlier approval is confirmed. The remaining request did not complete. Network costs and token allowance may remain.'
      : nonceReason && nothingSent ? nonceReason
      : outcome ? EXECUTION_EXPLANATIONS[outcome] : EXECUTION_EXPLANATIONS.INCOMPLETE,
    tone: 'attention', completed, total, countLabel, networks,
  };
}

const IN_FLIGHT = ['wallet', 'signed', 'preparing', 'submitting', 'submitted', 'pending', 'uncertain', 'posted', 'settling', 'partial'];
/**
 * UX-004: a final outcome the owner can start over from (confirmed, declined, cancelled, failed or not submitted). An unresolved or still
 * observable run is never final: its recovery stays in place and "Create new workflow" is not offered.
 */
export function isFinalExecutionResult(progress: ExecutionLifecycle | null | undefined): boolean {
  return Boolean(progress?.started && (progress.state === 'complete' || progress.state === 'attention' || progress.state === 'refunded') &&
    !progress.steps.some(step => step.operations.some(operation => IN_FLIGHT.includes(operation.state))));
}

/**
 * PR #254 follow-up (unrelated pending workflows): whether a run still has a request of the owner's wallet in flight — one being prepared, awaiting
 * the wallet, signed, submitted, pending confirmation or uncertain (it may still land), or a signed order that may still fill. That is a genuine
 * conflict for another execution from the same wallet (nonce, balance, an open wallet prompt). A bridge whose deposit is confirmed and whose
 * delivery FloFi only observes on the destination (`wallet: false`) has none: its settlement needs no signature and keeps reconciling on its own.
 */
export function ownerRequestInFlight(progress: ExecutionLifecycle | null | undefined): boolean {
  // An operation not explicitly marked as FloFi's own observation (`wallet: false`) counts as the owner's request (fail closed).
  return Boolean(progress?.started && progress.steps.some(step => step.operations.some(operation => (operation.wallet !== false || operation.intent) && IN_FLIGHT.includes(operation.state))));
}
/**
 * BUILD-FLOFI-PRODUCT-FIX-008 (P06): where a workflow stands for the next independent operation of its conversation (`ConversationBridge.standing`).
 * `live`: its own current execution. `run`: its own whole-workflow run, `open` while that run is moving or resumable (or not loaded yet), and `asking` while
 * its wallet is being asked or its answer is not known. SETTLING needs every request of the owner's confirmed and no further
 * step (`stepsLeft`): an approval that landed before a swap that was never requested, or a bridge a later step waits for, is OPEN. `runSigned`: the owner signed something of the run, a step of it
 * reconciled, or its wallet's answer to a batch was never known. Such a run that stopped is OPEN, since what was signed may
 * still land; one with nothing signed never ran. `finished` / `continuing`: a step-by-step workflow whose steps all completed, or that still has steps left.
 */
export function workflowStanding(input: { readonly live: ExecutionLifecycle | null | undefined; readonly asking: boolean; readonly open: boolean; readonly paused: boolean;
  readonly runState: string | null; readonly runSigned: boolean; readonly stepsLeft: boolean; readonly finished: boolean; readonly continuing: boolean }): 'ENDED' | 'SETTLING' | 'WALLET' | 'OPEN' | null {
  const { live } = input, final = isFinalExecutionResult(live), moving = live?.started && !final;
  if (input.asking || moving && live!.steps.some(step => step.operations.some(operation => ['wallet', 'signed', 'preparing', 'submitting'].includes(operation.state)))) return 'WALLET';
  const operations = moving ? live!.steps.flatMap(step => step.operations) : [], observed = (operation: LifecycleOperation) => operation.wallet === false && !operation.intent;
  if (input.paused) return !input.open && !input.stepsLeft && moving && live!.state !== 'uncertain' && operations.every(operation => operation.state === 'confirmed' || observed(operation) && IN_FLIGHT.includes(operation.state))
    && operations.some(operation => operation.state !== 'confirmed') ? 'SETTLING' : 'OPEN';
  if (input.finished || input.runState === 'COMPLETED') return 'ENDED';
  if (input.runState !== null && input.runSigned) return 'OPEN';
  if (input.continuing) return 'OPEN';
  return final && !nothingSubmitted(live) ? 'ENDED' : null;
}
/**
 * Whether a run the per-card runtime holds still holds a single card back from its one-confirmation path (`localExecutionHolds` `unfinished`):
 * any run of this Canvas that is not final, and a run of an unrelated workflow (detached after "Create new workflow") while it has an owner-wallet
 * request in flight or its outcome is uncertain (e.g. its source transaction was reorganised: the nonce may be free again or the transaction may
 * land again). A final run never does (execution UX regression fixes).
 */
export function unfinishedRunHolds(progress: ExecutionLifecycle | null | undefined): boolean {
  return Boolean(progress?.started) && !isFinalExecutionResult(progress)
    && (!progress!.detached || progress!.state === 'uncertain' || ownerRequestInFlight(progress));
}

/**
 * BUILD-FIX-UX-001: a final run in which no transaction was submitted and nothing was confirmed — every request it made was declined in
 * the wallet before submission (or recorded as not submitted). Starting over cannot repeat anything, so a fresh simulation is safe.
 */
export function nothingSubmitted(progress: ExecutionLifecycle | null | undefined): boolean {
  if (!progress || !isFinalExecutionResult(progress) || progress.state !== 'attention') return false;
  const touched = progress.steps.flatMap(step => step.operations).filter(operation => operation.state !== 'waiting');
  return touched.length > 0 && touched.every(operation => !operation.hash && (operation.state === 'not-submitted' ||
    operation.state === 'failed' && (operation.label === 'Wallet request declined' || progress.evidence?.operations[operation.id]?.failure === 'declined')));
}

/**
 * BUILD-FIX-UX-001: the run the current workflow shows. A final run (confirmed, declined, failed or not submitted) stays attached to the
 * workflow it executed; once the owner creates or edits another workflow it no longer describes the Canvas, so it is not that workflow's
 * execution state. Its record is unchanged (Dashboard history, durable journal). An unresolved run always stays attached.
 */
export function currentExecution(progress: ExecutionLifecycle | null | undefined): ExecutionLifecycle | null {
  if (!progress?.started) return null;
  // BUILD-P0-MAINNET-EXECUTION-RELIABILITY (Incident F): a run of another workflow identity never describes an explicitly created new Canvas, even
  // while it is unresolved; it keeps being observed and stays in the Dashboard and History.
  if (progress.detached) return null;
  return progress.matchesWorkflow === false && !progress.planUnavailable && isFinalExecutionResult(progress) ? null : progress;
}

/**
 * BUILD-P0-MAINNET-EXECUTION-RELIABILITY (Incident D): a final run whose remaining wallet request was refused before submission (recorded as not
 * submitted: no hash, a pre-wallet refusal), with at most confirmed token approvals before it (a landed unwrap is excluded: its in-place re-quote needs the reconciled
 * unwrap, which this projection cannot see, and a fresh run would quote from WETH the owner no longer holds). Nothing of the
 * refused request reached the network, so the SAME workflow can be prepared and reviewed again in place — a bridge whose approval landed is
 * re-quoted on its own run, otherwise a fresh simulation starts — without rebuilding the Canvas. Confirmed requests stay recorded and are never
 * sent again. An unresolved, uncertain or submitted request never qualifies.
 */
export function refreshableAfterNothingSent(progress: ExecutionLifecycle | null | undefined): boolean {
  if (!progress || !isFinalExecutionResult(progress) || progress.state !== 'attention') return false;
  const touched = progress.steps.flatMap(step => step.operations).filter(operation => operation.state !== 'waiting');
  const refused = touched.filter(operation => operation.state === 'not-submitted' && !operation.hash);
  return refused.length > 0 && touched.every(operation => operation.state === 'not-submitted' && !operation.hash
    || operation.state === 'confirmed' && operation.approval);
}

/** A request FloFi already may have sent, or is only observing: never a fresh simulation. */
const UNSENT_UNSAFE = /SUBMISSION_UNKNOWN|SUBMISSION_RESULT_UNKNOWN|OBSERVE_EXISTING|DEPOSIT_MAY_EXIST|RELAYED_EXECUTION_PENDING/;
/**
 * BUILD-FLOFI-PRODUCT-FIX-012 (P02 / KAN-109): a final run that never reached the network — declined, expired, cancelled, or failed
 * before a hash (insufficient gas) — can be prepared and reviewed again. Confirmed approvals stay recorded. An unknown or observed
 * submission never qualifies.
 */
export function unsentRefreshable(progress: ExecutionLifecycle | null | undefined): boolean {
  if (!progress || !isFinalExecutionResult(progress) || progress.state !== 'attention') return false;
  const touched = progress.steps.flatMap(step => step.operations).filter(operation => operation.state !== 'waiting');
  if (!touched.length || touched.some(operation => UNSENT_UNSAFE.test(operation.reason ?? ''))) return false;
  if (nothingSubmitted(progress) || refreshableAfterNothingSent(progress)) return true;
  return touched.every(operation =>
    (!operation.hash && ['not-submitted', 'failed', 'cancelled'].includes(operation.state)
      && operation.label !== 'Wallet request declined')
    || (operation.state === 'confirmed' && operation.approval));
}
