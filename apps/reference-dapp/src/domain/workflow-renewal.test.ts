// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest';
import type { Command } from './commands';
import { parseLocalCommand } from './commands';
import { editorReducer } from './editor';
import { editorHistoryReducer, initialEditorHistory } from './editor-history';
import { emptyWorkflow } from './initial-workflow';
import { createBaseSepoliaReviewContext } from '@defi-workflow-engine/reference-linter';
import type { ExecutionLifecycle } from './execution-lifecycle';
import { workflowStanding } from './execution-result';
import { aboutCurrentWorkflow, addsOperation, asksForOperation, extendsCurrentWorkflow } from './workflow-renewal';

const context = createBaseSepoliaReviewContext(), SWAP = 'swap 10 USDC to WETH on Base Sepolia slippage 100 bps';
const authored = () => { const base = emptyWorkflow('workflow-first'); return editorReducer({ workflow: base, error: null }, parseLocalCommand(SWAP, base, context, null), context).workflow; };

describe('P06: whether a request belongs to the workflow shown', () => {
  it('a new action is its own operation; an edit, or a step that uses an earlier step by id, belongs to the workflow it names', () => {
    const workflow = authored(), nodeId = workflow.nodes[0]!.nodeId, add = parseLocalCommand(SWAP, workflow, context, null);
    expect(addsOperation(add, workflow)).toBe(true);
    expect(addsOperation({ type: 'SET_SWAP_AMOUNT', nodeId, amount: '2', source: 'CHAT', baseRevision: 1 } as Command, workflow)).toBe(false);
    expect(addsOperation({ type: 'REMOVE', nodeId, source: 'CHAT', baseRevision: 1 } as Command, workflow)).toBe(false);
    expect(addsOperation({ type: 'ADD_SOLANA_COMPOSITION', swap: null, from: nodeId, liquidity: {}, source: 'CHAT', baseRevision: 1 } as unknown as Command, workflow)).toBe(false);
  });
  it.each(['swap 5 USDC to ETH on Base', 'agora troque 5 USDC por ETH na Base', 'envie 2 USDC para 0x1111111111111111111111111111111111111111', 'Compre 10 USDC em Bitcoin', 'depois faça uma ponte de 5 USDC para Arbitrum',
    'troque 5 USDC para receber ETH na Base', 'coloque 5 USDC na Aave e deposite', 'set up a swap of 5 USDC to ETH', 'Close my SOL perp position', 'feche minha posição de SOL', 'supply 20 USDC on Aave', 'remova liquidez da minha posição', 'remove 50% of my liquidity'])('reads "%s" as an operation of its own', text => {
    expect(asksForOperation(text)).toBe(true); expect(aboutCurrentWorkflow(text)).toBe(false);
  });
  it.each(['add a step to this workflow: swap 5 USDC to ETH', 'supply the ETH I received', 'adicione mais um passo: troque 5 USDC por ETH', 'deposite o ETH que recebi', 'adicione uma troca neste fluxo'])('reads "%s" as an extension', text => {
    expect(extendsCurrentWorkflow(text)).toBe(true);
  });
  it.each(['change the amount to 5', 'set the swap to 20 USDC', 'increase the swap to 20 USDC', 'aumente o swap para 20 USDC', 'troque o valor para 20 USDC', 'ajuste o swap para 20 USDC', 'troque o swap para 20 USDC', 'make it 2', 'mude o valor para 5 USDC', 'altere a rede para Base'])('reads "%s" as an edit', text => {
    expect(aboutCurrentWorkflow(text)).toBe(true); expect(extendsCurrentWorkflow(text)).toBe(false);
  });
  it.each(['show my SOL long positions', 'mostre minhas posições long', 'close it', 'fecha ela', 'What did the swap cost?', 'Quanto paguei no swap?', 'did my transfer arrive?', 'what is slippage?', 'obrigado', 'o que é staking?', 'thanks'])('does not read "%s" as an operation', text => expect(asksForOperation(text)).toBe(false));
});

describe('P06: the next workflow takes the Canvas in one action', () => {
  it('starts at its own identity with the operation as its first step, carries nothing over, and undoes to its own empty Canvas', () => {
    const first = editorHistoryReducer(initialEditorHistory(), { type: 'COMMAND', command: parseLocalCommand(SWAP, initialEditorHistory().editor.workflow, context, null), context });
    const typed = { ...first, amountInputs: { [first.editor.workflow.nodes[0]!.nodeId]: '7' } }, base = emptyWorkflow('workflow-second');
    const next = editorHistoryReducer(typed, { type: 'NEW_WORKFLOW', workflowId: 'workflow-second', first: { base, command: parseLocalCommand('swap 2 USDC to WETH on Base Sepolia slippage 100 bps', base, context, null), context } });
    expect(next.editor.workflow).toMatchObject({ workflowId: 'workflow-second', revision: 1 });
    expect(next.editor.workflow.nodes).toHaveLength(1); expect(next.editor.workflow.nodes[0]!.dependencies).toEqual([]); expect(next.amountInputs).toEqual({});
    expect(editorHistoryReducer(next, { type: 'UNDO' }).editor.workflow).toMatchObject({ workflowId: 'workflow-second', nodes: [] });
    expect(first.editor.workflow.nodes).toHaveLength(1);
  });
  it('a refused first change, a used base or another identity leaves the workflow shown exactly as it was', () => {
    const first = editorHistoryReducer(initialEditorHistory(), { type: 'COMMAND', command: parseLocalCommand(SWAP, initialEditorHistory().editor.workflow, context, null), context }), base = emptyWorkflow('workflow-second');
    const command = parseLocalCommand(SWAP, base, context, null);
    expect(editorHistoryReducer(first, { type: 'NEW_WORKFLOW', workflowId: 'workflow-second', first: { base, command: { ...command, baseRevision: 9 }, context } })).toBe(first);
    expect(editorHistoryReducer(first, { type: 'NEW_WORKFLOW', workflowId: 'workflow-other', first: { base, command, context } })).toBe(first);
    expect(editorHistoryReducer(first, { type: 'NEW_WORKFLOW', workflowId: first.editor.workflow.workflowId, first: { base: first.editor.workflow, command, context } })).toBe(first);
  });
});

describe('P06: where a workflow stands', () => {
  const live = (state: string, operation: Record<string, unknown> = {}) => ({ started: true, state, steps: [{ operations: [{ state: 'confirmed', wallet: true, hash: '0x1', ...operation }] }] }) as unknown as ExecutionLifecycle;
  const stand = (patch: Partial<Parameters<typeof workflowStanding>[0]> = {}) => workflowStanding({ live: null, asking: false, open: false, paused: false, runState: null, runSigned: false, stepsLeft: false, finished: false, continuing: false, ...patch });
  it('a draft, a simulated plan and a request the wallet declined have not run', () => {
    expect(stand()).toBeNull();
    expect(stand({ live: live('attention', { state: 'not-submitted', hash: undefined }) })).toBeNull();
  });
  it('ends with a final result, on its own flow, as a sequence or as one run', () => {
    expect(stand({ live: live('complete') })).toBe('ENDED'); expect(stand({ live: live('refunded') })).toBe('ENDED');
    expect(stand({ finished: true, continuing: true })).toBe('ENDED'); expect(stand({ runState: 'COMPLETED' })).toBe('ENDED');
    expect(stand({ runState: 'CANCELLED' })).toBeNull(); expect(stand({ runState: 'HALTED', runSigned: true })).toBe('OPEN');
  });
  it('a request in the wallet or on its way is never left; a delivery FloFi only observes is; anything else unfinished waits for its owner', () => {
    expect(stand({ asking: true, paused: true })).toBe('WALLET'); expect(stand({ paused: true, live: live('executing', { state: 'wallet' }) })).toBe('WALLET');
    expect(stand({ paused: true, live: live('executing', { state: 'settling', wallet: false }) })).toBe('SETTLING');
    // Every request of the owner's must be confirmed: an approval that landed before a swap that was never asked for is not "already sent".
    const steps = (...states: Record<string, unknown>[]) => ({ started: true, state: 'active', steps: [{ operations: states }] }) as unknown as ExecutionLifecycle;
    expect(stand({ paused: true, live: steps({ state: 'confirmed', wallet: true, hash: '0x1' }, { state: 'waiting', wallet: true }) })).toBe('OPEN');
    expect(stand({ paused: true, live: steps({ state: 'confirmed', wallet: true, hash: '0x1' }, { state: 'settling', wallet: false }) })).toBe('SETTLING');
    expect(stand({ paused: true, stepsLeft: true, live: live('executing', { state: 'settling', wallet: false }) })).toBe('OPEN');
    expect(stand({ paused: true, live: live('uncertain', { state: 'uncertain', wallet: false }) })).toBe('OPEN');
    expect(stand({ paused: true, live: live('executing', { state: 'pending' }) })).toBe('OPEN');
    expect(stand({ paused: true, open: true, runState: 'ATTENTION' })).toBe('OPEN'); expect(stand({ continuing: true })).toBe('OPEN');
  });
});
