// SPDX-License-Identifier: AGPL-3.0-only
'use client';
/**
 * P0 workflow execution: the Editor's ONE execution path for a multi-step Canvas workflow — Review the whole workflow once, Authorize once, and
 * follow the whole run to reconciliation in place, without returning to the Canvas between steps.
 *
 *   Review     the owner's wallet capabilities are read from the wallet itself (EIP-5792 `wallet_getCapabilities`; never a prompt), then the
 *              server prepares, read-only, exactly what the wallet would be asked: every step's amounts (in, quoted out, signed minimum, a
 *              borrow's delivery), the whole-batch simulation (Aave health factor after it) and the fee estimate, and how many wallet
 *              prompts, signatures, transactions, batched calls and network switches the workflow needs (never rounded down)
 *   Authorize  one click: the shared workflow run starts (claimed for the wallet this browser proved), its first group is prepared from fresh
 *              chain facts and handed to the wallet as ONE `wallet_sendCalls` (atomic; the only capability ever added is FloFi's own paymaster
 *              service, when FloFi offers to sponsor the fee and the wallet reports it — ADR-0009; otherwise the owner's own account sends and pays).
 *              A minimum below the reviewed one is shown and confirmed before the wallet is asked
 *   Progress   the persisted run (status poll): each step's state, transactions and reconciled amounts; a batch the wallet already sent is read
 *              back by its id (never sent twice); a later group is offered when it becomes due. The run id survives a reload or a tab change
 *
 * Nothing here signs or sends: the wallet does, after the owner confirms it there. Every artifact is verified on the server.
 */
import { SimulationFacts } from './simulation-facts';
import { cardSpends, netSteps, reviewNetworkFee, SPEND_LABEL } from '../domain/simulation-facts';
import { ChatEstimateContext, ChatExecutionContext, CompactRunContext, WorkflowButton, CanvasStepButton, useCanvasHostsAction, type StepButtonLook } from './canvas-step-action';
import { displaySymbolFor } from '../domain/token-display';
import { platformFeeDisclosure } from '../platform-fee/disclosure';
import { TokenAmountText } from './token-amount-text';
import { Fragment, useContext, useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { useVisiblePoll } from '../state/settlement-sync';
import { localAmount } from '../domain/token-amount-display';
import { FUNDING_REFUSAL_TEXT } from '../domain/editor-run';
import type { eip5792 } from '@defi-workflow-engine/reference-compiler';
import { EVM_NETWORKS, SOLANA_MAINNET_TRANSFER } from '@defi-workflow-engine/action-registry';
import { BATCH_PAYMENT_ACTION } from '@defi-workflow-engine/workflow-contracts';
import { pageRead } from '../app/page-reads';
import { authorizeEditorWorkflow, editorWorkflowExecutionAvailability, reviewEditorWorkflow } from '../app/editor-workflow-execution-action';
import { authorizeUserFundedGroup, cancelWorkflowRunHandoff, consentUserFundedGroupUpgrade, declineUserFundedGroupCircle, permitUserFundedGroup, prepareUserFundedGroup, reportUserFundedBatch, reportUserFundedRefusal,
  reportUserFundedRejection, resumeWorkflowRunHandoff, upgradeUserFundedGroup, workflowRunStatusHandoff } from '../app/approve-action';
import { CIRCLE_FEE_CAP_ROSE_CONFIRM, CIRCLE_FEE_CONFIRM, CIRCLE_LEFT_OUT, CIRCLE_NOTHING_SENT, CIRCLE_ON_APPROVAL, CIRCLE_PAYMENT_CONSENT, CIRCLE_REFUSAL, EDITOR_MECHANISM_CHANGED,
  EDITOR_MECHANISM_CHANGED_NOT_STARTED, CIRCLE_SIGNATURES, circleLeftOutReason, feeAmountText, FIRST_BATCH_SIGNATURES, FIRST_USE_CONSENT, FIRST_USE_HOW, FIRST_USE_SIGNATURES, FLOFI_PAYMENT_HOW, OWN_BATCH_FEE_TODAY, KORA_RECOVERY_INCOMPLETE, KORA_RECOVERY_INCOMPLETE_TEXT,
  nativeLaterMessage } from '../domain/token-fee';
import { circleFactsOf } from '../user-funded/circle-facts';
import { agreedOwnBatch, circleChain, circleConsentOffer, type CircleConsentOffer } from './flofi-wallet-circle-flow';
import { CircleConsentCard } from './circle-consent-card';
import type { EditorExecutionReview, ReviewAmount } from '../editor/workflow-execution';
import type { ClaimedProposal } from '../platform/approvals';
import type { RunView } from '../workflow-runs/service';
import { circleSignatureView, OWN_BATCH_ENDED, OWN_BATCH_REFUSAL, SOLANA_BATCH_FALLBACK, SOLANA_BATCH_REFUSAL, SOLANA_GROUP_REFUSAL, walletRequestView, withoutChainId } from '../domain/approved-ux';
import { reviewBlockView, reviewStepItems, type ReviewBlockText, type ReviewStepItem } from '../domain/review-block';
import { BlockerPanel, ExpiredReviewAlert, MaximumFeeRow, RefreshBadge } from './review-summary-panel';
import { ReviewWalletAsks } from './review-wallet-asks';
import { StepSummaryCard } from './operation-summary';
import { TokenUnitsText } from './token-amount-text';
import { CopyValue } from './copy-value';
import { TechnicalGroup } from './technical-body';
import { WALLET_BATCH_OUTCOME_UNKNOWN, canEndWorkflow, haltedAs, refusedInWallet, refusedPaymentEndsAt, walletBatchRefusalCode } from '../workflow-runs/state-machine';
import { useLocale } from '../i18n/locale';
import { translate } from '../i18n/translate';
import { revalidatePortfolio } from '../appv2/portfolio-store';
import { batchHandout, batchSponsorshipOf, evmWalletKind, isCirclePaid, keepBatchHandout, sendOwnBatch, sendWalletBatch, signCirclePaidGroup, signSolanaGroup, signUserOperation,
  walletBatchHashes, walletProfile } from './user-funded-browser';
import { useWalletProof } from './wallet-proof';
import { sessionBeforeSignIn } from '../state/session-status';
import { solanaSessionStatus, walletSessionStatus } from '../app/wallet-session-action';
import { floFiSignerIssue } from '../accounts/privy-context';
import { floFiWalletMessage } from '../wallet/flofi-signing';
import { ownBatchOf } from '../user-funded/own-batch';
import { firstUseFactsOf, isFirstUse, stagedFactsOf } from '../user-funded/first-use-facts';
import { OBSERVATION_TIMEOUT_MS } from '../domain/observation-schedule';
import { EXECUTION_PHASE_LABEL } from '../domain/execution-phase';
import { awaitedDelivery, networkLabel, runProgress, runStepPhase } from '../workflow-runs/run-step-phase';

/**
 * The whole-workflow runs this browser started and has not closed, by approval id. The Canvas keeps its workflow id across a reload
 * (`domain/editor-persistence.ts`), so a run of the shown workflow is followed at once (a read-only status request, never a send; when that
 * read needs the session's wallet sign-in, the owner's own click on "Load workflow progress" asks for it). A run of another workflow is never
 * offered in the operating interface (it would mix a previous execution into the current one): it stays in My Workflows, where opening that
 * workflow follows its run here (a batch in the wallet is read back and reported), and its server-side record keeps being reconciled. Kept
 * until the owner closes or ends the run.
 * `sent`: the batch id the wallet answered `wallet_sendCalls` with, kept the moment it answers — the wallet holds that batch from then on, so
 * FloFi reads it back and never asks the wallet to send that group again (even a wallet that ignores the app-provided EIP-5792 id).
 */
const STORAGE_KEY = 'flofi.editor-workflow-runs.v2';
type Stored = { readonly workflowId: string; readonly approvalId: string; readonly workflowHash: string; readonly owner: string; readonly revision: number;
  readonly at: string; readonly hidden?: boolean;
  /** `attempt`: wallet_sendCalls was called and has not answered (yet) — the wallet may hold the batch under the group's own id. `nonce`:
   *  which send wrote it, so a send clears only its own attempt, never one another tab of this browser wrote for the same group. */
  readonly sent?: { readonly group: number; readonly batchId: string; readonly attempt?: boolean; readonly nonce?: string; readonly payment?: boolean } };
const STORED_LIMIT = 16;
const readAll = (): Stored[] => {
  try {
    const v = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '[]') as unknown;
    return Array.isArray(v) ? v.filter((x): x is Stored => Boolean(x) && typeof (x as Stored).approvalId === 'string' && typeof (x as Stored).workflowId === 'string'
      && typeof (x as Stored).owner === 'string') : [];
  } catch { return []; }
};
// Forgetting or evicting a workflow hides its pointer. A live payment attempt must still stop another tab (and /approve) from sending again.
const writeAll = (all: readonly Stored[]) => {
  const visible = all.filter(s => !s.hidden);
  const hidden = [...all.filter(s => s.hidden), ...visible.slice(STORED_LIMIT)].filter(s => s.sent?.payment).map(({ approvalId, sent }) =>
    ({ approvalId, sent, hidden: true, workflowId: '', workflowHash: '', owner: '', revision: 0, at: '' }));
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify([...visible.slice(0, STORED_LIMIT), ...hidden])); } catch { /* tab only */ }
};
const storedRun = (approvalId: string): Stored | null => readAll().find(s => s.approvalId === approvalId) ?? null;
const putStored = (value: Stored) => writeAll([value, ...readAll().filter(s => s.approvalId !== value.approvalId)]);
const dropStored = (approvalId: string | null) => { if (approvalId) writeAll(readAll().filter(s => s.approvalId !== approvalId)); };
/**
 * /approve's record of the batches IT handed to the owner's wallet (`workflow-run-panel.tsx`, `BATCH_ATTEMPTS_KEY`; same origin, so the same
 * storage): `${approvalId}:${group}` → { at, batchId?, nonce? }. The Editor links to /approve for the same run, and a wallet that ignores the
 * app-provided EIP-5792 id cannot tell either page that it already holds a batch: before this page hands a group to the wallet it treats an
 * attempt there exactly like its own — the batch id the wallet answered with is read back, an unanswered request is never sent again. Read only
 * (/approve clears its own). `batchId` null: the wallet never answered there.
 */
const APPROVE_ATTEMPTS_KEY = 'flofi.approve-batch-attempts.v1';
const approveAttempt = (approvalId: string, group: number): { readonly batchId: string | null } | null => {
  try {
    const all = JSON.parse(localStorage.getItem(APPROVE_ATTEMPTS_KEY) ?? '{}') as unknown;
    const found = all && typeof all === 'object' ? (all as Record<string, unknown>)[`${approvalId}:${group}`] : undefined;
    if (found === undefined || found === null) return null;
    // Anything but a usable batch id reads as a request the wallet never answered (fail closed: never sent again from here).
    const batchId = (found as { batchId?: unknown }).batchId;
    return { batchId: typeof batchId === 'string' && batchId ? batchId : null };
  } catch { return null; }
};
/** A batch handed to the wallet for this group (by this page or /approve) that the run has not recorded: read back, never sent again. */
const handedOver = (approvalId: string, group: number) => storedRun(approvalId)?.sent?.group === group || approveAttempt(approvalId, group) !== null;
/** Status refusals after which the stored run no longer exists for this browser; any other refusal keeps the pointer (e.g. a sign-in expired). */
const FORGOTTEN = /_NOT_FOUND$/;
/** A Review that failed for a moment (rate limit, RPC): reviewing again is the way forward, not the step-by-step path. */
const TRANSIENT_REVIEW_FAILURE: ReadonlySet<string> = new Set(['EDITOR_REVIEW_RATE_LIMITED', 'USER_FUNDED_RPC_UNAVAILABLE', 'HANDOFF_RATE_LIMITED',
  'EVM_WALLET_REQUIRED', 'EDITOR_EXECUTION_FAILED',
  // KAN-20: a Solana Batch Payment without a connected Solana mainnet wallet keeps its action open (connecting one is the way forward), and an
  // earlier request that can still land for a short time is waited out (trying again in a minute is the way forward): never a Review refusal.
  // MASTER-003 (P03): the same for a group of Solana steps, also while the chain cannot be asked yet.
  'SOLANA_WALLET_REQUIRED', 'SOLANA_BATCH_PAYMENT_EARLIER_REQUEST_LIVE', 'SOLANA_GROUP_EARLIER_REQUEST_LIVE', 'SOLANA_GROUP_EARLIER_REQUEST_UNPROVEN']);
/**
 * Review refusals no retry changes that each step's own owner-signed flow handles itself (it re-checks, simulates and reviews its step): the
 * workflow is offered step by step instead of a batch that can never be prepared (the same codes a due group resumes step by step for).
 */
const STEP_BY_STEP_REFUSALS: ReadonlySet<string> = new Set(['USER_FUNDED_SIMULATION_UNAVAILABLE', 'SIMULATION_SWAP_OUTPUT_SHORT', 'USER_FUNDED_DEADLINE_UNAVAILABLE',
  'TOKEN_METADATA_MISMATCH', 'CONTRACT_CODE_MISSING',
  // MASTER-002 (P01): a step that pays the owner's own address never runs inside FloFi Wallet's own batch; its own flow sends it.
  'WALLET_BATCH_CALLS_ACCOUNT',
  // ADR-0010 §5 (review Z1): a short-ETH Robinhood Chain batch of swaps: each swap can pay its own fee in tokens through 0x Gasless, step by step.
  'USER_FUNDED_GASLESS_REQUIRES_STEP_MODE']);
/** Whether a whole-workflow Review sends the owner to the step-by-step path: it planned one, or refused the batch for good. */
export const reviewOffersStepByStep = (review: Pick<EditorExecutionReview, 'mode' | 'refusal'>) =>
  review.mode === 'STEP_BY_STEP' || (review.refusal !== null && STEP_BY_STEP_REFUSALS.has(review.refusal.code));
/** FE-BATCH-04: why a lone Batch Payment's whole-workflow action is closed, in plain words (catalog keys). */
export const BATCH_RUN_BLOCKED: Readonly<Record<'CHECKING' | 'SIGN_IN' | 'UNAVAILABLE' | 'HELD' | 'ATOMIC_ONLY', string>> = {
  CHECKING: 'Checking whether this Batch Payment can run here…',
  SIGN_IN: 'Sign in to your FloFi account to simulate and run this Batch Payment.',
  UNAVAILABLE: 'Batch Payment cannot run on this FloFi deployment yet. Nothing was signed or sent.',
  HELD: 'This Batch Payment cannot be simulated right now. Nothing was signed or sent.',
  ATOMIC_ONLY: 'This Batch Payment runs only as one atomic approval in your wallet (every payment, or none), and that is not available here. Nothing was signed or sent.',
};
/**
 * BUILD-FLOFI-BATCH-PAYMENT-AND-MCP-HARDENING-001 (FE-BATCH-04): a lone Batch Payment has no per-card flow: it runs only as this whole-workflow run, one
 * atomic wallet authorization (never split into separate transfers). Why that path cannot simulate it here (a `BATCH_RUN_BLOCKED` message), or null
 * while it can, or once its run exists. The Editor then shows this action closed with the reason, never another runtime's Simulate. Each reason is
 * the state's own:
 *
 *   HELD         the Editor holds this path right now (`held`: a restore, or an execution of this visit on another path), a Review that failed for a
 *                reason no retry changes, or an availability answer that failed for a moment: never "this deployment cannot"
 *   ATOMIC_ONLY  only a Review proves the one atomic approval is not available here (it planned step by step, or refused the batch for good)
 *   SIGN_IN      no FloFi account session, whether the availability answer or the Review says so
 *   CHECKING     the availability answer has not arrived
 *   UNAVAILABLE  this deployment answered that the path is off
 *
 * A Review that failed for a moment (`TRANSIENT_REVIEW_FAILURE`) keeps the action open: reviewing again is the way forward.
 */
export function batchPaymentRunBlocked(state: Pick<EditorWorkflowRunState, 'started' | 'available' | 'canReview' | 'availability' | 'review' | 'error' | 'held'>): string | null {
  if (state.started) return null;
  if (state.held) return BATCH_RUN_BLOCKED.HELD;
  if (state.review && reviewOffersStepByStep(state.review)) return BATCH_RUN_BLOCKED.ATOMIC_ONLY;
  if (state.error === 'ACCOUNT_SESSION_REQUIRED' || state.availability?.code === 'ACCOUNT_SESSION_REQUIRED') return BATCH_RUN_BLOCKED.SIGN_IN;
  // An error without a Review is the Review's own failure (an error beside a Review, e.g. an authorization refused, leaves it to be reviewed again).
  if (state.canReview) return !state.review && state.error !== null && !TRANSIENT_REVIEW_FAILURE.has(state.error) ? BATCH_RUN_BLOCKED.HELD : null;
  if (state.availability && !state.availability.known) return BATCH_RUN_BLOCKED.CHECKING;
  const code = state.availability?.code ?? null;
  if (!state.available) return code !== null && TRANSIENT_REVIEW_FAILURE.has(code) ? BATCH_RUN_BLOCKED.HELD : BATCH_RUN_BLOCKED.UNAVAILABLE;
  return BATCH_RUN_BLOCKED.HELD;
}
/**
 * Wallet answers that prove nothing was sent: the request was declined, or never made (no wallet, the network switch or account check failed,
 * or this browser could not keep its "handed to the wallet" record, WALLET_ATTEMPT_UNRECORDABLE).
 */
const NOTHING_SENT: ReadonlySet<string> = new Set(['WALLET_REQUEST_REJECTED', 'WALLET_WRONG_NETWORK', 'EVM_WALLET_NOT_FOUND', 'WALLET_BATCH_NOT_SENT',
  'WALLET_ACCOUNT_MISMATCH', 'WALLET_ATTEMPT_UNRECORDABLE', 'GAS_SPONSORSHIP_WALLET_UNSUPPORTED', ...CIRCLE_NOTHING_SENT]);
/**
 * The run already recorded ANOTHER batch id (or other transactions) for the group than the one this browser reports: the group may have
 * executed twice. The server refuses and logs it; it is shown as such, never as "not recorded yet" and never as "nothing was sent".
 */
const ANSWER_MISMATCH = 'WALLET_BATCH_ANSWER_MISMATCH';
/**
 * The owner's wallet answered (or reported) a batch for a group FloFi had already stopped while that batch was unanswered (WALLET_BATCH_OUTCOME_UNKNOWN):
 * the run cannot record it any more (the group is closed) and the server logged it. The batch may have executed: shown as such, never as "not
 * recorded yet", "nothing was sent" or dropped silently.
 */
const ANSWERED_AFTER_STOP = 'WALLET_BATCH_ANSWERED_AFTER_STOP';
/** Refusals of a recorded answer or a report that say something about the batch itself: shown as they are, never replaced. */
const ANSWER_REFUSALS: readonly string[] = [ANSWER_MISMATCH, ANSWERED_AFTER_STOP];
/**
 * The server prepared no second batch while the one it handed out can still execute (`PREPARED_MIN_REMAINING_MS`). The panel words it from the
 * refused group's own state (`refusalSettled`, `refusedGroup`).
 */
const PREPARED_STILL_VALID_CODE = 'USER_FUNDED_PREPARED_STILL_VALID';
/**
 * How long a NEW wallet batch preparation stays executable: mirrors `EVM_PREPARED_TTL_MS` (user-funded/groups.ts, server code this page does not
 * import). The server prepares a new one only while the run's window outlasts it (workflow-runs/service.ts, `preparedHorizonMs`), so this page
 * offers to ask for a fresh request only then.
 */
export const BATCH_PREPARATION_VALIDITY_MS = 10 * 60_000;
/** Step and group states whose own words already say what the wallet answered or the chain decided. */
const ANSWERED_STATES: readonly string[] = ['AUTHORIZED', 'SUBMITTED', 'UNCERTAIN', 'RECONCILED', 'FAILED'];
/**
 * A USER_FUNDED_PREPARED_STILL_VALID refusal is over for its group once the wallet answered it (an answered state, or signed) — the group's own
 * state says what happened — or once FloFi stopped it while its batch was unanswered (WALLET_BATCH_OUTCOME_UNKNOWN): the run's "may have
 * executed" note says what may have happened. Never "stays valid … try again" for either.
 */
const refusalSettled = (g: { readonly state: string; readonly signed: boolean; readonly code: string | null }) =>
  g.signed || ANSWERED_STATES.includes(g.state) || g.code === WALLET_BATCH_OUTCOME_UNKNOWN;
/**
 * BUILD-FLOFI-SINGLE-CARD-ONE-CONFIRMATION-001 (final wallet-execution review): every `wallet_getCallsStatus` read is bounded like an observation.
 * An unanswered read rejects after OBSERVATION_TIMEOUT_MS and each caller treats it exactly as it treats a failed read (still pending, read back
 * later): it never sends anything, so the panel's actions are never held for good by a wallet that does not answer.
 */
function batchStatus(batchId: string, chain?: string) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([chain ? walletBatchHashes(batchId, chain) : walletBatchHashes(batchId),
    new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('WALLET_STATUS_TIMEOUT')), OBSERVATION_TIMEOUT_MS); })])
    .catch(cause => {
      // Unknown id (undefined) is distinct from pending (null). A conflicting payment answer must never enable a send.
      if (chain && cause instanceof Error && cause.message === 'WALLET_BATCH_STATUS_MISMATCH') throw cause;
      return undefined;
    }).finally(() => clearTimeout(timer));
}
const CODE = /^[A-Z][A-Z0-9_:]{2,100}$/;
const codeOf = (cause: unknown) => cause instanceof Error && CODE.test(cause.message) ? cause.message
  : (cause as { code?: unknown } | null)?.code === 4001 ? 'WALLET_REQUEST_REJECTED' : 'EDITOR_EXECUTION_FAILED';
const OPEN_RUN = ['PENDING', 'RUNNING', 'ATTENTION', 'HALTED'];
/** A USDC amount (6 decimals) as the owner reads it, rounded up (a cap is never understated). */
const usdcText = (units: bigint | string) => feeAmountText(String(units), 'token', { symbol: 'USDC', decimals: 6 });
const EVM_MAINNETS: readonly string[] = EVM_NETWORKS.profiles.map(({ chain }) => chain);
/** KAN-20: Solana mainnet-beta, the one cluster a Solana Batch Payment runs on. */
const SOLANA_MAINNET = SOLANA_MAINNET_TRANSFER.chain;
/**
 * KAN-20: whether a Canvas workflow runs here with the owner's SOLANA wallet: every financial node is a Batch Payment on Solana mainnet (the lone
 * Batch Payment card). A client hint only: the server re-validates it from the canonical composition (EDITOR_WORKFLOW_SOLANA_BATCH_ONLY). Any other
 * Solana workflow keeps its per-step path, and a workflow mixing EVM and Solana steps is not run in place, exactly as before.
 */
export function solanaBatchWorkflow(workflow: unknown): boolean {
  const nodes = (workflow as { nodes?: readonly { readonly actionType?: unknown; readonly chainId?: unknown }[] } | null)?.nodes ?? [];
  const financial = nodes.filter(n => typeof n?.actionType === 'string' && !n.actionType.startsWith('mock-'));
  return financial.length > 0 && financial.every(n => n.actionType === BATCH_PAYMENT_ACTION && n.chainId === SOLANA_MAINNET);
}
/**
 * KAN-20 (design 2.4): the wallet that executed a lone card's workflow run, as the Editor's executed record keeps it: the run's own fee payer, an EVM
 * address lower-cased and a Solana (base58) address exactly as it is (letter case matters: lower-casing would name another wallet).
 */
export const executedRunOwner = (feePayer: string | null | undefined): string | null => feePayer ? feePayer.startsWith('0x') ? feePayer.toLowerCase() : feePayer : null;
/** A recipient is the reviewed owner's own wallet: an EVM address compared case-insensitively, a Solana (base58) address exactly. */
const ownWallet = (recipient: string, owner: string) => /^0x/i.test(owner) ? recipient.toLowerCase() === owner.toLowerCase() : recipient === owner;

export type EditorRunPhase = 'idle' | 'reviewing' | 'reviewed' | 'authorizing' | 'proving' | 'confirm-update' | 'wallet' | 'confirming' | 'running' | 'done';
export type EditorWorkflowRunState = {
  readonly available: boolean; readonly phase: EditorRunPhase; readonly review: EditorExecutionReview | null; readonly error: string | null;
  /**
   * FE-BATCH-04: this deployment's answer about the whole-workflow path (`known` false until it arrives; `code` its closed reason when unavailable,
   * e.g. ACCOUNT_SESSION_REQUIRED). Absent: a state without it.
   */
  readonly availability?: { readonly known: boolean; readonly code: string | null };
  /**
   * FE-BATCH-04: the Editor holds this path off right now: its `enabled` input is false (in the Editor's workspace, a restore or an execution of this
   * visit on another path). Not the deployment's answer, which is `availability`.
   */
  readonly held?: boolean;
  readonly run: RunView | null;
  /**
   * BUILD-FLOFI-LIVE-CANVAS-WALLET-ACTIVITY-001: the Canvas workflow (id and revision) this tab's OWN shown run was authorized for, from its stored
   * record; null for no run. Read-only presentation input (`domain/canvas-execution.ts`).
   */
  readonly authorizedFor?: { readonly workflowId: string; readonly revision: number } | null;
  /** What the wallet would be asked that the owner has not accepted in this tab: a minimum below the accepted one, or (no Review in memory,
   *  e.g. after a reload, or a step quoted only when due) a minimum or recipient never shown. Confirmed before the wallet is asked.
   *  Review UX1 (ADR-0010): `fee` — a Circle-paid group's USDC cap above the one the owner accepted (`code` CIRCLE_FEE_CAP_ROSE_CONFIRM, `index`
   *  the group's), or one this tab never showed (`reviewed` null). */
  readonly updated: readonly { readonly index: number; readonly kind: 'minimum' | 'recipient' | 'fee'; readonly reviewed: string | null; readonly now: string;
    readonly code?: string }[];
  /** A run of this workflow exists (started here or found after a reload): the per-step path must not start this workflow again. */
  readonly started: boolean;
  /** The whole workflow runs here as wallet-grouped authorization (the review says so); otherwise the Editor keeps its step-by-step path. */
  readonly grouped: boolean;
  /** A batch this browser handed to the wallet that the run has not recorded yet: it is read back, never sent again, and the run is not ended. */
  readonly unrecorded: boolean;
  /**
   * The group a USER_FUNDED_PREPARED_STILL_VALID refusal on screen is about (the one this tab asked to prepare): the refusal is dated and retired
   * from that group's own state, also once it left PREPARED. Absent: the panel dates it from the run view's prepared wallet batches.
   */
  readonly refusedGroup?: number | null;
  /** The panel has something to show: this workflow's Review or run. */
  readonly visible: boolean;
  /**
   * The Editor's step-by-step path is the honest way to run this workflow: the Review says it cannot be grouped, this network's RPC cannot
   * simulate the batch, or the whole-workflow path cannot run here at all. NOT for a safety refusal (an unsafe health factor, a swap below its
   * minimum, a failing call, too little gas money): the workflow must change first, or it would run half way step by step.
   */
  readonly stepByStep: boolean;
  /** This tab follows a run it cannot load (another wallet, an expired sign-in): the owner may forget it in this browser, explicitly. */
  readonly unloaded: boolean;
  /** This workflow can be reviewed and authorized here (the path is on and the Editor shows a multi-step workflow not started step by step). */
  readonly canReview: boolean;
  /**
   * Review UX4 (ADR-0010 §3): a Circle-paid request is being signed — `stage` 1 while its USDC permit is asked (at most `cap`, in USDC units), 2
   * once FloFi's permit step answered with the operation to sign. Null otherwise (absent: a state without it).
   */
  readonly signing?: CircleSigning | null;
  /**
   * P05: FloFi's consent card before FloFi Wallet is asked anything for a Batch Payment (its EIP-7702 operation, the fee in USDC through Circle), and
   * whether the owner chose "Not now" (nothing sent; it can be authorized again). Absent: a state without it.
   */
  readonly consent?: { readonly offer: CircleConsentOffer; readonly answer: (agreed: boolean) => void } | null; readonly declined?: boolean;
  /** KAN-20: whose wallet this path reviews and authorizes with: 'solana' for a Solana Batch Payment workflow, else 'eip155'. Absent: EVM. */
  readonly namespace?: 'eip155' | 'solana';
  /**
   * Review UX1: the run prepared its first group with another fee mechanism than the Review (GAS_MECHANISM_CHANGED_REVIEW_REQUIRED): this run is
   * ended (nothing of it was signed) and the workflow reviewed again, in one action. Absent: a state without it.
   */
  endAndReview?(): Promise<void>;
  /** A HALTED run stopped at a group nothing was signed for: it continues (as a batch again, or through each step's own flow). */
  resume(): Promise<void>;
  startReview(): Promise<void>; authorize(): Promise<void>; confirmUpdate(): Promise<void>; authorizeDue(): Promise<void>; checkWallet(interactive?: boolean): Promise<void>; end(): Promise<void>;
  dismiss(): void;
};

/**
 * The Editor's whole-workflow run for this Canvas workflow and connected EVM wallet. `enabled`: the Editor shows a multi-step sequence that has not
 * started through its per-step path in this visit — or (BUILD-FLOFI-SINGLE-CARD-ONE-CONFIRMATION-001, `single`) ONE financial card the user-funded
 * execution groups can build, which runs here as a workflow run of that one step only where the deployment's database accepts one-step runs
 * (the availability's `singleStep`); otherwise the card keeps its own flow, exactly as before.
 */
export function useEditorWorkflowRun(input: { readonly conversationId?: string | undefined; readonly workflow: { readonly workflowId: string; readonly revision: number }; readonly evmAccount: string | null;
  /** KAN-20: the connected Solana wallet on Solana mainnet (Phantom or Solflare), exactly as the wallet reports it; null or absent: none. */
  readonly solanaAccount?: string | null;
  /** The same connected wallet's name (`walletProfile`): what it can sign. Absent: the remembered choice, as before. */
  readonly solanaWallet?: string | null;
  readonly enabled: boolean; readonly single?: boolean }): EditorWorkflowRunState {
  const { workflow, evmAccount } = input;
  // KAN-20: a Solana Batch Payment workflow is reviewed and authorized with the owner's Solana wallet; every other workflow exactly as before.
  const namespace: 'eip155' | 'solana' = solanaBatchWorkflow(workflow) ? 'solana' : 'eip155';
  const owner = namespace === 'solana' ? input.solanaAccount ?? null : evmAccount;
  const [availability, setAvailability] = useState<{ readonly enabled: boolean; readonly singleStep: boolean; readonly known?: boolean; readonly code?: string | null }>({ enabled: false, singleStep: false });
  const available = availability.enabled;
  // A single card is reviewed and authorized here only where one-step runs exist. A run of this workflow already stored in this browser is
  // followed whatever that answer (or before it arrives): a started card is never offered again through its own flow.
  const followable = input.enabled;
  const enabled = followable && (!input.single || availability.singleStep);
  const [phase, setPhase] = useState<EditorRunPhase>('idle');
  const [review, setReview] = useState<EditorExecutionReview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [run, setRun] = useState<RunView | null>(null);
  const [approvalId, setApprovalId] = useState<string | null>(null);
  const [updated, setUpdated] = useState<EditorWorkflowRunState['updated']>([]);
  // A HALTED run no longer asks the updated minimums (Resume or End takes over): their notice goes with the question.
  useEffect(() => { if (run?.state === 'HALTED' && phase !== 'confirm-update' && updated.length) setUpdated([]); }, [run?.state, phase, updated.length]);
  // Read once per step advance or settlement, including a terminal run restored directly.
  const seenState = useRef<string | null>(null);
  useEffect(() => {
    if (!run) return;
    const terminal = ['COMPLETED', 'HALTED', 'FAILED', 'ATTENTION'].includes(run.state);
    const progress = JSON.stringify([run.workflowRunId, run.currentStep, terminal ? run.state : null]);
    if (seenState.current === progress) return;
    const previous = seenState.current;
    seenState.current = progress;
    if (previous || terminal) revalidatePortfolio();
  }, [run]);
  const pendingSend = useRef<{ approvalId: string; index: number } | null>(null);
  /** `refusedGroup`, also as a ref: a status update retires the refusal once that group was answered or stopped (`refusalSettled`). */
  const [refusedGroup, setRefusedGroup] = useState<number | null>(null);
  const stillValidGroup = useRef<number | null>(null);
  const refusedFor = (index: number | null) => { stillValidGroup.current = index; setRefusedGroup(index); };
  /** The minimum the owner accepted for each step (the reviewed one, or an update they confirmed): the wallet is never asked for less. */
  const accepted = useRef<Map<number, ReviewAmount>>(new Map());
  const offered = useRef<Map<number, ReviewAmount>>(new Map());
  /** The recipient the owner accepted for each transfer step (the reviewed one, or one confirmed after a reload). */
  const acceptedRecipients = useRef<Map<number, string>>(new Map());
  const offeredRecipients = useRef<Map<number, string>>(new Map());
  /** Review UX1: the USDC cap the owner accepted for each Circle-paid group (the reviewed one, or a higher one they confirmed), by group index. */
  const acceptedCaps = useRef<Map<number, bigint>>(new Map());
  const offeredCaps = useRef<Map<number, bigint>>(new Map());
  /** Review UX4: which of a Circle-paid request's two signatures the wallet is asked for now. */
  const [signing, setSigning] = useState<CircleSigning | null>(null);
  /** P05: the open consent card and its answer (null: the owner left this workflow without answering; nothing is withdrawn or signed). */
  const [consentOffer, setConsentOffer] = useState<CircleConsentOffer | null>(null), [declined, setDeclined] = useState(false);
  const consentAnswer = useRef<((agreed: boolean | null) => void) | null>(null);
  const answerConsent = (agreed: boolean | null) => { const resolve = consentAnswer.current; consentAnswer.current = null; setConsentOffer(null); resolve?.(agreed); };
  const askConsent = (offer: CircleConsentOffer) => new Promise<boolean | null>(resolve => { consentAnswer.current = resolve; setConsentOffer(offer); });
  const runRef = useRef<RunView | null>(null);
  const paymentRun = useRef<string | null>(null);
  const reviewRef = useRef<EditorExecutionReview | null>(null);
  /** The exact Canvas workflow the Review describes: Authorize starts THIS one (the server refuses any other hash). */
  const reviewedWorkflow = useRef<unknown>(null);
  const [unrecorded, setUnrecorded] = useState(false);
  /**
   * This tab's copy of the shown run's stored record (written at Authorize, or found for this workflow): the "handed to the
   * wallet" marker is written into it when the browser's own record is gone (e.g. evicted by newer runs), so no send ever goes without one.
   */
  const record = useRef<Stored | null>(null);
  const acting = useRef(false);
  /** Mirrors `acting` as state so a workflow switch deferred during an action is applied once the action ends. */
  const [actingNow, setActingNow] = useState(false);
  const proof = useWalletProof(namespace, namespace === 'solana' ? 'solana:mainnet' : undefined);
  /** KAN-20: the wallet sign-in this path asks for (once per session; it authorizes no transaction), and the refusal that asks for it. */
  const proveOwner = () => namespace === 'solana' ? proof.proveSolana() : proof.proveEvm();
  const PROOF_REQUIRED = namespace === 'solana' ? 'SOLANA_WALLET_PROOF_REQUIRED' : 'EVM_WALLET_PROOF_REQUIRED';
  const workflowSnapshot = useRef<unknown>(workflow);
  workflowSnapshot.current = workflow;
  // The EVM chains this workflow uses: the only ones the wallet is asked about. A workflow without any EVM step (Solana only) is not reviewed
  // here — this path needs the owner's EVM wallet — and keeps the Editor's per-step path instead of a dead end.
  const chains = (workflow as { nodes?: readonly { chainId?: string }[] }).nodes?.map(n => n.chainId ?? '') ?? [];
  const evmChains = [...new Set(chains.filter(c => c.startsWith('eip155:')))];
  const evmWorkflow = evmChains.length > 0 && !chains.some(c => c.startsWith('solana:'));
  const runnable = evmWorkflow || namespace === 'solana';
  // Re-read when the wallet changes (a FloFi sign-in usually comes with it): without an account session the step-by-step path stays primary.
  // MASTER-003 P13: reads no longer wait for each other, so an answer asked for the previous wallet never replaces this one's.
  useEffect(() => {
    let live = true;
    void pageRead('editor-execution', editorWorkflowExecutionAvailability).then(r => { if (live) setAvailability({ enabled: r.enabled, singleStep: r.enabled && r.singleStep === true, known: true, code: r.code ?? null }); })
      .catch(() => { if (live) setAvailability({ enabled: false, singleStep: false, known: true, code: 'EDITOR_EXECUTION_FAILED' }); });
    return () => { live = false; };
  }, [owner]);
  // A Review describes one workflow revision and one wallet: any edit or wallet change makes it stale (nothing was started).
  const reviewKey = `${input.conversationId ?? ''}:${workflow.workflowId}:${workflow.revision}:${owner ?? ''}`;
  const reviewedFor = useRef<string | null>(null), consentFor = useRef<string | null>(null);
  const currentKey = useRef(reviewKey);
  currentKey.current = reviewKey;
  useEffect(() => {
    // A card left open by another workflow, revision or wallet is closed unanswered, so the action waiting for it ends (nothing was signed).
    if (consentFor.current !== null && consentFor.current !== reviewKey) { consentFor.current = null; answerConsent(null); }
    if (reviewedFor.current !== null && reviewedFor.current !== reviewKey && !approvalId) { reviewRef.current = null; setReview(null); setPhase('idle'); setError(null); setUpdated([]); reviewedFor.current = null; }
    if (failedFor.current !== null && failedFor.current !== reviewKey && !approvalId) { setError(null); failedFor.current = null; }
  }, [reviewKey, approvalId]);

  const adopt = useCallback((proposal: ClaimedProposal) => {
    const r = proposal.view.workflowRun?.run ?? null;
    if (!r) return;
    setRun(r); runRef.current = r;
    paymentRun.current = proposal.view.workflowRun?.plan?.confirmEachStep?.reason === 'BATCH_PAYMENT_REQUIRES_ATOMIC_EXECUTION' ? r.approvalId : null;
    // A finished run stays shown (after a reload too) until the owner closes it: the same workflow is never offered again by accident.
    if (!OPEN_RUN.includes(r.state)) { setPhase('done'); setUnrecorded(false); }
    // A status poll never hides what the owner is being asked (the wallet prompt, or an updated minimum to confirm).
    // An updated minimum is no longer asked once the run HALTED (it would only be refused): the run's own controls take over.
    else if (r.state !== 'PENDING') setPhase(current => current === 'confirm-update' && r.state === 'HALTED' ? 'running'
      : ['wallet', 'confirming', 'confirm-update', 'authorizing', 'proving'].includes(current) ? current : 'running');
    // A batch handed to the wallet (from here or /approve) for a group the run still shows prepared: not recorded yet.
    setUnrecorded(r.groups.some(g => g.state === 'PREPARED' && g.strategy === 'EVM_WALLET_BATCH' && handedOver(r.approvalId, g.index)));
    // A USER_FUNDED_PREPARED_STILL_VALID refusal whose group the wallet answered since (or FloFi stopped with its batch unanswered) is over: it
    // stops being shown, and no longer holds back reading an answered batch back from the wallet (the recovery waits while an error is shown).
    const refused = stillValidGroup.current === null ? undefined : r.groups.find(g => g.index === stillValidGroup.current);
    if (refused && refusalSettled(refused)) { refusedFor(null); setError(e => e === PREPARED_STILL_VALID_CODE ? null : e); }
  }, []);
  /** The key of a Review that failed: a Canvas edit or a wallet change clears its error (the cause may be fixed). */
  const failedFor = useRef<string | null>(null);
  const authorizedRevision = useRef<number | null>(null);
  /** Clears what this tab shows (the stored runs are kept). */
  const resetView = () => {
    pendingSend.current = null; reviewedFor.current = null;
    setApprovalId(null); setRun(null); runRef.current = null; setReview(null); reviewRef.current = null; reviewedWorkflow.current = null; setPhase('idle');
    setError(null); setUpdated([]); recovered.current = null; setUnrecorded(false); authorizedRevision.current = null; setDeclined(false);
    accepted.current = new Map(); acceptedRecipients.current = new Map(); acceptedCaps.current = new Map(); failedFor.current = null; record.current = null; refusedFor(null);
  };
  // ONE effect resolves what this tab shows for the Canvas workflow, so a workflow switch and the lookup of its run can never race:
  //   another workflow opened in place (e.g. from the library): the previous one's Review and run stop being shown (both stay stored) — once
  //   the action in flight, if any, has ended; then
  //   a run of THIS workflow started earlier (this tab, a reload of a saved workflow, another tab) is followed, read from the server. A run of
  //   ANOTHER workflow is not offered here: previous executions are in My Workflows, never mixed into the current workflow.
  const shownConversation = useRef(input.conversationId);
  const plan = `${input.conversationId ?? ''}:${workflow.workflowId}`, shownPlan = useRef(plan); shownPlan.current = plan;
  const shownWorkflow = useRef(workflow.workflowId);
  useEffect(() => {
    if (shownWorkflow.current !== workflow.workflowId || shownConversation.current !== input.conversationId) {
      if (actingNow) return;
      shownConversation.current = input.conversationId;
      shownWorkflow.current = workflow.workflowId;
      resetView();
      if (approvalId) return; // `approvalId` becomes null: the lookup runs on the next pass
    }
    if (approvalId) return;
    const mine = readAll().find(s => !s.hidden && s.workflowId === workflow.workflowId) ?? null;
    if (!mine || !followable) return;
    setApprovalId(mine.approvalId); authorizedRevision.current = mine.revision; record.current = mine;
    // A refusal never forgets the run: the server answers "not found" also when this browser's wallet sign-in expired or another wallet is
    // signed in, so the pointer stays (and the same workflow is never authorized a second time) until the run loads or the owner forgets it.
    // A status answer for a workflow or run no longer shown is dropped.
    // Setting approvalId rerenders immediately. The stored pointer, not the
    // effect lifetime, identifies this outstanding read across that rerender.
    void workflowRunStatusHandoff(mine.approvalId).then(result => {
      // The run is this workflow's own whichever wallet the page has by then (after a reload it comes back meanwhile): only another workflow or conversation, or a run already read, drops the answer.
      if (record.current !== mine || shownPlan.current !== plan || runRef.current) return;
      if (result.ok) adopt(result.value);
      else setError(FORGOTTEN.test(result.code) || result.code === PROOF_REQUIRED ? 'EDITOR_RUN_SIGN_IN_REQUIRED' : result.code);
    }).catch(() => undefined);
  }, [followable, workflow.workflowId, input.conversationId, approvalId, adopt, actingNow]);
  // Status poll while the run is open (the server observes the chain exactly as its worker does; nothing is resolved or sent by a poll).
  useVisiblePoll({ due: Boolean(approvalId && run && OPEN_RUN.includes(run.state)), id: approvalId, everyMs: 4_000, read: async stopped => {
    if (!approvalId) return;
    const result = await workflowRunStatusHandoff(approvalId);
    if (stopped()) return;
    // BUILD-FLOFI-WALLET-PARITY-MASTER-001 (P11): an ended wallet sign-in is said, as on the first load, instead of leaving the run frozen on its last state; the
    // notice ends with the next answer. Any other refusal is a read that did not answer.
    if (result.ok) { adopt(result.value); setError(shown => shown === 'EDITOR_RUN_SIGN_IN_REQUIRED' ? null : shown); }
    else if (FORGOTTEN.test(result.code) || result.code === PROOF_REQUIRED) setError('EDITOR_RUN_SIGN_IN_REQUIRED');
  } });

  async function guard(work: () => Promise<void>) {
    if (acting.current) return; acting.current = true; setActingNow(true); setError(null); refusedFor(null);
    try { await work(); } catch (cause) { setError(codeOf(cause)); setPhase(p => p === 'wallet' || p === 'confirming' ? 'running' : p === 'reviewing' ? 'idle' : p === 'authorizing' || p === 'proving' ? runRef.current ? 'running' : 'reviewed' : p); }
    finally { acting.current = false; setActingNow(false); }
  }
  // KAN-20: a Solana Batch Payment reports only the chosen Solana wallet (FloFi Wallet, Phantom or Solflare signs its ONE transaction).
  const profileFor = async (chains: readonly string[]) => namespace === 'solana' ? walletProfile(null, [SOLANA_MAINNET], true, input.solanaWallet ?? undefined) : walletProfile(evmAccount, chains, false);
  /** P10: FloFi Wallet not ready here (Privy still loading, or its session ended) is said before a run or a prepared group exists. */
  const assertSigner = () => { const issue = floFiSignerIssue(namespace === 'solana' ? 'solana' : 'evm', owner); if (issue) throw new Error(issue); };

  const runReview = () => guard(async () => {
    // Never while a run is shown: the Review would be read against another run's facts.
    if (approvalId) return;
    await reviewNow();
  });
  /** The whole-workflow Review of the Canvas workflow (never while a run is shown: `runReview`, and `endAndReview` once its run was closed). */
  async function reviewNow() {
    if (!owner) { failedFor.current = currentKey.current; throw new Error(namespace === 'solana' ? 'SOLANA_WALLET_REQUIRED' : 'EVM_WALLET_REQUIRED'); }
    setPhase('reviewing'); setUpdated([]);
    // The wallet is asked what it can do on FloFi's EVM mainnets (`wallet_getCapabilities` shows no prompt); the server keeps only this workflow's.
    const key = currentKey.current, reviewing = workflowSnapshot.current;
    failedFor.current = null;
    const result = await reviewEditorWorkflow(reviewing, owner, await profileFor(namespace === 'solana' ? [SOLANA_MAINNET] : evmChains.length ? evmChains : EVM_MAINNETS));
    // A Review of a revision (or wallet) that changed while it was made describes nothing current: it is dropped, never authorized.
    if (currentKey.current !== key) { setPhase('idle'); return; }
    if (!result.ok) { failedFor.current = key; throw new Error(result.code); }
    reviewedFor.current = key; reviewRef.current = result.value; reviewedWorkflow.current = reviewing; setReview(result.value); setPhase('reviewed');
  }
  /** Hands a prepared group to the owner's wallet and relays the answer; a batch is then followed until the wallet reports its transactions. */
  async function sendPrepared(id: string, index: number, p: Record<string, unknown>, feePayer: string) {
    if (currentKey.current !== reviewKey) return;
    // P05: a FloFi Wallet Batch Payment shows FloFi's own consent card first (Privy shows no confirmation for the EIP-7702 upgrade): "Not now" withdraws
    // the unsigned preparation and sends nothing. Any other wallet's Circle-paid request is confirmed in that wallet, as before.
    const offer = circleConsentOffer(p);
    let batch = p;
    setDeclined(false);
    if (offer) {
      consentFor.current = reviewKey;
      const agreed = await askConsent(offer);
      consentFor.current = null;
      if (agreed === null || currentKey.current !== reviewKey) { setPhase('running'); return; }
      if (!agreed) {
        let withdrawn = await declineUserFundedGroupCircle(id, index, offer.preparationId ?? null);
        // The unsigned preparation expired while the card was open: already withdrawn, exactly what the owner asked for.
        if (!withdrawn.ok && withdrawn.code === 'WORKFLOW_RUN_GROUP_PLANNED') withdrawn = await workflowRunStatusHandoff(id);
        if (!withdrawn.ok) throw new Error(withdrawn.code);
        adopt(withdrawn.value); setDeclined(true); setPhase('running'); return;
      }
      if (offer.transaction) {
        // MASTER-003 (P02): the address upgrades itself in this batch: the answer just given is recorded on its preparation before anything is signed.
        const agreedTo = await agreedOwnBatch(p, async () => true, preparationId => consentUserFundedGroupUpgrade(id, index, preparationId));
        if (!agreedTo?.ok) throw new Error(agreedTo?.code ?? 'CIRCLE_UPGRADE_DECLINED');
        batch = agreedTo.value as Record<string, unknown>;
      }
    }
    setPhase('wallet');
    if (ownBatchOf(p)) {
      // MASTER-002 (P01): FloFi Wallet's own batch. Its run records the transaction before FloFi sends it, so the run is what is read next, always: a
      // batch still waiting there was never sent, and the owner may authorize it again.
      const runId = runRef.current?.workflowRunId, sent = await sendOwnBatch(batch, runId ? { runId } : undefined);
      const status = await workflowRunStatusHandoff(id);
      if (!status.ok) throw new Error(sent === 'SENT' ? status.code : 'FLOFI_WALLET_SUBMISSION_UNKNOWN');
      adopt(status.value); setPhase('running');
      if (sent === 'CHECK' && status.value.view.workflowRun?.run.groups?.[index]?.state === 'PREPARED') throw new Error('FLOFI_WALLET_BATCH_UNANSWERED');
      return;
    }
    if (p.kind === 'EVM_WALLET_BATCH') {
      const request = p.request as eip5792.SendCallsRequest;
      const payment = paymentRun.current === id;
      // A batch the wallet already has (a reload, a lost answer) is read back by its id, never sent again.
      let batchId = await heldBatch(id, index, request.id ?? null);
      if (!batchId) {
        if (currentKey.current !== reviewKey) return;
        // Kept the moment the wallet is asked to send (`onSending`, immediately before `wallet_sendCalls`): if its answer is lost (a timeout, a
        // reload, an unreadable answer) the wallet may hold the batch, so FloFi reads it back and never sends this group again. Never earlier:
        // a failed network switch or account check sent nothing and must not block the group for good. Only an answer that proves nothing was
        // sent clears it, and only the attempt this send wrote.
        const nonce = crypto.randomUUID();
        const handOver = () => {
          if (currentKey.current !== reviewKey) throw new Error('REVIEW_REQUIRED');
          const before = storedRun(id);
          // Re-read the moment the wallet would be asked: `heldBatch` found no record for this group, so one now was written by another tab
          // (it handed the group to the wallet meanwhile). This tab never sends it too; the batch is read back from the wallet instead.
          if (before?.sent && (before.sent.group === index || payment && before.sent.group > index)) {
            setUnrecorded(true);
            throw new Error(before.sent.attempt ? 'WALLET_BATCH_SEND_UNCONFIRMED' : 'WALLET_BATCH_SENT_UNRECORDED');
          }
          // The same for /approve handing this group to the wallet meanwhile (its own record, same origin).
          const there = approveAttempt(id, index);
          if (there) { setUnrecorded(true); throw new Error(there.batchId ? 'WALLET_BATCH_SENT_UNRECORDED' : 'WALLET_BATCH_SEND_UNCONFIRMED'); }
          // The marker is what stops this group from ever being sent twice after a lost answer, so it is written AND read back before the wallet
          // is asked: a browser that cannot keep it (storage blocked, full or failing) is never asked to send (WALLET_ATTEMPT_UNRECORDABLE,
          // nothing sent). A run whose own record is gone (e.g. evicted by newer runs) gets it back from this tab's copy, never a send without one.
          const base = before ?? (record.current?.approvalId === id ? record.current : null);
          if (base) putStored({ ...base, sent: { group: index, batchId: request.id ?? '', attempt: true, nonce, ...payment ? { payment } : {} } });
          const back = storedRun(id)?.sent;
          if (back?.nonce !== nonce) {
            // Another tab's record for this group landed in between: the group is in its hands (never sent from here too).
            if (back?.group === index) { setUnrecorded(true); throw new Error(back.attempt ? 'WALLET_BATCH_SEND_UNCONFIRMED' : 'WALLET_BATCH_SENT_UNRECORDED'); }
            throw new Error('WALLET_ATTEMPT_UNRECORDABLE');
          }
          setUnrecorded(true);
        };
        try { batchId = await sendWalletBatch(request, handOver, batchSponsorshipOf(p), payment); }
        catch (cause) {
          const refusal = walletBatchRefusalCode(cause), handout = batchHandout(id, index);
          const ownsAttempt = storedRun(id)?.sent?.nonce === nonce;
          // BUILD-FLOFI-SINGLE-CARD-ONE-CONFIRMATION-001 (History deletion): the wallet's explicit rejection (EIP-1193 4001) of exactly this request
          // is reported to FloFi as a fact; FloFi proves it against the chain before an ended attempt may be deleted from History. It never blocks
          // or changes this answer (a failed report only leaves the attempt archive-only).
          if ((!payment || ownsAttempt) && codeOf(cause) === 'WALLET_REQUEST_REJECTED' && typeof request.id === 'string')
            void Promise.resolve().then(() => reportUserFundedRejection(id, index, request.id!)).catch(() => undefined);
          if (NOTHING_SENT.has(codeOf(cause))) {
            // Only this send's own attempt (none exists when the wallet was never asked to send; another tab's record stays, and so does what
            // it means: the group may still be in the wallet).
            const now = storedRun(id);
            if (now?.sent?.nonce === nonce) { const { sent: _sent, ...rest } = now; void _sent; putStored(rest); }
            setUnrecorded(handedOver(id, index));
          }
          if (refusal !== null && ownsAttempt && handout && request.id && typeof p.preparedAt === 'string') {
            const result = await reportUserFundedRefusal(id, index, request.id, p.preparedAt, handout, refusal).catch(() => null);
            if (result?.ok) { adopt(result.value); setPhase('running'); return; }
            if (result?.code === 'WORKFLOW_RUN_FALLBACK_UNAVAILABLE' || result?.code === 'BATCH_PAYMENT_WALLET_REFUSED') throw new Error(result.code, { cause });
          }
          throw cause;
        }
        const stored = storedRun(id);
        if (stored) putStored({ ...stored, sent: { group: index, batchId, nonce, ...payment ? { payment } : {} } });
      }
      await recordBatch(id, index, batchId);
      return;
    }
    if (isCirclePaid(p) || firstUseFactsOf(p)) {
      // ADR-0010: the fee is paid from the owner's USDC through Circle — the permit, then the operation (each re-derived and checked by the page
      // before the wallet is asked); FloFi relays the operation once it is authorized. Review UX4: the page says which of the two signatures the
      // wallet shows (the permit and its cap, then the operation), advancing when FloFi's permit step answers with the operation to sign.
      // P05: a FloFi Wallet address upgraded inside the operation signs that upgrade first (three signatures), after the consent above.
      // MASTER-002 (P02): an address's first operation paid in its own ETH: the same sequence without a permit (the upgrade, then the operation).
      const facts = stagedFactsOf(p)!, first = isFirstUse(facts), of = facts.upgrade && !first ? 3 as const : 2 as const, runId = runRef.current?.workflowRunId;
      const show = (stage: typeof facts.stage) => setSigning(isFirstUse(facts) ? { stage: stage === 'AUTHORIZATION' ? 1 : 2, cap: '0', eth: true } : { stage: stage === 'AUTHORIZATION' ? 1 : stage === 'PERMIT' ? of === 3 ? 2 : 1 : of, cap: facts.permitCap, ...of === 3 ? { of } : {} });
      const advance = <T extends { ok: true; value: { prepared: unknown } } | { ok: false; code: string }>(answered: T): T => {
        const stage = answered.ok ? stagedFactsOf(answered.value.prepared as Readonly<Record<string, unknown>> | null)?.stage : undefined;
        if (stage) show(stage);
        return answered;
      };
      show(facts.stage);
      try {
        const signature = await signCirclePaidGroup(feePayer, p, async (permit, preparationId) => advance(await permitUserFundedGroup(id, index, permit, preparationId)),
          runId ? { runId, consent: async () => offer !== null, recordConsent: () => consentUserFundedGroupUpgrade(id, index, offer?.preparationId ?? null),
            upgrade: async (signed: string, preparationId: string | null) => advance(await upgradeUserFundedGroup(id, index, signed, preparationId)) } : undefined, runId ? { runId } : undefined);
        const authorized = await authorizeUserFundedGroup(id, index, { kind: 'EVM_USER_OPERATION', signature });
        if (!authorized.ok) throw new Error(authorized.code);
        adopt(authorized.value); setPhase('running'); return;
      } finally { setSigning(null); }
    }
    if (p.kind === 'EVM_USER_OPERATION') {
      const authorized = await authorizeUserFundedGroup(id, index, { kind: 'EVM_USER_OPERATION', signature: await signUserOperation(feePayer, Number(p.chainId), p.typedData) });
      if (!authorized.ok) throw new Error(authorized.code);
      adopt(authorized.value); setPhase('running'); return;
    }
    if (p.kind === 'SOLANA_SIGN_ALL') {
      const txs = (p.transactions as { unsignedTransaction: string }[]).map(t => t.unsignedTransaction);
      const authorized = await authorizeUserFundedGroup(id, index, { kind: 'SOLANA_SIGN_ALL', transactions: await signSolanaGroup(feePayer, txs, runRef.current?.workflowRunId, input.solanaWallet ?? undefined) });
      if (!authorized.ok) throw new Error(authorized.code);
      adopt(authorized.value); setPhase('running'); return;
    }
    throw new Error('USER_FUNDED_GROUP_NOT_PREPARABLE');
  }
  /**
   * The batch the wallet already holds for this group, if any: the id it answered with (kept by this browser, on this page or /approve), then
   * the group's own EIP-5792 id. A batch this browser handed over that the wallet no longer reports is never sent again (the owner checks the
   * wallet's activity).
   */
  async function heldBatch(id: string, index: number, groupId: string | null): Promise<string | null> {
    const stored = storedRun(id), there = approveAttempt(id, index);
    const mine = stored?.sent?.group === index ? stored.sent.batchId || groupId : null, theirs = there ? there.batchId ?? groupId : null;
    const chain = paymentRun.current === id ? runRef.current?.groups[index]?.chain : undefined;
    for (const candidate of [...new Set([mine, theirs, groupId].filter((v): v is string => Boolean(v)))]) if (await batchStatus(candidate, chain) !== undefined) return candidate;
    // The wallet was asked and its answer never arrived: FloFi cannot tell whether it sent the batch, so it never asks again for this group.
    if (mine) throw new Error(stored?.sent?.attempt ? 'WALLET_BATCH_SEND_UNCONFIRMED' : 'WALLET_BATCH_SENT_UNRECORDED');
    if (there) throw new Error(there.batchId ? 'WALLET_BATCH_SENT_UNRECORDED' : 'WALLET_BATCH_SEND_UNCONFIRMED');
    return null;
  }
  /**
   * The wallet holds the batch: the run records it and follows it. A failure here is never "nothing was sent"; a run that already recorded
   * ANOTHER batch for the group says so (WALLET_BATCH_ANSWER_MISMATCH: the group may have executed twice), and a group FloFi already stopped
   * says the batch may have executed and cannot be recorded (WALLET_BATCH_ANSWERED_AFTER_STOP) — never "not recorded yet".
   */
  async function recordBatch(id: string, index: number, batchId: string) {
    const authorized = await authorizeUserFundedGroup(id, index, { kind: 'EVM_WALLET_BATCH', batchId }).catch(() => null);
    if (!authorized?.ok) throw new Error(authorized && ANSWER_REFUSALS.includes(authorized.code) ? authorized.code : 'WALLET_BATCH_SENT_UNRECORDED');
    adopt(authorized.value); setPhase('confirming');
    await followBatch(id, index, batchId);
  }
  /**
   * Relays the wallet's report of a batch; the run refusing it as another batch's transactions, or for a group it already stopped (the batch may
   * have executed), is shown, never dropped silently.
   */
  async function report(id: string, index: number, hashes: readonly string[], notSent = false) {
    const r = await reportUserFundedBatch(id, index, [...hashes], notSent);
    if (r.ok) adopt(r.value);
    else if (ANSWER_REFUSALS.includes(r.code)) throw new Error(r.code);
  }
  async function followBatch(id: string, index: number, batchId: string) {
    const chain = paymentRun.current === id ? runRef.current?.groups[index]?.chain : undefined;
    for (let i = 0; i < 60; i++) {
      const done = await batchStatus(batchId, chain);
      if (done?.hashes.length) { await report(id, index, done.hashes); setPhase('running'); return; }
      if (done?.failed) { await report(id, index, [], true); setPhase('running'); return; }
      await new Promise(resolve => setTimeout(resolve, 2_000));
    }
    // Still pending in the wallet: the run keeps observing; "Check my wallet" reads it back later (never a second batch).
    setPhase('running');
  }
  /**
   * Prepares a group (or takes the one just prepared) and hands it to the wallet — only after its signed minimums were compared with what the
   * owner accepted, on EVERY preparation (a re-preparation after expiry quotes again). The comparison fails closed: without the prepared
   * group's planned values the wallet is not asked. A group whose batch the wallet already holds is read back first, never prepared again.
   */
  async function continueGroup(id: string, index: number, given?: { readonly prepared: unknown; readonly feePayer: string; readonly strategy?: string }) {
    const current = runRef.current?.groups[index];
    if (!given && current?.strategy === 'EVM_WALLET_BATCH' && current.state === 'PREPARED') {
      const held = await heldBatch(id, index, current.batchId);
      if (held) { await recordBatch(id, index, held); return; }
    }
    let prepared = given;
    if (!prepared) {
      const r = await prepareUserFundedGroup(id, index, batchHandout(id, index), evmWalletKind());
      if (!r.ok) { if (r.code === PREPARED_STILL_VALID_CODE) refusedFor(index); throw new Error(r.code); }
      keepBatchHandout(id, index, r.value.handout);
      prepared = r.value;
    }
    if (currentKey.current !== reviewKey) return;
    const kind = (prepared.prepared as { kind?: string } | null)?.kind;
    // KAN-20: a Solana sign-all group is handed to the wallet only as a Solana Batch Payment's ONE transaction whose legs are exactly what the owner
    // accepted (anything else of this kind never was, and still is not: fails closed).
    if (kind === 'SOLANA_SIGN_ALL') { await continueSolanaBatch(id, index, prepared); return; }
    if (namespace === 'solana') throw new Error('EDITOR_EXECUTION_PLAN_UNVERIFIED');
    // Only a wallet batch has planned values to compare with what the owner accepted; any other kind is never handed to the wallet from here —
    // except ADR-0010's Circle-paid operation, which carries the same batch's planned calls (compared below exactly as a batch's).
    // MASTER-002 (P02): so does an address's first operation paid in ETH; its maximum is shown on the consent card before every signature.
    const circle = circleFactsOf(prepared.prepared as Readonly<Record<string, unknown>> | null), first = firstUseFactsOf(prepared.prepared as Readonly<Record<string, unknown>> | null);
    if (kind !== 'EVM_WALLET_BATCH' && !(kind === 'EVM_USER_OPERATION' && (circle || first))) throw new Error('EDITOR_EXECUTION_PLAN_UNVERIFIED');
    // ADR-0010 §2: the reviewed group is asked only with the fee mechanism the owner reviewed — a fee that changed hands (the owner's ETH now
    // covers it, or no longer does) is never applied silently: GAS_MECHANISM_CHANGED_REVIEW_REQUIRED (the panel offers to end this run and review
    // again). Review UX1: a higher USDC cap than the accepted one is NOT a mechanism change — it is shown and confirmed below.
    const reviewed = index === 0 && reviewRef.current?.workflowHash === runRef.current?.workflowHash ? reviewRef.current?.groups[0] : undefined;
    if (reviewed && (Boolean(reviewed.gasPayment) !== Boolean(circle) || reviewed.batches?.length && reviewed.fee?.sponsorship === 'REQUIRED'
      && !batchSponsorshipOf(prepared.prepared as Record<string, unknown>)?.required)) throw new Error('GAS_MECHANISM_CHANGED_REVIEW_REQUIRED');
    {
      const fresh = await workflowRunStatusHandoff(id);
      if (!fresh.ok) throw new Error(fresh.code);
      adopt(fresh.value);
      const planned = fresh.value.view.workflowRun?.run.groups[index]?.planned;
      if (!planned) throw new Error('EDITOR_EXECUTION_PLAN_UNVERIFIED');
      // A transfer pays exactly the recipient the owner accepted (the workflow is bound by its hash; this re-checks the prepared call itself).
      // Every minimum the owner accepted is still there, for the same asset. Anything the owner has not accepted in this tab — a lower minimum,
      // or (no Review in memory, e.g. after a reload; a step quoted only when due) a minimum or recipient never shown — is shown and confirmed
      // first: the wallet is never asked for something the owner did not see.
      const changes: { index: number; kind: 'minimum' | 'recipient' | 'fee'; reviewed: string | null; now: string; amount?: ReviewAmount; recipient?: string; cap?: bigint;
        code?: string }[] = [];
      for (const step of planned.steps) {
        if (step.recipient) {
          const known = acceptedRecipients.current.get(step.index) ?? null;
          if (known && known.toLowerCase() !== step.recipient.toLowerCase()) throw new Error('EDITOR_EXECUTION_PLAN_CHANGED');
          if (!known) changes.push({ index: step.index, kind: 'recipient', reviewed: null, now: step.recipient, recipient: step.recipient });
        }
        const before = accepted.current.get(step.index);
        if (before && step.minimum?.asset !== before.asset) throw new Error('EDITOR_EXECUTION_PLAN_CHANGED');
        if (step.minimum && (!before || BigInt(step.minimum.units) < BigInt(before.units)))
          changes.push({ index: step.index, kind: 'minimum', reviewed: before?.text ?? null, now: step.minimum.text, amount: step.minimum });
      }
      // Review UX1 (ADR-0010): a Circle-paid group's USDC cap is recomputed from the live gas and ETH/USD prices on every preparation, so it may
      // be above the one the owner accepted by any amount. It is shown beside the accepted one and confirmed (CIRCLE_FEE_CAP_ROSE_CONFIRM) — or,
      // when this tab never showed one (a reload, a group prepared when due), shown and confirmed — before the wallet is asked for the permit.
      if (circle) {
        const known = acceptedCaps.current.get(index), cap = BigInt(circle.permitCap);
        if (known === undefined || cap > known) changes.push({ index, kind: 'fee', reviewed: known === undefined ? null : usdcText(known), now: usdcText(cap), cap,
          ...known === undefined ? {} : { code: CIRCLE_FEE_CAP_ROSE_CONFIRM } });
      }
      if (changes.length) {
        pendingSend.current = { approvalId: id, index };
        offered.current = new Map(changes.flatMap(c => c.kind === 'minimum' && c.amount ? [[c.index, c.amount] as const] : []));
        offeredRecipients.current = new Map(changes.flatMap(c => c.recipient ? [[c.index, c.recipient] as const] : []));
        offeredCaps.current = new Map(changes.flatMap(c => c.kind === 'fee' && c.cap !== undefined ? [[c.index, c.cap] as const] : []));
        setUpdated(changes.map(c => ({ index: c.index, kind: c.kind, reviewed: c.reviewed, now: c.now, ...c.code ? { code: c.code } : {} }))); setPhase('confirm-update');
        return;
      }
    }
    await sendPrepared(id, index, prepared.prepared as Record<string, unknown>, prepared.feePayer);
  }
  /**
   * KAN-20: a Solana Batch Payment group is handed to the owner's Solana wallet only as ONE transaction whose legs (one per payment, in order) are
   * exactly the run's steps of this group, each paying exactly the recipient the owner accepted (base58, compared exactly: a case variant is another
   * wallet) and, with this tab's Review of this run, exactly the reviewed amount. A recipient this tab never showed (a reload) is shown and
   * confirmed first. The server verified the stored message against these legs with its closed decoder and verifies the signed bytes again.
   * Anything else is never handed to the wallet (fails closed).
   */
  async function continueSolanaBatch(id: string, index: number, prepared: { readonly prepared: unknown; readonly feePayer: string }) {
    const p = prepared.prepared as { kind?: unknown; transactions?: unknown } | null;
    const txs = p?.kind === 'SOLANA_SIGN_ALL' && Array.isArray(p.transactions) ? p.transactions as readonly { kind?: unknown; unsignedTransaction?: unknown;
      legs?: readonly { stepIndex?: unknown; recipient?: unknown; amount?: unknown }[] }[] : [];
    const tx = txs.length === 1 && txs[0]?.kind === 'BATCH_PAYMENT' && typeof txs[0].unsignedTransaction === 'string' && Array.isArray(txs[0].legs) ? txs[0] : null;
    const fresh = await workflowRunStatusHandoff(id);
    if (!fresh.ok) throw new Error(fresh.code);
    adopt(fresh.value);
    const group = fresh.value.view.workflowRun?.run.groups[index];
    // The group's fee payer is the run's own Solana wallet, which must be the one connected now (exactly): another wallet signs nothing of it.
    const signer = input.solanaAccount ?? null;
    if (!signer || prepared.feePayer !== signer) throw new Error('SOLANA_WALLET_SESSION_REQUIRED');
    if (!tx || !group || group.strategy !== 'SOLANA_SIGN_ALL') throw new Error('EDITOR_EXECUTION_PLAN_UNVERIFIED');
    const legs = tx.legs!, expected = group.steps[1] - group.steps[0] + 1;
    if (legs.length !== expected || legs.some((leg, at) => leg.stepIndex !== group.steps[0] + at || typeof leg.recipient !== 'string' || typeof leg.amount !== 'string'))
      throw new Error('EDITOR_EXECUTION_PLAN_UNVERIFIED');
    const reviewed = reviewRef.current && reviewRef.current.workflowHash === runRef.current?.workflowHash ? reviewRef.current : null;
    const changes: { index: number; recipient: string }[] = [];
    for (const leg of legs as readonly { stepIndex: number; recipient: string; amount: string }[]) {
      const known = acceptedRecipients.current.get(leg.stepIndex) ?? null;
      if (known !== null && known !== leg.recipient) throw new Error('EDITOR_EXECUTION_PLAN_CHANGED');
      const spend = reviewed?.steps.find(step => step.index === leg.stepIndex)?.spend ?? null;
      if (reviewed && (!spend || spend.units !== leg.amount)) throw new Error('EDITOR_EXECUTION_PLAN_CHANGED');
      if (known === null) changes.push({ index: leg.stepIndex, recipient: leg.recipient });
    }
    if (changes.length) {
      pendingSend.current = { approvalId: id, index };
      offered.current = new Map(); offeredCaps.current = new Map();
      offeredRecipients.current = new Map(changes.map(c => [c.index, c.recipient] as const));
      setUpdated(changes.map(c => ({ index: c.index, kind: 'recipient' as const, reviewed: null, now: c.recipient }))); setPhase('confirm-update');
      return;
    }
    await sendPrepared(id, index, prepared.prepared as Record<string, unknown>, prepared.feePayer);
  }

  const authorize = () => guard(async () => {
    if (!review || !owner || reviewedFor.current !== reviewKey || currentKey.current !== reviewKey) throw new Error('REVIEW_REQUIRED');
    if (review.validUntil && Date.parse(review.validUntil) <= Date.now()) throw new Error('REVIEW_EXPIRED');
    assertSigner();
    setPhase('authorizing');
    const profile = await profileFor([...new Set(review.groups.map(g => g.chain))]);
    // Authorize is bound to this Review: the reviewed wallet, workflow and plan of groups (the server refuses anything else).
    // Final review (P3): with the first group's fee mechanism as reviewed, so a changed one is refused before anything of it is stored.
    const binding = { owner: review.owner, workflowHash: review.workflowHash, groups: review.groups.map(g => ({ strategy: g.strategy, steps: g.steps })),
      firstGroupGas: review.groups[0]?.gasPayment ? 'CIRCLE_USDC_PAYMASTER'
        : review.groups[0]?.batches?.length && review.groups[0].fee?.sponsorship === 'REQUIRED' ? 'BATCH_SPONSORSHIP_REQUIRED' : 'NATIVE_WALLET_GAS',
      // BUILD-FLOFI-INTEGRATED-FEE-UX-POLISH-001: the Review showed the FloFi fee as charged in the first group's batch (only then may it carry it).
      ...review.groups[0]?.platformFee ? { firstGroupPlatformFee: 'CHARGED' as const } : {} };
    if (currentKey.current !== reviewKey) throw new Error('REVIEW_REQUIRED');
    let result = await authorizeEditorWorkflow(reviewedWorkflow.current, profile, binding);
    if (!result.ok && currentKey.current !== reviewKey) return;
    if (!result.ok && result.code === PROOF_REQUIRED) {
      // One-time sign-in of this wallet in this browser (EIP-4361 message, or KAN-20 Sign-In With Solana; it authorizes no transaction), then the
      // same Authorize continues.
      setPhase('proving');
      const proven = await proveOwner();
      if (!proven.account) throw new Error(proven.error ?? 'WALLET_REQUEST_REJECTED');
      // KAN-20: the Solana wallet that signed in must be exactly the reviewed one (base58 is compared exactly); another one runs nothing.
      if (namespace === 'solana' && proven.account !== review.owner) throw new Error('SOLANA_WALLET_SESSION_REQUIRED');
      setPhase('authorizing');
      if (currentKey.current !== reviewKey) throw new Error('REVIEW_REQUIRED');
      result = await authorizeEditorWorkflow(reviewedWorkflow.current, profile, binding);
    }
    if (!result.ok) throw new Error(result.code);
    const { approvalId: id, proposal, prepared } = result.value;
    keepBatchHandout(id, 0, (prepared as { handout?: string | null } | null)?.handout);
    setApprovalId(id); authorizedRevision.current = workflow.revision;
    record.current = { workflowId: workflow.workflowId, approvalId: id, workflowHash: review.workflowHash, owner: namespace === 'solana' ? owner : owner.toLowerCase(), revision: workflow.revision,
      at: new Date().toISOString() };
    putStored(record.current);
    adopt(proposal);
    if (currentKey.current !== reviewKey) { setPhase('running'); return; }
    // The wallet is asked for exactly what the owner reviewed, or the owner sees what changed first (a signed minimum below the reviewed one).
    accepted.current = new Map(review.steps.flatMap(step => step.minimum ? [[step.index, step.minimum] as const] : []));
    acceptedRecipients.current = new Map(review.steps.flatMap(step => step.recipient ? [[step.index, step.recipient] as const] : []));
    acceptedCaps.current = new Map(review.groups.flatMap(g => g.gasPayment ? [[g.index, BigInt(g.gasPayment.permitCap)] as const] : []));
    await continueGroup(id, 0, prepared as { prepared: unknown; feePayer: string });
  });
  const confirmUpdate = () => guard(async () => {
    const pending = pendingSend.current;
    if (!pending || !owner) throw new Error('REVIEW_REQUIRED');
    assertSigner();
    // The owner accepted exactly the minimums shown; anything lower after a new quote is shown again before the wallet is asked.
    for (const [index, amount] of offered.current) accepted.current.set(index, amount);
    for (const [index, recipient] of offeredRecipients.current) acceptedRecipients.current.set(index, recipient);
    for (const [index, cap] of offeredCaps.current) acceptedCaps.current.set(index, cap);
    setUpdated([]); setPhase('authorizing');
    await continueGroup(pending.approvalId, pending.index);
  });
  /** A later group that became due (or a group the wallet answer was lost for): prepared now and handed to the wallet. */
  const authorizeDue = () => guard(async () => {
    if (!approvalId || !run) throw new Error('WORKFLOW_RUN_NOT_FOUND');
    const group = run.groups.find(g => g.steps[0] <= run.currentStep && run.currentStep <= g.steps[1]);
    if (!group) throw new Error('WORKFLOW_RUN_GROUP_NOT_FOUND');
    assertSigner();
    setPhase('authorizing');
    await continueGroup(approvalId, group.index);
  });
  /** The run's status, signing this wallet in again first when its session expired (the sign-in authorizes no transaction). */
  async function loadStatus(id: string, interactive = true) {
    let r = await workflowRunStatusHandoff(id);
    // Automatic reads never open a wallet prompt: the owner signs in from the panel ("Load workflow progress").
    if (!interactive && !r.ok && (FORGOTTEN.test(r.code) || r.code === PROOF_REQUIRED)) throw new Error('EDITOR_RUN_SIGN_IN_REQUIRED');
    // "Not found" is also the answer when this browser's wallet sign-in expired: the connected wallet signs FloFi's sign-in message once (no
    // transaction) and the status is read again. Still not found: another wallet started it (the run is kept; the owner may forget it here).
    if (!r.ok && (FORGOTTEN.test(r.code) || r.code === PROOF_REQUIRED)) {
      if (currentKey.current !== reviewKey) return;
      // BUILD-FLOFI-UX-COPILOT-RELIABILITY-001 (P06): "not found" to a wallet the server already knows is another wallet's run: a second signature would not find it either.
      if (r.code !== PROOF_REQUIRED && owner) {
        const held = await sessionBeforeSignIn<{ readonly account: string }>(namespace === 'solana' ? solanaSessionStatus : walletSessionStatus);
        if (currentKey.current !== reviewKey) return;
        if (held && (namespace === 'solana' ? held.account === owner : held.account.toLowerCase() === owner.toLowerCase())) {
          // The wallet may have signed in (another tab) after the first read: only "not found" to that session is another wallet's run.
          r = await workflowRunStatusHandoff(id);
          if (!r.ok && FORGOTTEN.test(r.code)) throw new Error('EDITOR_RUN_OTHER_WALLET');
        }
      }
    }
    if (!r.ok && (FORGOTTEN.test(r.code) || r.code === PROOF_REQUIRED)) {
      if (currentKey.current !== reviewKey) return;
      setPhase('proving');
      const proven = await proveOwner();
      // A declined (or busy) sign-in says nothing about what the wallet sent: never the "nothing was sent" of a declined wallet request.
      if (!proven.account) throw new Error('EDITOR_RUN_SIGN_IN_REQUIRED');
      r = await workflowRunStatusHandoff(id);
      if (!r.ok && FORGOTTEN.test(r.code)) throw new Error('EDITOR_RUN_OTHER_WALLET');
    }
    if (!r.ok) throw new Error(r.code);
    adopt(r.value); setPhase(p => p === 'proving' ? 'running' : p);
  }
  /** The wallet already has this run's batch (after a reload, a closed tab or a lost answer): it is recorded, read back and reported. */
  const checkWallet = useCallback((interactive = true) => guard(async () => {
    if (!approvalId) return;
    const current = runRef.current;
    if (!current) { await loadStatus(approvalId, interactive); return; }
    const group = current.groups.find(g => g.state === 'AUTHORIZED' && g.batchId) ?? current.groups.find(g => g.state === 'PREPARED' && g.strategy === 'EVM_WALLET_BATCH');
    const held = group ? await heldBatch(approvalId, group.index, group.batchId) : null;
    if (!group || !held) { await loadStatus(approvalId, interactive); return; }
    if (group.state === 'PREPARED') { await recordBatch(approvalId, group.index, held); return; }
    const done = await batchStatus(held, paymentRun.current === approvalId ? group.chain : undefined);
    if (done?.hashes.length) await report(approvalId, group.index, done.hashes);
    else if (done?.failed) await report(approvalId, group.index, [], true);
    else await loadStatus(approvalId, interactive);
  }), [approvalId, adopt]);
  // After a reload with a batch in the wallet, its result is read back once, automatically (never sent again).
  const recovered = useRef<string | null>(null);
  const recoverable = Boolean(run && (run.nextAction === 'OWNER_CONFIRMS_BATCH' || unrecorded
    || run.groups.some(g => g.state === 'PREPARED' && g.strategy === 'EVM_WALLET_BATCH' && g.batchId)));
  useEffect(() => {
    const key = `${approvalId}:${run?.nextAction}:${run?.currentStep}`;
    // Never while an action is in flight, and never over an error the owner has not seen yet (they act on it, e.g. "Check my wallet").
    if (!approvalId || !recoverable || recovered.current === key || acting.current || error !== null
      || ['wallet', 'confirming', 'authorizing', 'proving', 'confirm-update'].includes(phase)) return;
    recovered.current = key;
    void checkWallet(false);
  }, [approvalId, recoverable, run?.nextAction, run?.currentStep, phase, error, checkWallet]);
  const end = () => guard(async () => {
    if (!approvalId) return;
    const r = await cancelWorkflowRunHandoff(approvalId);
    if (!r.ok) throw new Error(r.code);
    adopt(r.value); dropStored(approvalId);
  });
  /**
   * Review UX1: the run's first group came back with another fee mechanism than the Review (GAS_MECHANISM_CHANGED_REVIEW_REQUIRED). The run is ended
   * (the server refuses while anything of it may still execute), closed in this tab, and the workflow reviewed again, so the owner sees how the
   * fee is paid now. Nothing is prepared or asked of the wallet by this.
   */
  const endAndReview = () => guard(async () => {
    if (!approvalId) return;
    const r = await cancelWorkflowRunHandoff(approvalId);
    if (!r.ok) throw new Error(r.code);
    dropStored(approvalId);
    setApprovalId(null); setRun(null); runRef.current = null; setReview(null); reviewRef.current = null; setUpdated([]); recovered.current = null;
    setUnrecorded(false); authorizedRevision.current = null; accepted.current = new Map(); acceptedRecipients.current = new Map(); acceptedCaps.current = new Map();
    record.current = null; refusedFor(null); reviewedWorkflow.current = null;
    await reviewNow();
  });
  const resume = () => guard(async () => {
    if (!approvalId) return;
    // Only the signing page can display an individual step's Review. Leave it READY until that page loads it.
    const r = await resumeWorkflowRunHandoff(approvalId, false);
    if (!r.ok) throw new Error(r.code);
    adopt(r.value); setPhase('running');
  });
  const dismiss = () => {
    const saved = approvalId ? storedRun(approvalId) : null;
    if (saved?.sent?.payment) putStored({ ...saved, hidden: true });
    else dropStored(approvalId);
    setApprovalId(null); setRun(null); runRef.current = null; setReview(null); reviewRef.current = null; setPhase('idle');
    setError(null); setUpdated([]); recovered.current = null; setUnrecorded(false); authorizedRevision.current = null; accepted.current = new Map();
    acceptedRecipients.current = new Map(); acceptedCaps.current = new Map(); record.current = null; refusedFor(null); };
  // A finished run of this visit's workflow is closed once the owner edits the Canvas into another workflow (the result was shown).
  useEffect(() => {
    if (run && !OPEN_RUN.includes(run.state) && authorizedRevision.current !== null && workflow.revision !== authorizedRevision.current) dismiss();
  }, [workflow.revision, run?.state]); // only a Canvas edit after a finished run closes it
  const switching = shownWorkflow.current !== workflow.workflowId || shownConversation.current !== input.conversationId;
  const staleReview = !approvalId && reviewedFor.current !== reviewKey;
  const grouped = !switching && !staleReview && Boolean(review && review.mode !== 'STEP_BY_STEP' && !review.refusal);
  const ownRun = !switching && Boolean(approvalId);
  const authorizedFor = ownRun && run && authorizedRevision.current !== null ? { workflowId: shownWorkflow.current, revision: authorizedRevision.current } : null;
  return { available: !switching && (ownRun || available && enabled), phase: switching ? 'idle' : phase,
    review: switching || staleReview ? null : review, error: switching ? null : error, run: switching ? null : run, authorizedFor, updated: switching ? [] : updated, started: ownRun, grouped, unrecorded, refusedGroup, resume, signing, endAndReview,
    consent: consentOffer ? { offer: consentOffer, answer: answerConsent } : null, declined,
    availability: { known: availability.known === true, code: availability.enabled ? null : availability.code ?? null }, held: !followable,
    canReview: available && enabled && runnable && !approvalId,
    visible: !switching && (ownRun || available && enabled),
    ...namespace === 'solana' ? { namespace } : {},
    stepByStep: !ownRun && (!runnable || (review ? reviewOffersStepByStep(review)
      : error !== null && !TRANSIENT_REVIEW_FAILURE.has(error))),
    unloaded: ownRun && !run,
    startReview: runReview, authorize, confirmUpdate, authorizeDue, checkWallet, end, dismiss };
}

const ACTION: Readonly<Record<string, string>> = { swap: 'Swap', bridge: 'Bridge', supply: 'Supply', borrow: 'Borrow', repay: 'Repay', withdraw: 'Withdraw',
  add_liquidity: 'Add liquidity', transfer: 'Transfer' };
/** A user-funded run's DELEGATED step is worded by its group (`stepText`), never "authorized" for a group nothing was signed for. */
const STEP_STATE: Readonly<Record<string, string>> = { PENDING: 'Waiting', READY: 'Ready for your signature', AWAITING_OWNER: 'In your wallet', DELEGATED: 'Authorized',
  RECONCILED: 'Reconciled', FAILED: 'Failed', UNCERTAIN: 'Outcome pending', SKIPPED: 'Not run', BLOCKED: 'Stopped before submission' };
const GROUP_STATE: Readonly<Record<string, string>> = { PLANNED: 'Not signed yet', PREPARED: 'Waiting for your wallet', AUTHORIZED: 'Confirmed in your wallet', SUBMITTED: 'Sent to the network',
  RECONCILED: 'Reconciled', FAILED: 'Failed', UNCERTAIN: 'Outcome pending', BLOCKED: 'Stopped before submission', SKIPPED: 'Not run', EXPIRED: 'Expired' };
const HOW: Readonly<Record<string, string>> = { EVM_WALLET_BATCH: 'One wallet confirmation: one atomic transaction', EVM_USER_OPERATION: 'One signature now; FloFi relays it when due',
  EVM_OWNER_STEP: 'Each step confirmed in your wallet', SOLANA_SIGN_ALL: 'One Solana signing request for every transaction', SOLANA_OWNER_STEP: 'One Solana prompt per step',
  SOLANA_DURABLE_NONCE: 'One Solana signing request now',
  // KAN-20: a Solana Batch Payment group (`solanaBatch`): every payment in ONE transaction, signed once.
  SOLANA_BATCH: 'One Solana signing request for one atomic transaction' };
/** ADR-0010 review UX7: how a group whose fee is paid from the owner's USDC through Circle is authorized (never "one wallet confirmation"). */
/** How one group is authorized, in words. P05: an operation signed only when due is a FloFi Wallet Batch Payment's. */
const howOf = (g: { readonly strategy: string; readonly signing: string; readonly chain?: string; readonly gasPayment?: object | null | undefined; readonly firstUse?: unknown; readonly firstBatch?: unknown }, solanaBatch: boolean): string => g.firstBatch ? FIRST_BATCH_SIGNATURES : g.firstUse ? FIRST_USE_SIGNATURES : g.gasPayment
  ? CIRCLE_SIGNATURES['signatures' in g.gasPayment && g.gasPayment.signatures === 3 ? 3 : 2] : solanaBatch ? HOW.SOLANA_BATCH!
  : g.strategy === 'EVM_USER_OPERATION' && g.signing === 'WHEN_DUE' ? g.chain && !circleChain(g.chain) ? FIRST_USE_HOW : FLOFI_PAYMENT_HOW : HOW[g.strategy] ?? g.strategy;
/**
 * Review UX2: who receives a network fee the owner pays in a token, by the group's network — the /approve rule: Pimlico's Kora fee payer on
 * Solana (in the group's own fee token), Circle's paymaster on an EVM network (always USDC).
 */
const tokenFeeKey = (chain: string) => chain.startsWith('solana:') ? 'Network fee, at most {0} · paid from your {1} to Pimlico' : 'Network fee, at most {0} — paid from your USDC through Circle';
/** Why fewer wallet interactions are not possible, in plain words (closed codes; anything else is shown with its code). */
export const EXECUTION_REASON: Readonly<Record<string, string>> = {
  WALLET_ATOMIC_BATCH_UNSUPPORTED: 'Your wallet does not offer atomic batching on this network, so each step is confirmed in your wallet.',
  WALLET_ATOMIC_BATCH_UNKNOWN: 'Your wallet did not report atomic batching on this network, so each step is confirmed in your wallet.',
  // MASTER-002 (P01): the address could batch, and its steps keep their own flows here because those collect FloFi's fee.
  FLOFI_WALLET_CONFIRMS_EACH_STEP: 'FloFi Wallet confirms each step of this workflow separately.',
  USER_FUNDED_NOT_FEWER_INTERACTIONS: 'Grouping would not ask your wallet fewer times for this workflow, so each step is confirmed on its own.',
  USER_FUNDED_CHAIN_DISABLED: 'Grouped authorization is not enabled for this network on this FloFi deployment.',
  WORKFLOW_BINDING_RESOLVED_WHEN_DUE: 'A step spends what an earlier step delivers on another network; it is authorized when that delivery lands.',
  USER_OPERATION_BUNDLER_UNAVAILABLE: 'A step after a bridge is authorized when the bridge delivery lands (no relay is configured for signing it earlier).',
  EVM_SMART_ACCOUNT_REQUIRED: 'A step after a bridge is authorized when the bridge delivery lands (your account is not a smart account).',
  WALLET_TYPED_DATA_USER_OPERATION_UNSUPPORTED: 'A step after a bridge is authorized when the bridge delivery lands (your wallet cannot sign it in advance).',
  USER_OPERATION_AAVE_SIGNED_WHEN_DUE: 'An Aave step after a bridge is authorized when the bridge delivery lands, after FloFi simulates it on that state (health factor and supply cap).',
  USER_OPERATION_BALANCE_SIGNED_WHEN_DUE: 'Signed once the balance that pays for it is complete.',
  USER_OPERATION_SWAP_OUTPUT_SIGNED_WHEN_DUE: 'A swap after a bridge whose output a later step spends is authorized when the bridge delivery lands, after FloFi simulates the whole batch and proves you receive that output.',
  SOLANA_MULTI_SIGN_UNSUPPORTED: 'Your Solana wallet confirms each transaction separately.',
  SOLANA_DURABLE_NONCE_NOT_OFFERED: 'A Solana step after a bridge is signed when the delivery lands (a recent blockhash expires within about a minute).',
  USER_FUNDED_NATIVE_SWAP_UNSUPPORTED: 'A swap of native ETH runs through its own review and wallet confirmation.',
  USER_FUNDED_ACTION_NOT_BUILDABLE: 'This step (for example a bridge or a liquidity position) runs through its own review and wallet confirmation.',
  WORKFLOW_SLIPPAGE_UNSUPPORTED: 'A swap allows more than 3% slippage, which cannot be fixed in one batch, so it is confirmed on its own. Lower the slippage to batch it.',
  AAVE_BENEFICIARY_NOT_OWNER: 'An Aave step names another account than the connected wallet, so it cannot be batched. Rebuild that step with this wallet.',
  USER_FUNDED_SWAP_ASSET_UNSUPPORTED: 'A swap of this asset (for example a Stock Token) runs through its own review, which checks it, and its own wallet confirmation.',
  USER_FUNDED_SWAP_ADAPTER_UNSUPPORTED: 'This step (for example wrapping or unwrapping ETH) runs through its own review and wallet confirmation.',
  USER_FUNDED_TRANSFER_ASSET_UNSUPPORTED: 'A transfer of this token (for example a Stock Token, or a token outside FloFi\'s catalog) runs through its own review and wallet confirmation.',
  // The planner starts a new sign-all group at a Solana step that spends an output of an earlier step of its own group (it could not be
  // simulated before that output lands): one more wallet prompt, signed when it has landed.
  SOLANA_GROUP_STEP_DEPENDENT: 'A Solana step that spends what an earlier step of the same batch delivers is signed once that output has landed (one more wallet prompt).',
  // P0 hotfix (E1): why a bridge is not part of the batch (it then runs through its own review: an approval and the deposit may each ask your wallet).
  USER_OPERATION_BRIDGE_SIGNED_WHEN_DUE: 'A bridge after another bridge is authorized when the first delivery lands (its price and deadline are fixed when you sign it).',
  USER_FUNDED_BRIDGE_PROVIDER_UNSUPPORTED: 'This bridge uses a route FloFi does not batch (only a direct Across deposit is batched), so it runs through its own review and wallet confirmations.',
  USER_FUNDED_BRIDGE_PAIR_UNSUPPORTED: 'This bridge route is not one FloFi batches, so it runs through its own review and wallet confirmations.',
  USER_FUNDED_BRIDGE_ASSET_UNSUPPORTED: 'This bridge moves an asset FloFi does not batch, so it runs through its own review and wallet confirmations.',
  USER_FUNDED_BRIDGE_DESTINATION_UNREADABLE: 'FloFi cannot follow deliveries on this bridge\'s destination network here, so the bridge runs through its own review and wallet confirmations.',
  USER_FUNDED_BRIDGE_RECIPIENT_NOT_OWNER: 'This bridge pays another wallet than the connected one, so it cannot be batched. It runs through its own review and wallet confirmations.',
  USER_FUNDED_BRIDGE_FLOW_CLOSED: 'This bridge\'s own flow is not open for execution on FloFi right now, so it cannot join the batch. Nothing was sent.',
};
/**
 * USER_FUNDED_PREPARED_STILL_VALID: the batch FloFi already prepared for this group can still execute on chain (less than
 * `PREPARED_MIN_REMAINING_MS`, 3 minutes, left: too little to review and confirm it again), so the server prepares no second batch that could
 * run alongside it. This request asked the wallet nothing; the earlier batch may be in the wallet (another tab or device may have handed it
 * over), so nothing here says it was never sent. Worded from the refused group's own state (`refusedGroup`), whatever it is by now:
 *   still PREPARED and valid        until when the owner waits for it, and to try again then (`PREPARED_STILL_VALID_UNTIL`) only when a fresh
 *                                   one will be possible at that time (the same rule as below, evaluated at its validity); else to confirm it
 *                                   before then, with no new request to come (`PREPARED_STILL_VALID_LAST`)
 *   its validity passed             that it expired; that a fresh one can be asked (`PREPARED_EXPIRED_AT`) only when this page would actually
 *                                   send one — it never asked the wallet for this group and lost the answer (`askedOnce`), and the run is
 *                                   running with a window that outlasts a new preparation — else to check the wallet's activity and end the
 *                                   workflow (`PREPARED_EXPIRED_CHECK_WALLET`)
 *   answered, or stopped unanswered nothing: the group's own state, or the run's "may have executed" note, says what happened (`refusalSettled`)
 *   moved on, no time to date it    nothing (it no longer describes the group)
 * The undated words only when the run view shows no group to date it from (and on /approve, which shows no group validity): true before and
 * after the request expires, they never tell the owner to confirm it unconditionally — once its validity passed, its on-chain deadline refuses
 * it and the wallet would still pay the fee.
 */
const PREPARED_STILL_VALID = 'FloFi already prepared a request for this step that may still be open in your wallet. Confirm it only within 10 minutes of when it was prepared (after that its on-chain deadline refuses it and your wallet would still pay the fee: reject it), or try again once it has expired; FloFi never prepares a second one that could run alongside it.';
const PREPARED_STILL_VALID_UNTIL = 'FloFi did not ask your wallet this time: the request it already prepared stays valid on chain until {0}, and your wallet may hold it. If your wallet shows it, confirm it there; otherwise wait until {0}, then try again. FloFi never prepares a second request that could run alongside it.';
const PREPARED_STILL_VALID_LAST = 'FloFi did not ask your wallet this time: the request it already prepared stays valid on chain until {0}, and your wallet may hold it. If your wallet shows it, confirm it there before then. FloFi will not prepare another request for this step.';
/**
 * WORKFLOW_RUN_EXPIRED: the run's window has passed, or ends before a NEW wallet request could expire (the server prepares one only while the
 * window outlasts its validity, `preparedHorizonMs`). A request FloFi prepared earlier may still be in the wallet, so never "nothing was sent".
 * Also the note shown where the due group's "Authorize" is withheld for that reason.
 */
const RUN_WINDOW_CLOSED = 'This workflow\'s time window has ended, or ends too soon for a new wallet request, so FloFi does not prepare another one for it. If a request is still open in your wallet, check your wallet\'s activity; you can end the workflow once no request of it can still execute.';
const PREPARED_EXPIRED_AT = 'The request FloFi prepared expired at {0}; you can ask for a fresh one now.';
const PREPARED_EXPIRED_CHECK_WALLET = 'The request FloFi prepared expired at {0}. FloFi will not ask your wallet for a fresh one: check your wallet\'s activity (it may have executed before it expired), then end the workflow.';
/**
 * KAN-20: a Solana Batch Payment run in place, in plain words: its Solana wallet (connected on mainnet, signed in, the one that started it)
 * and the scope of this path. The core's refusal families and C.4's earlier request are shared with /approve
 * (`SOLANA_BATCH_REFUSAL`, domain/approved-ux.ts).
 */
const SOLANA_BATCH_RUN_REFUSAL: Readonly<Record<string, string>> = {
  SOLANA_WALLET_REQUIRED: 'Connect your Solana wallet (FloFi Wallet, Phantom or Solflare) on Solana mainnet to review this workflow.',
  SOLANA_WALLET_PROOF_REQUIRED: 'Sign in with your Solana wallet to follow this workflow. The sign-in authorizes no transaction.',
  SOLANA_WALLET_SESSION_REQUIRED: 'Connect the Solana wallet that started this workflow, then try again. Nothing was signed.',
  USER_FUNDED_WALLET_CHANGED: 'Your Solana wallet changed before it signed. Nothing was signed or sent. Connect the wallet of this workflow and try again.',
  EDITOR_WORKFLOW_SOLANA_BATCH_ONLY: 'Only a Solana workflow with a Batch Payment runs here with your Solana wallet. Nothing was signed or sent.',
};
/**
 * Refusals in plain words, keyed by the bare code the server answers with: never a placeholder, because a refusal of a preparation, an
 * authorization or a Review that failed as a whole names no step (a step number would be invented, or the code shown in its place). A
 * Review's own refusal that names its step uses `STEP_REFUSAL` instead.
 */
export const EXECUTION_REFUSAL: Readonly<Record<string, string>> = {
  ...FUNDING_REFUSAL_TEXT,
  BORROW_UNSAFE_HEALTH_FACTOR: 'This Borrow would leave your Aave health factor below 2.0 after the batch. Lower the Borrow amount or supply more collateral.',
  // BUILD-FLOFI-UX-COPILOT-RELIABILITY-001 (P06): read after a reload, when the wallet may already hold the batch: nothing is said of what was sent.
  WALLET_SESSION_UNREADABLE: 'FloFi could not check your wallet sign-in. Try again.',
  // BUILD-FLOFI-PRODUCT-FIX-010 (P07)
  USER_FUNDED_TRANSFER_RECIPIENT_NOT_EOA: 'A payment of ETH in this workflow goes to a contract, not a wallet, so it cannot run in one confirmation. Nothing was sent. Use another address for it.',
  USER_FUNDED_TRANSFER_RECIPIENT_DELEGATION_UNVERIFIED: 'A payment of ETH in this workflow goes to a smart account (EIP-7702) whose code FloFi has not reviewed, so it cannot run in one confirmation. Nothing was sent. Use another address for it.',
  SIMULATION_REVERTED: 'FloFi simulated the whole batch and one of its calls would fail on chain now, so your wallet was not asked. Check the amounts, balances and allowances, then try again.',
  SWAP_MINIMUM_NOT_MET: 'A swap in this batch would deliver less than its signed minimum now, so your wallet was not asked. Try again for a fresh quote.',
  USER_FUNDED_SIMULATION_UNAVAILABLE: 'This network’s RPC cannot simulate the whole batch, so FloFi does not offer it in one confirmation. Each step is confirmed on its own instead.',
  USER_FUNDED_INSUFFICIENT_NATIVE_BALANCE: 'Your wallet does not hold enough ETH on this network for the network fee of the batch.',
  // BUILD-FLOFI-GAS-ABSTRACTION-MULTICHAIN-003: a short-ETH Robinhood Chain batch of swaps can pay its fees in tokens one swap at a time.
  USER_FUNDED_GASLESS_REQUIRES_STEP_MODE: 'Your wallet does not hold enough ETH on Robinhood Chain for the network fee of this batch, so nothing was sent. Run its swaps one step at a time: each swap can then pay its network fee from the tokens it swaps.',
  AAVE_BENEFICIARY_NOT_OWNER: 'An Aave step names another account than the connected wallet. Rebuild that step with this wallet.',
  WORKFLOW_SLIPPAGE_UNSUPPORTED: 'A swap allows more than 3% slippage, which cannot be fixed in one batch. Lower the slippage.',
  ACCOUNT_SESSION_REQUIRED: 'Sign in to FloFi to run the whole workflow with one wallet confirmation. You can still confirm each step on its own.',
  EVM_WALLET_REQUIRED: 'Connect your wallet to review the whole workflow.',
  REVIEW_EXPIRED: 'The reviewed prices expired. Review the workflow again to refresh them.',
  WALLET_REQUEST_REJECTED: 'You declined the request in your wallet. Nothing was sent. You can authorize again; the workflow can be ended once the prepared request expires.',
  // The same answer once this workflow's window no longer allows a new request (the Authorize action is gone): nothing to authorize again.
  WALLET_REQUEST_REJECTED_WINDOW_CLOSED: 'You declined the request in your wallet. Nothing was sent. FloFi does not prepare another request for this workflow; you can end it.',
  WALLET_BATCH_SENT_UNRECORDED: 'Your wallet already has the batch for these steps, but FloFi has not recorded it yet. Do not send it again: FloFi reads it back from your wallet.',
  WORKFLOW_RUN_GROUP_IN_FLIGHT: 'A prepared wallet request is still valid, so the workflow cannot be ended yet. Try again after it expires.',
  EDITOR_EXECUTION_PLAN_UNVERIFIED: 'FloFi could not compare the prepared minimums with your review, so your wallet was not asked. Try again.',
  EVM_WALLET_PROOF_REQUIRED: 'Sign in with your wallet to follow this workflow. The sign-in authorizes no transaction.',
  EDITOR_EXECUTION_PLAN_CHANGED: 'The workflow or its plan changed since your review. Nothing was asked from your wallet. Review the whole workflow again.',
  EDITOR_RUN_SIGN_IN_REQUIRED: 'Sign in with the wallet that started this workflow to follow it (the sign-in authorizes no transaction).',
  EDITOR_RUN_OTHER_WALLET: 'This workflow was started by another wallet. Connect that wallet to follow it.',
  WALLET_BATCH_SEND_UNCONFIRMED: 'Your wallet was asked to send this batch, but its answer never arrived, so FloFi cannot tell whether it was sent. Check your wallet\'s activity. FloFi will not ask your wallet for it again; the workflow can be ended once the prepared request expires.',
  EDITOR_REVIEW_RATE_LIMITED: 'Too many reviews in a short time. Wait a few minutes and review again.',
  WITHDRAW_UNSAFE_HEALTH_FACTOR: 'This Withdraw would leave your Aave health factor below 2.0 after the batch. Withdraw less or repay part of the debt first.',
  REPAY_PARTIAL_DEBT_REQUIRED: 'A Repay must be smaller than your current debt (a full repayment is not offered here). Lower the Repay amount.',
  WALLET_BATCH_NOT_SENT: 'Your wallet refused this batch before sending anything (it may not support it on this network). Nothing was sent; you can try again.',
  WALLET_BATCH_REFUSAL_RECORDED: 'FloFi recorded the refusal. It needs to check the network before you can confirm the steps separately.',
  WORKFLOW_RUN_FALLBACK_UNAVAILABLE: 'This batch cannot switch to separate confirmations. Check your wallet activity before trying again.',
  BATCH_PAYMENT_WALLET_REFUSED: 'Your wallet refused this Batch Payment. FloFi never splits it into separate transfers. Check your wallet activity before trying again.',
  WORKFLOW_EARLIER_STEP_FAILED: 'An earlier step did not complete, so this one cannot go on.',
  WORKFLOW_DELIVERY_SETTLING: 'The network is still confirming what the bridge delivered. Try again in a moment.',
  WORKFLOW_RUN_FALLBACK_NOT_READY: 'FloFi is still waiting for the network to confirm the wallet request expired. Try again in a minute.',
  WORKFLOW_RUN_FALLBACK_UNPROVEN: 'FloFi could not verify that the batch stayed off-chain. Check your wallet activity before continuing.',
  WORKFLOW_RUN_FALLBACK_NOT_THIS_REQUEST: 'The workflow changed while FloFi checked the batch. Check its latest status.',
  WALLET_WRONG_NETWORK: 'Switch your wallet to the network of this group, then try again.',
  WALLET_ACCOUNT_MISMATCH: 'Your wallet is locked or another account is selected. Unlock your wallet, select the account this run belongs to, and try again; nothing was sent.',
  // P0 universal execution: what the chain's own contracts say about a token, or what the network lacks, in plain words.
  SIMULATION_SWAP_OUTPUT_SHORT: 'A token in this batch does not deliver the full amount the swap sends (it charges a fee on transfer or changes balances), so it cannot be batched. Nothing was sent.',
  TOKEN_METADATA_MISMATCH: 'A token\'s contract does not match FloFi\'s catalog (its decimals differ on chain), so nothing was prepared.',
  CONTRACT_CODE_MISSING: 'A token in this workflow has no contract on this network, so nothing was prepared.',
  USER_FUNDED_DEADLINE_UNAVAILABLE: 'This network has no registered router to give the batch an on-chain expiry, so it is not offered as a batch. Nothing was sent.',
  USER_FUNDED_L1_FEE_UNAVAILABLE: 'FloFi could not read this network\'s data fee, so the batch was not offered. Nothing was sent; try again.',
  EDITOR_RUNS_NOT_ENABLED: 'Running a whole workflow is not enabled on this FloFi deployment.',
  HANDOFF_RATE_LIMITED: 'Too many workflow runs were started recently. Try again later.',
  HANDOFF_PENDING_LIMIT: 'Too many workflow runs are waiting for you. Finish or end one of them first.',
  EIP5792_UNSUPPORTED_CHAIN: 'Your wallet cannot batch on this network.',
  // Review fixes: a batch already handed out is never prepared a second time while it can still execute (a refusal before any wallet request);
  // a second, different answer for one group; and a browser that cannot keep the record that stops a request from being sent twice.
  USER_FUNDED_PREPARED_STILL_VALID: PREPARED_STILL_VALID,
  // Final review: a wallet batch goes to ONE browser (workflow-runs/service.ts `handedTo`); another one is refused before any wallet request.
  WALLET_BATCH_HANDED_OUT_ELSEWHERE: 'This step\'s wallet request was already handed to another browser or wallet, and FloFi gives it only to that one: if it was confirmed there, it may already have executed. Continue in that browser; once the request has expired you can end the workflow here and check your wallet\'s activity.',
  WALLET_BATCH_STATUS_MISMATCH: 'The wallet returned an invalid status for this batch or network. Check your wallet activity before continuing.',
  WALLET_BATCH_ANSWER_MISMATCH: 'Your wallet reported a different batch for this step than the one FloFi recorded: it may have run twice. Check your wallet\'s activity; FloFi recorded only the first.',
  GAS_SPONSORSHIP_WALLET_UNSUPPORTED: 'Your wallet does not support sponsored network fees on this network, and your balance there cannot pay them, so FloFi did not ask your wallet. Add native gas to this wallet, or use a wallet that supports sponsored fees, then try again.',
  WALLET_ATTEMPT_UNRECORDABLE: 'This browser could not keep a record of the request, so FloFi did not ask your wallet (that record is what stops a request from ever being sent twice). Allow site storage or use another browser, then try again.',
  // A wallet answer (or report) for a group FloFi had already stopped while its batch was unanswered: never recorded, never "nothing was sent".
  WALLET_BATCH_ANSWERED_AFTER_STOP: 'Your wallet reported a batch for a step FloFi had already stopped: it may have executed. Check your wallet\'s activity; FloFi could not record it.',
  WORKFLOW_RUN_EXPIRED: RUN_WINDOW_CLOSED,
  // BUILD-FLOFI-PRODUCT-RELIABILITY-REVENUE-001: a fixed amount of an earlier step's output is never reduced, nor topped up from the wallet.
  WORKFLOW_BINDING_INSUFFICIENT_FOR_FIXED_AMOUNT: 'The earlier step does not deliver the fixed amount the next step spends, so your wallet was not asked. Nothing was sent; lower the fixed amount or review the workflow again.',
  // P0 hotfix (E1): a bridge in the batch was refused before your wallet was asked (nothing was sent).
  BRIDGE_QUOTE_UNAVAILABLE: 'The bridge provider did not answer with a route just now, so your wallet was not asked. Nothing was sent; try again.',
  // BUILD-FLOFI-PRODUCT-RELIABILITY-REVENUE-001 (E08): the constraint is the minimum the owner accepted to receive (amount − its slippage share), not a price move.
  BRIDGE_FEE_ABOVE_LIMIT: 'The bridge fee would leave less than the minimum you accepted to receive for this amount, so your wallet was not asked. Nothing was sent; bridge a larger amount or accept a lower minimum.',
  BRIDGE_QUOTE_VALIDITY_SHORT: 'The bridge quote would expire before the batch could execute, so your wallet was not asked. Nothing was sent; try again.',
  BRIDGE_FILL_DEADLINE_SHORT: 'The bridge deadline leaves too little time for the delivery, so your wallet was not asked. Nothing was sent; try again.',
  BRIDGE_EXCLUSIVITY_INVALID: 'The bridge quote reserves its delivery past its own deadline, so your wallet was not asked. Nothing was sent; try again.',
  SIMULATION_BRIDGE_DEPOSIT_MISMATCH: 'FloFi simulated the batch and the bridge deposit would not be exactly the one you sign, so your wallet was not asked. Nothing was sent.',
  ROUTER_DEPOSITS_PAUSED: 'Bridge deposits are paused on this network right now, so your wallet was not asked. Nothing was sent.',
  ROUTER_FILLS_PAUSED: 'Bridge deliveries are paused on the destination network right now, so your wallet was not asked. Nothing was sent.',
  ROUTER_UNEXPECTED_CONTRACT: 'A bridge contract is not the one FloFi verified, so nothing was prepared. Nothing was sent.',
  ACROSS_CALLDATA_MISMATCH: 'The bridge quote did not match what FloFi asked for (amount, recipient or tokens), so your wallet was not asked. Nothing was sent.',
  // ADR-0010: a network fee paid from the owner's USDC through Circle — every refusal before anything is relayed (nothing was sent).
  ...CIRCLE_REFUSAL,
  // Review UX1: the Editor's Review bound the mechanism, and a run cannot be reviewed again in place: end it and review again (never "review
  // again" with no way to do it).
  GAS_MECHANISM_CHANGED_REVIEW_REQUIRED: EDITOR_MECHANISM_CHANGED,
  // Final review (P3): found at Authorize, before the first group was stored: the run was ended at once (nothing to end); review again.
  EDITOR_MECHANISM_CHANGED_NOT_STARTED,
  ...SOLANA_BATCH_REFUSAL,
  ...SOLANA_BATCH_RUN_REFUSAL,
  ...SOLANA_GROUP_REFUSAL,
  ...OWN_BATCH_REFUSAL,
};
/** The words the Review panel uses for a refusal or an action's error (BUILD-FLOFI-UX-EDITOR-FINOPS-001: also said by the Simulate panel). */
export const workflowRunErrorText = (error: string) => EXECUTION_REFUSAL[error] ?? floFiWalletMessage(error)
  ?? (error.startsWith('SOLANA_BATCH_PAYMENT_') ? SOLANA_BATCH_FALLBACK : 'FloFi could not complete this request ({0}). Nothing was sent.');
/** A Review refusal that names the step it is about (`refusal.step`, shown as {0}): only then is a step number written. */
export const STEP_REFUSAL: Readonly<Record<string, string>> = {
  SIMULATION_REVERTED: 'FloFi simulated the whole batch and step {0} would fail on chain now. Check its amount, balance and allowance; nothing was sent.',
  SWAP_MINIMUM_NOT_MET: 'The swap in step {0} would deliver less than its signed minimum now. Review again for a fresh quote.',
  USER_FUNDED_TRANSFER_RECIPIENT_NOT_EOA: 'The payment of ETH in step {0} goes to a contract, not a wallet, so this workflow cannot run in one confirmation. Nothing was sent. Use another address for it.',
  USER_FUNDED_TRANSFER_RECIPIENT_DELEGATION_UNVERIFIED: 'The payment of ETH in step {0} goes to a smart account (EIP-7702) whose code FloFi has not reviewed, so this workflow cannot run in one confirmation. Nothing was sent. Use another address for it.',
};
/** The panel's sentence for a Review's refusal: the step's number only when the Review names the step, otherwise the code's own placeholder-free words. */
const refusalNotice = (refusal: NonNullable<EditorExecutionReview['refusal']>): readonly [string, string] => {
  const step = refusal.step !== null ? STEP_REFUSAL[refusal.code] : undefined;
  return step ? [step, String(refusal.step! + 1)] : [EXECUTION_REFUSAL[refusal.code] ?? (refusal.code.startsWith('SOLANA_BATCH_PAYMENT_') ? SOLANA_BATCH_FALLBACK
    : 'FloFi cannot prepare this workflow now ({0}). Nothing was sent.'), refusal.code];
};
/**
 * BUILD-FLOFI-PRODUCT-FIX-010 (P12): where this workflow's simulation as a whole stands, as the chat says it: the same Review, and the same words for a
 * refusal or an error, that the Simulate stage shows. A Review that ran out is none: it is simulated again.
 */
export function wholeReviewStatus(state: Pick<EditorWorkflowRunState, 'phase' | 'review' | 'error'>, now = Date.now()): { readonly state: 'NONE' | 'RUNNING' | 'READY' | 'REFUSED'; readonly reason?: (language: 'EN' | 'PT') => string } {
  const { review, error } = state;
  if (state.phase === 'reviewing') return { state: 'RUNNING' };
  const said = (notice: readonly [string, string]) => (language: 'EN' | 'PT') => translate(language, ...notice);
  if (error) return { state: 'REFUSED', reason: said([workflowRunErrorText(error), error]) };
  if (review?.refusal) return { state: 'REFUSED', reason: said(refusalNotice(review.refusal)) };
  return { state: review && !(review.validUntil && Date.parse(review.validUntil) <= now) ? 'READY' : 'NONE' };
}
const fmtTime = (iso: string, language: string) => new Date(iso).toLocaleTimeString(language === 'PT' ? 'pt-BR' : 'en-US', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
/**
 * A native fee in wei as ETH by the shared rule of these fee sentences (`feeAmountText`): six significant digits rounded up, so an estimate or a
 * ceiling never reads below itself and a non-zero fee never reads 0 (BUILD-FLOFI-PRODUCT-RELIABILITY-REVENUE-001, R06; formerly cut to 6 decimals).
 */
const nativeFeeText = (wei: string, chain: string) => feeAmountText(wei, 'wei', null, 'up', chain);
/** An Aave health factor (1e18) truncated to 2 decimals: a value below 2 never reads as 2.00. */
const healthFactor = (wad: string) => { const v = BigInt(wad); return v >= 10n ** 30n ? '∞' : (Number(v / 10n ** 16n) / 100).toFixed(2); };
/** P07: the amount as recorded, its unit shown as the verified symbol when it is an unlisted Solana mint's short-mint stand-in (display only). */
const amountText = (a: ReviewAmount | null | undefined) => {
  if (!a?.text) return null;
  const unit = a.text.split(' ').at(-1) ?? '', shown = displaySymbolFor(a.asset, unit);
  return shown === unit ? a.text : `${a.text.slice(0, -unit.length)}${shown}`;
};
/**
 * A step the run asks the owner to sign through its own flow (a bridge, liquidity, a step resumed step by step): the Editor does not host that
 * flow, so it links the shared signing page, which resumes this run by its approval reference (wallet proof required there; no new authority).
 */
const approvalSlotHref = (run: RunView) => run.nextAction === 'OWNER_SIGNS_STEP' && /^apr_[a-z2-7]{26}$/.test(run.approvalId ?? '') ? `/approve#${run.approvalId}` : null;
/** How a HALTED run is described: the one rule the Editor and /approve share (workflow-runs/state-machine.ts). */
export { haltedAs };
/** The server's own Resume rule (`RunView.resumable`); undefined only for a view from a server that does not send it yet. */
const serverResumable = (run: RunView): boolean | undefined => {
  const said = (run as { readonly resumable?: unknown }).resumable;
  return typeof said === 'boolean' ? said : undefined;
};
/**
 * A step or group whose wallet batch was handed to the owner's wallet and never answered: it may have executed before its on-chain deadline.
 * Only an answered state (`ANSWERED_STATES`) keeps its own label when it carries WALLET_BATCH_OUTCOME_UNKNOWN (e.g. a late answer recorded after
 * it). Every other state — BLOCKED ("Stopped before submission") when the run stopped at its expiry, SKIPPED ("Not run") when it was ended,
 * anything else — would claim the batch did not run, which nothing proves.
 */
const batchUnanswered = (item: { readonly state: string; readonly code: string | null }) => item.code === WALLET_BATCH_OUTCOME_UNKNOWN && !ANSWERED_STATES.includes(item.state);
/**
 * Whether the run's halted or ended words say a batch may have executed: any step or group carries WALLET_BATCH_OUTCOME_UNKNOWN (the run was
 * stopped at its expiry or ended while a batch it handed to the owner's wallet had no recorded answer), whatever state it shows now — the
 * server's own rule for the run's note (workflow-runs/service.ts) and the channels' (channels/core/status.ts). Such a run never "stopped before
 * anything was sent" or "before any step completed", and never says the reconciled steps' funds still rest in the wallet. A COMPLETED run
 * reconciled every step, and says so.
 */
const outcomeUnknown = (run: RunView) => run.state !== 'COMPLETED'
  && (run.groups.some(g => g.code === WALLET_BATCH_OUTCOME_UNKNOWN) || run.steps.some(s => s.code === WALLET_BATCH_OUTCOME_UNKNOWN));
/** A step's or group's state in words; one whose wallet batch may have executed unseen says so instead of "Not run" or "Stopped before submission". */
const stateText = (labels: Readonly<Record<string, string>>, item: { readonly state: string; readonly code: string | null }) =>
  batchUnanswered(item) ? 'Its batch may have executed before it expired; check your wallet\'s activity' : labels[item.state] ?? item.state;
/**
 * A step's state in words. A user-funded run's DELEGATED step belongs to its group, so it says what that group shows: signed in the wallet,
 * waiting for it while the run can still ask, else not signed (a halted or ended run) — never "authorized" for a group nothing was signed for.
 * The channels' rule (channels/core/status.ts) and /approve's.
 */
const stepText = (run: RunView, step: RunView['steps'][number]) => {
  if (batchUnanswered(step) || run.mode !== 'USER_FUNDED' || step.state !== 'DELEGATED') return stateText(STEP_STATE, step);
  const group = run.groups.find(g => g.steps[0] <= step.index && step.index <= g.steps[1]);
  return group && refusedInWallet(group) ? 'Refused in your wallet' : group?.signed ? 'Signed in your wallet' : ['RUNNING', 'ATTENTION'].includes(run.state) ? 'Waiting for your wallet' : 'Not signed';
};

/** A Circle-paid request being signed: which signature the wallet shows now, and of how many (absent: two). */
export type CircleSigning = { readonly stage: 1 | 2 | 3; readonly cap: string; readonly of?: 3; /** MASTER-002 (P02): a first use paid in ETH (two signatures, no permit). */ readonly eth?: true };
/** A Review line: its translated words, with every amount, asset and network in the numeric face. */
/** UX-01/UX-03: the step names a summary card uses (a transfer reads "Send", as on its Canvas card). */
const STEP_TITLE: Readonly<Record<string, string>> = { ...ACTION, transfer: 'Send' };
/** A step's amounts: what it spends (rounded UP) and what it is expected to deliver ("≈", nearest) or delivers exactly (rounded DOWN). */
function StepAmounts({ step }: { step: ReviewStepItem }) {
  const spend = step.spend && <TokenUnitsText units={step.spend.units} decimals={step.spend.decimals} symbol={step.spend.symbol} rounding="up"/>;
  const receive = step.receive && <TokenUnitsText units={step.receive.units} decimals={step.receive.decimals} symbol={step.receive.symbol}
    rounding={step.receiveKind === 'exact' ? 'down' : 'nearest'} estimate={step.receiveKind === 'expected'}/>;
  return <>{spend}{spend && receive ? ' → ' : null}{receive}</>;
}
/**
 * UX-01 (Simulate, icons) and UX-03 (Execute, numbered): the whole-workflow Review's steps in the shared step card — the same values as the Review's
 * own lines (`reviewBlockView`), the recipient shortened with its full address one click away .
 */
function ReviewStepsCard({ review, variant }: { review: EditorExecutionReview; variant: 'icons' | 'numbered' }) {
  const items = reviewStepItems(review).map(step => ({ key: String(step.index), action: step.action, title: STEP_TITLE[step.action] ?? step.action,
    amount: step.spend || step.receive ? <StepAmounts step={step}/> : null,
    network: step.destination ? `${step.network} → ${step.destination}` : step.network,
    recipient: step.recipient ? { address: step.recipient, own: ownWallet(step.recipient, review.owner) } : null }));
  return <StepSummaryCard items={items} variant={variant}/>;
}

function rich(tr: (key: string, ...parameters: string[]) => string, line: ReviewBlockText, language: 'EN' | 'PT' = 'EN') {
  const parts = tr(line.key).split(/\{(\d)\}/);
  return parts.map((part, index) => index % 2 ? <span key={index} className="numeric">{localAmount(tr(line.parameters[Number(part)] ?? ''), language)}</span> : part);
}

/**
 * Board 06: the Review's ONE primary action, hosted by the chat-first Editor's footer (the panel then shows none): "Review whole workflow" until
 * a Review exists, "Execute workflow" while a grouped Review is valid, "Review again" once it expired or could not be grouped. The same
 * handlers, labels and disabled rules the panel's own buttons have; nothing else.
 */
export function EditorWorkflowRunPrimaryAction({ state }: { state: EditorWorkflowRunState }) {
  const { t: tr } = useLocale();
  const { review, phase } = state;
  const [now, setNow] = useState(() => Date.now());
  const until = review?.validUntil ? Date.parse(review.validUntil) : null;
  useEffect(() => {
    if (until === null || until <= Date.now()) return;
    const timer = setTimeout(() => setNow(Date.now()), Math.min(until - Date.now() + 50, 2 ** 31 - 1));
    return () => clearTimeout(timer);
  }, [until]);
  if (!state.canReview) return null;
  const busy = ['reviewing', 'authorizing', 'proving', 'wallet', 'confirming'].includes(phase);
  const expired = until !== null && until <= Math.max(now, Date.now());
  if (review && state.grouped && !expired) return <button type="button" className="primary editor-run-authorize" disabled={busy} aria-busy={busy || undefined}
    onClick={() => void state.authorize()}>{tr(phase === 'authorizing' ? 'Preparing your wallet request…' : 'Execute workflow')}</button>;
  return <button type="button" className="primary" disabled={busy} aria-busy={phase === 'reviewing' || undefined} onClick={() => void state.startReview()}>
    {tr(phase === 'reviewing' ? 'Reviewing the whole workflow…' : expired ? 'Refresh review' : review ? 'Review again' : 'Review whole workflow')}</button>;
}

/** The run's group whose authorization is due now, and whether its request can still be prepared or must be reviewed again. */
function dueNow(state: Pick<EditorWorkflowRunState, 'run' | 'review' | 'phase' | 'error' | 'unrecorded'>, now: number) {
  const { run, review, phase, error } = state;
  const currentGroup = run?.groups.find(g => g.steps[0] <= run.currentStep && run.currentStep <= g.steps[1]) ?? null;
  const dueGroup = run && run.nextAction === 'OWNER_SIGNS_GROUP' && currentGroup && !state.unrecorded && !['wallet', 'confirming', 'authorizing', 'confirm-update'].includes(phase)
    ? currentGroup : null;
  // A wallet batch group is offered only while the server would hand out a request for it rather than refuse WORKFLOW_RUN_EXPIRED: a fresh
  // preparation (the run's window outlasts its validity: workflow-runs/service.ts `preparedHorizonMs`), or the request it already prepared while
  // that is still valid (handed out again, or refused as USER_FUNDED_PREPARED_STILL_VALID with its own words). An unreadable time fails closed.
  const preparable = (g: RunView['groups'][number]) => g.strategy !== 'EVM_WALLET_BATCH' || Boolean(run && Date.parse(run.expiresAt) > now + BATCH_PREPARATION_VALIDITY_MS)
    || (g.state === 'PREPARED' && g.validUntil !== null && Date.parse(g.validUntil) > now);
  const due = dueGroup !== null && preparable(dueGroup);
  // Review UX1: the run's first group came back with another fee mechanism than this Review bound. Preparing it again could only be refused
  // again (or leave a fresh batch that blocks ending the run until it expires), so "Authorize" is not offered: the owner ends and reviews again.
  const mechanismChanged = error === 'GAS_MECHANISM_CHANGED_REVIEW_REQUIRED' && Boolean(review) && currentGroup?.index === 0;
  return { currentGroup, dueGroup, due, mechanismChanged };
}

/**
 * BUILD-FLOFI-UX-COPILOT-RELIABILITY-001 (P04): what the round button under the running card does for a whole-workflow run: authorize the Review or the group that
 * is due, refresh an expired Review, or show that a request is open or settling. Null for everything the panel must explain first (updated
 * minimums to confirm, a stopped run, a batch whose answer is unknown). The same handlers the footer and the panel use.
 */
export function runCardAction(state: EditorWorkflowRunState, now = Date.now()): { readonly look: StepButtonLook; readonly name: string; readonly signs: boolean; readonly act: () => void } | null {
  const { run, review, phase } = state, busy = (name: string) => ({ look: 'busy' as const, name, signs: true, act: () => {} });
  // FloFi's own consent card is waiting for an answer in the panel: nothing is being processed.
  if (state.consent) return null;
  // The card beside the Canvas (or the plan's own row) says what changed since the Review; the press that accepts it opens the wallet for exactly that.
  if (phase === 'confirm-update' && state.updated.length) return { look: 'act', name: 'Confirm and continue in my wallet', signs: true, act: () => void state.confirmUpdate() };
  // `proving`: the wallet is showing FloFi's sign-in message, which authorizes nothing.
  if (phase === 'wallet' || phase === 'confirming' || phase === 'proving') return busy('Waiting for wallet…');
  if (phase === 'authorizing') return busy('Preparing your wallet request…');
  if (phase === 'confirm-update' || state.unloaded || state.unrecorded) return null;
  if (run) {
    const { due, mechanismChanged } = dueNow(state, now);
    if (due && !mechanismChanged) return { look: 'act', name: 'Sign and execute', signs: true, act: () => void state.authorizeDue() };
    return run.state === 'RUNNING' && run.nextAction === 'WAITING_FOR_RECONCILIATION' ? busy('Processing transaction…') : null;
  }
  if (!state.canReview || !review) return null;
  if (phase === 'reviewing') return busy('Reviewing the whole workflow…');
  const expired = Boolean(review.validUntil && Date.parse(review.validUntil) <= now);
  return state.grouped && !expired ? { look: 'act', name: 'Sign and execute', signs: true, act: () => void state.authorize() }
    : { look: 'act', name: expired ? 'Refresh review' : 'Review again', signs: false, act: () => void state.startReview() };
}
export function EditorWorkflowRunCardAction({ state }: { state: EditorWorkflowRunState }) {
  const [, tick] = useState(0);
  // A Review's validity and a group's window end without any other change: what the button does follows the clock, and is read again at the click.
  useEffect(() => { const timer = setInterval(() => tick(n => n + 1), 1_000); return () => clearInterval(timer); }, []);
  const action = runCardAction(state);
  return action && <CanvasStepButton name={action.name} look={action.look} signs={action.signs} kind={action.signs ? 'execute' : 'simulate'} onClick={() => { const now = runCardAction(state); if (now?.look === 'act' && now.name === action.name) now.act(); }}/>;
}

/**
 * BUILD-FLOFI-UX-EDITOR-FINOPS-001 (B2): the Simulate stage's ONE primary action for the whole-workflow path, inside the Simulate panel. The
 * whole-workflow Review IS this workflow's simulation (read-only: every step together, nothing signed or sent), so it runs the same `startReview`
 * the Execute footer ran, and the owner stays on Simulate to read the result; "Review operation" then opens Execute.
 */
export function EditorWorkflowSimulateAction({ state, start = state.startReview, waiting = false, disabled = false, reason = null }: { state: EditorWorkflowRunState; /** What the press starts (default: the Review alone). */ start?: () => unknown;
  /** Pressed, and waiting for the wallet this browser is still bringing back. */ waiting?: boolean; disabled?: boolean; reason?: string | null }) {
  const { t: tr } = useLocale();
  const { review, phase } = state;
  const expired = Boolean(review?.validUntil && Date.parse(review.validUntil) <= Date.now());
  const busy = ['reviewing', 'authorizing', 'proving', 'wallet', 'confirming'].includes(phase);
  const closed = disabled || !state.canReview;
  return <div className="canvas-lifecycle-control">
    <WorkflowButton quiet={Boolean(review && !expired && !review.refusal)} again={Boolean(review && (expired || review.refusal))} type="button" className="primary" data-lifecycle-action="workflow-simulate" disabled={closed || busy || waiting} aria-busy={phase === 'reviewing' || waiting || undefined}
      onClick={() => void start()}>
      {tr(phase === 'reviewing' || waiting ? 'Simulating workflow…' : review && (expired || review.refusal) ? 'Simulate again' : 'Simulate workflow')}</WorkflowButton>
    {closed && reason && <p role="status">{tr(reason)}</p>}
  </div>;
}

export function EditorWorkflowRunPanel({ state, view = 'panel', nodes = [], actionsOutside = false, cardsShowRun = true, stage = 'execute', summary = null, next = null, caution = null }: { state: EditorWorkflowRunState;
  /** BUILD-FLOFI-UX-COPILOT-RELIABILITY-001 (P05): the Canvas's cards state this very run (its revision); otherwise the panel keeps its action and its progress. */ cardsShowRun?: boolean;
  /** BUILD-FLOFI-STRATEGY-RISK-INTELLIGENCE-001: a risk of the workflow as it was set, said before the button that goes on from the result and in the Review the owner authorizes (`SLIPPAGE_WARNING`). A catalog key. */ caution?: string | null;
  /** UX-05: on Simulate, the panel's one next action once the result is valid (Continue to authorization: navigation to Execute only). */
  next?: ReactNode;
  /** The chat-first Editor hosts the Review's primary action in its footer (`EditorWorkflowRunPrimaryAction`); the panel shows none before a run. */
  actionsOutside?: boolean;
  /**
   * BUILD-FLOFI-UX-EDITOR-FINOPS-001 (Caio, B2/C1/C2): `simulate` presents the same whole-workflow Review as the Simulate stage's result — the steps,
   * their expected amounts, the minimum and the network fee, with no authorization language (no "You are authorizing", permissions or wallet
   * requests). `execute` (default) is the Review the owner authorizes: C1 while valid; C2 once expired (the summary, the fee and permissions marked
   * as needing a refreshed Review, the authorization unavailable). Presentation only: the same Review, handlers and gates.
   */
  stage?: 'simulate' | 'execute';
  /**
   * BUILD-FLOFI-WORKFLOW-STATE-ISOLATION-001: V2 shows a valid Review as `facts` (`simulation-facts.tsx`), and as `details` everything the owner may read before
   * signing: accesses, minimums, limits, fees and confirmations, one press away beside the button that signs. `panel`: the other surfaces, as before.
   */
  view?: 'panel' | 'facts' | 'details';
  /** The plan's step of each step of the Review, in its order. */ nodes?: readonly string[];
  /** C2: the workflow's operations as configured on the Canvas (`OperationSummary`), shown in place of the expired Review's figures. */
  summary?: ReactNode }) {
  const { t: tr, language } = useLocale();
  const { review, run, phase, error } = state;
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { const timer = setInterval(() => setNow(Date.now()), 1_000); return () => clearInterval(timer); }, []);
  // BUILD-FLOFI-UX-COPILOT-RELIABILITY-001 (P04/P05): the running card holds the action and states its own progress, so the panel keeps the transactions,
  // what the owner must read before authorizing the next group, and every problem with its way out.
  const compact = useContext(CompactRunContext);
  const chat = useContext(ChatExecutionContext), rowsShown = useContext(ChatEstimateContext) !== null;
  const onCanvas = useCanvasHostsAction() && cardsShowRun && stage === 'execute' && Boolean(run);
  if (!state.visible) return null;
  const expired = Boolean(review?.validUntil && Date.parse(review.validUntil) <= now);
  const busy = ['reviewing', 'authorizing', 'proving', 'wallet', 'confirming'].includes(phase);
  const refusal = review?.refusal ? tr(...refusalNotice(review.refusal)) : null;
  const runStep = (index: number) => run?.steps.find(s => s.index === index) ?? null;
  const plannedOf = (index: number) => run?.groups.flatMap(g => g.planned?.steps ?? []).find(s => s.index === index) ?? null;
  const { currentGroup, dueGroup, due, mechanismChanged } = dueNow(state, now);
  const fallbackAt = currentGroup?.batchFallbackAt, refusedEndsAt = refusedPaymentEndsAt(currentGroup);
  // The due group's request can no longer be prepared: no "Authorize" (it would only be refused); the panel says why instead.
  const windowClosed = dueGroup !== null && !due;
  // The prepared wallet request(s) of the run view, dated by the LATEST validity: while any of them is still valid it is never called expired.
  // FloFi Wallet's own batch is in no wallet (MASTER-002, P01: only FloFi sends it), so it holds nothing back.
  const preparedUntil = run?.groups.filter(g => g.state === 'PREPARED' && g.strategy === 'EVM_WALLET_BATCH' && !g.flofiSends && g.validUntil && Number.isFinite(Date.parse(g.validUntil)))
    .map(g => g.validUntil!).sort((a, b) => Date.parse(b) - Date.parse(a))[0] ?? null;
  // A prepared wallet request still valid (the wallet may hold it): the run cannot be ended yet.
  const heldUntil = preparedUntil && Date.parse(preparedUntil) > now ? preparedUntil : null;
  // A run whose wallet batch was handed out and never answered (stopped at its expiry or ended): it may have executed before its deadline.
  const unanswered = run ? outcomeUnknown(run) : false;
  // "Nothing was sent" only while nothing can have reached the wallet: once a batch was handed over or a group signed, the request stands.
  const mayHold = state.unrecorded || unanswered || Boolean(run?.groups.some(g => g.signed || ['AUTHORIZED', 'SUBMITTED', 'UNCERTAIN', 'RECONCILED'].includes(g.state)));
  // The wallet was asked for this group and FloFi never asks it again (`heldBatch`), so rejecting it there no longer brings a fresh request —
  // except while the wallet prompt is open: a rejection then answers (nothing sent) and the group is offered again.
  const askedOnce = state.unrecorded && phase !== 'wallet';
  // This page would hand a FRESH request to the wallet for an expired one at time `at`: it never asked the wallet for it and lost the answer,
  // and the server would prepare one then (a running run whose window outlasts a new preparation's validity: workflow-runs/service.ts
  // `preparedHorizonMs`).
  const freshAt = (at: number) => Boolean(run && !askedOnce && ['RUNNING', 'ATTENTION'].includes(run.state) && Date.parse(run.expiresAt) > at + BATCH_PREPARATION_VALIDITY_MS);
  const freshRequest = freshAt(now);
  // USER_FUNDED_PREPARED_STILL_VALID, worded from the refused group's own state (see `PREPARED_STILL_VALID`), dated by its validity itself (NOT
  // only while it is still in the future: `now` ticks while the refusal stays on screen). A state without `refusedGroup` dates it from the run
  // view's prepared wallet batches (the latest validity).
  const refused = error !== PREPARED_STILL_VALID_CODE || !run ? null : typeof state.refusedGroup === 'number' ? run.groups.find(g => g.index === state.refusedGroup) ?? null
    : run.groups.find(g => g.state === 'PREPARED' && g.strategy === 'EVM_WALLET_BATCH' && g.validUntil === preparedUntil) ?? null;
  const refusedUntil = refused?.validUntil && Number.isFinite(Date.parse(refused.validUntil)) ? refused.validUntil : null;
  // Not past PREPARED yet (PLANNED: a run view older than the server's preparation).
  const refusedOpen = refused === null || refused.state === 'PREPARED' || refused.state === 'PLANNED';
  const stillValidText = (): string | null => {
    if (refused && refusalSettled(refused)) return null;
    if (refusedUntil && Date.parse(refusedUntil) <= now)
      return tr(refusedOpen && freshRequest ? PREPARED_EXPIRED_AT : PREPARED_EXPIRED_CHECK_WALLET, fmtTime(refusedUntil, language));
    if (!refusedOpen) return null;
    // "Wait until then, then try again" only when a fresh request will be possible at that time; else the request on hand is the last one.
    return refusedUntil ? tr(freshAt(Date.parse(refusedUntil)) ? PREPARED_STILL_VALID_UNTIL : PREPARED_STILL_VALID_LAST, fmtTime(refusedUntil, language))
      : tr(PREPARED_STILL_VALID);
  };
  const errorText = !error ? null : error === PREPARED_STILL_VALID_CODE ? stillValidText()
    : error === 'WALLET_REQUEST_REJECTED' && windowClosed ? tr(EXECUTION_REFUSAL.WALLET_REQUEST_REJECTED_WINDOW_CLOSED!)
    : tr(EXECUTION_REFUSAL[error] ?? floFiWalletMessage(error) ?? (mayHold
      ? 'FloFi could not complete this request ({0}). What your wallet already has stands: FloFi keeps following it and never sends it again.'
      : error.startsWith('SOLANA_BATCH_PAYMENT_') ? SOLANA_BATCH_FALLBACK : 'FloFi could not complete this request ({0}). Nothing was sent.'), error);
  // "End workflow" follows the server's own rule (`canEndWorkflow`, the one /approve and the store's cancellation use): e.g. a group whose batch
  // the wallet reported not sent is BLOCKED but keeps its authorization, and its HALTED run can (only) be ended. One stricter case: a signed user
  // operation FloFi has not relayed stays valid on chain until the owner cancels it, which only /approve offers, so it is not ended from here.
  const unrelayed = run?.groups.some(g => g.strategy === 'EVM_USER_OPERATION' && g.signed && !['SUBMITTED', 'UNCERTAIN', 'RECONCILED', 'FAILED'].includes(g.state)) ?? false;
  const endable = Boolean(run && canEndWorkflow(run, run.steps, run.groups, new Date(now)) && !unrelayed);
  // Resume is offered exactly when the server would accept it (`run.resumable`, its own `resumeRefusal`: inside the run's window, an owner-step
  // group's BLOCKED step too); only a view without that field falls back to this page's own reading, which never resumes a group whose batch was
  // handed to the wallet and never answered (it may have executed).
  const resumable = run ? serverResumable(run) ?? (run.state === 'HALTED' && currentGroup?.state === 'BLOCKED' && !currentGroup.signed
    && currentGroup.code !== WALLET_BATCH_OUTCOME_UNKNOWN) : false;
  // A run whose batch may have executed unseen (`unanswered`) is never "stopped before anything was sent", whatever a view without the server's
  // own `halted` would suggest (fails closed to STOPPED).
  const halted = run?.state === 'HALTED' ? (unanswered && haltedAs(run) === 'NOTHING_SENT' ? 'STOPPED' : haltedAs(run)) : null;
  const counts = review?.counts;
  // P0 hotfix (E1): a step's words from the shared execution vocabulary where a batched bridge adds a fact (its delivery awaited, or not observed);
  // otherwise the step's own words. Progress counts reconciled steps only; a group whose delivery is awaited says so.
  const stepWords = (r: RunView, step: RunView['steps'][number]) => {
    const p = runStepPhase(r, step);
    return p && p.phase !== 'RECONCILED' ? tr(EXECUTION_PHASE_LABEL[p.phase], p.network ? tr(p.network) : '') : tr(stepText(r, step));
  };
  const progress = run ? runProgress(run) : null, awaited = run ? awaitedDelivery(run) : null;
  const groupWords = (g: RunView['groups'][number]) => g.delivery?.state === 'AWAITING_DESTINATION' && (g.state === 'SUBMITTED' || g.state === 'UNCERTAIN') && awaited
    ? `${tr(EXECUTION_PHASE_LABEL.CONFIRMED_AT_SOURCE, tr(awaited.source))} · ${tr(EXECUTION_PHASE_LABEL.AWAITING_DESTINATION, tr(awaited.destination))}`
    : g.state === 'FAILED' && g.code === 'BRIDGE_REFUNDED' ? tr('Refunded') : tr(refusedInWallet(g) ? 'Refused in your wallet' : stateText(GROUP_STATE, g));
  // MASTER-002 (P01): a FloFi Wallet batch the chain proved never ran says so. MASTER-003 (P08): and a Circle-paid operation left out of its time window.
  const neverRan = run?.groups.map(g => CIRCLE_LEFT_OUT[circleLeftOutReason(g.code, Boolean(g.gasPayment?.upgrade)) ?? ''] ?? OWN_BATCH_ENDED[g.code ?? '']).find(Boolean) ?? null;
  const bridgeTo = review?.steps.find(step => step.action === 'bridge')?.destination ?? null;
  // Board 06: before any run exists (nothing authorized yet), the Review reads as what the owner is authorizing, in plain words; everything else it
  // said before stays in its records (V2 UX cleanup 001: no Technical details). A run, or one that cannot be loaded, keeps its own view.
  const fresh = !run && !state.started && !state.unloaded && (Boolean(review) || state.canReview);
  // The chat-first Editor hosts this Review's ONE primary action (Review / Authorize) in its footer (`EditorWorkflowRunPrimaryAction`).
  const footerActions = fresh && actionsOutside;
  // ADR-0010: a fee in its own unit (a token amount never reads as ETH), who paid it, and Circle's protocol facts (Technical details only).
  const usdcFee = (amount: string) => feeAmountText(amount, 'token', { symbol: 'USDC', decimals: 6 });
  const groupFee = (fee: NonNullable<RunView['groups'][number]['maxFee']>) => feeAmountText(fee.amount, fee.unit, fee.token ?? null);
  const paidWords = (paid: NonNullable<RunView['groups'][number]['gasPaid']>, chain: string) => paid.paidInToken
    ? tr(chain.startsWith('solana:') ? 'Network fees paid: {0} from your wallet to Pimlico' : 'Network fee paid: {0}', feeAmountText(paid.paidInToken.amount, 'token', paid.paidInToken))
    : paid.sponsored ? tr('Gas paid by FloFi: {0}', feeAmountText(paid.amount, paid.unit, null, 'up', chain)) : tr('network fees paid: {0}', feeAmountText(paid.amount, paid.unit, null, 'up', chain));
  const circleDetails = (payment: { readonly paymaster: string; readonly entryPoint: string; readonly permitCap: string } | null | undefined) => payment
    ? ` · ${tr('Circle paymaster {0} · EntryPoint {1} · USDC permit cap {2}', payment.paymaster, payment.entryPoint, usdcFee(payment.permitCap))}`
      + ` · ${tr('What is left of the permit cap stays approved to Circle\'s paymaster until your next USDC permit replaces it.')}` : '';
  // BUILD-FLOFI-EDITOR-VISUAL-FIDELITY-002 (TEC-01/TEC-02): the same facts as before, in short labelled groups (only the groups this Review has data
  // for), each value said once and in its own row; a recipient is shown in full with a copy control. Nothing is omitted,
  // changed or added, and the material rows (steps, amounts, minimum, fee, permission, wallet requests, validity) stay visible above it.
  const stepLabel = (index: number, label: string) => `${tr('Step {0}', String(index + 1))} · ${label}`;
  const sol = (lamports: string) => feeAmountText(lamports, 'lamports');
  const feeWords = (g: EditorExecutionReview['groups'][number]): string | null => g.gasPayment ? tr('Network fee, at most {0} — paid from your USDC through Circle', usdcFee(g.gasPayment.maxFee.amount))
    // KAN-20: a Solana Batch Payment's network fee and, only when a recipient needs a token account, the deposits at most (both in SOL).
    : g.solanaBatch ? /^[1-9][0-9]*$/.test(g.solanaBatch.maximumAccountCreationLamports)
      ? tr('about {0} in network fees, plus up to {1} in deposits for recipients who need a token account; your wallet pays both in SOL', sol(g.solanaBatch.estimatedFeeLamports),
        sol(g.solanaBatch.maximumAccountCreationLamports))
      : tr('about {0} in network fees; your wallet pays it in SOL', sol(g.solanaBatch.estimatedFeeLamports))
    : g.fee?.sponsorship === 'REQUIRED' ? tr('Sponsored network fee: FloFi offers to pay it (your wallet must support sponsored fees on this network)')
    // MASTER-002: a fee FloFi fixed (a first use, FloFi Wallet's own batch): the wallet sets none of it.
    : (g.firstUse || g.ownFee === 'MAXIMUM') && g.fee ? tr(FIRST_USE_CONSENT.FEE, nativeFeeText(g.fee.maxWei, g.chain))
    : g.ownFee && g.fee ? tr(OWN_BATCH_FEE_TODAY, nativeFeeText(g.fee.estimatedWei, g.chain), nativeFeeText(g.fee.maxWei, g.chain))
    : g.fee ? tr('about {0} in network fees (up to {1} at today\'s prices; your wallet sets the final fee)', nativeFeeText(g.fee.estimatedWei, g.chain), nativeFeeText(g.fee.maxWei, g.chain))
    : run?.groups[g.index]?.maxFee?.unit === 'wei' && !run.groups[g.index]!.maxFee!.estimated ? tr('At most {0} in network fees', nativeFeeText(run.groups[g.index]!.maxFee!.amount, run.groups[g.index]!.chain))
    : run?.groups[g.index]?.maxFee?.unit === 'wei' ? tr('up to {0} in network fees at today\'s prices; your wallet sets the final fee', nativeFeeText(run.groups[g.index]!.maxFee!.amount, run.groups[g.index]!.chain))
    : run?.groups[g.index]?.maxFee?.unit === 'lamports' && !run.groups[g.index]!.maxFee!.token
      ? tr('up to {0} in network fees and account deposits; your wallet pays it in SOL', feeAmountText(run.groups[g.index]!.maxFee!.amount, 'lamports'))
    : run?.groups[g.index]?.maxFee?.token ? tr(tokenFeeKey(run.groups[g.index]!.chain), groupFee(run.groups[g.index]!.maxFee!), run.groups[g.index]!.maxFee!.token!.symbol) : null;
  const circleWords = (g: EditorExecutionReview['groups'][number]) => circleDetails(g.gasPayment ?? run?.groups[g.index]?.gasPayment ?? null).replace(/^ · /, '');
  // Not FloFi Wallet's own batch (MASTER-002, P01): no wallet holds a request of it to reject.
  const expiredQuote = (g: { readonly index: number }) => run?.groups[g.index]?.state === 'PREPARED' && !run.groups[g.index]!.flofiSends && run.groups[g.index]!.validUntil && Date.parse(run.groups[g.index]!.validUntil!) <= now
    ? tr(freshRequest ? 'its quote expired at {0}: reject the request in your wallet; FloFi prepares a fresh one'
      : phase === 'wallet' ? 'its quote expired at {0}: reject the request in your wallet; FloFi does not prepare another one for this workflow'
      : 'its quote expired at {0}: FloFi does not ask your wallet for it again; check your wallet\'s activity, then you can end the workflow',
    fmtTime(run.groups[g.index]!.validUntil!, language)) : null;
  const currentQuote = currentGroup && expiredQuote(currentGroup);
  const shown = language === 'PT' ? 'PT' as const : 'EN' as const;
  const amountRowsOf = (step: EditorExecutionReview['steps'][number]) => {
    if (!review) return [];
    const live = runStep(step.index), planned = plannedOf(step.index);
    const spend = amountText(planned?.spend) ?? amountText(step.spend), expected = amountText(planned?.expected) ?? amountText(step.expected), minimum = amountText(planned?.minimum) ?? amountText(step.minimum);
    const rows: { key: string; label: string; value: ReactNode }[] = [];
    if (spend) rows.push({ key: 'spend', label: tr(step.basis === 'GUARANTEED_MINIMUM' ? 'Spends (the minimum step {0} guarantees)' : step.basis === 'RECONCILED_ACTUAL' ? 'Spends (what step {0} delivers, at most)' : 'Spends', String((step.boundTo ?? 0) + 1)), value: spend });
    if (expected) rows.push({ key: 'expected', label: step.action === 'bridge' && step.destination ? tr('Arrives on {0}', tr(step.destination)) : tr(step.action === 'borrow' || step.action === 'withdraw' ? 'You receive' : 'Expected'), value: expected });
    if (minimum && step.action !== 'bridge') rows.push({ key: 'minimum', label: tr('Minimum (your slippage limit)'), value: minimum });
    if (step.action === 'bridge' && step.destination && review.groups.some(g => g.strategy === 'EVM_WALLET_BATCH' && g.steps[0] <= step.index && step.index <= g.steps[1]))
      rows.push({ key: 'delivery', label: tr('Delivery'), value: tr('FloFi waits for this delivery on {0} and verifies it before the workflow completes.', tr(step.destination)) });
    if (!expected && step.action === 'swap' && !review.refusal && review.groups.find(g => g.steps[0] <= step.index && step.index <= g.steps[1])?.signing === 'WHEN_DUE')
      rows.push({ key: 'due', label: tr('Expected'), value: tr('Quoted when this step becomes due') });
    for (const r of live?.outcome?.received ?? []) rows.push({ key: `received:${r.asset}`, label: tr('Received (reconciled)'), value: <TokenAmountText value={receivedText(r, [planned?.expected, step.expected, planned?.spend, step.spend])}/> });
    return rows.map(row => <div key={`${step.index}:${row.key}`}><dt>{review.stepCount > 1 ? stepLabel(step.index, row.label) : row.label}</dt><dd className="numeric">{typeof row.value === 'string' ? localAmount(row.value, shown) : row.value}</dd></div>);
  };
  const amountRows = review ? review.steps.flatMap(amountRowsOf) : [];
  const factor = (wad: string) => shown === 'PT' ? healthFactor(wad).replace('.', ',') : healthFactor(wad);
  const healthRows = review ? review.groups.map(g => {
    // Each group's own health factor: the run's preparation of it when there is one (a later group is prepared when due), else the Review's.
    const hf = run?.groups[g.index]?.planned?.healthFactorAfter ?? g.healthFactorAfter;
    if (!hf) return null;
    const floor = review.steps.some(s => s.index >= g.steps[0] && s.index <= g.steps[1] && (s.action === 'borrow' || s.action === 'withdraw'));
    return <div key={`hf-${g.index}`}><dt>{review.groups.length > 1 ? tr('Aave health factor after group {0}', String(g.index + 1)) : tr('Aave health factor after the batch')}</dt>
      <dd className="numeric">{floor ? tr('{0} (FloFi requires at least 2.00)', factor(hf)) : factor(hf)}</dd></div>;
  }).filter(Boolean) : [];
  const batchDeadline = review?.groups.some(g => g.strategy === 'EVM_WALLET_BATCH');
  // BUILD-FLOFI-INTEGRATED-FEE-UX-POLISH-001: the FloFi fee a group's batch carries (one line). Before Authorize: the legs this Review prepared
  // (charged in the batch you confirm); afterwards: the run's own group. V2 UX cleanup 001: also a visible row of the Review before signing.
  const platformFeeRow = (g: NonNullable<typeof review>['groups'][number], live: NonNullable<typeof run>['groups'][number] | undefined) => {
    if (!(live ? live.platformFee : g.platformFee)) return null;
    const legs = live ? live.platformFee!.legs : g.platformFee!.legs, collected = live?.platformFee?.collected === true;
    const disclosure = platformFeeDisclosure({ status: 'FEEABLE', lines: legs.map(l => ({ chainId: g.chain,
      address: l.token ?? '0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee', decimals: l.decimals, principal: '0', fee: l.amount })) }, language === 'PT' ? 'PT' : 'EN', true);
    return disclosure ? <div key={`platform-fee-${g.index}`} data-platform-fee={collected ? 'collected' : 'charged'}><dt>{disclosure.label}</dt>
      <dd>{disclosure.value}{collected ? ` · ${tr('Collected')}` : ''}</dd></div> : null;
  };
  // Every wallet batch expires on chain at its preparation's validity: through each swap's own deadline, else a deadline guard as its first call (a
  // transfer-only batch too). A batch FloFi cannot give one is refused (USER_FUNDED_DEADLINE_UNAVAILABLE), never sent without it.
  const deadlineNote = review && batchDeadline ? <p className="muted">{tr(review.steps.some(step => step.action === 'swap'
    && review.groups.some(g => g.strategy === 'EVM_WALLET_BATCH' && g.steps[0] <= step.index && step.index <= g.steps[1]))
    ? 'Confirm the wallet request promptly: about 10 minutes after FloFi prepares it, an on-chain deadline refuses the whole batch (your wallet would still pay the network fee). Each swap\'s minimum is fixed when FloFi prepares the request.'
    : 'Confirm the wallet request promptly: about 10 minutes after FloFi prepares it, an on-chain deadline refuses the whole batch (your wallet would still pay the network fee).')}</p> : null;
  const technical = review && <>
    <TechnicalGroup title="Operations">
        {/* Review round 2 (ADR-0009): who pays the one confirmation's network fee follows its sponsorship — FloFi offers to pay a REQUIRED one (the
            wallet must take it, or nothing is sent); an OFFERED one is paid by the wallet only when it cannot take the sponsorship. */}
        {/* BUILD-FLOFI-SINGLE-CARD-ONE-CONFIRMATION-001: one card needs no "All N steps" mechanism sentence (the Review already shows its wallet
            request; a Circle-paid one's two signatures are stated by its fee note); only a bridge card keeps its delivery sentence. Every other plan
            keeps its own words. */}
        {review.stepCount === 1 && review.mode !== 'STEP_BY_STEP' ? bridgeTo && <p className="editor-run-mechanism" data-mode={review.mode}>
          {tr('Then FloFi waits for the bridge delivery on {0} and completes the workflow once it has verified it; you can leave this page meanwhile.', tr(bridgeTo))}</p> :
        <p className="editor-run-mechanism" data-mode={review.mode}>{tr(review.mode !== 'STEP_BY_STEP' && review.groups.some(g => g.gasPayment)
          ? review.groups.length === 1
            ? review.groups[0]!.gasPayment?.signatures === 3
              ? 'All {0} steps run as ONE operation on {1} from your own account: three signatures in FloFi Wallet (the smart-account upgrade, a USDC permit for the network fee, then the operation), then FloFi relays it and Circle\'s paymaster takes the network fee from your USDC.'
              : 'All {0} steps run as ONE operation on {1} from your own account: two signatures in your wallet (a USDC permit for the network fee, then the operation), then FloFi relays it and Circle\'s paymaster takes the network fee from your USDC.'
            : review.groups.some(g => g.gasPayment?.signatures === 3)
            ? 'All {0} steps run in {2} wallet requests: a group whose network fee is paid from your USDC through Circle asks for three signatures the first time (the smart-account upgrade, a USDC permit, then the operation); a later group is asked when it becomes due.'
            : 'All {0} steps run in {2} wallet requests: a group whose network fee is paid from your USDC through Circle asks for two signatures (a USDC permit, then the operation); a later group is asked when it becomes due.'
          : review.mode === 'ONE_WALLET_CONFIRMATION'
          ? review.groups[0]?.fee?.sponsorship === 'REQUIRED'
            ? 'All {0} steps run as ONE wallet confirmation on {1}: one atomic transaction from your own wallet; FloFi offers to pay its network fee (your wallet must support sponsored fees on this network).'
            : review.groups[0]?.fee?.sponsorship === 'OFFERED'
            ? 'All {0} steps run as ONE wallet confirmation on {1}: one atomic transaction from your own wallet; FloFi offers to pay its network fee, and your wallet pays it only if it does not support sponsored fees.'
            : 'All {0} steps run as ONE wallet confirmation on {1}: one atomic transaction from your own wallet, which pays the network fee.'
          : review.groups.length === 1 && review.groups[0]!.firstBatch
            ? 'All {0} steps run as ONE transaction on {1} from your own address: two signatures in FloFi Wallet (the smart-account upgrade, then the transaction). Its network fee is paid from your ETH.'
          : review.groups.some(g => g.firstUse || g.firstBatch) ? review.groups.length === 1
            ? 'All {0} steps run as ONE operation on {1} from your own address: two signatures in FloFi Wallet (the smart-account upgrade, then the operation), then FloFi relays it. Its network fee is paid from your ETH.'
            : 'All {0} steps run in {2} wallet requests; a later group is asked when it becomes due.'
          : review.mode === 'GROUPED' ? 'All {0} steps run in {2} wallet confirmations, one per group; a later group is asked when it becomes due.'
          : 'This workflow needs a confirmation in your wallet for each step on its own.', String(review.stepCount), review.groups[0]?.network ?? '', String(review.counts.walletPrompts))}
          {bridgeTo && review.mode !== 'STEP_BY_STEP' ? <> {tr('Then FloFi waits for the bridge delivery on {0} and completes the workflow once it has verified it; you can leave this page meanwhile.', tr(bridgeTo))}</> : null}</p>}
        {bridgeTo && review.mode === 'STEP_BY_STEP' && <p className="muted">{tr('The bridge then runs through its own review: its token approval and its deposit may each ask your wallet once more.')}</p>}
        {review.mode === 'STEP_BY_STEP' && review.reasons.length > 0 && <ul className="editor-run-reasons">{review.reasons.map(code => <li key={code}>{tr(EXECUTION_REASON[code.split(':')[0]!] ?? 'Not available for this step ({0}).', code)}</li>)}</ul>}
      <ol className="editor-run-steps" aria-label={tr('Steps')}>
        {review.steps.map(step => {
          const live = runStep(step.index), planned = plannedOf(step.index), recipient = planned?.recipient ?? step.recipient;
          return <li key={step.index} data-step-state={live?.state ?? 'PLANNED'}>
            <strong>{tr('Step {0}', String(step.index + 1))} · {tr(ACTION[step.action] ?? step.action)}</strong>
            <span className="muted"> · {tr(step.network)}{step.provider ? ` · ${step.provider}` : ''}</span>
            {recipient && <span className="technical-recipient">{tr('To')}{' '}
              {/* The recipient in full (a shortened address invites look-alike mistakes; review-block.ts), with its copy control. */}
              <CopyValue value={recipient} shown={`${recipient}${ownWallet(recipient, review.owner) ? ` ${tr('(your wallet)')}` : ''}`} label="Recipient" step={step.index + 1}/></span>}
            {live && run && <span className="workflow-run-state">{stepWords(run, live)}</span>}
            {live?.outcome?.submissions.map(tx => tx.explorerUrl ? <a key={tx.hash} href={tx.explorerUrl} target="_blank" rel="noreferrer" title={tx.hash}><code>{tx.hash.slice(0, 10)}…</code></a> : <code key={tx.hash} title={tx.hash}>{tx.hash.slice(0, 10)}…</code>)}
          </li>;
        })}
      </ol>
    </TechnicalGroup>
    {(amountRows.length > 0 || healthRows.length > 0) && <TechnicalGroup title="Amounts and limits">
      <dl className="technical-rows editor-run-amounts">{amountRows}{healthRows}</dl>
    </TechnicalGroup>}
    <TechnicalGroup title="Fees and permissions">
      {review.groups.map(g => {
        const fee = feeWords(g), circle = circleWords(g), quote = expiredQuote(g), live = run?.groups[g.index];
        return <dl key={g.index} className="technical-rows editor-run-facts">
          <div><dt>{review.groups.length > 1 ? tr('Group {0} · {1}', String(g.index + 1), g.network) : g.network}</dt><dd>{tr(howOf(g, Boolean(g.solanaBatch || live?.solanaBatch)))}</dd></div>
          {g.calls && <div><dt>{tr('Calls')}</dt><dd>{tr(g.gasPayment ? '{0} calls in the operation ({1} token approvals)' : '{0} calls in the batch ({1} token approvals)', String(g.calls.length), String(g.approvals ?? 0))}</dd></div>}
          {fee && <div><dt>{tr('Network fee')}</dt><dd>{fee}</dd></div>}
          {/* BUILD-FLOFI-INTEGRATED-FEE-UX-POLISH-001: the FloFi fee this batch carries (one line), in the same batch the wallet confirms. */}
          {platformFeeRow(g, live)}
          {g.fee?.sponsorship === 'OFFERED' && <div><dt>{tr('Sponsorship')}</dt><dd>{tr('Sponsored network fee: FloFi offers to pay it when your wallet supports it; otherwise your wallet pays the estimate above')}</dd></div>}
          {circle && <div><dt>Circle</dt><dd>{circle}</dd></div>}
          {live && <div><dt>{tr('Status')}</dt><dd>{groupWords(live)}</dd></div>}
          {live?.gasPaid && <div><dt>{tr('Paid')}</dt><dd>{paidWords(live.gasPaid, live.chain)}</dd></div>}
          {quote && <div data-emphasis="attention"><dt>{tr('Quote')}</dt><dd>{quote}</dd></div>}
        </dl>;
      })}
      <p className="muted">{review.groups.some(g => g.fee?.sponsorship)
        ? tr('FloFi offers to sponsor the network fee marked "Sponsored network fee"; every other fee is paid by your wallet. FloFi never advances or reimburses gas, and never signs or sends for you.')
        : tr('Your wallet pays every network fee. FloFi never pays, advances or reimburses gas, and never signs or sends for you.')}</p>
    </TechnicalGroup>
    {(counts || batchDeadline) && <TechnicalGroup title="Requests to your wallet">
      {counts && <dl className="technical-rows"><div><dt>{tr('What your wallet is asked')}</dt><dd>{tr(counts.atLeast ? 'at least {0} wallet confirmations' : counts.walletPrompts === 1 ? 'one wallet confirmation' : '{0} wallet confirmations', String(counts.walletPrompts))}
        {' · '}{tr(counts.transactions === 1 ? '1 on-chain transaction' : '{0} on-chain transactions', String(counts.transactions))}{counts.batchedCalls ? ` · ${tr('{0} calls batched', String(counts.batchedCalls))}` : ''}
        {' · '}{tr(counts.signatures === 1 ? '1 signature' : '{0} signatures', String(counts.signatures))}{counts.networkSwitches ? ` · ${tr('{0} network switches', String(counts.networkSwitches))}` : ''}
        {counts.oneTimeSetup.includes('EVM_SMART_ACCOUNT_UPGRADE') ? ` · ${tr('your wallet may upgrade this account to its smart account inside the same confirmation (one time)')}` : ''}</dd></div></dl>}
      {counts && <p className="muted">{tr('Before it, your wallet may ask to switch to {0} if it is on another network and, once per session, to sign FloFi\'s sign-in message (no transaction).', review.groups[0]?.network ?? '')}</p>}
      {deadlineNote}
    </TechnicalGroup>}
    {review.validUntil && !run && <TechnicalGroup title="Identifiers and evidence">
      <dl className="technical-rows"><div><dt>{tr('Prices')}</dt><dd>{expired ? tr('Expired at {0}: review again to refresh them before authorizing.', fmtTime(review.validUntil, language))
        : tr('Quoted at {0}, valid until {1}', fmtTime(review.reviewedAt, language), fmtTime(review.validUntil, language))}</dd></div></dl>
    </TechnicalGroup>}
  </>;
  const block = review ? reviewBlockView(review) : null;
  // KAN-20: a Solana Batch Payment's fee ceiling says, beside it, the token-account deposits it includes at most (absent for every other Review).
  const feeValue = (view: NonNullable<typeof block>) => view.feeNote
    ? <>{rich(tr, view.fee!, shown)} <small className="review-block-qualifier" data-fee-note="">{rich(tr, view.feeNote, shown)}</small></> : rich(tr, view.fee!, shown);
  // Review B1/LQ1: a later step on a network that needs its native coin for its fee after an earlier token-paid one there — said visibly before
  // the first signature (the Review, or a run nothing of which was signed or reconciled yet), never as a refusal: the design stays as it is.
  const beforeFirstSignature = !run || !run.groups.some(g => g.signed || ANSWERED_STATES.includes(g.state)) && !run.steps.some(s => s.state === 'RECONCILED');
  const nativeLater = beforeFirstSignature ? (review?.nativeLater ?? []).map(w => <p key={w.chain} className="review-panel-note review-block-native-later" role="note"
    data-native-later={w.chain}>{nativeLaterMessage(w, tr, action => tr(ACTION[action] ?? action))}</p>) : [];
  // Owner requirement (FloFi Wallet + Circle): the Editor runs a FloFi Wallet workflow step by step, each step paying ETH; the USDC fee through Circle
  // is available on /approve only. Said precisely, never as a fee of these steps.
  const circleOnApproval = review?.circleOnApproval && review.mode === 'STEP_BY_STEP'
    ? <p className="review-panel-note" role="note" data-circle-on-approval="">{tr(CIRCLE_ON_APPROVAL)}</p> : null;
  // One amber line at the top of the block: what stops or invalidates this Review now (never an extra paragraph).
  // The Review's own refusal and an action's error both stay said (one line); expired prices in a sentence of their own.
  const alert = [refusal, errorText !== refusal ? errorText : null].filter(Boolean).join(' ')
    || (review?.validUntil && expired ? tr(EXECUTION_REFUSAL.REVIEW_EXPIRED!) : null);
  const feeBlocked = Boolean(review?.refusal?.evidence && !run && !state.started && !state.unloaded);
  // Review round 2: the "your wallet sets the final fee" qualifier only where the wallet may pay a priced fee (never a REQUIRED-sponsored one).
  // Nor for a fee FloFi fixed (MASTER-002): a maximum needs no qualifier, and one with an L1 data fee is said at today's prices.
  const priced = Boolean(review?.groups.some(g => g.fee && g.fee.sponsorship !== 'REQUIRED' && !g.firstUse && g.ownFee !== 'MAXIMUM'));
  const walletSetsFee = Boolean(review?.groups.some(g => g.fee && g.fee.sponsorship !== 'REQUIRED' && !g.firstUse && !g.ownFee));
  // Review round 2 (ADR-0009): the visible note says who pays each network fee. FloFi offers to pay a sponsored request's fee (REQUIRED: the
  // wallet must support sponsored fees, or nothing is sent; OFFERED: the wallet pays it only when it cannot take the sponsorship); the wallet
  // pays every other fee. Without any sponsorship it is the existing sentence.
  const sponsoredGroups = review?.groups.filter(g => g.fee?.sponsorship) ?? [], grouped = (review?.groups.length ?? 0) > 1;
  // ADR-0010: a fee paid from the owner's USDC through Circle (the owner's native balance is short) is the owner's own, said as such.
  const circlePaid = Boolean(review?.groups.some(g => g.gasPayment));
  // UX-03: every network fee of this Review is the owner's wallet's own (no sponsorship, no Circle): said beside the fee instead of a paragraph.
  const walletPays = sponsoredGroups.length === 0 && !circlePaid;
  const feeNote = !review || sponsoredGroups.length === 0 ? circlePaid ? tr('The network fee is paid from your USDC through Circle.')
    : tr('Your wallet pays the network fees.') : [
    ...sponsoredGroups.map(g => g.fee!.sponsorship === 'REQUIRED'
      ? grouped ? tr('FloFi offers to pay the network fee of group {0}; your wallet must support sponsored fees on {1}.', String(g.index + 1), tr(g.network))
        : tr('FloFi offers to pay the network fee; your wallet must support sponsored fees on {0}.', tr(g.network))
      : grouped ? tr('FloFi offers to pay the network fee of group {0}; your wallet pays it only if it does not support sponsored fees.', String(g.index + 1))
        : tr('FloFi offers to pay the network fee; your wallet pays it only if it does not support sponsored fees.')),
    ...sponsoredGroups.length < review.groups.length ? [tr('Your wallet pays every other network fee.')] : []].join(' ');
  // "Review again" stays reachable before a run, never as a second primary: the footer's when it offers it (expired, or not groupable), else a quiet
  // control beside the amber line (a refusal may ask for a fresh quote) or, where the panel keeps its own actions, below the Review.
  const footerReviews = footerActions && (!state.grouped || expired);
  const quietReview = !fresh || !review || !state.canReview || footerReviews ? null : alert ? 'alert' : 'below';
  const reviewAgain = <button type="button" className="quiet review-block-again" disabled={busy} aria-busy={phase === 'reviewing' || undefined}
    onClick={() => void state.startReview()}>{tr(phase === 'reviewing' ? 'Reviewing the whole workflow…' : 'Review again')}</button>;
  // BUILD-FLOFI-V2-CHAT-EXECUTION-UX-004: Workflow progress, by default, says what the owner needs — the workflow's status; each step's operation,
  // network, amounts (as reconciled where the record has them, else what the prepared request signed), recipient and (several steps) state; the
  // network and FloFi fees; a link to each transaction. Every other fact it showed (mechanism, calls, signatures, reconciliation terms, full
  // transaction hashes, limits, identifiers) stays in the run's record. BUILD-FLOFI-EXECUTION-RELIABILITY-004 (P04): no "Details" disclosure; what a pending
  // signature still guarantees (each step's minimum, the Aave health factor) is a row here until the step settles. Errors, warnings, recovery notes and
  // controls stay where they were. Presentation only: the same run, handlers and gates.
  const runStatus: readonly [string, string] | null = !run ? null : run.state === 'COMPLETED' ? ['Workflow completed', 'ready']
    : run.state === 'HALTED' ? [halted === 'PARTIAL' ? 'Workflow partially completed' : 'Workflow stopped', 'attention']
    : run.state === 'ATTENTION' ? ['Workflow needs attention', 'attention'] : run.state === 'FAILED' ? ['Workflow failed', 'failed']
    : run.state === 'CANCELLED' ? ['Workflow ended', 'neutral'] : run.state === 'EXPIRED' ? ['Workflow expired', 'failed'] : ['Workflow in progress', 'progress'];
  const groupOfStep = (index: number) => run?.groups.find(g => g.steps[0] <= index && index <= g.steps[1]) ?? null;
  const explorerOf = (step: RunView['steps'][number]) => step.outcome?.submissions.find(tx => tx.explorerUrl)?.explorerUrl
    ?? groupOfStep(step.index)?.submissions.find(tx => tx.explorerUrl)?.explorerUrl ?? null;
  const authorizingHere = due || state.updated.length > 0 || ['authorizing', 'proving', 'wallet', 'confirming', 'confirm-update'].includes(phase);
  // BUILD-FLOFI-PRODUCT-FIX-005 (P01): the status dot pulses only while the run waits for its reconciliation and nothing is asked of the owner here.
  const runProcessing = run?.state === 'RUNNING' && run.nextAction === 'WAITING_FOR_RECONCILIATION' && !authorizingHere;
  const runFee = (g: RunView['groups'][number]): string | null => {
    const reviewed = review?.groups.find(x => x.index === g.index);
    if (g.gasPaid) return paidWords(g.gasPaid, g.chain);
    if (reviewed) return feeWords(reviewed);
    return g.maxFee?.token ? tr(tokenFeeKey(g.chain), groupFee(g.maxFee), g.maxFee.token.symbol)
      : g.maxFee?.unit === 'wei' && !g.maxFee.estimated ? tr('At most {0} in network fees', nativeFeeText(g.maxFee.amount, g.chain))
      : g.maxFee?.unit === 'wei' ? tr('up to {0} in network fees at today\'s prices; your wallet sets the final fee', nativeFeeText(g.maxFee.amount, g.chain))
      : g.maxFee?.unit === 'lamports' ? tr('up to {0} in network fees and account deposits; your wallet pays it in SOL', feeAmountText(g.maxFee.amount, 'lamports')) : null;
  };
  const runFlofiFee = (g: RunView['groups'][number]) => {
    if (!g.platformFee) return null;
    const disclosure = platformFeeDisclosure({ status: 'FEEABLE', lines: g.platformFee.legs.map(l => ({ chainId: g.chain,
      address: l.token ?? '0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee', decimals: l.decimals, principal: '0', fee: l.amount })) }, language === 'PT' ? 'PT' : 'EN', true);
    return disclosure ? { label: disclosure.label, value: `${disclosure.value}${g.platformFee.collected ? ` · ${tr('Collected')}` : ''}`, collected: g.platformFee.collected } : null;
  };
  const principalRows = (group: Pick<EditorExecutionReview['groups'][number], 'batches'>) => group.batches?.map(batch =>
    <div key={`principal-${batch.payments[0]!.index}`}><dt>{tr('Planned total')}</dt><dd className="numeric"><TokenAmountText value={batch.principal.text}/></dd></div>) ?? [];
  const readsNext = due || state.updated.length > 0 || ['authorizing', 'proving', 'confirm-update', 'wallet'].includes(phase);
  // Nothing to read or answer here now: on a phone the graph may come first.
  const linksOnly = Boolean(onCanvas && run && !readsNext && !error && !state.consent && !state.unrecorded && (run.state === 'COMPLETED' || run.state === 'RUNNING' && run.nextAction === 'WAITING_FOR_RECONCILIATION'));
  const runLinks = run && runStatus && <div className="editor-run-links" data-run-status={runStatus[1]}>
    <p className={['attention', 'blocked', 'failed'].includes(runStatus[1]) ? 'review-panel-validity editor-run-status' : 'sr-only'} data-tone={runStatus[1]} role="status">{tr(runStatus[0])}</p>
    {!chat && run.steps.map(step => { const explorer = explorerOf(step); return explorer && <a key={step.index} className="execution-receipt-link" href={explorer} target="_blank" rel="noreferrer noopener">
      {run.stepCount > 1 ? `${tr('Step {0}', String(step.index + 1))} · ` : ''}{tr('View transaction')} ↗</a>; })}
  </div>;
  const runSummary = run && runStatus && <div className="editor-run-summary" data-run-status={runStatus[1]}>
    <p className="review-panel-validity editor-run-status" data-tone={runStatus[1]} role="status"><span className="simulation-status-dot" data-processing={runProcessing ? 'true' : undefined} aria-hidden="true"/>{tr(runStatus[0])}</p>
    <ol className="editor-run-summary-steps" aria-label={tr('Steps')}>
      {run.steps.map(step => {
        const reviewed = review?.steps.find(s => s.index === step.index) ?? null, planned = plannedOf(step.index), group = groupOfStep(step.index);
        const payment = group?.batches?.flatMap(batch => batch.payments).find(p => p.index === step.index);
        const refs = [planned?.spend, reviewed?.spend, payment?.spend];
        const spentFact = step.outcome?.spent.find(f => refs.some(r => r && r.asset.toLowerCase() === f.asset.toLowerCase()));
        const spent = spentFact ? receivedText(spentFact, refs) : amountText(planned?.spend) ?? amountText(reviewed?.spend) ?? amountText(payment?.spend);
        const recipient = planned?.recipient ?? reviewed?.recipient ?? payment?.recipient ?? null, owner = review?.owner ?? group?.feePayer ?? null, explorer = explorerOf(step);
        const network = reviewed?.network ?? (group ? networkLabel(group.chain) : null);
        const minimum = step.state === 'RECONCILED' || step.action === 'bridge' ? null : amountText(planned?.minimum) ?? amountText(reviewed?.minimum);
        return <li key={step.index} data-step-state={step.state}>
          <p className="editor-run-summary-head"><strong>{run.stepCount > 1 ? `${tr('Step {0}', String(step.index + 1))} · ` : ''}{tr(ACTION[step.action] ?? step.action)}</strong>
            {network && <span className="muted"> · {tr(network)}</span>}
            {(run.stepCount > 1 || step.state !== 'RECONCILED') && <span className="editor-run-summary-state">{step.state === 'RECONCILED' ? tr('Completed') : stepWords(run, step)}</span>}</p>
          {(spent || minimum || recipient || (step.outcome?.received.length ?? 0) > 0) && <dl className="editor-run-summary-rows">
            {spent && <div><dt>{tr(payment && (step.state !== 'RECONCILED' || !spentFact) ? 'Planned amount' : step.action === 'transfer' ? 'You sent' : 'Spends')}</dt><dd className="numeric"><TokenAmountText value={spent}/></dd></div>}
            {minimum && <div><dt>{tr('Minimum (your slippage limit)')}</dt><dd className="numeric"><TokenAmountText value={minimum} rounding="down"/></dd></div>}
            {step.outcome?.received.map(r => <div key={r.asset}><dt>{tr('You received')}</dt>
              <dd className="numeric"><TokenAmountText value={receivedText(r, [planned?.expected, reviewed?.expected, planned?.spend, reviewed?.spend])}/></dd></div>)}
            {recipient && <div><dt>{tr('To')}</dt><dd><CopyValue value={recipient} label="Recipient" step={step.index + 1}
              shown={`${recipient.length > 14 ? `${recipient.slice(0, 6)}…${recipient.slice(-4)}` : recipient}${owner && ownWallet(recipient, owner) ? ` ${tr('(your wallet)')}` : ''}`}/></dd></div>}
          </dl>}
          {explorer && <a className="editor-run-explorer" href={explorer} target="_blank" rel="noreferrer noopener">{tr('View transaction')} ↗</a>}
        </li>;
      })}
    </ol>
    {(() => {
      const rows = run.groups.flatMap(g => {
        const fee = runFee(g), flofi = runFlofiFee(g), where = run.groups.length > 1 ? ` · ${tr(networkLabel(g.chain))}` : '';
        return [...principalRows(g), ...fee ? [<div key={`fee-${g.index}`}><dt>{tr('Network fee')}{where}</dt><dd>{fee}</dd></div>] : [],
          ...flofi ? [<div key={`flofi-${g.index}`} data-platform-fee={flofi.collected ? 'collected' : 'charged'}><dt>{flofi.label}{where}</dt><dd>{flofi.value}</dd></div>] : []];
      });
      const health = authorizingHere ? healthRows : [];
      return rows.length + health.length ? <dl className="editor-run-summary-rows editor-run-summary-fees">{rows}{health}</dl> : null;
    })()}
  </div>;
  if (view !== 'panel' && !feeBlocked && (review || run)) {
    const rows = (children: ReactNode) => <dl className="review-panel-rows review-decision-rows">{children}</dl>;
    const access = (index: number | null) => (block?.access ?? []).filter(line => index === null || line.step === index).map(line => <div key={`${line.step}:${line.symbol}`} data-review-access={line.symbol}><dt>{tr('Access to {0}', line.symbol)}</dt>
      <dd><span className="numeric" title={line.full ?? undefined}>{tr('Up to {0}', localAmount(line.limit, language === 'PT' ? 'PT' : 'EN'))}</span><small className="review-block-qualifier">{tr('{0} can use it', line.spender)}</small></dd></div>);
    const recipientOf = (index: number, recipient: string | null) => recipient && <div key={`to-${index}`}><dt>{tr('To')}</dt><dd><CopyValue value={recipient} label="Recipient" step={index + 1}
      shown={`${recipient}${ownWallet(recipient, review?.owner ?? '') ? ` ${tr('(your wallet)')}` : ''}`}/></dd></div>;
    const stepRows = (index: number) => { const step = review?.steps.find(item => item.index === index); return step ? <>{amountRowsOf(step)}{recipientOf(index, plannedOf(index)?.recipient ?? step.recipient)}{access(index)}</> : null; };
    const others = block ? block.otherPermissions ?? block.permissions : [];
    const asks = block && <>{others.length > 0 && <div><dt>{tr(block.access?.length ? 'Other permissions' : 'Token access')}</dt>
        <dd>{others.map((line, index) => <span key={index} className="review-block-permission" title={line.full ?? undefined}>{rich(tr, line)}</span>)}</dd></div>}
      <div><dt>{tr('Expected wallet confirmations')}</dt><dd><span>{rich(tr, block.walletRequests)}</span>{block.setup && <small className="review-block-qualifier">{rich(tr, block.setup)}</small>}
        {block.signatures && <small className="review-block-qualifier">{rich(tr, block.signatures)}</small>}</dd></div></>;
    const feeRows = block && <>{block.fee && <MaximumFeeRow value={feeValue(block)} walletPays={walletPays} priced={priced} walletSets={walletSetsFee} valueTitle={block.fee.full ?? undefined}/>}
      {review!.groups.map(g => platformFeeRow(g, run?.groups[g.index]))}</>;
    const notes = <>{!walletPays && review && <p className="review-panel-note">{feeNote}</p>}{deadlineNote}</>;
    if (view === 'details') return <section className="review-details" aria-label={tr('What you will sign')}>
      {/* A run under way asks for its own next request: what it prepared, not the whole plan again. */}
      {run ? <>{nativeLater}{circleOnApproval}{runSummary}{block && rows(<>{access(null)}{asks}</>)}</>
        : <>{nativeLater}{circleOnApproval}{caution && <p className="review-panel-note review-panel-warning">{tr(caution)}</p>}{rows(<>{review!.steps.map(step => <Fragment key={step.index}>{stepRows(step.index)}</Fragment>)}{review!.groups.flatMap(principalRows)}{healthRows}</>)}{rows(<>{asks}{feeRows}</>)}</>}
      {notes}
    </section>;
    if (review && block && !expired && !run) return <section className="simulation-facts" aria-label={tr('Simulation')} data-review-state={alert ? 'attention' : 'ready'}>
      {alert && <p className="review-block-alert" role="alert">{alert}</p>}
      {!refusal && <SimulationFacts fee={reviewNetworkFee(review)} feeDetails={<>{rows(<>{feeRows}{asks}</>)}{notes}</>}
        steps={cardSpends(netSteps(review), index => nodes[index] ?? null).map(step => ({ node: nodes[step.index] ?? null, spendLabel: SPEND_LABEL[step.action] ?? 'Spends', fromWallet: step.fromWallet, stays: step.stays,
          spend: step.spend && <TokenUnitsText units={step.spend.units} decimals={step.spend.decimals} symbol={step.spend.symbol} rounding="up"/>,
          receive: step.receive && <TokenUnitsText units={step.receive.units} decimals={step.receive.decimals} symbol={step.receive.symbol} rounding={step.receiveKind === 'exact' ? 'down' : 'nearest'} estimate={step.receiveKind === 'expected'}/>,
          details: rows(<>{stepRows(step.index)}{step.index === review.steps.at(-1)!.index && healthRows}</>) }))}
        chatOnly={review.groups.some(g => g.healthFactorAfter && healthFactor(g.healthFactorAfter) !== '∞') ? <dl className="simulation-facts-rows">{healthRows}</dl> : null}>
        {nativeLater}{circleOnApproval}
        {caution && <p className="review-panel-note review-panel-warning">{tr(caution)}</p>}
      </SimulationFacts>}
    </section>;
    return null;
  }
  if (compact && fresh && !feeBlocked && !state.consent && !state.declined && !state.signing && !state.updated.length && phase !== 'proving') {
    // In the conversation the plan's rows (`facts`) already say it.
    return alert && !(rowsShown && review && block && !expired && !run) ? <p className="review-block-alert" role="alert">{alert}</p> : null;
  }
  return <section className={`editor-workflow-run${compact ? '' : ' panel'}${fresh ? ' editor-review-block' : ''}`} aria-label={tr('Whole workflow')} data-run-phase={phase} data-run-state={run?.state ?? undefined} data-execution-actions={linksOnly ? '' : undefined}
    data-review-state={fresh ? feeBlocked ? 'blocked' : busy ? 'busy' : review ? alert ? 'attention' : 'ready' : 'pending' : undefined}>
    {!compact && fresh && !feeBlocked && stage === 'execute' && expired && review && state.grouped && <>
      {/* C2: the Review expired. Its own surface first, then the operations as configured (never the expired figures), the fee and permissions
          marked as needing a refreshed Review; the footer's one action refreshes it ("Refresh review"), and nothing can be authorized meanwhile. */}
      <ExpiredReviewAlert/>
      {(refusal || errorText) && <p className="review-block-alert" role="alert">{[refusal, errorText !== refusal ? errorText : null].filter(Boolean).join(' ')}</p>}
      {/* BUILD-FLOFI-UX-REFINEMENT-HISTORY-001: one white card under the notice; the wallet requests only as counted by the Review (no count, no row). */}
      <div className="review-expired-card">
        {summary}
        <dl className="review-panel-rows review-block-rows">
          <div><dt>{tr('Network fee')}</dt><dd><RefreshBadge text="Needs to be refreshed" hint="The network fee is calculated again when you refresh the review."/></dd></div>
          <div><dt>{tr('Token permission')}</dt><dd><RefreshBadge text="Depends on the updated review" hint="The token permission is confirmed again by the refreshed review."/></dd></div>
          {block && <div><dt>{tr('Wallet requests')}</dt><dd><span>{rich(tr, block.walletRequests)}</span></dd></div>}
        </dl>
      </div>
    </>}
    {fresh && !feeBlocked && stage === 'simulate' && review && block && !expired && <>
      {/* B2: the simulated result of the whole workflow — what each step spends and is expected to deliver, the minimum and the network fee. */}
      {alert && <p className="review-block-alert" role="alert">{alert}</p>}
      {/* UX-01: the result in the same card language as before the simulation (icons, amounts on their own line, network pill). */}
      <ReviewStepsCard review={review} variant="icons"/>
      <dl className="review-panel-rows review-block-rows review-decision-rows">
        {review.groups.flatMap(principalRows)}
        {block.minimum && <div><dt>{tr('Minimum you receive')}</dt><dd title={block.minimum.full ?? undefined}><span>{rich(tr, block.minimum)}</span></dd></div>}
        {block.fee && <MaximumFeeRow value={feeValue(block)} walletPays={walletPays} priced={priced} walletSets={walletSetsFee} valueTitle={block.fee.full ?? undefined}/>}
        {/* V2 UX cleanup 001: the FloFi fee each batch carries and the Aave health factor after it, when they apply. */}
        {review.groups.map(g => platformFeeRow(g, undefined))}{healthRows}
      </dl>
      {nativeLater}
      {caution && <p className="review-panel-note review-panel-warning">{tr(caution)}</p>}
      {/* UX-05: the ONE next action of a valid result, in the panel where the owner reads it (navigation to Execute; nothing is signed here). */}
      {next && <div className="simulation-panel-action">{next}</div>}
    </>}
    {!compact && fresh && !feeBlocked && stage === 'execute' && !(expired && review && state.grouped) && <>
      {alert && <p className="review-block-alert" role="alert">{alert}{quietReview === 'alert' && <> {reviewAgain}</>}</p>}
      {/* An expired Review never states a validity as current (BUILD-FLOFI-EDITOR-VISUAL-FIDELITY-002, EXE-02). */}
      {/* UX-03: the status first ("Review ready", until when), then the decision title. Never "authorized" before the wallet signs. */}
      {/* "Review ready" only for a Review that can be authorized (grouped, nothing refused); otherwise its validity alone, never "ready". */}
      {block && review?.validUntil && !expired && (state.grouped && !alert
        ? <p className="review-panel-validity review-ready-status" data-tone="ready"><span className="simulation-status-dot" aria-hidden="true"/>{tr('Review ready · valid until {0}', fmtTime(review.validUntil, language))}</p>
        : <p className="review-panel-validity" data-tone="ready"><span className="simulation-status-dot" aria-hidden="true"/>{tr('Review valid until {0}', fmtTime(review.validUntil, language))}</p>)}
      {/* BUILD-FLOFI-EDITOR-VISUAL-FIDELITY-002 (EXE-01): before any wallet request the owner is reviewing, not yet authorizing; the wallet request has
          its own block below ("Confirm in your wallet"), shown only while the wallet holds it. */}
      <h3>{tr(expired ? 'Simulation expired' : block ? 'Check your operation' : 'Workflow simulation')}</h3>
      {review?.mode === 'STEP_BY_STEP' && <p className="review-panel-note">{tr('This workflow needs a confirmation in your wallet for each step on its own.')}</p>}
      {circleOnApproval}
      {expired ? <p className="review-panel-status" role="status">{tr('Simulate again to refresh network fees and token permissions before review.')}</p>
        : !block ? <p className="review-panel-status" role="status">{tr(phase === 'reviewing' ? 'Reviewing the whole workflow…'
        : 'FloFi checks the amounts, minimums, fees and Aave risk of every step.')}</p> : <>
        {/* P02: what the wallet will be asked for is read first, whatever the number of steps. */}
        <ReviewWalletAsks>
          {/* UX-03: each token approval as "Access to <token>": its limit and who may spend it, before anything is signed (same approvals as before). */}
          {(block.access ?? []).map(line => <div key={`${line.step}:${line.symbol}`} className="review-access-row" data-review-access={line.symbol}><dt>{tr('Access to {0}', line.symbol)}</dt>
            <dd><span className="numeric" title={line.full ?? undefined}>{tr('Up to {0}', localAmount(line.limit, language === 'PT' ? 'PT' : 'EN'))}</span><small className="review-block-qualifier">{tr('{0} can use it', line.spender)}</small></dd></div>)}
          {(block.otherPermissions ?? block.permissions).length > 0 && <div><dt>{tr(block.access?.length ? 'Other permissions' : 'Token access')}</dt>
            <dd>{(block.otherPermissions ?? block.permissions).map((line, index) => <span key={index} className="review-block-permission" title={line.full ?? undefined}>{rich(tr, line)}</span>)}</dd></div>}
          <div><dt>{tr('Expected wallet confirmations')}</dt><dd><span>{rich(tr, block.walletRequests)}</span>{block.setup && <small className="review-block-qualifier">{rich(tr, block.setup)}</small>}
            {block.signatures && <small className="review-block-qualifier">{rich(tr, block.signatures)}</small>}</dd></div>
        </ReviewWalletAsks>
        {/* UX-03: the steps in one card with numbered circles, icons, assets and a shortened recipient (full address one click away). */}
        <ReviewStepsCard review={review!} variant="numbered"/>
        <dl className="review-panel-rows review-block-rows review-decision-rows">
          {review!.groups.flatMap(principalRows)}
          {block.minimum && <div><dt>{tr('Minimum you receive')}</dt><dd title={block.minimum.full ?? undefined}><span>{rich(tr, block.minimum)}</span></dd></div>}
          {block.fee && <MaximumFeeRow value={feeValue(block)} walletPays={walletPays} priced={priced} walletSets={walletSetsFee} valueTitle={block.fee.full ?? undefined}/>}
          {/* V2 UX cleanup 001: the FloFi fee each batch carries and the Aave health factor after it, when they apply. */}
          {review!.groups.map(g => platformFeeRow(g, undefined))}{healthRows}
        </dl>
        {nativeLater}
        {/* UX-03: "your wallet pays" is said beside the fee; only a fee FloFi sponsors or Circle takes in USDC keeps its own sentence here. */}
        {!walletPays && <p className="review-panel-note">{feeNote}</p>}
        {/* V2 UX cleanup 001: a wallet batch's on-chain deadline, before it is signed. */}
        {deadlineNote}
        {caution && <p className="review-panel-note review-panel-warning">{tr(caution)}</p>}
        {/* V2 UX cleanup 001: the quiet control that sat under Technical details. The chat-first Editor's footer hosts the ONE action (and "Refresh
            review" once a Review expires or cannot be grouped), so it is drawn only where the panel keeps its own actions. */}
        {quietReview === 'below' && !footerActions && <p className="review-block-again-row">{reviewAgain}</p>}
      </>}
    </>}
    {!compact && !fresh && <h3 className={onCanvas && !readsNext ? 'sr-only' : undefined}>{tr(run ? 'Workflow progress' : 'Review the whole workflow')}</h3>}
    {/* P0 approved UX (board 08): while the wallet holds the request, say which request it is and what the wallet shows, in plain words. */}
    {/* Review UX4 (ADR-0010 §3): a Circle-paid request is two typed-data signatures, never a batch: which one the wallet shows now, and its cap. */}
    {/* P05: FloFi's own consent card for a FloFi Wallet Batch Payment, before that wallet is asked anything ("Not now" sends nothing). */}
    {state.consent && <CircleConsentCard offer={state.consent.offer} network={withoutChainId(networkLabel(`eip155:${state.consent.offer.chainId}`))} onAnswer={state.consent.answer}/>}
    {state.declined && !state.consent && <p role="status">{tr(CIRCLE_PAYMENT_CONSENT.DONE)}</p>}
    {phase === 'wallet' && state.signing && (() => {
      const view = circleSignatureView(state.signing.stage, usdcFee(state.signing.cap), state.signing.of, state.signing.eth);
      return <div className="execution-wallet-request" data-phase={phase} data-circle-signature={state.signing.stage}>
        <p className="eyebrow">{tr(view.eyebrow.text, ...view.eyebrow.parameters)}</p>
        <h4>{tr('Confirm in your wallet')}</h4>
        <p className="muted">{tr(view.detail.text, ...view.detail.parameters)}</p>
        <p className="muted">{tr('Editing paused during execution')}</p>
      </div>;
    })()}
    {!compact && review && !state.signing && (phase === 'wallet' || phase === 'confirming') && (() => {
      // Only for the run this Review describes (a run of another revision or wallet profile shows its own progress below, never this plan).
      const view = run && run.workflowHash !== review.workflowHash ? null : walletRequestView(review, run);
      return view && <div className="execution-wallet-request" data-phase={phase}>
        <p className="eyebrow">{view.of === null ? tr('EXECUTION · REQUEST {0}', String(view.request)) : tr('EXECUTION · REQUEST {0} OF {1}', String(view.request), String(view.of))}</p>
        <h4>{tr(phase === 'wallet' ? 'Confirm in your wallet' : 'Waiting for your wallet')}</h4>
        {view.items.length > 0 && <><p className="muted">{view.calls === null ? tr('Steps in this request:')
          : !view.itemized ? tr(view.calls === 1 ? 'This request has 1 call, for this step:' : 'This request has {0} calls, for these steps:', String(view.calls))
          : tr(view.calls === 1 ? 'This request has 1 call:' : 'This request has {0} calls:', String(view.calls))}</p>
          <ol className="execution-wallet-calls">{view.items.map((item, index) => <li key={index}>{tr(item.text, ...item.parameters.map((value, at) => at === 1 ? tr(ACTION[value] ?? value) : value))}</li>)}</ol></>}
        <p className="muted">{tr('Editing paused during execution')}</p>
      </div>;
    })()}
    {!fresh && !review && !run && state.canReview && <p>{tr('FloFi checks the amounts, minimums, fees and Aave risk of every step.')}</p>}
    {review && !fresh && !run && <>{nativeLater}{circleOnApproval}{technical}</>}
    {run && (onCanvas && (compact || !readsNext) ? runLinks : <>{nativeLater}{circleOnApproval}{runSummary}</>)}
    {/* An expired request says what the owner can still do with it, in view (P04: there is no "Details" disclosure to look for it in). */}
    {review && currentQuote && <p role="status" data-emphasis="attention">{tr('Quote')}: {currentQuote}</p>}
    {refusal && !fresh && <p className="error-banner" role="alert">{refusal}</p>}
    {/* Board 07: a native-fee shortfall found while preparing this Review shows the server's own numbers (no run exists yet: nothing was sent). */}
    {feeBlocked && <BlockerPanel simulation={stage === 'simulate'} title={refusal ?? ''} message={refusal ?? ''} error={review!.refusal!.code} owner={review!.owner}
      feeShortfall={review!.refusal!.evidence!}/>}
    {state.updated.length > 0 && <div className="editor-run-update" role="alert">
      <p>{tr(!state.updated.every(u => u.reviewed) ? 'Confirm what your wallet will be asked:' : state.updated.some(u => u.kind === 'fee')
        ? 'Prices moved since your review. Confirm what your wallet will be asked:' : 'Prices moved since your review. Your wallet would be asked with these minimums:')}</p>
      <ul>{state.updated.map(u => <li key={`${u.kind}:${u.index}`} data-update-code={u.code ?? undefined}>{u.kind === 'fee'
        ? u.reviewed ? tr(CIRCLE_FEE_CONFIRM.ROSE, u.now, u.reviewed) : tr(CIRCLE_FEE_CONFIRM.NEW, u.now)
        : u.reviewed ? tr('Step {0}: {1} (reviewed {2})', String(u.index + 1), u.now, u.reviewed)
        : u.kind === 'recipient' ? <>{tr('Step {0} pays', String(u.index + 1))} <code className="editor-run-recipient">{u.now}</code></>
        : tr('Step {0}: minimum {1}', String(u.index + 1), u.now)}</li>)}</ul></div>}
    {errorText && !(fresh && !feeBlocked) && <p className="error-banner" role="alert">{errorText}</p>}
    {fallbackAt && <p role="status">{Date.parse(fallbackAt) > now
      ? tr('Your wallet refused the batch. FloFi can check the network for separate confirmations after {0}.', fmtTime(fallbackAt, language))
      : tr('Your wallet refused the batch. FloFi will check the network before you review and confirm each step separately.')}</p>}
    {refusedEndsAt !== null && <p role="status" data-payment-refused="">{refusedEndsAt > now
      ? tr('Your wallet refused this Batch Payment. FloFi never splits it into separate transfers. Check your wallet activity. You can end this workflow after {0}.', fmtTime(new Date(refusedEndsAt).toISOString(), language))
      : tr('Your wallet refused this Batch Payment. FloFi never splits it into separate transfers. Check your wallet activity, then end this workflow and review it again.')}</p>}
    {!compact && run && run.stepCount > 1 && <p className={onCanvas ? 'editor-run-progress sr-only' : 'editor-run-progress'} role="status" data-completed={progress!.completed}>{tr('{0} of {1} steps completed', String(progress!.completed), String(progress!.total))}</p>}
    {awaited && <p className="editor-run-delivery" role="status">{tr('Your batch is confirmed on {0}. FloFi is waiting for the delivery on {1} and keeps checking even if you leave this page; nothing is sent again.',
      tr(awaited.source), tr(awaited.destination))}</p>}
    {run?.state === 'ATTENTION' && (run.groups.some(g => g.code === KORA_RECOVERY_INCOMPLETE)
      ? <p role="status" data-attention={KORA_RECOVERY_INCOMPLETE}>{tr(KORA_RECOVERY_INCOMPLETE_TEXT)}</p>
      : <p role="status">{tr('A submitted step has no final outcome yet. FloFi keeps observing it and never resubmits it.')}</p>)}
    {neverRan && <p role="status">{tr(neverRan)}</p>}
    {halted && <p role="status">{halted === 'NOTHING_SENT'
      ? <>{tr('Stopped before anything was sent: your funds stay in your wallet.')}{resumable && endable ? <> {tr('You can run each step through its own flow from here, or end the workflow.')}</> : null}</>
      // A batch that may have executed unseen: neither "before any step completed" nor that the reconciled steps' funds still rest in the wallet
      // (that batch may have spent them); the note below says what may have happened.
      : halted === 'STOPPED' ? tr(unanswered ? 'Stopped. FloFi submits nothing more of this workflow; you decide what happens next.'
        : 'Stopped before any step completed. FloFi submits nothing more of this workflow; you decide what happens next.')
      : tr(unanswered ? 'Partially completed: the reconciled steps stay done. FloFi submits nothing more of this workflow; you decide what happens next.'
        : 'Partially completed: the reconciled steps stay done and their funds rest in your wallet. The step that stopped shows what happened to it.')}</p>}
    {/* "Never recorded", not "never reached FloFi": an answer may have arrived after the stop and been refused (WALLET_BATCH_ANSWERED_AFTER_STOP, logged). */}
    {unanswered && <p role="status">{tr('A batch was handed to your wallet and FloFi never recorded an answer for it: it may have executed before it expired. Check your wallet\'s activity.')}</p>}
    {windowClosed && error !== 'WORKFLOW_RUN_EXPIRED' && <p className="muted" role="note">{tr(RUN_WINDOW_CLOSED)}</p>}
    {phase === 'wallet' && !(onCanvas && review) && <p role="status">{state.signing ? tr(circleSignatureView(state.signing.stage, '', state.signing.of, state.signing.eth).status)
      : tr('Confirm the request in your wallet. It shows every call of the batch and the network fee.')}</p>}
    {phase === 'confirming' && !(onCanvas && review) && <p role="status">{tr('Waiting for your wallet to report the batch…')}</p>}
    {/* BUILD-FLOFI-UX-POLISH-001 (P01): beside the Canvas and in the conversation the wallet's own window says it; here it is only announced. */}
    {phase === 'proving' && <p role="status" className={compact ? 'sr-only' : undefined}>{tr('Sign the FloFi sign-in message in your wallet (once per session). It authorizes no transaction.')}</p>}
    <div className="approval-actions">
      {state.canReview && !footerActions && !(fresh && review) && <button type="button" className={review ? 'secondary' : 'primary'} disabled={busy} aria-busy={phase === 'reviewing' || undefined} onClick={() => void state.startReview()}>
        {tr(phase === 'reviewing' ? 'Reviewing the whole workflow…' : review ? 'Review again' : 'Review whole workflow')}</button>}
      {state.unloaded && <button type="button" className="primary" disabled={busy} onClick={() => void state.checkWallet()}>{tr('Load workflow progress')}</button>}
      {review && state.canReview && state.grouped && !footerActions && <button type="button" className="primary editor-run-authorize" disabled={busy || expired} aria-busy={busy || undefined} onClick={() => void state.authorize()}>
        {tr(phase === 'authorizing' ? 'Preparing your wallet request…' : 'Execute workflow')}</button>}
      {phase === 'confirm-update' && !(onCanvas && compact) && <button type="button" className="primary" onClick={() => void state.confirmUpdate()}>{tr(state.updated.every(u => u.reviewed && u.kind !== 'fee') ? 'Confirm the updated minimums' : 'Confirm and continue in my wallet')}</button>}
      {resumable && !busy && <button type="button" className="primary" onClick={() => void state.resume()}>{tr('Resume the workflow')}</button>}
      {fallbackAt && Date.parse(fallbackAt) <= now && <button type="button" className="primary" disabled={busy}
        onClick={() => void state.resume()}>{tr('Confirm the batch steps separately')}</button>}
      {run && approvalSlotHref(run) && <p><a className="secondary" href={approvalSlotHref(run)!}>{tr('Continue step {0} on the signing page', String(run.currentStep + 1))}</a></p>}
      {due && !mechanismChanged && !onCanvas && <button type="button" className="primary" onClick={() => void state.authorizeDue()}>{run?.stepCount === 1 ? tr('Execute workflow') : tr('Authorize steps {0}–{1} now', String(currentGroup!.steps[0] + 1), String(currentGroup!.steps[1] + 1))}</button>}
      {(run?.nextAction === 'OWNER_CONFIRMS_BATCH' || state.unrecorded) && !['wallet', 'confirming'].includes(phase) && <button type="button" className="secondary" onClick={() => void state.checkWallet()}>{tr('Check my wallet for the batch')}</button>}
      {endable && !['wallet', 'confirming'].includes(phase) && <>
          {state.unrecorded && <p className="muted" role="note">{tr('Your wallet may already have sent this batch. Check your wallet\'s activity before ending the workflow: ending it does not stop a batch already on chain.')}</p>}
          {mechanismChanged && state.started && state.endAndReview && <button type="button" className="primary" disabled={busy} onClick={() => void state.endAndReview?.()}>{tr('End and review again')}</button>}
          <button type="button" className="quiet" onClick={() => void state.end()}>{tr('End workflow')}</button></>}
      {state.unloaded && !busy && <>
        <p className="muted" role="note">{tr('Forgetting removes this workflow only from this browser: the run, and anything your wallet already sent, stay. Check your wallet\'s activity first.')}</p>
        <button type="button" className="quiet" onClick={state.dismiss}>{tr('Forget this workflow in this browser')}</button></>}
      {run && OPEN_RUN.includes(run.state) && heldUntil && !['wallet', 'confirming'].includes(phase)
        && <p className="muted">{tr('The prepared wallet request is valid until {0}; the workflow can be ended after that.', fmtTime(heldUntil, language))}</p>}
      {/* A completed single card's run is its result, kept like the card's own flow keeps it (final frontend-ux review): it is never closed back into
          an offer to run the executed card again. A Canvas edit or a new workflow moves on from it. */}
      {run && !OPEN_RUN.includes(run.state) && !((run.stepCount === 1 || onCanvas) && run.state === 'COMPLETED') &&
        <button type="button" className="quiet" onClick={state.dismiss}>{tr('Close')}</button>}
    </div>
  </section>;
}

/** A reconciled amount in the step's own units when its asset is one the step names; otherwise its raw units (never guessed). */
function receivedText(fact: { readonly asset: string; readonly amount: string }, refs: readonly (ReviewAmount | null | undefined)[]): string {
  const ref = refs.find(r => r && r.asset.toLowerCase() === fact.asset.toLowerCase()) ?? null;
  if (!ref) return `${fact.amount} (${fact.asset.split(':').at(-1)?.slice(0, 10)}…)`;
  const d = ref.decimals, padded = fact.amount.padStart(d + 1, '0'), frac = padded.slice(-d).replace(/0+$/, '');
  // P07: an unlisted Solana mint's verified symbol instead of its short mint (display only; the record keeps the exact asset and amount).
  return `${d ? padded.slice(0, -d) + (frac ? '.' + frac : '') : fact.amount} ${displaySymbolFor(fact.asset, ref.symbol)}`;
}
