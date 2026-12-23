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
import { BUY_BITCOIN_RELATIVE_UNAVAILABLE, buyBitcoinTurn, type BuyBitcoinDraft, type BuyBitcoinOpen } from '../../domain/buy-bitcoin';
import { parseLocalCommand, type Command } from '../../domain/commands';
import { MAX_WORKFLOW_STEPS } from '../../engine/strategy-spec';
import { buildCopilotFacts } from '../../domain/copilot-answers';
import { COPILOT_AUTHORING_COMMANDS, copilotRejection } from '../../domain/copilot-authoring';
import { turnMetrics, type TurnMetrics } from '../../domain/intelligence/turn-metrics';
import { PORTFOLIO_RECALL, portfolioNotHereText } from '../../domain/portfolio-chat';
import { askedAloud, fittedTo, ownFundsIntent, portfolioGuard, portfolioIntent, portfolioIntentOf, portfolioSubjectOf, threadAfter, type PortfolioIntent, type PortfolioSubject } from '../../domain/portfolio-intent';
import { portfolioRequestLanguage } from '../../domain/portfolio-intelligence-chat';
import { automationHandoffPath, isAutomationHandoff } from '../../domain/automation-link';
import { inOwnWords, OWN_CLOCK_ZONE } from '../../domain/automation-zone';
import { automationText, conditionPendingOf } from '../../domain/condition-chat';
import { GUARDIAN_RECALL, guardianAnswer, guardianAskedHere, guardianThreadOf, readsGuardians, type GuardianThread } from '../../domain/guardian-channel';
import { guardianIntent, type GuardianIntent } from '../../domain/guardian-intent';
import { validateAutomationInput } from '../../domain/copilot-automation';
import { grantedReport, portfolioAnswer, shareBalance, type TelegramPortfolio } from './portfolio.ts';
import { yieldContextOf, YIELD_READS_PER_TURN, type YieldFacts, type YieldIntent, type YieldRead } from '../../domain/yield-chat';
import { awaitingAmount, awaitingSwapNetwork, bounded, resolveWalletShare, PRIVACY_PT, privacyUnavailable, requestsPrivacy, closeSegment, emptyConversation, failureText, finishAgentTurn, finishTurn, phraseAgentOutcome, recordProposal, shareAnswerIn, startTurn, type AgentTurnResult, type CopilotConversation, type CopilotEnvironment,
  aboutCondition, DRAFT_DISMISSED, yieldTurn, type CopilotLearning, type CopilotReply, type CopilotRequestV2, type CopilotResultV2, type MemoryAction } from '../../domain/copilot-conversation';
import { parseLexicon, type LexiconEntry } from '../../domain/copilot-lexicon';
import { COPILOT_AGENT_LIMITS, type CopilotAgentRequest, type CopilotAgentResult } from '../../domain/copilot-agent';
import { detectLanguage } from '../../domain/conversation-language';
import { cloakHandoffUrl, parseCloakIntent } from '../../domain/cloak-intent';
import { inertText, MARKET_READS_PER_TURN, type CopilotMarketFacts, type CopilotMarketRead } from '../../domain/market-intelligence-chat';
import { monitorNetworkNames } from '../../domain/market-monitoring-chat';
import { copilotNetworksMentioned, networkIdentity, networkOfCopilot, type CopilotNetworkId } from '../../domain/network-registry';
import { copilotNetworksFor } from '../../domain/authoring-capabilities';
import { solanaLendingExactNotes, type CopilotLendingFacts, type CopilotLendingRead } from '../../domain/solana-lending-copilot';
import { CONCEPT_IDS, CONCEPT_LEVELS, CONCEPT_PROTOCOLS } from '../../domain/intelligence/concepts';
import { editorReducer, initialEditor } from '../../domain/editor';
import type { Workflow } from '../../domain/initial-workflow';
import { describeProposal } from '../../domain/proposal';
import { composeStrategy, dappReviewContext } from '../../engine/strategy-engine';
import { bitcoinOriginChannelTurn } from './bitcoin-origin.ts';
import type { ChannelLanguage } from './config.ts';
import { channelCopy } from './copy.ts';
import { channelLearningCopy } from './learning-copy.ts';
import type { ChannelReply, InboundContent, ReplyChoice } from './types.ts';

/**
 * The untrusted interpreter: one bounded Copilot V2 request in, a structured result (or a closed failure code) out. BUILD-CHAT-LEARNING-001:
 * a turn passes this conversation's own `aliases` (a hint the service re-validates); the service passes the interpreter the rendered `glossary`
 * data for the request (`server/copilot-glossary.ts`). Both are optional: without them the request is exactly as before.
 */
export type ChannelInterpreter = ((request: CopilotRequestV2, options?: { readonly glossary?: string | null; readonly aliases?: readonly LexiconEntry[];
  /** BUILD-CHAT-LEARNING-002: this conversation's adapted meanings (a hint the service re-validates). */ readonly adapted?: readonly LexiconEntry[] }) =>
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
 * The model time one inbound message may take in all, its feedback rounds included. With the preview that follows a proposal it stays inside the
 * conversation lease and the webhook function; the dispatcher, a shorter function, passes a smaller one.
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
  /** BUILD-FLOFI-POSITION-GUARDIAN-001: the Guardians the last answer showed, by rule id and kind (never a name or a figure), bound to the same grant. It serves the next message only. */
  readonly guardians?: GuardianThread | null;
  readonly shareWallet?: import('../../platform/handoff-store.ts').WalletRef;
  readonly choosingWallet?: boolean;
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
  /** BTC-NATIVE-001: a Buy Bitcoin request waiting for one field (re-validated on every use; never an authorization). */
  readonly privateContext?: boolean;
  readonly buyBitcoin?: BuyBitcoinOpen | null;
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
  | 'ADD_STEP' | 'STEPS' | 'WORKFLOW';
export type TurnDecision = { readonly action: TurnAction; readonly command: Command | null; readonly aiInterpreted: boolean; readonly replies: readonly ChannelReply[];
  readonly notes: readonly string[]; readonly outcome: string; readonly state: ChannelState;
  /** BUILD-AUTOMATION-001: the one-time code of a SUBSCRIBE turn (`automations ABCD-EFGH-JKLM`), handed to the subscription hook. */
  readonly subscribeCode?: string;
  /** The reply shows what the person holds: it is sent, and sent again, only while the grant it was read under still stands (`service.ts`, `delivery.ts`). */ readonly privateReport?: true;
  /** The approval a status button names; absent: the conversation's most recent one. */ readonly statusOf?: string;
  /** BUILD-CHAT-LEARNING-001: a memory action the user confirmed (performed by the service on the sender's own identity), a MEMORY command,
   *  and the learned entries / content-free signals of the reply. */
  readonly memory?: MemoryAction; readonly memoryCommand?: 'SHOW' | 'OFF' | 'ON'; readonly learning?: CopilotReply['learning'];
  /** BUILD-FLOFI-INTELLIGENCE-001: the content-free record of a Copilot engine turn (`intelligence/turn-metrics.ts`). */ readonly metrics?: TurnMetrics };
export type TurnInput = { readonly content: TurnContent; readonly state: ChannelState; readonly optedOut: boolean; readonly interpret: TurnInterpreter | null;
  /**
   * BUILD-FLOFI-AGENTIC-INTELLIGENCE-001: the agent turn for this conversation (admitted and budgeted by the service, one allowance per model call).
   * With it, a message the engine does not answer itself goes to the agent instead of the interpreter. Absent: exactly as before.
   */
  /** Undefined: this deployment's Telegram reads no portfolio. Null: it does, and this account did not allow it. Otherwise the granted wallets and their reader. The three are never confused. */
  readonly portfolio?: TelegramPortfolio | null;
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
const STEP_COMMANDS: readonly (readonly ['ADD' | 'LIST' | 'REMOVE' | 'MOVE', RegExp, ChannelLanguage])[] = [
  ['ADD', /^(?:add step|add another step|add a step|next step|and then|then)$/, 'EN'], ['ADD', /^(?:adicionar (?:etapa|passo)|nova etapa|novo passo|pr[oó]xim[ao] (?:etapa|passo)|e depois|depois)$/, 'PT'],
  ['LIST', /^(?:steps|show steps|workflow)$/, 'EN'], ['LIST', /^(?:etapas|ver etapas|fluxo)$/, 'PT'],
  ['REMOVE', /^(?:remove|delete) step ([1-8])$/, 'EN'], ['REMOVE', /^(?:remover|apagar|tirar) (?:a )?etapa ([1-8])$/, 'PT'],
  ['MOVE', /^move step ([1-8]) to ([1-8])$/, 'EN'], ['MOVE', /^mover (?:a )?etapa ([1-8]) para (?:a )?([1-8])$/, 'PT'],
];
/** BUILD-FLOFI-UNIVERSAL-CHANNELS-001: the one-tap actions under an approval message → the exact local command words they stand for (no model). */
export const APPROVAL_ACTIONS: Readonly<Record<string, Readonly<Record<ChannelLanguage, string>>>> = Object.freeze({
  'act:status': { EN: 'status', PT: 'estado' }, 'act:add': { EN: 'add step', PT: 'adicionar etapa' }, 'act:steps': { EN: 'steps', PT: 'etapas' },
  'act:cancel': { EN: 'cancel', PT: 'cancelar' } });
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
const PORTUGUESE = /\b(?:coloca|quero|faz|fazer|empresta|emprestar|troca|trocar|muda|mudar|na|no|para|com|de|da|do|em|sim|não|nao)\b/i;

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
function decodeCopilot(raw: unknown, env: CopilotEnvironment): CopilotConversation {
  const c = raw as Partial<CopilotConversation> | null;
  if (!c || !Array.isArray(c.transcript) || !Array.isArray(c.segment) || !Array.isArray(c.referents) || typeof c.clarifications !== 'number') return emptyConversation();
  const conversation = structuredClone(c) as unknown as CopilotConversation;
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
  const automation = conversation.automation as { input?: unknown; created?: unknown } | null | undefined;
  // The stored input is FloFi's own sealed proposal; the engine validates it again before re-proposing it.
  const input = automation?.input as { version?: unknown; kind?: unknown } | null | undefined;
  if (automation && (typeof automation.created !== 'boolean' || (input !== null && (typeof input !== 'object' || input?.version !== 1
    || !['SCHEDULED_DCA', 'PRICE_TRIGGER', 'DAILY_WATCH'].includes(String(input?.kind))
    // C04: a condition is changed part by part from the next message, so one this version cannot read is forgotten.
    || input.kind === 'PRICE_TRIGGER' && !validateAutomationInput(input, Date.now()).ok))))
    (conversation as { automation?: unknown }).automation = null;
  if (conversation.conditionAsk) (conversation as { conditionAsk?: unknown }).conditionAsk = conditionPendingOf(conversation.conditionAsk);
  const snapshot = (conversation as unknown as { draft: { snapshot?: Record<string, unknown> } | null }).draft?.snapshot;
  if (snapshot) {
    snapshot.workflow = snapshot.workflow === BASE_MARK ? env.workflow : { stale: true };
    snapshot.pending = snapshot.pending === null ? null : snapshot.pending === PENDING_MARK && env.pending ? env.pending : { stale: true };
  }
  return conversation;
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
/** The state with the conversation encoded and bounded: past the size bound the transcript restarts, never the pending proposal. */
function withCopilot(state: ChannelState, conversation: CopilotConversation, env: CopilotEnvironment, patch: Partial<ChannelState> = {}): ChannelState {
  const next: ChannelState = { ...state, ...patch, copilot: encodeCopilot(conversation, env), language: conversation.language };
  const fits = (candidate: ChannelState) => Buffer.byteLength(JSON.stringify(candidate), 'utf8') <= MAX_STATE_BYTES;
  if (fits(next)) return next;
  // BUILD-FLOFI-AGENTIC-INTELLIGENCE-001: an agent conversation keeps longer replies; past the bound its oldest half goes first (the open request, the
  // question and the latest exchange stay), and only a state that still does not fit restarts.
  for (let kept = env.agent ? Math.floor(conversation.transcript.length / 2) : 0; kept >= 2; kept = Math.floor(kept / 2)) {
    const shorter: ChannelState = { ...next, copilot: encodeCopilot({ ...conversation, transcript: conversation.transcript.slice(-kept) }, env) };
    if (fits(shorter)) return shorter;
  }
  return { ...next, copilot: null, choices: [] };
}
/** An approval link sent again is what the next "yes" is about: FloFi's earlier question about a token no longer takes it. */
const withoutTokenQuestion = (copilot: unknown): unknown => copilot && typeof copilot === 'object' && 'marketMonitor' in copilot ? { ...copilot, marketMonitor: null } : copilot;
/** The most answers FloFi offers at once: Telegram shows them all as buttons (five networks fit); other channels keep four. */
const MAX_CHOICES = { TELEGRAM: 6, WHATSAPP: 4 } as const;
const choicesOf = (options: readonly string[], surface: 'TELEGRAM' | 'WHATSAPP'): ReplyChoice[] =>
  options.slice(0, MAX_CHOICES[surface]).map((label, i) => ({ id: `c${i + 1}`, label }));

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

/** One turn. `interpret` is called at most once, only when the engine asks for the model, and never for a local or exact command. */
export async function decideTurn(input: TurnInput): Promise<TurnDecision> {
  const { content, optedOut } = input;
  let state = input.state;
  const decision = (action: TurnAction, outcome: string, replies: readonly ChannelReply[], next: ChannelState = state, extra: Partial<TurnDecision> = {}): TurnDecision =>
    ({ action, command: null, aiInterpreted: false, notes: [], replies, outcome, state: next, ...extra });
  if (content.kind === 'SECRET') return decision('REPLY', 'SECRET_REFUSED', [text(channelCopy(content.language).secret)], { ...state, choices: [] });
  // The user stopped the conversation on the provider's side (e.g. blocked the bot): honoured as STOP, and nothing is sent back.
  if (content.kind === 'PROVIDER_OPT_OUT') return optedOut ? decision('IGNORE', 'IGNORED_OPTED_OUT', []) : decision('OPT_OUT', 'OPTED_OUT_BY_PROVIDER', [], freshState(state.language));
  if (content.kind === 'UNSUPPORTED') return optedOut ? decision('IGNORE', 'IGNORED_OPTED_OUT', []) : decision('REPLY', 'UNSUPPORTED_MESSAGE', [text(channelCopy(state.language).unsupported)]);
  // BUILD-FLOFI-UNIVERSAL-CHANNELS-001: a one-tap action under an approval message is exactly its typed command in the conversation's language.
  const action = content.kind === 'CHOICE' && Object.hasOwn(APPROVAL_ACTIONS, content.id) ? APPROVAL_ACTIONS[content.id]![state.language] : null;
  // A tapped choice or a bare number answers FloFi's own last question with the label FloFi offered.
  const startTap = content.kind === 'CHOICE' ? START_ACTION.exec(content.id) : null;
  // One of /start's own buttons is an explicit request for something else: it leaves a private (Cloak) context, as "exit" does.
  if (startTap) state = { ...state, language: startTap[2] === 'pt' ? 'PT' : 'EN', privateContext: false };
  let raw = action ?? (startTap?.[1] === 'trending' ? TRENDING[state.language] : content.kind === 'CHOICE' ? state.choices.find(c => c.id === content.id)?.label ?? content.label : content.text);
  const numbered = /^\s*([1-9])\s*$/.exec(raw);
  if (numbered && state.choices[Number(numbered[1]) - 1]) raw = state.choices[Number(numbered[1]) - 1]!.label;
  const normalized = words(raw), local = COMMANDS.find(([, pattern]) => pattern.test(normalized));
  // BUILD-CHAT-LEARNING-002: where nothing can be stored (session-only adaptation), MEMORY words are ordinary text.
  const storable = !!input.learning && input.learning.memory !== 'SESSION';
  const memoryCommand = storable && !local ? MEMORY_COMMANDS.find(([, pattern]) => pattern.test(normalized)) : undefined;
  const stepCommand = !local ? STEP_COMMANDS.find(([, pattern]) => pattern.test(normalized)) : undefined;
  // The provider's own command (/start, /new, /help) is the same English word in every language: it never changes the conversation's. Nor does
  // FloFi's connection link (P11), whose word is FloFi's own.
  const connecting = content.kind === 'TEXT' && content.telegramStart === true;
  const slash = connecting || content.kind === 'TEXT' && content.command === true;
  if (local?.[2] && !slash) state = { ...state, language: local[2] };
  if (stepCommand && !slash) state = { ...state, language: stepCommand[2] };
  if (memoryCommand && !slash) state = { ...state, language: memoryCommand[2] };
  // Telegram introduces FloFi once, on /start: any other message is answered with its answer. Channels without that command greet the first exchange.
  const telegram = (input.surface ?? 'TELEGRAM') === 'TELEGRAM', introduced = telegram || state.greeted;
  const m = channelCopy(state.language), greet = (replies: ChannelReply[]) => introduced ? replies : [text(m.firstContact(input.support, input.privacy)), ...replies];
  // BUILD-FLOFI-PRODUCT-FIX-004 (P01): a one-time code the person sends — through Telegram's Start payload, the typed command or the code alone — is
  // their explicit request to reconnect, so it reaches the subscription path even after STOP (only a code FloFi issued and nobody used links).
  // Anything else from an opted-out chat stays ignored, as before.
  const startingSubscription = content.kind === 'TEXT' && local?.[0] === 'SUBSCRIBE';
  // BUILD-FLOFI-WALLET-PARITY-MASTER-002 (P11): the connection link arrived without a code FloFi can read. The person asked to connect, so they are told
  // how, also after STOP (which stays in force); the welcome alone said nothing about it.
  if (connecting && !startingSubscription) return decision('REPLY', 'START_LINK_UNREADABLE', [text(m.subscribeFailed)], { ...state, greeted: true });
  if (optedOut && !startingSubscription) return local?.[0] === 'OPT_IN' ? decision('OPT_IN', 'OPTED_IN', [text(m.optedIn), telegram ? startReply(state.language, input.support) : text(m.help(input.support, input.privacy))], { ...freshState(state.language), greeted: true })
    : decision('IGNORE', 'IGNORED_OPTED_OUT', []);
  // BTC-NATIVE-001 (security review): an open Buy Bitcoin question lives for exactly one turn; any other turn (CANCEL, a new request…) drops it.
  const greeted = { ...state, greeted: true, choices: [], buyBitcoin: null, portfolio: null, guardians: null };
  if (startTap && startTap[1] !== 'trending') {
    // FloFi's own question, kept in the conversation so the answer is read as the answer to it.
    const env = environment(state.pending, input.learning ?? null, input.surface ?? 'TELEGRAM', null, Boolean(input.agent && input.interpret));
    const label = startTap[1] === 'swap' ? m.startActions.swap : m.startActions.alert, question = startTap[1] === 'swap' ? m.startSwap : m.startAlert;
    return decision('REPLY', startTap[1] === 'swap' ? 'START_SWAP' : 'START_ALERT', [text(question)],
      { ...withCopilot(greeted, { ...recordExchange(closeSegment(decodeCopilot(state.copilot, env)), label, question), language: state.language }, env) });
  }
  // STATUS is read-only: FloFi's open question keeps its choices, except a Buy Bitcoin question's (it lives one turn).
  const keptChoices = state.choices.filter(choice => !choice.id.startsWith('btc-'));
  const statusOf = content.kind === 'CHOICE' ? STATUS_ACTION.exec(content.id)?.[1] : undefined;
  if (statusOf) return decision('STATUS', 'STATUS', [], { ...greeted, choices: keptChoices }, { statusOf });
  if (state.privateContext && /^(exit|sair)$/i.test(raw.trim())) return decision('REPLY','PRIVACY_EXIT',
    [text(state.language === 'PT' ? 'Contexto privado encerrado.' : 'Private context closed.')], { ...greeted, privateContext: false });
  if (!local && (requestsPrivacy(raw) || state.privateContext)) {
    // Only clearly Portuguese wording changes the language. The Copilot conversation is kept, as on the other refusal paths.
    const language = detectLanguage(raw) ?? (PRIVACY_PT.test(raw) ? 'PT' : state.language);
    // A chat channel never holds keys or authority: a supported request gets a link to its Cloak card in FloFi, where the owner unlocks,
    // reviews and authorizes in their own wallet. Only the operation kind travels in the fragment.
    const seed = input.cloakHandoff ? /\bworkflow\b/i.test(raw) ? { kind: 'workflow' as const }
      : /\b(?:cancel|cancelar)\b/i.test(raw) ? { kind: 'cancel' as const }
      : /\b(?:schedule|agendar|automation|automação)\b/i.test(raw) ? { kind: 'schedule' as const }
      : /\b(?:status|pending|pendente)\b/i.test(raw) ? { kind: 'status' as const }
      : parseCloakIntent(raw) ?? (state.privateContext ? { kind: 'balance' as const } : null) : null;
    if (seed) return decision('REPLY', 'PRIVACY_HANDOFF', greet([{ text: language === 'PT'
      ? 'Operações privadas com Cloak são revisadas e autorizadas no FloFi, com a sua carteira. Nada foi executado aqui. Digite “sair” para encerrar o contexto privado.'
      : 'Private operations with Cloak are reviewed and authorized in FloFi, with your wallet. Nothing was executed here. Type “exit” to leave private context.',
    choices: [], link: { label: language === 'PT' ? 'Abrir no FloFi' : 'Open in FloFi', url: cloakHandoffUrl('', seed) } }]), { ...greeted, language, privateContext: true });
    return decision('REPLY', 'PRIVACY_UNAVAILABLE', greet([text(privacyUnavailable(language) + (language === 'PT' ? ' Digite “sair” para encerrar o contexto privado.' : ' Type “exit” to leave private context.'))]), { ...greeted, language, privateContext: true });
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
    if (kind === 'CANCEL') return decision('CANCEL', 'CANCELLED', greet([]), { ...freshState(state.language), greeted: true, privateContext: false, lastApprovalId: state.lastApprovalId, steps: [] });
    if (kind === 'SUBSCRIBE') return decision('SUBSCRIBE', 'SUBSCRIBE', greet([]), greeted, { subscribeCode: local[1].exec(normalized)![1]!.toUpperCase() });
    // BUILD-FLOFI-UNIVERSAL-CHANNELS-001: STATUS is read-only, so FloFi's open question keeps its choices (a later tap still answers it).
    // BTC-NATIVE-001: except a Buy Bitcoin question's choices — that question lives one turn, so its buttons go with it.
    return decision(kind, kind === 'STATUS' ? 'STATUS' : 'LINK', greet([]), kind === 'STATUS' ? { ...greeted, choices: keptChoices } : { ...greeted, copilot: withoutTokenQuestion(greeted.copilot) });
  }
  if (memoryCommand) return decision('MEMORY', `MEMORY_${memoryCommand[0]}`, greet([]), greeted, { memoryCommand: memoryCommand[0] });
  if (stepCommand) {
    const [kind, pattern] = stepCommand, match = pattern.exec(normalized)!, all = [...state.steps ?? [], ...state.pending ? [state.pending] : []];
    if (kind === 'LIST') return decision('STEPS', 'STEPS', greet([]), { ...greeted, choices: keptChoices });
    if (kind === 'ADD') {
      if (!state.pending) return decision('REPLY', 'STEP_NOTHING_PENDING', greet([text(m.noPending)]), greeted);
      if (all.length >= MAX_WORKFLOW_STEPS) return decision('REPLY', 'STEPS_FULL', greet([text(m.stepsFull(MAX_WORKFLOW_STEPS))]), greeted);
      // The kept step leaves the Copilot's view: the next message authors a NEW step (a correction can no longer reach the kept one).
      return decision('ADD_STEP', 'STEP_ADDED', greet([]), { ...greeted, steps: all, pending: null, copilot: null });
    }
    const from = Number(match[1]) - 1, to = Number(match[2] ?? match[1]) - 1;
    if (from >= all.length || to >= all.length) return decision('REPLY', 'STEP_UNKNOWN', greet([text(m.stepUnknown(all.length))]), greeted);
    const next = [...all];
    if (kind === 'REMOVE') next.splice(from, 1);
    else next.splice(to, 0, ...next.splice(from, 1));
    return decision('WORKFLOW', kind === 'REMOVE' ? 'STEP_REMOVED' : 'STEP_MOVED', greet([]), { ...greeted, steps: next.slice(0, -1), pending: next.at(-1) ?? null, copilot: null },
      { command: next.at(-1) ?? null });
  }
  const learning = input.learning ?? null, surface = input.surface ?? 'TELEGRAM';
  let lending: TurnLending | null = input.lending ? {} : null;
  const pending = state.pending;
  const agentic = Boolean(input.agent && input.interpret);
  const portfolio = surface === 'TELEGRAM' ? input.portfolio : null;
  const market = surface === 'TELEGRAM' ? input.market : null, yields = surface === 'TELEGRAM' ? input.yields ?? null : null;
  const turnEnvironment = (): CopilotEnvironment => ({ ...environment(pending, learning, surface, lending, agentic), ...market ? { marketReads: true } : {}, ...portfolio ? { telegramPortfolio: true } : {}, ...yields ? { accountKey: portfolio?.tag ?? null } : {} });
  let env = turnEnvironment();
  const conversation = decodeCopilot(state.copilot, env);
  // "Is this the one? Answer yes": the one token FloFi listed for an alert or a recurring purchase. The yes only names it; it authorizes nothing.
  const openQuestion = conversation.draft !== null || state.choices.length > 0 || (/^(?:yes|sim)$/.test(normalized) && conversation.marketMonitor?.choice?.candidates.length === 1);
  if (!openQuestion && AUTHORIZATION.test(normalized)) return decision('REPLY', 'AUTHORIZATION_REFUSED', greet([text(m.authority)]), greeted);
  const language = detectLanguage(raw) ?? portfolioRequestLanguage(raw) ?? state.language;
  const subject = portfolio ? portfolioSubjectOf(state.portfolio) : null, thread = subject && subject.key === portfolio?.tag ? subject.thread : null;
  // BUILD-FLOFI-DEFI-INTELLIGENCE-001 (A07): the person's own funds, by the same reading and the same figures as the web chat, from the wallets of the grant and no other.
  const withoutPortfolio = () => {
    if (portfolio === undefined) return decision('REPLY', 'PORTFOLIO_NOT_HERE', greet([{ text: portfolioNotHereText(language), choices: [], link: { label: language === 'PT' ? 'Painel' : 'Dashboard', url: '/app/dashboard' } }]), { ...greeted, language, choices: keptChoices });
    if (!portfolio) return decision('REPLY', 'PORTFOLIO_CONSENT_REQUIRED', greet([text(language === 'PT'
      ? 'Em Minha conta → Notificações, conecte o Telegram e permita a consulta ao portfólio da sua conta FloFi.'
      : 'In My account → Notifications, connect Telegram and allow read-only access to your FloFi account portfolio.')]), greeted);
    return null;
  };
  const readPortfolio = async (request: PortfolioIntent) => {
    if (!portfolio) return withoutPortfolio()!;
    const report = await portfolioAnswer(portfolio, request, language);
    // The conversation remembers that a report was sent, never what was in it: nothing the person holds is in the state a model's request is built from.
    const kept = withCopilot(greeted, { ...recordExchange(conversation, raw, PORTFOLIO_RECALL.SHOWN), language, yields: null }, env, { choices: keptChoices, portfolio: { thread: threadAfter(request, thread), key: portfolio.tag } });
    return decision('REPLY', 'PORTFOLIO_READ', greet(marketMessages(report, [], null)), kept, { privateReport: true });
  };
  /**
   * B03, B04: where funds can earn, by the web chat's own turn (`yieldTurn`): the public markets, or what the person's own assets could earn, for which their grant is asked first and whose
   * answer leaves only while it stands. An answer is sent at once, with or without a model; a deposit in a listed market goes on as the ordinary proposal below. Null: the message is about something else.
   */
  const readYields = async (asked?: YieldIntent): Promise<TurnDecision | ReturnType<typeof startTurn> | null> => {
    if (!yields) return null;
    let own: Pick<CopilotEnvironment, 'yieldFacts' | 'portfolioReport'> = {}, held = false;
    const turn = () => yieldTurn(conversation, raw, { ...env, yieldReads: true, portfolioReads: true, ...own }, language, asked);
    let start = turn();
    for (let reads = 0; start?.kind === 'LOCAL' && (start.reply.yieldRead || start.reply.portfolioRead) && reads < YIELD_READS_PER_TURN; reads++) {
      const { yieldRead, portfolioRead } = start.reply;
      if (portfolioRead && !portfolio) return withoutPortfolio();
      held ||= portfolioRead === true;
      const [yieldFacts, portfolioReport] = await Promise.all([yieldRead ? yields(yieldRead, own.yieldFacts) : null, portfolioRead && portfolio ? grantedReport(portfolio, asked?.kind === 'HOLDINGS' ? asked.scope.networks : undefined) : null]);
      own = { ...own, ...yieldFacts ? { yieldFacts } : {}, ...portfolioReport ? { portfolioReport } : {} };
      start = turn();
    }
    if (start?.kind !== 'LOCAL' || start.reply.kind !== 'ANSWER' || start.reply.options.length) return start;
    // What follows from their own comparison ("compare them") shows the markets of what they hold, so it leaves only while the grant stands too.
    held ||= start.reply.yields?.key !== undefined;
    // A numbered list is what a number means now: an older question's choices no longer take it, unless that question is still open.
    const kept = withCopilot(greeted, start.next, env, { choices: asking ? keptChoices : [] });
    return decision('REPLY', held ? 'PORTFOLIO_YIELD_READ' : 'YIELD_READ', greet(marketMessages(start.reply.text, [], null)), kept, held ? { privateReport: true } : {});
  };
  // Before any other reading, as on the web: a condition, an order, somewhere to earn or another person's wallet is not one of these questions. While FloFi waits for an answer of its own
  // ("which balance should I use?"), only a question asked in so many words is.
  const asking = conversation.draft !== null || Boolean(conversation.batchQuestion) || state.choosingWallet === true || Boolean(state.buyBitcoin) || state.choices.length > 0, amountAsked = awaitingAmount(conversation);
  /**
   * BUILD-FLOFI-POSITION-GUARDIAN-001 (P12): the person's Guardians, by the web chat's own reading, before a condition or the portfolio takes the same words, and with or without a model. What they
   * have is read under their grant; a new one or a change is a link to FloFi, and nothing is changed from here.
   */
  const lastGuardians = portfolio ? guardianThreadOf(state.guardians) : null, guards = lastGuardians && lastGuardians.key === portfolio?.tag ? lastGuardians : null;
  const answerGuardians = async (asked: GuardianIntent, words = raw): Promise<TurnDecision> => {
    if (portfolio === null && readsGuardians(asked)) return withoutPortfolio()!;
    const { outcome, messages, held, thread: shown } = await guardianAnswer(words, asked, portfolio?.guardians ?? null, guards, language, (input.now ?? Date.now)());
    const kept = withCopilot(greeted, { ...recordExchange(conversation, raw, GUARDIAN_RECALL), language, yields: null }, env, { choices: asking ? keptChoices : [], ...shown && portfolio ? { guardians: { ...shown, key: portfolio.tag } } : {} });
    return decision('REPLY', outcome, greet(messages.flatMap(({ text: body, link }) => marketMessages(body, [], link && { label: link.label, url: link.path }))), kept, held ? { privateReport: true } : {});
  };
  const guardian = surface === 'TELEGRAM' ? guardianIntent(raw, { language, ...guards ? { last: guards } : {} }) : null;
  // A question of FloFi's own is still open: only a request that names its Guardians is not the answer to it.
  if (guardian && !(asking && guardian.followUp)) return answerGuardians(guardian);
  // C04: "notify me when my health factor falls below 1.5" and "remove the APY part" are about a condition: neither is a question about the wallet or the markets.
  const conditional = (!asking || conversation.conditionAsk) && aboutCondition(conversation, raw, env, language);
  const yielded = !conditional && (!asking || askedAloud(raw)) ? await readYields() : null;
  if (yielded && 'action' in yielded) return yielded;
  // Without a model nobody reads the answer to a question about the deposit, so the whole sentence is asked for at once.
  if (yielded?.kind === 'LOCAL' && yielded.reply.kind === 'CLARIFICATION' && !input.interpret) return decision('REPLY', 'YIELD_DEPOSIT_INCOMPLETE', greet([text(m.grammarOnly)]), { ...greeted, language });
  const request = !yielded && !conditional && surface === 'TELEGRAM' && input.portfolio !== undefined && (!asking || askedAloud(raw)) && !(amountAsked && shareAnswerIn(raw, amountAsked.asset)) ? portfolioIntent(raw, thread) : null;
  if (request) return readPortfolio(request);
  // Catalog-network symbols resolve only in validated catalogs, registered for the networks this request names (where the deployment enables them).
  // A follow-up may omit the network, and another instance may receive it. Load only registry names, never provider labels.
  const previous = market && conversation.market;
  const networks = previous ? new Set([...previous.list, ...previous.focus].map(token => token.chain && networkIdentity(token.chain)?.name).filter(Boolean)) : [];
  await input.catalogs?.([...conversation.segment, raw, ...networks].join('\n'));
  // BTC-NATIVE-001: Buy Bitcoin, read deterministically and asked one field at a time (the web chat's same journey, domain/buy-bitcoin.ts), then the
  // exact universal bridge command to Bitcoin. "My wallet" never becomes a Bitcoin address; nothing reaches a model.
  const bitcoinLanguage = PORTUGUESE.test(raw) ? 'PT' : state.language;
  // BUILD-BITCOIN-CROSSCHAIN-004-COMPLETION (P04): a Bitcoin-origin conversion ("convert 0.01 BTC to USDC on Base", "converta 0,01 BTC em SOL na Solana"),
  // read deterministically (never by a model), proposed as the canonical Bitcoin-origin bridge. An exact amount only; the deposit is signed only in the
  // owner's own UniSat wallet in FloFi, after its Review.
  const origin = bitcoinOriginChannelTurn(raw);
  if (origin?.kind === 'REFUSED') return decision('REPLY', origin.code, greet([text(origin.text[bitcoinLanguage])]), greeted);
  if (origin?.kind === 'READY') {
    const composed = composeStrategy(origin.spec);
    if (!composed.ok) return decision('REPLY', composed.code, greet([text(copilotRejection(composed.code, bitcoinLanguage).message)]), greeted);
    const command = composed.command;
    const proposed = { ...withCopilot(greeted, recordProposal(closeSegment(conversation), environment(command, learning), command), environment(command, learning), { pending: command }),
      language: bitcoinLanguage };
    return decision('PROPOSE', 'PROPOSED_EXACT', greet([]), proposed, { command, notes: [...origin.notes[bitcoinLanguage]] });
  }
  // A channel link must bind one exact amount and recipient. Never infer them from an unanchored chat-card prefill.
  const send = bitcoinSendChatTurn(raw);
  if (send?.kind === 'REFUSED') return decision('REPLY', send.code, greet([text(send.text[bitcoinLanguage])]), greeted);
  if (send?.kind === 'CARD' && send.card.intent === 'SEND') {
    const { amount, recipient } = send.card;
    const exact = /^(?:send|transfer|pay|envie|enviar|mande|transfira|pague)\s+(?:\d+(?:[.,]\d{1,8})?\s*(?:btc|bitcoins?)|\d+(?:[.,]\d{3})*\s*(?:sats?|satoshis?))(?: (?:on|na) Bitcoin)? (?:to|para) [a-z0-9]+(?: (?:on|na) Bitcoin)?[.]?$/i;
    if (!exact.test(raw.trim()) || amount?.kind !== 'SATS' || !recipient)
      return decision('REPLY', 'BITCOIN_TRANSFER_EXACT_REQUIRED', greet([text(bitcoinLanguage === 'PT'
        ? 'Informe um valor exato e um endereço Bitcoin Mainnet. Exemplo: envie 0,001 BTC para <endereço>.'
        : 'Enter an exact amount and one Bitcoin Mainnet address. Example: send 0.001 BTC to <address>.')]), greeted);
    const command = parseLocalCommand(`send ${formatBtc(amount.sats)} BTC on Bitcoin to ${recipient}`, BASE, CONTEXT, null);
    const next = withCopilot(greeted, recordProposal(closeSegment(conversation), environment(command, learning), command), environment(command, learning), { pending: command });
    return decision('PROPOSE', 'PROPOSED_EXACT', greet([]), { ...next, language: bitcoinLanguage }, { command });
  }
  const exactCommand = (() => { try { parseLocalCommand(raw, BASE, CONTEXT, null); return true; } catch { return false; } })();
  const stored = state.buyBitcoin && isBuyBitcoinDraft(state.buyBitcoin.draft) && ['asset', 'source', 'amount', 'recipient'].includes(state.buyBitcoin.field)
    && Number.isSafeInteger(state.buyBitcoin.openedAt) ? state.buyBitcoin : null;
  const bitcoin = buyBitcoinTurn(raw, stored, input.now?.() ?? Date.now(), { exactCommand });
  // The journey keeps the language it was shown in (an answer such as "2", "Base" or an address names none), and the open question never pushes the
  // stored state past its bound (the Copilot conversation, rebuilt from the next message anyway, is dropped first).
  const inJourney = { ...greeted, language: bitcoinLanguage };
  const bounded = (next: ChannelState): ChannelState => Buffer.byteLength(JSON.stringify(next), 'utf8') <= MAX_STATE_BYTES ? next : { ...next, copilot: null };
  if (bitcoin.kind === 'CANCELLED') return decision('REPLY', 'BUY_BITCOIN_CANCELLED', greet([text(bitcoin.text[bitcoinLanguage])]), inJourney);
  if (bitcoin.kind === 'REFUSED') return decision('REPLY', bitcoin.code, greet([text(bitcoin.text[bitcoinLanguage])]),
    bounded({ ...inJourney, buyBitcoin: bitcoin.open, ...bitcoin.open ? { choices: state.choices } : {} }));
  if (bitcoin.kind === 'ASK') {
    const choices = bitcoin.options.slice(0, 8).map((label, at) => ({ id: `btc-${at + 1}`, label }));
    // No wallet is connected in a chat: a share of the balance ("25%", "half") cannot be resolved here, so the question says so.
    const relative = bitcoin.open.field === 'amount' && bitcoin.open.draft.amount?.kind === 'RELATIVE' ? `${BUY_BITCOIN_RELATIVE_UNAVAILABLE[bitcoinLanguage]}\n` : '';
    return decision('REPLY', `BUY_BITCOIN_ASK_${bitcoin.open.field.toUpperCase()}`, greet([{ text: relative + bitcoin.text[bitcoinLanguage], choices, link: null }]),
      bounded({ ...inJourney, choices, buyBitcoin: bitcoin.open }));
  }
  if (bitcoin.kind === 'READY') {
    let command: Command;
    try { command = parseLocalCommand(bitcoin.sentence, BASE, CONTEXT, null); }
    catch (cause) {
      const code = cause instanceof Error ? cause.message : 'UNIVERSAL_BRIDGE_INPUT_INVALID';
      return decision('REPLY', code, greet([text(copilotRejection(code, bitcoinLanguage).message)]), greeted);
    }
    const proposed = { ...withCopilot(greeted, recordProposal(closeSegment(conversation), environment(command, learning), command), environment(command, learning), { pending: command }),
      language: bitcoinLanguage };
    return decision('PROPOSE', 'PROPOSED_EXACT', greet([]), proposed, { command, notes: [...bitcoin.notes[bitcoinLanguage]] });
  }
  // The exact grammar first: exactly what a user could type in FloFi's chat, with no default beneficiary.
  try {
    const command = parseLocalCommand(raw, BASE, CONTEXT, null);
    if (AUTHORING.has(command.type)) {
      const next = withCopilot(greeted, recordProposal(closeSegment(conversation), environment(command, learning), command), environment(command, learning), { pending: command });
      // BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: an exact Kamino Lend / Jupiter Lend proposal carries the same real-funds notice as the Copilot's.
      const notes = solanaLendingExactNotes(command, PORTUGUESE.test(raw) ? 'PT' : state.language);
      return decision('PROPOSE', 'PROPOSED_EXACT', greet([]), next, { command, ...notes.length ? { notes } : {} });
    }
  } catch (cause) {
    // Chat review C2: a `pay` request FloFi read and refused (a recipient that is not an explicit address or appears twice, two assets, an invalid
    // amount, a network or asset Batch Payment does not pay) says why, as in FloFi's own chat. It never reaches the interpreter, which could author
    // separate, non-atomic transfers, and nothing is proposed or kept.
    // BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: a Kamino Lend / Jupiter Lend sentence the grammar read and refused (Earn as collateral, a bound without
    // "all", an asset the protocol does not take) says why the same way. "Name the market" is left to the conversation, which asks with each market.
    const code = cause instanceof Error ? cause.message : '';
    if (/^BATCH_PAYMENT_[A-Z_]+$/.test(code) || /^SOLANA_LENDING_[A-Z_]+$/.test(code) && code !== 'SOLANA_LENDING_MARKET_REQUIRED')
      return decision('REPLY', code, greet([text(copilotRejection(code, PORTUGUESE.test(raw) ? 'PT' : state.language).message)]), greeted);
    /* otherwise not an exact authoring command: the interpreter decides */
  }
  if (!input.interpret && !yielded && !conditional) {
    // No model reads what the strict reading left: the looser one is the best answer there is, and the grammar's own message otherwise.
    const own = surface === 'TELEGRAM' && input.portfolio !== undefined && !asking ? ownFundsIntent(raw) : null;
    return own ? readPortfolio(own) : decision('REPLY', 'NOT_UNDERSTOOD', greet([text(m.grammarOnly)]), greeted);
  }
  // An agent turn's reply may be the model's own words, with no intent to correct the hint, so FloFi's own copy follows the language detected in the
  // message (the web chat's detector), never the keyword hint alone ("do" and "no" are English words too).
  const languageHint = agentic ? detectLanguage(raw) ?? state.language : PORTUGUESE.test(raw) ? 'PT' : state.language;
  const before = conversation.language === languageHint ? conversation : { ...conversation, language: languageHint };
  // As the web chat: when FloFi needs a lending read for its answer, the read is made (read-only, this turn only) and the same message is answered again.
  // One message makes at most LENDING_READS_PER_TURN reads in all (its local answer and its interpreted one share the bound).
  let lendingReads = 0;
  const readLending = async (request: CopilotLendingRead | undefined): Promise<boolean> => {
    if (!request || !lending || !input.lending || lendingReads >= LENDING_READS_PER_TURN) return false;
    lendingReads += 1;
    lending = { facts: await input.lending.read(request, lending.facts) };
    env = turnEnvironment();
    return true;
  };
  const choice = portfolio && state.choosingWallet && awaitingAmount(conversation)?.relative
    ? /^(?:wallet|carteira)\s+([1-9]\d*)$/i.exec(raw.trim()) : null;
  let start: ReturnType<typeof startTurn> = choice ? { kind: 'LOCAL', next: conversation,
    reply: { kind: 'CLARIFICATION', text: awaitingAmount(conversation)!.question, options: [], notes: [] } } : yielded ?? startTurn(before, raw, env);
  while (start.kind === 'LOCAL' && await readLending(start.reply.lendingRead)) start = startTurn(before, raw, env);
  // The same bounded reads as the web chat (a token named by its symbol is searched, then its exact token is read). Even a failed read is final.
  let marketFacts: CopilotMarketFacts | undefined;
  for (let reads = 0; start.kind === 'LOCAL' && start.reply.marketRead && market && reads < MARKET_READS_PER_TURN; reads++) {
    const read = start.reply.marketRead, previous: CopilotMarketFacts = marketFacts ?? {};
    marketFacts = read.kind === 'PORTFOLIO' ? previous : await market(read, previous).catch(() => previous);
    if (read.kind === 'DISCOVER' && read.catalogs) await input.catalogs?.(monitorNetworkNames((marketFacts.discoveries ?? []).flatMap(item => item.view?.rows.map(row => row.token) ?? [])));
    env = { ...env, marketFacts };
    start = startTurn(before, raw, env);
  }
  let reply, next: CopilotConversation, interpreted: string | null = 'LOCAL';
  if (start.kind === 'LOCAL') ({ reply, next } = start);
  else if (input.agent && start.agentRequest) {
    // BUILD-FLOFI-AGENTIC-INTELLIGENCE-001: the agent answers (its own words, or a workflow capability FloFi's engine resolves). When the engine
    // stops the capability, the model hears FloFi's reason and says it naturally or corrects its arguments; the engine's state is what is kept.
    const agent = input.agent, turn = start.turn, request = start.agentRequest, hints = { aliases: turn.state.aliases ?? [], adapted: turn.state.adapted ?? [] };
    // One bound for the whole turn: every call gets what is left of it as its hard stop, so no number of rounds outlives the lease.
    const clock = input.now ?? Date.now, startedAt = clock(), leftMs = () => (input.agentTurnMs ?? CHANNEL_AGENT_TURN_MS) - (clock() - startedAt);
    const ask = async (sent: CopilotAgentRequest): Promise<CopilotAgentResult> => {
      try { return await agent(sent, { ...hints, deadlineMs: Math.max(0, leftMs()), language: before.language === 'PT' ? 'PT' : 'EN' }); } catch { return { ok: false, code: 'COPILOT_UNAVAILABLE' }; } };
    let answer = await ask(request);
    // The model asked FloFi to show the portfolio, or said it cannot be shown: FloFi reads it under the person's grant (or asks for that grant) and answers in the model's place.
    const shown = surface !== 'TELEGRAM' || !answer.ok ? null : answer.portfolio ? fittedTo(raw, portfolioIntentOf(answer.portfolio)) : answer.intent === null && !answer.lifecycle ? portfolioGuard(raw, answer.text, thread) : null;
    if (shown) return readPortfolio(shown);
    // B04: the same for what their own assets could earn.
    if (surface === 'TELEGRAM' && answer.ok && answer.earning) { const earning = await readYields({ kind: 'HOLDINGS', scope: answer.earning }); if (earning && 'action' in earning) return earning; }
    // P09, P12: and for their Guardians, when only the model understood that the message is about them.
    if (surface === 'TELEGRAM' && answer.ok && answer.guardians) { const asked = guardianAskedHere(answer.guardians, raw, guards, language); return answerGuardians(asked.intent, asked.raw); }
    const resolve = async (): Promise<AgentTurnResult> => {
      if (answer.ok && answer.intent !== null) await input.catalogs?.([...conversation.segment, raw].join('\n'), answer.intent);
      let out = finishAgentTurn(turn, answer, env);
      while (await readLending(out.reply.lendingRead)) out = finishAgentTurn(turn, answer, env);
      return out;
    };
    let out = await resolve();
    for (let round = 1; out.feedback && !(telegram && awaitingSwapNetwork(out.next)) && !(portfolio && awaitingAmount(out.next)?.relative) && round <= COPILOT_AGENT_LIMITS.maxFeedbackRounds && leftMs() >= CHANNEL_AGENT_FEEDBACK_MIN_MS; round++) {
      const again = await ask({ ...request, engine: { ...out.feedback, final: round === COPILOT_AGENT_LIMITS.maxFeedbackRounds } });
      if (!again.ok || again.intent === null) { out = phraseAgentOutcome(out, again); break; }
      answer = again;
      out = await resolve();
    }
    ({ reply, next } = out);
    interpreted = answer.ok ? answer.intent !== null ? String((answer.intent as { kind?: unknown }).kind ?? '') || null : 'TEXT' : null;
  } else {
    // Only FloFi's own yield answers get this far without an interpreter, and they never ask one.
    if (!input.interpret) return decision('REPLY', 'NOT_UNDERSTOOD', greet([text(m.grammarOnly)]), greeted);
    let result: CopilotResultV2;
    try { result = await input.interpret(start.request, { aliases: start.turn.state.aliases ?? [], adapted: start.turn.state.adapted ?? [] }); }
    catch { result = { ok: false, code: 'COPILOT_UNAVAILABLE' }; }
    // The interpreter has nothing of the person's to answer from: what it files under market data, or declines, is FloFi's own report.
    const filed = result.ok ? result.intent as { readonly kind?: unknown; readonly topic?: unknown } | null : null;
    const own = surface === 'TELEGRAM' && (filed?.kind === 'UNSUPPORTED' || filed?.kind === 'QUESTION' && (filed.topic === 'MARKET_DATA' || filed.topic === 'OTHER')) ? portfolioIntent(raw, thread) ?? ownFundsIntent(raw) : null;
    if (own) return readPortfolio(own);
    if (result.ok) await input.catalogs?.([...conversation.segment, raw].join('\n'), result.intent);
    ({ reply, next } = finishTurn(start.turn, result, env));
    // The interpreter is never asked again: the same answer is resolved with the read.
    while (await readLending(reply.lendingRead)) ({ reply, next } = finishTurn(start.turn, result, env));
    interpreted = result.ok ? String((result.intent as { kind?: unknown } | null)?.kind ?? '') || null : null;
  }
  let shareWallet: ChannelState['shareWallet'];
  const amount = awaitingAmount(next);
  if (portfolio && amount?.relative && reply.kind === 'CLARIFICATION' && !state.steps?.length) {
    const read = await shareBalance(portfolio, amount, next.language, choice ? Number(choice[1]) : undefined);
    if (read?.question) return decision('REPLY', 'CHOOSE_BALANCE', greet([text(read.question)]),
      { ...withCopilot(greeted, next, env), choosingWallet: true, portfolioTag: portfolio.tag });
    const filled = read?.portfolio && resolveWalletShare(next, env, read.portfolio, read.wallet);
    if (filled && read?.wallet) {
      next = filled.next;
      shareWallet = read.wallet;
      reply = { ...filled.reply, notes: [read.label, ...filled.reply.notes] };
    } else reply = { ...reply, text: (next.language === 'PT' ? 'Não consegui confirmar o saldo disponível. ' : 'I could not confirm the available balance. ') + amount.question };
  }
  // The swap is complete but for its network: Telegram restates it in one line above the network buttons.
  const swap = telegram && reply.kind === 'CLARIFICATION' ? awaitingSwapNetwork(next) : null;
  if (swap) reply = { ...reply, options: withoutSolana(reply.options, `${swap.input} ${swap.output}`), notes: [],
    text: channelCopy(next.language).swapNetwork(next.language === 'PT' ? swap.amount.replace('.', ',') : swap.amount, swap.input, swap.output) };
  const metrics = turnMetrics(conversation, reply, next, interpreted, 'CHANNEL');
  const lm = channelCopy(next.language), learned = reply.learning ? { learning: reply.learning } : {}, requests = (state.requests ?? 0) + 1;
  if (reply.command && AUTHORING.has(reply.command.type)) {
    const proposed = withCopilot({ ...greeted, language: next.language, requests,
      ...shareWallet && portfolio ? { shareWallet, portfolioTag: portfolio.tag, choosingWallet: false } : {} }, next, environment(reply.command, learning), { pending: reply.command });
    return decision('PROPOSE', 'PROPOSED_INTERPRETED', [], proposed, { command: reply.command, aiInterpreted: true, notes: reply.notes, ...learned, metrics });
  }
  // BUILD-CHAT-LEARNING-001: FloFi's memory offer is answered like its questions (buttons, or the number of the choice). BUILD-FLOFI-UNIFIED-COPILOT-001:
  // an explanation's follow-ups ("Explica mais simples", "Me dá um exemplo") are offered the same way.
  const asksNetwork = telegram && reply.kind === 'ANSWER' && reply.agent && !reply.options.length ? networkOptions(reply.text, raw) : [];
  const choices = reply.kind === 'CLARIFICATION' || reply.kind === 'MEMORY' || reply.kind === 'ANSWER' ? choicesOf(asksNetwork.length ? asksNetwork : reply.options, surface) : [];
  // Automations are created and changed only in the FloFi app (owner wallet proof); the chat says so and links there, never a dead-end button.
  const handoff = HANDOFF[next.language === 'PT' ? 'PT' : 'EN'];
  // C07: what FloFi understood of an automation, whole, and a link that opens the form filled in with it. It creates nothing, and holds no wallet address, asset or position of the person's.
  const spoken = next.language === 'PT' ? 'PT' : 'EN';
  const proposed = reply.kind === 'AUTOMATION_PROPOSAL' && reply.automation ? reply.automation : null, filled = proposed && automationHandoffPath({ input: proposed }), said = proposed && automationText(proposed, spoken);
  const explained = [handoff.automationProposal, ...filled ? [handoff.filled] : []].join(' ');
  const shown = proposed ? (proposed.kind === 'PRICE_TRIGGER' ? [said, explained] : [explained, said]).join('\n') : reply.kind === 'AUTOMATION_PROPOSAL' ? handoff.automationProposal : reply.kind === 'AUTOMATION_MANAGE' ? handoff.manage : reply.text;
  const page = reply.kind === 'AUTOMATION_PROPOSAL' || reply.kind === 'AUTOMATION_MANAGE' ? { label: filled ? handoff.open : handoff.automations, url: filled ?? '/app/automations' }
    : reply.link && (CHANNEL_PAGES.has(reply.link.path) || isAutomationHandoff(reply.link.path)) ? { label: reply.link.label, url: reply.link.path } : null;
  // Closing an unfinished request never touches a proposal that is already waiting to be signed: say so, with the word that withdraws it.
  const waiting = pending && Object.values(DRAFT_DISMISSED).some(dismissed => dismissed === reply.text) ? [lm.proposalKept] : [];
  const body = inOwnWords([shown, ...reply.notes, ...waiting].filter(Boolean).join('\n'), spoken) || failureText('COPILOT_UNAVAILABLE', next.language);
  const after = withCopilot({ ...greeted, language: next.language, choices, requests,
    ...shareWallet && portfolio ? { shareWallet, portfolioTag: portfolio.tag, choosingWallet: false } : {} }, next, env);
  const replies = market && reply.markdown && reply.topic === 'MARKET_DATA' ? marketMessages(body, choices, page) : [{ text: body, choices, link: page }];
  return decision('REPLY', `COPILOT_${reply.kind}`, introduced ? replies : [text(lm.firstContact(input.support, input.privacy)), ...replies], after,
    { ...reply.memory ? { memory: reply.memory } : {}, ...learned, metrics });
}

/** The persisted state, or a fresh one when it is absent or unreadable (never a guess). */
export function parseState(json: string | null, language: ChannelLanguage): ChannelState {
  if (!json) return freshState(language);
  try {
    const s = JSON.parse(json) as Partial<ChannelState>;
    if (s.v !== 1 || (s.language !== 'EN' && s.language !== 'PT') || !Array.isArray(s.choices)) return freshState(language);
    return { ...freshState(s.language), ...s } as ChannelState;
  } catch { return freshState(language); }
}
