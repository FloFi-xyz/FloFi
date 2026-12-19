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
import { normalizeAmountEntry } from '../components/token-amount-input';

vi.mock('react', async original => ({ ...await original<typeof import('react')>(), ...(await import('../test-utils/hook-harness')).hookMocks }));
const initialContext = { registryId: referenceRegistry.registryId, capabilityId: referenceRegistry.capabilities[0]!.id, actionId: referenceRegistry.actions[0]!.id,
  assets: baseAssetRegistry };
let host: HookHarness, store: ReturnType<typeof useWorkflow>;
function Probe() { store = useWorkflow(); return <span>{store.state.workflow.nodes.length}</span>; }
const render = () => host.render(() => renderToStaticMarkup(<WorkflowProvider initialContext={initialContext} initialWorkflowId="workflow-amount-1"><Probe/></WorkflowProvider>));
const amountIn = () => (store.state.workflow.nodes[0]!.inputs.find(input => input.name === 'amount-in') as { value: { amount: string } }).value.amount;
const type = (id: string, text: string) => { store.editCanvasAmount(id, normalizeAmountEntry(text)); render(); };
beforeEach(() => {
  host = new HookHarness();
  const storage = new Map<string, string>();
  const localStorage = { getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => { storage.set(key, value); }, removeItem: (key: string) => { storage.delete(key); } };
  vi.stubGlobal('localStorage', localStorage);
  vi.stubGlobal('document', Object.assign(new EventTarget(), { documentElement: { lang: '' } }));
  vi.stubGlobal('window', Object.assign(new EventTarget(), { localStorage, sessionStorage: localStorage, setTimeout, clearTimeout, setInterval, clearInterval }));
  render();
});
afterEach(() => { host.unmount(); vi.unstubAllGlobals(); });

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
