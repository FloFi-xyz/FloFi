// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-CONVERSATIONAL-001: what the FloFi chat says about its own lifecycle, in English and Brazilian Portuguese. Copy only: every value
 * shown (amounts, quotes, fees, hashes) comes from the canonical workflow and the existing simulation, Review and execution records.
 */
import type { BindingIssue, ConversationLanguage } from './conversation-lifecycle';

export type ConversationCopy = {
  readonly added: (action: string, detail: string) => string; readonly updated: (action: string, detail: string) => string; readonly removed: (action: string) => string;
  readonly changed: string; readonly nextQuestion: string; readonly addAnother: string; readonly review: string; readonly addPrompt: string; readonly undo: string;
  /**
   * BUILD-FLOFI-PRODUCT-RELIABILITY-REVENUE-001 (P1-03, §5.6): an edited step said as before → after ("Supply: 0.1 → 0.2 USDC"), and the steps it
   * affects: one that spends this step's output (an enforceable financial dependency, recalculated at the next review) or one that only runs after it
   * (a temporal connection: its own values do not change).
   */
  readonly othersKept: string; readonly edited: (action: string, change: string) => string; readonly spendsOutput: (step: number, action: string) => string;
  readonly runsAfter: (step: number, action: string) => string;
  /** R09–R12: the Batch Payment confirmation's answer that adds a recipient, and what FloFi asks then. */
  readonly addRecipient: string; readonly addRecipientPrompt: string;
  /** BUILD-FLOFI-CHAT-E2E-DASHBOARD-UX-001: after a final completed result, the next steps the side chat offers to keep building. */
  readonly afterExecution: string; readonly afterExecutionWhole: string; /** P06: the same, where the conversation starts its next workflow by itself. */ readonly afterEnded: string; readonly afterEndedWhole: string; readonly modify: string; readonly modifyPrompt: string;
  /** Without the Copilot: the Canvas card is how a step changes. After a completed run, a "no" closes the question without claims about funds. */
  readonly modifyOnCanvas: string; readonly closedAfterExecution: string;
  /** A committed change after an execution: executed actions kept as completed steps, or an executed action the next Review covers again. */
  readonly executedKept: (executed: number) => string; readonly executedAgain: string;
  readonly undone: string; readonly undoUnavailable: string; /** The agent read a wish to undo: the change is taken back only by the user's own answer. */ readonly undoOffer: string; /** The agent named a journey step where the chat cannot start one. */ readonly journeyNotHere: string; readonly emptyWorkflow: string; readonly reviewStarting: string; readonly reviewBlocked: (reason: string) => string;
  readonly reviewFailed: (reason: string) => string; readonly reviewReady: string; readonly reviewNotApprovable: (reason: string) => string; readonly confirmWorkflow: string;
  readonly confirmYes: string; readonly confirmNo: string; readonly workflowConfirmed: (revision: number, account: string) => string; readonly workflowConfirmedContinuing: (revision: number, account: string) => string; readonly executeQuestion: string;
  readonly executeYes: string; readonly executeNo: string; readonly walletRequests: (requests: string) => string; readonly walletRequestsUnknown: string;
  readonly executing: string; readonly continueQuestion: string; readonly continueYes: string; readonly declined: string;
  readonly unclear: string; readonly invalidated: Readonly<Record<BindingIssue, string>>; readonly executeNeedsReview: string; readonly executeConfirmedFirst: string;
  readonly restored: string; readonly statusChecking: string; readonly statusUnavailable: string; readonly executionStartFailed: string; readonly checkStatus: string;
  readonly destructive: (steps: string) => string; readonly busy: string; readonly connectWallet: string; readonly switchNetwork: (network: string) => string;
  readonly approvalContext: string; readonly finished: string; readonly startNew: string;
  /** P06: a new operation beside a workflow that ended, settles or is left open; and the choice offered for one that still needs its owner. */
  readonly apart: Readonly<Record<'ENDED' | 'SETTLING' | 'OPEN', string>>; readonly newWorkflowReady: string; readonly walletFirst: string; readonly unfinishedFirst: string; readonly startSeparate: string; readonly addToThis: string; readonly notKept: string; readonly positionPrepared: string; readonly noChange: string; readonly locked: string;
  // BUILD-FLOFI-CHAT-E2E-FIX-002: sequences of independent steps, unapplied Canvas edits and the wallet network switch.
  readonly sequenceReviewReady: (current: number, total: number) => string; readonly confirmStep: (current: number, total: number) => string;
  readonly executeStepQuestion: (current: number, total: number) => string;
  readonly stepCompleted: (current: number, total: number, delivered: string | null) => string; readonly stepSimulatingNext: (next: number) => string;
  /** FIX-07: the next step's simulation may open a wallet request, so only the owner's own answer starts it. */
  readonly stepReadyNext: (next: number) => string;
  readonly workflowCompleted: (total: number) => string; readonly awaitingDelivery: (current: number) => string;
  readonly stepStopped: (current: number, total: number) => string;
  readonly editPending: (step: number, action: string, value: string) => string; readonly applyEdit: string; readonly discardEdit: string;
  readonly editApplied: string; readonly editDiscarded: string; readonly proposalDiscarded: string; readonly proposalGone: string; readonly editRefused: (reason: string) => string; readonly editQuestion: string;
  readonly switchNetworkFor: (wallet: string | null, network: string) => string; readonly switchFailed: (reason: string) => string; readonly switched: (network: string) => string;
  readonly checkingProviders: string;
  /**
   * BUILD-FLOFI-SECURITY-0016-WALLET-RECOVERY-001: the account's wallets for a bridge's destination network are still being read; the chat
   * continues by itself once they are (`walletsReadyReview` when the simulation may ask the wallet to sign in, so the owner starts it).
   */
  readonly identifyingWallets: (network: string) => string; readonly walletsReadyReview: (network: string) => string;
  /** A review FloFi continues by itself whose simulation may ask the wallet to sign in (offered, never started), and a resume dropped by a change. */
  readonly resumeReadyReview: string; readonly walletsResumeDropped: string; readonly switchedReview: (network: string) => string;
  // BUILD-FLOFI-BRIDGE-LIVE-FIX-003: honest start wording, provider-side settlement, start refusals and quote-change recovery.
  readonly approvalIfNeeded: string; readonly providerSettles: (steps: string) => string; readonly executionNotStarted: (reason: string) => string;
  /** BUILD-FLOFI-EXECUTION-PERFORMANCE-001: the chat has no Authorize control, so its not-ready wallet message points to Review workflow. */
  readonly walletNotReady: string; readonly walletNotReadyToContinue: string;
  readonly quoteMoved: (reason: string) => string; readonly quoteChanges: (changes: string) => string; readonly quoteUnchanged: string;
  /** A workflow simulated as a whole: its simulation is valid; its authorization stage was opened. */
  readonly wholeReady: string; readonly wholeOpened: string;
  /** The last step left the workflow: nothing of it is left. `cancelledClean`: and nothing of it ever ran. */
  readonly cancelled: string; readonly cancelledClean: string; readonly startAnother: string;
  readonly confirmUpdated: string; readonly anotherRoute: string; readonly refreshing: string;
  /**
   * BUILD-FLOFI-E2E-RELIABILITY-001: the continuation of a run whose earlier wallet request already landed (e.g. the swap after its confirmed
   * approval). It names what is confirmed and what has not been sent, and never says "nothing was sent" about the run as a whole.
   */
  readonly continueAfter: (done: string, next: string, approval: boolean) => string;
  readonly continuationRequote: (reason: string | null) => string; readonly continuationReview: (next: string) => string;
  /** BUILD-FLOFI-MAINNET-EXEC-002: said before an in-place re-quote's reason when an earlier request of the run already landed. */
  readonly earlierRequestStays: string;
  readonly continuationQuestion: string; readonly continueFailed: (reason: string) => string;
  /** The answer that accepts a fresh continuation Review (distinct from the plain Continue of an already accepted one). */
  readonly continueAccept: string;
  /** Owner-bound networks: the swap after a landed approval is a new transaction from the wallet, with its own fresh Review. */
  readonly ownerBoundNext: (done: string, next: string) => string;
  readonly continuationRefreshing: (next: string) => string; readonly otherWallet: (wallet: string) => string;
  readonly checkThenContinue: string; readonly reviewToContinue: string; readonly quoteStillValid: string;
  /**
   * P0 hotfix (execution continuity): while this workflow executes (a run, or a step-by-step workflow between its steps), a request to review or
   * continue is answered with where it stands (`progress`: "1 of 2 steps completed · Step 2 (Bridge): Waiting for delivery on Base") and the next
   * action — never "I can't start the review", and never a proposal to go back to Simulate.
   */
  readonly inProgress: (progress: string, next: string) => string; readonly stepPhase: (step: number, action: string, phase: string) => string;
  readonly nextObserve: string; readonly nextCheck: string; readonly nextPreparing: string; readonly nextWallet: string; readonly nextAuthorize: (step: number) => string;
  /** A completed step of a finished workflow and what its reconciled record proves it delivered. */
  readonly stepDelivered: (step: number, action: string, delivered: string) => string;
  /**
   * BUILD-FLOFI-EXECUTION-UX-RELIABILITY-001 (CHAT-01): "did it work?", "did I receive the tokens?", "do I need to sign again?" while this workflow's
   * execution is the subject — answered from its execution record only (read only: nothing proposed, changed, signed, sent or repeated).
   */
  readonly statusDone: string; readonly statusConfirmedReconciling: string; readonly statusWallet: string; readonly statusUncertain: string;
  readonly statusFailed: (detail: string) => string; readonly statusInProgress: (progress: string) => string; readonly statusDeliveryPending: string;
  readonly signWallet: string; readonly signNone: string; readonly signNext: string; readonly signUncertain: string; readonly signAfterFailure: string;
  readonly signPreparing: string; readonly signContinue: string;
  readonly statusLastRead: string; readonly statusReadOnly: string;
};
const en: ConversationCopy = {
  added: (action, detail) => `${action} added to your workflow: ${detail}.`,
  updated: (action, detail) => `${action} updated: ${detail}.`,
  removed: action => `${action} removed from your workflow. The other steps are unchanged.`,
  changed: 'Any earlier simulation or review of this workflow no longer applies.',
  nextQuestion: 'Would you like to add another action or review your workflow?',
  addAnother: 'Add another action', review: 'Review workflow',
  addPrompt: 'Describe the next action, for example “bridge 5 USDC from Base to Arbitrum”.',
  edited: (action, change) => `${action}: ${change}.`,
  othersKept: 'The other steps did not change.',
  spendsOutput: (step, action) => `Step ${step} (${action}) uses this step’s output, so its amount is recalculated at the next review.`,
  runsAfter: (step, action) => `Step ${step} (${action}) only runs after this step; its own values stay as they are.`,
  addRecipient: 'Add a recipient',
  addRecipientPrompt: 'Tell me who to add and how much, for example “add 10 USDC for Pedro”.',
  afterExecution: 'What would you like to do next? Add another action to keep building this workflow (what already executed is not sent again), change it, or create a new workflow.',
  afterExecutionWhole: 'What would you like to do next? You can change this workflow, add an action or create a new workflow. This workflow runs as a whole, so after a change the next review covers everything in it again, including what already executed; nothing is sent until you confirm it in your wallet.',
  afterEnded: 'What would you like to do next? A new operation starts its own workflow. You can also add an action to this one (what already executed is not sent again) or change it.',
  afterEndedWhole: 'What would you like to do next? A new operation starts its own workflow. If you change this one, its next review covers everything in it again, including what already executed.',
  modify: 'Modify this workflow',
  modifyOnCanvas: 'To change a step, open its card on the Canvas and edit its amount or settings; to add a step, describe the action here, for example “bridge 5 USDC from Base to Arbitrum”. Any change gets a fresh simulation and review before your wallet is asked to sign.',
  closedAfterExecution: 'Okay. The completed run stays in your history; add an action or create a new workflow whenever you like.',
  modifyPrompt: 'Tell me what to change in a step (its amount, asset, network or slippage), or edit that step’s card on the Canvas. Any change gets a fresh simulation and review before your wallet is asked to sign.',
  executedKept: executed => executed === 1 ? 'The action you already executed stays completed and is not sent again: reviews cover only the steps not executed yet.'
    : `The ${executed} steps you already executed stay completed and are not sent again: reviews cover only the steps not executed yet.`,
  executedAgain: 'This workflow still holds an action you already executed, and as it is now the next review covers it again: confirming would send it again. Undo this change if that is not what you want.',
  undo: 'Undo this change', undone: 'Undone. Your workflow is back to its previous version.',
  undoUnavailable: 'There is no chat change to undo: the workflow changed after it.',
  undoOffer: 'I can take back the last change this chat made to your workflow. Choose Undo this change to confirm.',
  journeyNotHere: 'I can’t start that step from here yet. Answer the open question first, or use the workflow’s own controls.',
  emptyWorkflow: 'Your workflow has no actions yet. Describe an action to add, for example “swap 10 USDC to WETH on Base”.',
  reviewStarting: 'Simulating your workflow with current provider data. Nothing is signed or sent.',
  reviewBlocked: reason => `I can’t start the review yet: ${reason}`,
  reviewFailed: reason => `The simulation did not produce a review: ${reason}`,
  // BUILD-FLOFI-MAINNET-EXEC-002: one short sentence; the card says the rest (≈ marks estimates; the full note is under Technical details).
  reviewReady: 'Here is the review of your workflow.',
  reviewNotApprovable: reason => `This review cannot be confirmed yet: ${reason}`,
  confirmWorkflow: 'Do you confirm this workflow?', confirmYes: 'Yes, I confirm', confirmNo: 'No',
  workflowConfirmed: (revision, account) => `Workflow confirmed (revision ${revision}, wallet ${account}). Nothing has been signed or sent.`,
  workflowConfirmedContinuing: (revision, account) => `Workflow confirmed (revision ${revision}, wallet ${account}). Your earlier confirmed request stays in place; nothing new has been signed or sent.`,
  executeQuestion: 'Would you like to execute this workflow now?', executeYes: 'Yes, execute', executeNo: 'Not now',
  walletRequests: requests => `Your wallet will ask you to confirm each request separately: ${requests}.`,
  walletRequestsUnknown: 'Your wallet shows each request before you confirm it; FloFi never signs for you.',
  executing: 'Preparing your reviewed wallet request: FloFi re-checks the quote, your wallet and its network first. Then confirm or reject it in your wallet; FloFi never signs for you.',
  continueQuestion: 'The previous wallet request is confirmed. The next reviewed request needs its own confirmation in your wallet. Continue to your wallet?',
  continueYes: 'Continue',
  declined: 'Okay. Nothing was signed or sent. Say “review workflow” when you are ready.',
  unclear: 'Please answer yes or no. Nothing changes until you do; to edit the workflow, answer no first.',
  invalidated: {
    WORKFLOW_CHANGED: 'The workflow changed after this review, so the confirmation no longer applies. Review it again before executing.',
    REVIEW_REPLACED: 'A new simulation replaced the reviewed quote, so the confirmation no longer applies. Review the new result before executing.',
    WALLET_CHANGED: 'The connected wallet changed, so the confirmation no longer applies. Review the workflow again with this wallet.',
    NETWORK_CHANGED: 'Your wallet’s network changed, so the confirmation no longer applies. Review the workflow again on the reviewed network.',
    QUOTE_EXPIRED: 'The reviewed quote expired, so the confirmation no longer applies. Review the workflow again for a fresh quote.',
    REVIEW_UNAVAILABLE: 'This review can no longer be authorized, so the confirmation no longer applies. Review the workflow again.',
  },
  executeNeedsReview: 'Execution starts only after a fresh review and your explicit confirmation. Say “review workflow” to begin.',
  executeConfirmedFirst: 'Confirm the reviewed workflow first.',
  restored: 'FloFi restored this workflow’s execution from its saved record. Its status comes from that record; nothing is resent. The Editor’s execution view shows every step.',
  statusChecking: 'Checking the recorded execution. No transaction is resent.',
  statusUnavailable: 'There is no execution to check right now.',
  executionStartFailed: 'The wallet request could not start, and nothing was sent.',
  checkStatus: 'Check status',
  destructive: steps => `This change would also remove ${steps}. Nothing changed yet: apply it, or discard it to keep your workflow as it is.`,
  busy: 'FloFi is still working on the previous step. Wait for it to finish.',
  connectWallet: 'Connect the wallet that will sign this workflow, then ask me to review it.',
  switchNetwork: network => `Switch your wallet to ${network}, then ask me to review the workflow again.`,
  approvalContext: 'This proposal came from an approval link. Review and authorize it with the controls on this page.',
  finished: 'This run has a final result. Its record stays in your history.', startNew: 'Create new workflow',
  apart: { ENDED: 'This is a new workflow. The previous one stays in Execution history, and its plan in Saved plans if this wallet is verified.', SETTLING: 'This is a new workflow. The previous one was already sent: FloFi keeps following its delivery in Execution history.',
    OPEN: 'This is a new workflow. The previous one is not finished: open it from Saved plans to continue.' },
  newWorkflowReady: 'New workflow ready. The previous one stays in Execution history. What would you like to do?',
  walletFirst: 'This workflow has a request open in your wallet or on its way. Confirm or reject it first, then ask again. Nothing was changed.',
  unfinishedFirst: 'This workflow is not finished, so I kept it as it is. I can start a separate one for this request; I save the unfinished one in Saved plans, where you can open it and continue.',
  startSeparate: 'Start a separate workflow', addToThis: 'Add to this workflow',
  notKept: 'I could not save this unfinished workflow to open it again later, so I left it in place. Try again, or open a new conversation for this request.',
  positionPrepared: 'Prepared for simulation. Nothing is removed or collected until you review, confirm and sign in your wallet.',
  noChange: 'That step already has these values. Nothing changed.',
  locked: 'That step’s amount is locked. Unlock it in the step’s settings first. Nothing changed.',
  sequenceReviewReady: (current, total) => `Here is the review of step ${current} of ${total}. Each later step gets its own fresh quote and confirmation.`,
  confirmStep: (current, total) => current === 1 ? 'Do you confirm this workflow?' : `Do you confirm step ${current} of ${total}?`,
  executeStepQuestion: (current, total) => current === 1 && total === 1 ? 'Would you like to execute this workflow now?' : `Would you like to execute step ${current} of ${total} now?`,
  stepCompleted: (current, total, delivered) => `Step ${current} of ${total} is completed and reconciled${delivered ? `: it delivered ${delivered}` : ''}.`,
  stepSimulatingNext: next => `Simulating step ${next} with current provider data. Nothing is signed or sent.`,
  stepReadyNext: next => `Step ${next} is ready to simulate. Its simulation may ask your wallet to sign in (no funds move), so it starts only when you choose Review.`,
  workflowCompleted: total => `All ${total} steps of this workflow are completed and reconciled. Their records stay in your history.`,
  awaitingDelivery: current => `Step ${current} is confirmed. FloFi is waiting for its reconciled delivery before the next step can be simulated. Nothing is resent.`,
  stepStopped: (current, total) => `Step ${current} of ${total} did not complete, so the steps after it were not started. Steps before it stay executed.`,
  editPending: (step, action, value) => `Step ${step} (${action}) has an amount you typed but did not apply: ${value}.`,
  applyEdit: 'Apply it', discardEdit: 'Discard it',
  proposalDiscarded: 'Discarded. Your workflow is unchanged.', proposalGone: 'This change is no longer pending. Your workflow is as shown on the Canvas.',
  editApplied: 'Applied. Any earlier simulation or review of this workflow no longer applies.', editDiscarded: 'Discarded. The step keeps its previous amount.',
  editRefused: reason => `That amount cannot be applied: ${reason}`, editQuestion: 'Should I apply it before reviewing the workflow?',
  switchNetworkFor: (wallet, network) => `Your wallet is on ${wallet ?? 'another network'}, but this step runs on ${network}. Switch your wallet to ${network}; I will continue the review once it is done.`,
  switchFailed: reason => `The network switch did not complete: ${reason} Nothing was simulated or sent.`,
  switched: network => `Your wallet is now on ${network}. Continuing the review.`,
  checkingProviders: 'Checking which providers serve this workflow on this deployment. I will continue the review as soon as they answer.',
  identifyingWallets: network => `I’m still reading your wallets that can receive on ${network}. I’ll let you know as soon as they’re read. Nothing was signed or sent.`,
  walletsReadyReview: network => `Your wallets have been read, and the wallet that receives on ${network} is set. The review may ask your wallet to sign in to FloFi (no funds move), so it starts when you choose Review workflow.`,
  resumeReadyReview: 'Ready to continue. The review may ask your wallet to sign in to FloFi (no funds move), so it starts when you choose Review workflow.',
  switchedReview: network => `Your wallet is now on ${network}. The review may ask your wallet to sign in to FloFi (no funds move), so it starts when you choose Review workflow.`,
  walletsResumeDropped: 'Your workflow, wallet or network changed while I was reading your wallets, so I did not continue. Choose Review workflow when you are ready.',
  approvalIfNeeded: 'A token approval is requested only if your current allowance is still too low when you execute.',
  providerSettles: steps => `Then the provider completes ${steps} on its own: FloFi observes and reconciles it, and your wallet signs nothing for it.`,
  executionNotStarted: reason => `Nothing was sent and no wallet request was opened. ${reason}`,
  walletNotReady: 'Your FloFi wallet is still loading in this page. Wait a moment, then choose Review workflow and confirm again. Nothing was signed.',
  walletNotReadyToContinue: 'Your FloFi wallet is still loading in this page. Wait a moment, then choose Continue again. Nothing was signed.',
  quoteMoved: reason => `Nothing was sent. ${reason} I am getting a fresh quote now; you review and confirm it again before anything is signed.`,
  quoteChanges: changes => `The quote changed since your last Review: ${changes}.`,
  quoteUnchanged: 'The fresh quote has the same amounts as your last Review.',
  confirmUpdated: 'Do you confirm the updated workflow?',
  anotherRoute: 'FloFi asks the provider policy configured on this action again (the Bridge card\'s routing). To force a single provider, change the routing on the card; FloFi never switches providers by itself.',
  refreshing: 'Getting a fresh quote and simulation. Nothing is signed or sent.',
  cancelled: 'Workflow cancelled. It has no steps left.', cancelledClean: 'Workflow cancelled. Nothing was signed or sent.', startAnother: 'Start another request',
  wholeReady: 'The simulation is ready. Nothing was signed or sent. Check the result, then choose Review workflow to open the authorization.',
  wholeOpened: 'The review is open. Check the amounts, the network and the fees, then choose Execute workflow: your wallet is asked only after that.',
  continueAfter: (done, next, approval) => `${done} is confirmed on-chain.${approval ? ' An approval only allows the spend; it is not the action itself.' : ''} ${next} has not been sent yet and needs its own confirmation in your wallet. Continue to your wallet?`,
  continuationRequote: reason => `Your earlier confirmed request stays in place, and nothing new was sent.${reason ? ` ${reason}` : ' The reviewed quote is no longer valid.'} I am getting a fresh quote for the next request now; you confirm it before your wallet is asked.`,
  earlierRequestStays: 'Your earlier confirmed request stays in place.',
  continuationReview: next => `Here is the fresh quote for ${next}, which has not been sent yet. Your earlier confirmed request stays in place and is not repeated. Amounts are estimates from this simulation, not executed results.`,
  continuationQuestion: 'Accept this updated quote and continue to your wallet for this request?', continueAccept: 'Accept and continue',
  ownerBoundNext: (done, next) => `${done} is confirmed on-chain. An approval only allows the spend; it is not the action itself. ${next} is a new transaction from your wallet, so FloFi is preparing its own fresh Review now (read-only); you confirm it before your wallet is asked.`,
  continuationRefreshing: next => `Getting a fresh quote for ${next}. Nothing is signed or sent.`,
  otherWallet: wallet => `This run's earlier request came from another wallet (${wallet}). Connect that wallet to continue it, or review the workflow with this wallet to start a separate swap.`,
  checkThenContinue: 'Check the status, then continue again.', reviewToContinue: 'Review the workflow again to continue.',
  quoteStillValid: 'The reviewed quote is still valid for the next request. Answer Continue when you are ready.',
  inProgress: (progress, next) => `This workflow is executing: ${progress}. ${next}`,
  stepPhase: (step, action, phase) => `Step ${step} (${action}): ${phase}`,
  nextObserve: 'FloFi is following it on the network from its execution record. Nothing is sent again.',
  nextCheck: 'Check its status: FloFi only reads the network and its record; nothing is resent.',
  nextPreparing: 'FloFi is preparing the next request with current provider data. Nothing is signed or sent.',
  nextWallet: 'Confirm or decline the request in your wallet. FloFi never signs for you.',
  nextAuthorize: step => `Step ${step} is ready: authorize it in Execute, or answer here to review it first. Your wallet asks you to confirm.`,
  stepDelivered: (step, action, delivered) => `Step ${step} (${action}) delivered ${delivered}.`,
  continueFailed: reason => `The next wallet request did not start, so nothing new was sent. Earlier confirmed requests stay recorded. ${reason}`,
  statusDone: 'Yes. Every action of this execution is confirmed and reconciled on-chain.',
  statusConfirmedReconciling: 'Its requests are confirmed on-chain. FloFi is still reconciling the outcome before calling it complete.',
  statusWallet: 'Not yet: the reviewed request is waiting for your confirmation in your wallet. Nothing is sent until you confirm.',
  statusUncertain: 'FloFi cannot confirm it yet: the outcome of the current request is not known. Nothing is resent; FloFi keeps checking the execution record.',
  statusFailed: detail => `It did not complete. ${detail}`,
  statusInProgress: progress => `Not finished yet: ${progress}. FloFi follows it from the execution record; nothing is sent again.`,
  statusDeliveryPending: 'The delivery is not observed on the destination network yet, so FloFi cannot say the tokens arrived.',
  signWallet: 'Yes: the reviewed request is waiting in your wallet. Confirm or decline it there; FloFi never signs for you.',
  signNone: 'No. Nothing in this execution needs your signature right now.',
  signNext: 'Not for what was already sent. The next action needs its own Review and your explicit confirmation in your wallet; nothing is requested automatically.',
  signUncertain: 'No. Do not sign it again: the request may already be on the network. FloFi only checks it; nothing is resent.',
  signAfterFailure: 'No signature is requested automatically and nothing is retried. Trying again needs a fresh Review and your explicit confirmation.',
  signPreparing: 'Probably: FloFi is preparing the next request with current provider data. If its checks still pass, your wallet asks you to confirm it; FloFi never signs for you.',
  signContinue: 'Only if you continue: the next reviewed request needs your confirmation in your wallet. Nothing already sent is signed again.',
  statusLastRead: 'The last “Check status” did not answer, so this answer uses the latest recorded state. Check status reads it again.',
  statusReadOnly: 'Read only: nothing was proposed, changed, signed or sent.',
};
const pt: ConversationCopy = {
  added: (action, detail) => `Adicionado ao seu fluxo: ${action} · ${detail}.`,
  updated: (action, detail) => `Etapa atualizada: ${action} · ${detail}.`,
  removed: action => `Removido do seu fluxo: ${action}. As outras etapas não mudaram.`,
  changed: 'Qualquer simulação ou revisão anterior deste fluxo deixou de valer.',
  nextQuestion: 'Quer adicionar outra ação ou revisar o seu fluxo?',
  addAnother: 'Adicionar outra ação', review: 'Revisar fluxo',
  addPrompt: 'Descreva a próxima ação, por exemplo “bridge 5 USDC from Base to Arbitrum”.',
  edited: (action, change) => `${action}: ${change}.`,
  othersKept: 'As outras etapas não mudaram.',
  spendsOutput: (step, action) => `A etapa ${step} (${action}) usa o resultado desta etapa, então o valor dela é recalculado na próxima revisão.`,
  runsAfter: (step, action) => `A etapa ${step} (${action}) só é executada depois desta; os valores dela continuam os mesmos.`,
  addRecipient: 'Adicionar destinatário',
  addRecipientPrompt: 'Diga quem adicionar e quanto, por exemplo “adicione 10 USDC para Pedro”.',
  afterExecution: 'O que quer fazer agora? Adicione outra ação para continuar este fluxo (o que já foi executado não é reenviado), altere-o ou crie um novo fluxo.',
  afterExecutionWhole: 'O que quer fazer agora? Você pode alterar este fluxo, adicionar uma ação ou criar um novo fluxo. Este fluxo é executado como um todo, então depois de uma alteração a próxima revisão volta a incluir tudo, até o que já foi executado; nada é enviado sem a sua confirmação na carteira.',
  afterEnded: 'O que quer fazer agora? Uma nova operação começa em um fluxo próprio. Você também pode adicionar uma ação a este (o que já foi executado não é reenviado) ou alterá-lo.',
  afterEndedWhole: 'O que quer fazer agora? Uma nova operação começa em um fluxo próprio. Se você alterar este, a próxima revisão volta a incluir tudo, até o que já foi executado.',
  modify: 'Modificar este fluxo',
  modifyOnCanvas: 'Para alterar uma etapa, abra o card dela no Canvas e edite o montante ou as configurações; para adicionar uma etapa, descreva a ação aqui, por exemplo “bridge 5 USDC from Base to Arbitrum”. Qualquer alteração recebe uma nova simulação e revisão antes de a carteira pedir a sua assinatura.',
  closedAfterExecution: 'Certo. A execução concluída fica no seu histórico; adicione uma ação ou crie um novo fluxo quando quiser.',
  modifyPrompt: 'Diga o que quer alterar em uma etapa (montante, ativo, rede ou slippage), ou edite o card dessa etapa no Canvas. Qualquer alteração recebe uma nova simulação e revisão antes de a carteira pedir a sua assinatura.',
  executedKept: executed => executed === 1 ? 'A ação que você já executou continua concluída e não é reenviada: as revisões cobrem apenas as etapas ainda não executadas.'
    : `As ${executed} etapas que você já executou continuam concluídas e não são reenviadas: as revisões cobrem apenas as etapas ainda não executadas.`,
  executedAgain: 'Este fluxo ainda contém uma ação que você já executou e, do jeito que está, a próxima revisão volta a incluí-la: confirmar faria com que fosse enviada de novo. Desfaça esta alteração se não for isso que você quer.',
  undo: 'Desfazer esta alteração', undone: 'Desfeito. O seu fluxo voltou à versão anterior.',
  undoUnavailable: 'Não há alteração do chat para desfazer: o fluxo mudou depois dela.',
  undoOffer: 'Posso desfazer a última alteração que este chat fez no seu fluxo. Escolha Desfazer esta alteração para confirmar.',
  journeyNotHere: 'Ainda não consigo iniciar essa etapa por aqui. Responda primeiro à pergunta em aberto ou use os controles do próprio fluxo.',
  emptyWorkflow: 'O seu fluxo ainda não tem ações. Descreva uma ação para adicionar, por exemplo “swap 10 USDC to WETH on Base”.',
  reviewStarting: 'Simulando o seu fluxo com dados atuais dos provedores. Nada é assinado nem enviado.',
  reviewBlocked: reason => `Ainda não consigo iniciar a revisão: ${reason}`,
  reviewFailed: reason => `A simulação não gerou uma revisão: ${reason}`,
  reviewReady: 'Esta é a revisão do seu fluxo.',
  reviewNotApprovable: reason => `Esta revisão ainda não pode ser confirmada: ${reason}`,
  confirmWorkflow: 'Você confirma este fluxo?', confirmYes: 'Sim, confirmo', confirmNo: 'Não',
  workflowConfirmed: (revision, account) => `Fluxo confirmado (revisão ${revision}, carteira ${account}). Nada foi assinado nem enviado.`,
  workflowConfirmedContinuing: (revision, account) => `Fluxo confirmado (revisão ${revision}, carteira ${account}). O seu pedido anterior já confirmado continua válido; nada novo foi assinado nem enviado.`,
  executeQuestion: 'Quer executar este fluxo agora?', executeYes: 'Sim, executar', executeNo: 'Agora não',
  walletRequests: requests => `A sua carteira vai pedir a confirmação de cada pedido separadamente: ${requests}.`,
  walletRequestsUnknown: 'A sua carteira mostra cada pedido antes de você confirmar; a FloFi nunca assina por você.',
  executing: 'Preparando o seu pedido revisado na carteira: a FloFi confere de novo a cotação, a carteira e a rede. Depois confirme ou rejeite na sua carteira; a FloFi nunca assina por você.',
  continueQuestion: 'O pedido anterior na carteira está confirmado. O próximo pedido revisado precisa da sua própria confirmação na carteira. Continuar para a carteira?',
  continueYes: 'Continuar',
  declined: 'Certo. Nada foi assinado nem enviado. Diga “revisar fluxo” quando quiser.',
  unclear: 'Responda sim ou não. Nada muda até lá; para editar o fluxo, responda não primeiro.',
  invalidated: {
    WORKFLOW_CHANGED: 'O fluxo mudou depois desta revisão, então a confirmação deixou de valer. Revise-o novamente antes de executar.',
    REVIEW_REPLACED: 'Uma nova simulação substituiu a cotação revisada, então a confirmação deixou de valer. Revise o novo resultado antes de executar.',
    WALLET_CHANGED: 'A carteira conectada mudou, então a confirmação deixou de valer. Revise o fluxo novamente com esta carteira.',
    NETWORK_CHANGED: 'A rede da sua carteira mudou, então a confirmação deixou de valer. Revise o fluxo novamente na rede revisada.',
    QUOTE_EXPIRED: 'A cotação revisada expirou, então a confirmação deixou de valer. Revise o fluxo novamente para uma cotação nova.',
    REVIEW_UNAVAILABLE: 'Esta revisão já não pode ser autorizada, então a confirmação deixou de valer. Revise o fluxo novamente.',
  },
  executeNeedsReview: 'A execução só começa depois de uma revisão nova e da sua confirmação explícita. Diga “revisar fluxo” para começar.',
  executeConfirmedFirst: 'Confirme primeiro o fluxo revisado.',
  restored: 'A FloFi restaurou a execução deste fluxo a partir do registro salvo. O estado vem desse registro; nada é reenviado. A tela de execução do Editor mostra cada etapa.',
  statusChecking: 'Verificando a execução registrada. Nenhuma transação é reenviada.',
  statusUnavailable: 'Não há execução para verificar agora.',
  executionStartFailed: 'Não foi possível iniciar o pedido na carteira e nada foi enviado.',
  checkStatus: 'Verificar status',
  destructive: steps => `Esta alteração também removeria ${steps}. Nada mudou ainda: aplique-a ou descarte-a para manter o seu fluxo como está.`,
  busy: 'A FloFi ainda está cuidando do passo anterior. Aguarde terminar.',
  connectWallet: 'Conecte a carteira que vai assinar este fluxo e depois peça para eu revisá-lo.',
  switchNetwork: network => `Mude a sua carteira para ${network} e depois peça para eu revisar o fluxo novamente.`,
  approvalContext: 'Esta proposta veio de um link de aprovação. Revise e autorize-a com os controles desta página.',
  finished: 'Esta execução tem um resultado final. O registro fica no seu histórico.', startNew: 'Criar novo fluxo',
  apart: { ENDED: 'Este é um novo fluxo. O anterior fica no Histórico de execuções, e o plano dele em Planos salvos se esta carteira estiver verificada.', SETTLING: 'Este é um novo fluxo. O anterior já foi enviado: o FloFi continua acompanhando a entrega no Histórico de execuções.',
    OPEN: 'Este é um novo fluxo. O anterior não terminou: abra-o em Planos salvos para continuar.' },
  newWorkflowReady: 'Novo fluxo pronto. O anterior fica no Histórico de execuções. O que você quer fazer?',
  walletFirst: 'Este fluxo tem um pedido aberto na sua carteira ou a caminho. Confirme ou recuse esse pedido antes e peça de novo. Nada foi alterado.',
  unfinishedFirst: 'Este fluxo não terminou, então ficou como está. Posso começar um fluxo separado para este pedido; o que não terminou fica salvo em Planos salvos, onde você pode abri-lo e continuar.',
  startSeparate: 'Começar um fluxo separado', addToThis: 'Adicionar a este fluxo',
  notKept: 'Não consegui salvar este fluxo não terminado para abri-lo depois, então ele ficou como está. Tente de novo ou abra uma nova conversa para este pedido.',
  positionPrepared: 'Preparado para a simulação. Nada é removido nem coletado até você revisar, confirmar e assinar na sua carteira.',
  noChange: 'Essa etapa já tem esses valores. Nada mudou.',
  locked: 'O montante dessa etapa está travado. Destrave-o nas configurações da etapa primeiro. Nada mudou.',
  sequenceReviewReady: (current, total) => `Esta é a revisão da etapa ${current} de ${total}. Cada etapa seguinte tem cotação nova e confirmação própria.`,
  confirmStep: (current, total) => current === 1 ? 'Você confirma este fluxo?' : `Você confirma a etapa ${current} de ${total}?`,
  executeStepQuestion: (current, total) => current === 1 && total === 1 ? 'Quer executar este fluxo agora?' : `Quer executar a etapa ${current} de ${total} agora?`,
  stepCompleted: (current, total, delivered) => `A etapa ${current} de ${total} foi concluída e reconciliada${delivered ? `: entregou ${delivered}` : ''}.`,
  stepSimulatingNext: next => `Simulando a etapa ${next} com dados atuais dos provedores. Nada é assinado nem enviado.`,
  stepReadyNext: next => `A etapa ${next} está pronta para simular. A simulação pode pedir um sign-in da sua carteira (nenhum fundo se move), então ela só começa quando você escolher Revisar.`,
  workflowCompleted: total => `As ${total} etapas deste fluxo foram concluídas e reconciliadas. Os registros ficam no seu histórico.`,
  awaitingDelivery: current => `A etapa ${current} está confirmada. A FloFi aguarda a entrega reconciliada antes de simular a etapa seguinte. Nada é reenviado.`,
  stepStopped: (current, total) => `A etapa ${current} de ${total} não foi concluída, então as etapas seguintes não foram iniciadas. As etapas anteriores continuam executadas.`,
  editPending: (step, action, value) => `A etapa ${step} (${action}) tem um montante digitado que não foi aplicado: ${value}.`,
  applyEdit: 'Aplicar', discardEdit: 'Descartar',
  proposalDiscarded: 'Descartado. O seu fluxo não mudou.', proposalGone: 'Esta alteração já não está pendente. O seu fluxo está como aparece no Canvas.',
  editApplied: 'Aplicado. Qualquer simulação ou revisão anterior deste fluxo deixou de valer.', editDiscarded: 'Descartado. A etapa mantém o montante anterior.',
  editRefused: reason => `Esse montante não pode ser aplicado: ${reason}`, editQuestion: 'Devo aplicá-lo antes de revisar o fluxo?',
  switchNetworkFor: (wallet, network) => `A sua carteira está em ${wallet ?? 'outra rede'}, mas esta etapa é executada em ${network}. Mude a sua carteira para ${network}; eu continuo a revisão assim que terminar.`,
  switchFailed: reason => `A troca de rede não foi concluída: ${reason} Nada foi simulado nem enviado.`,
  switched: network => `A sua carteira agora está em ${network}. Continuando a revisão.`,
  checkingProviders: 'Verificando quais provedores atendem este fluxo nesta implantação. Continuo a revisão assim que responderem.',
  identifyingWallets: network => `Ainda estou lendo suas carteiras que podem receber em ${network}. Aviso você assim que terminar. Nada foi assinado nem enviado.`,
  walletsReadyReview: network => `Já li suas carteiras, e a carteira que recebe em ${network} está definida. A revisão pode pedir um sign-in da sua carteira na FloFi (nenhum fundo se move), então ela só começa quando você escolher Revisar fluxo.`,
  switchedReview: network => `A sua carteira agora está em ${network}. A revisão pode pedir um sign-in da sua carteira na FloFi (nenhum fundo se move), então ela só começa quando você escolher Revisar fluxo.`,
  resumeReadyReview: 'Tudo pronto para continuar. A revisão pode pedir um sign-in da sua carteira na FloFi (nenhum fundo se move), então ela só começa quando você escolher Revisar fluxo.',
  walletsResumeDropped: 'Seu fluxo, sua carteira ou a rede da sua carteira mudou enquanto eu lia suas carteiras, então não continuei. Escolha Revisar fluxo quando quiser.',
  approvalIfNeeded: 'Uma aprovação de token só é pedida se a sua permissão atual ainda for insuficiente no momento da execução.',
  providerSettles: steps => `Depois, o provedor conclui ${steps} por conta própria: a FloFi observa e reconcilia, e a sua carteira não assina nada para isso.`,
  executionNotStarted: reason => `Nada foi enviado e nenhum pedido foi aberto na carteira. ${reason}`,
  walletNotReady: 'Sua carteira FloFi ainda está carregando nesta página. Aguarde um momento, escolha Revisar fluxo e confirme de novo. Nada foi assinado.',
  walletNotReadyToContinue: 'Sua carteira FloFi ainda está carregando nesta página. Aguarde um momento e escolha Continuar de novo. Nada foi assinado.',
  quoteMoved: reason => `Nada foi enviado. ${reason} Estou buscando uma nova cotação agora; você revisa e confirma de novo antes de qualquer assinatura.`,
  quoteChanges: changes => `A cotação mudou desde a sua última revisão: ${changes}.`,
  quoteUnchanged: 'A nova cotação tem os mesmos valores da sua última revisão.',
  confirmUpdated: 'Você confirma o fluxo atualizado?',
  anotherRoute: 'A FloFi consulta de novo a política de provedores configurada nesta ação (o roteamento do card de Bridge). Para forçar um único provedor, altere o roteamento no card; a FloFi nunca troca de provedor sozinha.',
  refreshing: 'Buscando uma nova cotação e simulação. Nada é assinado nem enviado.',
  cancelled: 'Fluxo cancelado. Não sobrou nenhum passo nele.', cancelledClean: 'Fluxo cancelado. Nada foi assinado nem enviado.', startAnother: 'Começar outro pedido',
  wholeReady: 'A simulação está pronta. Nada foi assinado nem enviado. Confira o resultado e escolha Revisar fluxo para abrir a autorização.',
  wholeOpened: 'A revisão está aberta. Confira os valores, a rede e as taxas e escolha Executar fluxo: a sua carteira só é chamada depois disso.',
  continueAfter: (done, next, approval) => `${done}: confirmado na rede.${approval ? ' Uma aprovação apenas autoriza o gasto; não é a ação em si.' : ''} ${next}: ainda não enviado, precisa da sua própria confirmação na carteira. Continuar para a carteira?`,
  continuationRequote: reason => `O seu pedido anterior já confirmado continua válido, e nada novo foi enviado.${reason ? ` ${reason}` : ' A cotação revisada já não é válida.'} Estou buscando uma nova cotação para o próximo pedido; você a confirma antes de a carteira ser chamada.`,
  earlierRequestStays: 'O seu pedido anterior já confirmado continua válido.',
  continuationReview: next => `Esta é a nova cotação para ${next}, que ainda não foi enviado. O seu pedido anterior já confirmado continua válido e não é repetido. Os montantes são estimativas desta simulação, não resultados executados.`,
  continuationQuestion: 'Aceitar esta cotação atualizada e continuar para a carteira com este pedido?', continueAccept: 'Aceitar e continuar',
  ownerBoundNext: (done, next) => `${done}: confirmado na rede. Uma aprovação apenas autoriza o gasto; não é a ação em si. ${next} é uma nova transação da sua carteira, então a FloFi está preparando a revisão própria dela agora (somente leitura); você a confirma antes de a carteira ser chamada.`,
  continuationRefreshing: next => `Buscando uma nova cotação para ${next}. Nada é assinado nem enviado.`,
  otherWallet: wallet => `O pedido anterior desta execução veio de outra carteira (${wallet}). Conecte essa carteira para continuá-la, ou revise o fluxo com esta carteira para iniciar uma troca separada.`,
  checkThenContinue: 'Verifique o status e depois continue de novo.', reviewToContinue: 'Revise o fluxo de novo para continuar.',
  quoteStillValid: 'A cotação revisada ainda é válida para o próximo pedido. Responda Continuar quando quiser.',
  inProgress: (progress, next) => `Este fluxo está em execução: ${progress}. ${next}`,
  stepPhase: (step, action, phase) => `Etapa ${step} (${action}): ${phase}`,
  nextObserve: 'A FloFi está acompanhando na rede, pelo registro da execução. Nada é reenviado.',
  nextCheck: 'Verifique o status: a FloFi só lê a rede e o registro; nada é reenviado.',
  nextPreparing: 'A FloFi está preparando o próximo pedido com dados atuais dos provedores. Nada é assinado nem enviado.',
  nextWallet: 'Confirme ou recuse o pedido na sua carteira. A FloFi nunca assina por você.',
  nextAuthorize: step => `A etapa ${step} está pronta: autorize em Executar, ou responda aqui para revisá-la antes. Sua carteira pede a sua confirmação.`,
  stepDelivered: (step, action, delivered) => `A etapa ${step} (${action}) entregou ${delivered}.`,
  continueFailed: reason => `O próximo pedido na carteira não começou, então nada novo foi enviado. Os pedidos já confirmados continuam registrados. ${reason}`,
  statusDone: 'Sim. Todas as ações desta execução estão confirmadas e reconciliadas onchain.',
  statusConfirmedReconciling: 'Os pedidos estão confirmados onchain. A FloFi ainda está reconciliando o resultado antes de considerá-lo concluído.',
  statusWallet: 'Ainda não: o pedido revisado aguarda a sua confirmação na carteira. Nada é enviado antes de você confirmar.',
  statusUncertain: 'A FloFi ainda não consegue confirmar: o resultado do pedido atual não é conhecido. Nada é reenviado; a FloFi continua verificando o registro da execução.',
  statusFailed: detail => `Não foi concluída. ${detail}`,
  statusInProgress: progress => `Ainda não terminou: ${progress}. A FloFi acompanha pelo registro da execução; nada é enviado de novo.`,
  statusDeliveryPending: 'A entrega ainda não foi observada na rede de destino, então a FloFi não pode afirmar que os tokens chegaram.',
  signWallet: 'Sim: o pedido revisado aguarda na sua carteira. Confirme ou recuse por lá; a FloFi nunca assina por você.',
  signNone: 'Não. Nada nesta execução precisa da sua assinatura agora.',
  signNext: 'Não para o que já foi enviado. A próxima ação precisa da sua própria revisão e da sua confirmação explícita na carteira; nada é pedido automaticamente.',
  signUncertain: 'Não. Não assine de novo: o pedido pode já estar na rede. A FloFi apenas verifica; nada é reenviado.',
  signAfterFailure: 'Nenhuma assinatura é pedida automaticamente e nada é tentado de novo. Tentar outra vez exige uma nova revisão e a sua confirmação explícita.',
  signPreparing: 'Provavelmente: a FloFi está preparando o próximo pedido com dados atuais dos provedores. Se as verificações continuarem válidas, sua carteira pede a sua confirmação; a FloFi nunca assina por você.',
  signContinue: 'Só se você continuar: o próximo pedido revisado precisa da sua confirmação na carteira. Nada do que já foi enviado é assinado de novo.',
  statusLastRead: 'O último “Verificar status” não respondeu, então esta resposta usa o último estado registrado. Verificar status lê de novo.',
  statusReadOnly: 'Somente leitura: nada foi proposto, alterado, assinado ou enviado.',
};
export const conversationCopy = (language: ConversationLanguage): ConversationCopy => language === 'PT' ? pt : en;
