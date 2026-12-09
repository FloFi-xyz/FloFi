// SPDX-License-Identifier: AGPL-3.0-only
// APPV2 Recentes: a conversation has its own identity (never a workflow's); it is listed from the person's first message, plan or not; pinned
// first, then the newest activity; rename, pin and delete touch only the list; the account's kept conversations merge with this visit's ones.
import { beforeEach, describe, expect, it } from 'vitest';
import type { SemanticWorkflow } from '@defi-workflow-engine/workflow-contracts';
import type { ChatMessage } from '../domain/chat-message';
import { newConversationId } from '../domain/conversation-history';
import { addressConversationTaken, applyPinned, applyTitle, chooseConversation, conversationsState, conversationTitle, forgetRecentConversations, hasPlan,
  latestConversationChoice, localMatches, markPersisted, offerRestoredThread, receiveServerList, rememberConversation, removeConversation, renewConversation, showConversation,
  takeAddressConversation, takeRestoredThread, visitConversations } from './recents';

const plan = (id: string, revision = 1, actionType = 'swap') => ({ workflowId: id, revision, nodes: [{ nodeId: 'a', actionType }], resourceEdges: [] }) as unknown as SemanticWorkflow;
const draft = (id: string) => ({ workflowId: id, revision: 0, nodes: [], resourceEdges: [] }) as unknown as SemanticWorkflow;
const said = (text: string, ...more: string[]): ChatMessage[] => [{ id: 0, role: 'flofi', text: 'Hello' }, { id: 1, role: 'you', text }, { id: 2, role: 'flofi', text: 'Done' },
  ...more.map((next, index) => ({ id: 3 + index, role: 'you' as const, text: next }))];
const record = (id: string, workflow: SemanticWorkflow, messages: ChatMessage[], now: number, name = 'Your Workflow') =>
  rememberConversation({ id, workflow, name, messages, canvasOpen: false }, now);
const ids = () => conversationsState().entries.map(item => item.id);
const header = (id: string, title: string, at: string, values: Partial<{ pinned: boolean; titleCustom: boolean; messageCount: number }> = {}) =>
  ({ id, title, titleCustom: false, pinned: false, createdAt: at, lastActivityAt: at, messageCount: 2, stateVersion: 0, ...values });
beforeEach(() => forgetRecentConversations());

describe('APPV2 recent conversations', () => {
  it('titles a conversation with the first message the person sent, on one line', () => {
    expect(conversationTitle(said('  swap 10 USDC\n for ETH  '))).toBe('swap 10 USDC for ETH');
    expect(conversationTitle([{ role: 'flofi', text: 'Hello' }])).toBeNull();
    expect(conversationTitle(said('swap one USDC for ETH '.repeat(10)))!.length).toBe(80);
    // A message that may hold a secret is never kept, so it never titles the conversation: the next one does (none yet: no title).
    const phrase = 'abandon ability able about above absent absorb abstract absurd abuse access accident';
    expect(conversationTitle(said(`my recovery phrase is ${phrase}`))).toBeNull();
    expect(conversationTitle(said(`my recovery phrase is ${phrase}`, 'swap 1 USDC'))).toBe('swap 1 USDC');
  });
  it('gives every conversation its own identity, unrelated to any workflow; a new conversation is a new identity', () => {
    const first = conversationsState().current;
    expect(first).toMatch(/^cnv_[a-z2-7]{26}$/);
    renewConversation();
    expect(conversationsState().current).not.toBe(first);
    expect(conversationsState().current).toMatch(/^cnv_[a-z2-7]{26}$/);
  });
  it('lists a conversation from the first message, whether or not anything was built from it; never one with nothing said', () => {
    const a = newConversationId(), b = newConversationId();
    record(a, draft('w1'), [{ id: 0, role: 'flofi', text: 'Hello' }], 1);
    expect(ids()).toEqual([]);
    record(a, draft('w1'), said('what can you do?'), 5);
    expect(hasPlan(draft('w1'))).toBe(false);
    expect(conversationsState().entries[0]).toMatchObject({ id: a, title: 'what can you do?', at: 5, persisted: false, workflow: null, workflowId: 'w1' });
    // Two conversations on the SAME workflow are two conversations (each its own thread).
    record(b, plan('w1'), said('swap 1 USDC'), 6);
    expect(ids()).toEqual([b, a]);
    // A malformed identity is never listed.
    record('workflow-1', plan('w2'), said('x'), 7);
    expect(ids()).toEqual([b, a]);
  });
  it('moves a conversation to the top when something new is said or its plan changes, never when it is only shown again', () => {
    const a = newConversationId(), b = newConversationId(), one = plan('w1');
    record(a, one, said('one'), 10);
    record(b, plan('w2'), said('two'), 20);
    record(a, one, said('one'), 99);
    expect(ids()).toEqual([b, a]);
    record(a, plan('w1', 2), said('one'), 120);
    expect(ids()).toEqual([a, b]);
    record(b, plan('w2'), said('two', 'and more'), 130);
    expect(ids()).toEqual([b, a]);
    expect(conversationsState().entries[0]).toMatchObject({ title: 'two', at: 130, messages: 4 });
  });
  it('renames (title only), pins first and deletes (list only); a deleted conversation returns only when something new is said', () => {
    const a = newConversationId(), b = newConversationId(), c = newConversationId();
    record(a, plan('w1'), said('one'), 10); record(b, plan('w2'), said('two'), 20); record(c, plan('w3'), said('three'), 30);
    expect(applyTitle(a, '  Weekly   buy ')).toBe(true);
    expect(applyTitle(a, '   ')).toBe(false);
    expect(applyTitle(a, 'my recovery phrase is abandon ability able about above absent absorb abstract absurd abuse access accident')).toBe(false);
    expect(conversationsState().entries.find(item => item.id === a)).toMatchObject({ title: 'Weekly buy', titleCustom: true, at: 10 });
    // A renamed title is kept when the conversation goes on.
    record(a, plan('w1', 2), said('one', 'make it 20'), 40);
    expect(conversationsState().entries.find(item => item.id === a)!.title).toBe('Weekly buy');
    applyPinned(b, true);
    expect(ids()).toEqual([b, a, c]);
    record(c, plan('w3', 2), said('three', 'more'), 50);
    expect(ids()).toEqual([b, c, a]);
    expect(removeConversation(c)).toMatchObject({ id: c });
    expect(ids()).toEqual([b, a]);
    record(c, plan('w3', 2), said('three', 'more'), 60);
    expect(ids()).toEqual([b, a]);
    record(c, plan('w3', 2), said('three', 'more', 'again'), 70);
    expect(ids()).toEqual([b, c, a]);
  });
  it('merges the account history with this visit: a kept conversation is the server\'s; a kept one gone elsewhere leaves', () => {
    const local = newConversationId(), kept = newConversationId(), gone = newConversationId();
    record(local, plan('w1'), said('this visit'), 10);
    receiveServerList([header(kept, 'kept title', '2026-01-02T00:00:00.000Z', { pinned: true }), header(gone, 'gone', '2026-01-01T00:00:00.000Z')], 'next');
    expect(ids()).toEqual([kept, gone, local]);
    expect(conversationsState().entries.find(item => item.id === kept)).toMatchObject({ persisted: true, pinned: true, title: 'kept title' });
    expect(conversationsState().next).toBe('next');
    receiveServerList([header(kept, 'kept title', '2026-01-02T00:00:00.000Z', { pinned: true })], null);
    expect(ids()).toEqual([kept, local]);
    // This visit's conversation becomes kept once its first write is accepted; then it is not offered as "this visit" any more.
    expect(visitConversations().map(item => item.id)).toEqual([local]);
    markPersisted(local);
    expect(visitConversations()).toEqual([]);
  });
  it('hands a conversation read back from the history to the chat once', () => {
    const id = newConversationId();
    offerRestoredThread(id, { messages: said('x'), clarification: null });
    expect(takeRestoredThread(id)?.messages).toHaveLength(3);
    expect(takeRestoredThread(id)).toBeNull();
    showConversation(id);
    expect(conversationsState().current).toBe(id);
    showConversation('not-an-id');
    expect(conversationsState().current).toBe(id);
  });
  it('searches this visit\'s titles with case and accents folded', () => {
    const a = newConversationId(), b = newConversationId();
    record(a, plan('w1'), said('Café com USDC'), 10); record(b, plan('w2'), said('swap ETH'), 20);
    expect(localMatches('cafe').map(item => item.id)).toEqual([a]);
    expect(localMatches('').map(item => item.id)).toEqual([b, a]);
  });
});

// New conversation: the V2 shell is mounted again whenever the page moves between the conversation and the Editor (New conversation does), so the
// choice of the conversation shown is kept per document, here. Before, the shell's own memory reopened the conversation the address still named.
describe('APPV2 New conversation is never overridden by the address or a late read', () => {
  it('reads the page-load address once per document: a shell mounted again never reopens it', () => {
    expect(addressConversationTaken()).toBe(false);
    expect(takeAddressConversation()).toBe(true);
    // The shell mounted again (Editor → conversation) reads the address again: not a reopen.
    expect(takeAddressConversation()).toBe(false);
    expect(addressConversationTaken()).toBe(true);
  });
  it('New conversation before the page-load read lands takes the address: the late read reopens nothing', () => {
    chooseConversation();
    expect(takeAddressConversation()).toBe(false);
    expect(addressConversationTaken()).toBe(true);
  });
  it('a reopen still reading applies only while it is the person\'s latest choice (New conversation, another reopen, a new workflow)', () => {
    const reopen = chooseConversation();
    expect(latestConversationChoice(reopen)).toBe(true);
    chooseConversation();
    expect(latestConversationChoice(reopen)).toBe(false);
    const again = chooseConversation();
    renewConversation();
    expect(latestConversationChoice(again)).toBe(false);
  });
  it('every New conversation is a new identity and keeps the earlier conversations listed; repeated ones never return to an older one', () => {
    const first = conversationsState().current;
    record(first, draft('wf-1'), said('first conversation'), 1);
    const seen = new Set([first]);
    for (let i = 0; i < 3; i++) { renewConversation(); seen.add(conversationsState().current); }
    expect(seen.size).toBe(4);
    expect(ids()).toEqual([first]);
    expect(conversationsState().entries[0]!.thread!.map(message => message.text)).toContain('first conversation');
    // A late server list keeps the conversation shown as it is.
    const shown = conversationsState().current;
    receiveServerList([header(first, 'first conversation', '2026-12-08T00:00:00.000Z')], null);
    expect(conversationsState().current).toBe(shown);
  });
});
