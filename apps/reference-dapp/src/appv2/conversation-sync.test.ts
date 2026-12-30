// SPDX-License-Identifier: AGPL-3.0-only
// BUILD-FLOFI-CONVERSATION-HISTORY-001: the V2 writer of the account's history, with the server actions as recording doubles (nothing is
// stored; every call is inspected). Proven: a deleted conversation is never written again; turning history on never uploads what this visit
// said before (only the person's "Keep them" does); a write arriving mid-write is folded into the NEWEST snapshot; requests are bounded in bytes;
// a state conflict never overwrites another device's state; after a reopen no state is written until the plan read is shown; a sign-in stash is
// read once. Final review (2026-12-06): what is said while history is off is never written after it is turned on again; a page that never read it
// off treats earlier conversations as earlier; every write and deletion names the page's account and stops after another account signs in; "Keep
// them" and a sync of the same conversation never write it twice; a choice is followed by a fresh read; a carried guest copy expires at rest.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SemanticWorkflow } from '@defi-workflow-engine/workflow-contracts';
import type { ChatMessage } from '../domain/chat-message';
import { CONVERSATION_LIMITS, newConversationId } from '../domain/conversation-history';

type Call = { readonly name: string; readonly args: readonly unknown[]; refused?: boolean };
const f = vi.hoisted(() => ({ calls: [] as Call[], status: { available: true, erasable: true, signedIn: true, enabled: true, kept: 0, noticeVersion: 1, changedAt: null as string | null },
  gate: null as null | Promise<void>, conflict: false, read: null as unknown, disabled: false, session: 'scope-account-a', listed: [] as unknown[],
  openingFails: false, openingGate: null as null | Promise<void> }));
/** The writes and deletions that name the page's account (their last argument). */
const SCOPED = new Set(['createConversationRecord', 'appendConversationMessages', 'saveConversationState', 'renameConversationRecord', 'pinConversationRecord',
  'deleteConversationRecord', 'deleteAllConversations', 'setConversationHistory']);
vi.mock('../app/conversation-action', () => {
  const record = (name: string) => async (...args: unknown[]) => {
    f.calls.push({ name, args });
    if (name === 'createConversationRecord' && f.gate) await f.gate;
    if (SCOPED.has(name) && args.at(-1) !== f.session) { f.calls.at(-1)!.refused = true; return { ok: false, code: 'ACCOUNT_SESSION_CHANGED' }; }
    if (name === 'appendConversationMessages' && f.disabled) { f.calls.at(-1)!.refused = true; return { ok: false, code: 'CONVERSATION_HISTORY_DISABLED' }; }
    switch (name) {
      case 'conversationHistoryStatus': return f.status;
      case 'listConversations': return { ok: true, value: { items: [], next: null } };
      case 'conversationHistoryOpening': {
        const answer = { status: f.status, first: f.status.available ? { ok: true, value: { items: f.listed, next: null } } : null };
        if (f.openingGate) await f.openingGate;
        if (f.openingFails) throw new Error('offline');
        return answer;
      }
      case 'createConversationRecord': return { ok: true, value: { conversation: { stateVersion: 0 }, created: true } };
      case 'appendConversationMessages': return { ok: true, value: { appended: (args[1] as unknown[]).length, messageCount: 0 } };
      case 'saveConversationState': return f.conflict ? { ok: false, code: 'CONVERSATION_STATE_CONFLICT', stateVersion: 9 } : { ok: true, value: { stateVersion: (args[2] as number) + 1 } };
      case 'readConversationRecord': return f.read;
      default: return { ok: true, value: null };
    }
  };
  return Object.fromEntries(['appendConversationMessages', 'conversationHistoryOpening', 'conversationHistoryStatus', 'createConversationRecord', 'deleteAllConversations', 'deleteConversationRecord',
    'exportConversations', 'listConversations', 'pinConversationRecord', 'readConversationRecord', 'renameConversationRecord', 'saveConversationState', 'searchConversations',
    'setConversationHistory'].map(name => [name, record(name)]));
});
// BUILD-FLOFI-TOKEN-SELECTOR-WORKSPACE-001 (P05): a kept conversation is read through the GET route `/api/conversations/read` (outside the page's
// Server Action queue); the double records it under the action it serves, with the same arguments (id, after, the page's account).
const routeRead = async (url: string, init?: { headers?: Record<string, string> }) => {
  const query = new URL(url, 'https://flofi.test').searchParams;
  f.calls.push({ name: 'readConversationRecord', args: [query.get('id'), Number(query.get('after')), init?.headers?.['x-flofi-conversation-scope'] ?? null] });
  return { json: async () => f.read };
};
vi.stubGlobal('fetch', routeRead);
const sync = await import('./conversation-sync');
const recents = await import('./recents');

const plan = { workflowId: 'workflow-1', revision: 3, nodes: [], resourceEdges: [] } as unknown as SemanticWorkflow;
const said = (...texts: string[]): ChatMessage[] => texts.map((text, id) => ({ id, role: id % 2 ? 'flofi' : 'you', text }) as ChatMessage);
const snapshot = (id: string, messages: readonly ChatMessage[], workflow = plan) => ({ id, messages, workflow, name: 'Plan', canvasOpen: false, clarification: null });
const named = (name: string) => f.calls.filter(call => call.name === name);
/** What the server kept: appends it accepted (a refused request keeps nothing). */
const appended = (id: string) => named('appendConversationMessages').filter(call => call.args[0] === id && !call.refused)
  .flatMap(call => (call.args[1] as { message: ChatMessage }[]).map(item => item.message.text));
const settle = async () => { for (let i = 0; i < 8; i++) await new Promise(resolve => setTimeout(resolve, 0)); };
beforeEach(() => {
  vi.stubGlobal('fetch', routeRead);
  f.calls = []; f.gate = null; f.listed = []; f.openingFails = false; f.openingGate = null; f.conflict = false; f.read = null; f.disabled = false; f.session = 'scope-account-a';
  f.status = { available: true, erasable: true, signedIn: true, enabled: true, kept: 0, noticeVersion: 1, changedAt: null };
  sync.forgetConversationSync(); recents.forgetRecentConversations(); sync.bindConversationScope('scope-account-a');
  recents.setHistoryStatus({ available: true, erasable: true, signedIn: true, enabled: true, kept: 0 });
});

describe('APPV2 conversation history writer', () => {
  it('creates a conversation on its first message, then appends only what is new, under one writer reference', async () => {
    const id = newConversationId();
    await sync.syncConversation(snapshot(id, said('swap 1 USDC', 'Added.')));
    await sync.syncConversation(snapshot(id, said('swap 1 USDC', 'Added.', 'and 2 more')));
    expect(named('createConversationRecord').map(call => call.args)).toEqual([[id, 'swap 1 USDC', 'scope-account-a']]);
    expect(appended(id)).toEqual(['swap 1 USDC', 'Added.', 'and 2 more']);
    const refs = named('appendConversationMessages').flatMap(call => (call.args[1] as { ref: string }[]).map(item => item.ref.split(':')[0]));
    expect(new Set(refs).size).toBe(1);
  });

  it('never writes a deleted conversation again: deleted alone, deleted with all, or deleted while it was being created', async () => {
    const one = newConversationId(), two = newConversationId(), three = newConversationId();
    for (const id of [one, two]) {
      await sync.syncConversation(snapshot(id, said('hello there')));
      recents.rememberConversation({ id, workflow: plan, name: 'Plan', messages: said('hello there'), canvasOpen: false }, 1);
      recents.markPersisted(id);
    }
    await sync.deleteRecent(recents.conversationsState().entries.find(entry => entry.id === one)!);
    await sync.syncConversation(snapshot(one, said('hello there', 'reply', 'more')));
    expect(await sync.deleteAllKept()).toBe(true);
    await sync.syncConversation(snapshot(two, said('hello there', 'reply', 'more')));
    expect(named('createConversationRecord').map(call => call.args[0])).toEqual([one, two]);
    expect(appended(one)).toEqual(['hello there']); expect(appended(two)).toEqual(['hello there']);
    // Deleted while its creation was in flight: the deletion stands (the record is deleted again once it exists).
    let release!: () => void;
    f.gate = new Promise(resolve => { release = resolve; });
    const writing = sync.syncConversation(snapshot(three, said('third')));
    recents.rememberConversation({ id: three, workflow: plan, name: 'Plan', messages: said('third'), canvasOpen: false }, 2);
    await settle();
    const deleting = sync.deleteRecent(recents.conversationsState().entries.find(entry => entry.id === three)!);
    release(); await writing; await deleting;
    expect(named('deleteConversationRecord').filter(call => call.args[0] === three).length).toBeGreaterThanOrEqual(1);
    expect(appended(three)).toEqual([]);
  });

  it('never uploads what this visit said before history was turned on; the person\'s own "Keep them" does', async () => {
    recents.setHistoryStatus({ available: true, erasable: true, signedIn: true, enabled: false, kept: 0 });
    const earlier = newConversationId(), later = newConversationId();
    await sync.syncConversation(snapshot(earlier, said('before opting in')));
    recents.rememberConversation({ id: earlier, workflow: plan, name: 'Plan', messages: said('before opting in'), canvasOpen: false }, 1);
    expect(named('createConversationRecord')).toEqual([]);
    // Turned on (here or on another device): the earlier conversation is left for the person's choice; a new one is kept.
    await sync.refreshHistory();
    await sync.syncConversation(snapshot(earlier, said('before opting in', 'reply', 'after opting in')));
    await sync.syncConversation(snapshot(later, said('a new conversation')));
    expect(named('createConversationRecord').map(call => call.args[0])).toEqual([later]);
    expect(recents.visitConversations().map(entry => entry.id)).toEqual([earlier]);
    expect(await sync.keepVisit(sync.visitItems())).toBe(1);
    expect(named('createConversationRecord').map(call => call.args[0])).toEqual([later, earlier]);
  });

  it('folds a write that arrives mid-write into the NEWEST snapshot: nothing said meanwhile is lost', async () => {
    const id = newConversationId();
    let release!: () => void;
    f.gate = new Promise(resolve => { release = resolve; });
    const first = sync.syncConversation(snapshot(id, said('swap 1 USDC')));
    await settle();
    void sync.syncConversation(snapshot(id, said('swap 1 USDC', 'Which network?')));
    void sync.syncConversation(snapshot(id, said('swap 1 USDC', 'Which network?', 'Base')));
    release(); await first; await settle();
    expect(appended(id)).toEqual(['swap 1 USDC', 'Which network?', 'Base']);
  });

  it('sends bounded requests (count and bytes), and never sends a message that may hold a secret', () => {
    const long = 'FloFi summary. '.repeat(4_000);
    const messages = [{ id: 0, role: 'you', text: 'my seed phrase is abandon ability able about above absent absorb abstract absurd abuse access accident' },
      ...Array.from({ length: 30 }, (_, index) => ({ id: index + 1, role: 'flofi', text: long }))] as ChatMessage[];
    const batches = sync.messageBatches(messages, 'abcdefghijklmnopqrstuvwxyz');
    expect(batches.length).toBeGreaterThan(1);
    for (const batch of batches) {
      expect(batch.items.length).toBeLessThanOrEqual(CONVERSATION_LIMITS.appendBatch);
      expect(new TextEncoder().encode(JSON.stringify(batch.items)).length).toBeLessThanOrEqual(CONVERSATION_LIMITS.appendBytes);
    }
    expect(batches.flatMap(batch => batch.ids)).toEqual(messages.map(message => message.id));
    expect(batches.flatMap(batch => batch.items).some(item => item.message.role === 'you')).toBe(false);
  });

  it('waits for the flushed state write before reading a conversation reopened in the same visit', async () => {
    const id = newConversationId(), messages = said('show my perps positions', 'Positions listed');
    let release!: () => void;
    f.gate = new Promise(resolve => { release = resolve; });
    f.read = { ok: true, value: { id, messages, next: null, stateVersion: 1, state: null } };
    const writing = sync.syncConversation(snapshot(id, messages));
    const reading = sync.readKept(id);
    await settle();
    expect(named('readConversationRecord')).toEqual([]);
    release();
    await writing; await reading;
    expect(f.calls.map(call => call.name)).toEqual(['createConversationRecord', 'appendConversationMessages', 'saveConversationState', 'readConversationRecord']);
  });

  it('never overwrites another device\'s newer state after a conflict, and writes no state after a reopen until the plan read is shown', async () => {
    const id = newConversationId();
    f.conflict = true;
    await sync.syncConversation(snapshot(id, said('swap 1 USDC')));
    await sync.syncConversation(snapshot(id, said('swap 1 USDC'), { ...plan, revision: 4 } as SemanticWorkflow));
    expect(named('saveConversationState')).toHaveLength(1);
    // Reopened: the kept plan is at revision 7; this page still shows revision 3 until the Editor restores it.
    f.conflict = false; f.calls = [];
    const kept = newConversationId();
    f.read = { ok: true, value: { id: kept, messages: said('kept'), next: null, stateVersion: 5,
      state: { format: 'flofi.conversation-state.v1', name: 'Plan', workflowId: 'workflow-1', workflow: { ...plan, revision: 7 }, canvas: { open: false }, clarification: null } } };
    expect(await sync.readKept(kept)).toMatchObject({ workflow: { revision: 7 } });
    await sync.syncConversation(snapshot(kept, [...said('kept'), { id: 1, role: 'you', text: 'more' } as ChatMessage]));
    expect(named('saveConversationState')).toEqual([]);
    expect(appended(kept)).toEqual(['more']);
    await sync.syncConversation(snapshot(kept, [...said('kept'), { id: 1, role: 'you', text: 'more' } as ChatMessage], { ...plan, revision: 7, nodes: [{ nodeId: 'a', actionType: 'swap' }] } as unknown as SemanticWorkflow));
    expect(named('saveConversationState').map(call => call.args[2])).toEqual([5]);
  });

  it('never writes what was said while history was off, even after it is turned on again (here or after a refusal from another device)', async () => {
    const id = newConversationId();
    await sync.syncConversation(snapshot(id, said('kept from the start', 'Added.')));
    recents.setHistoryStatus({ available: true, erasable: true, signedIn: true, enabled: false, kept: 1 });
    await sync.syncConversation(snapshot(id, said('kept from the start', 'Added.', 'said while off', 'Reply while off.')));
    recents.setHistoryStatus({ available: true, erasable: true, signedIn: true, enabled: true, kept: 1 });
    await sync.syncConversation(snapshot(id, said('kept from the start', 'Added.', 'said while off', 'Reply while off.', 'after turning it on')));
    expect(appended(id)).toEqual(['kept from the start', 'Added.', 'after turning it on']);
    // Turned off on another device: the refused batch is never sent again once it is back on.
    const other = newConversationId();
    await sync.syncConversation(snapshot(other, said('first')));
    f.disabled = true;
    await sync.syncConversation(snapshot(other, said('first', 'refused while off')));
    f.disabled = false;
    await sync.syncConversation(snapshot(other, said('first', 'refused while off', 'later')));
    expect(appended(other)).toEqual(['first', 'later']);
  });

  it('final review (DP-1): keeps no open question of a conversation in which something was said while history was off', async () => {
    // An exact Send's destination question, kept with the plan it was asked against.
    const question = { message: { id: 1, role: 'flofi', text: 'Which wallet should receive it?' }, after: 'send 5 USDC on Base', buyBitcoin: null,
      bound: { workflowId: 'workflow-1', revision: 3, digest: 'digest', wallet: null }, destination: { request: 'send 5 USDC on Base', network: 'Base' } } as unknown as ReturnType<typeof snapshot>['clarification'];
    const id = newConversationId();
    const states = () => named('saveConversationState').filter(call => call.args[0] === id).map(call => (call.args[1] as { clarification: unknown }).clarification);
    await sync.syncConversation({ ...snapshot(id, said('kept from the start', 'Added.')), clarification: question });
    expect(states()).toEqual([expect.objectContaining({ after: 'send 5 USDC on Base' })]);
    recents.setHistoryStatus({ available: true, erasable: true, signedIn: true, enabled: false, kept: 1 });
    await sync.syncConversation(snapshot(id, said('kept from the start', 'Added.', 'swap 1 USDC to WETH', 'Done.')));
    recents.setHistoryStatus({ available: true, erasable: true, signedIn: true, enabled: true, kept: 1 });
    await sync.syncConversation({ ...snapshot(id, said('kept from the start', 'Added.', 'swap 1 USDC to WETH', 'Done.', 'send 5 USDC on Base', 'Which wallet?')), clarification: question });
    expect(appended(id)).toEqual(['kept from the start', 'Added.', 'send 5 USDC on Base', 'Which wallet?']);
    expect(states().at(-1)).toBeNull();
  });

  it('MASTER-003 P13: moving inside the page reads the list again only when it is a minute old, and never for a guest', async () => {
    const reads = () => named('conversationHistoryOpening').length, later = async (work: () => Promise<void>) => {
      const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + sync.HISTORY_FRESH_MS); try { await work(); } finally { clock.mockRestore(); } };
    await sync.refreshHistory(); expect(reads()).toBe(1);
    await sync.refreshStaleHistory(); await sync.refreshStaleHistory(); expect(reads()).toBe(1);
    await later(async () => { await sync.refreshStaleHistory(); expect(reads()).toBe(2); await sync.refreshStaleHistory(); expect(reads()).toBe(2); });
    // A guest's page, once it was answered: a sign-in loads a new document, which reads the list.
    sync.forgetConversationSync(); recents.setHistoryStatus({ available: false, erasable: false, signedIn: false, enabled: false, kept: null });
    f.status = { ...f.status, available: false, signedIn: false, enabled: false }; f.calls = [];
    await sync.refreshHistory(); await sync.refreshStaleHistory(); await later(() => sync.refreshStaleHistory()); expect(reads()).toBe(1);
  });
  it('MASTER-003 P13: a list read that failed, or that no longer finds the page’s account signed in, is asked again on the next move', async () => {
    const reads = () => named('conversationHistoryOpening').length, listed = f.status;
    f.openingFails = true; await sync.refreshHistory(); f.openingFails = false; expect(reads()).toBe(1);
    f.status = { ...listed, available: false, signedIn: false, enabled: false }; await sync.refreshStaleHistory(); expect(reads()).toBe(2);
    f.status = listed; await sync.refreshStaleHistory(); expect(reads()).toBe(3); expect(recents.conversationsState().status.signedIn).toBe(true);
    await sync.refreshStaleHistory(); expect(reads()).toBe(3);
  });
  it('P10: a page loaded for one account never lists another one signed in elsewhere, and lists nothing kept once nobody is signed in', async () => {
    const mine = newConversationId(), theirs = newConversationId(), known = f.status;
    const header = (id: string, title: string) => ({ id, title, titleCustom: true, pinned: false, messageCount: 1, lastActivityAt: '2026-12-01T10:00:00.000Z' });
    const titles = () => recents.conversationsState().entries.map(entry => entry.title);
    f.listed = [header(mine, 'Mine')]; await sync.refreshHistory();
    expect(named('conversationHistoryOpening').at(-1)!.args).toEqual(['scope-account-a']); expect(titles()).toContain('Mine');
    f.status = { ...known, available: false, signedIn: false, enabled: false }; await sync.refreshHistory(true); expect(titles()).not.toContain('Mine');
    f.status = known; await sync.refreshHistory(true); expect(titles()).toContain('Mine');
    // Another account answers (another tab signed in to it): nothing of it is listed, and this page says so instead of writing on.
    f.listed = [header(theirs, 'Theirs')]; f.status = { ...known, accountChanged: true } as typeof known; await sync.refreshHistory(true);
    expect(titles()).not.toContain('Theirs'); expect(recents.conversationsState().accountChanged).toBe(true);
    const before = f.calls.length; await sync.refreshHistory(true); expect(await sync.downloadKept()).toBe(false); expect(f.calls.length).toBe(before);
  });
  it('P10: a status the server could not read is not "nobody is signed in": what the page knew stays, and it is asked again', async () => {
    const id = newConversationId();
    f.listed = [{ id, title: 'Kept', titleCustom: true, pinned: false, messageCount: 1, lastActivityAt: '2026-12-01T10:00:00.000Z' }];
    const known = f.status; await sync.refreshHistory(); expect(recents.conversationsState().status.signedIn).toBe(true); expect(sync.historyAnswered()).toBe(true);
    f.status = { ...known, available: false, signedIn: false, enabled: false, unread: true } as typeof known; await sync.refreshHistory(true);
    expect(recents.conversationsState().status.signedIn).toBe(true); expect(recents.conversationsState().entries.map(entry => entry.id)).toContain(id);
    // KAN-154: it is said as a read that failed, and no longer once one answers.
    expect(sync.historyUnread()).toBe(true);
    f.status = known; const before = named('conversationHistoryOpening').length; await sync.refreshStaleHistory(); expect(named('conversationHistoryOpening').length).toBe(before + 1);
  });
  it('KAN-154: a session that ended is an answer; a request or a list that failed is not, and the next read that works says so', async () => {
    const known = f.status; f.openingFails = true; await sync.refreshHistory(); expect([sync.historyUnread(), sync.historyAnswered()]).toEqual([true, false]);
    f.openingFails = false; f.status = { ...known, available: false, signedIn: false, enabled: false }; await sync.refreshHistory(true); expect([sync.historyUnread(), sync.historyAnswered()]).toEqual([false, true]);
    f.status = known; await sync.refreshHistory(true); expect([sync.historyUnread(), recents.conversationsState().status.signedIn]).toEqual([false, true]);
  });
  it('MASTER-003 P13: a list still being read when a rename lands is read once more, so the old title never stays', async () => {
    const id = newConversationId(), header = (title: string) => ({ id, title, titleCustom: true, pinned: false, messageCount: 1, lastActivityAt: '2026-12-01T10:00:00.000Z' });
    f.listed = [header('Old title')]; await sync.refreshHistory();
    let release!: () => void; f.openingGate = new Promise(resolve => { release = resolve; });
    const reading = sync.refreshHistory(true);
    await sync.renameRecent(recents.conversationsState().entries.find(entry => entry.id === id)!, 'New title');
    // The read that began before the rename answers with the old title; the one after it, with the new.
    f.listed = [header('New title')]; release(); await reading; await settle();
    expect(named('conversationHistoryOpening')).toHaveLength(3); expect(recents.conversationsState().entries.find(entry => entry.id === id)?.title).toBe('New title');
  });
  it('treats a conversation as earlier when history was turned on after this page began, even if this page never read it off', async () => {
    recents.setHistoryStatus({ available: false, erasable: false, signedIn: true, enabled: false, kept: null });
    const id = newConversationId();
    await sync.syncConversation(snapshot(id, said('said before it was turned on elsewhere')));
    recents.rememberConversation({ id, workflow: plan, name: 'Plan', messages: said('said before it was turned on elsewhere'), canvasOpen: false }, 1);
    f.status = { ...f.status, enabled: true, changedAt: new Date().toISOString() };
    await sync.refreshHistory();
    await sync.syncConversation(snapshot(id, said('said before it was turned on elsewhere', 'reply')));
    expect(named('createConversationRecord')).toEqual([]);
    expect(recents.visitConversations().map(entry => entry.id)).toEqual([id]);
  });

  it('names the page\'s account on every write and deletion; after another account signs in elsewhere it writes nothing and deletes nothing', async () => {
    const id = newConversationId();
    await sync.syncConversation(snapshot(id, said('as account A')));
    recents.rememberConversation({ id, workflow: plan, name: 'Plan', messages: said('as account A'), canvasOpen: false }, 1);
    recents.markPersisted(id);
    const entry = recents.conversationsState().entries.find(item => item.id === id)!;
    expect(f.calls.filter(call => SCOPED.has(call.name)).every(call => call.args.at(-1) === 'scope-account-a')).toBe(true);
    f.session = 'scope-account-b';
    await sync.syncConversation(snapshot(id, said('as account A', 'reply', 'typed after B signed in')));
    // The deletion is refused (never reported as done for the other account), and the conversation stays listed here.
    expect(await sync.deleteRecent(entry)).toBe(false);
    expect(recents.conversationsState().entries.some(item => item.id === id)).toBe(true);
    // This page writes nothing more, whatever the session is later.
    f.session = 'scope-account-a';
    await sync.syncConversation(snapshot(id, said('as account A', 'reply', 'typed after B signed in', 'more')));
    expect(appended(id)).toEqual(['as account A']);
    expect(named('listConversations')).toEqual([]);
    // Final review (security, DP-3): nor does it read another account's history afterwards (status, list, search, more, a kept one, the download).
    const before = f.calls.length;
    await sync.chooseHistory(false);
    expect(await sync.searchKept('as')).toEqual([]);
    await sync.loadMoreConversations();
    expect(await sync.readKept(id)).toBe('MISSING');
    expect(await sync.downloadKept()).toBe(false);
    await sync.refreshHistory(true);
    expect(f.calls.slice(before).map(call => call.name)).toEqual(['setConversationHistory']);
  });

  it('"Keep them" and a sync of the same conversation never write it twice: the sync waits until it is kept', async () => {
    recents.setHistoryStatus({ available: true, erasable: true, signedIn: true, enabled: false, kept: 0 });
    const id = newConversationId();
    await sync.syncConversation(snapshot(id, said('before opting in')));
    recents.rememberConversation({ id, workflow: plan, name: 'Plan', messages: said('before opting in'), canvasOpen: false }, 1);
    await sync.refreshHistory();
    let release!: () => void;
    f.gate = new Promise(resolve => { release = resolve; });
    const keeping = sync.keepVisit(sync.visitItems());
    await settle();
    await sync.syncConversation(snapshot(id, said('before opting in', 'reply arriving meanwhile')));
    release(); expect(await keeping).toBe(1); await settle();
    await sync.syncConversation(snapshot(id, said('before opting in', 'reply arriving meanwhile', 'after keeping')));
    // Kept once: the person's earlier words by "Keep them", then what follows (the reply that arrived while keeping included), each once.
    expect(named('createConversationRecord').map(call => call.args[0])).toEqual([id]);
    expect(appended(id)).toEqual(['before opting in', 'reply arriving meanwhile', 'after keeping']);
  });

  it('follows a choice with a fresh read, never with an older read still in flight', async () => {
    recents.setHistoryStatus({ available: true, erasable: true, signedIn: true, enabled: false, kept: 0 });
    f.status = { ...f.status, enabled: false };
    const older = sync.refreshHistory();
    f.status = { ...f.status, enabled: true, changedAt: new Date().toISOString() };
    expect(await sync.chooseHistory(true)).toBe(true);
    await older;
    expect(recents.conversationsState().status.enabled).toBe(true);
  });

  it('never keeps a numbered recovery phrase, a Bitcoin private key or a model message that repeats a phrase', () => {
    const phrase = 'abandon ability able about above absent absorb abstract absurd abuse access accident'.split(' ');
    const wif = 'K' + '1'.repeat(0) + 'zdR9iGJ7hWNbYBTyc8CgVv1bTRcAp7tJmfKqq7b7Fy8U4aTLYEZ'.slice(0, 51);
    const messages = [
      { id: 0, role: 'you', text: phrase.map((word, index) => `${index + 1} ${word}`).join(' ') },
      { id: 1, role: 'you', text: phrase.map((word, index) => `${index + 1}\n${word}`).join('\n') },
      { id: 2, role: 'you', text: `import this key ${wif} please` },
      { id: 3, role: 'ai', text: `You wrote: ${phrase.join(' ')}.` },
      { id: 4, role: 'you', text: 'swap 1 ETH to USDC on Base, then bridge 2 USDC to Arbitrum' },
    ] as ChatMessage[];
    expect(wif).toHaveLength(52);
    expect(sync.messageBatches(messages, 'abcdefghijklmnopqrstuvwxyz').flatMap(batch => batch.items).map(item => item.message.id)).toEqual([4]);
  });

  it('removes a carried guest copy that has expired from the tab; signing out removes it with the tab\'s chat', async () => {
    const store = new Map<string, string>();
    const sessionStorage = { getItem: (key: string) => store.get(key) ?? null, setItem: (key: string, value: string) => void store.set(key, value), removeItem: (key: string) => void store.delete(key),
      key: (index: number) => [...store.keys()][index] ?? null, get length() { return store.size; } };
    vi.stubGlobal('window', { sessionStorage });
    try {
      store.set('flofi:v2-visit-conversations:v1', JSON.stringify({ savedAt: Date.now() - 31 * 60_000, items: [] }));
      sync.expireStashedVisit();
      expect(store.size).toBe(0);
      store.set('flofi:v2-visit-conversations:v1', JSON.stringify({ savedAt: Date.now(), items: [] }));
      sync.expireStashedVisit();
      expect(store.size).toBe(1);
      const { forgetConversations } = await import('../domain/conversation-persistence');
      forgetConversations(sessionStorage);
      expect(store.size).toBe(0);
    } finally { vi.unstubAllGlobals(); }
  });

  it('reads a sign-in stash once: removed from the tab at once, so another account later in this tab never sees it', () => {
    const store = new Map<string, string>();
    const sessionStorage = { getItem: (key: string) => store.get(key) ?? null, setItem: (key: string, value: string) => void store.set(key, value), removeItem: (key: string) => void store.delete(key) };
    vi.stubGlobal('window', { sessionStorage });
    try {
      const id = newConversationId();
      store.set('flofi:v2-visit-conversations:v1', JSON.stringify({ savedAt: Date.now(), items: [{ id, title: 'guest', messages: said('guest'), state: null }] }));
      expect(sync.stashedVisit().map(item => item.id)).toEqual([id]);
      expect(store.size).toBe(0);
      sync.dropStashedVisit();
      expect(sync.stashedVisit()).toEqual([]);
    } finally { vi.unstubAllGlobals(); }
  });

  // Review CHAT-4: the shell writes the conversation shown a moment after each change; leaving it within that moment never drops the write.
  it('runs the write scheduled for a conversation at once when another one is shown or the page is left: what was said just before is written', async () => {
    const left = newConversationId(), next = newConversationId(), runs: string[] = [];
    sync.scheduleConversationSync(left, () => runs.push('left: earlier'), 60_000);
    sync.scheduleConversationSync(left, () => { runs.push('left: newest'); void sync.syncConversation(snapshot(left, said('send 5 USDC on Arbitrum', 'To which wallet?'))); }, 60_000);
    expect(runs).toEqual([]);
    // Another conversation is shown before the write ran: the one left is written now, with its newest snapshot only.
    sync.scheduleConversationSync(next, () => runs.push('next'), 60_000);
    expect(runs).toEqual(['left: newest']);
    await settle();
    expect(appended(left)).toEqual(['send 5 USDC on Arbitrum', 'To which wallet?']);
    // The page is left (pagehide): the write scheduled runs at once, and only once.
    sync.flushConversationSync(); sync.flushConversationSync();
    expect(runs).toEqual(['left: newest', 'next']);
    // Otherwise a scheduled write runs by itself after its moment, once.
    sync.scheduleConversationSync(next, () => runs.push('next: later'), 1);
    await new Promise(resolve => setTimeout(resolve, 20));
    sync.flushConversationSync();
    expect(runs).toEqual(['left: newest', 'next', 'next: later']);
  });

  it('drops the write scheduled for a conversation the person deleted (it is never listed or written again)', async () => {
    const id = newConversationId(), runs: string[] = [];
    recents.rememberConversation({ id, workflow: plan, name: 'Plan', messages: said('hello'), canvasOpen: false }, Date.now());
    const entry = recents.conversationsState().entries.find(item => item.id === id)!;
    sync.scheduleConversationSync(id, () => runs.push('deleted'), 60_000);
    expect(await sync.deleteRecent(entry)).toBe(true);
    sync.flushConversationSync();
    expect(runs).toEqual([]);
  });
});

// V2-QA-008: after a refresh, Recents waited for two server reads in sequence (the history status, then the list). The page now reads both in one
// round trip, and an unavailable history reads no list at all.
describe('V2-QA-008 Recents on page load', () => {
  const header = { id: 'cnv_bbbbbbbbbbbbbbbbbbbbbbbbbb', title: 'Kept plan', titleCustom: false, pinned: false, createdAt: '2026-12-06T10:00:00.000Z',
    lastActivityAt: '2026-12-06T10:05:00.000Z', messageCount: 4, stateVersion: 1 };
  it('fills Recents from one opening read: status and first page together', async () => {
    f.listed = [header];
    try {
      await sync.refreshHistory();
      expect(f.calls.map(call => call.name)).toEqual(['conversationHistoryOpening']);
      expect(recents.conversationsState().entries.find(item => item.id === header.id)).toMatchObject({ title: 'Kept plan', persisted: true });
      expect(recents.conversationsState().status).toMatchObject({ available: true, enabled: true });
    } finally { f.listed = []; }
  });
  it('an unavailable history sets its status and lists nothing', async () => {
    const was = f.status;
    f.status = { ...was, available: false };
    try {
      await sync.refreshHistory();
      expect(f.calls.map(call => call.name)).toEqual(['conversationHistoryOpening']);
      expect(recents.conversationsState().status.available).toBe(false);
      expect(recents.conversationsState().entries.some(item => item.persisted)).toBe(false);
    } finally { f.status = was; }
  });
});

describe('P05: reopening a kept conversation', () => {
  it('reads it through the route, outside the Server Action queue, and shares one request for the same page', async () => {
    const id = newConversationId();
    f.read = { ok: true, value: { id, messages: said('kept'), next: null, stateVersion: 2, state: null } };
    await Promise.all([sync.readConversationPage(id, 0, 'scope-account-a'), sync.readConversationPage(id, 0, 'scope-account-a')]);
    expect(named('readConversationRecord')).toEqual([{ name: 'readConversationRecord', args: [id, 0, 'scope-account-a'] }]);
  });
  it('a failed read is a closed code, never a thrown request', async () => {
    f.read = null;
    expect(await sync.readConversationPage(newConversationId(), 0, null)).toEqual({ ok: false, code: 'CONVERSATIONS_REQUEST_FAILED' });
  });
});
