// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-PRODUCT-FIX-009 (P01): the workflow a person returns to in a new browser visit of FloFi V2. V2 keeps the Canvas of each conversation in
 * its own tab (`editor-persistence.ts`, sessionStorage), so a reload continues it and a new visit used to start empty. This is the browser's one
 * record per FloFi account (or guest) of the last conversation that had a workflow to continue:
 *
 *   conversation   its identity, so the workflow comes back to the conversation it belongs to, never to another one
 *   editor         the tab's own Canvas record of it, as written there: the workflow with its identity, draft cards and dependencies. It is validated
 *                  again when read, and only for exactly this account and conversation. Null when `kept`: the account's history holds the plan
 *
 * An authored draft like any other: never a message, a Review, a quote, an authorization or an execution record. Runs come back from their own
 * records, and every simulation, Review and wallet signature is asked again. Another account never reads it (the key is its opaque scope), and
 * signing out or deleting the account removes it. A draft card whose recipient may be a private key or a recovery phrase pasted by mistake is not
 * kept, as the chat keeps no such message. Pure over the storage it is given.
 */
import { EDITOR_WORKFLOW_STORAGE_KEY, readPersistedEditor, type PersistedEditor } from './editor-persistence';
import { CONVERSATION_ID, holdsSecret } from './conversation-history';

export const LAST_WORKFLOW_PREFIX = 'flofi:v2-last-workflow:v1:';
export const LAST_WORKFLOW_TTL_MS = 30 * 24 * 60 * 60_000;
/** When this browser last signed out (or its account was deleted), alone: a page opened before then writes nothing more (`lastWorkflowsEndedAt`). */
const ENDED_KEY = 'flofi:v2-last-workflow-ended:v1';
const FORMAT = 'flofi.v2-last-workflow.v1', SCOPE = /^(guest|[A-Za-z0-9_-]{32})$/, MAX_LENGTH = 300_000;
export type LastWorkflow = { readonly conversation: string; readonly kept: boolean; readonly editor: string | null };
type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem' | 'key' | 'length'>;

/** The account a browser record belongs to: its opaque scope, 'guest' for a visitor known to be signed out, null while that is not known. */
export function accountScopeOf(bootstrap: { readonly conversationScope?: string | null | undefined; readonly accountPresence?: { readonly signedIn: boolean } | null | undefined }): string | null {
  return bootstrap.conversationScope ?? (bootstrap.accountPresence?.signedIn === false ? 'guest' : null);
}
const editorOf = (editor: string | null, scope: string, conversation: string): PersistedEditor | null =>
  editor ? readPersistedEditor({ getItem: key => key === EDITOR_WORKFLOW_STORAGE_KEY ? editor : null }, `${scope}|${conversation}`) : null;
/** Whether a tab's Canvas record holds something to continue, for exactly this account and conversation. */
export function continuable(editor: string | null, scope: string, conversation: string): boolean {
  const stored = editorOf(editor, scope, conversation);
  return Boolean(stored?.workflow || stored?.drafts?.length);
}
/** The only free text of a draft card is who it is for (a saved step's is a checked address). */
const secretDraft = (stored: PersistedEditor | null) => Boolean(stored?.drafts?.some(draft => [draft.cryptoRecipient, draft.cryptoBeneficiary, 'beneficiary' in draft ? draft.beneficiary : undefined].some(text => text && holdsSecret(text))));
const inTime = (savedAt: unknown, now: number): savedAt is number => typeof savedAt === 'number' && savedAt <= now + 60_000 && now - savedAt <= LAST_WORKFLOW_TTL_MS;
const keysOf = (store: Store) => Array.from({ length: store.length }, (_, index) => store.key(index)).filter((key): key is string => Boolean(key?.startsWith(LAST_WORKFLOW_PREFIX)));
export function readLastWorkflow(store: Store, scope: string | null, now: number): LastWorkflow | null {
  if (!scope || !SCOPE.test(scope)) return null;
  const raw = store.getItem(LAST_WORKFLOW_PREFIX + scope);
  if (!raw) return null;
  try {
    const value = raw.length > MAX_LENGTH ? null : JSON.parse(raw) as Partial<Record<keyof LastWorkflow | 'format' | 'savedAt', unknown>> | null;
    if (value?.format === FORMAT && typeof value.conversation === 'string' && CONVERSATION_ID.test(value.conversation) && inTime(value.savedAt, now) && typeof value.kept === 'boolean'
      && (value.kept ? value.editor === null : typeof value.editor === 'string' && continuable(value.editor, scope, value.conversation)))
      return { conversation: value.conversation, kept: value.kept, editor: value.editor as string | null };
  } catch { /* unreadable: removed below */ }
  store.removeItem(LAST_WORKFLOW_PREFIX + scope);
  return null;
}
/** Remembers the account's last workflow. False when it is not one a new visit could continue: nothing is written. */
export function writeLastWorkflow(store: Store, scope: string | null, last: LastWorkflow, now: number): boolean {
  if (!scope || !SCOPE.test(scope) || !CONVERSATION_ID.test(last.conversation)
    || !last.kept && (!continuable(last.editor, scope, last.conversation) || secretDraft(editorOf(last.editor, scope, last.conversation)))) return false;
  const body = JSON.stringify({ format: FORMAT, savedAt: now, conversation: last.conversation, kept: last.kept, editor: last.kept ? null : last.editor });
  if (body.length > MAX_LENGTH) return false;
  store.setItem(LAST_WORKFLOW_PREFIX + scope, body);
  return true;
}
/** Forgets it only while it names this conversation: another tab's newer workflow is never forgotten by an older one. */
export function forgetLastWorkflow(store: Store, scope: string | null, conversation: string): void {
  if (!scope) return;
  let named: unknown = null;
  try { named = (JSON.parse(store.getItem(LAST_WORKFLOW_PREFIX + scope) ?? 'null') as { conversation?: unknown } | null)?.conversation; } catch { /* unreadable */ }
  if (named === conversation) store.removeItem(LAST_WORKFLOW_PREFIX + scope);
}
/** Every record past its time (or dated by a clock that was wrong), whoever it belongs to: an account that never returns here leaves nothing behind. */
export function pruneLastWorkflows(store: Store, now: number): void {
  for (const key of keysOf(store)) {
    let savedAt: unknown = null;
    try { savedAt = (JSON.parse(store.getItem(key) ?? 'null') as { savedAt?: unknown } | null)?.savedAt; } catch { /* unreadable */ }
    if (!inTime(savedAt, now)) store.removeItem(key);
  }
}
/** Signing out, or deleting the account: nothing of any account's last workflow stays in this browser, and no page still open writes one again. */
export function forgetLastWorkflows(store: Store | null, now = Date.now()): void {
  if (!store) return;
  try { for (const key of keysOf(store)) store.removeItem(key); store.setItem(ENDED_KEY, String(now)); } catch { /* storage is optional */ }
}
/** When this browser last signed out (0: never). */
export const lastWorkflowsEndedAt = (store: Pick<Storage, 'getItem'>): number => Number(store.getItem(ENDED_KEY)) || 0;
/** The browser's storage across visits, or null where it is blocked. */
export function visitStorage(): Storage | null { try { return window.localStorage; } catch { return null; } }
