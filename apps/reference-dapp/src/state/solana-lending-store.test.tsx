// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: the browser runtime of a Kamino Lend / Jupiter Lend step against the real coordinators on MOCKED
 * closed-replay chains (the compiler's in-memory Kamino and Jupiter Lend chains; the server action is replaced by an in-process dispatch). It
 * proves the order simulate → accepted Review → begin (PREPARED) → ONE wallet signature of the reviewed bytes → submit → observe, that nothing is
 * signed without an accepted Review, that the wallet must be the reviewed owner on the reviewed cluster, that a refusal records "not submitted",
 * and that the protocol comes from the node. No public network, no real wallet.
 */
import { mkdtemp } from 'node:fs/promises';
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

vi.mock('react', async original => ({ ...await original<typeof import('react')>(), ...(await import('../test-utils/hook-harness')).hookMocks }));
type Wallet = ReturnType<typeof createMockedSolanaWallet>;
const f = vi.hoisted(() => ({ workflow: null as unknown, session: null as unknown, services: {} as Record<string, unknown>, enabled: true, calls: [] as [string, string][],
  signed: [] as { prefix: string; unsigned: string }[], wallet: null as unknown, reject: false, forgotten: 0 }));
vi.mock('./workflow-store', () => ({ useWorkflow: () => ({ runtimeWorkflow: f.workflow, state: { workflow: f.workflow } }) }));
vi.mock('./jupiter-store', () => ({ useJupiter: () => ({ session: f.session, connect: async () => f.session }) }));
vi.mock('./solana-lending-reads', () => ({ forgetSolanaLendingMarkets: () => { f.forgotten += 1; } }));
vi.mock('../wallet/flofi-wallet-channel', () => ({ bindFloFiSigning: () => undefined }));
vi.mock('../wallet/solana-wallet', () => ({
  signWithSolanaWallet: async (_session: unknown, unsigned: string, prefix: string, assertCurrent?: () => void) => {
    f.signed.push({ prefix, unsigned }); assertCurrent?.();
    if (f.reject) throw Object.assign(new Error('User rejected the request'), { code: 4001 });
    return (f.wallet as Wallet).sign(unsigned);
  } }));
vi.mock('../app/solana-lending-action', () => ({
  solanaLendingCall: async (protocol: string, method: string, args: unknown[]) => {
    f.calls.push([protocol, method]);
    if (method === 'info') return { ok: true, value: { executionEnabled: f.enabled } };
    const service = f.services[protocol] as SolanaLendingService | undefined;
    if (!service) return { ok: false, code: `${protocol === 'kamino-lend' ? 'KAMINO_LEND' : 'JUPITER_LEND'}_SERVICE_UNAVAILABLE` };
    const a = args as [string, string, SemanticWorkflow];
    try {
      const value = method === 'simulate' ? await service.simulate(a[0], a[1]) : method === 'review' ? await service.review(a[0], a[1], a[2])
        : method === 'invalidate' ? await service.invalidate(a[0]) : method === 'begin' ? await service.begin(a[0], a[1], a[2])
        : method === 'walletFailure' ? await service.walletFailure(a[0], a[1] as never) : method === 'submit' ? await service.submit(a[0], a[1])
        : method === 'observe' ? await service.observe(a[0]) : method === 'status' ? await service.load(a[0]) : null;
      return { ok: true, value };
    } catch (cause) { return { ok: false, code: (cause as Error).message }; }
  },
  readSolanaLendingMarketsAction: async () => ({ ok: false, code: 'UNUSED' }) }));
const { SolanaLendingProvider, useSolanaLending, solanaLendingProtocolOfRun } = await import('./solana-lending-store');

const NOW = Date.parse('2026-11-29T04:00:00.000Z'), USDC = SOLANA_MAINNET_TOKENS.USDC.mint;
const workflowOf = (input: SolanaLendingInput, revision = 1): SemanticWorkflow =>
  ({ schemaVersion: '1.0.0', workflowId: 'workflow-lending-store', revision, resourceEdges: [], nodes: [createSolanaLendingWorkflowNode('node-001', input)] });
let host: HookHarness, store: ReturnType<typeof useSolanaLending>, storage: Map<string, string>;
function Probe() { store = useSolanaLending(); return null; }
const read = () => host.render(() => renderToStaticMarkup(<SolanaLendingProvider><Probe/></SolanaLendingProvider>));
async function settle() { for (let i = 0; i < 30; i++) { await new Promise(resolve => setTimeout(resolve, 0)); read(); } }
async function act(action: () => Promise<void>) { const done = action(); await settle(); await done; await settle(); }
async function kamino() {
  const chain = createMockedKaminoChain(), wallet = createMockedSolanaWallet();
  chain.fundWallet(wallet.owner, 5_000_000_000n); chain.fundToken(wallet.owner, USDC, 100_000_000n);
  const dir = await mkdtemp(join(tmpdir(), 'flofi-lending-store-'));
  f.services['kamino-lend'] = createSolanaLendingService({ profile: KAMINO_LEND_MAINNET, rpc: chain.rpc, journalDir: dir, provenance: 'MOCKED', executionEnabled: true, now: () => NOW });
  return { chain, wallet };
}
const sessionOf = (wallet: Wallet, chain = 'solana:mainnet') => ({ chain, wallet: { name: 'Mocked' }, account: { address: wallet.owner, chains: [chain], features: [] } });

beforeEach(() => {
  host = new HookHarness(); storage = new Map(); f.services = {}; f.calls = []; f.signed = []; f.reject = false; f.enabled = true; f.forgotten = 0;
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
    read(); await settle();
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

  it('recovers the last run of this browser read-only from its pointer (status only, never observe or begin)', async () => {
    const { wallet } = await kamino();
    f.wallet = wallet; f.session = sessionOf(wallet);
    f.workflow = workflowOf({ protocol: 'kamino-lend', action: 'supply', marketId: 'kamino-main-usdc', amount: '5' });
    read(); await settle();
    await act(() => store.simulate());
    const id = store.record!.id;
    host.unmount(); host = new HookHarness(); f.calls = [];
    read(); await settle();
    expect(store.record?.id).toBe(id); expect(store.recovered).toBe(true);
    expect(f.calls.filter(([, method]) => method !== 'info')).toEqual([['kamino-lend', 'status']]);
  });
});
