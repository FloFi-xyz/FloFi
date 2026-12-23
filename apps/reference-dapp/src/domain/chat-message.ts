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
export const automationZoneNote = (timezone: string): string => `${ZONED}${timezone}`;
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
    if (isZoneNote(message)) { const chosen = message.text.slice(ZONED.length); timezone ??= validTimeZone(chosen) ? chosen : null; }
    if (message.role === 'system' && message.text === AUTOMATION_DISMISSED) return null;
  }
  return null;
}
