// SPDX-License-Identifier: AGPL-3.0-only
'use server';
/**
 * BUILD-FLOFI-CONVERSATION-HISTORY-001: an account's conversation history (FloFi V2 Recentes; Privacy & memory → Conversation history).
 *
 * The account is the verified FloFi session of this request (sealed HttpOnly cookie + unrevoked server-side record), never an argument, and never a
 * connected wallet; the embedded approval route never reaches it. Content is sealed by the store (`accounts/conversation-store.ts`). Writes are
 * rate-limited per account; nothing here logs or reports a title, a message or a plan. None of these actions simulates, reviews, signs,
 * authorizes or executes anything, and nothing they return carries authority: a restored plan is simulated and reviewed again.
 *
 * Every write and deletion names the account the page was loaded for (`scope`, the opaque `server/conversation-scope.ts` digest): when the
 * request's session is another account (another tab signed in to it), it is refused (ACCOUNT_SESSION_CHANGED) and nothing changes.
 *
 * Closed codes: ACCOUNTS_NOT_CONFIGURED, ACCOUNTS_UNAVAILABLE, ACCOUNT_SESSION_REQUIRED, ACCOUNT_SESSION_CHANGED, ACCOUNT_NOT_FOUND, the Flight gate's
 * own codes for new content, CONVERSATIONS_UNAVAILABLE (0042 not applied,
 * its grants missing or no sealing key on this deployment; turning history off and deleting need no key), CONVERSATIONS_RATE_LIMITED, CONVERSATION_HISTORY_DISABLED, CONVERSATION_NOT_FOUND,
 * CONVERSATION_INVALID, CONVERSATION_TITLE_INVALID, CONVERSATION_STATE_INVALID, CONVERSATION_STATE_CONFLICT (with the current version),
 * CONVERSATIONS_REQUEST_FAILED.
 */
import { headers } from 'next/headers';
import { accountHost, currentAccountSession, type AccountHost } from '../accounts/account-host';
import { conversationSealKey, createConversationStore, type ConversationExportPage, type ConversationRecord, type ConversationSettings, type ConversationStore,
  type NewMessage } from '../accounts/conversation-store';
import type { ConversationHeader } from '../domain/conversation-history';
import { fixedWindow } from '../platform/fixed-window';
import { conversationScopeKey, conversationScopeOf } from '../server/conversation-scope';
import { EMBEDDED_APPROVAL_PATH } from '../server/embedded-approval';
import { platformStateHost } from '../server/platform-state-host';

type Result<T> = { ok: true; value: T } | { ok: false; code: string };
/**
 * `available`: the whole feature (0042, its grants and the sealing key); `erasable`: turning it off and deleting (0042 and their grants, no key);
 * `kept`: how many conversations the account keeps, counted without opening any (null when unknown).
 */
export type ConversationHistoryStatus = { readonly available: boolean; readonly erasable: boolean; readonly signedIn: boolean; readonly kept: number | null;
  /** The account's choice could not be read now: nothing here says that history is off. */ readonly unread?: true;
  /** Another account is signed in than the one the page was loaded for: nothing of it is answered. */ readonly accountChanged?: true } & ConversationSettings;

const CODE = /^[A-Z][A-Z0-9_]{2,80}$/;
const failure = (cause: unknown, fallback = 'CONVERSATIONS_REQUEST_FAILED'): { ok: false; code: string } =>
  ({ ok: false, code: cause instanceof Error && CODE.test(cause.message) ? cause.message : fallback });
const fail = (code: string): never => { throw new Error(code); };
/**
 * Requests per account per window, in three opaque buckets: writes (`conversations:<account id>`; a message batch is one write, at most
 * `appendBytes` of messages, enforced by the store), reads that open content (`conversations-read:`: a page of the list, a search, a page of a
 * conversation, a page of the download) and
 * erasure (`conversations-erase:`: turning history off, deleting one or all — never blocked by the other two). Generous for a person, a bound
 * for automation.
 */
const WRITE_LIMIT = 600, READ_LIMIT = 1200, ERASE_LIMIT = 600, WINDOW_SECONDS = 600;
type Bucket = 'write' | 'read' | 'erase';
const BUCKETS: Readonly<Record<Bucket, { readonly prefix: string; readonly limit: number }>> = {
  write: { prefix: 'conversations', limit: WRITE_LIMIT }, read: { prefix: 'conversations-read', limit: READ_LIMIT }, erase: { prefix: 'conversations-erase', limit: ERASE_LIMIT } };

type Context = { readonly host: AccountHost; readonly accountId: string; readonly scope: string | null; readonly conversations: ConversationStore;
  readonly allow: ReturnType<typeof fixedWindow>['allow'] };
async function signedIn(): Promise<Context> {
  // The embedded approval route's wallet authority stays isolated from the account (as for saved recipients and history principals).
  if ((await headers()).get('x-flofi-pathname') === EMBEDDED_APPROVAL_PATH) fail('ACCOUNT_SESSION_REQUIRED');
  let host: AccountHost | null;
  try { host = await accountHost(); } catch (error) { throw new Error(failure(error, 'ACCOUNTS_UNAVAILABLE').code, { cause: error }); }
  if (!host) return fail('ACCOUNTS_NOT_CONFIGURED');
  // P10: a session that could not be read is not "nobody is signed in" (`statusOf`).
  const session = await currentAccountSession(host, process.env, 'throw') ?? fail('ACCOUNT_SESSION_REQUIRED');
  const { db, tenantId } = await platformStateHost();
  let scope: string | null;
  try { scope = conversationScopeOf(conversationScopeKey(process.env), tenantId, session.accountId); } catch { scope = null; }
  return { host, accountId: session.accountId, scope, conversations: createConversationStore(db, tenantId, conversationSealKey(process.env)), allow: fixedWindow(db, tenantId).allow };
}
/**
 * History is dark until 0042, its grants and the sealing key are in place (erasure: 0042 and its own grants), checked before anything is counted;
 * then one hit of this account's bucket.
 */
async function allowed(context: Context, bucket: Bucket): Promise<void> {
  if (!await (bucket === 'erase' ? context.conversations.erasable() : context.conversations.available())) fail('CONVERSATIONS_UNAVAILABLE');
  const { prefix, limit } = BUCKETS[bucket];
  if (!await context.allow(`${prefix}:${context.accountId}`, limit, WINDOW_SECONDS, new Date())) fail('CONVERSATIONS_RATE_LIMITED');
}
/** Every operation needs the account session, so a person can always see, add to, take away and erase what is kept. */
async function run<T>(work: (context: Context) => Promise<T>, bucket: Bucket | null = null, scope?: unknown): Promise<Result<T>> {
  try {
    const context = await signedIn();
    // A write or deletion from a page loaded for another account (`scope`: that page's account; null: a page loaded signed out) changes nothing.
    if (scope !== undefined && scope !== context.scope) fail('ACCOUNT_SESSION_CHANGED');
    if (bucket) await allowed(context, bucket);
    return { ok: true, value: await work(context) };
  } catch (cause) { return failure(cause); }
}

/**
 * Whether history can be kept here (or only turned off and deleted), whether this page has a FloFi session, the account's own choice and how
 * many conversations it keeps. Never fails: a missing piece reads as off.
 */
export async function conversationHistoryStatus(): Promise<ConversationHistoryStatus> {
  return signedIn().then(statusOf, unidentified);
}
const OFF = { available: false, erasable: false, enabled: false, noticeVersion: null, changedAt: null, kept: null } as const;
/** Nobody is signed in, or this deployment has no accounts; anything else is a session that could not be read, which says neither. */
const unidentified = (cause: unknown): ConversationHistoryStatus =>
  ['ACCOUNT_SESSION_REQUIRED', 'ACCOUNTS_NOT_CONFIGURED'].includes(failure(cause).code) ? { ...OFF, signedIn: false } : { ...OFF, signedIn: false, unread: true };
async function statusOf(context: Context): Promise<ConversationHistoryStatus> {
  try {
    const [available, erasable] = await Promise.all([context.conversations.available(), context.conversations.erasable()]);
    if (!erasable) return { ...OFF, signedIn: true };
    const [settings, kept] = await Promise.all([context.conversations.settings(context.accountId), context.conversations.count(context.accountId)]);
    return { available, erasable, signedIn: true, ...settings, kept };
  } catch {
    return { ...OFF, signedIn: true, unread: true };
  }
}
/** The person's own choice (Privacy & memory). Turning it on needs the whole feature; turning it off never does, stops new writes and deletes nothing. */
export async function setConversationHistory(enabled: boolean, scope: string | null = null): Promise<Result<ConversationSettings>> {
  const on = enabled === true;
  return run(context => context.conversations.setEnabled(context.accountId, on), on ? 'write' : 'erase', scope);
}
export async function listConversations(cursor?: string | null, scope?: string): Promise<Result<{ readonly items: readonly ConversationHeader[]; readonly next: string | null }>> {
  return run(context => context.conversations.list(context.accountId, cursor ?? null), 'read', scope);
}
/**
 * V2-QA-008: what a page reads when it opens — the status above and, only when history is available, the first page of conversations — in one
 * round trip instead of two in sequence (Recents stayed empty for both). BUILD-FLOFI-PERFORMANCE-CORE-001: both parts belong to one request, so its
 * session is verified once, and the list, with its read allowance, is read beside the status. An unavailable history counts and reads no list.
 */
export async function conversationHistoryOpening(scope?: string): Promise<{ readonly status: ConversationHistoryStatus;
  readonly first: Result<{ readonly items: readonly ConversationHeader[]; readonly next: string | null }> | null }> {
  let context: Context;
  try { context = await signedIn(); } catch (cause) { return { status: unidentified(cause), first: null }; }
  // The page names the account it was loaded for: with another one signed in (another tab), nothing of it is read or said here.
  if (scope !== undefined && scope !== context.scope) return { status: { ...OFF, signedIn: true, accountChanged: true }, first: null };
  const list = async (): Promise<Result<{ readonly items: readonly ConversationHeader[]; readonly next: string | null }> | null> => {
    try {
      if (!await context.conversations.available()) return null;
      await allowed(context, 'read');
      return { ok: true, value: await context.conversations.list(context.accountId, null) };
    } catch (cause) { return failure(cause); }
  };
  const [status, first] = await Promise.all([statusOf(context), list()]);
  return { status, first: status.available ? first : null };
}
export async function searchConversations(query: string, scope?: string): Promise<Result<readonly ConversationHeader[]>> {
  return run(context => context.conversations.search(context.accountId, query), 'read', scope);
}
/** KAN-158: the person's own conversation that keeps this workflow, or null. */
export async function conversationOfWorkflow(workflowId: string, scope?: string): Promise<Result<string | null>> {
  return run(context => context.conversations.ofWorkflow(context.accountId, workflowId), 'read', scope);
}
/** One page of a conversation (its messages after place `after`; the restorable state with the first page). */
export async function readConversationRecord(id: string, after = 0, scope?: string | null): Promise<Result<ConversationRecord>> {
  return run(context => context.conversations.get(context.accountId, id, after), 'read', scope);
}
export async function createConversationRecord(id: string, title: string, scope: string | null = null): Promise<Result<{ readonly conversation: ConversationHeader; readonly created: boolean }>> {
  return run(context => context.conversations.create(context.accountId, id, title), 'write', scope);
}
export async function appendConversationMessages(id: string, messages: readonly NewMessage[], scope: string | null = null): Promise<Result<{ readonly appended: number; readonly messageCount: number }>> {
  return run(context => context.conversations.append(context.accountId, id, messages), 'write', scope);
}
/** CONVERSATION_STATE_CONFLICT answers the current version too, so the writer can decide what to send. */
export async function saveConversationState(id: string, state: unknown, expectedVersion: number, scope: string | null = null): Promise<Result<{ readonly stateVersion: number }>
  | { ok: false; code: 'CONVERSATION_STATE_CONFLICT'; stateVersion: number }> {
  const saved = await run(context => context.conversations.saveState(context.accountId, id, state, expectedVersion), 'write', scope);
  if (saved.ok || saved.code !== 'CONVERSATION_STATE_CONFLICT') return saved;
  const current = await run(context => context.conversations.stateVersion(context.accountId, id), null, scope);
  return current.ok ? { ok: false, code: 'CONVERSATION_STATE_CONFLICT', stateVersion: current.value } : current;
}
export async function renameConversationRecord(id: string, title: string, scope: string | null = null): Promise<Result<ConversationHeader>> {
  return run(context => context.conversations.rename(context.accountId, id, title), 'write', scope);
}
export async function pinConversationRecord(id: string, pinned: boolean, scope: string | null = null): Promise<Result<ConversationHeader>> {
  return run(context => context.conversations.pin(context.accountId, id, pinned), 'write', scope);
}
/** Deletes one conversation (its messages and state only: no saved plan, execution record, evidence or operation is a conversation row). */
export async function deleteConversationRecord(id: string, scope: string | null = null): Promise<Result<null>> {
  return run(async context => { await context.conversations.remove(context.accountId, id); return null; }, 'erase', scope);
}
export async function deleteAllConversations(scope: string | null = null): Promise<Result<{ readonly removed: number }>> {
  return run(context => context.conversations.removeAll(context.accountId), 'erase', scope);
}
/** The person's own download, one page at a time (`cursor`: the previous page's `next`): their choice and every conversation, opened. */
export async function exportConversations(cursor: string | null = null, scope?: string): Promise<Result<ConversationExportPage>> {
  return run(context => context.conversations.exportPage(context.accountId, cursor), 'read', scope);
}
