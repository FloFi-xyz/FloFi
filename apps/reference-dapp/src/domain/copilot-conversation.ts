// SPDX-License-Identifier: AGPL-3.0-only
import { AGENT_COPY, agentTypedOf, BALANCE_ANSWER, changedAmount, contactNumber, type AgentChange, type AgentStep, type AgentTyped } from './agent-typed';
import { holdsRecoveryPhrase } from './bip39-english';
import { typesExportedKey, withoutExportedKeys } from './exported-keys';
import { looksForSource, mostOf, needed, placeName, resolveSource, SOURCE_COPY, type FinancialAmount, type FinancialIntent, type FundingNeed, type FundingSource, type Signers } from './financial-intent';
import { relativeAnswerIn, relativeAmountIn, relativeBasisPoints, relativeUnits, walletShare, type RelativeAmount } from './relative-amount';
import { figureOfAnother, spokenNumbers, type WrittenPart } from './written-number';
import { parseCloakIntent } from './cloak-intent';
import { visualPlaceholders } from './copilot-visuals';
import { accountAskOf } from './account-actions';
import { AGENT_MAX_ASKS, COPILOT_AGENT_LIMITS, COPILOT_AGENT_VERSION, type CopilotAgentFeedback, type CopilotAgentLifecycle, type CopilotAgentRequest, type CopilotAgentResult, type NotRunKind, type SurfaceAsk } from './copilot-agent';
import { percentSplit } from './percent-split';
import { aboutOf } from './automation-about';
import { answerRules, pickedOption, proposalRecall, proposeRules, readAutomationCall, RULE_LIMITS, rulesPendingOf, same as sameValue, type DismissCall, type ProposeCall, type RuleContext, type RuleItem, type RuleOption, type RulesOutcome, type RulesPending } from './automation-rules';
import { readGuidedCall } from './guided-flows';
import { readGuardianCall, type GuardianAsk, type GuardianCall } from './guardian-spec';
import { activeNetworkScope, introducedTestNetworks, mentionsTestNetwork, publicText, testNetworkMessage } from './network-scope';
import { inTimeZone, timeZoneOf } from './automation-zone';
import { automationFaq, groundAutomationDraft, matchAutomationFaq, newAutomationRequest, proposalSubject, proposalWords, rescheduleDraft, SAME_TIME } from './copilot-automation';
import type { AutomationInput } from './copilot-automation';
import { conditionAnswered, conditionCopy, conditionEdited, conditionOutcome, conditionRequest, type ConditionAnswer, type ConditionPending } from './condition-chat';
import type { ConditionContext, ConditionFacts } from './condition-authoring';
import { conditionLanguage, zonePhrase } from './condition-words';
import type { ReviewContext } from '@defi-workflow-engine/reference-linter';
import { commandIsValid, SEQUENCE_STEP_COMMANDS, type Command } from './commands';
import { bridgePairLabel, setupDraftOfCommand, type CanvasSetupDraft } from './canvas-action-setup';
import { editorReducer } from './editor';
import { isEmptyDraft, type Workflow } from './initial-workflow';
import { lendingDetails } from './lending-authoring';
import { workflowSteps, type WorkflowStep } from './workflow-steps';
import { editCommandFor, removeCommandFor } from './workflow-edits';
import { COINS_OF, COPILOT_AUTHORING_COMMANDS, COPILOT_NETWORK_LABEL, figuresWritten, COPILOT_POOLS, addressesWritten, amountInWords, amountQuote, amountReadings, amountsBesideShare, writtenAsDollars, writtenAsOtherMoney, writtenAsToken, checkedAmount, requestAssetLeftOut, writesAmount, writtenInstead, canonicalDecimal, copilotRejection, groundedAddress, groundedAmount, goalTokenLeft, groundedSigned, liquidityUnits, mentionedNetworks,
  nativeAssetNetwork, networkSaid, oneToken, percentWritten, protocolsSpelled, tokenNamed, planCopilotActions, proposalFromPlan, SELF_RECIPIENT, writtenPayments, type CarriedField, type CopilotOutcome, type Grounding, type SwapSource, type WrittenPayment,
  lendingWordsKeep, type LendingChoice } from './copilot-authoring';
import { SOLANA_LIQUIDITY_DEFAULT_SLIPPAGE, solanaLiquidityDetails, type SolanaLiquidityInput } from './solana-liquidity-authoring';
import { formatTokenAmount, parseTokenAmount } from './jupiter-authoring';
import { formatTokenAmount as shownAmount, shortAddress } from './wallet-portfolio';
import { ORCA_WHIRLPOOLS_DEVNET_LIQUIDITY } from '@defi-workflow-engine/action-registry';
import { orcaLiquidityAmounts, orcaSqrtPriceAtTick } from '@defi-workflow-engine/reference-compiler';
import { COPILOT_LIMITS, hasUnsafeCharacters, safeCopilotProse, type CopilotAction, type CopilotDeposit, type CopilotFeeTier, type CopilotLendingAction, type CopilotNetwork,
  type CopilotLendingProtocol, type CopilotSwapAction, type CopilotTransferAction } from './copilot-intent';
import { explicitInputAsset, explicitOutputAsset, financialIdentifiers, groundExplicitAssets, purchaseSlots, withoutIdentifiers } from './copilot-asset-intent';
import { answerDraftField, draftSlots, mergeDraftIntent, parseAgentIntent, validatedDraftFields, type DraftField, type ValidatedDraftField } from './copilot-draft';
import { applyRangeAnswer, readRangeAnswer, type RangeHold } from './copilot-range-dialogue';
import type { PoolPriceRead, PoolRef } from './pool-range';
import { canonicalSymbol } from './asset-catalogs';
import { catalogNetworkOfChatName, NETWORKS, networkIdentity, networkOfCopilot } from './network-registry';
import { swapButtonRequest } from './last-swap';
import { crossingButtonRequest } from './rebalance-crossing';
import { UNIVERSAL_NETWORKS } from '@defi-workflow-engine/workflow-contracts';
import { defaultUniversalOutput, resolveUniversalAsset } from './universal-bridge-authoring';
import { ROUTER_NETWORK_OPTIONS, routerNetworkOfInput } from './router-authoring';
import { COPILOT_TRANSCRIPT, COPILOT_V2_LIMITS, isCopilotIntentError, type CopilotAutomationOperation, type CopilotChanges, type CopilotGoal,
  COPILOT_ORDINAL_INDEX, type CopilotIntentV2, type CopilotOrdinal, type CopilotQuestionTopic, type CopilotReuseField, type CopilotTarget } from './copilot-intent-v2';
import { copilotCopy, type CarriedLabel, type CopilotCopy, type CopilotLanguage, type PositionRefusal } from './copilot-messages';
import { answerQuestion, stepSentence, stepSummary, type CopilotFacts } from './copilot-answers';
import { answerConcept, conceptCatalog, conceptFollowUp, conceptInWorkflow, conceptName, conceptQuestion, foldText, matchConcept, type ConceptId, type ConceptLevel,
  type ConceptProtocol, type ConceptState } from './intelligence/concepts';
import { ASSIST_COPY, correctTypos, questionLanguage, recipientOfferAnswer, requestLikeName, resumeRequest } from './copilot-assist';
import { matchPlatformTopic, platformAnswer, type PlatformSurface, type PlatformTopic } from './intelligence/platform-guide';
import { ecosystemOfAddress, maskSavedRecipients, matchSavedRecipients, reservedRecipientLabel, recipientLabelKey, savedRecipientAddress, savedRecipientLabel, SAVED_RECIPIENT_ECOSYSTEM_NAME, wholeRecipients,
  SAVED_RECIPIENT_LIMITS, SAVED_RECIPIENT_MARKER, type SavedRecipient, type SavedRecipientEcosystem } from './saved-recipients';
import { copilotNetworksMentioned, type CopilotNetworkId } from './network-registry';
import type { PendingAgentCapability } from './agent-rollout';
import { copilotLendingOwner, lendingChatPositionsText, lendingComparisonAnswer, lendingCopy, lendingLocalTurn, lendingOwnerRequiredText, lendingReadFailedText, lendingPositionsAnswer, lendingProtocolsWritten, lendingRanked, lendingQueryKey, lendingReadUnavailableText,
  lendingUnsupportedText, positionsFor, solanaLendingTalk, withoutLendingPromises, type CopilotLendingFacts, type CopilotLendingRead, type LendingLocalTurn,
  type OpenLendingQuestion } from './solana-lending-copilot';
import { agentMarketView, applyMarketPatch, marketPatchOf } from './market-agent-context';
import { backtestMemoryOf, isTestedRule, memoryOf, scenariosOf, type BacktestMemory } from './backtest-scenario';
import { testedRecall, type BacktestCard } from './backtest-text';
import { allocationAskOf, type AllocationAsk } from './allocation-ask';
import { allocationAnswer } from './allocation-chat';
import { OWN_CLOCK_ZONE } from './automation-zone';
import { ambiguousAnswer, marketAnswer, marketLocalTurn, marketUnsupportedText, sameToken, type CopilotMarketFacts, type CopilotMarketRead, type MarketContext, type MarketTokenRef } from './market-intelligence-chat';
import { marketMonitorAmbiguous, marketMonitorAnswer, marketMonitorAskText, marketMonitorSearch, marketMonitorTurn, marketMonitorUnsupportedText, monitorRequestLanguage, purchaseAnswered, searchChains, type MarketMonitorTurn,
  type MonitorPending } from './market-monitoring-chat';
import { analysedAsk, analysisTurn, portfolioOwner, portfolioOwnerMatches, portfolioAnswer, portfolioRequestLanguage, portfolioUnsupportedText, portfolioWalletRequiredText, threadOfAnalysis } from './portfolio-intelligence-chat';
import { aboutLiquidity, askedAloud, asksYield, balanceRefusal, fittedTo, namesOwnFunds, ownFundsIntent, portfolioGuard, portfolioIntent, portfolioIntentOf, portfolioScopeOf, threadAfter, type PortfolioIntent, type PortfolioSubject } from './portfolio-intent';
import { YIELD_RECALL, YIELD_ROWS, yieldComparisonText, yieldFailedText, yieldHistoryText, yieldHoldingsText, yieldListText, yieldMarketText, yieldOtherText, yieldPoolText, yieldRefusedText, yieldStoppedText, yieldUnreadText } from './yield-chat-text';
import { comparisonRead, depositRequested, inScope, integratedProtocol, marketMeant, marketsRead, protocolsWithout, readOf, yieldContextOf, yieldIntent, yieldLanguage, yieldScopeOf, type YieldAnswer, type YieldContext, type YieldFacts, type YieldIntent, type YieldRead } from './yield-chat';
import { registeredMarketId } from './yield-text';
import { asksWaiting, isWaiting, waitingElsewhere, waitingText, GUARDIAN_RECALL, guardianAnswer, guardianCalls, guardianChosen, guardianMessage, guardiansElsewhere, type GuardianFacts, type GuardianGiven, type GuardianMemory, type GuardianOutcome, type GuardianPending, type GuardianRead } from './guardian-chat';
import type { GuardianCard, GuardianThen } from './guardian-card';
import { yieldRequestWithAmounts } from './yield-execution';
import type { YieldMarket } from './yield-market';
import { connectWalletOption, PORTFOLIO_RECALL, PORTFOLIO_RECALL_MAX, portfolioConnectText, portfolioFailedText, portfolioNotHereText, portfolioReportList, portfolioReportText, portfolioUnreadText, portfolioUnservedText, type PortfolioReport } from './portfolio-chat';
import { marketDecimalsText, marketExecutionAmbiguous, marketExecutionNotes, marketExecutionRead, marketExecutionUnsupportedText, marketRequestLanguage, marketSellAssetText, marketSellText,
  marketAssetFailure, marketProgramUnsupportedText, marketStrategyAsset, unsupportedProgramToken, marketFundsNetwork, marketTokenNetwork, type MarketOrderMemory } from './market-execution';
import type { SolanaLendingAction } from './solana-lending-authoring';
import { lexiconAssets, lexiconNetworks, lexiconSuggestions, LEXICON_LIMITS, mergeLexicon, parseLexicon, parseMemoryStatement, statedSource, type LexiconEntry,
  type LexiconTarget, type MemoryStatement } from './copilot-lexicon';
import { learningCopy, MEMORY_NO, MEMORY_YES, refusalFor, suggestionNote, targetLabel, usedNote } from './copilot-learning-copy';
import { lintWorkflow } from '@defi-workflow-engine/reference-linter';
import { stepAssets, stepProjection, workflowSequence } from './workflow-sequence';
import { networkCapabilityProfile, swapCatalogAnswer, swapCatalogQuestion } from './intelligence/capability-api';
import { fiatReference, lookupAsset } from './intelligence/asset-resolution';
import { alternativeSource, amountSource, amountBalance, feeOnTopFor, relativeShortcut, shortcutAnswer, shortcutFigure, workflowTouches, NATIVE_FEE_RESERVE, type AwaitingAmount, type RelativeShortfall } from './amount-shortcuts';
import { intelligenceCopy } from './intelligence/copy';
import { type ShownLimit, type ShownPlan } from './authorization-terms';
import { depositNotes, depositQuestion, type DepositAsk, type DepositChoice } from './deposit-choice';
import { POOL_COPY, type PoolAsk } from './pool-choice';
import { loanNotes, loanOptions, loanQuestion, overText, loanRefusal, type LoanAsk, type LoanChoice, type LoanPlace } from './lending-choice';
import { kaminoRefusalText } from './kamino-account';
import { historyRecall, shownHistories } from './price-history-text';
import { directPayment, fundingSpend, type FeeContext, fundingSignatures as askedAtLeast, routeSeconds, fundingPlaces, shownOf, type FundingAmount, type FundingOutcome, type FundingPlan, type InclusiveSpend } from './funding-plan';
import { networkLines, totalOf, type FeeLine, type FeeWay } from './network-fees';
import { formatUsdMillionths } from './usd-estimate';
import { planGoal, type Goal, type GoalField, type GoalPlan, type GoalStep } from './intelligence/goal-planner';
import { copilotNetworksFor, lendingOffers, solanaLendingOffers } from './authoring-capabilities';
import { followOnSelection, type CryptoAction } from './crypto-action-picker';
import { formatAssetAmount } from '@defi-workflow-engine/action-registry';
import { BATCH_PAYMENT_MAX_RECIPIENTS, BATCH_PAYMENT_MIN_RECIPIENTS, BATCH_PAYMENT_NETWORKS, BATCH_PAYMENT_SOLANA_NETWORK, batchPaymentChain, createAuthoredBatchPayment,
  type BatchPaymentInput } from './batch-payment-authoring';
import type { RobinhoodTransferInput } from './robinhood-transfer-authoring';
import { displayTokenAmount } from './token-amount-display';
import { amountReading, applyBatchEdit, applyPaymentChange, bareAddress, BATCH_CHAT_COPY, batchChangeView, batchDistribution, eachPayment, exactShare, batchPaymentLines, batchViewOf, cleanPhrase, exactBatchNetwork, namedBatchWritten, readBatchEdit,
  batchEcosystem, resolveBatchRecipient, writtenRecipient, type BatchAnswers, type BatchAsk, type BatchEdit, type BatchRefusal, type NamedPayment, type PaymentChange } from './batch-payment-chat';
import { authoringAssetSymbol, resolveNetworkAsset } from './asset-catalogs';
import { lendingProfileOfReserve } from './supply-authoring';
import { contextCard, contextKey, derivedAmounts, holdsAmount, operationalState, privateAmounts, withoutFigures, type CopilotContextCard, type PreparedAmounts } from './intelligence/operational-state';
import { groundedProse } from './intelligence/grounding';
import { isSolanaPositionProtocol, liquidityPositionChoiceValid, liquidityPositionKey, type LiquidityPositionChoice, type LiquidityPositionOperation, type LiquidityPositionView } from './liquidity-positions';
import { assetNamed, closeNamed, describePosition, halfNamed, liquidityRemovalNamed, ordinalNamed, pairMatches, pairName, positionDetails, positionKey, positionLine,
  positionNetworksText, positionOptionLabel, positionSlippageBps, positionStepWallet, POSITION_FACT_LIMITS, protocolName, rangeFilterNamed, readPositionAnswer, shortPositionId,
  statedPercent, redactPositionIds, type CopilotLiquidityFacts } from './copilot-positions';
import { readStepEdit, STEP_EDIT_COPY, type StepEdit } from './step-reference';
import { detectLanguage, inPortuguese, readReplyLanguage } from './conversation-language';
import { termAnswer, termQuestion } from './operation-terms';
import { exactAmount, validShare } from './node-declaration';
import { answerReadOnly, readOnlyQuestion, type ReadOnlyQuestion } from './assistant-answers';
import { actionDiff, ADAPTATION_LIMITS, clarifiedAdaptation, confirmedAdaptation, correctionAdaptation, correctionCue, fieldsOfAction, inferredUse, mergeAdaptations, messageLanguage,
  NO_ADAPTATION, proposalReadings, type Adaptation, type AdaptationEvent, type LearningObservation, type ProposalReading, type ReadingField,
  type ReadingFields } from './copilot-adaptation';
import { mayDeliver, PLAN_HERE, PURCHASED, purchaseBeside } from './funds-ask';

/**
 * BUILD-COPILOT-002: the conversation engine. Pure: no React, no network, no wallet, no execution. It keeps a bounded
 * transcript for the model's context, the open request segment (the only text explicit values may come from), Flofi's own
 * open question, and the proposals Flofi showed. Every reference is resolved here against the canonical workflow and
 * the visible pending proposal; the model never names a node. Every outcome is a reply plus, at most, one Command that
 * the caller hands to the existing `propose`; the workflow changes only when the user clicks Apply.
 */
export type TranscriptEntry = { readonly role: 'user' | 'assistant'; readonly text: string;
  /** BUILD-FLOFI-AGENTIC-INTELLIGENCE-001: written in an agent conversation, which keeps a longer history and the model's own replies (`bounded`). */
  readonly agent?: true };
/** A proposal Flofi showed, as Flofi recorded it from the Command and its editor preview (never as the model described it). */
export type CopilotReferent = { readonly command: Command; readonly sentence: string; readonly step: WorkflowStep;
  /** BUILD-CHAT-LEARNING-002 (Copilot proposals only): how FloFi read each field, the request's own words (bounded), and whether the user applied it
   *  and FloFi still watches the applied step for a correction on the canvas. */
  readonly readings?: readonly ProposalReading[]; readonly request?: string; readonly applied?: boolean; readonly watched?: boolean;
  /** The workflow FloFi prepared whose amount this proposal repeats: "the same again" in another workflow takes nothing from it. */ readonly within?: string;
  /** BUILD-FLOFI-UFA-005: its amount is what was left of a limit that held the fees. */ readonly limit?: true };
export type ContextSnapshot = { readonly workflow: Workflow; readonly pending: object | null; readonly wallet: string | null; readonly walletChainId: string | null; readonly solanaOwner?: string | null };
type Resolved =
  | { readonly source: 'PENDING'; readonly step: WorkflowStep; readonly command: Command }
  | { readonly source: 'NODE'; readonly step: WorkflowStep }
  | { readonly source: 'REFERENT'; readonly step: WorkflowStep; readonly referent: CopilotReferent };
type DraftFill = { readonly kind: 'TARGET'; readonly target: Resolved } | { readonly kind: 'ACTION'; readonly patch: Readonly<Record<string, unknown>> }
  | { readonly kind: 'EXTRAS'; readonly extras: Extras };
/** BUILD-FLOFI-INTELLIGENCE-001: what each operational question asked in this request, and what the user corrected (content-free counters). */
export type ConversationLedger = { readonly asked: readonly { readonly field: string; readonly count: number }[]; readonly corrected: readonly string[];
  /** Questions about a field FloFi had already asked in this request (a settled question asked again is a defect to measure). */ readonly repeats: number;
  /** User turns since the request opened (time to a valid proposal, in turns). */ readonly turns: number };
/** Flofi's own open question: each button has a deterministic meaning, so answering it needs no model. */
type Draft = { readonly expected?: readonly DraftField[]; readonly validated?: readonly ValidatedDraftField[]; readonly grounding?: string;
  readonly intent: CopilotIntentV2; readonly options: readonly { readonly label: string; readonly fill: DraftFill }[]; readonly amountFill: boolean;
  readonly snapshot: ContextSnapshot;
  /** A bare amount answers Flofi's question for this pool token's maximum (FloFi's own question named it). */ readonly depositFill?: string;
  /** BUILD-P1: an open range answer — a value whose side FloFi asked about, or the side whose value it asked for (`copilot-range-dialogue.ts`). */
  readonly rangeHold?: RangeHold;
  /** BUILD-P1: the closed code of FloFi's own open question (a range answer is read locally only under FloFi's range questions). */
  readonly code?: string;
  /** What resolving the open request already settled (a chosen swap or position). */ readonly extras?: Extras;
  /**
   * BUILD-FLOFI-BETA-CRITICAL-RECOVERY-001: the user stated this amount relative to their balance ("todo o USDC que tenho", "half my ETH"); the
   * balance shortcut answers FloFi's amount question with it from a fresh read (never a guessed number).
   */
  readonly relative?: RelativeAmount;
  /** The (0-based) step of a request of several whose own amount is what FloFi asks: an answer, a share or a balance button fills that step alone. */ readonly amountStep?: number;
  /** BUILD-FLOFI-AI-ORCHESTRATION-001: the turn FloFi asked in (`ledger.turns`): a value on its own typed after something else was said is no longer only its answer. */ readonly at?: number;
  /** The question and the buttons shown, so "yes" never guesses among several. */ readonly question?: string; readonly shown?: readonly string[];
  /** The question as the history has it, when that is not its text (`sealed`). */ readonly line?: string;
  /** BUILD-CHAT-LEARNING-001: a mainnet FloFi's glossary suggested, offered first (picking it or another option is a feedback signal). */
  readonly suggestion?: CopilotNetworkId };
/** Values Flofi settled itself while resolving one request: values it carried, the swap whose output funds a position, a position and its portion. */
type Extras = { readonly carried?: readonly CarriedField[]; readonly swap?: SwapSource; readonly position?: string; readonly portion?: string;
  /** BUILD-FLOFI-INTELLIGENCE-001: the action is a goal plan's step (its assets were grounded per goal field, see `Grounding.explicitAssets`). */ readonly planned?: true;
  /** BUILD-FLOFI-UNIFIED-COPILOT-001: misspelled words whose reading FloFi already showed the user ("arbriturm" as Arbitrum One). */ readonly typos?: readonly string[];
  /** BUILD-FLOFI-UNIFIED-COPILOT-001: the step an edit or repeat already resolved (a later answer never asks "which step?" again). */ readonly target?: Resolved;
  /** BUILD-FLOFI-UNIFIED-COPILOT-001: the saved recipient (id) the user picked from FloFi's "which one?" buttons. */ readonly savedRecipient?: string;
  /** BUILD-P1: the bare number the user gave to FloFi's own percentage question (see `Grounding.answeredPercent`). */ readonly answeredPercent?: string;
  /** BUILD-P1: FloFi asked this request for its range (see `Grounding.rangeAsked`). */ readonly rangeAsked?: boolean;
  /**
   * BUILD-FLOFI-LIQUIDITY-LIFECYCLE-001: the owner's own close words from the Uniswap choice a short answer changes ("Arbitrum" after "exit and close
   * my Base position"). Only FloFi sets it, from a choice it prepared on those words; a model's CLOSE never burns an NFT.
   */
  readonly close?: true;
  /**
   * BUILD-FLOFI-BETA-CRITICAL-RECOVERY-001: FloFi asked for the cap of this (0-based) step of a sequence request, which spends what the earlier step
   * delivers in another asset ("troque 1 USDC por ETH e depois troque o ETH recebido por USDC"). Only FloFi sets it; a bare amount answers it.
   */
  readonly capStep?: number;
  /** The (0-based) steps whose cap the user gave in answer to FloFi's `capStep` question: they must still be funded by the step before them. */
  readonly capFunded?: readonly number[];
  /**
   * BUILD-FLOFI-PRODUCT-RELIABILITY-REVENUE-001 (R09–R12): the person's answers to FloFi's own questions about a Batch Payment written with names
   * (the saved recipient they picked, the address they gave for a name that is not saved, the reading of an ambiguous amount), by written recipient.
   */
  readonly batch?: BatchAnswers;
  /** The written recipient whose address FloFi asked for (a bare address answers it). */ readonly batchAsked?: string;
  /**
   * BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: what the person settled with FloFi's buttons for a Solana lending step (protocol, market, position), by
   * the 0-based step of the request; and the step FloFi's latest lending question was about. Only FloFi sets them.
   */
  readonly lending?: Readonly<Record<number, LendingChoice>>; readonly lendingStep?: number;
  /**
   * CG-005: the token(s) FloFi resolved from this conversation's market data (exact mints) and the fields it set from them (the Solana side and its
   * asset, and what an "instead" kept from the last market request). Only FloFi sets it; those fields are never read again from the words.
   */
  readonly market?: MarketExtras;
  /**
   * BUILD-FLOFI-AI-ORCHESTRATION-001: what the agent typed beside the request (`domain/agent-typed.ts`); present, even empty, on every request an agent made. It
   * stays with FloFi's open question, so the share, the contact or the protocol still holds when a button or a bare value answers it.
   */
  readonly typed?: AgentTyped;
  /** FloFi asked who receives this request, a contact or the person's own wallet (`payeeConfused`). */ readonly payeeAsked?: true;
  /** What FloFi computed for the change being applied ("100 → 600 USDC"), said with the proposal. */ readonly noted?: string;
  /** The request restates a proposal still open: "to 4 USDC" is its new amount, never an amount to receive. */ readonly revised?: true;
  /** The steps of a request of several whose amount is FloFi's own arithmetic on a change the person asked for ("10% more"): no number to look for in the words. */
  readonly computed?: readonly number[];
  /** A draft whose open amounts the surface could not read: it is laid out with them left to set. */ readonly draftNow?: true;
  /** `stepQuoteAsked` only: FloFi's cap question names the earlier step to quote. */ readonly quoting?: true };
/** What the agent typed for one action of the request: its own entry, or the change or goal the request is. */
const stepTyped = ({ typed }: Extras, index: number): AgentStep => typed?.steps?.[index] ?? (index === 0 ? typed?.change ?? typed?.goal : undefined) ?? {};
const withStepTyped = (extras: Extras, index: number, step: AgentStep): Extras => {
  const steps = [...extras.typed?.steps ?? []];
  while (steps.length <= index) steps.push(steps.length === 0 ? stepTyped(extras, 0) : {});
  steps[index] = step;
  return { ...extras, typed: { ...extras.typed, steps } };
};
type MarketExtras = { readonly carried: readonly CarriedField[]; readonly tokens: readonly MarketTokenRef[]; readonly kept: readonly string[] };
export type CopilotConversation = {
  readonly transcript: readonly TranscriptEntry[]; readonly segment: readonly string[]; readonly clarifications: number;
  readonly draft: Draft | null; readonly referents: readonly CopilotReferent[]; readonly language: CopilotLanguage;
  /** BUILD-CHAT-LEARNING-001: meanings the user stated in this conversation (never stored unless they accept FloFi's offer). */
  readonly aliases?: readonly LexiconEntry[];
  /** FloFi's open memory offer: its two buttons (or yes/no) answer it; anything else drops it. */
  readonly offer?: MemoryOffer | null;
  /** A reply language the user asked for in this conversation (wins over a saved preference). */
  readonly languageSet?: CopilotLanguage | null;
  /** Consecutive turns that ended without a proposal or an answer (a repeated failure is signalled once, at two). */
  readonly failures?: number;
  /** BUILD-CHAT-LEARNING-002: meanings FloFi inferred in this conversation (answers to its questions, corrections), inferred meanings the user
   *  corrected (withdrawn for this conversation), where FloFi's first question split the open request from the answers, and whether this
   *  conversation's language was already observed. */
  readonly adapted?: readonly LexiconEntry[]; readonly suppressed?: readonly { readonly term: string; readonly target: LexiconTarget }[];
  readonly askedAt?: number; readonly languageObserved?: boolean;
  /** BUILD-P1: every slot the open request has filled so far (reset with the request): only a never-filled slot is progress for the budget. */
  readonly slots?: readonly string[];
  /** BUILD-FLOFI-INTELLIGENCE-001: the open request's ledger (reset with the request). */
  readonly ledger?: ConversationLedger;
  /** BUILD-FLOFI-UNIFIED-COPILOT-001: the DeFi concept FloFi last explained, so "não entendi" or "e na Aave?" has a grounded subject. */
  readonly concept?: ConceptState | null;
  /** CG-004: the Solana tokens FloFi listed last (by exact mint) and the one(s) it researched last, so "research the 2nd" or "compare them" has a subject. */
  readonly market?: MarketContext | null;
  /**
   * BUILD-FLOFI-DEFI-INTELLIGENCE-001 (A05): what the portfolio report FloFi just showed was about, so "how much of that is on Solana?" has a subject: its closed scope and whose it
   * was, never a figure. It serves the next message only; another subject, wallet set or account ends it.
   */
  readonly portfolio?: PortfolioSubject | null;
  /**
   * BUILD-FLOFI-DEFI-INTELLIGENCE-001 (B03): the yield markets FloFi showed last, by id and in the order it numbered them, and the closed scope they were asked with: never a rate or a name.
   * Only one list is ever "the list": a list of tokens ends this one, and this one ends that, so "the 2nd" never means an older one.
   */
  readonly yields?: YieldContext | null;
  /** BUILD-FLOFI-STRATEGY-INTELLIGENCE-001: the recurring purchases tested here, by the letter each was shown by, so "now every two weeks" changes one part of one and an automation takes exactly what was tested. No result is in it. */
  readonly backtests?: BacktestMemory | null;
  /** CG-005: the last request to act on a market token (amount, asset, other network, direction): "into the third token instead" keeps the rest. */
  readonly marketOrder?: MarketOrderMemory | null;
  /** CG-008: the market monitoring FloFi asked about last (its token, and the schedule read so far): the next message only may complete it. */
  readonly marketMonitor?: MonitorPending | null;
  /** BUILD-FLOFI-DEFI-INTELLIGENCE-001 (C04): FloFi's open question about a condition: the person's own words so far. The next message only may complete it. */
  readonly conditionAsk?: ConditionPending | null;
  /**
   * BUILD-FLOFI-POSITION-GUARDIAN-001 (P09): the Guardians FloFi showed last, by id, FloFi's open question about one, and the cards on screen. None of it is ever sent: a model reads the note of
   * each answer (`GUARDIAN_RECALL`). Like `yields`, a list of anything else ends this one, and another wallet or account ends all of it.
   */
  readonly guardians?: GuardianMemory | null; readonly guardianAsk?: GuardianPending | null; readonly guardianCards?: readonly GuardianCard[] | null;
  /** FloFi's open, optional offer to save a typed public address in Credentials (never required; anything else drops it). */
  readonly recipientOffer?: RecipientOffer | null;
  /** Addresses whose save offer the user declined in this conversation: never offered again. */
  readonly recipientDeclined?: readonly string[];
  /**
   * BUILD-FLOFI-UNIFIED-COPILOT-001: the automation this conversation is about — the proposal FloFi last showed (and whether the owner created it),
   * or null input after a management turn — so "e se o preço cair?" or "muda para segunda" refers to it.
   */
  readonly automation?: { readonly input: AutomationInput | null; readonly created: boolean } | null;
  /**
   * BUILD-FLOFI-AI-ORCHESTRATION-001: the automations FloFi proposed from an agent's typed rules, in the order they were shown, and whether the owner created each. A
   * model changes one by saying the whole of it again (`ProposeCall.replaces`), and what it names of them is resolved here. Kept on this device: a model reads their `recall`.
   */
  readonly proposals?: readonly ProposedRule[];
  /**
   * BUILD-FLOFI-AI-ORCHESTRATION-001: FloFi's open choice about such rules ("which of your positions?"): the same call, what was already picked, and the options as they
   * were shown. A label says what the person holds, so only an option pressed or typed exactly answers it, here, and no model is told one. Any other message closes it.
   */
  readonly rulesAsk?: { readonly pending: RulesPending; readonly options: readonly RuleOption[]; /** Whose (`portfolioKeyOf`). */ readonly key: string } | null;
  /** BUILD-FLOFI-UNIFIED-COPILOT-001: every saved recipient this conversation has mentioned. Masking keeps using them even if the list is later
   * unavailable, renamed or removed, so a name once masked is never sent to a model in a later turn (local state only, never sent anywhere). */
  readonly recipientMasks?: readonly SavedRecipient[];
  /** A free-text agent question has no engine draft. Only a subsequent payment composition may use these words. */
  readonly batchQuestion?: { readonly words: readonly string[]; readonly snapshot: ContextSnapshot } | null;
  /**
   * BUILD-FLOFI-PRODUCT-RELIABILITY-REVENUE-001 (R09–R12): FloFi's open question about an edit of the Batch Payment ("which Pedro?", "Pedro's
   * address?"): the edit, the answers so far and what was asked, bound to the context it was asked in. Anything but an answer drops it.
   */
  readonly batchHold?: BatchHold | null;
  /**
   * BUILD-FLOFI-AI-ORCHESTRATION-001: the amounts of this conversation FloFi took from a balance (a share it filled in, its 25/50/75/Max buttons, a change of
   * one). Each says what the wallet holds, so no model is told any of them, wherever they stand (`privateAmounts`). Kept on this device; bounded.
   */
  readonly derived?: readonly string[];
};
type ProposedRule = { readonly input: AutomationInput; readonly created: boolean; /** Whose it was made for (`portfolioKeyOf`): it may name a position of theirs, which is no other wallet's. */ readonly key: string };
/** The newest of them: three proposals of one message, changed a few times. */
const MAX_PROPOSALS = 9;
/** How many of them are remembered; the oldest leave with the messages that held them. */
const MAX_DERIVED = 32;
const withDerived = (state: CopilotConversation, env: CopilotEnvironment, amount: string): CopilotConversation =>
  // The first one kept after a reload joins the ones the page no longer knows apart (`privateAmounts`).
  ({ ...state, derived: [...new Set([...derivedAmounts(env, state), amount])].slice(-MAX_DERIVED) });
export { BALANCE_ANSWER };
type BatchHold = { readonly edit: BatchEdit; readonly answers: BatchAnswers; readonly ask: BatchAsk; readonly snapshot: ContextSnapshot };
export type RecipientOffer = { readonly address: string; readonly ecosystem: SavedRecipientEcosystem; readonly suggestion: string | null;
  /** True once the user accepted and FloFi asked for the name. */ readonly naming: boolean };
/**
 * BUILD-CHAT-LEARNING-001: what the caller knows about this user's learning. It never decides grounding by itself: the engine validates every
 * entry again and applies the source rules of `copilot-lexicon.ts`. Absent = learning is not enabled: the engine behaves exactly as before.
 */
export type CopilotLearning = {
  /** AVAILABLE: a verified identity whose memory can be written. PAUSED: verified, memory turned off. ANONYMOUS: no verified identity.
   *  SESSION (BUILD-CHAT-LEARNING-002): in-conversation adaptation only — the deployment stores nothing. */
  readonly memory: 'AVAILABLE' | 'PAUSED' | 'ANONYMOUS' | 'UNAVAILABLE' | 'SESSION';
  /** How FloFi names whose memory it is, per reply language ("your wallet 0x12…ab", "esta conta do Telegram"); null when anonymous. */
  readonly owner: Readonly<Record<CopilotLanguage, string>> | null;
  readonly private: readonly LexiconEntry[]; readonly global: readonly LexiconEntry[]; readonly globalVersion: number | null;
  readonly language: CopilotLanguage | null;
  /** BUILD-CHAT-LEARNING-002: meanings learned automatically for this identity (LEARNED: inferred, never naming real funds or a token); whether
   *  persistent automatic learning is permitted for it now (deployment basis + the identity's own choice: observations are stored only when ON);
   *  and the language its earlier conversations were written in (only a starting point, never over the user's own words). */
  readonly learned?: readonly LexiconEntry[]; readonly automatic?: 'ON' | 'OFF'; readonly languageHint?: CopilotLanguage | null;
};
/** A memory change the engine only describes; the caller performs it on the user's verified identity (and reports a failure). */
export type MemoryAction = { readonly op: 'SAVE'; readonly entry: LexiconEntry } | { readonly op: 'FORGET'; readonly term: string } | { readonly op: 'FORGET_ALL' }
  | { readonly op: 'LANGUAGE'; readonly language: CopilotLanguage };
export type LearningSignal = 'CORRECTION' | 'CLARIFICATION_ANSWERED' | 'REPEATED_FAILURE' | 'SUGGESTION_CONFIRMED' | 'SUGGESTION_REJECTED';
type MemoryOffer = { readonly action: MemoryAction; readonly declined: string };
export type CopilotEnvironment = {
  /**
   * BUILD-FLOFI-AI-ORCHESTRATION-001: everything else the message asked for, as its validated calls hold it (`askedBeside`). "Save 0xabc as Maria and send 10 USDC to Ana": that address is the
   * contact's, so the send does not ask what it is. An answer of the model that corrects one call names only that one, so a surface keeps this from the first.
   */
  readonly beside?: string;
  /** BUILD-FLOFI-AUTOMATION-COMPLETE-001: the plan on screen as an automation repeats it, read by the surface right before a RECURRING_PLAN is answered. Absent: this surface repeats none. */
  readonly plan?: import('./automation-rules').RulePlan;
  /** Enables grounding of relative amounts only, never a signer or recipient. */
  readonly telegramPortfolio?: boolean;
  readonly timezone?: string; readonly workflow: Workflow; readonly context: ReviewContext; readonly wallet: string | null; readonly walletChainId: string | null;
  readonly pending: { readonly command: Command; readonly diff: readonly string[] } | null; readonly facts: CopilotFacts;
  /** Read-only Solana Devnet facts FloFi read itself (never the model's or the user's words); absent when not loaded. */
  readonly verified?: CopilotVerified;
  /** BUILD-CHAT-LEARNING-001: the user's learning context; absent when learning is not enabled on this deployment. */
  readonly learning?: CopilotLearning;
  /** Tests only: approved agent rollouts (audit A9). Absent in the product, where `AGENT_ROLLOUT_APPROVED` applies. */
  readonly agentRollout?: readonly PendingAgentCapability[];
  /**
   * P0 approved UX (board 02/16 §4): the active interface language. When present, every reply is written in it — FloFi's own copy and the model's
   * (sent as the turn's reply language) — whatever language the person typed in; their words are still understood in either language.
   */
  readonly interfaceLanguage?: CopilotLanguage;
  /**
   * BUILD-FLOFI-PRODUCT-RELIABILITY-REVENUE-001 (A09): the language this turn is answered in — the person's conversational language (their words,
   * or the language they explicitly chose), which the web chat reads itself. It wins over `interfaceLanguage`, which is then only the screen's.
   */
  readonly replyLanguage?: CopilotLanguage;
  /**
   * BUILD-FLOFI-UNIFIED-COPILOT-001: the signed-in account's Saved Recipients (public addresses with names), read by the surface from its verified
   * session. Absent: none are available here (signed out, unlinked channel, not migrated). A name selects an address only through the exact-name
   * rules of `saved-recipients.ts`; names and addresses are masked before anything is sent to a model.
   */
  readonly recipients?: readonly SavedRecipient[];
  /** The surface can save a recipient for this user (the web app, signed in): FloFi may offer to save a typed address. */
  readonly recipientWrites?: boolean;
  /** Where the conversation happens (default WEB): a chat channel never applies a change, it links to the owner's FloFi screen. */
  readonly surface?: PlatformSurface;
  /**
   * BUILD-P1: the surface reads a pool's price on request. A reply whose `pool` is set asks it to read that pool (read-only) and replay the same
   * turn with the read in `verified.pools`; a surface without it gets FloFi's explanation of what it could not confirm instead.
   */
  readonly poolReads?: boolean;
  /**
   * BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: the surface reads Kamino Lend / Jupiter Lend data on request (the owner's positions, a rate comparison).
   * A reply whose `lendingRead` is set asks it to read (read-only) and answer the same message again with the read in `verified.lending`.
   */
  readonly lendingReads?: boolean;
  /**
   * CG-004: the surface reads CoinGecko market data on request (Market Discovery, Token Intelligence). A reply whose `marketRead` is set asks it to
   * read (read-only) and answer the same message again with the read in `marketFacts`. A surface without it never gets a market answer from here.
   */
  readonly marketReads?: boolean; readonly marketFacts?: CopilotMarketFacts;
  /**
   * BUILD-FLOFI-DEFI-INTELLIGENCE-001 (A04): the surface reads the person's portfolio snapshot on request (the connected wallets and the account's). A reply whose `portfolioRead` is
   * set asks it to read and answer the same message again with `portfolioReport`. FloFi writes the answer from it; it never enters a model's request.
   */
  readonly portfolioReads?: boolean; readonly portfolioReport?: PortfolioReadResult;
  /**
   * BUILD-FLOFI-DEFI-INTELLIGENCE-001 (B03): the surface reads the yield markets on request (public data, no wallet). A reply whose `yieldRead` is set asks it to make that read and answer the
   * same message again with it added to `yieldFacts`. Without it, a question about yields keeps its routing.
   */
  readonly yieldReads?: boolean; readonly yieldFacts?: YieldFacts;
  /**
   * BUILD-FLOFI-DEFI-INTELLIGENCE-001 (C04): the surface looks up what a condition names: the yield markets of a network and, in the owner's browser only, their snapshot. A reply whose
   * `conditionRead` is set asks it to read and answer the same message again with `conditionFacts`. Neither ever enters a model's request.
   */
  readonly conditionReads?: boolean; readonly conditionFacts?: Pick<ConditionFacts, 'markets' | 'portfolio'>;
  /**
   * BUILD-FLOFI-POSITION-GUARDIAN-001 (P09): the surface reads the person's Guardians, their history and what can be prepared, on request. A reply whose `guardianRead` is set asks it to read and answer
   * the same message again with `guardianFacts`. Neither ever enters a model's request. Absent: this surface has no Guardians of its own, and a message about them keeps its routing.
   */
  readonly guardianReads?: boolean; readonly guardianFacts?: GuardianFacts;
  /** Of a workflow FloFi prepared (`isPreparedWorkflow`), the amounts it came with (`preparedAmounts`), which no model is told. Absent: which ones is not known, and none of its amounts is told. */
  readonly preparedAmounts?: PreparedAmounts | null;
  /** The signed-in account as the page knows it, by its opaque scope only (null: a guest): with the wallets, whose a portfolio report was. */
  readonly accountKey?: string | null;
  /** Tests only: the time pool reads are judged fresh against (default: now). */
  readonly now?: number;
  /**
   * BUILD-FLOFI-AGENTIC-INTELLIGENCE-001: the surface's live model is the LLM-first agent (`server/copilot-agent.ts`). The model then owns the
   * conversation: it answers ordinary questions itself (FloFi's canned concept, platform and automation answers are not routed before it), its
   * replies stay in the conversation's history, and a workflow capability it calls carries typed values the engine validates WITHOUT requiring
   * each one to be a literal word of the latest message (the model may resolve "the same", "make it 20", "half of that" from the conversation).
   * Unchanged: every value is still validated against FloFi's catalogs and grammar, an address must still be one the user typed or saved, and the
   * outcome is still only a proposal the user applies, reviews and signs. Absent or false: the interpreter's rules, exactly as before.
   */
  readonly agent?: boolean;
  /**
   * BUILD-FLOFI-AI-ORCHESTRATION-001: this message is an action and not a sentence: a pressed button, the exact text of an option FloFi offers now, an exact
   * command. With `agent` on, FloFi's phrase readers run only for one of these; what the person typed goes to the model, and nothing reads it first except
   * the refusals (a secret, a private operation) and the answers to FloFi's own open question. Without `agent` it changes nothing.
   */
  readonly structured?: boolean;
  /**
   * BUILD-FLOFI-AI-ORCHESTRATION-001: whether a bare amount in this message came from FloFi's balance buttons (25/50/75/Max or the share the person named).
   * A surface that does not say is taken as if it had: the amount is kept from the model. False: the person typed it, and it is theirs to tell.
   */
  readonly balanceAnswer?: boolean;
  /**
   * BUILD-FLOFI-AI-ORCHESTRATION-001: the amounts of the plan shown that FloFi took from a balance in another conversation, as a surface keeps them with the plan
   * (`CopilotConversation.derived`). A new conversation about the same plan tells a model none of them either.
   */
  readonly derivedAmounts?: readonly string[];
  /**
   * BUILD-FLOFI-PRODUCT-FIX-004 (P04): the surface has a Canvas that takes the chat's draft cards (the product chat beside the Editor). Absent: a step
   * whose amount is not known is asked about, as before (the approval surfaces and the channels show no Canvas).
   */
  readonly canvasDrafts?: boolean;
  /**
   * BUILD-FLOFI-UFA-003: the surface looks for the balance a request can come from (`sourceAsked`, then `resolveSourceAsked` with its portfolio read). Only then is a value in dollars kept as one:
   * without a price and a balance to convert it with, it is asked as an amount, as before.
   */
  readonly sourceReads?: boolean;
};
/** Engineering scope only: one FloFi-registered Orca position of the connected Solana Devnet wallet, as the position registry and the chain report it. */
export type CopilotPosition = { readonly positionMint: string; readonly status: string; readonly tickLower: number | null; readonly tickUpper: number | null;
  readonly liquidity: string | null };
export type CopilotVerified = {
  /** The Orca SOL/devUSDC pool price (devUSDC per SOL) and current tick, read from Solana Devnet. */
  readonly orcaPrice: { readonly price: string; readonly tickCurrentIndex: number } | null;
  /** The connected Solana Devnet wallet and its FloFi positions on that pool (null: not loaded). */
  readonly solanaOwner: string | null; readonly orcaPositions: readonly CopilotPosition[] | null;
  /** Swap output a reconciled execution left in the wallet: a reconciled Devnet swap's output, or a composition's undeposited swap output. */
  readonly remaining: readonly { readonly token: 'SOL' | 'devUSDC'; readonly amount: string }[];
  /**
   * BUILD-P1 pool conversational reliability: mainnet pool prices the surface read on chain for this turn (Orca SOL/USDC, a catalog network's
   * Uniswap v3 pool), each with its pool identity, slot or block and read time. FloFi computes a percentage range only from one of these.
   */
  readonly pools?: readonly PoolPriceRead[];
  /**
   * BUILD-FLOFI-LIQUIDITY-LIFECYCLE-001: the connected wallets' verified liquidity positions (Uniswap v3 on the catalog mainnets, Orca SOL/USDC on
   * Solana), read by the surface through FloFi's discovery route for the current owners. Absent: not read here (a channel, or not loaded yet).
   */
  readonly liquidity?: CopilotLiquidityFacts;
  /** BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: Kamino Lend / Jupiter Lend facts the surface read for the connected Solana owner this turn. */
  readonly lending?: CopilotLendingFacts;
  /**
   * BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: the Solana mainnet session owner lending facts are read for, when the surface states it apart from
   * `solanaOwner` (engineering certification keeps a Devnet `solanaOwner`; lending is mainnet only). Absent: `solanaOwner`.
   */
  readonly lendingOwner?: string | null;
};
/** The yield markets and, when the condition is about what the person holds, the wallet snapshot one condition needs. */
export type ConditionRead = { readonly markets: readonly { readonly network: string; readonly search: string }[]; readonly portfolio: boolean };
/** A05: the read behind one portfolio answer, or the closed code of why there is none. */
export type PortfolioReadResult = { readonly ok: true; readonly report: PortfolioReport } | { readonly ok: false; readonly code: string };
/** The lines of an estimate, in each language: the question may come in the other one. */
export type PlanCosts = Readonly<Record<'EN' | 'PT', readonly string[]>>;
export type CopilotReply = {
  /** BUILD-FLOFI-DEFI-INTELLIGENCE-001 (A04): FloFi needs the person's portfolio before it can answer (read-only; see `CopilotEnvironment.portfolioReads`). */
  readonly portfolioRead?: true;
  /** BUILD-FLOFI-DEFI-INTELLIGENCE-001 (B03): the public yield read FloFi needs before it can answer. Beside `portfolioRead`, both are needed and neither waits for the other. */
  readonly yieldRead?: YieldRead;
  /** B03: the markets this answer numbered or showed, for the surface to store with the message (ids and a closed scope), so "the 2nd" still means them after a reload. */ readonly yields?: YieldContext;
  /** The scenarios tested in the conversation after this answer, for the surface to store with it. */ readonly backtests?: BacktestMemory;
  /** A05: the subject the surface stores with this message (its scope, never a figure), so a follow-up still has one after a reload. */ readonly portfolio?: PortfolioSubject;
  /**
   * What the transcript keeps of this answer in place of its text (`withRecall`). The surface stores it with the message, so a conversation read back later tells a model exactly what the
   * live one did: that FloFi answered, never the balances, positions or figures it showed.
   */
  readonly recall?: string;
  /**
   * BUILD-FLOFI-PRODUCT-FIX-004 (P04): the steps of the request whose amount is not known yet, in order, as Canvas draft cards (after `command`'s steps
   * when there is one). The surface puts them on the Canvas; they are authoring only and nothing can be simulated while one is left.
   */
  readonly drafts?: readonly CanvasSetupDraft[];
  /** BUILD-FLOFI-AI-ORCHESTRATION-001: the person asked to drop the proposal that is open: the surface discards it, exactly as its Dismiss button does. */
  readonly dismiss?: true;
  /** BUILD-FLOFI-UFA-003: the request is covered only by several balances together, which no operation here takes from. What is known of it, for the surface; nothing of it is stored or told to a model. */ readonly funding?: FundingNeed;
  /** Whether the person means a plan of their own or the one shown, as the agent read it (absent: not said). It decides where the proposal goes, never what it is. */
  readonly placement?: 'NEW' | 'CONTINUE';
  /** BUILD-FLOFI-UFA-005: what it is about, when every part of it is known, for the surface to answer with until there is a simulation (`state/plan-costs.ts`). */ readonly costs?: PlanCosts;
  readonly routeProfile?: AgentStep['routeProfile'];
  /** BUILD-FLOFI-UFA-005: the amount of this proposal is a limit that holds the fees too. The notes say the fees are apart until the surface worked out what fits (`proposeWithin`). */ readonly feesIncluded?: true;
  /** BUILD-FLOFI-UFA-006 (P04): that request with its fees on top, which only the person's own press takes (`limitAsked`). A surface that did not work out what fits asks, and never proposes it. */ readonly limitDraft?: Draft;
  /** BUILD-FLOFI-UFA-006: the figures of the plan proposed and the limit it is held to, for the terms its person agrees to (`domain/authorization-terms.ts`). Of this surface alone: nothing of them is stored or told to a model. */ readonly shown?: ShownPlan; readonly limit?: ShownLimit;
  /** BUILD-FLOFI-AGENTIC-HARNESS-002 (P06): the model asked for one more of a step there is (REPEAT). Without it, the step just added said again is that step, never a second one. */ readonly again?: true;
  readonly code?: string; readonly kind: 'PROPOSAL' | 'AUTOMATION_PROPOSAL' | 'AUTOMATION_MANAGE' | 'ANSWER' | 'CLARIFICATION' | 'UNSUPPORTED' | 'FAILED' | 'MEMORY';
  readonly text: string; readonly notes: readonly string[];
  /** BUILD-FLOFI-COPILOT-PRESENTATION-001: `text` is the agent's own reply (Markdown with FloFi's checked visual blocks), rendered as rich text. */
  readonly agent?: true;
  /**
   * BUILD-FLOFI-UX-AUTOMATION-001: `text` is FloFi's own Markdown (a market answer: tables and lists, every provider text escaped), rendered as rich
   * text like an agent reply. Never a model's words.
   */
  readonly markdown?: true;
  /**
   * BUILD-FLOFI-AGENTIC-INTELLIGENCE-001: the step of the execution journey the user asked for in conversation (the agent's reading). The surface starts
   * FloFi's own journey for it; the step itself authorizes nothing, and executing still takes the user's explicit answers after a current Review.
   */
  readonly journey?: CopilotAgentLifecycle;
  /**
   * BUILD-FLOFI-UNIFIED-COPILOT-001: a public address the user explicitly asked to save under a name; the caller performs the save on the verified
   * account and reports the result. It authorizes nothing and is independent of any transaction.
   */
  readonly recipientSave?: { readonly label: string; readonly address: string; readonly ecosystem: SavedRecipientEcosystem };
  /** An automation-management request: the caller reads the owner's own automations and shows FloFi's view; a change needs the owner's confirmation. */
  readonly manage?: { readonly operation: CopilotAutomationOperation; readonly request: string };
  /** A FloFi page that answers a "where/how do I" question (relative path from the platform guide). */
  readonly link?: { readonly path: string; readonly label: string };
  /** FloFi's optional offer after a proposal (save the typed address): shown as its own message with its two answers; never required. */
  readonly offer?: { readonly text: string; readonly options: readonly string[] };
  /**
   * BUILD-FLOFI-AI-ORCHESTRATION-001: the automations this answer proposes, each with what the person should look at first; `automation` is set too when there is one alone.
   * `automationsReplace`: they take the place of the proposals on screen nobody created yet; when the one they change was created, the surface shows the change to the saved one.
   */
  readonly automations?: readonly RuleItem[]; readonly automationsReplace?: true;
  /** The person asked for the language of FloFi's own messages in this conversation; null: whichever they write in. The engine keeps it (`CopilotConversation.languageSet`); a surface with words of its own takes it here. */ readonly languageSet?: CopilotLanguage | null;
  /** The proposals this answer dropped, as the surface was given them: it closes their cards. Nobody had created them. */ readonly automationsDismissed?: readonly AutomationInput[];
  readonly options: readonly string[]; readonly automation?: AutomationInput; readonly command?: Command; readonly sentence?: string; readonly topic?: CopilotQuestionTopic;
  /** `stepQuoteAsked` only: the earlier step whose indicative delivery caps the step asked about. Never shown and never stored. */ readonly stepQuote?: StepQuote;
  /** BUILD-P1: the pool whose current price FloFi needs before it can continue (read-only; see `CopilotEnvironment.poolReads`). */
  readonly pool?: PoolRef;
  /** BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: the lending read FloFi needs before it can answer (read-only; see `CopilotEnvironment.lendingReads`). */
  readonly lendingRead?: CopilotLendingRead;
  /** CG-004: the market read FloFi needs before it can answer (read-only; see `CopilotEnvironment.marketReads`). */
  readonly marketRead?: CopilotMarketRead;
  /** P09: what FloFi has to read of the person's Guardians before it can answer (see `CopilotEnvironment.guardianReads`). */ readonly guardianRead?: GuardianRead;
  /** P09: the Guardians this answer numbered, by id, for the surface to store with the message, so "the 2nd" still means one of them after a reload. */ readonly guardians?: GuardianMemory;
  /** P09: the cards this answer puts on screen, each with the one button that does what it says. A card that was already there comes back as the same object. Absent: none is left. */ readonly guardianCards?: readonly GuardianCard[];
  /** P09: a workflow the server built for a Guardian or a position, for the surface to start as a workflow of its own: simulated, reviewed and signed like any other. */ readonly guardianPrepared?: import('../automations/views').PreparedWorkflowView;
  /** C04: what FloFi has to look up to know what a condition names (read-only; see `CopilotEnvironment.conditionReads`). */
  readonly conditionRead?: ConditionRead;
  /** BUILD-FLOFI-UNIFIED-COPILOT-001: the options are the user's own saved names, shown and sent exactly as saved (never translated). */ readonly verbatimOptions?: true;
  /** BUILD-CHAT-LEARNING-001: a memory change for the caller to perform (only after the user's own click or explicit statement). */
  readonly memory?: MemoryAction;
  /** Learned entries FloFi used to read this request (each also shown as a note) and content-free feedback signals. BUILD-CHAT-LEARNING-002:
   *  observations about the user's words (stored by the caller only when persistent automatic learning is permitted) and content-free events. */
  readonly learning?: ReplyLearning;
};
/** One step of a request on its own, as the quote service takes it, and whose wallets it leaves from and arrives in. */
export type StepQuote = { readonly step: number; readonly workflow: Workflow; readonly owner: string; readonly destination: string; readonly decimals: number };
export type ReplyLearning = { readonly used: readonly LexiconEntry[]; readonly signals: readonly LearningSignal[]; readonly observations?: readonly LearningObservation[];
  readonly events?: readonly AdaptationEvent[] };
/**
 * BUILD-FLOFI-INTELLIGENCE-001: a request may carry FloFi's sanitized context card (`intelligence/operational-state.ts`) and its fingerprint. The server
 * hands the card to the model only through the read-only `get_workflow_context` / `get_wallet_context` tools, and echoes the fingerprint so an
 * answer computed for another context is never applied.
 */
export type CopilotRequestV2 = { readonly version: '2'; readonly messages: readonly TranscriptEntry[]; readonly context?: CopilotContextCard; readonly contextKey?: string;
  /** P0 approved UX: the interface language the model must reply in. */ readonly replyLanguage?: CopilotLanguage };
export type CopilotResultV2 = { readonly ok: true; readonly intent: unknown; readonly contextKey?: string;
  /** BUILD-FLOFI-INTELLIGENCE-001: the numbers FloFi's own tools returned this turn (the server's facts), for grounding the model's explanation again here. */
  readonly groundingNumbers?: readonly string[];
  /** BUILD-FLOFI-AI-ORCHESTRATION-001: what an agent stated beside the intent. */ readonly typed?: AgentTyped } | { readonly ok: false; readonly code: string; readonly retryAfterSeconds?: number };
export type PendingTurn = { readonly before: CopilotConversation; readonly state: CopilotConversation; readonly snapshot: ContextSnapshot; readonly contextKey?: string;
  /** The report this message may be about: the turn's own state has already let it go. */ readonly portfolio?: PortfolioSubject | null;
  /** FloFi's open question about a token, which the same state has let go (`stillAsking`). */ readonly asking?: MonitorPending | null };
export type TurnStart = { readonly kind: 'LOCAL'; readonly reply: CopilotReply; readonly next: CopilotConversation }
  | { readonly kind: 'REMOTE'; readonly request: CopilotRequestV2; readonly turn: PendingTurn;
    /** The same turn as an agent request (`CopilotEnvironment.agent`): the surface sends this one and finishes with `finishAgentTurn`. */
    readonly agentRequest?: CopilotAgentRequest };
type Result = { readonly reply: CopilotReply; readonly next: CopilotConversation };

/** Every Command the Copilot may hand to `propose`: new authoring, typed edits of existing steps, and removal. */
export const COPILOT_V2_COMMANDS: ReadonlySet<string> = new Set([...COPILOT_AUTHORING_COMMANDS, 'SET_SUPPLY', 'SET_BORROW', 'SET_REPAY', 'SET_WITHDRAW',
  'SET_SOLANA_SWAP', 'SET_ROUTER_BRIDGE', 'SET_UNIVERSAL_BRIDGE', 'SET_UNISWAP_LIQUIDITY', 'SET_SOLANA_LIQUIDITY', 'SET_SWAP_AMOUNT', 'SET_SLIPPAGE', 'REMOVE',
  // BUILD-FLOFI-PRODUCT-RELIABILITY-REVENUE-001 (R09–R12): an edit of the Batch Payment card (recipients and amounts), the command the Canvas card uses.
  'SET_BATCH_PAYMENT',
  // BUILD-BASE-001: edits of catalog-network swaps, positions and transfers, with the same commands the Canvas uses.
  'SET_CRYPTO_ACTION', 'SET_RH_TRANSFER',
  // PR B: preparing a verified FloFi position for removal or exit (the owner still simulates, reviews and signs).
  'MANAGE_SOLANA_POSITION',
  // BUILD-FLOFI-LIQUIDITY-LIFECYCLE-001: preparing one verified mainnet position for a collection, partial removal, exit or close (same rule).
  'MANAGE_LIQUIDITY_POSITION',
  // BUILD-FLOFI-INTELLIGENCE-001: a goal plan's ordered single-action steps, applied as one change (each step is one of the authoring commands above).
  'ADD_SEQUENCE',
  // BUILD-FLOFI-AI-ORCHESTRATION-001: "remove both", as the Canvas removes several cards at once.
  'REMOVE_MANY']);
export const emptyConversation = (): CopilotConversation => ({ transcript: [], segment: [], clarifications: 0, draft: null, referents: [], language: 'EN' });

// ── Restoring an open question (BUILD-FLOFI-CONVERSATION-HISTORY-001) ──────────────────────────────────────────────────────────────────────
/**
 * What FloFi's open question was asked against, comparable across a reload or another device: the plan's identity, revision and content digest,
 * and the wallets. A question asked while a proposal was pending is never restorable (the proposal is not kept), so it has no binding.
 */
export type CopilotBinding = { readonly workflowId: string; readonly revision: number; readonly digest: string; readonly wallet: string | null;
  readonly walletChainId: string | null; readonly solanaOwner: string | null };
/** The open request as it may be kept with a conversation: the engine's own state for it (never a referent, an offer, a saved name or learning), and its binding. */
export type RestorableCopilot = { readonly format: 'flofi.copilot-question.v1'; readonly state: CopilotConversation; readonly bound: CopilotBinding;
  /**
   * BUILD-FLOFI-PRODUCT-FIX-002 (P08): the saved recipients the request's words named, by id only (never a label or an address). A restored
   * question comes back only where every one of them is still in the account's list, which then masks those names again before any model turn.
   */
  readonly recipientIds?: readonly string[] };
/** A digest of a plan's canonical content (keys sorted): equality only, never security. */
function contentDigest(value: unknown): string {
  const canonical = (item: unknown): string => Array.isArray(item) ? `[${item.map(canonical).join(',')}]`
    : item && typeof item === 'object' ? `{${Object.keys(item).sort().filter(key => (item as Record<string, unknown>)[key] !== undefined)
      .map(key => `${JSON.stringify(key)}:${canonical((item as Record<string, unknown>)[key])}`).join(',')}}` : JSON.stringify(item) ?? 'null';
  const text = canonical(value);
  let a = 0x811c9dc5, b = 0x01000193;
  for (let index = 0; index < text.length; index++) { const code = text.charCodeAt(index); a = Math.imul(a ^ code, 16777619) >>> 0; b = Math.imul(b ^ code, 2246822519) >>> 0; }
  return `${text.length.toString(36)}.${a.toString(36)}.${b.toString(36)}`;
}
/**
 * What a restored authoring slot outside the Copilot (an exact Send's destination, the Buy Bitcoin question) was asked against: the plan's
 * identity, revision and content, and the wallet. It is answered only in that same context; any other context drops it.
 */
export type PlanBinding = { readonly workflowId: string; readonly revision: number; readonly digest: string; readonly wallet: string | null };
export const planBinding = (workflow: Workflow, wallet: string | null): PlanBinding =>
  ({ workflowId: workflow.workflowId, revision: workflow.revision, digest: contentDigest(workflow), wallet });
export function copilotBinding(snapshot: ContextSnapshot): CopilotBinding | null {
  if (snapshot.pending !== null) return null;
  return { workflowId: snapshot.workflow.workflowId, revision: snapshot.workflow.revision, digest: contentDigest(snapshot.workflow), wallet: snapshot.wallet,
    walletChainId: snapshot.walletChainId, solanaOwner: snapshot.solanaOwner ?? null };
}
/** A restored question's placeholder context: never the context of any turn, so it is stale until `rebindCopilot` finds the context it was asked in. */
const UNBOUND_WORKFLOW = Object.freeze({ workflowId: '', revision: -1, nodes: [] }) as unknown as Workflow;
export const UNBOUND_SNAPSHOT: ContextSnapshot = Object.freeze({ workflow: UNBOUND_WORKFLOW, pending: null, wallet: null, walletChainId: null, solanaOwner: null });
// Review CHAT-6/CHAT-13 (least data): never `recipientMasks` (whole saved-recipient rows, addresses included: a conversation that masked a name is
// not kept at all, below), and never `failures` (it only feeds a learning signal, and history stays apart from learning).
const KEPT_STATE = ['transcript', 'segment', 'clarifications', 'language', 'languageSet', 'slots', 'ledger', 'askedAt', 'derived'] as const;
/**
 * The open request of `state` as it may be kept, or null: only a FloFi question about the request itself (a missing amount, token, network,
 * destination or choice), asked against no pending proposal and with no Batch Payment question of its own open. Plain data only. Review CHAT-6:
 * never in a conversation that masked a saved recipient's name (its masks keep that name from a model, and they are not kept).
 */
/** Final review (TRANSFER-PAYMENTS-1): whether the request's words (its transcript and open segment) name one of `recipients` (label, part of it, address). */
export function namesSavedRecipient(state: Pick<CopilotConversation, 'transcript' | 'segment'>, recipients: readonly SavedRecipient[]): boolean {
  return recipients.length > 0 && [...(state.transcript ?? []).map(entry => entry.text), ...state.segment ?? []]
    .some(text => maskSavedRecipients(text, recipients) !== text.normalize('NFC'));
}
export function restorableCopilot(state: CopilotConversation, recipients: readonly SavedRecipient[] = []): RestorableCopilot | null {
  // BUILD-FLOFI-PRODUCT-FIX-002 (P08): an engine question (a draft), or the payment request the agent holds while its own free-text question is open
  // ("Which network?" after "enviar 0.1 usdc para alrimar e dayane"): that request has no draft and was never kept, so reopening the conversation
  // lost it and "arbitrum" was read as a new, unrelated message.
  const draft = state.draft, held = draft ? null : state.batchQuestion ?? null;
  if ((!draft && !held) || state.batchHold || state.offer || state.recipientOffer) return null;
  // Saved recipients the request named and a turn masked are kept by id only (re-resolved and masked again on restore). Final review
  // (TRANSFER-PAYMENTS-1): one naming a saved recipient no turn masked (a local edit, an answer here) is still not kept: the page that reopens it
  // might no longer know that name, and the next model turn would send it unmasked.
  const masked = state.recipientMasks ?? [], recipientIds = [...new Set(masked.map(recipient => recipient.id))];
  if (namesSavedRecipient(state, recipients.filter(recipient => !recipientIds.includes(recipient.id)))) return null;
  if (masked.some(recipient => !recipients.some(live => live.id === recipient.id && live.label === recipient.label))) return null;
  const bound = copilotBinding(draft ? draft.snapshot : held!.snapshot);
  if (!bound) return null;
  const kept: Record<string, unknown> = { referents: [] };
  if (draft) { const { snapshot: _snapshot, ...question } = draft; void _snapshot; kept.draft = question; }
  else { kept.draft = null; kept.batchQuestion = { words: held!.words }; }
  for (const key of KEPT_STATE) if (state[key] !== undefined) kept[key] = state[key];
  try { return { format: 'flofi.copilot-question.v1', state: JSON.parse(JSON.stringify(kept)) as CopilotConversation, bound, ...recipientIds.length ? { recipientIds } : {} }; }
  catch { return null; }
}
const isRecord = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
/** Review CHAT-7: a step a kept question points at is one of the plan's own steps (bound by the plan's content), never a pending or earlier proposal. */
const nodeTarget = (target: unknown) => isRecord(target) && target.source === 'NODE' && isRecord(target.step);
const keptExtras = (extras: unknown) => isRecord(extras) && (extras.target === undefined || nodeTarget(extras.target));
/**
 * A kept question read back (shape checked; nothing guessed), its context still unbound. Only the kept fields come back (never an offer, a Batch
 * Payment hold, an automation, learned meanings or a referent), and only a question whose answer buttons fill the request itself or one of the
 * plan's own steps (never a pending proposal or an earlier proposal). `saved` is that same allow-listed record, as it may be kept again.
 * Review CHAT-7: its intent must read again under the model contract's own parser and what the request already settled (`extras`) must point at no
 * proposal, otherwise the question does not come back (a record of another version is dropped, never half-read). Review CHAT-6: a record that
 * still carries saved-recipient masks (never kept now) does not come back at all: without its masks, a name it masked could reach a model.
 */
export function restoredCopilot(value: unknown): { readonly state: CopilotConversation; readonly bound: CopilotBinding; readonly saved: RestorableCopilot;
  readonly recipientIds: readonly string[] } | null {
  if (!isRecord(value) || value.format !== 'flofi.copilot-question.v1' || !isRecord(value.state) || !isRecord(value.bound)) return null;
  const stored = value.state, bound = value.bound, draft = stored.draft;
  // P08: a held payment request (no draft): only its bounded words, as the user wrote them in this conversation.
  const heldWords = !isRecord(draft) && isRecord(stored.batchQuestion) && Array.isArray(stored.batchQuestion.words)
    && stored.batchQuestion.words.length > 0 && stored.batchQuestion.words.length <= COPILOT_V2_LIMITS.maxSegmentUserTurns
    && stored.batchQuestion.words.every(word => typeof word === 'string' && word.length > 0 && word.length <= COPILOT_LIMITS.maxUserMessageLength)
    ? stored.batchQuestion.words as readonly string[] : null;
  const recipientIds = value.recipientIds === undefined ? [] : Array.isArray(value.recipientIds) && value.recipientIds.length <= SAVED_RECIPIENT_LIMITS.maxPerAccount
    && value.recipientIds.every(id => typeof id === 'string' && /^[A-Za-z0-9_-]{1,80}$/.test(id)) ? value.recipientIds as readonly string[] : null;
  if (!recipientIds) return null;
  if (!heldWords) {
    if (!isRecord(draft) || !isRecord(draft.intent) || !Array.isArray(draft.options) || !draft.options.every(option => isRecord(option) && typeof option.label === 'string'
      && isRecord(option.fill) && (option.fill.kind === 'ACTION' && isRecord(option.fill.patch) || option.fill.kind === 'EXTRAS' && keptExtras(option.fill.extras)
        || option.fill.kind === 'TARGET' && nodeTarget(option.fill.target)))) return null;
    if (draft.extras !== undefined && !keptExtras(draft.extras)) return null;
    try { parseAgentIntent(draft.intent, isRecord(draft.extras) ? agentTypedOf(draft.extras.typed) : undefined); } catch { return null; }
  }
  if (stored.recipientMasks !== undefined && !(Array.isArray(stored.recipientMasks) && stored.recipientMasks.length === 0)) return null;
  const state: Record<string, unknown> = {};
  for (const key of KEPT_STATE) if (stored[key] !== undefined) state[key] = stored[key];
  if (!Array.isArray(state.transcript) || !state.transcript.every(entry => isRecord(entry) && (entry.role === 'user' || entry.role === 'assistant') && typeof entry.text === 'string')) return null;
  if (!Array.isArray(state.segment) || !state.segment.every(line => typeof line === 'string') || (state.language !== 'EN' && state.language !== 'PT')) return null;
  if (state.derived !== undefined && !(Array.isArray(state.derived) && state.derived.every(amount => typeof amount === 'string' && amount.length <= COPILOT_LIMITS.maxValueLength))) return null;
  if (typeof bound.workflowId !== 'string' || typeof bound.revision !== 'number' || typeof bound.digest !== 'string') return null;
  const binding: CopilotBinding = { workflowId: bound.workflowId, revision: bound.revision, digest: bound.digest, wallet: typeof bound.wallet === 'string' ? bound.wallet : null,
    walletChainId: typeof bound.walletChainId === 'string' ? bound.walletChainId : null, solanaOwner: typeof bound.solanaOwner === 'string' ? bound.solanaOwner : null };
  const ids = recipientIds.length ? { recipientIds: [...recipientIds] } : {};
  if (heldWords) {
    let saved: RestorableCopilot;
    try { saved = JSON.parse(JSON.stringify({ format: 'flofi.copilot-question.v1', state: { ...state, referents: [], draft: null, batchQuestion: { words: heldWords } },
      bound: binding, ...ids })) as RestorableCopilot; } catch { return null; }
    return { state: { ...emptyConversation(), ...state as Partial<CopilotConversation>, referents: [], draft: null,
      batchQuestion: { words: [...heldWords], snapshot: UNBOUND_SNAPSHOT } }, bound: binding, saved, recipientIds };
  }
  const { snapshot: _snapshot, ...question } = draft as Record<string, unknown>; void _snapshot;
  let saved: RestorableCopilot;
  try { saved = JSON.parse(JSON.stringify({ format: 'flofi.copilot-question.v1', state: { ...state, referents: [], draft: question }, bound: binding, ...ids })) as RestorableCopilot; }
  catch { return null; }
  return { state: { ...emptyConversation(), ...state as Partial<CopilotConversation>, referents: [], draft: { ...question as unknown as Draft, snapshot: UNBOUND_SNAPSHOT } },
    bound: binding, saved, recipientIds };
}
/**
 * The restored question bound to `now` — only when `now` is exactly the context it was asked in (the same plan, revision and content, no pending
 * proposal, the same wallets); null otherwise (it stays unbound, and an answer is refused as stale, as for any question whose context changed).
 */
export function rebindCopilot(state: CopilotConversation, bound: CopilotBinding, now: ContextSnapshot,
  /** P08: the saved recipients the kept request named (ids) and the account's list now; every one must still be there, or nothing is rebound. */
  named: { readonly ids: readonly string[]; readonly recipients: readonly SavedRecipient[] } = { ids: [], recipients: [] }): CopilotConversation | null {
  const unboundDraft = state.draft?.snapshot === UNBOUND_SNAPSHOT, unboundHeld = !state.draft && state.batchQuestion?.snapshot === UNBOUND_SNAPSHOT;
  if (!unboundDraft && !unboundHeld) return null;
  const current = copilotBinding(now);
  if (!current || JSON.stringify(current) !== JSON.stringify(bound)) return null;
  const masks = named.ids.map(id => named.recipients.find(recipient => recipient.id === id));
  // A renamed recipient is not the name the request's words used: its old name would no longer be masked, so the request does not come back.
  if (masks.some(recipient => !recipient || !namesSavedRecipient(state, [recipient]))) return null;
  const restoredMasks = masks.length ? { recipientMasks: masks as SavedRecipient[] } : {};
  return unboundDraft ? { ...state, ...restoredMasks, draft: { ...state.draft!, snapshot: now } }
    : { ...state, ...restoredMasks, batchQuestion: { words: state.batchQuestion!.words, snapshot: now } };
}
export const snapshotOf = (env: CopilotEnvironment): ContextSnapshot =>
  ({ workflow: env.workflow, pending: env.pending, wallet: env.wallet, walletChainId: env.walletChainId, solanaOwner: env.verified?.solanaOwner ?? null });
/** What changed between two snapshots, by identity: the IR and the pending proposal are immutable objects replaced on every change. */
export function contextChange(a: ContextSnapshot, b: ContextSnapshot): 'WORKFLOW' | 'PROPOSAL' | 'WALLET' | null {
  if (a.workflow !== b.workflow) return 'WORKFLOW';
  if (a.pending !== b.pending) return 'PROPOSAL';
  return a.wallet !== b.wallet || a.walletChainId !== b.walletChainId || (a.solanaOwner ?? null) !== (b.solanaOwner ?? null) ? 'WALLET' : null;
}

export const mentionsPrivacyKey = (text: string) => /\b(?:(?:viewing|spending)[\s_-]*keys?|chaves?\s+de\s+(?:visualiza[çc][ãa]o|gasto))\b/i.test(text);
// Route confidential wording before public authoring, even on deployments without the private execution engine.
// Names, own-wallet wording, private messages and general questions ("Escola Privada", "my private wallet",
// "with a private message", "are transactions private?") stay ordinary requests.
const PRIVACY_ASSET = String.raw`(?:swaps?|transfers?|deposits?|withdrawals?|balances?|sol|usdc|usdt)`;
const PRIVACY_EN = new RegExp(String.raw`\bprivately\b|\bprivate\s+${PRIVACY_ASSET}\b|\bprivacy\s+${PRIVACY_ASSET}\b|\b(?:un)?shield(?:ed|ing)?\s+(?:\d|${PRIVACY_ASSET}\b)` +
  String.raw`|\b(?:via|using|with|through|on|in|into|from)\s+cloak\b|\bcloak\s+${PRIVACY_ASSET}\b|\bprivate\s+sends?\b|\bin\s+private\b`, 'i');
export const PRIVACY_PT = /\bprivadamente\b|\bde\s+forma\s+privada\b|\bcom\s+privacidade\b|\b(?:saldos?|swaps?|dep[óo]sitos?|saques?|envios?|sol|usdc|usdt)\s+privad[oa]s?\b|\b(?:transfer[êe]ncias?|trocas?)\s+privadas?\b|\b(?:usando|pelo|pela|com)\s+(?:o\s+)?cloak\b|\bde\s+(?:maneira|modo)\s+privad[oa]\b|\bem\s+privado\b/i;
/**
 * BUILD-FLOFI-CLOAK-ACCESS-CHAT-001 (P03): a request the local Cloak reader (`parseCloakIntent`) already understands as a private operation is a
 * private request, however it is phrased ("Você pode adicionar saldo na minha Solana privada?", "add funds to my private Solana account"). The
 * boundary and the reader no longer disagree: before, the reader recognised such a deposit while this gate let it through to the public
 * conversation. Three guards keep ordinary messages ordinary: the message must say it is private (or Cloak) itself, since the reader also
 * accepts plain verbs like "withdraw" inside an open private draft; it must be about money (a balance, funds, an account, a wallet or one of
 * Cloak's assets); and a question that only asks what something is ("what is a private key?", "o que é saldo privado?") is not a request.
 * Key material never qualifies here: it has its own refusal.
 */
const PRIVATE_SAID = /\b(?:privat(?:e|ely)|privad[oa]s?|privadamente|cloak|confidential(?:ly)?|confidencia(?:l|is)|confidencialmente|shielded)\b(?!\s+labs)/i;
const MONEY_CONTEXT = /\b(?:saldos?|balances?|funds?|fundos|dinheiro|money|contas?|accounts?|carteiras?|wallets?|solana|sol|usdc|usdt|cloak|dep[óo]sit\w*|deposit\w*|envi\w*|send|transfer\w*|pag\w*|pay\w*|sac\w*|saqu\w*|retir\w*|withdraw\w*|resgat\w*|swap\w*|troc\w*|troqu\w*)\b/i;
const DEFINITION_ONLY = /^\s*(?:what\s+(?:is|are|does)|what's|o\s+que\s+(?:é|e|são|sao|significa)|explain|explique|define|defina|qual\s+(?:é|e)\s+a\s+diferen[çc]a)(?=[\s?.!,]|$)/i;
// "Private" naming something other than the person's own money: private equity, the private sector, a private school or bank.
const NOT_PERSONAL_PRIVACY = /\b(?:private|privad[oa]s?)\s+(?:equity|sector|company|companies|school|schools|hospital|bank(?:ing)?|banco|setor|empresas?|escolas?|ensino|previd[eê]ncia)\b|\b(?:setor|empresas?|escolas?|ensino|banco|previd[eê]ncia|cr[eé]dito|venda)\s+privad[oa]s?\b|\bprivate\s+(?:credit|sale|placement|markets?)\b/i;
// Where a deposit goes: the private balance, account or Solana, or Cloak; never "my private wallet", which names an ordinary wallet.
const PRIVATE_DESTINATION = /\b(?:private|privacy)\s+(?:solana\s+)?(?:balance|account|funds|solana)\b|\b(?:saldo|conta|solana|fundos|dinheiro)\s+privad[oa]s?\b|\bcloak\b(?!\s+labs)/i;
const OWN = /\b(?:my|mine|i|me|meu|minha|meus|minhas|eu|quero|posso|pode|consigo|deposito|envio|saco|retiro|tenho)\b/i;
export function requestsPrivateOperation(text: string): boolean {
  const normalized = text.normalize('NFKC');
  if (!PRIVATE_SAID.test(normalized) || !MONEY_CONTEXT.test(normalized) || SECRET_WORDS.test(normalized) || mentionsPrivacyKey(normalized)) return false;
  if (DEFINITION_ONLY.test(normalized) && !OWN.test(normalized)) return false;
  if (NOT_PERSONAL_PRIVACY.test(normalized)) return false;
  // Only what the reader reads as money coming INTO the private balance, or a look at it. A send, withdrawal or swap still needs one of the
  // explicit markers above: "send 1 SOL to my private wallet" pays the person's own (public) wallet, and stays an ordinary request.
  const seed = parseCloakIntent(normalized);
  // A balance look must be the person's own private money ("quanto tenho na minha carteira privada?"), not a question about a private market.
  if (seed?.kind === 'balance') return OWN.test(normalized) && (PRIVATE_DESTINATION.test(normalized) || /\b(?:private\s+wallet|carteira\s+privada)\b/i.test(normalized));
  return seed?.kind === 'deposit' && PRIVATE_DESTINATION.test(normalized);
}
export function requestsPrivacy(text: string): boolean {
  const normalized = text.normalize('NFKC');
  return PRIVACY_EN.test(normalized) || PRIVACY_PT.test(normalized) || requestsPrivateOperation(normalized)
    || /\b(?:use|usar|usa)\s+(?:o\s+)?cloak\b(?!\s+labs)|\bcloak\s+(?:payroll|batch|folha|lote)\b/i.test(normalized)
    || /\b(?:send|transfer|pay|deposit|withdraw|swap|envi\w*|pag\w*|sac\w*|deposit\w*|troqu\w*)\b[^\n]*\b(?:private|confidential|confidencial)\b[\s).!?]*$/i.test(normalized)
    || /\b(?:out of|my|do meu|no meu|meu)\s+cloak\b(?!\s+labs)/i.test(normalized)
    || /\b(?:confidentially|confidencialmente|with\s+privacy|com\s+sigilo|em\s+sigilo|de\s+forma\s+confidencial|sem\s+revelar|without\s+revealing)\b/i.test(normalized)
    || /\b(?:confidential|shielded|private)\s+(?:payroll|payments?|transfers?|deposits?|withdrawals?|sends?|balance|swaps?|schedule|account|mode|funds(?!\s+ltd))\b/i.test(normalized)
    || /\b(?:saldo|envio|pagamentos?|transfer[êe]ncias?|folha(?:\s+de\s+pagamento)?|dep[óo]sito|saque|troca)\s+(?:confidencia(?:l|is)|privad[oa]s?)\b/i.test(normalized)
    || /\b(?:deposit\w*|deposi[çc][ãa]o|add|move|put|coloque|adicion\w*|sac\w*|retir\w*|saldo|balance|quanto|how much|funds)\b.{0,240}\b(?:to|no|na|para|do|da|com|pelo)\s+(?:o\s+)?cloak\b(?!\s+labs)/i.test(normalized)
    || /\b(?:to|no|na|para)\s+(?:o\s+)?cloak\b(?!\s+labs)/i.test(normalized)
    || /\bcloak\s+(?:saldo|balance|deposit|withdraw|send|pay|swap|saque|pagamento|dep[óo]sito)\b/i.test(normalized)
    || /\b(?:cloak_|cloak\s+(?:status|workflow|schedule|cancel)|private\s+(?:payments?|batch|payroll|automation|workflow)|confidential payroll|pagamentos? privados?|folha confidencial|automaç(?:ão|ões) privad)/i.test(normalized);
}
export const privacyUnavailable = (language: 'EN' | 'PT') => language === 'PT'
  ? 'As operações privadas estão indisponíveis. Nenhuma operação pública foi criada para este pedido.'
  : 'Private operations are unavailable. No public action was created for this request.';

const SECRET_WORDS = /\b(?:private[\s_-]*keys?|secret[\s_-]*keys?|seed[\s_-]*phrases?|recovery[\s_-]*phrases?|mnemonics?|chaves?[\s_-]*privadas?|frases?[\s_-]*(?:semente|secretas?|de\s+recupera[cç][aã]o)|palavras[\s_-]*secretas)\b/i;
const HEX_SECRET = /(?<![0-9a-fA-F])(?:0x)?[0-9a-fA-F]{64}(?![0-9a-fA-F])/;
// BUILD-FLOFI-AI-ORCHESTRATION-001: a recovery phrase is told by its words (the BIP-39 list), not by twelve short words in a row: "swap half the usdc into eth
// and then supply the rest into aave" was refused as one, on every surface.
// BUILD-BITCOIN-WALLET-005 (P09): and a key in the other shapes a wallet exports it in (`exported-keys.ts`), with an agent and without one: either way a model would read it.
export const looksSecret = (text: string): boolean => mentionsPrivacyKey(text) || SECRET_WORDS.test(text) || HEX_SECRET.test(text) || holdsRecoveryPhrase(text) || typesExportedKey(text);
const LINK_CODE_WITHIN = /(?<![A-Z0-9-])[A-HJ-NP-Z2-9]{4}(?:-[A-HJ-NP-Z2-9]{4}){2}(?![A-Z0-9-])/;
/**
 * A one-time code that links Telegram, alone or in a sentence (`LINK_CODE`, `automations/subscriptions.ts`): whoever sends it to the bot gets the person's notifications. Small letters link just the same, and a
 * phone may turn the hyphens into dashes; small letters without a digit are ordinary words.
 */
export function holdsLinkCode(text: string): boolean {
  const plain = text.replace(/[\u2010-\u2015\u2212]/g, '-');
  return LINK_CODE_WITHIN.test(plain) || [...plain.toUpperCase().matchAll(new RegExp(LINK_CODE_WITHIN, 'g'))].some(([code]) => /\d/.test(code));
}
/** What no model may read of what a person typed: a key or a recovery phrase in any shape, and a code that links their Telegram. */
export const keptFromModels = (text: string): boolean => looksSecret(text) || holdsLinkCode(text);
// Carrying a value from an earlier step needs the user's own reuse wording; repeating a whole proposal needs a repeat cue.
const REUSE_CUE = /\b(?:same|again|also|too|as before|like before|mesm[oa]s?|igual|iguais|de novo|novamente|tamb[ée]m|outra vez|como antes)\b/i;
const REPEAT_CUE = /\b(?:same|again|repeat|once more|as before|like before|mesm[oa]s?|igual|de novo|novamente|repet\w*|outra vez|como antes)\b/i;

const normalize = (value: string) => value.trim().replace(/\s+/g, ' ').toLowerCase();
const segmentText = (state: CopilotConversation) => state.segment.join('\n');
/**
 * BUILD-FLOFI-UX-AUTOMATION-001: the person's words an automation draft is grounded in. `words`: their messages since FloFi's last proposal
 * (asides included), then the open request, where the schedule may be said; `request`: the open request alone, where the financial fields come
 * from. Before both, when this message changes the proposal FloFi just showed (it is not a new request), that proposal's values (`proposalWords`:
 * no copy of what the person wrote is kept in the conversation state).
 */
function automationWords(state: CopilotConversation, env: CopilotEnvironment): { readonly words: string; readonly request: string } {
  const since: string[] = [];
  for (let at = state.transcript.length - 1; at >= 0; at--) {
    const entry = state.transcript[at]!;
    if (entry.role === 'assistant' && (entry.text.startsWith(COPILOT_TRANSCRIPT.proposed) || entry.text === MONITOR_SUMMARY.PROPOSED)) break;
    if (entry.role === 'user') since.unshift(entry.text);
  }
  const carried = automationCarried(state, env);
  return { words: [...carried, ...since, ...state.segment].join('\n'), request: [...carried, ...state.segment].join('\n') };
}
/** The proposal on screen that nobody created yet. */
const shownProposal = (state: CopilotConversation) => state.automation && !state.automation.created ? state.automation.input : null;
/** The proposal the open request changes ("prefiro às 15h"), or null for a new request. */
function changedProposal(state: CopilotConversation): AutomationInput | null {
  const shown = shownProposal(state), trades = Boolean(shown && 'action' in shown && shown.action);
  return [state.segment[0], state.segment.at(-1)].some(message => newAutomationRequest(message ?? '', trades)) ? null : shown;
}
/** What the proposal on screen lends the open request: everything it says to a change of it; to a new request ("now prepare a purchase of 1 USDC a day") only which asset it is about, when that request names none. */
function automationCarried(state: CopilotConversation, env: CopilotEnvironment): readonly string[] {
  const input = shownProposal(state), changed = changedProposal(state), opened = state.segment[0] ?? '';
  if (changed) return [proposalWords(changed)];
  const zone = env.timezone ?? 'UTC', on = input ? timeZoneOf(input) : zone, place = on === zone ? '' : zonePhrase(on), again = input && 'schedule' in input && place !== null && state.segment.some(message => SAME_TIME.test(message)) ? [`at ${input.schedule.time} ${place}`.trim()] : [];
  return input && newAutomationRequest(opened) ? [...proposalSubject(input, opened, zone), ...again] : [];
}
/** The time zone the hours of the proposal being changed are on, when it is another one than the person's own. */
const carriedZone = (state: CopilotConversation, env: CopilotEnvironment): string | null => { const changed = changedProposal(state), zone = changed ? timeZoneOf(changed) : null; return zone === (env.timezone ?? 'UTC') ? null : zone; };
/**
 * Flofi's own transcript entries never carry an address (a carried beneficiary, a connected wallet, EVM or Solana): the model needs none. Nor a
 * position id (`redactPositionIds`): it singles out the owner on chain.
 */
const redact = (text: string, max: number = COPILOT_LIMITS.maxAssistantMessageLength) =>
  // A contact's number ("[#1]") is FloFi's own mask, not a position.
  withoutExportedKeys(text).replace(/0x[0-9a-fA-F]{40}/g, '[address]').replace(/(?<![A-Za-z0-9])[1-9A-HJ-NP-Za-km-z]{32,44}(?![A-Za-z0-9])/g, '[address]').split(/(\[#\d{1,3}\])/).map((part, at) => at % 2 ? part : redactPositionIds(part)).join('').slice(0, max)
    // A cut never leaves half a character (a lone surrogate is refused by providers and chat channels).
    .replace(/[\uD800-\uDBFF]$/, '');
/**
 * The transcript within its bounds. BUILD-FLOFI-AGENTIC-INTELLIGENCE-001: an agent conversation (any entry written in one) keeps the longer history
 * of `COPILOT_AGENT_LIMITS`, and the model's own replies at their transcript length; FloFi's summaries and every other conversation are unchanged.
 */
export function bounded(entries: readonly TranscriptEntry[]): TranscriptEntry[] {
  const limits = entries.some(entry => entry.agent) ? COPILOT_AGENT_LIMITS : COPILOT_V2_LIMITS;
  let out = entries.map((entry): TranscriptEntry => entry.role !== 'assistant' ? entry
    : entry.agent ? { role: entry.role, text: redact(entry.text, COPILOT_AGENT_LIMITS.maxTranscriptReplyLength), agent: true } : { role: entry.role, text: redact(entry.text) })
    .slice(-limits.maxTranscriptMessages);
  const size = (list: readonly TranscriptEntry[]) => list.reduce((total, entry) => total + entry.text.length, 0);
  while (out.filter(entry => entry.role === 'user').length > limits.maxUserTurns || size(out) > limits.maxRequestCharacters) out = out.slice(1);
  while (out.length && out[0]!.role !== 'user') out = out.slice(1);
  return out;
}
/** A conversation that left agent mode (the operator's break-glass) goes back to the interpreter's bounds: no entry keeps the agent mark. */
const plainEntries = (entries: readonly TranscriptEntry[]): TranscriptEntry[] => entries.some(entry => entry.agent) ? entries.map(({ role, text }) => ({ role, text })) : [...entries];
/** The user's entry for a position button FloFi listed: no digit, percentage, network, protocol or ordinal the request could be grounded in. */
const POSITION_OPTION_CHOSEN = '[chose one of the positions FloFi listed]';
/** The same for a choice about an automation's rules: a holding, a position, a market or a token. */
const RULE_OPTION_CHOSEN = '[chose one of the options FloFi listed]';
const STEP_BUTTON = /^(?:(?:Step|Passo|Etapa) (\d{1,3})|The pending proposal|A proposta pendente) · (\p{L}+)/u, POSITION_BUTTON = /^(?:Uniswap v3|Orca) · [^·]+ · \S+\/\S+ [\d.]+% · /u;
/** A loan or a deposit to repay or withdraw from (`holdingOption`): it says what the person owes or has there. */
/** The button that repeats the last swap (P10, BUILD-FLOFI-PRODUCT-FIX-010): it says what the person swapped, which is their private activity. */
const LAST_SWAP_CHOSEN = '[chose to do the last swap again]';
/** The same for a bridge that a rebalance offered: its amount is what the person holds above their target. */
const CROSSING_CHOSEN = '[chose to move part of the portfolio to another network]';
/** What is kept of that button. Only once it is known to have been pressed: the same words typed are a request, and it is the model's to read. */
export const crossingChosen = (label: string): string | null => crossingButtonRequest(label) ? CROSSING_CHOSEN : null;
/** A position that can back a loan (`loanOptions`): where the person has collateral. */
/** An account a deposit can enter (`refuseAccount`): what is in it. */
const ACCOUNT_BUTTON = /^(?:Account|Conta) …[1-9A-HJ-NP-Za-km-z]{4} · /;
const LOAN_BUTTON = /^(?:Collateral|Garantia): (?:Aave V3|Kamino Lend|Jupiter Lend) · /;
const HOLDING_BUTTON = /^[\d.,]+ \S{1,16} (?:(?:owed|supplied) on|(?:devidos|depositados) em) .+ \([^()]+\)$/u;
/**
 * What is kept of a pressed button that names a step, a position or the last swap, live and when the conversation is opened again, or null for any other words. The label says what the step pays or the position holds, for
 * the person who presses it; a model reads which step it was and its kind.
 */
export function optionChosen(label: string): string | null {
  const step = STEP_BUTTON.exec(label);
  return step ? `[chose ${step[1] ? `step ${step[1]}` : 'the pending proposal'}: ${step[2]}]` : POSITION_BUTTON.test(label) || HOLDING_BUTTON.test(label) || LOAN_BUTTON.test(label) || ACCOUNT_BUTTON.test(label) ? POSITION_OPTION_CHOSEN : swapButtonRequest(label) ? LAST_SWAP_CHOSEN : null;
}
/** The person's message as the history keeps it. */
const userEntry = (text: string): TranscriptEntry => ({ role: 'user', text: optionChosen(text) ?? text });
/**
 * BUILD-FLOFI-AI-ORCHESTRATION-001: what the history will keep of this message in place of its words, or null when it keeps them: a figure of a balance button, or a button that says what the person
 * holds. The surface stores it with the message, so a conversation opened again tells a model no more than the live one did.
 */
export const keptInstead = (state: CopilotConversation, text: string, balance: boolean): string | null =>
  balance ? BALANCE_ANSWER : pickedOption(state.rulesAsk?.options ?? [], asOffered(state, text)) ? RULE_OPTION_CHOSEN : optionChosen(text);
/** An amount of a plan the surface made itself with a figure from a balance (its own guided purchase): no model is told it, as for the ones the engine filled in. */
export const withBalanceAmount = (state: CopilotConversation, env: CopilotEnvironment, amount: string): CopilotConversation => withDerived(state, env, amount);
/**
 * One of the answers FloFi offered, as it was offered. The screen shows them, and a press sends them, in the language of the interface, which can be another one than the conversation's: matched only as
 * offered, the press was a message for the model, with everything the label says.
 */
function asOffered(state: CopilotConversation, text: string): string {
  const offered = [...state.rulesAsk?.options.map(option => option.label) ?? [], ...state.draft ? [...state.draft.options.map(option => option.label), ...state.draft.shown ?? []] : []];
  return offered.includes(text) ? text : offered.find(label => inPortuguese(label) === text) ?? text;
}
/**
 * `agent`: the mode of the turn. A local answer (a button, an amount) names none and keeps the conversation's own, so it never shortens an agent history. The open request (`segment`, what an amount is
 * checked against, never sent) keeps a pressed answer as it reads: the amount on the button is the one the person chose. `line`: what the history keeps instead of the words, when they say what the
 * person holds.
 */
const withUser = (state: CopilotConversation, text: string, agent: boolean = state.transcript.some(entry => entry.agent === true), line?: string): CopilotConversation => { const said = line === undefined ? userEntry(text) : { role: 'user' as const, text: line }; return { ...state, draft: null,
  ledger: { ...state.ledger ?? EMPTY_LEDGER, turns: (state.ledger?.turns ?? 0) + 1 },
  segment: state.draft?.grounding ? [state.draft.grounding.slice(-(COPILOT_V2_LIMITS.maxRequestCharacters - text.length - 1)), text]
    : [...state.segment, text].slice(-COPILOT_V2_LIMITS.maxSegmentUserTurns),
  transcript: bounded(agent ? [...state.transcript, { ...said, agent: true }] : [...plainEntries(state.transcript), said]) }; };
/** FloFi's open question asked again as this turn's answer: the next short answer is still to it. */
const askedNow = (state: CopilotConversation): CopilotConversation => state.draft && state.ledger ? { ...state, draft: { ...state.draft, at: state.ledger.turns } } : state;
export const closeSegment = (state: CopilotConversation): CopilotConversation => {
  const { askedAt: _asked, ledger: _ledger, slots: _slots, ...rest } = state;
  void _asked; void _ledger; void _slots;
  return { ...rest, segment: [], clarifications: 0, draft: null, ...state.batchQuestion ? { batchQuestion: null } : {} };
};
const EMPTY_LEDGER: ConversationLedger = Object.freeze({ asked: [], corrected: [], repeats: 0, turns: 0 });
/** The ledger after FloFi asks for `fields` (each counted; one already asked in this request is a repeat). */
function askedLedger(ledger: ConversationLedger | undefined, fields: readonly string[]): ConversationLedger {
  const current = ledger ?? EMPTY_LEDGER, asked = [...current.asked];
  let repeats = current.repeats;
  for (const field of new Set(fields.filter(field => field !== 'target'))) {
    const at = asked.findIndex(item => item.field === field);
    if (at >= 0) { asked[at] = { field, count: asked[at]!.count + 1 }; repeats += 1; } else asked.push({ field, count: 1 });
  }
  return { ...current, asked: asked.slice(-16), repeats };
}
const correctedLedger = (ledger: ConversationLedger | undefined, fields: readonly string[]): ConversationLedger =>
  ({ ...ledger ?? EMPTY_LEDGER, corrected: [...new Set([...(ledger ?? EMPTY_LEDGER).corrected, ...fields])].slice(-16) });
const reply = (kind: CopilotReply['kind'], text: string, extra: Partial<CopilotReply> = {}): CopilotReply => ({ kind, text, notes: [], options: [], ...extra });
/** A turn that ends the open request: proposal, answer, refusal or failure. */
const terminal = (state: CopilotConversation, value: CopilotReply, summary: string): Result =>
  ({ reply: value, next: { ...closeSegment(state), transcript: bounded([...state.transcript, { role: 'assistant', text: summary }]) } });
const failed = (state: CopilotConversation, m: CopilotCopy, message: string): Result =>
  terminal(state, reply('FAILED', /(?:Nothing changed|Nada mudou)\.$/.test(message) ? message : `${message} ${m.nothingChanged}`), COPILOT_TRANSCRIPT.declined + message);
/** BUILD-P1 observability: the same failure with its closed code, so content-free turn metrics can tell why a request stopped. */
const failedWith = (state: CopilotConversation, m: CopilotCopy, message: string, code: string): Result => {
  const result = failed(state, m, message);
  return { ...result, reply: { ...result.reply, code } };
};
const refused = (state: CopilotConversation, m: CopilotCopy, message: string): Result =>
  terminal(state, reply('UNSUPPORTED', message), COPILOT_TRANSCRIPT.declined + message);
/** A question keeps the request open, up to the clarification budget. */
function question(state: CopilotConversation, m: CopilotCopy, text: string, options: readonly string[], draft: Draft | null, notes: readonly string[] = [],
  extra: Partial<CopilotReply> = {}): Result {
  // BUILD-P1: FloFi's own request to read a pool (the surface reads it and answers the same message again) is not a question to the person: it
  // neither counts against nor is stopped by the clarification budget.
  const internal = extra.code === 'COPILOT_POOL_PRICE_REQUIRED' || extra.code === LENDING_READ_CODE;
  if (!internal && state.clarifications >= COPILOT_V2_LIMITS.maxClarifications) return failedWith(state, m, draft?.intent.kind === 'AUTOMATION' ? m.tooManyAutomationQuestions : m.tooManyClarifications, 'COPILOT_CLARIFICATION_LIMIT');
  const slots = draft ? [...new Set([...state.slots ?? [], ...draftSlots(draft.intent)])] : state.slots;
  return { reply: reply('CLARIFICATION', text, { options, ...notes.length ? { notes } : {}, ...extra }),
    next: { ...state, clarifications: state.clarifications + (internal ? 0 : 1), ledger: askedLedger(state.ledger, draft?.expected ?? ['request']), ...slots ? { slots } : {},
      draft: draft && { ...draft, grounding: segmentText(state), expected: draft.expected ?? ['target'], question: text, shown: options, ...state.ledger ? { at: state.ledger.turns } : {}, ...extra.code ? { code: extra.code } : {} },
      // BUILD-CHAT-LEARNING-002: what the user writes from here on answers FloFi's question (the request's own words end here).
      askedAt: state.askedAt ?? state.segment.length,
      transcript: bounded([...state.transcript, { role: 'assistant', text: COPILOT_TRANSCRIPT.asked + text }]) } };
}
const TOO_MANY_ACTIONS = 'COPILOT_TOO_MANY_ACTIONS';
export const failureText = (code: string, language: CopilotLanguage, retryAfterSeconds?: number): string => {
  const m = copilotCopy(language);
  return `${m.failures[code] ?? m.failureDefault}${retryAfterSeconds ? m.retryAfter(retryAfterSeconds) : ''}${m.failureSuffix}`;
};

// ── BUILD-CHAT-LEARNING-001: learned vocabulary and memory ───────────────────────────────────────────────────────────────────────────
const suppressedPair = (state: CopilotConversation, entry: LexiconEntry) => (state.suppressed ?? []).some(pair => pair.term === entry.term && pair.target === entry.target);
/**
 * The lexicon a turn grounds with — this conversation's stated and adapted meanings, the identity's saved and learned ones, FloFi's glossary —
 * re-validated, one per term. BUILD-CHAT-LEARNING-002: an inferred meaning the user corrected in this conversation is withdrawn for it.
 * BUILD-FLOFI-AI-ORCHESTRATION-001: with the agent, only what the person said a word means. The model reads their words, so a meaning FloFi inferred from them neither
 * widens nor questions what it typed, and nothing new is inferred (`withAdaptation`).
 */
export const lexiconOf = (state: CopilotConversation, env: CopilotEnvironment): LexiconEntry[] => !env.learning ? []
  : env.agent ? mergeLexicon(parseLexicon(state.aliases ?? [], 'SESSION'), parseLexicon(env.learning.private, 'PRIVATE'))
  : mergeLexicon(parseLexicon(state.aliases ?? [], 'SESSION'), parseLexicon(state.adapted ?? [], 'ADAPTED'), parseLexicon(env.learning.private, 'PRIVATE'),
    parseLexicon(env.learning.learned ?? [], 'LEARNED'), parseLexicon(env.learning.global, 'GLOBAL')).filter(entry => statedSource(entry.source) || !suppressedPair(state, entry));
/** With an agent, the language the person asked for in this conversation holds from the step that asked it: the surface read this turn's language before the model did. */
const askedLanguage = (state: CopilotConversation, env: CopilotEnvironment): CopilotLanguage | null => env.agent ? state.languageSet ?? null : null;
/**
 * The reply language: the turn's conversational language (A09), else the one the user chose in this conversation, else the interface's, else a
 * saved preference; null = the language of their message, as before.
 */
export const preferredLanguage = (state: CopilotConversation, env: CopilotEnvironment): CopilotLanguage | null =>
  askedLanguage(state, env) ?? env.replyLanguage ?? state.languageSet ?? env.interfaceLanguage ?? (!env.learning ? null : env.learning.language ?? null);
/** The language every reply of this turn must be written in, model text included (null: the model's own reading, as before). */
const forcedLanguage = (state: CopilotConversation, env: CopilotEnvironment): CopilotLanguage | null =>
  askedLanguage(state, env) ?? env.replyLanguage ?? (env.interfaceLanguage ? state.languageSet ?? env.interfaceLanguage : null);
function withLearning(result: Result, env: CopilotEnvironment, signals: readonly LearningSignal[], used: readonly LexiconEntry[] = []): Result {
  if (!env.learning || (!signals.length && !used.length)) return result;
  const prior = result.reply.learning;
  return { ...result, reply: { ...result.reply, learning: { ...prior, used: [...new Set([...prior?.used ?? [], ...used])], signals: [...new Set([...prior?.signals ?? [], ...signals])] } } };
}
/**
 * BUILD-CHAT-LEARNING-002: this conversation's adapted meanings and withdrawn inferred ones after a signal (bounded). The newest meaning of a word
 * wins; a withdrawn (word, meaning) pair is never applied again in this conversation unless the user's own answer brings it back.
 */
export function applyAdaptation(state: CopilotConversation, adaptation: Adaptation): CopilotConversation {
  if (!adaptation.adapted.length && !adaptation.suppressed.length) return state;
  const same = (a: { term: string; target: LexiconTarget }, b: { term: string; target: LexiconTarget }) => a.term === b.term && a.target === b.target;
  const suppressed = [...(state.suppressed ?? []).filter(pair => !adaptation.adapted.some(entry => same(entry, pair))), ...adaptation.suppressed]
    .filter((pair, index, all) => all.findIndex(other => same(other, pair)) === index).slice(-ADAPTATION_LIMITS.maxSuppressed);
  const adapted = [...adaptation.adapted, ...(state.adapted ?? []).filter(entry => !adaptation.adapted.some(added => added.term === entry.term))]
    .filter((entry, index, all) => all.findIndex(other => other.term === entry.term) === index && !suppressed.some(pair => same(pair, entry))
      && !(state.aliases ?? []).some(alias => alias.term === entry.term)).slice(0, LEXICON_LIMITS.maxAdapted);
  return { ...state, adapted, suppressed };
}
/** BUILD-CHAT-LEARNING-002: a signal's effect on the conversation (adapted, withdrawn) and on the reply (observations, content-free events). */
function withAdaptation(result: Result, env: CopilotEnvironment, adaptation: Adaptation): Result {
  if (!env.learning || env.agent || adaptation === NO_ADAPTATION || (!adaptation.observations.length && !adaptation.events.length && !adaptation.adapted.length)) return result;
  const prior = result.reply.learning, observations = env.learning.automatic === 'ON' ? adaptation.observations : [];
  return { next: applyAdaptation(result.next, adaptation), reply: { ...result.reply, learning: { used: prior?.used ?? [], signals: prior?.signals ?? [],
    observations: [...prior?.observations ?? [], ...observations], events: [...prior?.events ?? [], ...adaptation.events] } } };
}
/** Turns that ended without a proposal or answer, in a row; the second one is signalled (content-free) as a repeated failure. */
function tallied(result: Result, env: CopilotEnvironment): Result {
  if (!env.learning) return result;
  const kind = result.reply.kind;
  if (kind !== 'FAILED' && kind !== 'UNSUPPORTED') return kind === 'CLARIFICATION' ? result : { ...result, next: { ...result.next, failures: 0 } };
  const failures = (result.next.failures ?? 0) + 1;
  return withLearning({ ...result, next: { ...result.next, failures } }, env, failures === 2 ? ['REPEATED_FAILURE'] : []);
}
/** Learned entries that made the difference in a proposal: their target is in the proposal, and the user's words did not name it otherwise. */
function usedEntries(text: string, lexicon: readonly LexiconEntry[], sentence: string): LexiconEntry[] {
  if (!lexicon.length) return [];
  const canonical = mentionedNetworks(text), proposed = copilotNetworksMentioned(sentence);
  const word = (symbol: string) => new RegExp(`(?<![A-Za-z0-9])${symbol}(?![A-Za-z0-9])`, 'i');
  return [...new Set([...lexiconNetworks(text, lexicon).filter(({ network }) => proposed.includes(network) && !canonical.includes(network)).map(match => match.entry),
    ...lexiconAssets(text, lexicon).filter(({ asset }) => word(asset === 'DEVUSDC' ? 'devUSDC' : asset).test(sentence) && !word(asset).test(text)).map(match => match.entry)])];
}
const isYes = (text: string) => MEMORY_YES.has(normalize(text).replace(/[.!]+$/, '')) || YES.test(text);
const isNo = (text: string) => MEMORY_NO.has(normalize(text).replace(/[.!]+$/, '')) || NO.test(text);
/** The user's answer to FloFi's confirmation before erasing everything: only now does the reply carry the erasure, for the caller to perform. */
function answerOffer(state: CopilotConversation, offer: MemoryOffer, yes: boolean, language: CopilotLanguage): Result {
  const next = { ...state, offer: null };
  if (!yes) return { reply: reply('ANSWER', offer.declined), next };
  const l = learningCopy(language), action = offer.action;
  const text = action.op === 'SAVE' ? l.saved(action.entry.term, targetLabel(action.entry.target, language)) : action.op === 'LANGUAGE'
    ? learningCopy(action.language).languageSaved(action.language) : action.op === 'FORGET_ALL' ? l.deletedAll : l.forgotten(action.term);
  return { reply: reply('MEMORY', text, { memory: action }), next };
}
/**
 * A statement about the user's own vocabulary or reply language. Deterministic and local: never sent to the model, never a workflow change.
 * BUILD-CHAT-LEARNING-002: no "Remember" offer — a stated meaning applies to this conversation at once and is observed for the identity's memory
 * only when persistent automatic learning is permitted for it (`learning.automatic`); the reply never invites the user to teach or sign in.
 */
function memoryTurn(state: CopilotConversation, statement: MemoryStatement, learning: CopilotLearning, language: CopilotLanguage): Result {
  const l = learningCopy(language), aliases = state.aliases ?? [], stored = learning.memory === 'AVAILABLE' || learning.memory === 'PAUSED';
  // Persistent learning of what the user states needs the deployment's basis and the user's own choice (`learning.automatic`).
  const persist = learning.automatic === 'ON';
  const local = (value: CopilotReply, next: CopilotConversation = state): Result => ({ reply: value, next: { ...next, offer: null } });
  const learned = (observations: readonly LearningObservation[], outcome: string): ReplyLearning =>
    ({ used: [], signals: [], observations: persist ? observations : [], events: [{ kind: 'ADAPTATION', outcome }] });
  switch (statement.kind) {
    case 'REMEMBER': {
      if (!statement.term) return local(reply('UNSUPPORTED', l.invalidTerm));
      if (!statement.target) return local(reply('UNSUPPORTED', l.unknownTarget));
      if (!statement.validation?.ok) return local(reply('UNSUPPORTED', refusalFor(statement.validation?.code ?? 'LEARNING_TERM_INVALID', statement.term, statement.target, language)));
      const { term, target } = statement.validation, label = targetLabel(target, language);
      const next = { ...state, aliases: [{ term, target, source: 'SESSION' as const }, ...aliases.filter(alias => alias.term !== term)].slice(0, LEXICON_LIMITS.maxSession),
        adapted: (state.adapted ?? []).filter(entry => entry.term !== term) };
      return local(reply('ANSWER', persist ? l.understoodSaved(term, label) : l.understood(term, label),
        { learning: learned([{ kind: 'STATED', term, target, via: 'CHAT' }], 'STATED') }), next);
    }
    case 'FORGET': {
      if (!statement.term) return local(reply('UNSUPPORTED', l.invalidTerm));
      const term = statement.term, known = [...aliases, ...state.adapted ?? []].some(entry => entry.term === term);
      // Forgetting a word also withdraws, for this conversation, whatever FloFi inferred or reviewed for it.
      const withdrawn = [...state.adapted ?? [], ...parseLexicon(learning.learned ?? [], 'LEARNED'), ...parseLexicon(learning.global, 'GLOBAL')]
        .filter(entry => entry.term === term).map(entry => ({ term, target: entry.target }));
      const next = { ...state, aliases: aliases.filter(alias => alias.term !== term), adapted: (state.adapted ?? []).filter(entry => entry.term !== term),
        suppressed: [...state.suppressed ?? [], ...withdrawn].slice(-ADAPTATION_LIMITS.maxSuppressed) };
      if (stored && [...learning.private, ...learning.learned ?? []].some(entry => entry.term === term))
        return local(reply('MEMORY', l.forgotten(term), { memory: { op: 'FORGET', term } }), next);
      return local(reply('ANSWER', known || withdrawn.length ? l.forgotten(term) : l.notKnown(term)), next);
    }
    case 'FORGET_ALL': {
      const next = { ...state, aliases: [], adapted: [], languageSet: null };
      if (stored) return { reply: reply('MEMORY', l.forgetAllOffer, { options: l.forgetAllOptions }), next: { ...next, offer: { action: { op: 'FORGET_ALL' }, declined: l.kept } } };
      return local(reply('ANSWER', aliases.length || state.adapted?.length ? l.deletedAll : l.nothingToDelete), next);
    }
    case 'LANGUAGE': {
      const chosen = statement.language, c = learningCopy(chosen), next = { ...state, languageSet: chosen, language: chosen };
      return local(reply('ANSWER', c.language(chosen), { learning: learned([{ kind: 'LANGUAGE', language: chosen, stated: true }], 'STATED_LANGUAGE') }), next);
    }
  }
}
/** FloFi inferred or reviewed a mainnet for a word the user wrote: offer that option first and say why; the user still decides. */
function withSuggestion(state: CopilotConversation, env: CopilotEnvironment, options: readonly string[], language: CopilotLanguage):
  { readonly options: readonly string[]; readonly notes: readonly string[]; readonly suggestion?: CopilotNetworkId } {
  const lexicon = lexiconOf(state, env);
  if (!lexicon.length || !options.length) return { options, notes: [] };
  const mentions = (option: string, network: CopilotNetworkId) => copilotNetworksMentioned(option).includes(network);
  const found = lexiconSuggestions(segmentText(state), lexicon).find(match => options.some(option => mentions(option, match.network)));
  if (!found) return { options, notes: [] };
  return { options: [...options.filter(option => mentions(option, found.network)), ...options.filter(option => !mentions(option, found.network))],
    notes: [suggestionNote(found.entry, language)], suggestion: found.network };
}

// ── Steps, previews and referents ────────────────────────────────────────────────────────────────────────────────────
const editable = (step: WorkflowStep) => step.kind !== 'TEMPLATE' && step.kind !== 'OTHER';
const previewOf = (env: CopilotEnvironment, command: Command) => editorReducer({ workflow: env.workflow, error: null }, command, env.context);
/** The steps a command would create or change, read from its editor preview. */
function changedSteps(env: CopilotEnvironment, command: Command): WorkflowStep[] {
  const preview = previewOf(env, command);
  if (preview.error || preview.workflow === env.workflow) return [];
  const before = new Map(env.workflow.nodes.map(node => [node.nodeId, JSON.stringify(node)]));
  const changed = new Set(preview.workflow.nodes.filter(node => before.get(node.nodeId) !== JSON.stringify(node)).map(node => node.nodeId));
  return workflowSteps(preview.workflow, env.context).filter(step => changed.has(step.nodeId));
}
const pendingSteps = (env: CopilotEnvironment): WorkflowStep[] => env.pending && env.pending.command.type !== 'REMOVE' ? changedSteps(env, env.pending.command) : [];
/** Whether the open proposal takes steps out of the plan. */
const removing = (env: CopilotEnvironment): boolean => env.pending?.command.type === 'REMOVE' || env.pending?.command.type === 'REMOVE_MANY';
/** Records a proposal the user can now see, whoever made it (the Copilot or the exact grammar). */
/** BUILD-FLOFI-UNIFIED-COPILOT-001: the owner created the automation FloFi proposed (its later changes are a confirmed replacement of the saved rule). */
export const automationCreated = (state: CopilotConversation, input?: AutomationInput): CopilotConversation => {
  const next = cardChanged(state, input, item => ({ ...item, created: true }));
  return next.automation && ofCard(next.automation, input) ? { ...next, automation: { ...next.automation, created: true } } : next;
};
/** The person put the hours of the proposal on another clock, on its card: a later change ("às 10h") keeps it. */
export const automationZoned = (state: CopilotConversation, timezone: string, input?: AutomationInput): CopilotConversation => {
  const next = cardChanged(state, input, item => ({ ...item, input: inTimeZone(item.input, timezone) }));
  return !next.automation?.input || next.automation.created || !ofCard(next.automation, input) ? next
    : { ...next, automation: { ...next.automation, input: inTimeZone(next.automation.input, timezone) }, ...next.marketMonitor?.purchase?.proposed ? { marketMonitor: { ...next.marketMonitor, timezone } } : {} };
};
/** C04: the owner dismissed the proposal, so "make it 2,800" is no longer about it. */
export const automationDismissed = (state: CopilotConversation, input?: AutomationInput): CopilotConversation => {
  const next = cardChanged(state, input, () => null);
  return next.automation?.created === false && ofCard(next.automation, input) ? { ...next, automation: null, ...next.conditionAsk ? { conditionAsk: null } : {} } : next;
};
/** BUILD-FLOFI-AI-ORCHESTRATION-001: a proposal that took another's place on its own card (the alert of a purchase nothing can prepare): what is said next is about the new one. */
export const automationReplaced = (state: CopilotConversation, before: AutomationInput, after: AutomationInput): CopilotConversation => {
  const next = cardChanged(state, before, item => ({ ...item, input: after }));
  return next.automation?.created === false && ofCard(next.automation, before) ? { ...next, automation: { ...next.automation, input: after } } : next;
};
/**
 * Which proposal the button of a card is about: the one that says what the card does (`input`, as the surface was given it). A surface that shows one card at a time
 * leaves it out, and it is then the one nobody created yet, when there is only one.
 */
const ofCard = (item: { readonly input: AutomationInput | null }, input: AutomationInput | undefined): boolean => input === undefined || item.input !== null && sameValue(item.input, input);
function cardChanged(state: CopilotConversation, input: AutomationInput | undefined, change: (item: ProposedRule) => ProposedRule | null): CopilotConversation {
  const { proposals } = state, open = proposals?.flatMap((item, at) => !item.created && ofCard(item, input) ? [at] : []) ?? [];
  return !proposals || !open.length || input === undefined && open.length > 1 ? state : { ...state, proposals: proposals.flatMap((item, at) => at === open.at(-1) ? change(item) ?? [] : [item]) };
}
export function recordProposal(state: CopilotConversation, env: CopilotEnvironment, command: Command, sentence?: string,
  learned: { readonly readings: readonly ProposalReading[]; readonly request: string } | null = null): CopilotConversation {
  if (state.referents[0]?.command === command) return state;
  // BUILD-FLOFI-UFA-004: "it" is what the person asked for, the last step of a plan that completes it. Of several bridges that share one amount, none is, and FloFi asks which.
  const steps = changedSteps(env, command), completes = command.type === 'ADD_SEQUENCE' && command.exactLast === true, step = completes ? steps.at(-1) : steps[0];
  if (!step) return state;
  const shares = completes && ['ADD_UNIVERSAL_BRIDGE', 'ADD_ROUTER_BRIDGE'].includes(command.steps.at(-1)!.type);
  // BUILD-CHAT-LEARNING-002: a Copilot proposal keeps how FloFi read it, so applying it or correcting it later can be evidence about the user's words.
  const readings = learned?.readings.length ? { readings: learned.readings, request: learned.request.slice(0, ADAPTATION_LIMITS.maxRequestText), watched: true } : {};
  // A newer proposal ends FloFi's question about a token's alert or purchase: "make it 20 USDC" and "yes" are said of what is on screen now.
  // The same for a condition FloFi proposed or saved, for its question about one, and for a list of yields: its numbers still name markets, and "make it 50" is no longer about it.
  return { ...withoutLastYields(state), ...state.marketMonitor ? { marketMonitor: null } : {}, ...state.conditionAsk ? { conditionAsk: null } : {}, ...state.automation?.input?.kind === 'PRICE_TRIGGER' ? { automation: null } : {},
    referents: shares ? state.referents : [{ command, sentence: sentence ?? stepSummary(step, 'EN'), step, ...readings, ...holdsAmount(step.detail, privateAmounts(env)) ? { within: env.workflow.workflowId } : {} }, ...state.referents].slice(0, COPILOT_V2_LIMITS.maxReferents) };
}
/** BUILD-CHAT-LEARNING-002: the interpretable fields (networks, pinned tokens, operation) of a step FloFi can author again; none for compositions. */
const stepFields = (step: WorkflowStep | undefined): ReadingFields => { const base = step ? stepAction(step) : null; return base && !base.composition ? fieldsOfAction(base.actions[0]!) : {}; };
const learningOf = (adaptation: Adaptation, env: CopilotEnvironment): ReplyLearning | null => !env.learning || (!adaptation.observations.length && !adaptation.events.length) ? null
  : { used: [], signals: [], observations: env.learning.automatic === 'ON' ? adaptation.observations : [], events: adaptation.events };
/**
 * BUILD-CHAT-LEARNING-002: the user applied a proposal. If FloFi read some of its fields on its own (adapted, learned or glossary vocabulary),
 * applying it unchanged confirms those readings; from now on FloFi watches that step for a correction on the canvas.
 */
export function proposalApplied(state: CopilotConversation, env: CopilotEnvironment, command: Command): { readonly next: CopilotConversation; readonly learning: ReplyLearning | null } {
  const index = state.referents.findIndex(item => item.command === command), referent = state.referents[index];
  if (!env.learning || !referent?.readings?.length) return { next: state, learning: null };
  const steps = workflowSteps(env.workflow, env.context), detail = JSON.stringify(referent.step.detail);
  const step = steps.find(item => item.nodeId === referent.step.nodeId && JSON.stringify(item.detail) === detail) ?? steps.find(item => JSON.stringify(item.detail) === detail);
  const referents = state.referents.map((item, at) => at === index ? { ...item, applied: true, watched: !!step, ...step ? { step } : {} }
    : step && item.watched && item.step.nodeId === step.nodeId ? { ...item, watched: false } : item);
  return { next: { ...state, referents }, learning: learningOf(confirmedAdaptation(referent.readings), env) };
}
/**
 * BUILD-CHAT-LEARNING-002: the workflow changed outside the Copilot (the canvas). For each applied Copilot step FloFi still watches: a change of
 * exactly a network or token FloFi had read on its own is a correction; a removal, a financial edit or a change of what the user named is not.
 * Each step is evaluated once (its first change). `APPLIED`: the change came from applying a proposal — steps it changed stop being watched,
 * without any signal.
 */
export function observeWorkflow(state: CopilotConversation, env: CopilotEnvironment, origin: 'CANVAS' | 'APPLIED' = 'CANVAS'):
  { readonly next: CopilotConversation; readonly learning: ReplyLearning | null } {
  if (!env.learning || !state.referents.some(item => item.applied && item.watched)) return { next: state, learning: null };
  const steps = workflowSteps(env.workflow, env.context);
  let adaptation: Adaptation = NO_ADAPTATION, changed = false;
  const referents = state.referents.map(item => {
    if (!item.applied || !item.watched || !item.readings?.length) return item;
    const current = steps.find(step => step.nodeId === item.step.nodeId);
    if (!current) {
      changed = true;
      if (origin === 'CANVAS') adaptation = mergeAdaptations(adaptation, { ...NO_ADAPTATION, events: [{ kind: 'CORRECTION_IGNORED', outcome: 'STEP_REMOVED' }] });
      return { ...item, watched: false };
    }
    if (JSON.stringify(current.detail) === JSON.stringify(item.step.detail)) return item;
    changed = true;
    if (origin === 'APPLIED') return { ...item, watched: false, step: current };
    const before = stepAction(item.step), after = stepAction(current);
    if (before && after && !before.composition && !after.composition) {
      const diff = actionDiff(before.actions[0]!, after.actions[0]!);
      if (!diff.replaced) adaptation = mergeAdaptations(adaptation, correctionAdaptation({ readings: item.readings, before: fieldsOfAction(before.actions[0]!),
        after: fieldsOfAction(after.actions[0]!), changed: diff.changed, financial: diff.financial, via: 'CANVAS', cue: null, request: item.request ?? '' }));
    }
    return { ...item, watched: false, step: current };
  });
  if (!changed) return { next: state, learning: null };
  return { next: applyAdaptation({ ...state, referents }, adaptation), learning: learningOf(adaptation, env) };
}
/** BUILD-CHAT-LEARNING-002: the user's message changed fields of a proposal FloFi showed (`referent`) into `result`'s: a correction or not. */
function correctedBy(result: Result, referent: CopilotReferent | undefined, state: CopilotConversation, env: CopilotEnvironment, operationOnly: boolean): Result {
  if (!env.learning || result.reply.kind !== 'PROPOSAL' || !result.reply.command || !referent?.readings?.length) return result;
  const step = changedSteps(env, result.reply.command)[0], before = stepAction(referent.step), after = step ? stepAction(step) : null;
  if (!before || !after || before.composition || after.composition) return result;
  const a = before.actions[0]!, b = after.actions[0]!, cue = correctionCue(state.segment.at(-1) ?? '');
  // A different operation: only the operation is compared (the amount must be the same request's); the same operation: every interpretable field.
  const diff = a.type !== b.type ? { changed: ['operation'] as ReadingField[], financial: !('amount' in a) || !('amount' in b) || a.amount !== b.amount }
    : operationOnly ? null : actionDiff(a, b);
  if (!diff || (operationOnly && cue === null)) return result;
  return withAdaptation(result, env, correctionAdaptation({ readings: referent.readings, before: fieldsOfAction(a), after: fieldsOfAction(b), changed: diff.changed,
    financial: diff.financial, via: 'CHAT', cue, request: referent.request ?? '' }));
}
/** A referent still names a canonical step only if that step exists unchanged (it was applied and not edited since). */
function appliedStep(referent: CopilotReferent | undefined, steps: readonly WorkflowStep[]): WorkflowStep | null {
  if (!referent || referent.step.detail.type === 'LENDING_COMPOSITION') return null;
  const step = steps.find(item => item.nodeId === referent.step.nodeId);
  return step && JSON.stringify(step.detail) === JSON.stringify(referent.step.detail) ? step : null;
}
const stepLabel = (m: CopilotCopy, step: WorkflowStep, language: CopilotLanguage) => m.stepLabel(step.index, stepSummary(step, language));
const sourceLabel = (m: CopilotCopy, resolved: Resolved, language: CopilotLanguage) => resolved.source === 'PENDING' ? m.fromPending
  : resolved.source === 'REFERENT' ? m.fromEarlier(resolved.referent.sentence) : m.fromStep(resolved.step.index, stepSummary(resolved.step, language));

type Purpose = 'EDIT' | 'REMOVE' | 'REPEAT' | 'REUSE' | 'QUESTION' | 'ANCHOR';
type Resolution = { readonly ok: true; readonly resolved: Resolved } | { readonly ok: false; readonly result: Result };
/** Whether a step is of the kind a target names. A Batch Payment is a send, as the person says it. */
const ofKind = (kind: string, named: NonNullable<CopilotTarget['step']>): boolean => kind === named || named === 'TRANSFER' && kind === 'BATCH_PAYMENT';
const pick = <T>(list: readonly T[], ordinal: CopilotOrdinal): T | undefined => ordinal === 'LAST' ? list.at(-1) : list[COPILOT_ORDINAL_INDEX[ordinal]];

/** "it", "the swap", "the second step" → exactly one step, or Flofi's question with concrete step buttons. Never a guess. */
function resolveTarget(target: CopilotTarget, purpose: Purpose, intent: CopilotIntentV2, state: CopilotConversation, env: CopilotEnvironment): Resolution {
  const language = intent.language, m = copilotCopy(language);
  const steps = workflowSteps(env.workflow, env.context);
  const proposed = purpose === 'EDIT' || purpose === 'QUESTION' ? pendingSteps(env) : [];
  const asPending = (step: WorkflowStep): Resolved => ({ source: 'PENDING', step, command: env.pending!.command });
  // A step with a visible pending edit is presented as that proposal: it is the newest state the user sees.
  const latest = (step: WorkflowStep): Resolved => { const p = proposed.find(item => item.nodeId === step.nodeId); return p ? asPending(p) : { source: 'NODE', step }; };
  const stop = (result: Result): Resolution => ({ ok: false, result });
  const found = (resolved: Resolved): Resolution => ({ ok: true, resolved });
  const ask = (candidates: readonly Resolved[], kind: string | null) => stop(question(state, m, kind ? m.whichKind(kind) : m.whichStep,
    candidates.map(item => optionLabel(m, item, language)), { intent, amountFill: false, snapshot: snapshotOf(env),
      options: candidates.map(item => ({ label: optionLabel(m, item, language), fill: { kind: 'TARGET', target: item } })) }));
  const repeat = purpose === 'REPEAT' || purpose === 'REUSE';
  if (target.step === null && target.ordinal === null) {
    if (purpose === 'REMOVE' && env.pending) return stop(refused(state, m, m.pendingOnly));
    if (proposed.length === 1) return found(asPending(proposed[0]!));
    if (proposed.length > 1) return ask(proposed.map(asPending), null);
    if (repeat && state.referents[0]) return found({ source: 'REFERENT', step: state.referents[0].step, referent: state.referents[0] });
    const applied = repeat ? null : appliedStep(state.referents[0], steps);
    if (applied) return found({ source: 'NODE', step: applied });
    const candidates = steps.filter(editable);
    if (candidates.length === 1) return found(latest(candidates[0]!));
    if (!candidates.length) return stop(refused(state, m, repeat ? m.nothingToRepeat : m.noReferent));
    return ask(candidates.map(latest), null);
  }
  if (target.step !== null) {
    const kind = m.kind[target.step]!;
    if (repeat && target.ordinal === null) {
      const referent = state.referents.find(item => item.step.kind === target.step);
      if (referent) return found({ source: 'REFERENT', step: referent.step, referent });
    }
    const existing = steps.filter(step => step.kind === target.step).map(latest);
    const added = proposed.filter(step => step.kind === target.step && !steps.some(item => item.nodeId === step.nodeId)).map(asPending);
    // An agent that says "the last send" of one that is proposed and not in the plan yet (a chat applies nothing) means the one FloFi showed.
    const shown = env.agent && repeat && !existing.length ? pick(state.referents.filter(item => ofKind(item.step.kind, target.step!)).toReversed(), target.ordinal ?? 'LAST') : undefined;
    if (shown) return found({ source: 'REFERENT', step: shown.step, referent: shown });
    const candidates = [...existing, ...added];
    if (!candidates.length) return stop(refused(state, m, m.noKind(kind)));
    if (target.ordinal !== null) {
      const chosen = pick(candidates, target.ordinal);
      return chosen ? found(chosen) : stop(refused(state, m, m.noOrdinalKind(candidates.length, kind)));
    }
    return candidates.length === 1 ? found(candidates[0]!) : ask(candidates, kind);
  }
  const chosen = pick(steps, target.ordinal!);
  return chosen ? found(latest(chosen)) : stop(refused(state, m, m.noOrdinal(steps.length)));
}
/**
 * BUILD-FLOFI-AI-ORCHESTRATION-001: the same resolution for an agent's edit or removal, over both lists the person sees: the proposal that is open and the plan.
 * `scope` says which one was meant; without it, a target both lists have is asked about with a button for each, never taken from one of them.
 */
function agentTarget(target: CopilotTarget, purpose: 'EDIT' | 'REMOVE', intent: CopilotIntentV2, state: CopilotConversation, env: CopilotEnvironment, extras: Extras): Resolution {
  const language = intent.language, m = copilotCopy(language), scope = extras.typed?.scope;
  const steps = workflowSteps(env.workflow, env.context).filter(step => step.kind !== 'TEMPLATE'), changed = pendingSteps(env);
  const asPending = (step: WorkflowStep): Resolved => ({ source: 'PENDING', step, command: env.pending!.command });
  const plan: readonly Resolved[] = scope === 'PROPOSED' ? [] : steps.map(step => { const shown = scope === 'WORKFLOW' ? undefined : changed.find(item => item.nodeId === step.nodeId); return shown ? asPending(shown) : { source: 'NODE' as const, step }; });
  const open: readonly Resolved[] = scope === 'WORKFLOW' ? [] : (scope === 'PROPOSED' ? changed : changed.filter(step => !steps.some(item => item.nodeId === step.nodeId))).map(asPending);
  const stop = (result: Result): Resolution => ({ ok: false, result }), found = (resolved: Resolved): Resolution => ({ ok: true, resolved });
  const ask = (candidates: readonly Resolved[], kind: string | null) => stop(question(state, m, kind ? m.whichKind(kind) : m.whichStep, candidates.map(item => optionLabel(m, item, language)),
    { intent, amountFill: false, snapshot: snapshotOf(env), extras, options: candidates.map(item => ({ label: optionLabel(m, item, language), fill: { kind: 'TARGET', target: item } })) }));
  if (scope === 'PROPOSED' && !open.length) return stop(refused(state, m, AGENT_COPY[language].noProposal));
  if (target.step === null && target.ordinal === null) {
    if (open.length === 1) return found(open[0]!);
    if (open.length) return ask(open, null);
    const applied = appliedStep(state.referents[0], steps);
    if (applied) return found(plan.find(item => item.step.nodeId === applied.nodeId) ?? { source: 'NODE', step: applied });
    const candidates = plan.filter(item => purpose === 'REMOVE' || editable(item.step));
    return candidates.length === 1 ? found(candidates[0]!) : candidates.length ? ask(candidates, null) : stop(refused(state, m, m.noReferent));
  }
  const of = (list: readonly Resolved[]) => target.step === null ? list : list.filter(item => ofKind(item.step.kind, target.step!)), both = [...of(plan), ...of(open)], kind = target.step && m.kind[target.step]!;
  if (!both.length) return stop(refused(state, m, kind ? m.noKind(kind) : m.noOrdinal(0)));
  if (target.ordinal === null) return both.length === 1 ? found(both[0]!) : ask(both, kind);
  const named = [pick(of(plan), target.ordinal), pick(of(open), target.ordinal)].filter(item => item !== undefined);
  // "The third step" of two in the plan and one proposed is the proposed one, as the person counts them on the page.
  const chosen = named.length ? named : [pick(both, target.ordinal)].filter(item => item !== undefined);
  return chosen.length === 1 ? found(chosen[0]!) : chosen.length ? ask(chosen, kind) : stop(refused(state, m, kind ? m.noOrdinalKind(both.length, kind) : m.noOrdinal(both.length)));
}
/** A proposal of several steps: its commands, and which of them made `step`. Null when it is one step, or not a list of steps. */
function proposedItem(env: CopilotEnvironment, step: WorkflowStep): { readonly steps: readonly Command[]; readonly at: number } | null {
  const command = env.pending?.command;
  if (command?.type !== 'ADD_SEQUENCE') return null;
  const at = pendingSteps(env).findIndex(item => item.nodeId === step.nodeId);
  return at >= 0 && command.steps.length === pendingSteps(env).length ? { steps: command.steps, at } : null;
}
/** Which steps of a proposal spend what an earlier one delivers, by position. */
const fundedSteps = (env: CopilotEnvironment, steps: readonly Command[]): readonly boolean[] => {
  let workflow = env.workflow;
  for (const step of steps) { const next = editorReducer({ workflow, error: null }, { ...step, baseRevision: workflow.revision } as Command, env.context); if (next.error) return steps.map(() => false); workflow = next.workflow; }
  return workflowSequence(workflow, candidate => lintWorkflow(candidate, env.context))?.steps.slice(-steps.length).map(step => step.fundedBy !== null) ?? steps.map(() => false);
};
/**
 * The proposal again with other steps in it (one taken out, one changed): the commands FloFi already checked, in their order, as one new version of it. A step
 * that lost the one that paid for it is said to spend the person's own balance.
 */
function proposedAgain(state: CopilotConversation, env: CopilotEnvironment, language: CopilotLanguage, steps: readonly Command[], notes: readonly string[], paidBefore: readonly boolean[]): Result {
  const m = copilotCopy(language), rebased = steps.map(step => ({ ...step, baseRevision: env.workflow.revision }) as Command);
  // What a funding plan pays stays exact while its last step is there (BUILD-FLOFI-UFA-004).
  const open = env.pending?.command, exact = open?.type === 'ADD_SEQUENCE' && open.exactLast && open.steps.at(-1)!.type === rebased.at(-1)!.type;
  // P03: a step that stays as it was keeps the part of the delivery it takes, while something still pays for it.
  const asWritten = (step: Command) => JSON.stringify({ ...step, baseRevision: 0 }), paidNow = rebased.length > 1 ? fundedSteps(env, rebased) : [];
  const shares = rebased.map((step, at) => { const was = open?.type === 'ADD_SEQUENCE' && open.shares ? open.steps.findIndex(item => asWritten(item) === asWritten(step)) : -1; return was >= 0 && paidNow[at] ? (open as Extract<Command, { type: 'ADD_SEQUENCE' }>).shares![was] ?? null : null; });
  const command = rebased.length === 1 ? rebased[0]! : { type: 'ADD_SEQUENCE', steps: rebased, source: 'CHAT', baseRevision: env.workflow.revision, ...exact ? { exactLast: true } : shares.some(share => share !== null) ? { shares } : {} } as Command;
  const made = changedSteps(env, command), funded = fundedSteps(env, rebased), offset = workflowSteps(env.workflow, env.context).filter(step => step.kind !== 'TEMPLATE').length;
  if (made.length !== rebased.length) return refused(state, m, m.compositionUnsupported);
  const said = (spoken: CopilotLanguage) => made.map(step => stepSummary(step, spoken)), lost = funded.flatMap((paid, at) => !paid && paidBefore[at] ? [AGENT_COPY[language].ownBalance(offset + at + 1)] : []);
  return propose(state, env, command, said('EN').join(' then '), m.interpretedRevision(said(language).join('; ')), [...notes, ...lost], m.subject.request);
}
/** "Cancel both", "remove every swap": the whole of what the person named, in the one list they mean. */
function removeEvery(intent: Extract<CopilotIntentV2, { kind: 'REMOVE' }>, state: CopilotConversation, env: CopilotEnvironment, extras: Extras): Result {
  const language = intent.language, m = copilotCopy(language), copy = AGENT_COPY[language], scope = extras.typed?.scope;
  const of = (steps: readonly WorkflowStep[]) => intent.target.step === null ? steps : steps.filter(step => ofKind(step.kind, intent.target.step!));
  const steps = workflowSteps(env.workflow, env.context).filter(step => step.kind !== 'TEMPLATE'), changed = pendingSteps(env), plan = scope === 'PROPOSED' ? [] : of(steps), open = scope === 'WORKFLOW' ? [] : of(changed);
  if (!plan.length && !open.length) return refused(state, m, scope === 'PROPOSED' ? copy.noProposal : intent.target.step ? m.noKind(m.kind[intent.target.step]!) : m.noReferent);
  if (plan.length && (open.length || !scope && removing(env) && intent.target.step === null)) {
    const only = (label: string, list: 'PROPOSED' | 'WORKFLOW') => ({ label, fill: { kind: 'EXTRAS' as const, extras: { ...extras, typed: { ...extras.typed, scope: list } } } });
    return question(state, m, copy.whichList, [copy.proposal, copy.plan], { intent, amountFill: false, snapshot: snapshotOf(env), extras, options: [only(copy.proposal, 'PROPOSED'), only(copy.plan, 'WORKFLOW')] });
  }
  if (open.length) {
    const command = env.pending!.command, left = command.type === 'ADD_SEQUENCE' && command.steps.length === changed.length ? command.steps.filter((_, at) => !open.includes(changed[at]!)) : [];
    if (!left.length) return dismissed(state, language);
    const paid = fundedSteps(env, command.type === 'ADD_SEQUENCE' ? command.steps : []);
    return proposedAgain(state, env, language, left, [], changed.flatMap((step, at) => open.includes(step) ? [] : [paid[at] ?? false]));
  }
  if (plan.length === 1) return removeStep(state, env, language, plan[0]!);
  const command: Command = { type: 'REMOVE_MANY', nodeIds: plan.map(step => step.nodeId), source: 'CHAT', baseRevision: env.workflow.revision };
  if (commandIsValid(command)) return propose(state, env, command, `remove ${plan.map(step => stepLabel(copilotCopy('EN'), step, 'EN')).join(', ')}`, m.interpretedRemove(plan.map(step => stepLabel(m, step, language)).join(', ')), [], m.subject.request);
  const { all: _all, ...single } = extras.typed ?? {}; void _all;
  const again: Extras = { ...extras, typed: single };
  return question(state, m, intent.target.step ? m.whichKind(m.kind[intent.target.step]!) : m.whichStep, plan.map(step => stepLabel(m, step, language)), { intent, amountFill: false, snapshot: snapshotOf(env), extras: again,
    options: plan.map(step => ({ label: stepLabel(m, step, language), fill: { kind: 'TARGET', target: { source: 'NODE', step } } })) });
}
/** The person dropped the proposal: the surface discards it, and nothing of the plan changed. */
const dismissed = (state: CopilotConversation, language: CopilotLanguage): Result => terminal(state, reply('ANSWER', AGENT_COPY[language].dismissed, { dismiss: true }), AGENT_COPY.EN.dismissed);
/** The proposal that takes one step out of the plan. */
function removeStep(state: CopilotConversation, env: CopilotEnvironment, language: CopilotLanguage, step: WorkflowStep): Result {
  const m = copilotCopy(language), label = stepLabel(m, step, language), plan = removeCommandFor(env.workflow, env.context, step.nodeId, env.workflow.revision);
  if (!plan.ok) return refused(state, m, m.refusal[plan.code as keyof typeof m.refusal]?.(label) ?? m.couldNotPrepare);
  return propose(state, env, plan.command, `remove ${stepLabel(copilotCopy('EN'), step, 'EN')}`, m.interpretedRemove(label), [], label);
}
const optionLabel = (m: CopilotCopy, resolved: Resolved, language: CopilotLanguage) =>
  resolved.source === 'PENDING' ? m.pendingOption(stepSummary(resolved.step, language)) : m.stepOption(resolved.step.index, stepSummary(resolved.step, language));

// ── Steps as V1 actions, changes and reuse ───────────────────────────────────────────────────────────────────────────
type Base = { readonly actions: readonly CopilotAction[]; readonly composition: boolean; readonly role: 'SUPPLY' | 'BORROW' | 'SWAP' | null };
type ChangeField = keyof CopilotChanges | 'deposit';
const SWAP_FIELDS: readonly CarriedField[] = ['network', 'inputAsset', 'outputAsset', 'amount', 'slippage'];
const BRIDGE_FIELDS: readonly CarriedField[] = ['sourceNetwork', 'destinationNetwork', 'asset', 'outputAsset', 'amount', 'slippage', 'routing', 'recipient'];
const LENDING_FIELDS: readonly CarriedField[] = ['network', 'asset', 'amount', 'beneficiary'];
const TRANSFER_FIELDS: readonly CarriedField[] = ['network', 'asset', 'amount', 'recipient'];
const COMPOSITION_FIELDS: readonly CarriedField[] = ['network', 'asset', 'inputAsset', 'outputAsset', 'supplyAmount', 'borrowAmount', 'slippage', 'beneficiary'];
/** The Copilot id of a step's network label (Base Sepolia, Ethereum Sepolia, BUILD-BASE-001 Base, Robinhood Chain, …), from the network registry. */
const lendingNetworkOf = (network: string): CopilotNetwork => (networkIdentity(network)?.copilot ?? 'OTHER') as CopilotNetwork;
/** Catalog-pool fee tiers as the user writes them (3000 → "0.3"). */
const FEE_PERCENT: Readonly<Record<number, CopilotFeeTier>> = { 100: '0.01', 500: '0.05', 3000: '0.3', 10000: '1' };
/** A neutral label ("Token", "Stock Token") means the current catalog does not resolve the asset: never re-authored from a guess. */
const unresolved = (...symbols: readonly string[]) => symbols.some(symbol => symbol === 'Token' || symbol === 'Stock Token');
/** A step's typed IR fields as the V1 action that would author it again; null for steps the Copilot does not re-author. */
function stepAction(step: WorkflowStep): Base | null {
  const d = step.detail;
  const solana = (symbol: string) => (symbol === 'devUSDC' ? 'DEVUSDC' : symbol) as CopilotSwapAction['inputAsset'];
  switch (d.type) {
    case 'EVM_SWAP': return { composition: false, role: null, actions: [{ type: 'SWAP', network: d.network === 'Base' ? 'BASE' : d.network === 'Ethereum Sepolia' ? 'ETHEREUM_SEPOLIA' : 'BASE_SEPOLIA', inputAsset: d.from,
      outputAsset: d.to, amount: d.amount, slippageBps: d.slippage }] };
    case 'SOLANA_SWAP': return { composition: false, role: null, actions: [{ type: 'SWAP', network: d.input.network === 'Solana' ? 'SOLANA' : 'SOLANA_DEVNET',
      inputAsset: solana(d.input.from), outputAsset: solana(d.input.to), amount: d.input.amount, slippageBps: d.input.slippage }] };
    // BUILD-BASE-001: every Router route, from the route registry (Robinhood Chain routes and Arbitrum One → Base included).
    case 'ROUTER': { const option = ROUTER_NETWORK_OPTIONS[d.network];
      return { composition: false, role: null, actions: [{ type: 'BRIDGE', sourceNetwork: lendingNetworkOf(option.sourceLabel), destinationNetwork: lendingNetworkOf(option.destinationLabel),
      asset: d.input.token, outputAsset: option.pair.destination.symbol, amount: d.input.amount, slippageBps: d.input.slippage,
      routing: d.input.routing === 'AUTO' ? null : d.input.routing, recipient: d.input.recipient ? d.input.recipient.toLowerCase() : null }] }; }
    case 'UNIVERSAL_BRIDGE': return { composition: false, role: null, actions: [{ type: 'BRIDGE',
      sourceNetwork: lendingNetworkOf(UNIVERSAL_NETWORKS[d.input.source].chain), destinationNetwork: lendingNetworkOf(UNIVERSAL_NETWORKS[d.input.destination].chain),
      asset: d.input.inputAsset, outputAsset: d.input.outputAsset, amount: d.input.amount, slippageBps: d.input.slippage,
      // BUILD-NORA-002: a LayerZero-only pin is re-authored as the automatic choice, which asks LayerZero for a registered BRS pair.
      routing: d.input.routing === 'LAYERZERO' ? 'BEST' : d.input.routing, recipient: d.input.recipient || null }] };
    case 'AAVE': return { composition: false, role: null, actions: [{ type: d.operation, protocol: 'AAVE_V3', network: lendingNetworkOf(d.input.network), asset: d.input.asset,
      amount: d.input.amount, beneficiary: d.input.beneficiary.toLowerCase() }] };
    case 'AAVE_WITHDRAW': return { composition: false, role: null, actions: [{ type: 'WITHDRAW', protocol: 'AAVE_V3', network: lendingNetworkOf(d.input.network), asset: d.input.asset,
      amount: d.input.amount, beneficiary: null }] };
    // BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: a Kamino Lend / Jupiter Lend step (its market and position are carried as the step's own choice).
    case 'SOLANA_LENDING': return { composition: false, role: null, actions: [{ type: d.operation, protocol: d.input.protocol === 'kamino-lend' ? 'KAMINO_LEND' : 'JUPITER_LEND',
      network: 'SOLANA', asset: d.details.asset.symbol, amount: d.input.amount, beneficiary: null }] };
    // BUILD-BASE-001: catalog networks (Base, Robinhood Chain): swaps, positions and transfers re-authored through the same exact grammar.
    case 'CATALOG_SWAP': if (unresolved(d.from, d.to)) return null;
      return { composition: false, role: null, actions: [{ type: 'SWAP', network: lendingNetworkOf(d.network), inputAsset: d.from, outputAsset: d.to, amount: d.amount,
      slippageBps: d.slippage }] };
    case 'CATALOG_LIQUIDITY': if (unresolved(d.input.tokenA, d.input.tokenB)) return null;
      return { composition: false, role: null, actions: [{ type: 'LIQUIDITY', protocol: 'UNISWAP_V3', network: lendingNetworkOf(d.input.network),
      deposits: [{ asset: d.input.tokenA, maxAmount: d.input.amountA }, { asset: d.input.tokenB, maxAmount: d.input.amountB }], rangeUnit: d.fullRange ? 'FULL' : 'TICK',
      lower: d.fullRange ? null : d.input.lower ?? null, upper: d.fullRange ? null : d.input.upper ?? null, slippageBps: d.input.slippage, feeTier: FEE_PERCENT[d.input.fee] ?? null }] };
    case 'TRANSFER': if (unresolved(d.input.asset) || !networkIdentity(d.input.network)?.catalog) return null;
      return { composition: false, role: null, actions: [{ type: 'TRANSFER', network: lendingNetworkOf(d.input.network), asset: d.input.asset, amount: d.input.amount,
      recipient: d.input.recipient === 'CONNECTED_OWNER' ? null : d.input.recipient.toLowerCase() }] };
    case 'UNISWAP_LIQUIDITY': return { composition: false, role: null, actions: [{ type: 'LIQUIDITY', protocol: 'UNISWAP_V3', network: lendingNetworkOf(d.input.network),
      deposits: [{ asset: 'USDC', maxAmount: d.input.maxUsdc }, { asset: 'WETH', maxAmount: d.input.maxWeth }], rangeUnit: d.input.rangeUnit, lower: d.input.lower,
      upper: d.input.upper, slippageBps: d.input.slippage }] };
    // BUILD-FLOFI-LIQUIDITY-LIFECYCLE-001: the step's own network (an Orca step on Solana is re-authored on Solana with USDC, never on Devnet).
    case 'ORCA_LIQUIDITY': return { composition: false, role: null, actions: [{ type: 'LIQUIDITY', protocol: d.input.provider === 'Meteora DLMM' ? 'METEORA' : 'ORCA', network: d.input.network === 'Solana' ? 'SOLANA' : 'SOLANA_DEVNET',
      deposits: [{ asset: 'SOL', maxAmount: d.input.maxSol }, { asset: d.input.network === 'Solana' ? 'USDC' : 'DEVUSDC', maxAmount: d.input.maxDevUsdc }], rangeUnit: d.input.rangeUnit, lower: d.input.lower,
      upper: d.input.upper, slippageBps: d.input.slippage }] };
    case 'LENDING_COMPOSITION': {
      const owner = d.input.owner.toLowerCase();
      const lending = (type: 'SUPPLY' | 'BORROW', amount: string): CopilotLendingAction => ({ type, protocol: 'AAVE_V3', network: 'BASE_SEPOLIA', asset: 'USDC', amount, beneficiary: owner });
      return { composition: true, role: d.role, actions: [lending('SUPPLY', d.input.supply), lending('BORROW', d.input.borrow),
        { type: 'SWAP', network: 'BASE_SEPOLIA', inputAsset: 'USDC', outputAsset: 'WETH', amount: d.input.borrow, slippageBps: d.input.slippage }] };
    }
    default: return null;
  }
}
function allFields(base: Base): Set<CarriedField> {
  if (base.composition) return new Set(COMPOSITION_FIELDS);
  const action = base.actions[0]!;
  if (action.type === 'SWAP') return new Set(SWAP_FIELDS);
  if (action.type === 'BRIDGE') return new Set(BRIDGE_FIELDS);
  if (action.type === 'TRANSFER') return new Set(TRANSFER_FIELDS);
  if (action.type === 'LIQUIDITY') return new Set<CarriedField>(['protocol', 'network', 'range', 'slippage', ...action.feeTier !== undefined ? ['feeTier' as const] : [],
    ...action.deposits.map(d => `deposit:${poolSymbol(action, d.asset)}` as CarriedField)]);
  // BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: a Solana lending step carries its protocol too (never asked again for an edit).
  if (action.protocol === 'KAMINO_LEND' || action.protocol === 'JUPITER_LEND') return new Set<CarriedField>([...LENDING_FIELDS, 'protocol']);
  return new Set(LENDING_FIELDS);
}
/** A deposit's pool token: the fixed test pools map their aliases; a catalog pool (BUILD-BASE-001) takes the catalog's own spelling. */
const poolSymbol = (action: Extract<CopilotAction, { type: 'LIQUIDITY' }>, asset: string) => {
  const network = action.network !== null && action.network !== 'OTHER' ? networkOfCopilot(action.network) : null;
  return network?.catalog ? canonicalSymbol(network.chain, asset) ?? asset : COPILOT_POOLS[isSolanaPositionProtocol(action.protocol) ? 'ORCA' : 'UNISWAP_V3'].symbol(asset);
};
const CARRIED_LABEL: Readonly<Record<string, CarriedLabel>> = { network: 'network', sourceNetwork: 'network', destinationNetwork: 'destination', asset: 'token',
  inputAsset: 'token', outputAsset: 'token', amount: 'amount', supplyAmount: 'amount', borrowAmount: 'amount', slippage: 'slippage', recipient: 'recipient',
  beneficiary: 'beneficiary', routing: 'routing', range: 'range' };
/** The name of a field an agent's change cannot reach there. */
const changeLabel = (m: CopilotCopy, field: string): string => m.carriedLabel[field === 'slippageBps' ? 'slippage' : CARRIED_LABEL[field] ?? (field === 'deposits' ? 'maxima' : 'range')];
const carriedLabels = (m: CopilotCopy, carried: ReadonlySet<CarriedField>) =>
  [...new Set([...carried].flatMap(field => field.startsWith('deposit:') ? ['maxima' as const] : field.startsWith('asset:') ? ['token' as const]
    : CARRIED_LABEL[field] ? [CARRIED_LABEL[field]!] : []))].map(label => m.carriedLabel[label]);

type Applied = { readonly ok: true; readonly base: Base; readonly carried: Set<CarriedField>; readonly changed: readonly string[] } | { readonly ok: false; readonly field: ChangeField };
/** The step's current value of a change field (single actions only), as the user would restate it. */
function currentValue(action: CopilotAction, key: keyof CopilotChanges): unknown {
  const a = action as Record<string, unknown>;
  switch (key) {
    case 'network': return action.type === 'BRIDGE' ? action.sourceNetwork : a.network;
    case 'inputAsset': return action.type === 'SWAP' ? action.inputAsset : a.asset;
    case 'recipient': return a.recipient ?? a.beneficiary;
    case 'amount': case 'slippageBps': case 'destinationNetwork': case 'outputAsset': case 'routing': case 'feeTier': return a[key];
    default: return undefined;
  }
}
const unchangedValue = (action: CopilotAction, key: keyof CopilotChanges, value: unknown): boolean => {
  const current = currentValue(action, key);
  if (typeof current !== 'string' || typeof value !== 'string') return false;
  return key === 'amount' || key === 'slippageBps' ? canonicalDecimal(current) === canonicalDecimal(value) : current.toLowerCase() === value.toLowerCase();
};
/** Only the changed fields leave the carried set; each of them must then be grounded in the open request by the planners. */
function applyChanges(base: Base, changes: CopilotChanges, agent = false): Applied {
  const carried = allFields(base), changed: string[] = [];
  let actions = base.actions.map(action => ({ ...action })) as CopilotAction[];
  const set = (index: number, key: string, value: unknown) => { actions = actions.map((item, at) => at === index ? { ...item, [key]: value } as CopilotAction : item); };
  const drop = (...fields: CarriedField[]) => fields.forEach(field => carried.delete(field));
  // A token moved with its side to another network: carried by symbol, or dropped (and asked again) when it cannot be named portably.
  const move = (index: number, key: string, field: CarriedField, network: CopilotNetwork | null, value: string | null | undefined) => {
    const moved = portableAsset(network, value);
    set(index, key, moved ?? null);
    if (moved === null) drop(field);
  };
  const entries = (Object.keys(changes) as (keyof CopilotChanges)[]).filter(key => key === 'deposits' ? changes.deposits.length > 0 : key === 'lower' || key === 'upper' ? false
    : changes[key] !== null && changes[key] !== undefined);
  for (const key of entries) {
    const action = actions[0]!, type = base.composition ? 'COMPOSITION' : action.type;
    const fail = (): Applied => ({ ok: false, field: key });
    // BUILD-FLOFI-INTELLIGENCE-001: a "change" to the value the step already has is a restatement, not a change: it stays carried.
    if (!base.composition && unchangedValue(action, key, changes[key])) continue;
    switch (key) {
      case 'amount':
        if (type === 'LIQUIDITY') return fail();
        if (type === 'COMPOSITION') {
          if (base.role === 'SWAP') return { ok: false, field: 'deposit' };
          if (base.role === 'SUPPLY') { set(0, 'amount', changes.amount); drop('supplyAmount'); }
          else { set(1, 'amount', changes.amount); set(2, 'amount', changes.amount); drop('borrowAmount'); }
        } else { set(0, 'amount', changes.amount); drop('amount'); }
        break;
      case 'slippageBps':
        if (type === 'COMPOSITION') set(2, 'slippageBps', changes.slippageBps); else if (type === 'SWAP' || type === 'BRIDGE' || type === 'LIQUIDITY') set(0, 'slippageBps', changes.slippageBps);
        else return fail();
        drop('slippage'); break;
      // BUILD-FLOFI-UX-FIX-003: a side that moves to another network carries its token by symbol (a carried identity is that old chain's contract).
      case 'network':
        if (type === 'COMPOSITION') return fail();
        if (action.type === 'BRIDGE') { move(0, 'asset', 'asset', action.sourceNetwork, action.asset); set(0, 'sourceNetwork', changes.network); drop('sourceNetwork'); }
        else {
          if (action.type === 'SWAP') { move(0, 'inputAsset', 'inputAsset', action.network, action.inputAsset); move(0, 'outputAsset', 'outputAsset', action.network, action.outputAsset); }
          else if (action.type !== 'LIQUIDITY') move(0, 'asset', 'asset', action.network, action.asset);
          set(0, 'network', changes.network); drop('network');
          // BUILD-FLOFI-AI-ORCHESTRATION-001: lending is another protocol on the other side of Solana, where the wallet that signs is the only owner: the step's own
          // protocol and beneficiary do not cross. Which of Solana's two it becomes is asked.
          if (agent && 'protocol' in action && action.type !== 'LIQUIDITY' && (changes.network === 'SOLANA') !== (action.network === 'SOLANA')) {
            set(0, 'protocol', changes.network === 'SOLANA' ? null : 'AAVE_V3'); set(0, 'beneficiary', null); drop('protocol', 'beneficiary');
          }
        }
        break;
      case 'destinationNetwork': {
        if (action.type !== 'BRIDGE') return fail();
        // A destination token FloFi chose by default (or the old chain's native coin) is not the user's choice: the new network's default applies, stated.
        if (action.outputAsset && impliedOutput(action)) { set(0, 'outputAsset', null); drop('outputAsset'); }
        else if (action.outputAsset) move(0, 'outputAsset', 'outputAsset', action.destinationNetwork, action.outputAsset);
        set(0, 'destinationNetwork', changes.destinationNetwork); drop('destinationNetwork'); break;
      }
      case 'inputAsset': case 'outputAsset':
        if (type === 'SWAP') { set(0, key, changes[key]); drop(key); }
        else if (type === 'BRIDGE') { const field = key === 'outputAsset' ? 'outputAsset' : 'asset'; set(0, field, changes[key]); drop(field); }
        else if (type === 'SUPPLY' || type === 'BORROW' || type === 'REPAY' || type === 'WITHDRAW' || type === 'TRANSFER') { set(0, 'asset', changes[key]); drop('asset'); }
        else return fail();
        break;
      case 'recipient':
        if (type === 'BRIDGE' || type === 'TRANSFER') { set(0, 'recipient', changes.recipient); drop('recipient'); }
        else if (type === 'COMPOSITION') { set(0, 'beneficiary', changes.recipient); set(1, 'beneficiary', changes.recipient); drop('beneficiary'); }
        else if (type === 'SUPPLY' || type === 'BORROW' || type === 'REPAY' || type === 'WITHDRAW') { set(0, 'beneficiary', changes.recipient); drop('beneficiary'); }
        else return fail();
        break;
      case 'routing': if (type !== 'BRIDGE') return fail(); set(0, 'routing', changes.routing); drop('routing'); break;
      case 'feeTier': if (type !== 'LIQUIDITY') return fail(); set(0, 'feeTier', changes.feeTier); drop('feeTier'); break;
      case 'rangeUnit':
        if (type !== 'LIQUIDITY') return fail();
        set(0, 'rangeUnit', changes.rangeUnit); set(0, 'lower', changes.lower); set(0, 'upper', changes.upper); drop('range'); break;
      case 'deposits': {
        if (type !== 'LIQUIDITY') return fail();
        const liquidity = actions[0] as Extract<CopilotAction, { type: 'LIQUIDITY' }>;
        let deposits = [...liquidity.deposits];
        for (const deposit of changes.deposits) {
          const symbol = poolSymbol(liquidity, deposit.asset);
          if (!symbol) return fail();
          deposits = deposits.map(item => poolSymbol(liquidity, item.asset) === symbol ? { asset: deposit.asset, maxAmount: deposit.maxAmount } : item);
          drop(`deposit:${symbol}`);
        }
        set(0, 'deposits', deposits); break;
      }
    }
    changed.push(key);
  }
  return { ok: true, base: { ...base, actions }, carried, changed };
}
/**
 * BUILD-FLOFI-AI-ORCHESTRATION-001: what an agent's change states beyond the values of `changes`: another amount computed from the current one, a share of the
 * balance, another contact, another protocol. The result is the change as values, what the step keeps typed, and FloFi's note when it did the arithmetic.
 */
type TypedChanges = { readonly changes: CopilotChanges; readonly step: AgentStep; readonly settled: boolean; readonly derived: string | null; readonly note: string | null;
  /** The action without what the change replaces by something that is no value yet (a share to read, a contact to resolve), and with its protocol. */ readonly released: (action: CopilotAction) => CopilotAction };
function typedChanges(base: Base, changes: CopilotChanges, change: AgentChange | undefined, label: string, language: CopilotLanguage, state: CopilotConversation, env: CopilotEnvironment, words = state.segment.at(-1) ?? ''): TypedChanges | { readonly result: Result } {
  const m = copilotCopy(language), action = base.actions[0]!, { amountChange, protocol, payment: _payment, ...step } = change ?? {}; void _payment;
  if (protocol && !base.composition && !('beneficiary' in action)) return { result: refused(state, m, m.changeNotApplicable(AGENT_COPY[language].protocol, label)) };
  const stated = changes.amount !== null || amountChange !== undefined;
  const released = (item: CopilotAction): CopilotAction => {
    const out = { ...item } as Record<string, unknown>;
    if (step.share && 'amount' in out) out.amount = null;
    // Another token spent, and no amount said for it: the figure was of the other one.
    if (!stated && 'amount' in out && !base.composition && inputAssetOf(item) !== null && !sameMoney([inputAssetOf(action), inputNetworkOf(action)], [inputAssetOf(item), inputNetworkOf(item)])) out.amount = null;
    if (step.recipientRef && 'recipient' in out) out.recipient = null;
    if (protocol && 'beneficiary' in out) { out.protocol = protocol; if (protocol !== 'AAVE_V3') { out.network = 'SOLANA'; out.beneficiary = null; } else if (out.network === 'SOLANA') out.network = changes.network; }
    return out as CopilotAction;
  };
  const same = { changes, step, settled: false, derived: null, note: null, released };
  if (!amountChange) return same;
  const current = base.composition ? null : currentValue(action, 'amount'), network = inputNetworkOf(action), asset = inputAssetOf(action);
  if (typeof current !== 'string') return { result: question(state, m, m.stillNeeds(m.subject.request, [m.field.amount]), [], null) };
  // The figure of the change is the person's, like any amount: in their words, or in the words the agent quotes. The result is FloFi's own arithmetic.
  const decimals = (asset && network && network !== 'OTHER' ? amountSource({ asset, network: network as CopilotNetworkId })?.decimals : undefined) ?? 18, figure = (value: string) => amountFigure(value, asset, network, language);
  const amount = changedAmount(current, amountChange, decimals);
  if (amount === null) return { result: question(state, m, AGENT_COPY[language].nothingLeft(figure(current)), [], null) };
  const known = checkedAmount(amountChange.value, { text: words, addressText: conversationWords(state, env), language, step, from: current, result: amount, ...amountChange.op !== 'MULTIPLY' ? { unit: amountChange.unit, ...amountChange.unit === 'TOKEN' ? { spends: asset, spendsOn: network } : { spends: asset } } : {} });
  if (!known.ok) return { result: question(state, m, known.question, [], null) };
  const isDerived = privateAmounts(env, state).some(held => canonicalDecimal(held) === canonicalDecimal(current));
  return { ...same, changes: { ...changes, amount }, settled: true, derived: isDerived ? amount : null, note: AGENT_COPY[language].changed(figure(current), figure(amount)) };
}
/** The lending protocols of FloFi by the name people know. */
const PROTOCOL_LABEL: Readonly<Record<CopilotLendingProtocol, string>> = { AAVE_V3: 'Aave V3', KAMINO_LEND: 'Kamino Lend', JUPITER_LEND: 'Jupiter Lend' };
/** What was put to the person right before their newest message: the model's own words, and the options of FloFi's open question. "Yes, and 100" may be about either. */
function shownBefore(state: CopilotConversation): string {
  const at = state.transcript.findLastIndex(entry => entry.role === 'user'), last = state.transcript.slice(0, Math.max(at, 0)).findLast(entry => entry.role === 'assistant');
  return [...last?.agent ? [last.text] : [], ...state.draft?.shown ?? []].join('\n');
}
/** One value of a change that nobody wrote: what was typed, and what the step has now. */
type Unasked = { readonly typed: string; readonly now: string; readonly field: 'network' | 'destinationNetwork' | 'inputAsset' | 'outputAsset' | 'recipient' | 'protocol' | 'payee' };
/**
 * BUILD-FLOFI-AI-ORCHESTRATION-001: a change moves only what was asked. A network, a token, a protocol or a payee that comes beside another change ("make it 100", with another network too) has to be one that
 * was written: by the person in this conversation, or in what was put to them right before. One that comes alone is the change they asked for, and its proposal says when it is a reading; with a figure in the
 * message that nothing typed uses, it came in the place of theirs. A payee has to be of this request: nobody named for something else before is paid because an amount changed. Whether "to me" was said is
 * no name to look for, and the proposal says whose wallet it is.
 */
function unaskedChange(action: CopilotAction, changes: CopilotChanges, change: AgentChange | undefined, state: CopilotConversation, env: CopilotEnvironment, language: CopilotLanguage): Unasked | null {
  const said = `${conversationWords(state, env)}\n${shownBefore(state)}`, request = segmentText(state), lexicon = lexiconOf(state, env), protocol = change?.protocol && 'protocol' in action && change.protocol !== action.protocol ? change.protocol : null;
  const stated = (Object.keys(changes) as (keyof CopilotChanges)[]).filter(key => key === 'deposits' ? changes.deposits.length > 0 : changes[key] !== null && changes[key] !== undefined && !unchangedValue(action, key, changes[key]));
  const payee = 'recipient' in action && (change?.recipientRef || change?.recipientId) ? 1 : 0, moved = stated.length + (protocol ? 1 : 0) + payee + (change?.amountChange || change?.share ? 1 : 0);
  // One change alone, and a figure nothing of it uses: "make it 100" that came back as another network.
  const unused = moved === 1 && !stated.some(key => !['network', 'destinationNetwork', 'inputAsset', 'outputAsset'].includes(key)) && !payee && writesAmount(state.segment.at(-1) ?? '');
  if (moved < 2 && !unused) return null;
  const networkOf = (key: 'network' | 'destinationNetwork') => { const own = stated.includes(key) ? changes[key] : currentValue(action, key); return (typeof own === 'string' ? own : null) as CopilotNetwork | null; }, name = (network: CopilotNetwork) => network === 'OTHER' ? network : COPILOT_NETWORK_LABEL[network];
  const networkBefore = (key: 'inputAsset' | 'outputAsset') => currentValue(action, action.type === 'BRIDGE' && key === 'outputAsset' ? 'destinationNetwork' : 'network') as CopilotNetwork | null;
  const tokens = [['inputAsset', networkOf('network')], ['outputAsset', networkOf(action.type === 'BRIDGE' ? 'destinationNetwork' : 'network')]] as const;
  for (const key of ['network', 'destinationNetwork'] as const) {
    const network = changes[key], now = currentValue(action, key);
    if (!stated.includes(key) || !network || network === 'OTHER' || typeof now !== 'string' || networkSaid(network, said, lexicon)) continue;
    // Said by what is only there: a protocol of Solana's, or a coin that is native on one network.
    if (network === 'SOLANA' && protocol && protocol !== 'AAVE_V3' || tokens.some(([field]) => stated.includes(field) && nativeAssetNetwork(changes[field]) === network)) continue;
    return { typed: name(network), now: name(now as CopilotNetwork), field: key };
  }
  for (const [key, network] of tokens) {
    const token = changes[key], now = currentValue(action, key);
    if (!stated.includes(key) || !token || token === 'OTHER' || typeof now !== 'string' || oneToken(token, network, now, networkBefore(key)) || tokenNamed(token, network, said, lexicon)) continue;
    return { typed: displayAsset(portableAsset(network, token) ?? token), now: displayAsset(portableAsset(networkBefore(key), now) ?? now), field: key };
  }
  // A protocol beside a network they asked for is that network's question (`planSolanaLending`).
  if (protocol && !stated.includes('network') && 'protocol' in action && action.protocol && !(protocol === 'AAVE_V3' ? protocolsSpelled(said).aave : protocolsSpelled(said).protocols.includes(LENDING_PROTOCOL_ID[protocol]!))) return { typed: PROTOCOL_LABEL[protocol], now: PROTOCOL_LABEL[action.protocol as CopilotLendingProtocol] ?? action.protocol, field: 'protocol' };
  if (action.type !== 'TRANSFER' && action.type !== 'BRIDGE') return null;
  const paid = action.recipient, own = AGENT_COPY[language].ownWallet, whose = (address: string) => env.recipients?.find(recipient => recipientKey(recipient.address) === recipientKey(address))?.label ?? address;
  if (stated.includes('recipient') && changes.recipient && !groundedAddress(`${request}\n${shownBefore(state)}`, changes.recipient) && groundedAddress(said, changes.recipient)) return { typed: changes.recipient, now: paid ? whose(paid) : own, field: 'recipient' };
  if (!payee || change?.recipientRef === 'SELF' && !change.recipientId) return null;
  const known = change!.recipientId ? env.recipients?.find(({ id }) => id === change!.recipientId) ?? null : contactFor(change!.recipientRef!, change!.recipientName, env.recipients ?? [], state);
  if (!known || typeof known === 'string' || 'several' in known || paid !== null && recipientKey(paid) === recipientKey(known.address) || matchSavedRecipients(`${request}\n${(state.draft?.shown ?? []).join('\n')}`, [known]).kind !== 'NONE') return null;
  if (shownBefore(state).includes(contactRefs(state.recipientMasks ?? []).get(known.id) ?? '\u0000')) return null;
  return { typed: known.label, now: paid ? whose(paid) : own, field: 'payee' };
}
/** A typed share as the person reads it: "100%", "3/4", "100% − 50". */
const shareText = (share: NonNullable<AgentStep['share']>, language: CopilotLanguage): string => { const value = share.kind === 'ALL' ? '100' : language === 'PT' ? share.value.replace('.', ',') : share.value;
  return share.kind === 'ALL_EXCEPT' ? `100% − ${value}` : share.kind === 'FRACTION' ? value : `${value}%`; };
/**
 * Whether two references name the same money: one token by any of its spellings, its wrapped form, or two dollars. "Pay with USDT" keeps the 100 of "100 USDC";
 * "make it ETH" does not make it 100 ETH.
 */
function sameMoney(before: readonly [string | null, CopilotNetwork | null], after: readonly [string | null, CopilotNetwork | null]): boolean {
  const [a, b] = [before, after].map(([asset, network]) => { const found = asset && network && network !== 'OTHER' ? lookupAsset(networkOfCopilot(network).key, asset) : null;
    return (found?.kind === 'FOUND' ? found.identity.symbol : asset ?? '').toUpperCase().replace(/^W(?=ETH$|SOL$)/, ''); });
  return a === b || a!.includes('USD') && b!.includes('USD');
}
/** An amount for people, with its token: exact, in the reader's own separators. */
function amountFigure(value: string, asset: string | null, network: CopilotNetwork | null, language: CopilotLanguage): string {
  const found = asset && network && network !== 'OTHER' ? lookupAsset(networkOfCopilot(network).key, asset) : null, symbol = found?.kind === 'FOUND' ? found.identity.symbol : asset && !asset.includes('@') ? displayAsset(asset) : '';
  return `${displayTokenAmount(value, { language })?.exactText ?? value} ${symbol}`.trim();
}
/** The newest message of theirs that writes an amount (`Grounding.newestAmounts`). */
const newestAmounts = (state: CopilotConversation, env: CopilotEnvironment): { readonly newestAmounts?: string } => { const recipients = env.recipients ?? [];
  const said = state.transcript.flatMap(entry => entry.role === 'user' ? [recipients.length ? maskSavedRecipients(entry.text, recipients) : entry.text] : []).findLast(writesAmount);
  return said === undefined ? {} : { newestAmounts: said }; };
/** Everything the person wrote in this conversation, with their saved names masked: where an amount or an address of an agent's call must come from. */
const conversationWords = (state: CopilotConversation, env: CopilotEnvironment): string => {
  const recipients = env.recipients ?? [], text = [...state.transcript.filter(entry => entry.role === 'user').map(entry => entry.text), ...state.segment].join('\n');
  if (!recipients.length) return text;
  // An address they typed is their own words, also when it has a name by now ("save 0x… as Maria and send her 10 USDC" saves her first): what is hidden is the name.
  const masked = maskSavedRecipients(text, recipients), typed = [...addressesWritten(text, true), ...addressesWritten(text, false)].filter(address => !groundedAddress(masked, address));
  return [masked, ...typed].join('\n');
};
/** The percentages an agent's answer states for something else than a slippage: a share of the balance, a change of an amount, a price range, an alert beside the step (`Grounding.percents`). */
function percentsUsed(typed: AgentTyped | undefined, actions: readonly CopilotAction[], env: CopilotEnvironment): ReadonlySet<string> {
  const steps = [...typed?.steps ?? [], typed?.change, typed?.goal], shares = steps.flatMap(step => step?.share && 'value' in step.share ? [step.share.value] : []), by = typed?.change?.amountChange;
  return new Set([...shares, ...by?.unit === 'PERCENT' ? [by.value] : [], ...actions.flatMap(action => action.type === 'LIQUIDITY' ? [action.lower, action.upper, action.feeTier] : []), ...[...(env.beside ?? '').matchAll(/"-?(\d[\d.]*)%?"/g)].map(match => match[1]!)]
    .flatMap(value => value ? [canonicalDecimal(value.replace(/%$/, ''))] : []));
}
/** The steps and the proposal on screen, as text a token or a network is looked up in (`Grounding.plan`). */
const planText = (env: CopilotEnvironment): string => JSON.stringify([env.workflow.nodes.filter(node => !node.actionType.startsWith('mock-')), env.pending?.command ?? null]);
/**
 * BUILD-FLOFI-UX-FIX-003: a token reference carried from `network` as that network's catalog symbol ("0xaf88…@6" on Arbitrum One → USDC), so the
 * planner resolves it again in the new network's own registry (and asks when it is ambiguous there). Unchanged when it cannot be read.
 */
function portableAsset(network: CopilotNetwork | null, value: string | null | undefined): string | null | undefined {
  if (!value || !network || network === 'OTHER') return value;
  const found = lookupAsset(networkOfCopilot(network).key, value);
  if (found.kind === 'FOUND' && found.identity.symbol !== 'TOKEN') return found.identity.symbol;
  // A plain symbol is resolved again on the new network; a contract or mint FloFi cannot name is never carried to another chain (null: asked again).
  return /^[A-Za-z][A-Za-z0-9.]{0,15}$/.test(value) ? value : null;
}
/** BUILD-FLOFI-UX-FIX-003: whether a bridge's destination token is what FloFi would choose by default for its pair, or the destination's native coin. */
function impliedOutput(action: Extract<CopilotAction, { type: 'BRIDGE' }>): boolean {
  const key = (network: CopilotNetwork | null) => network && network !== 'OTHER' ? Object.values(UNIVERSAL_NETWORKS).find(n => n.chain === networkOfCopilot(network).chain)?.key ?? null : null;
  const from = action.sourceNetwork, to = action.destinationNetwork, src = key(from), dst = key(to);
  if (!src || !dst || !from || from === 'OTHER' || !to || to === 'OTHER' || !action.asset || !action.outputAsset || action.asset === 'OTHER' || action.outputAsset === 'OTHER') return false;
  const output = lookupAsset(networkOfCopilot(to).key, action.outputAsset);
  if (output.kind !== 'FOUND') return false;
  if (output.identity.native) return true;
  const input = lookupAsset(networkOfCopilot(from).key, action.asset);
  if (input.kind !== 'FOUND') return false;
  try { return defaultUniversalOutput(src, input.identity.symbol, dst).toUpperCase() === output.identity.symbol.toUpperCase(); } catch { return false; }
}
/** Values the user asked to reuse ("the same network"), copied from the resolved step into fields the user left unstated. */
function applyReuse(action: CopilotAction, from: Base, fields: readonly CopilotReuseField[]): { readonly action: CopilotAction; readonly carried: Set<CarriedField> } {
  const source = from.composition ? null : from.actions[0]!, carried = new Set<CarriedField>();
  if (!source) return { action, carried };
  const sourceNetwork = (): CopilotNetwork | null => source.type === 'BRIDGE' ? null : source.network;
  const sourceAsset = () => source.type === 'SWAP' ? source.inputAsset : source.type === 'LIQUIDITY' ? null : source.asset;
  const sourceAmount = () => source.type === 'LIQUIDITY' ? null : source.amount;
  let out = { ...action } as Record<string, unknown>;
  const fill = (key: string, value: unknown, field: CarriedField) => { if (value !== null && value !== undefined && key in out && out[key] === null) { out = { ...out, [key]: value }; carried.add(field); } };
  for (const field of fields) {
    if (field === 'network' && action.type === 'BRIDGE') fill('sourceNetwork', source.type === 'BRIDGE' ? source.sourceNetwork : sourceNetwork(), 'sourceNetwork');
    else if (field === 'network') fill('network', sourceNetwork(), 'network');
    if (field === 'destination' && action.type === 'BRIDGE' && source.type === 'BRIDGE') fill('destinationNetwork', source.destinationNetwork, 'destinationNetwork');
    if (field === 'asset' && action.type === 'LIQUIDITY' && source.type === 'SWAP') {
      // "Add liquidity with the same tokens": the swap's pair names the pool (Orca SOL/devUSDC on Solana Devnet, Uniswap v3 USDC/WETH on a test network).
      const pair = [source.inputAsset, source.outputAsset].map(asset => (asset ?? '').toUpperCase()).sort().join('/');
      const pool = source.network === 'SOLANA_DEVNET' && pair === 'DEVUSDC/SOL' ? { protocol: 'ORCA', network: source.network, symbols: ['SOL', 'devUSDC'] }
        : (source.network === 'BASE_SEPOLIA' || source.network === 'ETHEREUM_SEPOLIA') && ['USDC/WETH', 'ETH/USDC'].includes(pair)
          ? { protocol: 'UNISWAP_V3', network: source.network, symbols: ['USDC', 'WETH'] } : null;
      if (pool) { fill('protocol', pool.protocol, 'protocol'); fill('network', pool.network, 'network'); pool.symbols.forEach(symbol => carried.add(`asset:${symbol}`)); }
    } else if (field === 'asset') {
      if (action.type === 'SWAP' && source.type === 'SWAP') { fill('inputAsset', source.inputAsset, 'inputAsset'); fill('outputAsset', source.outputAsset, 'outputAsset'); }
      else if (action.type === 'SWAP') fill('inputAsset', sourceAsset(), 'inputAsset');
      else fill('asset', sourceAsset(), 'asset');
    }
    if (field === 'amount') fill('amount', sourceAmount(), 'amount');
    if (field === 'slippage') fill('slippageBps', source.type === 'SWAP' || source.type === 'BRIDGE' || source.type === 'LIQUIDITY' ? source.slippageBps : null, 'slippage');
    if (field === 'recipient' && (action.type === 'BRIDGE' || action.type === 'TRANSFER'))
      fill('recipient', source.type === 'BRIDGE' || source.type === 'TRANSFER' ? source.recipient : null, 'recipient');
    else if (field === 'recipient') fill('beneficiary', source.type !== 'SWAP' && source.type !== 'BRIDGE' && source.type !== 'LIQUIDITY' && source.type !== 'TRANSFER'
      ? source.beneficiary : null, 'beneficiary');
  }
  return { action: out as CopilotAction, carried };
}

// ── Deterministic answers to Flofi's own questions ───────────────────────────────────────────────────────────────────
const NETWORK_BY_LABEL = new Map<string, CopilotNetwork>(Object.entries(COPILOT_NETWORK_LABEL).map(([network, label]) => [normalize(label), network as CopilotNetwork]));
/** The deterministic meaning of each button Flofi offered for a new action; buttons without one go to the model like typed text. */
function actionFills(intent: CopilotIntentV2, missing: readonly string[], options: readonly string[]): Draft['options'] {
  if (intent.kind !== 'ACTION') return [];
  const action = intent.action, en = copilotCopy('EN'), pt = copilotCopy('PT');
  const out: { label: string; fill: DraftFill }[] = [];
  for (const label of options) {
    const patch = ((): Record<string, unknown> | null => {
      const parts = label.split('→').map(normalize), networks = parts.map(part => NETWORK_BY_LABEL.get(part) ?? null);
      if (action.type === 'BRIDGE') {
        const routing = [en.routingOptions, pt.routingOptions].map(list => list.map(normalize).indexOf(normalize(label))).find(index => index >= 0);
        if (routing !== undefined) return { routing: [null, 'LIFI', 'ACROSS'][routing] };
        if (networks.length === 2 && networks.every(Boolean)) return { sourceNetwork: networks[0], destinationNetwork: networks[1] };
        if (networks.length === 1 && networks[0]) return missing.includes('sourceNetwork') && !missing.includes('destinationNetwork') ? { sourceNetwork: networks[0] }
          : missing.includes('destinationNetwork') && !missing.includes('sourceNetwork') ? { destinationNetwork: networks[0] } : null;
        return null;
      }
      if (action.type === 'LIQUIDITY') {
        const pool = [en.poolOptions, pt.poolOptions].map(list => list.map(normalize).indexOf(normalize(label))).find(index => index >= 0);
        // BUILD-FLOFI-UX-FIX-003: each button authors on the network it names (the public product's buttons name mainnets).
        const mainnet = activeNetworkScope() === 'PUBLIC_MAINNET';
        if (pool !== undefined) return pool === 0 ? { protocol: 'UNISWAP_V3', network: mainnet ? 'BASE' : 'BASE_SEPOLIA' }
          : pool === 2 ? { protocol: 'UNISWAP_V3', network: mainnet ? 'ETHEREUM' : 'ETHEREUM_SEPOLIA' } : { protocol: 'ORCA', network: mainnet ? 'SOLANA' : 'SOLANA_DEVNET' };
      }
      if (networks.length === 1 && networks[0] && missing.includes('network')) return { network: networks[0] };
      const assetField = missing.filter(field => ['asset', 'inputAsset', 'outputAsset'].includes(field));
      if (assetField.length === 1 && action.type !== 'LIQUIDITY') return { [assetField[0]!]: label };
      return null;
    })();
    if (patch) out.push({ label, fill: { kind: 'ACTION', patch } });
  }
  return out;
}
/**
 * The swap whose network is FloFi's only open question, in the person's own terms (the exact amount and both assets as they wrote them), so a chat can
 * restate it in one line. Null when anything else is missing or a value is only the model's.
 */
export function awaitingSwapNetwork(state: CopilotConversation): { readonly amount: string; readonly input: string; readonly output: string } | null {
  const draft = state.draft;
  if (!draft || draft.intent.kind !== 'ACTION' || draft.intent.action.type !== 'SWAP' || draft.expected?.length !== 1 || draft.expected[0] !== 'network') return null;
  const { amount, inputAsset, outputAsset, network } = draft.intent.action, words = state.segment.join('\n');
  if (network !== null || !amount || !inputAsset || !outputAsset || !(draft.validated ?? []).some(entry => entry.field === 'amount' && entry.value === amount)) return null;
  const written = (asset: string) => /^[a-z][a-z0-9]{1,11}$/i.test(asset) && new RegExp(`(?<![a-z0-9])${asset}(?![a-z0-9])`, 'i').test(words);
  return written(inputAsset) && written(outputAsset) ? { amount, input: inputAsset.toUpperCase(), output: outputAsset.toUpperCase() } : null;
}
/**
 * BUILD-FLOFI-IDENTITY-RECOVERY-UX-001 (UX-02): FloFi's own open question when, and only when, it waits for the AMOUNT of one single action
 * that spends a wallet balance (swap input, bridge, transfer, Aave supply) on a named network and asset, and nothing else is missing. Read from
 * the structured draft (never from the question's wording). In a request of several steps it is the amount of the one step FloFi asks about
 * (`Draft.amountStep`), which spends the wallet and not an earlier step's delivery. Null for a goal plan's amount or cap (a future output),
 * a liquidity deposit and Borrow/Repay/Withdraw (not a wallet balance; Repay and Withdraw are partial-only). A model-phrased clarification
 * qualifies only when it waits for exactly the amount of one open action whose asset and network the person stated (FIX-01: both
 * clarification paths carry the same structured metadata; the model's wording never widens what a shortcut may do).
 */
/** FloFi asked for another amount, or which balance, of a request in dollars: a bare figure is dollars too. After any other question of FloFi's it is of the token that question names. */
const dollarsAsked = (draft: Draft): boolean => draft.line === ASKED_SOURCE && stepTyped(draft.extras ?? {}, 0).worth !== undefined;
export function awaitingAmount(state: CopilotConversation): AwaitingAmount | null {
  const draft = state.draft;
  if (!draft || !draft.amountFill || draft.depositFill || draft.rangeHold || !draft.question) return null;
  const at = draft.amountStep ?? 0, action = draft.intent.kind === 'ACTION' ? draft.intent.action : draft.intent.kind === 'COMPOSITION' && draft.amountStep !== undefined ? draft.intent.actions[at] : undefined;
  if (!action) return null;
  // Another value in dollars is what is asked there: a figure of the token would be read as one.
  if (dollarsAsked(draft)) return null;
  if ((draft.expected ?? []).length !== 1 || draft.expected![0] !== 'amount' || draft.extras?.planned || draft.extras?.target) return null;
  const spent = action.type === 'SWAP' ? { kind: 'SWAP' as const, asset: action.inputAsset, network: action.network }
    : action.type === 'BRIDGE' ? { kind: 'BRIDGE' as const, asset: action.asset, network: action.sourceNetwork }
      : action.type === 'TRANSFER' ? { kind: 'TRANSFER' as const, asset: action.asset, network: action.network }
        : action.type === 'SUPPLY' ? { kind: 'SUPPLY' as const, asset: action.asset, network: action.network } : null;
  if (!spent || !spent.asset || spent.asset === 'OTHER' || !spent.network || spent.network === 'OTHER') return null;
  // FloFi's buttons for "which reading?" of a typed amount are the answer there: no balance shortcuts beside them.
  if ((draft.shown ?? []).length) return null;
  // The planners ask for the amount BEFORE they check the network and the asset, so both must already be the person's own (stated in their
  // words, with an identity on that chain) or carried by FloFi itself; a value only the model wrote never selects a balance.
  const fields = action.type === 'SWAP' ? { asset: 'inputAsset', network: 'network' } : action.type === 'BRIDGE' ? { asset: 'asset', network: 'sourceNetwork' }
    : { asset: 'asset', network: 'network' };
  const carried = new Set<string>(draft.extras?.carried ?? []), validated = draft.validated ?? [];
  // BUILD-FLOFI-AI-ORCHESTRATION-001: in an agent's request the network and the token are its reading of the whole conversation, checked and named on the proposal.
  const settled = (field: string, value: string) => draft.extras?.typed !== undefined || carried.has(field) || validated.some(entry => entry.step === at && entry.field === field && entry.value === value);
  if (!settled(fields.network, spent.network) || !settled(fields.asset, spent.asset)) return null;
  // Only admitted supply assets. Debt and withdrawal shares are always position-specific.
  if (spent.kind === 'SUPPLY' && !(spent.network === 'SOLANA' ? solanaLendingOffers('supply') : lendingOffers('supply')).some(offer => offer.network.copilot === spent.network && offer.asset.toLowerCase() === spent.asset!.toLowerCase())) return null;
  return { field: 'amount', action: spent.kind, asset: spent.asset, network: spent.network as CopilotNetworkId, question: draft.question,
    ...draft.intent.kind === 'ACTION' && action.type === 'SWAP' && action.outputAsset && action.outputAsset !== 'OTHER' && settled('outputAsset', action.outputAsset) ? { canBridge: true as const } : {},
    ...draft.relative ? { relative: draft.relative } : {} };
}
/** The request without its value in dollars, once that is an amount. */
const withoutWorth = (extras: Extras): Extras => {
  if (!extras.typed) return extras;
  const { steps, change, goal, ...rest } = extras.typed, bare = <T extends AgentStep>({ worth: _worth, ...step }: T) => { void _worth; return step; };
  return { ...extras, typed: { ...rest, ...steps ? { steps: steps.map(bare) } : {}, ...change ? { change: bare(change) } : {}, ...goal ? { goal: bare(goal) } : {} } };
};
/** The value in dollars after a change of the open request: "make it 30" is 30 dollars, and 30 USDC, a share or another token is no value any more. */
const worthAfter = (worth: string | undefined, moved: boolean, amount: string | null, asset: string | null, state: CopilotConversation): string | undefined =>
  !worth || !moved ? worth : amount !== null && !writtenAsToken(state.segment.at(-1) ?? '', amount, asset) ? amount : undefined;
/**
 * BUILD-FLOFI-UFA-003: FloFi's open question as what the person wants done with their money, each field said or not said. Null: no question, or one about something else (several steps, a step of the
 * plan, a debt, a deposit or a pool, which take from no balance of a wallet).
 */
export function financialIntentOf(state: CopilotConversation, env?: Pick<CopilotEnvironment, 'recipients'>): FinancialIntent | null {
  const draft = state.draft, extras = draft?.extras ?? {};
  if (!draft?.question || extras.planned || extras.target || extras.market || draft.depositFill || draft.rangeHold || (draft.shown ?? []).length && draft.expected?.includes('amount')) return null;
  const typed = stepTyped(extras, 0), known = (value: CopilotNetwork | null | undefined): CopilotNetworkId | null => value && value !== 'OTHER' ? value : null, said = (value: string | null | undefined) => value && value !== 'OTHER' && !fiatReference(value) ? value : null;
  const amountOf = (value: string | null): FinancialAmount | null => value !== null ? { kind: 'TOKEN', value } : typed.worth ? { kind: 'USD', value: typed.worth } : typed.share || draft.relative ? { kind: 'SHARE' } : null;
  const made = (intent: Omit<FinancialIntent, 'unresolved'>, asksRecipient = false): FinancialIntent => ({ ...intent, ...typed.routeProfile ? { routeProfile: typed.routeProfile } : {}, unresolved: [...intent.amount === null ? ['amount' as const] : [], ...intent.spends === null ? ['spends' as const] : [],
    ...intent.network === null ? ['network' as const] : [], ...intent.goal === 'CONVERT' && intent.receives === null ? ['receives' as const] : [], ...asksRecipient ? ['recipient' as const] : []] });
  if (draft.intent.kind === 'GOAL') {
    const { source, target } = draft.intent.goal, on = known(target.network);
    if (target.use === 'LIQUIDITY') return null;
    return made({ goal: target.use === 'SUPPLY' ? 'EARN' : on ? 'MOVE' : 'CONVERT', spends: said(source.asset), receives: said(target.asset), amount: amountOf(source.amount), network: known(source.network), destination: on, pays: null, protocol: extras.typed?.goal?.protocol ?? null });
  }
  if (draft.intent.kind !== 'ACTION') return null;
  const { action } = draft.intent;
  switch (action.type) {
    case 'SWAP': return made({ goal: 'CONVERT', spends: said(action.inputAsset), receives: said(action.outputAsset), amount: amountOf(action.amount), network: known(action.network), destination: null, pays: null, protocol: null });
    case 'BRIDGE': return made({ goal: 'MOVE', spends: said(action.asset), receives: said(action.outputAsset), amount: amountOf(action.amount), network: known(action.sourceNetwork), destination: known(action.destinationNetwork), crosses: true, pays: null, protocol: null });
    case 'SUPPLY': return made({ goal: 'EARN', spends: said(action.asset), receives: null, amount: amountOf(action.amount), network: known(action.network), destination: null, pays: null, protocol: action.protocol });
    case 'TRANSFER': {
      const contact = typed.recipientRef && typed.recipientRef !== 'SELF' ? contactFor(typed.recipientRef, typed.recipientName, env?.recipients ?? [], state) : null, id = extras.savedRecipient ?? typed.recipientId, saved = (id ? env?.recipients?.find(item => item.id === id) : contact && typeof contact === 'object' && 'ecosystem' in contact ? contact : undefined)?.ecosystem ?? null, pays = action.recipient ? action.recipient.startsWith('0x') ? 'EVM' as const : 'SOLANA' as const : saved === 'EVM' || saved === 'SOLANA' ? saved : null;
      return made({ goal: 'SEND', spends: said(action.asset), receives: null, amount: amountOf(action.amount), network: known(action.network), destination: null, pays, protocol: null }, !action.recipient && !extras.savedRecipient && !typed.recipientRef);
    }
    default: return null;
  }
}
/** Whether a read of the person's balances can answer FloFi's open question, or part of it. */
export const sourceAsked = (state: CopilotConversation, env: Pick<CopilotEnvironment, 'recipients' | 'pending' | 'sourceReads'>): boolean => env.sourceReads === true && activeNetworkScope() === 'PUBLIC_MAINNET'
  // What goes on with a proposal still open takes what that one leaves, which no balance says yet.
  && !(env.pending && state.draft?.extras?.typed?.placement === 'CONTINUE') && looksForSource(financialIntentOf(state, env));
/** The fields that say where a deposit goes. A question about anything else is not one the markets answer. */
const DEPOSIT_FIELDS: ReadonlySet<string> = new Set<DraftField>(['network', 'sourceNetwork', 'destinationNetwork', 'protocol']);
/**
 * BUILD-FLOFI-UFA-008: FloFi's open question as a deposit whose market nobody named: the asset and how much are said, and the network, the protocol or both are not. Null: it is another question, or what was said
 * already names one market. Only for a request of its own: a step that goes on with a plan takes what that plan leaves, which no balance says yet.
 */
export function depositAsked(state: CopilotConversation, env: Pick<CopilotEnvironment, 'agent' | 'workflow' | 'recipients' | 'pending' | 'sourceReads'>): DepositAsk | null {
  const draft = state.draft, extras = draft?.extras ?? {}, typed = stepTyped(extras, 0);
  if (!draft?.question || !env.agent || !extras.typed || env.sourceReads !== true || activeNetworkScope() !== 'PUBLIC_MAINNET' || !isEmptyDraft(env.workflow) || env.pending && extras.typed.placement === 'CONTINUE'
    || !draft.expected?.length || !draft.expected.every(field => DEPOSIT_FIELDS.has(field)) || typed.recipientRef && typed.recipientRef !== 'SELF') return null;
  const intent = financialIntentOf(state, env), goal = draft.intent.kind === 'GOAL' ? draft.intent.goal : null, someone = goal ? goal.recipient : draft.intent.kind === 'ACTION' && draft.intent.action.type === 'SUPPLY' ? draft.intent.action.beneficiary : null;
  if (intent?.goal !== 'EARN' || !intent.spends || !intent.amount || intent.amount.kind === 'SHARE' || someone || intent.receives !== null && intent.receives.toUpperCase() !== intent.spends.toUpperCase()) return null;
  const at = goal ? intent.destination : intent.network, protocol = intent.protocol as DepositAsk['protocol'], from = goal ? intent.network : null;
  if (!(at === null && (protocol === null || protocol === 'AAVE_V3') || at === 'SOLANA' && protocol === null)) return null;
  return { asset: intent.spends, amount: intent.amount, network: at && networkOfCopilot(at).key, protocol, from: from && networkOfCopilot(from).key, days: typed.horizonDays ?? null, profile: typed.routeProfile ?? 'BALANCED' };
}
/** The conversation before FloFi's own question, which is being answered and not asked again. */
const beforeQuestion = (state: CopilotConversation): CopilotConversation => ({ ...state, clarifications: Math.max(0, state.clarifications - 1), transcript: state.transcript.at(-1)?.role === 'assistant' ? state.transcript.slice(0, -1) : state.transcript });
const DEPOSIT_PROTOCOL: Readonly<Record<string, DepositAsk['protocol']>> = { 'aave-v3': 'AAVE_V3', 'kamino-lend': 'KAMINO_LEND', 'jupiter-lend': 'JUPITER_LEND' };
/** What the history has of the question about time: the two markets and the day come from what the person holds. */
const ASKED_TIME = 'how long the deposit will stay', ASKED_POSITION = 'which of their positions it is about', ASKED_POOL = 'which network the pool is on';
/** One of those questions as the history keeps it: that FloFi asked, and nothing of what the person holds. */
const askedAs = (asked: AgentTurnResult, line: string): AgentTurnResult => ({ ...asked, next: { ...asked.next, ...asked.next.draft ? { draft: { ...asked.next.draft, line } } : {}, transcript: asked.next.transcript.map((entry, at, all) => at === all.length - 1 ? { ...entry, text: COPILOT_TRANSCRIPT.asked + line } : entry) } });
/** Whether the open question is one that came out of what was already read and compared: only the person can answer it, so nothing is read or quoted again for it. */
export const placeAsked = ({ draft }: CopilotConversation): boolean => draft?.question != null && [ASKED_TIME, ASKED_POSITION, ASKED_POOL].includes(draft.line ?? '');
/**
 * The open deposit with the market FloFi chose for it (`deposit-choice.ts`), as the ordinary proposal of that step with why it is there, or the time it depends on, asked with its answers. Null: the engine does
 * not make that very deposit of it, and the question stands.
 */
export function answerDeposit(state: CopilotConversation, env: CopilotEnvironment, choice: DepositChoice): AgentTurnResult | null {
  const draft = state.draft, ask = depositAsked(state, env), language = state.language === 'PT' ? 'PT' : 'EN', before = beforeQuestion(state);
  if (!draft || !ask || contextChange(draft.snapshot, snapshotOf(env))) return null;
  const extras = draft.extras ?? {};
  if (choice.kind === 'HORIZON') {
    const { text, options } = depositQuestion(choice, language), typed = stepTyped(extras, 0), goal = draft.intent.kind === 'GOAL', fills = options.map(({ label, days }) => ({ label, fill: { kind: 'EXTRAS' as const,
      extras: goal ? { ...extras, typed: { ...extras.typed, goal: { ...extras.typed?.goal, horizonDays: days } } } : withStepTyped(extras, 0, { ...typed, horizonDays: days }) } })), { relative: _relative, ...open } = draft; void _relative;
    return askedAs(question(before, copilotCopy(language), text, options.map(option => option.label), { ...open, options: fills, amountFill: false }, [], { recall: ASKED_TIME }), ASKED_TIME);
  }
  const { market, command: wanted } = choice.pick, amount = commandAmount(wanted), solana = market.execution.kind === 'EXECUTABLE' ? market.execution.market : null, network = networkIdentity(market.network)?.copilot ?? null;
  if (amount === null || !network) return null;
  const { worth: _worth, ...typed } = stepTyped(extras, 0), { goal: _goal, ...rest } = extras.typed!, { protocol: _protocol, ...step } = typed as typeof typed & { readonly protocol?: unknown }; void _worth; void _goal; void _protocol;
  const action: CopilotAction = { type: 'SUPPLY', protocol: DEPOSIT_PROTOCOL[market.protocol] ?? null, network, asset: ask.asset, amount, beneficiary: null };
  const settled: Extras = { ...extras, typed: { ...rest, steps: [step] }, carried: [...new Set<CarriedField>([...extras.carried ?? [], 'asset', 'network', 'protocol', ...ask.amount.kind === 'USD' ? ['amount' as const] : []])], ...solana ? { lending: { 0: { protocol: LENDING_PROTOCOL_ID[action.protocol!]!, marketId: solana } } } : {} };
  const made = sealed(tallied(resolveIntent({ version: '2', language: draft.intent.language, kind: 'ACTION', action, reuse: null } as CopilotIntentV2, before, env, null, settled), env), env), { command } = made.reply;
  const spends = (item: Command) => { const spend = fundingSpend(item, env.context); return spend && JSON.stringify([spend.goal, spend.network.key, spend.asset.address, String(spend.amount), spend.market ?? null]); };
  return made.reply.kind === 'PROPOSAL' && command && spends(command) !== null && spends(command) === spends(wanted) ? { ...made, reply: { ...made.reply, notes: [...depositNotes(choice, language), ...made.reply.notes] } } : null;
}
/**
 * BUILD-FLOFI-UFA-008 (P03): FloFi's open question as a loan, a repayment or a withdrawal that did not say where. Null: it is about something else, or a step before it changes the positions it would be read from.
 */
export function loanAsked(state: CopilotConversation, env: Pick<CopilotEnvironment, 'agent' | 'workflow' | 'pending' | 'sourceReads'>): LoanAsk | null {
  const draft = state.draft, extras = draft?.extras ?? {}, action = draft?.intent.kind === 'ACTION' ? draft.intent.action : null;
  if (!draft?.question || !env.agent || !extras.typed || env.sourceReads !== true || activeNetworkScope() !== 'PUBLIC_MAINNET' || !isEmptyDraft(env.workflow) || env.pending && extras.typed.placement === 'CONTINUE' || extras.target || extras.planned || extras.lending?.[0]
    || !draft.expected?.length || !draft.expected.every(field => DEPOSIT_FIELDS.has(field)) || !action || action.type !== 'BORROW' && action.type !== 'REPAY' && action.type !== 'WITHDRAW') return null;
  const { asset, network, protocol, amount, beneficiary } = action;
  if (!asset || asset === 'OTHER' || fiatReference(asset) || network === 'OTHER' || beneficiary || stepTyped(extras, 0).worth) return null;
  return { action: action.type, asset, amount, network: network && networkOfCopilot(network).key, protocol, profile: stepTyped(extras, 0).routeProfile ?? 'BALANCED' };
}
/** The open request at one position: its network and protocol, and on Solana its market and its own address, settled by FloFi from what the person holds there. */
function atPlace(draft: Draft, { network, protocol, marketId, position }: LoanPlace): { readonly patch: Readonly<Record<string, unknown>>; readonly extras: Extras } {
  const extras = draft.extras ?? {}, solana = protocol !== 'aave-v3';
  return { patch: { network: networkIdentity(network)!.copilot, protocol: solana ? protocol === 'kamino-lend' ? 'KAMINO_LEND' : 'JUPITER_LEND' : 'AAVE_V3' },
    extras: { ...extras, carried: [...new Set<CarriedField>([...extras.carried ?? [], 'network', 'protocol'])], ...solana ? { lending: { 0: { protocol, ...marketId ? { marketId } : {}, ...position ? { position } : {} } } } : {} } };
}
/** BUILD-FLOFI-UFA-008 (P04): FloFi's open question about the network of a pool whose two tokens and amounts were said. Null: anything else. */
export function poolAsked(state: CopilotConversation, env: Pick<CopilotEnvironment, 'agent' | 'workflow' | 'pending' | 'sourceReads'>): PoolAsk | null {
  const draft = state.draft, extras = draft?.extras ?? {}, action = draft?.intent.kind === 'ACTION' ? draft.intent.action : null;
  if (!draft?.question || !env.agent || !extras.typed || env.sourceReads !== true || activeNetworkScope() !== 'PUBLIC_MAINNET' || !isEmptyDraft(env.workflow) || env.pending && extras.typed.placement === 'CONTINUE' || extras.target || extras.planned || extras.swap
    || draft.expected?.length !== 1 || draft.expected[0] !== 'network' || action?.type !== 'LIQUIDITY' || action.network !== null || action.deposits.length !== 2 || amountOpen(action)) return null;
  return { deposits: action.deposits.map(({ asset, maxAmount }) => ({ asset, amount: maxAmount })) };
}
/** The open pool on the one network where its owner has both sides, or which of several. Null: there is none, and the question stands with every network. */
export function answerPool(state: CopilotConversation, env: CopilotEnvironment, networks: readonly CopilotNetworkId[]): AgentTurnResult | null {
  const draft = state.draft, language = state.language === 'PT' ? 'PT' : 'EN', before = beforeQuestion(state), copy = POOL_COPY[language], [only] = networks;
  if (!draft || !only || !poolAsked(state, env) || contextChange(draft.snapshot, snapshotOf(env))) return null;
  if (networks.length > 1) { const options = networks.slice(0, COPILOT_LIMITS.maxOptions).map(network => ({ label: COPILOT_NETWORK_LABEL[network], fill: { kind: 'ACTION' as const, patch: { network } } })); return askedAs(question(before, copilotCopy(language), copy.which, options.map(option => option.label), { ...draft, options, amountFill: false }, [], { recall: ASKED_POOL }), ASKED_POOL); }
  const extras: Extras = { ...draft.extras, carried: [...new Set<CarriedField>([...draft.extras?.carried ?? [], 'network'])] }, made = sealed(tallied(resolveIntent(patchIntent(draft.intent, { network: only }), before, env, null, extras), env), env);
  return { ...made, reply: { ...made.reply, notes: [copy.where(networkOfCopilot(only).name), ...made.reply.notes] } };
}
/** The open request with the position it is about (`lending-choice.ts`), the question of which one, or that there is none. What it says of a position is for the person alone. */
export function answerLoan(state: CopilotConversation, env: CopilotEnvironment, choice: LoanChoice): AgentTurnResult | null {
  const draft = state.draft, ask = loanAsked(state, env), language = state.language === 'PT' ? 'PT' : 'EN', before = beforeQuestion(state), m = copilotCopy(language);
  if (!draft || !ask || contextChange(draft.snapshot, snapshotOf(env))) return null;
  if (choice.kind === 'NONE') return sealed(terminal(before, reply('ANSWER', loanRefusal(choice, ask.action, ask.asset, language), { recall: UNPAID_TOLD }), UNPAID_TOLD), env);
  if (choice.kind === 'SEVERAL') {
    const listed = choice.places.slice(0, COPILOT_LIMITS.maxOptions), labels = loanOptions(listed, ask.action, language), options = listed.map((place, at) => { const { patch, extras } = atPlace(draft, place); return { label: labels[at]!, fill: place.protocol === 'aave-v3' ? { kind: 'ACTION' as const, patch } : { kind: 'EXTRAS' as const, extras } }; });
    return askedAs(question(before, m, loanQuestion(ask.action, language), options.map(option => option.label), { ...draft, options, amountFill: false }, [], { recall: ASKED_POSITION }), ASKED_POSITION);
  }
  const { patch, extras } = atPlace(draft, choice.place), made = sealed(tallied(resolveIntent(patchIntent(draft.intent, patch), before, env, null, extras), env), env);
  return { ...made, reply: { ...made.reply, notes: [...loanNotes(choice, ask.action, language), ...made.reply.notes] } };
}
/** What a read of the balances answered. `holds`: it says what the person has, so it goes to them alone. */
export type SourceAnswer = Result & { readonly holds: boolean; /** Of the reply's notes, the ones that say where the money comes from and how much of it dollars are. */ readonly found: readonly string[]; /** What it can come from, with the one wallet that has it when no other of theirs could be meant. */ readonly sources: readonly FoundSource[] };
export type FoundSource = { readonly network: string; readonly asset: string; readonly amount: string | null; readonly wallet: { readonly namespace: 'eip155' | 'solana'; readonly address: string } | null };
/**
 * BUILD-FLOFI-UFA-003: the open request with the one balance that covers it, read by the surface for the person who asks. What it finds takes the engine's normal path: a proposal, or the next question.
 * Null: there was nothing to look for, or what was read is of another moment, and the question stands. The model never learns what was found: the history keeps that FloFi asked, and no balance.
 */
export function resolveSourceAsked(state: CopilotConversation, env: CopilotEnvironment, report: PortfolioReadResult | null, signers: Signers,
  /** BUILD-FLOFI-UFA-004: this surface can pay one request from several balances (`funding-plan.ts`), so a request that needs them goes on to its proposal, which the surface then completes (`proposeFunding`). */
  options: { readonly funding?: boolean; readonly fees?: FeeContext } = {}): SourceAnswer | null {
  const draft = state.draft, intent = financialIntentOf(state, env);
  if (!draft || !intent || !sourceAsked(state, env) || contextChange(draft.snapshot, snapshotOf(env))) return null;
  const language = state.language === 'PT' ? 'PT' : 'EN', copy = SOURCE_COPY[language], m = copilotCopy(language), resolved = report?.ok && !report.report.snapshot.mocked ? resolveSource(intent, report.report.snapshot, signers, report.report.omittedWallets > 0) : { kind: 'UNKNOWN' as const };
  const selected = options.funding && options.fees && report?.ok && resolved?.kind === 'CHOICES' && !draft.snapshot.workflow.nodes.some(node => !node.actionType.startsWith('mock-'))
    ? directPayment(intent, resolved.from, report.report.snapshot, signers, options.fees) : null;
  const found = selected ? { kind: 'RESOLVED' as const, from: selected, amount: null, only: true, sure: true } : resolved;
  // The question was already asked once: this is its answer, not another one.
  const before: CopilotConversation = { ...state, clarifications: Math.max(0, state.clarifications - 1), transcript: state.transcript.at(-1)?.role === 'assistant' ? state.transcript.slice(0, -1) : state.transcript };
  const gather = options.funding && report?.ok && (!found || ['DISTRIBUTED', 'SHORT', 'ELSEWHERE'].includes(found.kind)) && !draft.snapshot.workflow.nodes.some(node => !node.actionType.startsWith('mock-')) ? fundingPlaces(intent, report.report.snapshot, signers) : [];
  if (!found && !gather.length) return null;
  // A step already in the plan takes or gives that token there, or gives what this one is to use: today's balance does not say what will be left.
  const planned = draft.snapshot.workflow.nodes.some(node => !node.actionType.startsWith('mock-')), touches = (item: FundingSource) => { const source = amountSource({ asset: item.symbol, network: item.network }); return !source || workflowTouches(draft.snapshot.workflow, source); };
  if (planned && found && (found.kind === 'RESOLVED' ? touches(found.from) : found.kind === 'CHOICES' ? found.from.some(touches) : true)) return null;
  const place = (item: FundingSource) => `${item.symbol} · ${placeName(item)}`, fields = draft.intent.kind === 'GOAL' ? { asset: 'sourceAsset', network: 'sourceNetwork' } : draft.intent.kind === 'ACTION' && draft.intent.action.type === 'SWAP' ? { asset: 'inputAsset', network: 'network' }
    : { asset: 'asset', network: draft.intent.kind === 'ACTION' && draft.intent.action.type === 'BRIDGE' ? 'sourceNetwork' : 'network' };
  // A deposit with no network named is made where the money is: nothing was said that moves it anywhere else.
  const patchOf = (item: FundingSource) => ({ [fields.asset]: intent.spends ?? item.symbol, [fields.network]: item.network, ...draft.intent.kind === 'GOAL' && intent.goal === 'EARN' && intent.destination === null ? { targetNetwork: item.network } : {} }), usd = intent.amount?.kind === 'USD' ? intent.amount.value : null;
  const asked = intent.amount?.kind === 'TOKEN' ? intent.amount.value : null;
  const sourceOf = (item: FundingSource, only: boolean, amount: string | null): FoundSource => { const { namespace, address } = (report as Extract<PortfolioReadResult, { ok: true }>).report.snapshot.wallets[item.source.wallet]!;
    return { network: item.source.network, asset: item.symbol, amount, wallet: only && (namespace === 'eip155' || namespace === 'solana') ? { namespace, address } : null }; };
  if (gather.length === 1 && intent.spends !== null) {
    const from = gather[0]!, amount = usd === null ? null : shortcutAnswer(needed(intent, from)!.amount, from.source.asset.decimals), carried = [...new Set([...draft.extras?.carried ?? [], fields.asset, fields.network, ...amount !== null ? ['amount'] : []])] as CarriedField[];
    if (usd === null || amount !== null) {
      const result = sealed(tallied(resolveIntent(patchIntent(draft.intent, { ...patchOf(from), ...amount !== null ? { amount } : {} }), before, env, null, { ...amount !== null ? withoutWorth(draft.extras ?? {}) : draft.extras ?? {}, carried }), env), env);
      const notes = usd !== null && amount !== null ? [`${copy.dollars(usd)} ≈ ${language === 'PT' ? amount.replace('.', ',') : amount} ${from.symbol}`] : [];
      return { ...result, reply: { ...result.reply, notes: [...notes, ...result.reply.notes] }, holds: true, found: notes, sources: [sourceOf(from, false, amount ?? asked)] };
    }
  }
  if (found?.kind === 'RESOLVED') {
    const carried = [...new Set([...draft.extras?.carried ?? [], fields.asset, fields.network, ...found.amount !== null ? ['amount'] : []])] as CarriedField[], extras = { ...found.amount !== null ? withoutWorth(draft.extras ?? {}) : draft.extras ?? {}, carried };
    const result = sealed(tallied(resolveIntent(patchIntent(draft.intent, { ...patchOf(found.from), ...found.amount !== null ? { amount: found.amount } : {} }), before, env, null, extras), env), env);
    const notes = [...intent.network === null || intent.spends === null ? [`${copy.from}: ${place(found.from)}`] : [], ...usd !== null && found.amount !== null ? [`${copy.dollars(usd)} ≈ ${language === 'PT' ? found.amount.replace('.', ',') : found.amount} ${found.from.symbol}`] : [], ...found.sure ? [] : [copy.partial]];
    return { ...result, reply: { ...result.reply, notes: [...notes, ...result.reply.notes] }, holds: notes.length > 0, found: notes, sources: [sourceOf(found.from, found.only, found.amount ?? asked)] };
  }
  const { relative: _relative, ...open } = draft; void _relative;
  const say = (text: string, options: Draft['options'], notes: readonly string[], extra: Partial<CopilotReply> = {}): SourceAnswer => {
    // With no balance to pick, what can still change is how much.
    const asked = question(before, m, text, options.map(option => option.label), { ...open, options, ...options.length ? {} : { amountFill: draft.intent.kind === 'ACTION', expected: [...new Set<DraftField>(['amount', ...open.expected ?? []])] }, ...intent.amount?.kind === 'SHARE' && draft.relative ? { relative: draft.relative } : {} }, notes, { ...extra, recall: ASKED_SOURCE });
    // What was found of their balances is said to the person alone.
    return { ...asked, holds: true, found: notes, sources: [], next: { ...asked.next, ...asked.next.draft ? { draft: { ...asked.next.draft, line: ASKED_SOURCE } } : {}, transcript: asked.next.transcript.map((entry, at, all) => at === all.length - 1 ? { ...entry, text: COPILOT_TRANSCRIPT.asked + ASKED_SOURCE } : entry) } };
  };
  if (gather.length) return { ...say(intent.goal === 'CONVERT' ? copy.gatherTo : copy.gather, gather.slice(0, COPILOT_LIMITS.maxOptions).map(item => ({ label: place(item), fill: { kind: 'ACTION' as const, patch: patchOf(item) } })), []), sources: gather.map(item => sourceOf(item, false, asked)) };
  if (!found) return null;
  const held = (item: FundingSource, units = item.source.least) => `${shownAmount(units.toString(), item.source.asset.decimals, language)} ${place(item)}`;
  switch (found.kind) {
    case 'CHOICES': return { ...say(copy.which, found.from.slice(0, COPILOT_LIMITS.maxOptions).map(item => ({ label: place(item), fill: { kind: 'ACTION' as const, patch: patchOf(item) } })), []), sources: found.from.map(item => sourceOf(item, false, asked)) };
    case 'DISTRIBUTED': return say(copy.several, [], found.from.map(item => held(item)), { funding: found.need });
    case 'ELSEWHERE': return say(copy.elsewhere, [], found.from.map(item => `${place(item)} · ${shortAddress((report as Extract<PortfolioReadResult, { ok: true }>).report.snapshot.wallets[item.source.wallet]!.address)}`));
    case 'SHORT': return say(copy.short, [], found.best ? [`${copy.available}: ${held(found.best, mostOf(intent, found.best))}`] : []);
    case 'UNKNOWN': return { reply: { kind: 'CLARIFICATION', text: draft.question!, options: draft.shown ?? [], notes: [copy.unread] }, next: state, holds: false, found: [], sources: [] };
  }
}
/** A request that is one proposal of one step, with a plan that pays it from several balances in its place: published once, before anyone saw the first (`proposeHoldingSequence`). */
export function proposeFunding(result: AgentTurnResult, env: CopilotEnvironment, plan: FundingPlan): AgentTurnResult | null {
  const { next } = result, language = next.language, c = intelligenceCopy(language), copy = SOURCE_COPY[language], given = result.reply.command, base = env.workflow.revision;
  const command = (plan.steps.length === 1 ? { ...plan.steps[0]!, baseRevision: base } : { type: 'ADD_SEQUENCE', steps: plan.steps, source: 'CHAT', baseRevision: base, exactLast: true }) as Command, steps = changedSteps(env, command);
  if (!given || !commandIsValid(command) || steps.length !== plan.steps.length || fundedPlan(env, command)) return null;
  // Each amount FloFi worked out says what a wallet holds, so no model is told one. What the person asked for is theirs.
  const amountIn = (step: Command) => String((step as { input?: { amount?: unknown } }).input?.amount ?? (step as { amount?: unknown }).amount ?? ''), own = amountIn(given), figures = plan.legs.map(leg => amountIn(leg.command)).filter(amount => amount !== own);
  const state = figures.reduce<CopilotConversation>((at, amount) => withDerived(at, env, amount), { ...next, referents: next.referents.filter(item => item.command !== given), transcript: next.transcript.slice(0, -1) });
  // That the wallet of one network signs is said of one step alone: here the signatures are counted.
  const walletNote = new Set(Object.values(COPILOT_NETWORK_LABEL).map(name => copilotCopy(language).catalogFundsNote(name)));
  const text = [c.goalIntro(steps.length), ...steps.map((step, index) => c.goalStep(index + 1, stepSummary(step, language)))].join(' ');
  const selected = sealed(propose(state, env, command, steps.map(step => stepSummary(step, 'EN')).join(' then '), text, [...result.reply.notes.filter(note => !walletNote.has(note)), ...fundingNotes(plan, language, copy)], copilotCopy(language).subject.request), env);
  return selected.reply.command === command ? { ...result, ...selected, reply: { ...selected.reply, ...keptForSurface(result.reply), ...costsOf(plan.ways, plan.fees, plan), shown: shownOf(plan) } } : null;
}
/** Whether a step of the plan would take the smaller of its amount and one delivery: none of a funding plan does. */
const fundedPlan = (env: CopilotEnvironment, command: Command): boolean => { const { workflow } = previewOf(env, command); return command.type === 'ADD_SEQUENCE' && workflowSequence(workflow, candidate => lintWorkflow(candidate, env.context))?.steps.every(step => step.fundedBy === null) !== true; };
/** Where the money comes from, what arrives, what the routes keep and how many times the wallet is asked. A label and its value each. */
function fundingNotes(plan: FundingPlan, language: 'EN' | 'PT', copy: (typeof SOURCE_COPY)['EN' | 'PT']): readonly string[] {
  const said = ({ units, symbol, decimals }: Pick<FundingAmount, 'units' | 'symbol' | 'decimals'>) => `${shownAmount(units.toString(), decimals, language)} ${symbol}`, from = [...plan.direct ? [plan.direct] : [], ...plan.legs.map(leg => leg.from)];
  const seconds = routeSeconds(plan.legs);
  const reason = plan.tradeoff === 'FASTER' ? language === 'PT' ? 'O custo estimado é maior, mas a ponte é mais rápida.' : 'The estimated cost is higher, but the bridge is faster.'
    : plan.tradeoff === 'FEWER' ? language === 'PT' ? 'O custo estimado é maior, mas o mínimo de assinaturas é menor.' : 'The estimated cost is higher, but the minimum signature count is lower.' : null;
  const brings = plan.gathered ? null : plan.legs.reduce((sum, leg) => ({ expected: sum.expected + leg.expected.units, minimum: sum.minimum + leg.minimum }), { expected: 0n, minimum: 0n }), to = plan.legs[0]!.expected;
  return [`${copy.from}: ${from.map(item => `${said(item)} · ${item.network}`).join(' + ')}`, ...brings ? [`${copy.arrives}: ≈ ${said({ ...to, units: brings.expected })} · ${to.network} (${copy.least} ${shownAmount(brings.minimum.toString(), to.decimals, language)})`] : [],
    ...costNotes(plan, language), ...seconds ? [language === 'PT' ? `Tempo nas pontes: ≈ ${seconds} s` : `Bridge time: ≈ ${seconds} s`] : [], copy.signatures(askedAtLeast(plan.ways)), ...reason ? [reason] : []];
}
/** What the routes keep and what the network fees are about. */
const routeLine = ({ cost }: Pick<FundingPlan, 'cost'>, language: 'EN' | 'PT'): readonly string[] => cost ? [`${SOURCE_COPY[language].routes}: ≈ ${shownAmount(cost.units.toString(), cost.decimals, language)} ${cost.symbol}`] : [];
const costNotes = (plan: FundingPlan, language: 'EN' | 'PT'): readonly string[] => [...routeLine(plan, language), ...feeNotes(plan.ways, plan.fees, language)];
/** The estimate to answer with later. None when a part of it is unknown: the simulation has it. */
const costsOf = (ways: readonly FeeWay[], fees: readonly FeeLine[], plan: Pick<FundingPlan, 'cost'> = { cost: null }): { readonly costs?: PlanCosts } => totalOf(fees) === null ? {}
  : { costs: { EN: [...routeLine(plan, 'EN'), ...feeLines(ways, fees, 'EN')], PT: [...routeLine(plan, 'PT'), ...feeLines(ways, fees, 'PT')] } };
/** What the surface still has to know of the proposal another one takes the place of. */
const keptForSurface = ({ offer, placement, again }: CopilotReply): Partial<CopilotReply> => ({ ...offer ? { offer } : {}, ...placement ? { placement } : {}, ...again ? { again } : {} });
/**
 * BUILD-FLOFI-UFA-005: what the network fees are about, what pays them, the whole cost when every part of it is known, and what keeps a step from paying its own. An estimate is always marked as one, a
 * cost nobody knows is left to the simulation, and nothing is said to be free.
 */
function feeNotes(ways: readonly FeeWay[], fees: readonly FeeLine[], language: 'EN' | 'PT', alone = false): readonly string[] { return [...feeLines(ways, fees, language, alone), ...feeWarnings(ways, language)]; }
/** Of those, what may keep a step from running. */
function feeWarnings(ways: readonly FeeWay[], language: 'EN' | 'PT'): readonly string[] {
  const copy = SOURCE_COPY[language], coins = (list: readonly FeeWay[]) => [...new Set(list.map(way => `${way.coin} · ${way.network}`))].join(', ');
  const lacks = ways.filter(way => way.kind === 'NONE'), unsure = ways.filter(way => way.kind === 'UNKNOWN' && way.empty), few = ways.filter(way => way.kind === 'NATIVE' && !way.sure), unread = ways.filter(way => way.kind === 'UNKNOWN' && !way.empty);
  return [...new Set(ways.flatMap(way => way.kind === 'TOKEN' && way.keep !== null && way.depends ? [copy.depends(`${way.symbol} · ${way.network}`, way.coin)] : [])),
    ...lacks.length ? [copy.noGas(coins(lacks))] : [], ...unsure.length ? [copy.noCoin(coins(unsure))] : [], ...few.length ? [copy.mayLack(coins(few))] : [], ...unread.length ? [copy.unreadFee(coins(unread))] : []];
}
/** Of those, only what is about the cost. One step whose coin is there says nothing when its fee is not known: the simulation always has it. */
function feeLines(ways: readonly FeeWay[], fees: readonly FeeLine[], language: 'EN' | 'PT', alone = false): readonly string[] {
  const copy = SOURCE_COPY[language], network = fees.filter(line => line.kind === 'NETWORK'), cost = totalOf(network), total = totalOf(fees), paid = [...new Set(network.flatMap(line => line.paid ? [`${line.paid.symbol} · ${line.paid.network}`] : []))].join(', ');
  const trades = ways.filter(way => way.kind === 'TOKEN' && way.keep === null), silent = trades.length === ways.length || alone && ways.every(way => way.kind === 'NATIVE' && way.sure);
  return [...cost !== null && network.length ? [copy.networkCost(formatUsdMillionths(cost, language), paid)] : silent ? [] : [copy.networkFees], ...new Set(trades.map(way => copy.inTrade(way.network, way.coin))), ...fees.length > network.length && total !== null ? [`${copy.total}: ${formatUsdMillionths(total, language)}`] : []];
}
/** A proposal of one step that its balance covers, with what its network fee is about and what pays it. */
export const withStepFee = (result: AgentTurnResult, way: FeeWay | null, /** BUILD-FLOFI-UFA-008: say how many times the wallet is asked too, as a plan does. */ signatures = false): AgentTurnResult => { const notes = way && result.reply.kind === 'PROPOSAL' ? [...feeNotes([way], networkLines([way]), result.next.language, true), ...signatures ? [SOURCE_COPY[result.next.language].signatures(askedAtLeast([way]))] : []] : [];
  return way && notes.length ? { ...result, reply: { ...result.reply, notes: [...result.reply.notes, ...notes], ...costsOf([way], networkLines([way])) } } : result; };
/** A request whose amount holds the fees too, as the step for what is left of it. It was asked as a limit, so the amount it becomes is said beside it. Null: it is not this request any more. */
export function proposeWithin(result: AgentTurnResult, env: CopilotEnvironment, within: InclusiveSpend): AgentTurnResult | null {
  const { next } = result, { language } = next, copy = SOURCE_COPY[language], given = result.reply.command, command = { ...within.command, baseRevision: env.workflow.revision } as Command, [step] = changedSteps(env, command), left = commandAmount(command);
  if (!given || !step || left === null || !commandIsValid(command)) return null;
  const said = (units: bigint) => `${shownAmount(units.toString(), within.limit.decimals, language)} ${within.limit.symbol}`, notes = [...result.reply.notes.filter(note => note !== copy.feesApart), copy.feesInside(said(within.most), said(within.limit.units))];
  // What is left depends on what the wallet pays its fees with, and on the balance itself when the limit was a share of it: no model is told it.
  const state = withDerived({ ...next, referents: next.referents.filter(item => item.command !== given), transcript: next.transcript.slice(0, -1) }, env, left), { subject } = copilotCopy(language);
  const made = sealed(propose(state, env, command, stepSummary(step, 'EN'), copilotCopy(language).interpreted(stepSummary(step, language)), notes, subject.request), env);
  if (made.reply.command !== command) return null;
  const one: AgentTurnResult = { ...result, ...made, reply: { ...made.reply, ...keptForSurface(result.reply) } }, out = within.plan ? proposeFunding(one, env, within.plan) : withStepFee(one, within.way);
  return out && { ...out, reply: { ...out.reply, limit: { units: within.limit.units.toString(), most: within.most.toString() } }, next: { ...out.next, referents: out.next.referents.map((item, at) => at === 0 ? { ...item, limit: true as const } : item) } };
}
/** What the history has of it: that a wallet is short of a coin is a balance, and no model is told one. */
const UNPAID_TOLD = 'This request was not proposed. FloFi showed the person why.';
/** The balances have it, and a step of it cannot pay its network: said with the coin that is missing, and the proposal that could not run is not made. */
export function refuseUnpaid(result: AgentTurnResult, env: CopilotEnvironment, { from, blocked }: Extract<FundingOutcome, { kind: 'NO_GAS' }>): AgentTurnResult {
  const copy = SOURCE_COPY[result.next.language]; return refuseFunding(result, env, from, { text: copy.blocked, said: UNPAID_TOLD, notes: [copy.noGas(blocked.map(item => `${item.symbol} · ${item.network}`).join(', '))] });
}
/**
 * BUILD-FLOFI-PRODUCT-RELIABILITY-004 (P03): the Kamino Lend deposit or repayment has no one account it is proven to enter, so no money is brought for it. With several, which one is the person's to say, with what is in each:
 * the answer makes the same request with that account named. What they hold is for them alone, so the history keeps that FloFi asked.
 */
export function refuseAccount(result: AgentTurnResult, env: CopilotEnvironment, { why }: Extract<FundingOutcome, { kind: 'ACCOUNT' }>, holds: (account: string) => readonly string[]): AgentTurnResult {
  const { next } = result, language = next.language === 'PT' ? 'PT' : 'EN', command = result.reply.command, amount = command && commandAmount(command), spend = command && fundingSpend(command, env.context);
  if (why.kind !== 'SEVERAL' || !spend?.kamino || !amount) return refuseFunding(result, env, [], { text: kaminoRefusalText(language, why), said: UNPAID_TOLD, notes: [] });
  const { market } = spend.kamino, repays = spend.goal === 'REPAY', action: CopilotAction = { type: repays ? 'REPAY' : 'SUPPLY', protocol: 'KAMINO_LEND', network: 'SOLANA', asset: spend.symbol, amount, beneficiary: null };
  const carried: Extras = { typed: { steps: [{ ...result.reply.routeProfile ? { routeProfile: result.reply.routeProfile } : {}, ...result.reply.feesIncluded ? { feesIncluded: true as const } : {} }] }, carried: ['asset', 'network', 'protocol', 'amount'] }, place = { protocol: 'kamino-lend' as const, marketId: market, ...spend.debt?.full ? { mode: 'FULL' as const } : {} };
  const options = why.accounts.slice(0, COPILOT_LIMITS.maxOptions).map(account => { const inside = holds(account); return { label: `${language === 'PT' ? 'Conta' : 'Account'} …${account.slice(-4)} · ${inside.length ? inside.join(', ') : language === 'PT' ? 'vazia' : 'empty'}`,
    fill: { kind: 'EXTRAS' as const, extras: { ...carried, lending: { 0: { ...place, position: account } } } } }; });
  const state = { ...next, recipientOffer: null, referents: next.referents.filter(item => item.command !== command), transcript: next.transcript.slice(0, -1) };
  const draft: Draft = { intent: { version: '2', language, kind: 'ACTION', action, reuse: null } as CopilotIntentV2, options, amountFill: false, snapshot: snapshotOf(env),
    // No account is in the request until one is chosen: whatever they change of it meanwhile, it is asked again.
    extras: { ...carried, lending: { 0: place } } };
  return askedAs({ ...result, ...question(state, copilotCopy(language), language === 'PT' ? `Qual conta da Kamino Lend recebe o ${repays ? 'pagamento' : 'depósito'}?` : `Which Kamino Lend account receives the ${repays ? 'repayment' : 'deposit'}?`, options.map(option => option.label), draft, [], { recall: ASKED_POSITION }) }, ASKED_POSITION);
}
/** The repayment would be refused: it is more than the debt there, or all of one FloFi repays only in part. Said with the debt, before any money is brought for it. */
export function refuseOver(result: AgentTurnResult, env: CopilotEnvironment, owed: FundingAmount, partial: boolean): AgentTurnResult {
  const { language } = result.next; return refuseFunding(result, env, [], { text: overText('REPAY', `${shownAmount(owed.units.toString(), owed.decimals, language)} ${owed.symbol}`, owed.network, partial, language), said: UNPAID_TOLD, notes: [] });
}
/** The amount was a limit and the fees leave nothing that fits in it. The whole amount is not proposed in its place: it would take more than they allowed. */
export const refuseLimit = (result: AgentTurnResult, env: CopilotEnvironment): AgentTurnResult => refuseFunding(result, env, [], { text: SOURCE_COPY[result.next.language].noFit, said: UNPAID_TOLD, notes: [] });
/** The balances do not have what the limit allows to spend: said with what there is, and the proposal that could not run is not made. */
export const refuseShort = (result: AgentTurnResult, env: CopilotEnvironment, from: readonly FundingAmount[]): AgentTurnResult => refuseFunding(result, env, from, { text: SOURCE_COPY[result.next.language].empty, said: UNPAID_TOLD, notes: [] });
/** The proposal as it was asked, with what is known of the balance it leaves from when no plan completes it: how much there is, or that it was not read. */
export function unfunded(result: AgentTurnResult, from: readonly FundingAmount[] | null): AgentTurnResult {
  const { language } = result.next, copy = SOURCE_COPY[language], note = from === null ? copy.unread : from.length ? `${copy.available}: ${from.map(item => `${shownAmount(item.units.toString(), item.decimals, language)} ${item.symbol} · ${item.network}`).join(' + ')}` : copy.empty;
  const bridge = result.reply.command?.type === 'ADD_UNIVERSAL_BRIDGE';
  const notes = bridge && from === null ? [language === 'PT' ? 'Saldo de origem indisponível.' : 'Source balance unavailable.']
    : bridge && from?.length ? [note, copy.empty] : [note];
  return { ...result, reply: { ...result.reply, notes: [...result.reply.notes, ...notes] } };
}
/** The balances have it together and nothing brings them there now: said, and the proposal that could not run is not made. */
export function refuseFunding(result: AgentTurnResult, env: CopilotEnvironment, from: readonly FundingAmount[], why?: { readonly text: string; readonly said: string; readonly notes: readonly string[] }): AgentTurnResult {
  const { next } = result, language = next.language, copy = SOURCE_COPY[language], state = { ...next, recipientOffer: null, referents: next.referents.filter(item => item.command !== result.reply.command), transcript: next.transcript.slice(0, -1) };
  return { ...result, ...sealed(terminal(state, reply('ANSWER', why?.text ?? copy.noRoute, { ...why ? { recall: why.said } : {}, notes: [...why?.notes ?? [], ...from.map(item => `${shownAmount(item.units.toString(), item.decimals, language)} ${item.symbol} · ${item.network}`)] }), why?.said ?? SOURCE_COPY.EN.noRoute), env) };
}
/** What the history has of an answer that came from a balance. */
const ASKED_SOURCE = 'which balance to use, or another amount';
/** BUILD-FLOFI-PRODUCT-FIX-010 (P11): the token FloFi's open question is about to spend, while that question is only on which network. Null for any other question, and for one of several steps. */
export function awaitingNetwork(state: CopilotConversation): { readonly asset: string } | null {
  const draft = state.draft, expected = draft?.expected ?? [];
  if (!draft?.question || draft.intent.kind !== 'ACTION' || expected.length !== 1 || expected[0] !== 'network' && expected[0] !== 'sourceNetwork' || draft.extras?.planned || draft.extras?.target) return null;
  const { action } = draft.intent, asset = action.type === 'SWAP' ? action.inputAsset : action.type === 'BRIDGE' || action.type === 'TRANSFER' || action.type === 'SUPPLY' ? action.asset : null;
  return asset && asset !== 'OTHER' ? { asset } : null;
}
/** Complete only the engine's grounded wallet amount slot. Never add a fictitious user turn, or give balance data
 * to the model for clarification. The resulting exact-input proposal takes the normal simulation and review path. */
export function resolveWalletShare(state: CopilotConversation, env: CopilotEnvironment, portfolio: import('./wallet-portfolio').WalletPortfolio,
  telegramSource?: import('./defi-positions').PositionWallet): Result | null {
  const request = awaitingAmount(state), draft = state.draft;
  const telegram = env.surface === 'TELEGRAM' && env.telegramPortfolio && telegramSource;
  if (!draft || !request?.relative || (!telegram && (env.surface ?? 'WEB') !== 'WEB') || activeNetworkScope() !== 'PUBLIC_MAINNET'
    || contextChange(draft.snapshot, snapshotOf(env))) return null;
  const source = amountSource(request);
  if (!source || workflowTouches(env.workflow, source)) return null;
  const evm = source.ecosystem === 'evm', signer = telegram
    ? telegram.namespace === (evm ? 'eip155' : 'solana') ? telegram.address : null
    : evm ? env.wallet : env.verified?.solanaOwner;
  const accounts = portfolio.accounts.filter(account => account.ecosystem === source.ecosystem);
  if (!signer || accounts.length !== 1 || (evm ? accounts[0]!.address.toLowerCase() !== signer.toLowerCase() : accounts[0]!.address !== signer)) return null;
  const read = amountBalance(portfolio, source);
  if (read.kind !== 'READY' || !read.observedAt) return null;
  const age = (env.now ?? Date.now()) - Date.parse(read.observedAt);
  if (!Number.isFinite(age) || age < -30_000 || age > 60_000) return null;
  // A first Solana lending deposit may create accounts whose rent the 0.01 SOL reserve was not sized for: native "all" stays the person's choice.
  if (request.action === 'SUPPLY' && source.native && source.ecosystem === 'solana' && request.relative.kind === 'ALL') return shareRefused(state, request, source, 'NO_RESERVE', read.units);
  const feeOnTop = feeOnTopFor(request, source.chain);
  // What the other steps of the same request already take from this balance is not there for this one: "the rest" is what they leave.
  const step = draft.amountStep, committed = step === undefined || draft.intent.kind !== 'COMPOSITION' ? 0n : spentElsewhere(draft.intent.actions, step, draft.extras?.capFunded ?? [], source);
  const rest = request.relative.kind === 'ALL' || request.relative.kind === 'PERCENT' && request.relative.keep !== undefined, held = rest ? read.units > committed ? read.units - committed : 0n : read.units;
  const share = relativeShortcut(held, source, request.relative, { feeOnTop });
  const over = committed > 0n && (!share.amount || !rest && !relativeShortcut(read.units - committed > 0n ? read.units - committed : 0n, source, { kind: 'ALL' }, { feeOnTop }).amount
    || !rest && share.units > relativeShortcut(read.units > committed ? read.units - committed : 0n, source, { kind: 'ALL' }, { feeOnTop }).units);
  if (over) { const { relative: _over, ...open } = draft; void _over;
    return { reply: reply('CLARIFICATION', `${STEP_COPY[state.language].over(source.symbol)} ${request.question}`, { options: [] }), next: { ...state, draft: open } }; }
  if (!share.amount) return shareRefused(state, request, source, share.shortfall ?? 'UNREPRESENTABLE', read.units);
  const intent = step === undefined ? patchIntent(draft.intent, { amount: share.amount }) : withStepAmount(draft.intent, step, share.amount);
  const pt = state.language === 'PT', relative = request.relative;
  const portion = relative.kind === 'ALL' ? (pt ? 'Saldo disponível' : 'Available balance') : relative.kind === 'FRACTION'
    ? `${relative.numerator}/${relative.denominator}` : relative.keep !== undefined
      ? `${pt ? 'Saldo disponível' : 'Available balance'} − ${shortcutFigure(BigInt(relative.keep), source.decimals, source.symbol, pt ? 'PT' : 'EN', false)}` : `${pt ? relative.percent.replace('.', ',') : relative.percent}%`;
  const format = (units: bigint) => shortcutFigure(units, source.decimals, source.symbol, pt ? 'PT' : 'EN', false);
  const reserve = source.native ? NATIVE_FEE_RESERVE[source.chain] : null;
  const note = [portion, format(share.units), COPILOT_NETWORK_LABEL[request.network], ...reserve
    ? [pt ? `Reserva para taxas de rede de ${format(reserve)}` : `${format(reserve)} reserved for network costs`] : [],
    ...feeOnTop && relative.kind === 'ALL' ? [pt ? 'Espaço para a taxa da FloFi' : 'Room left for the FloFi fee'] : []].join(' · ');
  const extras: Extras = step === undefined ? { ...draft.extras, carried: [...draft.extras?.carried ?? [], 'amount'] }
    : { ...draft.extras, computed: [...draft.extras?.computed ?? [], step], noted: [draft.extras?.noted, note].filter(Boolean).join(' · ') };
  const result = sealed(tallied(resolveIntent(intent, { ...env.agent ? withDerived(state, env, share.amount) : state, clarifications: 0, transcript: withoutQuestion(state) }, env, null, extras), env), env);
  // A request of several says it with its proposal, after whatever is still open of the other steps.
  return result.reply.command && step === undefined ? { ...result, reply: { ...result.reply, notes: [note, ...result.reply.notes] } } : result;
}
/**
 * BUILD-FLOFI-WORKFLOW-STATE-ISOLATION-001: "half" was answered with the same bare question whenever that half could not be used, so a person who answered it
 * was asked it again for ever. The question now comes with what stopped it: what the wallet holds and what FloFi keeps back, or that nothing was read. The
 * share is neither shrunk nor dropped, no amount is proposed in its place, and the balance stays on this device (`recall` is the question alone).
 */
const SHARE_COPY = {
  EN: { all: 'The whole balance', zero: (asset: string, network: string) => `This wallet has no ${asset} available on ${network}.`,
    reserve: (held: string, network: string, part: string, reserve: string) => `This wallet has ${held} on ${network}. ${part} would not leave the ${reserve} FloFi keeps back for network fees.`,
    fee: (held: string, network: string, part: string) => `This wallet has ${held} on ${network}. ${part} would not leave room for the FloFi fee.`,
    unset: (asset: string, network: string) => `FloFi does not work out that part of the ${asset} balance on ${network}.`, small: (asset: string) => `That part of the ${asset} balance is too small to be an amount.`,
    WALLET: 'Connect the wallet that holds it, and FloFi works that part out.', PLAN: 'Another step of this workflow already moves this balance, so FloFi cannot work that part out.',
    UNREAD: 'FloFi could not read your balance right now, so it did not work that part out. Say it again to retry, or write an amount.' },
  PT: { all: 'O saldo inteiro', zero: (asset: string, network: string) => `Esta carteira não tem ${asset} disponível na ${network}.`,
    reserve: (held: string, network: string, part: string, reserve: string) => `Esta carteira tem ${held} na ${network}. ${part} não deixaria os ${reserve} que a FloFi reserva para as taxas de rede.`,
    fee: (held: string, network: string, part: string) => `Esta carteira tem ${held} na ${network}. ${part} não deixaria espaço para a taxa da FloFi.`,
    unset: (asset: string, network: string) => `A FloFi não calcula essa parte do saldo de ${asset} na ${network}.`, small: (asset: string) => `Essa parte do saldo de ${asset} é pequena demais para virar uma quantia.`,
    WALLET: 'Conecte a carteira que tem esse saldo e a FloFi calcula essa parte.', PLAN: 'Outro passo deste fluxo já movimenta esse saldo, então a FloFi não consegue calcular essa parte.',
    UNREAD: 'A FloFi não conseguiu ler seu saldo agora, então não calculou essa parte. Repita para tentar de novo ou escreva uma quantia.' },
} as const;
function shareRefused(state: CopilotConversation, request: AwaitingAmount, source: NonNullable<ReturnType<typeof amountSource>>, why: RelativeShortfall, held: bigint): Result {
  const language = state.language === 'PT' ? 'PT' : 'EN', c = SHARE_COPY[language], network = COPILOT_NETWORK_LABEL[request.network], relative = request.relative!;
  const figure = (units: bigint) => shortcutFigure(units, source.decimals, source.symbol, language, false);
  const part = relative.kind === 'ALL' || relative.kind === 'PERCENT' && relative.keep !== undefined ? c.all : relative.kind === 'FRACTION' ? `${relative.numerator}/${relative.denominator}`
    : `${language === 'PT' ? relative.percent.replace('.', ',') : relative.percent}%`;
  const text = why === 'ZERO' ? c.zero(source.symbol, network) : why === 'RESERVE' ? c.reserve(figure(held), network, part, figure(NATIVE_FEE_RESERVE[source.chain] ?? 0n))
    : why === 'FEE' ? c.fee(figure(held), network, part) : why === 'NO_RESERVE' ? c.unset(source.symbol, network) : c.small(source.symbol);
  return { reply: reply('CLARIFICATION', `${text} ${request.question}`, { options: [], recall: request.question }), next: state };
}
/** The open question again, with why the share the person named was not worked out from a balance: no wallet, a step that already moves it, or a read that did not answer. */
export function shareUnread<T extends { readonly reply: CopilotReply; readonly next: CopilotConversation }>(result: T, why: 'WALLET' | 'PLAN' | 'UNREAD'): T {
  return { ...result, reply: { ...result.reply, text: `${SHARE_COPY[result.next.language === 'PT' ? 'PT' : 'EN'][why]} ${result.reply.text}`, recall: result.reply.recall ?? result.reply.text } };
}
const withoutQuestion = (state: CopilotConversation) => state.transcript.at(-1)?.role === 'assistant' ? state.transcript.slice(0, -1) : state.transcript;
export const STEP_COPY = {
  EN: { second: 'The second quote is indicative. After settlement, simulation uses the amount received up to the cap shown.',
    over: (asset: string) => `The other steps of this request leave less ${asset} than that share.`, part: (step: number, share: string, earlier: number) => `Step ${step} uses ${share} of what step ${earlier} delivers.`,
    indicative: 'Quoted amounts are indicative. Each later step uses what actually arrives, up to the limit shown.' },
  PT: { second: 'A segunda cotação é indicativa. Após a liquidação, a simulação usa o valor recebido até o limite mostrado.',
    over: (asset: string) => `Os outros passos deste pedido deixam menos ${asset} do que essa parte.`, part: (step: number, share: string, earlier: number) => `O passo ${step} usa ${share} do que o passo ${earlier} entrega.`,
    indicative: 'Os valores cotados são indicativos. Cada passo seguinte usa o que realmente chegar, até o limite mostrado.' },
} as const;
/** The request with the amount of one of its steps. */
const withStepAmount = (intent: CopilotIntentV2, at: number, amount: string): CopilotIntentV2 => intent.kind !== 'COMPOSITION' ? intent
  : { ...intent, actions: intent.actions.map((action, index) => index === at && action.type !== 'LIQUIDITY' ? { ...action, amount } as CopilotAction : action) };
/** What the other steps of a request take from the same balance of the wallet. A step an earlier one pays for takes nothing from it. */
function spentElsewhere(actions: readonly CopilotAction[], at: number, funded: readonly number[], source: NonNullable<ReturnType<typeof amountSource>>): bigint {
  return actions.reduce((total, action, index) => {
    if (index === at || funded.includes(index) || action.type === 'LIQUIDITY' || action.type === 'BORROW' || action.type === 'WITHDRAW' || action.amount === null) return total;
    const asset = inputAssetOf(action), network = inputNetworkOf(action), spent = asset && network && network !== 'OTHER' ? amountSource({ asset, network: network as CopilotNetworkId }) : null;
    if (!spent || spent.chain !== source.chain || spent.native !== source.native || spent.address?.toLowerCase() !== source.address?.toLowerCase()) return total;
    try { return total + BigInt(parseTokenAmount(action.amount, source.decimals)); } catch { return total; }
  }, 0n);
}
/** The part of an amount a step typed as a share of what it is given, in the token's own units. The whole of it when none was typed; null when it is no such part. */
function partOfDelivery(amount: string, share: AgentStep['share'], decimals: number): string | null {
  if (!share) return amount;
  const relative = walletShare(share, decimals);
  if (!relative) return null;
  try { const units = BigInt(parseTokenAmount(amount, decimals)), part = relative.kind === 'ALL' ? units : relativeUnits(units, relative); return part > 0n && part <= units ? formatTokenAmount(part.toString(), decimals) : null; } catch { return null; }
}
/** P03: that share as the run applies it to what really arrives, in whole basis points (rounded down, never up). Null: it takes all, or keeps a fixed amount back. */
function shareOfDelivery(typed: Pick<AgentStep, 'share' | 'ofStep'>): number | null {
  const relative = typed.share && typed.ofStep === true ? walletShare(typed.share, 0) : null;
  const bps = relative && relative.kind !== 'ALL' && !('keep' in relative && relative.keep !== undefined) ? Number(relativeBasisPoints(relative)) : null;
  return validShare(bps) ? bps : null;
}
/**
 * FloFi's open question for the most a step may use of what an earlier step delivers in another token, as the quote that answers it: the earlier step alone, for the
 * wallets that would sign it. A real quote is read by the surface (`resolveStepCap`); nobody has to work that amount out. Null for any other question.
 */
export function stepQuoteAsked(state: CopilotConversation, env: CopilotEnvironment): StepQuote | null {
  const { draft } = state;
  if (!draft?.question || draft.intent.kind !== 'COMPOSITION' || draft.extras?.capStep === undefined || !draft.extras.typed || activeNetworkScope() !== 'PUBLIC_MAINNET' || contextChange(draft.snapshot, snapshotOf(env))) return null;
  return resolveIntent(draft.intent, { ...state, clarifications: 0 }, env, null, { ...draft.extras, quoting: true }).reply.stepQuote ?? null;
}
/** The same request with that step capped by the indicative delivery (or the part of it they asked for). The run still spends only what a reconciled delivery brought, up to it. */
export function resolveStepCap(state: CopilotConversation, env: CopilotEnvironment, expected: string): Result | null {
  const asked = stepQuoteAsked(state, env), draft = state.draft;
  if (!asked || !draft?.extras) return null;
  const amount = partOfDelivery(expected, stepTyped(draft.extras, asked.step).share, asked.decimals);
  if (!amount || !(Number(amount) > 0)) return null;
  const { capStep: _asked, ...rest } = draft.extras; void _asked;
  return sealed(tallied(resolveIntent(withStepAmount(draft.intent, asked.step, amount), { ...env.agent ? withDerived(state, env, amount) : state, clarifications: 0, transcript: withoutQuestion(state) }, env, null,
    { ...rest, capFunded: [...rest.capFunded ?? [], asked.step], computed: [...rest.computed ?? [], asked.step] }), env), env);
}
/** A draft the person asked for, whose amounts could not be read now: laid out with those left to set, never a question. Null when no draft is open. */
export function draftAsStands(state: CopilotConversation, env: CopilotEnvironment): Result | null {
  const { draft } = state, { intent } = draft ?? {};
  if (!draft?.question || !draft.extras?.typed || draft.extras.draftNow || intent?.kind !== 'ACTION' && intent?.kind !== 'COMPOSITION' || !intent.draft || contextChange(draft.snapshot, snapshotOf(env))) return null;
  const { capStep: _asked, ...rest } = draft.extras; void _asked;
  return sealed(tallied(resolveIntent(intent, { ...state, clarifications: 0, transcript: withoutQuestion(state) }, env, null, { ...rest, draftNow: true }), env), env);
}

/** A reply that is only a number answers Flofi's amount question, when it has exactly one reading. */
const BARE_AMOUNT = /^\s*(\d+(?:[.,]\d+)*)\s*(usdc|usdg|weth|eth|sol|usdt|devusdc)?\s*[.!]?\s*$/i;
function bareAmount(text: string): string | null {
  const match = BARE_AMOUNT.exec(text);
  const readings = match ? amountReadings(match[1]!) : [];
  return readings.length === 1 && /^(0|[1-9][0-9]*)(\.[0-9]+)?$/.test(readings[0]!) && readings[0]!.length <= COPILOT_LIMITS.maxValueLength ? readings[0]! : null;
}
/** The asset unit written after a bare amount ("1 USDC" → USDC), or null when none is written. */
const amountUnit = (text: string): string | null => BARE_AMOUNT.exec(text)?.[2]?.toUpperCase() ?? null;
/** The asset an open single action sends (bridge/transfer/lending asset, swap input), or null. */
function sentAssetOf(intent: CopilotIntentV2): string | null {
  if (intent.kind !== 'ACTION') return null;
  const action = intent.action;
  const sent = action.type === 'SWAP' ? action.inputAsset : action.type === 'LIQUIDITY' ? null : action.asset;
  return sent && sent !== 'OTHER' ? sent : null;
}
const displayAsset = (asset: string) => /^[a-z]{2,6}$/.test(asset) ? asset.toUpperCase() : asset;
/** A bare amount that answers Flofi's question for one pool token's maximum becomes that deposit of the request's liquidity step. */
function patchDeposit(intent: CopilotIntentV2, asset: string, maxAmount: string): CopilotIntentV2 {
  const same = (written: string) => written.toUpperCase() === asset.toUpperCase() || (asset === 'devUSDC' && COPILOT_POOLS.ORCA.symbol(written) === 'devUSDC');
  const add = (action: CopilotAction): CopilotAction => action.type !== 'LIQUIDITY' ? action
    : { ...action, deposits: [...action.deposits.filter(d => !same(d.asset)), { asset: asset === 'devUSDC' ? 'DEVUSDC' : asset, maxAmount }] };
  return intent.kind === 'ACTION' ? { ...intent, action: add(intent.action) } : intent.kind === 'COMPOSITION' ? { ...intent, actions: intent.actions.map(add) } : intent;
}
// "yes"/"no" as a whole message. Flofi never applies, signs or guesses from them: yes picks the single deterministic answer to Flofi's own open question.
const YES = /^\s*(?:yes|yeah|yep|yup|sure|ok(?:ay)?|confirm(?:ed)?|go ahead|do it|sim|claro|pode(?: ser)?|isso|confirmo|beleza|manda)\s*[.!]?\s*$/i;
const NO = /^\s*(?:no|nope|nah|cancel|stop|n[ãa]o|cancela(?:r)?|deixa(?: pra l[áa])?)\s*[.!]?\s*$/i;
function yesOrNo(state: CopilotConversation, text: string, env: CopilotEnvironment, m: CopilotCopy): TurnStart | { readonly pick: string } | null {
  const yes = YES.test(text), no = !yes && NO.test(text);
  if (!yes && !no) return null;
  const local = (value: CopilotReply, next: CopilotConversation): TurnStart => ({ kind: 'LOCAL', reply: value, next });
  const draft = state.draft;
  // BUILD-FLOFI-AI-ORCHESTRATION-001: with the agent, a typed yes or no is FloFi's only under a question of its own with one answer to confirm, while that question
  // is the last thing said. Anywhere else it answers what was last said, which the model reads ("no" to "which network?" is not "drop it").
  if (!readersRun(env)) {
    const only = draft && isLatestQuestion(state, draft) && !contextChange(draft.snapshot, snapshotOf(env)) && draft.options.length === 1 && (draft.shown ?? []).length <= 1 && !draft.amountFill ? draft.options[0]! : null;
    if (!only) return null;
    return yes ? { pick: only.label } : local(reply('ANSWER', m.noDropped), droppedDraft(state, text, m.noDropped));
  }
  if (draft) {
    if (no) return local(reply('ANSWER', m.noDropped), closeSegment(state));
    // The question was about a workflow that is not the one on screen any more: said below, never asked again.
    if (contextChange(draft.snapshot, snapshotOf(env))) return null;
    const shown = draft.shown ?? draft.options.map(option => option.label);
    if (draft.options.length === 1 && shown.length === 1 && !draft.amountFill) return { pick: draft.options[0]!.label };
    return local(reply('CLARIFICATION', shown.length ? m.yesWhich : draft.question ?? m.yesWhich, { options: shown }), state);
  }
  // The model asked its own question: it reads the answer in context.
  if (state.clarifications > 0) return null;
  // BUILD-FLOFI-AGENTIC-INTELLIGENCE-001: with no question or proposal of FloFi's open, a bare yes or no answers what the agent last said.
  if (env.agent && !env.pending) return null;
  return local(reply('ANSWER', yes ? env.pending ? m.yesPending : m.yesNothingOpen : env.pending ? m.noPending : m.noDropped), closeSegment(state));
}
/**
 * BUILD-FLOFI-AI-ORCHESTRATION-001: whether FloFi's phrase readers read this message. They always do without the agent, and with it only for an action (a button,
 * an exact option or command: `structured`). A sentence the person typed is the model's, before and after it answers.
 */
const readersRun = (env: Pick<CopilotEnvironment, 'agent' | 'structured'>): boolean => env.agent !== true || env.structured === true;
/** A value on its own (a figure, a percentage, yes or no): it can only answer the question FloFi has open. The shape of the message, never its meaning. */
const BARE_VALUE = /^(?:us\$|r\$|\$|€)?\s*\d[\d.,]*\s*(?:%|\p{L}{1,10})?$/iu;
export const bareReply = (text: string): boolean => BARE_VALUE.test(text.trim().replace(/[.!]+$/, '')) || YES.test(text) || NO.test(text);
/** The open request ends and the conversation goes on: the exchange that ended it stays in the history a model reads. */
const droppedDraft = (state: CopilotConversation, text: string, said: string): CopilotConversation => ({ ...closeSegment(state), marketOrder: null,
  transcript: bounded([...state.transcript, { ...userEntry(text), agent: true }, { role: 'assistant', text: said }]) });
function patchIntent(intent: CopilotIntentV2, patch: Readonly<Record<string, unknown>>, expected: readonly string[] = []): CopilotIntentV2 {
  if (intent.kind === 'GOAL') return patchGoal(intent, patch, expected);
  if (intent.kind === 'EDIT' || intent.kind === 'REPEAT') return { ...intent, changes: { ...intent.changes, ...patch } };
  if (intent.kind === 'POSITION' && 'network' in patch) return { ...intent, network: patch.network as CopilotNetwork };
  if (intent.kind !== 'ACTION') return intent;
  const action = { ...intent.action } as Record<string, unknown>;
  for (const [key, value] of Object.entries(patch)) if (key in action) action[key] = value;
  return { ...intent, action: action as CopilotAction };
}

/** The clarification budget counts lack of progress. A newly validated value opens the budget for the next missing slot. */
function answeredDraft(state: CopilotConversation, intent: CopilotIntentV2, text: string, line?: string): CopilotConversation {
  const next = withUser(state, text, undefined, line), before = state.draft?.validated ?? [];
  const after = validatedDraftFields(intent, segmentText(next)), slots = filledSlots(state, intent);
  const progress = after.some(field => !before.some(old => old.step === field.step && old.field === field.field && JSON.stringify(old.value) === JSON.stringify(field.value)))
    || slots.progress;
  return { ...next, slots: slots.slots, ...progress ? { clarifications: 0 } : {} };
}
/**
 * BUILD-P1: an answer that fills a slot this request never had (a deposit, a range bound, a range kind, a fee tier) is progress too. The request
 * remembers every slot it has filled (`slots`), so clearing and refilling one is not progress again: the budget reopens at most once per slot.
 */
function filledSlots(state: CopilotConversation, after: CopilotIntentV2): { readonly progress: boolean; readonly slots: readonly string[] } {
  const before = state.draft?.intent ?? null;
  // Only the same request progresses: another operation is not an answer to the open question.
  if (!before || operationsOf(before) !== operationsOf(after)) return { progress: false, slots: state.slots ?? [] };
  const known = new Set([...state.slots ?? [], ...draftSlots(before)]), fresh = draftSlots(after).filter(slot => !known.has(slot));
  return { progress: fresh.length > 0, slots: [...known, ...fresh] };
}
/**
 * BUILD-P1 pool conversational reliability: a short answer to FloFi's open range question ("lower", "1usdc", "±10%", "full range", "150 to 180") is
 * read here, deterministically, and fills only the range of the open liquidity request — never a model call, never another field. A value whose side
 * is not known is held and FloFi asks which side it is; a side whose value is not known is asked for. Anything else returns null (the interpreter).
 */
const RANGE_QUESTION = /^COPILOT_(?:RANGE_|POOL_PRICE_|POOL_READ_|POOL_IDENTITY_)/;
/** FloFi's own questions for the percentage itself: which one, one it could not find in the message, one outside 0.01–90%. */
const PERCENT_QUESTION = /^COPILOT_RANGE_(?:PERCENT_REQUIRED|PERCENT_NOT_FOUND|OUT_OF_RANGE)$/;
function rangeTurn(state: CopilotConversation, draft: Draft, picked: string, env: CopilotEnvironment, m: CopilotCopy): TurnStart | null {
  const intent = draft.intent;
  if (intent.kind !== 'ACTION' || intent.action.type !== 'LIQUIDITY') return null;
  // Only under FloFi's own range questions (or while it holds a range answer): a fee tier, a pool or a model's own question is never read here.
  if (!draft.rangeHold && !RANGE_QUESTION.test(draft.code ?? '')) return null;
  // The pool's unit, also when the interpreter left the network out but the user named it ("on Solana"): FloFi never asks with empty units.
  const action = intent.action, named = action.network === null ? copilotNetworksMentioned(segmentText(state)) : [];
  const units = liquidityUnits(action) ?? (named.length === 1 ? liquidityUnits({ ...action, network: named[0]! }) : null);
  const answer = readRangeAnswer(picked, units);
  if (!answer) return null;
  const percentAsked = PERCENT_QUESTION.test(draft.code ?? '');
  const step = applyRangeAnswer(action, draft.rangeHold ?? null, answer, percentAsked);
  if (!step) return null;
  const patched: CopilotIntentV2 = { ...intent, action: step.action }, next = answeredDraft(state, patched, picked);
  // A bare number that answered FloFi's own percentage question is that percentage (and only then: never a number answering anything else, such
  // as a range or price question that a percentage kind happened to be open under).
  const percentAnswer = answer.kind === 'VALUE' && percentAsked && action.rangeUnit === 'PERCENT' && step.action.rangeUnit === 'PERCENT' ? step.action.upper : null;
  const extras: Extras = { ...draft.extras ?? {}, ...percentAnswer ? { answeredPercent: percentAnswer } : {} };
  const local = (result: Result): TurnStart => ({ kind: 'LOCAL', ...withLearning(tallied(result, env), env, ['CLARIFICATION_ANSWERED']) });
  const keep = { intent: patched, expected: ['range'] as DraftField[], validated: validatedDraftFields(patched, segmentText(next)), options: [], amountFill: false,
    snapshot: snapshotOf(env), ...draft.extras ? { extras: draft.extras } : {} };
  // Without the pool's unit FloFi cannot word its own question: the interpreter answers instead.
  if (!units && step.ask !== null) return null;
  const quote = units?.quote ?? '', base = units?.base ?? '';
  const unit = step.action.rangeUnit === 'TICK' ? 'TICK' as const : 'PRICE' as const;
  if (step.ask === 'SIDE' && step.hold?.value) {
    const both = step.action.lower !== null && step.action.upper !== null && (step.action.rangeUnit === 'PRICE' || step.action.rangeUnit === 'TICK');
    const valueUnit = step.hold.unit ?? (step.hold.value.startsWith('-') ? 'TICK' : unit);
    const text = both ? m.rangeSideReplace(step.hold.value, valueUnit, quote, base) : m.rangeSide(step.hold.value, valueUnit, quote, base);
    return local(question(next, m, text, m.rangeSideOptions, { ...keep, rangeHold: step.hold }, [], { code: 'COPILOT_RANGE_SIDE_REQUIRED' }));
  }
  if (step.ask === 'BOUND' && step.hold?.side)
    return local(question(next, m, m.rangeBoundAsk(step.hold.side, unit, quote, base), [], { ...keep, rangeHold: step.hold }, [], { code: 'COPILOT_RANGE_BOUND_REQUIRED' }));
  return local(resolveIntent(patched, next, env, null, extras));
}

// ── BUILD-FLOFI-UNIFIED-COPILOT-001: conversational aids ─────────────────────────────────────────────────────────────────
/** A turn beside the open request: the draft, its question, the segment and the clarification budget stay exactly as they were. */
const aside = (state: CopilotConversation, text: string, summary: string, patch: Partial<CopilotConversation> = {}): CopilotConversation =>
  ({ ...state, ...patch, transcript: bounded([...state.transcript, userEntry(text), { role: 'assistant', text: summary }]) });
/** FloFi's open question as its line in the history says it. */
export const askedLine = ({ question, line }: { readonly question?: string; readonly line?: string }): string => COPILOT_TRANSCRIPT.asked + (line ?? question ?? '');
/** Whether FloFi's open question is the last thing it said: only then does a bare "yes" answer it. */
const isLatestQuestion = (state: CopilotConversation, draft: Draft): boolean => state.transcript.findLast(entry => entry.role === 'assistant')?.text === askedLine(draft);
/** An answer given while FloFi's question is open reminds the user of it and offers to continue (nothing is cancelled or approved). */
function withDraftReminder(value: CopilotReply, state: CopilotConversation, language: CopilotLanguage): CopilotReply {
  const question = state.draft?.question;
  if (!question) return value;
  const a = ASSIST_COPY[language];
  const justAsked = isLatestQuestion(state, state.draft);
  if (!justAsked) return value;
  return { ...value, notes: [...value.notes, a.stillOpen(question)], options: [...value.options.filter(option => option !== a.resumeOption).slice(0, 3), a.resumeOption] };
}
/**
 * BUILD-FLOFI-AI-ORCHESTRATION-001: the same open question in the language of this answer, when the person changed theirs since: an answer never carries a line of the other one. The history keeps the line as
 * it was asked. A question that would not be asked the same way now stays as it is.
 */
function draftSpoken(state: CopilotConversation, env: CopilotEnvironment, language: CopilotLanguage): CopilotConversation {
  const { draft } = state;
  if (!env.agent || !draft?.question || draft.intent.language === language) return state;
  const again = resolveIntent({ ...draft.intent, language } as CopilotIntentV2, { ...state, language, clarifications: 0 }, env, null, draft.extras ?? {}).next.draft;
  return !again?.question || JSON.stringify(again.expected) !== JSON.stringify(draft.expected) ? state : { ...state, draft: { ...again, snapshot: draft.snapshot, line: draft.line ?? draft.question, ...draft.at === undefined ? {} : { at: draft.at } } };
}
/** FloFi's explanation of a concept (or of the concept in the user's workflow), from its own copy only. */
function conceptReply(env: CopilotEnvironment, language: CopilotLanguage, id: ConceptId, level: ConceptLevel, protocol: ConceptProtocol | null, workflow: boolean):
  { readonly reply: CopilotReply; readonly concept: ConceptState } {
  if (workflow) {
    const view = conceptInWorkflow(id, env.facts.steps, language, step => stepSentence(step, language));
    return { reply: reply('ANSWER', view.text, { notes: view.notes, topic: 'CONCEPT' }), concept: { id, level, protocol } };
  }
  const answer = answerConcept(id, { level, protocol, language, workflowSteps: env.facts.steps });
  return { reply: reply('ANSWER', answer.text, { notes: answer.notes, options: answer.options, topic: 'CONCEPT' }), concept: answer.state };
}
/** FloFi's guide to one of its own screens or settings, with the page to open when the surface can link to it. */
function platformReply(topic: PlatformTopic, language: CopilotLanguage, env: CopilotEnvironment): CopilotReply {
  const answer = platformAnswer(topic, language, env.surface ?? 'WEB', env.agent === true);
  return reply('ANSWER', answer.text, { topic: 'PLATFORM', ...answer.link ? { link: answer.link } : {} });
}
const AUTOMATION_WORD = /(?:^|\s)(?:automac\w*|automation\w*|automatiz\w*|dca|recorrente|recurring|compra recorrente)(?:\s|$)/;
const QUESTIONISH = /\?\s*$|(?:^|\s)(?:o que acontece|what happens|e se|what if|and if|como|how|por que|porque|why|pode|can it|will it|vai|sera que|e quando|when)(?:\s|$)/;
const MANAGE_VERBS: readonly (readonly [CopilotAutomationOperation, RegExp])[] = [
  ['PAUSE', /(?:^|\s)(?:pausa|pausar|pause|suspende|suspender)(?:\s|$)/], ['RESUME', /(?:^|\s)(?:retoma|retomar|resume|reativa|reativar|reactivate|despausa)(?:\s|$)/],
  ['ARCHIVE', /(?:^|\s)(?:exclui|excluir|apaga|apagar|deleta|deletar|delete|remove|remover|cancela|cancelar|arquiva|arquivar|archive)(?:\s|$)/],
  ['LIST', /(?:^|\s)(?:quais|which|what|lista|list|mostra|mostrar|show|ver|see)(?:\s|$)/]];
/**
 * BUILD-FLOFI-UNIFIED-COPILOT-001: the automation this conversation is about. A question about how automations behave is FloFi's own answer; "muda
 * para segunda" re-proposes an automation the owner has not created yet (a saved one is changed only through FloFi's confirmed replacement); a
 * pause/resume/delete/list request opens the owner's own automations for an explicit confirmation. Nothing here changes a saved automation.
 */
function automationTurn(state: CopilotConversation, text: string, env: CopilotEnvironment, language: CopilotLanguage): TurnStart | null {
  // An open automation question is answered by the draft path ("toda segunda às 9h" is that request's schedule, never an earlier proposal's).
  if (state.draft?.intent.kind === 'AUTOMATION') return null;
  const folded = foldText(text), about = Boolean(state.automation) || AUTOMATION_WORD.test(folded);
  if (!about || folded.length > 160 || /0x[0-9a-f]{6}/i.test(text)) return null;
  // The folded text has no punctuation: a trailing "?" is read from the raw message.
  const a = ASSIST_COPY[language], current = state.automation?.input ?? null, question = /\?\s*$/.test(text) || QUESTIONISH.test(folded);
  // A schedule change of the proposal FloFi just showed and the owner has not created: the same proposal, with the new schedule. Only a plain
  // instruction with no other request open: a question ("is 9am ok?") is answered, never applied.
  const patched = current && !state.automation?.created && !state.draft && !question ? rescheduleDraft(current, text) : null;
  if (patched) {
    const value = reply('AUTOMATION_PROPOSAL', a.automationUpdated, { automation: patched });
    return { kind: 'LOCAL', reply: value, next: aside(state, text, COPILOT_TRANSCRIPT.proposed + patched.name, { automation: { input: patched, created: false } }) };
  }
  const manage = (operation: CopilotAutomationOperation): TurnStart => ({ kind: 'LOCAL', reply: withDraftReminder(reply('AUTOMATION_MANAGE', a.manage[operation],
    { manage: { operation, request: text } }), state, language), next: aside(state, text, `Flofi opened the user's saved automations (${operation}).`, { automation: { input: null, created: true } }) });
  const faq = matchAutomationFaq(text);
  // A saved automation's schedule changes only by a confirmed replacement, which the owner's own automation view prepares.
  if (state.automation?.created && faq === 'SCHEDULE_CHANGE' && !question) return manage('RESCHEDULE');
  if (faq === 'WHY_NOT_RUN' && (state.automation?.created || AUTOMATION_WORD.test(folded))) return manage('WHY_NOT_RUN');
  if (question && faq && (faq !== 'SCHEDULE_CHANGE' || !/\d/.test(folded))) return { kind: 'LOCAL', reply: withDraftReminder(reply('ANSWER', automationFaq(faq, language), { topic: 'AUTOMATIONS' }), state, language),
    next: aside(state, text, `Flofi explained how automations behave (${faq}).`) };
  if (!AUTOMATION_WORD.test(folded)) return null;
  const verb = MANAGE_VERBS.find(([operation, pattern]) => pattern.test(folded) && (operation === 'LIST' || !question));
  return verb ? manage(verb[0]) : null;
}
/** "What can you explain?": the catalog's names, with a few of them as options. */
const conceptMenu = (language: CopilotLanguage): { readonly text: string; readonly notes: readonly string[]; readonly options: readonly string[] } => {
  const names = conceptCatalog(language).map(entry => entry.name);
  return { text: ASSIST_COPY[language].conceptMenu(names.slice(0, 8)), notes: [], options: [] };
};
// ── BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: deterministic lending answers ───────────────────────────────────────────────────────────────
const LENDING_READ_CODE = 'COPILOT_LENDING_READ_REQUIRED';
/**
 * The connected Solana mainnet owner the surface reads lending facts for (null: none connected): the surface's own mainnet session owner when it
 * states one (`verified.lendingOwner`; never a Devnet owner), else its Solana owner.
 */
const lendingOwner = (env: CopilotEnvironment) => copilotLendingOwner(env.verified);
/** FloFi's own answer to a lending question: from the facts read for this turn, or a read request the surface performs before answering again. */
function lendingAnswer(turn: Exclude<LendingLocalTurn, { kind: 'UNSUPPORTED' }>, env: CopilotEnvironment, language: CopilotLanguage):
  { readonly text: string; readonly read?: CopilotLendingRead; /** The markets this answer numbered: they end any list of markets shown before it. */ readonly list?: YieldContext } {
  const facts = env.verified?.lending;
  if (turn.kind === 'POSITIONS') {
    // A chat channel knows no owner wallet (BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001 lead decision): it never reads positions and says where they are.
    if (env.surface === 'TELEGRAM' || env.surface === 'WHATSAPP') return { text: lendingChatPositionsText(language) };
    const owner = lendingOwner(env);
    if (!owner) return { text: lendingOwnerRequiredText(language) };
    const read = positionsFor(facts, owner);
    // A read that was made and failed keeps its closed code (never "connect your wallet" to a connected owner, never an estimate).
    if (read) return { text: 'positions' in read ? lendingPositionsAnswer(read, language) : lendingReadFailedText('POSITIONS', read.unavailable, language) };
    return env.lendingReads ? { text: '', read: { kind: 'POSITIONS' } } : { text: lendingReadUnavailableText(language) };
  }
  const found = turn.queries.map(query => facts?.comparisons?.find(item => item.key === lendingQueryKey(query)));
  if (found.every(Boolean)) {
    const texts = found.map(item => item!.comparison ? lendingComparisonAnswer(item!.comparison, language, { protocols: turn.protocols, aave: turn.aave })
      : lendingReadFailedText('COMPARE', item!.unavailable ?? 'SOLANA_LENDING_READ_FAILED', language));
    const compared = found.flatMap(item => item!.comparison ? [item!.comparison] : []), { ids, asset } = lendingRanked(compared);
    return { text: [...new Set(texts)].join('\n\n'), ...compared.length && (env.yieldReads || env.surface === 'TELEGRAM') ? { list: { ids, ask: 'COMPARE' as const, scope: yieldScopeOf({ ...asset ? { assets: [asset] } : {}, networks: ['solana'] }), last: true as const } } : {} };
  }
  return env.lendingReads ? { text: '', read: { kind: 'COMPARE', queries: turn.queries } } : { text: lendingReadUnavailableText(language) };
}
/** The Solana lending question FloFi has open (which protocol, market or position a Supply / Borrow takes), or null: "compare their rates" is about it. */
function openLendingQuestion(state: CopilotConversation): OpenLendingQuestion | null {
  const draft = state.draft;
  if (!draft || !/^COPILOT_LENDING_(?:PROTOCOL|MARKET|POSITION)_REQUIRED$/.test(draft.code ?? '')) return null;
  const actions = draft.intent.kind === 'ACTION' ? [draft.intent.action] : draft.intent.kind === 'COMPOSITION' ? draft.intent.actions : [];
  const action = actions[draft.extras?.lendingStep ?? 0];
  if (!action || (action.type !== 'SUPPLY' && action.type !== 'BORROW')) return null;
  return { operation: action.type === 'SUPPLY' ? 'supply' : 'borrow', asset: action.asset };
}
function lendingTurn(state: CopilotConversation, text: string, env: CopilotEnvironment, language: CopilotLanguage): TurnStart | null {
  const turn = lendingLocalTurn(text, openLendingQuestion(state));
  if (!turn) return null;
  const m = copilotCopy(language);
  if (turn.kind === 'UNSUPPORTED') {
    // A request FloFi does not offer, asked while its own question is open, is answered aside: the open request stays open (nothing is cancelled).
    if (!state.draft) return { kind: 'LOCAL', ...refused(withUser(state, text), m, lendingUnsupportedText(turn.reason, language)) };
    const message = lendingUnsupportedText(turn.reason, language);
    return { kind: 'LOCAL', reply: withDraftReminder(reply('UNSUPPORTED', message), state, language), next: aside(state, text, COPILOT_TRANSCRIPT.declined + message) };
  }
  const answer = lendingAnswer(turn, env, language);
  // The surface reads (read-only) and answers this same message again; the open request, if any, is untouched.
  if (answer.read) return { kind: 'LOCAL', reply: reply('ANSWER', '', { code: LENDING_READ_CODE, lendingRead: answer.read }), next: state };
  const summary = turn.kind === 'POSITIONS' ? 'Flofi listed the owner\'s Solana lending positions.' : 'Flofi compared Solana lending markets.';
  const value = withDraftReminder(reply('ANSWER', answer.text, { topic: 'MARKET_DATA', ...answer.list ? { yields: answer.list } : {} }), state, language), listed = answer.list ? { yields: answer.list, guardians: withoutGuardianList(state) } : {};
  return { kind: 'LOCAL', reply: value, next: state.draft ? aside(state, text, summary, listed) : { ...closeSegment(state), ...listed, transcript: bounded([...state.transcript, userEntry(text), { role: 'assistant', text: summary }]) } };
}
// ── CG-004: Market Intelligence (CoinGecko onchain data, Solana) ─────────────────────────────────────────────────────────────────
const MARKET_READ_CODE = 'COPILOT_MARKET_READ_REQUIRED';
/** What the transcript keeps of a market answer: what FloFi did, never CoinGecko's names or figures (they never reach a model). */
const MARKET_SUMMARY = { DISCOVER: 'Flofi listed tokens from CoinGecko market data.', RESEARCH: 'Flofi showed CoinGecko market data for one token.',
  COMPARE: 'Flofi compared tokens side by side from CoinGecko market data.', AMBIGUOUS: 'Flofi asked which listed token the user meant.',
  UNSUPPORTED: 'Flofi said which market question it can answer.' } as const;
/** A local answer in the conversation: FloFi's words for the person, `summary` for the transcript (all a model may later read of it), and what the next message may refer to. */
function answeredTurn(state: CopilotConversation, text: string, language: CopilotLanguage, value: CopilotReply, summary: string, market: MarketContext | null | undefined,
  extra: Partial<CopilotConversation> = {}): TurnStart {
  // The conversation continues in the language FloFi just answered in ("pesquise o segundo" after a Portuguese list stays Portuguese).
  const patch = { ...market === undefined ? {} : { market, ...market?.list.length ? { yields: null, guardians: withoutGuardianList(state) } : {} }, ...state.languageSet ? {} : { language }, ...extra };
  const next: CopilotConversation = state.draft ? aside(state, text, summary, patch)
    : { ...closeSegment(state), ...patch, transcript: bounded([...state.transcript, userEntry(text), { role: 'assistant', text: summary }]) };
  return { kind: 'LOCAL', reply: withDraftReminder(value, state, language), next };
}
// ── BUILD-FLOFI-DEFI-INTELLIGENCE-001: the person's own portfolio ────────────────────────────────────────────────────────────────
const PORTFOLIO_READ_CODE = 'COPILOT_PORTFOLIO_READ_REQUIRED';
/** Whose a portfolio report is, as an opaque key: the connected wallets and the signed-in account. A change of any of them ends what the last report was about. */
export const portfolioKeyOf = (env: Pick<CopilotEnvironment, 'wallet' | 'verified' | 'accountKey'>): string =>
  contentDigest([env.wallet?.toLowerCase() ?? null, copilotLendingOwner(env.verified), env.accountKey ?? null]);
/** The report the next message may be about, while it is still this person's. */
const subjectNow = (state: CopilotConversation, env: CopilotEnvironment): PortfolioSubject | null => state.portfolio?.key === portfolioKeyOf(env) ? state.portfolio : null;
/** The question about the person's own funds a message asks, as far as this conversation goes. `alone`: no model answers here, so nothing better will read what the strict reading leaves. */
const fundsAsked = (state: CopilotConversation, text: string, subject: PortfolioSubject | null | undefined, alone = false): PortfolioIntent | null =>
  portfolioIntent(text, subject?.thread ?? threadOfAnalysis(state.market?.portfolio), !subject) ?? (alone ? ownFundsIntent(text) : null);
/** Whether FloFi itself answers this message from the person's portfolio, with no model asked first. With the agent that is only an action: a typed sentence is the model's (`readersRun`), here and in the two below. */
export function asksPortfolio(state: CopilotConversation, text: string, env: CopilotEnvironment, alone = false): boolean {
  return readersRun(env) && Boolean(env.portfolioReads) && fundsAsked(state, text, state.portfolio, alone) !== null;
}
/** Whether that answer needs their wallets: the surface first lets the ones it is restoring come back, so an early question is not told to connect one. What FloFi does not read needs none. */
export function needsWallets(state: CopilotConversation, text: string, env: CopilotEnvironment, alone = false): boolean {
  const asked = env.portfolioReads && readersRun(env) ? fundsAsked(state, text, state.portfolio, alone) : null;
  return asked !== null && !asked.unread || readersRun(env) && Boolean(env.portfolioReads) && yieldAsked(state, text, env)?.kind === 'HOLDINGS';
}
/**
 * The person's answer to FloFi's open question for an amount, when it is a share of what they hold: "half", "25%", "tudo", and the same said in full ("todo o USDC que eu tenho", "all
 * the USDC I have", "everything I have"), which must fill the amount and never be taken for a question about their balance.
 */
export function shareAnswerIn(raw: string, asset: string): RelativeAmount | null {
  const text = raw.trim().normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase().replace(/[!.]+$/, '').trim(), short = relativeAnswerIn(raw, asset);
  if (short || !/^(?:(?:use|usar|usa|com|with) )?(?:tudo|tod[oa]s?|all|everything) (?:.* )?(?:que (?:eu )?(?:tenho|possuo)|(?:that )?i (?:have|own|hold))(?: (?:disponivel|available|la|ai|there|na (?:minha )?(?:carteira|wallet)|in my wallet))?$/.test(text)) return short;
  return /^(?:(?:use|usar|usa|com|with) )?(?:tudo|everything|all)(?: (?:o|that))? (?:que |i )/.test(text) ? { kind: 'ALL' } : relativeAmountIn(text, asset);
}
/**
 * A question about the person's own funds, answered by FloFi from the portfolio snapshot the surface reads on request, whatever the deployment's model is or whether there is one.
 * Price moves, performance and PnL keep their existing analysis (`portfolio-intelligence-chat.ts`), as does a surface that reads no snapshot. Read only: nothing is proposed,
 * prepared or signed, and the transcript keeps that a report was shown, never what was in it.
 * `asked`: the report a model asked FloFi to show, or one shown in place of its refusal. `alone`: no model answers here, so nothing is left to one.
 */
function portfolioTurn(state: CopilotConversation, text: string, env: CopilotEnvironment, chosen: CopilotLanguage, subject: PortfolioSubject | null,
  options: { readonly asked?: PortfolioIntent; readonly alone?: boolean } = {}): TurnStart | null {
  if (!env.portfolioReads && !env.marketReads) return null;
  const intent = options.asked ?? fundsAsked(state, text, subject, options.alone);
  if (!intent) return null;
  if (!options.asked) {
    // FloFi's own question is open: "my wallet", "all of my balance", "o que eu tenho" answer it. Only a question asked in so many words is one.
    const waiting = awaitingAmount(state);
    if ((state.draft || state.batchQuestion) && !askedAloud(text) || waiting && shareAnswerIn(text, waiting.asset)) return null;
    // Pools, ranges and what could be collected have FloFi's own reading of those positions, with their ranges and operations; the model asks for it by name.
    if (env.portfolioReads && !options.alone && aboutLiquidity(text)) return null;
  }
  const rich = env.surface === 'WEB', language = !preferredLanguage(state, env) && !messageLanguage(text) ? portfolioRequestLanguage(text) ?? chosen : chosen;
  const done = (value: CopilotReply, summary: string, market?: MarketContext | null, kept: PortfolioSubject | null = null) => answeredTurn(state, text, language, value, summary, market,
    // A report has rows of its own: from here on "the 2nd" is none of the markets listed before it, on this page as after a reload (`recall`) and in Telegram.
    { portfolio: kept, ...kept ? { yields: null, guardians: withoutGuardianList(state) } : {} });
  // A chat channel whose account shares no portfolio with it is never told to connect a wallet: it has none to connect.
  if ((env.surface === 'TELEGRAM' || env.surface === 'WHATSAPP') && !env.wallet && !lendingOwner(env)) return done(reply('ANSWER', portfolioNotHereText(language),
    { topic: 'MARKET_DATA', link: { label: language === 'PT' ? 'Painel' : 'Dashboard', path: '/app/dashboard' } }), PORTFOLIO_RECALL.WALLET);
  const key = portfolioKeyOf(env), next: PortfolioSubject = { thread: threadAfter(intent, subject?.thread ?? null), key };
  if (analysedAsk(intent.ask) || !env.portfolioReads) {
    const turn = analysisTurn(intent);
    if (!turn || !env.marketReads) return null;
    if (turn.kind === 'UNSUPPORTED') return done(reply('UNSUPPORTED', portfolioUnsupportedText(turn.reason, language)), PORTFOLIO_RECALL.UNSUPPORTED);
    const owner = portfolioOwner(turn, lendingOwner(env), env.wallet);
    if (!owner) return done(reply('ANSWER', env.portfolioReads ? portfolioConnectText(intent, language) : portfolioWalletRequiredText(language, turn), { topic: 'MARKET_DATA' }), PORTFOLIO_RECALL.WALLET);
    const answer = portfolioAnswer(turn, owner, env.marketFacts?.portfolio, env.marketFacts?.portfolio !== undefined, language, lendingOwner(env), rich);
    if (answer.read) return { kind: 'LOCAL', reply: reply('ANSWER', '', { code: MARKET_READ_CODE, marketRead: answer.read }), next: state };
    // P10: on the web the analysis is FloFi's own Markdown with its cards (rendered like its market answers); a chat channel keeps plain lines.
    // What the model read that no such analysis does is said above it; from FloFi's own readers it is as it was.
    const above = env.agent && options.asked?.unserved && answer.context ? `${portfolioUnservedText(options.asked.unserved, language, true)}\n\n` : '';
    return done(reply('ANSWER', above + answer.text, { topic: 'MARKET_DATA', ...rich && answer.context ? { markdown: true as const } : {}, ...answer.context && env.portfolioReads ? { portfolio: next } : {} }),
      PORTFOLIO_RECALL.SHOWN, answer.context, answer.context ? next : null);
  }
  if (intent.unread) return done(reply('ANSWER', portfolioUnreadText(intent.unread, language), { topic: 'MARKET_DATA' }), PORTFOLIO_RECALL.UNSUPPORTED);
  const read = env.portfolioReport;
  // The surface reads (read-only) and answers this same message again; the open request, if any, is untouched.
  if (!read) return { kind: 'LOCAL', reply: reply('ANSWER', '', { code: PORTFOLIO_READ_CODE, portfolioRead: true }), next: state };
  if (!read.ok) return read.code === 'PORTFOLIO_NO_ACCOUNT' ? done(reply('ANSWER', portfolioConnectText(intent, language), { topic: 'MARKET_DATA', ...env.canvasDrafts ? { options: [connectWalletOption(language)] } : {} }), PORTFOLIO_RECALL.WALLET)
    : done(reply('ANSWER', portfolioFailedText(read.code, language), { topic: 'MARKET_DATA' }), PORTFOLIO_RECALL.UNREAD);
  const list = portfolioReportList(intent, read.report), market: MarketContext | undefined = list.length ? { list, ask: null, focus: [],
    portfolio: { owner: env.wallet?.toLowerCase() ?? copilotLendingOwner(env.verified) ?? 'account', ask: 'OVERVIEW', days: 1, key } } : undefined;
  return done(reply('ANSWER', portfolioReportText(intent, read.report, language, rich ? 'WEB' : 'TELEGRAM'), { topic: 'MARKET_DATA', ...rich ? { markdown: true as const } : {}, portfolio: next }), PORTFOLIO_RECALL.SHOWN, market, next);
}
/**
 * BUILD-FLOFI-POSITION-GUARDIAN-001: how every turn ends. A line FloFi wrote (a proposal, a refusal, a failure, a question) may name a step with its amount, and the next message, or the conversation
 * opened again, takes it to a model. The amounts a prepared workflow came with (`privateAmounts`) are left out of it, and of the note saved with the answer; the person still reads the answer whole. A
 * model's own reply is as it wrote it: it was never told them.
 */
function sealed<T extends Result>(turn: T, env: CopilotEnvironment): T {
  const { reply: value, next } = turn, amounts = privateAmounts(env, next), note = withoutFigures(value.text, amounts);
  if (!amounts.length) return turn;
  const draft = next.draft?.question ? { ...next.draft, line: withoutFigures(next.draft.question, amounts) } : next.draft;
  return { ...turn, reply: value.agent || value.recall || note === value.text ? value : { ...value, recall: note.slice(0, PORTFOLIO_RECALL_MAX).replace(/[\uD800-\uDBFF]$/, '') },
    next: { ...next, draft, transcript: next.transcript.map(entry => entry.role === 'assistant' && !entry.agent ? { ...entry, text: withoutFigures(entry.text, amounts) } : entry) } };
}
/** One of FloFi's own answers with what the transcript kept of it, when that is not its text. A model's own reply is kept as it was written. */
export function withRecall(value: CopilotReply, next: CopilotConversation): CopilotReply {
  const said = next.transcript.at(-1);
  return !value.agent && (value.kind === 'ANSWER' || value.kind === 'UNSUPPORTED') && value.text && said?.role === 'assistant' && said.text !== value.text
    ? { ...value, recall: said.text.slice(0, PORTFOLIO_RECALL_MAX).replace(/[\uD800-\uDBFF]$/, '') } : value;
}
/** The portfolio and yield answers of a surface with no model at all (switched off, or not configured): the same reading and the same reports, or null when the message is about something else. */
export function portfolioOnlyTurn(current: CopilotConversation, raw: string, env: CopilotEnvironment): TurnStart | null {
  const text = raw.trim(), subject = subjectNow(current, env), state = current.portfolio ? { ...current, portfolio: null } : current;
  if (!text || text.length > COPILOT_LIMITS.maxUserMessageLength || hasUnsafeCharacters(text) || looksSecret(text) || requestsPrivacy(text)) return null;
  const language = preferredLanguage(state, env) ?? messageLanguage(text) ?? questionLanguage(text) ?? state.language, guarded = guardianTurn(state, text, env, conditionSpokenIn(state, text, env));
  if (guarded) return guarded;
  const rest = withoutGuardianTurn(state);
  return yieldTurn(rest, text, env, language) ?? portfolioTurn(withoutLastYields(rest), text, env, language, subject, { alone: true });
}
const conditionSpokenIn = (state: CopilotConversation, text: string, env: CopilotEnvironment): CopilotLanguage => preferredLanguage(state, env) ?? messageLanguage(text) ?? questionLanguage(text) ?? conditionLanguage(text, state.language);
/** A message about something else: the Guardian cards close, FloFi's question about one is over, and "it" is none of them. */
const withoutGuardianTurn = (state: CopilotConversation): CopilotConversation => state.guardians?.last || state.guardianAsk || state.guardianCards
  ? { ...state, guardians: withoutLastGuardians(state.guardians), guardianAsk: null, guardianCards: null } : state;
/** Another list was numbered: "the 2nd" is none of the Guardians. The second half of a rebalance is no list, and stays; so does whose the cards still on screen are. */
const withoutGuardianList = ({ guardians, guardianCards }: CopilotConversation): GuardianMemory | null => !guardians || !guardians.reopen && !guardians.waiting && !guardianCards?.length ? null : { ids: [], key: guardians.key, ...guardians.reopen ? { reopen: guardians.reopen } : {}, ...guardians.waiting ? { waiting: guardians.waiting } : {} };
/** The markets shown last are no longer the last thing said: a number still means one of them, "and on Solana?" no longer does. */
const withoutLastYields = (state: CopilotConversation): CopilotConversation => { if (!state.yields?.last) return state; const { last: _last, ...yields } = state.yields; void _last; return { ...state, yields }; };
/**
 * The report in place of a model's refusal of what FloFi can show (`portfolioGuard`), or of what the interpreter could only decline. Null: the model's answer stands. The
 * exchange is recorded as the person's question and FloFi's report, so the refusal is not read back to a model on the next message.
 */
function portfolioInstead(turn: PendingTurn, env: CopilotEnvironment, asked: PortfolioIntent | null): AgentTurnResult | null {
  const text = turn.state.segment.at(-1) ?? '';
  if (!asked || !env.portfolioReads || !text) return null;
  const shown = portfolioTurn(turn.before, text, env, preferredLanguage(turn.state, env) ?? messageLanguage(text) ?? questionLanguage(text) ?? turn.state.language, turn.portfolio ?? null, { asked });
  return shown?.kind === 'LOCAL' ? { reply: shown.reply, next: shown.next } : null;
}
// ── BUILD-FLOFI-DEFI-INTELLIGENCE-001 (B03 to B06): yield markets ─────────────────────────────────────────────────────────────────────
const YIELD_READ_CODE = 'COPILOT_YIELD_READ_REQUIRED';
/** The markets this conversation showed last, while a question may still be about them: a list made from the person's holdings is nobody's once the wallets or the account changed. */
const yieldsNow = (state: CopilotConversation, env: CopilotEnvironment): YieldContext | null => state.yields && (state.yields.key === undefined || state.yields.key === portfolioKeyOf(env)) ? state.yields : null;
/** Kamino Lend against Jupiter Lend on Solana, and what the lending reader does not offer, stay that reader's: it ranks by its own stated rule, with borrow rates and the slot of each read. */
function leftToLending(text: string, intent: YieldIntent, state: CopilotConversation): boolean {
  const lending = intent.kind === 'HOLDINGS' || intent.kind === 'PREPARE' ? null : lendingLocalTurn(text, openLendingQuestion(state));
  if (!lending) return false;
  const scope = 'scope' in intent ? intent.scope : {}, named = scope.protocols ?? [];
  return lending.kind !== 'COMPARE' || named.length === 2 && named.every(name => name === 'Kamino Lend' || name === 'Jupiter Lend') && !scope.networks?.some(key => key !== 'solana');
}
/** The question about yield markets a message asks here, or null. While FloFi waits for an answer of its own, only one asked in so many words is one, and never about the list. */
function yieldAsked(state: CopilotConversation, text: string, env: CopilotEnvironment): YieldIntent | null {
  if (!env.yieldReads) return null;
  const requested = depositRequested(text), id = requested ? registeredMarketId({ 'Aave V3': 'aave-v3', 'Kamino Lend': 'kamino-lend', 'Jupiter Lend': 'jupiter-lend' }[requested.protocol], requested.network, requested.asset) : null;
  if (id) return { kind: 'PREPARE', scope: {}, ids: [id], amount: null, asset: null };
  const open = Boolean(state.draft || state.batchQuestion), waiting = awaitingAmount(state);
  if (open && (!askedAloud(text) || waiting && shareAnswerIn(text, waiting.asset))) return null;
  const intent = yieldIntent(text, open ? null : yieldsNow(state, env));
  return intent && !leftToLending(text, intent, state) ? intent : null;
}
/** Whether FloFi answers this message from the yield markets, on a surface that has no model to ask. */
export const asksYields = (state: CopilotConversation, text: string, env: CopilotEnvironment): boolean => readersRun(env) && yieldAsked(state, text, env) !== null;
/**
 * BUILD-FLOFI-DEFI-INTELLIGENCE-001 (B): a question about where funds can earn, answered by FloFi from the reads the surface makes on request, and no model asked: a list, a comparison, one
 * market, its history, or what the person's own assets could earn beside the markets that take them. A deposit in a market of the list is read again and handed to the existing authoring
 * (`resolveIntent`) as the request FloFi's registry writes for it, so it is an ordinary proposal; one FloFi cannot act on is said to be so and proposes nothing. The transcript keeps market ids,
 * and of the person's own assets only that an answer was shown. `asked`: what a model asked FloFi to show (their own assets, in closed fields), or what stands in place of its refusal.
 */
export function yieldTurn(state: CopilotConversation, text: string, env: CopilotEnvironment, chosen: CopilotLanguage, asked?: YieldIntent): TurnStart | null {
  const intent = asked ?? yieldAsked(state, text, env);
  if (!intent || intent.kind === 'HOLDINGS' && !env.portfolioReads) return null;
  const language = !preferredLanguage(state, env) && !messageLanguage(text) ? yieldLanguage(text) ?? chosen : chosen, place = env.surface === 'WEB' ? 'WEB' as const : 'TELEGRAM' as const, held = yieldsNow(state, env);
  /** `list`: the markets this answer numbered. One shown on its own keeps the list the person still sees above it, and becomes what "this market" means. */
  const answered = (text_: string, summary: string, shown: { readonly list?: readonly string[]; readonly one?: string; readonly ask: YieldContext['ask']; readonly scope: YieldContext['scope']; readonly days?: number; readonly key?: string } | null, options: readonly string[] | null = null): TurnStart => {
    const ids = shown?.list ?? (shown?.one && !held?.ids.includes(shown.one) ? [shown.one] : held?.ids ?? []), key = shown?.key ?? ('ours' in intent && intent.ours || !(shown?.list || ids !== held?.ids) ? held?.key : undefined);
    const yields: YieldContext | null = shown ? { ids, ...shown.one ? { focus: shown.one } : {}, ask: shown.ask, scope: shown.scope, ...shown.days ? { days: shown.days } : {}, last: true, ...key ? { key } : {} } : state.yields ?? null;
    // A sentence of FloFi's own is plain text; only an answer with figures is written as Markdown.
    return answeredTurn(state, text, language, reply('ANSWER', text_, { topic: 'MARKET_DATA', ...shown && !options ? { markdown: true as const } : {}, ...options ? { options } : {}, ...shown && yields ? { yields } : {} }),
      // Whatever follows from the person's own list is as private as the list: its markets are the ones that take what they hold, so an id would tell a model what that is.
      shown && key !== undefined && summary !== YIELD_RECALL.HOLDINGS ? YIELD_RECALL.HOLDINGS_MARKET : summary, shown ? null : undefined, { yields, ...shown?.list ? { guardians: withoutGuardianList(state) } : {} });
  };
  const stopped = (said: string, summary: string = YIELD_RECALL.STOPPED) => answered(said, summary, null);
  const reading = (yieldRead: YieldRead | null, more: Partial<CopilotReply> = {}): TurnStart => ({ kind: 'LOCAL', reply: reply('ANSWER', '', { code: YIELD_READ_CODE, ...yieldRead ? { yieldRead } : {}, ...more }), next: state });
  /** What a read answered, or the turn that asks for it or says that it failed. */
  const read = (wanted: YieldRead): { readonly answer: YieldAnswer } | { readonly turn: TurnStart } => {
    const found = readOf(env.yieldFacts, wanted);
    return !found ? { turn: reading(wanted) } : found.answer ? { answer: found.answer } : { turn: stopped(yieldFailedText(found.code ?? 'YIELD_DATA_UNAVAILABLE', language), YIELD_RECALL.NOTHING) };
  };
  /** `ours`: the rows come from the list held, and are the person's own when that list was. */
  const listed = (answer: YieldAnswer, scope: YieldContext['scope'], options: { readonly which?: true; readonly ask?: YieldContext['ask']; readonly days?: number; readonly rows?: number; readonly ours?: boolean } = {}): TurnStart => {
    const { text: said, ids } = yieldListText(scope, answer, language, place, { ...options.which ? { which: true } : {}, ...options.rows ? { rows: Math.min(options.rows, YIELD_ROWS[place]) } : {} });
    return answered(said, ids.length ? YIELD_RECALL.LIST(ids) : YIELD_RECALL.NOTHING, { list: ids, ask: options.ask ?? 'DISCOVER', scope, ...options.days ? { days: options.days } : {}, ...options.ours && held?.key ? { key: held.key } : {} });
  };
  /** The number, or "this market", is not what the same words name: which one it is, and the person chooses. */
  const other = (market: YieldMarket, prepared: boolean): TurnStart => stopped(yieldOtherText(market, (held?.ids.indexOf(market.id) ?? 0) + 1, language, prepared), prepared ? YIELD_RECALL.STOPPED : YIELD_RECALL.NOTHING);
  /** "And on Solana?", after one market: the same asset there. */
  const about = (market: YieldMarket | undefined): YieldContext['scope'] => { const token = market?.tokens.length === 1 && market.tokens[0]!.verified ? market.tokens[0]!.symbol : null; return token ? yieldScopeOf({ assets: [token] }) : {}; };
  const only = (answer: YieldAnswer, markets: readonly YieldMarket[]): YieldAnswer => ({ markets: { ...answer.markets, markets, total: markets.length } });
  switch (intent.kind) {
    case 'NO_INTEGRATION': case 'NOT_LISTED': case 'UNREAD': case 'WHICH': return stopped(yieldStoppedText(intent, language), intent.kind === 'NO_INTEGRATION' ? YIELD_RECALL.STOPPED : YIELD_RECALL.NOTHING);
    case 'DISCOVER': {
      const found = read(marketsRead(intent.scope, YIELD_ROWS[place]));
      return 'turn' in found ? found.turn : listed(found.answer, intent.scope, intent.rows ? { rows: intent.rows } : {});
    }
    case 'COMPARE': {
      // "Aave or Kamino?" names no asset, and two protocols share few: USDC is read, and the answer says so.
      const assumed = !intent.ids && !intent.scope.assets?.length, scope = assumed ? { ...intent.scope, assets: ['USDC'] } : intent.scope;
      const sides = comparisonRead(scope), found = read(intent.ids ? { kind: 'IDS', ids: intent.ids } : sides.read);
      if ('turn' in found) return found.turn;
      const { markets } = found.answer.markets, ids = markets.map(market => market.id), unnamed = intent.ids && markets.find(market => !inScope(market, scope));
      if (unnamed) return other(unnamed, false);
      if (!markets.length) return listed(found.answer, scope);
      const said = yieldComparisonText(found.answer, language, place, { asked: intent.ids?.length ?? ids.length, ...assumed ? { assumed: 'USDC' } : {}, absent: intent.ids || !sides.whole ? [] : protocolsWithout(scope, found.answer.markets) });
      return answered(said.text, YIELD_RECALL.COMPARED(said.ids), intent.ids ? { list: held?.ids ?? ids, ask: 'COMPARE', scope: held?.scope ?? {}, ...held?.key ? { key: held.key } : {} } : { list: said.ids, ask: 'COMPARE', scope });
    }
    case 'INSPECT': case 'HISTORY': {
      const days = intent.kind === 'HISTORY' ? intent.days : undefined;
      let id = intent.ids?.length === 1 && !Object.keys(intent.scope).length ? intent.ids[0]! : null, shown: YieldAnswer | null = null;
      if (!id) {
        const wide = marketsRead(intent.scope, YIELD_ROWS[place]), found = read(intent.ids ? { kind: 'IDS', ids: intent.ids } : wide);
        if ('turn' in found) return found.turn;
        let answer = found.answer, among = answer.markets.markets, ours = Boolean(intent.ids);
        if (intent.ids) {
          const meant = marketMeant(intent, among);
          if (meant.kind === 'OTHER') return other(meant.market, false);
          if (meant.kind === 'UNREAD' && intent.at) return stopped(yieldUnreadText(language), YIELD_RECALL.NOTHING);
          among = meant.kind === 'ONE' ? [meant.market] : meant.kind === 'SEVERAL' ? meant.markets : [];
          // "The Aave one", of a list that holds none: the question is about Aave all the same.
          if (!among.length) { const again = read(wide); if ('turn' in again) return again.turn; answer = again.answer; among = answer.markets.markets; ours = false; }
        }
        if (among.length !== 1) return listed(ours ? only(answer, among) : answer, intent.scope, { ...ours || days && among.length ? { which: true as const } : {}, ...days ? { ask: 'HISTORY' as const, days } : {}, ours });
        id = among[0]!.id; shown = only(answer, among);
      }
      if (days === undefined) {
        const found = shown ? { answer: shown } : read({ kind: 'IDS', ids: [id] });
        if ('turn' in found) return found.turn;
        const [market] = found.answer.markets.markets;
        return market ? answered(yieldMarketText(market, found.answer, language, place).text, YIELD_RECALL.MARKET(id), { one: id, ask: 'INSPECT', scope: about(market) }) : stopped(yieldUnreadText(language), YIELD_RECALL.NOTHING);
      }
      const found = read({ kind: 'HISTORY', id, days });
      return 'turn' in found ? found.turn : answered(yieldHistoryText(id, days, intent.kind === 'HISTORY' && intent.cut === true, found.answer, language, place).text, YIELD_RECALL.HISTORY(id), { one: id, ask: 'HISTORY', scope: about(found.answer.markets.markets[0]), days });
    }
    case 'HOLDINGS': {
      const wanted: YieldRead = { kind: 'HOLDINGS' }, found = readOf(env.yieldFacts, wanted), report = env.portfolioReport;
      // The markets are asked for whole, whatever the person holds: no request says which assets are theirs.
      if (!found || !report) return reading(found ? null : wanted, report ? {} : { portfolioRead: true });
      if (!report.ok) return answeredTurn(state, text, language, reply('ANSWER', report.code === 'PORTFOLIO_NO_ACCOUNT' ? portfolioConnectText({ ask: 'AVAILABLE' }, language) : portfolioFailedText(report.code, language),
        { topic: 'MARKET_DATA', ...report.code === 'PORTFOLIO_NO_ACCOUNT' && env.canvasDrafts ? { options: [connectWalletOption(language)] } : {} }), report.code === 'PORTFOLIO_NO_ACCOUNT' ? PORTFOLIO_RECALL.WALLET : PORTFOLIO_RECALL.UNREAD, undefined);
      if (!found.answer) return stopped(yieldFailedText(found.code ?? 'YIELD_DATA_UNAVAILABLE', language), YIELD_RECALL.NOTHING);
      const { text: said, ids } = yieldHoldingsText(intent.scope, report.report, found.answer, language, place);
      return answered(said, YIELD_RECALL.HOLDINGS, { list: ids, ask: 'HOLDINGS', scope: intent.scope, key: portfolioKeyOf(env) });
    }
    case 'PREPARE': {
      const found = read({ kind: 'IDS', ids: intent.ids });
      if ('turn' in found) return found.turn;
      // Whatever led here, the market has to be the one the person named: a number, a protocol and a network that do not agree prepare nothing.
      const meant = marketMeant(intent, found.answer.markets.markets), [named] = intent.scope.protocols ?? [];
      if (meant.kind === 'OTHER') return other(meant.market, true);
      if (meant.kind === 'SEVERAL') return listed(only(found.answer, meant.markets), held?.scope ?? {}, { which: true, ours: true });
      if (meant.kind === 'NONE' && named) return integratedProtocol(named) ? stopped(yieldStoppedText({ kind: 'NOT_LISTED', position: 0, size: 0, protocol: named }, language), YIELD_RECALL.NOTHING) : stopped(yieldStoppedText({ kind: 'NO_INTEGRATION', protocol: named }, language));
      const market = meant.kind === 'ONE' ? meant.market : null, refusal = yieldRefusedText(market, intent.asset, language);
      if (refusal !== null || !market || market.execution.kind !== 'EXECUTABLE') return stopped(refusal ?? yieldRefusedText(null, null, language)!);
      const { execution } = market;
      if (execution.action === 'liquidity') return answered(yieldPoolText(market, language), YIELD_RECALL.MARKET(market.id), { one: market.id, ask: 'INSPECT', scope: {} }, [execution.request]);
      return { kind: 'LOCAL', ...tallied(depositIn(state, text, execution, intent.amount, env, language), env) };
    }
  }
}
/**
 * The ordinary proposal of a deposit in a market FloFi registers. The request is the registry's own sentence with the person's amount (`yieldRequestWithAmounts`), and it goes through the
 * planner, the exact grammar and the editor preview every other supply goes through: without an amount FloFi asks for it, and nothing here simulates, reviews or signs.
 */
function depositIn(state: CopilotConversation, text: string, execution: Extract<YieldMarket['execution'], { kind: 'EXECUTABLE' }>, amount: string | null, env: CopilotEnvironment, language: CopilotLanguage): Result {
  const solana = execution.protocol === 'kamino-lend' || execution.protocol === 'jupiter-lend' ? execution.protocol : null, request = (amount ? yieldRequestWithAmounts(execution, [amount]) : null) ?? execution.request;
  const action: CopilotAction = { type: 'SUPPLY', protocol: solana === 'kamino-lend' ? 'KAMINO_LEND' : solana ? 'JUPITER_LEND' : 'AAVE_V3', network: networkIdentity(execution.network)!.copilot!, asset: execution.asset, amount, beneficiary: null };
  const opened = withUser(closeSegment(state), text), share = relativeAmountIn(text, execution.asset);
  // FloFi's own words are the request: "the 2nd" names no asset, network or protocol the planner could read. A share the person wrote ("half of my USDC") is kept beside them.
  return resolveIntent({ version: '2', kind: 'ACTION', language, reuse: null, action }, { ...opened, ...state.languageSet ? {} : { language }, segment: [share && !amount ? `${request}\n${text}` : request] }, env, null,
    solana && execution.market ? { lending: { 0: { protocol: solana, marketId: execution.market } } } : {});
}
/**
 * A Solana market question (discovery with filters, research on a mint, a comparison, a follow-up about the tokens listed) answered by FloFi itself
 * from reads the surface makes on request; never by a model. Only on a surface that reads market data; a request to act on funds is never read here.
 */
function marketTurn(state: CopilotConversation, text: string, env: CopilotEnvironment, asked: CopilotLanguage, monitoring: MarketMonitorTurn | null = null,
  monitorPending: MonitorPending | null = null): TurnStart | null {
  if (!env.marketReads) return null;
  // P10: the web chat draws FloFi's cards in its market answers; a chat channel (plain text) keeps their Markdown tables and lines.
  const context = state.market ?? null, rich = env.surface === 'WEB';
  // CG-006: "Analise minha carteira Solana" is Portuguese even where the chat's own language reading finds too few listed words.
  const language = monitoring && !preferredLanguage(state, env) && !messageLanguage(text) ? monitorRequestLanguage(text) ?? asked : asked;
  const answered = (value: CopilotReply, summary: string, market: MarketContext | null | undefined, extra: Partial<CopilotConversation> = {}) => answeredTurn(state, text, language, value, summary, market, extra);
  // CG-008: "notify me when the second token reaches $0.05", "monitore esse token diariamente": a proposal of the existing Automations domain.
  if (monitoring) {
    const monitored = monitorTurn(state, env, language, monitoring, monitorPending, answered);
    if (monitored) return monitored;
  }
  const turn = marketLocalTurn(text, context, Boolean(state.draft));
  if (!turn) return null;
  // BUILD-FLOFI-MARKET-CONTEXT-TELEGRAM-001 (P04/P06): with the agent, a market message FloFi's own reading cannot serve is the agent's to understand
  // (it has the same market memory and tools), never a fixed refusal in front of it.
  if (turn.kind === 'UNSUPPORTED') return env.agent ? null : answered(reply('UNSUPPORTED', marketUnsupportedText(turn.reason, language)), MARKET_SUMMARY.UNSUPPORTED, undefined);
  if (turn.kind === 'AMBIGUOUS') {
    const asked = ambiguousAnswer(turn, language);
    return answered(reply('ANSWER', asked.text, { options: asked.options, topic: 'MARKET_DATA' }), MARKET_SUMMARY.AMBIGUOUS, undefined);
  }
  const answer = marketAnswer(turn, env.marketFacts, context, language, rich);
  // The surface reads (read-only) and answers this same message again; the open request, if any, is untouched.
  if (answer.read) return { kind: 'LOCAL', reply: reply('ANSWER', '', { code: MARKET_READ_CODE, marketRead: answer.read }), next: state };
  return answered(reply('ANSWER', answer.text, { topic: 'MARKET_DATA', markdown: true }), MARKET_SUMMARY[turn.kind], answer.context);
}
/** CG-008: what the transcript keeps of a monitoring turn: what FloFi did, never the token's name, mint or figures (they never reach a model). */
const MONITOR_SUMMARY = { PROPOSED: 'Flofi proposed a market monitoring automation for a token from CoinGecko market data.',
  ASKED: 'Flofi asked how to monitor a token from CoinGecko market data.', NAMED: 'Flofi asked which of the tokens found by that name the user meant.', AMBIGUOUS: 'Flofi asked which listed token the user meant.',
  FAILED: 'Flofi said why it could not propose that market monitoring.', UNSUPPORTED: 'Flofi said which market monitoring it can propose.' } as const;
/**
 * CG-008: a market monitoring request (`domain/market-monitoring-chat.ts`): FloFi's question, or a proposal of the existing Automations domain that
 * the owner creates through the existing proposal card. Nothing is created, authorized, quoted or signed here.
 */
function monitorTurn(state: CopilotConversation, env: CopilotEnvironment, language: CopilotLanguage, asked: MarketMonitorTurn, pending: MonitorPending | null,
  answered: (value: CopilotReply, summary: string, market: MarketContext | null | undefined, extra?: Partial<CopilotConversation>) => TurnStart): TurnStart | null {
  // The surface reads (read-only) and answers this same message again, with FloFi's open question still open.
  const reading = (marketRead: CopilotMarketRead): TurnStart => ({ kind: 'LOCAL', reply: reply('ANSWER', '', { code: MARKET_READ_CODE, marketRead }), next: pending ? { ...state, marketMonitor: pending } : state });
  // A new monitoring question supersedes an earlier proposal the owner has not created ("às 9h" then answers this question, never re-times that one).
  const superseded: Partial<CopilotConversation> = state.automation?.created === false ? { automation: null } : {};
  let turn = asked;
  // A token named by its name or symbol: searched on its network(s), then the same request with its one exact token, or a question that lists each one.
  if (turn.kind === 'SEARCH') {
    const found = marketMonitorSearch(turn, env.marketFacts, language);
    if ('read' in found) return reading(found.read);
    if ('text' in found) return answered(reply('ANSWER', found.text, { topic: 'MARKET_DATA' }), found.choice ? MONITOR_SUMMARY.NAMED : MONITOR_SUMMARY.FAILED,
      found.choice ? { list: found.choice.candidates.map(({ token }) => token), ask: null, focus: [] } : undefined, found.choice ? { marketMonitor: { choice: found.choice }, ...superseded } : {});
    if (!found.turn) return null;
    turn = found.turn;
  }
  if (turn.kind === 'UNSUPPORTED') return answered(reply('UNSUPPORTED', marketMonitorUnsupportedText(turn.reason, language)), MONITOR_SUMMARY.UNSUPPORTED, undefined,
    // A number outside the list answers nothing: the tokens listed stay open for the next one.
    pending?.choice && (turn.reason === 'POSITION' || turn.reason === 'IDENTITY') ? { marketMonitor: pending } : {});
  if (turn.kind === 'AMBIGUOUS') return answered(reply('ANSWER', marketMonitorAmbiguous(turn, language), { topic: 'MARKET_DATA' }), MONITOR_SUMMARY.AMBIGUOUS, undefined,
    { marketMonitor: { choice: { request: turn.request, candidates: turn.candidates } }, ...superseded });
  if (turn.kind === 'SEARCH') return null;
  // The token this turn is about is the one "it" means next, like a token just researched, however it was named (a search, a position, an address).
  const context: MarketContext = { list: [], ask: null, ...state.market ?? {}, focus: [turn.token] };
  if (turn.kind === 'ASK') return answered(reply('ANSWER', marketMonitorAskText(turn, language), { topic: 'MARKET_DATA' }), MONITOR_SUMMARY.ASKED, context,
    { marketMonitor: turn.pending ?? { token: turn.token, frequency: null, weekday: null, time: null }, ...superseded });
  // One research read at most: after a search, only its own answer counts as read.
  const read = asked.kind === 'SEARCH' ? env.marketFacts?.research !== undefined : env.marketFacts !== undefined;
  const answer = marketMonitorAnswer(turn, env.marketFacts, read, env.timezone ?? 'UTC', env.now ?? Date.now(), language);
  if (answer.read) return reading(answer.read);
  if (!answer.automation) return answered(reply('ANSWER', answer.text, { topic: 'MARKET_DATA' }), MONITOR_SUMMARY.FAILED, undefined);
  // A new amount, day or time in the next message changes the purchase just proposed ("make it 20 USDC").
  const { token, plan } = turn, purchase = plan.type === 'PURCHASE' ? { marketMonitor: { token, frequency: plan.frequency, weekday: plan.weekday, time: plan.time, ...plan.timezone ? { timezone: plan.timezone } : {},
    purchase: { amount: plan.amount, slippageBps: plan.slippageBps, proposed: true as const } } } : {};
  return answered(reply('AUTOMATION_PROPOSAL', answer.text, { automation: answer.automation }), MONITOR_SUMMARY.PROPOSED, context,
    { automation: { input: answer.automation, created: false }, ...purchase });
}
// ── BUILD-FLOFI-DEFI-INTELLIGENCE-001 (C04): conditions ──────────────────────────────────────────────────────────────────────────────────
const CONDITION_READ_CODE = 'COPILOT_CONDITION_READ_REQUIRED';
/** What the transcript keeps of a turn about a condition: what FloFi did, never what it read of a wallet or listed from one. */
const CONDITION_SUMMARY = { ASKED: 'Flofi asked for what is missing in a condition for an alert.', REFUSED: 'Flofi said which conditions it can watch.', FORM: 'Flofi pointed to the Automations form to finish a condition.', SAVED: 'Flofi said where a saved automation is edited.' } as const;
/** What a condition is read with. The owner's wallets are the connected ones; a chat channel knows none. */
const conditionContext = (state: CopilotConversation, env: CopilotEnvironment, language: CopilotLanguage): ConditionContext => {
  const solana = lendingOwner(env);
  return { language, timezone: env.timezone ?? 'UTC', now: env.now ?? Date.now(), facts: { ...env.conditionFacts, ...env.marketFacts?.research ? { research: env.marketFacts.research } : {} }, market: state.market ?? null,
    reads: { markets: env.conditionReads === true, portfolio: env.conditionReads === true && env.portfolioReads === true, tokens: env.marketReads === true },
    owners: [...env.wallet ? [{ namespace: 'eip155' as const, address: env.wallet }] : [], ...solana ? [{ namespace: 'solana' as const, address: solana }] : []] };
};
/** The proposal of a condition on screen that nobody created yet. */
const shownCondition = (state: CopilotConversation) => state.automation?.created === false && state.automation.input?.kind === 'PRICE_TRIGGER' ? state.automation.input : null;
/** One outcome of the reader as FloFi's reply, with the state it leaves. A lookup leaves the state as it was: the same message is read again with it. */
function conditionReply(value: ConditionAnswer, language: CopilotLanguage): { readonly reply: CopilotReply; readonly summary: string; readonly extra: Partial<CopilotConversation> } | { readonly reply: CopilotReply; readonly read: true } {
  if (value.kind === 'READ') {
    const { tokens, markets, portfolio } = value.lookup;
    // A token's own read is the one the market answers already make; it comes after the rest, so a surface that makes both ends with it.
    return { read: true, reply: markets.length || portfolio ? reply('ANSWER', '', { code: CONDITION_READ_CODE, conditionRead: { markets, portfolio } })
      : reply('ANSWER', '', { code: MARKET_READ_CODE, marketRead: { kind: 'RESEARCH', addresses: tokens.map(token => token.address), chains: tokens.map(token => token.chain) } }) };
  }
  if (value.kind === 'PROPOSAL') return { summary: COPILOT_TRANSCRIPT.proposed + value.input.name, extra: { automation: { input: value.input, created: false } },
    reply: reply('AUTOMATION_PROPOSAL', value.updated ? conditionCopy('UPDATED', language) : ASSIST_COPY[language].automationProposal, { automation: value.input, notes: value.notes ?? [] }) };
  // A question may name the person's positions or repeat what they hold, so what is read back later is what FloFi did (`recall`), never its text.
  if (value.kind === 'FORM') return { summary: CONDITION_SUMMARY.FORM, extra: {}, reply: reply('ANSWER', value.text, { recall: CONDITION_SUMMARY.FORM, topic: 'AUTOMATIONS', link: { path: value.path, label: conditionCopy('OPEN', language) } }) };
  return value.refused ? { summary: CONDITION_SUMMARY.REFUSED, extra: {}, reply: reply('UNSUPPORTED', value.text, { code: 'COPILOT_CONDITION_UNREAD', recall: CONDITION_SUMMARY.REFUSED }) }
    : { summary: CONDITION_SUMMARY.ASKED, extra: { conditionAsk: value.pending }, reply: reply('ANSWER', value.text, { options: value.options, recall: CONDITION_SUMMARY.ASKED, topic: 'AUTOMATIONS' }) };
}
/** A condition that only misses which token a name means: the name is searched as every other alert's is, and one exact token, or FloFi's list to choose from, comes back. */
function tokenOfCondition(value: ConditionAnswer, env: CopilotEnvironment, language: CopilotLanguage, again: (token: MarketTokenRef) => ConditionAnswer | null): ConditionAnswer | null | { readonly read: CopilotMarketRead } {
  const needs = value.kind === 'ASK' && value.pending && !value.pending.edit ? value.pending.needs : [], names = new Set(needs.map(need => need.params[0]));
  if (value.kind !== 'ASK' || !value.pending || !env.marketReads || !needs.length || needs.some(need => need.code !== 'TOKEN') || names.size !== 1 || !/^[A-Za-z][A-Za-z0-9.]{1,19}$/.test([...names][0] ?? '')) return value;
  const { pending } = value, name = [...names][0]!, found = marketMonitorSearch({ kind: 'SEARCH', name, chains: searchChains(pending.request), request: pending.request }, env.marketFacts, language);
  if ('read' in found) return { read: found.read };
  if ('token' in found) return again(found.token);
  if (!('text' in found)) return value;
  const written = (token: MarketTokenRef) => [...needs].sort((a, b) => b.at - a.at).reduce((text, need) => `${text.slice(0, need.at)}${token.address} on ${networkIdentity(token.chain ?? 'solana')?.name ?? ''}${text.slice(need.end)}`, pending.request);
  const choices = (found.choice?.candidates ?? []).map(({ position, token }) => ({ label: String(position + 1), request: written(token) }));
  return { ...value, text: found.text, options: choices.map(choice => choice.label), pending: { ...pending, choices } };
}
function conditionTurn(state: CopilotConversation, text: string, env: CopilotEnvironment, language: CopilotLanguage, given: ConditionAnswer | null, again: (ctx: ConditionContext) => ConditionAnswer | null = () => null): TurnStart | null {
  if (!given) return null;
  const ctx = conditionContext(state, env, language), value = tokenOfCondition(given, env, language, token => again({ ...ctx, market: { list: [token], ask: null, focus: [token] } }) ?? given);
  if (!value) return null;
  if ('read' in value) return { kind: 'LOCAL', reply: reply('ANSWER', '', { code: MARKET_READ_CODE, marketRead: value.read }), next: state };
  const said = conditionReply(value, language);
  return 'read' in said ? { kind: 'LOCAL', reply: said.reply, next: state } : answeredTurn(state, text, language, said.reply, said.summary, undefined, said.extra);
}
/** What a message says about the condition FloFi asked about or shows: an answer, a change, or null. */
function openConditionTurn(state: CopilotConversation, pending: ConditionPending | null, text: string, env: CopilotEnvironment, language: CopilotLanguage): TurnStart | null {
  const ctx = conditionContext(state, env, language), shown = shownCondition(state), answered = pending && conditionAnswered(text, pending, shown, ctx);
  if (answered) return conditionTurn(state, text, env, language, answered, own => conditionAnswered(text, pending!, shown, own));
  if (state.draft) return null;
  // "2" after a list of yields is one of the list: a bare value changes the proposal only while the proposal is the last thing FloFi said.
  const last = state.transcript.findLast(entry => entry.role === 'assistant')?.text ?? '', latest = last.startsWith(COPILOT_TRANSCRIPT.proposed) || last === MONITOR_SUMMARY.PROPOSED || pending?.edit === true;
  if (shown) return conditionTurn(state, text, env, language, conditionEdited(text, shown, ctx, { latest }), own => conditionEdited(text, shown, own, { latest }));
  // A saved automation is edited where its owner sees it, never from a message, and a bare number is never about it.
  const saved = state.automation?.created && state.automation.input?.kind === 'PRICE_TRIGGER' ? conditionEdited(text, state.automation.input, ctx, { latest: false }) : null;
  return saved?.kind === 'PROPOSAL' ? answeredTurn(state, text, language, reply('ANSWER', conditionCopy('SAVED', language),
    { topic: 'AUTOMATIONS', link: { path: '/app/automations', label: conditionCopy('PAGE', language) } }), CONDITION_SUMMARY.SAVED, undefined, { automation: state.automation! }) : null;
}
/** Whether a message is about a condition, so a surface that asks other readers first (the portfolio, the yields) leaves it to `startTurn`. */
export function aboutCondition(state: CopilotConversation, text: string, env: CopilotEnvironment, language: CopilotLanguage): boolean {
  return Boolean((state.conditionAsk || state.automation) && openConditionTurn({ ...state, conditionAsk: null }, state.conditionAsk ?? null, text, env, language)) || conditionRequest(text, conditionContext(state, env, language)) !== null;
}
// ── BUILD-FLOFI-POSITION-GUARDIAN-001 (P09): the person's Guardians ───────────────────────────────────────────────────────────────────────────
const GUARDIAN_READ_CODE = 'COPILOT_GUARDIAN_READ_REQUIRED';
/** What a Guardian message is read with. While a request of the person waits for an answer of its own, "it" and "yes" are about that one. */
function guardianGiven(state: CopilotConversation, env: CopilotEnvironment, language: CopilotLanguage): GuardianGiven {
  const solana = lendingOwner(env), key = portfolioKeyOf(env), open = Boolean(state.draft || state.batchQuestion), mine = state.guardians?.key === key, memory = mine ? open ? withoutLastGuardians(state.guardians) : state.guardians! : null;
  return { language, timezone: env.timezone ?? 'UTC', now: env.now ?? Date.now(), key, memory, ask: mine ? state.guardianAsk ?? null : null, cards: open || !mine ? [] : state.guardianCards ?? [], facts: env.guardianFacts ?? {},
    connected: [...env.wallet ? [{ namespace: 'eip155' as const, address: env.wallet.toLowerCase() }] : [], ...solana ? [{ namespace: 'solana' as const, address: solana }] : []] };
}
/** The Guardians shown last are no longer the last thing said: a number still means one of them where a Guardian is named, "it" no longer does. */
function withoutLastGuardians(guardians: GuardianMemory | null | undefined): GuardianMemory | null { if (!guardians?.last) return guardians ?? null; const { last: _last, ...rest } = guardians; void _last; return rest; }
/** Whether FloFi itself answers this message from the person's Guardians, and whether it only looks at them (`SEE`). With the agent, only an action (`readersRun`). */
export const asksGuardians = (state: CopilotConversation, text: string, env: CopilotEnvironment): 'SEE' | 'CHANGE' | null => env.guardianReads && readersRun(env) ? guardianMessage(text.trim(), guardianGiven(state, env, state.language)) : null;
/**
 * A message about the person's Guardians, answered by FloFi without a model (`guardian-chat.ts`): what is seen is written here, and what would change one is a card whose button its owner
 * presses. The transcript keeps only that it was shown.
 */
function guardianTurn(state: CopilotConversation, text: string, env: CopilotEnvironment, language: CopilotLanguage): TurnStart | null {
  if (!env.guardianReads) return null;
  const waiting = asksWaiting(text) && state.guardians?.key === portfolioKeyOf(env) ? state.guardians.waiting : undefined;
  if (waiting) return guardianCallTurn(state, text, env, language, [{ op: 'CREATE', guardians: waiting }], personWords(state));
  const outcome = guardianAnswer(text, guardianGiven(state, env, language));
  return outcome && guardianSaid(state, env, outcome, (value, extra, market) => answeredTurn(state, text, language, value, outcome.kind === 'SAY' ? outcome.recall : '', market, extra));
}
/**
 * BUILD-FLOFI-AI-ORCHESTRATION-001: what an agent asked of the person's Guardians, in closed calls: the same lists and cards, made of the fields and never of words (`guardianCalls`). `words`: the
 * person's own messages, only to tell their numbers from the model's. The cards on screen are what the calls point at, also while a request of theirs waits for an answer.
 */
function guardianCallTurn(state: CopilotConversation, text: string, env: CopilotEnvironment, language: CopilotLanguage, calls: readonly GuardianCall[], words: readonly string[]): TurnStart {
  // A surface that reads no Guardians says where they are, instead of an empty answer.
  if (!env.guardianReads) { const { text: elsewhere, link } = guardiansElsewhere(language); return answeredTurn(state, text, language, reply('ANSWER', elsewhere, { topic: 'AUTOMATIONS', link }), GUARDIAN_RECALL.ELSEWHERE, undefined); }
  const outcome = guardianCalls(calls, guardianGiven({ ...state, draft: null, batchQuestion: null }, env, language), words);
  return guardianSaid(state, env, outcome, (value, extra, market) => answeredTurn(state, text, language, value, outcome.kind === 'SAY' ? outcome.recall : '', market, extra));
}
function guardianSaid(state: CopilotConversation, env: CopilotEnvironment, outcome: GuardianOutcome, answered: (value: CopilotReply, extra: Partial<CopilotConversation>, market: null | undefined) => TurnStart): TurnStart {
  // The surface reads and answers this same message again; the open request, if any, is untouched.
  if (outcome.kind === 'READ') return { kind: 'LOCAL', reply: reply('ANSWER', '', { code: GUARDIAN_READ_CODE, guardianRead: outcome.read }), next: state };
  const { text, recall, markdown, options, link, ask, cards, prepared, refused: stopped } = outcome, listed = Boolean(outcome.memory?.ids.length || cards?.length), key = portfolioKeyOf(env);
  // A card or a question belongs to the wallets and the account it was made for, also when no Guardian was listed with it.
  const own = outcome.memory ?? (cards?.length || ask ? withoutLastGuardians(state.guardians?.key === key ? state.guardians : null) ?? { ids: [], key } : undefined);
  // What waits for a deposit waits through everything else that is said of Guardians, until it is on a card.
  const { waiting = state.guardians?.key === key ? state.guardians.waiting : undefined, ...listed_ } = own ?? {} as Partial<GuardianMemory>, left = waiting?.filter(item => !cards?.some(card => card.kind === 'DRAFT' && isWaiting(item, card.settings)));
  const memory: GuardianMemory | undefined = own && { ...listed_ as GuardianMemory, ...left?.length ? { waiting: left } : {} };
  const value = reply(stopped ? 'UNSUPPORTED' : 'ANSWER', text, { recall, topic: 'AUTOMATIONS', ...markdown ? { markdown } : {}, ...options?.length ? { options } : {}, ...link ? { link } : {}, ...memory ? { guardians: memory } : {}, ...cards?.length ? { guardianCards: cards } : {},
    ...prepared ? { guardianPrepared: prepared } : {} });
  // One list at a time is "the list", and one card is "it": what was numbered or proposed before this is neither any more.
  return answered(value, { guardians: memory ?? withoutLastGuardians(state.guardians?.key === key ? state.guardians : null), guardianAsk: ask ?? null, guardianCards: cards?.length ? cards : null, conditionAsk: null,
    ...listed ? { yields: null, portfolio: null, ...state.automation?.created === false ? { automation: null } : {} } : {} }, listed ? null : undefined);
}
/**
 * BUILD-FLOFI-STRATEGY-INTELLIGENCE-002: the person's portfolio against a target allocation, answered by FloFi from the snapshot the surface reads on request. The history keeps that it was shown, and the allocation itself,
 * which the person wrote: what they hold is in neither.
 */
function allocationTurn(state: CopilotConversation, env: CopilotEnvironment, language: CopilotLanguage, ask: AllocationAsk, answered: (value: CopilotReply, summary: string, extra: Partial<CopilotConversation>) => TurnStart): TurnStart {
  const read = env.portfolioReport, closed: Partial<CopilotConversation> = { guardianAsk: null, guardianCards: null, yields: null };
  if (!read) return { kind: 'LOCAL', reply: reply('ANSWER', '', { code: PORTFOLIO_READ_CODE, portfolioRead: true }), next: state };
  if (!read.ok) return read.code === 'PORTFOLIO_NO_ACCOUNT' ? answered(reply('ANSWER', portfolioConnectText({ ask: 'ALLOCATION' }, language), { topic: 'MARKET_DATA', ...env.canvasDrafts ? { options: [connectWalletOption(language)] } : {} }), PORTFOLIO_RECALL.WALLET, closed)
    : answered(reply('ANSWER', portfolioFailedText(read.code, language), { topic: 'MARKET_DATA' }), PORTFOLIO_RECALL.UNREAD, closed);
  const key = portfolioKeyOf(env), { text, recall, cards, link, memory, options } = allocationAnswer(ask, { report: read.report, signers: { evm: env.wallet, solana: env.verified?.solanaOwner ?? null }, memory: state.backtests?.portfolio, language, place: env.surface === 'WEB' ? 'WEB' : 'TELEGRAM', timezone: env.timezone ?? 'UTC', now: env.now ?? Date.now() });
  const backtests: BacktestMemory = memoryOf(scenariosOf(state.backtests), memory), guardians = cards.length ? { ids: [], key } : null;
  return answered(reply('ANSWER', text, { recall, topic: 'MARKET_DATA', ...env.surface === 'WEB' ? { markdown: true as const } : {}, backtests, ...options.length ? { options } : {}, ...link ? { link } : {}, ...guardians ? { guardianCards: cards, guardians } : {} }), recall, { ...closed, backtests, ...guardians ? { guardians, guardianCards: cards } : {} });
}
/** The person pressed a choice of a card: the answer to what was asked, with nothing of it written as a message of theirs. */
export function guardianChosenTurn(state: CopilotConversation, then: GuardianThen, env: CopilotEnvironment): TurnStart {
  // Opened by a link: nobody said anything here yet, so only FloFi's own line is kept.
  if (then.op === 'ALLOCATION') return allocationTurn(state, env, preferredLanguage(state, env) ?? state.language, then.ask, (value, summary, extra) => ({ kind: 'LOCAL', reply: value, next: { ...state, ...extra, transcript: bounded([...state.transcript, { role: 'assistant', text: summary }]) } }));
  const outcome = guardianChosen(then, guardianGiven(state, env, preferredLanguage(state, env) ?? state.language));
  return guardianSaid(state, env, outcome, (value, extra, market) => {
    const said: TranscriptEntry = { role: 'assistant', text: outcome.kind === 'SAY' ? outcome.recall : '' }, last = state.transcript.at(-1);
    return { kind: 'LOCAL', reply: value, next: { ...state, ...extra, ...market === null ? { market } : {}, transcript: bounded([...last?.role === 'assistant' ? state.transcript.slice(0, -1) : state.transcript, said]) } };
  });
}
/** The person changed a value on a card, or closed it: "make it 1.8" is about the card as it is now. */
export const guardianCardsShown = (state: CopilotConversation, cards: readonly GuardianCard[]): CopilotConversation => ({ ...state, guardianCards: cards.length ? cards : null });
/** The button of a card was pressed and these Guardians changed: they are what "it" means next. One just created is named by the rule it was saved as. */
export const guardiansSaved = (state: CopilotConversation, ids: readonly string[], key: string): CopilotConversation => {
  const { reopen, waiting } = state.guardians ?? {};
  return ids.length ? { ...state, guardians: { ids, ...ids.length === 1 ? { focus: ids[0]! } : {}, last: true, key, ...reopen ? { reopen } : {}, ...waiting ? { waiting } : {} } } : state;
};
const MARKET_EXECUTION_SUMMARY = { AMBIGUOUS: 'Flofi asked which token from the market data the user meant.',
  DECIMALS: 'Flofi said the market data did not state the decimals an exact token reference needs.' } as const;
/**
 * CG-005: a request to swap, buy, sell or bridge that names a token of this conversation's market data, resolved by FloFi to its exact mint(s)
 * (`market-execution.ts`) and handed to the existing authoring (`resolveIntent`): grounding, planning, the proposal, Review, wallet signing and
 * execution are unchanged, and nothing is applied, simulated or signed here. What FloFi's execution cannot serve is said as it is (no other token
 * in its place); a request that names no market token keeps its routing. Only on a surface that reads market data.
 */
function marketExecutionTurn(state: CopilotConversation, text: string, env: CopilotEnvironment, language: CopilotLanguage, previous: MarketOrderMemory | null): TurnStart | null {
  if (!env.marketReads) return null;
  const read = marketExecutionRead(text, state.market ?? null, previous);
  if (!read) return null;
  // The chat's reading of the message's language, then these requests' own Portuguese words ("Troque 10 USDC pelo segundo token").
  if (!preferredLanguage(state, env) && !messageLanguage(text)) language = marketRequestLanguage(text) ?? language;
  const m = copilotCopy(language), local = (result: Result): TurnStart => ({ kind: 'LOCAL', ...tallied(result, env) });
  const start: CopilotConversation = { ...withUser(closeSegment(state), text), ...state.languageSet ? {} : { language } };
  // What the transcript keeps of an answer naming market tokens: what FloFi did, never CoinGecko's names (they never reach a model).
  const said = (result: Result, summary: string): TurnStart => local({ ...result, next: { ...result.next, transcript: bounded([...start.transcript, { role: 'assistant', text: summary }]) } });
  // P04/P06: with the agent, a reference FloFi's own reading cannot resolve ("the 6th" of five, no list yet, a symbol two tokens share) is answered
  // by the agent from the same market memory, in context; its capability call is still resolved and checked by this engine.
  if (read.kind === 'UNSUPPORTED') return env.agent ? null : local(refused(start, m, marketExecutionUnsupportedText(read.reason, language)));
  if (read.kind === 'AMBIGUOUS') return said(question(start, m, marketExecutionAmbiguous(read.candidates, language).text, [], null), MARKET_EXECUTION_SUMMARY.AMBIGUOUS);
  const { order, tokens, kept } = read, next: CopilotConversation = { ...start, marketOrder: { ...order, tokens } }, buy = order.direction === 'BUY';
  const network = marketTokenNetwork(tokens[0]!);
  if (!network) return local(refused(start, m, marketExecutionUnsupportedText('NETWORK_CONFLICT', language)));
  const references: string[] = [];
  // A swap between two market tokens is a same-network swap: only a bridge leg may carry an uncatalogued contract (checked on chain at Simulate).
  const bridged = order.crossChain && order.direction !== 'PAIR';
  for (const token of tokens) {
    const reference = marketStrategyAsset(token, bridged);
    if (!reference) {
      if (network === 'SOLANA' && token.decimals == null)
        return said(refused(next, m, marketDecimalsText(token, language)), MARKET_EXECUTION_SUMMARY.DECIMALS);
      return local(refused(start, m, marketExecutionUnsupportedText(marketAssetFailure(token, bridged), language)));
    }
    references.push(reference);
  }
  const keptFields = (asset: CarriedField, network: CarriedField): CarriedField[] =>
    kept.map(field => field === 'amount' ? 'amount' : field === 'asset' ? asset : network);
  let actions: CopilotAction[], carried: CarriedField[];
  if (order.direction === 'PAIR') {
    // One swap between two exact assets on the same chain.
    actions = [{ type: 'SWAP', network, inputAsset: references[0]!, outputAsset: references[1]!, amount: order.amount, slippageBps: null }];
    carried = ['network', 'inputAsset', 'outputAsset', ...keptFields('inputAsset', 'network')];
  } else if (!order.crossChain) {
    // Reuse the canonical swap planner, including native ETH, WETH9 and Jupiter.
    actions = references.map(reference => ({ type: 'SWAP', network, inputAsset: buy ? order.asset : reference, outputAsset: buy ? reference : order.asset,
      amount: order.amount, slippageBps: null }));
    carried = ['network', buy ? 'outputAsset' : 'inputAsset', ...keptFields(buy ? 'inputAsset' : 'outputAsset', 'network')];
  } else if (buy) {
    // Universal bridge with an explicit destination asset, subject to an executable route at Simulate.
    actions = references.map(reference => ({ type: 'BRIDGE', sourceNetwork: order.network, destinationNetwork: network, asset: order.asset, outputAsset: reference,
      amount: order.amount, slippageBps: null, routing: null, recipient: null }));
    carried = ['destinationNetwork', 'outputAsset', ...keptFields('asset', 'sourceNetwork')];
  } else {
    if (!order.network) return local(refused(next, m, marketSellText(language)));
    // The asset that arrives is named by the person, never defaulted by a symbol lookup on the destination network.
    if (!order.asset) return local(refused(next, m, marketSellAssetText(language)));
    actions = references.map(reference => ({ type: 'BRIDGE', sourceNetwork: network, destinationNetwork: order.network, asset: reference, outputAsset: order.asset,
      amount: order.amount, slippageBps: null, routing: null, recipient: null }));
    carried = ['sourceNetwork', 'asset', ...keptFields('outputAsset', 'destinationNetwork')];
  }
  const intent: CopilotIntentV2 = actions.length === 1 ? { version: '2', language, kind: 'ACTION', action: actions[0]!, reuse: null }
    : { version: '2', language, kind: 'COMPOSITION', actions };
  return local(resolveIntent(intent, next, env, null, { market: { carried, tokens, kept } }));
}
function assistTurn(state: CopilotConversation, text: string, env: CopilotEnvironment, language: CopilotLanguage, monitoring = false): TurnStart | null {
  const a = ASSIST_COPY[language], draft = state.draft;
  // An answer to FloFi's open question always wins over an explanation (a slot value is never read as a concept): a value it reads, one of its own
  // buttons ("Across", a saved name, "Arbitrum One"), or a bare amount for an amount question.
  if (draft && (answerDraftField(draft.intent, draft.expected ?? [], text) || [...draft.shown ?? [], ...draft.options.map(option => option.label)].some(label => normalize(label) === normalize(text))
    || ((draft.amountFill || draft.depositFill) && bareAmount(text)) || (draft.intent.kind === 'POSITION' && readPositionAnswer(text) !== null))) return null;
  const followUp = state.concept ? conceptFollowUp(text) : null, term = followUp ? null : termQuestion(text), asked = followUp || term ? null : conceptQuestion(text);
  // A04: what one of FloFi's own operations means ("O que significa supply?"): FloFi's short definition; the related concept keeps the follow-ups.
  if (term) {
    const defined = termAnswer(term, language), options = defined.concept ? answerConcept(defined.concept, { language, workflowSteps: env.facts.steps }).options : [];
    return { kind: 'LOCAL', reply: withDraftReminder(reply('ANSWER', defined.text, { options: [...options], topic: 'CONCEPT' }), state, language),
      next: aside(state, text, a.explained(term.toLowerCase(), 'STANDARD'), { concept: defined.concept ? { id: defined.concept, level: 'STANDARD', protocol: null } : null }) };
  }
  if (!followUp && !asked) {
    // CG-008: a request to monitor a token of this conversation is the market monitoring path's (never an automation FAQ or a platform answer).
    if (monitoring) return null;
    const automated = automationTurn(state, text, env, language);
    if (automated) return automated;
    // "Como conecto minha Phantom?", "onde vejo minhas automações?": FloFi's own guide to its screens, never a change.
    const topic = matchPlatformTopic(text);
    if (!topic) return null;
    return { kind: 'LOCAL', reply: withDraftReminder(platformReply(topic, language, env), state, language), next: aside(state, text, `Flofi answered how to use FloFi (${topic}).`) };
  }
  let id: ConceptId, level: ConceptLevel = 'STANDARD', protocol: ConceptProtocol | null = null, workflow = false;
  if (followUp && state.concept) {
    id = state.concept.id;
    if (followUp.kind === 'LEVEL') level = followUp.level === 'SIMPLE' && state.concept.level === 'SIMPLE' ? 'EXAMPLE' : followUp.level;
    else if (followUp.kind === 'PROTOCOL') protocol = followUp.protocol;
    else { level = state.concept.level; protocol = state.concept.protocol; workflow = true; }
  } else id = asked!;
  const answer = conceptReply(env, language, id, level, protocol, workflow);
  return { kind: 'LOCAL', reply: withDraftReminder(answer.reply, state, language),
    next: aside(state, text, a.explained(conceptName(id, 'EN'), workflow ? 'WORKFLOW' : protocol ?? level), { concept: answer.concept }) };
}
/** The user's answer to FloFi's optional offer to save a typed address; null when the message is about something else (the offer is dropped). */
function answerRecipientOffer(state: CopilotConversation, offer: RecipientOffer, text: string, language: CopilotLanguage, env: CopilotEnvironment): TurnStart | null {
  const a = ASSIST_COPY[language], answer = recipientOfferAnswer(text);
  const local = (value: CopilotReply, next: CopilotConversation): TurnStart => ({ kind: 'LOCAL', reply: value, next });
  if (answer?.kind === 'DECLINE')
    return local(reply('ANSWER', a.recipientDeclined), aside({ ...state, recipientOffer: null, recipientDeclined: [...state.recipientDeclined ?? [], offer.address].slice(-16) },
      text, 'Flofi did not save the address.'));
  // While FloFi waits for a name, a new request or an address is read as itself (the offer is dropped), never saved as the name.
  if (!answer && (!offer.naming || requestLikeName(text))) return null;
  const written = answer?.kind === 'ACCEPT' ? answer.label : offer.naming ? text.trim() : null;
  if (written === null) return local(reply('CLARIFICATION', a.recipientName(offer.suggestion), { options: offer.suggestion ? [offer.suggestion] : [] }),
    aside({ ...state, recipientOffer: { ...offer, naming: true } }, text, 'Flofi asked for a name for the address.'));
  const label = savedRecipientLabel(written);
  if (!label) return local(reply('CLARIFICATION', a.recipientLabelInvalid, { options: offer.suggestion ? [offer.suggestion] : [] }),
    aside({ ...state, recipientOffer: { ...offer, naming: true } }, text, 'Flofi asked for another name.'));
  if ((env.recipients ?? []).some(recipient => recipientLabelKey(recipient.label) === recipientLabelKey(label)))
    return local(reply('CLARIFICATION', a.recipientLabelTaken(label), { options: [] }), aside({ ...state, recipientOffer: { ...offer, naming: true } }, text, 'Flofi asked for another name.'));
  return local(reply('ANSWER', a.recipientSaving(label), { recipientSave: { label, address: offer.address, ecosystem: offer.ecosystem } }),
    aside({ ...state, recipientOffer: null }, text, 'Flofi saved the address under a name the user chose.'));
}

/** No change: the base of an edit FloFi reads itself (only the fields the user named are set). */
const NO_CHANGES: CopilotChanges = { amount: null, slippageBps: null, network: null, destinationNetwork: null, inputAsset: null, outputAsset: null, recipient: null, routing: null,
  deposits: [], rangeUnit: null, lower: null, upper: null };
/**
 * BUILD-FLOFI-PRODUCT-RELIABILITY-REVENUE-001 (A03): an amount edit of a step the user named in their own words, resolved by the engine exactly as an
 * interpreted EDIT (the same target rules, grounding, exact grammar and refusals) without a model. An amount that reads two ways is asked about;
 * a token written after the amount that is not the step's own is not an amount change, so the normal flow reads it (null).
 */
function stepEditTurn(state: CopilotConversation, text: string, edit: StepEdit, env: CopilotEnvironment): TurnStart | null {
  const language = preferredLanguage(state, env) ?? detectLanguage(text) ?? state.language, m = copilotCopy(language);
  const next = { ...withUser(state, text), language };
  const intent: Extract<CopilotIntentV2, { kind: 'EDIT' }> = { version: '2', language, kind: 'EDIT', target: edit.target, changes: NO_CHANGES };
  if (edit.kind === 'AMBIGUOUS_AMOUNT')
    return { kind: 'LOCAL', ...question(next, m, STEP_EDIT_COPY[language].amountReadsTwoWays(edit.written, edit.readings), edit.readings,
      { intent, amountFill: false, snapshot: snapshotOf(env), options: edit.readings.map(value => ({ label: value, fill: { kind: 'ACTION', patch: { amount: value } } })) }) };
  if (edit.asset) {
    const resolution = resolveTarget(edit.target, 'EDIT', intent, next, env), base = resolution.ok ? stepAction(resolution.resolved.step) : null;
    const action = base && !base.composition ? base.actions[0] : null;
    const spent = action && 'inputAsset' in action ? action.inputAsset : action && 'asset' in action ? action.asset : null;
    if (resolution.ok && (!spent || spent.toLowerCase() !== edit.asset)) return null;
  }
  return { kind: 'LOCAL', ...tallied(resolveIntent({ ...intent, changes: { ...NO_CHANGES, amount: edit.amount } }, next, env, null, {}), env) };
}
/**
 * A05: a question the model classified about the simulation (or a cost or market value) is answered from the current revision's verified simulation
 * facts when the surface knows them (`facts.simulation.details`); null otherwise (FloFi's general answer stands).
 */
function simulationAnswer(topic: CopilotQuestionTopic, latest: string, env: CopilotEnvironment, language: CopilotLanguage): { readonly text: string; readonly notes: readonly string[] } | null {
  const details = env.facts.simulation.details;
  if (!details || !['SIMULATION', 'MARKET_DATA', 'OTHER', 'EXECUTION_FLOW'].includes(topic)) return null;
  const read: ReadOnlyQuestion | null = readOnlyQuestion(latest) ?? (topic === 'SIMULATION' ? { kind: 'SIMULATION', target: null, amount: null } : null);
  if (!read || read.kind === 'WORKFLOW' || read.kind === 'STEP') return null;
  const answered = answerReadOnly(read, details, env.facts.steps, language, env.now);
  return { text: answered.text, notes: [...answered.notes, language === 'PT' ? 'Somente leitura: nada foi proposto, alterado, assinado ou executado.' : 'Read only: nothing was proposed, changed, signed or executed.'] };
}

/**
 * BUILD-FLOFI-AGENTIC-INTELLIGENCE-001: the fields of an agent's capability call. The interpreter's rule was that a value becomes part of a proposal
 * only when it is a literal word of the open request, unless FloFi carried it from a step it resolved itself. That rule made "make it 20", "the
 * same amount", "half of that" and every value the user stated two turns earlier fail. With the agent, a typed value is the model's reading of the
 * whole conversation, validated like any other (catalog, network, grammar, limits) and shown in a proposal the user must apply, review and sign.
 * So every field counts as settled EXCEPT an address: a recipient or beneficiary is "carried" only when FloFi really carried it from a step, and is
 * otherwise still required to be in the user's own words (`Grounding.addressText`) or among their saved recipients.
 */
/** A token written as its on-chain identity (`0x…`, `0x…@18`, a mint, `mint@6`) instead of a catalog symbol or name. */
const RAW_TOKEN_IDENTITY = /^(?:0x[0-9a-fA-F]{40}|[1-9A-HJ-NP-Za-km-z]{32,44})(?:@[0-9]{1,3})?$/;
/** Every asset an action names, with the field FloFi may have carried it in: its own asset fields and each deposit of a position. */
const assetValuesOf = (action: CopilotAction): readonly (readonly [field: string, value: unknown])[] => [
  ...Object.entries(action).filter(([field]) => /asset$/i.test(field)),
  ...'deposits' in action && Array.isArray(action.deposits) ? action.deposits.map(deposit => ['deposits', (deposit as { asset?: unknown }).asset] as const) : []];
class TrustedFields extends Set<CarriedField> {
  override has(field: CarriedField): boolean { return (field !== 'recipient' && field !== 'beneficiary') || super.has(field); }
}

// ── Turns ────────────────────────────────────────────────────────────────────────────────────────────────────────────
/** Starts a user turn: a local answer (input refused, secret, or a reply to Flofi's own question) or a request for the model. */
export const DRAFT_DISMISSED = { PT: 'Descartei o pedido pendente.', EN: 'I dismissed the pending request.' } as const;
/**
 * BUILD-FLOFI-AI-ORCHESTRATION-001: whether a reply says that the open request was dropped, with the agent (which keeps the conversation) or without it. A surface
 * that still shows a proposal adds that it did not change; `DRAFT_DISMISSED` alone also marks where a conversation without the agent starts over.
 */
export const saysRequestDropped = (text: string): boolean => [DRAFT_DISMISSED, { EN: AGENT_COPY.EN.dropped, PT: AGENT_COPY.PT.dropped }].some(said => text === said.EN || text === said.PT);

/** What a cancellation may name, and the words of the open request that make it that request (a pool, a swap…), never another one. */
const DISMISSED_SUBJECTS: readonly (readonly [RegExp, RegExp])[] = [
  [/^(?:pools?|liquidity|liquidez|lp)$/, /\b(?:pools?|liquidity|liquidez|lp)\b/],
  [/^(?:swap|troca|compra|venda|purchase|sale)$/, /\b(?:swap|troca|trocar|compra|comprar|venda|vender|buy|sell)\b/],
  [/^(?:bridge|ponte)$/, /\b(?:bridge|ponte)\b/],
  [/^(?:transfer|transferencia|envio|payment|pagamento)$/, /\b(?:transfer|transferencia|transferir|envio|enviar|envia|send|pay|payment|pagamento|pagar)\b/],
  [/^(?:deposit|deposito|supply|emprestimo|lending)$/, /\b(?:deposit|deposito|depositar|supply|emprestimo|lend|lending)\b/]];
const DISMISS_LEAD = '(?:(?:ok|okay|please|por favor|na verdade|actually|pode|quero|gostaria de|vamos|you can|can you|i want to|i would like to|i d like to|let s|lets) )*';
const DISMISS_VERB = new RegExp(`^${DISMISS_LEAD}(?:cancel|discard|dismiss|drop|forget|stop|never mind|nevermind|cancela(?:r)?|cancele|descarta(?:r)?|descarte|esquece(?:r)?|esqueca|desisti|desistir|deixa (?:pra|para) la)(?: (.+))?$`);
const DISMISS_WISH = /^(?:(?:please|por favor|ok|okay|na verdade|actually) )*(?:i (?:don t|dont|do not|no longer) want|nao quero mais)(?: (.+))?$/;
/**
 * P04: the person's own words that end FloFi's open question ("não quero mais a pool de NVDA", "pode cancelar o pedido"). It closes only an unfinished
 * request, so every word must be the request itself: anything else (another subject, an automation, a transaction, a new wish) is left to be read as usual.
 */
const DISMISS_COURTESY = /^(?:please|por favor|now|agora|anymore|any more|thanks|thank you|obrigad[oa]|ok|okay)$/;
/** A request of several steps ("troque … e depois envie …"): naming one of them does not end the others. */
const DISMISS_SEQUENCE = /\b(?:depois|then|em seguida|after that|afterwards)\b/;
const DISMISS_PAIR = /\b([a-z0-9.]+) (?:por|para|pra|em|for|to|into) ([a-z0-9.]+)\b/;
function dismissesDraft(text: string, state: CopilotConversation): boolean {
  // What follows the cancellation in the same message is a new request ("cancela, troca ETH por USDC") unless it is a courtesy or cancels too.
  const clauses = text.split(/[,;:.!?\n]+(?=\s|$)/).map(foldText).filter(Boolean), dismisses = (clause: string) => DISMISS_VERB.test(clause) || DISMISS_WISH.test(clause);
  const at = clauses.findIndex(dismisses);
  if (at >= 0 && clauses.slice(at + 1).some(clause => !DISMISS_COURTESY.test(clause) && !(dismisses(clause) && dismissesDraft(clause, state)))) return false;
  const words = at >= 0 ? clauses.slice(0, at + 1).join(' ') : foldText(text), verb = DISMISS_VERB.exec(words), match = verb ?? DISMISS_WISH.exec(words);
  if (!match) return false;
  const rest = (match[1] ?? '').replace(/(?:^| )(?:anymore|any more|please|por favor|agora|now)(?= |$)/g, '').trim();
  if (!rest || /^(?:it|that|this|isso|isto|tudo|everything)$/.test(rest)) return true;
  const subject = foldText([...state.segment, state.draft?.grounding ?? '', state.draft?.question ?? '', state.batchQuestion ? 'transfer' : ''].join(' '));
  const said = new Set(subject.split(' ')), own = foldText(state.segment.join(' '));
  // The same tokens the other way round are another swap, never the open one.
  const pair = DISMISS_PAIR.exec(rest);
  if (pair && new RegExp(`\\b${pair[2]!.replaceAll('.', '\\.')} (?:por|para|pra|em|for|to|into) ${pair[1]!.replaceAll('.', '\\.')}\\b`).test(own)) return false;
  let named = false, swaps = 0;
  for (const word of rest.split(' ')) {
    if (/^(?:request|draft|pedido|rascunho)$/.test(word)) { named = true; continue; }
    const kind = DISMISSED_SUBJECTS.find(([noun]) => noun.test(word));
    if (kind) {
      if (!kind[1].test(subject)) return false;
      if (kind === DISMISSED_SUBJECTS[1] && ++swaps > 1) return false; // "esquece a troca compra ETH": the second one is a new request.
      if (DISMISS_SEQUENCE.test(own) && DISMISSED_SUBJECTS.some(other => other !== kind && other[1].test(own))) return false;
      named = true; continue;
    }
    if (/^(?:the|my|this|that|a|o|meu|minha|esse|essa|este|esta|de|da|do|of|for|with|com|fazer|criar)$/.test(word) || verb && /^(?:to|para)$/.test(word)) continue;
    // A token or network of the request ("a pool de USDG/NVDA"). A new wish in the same message is never dropped with it.
    if (/^(?:quero|want|mas|but|prefiro|e|and)$/.test(word) || !said.has(word)) return false;
  }
  return named;
}

export function startTurn(current: CopilotConversation, raw: string, env: CopilotEnvironment): TurnStart {
  // A proposal that repeats an amount of a workflow FloFi prepared is only spoken of in that one.
  const start = readTurn(current.referents.some(item => item.within) ? { ...current, referents: current.referents.filter(item => !item.within || item.within === env.workflow.workflowId) } : current, raw, env);
  return start.kind === 'LOCAL' ? sealed(stillAsking(start, current.marketMonitor, current.market), env) : start;
}
/** What a fallback reading leaves as it found it: the questions open for the next message, and what a word or the reply language is to mean from now on. */
const LEFT_BY_A_READ = ['draft', 'batchQuestion', 'batchHold', 'conditionAsk', 'marketMonitor', 'guardianAsk', 'recipientOffer', 'offer', 'automation', 'aliases', 'adapted', 'suppressed', 'languageSet'] as const;
/**
 * BUILD-FLOFI-AI-ORCHESTRATION-001: the model could not answer (`text` is the message it was given, `state` the conversation before it). FloFi's own readers read
 * the message once, as they do without an agent, and their answer is used only when it is a read: a report, a list, an explanation, or the read-only request
 * that will make one. A proposal, a draft, an alert, a saved recipient, or a question that would start one is the person's to ask again, not a second reading's to
 * guess: null, and the surface says that the assistant did not answer. The surface gives the facts the answer asks for and calls it again, as for any local answer.
 */
export function localReadFallback(state: CopilotConversation, text: string, env: CopilotEnvironment): TurnStart | null {
  // "No" or "20" answers what the assistant asked last, which only it can go on with: FloFi has nothing to read in it.
  if (typeof text === 'string' && bareReply(text)) return null;
  const start = startTurn(state, text, { ...env, agent: false, structured: true });
  if (start.kind !== 'LOCAL') return null;
  const { reply: said, next } = start;
  if (said.kind !== 'ANSWER' || said.command || said.drafts || said.automation || said.manage || said.recipientSave || said.memory || said.offer || said.dismiss || said.guardianPrepared || said.guardianCards?.length || said.pool || said.conditionRead) return null;
  if (said.automations || said.learning?.observations?.length || LEFT_BY_A_READ.some(key => JSON.stringify(next[key] ?? null) !== JSON.stringify(state[key] ?? null))) return null;
  // The choice about an automation stays open too: its buttons are still there.
  return state.rulesAsk ? { ...start, next: { ...next, rulesAsk: state.rulesAsk } } : start;
}
/**
 * BUILD-FLOFI-AI-ORCHESTRATION-001: what the surface said itself (a journey step, an account change, a page it opened), kept in the history a model reads, so
 * "did it work?" has something to be about. `summary` is FloFi's own content-free line in English: what was done, never whose, how much or where (an address or a
 * figure from a balance left in it is masked here all the same). A message that holds a secret is not kept at all; the open request and FloFi's question about it stay as they are.
 */
export function noteSurfaceReply(state: CopilotConversation, userText: string, summary: string): CopilotConversation {
  const text = userText.trim(), line = redact(withoutFigures(summary.trim(), state.derived ?? []));
  if (!line || keptFromModels(text)) return state;
  const said = text && text.length <= COPILOT_LIMITS.maxUserMessageLength && !hasUnsafeCharacters(text) ? [{ ...userEntry(text), agent: true as const }] : [];
  return { ...state, transcript: bounded([...state.transcript, ...said, { role: 'assistant', text: line }]) };
}
/**
 * FloFi's question about a token's alert or purchase stays open behind an answer about something else ("quanto é a taxa?"), as an open request does. A question of the answer's own is what the next message
 * is about, and so are other tokens it listed or read, and anything it proposed.
 */
function stillAsking<T extends Result>(turn: T, asking: MonitorPending | null | undefined, market: MarketContext | null | undefined): T {
  const { reply: said, next } = turn, about = (Object.values(MONITOR_SUMMARY) as readonly string[]).includes(next.transcript.at(-1)?.text ?? '');
  // A purchase it proposed is still on the page, and a question of FloFi's is not one.
  const open = asking?.purchase?.proposed ? next.automation?.created === false : !next.automation;
  return !asking || !open || said.kind !== 'ANSWER' || about || said.marketRead || said.conditionRead || [said.text, ...said.notes].some(line => /\?\s*$/.test(line)) || said.options.length || JSON.stringify(next.market ?? null) !== JSON.stringify(market ?? null) || next.marketMonitor || next.draft || next.conditionAsk || next.guardianAsk || next.guardianCards?.length ? turn
    : { ...turn, next: { ...next, marketMonitor: asking } };
}
function readTurn(current: CopilotConversation, raw: string, env: CopilotEnvironment): TurnStart {
  let state = current;
  // Drop wallet-derived follow-ups before extracting any references for this turn.
  const holdings = state.market?.portfolio, subject = subjectNow(state, env);
  if (holdings && (holdings.key !== undefined ? holdings.key !== portfolioKeyOf(env) : !portfolioOwnerMatches(holdings, copilotLendingOwner(env.verified), env.wallet))) {
    state = { ...state, market: null, marketOrder: null, marketMonitor: null,
      ...state.draft?.extras?.market ? { draft: null } : {},
      ...state.automation?.created === false ? { automation: null } : {} };
  }
  // A05: the report shown last is the subject of this message only; what this message is about decides the next one's.
  if (state.portfolio) state = { ...state, portfolio: null };
  // CG-005: the last market order serves the next message only ("use 25 USDC instead"); any other turn ends it (its own question still open keeps it).
  const marketOrder = state.marketOrder ?? null;
  if (marketOrder && !state.draft?.extras?.market) state = { ...state, marketOrder: null };
  // CG-008: FloFi's last question about a market monitoring serves the next message only.
  const monitorPending = state.automation?.created && state.marketMonitor?.purchase?.proposed ? null : state.marketMonitor ?? null;
  if (state.marketMonitor) state = { ...state, marketMonitor: null };
  // BUILD-CHAT-LEARNING-002: a new conversation starts in the language this identity usually writes in (a starting point; its own words decide after).
  const hint = env.learning?.languageHint;
  if (hint && !state.transcript.length && !state.languageSet && state.language !== hint) state = { ...state, language: hint };
  const language = preferredLanguage(state, env) ?? state.language;
  const text = typeof raw === 'string' ? asOffered(state, raw.trim()) : '', m = copilotCopy(language);
  if (!text || text.length > COPILOT_LIMITS.maxUserMessageLength || hasUnsafeCharacters(text))
    return { kind: 'LOCAL', reply: reply('FAILED', failureText('COPILOT_INPUT_INVALID', language)), next: state };
  // No model runs for a secret, so its language comes from the conversation or from the Portuguese wording that matched.
  if (looksSecret(text)) return { kind: 'LOCAL', reply: reply('UNSUPPORTED', /chaves?\s+privad|frases?\s+(?:semente|secreta|de\s+recupera)|palavras\s+secretas/i.test(text)
    ? copilotCopy('PT').secret : m.secret), next: state };
  // Like the secret refusal above, this reply creates nothing and discards nothing: open questions and drafts stay as they were.
  if (requestsPrivacy(text)) return { kind: 'LOCAL', reply: reply('UNSUPPORTED', privacyUnavailable(messageLanguage(text) ?? language)), next: state };
  // BUILD-FLOFI-AI-ORCHESTRATION-001: from here on, `readers` says whether FloFi reads phrases in this message, and `bare` that it is only a value: with the agent,
  // what answers FloFi's own open question. Everything else the person typed goes to the model unread.
  const readers = readersRun(env), bare = !readers && bareReply(text), choosing = Boolean(state.rulesAsk);
  if (state.rulesAsk) {
    const chosen = rulesChosen(state, text, env, language);
    // A lookup answers this same message again, so the choice stays open until then.
    if (chosen) return chosen.kind === 'LOCAL' && readsMore(chosen.reply) ? { ...chosen, next: current } : chosen;
    state = { ...state, rulesAsk: null };
  }
  if (readers && (state.draft || state.batchQuestion) && dismissesDraft(text, state)) {
    const spoken = state.languageSet ?? messageLanguage(text) ?? language;
    // An agent keeps the conversation: "the same network" said next still has one.
    if (env.agent) return { kind: 'LOCAL', reply: reply('ANSWER', AGENT_COPY[spoken].dropped), next: droppedDraft(state, text, AGENT_COPY[spoken].dropped) };
    const said = DRAFT_DISMISSED[spoken];
    // Keep the visible log. End the clarification and its model context before any remote interpretation.
    return { kind: 'LOCAL', reply: reply('ANSWER', said), next: { ...closeSegment(state), marketOrder: null, transcript: [] } };
  }
  if (state.draft?.question && (readers ? resumeRequest(text) : [ASSIST_COPY.EN.resumeOption, ASSIST_COPY.PT.resumeOption].some(label => label === text)) && !contextChange(state.draft.snapshot, snapshotOf(env))) {
    const draft = state.draft;
    return { kind: 'LOCAL', reply: reply('CLARIFICATION', ASSIST_COPY[language].resumed(state.draft.question), { options: draft.shown ?? draft.options.map(option => option.label), ...draft.line !== undefined ? { recall: draft.line } : {} }),
      next: aside(state, text, askedLine(draft), { concept: null }) };
  }
  const catalogQuestion = readers ? swapCatalogQuestion(text) : null;
  if (catalogQuestion) return { kind: 'LOCAL', reply: reply('ANSWER',
    swapCatalogAnswer(activeNetworkScope(), catalogQuestion, preferredLanguage(state, env) ?? messageLanguage(text) ?? language)), next: current };
  // BUILD-CHAT-LEARNING-001: FloFi's memory offer, then statements about the user's own vocabulary — deterministic, local, never sent to the model.
  if (env.learning) {
    // BUILD-CHAT-LEARNING-002: FloFi no longer offers to remember; only its confirmation before erasing everything is still answered.
    if (state.offer && state.offer.action.op !== 'FORGET_ALL') state = { ...state, offer: null };
    if (state.offer) {
      const yes = isYes(text) ? true : isNo(text) ? false : null;
      if (yes !== null) return { kind: 'LOCAL', ...answerOffer(state, state.offer, yes, language) };
      state = { ...state, offer: null };
    }
    const statement = readers ? parseMemoryStatement(text) : null;
    // FloFi answers in the language the statement was written in, unless the user chose a reply language (a language statement: the new one).
    // A09 (replaces the P0 "follows the screen" answer): with an interface language, "reply in English" holds for this conversation, whatever the
    // screen shows; it is not saved as a preference.
    if (statement?.kind === 'LANGUAGE' && (env.interfaceLanguage || env.replyLanguage))
      return { kind: 'LOCAL', reply: reply('ANSWER', learningCopy(statement.language).language(statement.language)),
        next: { ...state, offer: null, languageSet: statement.language, language: statement.language } };
    if (statement) return { kind: 'LOCAL', ...memoryTurn(state, statement, env.learning, statement.kind === 'LANGUAGE' ? statement.language
      : preferredLanguage(state, env) ?? statement.said) };
  }
  // BUILD-FLOFI-UNIFIED-COPILOT-001: FloFi's optional offer to save a typed address is answered by its buttons or words; anything else drops it.
  const assistLanguage = preferredLanguage(state, env) ?? messageLanguage(text) ?? questionLanguage(text) ?? state.language;
  if (state.recipientOffer) {
    // With the agent, its buttons and a plain yes or no: "save it as Ana and send her 10" is the model's, which has a tool for each.
    const own = readers || YES.test(text) || NO.test(text) || text === state.recipientOffer.suggestion || [ASSIST_COPY.EN, ASSIST_COPY.PT].some(copy => text === copy.recipientSaveOption || text === copy.recipientNotNowOption);
    const offered = own ? answerRecipientOffer(state, state.recipientOffer, text, assistLanguage, env) : null;
    if (offered) return offered;
    state = { ...state, recipientOffer: null };
  }
  // BUILD-FLOFI-PRODUCT-RELIABILITY-REVENUE-001 (R09–R12): FloFi's open question about a Batch Payment edit is answered locally; anything else drops it.
  if (state.batchHold) {
    const held = batchHoldTurn(state, text, env, assistLanguage);
    if (held) return held;
    state = { ...state, batchHold: null };
  }
  // "Me avise quando o gas ..." is few words, and the words of a condition say its language when nothing else does.
  const conditionSpoken = conditionSpokenIn(state, text, env);
  // P09: right after a Guardian answer, a question about one or a card of one, "it", "the 2nd", "1.8" and "yes" are about that. Any other message leaves it behind.
  if (state.guardians && state.guardians.key !== portfolioKeyOf(env)) state = { ...state, guardians: null, guardianAsk: null, guardianCards: null };
  const guarding = Boolean(state.guardians?.last || state.guardians?.reopen || state.guardians?.waiting && asksWaiting(text) || state.guardianAsk || state.guardianCards?.length), followed = guarding && (readers || bare && state.guardianAsk) ? guardianTurn(state, text, env, conditionSpoken) : null;
  if (followed) return followed;
  // With the agent, what is on screen stays until its answer says what the message is about ("make it 1.8" is about a card; `agentFinished`). FloFi's own answers below leave it behind.
  const cards = env.agent && guarding ? { guardians: state.guardians ?? null, guardianCards: state.guardianCards ?? null } : null;
  state = withoutGuardianTurn(state);
  // C04: FloFi's question about a condition, or the condition on screen, is what a short answer or a change is about. Any other message leaves the question behind.
  const conditionAsked = state.conditionAsk ?? null, about = (readers || bare && conditionAsked) && (conditionAsked || state.automation) ? openConditionTurn({ ...state, conditionAsk: null }, conditionAsked, text, env, conditionSpoken) : null;
  // A lookup answers this same message again, so the question stays open until then.
  if (about) return about.kind === 'LOCAL' && (about.reply.conditionRead || about.reply.marketRead) ? { ...about, next: current } : about;
  if (conditionAsked) state = { ...state, conditionAsk: null };
  // A fresh purchase cannot answer an older draft's amount or inherit its carried slots.
  if (readers && state.draft && purchaseSlots(text)) state = closeSegment(state);
  // "Yes" to the one token FloFi just listed picks it (`marketMonitorTurn` below).
  const answered = monitorPending?.choice?.candidates.length === 1 && YES.test(text) ? null : yesOrNo(state, text, env, m);
  if (answered && !('pick' in answered)) return answered;
  // BUILD-FLOFI-UNIFIED-COPILOT-001: going back to the open request, a DeFi concept and its follow-ups are answered locally (no model, no change).
  // CG-008: a request to monitor a Solana token of this conversation (by its exact mint), read once (on the checked message) on a surface that
  // reads market data.
  const asked = !answered && env.marketReads && (readers || bare && monitorPending) ? marketMonitorTurn(text, state.market || monitorPending
    ? { list: [], ask: null, focus: [], ...state.market ?? {}, monitor: monitorPending } : null) : null;
  // "cbBTC on Base" after "1 USDC of BTC a day": the open purchase, whole, once its token is named.
  const named = readers && !answered && !asked && env.marketReads && state.draft?.intent.kind === 'AUTOMATION' ? purchaseAnswered(text, [...automationCarried(state, env), ...state.segment], { draft: state.draft.intent.draft, asked: state.draft.expected ?? [], zone: carriedZone(state, env) }) : null, wanted = asked ?? named;
  // An ordinary word the search found no token for is a word of the request: the message keeps its routing.
  const monitoring = wanted?.kind === 'SEARCH' && wanted.word && env.marketFacts && !['read', 'text', 'token'].some(key => key in marketMonitorSearch(wanted, env.marketFacts, assistLanguage)) ? null : wanted;
  // "Which exact token?" is answered by the whole request it asked for: that question is no longer open, once FloFi has the token or asks about it.
  const settles = monitoring !== null && monitoring.kind !== 'UNSUPPORTED' && state.draft?.intent.kind === 'AUTOMATION' && (named !== null || state.draft.intent.draft.asset === 'OTHER');
  // BUILD-FLOFI-DEFI-INTELLIGENCE-001: whose money it is decides who answers. A condition or an alert is read first (`monitoring`, and the reading itself leaves them alone), then where
  // funds could earn, then the person's own portfolio, before any canned explanation, market reading or model. A question about lending protocols keeps FloFi's lending answer, unless
  // it asks where the person's own funds could earn, which that comparison of two protocols does not answer.
  const earns = readers && !answered && asksYield(text) && namesOwnFunds(text) && !lendingProtocolsWritten(text).protocols.length;
  if (!answered && !monitoring && !readers) state = withoutLastYields(state);
  if (readers && !answered && !monitoring) {
    // P09: "monitor my pool", "pause my Aave Guardian", "which positions need attention?": about each of the person's own positions, and never a condition on a price or a balance.
    const guarded = guarding ? null : guardianTurn(state, text, env, conditionSpoken);
    if (guarded) return guarded;
    // C04: "notify me if ...", read whole by FloFi: the condition a person states is never a model's to rephrase.
    const alert = conditionTurn(state, text, env, conditionSpoken, conditionRequest(text, conditionContext(state, env, conditionSpoken)), own => conditionRequest(text, own));
    if (alert) return alert;
    const yields = yieldTurn(state, text, env, assistLanguage);
    if (yields) return yields;
    state = withoutLastYields(state);
    const shown = lendingLocalTurn(text, openLendingQuestion(state)) ? null : portfolioTurn(state, text, env, assistLanguage, subject);
    if (shown) return shown;
  }
  // BUILD-FLOFI-AGENTIC-INTELLIGENCE-001: with the agent, a concept, platform or automation question is the model's to answer (it has FloFi's
  // reference as a tool); FloFi's canned answers are not routed in front of it.
  if (!answered && !env.agent) {
    const assisted = assistTurn(state, text, env, assistLanguage, monitoring !== null);
    // The conversation continues in the language FloFi just answered in ("mais detalhes" after a Portuguese explanation stays Portuguese).
    if (assisted) return assisted.kind === 'LOCAL' && !state.languageSet ? { ...assisted, next: { ...assisted.next, language: assistLanguage } } : assisted;
    if (state.concept) state = { ...state, concept: null };
  }
  // BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: a Kamino Lend / Jupiter Lend rate comparison, the owner's lending positions, or a lending request FloFi does
  // not offer (leverage, migration, automation) is answered by FloFi itself, from reads it makes on request; never by a model.
  if (!answered && (readers || monitoring)) {
    const lending = earns ? null : lendingTurn(state, text, env, assistLanguage);
    if (lending) return lending;
    const settled = settles ? marketTurn(closeSegment(state), text, env, assistLanguage, monitoring, monitorPending) : null;
    // No token by that name there, or a provider that is down, settles nothing: what the open request already says stays.
    if (settled?.kind === 'LOCAL' && settled.reply.marketRead) return { ...settled, next: state };
    if (settled?.kind === 'LOCAL' && (settled.reply.kind === 'AUTOMATION_PROPOSAL' || settled.next.marketMonitor)) return settled;
    const market = marketTurn(state, text, env, assistLanguage, monitoring, monitorPending);
    if (market) return market;
    // CG-005: "swap 10 USDC into the second token", "compre 5 USDC de cada um dos três primeiros tokens": the exact mints, then the existing authoring.
    const executed = marketExecutionTurn(state, text, env, assistLanguage, marketOrder);
    if (executed) return executed;
  }
  // The exact web grammar reports SWAP_AMOUNT_REQUIRED. Keep the two stated symbols and network in a
  // structured draft so that a balance choice can complete it without a model inventing an amount.
  if (!answered && (env.surface ?? 'WEB') === 'WEB') {
    const swap = /^swap ([a-z][\w.$]*) (?:for|to|into) ([a-z][\w.$]*) on ([a-z ]+?)(?: (?:with )?slippage (\d+) bps)?$/i.exec(text);
    const network = swap && catalogNetworkOfChatName(swap[3]!);
    if (swap && network?.copilot && network.environment === 'MAINNET') {
      const intent: CopilotIntentV2 = { version: '2', kind: 'ACTION', language: assistLanguage, reuse: null,
        action: { type: 'SWAP', inputAsset: canonicalSymbol(network.chain, swap[1]!) ?? swap[1]!,
          outputAsset: canonicalSymbol(network.chain, swap[2]!) ?? swap[2]!, network: network.copilot, amount: null, slippageBps: swap[4] ?? null } };
      return { kind: 'LOCAL', ...tallied(resolveIntent(intent, withUser(closeSegment(state), text), env, null, {}), env) };
    }
  }
  const picked = answered ? answered.pick : text;
  // BUILD-FLOFI-AI-ORCHESTRATION-001: "Actually to Caio" and the model's "Sure. Which network?" came after FloFi's question: "Base" typed now answers them, and
  // FloFi's older request still says Ana. The model reads it with the whole conversation; a button of FloFi's question is still its answer.
  const beside = !readers && state.draft?.at !== undefined && (state.ledger?.turns ?? 0) > state.draft.at;
  // A question asked of another workflow or wallet is over. With the agent only its own answer hears that; any other message is about what is there now.
  if (!readers && (!bare || beside) && !answered && state.draft && contextChange(state.draft.snapshot, snapshotOf(env)) && ![...state.draft.options.map(option => option.label), ...state.draft.shown ?? []].includes(picked)) state = closeSegment(state);
  const draft = beside ? null : state.draft;
  if (draft) {
    const changed = contextChange(draft.snapshot, snapshotOf(env));
    // BUILD-FLOFI-LIQUIDITY-LIFECYCLE-001: an open position choice says which change ended it (another wallet's positions are read again on request).
    if (changed) return { kind: 'LOCAL', ...failedWith(closeSegment(state), m, draft.intent.kind === 'POSITION' ? m.lifecycle.stale(changed) : m.draftStale, 'COPILOT_CONTEXT_CHANGED') };
    const waiting = awaitingAmount(state);
    if (waiting && draft.question && ((env.surface ?? 'WEB') === 'WEB' || env.surface === 'TELEGRAM' && env.telegramPortfolio)) {
      // "Half a USDC" is half of one, which the model reads; only a share of what they hold is FloFi's to fill.
      const relative = !readers && amountInWords(text, waiting.asset) ? null : shareAnswerIn(text, waiting.asset);
      if (relative) return { kind: 'LOCAL', reply: reply('CLARIFICATION', draft.question, { options: [] }),
        next: askedNow({ ...withUser(state, text), draft: { ...draft, relative, ...draft.extras ? { extras: withoutWorth(draft.extras) } : {} } }) };
      // An explicit choice changes only the funding side. Keep the requested output on the original chain and
      // let the existing universal bridge planner ask for a fresh source amount and validate the route.
      const funding = env.surface === 'TELEGRAM' ? null : /^(?:use (\w+) from|usar (\w+) (?:da|de)) (.+)$/i.exec(text);
      if (waiting.canBridge && funding && draft.intent.kind === 'ACTION' && draft.intent.action.type === 'SWAP') {
        const swap = draft.intent.action, source = amountSource(waiting);
        const chain = NETWORKS.find(item => item.name.toLowerCase() === funding[3]!.toLowerCase())?.chain;
        const network = chain && marketFundsNetwork(chain);
        const other = source && network && alternativeSource(source, network);
        if (other && network && other.symbol === (funding[1] ?? funding[2])?.toUpperCase()) {
          const intent = { ...draft.intent, action: { type: 'BRIDGE' as const, sourceNetwork: network, destinationNetwork: waiting.network,
            asset: other.symbol, outputAsset: swap.outputAsset, amount: null, slippageBps: swap.slippageBps, routing: null, recipient: null } };
          const extras: Extras = { ...draft.extras, carried: ['destinationNetwork', 'outputAsset', 'sourceNetwork', 'asset'] };
          const order = state.marketOrder;
          const routed = { ...withUser(state, text), clarifications: 0, marketOrder: draft.extras?.market && order?.direction === 'BUY'
            ? { ...order, crossChain: true, network, asset: other.symbol, amount: null } : null };
          const result = tallied(resolveIntent(intent, routed, env, null, extras), env);
          if (waiting.relative && result.next.draft && awaitingAmount(result.next)?.action === 'BRIDGE')
            return { kind: 'LOCAL', ...result, next: { ...result.next, draft: { ...result.next.draft, relative: waiting.relative } } };
          return { kind: 'LOCAL', ...result };
        }
      }
    }
    // BUILD-FLOFI-PRODUCT-RELIABILITY-REVENUE-001 (R09–R12): the address FloFi asked for a name that is not a saved recipient.
    const addressed = batchAddressAnswer(state, draft, text, env, m);
    if (addressed) return addressed;
    const paid = env.agent ? payeeAnswer(draft, text) : null;
    if (paid) return { kind: 'LOCAL', ...tallied(resolveIntent(paid.intent, answeredDraft(state, paid.intent, text), env, null, paid.extras), env) };
    const positioned = readers || bare ? positionTurn(state, draft, picked, env) : null;
    if (positioned) return positioned;
    // "Make the lower one 120" is a sentence; a figure alone and one of FloFi's own answers are not.
    const ranged = readers || bare || (draft.shown ?? []).includes(picked) ? rangeTurn(state, draft, picked, env, m) : null;
    if (ranged) return ranged;
    if (draft.intent.kind === 'COMPOSITION' && draft.expected?.includes('network') && draft.intent.actions.every(action =>
      action.type === 'TRANSFER' && action.network === null) && newestNamedBatch(state, env.recipients ?? [])) {
      const network = exactBatchNetwork(picked);
      if (network) {
        const filled = { ...draft.intent, actions: draft.intent.actions.map(action => ({ ...action, network })) };
        return { kind: 'LOCAL', ...tallied(resolveIntent(filled, answeredDraft(state, filled, picked), env, null, draft.extras ?? {}), env) };
      }
    }
    const filled = answerDraftField(draft.intent, draft.expected ?? [], picked, !readers);
    if (filled && !draft.options.some(o => normalize(o.label) === normalize(picked))) return { kind: 'LOCAL', ...withLearning(tallied(resolveIntent(filled, answeredDraft(state, filled, picked), env, null, draft.extras ?? {}), env), env, ['CLARIFICATION_ANSWERED']) };
    const option = draft.options.find(item => normalize(item.label) === normalize(picked));
    // BUILD-FLOFI-UX-FIX-003: "1 USDC" never answers "How much ETH…?": an amount written in another asset than the one sent is asked again.
    const unit = !option && draft.amountFill ? amountUnit(text) : null, sent = sentAssetOf(draft.intent);
    if (unit && sent && unit !== sent.toUpperCase()) return { kind: 'LOCAL', ...question(withUser(state, text), m, m.amountUnitMismatch(unit, displayAsset(sent)), [], draft) };
    // BUILD-P1: "2 SOL" never answers "How much USDC at most?": an answer in another token than the one asked for is asked again.
    // The same token by another name is the same answer (USDC for devUSDC, ETH for WETH); a test token is never repeated in the public product.
    const written = !option && draft.depositFill ? amountUnit(text) : null, fill = draft.depositFill?.toUpperCase() ?? '';
    const sameToken = written === fill || (fill === 'DEVUSDC' && written === 'USDC') || (fill === 'WETH' && written === 'ETH');
    if (written && !sameToken) {
      const shown = activeNetworkScope() === 'PUBLIC_MAINNET' && mentionsTestNetwork(written) ? null : written;
      return { kind: 'LOCAL', ...question(withUser(state, text), m, m.depositUnitMismatch(shown, draft.depositFill!), [], draft) };
    }
    const amount = !option && (draft.amountFill || draft.depositFill) ? bareAmount(text) : null;
    if (option || amount) {
      if (contextChange(draft.snapshot, snapshotOf(env))) return { kind: 'LOCAL', ...failed(closeSegment(state), m, m.draftStale) };
      // "Yes" to a question with exactly one offered answer is that answer, in Flofi's own words.
      // BUILD-FLOFI-LIQUIDITY-LIFECYCLE-001 (flofi-chat review P1/P2): a position button is recorded as a neutral choice, never as its label — the
      // label's fee tier ("0.05%") is not the user's percentage, and its token id and amounts never reach the model's transcript.
      // BUILD-FLOFI-POSITION-GUARDIAN-001: a step button is one too (`optionChosen`).
      const listedPosition = draft.code === POSITION_WHICH && option?.fill.kind === 'EXTRAS' && option.fill.extras.position !== undefined;
      const next = withUser(state, listedPosition ? POSITION_OPTION_CHOSEN : picked), extras = draft.extras ?? {};
      // BUILD-CHAT-LEARNING-001: answering FloFi's own question is a content-free clarification signal (and says whether a glossary suggestion held).
      const signals: LearningSignal[] = ['CLARIFICATION_ANSWERED', ...option && draft.suggestion
        ? [copilotNetworksMentioned(option.label).includes(draft.suggestion) ? 'SUGGESTION_CONFIRMED' as const : 'SUGGESTION_REJECTED' as const] : []];
      const local = (result: Result): TurnStart => ({ kind: 'LOCAL', ...withLearning(tallied(result, env), env, signals) });
      if (option?.fill.kind === 'TARGET') return local(resolveIntent(draft.intent, next, env, option.fill.target, extras));
      if (option?.fill.kind === 'EXTRAS') return local(resolveIntent(draft.intent, next, env, null, { ...extras, ...option.fill.extras }));
      // A deposit FloFi asked for fills a slot of the request: progress, like any other answer to its own question.
      // BUILD-FLOFI-BETA-CRITICAL-RECOVERY-001: the cap FloFi asked for a dependent step of a sequence request fills exactly that step's amount.
      if (!option && amount && draft.intent.kind === 'COMPOSITION' && draft.intent.actions[extras.capStep ?? draft.amountStep ?? -1]) {
        const index = extras.capStep ?? draft.amountStep!, capped = draft.intent.actions[index]!;
        // "0.0004 USDC" never answers "the most ETH step 2 may use" (chat review M4): an amount in another token is asked again.
        const written = amountUnit(text), spent = inputAssetOf(capped);
        if (written && spent && !sameWrittenAsset(written, spent))
          return { kind: 'LOCAL', ...question(withUser(state, text), m, m.amountUnitMismatch(written, displayAsset(spent)), [], draft) };
        const patched: CopilotIntentV2 = { ...draft.intent, actions: draft.intent.actions.map((action, at) => at === index && action.type !== 'LIQUIDITY'
          ? { ...action, amount } as CopilotAction : action) };
        const { capStep: _asked, ...rest } = extras;
        void _asked;
        // The amount of a step of its own, typed or pressed under a balance: a balance's figure is no model's to read.
        if (extras.capStep === undefined) { const fromBalance = env.agent === true && waiting !== null && env.balanceAnswer !== false;
          return local(resolveIntent(patched, answeredDraft(fromBalance ? withDerived(state, env, amount) : state, patched, picked, fromBalance ? BALANCE_ANSWER : undefined), env, null, rest)); }
        return local(resolveIntent(patched, answeredDraft(state, patched, picked), env, null, { ...rest, capFunded: [...rest.capFunded ?? [], index] }));
      }
      if (!option && draft.depositFill) {
        const patched = patchDeposit(draft.intent, draft.depositFill, amount!);
        return local(resolveIntent(patched, answeredDraft(state, patched, picked), env, null, { ...extras, carried: [...extras.carried ?? [], `asset:${draft.depositFill}`] }));
      }
      // A market purchase may be missing both funding fields. "10 USDG" answers both, preserving the exact destination contract.
      if (extras.market && amount && unit && draft.intent.kind === 'ACTION' && draft.intent.action.type === 'SWAP'
        && draft.intent.action.inputAsset === null && draft.expected?.includes('inputAsset')) {
        const filled = patchIntent(draft.intent, { amount, inputAsset: unit }, draft.expected);
        return local(resolveIntent(filled, answeredDraft(state, filled, picked), env, null, extras));
      }
      // BUILD-FLOFI-UFA-003: another figure for a value in dollars is another value in dollars, unless it is written with its token.
      if (!option && !unit && env.sourceReads && env.balanceAnswer !== true && dollarsAsked(draft)) {
        const typed = stepTyped(extras, 0), next = answeredDraft(state, draft.intent, picked);
        return local(resolveIntent(draft.intent, typed.worth === amount ? next : { ...next, clarifications: 0 }, env, null, withStepTyped(extras, 0, { ...typed, worth: amount! })));
      }
      // "20 USDC" where no token was said yet answers both.
      const unnamed = unit && draft.intent.kind === 'ACTION' && draft.intent.action.type !== 'LIQUIDITY' && inputAssetOf(draft.intent.action) === null ? { [draft.intent.action.type === 'SWAP' ? 'inputAsset' : 'asset']: unit } : {};
      const intent = option?.fill.kind === 'ACTION' ? patchIntent(draft.intent, option.fill.patch, draft.expected) : patchIntent(draft.intent, { amount, ...unnamed }, draft.expected);
      // BUILD-FLOFI-AI-ORCHESTRATION-001: 25%, 50%, 75% and Max send the figure as the person's answer, and it says what their wallet holds: no model reads it.
      const fromBalance = env.agent === true && !option && amount !== null && waiting !== null && env.balanceAnswer !== false;
      return local(resolveIntent(intent, answeredDraft(fromBalance ? withDerived(state, env, amount) : state, intent, picked, fromBalance ? BALANCE_ANSWER : undefined), env, null, option ? extras : withoutWorth(extras)));
    }
  }
  // BUILD-FLOFI-PRODUCT-RELIABILITY-REVENUE-001 (R09–R12): "adicione mais 10 USDC para Pedro", "remova a Dayane", "mude o Caio para 25": an edit of
  // the Batch Payment this workflow (or the visible proposal) holds, resolved here (saved names never reach a model) into the card's own command.
  const batchEdited = readers ? batchEditTurn(state, text, env, assistLanguage) : null;
  if (batchEdited) return batchEdited;
  // BUILD-FLOFI-LIQUIDITY-LIFECYCLE-001: "50%", "all of it", "only the fees", "yes, close it", "Arbitrum" right after FloFi prepared a position
  // operation change that choice (local, re-read from the verified facts, a new proposal every time).
  if (readers && !state.draft) {
    const followed = positionFollowUp(state, text, env);
    if (followed) return followed;
    // BUILD-FLOFI-PRODUCT-RELIABILITY-REVENUE-001 (A03): "Altere a segunda etapa para 0,2", "Mude o supply para 0,2", "change the last card to 5" are read
    // by FloFi itself — the step by kind and ordinal, the amount exactly as written — and resolved like any edit, never by a model.
    // With the agent, an edit is read by the model in context and resolved by the engine like any other (never by this phrase reader).
    const edit = env.agent ? null : readStepEdit(text);
    if (edit) { const local = stepEditTurn(state, text, edit, env); if (local) return local; }
  }
  // A balance button whose question is no longer open: the model hears that an amount was given, and not the figure.
  if (cards) state = { ...state, ...cards };
  let next = withUser(state, text, env.agent === true, env.agent === true && env.balanceAnswer === true ? BALANCE_ANSWER : undefined);
  // BUILD-FLOFI-INTELLIGENCE-001: FloFi's sanitized context card travels with the request; the model reads it only through a read-only tool.
  // What the person holds in a lending position is a figure of their money: the card says a wallet is connected, never what is in it.
  const card = contextCard(operationalState(next, withoutLendingFigures(env))), key = contextKey(card);
  // BUILD-FLOFI-UNIFIED-COPILOT-001: a saved recipient's name and address never leave for a model provider, in the user's words or in FloFi's own
  // (a "which one?" question lists names; a proposal summary carries the address); FloFi resolves them itself.
  const live = env.recipients ?? [], all = next.transcript.map(entry => entry.text).join('\n');
  const previous = state.recipientMasks ?? [];
  const masks = [...previous, ...live.filter(recipient => !previous.some(other => other.id === recipient.id && other.label === recipient.label && other.address === recipient.address)
    && maskSavedRecipients(all, [recipient]) !== all)].slice(-SAVED_RECIPIENT_LIMITS.maxPerAccount);
  const maskWith = [...new Set([...live, ...masks])];
  // A saved name's mask is longer than the name: an entry is bounded again after masking, so a reply cut at its bound never grows past it.
  const cap = (entry: TranscriptEntry) => entry.role === 'user' ? COPILOT_LIMITS.maxUserMessageLength : entry.agent ? COPILOT_AGENT_LIMITS.maxTranscriptReplyLength
    : COPILOT_LIMITS.maxAssistantMessageLength;
  // The mask list is conversation-local, in stable insertion order even if the address book is reordered.
  // Never send an account id or use a marker as authority for a destination.
  // BUILD-FLOFI-AI-ORCHESTRATION-001: always numbered, one contact included: the number is how the model says whose wallet it means (`AgentStep.recipientRef`).
  const refs = contactRefs(masks);
  const masked = (entries: readonly TranscriptEntry[], agent = false) => {
    const messages = entries.map(entry => {
      const protectedText = maskSavedRecipients(entry.text, maskWith, agent ? refs : undefined);
      const text = protectedText.length > cap(entry) ? protectedText.slice(0, cap(entry)).replace(/[\uD800-\uDBFF]$/, '').replace(/\[#\d*$/, '') : protectedText;
      return { role: entry.role, text };
    });
    const limit = agent ? COPILOT_AGENT_LIMITS : COPILOT_V2_LIMITS;
    let size = messages.reduce((total, entry) => total + entry.text.length, 0);
    while (messages.length && (size > limit.maxRequestCharacters || messages[0]!.role !== 'user')) size -= messages.shift()!.text.length;
    return messages;
  };
  if (masks.length) next = { ...next, recipientMasks: masks };
  const forced = forcedLanguage(state, env), turn = { before: state, state: next, snapshot: snapshotOf(env), contextKey: key, ...subject ? { portfolio: subject } : {}, ...monitorPending ? { asking: monitorPending } : {} };
  // The interpreter's request keeps the interpreter's bounds whatever the conversation holds (an agent conversation is longer).
  const request: CopilotRequestV2 = { version: '2', messages: masked(env.agent ? bounded(plainEntries(next.transcript)) : next.transcript), context: card, contextKey: key,
    ...forced ? { replyLanguage: forced } : {} };
  if (!env.agent) return { kind: 'REMOTE', request, turn };
  // BUILD-FLOFI-AGENTIC-PERFORMANCE-001: whether FloFi was completing a request before this message (the card cannot say: this message is already
  // in its segment). Only which capabilities the model starts with depends on it.
  // An automation nobody created yet, or a choice about one, is work in progress too: "make it 25" is about it.
  const awaiting = Boolean(state.draft || state.batchQuestion) || state.segment.length > 0 || choosing || ownRules(state, env).some(item => !item.created);
  // BUILD-FLOFI-MARKET-CONTEXT-TELEGRAM-001 (P02): the conversation's market memory travels with every agent turn (the same `state.market` the
  // deterministic follow-ups read), so the model resolves "the 4th" or "that token" against the list the person saw.
  // BUILD-FLOFI-DEFI-INTELLIGENCE-001: a list of the person's own holdings is theirs, not market data: FloFi resolves "the 2nd" of it itself and no model is told what they hold.
  // Nor which of them were researched or compared after it: a token in focus that is one of theirs is left out as the list is.
  const held = next.market?.portfolio ? next.market : null, theirs = (token: MarketTokenRef) => held!.list.some(item => sameToken(item, token));
  const market = agentMarketView(held ? { list: [], ask: null, focus: held.focus.filter(token => !theirs(token)) } : next.market);
  return { kind: 'REMOTE', request, turn, agentRequest: { version: COPILOT_AGENT_VERSION, messages: masked(next.transcript, true), context: card, contextKey: key,
    ...forced ? { replyLanguage: forced } : {}, ...forced && forced === (state.languageSet ?? env.learning?.language) ? { languageAsked: true as const } : {}, ...awaiting ? { awaiting: true as const } : {}, ...market ? { market } : {},
    ...next.backtests ? { backtests: next.backtests } : {}, ...env.timezone && env.timezone !== OWN_CLOCK_ZONE ? { timezone: env.timezone } : {} } };
}
/** The contacts of this conversation as a model sees them, each by the number of its first mention ("[#1]"). */
const contactRefs = (masks: readonly SavedRecipient[]): ReadonlyMap<string, string> => {
  const refs = new Map<string, string>();
  for (const recipient of masks) if (!refs.has(recipient.id)) refs.set(recipient.id, `[#${refs.size + 1}]`);
  return refs;
};
/**
 * BUILD-FLOFI-AI-ORCHESTRATION-001: a contact a message named, as it was called then. A name is masked by the contacts of now, so one renamed or removed since would reach a model as it was written once
 * the conversation is opened again: each message keeps whom it named (`ChatMessage.named`), by the contact's id and the name it had, never its address.
 */
export type NamedContact = Pick<SavedRecipient, 'id' | 'label'>;
export const contactsNamed = (text: string, recipients: readonly SavedRecipient[]): readonly NamedContact[] => recipients.filter(recipient => maskSavedRecipients(text, [recipient]) !== text).map(({ id, label }) => ({ id, label }));
/** The conversation with the contacts its messages named, numbered as they were. One that is not there any more, or not known yet, is still masked, and is nobody's wallet. */
export function withContactsNamed(state: CopilotConversation, named: readonly NamedContact[], recipients: readonly SavedRecipient[]): CopilotConversation {
  const rows = [...new Map(named.map(({ id, label }) => [`${id} ${label}`, { address: '\u0000', ecosystem: 'SOLANA' as const, createdAt: '', updatedAt: '', ...recipients.find(recipient => recipient.id === id), id, label }])).values()];
  return rows.length ? { ...state, recipientMasks: [...rows, ...(state.recipientMasks ?? []).filter(mask => !rows.some(row => row.id === mask.id && row.label === mask.label))].slice(0, SAVED_RECIPIENT_LIMITS.maxPerAccount) } : state;
}
/** An address on its own answers FloFi's "which wallet?": the request keeps everything else, and the wallet the agent had in mind is replaced. */
function payeeAnswer(draft: Draft, text: string): { readonly intent: CopilotIntentV2; readonly extras: Extras } | null {
  const address = bareAddress(text), field = draft.expected?.length === 1 ? draft.expected[0] : null;
  if (!address || draft.intent.kind !== 'ACTION' || (field !== 'recipient' && field !== 'beneficiary') || !(field in draft.intent.action)) return null;
  const extras = draft.extras ?? {}, { recipientRef: _ref, recipientName: _name, recipientId: _id, ...step } = stepTyped(extras, 0);
  void _ref; void _name; void _id;
  return { intent: patchIntent(draft.intent, { [field]: address }), extras: withStepTyped(extras, 0, step) };
}
const withoutLendingFigures = (env: CopilotEnvironment): CopilotEnvironment => {
  if (!env.verified?.lending?.positions) return env;
  const { positions: _held, ...lending } = env.verified.lending; void _held;
  return { ...env, verified: { ...env.verified, lending } };
};
/** Check the explicit terms of a purchase against the proposed action before draft merging,
 * retrying a model tool call, or interpreting a model-suggested change as consent.
 * `typed` (an agent's one swap or bridge, with the tokens of the conversation's market memory): the message may ask for more than this step, or take back what its
 * purchase says, and the agent read it whole. The addresses are checked as ever; of the purchase, only what it can say of the step it is about, told to the model so it
 * corrects its call. That every figure is the person's is checked where the step is planned (`amountOf`). */
export function purchaseIssue(raw: string, language: CopilotLanguage, env: Pick<CopilotEnvironment, 'wallet' | 'verified' | 'beside' | 'surface'>, intent?: CopilotIntentV2, typed?: { readonly tokens: readonly MarketTokenRef[] }): string | null {
  const request = purchaseSlots(raw);
  // A question, an honest refusal or a clarification proposes nothing: the model may ask for the missing network or token.
  // A desired output still gets the fixed-input explanation below.
  if (intent && request?.desired == null && (intent.kind === 'CLARIFICATION_REQUIRED' || intent.kind === 'UNSUPPORTED' || intent.kind === 'QUESTION')) return null;
  // A composition is checked through its purchase step (the swap or bridge that spends the stated amount).
  const steps = intent?.kind === 'ACTION' ? [intent.action] : intent?.kind === 'COMPOSITION' ? intent.actions : [];
  const trades = steps.filter(step => step.type === 'SWAP' || step.type === 'BRIDGE');
  // Without purchase wording a composition is not checked here (its own grounding applies).
  const action = intent?.kind === 'ACTION' ? intent.action : !request ? null :
    trades.find(step => request.spend && step.amount && amountReadings(request.spend).includes(canonicalDecimal(step.amount))) ?? trades[0] ?? null;
  if (!request && action?.type !== 'SWAP') return null;
  const pt = language === 'PT';
  const askRole = pt ? 'Esse endereço é da carteira de destino ou do contrato do token?' : 'Is this the receiving wallet or the token contract?';
  const walletOnly = pt ? 'Esta troca entrega apenas à carteira que assina. Não é possível indicar outro destino.' :
    'This swap delivers only to the signing wallet. It cannot use a different recipient.';
  const clarify = pt ? 'Os dados da troca não coincidem. Confirme a quantidade, o token de pagamento e o token a receber.' :
    'The swap details do not match. Confirm the amount, payment token and token to receive.';
  // Symbols compare case-insensitively ("usdt" is USDT); a hex address by value; a base58 mint exactly.
  const same = (left: string, right: string) => left.startsWith('0x') ? left.toLowerCase() === right.toLowerCase()
    : /^[1-9A-HJ-NP-Za-km-z]{32,44}(?:@\d+)?$/.test(left) ? left === right : left.toUpperCase() === right.toUpperCase();
  const matches = (written: string, interpreted: string | null, network: CopilotNetwork | null) => {
    if (!interpreted) return false;
    if (same(written, interpreted)) return true;
    if (network === 'SOLANA' && interpreted.includes('@') && same(written, interpreted.split('@')[0]!)) return true;
    if (!network || network === 'OTHER') return false;
    const key = networkOfCopilot(network).key, a = lookupAsset(key, written), b = lookupAsset(key, interpreted);
    return a.kind === 'FOUND' && b.kind === 'FOUND' && a.identity.native === b.identity.native && a.identity.address === b.identity.address &&
      a.identity.decimals === b.identity.decimals && a.identity.symbol === b.identity.symbol;
  };
  if (action?.type === 'SWAP' || request) {
    for (const { role, value } of financialIdentifiers(raw)) {
      // Only a token position or an explicit token label can turn a pasted address into an asset.
      const slot = request?.input === value || request?.output === value || explicitInputAsset(raw) === value || explicitOutputAsset(raw) === value;
      if (role === 'TOKEN' && ofAnother(value, role, env)) continue;
      if (role === 'TOKEN' || role === 'UNKNOWN' && slot) {
        if (action?.type === 'SWAP' && ![action.inputAsset, action.outputAsset].some(asset => matches(value, asset, action.network))) return clarify;
        if (action?.type === 'BRIDGE' && !matches(value, action.asset, action.sourceNetwork) &&
          !matches(value, action.outputAsset ?? null, action.destinationNetwork)) return clarify;
        continue;
      }
      if (ofAnother(value, role, env)) continue;
      // In a chat channel no call of an agent's says what else the address is for ("save 0x… as Rafa, and swap 50 USDC to ETH"), so asking could never be answered by it: the swap's proposal says that the
      // address is not in it (`typedRecipients`).
      if (role === 'UNKNOWN' && typed && action?.type === 'SWAP' && (env.surface === 'TELEGRAM' || env.surface === 'WHATSAPP')) continue;
      if (role === 'UNKNOWN') return askRole;
      if (action?.type === 'BRIDGE') {
        if (!action.recipient || !same(value, action.recipient)) return clarify;
        continue;
      }
      const owner = value.startsWith('0x') ? env.wallet : env.verified?.solanaOwner;
      if (!owner || !same(value, owner)) return walletOnly;
    }
  }
  // One exact token of the market memory (`asset` of a list FloFi showed) in the place of another one the person names. A word FloFi knows no token by ("it", "esse") is the model's to read.
  const listed = (asset: string | null) => typed?.tokens.find(token => asset?.split('@')[0] === token.address) ?? null;
  if (typed && action?.type === 'SWAP') {
    const called = (word: string, token: MarketTokenRef) => [token.symbol, token.name].some(name => name?.toUpperCase() === word.toUpperCase()), taken = [listed(action.inputAsset), listed(action.outputAsset)].filter(token => token !== null);
    const known = (word: string) => typed.tokens.some(token => called(word, token)) || action.network !== null && action.network !== 'OTHER' && lookupAsset(networkOfCopilot(action.network).key, word).kind === 'FOUND';
    const written = request ? [request.input, request.output] : [explicitInputAsset(raw), explicitOutputAsset(raw)];
    if (taken.length && !taken.some(token => raw.split(/[^\p{L}\p{N}@$]+/u).some(word => called(word, token))) && written.some(word => word && !env.beside?.includes(`"${word.toLowerCase()}"`)
      && ![action.inputAsset, action.outputAsset].some(asset => matches(word, asset, action.network)) && known(word))) return clarify;
  }
  if (!request) return null;
  const fixedInput = () => { const target = request.desired + ' ' + request.output;
    return pt ? 'Para receber ' + target + ', só posso cotar uma entrada fixa. Qual token e quanto deseja gastar?' :
      'For ' + target + ', I can only quote a fixed input. Which token and how much would you like to spend?'; };
  // Both networks being named is not enough: "de/from X" is the source and "na/em/para/to Y" the destination.
  const reversed = (source: CopilotNetwork | null, destination: CopilotNetwork | null): boolean => {
    const marked = (before: RegExp) => copilotNetworksMentioned(raw).filter(id => {
      const mention = networkOfCopilot(id).mention!;
      return [...raw.matchAll(new RegExp(mention.source, mention.flags.replace('g', '') + 'g'))]
        .some(match => before.test(raw.slice(Math.max(0, match.index - 24), match.index)));
    });
    const from = marked(/\b(?:da|do|de|from)\s+(?:(?:rede|network)\s+(?:da\s+|do\s+)?)?$/i);
    const to = marked(/\b(?:na|no|em|para|pra|on|to|into)\s+(?:(?:rede|network)\s+(?:da\s+|do\s+)?)?$/i);
    return from.length === 1 && from[0] !== source || to.length === 1 && to[0] !== destination;
  };
  if (typed) {
    if (action?.type !== 'SWAP' && action?.type !== 'BRIDGE') return null;
    const [input, output, source, destination] = action.type === 'SWAP' ? [action.inputAsset, action.outputAsset, action.network, action.network] as const
      : [action.asset, action.outputAsset ?? null, action.sourceNetwork, action.destinationNetwork] as const, readings = amountReadings(request.spend ?? request.desired!);
    // The step spends the purchase's own figure, written once: "buy ETH with 20 USDC" is no sale of 20 ETH, and "buy 0.5 ETH" spends no 0.5 of anything.
    const spends = action.amount !== null && readings.includes(canonicalDecimal(action.amount)) && [...withoutIdentifiers(raw).matchAll(/(?<![\p{L}\d.,])\d(?:[\d.,]*\d)?/gu)].filter(([written]) => amountReadings(written).some(value => readings.includes(value))).length === 1;
    // An amount to receive is told of a step that receives that token. Another token is another request ("buy 0.001 bitcoin, and swap 10 USDC to ETH").
    if (request.desired !== null) return spends || matches(request.output, output, destination) ? fixedInput() : null;
    if (spends && matches(request.output, input, source) && matches(request.input!, output, destination)) return clarify;
    if (action.type === 'BRIDGE' && matches(request.input!, input, source) && matches(request.output, output, destination) && reversed(source, destination)) return clarify;
    // The purchase's own figure, or a share, of or for something the message names nowhere: 200 USDC for "comprar 200 USDT em WBTC", cbBTC for "buy bitcoin with 20 USDC". The market memory was compared above.
    const words = raw.split(/[^\p{L}\p{N}@$]+/u).filter(Boolean), named = (asset: string | null, network: CopilotNetwork | null) => asset === null || listed(asset) !== null || [request.input!, request.output, ...words].some(word => matches(word, asset, network));
    if ((spends || action.amount === null) && !(named(input, source) && named(output, destination))) return clarify;
    return null;
  }
  if (request.desired !== null) return fixedInput();
  if (!intent) return null;
  // A routine can be described across turns. Keep its own scheduling and grounding checks
  // when the stated purchase agrees with the routine's payment and target.
  if (intent.kind === 'AUTOMATION') {
    const draft = intent.draft;
    return draft.side === 'BUY' && request.input?.toUpperCase() === draft.spendAsset && request.output.toUpperCase() === draft.asset &&
      request.spend && draft.amount && amountReadings(request.spend).includes(canonicalDecimal(draft.amount)) ? null : clarify;
  }
  const networks = mentionedNetworks(raw);
  if (action?.type !== 'SWAP' && action?.type !== 'BRIDGE') return clarify;
  const swap = action.type === 'SWAP';
  const source = swap ? action.network : action.sourceNetwork, destination = swap ? action.network : action.destinationNetwork;
  if (!swap && (networks.length < 2 || !source || !destination || source === 'OTHER' || destination === 'OTHER' ||
    !networks.includes(source) || !networks.includes(destination))) return clarify;
  if (!swap && reversed(source, destination)) return clarify;
  if (swap && source && (source === 'OTHER' || networks.some(network => network !== source))) return clarify;
  if (!request.spend || !request.input) return clarify;
  if (!action.amount || !amountReadings(request.spend).includes(canonicalDecimal(action.amount))) return clarify;
  const input = swap ? action.inputAsset : action.asset;
  if (!matches(request.input, input, source) || !matches(request.output, action.outputAsset ?? null, destination)) return clarify;
  return null;
}

/** Finishes a model turn against the current state. A changed workflow, proposal or wallet discards the answer. */
export const finishTurn = (turn: PendingTurn, result: CopilotResultV2, env: CopilotEnvironment): Result => sealed(stillAsking(finished(env.agent ? turn : { ...turn, before: withoutGuardianTurn(turn.before), state: withoutGuardianTurn(turn.state) }, result, env), turn.asking, turn.before.market), env);
function finished(turn: PendingTurn, result: CopilotResultV2, env: CopilotEnvironment): Result {
  // BUILD-CHAT-LEARNING-001: a reply language the user chose wins over the language of their message (display copy only).
  const preferred = preferredLanguage(turn.state, env), language = preferred ?? turn.state.language, m = copilotCopy(language), rollback = turn.before.draft ? turn.before : closeSegment(turn.before);
  const change = contextChange(turn.snapshot, snapshotOf(env));
  if (change) return { reply: reply('FAILED', change === 'WORKFLOW' ? m.workflowChanged : change === 'PROPOSAL' ? m.proposalChanged : m.walletChanged), next: closeSegment(turn.before) };
  // BUILD-P1: a failed interpretation keeps FloFi's open question (and says so), with its closed code for content-free turn metrics.
  if (!result.ok) return tallied({ reply: withDraftReminder(reply('FAILED', failureText(result.code, language, result.retryAfterSeconds), { code: result.code }), rollback, language), next: rollback }, env);
  // BUILD-FLOFI-INTELLIGENCE-001: tool facts were read for the context this turn sent; an answer bound to any other context is never applied.
  if (turn.contextKey && result.contextKey !== undefined && result.contextKey !== turn.contextKey)
    return { reply: reply('FAILED', m.workflowChanged), next: closeSegment(turn.before) };
  // BUILD-FLOFI-DEFI-INTELLIGENCE-001: the interpreter has no portfolio of its own to answer from. A question about the person's funds it could only file under market data, or decline,
  // is answered by FloFi's report.
  const filed = result.intent as { readonly kind?: unknown; readonly topic?: unknown } | null, latest = turn.state.segment.at(-1) ?? '';
  if (!env.agent && env.portfolioReads && (filed?.kind === 'UNSUPPORTED' || filed?.kind === 'QUESTION' && (filed.topic === 'MARKET_DATA' || filed.topic === 'OTHER'))) {
    const instead = portfolioInstead(turn, env, portfolioIntent(latest, turn.portfolio?.thread ?? null) ?? ownFundsIntent(latest));
    if (instead) return instead;
  }
  let intent: CopilotIntentV2;
  let typed = env.agent ? agentTypedOf(result.typed) : null;
  const discarded = (code: string): Result => tallied({ reply: withDraftReminder(reply('FAILED', failureText(code, language), { code }), rollback, language), next: rollback }, env);
  try { intent = parseAgentIntent(withoutRecipientMarker(result.intent), typed ?? undefined); }
  catch (cause) { return discarded(isCopilotIntentError(cause) && cause.message === TOO_MANY_ACTIONS ? cause.message : 'COPILOT_INTENT_INVALID'); }
  if (typed) ({ intent, typed } = besidePurchase(intent, typed, turn.state.segment.at(-1) ?? '', env.beside));
  // An agent's other requests (several steps, an edit, a goal) are read as typed: "buy" in the message is no template of one swap for them.
  const conflict = typed && (purchaseBeside(env.beside) || !(intent.kind === 'ACTION' && (intent.action.type === 'SWAP' || intent.action.type === 'BRIDGE'))) ? null
    : purchaseIssue(turn.state.segment.at(-1) ?? '', preferred ?? intent.language, env, intent, ...typed ? [{ tokens: [...turn.state.market?.list ?? [], ...turn.state.market?.focus ?? []] }] : []);
  if (conflict) return terminal(turn.state, reply('CLARIFICATION', conflict, { code: 'COPILOT_PURCHASE_CLARIFICATION' }), conflict);
  const held = turn.before.batchQuestion;
  if (env.agent && held && !typed?.steps?.some(step => step.recipientRef) && intent.kind === 'COMPOSITION' && intent.actions.every(action => action.type === 'TRANSFER')
    && !newestNamedBatch(turn.state, env.recipients ?? []) && !newestWrittenPayments(turn.state).length
    && matchSavedRecipients(segmentText(turn.state), env.recipients ?? []).kind === 'NONE') {
    if (contextChange(held.snapshot, snapshotOf(env))) return discarded('COPILOT_CONTEXT_CHANGED');
    turn = { ...turn, state: { ...turn.state, batchQuestion: null, segment: [...held.words, ...turn.state.segment].slice(-COPILOT_V2_LIMITS.maxSegmentUserTurns) } };
  }
  // Two payees written in one message and what was missing in a later one ("on Base please"): the request is both messages, checked as one written whole.
  const payees = typed && !held && intent.kind === 'COMPOSITION' ? payeesMessage(intent.actions, turn.state) : null;
  if (payees !== null) turn = { ...turn, state: { ...turn.state, segment: [payees, ...turn.state.segment].slice(-COPILOT_V2_LIMITS.maxSegmentUserTurns) } };
  // BUILD-FLOFI-BATCH-PAYMENT-AND-MCP-HARDENING-001 (chat review M3): the interpretation may name up to a Batch Payment's recipients only for sends that
  // can be one; any other composition longer than a proposal's steps is discarded exactly as before.
  if (intent.kind === 'COMPOSITION' && intent.actions.length > COPILOT_LIMITS.maxActions && !batchShaped(intent.actions, newestNamedBatch(turn.state, env.recipients ?? [])))
    return discarded(TOO_MANY_ACTIONS);
  const open = turn.before.draft;
  let inherited: Extras;
  if (typed) {
    // BUILD-FLOFI-AI-ORCHESTRATION-001: an agent read the whole conversation, so its call is the request as it stands now: a null is not settled and FloFi asks,
    // never the value an older request had (500 USDC to an address is not "send ETH to my brother"). Two calls are about the open request itself.
    if (open && intent.kind === 'EDIT' && !typed.change?.payment) ({ intent, typed } = openBesidePurchase(open, intent, typed, turn.state, env));
    const revised = !open ? null : intent.kind === 'REMOVE' ? withoutDraftStep(open, intent, typed, turn.state, env) : intent.kind === 'EDIT' && !typed.change?.payment ? revisedDraft(open, intent, typed, turn.state, env) : null;
    if (revised === 'DROPPED') {
      const said = AGENT_COPY[preferred ?? intent.language].dropped, words = turn.state.transcript;
      return { reply: reply('ANSWER', said), next: { ...closeSegment(turn.state), transcript: bounded([...words, { role: 'assistant', text: said }]) } };
    }
    if (revised && 'result' in revised) return tallied(revised.result, env);
    const other = open !== null && operationsOf(open.intent) !== operationsOf(intent);
    if (revised) intent = revised.intent;
    inherited = revised ? revised.extras : { ...agentCarriedOver(open, intent), typed };
    if (revised?.derived) turn = { ...turn, state: withDerived(turn.state, env, revised.derived) };
    // Another operation is another request: the words of the one it leaves are not its own.
    if (!revised && other) turn = { ...turn, state: { ...turn.state, segment: turn.state.segment.slice(-1) } };
  } else {
    intent = mergeDraftIntent(open?.intent ?? null, intent, turn.state.segment.at(-1) ?? '');
    inherited = carriedOver(open, intent);
  }
  // BUILD-P1: an interpreted answer that filled a slot the open request never had is progress: the clarification budget opens again for the next one.
  const progressed = filledSlots(turn.before, intent);
  // P0 approved UX: FloFi composes its reply in the interface language, not the language the model detected.
  // P0 hotfix (locale contract): a model text written in another language than the person's (a closed replay fixture, or a model that ignored the
  // reply-language note) is never shown; FloFi's own copy in the person's language stands instead. The values it offered (networks, assets) stay.
  const forced = forcedLanguage(turn.state, env);
  if (forced && 'language' in intent && intent.language !== forced) intent = { ...withoutForeignProse(intent), language: forced } as CopilotIntentV2;
  // BUILD-FLOFI-INTELLIGENCE-001 (defense in depth): a model explanation shows only when every number in it is one of FloFi's facts — the user's words,
  // the workflow facts and context FloFi holds, and the numbers FloFi's tools returned this turn. Otherwise FloFi's own answer stands alone.
  if ((intent.kind === 'QUESTION' || intent.kind === 'GOAL') && intent.answer) {
    const facts = [...turn.state.segment, ...turn.state.transcript.filter(entry => entry.role === 'user').map(entry => entry.text), JSON.stringify(env.facts),
      JSON.stringify(contextCard(operationalState(turn.state, env))), (result.groundingNumbers ?? []).slice(0, 256).join(' ')];
    if (!groundedProse(intent.answer, facts).ok) intent = { ...intent, answer: null };
  }
  // BUILD-CHAT-LEARNING-002: the language this conversation is unmistakably written in — the user's words and the interpreter agree (once per
  // conversation; evidence for the identity's starting language only, never a setting, and only where persistent learning is permitted).
  // P0 approved UX: with an interface language the interpreter is told to answer in it, so its language is no independent evidence: nothing is
  // observed then (the screen's language governs, and a heuristic alone never becomes a learned preference).
  const said = !forced && !env.agent && env.learning?.automatic === 'ON' && !turn.state.languageObserved ? messageLanguage(turn.state.segment.at(-1) ?? '') : null,
    read = intent.language;
  if (preferred && intent.language !== preferred) intent = { ...intent, language: preferred };
  const answered = resolveIntent(intent, { ...turn.state, draft: turn.before.draft, language: intent.language, slots: progressed.slots, ...progressed.progress ? { clarifications: 0 } : {} }, env, null, inherited);
  // Chat review M3: sends that looked like one Batch Payment but are not one (a Stock Token, for example) and outnumber a sequence's steps.
  if (answered.reply.code === TOO_MANY_ACTIONS) return discarded(TOO_MANY_ACTIONS);
  const resolved = tallied(answered, env);
  if (!said || said !== read) return resolved;
  return withAdaptation({ ...resolved, next: { ...resolved.next, languageObserved: true } }, env, { ...NO_ADAPTATION, observations: [{ kind: 'LANGUAGE', language: said }] });
}

/**
 * The earlier message a payment to several addresses completes: the last one of the person that writes any address, when it writes every one the sends are typed with and no other, and none is in what they
 * say now. With an address over, or one written since, whose each is stays a question (`addressOf`).
 */
function payeesMessage(actions: readonly CopilotAction[], state: CopilotConversation): string | null {
  const payees = actions.map(action => action.type === 'TRANSFER' ? action.recipient : null), written = (text: string) => [...addressesWritten(text, true), ...addressesWritten(text, false)].map(recipientKey), now = segmentText(state);
  if (payees.length < 2 || payees.some(payee => !payee) || written(now).length) return null;
  const wanted = new Set(payees.map(payee => recipientKey(payee!))), message = state.transcript.slice(0, -1).findLast(entry => entry.role === 'user' && written(entry.text).length)?.text, there = message ? written(message) : [];
  return there.length === wanted.size && there.every(address => wanted.has(address)) ? message! : null;
}
/** What an agent turn leaves the surface to do beyond showing the reply. */
export type AgentTurnResult = Result & {
  /** FloFi's engine stopped the capability the model called: the surface may hand this back to the model once (`phraseAgentOutcome`). */
  readonly feedback?: Omit<CopilotAgentFeedback, 'final'>;
  /** The step of the execution journey the user asked for; the surface starts its own deterministic journey (never the model). */
  readonly lifecycle?: CopilotAgentLifecycle;
};

// ── BUILD-FLOFI-AI-ORCHESTRATION-001: what an agent asked FloFi to do itself ─────────────────────────────────────────────────────────────────
/** What FloFi says around them. Short, and in the language it already answers in. */
const ASKS_COPY = {
  EN: { one: 'Review it before you create it.', several: 'Review each one before you create it.', updated: 'Updated. Review it before you create it.',
    unread: 'FloFi could not prepare that automation. Say it again in other words.', rest: 'The rest was not done. Ask for it after this.',
    dismissed: (count: number) => count === 1 ? 'Proposal dismissed.' : 'Proposals dismissed.', waiting: (count: number) => count === 0 ? 'No automation is waiting to be created.' : count === 1 ? 'Only one automation is waiting to be created.' : `Which one? ${count} automations are waiting to be created.` },
  PT: { one: 'Revise antes de criar.', several: 'Revise cada uma antes de criar.', updated: 'Atualizado. Revise antes de criar.',
    unread: 'O FloFi não conseguiu preparar essa automação. Peça de novo com outras palavras.', rest: 'O resto não foi feito. Peça depois disto.',
    dismissed: (count: number) => count === 1 ? 'Proposta descartada.' : 'Propostas descartadas.', waiting: (count: number) => count === 0 ? 'Nenhuma automação está esperando para ser criada.' : count === 1 ? 'Só uma automação está esperando para ser criada.' : `Qual delas? ${count} automações estão esperando para ser criadas.` },
} as const;
/** What the history keeps of a turn FloFi could not do whole, or of a rule it could not read. No person reads these. */
const ASKS_RECALL = { UNREAD: 'Flofi could not prepare that automation.', REST: 'Flofi said that the rest of the message was not done.', DISMISSED: 'Flofi dismissed a proposed automation, as the user asked. It was not created. It was', NOT_WAITING: 'Flofi said which proposed automations are still waiting to be created. None was dismissed.',
  LANGUAGE: { EN: 'Flofi writes its own messages in English from now on, as the user asked.', PT: 'Flofi writes its own messages in Portuguese from now on, as the user asked.', FOLLOW: 'Flofi writes its own messages in the language the user writes in, as the user asked.' } } as const;
/** The language the person asked for in a conversation opened again, from the lines its messages kept (`CopilotReply.recall`), latest last. Null: none, or they went back to the one they write in. */
export const languageAskedIn = (lines: readonly string[]): CopilotLanguage | null => { const last = lines.findLast(line => Object.values(ASKS_RECALL.LANGUAGE).some(own => own === line)); return last === ASKS_RECALL.LANGUAGE.EN ? 'EN' : last === ASKS_RECALL.LANGUAGE.PT ? 'PT' : null; };
/** What was not done, by the name a person has for it: one, and several of a kind. */
const NOT_DONE: Readonly<Record<CopilotLanguage, { readonly lead: string; readonly again: string; readonly and: string; readonly more: string; /** Of the plan too, in a turn that did something with it. */ readonly others: readonly [one: string, several: string] } & Readonly<Record<NotRunKind, readonly [one: string, several: string]>>>> = {
  EN: { lead: 'Not done: ', again: 'Ask for it again.', and: ' and ', more: 'the rest of your message', PLAN: ['the change to the plan', 'the changes to the plan'], others: ['the other request about the plan', 'the other requests about the plan'], AUTOMATIONS: ['an automation', 'the automations'], GUARDIANS: ['the Guardian', 'the Guardians'], ACCOUNT: ['what you asked about your account', 'what you asked about your account'],
    PORTFOLIO: ['the portfolio report', 'the portfolio reports'], EARNING: ['what your assets can earn', 'what your assets can earn'], GUIDED: ['the Bitcoin or Perps request', 'the Bitcoin or Perps requests'], ALLOCATION: ['the portfolio allocation', 'the portfolio allocations'], LANGUAGE: ['the change of language', 'the change of language'] },
  PT: { lead: 'Não fiz: ', again: 'Peça de novo.', and: ' e ', more: 'o resto da mensagem', PLAN: ['a mudança do plano', 'as mudanças do plano'], others: ['o outro pedido sobre o plano', 'os outros pedidos sobre o plano'], AUTOMATIONS: ['uma automação', 'as automações'], GUARDIANS: ['o Guardian', 'os Guardians'], ACCOUNT: ['o que você pediu da sua conta', 'o que você pediu da sua conta'],
    PORTFOLIO: ['o relatório da carteira', 'os relatórios da carteira'], EARNING: ['quanto seus ativos podem render', 'quanto seus ativos podem render'], GUIDED: ['o pedido de Bitcoin ou Perps', 'os pedidos de Bitcoin ou Perps'], ALLOCATION: ['a alocação da carteira', 'as alocações da carteira'], LANGUAGE: ['a troca de idioma', 'a troca de idioma'] },
};
const NOT_RUN_KINDS: ReadonlySet<unknown> = new Set(Object.keys(NOT_DONE.EN).filter(key => key === key.toUpperCase()));
/** One short sentence that names what was not done, in the order it was asked for. Fewer kinds than `count`: something more was not done, and FloFi cannot say what. `planned`: the same turn did one thing about the plan. */
function restText(language: CopilotLanguage, kinds: readonly NotRunKind[], count: number, planned = false): string {
  if (!kinds.length) return ASKS_COPY[language].rest;
  const copy = NOT_DONE[language], names = [...[...new Set(kinds)].map(kind => copy[kind === 'PLAN' && planned ? 'others' : kind][kinds.filter(other => other === kind).length > 1 ? 1 : 0]), ...count > kinds.length ? [copy.more] : []];
  return `${copy.lead}${names.length > 1 ? `${names.slice(0, -1).join(', ')}${copy.and}${names.at(-1)}` : names[0]}. ${copy.again}`;
}
/** The same, for a surface that stopped a step because the one it needed was not done (`agent-turn-order.ts`), or that knows what it could not do. */
export const restNotDone = (language: CopilotLanguage, kinds: readonly NotRunKind[] = []): Pick<CopilotReply, 'text'> & { readonly recall: string } => ({ text: restText(language, kinds, kinds.length), recall: ASKS_RECALL.REST });
/** Whether a note of a reply is that sentence, whichever it names: a surface that shows the notes of a proposal apart says it last. */
export const saysNotDone = (note: string): boolean => (['EN', 'PT'] as const).some(language => note === ASKS_COPY[language].rest || note.startsWith(NOT_DONE[language].lead));
type Answered = Extract<CopilotAgentResult, { ok: true }>;
/**
 * What the model wrote beside other things it asked for ("swap 10 USDC to ETH, and what is slippage?"), as an answer of its own. `apart`: the rest of the turn comes after it, so it neither ends the open
 * request nor says that a question is still waiting. `guardians`: the turn asks about them, so the cards on screen stay. `plans`: it changes the plan or starts a journey step.
 */
type AgentWords = Answered & { readonly apart: { readonly guardians: boolean; readonly plans: boolean } };
/**
 * One thing an agent turn does. `PLAN` is `finishAgentTurn` with the turn's result: the change of the plan, the journey step, or the model's own words when there is nothing else. `WORDS`: what it wrote
 * beside something else, which is `finishAgentTurn` with this step's own `result`. It comes first: it is what the person saw being written, and what FloFi did, or could not do, is the last word.
 */
export type AgentTurnStep = { readonly kind: 'PLAN' } | { readonly kind: 'WORDS'; readonly result: AgentWords } | { readonly kind: 'ASK'; readonly ask: SurfaceAsk };
export type AgentAskAnswer =
  | { readonly kind: 'REPLY'; readonly reply: CopilotReply; readonly next: CopilotConversation; readonly feedback?: Omit<CopilotAgentFeedback, 'final'> }
  | { readonly kind: 'SURFACE'; readonly ask: SurfaceAsk; readonly next: CopilotConversation };
/** An ask as this browser reads it: every one by its own module's reader, whatever the server sent. */
function readAsk(value: unknown): SurfaceAsk | null {
  const { kind, asked } = isRecord(value) ? value : {};
  switch (kind) {
    case 'PORTFOLIO': { const scope = portfolioScopeOf(asked); return scope && { kind, asked: scope }; }
    case 'EARNING': return isRecord(asked) ? { kind, asked: yieldScopeOf(asked) } : null;
    case 'GUARDIANS': { const read = readGuardianCall(asked); return read.ok ? { kind, asked: read.call } : null; }
    case 'AUTOMATIONS': { const read = readAutomationCall(asked); return read.ok ? { kind, asked: read.call } : null; }
    case 'ACCOUNT': { const call = accountAskOf(asked); return call && { kind, asked: call }; }
    case 'GUIDED': { const read = readGuidedCall(asked); return read.ok ? { kind, asked: read.call } : null; }
    case 'ALLOCATION': { const ask = allocationAskOf(asked); return ask && { kind, asked: ask }; }
    case 'LANGUAGE': { const read = readReplyLanguage(asked); return read && { kind, asked: read }; }
    default: return null;
  }
}
/** Compare closed calls only. A deposit cannot supply a position for discovery in its own turn. */
function pendingPool(intent: unknown, g: Extract<GuardianCall, { op: 'CREATE' }>['guardians'][number]): boolean {
  if (!isRecord(intent)) return false;
  const actions = intent.kind === 'ACTION' ? [intent.action] : intent.kind === 'COMPOSITION' && Array.isArray(intent.actions) ? intent.actions : [];
  return actions.some(action => {
    if (!isRecord(action) || action.type !== 'LIQUIDITY' || !Array.isArray(action.deposits)) return false;
    // The workflow tool omits a side whose amount the person has not supplied yet.
    const assets = isSolanaPositionProtocol(action.protocol) ? ['SOL', 'USDC'] : action.deposits.map(d => isRecord(d) ? d.asset : null);
    const protocol = action.protocol === 'ORCA' ? 'Orca Whirlpools' : action.protocol === 'METEORA' ? 'Meteora DLMM' : action.protocol === 'UNISWAP_V3' ? 'Uniswap V3' : null;
    return (g.type === 'LIQUIDITY' || g.type === 'REWARDS') && !g.wallets
      && (!g.protocols?.length || g.protocols.every(p => p === protocol))
      && (!g.networks?.length || g.networks.every(n => !action.network || n.toUpperCase() === action.network))
      && (!g.assets?.length || g.assets.every(asset => assets.includes(asset)));
  });
}

const dependsOnPool = (steps: readonly AgentTurnStep[], intent: unknown) => steps.some(step =>
  step.kind === 'ASK' && step.ask.kind === 'GUARDIANS' && [step.ask.asked, ...step.ask.more ?? []]
    .some(call => call.op === 'CREATE' && call.guardians.some(g => pendingPool(intent, g))));

/** The steps of a turn, and how many things the message asked for that none of them does, with what each was where it is known. */
function turnSteps(result: CopilotAgentResult): { readonly steps: readonly AgentTurnStep[]; readonly lost: number; readonly kinds: readonly NotRunKind[] } {
  if (!result.ok) return { steps: [{ kind: 'PLAN' }], lost: 0, kinds: [] };
  // A server that states only the older field of its one ask.
  const given: readonly unknown[] = Array.isArray(result.asks) && result.asks.length ? result.asks : result.portfolio ? [{ kind: 'PORTFOLIO', asked: portfolioIntentOf(result.portfolio) }] : result.earning ? [{ kind: 'EARNING', asked: result.earning }] : [];
  const plans = result.intent !== null || result.lifecycle !== null, at = plans ? Math.min(result.intentAt ?? given.length, given.length) : -1;
  const steps: AgentTurnStep[] = [], seen = new Set<string>();
  const kinds: NotRunKind[] = [];
  let lost = result.notRun ?? 0, guardians = -1;
  given.forEach((value, index) => {
    if (index === at) steps.push({ kind: 'PLAN' });
    const ask = readAsk(value), key = JSON.stringify(ask);
    if (seen.has(key)) return;
    if (!ask || seen.size >= AGENT_MAX_ASKS) { lost += 1; const { kind } = isRecord(value) ? value : {}; if (NOT_RUN_KINDS.has(kind)) kinds.push(kind as NotRunKind); return; }
    seen.add(key);
    const first = steps[guardians];
    if (ask.kind === 'GUARDIANS' && first?.kind === 'ASK' && first.ask.kind === 'GUARDIANS') { steps[guardians] = { kind: 'ASK', ask: { ...first.ask, more: [...first.ask.more ?? [], ask.asked] } }; return; }
    if (ask.kind === 'GUARDIANS') guardians = steps.length;
    steps.push({ kind: 'ASK', ask });
  });
  // "Swap 10 USDC to ETH, and answer in English": the language is of everything FloFi says in the turn, so it is settled before the rest.
  const spoken = steps.filter(step => step.kind === 'ASK' && step.ask.kind === 'LANGUAGE');
  if (spoken.length) steps.splice(0, steps.length, ...spoken, ...steps.filter(step => !spoken.includes(step)));
  // The words of a journey step alone go with it. What FloFi says of the things it did not do comes last. With nothing done at all there is no rest: the answer could not be read.
  const dependent = dependsOnPool(steps, result.intent);
  const said = Boolean(!dependent && result.text.trim() || result.yields || result.backtest || result.prices), apart = said && (result.intent !== null || steps.some(step => step.kind === 'ASK')), nothing = !steps.length && !plans && !said;
  if (at === given.length || !plans && (lost || said && !apart || nothing)) steps.push({ kind: 'PLAN' });
  // What the server names came after what is counted here: it stopped before it.
  const names = [...kinds, ...(result.notRunKinds ?? []).filter(kind => NOT_RUN_KINDS.has(kind))].slice(0, lost);
  if (!apart) return { steps, lost: nothing ? 0 : lost, kinds: names };
  const { text, truncated, market, tools, yields, backtest, prices } = result;
  return { steps: [{ kind: 'WORDS', result: { ok: true, text: dependent ? '' : text, intent: null, lifecycle: null, ...truncated ? { truncated } : {}, ...market ? { market } : {}, ...tools ? { tools } : {}, ...yields ? { yields } : {}, ...backtest ? { backtest } : {}, ...prices ? { prices } : {}, apart: { guardians: guardians >= 0, plans } } }, ...steps], lost, kinds: names };
}
/**
 * What an agent turn does, in the order the model asked: each ask read again here (one that does not read is dropped, and counted as not done), and `PLAN` where `finishAgentTurn` runs. All the
 * Guardian calls of a turn are one step, where the first of them was.
 *
 * A surface goes through them with the state each one leaves: `answerAgentAsk` for an ask, starting from `pending.before`, and `finishAgentTurn(pending, result, env, state)` for the plan and the
 * words, whose last argument is left out while no step came before.
 */
export const agentTurnSteps = (result: CopilotAgentResult): readonly AgentTurnStep[] => turnSteps(result).steps;
/** What an answer of the model asked for beside its change of the plan, as one lowercase text to look an address up in (`CopilotEnvironment.beside`). The closed fields of validated calls only. */
export function askedBeside(result: CopilotAgentResult): string {
  const { steps } = turnSteps(result);
  return !steps.some(step => step.kind === 'ASK') ? '[]' : `[${steps.flatMap(step => step.kind === 'ASK' ? [JSON.stringify(step.ask).toLowerCase()] : step.kind === 'PLAN' ? [PLAN_HERE] : []).join(',')}]`;
}
/** Whether an address of the message is what another call of it is about (a contact to save, a token to watch), and so nothing the plan left out. One written as a destination (`RECIPIENT`) is one, whatever else it is for. */
const ofAnother = (address: string, role: ReturnType<typeof financialIdentifiers>[number]['role'] | undefined, { beside }: Pick<CopilotEnvironment, 'beside'>): boolean => (role === 'UNKNOWN' || role === 'TOKEN') && Boolean(beside?.includes(address.toLowerCase()));
const asksGuardianCards = (result: CopilotAgentResult | undefined): boolean => result !== undefined && turnSteps(result).steps.some(step => step.kind === 'ASK' && step.ask.kind === 'GUARDIANS');
/** Whether a reply only says what FloFi has to read before it can answer. */
const readsMore = (value: CopilotReply): boolean => Boolean(value.portfolioRead || value.yieldRead || value.marketRead || value.conditionRead || value.guardianRead || value.lendingRead || value.pool);
/** The Guardian cards the conversation still holds are still on screen: the answer says so, because a surface closes the ones an answer does not carry. */
const carryingCards = <T extends Result>(turn: T): T => !turn.next.guardianCards?.length || turn.reply.guardianCards || readsMore(turn.reply) ? turn : { ...turn, reply: { ...turn.reply, guardianCards: turn.next.guardianCards } };
/** The person's own messages as this browser keeps them, latest last: what tells a number they wrote from one the model did. A button that says what they hold is not one. */
const personWords = (state: CopilotConversation): readonly string[] => state.transcript.flatMap(entry => entry.role === 'user' ? [entry.text] : []);
/**
 * Answers one thing an agent asked FloFi to do, against the state the step before it left (`pending.before` for the first).
 *
 *  - `REPLY`: FloFi's engine answered. A reply that asks for a read is no answer yet: the surface reads and calls this again with the facts, as for any local answer, and `next` is the state it gave.
 *    `feedback`: the model may correct its call, exactly as for `finishAgentTurn`; its next result is gone through again from the state this step started with.
 *  - `SURFACE`: the surface does it itself (the account, a guided flow, a saved automation) and then records it with `noteSurfaceReply(next, first ? text : '', recall)`.
 *
 * `first`: the person's message is not in the history yet. It is kept once, however many things it asked for, and each answer leaves one line that says nothing of theirs. `result`: the whole answer of
 * the model, for the market data its tools read and for what comes after this step.
 */
export function answerAgentAsk(pending: PendingTurn, state: CopilotConversation, ask: SurfaceAsk, env: CopilotEnvironment, { first, result }: { readonly first: boolean; readonly result: CopilotAgentResult }): AgentAskAnswer {
  const agentEnv: CopilotEnvironment = env.agent ? env : { ...env, agent: true }, text = pending.state.segment.at(-1) ?? '', words = personWords(pending.state);
  // The first step says what the message is about: the Guardian cards on screen stay only for a turn that asks about them. A card an earlier step of this turn put there stays too.
  const read = first && result?.ok ? withoutAgentShownMarket(state, result) : state, from = first && ask.kind !== 'LANGUAGE' && !asksGuardianCards(result) ? withoutGuardianTurn(read) : read, masks = pending.state.recipientMasks;
  if (ask.kind === 'ACCOUNT' || ask.kind === 'GUIDED' || ask.kind === 'AUTOMATIONS' && ask.asked.op !== 'PROPOSE' && ask.asked.op !== 'DISMISS') {
    // The language of the app, asked for here, is a later request than any for the language of the answers.
    const said = ask.kind === 'ACCOUNT' && ask.asked.area === 'PREFERENCES' && ask.asked.op === 'LANGUAGE' && from.languageSet ? { languageSet: ask.asked.value, language: ask.asked.value } : {};
    return { kind: 'SURFACE', ask, next: { ...from, ...said, ...masks ? { recipientMasks: masks } : {} } };
  }
  // The language asked for by a step before this one is this one's too.
  const heard: CopilotConversation = { ...pending.state, languageSet: state.languageSet ?? null }, spoken = conditionSpokenIn(heard, text, agentEnv), chosen = preferredLanguage(heard, agentEnv) ?? messageLanguage(text) ?? questionLanguage(text) ?? pending.state.language;
  // FloFi's open question, in the language of this answer. It is not said to be waiting right before the same turn answers it.
  const open = draftSpoken(from, agentEnv, ask.kind === 'LANGUAGE' && ask.asked.language !== 'FOLLOW' ? ask.asked.language : chosen), { question: _question, ...unasked } = open.draft ?? {} as Partial<Draft>, asked = open.draft && result?.ok && result.intent !== null ? { ...open, draft: unasked as Draft } : open; void _question;
  // A surface that reads no portfolio still says where it is.
  const elsewhere = (): TurnStart => answeredTurn(asked, text, chosen, reply('ANSWER', portfolioNotHereText(chosen), { topic: 'MARKET_DATA' }), PORTFOLIO_RECALL.WALLET, undefined);
  let feedback: Omit<CopilotAgentFeedback, 'final'> | undefined, start: TurnStart, whole: TranscriptEntry | undefined;
  switch (ask.kind) {
    // Only of an action does FloFi read the words beside the call ("except stablecoins"): a sentence is the model's reading, which the call states.
    case 'PORTFOLIO': { const intent: PortfolioIntent = { ...ask.asked, followUp: false }; start = agentEnv.portfolioReads && portfolioTurn(asked, text, agentEnv, chosen, pending.portfolio ?? null, { asked: readersRun(agentEnv) ? fittedTo(text, intent) : intent }) || elsewhere(); break; }
    case 'EARNING': start = agentEnv.portfolioReads && agentEnv.yieldReads && yieldTurn(asked, text, agentEnv, chosen, { kind: 'HOLDINGS', scope: ask.asked }) || elsewhere(); break;
    case 'ALLOCATION': start = agentEnv.portfolioReads ? allocationTurn(asked, agentEnv, chosen, ask.asked, (value, summary, extra) => answeredTurn(asked, text, chosen, value, summary, null, extra)) : elsewhere(); break;
    case 'LANGUAGE': {
      const languageSet = ask.asked.language === 'FOLLOW' ? null : ask.asked.language, language = languageSet ?? messageLanguage(text) ?? questionLanguage(text) ?? detectLanguage(text) ?? chosen, copy = learningCopy(language);
      start = answeredTurn(asked, text, language, reply('ANSWER', languageSet ? copy.language(languageSet) : copy.languageFollows, { recall: ASKS_RECALL.LANGUAGE[ask.asked.language], languageSet }), ASKS_RECALL.LANGUAGE[ask.asked.language], undefined, { languageSet, language });
      break;
    }
    case 'GUARDIANS': {
      const calls = [ask.asked, ...ask.more ?? []], independent: GuardianCall[] = [];
      const deferred: GuardianAsk[] = [];
      for (const call of calls) {
        if (call.op !== 'CREATE') { independent.push(call); continue; }
        const guardians = call.guardians.filter(g => !pendingPool(result?.ok ? result.intent : null, g));
        deferred.push(...call.guardians.filter(g => !guardians.includes(g)));
        if (guardians.length || !call.guardians.length) independent.push({ ...call, guardians });
      }
      if (!deferred.length) { start = guardianCallTurn(asked, text, agentEnv, spoken, calls, words); break; }
      // Kept as it was asked, for this account and these wallets, also when the page is closed: it is in the memory of this answer.
      const key = portfolioKeyOf(agentEnv), kept = asked.guardians?.key === key ? withoutLastGuardians(asked.guardians) : null, memory: GuardianMemory = { ...kept ?? { ids: [], key }, waiting: deferred }, notice = agentEnv.guardianReads && (agentEnv.surface ?? 'WEB') === 'WEB' ? waitingText(deferred, chosen) : waitingElsewhere(chosen);
      if (!independent.length) start = answeredTurn(asked, text, chosen, reply('ANSWER', notice, { topic: 'AUTOMATIONS', guardians: memory }), notice, undefined, { guardians: memory });
      else {
        start = guardianCallTurn({ ...asked, guardians: memory }, text, agentEnv, spoken, independent, words);
        if (start.kind === 'LOCAL' && !start.reply.guardianRead) start = { ...start, reply: { ...start.reply, notes: [...start.reply.notes, notice] } };
      }
      break;
    }
    case 'AUTOMATIONS': {
      if (ask.asked.op === 'DISMISS') {
        const { said, state: left, invalid } = rulesDismissed(asked, ask.asked.places, waitingRules(pending.before, agentEnv), spoken);
        start = answeredTurn(left, text, spoken, said, said.recall!, undefined);
        if (invalid) feedback = { intent: { kind: 'AUTOMATIONS', call: ask.asked }, outcome: 'CLARIFICATION', text: invalid, options: [] };
        break;
      }
      const call = ask.asked as ProposeCall, ctx: RuleContext = { ...rulesContext(asked, agentEnv, spoken, words, call, pending.before.backtests ?? null), beside: result?.ok ? JSON.stringify([result.intent, (result.asks ?? []).filter(other => other.kind !== 'AUTOMATIONS')]) : '' }, before = ownRules(pending.before, agentEnv), waiting = before.filter(item => !item.created && (asked.proposals ?? []).includes(item)), made = proposeRules(call, ctx),
        left = dropsOne(made, call, waiting.map(item => item.input), before.filter(item => item.created).map(item => item.input)),
        outcome: RulesOutcome = left ? { kind: 'INVALID', code: 'PROPOSALS_LEFT_OUT', field: 'rules', detail: `${waiting.length} proposals wait on screen and this call holds ${call.rules.length}. Nothing changed. ${waiting.length > RULE_LIMITS.rules ? 'They are more than one call holds: DISMISS the place of the one the user means and propose it changed, without replaces, in one answer' : 'Send again every one that stays, with the change in the one the user means'}, or the same call with dropsRest true if they want the others gone` } : made,
        said = rulesSaid(outcome, asked, agentEnv, spoken, before);
      start = 'read' in said ? { kind: 'LOCAL', reply: said.read, next: state } : answeredTurn(asked, text, spoken, said.reply, said.line, said.market, said.extra);
      if (!('read' in said)) whole = ruleLine(said);
      if ('invalid' in said && said.invalid) feedback = { intent: { kind: 'AUTOMATIONS', call }, outcome: 'CLARIFICATION', text: said.invalid.slice(0, COPILOT_AGENT_LIMITS.maxFeedbackLength), options: [] };
    }
  }
  if (start.kind !== 'LOCAL' || readsMore(start.reply)) return { kind: 'REPLY', reply: start.kind === 'LOCAL' ? start.reply : reply('ANSWER', ''), next: state };
  // The model's words come before this answer, not between the person and the question FloFi had open: it is still said to be waiting, here and once.
  const [message_, words_] = state.transcript.slice(-2), spoke = !first && message_?.role === 'user' && words_?.agent === true, shown = spoke && asked.draft ? withDraftReminder(start.reply, { ...pending.before, draft: asked.draft }, chosen) : start.reply;
  // The message is in the history once. A plan that was discarded before this step took it back out.
  const line = whole ?? start.next.transcript.at(-1)!, message = pending.state.transcript.at(-1)!, told = first ? pending.state.transcript : state.transcript.findLast(entry => entry.role === 'user')?.text === message.text ? state.transcript : [...state.transcript, message];
  // A payment those words asked about is still waiting for its answer. A request FloFi is completing goes on in the language just asked for.
  const next: CopilotConversation = { ...start.next, draft: !start.next.draft || !open.draft ? null : ask.kind === 'LANGUAGE' && ask.asked.language !== 'FOLLOW' ? { ...open.draft, intent: { ...open.draft.intent, language: ask.asked.language } } : open.draft, ...spoke && state.batchQuestion !== pending.before.batchQuestion && !start.next.draft ? { batchQuestion: state.batchQuestion } : {}, ...masks ? { recipientMasks: masks } : {}, transcript: bounded([...told, line]) };
  const turn = carryingCards(sealed({ reply: withRecall(shown, next), next }, agentEnv));
  return { kind: 'REPLY', reply: turn.reply, next: turn.next, ...feedback ? { feedback } : {} };
}
/**
 * BUILD-FLOFI-AGENTIC-HARNESS-002 (P06): whether a call that takes the place of the proposals on screen would drop one that nobody spoke of. "Make the ETH one 2800" is about one of the two there are, so the other is not dropped in
 * silence: the model says what becomes of it. Each proposal that waits is still there when the call holds it as it was, or another one about the same assets. A call of only ones that are there says that the others go. One that
 * holds some as they were, with as many others as there are left, names what each became, and so does a whole new list. Beside one that was created, only the page knows which a change about other assets
 * is of, and a proposal about the same assets as that one is a change of it, which the page keeps apart.
 */
function dropsOne(made: RulesOutcome, call: ProposeCall, waiting: readonly AutomationInput[], created: readonly AutomationInput[]): boolean {
  if (!call.replaces || call.dropsRest || waiting.length < 2) return false;
  // Behind a question of FloFi's own there is no model left to correct the call.
  if (made.kind === 'ASK') return made.pending !== null && !created.length && call.rules.length < waiting.length;
  if (made.kind !== 'PROPOSALS') return false;
  const left = [...waiting], bare = (input: AutomationInput) => ({ ...input, name: '' }), take = (place: number) => { if (place >= 0) left.splice(place, 1); return place >= 0; };
  const changed = made.items.filter(({ input }, at) => { const named = made.items.length === call.rules.length && call.rules[at]!.name; return !take(left.findIndex(item => sameValue(bare(item), bare(input)) && (!named || item.name === input.name))); });
  const others = changed.filter(({ input }) => !take(left.findIndex(item => aboutOf(item).assets === aboutOf(input).assets))), anew = others.length === changed.length, lost = left.filter(input => !created.some(item => aboutOf(item).assets === aboutOf(input).assets)).length;
  return changed.length > 0 && lost > 0 && !(created.length > 0 && anew) && !(others.length >= lost && (anew || changed.length < made.items.length));
}
/** The proposals of this wallet and this account. */
const ownRules = (state: CopilotConversation, env: CopilotEnvironment): readonly ProposedRule[] => { const key = portfolioKeyOf(env); return (state.proposals ?? []).filter(item => item.key === key); };
/** The proposals still waiting for their button, in the order they are shown. A single one written before the agent was on is one too. */
function waitingRules(state: CopilotConversation, env: CopilotEnvironment): readonly AutomationInput[] {
  const open = ownRules(state, env).filter(item => !item.created).map(item => item.input), shown = shownProposal(state);
  return open.length || !shown || state.proposals?.some(item => sameValue(item.input, shown)) ? open : [shown];
}
/**
 * Drops the proposals the person does not want any more. `waiting`: the ones there were before this message, which is what its places count, whatever an earlier step of the same turn dropped or added.
 * A place that is not there drops nothing, and the model hears what there is.
 */
function rulesDismissed(state: CopilotConversation, places: DismissCall['places'], waiting: readonly AutomationInput[], language: CopilotLanguage): { readonly said: CopilotReply; readonly state: CopilotConversation; readonly invalid?: string } {
  const copy = ASKS_COPY[language], inputs = places === 'ALL' ? waiting : places.flatMap(place => waiting[place - 1] ?? []);
  if (!waiting.length || places !== 'ALL' && inputs.length < places.length)
    return { said: reply('ANSWER', copy.waiting(waiting.length), { recall: ASKS_RECALL.NOT_WAITING, topic: 'AUTOMATIONS' }), state,
      invalid: waiting.length ? `places: there ${waiting.length === 1 ? 'is 1 proposal' : `are ${waiting.length} proposals`} on screen that nobody created yet. Nothing was dismissed.` : 'there is no proposal on screen that nobody created yet, so nothing was dismissed. A saved automation is ended with ARCHIVE.' };
  const recall = inputs.map(input => { const line = proposalRecall(input); return `${ASKS_RECALL.DISMISSED}${line.slice(line.indexOf(':'))}`; }).join(' ').slice(0, PORTFOLIO_RECALL_MAX).replace(/[\uD800-\uDBFF]$/, '');
  return { said: reply('ANSWER', copy.dismissed(inputs.length), { recall, topic: 'AUTOMATIONS', automationsDismissed: inputs }), state: inputs.reduce((left, input) => automationDismissed(left, input), state) };
}
/** What typed rules are resolved with: the wallet and the markets as for a written condition, the person's own messages, and the proposals a change is of. */
function rulesContext(state: CopilotConversation, env: CopilotEnvironment, language: CopilotLanguage, said: readonly string[], call: ProposeCall, /** The backtests there were when they wrote. */ seen: BacktestMemory | null | undefined = state.backtests): RuleContext {
  const all = ownRules(state, env), open = all.filter(item => !item.created), legacy = shownProposal(state);
  // One that was created is still what "make it 25" is of: its clock and the position it names were chosen once.
  const shown = open.length ? open.map(item => item.input) : legacy ? [legacy] : all.slice(-call.rules.length).map(item => item.input);
  return { ...conditionContext(state, env, language), said, marketFacts: env.marketFacts, shown, tested: rule => isTestedRule(rule, seen, env.timezone ?? 'UTC') ? 'SEEN' : isTestedRule(rule, state.backtests, env.timezone ?? 'UTC') ? 'NEW' : null, testedTokens: scenariosOf(state.backtests).flatMap(({ asset }) => asset.token ?? []), ...env.plan ? { plan: state.draft ? { ok: false, text: null, open: true } : env.plan } : {} };
}
type RulesSaid = { readonly read: CopilotReply } | { readonly reply: CopilotReply; readonly line: string; readonly extra: Partial<CopilotConversation>; readonly market?: MarketContext; /** For the model, never shown. */ readonly invalid?: string };
/** Its line in the history. A proposal is kept whole, at the length of a model's own reply: to change one number the model says all of it again. */
const ruleLine = ({ line, reply: said }: Extract<RulesSaid, { readonly line: string }>): TranscriptEntry => ({ role: 'assistant', text: line, ...said.automations ? { agent: true as const } : {} });
/** One outcome of typed rules as FloFi's reply, with the state it leaves. `before`: the proposals a change replaces, which are never the ones this same message made. */
function rulesSaid(outcome: RulesOutcome, state: CopilotConversation, env: CopilotEnvironment, language: CopilotLanguage, before: readonly ProposedRule[]): RulesSaid {
  const copy = ASKS_COPY[language], key = portfolioKeyOf(env), closed: Partial<CopilotConversation> = { rulesAsk: null };
  switch (outcome.kind) {
    case 'READ': return { read: outcome.conditionRead ? reply('ANSWER', '', { code: CONDITION_READ_CODE, conditionRead: outcome.conditionRead }) : reply('ANSWER', '', { code: MARKET_READ_CODE, marketRead: outcome.marketRead! }) };
    case 'ASK': {
      const options = outcome.options.map(option => option.label);
      return { reply: reply('ANSWER', outcome.text, { recall: outcome.recall, topic: 'AUTOMATIONS', ...options.length ? { options, verbatimOptions: true as const } : {} }), line: outcome.recall, ...outcome.invalid ? { invalid: outcome.invalid } : {},
        extra: outcome.pending ? { rulesAsk: { pending: outcome.pending, options: outcome.options, key } } : closed, ...outcome.tokens?.length ? { market: { list: outcome.tokens, ask: null, focus: [] } } : {} };
    }
    case 'FORM': return { reply: reply('ANSWER', outcome.text, { recall: outcome.recall, topic: 'AUTOMATIONS', link: { path: outcome.path, label: conditionCopy('OPEN', language) } }), line: outcome.recall, extra: closed };
    case 'INVALID': return { reply: reply('CLARIFICATION', copy.unread), line: ASKS_RECALL.UNREAD, extra: closed, invalid: `${outcome.code} at ${outcome.field}: ${outcome.detail}` };
    case 'PROPOSALS': {
      const { items, replaces } = outcome, line = items.map(item => item.recall).join(' '), kept = (state.proposals ?? []).filter(item => item.created || !(replaces && before.includes(item)) && !items.some(({ input }) => sameValue(input, item.input)));
      const [only] = items.length === 1 ? items : [];
      return { line, reply: reply('AUTOMATION_PROPOSAL', replaces ? copy.updated : only ? copy.one : copy.several, { recall: line.slice(0, PORTFOLIO_RECALL_MAX).replace(/[\uD800-\uDBFF]$/, ''), automations: items, ...replaces ? { automationsReplace: true as const } : {},
        ...only ? { automation: only.input, notes: only.notes } : {} }),
        extra: { ...closed, conditionAsk: null, marketMonitor: null, automation: only ? { input: only.input, created: false } : null, proposals: [...kept, ...items.map(({ input }) => ({ input, created: false, key }))].slice(-MAX_PROPOSALS) } };
    }
  }
}
/** The option of FloFi's open choice about an automation's rules that was pressed, or typed exactly, answered here: the label says what the person holds, so it is no message for a model. */
function rulesChosen(state: CopilotConversation, text: string, env: CopilotEnvironment, language: CopilotLanguage): TurnStart | null {
  const { options = [], pending, key } = state.rulesAsk ?? {}, option = pickedOption(options, text), open = option && key === portfolioKeyOf(env) ? rulesPendingOf(pending, env.now ?? Date.now()) : null;
  if (!option) return null;
  const from = withoutGuardianTurn(state), said: RulesSaid = open ? rulesSaid(answerRules(open, option.pick, rulesContext(from, env, language, personWords(state), open.call)), from, env, language, ownRules(from, env))
    : { reply: reply('CLARIFICATION', ASKS_COPY[language].unread), line: ASKS_RECALL.UNREAD, extra: { rulesAsk: null } };
  if ('read' in said) return { kind: 'LOCAL', reply: said.read, next: state };
  const done = answeredTurn(from, text, language, said.reply, said.line, said.market, said.extra);
  return done.kind !== 'LOCAL' ? done : { ...done, next: { ...done.next, transcript: bounded([...withUser(state, text, undefined, RULE_OPTION_CHOSEN).transcript, ruleLine(said)]) } };
}

/** BUILD-FLOFI-COPILOT-PRESENTATION-001: the history keeps a line naming each visual block, so the reply's own words stay within its bound. */
const agentEntry = (text: string): TranscriptEntry => ({ role: 'assistant', text: visualPlaceholders(text), agent: true });
/** What the history says of a journey step the surface starts. The two that only show something say what was answered. */
const stepLine = (step: CopilotAgentLifecycle): string => step === 'COSTS' ? 'Flofi answered what this would cost, from the simulation on the page.' : step === 'BLOCKER' ? 'Flofi answered what keeps the plan from going on.' : COPILOT_TRANSCRIPT.started + step;
/** The steps that only say something of the plan as it is now, so a plan the same message opened is the one they are about. */
const STEP_READS: ReadonlySet<CopilotAgentLifecycle> = new Set(['STATUS', 'COSTS', 'BLOCKER']);
/**
 * BUILD-FLOFI-AGENTIC-INTELLIGENCE-001: finishes an agent turn against the current state.
 *
 *  - a reply in natural language is shown as the model wrote it (bounded, no invented address) and kept in the history; nothing is proposed;
 *  - a workflow capability goes through the SAME deterministic resolution as every intent (`finishTurn`): validated again, references resolved
 *    against FloFi's state, authored through the exact grammar, shown as a proposal the user applies. When the engine stops it (something is
 *    missing, or FloFi cannot do it), `feedback` carries FloFi's own words so the model can say them naturally or correct its arguments;
 *  - a journey step is returned for the surface to start.
 * A changed workflow, proposal or wallet discards the answer, exactly as for the interpreter.
 *
 * BUILD-FLOFI-AI-ORCHESTRATION-001: `after` is the state the turn's asks left, when there were any before this step (`agentTurnSteps`): the message and FloFi's lines about them are already in it, and
 * they are no reason to discard the plan. What one of them changed is: a plan opened, or a wallet chosen, in the same turn is not the one the model read. A result whose only content is one ask of the
 * engine's is answered here directly.
 */
export const finishAgentTurn = (pending: PendingTurn, result: CopilotAgentResult, env: CopilotEnvironment, after?: CopilotConversation): AgentTurnResult => {
  const turn = after ? resumed(pending, after) : pending, done = agentFinished(turn, result, env, after ?? null);
  return sealed(carryingCards('apart' in result ? done : stillAsking(done, turn.asking, turn.before.market)), env);
};
/** The letters of a card, as letters: the page reads what the server sent again. */
const shownLetters = ({ shown }: BacktestCard): readonly string[] => (Array.isArray(shown) ? shown : []).filter((id): id is string => typeof id === 'string' && /^[A-Z]$/.test(id));
/** The model's own words as they are shown and kept: with FloFi's card of the markets a tool returned, and with the names of the contacts. No `entry`: it said nothing. */
function agentSaid({ text: written, truncated, yields, backtest, prices }: Pick<Answered, 'text' | 'truncated' | 'yields' | 'backtest' | 'prices'>, state: CopilotConversation, language: CopilotLanguage) {
  // B03: the markets a yield tool returned, drawn by FloFi from the tool's own result and shown under the model's words; it never typed their rates.
  const memory = backtest ? backtestMemoryOf(backtest.memory) : null, tested = memory ? backtest! : null, markets = yields && yieldContextOf(yields.context) ? yields : null, past = prices ? shownHistories(prices.shown) : null;
  const card = markets || tested || past ? { text: [tested?.text, past ? prices!.text : null, markets?.text].filter(Boolean).join('\n\n') } : null, text = written.trim(), named = withContactNames(text, state.recipientMasks), words = truncated && text ? `${named}\n\n${copilotCopy(language).agentTruncated}` : named;
  // What a model reads of it later: its own words and the ids of the markets, never the card, whose names a provider wrote.
  const noted = card ? [tested ? testedRecall(shownLetters(tested), tested.portfolio ? memory!.portfolio : null) : '', past ? historyRecall(past) : '', markets ? yieldNote(markets.context) : ''].filter(Boolean).join('\n') : null, own = agentEntry(text), entry: TranscriptEntry | null = noted ? { ...own, text: [own.text, noted].filter(Boolean).join('\n') } : text ? own : null;
  const kept: Partial<CopilotReply> = card && noted ? { recall: `${own.text.slice(0, Math.max(0, PORTFOLIO_RECALL_MAX - noted.length - 1)).replace(/[\uD800-\uDBFF]$/, '')}\n${noted}`.trim(), ...markets ? { yields: markets.context } : {}, ...memory ? { backtests: memory } : {} } : {};
  return { text, card, said: card ? [words, card.text].filter(Boolean).join('\n\n') : words, entry, kept };
}
/**
 * A payment to several contacts the model has just asked something about in its own words: the answer completes it. A second question can follow a network or per-person answer. Keep only the bounded
 * payment request, never a new topic.
 */
function paymentAsked({ before, state, snapshot }: PendingTurn, env: CopilotEnvironment): CopilotConversation['batchQuestion'] {
  const held = before.batchQuestion, contacts = env.recipients ?? [], answer = state.segment.at(-1) ?? '';
  const continued = held && !contextChange(held.snapshot, snapshot) && held.words.length < COPILOT_V2_LIMITS.maxSegmentUserTurns
    && (exactBatchNetwork(answer) || eachPayment(answer, contacts) || /^(?:os dois|as duas|ambos|ambas|both)[.!]?$/i.test(answer.trim()));
  const payment = newestNamedBatch(state, contacts) ? state.segment : continued ? [...held.words, answer] : null;
  return contacts.length && payment ? { words: payment, snapshot } : null;
}
/** The model's words before the rest of its turn. Only the history and what its tools showed change: the open request, FloFi's question and the plan are for what comes after. They count as a turn of the conversation (`ledger`), as a bare value said next may answer them. */
function agentWords(pending: PendingTurn, result: AgentWords, env: CopilotEnvironment, after: CopilotConversation | null): AgentTurnResult {
  const read = withoutAgentShownMarket(after ?? pending.before, result), from = after || result.apart.guardians ? read : withoutGuardianTurn(read), masks = pending.state.recipientMasks;
  const { said, entry, kept } = agentSaid(result, pending.state, preferredLanguage(pending.state, env) ?? pending.state.language), batchQuestion = !from.draft && !result.apart.plans ? paymentAsked(pending, env) : null;
  return tallied({ reply: reply('ANSWER', said, { agent: true, ...kept }), next: { ...from, ledger: pending.state.ledger!, ...batchQuestion ? { batchQuestion } : {}, ...masks ? { recipientMasks: masks } : {}, transcript: bounded([...after ? after.transcript : pending.state.transcript, ...entry ? [entry] : []]) } }, env);
}
/** The turn as its asks left it: the same message and the same open request, in the state of now. */
function resumed(pending: PendingTurn, after: CopilotConversation): PendingTurn {
  const { segment, ledger, recipientMasks } = pending.state, held = pending.before.batchQuestion;
  const before: CopilotConversation = held && !after.batchQuestion ? { ...after, batchQuestion: held } : after;
  return { ...pending, before, state: { ...before, draft: null, segment, ledger: { ...after.ledger ?? ledger ?? EMPTY_LEDGER, turns: Math.max(after.ledger?.turns ?? 0, ledger?.turns ?? 0) }, ...recipientMasks ? { recipientMasks } : {} } };
}
/**
 * BUILD-FLOFI-UNIVERSAL-ONRAMP-001: what of a request stands beside a purchase with money. "Deposit 500 reais and put it all in Aave": the 500 is the money paid, a half of it is too, and "all" is of what was
 * bought, which has not arrived and nobody knows how much it is. So a step that takes from the wallet what a purchase may deliver keeps only the amount the message writes for it, with the token's name ("50
 * USDC") or as dollars where reais were paid; any other is asked. The rest of the request only loses the very figure that was paid. Null: there is no purchase.
 */
function purchaseReading(text: string, beside: string | undefined) {
  const purchase = purchaseBeside(beside);
  if (!purchase) return null;
  /** Whether a step takes what the purchase may bring. One of a debt or of a deposit does not, and neither does one asked for before it. */
  const takes = (type: CopilotAction['type'] | null, asset: string | null, network: CopilotNetwork | null): boolean => !purchase.after && type !== 'REPAY' && type !== 'WITHDRAW' && type !== 'BORROW' && mayDeliver(purchase, asset, network);
  const paid = (value: string): boolean => purchase.amount === canonicalDecimal(value), dollars = (money: string | null): boolean => money === 'USD' && purchase.currency !== null && purchase.currency !== 'usd';
  /** Written for the step: as often as steps say it, and once more where it is the money paid as well. */
  const written = (value: string, asset: string | null, network: CopilotNetwork | null, claims: number, worth: boolean): boolean => {
    const all = figuresWritten(text, value, asset ?? PURCHASED, network), own = all.filter(({ money, token }) => dollars(money) || !worth && token && (money === null || money.toLowerCase() !== purchase.currency));
    return own.length >= claims && all.length >= claims + (paid(value) ? 1 : 0);
  };
  const kept = (value: string, type: CopilotAction['type'] | null, asset: string | null, network: CopilotNetwork | null, claims: number, worth: boolean): boolean => !takes(type, asset, network) && !paid(value) || written(value, asset, network, claims, worth);
  return {
    /** What is left of an amount. `claims`: how many steps say this figure of this token. */
    money: (value: string | null, type: CopilotAction['type'] | null, asset: string | null, network: CopilotNetwork | null, claims = 1): string | null => value !== null && !kept(value, type, asset, network, claims, false) ? null : value,
    worth: (value: string, type: CopilotAction['type'] | null, asset: string | null, network: CopilotNetwork | null): boolean => kept(value, type, asset, network, 1, true),
    share: (given: AgentStep, type: CopilotAction['type'] | null, asset: string | null, network: CopilotNetwork | null): boolean => given.ofStep === true || !takes(type, asset, network),
  };
}
/**
 * The same request without it, taken out once, before anything reads it, so that one step, several and every later answer agree. What the message writes with the token itself ("500 USDC") stays. A change of
 * a step is judged where its step is known (`purchaseInChange`).
 */
function besidePurchase(intent: CopilotIntentV2, typed: AgentTyped, text: string, beside: string | undefined): { readonly intent: CopilotIntentV2; readonly typed: AgentTyped } {
  const own = purchaseReading(text, beside);
  if (!own) return { intent, typed };
  const draft = (intent.kind === 'ACTION' || intent.kind === 'COMPOSITION') && intent.draft === true, read = intent.kind === 'ACTION' || intent.kind === 'INSERT' ? [intent.action] : intent.kind === 'COMPOSITION' ? intent.actions : [];
  // A deposit's amount cannot be left open: in a plan that is laid out it is the "none yet" of its card, and elsewhere the deposit is asked for.
  const pool = <T extends { readonly deposits: readonly CopilotDeposit[]; readonly network: CopilotNetwork | null }>(given: T): T => ({ ...given, deposits: given.deposits.flatMap(item => own.money(item.maxAmount, 'LIQUIDITY', item.asset, given.network) !== null ? [item] : draft ? [{ ...item, maxAmount: '0' }] : []) });
  const claims = (action: CopilotAction): number => action.type === 'LIQUIDITY' ? 1 : read.filter(other => other.type !== 'LIQUIDITY' && other.amount === action.amount && inputAssetOf(other) === inputAssetOf(action)).length;
  const actions = read.map((action): CopilotAction => action.type === 'LIQUIDITY' ? pool(action) : { ...action, amount: own.money(action.amount, action.type, inputAssetOf(action), inputNetworkOf(action), claims(action)) }), goal = intent.kind === 'GOAL' ? intent.goal : null;
  const held = goal ? own.money(goal.source.amount, null, goal.source.asset, goal.source.network) : null;
  const step = <T extends AgentStep>(given: T, type: CopilotAction['type'] | null, asset: string | null, network: CopilotNetwork | null, taken: boolean): T => {
    const { share, worth, amountSaid, ...rest } = given;
    return { ...rest, ...share && own.share(given, type, asset, network) ? { share } : {}, ...worth !== undefined && own.worth(worth, type, asset, network) ? { worth } : {}, ...amountSaid !== undefined && !taken ? { amountSaid } : {} } as T;
  };
  return { intent: intent.kind === 'ACTION' || intent.kind === 'INSERT' ? { ...intent, action: actions[0]! } : intent.kind === 'COMPOSITION' ? { ...intent, actions }
    : intent.kind === 'GOAL' ? { ...intent, goal: { ...intent.goal, source: { ...intent.goal.source, amount: held }, ...intent.goal.liquidity ? { liquidity: pool(intent.goal.liquidity) } : {} } } : intent,
  typed: { ...typed, ...typed.steps ? { steps: typed.steps.map((given, at) => { const action = read[at], now = actions[at]; return action && now ? step(given, action.type, inputAssetOf(action), inputNetworkOf(action), action.type !== 'LIQUIDITY' && now.type !== 'LIQUIDITY' && action.amount !== now.amount) : given; }) } : {},
    ...typed.goal ? { goal: step(typed.goal, null, goal?.source.asset ?? null, goal?.source.network ?? null, held !== (goal?.source.amount ?? null)) } : {} } };
}
/** A change of the request that is still open, without what it takes from the purchase beside it: how much is then asked again. */
function openBesidePurchase(open: Draft, intent: Extract<CopilotIntentV2, { kind: 'EDIT' }>, typed: AgentTyped, state: CopilotConversation, env: CopilotEnvironment): { readonly intent: Extract<CopilotIntentV2, { kind: 'EDIT' }>; readonly typed: AgentTyped } {
  const goal = open.intent.kind === 'GOAL' ? open.intent.goal : null, all = draftActions(open.intent), step = goal ? { type: 'SWAP', network: goal.source.network, inputAsset: goal.source.asset, outputAsset: null, amount: null, slippageBps: null } as CopilotAction : all.find(action => action.type !== 'LIQUIDITY' && action.amount === null) ?? all[0];
  if (!step || !purchaseInChange(intent.changes, typed.change, step, state, env)) return { intent, typed };
  const { share: _share, worth: _worth, amountSaid: _said, amountChange: _by, ...change } = typed.change ?? {}; void _share; void _worth; void _said; void _by;
  return { intent: { ...intent, changes: { ...intent.changes, amount: null, deposits: [] } }, typed: { ...typed, ...typed.change ? { change } : {} } };
}
/** Whether a change of this step takes its amount from the purchase beside it, in any of the ways a change says how much. */
function purchaseInChange(changes: CopilotChanges, change: AgentChange | undefined, action: CopilotAction, state: CopilotConversation, env: CopilotEnvironment): boolean {
  const own = purchaseReading(state.segment.at(-1) ?? '', env.beside), asset = changes.inputAsset ?? inputAssetOf(action), network = changes.network ?? inputNetworkOf(action), by = change?.amountChange;
  const taken = (value: string, of: string | null) => own!.money(value, action.type, of, network) === null;
  return own !== null && (changes.amount !== null && taken(changes.amount, asset) || changes.deposits.some(deposit => taken(deposit.maxAmount, deposit.asset)) || by?.unit === 'TOKEN' && by.op !== 'MULTIPLY' && taken(by.value, asset)
    || change?.worth !== undefined && !own.worth(change.worth, action.type, asset, network) || change?.share !== undefined && !own.share(change, action.type, asset, network));
}
function agentFinished(pending: PendingTurn, result: CopilotAgentResult, env: CopilotEnvironment, after: CopilotConversation | null): AgentTurnResult {
  const agentEnv: CopilotEnvironment = { ...env, agent: true, beside: (env.beside ?? '') + askedBeside(result) };
  if (!result.ok) return finishTurn(pending, result, agentEnv);
  if ('apart' in result) return agentWords(pending, result as AgentWords, agentEnv, after);
  const { steps, lost, kinds } = turnSteps(result), [only] = steps;
  if (!after && steps.length === 1 && only?.kind === 'ASK') {
    const answered = answerAgentAsk(pending, pending.before, only.ask, agentEnv, { first: true, result });
    if (answered.kind === 'REPLY') { const { kind: _kind, ...turn } = answered; void _kind; return turn; }
  }
  const words = result.intent === null && !result.lifecycle, latest = pending.state.segment.at(-1) ?? '';
  // A change of the plan or a journey step is about something else than the Guardian cards on screen. The model's words are not, and neither is a turn that asked about them.
  const on = (state: CopilotConversation) => { const read = withoutAgentShownMarket(state, result); return words || asksGuardianCards(result) ? read : withoutGuardianTurn(read); };
  // P02/P03: what this turn's market tools returned is memory BEFORE a capability call is resolved, so "research it, then buy it" in one turn
  // resolves against the token just read (the engine still accepts only that token's exact asset).
  const turn: PendingTurn = { ...pending, state: on(pending.state), before: on(pending.before) };
  // BUILD-FLOFI-DEFI-INTELLIGENCE-001 (A04, B04): a refusal in place of FloFi's report. Only of an action: the model has a call for the report and for what the person's own assets could earn, and is told
  // no balance, so its words hold none to keep from anyone. What a typed sentence was about is the model's to say.
  if (words && !after && readersRun(agentEnv)) {
    const instead = portfolioInstead(turn, agentEnv, portfolioGuard(latest, result.text, turn.portfolio?.thread ?? null));
    if (instead) return instead;
    const earning = asksYield(latest) && namesOwnFunds(latest) && balanceRefusal(result.text) && agentEnv.portfolioReads && agentEnv.yieldReads
      ? yieldTurn(turn.before, latest, agentEnv, preferredLanguage(turn.state, env) ?? messageLanguage(latest) ?? questionLanguage(latest) ?? turn.state.language, { kind: 'HOLDINGS', scope: {} }) : null;
    if (earning?.kind === 'LOCAL') return { reply: earning.reply, next: earning.next };
  }
  const language = preferredLanguage(turn.state, env) ?? turn.state.language, m = copilotCopy(language), asking = draftSpoken(turn.before, agentEnv, language);
  // The rest of the message, said once and shortly: with what was done, or alone when that is all there is to say.
  const planned = result.intent !== null || result.lifecycle !== null;
  const withRest = <T extends Result>(done: T): T => !lost || done.reply.kind === 'FAILED' || readsMore(done.reply) ? done
    : { ...done, reply: done.reply.text.trim() ? { ...done.reply, notes: [...done.reply.notes, restText(language, kinds, lost, planned)] } : { ...done.reply, text: restText(language, kinds, lost, planned) } };
  // After an ask the message stays in the history, so what became of the rest of it does too.
  const untold = (discarded: Result): Result => !after ? discarded : { ...discarded, next: { ...discarded.next, transcript: bounded([...discarded.next.transcript, { role: 'assistant', text: COPILOT_TRANSCRIPT.declined + discarded.reply.text }]) } };
  if (result.intent !== null) {
    const typed = agentTypedOf(result.typed), finished = finishTurn(turn, { ok: true, intent: result.intent as CopilotIntentV2, typed, ...result.contextKey ? { contextKey: result.contextKey } : {} }, agentEnv);
    const again = (result.intent as { readonly kind?: unknown }).kind === 'REPEAT', resolved = finished.reply.kind === 'PROPOSAL' && (typed.placement || again) ? { ...finished, reply: { ...finished.reply, ...typed.placement ? { placement: typed.placement } : {}, ...again ? { again: true as const } : {} } } : finished;
    // A turn discarded for a changed workflow, proposal or wallet is over: nothing to correct, and its history holds no reply of this turn.
    const stale = contextChange(turn.snapshot, snapshotOf(agentEnv)) !== null || (Boolean(turn.contextKey) && result.contextKey !== undefined && result.contextKey !== turn.contextKey);
    if (stale) return untold(resolved);
    const [previous, last] = resolved.next.transcript.slice(-2), written = last?.role === 'assistant' && (after ? previous?.text === after.transcript.at(-1)?.text : previous?.role === 'user');
    const feedback = written && !dependsOnPool(steps, result.intent) ? agentFeedbackFor(resolved.reply, result.intent, typed, agentEnv, resolved.next) : null;
    return { ...withRest(resolved), ...feedback ? { feedback } : {} };
  }
  // Words, and a step that only says something of the plan as it is, hold for the plan an ask of the same message opened.
  const holds = after !== null && (words || STEP_READS.has(result.lifecycle!)), change = holds ? null : contextChange(turn.snapshot, snapshotOf(env));
  if (change || !holds && turn.contextKey && result.contextKey !== undefined && result.contextKey !== turn.contextKey)
    return untold({ reply: reply('FAILED', change === 'PROPOSAL' ? m.proposalChanged : change === 'WALLET' ? m.walletChanged : m.workflowChanged), next: closeSegment(turn.before) });
  // BUILD-FLOFI-AI-ORCHESTRATION-001: a reply in words plans nothing, so it is shown as it was written: "Should I buy 2 NFTs?" is a question, and its answer
  // is not a purchase to check. What the person decides next is checked when it is a call.
  // Said already, before the rest of the turn (`WORDS`): only what comes after it is left.
  const { text, card, said, entry: spoken, kept: extra } = after && steps.some(step => step.kind === 'WORDS') ? agentSaid({ text: '' }, turn.state, language) : agentSaid(result, turn.state, language);
  if (!text && !card && !result.lifecycle && !lost) return finishTurn(turn, { ok: false, code: 'COPILOT_RESPONSE_INVALID' }, agentEnv);
  // FloFi's open question (a draft) survives a side conversation: the model answered something else, the request is still there to complete, and
  // FloFi says so, as after any aside, so a later "yes" or amount answers a question the user has just been shown again.
  // With no open question the exchange is over as a request: the next message's deterministic checks (whose address, which position, "to my
  // wallet", test-network wording) read that message only, never the words of an earlier chat. What carries over is the model's own reading of the
  // conversation, and an address the user wrote (`Grounding.addressText`).
  // After other steps of the turn, the request is as they left it, and so is what FloFi just asked about it.
  const draft = asking.draft, state = turn.state, left: CopilotConversation = !after ? { ...state, segment: state.segment.slice(0, -1) } : { ...turn.before, ledger: state.ledger!, ...state.recipientMasks ? { recipientMasks: state.recipientMasks } : {} };
  const entry: TranscriptEntry = spoken ?? (!result.lifecycle ? { role: 'assistant', text: ASKS_RECALL.REST } : agentEntry(stepLine(result.lifecycle)));
  const batchQuestion = !draft && !result.lifecycle ? paymentAsked(turn, env) : null;
  const next: CopilotConversation = draft ? { ...left, draft, transcript: bounded([...state.transcript, entry]) }
    : { ...closeSegment(left), ...batchQuestion ? { batchQuestion } : {}, transcript: bounded([...state.transcript, entry]) };
  const kept: Partial<CopilotReply> = { ...text || card || result.lifecycle ? { agent: true as const } : { recall: ASKS_RECALL.REST }, ...extra };
  const answered = draft && !result.lifecycle && !after ? withDraftReminder(reply('ANSWER', said, kept), asking, language) : reply('ANSWER', said, kept);
  return tallied(withRest({ reply: answered, next, ...result.lifecycle ? { lifecycle: result.lifecycle } : {} } as AgentTurnResult), agentEnv) as AgentTurnResult;
}
/**
 * BUILD-FLOFI-MARKET-CONTEXT-TELEGRAM-001 (P02): the market data the model showed with FloFi's market tools becomes the conversation's market memory,
 * exactly like a deterministic answer's (`state.market`): the list as the reply presented it and the token(s) researched or compared, each by its
 * exact identity from FloFi's own tool output (`marketContextFromTools`, checked again here). Only that replaces what "the 2nd" or "the token we
 * just analyzed" means; a turn whose market reads returned nothing leaves the memory as it was.
 */
const yieldNote = (context: YieldContext): string => context.focus && context.ids.length < 2 ? context.ask === 'HISTORY' ? YIELD_RECALL.HISTORY(context.focus) : YIELD_RECALL.MARKET(context.focus)
  : context.ask === 'COMPARE' ? YIELD_RECALL.COMPARED(context.ids) : context.ask === 'HISTORY' && !context.focus ? YIELD_RECALL.HISTORIES(context.ids) : YIELD_RECALL.LIST(context.ids);
function withoutAgentShownMarket(before: CopilotConversation, result: Extract<CopilotAgentResult, { ok: true }>): CopilotConversation {
  const tested = result.backtest ? backtestMemoryOf(result.backtest.memory) : null, state = tested ? { ...before, backtests: tested } : before;
  // The markets of a yield tool are the list now, and a list of tokens shown by another tool ends the markets shown before it.
  const shown = result.yields ? yieldContextOf(result.yields.context) : null;
  if (shown) return { ...state, market: null, yields: { ...shown, last: true }, guardians: withoutGuardianList(state) };
  const patch = result.market === undefined ? null : marketPatchOf(result.market);
  const ran = (pattern: RegExp) => result.tools?.some(name => pattern.test(name)) ?? false;
  let market = patch ? applyMarketPatch(state.market, patch) : state.market ?? null;
  // A market read the model showed without a checked result for the memory: what it showed is not what "the 2nd" or "that token" may mean now, so
  // the older list or focus is not left to answer them (asked, never resolved to an older token).
  if (market && !patch?.list && ran(/^discover_(?:solana_)?tokens$/)) market = { ...market, list: [], ask: null, focus: patch?.focus ?? [] };
  if (market && !patch && ran(/^(?:research_(?:solana_)?token|compare_(?:solana_)?tokens)$/)) market = { ...market, focus: [] };
  return market === (state.market ?? null) ? state : { ...state, market, ...patch?.list?.length ? { yields: null, guardians: withoutGuardianList(state) } : {} };
}
/**
 * The engine outcomes a model may put into its own words: a question, a refusal or a failure to prepare that is only FloFi's sentence (and its
 * answer buttons). Never one that carries a saved name or an address (those never leave for a model provider), a read FloFi still has to make, an
 * offer, an automation, or a transport failure; those are shown as FloFi wrote them.
 * BUILD-FLOFI-AI-ORCHESTRATION-001: a coded outcome goes too when its code is about the request itself (`REQUEST_CODES`), so the model learns that the protocol,
 * the token or the range is what is missing. Never one written from what the person holds: their liquidity or lending positions, or a figure from a balance.
 */
const REQUEST_CODES: ReadonlySet<string> = new Set(['COPILOT_PURCHASE_CLARIFICATION', 'COPILOT_LENDING_PROTOCOL_REQUIRED', 'COPILOT_LENDING_MARKET_REQUIRED', 'COPILOT_DEPOSIT_REQUIRED',
  'COPILOT_RANGE_REQUIRED', 'COPILOT_RANGE_UNSUPPORTED', 'COPILOT_RANGE_NOT_FOUND', 'COPILOT_RANGE_BOUND_REQUIRED', 'COPILOT_RANGE_PERCENT_REQUIRED', 'COPILOT_RANGE_PERCENT_NOT_FOUND', 'COPILOT_RANGE_OUT_OF_RANGE',
  'COPILOT_RANGE_INVALID', 'COPILOT_RANGE_ORDER_INVALID', 'COPILOT_RANGE_TICKS_INVALID', 'ASSET_UNKNOWN', 'ASSET_ADDRESS_INVALID', 'ASSET_DECIMALS_MISMATCH', 'ASSET_CATALOG_UNAVAILABLE', 'UNIVERSAL_ASSET_UNKNOWN', 'UNIVERSAL_ASSET_INVALID', 'UNIVERSAL_ASSET_AMBIGUOUS', 'SWAP_NATIVE_ASSET_UNSUPPORTED',
  'TEST_NETWORK_NOT_AVAILABLE', 'AGENT_ROLLOUT_NOT_APPROVED', 'INVALID_ASSET_PAIR', 'COPILOT_SLIPPAGE_OUT_OF_RANGE', 'COPILOT_DUPLICATE_DEPOSIT']);
function agentFeedbackFor(value: CopilotReply, intent: unknown, typed: AgentTyped, env: CopilotEnvironment, next: CopilotConversation): Omit<CopilotAgentFeedback, 'final'> | null {
  if (value.code !== undefined && !REQUEST_CODES.has(value.code) || value.kind !== 'CLARIFICATION' && value.kind !== 'UNSUPPORTED' && value.kind !== 'FAILED') return null;
  // What FloFi read of a liquidity position, or of what the person owes or deposited on Solana, may be in its sentence.
  if ((intent as { readonly kind?: unknown } | null)?.kind === 'POSITION' || env.verified?.lending?.positions && /"type":"(?:SUPPLY|BORROW|REPAY|WITHDRAW)"|"use":"SUPPLY"/.test(JSON.stringify(intent))) return null;
  if (value.offer || value.automation || value.manage || value.memory || value.recipientSave || value.pool || value.lendingRead || value.marketRead
    || value.verbatimOptions || value.link) return null;
  const text = [value.text, ...value.notes].join(' ').trim(), options = value.options;
  if (!text || text.length > COPILOT_AGENT_LIMITS.maxFeedbackLength || options.length > COPILOT_AGENT_LIMITS.maxFeedbackOptions
    || options.some(option => option.length > COPILOT_LIMITS.maxOptionLength)) return null;
  const all = [text, ...options].join('\n'), recipients = [...env.recipients ?? [], ...next.recipientMasks ?? []], amounts = privateAmounts(env, next);
  if (redact(all, all.length) !== all || (recipients.length > 0 && maskSavedRecipients(all, recipients) !== all) || withoutFigures(all, amounts) !== all) return null;
  return { intent, outcome: value.kind, text, options: [...options], ...Object.keys(typed).length ? { typed } : {} };
}
/** A contact's number in a model's reply, as the person knows it. The history keeps the number. */
const withContactNames = (text: string, masks: readonly SavedRecipient[] | undefined): string => {
  if (!masks?.length || !text.includes('[#')) return text;
  // One that was renamed since is called what it is called now.
  const names = new Map([...contactRefs(masks)].map(([id, ref]) => [ref, masks.findLast(recipient => recipient.id === id)!.label]));
  return text.replace(/\[#\d{1,3}\]/g, ref => names.get(ref) ?? ref);
};
/**
 * The model's own words for an engine outcome (`AgentTurnResult.feedback`): the reply keeps FloFi's answer buttons, its state and its metadata;
 * only the sentence changes, and the history keeps what the user was actually told. An empty or unusable text leaves FloFi's own sentence.
 */
export function phraseAgentOutcome(outcome: AgentTurnResult, phrased: CopilotAgentResult): AgentTurnResult {
  const { feedback: _feedback, ...kept } = outcome;
  void _feedback;
  const text = phrased.ok && phrased.intent === null && !phrased.lifecycle ? phrased.text.trim() : '';
  if (!text) return kept;
  const transcript = kept.next.transcript, last = transcript.at(-1), rest = kept.reply.notes.filter(saysNotDone);
  return { reply: { ...kept.reply, text: withContactNames(text, kept.next.recipientMasks), notes: rest, agent: true },
    next: { ...kept.next, transcript: bounded([...last?.role === 'assistant' ? transcript.slice(0, -1) : transcript, agentEntry(text)]) } };
}

/** "Para mim" / "to my wallet", or a saved name, in the user's latest words: a new destination that replaces a carried one. */
function releasesRecipient(state: CopilotConversation, env: CopilotEnvironment, extras: Extras): boolean {
  if (extras.typed) return stepTyped(extras, 0).recipientRef !== undefined;
  const latest = state.segment.at(-1) ?? '', recipients = env.recipients ?? [];
  return SELF_RECIPIENT.test(latest) || (recipients.length > 0 && (Boolean(extras.savedRecipient) || matchSavedRecipients(latest, recipients).kind !== 'NONE'));
}
/** The operation(s) an intent is about, to tell a continuation of the open request from a new one. */
const operationsOf = (intent: CopilotIntentV2): string => intent.kind === 'ACTION' ? intent.action.type : intent.kind === 'COMPOSITION' ? intent.actions.map(action => action.type).join('+')
  : intent.kind;
/**
 * BUILD-FLOFI-UNIFIED-COPILOT-001: what a model answer inherits from FloFi's open question. The step an edit pinned stays pinned only for the same
 * edit or repeat that names no step of its own ("remove step 2" after an edit question of step 1 targets step 2); the saved recipient the user
 * named stays chosen only while the request is the same operation (a new bridge never inherits the send's "Ana"). Other extras behave as before.
 */
function carriedOver(draft: Draft | null, intent: CopilotIntentV2): Extras {
  if (!draft?.extras) return {};
  const { target, savedRecipient, capStep, capFunded, batchAsked: _asked, ...rest } = draft.extras;
  void _asked;
  const unnamed = (intent.kind === 'EDIT' || intent.kind === 'REPEAT') && intent.target.step === null && intent.target.ordinal === null;
  // BUILD-FLOFI-BETA-CRITICAL-RECOVERY-001 (workflow review): a cap question or answer belongs to the same steps only (never another request's).
  const same = operationsOf(draft.intent) === operationsOf(intent);
  return { ...rest, ...target && unnamed && draft.intent.kind === intent.kind ? { target } : {},
    ...savedRecipient && same ? { savedRecipient } : {}, ...capStep !== undefined && same ? { capStep } : {}, ...capFunded && same ? { capFunded } : {} };
}
/** The one action of a request, or null when it is several or none. */
const soleAction = (intent: CopilotIntentV2): CopilotAction | null => intent.kind === 'ACTION' ? intent.action : null;
/**
 * BUILD-FLOFI-AI-ORCHESTRATION-001: what an agent's new call inherits from FloFi's open question: only what FloFi itself settled for the same operation, and only
 * where the call says the same thing. A value FloFi carried vouches for that value and no other; a protocol or a position chosen with a button gives way to the
 * one typed now. What the earlier call typed is never inherited: the new one restates the request.
 */
function agentCarriedOver(draft: Draft | null, intent: CopilotIntentV2): Extras {
  const { typed: _typed, computed: _computed, noted: _noted, target, carried, market, lending, position, portion, ...rest } = draft ? carriedOver(draft, intent) : {} as Extras;
  void _typed; void _computed; void _noted;
  if (!draft || operationsOf(draft.intent) !== operationsOf(intent)) return target ? { target } : {};
  const before = soleAction(draft.intent) as Record<string, unknown> | null, after = soleAction(intent) as Record<string, unknown> | null;
  const key = (field: CarriedField) => field === 'slippage' ? 'slippageBps' : field;
  const held = (field: CarriedField) => before && after ? JSON.stringify(before[key(field)] ?? null) === JSON.stringify(after[key(field)] ?? null) : !before && !after;
  const kept = (carried ?? []).filter(held), sameTokens = !market || market.carried.every(held);
  const actions = intent.kind === 'ACTION' ? [intent.action] : intent.kind === 'COMPOSITION' ? intent.actions : [];
  const chosen = Object.entries(lending ?? {}).filter(([step, choice]) => { const action = actions[Number(step)];
    return action && 'protocol' in action && (action.protocol === null || !choice.protocol || LENDING_PROTOCOL_ID[action.protocol] === choice.protocol); });
  const again = intent.kind === 'POSITION' && draft.intent.kind === 'POSITION';
  return { ...rest, ...target ? { target } : {}, ...kept.length ? { carried: kept } : {}, ...market && sameTokens ? { market } : {}, ...chosen.length ? { lending: Object.fromEntries(chosen) } : {},
    ...position && (!again || !intent.select) ? { position } : {}, ...portion && (!again || intent.percent === null) ? { portion } : {} };
}
const LENDING_PROTOCOL_ID: Readonly<Partial<Record<string, SolanaLendingProtocol>>> = { KAMINO_LEND: 'kamino-lend', JUPITER_LEND: 'jupiter-lend' };
type SolanaLendingProtocol = NonNullable<LendingChoice['protocol']>;
/** The steps of the request FloFi is still asking about. A goal or an automation has none of its own. */
const draftActions = (intent: CopilotIntentV2): readonly CopilotAction[] => intent.kind === 'ACTION' ? [intent.action] : intent.kind === 'COMPOSITION' ? intent.actions : [];
/**
 * Which steps of the open request a target names, and whether the plan or the proposal has such a step too. FloFi's open question is not always what is meant:
 * "make the swap 20" with a swap in both is asked about, and never changes the one the person was not talking about.
 */
function draftSteps(draft: Draft, target: CopilotTarget, typed: AgentTyped, env: CopilotEnvironment): { readonly at: readonly number[]; readonly elsewhere: boolean } {
  const fits = (kind: string) => target.step === null || ofKind(kind, target.step), own = draftActions(draft.intent).flatMap((action, at) => fits(action.type) ? [at] : []);
  const elsewhere = [...typed.scope === 'PROPOSED' ? [] : workflowSteps(env.workflow, env.context), ...pendingSteps(env)].filter(step => step.kind !== 'TEMPLATE' && fits(step.kind));
  if (target.ordinal === null) return { at: own, elsewhere: target.step !== null && elsewhere.length > 0 };
  // A place in a list is said of a list: one open request has none while the plan does.
  const chosen = pick(own, target.ordinal), listed = pick(elsewhere, target.ordinal) !== undefined;
  return { at: chosen === undefined || listed && draftActions(draft.intent).length === 1 ? [] : [chosen], elsewhere: listed };
}
/** What FloFi says of a change it did not make, with the request it was asking about still open behind it, and these words now a part of it. */
const stillOpen = (draft: Draft, said: Result, state: CopilotConversation): { readonly result: Result } => ({ result: said.reply.kind === 'FAILED' ? said : { ...said, next: { ...said.next, segment: state.segment, draft: { ...draft, grounding: segmentText(state) } } } });
/** FloFi's question which of the two is meant. The model hears it, and says the scope when the person did. */
const askWhichOpen = (draft: Draft, text: string, state: CopilotConversation, language: CopilotLanguage): { readonly result: Result } => stillOpen(draft, question(state, copilotCopy(language), text, [], null), state);
type RevisedDraft = { readonly intent: CopilotIntentV2; readonly extras: Extras; readonly derived?: string } | { readonly result: Result };
/** A removal while FloFi's question is open: the whole request dropped, one step of it left out, or null when it is about the plan or the proposal. */
function withoutDraftStep(draft: Draft, intent: Extract<CopilotIntentV2, { kind: 'REMOVE' }>, typed: AgentTyped, state: CopilotConversation, env: CopilotEnvironment): RevisedDraft | 'DROPPED' | null {
  const { target, language } = intent, kept = draftActions(draft.intent), plan = [...workflowSteps(env.workflow, env.context).filter(step => step.kind !== 'TEMPLATE'), ...pendingSteps(env)];
  if (typed.scope === 'WORKFLOW' || typed.scope === 'PROPOSED' && env.pending) return null;
  // "Remove everything" beside a plan may be the plan: the request alone is dropped only when that is all there is.
  if (target.step === null && target.ordinal === null) return typed.all && plan.length && typed.scope !== 'PROPOSED' ? askWhichOpen(draft, AGENT_COPY[language].openOrPlan, state, language) : 'DROPPED';
  const { at, elsewhere } = draftSteps(draft, target, typed, env);
  if (!at.length) return null;
  if (elsewhere) return askWhichOpen(draft, AGENT_COPY[language].openOrPlan, state, language);
  if (at.length > 1 && !typed.all) return askWhichOpen(draft, copilotCopy(language).whichStep, state, language);
  const left = kept.flatMap((action, index) => at.includes(index) ? [] : [{ action, step: stepTyped(draft.extras ?? {}, index), computed: draft.extras?.computed?.includes(index) ?? false }]);
  if (!left.length) return 'DROPPED';
  const computed = left.flatMap((item, index) => item.computed ? [index] : []);
  return { intent: left.length === 1 ? { version: '2', language, kind: 'ACTION', action: left[0]!.action, reuse: null } : { version: '2', language, kind: 'COMPOSITION', actions: left.map(item => item.action) },
    extras: { typed: { steps: left.map(item => item.step) }, ...left.length === 1 ? computed.length ? { carried: ['amount'] } : {} : computed.length ? { computed } : {} } };
}
/**
 * "Make it 100", "use Arbitrum": a change of the request FloFi is still asking about, applied to it (to the one step of several it names). The fields the change
 * does not name stay as they are, because that is what an edit says; the ones it does name are typed values like any other. Null: the change is about a step of
 * the plan or of the proposal.
 */
function revisedDraft(draft: Draft, intent: Extract<CopilotIntentV2, { kind: 'EDIT' }>, typed: AgentTyped, state: CopilotConversation, env: CopilotEnvironment): RevisedDraft | null {
  const { target, language } = intent, m = copilotCopy(language), before = draft.extras ?? {}, actions = draftActions(draft.intent);
  if (typed.scope !== 'WORKFLOW' && before.target && (draft.intent.kind === 'EDIT' || draft.intent.kind === 'REPEAT')) return completedChange(draft, draft.intent, intent, typed, env);
  if (typed.scope === 'WORKFLOW' || before.target || !actions.length && draft.intent.kind !== 'GOAL') return null;
  const notInRequest = (field: string) => stillOpen(draft, refused(state, m, m.changeNotApplicable(changeLabel(m, field), m.subject.request)), state);
  // A goal is one request with no step to name: where it starts and ends, what it spends and becomes, whose it is and where it is lent can change. How it gets there is planned.
  if (draft.intent.kind === 'GOAL') {
    const { step, ordinal } = target, { amount, recipient, network, destinationNetwork, inputAsset, outputAsset, deposits, ...rest } = intent.changes;
    if (step !== null || ordinal !== null) return [...workflowSteps(env.workflow, env.context), ...pendingSteps(env)].some(item => item.kind !== 'TEMPLATE') ? null : askWhichOpen(draft, m.whichStep, state, language);
    const unfit = deposits.length ? 'deposits' : Object.entries(rest).find(([, value]) => value !== null && value !== undefined)?.[0];
    if (unfit) return notInRequest(unfit);
    const { source, target: end } = draft.intent.goal, here = end.network !== null && end.network === source.network;
    const goal: CopilotGoal = { ...draft.intent.goal, source: { ...source, network: network ?? source.network, asset: inputAsset ?? source.asset }, target: { ...end, network: destinationNetwork ?? (here && network ? network : end.network), asset: outputAsset ?? end.asset } };
    const kept = amount !== null || sameMoney([source.asset, source.network], [goal.source.asset, goal.source.network]) ? source.amount : null;
    const spent: CopilotAction = { type: 'SWAP', network: goal.source.network, inputAsset: goal.source.asset, outputAsset: goal.target.asset, amount: kept, slippageBps: null }, { protocol, payment: _payment, ...change } = typed.change ?? {}; void _payment;
    const changed = typedChanges({ composition: false, role: null, actions: [spent] }, { ...NO_CHANGES, amount }, change, m.subject.request, language, state, env);
    if ('result' in changed) return stillOpen(draft, changed.result, state);
    const { computed, noted: _noted, ...settledBefore } = before, { share, worth, amountSaid, recipientRef, recipientName, recipientId, ...others } = before.typed?.goal ?? {}, moved = changed.changes.amount !== null || change.share !== undefined || kept !== source.amount, dollars = worthAfter(worth, moved, inputAsset ? null : amount, goal.source.asset, state), paid = recipient !== null || change.recipientRef !== undefined; void _noted;
    return { intent: { ...draft.intent, language, goal: { ...goal, source: { ...goal.source, amount: change.share || dollars ? null : changed.changes.amount ?? kept }, recipient: paid ? recipient : goal.recipient ?? null } },
      extras: { ...settledBefore, ...changed.note ? { noted: changed.note } : {}, ...changed.settled || computed?.length && !moved ? { computed: [0] } : {},
        typed: { ...before.typed, goal: { ...others, ...dollars ? { worth: dollars } : {}, ...!moved && share ? { share } : {}, ...!moved && amountSaid ? { amountSaid } : {}, ...!paid && recipientRef ? { recipientRef, ...recipientName ? { recipientName } : {}, ...recipientId ? { recipientId } : {} } : {},
          ...changed.step, ...protocol ? { protocol } : {} } } }, ...changed.derived ? { derived: changed.derived } : {} };
  }
  const { at, elsewhere } = draftSteps(draft, target, typed, env);
  if (!at.length) return null;
  if (elsewhere) return askWhichOpen(draft, AGENT_COPY[language].openOrPlan, state, language);
  if (at.length > 1) return askWhichOpen(draft, m.whichStep, state, language);
  const index = at[0]!, action = actions[index]!, unasked = unaskedChange(action, intent.changes, typed.change, state, env, language);
  if (unasked) return askWhichOpen(draft, AGENT_COPY[language].unasked(unasked.typed, unasked.now), state, language);
  const base: Base = { composition: false, role: null, actions: [action] }, changed = typedChanges(base, intent.changes, typed.change, m.subject.request, language, state, env);
  if ('result' in changed) return stillOpen(draft, changed.result, state);
  const applied = applyChanges(base, changed.changes, true);
  if (!applied.ok) return notInRequest(applied.field);
  const { worth } = stepTyped(before, index), { changes: { inputAsset: otherAsset, amount: figure } } = intent, revised = changed.released(applied.base.actions[0]!);
  const dollars = worthAfter(worth, 'amount' in revised && 'amount' in action && action.amount !== revised.amount || typed.change?.share !== undefined, otherAsset ? null : figure, inputAssetOf(revised), state);
  const now = dollars && 'amount' in revised ? { ...revised, amount: null } as CopilotAction : revised, altered = JSON.stringify(now) !== JSON.stringify(action) || typed.change?.share !== undefined;
  // What FloFi quoted for a later step came from this one as it was: it is quoted again. A figure the person gave stays theirs.
  const requoted = altered ? (before.capFunded ?? []).filter(place => place > index && before.computed?.includes(place)) : [];
  const next: CopilotIntentV2 = draft.intent.kind === 'COMPOSITION' ? { ...draft.intent, language, actions: actions.map((item, place) => place === index ? now : requoted.includes(place) ? { ...item, amount: null } as CopilotAction : item) }
    : { ...draft.intent, language, action: now } as CopilotIntentV2;
  // What the earlier call said of a field stands until this one says something else of it.
  const { share, ofStep, worth: _worth, amountSaid, recipientRef, recipientName, recipientId, ...others } = stepTyped(before, index), moved = dollars !== worth || !('amount' in action) || !('amount' in now) || action.amount !== now.amount || typed.change?.share !== undefined, paid = changed.changes.recipient !== null || typed.change?.recipientRef !== undefined;
  void _worth;
  const step: AgentStep = { ...others, ...dollars ? { worth: dollars } : {}, ...!moved && share ? { share, ...ofStep ? { ofStep } : {} } : {}, ...!moved && amountSaid ? { amountSaid } : {},
    ...!paid && recipientRef ? { recipientRef, ...recipientName ? { recipientName } : {}, ...recipientId ? { recipientId } : {} } : {}, ...changed.step };
  const kept = agentCarriedOver(draft, next), steps = actions.map((_, place) => place === index ? step : stepTyped(before, place)), several = draft.intent.kind === 'COMPOSITION';
  const computed = [...(before.computed ?? []).filter(place => (place !== index || !moved) && !requoted.includes(place)), ...several && changed.settled ? [index] : []];
  // What FloFi said of a share it worked out ("50% · 0.5 ETH") stands while that amount does.
  const noted = changed.note ?? (moved && before.computed?.includes(index) || requoted.length ? undefined : before.noted), { capFunded, ...held } = kept, funded = capFunded?.filter(place => !requoted.includes(place)) ?? [];
  return { intent: next, extras: { ...held, ...funded.length ? { capFunded: funded } : {}, ...noted ? { noted } : {}, ...changed.settled && !several ? { carried: [...kept.carried ?? [], 'amount'] } : {}, ...computed.length ? { computed } : {},
    typed: { steps, ...typed.placement ? { placement: typed.placement } : {} } }, ...changed.derived ? { derived: changed.derived } : {} };
}
/**
 * FloFi's open question is about a change of a step, or about a step like it ("do the same on Solana", and which protocol there): what is said now completes that change, and never becomes one of the plan.
 * A step, or a place in the plan, named now is another one.
 */
function completedChange(draft: Draft, open: Extract<CopilotIntentV2, { kind: 'EDIT' | 'REPEAT' }>, intent: Extract<CopilotIntentV2, { kind: 'EDIT' }>, typed: AgentTyped, env: CopilotEnvironment): RevisedDraft | null {
  if (typed.scope === 'PROPOSED' && env.pending && draft.extras!.target!.source !== 'PENDING' || intent.target.ordinal !== null || intent.target.step !== null && !ofKind(draft.extras!.target!.step.kind, intent.target.step)) return null;
  const before = draft.extras!, stated = Object.fromEntries(Object.entries(intent.changes).filter(([, value]) => Array.isArray(value) ? value.length : value !== null && value !== undefined)), { amountChange, protocol, payment: _payment, ...step } = typed.change ?? {}; void _payment;
  const { recipientRef, recipientName, recipientId, ...others } = before.typed?.steps?.[0] ?? {}, amount = 'amount' in stated || amountChange || step.share, payee = 'recipient' in stated || step.recipientRef || step.recipientId, { share, amountSaid, ...rest } = others;
  const now: AgentStep = { ...rest, ...!amount && share ? { share } : {}, ...!amount && amountSaid ? { amountSaid } : {}, ...!payee && recipientRef ? { recipientRef, ...recipientName ? { recipientName } : {} } : {}, ...!payee && recipientId ? { recipientId } : {}, ...step };
  const { amountChange: earlier, ...change } = before.typed?.change ?? {};
  return { intent: { ...open, language: intent.language, changes: { ...open.changes, ...amount && !('amount' in stated) ? { amount: null } : {}, ...stated } },
    extras: { ...before, typed: { ...before.typed, change: { ...change, ...step, ...amountChange ? { amountChange } : earlier && !amount ? { amountChange: earlier } : {}, ...protocol ? { protocol } : {} }, ...before.typed?.steps?.length ? { steps: [now] } : {} } } };
}
/**
 * BUILD-FLOFI-UNIFIED-COPILOT-001: a model that copied FloFi's masked saved-recipient marker into an address field wrote no address: that field is
 * empty (FloFi resolves the saved name itself). Nothing else is touched; the intent is still validated in full.
 */
function withoutRecipientMarker(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withoutRecipientMarker);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, (key === 'recipient' || key === 'beneficiary') && typeof item === 'string'
    && item.trim().toLowerCase() === SAVED_RECIPIENT_MARKER ? null : withoutRecipientMarker(item)]));
}
/** The intent without the model's own sentences (question, reason, explanation): used when they are not in the person's language. */
function withoutForeignProse(intent: CopilotIntentV2): CopilotIntentV2 {
  if (intent.kind === 'CLARIFICATION_REQUIRED') return { ...intent, question: '' };
  if (intent.kind === 'UNSUPPORTED') return { ...intent, reason: '' };
  if ((intent.kind === 'QUESTION' || intent.kind === 'GOAL') && intent.answer) return { ...intent, answer: null };
  return intent;
}
/**
 * One validated intent → reply and next state. BUILD-FLOFI-UNIFIED-COPILOT-001: an automation stays "the automation this conversation is about"
 * only until another request is resolved, so a later "is 9am ok?" or "preciso assinar?" about a swap is never read as being about it.
 */
function resolveIntent(intent: CopilotIntentV2, state: CopilotConversation, env: CopilotEnvironment, forced: Resolved | null, extras: Extras): Result {
  const result = resolveIntentCore(intent, state, env, forced, extras);
  const about = intent.kind === 'AUTOMATION' || intent.kind === 'AUTOMATION_MANAGE' || (intent.kind === 'QUESTION' && intent.topic === 'AUTOMATIONS');
  return about || !result.next.automation ? result : { ...result, next: { ...result.next, automation: null } };
}
/** One validated intent → reply and next state. `forced` is a step the user picked from Flofi's own buttons. */
function resolveIntentCore(intent: CopilotIntentV2, state: CopilotConversation, env: CopilotEnvironment, forced: Resolved | null, extras: Extras): Result {
  const language = intent.language, m = copilotCopy(language);
  const pinned = forced ?? (intent.kind === 'EDIT' || intent.kind === 'REPEAT' ? extras.target ?? null : null);
  const target = (value: CopilotTarget, purpose: Purpose): Resolution => pinned ? { ok: true, resolved: pinned }
    : extras.typed && (purpose === 'EDIT' || purpose === 'REMOVE') ? agentTarget(value, purpose, intent, state, env, extras) : resolveTarget(value, purpose, intent, state, env);
  switch (intent.kind) {
    case 'AUTOMATION': {
      // BUILD-FLOFI-UX-AUTOMATION-001: checked against the person's words in this request: their messages since FloFi's last proposal (an aside
      // answered before the request opened counts: "toda sábado às 12:00" said first), the open request, and — for a change to the proposal FloFi
      // just showed, not a new request — that proposal's own values. The model's draft carries the latest values; a request FloFi already
      // proposed lends nothing to a new one.
      const { words, request } = automationWords(state, env), ctx = conditionContext(state, env, language);
      const changed = changedProposal(state), automation = groundAutomationDraft(intent.draft, words, changed ? timeZoneOf(changed) : env.timezone ?? 'UTC', Date.now(), language, request, { ctx, messages: state.segment, shown: shownCondition(state) });
      // C04: a condition is read from the person's own words, whatever the draft says of it. FloFi's question about one keeps the trade the model read.
      const own = automation.kind === 'LOOKUP' || automation.kind === 'FORM' || automation.kind === 'CLARIFICATION' && automation.condition ? conditionOutcome(automation, { request: state.segment.at(-1) ?? '', trade: intent.draft,
        words: automation.kind === 'CLARIFICATION' ? automation.condition?.words ?? state.segment.filter(message => message !== automation.condition?.request).join('\n') : state.segment.join('\n') }, ctx) : null;
      if (own) {
        const said = conditionReply(own, language);
        if ('read' in said) return { reply: said.reply, next: state };
        const done = terminal(state, said.reply, said.summary);
        return { ...done, next: { ...done.next, ...said.extra } };
      }
      if (automation.kind === 'PROPOSAL') {
        const done = terminal(state, reply('AUTOMATION_PROPOSAL', ASSIST_COPY[language].automationProposal, { automation: automation.input, notes: automation.notes ?? [] }), COPILOT_TRANSCRIPT.proposed + automation.input.name);
        return { ...done, next: { ...done.next, automation: { input: automation.input, created: false } } };
      }
      if (automation.kind === 'CLARIFICATION') return question(state, m, automation.message, [], { intent, expected: automation.missing, options: [], amountFill: false, snapshot: snapshotOf(env) });
      return refused(state, m, automation.message);
    }

    // BUILD-FLOFI-UNIFIED-COPILOT-001: managing SAVED automations. FloFi reads the owner's own records on the surface that holds the verified owner
    // (the web card, a linked channel); a change is only prepared and needs the owner's explicit confirmation there. The open request stays open.
    case 'AUTOMATION_MANAGE': {
      const value = withDraftReminder(reply('AUTOMATION_MANAGE', ASSIST_COPY[language].manage[intent.operation], { manage: { operation: intent.operation, request: state.segment.at(-1) ?? '' } }),
        state, language);
      const summary = `Flofi opened the user's saved automations (${intent.operation}).`;
      if (state.draft) return { reply: value, next: { ...state, automation: { input: null, created: true }, segment: state.segment.slice(0, -1), transcript: bounded([...state.transcript, { role: 'assistant', text: summary }]) } };
      const done = terminal(state, value, summary);
      return { ...done, next: { ...done.next, automation: { input: null, created: true } } };
    }
    // PR B: a short, contextual reason; the full capability list is only the answer to a CAPABILITIES question.
    case 'UNSUPPORTED': return refused(state, m, lendingProse(state, intent.reason) || m.cannotAuthor);
    case 'GOAL': return resolveGoal(intent, state, env, extras);
    case 'POSITION': return resolvePosition(intent, state, env, extras);
    case 'CLARIFICATION_REQUIRED': {
      const text = lendingProse(state, intent.question) || m.stillNeeds(m.subject.request, intent.missing.filter(field => field !== 'target').map(field => m.field[field as keyof typeof m.field]));
      // BUILD-FLOFI-UX-FIX-003: an option the model wrote that names a test network is never offered in the public product.
      // BUILD-FLOFI-BETA-REGRESSION-FIX-001 (FIX-01): a model-phrased question waiting for exactly the AMOUNT of one open action carries the
      // same structured metadata as the engine's own (`amountFill` + validated grounding evidence), so the UX-02 balance shortcuts are offered
      // consistently on both clarification paths. `awaitingAmount` still enforces every guard: the asset and network must be the person's own
      // stated words (or carried), nothing else missing, no option buttons, and the shortcut only ever writes the amount as the answer.
      const kept = state.draft?.intent ?? intent;
      const expected = intent.missing.map(field => field === 'asset' && state.draft?.expected?.length === 1 ? state.draft.expected[0]! : field);
      const amountFill = kept.kind === 'ACTION' && expected.length === 1 && expected[0] === 'amount' && kept.action.type !== 'LIQUIDITY';
      return question(state, m, text, intent.options.flatMap(option => lendingProse(state, option) ?? []),
        { intent: kept, expected, validated: validatedDraftFields(kept, segmentText(state)), options: [], amountFill, snapshot: snapshotOf(env),
          ...amountFill && kept.kind === 'ACTION' && newestRelative(state, inputAssetOf(kept.action)) ? { relative: newestRelative(state, inputAssetOf(kept.action))! } : {},
          ...state.draft?.extras ? { extras: state.draft.extras } : {} });
    }
    case 'QUESTION': {
      let step: WorkflowStep | null = null;
      if (intent.target !== null || intent.topic === 'STEP_DETAIL') {
        const resolution = target(intent.target ?? { step: null, ordinal: null }, 'QUESTION');
        if (!resolution.ok) return resolution.result;
        step = resolution.resolved.step;
      }
      // BUILD-FLOFI-UNIFIED-COPILOT-001: a DeFi concept is explained from FloFi's own catalog (the model only classified it; its prose is not shown,
      // since a concept answer is general knowledge and never "verified data"). The open request stays open and is recalled.
      const latest = state.segment.at(-1) ?? '';
      const concept = intent.topic === 'CONCEPT' || intent.topic === 'OTHER' ? matchConcept(latest) : null;
      if (concept) {
        const explained = conceptReply(env, language, concept, 'STANDARD', null, false), value = withDraftReminder(explained.reply, state, language);
        const summary = ASSIST_COPY[language].explained(conceptName(concept, 'EN'), 'STANDARD');
        if (state.draft) return { reply: value, next: { ...state, concept: explained.concept, segment: state.segment.slice(0, -1), transcript: bounded([...state.transcript, { role: 'assistant', text: summary }]) } };
        return { reply: value, next: { ...closeSegment(state), concept: explained.concept, transcript: bounded([...state.transcript, { role: 'assistant', text: summary }]) } };
      }
      // BUILD-FLOFI-INTELLIGENCE-001: a capability question about a named network is answered from that network's Capability API profile; the model's
      // explanation (grounded by the server in the tool facts it read) is shown apart from FloFi's own answer, labelled as such.
      const faq = intent.topic === 'AUTOMATIONS' ? matchAutomationFaq(latest) : null;
      if (faq) {
        const value = withDraftReminder(reply('ANSWER', automationFaq(faq, language), { topic: 'AUTOMATIONS' }), state, language), summary = `Flofi explained how automations behave (${faq}).`;
        if (state.draft) return { reply: value, next: { ...state, segment: state.segment.slice(0, -1), transcript: bounded([...state.transcript, { role: 'assistant', text: summary }]) } };
        return terminal(state, value, summary);
      }
      const platform = intent.topic === 'PLATFORM' ? matchPlatformTopic(latest) : null;
      if (platform) {
        const value = withDraftReminder(platformReply(platform, language, env), state, language), summary = `Flofi answered how to use FloFi (${platform}).`;
        if (state.draft) return { reply: value, next: { ...state, segment: state.segment.slice(0, -1), transcript: bounded([...state.transcript, { role: 'assistant', text: summary }]) } };
        return terminal(state, value, summary);
      }
      // BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: a lending rate or position question the local reading missed is answered from FloFi's own reads.
      const lendingQuestion = ['MARKET_DATA', 'OTHER', 'PROTOCOLS'].includes(intent.topic) ? lendingLocalTurn(latest, openLendingQuestion(state)) : null;
      if (lendingQuestion && lendingQuestion.kind !== 'UNSUPPORTED') {
        const answered = lendingAnswer(lendingQuestion, env, language);
        if (answered.read) return { reply: reply('ANSWER', '', { code: LENDING_READ_CODE, lendingRead: answered.read }), next: state };
        const listed = answered.list ? { yields: answered.list } : {}, value = withDraftReminder(reply('ANSWER', answered.text, { topic: intent.topic, ...listed }), state, language);
        // Asked while FloFi's question is open: answered aside, the open request stays open (as the local answer).
        if (state.draft) return { reply: value, next: { ...state, ...listed, segment: state.segment.slice(0, -1), transcript: bounded([...state.transcript, { role: 'assistant', text: m.answered(intent.topic) }]) } };
        return terminal({ ...state, ...listed }, value, m.answered(intent.topic));
      }
      if (lendingQuestion?.kind === 'UNSUPPORTED') {
        const message = lendingUnsupportedText(lendingQuestion.reason, language);
        if (!state.draft) return refused(state, m, message);
        return { reply: withDraftReminder(reply('UNSUPPORTED', message), state, language),
          next: { ...state, segment: state.segment.slice(0, -1), transcript: bounded([...state.transcript, { role: 'assistant', text: COPILOT_TRANSCRIPT.declined + message }]) } };
      }
      const answer = (intent.topic === 'CAPABILITIES' || intent.topic === 'NETWORKS' ? scopedCapabilities(latest, language) : null)
        ?? (intent.topic === 'CONCEPT' ? conceptMenu(language) : null)
        ?? simulationAnswer(intent.topic, latest, env, language)
        ?? answerQuestion(intent.topic, step, env.facts, language);
      const prose = intent.answer && intent.topic !== 'CONCEPT' ? lendingProse(state, intent.answer) : null;
      const value = withDraftReminder(reply('ANSWER', answer.text, { notes: [...prose ? [intelligenceCopy(language).explanation(prose)] : [], ...answer.notes],
        options: 'options' in answer ? [...(answer as { options: readonly string[] }).options] : [], topic: intent.topic }), state, language);
      if (state.draft) return { reply: value, next: { ...state, segment: state.segment.slice(0, -1), transcript: bounded([...state.transcript, { role: 'assistant', text: m.answered(intent.topic) }]) } };
      return terminal(state, value, m.answered(intent.topic));
    }
    case 'ACTION': case 'COMPOSITION': {
      // BUILD-FLOFI-LIQUIDITY-LIFECYCLE-001: "retira metade da minha liquidez" is a removal from the user's liquidity positions, never an Aave Withdraw,
      // whatever the interpreter read; a request that names Aave ("sacar meu USDC da Aave") stays an Aave Withdraw.
      // A withdrawal of a token amount the user wrote ("sacar 10 USDC do pool") is an Aave Withdraw as before: a position removal is a share, never a
      // token amount (flofi-chat review P3).
      // With the agent the model chose between a lending withdrawal and a position removal itself (it has both capabilities); its reading stands.
      if (!env.agent && intent.kind === 'ACTION' && intent.action.type === 'WITHDRAW' && liquidityRemovalNamed(segmentText(state)) && !tokenAmountWithdrawal(intent.action, segmentText(state)))
        return resolvePosition(positionIntentOf(intent, segmentText(state)), state, env, extras);
      let actions = intent.kind === 'ACTION' ? [intent.action] : intent.actions;
      // P09 (BUILD-FLOFI-PRODUCT-FIX-010): '0' is "none yet" only on a card. Where no card holds the pool (Solana, a surface without a Canvas), an amount left open is one still to ask for.
      if (intent.draft && !(env.agent && env.canvasDrafts && actions.every(draftableAction)))
        actions = actions.map(action => action.type === 'LIQUIDITY' ? { ...action, deposits: action.deposits.filter(deposit => Number(deposit.maxAmount) > 0) } : action);
      // BUILD-FLOFI-PRODUCT-RELIABILITY-REVENUE-001 (R09–R12): sends the person wrote with saved names ("20 USDC para Caio e 30 USDC para Dayane",
      // "10 USDC para Caio e Pedro") are ONE Batch Payment, each recipient resolved here from the person's own words (the model never saw them).
      // BUILD-FLOFI-AI-ORCHESTRATION-001: sends whose people the agent typed are paid as typed, each named on the proposal; the words pair nothing for them.
      const paysTyped = Boolean(extras.typed?.steps?.some(step => step.recipientRef || step.recipientId));
      const named = paysTyped ? null : namedBatchAuthoring(intent, actions, state, env, extras);
      if (named) return named;
      // BUILD-FLOFI-BATCH-PAYMENT-AND-MCP-HARDENING-001 (chat review H2): one send read from a message that pairs several payments would drop a
      // recipient; FloFi lists what it read and asks instead.
      if (intent.kind === 'ACTION' && intent.action.type === 'TRANSFER' && !extras.target && !paysTyped) {
        const written = newestWrittenPayments(state);
        if (written.length > 1) return unpairedPayments(state, m, language, written, [intent.action]);
      }
      // BUILD-FLOFI-PRODUCT-FIX-004 (P04): "just build it, I will set the values": a step with no amount yet becomes a Canvas draft card, never a question.
      if (env.agent && env.canvasDrafts && (intent.kind === 'ACTION' || intent.kind === 'COMPOSITION') && intent.draft && activeNetworkScope() === 'PUBLIC_MAINNET' && !extras.target
        && actions.every(draftableAction) && actions.some(amountOpen))
        return authorSequence(intent, null, actions, state, env, [], extras);
      // Mainnet combinations share the canonical sequence runtime. Historical engineering compositions keep their atomic runtime.
      // BUILD-FLOFI-BETA-CRITICAL-RECOVERY-001: in the public (mainnet-only) product a request that names no network yet ("troque 1 USDC por ETH e
      // depois troque o ETH recebido por USDC") is a sequence too: its steps ask for the network instead of falling into the legacy test-network
      // lending composition, which refused it as unsupported.
      if (intent.kind === 'COMPOSITION' && actions.length > 1 && extras.typed && activeNetworkScope() === 'PUBLIC_MAINNET') return authorSequence(intent, null, actions, state, env, [], extras);
      if (intent.kind === 'COMPOSITION' && actions.length > 1 && actions.some(action => {
        const network = action.type === 'BRIDGE' ? action.sourceNetwork : action.network;
        return network && network !== 'OTHER' && networkOfCopilot(network).environment === 'MAINNET';
      } ) ||
        // BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: a request with a Kamino Lend / Jupiter Lend step is a mainnet sequence (each step its own reviewed transaction).
        intent.kind === 'COMPOSITION' && actions.length > 1 && actions.some(action => action.type === 'SUPPLY' || action.type === 'BORROW' || action.type === 'REPAY' || action.type === 'WITHDRAW')
          && solanaLendingTalk(segmentText(state)) || intent.kind === 'COMPOSITION' && actions.length > 1 && activeNetworkScope() === 'PUBLIC_MAINNET' && actions.every(action =>
        (action.type === 'BRIDGE' ? action.sourceNetwork : action.network) === null))
        return authorSequence(intent, null, actions, state, env, [], extras);
      const carried = new Set<CarriedField>(extras.carried ?? []);
      // A balance must belong to a user-grounded network, even when the agent supplied a plausible
      // default. Only infer the unique native home of the person's own asset, never a preferred EVM chain.
      // An agent states the share and the network itself. A coin that is native on one network only is on it, whatever the call left out.
      if (extras.typed && intent.kind === 'ACTION' && stepTyped(extras, 0).share && activeNetworkScope() === 'PUBLIC_MAINNET') {
        const action = intent.action, native = nativeAssetNetwork(inputAssetOf(action));
        if (native && inputNetworkOf(action) === null) { actions = [{ ...action, [action.type === 'BRIDGE' ? 'sourceNetwork' : 'network']: native } as CopilotAction]; carried.add(action.type === 'BRIDGE' ? 'sourceNetwork' : 'network'); }
      }
      if (!extras.typed && intent.kind === 'ACTION' && !intent.reuse && !extras.target && !extras.planned && !extras.market
        && ((env.surface ?? 'WEB') === 'WEB' || env.surface === 'TELEGRAM' && env.telegramPortfolio) && activeNetworkScope() === 'PUBLIC_MAINNET') {
        const action = intent.action, asset = inputAssetOf(action);
        if ((action.type === 'SWAP' || action.type === 'TRANSFER' || action.type === 'SUPPLY' || action.type === 'BRIDGE')
          && asset && asset !== 'OTHER' && !carried.has('amount') && newestRelative(state, asset)) {
          const field = action.type === 'BRIDGE' ? 'sourceNetwork' : 'network', network = inputNetworkOf(action);
          const words = maskSavedRecipients(segmentText(state), env.recipients ?? []);
          const named = mentionedNetworks(words).filter(id => action.type !== 'BRIDGE' || id !== action.destinationNetwork);
          const native = nativeAssetNetwork(asset);
          if (!carried.has(field) && !mentionsTestNetwork(words)) {
            const source = named.length === 1 ? named[0] : !named.length && native && (!network || network === native) ? native : null;
            if (source && (!network || network === source)) {
              if (source === native) carried.add(field);
              actions = [{ ...action, [field]: source }];
            } else if (network && (network === 'OTHER' || !named.includes(network)) && !(action.type === 'SUPPLY' && solanaLendingTalk(words))) {
              // A network the person did not state is not theirs to assume for a balance: it is left open, so the engine asks its own network
              // question with the networks that offer this operation (chat review: never a question without choices).
              actions = [{ ...action, [field]: null } as typeof action];
            }
          }
        }
      }
      let notes: string[] = [];
      if (intent.kind === 'ACTION' && intent.reuse && (env.agent || REUSE_CUE.test(segmentText(state)))) {
        const resolution = target(intent.reuse.from, 'REUSE');
        if (!resolution.ok) return resolution.result;
        const from = stepAction(resolution.resolved.step);
        if (from) {
          const reused = applyReuse(intent.action, from, intent.reuse.fields);
          // Agent turn without the user's own reuse wording ("same", "again"): the reused values are the model's reading, checked like its typed
          // arguments. So is whose wallet it is: an address goes on as if the agent had typed it (`addressOf`: the user's words, and the only one they wrote), and a contact by who it is.
          const asked = REUSE_CUE.test(segmentText(state)), step = stepTyped(extras, 0);
          const payee = !asked && 'recipient' in reused.action && 'recipient' in intent.action && intent.action.recipient === null && !step.recipientRef && !step.recipientId ? reused.action.recipient : null;
          const contact = payee ? env.recipients?.find(({ address }) => recipientKey(address) === recipientKey(payee)) : undefined;
          if (contact) extras = withStepTyped(extras, 0, { ...step, recipientId: contact.id });
          const kept = asked ? reused.action : { ...reused.action, ...'recipient' in intent.action ? { recipient: intent.action.recipient ?? (contact ? null : payee) } : {},
            ...'beneficiary' in intent.action ? { beneficiary: intent.action.beneficiary } : {} } as CopilotAction;
          actions = [kept];
          if (asked) reused.carried.forEach(field => carried.add(field));
          const shown = new Set([...reused.carried].filter(field => asked || (field !== 'recipient' || payee !== null) && field !== 'beneficiary'));
          if (shown.size) notes = [m.carried(sourceLabel(m, resolution.resolved, language), carriedLabels(m, shown))];
        }
      }
      const liquidity = intent.kind === 'ACTION' && intent.action.type === 'LIQUIDITY' ? intent.action : null;
      // "With these tokens": the swap whose actual output funds the position, resolved from FloFi's own state (a visible swap proposal or a swap step).
      let swap: SwapSource | null = extras.swap ?? null;
      if (liquidity?.funding === 'SWAP_OUTPUT' && !swap) {
        const found = swapSourceFor(intent, state, env, extras);
        if (!found.ok) return found.result;
        swap = found.source;
      }
      // "The remaining tokens": only what a reconciled execution left over; never a balance or an estimate.
      if (liquidity?.funding === 'REMAINING') {
        // Reconciled leftovers are Solana Devnet facts (engineering certification only): the public product never authors a Devnet position from them.
        const remaining = activeNetworkScope() === 'ENGINEERING' ? env.verified?.remaining ?? [] : [];
        if (!remaining.length) return question(state, m, m.remainingUnavailable, [], null);
        const deposits = [...liquidity.deposits.filter(deposit => !remaining.some(item => COPILOT_POOLS.ORCA.symbol(deposit.asset) === item.token)),
          ...remaining.map(item => {
            const explicit = liquidity.deposits.find(deposit => COPILOT_POOLS.ORCA.symbol(deposit.asset) === item.token);
            const decimals = item.token === 'SOL' ? 9 : 6;
            const cap = explicit && groundedAmount(segmentText(state), explicit.maxAmount) ? BigInt(parseTokenAmount(explicit.maxAmount, decimals)) : null;
            const received = BigInt(parseTokenAmount(item.amount, decimals));
            return { asset: item.token === 'SOL' ? 'SOL' : 'DEVUSDC', maxAmount: cap !== null && cap < received ? explicit!.maxAmount : item.amount };
          })];
        actions = [{ ...liquidity, protocol: 'ORCA', network: 'SOLANA_DEVNET', deposits, funding: null }];
        for (const field of ['protocol', 'network', ...remaining.map(item => `deposit:${item.token}`)] as CarriedField[]) carried.add(field);
        notes = [...notes, ...remaining.map(item => m.remainingNote(item.amount, item.token))];
      }
      const authored = author(intent, actions, intent.kind === 'COMPOSITION', carried, state, env, notes, sentence => m.interpreted(sentence), m.subject.composition, null, swap, extras);
      // BUILD-CHAT-LEARNING-002: "no, I meant a bridge" restated as a new action while FloFi's proposal is open: the operation FloFi chose may be corrected.
      const open = env.pending && state.referents[0]?.command === env.pending.command ? state.referents[0] : undefined;
      return intent.kind === 'ACTION' ? correctedBy(authored, open, state, env, true) : authored;
    }
    case 'EDIT': case 'REPEAT': {
      // The cue words are the interpreter's guard against a model inventing a repeat; the agent reads "do that again on Base" in context.
      if (intent.kind === 'REPEAT' && !env.agent && !REPEAT_CUE.test(segmentText(state))) return refused(state, m, m.repeatNeedsCue);
      // One payment of a Batch Payment: its people and amounts are the card's own list, not a step to author again.
      if (extras.typed?.change?.payment && intent.kind === 'EDIT') return paymentChanged(intent, { ...extras.typed.steps?.[0] ?? extras.typed.change, payment: extras.typed.change.payment }, state, env);
      const resolution = target(intent.target, intent.kind === 'EDIT' ? 'EDIT' : 'REPEAT');
      if (!resolution.ok) return resolution.result;
      const resolved = resolution.resolved, label = resolved.source === 'PENDING' ? m.sourcePending : stepLabel(m, resolved.step, language);
      const base = stepAction(resolved.step);
      if (!base && extras.typed && resolved.step.detail.type === 'BATCH_PAYMENT') return question(state, m, AGENT_COPY[language].paymentWhich, [], null);
      if (!base) return refused(state, m, m.refusal.STEP_NOT_EDITABLE(label));
      if (extras.typed) return agentEdit(intent, base, resolved, label, state, env, extras);
      const changed = applyChanges(base, intent.changes);
      if (!changed.ok) return refused(state, m, changed.field === 'deposit' ? m.compositionSwapAmount
        : m.changeNotApplicable(m.carriedLabel[CARRIED_LABEL[changed.field] ?? (changed.field === 'deposits' ? 'maxima' : 'range')], label));
      // BUILD-FLOFI-UNIFIED-COPILOT-001: "para mim" or a saved name in the latest words is a new destination, never the carried one (and the
      // carried note does not claim it).
      const applied = changed.carried.has('recipient') && releasesRecipient(state, env, extras) ? { ...changed,
        carried: new Set([...changed.carried].filter(field => field !== 'recipient')),
        base: { ...changed.base, actions: changed.base.actions.map(action => (action.type === 'TRANSFER' || action.type === 'BRIDGE') && action.recipient
          ? { ...action, recipient: null } as CopilotAction : action) } } : changed;
      // BUILD-FLOFI-INTELLIGENCE-001: a restated settled value ("keep the same source") stays carried, so it is never asked again; what changed is a correction.
      if (intent.kind === 'EDIT') state = { ...state, ledger: correctedLedger(state.ledger, applied.changed) };
      const notes = applied.carried.size ? [m.carried(sourceLabel(m, resolved, language), carriedLabels(m, applied.carried))] : [];
      if (intent.kind === 'REPEAT') return author(intent, applied.base.actions, applied.base.composition, applied.carried, state, env, notes, sentence => m.interpreted(sentence), label,
        null, null, { ...extras, target: resolved });
      const revising = resolved.source === 'PENDING' && (resolved.command.type.startsWith('ADD_') || resolved.command.type === 'AUTHOR_LENDING');
      const edited = author(intent, applied.base.actions, applied.base.composition, applied.carried, state, env, notes,
        sentence => revising ? m.interpretedRevision(sentence) : m.interpretedEdit(label, sentence), label, revising ? null : resolved.step.nodeId, null, { ...extras, target: resolved });
      // BUILD-CHAT-LEARNING-002: a change of a proposal FloFi showed (pending, or applied and unchanged since) may correct how FloFi read it.
      const referent = resolved.source === 'PENDING' ? state.referents.find(item => item.command === resolved.command)
        : resolved.source === 'NODE' ? state.referents.find(item => item.applied && item.watched && item.step.nodeId === resolved.step.nodeId) : undefined;
      const corrected = correctedBy(edited, referent, state, env, false);
      // BUILD-CHAT-LEARNING-001: the user revised the proposal FloFi had just shown — a correction signal (observed, never ground truth).
      return revising ? withLearning(corrected, env, ['CORRECTION']) : corrected;
    }
    case 'REMOVE': {
      // A proposal that takes steps out has none of its own to name: "cancel that" is about it, and no other step is proposed to leave in its place.
      if (extras.typed && !forced && removing(env) && intent.target.step === null && intent.target.ordinal === null && (extras.typed.scope === 'PROPOSED' || !extras.typed.scope && !extras.typed.all)) return dismissed(state, language);
      if (extras.typed?.all && !forced) return removeEvery(intent, state, env, extras);
      // BUILD-FLOFI-UFA-004: "cancel that" of a payment takes the steps that complete it too: they were made for it.
      if (extras.typed && !forced && !env.pending && intent.target.step === null && intent.target.ordinal === null && exactAmount(env.workflow.nodes.filter(node => !node.actionType.startsWith('mock-')).at(-1))) return removeEvery(intent, state, env, extras);
      const resolution = target(intent.target, 'REMOVE');
      if (!resolution.ok) return resolution.result;
      const resolved = resolution.resolved;
      if (resolved.source === 'PENDING') {
        if (!extras.typed) return refused(state, m, m.pendingOnly);
        // One of several proposed steps leaves the others proposed; the only one is the proposal itself.
        const item = proposedItem(env, resolved.step), paid = item && fundedSteps(env, item.steps);
        return item ? proposedAgain(state, env, language, item.steps.filter((_, at) => at !== item.at), [], paid!.filter((_, at) => at !== item.at)) : dismissed(state, language);
      }
      return removeStep(state, env, language, resolved.step);
    }
    case 'INSERT': {
      const resolution = target(intent.anchor, 'ANCHOR');
      if (!resolution.ok) return resolution.result;
      return refused(state, m, m.insertUnsupported);
    }
  }
}

/**
 * BUILD-FLOFI-AI-ORCHESTRATION-001: an agent's change of a step, or a step like it. The step's own values are FloFi's (they need no words); what the change states
 * is checked like a new request's. A change of one proposed step keeps the others: the proposal is made again with it in its place.
 */
function agentEdit(intent: Extract<CopilotIntentV2, { kind: 'EDIT' | 'REPEAT' }>, base: Base, resolved: Resolved, label: string, state: CopilotConversation, env: CopilotEnvironment, extras: Extras): Result {
  // Taken up again by an answer to FloFi's question ("which Ana?"): the change as it was typed, with what was settled of its step since, in the words it was said in.
  const settledStep = extras.typed?.steps?.[0], said = extras.typed?.change, resumed: AgentChange | undefined = settledStep ? { ...said?.amountChange ? { amountChange: said.amountChange } : {}, ...said?.protocol ? { protocol: said.protocol } : {}, ...settledStep } : said;
  const language = intent.language, m = copilotCopy(language), before = base.actions[0]!;
  if (purchaseInChange(intent.changes, resumed, before, state, env)) return question(state, m, m.stillNeeds(m.subject.request, [m.field.amount]), [], null);
  const unasked = base.composition ? null : unaskedChange(base.actions[0]!, intent.changes, resumed, state, env, language);
  if (unasked) return unaskedAsked(intent, unasked, resolved, state, env, m, extras);
  const typed = typedChanges(base, intent.changes, resumed, label, language, state, env, ...settledStep ? [segmentText(state)] : []);
  if ('result' in typed) return typed.result;
  if (typed.derived) state = withDerived(state, env, typed.derived);
  const applied = applyChanges(base, typed.changes, true);
  if (!applied.ok) return refused(state, m, applied.field === 'deposit' ? m.compositionSwapAmount
    : m.changeNotApplicable(m.carriedLabel[CARRIED_LABEL[applied.field] ?? (applied.field === 'deposits' ? 'maxima' : 'range')], label));
  const actions = applied.base.actions.map((action, index) => index === 0 ? typed.released(action) : action), protocol = extras.typed?.change?.protocol;
  const carried = new Set([...applied.carried].filter(field => !(field === 'recipient' && typed.step.recipientRef) && !(field === 'amount' && 'amount' in actions[0]! && actions[0].amount === null) && !(protocol && (field === 'protocol' || field === 'network' || field === 'beneficiary'))));
  if (intent.kind === 'EDIT') state = { ...state, ledger: correctedLedger(state.ledger, [...applied.changed, ...typed.step.share ? ['amount'] : [], ...typed.step.recipientRef ? ['recipient'] : []]) };
  const notes = [...carried.size ? [m.carried(sourceLabel(m, resolved, language), carriedLabels(m, carried))] : [], ...typed.note ? [typed.note] : []];
  // BUILD-FLOFI-UFA-005: a limit is worked out once. The step it became, changed now, has its fees on top.
  if (state.referents.find(item => item.step.nodeId === resolved.step.nodeId)?.limit) notes.push(SOURCE_COPY[language].feesApart);
  // FloFi's own arithmetic is not a number to look for in the message.
  if (typed.settled) carried.add('amount');
  const own: Extras = { ...extras, typed: { ...extras.typed, steps: [typed.step] } };
  if (intent.kind === 'REPEAT') return author(intent, actions, base.composition, carried, state, env, notes, sentence => m.interpreted(sentence), label, null, null, { ...own, target: resolved });
  const item = resolved.source === 'PENDING' ? proposedItem(env, resolved.step) : null, adds = resolved.source === 'PENDING' && (resolved.command.type.startsWith('ADD_') || resolved.command.type === 'AUTHOR_LENDING');
  if (item) {
    const edited = author(intent, actions, base.composition, carried, state, env, notes, sentence => m.interpretedRevision(sentence), label, null, null, { ...own, target: resolved });
    const command = edited.reply.command, bare = (step: Command) => JSON.stringify({ ...step, baseRevision: 0 });
    if (edited.reply.kind !== 'PROPOSAL' || !command) return edited;
    if (bare(command) === bare(item.steps[item.at]!)) return refused(state, m, m.refusal.NO_CHANGE(stepSummary(resolved.step, language)));
    const funded = fundedSteps(env, item.steps);
    return proposedAgain(edited.next.derived ? { ...state, derived: edited.next.derived } : state, env, language, withFollowingCap(env, item.steps, item.at, command, funded), edited.reply.notes, funded);
  }
  // The only proposed step is simply the request again: its open amount can still be a share of the balance.
  if (adds && !base.composition) {
    // A Solana lending step keeps its market, its position and "all", as an edit of one in the plan does.
    const lending = lendingChoiceOf({ ...own, target: resolved }, 0, state.segment.at(-1) ?? '', inputAssetOf(actions[0]!));
    const again = author({ version: '2', language, kind: 'ACTION', action: actions[0]!, reuse: null }, actions, false, carried, state, env, notes, sentence => m.interpretedRevision(sentence), label, null, null, { ...own, ...lending ? { lending: { 0: lending } } : {}, revised: true });
    // The proposal as it already is is no new version of it: what was asked is not something this step has.
    return again.reply.command && JSON.stringify(again.reply.command) === JSON.stringify(resolved.source === 'PENDING' ? resolved.command : null) ? refused(state, m, m.refusal.NO_CHANGE(label)) : again;
  }
  return author(intent, actions, base.composition, carried, state, env, notes, sentence => adds ? m.interpretedRevision(sentence) : m.interpretedEdit(label, sentence), label, adds ? null : resolved.step.nodeId, null, { ...own, target: resolved });
}
/** FloFi's question about a value of a change nobody wrote. The model hears it and corrects its call; the two buttons settle it without one. */
function unaskedAsked(intent: Extract<CopilotIntentV2, { kind: 'EDIT' | 'REPEAT' }>, { typed, now, field }: Unasked, resolved: Resolved, state: CopilotConversation, env: CopilotEnvironment, m: CopilotCopy, extras: Extras): Result {
  const { change = {}, steps } = extras.typed ?? {}, { protocol, amountChange, payment: _payment, ...step } = change, { recipientRef: _ref, recipientName: _name, recipientId: _id, ...unpaid } = steps?.[0] ?? step; void _payment; void _ref; void _name; void _id;
  // What stays open is the change without that value, in the words it was said in: whatever they answer, it moves only when a button or a new call says it.
  const settled = (without: Unasked['field'] | null): Extras => ({ ...extras, target: resolved, typed: { ...extras.typed, change: { ...amountChange ? { amountChange } : {}, ...protocol && without !== 'protocol' ? { protocol } : {} }, steps: [without === 'payee' ? unpaid : steps?.[0] ?? step] } });
  const fields = field !== 'protocol' && field !== 'payee', open = fields ? { ...intent, changes: { ...intent.changes, [field]: null } } : intent, kept = settled(field);
  return question(state, m, AGENT_COPY[intent.language].unasked(typed, now), [now, typed], { intent: open, expected: ['target'], amountFill: false, snapshot: snapshotOf(env), extras: kept,
    options: [{ label: now, fill: { kind: 'EXTRAS', extras: kept } }, { label: typed, fill: fields ? { kind: 'ACTION', patch: { [field]: intent.changes[field] } } : { kind: 'EXTRAS', extras: settled(null) } }] });
}
/** The amount a proposed step spends, where its command keeps it. */
const commandAmount = (command: Command): string | null => 'amount' in command && typeof command.amount === 'string' ? command.amount : 'input' in command && command.input && typeof (command.input as { amount?: unknown }).amount === 'string' ? (command.input as { amount: string }).amount : null;
/**
 * The steps with one of them changed. The next step was capped by exactly this amount ("bridge 100 and supply it"): it follows the new one, or it would leave some behind or ask for more. Only one that
 * spends the very token the bridge delivers, before and after the change: another step may have the same figure of its own.
 */
function withFollowingCap(env: CopilotEnvironment, steps: readonly Command[], at: number, edited: Command, funded: readonly boolean[]): readonly Command[] {
  const [before, after] = [bridgeDelivery(steps[at]), bridgeDelivery(edited)], next = pendingSteps(env)[at + 1], spends = next ? stepAction(next)?.actions[0] : undefined, asset = spends ? inputAssetOf(spends) : null;
  const follows = Boolean(funded[at + 1] && spends && asset) && [before, after].every(delivered => delivered?.same && delivered.asset && delivered.network === inputNetworkOf(spends!) && oneToken(asset!, delivered.network, delivered.asset, delivered.network));
  return steps.map((step, index) => index === at ? edited : index !== at + 1 || !follows || commandAmount(step) !== before!.amount ? step
    : ('amount' in step ? { ...step, amount: after!.amount } : { ...step, input: { ...(step as { input: object }).input, amount: after!.amount } }) as Command);
}
/** A change of one payment, or of all of them, on the Batch Payment's own card. The people are resolved here; the model knows them by number. */
function paymentChanged(intent: Extract<CopilotIntentV2, { kind: 'EDIT' }>, change: AgentChange, state: CopilotConversation, env: CopilotEnvironment): Result {
  const language = intent.language, m = copilotCopy(language), c = BATCH_CHAT_COPY[language], recipients = env.recipients ?? [], payment = change.payment!, targets = batchTargets(env);
  if (!targets.length) return refused(state, m, m.noReferent);
  if (targets.length > 1) return refused(state, m, c.several);
  const other = (Object.keys(intent.changes) as (keyof CopilotChanges)[]).find(key => key !== 'amount' && key !== 'recipient' && (key === 'deposits' ? intent.changes.deposits.length > 0 : intent.changes[key] !== null && intent.changes[key] !== undefined));
  if (other) return refused(state, m, m.changeNotApplicable(changeLabel(m, other), m.kind.TRANSFER!));
  if (purchaseInChange(intent.changes, change, { type: 'TRANSFER', network: networkIdentity(targets[0]!.input.network)?.copilot ?? null, asset: targets[0]!.input.asset, amount: null, recipient: null }, state, env)) return question(state, m, m.stillNeeds(m.subject.transfer, [m.field.amount]), [], null);
  const target = targets[0]!, held = recipients.filter(recipient => target.input.payments.some(item => sameRecipient(batchPaymentChain(target.input.network)!, item.recipient, recipient.address)));
  // Whose payment it is now: one of this card's own, by number, name or address.
  let pays: string | null = null;
  if (payment.op === 'CHANGE' || payment.op === 'REMOVE') {
    const known = payment.address ? payment.address : contactFor(payment.ref!, payment.name, payment.ref === 'NAMED' ? held : recipients, state);
    if (known === 'STALE') return failed(closeSegment(state), m, ASSIST_COPY[language].recipientStale);
    if (known === null) return refused(state, m, c.notFound(payment.name ?? '?'));
    const which = (several: readonly SavedRecipient[]) => namedChoice(state, m, intent, env, { typed: { change } }, several, recipient => ({ typed: { change: { ...change, payment: { op: payment.op, ref: 'NAMED', name: recipient.label } } } }));
    if (typeof known === 'object' && 'several' in known) return which(known.several);
    // "Make Ana's 30", with the number of Mariana: the one this card pays and the message names is not left as it is for another.
    const said = typeof known === 'string' || payment.ref === 'NAMED' ? [] : wholeRecipients(state.segment.at(-1) ?? '', recipients).filter(({ id }) => held.some(item => item.id === id));
    if (typeof known !== 'string' && said.length && !said.some(({ id }) => id === known.id)) return which([...said, known]);
    pays = typeof known === 'string' ? known : known.address;
  }
  let recipient: string | null = null;
  if (change.recipientId || change.recipientRef) {
    if (change.recipientRef === 'SELF') return refused(state, m, c.self);
    const known = change.recipientId ? recipients.find(item => item.id === change.recipientId) ?? 'STALE' as const : contactFor(change.recipientRef!, change.recipientName, recipients, state);
    if (known === 'STALE') return failed(closeSegment(state), m, ASSIST_COPY[language].recipientStale);
    if (known === null) return question(state, m, c.askAddress(change.recipientName ?? '?'), [], null, [], { code: BATCH_ADDRESS_CODE });
    if ('several' in known) return namedChoice(state, m, intent, env, { typed: { change } }, known.several, item => ({ typed: { change: { ...change, recipientId: item.id } } }));
    if (known.ecosystem !== batchEcosystem(target.input.network)) return refused(state, m, batchRefusal({ code: 'WRONG_ECOSYSTEM', label: known.label, ecosystem: known.ecosystem }, language, target.input.network));
    recipient = known.address;
  } else if (intent.changes.recipient) {
    if (!groundedAddress(conversationWords(state, env), intent.changes.recipient)) return question(state, m, c.askAddress('?'), [], null, [], { code: BATCH_ADDRESS_CODE });
    recipient = intent.changes.recipient;
  }
  if (payment.op === 'ADD' && !recipient) return question(state, m, m.sendRecipientQuestionOn(target.input.network), [], null);
  const newest = state.segment.at(-1) ?? '', send = (to: string, amount: string | null = null): CopilotAction => ({ type: 'TRANSFER', network: networkIdentity(target.input.network)?.copilot ?? null, asset: target.input.asset, amount, recipient: to }), notes: string[] = [];
  // Whom this payment goes to now is checked as the payee of a new one is: a contact or an address the newest message has is paid, or is asked about. One picked on a button was asked already.
  if (recipient && !change.recipientId) {
    const to = recipient, moved = [to, ...pays ? [pays] : []].map(address => send(address)), listed = target.input.payments.map(item => send(item.recipient)), named = wholeRecipients(newest, recipients), among = (actions: readonly CopilotAction[]) => ({ address }: SavedRecipient) => actions.some(action => action.type === 'TRANSFER' && recipientKey(action.recipient!) === recipientKey(address));
    const confused = payeeConfused(moved, intent, recipients, state, env, { typed: { change, steps: [change] } }), here = named.some(among([send(to)])), left = confused && 'left' in confused ? confused.left : change.recipientRef ? [] : named.filter(item => !among(moved)(item));
    if (confused && 'index' in confused && !confused.own) return whoReceives(confused, intent, state, env, m, { typed: { change } });
    if (confused && 'index' in confused || !groundedAddress(newest, to) && (!change.recipientRef && left.length || addressLeftOut(here ? [...moved, ...listed] : moved, state, env))) return question(state, m, m.sendRecipientQuestionOn(target.input.network), [], null);
    notes.push(...left.filter(item => !among(listed)(item)).map(({ label }) => CONTACT_UNPAID[language](label)), ...!change.recipientRef && !groundedAddress(newest, to) ? [m.addressFromEarlier] : []);
  }
  const { amountChange } = change, amount = intent.changes.amount, words = state.segment.at(-1) ?? '';
  const shared = change.share ? [AGENT_COPY[language].share] : [];
  if ((payment.op === 'ADD' || payment.op === 'EACH') && amount === null && !(amountChange && payment.op === 'EACH')) return question(state, m, m.stillNeeds(m.subject.transfer, [m.field.amount]), [], null, shared);
  if (payment.op === 'CHANGE' && amount === null && !amountChange && (!recipient || change.share)) return question(state, m, m.stillNeeds(m.subject.transfer, [m.field.amount]), [], null, shared);
  if (amount !== null || amountChange) {
    const priced = amount !== null || amountChange!.unit === 'TOKEN' && amountChange!.op !== 'MULTIPLY', on = networkIdentity(target.input.network)?.copilot ?? null;
    const known = checkedAmount(amount ?? amountChange!.value, { text: words, addressText: conversationWords(state, env), language, step: change, ...priced ? { spends: target.input.asset, spendsOn: on } : {}, ...amount === null && amountChange!.op !== 'MULTIPLY' ? { unit: amountChange!.unit, spends: target.input.asset } : {} });
    if (!known.ok) return question(state, m, known.question, known.options, null);
  }
  // "Add 7 for Ana and 9 for Mariana": each with its own, as in a new request.
  if (amount !== null && (payment.op === 'ADD' || payment.op === 'CHANGE') && payeesCrossed([send(recipient ?? pays!, amount)], { ...state, transcript: [{ role: 'user', text: newest }] }, recipients)) return question(state, m, BATCH_PAYMENT_COPY[language].crossed, [], null);
  const network = networkIdentity(target.input.network), found = network ? lookupAsset(network.key, target.input.asset) : null, decimals = found?.kind === 'FOUND' ? found.identity.decimals : 18;
  // An amount that would be nothing keeps the one it had here, and is refused by the card's own check of a positive amount.
  const next = (current: string) => amount ?? (amountChange ? changedAmount(current, amountChange, decimals) ?? '0' : current);
  const typed: PaymentChange = payment.op === 'ADD' ? { op: 'ADD', recipient: recipient!, amount: amount! } : payment.op === 'EACH' ? { op: 'EACH', amount: next }
    : payment.op === 'REMOVE' ? { op: 'REMOVE', pays: pays! } : { op: 'CHANGE', pays: pays!, recipient, amount: amount !== null || amountChange ? next : null };
  const outcome = applyPaymentChange(typed, target.input, recipients);
  if (outcome.kind !== 'INPUT') return refused(state, m, outcome.kind === 'REFUSE' ? batchRefusal(outcome.reason, language, target.input.network) : c.several);
  return batchProposal(state, env, language, target, outcome.input, notes);
}
/** The contact an agent means: by the number of this conversation, or by the name the person wrote. Several is a question; one that changed since is stale; none is null. */
function contactFor(ref: NonNullable<AgentStep['recipientRef']>, name: string | undefined, recipients: readonly SavedRecipient[], state: CopilotConversation): SavedRecipient | { readonly several: readonly SavedRecipient[] } | 'STALE' | null {
  const number = contactNumber(ref);
  if (number) {
    const masks = state.recipientMasks ?? [], id = [...contactRefs(masks)].find(([, shown]) => shown === `[${number}]`)?.[0], shown = masks.find(recipient => recipient.id === id);
    if (!shown) return null;
    const live = recipients.find(recipient => recipient.id === id), latest = state.segment.at(-1) ?? '';
    // A label stored before its word became a network or a token is masked and never chosen, by number either.
    if (live && reservedRecipientLabel(live.label)) return null;
    // An address changed since is used only when the message being answered names the contact again, and this turn already knew the new one.
    const restated = live !== undefined && masks.some(recipient => recipient.id === id && recipient.address === live.address) && maskSavedRecipients(latest, [live]) !== latest;
    return live && (live.address === shown.address || restated) ? live : 'STALE';
  }
  // Part of a long name is masked with no number, so the mask is all the model can say of it: the person picks among the contacts their own words began to name.
  if (name === SAVED_RECIPIENT_MARKER) {
    const said = state.transcript.filter(entry => entry.role === 'user').map(entry => matchSavedRecipients(entry.text, recipients)).findLast(found => found.kind !== 'NONE');
    return !said ? null : { several: said.kind === 'ONE' ? [said.recipient] : said.kind === 'CHOOSE' ? said.candidates : [] };
  }
  const mention = name ? matchSavedRecipients(name, recipients) : { kind: 'NONE' as const };
  if (mention.kind !== 'NONE') return mention.kind === 'ONE' ? mention.recipient : { several: mention.candidates };
  // The agent says it is a name, so part of one ("Ana" of "Ana Souza") is worth asking about, even when only one contact has it.
  const parts = recipientLabelKey(name ?? '').split(' ').filter(Boolean), fit = recipients.filter(recipient => { const label = recipientLabelKey(recipient.label).split(' '); return !reservedRecipientLabel(recipient.label) && parts.length > 0 && parts.every(part => label.includes(part)); });
  return fit.length ? { several: fit } : null;
}
/** FloFi's question when a name fits several contacts, or only part of one: a button for each, by its own saved name. */
function namedChoice(state: CopilotConversation, m: CopilotCopy, intent: CopilotIntentV2, env: CopilotEnvironment, extras: Extras, candidates: readonly SavedRecipient[], picked: (recipient: SavedRecipient) => Extras): Result {
  const fit = candidates.filter(recipient => recipient.ecosystem !== 'BITCOIN');
  if (!fit.length) return refused(state, m, ASSIST_COPY[intent.language].recipientBitcoin(candidates[0]!.label));
  const labels = fit.map(recipient => recipient.label), asked = question(state, m, ASSIST_COPY[intent.language].recipientChoose(labels), labels, { intent, expected: ['recipient'], amountFill: false, snapshot: snapshotOf(env), extras,
    options: fit.map(recipient => ({ label: recipient.label, fill: { kind: 'EXTRAS' as const, extras: { ...extras, ...picked(recipient) } } })) });
  return { ...asked, reply: { ...asked.reply, verbatimOptions: true } };
}
const ADDRESS_UNUSED = {
  EN: (address: string, swap: boolean) => `${address} is in your message and not in this request.${swap ? ' A swap delivers only to your own wallet.' : ''}`,
  PT: (address: string, swap: boolean) => `${address} está na sua mensagem e não neste pedido.${swap ? ' Uma troca entrega só na sua própria carteira.' : ''}`,
} as const;
const CONTACT_UNPAID = {
  EN: (label: string) => `“${label}” is in your message and gets nothing here.`, PT: (label: string) => `“${label}” está na sua mensagem e não recebe nada aqui.`,
} as const;
/**
 * BUILD-FLOFI-AI-ORCHESTRATION-001: the destination of each step of an agent's request that pays a contact, resolved from what the agent typed. The words choose
 * nothing here: "Ana asked me to send it to someone else" names Ana, and pays whoever is typed. No contact typed leaves the destination open, and FloFi asks. A
 * contact typed and not found is asked about too: a bridge with no destination pays the person's own wallet, which is not what they said.
 */
function typedRecipients(actions: readonly CopilotAction[], state: CopilotConversation, env: CopilotEnvironment, language: CopilotLanguage, intent: CopilotIntentV2, extras: Extras):
  { readonly actions: readonly CopilotAction[]; readonly addresses: readonly string[]; readonly notes: readonly string[]; readonly id: null } | { readonly result: Result } {
  const recipients = env.recipients ?? [], a = ASSIST_COPY[language], m = copilotCopy(language), filled: CopilotAction[] = [], addresses: string[] = [], notes: string[] = [];
  const whichWallet = (index: number, network: CopilotNetwork | null) => { const { recipientRef: _ref, recipientName: _name, recipientId: _id, ...step } = stepTyped(extras, index); void _ref; void _name; void _id;
    return { result: question(state, m, network && network !== 'OTHER' ? m.sendRecipientQuestionOn(COPILOT_NETWORK_LABEL[network]) : m.sendRecipientQuestion, [],
      { intent, expected: ['recipient'], amountFill: false, snapshot: snapshotOf(env), extras: withStepTyped(extras, index, step), options: [] }) }; };
  for (const [index, action] of actions.entries()) {
    const step = stepTyped(extras, index), payee = action.type === 'TRANSFER' || action.type === 'BRIDGE';
    if (!step.recipientId && (!step.recipientRef || step.recipientRef === 'SELF')) { filled.push(action); continue; }
    const known = step.recipientId ? recipients.find(recipient => recipient.id === step.recipientId) ?? 'STALE' as const : contactFor(step.recipientRef!, step.recipientName, recipients, state);
    if (known === 'STALE') return { result: failed(closeSegment(state), m, a.recipientStale) };
    if (!payee) return { result: refused(state, m, known === null || 'several' in known ? m.changeNotApplicable(m.carriedLabel.recipient, m.kind[action.type] ?? m.subject.request) : a.recipientNotUsed(known.label)) };
    // A name that is no contact leaves the wallet to ask for: a send asks for it with whatever else is missing, a bridge here.
    if (known === null && action.type === 'TRANSFER') { filled.push({ ...action, recipient: null }); continue; }
    const network = action.type === 'TRANSFER' ? action.network : action.destinationNetwork;
    if (known === null) return whichWallet(index, network);
    if ('several' in known) return { result: namedChoice(state, m, intent, env, extras, known.several, recipient => withStepTyped(extras, index, { ...step, recipientId: recipient.id })) };
    if (known.ecosystem === 'BITCOIN') return { result: refused(state, m, a.recipientBitcoin(known.label)) };
    const wanted = copilotNetworkEcosystem(network), ecosystem = SAVED_RECIPIENT_ECOSYSTEM_NAME[known.ecosystem];
    if (wanted && wanted !== known.ecosystem) return { result: refused(state, m, a.recipientWrongEcosystem(known.label, ecosystem, COPILOT_NETWORK_LABEL[network as Exclude<CopilotNetwork, 'OTHER'>], action.type === 'BRIDGE')) };
    filled.push({ ...action, recipient: known.address } as CopilotAction); addresses.push(known.address); notes.push(a.recipientNamed(known.label, ecosystem, known.address));
  }
  // "Send it to 0x…" with a contact, the own wallet or nobody typed: an address of this message that the request uses nowhere is asked about, never left out in silence.
  const latest = state.segment.at(-1) ?? '', paying = filled.findIndex((action, index) => action.type === 'TRANSFER' || action.type === 'BRIDGE'
    ? action.recipient === null ? action.type === 'BRIDGE' || stepTyped(extras, index).recipientRef === 'SELF' : !groundedAddress(latest, action.recipient) : false);
  // One that another call of the message is about ("save 0x… as Maria") was not left out, where this pays a contact the proposal names. A bridge to nobody or to the own wallet still asks: it would not say so.
  const { beside: _beside, ...alone } = env, contact = paying >= 0 && addresses.length > 0 && (filled[paying] as { readonly recipient?: string | null }).recipient; void _beside;
  if (paying >= 0 && addressLeftOut(filled, state, contact ? env : alone)) { const action = filled[paying]!; return whichWallet(paying, action.type === 'BRIDGE' ? action.destinationNetwork : action.type === 'TRANSFER' ? action.network : null); }
  // And the other way round: "send 10 to Ana" with an address typed that is not of this message. The contact they name now is never left out for an address they wrote about something else earlier; one that
  // is in the same message may be the new one of that contact, so it is paid and the proposal says whom it does not pay.
  const strayed = filled.findIndex((action, index) => (action.type === 'TRANSFER' || action.type === 'BRIDGE') && action.recipient !== null && !stepTyped(extras, index).recipientRef && !stepTyped(extras, index).recipientId);
  const called = strayed < 0 ? null : matchSavedRecipients(latest, recipients), fit = !called || called.kind === 'NONE' ? [] : called.kind === 'ONE' ? [called.recipient] : called.candidates;
  // Of the ones whose whole name is there, each; of the ones a part of a name fits, any of them.
  const whole = fit.filter(recipient => matchSavedRecipients(latest, [recipient]).kind === 'ONE'), paid = ({ address }: SavedRecipient) => filled.some(action => 'recipient' in action && action.recipient !== null && (action.recipient === address || action.recipient.toLowerCase() === address));
  const unpaid = whole.length ? whole.filter(recipient => !paid(recipient)) : fit.some(paid) ? [] : fit;
  if (unpaid.length) {
    const older = filled.findIndex((action, index) => index >= strayed && (action.type === 'TRANSFER' || action.type === 'BRIDGE') && action.recipient !== null && !groundedAddress(latest, action.recipient)), action = filled[older];
    if (action) return whichWallet(older, action.type === 'BRIDGE' ? action.destinationNetwork : action.type === 'TRANSFER' ? action.network : null);
    if (unpaid.length === 1) notes.push(CONTACT_UNPAID[language](unpaid[0]!.label));
  }
  const confused = payeeConfused(filled, intent, recipients, state, env, extras);
  if (confused && 'index' in confused) return { result: whoReceives(confused, intent, state, env, m, extras) };
  // "10 to Ana and 5 to Mariana", with only one of them typed, or with the other one: whom the message names and nobody pays is said.
  if (confused) notes.push(...confused.left.map(({ label }) => CONTACT_UNPAID[language](label)));
  // Anything else that names an address nothing here uses ("swap 50 USDC to ETH, and save 0x… as Rafa", in a chat that keeps no contacts) goes on, and says so.
  const unused = addressesLeftOut(filled, state, env).map(address => ADDRESS_UNUSED[language](address, filled.every(action => action.type === 'SWAP')));
  return { actions: filled, addresses, notes: [...new Set([...unused, ...notes])], id: null };
}
/**
 * BUILD-FLOFI-AI-ORCHESTRATION-001: a contact the message names is paid, or is asked about. The step that pays somebody else instead: the person's own wallet, said ("SELF") or by leaving a bridge's
 * destination out, or another contact this message does not name. A contact another call is about ("rename Ana, and send me 10"), or whom the step being changed was paying, was named for that. The
 * other way round, their own address in the message is no contact's. `left`: contacts it names that get nothing, where nothing says that another one was paid in their place.
 */
function payeeConfused(actions: readonly CopilotAction[], intent: CopilotIntentV2, recipients: readonly SavedRecipient[], state: CopilotConversation, env: CopilotEnvironment, extras: Extras): { readonly index: number; readonly people: readonly SavedRecipient[]; readonly own: boolean } | { readonly left: readonly SavedRecipient[] } | null {
  // Asked already: the answer stands whomever it names, and until a payee is said the question is still there, about the same people.
  const step = (index: number) => stepTyped(extras, index), newest = state.segment.at(-1) ?? '', latest = extras.payeeAsked ? segmentText(state) : newest, open = (action: CopilotAction, index: number) => extras.payeeAsked === true && (action.type === 'TRANSFER' || action.type === 'BRIDGE') && !step(index).recipientRef && !step(index).recipientId && !(action.recipient && groundedAddress(newest, action.recipient));
  if (extras.payeeAsked && !actions.some(open)) return null;
  const mine = [env.wallet, env.verified?.solanaOwner].flatMap(address => address ? [recipientKey(address)] : []), pays = (action: CopilotAction) => 'recipient' in action && action.recipient ? recipientKey(action.recipient) : null, paid = new Set(actions.flatMap(action => pays(action) ?? []));
  const named = wholeRecipients(latest, recipients);
  // "Not to Ana, to my own wallet" names whom the step paid: only of a change of the payee and nothing else.
  const change = extras.typed?.change, moves = intent.kind === 'EDIT' && !change?.amountChange && !change?.share && !Object.entries(intent.changes).some(([key, value]) => key !== 'recipient' && (Array.isArray(value) ? value.length > 0 : value !== null && value !== undefined)), before = moves ? JSON.stringify(extras.target?.step ?? null).toLowerCase() : '';
  const refs = contactRefs(state.recipientMasks ?? []), elsewhere = ({ id, label, address }: SavedRecipient) => { const ref = refs.get(id), number = ref?.slice(2, -1); return [...ref ? [`"${ref}"`, `"#${number}"`, `"marker":${number}}`] : [], `"${label.toLowerCase()}"`, recipientKey(address).toLowerCase()].some(mark => env.beside?.includes(mark)); };
  const left = named.filter(recipient => !paid.has(recipientKey(recipient.address)) && !mine.includes(recipientKey(recipient.address)) && !elsewhere(recipient) && !before.includes(recipient.address.toLowerCase()));
  const chosen = (index: number) => Boolean(step(index).recipientId), contact = (action: CopilotAction) => recipients.find(({ address }) => recipientKey(address) === pays(action));
  if (left.length) {
    const own = actions.findIndex((action, index) => open(action, index) || action.type === 'TRANSFER' && action.recipient === null && step(index).recipientRef === 'SELF' || action.type === 'BRIDGE' && action.recipient === null);
    if (own >= 0) return { index: own, people: left, own: true };
    const other = actions.findIndex((action, index) => Boolean(step(index).recipientRef) && !chosen(index) && contact(action) !== undefined && !named.includes(contact(action)!));
    return other >= 0 ? { index: other, people: [...left, contact(actions[other]!)!], own: false } : actions.some((_action, index) => step(index).recipientRef || chosen(index)) ? { left } : null;
  }
  const written = [...addressesWritten(latest, true), ...addressesWritten(latest, false)].map(recipientKey).some(address => mine.includes(address) && !paid.has(address)), index = written ? actions.findIndex((action, at) => Boolean(step(at).recipientRef) && !chosen(at) && contact(action) !== undefined && !named.includes(contact(action)!)) : -1;
  return index < 0 ? null : { index, people: [contact(actions[index]!)!], own: true };
}
/** FloFi's question who receives a step, with a button for each. The names are the person's own, so the model hears nothing of it. */
function whoReceives({ index, people, own }: Extract<ReturnType<typeof payeeConfused>, { readonly index: number }>, intent: CopilotIntentV2, state: CopilotConversation, env: CopilotEnvironment, m: CopilotCopy, extras: Extras): Result {
  const copy = AGENT_COPY[intent.language], { recipientRef: _ref, recipientName: _name, recipientId: _id, ...step } = stepTyped(extras, index), settled = (payee: AgentStep): Extras => ({ ...withStepTyped(extras, index, { ...step, ...payee }), payeeAsked: true }); void _ref; void _name; void _id;
  const options = [...people.map(({ id, label }) => ({ label, fill: { kind: 'EXTRAS' as const, extras: settled({ recipientId: id }) } })), ...own ? [{ label: copy.ownOption, fill: { kind: 'EXTRAS' as const, extras: settled({ recipientRef: 'SELF' }) } }] : []];
  const asked = question(state, m, copy.whoReceives([...people.map(({ label }) => `“${label}”`), ...own ? [copy.ownWallet] : []]), options.map(({ label }) => label), { intent, expected: ['recipient'], amountFill: false, snapshot: snapshotOf(env), extras: settled({}), options });
  return { ...asked, reply: { ...asked.reply, verbatimOptions: true } };
}
/** The wallet addresses the newest message writes that no step of the request pays, that are no token of it and no wallet of the person's own. */
const addressLeftOut = (actions: readonly CopilotAction[], state: CopilotConversation, env: CopilotEnvironment): boolean => addressesLeftOut(actions, state, env).length > 0;
function addressesLeftOut(actions: readonly CopilotAction[], state: CopilotConversation, env: CopilotEnvironment): readonly string[] {
  const latest = state.segment.at(-1) ?? '', same = (value: string) => value.startsWith('0x') ? value.toLowerCase() : value;
  const used = new Set([env.wallet, env.verified?.solanaOwner, ...actions.flatMap(action => [(action as { recipient?: string | null }).recipient, (action as { beneficiary?: string | null }).beneficiary,
    ...assetValuesOf(action).flatMap(([field, value]) => { const network = field === 'outputAsset' && action.type === 'BRIDGE' ? action.destinationNetwork : inputNetworkOf(action);
      const found = typeof value === 'string' && network && network !== 'OTHER' ? lookupAsset(networkOfCopilot(network).key, value) : null;
      return typeof value === 'string' ? [value.split('@')[0], found?.kind === 'FOUND' ? found.identity.address : null] : []; })])].flatMap(value => value ? [same(value)] : []));
  const roles = new Map(financialIdentifiers(latest).map(({ role, value }) => [same(value), role]));
  return [...addressesWritten(latest, true), ...addressesWritten(latest, false)].filter(address => !used.has(same(address)) && !latest.includes(`${address}@`) && !ofAnother(address, roles.get(same(address)), env));
}

// ── BUILD-FLOFI-INTELLIGENCE-001: capability discovery and goal-to-workflow planning ─────────────────────────────────────────────
/** "What can I do on Arbitrum?": each named network's Capability API profile in this scope (test networks are named as such); null when none named. */
function scopedCapabilities(latest: string, language: CopilotLanguage): { readonly text: string; readonly notes: readonly string[] } | null {
  const named = copilotNetworksMentioned(latest);
  if (!named.length) return null;
  const c = intelligenceCopy(language), scope = activeNetworkScope();
  const lines = named.map(id => {
    const network = networkOfCopilot(id), profile = networkCapabilityProfile(scope, network.key);
    return profile ? c.capabilitiesOf(profile) : network.environment === 'TESTNET' ? c.capabilitiesTestNetwork(network.name) : c.capabilitiesUnknown(network.name);
  });
  return { text: lines.join(' '), notes: [c.capabilityScopeNote, language === 'PT' ? 'Somente leitura: nada foi proposto, alterado, assinado ou executado.'
    : 'Read only: nothing was proposed, changed, signed or executed.'] };
}
const COPILOT_ID_OF_KEY = (key: string): CopilotNetwork => (networkIdentity(key)?.copilot ?? 'OTHER') as CopilotNetwork;
const keyOfCopilot = (id: CopilotNetwork | null): string | null => id && id !== 'OTHER' ? networkOfCopilot(id).key : id === 'OTHER' ? 'unknown-network' : null;
const named = (text: string, value: string) => new RegExp(`(?<![\\p{L}\\p{N}.])${value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{L}\\p{N}])`, 'iu').test(text);
/**
 * A goal keeps only what the user's own words in the open request state (FloFi asks for the rest): a network they named, an asset they wrote, an amount
 * or cap they typed. The model's reading never adds a value.
 */
function groundedGoal(goal: CopilotGoal, text: string, carried: ReadonlySet<string>): CopilotGoal {
  const networks = copilotNetworksMentioned(text);
  const network = (value: CopilotNetwork | null, field: string) => value === null ? null : value === 'OTHER' || networks.includes(value as CopilotNetworkId) || carried.has(field) ? value : null;
  const asset = (value: string | null, field: string) => value !== null && (named(text, value) || carried.has(field)) ? value : null;
  const amount = (value: string | null, field: string) => value !== null && (groundedAmount(text, value) || carried.has(field)) ? value : null;
  const recipient = goal.recipient && groundedAddress(text, goal.recipient) ? goal.recipient : null;
  return { source: { network: network(goal.source.network, 'sourceNetwork'), asset: asset(goal.source.asset, 'sourceAsset'), amount: amount(goal.source.amount, 'amount') },
    target: { network: network(goal.target.network, 'targetNetwork'), asset: asset(goal.target.asset, 'targetAsset'), use: goal.target.use }, preference: goal.preference,
    cap: amount(goal.cap, 'cap'), recipient,
    liquidity: goal.liquidity ? { ...goal.liquidity, network: null,
      deposits: goal.liquidity.deposits.filter(deposit => named(text, deposit.asset) && groundedAmount(text, deposit.maxAmount)),
      lower: goal.liquidity.rangeUnit === 'TICK' && goal.liquidity.lower !== null ? groundedSigned(text, goal.liquidity.lower) ? goal.liquidity.lower : null : amount(goal.liquidity.lower, 'lower'),
      upper: goal.liquidity.rangeUnit === 'TICK' && goal.liquidity.upper !== null ? groundedSigned(text, goal.liquidity.upper) ? goal.liquidity.upper : null : amount(goal.liquidity.upper, 'upper') } : null };
}
const plannerGoal = (goal: CopilotGoal): Goal => ({ source: { network: keyOfCopilot(goal.source.network), asset: goal.source.asset, amount: goal.source.amount },
  target: { network: keyOfCopilot(goal.target.network), asset: goal.target.asset, use: goal.target.use }, preference: goal.preference, cap: goal.cap, liquidity: goal.liquidity ?? null });
/**
 * A plan step as the V1 action the existing planners author (and ground) exactly like a typed request. The user's typed address belongs to the final
 * step only (a supply's beneficiary, a holding bridge's recipient): an earlier step always delivers to the owner, so the next step can spend it.
 */
function stepCopilotAction(step: GoalStep, recipient: string | null): CopilotAction {
  switch (step.action) {
    case 'swap': return { type: 'SWAP', network: COPILOT_ID_OF_KEY(step.network), inputAsset: step.inputAsset, outputAsset: step.outputAsset, amount: step.amount, slippageBps: null };
    case 'bridge': return { type: 'BRIDGE', sourceNetwork: COPILOT_ID_OF_KEY(step.network), destinationNetwork: COPILOT_ID_OF_KEY(step.destinationNetwork!), asset: step.inputAsset,
      outputAsset: step.outputAsset, amount: step.amount, slippageBps: null, routing: step.routing, recipient };
    // BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: a supply on the Solana lending protocol the goal named (authored through solana-lending-authoring), never Aave.
    case 'supply': return { type: 'SUPPLY', protocol: step.lendingProtocol ? GOAL_LENDING_PROTOCOL[step.lendingProtocol] ?? null : 'AAVE_V3', network: COPILOT_ID_OF_KEY(step.network),
      asset: step.inputAsset, amount: step.amount, beneficiary: recipient };
    case 'add_liquidity': return { ...step.liquidity!, type: 'LIQUIDITY', network: COPILOT_ID_OF_KEY(step.network), funding: null };
  }
}
const GOAL_LENDING_PROTOCOL: Readonly<Partial<Record<string, CopilotLendingAction['protocol']>>> = { 'kamino-lend': 'KAMINO_LEND', 'jupiter-lend': 'JUPITER_LEND' };
/**
 * BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001 §9 ("supply my USDC on Kamino" read as a goal): a supply goal whose words name Kamino Lend or Jupiter Lend is
 * that protocol's Solana lending step, never an Aave V3 one, and the protocol or market is never changed silently:
 *  - the goal ends on Solana (the only network they are on); another named destination is refused with the valid alternatives;
 *  - the asset already on Solana (or no network named) is the same single step a typed request authors (`planSolanaLending`, which asks for the
 *    amount, the protocol when both are named, and the market when the protocol has several for the asset);
 *  - anything else is FloFi's goal plan with that protocol's markets (a swap or bridge first, then the protocol's supply funded by it).
 * Null: not a Solana lending goal (Aave V3 and every other goal are planned exactly as before).
 */
type LendingGoal = { readonly kind: 'REFUSED'; readonly text: string } | { readonly kind: 'STEP'; readonly action: CopilotLendingAction }
  | { readonly kind: 'PLAN'; readonly protocol: string } | /** Funds elsewhere, and which of Solana's two protocols was not said. */ { readonly kind: 'ASK' };
function solanaLendingGoal(goal: CopilotGoal, text: string, latest: string, language: CopilotLanguage, droppedTarget: boolean, typed: AgentTyped | undefined): LendingGoal | null {
  if (goal.target.use !== 'SUPPLY') return null;
  // BUILD-FLOFI-AI-ORCHESTRATION-001: an agent types the protocol of a goal. On Solana with none typed, which of the two is asked, never answered with Aave.
  // One typed with Aave is none of theirs, wherever the funds are.
  if (typed?.goal?.protocol === 'AAVE_V3') return null;
  const chosen = typed?.goal?.protocol, onSolana = goal.target.network === 'SOLANA' || goal.target.network === null && goal.source.network === 'SOLANA';
  const written = typed ? { protocols: chosen && LENDING_PROTOCOL_ID[chosen] ? [LENDING_PROTOCOL_ID[chosen]!] : [] as readonly SolanaLendingProtocol[] }
    : lendingProtocolsWritten(latest).protocols.length ? lendingProtocolsWritten(latest) : lendingProtocolsWritten(text);
  if (!written.protocols.length && !(typed && onSolana)) return null;
  const target = goal.target.network, source = goal.source.network;
  if (target !== null && target !== 'SOLANA') {
    const network = target === 'OTHER' ? null : networkOfCopilot(target);
    return { kind: 'REFUSED', text: network?.environment === 'TESTNET'
      ? lendingCopy(language, 'Kamino Lend and Jupiter Lend run on Solana mainnet-beta only (real funds); FloFi offers no test network for them.')
      : lendingCopy(language, 'Kamino Lend and Jupiter Lend are on Solana only. On {0}, FloFi lends through Aave V3; to use {1}, supply on Solana (bridge there first if your funds are elsewhere).',
        network?.name ?? (language === 'PT' ? 'essa rede' : 'that network'), written.protocols.map(protocol => SOLANA_LENDING_PROTOCOL_NAMES[protocol]).join(language === 'PT' ? ' ou ' : ' or ')) };
  }
  const asset = goal.target.asset ?? goal.source.asset;
  const sameAsset = goal.target.asset === null || goal.source.asset === null || goal.target.asset.toUpperCase() === goal.source.asset.toUpperCase();
  // A target asset the model named but the words do not ground is asked for (below), never replaced by the asset held.
  if ((source === null || source === 'SOLANA') && sameAsset && !droppedTarget) return { kind: 'STEP', action: { type: 'SUPPLY',
    protocol: written.protocols.length === 1 ? GOAL_LENDING_PROTOCOL[written.protocols[0]!] ?? null : null, network: source ?? target ?? (typed ? 'SOLANA' : null), asset, amount: goal.source.amount,
    beneficiary: goal.recipient ?? null } };
  if (!written.protocols.length) return { kind: 'ASK' };
  if (written.protocols.length > 1) return { kind: 'REFUSED', text: lendingCopy(language,
    'You named Kamino Lend and Jupiter Lend. Name one protocol for this supply; FloFi does not choose for you (ask me to compare their rates first if you like).') };
  return { kind: 'PLAN', protocol: written.protocols[0]! };
}
const SOLANA_LENDING_PROTOCOL_NAMES: Readonly<Record<string, string>> = { 'kamino-lend': 'Kamino Lend', 'jupiter-lend': 'Jupiter Lend' };
const GOAL_DRAFT_FIELD: Readonly<Record<GoalField, DraftField>> = { sourceAsset: 'inputAsset', sourceNetwork: 'sourceNetwork', amount: 'amount', targetNetwork: 'destinationNetwork',
  targetAsset: 'outputAsset', cap: 'amount', deposits: 'deposits', range: 'range' };
/** Option buttons of a goal question: each one sets that goal field (a network by its registry label, an asset by symbol). */
function goalFills(field: GoalField, options: readonly string[]): Draft['options'] {
  return options.flatMap(label => {
    const network = NETWORK_BY_LABEL.get(normalize(label));
    if (field === 'sourceNetwork' || field === 'targetNetwork') return network ? [{ label, fill: { kind: 'ACTION' as const, patch: { [field]: network } } }] : [];
    if (field === 'sourceAsset' || field === 'targetAsset') return /^[A-Za-z][A-Za-z0-9.]{0,15}$/.test(label) ? [{ label, fill: { kind: 'ACTION' as const, patch: { [field]: label } } }] : [];
    return [];
  });
}
/** A patch of goal fields (option buttons, a bare amount): the only way FloFi's own question fills a goal. */
function patchGoal(intent: Extract<CopilotIntentV2, { kind: 'GOAL' }>, patch: Readonly<Record<string, unknown>>, expected: readonly string[]): CopilotIntentV2 {
  const g = intent.goal, value = (key: string) => typeof patch[key] === 'string' ? patch[key] as string : undefined;
  const amount = value('amount'), cap = expected.includes('cap') ? amount : undefined, sourceAmount = cap === undefined ? amount : undefined;
  return { ...intent, goal: { ...g, source: { network: (value('sourceNetwork') as CopilotNetwork | undefined) ?? g.source.network, asset: value('sourceAsset') ?? g.source.asset,
    amount: sourceAmount ?? g.source.amount }, target: { ...g.target, network: (value('targetNetwork') as CopilotNetwork | undefined) ?? g.target.network,
    asset: value('targetAsset') ?? g.target.asset }, cap: cap ?? g.cap } };
}
function goalNotes(plan: Extract<GoalPlan, { kind: 'PLAN' }>, language: CopilotLanguage): string[] {
  const c = intelligenceCopy(language);
  return [...plan.reasons.map(reason => c.goalReasons[reason]), ...plan.alternatives.map(alternative => c.goalAlternatives[alternative.code])];
}
/**
 * BUILD-FLOFI-AI-ORCHESTRATION-001: what a goal says in the place of what the person wrote: a token or a network nobody wrote, as for any step (`writtenInstead`), or the very token they hold as what they
 * want, with another one they wrote used nowhere.
 */
function goalInstead({ source, target }: CopilotGoal, state: CopilotConversation, env: CopilotEnvironment): { readonly field: GoalField; readonly options: readonly string[]; readonly text: (language: CopilotLanguage) => string } | null {
  const latest = env.recipients?.length ? maskSavedRecipients(state.segment.at(-1) ?? '', env.recipients) : state.segment.at(-1) ?? '', lending = target.use === 'SUPPLY', beside = env.beside ?? '';
  const same = goalTokenLeft({ value: source.asset, network: source.network }, { value: target.asset, network: target.network ?? source.network }, latest, { beside, lending });
  if (same) return { field: 'targetAsset', options: [same, displayAsset(target.asset!)], text: language => AGENT_COPY[language].whichToken([same, displayAsset(target.asset!)]) };
  const route: CopilotAction = { type: 'BRIDGE', sourceNetwork: source.network, destinationNetwork: target.network, asset: source.asset, outputAsset: target.asset, amount: null, slippageBps: null, routing: null, recipient: null };
  const instead = writtenInstead([route], latest, conversationWords(state, env), { lexicon: lexiconOf(state, env), plan: planText(env), before: JSON.stringify(state.draft?.intent ?? null), beside }), fields: Readonly<Record<string, GoalField>> = { asset: 'sourceAsset', outputAsset: 'targetAsset', sourceNetwork: 'sourceNetwork', destinationNetwork: 'targetNetwork' };
  return instead && { field: fields[instead.field]!, options: [instead.written, instead.typed], text: language => instead.kind === 'ASSET' ? copilotCopy(language).tokenNotFound(instead.typed) : copilotCopy(language).realFundsWhichNetwork(instead.typed) };
}
/** A goal → FloFi's plan → the proposal (one step, or the ordered sequence), or FloFi's one question, or why the registries cannot reach it. */
function resolveGoal(intent: Extract<CopilotIntentV2, { kind: 'GOAL' }>, state: CopilotConversation, env: CopilotEnvironment, extras: Extras): Result {
  const language = intent.language, m = copilotCopy(language), c = intelligenceCopy(language), text = segmentText(state);
  const carried = new Set<string>((extras.carried ?? []).map(String));
  // BUILD-FLOFI-AGENTIC-INTELLIGENCE-001: the agent's goal is its reading of the whole conversation; only a typed address must still be the user's own.
  if (env.agent && intent.goal.recipient && !carried.has('recipient') && !groundedAddress(conversationWords(state, env), intent.goal.recipient)) return question(state, m, m.addressNotFound('recipient'), [],
    { intent: { ...intent, goal: { ...intent.goal, recipient: null } }, expected: ['recipient'], amountFill: false, snapshot: snapshotOf(env), extras, options: [] });
  const value = worthAsked({ ...intent.goal.source, settled: carried.has('sourceAsset') }, stepTyped(extras, 0), state, env, extras, language);
  if (value?.unsaid) return question(state, m, value.unsaid, [], null);
  if (value) {
    const { source } = intent.goal, { worth: _worth, ...typed } = stepTyped(extras, 0); void _worth;
    intent = { ...intent, goal: { ...intent.goal, source: { ...source, amount: null, asset: value.asset } } };
    extras = { ...extras, typed: { ...extras.typed, goal: { ...extras.typed?.goal, ...typed, worth: value.worth } } };
  }
  const goal = env.agent ? intent.goal
    : groundedGoal(intent.goal, text, carried), grounded: Extract<CopilotIntentV2, { kind: 'GOAL' }> = { ...intent, goal };
  const prose = intent.answer ? lendingProse(state, intent.answer) : null, explained = prose ? [c.explanation(prose)] : [];
  const instead = extras.typed ? goalInstead(goal, state, env) : null;
  if (instead) return question(state, m, instead.text(language), instead.options, { intent: grounded, expected: [GOAL_DRAFT_FIELD[instead.field]], amountFill: false, snapshot: snapshotOf(env), extras, options: goalFills(instead.field, instead.options) });
  // BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001 §9: a supply goal naming Kamino Lend or Jupiter Lend is that protocol's step (see `solanaLendingGoal`).
  // BUILD AAVE-V3-EXPANSION-001: a reserve to supply that the model named but the user's words do not ground (for example a full token name)
  // is asked for — never replaced by the asset the user already holds.
  const droppedTarget = goal.target.use === 'SUPPLY' && intent.goal.target.asset !== null && goal.target.asset === null;
  const lending = solanaLendingGoal(goal, text, state.segment.at(-1) ?? text, language, droppedTarget, extras.typed);
  if (lending?.kind === 'REFUSED') return refused(state, m, lending.text);
  if (lending?.kind === 'ASK') return question(state, m, lendingCopy(language, 'Which lending protocol on Solana: Kamino Lend or Jupiter Lend? FloFi does not choose for you; ask me to compare their rates first if you like.'),
    ['Kamino Lend', 'Jupiter Lend'], { intent: grounded, expected: ['protocol'], amountFill: false, snapshot: snapshotOf(env), extras, options: (['KAMINO_LEND', 'JUPITER_LEND'] as const).map((protocol, at) =>
      ({ label: ['Kamino Lend', 'Jupiter Lend'][at]!, fill: { kind: 'EXTRAS', extras: { ...extras, typed: { ...extras.typed, goal: { ...extras.typed?.goal, protocol } }, lending: { 0: { protocol: LENDING_PROTOCOL_ID[protocol]! } } } } })) });
  // What the agent typed for the goal belongs to the step that spends the person's own funds (its amount) and to the last one (whose it ends up).
  // An amount FloFi computed for the goal ("10% more") is its own arithmetic in the step that spends it.
  // Where it comes from was read in a balance (`resolveSourceAsked`): settled in the step that takes it, whatever word the person used for the money.
  const own = new Set<CarriedField>([...extras.typed && extras.computed?.includes(0) || carried.has('amount') ? ['amount' as const] : [], ...carried.has('sourceAsset') ? ['asset', 'inputAsset', 'network', 'sourceNetwork'] as const : []]);
  const goalSteps = (count: number): Extras => { const { protocol: _protocol, recipientRef, recipientName, recipientId, ...first } = extras.typed?.goal ?? {}; void _protocol;
    const last: AgentStep = { ...recipientRef ? { recipientRef } : {}, ...recipientName ? { recipientName } : {}, ...recipientId ? { recipientId } : {} };
    return !extras.typed ? {} : { ...extras, typed: { ...extras.typed, steps: Array.from({ length: count }, (_, at): AgentStep => ({ ...at === 0 ? first : {}, ...at === count - 1 ? last : {} })) } }; };
  if (lending?.kind === 'STEP') return author({ version: '2', language, kind: 'ACTION', action: lending.action, reuse: null }, [lending.action], false, own, state, env, explained,
    sentence => m.interpreted(sentence), m.subject.request, null, null, goalSteps(1));
  const lendingProtocol = lending?.kind === 'PLAN' ? lending.protocol : null;
  const supplyAssets = lendingProtocol ? solanaLendingOffers('supply').filter(offer => (offer.protocol === 'kamino' ? 'kamino-lend' : offer.protocol) === lendingProtocol)
    .map(offer => offer.asset) : lendingOffers().filter(offer => goal.target.network === null || offer.network.copilot === goal.target.network)
    .map(offer => offer.asset);
  const plan: GoalPlan = droppedTarget ? { kind: 'NEEDS', field: 'targetAsset', options: [...new Set(supplyAssets)].slice(0, COPILOT_LIMITS.maxOptions) }
    : planGoal({ ...plannerGoal(goal), ...lendingProtocol ? { lendingProtocol } : {} }, activeNetworkScope());
  // "Put all my USDC into SOL": one step whose amount is a share of the balance is asked, and answered, like the same step asked for by name.
  if (plan.kind === 'NEEDS' && plan.field === 'amount' && (extras.typed?.goal?.share || extras.typed?.goal?.worth)) {
    const one = planGoal({ ...plannerGoal({ ...goal, source: { ...goal.source, amount: DRAFT_PROBE_AMOUNT } }), ...lendingProtocol ? { lendingProtocol } : {} }, activeNetworkScope());
    if (one.kind === 'PLAN' && one.steps.length === 1) {
      const action = { ...stepCopilotAction(one.steps[0]!, goal.recipient ?? null), amount: null } as CopilotAction;
      return author({ version: '2', language, kind: 'ACTION', action, reuse: null }, [action], false, own, state, env, explained, sentence => m.interpreted(sentence), m.subject.request, null, null, goalSteps(1));
    }
  }
  switch (plan.kind) {
    case 'NEEDS': {
      const expected = [plan.field === 'cap' ? 'cap' : GOAL_DRAFT_FIELD[plan.field]] as DraftField[];
      const question_ = plan.field === 'cap' ? c.goalCap(plan.step ?? 1, plan.asset ?? '') : c.goalNeeds[plan.field];
      return question(state, m, question_, plan.options.slice(0, COPILOT_LIMITS.maxOptions), { intent: grounded, expected, options: goalFills(plan.field, plan.options),
        amountFill: plan.field === 'amount' || plan.field === 'cap', snapshot: snapshotOf(env), extras }, explained);
    }
    case 'UNSUPPORTED': {
      const options = plan.options.length ? [c.goalOptionsNote(plan.options)] : [];
      return refused(state, m, [c.goalGaps[plan.code](plan.network), ...options, ...plan.alternatives.map(item => c.goalAlternatives[item.code])].join(' '));
    }
    case 'NOTHING_TO_DO': return terminal(state, reply('ANSWER', c.goalNothing(plan.network, plan.asset), { notes: explained }), m.answered('PROPOSAL'));
    case 'LIQUIDITY': {
      const liquidity: CopilotAction = { type: 'LIQUIDITY', protocol: null, network: COPILOT_ID_OF_KEY(plan.network), deposits: [], rangeUnit: null, lower: null, upper: null, slippageBps: null, feeTier: null };
      return author({ version: '2', language, kind: 'ACTION', action: liquidity, reuse: null }, [liquidity], false, new Set(['network']), state, env, explained, sentence => m.interpreted(sentence), m.subject.request);
    }
    case 'PLAN': {
      const actions = plan.steps.map((step, index) => stepCopilotAction(step, index === plan.steps.length - 1 ? goal.recipient ?? null : null));
      const notes = [...explained, ...goalNotes(plan, language)];
      if (actions.length === 1) return author({ version: '2', language, kind: 'ACTION', action: actions[0]!, reuse: null }, actions, false, own, state, env, notes,
        sentence => `${c.goalIntro(1)} ${m.interpreted(sentence)}`, m.subject.request, null, null, { ...extras, ...goalSteps(1), planned: true });
      return authorSequence(grounded, plan, actions, state, env, notes, extras.typed ? goalSteps(actions.length) : extras);
    }
  }
}
/**
 * Several plan steps → one `ADD_SEQUENCE` proposal: each step planned and grounded exactly like a typed request at the revision the steps before it
 * produce, then the whole workflow must be FloFi's reviewed sequence with the funding the plan expects (a later step spends the earlier step's output).
 */
/** The relative amount of the newest user turn of the open request that states one about `asset` (chat review M2), or null. */
function newestRelative(state: CopilotConversation, asset: string | null): RelativeAmount | null {
  // Answered turns are kept joined by line breaks in one segment entry: each line is one user turn.
  for (const turn of state.segment.flatMap(entry => entry.split('\n')).reverse()) { const found = relativeAmountIn(turn, asset); if (found) return found; }
  return null;
}
/** The asset a new step spends as the user (or the model) wrote it, and the network it spends on. */
export const inputAssetOf = (action: CopilotAction): string | null => action.type === 'SWAP' ? action.inputAsset : action.type === 'LIQUIDITY' ? null : action.asset;
const inputNetworkOf = (action: CopilotAction): CopilotNetwork | null => action.type === 'BRIDGE' ? action.sourceNetwork : action.network;
/** One token identity for comparing written references: case-insensitive and "Solana" is SOL. ETH and WETH stay distinct (FIX-04; a swap delivers native ETH). */
const sameWrittenAsset = (a: string | null | undefined, b: string | null | undefined): boolean => {
  const key = (value: string) => { const upper = value.toUpperCase(); return upper === 'SOLANA' ? 'SOL' : upper; };
  return Boolean(a && b && a !== 'OTHER' && b !== 'OTHER' && key(a) === key(b));
};
/**
 * BUILD-FLOFI-BETA-CRITICAL-RECOVERY-001 (beta incidents "Levar 1 USDC da Ethereum para a Base e emprestar na Aave", "Troque 1 USDC por ETH e
 * depois troque o ETH recebido por USDC"): a later step of one request that names no amount and spends exactly what the step before it delivers
 * (that step's output token, on its destination network) is funded by that step — the same rule the goal planner applies. The sequence runtime
 * then binds it to what the earlier step actually delivered (reconciled, never an estimate), up to its cap:
 *  - SAME_ASSET: a bridge that delivers the token it sends; the cap is the user's own amount (a bridge delivers at most what it sends).
 *  - OTHER_ASSET: a conversion; the delivered amount is only known after settlement, so the user states the cap (FloFi never guesses it).
 * A step without a network takes the earlier step's delivery network. Nothing else is filled; every value is still validated as usual.
 */
type StepDelivery = { asset: string | null; network: CopilotNetwork | null; same: boolean; amount: string | null };
function bridgeDelivery(command: Command | undefined): StepDelivery | null {
  if (command?.type !== 'ADD_ROUTER_BRIDGE' && command?.type !== 'ADD_UNIVERSAL_BRIDGE') return null;
  // The validated command includes the route's destination asset, including a default such as Robinhood USDG, and its actual recipient.
  if (command.input.recipient !== '') return null;
  if (command.type === 'ADD_ROUTER_BRIDGE') {
    const route = routerNetworkOfInput(command.input);
    if (!route) return null;
    const { source, destination } = ROUTER_NETWORK_OPTIONS[route].pair;
    return { asset: destination.symbol, network: networkIdentity(destination.chainId)?.copilot ?? null,
      same: sameWrittenAsset(source.symbol, destination.symbol), amount: command.input.amount };
  }
  const { source, destination, inputAsset, outputAsset, amount } = command.input;
  const from = resolveUniversalAsset(source, inputAsset).symbol;
  return { asset: outputAsset, network: networkIdentity(UNIVERSAL_NETWORKS[destination].chain)?.copilot ?? null,
    same: from !== 'TOKEN' && !inputAsset.includes('@') && sameWrittenAsset(from, outputAsset), amount };
}
/**
 * BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001 ("borrow USDC against my SOL and swap the borrowed USDC"): a Kamino Lend / Jupiter Lend Borrow delivers
 * exactly its borrowed amount of its asset to the owner's wallet on Solana, so a later step spending that asset is funded by it, capped by the
 * borrow (the sequence runtime funds it from the borrow's reconciled delivery, `workflow-sequence.ts`).
 */
function solanaLendingDelivery(command: Command | undefined): StepDelivery | null {
  if (command?.type !== 'ADD_CRYPTO_ACTION') return null;
  const { selection, amount, amountMode } = command.input;
  if (selection.action !== 'borrow' || (selection.protocol !== 'kamino-lend' && selection.protocol !== 'jupiter-lend') || amountMode === 'FULL') return null;
  return { asset: selection.from, network: 'SOLANA', same: true, amount };
}
/** What the earlier step of the same request delivers, when this step spends that asset: the asset, and the network it arrives on. */
function deliveryFor(action: CopilotAction, producer: CopilotAction | undefined, previous: Command | undefined) {
  if (!producer || action.type === 'LIQUIDITY') return null;
  const delivered = producer.type === 'SWAP' ? { asset: producer.outputAsset, network: producer.network, same: false, amount: producer.amount }
    : solanaLendingDelivery(previous) ?? bridgeDelivery(previous);
  return delivered && sameWrittenAsset(inputAssetOf(action), delivered.asset) ? delivered : null;
}
function bindDependentStep(action: CopilotAction, producer: CopilotAction | undefined, previous: Command | undefined, answeredCap: boolean,
  /** The part of the delivery this step was typed to take. */ share?: AgentStep['share'], /** A share of the wallet, which the run would not spend here: the amount is asked. */ ofWallet = false) {
  if (!producer || action.type === 'LIQUIDITY' || action.amount !== null && !answeredCap) return null;
  const delivered = deliveryFor(action, producer, previous);
  if (!delivered) return null;
  const network = inputNetworkOf(action);
  if (network !== null && delivered.network !== null && network !== delivered.network) return null;
  // A Kamino Lend / Jupiter Lend borrow delivers on Solana (the only network of the protocol the person named): the step spending it is on Solana by
  // FloFi's provenance, whether or not the model also said so.
  const lendingFunded = producer.type === 'BORROW' && delivered.network === 'SOLANA' && solanaLendingDelivery(previous) !== null;
  const inherited = network === null || lendingFunded ? delivered.network : null;
  const next = inherited ? action.type === 'BRIDGE' ? { ...action, sourceNetwork: inherited } : { ...action, network: inherited } : action;
  const spends = network ?? delivered.network, asset = inputAssetOf(action), token = share && asset && spends && spends !== 'OTHER' ? amountSource({ asset, network: spends as CopilotNetworkId }) : null;
  const cap = action.amount === null && !ofWallet && delivered.same && delivered.amount !== null ? share ? token && partOfDelivery(delivered.amount, share, token.decimals) : delivered.amount : null;
  return { action: cap !== null ? { ...next, amount: cap } : next, inherited, copiedCap: cap !== null, lendingFunded };
}
/**
 * BUILD-FLOFI-BATCH-PAYMENT-AND-MCP-HARDENING-001: the Batch Payment several planned sends make, or null when they are not one. Chat review M1: sends
 * Batch Payment does not pay (a Stock Token, an asset or network it does not support) are not one either: they stay separate transfers, exactly as
 * before Batch Payment existed. Any other refusal of the batch is kept (`refusal`) and said in its own words, never as a raw code.
 */
type BatchCandidate = { readonly command: Extract<Command, { type: 'ADD_BATCH_PAYMENT' }>; readonly sends: readonly RobinhoodTransferInput[]; readonly chain: string;
  readonly refusal: string | null };
const BATCH_PAYMENT_INELIGIBLE: ReadonlySet<string> = new Set(['BATCH_PAYMENT_ASSET_UNSUPPORTED', 'BATCH_PAYMENT_TOKEN_UNSUPPORTED', 'BATCH_PAYMENT_NETWORK_UNSUPPORTED',
  'ASSET_CATALOG_UNAVAILABLE']);
function batchPaymentOf(steps: readonly Command[], baseRevision: number): BatchCandidate | null {
  if (steps.length < BATCH_PAYMENT_MIN_RECIPIENTS || steps.length > BATCH_PAYMENT_MAX_RECIPIENTS) return null;
  const sends = steps.map(step => step.type === 'ADD_RH_TRANSFER' ? step.input : null);
  if (sends.some(send => send === null)) return null;
  const [first] = sends as RobinhoodTransferInput[];
  if (!first || !(BATCH_PAYMENT_NETWORKS as readonly string[]).includes(first.network)) return null;
  if ((sends as RobinhoodTransferInput[]).some(send => send.network !== first.network || send.asset !== first.asset || send.recipient === 'CONNECTED_OWNER'
    || send.decimals !== undefined || send.program !== undefined)) return null;
  const input: BatchPaymentInput = { network: first.network as BatchPaymentInput['network'], asset: first.asset,
    payments: (sends as RobinhoodTransferInput[]).map(send => ({ recipient: send.recipient, amount: send.amount })) };
  let refusal: string | null = null;
  try { createAuthoredBatchPayment('batch-payment-preview', input); }
  catch (cause) {
    const code = cause instanceof Error ? cause.message : 'BATCH_PAYMENT_FIELDS_INVALID';
    if (BATCH_PAYMENT_INELIGIBLE.has(code)) return null;
    refusal = code;
  }
  return { command: { type: 'ADD_BATCH_PAYMENT', source: 'CHAT', baseRevision, input }, sends: sends as RobinhoodTransferInput[],
    chain: batchPaymentChain(input.network)!, refusal };
}
/**
 * KAN-20: two recipients are the same key: a 0x address in any case (EIP-55 case is a checksum, not part of the key), a base58 Solana key exactly
 * (letter case IS part of the key: two spellings are two different wallets).
 */
const sameRecipient = (chain: string, a: string, b: string) => chain.startsWith('solana:') ? a === b : a.toLowerCase() === b.toLowerCase();
/** The comparison key of a written recipient: a 0x address lower-cased, anything else (a base58 key) exactly as written. */
const recipientKey = (recipient: string) => recipient.startsWith('0x') ? recipient.toLowerCase() : recipient;
/** The first recipient a batch names twice (as the person wrote it), or null: a duplicate is refused, never merged. */
function duplicateRecipient(sends: readonly RobinhoodTransferInput[]): string | null {
  const seen = new Set<string>();
  for (const send of sends) {
    const key = send.network === BATCH_PAYMENT_SOLANA_NETWORK ? send.recipient : send.recipient.toLowerCase();
    if (seen.has(key)) return send.recipient;
    seen.add(key);
  }
  return null;
}
/** The payments the newest turn of the open request that writes any states, in the person's order (an earlier turn's clauses never mix in). */
function newestWrittenPayments(state: CopilotConversation): readonly WrittenPayment[] {
  for (const entry of [...state.segment].reverse()) { const written = writtenPayments(entry); if (written.length) return written; }
  return [];
}
/**
 * Chat review C1: the payments the newest paying turn of the open request writes, each amount with more than one exact reading ("1.000": 1 or 1000)
 * settled only by the person's own answer to FloFi's question about it: a later reply that is just one of its readings, taken in order, one answer
 * per ambiguous payment. `unsettled` is the first payment still read more than one way (FloFi asks about it, never choosing a reading), or null.
 */
function settledPayments(state: CopilotConversation): { readonly written: readonly WrittenPayment[]; readonly unsettled: WrittenPayment | null; readonly stray: boolean } {
  let at = state.segment.length - 1;
  while (at >= 0 && !writtenPayments(state.segment[at]!).length) at -= 1;
  if (at < 0) return { written: [], unsettled: null, stray: false };
  // Final security review: every 0x address the paying turn writes must be a paired payment's recipient. An address outside any
  // "<amount> <asset> to <address>" clause ("25 USDC to 0xA, 0xB and 50 USDC to 0xC") is never left out silently: FloFi asks.
  // KAN-20: the same for every base58 Solana address, compared exactly (letter case is part of the key).
  const recipients = new Set(writtenPayments(state.segment[at]!).map(clause => recipientKey(clause.recipient)));
  const stray = [...state.segment[at]!.matchAll(/(?<![0-9A-Za-z])0x[0-9a-fA-F]{40}(?![0-9a-fA-F])/g)].some(match => !recipients.has(match[0].toLowerCase()))
    || [...state.segment[at]!.matchAll(/(?<![A-Za-z0-9])[1-9A-HJ-NP-Za-km-z]{32,44}(?![A-Za-z0-9])/g)].some(match => !recipients.has(match[0]));
  const answers = state.segment.slice(at + 1).map(bareAmount);
  let next = 0, unsettled: WrittenPayment | null = null;
  const written = writtenPayments(state.segment[at]!).map(clause => {
    if (clause.readings.length <= 1 || unsettled) return clause;
    const found = answers.findIndex((answer, index) => index >= next && answer !== null && clause.readings.includes(answer));
    if (found < 0) { unsettled = clause; return clause; }
    next = found + 1;
    return { ...clause, readings: [answers[found]!] };
  });
  return { written, unsettled, stray };
}
/**
 * Chat review H2: the model's sends are exactly the payments the person paired in their own words: as many sends as written clauses, and send i is
 * clause i (the same amount, the same asset, the same address in any case). Each clause is used once; nothing is matched by value alone.
 * Chat review C1: the clause's amount must have exactly one reading, and it must be the send's amount; a reading FloFi would choose never pairs.
 */
function paymentsPaired(sends: readonly RobinhoodTransferInput[], written: readonly WrittenPayment[], chain: string): boolean {
  return sends.length === written.length && sends.every((send, index) => isWritten(send, written[index]!, chain));
}
function isWritten(send: RobinhoodTransferInput, clause: WrittenPayment, chain: string): boolean {
  let symbol = clause.asset;
  try { symbol = authoringAssetSymbol(chain, clause.asset); } catch { /* compared as written */ }
  return clause.readings.length === 1 && clause.readings[0] === canonicalDecimal(send.amount) && symbol.toUpperCase() === send.asset.toUpperCase()
    && sameRecipient(chain, clause.recipient, send.recipient);
}
/**
 * BUILD-FLOFI-AI-ORCHESTRATION-001: an agent states who gets what in closed fields, so nobody has to write "<amount> <token> to <address>" for each payment ("10 to 0xA and 5 to 0xB", "10 each to 0xA and
 * 0xB", in any language): the proposal lists every one. Its sends are still refused where the person's own words say otherwise: a payment they wrote whole that is not among them, unless a later message
 * writes another amount, or an address of the newest message that nothing asked for uses.
 */
function paymentsContradicted(sends: readonly RobinhoodTransferInput[], actions: readonly CopilotAction[], written: readonly WrittenPayment[], chain: string, state: CopilotConversation, env: CopilotEnvironment): boolean {
  const at = state.segment.findLastIndex(entry => writtenPayments(entry).length > 0), revised = state.segment.slice(at + 1).some(writesAmount);
  return !revised && written.some(clause => !sends.some(send => isWritten(send, clause, chain))) || addressLeftOut(actions, state, env);
}
/** The person's messages of this conversation, the newest last, with each contact they name as the address it is saved with: whom a payment is for is one key, however they said it. */
const payeesSaid = (state: CopilotConversation, recipients: readonly SavedRecipient[]): readonly string[] => { const known = new Map(recipients.map(({ id, address }) => [id, address]));
  return state.transcript.flatMap(entry => entry.role !== 'user' ? [] : [recipients.length ? maskSavedRecipients(entry.text, recipients, known) : entry.text]); };
/** The addresses and the figures of a message, in its order, each figure with the word after it (the token, where it is one). */
const PAYMENT_PART = /(?<![0-9A-Za-z])(0x[0-9a-fA-F]{40}|[1-9A-HJ-NP-Za-km-z]{32,44})(?![0-9A-Za-z])|(?<![\p{L}\d.,])(\d(?:[\d.,]*\d)?)(?:[^\S\n]*(\p{L}[\p{L}\d]*))?/gu;
const paymentRow = (text: string): readonly WrittenPart[] => [...text.matchAll(PAYMENT_PART)].map(match => match[1] ? { of: recipientKey(match[1]) } : { readings: amountReadings(match[2]!), word: (match[3] ?? '').toUpperCase() });
/**
 * BUILD-FLOFI-AI-ORCHESTRATION-001: a send typed with the figure the message writes beside somebody else ("10 USDC to Ana and 20 to Mariana", with 20 for Ana), or with the token of it. It reads the order
 * of people and figures alone (`figureOfAnother`), so it is the same in every language, a total or an hour beside nobody changes nothing, and it says nothing of a corrected amount or of one a later message writes.
 */
function payeesCrossed(actions: readonly CopilotAction[], state: CopilotConversation, recipients: readonly SavedRecipient[]): boolean {
  const sends = actions.flatMap(action => action.type === 'TRANSFER' && action.recipient && action.amount !== null ? [{ of: recipientKey(action.recipient), value: canonicalDecimal(action.amount), word: (action.asset ?? '').toUpperCase() }] : []);
  if (!sends.length || new Set(sends.map(({ of }) => of)).size !== sends.length) return false;
  // An address that is nobody's here, a token's, stands between a figure and its person.
  const people = new Set([...sends.map(({ of }) => of), ...recipients.map(({ address }) => recipientKey(address))]), said = payeesSaid(state, recipients), rows = said.map(text => paymentRow(text).filter(part => part.of === undefined || people.has(part.of)));
  const at = rows.findLastIndex(row => sends.every(({ of }) => row.some(part => part.of === of)));
  // A later message that writes an amount, or says one of these in words, is the one they meant.
  return at >= 0 && !said.slice(at + 1).some(text => writesAmount(text) || spokenNumbers(text).some(({ value, one }) => !one && sends.some(send => send.value === value))) && figureOfAnother(rows[at]!, sends);
}
const paymentLine = (index: number, amount: string, asset: string, recipient: string) => `${index + 1}. ${amount} ${asset} → ${recipient}`;
const BATCH_PAYMENT_COPY = {
  EN: { pairs: (written: readonly string[]) => `Your message pairs: ${written.join('; ')}.`,
    crossed: 'The amount for each person is not the one in your message. How much does each one get?',
    sentence: (n: number, asset: string, network: string) => `batch payment of ${asset} to ${n} recipients on ${network}`,
    intro: (n: number, network: string) => `One Batch Payment on ${network} to ${n} recipients:`,
    atomic: 'It runs only as one atomic authorization of your wallet: every payment settles, or none does. Review every recipient before you authorize.',
    duplicate: (address: string) => `${address} appears more than once. A Batch Payment pays each recipient once and FloFi never merges or drops a payment: say the one amount for that recipient.`,
    unpaired: (written: readonly string[], read: readonly string[], example = 'send 25 USDC to 0x… and 50 USDC to 0x… on Base') => 'FloFi did not prepare these payments: the interpretation did not match each amount to its '
      + 'recipient exactly as your message pairs them, and FloFi never pairs an amount with a recipient by itself. '
      + `Your message pairs: ${written.length ? `${written.join('; ')}.` : 'no payment written as “<amount> <token> to <address>”.'} The interpretation read: ${read.join('; ')}. `
      + `Write each payment as “<amount> <token> to <address>”, for example “${example}”.`,
    solanaExample: 'send 0.01 SOL to <Solana address> and 0.02 SOL to <Solana address>' },
  PT: { pairs: (written: readonly string[]) => `Sua mensagem associa: ${written.join('; ')}.`,
    crossed: 'O valor de cada pessoa não é o da sua mensagem. Quanto vai para cada uma?',
    sentence: (n: number, asset: string, network: string) => `pagamento em lote de ${asset} para ${n} destinatários na ${network}`,
    intro: (n: number, network: string) => `Um Pagamento em lote na ${network} para ${n} destinatários:`,
    atomic: 'Ele só executa como uma autorização atômica da sua carteira: todos os pagamentos são liquidados, ou nenhum. Revise cada destinatário antes de autorizar.',
    duplicate: (address: string) => `${address} aparece mais de uma vez. Um Pagamento em lote paga cada destinatário uma vez e a FloFi nunca junta nem descarta um pagamento: diga o valor único desse destinatário.`,
    unpaired: (written: readonly string[], read: readonly string[], example = 'envie 25 USDC para 0x… e 50 USDC para 0x… na Base') => 'O FloFi não preparou estes pagamentos: a interpretação não associou cada valor ao seu '
      + 'destinatário exatamente como a sua mensagem os associa, e o FloFi nunca associa um valor a um destinatário por conta própria. '
      + `Sua mensagem associa: ${written.length ? `${written.join('; ')}.` : 'nenhum pagamento escrito como “<valor> <token> para <endereço>”.'} A interpretação leu: ${read.join('; ')}. `
      + `Escreva cada pagamento como “<valor> <token> para <endereço>”, por exemplo “${example}”.`,
    solanaExample: 'envie 0.01 SOL para <endereço Solana> e 0.02 SOL para <endereço Solana>' },
} as const;
/**
 * Chat review H2: FloFi's question when the sends are not exactly the payments the person paired (it lists both, and never chooses). KAN-20: a Solana
 * batch (`chain`), or a message whose written payments all name Solana addresses, gets the Solana example.
 */
function unpairedPayments(state: CopilotConversation, m: CopilotCopy, language: CopilotLanguage, written: readonly WrittenPayment[],
  read: readonly { readonly amount: string | null; readonly asset: string | null; readonly recipient: string | null }[], chain: string | null = null): Result {
  const copy = BATCH_PAYMENT_COPY[language];
  const solana = chain ? chain.startsWith('solana:') : written.length > 0 && written.every(clause => !clause.recipient.startsWith('0x'));
  return question(state, m, copy.unpaired(written.map((clause, index) => paymentLine(index, clause.written, clause.asset, clause.recipient)),
    read.map((send, index) => paymentLine(index, send.amount ?? '…', send.asset ?? '…', send.recipient ?? '…')), solana ? copy.solanaExample : undefined), [], null);
}
/**
 * Chat review C1: FloFi's amount-ambiguity question for a payment whose written amount has several exact readings: the payments as the message pairs
 * them (each amount exactly as written), then which reading is meant, offered as the answers. No batch is built until the person says it.
 */
function ambiguousPayment(state: CopilotConversation, m: CopilotCopy, language: CopilotLanguage, written: readonly WrittenPayment[], unsettled: WrittenPayment): Result {
  return question(state, m, [BATCH_PAYMENT_COPY[language].pairs(written.map((clause, index) => paymentLine(index, clause.written, clause.asset, clause.recipient))),
    intelligenceCopy(language).amountAmbiguous(unsettled.written, unsettled.readings)].join(' '), unsettled.readings, null);
}
/**
 * Chat review L1: what a Batch Payment proposal pays, line by line, and its all-or-nothing rule, for the confirmation the product chat shows before
 * Review (the same lines the Copilot's proposal text lists).
 */
export function batchPaymentConfirmation(input: BatchPaymentInput, language: CopilotLanguage): readonly string[] {
  return [...input.payments.map((payment, index) => paymentLine(index, payment.amount, input.asset, payment.recipient)), BATCH_PAYMENT_COPY[language].atomic];
}
/**
 * Chat review M3: a composition longer than a sequence of steps may be (`COPILOT_LIMITS.maxActions`) is read only as one Batch Payment: sends of one
 * written asset on one Batch Payment network, each to its own explicit recipient. Anything else is answered exactly as before Batch Payment existed.
 */
function batchShaped(actions: readonly CopilotAction[], named: ReturnType<typeof newestNamedBatch> = null): boolean {
  // R09–R12: a recipient the person named (masked for the model, so the send carries none) is resolved by FloFi from their own words.
  const written = named !== null && (named.payments.length === actions.length || named.clauses.length === actions.length);
  if (!actions.every(action => action.type === 'TRANSFER' && (action.recipient !== null || written))) return false;
  const sends = actions as readonly CopilotTransferAction[], network = sends[0]?.network ?? null, asset = sends[0]?.asset ?? null;
  // Chat review C5: sends that name no network yet reach the sequence authoring (which asks for the network) only in the public, mainnet-only product;
  // in any other scope they are not a Batch Payment shape, so the request is discarded exactly as before Batch Payment existed.
  if (network === null && activeNetworkScope() !== 'PUBLIC_MAINNET') return false;
  if (network !== null && (network === 'OTHER' || !(BATCH_PAYMENT_NETWORKS as readonly string[]).includes(networkOfCopilot(network).name))) return false;
  return sends.every(send => send.network === network && (send.asset === asset || sameWrittenAsset(send.asset, asset)));
}
/** The amount the planner is given while it resolves a drafted step's asset, network and protocol. It is discarded with the plan: never shown, stored or proposed. */
const DRAFT_PROBE_AMOUNT = '1';
/** The same for a pool's two amounts: two of them always differ, also from an amount the person gave. */
const DRAFT_PROBES: readonly string[] = ['1', '2', '3'];
/** A step a Canvas card holds exactly: one amount, and no choice (slippage, provider, another recipient) the card would not keep. */
const draftableAction = (action: CopilotAction): boolean => (action.type !== 'LIQUIDITY' || draftablePool(action)) && !('slippageBps' in action && action.slippageBps !== null)
  && !(action.type === 'BRIDGE' && (action.routing !== null || action.recipient !== null)) && !(action.type === 'TRANSFER' && action.recipient === null);
/** BUILD-FLOFI-PRODUCT-FIX-010 (P09): a new pool of two named tokens on a network of the token catalogs: the pool card holds its pair, both amounts, the fee tier and the range. */
const draftablePool = (action: Extract<CopilotAction, { type: 'LIQUIDITY' }>): boolean => action.deposits.length === 2 && (action.protocol === null || action.protocol === 'UNISWAP_V3') && !action.funding
  && action.network !== null && action.network !== 'OTHER' && networkOfCopilot(action.network).environment === 'MAINNET' && networkOfCopilot(action.network).catalog;
/** Whether a step still waits for an amount: none stated, or a pool deposit left for the person to set ('0' in a request to draft). */
const amountOpen = (action: CopilotAction): boolean => action.type === 'LIQUIDITY' ? action.deposits.some(deposit => Number(deposit.maxAmount) === 0) : action.amount === null;
/** The actions as the product names them in each language (the Canvas's own labels). */
const DRAFT_ACTION = { EN: { bridge: 'Bridge', swap: 'Swap', supply: 'Supply', borrow: 'Borrow', repay: 'Repay', withdraw: 'Withdraw', transfer: 'Send', pool: 'Add liquidity', and: 'and' },
  PT: { bridge: 'Transferir entre redes', swap: 'Trocar', supply: 'Depositar', borrow: 'Pedir emprestado', repay: 'Reembolsar', withdraw: 'Sacar', transfer: 'Enviar', pool: 'Adicionar liquidez', and: 'e' } } as const;
const draftCard = (card: CanvasSetupDraft, language: 'EN' | 'PT'): string => {
  const names: Readonly<Record<string, string>> = DRAFT_ACTION[language];
  if (card.action === 'bridge') { const networks = card.networks!; return `${names.bridge} ${bridgePairLabel(networks)} · ${networks.source} → ${networks.destination}`; }
  const selection = card.cryptoSelection!;
  if (card.action === 'pool') return `${names.pool} ${selection.from} ${names.and} ${selection.to} · ${selection.network}`;
  return `${names[selection.action] ?? selection.action} ${selection.to ? `${selection.from} → ${selection.to}` : selection.from} · ${selection.network}`;
};
const DRAFT_COPY = {
  EN: { intro: (n: number) => `Draft on the Canvas, ${n} ${n === 1 ? 'step' : 'steps'}:`,
    line: (step: number, card: CanvasSetupDraft, amount: string | null, earlier: number | null) => `${step}. ${draftCard(card, 'EN')}: ${amount !== null ? `${amount}, to confirm on its card`
      : earlier !== null ? `amount to set (it spends what step ${earlier} delivers)` : 'amount to set'}.`,
    fill: (open: number) => `Set the ${open === 1 ? 'missing amount' : `${open} missing amounts`} on the Canvas, in order, or tell me here.`,
    blocked: 'Simulation stays unavailable until every step has its amount.',
    offer: 'Or ask me to build the draft and set the amounts yourself on the Canvas.',
    notACard: (step: number) => `FloFi cannot lay out step ${step} as a draft card yet. Tell me its amount and FloFi adds it as a step.`,
    coinNetwork: (step: number, coin: string, network: string) => `Step ${step} is on ${network}: ${coin} is that network's own coin.` },
  PT: { intro: (n: number) => `Rascunho no Canvas, ${n} ${n === 1 ? 'passo' : 'passos'}:`,
    line: (step: number, card: CanvasSetupDraft, amount: string | null, earlier: number | null) => `${step}. ${draftCard(card, 'PT')}: ${amount !== null ? `${amount}, a confirmar no card`
      : earlier !== null ? `valor a definir (usa o que o passo ${earlier} entrega)` : 'valor a definir'}.`,
    fill: (open: number) => `Defina ${open === 1 ? 'o valor que falta' : `os ${open} valores que faltam`} no Canvas, em ordem, ou me diga aqui.`,
    blocked: 'A simulação fica indisponível até que todos os passos tenham valor.',
    offer: 'Ou peça para eu montar o rascunho e defina os valores você mesmo no Canvas.',
    notACard: (step: number) => `O FloFi ainda não consegue montar o passo ${step} como card de rascunho. Diga o valor dele e o FloFi adiciona como passo.`,
    coinNetwork: (step: number, coin: string, network: string) => `O passo ${step} é na ${network}: ${coin} é a moeda nativa dessa rede.` },
} as const;
/** BUILD-FLOFI-UFA-006 (P04): the open request with no limit left in it: its amounts as they were said, and the fees on top. */
function limitDraft(intent: CopilotIntentV2, extras: Extras, state: CopilotConversation, env: CopilotEnvironment): Draft {
  const apart = <T extends AgentStep>(step: T): T => { const { feesIncluded: _included, ...rest } = step; void _included; return rest as T; }, { typed } = extras, label = SOURCE_COPY[intent.language].feesOnTop;
  const open: Extras = { ...extras, ...typed ? { typed: { ...typed, ...typed.steps ? { steps: typed.steps.map(apart) } : {}, ...typed.change ? { change: apart(typed.change) } : {}, ...typed.goal ? { goal: apart(typed.goal) } : {} } } : {} };
  return { intent, expected: ['target'], validated: validatedDraftFields(intent, segmentText(state)), options: [{ label, fill: { kind: 'EXTRAS', extras: open } }], amountFill: false, snapshot: snapshotOf(env), extras };
}
/** Nobody could work out what fits in the limit the person gave, fees included. The whole amount with the fees on top would take more than they allowed, so it is theirs to choose, and nothing is proposed until then. */
export function limitAsked(result: AgentTurnResult, env: CopilotEnvironment): AgentTurnResult {
  const { next, reply: { limitDraft: draft, command } } = result, copy = SOURCE_COPY[next.language];
  if (!draft) return result;
  const state = { ...next, recipientOffer: null, referents: next.referents.filter(item => item.command !== command), transcript: next.transcript.slice(0, -1) };
  return { ...result, ...sealed(question(state, copilotCopy(next.language), copy.limitUnknown, [copy.feesOnTop], draft), env) };
}
/** BUILD-FLOFI-UFA-005: a limit of one step of several is not worked out. BUILD-FLOFI-UFA-006: so it is asked about. */
function authorSequence(...given: Parameters<typeof authoredSequence>): Result {
  const made = authoredSequence(...given), [intent, , , state, env, , extras = {}] = given;
  if (made.reply.kind !== 'PROPOSAL') return made;
  const routeProfile = stepTyped(extras, 0).routeProfile;
  return { ...made, reply: { ...made.reply, ...routeProfile ? { routeProfile } : {},
    ...extras.typed?.steps?.some(step => step.feesIncluded) ? { feesIncluded: true as const, limitDraft: limitDraft(intent, extras, state, env) } : {} } };
}
function authoredSequence(intent: CopilotIntentV2, plan: Extract<GoalPlan, { kind: 'PLAN' }> | null, sequenceActions: readonly CopilotAction[], state: CopilotConversation,
  env: CopilotEnvironment, notesIn: readonly string[], extras: Extras = {}, named: readonly string[] | null = null, exactSplit = false,
  wholeRequest: readonly (CopilotNetwork | null)[] | null = null): Result {
  const language = intent.language, m = copilotCopy(language), c = intelligenceCopy(language);
  if (extras.typed?.steps?.some(step => step.feesIncluded) && !notesIn.includes(SOURCE_COPY[language].feesApart)) notesIn = [...notesIn, SOURCE_COPY[language].feesApart];
  // BUILD-FLOFI-UNIFIED-COPILOT-001: a saved recipient named for a plan fills its send or bridge destination exactly as for a single step (or asks,
  // or refuses a wrong ecosystem); it never silently falls back to the owner's wallet. Saved names never ground a network or token.
  const recipients = env.recipients ?? [], masked = (text: string) => recipients.length ? maskSavedRecipients(text, recipients) : text;
  // R09–R12: a Batch Payment written with names arrives with every recipient already resolved from the person's words (`named`: those addresses).
  const agent = extras.typed !== undefined;
  const saved = named ? { actions: sequenceActions, addresses: named, notes: [] as readonly string[], id: null }
    : agent ? typedRecipients(sequenceActions, state, env, language, intent, extras) : savedRecipientFor(sequenceActions, state, env, language, intent, extras, segmentText(state), new Set(), masked(segmentText(state)));
  if ('result' in saved) return saved.result;
  const actions = saved.actions, notes = [...notesIn, ...agent && extras.noted ? [extras.noted] : [], ...saved.notes, ...extras.market ? marketExecutionNotes(extras.market.tokens, extras.market.kept, language, sequenceActions.every(action => action.type === 'SWAP')) : []];
  const final = [...actions].reverse().find(action => action.type === 'TRANSFER' || action.type === 'BRIDGE');
  if (saved.id && final && final.recipient === null)
    return refused(state, m, ASSIST_COPY[language].recipientNotUsed(recipients.find(recipient => recipient.id === saved.id)?.label ?? ''));
  // BUILD-FLOFI-AI-ORCHESTRATION-001: several steps are grounded as one is (`author`): a value of an earlier turn stands, and an address nobody wrote does not.
  const known = agent ? knownTokenFields(actions, new Set(extras.market?.carried ?? []), state, env) : null;
  if (agent && !known) return refused(state, m, m.tokenAddressNotWritten);
  const unused = agent && !plan && !extras.market ? requestAssetLeftOut(actions, masked(state.segment.at(-1) ?? '')) : null;
  if (unused) return question(state, m, m.tokenNotFound(unused.used[0] ?? unused.written), [...new Set([unused.written, ...unused.used])].slice(0, COPILOT_LIMITS.maxOptions), null);
  // Each step is read with the others: what one of them uses was not left out by another.
  const instead = agent && !plan && !extras.market ? writtenInstead(actions, masked(state.segment.at(-1) ?? ''), conversationWords(state, env), { lexicon: lexiconOf(state, env), plan: planText(env), before: JSON.stringify(state.draft?.intent ?? null), beside: env.beside ?? '' }) : null;
  if (instead) return question(state, m, instead.kind === 'ASSET' ? m.tokenNotFound(instead.typed) : m.realFundsWhichNetwork(instead.typed), [instead.written, instead.typed], null);
  const grounding: Grounding = { text: masked(segmentText(state)), carried: new Set(), policy: { language, networkDefaults: false, catalog: true, ...env.agentRollout ? { agentRollout: env.agentRollout } : {} },
    latest: masked(state.segment.at(-1) ?? ''), solana: { price: env.verified?.orcaPrice?.price ?? null, swap: null }, explicitAssets: false,
    ...saved.addresses.length ? { saved: saved.addresses } : {}, ...agent ? { addressText: conversationWords(state, env), offered: shownBefore(state), percents: percentsUsed(extras.typed, actions, env), ...newestAmounts(state, env) } : {},
    // BUILD-P1: a liquidity step of a sequence reads its pool exactly as a single position does.
    ...env.verified?.pools?.length ? { pools: env.verified.pools } : {}, ...env.poolReads ? { poolReads: true } : {}, now: env.now ?? Date.now(),
    ...lendingGrounding(env, actions, undefined) };
  // BUILD-FLOFI-PRODUCT-FIX-004 (P04): on an agent turn a network named for one step ("bridge it to Base") does not contradict the network a step's
  // own native coin establishes (SOL: Solana). `wholeRequest`: the networks of the request these steps are the complete part of (a draft's head).
  const requestNetworks = wholeRequest ?? (env.agent ? actions.flatMap(action => action.type === 'BRIDGE' ? [action.sourceNetwork, action.destinationNetwork] : 'network' in action ? [action.network] : []) : null);
  // P04: the person asked for the steps to be laid out now, amounts to be set by them. Only steps a Canvas card holds exactly; anything else is asked.
  const drafting = !plan && !named && !exactSplit && env.agent === true && env.canvasDrafts === true && activeNetworkScope() === 'PUBLIC_MAINNET' && (intent.kind === 'ACTION' || intent.kind === 'COMPOSITION')
    && intent.draft === true && actions.every(draftableAction);
  const drafts: CanvasSetupDraft[] = [], draftLines: string[] = [];
  let previous: Command | undefined;
  /** The steps whose own amount is not known: the command of each holds FloFi's probe, which is nobody's figure. */
  const probed = new Set<number>();
  let workflow = env.workflow;
  const steps: Command[] = [], sentences: string[] = [], stepNotes: string[] = [];
  // BUILD-FLOFI-AGENTIC-HARNESS-002 (P01): the parts the person gave each token of one total are their own figures. One that is not the part they wrote is asked about, with the one that is.
  const parts = agent && !plan ? percentSplit(actions, masked(state.segment.at(-1) ?? '')) : null, off = parts?.findIndex((part, at) => { const typed = (actions[at] as { readonly amount: string | null }).amount; return typed !== null && canonicalDecimal(typed) !== canonicalDecimal(part); }) ?? -1;
  if (parts && off >= 0) { const typed = (actions[off] as { readonly amount: string }).amount; return question(state, m, m.amountDiffers([parts[off]!], typed), [parts[off]!, typed], null); }
  if (parts && actions.every(action => 'amount' in action && action.amount !== null)) extras = { ...extras, computed: actions.map((_, at) => at) };
  /** The command each step became, by its place: a step laid out as a card has none. */
  const made: (Command | undefined)[] = [];
  /** Each of them alone, as its runtime and the quote service take it. */
  const placed: (Workflow | undefined)[] = [];
  /** The earlier step of this request whose delivery this one spends: the nearest one, unless a step between them spends the same token, which leaves less than what arrived. */
  const producerOf = (action: CopilotAction, index: number): number | null => {
    const spends = (step: CopilotAction) => (step.type === 'LIQUIDITY' ? step.deposits.map(deposit => deposit.asset) : [inputAssetOf(step)]).some(asset => sameWrittenAsset(asset, inputAssetOf(action)));
    for (let at = index - 1; at >= 0; at -= 1) { if (deliveryFor(action, actions[at], made[at])) return at; if (spends(actions[at]!)) return null; }
    return null;
  };
  // BUILD-FLOFI-BETA-CRITICAL-RECOVERY-001: a step the user described as spending what the earlier step of the same request delivers.
  const bound = new Map<number, boolean>(), from = new Map<number, number>(), borrowFunded = new Set<number>();
  for (const [index, requested] of actions.entries()) {
    const answeredCap = !plan && (extras.capFunded?.includes(index) ?? false);
    if (index > 0) made[index - 1] = previous;
    const typedHere = agent && !plan ? stepTyped(extras, index) : {}, ofWallet = typedHere.share !== undefined && typedHere.ofStep !== true;
    // "The rest" of a delivery another step already spent from is no share of the wallet, and what is left of it is not known: the amount is asked.
    if (typedHere.share && 'amount' in requested && requested.amount === null && producerOf(requested, index) === null && actions.slice(0, index).some((step, at) => deliveryFor(requested, step, made[at]))) {
      const { share: _share, ofStep: _of, ...others } = typedHere; void _share; void _of;
      extras = { ...extras, typed: { ...extras.typed, steps: actions.map((_, at) => at === index ? others : stepTyped(extras, at)) } };
    }
    const source = producerOf(requested, index) ?? index - 1, binding = plan ? null : bindDependentStep(requested, actions[source], made[source], answeredCap, agent ? stepTyped(extras, index).share : undefined, ofWallet);
    if (answeredCap && !binding) return refused(state, m, c.dependentUnfunded(index + 1, index));
    const action = binding?.action ?? requested;
    if (binding) { bound.set(index, binding.copiedCap); from.set(index, source); }
    if (binding?.lendingFunded) borrowFunded.add(index);
    // A funded step's cap is the user's own amount (or the cap they stated): FloFi's provenance, grounded in the same words.
    const carried: CarriedField[] = exactSplit || plan && plan.steps[index]!.fundedBy !== null || binding?.copiedCap ? ['amount'] : [];
    // CG-005: each step's market token (exact mint) and Solana side are FloFi's own provenance.
    if (extras.market) carried.push(...extras.market.carried);
    if (extras.computed?.includes(index)) carried.push('amount');
    if (known) carried.push(...[...known].filter(field => assetValuesOf(action).some(([name, value]) => name === field && typeof value === 'string' && RAW_TOKEN_IDENTITY.test(value))));
    if (binding?.inherited) carried.push(action.type === 'BRIDGE' ? 'sourceNetwork' : 'network');
    // BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: a planned Kamino Lend / Jupiter Lend supply is on Solana because the protocol the person named is (FloFi's
    // provenance), and so is the move there that funds it.
    const lendingStep = plan?.steps.find(step => step.lendingProtocol);
    if (plan?.steps[index]?.lendingProtocol) carried.push('network');
    else if (lendingStep && plan?.steps[index]?.action === 'bridge' && plan.steps[index]!.destinationNetwork === lendingStep.network) carried.push('destinationNetwork');
    const choice = lendingChoiceOf(extras, index, grounding.latest ?? '');
    const lendingSteps = steps.flatMap(step => step.type === 'ADD_CRYPTO_ACTION' && (step.input.selection.protocol === 'kamino-lend' || step.input.selection.protocol === 'jupiter-lend')
      && step.input.selection.market ? [{ action: step.input.selection.action as SolanaLendingAction, marketId: step.input.selection.market, position: step.input.position ?? null }] : []);
    // P04: the network this step's own identity establishes without the person naming it for this step: the one network where its coin is native,
    // or the network where the earlier step of the same request delivers the asset this step spends.
    const coin = !requestNetworks || plan ? null : [inputAssetOf(action), action.type === 'SWAP' ? action.outputAsset : null].find(asset => nativeAssetNetwork(asset) !== null) ?? null;
    const home = !requestNetworks || plan ? null : nativeAssetNetwork(coin) ?? deliveryFor(action, actions[source], made[source])?.network ?? null;
    // BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: the lending choices the person already made stay with the request; a new lending question names its step.
    const kept = (outcome: { readonly kind: string; readonly lendingChoices?: unknown }): Extras => ({ ...extras.typed ? { typed: extras.typed } : {}, ...extras.computed ? { computed: extras.computed } : {}, ...extras.lending ? { lending: extras.lending } : {},
      ...extras.capFunded ? { capFunded: extras.capFunded } : {}, ...extras.noted ? { noted: extras.noted } : {}, ...extras.draftNow ? { draftNow: extras.draftNow } : {},
      ...outcome.kind === 'CLARIFICATION' && outcome.lendingChoices ? { lendingStep: index } : {}, ...extras.market ? { market: extras.market } : {} });
    const stepGrounding: Grounding = { ...grounding, carried: agent ? new TrustedFields(carried) : new Set(carried), ...agent ? { settled: new Set(carried), typed: stepTyped(extras, index) } : {}, ...requestNetworks ? { requestNetworks } : {}, ...home ? { assetNetwork: home } : {}, ...choice ? { lendingChoice: choice } : {}, ...lendingSteps.length ? { lendingSteps } : {} };
    // P04: a cap copied from a step whose own amount is not known is not an amount.
    const own: string | null = requested.type === 'LIQUIDITY' ? amountOpen(requested) ? null : '' : binding?.copiedCap && !probed.has(source) ? (action as { amount: string | null }).amount : requested.amount;
    // A share of a balance, or what an earlier step delivers, is a figure the surface can read: it is asked for before a card is left without one.
    const open = own === null && action.type !== 'LIQUIDITY' && stepTyped(extras, index).worth === undefined, readable = drafting && env.sourceReads === true && !extras.draftNow && drafts.length === 0 && open
      && (binding ? !ofWallet && !binding.copiedCap && placed[source] !== undefined : shareAsked(action, state, extras, index) !== null);
    if (drafting && !readable && (drafts.length > 0 || own === null)) {
      // The step's asset, network and protocol are resolved by the same planner as any step. An amount stays on the card only when it passes the
      // planner's own grounding (the person wrote it); a number the model typed without their words is dropped and the card's amount is left to set.
      // `DRAFT_PROBE_AMOUNT` only lets the planner resolve the rest and never leaves this block: the card's amount is theirs or "none yet".
      // A card's network stays the owner's to change (P04-B): the agent's reading of it is kept on the card unless the person's words contradict the request.
      const cardGrounding: Grounding = { ...stepGrounding, draftCard: true };
      // P09 (BUILD-FLOFI-PRODUCT-FIX-010): a pool has two amounts. Each is read on its own by the planner's grounding, beside a probe for the other; the two probes differ, so each of the
      // command's amounts is known for the deposit it came from whatever order the pool puts its tokens in.
      if (action.type === 'LIQUIDITY') {
        const { deposits } = action, read = (mine: readonly number[]) => {
          const values = deposits.map((deposit, at) => mine.includes(at) ? deposit.maxAmount : null), taken = values.map(value => value === null ? null : canonicalDecimal(value)), probes = DRAFT_PROBES.filter(probe => !taken.includes(probe)), figures = values.map(value => value ?? probes.shift()!);
          const open = deposits.flatMap((deposit, at) => mine.includes(at) ? [] : [`deposit:${deposit.asset}` as CarriedField]);
          return { figures, planned: planCopilotActions([{ ...action, deposits: deposits.map((deposit, at) => ({ ...deposit, maxAmount: figures[at]! })) }], false,
            { ...cardGrounding, carried: agent ? new TrustedFields([...carried, ...open]) : new Set<CarriedField>([...carried, ...open]), ...agent ? { settled: new Set<CarriedField>([...carried, ...open]) } : {} }, env.wallet) };
        };
        const mine = [0, 1].filter(at => Number(deposits[at]!.maxAmount) > 0 && read([at]).planned.kind === 'PLAN'), { figures, planned } = read(mine);
        if (planned.kind !== 'PLAN') return stopped(planned, intent, state, env, m, kept(planned));
        const outcome = proposalFromPlan(planned.plan, { workflow, context: env.context, wallet: env.wallet }, language);
        if (outcome.kind !== 'PROPOSAL') return stopped(outcome, intent, state, env, m, kept(outcome));
        const first = outcome.command.type === 'ADD_CRYPTO_ACTION' && Number(outcome.command.input.amount) === Number(figures[1]) ? 1 : 0, amountAt = (at: number) => mine.includes(at) ? canonicalDecimal(deposits[at]!.maxAmount) : '0';
        const card = setupDraftOfCommand(outcome.command, amountAt(first), amountAt(1 - first)), pair = card?.cryptoSelection;
        if (!card || !pair) return refused(state, m, DRAFT_COPY[language].notACard(index + 1));
        const said = [[amountAt(first), pair.from], [amountAt(1 - first), pair.to]].filter(([amount]) => amount !== '0').map(([amount, symbol]) => `${amount} ${symbol}`).join(` ${DRAFT_ACTION[language].and} `);
        drafts.push(card); draftLines.push(DRAFT_COPY[language].line(steps.length + drafts.length, card, said || null, null));
        previous = outcome.command; if (mine.length < 2) probed.add(index);
        continue;
      }
      const probe = () => planCopilotActions([{ ...action, amount: DRAFT_PROBE_AMOUNT } as CopilotAction], false, { ...cardGrounding, carried: agent ? new TrustedFields([...carried, 'amount']) : new Set<CarriedField>([...carried, 'amount']), ...agent ? { settled: new Set<CarriedField>([...carried, 'amount']) } : {} }, env.wallet);
      const stated: ReturnType<typeof planCopilotActions> | null = own === null ? null : planCopilotActions([{ ...action, amount: own } as CopilotAction], false, cardGrounding, env.wallet);
      const amount: string | null = stated?.kind === 'PLAN' ? own : null;
      const shaped = stated?.kind === 'PLAN' ? stated : stated && !(stated.kind === 'CLARIFICATION' && stated.missing.includes('amount')) ? stated : probe();
      if (shaped.kind !== 'PLAN') return stopped(shaped, intent, state, env, m, kept(shaped));
      const outcome = proposalFromPlan(shaped.plan, { workflow, context: env.context, wallet: env.wallet }, language);
      if (outcome.kind !== 'PROPOSAL') return stopped(outcome, intent, state, env, m, kept(outcome));
      const card = setupDraftOfCommand(outcome.command, amount ?? '0');
      if (!card) return refused(state, m, DRAFT_COPY[language].notACard(index + 1));
      drafts.push(card); draftLines.push(DRAFT_COPY[language].line(steps.length + drafts.length, card, amount, binding ? source + 1 : null));
      previous = outcome.command; if (amount === null) probed.add(index);
      continue;
    }
    const planned = planCopilotActions([action], false, stepGrounding, env.wallet);
    if (planned.kind === 'CLARIFICATION' && binding && !binding.copiedCap && planned.missing.includes('amount')) {
      // The delivered amount is only known after the earlier step settles: the user states the most this step may spend (never guessed).
      const asset = inputAssetOf(action) ?? '';
      // P04: on an agent turn the person may also have the steps laid out now and set this amount on the Canvas.
      const offer = env.agent && env.canvasDrafts && activeNetworkScope() === 'PUBLIC_MAINNET' && actions.every(draftableAction) ? ` ${DRAFT_COPY[language].offer}` : '';
      const produced = extras.quoting && !ofWallet && stepTyped(extras, index).worth === undefined ? placed[source] : undefined, delivered = produced && stepAssets(produced.nodes[0]! as Parameters<typeof stepAssets>[0]);
      const holder = (chain: string) => chain.startsWith('solana:') ? env.verified?.solanaOwner ?? null : env.wallet?.toLowerCase() ?? null;
      const owner = produced ? holder(produced.nodes[0]!.chainId) : null, destination = delivered?.output ? holder(delivered.output.chainId) : null;
      const stepQuote: StepQuote | null = produced && delivered?.output && owner && destination ? { step: index, workflow: produced, owner, destination, decimals: delivered.output.decimals } : null;
      return question(state, m, `${c.dependentCap(index + 1, source + 1, displayAsset(asset))}${offer}`, [], { intent, expected: ['amount'], validated: validatedDraftFields(intent, segmentText(state)),
        options: [], amountFill: true, snapshot: snapshotOf(env), extras: { ...extras, capStep: index } }, [], stepQuote ? { stepQuote } : {});
    }
    const keptHere = kept(planned);
    if (planned.kind !== 'PLAN') return stopped(planned, intent, state, env, m, keptHere, [], index);
    if (env.agent && planned.plan.derived) state = withDerived(state, env, planned.plan.derived);
    const outcome = proposalFromPlan(planned.plan, { workflow, context: env.context, wallet: env.wallet }, language);
    if (outcome.kind !== 'PROPOSAL') return stopped(outcome, intent, state, env, m, keptHere);
    if (!SEQUENCE_STEP_COMMANDS.includes(outcome.command.type)) return refused(state, m, m.compositionUnsupported);
    const next = editorReducer({ workflow, error: null }, outcome.command, env.context);
    if (next.error) return failed(state, m, copilotRejection(next.error.split(':')[0]!.trim(), language).message);
    // P04: a network FloFi took from the coin itself, not from the person's words, is said (never a silent choice).
    const coinHome = nativeAssetNetwork(coin);
    if (coin && coinHome && inputNetworkOf(action) === coinHome && !mentionedNetworks(grounding.text).includes(coinHome as (ReturnType<typeof mentionedNetworks>)[number]))
      stepNotes.push(DRAFT_COPY[language].coinNetwork(index + 1, coin.trim().toUpperCase(), COPILOT_NETWORK_LABEL[coinHome as keyof typeof COPILOT_NETWORK_LABEL]));
    if (agent && !plan) stepNotes.push(...readingNotes(action, stepGrounding, saved.addresses, language));
    steps.push(outcome.command); sentences.push(outcome.sentence); stepNotes.push(...outcome.notes); workflow = next.workflow; previous = outcome.command;
    const node = workflow.nodes.at(-1); if (node) placed[index] = stepProjection(workflow, node);
    if (binding && stepTyped(extras, index).share && stepTyped(extras, index).share!.kind !== 'ALL') stepNotes.push(STEP_COPY[language].part(index + 1, shareText(stepTyped(extras, index).share!, language), source + 1));
  }
  if (extras.capFunded?.some(index => extras.computed?.includes(index))) stepNotes.push(STEP_COPY[language].indicative);
  if (drafts.length) {
    // The steps that are complete go through the ordinary proposal (every check of a sequence applies to them); the rest are the Canvas cards.
    const head = steps.length === 1 ? propose(state, env, steps[0]!, sentences[0]!, '', [...notes, ...stepNotes], m.subject.request)
      : steps.length > 1 ? authorSequence({ version: intent.version, language, kind: 'COMPOSITION', actions: sequenceActions.slice(0, steps.length) }, null, sequenceActions.slice(0, steps.length),
        state, env, notesIn, extras, null, false, requestNetworks) : null;
    if (head && head.reply.kind !== 'PROPOSAL') return head.reply.kind === 'CLARIFICATION' ? refused(state, m, head.reply.text) : head;
    const copy = DRAFT_COPY[language], open = drafts.flatMap(card => card.action === 'pool' ? [card.input.maxUsdc, card.input.maxWeth] : [card.amount]).filter(amount => amount === '0').length;
    const text = [copy.intro(steps.length + drafts.length), ...sentences.map((sentence, index) => c.goalStep(index + 1, sentence)), ...draftLines, copy.fill(open), copy.blocked].join(' ');
    // The conversation's own record names the drafted steps too, so a later turn knows the cards exist.
    if (head) return { next: { ...head.next, transcript: bounded([...head.next.transcript, { role: 'assistant', text: COPILOT_TRANSCRIPT.proposed + draftLines.join(' ') }]) },
      reply: { ...head.reply, text, drafts } };
    return terminal(state, reply('ANSWER', text, { drafts }), COPILOT_TRANSCRIPT.proposed + draftLines.join(' '));
  }
  // BUILD-FLOFI-BATCH-PAYMENT-AND-MCP-HARDENING-001: several sends of one asset on one mainnet (KAN-20: EVM or Solana), each to its own explicit recipient, are ONE Batch
  // Payment (every recipient and amount exactly as planned and grounded above, in the person's order), never separate transfer cards.
  const batch = !plan && !bound.size ? batchPaymentOf(steps, env.workflow.revision) : null;
  // Said without a name or an address, so the model hears it and corrects its call.
  const crossed = agent && !plan && !named && payeesCrossed(actions, state, recipients) ? question(state, m, BATCH_PAYMENT_COPY[language].crossed, [], null) : null;
  if (crossed && !batch) return crossed;
  if (batch) {
    // Chat review H2: each send must be a payment the person paired in their own words (amount, asset and recipient together, in their order);
    // otherwise FloFi lists both readings and asks, never choosing which amount goes to which recipient.
    // Chat review C1: a written amount with several readings ("1.000") is asked about first; a send never pairs with a reading FloFi chose.
    // R09–R12: a batch written with names was paired, clause by clause, before its recipients were resolved (`namedBatchAuthoring`).
    // The agent typed whose each send is: the list on the proposal names every one of them.
    if (!named && !extras.typed?.steps?.some(step => step.recipientRef || step.recipientId)) {
      const { written, unsettled, stray } = settledPayments(state);
      if (unsettled) return ambiguousPayment(state, m, language, written, unsettled);
      if (agent ? paymentsContradicted(batch.sends, actions, written, batch.chain, state, env) : stray || !paymentsPaired(batch.sends, written, batch.chain)) return unpairedPayments(state, m, language, written, batch.sends, batch.chain);
    }
    if (crossed) return crossed;
    const duplicate = duplicateRecipient(batch.sends);
    if (duplicate) return refused(state, m, BATCH_PAYMENT_COPY[language].duplicate(duplicate));
    if (batch.refusal) return failedWith(state, m, copilotRejection(batch.refusal, language).message, batch.refusal);
    const next = editorReducer({ workflow: env.workflow, error: null }, batch.command, env.context);
    if (next.error) return failed(state, m, copilotRejection(next.error.split(':')[0]!.trim(), language).message);
    const input = batch.command.input;
    const lines = named || saved.addresses.length ? [...batchPaymentLines(input, language, recipients), BATCH_PAYMENT_COPY[language].atomic] : batchPaymentConfirmation(input, language);
    return propose(state, env, batch.command, BATCH_PAYMENT_COPY[language].sentence(input.payments.length, input.asset, input.network),
      [BATCH_PAYMENT_COPY[language].intro(input.payments.length, input.network), ...lines].join(' '), [...notes, ...stepNotes], m.subject.request);
  }
  // Chat review M3: more sends than a sequence may hold are only ever one Batch Payment. When they are not one, the request is answered exactly as
  // before Batch Payment existed (`finishTurn` gives the interpretation's "too many steps" reply for this code).
  if (!plan && actions.length > COPILOT_LIMITS.maxActions) return failedWith(state, m, failureText(TOO_MANY_ACTIONS, language), TOO_MANY_ACTIONS);
  const taken = steps.map((_, index) => agent && !plan && bound.has(index) && (bound.get(index) || extras.capFunded?.includes(index) && extras.computed?.includes(index)) ? shareOfDelivery(stepTyped(extras, index)) : null);
  const command = { type: 'ADD_SEQUENCE', steps, source: 'CHAT', baseRevision: env.workflow.revision, ...taken.some(part => part !== null) ? { shares: taken } : {} } as Command;
  // The existing sequence runtime must take every step on its own, funded exactly as planned; otherwise this is not executable and FloFi says so.
  const sequence = workflowSequence(workflow, candidate => lintWorkflow(candidate, env.context));
  const added = sequence?.steps.slice(-steps.length) ?? [];
  const offset = (sequence?.steps.length ?? 0) - steps.length;
  if (!sequence || added.length !== steps.length || plan?.steps.some((step, index) => step.fundedBy !== null && added[index]!.fundedBy !== step.fundedBy + offset)) {
    return refused(state, m, m.compositionUnsupported);
  }
  // BUILD-FLOFI-BETA-CRITICAL-RECOVERY-001 (chat review H1): a step FloFi read as spending the earlier step's delivery must be funded by it in the
  // runtime too (same chain, token and decimals, delivered to the owner). Otherwise it would spend the wallet's own balance while the notes said
  // the opposite (a bridge to another recipient, ETH vs WETH, another destination token): FloFi says so and asks for an explicit amount instead.
  for (const index of bound.keys()) {
    const source = from.get(index)!;
    if (added[index]?.fundedBy !== offset + source) return refused(state, m, c.dependentUnfunded(index + 1, source + 1));
  }
  // BUILD AAVE-V3-EXPANSION-001: a step funded by a conversion of another asset whose cap repeats the earlier step's number ("swap 100 USDC to WETH
  // then supply it", read as 100 WETH) is a copied number, not the user's cap: FloFi says so instead of proposing it.
  for (const [index, step] of added.entries()) {
    const producer = step.fundedBy === null ? null : sequence.steps[step.fundedBy];
    if (!plan && !bound.get(index) && !extras.capFunded?.includes(index) && producer?.input && step.input && producer.input.address !== step.input.address &&
        formatAssetAmount(step.input.amount, step.input.decimals) === formatAssetAmount(producer.input.amount, producer.input.decimals)) {
      const label = (asset: { chainId: string; address: string | null }) => resolveNetworkAsset(asset.chainId, asset.address ? { address: asset.address } : { symbol: 'ETH' })?.symbol
        ?? lendingProfileOfReserve(asset.chainId, asset.address)?.symbol ?? '';
      return refused(state, m, c.capCopied(offset + index + 1, formatAssetAmount(step.input.amount, step.input.decimals), label(step.input), label(producer.input)));
    }
  }
  // BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: a step funded by a Kamino Lend / Jupiter Lend borrow is capped by the amount borrowed (said as such).
  const copied = [...bound.entries()].filter(([index, cap]) => cap && !borrowFunded.has(index));
  if (bound.size) notes.push(c.goalReasons.FUNDED_BY_PREVIOUS_STEP, ...copied.length ? [c.goalReasons.CAP_IS_YOUR_AMOUNT] : [],
    ...borrowFunded.size ? [lendingCopy(language, 'Its cap is the amount you borrow: a borrow delivers exactly that amount to your wallet.')] : []);
  const listed = sentences.map((sentence, index) => c.goalStep(index + 1, sentence));
  return propose(state, env, command, sentences.join(' then '), [c.goalIntro(steps.length), ...listed, c.sequenceInterpreted].join(' '), [...notes, ...stepNotes], m.subject.request);
}

// ── BUILD-FLOFI-PRODUCT-RELIABILITY-REVENUE-001 (R09–R12, P1 §6): Batch Payment with saved recipients ──────────────────────────────────────
/** Closed codes of FloFi's own Batch Payment questions (content-free turn metrics; the address question is answered by a bare address). */
const BATCH_ADDRESS_CODE = 'BATCH_PAYMENT_RECIPIENT_ADDRESS', BATCH_CHOOSE_CODE = 'BATCH_PAYMENT_RECIPIENT_CHOOSE', BATCH_READING_CODE = 'BATCH_PAYMENT_AMOUNT_READING';
const batchAskCode = (ask: BatchAsk) => ask.kind === 'CHOOSE' ? BATCH_CHOOSE_CODE : ask.kind === 'READING' ? BATCH_READING_CODE : BATCH_ADDRESS_CODE;
/**
 * The payments the newest paying turn of the open request writes with at least one name, or null: a newer turn written only with addresses keeps the
 * address pairing above, and an answer to FloFi's own question (a picked name, an address) never replaces the turn that wrote the payments.
 */
function newestNamedBatch(state: CopilotConversation, recipients: readonly SavedRecipient[]): ReturnType<typeof namedBatchWritten> {
  for (const entry of [...state.segment].reverse()) {
    const named = namedBatchWritten(entry, recipients);
    if (named) return named;
    if (writtenPayments(entry).length) return null;
  }
  return null;
}
/** A Batch Payment refusal in the person's words (an invalid address is the short sentence the card uses too). */
function batchRefusal(reason: BatchRefusal, language: CopilotLanguage, network: string): string {
  const c = BATCH_CHAT_COPY[language], a = ASSIST_COPY[language];
  switch (reason.code) {
    case 'NOT_FOUND': return c.notFound(reason.phrase);
    case 'ALREADY_IN': return c.alreadyIn(reason.name);
    case 'ASSET': return c.asset(reason.asset);
    // BTC-NATIVE-001: a saved Bitcoin address is never a Batch Payment recipient (whatever the network): it points to Buy Bitcoin instead.
    case 'WRONG_ECOSYSTEM': return reason.ecosystem === 'BITCOIN' ? a.recipientBitcoin(reason.label)
      : a.recipientWrongEcosystem(reason.label, SAVED_RECIPIENT_ECOSYSTEM_NAME[reason.ecosystem], network, false);
    case 'SELF': return c.self;
    case 'STALE': return a.recipientStale;
    case 'AUTHORING': return /RECIPIENT_INVALID$/.test(reason.error) ? c.invalidAddress : copilotRejection(reason.error, language).message;
  }
}
/** FloFi's question for a Batch Payment written with names: which saved recipient, the address of a name that is not saved, or an amount's reading. */
function namedBatchQuestion(state: CopilotConversation, m: CopilotCopy, language: CopilotLanguage, intent: CopilotIntentV2, env: CopilotEnvironment, extras: Extras,
  ask: BatchAsk): Result {
  const answers = extras.batch ?? {}, answered = (next: BatchAnswers): DraftFill => ({ kind: 'EXTRAS', extras: { ...extras, batch: next } });
  const draft = (options: Draft['options'], expected: DraftField, kept: Extras = extras): Draft => ({ intent, expected: [expected], options, amountFill: false, snapshot: snapshotOf(env), extras: kept });
  const code = { code: batchAskCode(ask) };
  if (ask.kind === 'CHOOSE') {
    const labels = ask.candidates.map(recipient => recipient.label);
    const asked = question(state, m, ASSIST_COPY[language].recipientChoose(labels), labels, draft(ask.candidates.map(recipient => ({ label: recipient.label,
      fill: answered({ ...answers, picks: { ...answers.picks, [ask.key]: recipient.id } }) })), 'recipient'), [], code);
    return { ...asked, reply: { ...asked.reply, verbatimOptions: true } };
  }
  if (ask.kind === 'READING') return question(state, m, intelligenceCopy(language).amountAmbiguous(ask.written, ask.readings), ask.readings,
    draft(ask.readings.map(reading => ({ label: reading, fill: answered({ ...answers, readings: { ...answers.readings, [ask.key]: reading } }) })), 'amount'), [], code);
  return question(state, m, BATCH_CHAT_COPY[language].askAddress(ask.phrase), [], draft([], 'recipient', { ...extras, batchAsked: ask.key }), [], code);
}
/** A bare address in answer to FloFi's address question fills that recipient; something shaped like an address that is not one is asked again. */
function batchAddressAnswer(state: CopilotConversation, draft: Draft, text: string, env: CopilotEnvironment, m: CopilotCopy): TurnStart | null {
  const key = draft.code === BATCH_ADDRESS_CODE ? draft.extras?.batchAsked : undefined;
  if (!key || !draft.extras) return null;
  const typed = bareAddress(text);
  if (!typed) return /^(?:0x|[1-9A-HJ-NP-Za-km-z]{20,}$)/i.test(text.trim())
    ? { kind: 'LOCAL', ...question(withUser(state, text), m, BATCH_CHAT_COPY[draft.intent.language].invalidAddress, [], draft, [], { code: BATCH_ADDRESS_CODE }) } : null;
  const { batchAsked: _asked, ...extras } = draft.extras, answers = extras.batch ?? {};
  void _asked;
  const result = resolveIntent(draft.intent, withUser(state, text), env, null, { ...extras, batch: { ...answers, addresses: { ...answers.addresses, [key]: typed } } });
  return { kind: 'LOCAL', ...withLearning(tallied(result, env), env, ['CLARIFICATION_ANSWERED']) };
}
/**
 * R09–R12: sends the person wrote with names are ONE Batch Payment. Each amount is read exactly ("1.000" is asked about), each send must be the payment
 * the person paired in their own words (amount and asset, in their order: one send per recipient, or one per clause when a clause names several), and
 * each recipient is resolved here from those words: an explicit address, or a saved name by the exact rules of `saved-recipients.ts` (several matches
 * ask which; no match asks for a valid address; a saved address of the other ecosystem than a network the person named is refused). A recipient the
 * interpretation wrote for a name is never used (it never saw the name). Null when the request does not write such payments (read as before).
 */
function namedBatchAuthoring(intent: CopilotIntentV2, actions: readonly CopilotAction[], state: CopilotConversation, env: CopilotEnvironment, extras: Extras): Result | null {
  // Saved recipients live in the web app's signed-in session only: chat channels and MCP keep their own recipient rules.
  if ((env.surface ?? 'WEB') !== 'WEB' || extras.target || !actions.length || !actions.every(action => action.type === 'TRANSFER')) return null;
  // BUILD-FLOFI-AI-ORCHESTRATION-001: an agent's sends that each state an address the person wrote are paid as typed. What follows one in the sentence is no payee by its place in it ("to 0x… and tell me the
  // fee", "to 0x…, not to Ana"). Another address that nothing uses is said on the proposal (`typedRecipients`).
  if (extras.typed && actions.every(action => action.type === 'TRANSFER' && action.recipient !== null && groundedAddress(segmentText(state), action.recipient)))
    return null;
  const recipients = env.recipients ?? [], written = newestNamedBatch(state, recipients);
  const each = eachPayment(state.segment.at(-1) ?? '', recipients);
  if (!written && each && env.agent && !state.draft && batchTargets(env).length) {
    const edited = batchEditResult(state, state.segment.at(-1)!, env, intent.language, { op: 'EACH', phrase: '', ...each }, {}, true);
    if (edited?.kind === 'LOCAL') return { reply: edited.reply, next: edited.next };
  }
  if (!written) return null;
  const language = intent.language, m = copilotCopy(language), answers = extras.batch ?? {}, { clauses, payments } = written;
  const sends = actions as readonly CopilotTransferAction[], network = sends[0]!.network;
  const chain = network && network !== 'OTHER' ? networkOfCopilot(network).chain : null;
  // What the interpretation read is listed, but an address it wrote that the person never typed is never repeated back.
  const unpaired = () => unpairedPayments(state, m, language, payments.map((payment): WrittenPayment => ({ written: payment.written, readings: clauses[payment.clause]!.readings,
    asset: payment.asset ?? '…', recipient: cleanPhrase(payment.phrase) })), sends.map(send => ({ ...send,
    recipient: send.recipient && groundedAddress(segmentText(state), send.recipient) ? send.recipient : null })), chain);
  const words = maskSavedRecipients(segmentText(state), recipients);
  const distribution = batchDistribution(words);
  const askDistribution = () => question(state, m, BATCH_CHAT_COPY[language].distribution, [], null);
  const amounts: string[] = [];
  for (const [index, original] of clauses.entries()) {
    const clause = each ?? original;
    const reading = amountReading(`amount:${index}`, clause.written, clause.readings, answers);
    if (!reading) return unpaired();
    if ('ask' in reading) return namedBatchQuestion(state, m, language, intent, env, extras, reading.ask);
    amounts.push(reading.amount);
  }
  if (distribution !== 'EACH') {
    const share = sends[0]?.amount;
    if (clauses.length !== 1 || !share || !each && distribution !== 'SPLIT'
      || each && canonicalDecimal(share) !== amounts[0]
      || !exactShare(clauses[0]!.readings.length === 1 ? clauses[0]!.readings[0]! : amounts[0]!, share, payments.length)) return askDistribution();
    // "Split R$ 500 between Ana and Bruno": reais, and no amount of USDC.
    if (sends[0]?.asset && writtenAsOtherMoney(segmentText(state), clauses[0]!.readings[0] ?? amounts[0]!, sends[0].asset, network)) return question(state, m, m.stillNeeds(m.subject.transfer, [m.field.amount]), [], null);
    amounts[0] = canonicalDecimal(share);
  }
  const perPayment = sends.length === payments.length, perClause = !perPayment && sends.length === clauses.length;
  const sendOf = (payment: NamedPayment, index: number) => perPayment ? sends[index] : perClause ? sends[payment.clause] : undefined;
  const paired = (perPayment || perClause) && sends.every(send => send.network === network) && payments.every((payment, index) => {
    const send = sendOf(payment, index), typed = writtenRecipient(payment.phrase, recipients);
    if (!send || send.amount === null || canonicalDecimal(send.amount) !== amounts[payment.clause]) return false;
    if (each?.asset && !sameWrittenAsset(each.asset, send.asset)) return false;
    if (payment.asset && !sameWrittenAsset(payment.asset, send.asset)) return false;
    return send.recipient === null || (typed.kind === 'ADDRESS' && recipientKey(typed.address) === recipientKey(send.recipient));
  });
  if (!paired) return unpaired();
  // The ecosystem is enforced against a network the person named (never one only the interpretation guessed: that one is asked for instead).
  const masked = recipients.length ? maskSavedRecipients(segmentText(state), recipients) : segmentText(state);
  const ecosystem = network && network !== 'OTHER' && mentionedNetworks(masked).includes(network) ? networkOfCopilot(network).family === 'solana' ? 'SOLANA' as const : 'EVM' as const : null;
  const filled: CopilotAction[] = [], addresses: string[] = [];
  for (const [index, payment] of payments.entries()) {
    const resolved = resolveBatchRecipient(payment.phrase, recipients, answers, ecosystem);
    if (resolved.kind === 'ASK') return namedBatchQuestion(state, m, language, intent, env, extras, resolved.ask);
    if (resolved.kind === 'REFUSE') return refused(state, m, batchRefusal(resolved.reason, language, network && network !== 'OTHER' ? COPILOT_NETWORK_LABEL[network] : ''));
    const original = matchSavedRecipients(payment.phrase, state.recipientMasks ?? []);
    if (original.kind === 'ONE' && !answers.picks?.[recipientLabelKey(cleanPhrase(payment.phrase))]
      && (original.recipient.address !== resolved.address || !recipients.some(live => live.id === original.recipient.id && live.address === resolved.address)))
      return refused(state, m, ASSIST_COPY[language].recipientStale);
    if (addresses.some(address => recipientKey(address) === recipientKey(resolved.address))) return refused(state, m, BATCH_PAYMENT_COPY[language].duplicate(resolved.label ?? resolved.address));
    filled.push({ ...sendOf(payment, index)!, amount: amounts[payment.clause]!, recipient: resolved.address });
    addresses.push(resolved.address);
  }
  return authorSequence(intent, null, filled, state, env, [], extras, addresses, distribution !== 'EACH');
}
/** The Batch Payment(s) an edit may apply to: the visible Batch Payment proposal, else every Batch Payment step of the workflow. */
type BatchTarget = { readonly nodeId: string | null; readonly input: BatchPaymentInput };
function batchTargets(env: CopilotEnvironment): BatchTarget[] {
  const pending = env.pending?.command;
  if (pending && (pending.type === 'ADD_BATCH_PAYMENT' || pending.type === 'SET_BATCH_PAYMENT')) {
    const view = batchViewOf(pending.input);
    return view ? [{ nodeId: pending.type === 'SET_BATCH_PAYMENT' ? pending.nodeId : null, input: { network: view.network, asset: view.asset, payments: view.payments } }] : [];
  }
  return workflowSteps(env.workflow, env.context).flatMap(step => step.detail.type === 'BATCH_PAYMENT' ? [{ nodeId: step.nodeId, input: step.detail.input }] : []);
}
function batchEditTurn(state: CopilotConversation, text: string, env: CopilotEnvironment, language: CopilotLanguage): TurnStart | null {
  if ((env.surface ?? 'WEB') !== 'WEB') return null;
  const edit = readBatchEdit(text, env.recipients ?? []);
  return edit ? batchEditResult(state, text, env, language, edit, {}) : null;
}
/**
 * An edit of the Batch Payment on its own card: one SET_BATCH_PAYMENT (or a revised Batch Payment proposal), every recipient resolved locally and the
 * whole list re-authored. Null when the words name none of a Batch Payment's recipients (they are read as before).
 */
function batchEditResult(state: CopilotConversation, text: string, env: CopilotEnvironment, language: CopilotLanguage, edit: BatchEdit, answers: BatchAnswers, recorded = false): TurnStart | null {
  const recipients = env.recipients ?? [], m = copilotCopy(language), c = BATCH_CHAT_COPY[language];
  const applicable = batchTargets(env).flatMap(target => { const outcome = applyBatchEdit(edit, target.input, recipients, answers); return outcome ? [{ target, outcome }] : []; });
  if (!applicable.length) return null;
  const base: CopilotConversation = { ...recorded ? state : withUser(state, text), language };
  const chosen = applicable.length === 1 ? applicable[0] : applicable.find(item => item.target.nodeId !== null && item.target.nodeId === state.referents[0]?.step.nodeId);
  if (!chosen) return { kind: 'LOCAL', ...refused(base, m, c.several) };
  const { target, outcome } = chosen;
  // A network the person names must be this payment's own (the words of a saved name never name one).
  const own = networkIdentity(target.input.network)?.copilot ?? null;
  const protectedWords = maskSavedRecipients(text, recipients);
  if (edit.op === 'ADD' && edit.clauses.some(clause => clause.phrases.length > 1) && batchDistribution(protectedWords) !== 'EACH')
    return { kind: 'LOCAL', ...question(base, m, c.distribution, [], null) };
  if (mentionedNetworks(protectedWords).some(network => network !== own))
    return { kind: 'LOCAL', ...refused(base, m, c.network(target.input.network)) };
  if (outcome.kind === 'REFUSE') return { kind: 'LOCAL', ...refused(base, m, batchRefusal(outcome.reason, language, target.input.network)) };
  if (outcome.kind === 'ASK') {
    const ask = outcome.ask, options = ask.kind === 'CHOOSE' ? ask.candidates.map(recipient => recipient.label) : ask.kind === 'READING' ? [...ask.readings] : [];
    const words = ask.kind === 'CHOOSE' ? ASSIST_COPY[language].recipientChoose(options) : ask.kind === 'READING' ? intelligenceCopy(language).amountAmbiguous(ask.written, ask.readings)
      : c.askAddress(ask.phrase);
    const asked = question(base, m, words, options, null, [], { code: batchAskCode(ask) });
    return { kind: 'LOCAL', reply: { ...asked.reply, ...ask.kind === 'CHOOSE' ? { verbatimOptions: true as const } : {} },
      next: asked.reply.kind === 'CLARIFICATION' ? { ...asked.next, batchHold: { edit, answers, ask, snapshot: snapshotOf(env) } } : asked.next };
  }
  return { kind: 'LOCAL', ...batchProposal(base, env, language, target, outcome.input) };
}
/** The Batch Payment with its new list, as a change of its own card (or a new version of the proposal). */
function batchProposal(state: CopilotConversation, env: CopilotEnvironment, language: CopilotLanguage, target: BatchTarget, input: BatchPaymentInput, notes: readonly string[] = []): Result {
  const m = copilotCopy(language), recipients = env.recipients ?? [], after = batchViewOf(input);
  if (!after) return failed(state, m, copilotRejection('BATCH_PAYMENT_FIELDS_INVALID', language).message);
  const command: Command = target.nodeId ? { type: 'SET_BATCH_PAYMENT', nodeId: target.nodeId, input, source: 'CHAT', baseRevision: env.workflow.revision }
    : { type: 'ADD_BATCH_PAYMENT', input, source: 'CHAT', baseRevision: env.workflow.revision };
  const view = batchChangeView(batchViewOf(target.input), after, recipients, language);
  return propose(state, env, command, BATCH_PAYMENT_COPY[language].sentence(after.payments.length, after.asset, after.network),
    [view.text, ...view.lines, view.atomic].join(' '), notes, m.subject.request);
}
/** The person's answer to FloFi's open Batch Payment edit question, or null when the message is not one. */
function batchHoldAnswer(ask: BatchAsk, answers: BatchAnswers, text: string): BatchAnswers | null {
  if (ask.kind === 'CHOOSE') {
    const chosen = ask.candidates.find(recipient => recipientLabelKey(recipient.label) === recipientLabelKey(text));
    return chosen ? { ...answers, picks: { ...answers.picks, [ask.key]: chosen.id } } : null;
  }
  if (ask.kind === 'ADDRESS') { const typed = bareAddress(text); return typed ? { ...answers, addresses: { ...answers.addresses, [ask.key]: typed } } : null; }
  const reading = bareAmount(text);
  return reading && ask.readings.includes(reading) ? { ...answers, readings: { ...answers.readings, [ask.key]: reading } } : null;
}
function batchHoldTurn(state: CopilotConversation, text: string, env: CopilotEnvironment, language: CopilotLanguage): TurnStart | null {
  const hold = state.batchHold!, m = copilotCopy(language), answers = batchHoldAnswer(hold.ask, hold.answers, text);
  if (!answers) {
    // Something shaped like an address that is not a valid one keeps FloFi's address question open.
    if (hold.ask.kind !== 'ADDRESS' || !/^(?:0x|[1-9A-HJ-NP-Za-km-z]{20,}$)/i.test(text.trim())) return null;
    const asked = question({ ...withUser(state, text), language }, m, BATCH_CHAT_COPY[language].invalidAddress, [], null, [], { code: BATCH_ADDRESS_CODE });
    return { kind: 'LOCAL', reply: asked.reply, next: asked.reply.kind === 'CLARIFICATION' ? { ...asked.next, batchHold: hold } : asked.next };
  }
  const open = { ...state, batchHold: null };
  if (contextChange(hold.snapshot, snapshotOf(env))) return { kind: 'LOCAL', ...failedWith(closeSegment(open), m, m.draftStale, 'COPILOT_CONTEXT_CHANGED') };
  return batchEditResult(open, text, env, language, hold.edit, answers) ?? { kind: 'LOCAL', ...failedWith(closeSegment(open), m, m.draftStale, 'COPILOT_CONTEXT_CHANGED') };
}

// ── PR B: the swap behind "these tokens", and FloFi-registered positions ─────────────────────────────────────────────
type SwapFound = { readonly ok: true; readonly source: SwapSource } | { readonly ok: false; readonly result: Result };
/**
 * "With these tokens": the Solana Devnet swap whose actual output funds the position — the visible swap proposal (authored again together with the
 * position) or a swap step that does not fund a position yet. The step the user saw last wins; otherwise one candidate, or Flofi's buttons.
 */
function swapSourceFor(intent: CopilotIntentV2, state: CopilotConversation, env: CopilotEnvironment, extras: Extras): SwapFound {
  const m = copilotCopy(intent.language);
  const pending = env.pending?.command.type === 'ADD_SOLANA_SWAP' && env.pending.command.input.network === 'Solana Devnet' ? env.pending.command.input : null;
  if (pending) return { ok: true, source: { kind: 'NEW', input: pending } };
  const funded = new Set(env.workflow.nodes.flatMap(node => { const source = solanaLiquidityDetails(node)?.source; return source ? [source.nodeId] : []; }));
  const swaps = workflowSteps(env.workflow, env.context).flatMap(step => step.detail.type === 'SOLANA_SWAP' && step.detail.input.network === 'Solana Devnet' ? [step] : []);
  const open = swaps.filter(step => !funded.has(step.nodeId)).map(step => ({ step, source: { kind: 'STEP' as const, nodeId: step.nodeId,
    input: (step.detail as Extract<WorkflowStep['detail'], { type: 'SOLANA_SWAP' }>).input } }));
  const last = state.referents[0], recent = last && open.find(item => item.step.nodeId === last.step.nodeId && JSON.stringify(item.step.detail) === JSON.stringify(last.step.detail));
  if (recent) return { ok: true, source: recent.source };
  if (open.length === 1) return { ok: true, source: open[0]!.source };
  if (!open.length) return { ok: false, result: refused(state, m, swaps.length ? m.swapAlreadyLinked : m.noSwapForTokens) };
  const options = open.slice(0, COPILOT_LIMITS.maxOptions).map(item => ({ label: m.stepOption(item.step.index, stepSummary(item.step, intent.language)),
    fill: { kind: 'EXTRAS' as const, extras: { ...extras, swap: item.source } } }));
  return { ok: false, result: question(state, m, m.whichSwap, options.map(option => option.label), { intent, options, amountFill: false, snapshot: snapshotOf(env), extras }) };
}

const ORCA = ORCA_WHIRLPOOLS_DEVNET_LIQUIDITY;
/** A position's principal at the verified current tick, rounded up and bounded at both ends of that tick, within the Devnet token maxima. */
function positionPrincipal(position: CopilotPosition, tick: number): { readonly maxSol: string; readonly maxDevUsdc: string } {
  const liquidity = BigInt(position.liquidity ?? '0');
  const at = (t: number) => orcaLiquidityAmounts({ tickCurrentIndex: t, sqrtPrice: orcaSqrtPriceAtTick(t) }, position.tickLower!, position.tickUpper!, liquidity, true);
  const [low, high] = [at(tick), at(tick + 1)];
  const bound = (a: bigint, b: bigint, max: string) => { const value = a > b ? a : b; return value > BigInt(max) ? BigInt(max) : value; };
  let sol = bound(low.amount0, high.amount0, ORCA.token0.maximumAmount);
  const usdc = bound(low.amount1, high.amount1, ORCA.token1.maximumAmount);
  if (sol === 0n && usdc === 0n) sol = 1n;
  return { maxSol: formatTokenAmount(sol.toString(), ORCA.token0.decimals), maxDevUsdc: formatTokenAmount(usdc.toString(), ORCA.token1.decimals) };
}
// ── BUILD-FLOFI-LIQUIDITY-LIFECYCLE-001: the owner's verified liquidity positions ────────────────────────────────────────────────────────────
type PositionIntent = Extract<CopilotIntentV2, { kind: 'POSITION' }>;
/** FloFi's own questions about a position: a short answer under them is read locally (`positionTurn`), never by the model. */
const POSITION_WHICH = 'COPILOT_POSITION_WHICH', POSITION_PORTION = 'COPILOT_POSITION_PORTION';
/**
 * "Show my pools", "collect my fees on Base", "remove 50% of my liquidity", "close my Orca position": one per-position workflow action the owner
 * asks for, prepared for Review (FloFi never chooses, rebalances or acts on a position by itself). The connected wallets' verified positions
 * decide; engineering certification keeps its Solana Devnet path for FloFi-registered Devnet positions (a request naming Solana Devnet, or a
 * surface that read only Devnet facts). A chat channel has no verified wallet: it is refused there with the way to do it.
 */
function resolvePosition(intent: PositionIntent, state: CopilotConversation, env: CopilotEnvironment, extras: Extras): Result {
  const m = copilotCopy(intent.language);
  if ((env.surface ?? 'WEB') !== 'WEB') return refused(state, m, m.lifecycle.channel);
  const devnet = intent.network === 'SOLANA_DEVNET' || !env.verified?.liquidity;
  if (activeNetworkScope() === 'ENGINEERING' && devnet && (intent.operation === 'DECREASE' || intent.operation === 'EXIT' || intent.operation === 'CLOSE'))
    return resolveDevnetPosition({ ...intent, operation: intent.operation === 'DECREASE' ? 'DECREASE' : 'EXIT' }, state, env, extras);
  return resolveLiquidityPosition(intent, state, env, extras);
}
/** An Aave Withdraw whose asset and amount are the user's own words, with no percentage: never a liquidity-position removal. */
function tokenAmountWithdrawal(action: CopilotAction, text: string): boolean {
  return action.type === 'WITHDRAW' && action.asset !== null && action.amount !== null && assetNamed(text, action.asset) && groundedAmount(text, action.amount)
    && statedPercent(text) === null;
}
/** An Aave Withdraw the interpreter read from words about the user's liquidity ("retira metade da minha liquidez"): that request as a position request. */
function positionIntentOf(intent: Extract<CopilotIntentV2, { kind: 'ACTION' }>, text: string): PositionIntent {
  const network = 'network' in intent.action ? intent.action.network : null;
  const all = /(?<![\p{L}])(?:all|everything|tudo|toda|inteira|completamente|totalmente)(?![\p{L}])/iu.test(text);
  return { version: '2', language: intent.language, kind: 'POSITION', operation: all ? 'EXIT' : 'DECREASE', protocol: null, network,
    percent: all ? null : statedPercent(text) ?? (halfNamed(text) ? '50' : null) };
}
/** The filters a request may narrow positions by — only those in the user's own words (a model's protocol, network, pair or ordinal is a hint). */
function positionFilters(intent: PositionIntent, text: string, agent = false) {
  // BUILD-FLOFI-AI-ORCHESTRATION-001: an agent's filters are the person's ("that one" is the position it was told about). They choose among verified positions, and
  // several that fit are still asked about.
  if (agent) { const on = intent.network !== null && intent.network !== 'OTHER' ? networkOfCopilot(intent.network) : null;
    return { protocol: intent.protocol, chain: on?.chain ?? null, networkName: on?.name ?? null, assets: [...intent.select?.assets ?? []], ordinal: intent.select?.ordinal ?? null }; }
  const protocol = intent.protocol === 'UNISWAP_V3' && /uniswap/i.test(text) ? 'UNISWAP_V3' as const : intent.protocol === 'ORCA' && /(?<![A-Za-z])orca(?![A-Za-z])/i.test(text) ? 'ORCA' as const
    : intent.protocol === 'METEORA' && /(?<![A-Za-z])meteora(?![A-Za-z])/i.test(text) ? 'METEORA' as const : null;
  const network = intent.network !== null && intent.network !== 'OTHER' && copilotNetworksMentioned(text).includes(intent.network) ? networkOfCopilot(intent.network) : null;
  const assets = (intent.select?.assets ?? []).filter(asset => assetNamed(text, asset));
  const ordinal = intent.select?.ordinal && ordinalNamed(text, intent.select.ordinal) ? intent.select.ordinal : null;
  return { protocol, chain: network?.chain ?? null, networkName: network?.name ?? null, assets, ordinal };
}
/** A read answer about positions: it ends the request, or (under FloFi's open question) leaves that question open and recalls it. */
function positionAnswer(state: CopilotConversation, language: CopilotLanguage, value: CopilotReply): Result {
  const summary = 'Flofi answered from the user\'s verified liquidity positions.';
  if (state.draft) return { reply: withDraftReminder(value, state, language), next: { ...state, segment: state.segment.slice(0, -1),
    transcript: bounded([...state.transcript, { role: 'assistant', text: summary }]) } };
  return terminal(state, value, summary);
}
/** Why FloFi cannot prepare `operation` for a position (its manageability first, then what the position holds). */
const positionRefusal = (view: LiquidityPositionView, operation: LiquidityPositionOperation): PositionRefusal => !view.manageable.ok ? view.manageable.reason
  : operation === 'COLLECT' ? 'NOTHING_TO_COLLECT' : operation === 'DECREASE' && view.status === 'EMPTY' ? 'NO_LIQUIDITY' : 'OPERATION_UNAVAILABLE';
/** The canonical (English) sentence of a prepared position operation: identity, pair and network only (FloFi's verified values). */
function positionSentence(view: LiquidityPositionView, operation: LiquidityPositionOperation, partBps: number | null, close: boolean): string {
  const what = `${protocolName(view.ref.protocol)} position ${shortPositionId(view.ref)} ${pairName(view)} on ${view.ref.network}`;
  return operation === 'COLLECT' ? `collect the fees and owed tokens of ${what}` : operation === 'DECREASE' ? `remove ${partBps! / 100}% of the liquidity of ${what}`
    : `remove all liquidity from ${what}${close ? isSolanaPositionProtocol(view.ref.protocol) ? ' and close it' : ' and burn its NFT' : ''}`;
}
function resolveLiquidityPosition(intent: PositionIntent, state: CopilotConversation, env: CopilotEnvironment, extras: Extras): Result {
  const language = intent.language, m = copilotCopy(language), p = m.lifecycle, text = segmentText(state), latest = state.segment.at(-1) ?? '';
  const named = intent.network !== null && intent.network !== 'OTHER' ? networkOfCopilot(intent.network) : null;
  // A test network is never offered in the public product; engineering certification reaches its Devnet path above.
  if (named?.environment === 'TESTNET') return refused(state, m, activeNetworkScope() === 'PUBLIC_MAINNET' ? testNetworkMessage([named]) : p.networkUnsupported(positionNetworksText(language)));
  if (intent.network === 'OTHER') return refused(state, m, p.networkUnsupported(positionNetworksText(language)));
  // Another network than the one their message names would be another position. A coin of the pair that goes by its network's name is no network.
  const written = extras.typed && !extras.position && intent.network ? copilotNetworksMentioned(latest).filter(network => !COINS_OF[network]?.some(coin => intent.select?.assets?.some(asset => asset.toUpperCase() === coin))) : [];
  if (intent.network && written.length && !(written as readonly string[]).includes(intent.network)) {
    const test = activeNetworkScope() === 'PUBLIC_MAINNET' ? written.map(networkOfCopilot).filter(({ environment }) => environment === 'TESTNET') : [];
    if (test.length) return refused(state, m, testNetworkMessage(test));
    const options = [...written, intent.network].map(network => ({ label: COPILOT_NETWORK_LABEL[network], fill: { kind: 'ACTION' as const, patch: { network } } }));
    return question(state, m, m.realFundsWhichNetwork(COPILOT_NETWORK_LABEL[intent.network]), options.map(option => option.label), { intent, options, amountFill: false, snapshot: snapshotOf(env), extras, expected: ['network'] });
  }
  const filter = positionFilters(intent, text, extras.typed !== undefined), facts = env.verified?.liquidity;
  const family = isSolanaPositionProtocol(filter.protocol) || filter.chain?.startsWith('solana:') ? 'solana' as const
    : filter.protocol === 'UNISWAP_V3' || filter.chain?.startsWith('eip155:') ? 'eip155' as const : null;
  // Facts the surface could not read (or a wallet it may not read) are said as such: never "you have no positions".
  if (!facts) return env.wallet || env.verified?.solanaOwner ? failedWith(state, m, p.unavailable, 'COPILOT_POSITIONS_UNAVAILABLE') : refused(state, m, p.walletRequired(family));
  const wallets = facts.wallets.filter(wallet => family === null || wallet.namespace === family);
  if (!wallets.length) return refused(state, m, p.walletRequired(family));
  const readable = wallets.filter(wallet => wallet.status === 'COMPLETE' || wallet.status === 'PARTIAL');
  if (!readable.length) return wallets.every(wallet => wallet.status === 'UNVERIFIED') ? refused(state, m, p.unverified) : failedWith(state, m, p.unavailable, 'COPILOT_POSITIONS_UNAVAILABLE');
  const notes = [...wallets.length !== readable.length || readable.some(wallet => wallet.status === 'PARTIAL') ? [p.partial] : [],
    // Positions read from MOCKED test data (a loopback harness) are said to be test data, as the Dashboard labels them; never presented as a public read.
    ...readable.some(wallet => wallet.mocked) ? [p.mockedNote] : []];
  const owners = new Set(readable.map(wallet => wallet.namespace === 'eip155' ? wallet.address.toLowerCase() : wallet.address));
  const all = facts.positions.filter(view => owners.has(view.ref.owner));
  const candidates = all.filter(view => (!filter.protocol || view.ref.protocol === filter.protocol) && (!filter.chain || view.ref.chain === filter.chain) && pairMatches(view, filter.assets));
  const filters = [filter.protocol ? protocolName(filter.protocol) : null, filter.networkName, filter.assets.length ? filter.assets.join('/') : null].filter(Boolean).join(', ') || null;
  const reason = (manageable: LiquidityPositionView['manageable']) => p.reason[manageable.ok ? 'OPERATION_UNAVAILABLE' : manageable.reason];
  // An operation is offered only where one of these positions takes it.
  const readingNote = (shown: readonly LiquidityPositionView[]) => !shown.length || shown.some(view => view.operations.length) ? p.readOnly : p.readOnlyAlone;

  // Reads: FloFi's own answer from the verified facts (no PnL, APY or estimate; an unread amount is "unavailable").
  if (intent.operation === 'LIST') {
    if (!candidates.length) return positionAnswer(state, language, reply('ANSWER', p.listNone(filters), { notes }));
    const range = rangeFilterNamed(latest);
    const matched = range === null ? candidates : candidates.filter(view => view.status === 'OPEN' && (range === 'IN' ? view.rangeState === 'IN_RANGE'
      : view.rangeState === 'BELOW_RANGE' || view.rangeState === 'ABOVE_RANGE'));
    const shown = matched.slice(0, POSITION_FACT_LIMITS.maxListed);
    return positionAnswer(state, language, reply('ANSWER', p.list(matched.length, candidates.length, range), { notes: [...shown.map(view => positionLine(view, language)),
      ...matched.length > shown.length ? [p.listMore(matched.length - shown.length)] : [], ...shown.length ? [p.listRounded] : [], ...notes, readingNote(shown)] }));
  }
  if (intent.operation === 'INSPECT') {
    if (!candidates.length) return positionAnswer(state, language, reply('ANSWER', p.listNone(filters), { notes }));
    const pinned = extras.position ? candidates.find(view => positionKey(view) === extras.position) : undefined;
    const picked = pinned ?? (filter.ordinal ? pick(candidates, filter.ordinal) : undefined);
    if (filter.ordinal && !picked) return positionAnswer(state, language, reply('ANSWER', p.noOrdinal(candidates.length), { notes: candidates.map(view => positionLine(view, language)) }));
    const shown = picked ? [picked] : candidates.slice(0, POSITION_FACT_LIMITS.maxInspected);
    return positionAnswer(state, language, reply('ANSWER', shown.length === 1 ? p.inspectOne(describePosition(shown[0]!, language)) : p.inspectMany(candidates.length, shown.length),
      { notes: [...shown.flatMap(view => [...shown.length > 1 ? [describePosition(view, language)] : [], ...positionDetails(view, language, reason)]), ...notes, readingNote(shown)] }));
  }

  // Operations: the portion is the user's own words ("50%", "half", "metade"), the operation they named, or one of FloFi's buttons; never a guess.
  // An answer to FloFi's portion question belongs to the partial removal that asked it; a request the user changed to another operation starts afresh.
  let portion: string | null = extras.portion && (intent.operation === 'DECREASE' || extras.portion === intent.operation) ? extras.portion : null;
  if (portion === null) {
    if (intent.operation === 'COLLECT' || intent.operation === 'EXIT' || intent.operation === 'CLOSE') portion = intent.operation;
    else {
      const wanted = intent.percent === null ? null : canonicalDecimal(intent.percent), written = statedPercent(text);
      if (extras.typed) portion = wanted !== null && percentWritten(wanted, text, conversationWords(state, env)) ? wanted : null;
      else if (wanted !== null && ((wanted === '50' && halfNamed(text)) || written === wanted)) portion = wanted;
      else if (wanted === null) portion = written ?? (halfNamed(text) ? '50' : null);
    }
  }
  const needed: LiquidityPositionOperation = portion === 'COLLECT' ? 'COLLECT' : portion === 'EXIT' || portion === 'CLOSE' || portion === '100' ? 'EXIT' : 'DECREASE';
  if (!candidates.length) return refused(state, m, p.none(filters));
  const eligible = candidates.filter(view => view.operations.includes(needed));
  // The structured reference kept across turns is re-read from the verified facts every turn: a position that is no longer there ends the request.
  const pinned = extras.position ? all.find(view => positionKey(view) === extras.position) ?? null : null;
  if (extras.position && !pinned) return failedWith(closeSegment(state), m, p.positionGone, 'COPILOT_CONTEXT_CHANGED');
  let chosen: LiquidityPositionView | null = pinned && candidates.includes(pinned) ? pinned : null;
  if (chosen && !chosen.operations.includes(needed)) return refused(state, m, p.cannot(describePosition(chosen, language), p.reason[positionRefusal(chosen, needed)]));
  if (!eligible.length) {
    if (candidates.length === 1) return refused(state, m, p.cannot(describePosition(candidates[0]!, language), p.reason[positionRefusal(candidates[0]!, needed)]));
    const result = refused(state, m, p.cannotAny(candidates.length));
    return { ...result, reply: { ...result.reply, notes: candidates.slice(0, POSITION_FACT_LIMITS.maxListed)
      .map(view => p.cannotLine(describePosition(view, language), p.reason[positionRefusal(view, needed)])) } };
  }
  // An ordinal counts the positions as FloFi lists them (every matching position, manageable or not): the one named is the one meant, and one that
  // cannot do this operation is refused, never swapped for another (flofi-chat review P2).
  if (!chosen && filter.ordinal) {
    const named = pick(candidates, filter.ordinal);
    if (named && !named.operations.includes(needed)) return refused(state, m, p.cannot(describePosition(named, language), p.reason[positionRefusal(named, needed)]));
    chosen = named ?? null;
  }
  // Exactly one eligible position is the one meant (unless the user named an ordinal FloFi could not resolve); several are never auto-selected:
  // FloFi asks which, with buttons.
  if (!chosen && !filter.ordinal && eligible.length === 1) chosen = eligible[0]!;
  if (!chosen) {
    const shown = eligible.slice(0, POSITION_FACT_LIMITS.maxOptions), keep: Extras = { ...extras, ...portion ? { portion } : {} };
    const options = shown.map(view => ({ label: positionOptionLabel(view, language), fill: { kind: 'EXTRAS' as const, extras: { ...keep, position: positionKey(view) } } }));
    const ask = filter.ordinal ? p.noOrdinal(eligible.length) : eligible.length > shown.length ? `${p.which} ${p.whichMore(eligible.length, shown.length)}` : p.which;
    return question(state, m, ask, options.map(option => option.label), { intent, options, amountFill: false, snapshot: snapshotOf(env), extras: keep, expected: ['target'] },
      notes, { code: POSITION_WHICH });
  }
  if (portion === null) {
    const values = [...chosen.operations.includes('DECREASE') ? ['25', '50', '75'] : [], ...chosen.operations.includes('EXIT') ? ['EXIT'] : []];
    const keep: Extras = { ...extras, position: positionKey(chosen) };
    const options = values.map(value => ({ label: value === 'EXIT' ? p.allExit : `${value}%`, fill: { kind: 'EXTRAS' as const, extras: { ...keep, portion: value } } }));
    return question(state, m, p.portion(describePosition(chosen, language)), options.map(option => option.label),
      { intent, options, amountFill: false, snapshot: snapshotOf(env), extras: keep, expected: ['percent'] }, notes, { code: POSITION_PORTION });
  }
  let operation: LiquidityPositionOperation, partBps: number | null = null;
  if (portion === 'COLLECT') operation = 'COLLECT';
  else if (portion === 'EXIT' || portion === 'CLOSE') operation = 'EXIT';
  else {
    const value = Number(portion), bps = Math.round(value * 100);
    if (!Number.isFinite(value) || Math.abs(value * 100 - bps) > 1e-9 || bps < 1 || bps > 10_000) return refused(state, m, p.percentInvalid);
    if (bps === 10_000) operation = 'EXIT'; else { operation = 'DECREASE'; partBps = bps; }
  }
  // Only an operation the verified position offers now; a collection never becomes a removal.
  if (!chosen.operations.includes(operation)) return refused(state, m, p.cannot(describePosition(chosen, language), p.reason[positionRefusal(chosen, operation)]));
  const orca = isSolanaPositionProtocol(chosen.ref.protocol);
  // Orca's verified exit always closes the position; a Uniswap NFT is burned only when the user's own words ask to close it (in this request, or
  // in the choice a short answer changes: `extras.close`).
  const close = operation === 'EXIT' && (orca || closeNamed(text) || extras.close === true);
  const slippageBps = positionSlippageBps(chosen.ref);
  if (slippageBps === null) return refused(state, m, p.networkUnsupported(positionNetworksText(language)));
  const { protocol, chain, network, manager, pool, positionId, owner } = chosen.ref;
  const choice: LiquidityPositionChoice = { position: { protocol, chain, network, manager, pool, positionId, owner }, operation, partBps, close };
  const tokenOf = (t: LiquidityPositionView['token0']) => ({ symbol: t.symbol, address: t.address, decimals: t.decimals });
  if (!liquidityPositionChoiceValid(choice)) return failedWith(state, m, copilotRejection('COPILOT_COMMAND_MISMATCH', language).message, 'COPILOT_COMMAND_MISMATCH');
  const command: Command = { type: 'MANAGE_LIQUIDITY_POSITION', choice, pool: { token0: tokenOf(chosen.token0), token1: tokenOf(chosen.token1), feeTier: chosen.feeTier,
    tickLower: chosen.tickLower, tickUpper: chosen.tickUpper, amount0: chosen.principal[0] ?? '0', amount1: chosen.principal[1] ?? '0', slippageBps },
    source: 'CHAT', baseRevision: env.workflow.revision };
  if (previewOf(env, command).error?.startsWith('POSITION_WORKFLOW_HAS_OTHER_STEPS')) return refused(state, m, p.otherSteps);
  const position = describePosition(chosen, language);
  const what = operation === 'COLLECT' ? p.collect(position) : operation === 'DECREASE' ? p.decrease(position, String(partBps! / 100))
    : orca ? p.orcaExit(position) : close ? p.exitClose(position, chosen.status === 'EMPTY') : p.exit(position);
  const proposalNotes = [p.selectedNote, ...notes, ...operation === 'COLLECT' ? [p.collectNote] : [],
    ...operation !== 'COLLECT' && chosen.status === 'OPEN' ? [p.slippageNote(slippageBps)] : [],
    ...operation === 'EXIT' ? orca ? [p.orcaCloseNote] : close ? [p.burnNote] : [p.keepNftNote] : [],
    ...operation !== 'COLLECT' && chosen.principal.some(units => units === null) ? [p.partialPrincipalNote] : [],
    // The one wallet request and its confirmation depth (the runtime's own policy), then PR #219's flow: Simulate's result, Execute's authorization.
    positionStepWallet(chosen.ref, language), p.flowNote];
  return propose(state, env, command, positionSentence(chosen, operation, partBps, close), `${what} ${p.apply}`, proposalNotes, position);
}
/**
 * BUILD-FLOFI-LIQUIDITY-LIFECYCLE-001: a short answer under FloFi's own position question, read here without the model: "the first one", "a segunda",
 * "Base", "WETH/USDC", "50%", "metade", "all of it", "only the fees", "yes, close it". Each settled answer is progress: the clarification budget opens
 * again, so a which → portion → yes dialogue never runs out of questions. Anything else (or an exact button label) takes the usual path.
 */
function positionTurn(state: CopilotConversation, draft: Draft, picked: string, env: CopilotEnvironment): TurnStart | null {
  if (draft.intent.kind !== 'POSITION' || (draft.code !== POSITION_WHICH && draft.code !== POSITION_PORTION)) return null;
  if (draft.options.some(option => normalize(option.label) === normalize(picked))) return null;
  const answer = readPositionAnswer(picked);
  if (!answer) return null;
  const intent = draft.intent;
  let extras = draft.extras ?? {}, other = false;
  const positionOf = (option: Draft['options'][number]) => option.fill.kind === 'EXTRAS' ? option.fill.extras.position ?? null : null;
  const views = env.verified?.liquidity?.positions ?? [];
  let patch: Extras | null = null, patched: PositionIntent = intent;
  if (draft.code === POSITION_WHICH) {
    const options = draft.options.filter(option => positionOf(option) !== null);
    const viewOf = (option: Draft['options'][number]) => views.find(view => positionKey(view) === positionOf(option));
    const ordinal = answer.kind === 'ORDINAL' ? pick(options, answer.ordinal) : undefined;
    const matches = answer.kind === 'ORDINAL' ? ordinal ? [ordinal] : []
      : answer.kind === 'NETWORK' ? options.filter(option => viewOf(option)?.ref.chain === networkOfCopilot(answer.network).chain)
        : answer.kind === 'PROTOCOL' ? options.filter(option => viewOf(option)?.ref.protocol === answer.protocol)
          : answer.kind === 'PAIR' ? options.filter(option => { const view = viewOf(option); return view ? pairMatches(view, answer.assets) : false; }) : null;
    if (!matches) return null;
    // One shown position is the answer; several (or none) are narrowed by the user's words on the next resolution, never guessed.
    if (matches.length === 1 && matches[0]!.fill.kind === 'EXTRAS') patch = matches[0]!.fill.extras;
    else if (matches.length > 1 && answer.kind === 'NETWORK') patched = { ...intent, network: answer.network };
    else if (matches.length > 1 && answer.kind === 'PROTOCOL') patched = { ...intent, protocol: answer.protocol };
    else if (matches.length > 1 && answer.kind === 'PAIR') patched = { ...intent, select: { ordinal: null, assets: [...answer.assets] } };
    else return null;
  } else {
    const position = extras.position;
    if (!position) return null;
    if (answer.kind === 'PERCENT') patch = { ...extras, portion: answer.percent === '100' ? 'EXIT' : answer.percent };
    else if (answer.kind === 'ALL') patch = { ...extras, portion: 'EXIT' };
    else if (answer.kind === 'FEES') patch = { ...extras, portion: 'COLLECT' };
    else if (answer.kind === 'CLOSE') patch = { ...extras, portion: 'CLOSE' };
    else if (answer.kind === 'NETWORK' || answer.kind === 'PROTOCOL' || answer.kind === 'PAIR') {
      // Another network, protocol or pair than the position FloFi asked about is another position: the earlier choice no longer applies (said), and
      // the request is resolved again for the one named (FloFi asks which when several match). The same position named again settles nothing.
      const current = views.find(view => positionKey(view) === position);
      const same = !!current && (answer.kind === 'NETWORK' ? current.ref.chain === networkOfCopilot(answer.network).chain
        : answer.kind === 'PROTOCOL' ? current.ref.protocol === answer.protocol : pairMatches(current, answer.assets));
      if (same) return null;
      patched = answer.kind === 'NETWORK' ? { ...intent, network: answer.network } : answer.kind === 'PROTOCOL' ? { ...intent, protocol: answer.protocol }
        : { ...intent, select: { ordinal: null, assets: [...answer.assets] } };
      extras = Object.fromEntries(Object.entries(extras).filter(([key]) => key !== 'position')) as Extras;
      patch = {}; other = true;
    } else return null;
  }
  const next = { ...withUser(state, picked), clarifications: 0 };
  const result = resolveIntent(patched, next, env, null, { ...extras, ...patch ?? {} });
  const said = other ? { ...result, reply: { ...result.reply, notes: [copilotCopy(intent.language).lifecycle.otherPositionNote, ...result.reply.notes] } } : result;
  return { kind: 'LOCAL', ...withLearning(tallied(said, env), env, ['CLARIFICATION_ANSWERED']) };
}
/**
 * BUILD-FLOFI-LIQUIDITY-LIFECYCLE-001: a short answer right after FloFi prepared a position operation changes that choice, read locally:
 *  - "50%", "metade", "all of it", "tudo", "only the fees", "só os rendimentos", "yes, close it", "sim, fecha": the SAME verified position with another
 *    portion or operation (an exit keeps the Uniswap NFT unless the user's own words close it; "close it" after a close changes nothing);
 *  - "Base", "the Arbitrum one", "the Orca one", "WETH/USDC": the same operation on ANOTHER position (asked which when several match).
 * Every change is a new MANAGE_LIQUIDITY_POSITION proposal resolved again from the verified facts (never conversation state alone), and says that it
 * replaces the earlier choice. A position that is gone, or a wallet that changed, ends the choice and says so. Ordinals and anything else take the
 * usual path. Nothing is staged, simulated or signed by the answer itself.
 */
function positionFollowUp(state: CopilotConversation, text: string, env: CopilotEnvironment): TurnStart | null {
  const last = state.referents[0]?.command;
  if (!last || last.type !== 'MANAGE_LIQUIDITY_POSITION' || (env.surface ?? 'WEB') !== 'WEB') return null;
  const answer = readPositionAnswer(text);
  if (!answer || answer.kind === 'ORDINAL') return null;
  const { choice } = last, ref = choice.position, uniswap = ref.protocol === 'UNISWAP_V3';
  if (answer.kind === 'CLOSE' && (!uniswap || choice.close)) return null;
  // The same position named again is not a change.
  if ((answer.kind === 'NETWORK' && networkOfCopilot(answer.network).chain === ref.chain) || (answer.kind === 'PROTOCOL' && answer.protocol === ref.protocol)
    || (answer.kind === 'PAIR' && pairMatches(last.pool, answer.assets))) return null;
  const language = preferredLanguage(state, env) ?? messageLanguage(text) ?? state.language, p = copilotCopy(language).lifecycle;
  const next = { ...withUser(state, text), language };
  const facts = env.verified?.liquidity;
  // Another wallet is connected now: the earlier choice belongs to the previous wallet's position (said, never carried over).
  if (facts && !facts.wallets.some(wallet => (wallet.namespace === 'eip155' ? wallet.address.toLowerCase() : wallet.address) === ref.owner))
    return { kind: 'LOCAL', ...tallied(failedWith(closeSegment(next), copilotCopy(language), p.walletChanged, 'COPILOT_CONTEXT_CHANGED'), env) };
  const base = { version: '2', language, kind: 'POSITION', protocol: null, network: null, percent: null } as const;
  const same: Extras = { position: liquidityPositionKey(ref) };
  const earlierPortion = choice.operation === 'DECREASE' ? String(choice.partBps! / 100) : choice.operation === 'EXIT' ? 'EXIT' : null;
  let intent: PositionIntent, extras: Extras;
  switch (answer.kind) {
    case 'PERCENT': intent = answer.percent === '100' ? { ...base, operation: 'EXIT' } : { ...base, operation: 'DECREASE', percent: answer.percent };
      extras = { ...same, portion: answer.percent === '100' ? 'EXIT' : answer.percent }; break;
    case 'ALL': intent = { ...base, operation: 'EXIT' }; extras = { ...same, portion: 'EXIT' }; break;
    case 'FEES': intent = { ...base, operation: 'COLLECT' }; extras = same; break;
    case 'CLOSE': intent = { ...base, operation: 'CLOSE' }; extras = same; break;
    default: {
      // The same operation and portion on the position the user named now; the owner's own close words carry over (an Orca exit's implied close does not).
      const operation = choice.operation;
      intent = answer.kind === 'NETWORK' ? { ...base, operation, network: answer.network } : answer.kind === 'PROTOCOL' ? { ...base, operation, protocol: answer.protocol }
        : { ...base, operation, select: { ordinal: null, assets: [...answer.assets] } };
      if (operation === 'DECREASE') intent = { ...intent, percent: earlierPortion };
      extras = { ...earlierPortion ? { portion: earlierPortion } : {}, ...uniswap && choice.close ? { close: true as const } : {} };
    }
  }
  const result = resolveIntent(intent, next, env, null, extras), proposed = result.reply.command;
  const replaced = proposed?.type === 'MANAGE_LIQUIDITY_POSITION' && JSON.stringify(proposed.choice) !== JSON.stringify(choice);
  const said = replaced ? { ...result, reply: { ...result.reply, notes: [p.replacedNote, ...result.reply.notes] } } : result;
  return { kind: 'LOCAL', ...tallied(said, env) };
}
/** Engineering certification only: "Remove 50% of my liquidity", "exit my position" on a FloFi-registered Orca position of the connected Solana Devnet wallet. */
function resolveDevnetPosition(intent: PositionIntent & { readonly operation: 'DECREASE' | 'EXIT' }, state: CopilotConversation, env: CopilotEnvironment, extras: Extras): Result {
  const m = copilotCopy(intent.language), verified = env.verified, text = segmentText(state);
  if ((intent.protocol !== null && intent.protocol !== 'ORCA') || (intent.network !== null && intent.network !== 'SOLANA_DEVNET')) return refused(state, m, m.positionOnlyOrca);
  if (!verified?.solanaOwner) return refused(state, m, m.positionWalletRequired);
  if (!verified.orcaPositions) return failed(state, m, m.positionsUnavailable);
  const draft = (options: Draft['options']): Draft => ({ intent, options, amountFill: false, snapshot: snapshotOf(env), extras });
  const half = /\b(?:half|metade)\b/i.test(text);
  // The portion is the user's own words ("50%", "half"), EXIT, or one of Flofi's buttons; never a guess.
  const exitNamed = /\b(?:close|exit|fechar|feche|fecha|encerrar|encerre|encerra)\b|\b(?:remove|withdraw)\s+all\b|\b(?:retir\w*|remov\w*)\s+(?:tud[oa]|100\s*%)\b/i.test(text);
  let portion: string | null = extras.portion ?? (intent.operation === 'EXIT' && exitNamed ? 'EXIT' : null);
  if (portion === null && intent.percent !== null) {
    const wanted = canonicalDecimal(intent.percent);
    if ((wanted === '50' && half) || (groundedAmount(text, wanted) && new RegExp(`(?<![\\d.,])${wanted.replace('.', '\\.')}\\s*(?:%|percent|per\\s?cent|por\\s?cento)`, 'i').test(text)))
      portion = wanted;
  }
  if (portion === null && half && intent.operation === 'DECREASE') portion = '50';
  const exiting = portion === 'EXIT';
  const eligible = verified.orcaPositions.filter(p => p.tickLower !== null && p.tickUpper !== null && (p.status === 'ACTIVE' || (exiting && p.status === 'EMPTY')));
  if (!eligible.length) return refused(state, m, m.positionNone);
  const chosen = extras.position ? eligible.find(p => p.positionMint === extras.position) : eligible.length === 1 ? eligible[0] : undefined;
  if (extras.position && !chosen) return failed(closeSegment(state), m, m.draftStale);
  if (!chosen) {
    const options = eligible.slice(0, COPILOT_LIMITS.maxOptions).map(p => ({ label: m.positionOption(p.positionMint, p.tickLower!, p.tickUpper!),
      fill: { kind: 'EXTRAS' as const, extras: { ...extras, position: p.positionMint, ...portion ? { portion } : {} } } }));
    return question(state, m, m.positionWhich, options.map(option => option.label), draft(options));
  }
  if (portion === null) {
    const options = ['25', '50', '75', 'EXIT'].map((value, index) => ({ label: m.positionPortionOptions[index]!,
      fill: { kind: 'EXTRAS' as const, extras: { ...extras, position: chosen.positionMint, portion: value } } }));
    return question(state, m, m.positionPortion, options.map(option => option.label), draft(options));
  }
  let exit = portion === 'EXIT', partBps: number | null = null;
  if (!exit) {
    const value = Number(portion), bps = Math.round(value * 100);
    if (bps === 10_000) exit = true;
    else if (!Number.isFinite(value) || bps < 1 || bps > 9_999 || Math.abs(value * 100 - bps) > 1e-9) return refused(state, m, m.positionPercentInvalid);
    else partBps = bps;
  }
  if (!exit && chosen.status !== 'ACTIVE') return refused(state, m, m.positionNone);
  // The position step keeps an existing position step's maxima and slippage (they only limit adding liquidity); otherwise its own principal.
  const existing = env.workflow.nodes.map(node => solanaLiquidityDetails(node)).find(details => details !== null) ?? null, notes = [m.positionNote];
  let maxima: { readonly maxSol: string; readonly maxDevUsdc: string }, slippage = SOLANA_LIQUIDITY_DEFAULT_SLIPPAGE;
  if (existing) { maxima = { maxSol: existing.maxSol, maxDevUsdc: existing.maxDevUsdc }; slippage = existing.slippage; }
  else {
    if (!verified.orcaPrice) return failed(state, m, m.positionsUnavailable);
    maxima = positionPrincipal(chosen, verified.orcaPrice.tickCurrentIndex); notes.push(m.positionMaximaNote);
  }
  const input: SolanaLiquidityInput = { network: 'Solana Devnet', ...maxima, rangeUnit: 'TICK', lower: String(chosen.tickLower), upper: String(chosen.tickUpper), slippage };
  const command: Command = { type: 'MANAGE_SOLANA_POSITION', input, positionMint: chosen.positionMint, operation: exit ? 'EXIT' : 'DECREASE_PARTIAL', partBps,
    source: 'CHAT', baseRevision: env.workflow.revision };
  if (previewOf(env, command).error?.startsWith('POSITION_WORKFLOW_HAS_OTHER_STEPS')) return refused(state, m, m.positionOtherSteps);
  const sentence = exit ? 'exit the Flofi Orca position on Solana Devnet' : `remove ${portion}% of the liquidity of the Flofi Orca position on Solana Devnet`;
  return propose(state, env, command, sentence, m.positionProposal(exit, portion, chosen.positionMint), notes, m.positionWhich);
}

/**
 * BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: the lending part of a step's grounding — the connected Solana owner, the facts read for it, whether the
 * surface reads on request, the person's button choice for the step and the request's other actions.
 */
function lendingGrounding(env: CopilotEnvironment, actions: readonly CopilotAction[], choice: LendingChoice | undefined): Partial<Grounding> {
  return { solanaOwner: lendingOwner(env), ...env.verified?.lending ? { lending: env.verified.lending } : {}, ...env.lendingReads ? { lendingReads: true } : {},
    ...choice ? { lendingChoice: choice } : {}, peers: actions, ...env.surface === 'TELEGRAM' || env.surface === 'WHATSAPP' ? { lendingChat: true } : {} };
}
/**
 * The step's choice: FloFi's buttons, or the Solana lending step an edit or repeat re-authors — its protocol, market, position and "all" stay its own
 * only while the latest words name none of them differently ("do the same on Jupiter Lend", "make it USDT", "use the SOL/USDT vault" plan from
 * the words again; an ambiguous market is asked for).
 */
function lendingChoiceOf(extras: Extras, step: number, latest: string, asset: string | null = null): LendingChoice | undefined {
  const chosen = extras.lending?.[step], detail = extras.target?.step.detail;
  if (detail?.type !== 'SOLANA_LENDING') return chosen;
  const keep = lendingKept(extras, detail, latest, asset);
  if (!keep.protocol) return chosen;
  if (!keep.market) return { protocol: detail.input.protocol, ...chosen };
  return { protocol: detail.input.protocol, marketId: detail.input.marketId, ...detail.input.position && detail.input.position !== 'DEFAULT' ? { position: detail.input.position } : {},
    ...detail.input.mode === 'FULL' ? { mode: 'FULL' as const } : {}, ...chosen };
}
/** Whether an edited lending step keeps its protocol and market. An agent types another protocol or asset; only the name of a market is still read in the words. */
function lendingKept(extras: Extras, detail: Extract<WorkflowStep['detail'], { type: 'SOLANA_LENDING' }>, latest: string, asset: string | null): { readonly protocol: boolean; readonly market: boolean } {
  const said = lendingWordsKeep(latest, { protocol: detail.input.protocol, marketId: detail.input.marketId, action: detail.operation.toLowerCase() as SolanaLendingAction,
    symbol: detail.details.asset.symbol });
  if (!extras.typed) return said;
  const typed = extras.typed.change?.protocol, protocol = !typed || LENDING_PROTOCOL_ID[typed] === detail.input.protocol;
  return { protocol, market: protocol && (asset === null || asset.toUpperCase() === detail.details.asset.symbol.toUpperCase()) && (!said.protocol || said.market) };
}
/** The edit of a Solana lending step: what the person named (protocol, market) and the authoring with its amount mode stated. Null: not one. */
function lendingEditOf(extras: Extras, latest: string, command: Command): { readonly command: Command; readonly named: { readonly protocol: boolean; readonly market: boolean } } | null {
  const detail = extras.target?.step.detail;
  if (detail?.type !== 'SOLANA_LENDING' || command.type !== 'ADD_CRYPTO_ACTION') return null;
  const keep = lendingKept(extras, detail, latest, command.input.selection.from);
  const chosen = extras.lending?.[0];
  return { command: detail.input.mode === 'FULL' && command.input.amountMode === undefined ? { ...command, input: { ...command.input, amountMode: 'EXACT' } } : command,
    named: { protocol: !keep.protocol || chosen?.protocol !== undefined, market: !keep.market || chosen?.marketId !== undefined } };
}
/** Model prose shown to the person: FloFi's public-text rules, and (BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001) no "safe" / "guaranteed" about lending. */
const lendingProse = (state: CopilotConversation, raw: string): string | null => withoutLendingPromises(publicText(safeCopilotProse(raw)), segmentText(state));
/**
 * BUILD-FLOFI-AGENTIC-INTELLIGENCE-001: a raw token identity (`address@decimals`) is an address, and an address is never the model's to supply. It stands only
 * when FloFi carried that field itself (its market data, an existing step) or the user wrote that address in this conversation.
 * BUILD-FLOFI-MARKET-CONTEXT-TELEGRAM-001 (P03): a token of the conversation's market memory (listed, researched or compared by FloFi's market tools, whichever
 * path answered) stands by its exact identity: the value must equal the `mint@decimals` / `contract@decimals` FloFi itself writes for that token
 * (`marketStrategyAsset`). Anything else the model wrote is still an address it may not supply: null, and the request is refused.
 * One rule for a request of one step and of several (BUILD-FLOFI-AI-ORCHESTRATION-001). Returns the carried fields with the remembered ones.
 */
function knownTokenFields(actions: readonly CopilotAction[], carried: ReadonlySet<CarriedField>, state: CopilotConversation, env: CopilotEnvironment): ReadonlySet<CarriedField> | null {
  const words = conversationWords(state, env), fields = new Set(carried);
  const remembered = new Set([...state.market?.list ?? [], ...state.market?.focus ?? []].flatMap(token => [marketStrategyAsset(token), marketStrategyAsset(token, true)])
    .filter((asset): asset is string => asset !== null && RAW_TOKEN_IDENTITY.test(asset)));
  for (const action of actions) for (const [field, value] of assetValuesOf(action)) {
    if (typeof value !== 'string' || !RAW_TOKEN_IDENTITY.test(value) || carried.has(field as CarriedField)) continue;
    if (remembered.has(value)) fields.add(field as CarriedField);
    else if (!groundedAddress(words, value.split('@')[0]!)) return null;
  }
  return fields;
}
/**
 * What an agent read for one step that the request just made does not write as such, each said on its proposal: an address or a network from earlier in the
 * conversation, and an amount, with the words it was read from when it was said in words ("mil" → 1,000 USDC). Allowed, and never silent.
 */
function readingNotes(action: CopilotAction, g: Grounding, saved: readonly string[], language: CopilotLanguage): string[] {
  const m = copilotCopy(language), fields = action as unknown as Record<string, unknown>, settled = g.settled ?? g.carried, named = mentionedNetworks(g.text) as readonly string[], notes: string[] = [];
  if ((['recipient', 'beneficiary'] as const).some(field => { const value = fields[field];
    return typeof value === 'string' && !settled.has(field) && !saved.includes(value) && !groundedAddress(g.text, value) && groundedAddress(g.addressText ?? '', value); })) notes.push(m.addressFromEarlier);
  const amounts = action.type === 'LIQUIDITY' ? action.deposits.map(deposit => [deposit.maxAmount, deposit.asset] as const) : [[action.amount, inputAssetOf(action)] as const];
  for (const [value, asset] of amounts) {
    if (value === null || settled.has('amount') || groundedAmount(g.text, value)) continue;
    const quote = amountQuote({ ...g, spends: asset }, value);
    notes.push(quote ? AGENT_COPY[language].read(quote, amountFigure(value, asset, inputNetworkOf(action), language)) : m.amountFromConversation);
  }
  // A protocol that is on one network says it.
  const home = 'protocol' in action && action.protocol && action.protocol !== 'AAVE_V3' ? 'SOLANA' : null;
  if ((['network', 'sourceNetwork', 'destinationNetwork'] as const).some(field => { const value = fields[field];
    return typeof value === 'string' && value !== 'OTHER' && !settled.has(field) && value !== g.assetNetwork && value !== home && !named.includes(value); })) notes.push(m.networkFromConversation);
  // A token no message of theirs names ("swap 50 USDC to FOOBAR", read as DAI), unless the plan or what FloFi has just offered has it. Aave's WETH, for the ETH they wrote, has its own question.
  const spoken = [g.text, g.addressText ?? '', g.offered ?? '', g.plan ?? ''].join('\n'), lends = action.type !== 'SWAP' && action.type !== 'BRIDGE' && action.type !== 'TRANSFER';
  for (const [field, value] of action.type === 'LIQUIDITY' ? [] : assetValuesOf(action)) {
    if (typeof value !== 'string' || value === 'OTHER' || settled.has(field as CarriedField) || fiatReference(value)) continue;
    const network = field === 'outputAsset' && action.type === 'BRIDGE' ? action.destinationNetwork : inputNetworkOf(action);
    if (!tokenNamed(value, network, spoken, g.lexicon ?? []) && !(lends && value.toUpperCase() === 'WETH' && tokenNamed('ETH', network, spoken))) notes.push(m.tokenFromConversation(displayAsset(value)));
  }
  // A lending protocol they named and no step uses: "Kamino or Jupiter Lend, whichever pays more", or "Kamino" and then "on Base", read as Aave. One they pressed is settled, and the one the step had goes.
  if (lends && action.type !== 'LIQUIDITY' && action.protocol && !settled.has('protocol') && !g.lendingChoice?.protocol) {
    const aave = action.protocol === 'AAVE_V3', said = protocolsSpelled(aave ? `${g.text}\n${g.addressText ?? ''}` : g.text), used = [action, ...g.peers ?? []].flatMap(item => 'protocol' in item && item.protocol ? LENDING_PROTOCOL_ID[item.protocol] ?? [] : []);
    const beside = aave && said.aave ? [] : said.protocols.filter(protocol => !used.includes(protocol) && (aave || !(g.before ?? '').includes(protocol)));
    if (beside.length) notes.push(m.protocolBeside(beside.map(protocol => SOLANA_LENDING_PROTOCOL_NAMES[protocol]!).join(language === 'PT' ? ' e ' : ' and '), PROTOCOL_LABEL[action.protocol]));
  }
  return [...new Set(notes)];
}
/**
 * BUILD-FLOFI-UFA-003: the value in dollars a step takes: as the agent typed it, or an amount the person wrote as dollars alone. Null: it takes none. `unsaid`: a figure nobody said, with FloFi's question.
 */
function worthAsked({ amount, asset, network, settled }: { readonly amount: string | null; readonly asset: string | null; readonly network: CopilotNetwork | null; /** The token is FloFi's own finding, or was pressed. */ readonly settled: boolean }, typed: AgentStep, state: CopilotConversation, env: CopilotEnvironment, extras: Extras, language: CopilotLanguage):
  { readonly worth: string; readonly unsaid: string | null; /** The token they said it is paid with. Null: the model's own, which is no token of theirs. */ readonly asset: string | null } | null {
  if (!env.sourceReads || !extras.typed || extras.revised || (extras.carried ?? []).includes('amount')) return null;
  const worth = typed.worth ?? (amount !== null && !typed.share && writtenAsDollars(state.segment.join('\n'), amount) ? amount : null);
  if (worth === null) return null;
  // It is a value in dollars: "50 reais" is not one.
  const known = checkedAmount(worth, { text: segmentText(state), addressText: conversationWords(state, env), language, step: typed, spends: 'USD' });
  // "USD" and "dólares" name no coin: without them, whether the token is still among their words.
  const spoken = `${segmentText(state)}\n${conversationWords(state, env)}`.replace(/\p{L}+/gu, word => fiatReference(word) ? '' : word), named = asset !== null && fiatReference(asset) !== 'USD' && (settled || tokenNamed(asset, network, spoken, lexiconOf(state, env)));
  return { worth, unsaid: known.ok ? null : known.question, asset: named || asset === 'OTHER' ? asset : null };
}
/** Planners → exact grammar → (for an existing step) the typed edit command → editor preview → proposal. */
function author(intent: CopilotIntentV2, actions: readonly CopilotAction[], composition: boolean, carriedIn: ReadonlySet<CarriedField>, state: CopilotConversation,
  env: CopilotEnvironment, notes: readonly string[], describe: (sentence: string) => string, label: string, editNodeId: string | null = null,
  swap: SwapSource | null = null, extras: Extras = {}): Result {
  const language = intent.language, m = copilotCopy(language), a = ASSIST_COPY[language];
  // CG-005: the fields FloFi set from its market data (exact mints, the Solana side) are its own provenance, and the proposal says which token it uses.
  if (extras.market) {
    carriedIn = new Set([...carriedIn, ...extras.market.carried]);
    // P01: a swap's answer keeps each token's identity line, not the general market-data disclaimer (as `authorSequence` does).
    notes = [...notes, ...marketExecutionNotes(extras.market.tokens, extras.market.kept, language, actions.length > 0 && actions.every(action => action.type === 'SWAP'))];
  }
  // BUILD-BASE-001: the conversation (CopilotIntentV2) authors on the catalog networks too. PR B: with the verified Orca price and the funding swap.
  // BUILD-CHAT-LEARNING-001: learned vocabulary may only widen which networks/tokens the user named (see `Grounding.lexicon`).
  // BUILD-FLOFI-UFA-003: "50 dólares de SOL" is a value. It stays one, whatever token it is paid with, until FloFi has a price to say how much of that token it is.
  if (!composition && intent.kind === 'ACTION' && actions.length === 1) {
    const [action] = actions as [CopilotAction], typed = stepTyped(extras, 0);
    if (action.type === 'SWAP' || action.type === 'BRIDGE' || action.type === 'TRANSFER' || action.type === 'SUPPLY') {
      const key = action.type === 'SWAP' ? 'inputAsset' : 'asset', value = worthAsked({ amount: action.amount, asset: inputAssetOf(action), network: inputNetworkOf(action), settled: (extras.carried ?? []).includes(key) }, typed, state, env, extras, language);
      if (value?.unsaid) return question(state, m, value.unsaid, [], null);
      if (value) {
        actions = [{ ...action, amount: null, [key]: value.asset } as CopilotAction];
        extras = withStepTyped(extras, 0, { ...typed, worth: value.worth });
      }
    }
  }
  const lexicon = lexiconOf(state, env);
  // BUILD-FLOFI-UNIFIED-COPILOT-001: unambiguous typos of network and coin names ("arbriturm", "etheruem") are read as the name they clearly are,
  // but FloFi always says how it read them before it proposes: a corrected word never becomes a proposal in the same turn it was written.
  // A word the learned vocabulary already knows keeps that path (a glossary meaning for a mainnet only suggests, and the user picks it).
  const known = new Set(lexicon.map(entry => entry.term.toLowerCase()));
  // BUILD-FLOFI-UNIFIED-COPILOT-001: the words of a saved name are not the user naming a network, token or route ("Base da Ana", "Solange",
  // "Mayan"): typo reading and grounding see the request with saved names masked; the address comes from the saved recipient itself.
  const recipients = env.recipients ?? [], unmasked = segmentText(state), latestText = state.segment.at(-1) ?? '';
  const masked = (text: string) => recipients.length ? maskSavedRecipients(text, recipients) : text;
  const raw = correctTypos(masked(unmasked)), unknown = raw.corrections.filter(item => !known.has(item.written));
  const fix = (text: string) => unknown.reduce((out, item) => out.replace(new RegExp(`(?<![\\p{L}])${item.written}(?![\\p{L}])`, 'giu'), item.corrected), text);
  const corrected = unknown.length === raw.corrections.length ? raw : { text: fix(masked(unmasked)), corrections: unknown };
  const shown = new Set(extras.typos ?? []);
  // BUILD-FLOFI-AGENTIC-INTELLIGENCE-001: the agent read the misspelling itself and its typed value is what the proposal shows, so there is no
  // separate "is this how you meant it?" turn (the proposal is that confirmation).
  const unshown = env.agent ? [] : corrected.corrections.filter(item => !shown.has(item.written));
  const typos = [...shown, ...unshown.map(item => item.written)];
  // BUILD-FLOFI-UNIFIED-COPILOT-001: a saved recipient named in the user's latest words replaces a carried destination ("manda o mesmo para Minha
  // Carteira" repeats the step to that saved address, never to the old one); a typed new address is a change the model reports itself.
  // "Manda o mesmo para mim" repeats the step to the user's own wallet: a carried third-party destination is dropped (the planner's "to me" rule).
  let carried = carriedIn;
  if (carried.has('recipient') && releasesRecipient(state, env, extras)) {
    actions = actions.map(action => (action.type === 'TRANSFER' || action.type === 'BRIDGE') && action.recipient ? { ...action, recipient: null } as CopilotAction : action);
    carried = new Set([...carried].filter(field => field !== 'recipient'));
  }
  if (env.agent) {
    const known = knownTokenFields(actions, carried, state, env);
    if (!known) return refused(state, m, m.tokenAddressNotWritten);
    carried = known;
  }
  // P05: a Solana swap into or out of a token whose program FloFi read on chain as Token-2022 is not added (FloFi's Jupiter swap does not execute
  // it): the real reason and what FloFi can do instead. Only a program FloFi read; Simulate's own check is unchanged for everything else.
  const unsupported = unsupportedProgramToken(actions, state.market);
  if (unsupported) return refused(state, m, marketProgramUnsupportedText(unsupported, state.market, language));
  // BUILD-FLOFI-AGENTIC-INTELLIGENCE-001: the agent's other typed values are not re-read from the user's literal words (see `TrustedFields`).
  const settled = carried;
  if (env.agent) carried = new TrustedFields(carried);
  // BUILD-FLOFI-UNIFIED-COPILOT-001: a saved recipient named exactly ("para Minha Solana") fills an empty destination with its public address. It is
  // re-resolved on every turn of the request (the draft keeps its id, never the address), so its ecosystem is re-checked once the network is known.
  const scope = !state.draft || operationsOf(state.draft.intent) === operationsOf(intent) ? unmasked : latestText;
  const resolving: Extras = { ...extras, carried: [...settled], ...swap ? { swap } : {} };
  const saved = extras.typed ? typedRecipients(actions, state, env, language, intent, resolving)
    : savedRecipientFor(actions, state, env, language, intent, { ...resolving, carried: [...carried] }, scope, carried, masked(unmasked));
  if ('result' in saved) return saved.result;
  actions = saved.actions;
  // One send alone, with the figure the message writes beside somebody else.
  if (extras.typed && payeesCrossed(actions, state, env.recipients ?? [])) return question(state, m, BATCH_PAYMENT_COPY[language].crossed, [], null);
  // An amount of the token written beside the share typed for it ("swap 10 USDC", all of the balance): two amounts, and FloFi fills in neither.
  const { share, ...whole } = extras.typed ? stepTyped(extras, 0) : {} as AgentStep, spends = share ? inputAssetOf(actions[0]!) : null, beside = share && spends && !composition ? amountsBesideShare(latestText, spends, share) : [];
  if (share && beside.length) return question(state, m, m.amountDiffers(beside, shareText(share, language)), beside, { intent: intent.kind === 'ACTION' ? { ...intent, action: actions[0]! } : intent, expected: ['amount'], options: [],
    amountFill: intent.kind === 'ACTION', snapshot: snapshotOf(env), extras: withStepTyped(resolving, 0, whole) });
  const grounding: Grounding = { text: corrected.text, carried, policy: { language, networkDefaults: false, catalog: true, ...env.agentRollout ? { agentRollout: env.agentRollout } : {} },
    latest: fix(masked(latestText)),
    solana: { price: env.verified?.orcaPrice?.price ?? null, swap }, ...lexicon.length ? { lexicon } : {}, ...extras.planned || extras.market || env.agent ? { explicitAssets: false } : {},
    // An address is the one value the agent may never supply on its own: it must be in the user's own words somewhere in this conversation.
    ...env.agent ? { settled, addressText: conversationWords(state, env), offered: shownBefore(state), typed: stepTyped(extras, 0), percents: percentsUsed(extras.typed, actions, env), beside: env.beside ?? '', plan: planText(env), before: JSON.stringify([state.draft?.intent ?? null, extras.target ?? null, intent.kind === 'EDIT' || extras.revised ? env.pending?.command ?? null : null]), ...newestAmounts(state, env) } : {},
    // BUILD-P1: the mainnet pool reads the surface made for this turn, whether it can read one on request, and the time they are judged fresh against.
    ...env.verified?.pools?.length ? { pools: env.verified.pools } : {}, ...env.poolReads ? { poolReads: true } : {}, now: env.now ?? Date.now(),
    // BUILD-FLOFI-UX-FIX-003: only a new single action reads "to 1 USDC" as an amount to receive; an edit's "to 4 USDC" is its new amount.
    ...intent.kind === 'ACTION' && !composition && !extras.revised ? { receiving: true } : {}, ...saved.addresses.length ? { saved: saved.addresses } : {},
    ...extras.answeredPercent ? { answeredPercent: extras.answeredPercent } : {}, ...extras.rangeAsked ? { rangeAsked: true } : {},
    ...lendingGrounding(env, actions, lendingChoiceOf(extras, 0, state.segment.at(-1) ?? '', inputAssetOf(actions[0]!))) };
  // An agent turn may use an address, an amount or a network of an earlier message ("send it there", "double it", "the usual chain"). The proposal says so, because
  // it is not in the request the user has just made: they check it before they apply.
  if (env.agent) notes = [...notes, ...extras.noted ? [extras.noted] : [], ...composition ? [] : actions.flatMap(action => readingNotes(action, grounding, saved.addresses, language))];
  if (!composition && !extras.planned && !extras.market && !env.agent) actions = actions.map(a => groundExplicitAssets(a, grounding.latest ?? grounding.text, lexicon, grounding.receiving === true));
  // The stored draft never holds a saved address: it keeps the recipient's id, so the next turn resolves (and re-checks) it again.
  const open = (list: readonly CopilotAction[]) => saved.id || extras.typed && stepTyped(extras, 0).recipientRef ? list.map(action => (action.type === 'TRANSFER' || action.type === 'BRIDGE') && action.recipient !== null
    && saved.addresses.includes(action.recipient) ? { ...action, recipient: null } as CopilotAction : action) : list;
  const draftIntent: CopilotIntentV2 = intent.kind === 'ACTION' ? { ...intent, action: open(actions)[0]! } : intent.kind === 'COMPOSITION' ? { ...intent, actions: open(actions) } : intent;
  // On an agent turn, only what FloFi itself carried: the rest are typed values, checked again when the open question is answered.
  const kept = { ...extras, carried: env.agent ? [...settled] : [...carried], ...swap ? { swap } : {}, ...typos.length ? { typos } : {}, ...saved.id ? { savedRecipient: saved.id } : {} };
  const readNotes = [...unshown.length ? [a.readAs(unshown)] : [], ...saved.notes];
  // BUILD-FLOFI-UFA-005: a limit with the fees inside is never taken as an amount in silence.
  // "All of it" is worked out already with room for what it can hold, so nothing is taken from it a second time.
  const holdsFees = extras.typed?.steps?.some(step => step.feesIncluded) || stepTyped(extras, 0).feesIncluded === true, limited = holdsFees && stepTyped(extras, 0).share?.kind !== 'ALL';
  if (holdsFees) notes = [...notes, SOURCE_COPY[language].feesApart];
  const planned = planCopilotActions(actions, composition, env.agent && env.sourceReads === true && !composition && activeNetworkScope() === 'PUBLIC_MAINNET' && isEmptyDraft(env.workflow) ? { ...grounding, placeReads: true } : grounding, env.wallet);
  if (planned.kind !== 'PLAN') return stopped(planned, draftIntent, state, env, m, kept, readNotes);
  const outcome = proposalFromPlan(planned.plan, env, language);
  if (outcome.kind !== 'PROPOSAL') return stopped(outcome, draftIntent, state, env, m, kept, readNotes);
  // The plan is complete, but a word was read through a typo correction the user has not seen yet: confirm that reading first.
  if (unshown.length) return question(state, m, a.confirmReading(unshown, outcome.sentence), [a.confirmOption],
    { intent: draftIntent, expected: ['target'], validated: validatedDraftFields(draftIntent, segmentText(state)), options: [{ label: a.confirmOption, fill: { kind: 'EXTRAS', extras: kept } }],
      amountFill: false, snapshot: snapshotOf(env), extras: kept });
  let command = outcome.command;
  if (editNodeId) {
    // BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: a Kamino Lend / Jupiter Lend step moves to another protocol or market only when the person named it (their
    // words or FloFi's button); a planned exact amount on a "repay all" / "withdraw all" step is said as EXACT, so the edit never keeps "all" unasked.
    const lending = lendingEditOf(extras, state.segment.at(-1) ?? '', command);
    const edit = editCommandFor(env.workflow, env.context, editNodeId, lending?.command ?? command, lending?.named ?? {});
    if (!edit.ok) { const label = workflowSteps(env.workflow, env.context).find(step => step.nodeId === editNodeId), named = label ? stepLabel(m, label, language) : m.sourcePending;
      // BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: a Kamino Lend / Jupiter Lend step moves to another protocol or market only when the person names it.
      if (edit.code === 'LENDING_TARGET_FIXED') return refused(state, m, lendingCopy(language,
        '{0} keeps its own protocol and market. Name the one you want (for example "on Jupiter Lend" or "the SOL/USDT vault"), or add a new step.', named));
      return refused(state, m, m.refusal[edit.code as keyof typeof m.refusal]?.(named) ?? m.couldNotPrepare); }
    command = edit.command;
  }
  // Every learned entry that made the difference is named in the proposal, so the user reviews how their words were read.
  const used = usedEntries(segmentText(state), lexicon, outcome.sentence);
  // BUILD-CHAT-LEARNING-002: how each field was read — the request's own words up to FloFi's first question, then the user's answers.
  const asked = state.askedAt ?? state.segment.length, request = state.segment.slice(0, asked).join('\n'), answers = state.segment.slice(asked).join('\n');
  // With the agent every field is the model's reading of the conversation, so none of them says what a word of the person means.
  const readings = env.learning && !env.agent ? proposalReadings(stepFields(changedSteps(env, command)[0]), request, answers, lexicon, carried) : [];
  // All or half of a debt or a deposit is a figure of the position, whoever named the place.
  let proposed = propose(env.agent && planned.plan.derived ? withDerived(state, env, planned.plan.derived) : state, env, command, outcome.sentence, describe(outcome.sentence), [...notes, ...saved.notes, ...outcome.notes, ...used.map(entry => usedNote(entry, language))], label,
    readings.length ? { readings, request } : null);
  if (proposed.reply.kind !== 'PROPOSAL') return proposed;
  const routeProfile = stepTyped(extras, 0).routeProfile;
  if (routeProfile) proposed = { ...proposed, reply: { ...proposed.reply, routeProfile } };
  if (limited) proposed = { ...proposed, reply: { ...proposed.reply, feesIncluded: true, limitDraft: limitDraft(draftIntent, kept, state, env) } };
  // BUILD-FLOFI-UNIFIED-COPILOT-001: a new public address the user typed may be saved for later, only if they choose to (never required, never
  // asked again for an address already saved or declined here). Saving is independent of this proposal and authorizes nothing.
  const offered = recipientOfferFor(actions, saved.addresses, state, env, language);
  if (offered) return withAdaptation(withLearning({ reply: { ...proposed.reply, offer: { text: a.recipientOffer(offered.short), options: [a.recipientSaveOption, a.recipientNotNowOption] } },
    next: { ...proposed.next, recipientOffer: offered.offer } }, env, [], used), env, mergeAdaptations(clarifiedAdaptation(readings, request), inferredUse(readings)));
  // A word FloFi asked about and the user answered is adapted for the rest of the conversation; every reading FloFi made on its own is reported.
  return withAdaptation(withLearning(proposed, env, [], used), env, mergeAdaptations(clarifiedAdaptation(readings, request), inferredUse(readings)));
}
function stopped(outcome: Exclude<CopilotOutcome, { kind: 'PROPOSAL' }>, intent: CopilotIntentV2, state: CopilotConversation, env: CopilotEnvironment, m: CopilotCopy,
  extras: Extras = {}, readNotes: readonly string[] = [], /** The step of a request of several this is about. */ at?: number): Result {
  if (outcome.kind === 'UNSUPPORTED' || outcome.kind === 'REJECTED') {
    if (outcome.missing?.length) {
      const draft: Draft = { intent, grounding: segmentText(state), expected: outcome.missing, validated: validatedDraftFields(intent, segmentText(state)), options: [], amountFill: false, snapshot: snapshotOf(env), extras };
      // How FloFi read a misspelled word is shown here too: the stored draft counts that reading as seen.
      const value = reply(outcome.kind === 'REJECTED' ? 'FAILED' : 'UNSUPPORTED', outcome.message, { ...outcome.code ? { code: outcome.code } : {}, ...readNotes.length ? { notes: [...readNotes] } : {} });
      return { reply: value, next: { ...state, draft, transcript: bounded([...state.transcript, { role: 'assistant', text: outcome.message }]) } };
    }
    return outcome.kind === 'UNSUPPORTED' ? refused(state, m, outcome.message) : failed(state, m, outcome.message);
  }
  // Flofi's question for the other pool token's maximum (a position funded by a swap's output) is answered by a bare amount.
  const otherToken = outcome.deposit;
  // BUILD-CHAT-LEARNING-001: a glossary suggestion for a mainnet only puts that option first, with a note; the user still picks.
  const followOn = intent.kind === 'ACTION' && outcome.missing.includes('network') && !extras.target && !extras.planned &&
    !mentionedNetworks(segmentText(state)).length ? followOnClarification(intent.action, intent.language, env) : null;
  const original = outcome.options.filter(option => publicText(option) !== null);
  const options = followOn?.network ? [followOn.network, ...original.filter(option => option !== followOn.network)] : original;
  const suggested = withSuggestion(state, env, options, intent.language);
  // BUILD-P1: "Try again" after a pool read FloFi could not make resolves the same request again (locally; the surface reads the pool once more).
  const retry: Draft['options'] = suggested.options.includes(m.retryOption) ? [{ label: m.retryOption, fill: { kind: 'EXTRAS', extras: {} } }] : [];
  // BUILD-P1: once FloFi has asked for the range, the answer alone decides it (see `Grounding.rangeAsked`).
  const kept: Extras = outcome.code === 'COPILOT_RANGE_REQUIRED' ? { ...extras, rangeAsked: true } : extras;
  // BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: each lending button settles its choice for the step it is about (never a value the model writes).
  const step = extras.lendingStep ?? 0;
  const lendingFills: Draft['options'] = (outcome.lendingChoices ?? []).map(item => ({ label: item.label,
    fill: { kind: 'EXTRAS', extras: { ...kept, lending: { ...kept.lending, [step]: { ...kept.lending?.[step], ...item.choice } } } } }));
  // One step of several waits for its own amount only: the same question as a request of one step.
  const several = intent.kind === 'COMPOSITION' && at !== undefined && extras.typed && outcome.missing.length === 1 && outcome.missing[0] === 'amount' ? intent.actions[at] : undefined, amountOf = several && several.type !== 'LIQUIDITY' ? several : null;
  const draft: Draft = { intent, expected: outcome.missing, validated: validatedDraftFields(intent, segmentText(state)),
    options: [...lendingFills, ...actionFills(intent, outcome.missing, suggested.options).filter(fill => !lendingFills.some(item => item.label === fill.label)), ...retry], snapshot: snapshotOf(env), extras: kept,
    amountFill: intent.kind === 'ACTION' && outcome.missing.includes('amount') && intent.action.type !== 'LIQUIDITY' || amountOf !== null,
    ...amountOf ? { amountStep: at!, ...shareAsked(amountOf, state, extras, at) ? { relative: shareAsked(amountOf, state, extras, at)! } : {} } : {},
    // The relative amount must be about the very token FloFi asks the amount of ("todo o USDC" for a USDC question; never "toda a Base").
    // The newest user turn that states one wins ("metade do meu USDC", then "não, todo o USDC": all of it).
    ...intent.kind === 'ACTION' && outcome.missing.length === 1 && outcome.missing[0] === 'amount' && shareAsked(intent.action, state, extras)
      ? { relative: shareAsked(intent.action, state, extras)! } : {},
    ...otherToken && outcome.missing.includes('amount') ? { depositFill: otherToken } : {}, ...suggested.suggestion ? { suggestion: suggested.suggestion } : {} };
  return question(state, m, outcome.question, suggested.options, draft, [...readNotes, ...suggested.notes, ...followOn ? [followOn.note] : []],
    { ...outcome.code ? { code: outcome.code } : {}, ...outcome.pool ? { pool: outcome.pool } : {}, ...outcome.lendingRead ? { lendingRead: outcome.lendingRead } : {} });
}

/** The share of the balance the open amount is: what the agent typed, computed when the token is known, or without one the newest the person's words state. */
function shareAsked(action: CopilotAction, state: CopilotConversation, extras: Extras, at = 0): RelativeAmount | null {
  const asset = inputAssetOf(action), network = inputNetworkOf(action), typed = stepTyped(extras, at), share = typed.ofStep ? undefined : typed.share;
  if (!extras.typed) return newestRelative(state, asset);
  const source = share && asset && network && network !== 'OTHER' ? amountSource({ asset, network: network as CopilotNetworkId }) : null;
  return share && source ? walletShare(share, source.decimals) : null;
}
function followOnClarification(action: CopilotAction, language: CopilotLanguage, env: CopilotEnvironment) {
  const kinds = { TRANSFER: 'transfer', SUPPLY: 'supply', REPAY: 'repay', BORROW: 'borrow', WITHDRAW: 'withdraw', SWAP: 'swap', LIQUIDITY: 'pool' } as const;
  const kind: CryptoAction | undefined = kinds[action.type as keyof typeof kinds];
  if (!kind || kind === 'pool') return null;
  const suggestion = followOnSelection(env.workflow, kind, activeNetworkScope() === 'PUBLIC_MAINNET' ? 'mainnet' : undefined);
  if (!suggestion) return null;
  const match = suggestion.selection && networkIdentity(suggestion.selection.network);
  const network = match?.copilot && copilotNetworksFor(kind, env.agentRollout).includes(match.copilot) ? match.name : null;
  if (suggestion.issue === 'ambiguous') return null;
  if (!network || !suggestion.selection) return { note: language === 'PT'
    ? 'A rede de destino do passo anterior não está disponível para esta ação. Escolha uma rede compatível.'
    : 'The previous step’s output network is unavailable for this action. Choose a supported network.' };
  if (suggestion.issue === 'asset') return { network, note: language === 'PT'
    ? `O passo anterior termina em ${network}. Escolha um ativo compatível com esta ação.`
    : `The previous step ends on ${network}. Choose an asset supported by this action.` };
  return { network, note: language === 'PT' ? `O passo anterior entrega ${suggestion.selection.from} em ${network}.`
    : `The previous step delivers ${suggestion.selection.from} on ${network}.` };
}
/** The ecosystem whose addresses a Copilot network receives (EVM or Solana), or null when the network is not known. */
const copilotNetworkEcosystem = (network: CopilotNetwork | null | undefined): 'EVM' | 'SOLANA' | null =>
  network && network !== 'OTHER' ? networkOfCopilot(network).family === 'solana' || /^SOLANA/.test(network) ? 'SOLANA' : 'EVM' : null;
/**
 * BUILD-FLOFI-UNIFIED-COPILOT-001: the saved recipient a request names, for its empty destination (a send's recipient, a bridge's destination
 * wallet). Exactly one name selects one address; several names, or part of a name, is a question; an address of the other ecosystem than the
 * destination network is refused with the reason (a send cannot cross ecosystems: that is a bridge). The model never sees the name or address.
 * BTC-NATIVE-001: a saved Bitcoin address is never filled into a send or a bridge (with or without a network): it is refused with the way to pay it
 * (Buy Bitcoin), and it is never offered among the candidates of a question.
 */
function savedRecipientFor(actions: readonly CopilotAction[], state: CopilotConversation, env: CopilotEnvironment, language: CopilotLanguage, intent: CopilotIntentV2,
  extras: Extras, scope: string, carried: ReadonlySet<CarriedField>, maskedText: string):
  { readonly actions: readonly CopilotAction[]; readonly addresses: readonly string[]; readonly notes: readonly string[]; readonly id: string | null } | { readonly result: Result } {
  const none = { actions, addresses: [] as string[], notes: [] as string[], id: null };
  const recipients = env.recipients ?? [], a = ASSIST_COPY[language], m = copilotCopy(language);
  // A recipient picked from FloFi's own buttons (or resolved earlier in this request) must still be in this account's list: otherwise the request
  // is stale and nothing falls back to matching other names.
  const picked = extras.savedRecipient ? recipients.find(recipient => recipient.id === extras.savedRecipient) ?? null : null;
  if (extras.savedRecipient && !picked) return { result: failed(closeSegment(state), m, a.recipientStale) };
  if (!recipients.length) return none;
  // "Para mim" / "to my wallet" is the connected owner wallet: a saved name never replaces it.
  if (!picked && SELF_RECIPIENT.test(scope)) return none;
  const mention = picked ? { kind: 'ONE' as const, recipient: picked } : matchSavedRecipients(scope, recipients);
  if (mention.kind === 'NONE') return none;
  const fillable = actions.filter(action => action.type === 'TRANSFER' || action.type === 'BRIDGE');
  if (!fillable.length) return { ...none, notes: mention.kind === 'ONE' ? [a.recipientNotUsed(mention.recipient.label)] : [] };
  // "Which one?": each saved name is a button that picks exactly that recipient for the same request (its step, edit and values are kept). Only
  // EVM and Solana recipients can be such a destination; when every candidate is a Bitcoin address, the request is refused as for one.
  if (mention.kind === 'CHOOSE') { const fit = mention.candidates.filter(recipient => recipient.ecosystem !== 'BITCOIN');
    if (!fit.length) return { result: refused(state, m, a.recipientBitcoin(mention.candidates[0]!.label)) };
    const labels = fit.map(recipient => recipient.label);
    const asked = question(state, m, a.recipientChoose(labels), labels, { intent, expected: ['recipient'], options: fit.map(recipient =>
      ({ label: recipient.label, fill: { kind: 'EXTRAS' as const, extras: { ...extras, savedRecipient: recipient.id } } })), amountFill: false, snapshot: snapshotOf(env), extras });
    return { result: { ...asked, reply: { ...asked.reply, verbatimOptions: true } } }; }
  const chosen = mention.recipient;
  if (chosen.ecosystem === 'BITCOIN') return { result: refused(state, m, a.recipientBitcoin(chosen.label)) };
  const ecosystem = SAVED_RECIPIENT_ECOSYSTEM_NAME[chosen.ecosystem];
  const same = (address: string | null) => address !== null && (chosen.ecosystem === 'EVM' ? address.toLowerCase() === chosen.address : address === chosen.address);
  // The ecosystem is enforced against a network the user named (outside saved names) or one carried from the step; a network only the model
  // guessed is asked instead, and the recipient waits by id until then.
  const named: readonly string[] = mentionedNetworks(maskedText);
  // Only the request's final send or bridge goes to the saved recipient ("bridge to Arbitrum, then send to Ana": the bridge stays with the owner).
  const last = actions.reduce((at, action, index) => (action.type === 'TRANSFER' || action.type === 'BRIDGE') && (action.recipient === null || same(action.recipient)) ? index : at, -1);
  if (last < 0) return { ...none, notes: [a.recipientNotUsed(chosen.label)] };
  const filled: CopilotAction[] = [];
  for (const [index, action] of actions.entries()) {
    if (index !== last || (action.type !== 'TRANSFER' && action.type !== 'BRIDGE')) { filled.push(action); continue; }
    const network = action.type === 'TRANSFER' ? action.network : action.destinationNetwork;
    const known = network && network !== 'OTHER' && (named.includes(network) || carried.has(action.type === 'TRANSFER' ? 'network' : 'destinationNetwork'));
    const wanted = copilotNetworkEcosystem(network);
    if (wanted && wanted !== chosen.ecosystem) {
      if (known) return { result: refused(state, m, a.recipientWrongEcosystem(chosen.label, ecosystem, COPILOT_NETWORK_LABEL[network as Exclude<CopilotNetwork, 'OTHER'>],
        action.type === 'BRIDGE')) };
      filled.push({ ...action, recipient: null } as CopilotAction); continue;
    }
    filled.push({ ...action, recipient: chosen.address } as CopilotAction);
  }
  return { actions: filled, addresses: [chosen.address], notes: [a.recipientNamed(chosen.label, ecosystem, chosen.address)], id: chosen.id };
}
/** The optional save offer for a public address the user typed in this request (not a saved one, not already saved, not declined here). */
function recipientOfferFor(actions: readonly CopilotAction[], savedAddresses: readonly string[], state: CopilotConversation, env: CopilotEnvironment, language: CopilotLanguage):
  { readonly offer: RecipientOffer; readonly short: string } | null {
  if (!env.recipientWrites) return null;
  for (const action of actions) {
    if ((action.type !== 'TRANSFER' && action.type !== 'BRIDGE') || !action.recipient || savedAddresses.includes(action.recipient)) continue;
    const ecosystem = ecosystemOfAddress(action.recipient), address = ecosystem ? savedRecipientAddress(ecosystem, action.recipient) : null;
    if (!ecosystem || !address || !groundedAddress(segmentText(state), action.recipient)) continue;
    // BTC-NATIVE-001: never offered as another ecosystem than the step's destination network (a Bitcoin address is never a send's or bridge's here).
    const wanted = copilotNetworkEcosystem(action.type === 'TRANSFER' ? action.network : action.destinationNetwork);
    if (ecosystem === 'BITCOIN' || (wanted && wanted !== ecosystem)) continue;
    if ((env.recipients ?? []).some(recipient => recipient.ecosystem === ecosystem && recipient.address === address) || (state.recipientDeclined ?? []).includes(address)) continue;
    const pt = language === 'PT';
    // A neutral suggestion: a typed address may be anyone's, so FloFi never proposes a name that calls it the user's own wallet.
    const tail = `${address.slice(0, 4)}…${address.slice(-4)}`;
    const suggestion = ecosystem === 'SOLANA' ? (pt ? `Destinatário Solana ${tail}` : `Solana recipient ${tail}`) : (pt ? `Destinatário EVM ${tail}` : `EVM recipient ${tail}`);
    return { offer: { address, ecosystem, suggestion: (env.recipients ?? []).some(recipient => recipientLabelKey(recipient.label) === recipientLabelKey(suggestion)) ? null : suggestion,
      naming: false }, short: `${address.slice(0, 6)}…${address.slice(-4)}` };
  }
  return null;
}
/** Defense in depth, then the editor preview: an unappliable or empty edit is explained instead of shown as a proposal. */
function propose(state: CopilotConversation, env: CopilotEnvironment, command: Command, sentence: string, text: string, notes: readonly string[], label: string,
  learned: { readonly readings: readonly ProposalReading[]; readonly request: string } | null = null): Result {
  const m = copilotCopy(state.language);
  if (!COPILOT_V2_COMMANDS.has(command.type) || command.source !== 'CHAT' || command.baseRevision !== env.workflow.revision || !commandIsValid(command))
    return failed(state, m, copilotRejection('COPILOT_COMMAND_MISMATCH', state.language).message);
  const preview = previewOf(env, command);
  if (preview.error) return failed(state, m, copilotRejection(preview.error.split(':')[0]!.trim(), state.language).message);
  // BUILD-FLOFI-MAINNET-PRODUCT-001: the public product never proposes a step on a test network (and never moves one to a mainnet itself).
  const introduced = introducedTestNetworks(env.workflow, preview.workflow, activeNetworkScope());
  if (introduced.length) return refused(state, m, testNetworkMessage(introduced));
  // A position-management proposal may leave the IR as it is (the workflow already holds that position's step): Apply still prepares the operation.
  const unchanged = command.type !== 'MANAGE_SOLANA_POSITION' && command.type !== 'MANAGE_LIQUIDITY_POSITION' && (preview.workflow === env.workflow || (command.type === 'AUTHOR_LENDING' && lendingDetails(env.workflow) !== null &&
    JSON.stringify(lendingDetails(preview.workflow)) === JSON.stringify(lendingDetails(env.workflow))));
  if (unchanged) return refused(state, m, m.refusal.NO_CHANGE(label));
  return terminal(recordProposal(state, env, command, sentence, learned), reply('PROPOSAL', text, { notes: [...new Set(notes)], command, sentence }),
    COPILOT_TRANSCRIPT.proposed + sentence);
}

/** Replace the provisional single-step proposal before publishing it. Keep only the selected steps in conversational memory. */
export function proposeHoldingSequence(result: AgentTurnResult, env: CopilotEnvironment, command: Command, sentence: string, /** How each step pays its network, when it is known. */ ways: readonly FeeWay[] | null = null): AgentTurnResult {
  const { next } = result, language = next.language, c = intelligenceCopy(language);
  const state = { ...next, referents: next.referents.filter(item => item.command !== result.reply.command), transcript: next.transcript.slice(0, -1) };
  const steps = changedSteps(env, command);
  if (steps.length === 1 && command.type === 'ADD_UNIVERSAL_BRIDGE') {
    const selected = sealed(propose(state, env, command, sentence, stepSummary(steps[0]!, language), [], copilotCopy(language).subject.request), env);
    return selected.reply.command === command ? withStepFee({ ...selected, reply: { ...selected.reply, ...keptForSurface(result.reply) } }, ways?.[0] ?? null) : refuseFunding(result, env, []);
  }
  if (steps.length !== 2) return result;
  const text = [c.goalIntro(2), ...steps.map((step, index) => c.goalStep(index + 1, stepSummary(step, language))), c.sequenceInterpreted].join(' ');
  const selected = sealed(propose(state, env, command, sentence, text, [c.goalReasons.FUNDED_BY_PREVIOUS_STEP, c.goalReasons.EACH_STEP_REVIEWED, c.goalReasons.REAL_FUNDS, STEP_COPY[language].second, ...ways ? feeNotes(ways, networkLines(ways), language) : [SOURCE_COPY[language].networkFees]],
    copilotCopy(language).subject.request), env);
  return selected.reply.command === command ? { ...selected, reply: { ...selected.reply, ...keptForSurface(result.reply), ...ways ? costsOf(ways, networkLines(ways)) : {} } } : result;
}
