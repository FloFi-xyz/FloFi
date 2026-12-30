// SPDX-License-Identifier: AGPL-3.0-only
// BUILD-FLOFI-WORKFLOW-STATE-ISOLATION-001 (P0): a new browser visit continues nothing; only a tab the browser itself brings back continues its own workflow. The browser is doubled (storage per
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
const note = (conversation = CONVERSATION, now: Partial<Parameters<typeof import('./visit-recovery')['rememberWorkflow']>[1]> = {}) => ({ conversation, kept: false, resumable: true, ...now });
// The Canvas record's own validation is `domain/last-workflow.test.ts`'s; here any record this file writes is continuable.
vi.mock('../domain/editor-persistence', async original => ({ ...await original<typeof import('../domain/editor-persistence')>(),
  readPersistedEditor: (storage: { getItem(key: string): string | null }, thread: string) => { const value = JSON.parse(storage.getItem('flofi:editor-workflow:v1') ?? 'null') as { thread?: string; workflowId: string; drafts?: unknown[] } | null;
    return value && value.thread === thread ? { workflowId: value.workflowId, workflow: null, ...value.drafts ? { drafts: value.drafts } : {} } : null; } }));

beforeEach(() => { browser = new Memory(); locks = lockManager(); });
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });
/** A visit that authored a workflow and was closed. */
async function lastVisit(now: Partial<ReturnType<typeof note>> = {}) {
  const tab = new Memory(), page = await document(tab);
  await page.start();
  author(tab, 'workflow-1');
  tab.setItem('flofi:active-conversation', CONVERSATION);
  page.rememberWorkflow(SCOPE, note(CONVERSATION, now));
  page.leave();
  return { tab, page };
}

describe('a new visit starts with nothing of an earlier one', () => {
  it.each([['a plan', {}], ['a plan its history keeps', { kept: true }], ['a completed workflow', { completed: true }]])('%s left in another visit stays where it is listed', async (_name, now) => {
    await lastVisit(now);
    const next = new Memory(), page = await document(next);
    expect(await page.start()).toBeNull();
    expect(page.current()).not.toBe(CONVERSATION);
    expect(next.getItem(EDITOR_WORKFLOW_STORAGE_KEY)).toBeNull();
    expect(await page.takeArriving()).toBeNull();
    // Nothing of a workflow is kept across visits: no later page has one to put back.
    expect([...browser.data.keys()]).toEqual([]);
  });
  it('the address opened again in the same tab, however long after, starts a new conversation', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const { tab } = await lastVisit();
    for (const later of [60_000, 24 * 60 * 60_000]) {
      vi.setSystemTime(Date.now() + later);
      const page = await document(tab);
      expect(await page.start()).toBeNull();
      expect(page.current()).not.toBe(CONVERSATION);
    }
  });
  it('a record an earlier version of FloFi kept is removed unread, whoever it belongs to', async () => {
    const editor = (() => { const tab = new Memory(); author(tab, 'workflow-old'); return tab.getItem(EDITOR_WORKFLOW_STORAGE_KEY); })();
    for (const scope of [SCOPE, OTHER, 'guest']) browser.setItem(LAST_WORKFLOW_PREFIX + scope, JSON.stringify({ format: 'flofi.v2-last-workflow.v1', savedAt: Date.now(), conversation: CONVERSATION, kept: false, editor }));
    browser.setItem('flofi:lang', 'PT');
    const tab = new Memory(), page = await document(tab);
    expect(await page.start()).toBeNull();
    expect(page.current()).not.toBe(CONVERSATION);
    expect(browser.getItem(LAST)).toBeNull();
    expect([...browser.data.keys()]).toEqual(['flofi:lang']);
    expect(tab.getItem(EDITOR_WORKFLOW_STORAGE_KEY)).toBeNull();
  });
});
describe('a tab the browser itself brings back continues its own conversation', () => {
  it('with its own Canvas record, before the workspace reads it', async () => {
    const { tab } = await lastVisit(), page = await document(tab, '', 'back_forward');
    expect(await page.start()).toMatchObject({ conversation: CONVERSATION, kept: false });
    expect(page.current()).toBe(CONVERSATION);
    expect(tab.getItem(EDITOR_WORKFLOW_STORAGE_KEY)).toContain('workflow-1');
  });
  it('one the history keeps is handed to the shell once, and the Canvas waits for it', async () => {
    const { tab } = await lastVisit({ kept: true }), page = await document(tab, '', 'back_forward');
    await page.start();
    expect(page.current()).not.toBe(CONVERSATION);
    expect(await page.takeArriving()).toMatchObject({ conversation: CONVERSATION, kept: true });
    expect(await page.takeArriving()).toBeNull();
  });
  it('never a completed workflow, one that was not to be kept, another account’s, or a conversation left for a new one', async () => {
    for (const now of [{ completed: true }, { kept: true, completed: true }, { resumable: false }]) expect((await document((await lastVisit(now)).tab, '', 'back_forward')).returningWorkflow(SCOPE)).toBeNull();
    const { tab } = await lastVisit();
    for (const scope of [OTHER, 'guest', null]) expect((await document(tab, '', 'back_forward')).returningWorkflow(scope)).toBeNull();
    const { tab: left, page } = await lastVisit();
    page.rememberWorkflow(SCOPE, note(newConversationId(), { resumable: false }));
    expect((await document(left, '', 'back_forward')).returningWorkflow(SCOPE)).toBeNull();
  });
  it('a reload still reading its kept conversation back does not forget it', async () => {
    const { tab } = await lastVisit({ kept: true }), reloaded = await document(tab, '?c=' + CONVERSATION, 'reload');
    reloaded.rememberWorkflow(SCOPE, note(newConversationId(), { resumable: false }));
    expect((await document(tab, '', 'back_forward')).returningWorkflow(SCOPE)).toMatchObject({ conversation: CONVERSATION });
  });
  it('not over an address that names a conversation, a visit carried through sign-in, or a new workflow asked for on the way here', async () => {
    const { tab } = await lastVisit(), back = (search = '') => document(tab, search, 'back_forward');
    expect((await back('?c=' + newConversationId())).returningWorkflow(SCOPE)).toBeNull();
    const approval = await back(); approval.beginAnew();
    expect(approval.returningWorkflow(SCOPE)).toBeNull();
    for (const key of ['flofi:v2-visit-conversations:v1', 'flofi.flight.draft']) {
      tab.setItem(key, '{}'); expect((await back()).returningWorkflow(SCOPE)).toBeNull(); tab.removeItem(key);
    }
    expect((await back()).returningWorkflow(SCOPE)).not.toBeNull();
  });
  it('a conversation another tab shows is left to that tab; without Web Locks, or when the lock is never answered, it starts empty', async () => {
    const { tab, page: open } = await lastVisit();
    const release = open.holdConversation(SCOPE, CONVERSATION);
    await Promise.resolve();
    const second = await document(tab, '', 'back_forward');
    expect(await second.start()).not.toBeNull();
    expect(second.current()).not.toBe(CONVERSATION);
    release();
    const third = await document(tab, '', 'back_forward');
    vi.stubGlobal('navigator', {});
    expect(third.returningWorkflow(SCOPE)).toBeNull();
    vi.useFakeTimers();
    const silent = await document(tab, '', 'back_forward');
    vi.stubGlobal('navigator', { locks: { request: () => new Promise(() => undefined) } });
    const started = silent.start();
    await vi.advanceTimersByTimeAsync(1_500);
    await started;
    expect(silent.current()).not.toBe(CONVERSATION);
  });
  it('after signing out in another tab, a page still open notes nothing of that account again', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const { tab, page } = await lastVisit();
    tab.removeItem('flofi:v2-remembered:v1');
    vi.setSystemTime(Date.now() + 1_000);
    forgetLastWorkflows(browser as unknown as Storage);
    page.rememberWorkflow(SCOPE, note());
    expect(tab.getItem('flofi:v2-remembered:v1')).toBeNull();
    vi.setSystemTime(Date.now() + 1_000);
    (await document(tab)).rememberWorkflow(SCOPE, note());
    expect(tab.getItem('flofi:v2-remembered:v1')).toContain(CONVERSATION);
  });
});
