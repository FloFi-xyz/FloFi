/**
 * BUILD-FLOFI-AGENTIC-INTELLIGENCE-001: the contract of one agent turn, shared by the server (which runs the model) and the surfaces (which hold
 * the conversation and FloFi's deterministic engine).
 *
 * "Intelligence must be agentic. Financial execution must remain deterministic." The model owns the conversation: it answers in natural language
 * and decides which of FloFi's capabilities to use. A turn therefore ends in one of three ways, and only the first is free text:
 *
 *   text       the model's own reply. Nothing was proposed; FloFi's engine is not involved.
 *   intent     the typed arguments of a workflow capability the model called (a CopilotIntentV2, validated again by the engine). The engine alone
 *              turns it into a proposal, a question or a refusal; the model never authors a command, calldata, a quote or a signature.
 *   lifecycle  a step of the existing execution journey the user asked for in conversation (simulate and review, refresh, status, undo). The
 *              surface starts the same deterministic journey its buttons start; the final confirmation and the wallet signature stay the user's.
 *
 * BUILD-FLOFI-AI-ORCHESTRATION-001 adds a fourth: `asks`, what the round asked FloFi to do itself (show the person's own money, manage their Guardians,
 * automations or account, start a guided flow), in closed fields. FloFi reads, shows or writes where the person is; the model receives none of it.
 *
 * Pure and deterministic: no I/O, no clock, no secrets.
 */
import { agentTypedOf, type AgentTyped } from './agent-typed';
import { COPILOT_LIMITS, hasUnsafeCharacters, type CopilotThreadMessage } from './copilot-intent';
import type { CopilotContextCard } from './intelligence/operational-state';

export const COPILOT_AGENT_VERSION = '3';
/**
 * The conversation an agent turn may carry. Larger than the interpreter's (16 messages, 12,000 characters, 600 per reply): the model sees what it
 * actually said, so "that one", "the cheapest" and "why?" have something to refer to. Still bounded, and below Channel Core's sealed-state bound.
 */
export const COPILOT_AGENT_LIMITS = Object.freeze({
  maxTranscriptMessages: 40, maxUserTurns: 20, maxRequestCharacters: 20_000,
  /** What the user is shown of one reply (BUILD-FLOFI-COPILOT-PRESENTATION-001: room for its visual blocks), and what the transcript keeps of it for later turns. */ maxReplyLength: 6_000, /** In a chat channel, whose messages hold FloFi's notes and numbered choices too. */ maxChannelReplyLength: 3_000, maxTranscriptReplyLength: 2_000,
  /** How many times one turn may hand an engine result back to the model (to rephrase it, or to correct its own arguments). */ maxFeedbackRounds: 2,
  maxFeedbackLength: 1_200, maxFeedbackOptions: 6,
});
/**
 * The steps of the execution journey a conversation may start. Each is the journey's own entry point; none of them signs or submits.
 * COSTS and BLOCKER are read: FloFi shows the figures of the current simulation, or says what keeps the workflow from going on.
 */
export const COPILOT_AGENT_LIFECYCLE = ['REVIEW', 'REFRESH', 'ROUTE', 'STATUS', 'UNDO', 'COSTS', 'BLOCKER'] as const;
export type CopilotAgentLifecycle = (typeof COPILOT_AGENT_LIFECYCLE)[number];
/** How many things one round may ask FloFi to do itself. At most one of a turn changes the plan (an intent) or starts a journey step. */
export const AGENT_MAX_ASKS = 4;
/** What a round asked FloFi to do itself, in the order the model asked. Closed fields only: never a figure, an id or an address of the person's own. */
export type SurfaceAsk =
  | { readonly kind: 'PORTFOLIO'; readonly asked: import('./portfolio-intent').PortfolioScopeAsk }
  | { readonly kind: 'EARNING'; readonly asked: import('./yield-chat').YieldScope }
  | { readonly kind: 'GUARDIANS'; readonly asked: import('./guardian-spec').GuardianCall;
      /** The other Guardian calls of the same turn: they are answered together, from one read (`agentTurnSteps`). The server sends one ask for each. */ readonly more?: readonly import('./guardian-spec').GuardianCall[] }
  | { readonly kind: 'AUTOMATIONS'; readonly asked: import('./automation-rules').AutomationCall | import('./automation-rules').DismissCall }
  | { readonly kind: 'ACCOUNT'; readonly asked: import('./account-actions').AccountAsk }
  | { readonly kind: 'GUIDED'; readonly asked: import('./guided-flows').GuidedAsk }
  /** BUILD-FLOFI-STRATEGY-INTELLIGENCE-002: the person's portfolio against a target allocation. */ | { readonly kind: 'ALLOCATION'; readonly asked: import('./allocation-ask').AllocationAsk }
  /** The language of FloFi's own messages and cards in this conversation. */ | { readonly kind: 'LANGUAGE'; readonly asked: import('./conversation-language').ReplyLanguageAsk };

/** What a call that did not run was about: the kind of ask, or PLAN for a change of the plan or a step of its journey. */
export type NotRunKind = SurfaceAsk['kind'] | 'PLAN';

/** What FloFi's engine answered to the capability the model called, handed back so the model can say it naturally or correct its arguments. */
export type CopilotAgentFeedback = {
  /** What the engine resolved, exactly as the server returned it: a CopilotIntentV2, or `{ kind: 'AUTOMATIONS', call }` for a proposed automation FloFi refused. */ readonly intent: unknown;
  readonly outcome: 'CLARIFICATION' | 'UNSUPPORTED' | 'FAILED';
  /** FloFi's own words for the outcome (saved names masked, addresses redacted). */ readonly text: string;
  readonly options: readonly string[];
  /** What the same call stated beside the intent (`AgentTyped`), so the model corrects the whole request and not half of it. */ readonly typed?: AgentTyped;
  /** True on the last allowed round: the model may only phrase the outcome, never call a workflow capability again. */ readonly final: boolean;
};
export type CopilotAgentRequest = { readonly version: typeof COPILOT_AGENT_VERSION; readonly messages: readonly CopilotThreadMessage[];
  readonly context?: CopilotContextCard; readonly contextKey?: string; readonly replyLanguage?: 'EN' | 'PT'; readonly engine?: CopilotAgentFeedback;
  /** The person asked for `replyLanguage`, now or earlier (`SurfaceAsk`, `LANGUAGE`): the model keeps to it too. Without it, `replyLanguage` is only the one FloFi's own messages are in. */ readonly languageAsked?: true;
  /**
   * BUILD-FLOFI-AGENTIC-PERFORMANCE-001: FloFi's conversation, before this message, held a request it was still completing (its question, or earlier
   * words of the same request). Read only to offer the workflow capabilities from the first round; it grants nothing.
   */
  readonly awaiting?: true;
  /**
   * BUILD-FLOFI-MARKET-CONTEXT-TELEGRAM-001 (P02): the conversation's market memory (`domain/market-agent-context.ts` `agentMarketView`), checked by the
   * server (`agentMarketOf`) and handed to the model as data. Grants nothing: a workflow step naming one of its tokens is still checked by the engine.
   */
  readonly market?: import('./market-agent-context').AgentMarketView;
  /** BUILD-FLOFI-STRATEGY-INTELLIGENCE-001: the recurring purchases tested in this conversation, read again by the server (`backtestMemoryOf`) and handed to the model as data, so a change keeps the rest. */
  readonly backtests?: import('./backtest-scenario').BacktestMemory;
  /** The clock of the device, for the calendar of a backtest: FloFi's server reads it, and no provider is ever told it. Absent where FloFi knows none (a chat channel). */ readonly timezone?: string };
export type CopilotAgentResult =
  | { readonly ok: true; readonly text: string; readonly intent: unknown | null; readonly lifecycle: CopilotAgentLifecycle | null;
    /** The reply was cut at the output limit; what was written is shown and said to be partial. */ readonly truncated?: boolean;
    /**
     * BUILD-FLOFI-DEFI-INTELLIGENCE-001 (A04): the model asked FloFi to show the person their portfolio (its tool `show_portfolio_report`): the closed fields of the question, never a
     * figure. The surface reads the portfolio and FloFi writes the report; the model's part of the turn is over and it receives nothing.
     */
    readonly portfolio?: import('./portfolio-intent').PortfolioScopeAsk;
    /** B04: the model asked FloFi to show what the person's own assets could earn (`show_portfolio_yield`), in closed fields. As for the portfolio: FloFi reads and answers, and the model receives nothing. */
    readonly earning?: import('./yield-chat').YieldScope;
    /**
     * B03: the markets a yield tool returned in this turn, as FloFi writes them for the person (`text`, from the tool's own result) and as the conversation remembers them (`context`, ids alone).
     * The model wrote none of it, and only the ids are kept where a model may read them.
     */
    readonly yields?: { readonly text: string; readonly context: import('./yield-chat').YieldContext };
    /** BUILD-FLOFI-STRATEGY-INTELLIGENCE-001: the backtests of this turn as FloFi writes them, the scenarios the conversation keeps, and which were shown. The model wrote none of it. */
    readonly backtest?: import('./backtest-text').BacktestCard; /** Past prices as FloFi draws them, and what they are of. */ readonly prices?: import('./price-history-text').PriceCard;
    readonly contextKey?: string;
    /** The read-only tools this turn ran (names only): a market list the model showed replaces nothing FloFi stored. */
    readonly tools?: readonly string[];
    /**
     * P02: what this turn's market tools listed, researched or compared (FloFi's own tool outputs, never the model's words), for the conversation's
     * market memory. Checked again by the browser (`marketPatchOf`).
     */
    readonly market?: import('./market-agent-context').MarketContextPatch;
    /** BUILD-FLOFI-AI-ORCHESTRATION-001: what the round asked FloFi to do itself, in order (at most `AGENT_MAX_ASKS`). A surface goes through them with `agentTurnSteps` (`domain/copilot-conversation.ts`). */ readonly asks?: readonly SurfaceAsk[];
    /** How many of `asks` were asked before the plan change or journey step of the same turn; absent when there is none. */ readonly intentAt?: number;
    /** The agent's own fields beside `intent` (a share of the balance, a contact, a relative change): the interpreter's contract does not have them. */ readonly typed?: AgentTyped;
    /** Calls of the turn that did not run (a second change of the plan, one FloFi refused and the model left as it was), at least one for a turn that ended before the model had finished: FloFi says that the rest was not done. */ readonly notRun?: number;
    /**
     * What those calls were about, one entry for each FloFi can name, in the order they were asked: never more than `notRun`, and fewer when the turn ended
     * before the model said all of it. Absent when FloFi can name none.
     */
    readonly notRunKinds?: readonly NotRunKind[] }
  | { readonly ok: false; readonly code: string; readonly retryAfterSeconds?: number };
/**
 * BUILD-FLOFI-AGENTIC-PERFORMANCE-001: what a streamed agent turn shows before its result. `text` is the current provider round's answer so far,
 * already cleaned as the final reply is (it replaces the previous one); `progress` names a step that is really running: FloFi's read-only tools
 * (by tool name) or the engine taking over a capability call. Display only: nothing here is a proposal or an action; the result decides.
 */
export type CopilotAgentStreamEvent =
  | { readonly type: 'text'; readonly text: string }
  | { readonly type: 'progress'; readonly step: 'TOOLS'; readonly tools: readonly string[] }
  | { readonly type: 'progress'; readonly step: 'WORKFLOW' };

class AgentRequestError extends Error {}
const refuse = (): never => { throw new AgentRequestError('COPILOT_INPUT_INVALID'); };
const plain = (value: unknown, keys: readonly string[]): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value)
  && Object.getPrototypeOf(value) === Object.prototype && Reflect.ownKeys(value).sort().join() === [...keys].sort().join();
const prose = (value: unknown, max: number): string => {
  const text = typeof value === 'string' ? value.trim() : '';
  return !text || text.length > max || hasUnsafeCharacters(text) ? refuse() : text;
};
/**
 * The bounded conversation of an agent request: it starts and ends with the user. The context card, its key and the reply language are validated by
 * the server's existing readers; `engine` by `agentFeedbackOf`. Throws `COPILOT_INPUT_INVALID` (as an Error) on anything else.
 */
export function agentMessagesOf(input: unknown): CopilotThreadMessage[] {
  const record = input as Record<string, unknown> | null;
  const extra = record && typeof record === 'object' ? ['context', 'contextKey', 'replyLanguage', 'languageAsked', 'engine', 'awaiting', 'market', 'backtests', 'timezone'].filter(key => Object.hasOwn(record, key)) : [];
  if (!plain(input, ['version', 'messages', ...extra]) || input.version !== COPILOT_AGENT_VERSION) return refuse();
  if (Object.hasOwn(input, 'awaiting') && input.awaiting !== true || Object.hasOwn(input, 'languageAsked') && (input.languageAsked !== true || !Object.hasOwn(input, 'replyLanguage'))) return refuse();
  const messages = input.messages;
  if (!Array.isArray(messages) || messages.length < 1 || messages.length > COPILOT_AGENT_LIMITS.maxTranscriptMessages) return refuse();
  const out = messages.map((message: unknown, index) => {
    if (!plain(message, ['role', 'text']) || (message.role !== 'user' && message.role !== 'assistant')) return refuse();
    const text = prose(message.text, message.role === 'user' ? COPILOT_LIMITS.maxUserMessageLength : COPILOT_AGENT_LIMITS.maxTranscriptReplyLength);
    if ((index === 0 || index === messages.length - 1) && message.role !== 'user') return refuse();
    return { role: message.role, text } as CopilotThreadMessage;
  });
  if (out.filter(message => message.role === 'user').length > COPILOT_AGENT_LIMITS.maxUserTurns
    || out.reduce((total, message) => total + message.text.length, 0) > COPILOT_AGENT_LIMITS.maxRequestCharacters) return refuse();
  return out;
}
/** The engine feedback of a request, or null. Untrusted client data: bounded text only; the intent is bounded here and validated by the caller. */
export function agentFeedbackOf(input: unknown): CopilotAgentFeedback | null {
  const value = (input as { engine?: unknown } | null)?.engine;
  if (value === undefined) return null;
  const typed = value && typeof value === 'object' && Object.hasOwn(value, 'typed');
  if (!plain(value, ['intent', 'outcome', 'text', 'options', 'final', ...typed ? ['typed'] : []]) || typeof value.final !== 'boolean'
    || (value.outcome !== 'CLARIFICATION' && value.outcome !== 'UNSUPPORTED' && value.outcome !== 'FAILED')) return refuse();
  if (!Array.isArray(value.options) || value.options.length > COPILOT_AGENT_LIMITS.maxFeedbackOptions) return refuse();
  let size: number;
  try { size = JSON.stringify(value.intent).length; } catch { return refuse(); }
  if (!value.intent || typeof value.intent !== 'object' || size > 8_192) return refuse();
  const stated = agentTypedOf(value.typed);
  return { intent: value.intent, outcome: value.outcome, text: prose(value.text, COPILOT_AGENT_LIMITS.maxFeedbackLength),
    options: value.options.map(option => prose(option, COPILOT_LIMITS.maxOptionLength)), ...Object.keys(stated).length ? { typed: stated } : {}, final: value.final };
}
export const isAgentRequestError = (cause: unknown): boolean => cause instanceof AgentRequestError;

const EVM_ADDRESS = /(?<![0-9a-fA-Fx])0x[0-9a-fA-F]{40}(?![0-9a-fA-F])/g, SOLANA_ADDRESS = /(?<![A-Za-z0-9])[1-9A-HJ-NP-Za-km-z]{32,44}(?![A-Za-z0-9])/g;
/** Bitcoin Mainnet: Bech32 in either case, and Base58Check, which can be shorter than a Solana key. */
const BITCOIN_ADDRESS = /(?<![A-Za-z0-9])(?:bc1[02-9ac-hj-np-z]{11,71}|BC1[02-9AC-HJ-NP-Z]{11,71}|[13][1-9A-HJ-NP-Za-km-z]{25,34})(?![A-Za-z0-9])/g;
/** What proves that something was sent: an EVM transaction hash or a Solana signature. */
const TRANSACTION_ID = /(?<![A-Za-z0-9])(?:0x[0-9a-fA-F]{64}|[1-9A-HJ-NP-Za-km-z]{86,88})(?![A-Za-z0-9])/g;
const NOT_AN_ADDRESS: ReadonlySet<string> = new Set(['name', 'symbol', 'label', 'text', 'note', 'request', 'query']);
/**
 * The addresses a tool result states as values of their own (a whole string, or a token identity `address@decimals`), and the ids of a pool or of a public trade. Free text inside a result
 * (a third-party token name or description) is never a source of addresses, so an address planted there cannot reach a reply.
 */
export function addressValuesIn(json: string): string[] {
  const out: string[] = [];
  const walk = (value: unknown, depth: number): void => {
    if (typeof value === 'string') { const found = /^(0x[0-9a-fA-F]{40}|0x[0-9a-fA-F]{64}|[1-9A-HJ-NP-Za-km-z]{32,44}|[1-9A-HJ-NP-Za-km-z]{86,88})(?:@[0-9]{1,2})?$/.exec(value); if (found) out.push(found[1]!); return; }
    if (!value || typeof value !== 'object' || depth > 12) return;
    // One that was not found is what the model asked for, and may be its own invention.
    if ('outcome' in value && 'code' in value && typeof value.outcome === 'string' && typeof value.code === 'string') return;
    // A name is what somebody called a token, and may be written like an address. What was asked for is the call's own.
    for (const [key, item] of Object.entries(value)) if (Array.isArray(value) || !NOT_AN_ADDRESS.has(key)) walk(item, depth + 1);
  };
  try { walk(JSON.parse(json), 0); } catch { /* not JSON: no address values */ }
  return out;
}
/**
 * A reply carries no web link: the model has no way to know FloFi's origin, and a link in the official chat is a trust anchor it must not forge or
 * repeat from third-party data. A Markdown link keeps its label; a bare URL is replaced. FloFi's own pages are named by the surface (its buttons).
 */
export function withoutLinks(text: string): string {
  return text.replace(/\[([^\]\n]{1,200})\]\((?:[a-z][a-z0-9+.-]*:\/\/|www\.)[^)\s]*\)/gi, '$1')
    .replace(/(?:\b[a-z][a-z0-9+.-]*:\/\/|\bwww\.)[^\s<>"')\]]+/gi, '[link]');
}
/**
 * A reply never shows an address the model made up, nor a transaction. An address in the model's text stays only when it is one the conversation or FloFi's own facts
 * already contain (the user typed it, or a tool returned it); any other is replaced, so nobody copies an invented destination. EVM and Bech32 Bitcoin
 * addresses compare case-insensitively; Solana and Base58 Bitcoin addresses are case-sensitive. The same holds for a transaction: FloFi writes the ones there are,
 * on its own cards, and a model that names another is making up the proof of something nobody did.
 */
export function withoutInventedAddresses(text: string, facts: readonly string[]): string {
  // Whole against whole: an address cut short, or the first part of a transaction, is not the one FloFi knows.
  const known = facts.join('\n'), named = [EVM_ADDRESS, SOLANA_ADDRESS, BITCOIN_ADDRESS, TRANSACTION_ID].map(shape => new Set((known.match(shape) ?? []).map(match => /^(?:0x|bc1)/i.test(match) ? match.toLowerCase() : match)));
  const kept = (at: number, name: string) => (match: string): string => named[at]!.has(/^(?:0x|bc1)/i.test(match) ? match.toLowerCase() : match) ? match : name;
  return text.replace(EVM_ADDRESS, kept(0, '[address]')).replace(SOLANA_ADDRESS, kept(1, '[address]')).replace(BITCOIN_ADDRESS, kept(2, '[address]')).replace(TRANSACTION_ID, kept(3, '[transaction]'));
}
/** The model's reply as FloFi shows it: no control characters, bounded, no invented address. Empty when nothing usable was written. */
export function agentReplyText(raw: unknown, facts: readonly string[], max: number = COPILOT_AGENT_LIMITS.maxReplyLength): { readonly text: string; readonly cut: boolean } {
  if (typeof raw !== 'string') return { text: '', cut: false };
  // Markdown and line breaks are the model's own formatting and stay; other control characters, bidi overrides and zero-width characters go.
  // eslint-disable-next-line no-control-regex
  const clean = raw.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g, '')
    .replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  const cut = clean.length > max;
  const bounded = cut ? `${clean.slice(0, max - 1).replace(/[\uD800-\uDBFF]$/, '').trimEnd()}…` : clean;
  return { text: withoutInventedAddresses(withoutLinks(bounded), facts), cut };
}
/** The blocks of a reply, a blank line apart. A fenced one is whole, blank lines and all. */
function blocksOf(text: string): string[] {
  const out: string[][] = [[]];
  let fenced = false;
  for (const line of text.split('\n')) {
    if (/^[ \t]*```/.test(line)) fenced = !fenced;
    if (fenced || line.trim()) out.at(-1)!.push(line); else if (out.at(-1)!.length) out.push([]);
  }
  return out.filter(lines => lines.length).map(lines => lines.join('\n'));
}
/**
 * What the model said in one round and then in a later one, as one reply: a blank line between them, and nothing it repeats shown twice (the whole of either inside the other, or a block that is
 * there already). Compared word for word, whatever the spaces: two ways to say the same are two texts.
 */
export function joinedWords(earlier: string, later: string): string {
  const flat = (text: string) => ` ${text.replace(/\s+/g, ' ').trim()} `, first = flat(earlier), second = flat(later);
  if (!earlier || second.includes(first)) return later || earlier;
  if (!later || first.includes(second)) return earlier;
  const said = new Set(blocksOf(earlier).map(flat));
  return [earlier, ...blocksOf(later).filter(block => !said.has(flat(block)))].join('\n\n');
}
