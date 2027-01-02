// SPDX-License-Identifier: AGPL-3.0-only
// Owner filter adapted from the Dashboard delivery; final truth reuses UX-005 projections.
import type { ExecutionLifecycle } from '../../domain/execution-lifecycle';
import type { ExecutionRecovery } from '../../domain/execution-recovery';
import { projectExecutionResult } from '../../domain/execution-result';
import { REFUND_CONFIRMED_MESSAGE, REFUND_RECORDED_MESSAGE, refundObservationMessage, REPORTED_DELIVERY_FINALITY_MESSAGE } from '../../domain/financial-observation';
import { shellChainLabel } from '../../domain/product-shell';
import { canonicalRunLifecycle, recordedResultUnknown, settledIssueCode, settledWithEvidence, type CanonicalLifecycle } from '../../domain/canonical-execution-status';
import { landedAttempts, type LandedEvidence } from '../../domain/landed-attempts';
import { CIRCLE_LEFT_OUT, circleLeftOutReason } from '../../domain/token-fee';
import { BITCOIN_BRIDGE_STATUS_LABELS } from '../../domain/bitcoin-bridge-status';
import type { BitcoinBridgeStatus } from '../../server/bitcoin-wallet/bridge-service';
import type { BitcoinBridgeRunFacts, DashboardAttempt, DashboardRun, DashboardRunView, DashboardStatus } from './types';

export const dashboardRunId = (value: unknown): value is string => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(value);
export const object = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);
export const textValue = (value: unknown) => typeof value === 'string' ? value : '';
export const optionalText = (value: unknown) => typeof value === 'string' && value.length > 0 ? value : null;
export const sameOwner = (left: string | null | undefined, right: string | null | undefined) => Boolean(left && right &&
  (/^0x[0-9a-f]{40}$/i.test(left) && /^0x[0-9a-f]{40}$/i.test(right) ? left.toLowerCase() === right.toLowerCase() : left === right));
/**
 * BUILD-FLOFI-SINGLE-CARD-ONE-CONFIRMATION-001 (History deletion): a single-card attempt the history lists is a workflow run (`wfr_…`, the same
 * prefix History's Archive/Delete routes to WORKFLOW_RUN in `app/dashboard-action.ts`). It has its own owner-scoped run summary.
 */
export const workflowRunId = (runId: string) => runId.startsWith('wfr_');
/** BUILD-BITCOIN-CROSSCHAIN-004-COMPLETION: a Bitcoin-origin bridge run (`btcx-`), the signed-in FloFi account's own (never a wallet's). */
export const bitcoinBridgeRunId = (runId: string) => /^btcx-[a-f0-9]{32}$/.test(runId);

/** The recorded attempts of a run read model (`v1/runs/:id`), reduced to public facts. */
export function toDashboardAttempts(value: unknown): DashboardAttempt[] {
  return Array.isArray(value) ? value.filter(object).filter(item => textValue(item.attemptId) && textValue(item.step) && textValue(item.state)).map(item => ({
    attemptId: textValue(item.attemptId), step: textValue(item.step), state: textValue(item.state), transactionHash: optionalText(item.transactionHash),
    reconciled: item.reconciled === true })) : [];
}
export function toDashboardRun(value: unknown, account: string): DashboardRun | null {
  if (!object(value) || !sameOwner(textValue(value.ownerAccount), account) || !dashboardRunId(value.runId) || !textValue(value.flow) || !textValue(value.status)) return null;
  return { runId: value.runId, workflowId: textValue(value.workflowId), flow: textValue(value.flow), status: textValue(value.status),
    provenance: textValue(value.provenance), ownerAccount: account, errorCode: optionalText(value.errorCode),
    needsObservation: value.needsObservation === true, attentionRequired: value.attentionRequired === true, hasEvidence: value.hasEvidence === true,
    createdAt: optionalText(value.createdAt), updatedAt: optionalText(value.updatedAt),
    // Issue #149: a read model that carries its attempts (a run detail) keeps them; a summary without them stays "not read".
    ...Array.isArray(value.attempts) ? { attempts: toDashboardAttempts(value.attempts) } : {} };
}

type Summary = { status: DashboardStatus; message: string };
const APPROVAL_ONLY = 'Only the token approval is confirmed onchain. An approval moves no funds by itself, and the main action has not completed.';
/**
 * Issue #149: the Dashboard status of a run whose recorded attempts were read is the canonical lifecycle's (the same evidence MCP's
 * execution status reads), so it never says "Not started" when an attempt was made or landed, and never calls a landed approval the
 * completed action. Where the summary already says the same thing, its wording is kept.
 */
function fromLifecycle(lifecycle: CanonicalLifecycle, landed: LandedEvidence, run: DashboardRun, summary: Summary): Summary {
  const keep = (status: DashboardStatus, message: string): Summary => summary.status === status ? summary : { status, message };
  switch (lifecycle.status) {
    case 'NOT_STARTED': case 'RECONCILED': case 'RECONCILED_WITH_ATTENTION': return summary;
    // A prepared request may already have been signed in a tab that closed before its hash was reported: never "nothing sent".
    case 'AUTHORIZATION_PENDING': return { status: 'In progress', message: 'A wallet request is prepared; no submission is recorded yet. Open the run to check it before doing anything else.' };
    case 'REJECTED': return keep('Transaction not submitted', 'This request was recorded as not submitted. Earlier confirmed actions and costs remain recorded.');
    case 'SUBMITTED': case 'HASH_KNOWN': case 'SETTLEMENT_PENDING': return keep('In progress', 'The recorded execution is still awaiting its final outcome.');
    // A step landed and the workflow is not reconciled: between steps (an approval before the swap, a supply before the borrow) earlier
    // actions completed; a confirmed main action whose outcome is not reconciled yet is not completion either.
    case 'CONFIRMED_ONCHAIN':
      if (landed.approvalOnly) return { status: 'Partially completed', message: APPROVAL_ONLY };
      return ['CONFIRMED', 'COMPLETED', 'SETTLED'].includes(run.status)
        ? keep('Needs attention', 'A transaction is confirmed. Full workflow completion has not been established by this summary.')
        : keep('Partially completed', 'Earlier completed actions remain recorded.');
    case 'PARTIALLY_COMPLETED': return landed.approvalOnly ? { status: 'Partially completed', message: APPROVAL_ONLY } : keep('Partially completed', 'Earlier completed actions remain recorded.');
    case 'REVERTED': case 'FAILED': return keep('Needs attention', 'A failed action is recorded. Open the run to review any earlier completed actions.');
    case 'REFUNDED': return { status: 'Refunded', message: run.flow === 'crosschain-universal' ? REFUND_CONFIRMED_MESSAGE : REFUND_RECORDED_MESSAGE };
    case 'INCONCLUSIVE': return keep('Unresolved', 'A recorded request still needs verification. No transaction is repeated.');
    case 'INTERVENTION_REQUIRED': return summary.status === 'Unresolved' || summary.status === 'Needs attention' ? summary
      : { status: 'Needs attention', message: 'A recorded transaction needs review before anything else happens. Open the run.' };
  }
}
const titles: Record<string, string> = { 'aave-supply': 'Aave workflow', 'base-sepolia-swap': 'Swap', 'crosschain-router': 'Bridge', 'crosschain-universal': 'Bridge',
  'crosschain-router-testnet': 'Bridge', 'robinhood-transfer': 'Send', 'jupiter-swap': 'Swap', 'solana-devnet-swap': 'Swap',
  'orca-liquidity': 'Liquidity workflow', 'orca-liquidity-mainnet': 'Liquidity workflow', 'meteora-liquidity-mainnet': 'Liquidity workflow', 'uniswap-liquidity': 'Liquidity workflow',
  'solana-transfer': 'Send', 'solana-devnet-transfer': 'Send', 'base-swap': 'Swap', 'arbitrum-swap': 'Swap', 'ethereum-swap': 'Swap', 'avalanche-swap': 'Swap', 'avalanche-mainnet-transfer': 'Send', 'avalanche-aave': 'Aave workflow',
  'base-mainnet-transfer': 'Send', 'arbitrum-mainnet-transfer': 'Send', 'ethereum-mainnet-transfer': 'Send', 'robinhood-mainnet-transfer': 'Send',
  'robinhood-swap': 'Swap', 'base-liquidity': 'Liquidity workflow', 'arbitrum-liquidity': 'Liquidity workflow', 'ethereum-liquidity': 'Liquidity workflow', 'robinhood-liquidity': 'Liquidity workflow',
  'base-aave': 'Aave workflow', 'arbitrum-aave': 'Aave workflow', 'ethereum-aave': 'Aave workflow', 'lending-composition': 'Lending workflow',
  'solana-devnet-composition': 'Swap + Liquidity workflow', 'pix-payment': 'Payment',
  // BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: each Solana lending run is titled by its protocol (the operation is its attempt step).
  'kamino-lending': 'Kamino Lend workflow', 'jupiter-lend': 'Jupiter Lend workflow',
  // BUILD-FLOFI-JUPITER-PERPS-HACKATHON-001: a perps run is titled by its operation (its attempt step: OPEN or CLOSE).
  'jupiter-perps': 'Jupiter Perps position',
  // BUILD-BITCOIN-WALLET-003: an owner-signed native BTC transfer on Bitcoin Mainnet.
  'bitcoin-transfer': 'Send Bitcoin' };

/**
 * Only a wallet decline is "declined": a cancellation, a request FloFi refused before the wallet (NOT_SUBMITTED) or one that expired
 * without executing is said as such. NOT_EXECUTED is also a composition leg never signed (a decline), so only EXPIRED says "expired".
 */
function notSubmittedWording(state: string, message: string): { chip: string; message: string } {
  if (state === 'NOT_SUBMITTED') return { chip: 'The request was not submitted', message };
  if (state === 'NOT_EXECUTED') return { chip: 'The request was not executed', message: 'This request was not executed. Earlier confirmed actions and costs remain recorded.' };
  if (state === 'EXPIRED') return { chip: 'The request expired without executing', message: 'This request expired without executing. Earlier confirmed actions and costs remain recorded.' };
  if (state === 'CANCELLED') return { chip: 'The request was cancelled', message: 'This request was cancelled. Earlier confirmed actions and costs remain recorded.' };
  return { chip: 'Wallet confirmation was declined', message };
}
const NOT_SUBMITTED_RUN = ['CANCELLED', 'REJECTED', 'NOT_SUBMITTED', 'NOT_EXECUTED', 'EXPIRED'];

/**
 * BUILD-FLOFI-LIQUIDITY-LIFECYCLE-001: a liquidity run that manages an existing position is titled by its operation (its attempt step: Uniswap
 * COLLECT / DECREASE / EXIT, Orca COLLECT / DECREASE_PARTIAL / EXIT); an OPEN, a mint or a run with no recorded attempt keeps the flow's title.
 */
const POSITION_TITLES: Readonly<Record<string, string>> = { COLLECT: 'Collect fees', DECREASE: 'Remove liquidity', DECREASE_PARTIAL: 'Remove liquidity', EXIT: 'Exit liquidity position' };
export function dashboardRunTitle(run: Pick<DashboardRun, 'flow' | 'attempts'> & { readonly runId?: string }): string {
  // BUILD-BITCOIN-CROSSCHAIN-004-COMPLETION: a Bitcoin-origin bridge shares the `bitcoin-transfer` flow with native BTC sends; its run id names it.
  if (typeof run.runId === 'string' && bitcoinBridgeRunId(run.runId)) return BITCOIN_BRIDGE_TITLE;
  const base = titles[run.flow] ?? (run.flow.startsWith('crosschain-router-') ? 'Bridge' : 'Financial operation');
  if (run.flow === 'jupiter-perps') { const step = run.attempts?.map(attempt => attempt.step).find(step => step === 'OPEN' || step === 'CLOSE'); return step === 'OPEN' ? 'Open perp position' : step === 'CLOSE' ? 'Close perp position' : base; }
  if (base !== 'Liquidity workflow') return base;
  const step = run.attempts?.map(attempt => attempt.step).find(step => Object.hasOwn(POSITION_TITLES, step));
  return step ? POSITION_TITLES[step]! : base;
}
/**
 * BUILD-FLOFI-SINGLE-CARD-ONE-CONFIRMATION-001 (History deletion): a single-card attempt's summary carries the WORKFLOW RUN's own state
 * (`packages/cloud-runtime/src/queries.ts`), never an execution status, so it is worded here and never by the execution groups below (where
 * PENDING, COMPLETED, CANCELLED or EXPIRED mean something else). Existing wording only, and only what the run's state proves:
 * - COMPLETED: the engine writes 0015's one completion fact only after every step (here: the one step) reconciled, so it is completed and
 *   reconciled; no evidence bundle is claimed.
 * - PENDING / RUNNING: in progress; ATTENTION / HALTED: the run needs its owner. Both are followed in the Editor's execution view.
 * - EXPIRED / CANCELLED: show the recorded workflow state (KAN-31). A cancellation whose wallet batch went unanswered is Unresolved (its step code).
 * - FAILED with WORKFLOW_RUN_EXPIRED (KAN-31): the engine fails a run at its expiry only when nothing of it was signed or can still execute
 *   (an unsigned group is blocked only once its validity passed; anything authorized is observed, never expired), so it expired without
 *   executing — only when its summary proves the step was blocked unsigned (the history read flags attention otherwise). HALTED at expiry
 *   keeps "Needs attention" (an earlier step completed, or a wallet batch's answer is unknown).
 * - FAILED with a `CIRCLE_LEFT_OUT` code (MASTER-003 P08): the chain proved that its steps never ran (`user-funded/groups.ts`).
 * - FAILED: a failed workflow summary can still lack a final transaction outcome.
 * - Anything else: unresolved.
 */
function projectWorkflowRunAttempt(run: DashboardRun, title: string, current: boolean): DashboardRunView {
  const open = 'Check execution status in the Editor\'s execution view', unknown = 'FloFi has not established the final workflow outcome.';
  const said = (status: DashboardStatus, message: string, attention: readonly string[] = []) => ({ status, message, attention: [...attention] });
  const issue = run.attentionRequired || Boolean(run.errorCode);
  // The history read marks an operation that also upgrades the owner's address with `_UPGRADE` (`packages/cloud-runtime/src/queries.ts`).
  const leftOut = run.status === 'FAILED' ? CIRCLE_LEFT_OUT[circleLeftOutReason(run.errorCode?.replace(/_UPGRADE$/, ''), /_UPGRADE$/.test(run.errorCode ?? '')) ?? ''] : undefined;
  const { status, message, attention } = run.errorCode === 'WALLET_BATCH_OUTCOME_UNKNOWN'
    ? said('Unresolved', 'Check your wallet activity for this request.', ['Execution status unresolved'])
    : run.status === 'COMPLETED'
    ? said(issue ? 'Completed with attention' : 'Completed', 'The run records a reconciled outcome.', issue ? ['A recorded issue needs review'] : [])
    : run.status === 'PENDING' || run.status === 'RUNNING' ? said('In progress', 'The recorded execution is still awaiting its final outcome.', [open])
    // BUILD-FLOFI-EXECUTION-RECONCILIATION-003 (P06): a run stopped over a wallet batch that the chain has since proven never ran (no attention left on it).
    : (run.status === 'HALTED' || run.status === 'FAILED') && run.errorCode === 'WORKFLOW_RUN_EXPIRED' && !run.attentionRequired ? said('Expired', 'This request expired without executing.')
    : run.status === 'ATTENTION' || run.status === 'HALTED' ? said('Needs attention', unknown, ['This execution record needs attention', open])
    : run.status === 'EXPIRED' ? said('Expired', 'The run has no recorded execution start.')
    // A cancellation whose wallet batch went unanswered carries WALLET_BATCH_OUTCOME_UNKNOWN (Unresolved above); otherwise nothing more is sent.
    : run.status === 'CANCELLED' ? said('Canceled', 'This run was cancelled. FloFi sends nothing more for it.')
    : run.status === 'FAILED' && run.errorCode === 'BRIDGE_REFUNDED' && !run.attentionRequired ? said('Refunded', REFUND_RECORDED_MESSAGE)
    // MASTER-003 (P08): the network left its Circle-paid operation out: it did not run, and its words say what became, or may become, of its network fee.
    : leftOut ? said('Failed', leftOut)
    : run.status === 'FAILED' ? said('Needs attention', unknown, ['Review the incomplete action'])
    : said('Unresolved', unknown, ['Execution status unresolved']);
  return { run, title, status, message, attention, landed: null, networks: [], completed: null, total: null, recovered: false,
    reconciled: run.status === 'COMPLETED', current, progress: null };
}

export const BITCOIN_BRIDGE_TITLE = 'Bitcoin bridge';
export const BITCOIN_BRIDGE_REFUND_MESSAGE = 'Relay refunded the Bitcoin deposit. FloFi verified the refund on the Bitcoin network; nothing was delivered.';
const BITCOIN_BRIDGE_SLOW = 'Delivery is taking longer than expected. FloFi keeps checking; nothing is retried automatically.';
/**
 * BUILD-BITCOIN-CROSSCHAIN-004-COMPLETION (P07): a Bitcoin-origin run's Dashboard status, from its coordinator's own verdict and status (derived on the
 * server from the deposit's depth and the verified delivery or refund). Completed only when reconciled; a refund, a deposit that did not execute and a
 * divergent result keep their own words; anything still settling is in progress, and an unknown broadcast result is unresolved.
 */
function projectBitcoinBridgeRun(run: DashboardRun, facts: BitcoinBridgeRunFacts, title: string, current: boolean): DashboardRunView {
  const label = BITCOIN_BRIDGE_STATUS_LABELS[facts.status as BitcoinBridgeStatus] ?? 'FloFi has not established the final workflow outcome.';
  const attention: string[] = [];
  let status: DashboardStatus, message = label;
  if (facts.verdict === 'RECONCILED') { status = facts.evidence ? 'Completed' : 'Completed with attention'; message = 'The run records a reconciled outcome.'; }
  else if (facts.verdict === 'REFUNDED') { status = 'Refunded'; message = BITCOIN_BRIDGE_REFUND_MESSAGE; }
  else if (facts.verdict === 'NOT_EXECUTED') {
    status = facts.submitted ? 'Failed' : 'Transaction not submitted';
    message = facts.submitted ? 'The Bitcoin deposit did not execute, so nothing was delivered. Nothing is retried automatically.' : label;
    if (facts.submitted) attention.push('Review the incomplete action');
  } else if (facts.verdict === 'DIVERGENT') { status = 'Needs attention'; attention.push(label); }
  else if (facts.status === 'UNKNOWN') { status = 'Unresolved'; attention.push('Execution status unresolved'); }
  else if (!facts.submitted && facts.status !== 'AWAITING_SIGNATURE') { status = 'Not started'; message = 'Simulated or reviewed only: no wallet request was made, so nothing was sent.'; }
  else status = 'In progress';
  if (facts.verdict === 'PENDING' && facts.attention) attention.push(BITCOIN_BRIDGE_SLOW);
  if (run.needsObservation) attention.push('Awaiting an execution status check');
  return { run, title, status, message, attention: [...new Set(attention)], landed: null, networks: ['Bitcoin', facts.destination.name], completed: null, total: null,
    recovered: false, reconciled: facts.verdict === 'RECONCILED', current, progress: null };
}

export function projectDashboardRun(run: DashboardRun, progress: ExecutionLifecycle | null = null, title = dashboardRunTitle(run), current = false): DashboardRunView {
  if (!progress && workflowRunId(run.runId)) return projectWorkflowRunAttempt(run, title, current);
  if (!progress && run.bitcoinBridge && bitcoinBridgeRunId(run.runId)) return projectBitcoinBridgeRun(run, run.bitcoinBridge, title, current);
  const result = projectExecutionResult(progress);
  // A recorded unknown wallet or submission result: something may have been sent (the canonical lifecycle's INCONCLUSIVE).
  const unproven = recordedResultUnknown(run.errorCode);
  let status: DashboardStatus = 'Unresolved', message = 'FloFi has not established the final workflow outcome.', notSubmittedChip = 'Wallet confirmation was declined';
  if (progress) {
    status = progress.state === 'refunded' ? 'Refunded' : progress.state === 'active' ? 'In progress' : progress.state === 'idle' ? 'Not started'
      : progress.state === 'complete' ? progress.planUnavailable ? 'Needs attention' : progress.evidence?.attention.length ? 'Completed with attention' : 'Completed'
      : progress.state === 'uncertain' ? 'Unresolved' : result?.label === 'Execution partially completed' ? 'Partially completed'
      : result?.label === 'Transaction not submitted' ? 'Transaction not submitted' : result?.label === 'Execution failed' ? 'Failed' : 'Needs attention';
    message = result?.message ?? progress.message;
  // A flow's settled end state (a composition's COMPLETED, Pix's PAYMENT_SETTLED) counts only with recorded evidence, as in the canonical lifecycle.
  } else if (settledWithEvidence(run) && !run.needsObservation) {
    // BUILD-FLOFI-EXECUTION-RECONCILIATION-002: a later workflow edit's review code is not this settled execution's issue (`settledIssueCode`).
    status = run.attentionRequired || settledIssueCode(run.errorCode) ? 'Completed with attention' : 'Completed';
    message = 'The run records a reconciled outcome.';
  // BUILD-FLOFI-EXECUTION-PERFORMANCE-001: the same groups as the canonical lifecycle (domain/canonical-execution-status.ts) for statuses flows emit.
  } else if (NOT_SUBMITTED_RUN.includes(run.status) && !run.needsObservation) {
    status = 'Transaction not submitted'; message = 'This request was recorded as not submitted. Earlier confirmed actions and costs remain recorded.';
    ({ chip: notSubmittedChip, message } = notSubmittedWording(run.status, message));
  } else if (run.status === 'SUBMITTING') {
    status = 'Unresolved'; message = 'A recorded request still needs verification. No transaction is repeated.';
  } else if (['PARTIAL', 'PARTIALLY_COMPLETED'].includes(run.status)) {
    status = 'Partially completed'; message = 'Earlier completed actions remain recorded.';
  } else if (['FAILED', 'REVERTED', 'REFUNDED'].includes(run.status) && !run.needsObservation) {
    // A summary alone cannot establish whether earlier actions completed.
    status = 'Needs attention'; message = 'A failed action is recorded. Open the run to review any earlier completed actions.';
  } else if (['DRAFT', 'PREPARED', 'SIMULATED', 'AUTHORIZED', 'REVIEWED', 'QUOTED'].includes(run.status)) {
    status = run.needsObservation || unproven ? 'Unresolved' : 'Not started';
    message = run.needsObservation || unproven ? 'A recorded request still needs verification. No transaction is repeated.' : 'Simulated or reviewed only: no wallet request was made, so nothing was sent.';
  } else if (run.status === 'DESTINATION_OBSERVED' && !run.attentionRequired) {
    // BUILD-FLOFI-EXECUTION-UX-RELIABILITY-001 (EXEC-02): a bridge records DESTINATION_OBSERVED only once its fill is verified on the destination
    // chain; finality and the definitive reconciliation are still pending (never "completed", nothing to sign again).
    status = 'In progress'; message = 'Delivered on the destination network. Final confirmation is pending; the status updates on its own.';
  } else if (['RESERVED', 'SUBMITTING', 'PENDING', 'HASH', 'SOURCE_SUBMITTED', 'SOURCE_CONFIRMED', 'IN_FLIGHT', 'DESTINATION_OBSERVED', 'SIGNED', 'POSTING', 'POSTED', 'OPEN', 'SETTLING', 'FULFILLED', 'PARTIALLY_FILLED', 'PAYMENT_PENDING', 'PAYMENT_SETTLED'].includes(run.status)) {
    status = 'In progress'; message = 'The recorded execution is still awaiting its final outcome.';
  } else if (run.status === 'CONFIRMED') {
    status = 'Needs attention'; message = 'A transaction is confirmed. Full workflow completion has not been established by this summary.';
  }
  // Issue #149: the run's recorded attempts, when read, decide what was sent and what landed (never the summary status alone).
  const landed = landedAttempts(run.attempts);
  if (run.attempts?.length) {
    const lifecycle = canonicalRunLifecycle(run), summary = { status, message };
    if (!progress) {
      ({ status, message } = fromLifecycle(lifecycle, landed, run, summary));
      // BUILD-FLOFI-E2E-RELIABILITY-001 (workflow review): a "not submitted" that only the latest attempt proves (the run still reads SIMULATED
      // or AUTHORIZED) takes that attempt's wording — an expired or refused request is never called a wallet decline.
      const latest = run.attempts.at(-1)?.state;
      if (status === 'Transaction not submitted' && !NOT_SUBMITTED_RUN.includes(run.status) && latest) {
        const wording = notSubmittedWording(latest, message);
        notSubmittedChip = wording.chip;
        if (summary.status !== status) message = wording.message;
      }
    }
    // A saved run's projected progress keeps its own truth, except where the attempts prove more: never "Not started" once something was
    // asked or landed, and a run whose only landed request is an approval is not still "in progress" when nothing else is pending.
    else if (status === 'Not started' && lifecycle.status !== 'NOT_STARTED') ({ status, message } = fromLifecycle(lifecycle, landed, run, summary));
    else if (status === 'In progress' && landed.approvalOnly && lifecycle.status === 'CONFIRMED_ONCHAIN') { status = 'Partially completed'; message = APPROVAL_ONLY; }
  } else if (run.attemptsUnavailable && status === 'Not started') {
    // The summary looks not started, but the attempts that would prove it could not be read: fail closed, never "nothing was sent".
    status = 'Unresolved'; message = 'The recorded requests of this run could not be read, so FloFi does not claim that nothing was sent. Refresh history to check again.';
  } else if (run.attemptsUnavailable && status === 'Transaction not submitted') {
    // The latest request was declined or not submitted, but whether an earlier one (a token approval) landed could not be read (follow-up review).
    status = 'Unresolved'; message = 'The latest request was not submitted, but the earlier requests of this run could not be read, so an earlier confirmed action (such as a token approval) cannot be ruled out. Refresh history to check again.';
  }
  if (!run.needsObservation && !unproven) {
    if (status === 'Transaction not submitted' && (notSubmittedChip === 'The request expired without executing' ||
      run.status === 'NOT_EXECUTED' && /_TRANSACTION_EXPIRED_NOT_EXECUTED$/.test(run.errorCode ?? ''))) status = 'Expired';
    if (status === 'Transaction not submitted' && notSubmittedChip === 'The request was cancelled') status = 'Canceled';
    if (run.status === 'REFUNDED' && (run.flow === 'crosschain-universal' || run.flow.startsWith('crosschain-router'))) { status = 'Refunded'; message = run.flow === 'crosschain-universal' ? REFUND_CONFIRMED_MESSAGE : REFUND_RECORDED_MESSAGE; }
    if (run.status === 'REVERTED' && status !== 'Partially completed' && canonicalRunLifecycle(run).status === 'REVERTED') status = 'Failed';
  }
  if (run.flow === 'crosschain-universal') {
    if (run.needsObservation && (run.status === 'RECOVERY_REQUIRED' || run.attentionRequired)) status = 'Needs attention';
    const refund = run.needsObservation && refundObservationMessage(run.errorCode);
    if (run.needsObservation && run.errorCode === 'UNIVERSAL_PROVIDER_PROCESSING') {
      status = 'In progress';
      message = 'Provider processing';
    } else if (refund) {
      status = run.errorCode === 'UNIVERSAL_PROVIDER_REPORTED_FAILURE_NO_AUTOMATIC_REFUND' ? 'Needs attention' : 'In progress';
      message = progress?.message ?? refund;
    }
    else if (run.needsObservation && ['UNIVERSAL_DELIVERY_NOT_INDEPENDENTLY_VERIFIABLE', 'UNIVERSAL_DELIVERY_ORDER_NOT_BOUND'].includes(run.errorCode ?? ''))
      message = 'Provider reports delivery · awaiting independent verification';
    // P01: before a destination is on record this code is the reported delivery waiting for its network's finality (the record's phase says which).
    else if (run.needsObservation && run.errorCode === 'UNIVERSAL_AWAITING_FINALITY' && ['SOURCE_CONFIRMED', 'IN_FLIGHT'].includes(run.status)) {
      status = 'In progress';
      message = REPORTED_DELIVERY_FINALITY_MESSAGE;
    }
    // BTC-NATIVE-001: a verified Bitcoin payment that is not final yet is "awaiting network confirmations", never completed.
    else if (run.needsObservation && run.errorCode === 'UNIVERSAL_BITCOIN_AWAITING_CONFIRMATIONS') {
      status = 'In progress';
      message = 'Awaiting Bitcoin network confirmations';
    }
  }
  // BUILD-FLOFI-EXECUTION-RECONCILIATION-002: a durable run whose transaction reverted (proven by its receipt: canonical REVERTED, final) and that
  // nothing observes or flags has ended: there is nothing left to sign, check or recover, so it keeps its "Failed" status, message and landed
  // facts (an earlier approval and its cost stay listed) but is not an item that needs the owner. A reverted main action after a confirmed
  // approval is such a failure (`canonical-execution-status.ts`), never a partial completion of that action.
  const terminalFailure = !progress && status === 'Failed' && !run.needsObservation && !run.attentionRequired && !unproven
    && (({ status: s, final }) => final && s === 'REVERTED')(canonicalRunLifecycle(run));
  const attention: string[] = [];
  if (status === 'Unresolved') attention.push('Execution status unresolved');
  else if (status === 'Partially completed' || status === 'Failed' && !terminalFailure) attention.push('Review the incomplete action');
  // BUILD-FLOFI-LIQUIDITY-EXECUTION-UX-FIX-001 (EXEC-01): a request stopped because its Review expired before the wallet was asked is never
  // presented as declined by the owner; "declined" stays for real wallet declines.
  else if (status === 'Transaction not submitted') attention.push(progress?.steps.some(step => step.operations.some(op => op.state === 'not-submitted' && !op.hash
    && /_REVIEW_EXPIRED$/.test(op.reason ?? ''))) ? 'The Review expired before the wallet request'
    // KAN-158: signed and not sent by FloFi, or never asked: the owner declined nothing.
    : progress?.steps.some(step => step.operations.some(op => op.state === 'not-submitted' && !op.hash && !/_(?:REJECTED|WALLET_REQUEST_REFUSED)$/.test(op.reason ?? '') && progress.evidence?.operations[op.id]?.failure !== 'declined')) ? 'The request was not submitted'
    : progress ? 'Wallet confirmation was declined' : notSubmittedChip);
  else if (status === 'Needs attention') attention.push(message);
  // P01: the network's own finality is waited for and read by itself: nothing is asked of the person, so nothing is marked for them.
  // A check the worker gave up on is flagged on the run (`attentionRequired`), and that is never hidden.
  const settling = status === 'In progress' && run.errorCode === 'UNIVERSAL_AWAITING_FINALITY' && !run.attentionRequired;
  if (run.needsObservation && !settling) attention.push('Awaiting an execution status check');
  // BUILD-FLOFI-CHAT-E2E-FIX-002: a run that never made a wallet request has nothing to attend to on chain: its recorded issue (an expired quote,
  // a refused simulation) explains why it did not start, and is never presented as a pending execution that needs attention.
  if (status === 'Not started') { if (run.errorCode || run.attentionRequired) message = 'The simulation or Review recorded an issue before any wallet request, so nothing was sent.'; }
  // KAN-31 (FIX-02): a cancelled or expired request's code is why it ended (a stale quote, an expired transaction), not an issue to review: it is
  // never filed under "Needs attention" behind a neutral badge. Both are set above only when nothing needs observation and nothing landed.
  else if (status === 'Canceled' || status === 'Expired' || terminalFailure || settling) { /* its own status says it all */ }
  else {
    if (run.attentionRequired && !attention.length) attention.push('This execution record needs attention');
    if (run.errorCode && !attention.length && (status !== 'Completed' || settledIssueCode(run.errorCode))) attention.push('A recorded issue needs review');
  }
  attention.push(...(progress?.evidence?.attention ?? []));
  return { run, title, status, message, attention: [...new Set(attention)],
    landed: status === 'Completed' || status === 'Completed with attention' ? null : landed.label,
    networks: progress ? [...new Set(progress.steps.flatMap(step => step.operations.map(operation => operation.chain)).filter(Boolean))].map(shellChainLabel) : [],
    completed: progress?.planUnavailable ? null : progress?.completed ?? null, total: progress?.planUnavailable ? null : progress?.steps.length ?? null,
    recovered: Object.values(progress?.stepEvidence ?? {}).some(step => step.recovered),
    reconciled: progress ? Object.values(progress.stepEvidence ?? {}).some(step => step.reconciled) : run.status === 'RECONCILED', current, progress };
}

/**
 * `workflow` (P0 hotfix, execution continuity): the whole workflow's "X of N steps completed" (`domain/workflow-progress.ts`), so the current run of
 * a step-by-step workflow reads the same count in the Dashboard as in Execute and the FloFi Assistant (its own run covers one step of N).
 */
export function currentDashboardRun(title: string, progress: ExecutionLifecycle, recovery?: Pick<ExecutionRecovery, 'contextIssue' | 'action'>,
  workflow?: { readonly completed: number; readonly total: number } | null): DashboardRunView | null {
  const owner = progress.evidence?.wallet;
  if (!progress.started || !dashboardRunId(progress.runKey) || !owner) return null;
  const run: DashboardRun = { runId: progress.runKey, workflowId: '', flow: 'current', status: progress.state,
    provenance: progress.local ? 'LOCAL' : '', ownerAccount: owner, errorCode: null, needsObservation: false,
    attentionRequired: false, hasEvidence: Boolean(progress.evidence && (progress.evidence.details.some(item => item.label === 'Evidence bundle') ||
      Object.values(progress.evidence.operations).some(op => op.identifiers.length > 0 || op.values.length > 0))), createdAt: null, updatedAt: null };
  const view = projectDashboardRun(run, progress, title, true);
  if (workflow && workflow.total > 0 && !progress.planUnavailable) { view.completed = workflow.completed; view.total = workflow.total; }
  if (recovery?.contextIssue) view.attention.push(recovery.contextIssue);
  if (recovery?.action && progress.state !== 'complete') view.attention.push('Check execution status in the Editor\'s execution view');
  return view;
}

export function dashboardRunIndex(account: string | null, runs: readonly DashboardRun[], current: DashboardRunView | null): DashboardRunView[] {
  if (!account) return [];
  const ownedCurrent = current && sameOwner(current.run.ownerAccount, account) ? current : null;
  return [...(ownedCurrent ? [ownedCurrent] : []), ...runs.filter(run => sameOwner(run.ownerAccount, account) && run.runId !== ownedCurrent?.run.runId).map(run => projectDashboardRun(run))];
}
