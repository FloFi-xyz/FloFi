// SPDX-License-Identifier: AGPL-3.0-only
/**
 * Whose Canvas a tab holds, and the end of a record earlier versions kept. BUILD-FLOFI-PRODUCT-FIX-009 stored each account's last workflow in the
 * browser to put it back on the next visit; BUILD-FLOFI-WORKFLOW-STATE-ISOLATION-001 ended that (`appv2/visit-recovery.ts`): nothing writes or reads it
 * any more, and what is left of it is removed. Pure over the storage it is given.
 */
import { EDITOR_WORKFLOW_STORAGE_KEY, readPersistedEditor } from './editor-persistence';

export const LAST_WORKFLOW_PREFIX = 'flofi:v2-last-workflow:v1:';
/** When this browser last signed out (or its account was deleted), alone: a page opened before then notes nothing more (`lastWorkflowsEndedAt`). */
const ENDED_KEY = 'flofi:v2-last-workflow-ended:v1';
/** What a tab may continue: its conversation, and its own Canvas record (null when `kept`: the account's history holds the plan). */
export type LastWorkflow = { readonly conversation: string; readonly kept: boolean; readonly editor: string | null };
type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem' | 'key' | 'length'>;

/** The account a browser record belongs to: its opaque scope, 'guest' for a visitor known to be signed out, null while that is not known. */
export function accountScopeOf(bootstrap: { readonly conversationScope?: string | null | undefined; readonly accountPresence?: { readonly signedIn: boolean } | null | undefined }): string | null {
  return bootstrap.conversationScope ?? (bootstrap.accountPresence?.signedIn === false ? 'guest' : null);
}
/** Whether a tab's Canvas record holds something to continue, for exactly this account and conversation. */
export function continuable(editor: string | null, scope: string, conversation: string): boolean {
  const stored = editor ? readPersistedEditor({ getItem: key => key === EDITOR_WORKFLOW_STORAGE_KEY ? editor : null }, `${scope}|${conversation}`) : null;
  return Boolean(stored?.workflow || stored?.drafts?.length);
}
/** Removes every account's last-workflow record. */
export function dropLastWorkflows(store: Store): void {
  const keys = Array.from({ length: store.length }, (_, index) => store.key(index));
  for (const key of keys) if (key?.startsWith(LAST_WORKFLOW_PREFIX)) store.removeItem(key);
}
/** Signing out, or deleting the account: no page still open notes a workflow of it again. */
export function forgetLastWorkflows(store: Store | null, now = Date.now()): void {
  if (!store) return;
  try { dropLastWorkflows(store); store.setItem(ENDED_KEY, String(now)); } catch { /* storage is optional */ }
}
/** When this browser last signed out (0: never). */
export const lastWorkflowsEndedAt = (store: Pick<Storage, 'getItem'>): number => Number(store.getItem(ENDED_KEY)) || 0;
/** The browser's storage across visits, or null where it is blocked. */
export function visitStorage(): Storage | null { try { return window.localStorage; } catch { return null; } }
