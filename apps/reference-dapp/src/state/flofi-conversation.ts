// SPDX-License-Identifier: AGPL-3.0-only
'use client';
import { chatTransferMessage } from '../domain/transfer-message';
import { pendingChatMessage, setPendingChatMessage } from './transfer-message-draft';
import { loadSavedRecipients } from './saved-recipients-store';
import { displayAmountText } from '../domain/token-amount-display';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { ConversationIdentity, RestoredThread } from './conversation-binding';
export type { ConversationIdentity, RestoredThread } from './conversation-binding';
import type { AutomationInput } from '../automations/definition';
import { inTimeZone } from '../domain/automation-zone';
import { copilotCopy } from '../domain/copilot-messages';
import { ownPublicDestination, parseCloakIntent, privateFollowUp, withoutDollars, type CloakSeed } from '../domain/cloak-intent';
import { privateOperationRunning } from '../privacy/activity';
import { aboutLiquidity, askedAloud } from '../domain/portfolio-intent';
import { bitcoinToRead } from '../domain/portfolio-request';
import { bareReply, contactsNamed, crossingChosen, failureText, holdsLinkCode, purchaseIssue, looksSecret, mentionsPrivacyKey, optionChosen, privacyUnavailable, requestsPrivacy, restNotDone, batchPaymentConfirmation, planBinding, type CopilotReply, type PlanBinding } from '../domain/copilot-conversation';
import { ACCOUNT_RECALL, accountText } from '../domain/account-action-text';
import { swapButtonRequest } from '../domain/last-swap';
import { crossingButtonRequest } from '../domain/rebalance-crossing';
import { ACCOUNT_CARDS_MAX, keptAccountCards, type AccountAsk, type AccountCard, type AccountCardRecord } from '../domain/account-actions';
import { proposalRecall, same as sameRule, type AutomationCall } from '../domain/automation-rules';
import { conditionText, expressionLine, scheduleText } from '../automations/explain';
import { languageChosenIn } from './chat-language';
import { PORTFOLIO_RECALL_MAX } from '../domain/portfolio-chat';
import { askedRecall, AUTOMATION_RECALL, changeText, NO_RULES, pointedAt, type AutomationReport, type RuleMemory } from '../domain/automation-changes';
import type { CopilotAgentLifecycle, SurfaceAsk } from '../domain/copilot-agent';
import { ASSIST_COPY } from '../domain/copilot-assist';
import { guidedFlowOf, guidedRecall, guidedTurn, type GuidedAsk, type GuidedEnvironment, type GuidedFlow } from '../domain/guided-flows';

/** BUILD-FLOFI-CLOAK-ACCESS-CHAT-001 (P05): an operation verb anywhere in a private-mode message (PT and EN). */
const PRIVATE_OPERATION_VERB = /\b(?:deposit\w*|withdraw\w*|swap\w*|send|pay|transfer\w*|deposit\w*|depositar|deposite|saqu\w*|sacar|saque|retir(?:ar|e|o)|resgat(?:ar|e)|envi(?:ar|e|o)|mand(?:ar|e)|pag(?:ar|ue)|transfer(?:ir|a)|troc(?:ar|a)|troqu\w*|adicion(?:ar|e)|coloc(?:ar|a))\b/i;
/** Local-only continuation shared by the conversation and the authenticated private workspace. */
function privateTurn(text: string, prior: CloakSeed | undefined, privacy: boolean): CloakSeed | null | undefined {
  if (mentionsPrivacyKey(text) || looksSecret(text)) return null;
  if (/^(?:withdraw|sacar|saque|retirar)\s+50\s*%(?:\s+(?:of |de )?(?:SOL|USDC|USDT|BRS))?[.!]?$/i.test(text))
    return { ...prior?.kind === 'withdraw' ? withoutDollars(prior) : {}, ...parseCloakIntent(text.replace(/50\s*%/, 'half') + ' using Cloak'), kind: 'withdraw', amount: 'half' };
  if (/^(?:how much (?:SOL|USDC|USDT|BRS) do I have|quanto (?:SOL|USDC|USDT|BRS) (?:eu )?tenho)[?.!]?$/i.test(text)) return { kind: 'balance' } as const;
  return (!privacy || /^(?:repeat|faça o mesmo|schedule this|agend\w* (?:este|esse)|cloak_|change|alter|mude|use |actually|na verdade|send it to cloak_|envie para cloak_)/i.test(text))
      // BUILD-FLOFI-CLOAK-ACCESS-CHAT-001 (P05): inside private mode a new operation may be asked for in ordinary words ("agora quero retirar",
      // "now I want to send"): it becomes the one private draft. Never a public one: a message that says public stays unapplied below.
      ? privateFollowUp(text, prior ?? { kind: 'balance' }) ?? (PRIVATE_OPERATION_VERB.test(text) && !/\?\s*$/.test(text)
        && (!/\b(?:public(?:ly)?|p[úu]blic[oa]|publicamente)\b/i.test(text) || ownPublicDestination(text)) ? parseCloakIntent(text + ' using Cloak') : null) : undefined;
}
function resolvePrivateRecipient(text: string, seed: CloakSeed | null, contacts: Parameters<typeof matchSavedRecipients>[1]) {
  if (seed?.kind !== 'withdraw' || seed.recipient) return seed;
  const match = matchSavedRecipients(text, contacts);
  if (match.kind === 'ONE' && match.recipient.ecosystem === 'SOLANA') return { ...seed, recipient: match.recipient.address };
  return match.kind === 'NONE' ? seed : null;
}
export function localPrivateRequest(text: string, prior?: CloakSeed, contacts: Parameters<typeof matchSavedRecipients>[1] = []) {
  const follow = privateTurn(text, prior, requestsPrivacy(text) || /cloak_/i.test(text));
  const result = resolvePrivateRecipient(text, follow === undefined ? parseCloakIntent(text) : follow, contacts);
  return result?.kind === 'withdraw' && !result.recipient ? { ...result, recipient: '' } : result;
}
/** P04: the one question a private deposit still needs (asset, amount or both), in the conversation's language. Fixed words only. */
export function depositQuestion(seed: CloakSeed, language: 'EN' | 'PT'): string | null {
  const pt = language === 'PT';
  if (!seed.asset && !seed.amount) return pt ? 'Posso ajudar você a depositar fundos da sua carteira no seu saldo privado. Qual ativo (SOL, USDC, USDT ou BRS) e quantidade você deseja depositar?'
    : 'I can help you deposit funds from your wallet into your private balance. Which asset (SOL, USDC, USDT or BRS) and how much do you want to deposit?';
  if (!seed.asset) return pt ? 'Qual ativo você deseja depositar no saldo privado: SOL, USDC, USDT ou BRS?' : 'Which asset do you want to deposit into your private balance: SOL, USDC, USDT or BRS?';
  // The asset the person named stays on the card: the conversation's own text never repeats a private field.
  if (!seed.amount) return pt ? 'Qual quantidade você deseja depositar no saldo privado? Informe no cartão ou aqui.' : 'How much do you want to deposit into your private balance? Enter it on the card or here.';
  return null;
}
import type { WorkflowOwner } from '../domain/saved-workflow';
import { parseLocalCommand, summarize, type Command } from '../domain/commands';
import { hashArtifactBytes, UNIVERSAL_NETWORKS, type SemanticWorkflow } from '@defi-workflow-engine/workflow-contracts';
import { bitcoinWalletList } from '../app/account-action';
import { automationSnapshot } from '../app/automation-reads';
import { financialIdentifiers, purchaseSlots } from '../domain/copilot-asset-intent';
import { explainPurchase, purchaseBudget, type PurchaseEstimate } from '../domain/buy-bitcoin';
import { universalBridgeFields, universalAssetReference, UNIVERSAL_BRIDGE_DEFAULT_SLIPPAGE } from '../domain/universal-bridge-authoring';
import { parseTokenAmount, formatTokenAmount } from '../domain/jupiter-authoring';
import { estimateMatchesNode, type BuildEstimateResult } from '../domain/build-estimate';
import { editorReducer, initialEditor } from '../domain/editor';
import { activeNetworkScope, introducedTestNetworks, testNetworkTemplate } from '../domain/network-scope';
import { loadSolanaAuthoringAssetCatalog } from '../app/solana-asset-catalog-action';
import { registerSolanaDisplayCatalog, clearSolanaDisplayCatalog } from '../domain/solana-asset-catalog';
import { swapCatalogAnswer, swapCatalogQuestion } from '../domain/intelligence/capability-api';
import { ensureNetworkCatalog } from './asset-catalog-store';
import { catalogNetworkOfChatName, catalogNetworksNamed, networkIdentity } from '../domain/network-registry';
import { reviewContinuesToSwap } from '../domain/public-testnet-swap';
import { useWorkflow } from './workflow-store';
import { completeSendDestination, sendDestinationIssue, SEND_DESTINATION_INVALID, SEND_DESTINATION_QUESTION } from '../domain/send-destination';
import { useBuild009Wallet } from './build009-wallet-store';
import { decidePerpsTurn, PERPS_CHAT_COPY, perpsEditedText, perpsPreparedText, resolvePerpsClose, type PerpsQuestion, type PerpsTurn } from '../domain/jupiter-perps-chat';
import { jupiterPerpsInputOf } from '../domain/jupiter-perps-authoring';
import { canonicalContent } from '../domain/step-content';
import { jupiterPerpsInfoAnswer, jupiterPerpsPositionsAnswer, jupiterPerpsRefusal, type PerpsPositionEvidence } from '../domain/jupiter-perps-presentation';
import { isJupiterPerpsNode, LIQUIDITY_MANAGEMENT_INPUT } from '@defi-workflow-engine/workflow-contracts';
import type { JupiterPerpsStore } from './jupiter-perps-context';
import { connectedBitcoinLabel, savedOption, BUY_BITCOIN_QUESTION_TTL_MS, buyBitcoinCopilotNetwork, buyBitcoinTurn as decideBuyBitcoin, type BuyBitcoinOpen, type BuyBitcoinTurn } from '../domain/buy-bitcoin';
import { bitcoinSendChatTurn, type BitcoinChatTurn } from '../domain/bitcoin-send-chat';
import { bitcoinBridgeChatTurn, type BitcoinBridgeChatTurn, type BitcoinBridgeOpen } from '../domain/bitcoin-bridge-chat';
import type { AwaitingAmount } from '../domain/amount-shortcuts';
import type { CanvasSetupDraft } from '../domain/canvas-action-setup';
import { usesFloFiWallet } from '../wallet/flofi-wallet-channel';
import { floFiWalletMessage } from '../wallet/flofi-signing';
import { floFiPrivyWalletIssue, useFloFiPrivy } from '../accounts/privy-context';
import { copilotHelp, COPILOT_TURN_SHOWN, useCopilotInterpreter, type CopilotAskDone, type CopilotAskGiven, type CopilotTurnSurface } from '../components/copilot-ai';
import { blockerExplanation, isExplainRequest, type ActiveBlocker } from '../domain/approved-ux';
import { FLOFI_WELCOME_COMMANDS } from '../domain/assistant-welcome';
import { copilotRejection } from '../domain/copilot-authoring';
import { solanaLendingExactNotes } from '../domain/solana-lending-copilot';
import { composerActions } from '../domain/composer-presentation';
import { projectCanvasAction, resumableRun } from '../domain/canvas-lifecycle';
import { currentExecution, isFinalExecutionResult, unsentRefreshable } from '../domain/execution-result';
import { projectLiveExecutionResult } from '../domain/execution-receipt';
import { STEPS_COMPLETED, workflowPaused } from '../domain/workflow-progress';
import { executionConfirmation, executionEffect } from '../domain/execution-confirmation';
import { OWNER_ACTIVE_RUN_PHASES, REPORTED_RUN_OUTCOMES, runConfirmation, runOutcome, sentAny, type RunOutcome } from '../domain/run-confirmation';
import { JUPITER_PERPS_FINAL_STATUSES, jupiterPerpsConfirmation, jupiterPerpsPositionsPrompt } from '../domain/jupiter-perps-lifecycle';
import type { RunView } from '../workflow-runs/service';
import { requotedMessage, simulationError } from '../domain/simulation-presentation';
import { translate } from '../i18n/locale';
import type { ExecutionControls } from './execution-controls';
import { conversationStorage, forgetConversations, historical, pruneConversations, readConversation, writeConversation } from '../domain/conversation-persistence';
import { conversationCopy } from '../domain/conversation-copy';
import { emptyPreparedWorkflow, emptyWorkflow, isPreparedWorkflow } from '../domain/initial-workflow';
import { aboutCurrentWorkflow, addsOperation, asksForOperation, extendsCurrentWorkflow } from '../domain/workflow-renewal';
import { GUARDIAN_RECALL, preparedNotes, preparedTitle, WAITING_BUTTON, waitingLines, type GuardianMemory } from '../domain/guardian-chat';
import type { AllocationAsk } from '../domain/allocation-ask';
import { readAllocationLink } from '../domain/allocation-link';
import { keptCards, type GuardianCard, type GuardianCardRecord, type GuardianThen } from '../domain/guardian-card';
import type { PreparedWorkflowView } from '../automations/views';
import { shortAddress } from '../domain/wallet-portfolio';
import { chatContext, chatPayees, isRoutineNote, type SendingWallets } from '../domain/chat-context';
import { randomBase32, clarificationShape, perpsContextShape, type PerpsPositionReference, type SavedClarification, type SavedPerpsContext } from '../domain/conversation-history';
import { AUTOMATION_DISMISSED, automationZoneNote, CHAT_CARDS_MAX, CHAT_NAMED_MAX, createdAgain, isZoneNote, openAccountRecords, openAutomationCalls, openAutomationCard, openAutomationCards, openGuardianCards, type AutomationCallRecord, type AutomationCardRecord, type ChatContent, type ChatMessage, type Rendering } from '../domain/chat-message';
import { exactAmount } from '../domain/node-declaration';
import { detectLanguage, languageRequest, replyLanguage, restoredConversationLanguage, type ConversationLanguageState } from '../domain/conversation-language';
import { assistantSimulation } from '../domain/assistant-facts';
import { answerReadOnly, readOnlyQuestion } from '../domain/assistant-answers';
import { planCosts } from './plan-costs';
import { termAnswer, termQuestion } from '../domain/operation-terms';
import { answerConcept, conceptQuestion } from '../domain/intelligence/concepts';
import { holdsAmount } from '../domain/intelligence/operational-state';
import { learningCopy } from '../domain/copilot-learning-copy';
import { workflowSteps } from '../domain/workflow-steps';
import { aboutNextRequest, bindingIssue, callsOff, classifyAnswer, continuationReason, conversationExecution, executionQuestion, executionStatusAnswer, reviewExpired, conversationPhase, conversationReview, describeChatChange, executionContinuation, lifecycleRequest, lostSteps,
  QUOTE_MOVED, reviewBinding, reviewChanges, type ConversationLanguage, type ConversationReview, type LifecycleView, type PendingQuestion, type ReviewBinding } from '../domain/conversation-lifecycle';
import { chatChangeDependents, chatChangedSteps, chatChangeMarks } from '../domain/conversation-lifecycle';
import { batchChangeView, batchChatChange } from '../domain/batch-payment-chat';
import { ecosystemOfAddress, matchSavedRecipients, type SavedRecipient } from '../domain/saved-recipients';
import { workflowSequence } from '../domain/workflow-sequence';
import { lintWorkflow } from '@defi-workflow-engine/reference-linter';
import { highlightCanvasSteps } from '../components/editor-overview-panel';
/** BUILD-FLOFI-LIQUIDITY-RELIABILITY-GLOBAL-PRECISION-001: a delivered amount in a chat message, at six significant digits (the record stays exact). */
const shownAmount = (value: string, language: string) => displayAmountText(value, { language: language === 'PT' ? 'PT' : 'EN' })?.text ?? value;

/**
 * BUILD-FLOFI-CONVERSATIONAL-001: the FloFi chat's state, owned by the workspace shell (above the stage switch) so navigating Build, Simulate and
 * Execute never discards the conversation or its open question. The execution status the chat shows after a reload comes from the existing
 * durable records.
 *
 * HOTFIX-P1-FLIGHT-ACCESS-AND-CHAT-RECOVERY-001 (production 2026-11-16): the Editor's conversation belongs to the signed-in FloFi account and the
 * workflow (`persist`): a different connected wallet (an EVM wallet → the Solana session of a Jupiter swap) no longer replaces it with the welcome
 * message. Another workflow (reopened, restored or New workflow) opens its own conversation — never the previous one's messages, open question
 * or late answers — and this tab keeps each one through a reload as read-only history (`domain/conversation-persistence.ts`).
 *
 * Authoring: an explicit, valid request is committed to the canonical workflow at once (`commitChatCommand`: editor validation, base revision,
 * test-network refusal, undoable history), and FloFi confirms what the stored workflow now holds. A change that would drop a step the owner did
 * not name stays the existing Canvas proposal. Lifecycle: "Review workflow" runs the selected runtime's existing simulation; FloFi presents that
 * Review, asks "Do you confirm this workflow?", then separately "Would you like to execute this workflow now?". Only an explicit yes to that
 * question, while the confirmation still binds the same workflow revision, Review authority, Manifest, wallet, network and unexpired quote,
 * invokes the existing Authorize-in-wallet control; the wallet's own confirmation stays mandatory and FloFi never signs. Progress, results and
 * recovery are read from the durable execution record; recovery is observation-only. In an approval context (`direct` false) the chat keeps
 * its previous proposal behaviour and has no lifecycle controls.
 */
// P0 hotfix (locale contract): the message shape and its current-language rendering live in `domain/chat-message.ts` (no client state there).
export type { ChatContent, ChatMessage } from '../domain/chat-message';
export { shownMessage } from '../domain/chat-message';
type Copy = ReturnType<typeof conversationCopy>;
export type ConversationBridge = LifecycleView & {
  /** P05: the connected wallet of each ecosystem, for the one line that says which one sends. */ readonly sending?: SendingWallets;
  /**
   * P0 approved UX (board 07): the blocker the Simulate panel shows now (its title, sentence and the server's numbers when it has them). While it is
   * set, a vague request ("explain", "why?", "não entendi", "me explique melhor") is answered with it — never "there is no pending proposal".
   */
  readonly blocker?: ActiveBlocker | null;
  /** P0 approved UX (board 08): this workflow is executing (or its wallet is being asked); the chat changes nothing in it until that ends. */
  readonly editingPaused?: boolean;
  /** The selected runtime's existing simulation entry (the Canvas CTA's), and why no simulation can start now (null: it can). */
  readonly simulate: () => void | Promise<void>; readonly simulationBlocked: string | null;
  /** P0 hotfix (locale contract): the same reason rendered in a given language, so FloFi's message follows the interface language. */
  readonly simulationBlockedIn?: ((language: ConversationLanguage) => string | null) | undefined;
  /**
   * BUILD-FLOFI-PRODUCT-FIX-010 (P12): set while this workflow is simulated and authorized as a whole (one run for every step, or one card run as a run).
   * The chat then starts the same read-only simulation as the Canvas's "Simulate workflow" (`start`; null: it cannot start now, `simulationBlocked` says
   * why), says its result, and `open` shows the authorization stage. It never authorizes: that is the owner's own click there.
   */
  readonly wholeReview?: { readonly state: 'NONE' | 'RUNNING' | 'READY' | 'REFUSED'; readonly reason?: ((language: ConversationLanguage) => string) | undefined;
    readonly start: (() => void | Promise<void>) | null; readonly open: () => void } | null | undefined;
  readonly controls: ExecutionControls;
  readonly networkAction?: { readonly label: string; readonly labelIn?: (language: ConversationLanguage) => string; readonly network?: string; readonly disabled: boolean; request(): void } | undefined;
  readonly connectWallet: () => void; readonly startNewWorkflow?: (() => void) | undefined;
  /**
   * BUILD-FLOFI-PRODUCT-FIX-008 (P06): where the workflow shown stands for the conversation's NEXT independent operation. ENDED: its execution has a final
   * result and nothing of it is in flight. SETTLING: every request of it was sent and FloFi only observes the delivery. WALLET: its wallet is being asked, or
   * a request of it is on its way. OPEN: it waits for its owner (an approval landed, a step or a recovery is left). Null: nothing of it ran.
   */
  readonly standing?: 'ENDED' | 'SETTLING' | 'WALLET' | 'OPEN' | null | undefined;
  /** Keeps the plan shown in Saved plans, where it can be opened again; whether it was kept (never under another wallet than the one that ran it). */
  readonly keepWorkflow?: (() => Promise<boolean>) | undefined;
  /** Leaves the workflow shown for another one of this same conversation: clears what the shell holds about it. Cancels nothing. */
  readonly leaveWorkflow?: (() => void) | undefined;
  /** BUILD-FLOFI-JUPITER-PERPS-HACKATHON-001: the Jupiter Perps store (positions read, availability, the current run); absent where it is not mounted. */
  readonly perps?: Pick<JupiterPerpsStore, 'owner' | 'availabilityKnown' | 'available' | 'signing' | 'busy' | 'recovered' | 'record' | 'retired' | 'positions'> | null | undefined;
  /**
   * BUILD-FLOFI-BETA-REGRESSION-FIX-001 (FIX-07): this step's simulation may open a wallet request by itself (the universal bridge's SIWE
   * sign-in; the Router without a session), so FloFi never starts it on its own — the same invariant the shell's auto-continue keeps. The
   * owner's own answer (Review) starts it instead.
   */
  readonly manualSimulation?: boolean | undefined;
  /**
   * BUILD-FLOFI-SECURITY-0016-WALLET-RECOVERY-001: Simulate waits only because the account's wallets for a bridge's destination network are
   * still being read (`reason`: that exact blocked reason, `network`: the destination network's name). The chat says so once and continues by
   * itself when the read settles — never with a wallet request: a simulation that may ask for a sign-in waits for the owner's Review.
   */
  readonly destinationLoading?: { readonly network: string; readonly reason: string } | null | undefined;
  readonly destinationWalletAction?: { readonly label: string; run(): Promise<boolean>; readonly retry: (() => void) | null } | null | undefined;
  /**
   * BUILD-FLOFI-CHAT-E2E-FIX-002: amounts typed on Canvas cards and never applied (they block every simulation), and the existing card actions that
   * apply (`apply: true`) or discard one. The returned text is why an apply was refused (nothing changed), else null.
   */
  readonly pendingEdits?: readonly PendingEdit[] | undefined; readonly resolveEdit?: ((nodeId: string, apply: boolean) => string | null) | undefined;
  /** The wallet's current network label, and the last wallet network-switch error (a rejected or failed request). */
  /** P0 hotfix (locale contract): that error as a catalog message and its values, so FloFi's message renders it in either language. */
  readonly networkErrorNotice?: readonly [string, ...string[]] | null | undefined;
  readonly walletNetwork?: string | null | undefined; readonly networkError?: string | null | undefined;
  /** True while a runtime this workflow needs has not answered whether it is available here (unknown, not "unavailable"). */
  readonly runtimeChecking?: boolean | undefined;
  /** BUILD-FLOFI-CHAT-E2E-DASHBOARD-UX-001: executed actions of this workflow still in it, and how many the runtime skips as completed steps. */
  readonly executedActions?: { readonly executed: number; readonly carried: number } | undefined;
  /** Any sign of this workflow's own that part of it ran, or may have (a step whose result is not known, one still being checked). */ readonly mayHaveRun?: boolean | undefined;
  /**
   * Whether this completed workflow can continue as further steps (a finished sequence, or one action whose runtime runs steps): an added action
   * is then its own next step. Otherwise (a composition, a runtime that runs the workflow as a whole) any change is reviewed as a whole again.
   */
  readonly continuable?: boolean | undefined;
  /**
   * BUILD-FLOFI-V2-CHAT-EXECUTION-UX-004: this workflow's own whole-workflow run (the Execute stage's "Workflow progress"), its run panel's phase
   * and last action error, and the run's wallet. The chat confirms the run's outcome once, from the run's record (`domain/run-confirmation.ts`).
   */
  readonly workflowRun?: { readonly run: RunView | null; readonly phase: string; readonly error: string | null; readonly owner: string | null } | null | undefined;
  /** BUILD-FLOFI-AI-ORCHESTRATION-001: the person's contacts, wallets, saved plans and preferences as the chat may read and change them (`state/copilot-account.ts`). Absent where there is no account to act on. */
  readonly account?: import('./copilot-account').CopilotAccount | undefined;
};
/**
 * BUILD-FLOFI-AI-ORCHESTRATION-001: what a message sent to the chat is. `pressed`: FloFi's own words, from one of its buttons, never a sentence to interpret. `from`: the message whose button it was.
 * `balance`: the figure of a balance button, which says what the person holds and is told to no model. A typed message says none of it.
 */
export type SendOptions = { readonly pressed?: boolean; readonly balance?: boolean; readonly from?: number };
type Sent = SendOptions & { /** Exactly an option FloFi offers now, whoever wrote it. */ readonly offered: boolean; /** A typed yes or no would answer FloFi's own open question: it is the last thing said. */ readonly underQuestion: boolean;
  /** FloFi's guided flow asked for one value, and that question is the last thing said. */ readonly underSlot: boolean };
const TYPED: Sent = Object.freeze({ offered: false, underQuestion: false, underSlot: false });
/** The cards of an agent conversation. Each stays by the message that brought it until its button did something, its owner closed it, or a newer one took its place. */
type AgentCards = { readonly proposals: readonly AutomationCardRecord[]; readonly calls: readonly AutomationCallRecord[]; readonly account: readonly AccountCardRecord[] };
const NO_CARDS: AgentCards = Object.freeze({ proposals: [], calls: [], account: [] });
/** What a report of a saved automation says that ends its card: what the button did is done, and drawing the call again would do it once more on the new value. */
const SETTLED: ReadonlySet<string> = new Set([AUTOMATION_RECALL.CHANGE, AUTOMATION_RECALL.PAUSE, AUTOMATION_RECALL.RESUME, AUTOMATION_RECALL.ARCHIVE, AUTOMATION_RECALL.CREATED]);
/** The answers about the account after which nothing was done yet, or nothing will be: what follows in the same message may have needed it. */
const ACCOUNT_OPEN: ReadonlySet<string> = new Set([ACCOUNT_RECALL.EXISTS, ACCOUNT_RECALL.REPEAT, ACCOUNT_RECALL.NOTHING, ACCOUNT_RECALL.CARD, ACCOUNT_RECALL.CHOICE, ACCOUNT_RECALL.ASKED, ACCOUNT_RECALL.REFUSED, ACCOUNT_RECALL.FAILED, ACCOUNT_RECALL.UNKNOWN]);
/** FloFi's words over the card of a saved automation. The card has read nothing yet when they are said, so they claim nothing: it may find no change to make, or nothing that waits. */
const CALL_TEXT: Readonly<Record<'CHANGE' | 'REPLACE' | 'PENDING' | 'PERFORMANCE', Readonly<Record<ConversationLanguage, string>>>> = { CHANGE: { EN: 'The change you asked for:', PT: 'A mudança que você pediu:' },
  REPLACE: { EN: 'You already created it. The change you asked for:', PT: 'Você já criou essa automação. A mudança que você pediu:' }, PENDING: { EN: 'What is waiting for you:', PT: 'O que está esperando por você:' }, PERFORMANCE: { EN: 'What FloFi can measure of your strategies:', PT: 'O que o FloFi consegue medir das suas estratégias:' } };
/** How long the server is waited for when a proposal whose Create answer was lost is looked for, and what a model may read when it could not be asked. */
const SENT_WAIT_MS = 5_000, SENT_UNREAD = 'Flofi could not ask whether an automation the user pressed Create on was saved, and said that it may be. Its proposal stays on screen as it was: nothing took its place and it was not dismissed.';
const callText = (op: Exclude<AutomationCall['op'], 'PROPOSE'> | 'REPLACE', language: ConversationLanguage): string => op === 'CHANGE' || op === 'REPLACE' || op === 'PENDING' || op === 'PERFORMANCE' ? CALL_TEXT[op][language] : ASSIST_COPY[language].manage[op === 'HISTORY' ? 'WHY_NOT_RUN' : op];
/**
 * What the history a model reads keeps of what FloFi says by itself. FloFi's fixed sentences hold no value, so they are kept as they are; one with a figure, a network, a wallet or a name in it is
 * kept as the fact that it was said. In English, like every line of that history.
 */
const FIXED: ReadonlySet<string> = new Set(Object.values(conversationCopy('EN')).filter((value): value is string => typeof value === 'string'));
const OWN_LINE = { CHANGED: 'Flofi made the change on the plan of the page, as the user asked. The plan is in the context.', OTHER: 'Flofi told the user something about the plan or its run that is not repeated here.', COSTS: 'Flofi showed the user what this would cost, from the simulation on the page.',
  BLOCKER: 'Flofi showed the user what keeps the plan from going on.', DISMISSED: 'The user dismissed an automation Flofi proposed. It was not created.', ZONED: 'The user put the hours of a proposed automation on another time zone.', PRESSED: 'Flofi did what the button the user pressed does.', OFFER: 'Flofi offered to save the address under a name. The user may do it with a button.' } as const;
/** What became of a proposal, and of which: with two on screen, "it was created" says nothing. Its own line says it (`proposalRecall`), so nothing FloFi read is in it. */
const ofProposal = (line: string, input: AutomationInput): string => { const said = proposalRecall(input); return `${line} It was:${said.slice(said.indexOf(':') + 1)}`.slice(0, PORTFOLIO_RECALL_MAX); };
const ownLine = ({ text, question }: ChatContent): string => [FIXED.has(text) ? `Flofi said: ${text}` : OWN_LINE.OTHER, ...question && FIXED.has(question) ? [question] : []].join(' ');
/** The labels of FloFi's own steps, which it also tells people to say ("review workflow"). Exactly one of them is the button, typed. */
const STEP_LABELS: ReadonlySet<string> = new Set((['EN', 'PT'] as const).flatMap(language => { const c = conversationCopy(language); return [c.review, c.addAnother, c.addRecipient, c.modify, c.undo, c.checkStatus].map(label => label.toLowerCase()); }));
/** A guided flow asked for by the model: its turn in closed values, in place of the reading of a sentence (`domain/guided-flows.ts`), and the numbers that were read from words. */
type Typed<Decide> = { readonly decide: Decide; readonly readings: () => readonly string[]; /** Told the turn as it ends, before anything is said of it. */ readonly ends: (turn: { readonly kind: string; readonly open?: unknown }) => void };
export type PendingEdit = { readonly nodeId: string; readonly step: number; readonly action: string; readonly value: string; readonly draft?: string | undefined;
  /** KAN-130: a card that is not a step yet, not an edit of one: it can be completed, never discarded as if it were an edit. `empty`: it has no amount. */ readonly setup?: true; readonly empty?: boolean };
/** P06: the standing of the workflow a new independent one replaced (said once, with where to find it). */
type Apart = 'ENDED' | 'SETTLING' | 'OPEN';
type Question = { readonly open: PendingQuestion; readonly language: ConversationLanguage };
type Workflow = LifecycleView['workflow'];
type Commit = { /** Whether any of it had run, or may have, when the change was made: once its steps are gone the page no longer holds that evidence. */ readonly ran?: boolean; readonly before: Workflow; readonly expected: Workflow; readonly role: 'flofi' | 'ai'; readonly language: ConversationLanguage; readonly notes: readonly string[]; readonly reviewed: boolean;
  /** What a position operation does (it may leave the IR as it is): said instead of the step diff. */ readonly summary?: string | undefined;
  /** P06: the change started its own workflow beside one with this standing. */ readonly apart?: Apart | undefined;
  /** The Batch Payment the commit adds (its lines are written in each language the message is shown in). */ readonly batch?: CommitBatch | undefined;
  /** BUILD-FLOFI-JUPITER-PERPS-HACKATHON-001: a perps step's own confirmation (a perps workflow takes no other action, so none is offered). */
  readonly confirmation?: Readonly<Record<ConversationLanguage, string>> | undefined; readonly prepared?: PreparedCommit | undefined };
/**
 * BUILD-FLOFI-POSITION-GUARDIAN-001 (P09): a workflow the server built for a Guardian or a position. It is always a workflow of its own, said as the steps and figures it was built from, and never one
 * more step of the workflow on the Canvas. `wallet`: the one it is for, when it is not on this page. `memory`: what opens the second half of a rebalance.
 */
type PreparedCommit = { readonly view: PreparedWorkflowView; readonly wallet: string | null; readonly memory: GuardianMemory | null };
/** The Copilot's interpretation without its proposal instruction ("…nothing changes until you apply it"): the chat commits instead. */
const APPLY_INSTRUCTION = /\s*(?:Review (?:the proposal |it )?below: nothing changes until you apply it\.|Apply the proposal, then Simulate, Review and sign in your wallet\.|Revise (?:a proposta )?abaixo: nada muda até você aplicá-la\.|Aplique a proposta e depois simule, revise e assine na sua carteira\.)\s*$/;
const short = (value: string) => value.length > 14 ? `${value.slice(0, 6)}…${value.slice(-4)}` : value;
/** Chat review L1: the Batch Payment a commit adds, and how many of the commit's notes come before its payment lines. */
type CommitBatch = { readonly input: Extract<Command, { type: 'ADD_BATCH_PAYMENT' }>['input']; readonly at: number };
const batchOf = (command: Command, at: number): { readonly batch?: CommitBatch } => command.type === 'ADD_BATCH_PAYMENT' || command.type === 'SET_BATCH_PAYMENT'
  ? { batch: { input: command.input, at } } : {};
/**
 * P1-03: the earlier steps each step of a sequence spends the delivery of (by node), so an edit can name the steps whose amount it changes. Empty when
 * the workflow is not a sequence (or cannot be read as one).
 */
function sequenceFunding(workflow: Workflow, context: LifecycleView['context']): ReadonlyMap<string, readonly string[]> {
  try {
    const sequence = workflowSequence(workflow, candidate => lintWorkflow(candidate, context));
    return new Map(sequence?.steps.map(step => [step.nodeId, step.funding.map(funding => sequence.steps[funding.fundedBy]?.nodeId ?? '')]) ?? []);
  } catch { return new Map(); }
}
/**
 * A commit's notes in `language`. Chat review L1 / C4: a Batch Payment's payment lines and all-or-nothing rule are written in the language the message
 * is shown in (built per language, never reused from the commit's language); every other note is as given. Nothing else has them.
 */
const commitNotes = (commit: { readonly notes: readonly string[]; readonly batch?: CommitBatch | undefined; readonly prepared?: PreparedCommit | undefined }, language: ConversationLanguage): readonly string[] =>
  commit.prepared ? [...commit.prepared.wallet ? [translate(language, 'It is for your wallet {0}. Connect it to simulate and sign.', shortAddress(commit.prepared.wallet))] : [], ...preparedNotes(commit.prepared.view, language)] : commit.batch ? [...commit.notes.slice(0, commit.batch.at), ...batchPaymentConfirmation(commit.batch.input, language), ...commit.notes.slice(commit.batch.at)] : commit.notes;
const actionable = (workflow: LifecycleView['workflow']) => composerActions(workflow).length > 0;
// V2 restores a conversation without a plan as a fresh draft under its original workflow identity.
const perpsRevision = (workflow: LifecycleView['workflow']) => workflow.nodes.some(node => !node.actionType.startsWith('mock-')) ? workflow.revision : 0;
/** BUILD-FLOFI-E2E-RELIABILITY-001: the public swap run behind the view (its quote binds the owner on owner-bound networks), else null. */
type PublicRunFacts = { readonly quote?: { readonly ownerReview?: unknown } | null; readonly attempts?: readonly { readonly account?: string }[] } | null;
const publicRun = (view: Pick<LifecycleView, 'source'>): PublicRunFacts => view.source.kind === 'public' ? (view.source.state as { run?: PublicRunFacts }).run ?? null : null;
/**
 * Owner-bound networks (Arbitrum One, Ethereum): the swap after an approval is a new owner transaction with its own fresh Review. MASTER-003 P06: not while the
 * Review accepted for that approval bound this exact swap too (`acceptedForSwap`): it then continues with one question, as on every other network.
 */
const ownerBoundRun = (view: Pick<LifecycleView, 'source'>) => Boolean(publicRun(view)?.quote?.ownerReview) && !acceptedForSwap(view);
const acceptedForSwap = (view: Pick<LifecycleView, 'source'>) => view.source.kind === 'public' && reviewContinuesToSwap(view.source.state.run);
/** The wallet whose request of the public run already landed, when it is not the connected one (one run, one wallet). */
function otherRunWallet(view: Pick<LifecycleView, 'source' | 'wallet'>): string | null {
  const account = publicRun(view)?.attempts?.find(attempt => typeof attempt.account === 'string')?.account ?? null;
  return account && view.wallet.account && account.toLowerCase() !== view.wallet.account.toLowerCase() ? account : null;
}

const EDITING_PAUSED = 'Editing is paused while this workflow executes. You can change it once the run finishes or is ended.';
/** The answer buttons FloFi offers for an open question (re-offered when an answer is unclear or an explanation interrupts it). */
function questionOptions(kind: Question['open']['kind'], c: ReturnType<typeof conversationCopy>): string[] {
  return kind === 'RESOLVE_EDIT' || kind === 'RESOLVE_PROPOSAL' ? [c.applyEdit, c.discardEdit] : kind === 'CONFIRM_WORKFLOW' ? [c.confirmYes, c.confirmNo]
    : kind === 'CONFIRM_EXECUTION' ? [c.executeYes, c.executeNo] : kind === 'CONFIRM_CONTINUE_REVIEW' ? [c.continueAccept, c.executeNo] : [c.continueYes, c.executeNo];
}
/** The runtime's in-place re-quote, when its state carries one (Router and universal bridges: BUILD-FLOFI-MAINNET-EXEC-002). */
function requotedOf(state: unknown): { readonly code: string; readonly runId?: string } | null {
  const value = state && typeof state === 'object' ? (state as { readonly requoted?: unknown }).requoted : null;
  return value && typeof value === 'object' && typeof (value as { code?: unknown }).code === 'string' ? value as { readonly code: string; readonly runId?: string } : null;
}

type CommitMeta = { exact: boolean; role: 'flofi' | 'ai'; language: ConversationLanguage; notes: readonly string[]; summary?: string;
  readonly batch?: CommitBatch; readonly confirmation?: Readonly<Record<ConversationLanguage, string>>; readonly prepared?: PreparedCommit };
type DraftedRequest = { readonly command: Command | null; readonly drafts: readonly CanvasSetupDraft[]; readonly text: string; readonly notes: readonly string[]; readonly language: ConversationLanguage; readonly recall?: string };
/** P06: a request kept beside an unfinished workflow, exactly as FloFi read it. */
type HeldRequest = { readonly command: Command; readonly meta: CommitMeta } | DraftedRequest;

/** BUILD-FLOFI-DEFI-INTELLIGENCE-001: what is kept with an answer about the person's funds: what a model may read of it when the conversation is read back, and what the next question may be about. */
const privateNotesOf = (reply: CopilotReply): Pick<ChatMessage, 'recall' | 'portfolio' | 'yields' | 'backtests' | 'guardians'> => ({ ...reply.recall ? { recall: reply.recall } : {}, ...reply.portfolio ? { portfolio: reply.portfolio } : {}, ...reply.yields ? { yields: reply.yields } : {}, ...reply.backtests ? { backtests: reply.backtests } : {}, ...reply.guardians ? { guardians: reply.guardians } : {} });
export function useFlofiConversation({ owner, epoch, bridge, direct, interfaceLanguage, persist = false, accountScope = null, conversation = null, selectedWallet }: {
  owner: WorkflowOwner | null; epoch: number; bridge: ConversationBridge; direct: boolean; interfaceLanguage: ConversationLanguage;
  /** HOTFIX-P1-CHAT-RECOVERY: the product Editor (/app) keeps the signed-in account's conversation per workflow in this tab. */
  persist?: boolean;
  /** The opaque scope of the signed-in FloFi account the server verified for this page (`server/conversation-scope.ts`); null: none. */
  accountScope?: string | null;
  conversation?: ConversationIdentity | null;
  selectedWallet?: 'evm' | 'solana' | null;
}) {
  const workflow = useWorkflow();
  const { state, context, propose, dismissProposal, commitChatCommand, undoChatCommit } = workflow;
  const wallet = useBuild009Wallet();
  // BUILD-FLOFI-EXECUTION-PERFORMANCE-001: the chat's confirmation checks the FloFi wallet (Privy) can sign in this page, as the Canvas Authorize does.
  const privy = useFloFiPrivy(), privyRef = useRef(privy);
  privyRef.current = privy;
  /**
   * Why the person's FloFi wallet (Privy) cannot sign in this page yet, or null when it can (or another wallet signs). The chat checks it before
   * the first request and before a continuation, as the Canvas checks before Authorize and Continue.
   */
  const floFiWalletRefusal = (account: unknown, language: ConversationLanguage, continuing: boolean): string | null => {
    if (typeof account !== 'string' || !usesFloFiWallet(account)) return null;
    const ecosystem = /^0x/i.test(account) ? 'evm' as const : 'solana' as const;
    if (privyRef.current?.canSign(ecosystem, account)) return null;
    const issue = floFiPrivyWalletIssue(privyRef.current, ecosystem, account), c = conversationCopy(language);
    if (issue === 'FLOFI_WALLET_NOT_READY') return continuing ? c.walletNotReadyToContinue : c.walletNotReady;
    return translate(language, floFiWalletMessage(issue) ?? issue);
  };
  // The account scope the server verified for this page. Once known it is kept for the page (a re-render that could not verify the session
  // never switches the conversation away); another account's scope opens that account's conversations. Sign-out leaves the page.
  const knownScope = useRef(accountScope);
  if (accountScope !== null) knownScope.current = accountScope;
  const scope = knownScope.current;
  // BUILD-FLOFI-PRODUCT-RELIABILITY-REVENUE-001 (A05): the Copilot reads the same simulation the chat's Review shows (this view), never its own guess.
  const copilot = useCopilotInterpreter({ direct, interfaceLanguage, lifecycle: bridge, account: { scope, bitcoin: async () => {
    // BUILD-FLOFI-DEFI-INTELLIGENCE-001: the Bitcoin address this account proved (UniSat's, else its own), only for a question about the person's funds. One is read; others are counted.
    const active = privyRef.current, session = active?.ready && active.authenticated ? await active.getAccessToken?.().catch(() => null) ?? null : null;
    const listed = await bitcoinWalletList(session, knownScope.current ?? undefined);
    if (!listed.ok) return null;
    return { ...bitcoinToRead(listed.value), session };
  } } });
  // BUILD-FLOFI-BRIDGE-LIVE-FIX-003: the FloFi Assistant's short welcome (the panel shows the Copilot mode's own variant when one is configured).
  const intro = (): ChatMessage => ({ id: 0, role: 'system', text: direct ? FLOFI_WELCOME_COMMANDS : 'Review each proposed change before applying it.' });
  /**
   * HOTFIX-P1-CHAT-RECOVERY: the conversation shown and the conversation it is (`key`: account scope and workflow; null until the first is
   * opened). Messages are only ever appended to the conversation that is still open, so a late answer never lands in another one.
   */
  const [thread, setThread] = useState<{ readonly key: string | null; readonly messages: ChatMessage[] }>(() => ({ key: null, messages: [intro()] }));
  const messages = thread.messages;
  /** BUILD-BITCOIN-WALLET-003: the messages as last rendered, for a turn that asks whether this conversation just showed a Bitcoin transfer card. */
  const shownMessages = useRef(messages); shownMessages.current = messages;
  const [input, setInput] = useState('');
  const [automationCard, setAutomation] = useState<ChatMessage['automationCard'] | null>(null);
  const automation: AutomationInput | null = automationCard?.input ?? null;
  /** BUILD-FLOFI-UNIFIED-COPILOT-001: an automation-management request the chat shows as the owner's own automations (read, then confirm). */
  const [manage, setManage] = useState<NonNullable<CopilotReply['manage']> | null>(null);
  /** BUILD-FLOFI-POSITION-GUARDIAN-001 (P09): the Guardian cards on screen, each with the id its creation is asked under. The next message closes them, unless it is about them. */
  const [guardianCards, setCards] = useState<readonly GuardianCardRecord[]>([]), cardsNow = useRef(guardianCards);
  const setGuardianCards = (records: readonly GuardianCardRecord[]) => { cardsNow.current = records; setCards(records); };
  /** BUILD-FLOFI-AI-ORCHESTRATION-001: the other cards of an agent conversation, and the ids of the ones this turn brought (they answer one message together, so none of them closes another). */
  const [agentCards, setAgentCardsState] = useState<AgentCards>(NO_CARDS), agentCardsNow = useRef(agentCards), broughtNow = useRef<ReadonlySet<string>>(new Set());
  const setAgentCards = (change: Partial<AgentCards>) => { agentCardsNow.current = { ...agentCardsNow.current, ...change }; setAgentCardsState(agentCardsNow.current); };
  /** What "the 2nd" and "that one" mean among the person's saved automations. Of this page alone, and never sent. */
  const [ruleMemory, setRuleMemory] = useState<RuleMemory>(NO_RULES), memoryNow = useRef(ruleMemory);
  memoryNow.current = ruleMemory;
  /** The messages of the last turn that answered several things: the buttons of each of them can still be pressed, until anything else is said. */
  const [turnShown, setTurnShown] = useState<{ readonly from: number; readonly to: number } | null>(null);
  /** The person's message that nothing kept in the history a model reads yet: the first thing FloFi says by itself about it keeps both. */
  const unkept = useRef('');
  /** What a guided flow that goes on with a bare value asks for next, or why it cannot go on, as the history says it: the same line as when a model started it (`guidedAsk`). */
  const flowLine = useRef<string | null>(null);
  /** The line that history keeps of what is being said now, when who asked for it keeps it (null: each thing said keeps its own). */
  const keptBy = useRef<string | null>(null);
  /** The message that asked the open confirmation again after a model's own words or a card with a button: a typed "yes" may answer those, so only its own button confirms (`sentNow`). */
  const buttonOnly = useRef<number | null>(null);
  /** The message each card is drawn after. One that is not kept with its message (a choice) is known here alone. */
  const placed = useRef(new Map<string, number>());
  /** The session whose message has an account step under way, which may open another plan (`endFollowUps`). */
  const answering = useRef<number | null>(null);
  /** The model's own words, or a card with a button of its own ("Remove Ana?"), were shown in this turn: a "yes" typed after them may answer them. */
  const otherwiseAsked = useRef(false);
  /** What the person wrote for the guided flow that waits for a value, so the next message completes it. */
  const guidedWords = useRef<{ readonly flow: string; readonly words: readonly string[]; /** What it asked for, until something else is said (`GuidedEnvironment.answers`). */ readonly asked?: string | undefined } | null>(null);
  /** P09: the workflow that holds the exit of a rebalance: when it is over, the second half is offered. */
  const exitWorkflow = useRef<string | null>(null);
  // UX-001: an exact Send waiting for its destination ("Which wallet should I send it to?").
  const [destination, setDestination] = useState<{ request: string; network: string } | null>(null);
  // BTC-NATIVE-001: a Buy Bitcoin request waiting for exactly one field (asset, source network, amount or Bitcoin address).
  const pendingBudget = useRef<ReturnType<typeof purchaseBudget>>(null);
  const buyBitcoin = useRef<{ open: BuyBitcoinOpen; awaiting: AwaitingAmount | null; connected?: readonly { label: string; address: string }[] } | null>(null);
  // BUILD-BITCOIN-CROSSCHAIN-004-COMPLETION (P01): a Bitcoin-origin conversion waiting for one field (network, amount or receiving wallet), and the
  // message that asked it (answered only while that message is still FloFi's latest).
  const bitcoinBridgeAsk = useRef<{ readonly open: BitcoinBridgeOpen; readonly message: number } | null>(null);
  // BUILD-FLOFI-JUPITER-PERPS-HACKATHON-001: the open Jupiter Perps question (a missing field of an open, or which position to close).
  const perpsQuestion = useRef<PerpsQuestion | null>(null);
  // The position references this thread discussed, bound to its Solana wallet and workflow revision.
  const savedPerps = useRef<SavedPerpsContext | null>(null);
  const restoredPerpsQuestion = useRef<SavedClarification | null>(null);
  const perpsQuestionBinding = useRef<{ owner: string | null; workflowId: string; revision: number } | null>(null);
  const perpsRunThread = useRef<{ id: string; key: string; superseded?: boolean } | null>(null);
  const lastPerpsExecution = useRef<string | null>(null);
  const latestUserText = useRef<string | undefined>(undefined);
  /**
   * BUILD-FLOFI-CONVERSATION-HISTORY-001: the plan and wallet a restored destination or Buy Bitcoin question was asked against. Checked once, at
   * the next message: answered in another context, the restored slot is dropped and the message is read as a new request.
   */
  const restoredSlots = useRef<PlanBinding | null>(null);
  /**
   * BUILD-FLOFI-CONVERSATION-HISTORY-001: the message that asked the open authoring question (the Copilot's, a Send's destination, Buy Bitcoin's).
   * Only that message, still the last one, is kept with the question: never a later confirmation, Review or lifecycle message.
   */
  const slotQuestion = useRef<number | null>(null);
  /** Marks the message just appended (if it was) as the open authoring question's. */
  const markAsked = (before: number) => { if (ids.current > before) slotQuestion.current = ids.current - 1; };
  const [question, setQuestionState] = useState<Question | null>(null);
  const [sending, setSending] = useState(false);
  const [, setTick] = useState(0);
  const ids = useRef(1), session = useRef(0), lock = useRef(false);
  const questionRef = useRef<Question | null>(null);
  /** A09: the language this conversation is written in (the person's own words, or the language they explicitly chose), per conversation. */
  const spoken = useRef<ConversationLanguageState>(null);
  /** The language the messages of a conversation opened again are written in: what a model's conversation goes on in when nothing was asked of it. */
  const wroteIn = useRef<(() => ConversationLanguageState) | null>(null);
  const latest = useRef({ bridge, state, context, workflow, selectedWallet }); latest.current = { bridge, state, context, workflow, selectedWallet };
  const pendingCommit = useRef<Commit | null>(null), lastCommit = useRef<{ readonly before: Workflow; readonly expected: Workflow } | null>(null);
  /** BUILD-FLOFI-CHAT-E2E-DASHBOARD-UX-001: the workflow FloFi last reported a final completed result for, and whether it continues as steps. */
  const finished = useRef<{ readonly workflowId: string; readonly continuable: boolean } | null>(null);
  /** P06: the workflow the person asked to extend after it ended ("Add another action"); the request held while an unfinished one is shown; this turn's own words. */
  const extending = useRef<string | null>(null), held = useRef<(HeldRequest & { readonly text: string; readonly workflowId: string; readonly message: string | null; /** Asked for as a plan of its own beside one nobody started yet. */ readonly fresh?: boolean }) | null>(null);
  /** P06: the empty workflow the next independent operation is read against and authored on, the same one while its questions are answered. */
  const next = useRef<{ readonly after: string; readonly workflow: Workflow; asking: boolean } | null>(null);
  // "Add another action" continues the workflow until that one ends again: what is asked for after it ended is a new operation.
  useEffect(() => { if (bridge.standing === 'ENDED') extending.current = null; }, [bridge.standing]);
  const turnRef = useRef<{ readonly text: string; /** What is kept of it in place of its words, when they say something private. */ readonly words?: string; readonly separate: boolean; readonly base: Workflow; /** A model read this message, so nothing here does. */ readonly agent?: boolean;
    /** Where the person wants it, as the model read it (`CopilotReply.placement`). */ readonly placement?: 'NEW' | 'CONTINUE' | undefined; /** One more of a step there is, as the model read it (`CopilotReply.again`). */ readonly again?: true } | null>(null);
  /** The operation the chat added last, and the plan as it was then: the same one said again is not a second one (`commit`). */
  const added = useRef<{ readonly key: string; readonly workflowId: string; readonly revision: number } | null>(null);
  const reviewLock = useRef<{ scope: number; key: string | null; sawBusy: boolean; settled: boolean; language: ConversationLanguage; continuation?: boolean } | null>(null);
  /** P12: the whole-workflow simulation the chat started, until its end is said. `handed`: that path turned out not to run this workflow. */
  const wholeWatch = useRef<{ readonly scope: number; readonly language: ConversationLanguage; readonly key: string; settled: boolean; handed: boolean } | null>(null);
  /**
   * The execution the chat follows. `start` (BUILD-FLOFI-CHAT-E2E-FIX-002) exists only while the chat's own wallet request is starting: the runtime
   * error it saw then, and whether the authorize/request controls became active, so a start that ends without any execution record is reported.
   */
  const watch = useRef<{ scope: number; language: ConversationLanguage; phase: string | null; runKey: string | null; continued: string | null;
    /** `requoted`: the runtime's in-place re-quote at the start (BUILD-FLOFI-MAINNET-EXEC-002); a different one after it is this start's refusal. */
    start?: { error: string | null; /** The error of an earlier start is gone, so the same one again is this start's own. */ cleared?: boolean; active: boolean; idle: number; requoted?: unknown } | undefined;
    /**
     * BUILD-FLOFI-E2E-RELIABILITY-001: the next wallet request of a run that already has a confirmed one (a continuation), while it starts. A start
     * that ends without a new wallet request is reported with its reason (before, the chat stayed silent and repeated "0 of 1 actions completed").
     */
    continuing?: { error: string | null; cleared: boolean; active: boolean; idle: number; fingerprint: string; requoted?: unknown } | undefined;
    /** The continuation (run and record fingerprint) whose fresh Review FloFi already prepared, so it is never re-offered in a loop. */
    requoted?: string | null | undefined;
    /** Review round 3: the runtime's in-place re-quote this follow-up already accounted for (present when it began, or already presented). */
    inPlace?: unknown; /** Said that a bridge before the step still settles. */ bridgeSettles?: true;
    /**
     * ADR-0010 (review CH1): the live run this follow-up last saw, before anything of it was submitted (every request still in the wallet), with
     * the runtime error then. A 0x Gasless swap's run is visible while the owner signs (its attempt is recorded first), so the start tracker is
     * gone by then; if the attempt is then abandoned (the server re-quoted at submit, the signatures never came back), the run vanishes from the
     * lifecycle again and the new error is this start's refusal.
     */
    unsent?: { readonly runKey: string | null; readonly error: string | null } | undefined;
    /**
     * Whether FloFi may prepare the next request's fresh Review by itself: only for a continuation the owner started in this conversation
     * (Execute or Continue). A run restored after a reload stays observation-only until the owner asks (“Review workflow”).
     */
    auto?: boolean | undefined } | null>(null);
  const restored = useRef<string | null>(null);
  /**
   * BUILD-FLOFI-V2-CHAT-EXECUTION-UX-004: the whole-workflow runs this page saw (their last outcome), the outcomes already said, and whether an
   * owner action in this tab is under way with no run yet (its run is then followed from its first view). A run first seen already final (e.g.
   * restored after a reload) is never announced; each outcome of a run is said at most once (polling, re-renders and reconnections repeat none).
   */
  const runWatch = useRef<{ armed: boolean; seen: Map<string, RunOutcome>; said: Set<string> }>({ armed: false, seen: new Map(), said: new Set() });
  // BUILD-FLOFI-CHAT-E2E-FIX-002: a Review the chat continues by itself once what blocked it is resolved (the wallet's network switched, an edit
  // applied or discarded), and the sequence step whose completion hands over to the next step's own Review.
  // BUILD-FLOFI-SECURITY-0016-WALLET-RECOVERY-001: `WALLETS` waits for the destination's wallets to be read, for exactly the workflow revision,
  // wallet and network it was asked about (`context`); any change, a new message or another conversation drops it.
  const resume = useRef<{ scope: number; language: ConversationLanguage; until: 'NETWORK' | 'EDIT' | 'READY' | 'WALLETS'; error: string | null; /** EDIT: the card whose answer is being applied. */ readonly nodeId?: string;
    context?: { readonly workflowId: string; readonly revision: number; readonly account: string | null; readonly chain: string | null; readonly network: string } } | null>(null);
  const handover = useRef<{ scope: number; language: ConversationLanguage; from: number; waiting: boolean } | null>(null);
  /**
   * BUILD-FLOFI-BRIDGE-LIVE-FIX-003: the last Review the chat presented (to name what a fresh quote changed) and an open re-quote — after the
   * execution boundary refused a changed quote, or the owner asked for a fresh one — whose next Review lists its changes before any confirmation.
   */
  const lastReview = useRef<{ workflowId: string; revision: number; review: ConversationReview } | null>(null);
  const requote = useRef<{ scope: number } | null>(null);
  /** BUILD-FLOFI-E2E-RELIABILITY-001: continuations (run + next request) the owner declined in this conversation: never re-offered by FloFi itself. */
  const declined = useRef<Set<string>>(new Set());
  const setQuestion = (next: Question | null) => { questionRef.current = next; setQuestionState(next); };
  const threadKey = useRef<string | null>(null);
  const supersedePerpsFocus = () => {
    savedPerps.current = null;
    const run = perpsRunThread.current;
    if (run && run.key === threadKey.current) perpsRunThread.current = { ...run, superseded: true };
  };
  /**
   * BUILD-FLOFI-UX-AUTOMATION-001: the first message number written in this page for the thread shown (older ones are read-only history), the last
   * message appended to it (known at once, before the render that shows it), and a plan change seen while the person's own message was the last
   * one: FloFi's next message of that turn carries the mark (`markPlan`).
   */
  const liveFrom = useRef(1), planDeferred = useRef<string | null>(null);
  const tail = useRef<{ readonly key: string | null; readonly id: number; readonly role: ChatMessage['role']; readonly plan: boolean } | null>(null);
  /** The contacts of the account as the last message was written. */
  const contactsThen = useRef<readonly SavedRecipient[]>([]);
  /**
   * BUILD-FLOFI-AI-ORCHESTRATION-001: the contacts a message names, kept with it (`ChatMessage.named`): the ones in words a model reads again later, and those of the words before it that were saved, renamed
   * or removed since, for a message is written once.
   */
  const naming = (message: Omit<ChatMessage, 'id'>): Pick<ChatMessage, 'named'> => {
    if (copilot.agentic?.() !== true) return {};
    const now = copilot.savedRecipients?.() ?? [], then = contactsThen.current, without = (list: readonly SavedRecipient[], other: readonly SavedRecipient[]) => now === then ? [] : list.filter(one => !other.some(contact => contact.id === one.id && contact.label === one.label));
    contactsThen.current = now;
    const read = message.recall !== undefined || message.role !== 'you' && message.role !== 'ai' ? [] : contactsNamed(message.text, now), changed = [...without(then, now), ...without(now, then)];
    const named = [...read, ...changed.length ? contactsNamed(shownMessages.current.map(({ text }) => text).join('\n'), changed) : []].slice(0, CHAT_NAMED_MAX);
    return named.length ? { named } : {};
  };
  const append = (scope: number, ...list: Omit<ChatMessage, 'id'>[]) => {
    if (scope !== session.current) return;
    // BUILD-FLOFI-AI-ORCHESTRATION-001: with a model reading, what FloFi says in another language than the page's says which, so the page translates nothing of it back, its buttons included.
    const inOwn = (message: Omit<ChatMessage, 'id'>): Pick<ChatMessage, 'language' | 'fixedLanguage'> => { const language = message.language ?? spoken.current?.language; return message.role !== 'you' && language && language !== interfaceLanguage && copilot.agentic?.() === true ? { language, fixedLanguage: true } : {}; };
    const key = threadKey.current, added = list.map(message => ({ ...message, ...inOwn(message), ...naming(message), id: ids.current++ }) as ChatMessage);
    // A plan change still waiting for FloFi's next message of its turn: that message is written with the mark; the person's next message ends the turn.
    const pending = planDeferred.current !== null && planDeferred.current === key;
    const marked = pending ? added.findIndex(message => message.role !== 'you') : -1, ended = pending ? added.findIndex(message => message.role === 'you') : -1;
    if (pending && (marked >= 0 || ended >= 0)) planDeferred.current = null;
    if (marked >= 0 && (ended < 0 || marked < ended)) added[marked] = { ...added[marked]!, plan: true };
    // A card stays by the message that brought it, or by the newest one that carries it on.
    for (const message of added) for (const { proposalId } of [...message.automationCards ?? [], ...message.automationCalls ?? [], ...message.accountCards ?? [], ...message.guardianCards ?? []]) placed.current.set(proposalId, message.id);
    const final = added.at(-1);
    if (final) tail.current = { key, id: final.id, role: final.role, plan: final.plan === true };
    setThread(old => old.key === key ? { key, messages: [...old.messages, ...added] } : old);
  };
  /**
   * BUILD-FLOFI-AI-ORCHESTRATION-001: what a card's own button did, said below the last answer. It answers nothing else of that turn, so what the turn left to press ("how much USDC?", "Undo this change")
   * is still there. Anything FloFi says by itself after a turn (a Review, how a run stands) ends that, as before.
   */
  const appendOfCard = (message: Omit<ChatMessage, 'id'>) => {
    const at = ids.current;
    append(session.current, message);
    setTurnShown(shown => shown && shown.to === at - 1 ? { ...shown, to: at } : shown);
  };
  /**
   * BUILD-FLOFI-UX-AUTOMATION-001: the plan changed (its content, its stage or its lifecycle). The turn written in this page that holds the change
   * is marked, so the plan card stays with it (`components/copilot-panel.tsx`): its latest message now (the person's own, when FloFi has not
   * answered yet) and FloFi's next message of that turn. A change seen while the last message is restored history (a reload, a reopened
   * conversation hydrating its plan) marks nothing. Presentation only: no workflow, Review, wallet or execution state changes.
   */
  const markPlan = useCallback(() => {
    const key = threadKey.current, last = tail.current;
    if (key === null || !last || last.key !== key || last.id < liveFrom.current) return;
    // FloFi's next message of this turn is written with the mark too: a message already kept in the account's history (appended once, never
    // rewritten) then still carries the card's place, which is the same (the card goes before the person's next message either way).
    planDeferred.current = key;
    if (last.plan) return;
    tail.current = { ...last, plan: true };
    setThread(old => old.key === key ? { key, messages: old.messages.map(message => message.id === last.id ? { ...message, plan: true } : message) } : old);
  }, []);
  /**
   * A deterministic FloFi message, rendered from its copy key and values in both languages (`build` is called once per language with that
   * language's copy), shown in `language` now and in whichever language the interface has later. `fixed` holds what is the same in both
   * (model notes the message carries).
   */
  const say = (scope: number, language: ConversationLanguage, build: (language: ConversationLanguage, c: Copy) => Rendering,
    role: ChatMessage['role'] = 'flofi', fixed: Partial<ChatContent> & Pick<ChatMessage, 'executionNotice' | 'steps' | 'awaitingAmount' | 'bitcoinSend' | 'bitcoinBridge' | 'guardians' | 'recall'> = {}) => {
    const render = (l: ConversationLanguage): ChatContent => { const out = build(l, conversationCopy(l)); return typeof out === 'string' ? { text: out } : { text: out[0], ...out[1] ?? {} }; };
    const variants = { EN: render('EN'), PT: render('PT') };
    // BUILD-FLOFI-AI-ORCHESTRATION-001: with a model reading the conversation, what FloFi says by itself is part of it: "did it work?" has something to be about. It keeps a line of its own and never the figures.
    const line = scope === session.current && copilot.agentic?.() === true ? keptBy.current ?? fixed.recall ?? flowLine.current ?? ownLine(variants.EN) : null;
    if (line !== null && keptBy.current === null) note(line);
    // A09: written in the person's conversational language rather than the interface's: it stays in that language after a switch.
    append(scope, { role: line !== null && keptBy.current !== null && role === 'flofi' ? 'ai' : role, ...fixed, ...variants[language], language, variants, ...language !== interfaceLanguage ? { fixedLanguage: true } : {}, ...line !== null ? { recall: line } : {} });
  };
  /** Keeps a line in the history a model reads, with the person's message when it is the first about it. */
  const note = (line: string) => { const said = unkept.current; unkept.current = ''; copilot.note?.(line, said); };
  /** The turn of a guided flow, told before anything is said of it. */
  const flowEnds = (flow: GuidedFlow, turn: { readonly kind: string; readonly open?: unknown }, typed: { readonly ends: (turn: { readonly kind: string; readonly open?: unknown }) => void } | undefined): void => {
    if (typed) typed.ends(turn); else flowLine.current = turn.kind === 'ASK' || turn.kind === 'REFUSED' ? guidedRecall({ flow, turn }) : null;
  };
  /** Says something whose line another keeps (`recall`): an answer the turn keeps itself, or nothing at all of a private exchange (null). */
  const keeping = <T,>(recall: string | null, work: () => T): T => {
    const before = keptBy.current, off = () => { keptBy.current = before; };
    keptBy.current = recall ?? OWN_LINE.OTHER;
    let result: T;
    try { result = work(); } catch (cause) { off(); throw cause; }
    if (result instanceof Promise) return result.finally(off) as T;
    off(); return result;
  };
  /** A catalog message in the conversation's language: as before (the interface translates it) when that is the interface's, else written in it. */
  const system = (scope: number, language: ConversationLanguage, text: string, params: readonly string[] = []) => {
    // The sentence of the catalog holds no value: they are in `params`.
    const line = scope === session.current && copilot.agentic?.() === true ? `Flofi said: ${text.replace(/\{\d\}/g, '…')}` : null;
    if (line !== null) note(line);
    append(scope, { ...language === interfaceLanguage ? { role: 'system', text, ...params.length ? { params: [...params] } : {} } : { role: 'system', text: translate(language, text, ...params), language }, ...line !== null ? { recall: line } : {} });
  };
  /** The offered network switch, answered in either language (its label is offered in the language each message is shown in). */
  const offeredNetwork = (text: string) => {
    const offer = bridge.networkAction;
    return Boolean(offer && [offer.label, translate('PT', offer.label), offer.labelIn?.('EN'), offer.labelIn?.('PT')].includes(text));
  };

  /**
   * Opens the conversation `key` (`messages`: its history, or the welcome alone), ending the previous one: its open question, follow-ups and
   * permissions never carry over, and a late answer of it is dropped (`session`). BUILD-FLOFI-UNIFIED-COPILOT-001: the automation cards too.
   */
  function open(key: string, history: readonly ChatMessage[] | null, clearInput: boolean, restoredThread: RestoredThread | null = null) {
    session.current += 1;
    const next = history?.length ? [...history] : [intro()];
    // BUILD-FLOFI-CONVERSATION-HISTORY-001: the question this conversation was left on, re-attached only to the same last message (its answer
    // buttons back), and only when the engine's own state for it could be reopened below.
    restoredSlots.current = null; slotQuestion.current = null;
    const saved = clarificationShape(restoredThread?.clarification);
    // Review CHAT-3: and only after the same message of the person (the one it answers): a newer identical question, kept while its state was
    // not, never brings back an older request.
    const answered = history?.filter(message => message.role === 'you').at(-1)?.text;
    latestUserText.current = answered;
    const last = next.at(-1), reopens = Boolean(saved && history?.length && last && last.role !== 'you'
      && last.role === saved.message.role && last.text === saved.message.text && answered === saved.after);
    ids.current = Math.max(0, ...next.map(message => message.id)) + 1;
    liveFrom.current = ids.current; planDeferred.current = null;
    const shownLast = next.at(-1);
    tail.current = shownLast ? { key, id: shownLast.id, role: shownLast.role, plan: shownLast.plan === true } : null;
    threadKey.current = key;
    setThread({ key, messages: next });
    setQuestion(null); setAutomation(openAutomationCard(next)); setManage(null); setDestination(null); buyBitcoin.current = null; perpsQuestion.current = null;
    const guarded = openGuardianCards(next); setGuardianCards(guarded); exitWorkflow.current = null;
    setAgentCards({ proposals: openAutomationCards(next), calls: openAutomationCalls(next), account: openAccountRecords(next) });
    placed.current = new Map(); contactsThen.current = []; setRuleMemory(NO_RULES); setTurnShown(null); unkept.current = ''; keptBy.current = null; buttonOnly.current = null; guidedWords.current = null;
    bitcoinBridgeAsk.current = null;
    perpsQuestionBinding.current = null;
    restoredPerpsQuestion.current = null;
    savedPerps.current = restoredThread?.perps?.after === answered ? perpsContextShape(restoredThread?.perps) : null;
    if (clearInput || conversation && thread.key !== key) setInput('');
    pendingBudget.current = null; lock.current = false; setSending(false); setPendingChatMessage(null);
    copilot.clear();
    if (history?.length) copilot.recall?.(next, guarded.map(record => record.card));
    pendingCommit.current = null; lastCommit.current = null; reviewLock.current = null; wholeWatch.current = null; watch.current = null; restored.current = null;
    resume.current = null; handover.current = null; lastReview.current = null; requote.current = null; declined.current = new Set(); finished.current = null;
    // P08 (BUILD-FLOFI-PRODUCT-FIX-002): a reopened conversation keeps the language its person was writing in (or chose), never the interface's by default.
    const exact = (text: string) => { const now = latest.current; try { parseLocalCommand(text, now.state.workflow, now.context, wallet.account); return true; } catch { return false; } };
    // What they asked a model about it is in its own lines, and no reader of phrases says it again. Whether one reads this conversation can be known only later (`handle`).
    const theirs = next.filter(message => message.role === 'you').map(message => message.text), chosen = history?.length ? languageChosenIn(next, interfaceLanguage) : null;
    const wrote = (): ConversationLanguageState => theirs.reduce<ConversationLanguageState>((state, text) => { const language = exact(text) ? null : detectLanguage(text); return language ? { language, chosen: false } : state; }, null);
    spoken.current = !history?.length ? null : chosen === 'FOLLOW' ? wrote() : chosen ? { language: chosen.language, chosen: true } : restoredConversationLanguage(theirs, exact);
    wroteIn.current = history?.length && !chosen ? wrote : null;
    // Only an authoring question comes back (a missing amount, token, network or destination): never a confirmation, a Review, a run or a continuation.
    if (reopens && saved) {
      if (saved.perps) restoredPerpsQuestion.current = { ...saved, message: { ...saved.message, id: last!.id } };
      const copilotReopened = saved.copilot ? copilot.restore(saved.copilot) : false;
      // The destination and Buy Bitcoin slots come back bound to their plan and wallet (`restoredSlots`); a Buy Bitcoin question past its own
      // validity does not come back at all.
      const dest = saved.bound ? saved.destination : null, destinationReopened = Boolean(dest);
      if (dest) setDestination({ request: dest.request, network: dest.network });
      const buy = saved.bound ? saved.buyBitcoin : null, age = buy ? Date.now() - buy.open.openedAt : Infinity;
      const buyReopened = Boolean(buy && age >= 0 && age <= BUY_BITCOIN_QUESTION_TTL_MS);
      if (buyReopened) buyBitcoin.current = buy as { open: BuyBitcoinOpen; awaiting: AwaitingAmount | null };
      if (destinationReopened || buyReopened) restoredSlots.current = saved.bound ?? null;
      if (copilotReopened || destinationReopened || buyReopened) {
        slotQuestion.current = last!.id;
        setThread(current => current.key === key ? { key, messages: [...current.messages.slice(0, -1), { ...saved.message, id: current.messages.at(-1)!.id,
          ...current.messages.at(-1)!.plan ? { plan: true as const } : {} }] } : current);
      }
    }
  }
  /**
   * BUILD-FLOFI-CONVERSATION-HISTORY-001 (review CHAT-1): a conversation with its own identity (V2) outlives the plan it is about, so the workspace
   * calls this just before it puts the plan `workflowId` in the Editor (a saved plan reopened). Another plan ends the previous plan's follow-ups
   * exactly as `open()` ends them when /app's thread changes with its workflow: FloFi's open question, a live Send destination or Buy Bitcoin
   * question, a commit, Review, resume or hand-over in flight, the run followed (and its start), re-quotes and declined continuations, the
   * automation cards, the Copilot's state, and a late answer of a turn written before (`session`). The thread, its messages and numbering, its
   * language and the composer stay. Nothing is simulated, reviewed or sent here. Inert without a conversation identity (/app), for the same plan,
   * and from the untouched draft (/app carries that one's conversation into the workflow that replaces it); a restored destination or Buy Bitcoin
   * question stays, answered only in the plan and wallet it was asked against (`restoredSlots`).
   */
  function endFollowUps(workflowId: string) {
    const shown = latest.current.state.workflow;
    if (!direct || !conversation || workflowId === shown.workflowId || !actionable(shown)) return;
    const answered = answering.current === session.current;
    session.current += 1;
    pendingBudget.current = null; setPendingChatMessage(null);
    // `answered`: the plan is opened by the message being answered. The rest of that message goes on in this conversation, and nothing else is taken meanwhile.
    if (!answered) { lock.current = false; setSending(false); }
    if (!restoredSlots.current) { slotQuestion.current = null; setDestination(null); buyBitcoin.current = null; perpsQuestion.current = null; }
    supersedePerpsFocus(); restoredPerpsQuestion.current = null; perpsQuestionBinding.current = null;
    // Re-review F6: the automation proposal and management cards stay, as the approved V2 shows them (the management card is not the plan's).
    // P09: a Guardian card closes with the Copilot's state below: open, its words ("make it 1.8", "yes") would be about nothing.
    // So do the cards of the account and of saved automations: they are the person's, whatever plan is open.
    setQuestion(null); setGuardianCards([]); setTurnShown(null); unkept.current = ''; buttonOnly.current = null; guidedWords.current = null;
    copilot.clear();
    // With a model reading, the thread that stays is still what was said: it is remembered as when the conversation is opened again, whatever opened the plan (a message, a card, Saved plans).
    if (copilot.agentic?.() === true) copilot.recall?.(shownMessages.current);
    pendingCommit.current = null; lastCommit.current = null; reviewLock.current = null; wholeWatch.current = null; watch.current = null; restored.current = null;
    resume.current = null; handover.current = null; lastReview.current = null; requote.current = null; declined.current = new Set(); finished.current = null;
  }
  /**
   * BUILD-FLOFI-CONVERSATION-HISTORY-001: the open authoring question this conversation could be reopened on, as it may be kept (null when FloFi's
   * last message asks nothing, when FloFi's own lifecycle question — a confirmation, a Review, a continuation — is open, or when no authoring state
   * stands behind it).
   */
  const clarificationNow = (): SavedClarification | null => {
    const last = messages.at(-1);
    const waiting = restoredPerpsQuestion.current;
    if (waiting?.message.id === last?.id) return waiting;
    if (!last || last.role === 'you' || last.id !== slotQuestion.current || questionRef.current || automation || manage) return null;
    // A question asked while a proposal is pending is not kept (the proposal is not).
    const now = latest.current;
    if (now.workflow.pending) return null;
    const copilotQuestion = copilot.restorable(), buy = buyBitcoin.current;
    // A verified-wallet option belongs only to the current session. Never restore its old button.
    if (buy?.connected?.length) return null;
    const perps = perpsQuestion.current && perpsQuestionBinding.current ? { ...perpsQuestionBinding.current, open: perpsQuestion.current } : null;
    if (!copilotQuestion && !buy && !destination && !perps) return null;
    // Review CHAT-3: kept with the person's message it answers (their last one before it). Review CHAT-2: a restored destination or Buy Bitcoin
    // question not answered yet keeps the plan and wallet it was asked against (never the context of the page that reopened it).
    const answered = messages.filter(message => message.role === 'you').at(-1)?.text;
    try {
      return clarificationShape(JSON.parse(JSON.stringify({ message: last, after: answered, ...copilotQuestion ? { copilot: copilotQuestion } : {},
        bound: restoredSlots.current ?? planBinding(now.state.workflow, wallet.account ?? null), buyBitcoin: buy ?? null, destination: destination ?? null, perps })));
    } catch { return null; }
  };
  /**
   * HOTFIX-P1-CHAT-RECOVERY: the Editor's conversation is the signed-in account's (its opaque scope) about this workflow — never a wallet's. A
   * wallet that connects, disconnects or changes ecosystem keeps it; another account or workflow opens its own; an explicit New workflow
   * (`epoch`) opens a clean one. The approval surfaces (`direct` false) keep their previous behaviour: one conversation per page, a new owner
   * starts it again.
   */
  const workflowId = state.workflow.workflowId, keep = direct && persist && scope !== null;
  // BUILD-FLOFI-CONVERSATION-HISTORY-001: a conversation given its own identity is that thread, whatever workflow it is about.
  const subject = direct && conversation ? conversation.id : workflowId;
  const conversationKey = direct ? `${keep || conversation ? scope ?? '-' : '-'}|${subject}` : 'approval';
  const cache = useRef(new Map<string, readonly ChatMessage[]>()), lastEpoch = useRef(epoch);
  /** Keeps a conversation's latest messages under its own key: in this page, and in this tab when it is the signed-in account's. */
  const remember = (key: string, list: readonly ChatMessage[]) => {
    cache.current.set(key, list);
    const bar = key.indexOf('|'), owned = key.slice(0, bar);
    if (keep && owned === scope) writeConversation(conversationStorage(), scope, key.slice(bar + 1), list, Date.now());
  };
  /** The conversation shown at the previous commit and whether its workflow was still the untouched draft (no action yet). */
  const shown = useRef<{ readonly key: string; readonly untouched: boolean } | null>(null);
  useEffect(() => {
    const fresh = lastEpoch.current !== epoch, previous = threadKey.current;
    lastEpoch.current = epoch;
    if (!fresh && previous === conversationKey) return;
    if (keep) pruneConversations(conversationStorage(), scope, Date.now());
    if (fresh) { cache.current.delete(conversationKey); if (keep) forgetConversations(conversationStorage(), { scope, workflowId: subject }); }
    // A conversation read back from the account's history (handed over once, when it is reopened) comes first; then this page's own copy
    // (reopening one seen in this visit), else this tab's stored history (a reload): all read-only history.
    const restoredThread = fresh || !direct || !conversation?.restore ? null : conversation.restore(subject, scope);
    const history = fresh ? null : restoredThread?.messages.length ? restoredThread.messages.map(historical)
      : cache.current.get(conversationKey)?.map(historical) ?? (keep ? readConversation(conversationStorage(), scope, subject, Date.now()) : null);
    // The same conversation under a better-known identity is carried on as it is (its open question, follow-ups and answers still due): the
    // signed-in account became known for the same workflow, or the untouched draft it began on became a workflow with no conversation of its
    // own (a restored Canvas or a recovered run). Never another account's, never over a workflow's own history, never after New workflow.
    const [before, beforeWorkflow] = previous ? [previous.slice(0, previous.indexOf('|')), previous.slice(previous.indexOf('|') + 1)] : ['', ''];
    const after = conversationKey.slice(0, conversationKey.indexOf('|'));
    const carried = direct && !conversation && !fresh && previous !== null && thread.key === previous && !history?.length
      && (beforeWorkflow === subject && before === '-' && after !== '-'
        || before === after && beforeWorkflow !== workflowId && shown.current?.key === previous && shown.current.untouched);
    if (carried) { if (planDeferred.current === previous) planDeferred.current = conversationKey; if (tail.current?.key === previous) tail.current = { ...tail.current, key: conversationKey };
      threadKey.current = conversationKey; setThread(old => old.key === previous ? { key: conversationKey, messages: old.messages } : old); return; }
    // What the previous conversation said last (even in the same update as this switch, e.g. its own "Create new workflow") stays with it.
    if (previous !== null && thread.key === previous && previous !== conversationKey) remember(previous, thread.messages);
    open(conversationKey, history, fresh, restoredThread);
  }, [conversationKey, epoch]);
  // The workflow and Solana session may hydrate after the conversation. Reattach the question only when both bindings match.
  useEffect(() => {
    const saved = restoredPerpsQuestion.current, bound = saved?.perps, current = state.workflow;
    if (!saved || !bound || thread.key !== conversationKey || messages.at(-1)?.id !== saved.message.id || selectedWallet === 'evm' ||
      bound.owner !== bridge.perps?.owner || bound.workflowId !== current.workflowId || bound.revision !== perpsRevision(current)) return;
    restoredPerpsQuestion.current = null;
    const node = bound.open.kind === 'EDIT' ? current.nodes.find(isJupiterPerpsNode) : null;
    const plan = node ? jupiterPerpsInputOf(node) : null;
    const open = bound.open.kind === 'EDIT' ? plan?.operation === 'open' ? { ...bound.open, plan } : null : bound.open;
    if (!open) return;
    perpsQuestion.current = open;
    perpsQuestionBinding.current = bound;
    slotQuestion.current = saved.message.id;
    setThread(previous => previous.key === conversationKey ? { key: conversationKey, messages: [...previous.messages.slice(0, -1),
      { ...saved.message, ...previous.messages.at(-1)?.plan ? { plan: true as const } : {} }] } : previous);
  }, [conversationKey, thread, selectedWallet, bridge.perps?.owner, state.workflow]);
  useEffect(() => {
    const bound = perpsQuestionBinding.current;
    if (!conversation || !perpsQuestion.current || !bound?.owner || thread.key !== conversationKey) return;
    // P06: a question about the next workflow is bound to that one, not to the finished workflow still shown.
    const about = bound.workflowId === workflowId ? state.workflow : next.current?.after === workflowId && bound.workflowId === next.current.workflow.workflowId ? next.current.workflow : null;
    if (selectedWallet !== 'evm' && bound.owner === bridge.perps?.owner && about && bound.revision === perpsRevision(about)) return;
    perpsQuestion.current = null;
    perpsQuestionBinding.current = null;
    const id = slotQuestion.current;
    slotQuestion.current = null;
    const last = messages.at(-1);
    if (last?.id === id) setThread({ key: conversationKey, messages: [...messages.slice(0, -1), historical(last)] });
  }, [conversation, conversationKey, thread, selectedWallet, bridge.perps?.owner, state.workflow, workflowId]);
  // Follow the position identity only in the thread that showed the new simulation. Saved plans can share a workflow ID across conversations.
  const perpsStore = bridge.perps, perpsRecord = perpsStore?.record;
  useEffect(() => {
    if (!conversation || !perpsRecord || perpsRecord.provenance !== 'PUBLIC_MAINNET' || perpsStore?.recovered ||
      !perpsStore?.owner || selectedWallet === 'evm' || perpsRecord.review.owner !== perpsStore.owner || thread.key !== conversationKey ||
      perpsRecord.review.workflow.workflowId !== workflowId || perpsRecord.review.workflow.revision !== state.workflow.revision ||
      !latestUserText.current) return;
    const node = state.workflow.nodes.find(isJupiterPerpsNode), reviewed = perpsRecord.review.workflow.nodes.find(isJupiterPerpsNode);
    if (!node || !reviewed || canonicalContent(node) !== canonicalContent(reviewed)) return;
    if (!perpsRecord.attempt && perpsRunThread.current?.id !== perpsRecord.id) perpsRunThread.current = { id: perpsRecord.id, key: conversationKey };
    if (perpsRunThread.current?.id !== perpsRecord.id || perpsRunThread.current.key !== conversationKey || perpsRunThread.current.superseded || !perpsRecord.attempt ||
      perpsRecord.notSubmitted || perpsRecord.attempt.state === 'PREPARED' || !['PENDING', 'RECONCILED'].includes(perpsRecord.verdict)) return;
    const { market, side, position } = perpsRecord.review;
    const observation = perpsRecord.observations?.findLast(item => item.verdict === 'RECONCILED');
    const verified = observation && 'positionEffect' in observation && observation.positionEffect === 'VERIFIED';
    const after = verified && 'positionAfter' in observation ? observation.positionAfter : null;
    const createdTime = after && typeof after === 'object' && 'openTime' in after ? after.openTime : null;
    if (lastPerpsExecution.current === perpsRecord.id) {
      const current = savedPerps.current;
      if (!createdTime || current?.positions.length !== 1 || current.positions[0]?.position !== position || current.positions[0]?.createdTime) return;
    }
    savedPerps.current = perpsContextShape({ owner: perpsStore.owner, workflowId, revision: state.workflow.revision,
      positions: [{ market, side, position, createdTime }], after: latestUserText.current });
    lastPerpsExecution.current = perpsRecord.id;
    setTick(n => n + 1);
  }, [conversation, conversationKey, thread.key, perpsRecord, perpsStore?.recovered, perpsStore?.owner, selectedWallet, state.workflow, workflowId]);
  useEffect(() => { shown.current = { key: conversationKey, untouched: !actionable(state.workflow) }; });
  useEffect(() => {
    const key = thread.key;
    if (key === null || key !== threadKey.current) return;
    remember(key, thread.messages);
  }, [thread]);
  // Approval surfaces: a new owner (another wallet identity) starts a new conversation; a late answer of the previous one is dropped.
  // The Editor keeps its conversation, but everything FloFi would do by itself for the previous wallet ends, as before this hotfix: the
  // Copilot's working state (its transcript and learned wording belong to that wallet's turns), the follow-up of that wallet's run (its
  // automatic re-quotes, continuations and step hand-over would otherwise simulate — and on some runtimes ask a sign-in — for the new wallet),
  // a Review or resume in flight, and the last Review a fresh quote would be compared with. The run itself stays tracked in Execute and the
  // Dashboard ("check status" follows it again). Any open confirmation is retired by its own binding (the wallet changed), as before. A
  // disconnect and reconnect of the same wallet changes nothing.
  const ownerKey = owner ? `${owner.namespace}:${owner.address}` : null, lastOwner = useRef(ownerKey), lastWorkflow = useRef(workflowId);
  useEffect(() => {
    const changed = ownerKey !== null && lastOwner.current !== null && ownerKey !== lastOwner.current;
    if (ownerKey !== null) lastOwner.current = ownerKey;
    if (changed && !direct) open(conversationKey, null, true);
    else if (changed) {
      // Wallet-execution review: the chat promised to continue after reading the wallets; another wallet ends that promise, said once.
      const promised = resume.current?.until === 'WALLETS' ? resume.current : null;
      if (promised && promised.scope === session.current) say(promised.scope, promised.language, (_, c) => [c.walletsResumeDropped, { options: [c.review] }]);
      copilot.clear(true); setGuardianCards([]);
      watch.current = null; reviewLock.current = null; wholeWatch.current = null; resume.current = null; handover.current = null; requote.current = null; lastReview.current = null;
    }
  }, [ownerKey]);
  useEffect(() => {
    // Approval surfaces: a reopened workflow keeps the conversation, but no open question of the previous workflow.
    // BUILD-FLOFI-E2E-RELIABILITY-001: the previous workflow's follow-up (and its permission to re-quote by itself) does not carry over either.
    if (lastWorkflow.current !== workflowId) { lastWorkflow.current = workflowId; if (direct || pendingCommit.current?.prepared) return; setQuestion(null); pendingCommit.current = null; lastCommit.current = null;
      watch.current = null; reviewLock.current = null; wholeWatch.current = null; requote.current = null; resume.current = null; handover.current = null; finished.current = null; }
  }, [workflowId]);

  // A committed chat change is confirmed from the stored workflow once it lands; a refused or superseded commit says so.
  useEffect(() => {
    const commit = pendingCommit.current;
    if (!commit) return;
    const scope = session.current;
    if (state.workflow === commit.before) {
      if (state.error) { const code = state.error.split(':')[0]!.trim(); pendingCommit.current = null; say(scope, commit.language, language => [copilotRejection(code, language).message, { notes: commitNotes(commit, language) }], commit.role); }
      return;
    }
    pendingCommit.current = null;
    if (JSON.stringify(state.workflow) !== JSON.stringify(commit.expected)) { say(scope, commit.language, (_, c) => c.invalidated.WORKFLOW_CHANGED, commit.role); return; }
    const focus = savedPerps.current;
    if (focus?.workflowId === state.workflow.workflowId && state.workflow.nodes.some(isJupiterPerpsNode)) savedPerps.current = { ...focus, revision: state.workflow.revision };
    lastCommit.current = { before: commit.before, expected: state.workflow };
    confirm(scope, commit, state.workflow);
  }, [state]);
  /** Only the message of the newest change offers to undo it: the button of an earlier one of the same turn would take this one back. */
  function undoLeaves() {
    const undo = [conversationCopy('EN').undo, conversationCopy('PT').undo], offers = ({ options }: ChatContent) => options?.some(option => undo.includes(option)) === true;
    const without = <T extends ChatContent>(content: T): T => offers(content) ? { ...content, options: content.options!.filter(option => !undo.includes(option)) } : content;
    setThread(old => old.messages.some(offers) ? { ...old, messages: old.messages.map(message => !offers(message) || message.verbatim ? message : { ...without(message), ...message.variants ? { variants: { EN: without(message.variants.EN), PT: without(message.variants.PT) } } : {} }) } : old);
  }
  /** FloFi's confirmation of a landed commit, read from the stored workflow, then its next question. */
  function confirm(scope: number, commit: Commit, stored: Workflow) {
    undoLeaves();
    const context = latest.current.context, draft = latest.current.bridge.pendingEdits?.find(edit => edit.setup && edit.empty);
    // BUILD-FLOFI-CHAT-E2E-DASHBOARD-UX-001: after an execution, say whether what already executed stays completed or would be reviewed again.
    const executed = commit.apart ? undefined : latest.current.bridge.executedActions, whole = finished.current?.workflowId === stored.workflowId && !finished.current.continuable;
    const apart = (c: Copy) => commit.apart ? [c.apart[commit.apart]] : [];
    // BUILD-FLOFI-PRODUCT-RELIABILITY-REVENUE-001 (R09–R12): a created or edited Batch Payment is said as what changed on its card (each recipient by
    // saved name: display only, read from this page's own list), with the count, exact total, token and network, then every payment.
    const batch = commit.summary ? null : batchChatChange(commit.before, stored), names = copilot.savedRecipients?.() ?? [];
    // P1-03: the cards this change added or edited (highlighted on the Canvas), and the steps it affects.
    const changed = commit.summary ? [] : chatChangedSteps(commit.before, stored), funding = sequenceFunding(stored, context);
    // MASTER-003 P10: each step it names, for its protocol or router mark (a prepared position change included).
    const marks = chatChangeMarks(commit.before, stored, context), about = { ...marks.length ? { steps: marks } : {}, ...commit.prepared?.memory ? { guardians: commit.prepared.memory } : {},
      // What an answer in the assistant's place says of a prepared workflow names its amounts: read back, it is only that it was changed.
      ...commit.role === 'ai' && isPreparedWorkflow(stored) ? { recall: GUARDIAN_RECALL.CHANGED } : copilot.agentic?.() === true ? { recall: OWN_LINE.CHANGED } : {} };
    if (commit.confirmation) {
      // A perps step is its workflow's only action: its confirmation says exactly what was asked, and offers Review or Undo (never another action).
      const confirmation = commit.confirmation;
      say(scope, commit.language, (language, c) => [confirmation[language], { notes: [...apart(c), ...commitNotes(commit, language)], options: [c.review, c.undo] }], commit.role, about);
      if (changed.length) highlightCanvasSteps(changed);
      setQuestion({ open: { kind: 'NEXT_STEP', workflowId: stored.workflowId, revision: stored.revision }, language: commit.language });
      return;
    }
    // P08 (BUILD-FLOFI-PRODUCT-FIX-010): its last step left. There is no other step to speak of and nothing to review: the plan is cancelled, and said so.
    if (actionable(commit.before) && !actionable(stored)) {
      const clean = !commit.ran && !executed?.executed;
      say(scope, commit.language, (language, c) => [clean ? c.cancelledClean : c.cancelled, { notes: [...apart(c), ...commitNotes(commit, language)], options: [c.startAnother, c.undo] }], commit.role, about);
      setQuestion({ open: { kind: 'NEXT_STEP', workflowId: stored.workflowId, revision: stored.revision }, language: commit.language });
      return;
    }
    say(scope, commit.language, (language, c) => {
      const history = executed?.executed ? executed.executed > executed.carried ? [c.executedAgain] : [c.executedKept(executed.carried)] : whole ? [c.executedAgain] : [];
      const after = [...chatChangeDependents(commit.before, stored, context, language, funding), ...commit.reviewed ? [c.changed] : [], ...history];
      // P05: three short facts of the plan. A prepared workflow already says its own figures and wallet.
      const plan = commit.prepared ? [] : chatContext(stored, context, latest.current.bridge.sending ?? { evm: null, solana: null }, language);
      const warnings = commitNotes(commit, language).filter(note => !isRoutineNote(note));
      const payees = commit.prepared ? [] : chatPayees(stored, changed, latest.current.bridge.sending ?? { evm: null, solana: null }, language, warnings);
      const facts = [...apart(c), ...payees, ...warnings, ...plan, ...after];
      if (batch) {
        const view = batchChangeView(batch.before, batch.after, names, language);
        return [view.text, { notes: [view.summary, ...view.lines, view.atomic, ...apart(c), ...plan, ...commit.notes.slice(commit.batch?.at ?? 0).filter(note => !isRoutineNote(note)), ...after], question: view.question,
          options: [c.addRecipient, c.review, c.undo] }];
      }
      return [commit.prepared ? `${preparedTitle(commit.prepared.view, language)}.` : commit.summary ? `${commit.summary}. ${c.positionPrepared}` : describeChatChange(commit.before, stored, context, language, copilot.agentic?.() === true).join(' '),
        // BUILD-FLOFI-UFA-004: a plan paid from several balances is reviewed in its run, which its card starts.
        stored.nodes.some(exactAmount) ? { notes: facts, options: [c.addAnother, c.undo] }
        // KAN-130: a step is still a draft, so there is no whole plan to review.
        : draft ? { notes: facts, question: c.draftIncomplete(draft.step, translate(language, draft.action)), options: [c.undo] }
        : { notes: facts, question: c.nextQuestion, options: commit.summary ? [c.addAnother, c.review] : [c.addAnother, c.review, c.undo] }];
    }, commit.role, about);
    if (changed.length) highlightCanvasSteps(changed);
    setQuestion({ open: { kind: 'NEXT_STEP', workflowId: stored.workflowId, revision: stored.revision }, language: commit.language });
  }

  /**
   * BUILD-FLOFI-CHAT-E2E-DASHBOARD-UX-001: after a final completed result the side chat keeps the workflow open for more work: add another action
   * (it becomes this workflow's next step; what executed is not sent again), modify it, or create a new workflow. Authoring only: nothing is
   * simulated, reviewed or signed until the owner asks, and every later request still needs its own fresh Review and wallet confirmation.
   */
  function offerNextSteps(scope: number, language: ConversationLanguage,
    result: (language: ConversationLanguage, c: Copy) => readonly [string, readonly string[], ChatContent['explorer']?], sequence = false) {
    const view = latest.current.bridge, workflow = latest.current.state.workflow;
    // Only a workflow that continues as steps is promised that what executed is not sent again; anything else says it is reviewed as a whole.
    // A sequence's steps are carried by construction (its last step's completion is recorded on the next render).
    const continuable = sequence || view.continuable === true;
    finished.current = { workflowId: workflow.workflowId, continuable };
    setQuestion({ open: { kind: 'NEXT_STEP', workflowId: workflow.workflowId, revision: workflow.revision, executed: true }, language });
    say(scope, language, (language, c) => { const [text, notes, explorer] = result(language, c); return [text, { ...notes.length ? { notes } : {}, ...explorer?.length ? { explorer } : {},
      question: afterExecution(c, continuable, view),
      options: nextOptions(c, continuable, view, language) }]; });
  }

  const afterExecution = (c: Copy, continuable: boolean, view: ConversationBridge) => view.leaveWorkflow ? continuable ? c.afterEnded : c.afterEndedWhole : continuable ? c.afterExecution : c.afterExecutionWhole;
  /** After an execution: a workflow that runs as a whole takes no further action (its next review would send what already executed again). */
  const nextOptions = (c: Copy, continuable: boolean, view: ConversationBridge, language: ConversationLanguage) =>
    // P09: the exit of a rebalance is over and nothing holds its assets yet: its second half comes first.
    [...exitWorkflow.current === latest.current.state.workflow.workflowId && copilot.rebalanceOpen?.() ? [translate(language, 'Prepare the new position')] : [], ...guardianDue() ? [translate(language, WAITING_BUTTON)] : [], ...continuable || !view.leaveWorkflow ? [c.addAnother] : [], c.modify, ...view.startNewWorkflow || view.leaveWorkflow ? [c.startNew] : []];
  /** Whether what just ended opened a pool position while a Guardian asked for with it waits: only then is it offered, and only a press of its button goes on. */
  const guardianDue = () => Boolean(copilot.guardiansWaiting?.()?.length) && latest.current.state.workflow.nodes.some(node => node.actionType === 'asset.liquidity.concentrated' && !node.inputs.some(input => input.name === LIQUIDITY_MANAGEMENT_INPUT));
  /** Whether a card on the Canvas still waits for its amount. It is no step yet, so no saved plan holds it and another workflow would drop it. */
  const settingUp = () => { const { actionSetup, batchSetup, queuedSetups } = latest.current.workflow; return Boolean(actionSetup || batchSetup || queuedSetups?.length); };
  /**
   * P06: what a new operation asked for now does beside the workflow shown. Its own workflow at once when that one ended or only settles; held, and said,
   * when that one still needs its owner or its wallet (never cancelled, never overwritten); null when it belongs to the workflow shown, as before.
   */
  function besides(operation: boolean, own = false): Apart | 'HELD' | null {
    const view = latest.current.bridge, workflowId = latest.current.state.workflow.workflowId, stands = view.standing, turn = turnRef.current;
    if (!direct || !operation || !view.leaveWorkflow) return null;
    // P09: a plan nobody started yet takes an ordinary request as its next step. What the server built is a workflow of its own, so that plan is kept first, as any unfinished one is.
    // BUILD-FLOFI-AI-ORCHESTRATION-001: and so is one the person asked for as a plan of its own.
    const fresh = own || Boolean(turn?.agent && (turn.placement === 'NEW' || turn.separate));
    if (fresh && settingUp()) return 'HELD';
    const extend = !own && !turn?.separate && (extending.current === workflowId || Boolean(turn && (turn.agent ? turn.placement === 'CONTINUE' : extendsCurrentWorkflow(turn.text))));
    // KAN-127a: a completed operation whose standing is not yet ENDED (no runState) must not absorb the next independent request as step 1.
    if (!stands) {
      if ((view.executedActions?.executed ?? 0) > 0 && !extend) return 'ENDED';
      return !fresh || !actionable(latest.current.state.workflow) ? null : turn?.separate ? 'OPEN' : 'HELD';
    }
    if (stands === 'ENDED') return extend && view.continuable ? null : stands;
    if (stands === 'SETTLING') return stands;
    if (stands === 'OPEN' && turn?.separate) return stands;
    return stands === 'OPEN' && extend && !view.editingPaused ? null : 'HELD';
  }
  /** The unfinished workflow stays; the request is kept for the person's own choice (none while the wallet is being asked). */
  function hold(scope: number, language: ConversationLanguage, role: 'flofi' | 'ai', request: HeldRequest) {
    const view = latest.current.bridge, waiting = view.standing === 'WALLET';
    // One request waits. A second one of the same message does not take its place, and is said not to be done.
    if (turnRef.current?.agent && held.current?.workflowId === latest.current.state.workflow.workflowId) {
      const kind = 'meta' in request && request.meta.prepared ? 'GUARDIANS' : role === 'flofi' ? 'GUIDED' : 'PLAN';
      say(scope, language, shown => restNotDone(shown, [kind]).text, role, { recall: restNotDone(language, [kind]).recall }); return;
    }
    // Its own open confirmation ends here: a "yes" after this offer must never answer it. "Review workflow" or "continue" asks it again, fresh.
    setQuestion(null);
    // A private message written with the request waits with it: left pending, it would join the next Send, whoever it is for.
    held.current = waiting || !turnRef.current ? null : { ...request, text: turnRef.current.text, workflowId: latest.current.state.workflow.workflowId, message: pendingChatMessage(), ...turnRef.current.agent && !view.standing ? { fresh: true } : {} };
    setPendingChatMessage(null);
    say(scope, language, (_, c) => waiting ? c.walletFirst : [c.unfinishedFirst, { options: [c.startSeparate, ...view.editingPaused || 'meta' in request && request.meta.prepared ? [] : [c.addToThis]] }], role);
  }
  /** Everything the chat follows about the workflow it leaves; the thread, its messages and the Copilot's memory of the conversation stay. */
  function leave() {
    // An unfinished one was kept before it is left (`handle`); the plan of one that ran to its end is kept beside its record when it can be.
    if (latest.current.bridge.standing !== 'OPEN') void latest.current.bridge.keepWorkflow?.();
    latest.current.bridge.leaveWorkflow?.();
    setQuestion(null); extending.current = null; held.current = null; next.current = null; lastCommit.current = null; reviewLock.current = null; wholeWatch.current = null; watch.current = null; restored.current = null;
    resume.current = null; handover.current = null; lastReview.current = null; requote.current = null; declined.current = new Set(); finished.current = null;
  }
  /** The empty workflow a request starts apart. One that takes its amount from a workflow FloFi prepared ("the same amount") is as private as that one. */
  const nextBase = (command: Command | null) => command && holdsAmount(command, copilot.privateAmounts?.(turnRef.current?.text) ?? []) ? emptyPreparedWorkflow() : turnRef.current?.base ?? emptyWorkflow(`workflow-${crypto.randomUUID()}`);

  /** Whether the change is on the plan: false when it waits for the person (another workflow is in the way, a step would be lost) or was refused. */
  function commit(scope: number, command: Command, meta: CommitMeta): boolean {
    const now = latest.current, before = now.state.workflow, own = meta.prepared !== undefined, apart = besides(own || addsOperation(command, before), own);
    /** What the server built for a position is always a workflow of its own, on an empty Canvas too: its identity says that its figures are private. */
    const separate = Boolean(apart) || own;
    if (apart === 'HELD') { hold(scope, meta.language, meta.role, { command, meta }); return false; }
    // BUILD-FLOFI-AGENTIC-HARNESS-002 (P06): "yes, set it up like that" is read as the same step once more. On a plan nothing changed since, with nothing run, it is the one that is there: "one more" is a call of its own.
    const key = addsOperation(command, before) ? JSON.stringify({ ...command, baseRevision: 0 }) : null, turn = turnRef.current;
    if (key && turn?.agent && !separate && !turn.again && turn.placement !== 'NEW' && added.current?.key === key && added.current.workflowId === before.workflowId && added.current.revision === before.revision && !now.bridge.standing && !currentExecution(now.bridge.progress)?.started && !now.bridge.workflowRun?.run) {
      say(scope, meta.language, (_, c) => [c.noChange, { options: [c.addAnother, c.review] }], meta.role); return true;
    }
    if (now.bridge.editingPaused && !apart) { say(scope, meta.language, language => [translate(language, EDITING_PAUSED), { notes: commitNotes(meta, language) }], meta.role); return false; }
    const preview = editorReducer(now.state, command, now.context);
    const lost = separate || preview.error ? [] : lostSteps(before, preview.workflow, command, now.context, meta.language);
    if (lost.length) {
      propose(command);
      // CTO decision (2026-11-25, no mandatory Canvas navigation): the proposal is resolved here or on the Canvas, bound to this exact command.
      setQuestion({ open: { kind: 'RESOLVE_PROPOSAL', workflowId: before.workflowId, revision: now.state.workflow.revision, command: JSON.stringify(command) }, language: meta.language });
      say(scope, meta.language, (language, c) => [c.destructive(lostSteps(before, preview.workflow, command, now.context, language).join(', ')),
        { notes: commitNotes(meta, language), options: [c.applyEdit, c.discardEdit] }], meta.role); return false;
    }
    const result = separate ? workflow.startChatWorkflow(own ? emptyPreparedWorkflow(meta.prepared?.view.collection) : nextBase(command), command) : commitChatCommand(command);
    if (!result.ok) {
      // A refusal sentence (a test network in the public product) is shown as is (the interface translates it); an editor code gets the
      // Copilot's existing explanation.
      const error = result.error;
      say(scope, meta.language, (language, c) => [error === 'NO_CHANGE' ? c.noChange : error.startsWith('LOCKED_PARAMETER') ? c.locked : / /.test(error) && !/^[A-Z_]+:/.test(error) ? error
        : copilotRejection(error.split(':')[0]!.trim(), language).message, { notes: commitNotes(meta, language) }], meta.role); return false;
    }
    copilot.committed(command, result.expected, meta.exact, turnRef.current?.words ?? turnRef.current?.text);
    if (apart) leave(); else setQuestion(null);
    const view = now.bridge, ran = Boolean(view.standing || view.mayHaveRun || currentExecution(view.progress) || view.executedActions?.executed || view.workflowRun?.run);
    const pending: Commit = { ...apart ? { apart } : {}, ran, before: result.before, expected: result.expected, role: meta.role, language: meta.language, notes: meta.notes, reviewed: !apart && Boolean(now.bridge.authorization.key),
      summary: meta.summary, batch: meta.batch, confirmation: meta.confirmation, prepared: meta.prepared };
    if (meta.prepared) exitWorkflow.current = meta.prepared.memory?.reopen ? result.expected.workflowId : null;
    // A position operation on the step the workflow already holds leaves the IR as it is: it only prepares the operation for Simulate.
    if (result.expected === result.before) { lastCommit.current = null; confirm(scope, pending, result.before); return true; }
    pendingCommit.current = pending;
    added.current = key ? { key, workflowId: result.expected.workflowId, revision: result.expected.revision } : null;
    return true;
  }

  /** P09: the workflow the server built, started as the chat starts any other: the person simulates, reviews and signs it next. */
  function startPrepared(scope: number, view: PreparedWorkflowView, memory: GuardianMemory | null, language: ConversationLanguage): boolean {
    const { namespace, address } = view.owner, here = namespace === 'eip155' ? wallet.account?.toLowerCase() === address.toLowerCase() : copilot.solanaOwner?.() === address;
    return commit(scope, { ...view.command, baseRevision: latest.current.state.workflow.revision } as Command, { exact: false, role: 'flofi', language, notes: [], prepared: { view, wallet: here ? null : address, memory } });
  }
  /** P09: what a Guardian answer leaves on screen: its cards, or the workflow it prepared. `before`: the cards that were there, so one that stays keeps the id its creation is asked under. */
  function guardianReply(reply: CopilotReply, before: readonly GuardianCardRecord[]): Pick<ChatMessage, 'guardianCards'> {
    const key = copilot.whose?.() ?? '', records = (reply.guardianCards ?? []).map(card => before.find(record => record.card === card) ?? { proposalId: randomBase32(), key, card });
    setGuardianCards(records);
    return records.length ? { guardianCards: keptCards(records) } : {};
  }
  /** P09: a choice pressed on a card, answered below it. It is no message of the person's, and nothing of it is written as one. */
  async function chooseGuardian(then: GuardianThen) {
    if (lock.current || copilot.busy || !copilot.chooseGuardian) return;
    // A link is opened before anybody said a word: it is answered in the language of the page.
    const scope = session.current, language: ConversationLanguage = then.op === 'ALLOCATION' ? cardLanguage() : copilot.language() === 'PT' ? 'PT' : 'EN', before = cardsNow.current;
    lock.current = true; setSending(true); setGuardianCards([]);
    try {
      const reply = await copilot.chooseGuardian(then, language);
      if (!reply || scope !== session.current) return;
      const cards = guardianReply(reply, before);
      if (reply.guardianPrepared) { turnRef.current = { text: '', separate: false, base: emptyPreparedWorkflow() }; startPrepared(scope, reply.guardianPrepared, reply.guardians ?? null, language); return; }
      append(scope, { role: 'ai', text: reply.text, options: reply.options, ...reply.markdown ? { rich: true } : {}, ...reply.link ? { link: reply.link } : {}, ...privateNotesOf(reply), ...cards });
    } finally { if (scope === session.current) { lock.current = false; setSending(false); } }
  }
  // BUILD-FLOFI-STRATEGY-INTELLIGENCE-002: what a chat without wallets asked of an allocation, opened here by its link (`domain/allocation-link.ts`). It is answered as if it had been asked here, once, and taken out of the
  // address: it prepares and creates nothing, and each of its buttons is still the person's to press.
  const [linkedAllocation, setLinkedAllocation] = useState<AllocationAsk | null>(null);
  useEffect(() => {
    if (!direct || typeof window === 'undefined' || !window.location) return;
    const read = () => {
      const { hash, pathname, search } = window.location;
      if (!hash.startsWith('#allocation=')) return;
      window.history.replaceState(window.history.state, '', pathname + search);
      setLinkedAllocation(readAllocationLink(hash));
    };
    read();
    window.addEventListener('hashchange', read);
    return () => window.removeEventListener('hashchange', read);
  }, [direct]);
  useEffect(() => {
    if (!linkedAllocation || thread.key !== conversationKey || lock.current || copilot.busy || !copilot.chooseGuardian) return;
    setLinkedAllocation(null);
    void chooseGuardian({ op: 'ALLOCATION', ask: linkedAllocation });
  });
  /**
   * Whether the conversation a card was drawn in is still the one on screen. The service can answer its button after the person opened another one, or signed in to another account: what it says names their
   * contacts, wallets or Guardians, and it belongs to no other conversation. The card is there again where it was, and pressing it does nothing twice.
   */
  const cardsHere = (): boolean => threadKey.current === conversationKey;
  /** P09: a card its owner changed, closed or finished. `ids`: the Guardians its button changed, which are what "it" means next. */
  function guardianCardChanged(proposalId: string, card: GuardianCard | null, saved?: { readonly ids: readonly string[]; readonly text: string }) {
    if (!cardsHere()) return;
    const next = cardsNow.current.flatMap(record => record.proposalId !== proposalId ? [record] : card ? [{ ...record, card }] : []);
    setGuardianCards(next); copilot.guardianCards?.(next.map(record => record.card));
    if (!saved) {
      // One its owner closed does not come back when the conversation is opened again.
      if (!card) setThread(old => { const at = old.messages.findLastIndex(message => message.guardianCards !== undefined); return at < 0 ? old : { ...old, messages: old.messages.map((message, index) => index === at ? { ...message, guardianCards: keptCards(next) } : message) }; });
      return;
    }
    copilot.guardiansSaved?.(saved.ids);
    const memory = saved.ids.length ? copilot.guardianMemory?.() ?? null : null;
    appendOfCard({ role: 'ai', text: saved.text, recall: GUARDIAN_RECALL.SAVED, guardianCards: keptCards(next), ...memory ? { guardians: memory } : {} });
  }

  // ── BUILD-FLOFI-AI-ORCHESTRATION-001: what an agent turn asks of the chat itself ─────────────────────────────────────────────────────────────
  /** Which turn of the conversation this work belongs to. A plan the turn itself opens starts the chat's follow-ups again in the same thread, and the turn goes on in it. */
  type Turn = { scope: number; readonly thread: string | null };
  const mineNow = () => copilot.whose?.() ?? '';
  const brought = (proposalId: string) => { broughtNow.current = new Set([...broughtNow.current, proposalId]); otherwiseAsked.current = true; };
  /** The cards of an earlier message that a new one of the same kind takes the place of. */
  const older = <T extends { readonly proposalId: string }>(cards: readonly T[]): readonly T[] => cards.filter(card => !broughtNow.current.has(card.proposalId));
  const idsOf = (cards: readonly { readonly proposalId: string }[]) => cards.map(card => card.proposalId);
  /** The automations a reply proposes, as cards. One that is a change of an automation this conversation created is shown as that change, never as a second automation. */
  function proposed(reply: CopilotReply): Pick<ChatMessage, 'automationCards' | 'automationCalls' | 'closed'> & { readonly saved?: true } & Partial<Pick<ChatMessage, 'text' | 'notes' | 'recall'>> {
    const key = mineNow(), held = agentCardsNow.current, open = held.proposals.filter(card => !card.ruleId), made = held.proposals.filter(card => card.ruleId);
    const saved = reply.automationsReplace ? createdAgain((reply.automations ?? []).map(({ input }) => input), made, open) : [], onlySaved = saved.length > 0 && saved.every(Boolean);
    const asked = (reply.automations ?? []).map(({ input, notes }, at) => ({ input, notes, of: saved[at], proposalId: randomBase32() }));
    // A change of created ones alone takes the place of no proposal: what still waits for its button stays there. The same automation proposed again is that one, under the newest message, and never two of it.
    const corrects = reply.automationsReplace && !onlySaved, taken = corrects ? open : open.filter(card => asked.some(item => !item.of && sameRule(card.input, item.input)));
    // One that may be saved already is not replaced: what would take its place is not shown, and that is said. Whatever else it corrects waits with it.
    const unsure = taken.filter(card => sentTo.current.has(card.proposalId)), items = asked.filter(item => item.of || !unsure.length || !corrects && !unsure.some(card => sameRule(card.input, item.input))), replaced = !unsure.length ? taken : corrects ? [] : taken.filter(card => !unsure.includes(card));
    if (unsure.length) { for (const { input } of asked) if (!items.some(item => item.input === input) && !open.some(card => sameRule(card.input, input))) copilot.automationDismissed?.(input); copilot.automationsKept?.(open.map(card => card.input)); }
    for (const { proposalId } of items) brought(proposalId);
    const cards = items.filter(item => !item.of).map(({ input, notes, proposalId }): AutomationCardRecord => ({ proposalId, key, input, ...notes.length ? { notes } : {} }));
    const calls = items.flatMap(({ input, notes, of, proposalId }): AutomationCallRecord[] => of ? [{ proposalId, key, call: { op: 'REPLACE', rule: { owner: of.owner!, ruleId: of.ruleId! }, input, ...notes.length ? { notes } : {} } }] : []);
    const all = [...held.proposals.filter(card => !replaced.includes(card)), ...cards], over = all.slice(0, -CHAT_CARDS_MAX), ended = calls.length ? older(held.calls) : [];
    setAgentCards({ proposals: all.slice(-CHAT_CARDS_MAX), ...calls.length ? { calls: [...held.calls.filter(card => !ended.includes(card)), ...calls].slice(-CHAT_CARDS_MAX) } : {} });
    // "The first one" is of what is on screen, so the Copilot counts the same: a card that left for want of room waits for nothing, and the ones a change of a created automation left where they were still do.
    for (const card of over) if (!card.ruleId) copilot.automationDismissed?.(card.input);
    changesOver(ended);
    if (onlySaved && open.length) copilot.automationsKept?.(open.map(card => card.input));
    const closed = [...idsOf(replaced), ...idsOf(over), ...idsOf(ended)];
    return { ...cards.length ? { automationCards: cards } : {}, ...calls.length ? { automationCalls: calls } : {}, ...closed.length ? { closed } : {}, ...calls.length && !cards.length ? { saved: true as const } : {}, ...unsure.length ? maybeSaved(items.length ? reply.notes ?? [] : null) : {} };
  }
  /** What is said when a proposal that may be saved already could be neither replaced nor dismissed. `beside`: the notes of an answer that did something else too; null: nothing else was done. */
  function maybeSaved(beside: readonly string[] | null): Partial<Pick<ChatMessage, 'text' | 'notes' | 'recall'>> {
    const said = changeText('MAYBE_SAVED', copilot.language() === 'PT' ? 'PT' : 'EN');
    note(SENT_UNREAD);
    return beside ? { notes: [...beside, said] } : { text: said, notes: [], recall: SENT_UNREAD };
  }
  /** A change of a created automation whose card is gone: the automation stays as it is, and nothing waits any more. */
  const changesOver = (cards: readonly AutomationCallRecord[]): void => { for (const { call } of cards) if (call.op === 'REPLACE') copilot.automationDismissed?.(call.input); };
  /** What a proposal is for, as its card says it: when it acts, or its name. */
  function proposalLine(input: AutomationInput, language: ConversationLanguage): string {
    if (input.kind !== 'PRICE_TRIGGER') return scheduleText({ schedule: input.schedule, timezone: input.schedule.timezone }, language);
    if (input.expression) return expressionLine({ expression: input.expression, timezone: input.timezone } as Parameters<typeof expressionLine>[0], language);
    return input.condition && 'threshold' in input.condition ? conditionText(input.condition as Parameters<typeof conditionText>[0], language) : input.name;
  }
  /**
   * The proposals the person asked to drop, by what each is: its card closes, here and when the conversation is opened again, and the answer says which it was. The others stay where they are, with their
   * buttons. The Copilot dropped them already. One nobody created is all it can be: a created one is ended where it is saved.
   */
  function dropped(asked: readonly AutomationInput[], language: ConversationLanguage): Pick<ChatMessage, 'closed'> & Partial<Pick<ChatMessage, 'text' | 'notes' | 'recall'>> & { readonly alone?: true } {
    const left = [...agentCardsNow.current.proposals], calls = [...agentCardsNow.current.calls], closed: string[] = [];
    // One that may be saved already stays where it is, for FloFi and for the model.
    const unsure = asked.filter(input => left.some(card => !card.ruleId && sentTo.current.has(card.proposalId) && sameRule(card.input, input))), inputs = asked.filter(input => !unsure.includes(input));
    if (unsure.length) copilot.automationsKept?.(unsure);
    for (const input of inputs) {
      const at = left.findLastIndex(card => !card.ruleId && sameRule(card.input, input)), change = at < 0 ? calls.findLastIndex(({ call }) => call.op === 'REPLACE' && sameRule(call.input, input)) : -1;
      if (at >= 0) closed.push(...idsOf(left.splice(at, 1))); else if (change >= 0) closed.push(...idsOf(calls.splice(change, 1)));
    }
    if (closed.length) setAgentCards({ proposals: left, calls });
    // The one card of a conversation begun before a model read it.
    const alone = automationCard && !automationCard.ruleId && inputs.some(input => sameRule(automationCard.input, input)) ? automationCard.proposalId : null;
    const notes = inputs.map(input => proposalLine(input, language));
    return { ...closed.length || alone ? { closed: [...closed, ...alone ? [alone] : []] } : {}, notes, ...alone && !closed.length ? { alone: true as const } : {}, ...unsure.length ? maybeSaved(inputs.length ? notes : null) : {} };
  }
  /** A saved automation asked about, or to change: the card reads it, and its button does what changes one. */
  function automationAsk(turn: Turn, asked: Exclude<AutomationCall, { op: 'PROPOSE' }>, language: ConversationLanguage): CopilotAskDone {
    const meant = asked.op === 'PERFORMANCE' ? pointedAt(asked.target, memoryNow.current) : null, record: AutomationCallRecord = { proposalId: randomBase32(), key: mineNow(), call: asked.op === 'PERFORMANCE' && meant ? { ...asked, meant } : asked }, recall = askedRecall(asked), held = agentCardsNow.current.calls, ended = older(held);
    brought(record.proposalId); changesOver(ended);
    setAgentCards({ calls: [...held.filter(card => !ended.includes(card)), record].slice(-CHAT_CARDS_MAX) });
    append(turn.scope, { role: 'ai', text: callText(asked.op, language), recall, automationCalls: [record], ...ended.length ? { closed: idsOf(ended) } : {} });
    return { done: true, recall };
  }
  /** What a card about the account shows, kept with the message that brought it. A choice is of what was there when it was read, so it is not kept. */
  const accountRecord = (proposalId: string, card: AccountCard | null): Pick<ChatMessage, 'accountCards' | 'closed'> => {
    const held = agentCardsNow.current.account, ended = older(held), record = card && { proposalId, key: mineNow(), card };
    if (record) brought(proposalId);
    setAgentCards({ account: [...held.filter(item => !ended.includes(item)), ...record ? [record] : []].slice(-ACCOUNT_CARDS_MAX) });
    // A choice is on screen and not in the message.
    if (record) placed.current.set(proposalId, ids.current);
    const kept = record ? keptAccountCards([record]) : [];
    return { ...kept.length ? { accountCards: kept } : {}, ...ended.length ? { closed: idsOf(ended) } : {} };
  };
  /**
   * One thing asked of the person's account: read, decided and, where no button is needed, done (`state/copilot-account.ts`); then said, once the service answered. `picked`: a choice pressed on its card.
   * Opening a plan or choosing a wallet starts the chat's follow-ups again (`endFollowUps`, the wallet's own effect): the answer still belongs here while the thread is the same one.
   */
  async function accountAsk(turn: Turn, asked: AccountAsk, given: Pick<CopilotAskGiven, 'words' | 'masks' | 'tokens'>, language: ConversationLanguage, picked?: string): Promise<CopilotAskDone> {
    const { account } = latest.current.bridge, id = randomBase32(), epoch = copilot.epoch?.() ?? 0, scope = turn.scope;
    answering.current = scope;
    const answer = !account ? null : await account.answer(asked, { id, language, words: given.words, masks: given.masks, tokens: given.tokens }, picked).catch(() => null);
    if (answering.current === scope) answering.current = null;
    if (answer?.left) return { done: true, recall: null, left: true };
    // The wallet or the plan it changed is seen by this page on its next render, and what that ends is over before anything else is said.
    if (answer && (asked.area === 'PLANS' || asked.area === 'WALLETS')) await landed(true);
    if (threadKey.current !== turn.thread) return { done: false, recall: null, left: true };
    turn.scope = session.current;
    if (scope !== turn.scope) { lock.current = true; setSending(true); }
    const moved = scope !== turn.scope || (copilot.epoch?.() ?? 0) !== epoch;
    if (asked.area === 'PREFERENCES' && asked.op === 'LANGUAGE' && answer?.recall && !ACCOUNT_OPEN.has(answer.recall)) spoken.current = { language: asked.value, chosen: true };
    const text = answer ? answer.text : language === 'PT' ? 'O FloFi não conseguiu ler sua conta agora. Nada mudou.' : 'FloFi could not read your account now. Nothing changed.', recall = answer ? answer.recall : ACCOUNT_RECALL.REFUSED;
    // A dialog the person closed says nothing.
    if (text) append(turn.scope, { role: 'ai', text, ...recall ? { recall } : {}, ...answer?.options?.length ? { options: answer.options } : {}, ...accountRecord(id, answer?.card ?? null) });
    return { done: Boolean(recall) && !ACCOUNT_OPEN.has(recall), recall: recall || null, ...moved ? { moved: true } : {} };
  }
  /** Waits until what was just asked of the plan is on it and confirmed (`pendingCommit`), a moment at most, so the next thing of the same message is about the plan as it is then. `once`: at least one render. */
  async function landed(once = false): Promise<void> { for (let waited = 0; waited < 40 && (once && waited < 2 || pendingCommit.current); waited++) await new Promise(resolve => setTimeout(resolve, 25)); }
  /** A guided flow (Jupiter Perps, native Bitcoin) in the values the model read: the same questions, cards and steps as from a sentence, and no word of the person read a second time. */
  async function guidedAsk(turn: Turn, asked: GuidedAsk, { text, words, masks }: Pick<CopilotAskGiven, 'text' | 'words' | 'masks'>, language: ConversationLanguage): Promise<CopilotAskDone> {
    const flow = guidedFlowOf(asked), said = [...guidedWords.current?.flow === flow ? guidedWords.current.words : [], text].slice(-6);
    const env: GuidedEnvironment = { text: said.join('\n'), addressText: words.join('\n'), language, nowMs: Date.now(), recipients: copilot.savedRecipients?.() ?? [], marked: masks, connected: { EVM: wallet.account ?? null, SOLANA: copilot.solanaOwner?.() ?? null }, answers: guidedWords.current?.flow === flow ? guidedWords.current.asked : undefined };
    let ended: { readonly kind: string; readonly open?: unknown } = { kind: 'NONE' }, readings: readonly string[] = [];
    const turned = (extra: Partial<GuidedEnvironment> = {}) => { const got = guidedTurn(asked, { ...env, ...extra }); readings = got.readings; return got; };
    const typed = { readings: () => readings, ends: (value: typeof ended) => { ended = value; keptBy.current = guidedRecall({ flow, turn: value }); } };
    // A position asked for beside a workflow of other steps that ended, or only settles, is one of its own (`besides`): it is read against the empty one, and so is the answer to what it asks.
    const stands = asked.action === 'PERPS_OPEN' || asked.action === 'PERPS_CLOSE' ? besides(true) : null, own = (stands === 'ENDED' || stands === 'SETTLING') && latest.current.state.workflow.nodes.some(node => !node.actionType.startsWith('mock-') && !isJupiterPerpsNode(node));
    if (own && next.current) next.current.asking = true;
    const now = own ? { ...latest.current, state: { ...latest.current.state, workflow: turnRef.current!.base, error: null } } : latest.current, unread = () => say(turn.scope, language, shown => failureText('COPILOT_UPSTREAM_UNAVAILABLE', shown), 'system');
    setDestination(null); buyBitcoin.current = null; perpsQuestion.current = null; bitcoinBridgeAsk.current = null; pendingBudget.current = null;
    await keeping(OWN_LINE.OTHER, async () => {
      if (flow === 'PERPS') { if (await perpsTurn(turn.scope, '', language, now, { ...typed, decide: perpsPlan => { const got = turned({ perpsPlan }); return got.flow === 'PERPS' ? got.turn : { kind: 'NONE' }; } }) !== true && turn.scope === session.current) say(turn.scope, language, shown => PERPS_CHAT_COPY.unavailable[shown], 'system'); }
      else if (flow === 'BITCOIN_BUY') await buyBitcoinTurn(turn.scope, '', language, now, false, { ...typed, decide: savedBitcoin => { const got = turned({ savedBitcoin }); return got.flow === 'BITCOIN_BUY' ? got.turn : { kind: 'NONE' }; } });
      else { const got = turned(); if (got.flow === 'BITCOIN_SEND') bitcoinSendTurn(turn.scope, '', language, { ...typed, decide: got.turn }); else if (got.flow === 'BITCOIN_CONVERT') bitcoinBridgeTurn(turn.scope, '', language, { ...typed, decide: got.turn }); }
    }).catch(() => { ended = { kind: 'REFUSED' }; if (turn.scope === session.current) keeping(guidedRecall({ flow, turn: ended }), unread); });
    const { field, kind: about } = (ended.open ?? {}) as { readonly field?: string; readonly kind?: string };
    guidedWords.current = ended.kind === 'ASK' ? { flow, words: said, asked: field ?? about } : null;
    // Its card has buttons of its own and its question an answer: a yes typed after either may be for it, and confirms no workflow.
    if (ended.kind === 'CARD' || ended.kind === 'ASK') otherwiseAsked.current = true;
    return { done: ended.kind !== 'ASK' && ended.kind !== 'REFUSED' && ended.kind !== 'NONE', recall: guidedRecall({ flow, turn: ended }) };
  }
  /** The language the person asked FloFi's own words and cards to be in, when a model reads the conversation. Null: nothing was asked. */
  const askedLanguage = (): ConversationLanguage | null => copilot.agent && !wroteIn.current && spoken.current?.chosen ? spoken.current.language : null;
  /** The language the turn is answered in, as it is now: the message can ask for another one, and the rest of it is answered in that. */
  const inLanguage = (language: ConversationLanguage): ConversationLanguage => spoken.current?.language ?? language;
  /** What the chat does for the turn being answered: it shows each answer that others follow, and does itself what is the person's own. */
  const surfaceOf = (turn: Turn, first: ConversationLanguage): CopilotTurnSurface => ({
    keepsApart: direct && Boolean(latest.current.bridge.leaveWorkflow),
    reply: async reply => {
      if (turn.scope !== session.current) return false;
      const done = await presented(turn, reply, inLanguage(first));
      await landed();
      return done && turn.scope === session.current;
    },
    run: async (ask: SurfaceAsk, given) => {
      const language = inLanguage(first);
      // The Guardian cards the answer leaves behind close, as they do with any other answer.
      if (!given.cards.length && cardsNow.current.length) setGuardianCards([]);
      if (ask.kind === 'ACCOUNT') return accountAsk(turn, ask.asked, given, language);
      if (ask.kind === 'GUIDED') { const done = await guidedAsk(turn, ask.asked, given, language); await landed(); return done; }
      return ask.kind === 'AUTOMATIONS' && ask.asked.op !== 'PROPOSE' && ask.asked.op !== 'DISMISS' ? automationAsk(turn, ask.asked, language) : { done: false, recall: null };
    },
  });
  /** A card about the account that its owner closed (`said` absent) or whose button did something: what it did is a message of its own, with what comes after it. */
  function accountCardChanged(proposalId: string, card: AccountCard | null, said?: { readonly text: string; readonly recall: string; readonly card: AccountCard | null; readonly left?: true }) {
    if (!cardsHere()) return;
    const { account } = agentCardsNow.current;
    setAgentCards({ account: account.flatMap(record => record.proposalId !== proposalId ? [record] : card ? [{ ...record, card }] : []) });
    if (said?.left) return;
    const id = randomBase32(), next = said?.card ? { proposalId: id, key: mineNow(), card: said.card } : null;
    if (!said) { closeCard(proposalId); return; }
    if (next) { brought(id); setAgentCards({ account: [...agentCardsNow.current.account, next].slice(-ACCOUNT_CARDS_MAX) }); }
    const kept = next ? keptAccountCards([next]) : [];
    note(said.recall);
    appendOfCard({ role: 'ai', text: said.text, recall: said.recall, closed: [proposalId], ...kept.length ? { accountCards: kept } : {} });
  }
  /** One its owner closed does not come back when the conversation is opened again: the message that brought it no longer has it. */
  const closeCard = (proposalId: string) => setThread(old => ({ ...old, messages: old.messages.map(message => {
    const without = <T extends { readonly proposalId: string }>(cards: readonly T[] | undefined) => cards?.some(card => card.proposalId === proposalId) ? cards.filter(card => card.proposalId !== proposalId) : cards;
    const { accountCards, automationCalls } = message, account = without(accountCards), calls = without(automationCalls);
    return account === accountCards && calls === automationCalls ? message : { ...message, ...account ? { accountCards: account } : {}, ...calls ? { automationCalls: calls } : {} };
  }) }));
  /** A choice pressed on a card about the account: the person's answer to it, and no message of theirs. */
  async function chooseAccount(asked: AccountAsk, picked: string) {
    if (lock.current || copilot.busy) return;
    const turn: Turn = { scope: session.current, thread: threadKey.current }, language: ConversationLanguage = copilot.language() === 'PT' ? 'PT' : 'EN';
    lock.current = true; setSending(true); broughtNow.current = new Set();
    try {
      const done = await accountAsk(turn, asked, { words: theirWords(), masks: copilot.contacts?.() ?? [], tokens: [] }, language, picked);
      if (done.recall && !done.left) note(done.recall);
    } finally { if (turn.scope === session.current) { lock.current = false; setSending(false); } }
  }
  /** The person's own messages of this conversation, latest last. */
  const theirWords = (): readonly string[] => shownMessages.current.flatMap(message => message.role === 'you' ? [message.recall ?? message.text] : []);

  /** What the card of a saved automation says: read, or done with its button. What was done is a message of its own and ends the card. */
  function automationReported(proposalId: string, report: AutomationReport) {
    if (!cardsHere()) return;
    const record = agentCardsNow.current.calls.find(card => card.proposalId === proposalId), settled = SETTLED.has(report.recall);
    if (report.memory) setRuleMemory(report.memory);
    if (!record) return;
    // The line of a list or a state was kept when it was asked for.
    if (report.recall !== askedRecall(record.call)) note(report.recall);
    let kept: Pick<ChatMessage, 'automationCards'> = {};
    if (settled) {
      setAgentCards({ calls: agentCardsNow.current.calls.filter(card => card !== record) });
      if (record.call.op === 'REPLACE') {
        // The card of the automation this conversation created says what it is now.
        const { rule, input } = record.call, receipt = agentCardsNow.current.proposals.find(card => card.ruleId === rule.ruleId);
        copilot.automationCreated?.(input);
        if (receipt) { const next = { ...receipt, input }; kept = { automationCards: [next] }; setAgentCards({ proposals: agentCardsNow.current.proposals.map(card => card === receipt ? next : card) }); }
      }
    }
    if (report.text !== null) appendOfCard({ role: 'ai', text: report.text, recall: report.recall, ...settled ? { closed: [proposalId] } : {}, ...kept });
  }
  function dismissCall(proposalId: string) {
    const record = agentCardsNow.current.calls.find(card => card.proposalId === proposalId);
    setAgentCards({ calls: agentCardsNow.current.calls.filter(card => card !== record) });
    // Of a proposal that was only a change of a saved one, nothing is open any more.
    if (record?.call.op === 'REPLACE') copilot.automationDismissed?.(record.call.input);
    closeCard(proposalId);
  }
  /** What a card is drawn in, and so what is said of its button: the language FloFi was asked to answer in, or the page's. */
  const cardLanguage = (): ConversationLanguage => askedLanguage() ?? interfaceLanguage;
  const proposalOf = (proposalId: string) => agentCardsNow.current.proposals.find(card => card.proposalId === proposalId && !card.ruleId);
  const setProposal = (proposalId: string, next: AutomationCardRecord | null) => setAgentCards({ proposals: agentCardsNow.current.proposals.flatMap(card => card.proposalId !== proposalId ? [card] : next ? [next] : []) });
  function dismissProposed(proposalId: string) {
    const card = proposalOf(proposalId);
    if (!card) return;
    setProposal(proposalId, null); copilot.automationDismissed?.(card.input);
    const recall = ofProposal(OWN_LINE.DISMISSED, card.input);
    note(recall);
    appendOfCard({ role: 'system', text: translate(cardLanguage(), AUTOMATION_DISMISSED), recall, closed: [proposalId] });
  }
  function zoneProposed(proposalId: string, timezone: string) {
    const card = proposalOf(proposalId);
    if (!card || !cardsHere()) return;
    const next = { ...card, input: inTimeZone(card.input, timezone) };
    setProposal(proposalId, next); copilot.automationZoned?.(timezone, card.input); note(OWN_LINE.ZONED);
    setThread(old => ({ ...old, messages: old.messages.map(message => message.automationCards?.some(item => item.proposalId === proposalId && !item.ruleId) ? { ...message, automationCards: message.automationCards.map(item => item.proposalId === proposalId ? next : item) } : message) }));
    appendOfCard({ role: 'system', text: automationZoneNote(timezone, proposalId), recall: OWN_LINE.ZONED });
  }
  /** What the button of a proposal did. It says so before the automation is known by its id (`createdProposed`), so what was said is remembered until then. */
  const saidCreated = useRef<string | null>(null);
  /** The proposals whose Create answer never came, and the wallet each was sent for: the automation may be saved. */
  const sentTo = useRef(new Map<string, WorkflowOwner>());
  /**
   * Asks the server, by its own id, for each of those before a message that may change or drop it is read: one that is there was created, and one that is not is a proposal like any other. One the server could
   * not be asked about stays in `sentTo`, and nothing takes its place.
   */
  async function lookForSent(): Promise<void> {
    for (const [proposalId, owner] of [...sentTo.current]) {
      if (!proposalOf(proposalId)) continue;
      const { overview } = await automationSnapshot(owner, 'overview', AbortSignal.timeout(SENT_WAIT_MS)).catch(() => ({ overview: null }));
      if (!overview?.ok) continue;
      const saved = overview.value.rules.find(rule => rule.proposalId === proposalId);
      sentTo.current.delete(proposalId);
      if (saved) createdProposed(proposalId, saved.ruleId, owner);
    }
  }
  function proposalReported(proposalId: string, report: AutomationReport, owner: WorkflowOwner | null = null) {
    if (!cardsHere()) return;
    if (owner && report.recall === AUTOMATION_RECALL.UNKNOWN) sentTo.current.set(proposalId, owner);
    const card = proposalOf(proposalId), created = report.recall === AUTOMATION_RECALL.CREATED, recall = created && card ? ofProposal(report.recall, card.input) : report.recall;
    note(recall);
    if (created) saidCreated.current = proposalId;
    if (report.text !== null) appendOfCard({ role: 'ai', text: report.text, recall });
  }
  function createdProposed(proposalId: string, ruleId: string, owner: WorkflowOwner | null) {
    const card = proposalOf(proposalId);
    if (!card || !cardsHere()) return;
    const holder = owner && `${owner.namespace}:${owner.address}`, receipt: AutomationCardRecord = { ...card, ruleId, ...holder ? { owner: holder } : {} }, said = saidCreated.current === proposalId;
    saidCreated.current = null;
    setProposal(proposalId, receipt); copilot.automationCreated?.(card.input);
    if (holder) setRuleMemory(memory => ({ ...memory, last: { owner: holder, ruleId } }));
    // Created by this press: the message that said so carries the receipt. Found already created (a press whose answer never came): said now.
    if (said) { setThread(old => { const at = old.messages.findLastIndex(message => message.recall?.startsWith(AUTOMATION_RECALL.CREATED)); return at < 0 ? old : { ...old, messages: old.messages.map((message, index) => index === at ? { ...message, automationCards: [receipt] } : message) }; }); return; }
    const recall = ofProposal(AUTOMATION_RECALL.CREATED, card.input);
    note(recall);
    appendOfCard({ role: 'ai', text: cardLanguage() === 'PT' ? 'Automação criada.' : 'Automation created.', recall, automationCards: [receipt] });
  }
  /** The alert of a purchase nothing can prepare, in its place: the same condition, and only the telling. Its button is another act, so it has its own id. */
  function alertProposed(proposalId: string, input: AutomationInput) {
    const card = proposalOf(proposalId);
    if (!card) return;
    const next: AutomationCardRecord = { proposalId: randomBase32(), key: card.key, input }, recall = proposalRecall(input);
    setProposal(proposalId, next); copilot.automationReplaced?.(card.input, input); note(recall);
    appendOfCard({ role: 'ai', text: cardLanguage() === 'PT' ? 'Atualizado. Revise antes de criar.' : 'Updated. Review it before you create it.', recall, automationCards: [next], closed: [proposalId] });
  }
  /** The complete steps of a request, with a Canvas draft card for each step that still needs an amount. */
  function placeDrafts(scope: number, given: DraftedRequest): boolean {
    const { command, drafts, language } = given, apart = besides(!command || addsOperation(command, latest.current.state.workflow));
    if (apart === 'HELD') { hold(scope, language, 'ai', given); return false; }
    if (latest.current.bridge.editingPaused && !apart) { say(scope, language, shown => translate(shown, EDITING_PAUSED), 'ai'); return false; }
    const drafted = apart ? workflow.startChatWorkflow(nextBase(command), command, drafts) : workflow.draftChatSteps(command, drafts);
    if (!drafted.ok) {
      const error = drafted.error;
      say(scope, language, (shown, c) => error === 'NO_CHANGE' ? c.noChange : error.startsWith('LOCKED_PARAMETER') ? c.locked : / /.test(error) && !/^[A-Z_]+:/.test(error) ? error
        : copilotRejection(error.split(':')[0]!.trim(), shown).message, 'ai');
      return false;
    }
    if (command) copilot.committed(command, drafted.expected, false, turnRef.current?.text);
    if (apart) leave(); else setQuestion(null);
    undoLeaves();
    append(scope, { role: 'ai', text: given.text, notes: [...apart ? [conversationCopy(language).apart[apart]] : [], ...given.notes.filter(note => !isRoutineNote(note))], ...given.recall ? { recall: given.recall } : {} });
    return true;
  }

  // ── Review ───────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
  function offerReviewNetwork(scope: number, language: ConversationLanguage, view: ConversationBridge): boolean {
    const offer = view.networkAction;
    if (!offer) return false;
    if (!offer.disabled) resume.current = { scope, language, until: 'NETWORK', error: view.networkError ?? null };
    const offered = (language: ConversationLanguage) => offer.labelIn?.(language) ?? translate(language, offer.label);
    say(scope, language, (shown, c) => [c.switchNetworkFor(view.walletNetwork ?? null, offer.network ?? offered(shown)),
      offer.disabled ? {} : { options: [offered(shown)] }]);
    return true;
  }

  function presentReview(scope: number, language: ConversationLanguage, continuation = false) {
    const view = latest.current.bridge, review = conversationReview(view), binding = reviewBinding(view);
    // KAN-127b: a wrong-network wallet is offered in the chat even when the previous simulation expired or failed.
    if (offerReviewNetwork(scope, language, view)) return;
    if (!binding || !review.canConfirm) {
      // A simulation that failed or was refused says why in its own words (a retired earlier Review would only say the workflow changed).
      const about = (text: string) => currentExecution(view.progress)?.started ? aboutNextRequest(text) : text;
      say(scope, language, (language, c) => [about(review.simulationProblem ? c.reviewFailed(translate(language, review.simulationProblem)) : c.reviewNotApprovable(translate(language, review.message))),
        { ...review.steps.length && !review.simulationProblem ? { review } : {},
          options: [view.wallet.account ? c.review : translate(language, 'Connect wallet')] }]);
      return;
    }
    const sequence = view.sequence, workflow = view.workflow, previous = lastReview.current;
    // BUILD-FLOFI-E2E-RELIABILITY-001: the remaining request of a run whose earlier request already landed. The workflow was confirmed already;
    // this fresh Review of the next request alone is accepted with one explicit answer, which also opens the wallet (the binding is checked again).
    const next = continuation ? executionContinuation(view) : null;
    setQuestion(next ? { open: { kind: 'CONFIRM_CONTINUE_REVIEW', binding, runKey: currentExecution(view.progress)?.runKey ?? null }, language }
      : { open: { kind: 'CONFIRM_WORKFLOW', binding }, language });
    // A fresh quote after a refused start (or one the owner asked for) says exactly what changed before it asks again; nothing is reused.
    const requoted = requote.current?.scope === scope && previous?.workflowId === workflow.workflowId && previous.revision === workflow.revision ? previous.review : null;
    requote.current = null;
    lastReview.current = { workflowId: workflow.workflowId, revision: workflow.revision, review };
    const changed = requoted ? reviewChanges(requoted, review) : [];
    // Each change names its field in the message's language, with its values (`{0} {1} → {2}`, never an English label inside Portuguese).
    const notes = (language: ConversationLanguage, c: Copy) => requoted ? { notes: [changed.length
      ? c.quoteChanges(changed.map(change => translate(language, '{0} {1} → {2}', translate(language, change.label), change.before, change.after)).join('; ')) : c.quoteUnchanged] } : {};
    if (next) { say(scope, language, (language, c) => [c.continuationReview(translate(language, next.next)), { review, ...notes(language, c), question: c.continuationQuestion, options: [c.continueAccept, c.executeNo] }]); return; }
    say(scope, language, (language, c) => [sequence ? c.sequenceReviewReady(sequence.current, sequence.total) : c.reviewReady,
      { review, ...notes(language, c), question: sequence ? c.confirmStep(sequence.current, sequence.total) : requoted ? c.confirmUpdated : c.confirmWorkflow, options: [c.confirmYes, c.confirmNo] }]);
  }
  /** P0 hotfix: a finished step-by-step workflow is Completed with every step and what its reconciled record proves it delivered. */
  function completedSequenceText(language: ConversationLanguage, sequence: NonNullable<ConversationBridge['sequence']>, /** What the last step did, said after it in place of its delivery. */ last: string | null = null): string {
    const c = conversationCopy(language);
    const delivered = sequence.steps.filter(step => step.delivered && !(last && step.number === sequence.total)).map(step => c.stepDelivered(step.number, translate(language, step.action), shownAmount(step.delivered!, language)));
    return [c.workflowCompleted(sequence.total), ...delivered, ...last ? [last] : []].join(' ');
  }
  /** A run of this workflow is open (not final), its wallet is being asked, or a step-by-step workflow is between its steps. */
  function workflowExecuting(view: ConversationBridge): boolean {
    const live = currentExecution(view.progress), sequence = view.sequence;
    return Boolean(live && !isFinalExecutionResult(live)) || Boolean(view.editingPaused)
      || Boolean(sequence && !sequence.finished && sequence.steps.some(step => step.state === 'COMPLETED' || step.state === 'SETTLING'));
  }
  /**
   * KAN-158: the step shown stopped before anything of it was sent, and a fresh Review of that step alone is its way on (the action the Canvas offers). The steps before it are done: that
   * Review never covers or repeats them, and nothing uncertain is ever here (`resumableRun`).
   */
  function stoppedStep(view: ConversationBridge): boolean {
    return resumableRun(view.source, currentExecution(view.progress)) && !view.sequence?.finished && !view.sequence?.awaitingDelivery;
  }
  /** Where the executing workflow stands (whole-workflow count and the current step's phase, from durable records) and the next action. */
  function reportProgress(scope: number, language: ConversationLanguage, action: ReturnType<typeof projectCanvasAction>) {
    const view = latest.current.bridge, progress = view.workflowProgress ?? null;
    const step = progress?.steps.find(item => item.current) ?? null;
    const waitingWallet = currentExecution(view.progress)?.steps.some(item => item.operations.some(operation => operation.state === 'wallet'))
      || action.processing && action.label === 'Waiting for wallet…';
    const blocked = view.simulationBlocked, blockedIn = view.simulationBlockedIn, canCheck = view.controls.canCheck;
    const busy = action.processing || view.source.state.busy;
    // P0 hotfix (locale contract): rendered in the message's own language, so a later language switch re-renders it.
    say(scope, language, (language, c) => {
      const where = [progress ? translate(language, STEPS_COMPLETED, progress.completed, progress.total) : null,
        step ? c.stepPhase(step.number, translate(language, step.action), translate(language, step.text.key, ...step.text.args)) : null].filter(Boolean).join(' · ');
      const next = waitingWallet ? c.nextWallet : canCheck || action.kind === 'recover' ? c.nextCheck
        : busy ? c.nextPreparing
        : (action.kind === 'approve' || action.kind === 'execute') && !action.disabled && step ? c.nextAuthorize(step.number)
        : blocked ? blockedIn?.(language) ?? translate(language, blocked) : c.nextObserve;
      return [c.inProgress(where || translate(language, 'Execution in progress'), next), canCheck ? { options: [c.checkStatus] } : {}];
    });
  }
  /** P12: the workflow a whole-workflow simulation was asked for: an edit, another workflow or another wallet ends that ask. */
  const wholeKey = (view: ConversationBridge) => JSON.stringify([view.workflow.workflowId, view.workflow.revision, view.wallet.account ?? null]);
  /**
   * P12: the whole-workflow simulation, asked for in the chat (`ConversationBridge.wholeReview`). A valid one is opened where the owner authorizes it; a
   * running one is said; otherwise it starts, and `wholeWatch` says how it ended. False: it cannot start now, and the blocked reason answers.
   */
  function startWholeReview(scope: number, language: ConversationLanguage, view: ConversationBridge, whole: NonNullable<ConversationBridge['wholeReview']>, fresh: boolean): boolean {
    if (whole.state === 'RUNNING') { say(scope, language, (_, c) => c.busy); return true; }
    if (whole.state === 'READY' && !fresh) { wholeWatch.current = null; whole.open(); say(scope, language, (_, c) => c.wholeOpened); return true; }
    const start = whole.start;
    if (!start) return false;
    const next = { scope, language, key: wholeKey(view), settled: false, handed: false };
    wholeWatch.current = next;
    say(scope, language, (_, c) => fresh ? c.refreshing : c.reviewStarting);
    void Promise.resolve().then(start).catch(() => undefined).finally(() => { if (wholeWatch.current === next) { next.settled = true; setTick(n => n + 1); } });
    return true;
  }
  /**
   * `auto`: FloFi continues this review by itself (a resume after a network switch, an edit, a runtime's answer or the destination's wallets
   * being read; `network` for the last). Such a review never starts a simulation that may ask the wallet to sign in: it is offered instead.
   */
  function startReview(scope: number, language: ConversationLanguage, fresh = false, announced = false,
    auto: { readonly network?: string; readonly switched?: string } | null = null) {
    const view = latest.current.bridge;
    setQuestion(null); resume.current = null;
    if (!actionable(view.workflow)) { say(scope, language, (_, c) => c.emptyWorkflow); return; }
    const action = projectCanvasAction(view.controls.current, view.controls);
    // P0 hotfix (execution continuity): while this workflow executes, asking to review or continue says where it stands and what comes next.
    if ((action.processing || view.source.state.busy) && workflowExecuting(view)) { reportProgress(scope, language, action); return; }
    if (action.processing || view.source.state.busy) { say(scope, language, (_, c) => c.busy); return; }
    // BUILD-FLOFI-CHAT-E2E-FIX-002: an amount typed on a card and never applied blocks every simulation; FloFi names it and asks, never guesses.
    // KAN-130: an edit of a saved step comes first. A step that is still a draft is no edit: without its amount the plan is incomplete, and nothing is offered to discard.
    const edit = view.pendingEdits?.find(item => !item.setup) ?? view.pendingEdits?.[0];
    if (edit?.setup && edit.empty) { say(scope, language, (language, c) => c.draftIncomplete(edit.step, translate(language, edit.action))); return; }
    if (edit && view.resolveEdit) {
      const workflow = latest.current.state.workflow;
      setQuestion({ open: { kind: 'RESOLVE_EDIT', nodeId: edit.nodeId, workflowId: workflow.workflowId, revision: workflow.revision, draft: edit.draft }, language });
      say(scope, language, (language, c) => [c.editPending(edit.step, translate(language, edit.action), edit.value), { question: c.editQuestion, options: edit.setup ? [c.applyEdit] : [c.applyEdit, c.discardEdit] }]);
      return;
    }
    // A runtime's availability that has not answered yet is unknown: FloFi waits and continues by itself instead of calling it unavailable.
    if (view.runtimeChecking) { resume.current = { scope, language, until: 'READY', error: null }; say(scope, language, (_, c) => c.checkingProviders); return; }
    const sequence = view.sequence;
    if (sequence?.finished) { offerNextSteps(scope, language, language => [completedSequenceText(language, sequence), []], true); return; }
    if (sequence?.awaitingDelivery) { say(scope, language, (_, c) => [c.awaitingDelivery(sequence.current), view.controls.canCheck ? { options: [c.checkStatus] } : {}]); return; }
    if (view.wholeReview && startWholeReview(scope, language, view, view.wholeReview, fresh)) return;
    // The current Review is still approvable (also a fresh Review for the rest of a started run): present it as the Canvas does — unless the owner
    // asked for a fresh quote before anything was requested (BUILD-FLOFI-BRIDGE-LIVE-FIX-003), which re-simulates and retires the unused Review.
    // BUILD-FLOFI-E2E-RELIABILITY-001: a run that already has a confirmed request continues with a Review of its next request only.
    // Only the public swap's same-route re-quote is accepted with one answer; any other runtime's fresh Review keeps both confirmations.
    // Another wallet's run is never continued from this wallet (the runtime then prepares a separate run for it).
    const live = currentExecution(view.progress), nextRequest = live?.started && live.matchesWorkflow !== false ? executionContinuation(view) : null;
    const otherWallet = nextRequest ? otherRunWallet(view) : null;
    const continuation = view.source.kind === 'public' && Boolean(nextRequest) && !otherWallet;
    if (otherWallet) say(scope, language, (_, c) => c.otherWallet(short(otherWallet)));
    // Owner-bound networks: the accepted Review of the approval cannot start the swap (a new owner transaction): its own fresh Review comes first.
    if (continuation && ownerBoundRun(view) && action.kind === 'continue' && !action.disabled) { requoteNext(scope, language, nextRequest!, true); return; }
    // A fresh quote asked for while the accepted, still valid Review can continue: nothing to refresh; the Continue question is asked again.
    // MASTER-003 P06: the same when the owner comes back to a swap its approval's Review also covers (also after "Not now"): the question, not a second Review.
    if ((fresh || acceptedForSwap(view)) && continuation && action.kind === 'continue') {
      if (acceptedForSwap(view)) declined.current.delete(nextRequest!.key);
      say(scope, language, (_, c) => c.quoteStillValid); follow(scope, language);
      if (watch.current) watch.current.continued = null;
      return;
    }
    const refresh = fresh && (action.kind === 'approve' || action.kind === 'execute') && !action.disabled && (!live?.started || continuation && action.kind === 'approve');
    if (!refresh && (action.kind === 'approve' || action.kind === 'execute')) { presentReview(scope, language, continuation); return; }
    // Otherwise an execution of this workflow is the financial truth: follow it (recovery stays observation-only), never simulate over it.
    // KAN-109: a final unsent run (expired Review, insufficient gas) is simulated again, never followed as a dead "nothing was sent".
    if (currentExecution(view.progress) && action.kind !== 'simulate' && !unsentRefreshable(currentExecution(view.progress))) { follow(scope, language); return; }
    // The wallet is on another network than the workflow: the existing wallet network request comes first (nothing is simulated on the wrong chain).
    // The existing wallet network switch is offered in the chat; once the wallet reports the step's network, the Review continues by itself.
    if (offerReviewNetwork(scope, language, view)) return;
    if (view.simulationBlocked || (action.kind !== 'simulate' && !refresh) || action.disabled) {
      // P0 hotfix (production 2026-11-12: "the Assistant said it cannot start Review while the owner was executing"): a workflow that is executing
      // (a run, or a step-by-step workflow between its steps) is described with its status and next action, never refused as a Review.
      // KAN-158: a step that stopped with nothing sent is no execution: what its Review lacks (a wallet, the destination's ones) is said, with the way to it.
      if (workflowExecuting(view) && !stoppedStep(view)) { reportProgress(scope, language, action); return; }
      // BUILD-FLOFI-SECURITY-0016-WALLET-RECOVERY-001: only the destination's wallets are missing because they are still being read: said once,
      // and the review continues by itself when they are (never armed again from that same resume; never while the workflow executes, above).
      const loading = view.destinationLoading;
      if (loading && view.simulationBlocked === loading.reason && auto?.network === undefined) {
        resume.current = { scope, language, until: 'WALLETS', error: null, context: { workflowId: view.workflow.workflowId, revision: view.workflow.revision,
          account: view.wallet.account ?? null, chain: view.wallet.chain ?? null, network: loading.network } };
        say(scope, language, (_, c) => c.identifyingWallets(loading.network));
        return;
      }
      // Each piece in the message's own language: the blocked reason is a catalog key, never an English sentence inside Portuguese copy.
      const blocked = view.simulationBlocked, label = action.label, blockedIn = view.simulationBlockedIn, connect = !view.wallet.account;
      const reason = (language: ConversationLanguage) => blocked ? blockedIn?.(language) ?? translate(language, blocked) : translate(language, label);
      const destination = view.destinationWalletAction;
      say(scope, language, (language, c) => [c.reviewBlocked(reason(language)), destination
        ? { options: [translate(language, destination.label), ...destination.retry ? [translate(language, 'Try again')] : []] }
        : connect ? { options: [translate(language, 'Connect wallet')] } : {}]);
      return;
    }
    // BUILD-FLOFI-SECURITY-0016-WALLET-RECOVERY-001 (wallet-execution, chat and workflow reviews): a review FloFi continues by itself — after the
    // destination's wallets are read, a network switch, an applied edit or a runtime's answer — never starts a simulation that may ask the wallet
    // to sign in (FIX-07): it offers the Review, which the owner starts.
    if (auto && view.manualSimulation) {
      const network = auto.network, switched = auto.switched;
      say(scope, language, (_, c) => [network !== undefined ? c.walletsReadyReview(network) : switched !== undefined ? c.switchedReview(switched) : c.resumeReadyReview,
        { options: [c.review] }]);
      return;
    }
    const next = { scope, key: view.authorization.key, sawBusy: false, settled: false, language, continuation };
    reviewLock.current = next;
    if (fresh && lastReview.current) requote.current = { scope };
    if (!continuation) say(scope, language, (_, c) => sequence ? c.stepSimulatingNext(sequence.current) : fresh ? c.refreshing : c.reviewStarting);
    else if (!announced) say(scope, language, (language, c) => c.continuationRefreshing(translate(language, nextRequest!.next)));
    void Promise.resolve().then(view.simulate).catch(() => undefined).finally(() => { if (reviewLock.current === next) { next.settled = true; setTick(n => n + 1); } });
  }
  // P12: how the whole-workflow simulation the chat started ended, said once: ready (its Review button opens the authorization), refused with the reason the
  // Simulate stage shows, or not possible for this workflow, which then goes on with its own step's simulation (the shell may have started it already).
  useEffect(() => {
    const asked = wholeWatch.current, view = latest.current.bridge, whole = view.wholeReview;
    if (!asked?.settled) return;
    if (asked.scope !== session.current || asked.key !== wholeKey(view)) { wholeWatch.current = null; return; }
    if (whole?.state === 'RUNNING' || whole?.state === 'NONE') return;
    if (!whole) {
      // The shell's own fallback starts in this same commit: its answer is awaited before anything else is started.
      if (!asked.handed) { asked.handed = true; setTimeout(() => setTick(n => n + 1), 50); return; }
      wholeWatch.current = null;
      if (view.source.state.busy) { reviewLock.current = { scope: asked.scope, key: view.authorization.key, sawBusy: true, settled: false, language: asked.language, continuation: false }; return; }
      startReview(asked.scope, asked.language, false, false, {});
      return;
    }
    wholeWatch.current = null;
    const reason = whole.reason;
    if (whole.state === 'READY') say(asked.scope, asked.language, (_, c) => [c.wholeReady, { options: [c.review] }]);
    else if (whole.state === 'REFUSED' && reason) say(asked.scope, asked.language, (language, c) => [c.reviewFailed(reason(language)), { options: [c.review] }]);
  });
  useEffect(() => {
    const current = reviewLock.current;
    if (!current) return;
    if (bridge.source.state.busy) { current.sawBusy = true; return; }
    if (!current.sawBusy && !current.settled && bridge.authorization.key === current.key) return;
    reviewLock.current = null;
    if (current.scope !== session.current) return;
    // MASTER-003 P06: this simulation was started here, with its reason: the Review it brought is presented now, once, never again as one the runtime renewed.
    if (watch.current && bridge.source.kind === 'public') watch.current.inPlace = requotedOf(bridge.source.state);
    presentReview(current.scope, current.language, current.continuation);
  });

  // ── Confirmation, execution and follow-up ──────────────────────────────────────────────────────────────────────────────────────────
  /** Follows the current execution in the chat from its durable record (announcing its phases), and offers only what the record allows. */
  function follow(scope: number, language: ConversationLanguage, auto = false) {
    const live = currentExecution(latest.current.bridge.progress), previous = watch.current;
    // Following the same run again (a status check, a closed question) keeps what this conversation already did with it: the continuation it
    // asked about, the fresh Review it prepared, and whether the owner started it here.
    const same = Boolean(previous && previous.scope === scope && previous.runKey !== null && previous.runKey === (live?.runKey ?? null));
    watch.current = { scope, language, phase: null, runKey: live?.runKey ?? null, continued: same ? previous!.continued : null, auto: auto || Boolean(same && previous!.auto),
      requoted: same ? previous!.requoted : undefined, inPlace: same ? previous!.inPlace : requotedOf(latest.current.bridge.source.state) };
    setTick(n => n + 1);
  }
  /** The next request's own fresh Review, read-only (the runtime re-quotes the remaining request of the same run), then one question. */
  function requoteNext(scope: number, language: ConversationLanguage, next: NonNullable<ReturnType<typeof executionContinuation>>, ownerBound: boolean) {
    const view = latest.current.bridge;
    const lock = { scope, key: view.authorization.key, sawBusy: false, settled: false, language, continuation: true };
    reviewLock.current = lock;
    if (lastReview.current) requote.current = { scope };
    say(scope, language, (language, c) => ownerBound ? c.ownerBoundNext(translate(language, next.done), translate(language, next.next)) : c.continuationRefreshing(translate(language, next.next)));
    void Promise.resolve().then(view.simulate).catch(() => undefined).finally(() => { if (reviewLock.current === lock) { lock.settled = true; setTick(n => n + 1); } });
  }
  function execute(scope: number, language: ConversationLanguage, binding: ReviewBinding) {
    const view = latest.current.bridge, controls = view.controls;
    setQuestion(null);
    if (currentExecution(view.progress)?.started && !['simulate', 'approve', 'execute'].includes(projectCanvasAction(controls.current, controls).kind)) { follow(scope, language); return; }
    // Re-project at the answer, exactly as the Canvas CTA does at its click: an expired or replaced Review never starts.
    const action = projectCanvasAction(controls.current, controls);
    if (bindingIssue(binding, view) || action.disabled || (action.kind !== 'approve' && action.kind !== 'execute')) {
      say(scope, language, (language, c) => [c.reviewNotApprovable(translate(language, action.label)), { options: [c.review] }]); return;
    }
    // BUILD-FLOFI-BRIDGE-LIVE-FIX-003: FloFi says it is preparing the wallet request only once an authorization or request actually began; a start
    // the controls refuse at once says why, and nothing claims a wallet request that never opened.
    // BUILD-FLOFI-EXECUTION-PERFORMANCE-001: when the person's FloFi wallet (Privy) will sign, the chat accepts the Review only once Privy can sign with
    // it here — the same check as the Canvas Authorize — so no short-lived Review is accepted, begun or claimed for a wallet that cannot show it.
    // BUILD-FLOFI-E2E-RELIABILITY-001: once a request of this run landed, a refusal concerns the next request only (never "nothing was sent").
    const notStarted = (c: Copy, reason: string) => currentExecution(view.progress)?.started ? c.continueFailed(aboutNextRequest(reason)) : c.executionNotStarted(reason);
    const account = view.wallet.account;
    if (floFiWalletRefusal(account, language, false)) { say(scope, language, (language, c) => [notStarted(c, floFiWalletRefusal(account, language, false) ?? ''), { options: [c.review] }]); return; }
    const startError = view.source.state.error, startRequote = requotedOf(view.source.state), started = controls.authorize();
    if (!started.started) {
      const issue = started.issue ?? 'Execution cannot begin with the current wallet or execution state. Check this workflow\'s simulation.';
      say(scope, language, (language, c) => [notStarted(c, translate(language, issue)), { options: [c.review] }]); return;
    }
    say(scope, language, (_, c) => c.executing);
    const live = currentExecution(view.progress);
    watch.current = live?.started
      ? { scope, language, phase: null, runKey: live.runKey, continued: null, requoted: watch.current?.requoted, auto: true, inPlace: startRequote,
        continuing: { error: startError, cleared: startError === null, active: false, idle: 0, fingerprint: live.fingerprint, requoted: startRequote } }
      : { scope, language, phase: null, runKey: null, continued: null, auto: true, inPlace: startRequote, start: { error: startError, active: false, idle: 0, requoted: startRequote } };
  }
  function answer(scope: number, open: Question, text: string) {
    const language = open.language, verdict = classifyAnswer(text, open.open.kind), view = latest.current.bridge;
    if (open.open.kind === 'NEXT_STEP') return false;
    if (open.open.kind === 'RESOLVE_PROPOSAL') {
      const { workflowId, revision, command } = open.open, now = latest.current;
      const pending = now.workflow.pending;
      // Applied or discarded on the Canvas, replaced by another proposal, or the workflow changed since: nothing is left to decide here.
      if (!pending || JSON.stringify(pending.command) !== command || now.state.workflow.workflowId !== workflowId || now.state.workflow.revision !== revision) {
        setQuestion(null); say(scope, language, (_, c) => [c.proposalGone, { options: [c.review] }]); return true;
      }
      if (verdict === 'UNCLEAR') { say(scope, language, (_, c) => [c.unclear, { options: [c.applyEdit, c.discardEdit] }]); return true; }
      setQuestion(null);
      if (verdict === 'NO') { now.workflow.dismissProposal(); say(scope, language, (_, c) => [c.proposalDiscarded, { question: c.nextQuestion, options: [c.addAnother, c.review] }]); return true; }
      if (!pending.valid) { now.workflow.dismissProposal(); say(scope, language, (language, c) => [c.editRefused(translate(language, 'This change cannot be applied to the current workflow.')), { options: [c.review] }]); return true; }
      now.workflow.applyProposal();
      say(scope, language, (_, c) => [c.editApplied, { question: c.nextQuestion, options: [c.addAnother, c.review] }]);
      return true;
    }
    if (open.open.kind === 'RESOLVE_EDIT') {
      const { nodeId, workflowId, revision, draft } = open.open;
      const workflow = latest.current.state.workflow;
      const current = view.pendingEdits?.find(edit => edit.nodeId === nodeId);
      if (workflow.workflowId !== workflowId || !current) {
        setQuestion(null);
        say(scope, language, (language, c) => [c.editRefused(translate(language, 'This edit is no longer pending.')), { options: [c.review] }]);
        return true;
      }
      if (workflow.revision !== revision || current.draft !== draft) { startReview(scope, language); return true; }
      if (verdict === 'UNCLEAR') { say(scope, language, (_, c) => [c.unclear, { options: current.setup ? [c.applyEdit] : [c.applyEdit, c.discardEdit] }]); return true; }
      setQuestion(null);
      if (current.setup && verdict === 'NO') { say(scope, language, (language, c) => c.draftKept(current.step, translate(language, current.action))); return true; }
      const refused = view.resolveEdit ? view.resolveEdit(nodeId, verdict === 'YES') : 'This edit is no longer pending.';
      if (refused) { say(scope, language, (language, c) => [c.editRefused(translate(language, refused)), { options: [c.review] }]); return true; }
      say(scope, language, (_, c) => verdict === 'YES' ? c.editApplied : c.editDiscarded);
      resume.current = { scope, language, until: 'EDIT', error: null, nodeId };
      setTick(n => n + 1);
      return true;
    }
    if (verdict === 'NO') {
      setQuestion(null);
      // A run with a confirmed request is never described as "nothing was sent": only the next request was not.
      const started = Boolean(currentExecution(view.progress)?.started), next = started ? executionContinuation(view) : null;
      if (next) declined.current.add(next.key);
      say(scope, language, (language, c) => [started ? c.continueFailed(translate(language, 'You chose not to continue now.')) : c.declined, { options: [c.review] }]); return true;
    }
    const kind = open.open.kind;
    if (verdict === 'UNCLEAR') { say(scope, language, (_, c) => [c.unclear, { options: questionOptions(kind, c) }]); return true; }
    if (open.open.kind === 'CONFIRM_CONTINUE') {
      // Only the next never-attempted request of this same run, under the authority already accepted: the existing continuation gate decides.
      setQuestion(null);
      const live = currentExecution(view.progress);
      if (!view.controls.canContinue || live?.runKey !== open.open.runKey || live?.fingerprint !== open.open.fingerprint) { follow(scope, language, true); return true; }
      // BUILD-FLOFI-EXECUTION-PERFORMANCE-001: the same FloFi wallet check as the first request; the question stays open to answer again.
      const account = view.wallet.account;
      if (floFiWalletRefusal(account, language, true)) {
        setQuestion(open); say(scope, language, (language, c) => [c.continueFailed(floFiWalletRefusal(account, language, true) ?? ''), { options: [c.continueYes, c.executeNo] }]); return true;
      }
      say(scope, language, (_, c) => c.executing);
      const followed = watch.current?.scope === scope ? watch.current : null, startError = view.source.state.error;
      watch.current = { scope, language, phase: followed?.phase ?? null, runKey: live?.runKey ?? null, continued: followed?.continued ?? null, requoted: followed?.requoted, auto: true,
        inPlace: requotedOf(view.source.state),
        continuing: { error: startError, cleared: startError === null, active: false, idle: 0, fingerprint: live?.fingerprint ?? '', requoted: requotedOf(view.source.state) } };
      view.controls.request(true);
      return true;
    }
    const issue = bindingIssue(open.open.binding, view);
    if (issue) { setQuestion(null); say(scope, language, (_, c) => [c.invalidated[issue], { options: [c.review] }]); return true; }
    if (open.open.kind === 'CONFIRM_CONTINUE_REVIEW') {
      // The fresh Review belongs to one run: an answer after that run was replaced (another execution record) starts nothing.
      if (currentExecution(view.progress)?.runKey !== open.open.runKey) { setQuestion(null); say(scope, language, (_, c) => [c.invalidated.REVIEW_REPLACED, { options: [c.review] }]); return true; }
      execute(scope, language, open.open.binding); return true;
    }
    if (open.open.kind === 'CONFIRM_WORKFLOW') {
      const review = conversationReview(view);
      setQuestion({ open: { kind: 'CONFIRM_EXECUTION', binding: open.open.binding }, language });
      const account = short(open.open.binding.account), sequence = view.sequence, revision = view.workflow.revision;
      // Review round 3: a fresh Review of a run whose earlier request already landed (router/universal re-quote) never says nothing was sent.
      const landed = Boolean(currentExecution(view.progress)?.steps.some(step => step.operations.some(operation => operation.state === 'confirmed')));
      say(scope, language, (language, c) => [landed ? c.workflowConfirmedContinuing(revision, account) : c.workflowConfirmed(revision, account), {
        notes: [review.walletRequests.length ? c.walletRequests(review.walletRequests.map(item => translate(language, item)).join(', ')) : c.walletRequestsUnknown,
          // A 0x Gasless approval is one of the reviewed signatures listed above (never requested "only if" the allowance is short at execution).
          // MASTER-003 P06: so is the approval a swap's Review bound: it is listed above because it is needed.
          ...!review.gaslessSignatures && view.source.kind !== 'public' && (review.approvals.length || review.walletRequests.some(item => /^Approve\b/.test(item))) ? [c.approvalIfNeeded] : [],
          ...review.providerSteps.length ? [c.providerSettles(review.providerSteps.map(item => translate(language, item).toLowerCase()).join(', '))] : []],
        question: sequence ? c.executeStepQuestion(sequence.current, sequence.total) : c.executeQuestion, options: [c.executeYes, c.executeNo] }]);
      return true;
    }
    execute(scope, language, open.open.binding);
    return true;
  }
  /**
   * BUILD-FLOFI-AGENTIC-HARNESS-002 (P03): where the execution of the plan that is open stands, from its own record: the one in steps, or the one that was confirmed whole. Read only, and what is said keeps apart what was sent,
   * what was confirmed and what was reconciled. False: this page holds none, which says nothing of what was sent before.
   */
  function executionSaid(scope: number, language: ConversationLanguage): boolean {
    const view = latest.current.bridge, stands = (shown: ConversationLanguage) => executionStatusAnswer(view, 'OUTCOME', shown, Boolean(view.controls.checkFailed), null, Boolean(view.controls.requesting));
    if (stands(language)) {
      const check = view.controls.canCheck, stopped = !check && stoppedStep(view);
      say(scope, language, (shown, c) => { const said = stands(shown)!; return [said.text, { notes: said.notes, ...check ? { options: [c.checkStatus] } : stopped ? { options: [c.review] } : {} }]; });
      return true;
    }
    const own = view.workflowRun, run = own?.run, outcome = run ? runOutcome(run, own.error) : 'ENDED';
    if (!run || outcome === 'ENDED') return false;
    const names = (copilot.savedRecipients?.() ?? []).map(recipient => ({ label: recipient.label, address: recipient.address })), told = (shown: ConversationLanguage) => runConfirmation(run, outcome, shown, names, own.owner);
    say(scope, language, (shown, c) => { const said = told(shown); return said ? [said.text, { ...said.notes.length ? { notes: said.notes } : {}, ...said.explorer.length ? { explorer: said.explorer } : {} }]
      : c.statusInProgress(translate(shown, STEPS_COMPLETED, run.steps.filter(step => step.state === 'RECONCILED').length, run.steps.length)); });
    return true;
  }
  /** One answer, shown. Asked how an execution is going with none of the open plan's on this page ("my bridge is stuck", another day), it shows the latest ones of the wallet, each with what became of it. */
  async function presented(turn: Turn, reply: CopilotReply, language: ConversationLanguage): Promise<boolean> {
    const view = latest.current.bridge, { run, error } = view.workflowRun ?? {}, here = Boolean(currentExecution(view.progress)) || Boolean(run) && runOutcome(run!, error ?? null) !== 'ENDED';
    if (reply.journey !== 'STATUS' || !direct || here || !view.account || copilot.drafting()) return present(turn.scope, reply, language, cardsNow.current);
    // The Guardian cards the answer leaves behind close, as they do with any other answer.
    if (cardsNow.current.length) setGuardianCards([]);
    if (reply.text.trim()) append(turn.scope, { role: 'ai', text: reply.text, notes: reply.notes, options: reply.options, ...reply.agent || reply.markdown ? { rich: true } : {} });
    return (await accountAsk(turn, { area: 'ACTIVITY', op: 'LIST' }, { words: [], masks: [], tokens: [] }, language)).done;
  }
  function lifecycle(scope: number, request: NonNullable<ReturnType<typeof lifecycleRequest>>, language: ConversationLanguage) {
    const view = latest.current.bridge;
    if (request === 'REVIEW') { startReview(scope, language); return; }
    if (request === 'REFRESH') { startReview(scope, language, true); return; }
    if (request === 'ROUTE') { say(scope, language, (_, c) => c.anotherRoute); startReview(scope, language, true); return; }
    if (request === 'ADD') { setQuestion(null); extending.current = latest.current.state.workflow.workflowId; say(scope, language, (_, c) => c.addPrompt); return; }
    if (request === 'ADD_RECIPIENT') { setQuestion(null); say(scope, language, (_, c) => c.addRecipientPrompt); return; }
    if (request === 'MODIFY') {
      setQuestion(null);
      const empty = !actionable(latest.current.state.workflow), interprets = copilot.mayInterpret;
      say(scope, language, (_, c) => empty ? c.emptyWorkflow : interprets ? c.modifyPrompt : c.modifyOnCanvas); return;
    }
    if (request === 'UNDO') {
      const done = lastCommit.current && undoChatCommit(lastCommit.current);
      lastCommit.current = null; setQuestion(null);
      if (!done) { say(scope, language, (_, c) => c.undoUnavailable); return; }
      const workflow = latest.current.state.workflow;
      setQuestion({ open: { kind: 'NEXT_STEP', workflowId: workflow.workflowId, revision: workflow.revision }, language });
      say(scope, language, (_, c) => [c.undone, { question: c.nextQuestion, options: [c.addAnother, c.review] }]); return;
    }
    const live = currentExecution(view.progress);
    if (request === 'STATUS') {
      if (!live) { if (!executionSaid(scope, language)) say(scope, language, (_, c) => c.statusUnavailable); return; }
      if (view.controls.canCheck) { say(scope, language, (_, c) => c.statusChecking); view.controls.checkStatus(); }
      follow(scope, language); return;
    }
    // EXECUTE outside its question: execution needs a fresh Review and two explicit answers.
    if (live && !['simulate', 'approve', 'execute'].includes(projectCanvasAction(view.controls.current, view.controls).kind)) { follow(scope, language); return; }
    say(scope, language, (_, c) => [c.executeNeedsReview, { options: [c.review] }]);
  }

  /**
   * BUILD-FLOFI-AGENTIC-INTELLIGENCE-001: a journey step the agent named. It is the model's reading, not the owner's exact answer, so it never
   * reverts a change and never starts a simulation that may open a wallet request by itself (FIX-07): FloFi offers the button, which the owner
   * chooses. Every other step runs FloFi's own journey, exactly as for the phrases it recognizes.
   */
  function journey(scope: number, step: CopilotAgentLifecycle, language: ConversationLanguage) {
    // BUILD-FLOFI-AI-ORCHESTRATION-001: what it would cost and what keeps it from going on are read from FloFi's own facts, here. Nothing starts, and the turn already keeps its line of it.
    if (step === 'COSTS') {
      const now = latest.current, estimate = planCosts(now.state.workflow, { evm: wallet.account ?? null, solana: copilot.solanaOwner?.() ?? null }), facts = { ...assistantSimulation(now.bridge, { workflow: now.state.workflow, context: now.context }), ...estimate ? { estimate } : {} }, steps = workflowSteps(now.state.workflow, now.context);
      keeping(OWN_LINE.COSTS, () => say(scope, language, (language, c) => { const answered = answerReadOnly({ kind: 'COSTS', target: null, amount: null }, facts, steps, language);
        return [answered.text, { ...answered.notes.length ? { notes: answered.notes } : {}, ...answered.offerSimulation ? { options: [c.review] } : {} }]; }));
      return;
    }
    if (step === 'BLOCKER') { keeping(OWN_LINE.BLOCKER, () => sayBlocked(scope, language)); return; }
    if (step === 'UNDO') { say(scope, language, (_, c) => lastCommit.current ? [c.undoOffer, { options: [c.undo] }] : c.undoUnavailable); return; }
    // It is read from the record and said, and the check that may move it runs beside. What it finds is said when it is something else than this.
    if (step === 'STATUS' && executionSaid(scope, language)) {
      const { controls } = latest.current.bridge;
      if (controls.canCheck && currentExecution(latest.current.bridge.progress)) { controls.checkStatus(); follow(scope, language); watch.current = { ...watch.current!, phase: conversationExecution(latest.current.bridge)?.phase ?? null }; }
      return;
    }
    // Another quote or route of a request that was sent would be a second one. Where it stands is the answer. A step that stopped with nothing sent is no request: its fresh Review is the way on.
    if (step === 'REFRESH' || step === 'ROUTE') {
      const view = latest.current.bridge, { run, error } = view.workflowRun ?? {}, underway = workflowExecuting(view) && !stoppedStep(view) || Boolean(run) && (['PENDING', 'UNKNOWN'].includes(runOutcome(run!, error ?? null)) || runOutcome(run!, error ?? null) === 'OPEN' && sentAny(run!));
      if (underway && executionSaid(scope, language)) return;
    }
    if (step !== 'STATUS' && latest.current.bridge.manualSimulation) { say(scope, language, (_, c) => [c.resumeReadyReview, { options: [c.review] }]); return; }
    lifecycle(scope, step, language);
  }

  /** The blocker the Simulate panel shows, in either language: its title and sentence are catalog keys, each translated and joined as `{0}: {1}` (never an English piece in Portuguese). */
  function blockerSaid(blocker: ActiveBlocker): (language: ConversationLanguage) => string {
    const facts = blockerExplanation(blocker), started = Boolean(blocker.started || currentExecution(latest.current.bridge.progress)?.started);
    const said = (language: ConversationLanguage) => facts ? translate(language, facts.text, ...facts.parameters.map(value => translate(language, value)))
      : translate(language, '{0}: {1}', translate(language, blocker.title), blocker.messageIn?.(language) ?? translate(language, blocker.message));
    // A run whose request already landed is never told "nothing was sent": only this request was not.
    return language => started ? aboutNextRequest(said(language)) : said(language);
  }
  /** What keeps the plan from going on now: the panel's blocker, why no simulation can start, where its run stands, or that nothing does. */
  function sayBlocked(scope: number, language: ConversationLanguage) {
    const view = latest.current.bridge, { blocker, simulationBlocked: reason, simulationBlockedIn: reasonIn } = view, empty = !actionable(latest.current.state.workflow);
    if (blocker) { const said = blockerSaid(blocker); say(scope, language, said); return; }
    if (!empty && stoppedStep(view) && executionSaid(scope, language)) return;
    if (!empty && workflowExecuting(view)) { reportProgress(scope, language, projectCanvasAction(view.controls.current, view.controls)); return; }
    say(scope, language, (shown, c) => empty ? c.emptyWorkflow : reason ? c.reviewBlocked(reasonIn?.(shown) ?? translate(shown, reason))
      : [shown === 'PT' ? 'Nada impede este plano agora.' : 'Nothing is blocking this plan now.', { options: [c.review] }]);
  }

  // A confirmation that no longer binds (workflow, Review, wallet, network or quote changed) is retired as soon as FloFi sees it.
  useEffect(() => {
    const open = questionRef.current;
    if (open?.open.kind === 'RESOLVE_PROPOSAL') {
      // The owner applied or discarded the proposal on the Canvas (or another replaced it): the question has nothing left to decide.
      if (JSON.stringify(workflow.pending?.command ?? null) !== open.open.command) setQuestion(null);
      return;
    }
    if (open?.open.kind === 'RESOLVE_EDIT') {
      // The owner applied or discarded the edit on the Canvas: the question has nothing left to decide.
      const nodeId = open.open.nodeId;
      if (!bridge.pendingEdits?.some(edit => edit.nodeId === nodeId)) setQuestion(null);
      return;
    }
    if (!open || open.open.kind === 'NEXT_STEP') return;
    if (open.open.kind === 'CONFIRM_CONTINUE') {
      // BUILD-FLOFI-E2E-RELIABILITY-001: a Continue whose binding no longer holds (quote expired, wallet or network changed) is retired too.
      // An expired quote of a continuation the owner started here is re-quoted once by the follow-up (which says so); otherwise FloFi says why.
      if (bridge.controls.requesting || watch.current?.continuing) return;
      // Continued from its card or chat row: that action answered the question. The run stays followed; nothing reads as lapsed.
      const run = currentExecution(bridge.progress);
      if (!bridge.controls.canContinue && run?.runKey === open.open.runKey && run.fingerprint !== open.open.fingerprint) { setQuestion(null); setTick(n => n + 1); return; }
      const lapsed = bindingIssue(open.open.binding, bridge);
      if (!lapsed) return;
      setQuestion(null);
      if (!(watch.current?.auto && lapsed === 'QUOTE_EXPIRED' && bridge.source.kind === 'public'))
        say(session.current, open.language, (_, c) => [c.invalidated[lapsed], { options: [c.review] }]);
      setTick(n => n + 1);
      return;
    }
    // P0 hotfix (execution continuity): the owner already authorized this Review in Execute and its run started, or the whole workflow completed:
    // the question was answered by that action. It closes quietly — never a "no longer valid / review again" message about a step that ran.
    // P02: also while its binding still holds, or a finished workflow kept asking for its last step.
    if (bridge.sequence?.finished) { setQuestion(null); return; }
    // The conversation follows the run it asked about, wherever it was authorized, so the chat and the Canvas state the same progress.
    if (bridge.authorization.accepted && currentExecution(bridge.progress)?.started) { setQuestion(null); follow(session.current, open.language, true); return; }
    const issue = bindingIssue(open.open.binding, bridge);
    if (!issue) return;
    // P02: authorized in Execute, and its run is not on record yet: not a Review that lapsed. What follows decides (an answer here is still checked first).
    if (issue === 'REVIEW_UNAVAILABLE' && (bridge.controls.authorizing || bridge.controls.requesting)) return;
    setQuestion(null);
    say(session.current, open.language, (_, c) => [c.invalidated[issue], { options: [c.review] }]);
  });
  // Execution follow-up: each phase of the durable record once, and the next wallet request only as its own explicit question.
  useEffect(() => {
    const live = currentExecution(bridge.progress);
    // After a reload, an unresolved run restored from its durable record is announced once; its state is that record's, never this chat's.
    if (!watch.current && live?.restored && !isFinalExecutionResult(live) && restored.current !== live.runKey && direct) {
      restored.current = live.runKey;
      const language = spoken.current?.language ?? interfaceLanguage, check = bridge.controls.canCheck;
      say(session.current, language, (_, c) => [c.restored, check ? { options: [c.checkStatus] } : {}]);
      watch.current = { scope: session.current, language, phase: null, runKey: live.runKey, continued: null, inPlace: requotedOf(bridge.source.state) };
    }
    // KAN-158: a saved workflow reopened where one of its steps stopped says so once, with the Review of that step. Before, it opened in silence.
    if (!watch.current && live?.restored && restored.current !== live.runKey && direct && stoppedStep(bridge) && workflowPaused(bridge.workflowProgress, live, true)) {
      restored.current = live.runKey;
      executionSaid(session.current, spoken.current?.language ?? interfaceLanguage);
    }
    const followed = watch.current;
    if (!followed || followed.scope !== session.current) return;
    const language = followed.language, check = bridge.controls.canCheck;
    // BUILD-FLOFI-MAINNET-EXEC-002 review round 3: a refusal at the wallet hand-off, after begin had recorded the attempt (so neither this start
    // nor a continuation is still pending), that the runtime re-quoted in place: FloFi says why once and presents that fresh Review of the same
    // run, as at the start. Never "needs attention" for a request that was never sent, never a second simulation; the owner authorizes again.
    // It is presented only once the controls settled (the wallet request lock is released in the render after the re-quote lands; presenting
    // earlier would report "still working" and consume it), and only for the run this conversation started.
    const inPlace = requotedOf(bridge.source.state);
    const settled = !bridge.controls.authorizing && !bridge.controls.requesting && !bridge.source.state.busy;
    const ours = !followed.runKey || !inPlace?.runId || inPlace.runId === followed.runKey;
    if (inPlace && inPlace !== followed.inPlace && !followed.start && !followed.continuing && followed.auto && ours) {
      if (!settled) return;
      followed.inPlace = inPlace;
      // MASTER-003 P06: a swap the owner chose not to continue is never asked about again by itself: its Review waits on the Canvas.
      const next = bridge.source.kind === 'public' ? executionContinuation(bridge) : null;
      if (next && declined.current.has(next.key)) return;
      const earlier = Boolean(live?.steps.some(step => step.operations.some(operation => operation.state === 'confirmed')));
      if (live) followed.phase = conversationExecution(bridge)?.phase ?? followed.phase;
      say(followed.scope, language, (language, c) => earlier ? `${c.earlierRequestStays} ${translate(language, requotedMessage(inPlace.code))}` : translate(language, requotedMessage(inPlace.code)));
      // The swap only has to wait: its accepted Review stands, and so does the question about it.
      if (acceptedForSwap(bridge)) return;
      requote.current = { scope: followed.scope };
      startReview(followed.scope, language, false, earlier);
      return;
    }
    if (!live) {
      const start = followed.start, active = bridge.controls.authorizing || bridge.controls.requesting || Boolean(bridge.source.state.busy);
      if (start && bridge.source.state.error === null) start.cleared = true;
      if (start && active) { start.active = true; start.idle = 0; return; }
      // BUILD-FLOFI-CHAT-E2E-FIX-002: a start that ends with no execution record — a refused request (some runtimes keep the failure as their own
      // error, e.g. a balance too low) or an authorization that could not begin — is reported with the runtime's classified reason, never left
      // as "opening the wallet request". Nothing was sent: there is no execution record.
      // ADR-0010 (review CH1): the same for a run this conversation started and saw live with nothing submitted, which vanished from the
      // lifecycle (its only attempt abandoned) together with a new runtime error: that error is the start's refusal.
      const unsent = !start && followed.auto ? followed.unsent : undefined;
      const error = bridge.source.state.error, newError = Boolean(error) && (Boolean(start?.cleared) || error !== (start ?? unsent)?.error);
      const ended = !active && (bridge.controls.requestFailed || newError || Boolean(start && start.active) || Boolean(start && ++start.idle > 1));
      if (ended && (start || bridge.controls.requestFailed || Boolean(unsent) && newError)) {
        watch.current = null;
        // BUILD-FLOFI-MAINNET-EXEC-002 (review P1): the runtime already re-quoted this run in place (nothing was sent): FloFi says why once and
        // presents that fresh Review with what changed — it never simulates again over it, and the owner confirms it again.
        const rq = requotedOf(bridge.source.state);
        if (rq && rq !== start?.requoted && rq !== followed.inPlace) {
          say(followed.scope, language, language => translate(language, requotedMessage(rq.code)));
          requote.current = { scope: followed.scope };
          startReview(followed.scope, language);
          return;
        }
        // BUILD-FLOFI-BRIDGE-LIVE-FIX-003: a quote or state the execution boundary found changed (or expired) after the Review is re-quoted at once;
        // the fresh Review names its changes and needs its own confirmations. Nothing was sent, and the earlier run stays on record.
        if (error && newError && QUOTE_MOVED.test(error)) {
          say(followed.scope, language, (language, c) => c.quoteMoved(translate(language, simulationError(error))));
          requote.current = { scope: followed.scope };
          startReview(followed.scope, language);
          return;
        }
        const why = error && (newError || bridge.controls.requestFailed) ? simulationError(error) : bridge.controls.startIssue ?? null;
        say(followed.scope, language, (language, c) => [why ? `${c.executionStartFailed} ${translate(language, why)}` : c.executionStartFailed, { options: [c.review] }]);
      } else if (start && !active) setTick(n => n + 1);
      return;
    }
    if (followed.start) followed.start = undefined;
    // Review CH1: remembered only while nothing of this run left the wallet (no request submitted, confirmed, failed or uncertain yet).
    followed.unsent = live.steps.every(step => step.operations.every(operation => ['waiting', 'preparing', 'wallet'].includes(operation.state)))
      ? { runKey: live.runKey, error: bridge.source.state.error } : undefined;
    // BUILD-FLOFI-E2E-RELIABILITY-001: a continuation that ends without a new wallet request (the record's operations did not move) is reported
    // with its reason; a quote that moved or expired is re-quoted at once for the next request only. Nothing is resent, and the earlier
    // confirmed request is never described as "nothing was sent".
    // Another run than the one this follow-up began with: what was done for that run (and the permission to re-quote by itself) does not apply.
    if (followed.runKey && live.runKey && followed.runKey !== live.runKey) { followed.auto = false; followed.requoted = undefined; followed.continued = null; followed.runKey = live.runKey; }
    const going = followed.continuing;
    if (going) {
      const error = bridge.source.state.error, active = bridge.controls.authorizing || bridge.controls.requesting || Boolean(bridge.source.state.busy);
      if (error === null) going.cleared = true;
      if (live.fingerprint !== going.fingerprint) followed.continuing = undefined;
      else if (active) { going.active = true; going.idle = 0; return; }
      else {
        const newError = Boolean(error) && (going.cleared || error !== going.error);
        if (bridge.controls.requestFailed || newError || going.active || ++going.idle > 1) {
          followed.continuing = undefined;
          followed.requoted = executionContinuation(bridge)?.key ?? `${live.runKey}:${live.fingerprint}`;
          // The next request was re-quoted in place by the runtime (nothing new was sent): its fresh Review is presented, never simulated again.
          const rq = requotedOf(bridge.source.state);
          if (rq && rq !== going.requoted) {
            followed.inPlace = rq;
            say(followed.scope, language, (language, c) => `${c.earlierRequestStays} ${translate(language, requotedMessage(rq.code))}`);
            // MASTER-003 P06: the swap only has to wait: its accepted Review stands, and the same question comes back.
            if (acceptedForSwap(bridge)) { followed.requoted = undefined; followed.continued = null; setTick(n => n + 1); return; }
            requote.current = { scope: followed.scope };
            startReview(followed.scope, language, false, true);
            return;
          }
          if (error && newError && QUOTE_MOVED.test(error)) {
            const why = continuationReason(error);
            say(followed.scope, language, (language, c) => c.continuationRequote(why ? translate(language, why) : null));
            requote.current = { scope: followed.scope };
            startReview(followed.scope, language, false, true);
            return;
          }
          const why = error && (newError || bridge.controls.requestFailed) ? simulationError(error) : bridge.controls.startIssue ?? null;
          say(followed.scope, language, (language, c) => [c.continueFailed(why ? aboutNextRequest(translate(language, why)) : check ? c.checkThenContinue : c.reviewToContinue),
            { options: check ? [c.checkStatus] : [c.review] }]);
          return;
        }
        setTick(n => n + 1);
        return;
      }
    }
    const view = conversationExecution(bridge)!, phase = view.phase;
    // BUILD-FLOFI-WORKFLOW-FAST-CONTINUATION-001: a step that is done while a bridge before it settles is said once, whatever was said of its own confirmation.
    const settles = live.bridgeSettles === true && !followed.bridgeSettles;
    if (phase !== followed.phase || settles) {
      followed.phase = phase; followed.runKey = live.runKey; if (settles) followed.bridgeSettles = true;
      // P0 hotfix (one progress truth): in a step-by-step workflow the run covers one step, so its own count ("0 of 1 actions completed") is
      // replaced by the whole workflow's ("1 of 2 steps completed"), the numbers Execute and the Dashboard show. Each piece is translated in the
      // message's own language and joined as `{0}. {1}` (never an English label inside Portuguese).
      const whole = bridge.sequence && bridge.workflowProgress ? bridge.workflowProgress : null;
      const status = (language: ConversationLanguage) => whole && (phase === 'EXECUTING' || phase === 'RECONCILING' || phase === 'COMPLETED')
        ? translate(language, '{0}. {1}', translate(language, view.label), `${translate(language, STEPS_COMPLETED, whole.completed, whole.total)}.`)
        : translate(language, '{0}. {1}', translate(language, view.label), translate(language, view.message));
      // BUILD-FLOFI-JUPITER-PERPS-HACKATHON-001 (Build C): a Jupiter Perps run is worded by what its durable record proves (said once per phase,
      // like every run): a position is opened or closed only once the reconciler verified the transaction and the position account.
      const perpsRecord = bridge.source.kind === 'solana-perps' && bridge.source.state.record?.id === live.runKey ? bridge.source.state.record : null;
      // A submit whose answer never arrived: the shell's lifecycle reads the still-PREPARED attempt as uncertain, and so does the chat.
      const perpsUnknown = perpsRecord?.attempt?.state === 'PREPARED' && view.operations.some(operation => operation.state === 'uncertain');
      const perps = (language: ConversationLanguage) => perpsRecord ? jupiterPerpsConfirmation(perpsRecord, language, perpsUnknown) : null;
      if (perpsRecord && perps(language) && phase !== 'AWAITING_WALLET' && phase !== 'EXECUTING') {
        const final = phase === 'COMPLETED' || phase === 'PARTIAL' || phase === 'FAILED';
        if (final) watch.current = null;
        const pages = view.operations.filter(operation => operation.explorer && /^https:\/\//.test(operation.explorer)).slice(0, 1);
        const startNew = final && view.final && Boolean(bridge.startNewWorkflow);
        say(followed.scope, language, (language, c) => { const m = perps(language)!, opened = JUPITER_PERPS_FINAL_STATUSES.includes(m.status) && m.status !== 'FAILED_OR_REJECTED';
          const options = [...opened ? [jupiterPerpsPositionsPrompt(language)] : [], ...phase === 'UNCERTAIN' && check ? [c.checkStatus] : [], ...startNew ? [c.startNew] : []];
          return [m.text, { ...m.notes.length ? { notes: [...m.notes] } : {}, ...options.length ? { options } : {},
            ...pages.length ? { explorer: pages.map(operation => ({ url: operation.explorer!, label: translate(language, 'View transaction') })) } : {} }]; });
        return;
      }
      if (phase === 'AWAITING_WALLET') say(followed.scope, language, language => translate(language, 'Confirm or decline the reviewed request in your wallet.'), 'flofi', { executionNotice: true });
      else if (phase === 'UNCERTAIN') say(followed.scope, language, (language, c) => [status(language), check ? { options: [c.checkStatus] } : {}]);
      else if (phase === 'COMPLETED' || phase === 'PARTIAL' || phase === 'FAILED' || phase === 'REFUNDED') {
        watch.current = null;
        // BUILD-FLOFI-V2-CHAT-EXECUTION-UX-004: the final message links each transaction this run submitted (its public explorer page).
        const pages = view.operations.filter((operation, at, all) => operation.explorer && /^https:\/\//.test(operation.explorer)
          && all.findIndex(other => other.explorer === operation.explorer) === at).slice(0, 8);
        const explorer = (language: ConversationLanguage) => pages.map(operation => ({ url: operation.explorer!,
          label: pages.length === 1 ? translate(language, 'View transaction') : `${translate(language, 'View transaction')} · ${translate(language, operation.title)}` }));
        // BUILD-FLOFI-CHAT-E2E-FIX-002: a completed step of a sequence is not the workflow's result. The next step gets its own fresh Review once
        // the shell records this step's reconciled delivery (`handover`); a step that did not complete stops the sequence there.
        const sequence = bridge.sequence;
        if (sequence && phase === 'COMPLETED' && sequence.current < sequence.total) { handover.current = { scope: followed.scope, language, from: sequence.current, waiting: false }; setTick(n => n + 1); return; }
        if (sequence && phase === 'COMPLETED') { offerNextSteps(followed.scope, language, language => [completedSequenceText(language, sequence, executionEffect(live, language)), [], explorer(language)], true); return; }
        if (!sequence && phase === 'COMPLETED' && view.final) { offerNextSteps(followed.scope, language, (language, c) => { const did = executionConfirmation(live, language);
          // What the record still asks of the owner (an allowance that remains) is part of the status sentence: said beside the other one too.
          return [did ?? status(language), did ? (live.evidence?.attention ?? []).map(item => translate(language, item)) : [c.finished], explorer(language)]; }); return; }
        const startNew = view.final && Boolean(bridge.startNewWorkflow), again = stoppedStep(bridge);
        // KAN-158: why the step was not sent, as its record proves it, in place of the general sentence.
        const why = sequence && live.steps.some(step => step.operations.some(operation => operation.state === 'not-submitted' && operation.reason)) ? projectLiveExecutionResult(live).notes.at(-1) : undefined;
        say(followed.scope, language, (language, c) => [why ? translate(language, '{0}. {1}', translate(language, view.label), translate(language, why.text, ...why.args)) : status(language), { ...sequence ? { notes: [c.stepStopped(sequence.current, sequence.total)] } : startNew ? { notes: [c.finished] } : {},
          ...again || startNew ? { options: [...again ? [c.review] : [], ...startNew ? [c.startNew] : []] } : {}, ...pages.length ? { explorer: explorer(language) } : {} }]);
        return;
      } else if (phase === 'RECONCILING') {
        if (whole || live.bridgeSettles) say(followed.scope, language, language => status(language), 'flofi', { executionNotice: true });
        else { const message = live.message; say(followed.scope, language, language => translate(language, message), 'flofi', { executionNotice: true }); }
      }
    }
    const continuation = `${live.runKey}:${live.fingerprint}`, next = executionContinuation(bridge);
    // Owner-bound networks: a Continue under the approval's Review can never start the swap, so it is not offered; the swap's own fresh Review
    // is prepared once (read-only) for a continuation the owner started here, and asked with one question.
    const ownerBoundNext = Boolean(next && ownerBoundRun(bridge));
    if (ownerBoundNext && bridge.controls.canContinue && !questionRef.current && !reviewLock.current && followed.auto && followed.requoted !== next!.key &&
        !declined.current.has(next!.key) && !bridge.source.state.busy && !bridge.controls.requesting && !otherRunWallet(bridge)) {
      followed.requoted = next!.key; requoteNext(followed.scope, language, next!, true);
      return;
    }
    if (!ownerBoundNext && bridge.controls.canContinue && !bridge.controls.authorizing && followed.continued !== continuation && !questionRef.current && !(next && declined.current.has(next.key))) {
      const binding = reviewBinding(bridge);
      if (!binding) return;
      followed.continued = continuation;
      setQuestion({ open: { kind: 'CONFIRM_CONTINUE', binding, runKey: live.runKey, fingerprint: live.fingerprint }, language });
      // BUILD-FLOFI-E2E-RELIABILITY-001: name what landed (an approval is never the action itself) and what has not been sent yet.
      say(followed.scope, language, (language, c) => [next ? c.continueAfter(translate(language, next.done), translate(language, next.next), next.approval) : c.continueQuestion,
        { options: [c.continueYes, c.executeNo] }]);
      return;
    }
    // BUILD-FLOFI-E2E-RELIABILITY-001: the earlier request landed but its Review can no longer start the next one (the quote expired while the
    // approval confirmed, or a fresh quote awaits its Review). FloFi prepares the next request's own fresh Review once (read-only) and asks once;
    // it never re-offers the same continuation after the owner declined it, and never repeats the landed request.
    if (bridge.source.kind === 'public' && followed.auto && next && live.state === 'active' && live.matchesWorkflow !== false && !bridge.controls.canContinue &&
        !questionRef.current && !reviewLock.current && followed.requoted !== next.key && !declined.current.has(next.key) &&
        !bridge.source.state.busy && !bridge.controls.requesting && !bridge.controls.authorizing) {
      const action = projectCanvasAction(bridge.controls.current, bridge.controls);
      if ((action.kind === 'simulate' || action.kind === 'approve') && !action.disabled) {
        followed.requoted = next.key;
        const expired = reviewExpired(bridge);
        if (action.kind === 'simulate') say(followed.scope, language, (language, c) => c.continuationRequote(expired ? translate(language, continuationReason('QUOTE_EXPIRED')!) : null));
        requote.current = { scope: followed.scope };
        startReview(followed.scope, language, false, true);
      }
    }
  });

  // BUILD-FLOFI-V2-CHAT-EXECUTION-UX-004: the whole-workflow run's outcome, said once in the conversation without being asked — read from the run's
  // record only (completed only once every step reconciled; pending, partial, failed, declined and not-sent told apart). A completed run keeps
  // the existing next-step offer. Deterministic: no model call. Observation only: nothing is signed, sent, retried or resumed.
  useEffect(() => {
    const own = bridge.workflowRun, watched = runWatch.current;
    if (!own || !direct) return;
    if (!own.run) { watched.armed = OWNER_ACTIVE_RUN_PHASES.includes(own.phase); return; }
    const run = own.run, outcome = runOutcome(run, own.error), id = run.workflowRunId;
    const before = watched.seen.get(id) ?? (watched.armed ? 'OPEN' : undefined);
    watched.seen.set(id, outcome); watched.armed = false;
    if (before === undefined || before === outcome || !REPORTED_RUN_OUTCOMES.includes(outcome) || watched.said.has(`${id}:${outcome}`)) return;
    watched.said.add(`${id}:${outcome}`);
    const scope = session.current, language = spoken.current?.language ?? interfaceLanguage;
    const names = (copilot.savedRecipients?.() ?? []).map(recipient => ({ label: recipient.label, address: recipient.address }));
    const confirmation = (language: ConversationLanguage) => runConfirmation(run, outcome, language, names, own.owner);
    if (!confirmation(language)) return;
    if (outcome === 'COMPLETED') { offerNextSteps(scope, language, language => { const m = confirmation(language)!, waiting = guardianDue() ? copilot.guardiansWaiting?.() ?? [] : []; return [m.text, [...m.notes, ...waiting.length ? [translate(language, 'The position exists now. The Guardian you asked for is not created yet. Check it on its card and create it, or leave it.'), ...waitingLines(waiting, language)] : []], m.explorer]; }); return; }
    say(scope, language, language => { const m = confirmation(language)!; return [m.text, { ...m.notes.length ? { notes: m.notes } : {}, ...m.explorer.length ? { explorer: m.explorer } : {} }]; });
  }, [bridge.workflowRun?.run, bridge.workflowRun?.phase, bridge.workflowRun?.error, direct]);

  // BUILD-FLOFI-WORKFLOW-FAST-CONTINUATION-001: the bridge this conversation follows handed over before it reconciled: the next step goes on from here, once.
  const handedEarly = useRef<string | null>(null);
  useEffect(() => {
    const followed = watch.current, sequence = bridge.sequence, from = (sequence?.current ?? 0) - 1, key = `${session.current}:${bridge.workflow.workflowId}:${from}`;
    // The workflow went back to the bridge: when it goes on again, that is said again.
    if (sequence && !sequence.steps.some(step => step.state === 'SETTLING')) handedEarly.current = null;
    // The run followed is the bridge's only while the page shows no run of the step after it.
    if (!followed?.runKey || followed.scope !== session.current || handover.current || currentExecution(bridge.progress)?.runKey === followed.runKey || sequence?.steps[from - 1]?.state !== 'SETTLING' || handedEarly.current === key) return;
    handedEarly.current = key; watch.current = null;
    handover.current = { scope: followed.scope, language: followed.language, from, waiting: false };
    setTick(n => n + 1);
  });

  // BUILD-FLOFI-CHAT-E2E-FIX-002: the next step of a sequence is simulated (read-only) as soon as the shell recorded the previous step's reconciled
  // delivery; while that delivery is not proven yet, FloFi says so once and waits (observation only, nothing is resent).
  useEffect(() => {
    const next = handover.current, sequence = bridge.sequence;
    if (!next || next.scope !== session.current) return;
    if (!sequence) { handover.current = null; return; }
    const done = sequence.steps[next.from - 1], from = next.from;
    if (sequence.current > next.from || sequence.finished) {
      handover.current = null;
      // BUILD-FLOFI-WORKFLOW-FAST-CONTINUATION-001: a bridge that still settles delivered; it is not completed yet.
      say(next.scope, next.language, (language, c) => done?.state === 'SETTLING' && done.delivered ? c.stepDelivered(from, translate(language, done.action), shownAmount(done.delivered, language))
        : c.stepCompleted(from, sequence.total, done?.delivered ? shownAmount(done.delivered, next.language) : null));
      // P0 hotfix (execution continuity): the shell may already be simulating the next step (read-only, in Execute): its Review is presented
      // here once that simulation settles, never a second simulation and never "still working on the previous step".
      if (!sequence.finished && bridge.source.state.busy) {
        reviewLock.current = { scope: next.scope, key: bridge.authorization.key, sawBusy: true, settled: false, language: next.language, continuation: false };
        say(next.scope, next.language, (_, c) => c.stepSimulatingNext(sequence.current));
      } else if (!sequence.finished && bridge.manualSimulation) {
        // FIX-07 (production 2026-11-18: swap RECONCILED, bridge stuck on "Simulando o fluxo…"): the universal bridge's simulation starts with a
        // SIWE wallet sign-in, which only the owner's own action may open — auto-starting it outside a user gesture left the wallet prompt
        // suppressed and the simulation busy forever. FloFi says the step is ready; the owner's answer (Review) starts it.
        say(next.scope, next.language, (language, c) => [c.stepReadyNext(sequence.current), { options: [c.review] }]);
      } else if (!sequence.finished) startReview(next.scope, next.language);
      return;
    }
    if (sequence.awaitingDelivery && !next.waiting) { next.waiting = true; const check = bridge.controls.canCheck; say(next.scope, next.language, (_, c) => [c.awaitingDelivery(from), check ? { options: [c.checkStatus] } : {}]); }
  });
  // A Review blocked by the wallet's network or by an unapplied edit continues by itself once that is resolved; a failed switch is reported.
  useEffect(() => {
    const waiting = resume.current;
    if (!waiting || waiting.scope !== session.current) return;
    if (waiting.until === 'NETWORK') {
      const failed = bridge.networkError, notice = bridge.networkErrorNotice;
      if (failed && failed !== waiting.error) { resume.current = null; say(waiting.scope, waiting.language, (language, c) => c.switchFailed(notice ? translate(language, ...notice) : translate(language, failed))); return; }
      if (bridge.networkAction || bridge.source.state.busy) return;
      resume.current = null;
      if (!bridge.wallet.account) return;
      const network = bridge.walletNetwork ?? '';
      // Frontend-UX review: a review that will be offered (not started) is never announced as "continuing".
      if (bridge.manualSimulation) { startReview(waiting.scope, waiting.language, false, false, network ? { switched: network } : {}); return; }
      say(waiting.scope, waiting.language, (_, c) => c.switched(network));
      startReview(waiting.scope, waiting.language, false, false, {});
      return;
    }
    if (waiting.until === 'WALLETS') {
      if (bridge.destinationLoading) return;
      resume.current = null;
      const context = waiting.context!, view = latest.current.bridge;
      // A resume is for what was asked: another workflow revision, another wallet or another network drops it, and says so once (the chat promised
      // to continue). A wallet or network that only became known meanwhile (restored after a reload) is the same request.
      const changed = (was: string | null, now: string | null | undefined) => was !== null && (now ?? null) !== was;
      if (view.workflow.workflowId !== context.workflowId || view.workflow.revision !== context.revision || changed(context.account, view.wallet.account)
        || changed(context.chain, view.wallet.chain)) {
        say(waiting.scope, waiting.language, (_, c) => [c.walletsResumeDropped, { options: [c.review] }]);
        return;
      }
      startReview(waiting.scope, waiting.language, false, false, { network: context.network });
      return;
    }
    if (waiting.until === 'READY' ? bridge.runtimeChecking : bridge.pendingEdits?.some(edit => edit.nodeId === waiting.nodeId)) return;
    resume.current = null;
    startReview(waiting.scope, waiting.language, false, false, {});
  });

  // ── Messages ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
  const guidance = copilotHelp(copilot.mode) ?? 'This request could not be understood. Check the action, amount, asset and chain, then try again.';
  // BUILD-FLOFI-CLOAK-ACCESS-CHAT-001 (P05): the draft also records the FloFi account it was started in; it never resumes under another one.
  const privateContext = useRef<{ session: number; account: string | null; wallet: string | null; seed?: CloakSeed; edited?: CloakSeed } | null>(null);
  // Keep one actionable private draft. A correction invalidates the previous review.
  const dropPrivateCards = (only?: 'balance') => {
    const dropped = (m: { cloakCard?: { kind: string } }) => !!m.cloakCard && (!only || m.cloakCard.kind === only);
    setThread(old => old.messages.some(dropped) ? { ...old, messages: old.messages.filter(m => !dropped(m)) } : old);
  };
  /** The messages whose buttons can be pressed now: the last one, and the others of a turn that answered several things (`turnShown`). */
  const visible = (): readonly ChatMessage[] => shownMessages.current.filter(message => !isZoneNote(message));
  const pressable = (id: number): boolean => { const last = visible().at(-1); return last?.id === id || Boolean(turnShown && last && last.id <= turnShown.to && id >= turnShown.from); };
  /** What this message is, before it is shown: exactly one of the options on screen, and whether FloFi's own question is the last thing said. */
  function sentNow(text: string, options: SendOptions): Sent {
    const list = visible(), last = list.at(-1), offered = list.some(message => message.role !== 'you' && pressable(message.id) && [message, message.variants?.EN, message.variants?.PT].some(content => content?.options?.some(option => option === text || !message.verbatim && translate('PT', option) === text)));
    const open = questionRef.current?.open.kind, asks = open && (['EN', 'PT'] as const).flatMap(language => open === 'NEXT_STEP' ? [conversationCopy(language).addAnother, conversationCopy(language).startNew, conversationCopy(language).modify, conversationCopy(language).addRecipient, conversationCopy(language).review] : questionOptions(open, conversationCopy(language)).slice(0, 1));
    return { ...options, offered, underQuestion: Boolean(asks && last && last.role !== 'you' && last.id !== buttonOnly.current && last.options?.some(option => asks.includes(option))),
      underSlot: Boolean(last && (last.id === slotQuestion.current && (destination || buyBitcoin.current || perpsQuestion.current) || last.id === bitcoinBridgeAsk.current?.message)) };
  }
  async function send(raw: string, options: SendOptions = {}) {
    const text = raw.trim();
    if (!text || copilot.busy || lock.current) return;
    const sent = sentNow(text, options);
    const { request, message } = chatTransferMessage(text);
    const secret = mentionsPrivacyKey(text);
    // Any other secret keeps its existing handling and warning below.
    // BUILD-FLOFI-CLOAK-ACCESS-CHAT-001 (P05): a private draft belongs to the Solana wallet (Cloak runs on Solana only), not to an EVM account that
    // happens to be connected too: connecting MetaMask on Solana after its EVM account no longer looks like a wallet change.
    const wallet = copilot.solanaOwner?.() ?? null;
    // BUILD-FLOFI-CLOAK-ACCESS-CHAT-001 (P05): a draft started before any Solana wallet was connected carries no wallet authority; the first wallet
    // the person then connects in this same conversation takes it on, so connecting an eligible wallet keeps the draft. A draft that already
    // belonged to a wallet still goes with it when the wallet changes (below).
    // A draft already edited on its card (bound there to the wallet then shown) is not handed to whatever wallet sends next: it goes, as on a wallet change.
    if (privateContext.current && privateContext.current.session === session.current && privateContext.current.account === knownScope.current && privateContext.current.wallet === null && wallet
      && !privateContext.current.edited)
      privateContext.current = { ...privateContext.current, wallet };
    const context = privateContext.current;
    // Another wallet or conversation: the draft belonged to the earlier one and goes with it.
    // Except while its operation is executing in this conversation: that card is kept until it shows its outcome (answered below).
    if (context && (context.session !== session.current || context.account !== knownScope.current || context.wallet !== wallet) && !(context.session === session.current && privateOperationRunning())) {
      privateContext.current = context.session === session.current ? { session: session.current, account: knownScope.current, wallet } : null;
      dropPrivateCards();
    }
    if (privateContext.current) {
      const language = replyLanguage(request, interfaceLanguage, spoken.current, false).language;
      // The card of an operation that is executing is never replaced or removed: its prompts, outcome and reason are shown there.
      if (privateOperationRunning()) {
        privately(session.current, language, language => language === 'PT'
          ? 'Uma operação privada ainda está em andamento. Aguarde o resultado no cartão antes de alterar ou encerrar este rascunho.'
          : 'A private operation is still in progress. Wait for its result in the card before changing or leaving this draft.', 'ai');
        return;
      }
      if (/^[“"'‘]?(?:cancel|cancelar|exit|sair|leave|new request|novo pedido)(?:\s+(?:private\s+mode|do\s+modo\s+privado))?[”"'’]?[.!]?$/i.test(text)) {
        privateContext.current = null; dropPrivateCards();
        privately(session.current, language, language => language === 'PT' ? 'Modo privado encerrado. O rascunho foi removido.' : 'Private mode ended. The draft was removed.', 'ai');
        return;
      }
    }
    const privacy = requestsPrivacy(request || text) || /cloak_/i.test(text);
    const prior = privateContext.current?.edited ?? privateContext.current?.seed;
    if (privateContext.current && /^(?:what(?:'s| is| are) (?:the )?fees?|how much (?:does (?:it|that) cost|are the fees)|quais (?:são )?as taxas|qual (?:é )?a taxa|quanto custa(?: isso)?)[?.!]?$/i.test(text)) {
      privately(session.current, replyLanguage(request, interfaceLanguage, spoken.current, false).language, language => language === 'PT'
        ? 'Use Revisar no cartão privado para ver as taxas atuais antes de assinar. A revisão não envia fundos.'
        : 'Choose Review on the private card to check current fees before signing. Reviewing sends no funds.', 'ai');
      return;
    }
    const follow = privateContext.current ? privateTurn(text, prior, privacy) : undefined;
    if (secret || follow !== undefined || privacy) {
      // Keep confidential requests out of transcript persistence, exact grammar and agent context. Earlier proposals,
      // questions and drafts stay as they were: this reply creates nothing and discards nothing.
      const language = replyLanguage(request, interfaceLanguage, spoken.current, false).language;
      // BUILD-PRIVACY-004: where Cloak is compiled in, a supported request gets a Cloak card read locally, never by a model.
      // The card reviews and executes through the Cloak engine only; it can never become a public action.
      let cloak = !secret && !looksSecret(text) && process.env.FLOFI_CLOAK_REVISION
        ? follow === undefined ? parseCloakIntent(request || text) : follow : null;
      if (cloak?.kind === 'withdraw' && !cloak.recipient) cloak = resolvePrivateRecipient(text, cloak, copilot.savedRecipients?.() ?? []);
      if (cloak) {
        // A balance question opens private mode too. Preserve an existing draft across read-only questions.
        const draft = cloak.kind !== 'balance', open = !draft && !!prior && prior.kind !== 'balance';
        // P04: a deposit that does not say what and how much is asked for first, in the person's words; the card below already shows the access
        // steps (sign-in, wallet, unlock) so they can be done meanwhile. Nothing here reads a balance or prepares an operation.
        const ask = cloak.kind === 'deposit' && !cloak.next ? depositQuestion(cloak, language) : null;
        dropPrivateCards(open ? 'balance' : undefined);
        if (!open) privateContext.current = { session: session.current, account: knownScope.current, wallet, seed: cloak };
        append(session.current, { role: 'ai', language, cloakCard: cloak, text: open ? language === 'PT' ? 'Seu saldo privado está abaixo. O rascunho privado continua aberto.' : 'Your private balance is below. Your private draft is still open.'
          : !draft ? language === 'PT' ? 'Seu saldo privado está abaixo. Digite “sair” para voltar ao modo público.' : 'Your private balance is below. Type “exit” to return to public mode.'
          : ask ? ask + (language === 'PT' ? ' Nada é enviado sem a sua revisão e assinatura na carteira; digite “sair” para encerrar o modo privado.' : ' Nothing is sent until you review and sign it in your wallet; type “exit” to leave private mode.')
          : language === 'PT' ? 'Seu rascunho privado está abaixo. Nada é enviado sem a sua revisão e assinatura na carteira. No modo privado o FloFi não cria operações públicas; digite “sair” para encerrar.'
            : 'Your private draft is below. Nothing is sent until you review and sign it in your wallet. While private mode is on, FloFi creates no public actions; type “exit” to leave.' });
        return;
      }
      // In private mode an unrecognized message is never passed on as a public request. Say what happened and how to leave.
      const hidden = secret || looksSecret(text), unapplied = !!prior && prior.kind !== 'balance' && !hidden;
      // Do not leak a clarification to public chat after an ambiguous private request.
      if (privacy && !privateContext.current && process.env.FLOFI_CLOAK_REVISION) privateContext.current = { session: session.current, account: knownScope.current, wallet };
      privately(session.current, language, language => hidden ? copilotCopy(language).secret : unapplied ? language === 'PT'
        ? 'Isso não alterou o rascunho privado. Edite os campos no cartão ou digite “sair” para encerrar o modo privado. Nenhuma operação pública foi criada.'
        : 'That did not change the private draft. Edit the fields in the card, or type “exit” to leave private mode. No public action was created.'
        // Where private operations exist, a request FloFi could not read is not "unavailable": say what can be asked for.
        : process.env.FLOFI_CLOAK_REVISION ? language === 'PT'
          ? 'O FloFi não conseguiu preparar esse pedido de forma privada. Você quer consultar o saldo, depositar, enviar, sacar, trocar SOL ou agendar um pagamento? Informe uma operação e um ativo (SOL, USDC, USDT ou BRS) ou digite “sair” para voltar ao modo público. Nenhuma operação pública foi criada.'
          : 'FloFi could not prepare that privately. Do you want to check your balance, deposit, send, withdraw, swap SOL or schedule a payment? Give one operation and one asset (SOL, USDC, USDT or BRS), or type “exit” to return to public mode. No public action was created.'
        : privacyUnavailable(language), 'ai');
      return;
    }
    // BUILD-FLOFI-AI-ORCHESTRATION-001: a code that links Telegram is sent to the bot and nowhere else. The message that holds one is not kept, here or anywhere a model reads.
    if (copilot.agentic && copilot.agentic() !== false && holdsLinkCode(text)) {
      privately(session.current, replyLanguage('', interfaceLanguage, spoken.current, false).language, shown => shown === 'PT' ? 'Esse é um código do Telegram. Envie ao bot do FloFi no Telegram, não aqui.' : 'That is a Telegram code. Send it to the FloFi bot in Telegram, not here.', 'ai');
      return;
    }
    lock.current = true; setSending(true);
    const scope = session.current, turn: Turn = { scope, thread: threadKey.current };
    latestUserText.current = text;
    // The request is shown at once; FloFi's answer follows (catalog reads and interpretation can take a moment).
    // What a model may read of it later is known now: the figure of a balance button and a choice that says what the person holds are kept as the choice they were.
    const kept = copilot.keptInstead?.(text, sent.balance === true) ?? (sent.pressed || sent.offered ? crossingChosen(text) : null);
    setTurnShown(null); otherwiseAsked.current = false; flowLine.current = null; broughtNow.current = new Set(); unkept.current = kept ?? request;
    append(scope, { role: 'you', text, ...kept ? { recall: kept } : {} });
    // FloFi's confirmation that is open now. What is not an answer to it confirms nothing, and it is asked again after it.
    const confirming = questionRef.current?.open.kind === 'NEXT_STEP' ? null : questionRef.current, first = ids.current;
    // V2-UX-TRANSFERS-002: a quoted private message ("… with the message 'Pagamento do seu caderno'") is taken out of the request before the
    // grammar or the assistant reads it, and waits for this request's Send step (the person's own transcript keeps what they wrote).
    if (message) setPendingChatMessage(message);
    try {
      await handle(turn, request || text, sent);
      flowLine.current = null;
      if (turn.scope === session.current && copilot.agentic?.() === true) {
        await landed();
        // A button that only opens or starts something says nothing: the history still has what was pressed.
        if (unkept.current && turn.scope === session.current) note(OWN_LINE.PRESSED);
        if (confirming && questionRef.current === confirming && turn.scope === session.current) askAgain(turn.scope, confirming);
        if (ids.current > first) setTurnShown({ from: first, to: ids.current - 1 });
      }
    } finally {
      if (turn.scope === session.current && savedPerps.current) savedPerps.current = { ...savedPerps.current, after: text };
      if (turn.scope === session.current) { lock.current = false; setSending(false); unkept.current = ''; }
    }
  }
  /** Something said in a private exchange, or about a secret: no line of it is kept for a model. */
  const privately: typeof say = (...args) => keeping(null, () => say(...args));
  async function handle(turn: Turn, text: string, sent: Sent = TYPED) {
    const { scope } = turn, agent = copilot.agentReady ? await copilot.agentReady() : false;
    if (scope !== session.current) return;
    // P10 (BUILD-FLOFI-PRODUCT-FIX-010): the button that repeats the last swap stands for that exact request, in either language. What was swapped is private: a model is told that it was pressed.
    const repeated = sent.pressed || sent.offered ? swapButtonRequest(text) ?? crossingButtonRequest(text) : null, pressed = repeated && (optionChosen(text) ?? crossingChosen(text));
    if (repeated) { text = repeated.sentence; copilot.keepAmount?.(repeated.amount); }
    // P06: the choice offered beside an unfinished workflow answers for the request that was held with it.
    const waiting = held.current?.workflowId === latest.current.state.workflow.workflowId ? held.current : null, offered = (key: 'startSeparate' | 'addToThis') => text === conversationCopy('EN')[key] || text === conversationCopy('PT')[key];
    const separate = Boolean(waiting && offered('startSeparate'));
    if (waiting && offered('addToThis')) extending.current = waiting.workflowId;
    const resumed = waiting && (separate || offered('addToThis')) ? waiting : null, resumedNow = resumed !== null;
    if (resumed) { text = resumed.text; setPendingChatMessage(resumed.message); }
    held.current = null;
    if (agent && wroteIn.current) spoken.current = wroteIn.current();
    wroteIn.current = null;
    const shown = latest.current.state.workflow.workflowId;
    if (next.current?.after !== shown) next.current = { after: shown, workflow: emptyWorkflow(`workflow-${crypto.randomUUID()}`), asking: false };
    turnRef.current = { text, ...pressed ? { words: pressed } : {}, separate, base: next.current.workflow, ...agent ? { agent } : {} };
    // "0.01" after "how much?": the answer belongs where the question was asked, whatever its words.
    const answers = next.current.asking && (copilot.drafting() || copilot.holdsRequest?.() || Boolean(perpsQuestion.current));
    // An exact command (the deterministic grammar, English by design) is no evidence of the person's language: the conversation keeps its own.
    const exact = (() => {
      const now = latest.current;
      try { parseLocalCommand(text, now.state.workflow, now.context, wallet.account); return null; } catch (cause) { return cause instanceof Error ? cause.message : 'COMMAND_UNREADABLE'; }
    })(), exactCommand = exact === null;
    // BUILD-BITCOIN-WALLET-005 (P04): a list of payments the grammar read and refused says why, below; no reader of one transfer takes a part of it.
    const refusedList = exact !== null && /^BATCH_PAYMENT_[A-Z_]+$/.test(exact);
    // BUILD-FLOFI-AI-ORCHESTRATION-001: with a model reading the conversation, what the person types is its to understand, and no reader of phrases below runs before it. An action needs none: a button,
    // exactly an option FloFi offers now, an exact command, or a bare value for the question a guided flow of FloFi's just asked (`answering`).
    const structured = Boolean(sent.pressed || sent.offered || exactCommand || resumedNow), answering = sent.underSlot && (bareReply(text) || ecosystemOfAddress(text) !== null), reads = !agent || structured || answering;
    // A new operation beside a workflow that ended, settles or waits is read on its own: against an empty workflow, never as a change of that one.
    const beside = direct && Boolean(latest.current.bridge.leaveWorkflow && latest.current.bridge.standing)
      && (separate || extending.current !== shown && (answers ? !reads || !extendsCurrentWorkflow(text) : reads && asksForOperation(text) && !aboutCurrentWorkflow(text)));
    next.current.asking = beside;
    // A09: the person's conversational language (their words, or an explicit choice), whatever the interface shows; the interface's only as a fallback.
    // What they ask about the language itself is the model's to read, so here it is only the one they wrote in.
    const spokenNow = !reads ? detectLanguage(text) : null, said = reads ? replyLanguage(text, interfaceLanguage, spoken.current, exactCommand)
      : spoken.current?.chosen || !spokenNow ? { language: spoken.current?.language ?? interfaceLanguage, state: spoken.current } : { language: spokenNow, state: { language: spokenNow, chosen: false } }, chose = reads && !exactCommand && languageRequest(text) !== null;
    spoken.current = said.state;
    const language = said.language;
    /** P09: a message about the person's Guardians is FloFi's to answer from them, whatever else is open, and never a word about this workflow. */
    const guarding = exactCommand || !reads ? null : (agent ? copilot.asksGuardians?.(text, true) : copilot.asksGuardians?.(text)) ?? null, aboutFunds = () => reads && (agent ? copilot.asksPortfolio?.(text, true) : copilot.asksPortfolio?.(text)) === true;
    // An unfinished workflow is left only once it can be opened again.
    const built = Boolean(waiting && ('meta' in waiting && waiting.meta.prepared || waiting.fresh)), cards = built && settingUp(), planned = built && !latest.current.bridge.standing && actionable(latest.current.state.workflow);
    if (separate && (cards || planned || latest.current.bridge.standing === 'OPEN' || latest.current.bridge.standing === 'WALLET')) {
      const kept = !cards && await latest.current.bridge.keepWorkflow?.();
      if (scope !== session.current) return;
      if (!kept && (cards || planned || latest.current.bridge.standing === 'OPEN')) { held.current = waiting; say(scope, language, (_, c) => [c.notKept, { options: [c.startSeparate] }]); return; }
    }
    // The operation as FloFi already read it, with every answer given on the way: its last sentence ("2x") would not say it again.
    if (resumed) {
      setQuestion(null);
      const current = (command: Command) => ({ ...command, baseRevision: latest.current.state.workflow.revision }) as Command;
      if ('drafts' in resumed) placeDrafts(scope, { ...resumed, command: resumed.command && current(resumed.command) }); else commit(scope, current(resumed.command), resumed.meta);
      return;
    }
    const replace = reads && questionRef.current?.open.kind === 'RESOLVE_PROPOSAL' && purchaseSlots(text);
    if (replace) { dismissProposal(); setQuestion(null); }
    const open = questionRef.current;
    const catalogQuestion = reads ? swapCatalogQuestion(text) : null;
    if (catalogQuestion) {
      await ensureNetworkCatalog(true, catalogQuestion.chain);
      if (scope === session.current) say(scope, language, shown => swapCatalogAnswer(activeNetworkScope(), catalogQuestion, shown));
      return;
    }
    // BUILD-FLOFI-CONVERSATION-HISTORY-001: a restored destination or Buy Bitcoin question answers only in the plan and wallet it was asked in.
    const slotsHold = (() => {
      const bound = restoredSlots.current;
      if (!bound) return true;
      restoredSlots.current = null;
      const now = latest.current;
      if (!now.workflow.pending && JSON.stringify(planBinding(now.state.workflow, wallet.account ?? null)) === JSON.stringify(bound)) return true;
      buyBitcoin.current = null; setDestination(null);
      return false;
    })();
    if (direct && chose) {
      // "Reply in English" / "responda em português": confirmed in the chosen language; an open question keeps its answer buttons.
      const kind = open && open.open.kind !== 'NEXT_STEP' ? open.open.kind : null;
      say(scope, language, (shown, c) => [learningCopy(shown).language(language), kind ? { options: questionOptions(kind, c) } : {}]);
      return;
    }
    if (direct) {
      // P0 approved UX (board 07): while a blocker is active, "explain / why? / não entendi" explains THAT blocker, with the same facts as the panel.
      // It changes nothing else: an open question keeps its answer buttons, a promised auto-continue stays promised, and a clarification the model
      // is drafting still receives the message. A run whose request already landed is never told "nothing was sent": only this request was not.
      // BUILD-FLOFI-UNIFIED-COPILOT-001: right after a DeFi concept explanation, "não entendi" asks about that concept instead.
      if (reads && bridge.blocker && !guarding && isExplainRequest(text) && !copilot.drafting() && !copilot.explaining?.()) {
        const said = blockerSaid(bridge.blocker);
        const kind = open && open.open.kind !== 'NEXT_STEP' ? open.open.kind : null;
        say(scope, language, (language, c) => [said(language), kind ? { options: questionOptions(kind, c) } : {}]);
        return;
      }
      // BUILD-FLOFI-EXECUTION-UX-RELIABILITY-001 (CHAT-01): "Deu certo?", "Recebi os tokens?", "Preciso assinar novamente?" while this workflow's
      // execution is the subject are answered about THAT execution, from its record (read only), never as proposal authoring. An open question keeps
      // its answer buttons; a confirmation is never taken from these words.
      const asked = guarding || !reads ? null : executionQuestion(text);
      if (asked && !copilot.drafting()) {
        const kind = open && open.open.kind !== 'NEXT_STEP' ? open.open.kind : null, now = latest.current.bridge;
        const facts = (language: ConversationLanguage) => executionStatusAnswer(now, asked, language, Boolean(now.controls.checkFailed), kind,
          Boolean(now.controls.requesting));
        if (facts(language)) {
          const check = now.controls.canCheck;
          say(scope, language, (language, c) => { const answered = facts(language)!;
            return [answered.text, { notes: answered.notes, ...kind ? { options: questionOptions(kind, c) } : check ? { options: [c.checkStatus] } : {} }]; });
          return;
        }
      }
      // BUILD-FLOFI-PRODUCT-RELIABILITY-REVENUE-001 (A04/A05/A08): a question about this workflow, its current simulation, its costs, what it delivers
      // or whether it is worth it is answered from FloFi's own facts (the current revision's simulation only), read only: nothing is proposed or
      // changed. An open question keeps its answer buttons; without a current simulation FloFi offers to simulate (the existing Review answer).
      // BUILD-FLOFI-DEFI-INTELLIGENCE-001: "what fees have my positions earned?" is about the person's funds, not about this workflow's costs. Beside an open confirmation it is answered as
      // those questions are: it confirms nothing, and the question keeps its buttons.
      const own = !copilot.drafting() && (guarding === 'SEE' || aboutFunds());
      if (own && open && open.open.kind !== 'NEXT_STEP' && !beside && (guarding === 'SEE' || askedAloud(text) && !aboutLiquidity(text))) {
        unkept.current = '';
        const reply = await (agent ? copilot.respond(text, language, undefined, { structured }) : copilot.respond(text, language));
        if (scope !== session.current || reply?.code === 'COPILOT_CONVERSATION_ENDED') return;
        if (reply?.kind === 'ANSWER' && reply.text) {
          append(scope, { role: 'ai', text: reply.text, notes: reply.notes, options: questionOptions(open.open.kind, conversationCopy(language)), ...reply.markdown ? { rich: true } : {}, ...privateNotesOf(reply) });
          return;
        }
      }
      const read = copilot.drafting() || own || guarding || !reads ? null : readOnlyQuestion(text);
      if (read) {
        const kind = open && open.open.kind !== 'NEXT_STEP' ? open.open.kind : null, now = latest.current;
        const estimate = planCosts(now.state.workflow, { evm: wallet.account ?? null, solana: copilot.solanaOwner?.() ?? null }), facts = { ...assistantSimulation(now.bridge, { workflow: now.state.workflow, context: now.context }), ...estimate ? { estimate } : {} }, steps = workflowSteps(now.state.workflow, now.context);
        say(scope, language, (language, c) => { const answered = answerReadOnly(read, facts, steps, language);
          return [answered.text, { ...answered.notes.length ? { notes: answered.notes } : {}, ...kind ? { options: questionOptions(kind, c) } : answered.offerSimulation ? { options: [c.review] } : {} }]; });
        return;
      }
      // A new message (other than the offered network switch) replaces a Review the chat was waiting to continue.
      if (!offeredNetwork(text)) resume.current = null;
      // FloFi's open question takes the answer first; only an explicit answer to it does anything. BUILD-FLOFI-BRIDGE-LIVE-FIX-003: asking for a
      // fresh quote or another route instead closes the question (nothing was confirmed) and re-simulates.
      const step = reads || STEP_LABELS.has(text.toLowerCase()) ? lifecycleRequest(text) : null, recovery = open && open.open.kind !== 'NEXT_STEP' ? step : null;
      if (open && (recovery === 'REFRESH' || recovery === 'ROUTE')) { setQuestion(null); lifecycle(scope, recovery, language); return; }
      // P06: that question is about the workflow shown; a new operation is no answer to it (it confirms nothing), so it is never swallowed by it.
      // BUILD-FLOFI-AI-ORCHESTRATION-001: with a model reading, that question takes its own button, or a plain yes or no while it is the last thing said. Anything else is no answer to it: it goes on
      // below, confirms nothing, and the question is asked again after it (`askAgain`) unless what it did changed what was to be confirmed.
      if (open && open.open.kind !== 'NEXT_STEP' && !beside && (!agent || classifyAnswer(text, open.open.kind) !== 'UNCLEAR' && (sent.pressed ? askedBy(sent.from, open.open.kind) : sent.underQuestion))) { answer(scope, open, text); return; }
      // P0 hotfix (execution continuity): "continue" while this workflow executes asks where it stands (never a bare yes to "add or review").
      if (open?.open.kind === 'NEXT_STEP' && !guarding && step === 'REVIEW' && workflowExecuting(bridge)) { setQuestion(null); lifecycle(scope, 'REVIEW', language); return; }
      // A bare yes/no does not choose between "add another action" and "review": FloFi asks again, or closes its question.
      const bare = open && !guarding && (!agent || open.open.kind === 'NEXT_STEP' && sent.underQuestion && !copilot.drafting() && !callsOff(text)) ? classifyAnswer(text, 'CONFIRM_CONTINUE') : 'UNCLEAR';
      if (open && bare !== 'UNCLEAR') {
        setQuestion(bare === 'NO' ? null : open);
        const executed = open.open.kind === 'NEXT_STEP' && Boolean(open.open.executed), continuable = Boolean(finished.current?.continuable);
        if (bare !== 'NO' && executed) {
          say(scope, open.language, (shown, asked) => [afterExecution(asked, continuable, bridge),
            { options: nextOptions(asked, continuable, bridge, shown) }]);
          return;
        }
        say(scope, open.language, (_, asked) => [bare === 'NO' ? executed ? asked.closedAfterExecution : asked.declined : asked.nextQuestion,
          bare === 'NO' ? {} : { options: [asked.addAnother, asked.review] }]);
        return;
      }
      // BUILD-FLOFI-UNIFIED-COPILOT-001: while FloFi's own question is open, "continuar" resumes that request (the Copilot re-asks it); it is
      // never read as "review the workflow".
      const request = copilot.drafting() || guarding ? null : step;
      if (request) { lifecycle(scope, request, language); return; }
      if (bridge.networkAction && offeredNetwork(text)) { bridge.networkAction.request(); return; }
      // Offered options are matched in either language (the interface language may have changed since they were offered).
      if (bridge.destinationWalletAction) {
        const destination = bridge.destinationWalletAction;
        if (text === translate('EN', destination.label) || text === translate('PT', destination.label)) { void destination.run(); return; }
        if (destination.retry && (text === translate('EN', 'Try again') || text === translate('PT', 'Try again'))) { destination.retry(); return; }
      }
      if (text === translate('PT', 'Connect wallet') || text === 'Connect wallet') { bridge.connectWallet(); return; }
      if (text === conversationCopy('EN').checkStatus || text === conversationCopy('PT').checkStatus) { lifecycle(scope, 'STATUS', language); return; }
      // The option is matched in either language: its label carries no word that tells the reply language.
      if (text === conversationCopy('EN').startNew || text === conversationCopy('PT').startNew) {
        // P06: the next workflow of this same conversation; where the shell cannot leave a workflow in place, its own clean start.
        if (bridge.leaveWorkflow && bridge.standing === 'ENDED') { leave(); workflow.createNewWorkflow(); say(scope, language, (_, c) => c.newWorkflowReady); return; }
        if (bridge.startNewWorkflow) { bridge.startNewWorkflow(); return; }
      }
      // Closed also beside an unfinished workflow: a later "yes" to anything else must never confirm or authorize that one. "Review workflow" asks again.
      if (!agent || open?.open.kind === 'NEXT_STEP') setQuestion(null);
    }
    // BUILD-RH-002 / BUILD-BASE-001: catalog-network symbols resolve only in validated catalogs; load those the sentence names first.
    if (/\bsolana\b/i.test(text)) {
      const catalog = await loadSolanaAuthoringAssetCatalog();
      if (catalog.ok) registerSolanaDisplayCatalog(catalog.catalog); else clearSolanaDisplayCatalog();
    }
    await Promise.all(catalogNetworksNamed(text).map(network => ensureNetworkCatalog(false, network.chain)));
    if (scope !== session.current) return;
    const guardedBefore = cardsNow.current;
    setAutomation(null); setManage(null);
    // What is on screen of the person's Guardians stays while a model reads the message: "make it 1.8" is about it, and the answer says which cards are left (`guardianReply`).
    if (!agent) setGuardianCards([]);
    const now = beside ? { ...latest.current, state: { ...latest.current.state, workflow: turnRef.current!.base, error: null } } : latest.current;
    if (reads && text.toLowerCase() === 'explain') {
      dismissProposal();
      // Display the same authored actions as the canvas; the canonical scaffold stays untouched.
      const nodes = now.state.workflow.nodes.filter(node => !node.actionType.startsWith('mock-'));
      const summary = nodes.length ? summarize({ ...now.state.workflow, nodes }, now.context) : 'Your flow has no actions yet. Add an action to start building.';
      append(scope, { role: 'system', text: summary });
      return;
    }
    // BTC-NATIVE-001: "Compre 100 USDC em Bitcoin", "Buy $100 worth of native Bitcoin using USDC on Base": read deterministically, asked one field at a
    // time, and authored as the ordinary universal bridge command to Bitcoin (never a model's reading; never a wallet assumed as the BTC address).
    // BUILD-FLOFI-JUPITER-PERPS-HACKATHON-001: "Open a SOL long with 20 USDC collateral and 2x leverage", "Show my open perpetual positions",
    // "Close my SOL long position": read deterministically (never a model's reading), asked one missing field at a time.
    // V2 Build 001: a close FloFi asked "which kind of position?" about, answered with another kind (liquidity, lending), continues with the other
    // readers as the owner's request with that answer; nothing was read or prepared for Perps.
    // With a model reading, the guided flows below only go on with a question of their own; a new request reaches them in closed values (`guidedAsk`). Any other message leaves their questions behind.
    if (!sent.underSlot && guidedWords.current?.asked) guidedWords.current = { ...guidedWords.current, asked: undefined };
    if (!reads) { perpsQuestion.current = null; buyBitcoin.current = null; bitcoinBridgeAsk.current = null; pendingBudget.current = null; }
    if (sent.balance && answering) copilot.keepAmount?.(text);
    const perps = reads ? await perpsTurn(scope, text, language, now) : false;
    if (perps === true) { if (perpsQuestion.current === null) guidedWords.current = null; return; }
    // The reading that hands a message on puts the question's words beside it, for the readers below. A model has the conversation, and only what the person wrote.
    if (typeof perps === 'string' && !agent) text = perps;
    if (scope !== session.current) return;
    const requested = pendingBudget.current;
    pendingBudget.current = null;
    const sourceAnswer = requested && Object.values(UNIVERSAL_NETWORKS).find(n => n.source &&
      (n.name.toLowerCase() === text.toLowerCase() || n.key === text.toLowerCase() || n.key === 'arbitrum-one' && /^arbitrum$/i.test(text)));
    const purchase = requested && sourceAnswer && sourceAnswer.key !== 'bitcoin' && sourceAnswer.key !== 'avalanche' ? { ...requested, source: sourceAnswer.key } : !exactCommand && reads && purchaseBudget(text, selectedWallet === 'solana' ? 'solana' : bridge.walletNetwork ?? (wallet.chainId ? 'eip155:' + Number(wallet.chainId) : null));
    if (purchase) {
      buyBitcoin.current = null; setDestination(null); copilot.reset();
      if (!purchase.source && !purchase.ambiguous) pendingBudget.current = purchase;
      const quote = await comparePurchase(purchase).catch(() => null);
      if (scope !== session.current) return;
      say(scope, language, shown => explainPurchase(purchase, quote, shown), 'ai');
      return;
    }
    // An open Copilot draft keeps its own clarification (its answer may name Bitcoin); a new Bitcoin request is read once nothing is being drafted.
    // BUILD-BITCOIN-CROSSCHAIN-004-COMPLETION (P01): a Bitcoin-origin conversion (BTC → another network or asset) is read before a native send.
    if (reads && !exactCommand && !refusedList && !copilot.drafting() && bitcoinBridgeTurn(scope, text, language)) return;
    if (reads && !exactCommand && !refusedList && !copilot.drafting() && bitcoinSendTurn(scope, text, language)) return;
    if (reads && await buyBitcoinTurn(scope, text, language, now, exactCommand)) return;
    if (scope !== session.current) return;
    // UX-001: a one-word answer completes the pending exact Send with that destination; anything else starts a new request.
    let request = text;
    // Without a model, never pass a desired output through as an input. An unambiguous fixed input
    // can still be checked by the ordinary exact grammar. Never discard an address or extra terms.
    const fixed = !copilot.mayInterpret && !exactCommand ? purchaseSlots(text) : null;
    if (fixed) {
      const problem = purchaseIssue(text, language, { wallet: wallet.account });
      if (problem) { say(scope, language, shown => purchaseIssue(text, shown, { wallet: wallet.account }) ?? problem); return; }
      const simple = /^(?:(?:quero|i want to)\s+)?(?:comprar|compre|buy)\s+[\w.,]+\s+(?:[\w.]+\s+(?:em|into|to)|(?:with|com)\s+[\d.,]+)\s+[\w.]+,?\s+(?:(?:na\s+)?rede(?:\s+da)?|na|on)\s+([\w ]+)\.?$/i.exec(text);
      const network = simple && catalogNetworkOfChatName(simple[1]!);
      if (network && fixed.input && fixed.spend && financialIdentifiers(text).length === 0 && !/^[1-9]\d{0,2}[.,]\d{3}$/.test(fixed.spend)) {
        request = 'swap ' + fixed.spend.replace(',', '.') + ' ' + fixed.input + ' to ' + fixed.output + ' on ' + network.name;
      }
    }
    if (destination && slotsHold && /^\S+$/.test(text)) {
      const completed = completeSendDestination(destination.request, destination.network, text);
      // One word that is no address ("cancel", "Maria") answers nothing here: with a model reading, it is the person's next message like any other.
      if (!completed && !agent) { const before = ids.current; system(scope, language, SEND_DESTINATION_INVALID); markAsked(before); return; }
      if (completed) request = completed;
    }
    setDestination(null);
    try {
      const command = parseLocalCommand(request, now.state.workflow, now.context, wallet.account);
      const issue = sendDestinationIssue(command, request);
      if (issue) {
        dismissProposal();
        if (issue.kind === 'MISSING') setDestination({ request, network: issue.network });
        const before = ids.current;
        system(scope, language, issue.kind === 'MISSING' ? SEND_DESTINATION_QUESTION : SEND_DESTINATION_INVALID);
        if (issue.kind === 'MISSING') markAsked(before);
        return;
      }
      // BUILD-FLOFI-MAINNET-PRODUCT-001: a test network named in chat is refused in the public product, never moved to a mainnet for the owner.
      const preview = editorReducer(now.state, command, now.context), introduced = preview.error ? [] : introducedTestNetworks(now.state.workflow, preview.workflow, activeNetworkScope());
      if (introduced.length) {
        dismissProposal(); copilot.reset();
        const [template, ...values] = testNetworkTemplate(introduced);
        system(scope, language, template, values);
        return;
      }
      copilot.reset();
      // BUILD-FLOFI-BATCH-PAYMENT-AND-MCP-HARDENING-001 (chat review L1): a Batch Payment's confirmation lists every recipient and amount and its
      // all-or-nothing rule before Review.
      // BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: an exact Kamino Lend / Jupiter Lend proposal carries the same real-funds notice as the Copilot's.
      if (direct && copilot.routeExact && command.type.startsWith('ADD_') && command.type !== 'ADD_SEQUENCE' && command.type !== 'ADD_BATCH_PAYMENT') {
        const drafted = latest.current.state.workflow, routed = await copilot.routeExact(command, language);
        if (!routed || scope !== session.current) return;
        // BUILD-FLOFI-UFA-004: the balances have it together and no route joins them now.
        if (!routed.command) { say(scope, language, () => [routed.text, { notes: routed.notes }]); return; }
        if (drafted === latest.current.state.workflow && (routed.command !== command || routed.notes.length)) { commit(scope, routed.command, { exact: true, role: 'flofi', language, notes: [...solanaLendingExactNotes(routed.command, language), ...routed.notes] }); return; }
      }
      if (direct) { commit(scope, command, { exact: true, role: 'flofi', language, notes: solanaLendingExactNotes(command, language), ...batchOf(command, 0) }); return; }
      propose(command);
      // A catalog message with its values (never an English sentence with the request spliced in).
      append(scope, { role: 'system', text: 'Proposal: {0}. Review against revision {1} before applying.', params: [request, String(command.baseRevision)] });
    } catch (cause) {
      // P10: the sentence that button stands for names a private swap. FloFi says itself that it could not be prepared; no model reads it.
      if (repeated) { dismissProposal(); say(scope, language, shown => accountText.swapNotAgain(shown)); return; }
      // BUILD-FLOFI-CHAT-E2E-FIX-002: a native-ETH swap where none exists is refused with its exact reason, deterministically (ETH is never authored
      // as WETH). BUILD-FLOFI-BRIDGE-LIVE-FIX-003: a wrap without its network, or a swap without its amount, is asked for — never guessed.
      // BUILD-FLOFI-BATCH-PAYMENT-AND-MCP-HARDENING-001 (chat review M2): a `pay` request FloFi read and refused (a repeated recipient, an invalid,
      // too precise or too large amount, an unsupported network or asset, two assets) says why; it is never handed to an interpretation that could
      // turn it into separate, non-atomic transfers.
      // BUILD-FLOFI-PRODUCT-RELIABILITY-REVENUE-001 (R09–R12): a `pay` list that names one of the account's saved recipients ("pay 20 USDC to Caio and
      // 30 USDC to Dayane on Base") is resolved by the conversation engine (locally, by its exact saved-name rules); the grammar itself never resolves
      // a name, and anything else is refused as before.
      const savedNames = cause instanceof Error && cause.message === 'BATCH_PAYMENT_RECIPIENT_INVALID' && copilot.mayInterpret
        && matchSavedRecipients(request, copilot.savedRecipients?.() ?? []).kind !== 'NONE';
      // BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: a Kamino Lend / Jupiter Lend sentence the grammar read and refused says why (EN/PT); "name the market" is
      // left to the Copilot, which asks with each market's button.
      // BUILD-FLOFI-AI-ORCHESTRATION-001: with a model reading, a sentence the grammar cannot take whole is no command. The model reads it, and what it asks for is checked by the same grammar.
      if (cause instanceof Error && !savedNames && reads && (['SWAP_NATIVE_ASSET_UNSUPPORTED', 'WRAP_NETWORK_REQUIRED'].includes(cause.message)
        || cause.message === 'SWAP_AMOUNT_REQUIRED' && !copilot.mayInterpret || /^BATCH_PAYMENT_[A-Z_]+$/.test(cause.message)
        || /^SOLANA_LENDING_[A-Z_]+$/.test(cause.message) && cause.message !== 'SOLANA_LENDING_MARKET_REQUIRED')) {
        const code = cause.message;
        dismissProposal(); say(scope, language, language => copilotRejection(code, language).message, 'system'); return;
      }
      // BUILD-COPILOT-002: the Copilot keeps the pending proposal visible while it interprets ("make it 2", questions about it).
      // BUILD-FLOFI-DEFI-INTELLIGENCE-001: what the person has is FloFi's own answer: it never depended on an assistant being configured.
      if (copilot.mayInterpret || guarding || aboutFunds()) {
        // The Copilot keeps the message itself, with what it answers.
        unkept.current = '';
        const base = beside ? turnRef.current!.base : undefined;
        if (agent && sentTo.current.size) { await lookForSent(); if (turn.scope !== session.current) return; }
        const reply = await (agent ? copilot.respond(text, language, base, { structured, balance: sent.balance === true, surface: surfaceOf(turn, language), apart: placement => apartFrom(placement) }) : copilot.respond(text, language, base));
        // The conversation (or the wallet's Copilot state) this message was written in ended while it was interpreted: nothing is said or done.
        if (turn.scope !== session.current || reply?.code === 'COPILOT_CONVERSATION_ENDED') return;
        if (agent && reply) {
          if (reply.code !== COPILOT_TURN_SHOWN) await presented(turn, reply, inLanguage(language));
          return;
        }
        if (!reply) { system(scope, language, guidance); return; }
        present(scope, reply, language, guardedBefore);
        return;
      }
      // A04: without the Copilot, the meaning of an operation or a DeFi concept is still answered from FloFi's own copy (never a model).
      const term = termQuestion(text), concept = term ? null : conceptQuestion(text);
      if (term || concept) { say(scope, language, shown => term ? termAnswer(term, shown).text : answerConcept(concept!, { language: shown }).text); return; }
      dismissProposal();
      system(scope, language, guidance);
    }
  }
  /**
   * Shows one answer of the Copilot as FloFi's message and does what it asks for: its cards, its change of the plan, its step of the journey. `guardedBefore`: the Guardian cards that were there.
   * Whether what was asked is done, or shown: false when it was not and what follows in the same message may have needed it.
   */
  function present(scope: number, reply: CopilotReply, language: ConversationLanguage, guardedBefore: readonly GuardianCardRecord[]): boolean {
    const agent = turnRef.current?.agent === true, proposal = reply.automation && !(agent && reply.automations) ? { proposalId: randomBase32(), input: reply.automation } : null;
    if (proposal) setAutomation(proposal);
    if (reply.manage) setManage(reply.manage);
    // BUILD-FLOFI-AI-ORCHESTRATION-001: several automations are several cards, and one the person already created is changed where it is saved.
    const { saved: changes, ...cards } = agent && reply.automations ? proposed(reply) : { saved: undefined };
    if (agent && reply.dismiss) latest.current.workflow.dismissProposal();
    // The person said which language FloFi writes in: from here on, this turn included. Back to following them, it is the one this message is in.
    if (agent && reply.languageSet !== undefined) spoken.current = { language: reply.languageSet ?? (copilot.language() === 'PT' ? 'PT' : 'EN'), chosen: reply.languageSet !== null };
    if (agent && (reply.placement || reply.again)) turnRef.current = { ...turnRef.current!, ...reply.placement ? { placement: reply.placement } : {}, ...reply.again ? { again: true } : {} };
    if (agent && reply.agent && reply.text.trim() && !reply.journey) otherwiseAsked.current = true;
    const guarded = guardianReply(reply, guardedBefore);
    if (agent && guarded.guardianCards?.length) otherwiseAsked.current = true;
    if (reply.guardianPrepared) return startPrepared(scope, reply.guardianPrepared, reply.guardians ?? null, language);
    // BUILD-FLOFI-PRODUCT-FIX-004 (P04): the plan's complete steps are committed and the steps without an amount become the Canvas's draft cards,
    // in one undoable entry. Authoring only: nothing is simulated, reviewed or signed, and Simulate stays held while a card is left.
    if (direct && reply.drafts?.length) {
      return placeDrafts(scope, { command: reply.command ?? null, drafts: reply.drafts, text: reply.text, notes: reply.notes ?? [], language: copilot.language() === 'PT' ? 'PT' : 'EN', ...reply.recall ? { recall: reply.recall } : {} });
    }
    if (direct && reply.command) {
      const spoken: ConversationLanguage = copilot.language() === 'PT' ? 'PT' : 'EN';
      const read = APPLY_INSTRUCTION.test(reply.text) ? reply.text.replace(APPLY_INSTRUCTION, '')
        : reply.sentence ? spoken === 'PT' ? `Interpretado como “${reply.sentence}”.` : `Interpreted as “${reply.sentence}”.` : null;
      // A position operation (BUILD-FLOFI-LIQUIDITY-LIFECYCLE-001: a verified mainnet position too) is said as what it prepares, not as a step diff.
      const position = reply.command.type === 'MANAGE_SOLANA_POSITION' || reply.command.type === 'MANAGE_LIQUIDITY_POSITION';
      const done = commit(scope, reply.command, { exact: false, role: 'ai', language: spoken, ...position && read
        ? { summary: read.replace(/\.$/, ''), notes: reply.notes } : { notes: reply.notes, ...batchOf(reply.command, 0) } });
      // BUILD-FLOFI-UNIFIED-COPILOT-001: the optional offer to save the typed address, after the proposal and independent of it.
      if (reply.offer) append(scope, { role: 'ai', text: reply.offer.text, options: reply.offer.options, ...agent ? { recall: OWN_LINE.OFFER } : {} });
      return done;
    }
    // BUILD-FLOFI-AGENTIC-INTELLIGENCE-001: the user asked, in their own words, for a step of the execution journey (review it, refresh the
    // quote, another route, where it stands, undo). The agent only names the step; FloFi starts its own journey for it, exactly as for the
    // phrases it already recognizes. Executing is never one of these steps: it still takes the user's explicit answers after a current Review.
    // Only where the typed phrases reach the journey too: the direct surface, with no question of FloFi's still open.
    if (reply.journey) {
      if (reply.text.trim()) append(scope, { role: 'ai', text: reply.text, notes: reply.notes, options: reply.options, ...reply.agent || reply.markdown ? { rich: true } : {} });
      if (direct && !copilot.drafting()) { journey(scope, reply.journey, language); return true; }
      // What a model wrote beside it may say that it starts.
      if (agent || !reply.text.trim()) say(scope, language, (_, c) => c.journeyNotHere);
      return false;
    }
    // UX-02: FloFi's structured question for an amount is marked on its message (the panel may offer balance shortcuts under it).
    if (agent && reply.automationsDismissed?.length) {
      const { alone, ...out } = dropped(reply.automationsDismissed, copilot.language() === 'PT' ? 'PT' : 'EN');
      append(scope, { ...alone ? { role: 'system', text: AUTOMATION_DISMISSED } : { role: 'ai', text: reply.text }, ...privateNotesOf(reply), ...out });
      return true;
    }
    const awaiting = reply.kind === 'CLARIFICATION' ? copilot.awaitingAmount?.()?.request ?? null : null, before = ids.current;
    append(scope, { role: 'ai', text: changes ? callText('REPLACE', copilot.language() === 'PT' ? 'PT' : 'EN') : reply.text, notes: changes ? [] : reply.notes, options: reply.options, ...reply.link ? { link: reply.link } : {}, ...reply.verbatimOptions ? { verbatim: true } : {},
      ...reply.agent || reply.markdown ? { rich: true } : {},
      ...proposal ? { automationCard: proposal } : {},
      ...reply.markdown || reply.agent || reply.guardians ? { marketMemory: copilot.marketMemory?.() ?? null } : {},
      ...privateNotesOf(reply), ...guarded, ...cards,
      ...awaiting ? { awaitingAmount: awaiting } : {} });
    // P08: the agent's own free-text question about a payment it holds (a network, which recipients) is FloFi's open question too, so it is kept
    // with the conversation and reopened with it.
    if (reply.kind === 'CLARIFICATION' || copilot.drafting() || copilot.holdsRequest?.()) markAsked(before);
    if (reply.offer) append(scope, { role: 'ai', text: reply.offer.text, options: reply.offer.options, ...agent ? { recall: OWN_LINE.OFFER } : {} });
    return reply.kind !== 'CLARIFICATION' && reply.kind !== 'UNSUPPORTED' && reply.kind !== 'FAILED';
  }
  /** The question FloFi still waits an answer to, after a message that was about something else: asked again in its own words, with its own buttons, below what was answered. */
  function askAgain(scope: number, open: Question) {
    const { kind } = open.open, now = latest.current.bridge, yes = [questionOptions(kind, conversationCopy('EN'))[0], questionOptions(kind, conversationCopy('PT'))[0]];
    // One that no longer binds is retired where it always is, with its reason.
    if ('binding' in open.open && bindingIssue(open.open.binding, now)) return;
    const asked = shownMessages.current.findLast(message => message.role !== 'you' && message.options?.some(option => yes.includes(option)));
    if (!asked) return;
    // In the language FloFi was asked to answer in meanwhile, and so is what the answer to it brings.
    const before = ids.current, language = spoken.current?.chosen ? spoken.current.language : open.language;
    if (language !== open.language) setQuestion({ ...open, language });
    say(scope, language, (language, c) => { const { question, text } = asked.variants?.[language] ?? asked; return [question ?? text, { options: questionOptions(kind, c) }]; });
    buttonOnly.current = otherwiseAsked.current ? before : null;
  }
  /** Whether the button pressed is one of FloFi's open question. `from`: the message it was on. */
  function askedBy(from: number | undefined, kind: Question['open']['kind']): boolean {
    const yes = [questionOptions(kind, conversationCopy('EN'))[0], questionOptions(kind, conversationCopy('PT'))[0]];
    return shownMessages.current.some(message => (from === undefined ? pressable(message.id) : message.id === from) && message.role !== 'you' && message.options?.some(option => yes.includes(option)));
  }
  /** P06, with a model reading: the empty workflow a new operation is read against, when it belongs to one of its own (`besides`); null when it is one more step of the plan shown. */
  function apartFrom(placement: 'NEW' | 'CONTINUE' | undefined): Workflow | null {
    const turn = turnRef.current;
    if (!turn) return null;
    turnRef.current = { ...turn, placement };
    if (besides(true) === null) return null;
    if (next.current) next.current.asking = true;
    return turn.base;
  }
  /**
   * BUILD-FLOFI-JUPITER-PERPS-HACKATHON-001: one Jupiter Perps turn (domain/jupiter-perps-chat.ts); false when the message is neither a perps
   * request nor an answer to its open question. Opening and closing author the workflow's one perps step (then the ordinary Simulate → Review →
   * wallet signature); positions are a read-only protocol read for the connected wallet. Nothing here signs, submits or picks a value for the owner.
   */
  async function perpsTurn(scope: number, text: string, language: ConversationLanguage, now: typeof latest.current, typed?: Typed<(plan: Extract<ReturnType<typeof jupiterPerpsInputOf>, { operation: 'open' }> | null) => PerpsTurn>): Promise<boolean | string> {
    const store = now.bridge.perps, live = latest.current.state.workflow;
    if (!store) return false;
    restoredPerpsQuestion.current = null;
    // Build 006: the workflow's prepared Jupiter Perps open, which an edit ("Alterar para 1 USDC") changes in place.
    const planNode = now.state.workflow.nodes.find(isJupiterPerpsNode), planInput = planNode ? jupiterPerpsInputOf(planNode) : null;
    const plan = planInput?.operation === 'open' ? planInput : null;
    // Build 004: a conversation about Jupiter Perps (a Perps step on the plan, or a Perps run of this page) reads "show my positions" and "close my
    // SOL positions" as its own; elsewhere those words keep going to the other readers.
    // Build 006 (review: chat, workflow): only a run of THIS workflow gives that context, never an earlier one this page still remembers (a New
    // conversation starts without it).
    const ownRun = Boolean(store.record && store.record.review?.workflow?.workflowId === now.state.workflow.workflowId
      && (!conversation || store.record.review.owner === store.owner));
    // V2 Build 001: a positions read of this conversation gives that context too, for the same wallet and workflow only (never another wallet's).
    const workflow = now.state.workflow;
    const revision = conversation ? perpsRevision(workflow) : workflow.revision;
    const focused = savedPerps.current;
    const focus = focused && store.owner && focused.owner === store.owner && now.selectedWallet !== 'evm' && focused.workflowId === workflow.workflowId
      && (!conversation || focused.revision === revision) ? focused : null;
    const bound = perpsQuestionBinding.current;
    if (bound && (bound.owner !== (store.owner ?? null) || now.selectedWallet === 'evm' || bound.workflowId !== workflow.workflowId ||
      (conversation && bound.revision !== revision))) perpsQuestion.current = null;
    // A reference alone ("close it", "fecha ela", "remove") needs the position read to be the latest subject (the plan unchanged since), or this
    // workflow's own Perps run already sent.
    const sentRun = ownRun && Boolean(store.record?.attempt) && !store.record?.notSubmitted;
    const active = Boolean(focus) || !conversation && (Boolean(planNode) || ownRun);
    const context = { active, focus: Boolean(focus && focus.revision === revision) || !conversation && sentRun,
      offered: Boolean(store.owner) && now.selectedWallet !== 'evm' && (!store.availabilityKnown || store.available) };
    let turn: PerpsTurn = typed ? typed.decide(plan) : decidePerpsTurn(text, perpsQuestion.current, plan, context);
    flowEnds('PERPS', turn, typed);
    /** Which numbers were read from words, before anything else is noted: the person sees how. */
    const readings = typed?.readings() ?? [];
    if (conversation && focused?.workflowId === workflow.workflowId && (focused.owner !== store.owner || now.selectedWallet === 'evm') &&
      (turn.kind === 'NONE' || turn.kind === 'ASK' && turn.open.kind === 'TARGET')) {
      const previous = decidePerpsTurn(text, null, null, { active: true, focus: true });
      if (previous.kind === 'INFO' || previous.kind === 'CLOSE' || previous.kind === 'POSITIONS') {
        say(scope, language, shown => PERPS_CHAT_COPY.focusWallet[shown]);
        return true;
      }
    }
    if (turn.kind === 'NONE' || turn.kind === 'HANDOFF') {
      perpsQuestion.current = null;
      if (conversation) supersedePerpsFocus();
      return turn.kind === 'HANDOFF' ? turn.text : false;
    }
    setDestination(null); buyBitcoin.current = null; copilot.reset(); setQuestion(null);
    const refuse = (message: Readonly<Record<ConversationLanguage, string>>, options: (c: Copy, shown: ConversationLanguage) => readonly string[] = () => []) => {
      perpsQuestion.current = null;
      flowEnds('PERPS', { kind: 'REFUSED' }, typed);
      say(scope, language, (shown, c) => { const list = options(c, shown); return [message[shown], { ...list.length ? { options: [...list] } : {}, ...readings.length ? { notes: [...readings] } : {} }]; }, 'system');
    };
    if (turn.kind === 'CANCELLED') { if (conversation) supersedePerpsFocus(); refuse(turn.text); return true; }
    // The deployment's own answer: a flow that is off is said as such, never simulated from fixtures.
    if (store.availabilityKnown && !store.available) { refuse(PERPS_CHAT_COPY.unavailable); return true; }
    if (turn.kind === 'POSITIONS' || turn.kind === 'CLOSE' || turn.kind === 'INFO' || turn.kind === 'CLOSE_SELECTED') {
      if (!store.owner) { refuse(PERPS_CHAT_COPY.connect, (_, shown) => [translate(shown, 'Connect wallet')]); return true; }
      const owner = store.owner;
      const current = () => scope === session.current && latest.current.state.workflow === live && latest.current.selectedWallet === now.selectedWallet
        && latest.current.bridge.perps?.owner === owner;
      let read;
      // Every answer and every close is read from the protocol now: a position is never assumed still open (or closed) from an earlier read.
      try { read = await store.positions(); }
      catch (cause) {
        if (!current()) return true;
        const code = cause instanceof Error ? cause.message : 'JUPITER_PERPS_API_UNAVAILABLE', sentence = jupiterPerpsRefusal(code);
        if (code === 'JUPITER_PERPS_SOLANA_WALLET_SELECTION_REQUIRED') refuse(PERPS_CHAT_COPY.connect, (_, shown) => [translate(shown, 'Connect wallet')]);
        else refuse({ EN: translate('EN', sentence ?? 'Jupiter Perps did not answer, so nothing was prepared, signed or sent. Try again shortly.'),
          PT: translate('PT', sentence ?? 'Jupiter Perps did not answer, so nothing was prepared, signed or sent. Try again shortly.') });
        return true;
      }
      if (!current()) return true;
      // A closed-replay answer is test data: it is never shown as the owner's positions.
      if (read.provenance !== 'PUBLIC_READ_ONLY') { refuse(PERPS_CHAT_COPY.unverified); return true; }
      // A read for another wallet than the one connected now (it changed while reading) is never used.
      if (read.owner !== owner) { refuse(PERPS_CHAT_COPY.connect, (_, shown) => [translate(shown, 'Connect wallet')]); return true; }
      const fresh = read.positions.map(({ position, market, side, sizeUsd, createdTime }) => ({ position, market, side, sizeUsd, ...createdTime ? { createdTime } : {} }));
      const matches = (ref: PerpsPositionReference, p: PerpsPositionReference) => ref.position === p.position && ref.market === p.market && ref.side === p.side
        && (ref.createdTime === undefined || ref.createdTime === p.createdTime);
      const references = (positions: readonly PerpsPositionReference[]) => positions.map(({ position, market, side, createdTime }) => ({ position, market, side,
        observedAt: read.observedAt, ...createdTime ? { createdTime } : {} }));
      const rememberPerps = (positions: readonly PerpsPositionReference[]) => {
        if (latestUserText.current) savedPerps.current = { owner, workflowId: workflow.workflowId, revision, positions, after: latestUserText.current };
      };
      const earlier = focus?.positions ?? [];
      if (turn.kind === 'POSITIONS') {
        rememberPerps(references(fresh));
        perpsQuestion.current = null;
        say(scope, language, shown => { const answer = jupiterPerpsPositionsAnswer(read, shown); return [answer.text, answer.notes.length ? { notes: [...answer.notes] } : {}]; });
        return true;
      }
      if (turn.kind === 'INFO') {
        perpsQuestion.current = null;
        // Only what this conversation proves: a close of this workflow it sent and reconciled on chain (never a liquidation record).
        const record = store.record, closedHere = ownRun && (!conversation || lastPerpsExecution.current === record?.id && perpsRunThread.current?.key === threadKey.current)
          && record?.operation === 'close' && record.verdict === 'RECONCILED' && record.review
          ? [{ market: record.review.market, side: record.review.side }] : [];
        const evidence: PerpsPositionEvidence = { closedHere, seen: earlier.flatMap(p => p.observedAt ? [{ ...p, observedAt: p.observedAt }] : []) };
        const { market, side } = turn.request, implicit = conversation && market === null && side === null;
        const subjects = fresh.filter(p => (market === null || p.market === market) && (side === null || p.side === side) &&
          (!implicit || !earlier.length || earlier.some(ref => matches(ref, p))));
        // A missing reference still identifies the question's subject when other positions remain open.
        rememberPerps(implicit && earlier.length ? earlier.map(ref => {
          const subject = subjects.find(p => matches(ref, p));
          return subject ? references([subject])[0]! : ref;
        }) : subjects.length ? references(subjects) : earlier.filter(p => (market === null || p.market === market) && (side === null || p.side === side)));
        const request = { ...turn.request, ...implicit ? { references: earlier } : {} };
        say(scope, language, shown => { const answer = jupiterPerpsInfoAnswer(read, request, evidence, shown); return [answer.text, { notes: [...answer.notes] }]; });
        return true;
      }
      if (turn.kind === 'CLOSE_SELECTED') {
        const picked = turn.input, question = perpsQuestion.current;
        const reference = question?.kind === 'CLOSE' ? question.candidates.find(p => matches(picked, p)) : null;
        const selected = reference && fresh.find(p => matches(reference, p));
        if (!selected) { refuse(PERPS_CHAT_COPY.stalePosition); return true; }
        rememberPerps(references([selected]));
      } else {
        const { market, side } = turn.request, implicit = conversation && market === null && side === null && Boolean(focus);
        const choices = implicit && earlier.length ? fresh.filter(p => earlier.some(ref => matches(ref, p))) : fresh;
        if (fresh.length && !choices.length) { refuse(PERPS_CHAT_COPY.stalePosition); return true; }
        const remaining = choices.filter(p => (market === null || p.market === market) && (side === null || p.side === side));
        if (!implicit || earlier.length === 1 && remaining.length) rememberPerps(references(remaining));
        turn = resolvePerpsClose(turn.request, choices, Boolean(implicit && earlier.length !== 1));
        flowEnds('PERPS', turn, typed);
      }
    }
    perpsQuestionBinding.current = { owner: store.owner ?? null, workflowId: workflow.workflowId, revision };
    if (turn.kind === 'REFUSED') {
      perpsQuestion.current = turn.open;
      const refused = turn, before = ids.current;
      say(scope, language, shown => readings.length ? [refused.text[shown], { notes: [...readings] }] : refused.text[shown], 'system');
      if (refused.open) markAsked(before);
      return true;
    }
    if (turn.kind === 'ASK') {
      perpsQuestion.current = turn.open;
      const asked = turn, before = ids.current;
      say(scope, language, shown => [asked.text[shown], { ...asked.options[shown].length ? { options: [...asked.options[shown]] } : {}, ...readings.length ? { notes: [...readings] } : {} }]);
      markAsked(before);
      return true;
    }
    if (turn.kind !== 'OPEN' && turn.kind !== 'CLOSE_SELECTED') return false;
    perpsQuestion.current = null;
    // A perps step is its workflow's only action; a run still being signed or verified is never replaced under the owner.
    if (workflow.nodes.some(node => !node.actionType.startsWith('mock-') && !isJupiterPerpsNode(node))) {
      refuse(PERPS_CHAT_COPY.otherSteps, c => now.bridge.startNewWorkflow ? [c.startNew] : []); return true;
    }
    // Review (workflow): the record's plan is the shown one by content, not by raw JSON text (a restored copy may order its keys differently).
    const runtime = latest.current.bridge.perps ?? store;
    const sameContent = () => { const reviewed = runtime.record?.review?.workflow?.nodes.find(isJupiterPerpsNode); return Boolean(reviewed && planNode && canonicalContent(reviewed) === canonicalContent(planNode)); };
    const samePlan = Boolean(runtime.record && (!runtime.retired || sameContent()));
    if (runtime.signing || runtime.busy || runtime.record?.attempt && runtime.record.verdict === 'PENDING' && !runtime.record.notSubmitted && samePlan) { refuse(PERPS_CHAT_COPY.busy); return true; }
    // Build 006: an edit never touches a plan already sent (its record is that transaction's, and the position is on chain).
    const edited = turn.kind === 'OPEN' ? turn.edited : undefined;
    if (edited && runtime.record?.attempt && !runtime.record.notSubmitted && samePlan) { refuse(PERPS_CHAT_COPY.submitted); return true; }
    if (conversation && turn.kind === 'OPEN' && !edited) supersedePerpsFocus();
    const command: Command = { type: 'AUTHOR_PERP', input: turn.input, source: 'CHAT', baseRevision: workflow.revision };
    const prepared = edited && turn.input.operation === 'open' ? perpsEditedText(turn.input, edited) : perpsPreparedText(turn.input);
    if (direct) { if (!commit(scope, command, { exact: true, role: 'flofi', language, notes: [...readings, ...prepared.notes[language]], confirmation: prepared.text }) && typed) flowEnds('PERPS', { kind: 'REFUSED' }, typed); return true; }
    propose(command);
    append(scope, { role: 'system', text: 'Proposal: {0}. Review against revision {1} before applying.', params: [prepared.text.EN, String(command.baseRevision)] });
    return true;
  }
  /** BTC-NATIVE-001: one Buy Bitcoin turn (domain/buy-bitcoin.ts); false when the message is neither a Buy Bitcoin request nor an answer to its question. */
  // Read-only comparison. Never propose or commit this hypothetical exact-input workflow.
  async function comparePurchase(p: NonNullable<ReturnType<typeof purchaseBudget>>): Promise<PurchaseEstimate | null> {
    if (!p.source || p.ambiguous) return null;
    const source = UNIVERSAL_NETWORKS[p.source];
    await ensureNetworkCatalog(false, source.chain);
    if (p.output === 'BTC') {
      parseTokenAmount(p.desired, 8);
      const fields = universalBridgeFields({ source: p.source, destination: 'bitcoin', inputAsset: universalAssetReference(p.source, p.input),
        outputAsset: 'BTC', amount: p.budget, recipient: '', routing: 'RELAY', slippage: UNIVERSAL_BRIDGE_DEFAULT_SLIPPAGE });
      const owner = p.source === 'solana' ? copilot.solanaOwner?.() : wallet.account;
      const { universalDiscover } = await import('../app/universal-router-action');
      const result = await universalDiscover({ source: p.source, destination: 'bitcoin', inputToken: { ...fields.inputAsset, symbol: p.input },
        outputToken: { kind: 'NATIVE' }, providers: ['relay'], amount: fields.amount, slippageBps: fields.slippageBps, ...owner ? { owner } : {} });
      if (!result.ok || result.value.amount !== fields.amount || result.value.sourceChain !== source.chain ||
          result.value.inputToken.kind !== fields.inputAsset.kind || result.value.inputToken.address !== (fields.inputAsset.kind === 'NATIVE' ? null : fields.inputAsset.address) ||
          result.value.inputToken.decimals !== fields.inputAsset.decimals || result.value.destinationChain !== UNIVERSAL_NETWORKS.bitcoin.chain ||
          result.value.outputToken.kind !== 'NATIVE' || result.value.outputToken.decimals !== 8 || result.value.outputToken.address !== null) return null;
      const row = result.value.candidates.find(c => c.provider === 'relay' && c.status === 'EXECUTABLE' && c.executableBy === 'UNIVERSAL_ROUTER');
      if (!row?.expectedOutput || !row.minimumOutput || BigInt(row.expectedOutput) <= 0n || BigInt(row.minimumOutput) <= 0n ||
          BigInt(row.minimumOutput) > BigInt(row.expectedOutput) || !row.expiresAt || !(Date.parse(row.expiresAt) > Date.now())) return null;
      return { inputDecimals: fields.inputAsset.decimals, outputDecimals: 8, publicQuote: result.value.quoteSubjects !== 'OWNER', provider: 'Relay', expiresAt: row.expiresAt,
        expected: formatTokenAmount(row.expectedOutput, 8), minimum: formatTokenAmount(row.minimumOutput, 8), fees: row.fees };
    }
    const empty = initialEditor(), context = latest.current.context;
    const command = parseLocalCommand(`swap ${p.budget} ${p.input} to ${p.output} on ${source.name} slippage ${UNIVERSAL_BRIDGE_DEFAULT_SLIPPAGE} bps`, empty.workflow, context, wallet.account);
    const draft = editorReducer(empty, command, context);
    const workflow = draft.workflow as SemanticWorkflow, node = workflow.nodes[0];
    if (draft.error || !node || workflow.nodes.length !== 1 || node.chainId !== source.chain || node.actionType !== 'asset.swap.exact-input') return null;
    const input = node.inputs.find(i => i.name === 'amount-in'), output = node.inputs.find(i => i.name === 'asset-out');
    if (input?.kind !== 'QUANTITY' || output?.kind !== 'ASSET' || input.value.amount !== parseTokenAmount(p.budget, input.value.asset.decimals)) return null;
    parseTokenAmount(p.desired, output.value.decimals);
    const response = await fetch('/api/build-estimate', { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ workflow, nodeId: node.nodeId }), signal: AbortSignal.timeout(15000) });
    const result = await response.json() as BuildEstimateResult;
    if (!response.ok || !result.ok) return null;
    const q = result.estimate;
    if (q.nodeId !== node.nodeId || q.chain !== source.chain || q.symbol.toUpperCase() !== p.output || !(Date.parse(q.expiresAt) > Date.now()) ||
        q.workflowHash !== hashArtifactBytes('semantic-workflow', new TextEncoder().encode(JSON.stringify(workflow))) || !estimateMatchesNode(q, workflow, node.nodeId)) return null;
    return { ...q, fees: [], inputDecimals: input.value.asset.decimals, outputDecimals: output.value.decimals };
  }

  /**
   * BUILD-BITCOIN-WALLET-003: a native BTC transfer request (send, fee, spendable, confirmations) read deterministically from the owner's words; the
   * answer is a live card whose every value comes from the server. Never a model's reading, never a Canvas step, nothing sent before the owner's
   * Review and signature in UniSat. BTC-origin routes, swaps and Lightning are refused here; buying BTC stays with Buy Bitcoin.
   */
  function bitcoinSendTurn(scope: number, text: string, language: ConversationLanguage, typed?: Typed<BitcoinChatTurn>): boolean {
    const saved = (copilot.savedRecipients?.() ?? []).filter(recipient => recipient.ecosystem === 'BITCOIN').map(({ label, address }) => ({ label, address }));
    const recentBitcoin = shownMessages.current.slice(-12).some(message => message.bitcoinSend !== undefined);
    const turn = typed?.decide ?? bitcoinSendChatTurn(text, { saved, recentBitcoin }), readings = typed?.readings() ?? [];
    if (!turn) return false;
    flowEnds('BITCOIN_SEND', turn, typed);
    buyBitcoin.current = null; setDestination(null); copilot.reset();
    if (turn.kind === 'REFUSED') { say(scope, language, shown => readings.length ? [turn.text[shown], { notes: [...readings] }] : turn.text[shown], 'system'); return true; }
    say(scope, language, shown => [turn.text[shown], readings.length || turn.notes[shown].length ? { notes: [...readings, ...turn.notes[shown]] } : {}], 'flofi', { bitcoinSend: turn.card });
    return true;
  }
  /**
   * BUILD-BITCOIN-CROSSCHAIN-004-COMPLETION (P01): a Bitcoin-origin conversion (or its status) read deterministically from the owner's words; the answer
   * is a live card that runs the existing Bridge from Bitcoin lifecycle with the request locked (Relay's quote, the Review, the owner's approval and
   * UniSat signature, the status and receipts), completed in the chat without the Canvas. Nothing is quoted, reserved or signed by this turn.
   */
  function bitcoinBridgeTurn(scope: number, text: string, language: ConversationLanguage, typed?: Typed<BitcoinBridgeChatTurn>): boolean {
    const asked = bitcoinBridgeAsk.current;
    bitcoinBridgeAsk.current = null;
    const latestFloFi = shownMessages.current.filter(message => message.role !== 'you').at(-1);
    const open = asked && latestFloFi?.id === asked.message ? asked.open : null;
    const recentBridge = shownMessages.current.slice(-12).some(message => message.bitcoinBridge !== undefined);
    const turn = typed?.decide ?? bitcoinBridgeChatTurn(text, { open, recentBridge, connected: { EVM: wallet.account ?? null, SOLANA: copilot.solanaOwner?.() ?? null } }), readings = typed?.readings() ?? [];
    if (!turn) return false;
    flowEnds('BITCOIN_CONVERT', turn, typed);
    buyBitcoin.current = null; setDestination(null); copilot.reset();
    if (turn.kind === 'REFUSED') { say(scope, language, shown => readings.length ? [turn.text[shown], { notes: [...readings] }] : turn.text[shown], 'system'); return true; }
    if (turn.kind === 'ASK') {
      const before = ids.current;
      say(scope, language, shown => [turn.text[shown], { ...turn.options.length ? { options: [...turn.options] } : {}, ...readings.length ? { notes: [...readings] } : {} }], 'flofi');
      if (ids.current > before) bitcoinBridgeAsk.current = { open: turn.open, message: ids.current - 1 };
      return true;
    }
    say(scope, language, shown => [turn.text[shown], readings.length || turn.notes[shown].length ? { notes: [...readings, ...turn.notes[shown]] } : {}], 'flofi', { bitcoinBridge: turn.card });
    return true;
  }
  async function buyBitcoinTurn(scope: number, text: string, language: ConversationLanguage, now: typeof latest.current, exactCommand: boolean, typed?: Typed<(saved: readonly { readonly label: string; readonly address: string }[]) => BuyBitcoinTurn>): Promise<boolean> {
    // BTC-NATIVE-001 (Bitcoin Address Book): the signed-in account's saved Bitcoin addresses are offered at the address question (picked by their
    // option or name; never assumed). Chat channels pass none (no verified account link there).
    const savedNow = () => (copilot.savedRecipients?.() ?? []).filter(recipient => recipient.ecosystem === 'BITCOIN').map(recipient => ({ label: recipient.label, address: recipient.address }));
    const decidedAt = Date.now();
    const open = buyBitcoin.current;
    const picked = open?.connected?.find(option => savedOption(option) === text);
    let saved = savedNow(), turn = typed ? typed.decide(saved) : decideBuyBitcoin(text, open?.open ?? null, decidedAt, { exactCommand, saved });
    const connected: { label: string; address: string; receiveOnly?: boolean }[] = [];
    // The server checks proof against this account session. Re-read it at selection too. A changed
    // wallet or a failed read cannot turn a previous option into a recipient or an agent request.
    if (picked || turn.kind === 'ASK' && turn.open.field === 'recipient') {
      const wallets = async () => {
        const privy = privyRef.current;
        const token = privy?.ready && privy.authenticated ? await privy.getAccessToken?.().catch(() => null) : null;
        const result = await bitcoinWalletList(token ?? null, knownScope.current ?? undefined);
        return result.ok ? result.value : null;
      };
      const [verified] = await Promise.all([
        Promise.race([wallets().catch(() => null), new Promise<null>(resolve => setTimeout(() => resolve(null), 2_500))]),
        saved.length ? null : Promise.race([loadSavedRecipients({ ifStale: true, scope: knownScope.current ?? undefined }).catch(() => undefined), new Promise(resolve => setTimeout(resolve, 2_500))]),
      ]);
      if (scope !== session.current || buyBitcoin.current !== open) return true;
      if (verified?.external) connected.push({ label: connectedBitcoinLabel(verified.externalWallet), address: verified.external });
      // BUILD-FLOFI-WALLET-PARITY-MASTER-001 (P03): FloFi cannot spend from its own Bitcoin wallet yet, unless a connected wallet proved the same address (an exported key).
      for (const address of verified?.embedded ?? []) connected.push({ label: 'FloFi Wallet', address, receiveOnly: address !== verified?.external });
      if (picked && (!connected.some(item => item.address === picked.address && item.label === picked.label) ||
          !open || Date.now() - open.open.openedAt > BUY_BITCOIN_QUESTION_TTL_MS)) {
        buyBitcoin.current = null;
        say(scope, language, shown => shown === 'PT' ? 'Verifique sua carteira Bitcoin e repita o pedido.' : 'Verify your Bitcoin wallet and repeat the request.');
        return true;
      }
      saved = [...connected, ...savedNow().filter(item => !connected.some(c => c.address === item.address))];
      turn = typed ? typed.decide(saved) : decideBuyBitcoin(picked ? picked.address : text, open?.open ?? null, Date.now(), { exactCommand, saved });
    }
    flowEnds('BITCOIN_BUY', turn, typed);
    const readings = typed?.readings() ?? [];
    if (turn.kind === 'NONE') { buyBitcoin.current = null; return false; }
    if (turn.kind === 'CANCELLED') { buyBitcoin.current = null; say(scope, language, shown => turn.text[shown], 'system'); return true; }
    if (turn.kind === 'REFUSED') {
      // A refusal of an answer keeps the same question open (the owner corrects it); a refused request ends it.
      const awaiting = turn.open && buyBitcoin.current?.open.field === turn.open.field ? buyBitcoin.current.awaiting : null;
      const connected = turn.open && buyBitcoin.current?.open.field === turn.open.field ? buyBitcoin.current.connected : undefined;
      buyBitcoin.current = turn.open ? { open: turn.open, awaiting, ...connected ? { connected } : {} } : null;
      const before = ids.current;
      say(scope, language, shown => readings.length ? [turn.text[shown], { notes: [...readings] }] : turn.text[shown], 'system', awaiting ? { awaitingAmount: awaiting } : {});
      if (turn.open) markAsked(before);
      return true;
    }
    setDestination(null); copilot.reset();
    if (turn.kind === 'ASK') {
      const draft = turn.open.draft, network = turn.open.field === 'amount' && draft.source ? buyBitcoinCopilotNetwork(draft.source) : null;
      const awaiting: AwaitingAmount | null = network && draft.asset ? { field: 'amount', action: 'BRIDGE', asset: draft.asset, network, question: turn.text.EN,
        ...draft.amount?.kind === 'RELATIVE' ? { relative: draft.amount.relative } : {} } : null;
      buyBitcoin.current = { open: turn.open, awaiting, connected };
      const before = ids.current;
      // Offer a supported connected source first, without silently choosing the network.
      const source = selectedWallet === 'solana' ? 'solana' : bridge.walletNetwork ?? (wallet.chainId ? 'eip155:' + Number(wallet.chainId) : null);
      const preferred = turn.open.field === 'source' ? networkIdentity(source)?.name : null;
      const options = preferred && turn.options.includes(preferred) ? [preferred, ...turn.options.filter(o => o !== preferred)] : [...turn.options];
      say(scope, language, shown => [turn.text[shown], { ...options.length ? { options } : {}, ...readings.length ? { notes: [...readings] } : {} }], 'flofi', awaiting ? { awaitingAmount: awaiting } : {});
      markAsked(before);
      return true;
    }
    buyBitcoin.current = null;
    let command;
    // The command is built (and every value re-checked) by the shared grammar; a refusal says why, never an unanswered request.
    try { command = parseLocalCommand(turn.sentence, now.state.workflow, now.context, wallet.account); }
    catch (cause) { const code = cause instanceof Error ? cause.message : 'UNIVERSAL_BRIDGE_INPUT_INVALID'; flowEnds('BITCOIN_BUY', { kind: 'REFUSED' }, typed); say(scope, language, shown => copilotRejection(code, shown).message, 'system'); return true; }
    if (direct) { if (!commit(scope, command, { exact: true, role: 'flofi', language, notes: [...readings, ...turn.notes[language]] }) && typed) flowEnds('BITCOIN_BUY', { kind: 'REFUSED' }, typed); return true; }
    propose(command);
    append(scope, { role: 'system', text: 'Proposal: {0}. Review against revision {1} before applying.', params: [turn.sentence, String(command.baseRevision)] });
    return true;
  }
  /** BTC-NATIVE-001: the balance shortcuts (25% · 50% · 75% · Max, network fees reserved) for the open Buy Bitcoin amount question. */
  const buyBitcoinAwaiting = () => {
    const open = buyBitcoin.current;
    if (!open?.awaiting) return null;
    return { request: open.awaiting, evm: wallet.account, solana: copilot.solanaOwner?.() ?? null, workflow: latest.current.state.workflow };
  };
  const phase = direct ? conversationPhase(bridge, question?.open ?? null, Boolean(destination) || Boolean(buyBitcoin.current) || Boolean(perpsQuestion.current) || copilot.drafting() || question?.open.kind === 'RESOLVE_EDIT' || question?.open.kind === 'RESOLVE_PROPOSAL') : null;
  /**
   * BUILD-FLOFI-UX-AUTOMATION-001: a change of the plan's content (workflow, revision), or a step forward in its lifecycle (simulated and reviewed,
   * executing, finished), marks the turn that holds it (`markPlan`), wherever it came from (the chat's first request on the start screen included).
   * A question FloFi closes because the person asked about something else, or a Review that lapses, is no step forward and marks nothing; nor
   * does the first observation.
   */
  // The lifecycle without FloFi's own open questions and drafts: one closing because the person asked about something else is no step.
  const stage = planStage(direct ? conversationPhase(bridge, question?.open ?? null, false) : null), planKey = `${workflowId}:${state.workflow.revision}`, seenPlan = useRef<{ readonly key: string; readonly stage: string } | null>(null);
  useEffect(() => {
    const before = seenPlan.current;
    seenPlan.current = { key: planKey, stage };
    if (before && (before.key !== planKey || before.stage !== stage && stage !== 'AUTHOR')) markPlan();
  }, [planKey, stage, markPlan]);
  // BUILD0-UX-001: `submit` is the same `send`, awaitable, for Build 0 (the request and FloFi's answer stay in this conversation).
  // BUILD-FLOFI-AI-ORCHESTRATION-001: the cards of the person's own, by the message that brought each one, and only while everyone they were made for is still here.
  const here = <T extends { readonly key: string }>(cards: readonly T[]): readonly T[] => cards.filter(card => copilot.mine?.(card.key) ?? card.key === mineNow()), proposals = here(agentCards.proposals);
  const cardAt = (proposalId: string): number | null => placed.current.get(proposalId) ?? messages.findLast(message => [message.automationCards, message.automationCalls, message.accountCards, message.guardianCards].some(cards => cards?.some(card => card.proposalId === proposalId)))?.id ?? null;
  return { messages, input, setInput, send: (text: string, options?: SendOptions) => void send(text, options), submit: send, busy: copilot.busy || sending, copilot,
    // BUILD-FLOFI-AI-ORCHESTRATION-001: the person's message is still being read: nothing of its answer is on screen, and no change of the plan is about to be confirmed. The language they asked FloFi's own words and cards to be in.
    reading: visible().at(-1)?.role === 'you' && !pendingCommit.current, spokenLanguage: askedLanguage(), automation: automation ?? proposals.findLast(card => !card.ruleId)?.input ?? null, automationCard,
    automationCards: proposals, automationCalls: here(agentCards.calls), accountCards: here(agentCards.account), cardAt, anchored: copilot.agent === true, pressable, account: bridge.account, accountScope: scope, ruleMemory, theirWords,
    automationCardChanged: { dismiss: dismissProposed, zone: zoneProposed, created: createdProposed, report: proposalReported, alert: alertProposed }, automationCallChanged: { report: automationReported, dismiss: dismissCall },
    accountCardChanged, chooseAccount: (asked: AccountAsk, picked: string) => void chooseAccount(asked, picked),
    // Keep edits local to this instance of the card. They are never appended as conversation messages.
    ...process.env.FLOFI_CLOAK_REVISION ? {
      interpretPrivate: (text: string, prior?: CloakSeed) => localPrivateRequest(text, prior, copilot.savedRecipients?.() ?? []),
      editPrivate: (original: CloakSeed, edited: CloakSeed) => {
      const current = privateContext.current;
      if (current?.session === session.current && current.seed === original) current.edited = edited;
    } } : {},
    dismissAutomation: () => {
      setAutomation(null); copilot.automationDismissed?.();
      if (automationCard) append(session.current, { role: 'system', text: AUTOMATION_DISMISSED });
    },
    /** The hours of the proposal on screen, on another clock: the card, the message that keeps it and what the chat changes next are the same proposal. */
    zoneAutomation: (timezone: string) => {
      if (!automationCard || automationCard.ruleId || threadKey.current !== conversationKey) return;
      const card = { ...automationCard, input: inTimeZone(automationCard.input, timezone) };
      setAutomation(card); copilot.automationZoned?.(timezone);
      setThread(old => ({ ...old, messages: old.messages.map(message => message.automationCard?.proposalId === card.proposalId && !message.automationCard.ruleId ? { ...message, automationCard: card } : message) }));
      append(session.current, { role: 'system', text: automationZoneNote(timezone) });
    },
    createdAutomation: (ruleId: string) => {
      if (!automationCard || automationCard.ruleId || threadKey.current !== conversationKey) return;
      const receipt = { ...automationCard, ruleId };
      setAutomation(receipt);
      copilot.automationCreated?.();
      append(session.current, { role: 'ai', text: interfaceLanguage === 'PT' ? 'Automação criada.' : 'Automation created.', automationCard: receipt });
    },
    manage, dismissManage: () => setManage(null), buyBitcoinAwaiting,
    // P09: only the ones of the wallets and the account on this page now: another person's card is not drawn, and comes back with its owner.
    guardianCards: guardianCards.filter(record => record.key === (copilot.whose?.() ?? '')), guardianCardChanged, chooseGuardian: (then: GuardianThen) => void chooseGuardian(then), /** A link asked something of this conversation: it is shown, and the answer comes in it. */ linked: linkedAllocation !== null,
    phase, question: question?.open.kind ?? null, direct,
    // BUILD-FLOFI-CONVERSATION-HISTORY-001: which thread these messages are (its identity: the conversation's, or the workflow's), and its open
    // authoring question as it may be kept; `endFollowUps` (review CHAT-1) for a plan switch inside a conversation with its own identity.
    threadId: thread.key !== conversationKey ? null : conversationKey.slice(conversationKey.indexOf('|') + 1), clarification: clarificationNow,
    perpsContext: thread.key === conversationKey && savedPerps.current?.workflowId === workflowId && savedPerps.current.revision === perpsRevision(state.workflow)
      ? savedPerps.current : null, endFollowUps, markPlan };
}
export type FlofiConversation = ReturnType<typeof useFlofiConversation>;
/** BUILD-FLOFI-UX-AUTOMATION-001: the part of the plan's lifecycle a conversation phase is in (authoring, review, execution, a final result). */
function planStage(phase: string | null): 'AUTHOR' | 'REVIEW' | 'EXECUTE' | 'FINAL' {
  if (phase === 'SIMULATING' || phase === 'REVIEW_AVAILABLE' || phase === 'AWAITING_WORKFLOW_CONFIRMATION' || phase === 'AWAITING_EXECUTION_CONFIRMATION'
    || phase === 'WORKFLOW_CONFIRMED') return 'REVIEW';
  if (phase === 'AWAITING_WALLET' || phase === 'EXECUTING' || phase === 'RECONCILING' || phase === 'UNCERTAIN') return 'EXECUTE';
  if (phase === 'COMPLETED' || phase === 'REFUNDED' || phase === 'PARTIAL' || phase === 'FAILED') return 'FINAL';
  return 'AUTHOR';
}
