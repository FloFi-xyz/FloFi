// SPDX-License-Identifier: AGPL-3.0-only
'use client';
import { EDITOR_WORKFLOW_STORAGE_KEY } from '../domain/editor-persistence';
import { V2_VISIT_STORAGE_KEY } from '../domain/conversation-persistence';
import { continuable, forgetLastWorkflow, LAST_WORKFLOW_PREFIX, lastWorkflowsEndedAt, pruneLastWorkflows, readLastWorkflow, visitStorage, writeLastWorkflow, type LastWorkflow } from '../domain/last-workflow';
import { pageExitInProgress } from '../accounts/page-exit';
import { FLIGHT_DRAFT_KEY } from '../flight/app-boarding';
import { ACTIVE_CONVERSATION_KEY, currentConversation, showConversation } from './recents';

/**
 * BUILD-FLOFI-PRODUCT-FIX-009 (P01): the start of a new browser visit. The first page a tab opens for an account continues the account's last
 * workflow (`domain/last-workflow.ts`) exactly as a reload of the tab that had it would: the record goes back into this tab's own Canvas storage under
 * its own conversation, and the workspace reads it from there as always. A conversation the account's history keeps is read back from it
 * instead, messages included (`shell.tsx`). Nothing is simulated, reviewed or signed by it.
 *
 * It never takes the place of something newer:
 *   - once per visit of a tab: until the tab has been away for half an hour, its later pages (a navigation, a new conversation) keep the rules they
 *     already had. A tab the browser brings back (its session restored, a closed tab reopened) continues its own workflow, as its reload does;
 *   - not when this tab already holds work of its own (a plan authored before signing in, conversations carried through sign-in);
 *   - not when the address names a conversation, nor when the person asked for something new on the way here (an approval's "Create new workflow",
 *     a request typed on /board);
 *   - not while another tab shows that conversation: each tab holds a Web Lock on the one it shows, released by the browser when the tab goes.
 *     Without Web Locks a visit starts empty, as before.
 */
const VISITED_KEY = 'flofi:v2-visited:v1', WRITTEN_KEY = 'flofi:v2-remembered:v1', BROUGHT_KEY = 'flofi:v2-brought-back:v1', CLAIM_MS = 1_500, VISIT_MS = 30 * 60_000;
const tabStorage = () => { try { return window.sessionStorage; } catch { return null; } };
const parsed = <T extends object>(text: string | null): Partial<T> => { try { const value = JSON.parse(text ?? 'null') as unknown; return value && typeof value === 'object' ? value as Partial<T> : {}; } catch { return {}; } };
/** A short fingerprint of a Canvas record, only to tell whether it is still the same one. */
const mark = (text: string) => { let sum = 5381; for (let at = 0; at < text.length; at++) sum = (sum * 33 ^ text.charCodeAt(at)) >>> 0; return `${text.length}:${sum}`; };
/** When this tab last saw the account, kept in whole seconds: no number in the browser's storage may look like a card's (e2e/credentials.spec.ts). */
const seenAt = (tab: Storage, scope: string, now: number) => { const at = parsed<Record<string, number>>(tab.getItem(VISITED_KEY))[scope]; return typeof at === 'number' && at * 1_000 <= now ? at * 1_000 : null; };
const see = (tab: Storage, scope: string) => tab.setItem(VISITED_KEY, JSON.stringify({ ...parsed<Record<string, number>>(tab.getItem(VISITED_KEY)), [scope]: Math.floor(Date.now() / 1_000) }));
/** Whether this tab's own Canvas record holds a plan or a draft card of someone else than `scope`, other than one a visit brought back and nobody touched. */
function othersWork(tab: Storage, scope: string): boolean {
  const raw = tab.getItem(EDITOR_WORKFLOW_STORAGE_KEY);
  if (!raw || mark(raw) === tab.getItem(BROUGHT_KEY)) return false;
  const record = parsed<{ thread: string; workflow: unknown; drafts: unknown[] }>(raw);
  return Boolean(record.workflow || Array.isArray(record.drafts) && record.drafts.length) && !record.thread?.startsWith(`${scope}|`);
}
type Written = { readonly scope: string; readonly conversation: string; readonly workflowId: string; readonly revision: number; readonly kept: boolean; readonly editor: string | null; readonly started: boolean };
/** What a tab the browser brought back had remembered itself. */
function ownRemembered(tab: Storage, scope: string): LastWorkflow | null {
  const { scope: whose, conversation, kept } = parsed<Written>(tab.getItem(WRITTEN_KEY)), editor = tab.getItem(EDITOR_WORKFLOW_STORAGE_KEY);
  if (whose !== scope || !conversation) return null;
  return kept ? { conversation, kept: true, editor: null } : continuable(editor, scope, conversation) ? { conversation, kept: false, editor } : null;
}
const broughtBack = () => performance.getEntriesByType('navigation').some(entry => (entry as PerformanceNavigationTiming).type === 'back_forward');

let anew = false;
/** The person asked for a new workflow on a page outside V2's own (an approval): the /app page it opens in this document starts empty. */
export const beginAnew = (): void => { anew = true; };

/** The last workflow this visit may continue, or null. Read only. */
export function returningWorkflow(scope: string | null): LastWorkflow | null {
  const tab = tabStorage(), browser = visitStorage();
  if (!scope || !tab || !browser || !navigator.locks || anew) return null;
  try {
    if (new URLSearchParams(window.location.search).has('c') || tab.getItem(V2_VISIT_STORAGE_KEY) || tab.getItem(FLIGHT_DRAFT_KEY)) return null;
    // A reload already continues this tab's own conversation (`recents.ts`).
    if (tab.getItem(ACTIVE_CONVERSATION_KEY) === currentConversation()) return null;
    const own = broughtBack() ? ownRemembered(tab, scope) : null, now = Date.now(), seen = seenAt(tab, scope, now);
    if (own) return own;
    return seen !== null && now - seen < VISIT_MS || othersWork(tab, scope) ? null : readLastWorkflow(browser, scope, now);
  } catch { return null; }
}

// ── the conversation this tab shows, held while it is shown ─────────────────────────────────────────────────────────────────────────────
const lockName = (scope: string, conversation: string) => `flofi:v2-conversation:${scope}|${conversation}`;
let held: { readonly name: string; release(): void } | null = null;
function hold(name: string, ifAvailable: boolean): Promise<boolean> {
  held?.release();
  const stop = new AbortController();
  const mine = { name, release: () => { stop.abort(); if (held === mine) held = null; } };
  held = mine;
  return new Promise(resolve => {
    const kept = (lock: Lock | null) => {
      if (!lock || stop.signal.aborted) { resolve(false); return undefined; }
      resolve(true);
      return new Promise<void>(done => stop.signal.addEventListener('abort', () => done(), { once: true }));
    };
    navigator.locks.request(name, ifAvailable ? { ifAvailable } : { signal: stop.signal }, kept).catch(() => resolve(false));
  });
}
/** Holds the conversation shown until the returned function is called or the page goes; a page the browser brings back takes it again. */
export function holdConversation(scope: string | null, conversation: string): () => void {
  if (!scope || !navigator.locks) return () => undefined;
  const name = lockName(scope, conversation), take = () => { if (held?.name !== name) void hold(name, false); };
  const leave = () => { if (held?.name === name) held.release(); };
  const back = (event: PageTransitionEvent) => { if (event.persisted) take(); };
  take();
  window.addEventListener('pagehide', leave); window.addEventListener('pageshow', back);
  return () => { window.removeEventListener('pagehide', leave); window.removeEventListener('pageshow', back); leave(); };
}

/** Only a new visit that recovered the browser Canvas, never an explicit reopen or refresh. */
let restoredCanvas = false;
export const automaticCanvasVisit = () => restoredCanvas;
let arriving: LastWorkflow | null = null;
let begun: Promise<void> | null = null;
/** Begins this tab's visit for `scope`, continuing `returning` when no other tab shows it. Once per document. */
export function beginVisit(scope: string | null, returning: LastWorkflow | null): Promise<void> {
  return begun ??= (async () => {
    const tab = tabStorage(), browser = visitStorage();
    try { if (browser) pruneLastWorkflows(browser, Date.now()); } catch { /* storage is optional */ }
    if (!scope || !tab) return;
    try { see(tab, scope); } catch { return; }
    // The visit lasts until this tab has been away long enough, counted from when it leaves.
    window.addEventListener('pagehide', () => { try { see(tab, scope); } catch { /* storage is optional */ } });
    if (!returning) return;
    const name = lockName(scope, returning.conversation);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const free = await Promise.race([hold(name, true), new Promise<false>(resolve => { timer = setTimeout(() => resolve(false), CLAIM_MS); })]);
    clearTimeout(timer);
    if (!free) { if (held?.name === name) held.release(); return; }
    if (returning.kept) { arriving = returning; return; }
    try {
      tab.setItem(EDITOR_WORKFLOW_STORAGE_KEY, returning.editor!);
      tab.setItem(BROUGHT_KEY, mark(returning.editor!));
      tab.setItem(ACTIVE_CONVERSATION_KEY, returning.conversation);
      showConversation(returning.conversation);
      restoredCanvas = true;
    } catch { /* storage is optional: the visit starts empty */ }
  })();
}
/** The kept conversation to read back, once, after the visit began. */
export async function takeArriving(): Promise<LastWorkflow | null> {
  await begun;
  const one = arriving;
  arriving = null;
  return one;
}
/** The person did something in this visit (typed, sent, authored, opened a page): from then on nothing is brought back over it. */
let active = false;
export const noteActivity = (): void => { active = true; };
export const visitActive = (): boolean => active;

// ── remembering the workflow shown ──────────────────────────────────────────────────────────────────────────────────────────────────────
let shown: string | null = null;
/**
 * Remembers the workflow this tab shows as the account's last one, when it changed or began to run since this tab last did (its reloads included): a
 * workflow only looked at again never takes the place of a newer one of another tab.
 */
export function rememberWorkflow(scope: string | null, now: { readonly conversation: string; readonly workflowId: string; readonly revision: number; readonly kept: boolean; readonly resumable: boolean; readonly completed?: boolean; readonly started: boolean }): void {
  const tab = tabStorage(), browser = visitStorage();
  if (!scope || !tab || !browser || pageExitInProgress()) return;
  try {
    // This browser signed out since this page opened, in another tab: what is still shown here is no longer kept.
    if (lastWorkflowsEndedAt(browser) > performance.timeOrigin) return;
    const { conversation, workflowId, revision, kept } = now, last = parsed<Written>(tab.getItem(WRITTEN_KEY));
    // The conversation this tab left (a new one, another one reopened) is no longer the one to come back to.
    const left = shown !== null && shown !== conversation;
    if (left) forgetLastWorkflow(browser, scope, shown!);
    shown = conversation;
    // Retire only the cross-visit pointer. Recents, the tab's conversation and explicit links have their own storage.
    if (!now.resumable || now.kept && now.completed) {
      // While a reload still reads its kept conversation back, the page shows an empty one: what this tab had written is still its own.
      if (left || last.conversation === conversation) tab.removeItem(WRITTEN_KEY);
      forgetLastWorkflow(browser, scope, conversation);
      return;
    }
    const editor = kept ? null : tab.getItem(EDITOR_WORKFLOW_STORAGE_KEY);
    const started = now.started || last.scope === scope && last.conversation === conversation && last.workflowId === workflowId && last.started === true;
    const written = JSON.stringify({ scope, conversation, workflowId, revision, kept, editor: editor && mark(editor), started } satisfies Written);
    if (written === tab.getItem(WRITTEN_KEY) && browser.getItem(LAST_WORKFLOW_PREFIX + scope)) return;
    if (writeLastWorkflow(browser, scope, { conversation, kept, editor }, Date.now())) tab.setItem(WRITTEN_KEY, written);
  } catch { /* storage is optional */ }
}
/** For tests: a new document. */
export function resetVisit(): void { held?.release(); held = null; restoredCanvas = false; arriving = null; begun = null; active = false; anew = false; shown = null; }
