// SPDX-License-Identifier: AGPL-3.0-only
import { projectReview } from './review-presentation';
import { currentExecution, isFinalExecutionResult, nothingSubmitted, refreshableAfterNothingSent, unsentRefreshable } from './execution-result';
import type { ExecutionControlsState } from '../state/execution-controls';
import type { ExecutionLifecycle } from './execution-lifecycle';
import type { PublicRun } from '../server/public-testnet-service';
import { isUniswapPositionRecord } from './simulation-presentation';
import { reviewContinuesToSwap } from './public-testnet-swap';

const FRESH_SIMULATION_AFTER_NOTHING_SENT: readonly string[] = ['public', 'transfer', 'supply', 'solana-swap', 'solana-pool', 'solana-composition', 'solana-transfer', 'solana-lending', 'solana-perps'];
/**
 * BUILD-P0-MAINNET-EXECUTION-RELIABILITY: bridges whose shell simulation re-quotes in place after a landed approval (`refreshBridgeAfterApproval`).
 * BUILD-FLOFI-LIQUIDITY-EXECUTION-UX-FIX-001 (EXEC-01): Uniswap liquidity refreshes the same run in place the same way (`uniswapRefreshInPlace`).
 */
export const REFRESH_AFTER_PRESEND_REFUSAL: readonly string[] = ['universal', 'router', 'uniswap-pool'];
export const REFRESH_AND_REVIEW_LABEL = 'Refresh & review';
/**
 * Whether the run's final result can be prepared and reviewed again in place because nothing of it was sent (`refreshableAfterNothingSent`).
 * BUILD-FLOFI-LIQUIDITY-LIFECYCLE-001: a Uniswap position run has ONE wallet request; when the owner declined it in the wallet (CANCELLED, no hash,
 * nothing confirmed — `nothingSubmitted`) nothing was sent either, so the same run's Review is refreshed in place exactly like a request refused
 * before the wallet (`uniswapPositionRefreshInPlace`): a fresh read-only simulation and Review the owner authorizes again. Never a resend.
 */
export function refreshableRun(source: ExecutionControlsState['source'], progress: ExecutionLifecycle | null | undefined): boolean {
  if (!REFRESH_AFTER_PRESEND_REFUSAL.includes(source.kind)) return false;
  if (refreshableAfterNothingSent(progress)) return true;
  // KAN-158: a bridge request the owner declined in the wallet sent nothing either: a fresh preparation and Review of that step, as for a swap or a transfer.
  return (source.kind === 'universal' || source.kind === 'router' || source.kind === 'uniswap-pool' && isUniswapPositionRecord((source.state as { readonly record?: unknown }).record)) && nothingSubmitted(progress);
}
/** KAN-158: whether a stopped step has a way on here (the action `projectCanvasAction` offers for it), so nothing says "continue" where there is none. */
export const resumableRun = (source: ExecutionControlsState['source'], progress: ExecutionLifecycle | null | undefined): boolean =>
  refreshableRun(source, progress) || FRESH_SIMULATION_AFTER_NOTHING_SENT.includes(source.kind) && unsentRefreshable(progress);
/** A Solana composition whose swap is reconciled and bound, and whose position has no transaction yet. */
function awaitsPosition(source: ExecutionControlsState['source']): boolean {
  if (source.kind !== 'solana-composition') return false;
  const v = source.state.record;
  return Boolean(v && v.record.binding && (v.phase === 'BOUND' || v.phase === 'CONSUMING' && !v.liquidity?.attempt));
}
/** `processing` (UX-003): simulating or waiting for the wallet; the CTA stays in place as a locked, active button. */
export type CanvasAction = { kind: 'simulate' | 'approve' | 'execute' | 'continue' | 'recover' | 'status'; label: string; disabled: boolean; processing?: true;
  /** P02: the run is followed by itself; reading it now is available and is not the step's next action. */ optional?: true };
/**
 * BUILD-SOLANA-TRANSFER-UX-001: the one owner action after a simulation, for every network and action. It accepts the current Review and makes
 * the first wallet request (`useExecutionControls().authorize`); with the Review already accepted it is that wallet request alone.
 */
export const AUTHORIZE_LABEL = 'Authorize in wallet';
/**
 * MASTER-003 P06: whether a swap whose Review binds the owner's request, and whose approval just landed, now gets its own fresh Review (read-only). Not while the
 * Review already accepted for both requests stands, whatever `error` stopped the last click (nothing it bound changed); once that one ran out, changed, left FloFi
 * Wallet too little time to confirm, or is not one this page showed (`retired`, e.g. after a reload), it does.
 */
export const renewsAfterApproval = (action: Pick<CanvasAction, 'kind' | 'disabled'>, { run, error, retired }: { readonly run: Pick<PublicRun, 'quote' | 'attempts' | 'reviewedManifestHash'> | null;
  readonly error: string | null; readonly retired: boolean }, now = Date.now()): boolean => !action.disabled && ['simulate', 'continue'].includes(action.kind) &&
  !(run && !retired && reviewContinuesToSwap(run) && now < Date.parse(run.quote.expiresAt) && error !== 'FLOFI_WALLET_REVIEW_EXPIRING');
/** Presentation only. Authority remains in Review and the existing execution/recovery capabilities. */
export function projectCanvasAction(props: ExecutionControlsState, controls: {
  requesting: boolean; verifying: boolean; canContinue: boolean; canCheck: boolean; authorizing?: boolean;
}, now = Date.now()): CanvasAction {
  // A final run remains this workflow's result. A new or edited workflow can start
  // a fresh simulation; an unresolved run always retains recovery.
  const progress = currentExecution(props.progress);
  const op = progress?.active?.operations.find(o => !['waiting', 'confirmed'].includes(o.state));
  if (controls.requesting || op?.state === 'wallet' && !controls.canCheck) return { kind: 'status', label: 'Waiting for wallet…', disabled: true, processing: true };
  if (controls.authorizing) return { kind: 'status', label: 'Preparing authorization…', disabled: true, processing: true };
  if (controls.verifying) return { kind: 'status', label: 'Checking…', disabled: true };
  if (progress?.bridgeSettles) return { kind: 'status', label: progress.label, disabled: true };
  if (progress) {
    if (controls.canContinue) return { kind: 'continue', label: props.execution.nextLabel ?? 'Continue to wallet', disabled: false };
    if (controls.canCheck) {
      const submittedBridge = props.source.kind === 'universal' && Boolean(props.source.state.record?.source);
      return { kind: 'recover', label: submittedBridge ? 'Check status' : progress.restored || progress.state === 'uncertain' ? 'Recover execution'
        : props.recovery?.recordOnly ? 'Refresh status' : props.recovery ? 'Check status' : 'Check confirmation', disabled: false, ...(submittedBridge && progress.state === 'active' ? { optional: true as const } : {}) };
    }
    // BUILD-FIX-UX-001: a public swap whose wallet request was declined before submission submitted nothing; starting over needs a fresh
    // quote, Review and wallet confirmation and cannot repeat anything (its record stays saved). The Solana runs record the same
    // pre-submission outcome (declined, wallet error, changed or stale bytes refused before any broadcast) and recover the same way.
    // BUILD-P0-MAINNET-EXECUTION-RELIABILITY: a bridge request refused before the wallet (e.g. its transaction number disagreed) continues the same
    // workflow: a fresh preparation and Review, never a resend and never a rebuilt Canvas.
    // BUILD-FLOFI-LIQUIDITY-LIFECYCLE-001: a Uniswap position request declined in the wallet sent nothing either (`refreshableRun`).
    if (refreshableRun(props.source, progress))
      return { kind: 'simulate', label: REFRESH_AND_REVIEW_LABEL, disabled: Boolean(props.invalidWorkflow || props.source.state.busy) };
    if (FRESH_SIMULATION_AFTER_NOTHING_SENT.includes(props.source.kind) && unsentRefreshable(progress)) return { kind: 'simulate', label: 'Simulate again', disabled: Boolean(props.invalidWorkflow || props.source.state.busy) };
    // A confirmed prefix can need a fresh quote/Review before its still-unattempted suffix.
    // Never offer simulation as a retry for an unresolved submitted operation.
    const unresolved = progress.steps.some(step => step.operations.some(operation => !['waiting', 'confirmed', 'cancelled'].includes(operation.state)));
    if (progress.state === 'active' && !progress.busy && !unresolved && !props.recovery?.contextIssue) {
      const review = projectReview(props.workflow, props.context, props.source, props.authorization, props.wallet, now, props.invalidWorkflow);
      if (review.canApprove) return { kind: 'approve', label: AUTHORIZE_LABEL, disabled: false };
      // P0: after a reconciled swap, the composition's next action prepares the position's own fresh Review (read-only); the swap is never offered again.
      if (review.status !== 'approved') return { kind: 'simulate', label: awaitsPosition(props.source) ? 'Continue to liquidity' : 'Simulate again', disabled: Boolean(props.invalidWorkflow) };
    }
    return { kind: 'status', label: progress.state === 'complete' ? 'Execution completed' : progress.state === 'uncertain' || progress.restored && !isFinalExecutionResult(progress) ? 'Recover execution' : progress.busy ? 'Checking…' : progress.label, disabled: true };
  }
  if (props.source.state.busy) return { kind: 'status', label: 'Simulating workflow…', disabled: true, processing: true };
  const review = projectReview(props.workflow, props.context, props.source, props.authorization, props.wallet, now, props.invalidWorkflow);
  if (review.status === 'approved') return { kind: 'execute', label: AUTHORIZE_LABEL, disabled: !props.execution.ready };
  if (props.authorization.key && !['expired', 'invalidated'].includes(review.status) && !review.simulationBlocked) return { kind: 'approve', label: AUTHORIZE_LABEL, disabled: !review.canApprove };
  return { kind: 'simulate', label: props.authorization.key || review.status === 'expired' ? 'Simulate again' : 'Simulate workflow', disabled: Boolean(props.invalidWorkflow) };
}
