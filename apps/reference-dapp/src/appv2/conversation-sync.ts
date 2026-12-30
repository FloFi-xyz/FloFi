// SPDX-License-Identifier: AGPL-3.0-only
'use client';
import type { SemanticWorkflow } from '@defi-workflow-engine/workflow-contracts';
import type { ChatMessage } from '../domain/chat-message';
import { CONVERSATION_ID, CONVERSATION_LIMITS, keptMessage, randomBase32, stateShape, type ConversationExport, type ConversationState,
  type SavedClarification } from '../domain/conversation-history';
import { appendConversationMessages, conversationHistoryOpening, createConversationRecord, deleteAllConversations, deleteConversationRecord, exportConversations,
  listConversations, pinConversationRecord, renameConversationRecord, saveConversationState, searchConversations,
  setConversationHistory } from '../app/conversation-action';
import { pageRead } from '../app/page-reads';
import { V2_VISIT_STORAGE_KEY } from '../domain/conversation-persistence';
import { dropKept, markAccountChanged, applyPinned, applyTitle, conversationsState, conversationTitle, hasPlan, markPersisted, offerRestoredThread, receiveServerList, removeConversation,
  setHistoryStatus, visitConversations, type RecentConversation } from './recents';

/**
 * APPV2 — the account's conversation history, kept in step with the chat (BUILD-FLOFI-CONVERSATION-HISTORY-001).
 *
 * Writes happen only while the person's history is on, and only for the conversation the chat shows: its first message that may be kept
 * creates it (its own id, minted in this browser), every later message is appended under this page's writer reference (`<nonce>:<message
 * number>`: a retry is never kept twice, and another device's messages interleave without loss), in requests of bounded size, and its restorable
 * state (the plan, its name, the Canvas open or closed, and at most one open authoring question) is replaced by compare-and-set. Calls made while
 * a write runs are folded into one more write of the NEWEST snapshot.
 *
 * Never undone silently: a conversation deleted in this visit is never written again (`erased`); a conversation that already existed in this
 * visit when the person turned history on is kept only if they choose to (`unconsented`, Privacy & memory → Keep them); after a state conflict,
 * another device's newer state stands and this page writes no state for that conversation until it is read again; after a reopen, no state is
 * written until the Editor shows the plan that was read. Nothing here simulates, reviews, signs or executes.
 */
type Upload = {
  writer: string; base: number; sent: Set<number>; created: boolean; createTried: boolean; stateVersion: number; stateJson: string | null;
  writing: Promise<void> | null; again: boolean; latest: ConversationSnapshot | null;
  /** Another device wrote a newer state: this page writes none for this conversation until it is read again. */
  stateHeld: boolean;
  /**
   * Final review (DP-1): something was said in it while history was off. Its open question is then never kept in this visit: the question's own
   * text (the message it answers, the Copilot's request) may hold what was said then, which is never written.
   */
  quiet: boolean;
  /** After a reopen: the plan that was read, until the Editor shows it. */
  awaiting: { readonly workflowId: string | null; readonly revision: number | null } | null;
};
const uploads = new Map<string, Upload>();
const freshUpload = (): Upload => ({ writer: randomBase32(), base: 0, sent: new Set(), created: false, createTried: false, stateVersion: 0, stateJson: null,
  writing: null, again: false, latest: null, stateHeld: false, quiet: false, awaiting: null });
const uploadOf = (id: string): Upload => {
  let upload = uploads.get(id);
  if (!upload) { upload = freshUpload(); uploads.set(id, upload); }
  return upload;
};
/** Conversations deleted in this visit (one, or all): never written again, whatever arrives later. */
const erased = new Set<string>();
/** Conversations of this visit that existed when the person turned history on: kept only on their explicit choice. */
const unconsented = new Set<string>();
/** Conversations of this visit in which the person has said something (whether or not history was on). */
const spoken = new Set<string>();
/**
 * The FloFi account this page was loaded for (its opaque scope, `server/conversation-scope.ts`): every write and deletion names it, and the server
 * refuses one whose account is no longer the request's (ACCOUNT_SESSION_CHANGED: another tab signed in to another account). After that refusal
 * this page writes nothing more, and a deletion here never reports success for the other account's history.
 */
let pageScope: string | null = null, sessionChanged = false;
export function bindConversationScope(scope: string | null): void { pageScope = scope; }
/** The account a read names. A page loaded signed out names none: whoever signs in gets a new document. */
const scopeArgument = (): readonly [] | readonly [string] => pageScope === null ? [] : [pageScope];
/** When this page module started: a choice made after it is a choice made in this visit. */
const PAGE_START = Date.now(), CLOCK_MARGIN_MS = 5 * 60_000;
/** What the chat shows now, for the conversation it shows. */
export type ConversationSnapshot = { readonly id: string; readonly messages: readonly ChatMessage[]; readonly workflow: SemanticWorkflow; readonly name: string;
  readonly canvasOpen: boolean; readonly clarification: SavedClarification | null; readonly perps?: ConversationState['perps'] | null; readonly scope?: string | null };

let refreshing: Promise<void> | null = null;
/** When the last read began, and whether one ever answered (until then this page does not know who is signed in). */
let refreshedAt = 0, answered = false;
/** The last read could not be made or finished: what is kept is not known to be missing, and nobody is known to be signed out. */
let unread = false;
/** How old the account's list may be before a move inside the page reads it again (MASTER-003 P13). */
export const HISTORY_FRESH_MS = 60_000;
/**
 * Reads whether history can be kept here and the person's choice, then the first page of their conversations. When it turns on in this visit
 * (here or on another device), this visit's earlier conversations are left for the person's own choice — also when this page never read it off
 * (its first read failed, or history was not yet available here): a choice recorded after this page began counts as made in this visit (erring
 * towards "earlier"). `fresh`: a read that starts after the caller's change (one already in flight may predate it).
 */
export function refreshHistory(fresh = false): Promise<void> {
  // Final review (security, DP-3): a page whose account changed elsewhere reads no other account's history either.
  if (sessionChanged) return Promise.resolve();
  if (fresh && refreshing) return refreshing.then(() => refreshHistory());
  if (!refreshing) refreshedAt = Date.now();
  refreshing ??= (async () => {
    try {
      // V2-QA-008: the status and the first page in one round trip (the list is read only where history is available).
      // P10: the account this page was loaded for is named, so another one signed in from another tab is never listed here.
      const { status, first } = await pageRead('conversations', () => conversationHistoryOpening(...scopeArgument()), pageScope ?? undefined), before = conversationsState().status;
      if (status.accountChanged) { stopWriting('ACCOUNT_SESSION_CHANGED'); return; }
      // P10: a choice that could not be read is not a choice to keep nothing: what this page knew stands (the server decides every write anyway), and it is asked again.
      if (status.unread) { refreshedAt = 0; unread = true; return; }
      answered = true; unread = Boolean(status.available && first && !first.ok);
      // A page loaded for an account that is told nobody is signed in (its session could not be read, or ended): asked again on the next move.
      if (pageScope !== null && !status.signedIn) { refreshedAt = 0; dropKept(); }
      const choseInThisVisit = status.changedAt !== null && Date.parse(status.changedAt) >= PAGE_START - CLOCK_MARGIN_MS;
      if (status.enabled && !before.enabled && (before.signedIn && before.erasable || choseInThisVisit)) markEarlier();
      setHistoryStatus({ available: status.available, erasable: status.erasable, signedIn: status.signedIn, enabled: status.enabled, kept: status.kept });
      if (!status.available || !first) return;
      if (first.ok) receiveServerList(first.value.items, first.value.next); else refreshedAt = 0;
    // The sidebar keeps this visit's list; the next move inside the page asks again.
    } catch { refreshedAt = 0; unread = true; } finally { refreshing = null; }
  })();
  return refreshing;
}
/** Whether the server has said who is signed in and what they keep: before that, nothing here is known to be missing. */
export const historyAnswered = (): boolean => answered;
/** KAN-154: whether the last read failed, which is never the same as a session that ended (that one is answered). */
export const historyUnread = (): boolean => unread;
/** The same read, only when the last one failed or an account's list is older than `HISTORY_FRESH_MS` (a guest signs in with a new document, which reads it). */
export function refreshStaleHistory(): Promise<void> {
  const account = pageScope !== null || conversationsState().status.signedIn;
  return (!answered || account) && Date.now() - refreshedAt >= HISTORY_FRESH_MS ? refreshHistory() : Promise.resolve();
}
/** The list is read beside this page's writes, no longer in turn with them (MASTER-003 P13): one still being read when a write lands may predate it, so it is read once more. */
const listChanged = () => { if (refreshing) void refreshHistory(true); };
function markEarlier(): void {
  for (const entry of conversationsState().entries) if (!entry.persisted) unconsented.add(entry.id);
  for (const id of spoken) if (!uploads.get(id)?.created) unconsented.add(id);
}
export async function loadMoreConversations(): Promise<void> {
  const next = conversationsState().next;
  if (!next || sessionChanged) return;
  const listed = await listConversations(next, ...scopeArgument()).catch(() => null);
  if (listed?.ok) receiveServerList(listed.value.items, listed.value.next, true); else if (listed) stopWriting(listed.code);
}
/** Kept conversations whose title matches (searched by the server, which opens only titles); empty when nothing is kept here. */
export async function searchKept(query: string): Promise<readonly string[]> {
  if (sessionChanged || !conversationsState().status.available || !query.trim()) return [];
  const found = await searchConversations(query.slice(0, CONVERSATION_LIMITS.searchChars), ...scopeArgument()).catch(() => null);
  if (!found?.ok) { if (found) stopWriting(found.code); return []; }
  receiveServerList(found.value, conversationsState().next, true);
  return found.value.map(item => item.id);
}

const stopWriting = (code: string) => {
  // Another account signed in (another tab): this page, loaded for the previous one, writes and deletes nothing more and reads no other list.
  if (code === 'ACCOUNT_SESSION_CHANGED') { sessionChanged = true; markAccountChanged(); return; }
  if (code === 'CONVERSATION_HISTORY_DISABLED' || code === 'CONVERSATIONS_UNAVAILABLE' || code === 'ACCOUNT_SESSION_REQUIRED') void refreshHistory();
};
function stateOf(snapshot: ConversationSnapshot): ConversationState | null {
  const planned = hasPlan(snapshot.workflow);
  // The clean copy the server keeps too (`stateShape`): a question that does not qualify, or may hold a secret, is dropped and the plan still kept.
  return stateShape({ format: 'flofi.conversation-state.v1', name: snapshot.name.trim().slice(0, 80) || 'Your Workflow', workflowId: snapshot.workflow.workflowId,
    workflow: planned ? snapshot.workflow : null, canvas: { open: snapshot.canvasOpen }, clarification: snapshot.clarification, perps: snapshot.perps });
}
/**
 * Messages as they are kept (`keptMessage`), in requests of at most `appendBatch` messages and `appendBytes` of JSON. A message that is not kept
 * (it may hold a secret) is never sent; its number is still marked done.
 */
export function messageBatches(messages: readonly ChatMessage[], writer: string): { readonly ids: readonly number[]; readonly items: readonly { readonly ref: string; readonly message: ChatMessage }[] }[] {
  const out: { ids: number[]; items: { ref: string; message: ChatMessage }[] }[] = [];
  let current = { ids: [] as number[], items: [] as { ref: string; message: ChatMessage }[] }, bytes = 0;
  for (const message of messages) {
    const kept = keptMessage(message), size = kept ? new TextEncoder().encode(JSON.stringify(kept)).length + 64 : 0;
    if (kept && current.items.length && (current.items.length >= CONVERSATION_LIMITS.appendBatch || bytes + size > CONVERSATION_LIMITS.appendBytes)) {
      out.push(current); current = { ids: [], items: [] }; bytes = 0;
    }
    current.ids.push(message.id);
    if (kept) { current.items.push({ ref: `${writer}:${message.id}`, message: kept }); bytes += size; }
  }
  if (current.ids.length) out.push(current);
  return out;
}

/**
 * Review CHAT-4: the one write the V2 shell has scheduled for the conversation shown (its Recentes entry and `syncConversation`), run a moment
 * after the render that asked for it. A newer one for the same conversation replaces it (it holds everything); one for another conversation, or
 * the person leaving the page, runs it at once (`flushConversationSync`) instead of dropping it, so what was said just before leaving a
 * conversation is still written. A conversation deleted meanwhile drops it (`deleteRecent`).
 */
let scheduled: { readonly id: string; readonly run: () => void; readonly timer: ReturnType<typeof setTimeout> } | null = null;
export function scheduleConversationSync(id: string, run: () => void, delay: number): void {
  if (scheduled && scheduled.id !== id) flushConversationSync();
  // The one it replaces never runs (its timer is cleared); the timer that fires is always the scheduled one's.
  if (scheduled) clearTimeout(scheduled.timer);
  scheduled = { id, run, timer: setTimeout(flushConversationSync, delay) };
}
/** Runs the scheduled write now, if there is one (once: its timer then does nothing). */
export function flushConversationSync(): void {
  const due = scheduled;
  if (!due) return;
  scheduled = null; clearTimeout(due.timer);
  due.run();
}

/** Writes what is new of the conversation shown (only while the person's history is on). Calls made while one runs fold into one more write of the newest. */
export async function syncConversation(snapshot: ConversationSnapshot): Promise<void> {
  if (!CONVERSATION_ID.test(snapshot.id) || snapshot.scope !== undefined && snapshot.scope !== pageScope) return;
  if (snapshot.messages.some(message => message.role === 'you')) spoken.add(snapshot.id);
  if (sessionChanged || erased.has(snapshot.id)) return;
  if (!conversationsState().status.enabled) {
    // A page loaded for an account whose session cannot be read now: what is said waits for it. Only an account that says its history is off drops it.
    if (pageScope !== null && !conversationsState().status.signedIn) return;
    // History off: nothing is written, and what is said now is never written later either (turning it on again keeps only what follows).
    const kept = uploads.get(snapshot.id);
    if (kept?.created) for (const message of snapshot.messages) if (message.id >= kept.base && !kept.sent.has(message.id)) { kept.sent.add(message.id); kept.quiet = true; }
    return;
  }
  const upload = uploadOf(snapshot.id);
  if (!upload.created && unconsented.has(snapshot.id)) return;
  upload.latest = snapshot;
  if (upload.writing) { upload.again = true; return; }
  upload.writing = write(snapshot, upload).catch(() => { /* a later change retries */ });
  try { await upload.writing; } finally {
    upload.writing = null;
    const next = upload.latest;
    if (upload.again && next && uploads.get(next.id) === upload) { upload.again = false; void syncConversation(next); }
  }
}
async function write(snapshot: ConversationSnapshot, upload: Upload): Promise<void> {
  const id = snapshot.id, scope = snapshot.scope ?? pageScope;
  const live = () => pageScope === scope && uploads.get(id) === upload && !erased.has(id) && conversationsState().status.enabled;
  if (!upload.created) {
    const title = conversationTitle(snapshot.messages);
    if (!title) return;
    upload.createTried = true;
    const created = await createConversationRecord(id, title, scope);
    if (!created.ok) { stopWriting(created.code); return; }
    // Deleted while it was being created: the deletion stands.
    if (erased.has(id)) { await deleteConversationRecord(id, scope).catch(() => null); return; }
    if (pageScope !== scope) return;
    upload.created = true; markPersisted(id); listChanged();
  }
  const pending = snapshot.messages.filter(message => message.id >= upload.base && !upload.sent.has(message.id));
  for (const batch of messageBatches(pending, upload.writer)) {
    if (!live()) return;
    if (batch.items.length) {
      const appended = await appendConversationMessages(id, batch.items, scope);
      if (!appended.ok) {
        // Refused because history is off (turned off elsewhere): these messages were said while it was off and are never kept later.
        if (appended.code === 'CONVERSATION_HISTORY_DISABLED') for (const message of pending) { upload.sent.add(message.id); upload.quiet = true; }
        stopWriting(appended.code); return;
      }
    }
    for (const message of batch.ids) upload.sent.add(message);
  }
  if (!live() || upload.stateHeld) return;
  // After a reopen, the state is written only once the Editor shows the plan that was read (never another conversation's plan under this one).
  if (upload.awaiting) {
    const { workflowId, revision } = upload.awaiting;
    if (workflowId !== null && (snapshot.workflow.workflowId !== workflowId || revision !== null && snapshot.workflow.revision !== revision)) return;
    upload.awaiting = null;
  }
  const state = stateOf(upload.quiet ? { ...snapshot, clarification: null, perps: null } : snapshot), json = state ? JSON.stringify(state) : null;
  if (!state || json === upload.stateJson) return;
  const saved = await saveConversationState(id, state, upload.stateVersion, scope);
  if (saved.ok) { upload.stateVersion = saved.value.stateVersion; upload.stateJson = json; }
  else if (saved.code === 'CONVERSATION_STATE_CONFLICT') upload.stateHeld = true;
  else stopWriting(saved.code);
}

/**
 * A kept conversation read back for the chat, page by page: its messages and question are handed over once; this page writes after what it read,
 * and its state only once the plan read is shown.
 */
/**
 * BUILD-FLOFI-TOKEN-SELECTOR-WORKSPACE-001 (P05): one page of a kept conversation through the GET route `/api/conversations/read`, outside the
 * page's Server Action queue (behind which a reopen waited up to a minute). The same request for the same page is shared, never sent twice; a
 * stalled read ends. Any failure is a closed code, read by the caller exactly as the action's refusals were.
 */
type ConversationPage = Awaited<ReturnType<typeof import('../app/conversation-action').readConversationRecord>>;
const pageReads = new Map<string, Promise<ConversationPage>>();
export function readConversationPage(id: string, after: number, scope: string | null): Promise<ConversationPage> {
  const key = `${scope ?? ''}|${id}|${after}`, shared = pageReads.get(key);
  if (shared) return shared;
  const read = fetch(`/api/conversations/read?id=${encodeURIComponent(id)}&after=${after}`, { method: 'GET', cache: 'no-store', credentials: 'same-origin',
    signal: AbortSignal.timeout(30_000), headers: scope ? { 'x-flofi-conversation-scope': scope } : {} })
    .then(async response => {
      const body = await response.json().catch(() => null) as ConversationPage | null;
      return body && typeof body === 'object' && typeof body.ok === 'boolean' ? body : { ok: false as const, code: 'CONVERSATIONS_REQUEST_FAILED' };
    }, () => ({ ok: false as const, code: 'CONVERSATIONS_REQUEST_FAILED' }))
    .finally(() => { if (pageReads.get(key) === read) pageReads.delete(key); });
  pageReads.set(key, read);
  return read;
}

export async function readKept(id: string, isCurrent: () => boolean = () => true): Promise<ConversationState | null | 'MISSING'> {
  const scope = pageScope, current = () => isCurrent() && !sessionChanged && pageScope === scope && !erased.has(id);
  if (!current()) return 'MISSING';
  // Reopening quickly can race the write flushed when this conversation was left. Read the resulting state and version.
  for (let writing = uploads.get(id)?.writing; writing; writing = uploads.get(id)?.writing) {
    await writing;
    if (!current()) return 'MISSING';
  }
  const messages: ChatMessage[] = [];
  let after = 0, state: ConversationState | null = null, stateVersion = 0;
  for (let pages = 0; pages < 10_000; pages++) {
    const read = await readConversationPage(id, after, scope).catch(() => null);
    if (!current()) return 'MISSING';
    if (!read?.ok) return 'MISSING';
    messages.push(...read.value.messages);
    if (after === 0) { state = read.value.state; stateVersion = read.value.stateVersion; }
    if (read.value.next === null) break;
    after = read.value.next;
  }
  offerRestoredThread(id, { messages, clarification: state?.clarification ?? null, ...state?.perps ? { perps: state.perps } : {} }, scope);
  unconsented.delete(id);
  uploads.set(id, { ...freshUpload(), base: messages.length ? Math.max(...messages.map(message => message.id)) + 1 : 0, created: true, createTried: true, stateVersion,
    stateJson: state ? JSON.stringify(state) : null, awaiting: state ? { workflowId: state.workflowId, revision: state.workflow?.revision ?? null } : null });
  return state;
}

/** Rename, pin and delete: a kept conversation on the server first (nothing changes here if it refuses), this visit's one here. */
export async function renameRecent(entry: RecentConversation, title: string): Promise<boolean> {
  if (entry.persisted) { const done = await renameConversationRecord(entry.id, title, pageScope).catch(() => null); if (!done?.ok) { if (done) stopWriting(done.code); return false; } listChanged(); }
  return applyTitle(entry.id, title);
}
export async function pinRecent(entry: RecentConversation, pinned: boolean): Promise<boolean> {
  if (entry.persisted) { const done = await pinConversationRecord(entry.id, pinned, pageScope).catch(() => null); if (!done?.ok) { if (done) stopWriting(done.code); return false; } listChanged(); }
  applyPinned(entry.id, pinned);
  return true;
}
/** Deletes a conversation: on the server whenever it may exist there (kept, or a create was attempted), and never written again in this visit. */
export async function deleteRecent(entry: RecentConversation): Promise<boolean> {
  erased.add(entry.id);
  if (entry.persisted || uploads.get(entry.id)?.createTried) {
    const done = await deleteConversationRecord(entry.id, pageScope).catch(() => null);
    if (!done?.ok && done?.code !== 'CONVERSATION_NOT_FOUND') { if (done) stopWriting(done.code); erased.delete(entry.id); return false; }
  }
  removeConversation(entry.id);
  uploads.delete(entry.id);
  // Review CHAT-4: its scheduled write goes with it (run later, it would list the deleted conversation again).
  if (scheduled?.id === entry.id) { clearTimeout(scheduled.timer); scheduled = null; }
  return true;
}

/** Privacy & memory: the person's choice. Turning it on keeps only what follows (earlier conversations only if they choose); turning it off deletes nothing. */
export async function chooseHistory(enabled: boolean): Promise<boolean> {
  const done = await setConversationHistory(enabled, pageScope).catch(() => null);
  if (done && !done.ok) stopWriting(done.code);
  await refreshHistory(true);
  return Boolean(done?.ok);
}
/** Deletes every kept conversation; none of them is written again in this visit (the conversation shown goes on in this visit only). */
export async function deleteAllKept(): Promise<boolean> {
  const touched = conversationsState().entries.filter(entry => entry.persisted || uploads.get(entry.id)?.createTried).map(entry => entry.id);
  for (const [id, upload] of uploads) if (upload.createTried && !touched.includes(id)) touched.push(id);
  const fresh = touched.filter(id => !erased.has(id));
  for (const id of fresh) erased.add(id);
  const done = await deleteAllConversations(pageScope).catch(() => null);
  if (!done?.ok) { if (done) stopWriting(done.code); for (const id of fresh) erased.delete(id); return false; }
  for (const id of touched) { removeConversation(id); uploads.delete(id); }
  await refreshHistory(true);
  return true;
}
/** The person's own download: every page of it, joined into one JSON file (their choice, then each conversation with everything kept of it). */
export async function downloadKept(): Promise<boolean> {
  if (sessionChanged) return false;
  const conversations = new Map<string, ConversationExport>();
  let cursor: string | null = null, settings: unknown = null;
  for (let pages = 0; pages < 100_000; pages++) {
    const page: Awaited<ReturnType<typeof exportConversations>> | null = await exportConversations(cursor, ...scopeArgument()).catch(() => null);
    if (!page?.ok) { if (page) stopWriting(page.code); return false; }
    settings = page.value.settings;
    for (const { continued, ...item } of page.value.items) {
      const known = conversations.get(item.id);
      conversations.set(item.id, continued && known ? { ...known, messages: [...known.messages, ...item.messages] } : item);
    }
    cursor = page.value.next;
    if (!cursor) break;
  }
  const blob = new Blob([JSON.stringify({ format: 'flofi.conversation-history.v2', exportedAt: new Date().toISOString(), settings, conversations: [...conversations.values()] }, null, 2)],
    { type: 'application/json' });
  const url = URL.createObjectURL(blob), link = document.createElement('a');
  link.href = url; link.download = 'flofi-conversations.json'; link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  return true;
}

/**
 * Keeps conversations of this visit in the account (only on the person's explicit choice: after signing in, or in Privacy & memory). Each
 * becomes a kept conversation under its own id, with the messages and plan this visit had; a conversation that fails is left as it was.
 */
export async function keepVisit(items: readonly VisitConversation[]): Promise<number> {
  let kept = 0;
  for (const item of items) {
    if (sessionChanged) break;
    // Still "unconsented" while it is being kept: a sync of the same conversation meanwhile writes nothing (no second writer, no duplicates).
    erased.delete(item.id); unconsented.add(item.id);
    const created = await createConversationRecord(item.id, item.title, pageScope).catch(() => null);
    if (!created?.ok) { if (created) stopWriting(created.code); continue; }
    const writer = randomBase32();
    let ok = true;
    for (const batch of messageBatches(item.messages, writer)) {
      if (!batch.items.length) continue;
      const appended = await appendConversationMessages(item.id, batch.items, pageScope).catch(() => null);
      if (!(ok = Boolean(appended?.ok))) break;
    }
    if (!ok) continue;
    const state = item.state ? stateShape(item.state) : null;
    const saved = state ? await saveConversationState(item.id, state, created.value.conversation.stateVersion, pageScope).catch(() => null) : null;
    kept += 1;
    uploads.set(item.id, { ...freshUpload(), base: Math.max(0, ...item.messages.map(message => message.id + 1)), created: true, createTried: true,
      stateVersion: saved?.ok ? saved.value.stateVersion : created.value.conversation.stateVersion, stateJson: saved?.ok && state ? JSON.stringify(state) : null });
    unconsented.delete(item.id);
  }
  await refreshHistory(true);
  return kept;
}

/**
 * A guest's conversations of this visit, carried through the sign-in page (a full page load) in THIS tab only, for at most 30 minutes, so the
 * person can choose to keep them once signed in. Written only when the person leaves for sign-in; read once by the first signed-in page (and
 * then removed from the tab, kept in that page's memory until they choose), or removed when it expires.
 * Messages are kept as the account's history would keep them (`keptMessage`: no answer buttons, nothing that may hold a secret).
 */
export type VisitConversation = { readonly id: string; readonly title: string; readonly messages: readonly ChatMessage[]; readonly state: ConversationState | null };
const VISIT_KEY = V2_VISIT_STORAGE_KEY, VISIT_TTL_MS = 30 * 60_000;
const visitStorage = () => { try { return window.sessionStorage; } catch { return null; } };
let visitMemory: VisitConversation[] | null = null;
export function visitItems(entries: readonly RecentConversation[] = visitConversations()): VisitConversation[] {
  return entries.map(entry => {
    const messages = (entry.thread ?? []).map(keptMessage).filter((message): message is ChatMessage => message !== null);
    const state: ConversationState | null = entry.workflowId ? stateShape({ format: 'flofi.conversation-state.v1', name: entry.name || 'Your Workflow', workflowId: entry.workflowId,
      workflow: entry.workflow, canvas: { open: entry.canvasOpen }, clarification: null }) : null;
    return { id: entry.id, title: entry.title, messages, state };
  }).filter(item => item.messages.some(message => message.role === 'you'));
}
export function stashVisitForSignIn(): void {
  const storage = visitStorage(), items = visitItems();
  if (!storage || conversationsState().status.signedIn || !items.length) return;
  try { storage.setItem(VISIT_KEY, JSON.stringify({ savedAt: Date.now(), items })); } catch { /* too large or blocked: nothing is carried */ }
}
/** The stashed visit, read once by a signed-in page: removed from the tab at once (another account signing in later in this tab never sees it). */
export function stashedVisit(): VisitConversation[] {
  if (visitMemory) return visitMemory;
  const storage = visitStorage();
  try {
    const value = JSON.parse(storage?.getItem(VISIT_KEY) ?? 'null') as { savedAt?: unknown; items?: unknown } | null;
    storage?.removeItem(VISIT_KEY);
    if (!value || typeof value.savedAt !== 'number' || Date.now() - value.savedAt > VISIT_TTL_MS || !Array.isArray(value.items)) return [];
    visitMemory = (value.items as VisitConversation[]).filter(item => CONVERSATION_ID.test(item?.id) && typeof item.title === 'string' && Array.isArray(item.messages));
    return visitMemory;
  } catch { return []; }
}
export function dropStashedVisit(): void { visitMemory = []; try { visitStorage()?.removeItem(VISIT_KEY); } catch { /* storage is optional */ } }
/** A guest's page: a carried copy past its 30 minutes (or unreadable) is removed from the tab, never left at rest. */
export function expireStashedVisit(): void {
  const storage = visitStorage();
  try {
    const value = JSON.parse(storage?.getItem(VISIT_KEY) ?? 'null') as { savedAt?: unknown } | null;
    if (value && (typeof value.savedAt !== 'number' || Date.now() - value.savedAt > VISIT_TTL_MS)) storage?.removeItem(VISIT_KEY);
  } catch { try { storage?.removeItem(VISIT_KEY); } catch { /* storage is optional */ } }
}
/** Only for tests: forgets this page's writing state. */
export function forgetConversationSync(): void {
  uploads.clear(); erased.clear(); unconsented.clear(); spoken.clear(); visitMemory = null; refreshing = null; refreshedAt = 0; answered = false; unread = false; pageScope = null; sessionChanged = false;
  if (scheduled) clearTimeout(scheduled.timer);
  scheduled = null;
}
