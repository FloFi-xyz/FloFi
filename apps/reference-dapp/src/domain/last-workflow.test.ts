// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest';
import { baseAssetRegistry, referenceRegistry } from '@defi-workflow-engine/action-registry';
import { createReviewContext } from '@defi-workflow-engine/reference-linter';
import { parseLocalCommand } from './commands';
import { newConversationId } from './conversation-history';
import { editorReducer, initialEditor } from './editor';
import { EDITOR_WORKFLOW_STORAGE_KEY, persistEditor } from './editor-persistence';
import type { Workflow } from './initial-workflow';
import { accountScopeOf, continuable, forgetLastWorkflow, forgetLastWorkflows, LAST_WORKFLOW_PREFIX, LAST_WORKFLOW_TTL_MS, lastWorkflowsEndedAt, pruneLastWorkflows, readLastWorkflow, writeLastWorkflow } from './last-workflow';

const context = createReviewContext({ registryId: referenceRegistry.registryId, capabilityId: referenceRegistry.capabilities[0]!.id, actionId: referenceRegistry.actions[0]!.id, assets: baseAssetRegistry });
const OWNER = '0x1111111111111111111111111111111111111111', A = 'a'.repeat(32), B = 'b'.repeat(32), NOW = 1_780_000_000_000;
function memory() {
  const data = new Map<string, string>();
  return { data, get length() { return data.size; }, key: (index: number) => [...data.keys()][index] ?? null, getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => { data.set(key, value); }, removeItem: (key: string) => { data.delete(key); } };
}
/** The tab's own Canvas record of a one-step workflow, as the workspace writes it for this account and conversation. */
function editorOf(scope: string, conversation: string, workflowId = 'workflow-1'): string {
  const tab = memory(), start = initialEditor();
  const state = editorReducer(start, parseLocalCommand('swap 0.001 ETH to USDC on Base slippage 100 bps', start.workflow, context, OWNER), context);
  expect(state.error).toBeNull();
  persistEditor(tab, { ...state.workflow, workflowId } as Workflow, true, undefined, `${scope}|${conversation}`);
  return tab.getItem(EDITOR_WORKFLOW_STORAGE_KEY)!;
}

describe('BUILD-FLOFI-PRODUCT-FIX-009 (P01): the workflow a new browser visit continues', () => {
  it('comes back byte for byte with its conversation, for that account only', () => {
    const store = memory(), conversation = newConversationId(), editor = editorOf(A, conversation);
    expect(writeLastWorkflow(store, A, { conversation, kept: false, editor }, NOW)).toBe(true);
    expect(readLastWorkflow(store, A, NOW + 1)).toEqual({ conversation, kept: false, editor });
    // Another account, a guest and an account not known yet read nothing, and none of them removes it.
    for (const scope of [B, 'guest', null]) expect(readLastWorkflow(store, scope, NOW + 1)).toBeNull();
    expect(readLastWorkflow(store, A, NOW + 1)).not.toBeNull();
  });
  it('refuses a workflow of another account or conversation, and an empty Canvas', () => {
    const store = memory(), conversation = newConversationId(), other = newConversationId();
    expect(writeLastWorkflow(store, A, { conversation, kept: false, editor: editorOf(B, conversation) }, NOW)).toBe(false);
    expect(writeLastWorkflow(store, A, { conversation, kept: false, editor: editorOf(A, other) }, NOW)).toBe(false);
    const tab = memory();
    persistEditor(tab, { schemaVersion: '1.0.0', workflowId: 'workflow-empty', revision: 0, nodes: [], resourceEdges: [] } as unknown as Workflow, true, undefined, `${A}|${conversation}`);
    expect(continuable(tab.getItem(EDITOR_WORKFLOW_STORAGE_KEY), A, conversation)).toBe(false);
    expect(store.length).toBe(0);
    // A record moved under another account's key is not that account's.
    writeLastWorkflow(store, A, { conversation, kept: false, editor: editorOf(A, conversation) }, NOW);
    store.setItem(LAST_WORKFLOW_PREFIX + B, store.getItem(LAST_WORKFLOW_PREFIX + A)!);
    expect(readLastWorkflow(store, B, NOW)).toBeNull();
    expect(store.getItem(LAST_WORKFLOW_PREFIX + B)).toBeNull();
  });
  it('names a conversation the account keeps without copying its plan', () => {
    const store = memory(), conversation = newConversationId();
    writeLastWorkflow(store, A, { conversation, kept: true, editor: editorOf(A, conversation) }, NOW);
    expect(readLastWorkflow(store, A, NOW)).toEqual({ conversation, kept: true, editor: null });
    expect(store.getItem(LAST_WORKFLOW_PREFIX + A)).not.toContain('nodes');
  });
  it('expires, and anything unreadable is removed instead of guessed', () => {
    const store = memory(), conversation = newConversationId();
    writeLastWorkflow(store, A, { conversation, kept: true, editor: null }, NOW);
    expect(readLastWorkflow(store, A, NOW + LAST_WORKFLOW_TTL_MS)).not.toBeNull();
    expect(readLastWorkflow(store, A, NOW + LAST_WORKFLOW_TTL_MS + 1)).toBeNull();
    expect(store.length).toBe(0);
    for (const value of ['{', 'null', '{"format":"flofi.v2-last-workflow.v1"}', JSON.stringify({ format: 'other', conversation, savedAt: NOW, kept: true, editor: null })]) {
      store.setItem(LAST_WORKFLOW_PREFIX + A, value);
      expect(readLastWorkflow(store, A, NOW)).toBeNull();
      expect(store.length).toBe(0);
    }
    // Dated by a clock that was wrong: it would outlive its time.
    writeLastWorkflow(store, A, { conversation, kept: true, editor: null }, NOW + 24 * 60 * 60_000);
    expect(readLastWorkflow(store, A, NOW)).toBeNull();
    expect(store.length).toBe(0);
  });
  it('every page start removes what is past its time, of accounts that never came back too', () => {
    const store = memory(), conversation = newConversationId();
    writeLastWorkflow(store, A, { conversation, kept: true, editor: null }, NOW);
    writeLastWorkflow(store, B, { conversation, kept: true, editor: null }, NOW + 5);
    store.setItem(LAST_WORKFLOW_PREFIX + 'guest', '{');
    store.setItem('flofi:other', '1');
    pruneLastWorkflows(store, NOW + LAST_WORKFLOW_TTL_MS + 1);
    expect([...store.data.keys()].sort()).toEqual(['flofi:other', LAST_WORKFLOW_PREFIX + B]);
  });
  it('never keeps a draft card whose recipient may be a pasted key or recovery phrase', () => {
    const store = memory(), conversation = newConversationId();
    const draft = (cryptoRecipient: string) => {
      const tab = memory(), card = { action: 'transfer', amount: '1', cryptoSelection: { action: 'transfer', network: 'Base', from: 'USDC' }, cryptoRecipient } as never;
      persistEditor(tab, { ...initialEditor().workflow, workflowId: 'workflow-1', nodes: [] } as unknown as Workflow, true, undefined, `${A}|${conversation}`, [card]);
      return tab.getItem(EDITOR_WORKFLOW_STORAGE_KEY)!;
    };
    expect(writeLastWorkflow(store, A, { conversation, kept: false, editor: draft(OWNER) }, NOW)).toBe(true);
    store.data.clear();
    const disposable = Array.from({ length: 64 }, (_, at) => (at % 16).toString(16)).join('');
    for (const pasted of [disposable, '0x' + disposable, Array.from({ length: 12 }, () => 'word').join(' ')])
      expect(writeLastWorkflow(store, A, { conversation, kept: false, editor: draft(pasted) }, NOW)).toBe(false);
    expect(store.length).toBe(0);
  });
  it('a conversation left behind forgets only itself; signing out forgets every account’s, and nothing else', () => {
    const store = memory(), older = newConversationId(), newer = newConversationId();
    writeLastWorkflow(store, A, { conversation: newer, kept: true, editor: null }, NOW);
    forgetLastWorkflow(store, A, older);
    expect(readLastWorkflow(store, A, NOW)?.conversation).toBe(newer);
    forgetLastWorkflow(store, A, newer);
    expect(store.length).toBe(0);
    for (const scope of [A, B, 'guest']) writeLastWorkflow(store, scope, { conversation: newer, kept: true, editor: null }, NOW);
    store.setItem('flofi:editor-workflow:v1', 'the rollback shell’s own Canvas');
    expect(lastWorkflowsEndedAt(store)).toBe(0);
    forgetLastWorkflows(store, NOW);
    expect([...store.data.keys()]).toEqual(['flofi:editor-workflow:v1', 'flofi:v2-last-workflow-ended:v1']);
    expect(lastWorkflowsEndedAt(store)).toBe(NOW);
  });
  it('an account that could not be read is unknown, never a guest', () => {
    expect(accountScopeOf({ conversationScope: A, accountPresence: { signedIn: true } })).toBe(A);
    expect(accountScopeOf({ conversationScope: null, accountPresence: { signedIn: false } })).toBe('guest');
    expect(accountScopeOf({ conversationScope: null, accountPresence: { signedIn: true } })).toBeNull();
    expect(accountScopeOf({ accountPresence: null })).toBeNull();
  });
});
