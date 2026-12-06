// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-CONVERSATION-HISTORY-001: the contract of an account's conversation history, shared by the browser and the server (pure: no
 * storage, no network, no React).
 *
 * A conversation has its own identity (`cnv_` + 26 base32 characters, minted by the person's browser when it begins), unrelated to any workflow
 * identity. What is kept of it — only while the account's history is on, and always sealed by the server:
 *   - its title: the person's first message, shortened, until they rename it;
 *   - its messages, as the chat showed them, in arrival order (`historical`: never an answer button or an open question in a message);
 *   - its restorable state: the plan as last left (a validated workflow) with its name, whether the Canvas was open, and at most ONE open
 *     authoring question (`SavedClarification`): a missing amount, token, network or destination that FloFi asked for.
 *
 * Never kept: a Review binding, an authorization, a quote, a signing request, a run, an execution continuation or any financial confirmation; a
 * message, title, plan name or question that may hold a private key, secret key or recovery phrase (`holdsSecret`). A restored conversation can therefore
 * not sign, replay or execute anything: every Review is asked again against a fresh simulation.
 */
import type { SemanticWorkflow } from '@defi-workflow-engine/workflow-contracts';
import type { ChatMessage } from './chat-message';
import type { AwaitingAmount } from './amount-shortcuts';
import { historical, mayHoldSecret, storedMessage } from './conversation-persistence';
import { restoredCopilot, type PlanBinding } from './copilot-conversation';

export const CONVERSATION_ID = /^cnv_[a-z2-7]{26}$/;
/** A writer's idempotency reference for one message: its random page nonce and its own message number. */
export const CLIENT_REF = /^[a-z2-7]{26}:[0-9]{1,9}$/;
export const WRITER_NONCE = /^[a-z2-7]{26}$/;
/** The conversation-history disclosure version the person accepts when turning history on (Privacy & memory). */
export const CONVERSATION_NOTICE_VERSION = 1;
/**
 * Technical storage bounds (each documented in RELEASE-CONVERSATION-HISTORY-0042.md): the title as the sidebar shows it; one message as the chat
 * shows it (a Review summary included); the state (the plan's own 256 KiB bound plus its question); one request's batch; and the page sizes of the
 * list and of a title search. None limits how many conversations or messages an account keeps.
 */
export const CONVERSATION_LIMITS = Object.freeze({ titleChars: 80, messageBytes: 65_000, stateBytes: 524_288, appendBatch: 50, page: 50, searchResults: 50,
  searchChars: 80,
  /** One append request's messages, as JSON (under the 1 MB default body of a Server Action, with room for the request's own envelope). */
  appendBytes: 768_000,
  /** One page of a conversation's messages, or of the download, as JSON (well under a hosted function's response limit). */
  pageBytes: 2_000_000 });

const ALPHABET = 'abcdefghijklmnopqrstuvwxyz234567';
/** 26 base32 characters from 130 random bits of the platform's cryptographic generator (browser or server). */
export function randomBase32(): string {
  const bytes = new Uint8Array(17);
  globalThis.crypto.getRandomValues(bytes);
  let out = '', buffer = 0, bits = 0;
  for (const byte of bytes) {
    buffer = (buffer << 8) | byte; bits += 8;
    while (bits >= 5 && out.length < 26) { out += ALPHABET[(buffer >>> (bits - 5)) & 31]; bits -= 5; }
    buffer &= (1 << bits) - 1;
  }
  return out;
}
export const newConversationId = () => `cnv_${randomBase32()}`;

/**
 * Whether text the person wrote may hold a private key, secret key or recovery phrase, for what is KEPT in the account (stricter than the tab's
 * copy): the chat's own rules (`mayHoldSecret`), a Bitcoin private key in its wallet-import form (`WIF`), and twelve consecutive, nearly all
 * distinct word-list-shaped words (3–8 lowercase letters) anywhere in it, as a recovery phrase pasted inside a sentence is — with its numbering
 * dropped whatever its form (`1.`, `2)`, or a bare `3` before each word or on its own line). Erring towards not keeping only means that text is
 * not kept.
 */
const WORDLIKE = /^[a-z]{3,8}$/;
/** A Bitcoin private key in wallet-import format, standing alone: base58, 51 characters from `5`/`9` (uncompressed) or 52 from `K`/`L`/`c` (compressed). */
const WIF = /(?:^|[^1-9A-HJ-NP-Za-km-z])(?:[59][1-9A-HJ-NP-Za-km-z]{50}|[KLc][1-9A-HJ-NP-Za-km-z]{51})(?![1-9A-HJ-NP-Za-km-z])/;
export function holdsSecret(text: string): boolean {
  if (mayHoldSecret(text) || WIF.test(text)) return true;
  const words = text.toLowerCase().replace(/\b\d{1,2}\s*[.):-]/g, ' ').replace(/[,.;:!?"'“”()[\]-]/g, ' ').split(/\s+/)
    .filter(word => word && !/^\d{1,2}$/.test(word));
  // Twelve consecutive word-list-shaped words, nearly all distinct (as a phrase's are; a repeated sentence is not one).
  for (let start = 0; start + 12 <= words.length; start++) {
    const window = words.slice(start, start + 12);
    if (window.every(word => WORDLIKE.test(word)) && new Set(window).size >= 11) return true;
  }
  return false;
}
/** Every string inside a value (keys excluded), for a secret scan of everything kept. */
function strings(value: unknown, out: string[] = [], depth = 0): string[] {
  if (depth > 40) return out;
  if (typeof value === 'string') out.push(value);
  else if (Array.isArray(value)) for (const item of value) strings(item, out, depth + 1);
  else if (value && typeof value === 'object') for (const item of Object.values(value)) strings(item, out, depth + 1);
  return out;
}

/** A title from the person's own words, on one line and at most 80 characters; null when there is nothing to title. */
export function conversationTitleOf(text: string | null | undefined): string | null {
  const one = (text ?? '').replace(/\p{Cc}/gu, ' ').replace(/\s+/g, ' ').trim();
  if (!one) return null;
  return one.length > CONVERSATION_LIMITS.titleChars ? `${one.slice(0, CONVERSATION_LIMITS.titleChars - 1).trimEnd()}…` : one;
}
/** A title that may be kept: the one-line rule, and never text that may hold a private key, secret key or recovery phrase (`mayHoldSecret`). */
export function keptTitle(text: string | null | undefined): string | null {
  const title = conversationTitleOf(text);
  return title && !holdsSecret(text ?? '') && !holdsSecret(title) ? title : null;
}
/**
 * A conversation's automatic title: the first message the person sent that may be kept (a message that may hold a secret is never kept, so it
 * never titles the conversation either); null until there is one.
 */
export function titleOfMessages(messages: readonly { readonly role: string; readonly text: string }[]): string | null {
  for (const message of messages) if (message.role === 'you') { const title = keptTitle(message.text); if (title) return title; }
  return null;
}
/** A title the person wrote (rename): the same rules; an empty one, or one that may hold a secret, is refused. */
export const writableTitle = (value: unknown): string | null => typeof value === 'string' && value.length <= 400 ? keptTitle(value) : null;
/** Case, accents and spacing folded: what a title search compares. */
export const foldTitle = (value: string) => value.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();

/** The sidebar's view of one conversation (never its content). */
export type ConversationHeader = { readonly id: string; readonly title: string; readonly titleCustom: boolean; readonly pinned: boolean;
  readonly createdAt: string; readonly lastActivityAt: string; readonly messageCount: number; readonly stateVersion: number };

/**
 * The one open authoring question a conversation can be reopened on. `message` is FloFi's question as the chat showed it (its answer buttons
 * included); it is re-attached only to a restored conversation whose last message is that same question. The rest is the engine's own state
 * for that question, as `state/flofi-conversation.ts` and `components/copilot-ai.tsx` describe it.
 */
export type SavedClarification = {
  readonly message: ChatMessage;
  /**
   * Review CHAT-3: the person's own message the question answers (their last one before it). It is re-attached only when the restored
   * conversation's last message from the person is that same one, so a newer identical question (its messages kept, its state write failed or
   * held) never brings back an older request.
   */
  readonly after: string;
  /** What the destination and Buy Bitcoin slots were asked against (the plan and the wallet): answered only in that same context. */
  readonly bound?: PlanBinding | null;
  /** The Copilot's open request (`RestorableCopilot`), bound to the plan, wallet and network it was asked against; opaque here. */
  readonly copilot?: unknown;
  /** BTC-NATIVE-001: the Buy Bitcoin question (its own 15-minute validity still applies after a restore). */
  readonly buyBitcoin?: { readonly open: { readonly draft: unknown; readonly field: string; readonly openedAt: number }; readonly awaiting: AwaitingAmount | null } | null;
  /** UX-001: an exact Send waiting for its destination. */
  readonly destination?: { readonly request: string; readonly network: string } | null;
};
export type ConversationState = {
  readonly format: 'flofi.conversation-state.v1';
  /** The plan's name (session identity, as the Editor shows it). */
  readonly name: string;
  /** The workflow identity the conversation was on, and its plan when it has one (validated again on every write and every restore). */
  readonly workflowId: string | null; readonly workflow: SemanticWorkflow | null;
  readonly canvas: { readonly open: boolean };
  readonly clarification: SavedClarification | null;
};
const WORKFLOW_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const record = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
/**
 * Whether anything in a kept question may hold a private key, secret key or recovery phrase: every string of it (the question, the open request,
 * its transcript and slots, an exact Send's request, a Buy Bitcoin draft). An authoring question holds no transaction hash, so nothing of it is
 * exempt.
 */
export function clarificationHoldsSecret(clarification: unknown): boolean {
  return strings(clarification).some(holdsSecret);
}
const utf8Bytes = (text: string) => new TextEncoder().encode(text).length;

/**
 * A message as it is kept: the chat's own historical form (no answer buttons, open question, amount question or focus), and nothing when it
 * may hold a secret or exceeds the message bound (its Review summary is dropped first; its text alone is kept if that fits).
 */
export function keptMessage(message: ChatMessage): ChatMessage | null {
  // Everything the person wrote and everything a model wrote (every field, with the stricter rule: a model may repeat what it was given); FloFi's
  // own copy carries public addresses and transaction hashes, so its text is not scanned (as in the tab's copy).
  if ((message.role === 'you' || message.role === 'ai') && strings(message).some(holdsSecret)) return null;
  const kept = historical(message);
  const fits = (value: ChatMessage) => utf8Bytes(JSON.stringify(value)) <= CONVERSATION_LIMITS.messageBytes;
  if (fits(kept)) return kept;
  const { review: _review, variants, ...rest } = kept; void _review;
  const unreviewed = <T extends { readonly review?: unknown }>(variant: T): Omit<T, 'review'> => { const { review: _dropped, ...other } = variant; void _dropped; return other; };
  const lighter: ChatMessage = variants ? { ...rest, variants: { EN: unreviewed(variants.EN), PT: unreviewed(variants.PT) } } : rest;
  return fits(lighter) ? JSON.parse(JSON.stringify(lighter)) as ChatMessage : null;
}

const BUY_FIELDS: ReadonlySet<unknown> = new Set(['asset', 'source', 'amount', 'recipient']);
const short = (value: unknown, max: number): value is string => typeof value === 'string' && value.length > 0 && value.length <= max;
/**
 * FloFi's question (its own, or the Copilot's) as it may be kept and re-attached: its words, answer buttons and question only (never a Review
 * summary, a step focus, a link or catalog values); null for anything else.
 */
function questionMessage(value: unknown): ChatMessage | null {
  // The message's shape as the chat stores it (`storedMessage`), then its question parts from the value itself, each checked.
  if (!storedMessage(value) || !record(value) || value.role === 'you') return null;
  const textList = (list: unknown) => Array.isArray(list) && list.every(item => typeof item === 'string') ? list as string[] : undefined;
  const raw = value as Record<string, unknown>, variants = record(raw.variants) ? raw.variants : null;
  const part = (from: Record<string, unknown>) => ({ text: from.text as string, options: textList(from.options), question: typeof from.question === 'string' ? from.question : undefined,
    notes: textList(from.notes) });
  const message = { ...raw, ...part(raw), variants: variants && record(variants.EN) && record(variants.PT) ? { EN: part(variants.EN), PT: part(variants.PT) } : undefined } as unknown as ChatMessage;
  const content = (part: { readonly text: string; readonly options?: readonly string[] | undefined; readonly question?: string | undefined; readonly notes?: readonly string[] | undefined }) =>
    ({ text: part.text, ...part.options ? { options: part.options } : {}, ...part.question ? { question: part.question } : {}, ...part.notes ? { notes: part.notes } : {} });
  return JSON.parse(JSON.stringify({ id: message.id, role: message.role, ...content(message), ...message.language ? { language: message.language } : {},
    ...message.fixedLanguage ? { fixedLanguage: true } : {}, ...message.verbatim ? { verbatim: true } : {}, ...message.awaitingAmount ? { awaitingAmount: message.awaitingAmount } : {},
    ...message.variants ? { variants: { EN: content(message.variants.EN), PT: content(message.variants.PT) } } : {} })) as ChatMessage;
}
function bindingOf(value: unknown): PlanBinding | null {
  return record(value) && short(value.workflowId, 128) && typeof value.revision === 'number' && Number.isSafeInteger(value.revision) && short(value.digest, 64)
    && (value.wallet === null || short(value.wallet, 128)) ? { workflowId: value.workflowId, revision: value.revision, digest: value.digest, wallet: value.wallet as string | null } : null;
}
/**
 * The one open authoring question as it may be kept: FloFi's question (`questionMessage`) with the person's message it answers (`after`), the
 * Copilot's request allow-listed exactly as a restore reads it (`restoredCopilot`), and the two other authoring slots (an exact Send's
 * destination, the Buy Bitcoin question) only with the plan binding they were asked against. Anything else is dropped; null when no answerable
 * part remains or anything of it may hold a secret.
 */
export function clarificationShape(value: unknown): SavedClarification | null {
  if (!record(value)) return null;
  const message = questionMessage(value.message);
  // Review CHAT-3: never without the person's message it answers (at most the chat's own input bound, 1,024 characters).
  if (!message || !short(value.after, 1024)) return null;
  const after = value.after;
  const copilot = value.copilot === undefined || value.copilot === null ? null : restoredCopilot(value.copilot)?.saved ?? null;
  const bound = bindingOf(value.bound);
  const destination = bound && record(value.destination) && short(value.destination.request, 500) && short(value.destination.network, 40)
    ? { request: value.destination.request, network: value.destination.network } : null;
  const buy = bound && record(value.buyBitcoin) && record(value.buyBitcoin.open) ? value.buyBitcoin : null, open = buy && record(buy.open) ? buy.open : null;
  const buyBitcoin = buy && open && record(open.draft) && BUY_FIELDS.has(open.field) && typeof open.openedAt === 'number' && Number.isFinite(open.openedAt)
    && (buy.awaiting === null || buy.awaiting === undefined || record(buy.awaiting)) ? { open: { draft: open.draft, field: open.field as string, openedAt: open.openedAt }, awaiting: (buy.awaiting ?? null) as AwaitingAmount | null } : null;
  if (!copilot && !destination && !buyBitcoin) return null;
  const kept: SavedClarification = { message, after, ...copilot ? { copilot } : {}, ...destination || buyBitcoin ? { bound } : {}, buyBitcoin, destination };
  return clarificationHoldsSecret(kept) ? null : kept;
}

/**
 * A state as it may be kept, on write (server) and on restore (browser): the exact format, a bounded name, a well-formed identity, an open/closed
 * Canvas, at most one authoring question (`clarificationShape`; a question that does not qualify is dropped, never kept as it came); never a
 * secret, and never more than the state bound. Answers a clean copy. The plan itself is validated by the caller with the saved-workflow rules
 * (`validateSavedWorkflow`).
 */
export function stateShape(value: unknown): ConversationState | null {
  if (!record(value) || value.format !== 'flofi.conversation-state.v1') return null;
  if (typeof value.name !== 'string' || !value.name.trim() || value.name.length > 80 || holdsSecret(value.name)) return null;
  if (value.workflowId !== null && (typeof value.workflowId !== 'string' || !WORKFLOW_ID.test(value.workflowId))) return null;
  if (value.workflow !== null && !record(value.workflow)) return null;
  if (!record(value.canvas) || typeof value.canvas.open !== 'boolean') return null;
  const state: ConversationState = { format: 'flofi.conversation-state.v1', name: value.name, workflowId: value.workflowId as string | null,
    workflow: value.workflow as SemanticWorkflow | null, canvas: { open: value.canvas.open },
    clarification: value.clarification === null || value.clarification === undefined ? null : clarificationShape(value.clarification) };
  return utf8Bytes(JSON.stringify(state)) > CONVERSATION_LIMITS.stateBytes ? null : state;
}

/**
 * One conversation as an export (Privacy & memory → Download): everything kept of it, opened — its title and whether the person wrote it, when it
 * was pinned, its times (created, last activity, last change), message count and state version, every message as kept (with when it was kept and
 * its writer reference, `<page nonce>:<number>`) and its restorable state (the plan, the Canvas, the open question).
 */
export type ConversationExport = { readonly id: string; readonly title: string; readonly titleCustom: boolean; readonly pinnedAt: string | null;
  readonly createdAt: string; readonly lastActivityAt: string; readonly updatedAt: string; readonly messageCount: number; readonly stateVersion: number;
  readonly messages: readonly { readonly at: string; readonly ref: string; readonly message: ChatMessage }[]; readonly state: ConversationState | null };
