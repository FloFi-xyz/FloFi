// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-AVALANCHE-001: sends, swaps and Aave on Avalanche C-Chain through the unchanged services, on MOCKED chains. No wallet key, public endpoint or real funds: every evidence here is MOCKED. The
 * chain double answers without `eth_simulateV1`, as the network's public nodes do.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
vi.hoisted(() => { process.env.NEXT_PUBLIC_FLOFI_AVALANCHE = 'on'; });
import { AAVE_V3_AVALANCHE as AAVE, AVALANCHE_C_CHAIN, catalogAsset, parseAvalancheTokenList, UNISWAP_V3_AVALANCHE as UNI, type AssetCatalog } from '@defi-workflow-engine/action-registry';
import { createBorrowNode, createCatalogSwapNode, createNativeTransferNode, createRepayNode, createSupplyNode, createTokenTransferNode, createWithdrawNode, type SemanticWorkflow } from '@defi-workflow-engine/workflow-contracts';
import { createPublicTestnetService } from './public-testnet-service';
import { createRobinhoodTransferService } from './robinhood-transfer-service';
import { createRobinhoodMockChain, mockCatalogRuntime } from './robinhood-mainnet.test-harness';
import { createSupplyService } from './supply-service';
import { projectSimulation as presentation } from '../domain/simulation-presentation';
import { dappReviewContext } from '../engine/strategy-engine';
import { assertSafeOutput, projectSimulation } from '../mcp/simulation';
// @ts-expect-error The MOCKED loopback harness is plain JavaScript shared with the browser suite.
import { createSupplyHarness, mockAllowanceSlot, REPAY_OWNER } from '../../e2e/supply-harness.mjs';

const CHAIN = AVALANCHE_C_CHAIN.chain, OWNER = '0x1111111111111111111111111111111111111111', RECIPIENT = '0x3333333333333333333333333333333333333333';
const LIST = JSON.stringify({ name: 'Uniswap Labs Default', timestamp: '2026-12-01T00:00:00.000Z', version: { major: 1, minor: 0, patch: 0 },
  tokens: [{ chainId: 43114, symbol: 'JOE', name: 'JoeToken', address: '0x6e84a6216eA6dACC71eE8E6b0a5B7322EEbC0fDd', decimals: 18 }] });
let now: number, catalog: AssetCatalog, chain: ReturnType<typeof createRobinhoodMockChain>;
const dirs: string[] = [], dir = () => { const path = mkdtempSync(join(tmpdir(), 'flofi-avalanche-')); dirs.push(path); return path; };
const flow = (node: SemanticWorkflow['nodes'][number]): SemanticWorkflow => ({ schemaVersion: '1.0.0', workflowId: 'workflow-local', revision: 1, nodes: [node], resourceEdges: [] });
const ref = (symbol: string) => { const asset = catalogAsset(catalog, { symbol })!; return { chain: CHAIN, address: asset.address, decimals: asset.decimals, officialId: null }; };
const swap = (input: string, output: string, amount: string) => flow(createCatalogSwapNode('node-002', { chain: CHAIN, amount, slippageBps: [input, output].every(symbol => symbol.endsWith('AVAX')) ? 0 : 50, input: ref(input), output: ref(output) }));
const native = (amount = '10000000000000000', recipient = RECIPIENT) => flow(createNativeTransferNode('node-002', { chain: CHAIN, amount, recipient }));
const token = (amount = '5000000') => flow(createTokenTransferNode('node-002', { chain: CHAIN, amount, recipient: RECIPIENT, token: { address: UNI.usdc, decimals: 6, officialId: null } }));
const swaps = (path = dir(), enabled = true) => createPublicTestnetService({ rpc: async () => { throw Error('NO_FALLBACK'); }, rpcs: { [CHAIN]: chain.rpc }, idPrefix: 'avs', journalDir: path, now: () => new Date(now), catalog: mockCatalogRuntime(catalog, enabled) });
const transfers = (path = dir(), enabled = true) => createRobinhoodTransferService({ rpcs: { [CHAIN]: chain.rpc }, idPrefix: 'avt', journalDir: path, now: () => now, provenance: 'MOCKED', catalogFor: async () => catalog, executionEnabled: enabled });
beforeEach(() => {
  now = Date.parse('2027-01-01T12:00:00Z'); catalog = parseAvalancheTokenList(LIST, new Date(now).toISOString()); chain = createRobinhoodMockChain(catalog, { now: () => now }); chain.state.simulates = false;
  chain.fundNative(OWNER, 10n ** 18n); chain.fund(UNI.usdc, OWNER, 1_000_000_000n); chain.fund(UNI.weth, OWNER, 10n ** 18n);
  chain.addPool(UNI.usdc, UNI.weth, { fee: 500, liquidity: 10n ** 20n, rate: { [UNI.usdc]: 2n * 10n ** 29n, [UNI.weth]: 5_000_000n } });
});
afterEach(() => { for (const path of dirs.splice(0)) rmSync(path, { recursive: true, force: true }); });

describe('sends', () => {
  it.each(['native', 'token'] as const)('%s: simulated, reviewed, prepared for the owner and reconciled after a restart', async kind => {
    const path = dir(), service = transfers(path), workflow = kind === 'native' ? native() : token(), run = await service.simulate(workflow, OWNER);
    expect(run).toMatchObject({ id: expect.stringMatching(/^avt-/), review: { chain: CHAIN, chainId: 43114, account: OWNER, recipient: RECIPIENT, expectedFee: '1200000000000', gasLimit: '180000' } });
    expect(run.review.l1FeeUpperBound).toBeUndefined();
    await service.review(run.id, run.review.commitment, workflow); const { transaction } = await service.begin(run.id, OWNER, workflow);
    expect(transaction).toMatchObject(kind === 'native' ? { chainId: '0xa86a', from: OWNER, to: RECIPIENT, value: '0x2386f26fc10000', data: '0x' } : { chainId: '0xa86a', to: UNI.usdc, value: '0x0' });
    await service.handoff(run.id); await service.report(run.id, { kind: 'HASH', hash: chain.apply(transaction) }); chain.mine(3);
    const done = await transfers(path).observe(run.id); expect(done.verdict).toBe('RECONCILED'); expect(done.evidence?.bundle.environment).toBe('MOCKED');
    const text = JSON.stringify(done.evidence); expect(text).toContain('Avalanche'); expect(text).not.toMatch(/\bETH\b|Ethereum|Robinhood/);
  });
  it('a lost answer is found by its nonce and never sent again', async () => {
    const path = dir(), service = transfers(path), workflow = native(), run = await service.simulate(workflow, OWNER); await service.review(run.id, run.review.commitment, workflow);
    const { transaction } = await service.begin(run.id, OWNER, workflow); await service.handoff(run.id); await service.report(run.id, { kind: 'UNKNOWN' });
    await expect(service.begin(run.id, OWNER, workflow)).rejects.toThrow(/REVIEW_REQUIRED|OBSERVE_ONLY/);
    chain.apply(transaction); chain.mine(3); expect((await transfers(path).observe(run.id)).verdict).toBe('RECONCILED');
  });
  it('refuses another chain, another wallet, too little AVAX for the amount and its fee, and a closed gate', async () => {
    chain.state.chainHex = '0xa4b1'; await expect(transfers().simulate(native(), OWNER)).rejects.toThrow('TRANSFER_WRONG_CHAIN'); chain.state.chainHex = '0xa86a';
    await expect(transfers().simulate(native((10n ** 18n).toString()), OWNER)).rejects.toThrow();
    const service = transfers(dir(), false), workflow = native(), run = await service.simulate(workflow, OWNER); await service.review(run.id, run.review.commitment, workflow);
    await expect(service.begin(run.id, RECIPIENT, workflow)).rejects.toThrow(); await expect(service.begin(run.id, OWNER, workflow)).rejects.toThrow('OWNER_EXECUTION_NOT_ENABLED'); expect((await service.load(run.id)).attempt).toBeNull();
  });
});

describe('swaps', () => {
  it('approves exactly the input, then swaps, and reconciles', async () => {
    const path = dir(), service = swaps(path), run = await service.prepare(swap('USDC', 'WAVAX', '10000000'), OWNER), id = run.quote.executionId;
    expect(run.quote).toMatchObject({ chainId: 43114, inputToken: UNI.usdc, outputToken: UNI.weth, fee: 500, ownerReview: { step: 'approval', router: UNI.router } }); expect(id).toMatch(/^avs-/);
    service.review(id, run.quote.manifestHash); const approval = await service.begin(id, OWNER);
    expect(approval.tx).toMatchObject({ chainId: '0xa86a', to: UNI.usdc, data: '0x095ea7b3' + UNI.router.slice(2).padStart(64, '0') + (10_000_000n).toString(16).padStart(64, '0') });
    service.report(id, approval.attempt.attemptId, { kind: 'HASH', txHash: chain.apply(approval.tx) }); await service.observe(id);
    const next = await service.refresh(id); service.review(id, next.quote.manifestHash); const begun = await service.begin(id, OWNER); expect(begun.tx.to).toBe(UNI.router);
    service.report(id, begun.attempt.attemptId, { kind: 'HASH', txHash: chain.apply(begun.tx) }); const done = await swaps(path).observe(id);
    expect(done.outcome?.evidence).toMatchObject({ environment: 'MOCKED', outcome: 'RECONCILED' });
    await expect(swaps(path).begin(id, OWNER)).rejects.toThrow();
  });
  it('sells AVAX itself through its wrapped contract, with the value in the transaction', async () => {
    const service = swaps(), run = await service.prepare(swap('AVAX', 'USDC', '100000000000000000'), OWNER), id = run.quote.executionId;
    expect(run.quote.ownerReview).toMatchObject({ step: 'swap' }); service.review(id, run.quote.manifestHash); const { tx, attempt } = await service.begin(id, OWNER);
    expect(tx).toMatchObject({ chainId: '0xa86a', to: UNI.router, value: '0x16345785d8a0000' });
    service.report(id, attempt.attemptId, { kind: 'HASH', txHash: chain.apply(tx) }); expect((await service.observe(id)).outcome?.evidence.outcome).toBe('RECONCILED');
  });
  it.each([['AVAX bought with USDC', 'USDC', 'AVAX', '10000000'], ['AVAX wrapped', 'AVAX', 'WAVAX', '100000000000000000'], ['WAVAX unwrapped', 'WAVAX', 'AVAX', '100000000000000000']])('%s: one reviewed transaction, reconciled', async (_label, input, output, amount) => {
    chain.state.allowances.set(`${UNI.usdc}:${OWNER}:${UNI.router}`, 20_000_000n); const service = swaps(), run = await service.prepare(swap(input, output, amount), OWNER), id = run.quote.executionId;
    expect(run.quote.ownerReview).toMatchObject({ step: 'swap' }); service.review(id, run.quote.manifestHash); const { tx, attempt } = await service.begin(id, OWNER); expect(tx).toMatchObject({ chainId: '0xa86a', to: input === 'USDC' ? UNI.router : UNI.weth });
    service.report(id, attempt.attemptId, { kind: 'HASH', txHash: chain.apply(tx) }); const done = await service.observe(id); expect(done.outcome?.evidence.outcome).toBe('RECONCILED'); expect(done.attempts).toHaveLength(1);
  });
  it.each([['another chain', () => { chain.state.chainHex = '0x1'; }, 'WRONG_PROVIDER_CHAIN'], ['another router', () => { chain.state.codeOverride.set(UNI.router, '0x60ff'); }, 'PROTOCOL_DEPLOYMENT_MISMATCH'],
    ['other decimals', () => { chain.state.decimalsOverride.set(UNI.usdc, 18); }, 'TOKEN_METADATA_MISMATCH']] as const)('refuses %s', async (_label, change, code) => {
    change(); await expect(swaps().prepare(swap('USDC', 'WAVAX', '10000000'), OWNER)).rejects.toThrow(code);
  });
  it('a lost answer keeps one attempt, and a price below the reviewed minimum asks for a new Review', async () => {
    chain.state.allowances.set(`${UNI.usdc}:${OWNER}:${UNI.router}`, 20_000_000n);
    const service = swaps(), run = await service.prepare(swap('USDC', 'WAVAX', '10000000'), OWNER), id = run.quote.executionId; service.review(id, run.quote.manifestHash);
    const begun = await service.begin(id, OWNER); service.report(id, begun.attempt.attemptId, { kind: 'UNKNOWN' }); await expect(service.begin(id, OWNER)).rejects.toThrow('ATTEMPT_ALREADY_ACTIVE');
    chain.apply(begun.tx); const done = await service.observe(id); expect(done.attempts).toHaveLength(1); expect(done.outcome?.evidence.outcome).toBe('RECONCILED');
    const other = await service.prepare(swap('USDC', 'WAVAX', '10000000'), OWNER); service.review(other.quote.executionId, other.quote.manifestHash);
    chain.addPool(UNI.usdc, UNI.weth, { fee: 500, liquidity: 10n ** 20n, rate: { [UNI.usdc]: 19n * 10n ** 28n, [UNI.weth]: 5_000_000n } });
    await expect(service.begin(other.quote.executionId, OWNER)).rejects.toThrow('QUOTE_CHANGED_REVIEW_REQUIRED');
  });
});

describe('Aave V3', () => {
  const asset = { chainId: CHAIN, address: AAVE.asset, decimals: 6 }, wallet = REPAY_OWNER as string;
  // The double's wallet has other collateral, as an owner of USDC there needs: this market gives it no borrowing power of its own.
  const model = () => { const made = createSupplyHarness(AAVE) as { state: Record<string, unknown>; rpc: (method: string, params: readonly unknown[]) => Promise<unknown> }; Object.assign(made.state, { owner: wallet, allowanceSlot: mockAllowanceSlot(wallet, AAVE) }); return made; };
  const lending = (rpc: ReturnType<typeof model>['rpc'], path: string, executionEnabled = true) => createSupplyService({ rpc: async () => { throw new Error('SUPPLY_NETWORK_UNAVAILABLE'); }, rpcs: { [CHAIN]: rpc }, journalDir: path, provenance: 'MOCKED', idPrefix: 'avaave', executionEnabled });
  const steps = () => [createSupplyNode('supply', { chain: CHAIN, asset, amount: '1000000', beneficiary: wallet }), createBorrowNode('borrow', { chain: CHAIN, asset, amount: '10000', beneficiary: wallet, interestRateMode: 2 }),
    createRepayNode('repay', { chain: CHAIN, asset, amount: '5000', beneficiary: wallet, interestRateMode: 2 }), createWithdrawNode('withdraw', { chain: CHAIN, asset, amount: '100000', recipient: 'CONNECTED_OWNER' })].map(node => ({ ...flow(node), revision: 0 }));
  it('supplies, borrows, repays and withdraws, each signed by the owner and reconciled', async () => {
    const chain = model(), service = lending(chain.rpc, dir());
    for (const workflow of steps()) {
      let run = await service.simulate(workflow, wallet); const preview = projectSimulation('avalanche-aave', run); assertSafeOutput(preview);
      expect(preview).toMatchObject({ kind: 'AAVE_V3', facts: { chain: CHAIN } }); expect(JSON.stringify(preview)).not.toMatch(/\bETH\b/); expect(run.id).toMatch(/^avaave-/);
      run = await service.review(run.id, run.review.commitment, workflow);
      for (let step = 0; run.verdict === 'PENDING' && step < 3; step++) {
        const begun = await service.begin(run.id, wallet, workflow); expect(begun.transaction.chainId).toBe('0xa86a'); await service.handoff(run.id, begun.step);
        await service.report(run.id, begun.step, { kind: 'HASH', hash: await chain.rpc('MOCK_submit', [begun.transaction]) as string }); run = await service.observe(run.id);
      }
      expect([run.verdict, run.evidence?.bundle.environment]).toEqual(['RECONCILED', 'MOCKED']); expect(run.evidence?.publicExecution).toMatchObject({ chainId: 43114 });
    }
  });
  it('says in Review that a deposit of USDC is no collateral, and nothing of it where it is', async () => {
    const chain = model(), workflow = steps()[0]!, said = async (configuration: bigint) => { chain.state.reserveConfig = configuration; const run = await lending(chain.rpc, dir()).simulate(workflow, wallet); return JSON.stringify(presentation(workflow as never, dappReviewContext(), { kind: 'supply', state: { record: { ...run, provenance: 'PUBLIC_MAINNET' }, busy: false, error: null } } as never)); };
    const configuration = BigInt(chain.state.reserveConfig as bigint); expect(await said(configuration & ~0xffffn)).toContain('This deposit doesn’t count as collateral'); expect(await said(configuration | 7500n)).not.toContain('count as collateral');
  });
  it('finds a deposit that was mined long after its answer was lost, and never offers to send it again', async () => {
    const chain = model(), path = dir(), workflow = steps()[0]!, service = lending(chain.rpc, path); let run = await service.simulate(workflow, wallet); run = await service.review(run.id, run.review.commitment, workflow);
    const begun = await service.begin(run.id, wallet, workflow); await service.handoff(run.id, begun.step); await service.report(run.id, begun.step, { kind: 'UNKNOWN' });
    // Three minutes are 128 blocks there: the search goes on from where it stopped.
    chain.state.block = (chain.state.block as number) + 300; for (let read = 0; read < 2; read++) await service.observe(run.id);
    await chain.rpc('MOCK_submit', [begun.transaction]); for (let read = 0; read < 4; read++) run = await lending(chain.rpc, path).observe(run.id);
    expect(run.attempts).toHaveLength(1); expect(run.attempts[0]).toMatchObject({ step: begun.step, reconciled: true });
  });
  it('refuses a closed gate, a frozen reserve and another network’s run', async () => {
    const chain = model(), path = dir(), workflow = steps()[0]!, closed = lending(chain.rpc, path, false), run = await closed.simulate(workflow, wallet); await closed.review(run.id, run.review.commitment, workflow);
    await expect(closed.begin(run.id, wallet, workflow)).rejects.toThrow('OWNER_EXECUTION_NOT_ENABLED');
    const ethereum = createSupplyService({ rpc: chain.rpc, rpcs: { [CHAIN]: chain.rpc }, journalDir: path, provenance: 'MOCKED', idPrefix: 'etaave' }); await expect(ethereum.load(run.id)).rejects.toThrow('SUPPLY_ID_INVALID'); await expect(ethereum.simulate(workflow, wallet)).rejects.toThrow('SUPPLY_NETWORK_UNAVAILABLE');
    chain.state.reserveConfig = BigInt(chain.state.reserveConfig as bigint) | (1n << 57n); await expect(lending(chain.rpc, dir()).simulate(workflow, wallet)).rejects.toThrow();
  });
});
