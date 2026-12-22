// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-WALLET-PARITY-MASTER-001 (P11): the durable worker and the page observe the same run, so every run store follows one rule, whichever wallet
 * signed it. The page's own follow outlasts a read that did not answer; once it ended (or after a reload) the durable record is re-read while the page is
 * visible, until it is final; an older answer never replaces a newer one; and following never asks a wallet or sends anything. The stores are the real
 * ones; the server's answers are scripted. (The single-network EVM swap has its own suite against the real service: public-swap-follow.test.tsx.)
 */
import type { ComponentType, ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HookHarness } from '../test-utils/hook-harness';
import { HELD_FOLLOW_MS, OBSERVATION_DELAYS_MS } from '../domain/observation-schedule';

type Answer = { ok: true; value: unknown } | { ok: false; code: string };
type Shown = { id: string; verdict: string } | null;
const f = vi.hoisted(() => ({ workflow: { schemaVersion: '1.0.0', workflowId: 'workflow-follow', revision: 1, nodes: [], resourceEdges: [] } as Record<string, unknown>,
  durable: null as unknown, observes: [] as { ok: boolean; value?: unknown; code?: string }[], calls: { observe: 0, status: 0, other: [] as string[] } }));
vi.mock('react', async original => ({ ...await original<typeof import('react')>(), ...(await import('../test-utils/hook-harness')).hookMocks }));
vi.mock('../domain/settlement-sync', async original => ({ ...await original<typeof import('../domain/settlement-sync')>(), SETTLEMENT_SYNC_MS: 5 }));
vi.mock('../domain/observation-schedule', async original => {
  const real = await original<typeof import('../domain/observation-schedule')>();
  return { ...real, observeUntilSettled: <T,>(observe: () => Promise<T>, settled: (value: T) => boolean, options: object = {}) =>
    real.observeUntilSettled(observe, settled, { ...options, sleep: () => new Promise(resolve => setTimeout(resolve, 0)) }) };
});
vi.mock('../components/wallet-selector', () => ({ useWalletSelector: () => ({ open: false, choose: async () => null }) }));
vi.mock('./capability-snapshot', () => ({ deploymentCapability: async () => ({ ok: false, code: 'UNUSED' }) }));
vi.mock('./build009-wallet-store', () => ({ useBuild009Wallet: () => ({ session: async () => null, connect: async () => null }), injected: () => null }));
vi.mock('./workflow-store', () => {
  // One stable value, as the real provider's: the recovery effects depend on these two functions.
  const value = { state: { workflow: f.workflow }, runtimeWorkflow: f.workflow, stagedPosition: null, sequenceRestore: null, newWorkflow: false, context: null, restoreLiquidityCanvas: () => undefined, trackCanvasRestoration: <T,>(read: T) => read };
  return { useWorkflow: () => value };
});
/** Every server action of a run flow: its status and observation are scripted, and any other one is recorded (none may be called here). */
const { actions } = vi.hoisted(() => ({ actions: (names: readonly string[]) => Object.fromEntries(names.map(name => [name, async (): Promise<unknown> => {
  if (/Status$/.test(name)) { f.calls.status++; return { ok: true, value: f.durable }; }
  if (/Observe$/.test(name)) { f.calls.observe++; return f.observes.shift() ?? { ok: true, value: f.durable }; }
  if (/Info$|Capability|Capabilities$|Positions$|Price$/.test(name)) return { ok: false, code: 'UNUSED' };
  f.calls.other.push(name); return { ok: false, code: 'UNUSED' };
}])) }));
const { flow } = vi.hoisted(() => ({ flow: (method: string) => {
  if (method === 'status') { f.calls.status++; return { ok: true, value: f.durable }; }
  if (method === 'observe') { f.calls.observe++; return f.observes.shift() ?? { ok: true, value: f.durable }; }
  f.calls.other.push(method); return { ok: false, code: 'UNUSED' };
} }));
const names = (prefix: string) => ['Info', 'Simulate', 'Review', 'Invalidate', 'Begin', 'WalletFailure', 'Submit', 'Observe', 'Status', 'Positions', 'Price', 'Refresh', 'Report', 'Handoff', 'WalletTrace', 'RecoverReview', 'Capabilities'].map(name => prefix + name);
vi.mock('../app/jupiter-action', () => actions(names('jupiter')));
vi.mock('../app/solana-devnet-action', () => actions(names('solanaDevnet')));
vi.mock('../app/solana-transfer-action', () => actions(names('solanaTransfer')));
vi.mock('../app/transfer-message-action', () => actions(['attachTransferMessage', 'confirmTransferMessage']));
vi.mock('../app/solana-liquidity-action', () => actions(names('solanaLiquidity')));
vi.mock('../app/solana-mainnet-liquidity-action', () => actions(names('solanaMainnetLiquidity')));
vi.mock('../app/supply-action', () => actions(names('supply')));
vi.mock('../app/uniswap-liquidity-action', () => actions([...names('uniswapLiquidity'), ...names('uniswapPosition')]));
vi.mock('../app/solana-lending-action', () => ({ solanaLendingCall: async (_protocol: string, method: string) => flow(method), readSolanaLendingPositionsAction: async () => ({ ok: false, code: 'UNUSED' }) }));
vi.mock('../app/jupiter-perps-action', () => ({ jupiterPerpsCall: async (method: string) => flow(method), readJupiterPerpsPositionsAction: async () => ({ ok: false, code: 'UNUSED' }) }));

const [jupiter, transfer, liquidity, lending, perps, supply, uniLiquidity, uniPosition] = await Promise.all([import('./jupiter-store'), import('./solana-transfer-store'), import('./solana-liquidity-store'),
  import('./solana-lending-store'), import('./jupiter-perps-store'), import('./supply-store'), import('./uniswap-liquidity-store'), import('./uniswap-position-store')]);
type Store = { record: Shown; error: string | null; busy: boolean; observe(): Promise<void> | void };
type Case = { readonly name: string; readonly key: string; readonly id: string; readonly Provider: ComponentType<{ children: ReactNode }>; readonly use: () => unknown; readonly many: boolean;
  /** Whether a recovered pending run is followed without a click (the others are observed by the worker and re-read here). */ readonly follows: boolean };
const RUN = 'a'.repeat(32);
const CASES: readonly Case[] = [
  { name: 'Jupiter swap', key: 'gryloo:build014:jupiter', id: `jupiter-${RUN}`, Provider: ({ children }) => children, use: jupiter.useJupiter, many: false, follows: true },
  { name: 'Solana transfer', key: 'flofi:solana-transfer', id: `soltx-${RUN}`, Provider: transfer.SolanaTransferProvider, use: transfer.useSolanaTransfer, many: false, follows: false },
  { name: 'Orca position', key: 'gryloo:build015:orca-liquidity', id: `orcalp-${RUN}`, Provider: liquidity.SolanaLiquidityProvider, use: liquidity.useSolanaLiquidity, many: false, follows: false },
  { name: 'Kamino lending', key: 'flofi:solana-lending', id: `kamino-${RUN}`, Provider: lending.SolanaLendingProvider, use: lending.useSolanaLending, many: false, follows: false },
  { name: 'Jupiter Perps', key: 'flofi:jupiter-perps', id: `jperp-${RUN}`, Provider: perps.JupiterPerpsProvider, use: perps.useJupiterPerps, many: false, follows: false },
  { name: 'Aave', key: 'gryloo:build012a:supply', id: `baave-${RUN}`, Provider: supply.SupplyProvider, use: supply.useSupply, many: true, follows: true },
  { name: 'Uniswap v3 new position', key: 'flofi:uniswap-liquidity:run', id: `balp-${RUN}`, Provider: uniLiquidity.UniswapLiquidityProvider, use: uniLiquidity.useUniswapLiquidity, many: true, follows: false },
  { name: 'Uniswap v3 position management', key: 'flofi:uniswap-position:run', id: `balp-${RUN}`, Provider: uniPosition.UniswapPositionProvider, use: uniPosition.useUniswapPosition, many: true, follows: false },
];
/** One submitted request of the run in `state`; the journal grows with every durable change, as every flow's own does. */
const record = (run: Case, state: string, verdict: string, entries: number) => {
  const attempt = { step: run.many ? 'SUPPLY' : 'SWAP', state, signature: 'S'.repeat(88), transactionHash: '0x' + 'ab'.repeat(32), reconciled: verdict === 'RECONCILED', prepared: {} };
  const review = { workflow: f.workflow, chain: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp', cluster: 'mainnet-beta', chainId: 'eip155:8453', owner: 'OWNER', commitment: 'c', operation: 'OPEN', partBps: null };
  return { id: run.id, workflow: f.workflow, review, authorization: 'c', verdict, error: null, evidence: null, observations: [], journal: { entries: Array.from({ length: entries }, () => ({})) },
    ...run.many ? { attempts: [attempt], owner: 'OWNER' } : { attempt } };
};
let host: HookHarness, store: Store, storage: Map<string, string>, page: EventTarget & { visibilityState: string };
const mount = (run: Case) => {
  function Probe() { store = run.use() as Store; return null; }
  const read = () => host.render(() => renderToStaticMarkup(<jupiter.JupiterProvider><run.Provider><Probe/></run.Provider></jupiter.JupiterProvider>));
  return async (condition: () => boolean) => {
    const deadline = Date.now() + 4_000; read();
    while (!condition() && Date.now() < deadline) { await new Promise(resolve => setTimeout(resolve, 2)); read(); }
    expect(condition()).toBe(true);
  };
};
const lost = (count: number, code = 'CLOUD_RUNTIME_UNAVAILABLE'): Answer[] => Array.from({ length: count }, () => ({ ok: false, code }));
beforeEach(() => {
  host = new HookHarness(); storage = new Map(); page = Object.assign(new EventTarget(), { visibilityState: 'visible' });
  f.observes = []; f.calls = { observe: 0, status: 0, other: [] };
  const localStorage = { getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => { storage.set(key, value); }, removeItem: (key: string) => { storage.delete(key); } };
  vi.stubGlobal('localStorage', localStorage); vi.stubGlobal('document', page);
  vi.stubGlobal('window', Object.assign(new EventTarget(), { localStorage, setTimeout, clearTimeout, setInterval, clearInterval }));
});
afterEach(() => { host.unmount(); vi.unstubAllGlobals(); });

describe.each(CASES)('P11 $name', run => {
  it('ends on the durable record by itself once the page’s own follow is over, then stops reading', async () => {
    page.visibilityState = 'hidden';
    f.durable = record(run, 'PENDING', 'PENDING', 3); f.observes = lost(OBSERVATION_DELAYS_MS.length + 1);
    storage.set(run.key, JSON.stringify({ id: run.id, network: 'Solana' }));
    const until = mount(run); await until(() => store.record !== null && (!run.follows || f.observes.length === 0));
    // The worker recorded the result meanwhile: nothing is shown while the tab is hidden, and all of it once the page is back in front.
    f.durable = record(run, 'CONFIRMED', 'RECONCILED', 5);
    const before = f.calls.status; await new Promise(resolve => setTimeout(resolve, 20)); expect(f.calls.status).toBe(before);
    page.visibilityState = 'visible'; page.dispatchEvent(new Event('visibilitychange'));
    await until(() => store.record?.verdict === 'RECONCILED');
    expect(store.record).toBe(f.durable); expect(store.error).toBeNull();
    const reads = f.calls.status; await new Promise(resolve => setTimeout(resolve, 25)); await until(() => true);
    expect(f.calls.status).toBe(reads);
    // Reads only: nothing was simulated, begun, submitted or reported, and the page observed only through its own follow.
    expect(f.calls.other).toEqual([]); expect(f.calls.observe).toBe(run.follows ? OBSERVATION_DELAYS_MS.length + 1 : 0);
  });
  it('"Check status" outlasts reads that did not answer and a run the worker holds; a failure keeps the request shown as pending', async () => {
    page.visibilityState = 'hidden';
    f.durable = record(run, 'PENDING', 'PENDING', 3); f.observes = lost(OBSERVATION_DELAYS_MS.length + 1);
    storage.set(run.key, JSON.stringify({ id: run.id, network: 'Solana' }));
    const until = mount(run); await until(() => store.record !== null && !store.busy && (!run.follows || f.observes.length === 0));
    expect(store.record).toMatchObject({ verdict: 'PENDING' });
    // One check of an EVM request is a single observation, and a Jupiter swap's check starts with one (their own contracts); the others follow to the end.
    const pending: Answer = { ok: true, value: record(run, 'PENDING', 'PENDING', 4) }, unanswered = [...lost(1, 'EXECUTION_BUSY'), ...lost(1)];
    f.observes = run.many ? [] : run.name === 'Jupiter swap' ? [pending, ...unanswered] : [...unanswered, pending];
    const final = record(run, 'CONFIRMED', 'RECONCILED', 6); f.durable = final;
    void store.observe(); await until(() => store.record?.verdict === 'RECONCILED' && !store.busy);
    expect(store.record).toBe(final); expect(store.error).toBeNull(); expect(f.calls.other).toEqual([]);
  });
  it('a late, older answer never replaces the record shown', async () => {
    f.durable = record(run, 'PENDING', 'PENDING', 6); f.observes = lost(OBSERVATION_DELAYS_MS.length + 1);
    storage.set(run.key, JSON.stringify({ id: run.id, network: 'Solana' }));
    const until = mount(run); await until(() => store.record !== null && (!run.follows || f.observes.length === 0));
    const shown = store.record; f.durable = record(run, 'SUBMITTING', 'PENDING', 4);
    const reads = f.calls.status; await until(() => f.calls.status > reads + 1);
    expect(store.record).toBe(shown);
  });
});

describe.each(CASES.filter(run => ['Solana transfer', 'Orca position'].includes(run.name)))('P11 $name', run => {
  it('"Check status" holds the card for one minute at most; the durable record is read again after it', async () => {
    page.visibilityState = 'hidden'; f.durable = record(run, 'PENDING', 'PENDING', 3);
    storage.set(run.key, JSON.stringify({ id: run.id, network: 'Solana' }));
    const until = mount(run); await until(() => store.record !== null && !store.busy);
    const now = Date.now.bind(Date), clock = vi.spyOn(Date, 'now'); let passed = 0; clock.mockImplementation(() => now() + passed);
    try {
      const pending = record(run, 'PENDING', 'PENDING', 4);
      f.observes = [{ ok: true, get value() { passed = HELD_FOLLOW_MS; return pending; } }];
      await store.observe(); await until(() => !store.busy);
      expect(f.calls.observe).toBe(1); expect(store.error).toBeNull(); expect(store.record).toMatchObject({ verdict: 'PENDING' });
      f.durable = record(run, 'CONFIRMED', 'RECONCILED', 6); page.visibilityState = 'visible'; page.dispatchEvent(new Event('visibilitychange'));
      await until(() => store.record?.verdict === 'RECONCILED'); expect(f.calls.observe).toBe(1);
    } finally { clock.mockRestore(); }
  });
});

describe.each(CASES.filter(run => run.name.startsWith('Uniswap')))('P11 $name', run => {
  it('a re-read without a hash keeps the one only this browser holds', async () => {
    const pointer = { id: run.id, hash: '0x' + 'cd'.repeat(32) };
    const unheard = (entries: number) => { const value = record(run, 'SUBMITTING', 'PENDING', entries) as { attempts?: readonly object[] }; return { ...value, attempts: [{ ...value.attempts![0]!, transactionHash: null }] }; };
    // The report of the saved hash does not reach the server either (every report is refused here).
    storage.set(run.key, JSON.stringify(pointer)); f.durable = unheard(3);
    const until = mount(run); await until(() => store.record !== null);
    f.durable = unheard(5); await until(() => store.record === f.durable);
    expect(JSON.parse(storage.get(run.key)!)).toEqual(pointer);
  });
});
