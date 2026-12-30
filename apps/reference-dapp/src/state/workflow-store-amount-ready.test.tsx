// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-RELIABILITY-FIX-001 (P03): a valid amount typed on a Canvas card is recognized as it is typed. Simulate no longer waits for Enter, Tab
 * or leaving the field: the store reports the one card's draft as ready, and Simulate applies exactly that draft first (what Enter applies). An empty,
 * zero or invalid amount keeps Simulate held. Nothing is simulated, signed or sent by an edit.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { baseAssetRegistry, referenceRegistry } from '@defi-workflow-engine/action-registry';
import { HookHarness } from '../test-utils/hook-harness';
import { WorkflowProvider, useWorkflow } from './workflow-store';
import { TYPING_PAUSE_MS, useLiveField } from './live-field';
import { poolEditCommand } from '../domain/canvas-action-setup';
import type { Command } from '../domain/commands';
import { normalizeAmountEntry } from '../components/token-amount-input';
import { parseLocalCommand } from '../domain/commands';
import { createReviewContext } from '@defi-workflow-engine/reference-linter';

vi.mock('react', async original => ({ ...await original<typeof import('react')>(), ...(await import('../test-utils/hook-harness')).hookMocks }));
const initialContext = { registryId: referenceRegistry.registryId, capabilityId: referenceRegistry.capabilities[0]!.id, actionId: referenceRegistry.actions[0]!.id,
  assets: baseAssetRegistry };
const context = createReviewContext(initialContext);
let host: HookHarness, store: ReturnType<typeof useWorkflow>;
/** A card's settings field that keeps its own text, as the slippage, range and transfer forms do (P03). */
let field: Parameters<typeof useLiveField>[0] | null = null;
const NO_FIELD = { card: null, draft: null, valid: false, commit: () => false };
function Probe() { store = useWorkflow(); useLiveField(field ?? NO_FIELD); return <span>{store.state.workflow.nodes.length}</span>; }
const render = () => host.render(() => renderToStaticMarkup(<WorkflowProvider initialContext={initialContext} initialWorkflowId="workflow-amount-1"><Probe/></WorkflowProvider>));
const amountIn = () => (store.state.workflow.nodes[0]!.inputs.find(input => input.name === 'amount-in') as { value: { amount: string } }).value.amount;
const type = (id: string, text: string) => { store.editCanvasAmount(id, normalizeAmountEntry(text)); render(); };
beforeEach(() => {
  field = null;
  host = new HookHarness();
  const storage = new Map<string, string>();
  const localStorage = { getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => { storage.set(key, value); }, removeItem: (key: string) => { storage.delete(key); } };
  vi.stubGlobal('localStorage', localStorage);
  vi.stubGlobal('document', Object.assign(new EventTarget(), { documentElement: { lang: '' } }));
  vi.stubGlobal('window', Object.assign(new EventTarget(), { localStorage, sessionStorage: localStorage, setTimeout, clearTimeout, setInterval, clearInterval }));
  render();
});
afterEach(() => { host.unmount(); vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('P03: a valid Canvas amount enables Simulate without Enter', () => {
  it('a new swap card: invalid, empty or zero amounts hold Simulate; "0,1" is ready at once and Simulate applies it as the step', () => {
    const id = store.startActionSetup('swap', { x: 10, y: 20 }); render();
    expect(store.authoringIncomplete).toBe(true);
    for (const text of ['', '0', 'abc', '0.', '1,234']) { type(id, text); expect(store.draftReady, text).toBe(false); expect(store.applyReadyDraft!()).toBe(false); }
    expect(store.state.workflow.nodes).toHaveLength(0);
    type(id, '0,1');
    expect(store.actionSetup?.amount).toBe('0.1');
    expect(store.authoringIncomplete).toBe(true); // still a draft: nothing changed until Simulate applies it…
    expect(store.draftReady).toBe(true);           // …but Simulate is available at once.
    expect(store.applyReadyDraft!()).toBe(true); render();
    expect(store.state.workflow.nodes).toHaveLength(1);
    expect(store.actionSetup).toBeNull();
    expect(store.authoringIncomplete).toBe(false);
    expect(amountIn()).toBe('100000'); // 0.1 USDC, exact base units
  });

  it('an existing step: a changed amount is ready at once, applies with a new revision; clearing it holds Simulate again', () => {
    const id = store.startActionSetup('swap', { x: 10, y: 20 }); render();
    type(id, '1'); expect(store.applyReadyDraft!()).toBe(true); render();
    const node = store.state.workflow.nodes[0]!, revision = store.state.workflow.revision;
    type(node.nodeId, '');
    expect(store.draftReady).toBe(false);
    type(node.nodeId, '2.5');
    expect(store.draftReady).toBe(true);
    expect(store.applyReadyDraft!()).toBe(true); render();
    expect(store.state.workflow.revision).toBeGreaterThan(revision);
    expect(amountIn()).toBe('2500000'); // 2.5 USDC, exact base units
    expect(store.authoringIncomplete).toBe(false);
    expect(store.draftReady).toBe(false);
  });

  it('KAN-130: a change of the first step taken back restores the whole plan, with the bridge that has no amount yet', () => {
    const swap = parseLocalCommand('swap 1 USDC to WETH on Base slippage 50 bps', store.state.workflow, context, null);
    expect(store.draftChatSteps({ ...swap, source: 'CHAT' } as never, [{ action: 'bridge', amount: '0', networks: { source: 'Base', destination: 'Arbitrum One' } } as never]).ok).toBe(true); render();
    const before = store.state.workflow, draft = store.actionSetup!;
    expect(draft).toMatchObject({ action: 'bridge', amount: '0' });
    const changed = store.commitChatCommand({ ...parseLocalCommand(`set ${before.nodes[0]!.nodeId} amount 2`, before, context, null), source: 'CHAT' } as never); render();
    expect(changed.ok).toBe(true); expect(amountIn()).toBe('2000000'); expect(store.actionSetup).toEqual(draft);
    expect(store.undoChatCommit({ before, expected: store.state.workflow })).toBe(true); render();
    expect(amountIn()).toBe('1000000'); expect(store.actionSetup).toEqual(draft);
    // An edit typed on the first card and discarded there leaves both steps as they were too.
    type(store.state.workflow.nodes[0]!.nodeId, '5'); store.cancelCanvasAmount(store.state.workflow.nodes[0]!.nodeId); render();
    expect(amountIn()).toBe('1000000'); expect(store.actionSetup).toEqual(draft);
    // It is still a draft: nothing can be simulated.
    expect(store.authoringIncomplete).toBe(true);
  });
  it('BUILD-FLOFI-PRODUCT-FIX-004 (P04): while a chat-drafted card still waits, a valid amount on the first card does not make the plan ready', () => {
    const drafted = store.draftChatSteps(null, [{ action: 'swap', amount: '0' }, { action: 'swap', amount: '0' }]); render();
    expect(drafted.ok).toBe(true);
    expect(store.queuedSetups).toHaveLength(1);
    const first = store.actionSetup!.id;
    type(first, '1');
    expect(store.authoringIncomplete).toBe(true);
    expect(store.draftReady).toBe(false);
    expect(store.applyReadyDraft!()).toBe(false);
    expect(store.state.workflow.nodes).toHaveLength(0);
    // Once the waiting card is gone the same amount is ready, exactly as for a single card.
    store.removeActionSetup(store.queuedSetups![0]!.id); render();
    expect(store.queuedSetups ?? []).toHaveLength(0);
    expect(store.draftReady).toBe(true);
    // More cards than a workflow holds are refused, never partly laid out.
    expect(store.draftChatSteps(null, Array.from({ length: 9 }, () => ({ action: 'swap' as const, amount: '0' })))).toEqual({ ok: false, error: 'NO_CHANGE' });
  });
});

const RECIPIENT = '0x1111111111111111111111111111111111111111';
/** Applies a new card's draft as Simulate does, and returns the step it became. */
const saved = () => { expect(store.applyReadyDraft!()).toBe(true); render(); return store.state.workflow.nodes.at(-1)!; };
const cryptoAmount = () => (store.state.workflow.nodes[0]!.inputs.find(input => input.kind === 'QUANTITY') as { value: { amount: string } }).value.amount;

describe('BUILD-FLOFI-PRODUCT-FIX-006 (P03): every card recognizes what is typed, with no Enter, blur or click', () => {
  it('a Send card: the amount and the recipient are ready as they are typed; a missing or unsafe recipient keeps Simulate held', () => {
    const id = store.startActionSetup('transfer', { x: 10, y: 20 }); render();
    store.editCryptoSelection(id, { action: 'transfer', network: 'Base', from: 'ETH' }); render();
    type(id, '0.001');
    expect(store.draftReady).toBe(false); // no recipient yet
    store.editCanvasRecipient(id, '0x1111'); render();
    expect(store.draftReady).toBe(false);
    store.editCanvasRecipient(id, RECIPIENT); render();
    expect(store.draftReady).toBe(true);
    type(id, '0');
    expect(store.draftReady).toBe(false);
    type(id, '0.001');
    saved();
    expect(store.state.workflow.nodes).toHaveLength(1);
    expect(cryptoAmount()).toBe('1000000000000000'); // 0.001 ETH, exact base units
    expect(store.authoringIncomplete).toBe(false);
  });

  it('"1.50" is the amount 1.5: ready and applied, never refused for its trailing zero', () => {
    const id = store.startActionSetup('swap', { x: 10, y: 20 }); render();
    type(id, '1.50');
    expect(store.draftReady).toBe(true);
    saved();
    expect(amountIn()).toBe('1500000');
  });

  it('a saved step applied on typing pauses is ONE edit: one undo returns to the step before the owner typed, never to a draft', () => {
    const id = store.startActionSetup('swap', { x: 10, y: 20 }); render();
    type(id, '1');
    const node = saved().nodeId;
    for (const text of ['2', '25', '25.5']) { type(node, text); expect(store.commitCanvasAmount(node, { pause: true })).toBeNull(); render(); }
    expect(amountIn()).toBe('25500000');
    expect(store.authoringIncomplete).toBe(false);
    store.undo(); render();
    expect(amountIn()).toBe('1000000');
    expect(store.amountInputs).toEqual({});
    expect(store.authoringIncomplete).toBe(false);
    store.redo(); render();
    expect(amountIn()).toBe('25500000');
  });

  it('a settings field: a valid value applies after a typing pause; until then Simulate waits for it, and pressing Simulate applies it first', () => {
    vi.useFakeTimers();
    const id = store.startActionSetup('swap', { x: 10, y: 20 }); render();
    type(id, '1');
    const node = saved().nodeId, commit = vi.fn(() => { field = null; return true; });
    field = { card: node, draft: '2', valid: true, commit }; render(); render();
    expect(store.authoringIncomplete).toBe(true); // never simulated with the value before it
    expect(store.draftReady).toBe(true);
    vi.advanceTimersByTime(TYPING_PAUSE_MS - 1); expect(commit).not.toHaveBeenCalled();
    field = { ...field!, draft: '2.5' }; render(); // another keystroke starts the pause again
    vi.advanceTimersByTime(TYPING_PAUSE_MS - 1); expect(commit).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1); expect(commit).toHaveBeenCalledExactlyOnceWith(true);
    render(); render();
    expect(store.authoringIncomplete).toBe(false);
    field = { card: node, draft: '3', valid: true, commit }; render(); render();
    expect(store.applyReadyDraft!()).toBe(true); render(); render();
    expect(commit).toHaveBeenCalledTimes(2); expect(commit).toHaveBeenLastCalledWith(false);
    expect(store.authoringIncomplete).toBe(false);
  });

  it('an unfinished settings field holds Simulate and never applies; one that needs its own control waits for Simulate; closing the settings discards an unfinished one', () => {
    vi.useFakeTimers();
    const id = store.startActionSetup('swap', { x: 10, y: 20 }); render();
    type(id, '1');
    const node = saved().nodeId, commit = vi.fn(() => true), discard = vi.fn(() => { field = null; });
    field = { card: node, draft: '0.', valid: false, commit, discard }; render(); render();
    expect(store.authoringIncomplete).toBe(true); expect(store.draftReady).toBe(false);
    expect(store.applyReadyDraft!()).toBe(false);
    vi.advanceTimersByTime(TYPING_PAUSE_MS * 4); expect(commit).not.toHaveBeenCalled(); expect(discard).not.toHaveBeenCalled();
    field = { ...field!, open: false }; render(); vi.advanceTimersByTime(0);
    expect(discard).toHaveBeenCalledOnce(); expect(commit).not.toHaveBeenCalled();
    render(); render();
    expect(store.authoringIncomplete).toBe(false);
    field = { card: node, draft: '3', valid: true, auto: false, commit }; render(); render();
    vi.advanceTimersByTime(TYPING_PAUSE_MS * 4); expect(commit).not.toHaveBeenCalled();
    expect(store.draftReady).toBe(true);
    // Another card's own draft beside it: neither is applied alone.
    type(node, '9'); expect(store.draftReady).toBe(false);
  });

  it('a new pool card: both maxima as typed and the chosen fee tier are what Simulate applies', () => {
    const id = store.startActionSetup('pool', { x: 10, y: 20 }); render();
    store.editCryptoSelection(id, { action: 'pool', network: 'Base', from: 'USDC', to: 'WETH' }); render();
    expect(store.draftReady).toBe(false);
    const input = () => (store.actionSetup as Extract<typeof store.actionSetup, { action: 'pool' }>).input;
    store.editPoolSetup(id, { ...input(), maxUsdc: '10', maxWeth: '' }, 500); render();
    expect(store.draftReady).toBe(false); // a cleared maximum is not finished (0 is the supported one-sided deposit)
    store.editPoolSetup(id, { ...input(), maxWeth: '0.005' }); render();
    expect(store.draftReady).toBe(true);
    const node = saved();
    expect(JSON.stringify(node)).toContain('10000000'); expect(JSON.stringify(node)).toContain('5000000000000000');
    expect(JSON.stringify(node)).toContain('500');
    // The saved position: the edited maximum is the step's own, in one edit that keeps everything else.
    const command = poolEditCommand(store.state.workflow, node.nodeId, { amount: '12' }, store.context);
    expect(store.commitPoolEdit!(node.nodeId, command)).toBeNull(); render();
    const after = JSON.stringify(store.state.workflow.nodes[0]);
    expect(after).toContain('12000000'); expect(after).toContain('5000000000000000');
    expect(store.commitPoolEdit!(node.nodeId, { ...command, input: { ...(command as { input: object }).input, amount: '0', maxUsdc: '0' } } as unknown as Command)).not.toBeNull();
  });

  it('two cards with complete changes: Simulate applies both, in order; one incomplete change holds them all', () => {
    for (const amount of ['1', '2']) { const id = store.startActionSetup('swap', { x: 10, y: 20 }); render(); type(id, amount); saved(); }
    const [first, second] = store.state.workflow.nodes.map(node => node.nodeId) as [string, string], revision = store.state.workflow.revision;
    const spent = () => store.state.workflow.nodes.map(node => (node.inputs.find(input => input.name === 'amount-in') as { value: { amount: string } }).value.amount);
    type(first, '3'); type(second, '');
    expect(store.draftReady).toBe(false); expect(store.applyReadyDraft!()).toBe(false);
    type(second, '4');
    expect(store.draftReady).toBe(true); expect(store.draftIssue).toBeNull();
    expect(store.applyReadyDraft!()).toBe(true); render();
    expect(spent()).toEqual(['3000000', '4000000000000000000']); // 3 USDC, then 4 of the WETH the second swap spends
    expect(store.state.workflow.revision).toBe(revision + 2);
    expect(store.authoringIncomplete).toBe(false);
    store.undo(); render(); expect(spent()).toEqual(['3000000', '2000000000000000000']); // each card's change is its own undo
  });
});
