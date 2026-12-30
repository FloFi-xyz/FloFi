// SPDX-License-Identifier: AGPL-3.0-only
'use client';
import { EDITOR_WORKFLOW_STORAGE_KEY } from '../domain/editor-persistence';
import { V2_VISIT_STORAGE_KEY } from '../domain/conversation-persistence';
import { continuable, dropLastWorkflows, lastWorkflowsEndedAt, visitStorage, type LastWorkflow } from '../domain/last-workflow';
import { pageExitInProgress } from '../accounts/page-exit';
import { FLIGHT_DRAFT_KEY } from '../flight/app-boarding';
import { ACTIVE_CONVERSATION_KEY, currentConversation, showConversation } from './recents';

/**
 * BUILD-FLOFI-WORKFLOW-STATE-ISOLATION-001 (P0): a new browser visit starts at Home with nothing of an earlier one: no plan, simulation, Review or
 * execution. BUILD-FLOFI-PRODUCT-FIX-009 put the account's last workflow back on every new visit, so an earlier transaction stood where a new request
 * was typed. Earlier conversations open from Recents, plans from the saved plans and runs from Execution history, each only when the person asks.
 *
 * What is left here is one tab's own continuity: a tab the browser itself brings back (its session restored, a closed tab reopened, Back to a page not
 * kept in memory) continues the conversation it showed, as a reload of it does. Never:
 *   - when the address names a conversation, nor when the person asked for something new on the way here (an approval's "Create new workflow", a request
 *     typed on /board);
 *   - when the workflow it showed had completed;
 *   - while another tab shows that conversation: each tab holds a Web Lock on the one it shows, released by the browser when the tab goes.
 */
const WRITTEN_KEY = 'flofi:v2-remembered:v1', CLAIM_MS = 1_500;
const tabStorage = () => { try { return window.sessionStorage; } catch { return null; } };
const parsed = <T extends object>(text: string | null): Partial<T> => { try { const value = JSON.parse(text ?? 'null') as unknown; return value && typeof value === 'object' ? value as Partial<T> : {}; } catch { return {}; } };
type Written = { readonly scope: string; readonly conversation: string; readonly kept: boolean };
/** What a tab the browser brought back had shown itself. */
function ownRemembered(tab: Storage, scope: string): LastWorkflow | null {
  const { scope: whose, conversation, kept } = parsed<Written>(tab.getItem(WRITTEN_KEY)), editor = tab.getItem(EDITOR_WORKFLOW_STORAGE_KEY);
  if (whose !== scope || !conversation) return null;
  return kept ? { conversation, kept: true, editor: null } : continuable(editor, scope, conversation) ? { conversation, kept: false, editor } : null;
}
const broughtBack = () => performance.getEntriesByType('navigation').some(entry => (entry as PerformanceNavigationTiming).type === 'back_forward');

let anew = false;
/** The person asked for a new workflow on a page outside V2's own (an approval): the /app page it opens in this document starts empty. */
export const beginAnew = (): void => { anew = true; };

/** This tab's own workflow, when the browser brought the tab back; null for every other visit. Read only. */
export function returningWorkflow(scope: string | null): LastWorkflow | null {
  const tab = tabStorage();
  if (!scope || !tab || !navigator.locks || anew || !broughtBack()) return null;
  try {
    if (new URLSearchParams(window.location.search).has('c') || tab.getItem(V2_VISIT_STORAGE_KEY) || tab.getItem(FLIGHT_DRAFT_KEY)) return null;
    // A reload already continues this tab's own conversation (`recents.ts`).
    if (tab.getItem(ACTIVE_CONVERSATION_KEY) === currentConversation()) return null;
    return ownRemembered(tab, scope);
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

let arriving: LastWorkflow | null = null;
let begun: Promise<void> | null = null;
/** Begins this page for `scope`, continuing `returning` when no other tab shows it. Once per document. */
export function beginVisit(scope: string | null, returning: LastWorkflow | null): Promise<void> {
  return begun ??= (async () => {
    const tab = tabStorage(), browser = visitStorage();
    // What earlier versions kept in the browser to put back on a later visit.
    try { if (browser) dropLastWorkflows(browser); } catch { /* storage is optional */ }
    if (!scope || !tab || !returning) return;
    const name = lockName(scope, returning.conversation);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const free = await Promise.race([hold(name, true), new Promise<false>(resolve => { timer = setTimeout(() => resolve(false), CLAIM_MS); })]);
    clearTimeout(timer);
    if (!free) { if (held?.name === name) held.release(); return; }
    if (returning.kept) { arriving = returning; return; }
    try {
      tab.setItem(EDITOR_WORKFLOW_STORAGE_KEY, returning.editor!);
      tab.setItem(ACTIVE_CONVERSATION_KEY, returning.conversation);
      showConversation(returning.conversation);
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
/** Notes in this tab alone the conversation it shows, so the browser can bring the tab back to it. A completed workflow is not continued. */
export function rememberWorkflow(scope: string | null, now: { readonly conversation: string; readonly kept: boolean; readonly resumable: boolean; readonly completed?: boolean }): void {
  const tab = tabStorage(), browser = visitStorage();
  if (!scope || !tab || pageExitInProgress()) return;
  try {
    // This browser signed out since this page opened, in another tab: what is still shown here is no longer kept.
    if (browser && lastWorkflowsEndedAt(browser) > performance.timeOrigin) return;
    if (now.resumable && !now.completed) tab.setItem(WRITTEN_KEY, JSON.stringify({ scope, conversation: now.conversation, kept: now.kept } satisfies Written));
    // While a reload still reads its kept conversation back, the page shows an empty one: what this tab had noted is still its own.
    else if (shown !== null && shown !== now.conversation || parsed<Written>(tab.getItem(WRITTEN_KEY)).conversation === now.conversation) tab.removeItem(WRITTEN_KEY);
    shown = now.conversation;
  } catch { /* storage is optional */ }
}
/** For tests: a new document. */
export function resetVisit(): void { held?.release(); held = null; arriving = null; begun = null; active = false; anew = false; shown = null; }
