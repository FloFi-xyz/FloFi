// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-PRODUCT-FIX-006 (P03, flofi-frontend-ux review): the settings form of a saved Solana swap. For a swap linked to a later step it is the only
 * place to change the amount, so what is typed there applies by itself and Simulate never runs the amount before it. The real store and form run here.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactElement, ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { baseAssetRegistry, referenceRegistry } from '@defi-workflow-engine/action-registry';
import { HookHarness } from '../test-utils/hook-harness';
import { WorkflowProvider, useWorkflow } from '../state/workflow-store';
import { SettingsCardContext, TYPING_PAUSE_MS } from '../state/live-field';
import { solanaSwapDetails } from '../domain/jupiter-authoring';
import { SolanaSwapForm } from './jupiter-panel';

vi.mock('react', async original => ({ ...await original<typeof import('react')>(), ...(await import('../test-utils/hook-harness')).hookMocks }));
vi.mock('../app/jupiter-action', () => ({ jupiterSuggestSlippage: async () => null }));
vi.mock('../state/jupiter-store', () => ({ useJupiter: () => ({}) }));
vi.mock('./price-difference-input', async original => ({ ...await original<typeof import('./price-difference-input')>(), AppliedSlippageControls: () => null }));
const context = { registryId: referenceRegistry.registryId, capabilityId: referenceRegistry.capabilities[0]!.id, actionId: referenceRegistry.actions[0]!.id, assets: baseAssetRegistry };
let host: HookHarness, store: ReturnType<typeof useWorkflow>, node = '', form: ReactNode = null;
const accepts = () => true;
const Settings = () => form = SolanaSwapForm({ nodeId: node });
function Probe() { store = useWorkflow(); return node ? <SettingsCardContext.Provider value={{ card: node, open: true, auto: true, accepts }}><Settings/></SettingsCardContext.Provider> : null; }
const render = () => { for (let pass = 0; pass < 3; pass++) host.render(() => renderToStaticMarkup(<WorkflowProvider initialContext={context} initialWorkflowId="workflow-jupiter-1"><Probe/></WorkflowProvider>)); };
function control(label: string, tree: ReactNode = form): { value: string; onChange(event: unknown): void } {
  const walk = (item: ReactNode): ReactElement | null => Array.isArray(item) ? item.map(child => walk(child as ReactNode)).find(Boolean) ?? null
    : item && typeof item === 'object' && 'props' in item ? (item.props as { 'aria-label'?: string })['aria-label'] === label ? item : walk((item.props as { children?: ReactNode }).children) : null;
  const found = walk(tree); if (!found) throw Error(`NO_CONTROL ${label}`);
  return found.props as ReturnType<typeof control>;
}
const type = (label: string, value: string) => { control(label).onChange({ target: { value } }); render(); };
const step = () => { const swap = solanaSwapDetails(store.state.workflow.nodes[0]!)!; return [swap.amount, swap.from, swap.to]; };
const pause = () => { for (let i = 0; i < 3; i++) { vi.advanceTimersByTime(TYPING_PAUSE_MS); render(); } };

beforeEach(() => {
  vi.useFakeTimers(); host = new HookHarness(); node = '';
  const storage = new Map<string, string>();
  const localStorage = { getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => { storage.set(key, value); }, removeItem: (key: string) => { storage.delete(key); } };
  vi.stubGlobal('localStorage', localStorage);
  vi.stubGlobal('document', Object.assign(new EventTarget(), { documentElement: { lang: '' } }));
  vi.stubGlobal('window', Object.assign(new EventTarget(), { localStorage, sessionStorage: localStorage, setTimeout, clearTimeout, setInterval, clearInterval }));
  render();
  store.dispatch({ type: 'ADD_SOLANA_SWAP', input: { network: 'Solana', from: 'USDC', to: 'SOL', amount: '10', slippage: '50' }, source: 'CANVAS', baseRevision: 0 }); render();
  node = store.state.workflow.nodes[0]!.nodeId; render();
  expect(step()).toEqual(['10', 'USDC', 'SOL']);
});
afterEach(() => { host.unmount(); vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('P03: a saved Solana swap\'s settings amount', () => {
  it('applies after a pause (a decimal comma included) and Simulate, pressed before it, applies it first', () => {
    type('Amount', '12,5');
    expect(control('Amount').value).toBe('12.5');
    expect(store.authoringIncomplete).toBe(true); expect(store.draftReady).toBe(true); // never simulated with the 10 before it
    pause(); expect(step()).toEqual(['12.5', 'USDC', 'SOL']); expect(store.authoringIncomplete).toBe(false);
    type('Amount', '13'); expect(store.applyReadyDraft!()).toBe(true); render();
    expect(step()).toEqual(['13', 'USDC', 'SOL']);
  });
  it('an unfinished amount holds Simulate and applies nothing', () => {
    for (const text of ['', '0', '0.', '1,234']) { type('Amount', text); pause(); expect(store.draftReady, text).toBe(false); expect(step()[0]).toBe('10'); }
  });
  it('other tokens and their amount apply together, only through Simulate or this form\'s own Review', () => {
    type('To token', 'USDT'); type('Amount', '20'); pause();
    expect(step()).toEqual(['10', 'USDC', 'SOL']);
    expect(store.draftReady).toBe(true); expect(store.applyReadyDraft!()).toBe(true); render();
    expect(step()).toEqual(['20', 'USDC', 'USDT']);
  });
});
