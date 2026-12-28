// SPDX-License-Identifier: AGPL-3.0-only
'use client';
import { useSyncExternalStore } from 'react';
import type { SemanticWorkflow } from '@defi-workflow-engine/workflow-contracts';
import type { ChatMessage } from '../domain/chat-message';
import { CONVERSATION_ID, foldTitle, keptTitle, newConversationId, titleOfMessages, type ConversationHeader, type SavedClarification, type SavedPerpsContext } from '../domain/conversation-history';
import type { RestoredThread } from '../state/flofi-conversation';

/**
 * APPV2 "Recentes": the person's conversations, for the sidebar — one list, one source per entry.
 *
 * A conversation has its own identity (`cnv_…`), minted when it begins, unrelated to any workflow; the chat's thread is keyed by it
 * (`state/conversation-binding.ts`). It is listed from the first message the person sends, whatever FloFi did with it; its title is that message
 * until they rename it; pinned ones first, the rest by latest activity.
 *
 * Each entry is either
 *   - kept in the account's history (`persisted`): the server is its source (`appv2/conversation-sync.ts` writes it, only while the person's
 *     history is on); its title, pin and deletion are server writes, and reopening it reads it back; or
 *   - of this visit only: page memory, with the plan and messages as they last stood here (a guest, or history off). A reload forgets it.
 *
 * Nothing here is financial: no run, execution record or saved plan is listed, and reopening a conversation never simulates, reviews or signs.
 */
export type RecentConversation = {
  readonly id: string; readonly title: string; readonly titleCustom: boolean; readonly pinned: boolean;
  /** Latest activity (ms) and how many messages it held when last seen. */
  readonly at: number; readonly messages: number;
  /** Kept in the account's history (the server is its source). */
  readonly persisted: boolean;
  /** This visit's copy: the plan and its name, whether the Canvas was open, and the messages (memory entries; the server holds a kept one's). */
  readonly workflow: SemanticWorkflow | null; readonly workflowId: string | null; readonly name: string; readonly canvasOpen: boolean;
  readonly thread: readonly ChatMessage[] | null;
  readonly threadScope?: string | null;
  readonly perps?: SavedPerpsContext | null;
  readonly perpsClarification?: SavedClarification | null;
};
/** `available`: history can be kept; `erasable`: it can at least be turned off and deleted; `kept`: how many the account keeps (server count). */
export type HistoryStatus = { readonly available: boolean; readonly erasable: boolean; readonly signedIn: boolean; readonly enabled: boolean; readonly kept: number | null };
type State = {
  readonly entries: readonly RecentConversation[];
  /** The conversation the chat is now (minted before its first message). */
  readonly current: string;
  readonly status: HistoryStatus;
  /** Another account signed in to this browser: this page, loaded for the previous one, keeps nothing more until it is loaded again. */ readonly accountChanged?: true;
  /** The account history's next page, when there is one. */
  readonly next: string | null;
};
const OFF: HistoryStatus = { available: false, erasable: false, signedIn: false, enabled: false, kept: null };
/** This tab's pointer to the conversation a reload continues. */
export const ACTIVE_CONVERSATION_KEY = 'flofi:active-conversation';
// A reload can resume this tab's draft. A named history reopen starts independently, and so does a new visit, unless it continues the account's
// last workflow (`visit-recovery.ts`), never one another tab shows.
function initialConversation() {
  try {
    const id = sessionStorage.getItem(ACTIVE_CONVERSATION_KEY);
    if (id && CONVERSATION_ID.test(id) && !new URLSearchParams(location.search).has('c') &&
        performance.getEntriesByType('navigation').some(entry => (entry as PerformanceNavigationTiming).type === 'reload')) return id;
  } catch { /* storage optional */ }
  return newConversationId();
}
let state: State = { entries: [], current: initialConversation(), status: OFF, next: null };
const SERVER: State = { entries: [], current: 'cnv_aaaaaaaaaaaaaaaaaaaaaaaaaa', status: OFF, next: null };
/** Conversations read back from the account's history, handed once to the chat when it opens them (`takeRestoredThread`). */
const restoring = new Map<string, { readonly scope: string | null; readonly thread: RestoredThread }>();
/** Conversations the person deleted in this visit, by how many messages they had: shown again only if something new is said in them. */
const deleted = new Map<string, number>();
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
const set = (next: State) => { state = next; for (const listener of listeners) listener(); };

/** Pinned first; within each group, the most recently active first. */
export const ordered = (list: readonly RecentConversation[]) => [...list].sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.at - a.at);
const put = (entry: RecentConversation) => ordered([entry, ...state.entries.filter(item => item.id !== entry.id)]);

export const conversationsState = () => state;
export const useConversations = () => useSyncExternalStore(subscribe, () => state, () => SERVER);
export const currentConversation = () => state.current;
/** The title of a conversation: the person's own first message that may be kept (never one that may hold a secret), on one line. */
export function conversationTitle(messages: readonly { readonly role: string; readonly text: string }[]): string | null {
  return titleOfMessages(messages);
}
/** Whether a workflow holds a real step (the untouched draft and its placeholders are not a plan). */
export const hasPlan = (workflow: { readonly nodes: readonly { readonly actionType: string }[] }) => workflow.nodes.some(node => !node.actionType.startsWith('mock-'));

/**
 * Which conversation is shown is decided here, once per document, not in the V2 shell: the shell is mounted again when the page moves between /app and
 * the pages outside it (/approve), so its own memory would forget that the address was already read, or which reopen is the person's latest.
 *   - The conversation the address named when the page loaded (`?c=`) is reopened at most once (`takeAddressConversation`), and never after the
 *     person chose another conversation: that choice takes the address too.
 *   - A reopen still reading the account's history applies only while it is the person's latest choice (`chooseConversation`): New conversation,
 *     another reopen or a new workflow supersede it, so a late read never brings an older conversation back.
 */
let addressTaken = false;
let choice = 0;
/** True only for the first read of the address in this document (the page-load reopen); every later read is not a reopen. */
export function takeAddressConversation(): boolean {
  if (addressTaken) return false;
  addressTaken = true;
  return true;
}
/** Whether the address was already read or superseded (from then on, an address naming another conversation than the one shown is stale). */
export const addressConversationTaken = () => addressTaken;
/** The person chose the conversation shown (New conversation, a reopen): it supersedes the page-load address and any reopen still reading. */
export function chooseConversation(): number {
  addressTaken = true;
  return ++choice;
}
/** Whether `request` (a `chooseConversation` result) is still the person's latest choice. */
export const latestConversationChoice = (request: number) => request === choice;
/** A new conversation begins (the workspace's own "new" actions call it through the binding): a new identity, nothing listed yet. */
export function renewConversation(): void { chooseConversation(); set({ ...state, current: newConversationId() }); }
/** The chat now shows `id` (reopened from Recentes, or read back on a reload). */
export function showConversation(id: string): void { if (CONVERSATION_ID.test(id) && id !== state.current) set({ ...state, current: id }); }
/** Hands the chat a conversation read back from the account's history, once. */
export function takeRestoredThread(id: string, scope: string | null = null): RestoredThread | null {
  const restored = restoring.get(id);
  if (restored?.scope === scope) { restoring.delete(id); return restored.thread; }
  const entry = state.entries.find(item => item.id === id && (item.threadScope ?? null) === scope);
  return entry?.thread ? { messages: entry.thread, clarification: entry.perpsClarification ?? null, ...entry.perps ? { perps: entry.perps } : {} } : null;
}
export function offerRestoredThread(id: string, thread: RestoredThread, scope: string | null = null): void { restoring.set(id, { scope, thread }); }

/**
 * Records the conversation shown, once the person has said something in it: its title (their first message, unless they renamed it), its latest
 * activity (something new said, or its plan changed) and this visit's copy of it. Never throws.
 */
export function rememberConversation(input: { readonly id: string; readonly workflow: SemanticWorkflow; readonly name: string; readonly messages: readonly ChatMessage[];
  readonly canvasOpen: boolean; readonly threadScope?: string | null; readonly perps?: SavedPerpsContext | null; readonly perpsClarification?: SavedClarification | null }, now: number): void {
  const title = conversationTitle(input.messages);
  if (!title || !CONVERSATION_ID.test(input.id)) return;
  const gone = deleted.get(input.id);
  if (gone !== undefined) { if (input.messages.length <= gone) return; deleted.delete(input.id); }
  const known = state.entries.find(item => item.id === input.id);
  const planned = hasPlan(input.workflow) ? input.workflow : null;
  if (known && known.thread === input.messages && known.workflow === planned && known.name === input.name && known.canvasOpen === input.canvasOpen &&
    (known.perps ?? null) === (input.perps ?? null) && known.threadScope === input.threadScope) return;
  const active = !known || known.messages !== input.messages.length || (known.workflow?.revision ?? -1) !== (planned?.revision ?? -1);
  set({ ...state, entries: put({ id: input.id, title: known?.titleCustom ? known.title : known?.title ?? title, titleCustom: known?.titleCustom ?? false,
    pinned: known?.pinned ?? false, at: active ? now : known.at, messages: input.messages.length, persisted: known?.persisted ?? false, workflow: planned,
    workflowId: input.workflow.workflowId, name: input.name, canvasOpen: input.canvasOpen, thread: input.messages,
    ...input.threadScope !== undefined ? { threadScope: input.threadScope } : {}, ...input.perps ? { perps: input.perps } : {},
    ...input.perpsClarification ? { perpsClarification: input.perpsClarification } : {} }) });
}
/** The account's history as the server listed it, merged with this visit's entries (a kept one is the server's; this visit's copy is kept). */
export function receiveServerList(items: readonly ConversationHeader[], next: string | null, append = false): void {
  const local = new Map(state.entries.map(item => [item.id, item]));
  const server = items.filter(item => !deleted.has(item.id)).map(item => {
    const mine = local.get(item.id);
    return { id: item.id, title: item.title, titleCustom: item.titleCustom, pinned: item.pinned, at: Math.max(Date.parse(item.lastActivityAt), mine?.at ?? 0),
      messages: Math.max(item.messageCount, mine?.messages ?? 0), persisted: true, workflow: mine?.workflow ?? null, workflowId: mine?.workflowId ?? null,
      name: mine?.name ?? 'Your Workflow', canvasOpen: mine?.canvasOpen ?? false, thread: mine?.thread ?? null,
      ...mine?.threadScope !== undefined ? { threadScope: mine.threadScope } : {}, ...mine?.perps ? { perps: mine.perps } : {},
      ...mine?.perpsClarification ? { perpsClarification: mine.perpsClarification } : {} };
  });
  const ids = new Set(server.map(item => item.id));
  // A kept conversation the server no longer lists (deleted on another device) leaves; this visit's own and the current one stay.
  const kept = state.entries.filter(item => !ids.has(item.id) && (!item.persisted || append || item.id === state.current));
  set({ ...state, entries: ordered([...server, ...kept]), next });
}
export function setHistoryStatus(status: HistoryStatus): void {
  const was = state.status;
  if (status.available === was.available && status.erasable === was.erasable && status.signedIn === was.signedIn && status.enabled === was.enabled && status.kept === was.kept) return;
  set({ ...state, status });
}
/** Nobody is signed in any more (the server said so): the account's kept conversations are not listed. The one on screen stays, and so does what this visit never kept. */
export function dropKept(): void {
  if (state.entries.some(item => item.persisted && item.id !== state.current)) set({ ...state, entries: state.entries.filter(item => !item.persisted || item.id === state.current), next: null });
}
export function markAccountChanged(): void { if (!state.accountChanged) set({ ...state, accountChanged: true }); }
/** A conversation is now kept in the account's history (its first write was accepted). */
export function markPersisted(id: string): void {
  const entry = state.entries.find(item => item.id === id);
  if (entry && !entry.persisted) set({ ...state, entries: put({ ...entry, persisted: true }) });
}
/** Local part of a rename (the caller writes a kept one to the server first). An empty title, or one that may hold a secret, changes nothing. */
export function applyTitle(id: string, title: string): boolean {
  const next = keptTitle(title), entry = state.entries.find(item => item.id === id);
  if (!next || !entry || entry.title === next && entry.titleCustom) return false;
  set({ ...state, entries: put({ ...entry, title: next, titleCustom: true }) });
  return true;
}
export function applyPinned(id: string, pinned: boolean): void {
  const entry = state.entries.find(item => item.id === id);
  if (entry && entry.pinned !== pinned) set({ ...state, entries: put({ ...entry, pinned }) });
}
/** Removes a conversation from the list (the caller deletes a kept one on the server first). Answers the entry it was. */
export function removeConversation(id: string): RecentConversation | null {
  const entry = state.entries.find(item => item.id === id) ?? null;
  if (!entry) return null;
  deleted.set(id, entry.messages);
  restoring.delete(id);
  set({ ...state, entries: state.entries.filter(item => item.id !== id) });
  return entry;
}
/** This visit's conversations that are not kept in the account's history (what a guest may keep after signing in). */
export const visitConversations = () => state.entries.filter(item => !item.persisted && item.thread && item.thread.some(message => message.role === 'you'));
/** Title search over this visit's entries (the account's history is searched by the server). */
export const localMatches = (query: string) => { const wanted = foldTitle(query); return wanted ? state.entries.filter(item => foldTitle(item.title).includes(wanted)) : state.entries; };
/** Only for tests: a clean store. */
export function forgetRecentConversations() { restoring.clear(); deleted.clear(); addressTaken = false; choice = 0; set({ entries: [], current: newConversationId(), status: OFF, next: null }); }
