// SPDX-License-Identifier: AGPL-3.0-only
import type { ConversationLanguage, ConversationReview } from './conversation-lifecycle';
import type { AwaitingAmount } from './amount-shortcuts';
import { validTimeZone } from '../automations/schedule';
import { inTimeZone } from './automation-zone';

/**
 * One FloFi chat message (`state/flofi-conversation.ts` writes them; `components/copilot-panel.tsx` shows them). Presentation only: a message
 * is never authority for any workflow, Review, wallet or execution fact.
 */
export type ChatMessage = {
  readonly id: number; readonly role: 'you' | 'system' | 'ai' | 'flofi'; readonly text: string;
  readonly notes?: readonly string[]; readonly options?: readonly string[];
  /** BUILD-FLOFI-UNIFIED-COPILOT-001: a FloFi page that answers a "where/how" question (a relative path from the platform guide). */
  readonly link?: { readonly path: string; readonly label: string };
  /**
   * BUILD-FLOFI-V2-CHAT-EXECUTION-UX-004: the public block-explorer pages of the transactions an execution confirmation is about (https only;
   * written by FloFi from the run's own record, never by a model).
   */
  readonly explorer?: readonly { readonly url: string; readonly label: string }[];
  /** BUILD-FLOFI-UNIFIED-COPILOT-001: the options are the user's own saved names (rendered and sent untranslated). */
  readonly verbatim?: boolean;
  /**
   * BUILD-FLOFI-COPILOT-PRESENTATION-001: `text` is an AI reply written as Markdown, with FloFi's checked visual blocks (`domain/copilot-visuals.ts`):
   * the chat renders it as rich text. BUILD-FLOFI-UX-AUTOMATION-001: FloFi's own market answers are Markdown too (tables and lists, provider text
   * escaped); its other deterministic messages stay plain text.
   */
  readonly rich?: true;
  /** Display history only. Revalidate identities on read, never restore an authorization. */
  readonly marketMemory?: import('./market-agent-context').MarketContextPatch | null;
  /**
   * BUILD-FLOFI-DEFI-INTELLIGENCE-001: what a model may read of this message, instead of its text, when the conversation is read back (`recalledText`). FloFi writes it with every answer
   * whose text is the person's own business: their balances, positions and debts are shown to them and to nobody else.
   */
  readonly recall?: string;
  /**
   * BUILD-FLOFI-AI-ORCHESTRATION-001: the saved contacts this message names, each by its id and the name it had then, so the name stays masked for a model once the conversation is opened again, whatever
   * the contact is called by then (`withContactsNamed`). Only of an agent conversation; checked again on read.
   */
  readonly named?: readonly import('./copilot-conversation').NamedContact[];
  /** What this portfolio report was about, so "and on Base?" still has a subject after a reload: its scope and an opaque key of whose it was. Never a figure; checked again on read. */
  readonly portfolio?: import('./portfolio-intent').PortfolioSubject;
  /** The yield markets this message numbered, by id, so "the 2nd" still means one of them after a reload. Never a rate or a name; checked again on read. */
  readonly yields?: import('./yield-chat').YieldContext;
  /** BUILD-FLOFI-POSITION-GUARDIAN-001 (P09): the Guardians this message numbered or was about, by id alone, so "the 2nd" still means one of them after a reload. Checked again on read. */
  readonly guardians?: import('./guardian-chat').GuardianMemory;
  /** P09: the Guardian cards on screen after this message; none when the list is empty. Shown again only while the person has said nothing since. Checked again on read; its button is verified by the server. */
  readonly guardianCards?: readonly import('./guardian-card').GuardianCardRecord[];
  readonly automationCard?: { readonly proposalId: string; readonly input: import('../automations/definition').AutomationInput; readonly ruleId?: string };
  /**
   * BUILD-FLOFI-AI-ORCHESTRATION-001: the automations this message proposes, each with its own button, or the one it says was created (`ruleId`). Each is read whole again before it is shown, as
   * `automationCard` is (the one card of a conversation without the agent).
   */
  readonly automationCards?: readonly AutomationCardRecord[];
  /** What this message asked of the person's saved automations, in closed fields: the card reads them again and changes one only on its button. Never shown again once that was done (`closed`). */
  readonly automationCalls?: readonly AutomationCallRecord[];
  /** The cards about the person's own account this message put on screen. Only for the account and the wallets they were made for. */
  readonly accountCards?: readonly import('./account-actions').AccountCardRecord[];
  /** The cards (`proposalId`) that ended with this message: done, dismissed or replaced. A message is written once, so what became of an older card is said by a newer one. */
  readonly closed?: readonly string[];
  /**
   * BUILD-PRIVACY-004: a Cloak operation card, pre-filled from the person's request. Live in this tab only: `historical` drops it, so
   * its amounts and counterparties are never stored or synced, and Review and execution always start fresh from the card.
   */
  readonly cloakCard?: import('./cloak-intent').CloakSeed;
  /** FloFi's lifecycle copy is written in this language; other `system` copy is translated by the interface. */
  readonly language?: ConversationLanguage;
  readonly review?: ConversationReview; readonly question?: string;
  /** A catalog message's values (`{0}`, `{1}`…): the interface renders `text` through the catalog with them, in its current language. */
  readonly params?: readonly string[];
  /**
   * P0 hotfix (locale contract): FloFi's deterministic messages are rendered from the same copy key and values in BOTH languages when they are
   * written, so the chat shows each in the CURRENT interface language (`shownMessage`) — switching language never leaves the other one behind.
   * Model-written text is not here (it stays as written, and the catalog translates what it knows).
   */
  readonly variants?: Readonly<Record<ConversationLanguage, ChatContent>>;
  /**
   * BUILD-FLOFI-PRODUCT-RELIABILITY-REVENUE-001 (A09): written in the person's conversational language (`language`), not the interface's — FloFi
   * answers in the language the person writes in — so it stays in that language whatever the interface shows.
   */
  readonly fixedLanguage?: true;
  /**
   * BUILD-FLOFI-IDENTITY-RECOVERY-UX-001 (UX-02): this message is FloFi's structured question for an amount (the engine's open draft when it was
   * written). The panel offers balance shortcuts under it only while it is the latest message and the engine still waits for exactly this.
   */
  readonly awaitingAmount?: AwaitingAmount;
  /**
   * BUILD-FLOFI-PRODUCT-RELIABILITY-REVENUE-001 (P1-03): the Canvas step this confirmation is about; the panel offers "View in plan", which brings
   * that card into view and focuses it (presentation only: nothing is edited). Not kept in history (the step may no longer exist).
   */
  readonly focus?: string;
  /**
   * MASTER-003 P10: the steps this confirmation added or changed, as they were then (`chatChangeMarks`): the panel shows each one's protocol or router mark beside the text that
   * names it. Kept in history as written; display only.
   */
  readonly steps?: readonly { readonly action: string; readonly provider: string | null }[];
  /**
   * BUILD-FLOFI-UX-AUTOMATION-001: the plan changed in this message's turn (its content, stage or lifecycle). The plan card is shown at the end of
   * the turn of the latest message so marked (before the person's next message), never under a later, unrelated reply. Kept in history, so a reload or a reopened conversation
   * shows the card where it was. Presentation only: never authority for any workflow, Review, wallet or execution fact.
   */
  readonly plan?: true;
  /**
   * BUILD-BITCOIN-WALLET-003: a live native BTC transfer card under this message (send, fee, spendable or confirmations), pre-filled only with what
   * the owner wrote (`domain/bitcoin-send-chat.ts`). Every balance, fee, Review and status in it is read from the server; not kept in history.
   */
  readonly bitcoinSend?: import('./bitcoin-send-chat').BitcoinChatCard;
  /**
   * BUILD-BITCOIN-CROSSCHAIN-004-COMPLETION (P01): a live Bitcoin-origin conversion card under this message (a locked request read from the owner's
   * words, or the latest run's status; `domain/bitcoin-bridge-chat.ts`). Relay's quote, the Review, the UniSat signature, the status and the receipt
   * links are read from the server; not kept in history.
   */
  readonly bitcoinBridge?: import('./bitcoin-bridge-chat').BitcoinBridgeChatCard;
};
/** A card with the act its button does (`proposalId`) and whose it is (`portfolioKeyOf`). `owner`: the wallet an automation was created in (`<namespace>:<address>`), which a later change of it needs. */
type CardRecord = { readonly proposalId: string; readonly key: string };
export type AutomationCardRecord = CardRecord & { readonly input: import('../automations/definition').AutomationInput; readonly ruleId?: string; readonly owner?: string; readonly notes?: readonly string[] };
export type AutomationCallRecord = CardRecord & { readonly call: import('./automation-changes').SavedCall };
/** At most this many of each kind on one message, and on screen. */
export const CHAT_CARDS_MAX = 6;
/** At most this many contacts on one message. */
export const CHAT_NAMED_MAX = 16;
/** The cards of one kind that messages after `from` put on screen and none of them closed. The newest record of a card is the card as it is. */
function openCards<T extends CardRecord>(messages: readonly ChatMessage[], of: (message: ChatMessage) => readonly T[] | undefined, from = 0): readonly T[] {
  const closed = new Set(messages.flatMap(message => message.closed ?? [])), open = new Map<string, T>();
  for (const message of messages.slice(from)) for (const card of of(message) ?? []) if (!closed.has(card.proposalId)) open.set(card.proposalId, card);
  return [...open.values()].slice(-CHAT_CARDS_MAX);
}
type Watched = import('../automations/definition').AutomationInput;
/** What an automation is about, and how it watches it: its assets, and the kind of each comparison. Its numbers, names and hours are none of it. */
function aboutOf(input: Watched): { readonly assets: string; readonly watched: string } {
  const assets = new Set<string>(), watched: string[] = [];
  const read = (value: unknown, key = ''): void => {
    if (Array.isArray(value)) { for (const item of value) read(item, key); return; }
    if (!value || typeof value !== 'object') { if ((key === 'asset' || key === 'assets' || key === 'address') && typeof value === 'string') assets.add(value.toLowerCase()); return; }
    const { comparison, metric } = value as { readonly comparison?: unknown; readonly metric?: unknown };
    if (typeof comparison === 'string') watched.push(`${typeof metric === 'string' ? metric : ''} ${comparison}`);
    for (const [name, item] of Object.entries(value)) read(item, name);
  };
  read(input);
  return { assets: [...assets].sort().join(), watched: watched.sort().join() };
}
/**
 * Which automations that were already created a corrected proposal is a change of, one for each proposal (undefined: of none, so it is a proposal again). With several, "the ETH one" is the one about ETH and
 * never the one created last; only between alike ones is it the last. While other proposals still wait for their button, a correction is of those, unless it is about what only a created one watches.
 * A deposit is never a change of a trade, nor a trade of a deposit (KAN-114).
 */
export function createdAgain(inputs: readonly Watched[], created: readonly AutomationCardRecord[], waiting: readonly AutomationCardRecord[]): readonly (AutomationCardRecord | undefined)[] {
  const left = created.filter(card => card.ruleId && card.owner), open = waiting.map(card => aboutOf(card.input).assets);
  return inputs.map((input, at) => {
    const { assets, watched } = aboutOf(input), last = left.at(at - inputs.length);
    if (waiting.length && open.includes(assets)) return undefined;
    const alike = (card: AutomationCardRecord): number => { const other = aboutOf(card.input); return (other.assets === assets ? 4 : 0) + (other.watched === watched ? 2 : 0) + (card.input.kind === input.kind ? 1 : 0); };
    const act = (own: Watched) => 'action' in own ? own.action?.kind : undefined, crossed = (card: AutomationCardRecord) => [act(card.input), act(input)].includes('SUPPLY') && act(card.input) !== act(input), fits = left.filter(card => !crossed(card));
    const most = Math.max(...fits.map(alike)), found = fits.filter(card => alike(card) === most), card = last && found.includes(last) ? last : found.at(-1);
    if (!card || waiting.length && most < 4) return undefined;
    left.splice(left.indexOf(card), 1);
    return card;
  });
}
/** A card that acts on what is there now is shown again only while the person has said nothing since: what they said may have been about it. */
const sinceTheirs = (messages: readonly ChatMessage[]): number => messages.findLastIndex(message => message.role === 'you') + 1;
/** The proposals of a conversation opened again. A later message does not end one, as it does not live; its own button, `closed`, and a dismissal of all of them do. */
export function openAutomationCards(messages: readonly ChatMessage[]): readonly AutomationCardRecord[] {
  const from = messages.findLastIndex(message => message.role === 'system' && message.text === AUTOMATION_DISMISSED && !message.closed) + 1;
  return openCards(messages, message => message.automationCards, from).map(card => {
    const zone = card.ruleId ? null : messages.slice(from).findLast(message => isZoneNote(message) && zoneOf(message.text).proposalId === card.proposalId), { timezone } = zone ? zoneOf(zone.text) : { timezone: null };
    return timezone ? { ...card, input: inTimeZone(card.input, timezone) } : card;
  });
}
export const openAutomationCalls = (messages: readonly ChatMessage[]): readonly AutomationCallRecord[] => openCards(messages, message => message.automationCalls, sinceTheirs(messages));
export const openAccountRecords = (messages: readonly ChatMessage[]): NonNullable<ChatMessage['accountCards']> => openCards(messages, message => message.accountCards, sinceTheirs(messages));
/** P09: the Guardian cards a conversation shows when it is opened again: the ones it was left on. A later message of the person closed them, as it does live. */
export function openGuardianCards(messages: readonly ChatMessage[]): NonNullable<ChatMessage['guardianCards']> {
  const at = messages.findLastIndex(message => message.guardianCards !== undefined || message.role === 'you');
  return messages[at]?.guardianCards ?? [];
}
/** At most this many marks beside one confirmation. */
export const CHAT_STEP_MARKS = 8;
/** One rendering of a FloFi message. */
export type ChatContent = Pick<ChatMessage, 'text' | 'notes' | 'options' | 'question' | 'review' | 'explorer'>;
/**
 * The message as the interface shows it now: a message rendered in both languages follows the CURRENT language, unless it was written in the
 * person's own conversational language (`fixedLanguage`), which it keeps; any other stays as written.
 */
export function shownMessage(message: ChatMessage, language: ConversationLanguage): ChatMessage {
  const shown = message.fixedLanguage && message.language ? message.language : language, variant = message.variants?.[shown];
  return variant ? { ...message, ...variant, language: shown } : message;
}
/** How a deterministic message is written in one language: its text, and optionally its notes, options, question and Review. */
export type Rendering = string | readonly [string, Partial<ChatContent>?];

/** The text `dismissAutomation` records when the owner dismisses a Chat automation proposal. */
export const AUTOMATION_DISMISSED = 'Proposal dismissed.';
const ZONED = 'Proposal time zone: ';
/** The clock the person put a proposal on, on its card. The history keeps each message as it was first written, so the choice is one of its own; no surface shows it. */
export const automationZoneNote = (timezone: string, /** Which proposal, where there may be several. */ proposalId?: string): string => `${ZONED}${timezone}${proposalId ? `#${proposalId}` : ''}`;
/** The clock a note says, and of which proposal. No name of a zone has a `#`. */
function zoneOf(text: string): { readonly timezone: string | null; readonly proposalId: string | null } {
  const [chosen = '', proposalId = null] = text.slice(ZONED.length).split('#');
  return { timezone: validTimeZone(chosen) ? chosen : null, proposalId };
}
export const isZoneNote = (message: Pick<ChatMessage, 'role' | 'text'>): boolean => message.role === 'system' && message.text.startsWith(ZONED);
/**
 * P07 (BUILD-FLOFI-MULTICHAIN-AUTOMATION-001): the automation card a restored conversation shows again, as the live conversation keeps it: the
 * latest proposal or created receipt (later messages do not remove it), unless the owner dismissed it afterwards. A receipt carries the
 * server's rule id, so a restored card is created-state and never offers Create automation again.
 */
export function openAutomationCard(messages: readonly ChatMessage[]): ChatMessage['automationCard'] | null {
  let timezone: string | null = null;
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index]!, card = message.automationCard;
    if (card) return timezone && !card.ruleId ? { ...card, input: inTimeZone(card.input, timezone) } : card;
    if (isZoneNote(message)) { const said = zoneOf(message.text); timezone ??= said.proposalId ? null : said.timezone; }
    if (message.role === 'system' && message.text === AUTOMATION_DISMISSED) return null;
  }
  return null;
}
