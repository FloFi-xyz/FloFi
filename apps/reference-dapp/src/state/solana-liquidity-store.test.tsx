// SPDX-License-Identifier: AGPL-3.0-only
/**
 * Post-#254 hotfix (the Uniswap pool's PR #254 fix, applied to Orca): an Orca pool step of a step-by-step sequence (Swap → Bridge → Orca Pool,
 * Bridge to Solana → Orca Pool) is simulated, reviewed and authorized ALONE, as its runtime step (`runtimeWorkflow`), never as the whole Canvas
 * (which the Orca compiler refuses with any other step in it: SOLANA_LIQUIDITY_ISOLATED_ONLY). MOCKED loopback Solana chain; no public submission.
 */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ORCA_WHIRLPOOLS_MAINNET_LIQUIDITY as mainnet, createMockedSolanaDevnetOrca, createMockedSolanaWallet, orcaLiquidityIntent } from '@defi-workflow-engine/reference-compiler';
import { baseAssetRegistry, referenceRegistry } from '@defi-workflow-engine/action-registry';
import { createReviewContext, lintWorkflow, reviewContextForChain } from '@defi-workflow-engine/reference-linter';
import type { SemanticWorkflow } from '@defi-workflow-engine/workflow-contracts';
import { deferred, HookHarness } from '../test-utils/hook-harness';
import { parseLocalCommand } from '../domain/commands';
import { editorReducer, initialEditor, type EditorState } from '../domain/editor';
import type { Workflow } from '../domain/initial-workflow';
import { stepNodeKey, stepRuntimeWorkflow, workflowSequence } from '../domain/workflow-sequence';
import { createOrcaLiquidityService, type OrcaLiquidityService } from '../server/orca-liquidity-service';
import { registerFloFiSigningTarget, takeFloFiSigning } from '../wallet/flofi-wallet-channel';

vi.mock('react', async original => ({ ...await original<typeof import('react')>(), ...(await import('../test-utils/hook-harness')).hookMocks }));
const f = vi.hoisted(() => ({
  canonical: null as unknown, runtime: null as unknown, sequenceRestore: null as unknown, service: null as unknown, owner: '', statusRecord: null as unknown,
  simulated: [] as unknown[], invalidated: [] as string[],
  // P05: the connected wallet (its Wallet Standard features sign), and the signing context bound to it at each request.
  wallet: null as unknown, bound: [] as unknown[], session: null as unknown, submits: 0,
}));
vi.mock('./workflow-store', () => ({ useWorkflow: () => ({ state: { workflow: f.canonical }, runtimeWorkflow: f.runtime, sequenceRestore: f.sequenceRestore, stagedPosition: null }) }));
vi.mock('./jupiter-store', () => ({ useJupiter: () => ({ session: f.session }) }));
// The owner's wallet: signs the exact reviewed bytes; it takes the context bound to it, as FloFi Wallet does, between the caller's two checks.
vi.mock('../wallet/solana-wallet', async original => ({ ...await original<typeof import('../wallet/solana-wallet')>(),
  signWithSolanaWallet: async (session: { wallet: { sign(unsigned: string): string | Promise<string> } }, unsigned: string, _prefix: string, assertCurrent?: () => void) => {
    assertCurrent?.(); f.bound.push(takeFloFiSigning(session.wallet)); const signed = await session.wallet.sign(unsigned); assertCurrent?.(); return signed; } }));
vi.mock('../app/solana-liquidity-action', () => {
  const off = async () => ({ ok: false as const, code: 'ORCA_LIQUIDITY_DEVNET_UNUSED' });
  return { solanaLiquidityInfo: async () => ({ ok: true, value: { executionEnabled: false } }), solanaLiquidityPrice: off, solanaLiquidityPositions: off, solanaLiquiditySimulate: off,
    solanaLiquidityReview: off, solanaLiquidityInvalidate: off, solanaLiquidityBegin: off, solanaLiquidityWalletFailure: off, solanaLiquiditySubmit: off, solanaLiquidityObserve: off,
    solanaLiquidityStatus: off };
});
vi.mock('../app/solana-mainnet-liquidity-action', () => {
  const svc = () => f.service as OrcaLiquidityService;
  const wrap = async <T,>(action: () => Promise<T>) => { try { return { ok: true as const, value: await action() }; } catch (cause) { return { ok: false as const, code: (cause as Error).message }; } };
  return {
    solanaMainnetLiquidityInfo: async () => ({ ok: true, value: { executionEnabled: true } }), solanaMainnetLiquidityPrice: () => wrap(() => svc().price()),
    solanaMainnetLiquidityPositions: (owner: string) => wrap(() => svc().positions(owner)),
    solanaMainnetLiquiditySimulate: (workflow: SemanticWorkflow, owner: string, request: Parameters<OrcaLiquidityService['simulate']>[2]) => {
      f.simulated.push(workflow); return wrap(() => svc().simulate(workflow, owner, request)); },
    solanaMainnetLiquidityReview: (id: string, commitment: string, workflow: SemanticWorkflow) => wrap(() => svc().review(id, commitment, workflow)),
    solanaMainnetLiquidityInvalidate: (id: string) => { f.invalidated.push(id); return wrap(() => svc().invalidate(id)); },
    solanaMainnetLiquidityBegin: (id: string, owner: string, workflow: SemanticWorkflow) => wrap(() => svc().begin(id, owner, workflow)),
    solanaMainnetLiquidityWalletFailure: (id: string, diagnostic: Parameters<OrcaLiquidityService['walletFailure']>[1]) => wrap(() => svc().walletFailure(id, diagnostic)),
    solanaMainnetLiquiditySubmit: (id: string, signed: string) => { f.submits++; return wrap(() => svc().submit(id, signed)); },
    solanaMainnetLiquidityObserve: (id: string) => wrap(() => svc().observe(id)),
    solanaMainnetLiquidityStatus: (id: string) => f.statusRecord ? Promise.resolve({ ok: true as const, value: f.statusRecord }) : wrap(() => svc().load(id)),
  };
});
// Imported after the mocks.
const { SolanaLiquidityProvider, useSolanaLiquidity } = await import('./solana-liquidity-store');

const authoring = createReviewContext({ registryId: referenceRegistry.registryId, capabilityId: referenceRegistry.capabilities[0]!.id, actionId: referenceRegistry.actions[0]!.id,
  assets: baseAssetRegistry });
const contextOf = (workflow: Workflow) => reviewContextForChain(workflow.nodes[0]!.chainId, authoring);
const lint = (workflow: Workflow) => lintWorkflow(workflow, contextOf(workflow));
const POOL = 'add liquidity 0.01 SOL and 0.3 USDC ticks -39104 to -36992 on Solana slippage 100 bps';
/** Bridge to Solana → Orca Pool, authored as the chat authors it. */
function bridgeThenPool(): Workflow {
  let state: EditorState = initialEditor();
  for (const sentence of ['bridge 5 USDC from Base to Solana via best slippage 100 bps', POOL]) {
    state = editorReducer(state, parseLocalCommand(sentence, state.workflow, authoring), authoring);
    if (state.error) throw new Error(state.error);
  }
  return state.workflow;
}
/** The Orca step as its runtime receives it: alone, its USDC bound to what the bridge delivered. */
function poolStep(workflow: Workflow, delivered: string) {
  const sequence = workflowSequence(workflow, lint)!, step = sequence.steps[1]!;
  const runtime = stepRuntimeWorkflow(step, [{ nodeId: workflow.nodes[0]!.nodeId, node: stepNodeKey(workflow.nodes[0]!), received: delivered, runKey: 'bridge' }], contextOf(step.projection));
  return runtime.workflow as unknown as SemanticWorkflow;
}

let host: HookHarness, store: ReturnType<typeof useSolanaLiquidity>, dir: string;
function Probe() { store = useSolanaLiquidity(); return null; }
const read = () => host.render(() => renderToStaticMarkup(<SolanaLiquidityProvider><Probe/></SolanaLiquidityProvider>));
async function settle() { for (let i = 0; i < 20; i++) { await new Promise(resolve => setTimeout(resolve, 0)); read(); } }
async function act(action: () => Promise<void>) { const done = action(); await settle(); await done; await settle(); }

/** The session the page holds: one object for as long as the same wallet stays connected. */
function connect(wallet: unknown, address = f.owner) { f.wallet = wallet; f.session = { chain: 'solana:mainnet', account: { address }, wallet }; }
beforeEach(async () => {
  host = new HookHarness(); f.simulated = []; f.invalidated = []; f.sequenceRestore = null; f.statusRecord = null; f.bound = [];
  const env = createMockedSolanaDevnetOrca({ liquidityProfile: mainnet }), wallet = createMockedSolanaWallet();
  env.fund(wallet.owner, 3_000_000_000n, 50_000_000n);
  f.owner = wallet.owner; connect({ sign: (unsigned: string) => wallet.sign(unsigned) }); f.submits = 0;
  dir = await mkdtemp(join(tmpdir(), 'flofi-orca-store-'));
  f.service = createOrcaLiquidityService({ rpc: env.rpc, journalDir: dir, profile: mainnet, provenance: 'MOCKED', executionEnabled: true, now: () => Date.parse('2026-10-13T12:00:00.000Z') });
  const canonical = bridgeThenPool();
  f.canonical = canonical; f.runtime = poolStep(canonical, '200000');
});
afterEach(async () => { host.unmount(); vi.unstubAllGlobals(); await rm(dir, { recursive: true, force: true }); });

describe('post-#254 hotfix: an Orca pool step of a step-by-step sequence is simulated alone (Bridge to Solana → Orca Pool)', () => {
  it('simulates the runtime step (bound to the delivered 0.2 USDC), never the whole Canvas, and its Review stays current', async () => {
    read(); await settle();
    await act(() => store.simulate('OPEN'));
    expect(store.error).toBeNull();
    expect(f.simulated).toEqual([f.runtime]);
    expect(store.record?.review.workflow).toEqual(f.runtime);
    // The deposit never spends more USDC than the bridge delivered (authored 0.3 USDC), and keeps its authored SOL maximum: nothing is inserted.
    expect(store.record?.review.intent).toMatchObject({ amount0Max: '10000000', amount1Max: '200000' });
    expect(store.retired).toBe(false);
    // The whole Canvas, as this store used to send it, is refused for the universal bridge it carries (the linter runs before the Orca compiler,
    // which refuses any other step too: SOLANA_LIQUIDITY_ISOLATED_ONLY).
    await expect((f.service as OrcaLiquidityService).simulate(f.canonical as SemanticWorkflow, f.owner, { operation: 'OPEN', positionMint: store.record!.review.accounts.positionMint }))
      .rejects.toThrow('UNIVERSAL_ISOLATED_ONLY');
    expect(() => orcaLiquidityIntent(f.canonical as SemanticWorkflow, f.owner)).toThrow('SOLANA_LIQUIDITY_ISOLATED_ONLY');
  });

  it('keeps a reviewed authorization while the sequence is being restored, and invalidates it once the restored step differs', async () => {
    read(); await settle();
    await act(() => store.simulate('OPEN'));
    await act(() => store.review());
    expect(store.record?.authorization).toBe(store.record?.review.commitment);
    // A reload re-proves the completed bridge: until then the runtime step is not settled (here: a different bound amount) and nothing is invalidated.
    f.sequenceRestore = { stepIndex: 1 }; f.runtime = poolStep(f.canonical as Workflow, '150000');
    read(); await settle();
    expect(f.invalidated).toEqual([]);
    expect(store.record?.authorization).toBe(store.record?.review.commitment);
    // Restored, the step really differs from the reviewed one: the authorization is invalidated (and only then).
    f.sequenceRestore = null;
    read(); await settle();
    expect(f.invalidated).toEqual([store.record!.id]);
    // The service double journals to real files: under CI load its answer can land after `settle`'s fixed ticks (main run 64a4a961), so the same
    // assertion waits for that answer instead of a tick count.
    await vi.waitFor(() => { read(); expect(store.record?.authorization).toBeNull(); }, { timeout: 10_000 });
  });

  it('flofi-liquidity review: never invalidates a settled run (a completed Orca step once the sequence moved on), keeping its reconciled result', async () => {
    read(); await settle();
    await act(() => store.simulate('OPEN'));
    await act(() => store.review());
    // The step's run, reconciled (fixture), recovered after a reload; the sequence's runtime step is no longer the one it reviewed.
    const settled = { ...store.record!, verdict: 'RECONCILED' as const };
    host.unmount(); host = new HookHarness(); f.statusRecord = settled;
    vi.stubGlobal('window', { localStorage: { getItem: () => JSON.stringify({ id: settled.id, network: 'Solana' }), setItem: () => undefined } });
    f.runtime = poolStep(f.canonical as Workflow, '150000');
    read(); await settle();
    expect(store.record?.verdict).toBe('RECONCILED');
    expect(store.retired).toBe(true);
    expect(f.invalidated).toEqual([]);
    expect(store.record?.authorization).toBe(settled.authorization);
  });
});

describe('P05: FloFi Wallet signs a mainnet Orca run it is told about', () => {
  const open = async () => { read(); await settle(); await act(() => store.simulate('OPEN')); await act(() => store.review()); await act(() => store.execute()); await vi.waitFor(() => { read(); expect(store.busy).toBe(false); }, { timeout: 10_000 }); };
  it('the reviewed run is named at the one owner signature, then submitted and reconciled', async () => {
    registerFloFiSigningTarget(f.wallet as object);
    await open();
    expect(store.error).toBeNull();
    expect(f.bound).toEqual([{ flow: 'orca-liquidity-mainnet', runId: store.record!.id }]);
    expect(store.record).toMatchObject({ verdict: 'RECONCILED', attempt: { state: 'CONFIRMED' } });
  });
  it('an overlapping observation failure lasts only until that same run reconciles', async () => {
    const service = f.service as OrcaLiquidityService, waiting = deferred<void>(), entered = deferred<void>();
    let reads = 0;
    f.service = { ...service, observe: async (id: string) => {
      if (++reads === 1) { entered.resolve(); await waiting.promise; return service.observe(id); }
      throw new Error('ORCA_OBSERVE_FAILED');
    } };
    read(); await settle(); await act(() => store.simulate('OPEN')); await act(() => store.review());
    const signing = store.execute(); await entered.promise; read();
    await act(() => store.observe());
    expect(store.error).toBe('ORCA_OBSERVE_FAILED');
    waiting.resolve(); await signing; await settle();
    expect(store.record?.verdict).toBe('RECONCILED');
    expect(store.error).toBeNull();
    expect(f.submits).toBe(1);
  });
  it('another wallet is told nothing about the run', async () => {
    await open();
    expect(f.bound).toEqual([null]);
    expect(store.record?.verdict).toBe('RECONCILED');
  });
  it('a FloFi Wallet refusal keeps its own code; the run records its own wallet code and nothing is submitted', async () => {
    const refusing = { sign: () => { throw new Error('FLOFI_WALLET_NO_MATCHING_REVIEW'); } };
    registerFloFiSigningTarget(refusing); connect(refusing);
    await open();
    expect(store.error).toBe('FLOFI_WALLET_NO_MATCHING_REVIEW');
    expect(store.record).toMatchObject({ notSubmitted: true, attempt: { state: 'CANCELLED', signature: null } });
  });
});

describe('BUILD-FLOFI-EXECUTION-CONSISTENCY-001: what an Orca wallet signs late', () => {
  /** An OPEN accepted and at the wallet, whose answer the test gives. */
  async function atTheWallet() {
    const sign = (f.wallet as { sign(unsigned: string): string }).sign, answer = deferred<void>();
    connect({ sign: async (unsigned: string) => { await answer.promise; return sign(unsigned); } });
    read(); await settle(); await act(() => store.simulate('OPEN')); await act(() => store.review());
    const id = store.record!.id, signing = store.execute(); await vi.waitFor(() => { read(); expect(f.bound).toHaveLength(1); }, { timeout: 10_000 });
    return { id, answer: async () => { answer.resolve(); await signing; await settle(); }, outcome: () => (f.service as OrcaLiquidityService).load(id) };
  }
  it('another wallet connected while it was open: nothing it signed is submitted', async () => {
    const wallet = await atTheWallet();
    connect(f.wallet, 'Other1111111111111111111111111111111111111'); read(); await settle();
    await wallet.answer();
    expect(f.submits).toBe(0); expect(store.error).toBe('ORCA_LIQUIDITY_WALLET_CHANGED');
    expect(await wallet.outcome()).toMatchObject({ notSubmitted: true, authorization: null, attempt: { state: 'CANCELLED', signature: null } });
  });
  it('a newer simulation still on its way when the wallet signs: the first is not submitted, and the newer one is shown', async () => {
    const wallet = await atTheWallet(), service = f.service as OrcaLiquidityService, prepared = deferred<void>();
    f.service = { ...service, simulate: async (...args: Parameters<OrcaLiquidityService['simulate']>) => { const value = await service.simulate(...args); await prepared.promise; return value; } };
    const newer = store.simulate('OPEN'); await settle(); await wallet.answer(); prepared.resolve(); await newer; await settle();
    expect(f.submits).toBe(0); expect(store.record!.id).not.toBe(wallet.id); expect(store.error).toBeNull();
    expect(await wallet.outcome()).toMatchObject({ notSubmitted: true, attempt: { state: 'CANCELLED' } });
  });
  it.each([['of another plan', '150000'], ['of the same plan', '200000']])('another position %s accepted meanwhile: the first is not submitted, and the second keeps its Review, its position key and its own signature', async (_name, delivered) => {
    const wallet = await atTheWallet();
    f.runtime = poolStep(f.canonical as Workflow, delivered); read(); await settle();
    await act(() => store.simulate('OPEN')); await act(() => store.review());
    const second = structuredClone(store.record!); expect(second.id).not.toBe(wallet.id); expect(second.authorization).toBe(second.review.commitment);
    await wallet.answer();
    expect(f.submits).toBe(0); expect(store.record).toEqual(second); expect(store.error).toBeNull();
    expect(await wallet.outcome()).toMatchObject({ notSubmitted: true, attempt: { state: 'CANCELLED' } });
    await act(() => store.execute()); await vi.waitFor(() => { read(); expect(store.record?.verdict).toBe('RECONCILED'); }, { timeout: 10_000 });
    expect(store.error).toBeNull(); expect(store.record?.id).toBe(second.id); expect(f.submits).toBe(1); expect(f.bound).toHaveLength(2);
  });
});
