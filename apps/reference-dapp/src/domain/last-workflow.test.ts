// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest';
import { baseAssetRegistry, referenceRegistry } from '@defi-workflow-engine/action-registry';
import { createReviewContext } from '@defi-workflow-engine/reference-linter';
import { parseLocalCommand } from './commands';
import { newConversationId } from './conversation-history';
import { editorReducer, initialEditor } from './editor';
import { EDITOR_WORKFLOW_STORAGE_KEY, persistEditor } from './editor-persistence';
import type { Workflow } from './initial-workflow';
import { accountScopeOf, continuable, dropLastWorkflows, forgetLastWorkflows, LAST_WORKFLOW_PREFIX, lastWorkflowsEndedAt } from './last-workflow';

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

describe('BUILD-FLOFI-WORKFLOW-STATE-ISOLATION-001 (P0): what a tab may continue, and the end of the browser-wide last workflow', () => {
  it('a tab continues only its own account’s Canvas of that conversation, and never an empty one', () => {
    const conversation = newConversationId(), editor = editorOf(A, conversation);
    expect(continuable(editor, A, conversation)).toBe(true);
    expect(continuable(editor, B, conversation)).toBe(false);
    expect(continuable(editor, A, newConversationId())).toBe(false);
    const tab = memory();
    persistEditor(tab, { schemaVersion: '1.0.0', workflowId: 'workflow-empty', revision: 0, nodes: [], resourceEdges: [] } as unknown as Workflow, true, undefined, `${A}|${conversation}`);
    expect(continuable(tab.getItem(EDITOR_WORKFLOW_STORAGE_KEY), A, conversation)).toBe(false);
    expect(continuable(null, A, conversation)).toBe(false);
  });
  it('removes every account’s old record and nothing else; signing out also says when', () => {
    const store = memory(), left = () => [...store.data.keys()];
    const seed = () => { for (const scope of [A, B, 'guest']) store.setItem(LAST_WORKFLOW_PREFIX + scope, '{'); store.setItem('flofi:editor-workflow:v1', 'the rollback shell’s own Canvas'); };
    seed(); dropLastWorkflows(store);
    expect(left()).toEqual(['flofi:editor-workflow:v1']); expect(lastWorkflowsEndedAt(store)).toBe(0);
    seed(); forgetLastWorkflows(store, NOW);
    expect(left()).toEqual(['flofi:editor-workflow:v1', 'flofi:v2-last-workflow-ended:v1']); expect(lastWorkflowsEndedAt(store)).toBe(NOW);
  });
  it('an account that could not be read is unknown, never a guest', () => {
    expect(accountScopeOf({ conversationScope: A, accountPresence: { signedIn: true } })).toBe(A);
    expect(accountScopeOf({ conversationScope: null, accountPresence: { signedIn: false } })).toBe('guest');
    expect(accountScopeOf({ conversationScope: null, accountPresence: { signedIn: true } })).toBeNull();
    expect(accountScopeOf({ accountPresence: null })).toBeNull();
  });
});
