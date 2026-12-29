// SPDX-License-Identifier: AGPL-3.0-only
// BUILD-FLOFI-PRODUCT-FIX-009 (P01): when a new browser visit continues the last workflow, and when it must not. The browser is doubled (storage per
// tab and per browser, Web Locks held by "tabs"); each `document()` is a new page of a tab, with fresh modules, as a real load is.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { newConversationId } from '../domain/conversation-history';
import { EDITOR_WORKFLOW_STORAGE_KEY, persistEditor } from '../domain/editor-persistence';
import { forgetLastWorkflows, LAST_WORKFLOW_PREFIX } from '../domain/last-workflow';
import { initialEditor } from '../domain/editor';
import type { Workflow } from '../domain/initial-workflow';

const SCOPE = 'a'.repeat(32), OTHER = 'b'.repeat(32), CONVERSATION = newConversationId();
class Memory {
  data = new Map<string, string>();
  get length() { return this.data.size; }
  key(index: number) { return [...this.data.keys()][index] ?? null; }
  getItem(key: string) { return this.data.get(key) ?? null; }
  setItem(key: string, value: string) { this.data.set(key, value); }
  removeItem(key: string) { this.data.delete(key); }
}
/** The browser's lock manager: exclusive locks, `ifAvailable`, a queue and abortable waits. */
function lockManager() {
  const holders = new Map<string, true>(), queue: { name: string; run(): void }[] = [];
  const next = (name: string) => { const at = queue.findIndex(item => item.name === name); if (at >= 0) queue.splice(at, 1)[0]!.run(); };
  return { holders, request: (name: string, options: { ifAvailable?: boolean; signal?: AbortSignal }, callback: (lock: object | null) => unknown) => new Promise((resolve, reject) => {
    const run = () => { holders.set(name, true); void Promise.resolve(callback({ name })).then(value => { holders.delete(name); next(name); resolve(value); }); };
    if (!holders.has(name)) run();
    else if (options.ifAvailable) void Promise.resolve(callback(null)).then(resolve);
    else { const waiting = { name, run }; queue.push(waiting); options.signal?.addEventListener('abort', () => { const at = queue.indexOf(waiting); if (at >= 0) { queue.splice(at, 1); reject(new Error('AbortError')); } }); }
  }) };
}
let browser: Memory, locks: ReturnType<typeof lockManager>;
/** One page load of a tab (`tab`: its sessionStorage), opened as the browser says it was (`type`: its navigation type). */
async function document(tab: Memory, search = '', type = 'navigate') {
  vi.resetModules();
  const opened = Date.now();
  const events = new Map<string, Set<(event: unknown) => void>>();
  /** The page the code runs in: the test goes back to an earlier tab with `focus`. */
  const focus = () => { vi.stubGlobal('window', { sessionStorage: tab, localStorage: browser, location: { search },
    addEventListener: (type: string, run: (event: unknown) => void) => { events.set(type, (events.get(type) ?? new Set()).add(run)); }, removeEventListener: (type: string, run: (event: unknown) => void) => { events.get(type)?.delete(run); } });
    vi.stubGlobal('sessionStorage', tab); vi.stubGlobal('location', { search }); vi.stubGlobal('navigator', { locks });
    vi.stubGlobal('performance', { timeOrigin: opened, now: () => Date.now() - opened, getEntriesByType: () => [{ type }] }); };
  focus();
  const visit = await import('./visit-recovery'), recents = await import('./recents');
  return { ...visit, focus, current: () => recents.currentConversation(), leave: () => { for (const run of events.get('pagehide') ?? []) run({}); },
    async start(scope: string | null = SCOPE) { const returning = visit.returningWorkflow(scope); await visit.beginVisit(scope, returning); return returning; } };
}
/** What the workspace stores in the tab for the conversation's one-step workflow. */
function author(tab: Memory, workflowId: string, conversation = CONVERSATION, scope = SCOPE) {
  const { workflow } = initialEditor();
  persistEditor(tab as unknown as Storage, { ...workflow, workflowId, nodes: [], resourceEdges: [] } as unknown as Workflow, true, undefined, `${scope}|${conversation}`,
    [{ action: 'transfer', amount: '1' } as never]);
}
const LAST = LAST_WORKFLOW_PREFIX + SCOPE;
const note = (conversation = CONVERSATION, now: Partial<Parameters<typeof import('./visit-recovery')['rememberWorkflow']>[1]> = {}) =>
  ({ conversation, workflowId: 'workflow-1', revision: 1, kept: false, resumable: true, started: false, ...now });
// The Canvas record's own validation is `domain/last-workflow.test.ts`'s; here any record this file writes is continuable.
vi.mock('../domain/editor-persistence', async original => ({ ...await original<typeof import('../domain/editor-persistence')>(),
  readPersistedEditor: (storage: { getItem(key: string): string | null }, thread: string) => { const value = JSON.parse(storage.getItem('flofi:editor-workflow:v1') ?? 'null') as { thread?: string; workflowId: string; drafts?: unknown[] } | null;
    return value && value.thread === thread ? { workflowId: value.workflowId, workflow: null, ...value.drafts ? { drafts: value.drafts } : {} } : null; } }));

beforeEach(() => { browser = new Memory(); locks = lockManager(); });
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });
/** A first visit that authored a workflow and was closed. */
async function lastVisit(options: { kept?: boolean; workflowId?: string } = {}) {
  const tab = new Memory(), page = await document(tab);
  await page.start();
  author(tab, options.workflowId ?? 'workflow-1');
  page.rememberWorkflow(SCOPE, note(CONVERSATION, { kept: options.kept ?? false }));
  return { tab, page };
}

describe('a new visit continues the account’s last workflow', () => {
  it('restores the tab’s own Canvas record under its own conversation, before the workspace reads it', async () => {
    const { tab } = await lastVisit({ workflowId: 'workflow-ran' });
    const next = new Memory(), page = await document(next);
    expect(await page.start()).toMatchObject({ conversation: CONVERSATION, kept: false });
    expect(page.automaticCanvasVisit()).toBe(true);
    expect(page.current()).toBe(CONVERSATION);
    expect(next.getItem(EDITOR_WORKFLOW_STORAGE_KEY)).toBe(tab.getItem(EDITOR_WORKFLOW_STORAGE_KEY));
    // A reload of this tab now continues it by the tab's own rule; the visit is not begun twice.
    expect(next.getItem('flofi:active-conversation')).toBe(CONVERSATION);
    const reload = await document(next, '', 'reload');
    expect(reload.returningWorkflow(SCOPE)).toBeNull();
    expect(reload.automaticCanvasVisit()).toBe(false);
  });
  it('the later workflow of a conversation with several is the one that comes back', async () => {
    const { tab, page } = await lastVisit({ workflowId: 'workflow-first' });
    author(tab, 'workflow-second');
    page.rememberWorkflow(SCOPE, note(CONVERSATION, { workflowId: 'workflow-second' }));
    const next = new Memory();
    await (await document(next)).start();
    expect(next.getItem(EDITOR_WORKFLOW_STORAGE_KEY)).toContain('workflow-second');
    expect(next.getItem(EDITOR_WORKFLOW_STORAGE_KEY)).not.toContain('workflow-first');
  });
  it('retires automatic history return after reconciliation without deleting the tab record', async () => {
    const kept = true;
    const { page, tab } = await lastVisit({ kept });
    page.rememberWorkflow(SCOPE, note(CONVERSATION, { kept, started: true }));
    expect(browser.getItem(LAST)).not.toBeNull();
    page.rememberWorkflow(SCOPE, note(CONVERSATION, { kept, started: true, completed: true }));
    page.leave();
    expect(await (await document(new Memory())).start()).toBeNull();
    expect(await (await document(tab, '?c=' + CONVERSATION)).start()).toBeNull();
    expect(tab.getItem(EDITOR_WORKFLOW_STORAGE_KEY)).not.toBeNull();
  });

  it('a conversation the history keeps is handed to the shell once, and the Canvas stays empty meanwhile', async () => {
    await lastVisit({ kept: true });
    const next = new Memory(), page = await document(next);
    await page.start();
    expect(page.current()).not.toBe(CONVERSATION);
    expect(next.getItem(EDITOR_WORKFLOW_STORAGE_KEY)).toBeNull();
    expect(await page.takeArriving()).toMatchObject({ conversation: CONVERSATION, kept: true });
    expect(await page.takeArriving()).toBeNull();
  });
});
describe('it never takes the place of something newer, nor crosses an account', () => {
  it('another account, a guest or an unknown account starts empty', async () => {
    await lastVisit();
    for (const scope of [OTHER, 'guest', null]) expect(await (await document(new Memory())).start(scope)).toBeNull();
  });
  it('a conversation another tab shows is left to that tab, and comes back once that tab is gone', async () => {
    const { page: open } = await lastVisit();
    open.holdConversation(SCOPE, CONVERSATION);
    await Promise.resolve();
    const second = await document(new Memory());
    expect(await second.start()).not.toBeNull();
    expect(second.current()).not.toBe(CONVERSATION);
    expect(browser.getItem(LAST)).not.toBeNull();
    open.leave();
    const third = await document(new Memory());
    await third.start();
    expect(third.current()).toBe(CONVERSATION);
  });
  it('without Web Locks, or when the lock is never answered, the visit starts empty', async () => {
    await lastVisit();
    const page = await document(new Memory());
    vi.stubGlobal('navigator', {});
    expect(page.returningWorkflow(SCOPE)).toBeNull();
    vi.useFakeTimers();
    const silent = await document(new Memory());
    vi.stubGlobal('navigator', { locks: { request: () => new Promise(() => undefined) } });
    const started = silent.start();
    await vi.advanceTimersByTimeAsync(1_500);
    await started;
    expect(silent.current()).not.toBe(CONVERSATION);
  });
  it('a tab with work of its own, a visit carried through sign-in or an address that names a conversation keeps it', async () => {
    await lastVisit();
    const authored = new Memory(); author(authored, 'workflow-guest', newConversationId(), 'guest');
    expect((await document(authored)).returningWorkflow(SCOPE)).toBeNull();
    const carried = new Memory(); carried.setItem('flofi:v2-visit-conversations:v1', '{}');
    expect((await document(carried)).returningWorkflow(SCOPE)).toBeNull();
    expect((await document(new Memory(), '?c=' + newConversationId())).returningWorkflow(SCOPE)).toBeNull();
    // A session that expired: the same tab opened as a guest, did nothing, and signed in.
    const expired = new Memory();
    await (await document(expired)).start('guest');
    expect((await document(expired)).returningWorkflow(SCOPE)).not.toBeNull();
  });
  it('a new conversation is the newer choice; an older tab that did not change never writes over a newer one', async () => {
    const { tab, page } = await lastVisit(), fresh = newConversationId(), newer = newConversationId();
    // Another tab's newer workflow.
    const later = new Memory(), second = await document(later);
    author(later, 'workflow-newer', newer);
    second.rememberWorkflow(SCOPE, note(newer));
    page.focus();
    page.rememberWorkflow(SCOPE, note(CONVERSATION));
    expect(browser.getItem(LAST)).toContain(newer);
    // Nor after a plain reload; once its own workflow begins to run, that is the newest activity, and its reloads do not repeat it.
    page.leave();
    const reloaded = await document(tab, '', 'reload');
    reloaded.rememberWorkflow(SCOPE, note());
    expect(browser.getItem(LAST)).toContain(newer);
    reloaded.rememberWorkflow(SCOPE, note(CONVERSATION, { started: true }));
    expect(browser.getItem(LAST)).toContain(CONVERSATION);
    second.focus();
    author(later, 'workflow-newer-2', newer);
    second.rememberWorkflow(SCOPE, note(newer));
    const again = await document(tab, '', 'reload');
    again.rememberWorkflow(SCOPE, note());
    again.rememberWorkflow(SCOPE, note(CONVERSATION, { started: true }));
    expect(browser.getItem(LAST)).toContain(newer);
    page.focus();
    // The older tab starts a new conversation: only its own earlier one would be forgotten.
    page.rememberWorkflow(SCOPE, note(fresh, { resumable: false }));
    expect(browser.getItem(LAST)).toContain(newer);
    second.focus();
    second.rememberWorkflow(SCOPE, note(newConversationId(), { resumable: false }));
    expect(browser.getItem(LAST)).toBeNull();
    // Something new in the older tab's workflow is the newest activity again.
    page.focus();
    author(tab, 'workflow-again');
    page.rememberWorkflow(SCOPE, note(CONVERSATION));
    expect(browser.getItem(LAST)).toContain('workflow-again');
  });
  it('a reload that is still reading its kept conversation back does not make it the newest again', async () => {
    const { tab, page } = await lastVisit({ kept: true }), newer = newConversationId();
    const later = new Memory(), second = await document(later);
    author(later, 'workflow-newer', newer);
    second.rememberWorkflow(SCOPE, note(newer));
    page.leave();
    const reloaded = await document(tab, '?c=' + CONVERSATION, 'reload');
    reloaded.rememberWorkflow(SCOPE, note(newConversationId(), { resumable: false }));
    reloaded.rememberWorkflow(SCOPE, note(CONVERSATION, { kept: true }));
    expect(browser.getItem(LAST)).toContain(newer);
    // Its plan changed: now it is.
    reloaded.rememberWorkflow(SCOPE, note(CONVERSATION, { kept: true, revision: 2 }));
    expect(browser.getItem(LAST)).toContain(CONVERSATION);
  });
  it('a tab the browser brings back continues its own workflow, whatever another tab did since; one that had nothing to continue does not', async () => {
    const { tab, page } = await lastVisit(), newer = newConversationId();
    page.leave();
    const later = new Memory(), second = await document(later);
    author(later, 'workflow-newer', newer);
    second.rememberWorkflow(SCOPE, note(newer));
    const restored = await document(tab, '', 'back_forward');
    expect(await restored.start()).toMatchObject({ conversation: CONVERSATION });
    expect(restored.current()).toBe(CONVERSATION);
    expect(tab.getItem(EDITOR_WORKFLOW_STORAGE_KEY)).toContain('workflow-1');
    // A chat plan that never ran was not to be kept: neither does this bring it back.
    restored.rememberWorkflow(SCOPE, note(CONVERSATION, { resumable: false }));
    restored.leave();
    expect((await document(tab, '', 'back_forward')).returningWorkflow(SCOPE)).toBeNull();
  });
  it('the same tab is a new visit only after half an hour away', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const { tab, page } = await lastVisit();
    vi.setSystemTime(Date.now() + 5 * 60 * 60_000);
    page.leave();
    vi.setSystemTime(Date.now() + 29 * 60_000);
    expect((await document(tab)).returningWorkflow(SCOPE)).toBeNull();
    vi.setSystemTime(Date.now() + 2 * 60_000);
    const back = await document(tab);
    expect(await back.start()).toMatchObject({ conversation: CONVERSATION });
    expect(back.current()).toBe(CONVERSATION);
  });
  it('a new workflow asked for on the way here starts empty: from an approval, or typed on /board', async () => {
    await lastVisit();
    const board = new Memory(); board.setItem('flofi.flight.draft', 'swap 10 USDC to ETH');
    expect((await document(board)).returningWorkflow(SCOPE)).toBeNull();
    const approval = await document(new Memory());
    approval.beginAnew();
    expect(approval.returningWorkflow(SCOPE)).toBeNull();
  });
  it('after signing out in another tab, a page still open writes nothing of that account again', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const { tab, page } = await lastVisit();
    vi.setSystemTime(Date.now() + 1_000);
    forgetLastWorkflows(browser);
    author(tab, 'workflow-after');
    page.rememberWorkflow(SCOPE, note());
    expect(browser.getItem(LAST)).toBeNull();
    // The next page, signed in again, does.
    vi.setSystemTime(Date.now() + 1_000);
    const next = await document(tab);
    next.rememberWorkflow(SCOPE, note());
    expect(browser.getItem(LAST)).toContain('workflow-after');
  });
  it('a guest’s workflow this visit brought back by itself does not stand in the account’s way after signing in; one the person touched does', async () => {
    await lastVisit();
    const guest = new Memory(), first = await document(guest);
    author(guest, 'workflow-guest', CONVERSATION, 'guest');
    first.rememberWorkflow('guest', note());
    const tab = new Memory(), visit = await document(tab);
    expect(await visit.start('guest')).not.toBeNull();
    expect(tab.getItem(EDITOR_WORKFLOW_STORAGE_KEY)).toContain('workflow-guest');
    expect((await document(tab)).returningWorkflow(SCOPE)).not.toBeNull();
    author(tab, 'workflow-guest-edited', CONVERSATION, 'guest');
    expect((await document(tab)).returningWorkflow(SCOPE)).toBeNull();
  });
  it('the last tab to close is remembered when the newer one was left empty', async () => {
    const { page } = await lastVisit(), newer = newConversationId();
    const later = new Memory(), second = await document(later);
    author(later, 'workflow-newer', newer);
    second.rememberWorkflow(SCOPE, note(newer));
    second.rememberWorkflow(SCOPE, note(newConversationId(), { resumable: false }));
    expect(browser.getItem(LAST)).toBeNull();
    page.focus();
    page.rememberWorkflow(SCOPE, note());
    expect(browser.getItem(LAST)).toContain(CONVERSATION);
  });
});
