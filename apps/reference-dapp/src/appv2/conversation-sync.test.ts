// SPDX-License-Identifier: AGPL-3.0-only
// BUILD-FLOFI-CONVERSATION-HISTORY-001: the V2 writer of the account's history, with the server actions as recording doubles (nothing is
// stored; every call is inspected). Proven: a deleted conversation is never written again; turning history on never uploads what this visit
// said before (only the person's "Keep them" does); a write arriving mid-write is folded into the NEWEST snapshot; requests are bounded in bytes;
// a state conflict never overwrites another device's state; after a reopen no state is written until the plan read is shown; a sign-in stash is
// read once.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SemanticWorkflow } from '@defi-workflow-engine/workflow-contracts';
import type { ChatMessage } from '../domain/chat-message';
import { CONVERSATION_LIMITS, newConversationId } from '../domain/conversation-history';

type Call = { readonly name: string; readonly args: readonly unknown[] };
const f = vi.hoisted(() => ({ calls: [] as Call[], status: { available: true, erasable: true, signedIn: true, enabled: true, kept: 0, noticeVersion: 1, changedAt: null },
  gate: null as null | Promise<void>, conflict: false, read: null as unknown }));
vi.mock('../app/conversation-action', () => {
  const record = (name: string) => async (...args: unknown[]) => {
    f.calls.push({ name, args });
    if (name === 'createConversationRecord' && f.gate) await f.gate;
    switch (name) {
      case 'conversationHistoryStatus': return f.status;
      case 'listConversations': return { ok: true, value: { items: [], next: null } };
      case 'createConversationRecord': return { ok: true, value: { conversation: { stateVersion: 0 }, created: true } };
      case 'appendConversationMessages': return { ok: true, value: { appended: (args[1] as unknown[]).length, messageCount: 0 } };
      case 'saveConversationState': return f.conflict ? { ok: false, code: 'CONVERSATION_STATE_CONFLICT', stateVersion: 9 } : { ok: true, value: { stateVersion: (args[2] as number) + 1 } };
      case 'readConversationRecord': return f.read;
      default: return { ok: true, value: null };
    }
  };
  return Object.fromEntries(['appendConversationMessages', 'conversationHistoryStatus', 'createConversationRecord', 'deleteAllConversations', 'deleteConversationRecord',
    'exportConversations', 'listConversations', 'pinConversationRecord', 'readConversationRecord', 'renameConversationRecord', 'saveConversationState', 'searchConversations',
    'setConversationHistory'].map(name => [name, record(name)]));
});
const sync = await import('./conversation-sync');
const recents = await import('./recents');

const plan = { workflowId: 'workflow-1', revision: 3, nodes: [], resourceEdges: [] } as unknown as SemanticWorkflow;
const said = (...texts: string[]): ChatMessage[] => texts.map((text, id) => ({ id, role: id % 2 ? 'flofi' : 'you', text }) as ChatMessage);
const snapshot = (id: string, messages: readonly ChatMessage[], workflow = plan) => ({ id, messages, workflow, name: 'Plan', canvasOpen: false, clarification: null });
const named = (name: string) => f.calls.filter(call => call.name === name);
const appended = (id: string) => named('appendConversationMessages').filter(call => call.args[0] === id)
  .flatMap(call => (call.args[1] as { message: ChatMessage }[]).map(item => item.message.text));
const settle = async () => { for (let i = 0; i < 8; i++) await new Promise(resolve => setTimeout(resolve, 0)); };
beforeEach(() => {
  f.calls = []; f.gate = null; f.conflict = false; f.read = null;
  f.status = { available: true, erasable: true, signedIn: true, enabled: true, kept: 0, noticeVersion: 1, changedAt: null };
  sync.forgetConversationSync(); recents.forgetRecentConversations();
  recents.setHistoryStatus({ available: true, erasable: true, signedIn: true, enabled: true, kept: 0 });
});

describe('APPV2 conversation history writer', () => {
  it('creates a conversation on its first message, then appends only what is new, under one writer reference', async () => {
    const id = newConversationId();
    await sync.syncConversation(snapshot(id, said('swap 1 USDC', 'Added.')));
    await sync.syncConversation(snapshot(id, said('swap 1 USDC', 'Added.', 'and 2 more')));
    expect(named('createConversationRecord').map(call => call.args)).toEqual([[id, 'swap 1 USDC']]);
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
});
