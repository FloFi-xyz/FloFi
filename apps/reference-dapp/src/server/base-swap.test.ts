// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-BASE-001: Base mainnet swaps on the shared Uniswap swap service, against a MOCKED in-memory Base chain and FloFi's own Base
 * token-list fixture. A listed token is checked on chain (code present, `decimals()` exactly the catalog's); USDC and WETH carry their
 * pinned code; the OP Stack L1 fee is part of the gas-funds check. Base's USDC ⇄ WETH reference swap keeps its BUILD-002 declaration and
 * is read into the same fields. No test reaches a network, signs or sends: the "wallet" is the mock chain applying the exact transaction.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createCatalogSwapNode, type CatalogAssetRef, type SemanticWorkflow } from '@defi-workflow-engine/workflow-contracts';
import { decodeNativeSwap, fromHex } from '@defi-workflow-engine/reference-compiler';
import { UNISWAP_V3_BASE as UNI, uniswapV3PoolAddress, type AssetCatalog, type CanonicalAsset } from '@defi-workflow-engine/action-registry';
import { createPublicTestnetService, NATIVE_ETH, onchainSwapDeadline, type PublicTestnetService, type Rpc } from './public-testnet-service';
import { BASE_MAINNET_SWAP, swapWalletRequestMatches } from '../domain/public-testnet-swap';
import { createRobinhoodMockChain, mockCatalogRuntime, officialCatalog, asset as rhAsset, WITHDRAWAL_TOPIC, type RobinhoodMockChain } from './robinhood-mainnet.test-harness';
import { baseAsset, baseCatalog } from './base-mainnet.test-harness';
import { createSwapNode } from '../domain/swap-authoring';
import { cryptoReviewContext } from '../domain/crypto-action-picker';
import { FLOWS } from '../../backend/flows';
import { observeOwnerStep } from '../workflow-runs/observe';
import { sharedRunsRead } from '../platform/approvals';
import { plannedNotifications } from '../channels/core/status';
import { semanticWorkflowHash } from '../engine/strategy-engine';
import type { McpRuntime as EngineRuntime } from '../mcp/runtime';
import type { PublicRun } from './public-testnet-service';

const owner = '0x1111111111111111111111111111111111111111';
const T0 = Date.parse('2026-10-11T03:00:00.000Z');
const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

function catalogSwapWorkflow(input: CanonicalAsset, output: CanonicalAsset, amount: string, slippageBps = 50): SemanticWorkflow {
  const node = createCatalogSwapNode('node-002', { chain: 'eip155:8453', amount, slippageBps,
    input: { chain: input.chain, address: input.address!, decimals: input.decimals, officialId: null },
    output: { chain: output.chain, address: output.address!, decimals: output.decimals, officialId: null } });
  return { schemaVersion: '1.0.0', workflowId: 'workflow-local', revision: 1, nodes: [node], resourceEdges: [] };
}
/** Base's BUILD-002 reference swap (USDC → WETH), authored exactly as the chat and Canvas author it. */
const referenceWorkflow = (amount: string): SemanticWorkflow =>
  ({ schemaVersion: '1.0.0', workflowId: 'workflow-local', revision: 1, nodes: [createSwapNode('node-002', 'USDC_TO_WETH', amount, '50', cryptoReviewContext('Base'))], resourceEdges: [] });

let clock = T0, catalog: AssetCatalog, chain: RobinhoodMockChain, usdc: CanonicalAsset, weth: CanonicalAsset, cbbtc: CanonicalAsset;
function service(options: { executionEnabled?: boolean; catalogFor?: () => Promise<AssetCatalog>; confirmations?: number; rpc?: Rpc } = {}): PublicTestnetService {
  const dir = mkdtempSync(join(tmpdir(), 'flofi-base-swap-')); dirs.push(dir);
  const runtime = mockCatalogRuntime(options.catalogFor ?? catalog, options.executionEnabled ?? true);
  return createPublicTestnetService({ rpc: async () => { throw new Error('PUBLIC_NETWORK_UNAVAILABLE'); }, rpcs: { 'eip155:8453': options.rpc ?? chain.rpc },
    journalDir: dir, idPrefix: 'bas', now: () => new Date(clock),
    catalog: options.confirmations ? { ...runtime, confirmations: { 8453: options.confirmations } } : runtime });
}
beforeEach(() => {
  clock = T0;
  catalog = baseCatalog();
  chain = createRobinhoodMockChain(catalog, { now: () => clock, network: 'base' });
  usdc = baseAsset(catalog, 'USDC'); weth = baseAsset(catalog, 'WETH'); cbbtc = baseAsset(catalog, 'cbBTC');
  // 100 USDC (1e8 units) → 0.001 cbBTC (1e5 sats) on the 0.05% pool; 100 USDC → 0.04 WETH on the 0.05% pool.
  chain.addPool(usdc.address!, cbbtc.address!, { fee: 500, liquidity: 10n ** 20n, rate: { [usdc.address!]: 1_000_000_000_000_000n, [cbbtc.address!]: 10n ** 21n } });
  chain.addPool(usdc.address!, weth.address!, { fee: 500, liquidity: 10n ** 20n, rate: { [usdc.address!]: 400_000_000_000_000_000_000_000_000n, [weth.address!]: 2_500_000n } });
  chain.fund(usdc.address!, owner, 1_000_000_000n);
  chain.fundNative(owner, 10n ** 17n);
});

describe('BUILD-BASE-001 Base mainnet swap: Simulate and Review', () => {
  it('quotes a listed token (cbBTC) on the best live canonical pool, in the bas- namespace, with MOCKED provenance', async () => {
    const run = await service().prepare(catalogSwapWorkflow(usdc, cbbtc, '100000000'));
    expect(run.quote.executionId).toMatch(/^bas-[0-9a-f]{24}$/);
    expect(run.quote).toMatchObject({ chainId: 8453, inputToken: usdc.address, outputToken: cbbtc.address, inputSymbol: 'USDC', outputSymbol: 'cbBTC',
      inputDecimals: 6, outputDecimals: 8, amountIn: '100000000', expectedOut: '100000', fee: 500, environment: 'MAINNET', provenance: 'MOCKED',
      pool: uniswapV3PoolAddress(UNI.factory, UNI.poolInitCodeHash, usdc.address!, cbbtc.address!, 500) });
    expect(run.quote.stocks ?? []).toEqual([]);
  });
  it('reads the BUILD-002 USDC → WETH declaration into the same quote fields', async () => {
    const run = await service().prepare(referenceWorkflow('100'));
    expect(run.quote).toMatchObject({ chainId: 8453, inputToken: usdc.address, outputToken: weth.address, inputSymbol: 'USDC', outputSymbol: 'WETH',
      amountIn: '100000000', expectedOut: '40000000000000000', fee: 500, provenance: 'MOCKED' });
  });
  it.each([
    ['the token list is unavailable', () => ({ catalogFor: async () => { throw new Error('BASE_TOKEN_LIST_UNAVAILABLE'); } }), 'BASE_TOKEN_LIST_UNAVAILABLE'],
    ['the list no longer contains the token', () => ({ catalogFor: async () => ({ ...catalog, assets: catalog.assets.filter(a => a.symbol !== 'cbBTC') }) }), 'CATALOG_ASSET_IDENTITY_CHANGED'],
  ])('fails closed when %s', async (_name, setup, code) => {
    await expect(service(setup()).prepare(catalogSwapWorkflow(usdc, cbbtc, '100000000'))).rejects.toThrow(code);
  });
  it.each([
    ['decimals() on chain differ from the list (listing is never authority)', () => { chain.state.decimalsOverride.set(cbbtc.address!, 18); }, 'TOKEN_METADATA_MISMATCH'],
    ['the listed token has no code', () => { chain.state.codeOverride.set(cbbtc.address!, '0x'); }, 'CONTRACT_CODE_MISSING'],
    ['the USDC code is not the pinned deployment', () => { chain.state.codeOverride.set(UNI.usdc, '0x60ff'); }, 'TOKEN_DEPLOYMENT_MISMATCH'],
    ['the router code is not the pinned deployment', () => { chain.state.codeOverride.set(UNI.router, '0x60ff'); }, 'PROTOCOL_DEPLOYMENT_MISMATCH'],
    ['the provider is on another chain', () => { chain.state.chainHex = '0x1237'; }, 'WRONG_PROVIDER_CHAIN'],
    ['no canonical pool has liquidity', () => { for (const pool of chain.state.pools.values()) Object.assign(pool, { liquidity: 0n }); }, 'POOL_UNUSABLE'],
  ])('fails closed when %s', async (_name, mutate, code) => {
    mutate();
    await expect(service().prepare(catalogSwapWorkflow(usdc, cbbtc, '100000000'))).rejects.toThrow(code);
  });
  it("refuses another network's asset and keeps the Robinhood and Base namespaces apart", async () => {
    const rh = officialCatalog(), tsla = rhAsset(rh, 'TSLA');
    await expect(service().prepare(catalogSwapWorkflow(usdc, { ...tsla, chain: 'eip155:8453' }, '1000000'))).rejects.toThrow();
    const dir = mkdtempSync(join(tmpdir(), 'flofi-base-swap-')); dirs.push(dir);
    const robinhood = createPublicTestnetService({ rpc: chain.rpc, rpcs: { 'eip155:4663': chain.rpc }, journalDir: dir, idPrefix: 'rhs', now: () => new Date(clock),
      catalog: mockCatalogRuntime(rh) });
    await expect(robinhood.prepare(catalogSwapWorkflow(usdc, cbbtc, '100000000'))).rejects.toThrow('PUBLIC_WORKFLOW_UNSUPPORTED');
  });
});

describe('BUILD-BASE-001 Base mainnet swap: owner execution, L1 fee and reconciliation', () => {
  const wallet = (tx: { from: string; to: string; data: string; value: string }) => chain.apply(tx);
  it('refuses begin without GRYLOO_BASE_OWNER_EXECUTION, before persisting any attempt', async () => {
    const s = service({ executionEnabled: false }), run = await s.prepare(catalogSwapWorkflow(usdc, cbbtc, '100000000'));
    s.review(run.quote.executionId, run.quote.manifestHash);
    await expect(s.begin(run.quote.executionId, owner)).rejects.toThrow('OWNER_EXECUTION_NOT_ENABLED');
    expect(s.load(run.quote.executionId).attempts).toEqual([]);
  });
  it('refuses to prepare a request whose gas and L1 data fee the owner cannot pay', async () => {
    chain.fundNative(owner, 120_000n * 10_000_000n * 2n);
    const s = service(), id = (await s.prepare(catalogSwapWorkflow(usdc, cbbtc, '100000000'))).quote.executionId;
    s.review(id, s.load(id).quote.manifestHash);
    await expect(s.begin(id, owner)).rejects.toThrow('INSUFFICIENT_GAS_FUNDS');
  });
  it('approves, refreshes, reviews again, swaps and reconciles; evidence is MOCKED, never MAINNET_EXECUTED', async () => {
    const s = service(), id = (await s.prepare(catalogSwapWorkflow(usdc, cbbtc, '100000000'))).quote.executionId;
    s.review(id, s.load(id).quote.manifestHash);
    const approval = await s.begin(id, owner);
    expect(approval.tx).toMatchObject({ chainId: '0x2105', from: owner, to: usdc.address, value: '0x0' });
    s.report(id, approval.attempt.attemptId, { kind: 'HASH', txHash: wallet(approval.tx) });
    expect((await s.observe(id)).attempts.at(-1)?.state).toBe('CONFIRMED');
    clock += 5_000;
    const refreshed = await s.refresh(id);
    s.review(id, refreshed.quote.manifestHash);
    const swap = await s.begin(id, owner);
    expect(swap.tx.to).toBe(UNI.router);
    s.report(id, swap.attempt.attemptId, { kind: 'HASH', txHash: wallet(swap.tx) });
    const done = await s.observe(id);
    expect(done.outcome).toMatchObject({ inputSpent: '100000000', outputReceived: '100000' });
    expect(done.outcome!.evidence).toMatchObject({ environment: 'MOCKED', outcome: 'RECONCILED' });
    expect(chain.balance(cbbtc.address!, owner)).toBe(100_000n);
  });
  it('records the swap outcome only at the network confirmation depth, re-reading the receipt until then', async () => {
    const s = service({ confirmations: 2 }), id = (await s.prepare(catalogSwapWorkflow(usdc, cbbtc, '100000000'))).quote.executionId;
    s.review(id, s.load(id).quote.manifestHash);
    const approval = await s.begin(id, owner);
    s.report(id, approval.attempt.attemptId, { kind: 'HASH', txHash: wallet(approval.tx) });
    expect((await s.observe(id)).attempts.at(-1)?.state).toBe('HASH');
    chain.mine();
    expect((await s.observe(id)).attempts.at(-1)?.state).toBe('CONFIRMED');
    clock += 5_000;
    s.review(id, (await s.refresh(id)).quote.manifestHash);
    const swap = await s.begin(id, owner);
    s.report(id, swap.attempt.attemptId, { kind: 'HASH', txHash: wallet(swap.tx) });
    const shallow = await s.observe(id);
    expect(shallow.outcome).toBeNull();
    expect(shallow.attempts.at(-1)).toMatchObject({ state: 'HASH', txHash: expect.any(String) });
    chain.mine();
    expect((await s.observe(id)).outcome).toMatchObject({ inputSpent: '100000000', outputReceived: '100000', evidence: { outcome: 'RECONCILED' } });
  });
  /**
   * BUILD-FLOFI-WALLET-PARITY-MASTER-001 (P11): the worker and every open page observe the same run. Whoever reads the receipt first records the result;
   * the other's observation must then answer that result. It used to answer NO_SUBMITTED_ATTEMPT, so a page whose worker had reconciled first ended its
   * follow on an error and kept "Execution in progress" beside a Telegram notice that said the swap was executed.
   */
  it.each([['a reconciled swap', 1], ['a reverted swap', 0]] as const)('%s answers its final record to every later observation, never an error, and changes nothing', async (_name, status) => {
    chain.state.allowances.set(`${usdc.address}:${owner}:${UNI.router}`, 10n ** 12n);
    const s = service(), id = (await s.prepare(catalogSwapWorkflow(usdc, cbbtc, '100000000'))).quote.executionId;
    s.review(id, s.load(id).quote.manifestHash);
    const swap = await s.begin(id, owner);
    const txHash = wallet(swap.tx);
    if (!status) chain.state.receipts.set(txHash, { ...chain.state.receipts.get(txHash)!, status: '0x0', logs: [] });
    s.report(id, swap.attempt.attemptId, { kind: 'HASH', txHash });
    // The worker's observation.
    const settled = await s.observe(id);
    expect(settled.attempts.at(-1)?.state).toBe(status ? 'CONFIRMED' : 'REVERTED');
    expect(settled.outcome === null).toBe(!status);
    // The page's next observation, and a manual check after it.
    for (let i = 0; i < 2; i++) expect(await s.observe(id)).toEqual(settled);
    expect(s.load(id)).toEqual(settled);
  });
  it('BUILD-FLOFI-WALLET-PARITY-MASTER-001 (P11): a hash reported again is the same record; another one is refused; an unanswered request settles once its hash is known', async () => {
    chain.state.allowances.set(`${usdc.address}:${owner}:${UNI.router}`, 10n ** 12n);
    const s = service(), id = (await s.prepare(catalogSwapWorkflow(usdc, cbbtc, '100000000'))).quote.executionId;
    s.review(id, s.load(id).quote.manifestHash);
    const { attempt, tx } = await s.begin(id, owner), txHash = wallet(tx);
    // The page never received the wallet's answer; FloFi's own broadcast then records the hash, and the page's late report repeats it.
    s.report(id, attempt.attemptId, { kind: 'UNKNOWN' });
    const recorded = s.report(id, attempt.attemptId, { kind: 'HASH', txHash });
    expect(s.report(id, attempt.attemptId, { kind: 'HASH', txHash })).toEqual(recorded); expect(s.load(id)).toEqual(recorded);
    expect(() => s.report(id, attempt.attemptId, { kind: 'HASH', txHash: '0x' + 'a'.repeat(64) })).toThrow('ATTEMPT_STATE_INVALID');
    expect((await s.observe(id)).outcome).not.toBeNull();
    // Also once settled: the answer is the settled record, never an error and never a step back.
    expect(s.report(id, attempt.attemptId, { kind: 'HASH', txHash })).toEqual(s.load(id));
  });
  it('BUILD-FLOFI-WALLET-PARITY-MASTER-001 (P11): the worker keeps observing a confirmed swap until its result is recorded, and a reverted one ends Telegram and the workflow step', async () => {
    chain.state.allowances.set(`${usdc.address}:${owner}:${UNI.router}`, 10n ** 12n);
    const row = (run: PublicRun) => FLOWS['base-swap'].projector(run.quote.executionId + '.jsonl', new TextEncoder().encode(JSON.stringify(run) + '\n'))!;
    /** What Telegram's follow-up and a workflow run conclude from the run's durable row and record, through their own readers. */
    const surfaces = async (run: PublicRun) => {
      const at = new Date(T0).toISOString(), projected = { ...row(run).run, createdAt: at, updatedAt: at, attentionRequired: false }, runId = run.quote.executionId, workflowHash = semanticWorkflowHash(run.workflow as never);
      const runtime = { runs: async () => ({ ok: true, value: [projected] }), run: async () => ({ ok: true, value: projected }), record: async () => ({ ok: true, value: run }), evidence: async () => ({ ok: true, value: run.outcome
        ? { environment: 'MOCKED', outcome: 'RECONCILED', bundleHash: run.outcome.evidenceBundleHash } : null }) } as unknown as EngineRuntime;
      const handoff = { handoffId: 'apr_' + 'a'.repeat(26), status: 'APPLIED', shareStatus: true, claimed: { namespace: 'eip155', address: owner }, claimedAt: new Date(T0), expiresAt: new Date(T0 + 3_600_000),
        plan: { flow: 'base-swap', steps: [] }, runIds: [runId], workflowHash };
      const step = await observeOwnerStep(runtime, { flow: 'base-swap', wallet: owner, workflowHash, claimedAt: new Date(T0), chain: 'eip155:8453', now: new Date(T0) });
      const shared = await sharedRunsRead(handoff as never, runtime, { bindRuns: async () => undefined } as never);
      const planned = plannedNotifications('EN', handoff as never, { status: 'APPLIED', runs: shared!.runs, runsComplete: shared!.complete } as never);
      return { step: step.verdict, code: 'code' in step ? step.code : null, done: planned.done, said: planned.due.at(-1)!.text };
    };
    const swap = async (s: PublicTestnetService) => {
      const id = (await s.prepare(catalogSwapWorkflow(usdc, cbbtc, '100000000'))).quote.executionId; s.review(id, s.load(id).quote.manifestHash);
      const { attempt, tx } = await s.begin(id, owner), txHash = wallet(tx); s.report(id, attempt.attemptId, { kind: 'HASH', txHash }); return { id, txHash };
    };
    // The receipt was read; the balances after it were not. The worker must come back (it used to stop here for good on this network).
    const s = service(), { id } = await swap(s), read = chain.rpc;
    let refused = 0; const flaky = createPublicTestnetService({ rpc: async () => { throw new Error('PUBLIC_NETWORK_UNAVAILABLE'); }, rpcs: { 'eip155:8453': async (method, params) => {
      if (method === 'eth_call' && s.load(id).attempts.at(-1)?.state === 'CONFIRMED') { refused++; throw new Error('PUBLIC_RPC_UNAVAILABLE'); } return read(method, params); } },
      journalDir: dirs.at(-1)!, idPrefix: 'bas', now: () => new Date(clock), catalog: mockCatalogRuntime(catalog) });
    await expect(flaky.observe(id)).rejects.toThrow('PUBLIC_RPC_UNAVAILABLE'); expect(refused).toBeGreaterThan(0);
    expect(s.load(id)).toMatchObject({ outcome: null, attempts: [{ state: 'CONFIRMED' }] });
    expect(row(s.load(id))).toMatchObject({ run: { status: 'CONFIRMED', needsObservation: true, errorCode: null }, work: [{ kind: 'reconcile' }] });
    expect(await surfaces(s.load(id))).toMatchObject({ step: 'UNCERTAIN', done: false });
    const done = await s.observe(id);
    expect(row(done)).toMatchObject({ run: { status: 'RECONCILED', needsObservation: false, errorCode: null } }); expect(await surfaces(done)).toMatchObject({ step: 'RECONCILED', done: true });
    // A reverted swap is over: every reader is told so, once, and nothing keeps following it.
    const t = service(), reverted = await swap(t); chain.state.receipts.set(reverted.txHash, { ...chain.state.receipts.get(reverted.txHash)!, status: '0x0', logs: [] });
    const failed = await t.observe(reverted.id);
    expect(row(failed)).toMatchObject({ run: { status: 'REVERTED', needsObservation: false, errorCode: 'SUBMISSION_REVERTED' } });
    expect(await surfaces(failed)).toMatchObject({ step: 'FAILED', code: 'SUBMISSION_REVERTED', done: true, said: expect.stringContaining('SUBMISSION_REVERTED') });
    // A reverted approval may be asked for again: it names no failure and its step stays open.
    chain.state.allowances.clear();
    const u = service(), { id: approvalRun, txHash: approvalHash } = await swap(u); chain.state.receipts.set(approvalHash, { ...chain.state.receipts.get(approvalHash)!, status: '0x0', logs: [] });
    const approval = await u.observe(approvalRun);
    expect(approval.attempts).toMatchObject([{ step: 'approval', state: 'REVERTED' }]); expect(row(approval)).toMatchObject({ run: { needsObservation: false, errorCode: null } });
    expect(await surfaces(approval)).toMatchObject({ step: 'OPEN', done: false });
  });
  it('keeps an uncertain wallet result observation-only', async () => {
    chain.state.allowances.set(`${usdc.address}:${owner}:${UNI.router}`, 10n ** 12n);
    const s = service(), id = (await s.prepare(catalogSwapWorkflow(usdc, cbbtc, '100000000'))).quote.executionId;
    s.review(id, s.load(id).quote.manifestHash);
    const begun = await s.begin(id, owner);
    s.report(id, begun.attempt.attemptId, { kind: 'UNKNOWN' });
    await expect(s.begin(id, owner)).rejects.toThrow('ATTEMPT_ALREADY_ACTIVE');
  });
});

describe('BUILD-FLOFI-BRIDGE-LIVE-FIX-003 native ETH on Base: swaps in and out, wrap and unwrap', () => {
  const ETH = { chain: 'eip155:8453', address: null, decimals: 18, officialId: null } as const;
  const ref = (a: CanonicalAsset) => ({ chain: a.chain, address: a.address!, decimals: a.decimals, officialId: null });
  const nativeWorkflow = (input: CatalogAssetRef, output: CatalogAssetRef, amount: string, slippageBps: number): SemanticWorkflow =>
    ({ schemaVersion: '1.0.0', workflowId: 'workflow-local', revision: 1, nodes: [createCatalogSwapNode('node-002', { chain: 'eip155:8453', input, output, amount, slippageBps })], resourceEdges: [] });
  const wallet = (tx: { from: string; to: string; data: string; value: string }) => chain.apply(tx);
  async function run(workflow: SemanticWorkflow) {
    const s = service(), id = (await s.prepare(workflow)).quote.executionId;
    s.review(id, s.load(id).quote.manifestHash);
    return { s, id };
  }
  it('keeps an explicit 5% tolerance and exact minimum in the reviewed wallet payload', async () => {
    chain.fundNative(owner, 10n ** 18n);
    const { s, id } = await run(nativeWorkflow(ETH, ref(usdc), '1000000000000000', 500));
    const q = s.load(id).quote;
    const minimum = BigInt(q.expectedOut) * 9500n / 10_000n;
    expect(q).toMatchObject({ slippageBps: 500, minimumOut: minimum.toString() });
    expect(decodeNativeSwap(fromHex((await s.begin(id, owner)).tx.data), UNI.weth).amountOutMinimum).toBe(minimum);
  });
  it('A — native ETH → USDC: a native quote (never WETH), no approval, value = amount in, receipt-reconciled with gas kept apart', async () => {
    chain.fundNative(owner, 10n ** 18n);
    const { s, id } = await run(nativeWorkflow(ETH, ref(usdc), '1000000000000000', 100));
    const q = s.load(id).quote;
    expect(q).toMatchObject({ native: 'INPUT', inputToken: NATIVE_ETH, inputSymbol: 'ETH', inputDecimals: 18, outputToken: usdc.address, fee: 500 });
    expect(q.conversion).toBeUndefined();
    const begun = await s.begin(id, owner);
    expect(begun.attempt.step).toBe('swap');
    expect(begun.tx).toMatchObject({ to: UNI.router, value: '0x' + (10n ** 15n).toString(16) });
    expect(decodeNativeSwap(fromHex(begun.tx.data), UNI.weth)).toMatchObject({ native: 'INPUT', tokenIn: UNI.weth, tokenOut: usdc.address, recipient: owner, amountIn: 10n ** 15n,
      amountOutMinimum: BigInt(q.minimumOut) });
    // BUILD-FLOFI-EXECUTION-RECONCILIATION-002: the Base native multicall carries the Review expiry plus the execution margin as its deadline.
    expect(begun.tx.data.slice(0, 10)).toBe('0x5ae401dc');
    expect(BigInt('0x' + begun.tx.data.slice(10, 74))).toBe(BigInt(onchainSwapDeadline(q.expiresAt)));
    const nativeBefore = chain.state.native.get(owner)!;
    s.report(id, begun.attempt.attemptId, { kind: 'HASH', txHash: wallet(begun.tx) });
    const done = await s.observe(id);
    expect(done.outcome).toMatchObject({ inputSpent: '1000000000000000', outputReceived: q.expectedOut });
    const gas = BigInt(done.attempts.at(-1)!.receipt!.gasCostWei);
    expect(nativeBefore - chain.state.native.get(owner)!).toBe(10n ** 15n + gas);
    expect(chain.balance(UNI.weth, owner)).toBe(0n);
    expect(done.outcome!.evidence.reconciliation.balances[0]!.asset).toEqual({ chainId: 'eip155:8453', nativeId: 'ETH', decimals: 18 });
    expect(done.outcome!.evidence.reconciliation.allowances).toEqual([]);
    expect(done.outcome!.evidence.reconciliation.limitations).toContain('NATIVE_ETH_RECEIPT_RECONCILED');
  });
  it('B — USDC → native ETH: exact approval, then the swap pays the router and unwrapWETH9 pays the owner native ETH (≥ minimum)', async () => {
    const { s, id } = await run(nativeWorkflow(ref(usdc), ETH, '100000000', 100));
    const q = s.load(id).quote;
    expect(q).toMatchObject({ native: 'OUTPUT', outputToken: NATIVE_ETH, outputSymbol: 'ETH', outputDecimals: 18 });
    const approval = await s.begin(id, owner);
    expect(approval.tx).toMatchObject({ to: usdc.address, value: '0x0' });
    s.report(id, approval.attempt.attemptId, { kind: 'HASH', txHash: wallet(approval.tx) });
    await s.observe(id);
    clock += 5_000;
    s.review(id, (await s.refresh(id)).quote.manifestHash);
    const swap = await s.begin(id, owner), minimum = BigInt(s.load(id).quote.minimumOut);
    expect(swap.tx).toMatchObject({ to: UNI.router, value: '0x0' });
    expect(decodeNativeSwap(fromHex(swap.tx.data), UNI.weth)).toMatchObject({ native: 'OUTPUT', recipient: owner, amountOutMinimum: minimum });
    const nativeBefore = chain.state.native.get(owner)!;
    s.report(id, swap.attempt.attemptId, { kind: 'HASH', txHash: wallet(swap.tx) });
    const done = await s.observe(id);
    const received = BigInt(done.outcome!.outputReceived), gas = BigInt(done.attempts.at(-1)!.receipt!.gasCostWei);
    expect(received).toBeGreaterThanOrEqual(minimum);
    // The gas the owner paid is never read as a missing output: native delta = received − gas.
    expect(chain.state.native.get(owner)! - nativeBefore).toBe(received - gas);
    expect(chain.balance(UNI.weth, owner)).toBe(0n);
  });
  /**
   * BUILD-FLOFI-E2E-RELIABILITY-001 — the 2026-11-01 production reproduction (canonical records of runs bas-08aa…/bas-76e5…): 1 USDC → native
   * ETH on Base, 100 bps. The Review bound the 0.3% tier; 26 s later the best tier was the 0.01% one and the reviewed tier quoted 0.014% less, so
   * `begin` retired the Review (QUOTE_CHANGED_REVIEW_REQUIRED, "could not complete this simulation" in chat). The second run's approval landed,
   * and the swap `begin` 29 s after the quote retired the Review again on a 0.034% move: a confirmed approval and no swap. Now both steps run
   * under the one Review, on the reviewed tier, with the reviewed minimum.
   */
  it('P0 reproduction — USDC → native ETH: tier switch and small moves after Review neither retire it nor strand the approval', async () => {
    const R0 = 4001n * 10n ** 23n, pool = (fee: number, rate: bigint) => chain.addPool(usdc.address!, weth.address!, { fee, liquidity: 10n ** 20n, rate: { [usdc.address!]: rate } });
    pool(3000, R0);
    const { s, id } = await run(nativeWorkflow(ref(usdc), ETH, '1000000', 100));
    const reviewed = s.load(id).quote;
    expect(reviewed).toMatchObject({ native: 'OUTPUT', fee: 3000, slippageBps: 100 });
    // After Review: the reviewed tier −0.014%, and the 0.01% tier becomes the best one.
    clock += 26_000; pool(3000, R0 * 99_986n / 100_000n); pool(100, R0 * 99_990n / 100_000n);
    const approval = await s.begin(id, owner);
    expect(approval.attempt).toMatchObject({ step: 'approval', manifestHash: reviewed.manifestHash });
    expect(approval.tx).toMatchObject({ to: usdc.address, value: '0x0' });
    s.report(id, approval.attempt.attemptId, { kind: 'HASH', txHash: wallet(approval.tx) });
    expect((await s.observe(id)).attempts.at(-1)).toMatchObject({ step: 'approval', state: 'CONFIRMED' });
    // The swap, 29 s after the quote, after a further −0.034% move: the same Review, the reviewed tier and minimum, no new approval.
    clock += 3_000; pool(3000, R0 * 99_952n / 100_000n);
    expect(s.load(id).reviewedManifestHash).toBe(reviewed.manifestHash);
    const swap = await s.begin(id, owner);
    expect(swap.attempt).toMatchObject({ step: 'swap', manifestHash: reviewed.manifestHash, authorizedMinimumOutput: reviewed.minimumOut });
    expect(decodeNativeSwap(fromHex(swap.tx.data), UNI.weth)).toMatchObject({ native: 'OUTPUT', fee: 3000, recipient: owner, amountIn: 1_000_000n,
      amountOutMinimum: BigInt(reviewed.minimumOut) });
    const nativeBefore = chain.state.native.get(owner)!;
    s.report(id, swap.attempt.attemptId, { kind: 'HASH', txHash: wallet(swap.tx) });
    const done = await s.observe(id);
    const received = BigInt(done.outcome!.outputReceived), gas = BigInt(done.attempts.at(-1)!.receipt!.gasCostWei);
    expect(received).toBeGreaterThanOrEqual(BigInt(reviewed.minimumOut));
    expect(chain.state.native.get(owner)! - nativeBefore).toBe(received - gas);
    expect(chain.balance(UNI.weth, owner)).toBe(0n);
    expect(done.attempts.map(a => [a.step, a.state])).toEqual([['approval', 'CONFIRMED'], ['swap', 'CONFIRMED']]);
    // A repeated Continue/Execute after the outcome never prepares another transaction.
    await expect(s.begin(id, owner)).rejects.toThrow('ATTEMPT_ALREADY_ACTIVE');
  });
  it('after a landed approval, a material move or expiry needs a fresh Review of the swap only — the approval stays confirmed and is not repeated', async () => {
    const { s, id } = await run(nativeWorkflow(ref(usdc), ETH, '1000000', 100));
    const reviewed = s.load(id).quote;
    const approval = await s.begin(id, owner);
    s.report(id, approval.attempt.attemptId, { kind: 'HASH', txHash: wallet(approval.tx) });
    await s.observe(id);
    // −2% on a 1% Review: below the reviewed minimum.
    chain.addPool(usdc.address!, weth.address!, { fee: 500, liquidity: 10n ** 20n, rate: { [usdc.address!]: 392n * 10n ** 24n } });
    await expect(s.begin(id, owner)).rejects.toThrow('QUOTE_CHANGED_REVIEW_REQUIRED');
    const presented = s.load(id);
    expect(presented.reviewedManifestHash).toBeNull();
    expect(presented.quote.manifestHash).not.toBe(reviewed.manifestHash);
    expect(BigInt(presented.quote.expectedOut)).toBeLessThan(BigInt(reviewed.minimumOut));
    expect(presented.attempts.map(a => [a.step, a.state])).toEqual([['approval', 'CONFIRMED']]);
    // Expiry of that new quote before its Review: the swap's own fresh quote (refresh) is reviewed; still no second approval.
    clock += 61_000;
    s.review(id, (await s.refresh(id)).quote.manifestHash);
    const swap = await s.begin(id, owner);
    expect(swap.attempt.step).toBe('swap');
    expect(s.load(id).attempts.filter(a => a.step === 'approval')).toHaveLength(1);
  });
  it('one run, one wallet: after A\'s approval landed, another wallet cannot begin the swap of that run (Review binds no owner)', async () => {
    const other = '0x2222222222222222222222222222222222222222';
    chain.fund(usdc.address!, other, 1_000_000_000n); chain.fundNative(other, 10n ** 17n);
    chain.state.allowances.set(`${usdc.address}:${other}:${UNI.router}`, 10n ** 12n);
    const { s, id } = await run(nativeWorkflow(ref(usdc), ETH, '1000000', 100));
    const approval = await s.begin(id, owner);
    s.report(id, approval.attempt.attemptId, { kind: 'HASH', txHash: wallet(approval.tx) });
    await s.observe(id);
    await expect(s.begin(id, other)).rejects.toThrow('OWNER_REVIEW_MISMATCH');
    expect(s.load(id).attempts.map(a => a.account)).toEqual([owner]);
    expect((await s.begin(id, owner)).attempt.step).toBe('swap');
  });
  it('G/H — wrap ETH → WETH and unwrap WETH → ETH are WETH9 deposit/withdraw of exactly the amount (1:1, no pool, no approval)', async () => {
    chain.fundNative(owner, 10n ** 18n);
    const wrapped = await run(nativeWorkflow(ETH, ref(weth), '10000000000000000', 0));
    expect(wrapped.s.load(wrapped.id).quote).toMatchObject({ conversion: 'WRAP', native: 'INPUT', expectedOut: '10000000000000000', minimumOut: '10000000000000000', pool: UNI.weth, fee: 0 });
    const deposit = await wrapped.s.begin(wrapped.id, owner);
    expect(deposit.tx).toMatchObject({ to: UNI.weth, data: '0xd0e30db0', value: '0x' + (10n ** 16n).toString(16) });
    wrapped.s.report(wrapped.id, deposit.attempt.attemptId, { kind: 'HASH', txHash: wallet(deposit.tx) });
    expect((await wrapped.s.observe(wrapped.id)).outcome).toMatchObject({ inputSpent: '10000000000000000', outputReceived: '10000000000000000' });
    expect(chain.balance(UNI.weth, owner)).toBe(10n ** 16n);
    const unwrapped = await run(nativeWorkflow(ref(weth), ETH, '10000000000000000', 0));
    const withdraw = await unwrapped.s.begin(unwrapped.id, owner);
    expect(withdraw.attempt.step).toBe('swap');
    expect(withdraw.tx).toMatchObject({ to: UNI.weth, value: '0x0', data: '0x2e1a7d4d' + (10n ** 16n).toString(16).padStart(64, '0') });
    unwrapped.s.report(unwrapped.id, withdraw.attempt.attemptId, { kind: 'HASH', txHash: wallet(withdraw.tx) });
    expect((await unwrapped.s.observe(unwrapped.id)).outcome).toMatchObject({ inputSpent: '10000000000000000', outputReceived: '10000000000000000' });
    expect(chain.balance(UNI.weth, owner)).toBe(0n);
  });
  it('refuses a native-ETH request the owner cannot pay together with its network fee', async () => {
    chain.fundNative(owner, 10n ** 15n);
    const { s, id } = await run(nativeWorkflow(ETH, ref(usdc), '1000000000000000', 100));
    await expect(s.begin(id, owner)).rejects.toThrow('INSUFFICIENT_GAS_FUNDS');
    chain.fundNative(owner, 10n ** 14n);
    await expect(s.begin(id, owner)).rejects.toThrow('INSUFFICIENT_INPUT');
    expect(s.load(id).attempts).toEqual([]);
  });
  it('never accepts native delivery from a Transfer alone: a receipt without the router\'s unwrap, or paying someone else, is a mismatch', async () => {
    chain.state.allowances.set(`${usdc.address}:${owner}:${UNI.router}`, 10n ** 12n);
    const { s, id } = await run(nativeWorkflow(ref(usdc), ETH, '100000000', 100));
    const swap = await s.begin(id, owner), hash = wallet(swap.tx);
    const receipt = chain.state.receipts.get(hash)!;
    chain.state.receipts.set(hash, { ...receipt, logs: (receipt.logs as Record<string, unknown>[]).filter(log => (log.topics as string[])[0] !== WITHDRAWAL_TOPIC) });
    s.report(id, swap.attempt.attemptId, { kind: 'HASH', txHash: hash });
    await expect(s.observe(id)).rejects.toThrow('TRANSACTION_MISMATCH');
    expect(s.load(id).outcome).toBeNull();
  });
});

describe('MASTER-003 P05: the network fee of a swap on Base, from its Review to the wallet request and the receipt', () => {
  // The approval uses 55,000 gas and the swap after it 118,000 (130,000 before refunds); the network asks 10,000,000 wei per gas and 25 gwei of L1 data fee.
  const GAS = [{ used: 55_000n, most: 56_000n }, { used: 118_000n, most: 130_000n }], MAX = 20_000_000n, TIP = 1_000_000n, L1 = 25_000_000_000n;
  const toCbbtc = () => catalogSwapWorkflow(usdc, cbbtc, '100000000');
  /** 0.001 ETH in: a swap to USDC, or a wrap to WETH. */
  const fromEth = (to: CanonicalAsset): SemanticWorkflow => ({ schemaVersion: '1.0.0', workflowId: 'workflow-local', revision: 1, resourceEdges: [], nodes: [createCatalogSwapNode('node-002', { chain: 'eip155:8453', amount: '1000000000000000',
    slippageBps: to === weth ? 0 : 50, input: { chain: 'eip155:8453', address: null, decimals: 18, officialId: null }, output: { chain: to.chain, address: to.address!, decimals: to.decimals, officialId: null } })] });
  const allow = (amount = 10n ** 12n) => chain.state.allowances.set(`${usdc.address!.toLowerCase()}:${owner}:${UNI.router.toLowerCase()}`, amount);
  const reviewed = async (s: PublicTestnetService, workflow = toCbbtc()) => { const run = await s.prepare(workflow, owner); s.review(run.quote.executionId, run.quote.manifestHash); return s.load(run.quote.executionId); };
  const signed = (tx: { gas: string; maxFeePerGas?: string; maxPriorityFeePerGas?: string }) => [BigInt(tx.gas), BigInt(tx.maxFeePerGas ?? 0), BigInt(tx.maxPriorityFeePerGas ?? 0)];
  const settle = async (s: PublicTestnetService, id: string, begun: Awaited<ReturnType<PublicTestnetService['begin']>>) => {
    s.report(id, begun.attempt.attemptId, { kind: 'HASH', txHash: chain.apply(begun.tx) }); const run = await s.observe(id); clock += 2_000; return run; };

  it('approval and swap are measured in order; the wallet is asked for exactly the shown gas limits and fees, and pays no more than the shown maximum', async () => {
    chain.state.simulatedGas = GAS;
    const s = service(), run = await reviewed(s), id = run.quote.executionId, fee = run.quote.networkFee!;
    expect(fee).toEqual({ owner, method: 'eth_simulateV1', gasPrice: '10000000', maxFeePerGas: String(MAX), maxPriorityFeePerGas: String(TIP), requests: [
      { step: 'approval', gasEstimate: '55000', gasLimit: '84000', l1FeeWei: String(L1), l1FeeMaximumWei: String(2n * L1) },
      { step: 'swap', gasEstimate: '118000', gasLimit: '195000', l1FeeWei: String(L1), l1FeeMaximumWei: String(2n * L1) }],
      estimatedWei: String(173_000n * 10_000_000n + 2n * L1), maximumWei: String(279_000n * MAX + 4n * L1) });
    chain.state.gasUsed = 55_000n;
    const approval = await s.begin(id, owner);
    expect(approval.attempt.step).toBe('approval'); expect(signed(approval.tx)).toEqual([84_000n, MAX, TIP]);
    await settle(s, id, approval);
    // The same Review covers the swap: nothing is quoted or reviewed again.
    chain.state.gasUsed = 118_000n;
    const swap = await s.begin(id, owner);
    expect([swap.attempt.step, swap.attempt.manifestHash]).toEqual(['swap', run.quote.manifestHash]); expect(signed(swap.tx)).toEqual([195_000n, MAX, TIP]);
    // The wallet keeps its own nonce, and the page accepts nothing but these fees.
    for (const begun of [approval, swap]) {
      expect(begun.tx).not.toHaveProperty('nonce');
      const matches = (tx: object) => swapWalletRequestMatches(run.quote, begun.attempt.step, { ...begun.tx, ...tx }, BASE_MAINNET_SWAP, owner);
      expect(matches({})).toBe(true);
      for (const other of [{ gas: '0x1' }, { maxFeePerGas: '0x1' }, { maxPriorityFeePerGas: '0x1' }, { maxFeePerGas: undefined }, { maxPriorityFeePerGas: undefined }]) expect(matches(other)).toBe(false);
    }
    expect([approval, swap].reduce((sum, { tx }) => sum + BigInt(tx.gas) * BigInt(tx.maxFeePerGas!), 4n * L1)).toBe(BigInt(fee.maximumWei));
    const done = await settle(s, id, swap);
    expect(done.outcome).toMatchObject({ outputReceived: '100000' });
    // What was paid comes from the two receipts, not from the Review: here the estimate exactly, below the maximum.
    const paid = done.attempts.reduce((sum, attempt) => sum + BigInt(attempt.receipt!.gasCostWei), 0n);
    expect(String(paid)).toBe(fee.estimatedWei); expect(paid).toBeLessThan(BigInt(fee.maximumWei));
  });
  it.each([['an allowance that already covers it', () => { allow(); return toCbbtc(); }, '0x0'], ['native ETH in, which needs none', () => fromEth(usdc), '0x38d7ea4c68000'],
    ['wrapping ETH', () => fromEth(weth), '0x38d7ea4c68000']] as const)('one request with %s: the exact call is estimated alone', async (_name, workflow, value) => {
    const s = service(), run = await reviewed(s, workflow()), fee = run.quote.networkFee!;
    expect(fee).toMatchObject({ owner, method: 'eth_estimateGas', requests: [{ step: 'swap', gasEstimate: '120000', gasLimit: '180000' }], estimatedWei: String(120_000n * 10_000_000n + L1), maximumWei: String(180_000n * MAX + 2n * L1) });
    const swap = await s.begin(run.quote.executionId, owner);
    expect([swap.attempt.step, swap.tx.value]).toEqual(['swap', value]); expect(signed(swap.tx)).toEqual([180_000n, MAX, TIP]);
    expect((await settle(s, run.quote.executionId, swap)).outcome).not.toBeNull();
  });
  it('leaves room for what a refund took off when the node reports only the gas charged', async () => {
    chain.state.simulatedGas = GAS.map(({ used }) => ({ used }));
    const fee = (await reviewed(service())).quote.networkFee!;
    // A refund takes off at most a fifth of the gas used: 55,000 was at most 68,750 before it, and 118,000 at most 147,500. The limits are 150% of that.
    expect(fee.requests.map(item => [item.gasEstimate, item.gasLimit])).toEqual([['55000', '103125'], ['118000', '221250']]);
  });
  it('a node that cannot run the requests in order shows the approval alone; the swap then goes as before, with the fee the wallet sets', async () => {
    chain.state.simulates = false;
    const s = service(), run = await reviewed(s), id = run.quote.executionId;
    expect(run.quote.networkFee).toMatchObject({ method: 'eth_estimateGas', requests: [{ step: 'approval', gasLimit: '180000' }], maximumWei: String(180_000n * MAX + 2n * L1) });
    const approval = await s.begin(id, owner);
    expect(signed(approval.tx)).toEqual([180_000n, MAX, TIP]); await settle(s, id, approval);
    const swap = await s.begin(id, owner);
    expect(swap.tx).not.toHaveProperty('maxFeePerGas'); expect(BigInt(swap.tx.gas)).toBe(144_000n);
    expect(swapWalletRequestMatches(run.quote, 'swap', swap.tx, BASE_MAINNET_SWAP, owner)).toBe(true);
    // An approval whose fee was not shown is never part of the Review.
    expect(swapWalletRequestMatches({ ...run.quote, networkFee: { ...run.quote.networkFee!, requests: [] } }, 'approval', approval.tx, BASE_MAINNET_SWAP, owner)).toBe(false);
  });
  it.each<[string, (method: string, params: readonly unknown[]) => unknown]>([
    ['the account is a contract (it does not send this request itself)', method => method === 'eth_getCode' ? '0x6000' : undefined],
    ['the tip cannot be read', method => { if (method === 'eth_maxPriorityFeePerGas') throw new Error('PUBLIC_RPC_UNAVAILABLE'); }],
    ['the network suggests no tip', method => method === 'eth_maxPriorityFeePerGas' ? '0x0' : undefined],
    ['the L1 data fee cannot be read', (method, params) => { if (method === 'eth_call' && (params[0] as { data: string }).data.startsWith('0xf1c7a58b')) throw new Error('PUBLIC_RPC_UNAVAILABLE'); }],
    ['the exact call would revert', method => { if (method === 'eth_estimateGas') throw new Error('execution reverted'); }],
  ])('no fee is shown when %s: the quote stands without one, and nothing is guessed', async (_name, answer) => {
    allow(); let during = true;
    const s = service({ rpc: async (method, params) => { const known = during && !(method === 'eth_getCode' && String(params[0]) !== owner) ? answer(method, params) : undefined; return known ?? chain.rpc(method, params); } });
    const run = await reviewed(s);
    expect(run.quote.networkFee).toBeUndefined(); expect(run.quote).toMatchObject({ expectedOut: '100000' });
    during = false;
    const swap = await s.begin(run.quote.executionId, owner);
    expect(swap.tx).not.toHaveProperty('maxFeePerGas'); expect(BigInt(swap.tx.gas)).toBe(144_000n);
  });
  it('a quote made without a wallet carries no fee, and one made for a wallet is executed by that wallet only', async () => {
    const s = service();
    expect((await s.prepare(toCbbtc())).quote.networkFee).toBeUndefined();
    const run = await reviewed(s), other = '0x' + '2'.repeat(40);
    await expect(s.begin(run.quote.executionId, other)).rejects.toThrow('OWNER_REVIEW_MISMATCH');
    expect(s.load(run.quote.executionId).attempts).toEqual([]);
  });
  it.each<[string, () => void, string]>([
    ['the price per gas passes the reviewed maximum', () => { chain.state.gasPrice = MAX + 1n; }, 'SWAP_FEES_CHANGED_REVIEW_REQUIRED'],
    ['the L1 data fee passes its reviewed bound', () => { chain.state.l1Fee = 2n * L1 + 1n; }, 'SWAP_FEES_CHANGED_REVIEW_REQUIRED'],
    ['the call needs more gas than the reviewed limit leaves', () => { chain.state.gasUsed = 150_001n; }, 'SWAP_FEES_CHANGED_REVIEW_REQUIRED'],
    ['an approval the Review did not show is needed', () => { allow(0n); }, 'OWNER_STATE_CHANGED_REVIEW_REQUIRED'],
  ])('needs a new Review, which shows the new fee, when %s', async (_name, change, code) => {
    allow(); const s = service(), run = await reviewed(s), id = run.quote.executionId;
    change();
    await expect(s.begin(id, owner)).rejects.toThrow(code);
    const renewed = s.load(id);
    expect(renewed.attempts).toEqual([]); expect(renewed.reviewedManifestHash).toBeNull();
    expect(renewed.quote.networkFee!.maximumWei).not.toBe(run.quote.networkFee!.maximumWei); expect(renewed.quote.manifestHash).not.toBe(run.quote.manifestHash);
    s.review(id, renewed.quote.manifestHash);
    const begun = await s.begin(id, owner), shown = renewed.quote.networkFee!.requests[0]!;
    expect(signed(begun.tx)).toEqual([BigInt(shown.gasLimit), BigInt(renewed.quote.networkFee!.maxFeePerGas), BigInt(renewed.quote.networkFee!.maxPriorityFeePerGas)]);
  });
  it('stands while everything still fits: a dearer block, a dearer L1 and a larger estimate change nothing the wallet is asked for', async () => {
    allow(); const s = service(), run = await reviewed(s);
    chain.state.gasPrice = MAX; chain.state.l1Fee = 2n * L1; chain.state.gasUsed = 150_000n;
    expect(signed((await s.begin(run.quote.executionId, owner)).tx)).toEqual([180_000n, MAX, TIP]);
  });
  it('refuses a wallet that cannot pay the maximum it would sign, and a stored fee that is not the reviewed one', async () => {
    allow(); const s = service(), run = await reviewed(s), id = run.quote.executionId;
    chain.fundNative(owner, 180_000n * MAX + L1 - 1n);
    await expect(s.begin(id, owner)).rejects.toThrow('INSUFFICIENT_GAS_FUNDS');
    chain.fundNative(owner, 180_000n * MAX + L1);
    const file = join(dirs.at(-1)!, `${id}.json`), lines = readFileSync(file, 'utf8');
    writeFileSync(file, lines.replaceAll(`"maxFeePerGas":"${MAX}"`, '"maxFeePerGas":"99000000000"'));
    await expect(s.begin(id, owner)).rejects.toThrow('QUOTE_BINDING_INVALID');
    writeFileSync(file, lines);
    expect((await s.begin(id, owner)).attempt.step).toBe('swap');
  });
  it('a Review that expired, or a swap refreshed after its approval, shows the fee of the wallet that continues', async () => {
    const s = service(), guest = await s.prepare(toCbbtc()), id = guest.quote.executionId;
    s.review(id, guest.quote.manifestHash); clock += 60_000; chain.mine();
    await expect(s.begin(id, owner)).rejects.toThrow('QUOTE_EXPIRED_REVIEW_REQUIRED');
    expect(s.load(id).quote.networkFee).toMatchObject({ owner, requests: [{ step: 'approval' }, { step: 'swap' }] });
    s.review(id, s.load(id).quote.manifestHash); await settle(s, id, await s.begin(id, owner));
    expect((await s.refresh(id)).quote.networkFee).toMatchObject({ owner, method: 'eth_estimateGas', requests: [{ step: 'swap' }] });
  });
});
