// SPDX-License-Identifier: AGPL-3.0-only
/** P0 hotfix (execution continuity): the Editor's sequence keeps its identity, its Canvas and its final result across reloads and completion. */
import { automationCardScope, closeSavedAutomation, EMPTY_CANVAS_SCOPE, readAutomationCard, resetAutomationCards, settleAutomationCard, writeAutomationCard } from './automation-card-store';
import { newAutomationCard } from '../domain/canvas-automation';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { baseAssetRegistry, referenceRegistry } from '@defi-workflow-engine/action-registry';
import { createReviewContext } from '@defi-workflow-engine/reference-linter';
import type { SemanticWorkflow } from '@defi-workflow-engine/workflow-contracts';
import { HookHarness } from '../test-utils/hook-harness';
import { ConversationBindingContext } from './conversation-binding';
import { WorkflowProvider, useWorkflow } from './workflow-store';
import { parseLocalCommand } from '../domain/commands';
import { editorReducer, initialEditor, type EditorState } from '../domain/editor';
import type { Workflow } from '../domain/initial-workflow';
import { EDITOR_WORKFLOW_STORAGE_KEY, persistEditor } from '../domain/editor-persistence';
import { SEQUENCE_RUN_STORAGE_KEY } from '../domain/sequence-restore';
import { stepNodeKey } from '../domain/workflow-sequence';
import { ORCA_WHIRLPOOLS_MAINNET_LIQUIDITY as ORCA } from '@defi-workflow-engine/action-registry';
import type { LiquidityPositionChoice } from '../domain/liquidity-positions';
import type { LiquidityPositionPoolInput } from '../domain/commands';
import { STAGED_POSITION_KEY } from './workflow-store';
import { solanaLendingDetails } from '../domain/solana-lending-authoring';

const universalRecord = vi.hoisted((): { read: (run: string) => Promise<unknown> } => ({ read: async () => ({ ok: false, code: 'WALLET_SESSION_REQUIRED' }) }));
const accountRecord = vi.hoisted((): { read: (run: string) => Promise<unknown> } => ({ read: async () => ({ ok: false, code: 'NOT_HELD' }) }));
vi.mock('../app/run-record-action', () => ({ accountRunRecord: (run: string) => accountRecord.read(run) }));
vi.mock('../app/universal-router-action', () => ({ universalStatus: (_ecosystem: string, run: string) => universalRecord.read(run) }));
const orcaRecord = vi.hoisted(() => ({ read: async (): Promise<unknown> => ({ ok: false, code: 'SOLANA_LIQUIDITY_RUN_NOT_FOUND' }) }));
vi.mock('../app/solana-mainnet-liquidity-action', async original => ({ ...await original<object>(), solanaMainnetLiquidityStatus: () => orcaRecord.read() }));
vi.mock('react', async original => ({ ...await original<typeof import('react')>(), ...(await import('../test-utils/hook-harness')).hookMocks }));
const initialContext = { registryId: referenceRegistry.registryId, capabilityId: referenceRegistry.capabilities[0]!.id, actionId: referenceRegistry.actions[0]!.id,
  assets: baseAssetRegistry };
const context = createReviewContext(initialContext);
const fixtureHex = '0123456789abcdef';
const swapRun = 'arbsw-' + fixtureHex, routerRun = 'xroute-' + fixtureHex.repeat(2), bridgeRun = 'xuni-' + fixtureHex.repeat(2);
const OWNER = '0x1111111111111111111111111111111111111111';
function author(workflowId: string, ...sentences: string[]): Workflow {
  let state: EditorState = initialEditor();
  for (const sentence of sentences) { state = editorReducer(state, parseLocalCommand(sentence, state.workflow, context, OWNER), context); expect(state.error).toBeNull(); }
  return { ...state.workflow, workflowId } as Workflow;
}
const amountOf = (workflow: Workflow) => (workflow.nodes[0]!.userConstraints.find(c => c.kind === 'MAXIMUM_INPUT') as unknown as { quantity: { amount: string } }).quantity.amount;
let host: HookHarness, store: ReturnType<typeof useWorkflow>, storage: Map<string, string>;
function Probe() { store = useWorkflow(); return <span>{store.state.workflow.nodes.length}</span>; }
const render = (persistCanvas = true) => host.render(() => renderToStaticMarkup(<WorkflowProvider initialContext={initialContext} initialWorkflowId="workflow-server-random-1" persistCanvas={persistCanvas}><Probe/></WorkflowProvider>));
beforeEach(() => {
  accountRecord.read = async () => ({ ok: false, code: 'NOT_HELD' });
  host = new HookHarness(); storage = new Map(); resetAutomationCards();
  const localStorage = { getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => { storage.set(key, value); }, removeItem: (key: string) => { storage.delete(key); } };
  vi.stubGlobal('localStorage', localStorage);
  vi.stubGlobal('document', Object.assign(new EventTarget(), { documentElement: { lang: '' } }));
  const session = new Map<string, string>(), sessionStorage = { getItem: (key: string) => session.get(key) ?? null, setItem: (key: string, value: string) => { session.set(key, value); },
    removeItem: (key: string) => { session.delete(key); } };
  vi.stubGlobal('window', Object.assign(new EventTarget(), { localStorage, sessionStorage, setTimeout, clearTimeout, setInterval, clearInterval }));
});
afterEach(() => { host.unmount(); vi.unstubAllGlobals(); });

describe('P0 hotfix (execution continuity): WorkflowProvider', () => {
  it('keeps new chat independent of delayed Canvas recovery and the previous browser draft', () => {
    const previous = author('workflow-failed', 'swap 0.001 ETH to USDC on Base slippage 100 bps', 'bridge 2 USDC from Base to Arbitrum');
    persistEditor(window.localStorage, previous);
    const show = () => host.render(() => renderToStaticMarkup(
      <ConversationBindingContext.Provider value={{ id: 'cnv-independent', renew: () => undefined }}>
        <WorkflowProvider initialContext={initialContext} initialWorkflowId="workflow-new" persistCanvas><Probe/></WorkflowProvider>
      </ConversationBindingContext.Provider>));
    show();
    store.restoreLendingCanvas(previous as SemanticWorkflow);
    store.restoreLiquidityCanvas(previous as SemanticWorkflow);
    store.restoreSolanaCompositionCanvas(previous as SemanticWorkflow);
    show();
    expect(store.state.workflow).toMatchObject({ workflowId: 'workflow-new', nodes: [], resourceEdges: [] });
    expect(store.newWorkflow).toBe(true);
    expect(store.pending).toBeNull();
  });
  it('BUILD-FLOFI-WORKFLOW-STATE-ISOLATION-001: a conversation is its own workflow from its first render, also over a record that does not say so', () => {
    const own = author('workflow-own', 'swap 0.001 ETH to USDC on Base slippage 100 bps'), thread = `guest|cnv-own`;
    // Written by a version that did not mark it (no `fresh`): a run another workflow left in this browser attached to it.
    persistEditor(window.sessionStorage, own, false, undefined, thread);
    const seen: boolean[] = [];
    const show = (persistCanvas: boolean) => { host.render(() => renderToStaticMarkup(
      <ConversationBindingContext.Provider value={{ id: 'cnv-own', renew: () => undefined }}>
        <WorkflowProvider accountScope="guest" initialContext={initialContext} initialWorkflowId="workflow-server" persistCanvas={persistCanvas}><Probe/></WorkflowProvider>
      </ConversationBindingContext.Provider>)); seen.push(store.newWorkflow); };
    show(true); show(true);
    expect(store.state.workflow.workflowId).toBe('workflow-own');
    expect(seen).toEqual([true, true]);
    // The approval page composes its workflow from its link and keeps its own recovery.
    host.unmount(); host = new HookHarness(); show(false);
    expect(store.newWorkflow).toBe(false);
  });
  it('a reload of the Editor puts the remembered Swap → Bridge back with its identity; /approve (no persistence) never does', () => {
    const workflow = author('workflow-stable-1', 'swap 0.001 ETH to USDC on Base slippage 100 bps', 'bridge 2 USDC from Base to Arbitrum');
    persistEditor({ setItem: (key, value) => storage.set(key, value) }, workflow);
    render(false);
    expect(store.state.workflow.nodes).toHaveLength(0);
    expect(store.state.workflow.workflowId).toBe('workflow-server-random-1');
    host.unmount(); host = new HookHarness();
    render(true);
    expect(JSON.stringify(store.state.workflow)).toBe(JSON.stringify(workflow));
    expect(store.sequence?.steps).toHaveLength(2);
    expect(store.sequence?.cursor).toBe(0);
  });
  it('the Canvas is remembered as it changes, and "Create new workflow" replaces it with a fresh empty identity', () => {
    render(true);
    expect(JSON.parse(storage.get(EDITOR_WORKFLOW_STORAGE_KEY)!)).toMatchObject({ workflowId: 'workflow-server-random-1', workflow: null });
    const workflow = author('workflow-stable-2', 'swap 0.001 ETH to USDC on Base slippage 100 bps');
    store.restoreWorkflow(workflow as never); render(true);
    expect(JSON.parse(storage.get(EDITOR_WORKFLOW_STORAGE_KEY)!).workflowId).toBe('workflow-stable-2');
    vi.stubGlobal('crypto', { randomUUID: () => '00000000-0000-4000-8000-000000000001' });
    store.createNewWorkflow(); render(true);
    expect(JSON.parse(storage.get(EDITOR_WORKFLOW_STORAGE_KEY)!)).toMatchObject({ workflowId: 'workflow-00000000-0000-4000-8000-000000000001', workflow: null });
  });
  it('KAN-110: a workflow from scratch starts with an empty Canvas, without the automation card left on the one before it', () => {
    const card = { ...newAutomationCard('a1b2c3d4e5f6a7b8', 'America/Sao_Paulo'), name: 'Weekly ETH', ruleId: 'aut_saved', owner: `eip155:0x${'a'.repeat(40)}` };
    render(true);
    writeAutomationCard(EMPTY_CANVAS_SCOPE, card);
    vi.stubGlobal('crypto', { randomUUID: () => '00000000-0000-4000-8000-000000000002' });
    store.createNewWorkflow(); render(true);
    expect(store.state.workflow).toMatchObject({ workflowId: 'workflow-00000000-0000-4000-8000-000000000002', nodes: [] });
    expect(readAutomationCard(automationCardScope(store.state.workflow))).toBeNull();
    // It stays with the workflow it was left on: the conversation of that one has it again when it is reopened.
    store.adoptDraftIdentity('workflow-server-random-1'); render(true);
    expect(readAutomationCard(automationCardScope(store.state.workflow))).toMatchObject({ ruleId: 'aut_saved' });
    // An answer that arrives after the conversation changed goes to the card where it is now, never onto the new Canvas; a card that was removed is not put back.
    writeAutomationCard(EMPTY_CANVAS_SCOPE, { ...card, ruleId: null, owner: null }); store.createNewWorkflow(); render(true); settleAutomationCard(EMPTY_CANVAS_SCOPE, card);
    expect(readAutomationCard(EMPTY_CANVAS_SCOPE)).toBeNull(); expect(readAutomationCard('workflow-server-random-1')).toMatchObject({ ruleId: 'aut_saved' });
    writeAutomationCard('workflow-server-random-1', null); settleAutomationCard(EMPTY_CANVAS_SCOPE, card); expect(readAutomationCard(EMPTY_CANVAS_SCOPE)).toBeNull(); writeAutomationCard(EMPTY_CANVAS_SCOPE, card);
    // And a new visit does not open on an automation of an earlier one; what was only being written is kept.
    closeSavedAutomation(); expect(readAutomationCard(EMPTY_CANVAS_SCOPE)).toBeNull();
    writeAutomationCard(EMPTY_CANVAS_SCOPE, { ...card, ruleId: null, owner: null });
    closeSavedAutomation(); expect(readAutomationCard(EMPTY_CANVAS_SCOPE)).toMatchObject({ name: 'Weekly ETH' });
  });
  it('production 2026-11-12: after the last step completes, the runtime workflow is still exactly the step that executed (no "Review required again")', () => {
    const workflow = author('workflow-stable-3', 'swap 0.001 ETH to USDC on Base slippage 100 bps', 'bridge 2 USDC from Base to Arbitrum');
    persistEditor({ setItem: (key, value) => storage.set(key, value) }, workflow);
    render(true);
    expect(store.runtimeWorkflow.nodes.map(node => node.nodeId)).toEqual([store.sequence!.steps[0]!.nodeId]);
    store.completeSequenceStep(0, { received: '2500000', runKey: swapRun, kind: 'public', owner: OWNER }); render(true);
    expect(store.sequence).toMatchObject({ cursor: 1, finished: false, bound: '2000000' });
    const executed = JSON.stringify(store.runtimeWorkflow);
    expect(amountOf(store.runtimeWorkflow)).toBe('2000000');
    // The step pointers are kept under the stable identity, so a reload re-proves them from the runtimes' records.
    expect(JSON.parse(storage.get(SEQUENCE_RUN_STORAGE_KEY + 'workflow-stable-3')!).completed).toMatchObject([{ kind: 'public', runKey: swapRun, received: '2500000' }]);
    store.completeSequenceStep(1, { received: '1990000', runKey: routerRun, kind: 'router', owner: OWNER }); render(true);
    expect(store.sequence).toMatchObject({ cursor: 1, finished: true, bound: '2000000', fundingIssue: null });
    expect(store.sequence!.completed).toHaveLength(2);
    expect(JSON.stringify(store.runtimeWorkflow)).toBe(executed);
    // Completing it again (a late re-render of the same record) changes nothing.
    store.completeSequenceStep(1, { received: '1990000', runKey: routerRun, kind: 'router', owner: OWNER }); render(true);
    expect(store.sequence!.completed).toHaveLength(2);
    expect(JSON.stringify(store.runtimeWorkflow)).toBe(executed);
  });
  it('BUILD-FLOFI-MAINNET-BRIDGE-RECONCILIATION-003: a producer whose delivery is not independently proven blocks its dependent step', () => {
    const workflow = author('workflow-stable-unproven', 'swap 0.001 ETH to USDC on Base slippage 100 bps', 'bridge 2 USDC from Base to Arbitrum');
    persistEditor({ setItem: (key, value) => storage.set(key, value) }, workflow);
    render(true);
    // A reconciled universal run without RELAY_EVM_TOKEN_V1 reports no provable amount (deliveredByRecord → null).
    store.completeSequenceStep(0, { received: null, runKey: bridgeRun, kind: 'universal', owner: OWNER }); render(true);
    expect(store.sequence).toMatchObject({ cursor: 1, finished: false, bound: null, fundingIssue: 'DELIVERY_NOT_PROVEN' });
    // Never "nothing delivered" (which would read as a zero balance) and never silently the authored cap as a bound amount.
    expect(store.sequence!.fundingIssue).not.toBe('NOTHING_DELIVERED');
  });
  it('a proven zero delivery stays NOTHING_DELIVERED, distinct from an unproven one', () => {
    const workflow = author('workflow-stable-zero', 'swap 0.001 ETH to USDC on Base slippage 100 bps', 'bridge 2 USDC from Base to Arbitrum');
    persistEditor({ setItem: (key, value) => storage.set(key, value) }, workflow);
    render(true);
    store.completeSequenceStep(0, { received: '0', runKey: swapRun, kind: 'public', owner: OWNER }); render(true);
    expect(store.sequence).toMatchObject({ cursor: 1, fundingIssue: 'NOTHING_DELIVERED' });
  });
});

/**
 * BUILD-FLOFI-PRODUCT-FIX-009 (P01): a one-action workflow comes back days later, when its run may not be readable (a bridge's record answers only to its
 * wallet's 8 h session). It already ran, or may have: it is withheld as a sequence's step is, never offered as new.
 */
describe('BUILD-FLOFI-PRODUCT-FIX-009 (P01): one action that already ran', () => {
  const settle = async () => { for (let turn = 0; turn < 16; turn++) { await Promise.resolve(); render(true); } };
  /** An earlier visit started this workflow's one run; this is the next one. */
  const nextVisit = async (workflow: Workflow, record: unknown, before?: () => void) => {
    host.unmount(); host = new HookHarness();
    persistEditor({ setItem: (key, value) => storage.set(key, value) }, workflow);
    render(true);
    store.followSoleRun('universal', bridgeRun, true); render(true);
    before?.();
    host.unmount(); host = new HookHarness();
    universalRecord.read = async () => record;
    render(true);
    expect(store.state.workflow.workflowId).toBe(workflow.workflowId);
    await settle();
  };
  const swap = (id: string) => author(id, 'swap 0.001 ETH to USDC on Base slippage 100 bps');
  const reconciled = (workflow: Workflow) => ({ ok: true, value: { verdict: 'RECONCILED', owner: OWNER, workflow } });

  it('is withheld while its record cannot be read, until this visit shows its run or its record proves that nothing was sent', async () => {
    const workflow = swap('workflow-alone-1');
    await nextVisit(workflow, { ok: false, code: 'WALLET_SESSION_REQUIRED' });
    expect(store.sequence).toBeNull();
    expect(store.sequenceRestore).toMatchObject({ status: 'UNVERIFIED', step: 1, runKey: bridgeRun });
    // Checked again after the wallet signed in: still running, so still withheld.
    universalRecord.read = async () => ({ ok: true, value: { verdict: 'PENDING', workflow } });
    store.sequenceRestore!.retry(); await settle();
    expect(store.sequenceRestore?.status).toBe('UNVERIFIED');
    // Its runtime shows the run: from here the run itself says where it stands, also when it is simulated again after failing.
    store.followSoleRun('universal', bridgeRun, true); await settle();
    expect(store.sequenceRestore).toBeNull();
    store.followSoleRun('universal', bridgeRun, false); await settle();
    expect(store.sequenceRestore).toBeNull();
    expect(storage.has(SEQUENCE_RUN_STORAGE_KEY + 'workflow-alone-1')).toBe(false);

    await nextVisit(swap('workflow-alone-2'), { ok: false, code: 'WALLET_SESSION_REQUIRED' });
    const unsent = store.state.workflow;
    universalRecord.read = async () => ({ ok: true, value: { verdict: 'PENDING', workflow: unsent, attempts: [{ step: 'DEPOSIT', state: 'CANCELLED' }] } });
    void store.sequenceRestore!.retry(); await settle();
    expect(store.sequenceRestore).toBeNull();
    host.unmount(); host = new HookHarness(); render(true); await settle();
    expect(store.sequenceRestore).toBeNull();
  });
  it('is completed, and not offered again, when its record proves it although its runtime shows another run; a step added then is its own next step', async () => {
    const workflow = swap('workflow-alone-3');
    await nextVisit(workflow, reconciled(workflow));
    expect(store.sequenceRestore).toMatchObject({ status: 'COMPLETED', step: 1 });
    expect(store.executedActions.executed).toBe(1);
    store.dispatch(parseLocalCommand('bridge 2 USDC from Base to Arbitrum', store.state.workflow, context, OWNER)); await settle();
    expect(store.sequenceRestore).toBeNull();
    expect(store.sequence).toMatchObject({ cursor: 1, finished: false });
    expect(store.sequence!.completed).toMatchObject([{ kind: 'universal', runKey: bridgeRun }]);
    // The completion of the added step is remembered too: the finished check never freezes what storage holds.
    store.completeSequenceStep(1, { received: '1990000', runKey: routerRun, kind: 'router', owner: OWNER }); await settle();
    expect(JSON.parse(storage.get(SEQUENCE_RUN_STORAGE_KEY + 'workflow-alone-3')!).completed).toHaveLength(2);
  });
  it('a saved plan opened again, or a position operation prepared again, is offered again after its run completed; one that may still be running is not', async () => {
    const workflow = swap('workflow-again-1');
    await nextVisit(workflow, reconciled(workflow));
    expect(store.sequenceRestore?.status).toBe('COMPLETED');
    // Opened on the same page that brought it back, and from another workflow.
    store.restoreWorkflow(workflow as never, true); await settle();
    expect(store.sequenceRestore).toBeNull(); expect(store.executedActions.executed).toBe(0);
    store.restoreWorkflow(swap('workflow-elsewhere') as never); await settle();
    store.restoreWorkflow(workflow as never, true); await settle();
    expect(store.sequenceRestore).toBeNull(); expect(store.executedActions.executed).toBe(0);
    // A step added to it continues after the run it already had.
    store.dispatch(parseLocalCommand('bridge 2 USDC from Base to Arbitrum', store.state.workflow, context, OWNER)); await settle();
    expect(store.sequence).toMatchObject({ cursor: 1, finished: false });

    await nextVisit(swap('workflow-again-2'), { ok: false, code: 'WALLET_SESSION_REQUIRED' });
    store.restoreWorkflow(swap('workflow-again-2') as never, true); await settle();
    expect(store.sequenceRestore?.status).toBe('UNVERIFIED');
  });
  it('is checked again when its conversation is opened again, although this visit showed its run before', async () => {
    const workflow = swap('workflow-back-1');
    await nextVisit(workflow, { ok: false, code: 'WALLET_SESSION_REQUIRED' });
    store.followSoleRun('universal', bridgeRun, true); await settle();
    expect(store.sequenceRestore).toBeNull();
    // Another conversation takes the Canvas, and the runtime follows that one's run by now.
    store.restoreWorkflow(swap('workflow-elsewhere') as never); await settle();
    expect(store.sequenceRestore).toBeNull();
    store.restoreWorkflow(workflow as never); await settle();
    expect(store.sequenceRestore).toMatchObject({ status: 'UNVERIFIED', kind: 'universal', runKey: bridgeRun });
  });
  it('an edited action is a new one, a run that ended without completing leaves nothing to withhold, and only the product Canvas checks', async () => {
    const workflow = swap('workflow-alone-4');
    await nextVisit(workflow, { ok: false, code: 'WALLET_SESSION_REQUIRED' });
    expect(store.sequenceRestore?.status).toBe('UNVERIFIED');
    const edited = author('workflow-alone-4', 'swap 0.002 ETH to USDC on Base slippage 100 bps');
    expect(edited.nodes[0]!.nodeId).toBe(workflow.nodes[0]!.nodeId);
    store.restoreWorkflow(edited as never); await settle();
    expect(amountOf(store.state.workflow)).toBe('2000000000000000');
    expect(store.sequenceRestore).toBeNull();

    await nextVisit(swap('workflow-alone-5'), { ok: false, code: 'WALLET_SESSION_REQUIRED' }, () => store.followSoleRun('universal', bridgeRun, false));
    expect(store.sequenceRestore).toBeNull();

    // A single card run as a workflow run is followed from that run's own record.
    storage.set(SEQUENCE_RUN_STORAGE_KEY + 'workflow-alone-6', JSON.stringify({ workflowId: 'workflow-alone-6', completed: [{ nodeId: workflow.nodes[0]!.nodeId, node: JSON.stringify(workflow.nodes[0]), kind: 'workflow-run', runKey: bridgeRun, received: null }] }));
    persistEditor({ setItem: (key, value) => storage.set(key, value) }, { ...workflow, workflowId: 'workflow-alone-6' });
    host.unmount(); host = new HookHarness(); render(true); await settle();
    expect(store.state.workflow.workflowId).toBe('workflow-alone-6');
    expect(store.sequenceRestore).toBeNull();
  });
});

describe('BUILD-FLOFI-WALLET-PARITY-MASTER-001 (P11): the automatic re-read of a step that may already have run', () => {
  const settle = async () => { for (let turn = 0; turn < 16; turn++) { await Promise.resolve(); render(true); } };
  /** The page comes back to the front: the withheld step's record is read once more, without a click. */
  const reread = async () => { Object.assign(document, { visibilityState: 'visible' }); document.dispatchEvent(new Event('visibilitychange')); await settle(); };
  const pointer = (workflow: Workflow, index: number, runKey: string) => ({ nodeId: workflow.nodes[index]!.nodeId, node: stepNodeKey(workflow.nodes[index]!), kind: 'universal', runKey, received: null });
  const open = async (workflow: Workflow, runs: readonly string[]) => {
    storage.set(SEQUENCE_RUN_STORAGE_KEY + workflow.workflowId, JSON.stringify({ workflowId: workflow.workflowId, completed: runs.map((run, index) => pointer(workflow, index, run)) }));
    persistEditor({ setItem: (key, value) => storage.set(key, value) }, workflow);
    render(true); await settle();
  };

  it('an edit undone after a re-read is still withheld, until its own record proves it', async () => {
    const workflow = author('workflow-reread-1', 'swap 0.001 ETH to USDC on Base slippage 100 bps');
    universalRecord.read = async () => ({ ok: true, value: { verdict: 'PENDING', workflow } });
    await open(workflow, [bridgeRun]);
    expect(store.sequenceRestore).toMatchObject({ status: 'UNVERIFIED', step: 1 });
    store.restoreWorkflow(author('workflow-reread-1', 'swap 0.002 ETH to USDC on Base slippage 100 bps') as never); await settle();
    expect(store.sequenceRestore).toBeNull();
    await reread();
    store.restoreWorkflow(workflow as never); await settle();
    expect(store.sequenceRestore).toMatchObject({ status: 'UNVERIFIED', step: 1, runKey: bridgeRun });
    universalRecord.read = async () => ({ ok: true, value: { verdict: 'RECONCILED', owner: OWNER, workflow } });
    await reread();
    expect(store.sequenceRestore).toMatchObject({ status: 'COMPLETED', runKey: bridgeRun });
  });
  it('in a sequence, a step proven meanwhile never releases a later one that was edited', async () => {
    const sentences = ['swap 0.001 ETH to USDC on Base slippage 100 bps', 'bridge 2 USDC from Base to Arbitrum'], other = 'xuni-' + 'f'.repeat(32);
    const workflow = author('workflow-reread-2', ...sentences), edited = author('workflow-reread-2', sentences[0]!, 'bridge 3 USDC from Base to Arbitrum');
    expect(edited.nodes.map(node => node.nodeId)).toEqual(workflow.nodes.map(node => node.nodeId));
    universalRecord.read = async () => ({ ok: true, value: { verdict: 'PENDING', workflow } });
    await open(workflow, [bridgeRun, other]);
    expect(store.sequenceRestore).toMatchObject({ status: 'UNVERIFIED', step: 1 });
    store.restoreWorkflow(edited as never); await settle();
    universalRecord.read = async run => ({ ok: true, value: { verdict: run === bridgeRun ? 'RECONCILED' : 'PENDING', owner: OWNER, workflow } });
    await reread();
    expect(store.sequence?.completed).toHaveLength(1);
    store.restoreWorkflow(workflow as never); await settle();
    expect(store.sequenceRestore).toMatchObject({ status: 'UNVERIFIED', step: 2, runKey: other });
    expect(JSON.parse(storage.get(SEQUENCE_RUN_STORAGE_KEY + 'workflow-reread-2')!).completed).toHaveLength(2);
  });
});

describe('BUILD-FLOFI-EXECUTION-CONTINUITY-FIX-001 (P02): the step of a sequence that is still running when the page is left', () => {
  const settle = async () => { for (let turn = 0; turn < 16; turn++) { await Promise.resolve(); render(true); } };
  const reread = async () => { Object.assign(document, { visibilityState: 'visible' }); document.dispatchEvent(new Event('visibilitychange')); await settle(); };
  const reload = async () => { host.unmount(); host = new HookHarness(); render(true); await settle(); };
  const stepTwo = 'xuni-' + 'e'.repeat(32);
  const running = async (id: string) => {
    const workflow = author(id, 'swap 0.001 ETH to USDC on Base slippage 100 bps', 'bridge 2 USDC from Base to Arbitrum', 'bridge 1 USDC from Arbitrum to Base');
    persistEditor({ setItem: (key, value) => storage.set(key, value) }, workflow);
    render(true); await settle();
    store.completeSequenceStep(0, { received: null, runKey: bridgeRun, kind: 'universal', owner: OWNER }); await settle();
    store.followSequenceStep(1, 'universal', stepTwo, true); await settle();
    return workflow;
  };
  const answer = (workflow: Workflow, second: unknown) => { universalRecord.read = async run => run === bridgeRun ? { ok: true, value: { verdict: 'RECONCILED', owner: OWNER, workflow } } : second; };

  it('KAN-126 keeps the refund receipt and completed prefix across reloads, including a one-unit shortfall', async () => {
    const workflow = await running('workflow-running-refund'), key = SEQUENCE_RUN_STORAGE_KEY + workflow.workflowId;
    const nodeId = store.sequence!.steps[1]!.nodeId, chainId = 'eip155:8453', token = '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913';
    const receipt = (amount: string) => ({ ok: true, value: { id: stepTwo, workflow, owner: OWNER, verdict: 'REFUNDED', phase: 'REFUNDED', destination: null,
      review: { nodeId, route: { sourceChain: chainId, inputToken: { kind: 'TOKEN', chainId, address: token }, inputAmount: '2000000', depositor: OWNER, refundAddress: OWNER } },
      source: { chainId, ownerDebit: '2000000', final: true, transactionHash: 'deposit' },
      refund: { transactionHash: 'refund', amount, chainId, token, recipient: OWNER } } });
    answer(workflow, receipt('1999999')); await reload(); await reread();
    expect(store.sequenceRestore).toMatchObject({ status: 'UNVERIFIED', step: 2, runKey: stepTwo, refund: 'PARTIAL' });
    expect(store.sequence).toMatchObject({ cursor: 1, completed: [{ runKey: bridgeRun }] });
    answer(workflow, receipt('2000000')); await reload();
    expect(store.sequenceRestore).toBeNull();
    expect(store.sequence).toMatchObject({ cursor: 1, completed: [{ runKey: bridgeRun }] });
    expect(JSON.parse(storage.get(key)!).completed.map((r: { runKey: string }) => r.runKey)).toEqual([bridgeRun, stepTwo]);
  });
  it('is never offered as new after a reload whose wallet session ended, and continues by itself once its record proves it', async () => {
    const workflow = await running('workflow-running-1');
    answer(workflow, { ok: false, code: 'WALLET_SESSION_REQUIRED' });
    await reload();
    expect(store.sequence).toMatchObject({ cursor: 1 });
    expect(store.sequenceRestore).toMatchObject({ status: 'UNVERIFIED', step: 2, runKey: stepTwo, open: false });
    // Read, and still settling: it ran.
    answer(workflow, { ok: true, value: { verdict: 'PENDING', workflow, attempts: [{ state: 'CONFIRMED' }] } });
    await reread();
    expect(store.sequenceRestore).toMatchObject({ status: 'UNVERIFIED', step: 2, open: true });
    answer(workflow, { ok: true, value: { verdict: 'RECONCILED', owner: OWNER, workflow } });
    await reread();
    expect(store.sequenceRestore).toBeNull();
    expect(store.sequence).toMatchObject({ cursor: 2, completed: [{ runKey: bridgeRun }, { runKey: stepTwo }] });
  });
  it('is followed by its runtime once that shows it, and is offered again only when its run ended without completing', async () => {
    const workflow = await running('workflow-running-2');
    answer(workflow, { ok: true, value: { verdict: 'PENDING', workflow, attempts: [{ state: 'PENDING' }] } });
    await reload();
    store.followSequenceStep(1, 'universal', stepTwo, true); await settle();
    expect(store.sequenceRestore).toBeNull();
    store.followSequenceStep(1, 'universal', stepTwo, false); await settle();
    await reload();
    expect(store.sequence).toMatchObject({ cursor: 1 }); expect(store.sequenceRestore).toBeNull();
  });
  it('is never offered as new after another workflow was opened meanwhile, without a reload', async () => {
    const workflow = await running('workflow-running-3');
    answer(workflow, { ok: true, value: { verdict: 'PENDING', workflow, attempts: [{ state: 'PENDING' }] } });
    store.restoreWorkflow(author('workflow-elsewhere', 'swap 0.002 ETH to USDC on Base slippage 100 bps') as never); await settle();
    expect(store.sequenceRestore).toBeNull();
    store.restoreWorkflow(workflow as never); await settle();
    expect(store.sequence).toMatchObject({ cursor: 1, completed: [{ runKey: bridgeRun }] });
    expect(store.sequenceRestore).toMatchObject({ status: 'UNVERIFIED', step: 2, runKey: stepTwo, open: true });
    answer(workflow, { ok: true, value: { verdict: 'RECONCILED', owner: OWNER, workflow } });
    await reread();
    expect(store.sequenceRestore).toBeNull(); expect(store.sequence).toMatchObject({ cursor: 2 });
  });
  it('known to be open, stays so when a later read fails, and nothing releases it without its record', async () => {
    const workflow = await running('workflow-running-4');
    answer(workflow, { ok: true, value: { verdict: 'PENDING', workflow, attempts: [{ state: 'PENDING' }] } });
    await reload();
    expect(store.sequenceRestore).toMatchObject({ step: 2, open: true });
    answer(workflow, { ok: false, code: 'WALLET_SESSION_REQUIRED' }); await reread();
    expect(store.sequenceRestore).toMatchObject({ status: 'UNVERIFIED', step: 2, open: true });
    universalRecord.read = async () => ({ ok: false, code: 'WALLET_SESSION_REQUIRED' });
    const asked = store.sequenceRestore!.retry(); await settle();
    // Nobody holds the record here: only its own wallet's sign-in opens it.
    expect(await asked).toEqual({ settled: false, signIn: true });
    expect(store.sequenceRestore).toMatchObject({ status: 'UNVERIFIED', step: 2, open: true });
    expect(store.sequenceRestore).not.toHaveProperty('discard');
  });
  it('KAN-126: the account reads the record of a bridge whose wallet session ended, so the completed workflow comes back completed and nobody signs', async () => {
    const workflow = await running('workflow-running-5');
    const own = { ok: false, code: 'WALLET_SESSION_REQUIRED' };
    universalRecord.read = async () => own;
    accountRecord.read = async () => ({ ok: true, value: { verdict: 'RECONCILED', owner: OWNER, workflow } });
    await reload();
    expect(store.sequenceRestore).toBeNull();
    expect(store.sequence?.completed.map(step => step.runKey)).toEqual([bridgeRun, stepTwo]);
  });
  it('KAN-126: a read that failed is not a missing session: the step stays withheld and no sign-in is asked for', async () => {
    const workflow = await running('workflow-running-6');
    answer(workflow, { ok: false, code: 'WALLET_SESSION_REQUIRED' });
    accountRecord.read = async () => ({ ok: false, code: 'UNREAD' });
    await reload();
    const asked = store.sequenceRestore!.retry(); await settle();
    expect(await asked).toEqual({ settled: false, signIn: false });
    expect(store.sequenceRestore).toMatchObject({ status: 'UNVERIFIED', step: 2 });
  });
  it('KAN-126: a step edited, reloaded and edited back is still the one that may have run', async () => {
    const workflow = await running('workflow-running-8'), unread = { ok: false, code: 'WALLET_SESSION_REQUIRED' };
    answer(workflow, unread); await reload();
    expect(store.sequenceRestore).toMatchObject({ status: 'UNVERIFIED', step: 2 });
    const saved = store.state.workflow, second = saved.nodes.at(-1)!;
    const edited = { ...saved, nodes: saved.nodes.map(node => node === second ? { ...node, userConstraints: JSON.parse(JSON.stringify(node.userConstraints).replace('"1000000"', '"900000"')) } : node) } as Workflow;
    expect(JSON.stringify(edited)).not.toBe(JSON.stringify(saved));
    persistEditor({ setItem: (key, value) => storage.set(key, value) }, edited); await reload();
    // What it was edited into is a new action.
    expect(store.sequenceRestore).toBeNull();
    store.restoreWorkflow(saved as SemanticWorkflow); await settle();
    expect(store.sequenceRestore).toMatchObject({ status: 'UNVERIFIED', step: 2 });
  });
  it('KAN-126: a record that proves nothing was sent releases the step; one only prepared does not', async () => {
    const workflow = await running('workflow-running-7'), attempts = (state: string) => ({ ok: true, value: { verdict: 'PENDING', workflow, attempts: [{ step: 'APPROVE', state: 'CONFIRMED' }, { step: 'DEPOSIT', state }] } });
    answer(workflow, attempts('PREPARED'));
    await reload();
    expect(store.sequenceRestore).toMatchObject({ status: 'UNVERIFIED', step: 2 });
    answer(workflow, attempts('CANCELLED'));
    await reread();
    expect(store.sequenceRestore).toBeNull(); expect(store.sequence).toMatchObject({ cursor: 1 });
    expect(JSON.parse(storage.get(SEQUENCE_RUN_STORAGE_KEY + 'workflow-running-7')!).completed.map((item: { runKey: string }) => item.runKey)).toEqual([bridgeRun]);
  });
});

/** BUILD-FLOFI-LIQUIDITY-LIFECYCLE-001: the staged choice of MANAGE_LIQUIDITY_POSITION (chat or Dashboard), and what clears it. */
describe('BUILD-FLOFI-LIQUIDITY-LIFECYCLE-001: staged position choice', () => {
  const OWNER_SOLANA = '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU', MINT = 'Fm7mfcbKeHsUo2u8nDWjpcAfNudKk7XqzGu1QW8k6PJx';
  const choice = (operation: LiquidityPositionChoice['operation'], partBps: number | null = null): LiquidityPositionChoice => ({
    position: { protocol: 'ORCA', chain: ORCA.chain, network: 'Solana', manager: ORCA.programs.whirlpool, pool: ORCA.pool.address, positionId: MINT, owner: OWNER_SOLANA },
    operation, partBps, close: operation === 'EXIT' });
  const pool: LiquidityPositionPoolInput = { token0: { symbol: 'SOL', address: ORCA.token0.mint, decimals: 9 }, token1: { symbol: 'USDC', address: ORCA.token1.mint, decimals: 6 },
    feeTier: 3000, tickLower: -19_200, tickUpper: -18_560, amount0: '1000000', amount1: '150000', slippageBps: 100 };
  const manage = (c: LiquidityPositionChoice) => ({ type: 'MANAGE_LIQUIDITY_POSITION' as const, choice: c, pool, source: 'CHAT' as const, baseRevision: store.state.workflow.revision });

  it('BUILD-FLOFI-PRODUCT-FIX-009 (P01): a completed operation reads as completed in a later visit, and is offered again only when its owner prepares it again', async () => {
    const settle = async () => { for (let turn = 0; turn < 16; turn++) { await Promise.resolve(); render(true); } };
    const visit = async () => { host.unmount(); host = new HookHarness(); render(true); await settle(); };
    render(true);
    expect(store.commitChatCommand(manage(choice('DECREASE', 2_500)))).toMatchObject({ ok: true }); render(true);
    const workflow = { ...store.state.workflow, workflowId: 'workflow-position-1' };
    persistEditor({ setItem: (key, value) => storage.set(key, value) }, workflow);
    await visit();
    store.followSoleRun('solana-pool', 'orcalp-' + fixtureHex.repeat(2), true); render(true);
    orcaRecord.read = async () => ({ ok: true, value: { format: 'gryloo.orca-liquidity-run.v1', verdict: 'RECONCILED', owner: OWNER_SOLANA, workflow } });
    await visit();
    expect(store.state.workflow).toEqual(workflow);
    expect(store.sequenceRestore).toMatchObject({ status: 'COMPLETED', step: 1, kind: 'solana-pool' });
    // The very same operation prepared again (Dashboard or chat): the owner's own request for another one.
    expect(store.commitChatCommand(manage(choice('DECREASE', 2_500)))).toMatchObject({ ok: true }); await settle();
    expect(store.sequenceRestore).toBeNull();
    expect(store.executedActions.executed).toBe(0);
  });
  it('a chat MANAGE_LIQUIDITY_POSITION stages its exact choice; re-staging the same node is not NO_CHANGE; any other command, undo or new workflow clears it', () => {
    render(true);
    expect(store.commitChatCommand(manage(choice('DECREASE', 2_500)))).toMatchObject({ ok: true }); render(true);
    expect(store.stagedPosition).toMatchObject({ positionId: MINT, operation: 'DECREASE_PARTIAL', partBps: 2_500, choice: choice('DECREASE', 2_500), serial: 1,
      workflowId: store.state.workflow.workflowId, revision: store.state.workflow.revision });
    // The same position, another operation: re-dispatched as its own command (never NO_CHANGE), and the staged choice follows it.
    expect(store.commitChatCommand(manage(choice('EXIT')))).toMatchObject({ ok: true }); render(true);
    expect(store.stagedPosition).toMatchObject({ operation: 'EXIT', serial: 2, revision: store.state.workflow.revision });
    // Undo of the staging command restores an earlier revision: the staged choice no longer describes it.
    store.undo(); render(true);
    expect(store.stagedPosition).toBeNull();
    // Another command clears it too.
    expect(store.commitChatCommand(manage(choice('COLLECT')))).toMatchObject({ ok: true }); render(true);
    expect(store.stagedPosition?.operation).toBe('COLLECT');
    // BUILD-FLOFI-LIQUIDITY-LIFECYCLE-001 (Editor integration, intentional change of this test): another step is never added beside a position
    // operation (it would make the workflow a sequence or a grouped workflow run around a step only the position runtime may serve). The swap is
    // refused, so the workflow — and the staged choice that describes it — stay exactly as they were.
    const positionWorkflow = store.state.workflow;
    store.dispatch(parseLocalCommand('swap 0.001 ETH to USDC on Base slippage 100 bps', store.state.workflow, context, OWNER)); render(true);
    expect(store.state.workflow).toBe(positionWorkflow);
    expect(store.state.error).toBe('POSITION_WORKFLOW_HAS_OTHER_STEPS');
    expect(store.stagedPosition?.operation).toBe('COLLECT');
    // Another command (removing the position's step) clears the staged choice; on a workflow with other steps a position is never staged.
    store.dispatch({ type: 'REMOVE', nodeId: positionWorkflow.nodes.find(node => node.actionType === 'asset.liquidity.concentrated')!.nodeId, source: 'CANVAS',
      baseRevision: store.state.workflow.revision }); render(true);
    expect(store.stagedPosition).toBeNull();
    store.dispatch(parseLocalCommand('swap 0.001 ETH to USDC on Base slippage 100 bps', store.state.workflow, context, OWNER)); render(true);
    expect(store.state.workflow.nodes.some(node => node.actionType === 'asset.swap.exact-input')).toBe(true);
    expect(store.commitChatCommand(manage(choice('COLLECT')))).toMatchObject({ ok: false, error: 'POSITION_WORKFLOW_HAS_OTHER_STEPS' }); render(true);
    expect(store.stagedPosition).toBeNull();
    vi.stubGlobal('crypto', { randomUUID: () => '00000000-0000-4000-8000-000000000002' });
    store.createNewWorkflow(); render(true);
    expect(store.stageLiquidityPosition(choice('EXIT'), pool)).toMatchObject({ ok: true }); render(true);
    expect(store.stagedPosition).toMatchObject({ operation: 'EXIT', choice: choice('EXIT') });
    store.clearStagedPosition(); render(true);
    expect(store.stagedPosition).toBeNull();
    // An invalid choice is never staged.
    expect(store.stageLiquidityPosition({ ...choice('EXIT'), close: false }, pool)).toEqual({ ok: false, error: 'LIQUIDITY_POSITION_CHOICE_INVALID' });
  });

  it('a reload of the same Editor tab keeps the staged choice on exactly its workflow (never as a deposit), and drops it for another workflow', () => {
    render(true);
    expect(store.commitChatCommand(manage(choice('DECREASE', 5_000)))).toMatchObject({ ok: true }); render(true);
    const staged = store.stagedPosition, workflow = store.state.workflow;
    expect(JSON.parse((window as unknown as { sessionStorage: Storage }).sessionStorage.getItem(STAGED_POSITION_KEY)!)).toMatchObject({ choice: choice('DECREASE', 5_000) });
    persistEditor({ setItem: (key, value) => storage.set(key, value) }, workflow);
    host.unmount(); host = new HookHarness(); render(true);
    expect(JSON.stringify(store.state.workflow)).toBe(JSON.stringify(workflow));
    expect(store.stagedPosition).toMatchObject({ operation: 'DECREASE_PARTIAL', partBps: 5_000, choice: staged!.choice });
    // /approve and embedded signing never read it.
    host.unmount(); host = new HookHarness(); render(false);
    expect(store.stagedPosition).toBeNull();
  });
});

/** BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: the Dashboard's Kamino Lend / Jupiter Lend position action, committed exactly as a Solana lending card. */
describe('BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: a Dashboard lending position action', () => {
  const POSITION = 'Fm7mfcbKeHsUo2u8nDWjpcAfNudKk7XqzGu1QW8k6PJx';
  it('authors one step bound to the position\'s protocol, market and address (undoable, nothing staged for a runtime); an invalid choice changes nothing', () => {
    render(true);
    const choice = { protocol: 'kamino-lend' as const, action: 'repay' as const, marketId: 'kamino-main-usdc', amount: '100.2', mode: 'FULL' as const, position: POSITION };
    expect(store.stageLendingPosition(choice)).toMatchObject({ ok: true }); render(true);
    const nodes = store.state.workflow.nodes.filter(node => !node.actionType.startsWith('mock-'));
    expect(nodes).toHaveLength(1);
    expect(solanaLendingDetails(nodes[0]!)).toMatchObject({ protocol: 'kamino-lend', marketId: 'kamino-main-usdc', action: 'repay', mode: 'FULL', units: '100200000', position: POSITION });
    expect(store.stagedPosition).toBeNull();
    const before = store.state.workflow;
    for (const invalid of [{ ...choice, amount: '0' }, { ...choice, marketId: 'jupiter-lend-earn-usdc' }, { ...choice, position: '0x' + '1'.repeat(40) }])
      expect(store.stageLendingPosition(invalid), JSON.stringify(invalid)).toMatchObject({ ok: false, error: expect.stringMatching(/^SOLANA_LENDING_[A-Z_]+$/) });
    render(true);
    expect(store.state.workflow).toBe(before);
    store.undo(); render(true);
    expect(store.state.workflow.nodes.filter(node => !node.actionType.startsWith('mock-'))).toHaveLength(0);
  });
});

describe('BUILD-FLOFI-WORKFLOW-FAST-CONTINUATION-001: a sequence that went on from a bridge that still settles', () => {
  const settle = async () => { for (let turn = 0; turn < 16; turn++) { await Promise.resolve(); render(true); } };
  const reread = async () => { Object.assign(document, { visibilityState: 'visible' }); document.dispatchEvent(new Event('visibilitychange')); await settle(); };
  const USDC = '0xaf88d065e77c8cc2239327c5edb3a432268e5831', at = new Date().toISOString(), old = new Date(Date.now() - 600_000).toISOString();
  const started = async (id: string) => {
    const workflow = author(id, 'bridge 2 USDC from Base to Arbitrum', 'swap 2 USDC to ETH on Arbitrum slippage 100 bps');
    persistEditor({ setItem: (key, value) => storage.set(key, value) }, workflow);
    render(true); await settle();
    const bridge = store.sequence!.steps[0]!;
    const record = (level: string, extra: Record<string, unknown> = {}) => ({ ok: true, value: { format: 'flofi.universal-bridge-run.v1', id: bridgeRun, verdict: 'PENDING', owner: OWNER, workflow, received: '1990000', attempts: [{ step: 'DEPOSIT', state: 'CONFIRMED' }],
      source: { final: false }, destination: { chainId: 'eip155:42161', token: USDC, recipient: OWNER, orderBound: true, orderProof: 'RELAY_EVM_TOKEN_V1', amount: '1990000', final: false },
      credit: { level, others: '0', at }, review: { nodeId: bridge.nodeId, recipient: OWNER, route: { sourceChain: 'eip155:8453', destinationChain: 'eip155:42161', outputToken: { chainId: 'eip155:42161', kind: 'TOKEN', address: USDC, decimals: 6 } } }, ...extra } });
    const reconciled = () => { const { value } = record('FINAL'); return { ok: true, value: { ...value, verdict: 'RECONCILED', source: { final: true }, destination: { ...value.destination, final: true } } }; };
    store.completeSequenceStep(0, { received: '1990000', runKey: bridgeRun, kind: 'universal', owner: OWNER, settling: { level: 'CONFIRMED', others: '0', at } }); await settle();
    return { workflow, record, reconciled };
  };
  it('runs the next step on what was delivered, and is finished only once the bridge reconciled', async () => {
    const { record, reconciled } = await started('workflow-fast-1');
    expect(store.sequence).toMatchObject({ cursor: 1, finished: false, bound: '1990000', fundingIssue: null, completed: [{ settling: { level: 'CONFIRMED' } }] });
    // An amount that is not final is not remembered as one.
    expect(JSON.parse(storage.get(SEQUENCE_RUN_STORAGE_KEY + 'workflow-fast-1')!).completed).toMatchObject([{ runKey: bridgeRun, received: null }]);
    const runtime = store.runtimeWorkflow;
    store.completeSequenceStep(1, { received: null, runKey: swapRun, kind: 'public', owner: OWNER }); await settle();
    expect(store.sequence).toMatchObject({ cursor: 1, finished: false });
    universalRecord.read = async () => record('POSTED'); await reread();
    expect(store.sequence!.completed).toMatchObject([{ settling: { level: 'POSTED' } }]);
    universalRecord.read = async () => reconciled(); await reread();
    expect(store.sequence!.completed[0]).not.toHaveProperty('settling');
    // The step being reviewed is still the same object: nothing of its simulation or Review is dropped.
    expect(store.runtimeWorkflow).toBe(runtime);
    store.completeSequenceStep(1, { received: null, runKey: swapRun, kind: 'public', owner: OWNER }); await settle();
    expect(store.sequence).toMatchObject({ finished: true });
  });
  it('a reading of the wallet that grew old holds back a step nobody was asked for, and takes nothing from one that already has a run', async () => {
    const { record } = await started('workflow-fast-3'), aged = () => { const answer = record('CONFIRMED'); return { ...answer, value: { ...answer.value, credit: { level: 'CONFIRMED', others: '0', at: old } } }; };
    universalRecord.read = async () => aged(); await reread();
    expect(store.sequence).toMatchObject({ cursor: 0, completed: [] });
    universalRecord.read = async () => record('CONFIRMED'); await reread();
    expect(store.sequence).toMatchObject({ cursor: 1, completed: [{ settling: { level: 'CONFIRMED' } }] });
    store.followSequenceStep(1, 'public', swapRun, true); await settle();
    universalRecord.read = async () => aged(); await reread();
    expect(store.sequence).toMatchObject({ cursor: 1 });
  });
  it('goes back to the bridge, unconfirmed and never offered again, when its record no longer proves the delivery; a failed read changes nothing', async () => {
    const { record, reconciled } = await started('workflow-fast-2');
    store.followSequenceStep(1, 'public', swapRun, true); await settle();
    universalRecord.read = async () => { throw new Error('offline'); }; await reread();
    expect(store.sequence).toMatchObject({ cursor: 1 });
    universalRecord.read = async () => record('LOST'); await reread();
    expect(store.sequence).toMatchObject({ cursor: 0, completed: [] });
    expect(store.sequenceRestore).toMatchObject({ status: 'UNVERIFIED', step: 1, runKey: bridgeRun, open: true });
    // What ran after it is still remembered.
    expect(JSON.parse(storage.get(SEQUENCE_RUN_STORAGE_KEY + 'workflow-fast-2')!).completed.map((r: { runKey: string }) => r.runKey)).toEqual([bridgeRun, swapRun]);
    universalRecord.read = async () => reconciled(); await reread();
    expect(store.sequence).toMatchObject({ cursor: 1, completed: [{ runKey: bridgeRun }] });
  });
});
