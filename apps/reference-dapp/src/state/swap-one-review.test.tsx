// SPDX-License-Identifier: AGPL-3.0-only
/**
 * MASTER-003 P06: the page's side of one Review for an approval and its swap on Arbitrum One and Ethereum. The browser store runs against the REAL swap service on
 * the MOCKED in-memory chain: the person accepts one Review, confirms the approval, then continues with one explicit click and one wallet confirmation. Nothing is
 * ever sent by itself, and whatever changed asks for the ordinary new Review with its reason. No network, no real wallet.
 */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { catalogAsset, parseArbitrumTokenList, parseEthereumTokenList, UNISWAP_V3_ARBITRUM, UNISWAP_V3_ETHEREUM } from '@defi-workflow-engine/action-registry';
import { createCatalogSwapNode, type SemanticWorkflow } from '@defi-workflow-engine/workflow-contracts';
import { HookHarness } from '../test-utils/hook-harness';
import { ARBITRUM_MAINNET_SWAP, ETHEREUM_MAINNET_SWAP, reviewContinuesToSwap } from '../domain/public-testnet-swap';
import { projectExecutionLifecycle } from '../domain/execution-lifecycle';
import { executionContinuation } from '../domain/conversation-lifecycle';
import { projectSimulation } from '../domain/simulation-presentation';
import { cryptoReviewContext } from '../domain/crypto-action-picker';
import { registerFloFiSigningTarget } from '../wallet/flofi-wallet-channel';
import { createPublicTestnetService, type PublicRun, type PublicTestnetService } from '../server/public-testnet-service';
import { createRobinhoodMockChain, mockCatalogRuntime, type RobinhoodMockChain } from '../server/robinhood-mainnet.test-harness';

const OWNER = '0x1111111111111111111111111111111111111111', KEY = 'gryloo:public-testnet-execution-id', GROSS = 10_000_000n;
type Answer = { ok: true; value: PublicRun } | { ok: false; code: string };
const f = vi.hoisted(() => ({ workflow: null as unknown, service: null as unknown, provider: null as unknown, chain: { ref: '', hex: '' },
  calls: { prepare: 0, refresh: 0, review: 0, begin: 0 }, alter: null as ((tx: Record<string, string>) => Record<string, string>) | null }));
vi.mock('react', async original => ({ ...await original<typeof import('react')>(), ...(await import('../test-utils/hook-harness')).hookMocks }));
vi.mock('./capability-snapshot', () => ({ deploymentCapability: async () => ({ testnet: false, catalogs: { [f.chain.ref]: true } }) }));
vi.mock('./workflow-store', () => ({ useWorkflow: () => ({ state: { workflow: f.workflow }, runtimeWorkflow: f.workflow, restoreWorkflow: () => undefined }) }));
vi.mock('./build009-wallet-store', () => ({ useBuild009Wallet: () => ({ session: async () => ({ account: OWNER, chainId: f.chain.hex }), connect: async () => null, switchTo: async () => undefined }), injected: () => f.provider }));
vi.mock('../domain/observation-schedule', async original => {
  const real = await original<typeof import('../domain/observation-schedule')>();
  return { ...real, observeUntilSettled: <T,>(observe: () => Promise<T>, settled: (value: T) => boolean, options: object = {}) =>
    real.observeUntilSettled(observe, settled, { ...options, sleep: () => new Promise(resolve => setTimeout(resolve, 0)) }) };
});
vi.mock('../app/public-testnet-action', () => {
  const s = () => f.service as PublicTestnetService;
  const wrap = async <T,>(work: () => T | Promise<T>) => { try { return { ok: true as const, value: await work() }; } catch (cause) { return { ok: false as const, code: (cause as Error).message }; } };
  return { publicPrepare: (workflow: SemanticWorkflow, owner?: string) => { f.calls.prepare++; return wrap(() => s().prepare(workflow, owner)); }, publicRefresh: (id: string) => { f.calls.refresh++; return wrap(() => s().refresh(id)); },
    publicReview: (id: string, hash: string) => { f.calls.review++; return wrap(() => s().review(id, hash)); },
    publicBegin: (id: string, owner: string) => { f.calls.begin++; return wrap(async () => { const begun = await s().begin(id, owner); return f.alter ? { ...begun, tx: f.alter(begun.tx as never) } : begun; }); },
    publicReport: (id: string, attempt: string, result: never) => wrap(() => s().report(id, attempt, result)), publicObserve: (id: string) => wrap(() => s().observe(id)), publicStatus: (id: string): Promise<Answer> => wrap(() => s().load(id)) };
});
const { PublicTestnetProvider, publicFollowSettled, usePublicTestnet } = await import('./public-testnet-store');

let host: HookHarness, store: ReturnType<typeof usePublicTestnet>, chain: RobinhoodMockChain, dir: string, storage: Map<string, string>, asked: Record<string, string>[], failBalances: number, down = false,
  /** The service the page talks to, over the same saved runs, reading through `rpc`. */ serve: (rpc: RobinhoodMockChain['rpc']) => void;
function Probe() { store = usePublicTestnet(); return null; }
const read = () => host.render(() => renderToStaticMarkup(<PublicTestnetProvider><Probe/></PublicTestnetProvider>));
async function until(condition: () => boolean, ms = 4_000) {
  const deadline = Date.now() + ms;
  while (!condition() && Date.now() < deadline) { await new Promise(resolve => setTimeout(resolve, 2)); read(); }
  expect(condition()).toBe(true);
}
const idle = async () => { for (let i = 0; i < 20; i++) { await new Promise(resolve => setTimeout(resolve, 1)); read(); } };

describe.each([
  { name: 'Arbitrum One', UNI: UNISWAP_V3_ARBITRUM, P: ARBITRUM_MAINNET_SWAP, parse: parseArbitrumTokenList, list: 'arbitrum', prefix: 'ars' },
  { name: 'Ethereum', UNI: UNISWAP_V3_ETHEREUM, P: ETHEREUM_MAINNET_SWAP, parse: parseEthereumTokenList, list: 'ethereum', prefix: 'ets' },
] as const)('$name: approval and swap under one Review, one click each', ({ name, UNI, P, parse, list, prefix }) => {
  const context = () => cryptoReviewContext(name);
  const source = () => ({ kind: 'public', state: store }) as never;
  const progress = () => projectExecutionLifecycle(f.workflow as never, context(), source());
  /** What the Review shows for the run on screen (a mocked chain's run is never shown as a live one: only its label is another here). */
  const shown = () => projectSimulation(f.workflow as never, context(), { kind: 'public', state: { ...store, run: { ...store.run!, quote: { ...store.run!.quote, provenance: 'PUBLIC_MAINNET' } } } } as never);
  const fees = () => shown().fees.filter(line => /network fee/i.test(line.label));
  const reasons = () => shown().warnings.filter(warning => /Review|request/.test(warning.message)).map(warning => warning.message);
  const pool = (rate: bigint) => chain.addPool(UNI.usdc, UNI.weth, { fee: 500, liquidity: 10n ** 20n, rate: { [UNI.usdc]: rate, [UNI.weth]: 2_500_000n } });
  beforeEach(() => {
    host = new HookHarness(); storage = new Map(); asked = []; failBalances = 0; down = false; f.calls = { prepare: 0, refresh: 0, review: 0, begin: 0 }; f.alter = null; f.chain = { ref: P.chainRef, hex: P.chainHex };
    vi.stubGlobal('localStorage', { getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => { storage.set(key, value); } });
    vi.stubGlobal('sessionStorage', { getItem: () => null, setItem: () => undefined });
    vi.stubGlobal('window', { setInterval, clearInterval, setTimeout, clearTimeout });
    const catalog = parse(readFileSync(new URL(`../../../../packages/action-registry/test/fixtures/${list}-token-list-fixture.json`, import.meta.url), 'utf8'), new Date().toISOString());
    chain = createRobinhoodMockChain(catalog, { now: () => Date.now() });
    pool(4n * 10n ** 26n); chain.fund(UNI.usdc, OWNER, 1_000_000_000n); chain.fundNative(OWNER, 10n ** 18n);
    dir = mkdtempSync(join(tmpdir(), 'flofi-one-review-page-'));
    const rpc: typeof chain.rpc = async (method, params) => {
      if (down) throw new Error('PUBLIC_RPC_UNAVAILABLE');
      if (failBalances > 0 && method === 'eth_getBalance' && chain.state.receipts.size > 0 && params[1] !== 'latest') { failBalances--; throw new Error('PUBLIC_RPC_UNAVAILABLE'); }
      return chain.rpc(method, params);
    };
    serve = rpc => { f.service = createPublicTestnetService({ rpc: async () => { throw new Error('PUBLIC_NETWORK_UNAVAILABLE'); }, rpcs: { [P.chainRef]: rpc }, journalDir: dir, idPrefix: prefix, catalog: mockCatalogRuntime(catalog) }); };
    serve(rpc);
    f.provider = { on: () => undefined, removeListener: () => undefined, request: async ({ method, params }: { method: string; params?: unknown[] }) => {
      if (method === 'eth_chainId') return P.chainHex;
      if (method === 'eth_accounts') return [OWNER];
      if (method === 'eth_sendTransaction') { const tx = (params as [Record<string, string>])[0]; asked.push(tx); return chain.apply(tx as never); }
      throw new Error('UNEXPECTED_WALLET_REQUEST ' + method);
    } };
    const side = (symbol: string) => { const a = catalogAsset(catalog, { symbol })!; return { chain: P.chainRef, address: a.address!, decimals: a.decimals, officialId: null }; };
    f.workflow = { schemaVersion: '1.0.0', workflowId: 'workflow-swap', revision: 1, resourceEdges: [],
      nodes: [createCatalogSwapNode('node-002', { chain: P.chainRef, amount: GROSS.toString(), slippageBps: 50, input: side('USDC'), output: side('WETH') })] };
  });
  afterEach(() => { host.unmount(); vi.unstubAllGlobals(); vi.restoreAllMocks(); rmSync(dir, { recursive: true, force: true }); });
  /** Simulate and accept the one Review; the wallet is asked only by `store.execute()`. */
  async function reviewed() {
    read(); await until(() => store.availabilityKnown);
    store.simulate(); await until(() => store.run !== null && store.busy === null);
    store.review(); await until(() => store.run?.reviewedManifestHash === store.run?.quote.manifestHash && store.busy === null);
    return store.run!;
  }
  async function approved() {
    const run = await reviewed();
    store.execute(); await until(() => store.run?.attempts[0]?.state === 'CONFIRMED' && !store.following && store.busy === null);
    return run;
  }

  it('before the first signature: two wallet requests named in order and what both network fees can cost together', async () => {
    const { quote } = await reviewed(), review = quote.ownerReview!;
    expect(progress().steps.flatMap(step => step.operations.map(op => [op.title, op.state]))).toEqual([['Approve USDC', 'waiting'], ['Swap', 'waiting']]);
    const both = BigInt(review.feeBudgetWei) + BigInt(review.next!.feeBudgetWei);
    expect(fees()).toEqual([{ label: 'Maximum network fee', value: `0.${both.toString().padStart(18, '0').replace(/0+$/, '')} ETH`, note: 'Covers the token approval and the swap. Fee ceiling, not an additional charge.', treatment: 'CEILING' }]);
    expect(asked).toEqual([]);
  });
  it('one Review, one click and one wallet confirmation for each request; the swap never starts by itself', async () => {
    const run = await approved(), review = run.quote.ownerReview!;
    await idle();
    // The approval landed and nothing else was asked, prepared or re-reviewed: the accepted Review is the swap's too.
    expect(asked).toEqual([review.transaction]); expect(f.calls).toEqual({ prepare: 1, refresh: 0, review: 1, begin: 1 });
    expect(reviewContinuesToSwap(store.run)).toBe(true); expect(store.error).toBeNull();
    expect(executionContinuation({ progress: progress() })).toMatchObject({ approval: true, done: 'Approve USDC', next: 'Swap' });
    expect(fees()).toMatchObject([{ note: 'Ceiling for this wallet request, separate from the swap output.' }]);
    store.execute(); await until(() => store.run?.outcome != null);
    expect(asked).toEqual([review.transaction, review.next!.transaction]); expect(f.calls).toEqual({ prepare: 1, refresh: 0, review: 1, begin: 2 });
    expect(progress().label).toBe('Execution confirmed'); expect(store.error).toBeNull();
  });
  it('an approval confirmed but not read back yet is still followed; the click comes after', async () => {
    failBalances = 0; await reviewed(); failBalances = 2;
    store.execute(); await until(() => store.run?.attempts[0]?.state === 'CONFIRMED' && !store.following && store.busy === null);
    expect(store.run!.attempts[0]!.nativeAfter).not.toBeNull(); expect(reviewContinuesToSwap(store.run)).toBe(true);
    const waiting = { ...store.run!, attempts: store.run!.attempts.map(a => ({ ...a, nativeAfter: null })) };
    expect(publicFollowSettled(waiting)).toBe(false); expect(publicFollowSettled(store.run!)).toBe(true);
    expect(publicFollowSettled({ ...waiting, quote: { ...waiting.quote, ownerReview: undefined } } as never)).toBe(true);
  });
  it('a price that moved: nothing is asked, and the swap’s own new Review appears with its reason', async () => {
    const run = await approved(); pool(39n * 10n ** 25n);
    store.execute(); await until(() => store.requoted != null && store.busy === null);
    // The reason stands beside a Review that can be accepted: no error blocks it, and it is the server's own fresh one, not a second simulation.
    expect(store.error).toBeNull(); expect(shown().status).not.toBe('blocked'); expect(reasons()).toEqual(['The quote moved outside the bounds of your Review.']);
    expect(asked).toHaveLength(1); expect(f.calls.refresh).toBe(0);
    expect(store.run).toMatchObject({ reviewedManifestHash: null, quote: { ownerReview: { step: 'swap' } } }); expect(BigInt(store.run!.quote.minimumOut)).toBeLessThan(BigInt(run.quote.minimumOut));
    // Without accepting it nothing starts; accepted, it is one more click and its own request.
    store.execute(); await until(() => store.error === 'REVIEW_REQUIRED'); expect(f.calls.begin).toBe(2);
    store.review(); await until(() => store.run?.reviewedManifestHash === store.run?.quote.manifestHash && store.busy === null);
    expect(store.requoted).toBeNull(); expect(reasons()).toEqual([]);
    store.execute(); await until(() => store.run?.outcome != null);
    expect(asked).toHaveLength(2); expect(asked[1]).toEqual(store.run!.quote.ownerReview!.transaction);
  });
  it('a node still behind the approval only makes the swap wait: the reason beside the same Review, and the next click starts it', async () => {
    const run = await approved(), read = chain.rpc, mined = store.run!.attempts[0]!.receipt!.blockNumber; let behind = true;
    serve(async (method, params) => read(method, behind && method === 'eth_getBlockByNumber' && params[0] === 'latest' ? ['0x' + (mined - 1).toString(16), params[1]] : params));
    store.execute(); await until(() => store.requoted != null && store.busy === null);
    expect(store.requoted).toMatchObject({ code: 'APPROVAL_NOT_RECONCILED' }); expect(store.error).toBeNull(); expect(shown().status).not.toBe('blocked');
    expect(shown().warnings.map(warning => warning.message)).toContain('The approval is confirmed. FloFi is still reading its allowance on the network before preparing the swap. Nothing new was sent; try again in a moment.');
    expect(reviewContinuesToSwap(store.run)).toBe(true); expect(store.run!.quote).toEqual(run.quote); expect(asked).toHaveLength(1);
    behind = false; store.execute(); await until(() => store.run?.outcome != null);
    expect(store.requoted).toBeNull(); expect(asked).toEqual([run.quote.ownerReview!.transaction, run.quote.ownerReview!.next!.transaction]); expect(f.calls).toEqual({ prepare: 1, refresh: 0, review: 1, begin: 3 });
  });
  it('another transaction of the wallet took the nonce, or too little of the Review is left: the same, each with its reason', async () => {
    await approved(); chain.apply({ from: OWNER, to: UNI.router, data: '0x', value: '0x1' });
    store.execute(); await until(() => store.requoted != null && store.busy === null);
    expect(reasons()[0]).toMatch(/^Your wallet’s on-chain state or the network fee changed since the Review/);
    expect(store.run).toMatchObject({ reviewedManifestHash: null, quote: { ownerReview: { step: 'swap', nonce: '2' } } }); expect(asked).toHaveLength(1);
  });
  // KAN-122: where the network binds the owner, the server retires the Review when its last check is not answered. Nothing was sent, so the same quote is accepted again, not simulated again.
  it('the network does not answer the last check: the same quote waits for a new acceptance, and its approval is never repeated', async () => {
    const run = await approved(), id = run.quote.executionId; down = true;
    store.execute(); await until(() => store.requoted != null && store.busy === null); down = false;
    expect(store.error).toBeNull(); expect(store.requoted).toEqual({ code: 'PUBLIC_RPC_UNAVAILABLE', runId: id }); expect(asked).toHaveLength(1);
    expect((f.service as PublicTestnetService).load(id)).toMatchObject({ reviewedManifestHash: null, attempts: [{ step: 'approval', state: 'CONFIRMED' }] });
    // The old acceptance sends nothing; the new one leads to the swap alone.
    store.execute(); await until(() => store.error === 'REVIEW_REQUIRED'); expect(asked).toHaveLength(1);
    store.review(); await until(() => store.run?.reviewedManifestHash === store.run?.quote.manifestHash && store.busy === null); store.execute(); await until(() => store.run?.outcome != null);
    expect(asked).toHaveLength(2); expect(store.run!.quote.executionId).toBe(id);
  });
  it('a Review that ran out before the click: the new one is prepared read-only and says that it expired', async () => {
    const run = await approved(), clock = vi.spyOn(Date, 'now').mockReturnValue(Date.parse(run.quote.expiresAt) + 1);
    // What the workspace does by itself when "Continue to swap" is no longer possible (`renewsAfterApproval`): a fresh, read-only Review.
    store.simulate(); await until(() => store.run!.quote.manifestHash !== run.quote.manifestHash && store.busy === null);
    expect(store.error).toBeNull(); expect(store.requoted).toMatchObject({ code: 'QUOTE_EXPIRED_REVIEW_REQUIRED' });
    clock.mockRestore(); expect(reasons()).toEqual(['The reviewed quote expired before this request could start.']);
    expect(store.run).toMatchObject({ reviewedManifestHash: null, quote: { ownerReview: { step: 'swap', nonce: '1' } } }); expect(asked).toHaveLength(1);
  });
  it('FloFi Wallet with too little of the Review left to confirm: nothing is begun, and the new Review says why', async () => {
    const run = await approved(); registerFloFiSigningTarget(f.provider as object);
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.parse(run.quote.expiresAt) - 20_000);
    store.execute(); for (let i = 0; i < 40 && !store.error; i++) { await new Promise(resolve => setTimeout(resolve, 2)); read(); }
    clock.mockRestore();
    expect(store.error).toBe('FLOFI_WALLET_REVIEW_EXPIRING'); expect(f.calls.begin).toBe(1); expect(asked).toHaveLength(1);
    store.simulate(); await until(() => store.requoted != null && store.busy === null);
    expect(store.error).toBeNull(); expect(reasons()).toEqual(['The reviewed quote expired before this request could start.']); expect(store.run).toMatchObject({ reviewedManifestHash: null, quote: { ownerReview: { step: 'swap' } } });
  });
  it('a reload between the two requests: the record comes back to look at, and the swap needs a Review this page showed', async () => {
    const run = await approved(), id = run.quote.executionId;
    host.unmount(); host = new HookHarness(); storage.set(KEY, id);
    read(); await until(() => store.run !== null && store.availabilityKnown);
    expect(store).toMatchObject({ recoveryOnly: true, retired: true, run: { attempts: [{ step: 'approval', state: 'CONFIRMED' }] } });
    store.execute(); await until(() => store.error === 'REVIEW_REQUIRED'); await idle();
    expect(f.calls.begin).toBe(1); expect(asked).toHaveLength(1);
    store.simulate(); await until(() => store.run?.quote.ownerReview?.step === 'swap' && store.busy === null);
    expect(store.error).toBeNull(); expect(f.calls).toMatchObject({ prepare: 1, refresh: 1 });
    store.review(); await until(() => store.run?.reviewedManifestHash === store.run?.quote.manifestHash && store.busy === null);
    store.execute(); await until(() => store.run?.outcome != null);
    expect(asked).toHaveLength(2); expect((f.service as PublicTestnetService).load(id).attempts).toHaveLength(2);
  });
  it.each([['nonce', '0x7'], ['data', '0x5ae401dc'], ['gas', '0xffffff'], ['maxFeePerGas', '0xffffffffff']])('a swap request whose %s is not the reviewed one never reaches the wallet', async (field, value) => {
    await approved(); f.alter = tx => ({ ...tx, [field]: value });
    store.execute(); await until(() => store.error === 'TRANSACTION_ARTIFACT_CHANGED');
    expect(asked).toHaveLength(1);
  });
  it('the node could not simulate the swap: the Review covers the approval alone and says so; the swap gets its own', async () => {
    chain.state.simulates = false;
    const run = await approved();
    expect(run.quote.ownerReview).not.toHaveProperty('next'); expect(reviewContinuesToSwap(store.run)).toBe(false);
    store.simulate(); await until(() => store.run?.quote.ownerReview?.step === 'swap' && store.busy === null);
    expect(store.error).toBeNull();
    store.review(); await until(() => store.run?.reviewedManifestHash === store.run?.quote.manifestHash && store.busy === null);
    store.execute(); await until(() => store.run?.outcome != null);
    expect(asked).toHaveLength(2); expect(f.calls).toEqual({ prepare: 1, refresh: 1, review: 2, begin: 2 });
  });
});
