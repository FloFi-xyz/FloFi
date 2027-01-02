// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-CHANNELS-001: one conversational turn of a channel — the same semantics as FloFi's own chat, server-side.
 *
 *   1. opt-out, secrets and unsupported content are handled before anything else (a secret never reaches this code as text);
 *   2. local commands (HELP, STATUS, NEW/CANCEL, LINK, STOP/START), EN and PT, with no model;
 *   3. "yes", "confirm", "execute"… that answer no open FloFi question get the zero-authority notice and change nothing;
 *   4. the exact grammar first (`parseLocalCommand`, no default beneficiary);
 *   5. otherwise the Copilot conversation engine (`copilot-conversation.ts`) with the model as an untrusted interpreter — the same
 *      grounding, clarifications, corrections and FloFi-written answers as the DApp. With the interpreter disabled, nothing reaches a
 *      model and only exact commands are understood.
 *
 * BUILD-FLOFI-AI-ORCHESTRATION-001: with the agent (`TurnInput.agent`) the model is the first to read what the person TYPED, in the web chat's order. What stays here before it: the opt-out, secrets and
 * private operations, exact commands and codes, a pressed button (or its exact text, or its number), a value on its own under FloFi's own open question, and the zero-authority notice while the approval
 * link is the last thing FloFi sent. FloFi's phrase readers (Guardians, conditions, yields, the portfolio, Bitcoin) run for those and without the agent, and once more when the provider failed, for a read
 * only. One turn of the model may ask for several things (`agentTurnSteps`): each is a `Step` from the state the one before it left, at most one of them proposes something, and together they are one
 * decision. Account and automation changes stay links: nothing a web session may do is done from a chat.
 *
 * BUILD-CHAT-LEARNING-001: with learning enabled for the deployment, the turn receives the sender's learning context (their own saved meanings,
 * the global glossary; `learning`), MEMORY / MEMORY OFF / MEMORY ON are local commands, and a memory action the user confirmed is returned
 * for the service to perform on the sender's own channel identity. Without it, nothing here changes.
 * BUILD-CHAT-LEARNING-002: no offer to remember; the engine adapts the conversation to the sender's answers and corrections and returns its
 * observations (stored by the service only when permitted). MEMORY commands remain the channel's privacy controls where anything can be stored.
 *
 * The channel never has a canvas: its environment is the editor's initial workflow plus, as the visible pending proposal, the
 * channel's current authoring command. A correction of that proposal is therefore a revision producing a fresh authoring command,
 * exactly as in the DApp. A decision only DESCRIBES what to do (propose, cancel, status…); the service performs it through the shared
 * platform. Nothing here can approve, sign or execute, and no message is ever treated as authorization.
 */
import { bitcoinSendChatTurn } from '../../domain/bitcoin-send-chat';
import { formatBtc } from '../../domain/bitcoin-amount';
import { BUY_BITCOIN_RELATIVE_UNAVAILABLE, buyBitcoinTurn, type BuyBitcoinDraft, type BuyBitcoinOpen, type BuyBitcoinTurn } from '../../domain/buy-bitcoin';
import { parseLocalCommand, type Command } from '../../domain/commands';
import { MAX_WORKFLOW_STEPS } from '../../engine/strategy-spec';
import { buildCopilotFacts } from '../../domain/copilot-answers';
import { withoutIdentifiers } from '../../domain/copilot-asset-intent';
import { amountInWords, COPILOT_AUTHORING_COMMANDS, copilotRejection } from '../../domain/copilot-authoring';
import { interpretedOf, turnMetrics, type TurnMetrics } from '../../domain/intelligence/turn-metrics';
import { PORTFOLIO_RECALL, portfolioNotHereText } from '../../domain/portfolio-chat';
import { askedAloud, ownFundsIntent, portfolioIntent, portfolioSubjectOf, threadAfter, type PortfolioIntent, type PortfolioSubject } from '../../domain/portfolio-intent';
import { portfolioRequestLanguage } from '../../domain/portfolio-intelligence-chat';
import { automationHandoffPath, isAutomationHandoff } from '../../domain/automation-link';
import { inOwnWords, OWN_CLOCK_ZONE } from '../../domain/automation-zone';
import { backtestMemoryOf } from '../../domain/backtest-scenario';
import { automationText, conditionPendingOf } from '../../domain/condition-chat';
import { GUARDIAN_RECALL, guardianAnswers, guardianCallsHere, guardianThreadOf, readsGuardians, type GuardianThread } from '../../domain/guardian-channel';
import { guardianIntent, type GuardianIntent } from '../../domain/guardian-intent';
import { automationMessages, dismissedAutomations, planRefusalText, savedAutomationsMessage, savedAutomationsRecall, storedAutomations, type AutomationMessage } from '../../domain/automation-channel';
import { callNetworks, repeatsPlan } from '../../domain/automation-rules';
import { validateAutomationInput } from '../../domain/copilot-automation';
import { bareAddress } from '../../domain/batch-payment-chat';
import { afterCorrection, stepKey, type TurnPart } from '../../domain/agent-turn-order';
import { guidedRecall, type GuidedAsk } from '../../domain/guided-flows';
import { grantedReport, portfolioAnswer, shareBalance, type TelegramPortfolio } from './portfolio.ts';
import { yieldContextOf, YIELD_READS_PER_TURN, type YieldFacts, type YieldRead } from '../../domain/yield-chat';
import { agentTurnSteps, answerAgentAsk, limitAsked, awaitingAmount, awaitingSwapNetwork, bareReply, bounded, resolveSourceAsked, resolveWalletShare, sourceAsked, PRIVACY_PT, privacyUnavailable, requestsPrivacy, closeSegment, emptyConversation, failureText, finishAgentTurn, finishTurn, localReadFallback, noteSurfaceReply, phraseAgentOutcome, recordProposal, saysNotDone, saysRequestDropped, shareAnswerIn, startTurn, type AgentTurnResult, type AgentTurnStep, type CopilotConversation, type CopilotEnvironment,
  aboutCondition, yieldTurn, type CopilotLearning, type CopilotReply, type FoundSource, type CopilotRequestV2, type CopilotResultV2, type MemoryAction } from '../../domain/copilot-conversation';
import { parseLexicon, type LexiconEntry } from '../../domain/copilot-lexicon';
import { COPILOT_AGENT_LIMITS, type CopilotAgentRequest, type CopilotAgentResult, type SurfaceAsk } from '../../domain/copilot-agent';
import { detectLanguage } from '../../domain/conversation-language';
import { cloakHandoffUrl, parseCloakIntent } from '../../domain/cloak-intent';
import { sourceLineOf } from '../../domain/document-citations';
import { inertText, MARKET_READS_PER_TURN, type CopilotMarketFacts, type CopilotMarketRead } from '../../domain/market-intelligence-chat';
import { monitorNetworkNames } from '../../domain/market-monitoring-chat';
import { copilotNetworksMentioned, networkIdentity, networkOfCopilot, type CopilotNetworkId } from '../../domain/network-registry';
import { copilotNetworksFor } from '../../domain/authoring-capabilities';
import { solanaLendingExactNotes, type CopilotLendingFacts, type CopilotLendingRead } from '../../domain/solana-lending-copilot';
import { CONCEPT_IDS, CONCEPT_LEVELS, CONCEPT_PROTOCOLS } from '../../domain/intelligence/concepts';
import { editorReducer, initialEditor } from '../../domain/editor';
import type { Workflow } from '../../domain/initial-workflow';
import { describeProposal } from '../../domain/proposal';
import { spokenNumbers } from '../../domain/written-number';
import { composeStrategy, dappReviewContext } from '../../engine/strategy-engine';
import { accountReply, agentCopy, askedAs, choicesFor, isModelQuestion, joinedReplies, NOTED, numberedChoices, readingNote, revisesShown, storedAmounts, storedChoices } from './agent-replies.ts';
import { bitcoinOriginChannelTurn, type BitcoinOriginTurn } from './bitcoin-origin.ts';
import type { ChannelLanguage } from './config.ts';
import { channelCopy } from './copy.ts';
import { guidedChannelTurn } from './guided-flows.ts';
import { channelLearningCopy } from './learning-copy.ts';
import { canonicalWorkflow, movedShares, oneProposal, stepCommands, stepShares, strategyOfCommand } from './strategy.ts';
import type { RulePlan } from '../../domain/automation-rules.ts';
import { walletKey } from '../../domain/wallet-context.ts';
import type { ChannelReply, InboundContent, ReplyChoice } from './types.ts';

/**
 * The untrusted interpreter: one bounded Copilot V2 request in, a structured result (or a closed failure code) out. BUILD-CHAT-LEARNING-001:
 * a turn passes this conversation's own `aliases` (a hint the service re-validates); the service passes the interpreter the rendered `glossary`
 * data for the request (`server/copilot-glossary.ts`). Both are optional: without them the request is exactly as before.
 */
export type ChannelInterpreter = ((request: CopilotRequestV2, options?: { readonly glossary?: string | null; readonly aliases?: readonly LexiconEntry[];
  /** BUILD-CHAT-LEARNING-002: this conversation's adapted meanings (a hint the service re-validates). */ readonly adapted?: readonly LexiconEntry[];
  /** The conversation whose limits the market reads of the turn's tools are charged to (the service's own; it never goes to a model). */ readonly conversationId?: string }) =>
  Promise<CopilotResultV2>) & { /** The agent turn of the same deployment, when it has a live provider. */ readonly agent?: ChannelAgent };
/**
 * BUILD-FLOFI-AGENTIC-INTELLIGENCE-001: the conversational agent turn (`server/copilot-agent.ts`): the conversation in, the model's own words and,
 * when it called a workflow capability, an untrusted intent out (or a closed failure code). The same hints as the interpreter. Present only with a
 * live provider; what it returns is never authority (the engine resolves and validates the intent exactly as the interpreter's).
 */
export type ChannelAgent = (request: CopilotAgentRequest, options?: Parameters<ChannelInterpreter>[1] & {
  /** The time this call may take in all (the turn's remaining model time): a hard stop, after which the turn answers with what it has. */ readonly deadlineMs?: number;
  /** The conversation's language, for FloFi's own reference texts. */ readonly language?: 'EN' | 'PT';
  /** The service's model allowance, spent per block of provider rounds (`COPILOT_AGENT_ROUNDS_PER_ALLOWANCE`). */ readonly allow?: () => Promise<boolean> }) => Promise<CopilotAgentResult>;
/**
 * The model time one inbound message may take in all, its feedback rounds included. The dispatcher, a shorter function, passes a smaller one, and the
 * service less than either when what is left of the function or the lease would not hold it with the rest of the turn (`turn-time.ts`).
 */
export const CHANNEL_AGENT_TURN_MS = 100_000;
/** A feedback round (the model rephrases or corrects) is only started with at least this much of the turn's time left. */
const CHANNEL_AGENT_FEEDBACK_MIN_MS = 20_000;
export type TurnInterpreter = ChannelInterpreter;
/** Bounded, encrypted at rest, erased after 30 minutes of inactivity. */
export type ChannelState = {
  readonly portfolioTag?: string;
  /**
   * BUILD-FLOFI-DEFI-INTELLIGENCE-001 (A05): what the portfolio report just sent was about (its closed scope, never a figure), bound to the grant it was read under (`key` is the grant's
   * tag). It serves the next message only, and is nobody's once the grant, its wallets or the account changed.
   */
  readonly portfolio?: PortfolioSubject | null;
  /** BUILD-FLOFI-POSITION-GUARDIAN-001: the Guardians the last answer showed, by rule id and kind (never a name or a figure), bound to the same grant. Without the agent it serves the next message only. */
  readonly guardians?: GuardianThread | null;
  readonly shareWallet?: import('../../platform/handoff-store.ts').WalletRef;
  readonly choosingWallet?: boolean;
  /** BUILD-FLOFI-UFA-003: where the open request can come from, found under `portfolioTag`: the proposal it becomes is of that wallet, and stands only under that grant. */ readonly sources?: readonly FoundSource[];
  readonly v: 1; readonly language: ChannelLanguage;
  /** The Copilot conversation (bounded transcript, open request, FloFi's open question, referents), snapshots encoded by marker. */
  readonly copilot: unknown;
  /** The channel's pending proposal: an authoring command of the editor's initial state. */
  readonly pending: Command | null;
  /**
   * BUILD-CHAT-E2E-001: the steps the conversation kept before `pending` (ADD STEP), in order. The workflow proposed is `[...steps, pending]`, as ONE
   * approval; absent or empty: a single-step proposal exactly as before.
   */
  readonly steps?: readonly Command[];
  /** The live approval handoff of the pending proposal, and the most recent one (for STATUS). Ids only. */
  readonly approvalId: string | null; readonly lastApprovalId: string | null;
  /** The choices FloFi offered last (answerable by number or by tapping). */
  readonly choices: readonly ReplyChoice[];
  readonly greeted: boolean;
  /** BUILD-CHAT-LEARNING-002: how many Copilot requests this conversation made (an observation counts once per request). */
  readonly requests?: number;
  /**
   * A private (Cloak) operation was asked for, and the person has not left it ("exit", a new conversation or one of /start's buttons). Without the agent every message is about it; with it only one that holds
   * an address or a figure is ("make it 50 USDC, to 0x…" is never a public payment, and no model reads it), and the model reads the rest.
   */
  readonly privateContext?: boolean;
  /** BUILD-FLOFI-AI-ORCHESTRATION-001 (with the agent): the approval link, or the notice about it, is the last thing FloFi sent, so a bare "yes" is about signing. Absent: a pending proposal says so. */
  readonly signing?: boolean;
  /** FloFi's last message asked which wallet's balance to use: a number on its own is one of that list, and never an amount. It serves the next message only. */
  readonly walletAsked?: boolean;
  /** The buttons FloFi's still open question was first shown with, while other answers came after it: pressed under that older message, one of them still answers it. */
  readonly asked?: readonly ReplyChoice[];
  /** BTC-NATIVE-001: a Buy Bitcoin request waiting for one field (re-validated on every use; never an authorization). */
  readonly buyBitcoin?: BuyBitcoinOpen | null;
  /** The buttons under this conversation's approval messages name their approval (`approvalAction`). A bare Cancel or Add step pressed now is of a message sent before they did, so of an approval that is over. */
  readonly namedActions?: true;
};
export const freshState = (language: ChannelLanguage): ChannelState =>
  ({ v: 1, language, copilot: null, pending: null, approvalId: null, lastApprovalId: null, choices: [], greeted: false });
export const MAX_STATE_BYTES = 32_768;
/** A stored Buy Bitcoin draft has exactly the draft's shape (anything else is dropped; every value is re-validated before use). */
const isBuyBitcoinDraft = (value: unknown): value is BuyBitcoinDraft => !!value && typeof value === 'object' && !Array.isArray(value)
  && ['source', 'asset', 'amount', 'recipient', 'language'].every(key => key in (value as object)) && Object.keys(value as object).length === 5;

export type TurnContent = InboundContent | { readonly kind: 'SECRET'; readonly language: ChannelLanguage };
export type TurnAction = 'REPLY' | 'PROPOSE' | 'CANCEL' | 'LINK' | 'STATUS' | 'OPT_OUT' | 'OPT_IN' | 'IGNORE' | 'SUBSCRIBE' | 'MEMORY'
  // BUILD-CHAT-E2E-001: a step kept (the next message authors the next step), the step list shown, the step list edited (re-proposed).
  | 'ADD_STEP' | 'STEPS' | 'WORKFLOW'
  /** BUILD-FLOFI-AI-ORCHESTRATION-001: Cancel or Add step pressed under an approval that is not the one of now (`statusOf`; absent under a message that named none). It is said, and nothing changes. */ | 'OVER';
export type TurnDecision = { readonly action: TurnAction; readonly command: Command | null; readonly aiInterpreted: boolean; readonly replies: readonly ChannelReply[];
  readonly notes: readonly string[]; readonly outcome: string; readonly state: ChannelState;
  /** BUILD-FLOFI-AI-ORCHESTRATION-001: what the same message asked for after the action this turn performs, sent after its messages. */ readonly after?: readonly ChannelReply[];
  /** An answer of several parts of one agent turn. */ readonly parts?: true;
  /** The proposal is the one shown with a step changed or taken out. When that one holds several steps and is being signed, some of them may have run: the service proposes none of them again. */ readonly revises?: true;
  /** BUILD-AUTOMATION-001: the one-time code of a SUBSCRIBE turn (`automations ABCD-EFGH-JKLM`), handed to the subscription hook. */
  readonly subscribeCode?: string;
  /** The reply shows what the person holds: it is sent, and sent again, only while the grant it was read under still stands (`service.ts`, `delivery.ts`). */ readonly privateReport?: true;
  /** The approval a button names; absent: the conversation's most recent one. */ readonly statusOf?: string;
  /** BUILD-CHAT-LEARNING-001: a memory action the user confirmed (performed by the service on the sender's own identity), a MEMORY command,
   *  and the learned entries / content-free signals of the reply. */
  readonly memory?: MemoryAction; readonly memoryCommand?: 'SHOW' | 'OFF' | 'ON'; readonly learning?: CopilotReply['learning'];
  /** BUILD-FLOFI-INTELLIGENCE-001: the content-free record of a Copilot engine turn (`intelligence/turn-metrics.ts`). */ readonly metrics?: TurnMetrics;
  /** One more for each other thing an agent turn did. */ readonly moreMetrics?: readonly TurnMetrics[] };
export type TurnInput = { readonly content: TurnContent; readonly state: ChannelState; readonly optedOut: boolean; readonly interpret: TurnInterpreter | null;
  /**
   * BUILD-FLOFI-AGENTIC-INTELLIGENCE-001: the agent turn for this conversation (admitted and budgeted by the service, one allowance per model call).
   * With it, a message the engine does not answer itself goes to the agent instead of the interpreter. Absent: exactly as before.
   */
  /** Undefined: this deployment's Telegram reads no portfolio. Null: it does, and this account did not allow it. Otherwise the granted wallets and their reader. The three are never confused. */
  readonly portfolio?: TelegramPortfolio | null;
  /** With `portfolio` null: this chat is already connected to an account, so only the permission is missing. */ readonly telegramLinked?: boolean;
  readonly agent?: ChannelAgent | null;
  /** The model time this turn may take in all; default `CHANNEL_AGENT_TURN_MS`. */ readonly agentTurnMs?: number;
  /** BTC-NATIVE-001: the clock an open Buy Bitcoin question lapses by (tests); default the system clock. */ readonly now?: () => number;
  readonly support: string; readonly privacy: string;
  /** BUILD-PRIVACY-004 C06: the FloFi origin a supported private request links to; absent or null keeps the refusal. */
  readonly cloakHandoff?: string | null;
  /** BUILD-BASE-001: registers the validated catalogs of the catalog networks a text (and an untrusted intent) names; none = pinned assets only. */
  readonly catalogs?: ((text: string, intent?: unknown) => Promise<void>) | null;
  /** BUILD-CHAT-LEARNING-001: the sender's learning context; absent = learning off (the turn behaves exactly as before). */
  readonly learning?: CopilotLearning | null;
  /** BUILD-FLOFI-UNIFIED-COPILOT-001: which chat this is (a chat channel never applies a change; it links to the owner's FloFi page). */
  readonly surface?: 'TELEGRAM' | 'WHATSAPP';
  /**
   * BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: the read-only Kamino Lend / Jupiter Lend market comparison for this conversation (the shared server read,
   * wired by the entry point), which FloFi answers deterministically. A chat channel knows no owner wallet: it never reads positions (FloFi says
   * they are on the FloFi Dashboard and in its web chat with the wallet connected). Absent: FloFi says it cannot read lending data here.
   */
  readonly lending?: ChannelLendingReads | null;
  /** Telegram can request public market facts. A conversation identity never supplies a wallet. */
  readonly market?: ChannelMarketRead | null;
  /** BUILD-FLOFI-DEFI-INTELLIGENCE-001 (B03): the public yield markets for this conversation. What the person's own assets could earn is compared here, only under their portfolio grant. */
  readonly yields?: ChannelYieldRead | null };
/** One public read of the yield markets, added to the ones already made for this message. It names no person, wallet or asset of theirs. */
export type ChannelYieldRead = (read: YieldRead, previous?: YieldFacts) => Promise<YieldFacts>;
/** One public market read, merged into the facts already read for this message. */
export type ChannelMarketRead = (request: Exclude<CopilotMarketRead, { kind: 'PORTFOLIO' }>, previous?: CopilotMarketFacts) => Promise<CopilotMarketFacts>;
/** `read`: one public market read FloFi asked for, merged into the facts already read this turn. No owner, no positions; read-only. */
export type ChannelLendingReads = { readonly read: (request: CopilotLendingRead, previous?: CopilotLendingFacts) => Promise<CopilotLendingFacts> };
/** Reads one message may make before it is answered, counted once across the local answer and the interpreted one (the web chat's bound). */
const LENDING_READS_PER_TURN = 2;
type TurnLending = { readonly facts?: CopilotLendingFacts };

const BASE: Workflow = initialEditor().workflow;
const CONTEXT = dappReviewContext();
// DApp-only composition; no channel StrategySpec. BUILD-FLOFI-INTELLIGENCE-001: a goal plan's ADD_SEQUENCE becomes the channel's step list (`strategy.ts`).
const AUTHORING: ReadonlySet<string> = new Set([...COPILOT_AUTHORING_COMMANDS.filter(command => command !== 'ADD_SOLANA_COMPOSITION'), 'ADD_SEQUENCE']);
const text = (value: string): ChannelReply => ({ text: value, choices: [], link: null });
const onPage = ({ text, link }: AutomationMessage): ChannelReply => ({ text, choices: [], link: { label: link.label, url: link.path } });

const words = (value: string) => value.trim().toLowerCase().replace(/[.!?¡¿]+$/g, '').replace(/\s+/g, ' ');
const COMMANDS: readonly (readonly [Exclude<TurnAction, 'REPLY' | 'PROPOSE' | 'IGNORE'> | 'HELP', RegExp, ChannelLanguage | null])[] = [
  ['HELP', /^(?:help|menu|\?)$/, 'EN'], ['HELP', /^(?:ajuda)$/, 'PT'],
  ['STATUS', /^(?:status)$/, null], ['STATUS', /^(?:estado|situa[cç][aã]o)$/, 'PT'],
  ['CANCEL', /^(?:new|cancel|reset|start over)$/, 'EN'], ['CANCEL', /^(?:novo|nova|cancelar|recome[cç]ar)$/, 'PT'],
  ['LINK', /^(?:link|new link)$/, null], ['LINK', /^(?:novo link)$/, 'PT'],
  ['OPT_OUT', /^(?:stop|unsubscribe)$/, 'EN'], ['OPT_OUT', /^(?:parar|pare|sair|descadastrar)$/, 'PT'],
  ['OPT_IN', /^(?:start)$/, 'EN'], ['OPT_IN', /^(?:voltar|iniciar)$/, 'PT'],
  // BUILD-AUTOMATION-001: link this chat to an owner's automation notifications with the one-time code shown in FloFi. Never authority.
  ['SUBSCRIBE', /^(?:automations?|notifications?) ([a-z0-9]{4}-[a-z0-9]{4}-[a-z0-9]{4})$/, 'EN'],
  ['SUBSCRIBE', /^(?:automa[cç](?:[oõ]es|[aã]o)|notifica[cç](?:[oõ]es|[aã]o)) ([a-z0-9]{4}-[a-z0-9]{4}-[a-z0-9]{4})$/, 'PT'],
  // BUILD-FLOFI-PRODUCT-FIX-004 (P01): the code alone, pasted from FloFi when Telegram's Start button did not carry it.
  ['SUBSCRIBE', /^([a-z0-9]{4}-[a-z0-9]{4}-[a-z0-9]{4})$/, null],
];
/**
 * A one-time code of FloFi's inside a longer message (`LINK_CODE`, `automations/subscriptions.ts`). Written in small letters it links a chat just the same, and a phone may turn its hyphens into dashes; small letters
 * without a digit are ordinary words. The shape of a secret, never the meaning of a sentence.
 */
const hyphens = (raw: string): string => raw.replace(/[\u2010-\u2015\u2212]/g, '-');
const CODE_WITHIN = /(?<![A-Z0-9-])[A-HJ-NP-Z2-9]{4}(?:-[A-HJ-NP-Z2-9]{4}){2}(?![A-Z0-9-])/, holdsCode = (raw: string): boolean => {
  const plain = hyphens(raw);
  return CODE_WITHIN.test(plain) || [...plain.toUpperCase().matchAll(new RegExp(CODE_WITHIN, 'g'))].some(([code]) => /\d/.test(code));
};
/**
 * "Sair" leaves something, and FloFi itself tells people to type it to close a private request. With the agent and no such request open there is nothing it leaves, and ending the messages withdraws the live link, the memory and the automation notices, so this word asks first, with
 * the word that does it as a button.
 */
const LEAVE = /^sair$/;
/** Messages that sound like an authorization. In a channel they never are one. */
// A confirmation — alone or chained ("yes, execute it", "sim, pode executar agora") — is answered with the zero-authority notice.
const CONFIRMATION = '(?:yes|yeah|yep|ok|okay|confirm|confirmed|i confirm|execute|execute it|run it|go|go ahead|approve|approved|sign|sign it|do it|send it|sim|s|'
  + 'confirmo|confirmar|confirma|executar|executa|aprovar|aprovo|aprova|assinar|assina|manda|pode mandar|vai|pode executar)';
const AUTHORIZATION = new RegExp(`^${CONFIRMATION}(?:[ ,;.!]+(?:${CONFIRMATION}|please|now|it|this|por favor|agora|isso|já|ja))*$`);
/** BUILD-CHAT-LEARNING-001: memory commands, recognized only when learning is enabled (otherwise these words reach the interpreter as before). */
const MEMORY_COMMANDS: readonly (readonly ['SHOW' | 'OFF' | 'ON', RegExp, ChannelLanguage])[] = [
  ['SHOW', /^(?:memory|my memory|\/memory)$/, 'EN'], ['SHOW', /^(?:mem[oó]ria|minha mem[oó]ria)$/, 'PT'],
  ['OFF', /^(?:memory off|pause memory)$/, 'EN'], ['OFF', /^(?:mem[oó]ria off|pausar mem[oó]ria|desativar mem[oó]ria)$/, 'PT'],
  ['ON', /^(?:memory on|resume memory)$/, 'EN'], ['ON', /^(?:mem[oó]ria on|ativar mem[oó]ria|retomar mem[oó]ria)$/, 'PT'],
];
/**
 * BUILD-CHAT-E2E-001: step-list commands, EN and PT, with no model. ADD STEP keeps the pending proposal as a step and starts the next one; a
 * correction afterwards revises only the new step. REMOVE / MOVE edit the list (the workflow is proposed again as one approval).
 */
const STEP_COMMANDS: readonly (readonly ['ADD' | 'LIST' | 'REMOVE' | 'MOVE', RegExp, ChannelLanguage, /** An ordinary word of a conversation, which the agent reads. */ 'WORD'?])[] = [
  ['ADD', /^(?:add step|add another step|add a step|next step)$/, 'EN'], ['ADD', /^(?:adicionar (?:etapa|passo)|nova etapa|novo passo|pr[oó]xim[ao] (?:etapa|passo))$/, 'PT'],
  ['ADD', /^(?:and then|then)$/, 'EN', 'WORD'], ['ADD', /^(?:e depois|depois)$/, 'PT', 'WORD'],
  ['LIST', /^(?:steps|show steps|workflow)$/, 'EN'], ['LIST', /^(?:etapas|ver etapas|fluxo)$/, 'PT'],
  ['REMOVE', /^(?:remove|delete) step ([1-8])$/, 'EN'], ['REMOVE', /^(?:remover|apagar|tirar) (?:a )?etapa ([1-8])$/, 'PT'],
  ['MOVE', /^move step ([1-8]) to ([1-8])$/, 'EN'], ['MOVE', /^mover (?:a )?etapa ([1-8]) para (?:a )?([1-8])$/, 'PT'],
];
/** BUILD-FLOFI-UNIVERSAL-CHANNELS-001: the one-tap actions under an approval message → the exact local command words they stand for (no model). */
export const APPROVAL_ACTIONS: Readonly<Record<string, Readonly<Record<ChannelLanguage, string>>>> = Object.freeze({
  'act:status': { EN: 'status', PT: 'estado' }, 'act:add': { EN: 'add step', PT: 'adicionar etapa' }, 'act:steps': { EN: 'steps', PT: 'etapas' },
  'act:cancel': { EN: 'cancel', PT: 'cancelar' } });
/** Cancel and Add step as an approval message has them: about that approval and no other. The typed words stay about the proposal of now. */
export const approvalAction = (action: 'add' | 'cancel', approvalId: string): string => `act:${action}:${approvalId}`;
const OWN_ACTION = /^act:(add|cancel)(?::(apr_[a-z2-7]{26}))?$/;
/** The button of the question about "sair": the word that ends the messages. */
const STOP_ACTION = 'act:stop', STOP: Readonly<Record<ChannelLanguage, string>> = { EN: 'stop', PT: 'parar' };
/** A status button's id (`status.ts` statusAction): the approval it is about. */
const STATUS_ACTION = /^act:status:(apr_[a-z2-7]{26})$/;
/**
 * BUILD-FLOFI-PRODUCT-CORRECTIONS (Telegram): the three buttons under /start. The id carries the language, so a tap long after the message (an idle
 * conversation's state is erased) is answered as it was written. "Trending" is FloFi's own market question; the other two ask for what is missing.
 */
const START_ACTION = /^start:(swap|trending|alert):(en|pt)$/;
const TRENDING: Readonly<Record<ChannelLanguage, string>> = { EN: 'trending tokens', PT: 'tokens em alta' };
function startReply(language: ChannelLanguage, support: string): ChannelReply {
  const m = channelCopy(language), { title, body } = m.start(support), suffix = language.toLowerCase();
  return { text: `${title}\n${body}`, link: null, format: { title },
    choices: [{ id: `start:swap:${suffix}`, label: m.startActions.swap }, { id: `start:trending:${suffix}`, label: m.startActions.trending },
      { id: `start:alert:${suffix}`, label: m.startActions.alert }] };
}
/** Short words of a request that `detectLanguage` could not tell. "Do" and "no" are English too: without the agent they still say Portuguese, as they always did. */
const PORTUGUESE_WITHOUT_AGENT = /\b(?:coloca|quero|faz|fazer|empresta|emprestar|troca|trocar|muda|mudar|na|no|para|com|de|da|do|em|sim|não|nao)\b/i;
const PORTUGUESE = /\b(?:coloca|quero|faz|fazer|empresta|emprestar|troca|trocar|muda|mudar|na|para|com|de|da|em|sim|não|nao)\b/i;
/** A value on its own: what the engine takes as one (a figure, a percentage, yes or no), or an address of any of FloFi's networks. The shape of the message, never its meaning. */
const isValue = (raw: string): boolean => bareReply(raw) || bareAddress(raw) !== null || /^(?:bc1[0-9a-z]{6,87}|[13][1-9A-HJ-NP-Za-km-z]{25,34})$/.test(raw.trim());
/** Whether a message writes an address or a figure anywhere in it ("50", "50k", "50%", "ten USDC", "cinquenta"; the 20 of "ERC-20" is a name). Its shape in any language, never its meaning, so some that hold no amount count too. */
const writesTerms = (raw: string): boolean => { const plain = withoutIdentifiers(raw); return plain !== raw || /(?<![\p{L}\p{N}_-])\p{N}/u.test(plain) || amountInWords(raw, '') || spokenNumbers(plain).some(({ one }) => !one); };

// ── The Copilot conversation, persisted ────────────────────────────────────────────────────────────────────────────────
// The engine compares context snapshots by identity. Persisted drafts reference the channel's two context objects by marker and are
// rehydrated to the live objects; anything that no longer matches becomes a fresh object, which the engine treats as stale.
const BASE_MARK = '$flofi:base', PENDING_MARK = '$flofi:pending', STALE_MARK = '$flofi:stale';
function encodeCopilot(conversation: CopilotConversation, env: CopilotEnvironment): unknown {
  return JSON.parse(JSON.stringify(conversation, (key, value: unknown) => {
    if (key !== 'snapshot' || !value || typeof value !== 'object') return value;
    const s = value as { workflow: unknown; pending: unknown };
    return { ...s, workflow: s.workflow === env.workflow ? BASE_MARK : STALE_MARK, pending: s.pending === null ? null : s.pending === env.pending ? PENDING_MARK : STALE_MARK };
  }));
}
/** What the conversation holds of the language the person asked FloFi's own messages to be in. Undefined: they never asked in it. Null: they went back to whichever they write in, or it does not read as one. */
const languageSetIn = (copilot: unknown): ChannelLanguage | null | undefined => { const set = (copilot as { readonly languageSet?: unknown } | null)?.languageSet; return set === undefined || set === 'EN' || set === 'PT' ? set : null; };
/** The language they asked for, with the agent: here, or as a saved preference. Null: each message says its own. */
const askedLanguage = (copilot: unknown, learning: CopilotLearning | null): ChannelLanguage | null => { const set = languageSetIn(copilot); return set === undefined ? learning?.language ?? null : set; };
/** A conversation that starts over keeps nothing but the language they asked for in it. */
const startedOver = (copilot: unknown, language: ChannelLanguage): unknown => { const set = languageSetIn(copilot); return set === undefined ? null : { ...emptyConversation(), language: set ?? language, languageSet: set }; };
function decodeCopilot(raw: unknown, env: CopilotEnvironment, now = Date.now()): CopilotConversation {
  const c = raw as Partial<CopilotConversation> | null;
  if (!c || !Array.isArray(c.transcript) || !Array.isArray(c.segment) || !Array.isArray(c.referents) || typeof c.clarifications !== 'number') return emptyConversation();
  const conversation = structuredClone(c) as unknown as CopilotConversation;
  if (conversation.languageSet !== undefined) (conversation as { languageSet?: ChannelLanguage | null }).languageSet = languageSetIn(conversation)!;
  // BUILD-CHAT-LEARNING-001: this conversation's own aliases are re-validated (they are only ever a hint and a session meaning).
  if (conversation.aliases !== undefined) (conversation as { aliases?: readonly LexiconEntry[] }).aliases = parseLexicon(conversation.aliases, 'SESSION');
  // BUILD-FLOFI-UNIFIED-COPILOT-001: the explained concept is re-validated against the catalog; a channel never holds a save offer or saved recipients.
  const concept = conversation.concept as { id?: unknown; level?: unknown; protocol?: unknown } | null | undefined;
  if (concept !== undefined && concept !== null && !((CONCEPT_IDS as readonly unknown[]).includes(concept.id) && (CONCEPT_LEVELS as readonly unknown[]).includes(concept.level)
    && (concept.protocol === null || (CONCEPT_PROTOCOLS as readonly unknown[]).includes(concept.protocol)))) (conversation as { concept?: unknown }).concept = null;
  if (conversation.recipientOffer !== undefined) (conversation as { recipientOffer?: unknown }).recipientOffer = null;
  // A chat channel knows no owner wallet: a market context never carries a portfolio (its holdings belong to a web wallet session).
  const market = conversation.market as { portfolio?: unknown } | null | undefined;
  if (market && typeof market === 'object' && 'portfolio' in market) (conversation as { market?: unknown }).market = { ...market, portfolio: undefined };
  // BUILD-FLOFI-DEFI-INTELLIGENCE-001: the yield markets shown last, checked again: a list that does not read as one is forgotten, never half kept.
  if (conversation.yields) (conversation as { yields?: unknown }).yields = yieldContextOf(conversation.yields);
  if (conversation.backtests) (conversation as { backtests?: unknown }).backtests = backtestMemoryOf(conversation.backtests);
  const automation = conversation.automation as { input?: unknown; created?: unknown } | null | undefined;
  // The stored input is FloFi's own sealed proposal; the engine validates it again before re-proposing it.
  const input = automation?.input as { version?: unknown; kind?: unknown } | null | undefined;
  if (automation && (typeof automation.created !== 'boolean' || (input !== null && (typeof input !== 'object' || input?.version !== 1
    || !['SCHEDULED_DCA', 'PRICE_TRIGGER', 'DAILY_WATCH'].includes(String(input?.kind))
    // C04: a condition is changed part by part from the next message, so one this version cannot read is forgotten.
    || input.kind === 'PRICE_TRIGGER' && !validateAutomationInput(input, Date.now()).ok))))
    (conversation as { automation?: unknown }).automation = null;
  if (conversation.conditionAsk) (conversation as { conditionAsk?: unknown }).conditionAsk = conditionPendingOf(conversation.conditionAsk);
  // BUILD-FLOFI-AI-ORCHESTRATION-001: the typed automations and FloFi's open choice about one, read again. A chat holds no Guardian card and no contact of the account's.
  Object.assign(conversation, storedAutomations(conversation, now), conversation.derived === undefined ? {} : { derived: storedAmounts(conversation.derived) });
  for (const field of ['guardians', 'guardianAsk', 'guardianCards'] as const) if (conversation[field]) (conversation as { [name in typeof field]?: unknown })[field] = null;
  const snapshot = (conversation as unknown as { draft: { snapshot?: Record<string, unknown> } | null }).draft?.snapshot;
  if (snapshot) {
    snapshot.workflow = snapshot.workflow === BASE_MARK ? env.workflow : { stale: true };
    snapshot.pending = snapshot.pending === null ? null : snapshot.pending === PENDING_MARK && env.pending ? env.pending : { stale: true };
  }
  return conversation;
}
/** The proposal of this chat as an automation would repeat it, or why it cannot be one. */
function planHere(commands: readonly Command[], language: ChannelLanguage): RulePlan {
  if (!commands.length) return { ok: false, text: null };
  const composed = canonicalWorkflow(commands);
  return composed.ok ? { ok: true, strategy: composed.spec } : { ok: false, text: planRefusalText(composed.code, language === 'PT' ? 'PT' : 'EN') };
}
function environment(pending: Command | null, learning: CopilotLearning | null = null, surface: 'TELEGRAM' | 'WHATSAPP' = 'TELEGRAM', lending: TurnLending | null = null,
  agent = false): CopilotEnvironment {
  const before = { workflow: BASE, error: null };
  const visible = pending ? { command: pending, diff: describeProposal(before, editorReducer(before, pending, CONTEXT), pending, CONTEXT) } : null;
  // BUILD-FLOFI-UNIFIED-COPILOT-001: no account data reaches a channel conversation (no saved recipients, no save offers): a chat identity is not
  // a verified FloFi account here. Concepts, platform guidance and automation behaviour are the same FloFi answers as on the web.
  // BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: with lending reads, FloFi reads on request (read-only) the public market comparison; no owner wallet is
  // known here, so no position is ever read.
  const verified = lending?.facts ? { verified: { orcaPrice: null, solanaOwner: null, orcaPositions: null, remaining: [], lending: lending.facts } } : {};
  // This chat knows no device: an hour is the one on the person's own clock, which the form reads where they open it, unless they name another.
  return { workflow: BASE, context: CONTEXT, wallet: null, walletChainId: null, timezone: OWN_CLOCK_ZONE, pending: visible, facts: buildCopilotFacts({ workflow: BASE, context: CONTEXT, pending: visible }),
    ...learning ? { learning } : {}, surface, ...lending ? { lendingReads: true, ...verified } : {}, ...agent ? { agent: true } : {} };
}
/** BUILD-FLOFI-UNIFIED-COPILOT-001: the FloFi pages a channel reply may link to (relative; delivery resolves them against its trusted origin). */
const CHANNEL_PAGES = new Set(['/app', '/app/automations', '/app/credentials', '/app/workflows', '/app/dashboard', '/app/agents', '/app/passkeys', '/app/privacy', '/connections']);
const HANDOFF = {
  EN: { automationProposal: 'To create this automation, open Automations in the FloFi app: you review it there and create it with your connected wallet. Nothing is created from this chat, and creating it never authorizes spending.',
    manage: 'Your saved automations are managed in the FloFi app, where your wallet proves they are yours: open Automations to see them, pause, resume, delete or change their schedule. Nothing is changed from this chat.',
    automations: 'Automations', filled: 'The form opens filled in with this.', open: 'Open in Automations' },
  PT: { automationProposal: 'Para criar esta automação, abra Automações no app FloFi: lá você revisa e cria com a sua carteira conectada. Nada é criado por este chat, e criar nunca autoriza gastos.',
    manage: 'Suas automações salvas são gerenciadas no app FloFi, onde sua carteira comprova que são suas: abra Automações para vê-las, pausar, retomar, excluir ou mudar o horário. Nada é alterado por este chat.',
    automations: 'Automações', filled: 'O formulário abre preenchido com isto.', open: 'Abrir em Automações' },
} as const;
/** As many automations as one message proposes. */
const RECENT_PROPOSALS = 3;
/** The state with the conversation encoded and bounded: past the size bound the transcript restarts, never the pending proposal. */
function withCopilot(state: ChannelState, conversation: CopilotConversation, env: CopilotEnvironment, patch: Partial<ChannelState> = {}): ChannelState {
  const next: ChannelState = { ...state, ...patch, copilot: encodeCopilot(conversation, env), language: conversation.language };
  const fits = (candidate: ChannelState) => Buffer.byteLength(JSON.stringify(candidate), 'utf8') <= MAX_STATE_BYTES;
  if (fits(next)) return next;
  // The older proposed automations go before any of the conversation: the last message's are the ones "make it 25" is about.
  if ((conversation.proposals?.length ?? 0) > RECENT_PROPOSALS) return withCopilot(state, { ...conversation, proposals: conversation.proposals!.slice(-RECENT_PROPOSALS) }, env, patch);
  // BUILD-FLOFI-AGENTIC-INTELLIGENCE-001: an agent conversation keeps longer replies; past the bound its oldest half goes first (the open request, the
  // question and the latest exchange stay), and only a state that still does not fit restarts.
  for (let kept = env.agent ? Math.floor(conversation.transcript.length / 2) : 0; kept >= 2; kept = Math.floor(kept / 2)) {
    const shorter: ChannelState = { ...next, copilot: encodeCopilot({ ...conversation, transcript: conversation.transcript.slice(-kept) }, env) };
    if (fits(shorter)) return shorter;
  }
  return { ...next, copilot: env.agent ? startedOver(conversation, conversation.language) : null, choices: [] };
}
/** An approval link sent again is what the next "yes" is about: FloFi's earlier question about a token no longer takes it. */
const withoutTokenQuestion = (copilot: unknown): unknown => copilot && typeof copilot === 'object' && 'marketMonitor' in copilot ? { ...copilot, marketMonitor: null } : copilot;
/** The most answers FloFi offers at once: Telegram shows them all as buttons (five networks fit); other channels keep four. */
const MAX_CHOICES = { TELEGRAM: 6, WHATSAPP: 4 } as const;

/**
 * Telegram renders plain text and turns domains, URLs, @handles and /commands into entities by itself: a CoinGecko name or label must never
 * become a link or a mention inside FloFi's own message. The web chat's Markdown escapes are not Telegram's, so they are removed.
 */
const telegramPlain = (line: string) => inertText(line.replace(/\\([\\`*_[\]~|()#>!+.-])/g, '$1'));
/** Telegram is plain text. Keep rows and their ordinals intact across messages, including each network's coverage and source. */
function marketMessages(body: string, choices: ReplyChoice[], link: ChannelReply['link']): ChannelReply[] {
  const messages: ChannelReply[] = [];
  let part = '';
  for (const line of body.replace(/^### /gm, '').replace(/^\|[:|-]+\|\n/gm, '').replace(/(?<!\\)[*`]/g, '').split('\n').map(telegramPlain)) {
    // Market labels are already bounded. Leave space under the 4096-character and sealed outbox byte bounds.
    if (part.trim() && part.length + line.length + 1 > 3900) { messages.push(text(part.trim())); part = ''; }
    part += line + '\n';
  }
  if (part.trim()) messages.push(text(part.trim()));
  // The reply's choices and link stay on its last part, where the person answers (the state keeps the same choices).
  const last = messages.pop();
  return last ? [...messages, { ...last, choices, link }] : messages;
}

/** FloFi's own question and the button that asked for it, in the conversation's history. */
const recordExchange = (conversation: CopilotConversation, asked: string, answered: string): CopilotConversation =>
  ({ ...conversation, transcript: bounded([...conversation.transcript, { role: 'user', text: asked }, { role: 'assistant', text: answered }]) });
/** ETH is on every EVM network and not on Solana: a request that names it (and no SOL) is never offered Solana. */
const withoutSolana = (options: readonly string[], request: string) => /\bw?eth\b|\bether\b/i.test(request) && !/\bsol\b/i.test(request) ? options.filter(option => option !== SOLANA_LABEL) : options;
const SOLANA_LABEL = networkOfCopilot('SOLANA').name;
const NETWORK_QUESTION = /(?:^|[.!?:;\n])[^.!?\n]*\b(?:rede|redes|network|networks|chain|blockchain)\b[^.!?\n]*\?\s*$/i;
const SWAP_REQUEST = /\b(?:swap|trade|exchange|convert|buy|sell|troc\w*|compr\w*|vend\w*|convert\w*)\b|\d\s*[a-z][a-z0-9]{1,11}\s+(?:to|for|into|para|pra|por|em)\s+[a-z]/i;
const SEND_REQUEST = /\b(?:send|transfer|pay|envi\w*|mand\w*|transfer\w*|pag\w*)\b/i;
/**
 * The networks to offer when the model itself asked "which network?" in its own words (it holds no answers of FloFi's): the ones it named, or the ones
 * FloFi can author the request on. A tap sends the network's name, exactly as if it had been typed; nothing is chosen here.
 */
function networkOptions(question: string, request: string): readonly string[] {
  if (!NETWORK_QUESTION.test(question.trim())) return [];
  const mainnets = (ids: readonly CopilotNetworkId[]) => ids.map(networkOfCopilot).filter(network => network.environment === 'MAINNET').map(network => network.name);
  const named = mainnets(copilotNetworksMentioned(question));
  if (named.length === 1) return []; // "… na rede Base?" is a yes or no question.
  const payable = (options: readonly string[]) => /\b0x[0-9a-f]{40}\b/i.test(request) ? options.filter(option => option !== SOLANA_LABEL) : withoutSolana(options, request);
  if (named.length > 1) return payable(named);
  const action = SWAP_REQUEST.test(request) ? 'swap' : SEND_REQUEST.test(request) ? 'transfer' : null;
  return action ? payable(mainnets(copilotNetworksFor(action))) : [];
}

/** Where one part of a turn starts: the state kept so far, the conversation, and whether the person's message is still to be written in it. */
type At = { readonly base: ChannelState; readonly convo: CopilotConversation; readonly first: boolean };
/** What one part of a turn did, and the conversation it left. */
type Step = { readonly decision: TurnDecision; readonly convo: CopilotConversation };
type Answered = Extract<CopilotAgentResult, { ok: true }>;
/** What a turn does and not only says: one of them is done in a turn. */
const ACTS: ReadonlySet<TurnAction> = new Set(['PROPOSE', 'CANCEL', 'STATUS']);
/** The words of the request a guided flow goes on with: this message, and the ones before it that answered a question of the flow's own (`guidedRecall`). */
function guidedWords(transcript: CopilotConversation['transcript']): string {
  const words: string[] = [];
  for (let at = transcript.length - 1; at >= 0; at--) {
    const entry = transcript[at]!;
    if (entry.role === 'user') words.unshift(entry.text); else if (!entry.text.startsWith('FloFi asked the user ')) break;
  }
  return words.join('\n');
}
const firstStep = (value: Command): Command => value.type === 'ADD_SEQUENCE' && value.steps.length ? { ...value.steps[0]!, source: value.source, baseRevision: 0 } as Command : value;
/** Whether a proposal says again the step it would come after: the model restated the plan instead of going on with it. */
const restates = (command: Command, pending: Command): boolean => {
  const now = strategyOfCommand(firstStep(command));
  return now !== null && JSON.stringify(now) === JSON.stringify(strategyOfCommand(firstStep(pending)));
};

/** The state with nothing left of a wallet whose balance a proposal was made of. */
const withoutShare = ({ shareWallet: _wallet, portfolioTag: _tag, choosingWallet: _choosing, sources: _sources, ...state }: ChannelState): ChannelState => { void _wallet; void _tag; void _choosing; void _sources; return state; };
/** What the first step of a proposal takes: of which token, on which network, how much. */
function spendsOf(command: Command): Omit<FoundSource, 'wallet'> | null {
  const spec = strategyOfCommand(firstStep(command)) as Readonly<Record<string, unknown>> | null, network = spec?.sourceNetwork ?? spec?.network, asset = spec?.inputAsset ?? spec?.asset;
  return typeof network === 'string' && typeof asset === 'string' ? { network, asset, amount: typeof spec?.amount === 'string' ? spec.amount : null } : null;
}
const sameSource = (one: Omit<FoundSource, 'wallet'> | null, other: Omit<FoundSource, 'wallet'> | null): boolean => one !== null && other !== null && one.network === other.network && one.asset.toUpperCase() === other.asset.toUpperCase();

/** One turn. `interpret` is called at most once, only when the engine asks for the model, and never for a local or exact command. */
export async function decideTurn(input: TurnInput): Promise<TurnDecision> {
  const { content, optedOut } = input, clock = input.now ?? Date.now;
  let state = input.state;
  const decision = (action: TurnAction, outcome: string, replies: readonly ChannelReply[], next: ChannelState = state, extra: Partial<TurnDecision> = {}): TurnDecision =>
    ({ action, command: null, aiInterpreted: false, notes: [], replies, outcome, state: next, ...extra });
  if (content.kind === 'SECRET') return decision('REPLY', 'SECRET_REFUSED', [text(channelCopy(content.language).secret)], { ...state, choices: [] });
  // The user stopped the conversation on the provider's side (e.g. blocked the bot): honoured as STOP, and nothing is sent back.
  if (content.kind === 'PROVIDER_OPT_OUT') return optedOut ? decision('IGNORE', 'IGNORED_OPTED_OUT', []) : decision('OPT_OUT', 'OPTED_OUT_BY_PROVIDER', [], freshState(state.language));
  if (content.kind === 'UNSUPPORTED') return optedOut ? decision('IGNORE', 'IGNORED_OPTED_OUT', []) : decision('REPLY', 'UNSUPPORTED_MESSAGE', [text(channelCopy(state.language).unsupported)]);
  const agentic = Boolean(input.agent && input.interpret), surface = input.surface ?? 'TELEGRAM';
  // The language they asked FloFi's own messages to be in holds whatever a message, a command or a button is written in, until they ask for another.
  const chosen = agentic ? askedLanguage(state.copilot, input.learning ?? null) : null;
  if (chosen) state = { ...state, language: chosen };
  // BUILD-FLOFI-AI-ORCHESTRATION-001: with the agent the steps kept before the proposal are part of it, so "the first one" is the first of all of them. What cannot be one sequence stays a list.
  const listed = agentic && state.pending && state.steps?.length ? oneProposal([...state.steps, state.pending]) : null;
  if (listed) state = { ...state, steps: [], pending: listed };
  // BUILD-FLOFI-UNIVERSAL-CHANNELS-001: a one-tap action under an approval message is exactly its typed command in the conversation's language.
  const underApproval = content.kind === 'CHOICE' ? OWN_ACTION.exec(content.id) : null, pressed = underApproval ? `act:${underApproval[1]!}` : content.kind === 'CHOICE' ? content.id : '';
  const action = pressed === STOP_ACTION ? STOP[state.language] : Object.hasOwn(APPROVAL_ACTIONS, pressed) ? APPROVAL_ACTIONS[pressed]![state.language] : null;
  // A tapped choice or a bare number answers FloFi's own last question with the label FloFi offered.
  const startTap = content.kind === 'CHOICE' ? START_ACTION.exec(content.id) : null;
  // One of /start's own buttons is an explicit request for something else: it leaves a private (Cloak) context, as "exit" does.
  if (startTap) state = { ...state, language: chosen ?? (startTap[2] === 'pt' ? 'PT' : 'EN'), privateContext: false };
  // FloFi's question that is still open is also answered under the message that asked it, whatever was said since.
  const offered = content.kind === 'CHOICE' ? state.choices.find(c => c.id === content.id) ?? (state.asked ?? []).find(c => c.id === content.id) : undefined;
  let raw = action ?? (startTap?.[1] === 'trending' ? TRENDING[state.language] : content.kind === 'CHOICE' ? offered?.label ?? content.label : content.text);
  const numbered = content.kind === 'TEXT' ? /^\s*([1-9])\s*$/.exec(raw) : null, named = numbered && state.choices.length ? numberedChoices(state.choices)[Number(numbered[1]) - 1] : undefined;
  if (named) raw = named.label;
  else if (numbered && state.walletAsked) raw = `${state.language === 'PT' ? 'carteira' : 'wallet'} ${numbered[1]!}`;
  // With the agent a command that changes something is never given by asking about it ("cancel?", "remove step 1?"): the model reads the question.
  // A connection code whose hyphens a phone turned into dashes is the same code (`holdsCode`).
  const asks = agentic && content.kind === 'TEXT' && /\?\s*$/.test(raw), commanded = words(agentic ? hyphens(raw) : raw), command = COMMANDS.find(([, pattern]) => pattern.test(commanded));
  const normalized = words(raw), local = asks && command?.[0] === 'CANCEL' ? undefined : command;
  // BUILD-CHAT-LEARNING-002: where nothing can be stored (session-only adaptation), MEMORY words are ordinary text.
  const storable = !!input.learning && input.learning.memory !== 'SESSION';
  const memoryCommand = storable && !local ? MEMORY_COMMANDS.find(([, pattern]) => pattern.test(normalized)) : undefined;
  // "Then" and "depois" are words of a conversation: with the agent only the documented commands are commands.
  const stepCommand = !local ? STEP_COMMANDS.find(([kind, pattern, , word]) => pattern.test(normalized) && !(agentic && word) && !(asks && kind !== 'LIST')) : undefined;
  // The provider's own command (/start, /new, /help) is the same English word in every language: it never changes the conversation's. Nor does
  // FloFi's connection link (P11), whose word is FloFi's own.
  const connecting = content.kind === 'TEXT' && content.telegramStart === true;
  const slash = connecting || content.kind === 'TEXT' && content.command === true;
  if (local?.[2] && !slash) state = { ...state, language: chosen ?? local[2] };
  if (stepCommand && !slash) state = { ...state, language: chosen ?? stepCommand[2] };
  if (memoryCommand && !slash) state = { ...state, language: chosen ?? memoryCommand[2] };
  // Telegram introduces FloFi once, on /start: any other message is answered with its answer. Channels without that command greet the first exchange.
  const telegram = surface === 'TELEGRAM', introduced = telegram || state.greeted;
  const m = channelCopy(state.language), greet = (replies: readonly ChannelReply[], first = true): readonly ChannelReply[] => introduced || !first ? replies : [text(m.firstContact(input.support, input.privacy)), ...replies];
  // BUILD-FLOFI-PRODUCT-FIX-004 (P01): a one-time code the person sends — through Telegram's Start payload, the typed command or the code alone — is
  // their explicit request to reconnect, so it reaches the subscription path even after STOP (only a code FloFi issued and nobody used links).
  // Anything else from an opted-out chat stays ignored, as before.
  const startingSubscription = content.kind === 'TEXT' && local?.[0] === 'SUBSCRIBE';
  // BUILD-FLOFI-WALLET-PARITY-MASTER-002 (P11): the connection link arrived without a code FloFi can read. The person asked to connect, so they are told
  // how, also after STOP (which stays in force); the welcome alone said nothing about it.
  if (connecting && !startingSubscription) return decision('REPLY', 'START_LINK_UNREADABLE', [text(m.subscribeFailed)], { ...state, greeted: true });
  if (optedOut && !startingSubscription) return local?.[0] === 'OPT_IN' ? decision('OPT_IN', 'OPTED_IN', [text(m.optedIn), telegram ? startReply(state.language, input.support) : text(m.help(input.support, input.privacy))], { ...freshState(state.language), greeted: true })
    : decision('IGNORE', 'IGNORED_OPTED_OUT', []);
  // Cancel and Add step are about the approval they were sent with. Under one that is not the approval of now they would act on something else, so they change nothing and say so.
  if (underApproval) {
    const [, does, approval] = underApproval;
    if (approval ? approval !== state.approvalId : state.namedActions) return decision('OVER', does === 'add' ? 'ADD_STEP_OVER' : 'CANCEL_OVER', [], state, approval ? { statusOf: approval } : {});
  }
  // BTC-NATIVE-001 (security review): an open Buy Bitcoin question lives for exactly one turn; any other turn (CANCEL, a new request…) drops it.
  // BUILD-FLOFI-AI-ORCHESTRATION-001: so do FloFi's question about a wallet and, with the agent, what a bare "yes" and a value on its own are about.
  const greeted: ChannelState = { ...state, greeted: true, choices: [], buyBitcoin: null, portfolio: null, ...agentic ? {} : { guardians: null }, ...state.walletAsked ? { walletAsked: false } : {}, ...agentic ? { signing: false } : {} };
  if (startTap && startTap[1] !== 'trending') {
    // FloFi's own question, kept in the conversation so the answer is read as the answer to it.
    const env = environment(state.pending, input.learning ?? null, surface, null, agentic);
    const label = startTap[1] === 'swap' ? m.startActions.swap : m.startActions.alert, question = startTap[1] === 'swap' ? m.startSwap : m.startAlert;
    return decision('REPLY', startTap[1] === 'swap' ? 'START_SWAP' : 'START_ALERT', [text(question)],
      { ...withCopilot({ ...greeted, asked: [] }, { ...recordExchange(closeSegment(decodeCopilot(state.copilot, env, clock())), label, question), language: state.language }, env) });
  }
  // STATUS is read-only: FloFi's open question keeps its choices, except a Buy Bitcoin question's (it lives one turn).
  const keptChoices = state.choices.filter(choice => !choice.id.startsWith('btc-')), signing = agentic && (state.signing ?? state.pending !== null);
  const statusOf = content.kind === 'CHOICE' ? STATUS_ACTION.exec(content.id)?.[1] : undefined;
  if (statusOf) return decision('STATUS', 'STATUS', [], { ...greeted, choices: keptChoices, ...signing ? { signing } : {} }, { statusOf });
  // A button of a question that is over (Telegram sends its id alone): never the same place of the question asked now, and no words for anyone to read.
  if (content.kind === 'CHOICE' && !action && !startTap && !offered && content.label === content.id) return decision('REPLY', 'CHOICE_CLOSED', greet([text(agentCopy(state.language).closed)]), state);
  if (state.privateContext && /^(exit|sair)$/i.test(raw.trim())) return decision('REPLY','PRIVACY_EXIT',
    [text(state.language === 'PT' ? 'Contexto privado encerrado.' : 'Private context closed.')], { ...greeted, privateContext: false });
  if (agentic && (LEAVE.test(normalized) || asks && local?.[0] === 'OPT_OUT')) return decision('REPLY', 'OPT_OUT_ASKED', greet([{ text: agentCopy(state.language).leave, link: null, choices: [{ id: STOP_ACTION, label: agentCopy(state.language).stop }] }]), { ...state, greeted: true });
  // Between ADD STEP and the next one, the steps kept are the proposal the agent's changes are about ("make the swap 20", "cancel that"); a new step is added after them (`conclude`).
  const learning = input.learning ?? null, pending = state.pending ?? (agentic && state.steps?.length ? oneProposal(state.steps) : null);
  /** With the agent, FloFi's own answer is one content-free line in the history it reads (`line`), beside the message (`asked`). Without it nothing changes. */
  const noting = (base: ChannelState, asked: string, line: string): ChannelState => {
    if (!agentic) return base;
    const env = environment(pending, learning, surface, null, true);
    return { ...withCopilot(base, noteSurfaceReply(decodeCopilot(base.copilot, env, clock()), asked, line), env), language: base.language };
  };
  /** The conversation with no request of its own open any more: what was said stays. `edited`: the plan is another one now, so nothing is said of the steps as they were proposed. */
  const closed = (edited: boolean): unknown => { const env = environment(pending, learning, surface, null, true), convo = closeSegment(decodeCopilot(state.copilot, env, clock())); return encodeCopilot(edited ? { ...convo, referents: [] } : convo, env); };
  if (!local && (requestsPrivacy(raw) || state.privateContext && (!agentic || isValue(raw) || AUTHORIZATION.test(normalized) || !stepCommand && writesTerms(raw)))) {
    // Only clearly Portuguese wording changes the language. The Copilot conversation is kept, as on the other refusal paths.
    const language = chosen ?? detectLanguage(raw) ?? (PRIVACY_PT.test(raw) ? 'PT' : state.language);
    // A chat channel never holds keys or authority: a supported request gets a link to its Cloak card in FloFi, where the owner unlocks,
    // reviews and authorizes in their own wallet. Only the operation kind travels in the fragment.
    const seed = input.cloakHandoff ? /\bworkflow\b/i.test(raw) ? { kind: 'workflow' as const }
      : /\b(?:cancel|cancelar)\b/i.test(raw) ? { kind: 'cancel' as const }
      : /\b(?:schedule|agendar|automation|automação)\b/i.test(raw) ? { kind: 'schedule' as const }
      : /\b(?:status|pending|pendente)\b/i.test(raw) ? { kind: 'status' as const }
      : parseCloakIntent(raw) ?? (state.privateContext ? { kind: 'balance' as const } : null) : null;
    // With the agent the word that leaves it is said once the context holds a message back. The model reads that something private was asked, and never what.
    const leaving = !agentic || state.privateContext === true;
    const next = noting({ ...greeted, language, privateContext: true }, NOTED.PRIVATE_ASKED, NOTED.PRIVATE);
    if (seed) return decision('REPLY', 'PRIVACY_HANDOFF', greet([{ text: language === 'PT'
      ? `Operações privadas com Cloak são revisadas e autorizadas no FloFi, com a sua carteira.${!leaving ? '' : ' Nada foi executado aqui. Digite “sair” para encerrar o contexto privado.'}`
      : `Private operations with Cloak are reviewed and authorized in FloFi, with your wallet.${!leaving ? '' : ' Nothing was executed here. Type “exit” to leave private context.'}`,
    choices: [], link: { label: language === 'PT' ? 'Abrir no FloFi' : 'Open in FloFi', url: cloakHandoffUrl('', seed) } }]), next);
    return decision('REPLY', 'PRIVACY_UNAVAILABLE', greet([text(privacyUnavailable(language) + (!leaving ? '' : language === 'PT' ? ' Digite “sair” para encerrar o contexto privado.' : ' Type “exit” to leave private context.'))]), next);
  }
  if (local) {
    const [kind] = local;
    // HELP and START answer with the help text, preceded by the first-contact notice when this is the conversation's first exchange
    // (Telegram's /start is how every Telegram conversation begins).
    if (kind === 'OPT_IN' && telegram) return decision('REPLY', 'START', [startReply(state.language, input.support)], greeted);
    if (kind === 'HELP' || kind === 'OPT_IN') return decision('REPLY', 'HELP', greet([text(storable
      ? `${m.help(input.support, input.privacy)}\n${channelLearningCopy(state.language).help}` : m.help(input.support, input.privacy))]), greeted);
    if (kind === 'OPT_OUT') return decision('OPT_OUT', 'OPTED_OUT', [text(m.optedOut)], freshState(state.language));
    // NEW/CANCEL also forgets the open question; the service revokes the live approval link.
    if (kind === 'CANCEL') return decision('CANCEL', 'CANCELLED', greet([]), { ...freshState(state.language), ...agentic ? { copilot: startedOver(state.copilot, state.language) } : {}, greeted: true, privateContext: false, lastApprovalId: state.lastApprovalId, steps: [], ...state.namedActions ? { namedActions: true } : {} });
    if (kind === 'SUBSCRIBE') return decision('SUBSCRIBE', 'SUBSCRIBE', greet([]), greeted, { subscribeCode: local[1].exec(commanded)![1]!.toUpperCase() });
    // BUILD-FLOFI-UNIVERSAL-CHANNELS-001: STATUS is read-only, so FloFi's open question keeps its choices (a later tap still answers it).
    // BTC-NATIVE-001: except a Buy Bitcoin question's choices — that question lives one turn, so its buttons go with it.
    return decision(kind, kind === 'STATUS' ? 'STATUS' : 'LINK', greet([]), kind === 'STATUS' ? { ...greeted, choices: keptChoices, ...signing ? { signing } : {} }
      // After ADD STEP the link asked for is of the steps kept: there is no other step after all.
      : noting({ ...greeted, copilot: withoutTokenQuestion(greeted.copilot), ...agentic && pending ? { signing: true, ...state.pending ? {} : { pending, steps: [] } } : {} }, raw, NOTED.LINK));
  }
  // The code links whoever sends it to someone's notifications, so with other words around it no model reads the message, and nothing keeps it.
  if (agentic && holdsCode(raw)) return decision('REPLY', 'CODE_ALONE', greet([text(agentCopy(state.language).code)]), greeted);
  if (memoryCommand) return decision('MEMORY', `MEMORY_${memoryCommand[0]}`, greet([]), greeted, { memoryCommand: memoryCommand[0] });
  if (stepCommand) {
    const [kind, pattern] = stepCommand, match = pattern.exec(normalized)!, whole = [...state.steps ?? [], ...state.pending ? [state.pending] : []], all = agentic ? stepCommands(whole) : whole;
    if (kind === 'LIST') return decision('STEPS', 'STEPS', greet([]), { ...greeted, choices: keptChoices });
    if (kind === 'ADD') {
      if (!state.pending) return decision('REPLY', 'STEP_NOTHING_PENDING', greet([text(m.noPending)]), greeted);
      if (all.length >= MAX_WORKFLOW_STEPS) return decision('REPLY', 'STEPS_FULL', greet([text(m.stepsFull(MAX_WORKFLOW_STEPS))]), greeted);
      // The kept step leaves the Copilot's view: the next message authors a NEW step (a correction can no longer reach the kept one).
      // With the agent the conversation goes on: "send it to Ana" is about the step just kept, and the model reads that the next one comes after it.
      return decision('ADD_STEP', 'STEP_ADDED', greet([]), { ...(agentic ? noting({ ...greeted, copilot: closed(false) }, raw, NOTED.STEP_KEPT) : { ...greeted, copilot: null }),
        // P03: a proposal whose step takes a part of a delivery is kept whole, with that part.
        steps: whole.some(command => command.type === 'ADD_SEQUENCE' && command.shares) ? whole : all, pending: null });
    }
    const from = Number(match[1]) - 1, to = Number(match[2] ?? match[1]) - 1;
    if (from >= all.length || to >= all.length) return decision('REPLY', 'STEP_UNKNOWN', greet([text(m.stepUnknown(all.length))]), greeted);
    const order = all.map((_, at) => at);
    if (kind === 'REMOVE') order.splice(from, 1);
    else order.splice(to, 0, ...order.splice(from, 1));
    const next = order.map(at => all[at]!), edited = agentic ? oneProposal(next, movedShares(stepShares(whole), order)) : null, last = edited ?? next.at(-1) ?? null;
    return decision('WORKFLOW', kind === 'REMOVE' ? 'STEP_REMOVED' : 'STEP_MOVED', greet([]), { ...(agentic ? noting({ ...greeted, copilot: closed(true), ...next.length ? { signing: true } : {} }, raw, NOTED.STEPS_EDITED) : { ...greeted, copilot: null }),
      steps: edited ? [] : next.slice(0, -1), pending: last }, { command: last });
  }
  const portfolio = telegram ? input.portfolio : null, market = telegram ? input.market : null, yields = telegram ? input.yields ?? null : null;
  let env: CopilotEnvironment = { ...environment(pending, learning, surface, input.lending ? {} : null, agentic), ...market ? { marketReads: true } : {}, ...portfolio ? { telegramPortfolio: true, ...agentic ? { sourceReads: true } : {} } : {}, ...yields ? { accountKey: portfolio?.tag ?? null } : {},
    // Nothing here sends a figure from a balance as if the person had typed it.
    ...agentic ? { balanceAnswer: false } : {} };
  const conversation = decodeCopilot(state.copilot, env, clock());
  /**
   * BUILD-FLOFI-AI-ORCHESTRATION-001: an action and not a sentence: a button of FloFi's, or its exact text or number typed while its question is the last thing said. What answers a question of the model's own
   * is the model's to read, and so is "Base" typed after "actually to Caio": FloFi's older question would take it for the older request.
   */
  const typedChoice = offered ? undefined : named ?? state.choices.find(choice => words(choice.label) === normalized), beside = conversation.draft?.at !== undefined && (conversation.ledger?.turns ?? 0) > conversation.draft.at;
  const structured = agentic && (Boolean(action ?? startTap) || Boolean(offered && !isModelQuestion(offered)) || Boolean(typedChoice && !isModelQuestion(typedChoice) && !beside));
  if (structured) env = { ...env, structured: true };
  /** Whether FloFi's phrase readers read this message: always without the agent, and with it only an action. A choice about an automation is read by the engine alone. */
  const readers = !agentic || structured && !conversation.rulesAsk;
  // "Is this the one? Answer yes": the one token FloFi listed for an alert or a recurring purchase. The yes only names it; it authorizes nothing.
  const openQuestion = conversation.draft !== null || state.choices.length > 0 || (/^(?:yes|sim)$/.test(normalized) && conversation.marketMonitor?.choice?.candidates.length === 1);
  // With the agent this is the answer only while the approval link is the last thing sent: anywhere else a "yes" answers what was last said, which the model reads.
  if (!openQuestion && AUTHORIZATION.test(normalized) && (!agentic || signing)) return decision('REPLY', 'AUTHORIZATION_REFUSED', greet([text(m.authority)]), noting({ ...greeted, ...signing ? { signing } : {} }, raw, NOTED.AUTHORITY));
  const spokenHere = chosen ?? detectLanguage(raw);
  let language = spokenHere ?? portfolioRequestLanguage(raw) ?? state.language;
  /** FloFi's fixed copy. An exact command is English by design, so only Portuguese words say anything of its language; what an agent's turn answers follows the message's own first. */
  const grammarLanguage: ChannelLanguage = (agentic ? PORTUGUESE.test(raw) && spokenHere !== 'EN' : PORTUGUESE_WITHOUT_AGENT.test(raw)) ? 'PT' : state.language;
  let wordsLanguage = agentic ? spokenHere ?? grammarLanguage : grammarLanguage;
  const START: At = { base: greeted, convo: conversation, first: true }, askedAt = clock();
  let questions = 0;
  const tag = (): string => askedAs(askedAt, questions++);
  /** The exchange as the conversation keeps it when FloFi answered by itself: the message, once, and `line`. */
  const exchange = ({ convo, first }: At, line: string): CopilotConversation => agentic ? noteSurfaceReply(convo.draft ? convo : closeSegment(convo), first ? raw : '', line) : recordExchange(convo, raw, line);
  const subject = portfolio ? portfolioSubjectOf(state.portfolio) : null, thread = subject && subject.key === portfolio?.tag ? subject.thread : null;
  // BUILD-FLOFI-DEFI-INTELLIGENCE-001 (A07): the person's own funds, by the same reading and the same figures as the web chat, from the wallets of the grant and no other.
  const withoutPortfolio = (at: At = START): Step => {
    const convo = agentic ? exchange(at, PORTFOLIO_RECALL.WALLET) : at.convo, base = agentic ? withCopilot(at.base, convo, env) : at.base;
    if (portfolio === undefined) return { convo, decision: decision('REPLY', 'PORTFOLIO_NOT_HERE', greet([{ text: portfolioNotHereText(language), choices: [], link: { label: language === 'PT' ? 'Painel' : 'Dashboard', url: '/app/dashboard' } }], at.first), { ...base, language, choices: kept(at) }) };
    return { convo, decision: decision('REPLY', 'PORTFOLIO_CONSENT_REQUIRED', greet([{ text: input.telegramLinked ? language === 'PT'
      ? 'O Telegram já está conectado. Para ver seus saldos aqui, permita a consulta ao portfólio em Automações → Notificações.'
      : 'Telegram is already connected. To see your balances here, allow read-only access to your portfolio in Automations → Notifications.'
      : language === 'PT' ? 'Em Automações → Notificações, conecte o Telegram e permita a consulta ao portfólio da sua conta FloFi.'
        : 'In Automations → Notifications, connect Telegram and allow read-only access to your FloFi account portfolio.', choices: [], link: { label: agentCopy(language).openPage, url: '/app/automations' } }], at.first), base) };
  };
  /** The buttons of FloFi's open question stay under an answer about something else, and the ones an earlier part of this turn offered too. */
  const kept = (at: At): readonly ReplyChoice[] => [...at.base.choices, ...keptChoices.filter(choice => !at.base.choices.includes(choice))];
  const readPortfolio = async (request: PortfolioIntent, at: At = START): Promise<Step> => {
    if (!portfolio) return withoutPortfolio(at);
    const report = await portfolioAnswer(portfolio, request, language);
    // The conversation remembers that a report was sent, never what was in it: nothing the person holds is in the state a model's request is built from.
    const convo: CopilotConversation = { ...exchange(at, PORTFOLIO_RECALL.SHOWN), language, yields: null };
    return { convo, decision: decision('REPLY', 'PORTFOLIO_READ', greet(marketMessages(report, [], null), at.first), withCopilot(at.base, convo, env, { choices: kept(at), portfolio: { thread: threadAfter(request, thread), key: portfolio.tag } }), { privateReport: true }) };
  };
  /**
   * B03, B04: where funds can earn, by the web chat's own turn (`yieldTurn`): the public markets, or what the person's own assets could earn, for which their grant is asked first and whose
   * answer leaves only while it stands. An answer is sent at once, with or without a model; a deposit in a listed market goes on as the ordinary proposal below. Null: the message is about something else.
   * `turn`: the same answer to what the model asked FloFi to show, in its place.
   */
  const readYields = async (at: At = START, turn: (own: Partial<CopilotEnvironment>) => ReturnType<typeof startTurn> | null = own => yieldTurn(conversation, raw, { ...env, ...own }, language), scope?: readonly string[]): Promise<Step | ReturnType<typeof startTurn> | null> => {
    if (!yields) return null;
    let own: Pick<CopilotEnvironment, 'yieldFacts' | 'portfolioReport'> = {}, held = false;
    const again = () => turn({ yieldReads: true, portfolioReads: true, ...own });
    let start = again();
    for (let reads = 0; start?.kind === 'LOCAL' && (start.reply.yieldRead || start.reply.portfolioRead) && reads < YIELD_READS_PER_TURN; reads++) {
      const { yieldRead, portfolioRead } = start.reply;
      if (portfolioRead && !portfolio) return withoutPortfolio(at);
      held ||= portfolioRead === true;
      const [yieldFacts, portfolioReport] = await Promise.all([yieldRead ? yields(yieldRead, own.yieldFacts) : null, portfolioRead && portfolio ? grantedReport(portfolio, scope) : null]);
      own = { ...own, ...yieldFacts ? { yieldFacts } : {}, ...portfolioReport ? { portfolioReport } : {} };
      start = again();
    }
    if (start?.kind !== 'LOCAL' || start.reply.kind !== 'ANSWER' || start.reply.options.length) return start;
    // What follows from their own comparison ("compare them") shows the markets of what they hold, so it leaves only while the grant stands too.
    held ||= start.reply.yields?.key !== undefined;
    // A numbered list is what a number means now: an older question's choices no longer take it, unless that question is still open.
    return { convo: start.next, decision: decision('REPLY', held ? 'PORTFOLIO_YIELD_READ' : 'YIELD_READ', greet(marketMessages(start.reply.text, [], null), at.first), withCopilot(at.base, start.next, env, { choices: asking ? kept(at) : at.base.choices }), held ? { privateReport: true } : {}) };
  };
  // Before any other reading, as on the web: a condition, an order, somewhere to earn or another person's wallet is not one of these questions. While FloFi waits for an answer of its own
  // ("which balance should I use?"), only a question asked in so many words is.
  const asking = conversation.draft !== null || Boolean(conversation.batchQuestion) || state.choosingWallet === true || Boolean(state.buyBitcoin) || state.choices.length > 0, amountAsked = awaitingAmount(conversation);
  /**
   * BUILD-FLOFI-POSITION-GUARDIAN-001 (P12): the person's Guardians, by the web chat's own reading, before a condition or the portfolio takes the same words, and with or without a model. What they
   * have is read under their grant; a new one or a change is a link to FloFi, and nothing is changed from here. Several requests of one message are one answer, from one read.
   */
  const lastGuardians = portfolio ? guardianThreadOf(state.guardians) : null, guards = lastGuardians && lastGuardians.key === portfolio?.tag ? lastGuardians : null;
  // The model says which list "the second" is of, whatever was said in between. FloFi's own reader takes a sentence for a follow-up only right after the list.
  const shownLast = !agentic || conversation.transcript.at(-1)?.text === GUARDIAN_RECALL ? guards : null;
  const answerGuardians = async (asked: readonly GuardianIntent[], at: At = START): Promise<Step> => {
    // Without the grant what would show one asks for it, and a new one or a change still gets its link.
    const refused = portfolio === null && asked.some(readsGuardians) ? withoutPortfolio(at) : null, rest = refused ? asked.filter(intent => !readsGuardians(intent)) : asked;
    if (refused && !rest.length) return refused;
    const { outcome, messages, held, thread: shown } = await guardianAnswers(raw, rest, portfolio?.guardians ?? null, guards, language, clock());
    const convo: CopilotConversation = { ...exchange(at, GUARDIAN_RECALL), language, yields: null };
    const state = withCopilot(at.base, convo, env, { choices: asking ? kept(at) : at.base.choices, ...shown && portfolio ? { guardians: { ...shown, key: portfolio.tag } } : {} });
    const replies = messages.flatMap(({ text: body, link }) => marketMessages(body, [], link && { label: link.label, url: link.path }));
    return { convo, decision: decision('REPLY', outcome, refused ? [...refused.decision.replies, ...replies] : greet(replies, at.first), state, held ? { privateReport: true } : {}) };
  };
  const guardian = telegram && readers ? guardianIntent(raw, { language, ...shownLast ? { last: shownLast } : {} }) : null;
  // A question of FloFi's own is still open: only a request that names its Guardians is not the answer to it.
  if (guardian && !(asking && guardian.followUp)) return (await answerGuardians([guardian])).decision;
  // C04: "notify me when my health factor falls below 1.5" and "remove the APY part" are about a condition: neither is a question about the wallet or the markets.
  const conditional = readers && (!asking || conversation.conditionAsk) && aboutCondition(conversation, raw, env, language);
  const yielded = readers && !conditional && (!asking || askedAloud(raw)) ? await readYields() : null;
  if (yielded && 'decision' in yielded) return yielded.decision;
  // Without a model nobody reads the answer to a question about the deposit, so the whole sentence is asked for at once.
  if (yielded?.kind === 'LOCAL' && yielded.reply.kind === 'CLARIFICATION' && !input.interpret) return decision('REPLY', 'YIELD_DEPOSIT_INCOMPLETE', greet([text(m.grammarOnly)]), { ...greeted, language });
  const ownFunds = () => telegram && input.portfolio !== undefined && (!asking || askedAloud(raw)) && !(amountAsked && shareAnswerIn(raw, amountAsked.asset)) ? portfolioIntent(raw, thread) : null;
  const request = readers && !yielded && !conditional ? ownFunds() : null;
  if (request) return (await readPortfolio(request)).decision;
  // Catalog-network symbols resolve only in validated catalogs, registered for the networks this request names (where the deployment enables them).
  // A follow-up may omit the network, and another instance may receive it. Load only registry names, never provider labels.
  const previous = market && conversation.market;
  const networks = previous ? new Set([...previous.list, ...previous.focus].map(token => token.chain && networkIdentity(token.chain)?.name).filter(Boolean)) : [];
  await input.catalogs?.([...conversation.segment, raw, ...networks].join('\n'));
  /** An exact command as the proposal: what the person wrote whole, or what FloFi wrote from the closed fields of a guided flow. `readings`: how words were read as numbers, which are always shown. */
  const proposeExact = (command: Command, at: At, { spoken, notes = [], readings = [], line = NOTED.PROPOSED }: { readonly spoken?: ChannelLanguage; readonly notes?: readonly string[]; readonly readings?: readonly string[]; readonly line?: string }): Step => {
    if (agentic && !(at.base.steps?.length && !at.base.pending)) at = { ...at, base: withoutShare(at.base) };
    const own = environment(command, learning, surface, null, agentic), convo = recordProposal(closeSegment(agentic ? exchange(at, line) : at.convo), own, command);
    const next: ChannelState = { ...withCopilot(at.base, convo, own, { pending: command }), ...spoken ? { language: spoken } : {}, ...agentic ? { signing: true, asked: [] } : {} };
    return { convo, decision: decision('PROPOSE', 'PROPOSED_EXACT', greet(readings.length ? [text(readings.join('\n'))] : [], at.first), next, { command, ...notes.length ? { notes: [...notes] } : {} }) };
  };
  /** FloFi's sentence of a guided flow, or why the grammar refuses it. */
  const proposeSentence = (sentence: string, at: At, options: Parameters<typeof proposeExact>[2]): Step => {
    let command: Command;
    try { command = parseLocalCommand(sentence, BASE, CONTEXT, null); }
    catch (cause) { return refuse(cause instanceof Error ? cause.message : 'UNIVERSAL_BRIDGE_INPUT_INVALID', copilotRejection(cause instanceof Error ? cause.message : 'UNIVERSAL_BRIDGE_INPUT_INVALID', options.spoken ?? state.language).message, at, options.line); }
    return proposeExact(command, at, options);
  };
  const refuse = (code: string, said: string, at: At, line: string = NOTED.REFUSED): Step => { const convo = agentic ? exchange(at, line) : at.convo; return { convo, decision: decision('REPLY', code, greet([text(said)], at.first), agentic ? withCopilot(at.base, convo, env) : at.base) }; };
  // BUILD-BITCOIN-CROSSCHAIN-004-COMPLETION (P04): a Bitcoin-origin conversion ("convert 0.01 BTC to USDC on Base", "converta 0,01 BTC em SOL na Solana"),
  // read deterministically (never by a model), proposed as the canonical Bitcoin-origin bridge. An exact amount only; the deposit is signed only in the
  // owner's own UniSat wallet in FloFi, after its Review. BUILD-FLOFI-AI-ORCHESTRATION-001: or asked for by the agent, in closed fields (`guidedStep`).
  const convert = (origin: BitcoinOriginTurn, at: At, readings: readonly string[] = [], line?: string): Step => {
    if (origin.kind === 'REFUSED') return refuse(origin.code, origin.text[wordsLanguage], at, line);
    const composed = composeStrategy(origin.spec);
    return composed.ok ? proposeExact(composed.command, at, { spoken: wordsLanguage, notes: origin.notes[wordsLanguage], readings, ...line ? { line } : {} }) : refuse(composed.code, copilotRejection(composed.code, wordsLanguage).message, at, line);
  };
  const origin = readers ? bitcoinOriginChannelTurn(raw) : null;
  if (origin) return convert(origin, START).decision;
  // A channel link must bind one exact amount and recipient. Never infer them from an unanchored chat-card prefill.
  // BUILD-BITCOIN-WALLET-005 (P04): an exact list of payments, or one the grammar refuses with its reason, is the grammar's below, not one transfer with two addresses.
  const payList = (() => { try { return parseLocalCommand(raw, BASE, CONTEXT, null).type === 'ADD_BATCH_PAYMENT'; } catch (cause) { return cause instanceof Error && /^BATCH_PAYMENT_[A-Z_]+$/.test(cause.message); } })();
  const send = readers && !payList ? bitcoinSendChatTurn(raw) : null;
  if (send?.kind === 'REFUSED') return decision('REPLY', send.code, greet([text(send.text[wordsLanguage])]), greeted);
  if (send?.kind === 'CARD' && send.card.intent === 'SEND') {
    const { amount, recipient } = send.card;
    const exact = /^(?:send|transfer|pay|envie|enviar|mande|transfira|pague)\s+(?:\d+(?:[.,]\d{1,8})?\s*(?:btc|bitcoins?)|\d+(?:[.,]\d{3})*\s*(?:sats?|satoshis?))(?: (?:on|na) Bitcoin)? (?:to|para) [a-z0-9]+(?: (?:on|na) Bitcoin)?[.]?$/i;
    if (!exact.test(raw.trim()) || amount?.kind !== 'SATS' || !recipient)
      return decision('REPLY', 'BITCOIN_TRANSFER_EXACT_REQUIRED', greet([text(wordsLanguage === 'PT'
        ? 'Informe um valor exato e um endereço Bitcoin Mainnet. Exemplo: envie 0,001 BTC para <endereço>.'
        : 'Enter an exact amount and one Bitcoin Mainnet address. Example: send 0.001 BTC to <address>.')]), greeted);
    return proposeExact(parseLocalCommand(`send ${formatBtc(amount.sats)} BTC on Bitcoin to ${recipient}`, BASE, CONTEXT, null), START, { spoken: wordsLanguage }).decision;
  }
  // BTC-NATIVE-001: Buy Bitcoin, read deterministically and asked one field at a time (the web chat's same journey, domain/buy-bitcoin.ts), then the
  // exact universal bridge command to Bitcoin. "My wallet" never becomes a Bitcoin address; nothing reaches a model.
  const exactCommand = (() => { try { parseLocalCommand(raw, BASE, CONTEXT, null); return true; } catch { return false; } })();
  const stored = state.buyBitcoin && isBuyBitcoinDraft(state.buyBitcoin.draft) && ['asset', 'source', 'amount', 'recipient'].includes(state.buyBitcoin.field)
    && Number.isSafeInteger(state.buyBitcoin.openedAt) ? state.buyBitcoin : null;
  /** One turn of the purchase: its question, its refusal or its command. Null: it is about something else. */
  const buy = (bitcoin: BuyBitcoinTurn, at: At, readings: readonly string[] = []): Step | null => {
    if (bitcoin.kind === 'NONE') return null;
    const line = guidedRecall({ flow: 'BITCOIN_BUY', turn: bitcoin });
    if (bitcoin.kind === 'READY') return proposeSentence(bitcoin.sentence, at, { spoken: wordsLanguage, notes: bitcoin.notes[wordsLanguage], readings, line });
    // The journey keeps the language it was shown in (an answer such as "2", "Base" or an address names none), and the open question never pushes the
    // stored state past its bound (the Copilot conversation, rebuilt from the next message anyway, is dropped first).
    const convo = agentic ? exchange(at, line) : at.convo, inJourney = { ...agentic ? withCopilot(at.base, convo, env) : at.base, language: wordsLanguage };
    const within = (next: ChannelState): ChannelState => Buffer.byteLength(JSON.stringify(next), 'utf8') <= MAX_STATE_BYTES ? next : { ...next, copilot: null };
    if (bitcoin.kind === 'CANCELLED') return { convo, decision: decision('REPLY', 'BUY_BITCOIN_CANCELLED', greet([text(bitcoin.text[wordsLanguage])], at.first), inJourney) };
    if (bitcoin.kind === 'REFUSED') return { convo, decision: decision('REPLY', bitcoin.code, greet([text(bitcoin.text[wordsLanguage])], at.first),
      within({ ...inJourney, buyBitcoin: bitcoin.open, ...bitcoin.open ? { choices: state.choices } : {} })) };
    const choices = choicesFor(bitcoin.options, 8, tag(), { prefix: 'btc-' });
    // No wallet is connected in a chat: a share of the balance ("25%", "half") cannot be resolved here, so the question says so.
    const relative = bitcoin.open.field === 'amount' && bitcoin.open.draft.amount?.kind === 'RELATIVE' ? `${BUY_BITCOIN_RELATIVE_UNAVAILABLE[wordsLanguage]}\n` : '';
    return { convo, decision: decision('REPLY', `BUY_BITCOIN_ASK_${bitcoin.open.field.toUpperCase()}`, greet([{ text: [...readings, relative + bitcoin.text[wordsLanguage]].join('\n'), choices, link: null }], at.first),
      within({ ...inJourney, choices: [...choices, ...at.base.choices], buyBitcoin: bitcoin.open })) };
  };
  // With the agent only an answer to its open question: one of its options, or a value on its own.
  const bitcoin = readers || stored && isValue(raw) ? buy(buyBitcoinTurn(raw, stored, clock(), { exactCommand }), START) : null;
  if (bitcoin) return bitcoin.decision;
  // The exact grammar first: exactly what a user could type in FloFi's chat, with no default beneficiary.
  try {
    const command = parseLocalCommand(raw, BASE, CONTEXT, null);
    // BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: an exact Kamino Lend / Jupiter Lend proposal carries the same real-funds notice as the Copilot's.
    if (AUTHORING.has(command.type)) return proposeExact(command, START, { notes: solanaLendingExactNotes(command, grammarLanguage) }).decision;
  } catch (cause) {
    // Chat review C2: a `pay` request FloFi read and refused (a recipient that is not an explicit address or appears twice, two assets, an invalid
    // amount, a network or asset Batch Payment does not pay) says why, as in FloFi's own chat. It never reaches the interpreter, which could author
    // separate, non-atomic transfers, and nothing is proposed or kept.
    // BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: a Kamino Lend / Jupiter Lend sentence the grammar read and refused (Earn as collateral, a bound without
    // "all", an asset the protocol does not take) says why the same way. "Name the market" is left to the conversation, which asks with each market.
    // BUILD-FLOFI-AI-ORCHESTRATION-001: with the agent a sentence that is no exact command is the model's; the engine checks the payment it types.
    const code = cause instanceof Error ? cause.message : '';
    if (!agentic && (/^BATCH_PAYMENT_[A-Z_]+$/.test(code) || /^SOLANA_LENDING_[A-Z_]+$/.test(code) && code !== 'SOLANA_LENDING_MARKET_REQUIRED'))
      return decision('REPLY', code, greet([text(copilotRejection(code, grammarLanguage).message)]), greeted);
    /* otherwise not an exact authoring command: the interpreter decides */
  }
  if (!input.interpret && !yielded && !conditional) {
    // No model reads what the strict reading left: the looser one is the best answer there is, and the grammar's own message otherwise.
    const own = telegram && input.portfolio !== undefined && !asking ? ownFundsIntent(raw) : null;
    return own ? (await readPortfolio(own)).decision : decision('REPLY', 'NOT_UNDERSTOOD', greet([text(m.grammarOnly)]), greeted);
  }
  // An agent turn's reply may be the model's own words, with no intent to correct the hint, so FloFi's own copy follows the language detected in the
  // message (the web chat's detector), never the keyword hint alone ("do" and "no" are English words too).
  const languageHint = agentic ? spokenHere ?? state.language : grammarLanguage;
  const before = conversation.language === languageHint ? conversation : { ...conversation, language: languageHint };
  // FloFi's cards of an agent's turn are in the language it knows of the person: the one they asked for, the message's own, else the conversation's. The model writes in the message's, whichever it is.
  if (agentic) env = { ...env, replyLanguage: languageHint };
  // As the web chat: when FloFi needs a lending read for its answer, the read is made (read-only, this turn only) and the same message is answered again.
  // One message makes at most LENDING_READS_PER_TURN reads in all (its local answer and its interpreted one share the bound).
  let lendingReads = 0;
  const readLending = async (request: CopilotLendingRead | undefined): Promise<boolean> => {
    if (!request || !input.lending || lendingReads >= LENDING_READS_PER_TURN) return false;
    lendingReads += 1;
    // The pending proposal stays the same object: a read of the markets is no change of it.
    env = { ...env, verified: { ...env.verified ?? { orcaPrice: null, solanaOwner: null, orcaPositions: null, remaining: [] }, lending: await input.lending.read(request, env.verified?.lending) } };
    return true;
  };
  // The same bounded reads as the web chat (a token named by its symbol is searched, then its exact token is read). Even a failed read is final.
  const readMarket = async (read: CopilotMarketRead): Promise<void> => {
    const facts: CopilotMarketFacts = env.marketFacts ?? {}, marketFacts = read.kind === 'PORTFOLIO' || !market ? facts : await market(read, facts).catch(() => facts);
    if (read.kind === 'DISCOVER' && read.catalogs) await input.catalogs?.(monitorNetworkNames((marketFacts.discoveries ?? []).flatMap(item => item.view?.rows.map(row => row.token) ?? [])));
    env = { ...env, marketFacts };
  };
  /** FloFi's own answer with the public reads it asks for made, and the same message answered again with them. */
  const localWithReads = async (again: () => ReturnType<typeof startTurn> | null, first = again()): Promise<ReturnType<typeof startTurn> | null> => {
    let start = first;
    while (start?.kind === 'LOCAL' && await readLending(start.reply.lendingRead)) start = again();
    for (let reads = 0; start?.kind === 'LOCAL' && start.reply.marketRead && market && reads < MARKET_READS_PER_TURN; reads++) { await readMarket(start.reply.marketRead); start = again(); }
    return start;
  };
  /** FloFi's engine answered (`reply`): the messages, the state and the proposal of it, whoever asked. */
  const conclude = async (reply: CopilotReply, next: CopilotConversation, interpreted: string | null, at: At = START, choice: RegExpExecArray | null = null): Promise<Step> => {
    let shareWallet: ChannelState['shareWallet'];
    // "And then bridge USDC to Arbitrum", "how much?", "5": the answer says nothing of the plan, and the request it completes does.
    const requested = agentic ? (next.draft ?? conversation.draft)?.extras?.typed?.placement : undefined;
    // BUILD-FLOFI-UFA-003: where the money can come from, in the wallets the grant holds. Any of them signs, by the link its owner opens. Read only when it can answer what FloFi is about to ask.
    const looks = portfolio && reply.kind === 'CLARIFICATION' && !state.steps?.length && !choice && sourceAsked(next, env) ? resolveSourceAsked(next, env, await grantedReport(portfolio, undefined).catch(() => null), { evm: null, solana: null, any: true }) : null;
    const sourced = looks?.found ?? [];
    // The request it completes may have been looked for a message before: "send 20 dollars", and then to whom.
    const sources = looks?.sources ?? (conversation.draft && state.portfolioTag === portfolio?.tag ? state.sources : undefined) ?? [];
    if (looks) ({ reply, next } = looks);
    const spends = reply.command && AUTHORING.has(reply.command.type) ? spendsOf(reply.command) : null, from = sources.find(source => sameSource(source, spends) && source.amount === spends!.amount);
    if (from?.wallet) shareWallet = from.wallet;
    const amount = awaitingAmount(next);
    const found = looks?.sources.length === 1 ? looks.sources[0]!.wallet : null;
    if (portfolio && amount?.relative && reply.kind === 'CLARIFICATION' && !state.steps?.length) {
      const read = await shareBalance(portfolio, amount, next.language, choice ? Number(choice[1]) : found ? portfolio.wallets.findIndex(item => walletKey(item) === walletKey(found)) + 1 || undefined : undefined);
      if (read?.question) return { convo: next, decision: decision('REPLY', 'CHOOSE_BALANCE', greet([text([...sourced, read.question].join('\n'))], at.first),
        { ...withCopilot(at.base, next, env), choosingWallet: true, walletAsked: true, portfolioTag: portfolio.tag }) };
      const filled = read?.portfolio && resolveWalletShare(next, env, read.portfolio, read.wallet);
      if (filled && read?.wallet) {
        next = filled.next;
        shareWallet = read.wallet;
        reply = { ...filled.reply, notes: [...sourced, read.label, ...filled.reply.notes] };
      } else reply = { ...reply, text: (next.language === 'PT' ? 'Não consegui confirmar o saldo disponível. ' : 'I could not confirm the available balance. ') + amount.question };
    }
    // BUILD-FLOFI-UFA-006 (P04): no fee is read for a proposal here, so what fits in a limit with the fees inside is not known. Whoever completed the request (the model, a button, a balance), it is asked, and
    // never proposed with the fees on top.
    if (reply.feesIncluded) ({ reply, next } = limitAsked({ reply, next }, env));
    // The swap is complete but for its network: Telegram restates it in one line above the network buttons.
    const swap = telegram && reply.kind === 'CLARIFICATION' && !looks?.holds ? awaitingSwapNetwork(next) : null;
    if (swap) reply = { ...reply, options: withoutSolana(reply.options, `${swap.input} ${swap.output}`), notes: looks ? reply.notes : [],
      text: channelCopy(next.language).swapNetwork(next.language === 'PT' ? swap.amount.replace('.', ',') : swap.amount, swap.input, swap.output) };
    const metrics = turnMetrics(conversation, reply, next, interpreted, 'CHANNEL');
    const lm = channelCopy(next.language), learned = reply.learning ? { learning: reply.learning } : {}, requests = (state.requests ?? 0) + 1;
    const wallet = shareWallet && portfolio ? { shareWallet, portfolioTag: portfolio.tag, choosingWallet: false } : (looks?.holds || from) && portfolio ? { portfolioTag: portfolio.tag, choosingWallet: false } : {}, { sources: _sources, ...unfound } = at.base, keptSources = next.draft?.question && sources.length ? { sources } : {};
    void _sources; at = { ...at, base: unfound };
    // BUILD-FLOFI-AI-ORCHESTRATION-001: "cancel that" is what CANCEL does to the proposal (its live link is withdrawn, and one already being signed is said to be), and the conversation goes on.
    if (reply.dismiss) return { convo: next, decision: decision('CANCEL', 'CANCELLED', greet([], at.first), { ...withCopilot({ ...withoutShare(at.base), requests, asked: [] }, next, env), pending: null, steps: [], approvalId: null }, { metrics }) };
    if (reply.command && AUTHORING.has(reply.command.type)) {
      const { command, placement = requested } = reply, open = at.base.pending, before = [...at.base.steps ?? [], ...open ? [open] : []];
      // A change of the plan is the plan again, whole. "Then lend it" goes on with the proposal shown, as ADD STEP does; a plan of its own leaves the steps kept before it. The service makes one proposal
      // of them: only it knows whether the ones before were signed already, and a step that may have run is never proposed again.
      const revises = agentic && revisesShown(reply.text), continues = !revises && placement === 'CONTINUE' && open !== null && !restates(command, open), after = continues || agentic && !revises && open === null && before.length > 0;
      if (after && (agentic ? stepCommands([...before, command]).length > MAX_WORKFLOW_STEPS : before.length >= MAX_WORKFLOW_STEPS)) return { convo: at.convo, decision: decision('REPLY', 'STEPS_FULL', greet([text(lm.stepsFull(MAX_WORKFLOW_STEPS))], at.first), withCopilot(at.base, exchange(at, NOTED.REFUSED), env), { metrics }) };
      const steps = continues ? { steps: before } : revises && open === null || placement === 'NEW' && open !== null ? { steps: [] } : {};
      // Only the wallet whose balance was read may claim what was made of it; a request of its own is not bound to it.
      // So is a change of it that takes another token, or from another network: the wallet was the one that had the first.
      if (agentic && (revises ? at.base.shareWallet && !sameSource(spends, state.pending && spendsOf(state.pending)) : !after) && !shareWallet) at = { ...at, base: withoutShare(at.base) };
      const proposed = withCopilot({ ...at.base, language: next.language, requests, ...wallet, ...steps, ...agentic ? { signing: true, asked: [] } : {} }, next, environment(command, learning, surface, null, agentic), { pending: command });
      // The approval message is a picture with a short caption, which holds none of the notes: what is FloFi's reading and not the person's words is said before it.
      const toThemselves = stepCommands([command]).some(step => step.type === 'ADD_RH_TRANSFER' && step.input.recipient === 'CONNECTED_OWNER');
      const read = agentic ? reply.notes.filter(note => sourced.includes(note) || readingNote(note, toThemselves)) : [], notes = read.length ? reply.notes.filter(note => !read.includes(note)) : reply.notes;
      return { convo: next, decision: decision('PROPOSE', 'PROPOSED_INTERPRETED', read.length ? greet([text(read.join('\n'))], at.first) : [], proposed, { command, aiInterpreted: true, notes, ...revises ? { revises: true as const } : {}, ...learned, metrics }) };
    }
    // BUILD-CHAT-LEARNING-001: FloFi's memory offer is answered like its questions (buttons, or the number of the choice). BUILD-FLOFI-UNIFIED-COPILOT-001:
    // an explanation's follow-ups ("Explica mais simples", "Me dá um exemplo") are offered the same way.
    const asksNetwork = telegram && reply.kind === 'ANSWER' && reply.agent && !reply.options.length ? networkOptions(reply.text, raw) : [];
    const choices = reply.kind === 'CLARIFICATION' || reply.kind === 'MEMORY' || reply.kind === 'ANSWER' ? asksNetwork.length ? choicesFor(asksNetwork, MAX_CHOICES[surface], tag(), { own: false }) : choicesFor(reply.options, MAX_CHOICES[surface], tag(), { all: reply.verbatimOptions === true }) : [];
    // Automations are created and changed only in the FloFi app (owner wallet proof); the chat says so and links there, never a dead-end button.
    const handoff = HANDOFF[next.language === 'PT' ? 'PT' : 'EN'];
    // C07: what FloFi understood of an automation, whole, and a link that opens the form filled in with it. It creates nothing, and holds no wallet address, asset or position of the person's.
    const spoken = next.language === 'PT' ? 'PT' : 'EN';
    const proposed = reply.kind === 'AUTOMATION_PROPOSAL' && reply.automation ? reply.automation : null, filled = proposed && automationHandoffPath({ input: proposed }), said = proposed && automationText(proposed, spoken);
    const explained = [handoff.automationProposal, ...filled ? [handoff.filled] : []].join(' ');
    // The model may repeat a name somebody else gave a token, and a chat turns a domain, a mention or a command into something to press. In FloFi's own messages only its buttons are.
    // The address of a document FloFi cites is FloFi's own: a model's were taken out before (`withoutLinks`).
    const wrote = reply.agent ? reply.text.split('\n').map(line => { const source = sourceLineOf(line); return source ? `${inertText(source.words)}: ${source.url}` : inertText(line); }).join('\n') : reply.text;
    const shown = proposed ? (proposed.kind === 'PRICE_TRIGGER' ? [said, explained] : [explained, said]).join('\n') : reply.kind === 'AUTOMATION_PROPOSAL' ? handoff.automationProposal : reply.kind === 'AUTOMATION_MANAGE' ? handoff.manage : wrote;
    const page = reply.kind === 'AUTOMATION_PROPOSAL' || reply.kind === 'AUTOMATION_MANAGE' ? { label: filled ? handoff.open : handoff.automations, url: filled ?? '/app/automations' }
      : reply.link && (CHANNEL_PAGES.has(reply.link.path) || isAutomationHandoff(reply.link.path)) ? { label: reply.link.label, url: reply.link.path } : null;
    // Closing an unfinished request never touches a proposal that is already waiting to be signed: say so, with the word that withdraws it.
    const waiting = state.pending && saysRequestDropped(reply.text) ? [lm.proposalKept] : [];
    const whole = inOwnWords([shown, ...reply.notes, ...waiting].filter(Boolean).join('\n'), spoken) || failureText('COPILOT_UNAVAILABLE', next.language);
    // A list of tokens to choose from holds names CoinGecko wrote.
    const body = telegram && next.rulesAsk ? whole.split('\n').map(telegramPlain).join('\n') : whole;
    // The buttons of FloFi's question stay its own while it is open, for the person who goes back to that message. The same words asked of another request ("which network?") are another question.
    const open = agentic && next.draft?.question !== undefined && next.draft.question === conversation.draft?.question && JSON.stringify(next.draft.intent) === JSON.stringify(conversation.draft.intent);
    const after = withCopilot({ ...at.base, language: next.language, choices: [...choices, ...at.base.choices], requests, ...wallet, ...keptSources, ...agentic ? { asked: open ? [...state.choices, ...state.asked ?? []].filter(choice => !isModelQuestion(choice)).slice(0, MAX_ASKED) : [] } : {} }, next, env);
    const replies = reply.automations?.length ? automationMessages(reply.automations, spoken).map(item => onPage({ ...item, text: inertText(item.text) })) : market && reply.markdown && reply.topic === 'MARKET_DATA' ? marketMessages(body, choices, page) : [{ text: body, choices, link: page }];
    return { convo: next, decision: decision('REPLY', `COPILOT_${reply.kind}`, introduced || !at.first ? replies : [text(lm.firstContact(input.support, input.privacy)), ...replies], after,
      // What their own assets could earn leaves only under their grant, with a question of FloFi's still open too.
      { ...reply.memory ? { memory: reply.memory } : {}, ...learned, metrics, ...reply.yields?.key !== undefined || looks?.holds ? { privateReport: true } : {} }) };
  };
  const choice = portfolio && state.choosingWallet && awaitingAmount(conversation)?.relative
    ? /^(?:wallet|carteira)\s+([1-9]\d*)$/i.exec(raw.trim()) : null;
  const start: ReturnType<typeof startTurn> = choice ? { kind: 'LOCAL', next: conversation,
    reply: { kind: 'CLARIFICATION', text: awaitingAmount(conversation)!.question, options: [], notes: [] } } : (await localWithReads(() => startTurn(before, raw, env), yielded && 'kind' in yielded ? yielded : undefined))!;
  if (start.kind === 'LOCAL') return (await conclude(start.reply, start.next, 'LOCAL', START, choice)).decision;
  if (input.agent && start.agentRequest) {
    // BUILD-FLOFI-AGENTIC-INTELLIGENCE-001: the agent answers (its own words, or a workflow capability FloFi's engine resolves). When the engine
    // stops the capability, the model hears FloFi's reason and says it naturally or corrects its arguments; the engine's state is what is kept.
    const agent = input.agent, turn = start.turn, hints = { aliases: turn.state.aliases ?? [], adapted: [] };
    let sent = start.agentRequest;
    // One bound for the whole turn: every call gets what is left of it as its hard stop, so no number of rounds outlives the lease.
    const startedAt = clock(), leftMs = () => (input.agentTurnMs ?? CHANNEL_AGENT_TURN_MS) - (clock() - startedAt);
    const ask = async (request: CopilotAgentRequest): Promise<CopilotAgentResult> => {
      try { return await agent(request, { ...hints, deadlineMs: Math.max(0, leftMs()), language: env.replyLanguage ?? before.language }); } catch { return { ok: false, code: 'COPILOT_UNAVAILABLE' }; } };
    /**
     * BUILD-FLOFI-AI-ORCHESTRATION-001: the provider did not answer, or the allowance is spent. FloFi's own readers read the message once, in the order they had, and only a read is shown: what would
     * propose, ask or change something is the person's to send again. Null: the failure is said.
     */
    const readHere = async (): Promise<Step | null> => {
      if (readers || isValue(raw) || AUTHORIZATION.test(normalized)) return null;
      const about = telegram ? guardianIntent(raw, { language, ...shownLast ? { last: shownLast } : {} }) : null;
      if (about && !(asking && about.followUp)) return readsGuardians(about) ? answerGuardians([about]) : null;
      if ((!asking || conversation.conditionAsk) && aboutCondition(conversation, raw, env, language)) return null;
      const earning = !asking || askedAloud(raw) ? await readYields() : null;
      if (earning) return 'decision' in earning ? earning : null;
      const own = ownFunds();
      if (own) return readPortfolio(own);
      const read = await localWithReads(() => localReadFallback(before, raw, env));
      return read?.kind === 'LOCAL' && !read.reply.marketRead && !read.reply.lendingRead ? conclude(read.reply, read.next, 'LOCAL') : null;
    };
    const parts: TurnDecision[] = [];
    let at: At = { base: greeted, convo: turn.before, first: true }, rounds = 0;
    /** The step of the message that is being done, the ones that wait, and what is done already: a corrected answer usually says the whole message again (`afterCorrection`). */
    let doing: TurnPart | null = null;
    const queue: TurnPart[] = [], did = new Set<string>();
    const done = ({ decision: part, convo }: Step): void => { parts.push(part); at = { base: part.state, convo, first: false }; };
    /** What FloFi showed or linked by itself: one content-free record, as for its engine's answers. */
    const counted = (step: Step, kind: string): Step => step.decision.metrics ? step : { ...step, decision: { ...step.decision, metrics: turnMetrics(conversation, { kind: 'ANSWER', text: '', notes: [], options: [] }, step.convo, kind, 'CHANNEL') } };
    const linked = (reply: ChannelReply, outcome: string, line: string): Step => { const convo = exchange(at, line); return { convo, decision: decision('REPLY', outcome, greet([reply], at.first), withCopilot(at.base, { ...convo, language }, env)) }; };
    /** The model may correct a call FloFi's engine stopped, within the turn's rounds and time. Null: it may not, or it has nothing better, and `out` stands in FloFi's words or its own. */
    const corrected = async (out: AgentTurnResult): Promise<{ readonly again: readonly TurnPart[] } | { readonly out: AgentTurnResult }> => {
      if (!out.feedback || telegram && awaitingSwapNetwork(out.next) || portfolio && (awaitingAmount(out.next)?.relative || !state.steps?.length && sourceAsked(out.next, env)) || rounds >= COPILOT_AGENT_LIMITS.maxFeedbackRounds || leftMs() < CHANNEL_AGENT_FEEDBACK_MIN_MS) return { out };
      rounds += 1;
      const again = await ask({ ...sent, ...out.next.backtests ? { backtests: out.next.backtests } : {}, engine: { ...out.feedback, final: rounds === COPILOT_AGENT_LIMITS.maxFeedbackRounds } });
      const next = doing && again.ok && (again.intent !== null || again.asks?.length) ? afterCorrection(doing, again, queue, did) : null;
      return next ? { again: next } : { out: phraseAgentOutcome(out, again) };
    };
    /** The bounded reads of an answer to the model's call: what it needs is read and the same call answered again. */
    const settled = async <T extends { readonly reply: CopilotReply }>(answer: () => T, reads: number): Promise<T> => {
      let out = answer();
      for (let read = 0; ; ) {
        if (await readLending(out.reply.lendingRead)) { out = answer(); continue; }
        if (!out.reply.marketRead || out.reply.marketRead.kind === 'PORTFOLIO' || !market || read >= reads) return out;
        read += 1; await readMarket(out.reply.marketRead); out = answer();
      }
    };
    const engine = (asked: SurfaceAsk, result: Answered, own: Partial<CopilotEnvironment> = {}): AgentTurnResult => {
      const out = answerAgentAsk(turn, at.convo, asked, { ...env, ...own }, { first: at.first, result });
      return out.kind === 'REPLY' ? out : { reply: { kind: 'ANSWER', text: '', notes: [], options: [] }, next: out.next };
    };
    const guidedStep = (asked: GuidedAsk): Step => {
      const said = turn.state.transcript, guided = guidedChannelTurn(asked, { text: guidedWords(said), addressText: said.flatMap(entry => entry.role === 'user' ? [entry.text] : []).join('\n'), language: wordsLanguage, nowMs: clock() });
      switch (guided.kind) {
        case 'BUY': return buy(guided.turn, at, guided.readings) ?? refuse('NOT_UNDERSTOOD', m.grammarOnly, at);
        case 'CONVERT': return convert(guided.turn, at, guided.readings, guidedRecall({ flow: 'BITCOIN_CONVERT', turn: guided.turn }));
        case 'SEND': return proposeSentence(guided.sentence, at, { spoken: wordsLanguage, readings: guided.readings, line: guidedRecall({ flow: 'BITCOIN_SEND', turn: { kind: 'READY' } }) });
        case 'REPLY': return refuse(guided.code, guided.text[wordsLanguage], at, guidedRecall({ flow: 'BITCOIN_SEND', turn: { kind: 'REFUSED' } }));
      }
    };
    /** One thing the model asked for. A list: the model corrected the call, and these are done in its place. */
    /** What became of the plan this same message wrote. */
    let wrote: 'DONE' | 'NOT_DONE' | null = null;
    const askStep = async (asked: SurfaceAsk, result: Answered): Promise<Step | { readonly again: readonly TurnPart[] }> => {
      switch (asked.kind) {
        // A chat without the person's portfolio, Guardians or Bitcoin flows says where they are, in the engine's words.
        case 'PORTFOLIO': if (telegram) return readPortfolio({ ...asked.asked, followUp: false }, at); break;
        case 'GUARDIANS': if (telegram) return answerGuardians(guardianCallsHere([asked.asked, ...asked.more ?? []], turn.state.transcript.flatMap(entry => entry.role === 'user' ? [entry.text] : []), guards, language), at); break;
        case 'EARNING': {
          const earning = await readYields(at, own => { const { reply, next } = engine(asked, result, own); return { kind: 'LOCAL', reply, next }; }, asked.asked.networks);
          if (earning) return 'decision' in earning ? earning : earning.kind === 'LOCAL' ? conclude(earning.reply, earning.next, asked.kind, at) : withoutPortfolio(at);
          break;
        }
        case 'ALLOCATION': {
          // The same read under the same grant as the rest of the person's money. What would change something is a link to FloFi, where their wallets are.
          if (!telegram || !portfolio) return withoutPortfolio(at);
          let own: Partial<CopilotEnvironment> = {}, answer = engine(asked, result, { portfolioReads: true, ...own });
          if (answer.reply.portfolioRead) { own = { portfolioReport: await grantedReport(portfolio, undefined) }; answer = engine(asked, result, { portfolioReads: true, ...own }); }
          const { reply: said, next } = answer;
          return { convo: next, decision: decision('REPLY', 'PORTFOLIO_READ', greet(marketMessages(said.text, [], said.link ? { label: said.link.label, url: said.link.path } : null), at.first), withCopilot(at.base, next, env, { choices: kept(at) }), { privateReport: true }) };
        }
        case 'GUIDED': return telegram ? guidedStep(asked.asked) : linked({ text: agentCopy(language).account, choices: [], link: { label: agentCopy(language).openPage, url: '/app' } }, 'GUIDED_FLOW_NOT_HERE', NOTED.ACCOUNT);
        case 'ACCOUNT': return linked(accountReply(asked.asked, language), 'ACCOUNT_LINK', NOTED.ACCOUNT);
        case 'AUTOMATIONS': {
          if (asked.asked.op !== 'PROPOSE' && asked.asked.op !== 'DISMISS') return linked(onPage(savedAutomationsMessage(asked.asked, language)), 'AUTOMATIONS_LINK', savedAutomationsRecall(asked.asked));
          await input.catalogs?.(callNetworks(asked.asked));
          // The plan of this chat is its open proposal, with the steps kept before it: what a RECURRING_PLAN repeats, composed as its approval would be.
          // What this message asked for and FloFi did not prepare is not on it: the proposal from before is never repeated in its place.
          const plan = repeatsPlan(asked.asked) ? { plan: wrote === 'NOT_DONE' ? { ok: false as const, text: null, open: true as const } : { ...planHere([...at.base.steps ?? [], ...at.base.pending ? [at.base.pending] : []], language), ...wrote === 'DONE' ? { written: true as const } : {} } } : {};
          const checked = await corrected(await settled(() => engine(asked, result, plan), RULE_READS_PER_ASK));
          if ('again' in checked) return checked;
          const { reply, next } = checked.out;
          if (!reply.automationsDismissed) return conclude(reply, next, asked.kind, at);
          // No card closes here: the message with the link stays in the chat, so the answer names what was dropped and what that link still does, and the history says no more than FloFi knows.
          const { text: named, link, recall } = dismissedAutomations(reply.automationsDismissed, next.language === 'PT' ? 'PT' : 'EN'), last = next.transcript.at(-1)!;
          return conclude({ ...reply, text: named.split('\n').map(inertText).join('\n'), link }, { ...next, transcript: [...next.transcript.slice(0, -1), { ...last, text: recall }] }, asked.kind, at);
        }
      }
      const { reply, next } = engine(asked, result);
      // Asked for in this same message, the language is of everything that comes after it, and of what the model is asked again.
      if (reply.languageSet !== undefined) {
        const { languageAsked: _earlier, ...request } = sent; void _earlier;
        language = wordsLanguage = next.language; env = { ...env, replyLanguage: language }; sent = { ...request, replyLanguage: language, ...reply.languageSet ? { languageAsked: true as const } : {} };
      }
      return conclude(reply, next, asked.kind, at);
    };
    /** The change of the plan, or the model's own words. */
    const planStep = async (step: Exclude<AgentTurnStep, { kind: 'ASK' }>, result: Answered): Promise<Step | { readonly again: readonly TurnPart[] }> => {
      const given = step.kind === 'WORDS' ? step.result : result, kind = interpretedOf(given, step);
      // Steps that cannot be one proposal (`oneProposal`) are a list whose last one alone the engine sees: "cancel the first" would be about that one. They are named by their number, as STEPS shows them.
      if (at.base.steps?.length && (at.base.pending || !pending) && (kind === 'EDIT' || kind === 'REMOVE' && !given.typed?.all)) return linked(text(agentCopy(language).byNumber), 'STEPS_BY_NUMBER', NOTED.BY_NUMBER);
      if (given.intent !== null) await input.catalogs?.([...conversation.segment, raw].join('\n'), given.intent);
      const checked = await corrected(await settled(() => finishAgentTurn(turn, given, env, at.first ? undefined : at.convo), MARKET_READS_PER_TURN));
      if ('again' in checked) return checked;
      const { reply, next, lifecycle } = checked.out;
      // No chat is offered the steps of the web's journey. One that comes anyway shows the approval as it is, or says where it is done.
      if (lifecycle === 'STATUS') return { convo: next, decision: decision('STATUS', 'STATUS', greet([], at.first), withCopilot(at.base, next, env)) };
      return conclude(lifecycle && !reply.text.trim() ? { ...reply, text: agentCopy(next.language).journey } : reply, next, kind, at);
    };
    /** What of the message is not done, said in a message of its own. */
    const unfinished = (said: string): void => { const convo = exchange(at, NOTED.REST); done({ convo, decision: decision('REPLY', 'REST_NOT_DONE', [text(said)], withCopilot(at.base, convo, env)) }); };
    let spoke = false;
    const drawnPrices = new Set<string>();
    const perform = async (first: Answered): Promise<void> => {
      queue.push(...agentTurnSteps(first).map(step => ({ step, result: first })));
      while (queue.length) {
        const part = queue.shift()!, { step, result } = part, key = stepKey(part);
        doing = part;
        // What the model wrote is said first, once: beside a corrected call it is the same answer again. A backtest it made there is another one, and has its card.
        const again = step.kind === 'WORDS' && spoke;
        if (again && !step.result.backtest && (!step.result.prices || drawnPrices.has(step.result.prices.text))) continue;
        if (step.kind === 'WORDS') { spoke = true; if (step.result.prices) drawnPrices.add(step.result.prices.text); }
        const acted = parts.some(part => ACTS.has(part.action)), rest = () => { const convo = exchange(at, NOTED.REST); done({ convo, decision: decision('REPLY', 'ONE_AT_A_TIME', [text(agentCopy(language).one)], withCopilot({ ...at.base }, convo, env)) }); };
        // The plan the model read is not the one shown any more: the second change is asked for again, after the first.
        if (acted && (step.kind === 'PLAN' && result.intent !== null)) { rest(); continue; }
        const from = at, took = step.kind === 'ASK' ? await askStep(step.ask, result) : await planStep(again && step.kind === 'WORDS' ? { ...step, result: { ...step.result, text: '' } } : step, result);
        if ('again' in took) queue.splice(0, queue.length, ...took.again);
        else if (acted && ACTS.has(took.decision.action)) { at = from; rest(); }
        else {
          if (key) did.add(key);
          if (step.kind === 'PLAN' && result.intent !== null) wrote = took.decision.action === 'PROPOSE' ? 'DONE' : 'NOT_DONE';
          // What the message asked for and is not done has its own message after a proposal, whose picture shows none of its notes.
          const { notes } = took.decision, left = took.decision.action === 'PROPOSE' && notes.find(saysNotDone);
          done(step.kind === 'ASK' ? counted(took, step.ask.kind) : left ? { ...took, decision: { ...took.decision, notes: notes.filter(note => note !== left) } } : took);
          if (left) unfinished(left);
        }
      }
    };
    const answer = await ask(sent);
    if (!answer.ok) {
      const read = await readHere();
      if (read) return read.decision;
      const { reply, next } = finishAgentTurn(turn, answer, env);
      return (await conclude(reply, next, null)).decision;
    }
    await perform(answer);
    return together(parts);
  }
  // Only FloFi's own yield answers get this far without an interpreter, and they never ask one.
  if (!input.interpret) return decision('REPLY', 'NOT_UNDERSTOOD', greet([text(m.grammarOnly)]), greeted);
  let result: CopilotResultV2;
  try { result = await input.interpret(start.request, { aliases: start.turn.state.aliases ?? [], adapted: start.turn.state.adapted ?? [] }); }
  catch { result = { ok: false, code: 'COPILOT_UNAVAILABLE' }; }
  // The interpreter has nothing of the person's to answer from: what it files under market data, or declines, is FloFi's own report.
  const filed = result.ok ? result.intent as { readonly kind?: unknown; readonly topic?: unknown } | null : null;
  const own = telegram && (filed?.kind === 'UNSUPPORTED' || filed?.kind === 'QUESTION' && (filed.topic === 'MARKET_DATA' || filed.topic === 'OTHER')) ? portfolioIntent(raw, thread) ?? ownFundsIntent(raw) : null;
  if (own) return (await readPortfolio(own)).decision;
  if (result.ok) await input.catalogs?.([...conversation.segment, raw].join('\n'), result.intent);
  let finished = finishTurn(start.turn, result, env);
  // The interpreter is never asked again: the same answer is resolved with the read.
  while (await readLending(finished.reply.lendingRead)) finished = finishTurn(start.turn, result, env);
  return (await conclude(finished.reply, finished.next, result.ok ? String((result.intent as { kind?: unknown } | null)?.kind ?? '') || null : null)).decision;
}
/** The market reads one request for automations may take: a search for each token it names (`RULE_LIMITS.rules`). */
const RULE_READS_PER_ASK = 3;
/** The buttons of an open question kept while other answers come after it. */
const MAX_ASKED = 12;
/**
 * The parts of one agent turn as one decision: the messages in the order the model asked for them, around the one thing that is performed, and the state the last part left. It shows what the person holds
 * when any part does, so all of it leaves only under their grant.
 */
function together(parts: readonly TurnDecision[]): TurnDecision {
  const [only] = parts, last = parts.at(-1)!;
  if (parts.length === 1) return only!;
  const at = parts.findIndex(part => ACTS.has(part.action)), act = parts[at] ?? null, metrics = parts.flatMap(part => part.metrics ?? []), learning = parts.find(part => part.learning)?.learning;
  const before = joinedReplies((act ? parts.slice(0, at + 1) : parts).map(part => part.replies)), after = act ? joinedReplies(parts.slice(at + 1).map(part => part.replies)) : [];
  // A bare "yes" is about signing only while the link is the last thing sent.
  return { action: act?.action ?? 'REPLY', command: act?.command ?? null, aiInterpreted: act?.aiInterpreted ?? false, notes: act?.notes ?? [], ...act?.revises ? { revises: true as const } : {}, replies: before, state: { ...last.state, signing: act === last && last.state.signing === true },
    outcome: act?.outcome ?? parts.find(part => part.outcome !== 'COPILOT_ANSWER')?.outcome ?? last.outcome, ...after.length ? { after } : {}, ...parts.some(part => part.privateReport) ? { privateReport: true as const } : {},
    ...learning ? { learning } : {}, ...metrics.length ? { metrics: metrics[0]! } : {}, ...metrics.length > 1 ? { moreMetrics: metrics.slice(1) } : {}, parts: true };
}

/** The persisted state, or a fresh one when it is absent or unreadable (never a guess). */
export function parseState(json: string | null, language: ChannelLanguage): ChannelState {
  if (!json) return freshState(language);
  try {
    const s = JSON.parse(json) as Partial<ChannelState>;
    if (s.v !== 1 || (s.language !== 'EN' && s.language !== 'PT') || !Array.isArray(s.choices)) return freshState(language);
    // The buttons of an open question are answered by their id: a list that does not read as one is forgotten (the question itself stays, and is answered in words).
    return { ...freshState(s.language), ...s, choices: storedChoices(s.choices), ...s.asked === undefined ? {} : { asked: storedChoices(s.asked) } } as ChannelState;
  } catch { return freshState(language); }
}
