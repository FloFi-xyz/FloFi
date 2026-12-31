// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-UNIVERSAL-CHANNELS-001: one conversational lifecycle vocabulary for every external surface (ChatGPT / Claude over MCP,
 * Telegram), derived ONLY from FloFi's authoritative state: the deterministic composition/review, the durable approval handoff and the
 * durable run records (`domain/canonical-execution-status.ts`). Nothing here reads a model's words, a provider's "success" or a client's
 * claim, and nothing here authorizes anything.
 *
 *   DRAFT_CREATED                the engine composed a canonical workflow (no blocker found by the deterministic review)
 *   MISSING_INFORMATION          the request lacks a required field (amount, asset, network, recipient…): ask the person, never guess
 *   VALIDATION_REQUIRED          the workflow is not valid/executable as written (an invalid value, a BLOCK finding, a changed hash)
 *   SIMULATION_COMPLETED         a read-only simulation preview answered (never authorization, never execution)
 *   REVIEW_REQUIRED              composed and reviewed without blockers: ready for the owner's approval request
 *   AWAITING_WALLET_CONNECTION   an approval request exists; the owner has not opened it / proven a wallet yet
 *   AWAITING_SIGNATURE           the owner proved a wallet and loaded the proposal; their wallet decision is pending
 *   SUBMITTED                    a submission is recorded; its transaction hash is not known yet
 *   PENDING_CONFIRMATION         a hash is known or a step landed; the outcome is not reconciled yet
 *   PARTIALLY_EXECUTED           earlier steps reconciled and stay done, or were sent and are still checked; a later step did not complete
 *   CONFIRMED                    the outcome is reconciled (the only "completed" state)
 *   REFUNDED                     a refund of the operation was verified on chain (final)
 *   FAILED                       the action failed or reverted (final)
 *   CANCELLED                    cancelled, withdrawn, replaced by a newer request, or the wallet request was rejected
 *   EXPIRED                      the request or its quote expired, or is no longer reproducible: a fresh review is required
 *   NEEDS_ATTENTION              something may have been sent and is not proven either way, or a run stopped: never "not run", never "done"
 *   STATUS_UNKNOWN               FloFi could not read the status now, or the owner has not shared it: never "nothing happened"
 *
 * `final` means nothing changes without a new action by the person. Only CONFIRMED is ever reported as completion.
 */
import { canonicalRunLifecycle, WORKFLOW_REVIEW_CODE, type CanonicalExecutionStatus, type CanonicalLifecycle } from '../domain/canonical-execution-status.ts';
import { isPaidByAnotherTransaction, mayHavePaid } from '../domain/bitcoin-transfer-status.ts';
import { bridgeObservationPhase } from '../domain/execution-phase.ts';
import { BATCH_PAYMENT_MAX_RECIPIENTS, BATCH_PAYMENT_MIN_RECIPIENTS } from '@defi-workflow-engine/workflow-contracts';
import { MAX_WORKFLOW_STEPS } from '../engine/strategy-spec';
import { CIRCLE_LEFT_OUT, circleLeftOutReason } from '../domain/token-fee.ts';

export const CONVERSATION_STATES = Object.freeze(['DRAFT_CREATED', 'MISSING_INFORMATION', 'VALIDATION_REQUIRED', 'SIMULATION_COMPLETED', 'REVIEW_REQUIRED',
  'AWAITING_WALLET_CONNECTION', 'AWAITING_SIGNATURE', 'SUBMITTED', 'PENDING_CONFIRMATION', 'PARTIALLY_EXECUTED', 'CONFIRMED', 'FAILED', 'CANCELLED', 'EXPIRED',
  'NEEDS_ATTENTION', 'STATUS_UNKNOWN', 'REFUNDED'] as const);
export type ConversationStateName = (typeof CONVERSATION_STATES)[number];
/** What the person (or the assistant on their behalf) can do next; never an action FloFi or a model performs for them. */
export type NextStep = 'PROVIDE_DETAILS' | 'FIX_REQUEST' | 'REVIEW_OR_SIMULATE' | 'REQUEST_APPROVAL' | 'OPEN_SIGNING_LINK' | 'CONFIRM_IN_WALLET' | 'WAIT_AND_CHECK_STATUS'
  | 'OWNER_DECIDES_IN_SIGNING_PAGE' | 'NEW_REQUEST' | 'NONE';
export type ConversationState = { readonly state: ConversationStateName; readonly final: boolean; readonly completed: boolean; readonly nextStep: NextStep;
  /** A closed reason qualifying the state (e.g. SUPERSEDED, NOT_SHARED, SIGNATURE_REJECTED); never free text. */
  readonly reason: string | null };

const FINAL: ReadonlySet<ConversationStateName> = new Set(['CONFIRMED', 'FAILED', 'CANCELLED', 'EXPIRED', 'REFUNDED']);
const NEXT: Readonly<Record<ConversationStateName, NextStep>> = Object.freeze({
  DRAFT_CREATED: 'REVIEW_OR_SIMULATE', MISSING_INFORMATION: 'PROVIDE_DETAILS', VALIDATION_REQUIRED: 'FIX_REQUEST', SIMULATION_COMPLETED: 'REQUEST_APPROVAL',
  REVIEW_REQUIRED: 'REQUEST_APPROVAL', AWAITING_WALLET_CONNECTION: 'OPEN_SIGNING_LINK', AWAITING_SIGNATURE: 'CONFIRM_IN_WALLET', SUBMITTED: 'WAIT_AND_CHECK_STATUS',
  PENDING_CONFIRMATION: 'WAIT_AND_CHECK_STATUS', PARTIALLY_EXECUTED: 'OWNER_DECIDES_IN_SIGNING_PAGE', CONFIRMED: 'NONE', FAILED: 'NEW_REQUEST',
  CANCELLED: 'NEW_REQUEST', EXPIRED: 'NEW_REQUEST', NEEDS_ATTENTION: 'OWNER_DECIDES_IN_SIGNING_PAGE', STATUS_UNKNOWN: 'WAIT_AND_CHECK_STATUS', REFUNDED: 'NONE' });
export function conversationState(state: ConversationStateName, reason: string | null = null, overrides: { readonly final?: boolean; readonly nextStep?: NextStep } = {}): ConversationState {
  return Object.freeze({ state, final: overrides.final ?? FINAL.has(state), completed: state === 'CONFIRMED', nextStep: overrides.nextStep ?? NEXT[state], reason });
}

/** A schema issue whose rule says a field is absent: the person must supply it (FloFi never invents amounts, assets or recipients). */
const MISSING_RULES = new Set(['required', 'missing', 'minItems']);
export type ValidationFacts = { readonly valid: boolean; readonly issues?: readonly { readonly rule: string }[]; readonly reviewSummary?: { readonly block: number } };
/** The state of a deterministic validation result. */
export function validationState(result: ValidationFacts): ConversationState {
  if (result.valid) return (result.reviewSummary?.block ?? 0) > 0 ? conversationState('VALIDATION_REQUIRED', 'REVIEW_BLOCKERS') : conversationState('REVIEW_REQUIRED');
  return (result.issues ?? []).some(issue => MISSING_RULES.has(issue.rule)) ? conversationState('MISSING_INFORMATION') : conversationState('VALIDATION_REQUIRED');
}
/** The state after composition or review: blockers from the deterministic review keep the request in VALIDATION_REQUIRED. */
export function authoringState(kind: 'COMPOSED' | 'REVIEWED', blockers: number): ConversationState {
  if (blockers > 0) return conversationState('VALIDATION_REQUIRED', 'REVIEW_BLOCKERS');
  return kind === 'COMPOSED' ? conversationState('DRAFT_CREATED') : conversationState('REVIEW_REQUIRED');
}
export const simulationState = (): ConversationState => conversationState('SIMULATION_COMPLETED');

/** The canonical lifecycle of one durable run, in the conversational vocabulary. `reconciled` is the approval read's strict evidence check. */
export function executionState(lifecycle: CanonicalLifecycle, options: { readonly reconciled?: boolean } = {}): ConversationState {
  const byStatus: Readonly<Record<CanonicalExecutionStatus, () => ConversationState>> = {
    NOT_STARTED: () => conversationState('AWAITING_SIGNATURE'),
    AUTHORIZATION_PENDING: () => conversationState('AWAITING_SIGNATURE'),
    REJECTED: () => conversationState('CANCELLED', 'SIGNATURE_REJECTED_OR_NOT_SUBMITTED'),
    SUBMITTED: () => conversationState('SUBMITTED'),
    HASH_KNOWN: () => conversationState('PENDING_CONFIRMATION'),
    CONFIRMED_ONCHAIN: () => conversationState('PENDING_CONFIRMATION', 'NOT_RECONCILED_YET'),
    SETTLEMENT_PENDING: () => conversationState('PENDING_CONFIRMATION', 'DESTINATION_SETTLEMENT_PENDING'),
    // Completion needs the evidence check where the caller has one: a reconciled label without it is still pending.
    RECONCILED: () => options.reconciled === false ? conversationState('PENDING_CONFIRMATION', 'NOT_RECONCILED_YET') : conversationState('CONFIRMED'),
    // Reconciled with a recorded attention item: the strict evidence check (no error code) may never pass, so it is never left "pending".
    RECONCILED_WITH_ATTENTION: () => options.reconciled === false ? conversationState('NEEDS_ATTENTION', 'RECONCILED_WITH_ATTENTION')
      : conversationState('CONFIRMED', 'RECONCILED_WITH_ATTENTION'),
    PARTIALLY_COMPLETED: () => conversationState('PARTIALLY_EXECUTED', null, { final: lifecycle.final }),
    REFUNDED: () => conversationState('REFUNDED'),
    REVERTED: () => conversationState('FAILED', 'REVERTED'),
    FAILED: () => conversationState('FAILED'),
    INCONCLUSIVE: () => conversationState('NEEDS_ATTENTION', 'OUTCOME_NOT_PROVEN'),
    INTERVENTION_REQUIRED: () => conversationState('NEEDS_ATTENTION', 'INTERVENTION_REQUIRED'),
  };
  return byStatus[lifecycle.status]();
}

export type ApprovalRunFacts = { readonly status: string; readonly reconciled: boolean; readonly errorCode?: string | null; readonly evidenceOutcome?: string | null;
  readonly updatedAt?: string; readonly terminal?: boolean; readonly landed?: string | null; readonly refundVerified?: true;
  /** FloFi still observes the run (`sharedRunsRead`): a final-looking outcome is not final yet. */
  readonly observing?: boolean;
  /** A run's own canonical lifecycle when its reader computed it from the full facts (Pix); otherwise it is derived from the summary. */
  readonly lifecycle?: CanonicalLifecycle };
export type WorkflowRunFacts = { readonly state: string; readonly nextAction: string; readonly halted: 'PARTIAL' | 'NOTHING_SENT' | 'STOPPED' | null; readonly resumable: boolean;
  readonly code?: string | null;
  readonly stepsVisible?: boolean;
  readonly currentStep?: number; readonly steps?: readonly { readonly index?: number; readonly state: string; readonly code?: string | null }[];
  readonly groups?: readonly { readonly state: string; readonly steps: readonly [number, number]; readonly code?: string | null; readonly mayHaveExecuted?: true;
    readonly upgradesAddress?: true }[] };
/** A wallet batch handed to the owner's wallet that FloFi never heard back about: it may have executed (`workflow-runs/state-machine.ts`). */
const BATCH_OUTCOME_UNKNOWN = 'WALLET_BATCH_OUTCOME_UNKNOWN';
/**
 * What is in flight in a RUNNING multi-step run once the owner has nothing to sign (`WAITING_FOR_RECONCILIATION` is the view's fallback, not proof
 * of a submission): the current group's and step's own records decide; a step loaded for the owner but not proven submitted is UNKNOWN.
 */
function inFlightState(run: WorkflowRunFacts): ConversationState {
  const current = run.currentStep ?? -1;
  const step = (run.steps ?? []).find((s, i) => (s.index ?? i) === current);
  const group = (run.groups ?? []).find(g => g.steps[0] <= current && current <= g.steps[1]);
  if (group?.state === 'UNCERTAIN' || step?.state === 'UNCERTAIN') return conversationState('NEEDS_ATTENTION', 'OUTCOME_NOT_PROVEN');
  if (group?.state === 'SUBMITTED') return conversationState('PENDING_CONFIRMATION');
  if (group?.state === 'AUTHORIZED') return conversationState('SUBMITTED', 'GROUP_AUTHORIZED');
  // Done, and a bridge before it still settles (its owner may not share more than that).
  if (step?.state === 'RECONCILED') return conversationState('PENDING_CONFIRMATION');
  return conversationState('STATUS_UNKNOWN', 'STEP_IN_SIGNING_FLOW');
}
export type ApprovalFacts = { readonly status: string; readonly runs?: readonly ApprovalRunFacts[]; readonly runsVisible?: boolean; readonly runsComplete?: boolean;
  readonly runsTruncated?: boolean; readonly workflowRun?: WorkflowRunFacts | null; readonly executionPlan?: string; readonly claimed?: boolean;
  /** A one-step run's state withheld because its owner did not share status (`approvalProgress`): read exactly as an unshared one-step proposal. */
  readonly statusHidden?: boolean };

/**
 * MASTER-003 (P08): what became of a Circle-paid operation the network left out of its time window, as a code `userFacingError` words. Its group keeps it after
 * End. Null when there is none, or its owner does not share status.
 */
export function leftOutReason(run: Pick<WorkflowRunFacts, 'code' | 'groups' | 'stepsVisible'>): string | null {
  if (run.stepsVisible === false) return null;
  for (const g of run.groups ?? []) { const reason = circleLeftOutReason(g.code, g.upgradesAddress === true); if (reason) return reason; }
  return circleLeftOutReason(run.code, false);
}
/** A multi-step workflow run (`workflow-runs/service.ts` RunView) in the conversational vocabulary. */
export function workflowRunState(run: WorkflowRunFacts): ConversationState {
  const reconciledSteps = (run.steps ?? []).some(step => step.state === 'RECONCILED');
  if (run.stepsVisible !== false && run.code === 'BRIDGE_REFUNDED' && run.state === 'FAILED' && !reconciledSteps) return conversationState('REFUNDED', 'BRIDGE_REFUNDED');
  // An ended or stopped run that handed a batch to the wallet and never heard back: it may have executed — never "cancelled" or "not run".
  // MASTER-002 (P04): after End rewrites the codes, a Solana request that may have run is known only by the group's own record, as the channels read it.
  if (run.state !== 'COMPLETED' && ((run.groups ?? []).some(g => g.code === BATCH_OUTCOME_UNKNOWN || g.mayHaveExecuted === true) || (run.steps ?? []).some(s => s.code === BATCH_OUTCOME_UNKNOWN)))
    return conversationState('NEEDS_ATTENTION', 'BATCH_OUTCOME_UNKNOWN', { final: false, nextStep: 'OWNER_DECIDES_IN_SIGNING_PAGE' });
  // The same rule as the channels' workflow observation: only while the run waits on the current step's reconciliation, never for a partly executed batch.
  const partlyExecuted = [run, ...run.groups ?? [], ...run.steps ?? []].some(item => item.code === 'WALLET_BATCH_PARTIALLY_EXECUTED');
  if (run.stepsVisible !== false && (run.state === 'ATTENTION' || run.state === 'RUNNING') && run.nextAction === 'WAITING_FOR_RECONCILIATION' && !partlyExecuted) {
    const step = run.steps?.find((value, index) => (value.index ?? index) === run.currentStep);
    const code = step?.state === 'UNCERTAIN' ? step.code : null;
    if (code && bridgeObservationPhase(code)) return conversationState('PENDING_CONFIRMATION', code);
    // BUILD-FLOFI-WORKFLOW-FAST-CONTINUATION-001: nothing is left to sign now, and a bridge the run went past still settles.
    const open = (run.steps ?? []).filter((value, index) => (value.index ?? index) < (run.currentStep ?? 0) && value.state === 'UNCERTAIN'), passed = open.find(value => !bridgeObservationPhase(value.code)) ?? open[0];
    if (passed && step && ['RECONCILED', 'PENDING', 'READY', 'DELEGATED'].includes(String(step.state)) && !(run.groups ?? []).some(g => g.steps[0] <= (run.currentStep ?? 0) && (run.currentStep ?? 0) <= g.steps[1] && ['AUTHORIZED', 'SUBMITTED', 'UNCERTAIN'].includes(g.state)))
      return bridgeObservationPhase(passed.code) ? conversationState('PENDING_CONFIRMATION', passed.code) : conversationState(run.state === 'ATTENTION' ? 'NEEDS_ATTENTION' : 'PENDING_CONFIRMATION', 'OUTCOME_NOT_PROVEN');
  }
  // MASTER-003 (P08): an operation the network left out names itself in every stopped or ended state, never only that the run failed or stopped.
  const leftOut = leftOutReason(run), failedBridge = run.stepsVisible === false ? undefined : run.steps?.find((step, index) => (step.index ?? index) < (run.currentStep ?? 0) && step.state === 'FAILED');
  switch (run.state) {
    case 'COMPLETED': return conversationState('CONFIRMED');
    // A bridge that failed after the run went past it stopped the run, and its owner ended it: what became of the bridge is the result.
    case 'CANCELLED': if (!reconciledSteps && !leftOut && failedBridge) return failedBridge.code === 'BRIDGE_REFUNDED' ? conversationState('REFUNDED', 'BRIDGE_REFUNDED') : conversationState('FAILED');
      return reconciledSteps ? conversationState('PARTIALLY_EXECUTED', leftOut ?? 'CANCELLED_AFTER_PARTIAL', { final: true }) : conversationState('CANCELLED');
    case 'EXPIRED': return reconciledSteps ? conversationState('PARTIALLY_EXECUTED', 'EXPIRED_AFTER_PARTIAL', { final: true }) : conversationState('EXPIRED');
    case 'FAILED': return reconciledSteps ? conversationState('PARTIALLY_EXECUTED', leftOut ?? 'FAILED_AFTER_PARTIAL', { final: true }) : conversationState('FAILED', leftOut);
    case 'ATTENTION': return conversationState('NEEDS_ATTENTION', 'INTERVENTION_REQUIRED');
    case 'HALTED':
      if (run.halted === 'PARTIAL') return conversationState('PARTIALLY_EXECUTED', run.resumable ? 'RESUMABLE' : leftOut ?? 'HALTED', { final: !run.resumable && !(run.steps ?? []).some(s => s.state === 'UNCERTAIN') });
      // Nothing sent is proven: the owner may resume or leave it. Otherwise neither progress nor "nothing sent" is claimed.
      return conversationState('NEEDS_ATTENTION', run.halted === 'NOTHING_SENT' ? 'HALTED_NOTHING_SENT' : 'HALTED');
    case 'PENDING': return conversationState('AWAITING_SIGNATURE', 'OWNER_CHOOSES_MODE');
    case 'RUNNING':
      if (run.nextAction === 'OWNER_DECIDES') return conversationState('NEEDS_ATTENTION', 'OWNER_DECIDES');
      // The wallet already returned a batch id: it may have executed; the owner reopens FloFi so the wallet reports it. Never "sign again".
      if (run.nextAction === 'OWNER_CONFIRMS_BATCH') return conversationState('SUBMITTED', 'WALLET_BATCH_REPORT_PENDING', { nextStep: 'OPEN_SIGNING_LINK' });
      if (run.nextAction === 'OWNER_SIGNS_STEP' || run.nextAction === 'OWNER_SIGNS_GROUP')
        return reconciledSteps ? conversationState('AWAITING_SIGNATURE', 'NEXT_STEP') : conversationState('AWAITING_SIGNATURE');
      return inFlightState(run);
    default: return conversationState('STATUS_UNKNOWN', 'UNRECOGNIZED_RUN_STATE');
  }
}

/**
 * An approval request (durable handoff) and, when the owner shares them, the runs started from it. Runs are authoritative over the
 * handoff once they exist; a run read that failed, or runs the owner did not share, are STATUS_UNKNOWN, never "not started".
 */
export function approvalState(approval: ApprovalFacts): ConversationState {
  // A multi-step workflow's run starts when the owner claims it and can sign steps while the handoff still reads CLAIMED (or, after the claim
  // window, EXPIRED/REVOKED): once a run exists it decides, whatever the handoff says.
  if (approval.workflowRun) return workflowRunState(approval.workflowRun);
  if (approval.statusHidden === true && approval.status !== 'PENDING') return conversationState('STATUS_UNKNOWN', 'NOT_SHARED');
  // A claimed multi-step proposal whose run was not read here may have signed steps: never "awaiting", "expired" or "cancelled".
  if (approval.executionPlan === 'SEQUENTIAL' && approval.status !== 'PENDING' && approval.claimed !== false) return conversationState('STATUS_UNKNOWN', 'WORKFLOW_RUN_NOT_READ');
  switch (approval.status) {
    case 'PENDING': return conversationState('AWAITING_WALLET_CONNECTION');
    case 'CLAIMED': return conversationState('AWAITING_SIGNATURE', 'WALLET_PROVEN');
    case 'EXPIRED': return conversationState('EXPIRED');
    case 'STALE': return conversationState('EXPIRED', 'NO_LONGER_REPRODUCIBLE');
    case 'REVOKED': return conversationState('CANCELLED', 'WITHDRAWN');
    case 'SUPERSEDED': return conversationState('CANCELLED', 'SUPERSEDED');
    case 'APPLIED': break;
    default: return conversationState('STATUS_UNKNOWN', 'UNRECOGNIZED_APPROVAL_STATE');
  }
  if (approval.runsComplete === false) return conversationState('STATUS_UNKNOWN', 'RUNS_READ_FAILED');
  if (approval.runsVisible === false) return conversationState('STATUS_UNKNOWN', 'NOT_SHARED');
  const runs = approval.runs ?? [];
  // Only the wallet's most recent runs were examined: a run of this approval may be among older ones.
  if (!runs.length && approval.runsTruncated) return conversationState('STATUS_UNKNOWN', 'RUNS_TRUNCATED');
  if (!runs.length) return conversationState('AWAITING_SIGNATURE', 'IN_SIGNING_PAGE');
  // Every run bound to the approval counts (an earlier reconciled run is never hidden by a later declined one). Anything not settled decides
  // first, then any confirmed run, then any partial one; "cancelled" only when every run was declined.
  const states = [...runs].sort((a, b) => (b.updatedAt ?? '').localeCompare(a.updatedAt ?? '')).map(runState);
  // BUILD-BITCOIN-WALLET-005 (P06): the version that lost says nothing final while the one that takes its place is still confirming.
  const versions = runs.some(run => run.errorCode === 'BITCOIN_TRANSFER_PAID_BY_OTHER_VERSION'), confirming = versions ? states.find(s => s.state === 'PENDING_CONFIRMATION' || s.state === 'SUBMITTED') : undefined;
  return confirming ?? states.find(s => s.state === 'NEEDS_ATTENTION' || s.state === 'STATUS_UNKNOWN') ?? states.find(s => !s.final)
    ?? states.find(s => s.state === 'CONFIRMED') ?? states.find(s => s.state === 'PARTIALLY_EXECUTED') ?? states[0]!;
}
/**
 * One run of a single-flow approval. Its summary carries no attempts: a run that still reads as not started or awaiting the wallet may already
 * have a request in flight (UNKNOWN), a declined or failed run with an earlier action confirmed onchain (`landed`) is never "cancelled", and a
 * final outcome that FloFi still observes (`terminal` false) is not final yet.
 */
function runState(run: ApprovalRunFacts): ConversationState {
  // BUILD-BITCOIN-WALLET-005 (P06): not executed because another transaction already paid its recipients (all of them, or another amount). Never "cancelled, ask again".
  if (mayHavePaid(run.errorCode)) return conversationState('NEEDS_ATTENTION', isPaidByAnotherTransaction(run.errorCode) ? 'PAID_BY_OTHER_TRANSACTION' : 'RECIPIENT_PAID_DIFFERENTLY', { final: true, nextStep: 'NONE' });
  if (run.status === 'REFUNDED' && !run.refundVerified && run.lifecycle?.status !== 'REFUNDED') return run.observing
    ? conversationState('PENDING_CONFIRMATION', 'UNIVERSAL_REFUND_NOT_OBSERVED')
    : conversationState('NEEDS_ATTENTION', 'REFUND_VERIFICATION_PENDING', { nextStep: 'WAIT_AND_CHECK_STATUS' });
  const lifecycle = run.lifecycle ?? canonicalRunLifecycle({ status: run.status, errorCode: run.errorCode ?? null, hasEvidence: run.evidenceOutcome != null,
    needsObservation: run.observing === true });
  if (run.observing && lifecycle.status === 'SETTLEMENT_PENDING' && bridgeObservationPhase(run.errorCode))
    return conversationState('PENDING_CONFIRMATION', run.errorCode);
  if (!run.lifecycle && (lifecycle.status === 'NOT_STARTED' || lifecycle.status === 'AUTHORIZATION_PENDING')) return conversationState('STATUS_UNKNOWN', 'READ_EXECUTION_STATUS');
  // BUILD-FLOFI-EXECUTION-RECONCILIATION-002 (developers review): the canonical lifecycle no longer counts a workflow review-required code as an
  // issue of a settled run, but this approval read's strict evidence check (no error code) still fails on it and never will pass: keep the
  // reconciled-with-attention reading here so such a run is never left "not reconciled yet" forever (partner-visible reads are unchanged).
  const strictReviewCode = !run.lifecycle && lifecycle.status === 'RECONCILED' && run.reconciled === false && typeof run.errorCode === 'string'
    && WORKFLOW_REVIEW_CODE.test(run.errorCode);
  const state = executionState(strictReviewCode ? { ...lifecycle, status: 'RECONCILED_WITH_ATTENTION' } : lifecycle, { reconciled: run.reconciled });
  if (run.landed && (state.state === 'CANCELLED' || state.state === 'FAILED')) return conversationState('NEEDS_ATTENTION', 'EARLIER_ACTION_CONFIRMED');
  // Still observed (the generic reader's flag), or a reader-computed lifecycle that is not final while its run reads final: not final yet.
  if (run.observing === true && state.final && !state.completed) return conversationState('STATUS_UNKNOWN', 'OBSERVATION_PENDING');
  return state;
}

// ── Plain-language explanations of refusals ────────────────────────────────────────────────────────────────────────────────────
export type MessageLanguage = 'EN' | 'PT';
type Plain = { readonly EN: string; readonly PT: string };
/** MASTER-003 (P08): `CIRCLE_LEFT_OUT` in Portuguese (`i18n/pt-gas-circle.ts`, which this module does not import), by the same codes. */
const CIRCLE_LEFT_OUT_PT: Readonly<Record<string, string>> = {
  CIRCLE_OPERATION_NOT_INCLUDED: 'A rede não incluiu este pedido antes de o prazo dele acabar, então as etapas dele não foram executadas e não podem mais ser. Se a rede ainda o incluir, a taxa de rede dele é cobrada em USDC.',
  CIRCLE_OPERATION_NOT_INCLUDED_UPGRADE: 'A rede não incluiu este pedido antes de o prazo dele acabar, então as etapas dele não foram executadas e não podem mais ser. Se a rede ainda o incluir, o seu endereço é atualizado e a taxa de rede é cobrada em USDC.',
  CIRCLE_OPERATION_INCLUDED_LATE: 'A rede só incluiu este pedido depois de o prazo dele acabar, então as etapas dele não foram executadas e não podem mais ser. A taxa de rede dele foi cobrada em USDC.',
  CIRCLE_OPERATION_INCLUDED_LATE_UPGRADE: 'A rede só incluiu este pedido depois de o prazo dele acabar, então as etapas dele não foram executadas e não podem mais ser. O seu endereço foi atualizado e a taxa de rede foi cobrada em USDC.',
  CIRCLE_OPERATION_CANCELLED: 'A rede não incluiu este pedido antes de o prazo dele acabar, então as etapas dele não foram executadas e não podem mais ser. Você o cancelou, então a taxa de rede dele não pode mais ser cobrada.',
  CIRCLE_OPERATION_NUMBER_USED: 'A rede não incluiu este pedido antes de o prazo dele acabar, então as etapas dele não foram executadas e não podem mais ser. Depois disso, ou você o cancelou, ou a rede o incluiu e cobrou a taxa de rede dele em USDC: a FloFi não conseguiu descobrir qual dos dois.',
  CIRCLE_OPERATION_NUMBER_USED_UPGRADE: 'A rede não incluiu este pedido antes de o prazo dele acabar, então as etapas dele não foram executadas e não podem mais ser. Depois disso, ou você o cancelou, ou a rede o incluiu, atualizou o seu endereço e cobrou a taxa de rede dele em USDC: a FloFi não conseguiu descobrir qual dos dois.',
};
/**
 * Closed refusal codes → what an ordinary person can understand and do. The code stays in the structured result for clients; the
 * person never needs it. Every message is true for every surface that uses it: none of these requests signs or sends anything.
 */
const FAMILIES: readonly (readonly [RegExp, Plain])[] = [
  // BTC-NATIVE-001: Buy Bitcoin needs the person's own Bitcoin Mainnet address (never inferred, never a testnet, EVM or Solana address).
  [/^(?:UNIVERSAL_BITCOIN_RECIPIENT_REQUIRED|BITCOIN_ADDRESS_(?:REQUIRED|TESTNET|NOT_BITCOIN|INVALID|AMBIGUOUS))$/, {
    EN: 'Buying Bitcoin needs the Bitcoin Mainnet address that should receive the BTC (it starts with bc1, 1 or 3). Ask the person for it; FloFi never assumes a wallet. Nothing was signed or sent.',
    PT: 'Comprar Bitcoin exige o endereço da Bitcoin Mainnet que deve receber o BTC (começa com bc1, 1 ou 3). Peça esse endereço à pessoa; o FloFi nunca presume uma carteira. Nada foi assinado nem enviado.' }],
  [/^UNIVERSAL_BITCOIN_ROUTING_UNSUPPORTED$/, {
    EN: 'Native Bitcoin is bought through FloFi\'s verified route only: use routing "best" or "relay". Nothing was signed or sent.',
    PT: 'O Bitcoin nativo é comprado somente pela rota verificada do FloFi: use o roteamento "best" ou "relay". Nada foi assinado nem enviado.' }],
  [/(?:TIMEOUT|DEADLINE|REQUEST_CANCELLED)/, { EN: 'FloFi did not get an answer in time. Check the status before trying again; nothing is repeated automatically.',
    PT: 'O FloFi não recebeu resposta a tempo. Consulte o status antes de tentar de novo; nada é repetido automaticamente.' }],
  // BUILD-NORA-002: routes that cannot be compared safely on total cost are not ranked; the person can choose the provider.
  [/^UNIVERSAL_ROUTES_NOT_COMPARABLE$/, {
    EN: 'FloFi found more than one bridge route but cannot tell safely which one costs less (one charges a separate fee in the network\'s native coin, and no verified price compares it with the amount received). Nothing was signed or sent. Name the provider to use, for example LayerZero ("via LayerZero" in chat, routing "layerzero" in a strategy).',
    PT: 'O FloFi encontrou mais de uma rota de bridge, mas não consegue saber com segurança qual custa menos (uma cobra uma taxa à parte na moeda nativa da rede, e nenhum preço verificado a compara com o valor recebido). Nada foi assinado nem enviado. Indique o provedor, por exemplo LayerZero ("via LayerZero" no chat, roteamento "layerzero" numa estratégia).' }],
  // BUILD-NORA-002: a bridge whose source is confirmed but whose delivery is not yet seen on the destination (never "nothing was sent").
  [/^UNIVERSAL_DELIVERY_DELAYED$/, {
    EN: 'Your source transaction is confirmed, but the delivery on the destination network has not been seen yet. FloFi keeps checking and never resubmits; you can follow the message on the bridge\'s explorer (LayerZero Scan for LayerZero).',
    PT: 'A sua transação de origem está confirmada, mas a entrega na rede de destino ainda não foi vista. O FloFi continua verificando e nunca reenvia; você pode acompanhar a mensagem no explorador da bridge (LayerZero Scan, para a LayerZero).' }],
  // BUILD-NORA-002: the LayerZero OFT's own refusals (BRS only); none of them is fixed by trying again.
  [/^LAYERZERO_SOLANA_SOURCE_NOT_IMPLEMENTED$/, {
    EN: 'FloFi cannot send BRS from Solana yet: only Base → Ethereum, Ethereum → Base and Base or Ethereum → Solana are executable. Nothing was signed or sent.',
    PT: 'O FloFi ainda não envia BRS a partir da Solana: só Base → Ethereum, Ethereum → Base e Base ou Ethereum → Solana são executáveis. Nada foi assinado nem enviado.' }],
  [/^LAYERZERO_(?:ASSET|ROUTE)_NOT_REGISTERED$/, {
    EN: 'The LayerZero route carries only canonical BRS to BRS between Base, Ethereum and Solana. Choose another provider for this asset or network. Nothing was signed or sent.',
    PT: 'A rota LayerZero leva somente BRS canônico para BRS entre Base, Ethereum e Solana. Escolha outro provedor para esse ativo ou rede. Nada foi assinado nem enviado.' }],
  [/^LAYERZERO_AMOUNT_(?:HAS_DUST|OUT_OF_LIMITS)$/, {
    EN: 'This BRS amount cannot be bridged through LayerZero as written (it is outside the token\'s bridge limits or below its precision). Change the amount. Nothing was signed or sent.',
    PT: 'Esse valor de BRS não pode passar pela LayerZero como está (fora dos limites de bridge do token ou abaixo da sua precisão). Mude o valor. Nada foi assinado nem enviado.' }],
  [/^LAYERZERO_(?:OWNER|RECIPIENT)_FROZEN$/, {
    EN: 'The BRS issuer has frozen the sending wallet or the recipient, so FloFi will not bridge: the BRS would be out of reach. Nothing was signed or sent.',
    PT: 'O emissor do BRS congelou a carteira de origem ou a de destino, então o FloFi não fará a bridge: os BRS ficariam inacessíveis. Nada foi assinado nem enviado.' }],
  // BUILD-FLOFI-POST-257-HOTFIX-001 (P1-5): a bridge with no route FloFi can verify and execute (the providers' own definitive refusals included)
  // says so, instead of the generic "could not complete this step".
  [/(?:NO_EXECUTABLE_ROUTE|^(?:LIFI|ACROSS|RELAY|MAYAN|UNIVERSAL|BRIDGE)_NO_ROUTE$|^LIFI_UNDERLYING_PROTOCOL_NOT_RECONCILABLE$|^ROUTER_ROUTE_INTENT_MISMATCH$)/, {
    EN: 'No bridge route that FloFi can verify and execute is available for this amount right now. Nothing was signed or sent. Try again later or change the amount.',
    PT: 'Nenhuma rota de bridge que o FloFi consiga verificar e executar está disponível para esse valor agora. Nada foi assinado nem enviado. Tente mais tarde ou mude o valor.' }],
  [/(?:QUOTE|PREVIEW|SIMULATION_UNAVAILABLE|PROVIDER|UPSTREAM|ROUTE_UNAVAILABLE)/, { EN: 'The current quote is temporarily unavailable. You can try again without rebuilding your workflow.',
    PT: 'A cotação atual está temporariamente indisponível. Você pode tentar de novo sem refazer o seu fluxo.' }],
  // BUILD-FLOFI-BATCH-PAYMENT-AND-MCP-HARDENING-001 (P1): a workflow longer than FloFi accepts, or a step list that arrived with fewer steps than the
  // person asked for, is said so (before the TOO_MANY rate-limit family): FloFi never drops, merges or reorders a requested step.
  [/^WORKFLOW_TOO_MANY_STEPS$/, { EN: `FloFi accepts at most ${MAX_WORKFLOW_STEPS} steps in one workflow, and this one has more. Nothing was dropped, signed or sent. ` +
      'Remove steps or split it into two workflows.',
    PT: `O FloFi aceita no máximo ${MAX_WORKFLOW_STEPS} etapas em um fluxo, e este tem mais. Nenhuma etapa foi descartada, assinada ou enviada. Remova etapas ou ` +
      'divida-o em dois fluxos.' }],
  [/^WORKFLOW_STEP_COUNT_MISMATCH$/, { EN: 'FloFi received a different number of steps than you asked for, so it stopped. Nothing was signed or sent. Check the steps and ' +
      'try again.',
    PT: 'O FloFi recebeu um número de etapas diferente do que você pediu, então parou. Nada foi assinado nem enviado. Confira as etapas e tente de novo.' }],
  // BUILD-FLOFI-BATCH-PAYMENT-AND-MCP-HARDENING-001 (WS02): Batch Payment refusals, each said as it is (before the generic families that would word them as
  // "too many requests", "invalid details" or "not available").
  [/^BATCH_PAYMENT_DUPLICATE_RECIPIENT$/, { EN: 'A recipient appears more than once. A Batch Payment pays each recipient once, and FloFi never merges or drops a payment: ' +
      'give that recipient one amount.',
    PT: 'Um destinatário aparece mais de uma vez. Um Pagamento em lote paga cada destinatário uma vez, e o FloFi nunca junta nem descarta um pagamento: dê um único ' +
      'valor a esse destinatário.' }],
  [/^BATCH_PAYMENT_(?:ATOMIC_EXECUTION_UNAVAILABLE|REQUIRES_ATOMIC_EXECUTION)$/, { EN: 'This Batch Payment can only run as one atomic authorization of your own wallet ' +
      '(every payment, or none), and that is not available here. Nothing was signed or sent. Use a wallet that supports atomic batches, or send separate transfers.',
    PT: 'Este Pagamento em lote só pode executar como uma autorização atômica da sua própria carteira (todos os pagamentos, ou nenhum), e isso não está disponível ' +
      'aqui. Nada foi assinado nem enviado. Use uma carteira que suporte lotes atômicos, ou envie transferências separadas.' }],
  // Review MCP-5: a recipient count outside 2..8 is said as such (TOO_MANY would otherwise read as the rate-limit family, TOO_FEW as the fallback).
  [/^BATCH_PAYMENT_TOO_MANY_RECIPIENTS$/, { EN: `A Batch Payment pays at most ${BATCH_PAYMENT_MAX_RECIPIENTS} recipients, and this one has more. No recipient was ` +
      'dropped, and nothing was signed or sent. Remove recipients, or split the payments into two separate workflows.',
    PT: `Um Pagamento em lote paga no máximo ${BATCH_PAYMENT_MAX_RECIPIENTS} destinatários, e este tem mais. Nenhum destinatário foi descartado, e nada foi ` +
      'assinado nem enviado. Remova destinatários ou divida os pagamentos em dois fluxos separados.' }],
  [/^BATCH_PAYMENT_TOO_FEW_RECIPIENTS$/, { EN: `A Batch Payment pays at least ${BATCH_PAYMENT_MIN_RECIPIENTS} recipients. To pay one recipient, use a transfer. ` +
      'Nothing was signed or sent.',
    PT: `Um Pagamento em lote paga pelo menos ${BATCH_PAYMENT_MIN_RECIPIENTS} destinatários. Para pagar um único destinatário, use uma transferência. ` +
      'Nada foi assinado nem enviado.' }],
  // Review M6: an invalid recipient or amount names what each payment needs (the generic INVALID family would only say "some details are invalid").
  [/^BATCH_PAYMENT_RECIPIENT_INVALID$/, { EN: 'Every recipient of a Batch Payment must be a valid 0x wallet address: a mixed-case address must match its checksum, ' +
      'and a reserved system address (0x…000 to 0x…fff) is never a recipient. FloFi never corrects an address. Nothing was signed or sent. Check each address.',
    PT: 'Cada destinatário de um Pagamento em lote precisa ser um endereço de carteira 0x válido: um endereço com maiúsculas e minúsculas precisa corresponder ao ' +
      'seu checksum, e um endereço reservado do sistema (0x…000 a 0x…fff) nunca é destinatário. O FloFi nunca corrige um endereço. Nada foi assinado nem enviado. ' +
      'Confira cada endereço.' }],
  [/^BATCH_PAYMENT_AMOUNT_INVALID$/, { EN: 'Every recipient of a Batch Payment needs a positive amount. Nothing was signed or sent. Check each amount.',
    PT: 'Cada destinatário de um Pagamento em lote precisa de um valor positivo. Nada foi assinado nem enviado. Confira cada valor.' }],
  [/^BATCH_PAYMENT_ASSET_MIXED$/, { EN: 'One Batch Payment pays one asset on one network. Nothing was signed or sent.',
    PT: 'Um Pagamento em lote paga um único ativo em uma única rede. Nada foi assinado nem enviado.' }],
  [/^BATCH_PAYMENT_EXCEEDS_WORKFLOW_STEP_BUDGET$/, { EN: `Each recipient of a Batch Payment counts as one of the ${MAX_WORKFLOW_STEPS} steps of a workflow, and this ` +
      'workflow has more. Nothing was dropped, signed or sent. Pay fewer recipients or split it into two workflows.',
    PT: `Cada destinatário de um Pagamento em lote conta como uma das ${MAX_WORKFLOW_STEPS} etapas de um fluxo, e este fluxo tem mais. Nada foi descartado, assinado ` +
      'ou enviado. Pague menos destinatários ou divida em dois fluxos.' }],
  [/^WORKFLOW_BINDING_INSUFFICIENT_FOR_EXACT_PAYMENT$/, { EN: 'The earlier step delivered less than the payments need, so no payment was made: FloFi never reduces a ' +
      'recipient\u2019s amount. Review the workflow again with amounts that fit.',
    PT: 'A etapa anterior entregou menos do que os pagamentos precisam, então nenhum pagamento foi feito: o FloFi nunca reduz o valor de um destinatário. Revise o fluxo ' +
      'de novo com valores que caibam.' }],
  // BUILD-FLOFI-PRODUCT-RELIABILITY-REVENUE-001: a fixed amount of an earlier step's output is never reduced, nor topped up from the wallet's balance.
  [/^WORKFLOW_BINDING_INSUFFICIENT_FOR_FIXED_AMOUNT$/, { EN: 'The earlier step delivered less than the fixed amount the next step spends, so that step was stopped before ' +
      'anything was signed: FloFi never reduces a fixed amount or tops it up from your wallet. Review the workflow again with an amount that fits.',
    PT: 'A etapa anterior entregou menos do que o valor fixo que a próxima etapa gasta, então essa etapa parou antes de qualquer assinatura: o FloFi nunca reduz um valor ' +
      'fixo nem o completa com o saldo da sua carteira. Revise o fluxo de novo com um valor que caiba.' }],
  [/^BATCH_PAYMENT_(?:NETWORK|ASSET|TOKEN|RECIPIENT)_UNSUPPORTED$/, { EN: 'Batch Payments are available for native ETH and catalog tokens on Base, Arbitrum One, ' +
      'Ethereum and Robinhood Chain (never Stock Tokens), for SOL, USDC, USDT and BRS on Solana, and for native BTC on Bitcoin.',
    PT: 'Pagamentos em lote estão disponíveis para ETH nativo e tokens do catálogo na Base, Arbitrum One, Ethereum e Robinhood Chain (nunca Stock Tokens), para SOL, ' +
      'USDC, USDT e BRS na Solana, e para BTC nativo no Bitcoin.' }],
  [/^BATCH_PAYMENT_AMOUNT_ABOVE_MAXIMUM$/, { EN: 'An ETH amount in this Batch Payment is above the per-payment maximum FloFi sends on this network. Nothing was signed or sent. '
      + 'Lower the amount or split the payment.',
    PT: 'Um valor em ETH neste Pagamento em lote está acima do máximo por pagamento que o FloFi envia nesta rede. Nada foi assinado nem enviado. Diminua o valor ou '
      + 'divida o pagamento.' }],
  [/^BATCH_PAYMENT_AMOUNT_TOO_PRECISE$/, { EN: 'An amount in this Batch Payment has more decimal places than the asset allows. Nothing was rounded, signed or sent.',
    PT: 'Um valor neste Pagamento em lote tem mais casas decimais do que o ativo permite. Nada foi arredondado, assinado nem enviado.' }],
  // MASTER-003 (P08): signed and relayed, left out of its time window by the network (`leftOutReason`): the same words as on the owner's screens.
  ...Object.entries(CIRCLE_LEFT_OUT).map(([code, EN]) => [new RegExp(`^${code}$`), { EN, PT: CIRCLE_LEFT_OUT_PT[code]! }] as const),
  [/^BATCH_PAYMENT_EARLIER_REQUEST_UNPROVEN$/, { EN: 'FloFi cannot yet prove from the chain that the earlier request of this Batch Payment never executed, so it does not '
      + 'ask your wallet again (that could pay every recipient twice). Check your wallet\u2019s activity; you can end the run at any time.',
    PT: 'O FloFi ainda não consegue provar pela rede que o pedido anterior deste Pagamento em lote nunca executou, então não pede de novo à sua carteira (isso poderia '
      + 'pagar cada destinatário duas vezes). Confira a atividade da sua carteira; você pode encerrar a execução a qualquer momento.' }],
  // Review MCP-5: the earlier request can never be proven unexecuted (e.g. an ETH batch): FloFi will not ask the wallet again; the person starts afresh.
  [/^BATCH_PAYMENT_EARLIER_REQUEST_UNPROVABLE$/, { EN: 'FloFi cannot prove from the chain that the earlier request of this Batch Payment never executed (for example, '
      + 'an ETH batch), so it will not ask your wallet again. Check your wallet’s activity first, then end the run and start a new Review.',
    PT: 'O FloFi não consegue provar pela rede que o pedido anterior deste Pagamento em lote nunca executou (por exemplo, um lote em ETH), então não vai pedir '
      + 'de novo à sua carteira. Confira primeiro a atividade da sua carteira; depois encerre a execução e comece uma nova Revisão.' }],
  // KAN-20 (WS02 C.4): a Solana Batch Payment's earlier preparation (unsigned by FloFi, but owner-signable until its blockhash expires) is settled from the
  // chain before FloFi asks the wallet again. While it can still land, FloFi waits (retryable); once it landed outside FloFi, the run stops for good.
  [/^SOLANA_BATCH_PAYMENT_EARLIER_REQUEST_LIVE$/, { EN: 'Nothing was sent. The request FloFi prepared earlier for this Batch Payment can still land on Solana for a ' +
      'short time; FloFi asks your wallet again only once it can no longer land. Try again in a minute.',
    PT: 'Nada foi enviado. O pedido que o FloFi preparou antes para este Pagamento em lote ainda pode ser executado na Solana por pouco tempo; o FloFi só pede de novo ' +
      'à sua carteira quando ele não puder mais ser executado. Tente de novo em um minuto.' }],
  [/^BATCH_PAYMENT_EARLIER_REQUEST_LANDED$/, { EN: 'A transaction you signed earlier for this Batch Payment landed on Solana outside FloFi, so FloFi will not ask your ' +
      'wallet again (that would pay every recipient twice). Check your wallet\u2019s activity, then end the run.',
    PT: 'Uma transação que você assinou antes para este Pagamento em lote foi executada na Solana fora do FloFi, então o FloFi não vai pedir de novo à sua carteira (isso ' +
      'pagaria cada destinatário duas vezes). Confira a atividade da sua carteira e depois encerre a execução.' }],
  // MASTER-002 (P04): the same four for one Solana step FloFi Wallet signs by itself.
  [/^SOLANA_STEP_EARLIER_REQUEST_LIVE$/, { EN: 'Nothing was sent. The request FloFi prepared earlier for this step can still land on Solana for a short time, so FloFi asks ' +
      'your wallet again only once it no longer can. Try again in a minute.',
    PT: 'Nada foi enviado. O pedido que o FloFi preparou antes para esta etapa ainda pode ser executado na Solana por pouco tempo, então o FloFi só pede de novo à sua ' +
      'carteira quando ele não puder mais ser executado. Tente de novo em um minuto.' }],
  [/^SOLANA_STEP_EARLIER_REQUEST_UNPROVEN$/, { EN: 'FloFi cannot check yet whether the earlier request of this step ran on Solana, so it does not ask your wallet again. ' +
      'Try again in a minute.',
    PT: 'O FloFi ainda não consegue verificar se o pedido anterior desta etapa foi executado na Solana, então não pede de novo à sua carteira. Tente de novo em um minuto.' }],
  [/^SOLANA_STEP_EARLIER_REQUEST_LANDED$/, { EN: 'A transaction you signed earlier for this step ran on Solana outside FloFi, so FloFi will not ask your wallet again. ' +
      'Check your wallet\u2019s activity, then end the run.',
    PT: 'Uma transação que você assinou antes para esta etapa foi executada na Solana fora do FloFi, então o FloFi não vai pedir de novo à sua carteira. Confira a ' +
      'atividade da sua carteira e depois encerre a execução.' }],
  [/^SOLANA_STEP_EARLIER_REQUEST_UNPROVABLE$/, { EN: 'FloFi cannot prove from the chain that the earlier request of this step never ran, so it will not ask your wallet again. ' +
      'Check your wallet\u2019s activity, then end the run.',
    PT: 'O FloFi não consegue provar pela rede que o pedido anterior desta etapa nunca foi executado, então não vai pedir de novo à sua carteira. Confira a atividade da ' +
      'sua carteira e depois encerre a execução.' }],
  // MASTER-003 (P03): the same for a Solana group another wallet signs, and what is said once the steps that ran are recorded.
  [/^SOLANA_GROUP_EARLIER_REQUEST_LIVE$/, { EN: 'FloFi sent nothing. The request it prepared earlier can still land on Solana for a short time, so FloFi ' +
      'asks your wallet again only once it no longer can. Try again in a minute.',
    PT: 'O FloFi não enviou nada. O pedido que ele preparou antes ainda pode ser executado na Solana por pouco tempo, então o FloFi só pede de novo à sua ' +
      'carteira quando ele não puder mais ser executado. Tente de novo em um minuto.' }],
  [/^SOLANA_GROUP_EARLIER_REQUEST_UNPROVEN$/, { EN: 'FloFi cannot check yet whether its earlier request ran on Solana, so it does not ask your wallet again. ' +
      'Try again in a minute.',
    PT: 'O FloFi ainda não consegue verificar se o pedido anterior dele foi executado na Solana, então não pede de novo à sua carteira. Tente de novo em um ' +
      'minuto.' }],
  [/^SOLANA_GROUP_EARLIER_REQUEST_LANDED$/, { EN: 'A transaction you signed for the earlier request ran on Solana outside FloFi, and FloFi could not ' +
      'record which step it completed, so it will not ask your wallet again. Check your wallet\u2019s activity, then end the run.',
    PT: 'Uma transação que você assinou para o pedido anterior foi executada na Solana fora do FloFi, e o FloFi não conseguiu registrar qual ' +
      'etapa ela concluiu, então não vai pedir de novo à sua carteira. Confira a atividade da sua carteira e depois encerre a execução.' }],
  [/^SOLANA_GROUP_EARLIER_REQUEST_UNPROVABLE$/, { EN: 'FloFi cannot prove from the chain that its earlier request never ran, so it will not ask your wallet ' +
      'again. Check your wallet\u2019s activity, then end the run.',
    PT: 'O FloFi não consegue provar pela rede que o pedido anterior dele nunca foi executado, então não vai pedir de novo à sua carteira. Confira a atividade ' +
      'da sua carteira e depois encerre a execução.' }],
  [/^SOLANA_GROUP_STEPS_COMPLETED$/, { EN: 'Your wallet already ran at least one of these steps on Solana. FloFi recorded what ran as completed and never ' +
      'asks for it again. Continue with any step that is left.',
    PT: 'Sua carteira já executou na Solana pelo menos uma destas etapas. O FloFi registrou o que foi executado como concluído e nunca pede de novo. Continue ' +
      'com as etapas que faltam, se houver.' }],
  // KAN-20: the Solana-only authoring refusals (the EVM recipient sentence above is unchanged) and the Solana Batch Payment core's refusal families, each
  // before the generic families that would word them as "too many requests", "invalid details" or "not available".
  [/^BATCH_PAYMENT_SOLANA_RECIPIENT_INVALID$/, { EN: 'A recipient is not a Solana wallet address FloFi can pay: it must be a base58 address written exactly as given ' +
      '(letter case matters), and a 0x address is not a Solana address. FloFi never corrects an address. Copy it again from its source.',
    PT: 'Um destinatário não é um endereço de carteira Solana que o FloFi possa pagar: ele precisa ser um endereço base58 escrito exatamente como foi dado (maiúsculas e ' +
      'minúsculas fazem diferença), e um endereço 0x não é um endereço Solana. O FloFi nunca corrige um endereço. Copie-o de novo da origem.' }],
  [/^BATCH_PAYMENT_SOLANA_RECIPIENT_RESERVED$/, { EN: 'A recipient is a Solana program, system account or token mint, which cannot receive a payment. Use the ' +
      'recipient\'s wallet address. Nothing was signed or sent.',
    PT: 'Um destinatário é um programa, uma conta de sistema ou um mint de token da Solana, que não pode receber pagamento. Use o endereço da carteira do destinatário. ' +
      'Nada foi assinado nem enviado.' }],
  [/^(?:SOLANA_)?BATCH_PAYMENT_RECIPIENT_IS_SENDER$/, { EN: 'A recipient is the Solana wallet you are paying from. Remove it: a Batch Payment never pays your own ' +
      'wallet. Nothing was signed or sent.',
    PT: 'Um destinatário é a carteira Solana da qual você está pagando. Remova-o: um pagamento em lote nunca paga a sua própria carteira. Nada foi assinado nem enviado.' }],
  [/^BATCH_PAYMENT_TOTAL_OUT_OF_RANGE$/, { EN: 'The amounts of this Batch Payment are larger than Solana can carry. Nothing was signed or sent.',
    PT: 'Os valores deste pagamento em lote são maiores do que a Solana comporta. Nada foi assinado nem enviado.' }],
  // BUILD-BITCOIN-WALLET-005 (P04): the native BTC authoring refusals, before the generic families.
  [/^BATCH_PAYMENT_BITCOIN_RECIPIENT_INVALID$/, { EN: 'A recipient is not a Bitcoin Mainnet address FloFi can pay (bc1…, 1… or 3…). FloFi never corrects an address. Copy it again from its source.',
    PT: 'Um destinatário não é um endereço da Bitcoin Mainnet que o FloFi possa pagar (bc1…, 1… ou 3…). O FloFi nunca corrige um endereço. Copie-o de novo da origem.' }],
  [/^BATCH_PAYMENT_BITCOIN_AMOUNT_DUST$/, { EN: 'A payment is too small for the Bitcoin network to carry (its dust limit). Nothing was signed or sent. Send that recipient a larger amount.',
    PT: 'Um pagamento é pequeno demais para a rede Bitcoin transportar (o limite de poeira). Nada foi assinado nem enviado. Envie um valor maior a esse destinatário.' }],
  [/^BATCH_PAYMENT_BITCOIN_TOTAL_OUT_OF_RANGE$/, { EN: 'The amounts of this Batch Payment add up to more bitcoin than exists. Nothing was signed or sent.',
    PT: 'Os valores deste pagamento em lote somam mais bitcoin do que existe. Nada foi assinado nem enviado.' }],
  // P06: this transaction did not land, and its recipients were paid by another version of it: never words that ask for another payment.
  [/^BITCOIN_TRANSFER_PAID_BY_OTHER_(?:VERSION|TRANSACTION)$/, { EN: 'The recipients were already paid by another version of this Bitcoin transfer, with a different network fee. Do not pay again.',
    PT: 'Os destinatários já foram pagos por outra versão desta transferência de Bitcoin, com outra taxa de rede. Não pague de novo.' }],
  [/^BITCOIN_TRANSFER_RECIPIENT_PAID_DIFFERENTLY$/, { EN: 'Another transaction spent the same bitcoin and paid a recipient of this transfer a different amount. Check that transaction before paying again.',
    PT: 'Outra transação gastou os mesmos bitcoins e pagou a um destinatário desta transferência um valor diferente. Confira essa transação antes de pagar de novo.' }],
  [/^BITCOIN_TRANSFER_APPROVAL_ALREADY_USED$/, { EN: 'This approval already has a transaction, sent or waiting for a signature. Check it before paying again; a new payment needs a new request.',
    PT: 'Esta aprovação já tem uma transação, enviada ou aguardando assinatura. Confira antes de pagar de novo; um novo pagamento precisa de um novo pedido.' }],
  [/^SOLANA_BATCH_PAYMENT_(?:TRANSACTION_TOO_LARGE|TOO_MANY_ACCOUNTS|INSTRUCTION_TRACE_TOO_LONG|COMPUTE_LIMIT_EXCEEDED)$/, { EN: 'This Batch Payment does not fit in one ' +
      'Solana transaction, so FloFi does not split it. Nothing was signed or sent. Pay fewer recipients.',
    PT: 'Este Pagamento em lote não cabe em uma única transação Solana, então o FloFi não o divide. Nada foi assinado nem enviado. Pague menos destinatários.' }],
  [/^SOLANA_BATCH_PAYMENT_(?:RECIPIENT_(?:RESERVED|OFF_CURVE|NOT_WALLET|IS_TOKEN_ACCOUNT)|DESTINATION_OWNER_MISMATCH)$/, { EN: 'A recipient of this Batch Payment is not ' +
      'an ordinary Solana wallet (a program, a token account or a program address). Nothing was signed or sent. Use the recipient\'s wallet address.',
    PT: 'Um destinatário deste Pagamento em lote não é uma carteira Solana comum (um programa, uma conta de token ou um endereço de programa). Nada foi assinado nem ' +
      'enviado. Use o endereço da carteira do destinatário.' }],
  [/^SOLANA_BATCH_PAYMENT_INSUFFICIENT_SOL$/, { EN: 'Your wallet does not hold enough SOL for this Batch Payment: SOL pays the network fee and a deposit for each ' +
      'recipient who needs a token account (and the payments themselves when they are in SOL). Nothing was signed or sent. Add SOL and review again.',
    PT: 'Sua carteira não tem SOL suficiente para este Pagamento em lote: o SOL paga a taxa de rede e um depósito para cada destinatário que precisa de uma conta de ' +
      'token (e os próprios pagamentos, quando são em SOL). Nada foi assinado nem enviado. Adicione SOL e revise de novo.' }],
  [/^SOLANA_BATCH_PAYMENT_INSUFFICIENT_TOKEN_BALANCE$/, { EN: 'Your wallet does not hold the whole total of this Batch Payment in one token account. Nothing was ' +
      'signed or sent.',
    PT: 'Sua carteira não tem o total inteiro deste Pagamento em lote em uma única conta de token. Nada foi assinado nem enviado.' }],
  [/^SOLANA_BATCH_PAYMENT_AMOUNT_BELOW_RENT_EXEMPT$/, { EN: 'A SOL payment to a wallet that does not exist on Solana yet must be at least the minimum balance Solana ' +
      'requires for a new account. Nothing was signed or sent.',
    PT: 'Um pagamento em SOL para uma carteira que ainda não existe na Solana precisa ser de pelo menos o saldo mínimo que a Solana exige para uma conta nova. Nada foi ' +
      'assinado nem enviado.' }],
  [/^SOLANA_BATCH_PAYMENT_(?:TRANSACTION_CHANGED|ANSWER_MISMATCH|MANIFEST_MISMATCH)$/, { EN: 'The transaction your wallet signed is not exactly the one FloFi reviewed, ' +
      'so nothing was sent. Review again.',
    PT: 'A transação que a sua carteira assinou não é exatamente a que o FloFi revisou, então nada foi enviado. Revise de novo.' }],
  [/^SOLANA_BATCH_PAYMENT_[A-Z_]+$/, { EN: 'FloFi could not prepare this Solana Batch Payment. Nothing was signed or sent.',
    PT: 'O FloFi não conseguiu preparar este Pagamento em lote na Solana. Nada foi assinado nem enviado.' }],
  [/^WALLET_BATCH_PARTIALLY_EXECUTED$/, { EN: 'Your wallet sent this batch as several transactions and only some of them succeeded, so part of it executed. FloFi records '
      + 'it for review and never sends it again; check each transaction before doing anything else.',
    PT: 'Sua carteira enviou este lote como várias transações e só algumas deram certo, então parte dele foi executada. O FloFi registra isso para revisão e nunca o '
      + 'envia de novo; confira cada transação antes de fazer qualquer outra coisa.' }],
  // CG-007: CoinGecko market data (discover_solana_tokens, research_solana_token, compare_solana_tokens, analyze_solana_portfolio), before the generic families.
  [/^MARKET_DATA_PLAN_REQUIRED$/, { EN: 'This market data needs a paid CoinGecko plan (Analyst or above) on this FloFi deployment. Nothing was estimated in its place.',
    PT: 'Estes dados de mercado exigem um plano pago da CoinGecko (Analyst ou superior) nesta implantação do FloFi. Nada foi estimado no lugar.' }],
  [/^MARKET_TOKEN_NOT_FOUND$/, { EN: 'CoinGecko has no market data for this token on the selected network.', PT: 'A CoinGecko não tem dados de mercado para este token na rede selecionada.' }],
  [/^MARKET_DATA_/, { EN: 'CoinGecko market data is not available right now. Nothing was estimated in its place; try again in a few minutes.',
    PT: 'Os dados de mercado da CoinGecko não estão disponíveis agora. Nada foi estimado no lugar; tente de novo em alguns minutos.' }],
  // BUILD-FLOFI-DEFI-INTELLIGENCE-001 (B03): yield markets over MCP, before the generic families ("not found for your account", "that asset is not available").
  [/^YIELD_MARKET_NOT_FOUND$/, { EN: 'FloFi does not know that yield market. Ask for the markets of an asset first, then choose one of them.',
    PT: 'O FloFi não conhece esse mercado de rendimento. Peça primeiro os mercados de um ativo e depois escolha um deles.' }],
  [/^YIELD_HISTORY_NOT_ENABLED$/, { EN: 'This FloFi has no source of past rates. The current rates are still available.',
    PT: 'Este FloFi não tem uma fonte de taxas passadas. As taxas atuais continuam disponíveis.' }],
  [/^YIELD_HISTORY_NOT_FOUND$/, { EN: 'There is no rate history for this market. Nothing was estimated in its place.',
    PT: 'Não há histórico de taxas para este mercado. Nada foi estimado no lugar.' }],
  [/^YIELD_REQUEST_INVALID$/, { EN: 'To look up a token by its exact address, say which network it is on.',
    PT: 'Para procurar um token pelo endereço exato, diga em qual rede ele está.' }],
  [/^YIELD_DATA_(?:UNAVAILABLE|NOT_AVAILABLE)$/, { EN: 'FloFi cannot read yield markets right now. This does not mean that there are none, and nothing was estimated; try again in a few minutes.',
    PT: 'O FloFi não consegue ler os mercados de rendimento agora. Isso não quer dizer que não existam, e nada foi estimado; tente de novo em alguns minutos.' }],
  // BUILD-FLOFI-BATCH-PAYMENT-AND-MCP-HARDENING-001 (P0): balance reads that this FloFi deployment has not turned on (an operator setting), before the
  // generic portfolio family: re-linking the wallet cannot change it, and it is never a zero balance.
  [/^PORTFOLIO_READS_NOT_ENABLED$/, { EN: 'This FloFi deployment does not read wallet balances through this connection yet. Linking your wallet again does not change ' +
      'that; your runs and history are still available.',
    PT: 'Esta implantação do FloFi ainda não lê saldos de carteira por esta conexão. Vincular a carteira de novo não muda isso; as suas execuções e o histórico ' +
      'continuam disponíveis.' }],
  [/^PORTFOLIO_REQUIRES_FLOFI_ACCOUNT$/, { EN: 'Wallet balances are read only for a FloFi account connection. This connection cannot read them.',
    PT: 'Saldos de carteira só são lidos para uma conexão de conta FloFi. Esta conexão não consegue lê-los.' }],
  [/(?:PENDING_LIMIT|HANDOFF_LIMIT)/, { EN: 'You already have the maximum number of open approval requests. Cancel one or let it expire, then try again.',
    PT: 'Você já tem o número máximo de solicitações de aprovação abertas. Cancele uma ou deixe-a expirar e tente de novo.' }],
  [/(?:RATE_LIMIT|BUSY|_LIMIT$|TOO_MANY)/, { EN: 'There are too many requests right now. Wait a moment and try again.',
    PT: 'Há muitas solicitações agora. Aguarde um momento e tente de novo.' }],
  [/WALLET_LINK_REQUIRED|WALLET_NOT_LINKED/, { EN: 'Link your wallet to FloFi first: open the FloFi link, connect your wallet and confirm its sign-in message. That message moves no funds.',
    PT: 'Vincule primeiro a sua carteira ao FloFi: abra o link do FloFi, conecte a carteira e confirme a mensagem de acesso. Essa mensagem não movimenta fundos.' }],
  [/RELINK_REQUIRED/, { EN: 'Link your wallet again on FloFi\u2019s Connections page to allow balance reads. It needs only a sign-in message and moves no funds.',
    PT: 'Vincule a carteira de novo na página Ligações (Connections) do FloFi para permitir a leitura de saldos. Só pede uma mensagem de acesso e não movimenta fundos.' }],
  [/(?:^PORTFOLIO_|^HISTORY_|POSITION_SCAN)/, { EN: 'FloFi cannot read balances, positions or history here right now. Try again in a few minutes.',
    PT: 'O FloFi não consegue ler saldos, posições ou histórico aqui agora. Tente de novo em alguns minutos.' }],
  [/(?:INSUFFICIENT_SCOPE|MCP_UNAUTHORIZED|^OAUTH_|INVALID_GRANT|ACCESS_TOKEN)/, { EN: 'FloFi needs you to reconnect and grant access again in this app.',
    PT: 'O FloFi precisa que você se reconecte e conceda o acesso de novo neste app.' }],
  [/^BETA_|ACCESS_DENIED|NOT_ELIGIBLE/, { EN: 'Your FloFi account does not have access to this yet.', PT: 'A sua conta FloFi ainda não tem acesso a isto.' }],
  [/INSUFFICIENT_(?:BALANCE|FUNDS)/, { EN: 'The wallet balance is too low for this amount. Choose a smaller amount or add funds.',
    PT: 'O saldo da carteira é insuficiente para esse valor. Escolha um valor menor ou adicione fundos.' }],
  [/INSUFFICIENT_GAS|GAS_BALANCE/, { EN: 'The wallet does not have enough of the network\'s native token to pay the network fee.',
    PT: 'A carteira não tem o token nativo da rede suficiente para pagar a taxa da rede.' }],
  [/(?:_EXPIRED$|^EXPIRED|QUOTE_STALE)/, { EN: 'This request expired. Check its status before asking FloFi for a fresh quote and review.',
    PT: 'Esta solicitação expirou. Consulte o status antes de pedir ao FloFi uma nova cotação e revisão.' }],
  [/(?:REVOKED|SUPERSEDED)/, { EN: 'This request was cancelled or replaced by a newer one.', PT: 'Esta solicitação foi cancelada ou substituída por uma mais recente.' }],
  [/(?:STALE|HASH_MISMATCH|WORKFLOW_CHANGED)/, { EN: 'The workflow or market conditions changed. Review it again before signing.',
    PT: 'O fluxo ou as condições de mercado mudaram. Revise-o de novo antes de assinar.' }],
  [/NOT_CANCELLABLE|IN_EXECUTION/, { EN: 'This request can no longer be cancelled from here. Reject it in your wallet or decide in the FloFi signing page.',
    PT: 'Esta solicitação não pode mais ser cancelada por aqui. Rejeite-a na sua carteira ou decida na página de assinatura do FloFi.' }],
  [/(?:NOT_FOUND|UNKNOWN_ID)/, { EN: 'FloFi could not find that for your account.', PT: 'O FloFi não encontrou isso na sua conta.' }],
  // BUILD-FLOFI-POST-257-HOTFIX-001 (P1-5): a deployment or policy gate is not an unsupported asset (a host relayed "the destination asset is not
  // supported" for a Universal Bridge this deployment simply did not hand off), and a read-only preview without a wallet subject never needs an
  // address typed in chat.
  [/^(?:EVM|SOLANA)_WALLET_REQUIRED$/, { EN: 'This read-only preview needs a wallet, and FloFi could not pick one of your linked wallets for it. You can skip the preview: ' +
      'requesting approval needs no address, and FloFi simulates again with your own wallet before you sign.',
    PT: 'Esta prévia somente leitura precisa de uma carteira, e o FloFi não conseguiu escolher uma das suas carteiras vinculadas. Você pode pular a prévia: ' +
      'pedir a aprovação não exige endereço, e o FloFi simula de novo com a sua própria carteira antes de você assinar.' }],
  [/(?:_IN_DEPLOYMENT$|_BY_POLICY$)/, { EN: 'FloFi supports this operation, but this FloFi deployment does not hand it off for signing right now. Nothing was signed or sent.',
    PT: 'O FloFi suporta esta operação, mas esta implantação do FloFi não a envia para assinatura agora. Nada foi assinado nem enviado.' }],
  [/(?:TEST_NETWORK|NETWORK_NOT|NOT_ENABLED|NOT_SUPPORTED|UNSUPPORTED|DISABLED|NOT_AVAILABLE)/, { EN: 'That network, asset or action is not available on FloFi right now.',
    PT: 'Essa rede, ativo ou ação não está disponível no FloFi agora.' }],
  [/(?:RUNTIME_REQUIRED|RUNTIME_NOT_CONFIGURED|NOT_CONFIGURED)/, { EN: 'FloFi cannot read this here right now. Try again later or use another FloFi connection.',
    PT: 'O FloFi não consegue ler isso aqui agora. Tente mais tarde ou use outra conexão do FloFi.' }],
  [/(?:INVALID|MISSING|FIELD_REQUIRED|SCHEMA|AMBIGUOUS)/, { EN: 'Some details are missing or invalid. Check the amount, asset, network and recipient.',
    PT: 'Faltam detalhes ou há dados inválidos. Confira o valor, o ativo, a rede e o destinatário.' }],
  [/(?:STORE_UNAVAILABLE|UNAVAILABLE|CONFIGURATION)/, { EN: 'FloFi is temporarily unavailable. Try again in a few minutes.',
    PT: 'O FloFi está temporariamente indisponível. Tente de novo em alguns minutos.' }],
];
const FALLBACK: Plain = { EN: 'FloFi could not complete this step, and this request did not sign or send anything. Try again or adjust the request.',
  PT: 'O FloFi não conseguiu concluir esta etapa, e esta solicitação não assinou nem enviou nada. Tente de novo ou ajuste o pedido.' };
/** The plain explanation of a closed refusal code, in EN and PT (never the code, a stack trace or an internal identifier). */
export function userFacingError(code: string): Plain {
  for (const [pattern, plain] of FAMILIES) if (pattern.test(code)) return plain;
  return FALLBACK;
}
