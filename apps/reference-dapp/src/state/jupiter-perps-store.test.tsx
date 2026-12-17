// SPDX-License-Identifier: AGPL-3.0-only
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { jupiterPerpsCall as probeJupiterPerpsCall } from '../app/jupiter-perps-action';
import { renderToStaticMarkup } from 'react-dom/server';
import { HookHarness } from '../test-utils/hook-harness';
import { createJupiterPerpsWorkflowNode } from '../domain/jupiter-perps-authoring';
import type { JupiterPerpsStore } from './jupiter-perps-context';

// BUILD-FLOFI-PRODUCT-FIX-004 (P02): the page's capability snapshot asks the (mocked) action itself, on every call, as the store's own probe did.
vi.mock('./capability-snapshot', () => ({ deploymentCapability: (key: string) => key === 'jupiterPerpsInfo' ? probeJupiterPerpsCall('info', []) : Promise.reject(new Error('CAPABILITY_UNAVAILABLE')) }));
vi.mock('react', async original => ({ ...await original<typeof import('react')>(), ...(await import('../test-utils/hook-harness')).hookMocks }));
const f = vi.hoisted(() => ({ calls: [] as string[], workflow: null as unknown, record: null as unknown, signing: vi.fn() }));
vi.mock('./workflow-store', () => ({ useWorkflow: () => ({ runtimeWorkflow: f.workflow }) }));
vi.mock('./jupiter-store', () => ({ useJupiter: () => ({ session: { chain: 'solana:mainnet', account: { address: '7'.repeat(43) } } }) }));
vi.mock('../wallet/solana-wallet', () => ({ signWithSolanaWallet: f.signing }));
vi.mock('../app/jupiter-perps-action', () => ({
  readJupiterPerpsPositionsAction: vi.fn(),
  jupiterPerpsCall: async (method: string) => {
    f.calls.push(method);
    if (method === 'info') return { ok: true, value: { executionEnabled: true } };
    if (method === 'status' || method === 'observe') return { ok: true, value: f.record };
    if (method === 'simulate') return { ok: true, value: { ...baseRecord(), id: 'jperp-' + 'b'.repeat(32), authorization: null } };
    throw Error('UNEXPECTED_EXECUTION_REQUEST');
  },
}));
const { JupiterPerpsProvider, useJupiterPerps } = await import('./jupiter-perps-store');
const id = 'jperp-' + 'a'.repeat(32);
const baseRecord = () => ({ id, verdict: 'PENDING', attempt: null, authorization: 'old-commitment', review: { workflow: f.workflow, commitment: 'old-commitment' } });
let harness: HookHarness, store: JupiterPerpsStore;
function Probe() { store = useJupiterPerps(); return null; }
const render = () => harness.render(() => renderToStaticMarkup(<JupiterPerpsProvider><Probe/></JupiterPerpsProvider>));
async function mount() { render(); await new Promise(resolve => setImmediate(resolve)); render(); }

beforeEach(() => {
  harness = new HookHarness(); f.calls = []; f.signing.mockClear();
  f.workflow = { schemaVersion: '1.0.0', workflowId: 'workflow-perps-recovery', revision: 1, resourceEdges: [], nodes: [createJupiterPerpsWorkflowNode('perps-1',
    { operation: 'open', market: 'SOL', side: 'long', collateral: '20', leverage: '2', slippage: '200' })] };
  f.record = baseRecord();
  vi.stubGlobal('window', { localStorage: { getItem: () => JSON.stringify({ id }), setItem: vi.fn() } });
});
afterEach(() => { harness.unmount(); vi.unstubAllGlobals(); });

describe('Perps recovery after reload', () => {
  it('discards the previous simulation and Review before any execution attempt', async () => {
    await mount();
    expect(store.record).toBeNull();
    await store.review(); render();
    expect(store.error).toBe('JUPITER_PERPS_SIMULATION_REQUIRED');
    await store.simulate(); render();
    expect(store.record).toMatchObject({ attempt: null, authorization: null });
    await store.execute(); render();
    expect(store.error).toBe('JUPITER_PERPS_REVIEW_REQUIRED');
    expect(f.calls).toEqual(['info', 'status', 'simulate']);
    expect(f.signing).not.toHaveBeenCalled();
  });

  it.each(['PREPARED', 'PENDING'])('recovers a %s attempt for status checks and refuses a new wallet request', async state => {
    f.record = { ...baseRecord(), attempt: { state }, verdict: 'PENDING' };
    await mount();
    expect(store).toMatchObject({ recovered: true, submitAttempted: state === 'PREPARED', record: { attempt: { state } } });
    await store.execute(); render();
    expect(store.error).toBe('JUPITER_PERPS_REVIEW_REQUIRED');
    expect(f.calls).toEqual(['info', 'status']);
    f.record = { ...baseRecord(), verdict: 'RECONCILED', attempt: { state: 'CONFIRMED' } };
    await store.observe(); render();
    expect(store.record).toMatchObject({ verdict: 'RECONCILED', attempt: { state: 'CONFIRMED' } });
    expect(f.calls).toEqual(['info', 'status', 'observe']);
    expect(f.signing).not.toHaveBeenCalled();
  });
});
