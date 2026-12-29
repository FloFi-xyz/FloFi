// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: the browser runtime of a Kamino Lend / Jupiter Lend step against the real coordinators on MOCKED
 * closed-replay chains (the compiler's in-memory Kamino and Jupiter Lend chains; the server action is replaced by an in-process dispatch). It
 * proves the order simulate → accepted Review → begin (PREPARED) → ONE wallet signature of the reviewed bytes → submit → observe, that nothing is
 * signed without an accepted Review, that the wallet must be the reviewed owner on the reviewed cluster, that a refusal records "not submitted",
 * and that the protocol comes from the node. No public network, no real wallet.
 */
import { mkdtemp } from 'node:fs/promises';
import { solanaLendingCall as probeSolanaLendingCall } from '../app/solana-lending-action';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { JUPITER_LEND_MAINNET, KAMINO_LEND_MAINNET, SOLANA_MAINNET_TOKENS } from '@defi-workflow-engine/action-registry';
import { createMockedJupiterLendChain, createMockedKaminoChain, createMockedSolanaWallet } from '@defi-workflow-engine/reference-compiler';
import type { SemanticWorkflow } from '@defi-workflow-engine/workflow-contracts';
import { HookHarness } from '../test-utils/hook-harness';
import { createSolanaLendingWorkflowNode, type SolanaLendingInput } from '../domain/solana-lending-authoring';
import { createSolanaLendingService, type SolanaLendingService } from '../server/solana-lending-service';

// BUILD-FLOFI-PRODUCT-FIX-004 (P02): the page's capability snapshot asks the (mocked) action itself, on every call, as the store's own probe did.
vi.mock('./capability-snapshot', () => ({ deploymentCapability: (key: string) => key === 'kaminoLendInfo' || key === 'jupiterLendInfo' ? probeSolanaLendingCall(key === 'kaminoLendInfo' ? 'kamino-lend' : 'jupiter-lend', 'info', []) : Promise.reject(new Error('CAPABILITY_UNAVAILABLE')) }));
vi.mock('react', async original => ({ ...await original<typeof import('react')>(), ...(await import('../test-utils/hook-harness')).hookMocks }));
type Wallet = ReturnType<typeof createMockedSolanaWallet>;
const f = vi.hoisted(() => ({ workflow: null as unknown, session: null as unknown, services: {} as Record<string, unknown>, enabled: true, calls: [] as [string, string][],
  /** Protocols whose flow is off on this deployment (`info` refused with the DISABLED code). */ off: [] as string[],
  signed: [] as { prefix: string; unsigned: string }[], wallet: null as unknown, reject: false, forgotten: 0,
  /** `lost`: the server processed the submit but its answer never arrived; `unreached`: the call failed before the server saw it. */
  submit: 'normal' as 'normal' | 'lost' | 'unreached', signError: null as Error | null, gate: null as Promise<void> | null, floFi: null as unknown,
  /** Every signing context the store named, and how many signatures had been asked for by then. */ bound: [] as { target: unknown; context: unknown; signed: number }[] }));
vi.mock('./workflow-store', () => ({ useWorkflow: () => ({ runtimeWorkflow: f.workflow, state: { workflow: f.workflow } }) }));
vi.mock('./jupiter-store', () => ({ useJupiter: () => ({ session: f.session, connect: async () => f.session }) }));
vi.mock('./solana-lending-reads', () => ({ forgetSolanaLendingMarkets: () => { f.forgotten += 1; } }));
vi.mock('../wallet/flofi-wallet-channel', () => ({ bindFloFiSigning: (target: unknown, context: unknown) => { f.bound.push({ target, context, signed: f.signed.length }); },
  isFloFiSigningTarget: (target: unknown) => target !== null && target === f.floFi }));
vi.mock('../wallet/solana-wallet', () => ({
  signWithSolanaWallet: async (_session: unknown, unsigned: string, prefix: string, assertCurrent?: () => void) => {
    f.signed.push({ prefix, unsigned }); assertCurrent?.();
    if (f.gate) await f.gate;
    if (f.signError) throw f.signError;
    if (f.reject) throw Object.assign(new Error('User rejected the request'), { code: 4001 });
    return (f.wallet as Wallet).sign(unsigned);
  } }));
vi.mock('../app/solana-lending-action', () => ({
  solanaLendingCall: async (protocol: string, method: string, args: unknown[]) => {
    f.calls.push([protocol, method]);
    if (method === 'info') return f.off.includes(protocol) ? { ok: false, code: protocol === 'kamino-lend' ? 'KAMINO_LENDING_PUBLIC_MAINNET_NOT_ENABLED' : 'JUPITER_LEND_PUBLIC_MAINNET_NOT_ENABLED' }
      : { ok: true, value: { executionEnabled: f.enabled } };
    const service = f.services[protocol] as SolanaLendingService | undefined;
    if (!service) return { ok: false, code: `${protocol === 'kamino-lend' ? 'KAMINO_LEND' : 'JUPITER_LEND'}_SERVICE_UNAVAILABLE` };
    const a = args as [string, string, SemanticWorkflow];
    if (method === 'submit' && f.submit === 'unreached') throw new Error('fetch failed');
    try {
      const value = method === 'simulate' ? await service.simulate(a[0], a[1]) : method === 'review' ? await service.review(a[0], a[1], a[2])
        : method === 'invalidate' ? await service.invalidate(a[0]) : method === 'begin' ? await service.begin(a[0], a[1], a[2])
        : method === 'walletFailure' ? await service.walletFailure(a[0], a[1] as never) : method === 'submit' ? await service.submit(a[0], a[1])
        : method === 'observe' ? await service.observe(a[0]) : method === 'status' ? await service.load(a[0]) : null;
      if (method === 'submit' && f.submit === 'lost') return { ok: false, code: 'CLOUD_RUNTIME_UNAVAILABLE' };
      return { ok: true, value };
    } catch (cause) { return { ok: false, code: (cause as Error).message }; }
  },
  readSolanaLendingMarketsAction: async () => ({ ok: false, code: 'UNUSED' }),
  readSolanaLendingPositionsAction: async (owner: string) => {
    f.calls.push(['*', 'positions']);
    const service = (f.services['jupiter-lend'] ?? f.services['kamino-lend']) as SolanaLendingService | undefined;
    return service ? { ok: true, value: await service.positions(owner) } : { ok: false, code: 'UNUSED' };
  } }));
const { SolanaLendingProvider, useSolanaLending, solanaLendingProtocolOfRun } = await import('./solana-lending-store');

const NOW = Date.parse('2026-11-29T04:00:00.000Z'), USDC = SOLANA_MAINNET_TOKENS.USDC.mint;
const workflowOf = (input: SolanaLendingInput, revision = 1): SemanticWorkflow =>
  ({ schemaVersion: '1.0.0', workflowId: 'workflow-lending-store', revision, resourceEdges: [], nodes: [createSolanaLendingWorkflowNode('node-001', input)] });
let host: HookHarness, store: ReturnType<typeof useSolanaLending>, storage: Map<string, string>;
function Probe() { store = useSolanaLending(); return null; }
const read = () => host.render(() => renderToStaticMarkup(<SolanaLendingProvider><Probe/></SolanaLendingProvider>));
async function settle() { for (let i = 0; i < 30; i++) { await new Promise(resolve => setTimeout(resolve, 0)); read(); } }
async function act(action: () => Promise<void>) { const done = action(); await settle(); await done; await settle(); }
/** Waits (bounded) for an effect-driven or not-awaited change to show, so a loaded machine never turns a slow file journal into a failure. */
async function until(condition: () => boolean, ms = 10_000) {
  const deadline = Date.now() + ms;
  while (!condition() && Date.now() < deadline) { await new Promise(resolve => setTimeout(resolve, 5)); read(); }
  await settle();
}
async function kamino() {
  const chain = createMockedKaminoChain(), wallet = createMockedSolanaWallet();
  chain.fundWallet(wallet.owner, 5_000_000_000n); chain.fundToken(wallet.owner, USDC, 100_000_000n);
  const dir = await mkdtemp(join(tmpdir(), 'flofi-lending-store-'));
  f.services['kamino-lend'] = createSolanaLendingService({ profile: KAMINO_LEND_MAINNET, rpc: chain.rpc, journalDir: dir, provenance: 'MOCKED', executionEnabled: true, now: () => NOW });
  return { chain, wallet };
}
const sessionOf = (wallet: Wallet, chain = 'solana:mainnet') => ({ chain, wallet: { name: 'Mocked' }, account: { address: wallet.owner, chains: [chain], features: [] } });

beforeEach(() => {
  host = new HookHarness(); storage = new Map(); f.services = {}; f.calls = []; f.signed = []; f.reject = false; f.enabled = true; f.forgotten = 0; f.off = [];
  f.submit = 'normal'; f.signError = null; f.gate = null; f.floFi = null; f.bound = [];
  vi.stubGlobal('window', { localStorage: { getItem: (k: string) => storage.get(k) ?? null, setItem: (k: string, v: string) => { storage.set(k, v); } } });
});
afterEach(() => { host.unmount(); vi.unstubAllGlobals(); });

describe('Solana lending store (MOCKED closed replay)', () => {
  it('names the protocol of a run by its id namespace only', () => {
    expect(solanaLendingProtocolOfRun('kamino-' + 'a'.repeat(32))).toBe('kamino-lend');
    expect(solanaLendingProtocolOfRun('jlend-' + 'a'.repeat(32))).toBe('jupiter-lend');
    expect(solanaLendingProtocolOfRun('jupiter-' + 'a'.repeat(32))).toBeNull();
  });

  it('Kamino Lend supply: nothing is signed before the accepted Review; then ONE signature of the reviewed bytes, one broadcast, reconciled MOCKED evidence', async () => {
    const { chain, wallet } = await kamino();
    f.wallet = wallet; f.session = sessionOf(wallet); f.workflow = workflowOf({ protocol: 'kamino-lend', action: 'supply', marketId: 'kamino-main-usdc', amount: '10' });
    read(); await settle();
    expect(store).toMatchObject({ protocol: 'kamino-lend', network: 'Solana', walletChain: 'solana:mainnet', executionEnabled: true, owner: wallet.owner, record: null });
    await act(() => store.simulate());
    expect(store.error).toBeNull();
    expect(store.record).toMatchObject({ protocol: 'kamino-lend', operation: 'supply', provenance: 'MOCKED', authorization: null, attempt: null });
    expect(store.record!.id).toMatch(/^kamino-[a-f0-9]{32}$/);
    // Execute before the owner accepted the Review: refused, the wallet is never asked.
    await act(() => store.execute());
    expect(store.error).toBe('KAMINO_LEND_REVIEW_REQUIRED'); expect(f.signed).toHaveLength(0);
    await act(() => store.review());
    expect(store.record!.authorization).toBe(store.record!.review.commitment);
    await act(() => store.execute());
    expect(store.error).toBeNull();
    expect(f.signed).toEqual([{ prefix: 'KAMINO_LEND', unsigned: store.record!.review.unsignedTransaction }]);
    expect(chain.state.sent).toHaveLength(1);
    expect(store.record).toMatchObject({ verdict: 'RECONCILED', evidenceClass: 'MOCKED', attempt: { state: 'CONFIRMED', reconciled: true } });
    expect(store.record!.spentAmounts).toEqual([{ asset: `${KAMINO_LEND_MAINNET.chain}/token:${USDC}`, amount: expect.stringMatching(/^\d+$/) }]);
    // Begin, sign, submit, observe — in that order, each once; the card reads are refreshed after the owner's own reconciled operation.
    expect(f.calls.filter(([, method]) => method !== 'info').map(([, method]) => method)).toEqual(['simulate', 'review', 'begin', 'submit', 'observe']);
    expect(f.forgotten).toBe(1);
    expect(JSON.parse(storage.get('flofi:solana-lending')!)).toEqual({ id: store.record!.id });
  });

  it('the reviewed owner on the reviewed cluster only: another account or cluster is refused before any attempt exists', async () => {
    const { chain, wallet } = await kamino();
    f.wallet = wallet; f.session = sessionOf(wallet); f.workflow = workflowOf({ protocol: 'kamino-lend', action: 'supply', marketId: 'kamino-main-usdc', amount: '5' });
    read(); await settle();
    await act(() => store.simulate()); await act(() => store.review());
    const other = createMockedSolanaWallet();
    f.session = sessionOf(other); read();
    await act(() => store.execute());
    expect(store.error).toBe('KAMINO_LEND_WRONG_OWNER');
    f.session = sessionOf(wallet, 'solana:devnet'); read();
    await act(() => store.execute());
    expect(store.error).toBe('KAMINO_LEND_WRONG_CLUSTER');
    expect(f.signed).toHaveLength(0); expect(chain.state.sent).toHaveLength(0);
    expect(store.record!.attempt).toBeNull();
    // A session on another cluster is not this flow's owner: nothing is simulated for it either.
    await act(() => store.simulate());
    expect(store.error).toBe('KAMINO_LEND_SOLANA_WALLET_SELECTION_REQUIRED');
  });

  it('a wallet refusal records that nothing was sent (CANCELLED, not submitted); nothing is broadcast or retried', async () => {
    const { chain, wallet } = await kamino();
    f.wallet = wallet; f.session = sessionOf(wallet); f.reject = true;
    f.workflow = workflowOf({ protocol: 'kamino-lend', action: 'supply', marketId: 'kamino-main-usdc', amount: '5' });
    read(); await settle();
    await act(() => store.simulate()); await act(() => store.review()); await act(() => store.execute());
    expect(store.error).toBe('KAMINO_LEND_WALLET_REJECTED');
    expect(store.record).toMatchObject({ notSubmitted: true, attempt: { state: 'CANCELLED', signature: null }, walletDiagnostic: { stage: 'SIGN', code: 'KAMINO_LEND_WALLET_REJECTED' } });
    expect(chain.state.sent).toHaveLength(0); expect(f.signed).toHaveLength(1);
  });

  it('per-protocol availability for a sequence: unknown until the flow answers; a flow that is off, or live without owner execution, is not served', async () => {
    f.workflow = workflowOf({ protocol: 'kamino-lend', action: 'supply', marketId: 'kamino-main-usdc', amount: '5' });
    f.off = ['jupiter-lend'];
    read();
    // Before `info` answers, availability is unknown (a sequence waits), never "not available".
    expect([store.availabilityKnown('kamino-lend'), store.availabilityKnown('jupiter-lend')]).toEqual([false, false]);
    expect([store.served('kamino-lend'), store.served('jupiter-lend')]).toEqual([false, false]);
    await settle();
    expect([store.availabilityKnown('kamino-lend'), store.availabilityKnown('jupiter-lend')]).toEqual([true, true]);
    // Kamino Lend on with owner execution: served. Jupiter Lend off here (its DISABLED code): known, not served.
    expect([store.served('kamino-lend'), store.served('jupiter-lend')]).toEqual([true, false]);
    // Live without the owner-execution approval (read-only Simulate / Review): not served for a sequence either.
    host.unmount(); host = new HookHarness(); f.off = []; f.enabled = false;
    read(); await settle();
    expect([store.availabilityKnown('kamino-lend'), store.served('kamino-lend'), store.served('jupiter-lend')]).toEqual([true, false, false]);
    expect(f.calls.filter(([, method]) => method !== 'info')).toEqual([]);
  });

  it('owner execution off on this deployment: Execute refuses before begin; the Review stays read-only', async () => {
    const { wallet } = await kamino();
    f.enabled = false; f.wallet = wallet; f.session = sessionOf(wallet);
    f.workflow = workflowOf({ protocol: 'kamino-lend', action: 'supply', marketId: 'kamino-main-usdc', amount: '5' });
    read(); await settle();
    await act(() => store.simulate()); await act(() => store.review()); await act(() => store.execute());
    expect(store.error).toBe('KAMINO_LEND_MAINNET_EXECUTION_NOT_ENABLED');
    expect(f.calls.some(([, method]) => method === 'begin')).toBe(false); expect(f.signed).toHaveLength(0);
  });

  it('a semantic edit after Review retires the run and invalidates its authorization (the server keeps it observable)', async () => {
    const { wallet } = await kamino();
    f.wallet = wallet; f.session = sessionOf(wallet);
    f.workflow = workflowOf({ protocol: 'kamino-lend', action: 'supply', marketId: 'kamino-main-usdc', amount: '5' });
    read(); await settle();
    await act(() => store.simulate()); await act(() => store.review());
    f.workflow = workflowOf({ protocol: 'kamino-lend', action: 'supply', marketId: 'kamino-main-usdc', amount: '6' }, 2);
    read(); await until(() => store.record?.authorization === null);
    expect(store.retired).toBe(true);
    expect(f.calls.some(([, method]) => method === 'invalidate')).toBe(true);
    expect(store.record!.authorization).toBeNull();
  });

  it('a Jupiter Lend node runs through the Jupiter Lend flow (never Kamino Lend, never the Jupiter swap)', async () => {
    const chain = createMockedJupiterLendChain({ nowSeconds: Math.floor(NOW / 1000) }), wallet = createMockedSolanaWallet();
    chain.fundWallet(wallet.owner, 10_000_000_000n); chain.fundToken(wallet.owner, USDC, 100_000_000n);
    const dir = await mkdtemp(join(tmpdir(), 'flofi-lending-store-jl-'));
    f.services['jupiter-lend'] = createSolanaLendingService({ profile: JUPITER_LEND_MAINNET, rpc: chain.rpc, journalDir: dir, provenance: 'MOCKED', executionEnabled: true,
      ports: chain.ports, now: () => Number(chain.state.now) * 1000 });
    f.wallet = wallet; f.session = sessionOf(wallet); f.workflow = workflowOf({ protocol: 'jupiter-lend', action: 'supply', marketId: 'jupiter-lend-earn-usdc', amount: '10' });
    read(); await settle();
    expect(store.protocol).toBe('jupiter-lend');
    await act(() => store.simulate()); await act(() => store.review()); await act(() => store.execute());
    expect(store.error).toBeNull();
    expect(store.record!.id).toMatch(/^jlend-[a-f0-9]{32}$/);
    expect(f.signed.map(entry => entry.prefix)).toEqual(['JUPITER_LEND']);
    expect(store.record).toMatchObject({ verdict: 'RECONCILED', evidenceClass: 'MOCKED' });
    expect(new Set(f.calls.filter(([, method]) => method !== 'info').map(([protocol]) => protocol))).toEqual(new Set(['jupiter-lend']));
  });

  it('a submit whose answer was lost: the durable record is adopted and observed until it settles; never shown as PREPARED, never resent', async () => {
    const { chain, wallet } = await kamino();
    f.wallet = wallet; f.session = sessionOf(wallet); f.submit = 'lost';
    f.workflow = workflowOf({ protocol: 'kamino-lend', action: 'supply', marketId: 'kamino-main-usdc', amount: '5' });
    read(); await settle();
    await act(() => store.simulate()); await act(() => store.review()); await act(() => store.execute());
    expect(store.error).toBe('CLOUD_RUNTIME_UNAVAILABLE');
    expect(store.record).toMatchObject({ verdict: 'RECONCILED', attempt: { state: 'CONFIRMED' } });
    expect(f.calls.filter(([, method]) => method !== 'info').map(([, method]) => method)).toEqual(['simulate', 'review', 'begin', 'submit', 'status', 'observe']);
    expect(chain.state.sent).toHaveLength(1); expect(f.signed).toHaveLength(1);
  });

  it('a submit that never reached the server: the PREPARED attempt is closed as not submitted (observed once), so nothing is ever sent from it', async () => {
    const { chain, wallet } = await kamino();
    f.wallet = wallet; f.session = sessionOf(wallet); f.submit = 'unreached';
    f.workflow = workflowOf({ protocol: 'kamino-lend', action: 'supply', marketId: 'kamino-main-usdc', amount: '5' });
    read(); await settle();
    await act(() => store.simulate()); await act(() => store.review()); await act(() => store.execute());
    expect(store.error).toBe('SOLANA_LENDING_OPERATION_FAILED');
    expect(store.record).toMatchObject({ notSubmitted: true, attempt: { state: 'CANCELLED', signature: null }, error: 'KAMINO_LEND_WALLET_NOT_SUBMITTED' });
    expect(store.submitAttempted).toBe(false);
    expect(f.calls.filter(([, method]) => method !== 'info').map(([, method]) => method)).toEqual(['simulate', 'review', 'begin', 'submit', 'status', 'observe']);
    // A late copy of that submit is refused: the attempt is no longer PREPARED.
    f.submit = 'normal';
    await expect((f.services['kamino-lend'] as SolanaLendingService).submit(store.record!.id, wallet.sign(store.record!.review.unsignedTransaction)))
      .rejects.toThrow('KAMINO_LEND_WALLET_HANDOFF_NOT_AUTHORIZED');
    expect(chain.state.sent).toHaveLength(0);
  });

  it('a submit with no server answer at all (status and observe unreachable) is shown as attempted, never as merely prepared', async () => {
    const { chain, wallet } = await kamino();
    f.wallet = wallet; f.session = sessionOf(wallet); f.submit = 'unreached';
    f.workflow = workflowOf({ protocol: 'kamino-lend', action: 'supply', marketId: 'kamino-main-usdc', amount: '5' });
    read(); await settle();
    await act(() => store.simulate()); await act(() => store.review());
    const service = f.services['kamino-lend'] as SolanaLendingService;
    // The server becomes unreachable right after the wallet answered.
    f.services['kamino-lend'] = { ...service, submit: service.submit, load: () => Promise.reject(new Error('fetch failed')), observe: () => Promise.reject(new Error('fetch failed')) };
    await act(() => store.execute());
    expect(store.record!.attempt?.state).toBe('PREPARED');
    expect(store.submitAttempted).toBe(true);
    // Once the server answers again, Observe settles it from the durable record (closed as not submitted: nothing was sent).
    f.services['kamino-lend'] = service;
    await act(() => store.observe());
    expect(store.record).toMatchObject({ notSubmitted: true, attempt: { state: 'CANCELLED' } });
    expect(store.submitAttempted).toBe(false);
    expect(chain.state.sent).toHaveLength(0);
  });

  it('P05: FloFi Wallet signs the reviewed run it is told about, right before its one request; a FloFi Wallet refusal while signing keeps its own code', async () => {
    const { chain, wallet } = await kamino();
    f.wallet = wallet; f.session = sessionOf(wallet); f.floFi = (f.session as { wallet: unknown }).wallet;
    f.workflow = workflowOf({ protocol: 'kamino-lend', action: 'supply', marketId: 'kamino-main-usdc', amount: '5' });
    read(); await settle();
    await act(() => store.simulate()); await act(() => store.review()); await act(() => store.execute());
    await until(() => store.record?.verdict === 'RECONCILED');
    expect(store.error).toBeNull();
    // One context, named before the one signature, for this wallet and this run; the signed run is submitted and reconciled as for any wallet.
    expect(f.bound).toEqual([{ target: f.floFi, context: { flow: 'kamino-lending', runId: store.record!.id }, signed: 0 }]);
    expect(f.signed).toEqual([{ prefix: 'KAMINO_LEND', unsigned: store.record!.review.unsignedTransaction }]);
    expect(store.record).toMatchObject({ verdict: 'RECONCILED', attempt: { state: 'CONFIRMED' } });
    expect(chain.state.sent).toHaveLength(1);
    // A refusal of FloFi Wallet itself: the owner sees that code's sentence; the flow records its own closed wallet code and nothing is sent.
    f.signError = new Error('FLOFI_WALLET_LOCKED');
    await act(() => store.simulate()); await act(() => store.review()); await act(() => store.execute());
    expect(f.bound).toHaveLength(2);
    expect(store.error).toBe('FLOFI_WALLET_LOCKED');
    expect(store.record).toMatchObject({ notSubmitted: true, attempt: { state: 'CANCELLED' }, walletDiagnostic: { code: 'KAMINO_LEND_WALLET_SIGN_FAILED' } });
    expect(chain.state.sent).toHaveLength(1);
  });

  it('nothing financial starts while the wallet is asked to sign (Simulate, Review and Execute wait); a reconciled run is never invalidated', async () => {
    const { chain, wallet } = await kamino();
    let release!: () => void;
    f.wallet = wallet; f.session = sessionOf(wallet); f.gate = new Promise<void>(resolve => { release = resolve; });
    f.workflow = workflowOf({ protocol: 'kamino-lend', action: 'supply', marketId: 'kamino-main-usdc', amount: '5' });
    read(); await settle();
    await act(() => store.simulate()); await act(() => store.review());
    const executing = store.execute(); await until(() => store.signing);
    expect(store.signing).toBe(true);
    const before = f.calls.length;
    await store.simulate(); await store.review(); await store.execute(); await settle();
    expect(f.calls.slice(before)).toEqual([]);
    release(); await executing; await until(() => store.record?.verdict === 'RECONCILED');
    expect(store.record).toMatchObject({ verdict: 'RECONCILED' });
    expect(chain.state.sent).toHaveLength(1);
    // A later edit of the workflow retires the reconciled run on this page but never writes to it.
    f.workflow = workflowOf({ protocol: 'kamino-lend', action: 'supply', marketId: 'kamino-main-usdc', amount: '6' }, 2);
    read(); await until(() => store.retired); await new Promise(resolve => setTimeout(resolve, 50)); await settle();
    expect(store.retired).toBe(true);
    expect(f.calls.some(([, method]) => method === 'invalidate')).toBe(false);
    expect(store.record!.error).toBeNull();
  });

  it('Repay all refused for its ceiling names the ceiling the owner\'s current debt needs (read-only position read)', async () => {
    const chain = createMockedJupiterLendChain({ nowSeconds: Math.floor(NOW / 1000) }), wallet = createMockedSolanaWallet();
    chain.fundWallet(wallet.owner, 10_000_000_000n); chain.fundToken(wallet.owner, USDC, 100_000_000n);
    const dir = await mkdtemp(join(tmpdir(), 'flofi-lending-store-ceiling-'));
    const service = createSolanaLendingService({ profile: JUPITER_LEND_MAINNET, rpc: chain.rpc, journalDir: dir, provenance: 'MOCKED', executionEnabled: true,
      ports: chain.ports, now: () => Number(chain.state.now) * 1000 });
    f.services['jupiter-lend'] = service;
    // An open vault position with USDC debt (supply SOL collateral, then borrow), executed directly on the coordinator.
    for (const input of [{ action: 'supply', amount: '1' }, { action: 'borrow', amount: '20' }] as const) {
      const w = workflowOf({ protocol: 'jupiter-lend', action: input.action, marketId: 'jupiter-lend-vault-1', amount: input.amount });
      const simulated = await service.simulate(w, wallet.owner), accepted = await service.review(simulated.id, simulated.review.commitment, w);
      const begin = await service.begin(accepted.id, wallet.owner, w);
      await service.submit(accepted.id, wallet.sign(begin.unsignedTransaction)); expect((await service.observe(accepted.id)).verdict).toBe('RECONCILED');
    }
    f.wallet = wallet; f.session = sessionOf(wallet);
    f.workflow = workflowOf({ protocol: 'jupiter-lend', action: 'repay', marketId: 'jupiter-lend-vault-1', amount: '20', mode: 'FULL' });
    read(); await settle();
    await act(() => store.simulate());
    expect(store.error).toBe('JUPITER_LEND_REPAY_CEILING_INSUFFICIENT');
    expect(store.requiredCeiling).toMatchObject({ code: 'JUPITER_LEND_REPAY_CEILING_INSUFFICIENT', decimals: 6, symbol: 'USDC', units: expect.stringMatching(/^\d+$/) });
    expect(BigInt(store.requiredCeiling!.units)).toBeGreaterThan(20_000_000n);
    expect(f.calls.some(([, method]) => method === 'positions')).toBe(true);
    // The proposed ceiling is accepted by Simulate (nothing else changes).
    const raised = (Number(store.requiredCeiling!.units) / 1e6).toFixed(6);
    f.workflow = workflowOf({ protocol: 'jupiter-lend', action: 'repay', marketId: 'jupiter-lend-vault-1', amount: raised, mode: 'FULL' }, 2);
    read(); await settle();
    await act(() => store.simulate());
    expect(store.error).toBeNull(); expect(store.requiredCeiling).toBeNull();
    expect(store.record).toMatchObject({ operation: 'repay', review: { mode: 'FULL', maximumSpend: store.record!.review.amount } });
  });

  it('recovers the last run of this browser read-only from its pointer (status only, never observe or begin)', async () => {
    const { wallet } = await kamino();
    f.wallet = wallet; f.session = sessionOf(wallet);
    f.workflow = workflowOf({ protocol: 'kamino-lend', action: 'supply', marketId: 'kamino-main-usdc', amount: '5' });
    read(); await settle();
    await act(() => store.simulate());
    const id = store.record!.id;
    host.unmount(); host = new HookHarness(); f.calls = [];
    read(); await until(() => store.recovered);
    expect(store.record?.id).toBe(id); expect(store.recovered).toBe(true);
    expect(f.calls.filter(([, method]) => method !== 'info')).toEqual([['kamino-lend', 'status']]);
  });
});
