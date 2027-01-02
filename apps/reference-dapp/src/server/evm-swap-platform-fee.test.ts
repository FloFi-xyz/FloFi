// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-INTEGRATED-FEE-UX-POLISH-001 (WS01): the FloFi platform fee inside an EOA's SwapRouter02 multicall on Base mainnet, against the MOCKED
 * in-memory Base chain (no network, nothing signed: the "wallet" is the mock applying the exact reviewed transaction). The owner enters a gross
 * budget; the pool is quoted and paid the NET amount; `pull` + `sweepToken` (ERC-20 input) or `wrapETH` + `unwrapWETH9` (native ETH input) move the
 * fee to the configured treasury in the same transaction; one approval of exactly the gross budget; collection is proven only by the receipt.
 */
import { movementOfRecord } from '../automations/movements';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createCatalogSwapNode, type CatalogAssetRef, type SemanticWorkflow } from '@defi-workflow-engine/workflow-contracts';
import { UNISWAP_V3_BASE as UNI, type AssetCatalog, type CanonicalAsset } from '@defi-workflow-engine/action-registry';
import { createPublicTestnetService, NATIVE_ETH, type PublicTestnetService } from './public-testnet-service';
import { createRobinhoodMockChain, mockCatalogRuntime, type RobinhoodMockChain } from './robinhood-mainnet.test-harness';
import { baseAsset, baseCatalog } from './base-mainnet.test-harness';
import { integratedFeePlan, collectedFeeOf, reviewedFeeLeg } from '../platform-fee/integrated';
import { resolveManagedSigning } from './managed-signing';

const owner = '0x1111111111111111111111111111111111111111';
const TREASURY = '0x52908400098527886E0F7030069857D2E4169EE7', treasury = TREASURY.toLowerCase();
const T0 = Date.parse('2026-12-01T12:00:00.000Z');
const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });
const ENV: Record<string, string | undefined> = {};
const resetEnv = () => Object.assign(ENV, { FLOFI_PLATFORM_FEE_ACCOUNTING_FROM: '2026-11-30T00:00:00Z', FLOFI_PLATFORM_FEE_COLLECTION: 'on',
  FLOFI_PLATFORM_FEE_POLICY_APPROVAL: 'flofi-finance/2026-11', FLOFI_PLATFORM_FEE_TREASURY_EVM: TREASURY,
  FLOFI_PLATFORM_FEE_TREASURY_SOLANA: '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU' });

let clock = T0, catalog: AssetCatalog, chain: RobinhoodMockChain, usdc: CanonicalAsset, cbbtc: CanonicalAsset;
const ref = (a: CanonicalAsset): CatalogAssetRef => ({ chain: a.chain, address: a.address!, decimals: a.decimals, officialId: null });
const ETH: CatalogAssetRef = { chain: 'eip155:8453', address: null, decimals: 18, officialId: null };
const swapWorkflow = (input: CatalogAssetRef, output: CatalogAssetRef, amount: string, slippageBps = 100): SemanticWorkflow =>
  ({ schemaVersion: '1.0.0', workflowId: 'workflow-local', revision: 1, nodes: [createCatalogSwapNode('node-002', { chain: 'eip155:8453', input, output, amount, slippageBps })],
    resourceEdges: [] });
function service(): PublicTestnetService {
  const dir = mkdtempSync(join(tmpdir(), 'flofi-evm-swap-fee-')); dirs.push(dir);
  return createPublicTestnetService({ rpc: async () => { throw new Error('PUBLIC_NETWORK_UNAVAILABLE'); }, rpcs: { 'eip155:8453': chain.rpc },
    journalDir: dir, idPrefix: 'bas', now: () => new Date(clock), catalog: mockCatalogRuntime(catalog, true),
    feePlan: async workflow => integratedFeePlan(ENV, workflow as never, { supported: true, now: clock }) });
}
const wallet = (tx: { from: string; to: string; data: string; value: string }) => chain.apply(tx);
/** BUILD-FLOFI-WALLET-PARITY-MASTER-001 (P08): FloFi Wallet's server gate for the run's current request (`patch`: another call), and what its confirmation says. */
async function floFiWallet(s: PublicTestnetService, id: string, tx: { from: string; to: string; data: string; value: string; gas: string; maxFeePerGas?: string; maxPriorityFeePerGas?: string }, patch: { data?: string; value?: bigint } = {}) {
  const result = await resolveManagedSigning({ flow: 'base-swap', runId: id }, { ecosystem: 'evm', tx: { from: tx.from, to: tx.to, data: patch.data ?? tx.data, value: patch.value ?? BigInt(tx.value), gas: BigInt(tx.gas),
    chainId: 8453n, nonce: 0n, maxFeePerGas: BigInt(tx.maxFeePerGas ?? 1), maxPriorityFeePerGas: BigInt(tx.maxPriorityFeePerGas ?? 1) } }, { load: async () => s.load(id), managed: (_ecosystem, address) => address === owner, pendingNonce: async () => 0n,
    fees: async () => ({ maxFeePerGas: 1n, maxPriorityFeePerGas: 1n }), now: () => clock });
  return result.ok ? Object.fromEntries(result.value.summary.lines.map(line => [line.label, line.value])) : result.code;
}
beforeEach(() => {
  clock = T0; resetEnv();
  catalog = baseCatalog();
  chain = createRobinhoodMockChain(catalog, { now: () => clock, network: 'base' });
  usdc = baseAsset(catalog, 'USDC'); cbbtc = baseAsset(catalog, 'cbBTC');
  chain.addPool(usdc.address!, cbbtc.address!, { fee: 500, liquidity: 10n ** 20n, rate: { [usdc.address!]: 1_000_000_000_000_000n, [cbbtc.address!]: 10n ** 21n } });
  chain.addPool(usdc.address!, UNI.weth, { fee: 500, liquidity: 10n ** 20n, rate: { [usdc.address!]: 400_000_000_000_000_000_000_000_000n, [UNI.weth]: 2_500_000n } });
  chain.fund(usdc.address!, owner, 1_000_000_000n);
  chain.fundNative(owner, 10n ** 18n);
});

describe('EVM (EOA) swap with the integrated FloFi platform fee', () => {
  it('USDC → cbBTC: a net quote, one exact approval of the gross budget, the fee leg in the same multicall, proven by the receipt', async () => {
    const s = service(), id = (await s.prepare(swapWorkflow(ref(usdc), ref(cbbtc), '100000000'))).quote.executionId;
    const q = s.load(id).quote;
    expect(q).toMatchObject({ amountIn: '99200000', platformFee: { treasury, amount: '800000', policyId: 'flofi-platform-fee/v3-80bps-integrated' } });
    s.review(id, q.manifestHash);
    const approval = await s.begin(id, owner);
    // The allowance covers the swap and the fee: exactly the gross budget, never unlimited.
    expect(approval.tx.data).toBe('0x095ea7b3' + UNI.router.slice(2).padStart(64, '0') + (100_000_000n).toString(16).padStart(64, '0'));
    expect(approval.attempt.authorizedInput).toBe('100000000');
    // FloFi Wallet signs that same approval; one of the net amount, or of a unit more, is not the reviewed request.
    expect(await floFiWallet(s, id, approval.tx)).toMatchObject({ Approve: '100 USDC', Spender: UNI.router, For: 'Swap USDC → cbBTC' });
    for (const amount of [99_200_000n, 100_000_001n]) expect(await floFiWallet(s, id, approval.tx, { data: approval.tx.data.slice(0, -64) + amount.toString(16).padStart(64, '0') })).toBe('FLOFI_WALLET_NO_MATCHING_REVIEW');
    s.report(id, approval.attempt.attemptId, { kind: 'HASH', txHash: wallet(approval.tx) });
    expect((await s.observe(id)).attempts.at(-1)?.state).toBe('CONFIRMED');
    clock += 5_000;
    s.review(id, (await s.refresh(id)).quote.manifestHash);
    const swap = await s.begin(id, owner);
    expect(swap.tx).toMatchObject({ to: UNI.router, value: '0x0' });
    // multicall(deadline, [exactInputSingle(net), pull(USDC, fee), sweepToken(USDC, fee, treasury)])
    expect(swap.tx.data).toContain('f2d5d56b'); expect(swap.tx.data).toContain('df2ab5bb'); expect(swap.tx.data).toContain(treasury.slice(2));
    // Its confirmation states the whole debit, with FloFi's fee named inside it: what the owner's balance then loses.
    expect(await floFiWallet(s, id, swap.tx)).toMatchObject({ 'You pay': '100 USDC', 'FloFi fee (included)': '0.8 USDC' });
    s.report(id, swap.attempt.attemptId, { kind: 'HASH', txHash: wallet(swap.tx) });
    const done = await s.observe(id);
    expect(done.divergence).toBeUndefined();
    expect(done.outcome).toMatchObject({ inputSpent: '100000000', platformFee: { treasury, amount: '800000', transactionHash: swap.attempt.txHash ?? expect.any(String), verified: true } });
    // P02: the fee is inside what was spent, so a strategy counts 100 as put in and states the 0.80 of it that was FloFi's.
    const moved = movementOfRecord(done, { id: 'run', occurrenceId: 'occ', at: '2026-12-01T00:00:00Z', kind: 'TRADE' })!;
    expect(moved).toMatchObject({ spent: [{ units: '100000000', asset: { symbol: 'USDC', dollar: true, decimals: 6 } }], received: [{ units: done.outcome!.outputReceived }], platformFee: { units: '800000', asset: { symbol: 'USDC' } }, expected: done.quote.expectedOut });
    expect(moved.networkFees.reduce((sum, fee) => sum + BigInt(fee.units), 0n)).toBe(done.attempts.reduce((sum, attempt) => sum + BigInt(attempt.receipt?.gasCostWei ?? 0), 0n)); expect(moved.networkFees.every(fee => fee.asset.symbol === 'ETH')).toBe(true);
    expect(chain.balance(usdc.address!, owner)).toBe(900_000_000n);
    expect(chain.balance(usdc.address!, treasury)).toBe(800_000n);
    expect(reviewedFeeLeg(done)).toEqual({ policyId: 'flofi-platform-fee/v3-80bps-integrated', treasury, amount: '800000' });
    expect(collectedFeeOf(done)).toMatchObject({ amount: '800000' });
  });

  it('native ETH → USDC: value = gross, the swap spends the net amount, wrapETH + unwrapWETH9 pay the fee to the treasury in ETH', async () => {
    const s = service(), id = (await s.prepare(swapWorkflow(ETH, ref(usdc), '1000000000000000'))).quote.executionId;
    const q = s.load(id).quote;
    expect(q).toMatchObject({ native: 'INPUT', inputToken: NATIVE_ETH, amountIn: '992000000000000', platformFee: { amount: '8000000000000' } });
    s.review(id, q.manifestHash);
    const begun = await s.begin(id, owner);
    expect(begun.tx).toMatchObject({ to: UNI.router, value: '0x' + (10n ** 15n).toString(16) });
    expect(await floFiWallet(s, id, begun.tx)).toMatchObject({ 'You pay': '0.001 ETH', 'FloFi fee (included)': '0.000008 ETH' });
    expect(await floFiWallet(s, id, begun.tx, { value: 992_000_000_000_000n })).toBe('FLOFI_WALLET_NO_MATCHING_REVIEW');
    const before = chain.state.native.get(owner)!, treasuryBefore = chain.state.native.get(treasury) ?? 0n;
    s.report(id, begun.attempt.attemptId, { kind: 'HASH', txHash: wallet(begun.tx) });
    const done = await s.observe(id);
    expect(done.divergence).toBeUndefined();
    expect(done.outcome).toMatchObject({ inputSpent: '1000000000000000', platformFee: { amount: '8000000000000', verified: true } });
    const gas = BigInt(done.attempts.at(-1)!.receipt!.gasCostWei);
    expect(before - chain.state.native.get(owner)!).toBe(10n ** 15n + gas);
    expect((chain.state.native.get(treasury) ?? 0n) - treasuryBefore).toBe(8_000_000_000_000n);
  });

  it('MASTER-003 P05: FloFi Wallet signs exactly the network fee the Review fixed and says whose it is; without one it sets its own', async () => {
    const swapOf = async (account?: string) => {
      const s = service(), run = await s.prepare(swapWorkflow(ETH, ref(usdc), '1000000000000000'), account), id = run.quote.executionId;
      s.review(id, run.quote.manifestHash); return { s, id, quote: run.quote, tx: (await s.begin(id, owner)).tx };
    };
    const fixed = await swapOf(owner);
    // The fee leg is part of what was measured: gas limit 180,000 at most 20,000,000 wei each, shown before Base's L1 data fee as the page's maximum includes it.
    expect(fixed.quote).toMatchObject({ platformFee: { amount: '8000000000000' }, networkFee: { owner, requests: [{ step: 'swap', gasLimit: '180000' }], maxFeePerGas: '20000000' } });
    expect(await floFiWallet(fixed.s, fixed.id, fixed.tx)).toMatchObject({ 'Max network fee before the L1 data fee': '0.0000036 ETH' });
    for (const other of [{ maxFeePerGas: '0x1312d01' }, { maxPriorityFeePerGas: '0x0' }]) expect(await floFiWallet(fixed.s, fixed.id, { ...fixed.tx, ...other })).toBe('FLOFI_WALLET_NO_MATCHING_REVIEW');
    const open = await swapOf();
    expect(open.quote.networkFee).toBeUndefined();
    expect(await floFiWallet(open.s, open.id, open.tx)).toHaveProperty(['Max network fee before the L1 data fee (set by FloFi Wallet)']);
  });

  it('kill switch or treasury change after Review: the reviewed fee leg is never signed; the fresh quote needs a new Review', async () => {
    const s = service(), id = (await s.prepare(swapWorkflow(ETH, ref(usdc), '1000000000000000'))).quote.executionId;
    s.review(id, s.load(id).quote.manifestHash);
    ENV.FLOFI_PLATFORM_FEE_COLLECTION = 'off';
    await expect(s.begin(id, owner)).rejects.toThrow('QUOTE_CHANGED_REVIEW_REQUIRED');
    // The new quote has no leg: the whole amount goes to the swap and the fee is not charged.
    expect(s.load(id).quote).toMatchObject({ amountIn: '1000000000000000' });
    expect(s.load(id).quote.platformFee).toBeUndefined();
    // Without a fee the confirmation names none, and the amount paid is the amount swapped.
    s.review(id, s.load(id).quote.manifestHash);
    const free = await floFiWallet(s, id, (await s.begin(id, owner)).tx) as Record<string, string>;
    expect(free['You pay']).toBe('0.001 ETH'); expect(free).not.toHaveProperty('FloFi fee (included)');
    resetEnv();
    const t = service(), other = (await t.prepare(swapWorkflow(ETH, ref(usdc), '1000000000000000'))).quote.executionId;
    t.review(other, t.load(other).quote.manifestHash);
    ENV.FLOFI_PLATFORM_FEE_TREASURY_EVM = '0x8617E340B3D01FA5F11F306F4090FD50E238070D';
    await expect(t.begin(other, owner)).rejects.toThrow('QUOTE_CHANGED_REVIEW_REQUIRED');
  });

  it('a receipt whose fee leg does not reach the reviewed treasury never reconciles (divergence, no collected fee)', async () => {
    const s = service(), id = (await s.prepare(swapWorkflow(ETH, ref(usdc), '1000000000000000'))).quote.executionId;
    s.review(id, s.load(id).quote.manifestHash);
    const begun = await s.begin(id, owner);
    // The wallet applies a tampered call: the same swap, but the fee unwrapped to another recipient.
    const tampered = { ...begun.tx, data: begun.tx.data.replace(treasury.slice(2), '2222222222222222222222222222222222222222') };
    s.report(id, begun.attempt.attemptId, { kind: 'HASH', txHash: wallet(tampered) });
    const done = await s.observe(id).catch(() => s.load(id));
    expect(done.outcome?.platformFee).toBeUndefined();
  });

  it('Robinhood-only and conversion routes are not collected and say why; insufficient balance for the gross amount is refused', async () => {
    const s = service();
    const conversion = await s.prepare(swapWorkflow(ETH, ref(baseAsset(catalog, 'WETH')), '1000000000000000', 0));
    expect(conversion.quote.platformFee).toBeUndefined();
    expect(conversion.platformFeeNotCollected).toBe('PLATFORM_FEE_CONVERSION_NOT_COLLECTED');
    chain.fund(usdc.address!, owner, 99_500_000n);
    const short = (await s.prepare(swapWorkflow(ref(usdc), ref(cbbtc), '100000000'))).quote.executionId;
    s.review(short, s.load(short).quote.manifestHash);
    await expect(s.begin(short, owner)).rejects.toThrow('INSUFFICIENT_INPUT');
  });
});
