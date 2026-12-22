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
const f = vi.hoisted(() => ({ calls: [] as string[], workflow: null as unknown, record: null as unknown, signing: vi.fn(), session: null as unknown, pointer: true,
  /** The signing contexts the store named (with the calls made by then), and what the wallet stage recorded. */
  bound: [] as { target: unknown; context: unknown; after: string[] }[], failures: [] as unknown[] }));
vi.mock('./workflow-store', () => ({ useWorkflow: () => ({ runtimeWorkflow: f.workflow }) }));
vi.mock('./jupiter-store', () => ({ useJupiter: () => ({ session: f.session }) }));
vi.mock('../wallet/flofi-wallet-channel', () => ({ bindFloFiSigning: (target: unknown, context: unknown) => { f.bound.push({ target, context, after: [...f.calls] }); } }));
vi.mock('../wallet/solana-wallet', () => ({ signWithSolanaWallet: f.signing }));
vi.mock('../app/jupiter-perps-action', () => ({
  readJupiterPerpsPositionsAction: vi.fn(),
  jupiterPerpsCall: async (method: string, args: unknown[]) => {
    f.calls.push(method);
    if (method === 'info') return { ok: true, value: { executionEnabled: true } };
    if (method === 'status' || method === 'observe') return { ok: true, value: f.record };
    if (method === 'simulate') return { ok: true, value: { ...baseRecord(), id: 'jperp-' + 'b'.repeat(32), authorization: null } };
    // BUILD-FLOFI-WALLET-PARITY-MASTER-001 (P02): the execution path, only for a run this page simulated and reviewed.
    const run = { ...baseRecord(), id: 'jperp-' + 'b'.repeat(32) };
    if (!f.pointer && method === 'review') return { ok: true, value: run };
    if (!f.pointer && method === 'begin') return { ok: true, value: { record: { ...run, attempt: { state: 'PREPARED' } }, unsignedTransaction: 'unsigned', walletChain: 'solana:mainnet',
      signBy: new Date(Date.now() + 25_000).toISOString() } };
    if (!f.pointer && method === 'walletFailure') { f.failures.push(args[1]); return { ok: true, value: { ...run, authorization: null, notSubmitted: true, attempt: { state: 'CANCELLED' } } }; }
    if (!f.pointer && method === 'submit') { f.record = { ...run, verdict: 'RECONCILED', attempt: { state: 'CONFIRMED', signature: 'sig' } }; return { ok: true, value: { ...run, attempt: { state: 'PENDING', signature: 'sig' } } }; }
    throw Error('UNEXPECTED_EXECUTION_REQUEST');
  },
}));
const { JupiterPerpsProvider, useJupiterPerps } = await import('./jupiter-perps-store');
const id = 'jperp-' + 'a'.repeat(32);
const OWNER = '7'.repeat(43);
const baseRecord = () => ({ id, verdict: 'PENDING', attempt: null, authorization: 'old-commitment', review: { workflow: f.workflow, commitment: 'old-commitment', owner: OWNER } });
let harness: HookHarness, store: JupiterPerpsStore;
function Probe() { store = useJupiterPerps(); return null; }
const render = () => harness.render(() => renderToStaticMarkup(<JupiterPerpsProvider><Probe/></JupiterPerpsProvider>));
async function mount() { render(); await new Promise(resolve => setImmediate(resolve)); render(); }

beforeEach(() => {
  harness = new HookHarness(); f.calls = []; f.signing.mockReset(); f.bound = []; f.failures = []; f.pointer = true;
  f.session = { chain: 'solana:mainnet', account: { address: OWNER }, wallet: { name: 'FloFi Wallet' } };
  f.workflow = { schemaVersion: '1.0.0', workflowId: 'workflow-perps-recovery', revision: 1, resourceEdges: [], nodes: [createJupiterPerpsWorkflowNode('perps-1',
    { operation: 'open', market: 'SOL', side: 'long', collateral: '20', leverage: '2', slippage: '200' })] };
  f.record = baseRecord();
  vi.stubGlobal('window', { localStorage: { getItem: () => f.pointer ? JSON.stringify({ id }) : null, setItem: vi.fn() } });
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

describe('P02 (BUILD-FLOFI-WALLET-PARITY-MASTER-001): the one wallet request, whichever Solana wallet signs', () => {
  const reviewed = async () => { f.pointer = false; await mount(); await store.simulate(); render(); await store.review(); render(); };
  const OWN = { flow: 'jupiter-perps', runId: 'jperp-' + 'b'.repeat(32) };

  it('names the prepared run to FloFi Wallet right before its one signature, then submits and follows it like any other wallet', async () => {
    f.signing.mockResolvedValue('signed');
    await reviewed(); await store.execute(); render();
    expect(store.error).toBeNull();
    // Bound after the durable PREPARED attempt and before the only signature; an external wallet ignores the binding.
    expect(f.bound).toEqual([{ target: (f.session as { wallet: unknown }).wallet, context: OWN, after: ['info', 'simulate', 'review', 'begin'] }]);
    expect(f.signing).toHaveBeenCalledTimes(1);
    expect(f.signing.mock.calls[0]!.slice(0, 3)).toEqual([f.session, 'unsigned', 'JUPITER_PERPS']);
    expect(f.calls).toEqual(['info', 'simulate', 'review', 'begin', 'submit', 'observe']);
    expect(store.record).toMatchObject({ verdict: 'RECONCILED', attempt: { state: 'CONFIRMED' } });
  });

  it.each([
    ['a refusal of FloFi Wallet', new Error('FLOFI_WALLET_REVIEW_EXPIRED'), 'FLOFI_WALLET_REVIEW_EXPIRED', 'JUPITER_PERPS_WALLET_SIGN_FAILED'],
    ['a cancel in FloFi Wallet', Object.assign(new Error('FLOFI_WALLET_REJECTED'), { code: 4001 }), 'FLOFI_WALLET_REJECTED', 'JUPITER_PERPS_WALLET_REJECTED'],
    ['a cancel in another wallet', Object.assign(new Error('User rejected the request'), { code: 4001 }), 'JUPITER_PERPS_WALLET_REJECTED', 'JUPITER_PERPS_WALLET_REJECTED'],
    ['an account change while signing', new Error('JUPITER_PERPS_WALLET_CHANGED'), 'JUPITER_PERPS_WALLET_CHANGED', 'JUPITER_PERPS_WALLET_CHANGED'],
  ])('%s closes the attempt as not sent, keeps its own words and is never retried by itself', async (_name, cause, shown, recorded) => {
    f.signing.mockRejectedValue(cause);
    await reviewed(); await store.execute(); render();
    expect(store.error).toBe(shown);
    expect(f.failures).toEqual([expect.objectContaining({ stage: 'SIGN', code: recorded })]);
    expect(store.record).toMatchObject({ notSubmitted: true, attempt: { state: 'CANCELLED' } });
    expect(f.calls).toEqual(['info', 'simulate', 'review', 'begin', 'walletFailure']);
    expect(f.signing).toHaveBeenCalledTimes(1);
  });

  it('never asks a wallet that is not the reviewed owner', async () => {
    await reviewed();
    f.session = { chain: 'solana:mainnet', account: { address: '8'.repeat(43) }, wallet: { name: 'FloFi Wallet' } }; render();
    await store.execute(); render();
    expect(store.error).toBe('JUPITER_PERPS_WRONG_OWNER');
    expect(f.calls).toEqual(['info', 'simulate', 'review']);
    expect(f.bound).toEqual([]); expect(f.signing).not.toHaveBeenCalled();
  });
});
