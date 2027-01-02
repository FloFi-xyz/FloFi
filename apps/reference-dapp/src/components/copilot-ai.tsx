// SPDX-License-Identifier: AGPL-3.0-only
'use client';
import { chatTransferMessage } from '../domain/transfer-message';
import { setPendingChatMessage } from '../state/transfer-message-draft';
import { FLOFI_WELCOME, FLOFI_WELCOME_COMMANDS, FLOFI_WELCOME_REPLAY } from '../domain/assistant-welcome';
import { translate, useLocale } from '../i18n/locale';
import { providerCredit, RichReply } from './copilot-rich-text';
import { ProviderMark } from './brand-icon';

import { useCallback, useEffect, useRef, useState } from 'react';
import { copilotAgent, copilotInterpret, copilotTurnReport, copilotStatus } from '../app/copilot-action';
import { nextStreamView, streamCopilotAgent, streamedNames, type CopilotStreamView } from '../state/copilot-agent-stream';
import { interpretedOf, turnMetrics } from '../domain/intelligence/turn-metrics';
import { pageRead } from '../app/page-reads';
import { learningApply, learningFeedback, learningObserve, learningStatus } from '../app/learning-action';
import { nativeCoinOf } from '../domain/network-registry';
import { learningCopy } from '../domain/copilot-learning-copy';
import type { LearningStatusView } from '../learning/web-actions';
import { LEARNING_CHANGED } from './wallet-proof';
import type { Command } from '../domain/commands';
import { amountBalance, amountSource, workflowTouches, type AwaitingAmount } from '../domain/amount-shortcuts';
import { emptyWorkflow, isPreparedWorkflow, type Workflow, isEmptyDraft } from '../domain/initial-workflow';
import { preparedAmounts, privateAmounts, type PreparedAmounts } from '../domain/intelligence/operational-state';
import { chainStatus } from '../domain/artifact-chain';
import { buildCopilotFacts, simulationFlowOf, type CopilotFacts, type SimulationFlow } from '../domain/copilot-answers';
import { assistantSimulation } from '../domain/assistant-facts';
import type { LifecycleView } from '../domain/conversation-lifecycle';
import { estimateGoalStep, goalPrices } from '../state/build-estimate';
import { bestHoldingSequence } from '../domain/intelligence/goal-routing';
import { chooseDeposit, depositMarketIds, only } from '../domain/deposit-choice';
import { chooseLoan, loanMarketIds, loanPlaces } from '../domain/lending-choice';
import { poolNetworks } from '../domain/pool-choice';
import { insideAccount } from '../domain/kamino-account';
import { holdingFees, bridgeSource, bridgeBalance, fundingSpend, fundSpend, spendWithin, stepFee, stepFeeIn, type FeeContext, type FundingOutcome, type FundingSpend } from '../domain/funding-plan';
import type { FeeWallet } from '../domain/network-fees';
import type { WalletPortfolio } from '../domain/wallet-portfolio';
import { rememberPlan } from '../state/plan-costs';
import { nativeReserveOf } from '../domain/native-reserve';
import { editorNetworkFeeFacts, editorWorkflowRunAvailability } from '../app/editor-run-action';
import { recalledText } from '../domain/portfolio-chat';
import { mentionsOwnFunds, portfolioSubjectOf } from '../domain/portfolio-intent';
import { applyMarketPatch, marketPatchOf } from '../domain/market-agent-context';
import { backtestMemoryOf } from '../domain/backtest-scenario';
import { openAutomationCard, openAutomationCards, type ChatMessage } from '../domain/chat-message';
import { answerDeposit, answerLoan, answerPool, depositAsked, loanAsked, placeAsked, poolAsked, refuseAccount, refuseOver, financialIntentOf, refuseShort, shareUnread, askedBeside, answerAgentAsk, automationReplaced, DRAFT_DISMISSED, askedLine, bounded, contactsNamed, failureText, limitAsked, keptFromModels, keptInstead, localReadFallback, noteSurfaceReply, optionChosen, requestsPrivacy, resolveSourceAsked, resolveStepCap, resolveWalletShare, sourceAsked, stepQuoteAsked, draftAsStands, restNotDone, proposeFunding, proposeWithin, refuseLimit, refuseUnpaid, withStepFee, proposeHoldingSequence, refuseFunding, unfunded, automationCreated, automationDismissed, automationZoned, awaitingAmount as engineAwaitingAmount, awaitingNetwork as engineAwaitingNetwork, closeSegment, contextChange, emptyConversation, finishAgentTurn, finishTurn, observeWorkflow, phraseAgentOutcome, proposalApplied, recordProposal, startTurn, asksPortfolio, asksYields, asksGuardians, guardianCardsShown, guardianChosenTurn, guardiansSaved, needsWallets, portfolioKeyOf, portfolioOnlyTurn, withBalanceAmount, withContactsNamed, withRecall,
  type NamedContact, type PendingTurn, type PortfolioReadResult, type TurnStart, type AgentTurnResult, type CopilotConversation, type CopilotEnvironment, type CopilotReply, type CopilotResultV2, type CopilotVerified, type ReplyLearning } from '../domain/copilot-conversation';
import { COPILOT_AGENT_LIMITS, type CopilotAgentRequest, type CopilotAgentResult, type NotRunKind, type SurfaceAsk } from '../domain/copilot-agent';
import type { AccountAskContext } from '../state/copilot-account';
import { afterCorrection, needsDone, opensPlan, places, redirects, STARTS_ONE, stepKey, turnParts, type TurnPart } from '../domain/agent-turn-order';
import { callNetworks, repeatsPlan, same as sameRule } from '../domain/automation-rules';
import { planNow } from '../state/copilot-plan';
import type { AutomationInput } from '../automations/definition';
import { copilotCopy } from '../domain/copilot-messages';
import { amongAmounts, derivedAmountsOf, planChanged, privateAmountsOf } from '../state/derived-amounts';
import { languageChosenIn } from '../state/chat-language';
import { withoutIdentifiers } from '../domain/copilot-asset-intent';
import { amountReadings } from '../domain/written-number';
import type { SavedRecipient } from '../domain/saved-recipients';
import { namesSavedRecipient, rebindCopilot, restorableCopilot, restoredCopilot, snapshotOf, UNBOUND_SNAPSHOT, type ContextSnapshot, type CopilotBinding,
  type RestorableCopilot } from '../domain/copilot-conversation';
import { solanaLiquidityPositions, solanaLiquidityPrice } from '../app/solana-liquidity-action';
import { solanaMainnetLiquidityPrice } from '../app/solana-mainnet-liquidity-action';
import { meteoraLiquidityPrice } from '../app/meteora-liquidity-action';
import { catalogLiquidityPrice } from '../app/uniswap-liquidity-action';
import { POOL_READS_PER_TURN, type PoolPriceRead } from '../domain/pool-range';
import { POOL_READ_TIMEOUT_MS, poolReader } from '../state/copilot-pool-reads';
import { LENDING_READS_PER_TURN, lendingReader } from '../state/copilot-lending-reads';
import { compareSolanaLendingAction, readSolanaLendingPositionsAction } from '../app/solana-lending-action';
import type { CopilotLendingFacts } from '../domain/solana-lending-copilot';
import { monitorNetworkNames } from '../domain/market-monitoring-chat';
import { MARKET_READS_PER_TURN, marketReader, portfolioReader, walletsWait, type PortfolioBitcoin } from '../state/copilot-market-reads';
import { loadPortfolioSnapshot } from '../state/portfolio-snapshot';
import { askYields, yieldReader } from '../state/copilot-yield-reads';
import { conditionMarkets } from '../app/automation-reads';
import { CONDITION_READS_PER_TURN, conditionReader, type ConditionReadFacts } from '../state/copilot-condition-reads';
import { aboutOwnWallet } from '../domain/condition-chat';
import { isAutomationHandoff } from '../domain/automation-link';
import { guardianMemoryOf, GUARDIAN_READS_PER_TURN, type GuardianFacts } from '../domain/guardian-chat';
import type { GuardianCard, GuardianThen } from '../domain/guardian-card';
import { guardianReader } from '../state/copilot-guardian-reads';
import { guardiansSnapshot } from '../app/guardian-reads';
import { guardianHistory, prepareGuardian } from '../app/guardian-action';
import { readOf, yieldContextOf, YIELD_READS_PER_TURN, type YieldFacts, type YieldRead } from '../domain/yield-chat';
import { discoverMarketAction, researchTokenAction } from '../app/market-intelligence-action';
import { analyzePortfolioAction } from '../app/portfolio-intelligence-action';
import type { CopilotMarketFacts } from '../domain/market-intelligence-chat';
import { activeNetworkScope } from '../domain/network-scope';
import { reconciledRemaining } from '../domain/copilot-reconciled-context';
import { liquidityRemovalNamed, mergeLiquidityFacts, positionOwnersKey, positionScanFacts, POSITION_FACT_LIMITS, type CopilotLiquidityFacts,
  type CopilotPositionWallet } from '../domain/copilot-positions';
import type { LiquidityPositionView } from '../domain/liquidity-positions';
import { useSolanaComposition } from '../state/solana-composition-store';
import { workflowSteps } from '../domain/workflow-steps';
import { ensureCopilotCatalogs } from '../state/copilot-catalogs';
import { loadSavedRecipients, saveRecipientReference, savedRecipientsSnapshot, useSavedRecipients, type SavedRecipientsState } from '../state/saved-recipients-store';
import { ASSIST_COPY } from '../domain/copilot-assist';
import { accountProblem } from '../domain/account-action-text';
import { SESSION_OVER } from '../state/copilot-account-actions';
import { accountMessage } from './account/account-messages';
import type { CopilotMode } from '../server/copilot-service';
import { useBuild009Wallet } from '../state/build009-wallet-store';
import { useWorkflowCapability } from '../state/capability-store';
import { useJupiter } from '../state/jupiter-store';
import { useLending } from '../state/lending-store';
import { usePublicTestnet } from '../state/public-testnet-store';
import { useRobinhoodTransfer } from '../state/robinhood-transfer-store';
import { useRouter } from '../state/router-store';
import { useSolanaLiquidity } from '../state/solana-liquidity-store';
import { useSupply } from '../state/supply-store';
import { useUniswapLiquidity } from '../state/uniswap-liquidity-store';
import { useWorkflow } from '../state/workflow-store';
import { useProductBootstrap } from '../state/product-bootstrap';
import { chatActionVariant } from '../domain/chat-action-variant';

/**
 * BUILD-COPILOT-001: AI interpretation for the Copilot panel, kept apart from the panel itself. Text the exact grammar
 * does not recognize goes to the server-side interpreter; its untrusted intent becomes a proposal only through
 * `copilotIntentToCommand` (exact grammar) and the existing `propose`. Applying stays an explicit user action, and
 * any workflow change while the interpreter runs discards its answer.
 *
 * BUILD-COPILOT-002: the hook drives the pure conversation engine. It hands the engine a read-only snapshot of state
 * Flofi already holds (canonical IR, pending proposal, lint review, capability blockers, the active flow's own record)
 * and passes at most one resulting Command to `propose`. It never dispatches, signs, simulates or executes.
 *
 * BUILD-CHAT-LEARNING-001: when the deployment enables learning, the hook also loads this browser's learning context (its proven wallet's
 * own memory and the active global glossary, from the server), performs a memory action only after the user's own click or statement, and
 * reports content-free feedback (reply kinds, signals, proposal applied/dismissed). Learning off or unavailable: exactly the previous behaviour.
 *
 * BUILD-CHAT-LEARNING-002: learning is invisible. The hook tells the engine when the user applied a Copilot proposal and when the workflow changed
 * outside the chat (the canvas), and hands the server the engine's observations about the user's words — only when persistent automatic learning
 * is permitted for the proven wallet (the server checks again) — with a random id of this conversation and the request's ordinal, never text.
 *
 * BUILD-FLOFI-CONVERSATIONAL-001: with `direct`, the hook no longer hands a Command to `propose`: the FloFi chat commits the validated command to
 * the canonical workflow itself (`commitChatCommand`) and tells the hook through `committed`, so referents and learning treat it as an applied
 * proposal. The hook still never dispatches, signs, simulates or executes.
 */
type LearningNamespace = 'eip155' | 'solana';
type FeedbackEvent = { readonly kind: string; readonly outcome?: string; readonly language?: string | null; readonly privateEntries?: number; readonly globalEntries?: number;
  readonly knowledgeVersion?: number | null };
export type { CopilotReply };
type Record_ = { readonly record?: unknown; readonly run?: unknown; readonly retired: boolean } | null;
/** A random id of this browser conversation (it only lets the server count a request once; it identifies nobody). */
const conversationId = () => typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function' ? crypto.randomUUID()
  : `c${Date.now().toString(36)}${Math.random().toString(36).slice(2, 12)}`;
const TERMINAL: ReadonlySet<string> = new Set(['PROPOSAL', 'AUTOMATION_PROPOSAL', 'AUTOMATION_MANAGE', 'ANSWER', 'UNSUPPORTED', 'FAILED']);
const authorized = (value: unknown) => {
  const record = value as { authorization?: unknown; reviewedManifestHash?: unknown } | null;
  return Boolean(record && (record.authorization || record.reviewedManifestHash));
};

/** BUILD-FLOFI-AI-ORCHESTRATION-001: the message was not given to a model, because the page does not know the names of the person's contacts. */
const CONTACTS_UNREAD = 'COPILOT_CONTACTS_UNREAD';
/** BUILD-FLOFI-PRODUCT-FIX-003 (P05): provider failures after which the same message may simply be sent again (never a refusal or a validation). */
const TRANSIENT_FAILURES: ReadonlySet<string> = new Set(['COPILOT_TIMEOUT', 'COPILOT_UPSTREAM_UNAVAILABLE', 'COPILOT_BUSY', CONTACTS_UNREAD]);
const SEND_AGAIN: ReadonlySet<string> = new Set([translate('EN', 'Send again'), translate('PT', 'Send again')]);

// ── BUILD-FLOFI-AI-ORCHESTRATION-001: what the chat gives to one turn, and what it does for one ─────────────────────────────────────────────
/** The code of a reply with nothing left to show: each thing the message asked for was shown as it was done (`CopilotTurnSurface`). */
export const COPILOT_TURN_SHOWN = 'COPILOT_TURN_SHOWN';
/** What the chat has for an ask it does itself. All of it is the person's own and stays in this page. */
export type CopilotAskGiven = Required<Pick<AccountAskContext, 'words' | 'masks' | 'tokens'>> & { /** The message, as it was read. */ readonly text: string; /** Nothing of the turn was answered before this. */ readonly first: boolean;
  /** The Guardian cards that are still on screen. */ readonly cards: readonly GuardianCard[] };
/** What became of it. `recall`: the line the history keeps, null when nothing was said. `moved`: it opened another plan and the same conversation goes on. `left`: another conversation is on screen. */
export type CopilotAskDone = { readonly done: boolean; readonly recall: string | null; readonly moved?: boolean | undefined; readonly left?: boolean | undefined };
/** The chat's part of a turn that asks for several things, or for something it does itself. */
export type CopilotTurnSurface = {
  /** Shows an answer that others follow, as its own message, and does what it asks for. Whether that was done. */ readonly reply: (reply: CopilotReply) => Promise<boolean>;
  /** A new operation can be put in a plan of its own beside the one shown. */ readonly keepsApart?: boolean;
  /** The person's account, a guided flow or a saved automation. */ readonly run: (ask: SurfaceAsk, given: CopilotAskGiven) => Promise<CopilotAskDone> };
export type CopilotTurn = {
  /** The message is an action: a pressed button, exactly an option FloFi offers now, an exact command (`CopilotEnvironment.structured`). */ readonly structured?: boolean;
  /** It is the figure of a balance button, which no model is told. */ readonly balance?: boolean; readonly surface?: CopilotTurnSurface;
  /** The empty workflow a new operation is read against when it belongs to one of its own; null when it belongs to the plan shown. `placement`: which one the person meant, when they said. */ readonly apart?: (placement: 'NEW' | 'CONTINUE' | undefined) => Workflow | null };
/** Whether a reply only says what FloFi has to read before it can answer. */
const asksRead = (reply: CopilotReply): boolean => Boolean(reply.portfolioRead || reply.yieldRead || reply.marketRead || reply.conditionRead || reply.guardianRead || reply.lendingRead || reply.pool);
/** One thing of a message that could not be read. The others go on. */
const unread = (language: 'EN' | 'PT'): CopilotReply => ({ kind: 'FAILED', text: failureText('COPILOT_UPSTREAM_UNAVAILABLE', language), notes: [], options: [], recall: UNREAD_RECALL });
const UNREAD_RECALL = 'Flofi could not read what it needed for that, and said so.', CUT_RECALL = 'Flofi said that the answer was cut short.', STOPPED_RECALL = 'The user stopped the answer here. Anything asked for that is not said to be done was not done.';

/** How long a message waits for the account's contacts: to be read again, and to be read at all when this page never had them, which is what keeps their names from a model. */
const CONTACTS_AGAIN_MS = 2_500, CONTACTS_FIRST_MS = 6_000;
/** How long a request that is complete waits for the balance it leaves from (BUILD-FLOFI-UFA-004). Later than this it is proposed without having been looked at. */
const FUNDING_READ_MS = 5_000, FUNDING_KEPT_MS = 30_000;
/** What the quotes of a compared deposit must have left to be shown as its plan. Its Review quotes every step again. */
const CHOSEN_LEFT_MS = 5_000;
/** The most markets one read asks for by their ids (`yieldReadOf`). */
const LOAN_MARKETS = 20;
/** The amounts of one request FloFi reads by itself in a message (a request has eight steps at most), and how long it waits for the quote of one step. */
const OPEN_AMOUNTS_PER_TURN = 8, STEP_QUOTE_MS = 6_000;
/** What network fees are worked out with may take this long. */
const FEE_READ_MS = 2_500;
/** What a read answered, or null when it failed or took longer than this. */
const inTime = async <T,>(work: Promise<T>, ms: number): Promise<T | null> => { let timer: ReturnType<typeof setTimeout> | undefined; try { return await Promise.race([work, new Promise<null>(late => { timer = setTimeout(() => late(null), ms); })]); } catch { return null; } finally { clearTimeout(timer); } };
const balanceIn = (kept: WalletPortfolio, spend: FundingSpend, asset: string): bigint | null => { const source = amountSource({ asset, network: spend.network.copilot! }), balance = source && amountBalance(kept, source); return balance?.kind === 'READY' ? balance.units : null; };
/** What the wallet has to pay the network fee of this step with. */
const feeWalletOf = (kept: WalletPortfolio, spend: FundingSpend): FeeWallet => ({ native: balanceIn(kept, spend, nativeCoinOf(spend.network.chain)?.symbol ?? ''),
  tokens: ['USDC', 'USDT'].flatMap(symbol => { const source = amountSource({ asset: symbol, network: spend.network.copilot! }), free = balanceIn(kept, spend, symbol); return source?.address && free !== null ? [{ address: source.address, symbol, decimals: source.decimals, free }] : []; }) });
const opensAccount = (kept: WalletPortfolio, spend: FundingSpend): boolean => spend.output !== null && spend.output.network === spend.network && balanceIn(kept, spend, spend.output.symbol) === 0n;
/** Whether the page knows who the contacts of `scope` are: a list, even one read a while ago, or the answer that there is none. A session that ended says nothing of the account the page was loaded for. */
const contactsKnown = ({ status, recipients, none }: SavedRecipientsState, scope: string | null): boolean => status === 'READY' || status === 'UNAVAILABLE' || status === 'SIGNED_OUT' && !scope || recipients.length > 0 || none === true;
/** The list as the page of `scope` may use it: one read for another account, or without saying for which, is nobody's here ("Ana" is not theirs), as one that was never read. */
const contactsOf = (scope: string | null, list = savedRecipientsSnapshot()): SavedRecipientsState => !scope || list.scope === scope || list.status !== 'READY' && !list.recipients.length && !list.none ? list
  : { status: list.status === 'READY' ? 'IDLE' : list.status, recipients: [], code: list.code };

const TYPED = Object.freeze({ structured: false, balance: false });
export function useCopilotInterpreter({ direct = false, interfaceLanguage, lifecycle, account }: { direct?: boolean;
  /** P0 approved UX: the interface language (the fallback when a turn names no reply language; absent: the language of the message, as before). */
  interfaceLanguage?: 'EN' | 'PT';
  /**
   * BUILD-FLOFI-PRODUCT-RELIABILITY-REVENUE-001 (A05): the chat's lifecycle view — the same selected-runtime simulation its Review card and the
   * Simulate panel show. When present, the engine's simulation facts (status and the current revision's figures) are read from it.
   */
  lifecycle?: LifecycleView;
  /**
   * BUILD-FLOFI-DEFI-INTELLIGENCE-001 (A04): the signed-in account as the page knows it (its opaque scope; null for a guest), which keeps one person's portfolio subject from another's,
   * and the Bitcoin address it proved, read only when a question about their funds needs it.
   */
  account?: { readonly scope: string | null; readonly bitcoin?: () => Promise<PortfolioBitcoin | null> } } = {}) {
  const workflow = useWorkflow();
  const wallet = useBuild009Wallet();
  const { environment, result: capability } = useWorkflowCapability();
  const jupiter = useJupiter(), orca = useSolanaLiquidity(), composition = useSolanaComposition();
  const flows: Readonly<Record<Exclude<SimulationFlow, 'MOCKED_CHAIN'>, Record_>> = { SUPPLY: useSupply(), LENDING: useLending(), ROUTER: useRouter(),
    SOLANA_SWAP: jupiter, ORCA: orca, UNISWAP: useUniswapLiquidity(), PUBLIC_TESTNET: usePublicTestnet(), TRANSFER: useRobinhoodTransfer() };
  // `loading` renders exactly like `off`; text sent before the status arrives waits for it rather than guessing.
  // BUILD-FLOFI-PRODUCT-UX-001: the product renders with the mode the server rendered (its configured mode), so the Copilot's text does not change
  // during hydration; the status read below still confirms it (a live mode whose settings fail becomes `unavailable`).
  const { copilotMode: configured, accountPresence } = useProductBootstrap(), guest = useRef(false);
  /** The server said that nobody is signed in on this page: there are no contacts to wait for. */
  guest.current = accountPresence?.signedIn === false && !account?.scope;
  const [mode, setMode] = useState<CopilotMode | 'loading'>(configured ?? 'loading');
  const status = useRef<Promise<CopilotMode> | null>(null), agentic = useRef(false), told = useRef(false);
  /** The same as `agentic`, for what is drawn. */
  const [agent, setAgent] = useState(false);
  /**
   * BUILD-FLOFI-CONVERSATION-HISTORY-001 (review CHAT-5): the mode as this page knows it now, and whether a kept question was reopened here. A
   * question can only be open on /app once the status said the Copilot interprets (every turn waits for it); a reopened one can come back before.
   */
  const known = useRef<CopilotMode | 'loading'>(configured ?? 'loading'), reopened = useRef(false);
  const [busy, setBusy] = useState(false);
  // BUILD-FLOFI-AGENTIC-PERFORMANCE-001: the streamed answer so far (display only) and how to stop the model's answer.
  const [streamed, setStreamedState] = useState<CopilotStreamView | null>(null);
  /** The same, as it is now: what is written is moved into its message in the same render, and a step that ends leaves the line that was there before it. */
  const view = useRef<CopilotStreamView | null>(null);
  const setStreamed = useCallback((next: CopilotStreamView | null) => { view.current = next; setStreamedState(next); }, []);
  const stopper = useRef<AbortController | null>(null);
  const [stoppable, setStoppable] = useState(false);
  /** The person stopped this turn: what it has not done yet is not done (`interpret`). What it did is there, and said. */
  const halted = useRef(false);
  const stop = useCallback(() => { halted.current = true; stopper.current?.abort(); }, []);
  const conversation = useRef<CopilotConversation>(emptyConversation());
  const proposals = useRef(new WeakMap<Command, string>());
  const latest = useRef({ workflow, wallet, environment, capability, flows, jupiter, orca, composition });
  latest.current = { workflow, wallet, environment, capability, flows, jupiter, orca, composition };
  // BUILD-CHAT-LEARNING-001: this browser's learning context (null until loaded, or when learning is off).
  const [learning, setLearning] = useState<LearningStatusView | null>(null);
  const learningView = useRef<LearningStatusView | null>(null), identity = useRef<LearningNamespace | null>(null), learningRead = useRef(0);
  const refreshLearning = useCallback(async (namespace?: LearningNamespace | null) => {
    if (namespace !== undefined) identity.current = namespace;
    // MASTER-003 P13: reads no longer wait for each other, so one that began before a consent or a proof never replaces the answer of a later one.
    const known = identity.current, read = ++learningRead.current;
    const view = await (known ? learningStatus(known) : pageRead('learning', () => learningStatus())).catch(() => null);
    if (read === learningRead.current) { learningView.current = view; setLearning(view); }
    return view;
  }, []);
  useEffect(() => {
    void refreshLearning();
    // BUILD-CHAT-LEARNING-002: a wallet proven or a Privacy & memory choice made elsewhere in FloFi applies to the next turn.
    const changed = () => void refreshLearning();
    window.addEventListener(LEARNING_CHANGED, changed);
    return () => window.removeEventListener(LEARNING_CHANGED, changed);
  }, [refreshLearning]);
  const report = useCallback((events: readonly FeedbackEvent[]) => {
    const view = learningView.current;
    if (view?.enabled && view.learning.memory !== 'UNAVAILABLE' && view.learning.memory !== 'SESSION' && events.length) void learningFeedback(events).catch(() => undefined);
  }, []);
  // BUILD-CHAT-LEARNING-002: this conversation's random id and the ordinal of its current request (a request counts once as evidence).
  const conversationKey = useRef<string | null>(null), requestSeq = useRef(0), proposalSeq = useRef(new WeakMap<Command, number>());
  /** Content-free events of a signal, and its observations for the server when persistent learning is permitted (best effort, never awaited by the chat). */
  const deliver = useCallback((learned: ReplyLearning | null | undefined, request: number) => {
    const view = learningView.current;
    if (!learned || !view?.enabled) return;
    report((learned.events ?? []).map(event => ({ kind: event.kind, outcome: event.outcome })));
    if (learned.observations?.length && view.learning.automatic === 'ON') {
      conversationKey.current ??= conversationId();
      void learningObserve(learned.observations, { conversation: conversationKey.current, request }, identity.current ?? undefined).catch(() => undefined);
    }
  }, [report]);
  // Read-only Solana Devnet facts fetched for the last turn that needed them (pool price, the wallet's FloFi positions): never the model's words.
  const fetched = useRef<{ readonly owner: string | null; readonly price: CopilotVerified['orcaPrice']; readonly positions: CopilotVerified['orcaPositions'] }>({ owner: null, price: null, positions: null });
  /**
   * BUILD-FLOFI-LIQUIDITY-LIFECYCLE-001: the connected wallets' verified liquidity positions, read through FloFi's discovery route for the current
   * owners (one read per connected EVM account and Solana mainnet session), cached per owners and conversation epoch. A wallet change, a new
   * conversation (owner or workflow) or a read that finished for other owners never reaches the engine; a new request re-reads stale facts.
   */
  const positionFacts = useRef<{ readonly key: string; readonly at: number; readonly facts: CopilotLiquidityFacts } | null>(null), positionEpoch = useRef(0);
  useEffect(() => {
    let stopped = false;
    // BUILD-FLOFI-AGENTIC-INTELLIGENCE-001: whether this server answers with the conversational agent (live providers only; replay keeps the interpreter).
    const pending = pageRead('copilot', copilotStatus).then(result => { agentic.current = result.agent === true; return result.mode; }, () => 'off' as const).then(next => { told.current = true; return next; });
    status.current = pending;
    void pending.then(next => {
      if (stopped) return;
      known.current = next; setMode(next); setAgent(agentic.current);
      // Review CHAT-5: the Copilot cannot interpret on this page after all: a question reopened before that was known is closed (open, it would
      // take every message as its answer and only the guidance would answer). Nothing to close on /app (no question opens before this answer).
      if (next !== 'live' && next !== 'replay' && reopened.current) { reopened.current = false; restored.current = null; conversation.current = closeSegment(conversation.current); }
    });
    return () => { stopped = true; };
  }, []);
  /** A read-only snapshot of Flofi state for the engine, taken now. */
  // The language is read at each turn (the interface can switch mid-conversation); the callback itself stays stable.
  // BUILD-FLOFI-UNIFIED-COPILOT-001: the signed-in account's Saved Recipients (in memory only; cleared on sign-out). The engine resolves exact
  // saved names itself and masks them before any request leaves for a model; a save happens only on the user's explicit request.
  // Subscribed so a sign-in user change drops the list at once; each turn reads the store's snapshot itself (`recipientsNow`).
  useSavedRecipients();
  const interfaceLanguageRef = useRef(interfaceLanguage);
  interfaceLanguageRef.current = interfaceLanguage;
  const lifecycleRef = useRef(lifecycle);
  lifecycleRef.current = lifecycle;
  const accountRef = useRef(account);
  accountRef.current = account;
  /** A09: the language the chat answers the current turn in (the person's conversational language), set by `respond`. */
  const replyLanguageRef = useRef<'EN' | 'PT' | null>(null);
  /** P05: the person's message the assistant did not answer (timeout, unreachable, busy), offered once as "Send again". */
  const unanswered = useRef<{ readonly text: string; readonly asked: { readonly structured: boolean; readonly balance: boolean } } | null>(null);
  /** BUILD-FLOFI-UNIFIED-COPILOT-001: the account's saved recipients as the store holds them right now (not the last render): any known list resolves
   * and masks names, even while a refresh failed; only a READY list may be written to (the save offer). */
  // With the agent, only the list of the account this page was loaded for.
  const contactsNow = useCallback((): SavedRecipientsState => contactsOf(agentic.current ? accountRef.current?.scope ?? null : null), []);
  const recipientsNow = useCallback((): Pick<CopilotEnvironment, 'recipients' | 'recipientWrites'> => {
    const list = contactsNow();
    return { ...list.recipients.length ? { recipients: list.recipients } : {}, ...list.status === 'READY' ? { recipientWrites: true } : {} };
  }, []);
  const savedRecipientsNow = useCallback(() => contactsNow().recipients, []);
  /** The contacts this page last knew, and whose: only to keep their names from a model once the list is dropped with the session (`SESSION_OVER`). Null: it never knew any. */
  const contactsHeld = useRef<{ readonly scope: string | null; readonly recipients: readonly SavedRecipient[] } | null>(null);
  const turnBase = useRef<Workflow | null>(null);
  /** The empty workflow the last such operation was read against: a question left open about it waits for its answer there. */
  const aside = useRef<Workflow | null>(null);
  /** P09: the amounts of a workflow FloFi prepared, as this page first saw it: what the person writes after that is theirs. */
  const prepared = useRef<PreparedAmounts | null>(null);
  /** BUILD-FLOFI-AI-ORCHESTRATION-001: what the message being answered is (`CopilotTurn`). */
  const asked = useRef<{ readonly structured: boolean; readonly balance: boolean }>(TYPED);
  /** Whether the person wrote this figure in the conversation, or in `words`, which it does not hold yet. The digits of an address are none. */
  const theirFigure = (words = ''): (amount: string) => boolean => amongAmounts([...conversation.current.transcript.flatMap(entry => entry.role === 'user' ? [entry.text] : []), ...conversation.current.segment, words]
    .flatMap(text => withoutIdentifiers(text).match(/\d+(?:[.,]\d+)*/g) ?? []).flatMap(amountReadings));
  /**
   * The amounts of the plan on the page that no model is told: what FloFi took from a balance, and what this tab does not know the person put there (`state/derived-amounts.ts`). `beside`: of another plan
   * than the one a message is read against, only what the person did not write themselves.
   */
  const planAmounts = (shown: Workflow, beside = false, words = ''): readonly string[] => {
    const amounts = privateAmountsOf({ workflow: shown, context: latest.current.workflow.context });
    if (!beside || !amounts.length || isPreparedWorkflow(shown)) return amounts;
    const taken = amongAmounts(derivedAmountsOf(shown.workflowId)), theirs = theirFigure(words);
    return amounts.filter(amount => taken(amount) || !theirs(amount));
  };
  /** The workflow, proposal, wallet and facts a message is written against (everything but the saved recipients). */
  const contextNow = useCallback((): CopilotEnvironment => {
    // P06: a new operation beside a finished workflow is interpreted against its own empty workflow, for that turn only.
    const now = latest.current, store = now.workflow, current = turnBase.current ?? store.state.workflow;
    const steps = workflowSteps(current, store.context), flow = simulationFlowOf(steps);
    const owner = flow === 'MOCKED_CHAIN' ? null : now.flows[flow];
    const record = owner ? owner.record ?? owner.run ?? null : null;
    const chain = chainStatus(store.chain), lifecycleView = turnBase.current ? undefined : lifecycleRef.current;
    // A05: the chat's own view of the selected runtime (every runtime the shell can select, the universal bridge included) when it is known; the
    // per-flow records otherwise. A retired or expired simulation is STALE and carries no figure.
    const details = lifecycleView ? assistantSimulation(lifecycleView, { workflow: current, context: store.context }) : null;
    const simulation = details ? { flow, status: details.status === 'CURRENT' ? 'CURRENT' as const : details.status === 'EXPIRED' || details.status === 'CHANGED' ? 'STALE' as const : 'NONE' as const,
      reviewed: details.status === 'CURRENT' && Boolean(lifecycleView!.authorization.accepted), details }
      : flow === 'MOCKED_CHAIN' ? { flow, status: chain === 'CURRENT' ? 'CURRENT' as const : chain === 'INVALIDATED' || chain === 'EXPIRED' ? 'STALE' as const : 'NONE' as const, reviewed: false }
      : { flow, status: record ? owner!.retired ? 'STALE' as const : 'CURRENT' as const : 'NONE' as const, reviewed: Boolean(record && !owner!.retired && authorized(record)) };
    const facts: CopilotFacts = buildCopilotFacts({ workflow: current, context: store.context, pending: store.pending, findings: store.review?.findings ?? [], reviewError: store.reviewError,
      capability: { environment: now.environment, executionSupported: now.capability.executionSupported, executionReady: now.capability.executionReady,
        evidenceCeiling: now.capability.evidenceCeiling, blockers: now.capability.blockers.filter(item => item.dimension === 'EXECUTE' || item.dimension === 'AUTHORIZE') },
      simulation, walletConnected: Boolean(now.wallet.account) });
    // BUILD-FLOFI-LIQUIDITY-LIFECYCLE-001: the public product reads the Solana mainnet session (never a Devnet one); engineering certification keeps the
    // Devnet Orca owner, its Devnet positions and reconciled Devnet leftovers for its Devnet path.
    const engineering = activeNetworkScope() === 'ENGINEERING', owners = positionOwners(now), loaded = fetched.current;
    const solanaOwner = engineering ? now.orca.owner : owners.solana, cached = positionFacts.current;
    const liquidity = devnetPositions(now) ? undefined : !owners.evm && !owners.solana ? { wallets: [], positions: [] }
      : cached && cached.key === positionOwnersKey(owners) ? cached.facts : undefined;
    // BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: Kamino Lend / Jupiter Lend are mainnet only: their reads use the Solana mainnet session owner, never the
    // engineering Devnet owner above.
    const verified: CopilotVerified = { orcaPrice: engineering ? loaded.price : null, solanaOwner, lendingOwner: owners.solana,
      orcaPositions: engineering && solanaOwner && loaded.owner === solanaOwner ? loaded.positions : null,
      remaining: engineering ? reconciledRemaining(solanaOwner, now.jupiter.record, now.composition.record) : [], ...liquidity ? { liquidity } : {} };
    const view = learningView.current;
    const interfaceLanguage = interfaceLanguageRef.current, replyLanguage = replyLanguageRef.current;
    return { ...interfaceLanguage ? { interfaceLanguage } : {}, ...replyLanguage ? { replyLanguage } : {}, timezone: Intl.DateTimeFormat().resolvedOptions().timeZone, workflow: current, context: store.context, wallet: now.wallet.account, walletChainId: now.wallet.chainId, pending: store.pending, facts,
      verified, ...view?.enabled ? { learning: view.learning } : {}, surface: 'WEB', poolReads: true, lendingReads: true, marketReads: true, portfolioReads: true, yieldReads: true, conditionReads: true, guardianReads: true, preparedAmounts: prepared.current, accountKey: accountRef.current?.scope ?? null,
      ...agentic.current && (now.wallet.account || owners.solana) ? { sourceReads: true } : {},
      ...agentic.current ? { agent: true, structured: asked.current.structured, balanceAnswer: asked.current.balance, derivedAmounts: [...planAmounts(current), ...current === store.state.workflow ? [] : planAmounts(store.state.workflow, true)] } : {}, ...direct ? { canvasDrafts: true } : {} };
  }, []);
  const environmentNow = useCallback((): CopilotEnvironment => ({ ...contextNow(), ...recipientsNow() }), [contextNow, recipientsNow]);
  /** BUILD-FLOFI-LIQUIDITY-LIFECYCLE-001: reads the current owners' verified positions (bounded); fresh facts are reused, a stale or foreign read is dropped. */
  const loadPositions = useCallback(async () => {
    const owners = positionOwners(latest.current), key = positionOwnersKey(owners), epoch = positionEpoch.current, cached = positionFacts.current;
    if (cached && cached.key === key && Date.now() - cached.at < POSITION_FACT_LIMITS.freshMs) return;
    const wallets: Pick<CopilotPositionWallet, 'namespace' | 'address'>[] = [...owners.evm ? [{ namespace: 'eip155' as const, address: owners.evm }] : [],
      ...owners.solana ? [{ namespace: 'solana' as const, address: owners.solana }] : []];
    if (!wallets.length) return;
    const parts = await Promise.all(wallets.map(readWalletPositions));
    if (epoch !== positionEpoch.current || positionOwnersKey(positionOwners(latest.current)) !== key) return;
    positionFacts.current = { key, at: Date.now(), facts: mergeLiquidityFacts(parts) };
  }, []);
  /** Reads the Orca pool price and the connected wallet's FloFi positions when the interpreted request needs them (a percentage range, a position). */
  const loadVerified = useCallback(async (intent: unknown, request = '') => {
    const shape = JSON.stringify(intent) ?? '';
    // BUILD-FLOFI-LIQUIDITY-LIFECYCLE-001: a position request (or an Aave Withdraw worded about liquidity, which FloFi reads as one) reads the connected
    // wallets' verified mainnet positions; only engineering certification with a Solana Devnet session reads its Devnet positions below.
    if ((/"kind":"POSITION"/.test(shape) || (/"type":"WITHDRAW"/.test(shape) && liquidityRemovalNamed(request))) && !devnetPositions(latest.current)) {
      await loadPositions(); return;
    }
    // BUILD-P1: a mainnet percentage range reads its own pool on request (`readPool`); the Devnet price is only ever read in engineering certification.
    if (!/"kind":"POSITION"/.test(shape) && !(/"rangeUnit":"PERCENT"/.test(shape) && activeNetworkScope() === 'ENGINEERING')) return;
    const owner = latest.current.orca.owner;
    const [price, positions] = await Promise.all([solanaLiquidityPrice().catch(() => null), owner && /"kind":"POSITION"/.test(shape) ? solanaLiquidityPositions(owner).catch(() => null) : null]);
    fetched.current = { owner, price: price?.ok ? { price: price.value.price, tickCurrentIndex: price.value.tickCurrentIndex } : null,
      positions: positions?.ok ? positions.value.map(p => ({ positionMint: p.positionMint, status: p.status, tickLower: p.tickLower, tickUpper: p.tickUpper, liquidity: p.liquidity }))
        : owner === fetched.current.owner && !/"kind":"POSITION"/.test(shape) ? fetched.current.positions : null };
  }, [loadPositions]);
  // Every proposal the user can see becomes a referent, including exact-grammar proposals ("make it 2" after one).
  const pendingCommand = workflow.pending?.command;
  useEffect(() => { if (pendingCommand) conversation.current = recordProposal(conversation.current, environmentNow(), pendingCommand); }, [pendingCommand, environmentNow]);
  // BUILD-CHAT-LEARNING-001: what became of a Copilot proposal — observed behaviour only, never proof that the interpretation was right.
  const watched = useRef<{ readonly command: Command; readonly revision: number } | null>(null);
  // BUILD-CHAT-LEARNING-002: the workflow change that applying a proposal made is not a canvas edit.
  const appliedWorkflow = useRef<unknown>(null);
  useEffect(() => {
    const prior = watched.current, revision = latest.current.workflow.state.workflow.revision;
    const outcome = prior && prior.command !== pendingCommand ? pendingCommand && proposals.current.has(pendingCommand) ? 'PROPOSAL_REVISED'
      : !pendingCommand && revision > prior.revision ? 'PROPOSAL_APPLIED' : 'PROPOSAL_DISMISSED' : null;
    if (outcome) report([{ kind: outcome }]);
    if (prior && outcome === 'PROPOSAL_APPLIED') {
      appliedWorkflow.current = latest.current.workflow.state.workflow;
      const applied = proposalApplied(conversation.current, environmentNow(), prior.command);
      conversation.current = applied.next;
      deliver(applied.learning, proposalSeq.current.get(prior.command) ?? requestSeq.current);
    }
    watched.current = pendingCommand && proposals.current.has(pendingCommand) ? { command: pendingCommand, revision } : null;
  }, [pendingCommand, report, environmentNow, deliver]);
  // BUILD-FLOFI-CONVERSATIONAL-001: a command the chat committed directly is an applied proposal once the stored workflow is exactly its result.
  const committing = useRef<{ readonly command: Command; readonly expected: string; /** What the person asked it with. */ readonly words: string } | null>(null);
  // BUILD-CHAT-LEARNING-002: a change of the workflow outside the chat may correct a value FloFi read on its own in a step the user applied.
  const ir = workflow.state.workflow;
  useEffect(() => { prepared.current = preparedAmounts(prepared.current, { workflow: ir, context: workflow.context }); }, [ir]);
  // BUILD-FLOFI-AI-ORCHESTRATION-001: what each amount of the plan is goes with the plan, so a later conversation about it tells a model no more than this one. Recorded until this page knows that there is none.
  const seen = useRef<Workflow | null>(null);
  useEffect(() => {
    const last = seen.current, marker = committing.current, chat = marker !== null && JSON.stringify(ir) === marker.expected;
    seen.current = ir;
    if (told.current && !agentic.current) return;
    // An edit made here can be undone; a plan that was opened or restored has nothing before it.
    const before = last?.workflowId === ir.workflowId ? chat || workflow.canUndo || workflow.canRedo ? last : null : chat && !isPreparedWorkflow(ir) ? emptyWorkflow(ir.workflowId) : null;
    planChanged({ workflow: ir, context: workflow.context }, before, conversation.current.derived ?? [], chat ? theirFigure(marker.words) : null);
  }, [ir]);
  useEffect(() => {
    const marker = committing.current;
    if (marker && JSON.stringify(ir) === marker.expected) {
      committing.current = null; appliedWorkflow.current = ir;
      report([{ kind: 'PROPOSAL_APPLIED' }]);
      const applied = proposalApplied(conversation.current, environmentNow(), marker.command);
      conversation.current = applied.next;
      deliver(applied.learning, proposalSeq.current.get(marker.command) ?? requestSeq.current);
    }
    if (!learningView.current?.enabled) return;
    const applying = appliedWorkflow.current === ir;
    const observed = observeWorkflow(conversation.current, environmentNow(), applying ? 'APPLIED' : 'CANVAS');
    conversation.current = observed.next;
    if (!applying) deliver(observed.learning, requestSeq.current);
  }, [ir, environmentNow, deliver, report]);
  /** The exact grammar handled a message: Flofi's open question, if any, is over. */
  const reset = useCallback(() => { conversation.current = closeSegment(conversation.current); }, []);
  const show = useCallback((reply: CopilotReply) => {
    if (reply.command) { proposals.current.set(reply.command, reply.sentence ?? reply.command.type); if (!direct) latest.current.workflow.propose(reply.command); }
    return reply;
  }, [direct]);
  /**
   * BUILD-FLOFI-CONVERSATIONAL-001: the chat committed `command` (its result is `expected`). An exact-grammar command becomes a referent here
   * ("make it 2" after it); a Copilot command already is one.
   */
  const committed = useCallback((command: Command, expected: unknown, exact: boolean, words = '') => {
    if (exact) conversation.current = recordProposal(conversation.current, environmentNow(), command);
    committing.current = { command, expected: JSON.stringify(expected), words };
  }, [environmentNow]);
  /**
   * HOTFIX-P1-CHAT-RECOVERY: which conversation a turn belongs to. `clear` starts another one; a turn that began before (its model answer, catalog
   * or saved-name read still in flight) then writes nothing into it — no transcript, open clarification, language or referent — and has no effect.
   */
  const generation = useRef(0);
  /**
   * BUILD-FLOFI-CONVERSATION-HISTORY-001: an open question restored with its conversation, until it is bound again to the exact context it was
   * asked in (`rebind`). While unbound it is kept as it was saved, and an answer to it is refused as stale, like any question whose context changed.
   */
  const restored = useRef<{ readonly saved: RestorableCopilot; readonly bound: CopilotBinding; readonly recipientIds: readonly string[] } | null>(null);
  /** BUILD-FLOFI-AI-ORCHESTRATION-001: the contacts the messages of a conversation opened again named, as they were called then, until the account's contacts are known (`withContactsNamed`). */
  const namedThen = useRef<readonly NamedContact[]>([]);
  /** BUILD-FLOFI-CONVERSATIONAL-001: a new owner or workflow starts a new conversation; nothing of the previous one carries over. */
  const clear = useCallback((/** The same thread goes on, so the language they asked for in it holds. */ goesOn = false) => {
    const { languageSet } = conversation.current;
    restored.current = null; reopened.current = false; namedThen.current = [];
    generation.current += 1;
    stopper.current?.abort(); stopper.current = null; setBusy(false); setStreamed(null); setStoppable(false);
    conversation.current = { ...emptyConversation(), ...goesOn && agentic.current && languageSet ? { languageSet } : {} }; committing.current = null; watched.current = null; appliedWorkflow.current = null;
    conversationKey.current = null; fetched.current = { owner: null, price: null, positions: null };
    positionFacts.current = null; positionEpoch.current += 1;
  }, []);
  const language = useCallback(() => conversation.current.language, []);
  /** BUILD-FLOFI-CONVERSATION-HISTORY-001: binds a restored question to `now` when `now` is exactly the context it was asked in. */
  const rebind = useCallback((now: ContextSnapshot) => {
    const held = restored.current;
    const unbound = conversation.current.draft ? conversation.current.draft.snapshot === UNBOUND_SNAPSHOT : conversation.current.batchQuestion?.snapshot === UNBOUND_SNAPSHOT;
    if (!held || !unbound) return;
    const list = contactsNow();
    const next = rebindCopilot(conversation.current, held.bound, now, { ids: held.recipientIds, recipients: list.status === 'READY' ? list.recipients : [] });
    if (next) { conversation.current = next; restored.current = null; }
  }, []);
  /** BUILD-FLOFI-CONVERSATION-HISTORY-001: the open request as it may be kept with its conversation (a restored one still unbound: as it was saved). */
  const restorable = useCallback((): RestorableCopilot | null => {
    // Final review (DP-7): while the account's saved names are not known (being read, or dropped to be read again), no question is kept, nor a
    // restored one saved again: one naming a saved recipient could not be recognized (`restorableCopilot`).
    const list = contactsNow();
    if (list.status === 'IDLE' || list.status === 'LOADING') return null;
    const unbound = conversation.current.draft ? conversation.current.draft.snapshot === UNBOUND_SNAPSHOT : conversation.current.batchQuestion?.snapshot === UNBOUND_SNAPSHOT;
    if (restored.current && unbound) {
      // P08: the recipients it named by id stay acceptable only while they are still the account's; any other saved name in its words is not kept.
      const ids = restored.current.recipientIds;
      if (!ids.every(id => list.recipients.some(recipient => recipient.id === id && namesSavedRecipient(restored.current!.saved.state, [recipient])))) return null;
      return namesSavedRecipient(restored.current.saved.state, list.recipients.filter(recipient => !ids.includes(recipient.id))) ? null : restored.current.saved;
    }
    return restorableCopilot(conversation.current, list.recipients);
  }, []);
  /**
   * BUILD-FLOFI-CONVERSATION-HISTORY-001: reopens a kept question (after `clear`); false when it does not read as one (nothing changes then).
   * Review CHAT-5: never where this page already knows the Copilot cannot interpret (the question would hold the chat; it stays history).
   */
  const restore = useCallback((value: unknown): boolean => {
    if (known.current !== 'loading' && known.current !== 'live' && known.current !== 'replay') return false;
    const read = restoredCopilot(value);
    if (!read) return false;
    conversation.current = read.state; restored.current = { saved: read.saved, bound: read.bound, recipientIds: read.recipientIds }; reopened.current = true;
    return true;
  }, []);
  /** P08 (BUILD-FLOFI-PRODUCT-FIX-002): whether the agent holds a payment request while its own free-text question is open (no engine draft). */
  const holdsRequest = useCallback(() => !conversation.current.draft && Boolean(conversation.current.batchQuestion), []);
  /**
   * BUILD-FLOFI-IDENTITY-RECOVERY-UX-001 (UX-02): FloFi's open question for an amount (the engine's structured draft), with the wallets that
   * would sign and the workflow it was asked against — null as soon as the workflow, the pending proposal or a wallet changed (the engine
   * would refuse that answer as stale), so a shortcut is never computed for another wallet or workflow.
   */
  const snapshotNow = useCallback(() => {
    const now = latest.current, store = now.workflow;
    const drafted = conversation.current.draft?.snapshot.workflow, workflow = aside.current && drafted === aside.current ? aside.current : store.state.workflow;
    const snapshot = { workflow, pending: store.pending, wallet: now.wallet.account, walletChainId: now.wallet.chainId,
      solanaOwner: activeNetworkScope() === 'ENGINEERING' ? now.orca.owner : positionOwners(now).solana };
    return { snapshot, workflow, account: now.wallet.account };
  }, []);
  const awaitingAmountNow = useCallback((): { readonly request: AwaitingAmount; readonly evm: string | null; readonly solana: string | null; readonly workflow: Workflow } | null => {
    const { snapshot, workflow, account } = snapshotNow();
    rebind(snapshot);
    const state = conversation.current, request = engineAwaitingAmount(state);
    if (!request || !state.draft) return null;
    return contextChange(state.draft.snapshot, snapshot) ? null : { request, evm: account, solana: snapshot.solanaOwner, workflow };
  }, [snapshotNow]);
  /** Whether FloFi's own clarification question is open (the request still misses a required field). */
  const drafting = useCallback(() => Boolean(conversation.current.draft), []);
  /** BUILD-FLOFI-UX-COPILOT-RELIABILITY-001 (P02): the same, for the plan on screen: once that plan changed, the engine takes the question as over. A reopened one is not bound by asking. */
  const requestOpen = useCallback(() => {
    const { draft } = conversation.current;
    return Boolean(draft) && (restored.current !== null || contextChange(draft!.snapshot, snapshotNow().snapshot) !== 'WORKFLOW');
  }, [snapshotNow]);
  /** P11 (BUILD-FLOFI-PRODUCT-FIX-010): the token the open question is about to spend, while FloFi only asks on which network. */
  const awaitingNetworkNow = useCallback(() => engineAwaitingNetwork(conversation.current), []);
  /** BUILD-FLOFI-UNIFIED-COPILOT-001: FloFi just explained a DeFi concept, so "não entendi" refers to it (not to an execution blocker). */
  const explaining = useCallback(() => Boolean(conversation.current.concept), []);
  /** The owner created the automation FloFi proposed: a later schedule change is a confirmed replacement of the saved rule. */
  const automationCreatedNow = useCallback((input?: AutomationInput) => { conversation.current = automationCreated(conversation.current, input); }, []);
  const automationDismissedNow = useCallback((input?: AutomationInput) => { conversation.current = automationDismissed(conversation.current, input); }, []);
  const automationZonedNow = useCallback((timezone: string, input?: AutomationInput) => { conversation.current = automationZoned(conversation.current, timezone, input); }, []);
  /** BUILD-CHAT-LEARNING-001: performs the memory action the user just confirmed, and reports the turn's content-free feedback. */
  const settle = useCallback(async (input: CopilotReply): Promise<CopilotReply> => {
    let reply = input;
    // BUILD-FLOFI-UNIFIED-COPILOT-001: the user asked FloFi to save a typed public address under a name. Only the server's answer is reported.
    if (reply.recipientSave) {
      const a = ASSIST_COPY[conversation.current.language === 'PT' ? 'PT' : 'EN'], { recipientSave: wanted, ...rest } = reply;
      const result = await saveRecipientReference(wanted, accountRef.current?.scope).catch(() => ({ ok: false as const, code: 'RECIPIENTS_REQUEST_FAILED' }));
      reply = { ...rest, text: result.ok ? a.recipientSaved(result.value.label) : result.code === 'RECIPIENT_EXISTS' && 'existing' in result && result.existing
        ? a.recipientExists(result.existing.label) : result.code === 'RECIPIENT_LABEL_TAKEN' ? a.recipientLabelTaken(wanted.label)
        : result.code === 'RECIPIENTS_UNAVAILABLE' || result.code === 'ACCOUNT_SESSION_REQUIRED' ? a.recipientsUnavailable
        // BTC-NATIVE-001: only a Bitcoin address is refused before migration 0040; the account's other saved recipients stay usable.
        : result.code === 'RECIPIENT_ECOSYSTEM_UNAVAILABLE' ? a.recipientEcosystemUnavailable : a.recipientSaveFailed };
    }
    const view = learningView.current;
    if (!view?.enabled) return reply;
    let out = reply;
    if (reply.memory) {
      const result = await learningApply(reply.memory, identity.current ?? undefined).catch(() => ({ ok: false as const, code: 'LEARNING_UNAVAILABLE' as const }));
      if (!result.ok) {
        const l = learningCopy(conversation.current.language);
        const { memory: _failed, ...rest } = reply;
        void _failed;
        out = { ...rest, text: result.code === 'LEARNING_RATE_LIMITED' ? l.limited : result.code === 'LEARNING_MEMORY_FULL' ? l.full : l.failed };
      }
      void refreshLearning();
    }
    const used = reply.learning?.used ?? [], own = used.filter(entry => entry.source !== 'GLOBAL').length, shared = used.length - own;
    report([{ kind: 'TURN', outcome: out.kind, language: conversation.current.language, privateEntries: own, globalEntries: shared, knowledgeVersion: view.learning.globalVersion },
      ...(reply.learning?.signals ?? []).map(kind => ({ kind })), ...own ? [{ kind: 'MEMORY_USED' }] : [],
      ...shared ? [{ kind: 'KNOWLEDGE_USED', knowledgeVersion: view.learning.globalVersion }] : []]);
    // BUILD-CHAT-LEARNING-002: the turn's signals; a proposal remembers its request's ordinal (applying it later is evidence about that request).
    deliver(reply.learning, requestSeq.current);
    if (reply.command) proposalSeq.current.set(reply.command, requestSeq.current);
    if (TERMINAL.has(reply.kind)) requestSeq.current += 1;
    return out;
  }, [refreshLearning, report, deliver]);
  /** The wallets the page has connected right now, and whether one it remembers is still being restored. */
  const portfolioWallets = useCallback(() => ({ ...positionOwners(latest.current), restoring: latest.current.wallet.restoring === true || latest.current.jupiter.restoring === true }), []);
  /** Names what is really being read while it is. In an agent turn a read inside another one is part of it, and the line there was before comes back after it: one line is not swapped for another on the way. */
  const inRead = useRef(false);
  const reading = useCallback(<T,>(tool: string, work: () => Promise<T>): Promise<T> => {
    const before = view.current, turn = generation.current, agent = agentic.current;
    if (agent && inRead.current) return work();
    inRead.current = true; setStreamed({ text: agent && before ? before.text : '', progress: 'TOOLS', tools: [tool] });
    return work().finally(() => { inRead.current = false; if (!agent) setStreamed(null); else if (generation.current === turn) setStreamed(before); });
  }, [setStreamed]);
  /** The last read of it, with whose it was: a request that comes with it, or right after, is not read for again (`fund`). */
  const lastRead = useRef<{ readonly report: Extract<PortfolioReadResult, { ok: true }>; readonly scope: string; readonly at: number } | null>(null);
  const [balanceRead, setBalanceRead] = useState<typeof lastRead.current>(null);
  useEffect(() => {
    if (!balanceRead) return;
    const timer = setTimeout(() => setBalanceRead(null), Math.max(0, balanceRead.at + FUNDING_KEPT_MS - Date.now()));
    return () => clearTimeout(timer);
  }, [balanceRead]);
  /** One read of the person's portfolio for the message being answered (`state/copilot-market-reads.ts`): never made for a message that does not ask about their funds. */
  const readPortfolio = useCallback((settled: () => Promise<void>, named = true): Promise<PortfolioReadResult> => {
    const scope = accountRef.current?.scope ?? 'guest', read = () => portfolioReader({ wallets: portfolioWallets, load: request => loadPortfolioSnapshot(scope, request), bitcoin: accountRef.current?.scope ? accountRef.current.bitcoin : undefined,
      settled, account: () => accountRef.current?.scope ?? null })().then(report => { if (accountRef.current?.scope === scope || !accountRef.current?.scope && scope === 'guest') {
        lastRead.current = report.ok ? { report, scope, at: Date.now() } : null;
        setBalanceRead(lastRead.current);
      }
      return report; });
    return named ? reading('show_portfolio_report', read) : read();
  }, [portfolioWallets, reading]);
  /**
   * BUILD-FLOFI-UFA-004: whether a request may be paid from several balances here. Only a durable run reserves them, so without one, or without an account to own it, FloFi says that no single balance
   * covers the request, as before. Asked once, when a request first needs it.
   */
  const fundingRuns = useRef<Promise<boolean> | null>(null);
  /** A request several balances could pay, by its proposal, with the answer it has when no plan is found. */
  const flexibleSources = useRef(new WeakSet<Command>());
  const feeReads = useRef(new WeakMap<Command, FeeContext>());
  const unplanned = useRef(new WeakMap<Command, AgentTurnResult>());
  /** BUILD-FLOFI-UFA-008: how a deposit FloFi chose the market of is paid for, as it was compared: the same quotes are not asked for again. `from`: the network they said the money is on, which its step no longer names. */
  const compared = useRef(new WeakMap<Command, { readonly way: Extract<FundingOutcome, { kind: 'PLAN' | 'ENOUGH' }>; readonly from: string | null }>());
  const fundingOffered = useCallback((): Promise<boolean> => !agentic.current || !accountRef.current?.scope ? Promise.resolve(false)
    : fundingRuns.current ??= editorWorkflowRunAvailability().then(({ enabled }) => enabled, () => { fundingRuns.current = null; return false; }), []);
  /** BUILD-FLOFI-UFA-005: how this deployment lets a network fee be paid, and what the coins that pay it are worth. Neither is waited for long: without them a fee is left to the simulation. */
  const networkFees = useCallback(async (): Promise<FeeContext> => { const [facts, prices] = await Promise.all([inTime(editorNetworkFeeFacts(), FEE_READ_MS), inTime(goalPrices(), FEE_READ_MS)]); return { facts, requireCoverage: true, display: prices ?? {}, prices: { ETH: prices?.ETH?.priceUsd, SOL: prices?.SOL?.priceUsd } }; }, []);
  /**
   * The proposal of one step with the plan that pays it from several balances in its place, when the one it leaves from is too small, and with what its network fee is about and what pays it. A balance that
   * covers it costs one read of the balances, kept for 30 seconds.
   */
  const fund = useCallback(async (result: AgentTurnResult, covered: (snapshot: import('../domain/portfolio-snapshot').PortfolioSnapshot, fees: FeeContext) => void): Promise<AgentTurnResult | null> => {
    const { command, kind } = result.reply, env = environmentNow(), spend = command && kind === 'PROPOSAL' && env.sourceReads && activeNetworkScope() === 'PUBLIC_MAINNET' && isEmptyDraft(env.workflow) ? fundingSpend(command, env.context) : null;
    // A request that was only let through because several balances could pay it is answered as it always was when they do not.
    const asked = command ? unplanned.current.get(command) : undefined, plain = asked ?? result;
    const source = spend && amountSource({ asset: spend.symbol, network: spend.network.copilot! }), evm = env.wallet, solana = env.verified?.solanaOwner ?? null;
    const bridge = command && kind === 'PROPOSAL' && env.sourceReads && activeNetworkScope() === 'PUBLIC_MAINNET' && isEmptyDraft(env.workflow)
      ? bridgeSource(command, env.context) : null;
    if (!command || !bridge && (!spend || !source || !(source.ecosystem === 'evm' ? evm : solana))) return plain;
    // Another wallet, network or workflow since: the request is answered without a plan. Only an ended turn says nothing.
    const ticket = generation.current, ended = () => generation.current !== ticket, moved = () => ended() || contextChange(snapshotOf(env), snapshotOf(environmentNow())) !== null;
    const fees = feeReads.current.get(command) ?? networkFees(), offered = await fundingOffered(), limited = result.reply.feesIncluded === true;
    if (moved()) return ended() ? null : plain;
    // What was read for this same message, or in the last half minute, with every wallet that can sign now in it, answers without another read.
    const read = lastRead.current, holdsWallet = (address: string | null) => address === null || read!.report.report.snapshot.wallets.some(item => item.address.toLowerCase() === address.toLowerCase());
    const recent = read && read.scope === accountRef.current?.scope && Date.now() - read.at < FUNDING_KEPT_MS && holdsWallet(evm) && holdsWallet(solana) ? read.report : null;
    if (bridge && (!spend || !source || !offered && !limited)) {
      const report = recent ?? await inTime(readPortfolio(walletsWait(portfolioWallets), false), 2 * FUNDING_READ_MS);
      if (moved()) return ended() ? null : plain;
      const balance = bridgeBalance(bridge, report?.ok ? report.report.snapshot : null, { evm, solana });
      if (balance?.enough && report?.ok && spend) {
        const context = await fees;
        // Standalone authoring keeps its draft until simulation. Only an offered run can enter plan selection.
        const way = stepFeeIn(command, env.context, report.report.snapshot, { evm, solana }, context);
        return moved() ? ended() ? null : plain : withStepFee(result, way);
      }
      return balance?.enough || asked ? plain : unfunded(result, balance ? [balance.available] : null);
    }
    if (!spend || !source) return plain;
    if (!offered && !bridge && !recent && !limited) {
      const { shortcutPortfolio } = await import('../appv2/portfolio-store'), kept = await inTime(shortcutPortfolio(evm, solana, source.ecosystem, FUNDING_KEPT_MS), FUNDING_READ_MS), balance = kept && amountBalance(kept, source);
      if (moved() || !balance) return ended() ? null : plain;
      const enough = balance.kind === 'READY' && balance.units - (source.native ? nativeReserveOf(source.networkId) ?? 0n : 0n) >= spend.total;
      // What a deposit in a Solana market opens is known from the positions, which this reading does not have.
      if (enough && !spend.market) { const way = stepFee(spend, feeWalletOf(kept, spend), await fees, opensAccount(kept, spend)); return moved() ? ended() ? null : plain : withStepFee(result, way); }
    }
    // Without a run to reserve them, several balances pay nothing together.
    if (!offered && !limited && !recent) return plain;
    const comparison = compared.current.get(command), chosen = limited ? undefined : comparison?.way;
    if (chosen && (chosen.kind === 'ENOUGH' ? recent : offered && chosen.plan.expiresAt > Date.now() + CHOSEN_LEFT_MS)) {
      if (chosen.kind === 'PLAN') return proposeFunding(result, env, chosen.plan) ?? refuseFunding(result, env, []);
      const way = stepFeeIn(command, env.context, recent!.report.snapshot, { evm, solana }, await fees);
      return moved() ? ended() ? null : plain : withStepFee(result, way, true);
    }
    const context = { ...await fees, flexibleSource: flexibleSources.current.has(command) }, who = { evm, solana }, quote: typeof estimateGoalStep = (...request) => moved() || !offered ? Promise.resolve(null) : estimateGoalStep(...request);
    let held: (account: string) => readonly string[] = () => [];
    const outcome = await reading('find_routes', async () => {
      const report = recent ?? await inTime(readPortfolio(walletsWait(portfolioWallets), false), 2 * FUNDING_READ_MS);
      if (!report?.ok || moved()) return null;
      held = account => insideAccount(report.report.snapshot, account);
      const snapshot = spend ? only(report.report.snapshot, comparison?.from ?? null, spend) : report.report.snapshot, found = await (limited ? spendWithin : fundSpend)(command, env.context, snapshot, who, quote, context, result.reply.routeProfile).catch(() => null);
      if (offered && found && 'kind' in found && found.kind === 'ENOUGH' && !context.flexibleSource) covered(snapshot, context);
      return found && 'kind' in found && found.kind === 'ENOUGH' ? { ...found, way: stepFeeIn(command, env.context, snapshot, who, context) } : found;
    });
    if (moved()) return ended() ? null : plain;
    // A limit nobody could work out is not proposed (`route`).
    if (outcome && !('kind' in outcome)) return proposeWithin(result, env, outcome) ?? plain;
    if (outcome?.kind === 'NO_FIT') return refuseLimit(result, env);
    if (!offered) return outcome?.kind === 'ENOUGH' ? withStepFee(result, 'way' in outcome ? outcome.way : null) : plain;
    switch (outcome?.kind) {
      case 'ENOUGH': return withStepFee(result, 'way' in outcome ? outcome.way : null);
      case 'PLAN': return proposeFunding(result, env, outcome.plan) ?? refuseFunding(result, env, []);
      case 'NO_ROUTE': return refuseFunding(result, env, outcome.from);
      case 'NO_GAS': return refuseUnpaid(result, env, outcome);
      case 'UNFIT': return refuseOver(result, env, outcome.owed, outcome.partial);
      case 'ACCOUNT': return refuseAccount(result, env, outcome, held);
      // A limit the balances do not reach is about the balances, whatever the fees are.
      case 'SHORT': return limited ? refuseShort(result, env, outcome.from) : asked ?? unfunded(result, outcome.from);
      default: return limited && !outcome ? plain : asked ?? unfunded(result, null);
    }
  }, [environmentNow, fundingOffered, networkFees, portfolioWallets, readPortfolio, reading]);
  const route = useCallback(async (given: AgentTurnResult): Promise<AgentTurnResult | null> => {
    const checked: { display?: FeeContext['display']; fees?: Parameters<typeof bestHoldingSequence>[5] } = {};
    const initial = environmentNow();
    const funded = await fund(given, (snapshot, context) => {
      checked.display = context.display;
      checked.fees = (step, quotes) => holdingFees(step, quotes, initial.context, snapshot, { evm: initial.wallet, solana: initial.verified?.solanaOwner ?? null }, context);
    });
    if (!funded) return null;
    // BUILD-FLOFI-UFA-006 (P04): what fits in the limit they gave was not worked out. The whole amount with the fees on top is theirs to choose.
    const result = funded.reply.feesIncluded ? limitAsked(funded, environmentNow()) : funded;
    const command = result.reply.command;
    const published = (shown: AgentTurnResult) => { const { workflow, context, wallet, verified } = environmentNow(); const { command: proposed, costs, shown: figures, limit } = shown.reply; if (proposed && (costs || figures)) rememberPlan(workflow, proposed, context, { evm: wallet, solana: verified?.solanaOwner ?? null }, { costs, shown: figures, limit: figures && limit }); return shown; };
    // A limit was worked out for this very step, or said not to be: two others in its place would cost something else.
    if (!checked.fees || given.reply.feesIncluded || command?.type !== 'ADD_UNIVERSAL_BRIDGE' || command.input.routing !== 'BEST' || activeNetworkScope() !== 'PUBLIC_MAINNET') return published(result);
    const env = environmentNow(), ticket = generation.current;
    const selected = await bestHoldingSequence(command, env, estimateGoalStep, async () => checked.display ?? {}, given.reply.routeProfile, checked.fees).catch(() => undefined);
    if (generation.current !== ticket || contextChange(snapshotOf(env), snapshotOf(environmentNow()))) return null;
    if (selected === undefined) return refuseFunding(result, env, []);
    return published(selected ? proposeHoldingSequence(result, env, selected.command, selected.sentence, selected.ways) : result);
  }, [environmentNow, fund]);
  /**
   * BUILD-FLOFI-DEFI-INTELLIGENCE-001 (B03, B04): what FloFi asked for to answer about yields: the public markets, the person's portfolio, or both at once when their own assets are compared.
   * The two are read apart: the request for the markets is the same whatever they hold.
   */
  const readYields = useCallback(async (reply: Pick<CopilotReply, 'yieldRead' | 'portfolioRead'>, facts: YieldFacts | undefined, settled: () => Promise<void>): Promise<{ readonly yieldFacts?: YieldFacts; readonly portfolioReport?: PortfolioReadResult }> => {
    const both = () => { const own = reply.portfolioRead ? readPortfolio(settled, !reply.yieldRead) : null; return Promise.all([reply.yieldRead ? readYieldMarkets(reply.yieldRead, facts) : null, own]); };
    const [yieldFacts, portfolioReport] = await (reply.yieldRead ? reading(reply.portfolioRead ? 'show_portfolio_yield' : 'discover_yield_markets', both) : both());
    return { ...yieldFacts ? { yieldFacts } : {}, ...portfolioReport ? { portfolioReport } : {} };
  }, [readPortfolio, reading]);
  /** Whose this page is now, by the same opaque key the conversation keeps with what it showed. */
  const whose = useCallback((): string => { const { evm, solana } = positionOwners(latest.current); return portfolioKeyOf({ wallet: evm, verified: { orcaPrice: null, orcaPositions: null, remaining: [], solanaOwner: null, lendingOwner: solana }, accountKey: accountRef.current?.scope ?? null }); }, []);
  /** BUILD-FLOFI-POSITION-GUARDIAN-001 (P09): the reads one message about the person's Guardians needs, and the same message answered again with them, until FloFi has its answer. Null: the conversation ended. */
  const guard = useCallback(async (settled: () => Promise<void>, first: TurnStart, answer: (facts: GuardianFacts) => TurnStart | null, ended: () => boolean): Promise<TurnStart | null> => {
    // BUILD-FLOFI-AI-ORCHESTRATION-001: with the agent no reader of phrases says that a message is about them, so the wallets being restored are waited for here (nothing, when the message already waited).
    if (first.kind === 'LOCAL' && first.reply.guardianRead) { await settled(); if (ended()) return null; }
    const owners = positionOwners(latest.current), shown = owners.evm ? { namespace: 'eip155' as const, address: owners.evm } : owners.solana ? { namespace: 'solana' as const, address: owners.solana } : null;
    // A read of its own (`signal`): one started before the account changed is never joined, whoever asked it.
    // With the agent it names the account of the page, as every read of the person's own does.
    const scope = agentic.current ? accountRef.current?.scope ?? undefined : undefined, named = scope === undefined ? [] as const : [scope] as const;
    const read = guardianReader({ guardians: () => guardiansSnapshot(new AbortController().signal, shown, ...named), history: rule => guardianHistory(rule, ...named), portfolio: () => readPortfolio(settled), prepare: (owner, request) => prepareGuardian(owner, request, ...named), whose });
    let start: TurnStart = first, facts: GuardianFacts = {};
    for (let reads = 0; start.kind === 'LOCAL' && start.reply.guardianRead && reads < GUARDIAN_READS_PER_TURN; reads++) {
      const { guardianRead } = start.reply, known: GuardianFacts = facts;
      facts = await reading('manage_guardians', () => read(guardianRead, known));
      if (ended()) return null;
      start = answer(facts) ?? start;
    }
    return start;
  }, [readPortfolio, reading, whose]);
  const interpret = useCallback(async (text: string, { surface, apart }: CopilotTurn = {}): Promise<CopilotReply> => {
    setBusy(true);
    let turn = generation.current;
    const started = turnBase.current;
    const ended = () => generation.current !== turn;
    // The conversation this turn was written in has ended: its answer is not shown (the chat drops it) and changes nothing.
    const dropped: CopilotReply = { kind: 'FAILED', code: 'COPILOT_CONVERSATION_ENDED', text: '', notes: [], options: [] };
    // One wait for the wallets being restored serves the whole message, before the question is read and before the portfolio is.
    const settled = walletsWait(portfolioWallets);
    try {
      // Local clarification answers use the same validated catalogs as model turns. Retry a previous load failure on a new user turn.
      // The networks of the tokens listed or studied last count as named, as on the channels ("buy 25 USDC of the second token when ...").
      const { market: listed, segment, draft } = conversation.current;
      // A question about the person's funds asked while the page is still restoring their wallets waits for them, a moment at most.
      // BUILD-FLOFI-AI-ORCHESTRATION-001: what an agent reads waits too, whatever it is about: the answer is for the wallets the message was sent with, and one restored meanwhile would discard it.
      if (agentic.current && !asked.current.structured || needsWallets(conversation.current, text, contextNow()) || aboutOwnWallet(text) || asksGuardians(conversation.current, text, contextNow())) { await settled(); if (ended()) return dropped; }
      await ensureCopilotCatalogs([...segment, text, monitorNetworkNames([...listed?.list ?? [], ...listed?.focus ?? []])].join('\n'), draft?.intent);
      // BUILD-FLOFI-LIQUIDITY-LIFECYCLE-001: a short answer about a position (FloFi's open position question, or a change right after it prepared one) is
      // resolved locally from the verified facts: facts older than POSITION_FACT_LIMITS.freshMs are read again first, never for longer than a moment
      // (a slow read leaves the facts already known; Simulate and Review read the position again in any case).
      const positioned = conversation.current.draft?.intent.kind === 'POSITION' || conversation.current.referents[0]?.command.type === 'MANAGE_LIQUIDITY_POSITION';
      if (positioned && !devnetPositions(latest.current))
        await Promise.race([loadPositions().catch(() => undefined), new Promise(resolve => setTimeout(resolve, POSITION_REFRESH_WAIT_MS))]);
      if (ended()) return dropped;
      // The workflow, proposal and wallet this message is written against, taken before FloFi reads the saved names: a change while it reads them
      // (or while the model interprets) discards the late answer, exactly as without the read.
      const sent = contextNow();
      // The account's saved names, read again when stale (signed out or not available: none, and nothing is offered).
      // Never more than a moment: a slow read leaves the turn with the list already known.
      // Those of the account this page was loaded for: with another one signed in in another tab, its "Ana" is nobody the person can mean here.
      // BUILD-FLOFI-AI-ORCHESTRATION-001: a page that never knew them waits longer, and its message goes to no model without them (`withoutContacts`). A page nobody is signed in to has none to wait for.
      const scope = accountRef.current?.scope ?? null, list = contactsNow(), knew = contactsKnown(list, scope), reads = loadSavedRecipients({ ifStale: true, scope: scope ?? undefined }).catch(() => undefined);
      const hold = (list: SavedRecipientsState) => { if (contactsKnown(list, scope) && (list.recipients.length || contactsHeld.current?.scope !== scope)) contactsHeld.current = { scope, recipients: list.recipients }; };
      hold(list);
      if (!agentic.current || !guest.current) await Promise.race([reads, new Promise(resolve => setTimeout(resolve, agentic.current && !knew ? CONTACTS_FIRST_MS : CONTACTS_AGAIN_MS))]);
      if (ended()) return dropped;
      const now = contactsNow(), over = scope !== null && now.code !== null && SESSION_OVER.has(now.code) ? now.code : null;
      hold(now);
      const held = over && contactsHeld.current?.scope === scope ? contactsHeld.current.recipients : null, withoutContacts = agentic.current && !guest.current && !contactsKnown(now, scope) && !held;
      // The names this page knew stay out of what a model reads, and stand for nobody.
      if (agentic.current && held?.length) conversation.current = withContactsNamed(conversation.current, contactsNamed([...conversation.current.transcript.map(entry => entry.text), text].join('\n'), held), held);
      // BUILD-FLOFI-CONVERSATION-HISTORY-001: a restored question answered in the exact context it was asked in is bound to it (otherwise stale).
      // P08: after the saved names are known, so the recipients a kept payment request named are found again (by id) and masked again.
      rebind(snapshotOf(sent));
      if (agentic.current && namedThen.current.length) {
        const list = contactsNow();
        conversation.current = withContactsNamed(conversation.current, namedThen.current, list.recipients);
        if (list.status === 'READY') namedThen.current = [];
      }
      const before = conversation.current;
      // Engineering certification only: a local percentage answer about the Devnet pool reads the Devnet price first (mainnet pools are read on request).
      // The Devnet pool is named or implied (Orca with no network, a devUSDC deposit); the answer is a written percentage or the number FloFi asked for.
      const draftText = JSON.stringify(before.draft?.intent ?? null);
      const devnetPool = /SOLANA_DEVNET|devUSDC/i.test(draftText) || (/"protocol":"ORCA"/.test(draftText) && /"network":null/.test(draftText));
      const percentAnswer = /%|percent|por\s?cento/i.test(text) || (/^COPILOT_RANGE_PERCENT_/.test(before.draft?.code ?? '') && /^\s*\d+(?:[.,]\d+)?\s*$/.test(text));
      const devnetPercent = activeNetworkScope() === 'ENGINEERING' && Boolean(before.draft) && devnetPool && percentAnswer;
      if (devnetPercent) {
        let timer: ReturnType<typeof setTimeout> | undefined;
        const loaded = await Promise.race([loadVerified({ rangeUnit: 'PERCENT' }).then(() => true),
          new Promise<boolean>(resolve => { timer = setTimeout(() => resolve(false), POOL_READ_TIMEOUT_MS); })]).finally(() => clearTimeout(timer));
        if (ended()) return dropped;
        // A read that did not answer in time leaves no price for this turn: an earlier price is never shown as the current one.
        if (!loaded) fetched.current = { ...fetched.current, price: null };
      }
      // BUILD-FLOFI-DEFI-INTELLIGENCE-001 (C04): what a condition names is looked up here (the markets of a network, the person's own snapshot) and the same message is read again with it.
      const lookUp = conditionReader({ markets: conditionMarkets, portfolio: () => readPortfolio(settled) });
      // One message makes at most LENDING_READS_PER_TURN reads in all: the local answer and the interpreted one share the bound and the facts read.
      let lending: CopilotLendingFacts | undefined, lendingReads = 0;
      /**
       * One local reading of this message (`begin`), read again with each fact it asks for until FloFi has its answer: a Guardian, a pool's price, a lending position, market data, what a condition
       * names, the person's own funds and the yield markets. Null: there is no local answer. 'ENDED': the conversation it belonged to did.
       */
      const locally = async (begin: (env: CopilotEnvironment) => TurnStart | null, opening: CopilotEnvironment): Promise<TurnStart | null | 'ENDED'> => {
        let start = begin(opening);
        if (start?.kind === 'LOCAL' && start.reply.guardianRead) {
          start = await guard(settled, start, guardianFacts => begin({ ...contextNow(), ...recipientsNow(), guardianFacts }), ended);
          if (!start) return 'ENDED';
        }
        // BUILD-P1: FloFi needs a pool's current price for this answer: read it (read-only, this turn only) and answer the same message again with it.
        // A request touching several pools (a composition) asks for each in turn, up to POOL_READS_PER_TURN reads for this message.
        const reads: PoolPriceRead[] = [];
        while (start?.kind === 'LOCAL' && start.reply.pool && reads.length < POOL_READS_PER_TURN) {
          reads.push(await readPool(start.reply.pool));
          if (ended()) return 'ENDED';
          // Answered against the context as it is now: a wallet, workflow or proposal change during the read ends the request (never a stale answer).
          start = begin(withPoolReads({ ...contextNow(), ...recipientsNow() }, reads));
        }
        // BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: FloFi needs a Kamino Lend / Jupiter Lend read (the owner's positions, a rate comparison) for this answer:
        // read it (read-only, this turn only) and answer the same message again with it.
        for (; start?.kind === 'LOCAL' && start.reply.lendingRead && lendingReads < LENDING_READS_PER_TURN; lendingReads++) {
          lending = await readLending(start.reply.lendingRead, contextNow().verified?.lendingOwner ?? null, lending);
          if (ended()) return 'ENDED';
          start = begin(withLendingReads(withPoolReads({ ...contextNow(), ...recipientsNow() }, reads), lending));
        }
        // CG-004: FloFi needs CoinGecko market data (a Solana discovery, research on exact mints) for this answer: read it (read-only, this message only)
        // and answer the same message again with it. A market answer is FloFi's own (never interpreted), so only the local answer reads.
        let market: CopilotMarketFacts | undefined;
        for (let marketReads = 0; start?.kind === 'LOCAL' && start.reply.marketRead && marketReads < MARKET_READS_PER_TURN; marketReads++) {
          market = await readMarketListed(start.reply.marketRead, market);
          if (ended()) return 'ENDED';
          start = begin({ ...withLendingReads(withPoolReads({ ...contextNow(), ...recipientsNow() }, reads), lending), marketFacts: market });
        }
        let conditions: ConditionReadFacts | undefined;
        for (let conditionReads = 0; start?.kind === 'LOCAL' && (start.reply.conditionRead || conditions && start.reply.marketRead) && conditionReads < CONDITION_READS_PER_TURN; conditionReads++) {
          if (start.reply.conditionRead) conditions = await lookUp(start.reply.conditionRead, conditions); else market = await readMarket(start.reply.marketRead!, market);
          if (ended()) return 'ENDED';
          start = begin({ ...contextNow(), ...recipientsNow(), ...market ? { marketFacts: market } : {}, ...conditions ? { conditionFacts: conditions } : {} });
        }
        // BUILD-FLOFI-DEFI-INTELLIGENCE-001 (A04): a question about the person's own funds is answered from one read of their portfolio, by FloFi and never by a model.
        // B03: a question about yield markets, from reads of public data; beside a portfolio, both are read at once and compared here.
        let own: Awaited<ReturnType<typeof readYields>> = {};
        for (let reads = 0; start?.kind === 'LOCAL' && (start.reply.portfolioRead || start.reply.yieldRead) && reads < YIELD_READS_PER_TURN; reads++) {
          own = { ...own, ...await readYields(start.reply, own.yieldFacts, settled) };
          if (ended()) return 'ENDED';
          start = begin({ ...contextNow(), ...recipientsNow(), ...own });
        }
        return start;
      };
      // BUILD-FLOFI-INTELLIGENCE-001: one content-free turn record (counters and codes only), best effort and never awaited by the chat.
      const measure = (reply: CopilotReply, next: CopilotConversation, interpreted: string | null) =>
        void copilotTurnReport(turnMetrics(before, reply, next, interpreted, 'WEB')).catch(() => undefined);
      let depositTried = false;
      /** The page as it is now, with what the other calls of this answer are about: a step FloFi reads again, once it found its amount or its place, is read as it was the first time. */
      let besideNow = '';
      const turnNow = (): CopilotEnvironment => besideNow ? { ...environmentNow(), beside: besideNow } : environmentNow();
      const fillSource = async (result: AgentTurnResult): Promise<AgentTurnResult | null> => {
        const { snapshot: original } = result.next.draft!, evm = original.wallet, solana = original.solanaOwner ?? null;
        const unchanged = () => !ended() && !contextChange(original, snapshotOf(turnNow()));
        if (!evm && !solana || !unchanged()) return ended() ? null : result;
        const pool = poolAsked(result.next, turnNow());
        if (pool) {
          const [report, context] = await Promise.all([readPortfolio(settled, false).catch(() => null), networkFees()]);
          return !unchanged() ? ended() ? null : result : report?.ok ? answerPool(result.next, turnNow(), poolNetworks(pool, report.report.snapshot, { evm, solana }, context)) ?? result : result;
        }
        const loan = loanAsked(result.next, turnNow());
        if (loan) {
          // BUILD-FLOFI-UFA-008 (P03): which debt, deposit or collateral it is about comes from the person's own positions, and then from the markets those are in.
          const report = await readPortfolio(settled, false).catch(() => null);
          if (!unchanged()) return ended() ? null : result;
          if (!report?.ok || report.report.snapshot.mocked) return result;
          const { snapshot } = report.report, places = loanPlaces(loan, snapshot, { evm, solana }), wanted = loanMarketIds(loan, places), read: YieldRead | null = wanted.length ? { kind: 'IDS', ids: wanted.slice(0, LOAN_MARKETS) } : null;
          const [facts, context] = await Promise.all([read ? reading('discover_yield_markets', () => readYieldMarkets(read)) : null, networkFees()]);
          if (!unchanged()) return ended() ? null : result;
          const choice = chooseLoan(loan, places, read && facts ? readOf(facts, read)?.answer?.markets.markets ?? [] : [], snapshot, { evm, solana }, context), answered = choice && answerLoan(result.next, turnNow(), choice);
          if (!choice || !answered?.reply.lendingRead) return answered ?? result;
          // A part or all of a position on Solana: the engine reads the position itself, as it does for one that was named.
          const held = await readLending(answered.reply.lendingRead, contextNow().verified?.lendingOwner ?? null, undefined);
          return !unchanged() ? ended() ? null : result : answerLoan(result.next, withLendingReads(turnNow(), held), choice) ?? result;
        }
        // Once for a message: what could not be chosen is not read and compared again for the question that is left.
        const deposit = depositTried ? null : depositAsked(result.next, turnNow()), ids = deposit ? depositMarketIds(deposit) : [], markets: YieldRead | null = ids.length ? { kind: 'IDS', ids } : null;
        // BUILD-FLOFI-UFA-008: the balances and the markets of the asset are read at once, and neither request says anything of the other.
        const [report, facts] = await Promise.all([readPortfolio(settled, false).catch(() => null), markets ? reading('discover_yield_markets', () => readYieldMarkets(markets)) : null]);
        depositTried ||= deposit !== null;
        if (!unchanged()) return ended() ? null : result;
        const funding = await fundingOffered();
        const listed = markets && facts ? readOf(facts, markets)?.answer?.markets : null;
        if (deposit && listed && report?.ok) {
          const here = turnNow(), context = await networkFees(), quote: typeof estimateGoalStep = (...request) => !funding || !unchanged() ? Promise.resolve(null) : estimateGoalStep(...request);
          const choice = await reading('find_routes', () => chooseDeposit(deposit, listed.markets, here.context, report.report.snapshot, { evm, solana }, quote, context, listed.sources.some(source => source.status === 'PARTIAL' || source.status === 'UNAVAILABLE')).catch(() => null));
          if (!unchanged()) return ended() ? null : result;
          const answered = choice && answerDeposit(result.next, turnNow(), choice);
          if (answered) {
            if (choice.kind === 'CHOSEN' && answered.reply.command) { compared.current.set(answered.reply.command, { way: choice.pick.plan ? { kind: 'PLAN', plan: choice.pick.plan } : { kind: 'ENOUGH' }, from: deposit.from }); feeReads.current.set(answered.reply.command, context); }
            return answered;
          }
        }
        const intent = financialIntentOf(result.next, turnNow());
        const fees = funding && report?.ok && intent?.goal === 'SEND' && intent.spends && !intent.network && intent.amount?.kind === 'TOKEN' ? await networkFees() : null;
        if (!unchanged()) return ended() ? null : result;
        const env = turnNow(), found = resolveSourceAsked(result.next, env, report, { evm, solana }, { funding, ...fees ? { fees } : {} }) ?? result;
        if (intent && !intent.network && found.reply.command) flexibleSources.current.add(found.reply.command);
        if (fees && found.reply.command) feeReads.current.set(found.reply.command, fees);
        if (funding && found.reply.command) { const plain = resolveSourceAsked(result.next, env, report, { evm, solana }) ?? result; if (!plain.reply.command) unplanned.current.set(found.reply.command, plain); }
        return found;
      };
      // Both a local answer and the agent's typed workflow call can leave a single amount open.
      // Resolve it once, before model feedback. A failed read leaves the existing balance controls available.
      const fillShare = async (given: AgentTurnResult): Promise<AgentTurnResult | null> => {
        if (ended()) return null;
        // BUILD-FLOFI-UFA-003: where the money can come from, before how much of it. Read only when it can answer what FloFi is about to ask.
        if (placeAsked(given.next)) return given;
        const result = given.reply.kind === 'CLARIFICATION' && (sourceAsked(given.next, turnNow()) || !depositTried && depositAsked(given.next, turnNow()) || loanAsked(given.next, turnNow()) || poolAsked(given.next, turnNow())) ? await fillSource(given) : given;
        if (!result || ended()) return null;
        const request = result.reply.kind === 'CLARIFICATION' ? engineAwaitingAmount(result.next) : null;
        if (!request?.relative || activeNetworkScope() !== 'PUBLIC_MAINNET') return result;
        const source = amountSource(request), original = result.next.draft!.snapshot;
        const unchanged = () => !ended() && !contextChange(original, snapshotOf(turnNow()));
        const fallback = { reply: result.reply, next: result.next };
        // A context that changed (another wallet, network or workflow) answers with the engine's own reply; only an ended turn says nothing.
        if (!unchanged()) return ended() ? null : result;
        const solana = original.solanaOwner ?? null;
        if (!source) return fallback;
        if (workflowTouches(original.workflow, source)) return shareUnread(fallback, 'PLAN');
        if (!(source.ecosystem === 'evm' ? original.wallet : solana)) return shareUnread(fallback, 'WALLET');
        const { shortcutPortfolio } = await import('../appv2/portfolio-store');
        if (!unchanged()) return ended() ? null : fallback;
        const portfolio = await shortcutPortfolio(original.wallet, solana, source.ecosystem, 0).catch(() => null);
        if (!unchanged()) return ended() ? null : fallback;
        return portfolio && resolveWalletShare(result.next, turnNow(), portfolio) || shareUnread(fallback, 'UNREAD');
      };
      // BUILD-FLOFI-UX-COPILOT-RELIABILITY-001 (P01): every amount of a request of several that FloFi can read by itself, one after the other: the share of a balance a step leaves with, then the indicative
      // delivery of an earlier step as the most the next one may use. What could not be read stays FloFi's question, or, in a draft, a card with its amount left to set.
      const fillOpen = async (given: AgentTurnResult): Promise<AgentTurnResult | null> => {
        let result: AgentTurnResult | null = given;
        for (let filled = 0; filled < OPEN_AMOUNTS_PER_TURN; filled++) {
          const open: AgentTurnResult = result;
          result = await fillShare(open);
          if (!result || ended()) return null;
          const asked = result.reply.kind === 'CLARIFICATION' ? stepQuoteAsked(result.next, turnNow()) : null;
          if (asked) {
            const { reply, next }: AgentTurnResult = result, original = next.draft!.snapshot;
            const quote = await reading('find_routes', () => estimateGoalStep(asked.workflow as Parameters<typeof estimateGoalStep>[0], asked.owner, asked.destination, AbortSignal.timeout(STEP_QUOTE_MS)).catch(() => null));
            if (ended()) return null;
            if (contextChange(original, snapshotOf(turnNow()))) return { reply, next };
            result = quote && resolveStepCap(next, turnNow(), quote.expected) || { reply, next };
          }
          // Nothing else was filled, or nothing is open any more.
          if (result.reply.kind !== 'CLARIFICATION' || result.next.draft?.question === open.next.draft?.question && result.next.draft?.intent === open.next.draft?.intent) break;
        }
        return result.reply.kind === 'CLARIFICATION' && (stepQuoteAsked(result.next, turnNow()) || engineAwaitingAmount(result.next)?.relative) && draftAsStands(result.next, turnNow()) || result;
      };
      const start = await locally(env => startTurn(before, text, env), { ...(devnetPercent ? contextNow() : sent), ...recipientsNow() });
      if (start === 'ENDED' || !start) return dropped;
      /** A local answer, with nothing of it a model's. */
      const own = async (local: { readonly reply: CopilotReply; readonly next: CopilotConversation }): Promise<CopilotReply> => {
        conversation.current = local.next;
        if (!local.next.draft && !local.next.batchQuestion) restored.current = null;
        measure(local.reply, local.next, 'LOCAL');
        return show(await settle(withRecall(local.reply, local.next)));
      };
      if (start.kind === 'LOCAL') {
        if (ended()) return dropped;
        const resolved = await fillOpen(start);
        const local = resolved && await route(resolved);
        return !local || ended() ? dropped : await own(local);
      }
      if (withoutContacts) {
        const refused = finishAgentTurn(start.turn, { ok: false, code: CONTACTS_UNREAD }, environmentNow()), language = (replyLanguageRef.current ?? start.turn.state.language) === 'PT' ? 'PT' as const : 'EN' as const;
        conversation.current = refused.next;
        // With another account signed in here, sending it again would end the same way: that answer has no code, so it is not offered. Signed in again, it is read and sent.
        const { code, ...said } = refused.reply;
        if (code !== CONTACTS_UNREAD) return show(await settle(refused.reply));
        return show(await settle({ ...said, ...over === 'ACCOUNT_SESSION_CHANGED' ? {} : { code }, text: over ? accountProblem(over, language) ?? translate(language, accountMessage(over)) : ASSIST_COPY[language].contactsUnread }));
      }
      // BUILD-CHAT-LEARNING-001: which proven wallet's memory, and this conversation's own aliases (a glossary hint the server re-validates).
      // BUILD-FLOFI-AI-ORCHESTRATION-001: an agent is told what the person said a word means, and nothing FloFi inferred from their words.
      const { agentRequest } = start, options = learningView.current?.enabled ? { identity: identity.current, aliases: start.turn.state.aliases ?? [], adapted: agentRequest ? [] : start.turn.state.adapted ?? [] } : undefined;
      const pending = start.turn, words = pending.state.segment.join('\n');
      // BUILD-FLOFI-AGENTIC-INTELLIGENCE-001: the conversational agent answers this turn (the model owns the reasoning and the words). The interpreter
      // stays for replay mode and when the agent is switched off on this server.
      // Words a model starts to write about the person's own funds may be a refusal FloFi is about to replace with the report: they are not shown as they are written.
      // Only of an action: what a model answers to a typed sentence is shown as it is.
      const quiet = asked.current.structured && mentionsOwnFunds(text);
      // BUILD-FLOFI-AGENTIC-PERFORMANCE-001: streamed through FloFi's endpoint (the answer appears as it is written, the running steps are named,
      // and the tab's server actions stay free for Simulate and Review); the server action answers only when the endpoint could not be used.
      /** What the model has written of the answer being streamed. */
      let written = '';
      const ask = async (request: CopilotAgentRequest, silent = quiet): Promise<CopilotAgentResult> => {
        const controller = new AbortController();
        // A call FloFi's engine sent back is still the same request being prepared, and its line stays.
        stopper.current = controller; written = ''; setStreamed(view.current?.progress ? { ...view.current, text: '' } : null); setStoppable(true);
        try {
          const streamedResult = await streamCopilotAgent(request, options, { signal: controller.signal,
            onEvent: event => {
              if (ended() || silent && event.type === 'text') return;
              if (event.type === 'text') written = event.text;
              // A contact is called by its name as it is written, as in the message it becomes.
              setStreamed(nextStreamView(view.current, event.type === 'text' ? { type: 'text', text: streamedNames(event.text, pending.state.recipientMasks) } : event));
            } });
          return streamedResult ?? await copilotAgent(request, options) as CopilotAgentResult;
        } catch { return { ok: false, code: 'COPILOT_UNAVAILABLE' }; }
        finally { if (stopper.current === controller) { stopper.current = null; setStoppable(false); } }
      };
      let answer: CopilotAgentResult | null = agentRequest ? await ask(agentRequest) : null;
      /** The person's message is in the history. */
      let told = false;
      /** The person stopped the turn: nothing more of it is said or done. The history has the message, and that what it does not show was not done, so the next one can be about it. */
      const stopped = (): CopilotReply => {
        if (ended()) return dropped;
        const { recipientMasks } = pending.state, at = told ? conversation.current : { ...before, ...recipientMasks ? { recipientMasks } : {} };
        conversation.current = noteSurfaceReply(at, told ? '' : text, STOPPED_RECALL);
        return dropped;
      };
      if (answer && !answer.ok && answer.code === 'COPILOT_CANCELLED') {
        // What was written so far is what they read: it stays as it is, and is an answer in words like any other.
        const words = written.trim() && !ended() ? finishAgentTurn(pending, { ok: true, text: written, intent: null, lifecycle: null }, environmentNow()) : null;
        if (words?.reply.kind !== 'ANSWER' || !words.reply.text.trim() || asksRead(words.reply)) return stopped();
        conversation.current = words.next; told = true; stopped();
        return show(await settle(withRecall(words.reply, words.next)));
      }
      // The operator switched the agent off while this page was open (the break-glass): this turn and the next ones use the interpreter.
      if (answer && !answer.ok && answer.code === 'COPILOT_NOT_CONFIGURED') { agentic.current = false; setAgent(false); answer = null; }
      let result: CopilotResultV2 = { ok: false, code: 'COPILOT_UNAVAILABLE' };
      if (!answer) { try { result = await copilotInterpret(start.request, options) as CopilotResultV2; } catch { /* unavailable */ } }
      const later: PoolPriceRead[] = [];
      let portfolioLater: PortfolioReadResult | undefined, marketLater: CopilotMarketFacts | undefined, yieldsLater: YieldFacts | undefined, conditionsLater: ConditionReadFacts | undefined;
      const withFacts = (read: CopilotEnvironment): CopilotEnvironment => ({ ...withLendingReads(withPoolReads(read, later), lending), ...portfolioLater ? { portfolioReport: portfolioLater } : {}, ...marketLater ? { marketFacts: marketLater } : {},
        ...yieldsLater ? { yieldFacts: yieldsLater } : {}, ...conditionsLater ? { conditionFacts: conditionsLater } : {} });
      /**
       * One answer through FloFi's deterministic engine, with the read-only facts it asks for (pool prices, lending reads, markets, the person's own funds) read and applied. The same
       * engine resolves an interpreted intent and a capability the agent called: nothing the model writes is a proposal before this. Null: the conversation ended.
       */
      const answered = async (finish: (env: CopilotEnvironment) => AgentTurnResult): Promise<AgentTurnResult | null> => {
        // A portfolio that could not be read for one thing the message asked is read again for the next.
        if (portfolioLater?.ok === false) portfolioLater = undefined;
        const again = () => finish(withFacts(environmentNow()));
        let finished = again();
        // P09: the model named what the person asks of their Guardians: FloFi reads them now and answers in the model's place.
        if (finished.reply.guardianRead) {
          const guarded = await guard(settled, { ...finished, kind: 'LOCAL' }, guardianFacts => ({ ...finish({ ...environmentNow(), guardianFacts }), kind: 'LOCAL' }), ended);
          return guarded?.kind === 'LOCAL' ? { reply: guarded.reply, next: guarded.next } : null;
        }
        const left = { conditions: CONDITION_READS_PER_TURN, own: MARKET_READS_PER_TURN };
        for (;;) {
          const { pool, lendingRead, conditionRead, marketRead, portfolioRead, yieldRead } = finished.reply;
          if (pool && later.length < POOL_READS_PER_TURN) later.push(await readPool(pool));
          else if (lendingRead && lendingReads < LENDING_READS_PER_TURN) { lendingReads += 1; lending = await readLending(lendingRead, contextNow().verified?.lendingOwner ?? null, lending); }
          // C04: a condition with a trade reaches FloFi through the model; what it names is looked up the same way.
          else if (conditionRead && left.conditions-- > 0) conditionsLater = await lookUp(conditionRead, conditionsLater);
          else if (marketRead && left.own-- > 0) marketLater = await (answer ? readMarketListed : readMarket)(marketRead, marketLater);
          // The model asked FloFi to show the person's portfolio (or refused it): FloFi reads it now, the portfolio itself or its price moves, and answers in the model's place.
          else if ((portfolioRead || yieldRead) && left.own-- > 0) { const read = await readYields(finished.reply, yieldsLater, settled); portfolioLater = read.portfolioReport ?? portfolioLater; yieldsLater = read.yieldFacts ?? yieldsLater; }
          else return finished;
          if (ended()) return null;
          finished = again();
        }
      };
      if (!answer) {
        const intent = result.ok ? result.intent : null;
        // BUILD-BASE-001: catalog-network symbols resolve only in validated catalogs: load those this request or its intent names (where enabled).
        if (intent !== null) await Promise.all([ensureCopilotCatalogs(words, intent), loadVerified(intent, words)]);
        const read = await answered(env => finishTurn(pending, result, env)), filled = read && await fillShare(read), finished = filled && !ended() ? await route(filled) : null;
        if (!finished || ended()) return dropped;
        conversation.current = finished.next;
        measure(finished.reply, finished.next, result.ok ? String((result.intent as { kind?: unknown } | null)?.kind ?? '') || null : null);
        // The step of the execution journey the user asked for in their own words: the chat starts FloFi's own journey (never the model).
        return show(await settle(withRecall(finished.lifecycle ? { ...finished.reply, journey: finished.lifecycle } : finished.reply, finished.next)));
      }
      const spoken = () => conversation.current.language === 'PT' ? 'PT' as const : 'EN' as const;
      if (!answer.ok) {
        // BUILD-FLOFI-AI-ORCHESTRATION-001: the provider did not answer. FloFi's own readers read the message once, and what they answer is shown only when it is a read; otherwise it says that the
        // assistant did not answer, and the person sends it again. Nothing was done, so nothing is done twice.
        const local = await locally(env => localReadFallback(before, text, env), environmentNow());
        if (local === 'ENDED' || ended()) return dropped;
        if (local?.kind === 'LOCAL' && !asksRead(local.reply)) return await own(local);
        const unanswered = finishAgentTurn(pending, answer, environmentNow());
        conversation.current = unanswered.next;
        measure(unanswered.reply, unanswered.next, null);
        return show(await settle(unanswered.reply));
      }
      // ── The things the message asked for, in the order the model named them. Each is answered against the state the one before it left, and shown as its own message. ──────────────
      const whole = answer, queue: TurnPart[] = [...turnParts(whole, Boolean(surface?.keepsApart))], undone: TurnPart[] = [], beside = askedBeside(whole), contacts = pending.state.recipientMasks ?? [];
      besideNow = beside;
      /** The turn as the plan changes read it. A plan the same message opened is the one its next words are about: from then on, the turn is of that plan, and of the same wallets. */
      let asking: PendingTurn = pending;
      /** What this turn has already gone through: a correction of another call that names one again does not do it again. */
      const ran = new Set<string>(), drawnPrices = new Set<string>();
      /** The last answer, not shown yet: the chat shows it itself when nothing comes after it. */
      let waiting: { readonly reply: CopilotReply; readonly part: TurnPart } | null = null;
      let rounds = 0, skipped = false, worded = false, wrote = false;
      /** What each step that was left out asked for, so FloFi says which. */
      const leftOut: NotRunKind[] = [];
      halted.current = false;
      const flush = async (): Promise<boolean> => {
        const held = waiting;
        waiting = null;
        if (!held || !surface) return !ended();
        const shown = surface.reply(held.reply), words = held.part.step.kind === 'WORDS';
        // What was written as it came is a message now, in its place: it leaves the live line in the same render. The line of what is running stays until that is on screen.
        if (view.current?.text) setStreamed(view.current.progress ? { ...view.current, text: '' } : null);
        if (!await shown) undone.push(held.part);
        if (!words && !ended()) setStreamed(null);
        return !ended();
      };
      while (queue.length) {
        const part = queue.shift()!, { step, result: said } = part;
        if (!await flush()) return dropped;
        if (halted.current) return stopped();
        // Something is left to stop while this is being done.
        setStoppable(queue.length > 0);
        if (undone.some(earlier => needsDone(part, earlier, contacts)) || queue.some(later => redirects(later, part, contacts))) { skipped = true; if (step.kind !== 'WORDS') leftOut.push(step.kind === 'ASK' ? step.ask.kind : 'PLAN'); undone.push(part); continue; }
        const first = !told, state = first ? pending.before : conversation.current, id = stepKey(part);
        let out: AgentTurnResult | null;
        if (step.kind === 'ASK') {
          const { ask: wanted } = step;
          // Without its network's official catalog FloFi cannot tell one exact token from another.
          if (wanted.kind === 'AUTOMATIONS') await ensureCopilotCatalogs(callNetworks(wanted.asked));
          // What a repeated plan does is read from the plan itself, as it is now: nothing of it is taken from the model's call.
          const plan = wanted.kind === 'AUTOMATIONS' && repeatsPlan(wanted.asked) ? await planNow(environmentNow().workflow, spoken(), { unfinished: latest.current.workflow.authoringIncomplete || Boolean(latest.current.workflow.pending), written: wrote }) : null, withPlan = (env: CopilotEnvironment): CopilotEnvironment => plan ? { ...env, plan } : env;
          if (ended()) return dropped;
          const tried = answerAgentAsk(pending, state, wanted, withPlan(withFacts(environmentNow())), { first, result: said });
          if (tried.kind === 'SURFACE') {
            if (!surface) continue;
            conversation.current = tried.next;
            // What the account or a guided flow reads or writes takes a moment.
            if (!view.current?.progress && (wanted.kind === 'ACCOUNT' || wanted.kind === 'GUIDED')) setStreamed({ text: '', progress: 'TOOLS', tools: [wanted.kind] });
            const { market, recipientMasks } = tried.next, did = await surface.run(wanted, { text, first, words: pending.state.transcript.flatMap(entry => entry.role === 'user' ? [entry.text] : []), masks: recipientMasks ?? [],
              tokens: [...market?.portfolio ? [] : market?.list ?? [], ...market?.focus ?? []].flatMap(({ address, symbol }) => symbol ? [{ address, symbol }] : []), cards: tried.next.guardianCards ?? [] });
            // A plan it opened started the chat's follow-ups again, in this same conversation: the rest of the message goes on in it.
            if (did.moved) { turn = generation.current; setBusy(true); }
            if (ended() || did.left) return dropped;
            setStreamed(null);
            // Another plan is opened in the same thread, which is remembered with this message in it. After another wallet the conversation starts anew, and this message is the first of it, whatever was said before.
            const anew = did.moved && !conversation.current.transcript.length;
            // The names it read stay out of what a model reads there too, also one it changed meanwhile.
            if (anew && recipientMasks) conversation.current = { ...conversation.current, recipientMasks };
            if (did.recall) { conversation.current = noteSurfaceReply(conversation.current, anew || first && !did.moved ? text : '', did.recall); told = true; }
            if (!did.done) undone.push(part);
            // So is one with a step this turn put there itself.
            else if (opensPlan(part) || places(part)) { wrote = true; const { contextKey: _read, ...rest } = pending, { workflow: opened } = snapshotOf(environmentNow()); void _read; asking = { ...rest, snapshot: { ...pending.snapshot, workflow: opened } }; }
            ran.add(id!);
            continue;
          }
          // One thing that cannot be read never hides the others.
          const missed = (): AgentTurnResult => ({ reply: unread(spoken()), next: noteSurfaceReply(state, first ? text : '', UNREAD_RECALL) });
          out = await answered(env => { const got = answerAgentAsk(pending, state, wanted, withPlan(env), { first, result: said }); return got.kind === 'REPLY' ? { reply: got.reply, next: got.next, ...got.feedback ? { feedback: got.feedback } : {} } : missed(); }).catch(() => ended() ? null : missed());
          if (out && asksRead(out.reply)) out = missed();
        } else {
          const { intent } = said, plans = step.kind === 'PLAN' && intent !== null;
          // BUILD-BASE-001: catalog-network symbols resolve only in validated catalogs: load those this request or its intent names (where enabled).
          if (plans) await Promise.all([ensureCopilotCatalogs(words, intent), loadVerified(intent, words)]);
          if (ended()) return dropped;
          // P06: a new operation beside a workflow that ended is read against a workflow of its own. The model read the plan that is there, so that is what must not have changed since.
          const now = snapshotOf(environmentNow()), base = plans && !turnBase.current && STARTS_ONE.has(String((intent as { kind?: unknown }).kind)) && !contextChange(asking.snapshot, now) ? apart?.(said.typed?.placement) ?? null : null;
          if (base) { turnBase.current = base; aside.current = base; }
          const read: PendingTurn = base ? { ...asking, snapshot: snapshotOf(environmentNow()) } : asking, theirs = step.kind === 'WORDS' ? step.result : said;
          if (theirs.prices) drawnPrices.add(theirs.prices.text);
          out = await answered(env => finishAgentTurn(read, theirs, { ...env, beside }, first ? undefined : state));
          if (out) out = await fillOpen(out);
        }
        if (!out || ended()) return dropped;
        // FloFi's engine stopped the capability the agent called (something is missing, or FloFi cannot do it): the model hears it once or twice, so it
        // says it in its own words or corrects its arguments. FloFi's answer buttons, its open question and its state stay exactly as the engine left them.
        if (out.feedback && agentRequest && rounds < COPILOT_AGENT_LIMITS.maxFeedbackRounds) {
          rounds += 1;
          // Beside a corrected call the model has nothing to add to what it said already. Whether it only answers in words is known once it is whole.
          const again = await ask({ ...agentRequest, ...out.next.backtests ? { backtests: out.next.backtests } : {}, engine: { ...out.feedback, final: rounds === COPILOT_AGENT_LIMITS.maxFeedbackRounds } }, quiet || worded);
          if (ended()) return dropped;
          if (!again.ok && again.code === 'COPILOT_CANCELLED') return stopped();
          // The corrected call takes this one's place, from the state this one started with.
          const next = again.ok && (again.intent !== null || again.asks?.length) ? afterCorrection(part, again, queue, ran, Boolean(surface?.keepsApart)) : null;
          if (next) {
            queue.splice(0, queue.length, ...next.flatMap(item => !worded || item.step.kind !== 'WORDS' ? [item]
              : item.step.result.yields || item.step.result.backtest || item.step.result.prices && !drawnPrices.has(item.step.result.prices.text) ? [{ ...item, step: { ...item.step, result: { ...item.step.result, text: '' } } }] : []));
            turnBase.current = started; continue;
          }
          out = phraseAgentOutcome(out, again);
        }
        if (step.kind === 'PLAN') out = await route(out);
        if (!out || ended()) return dropped;
        if (halted.current) return stopped();
        if (id) ran.add(id);
        if (step.kind === 'PLAN' && said.intent !== null) wrote = true;
        if (step.kind === 'WORDS') worded = true;
        conversation.current = out.next; told = true; turnBase.current = started;
        // Everything after it is said in the language just asked for, or in the one they write in again.
        if (out.reply.languageSet !== undefined) replyLanguageRef.current = out.next.language === 'PT' ? 'PT' : 'EN';
        measure(out.reply, out.next, interpretedOf(said, step));
        // The step of the execution journey the user asked for in their own words: the chat starts FloFi's own journey (never the model).
        waiting = { reply: show(await settle(withRecall(out.lifecycle ? { ...out.reply, journey: out.lifecycle } : out.reply, out.next))), part };
        if (ended()) return dropped;
      }
      const cut = whole.truncated === true && !whole.text.trim() ? copilotCopy(spoken()).agentTruncated : null;
      setStoppable(false);
      if (!skipped && waiting) { const { reply } = waiting as { readonly reply: CopilotReply }; return cut ? { ...reply, notes: [...reply.notes, cut] } : reply; }
      if (!await flush()) return dropped;
      // Nothing follows what the chat itself did, except what was not done or was cut.
      const rest = skipped ? restNotDone(spoken(), leftOut) : null;
      if (rest) conversation.current = noteSurfaceReply(conversation.current, '', rest.recall);
      return rest || cut ? { kind: 'ANSWER', text: rest?.text ?? cut!, notes: rest && cut ? [cut] : [], options: [], recall: rest?.recall ?? CUT_RECALL } : { kind: 'ANSWER', code: COPILOT_TURN_SHOWN, text: '', notes: [], options: [] };
    } finally { if (!ended()) { setBusy(false); setStreamed(null); setStoppable(false); stopper.current = null; } }
  }, [contextNow, recipientsNow, environmentNow, show, settle, loadVerified, loadPositions, route, portfolioWallets, readPortfolio, readYields, guard]);
  /** P09: a choice pressed on a Guardian card. It is the person's answer to what FloFi asked, so it is read as one and not written as a message. Null: the conversation ended meanwhile. */
  const chooseGuardian = useCallback(async (then: GuardianThen, language?: 'EN' | 'PT'): Promise<CopilotReply | null> => {
    const turn = generation.current, ended = () => generation.current !== turn, before = conversation.current;
    replyLanguageRef.current = language ?? null; setBusy(true);
    try {
      const settled = walletsWait(portfolioWallets), answer = (guardianFacts: GuardianFacts, own: Partial<CopilotEnvironment> = {}) => guardianChosenTurn(before, then, { ...environmentNow(), guardianFacts, ...own });
      let start = await guard(settled, answer({}), answer, ended);
      if (start?.kind === 'LOCAL' && start.reply.portfolioRead) { const portfolioReport = await readPortfolio(settled); if (ended()) return null; start = answer({}, { portfolioReport }); }
      if (start?.kind !== 'LOCAL') return null;
      conversation.current = start.next;
      return withRecall(start.reply, start.next);
    } finally { if (!ended()) { setBusy(false); setStreamed(null); } }
  }, [environmentNow, guard, portfolioWallets, readPortfolio]);
  /**
   * BUILD-FLOFI-DEFI-INTELLIGENCE-001 (A04): the same portfolio answer on a deployment with no assistant (switched off, or not configured). FloFi reads and writes it itself, so it never
   * depended on one. Null: the message is about something else.
   */
  const portfolioAlone = useCallback(async (text: string): Promise<CopilotReply | null> => {
    const guarding = asksGuardians(conversation.current, text, contextNow()) !== null;
    if (!guarding && !asksPortfolio(conversation.current, text, contextNow(), true) && !asksYields(conversation.current, text, contextNow())) return null;
    setBusy(true);
    const turn = generation.current, ended = () => generation.current !== turn, before = conversation.current, settled = walletsWait(portfolioWallets);
    try {
      if (guarding || needsWallets(before, text, contextNow(), true)) await settled();
      let env = environmentNow(), start: TurnStart | null = portfolioOnlyTurn(before, text, env);
      if (start?.kind === 'LOCAL' && start.reply.guardianRead) {
        start = await guard(settled, start, guardianFacts => portfolioOnlyTurn(before, text, { ...environmentNow(), guardianFacts }), ended);
        if (!start) return { kind: 'FAILED', code: 'COPILOT_CONVERSATION_ENDED', text: '', notes: [], options: [] };
      }
      for (let reads = 0; start?.kind === 'LOCAL' && (start.reply.portfolioRead || start.reply.marketRead || start.reply.yieldRead) && reads < YIELD_READS_PER_TURN; reads++) {
        const { portfolioReport, yieldFacts } = env;
        env = { ...environmentNow(), ...portfolioReport ? { portfolioReport } : {}, ...yieldFacts ? { yieldFacts } : {}, ...start.reply.marketRead ? { marketFacts: await readMarket(start.reply.marketRead, env.marketFacts) } : await readYields(start.reply, yieldFacts, settled) };
        if (ended()) return { kind: 'FAILED', code: 'COPILOT_CONVERSATION_ENDED', text: '', notes: [], options: [] };
        start = portfolioOnlyTurn(before, text, env);
      }
      if (start?.kind !== 'LOCAL') return null;
      conversation.current = start.next;
      return withRecall(start.reply, start.next);
    } finally { if (!ended()) setBusy(false); }
  }, [contextNow, environmentNow, portfolioWallets, readYields, guard]);
  /** The Copilot's reply, or null when it is not enabled on this server (the caller shows its exact-grammar guidance). */
  const respond = useCallback(async (said: string, language?: 'EN' | 'PT', base?: Workflow, { structured = false, balance = false, ...given }: CopilotTurn = {}): Promise<CopilotReply | null> => {
    // BUILD-FLOFI-PRODUCT-FIX-003 (P05): after the assistant did not answer in time (or could not be reached), "Send again" resends the person's own
    // message unchanged: nothing to retype. Only that one message, only right after that failure; the engine's state was already kept (rollback).
    const again = unanswered.current && SEND_AGAIN.has(said.trim()) ? unanswered.current : null;
    unanswered.current = null;
    const written = again?.text ?? said;
    // V2-UX-TRANSFERS-002: a quoted private message ("… with the message 'Pagamento do seu caderno'") is taken out of the request before anything
    // reads it — the assistant, its learning and its reports receive the request without it — and waits for this request's Send step.
    const { request: text, message } = chatTransferMessage(written);
    if (message) setPendingChatMessage(message);
    // A09: this turn is answered in the person's conversational language (absent: the interface language, as before).
    replyLanguageRef.current = language ?? null;
    const resolved = await (status.current ?? Promise.resolve<CopilotMode>('off'));
    if (resolved === 'live' || resolved === 'replay') {
      turnBase.current = base ?? null; aside.current = turnBase.current;
      // "Send again" is a button; what it sends is the message, as it was written the first time.
      const mode = again?.asked ?? { structured, balance };
      asked.current = mode;
      const answer = await interpret(text, given).finally(() => { turnBase.current = null; if (asked.current === mode) asked.current = TYPED; });
      if (answer?.kind === 'FAILED' && answer.code && TRANSIENT_FAILURES.has(answer.code)) {
        unanswered.current = { text: written, asked: mode };
        return { ...answer, options: [...answer.options, translate(language ?? conversation.current.language, 'Send again')] };
      }
      return answer;
    }
    const own = await portfolioAlone(text);
    if (own) return own;
    // Off mode keeps the exact-grammar behaviour: unrecognized text discards the pending proposal.
    latest.current.workflow.dismissProposal();
    return null;
  }, [interpret, portfolioAlone]);
  const proposalSentence = useCallback((command: Command | undefined) => command ? proposals.current.get(command) ?? null : null, []);
  return { mode, agent, enabled: mode === 'live' || mode === 'replay', mayInterpret: mode === 'loading' || mode === 'live' || mode === 'replay', busy, respond, streamed, stop, stoppable,
    reset, proposalSentence, learning, refreshLearning, committed, clear, language, drafting, requestOpen, explaining, automationCreated: automationCreatedNow, automationDismissed: automationDismissedNow, automationZoned: automationZonedNow,
    pendingAside: () => {
      const current = conversation.current;
      return Boolean(current.draft?.question && current.transcript.at(-1)?.text !== askedLine(current.draft));
    },
    awaitingAmount: awaitingAmountNow, awaitingNetwork: awaitingNetworkNow, restorable, restore, holdsRequest,
    routeExact: async (command: Command, language: 'EN' | 'PT') => {
      const result = await route({ reply: { kind: 'PROPOSAL', command, text: '', notes: [], options: [] },
        next: { ...emptyConversation(), language } });
      // The amounts FloFi worked out from the balances stay the person's alone here too.
      if (agentic.current && result?.reply.command) for (const amount of result.next.derived ?? []) conversation.current = withBalanceAmount(conversation.current, environmentNow(), amount);
      return result?.reply ?? null;
    },
    /** Whether this message asks about the person's own funds or about yield markets, which FloFi answers with or without an assistant. */
    asksPortfolio: (text: string, structured = false) => { const env = asAction(contextNow(), structured); return asksPortfolio(conversation.current, text, env, mode === 'off') || asksYields(conversation.current, text, env); },
    /** P09: whether FloFi answers this message from the person's Guardians, and whether it only looks at them (`SEE`), which confirms nothing beside an open confirmation. */
    asksGuardians: (text: string, structured = false) => asksGuardians(conversation.current, text, asAction(contextNow(), structured)),
    chooseGuardian, whose,
    // ── BUILD-FLOFI-AI-ORCHESTRATION-001 ───────────────────────────────────────────────────────────────────────────────────────────────────
    /** Whether a model reads what the person types here: true, false, or null while this page does not know yet. */
    agentic: (): boolean | null => agentic.current ? true : told.current || known.current === 'off' || known.current === 'replay' ? false : null,
    /** The same, once it is known. */
    agentReady: async (): Promise<boolean> => { await status.current; return agentic.current; },
    /** What FloFi said by itself, in the history the model reads: its own content-free line, with the person's message when nothing kept it. A line said again right after itself is said once. */
    note: (line: string, said = '') => {
      const last = conversation.current.transcript.at(-1);
      if (agentic.current && (said || last?.role !== 'assistant' || last.text !== line)) conversation.current = noteSurfaceReply(conversation.current, said, line);
    },
    /** What the history keeps of this message in place of its words, or null (`keptInstead`). Asked before the message is answered: the choice it answers may be over after it. */
    keptInstead: (text: string, balance: boolean): string | null => agentic.current ? keptInstead(conversation.current, text, balance) : null,
    /** An amount of a plan the chat made itself from a balance button. */
    keepAmount: (amount: string) => { if (agentic.current) conversation.current = withBalanceAmount(conversation.current, environmentNow(), amount); },
    /**
     * Whether a card made under `key` is still of who is on this page: the same account, with every wallet it was made with still connected. One more connected since (the one a card asked for) changes
     * nothing; another in its place does.
     */
    mine: (key: string): boolean => {
      const { evm, solana } = positionOwners(latest.current), accountKey = accountRef.current?.scope ?? null;
      return [[evm, solana], [evm, null], [null, solana], [null, null]].some(([wallet = null, lendingOwner = null]) => portfolioKeyOf({ wallet, verified: { orcaPrice: null, orcaPositions: null, remaining: [], solanaOwner: null, lendingOwner }, accountKey }) === key);
    },
    /** Which conversation the Copilot is in: another number means that it started anew (another plan, wallet or conversation). */
    epoch: () => generation.current,
    /** The contacts this conversation mentioned, in the order a model numbers them ("[#2]"). */
    contacts: () => conversation.current.recipientMasks ?? [],
    /** The saved contacts a message names, as they are called now: what keeps their names from a model once the conversation is opened again. */
    contactsNamed: (text: string): readonly NamedContact[] => contactsNamed(text, contactsNow().recipients),
    /** The portfolio of the wallets on this page, for a card that needs it. */
    balanceSnapshot: balanceRead?.scope === (account?.scope ?? 'guest') ? balanceRead.report.report.snapshot : null,
    portfolio: () => readPortfolio(walletsWait(portfolioWallets)),
    /** Its card is under the newest message from now on, so of the ones on screen it is the last: "drop the first one" means what is seen first. */
    automationReplaced: (before: AutomationInput, after: AutomationInput) => {
      const next = automationReplaced(conversation.current, before, after), at = next.proposals?.findLastIndex(item => !item.created && sameRule(item.input, after)) ?? -1;
      conversation.current = at < 0 ? next : { ...next, proposals: [...next.proposals!.filter((_, index) => index !== at), next.proposals![at]!] };
    },
    /** The proposals still on screen beside a change of an automation that was created already: a correction takes the place of the ones that wait, and that one was of none of them. They come before the newest. */
    automationsKept: (inputs: readonly AutomationInput[]) => {
      const { proposals = [] } = conversation.current, key = whose(), gone = inputs.filter(input => !proposals.some(item => sameRule(item.input, input)));
      if (gone.length) conversation.current = { ...conversation.current, proposals: [...gone.map(input => ({ input, created: false, key })), ...proposals] };
    },
    /** P09: the cards on screen as they are now, after their owner changed a value, or closed or finished one. */
    guardianCards: (cards: readonly GuardianCard[]) => { conversation.current = guardianCardsShown(conversation.current, cards); },
    guardiansSaved: (ids: readonly string[]) => { conversation.current = guardiansSaved(conversation.current, ids, whose()); },
    guardianMemory: () => conversation.current.guardians ?? null,
    /** P09: the amounts of the workflow shown that no model is told: another one that starts with one of them is private too. */
    privateAmounts: (words = '') => {
      if (!agentic.current) return privateAmounts(contextNow());
      const env = contextNow();
      return privateAmounts({ ...env, derivedAmounts: planAmounts(env.workflow as Workflow, true, words) }, conversation.current);
    },
    /** P09: the exit of a rebalance was started here and its second half was not. */
    rebalanceOpen: () => Boolean(conversation.current.guardians?.reopen),
    /** BUILD-FLOFI-CLAIM-AND-YIELD-AUTOMATION-001: the Guardians asked for with a deposit, which nobody created yet. */
    guardiansWaiting: () => conversation.current.guardians?.key === whose() ? conversation.current.guardians?.waiting ?? null : null,
    marketMemory: () => {
      const market = conversation.current.market;
      return market?.portfolio ? null : marketPatchOf(market);
    },
    recall: (messages: readonly ChatMessage[], cards: readonly GuardianCard[] = []) => {
      const patch = marketPatchOf(messages.findLast(message => message.marketMemory !== undefined)?.marketMemory);
      namedThen.current = messages.flatMap(message => message.named ?? []);
      // The card stays on the page; once the plan changed after it, "make it 200" is about the plan and not about the alert.
      const cardAt = messages.findLastIndex(message => message.automationCard !== undefined), card = messages.slice(cardAt + 1).some(message => message.plan || message.steps?.length) ? null : openAutomationCard(messages);
      const boundary = messages.findLastIndex(message => message.role !== 'you' && (message.text === DRAFT_DISMISSED.EN || message.text === DRAFT_DISMISSED.PT));
      const transcript = bounded(messages.slice(boundary + 1).slice(-24).flatMap((message): import('../domain/copilot-conversation').TranscriptEntry[] => {
        // A pressed button that names a step or a position is recalled as the choice it was: its label says what that one pays or holds.
        // BUILD-FLOFI-AI-ORCHESTRATION-001: so is the figure of a balance button, by the note kept with it. What FloFi refused to read (a key, a private operation) is no more read now than it was then.
        // Nor is the private message quoted in a request: it was taken out before anything read the request, and it is on the page alone (`chatTransferMessage`).
        if (message.role === 'you') { const { request } = chatTransferMessage(message.text); return !request || keptFromModels(message.text) || requestsPrivacy(message.text) ? [] : [{ role: 'user', text: message.recall ?? optionChosen(message.text) ?? request, agent: true }]; }
        // What FloFi says by itself is recalled as the note the live conversation kept of it, and not at all without one.
        if (message.role !== 'ai' && message.recall === undefined) return [];
        // A private answer is recalled as the note kept with it, never as its text: what the person holds is theirs, after a reload too.
        return [{ role: 'assistant', text: recalledText(message), agent: true }];
      }));
      // A05: the report still last on the page is what "and on Base?" is about; its key is checked against the wallets and account of the next message.
      const portfolio = portfolioSubjectOf(messages.at(-1)?.portfolio);
      // B03: the markets numbered last, unless another list came after them: a number then means one of that list, or nothing.
      const at = messages.findLastIndex(message => message.yields !== undefined), listedAfter = (from: number) => messages.slice(from + 1).some(message => message.portfolio !== undefined || message.yields !== undefined || Boolean(message.marketMemory?.list?.length)), after = messages.slice(at + 1).some(message => message.portfolio !== undefined || Boolean(message.guardians?.ids.length || message.guardianCards?.length) || Boolean(message.marketMemory?.list?.length));
      const markets = at < 0 || after ? null : yieldContextOf(messages[at]!.yields), { last: _last, ...older } = markets ?? {}; void _last;
      const yields = markets && at === messages.length - 1 ? markets : markets ? older as typeof markets : null;
      // P09: the Guardians numbered last, by the same rule. The second half of a rebalance stays open whatever was listed after it, until it is prepared.
      const guardedAt = messages.findLastIndex(message => message.guardians !== undefined), held = guardedAt < 0 ? null : guardianMemoryOf(messages[guardedAt]!.guardians), { last: _shown, ...earlier } = held ?? { ids: [], key: '' }; void _shown;
      const guardians = !held ? null : listedAfter(guardedAt) ? held.reopen || held.waiting ? { ids: [], key: held.key, ...held.reopen ? { reopen: held.reopen } : {}, ...held.waiting ? { waiting: held.waiting } : {} } : null : guardedAt === messages.length - 1 ? held : earlier;
      const proposals = openAutomationCards(messages).map(({ input, ruleId, key }) => ({ input, created: Boolean(ruleId), key }));
      // The language asked for in this conversation, by its own line. The page keeps the same (`state/flofi-conversation.ts`).
      const chosen = languageChosenIn(messages, interfaceLanguageRef.current ?? 'EN');
      conversation.current = { ...conversation.current, ...chosen && chosen !== 'FOLLOW' && chosen.asked ? { languageSet: chosen.language, language: chosen.language } : {}, transcript, portfolio, yields, backtests: backtestMemoryOf(messages.findLast(message => message.backtests !== undefined)?.backtests), guardians, guardianAsk: null, guardianCards: cards.length ? cards : null, market: patch ? applyMarketPatch(null, patch) : null, ...proposals.length ? { proposals } : {},
        automation: card ? { input: card.input, created: Boolean(card.ruleId) } : null };
    },
    // BTC-NATIVE-001: the Solana owner the balance shortcuts read (the same one the Copilot's own amount question uses).
    solanaOwner: () => activeNetworkScope() === 'ENGINEERING' ? latest.current.orca.owner : positionOwners(latest.current).solana,
    // R09–R12: the account's saved recipients as this page holds them now (display only: the chat names a Batch Payment's recipients by label).
    savedRecipients: savedRecipientsNow };
}

/** The same context, for a message that is an action (`CopilotTurn.structured`). Without the agent it says nothing. */
const asAction = (env: CopilotEnvironment, structured: boolean): CopilotEnvironment => structured && env.agent ? { ...env, structured: true } : env;
type Now = { readonly wallet: { readonly account: string | null }; readonly jupiter: { readonly session: { readonly chain: string; readonly account: { readonly address: string } } | null } };
/** BUILD-FLOFI-LIQUIDITY-LIFECYCLE-001: the owners whose positions the chat may read now: the connected EVM account and the Solana mainnet session. */
const positionOwners = (now: Now) => ({ evm: now.wallet.account?.toLowerCase() ?? null,
  solana: now.jupiter.session?.chain === 'solana:mainnet' ? now.jupiter.session.account.address : null });
/** How long a local position answer waits for stale facts to be read again before it uses the facts already known. */
const POSITION_REFRESH_WAIT_MS = 4_000;
/** Engineering certification only: a Solana Devnet session keeps the Devnet position path (FloFi-registered Devnet positions). */
const devnetPositions = (now: Now) => activeNetworkScope() === 'ENGINEERING' && now.jupiter.session?.chain === 'solana:devnet';
/**
 * BUILD-FLOFI-LIQUIDITY-LIFECYCLE-001: one wallet's verified positions through FloFi's same-origin discovery route (`x-flofi-account`; only a wallet
 * linked or proven in this session is read), bounded in time. A refusal or failure is said as such (UNVERIFIED, UNAVAILABLE), never as "no positions".
 */
async function readWalletPositions(wallet: Pick<CopilotPositionWallet, 'namespace' | 'address'>): Promise<{ readonly wallet: CopilotPositionWallet; readonly positions: readonly LiquidityPositionView[] }> {
  const controller = new AbortController(), timer = setTimeout(() => controller.abort(), POSITION_FACT_LIMITS.timeoutMs);
  try {
    const response = await fetch('/api/dashboard/positions', { cache: 'no-store', credentials: 'same-origin', signal: controller.signal, headers: { 'x-flofi-account': wallet.address } });
    const body = await response.json().catch(() => null) as { readonly ok?: unknown; readonly code?: unknown; readonly value?: unknown } | null;
    if (response.status === 403 && body?.code === 'POSITION_WALLET_UNVERIFIED') return { wallet: { ...wallet, status: 'UNVERIFIED' }, positions: [] };
    if (!response.ok || body?.ok !== true) return { wallet: { ...wallet, status: 'UNAVAILABLE' }, positions: [] };
    return positionScanFacts(wallet, body.value);
  } catch { return { wallet: { ...wallet, status: 'UNAVAILABLE' }, positions: [] }; } finally { clearTimeout(timer); }
}
/** BUILD-P1: the web chat's pool reads, through the existing read-only server actions (see `state/copilot-pool-reads.ts`). */
const readPool = poolReader({ orca: solanaMainnetLiquidityPrice, meteora: meteoraLiquidityPrice, catalog: catalogLiquidityPrice });
/** BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: the web chat's lending reads, through the existing read-only server actions. */
const readLending = lendingReader({ positions: readSolanaLendingPositionsAction, compare: compareSolanaLendingAction });
/** An automation of a token found by name: its network's official catalog says whether FloFi can swap that exact contract. */
const readMarketListed: typeof readMarket = async (read, previous) => {
  const market = await readMarket(read, previous);
  if (read.kind === 'DISCOVER' && read.catalogs) await ensureCopilotCatalogs(monitorNetworkNames((market.discoveries ?? []).flatMap(item => item.view?.rows.map(row => row.token) ?? [])));
  return market;
};
/** CG-004: the web chat's CoinGecko market reads, through the read-only server actions; CG-006: and the connected Solana wallet's Portfolio Intelligence. */
const readMarket = marketReader({ discover: discoverMarketAction, research: researchTokenAction, portfolio: analyzePortfolioAction });
/** BUILD-FLOFI-DEFI-INTELLIGENCE-001 (B03): the web chat's yield reads, through its own public route. */
const readYieldMarkets: (read: YieldRead, previous?: YieldFacts) => Promise<YieldFacts> = yieldReader(read => askYields(read));
const withLendingReads = (env: CopilotEnvironment, lending: CopilotLendingFacts | undefined): CopilotEnvironment => !lending ? env
  : ({ ...env, verified: { orcaPrice: null, solanaOwner: null, orcaPositions: null, remaining: [], ...env.verified, lending } });
const withPoolReads = (env: CopilotEnvironment, reads: readonly PoolPriceRead[]): CopilotEnvironment =>
  ({ ...env, verified: { orcaPrice: null, solanaOwner: null, orcaPositions: null, remaining: [], ...env.verified, pools: [...env.verified?.pools ?? [], ...reads] } });
/** BUILD-FLOFI-MAINNET-PRODUCT-001: the example names a mainnet (the public product never suggests a test network). */
export const COPILOT_PLACEHOLDER = 'Put 1 USDC into Aave on Base';
export function copilotIntro(mode: CopilotMode | 'loading', direct = false): string | null {
  if (direct) return mode === 'live' ? FLOFI_WELCOME : mode === 'replay' ? `${FLOFI_WELCOME} ${FLOFI_WELCOME_REPLAY}` : mode === 'unavailable' ? FLOFI_WELCOME_COMMANDS : null;
  if (mode === 'live') return 'Flofi Copilot ready. Describe an action in your own words, change a step, ask about this workflow, or type an exact command. An AI model turns free text into a proposal; it cannot sign or execute, and nothing changes until you apply.';
  if (mode === 'replay') return 'Flofi Copilot ready in replay mode (recorded answers, no AI model). Describe an action, change a step, ask about this workflow, or type an exact command. Nothing changes until you apply a proposal.';
  if (mode === 'unavailable') return 'Local command assistant ready. Flofi Copilot is not configured on this server, so only exact commands work. Review each proposal before applying it.';
  return null;
}
export function copilotHelp(mode: CopilotMode | 'loading'): string | null {
  return mode === 'live' || mode === 'replay' ? `Swaps, Cross-chain Router bridges, Aave V3 and liquidity; edits and questions about this workflow. ${mode === 'live' ? 'An AI model with no authority interprets' : 'Recorded replay answers interpret'} free text; exact commands skip it.` : null;
}
export const copilotLabel = (role: string, mode: CopilotMode | 'loading') => role === 'you' ? 'YOU' : role === 'ai' ? 'FLOFI COPILOT · AI'
  : mode === 'off' || mode === 'loading' ? 'GRYLOO' : 'FLOFI';

/**
 * A Copilot answer: its text, deterministic notes, and clarification options that are sent as the next message. BUILD-FLOFI-COPILOT-PRESENTATION-001:
 * an AI reply (`rich`) is rendered as rich text with FloFi's checked visual blocks; its quick actions are sent exactly like an option.
 */
export function CopilotMessage({ text, question = false, steps, notes, options, link, explorer, verbatim, rich, actions, disabled, onPick, onAction = onPick }: { text: string;
  /** The whole text is one open question to the person (an amount FloFi needs). */ question?: boolean;
  /** MASTER-003 P10: the steps this confirmation names, each with its protocol or router mark before the text. */ steps?: ChatMessage['steps']; notes?: readonly string[] | undefined; options?: readonly string[] | undefined;
  /** BUILD-FLOFI-V2-CHAT-EXECUTION-UX-004: an execution confirmation's transaction pages (https only; written by FloFi from the run's record). */
  explorer?: readonly { readonly url: string; readonly label: string }[] | undefined;
  /** BUILD-FLOFI-UNIFIED-COPILOT-001: options that are the user's own words (saved names): shown and sent exactly as saved, never translated. */
  verbatim?: boolean | undefined;
  /**
   * BUILD-FLOFI-COPILOT-PRESENTATION-001: the text is an AI reply in Markdown. BUILD-FLOFI-UX-AUTOMATION-001: or FloFi's own market answer in Markdown
   * (provider text escaped); FloFi's other deterministic messages never set it.
   */
  rich?: boolean | undefined;
  /** Its quick actions are offered (only the latest message, like FloFi's own answers: an older button never answers a newer question). */
  actions?: boolean | undefined;
  /** BUILD-FLOFI-UNIFIED-COPILOT-001: a FloFi page from the platform guide (a relative path; never a link the model wrote). */
  link?: { readonly path: string; readonly label: string } | undefined;
  disabled: boolean; onPick(option: string): void;
  /** BUILD-FLOFI-AI-ORCHESTRATION-001: a quick action the model wrote is its suggestion and not FloFi's own button: pressed, it is sent as the person's words. Absent: `onPick`. */ onAction?: ((message: string) => void) | undefined }) {
  const { t: tr } = useLocale();
  return <>
    {rich ? <RichReply text={text} busy={disabled} onAction={actions ? onAction : undefined}/> : question ? <p className="conversation-question"><strong>{tr(text)}</strong></p> : <p>{steps?.map((step, index) => <ProviderMark key={index} provider={step.provider} action={step.action}/>)}{providerCredit(tr(text)) ?? tr(text)}</p>}
    {notes && notes.length > 0 && <ul className="copilot-notes">{notes.map((note, index) => <li key={index}>{tr(note)}</li>)}</ul>}
    {link && (/^\/(?:app|connections)(?:\/[a-z-]+)*$/.test(link.path) || isAutomationHandoff(link.path)) && <p className="copilot-link"><a href={link.path}>{tr(link.label)} →</a></p>}
    {explorer?.filter(item => /^https:\/\//.test(item.url)).map(item => <p key={item.url} className="copilot-link copilot-explorer-link">
      <a href={item.url} target="_blank" rel="noreferrer noopener">{tr(item.label)} ↗</a></p>)}
    {options && options.length > 0 && <ChatActions options={options} verbatim={verbatim} busy={disabled} onPick={onPick}/>}
  </>;
}
/**
 * FloFi's suggested answers as buttons: one component for its deterministic lifecycle replies and the Copilot's replies. Each button sends
 * exactly the answer it shows, as before. `chatActionVariant` only decides how it looks (`data-variant`): FloFi's next step in the primary blue,
 * a choice neutral, an undo/discard/delete in the danger tone; the user's own saved names are always choices. While FloFi is answering every
 * answer is disabled and the group is marked busy.
 */
export function ChatActions({ options, verbatim, busy, onPick }: { options: readonly string[]; verbatim?: boolean | undefined; busy: boolean; onPick(option: string): void }) {
  const { t: tr } = useLocale();
  return <div className="copilot-options" role="group" aria-label={tr("Suggested answers")} aria-busy={busy || undefined}>
    {options.map(option => <button key={option} type="button" className="chat-action" data-variant={verbatim ? 'secondary' : chatActionVariant(option)} disabled={busy}
      onClick={() => onPick(verbatim ? option : tr(option))}>{verbatim ? option : tr(option)}</button>)}</div>;
}
/** Shown inside the existing proposal box when the pending proposal came from the Copilot. */
export function CopilotProposalNotice({ sentence }: { sentence: string }) {
  const { t: tr } = useLocale();
  return <p className="copilot-notice" role="note">{tr("AI interpretation of your words as “")}{tr(sentence)}{tr("”. It has no authority: check every field.")}</p>;
}
