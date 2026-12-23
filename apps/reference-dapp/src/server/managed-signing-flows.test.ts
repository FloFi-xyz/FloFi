// SPDX-License-Identifier: AGPL-3.0-only
/**
 * P05: FloFi Wallet (Privy) signs EVM-source bridges, Aave V3, Uniswap v3 liquidity, Kamino Lend, Jupiter Lend and Orca mainnet liquidity. Every record
 * here is the one the flow's own service produced on its MOCKED in-process chain (never written by hand), and every signed request is then sent to
 * that chain and reconciled by that service: no shape is signed that the reconciler does not already accept. No network, no real key.
 */
import { readFileSync } from 'node:fs';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { AAVE_V3_ARBITRUM, AAVE_V3_BASE, AAVE_V3_ETHEREUM, ARBITRUM_ONE, catalogAsset, catalogPoolOn, JUPITER_LEND_MAINNET, KAMINO_LEND_MAINNET, ORCA_WHIRLPOOLS_DEVNET,
  parseArbitrumTokenList, parseEthereumTokenList, robinhoodLiquidityPool, SOLANA_MAINNET_TOKENS, solanaLendingAssetOf, type AaveLendingProfile, type AssetCatalog, type CanonicalAsset,
  type UniswapPoolProfile } from '@defi-workflow-engine/action-registry';
import { createBaseSepoliaReviewContext } from '@defi-workflow-engine/reference-linter';
import { createFileExecutionStorage } from '@defi-workflow-engine/reference-executor';
import { createMockedJupiterLendChain, createMockedKaminoChain, createMockedSolanaDevnetOrca, createMockedSolanaWallet, ORCA_WHIRLPOOLS_MAINNET_LIQUIDITY,
  sqrtRatioAtTick, uniswapAmountsForLiquidity } from '@defi-workflow-engine/reference-compiler';
import { createBorrowNode, createRepayNode, createRouterBridgeNode, createSupplyNode, createUniversalBridgeNode, createWithdrawNode, type SemanticWorkflow,
  type UniversalBridgeFields } from '@defi-workflow-engine/workflow-contracts';
import { createRouterHarness } from '../../e2e/router-harness';
import { createUniswapLiquidityChain, UNI_MOCK_CODE_PINS, UNI_OWNER } from '../../e2e/uniswap-liquidity-harness';
// @ts-expect-error The MOCKED loopback harness is plain JavaScript shared with the browser suite.
import { createSupplyHarness, mockAllowanceSlot, REPAY_OWNER } from '../../e2e/supply-harness.mjs';
import { createTestWallet } from '../../../../packages/reference-reconciler/test/test-wallet';
import { registerNetworkCatalog, resetNetworkCatalogs } from '../domain/asset-catalogs';
import { editorReducer, initialEditor } from '../domain/editor';
import type { LiquidityPositionChoice } from '../domain/liquidity-positions';
import { ROUTER_NETWORK_OPTIONS, routerNetworksOf } from '../domain/router-authoring';
import { createSolanaLendingWorkflowNode, type SolanaLendingInput } from '../domain/solana-lending-authoring';
import { createSolanaLiquidityNode } from '../domain/solana-liquidity-authoring';
import { assertSupplyWalletTransaction, supplyFloFiWalletTransaction } from '../domain/supply-authoring';
import { explicitSigningContext, liquiditySigningContext, routerSigningContext, signingContextOf, type SigningContext } from '../wallet/flofi-signing';
import { createPositionMintSigner } from '../wallet/position-mint-signer';
import { baseCatalog } from './base-mainnet.test-harness';
import { parseSigningRequest, resolveManagedSigning, type ManagedSigningDeps } from './managed-signing';
import { createOrcaLiquidityService } from './orca-liquidity-service';
import { asset as robinhoodAsset, officialCatalog } from './robinhood-mainnet.test-harness';
import { createRouterService } from './router-service';
import { createSolanaLendingService } from './solana-lending-service';
import { createSupplyService } from './supply-service';
import { createUniswapLiquidityService } from './uniswap-liquidity-service';
import { createRelayProvider } from './universal-router/relay-provider.ts';
import { createUniversalRouterService } from './universal-router/service.ts';
import { createEvmMockChain, createRelayMock, createSolanaMock, mockedUniversalDeployment, type EvmMock } from './universal-router/universal.test-harness.ts';

const NO_MATCH = { ok: false, code: 'FLOFI_WALLET_NO_MATCHING_REVIEW' }, EXPIRED = { ok: false, code: 'FLOFI_WALLET_REVIEW_EXPIRED' };
const STRANGER = '0x' + '9'.repeat(40);
type Json = Record<string, unknown>;
type EvmTx = Record<'from' | 'to' | 'value' | 'data' | 'chainId' | 'nonce' | 'gas' | 'maxFeePerGas' | 'maxPriorityFeePerGas', string>;
type Run = { readonly id: string; readonly review: { readonly expiresAt: string }; readonly attempts: readonly unknown[] };
const temporary = (name: string) => mkdtemp(join(tmpdir(), name));
const hex = (value: string | bigint) => '0x' + BigInt(value).toString(16);
/** The request exactly as FloFi Wallet's provider sends it: every EIP-1559 field, quantities in minimal hex. */
const walletRequest = (tx: Json, nonce: string): EvmTx => ({ from: String(tx.from), to: String(tx.to), value: hex(String(tx.value)), data: String(tx.data), chainId: hex(String(tx.chainId)),
  nonce: hex(nonce), gas: hex(String(tx.gas)), maxFeePerGas: hex(String(tx.maxFeePerGas)), maxPriorityFeePerGas: hex(String(tx.maxPriorityFeePerGas)) });
const dep = (run: unknown, owner: string, now: number): ManagedSigningDeps => ({ load: async () => structuredClone(run), managed: (_ecosystem, address) => address === owner, now: () => now });
function ask(context: SigningContext, tx: EvmTx, run: unknown, owner: string, now: number, patch: Partial<ManagedSigningDeps> = {}) {
  const parsed = parseSigningRequest({ op: 'evm_sign_transaction', address: tx.from, tx, signing: context })!;
  expect(parsed).not.toBeNull();
  return resolveManagedSigning(parsed.context, parsed.request, { ...dep(run, owner, now), ...patch });
}
const more = (value: string) => hex(BigInt(value) + 1n);
/** The last run with its last attempt changed, or its review. */
const withAttempt = (run: Run, patch: Json) => ({ ...run, attempts: [...run.attempts.slice(0, -1), { ...run.attempts.at(-1) as Json, ...patch }] });
const withReview = (run: Run, patch: Json) => ({ ...run, review: { ...run.review, ...patch } });

/** One SUBMITTING owner request: the exact bytes are accepted; any other field, owner, state, expiry or context is refused. Returns its summary lines. */
async function certify(context: SigningContext, run: Run, tx: EvmTx, now: number) {
  const owner = tx.from, exact = await ask(context, tx, run, owner, now);
  expect(exact).toMatchObject({ ok: true });
  if (!exact.ok) throw new Error('unreachable');
  const { summary, evm, attempt, expiresAtMs } = exact.value;
  expect(summary).toMatchObject({ flow: context.flow, runId: run.id, realFunds: true, owner });
  expect(evm).toMatchObject({ chainId: Number(BigInt(tx.chainId)), tx: { from: owner, to: tx.to, data: tx.data, nonce: BigInt(tx.nonce) } });
  expect(attempt.startsWith(`${context.flow}:${run.id}:`)).toBe(true);
  // Broadcast resolves the signed bytes against the same attempt again, by the same rule.
  expect(await ask(context, tx, run, owner, now, { filledBoundedAtSigning: true })).toMatchObject({ ok: true, value: { attempt } });
  // Every field is bound: amount and recipient (calldata, value, target), network, owner, nonce, gas and both fees.
  const last = tx.data.at(-1) === '0' ? '1' : '0';
  const changed: Partial<EvmTx>[] = [{ to: STRANGER }, { data: tx.data.slice(0, -1) + last }, { data: tx.data + '00' }, { value: more(tx.value) },
    { chainId: tx.chainId === '0x1' ? '0x2105' : '0x1' }, { chainId: '0x14a34' }, { nonce: more(tx.nonce) }, { gas: more(tx.gas) }, { maxFeePerGas: more(tx.maxFeePerGas) },
    { maxPriorityFeePerGas: tx.maxPriorityFeePerGas === '0x0' ? '0x1' : '0x0' }, { from: STRANGER }];
  for (const patch of changed) expect(await ask(context, { ...tx, ...patch }, run, owner, now), JSON.stringify(patch)).toEqual(NO_MATCH);
  // An altered durable attempt never matches its own Review, even when the request equals it.
  const stored = run.attempts.at(-1) as Json, field = 'tx' in stored ? 'tx' : 'transaction';
  expect(await ask(context, { ...tx, to: STRANGER }, withAttempt(run, { [field]: { ...stored[field] as Json, to: STRANGER } }), owner, now)).toEqual(NO_MATCH);
  expect(await ask(context, { ...tx, nonce: more(tx.nonce) }, withAttempt(run, { nonce: (BigInt(tx.nonce) + 1n).toString() }), owner, now, { managed: () => false })).toEqual(NO_MATCH);
  // Another owner, or an address that is not this account's managed wallet.
  expect(await ask(context, tx, run, STRANGER, now)).toEqual(NO_MATCH);
  // Only an authorized, pending run whose hand-off is recorded and whose wallet has not answered.
  for (const state of ['PREPARED', 'SUBMISSION_RESULT_UNKNOWN', 'PENDING', 'CONFIRMED', 'CANCELLED']) expect(await ask(context, tx, withAttempt(run, { state }), owner, now), state).toEqual(NO_MATCH);
  expect(await ask(context, tx, withAttempt(run, { transactionHash: '0x' + '1'.repeat(64) }), owner, now)).toEqual(NO_MATCH);
  expect(await ask(context, tx, withAttempt(run, { reconciled: true }), owner, now)).toEqual(NO_MATCH);
  for (const patch of [{ authorization: null }, { authorization: '0xother' }, { verdict: 'DIVERGENT' }, { verdict: 'RECONCILED' }, { attempts: [] }, { id: run.id.slice(0, -1) + (run.id.endsWith('0') ? '1' : '0') },
    { format: 'another.format' }]) expect(await ask(context, tx, { ...run, ...patch }, owner, now), JSON.stringify(patch)).toEqual(NO_MATCH);
  // An expired Review, at its first expired instant.
  expect(await ask(context, tx, run, owner, expiresAtMs)).toEqual(EXPIRED);
  expect(await ask(context, tx, withReview(run, { expiresAt: new Date(now - 1).toISOString() }), owner, now)).toEqual(EXPIRED);
  // No other kind of request is ever signed for these flows.
  for (const ecosystem of ['evm-typed-data', 'evm-authorization'] as const)
    expect(await resolveManagedSigning(context, { ecosystem, address: owner, typedData: {}, authorization: {} } as never, dep(run, owner, now))).toEqual(NO_MATCH);
  expect(await resolveManagedSigning(context, { ecosystem: 'solana', message: Uint8Array.from([1]), wire: Uint8Array.from([1]) }, dep(run, owner, now))).toEqual(NO_MATCH);
  return { lines: Object.fromEntries(summary.lines.map(line => [line.label, line.value])), action: summary.action, attempt };
}

// ── Universal router, EVM source ─────────────────────────────────────────────────────────────────────────────────────────────────────
const T0 = Date.parse('2026-10-25T12:00:00.000Z'), EVM_OWNER = '0x' + '1'.repeat(40), EVM_RECIPIENT = '0x' + '2'.repeat(40);
const USDC: Record<string, string> = { 'eip155:8453': '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913', 'eip155:42161': '0xaf88d065e77c8cc2239327c5edb3a432268e5831',
  'eip155:1': '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48', 'eip155:4663': '0x5fc5360d0400a0fd4f2af552add042d716f1d168' };
const WETH_BASE = '0x4200000000000000000000000000000000000006', ZERO = '0x' + '0'.repeat(40);
async function universal() {
  const now = () => T0, D = mockedUniversalDeployment(), isWeth = (currency: string) => currency.toLowerCase() === WETH_BASE;
  const evm: Record<string, EvmMock> = Object.fromEntries(Object.keys(D.evm).map(chain => [chain, createEvmMockChain(D.evm[chain]!, { now,
    tokens: { [USDC[chain]!]: 6, ...chain === 'eip155:8453' ? { [WETH_BASE]: 18 } : {} }, wrapped: chain === 'eip155:8453' ? { [WETH_BASE]: 'WETH9' } : {} })]));
  const price = (currency: string) => currency === ZERO || isWeth(currency) ? 4000n : 1n;
  const relay = createRelayMock({ now, decimals: (_chain, currency) => currency === ZERO || isWeth(currency) ? 18 : 6, rate: (i, o) => 10n ** 18n * price(i) / price(o),
    symbol: (_chain, currency) => currency === ZERO ? 'ETH' : isWeth(currency) ? 'WETH' : currency === USDC['eip155:4663'] ? 'USDG' : 'USDC', paidInNative: (_chain: number, currency: string) => isWeth(currency) });
  const service = createUniversalRouterService({ storage: createFileExecutionStorage(await temporary('flofi-sign-universal-'), 'UNIVERSAL_BUSY'),
    evmRpcs: Object.fromEntries(Object.entries(evm).map(([chain, mock]) => [chain, mock.rpc])), solanaRpc: createSolanaMock(D.solana, { mints: {} }).rpc,
    providers: { relay: createRelayProvider({ http: relay.http }) }, provenance: 'MOCKED', executionEnabled: true, now: () => new Date(T0), mockedDeployment: D });
  for (const [chain, mock] of Object.entries(evm)) { mock.setNative(EVM_OWNER, 10n ** 18n); mock.setToken(USDC[chain]!, EVM_OWNER, 1_000_000_000n); }
  evm['eip155:8453']!.setToken(WETH_BASE, EVM_OWNER, 10n ** 16n);
  return { service, evm };
}
const usdc = (chain: string) => ({ kind: 'TOKEN' as const, address: USDC[chain]!, decimals: 6 });
const universalWorkflow = (fields: Pick<UniversalBridgeFields, 'sourceChain' | 'destinationChain' | 'inputAsset' | 'outputAsset' | 'amount'>): SemanticWorkflow =>
  ({ schemaVersion: '1.0.0', workflowId: 'wf-universal', revision: 1, resourceEdges: [], nodes: [createUniversalBridgeNode('node-bridge', { recipient: EVM_RECIPIENT, slippageBps: 50, providers: ['relay'],
    selection: 'BEST_MINIMUM_OUTPUT', ...fields })] }) as SemanticWorkflow;

describe('P05 R1: universal bridges from every EVM source network', () => {
  it.each([['eip155:8453', 'eip155:42161', 'Arbitrum One'], ['eip155:42161', 'eip155:8453', 'Base'], ['eip155:1', 'eip155:8453', 'Base'], ['eip155:4663', 'eip155:8453', 'Base']] as const)(
    '%s → %s: the exact approval, then the exact deposit, each reconciled by the bridge service', async (sourceChain, destinationChain, destination) => {
      const c = await universal(), w = universalWorkflow({ sourceChain, destinationChain, inputAsset: usdc(sourceChain), outputAsset: usdc(destinationChain), amount: '100000000' });
      const run = await c.service.simulate(w, EVM_OWNER); await c.service.review(run.id, run.review.commitment, w);
      const context = explicitSigningContext('universal-evm-bridge', run.id)!, steps: string[] = [];
      for (let i = 0; i < 2; i++) {
        const begun = await c.service.begin(run.id, EVM_OWNER, w); if (begun.ecosystem !== 'EVM') throw new Error('expected EVM');
        const attempt = begun.attempt as { step: string; nonce: string; attemptId: string }, tx = walletRequest(begun.transaction as never, attempt.nonce);
        // Prepared, not handed off: nothing to sign yet.
        expect(await ask(context, tx, begun.record, EVM_OWNER, T0)).toEqual(NO_MATCH);
        const handed = await c.service.handoff(run.id), signed = await certify(context, handed as never, tx, T0);
        // Only the phase its step waits in.
        expect(await ask(context, tx, { ...handed, phase: 'SOURCE_CONFIRMED' }, EVM_OWNER, T0)).toEqual(NO_MATCH);
        // The same run id bound as a Solana-source bridge never matches an EVM source.
        expect(await ask({ flow: 'universal-solana-bridge', runId: run.id }, tx, handed, EVM_OWNER, T0)).toEqual(NO_MATCH);
        const symbol = sourceChain === 'eip155:4663' ? 'USDG' : 'USDC';
        if (attempt.step === 'APPROVAL') expect(signed).toMatchObject({ action: 'Token approval', lines: { Approve: `100 ${symbol}`, Provider: 'Relay' } });
        else expect(signed).toMatchObject({ action: 'Cross-chain bridge', lines: { 'You send': `100 ${symbol}`, 'Destination network': destination, Recipient: EVM_RECIPIENT, Provider: 'Relay' } });
        expect(signed.lines).not.toHaveProperty('ETH sent with the deposit');
        expect(signed.lines).toHaveProperty(sourceChain === 'eip155:8453' ? 'Max network fee before the L1 data fee' : 'Max network fee');
        steps.push(attempt.step);
        await c.service.report(run.id, { kind: 'HASH', hash: c.evm[sourceChain]!.wallet.send(begun.transaction).hash });
        expect((await c.service.observe(run.id)).verdict).toBe('PENDING');
        // Its result is recorded: the same bytes are never signed again.
        expect(await ask(context, tx, await c.service.load(run.id), EVM_OWNER, T0)).toEqual(NO_MATCH);
        if (attempt.step === 'DEPOSIT') break;
      }
      expect(steps).toEqual(['APPROVAL', 'DEPOSIT']);
    });
  it.each(['the same Review', 'a Review refreshed after the unwrap'])('WETH a route takes as ETH: the reviewed unwrap, then the ETH deposit with its exact value (%s)', async review => {
    const c = await universal(), w = universalWorkflow({ sourceChain: 'eip155:8453', destinationChain: 'eip155:42161', inputAsset: { kind: 'TOKEN', address: WETH_BASE, decimals: 18 },
      outputAsset: usdc('eip155:42161'), amount: '500000000000000' });
    const run = await c.service.simulate(w, EVM_OWNER); await c.service.review(run.id, run.review.commitment, w);
    const context = explicitSigningContext('universal-evm-bridge', run.id)!, seen: unknown[] = [];
    for (let i = 0; i < 2; i++) {
      const begun = await c.service.begin(run.id, EVM_OWNER, w); if (begun.ecosystem !== 'EVM') throw new Error('expected EVM');
      const tx = walletRequest(begun.transaction as never, (begun.attempt as { nonce: string }).nonce), signed = await certify(context, await c.service.handoff(run.id) as never, tx, T0);
      seen.push([signed.action, signed.lines.Unwrap ?? signed.lines['You send'], BigInt(tx.value)]);
      expect(signed.lines).not.toHaveProperty('ETH sent with the deposit');
      await c.service.report(run.id, { kind: 'HASH', hash: c.evm['eip155:8453']!.wallet.send(begun.transaction).hash }); await c.service.observe(run.id);
      if (i === 0 && review !== 'the same Review') {
        // The refreshed Review no longer lists the unwrap: the owner holds ETH and still sends that one amount.
        const fresh = await c.service.refresh(run.id); await c.service.review(run.id, fresh.review.commitment, w);
        expect((fresh.review.source as { readonly calls: readonly { readonly purpose: string }[] }).calls.map(call => call.purpose)).toEqual(['BRIDGE_DEPOSIT']);
      }
    }
    expect(seen).toEqual([['Unwrap WETH', '0.0005 WETH', 0n], ['Cross-chain bridge', '0.0005 ETH', 500_000_000_000_000n]]);
  });
});

describe('P05 R1: the certified Router on every mainnet route', () => {
  it.each(routerNetworksOf('mainnet'))('%s: the exact approval, then the exact deposit, bound to its own route', async network => {
    const { profile } = ROUTER_NETWORK_OPTIONS[network], owner = createTestWallet().address.toLowerCase(), h = createRouterHarness({ profile, owner });
    const service = createRouterService({ storage: createFileExecutionStorage(await temporary('flofi-sign-router-'), 'ROUTER_BUSY'), sourceRpc: h.baseRpc, destinationRpc: h.arbitrumRpc,
      providers: h.providers, provenance: 'MOCKED', executionEnabled: true, now: h.clock, mockedCodePins: h.codePins, profile });
    const w: SemanticWorkflow = { schemaVersion: '1.0.0', workflowId: 'route', revision: 0, resourceEdges: [], nodes: [createRouterBridgeNode('bridge', { sourceChain: profile.source.chain,
      destinationChain: profile.destination.chain, inputToken: profile.source.token, outputToken: profile.destination.token, amount: '10000000', recipient: 'CONNECTED_OWNER', slippageBps: 50, providers: ['across'] })] };
    const run = await service.simulate(w, owner); await service.review(run.id, run.review.commitment, w);
    const context = routerSigningContext(run.id, network)!, steps: string[] = [];
    expect(context.flow).toBe(network === 'mainnet' ? 'crosschain-router' : `crosschain-router-${network}`);
    for (let i = 0; i < 2; i++) {
      const begun = await service.begin(run.id, owner, w), tx = walletRequest(begun.transaction as never, begun.attempt.nonce), now = h.clock().getTime();
      const handed = await service.handoff(run.id), signed = await certify(context, handed as never, tx, now);
      steps.push(begun.attempt.step);
      expect(signed.lines).toMatchObject(begun.attempt.step === 'APPROVAL' ? { Approve: `10 ${profile.source.symbol}`, Provider: 'Across' }
        : { 'You send': `10 ${profile.source.symbol}`, Recipient: owner, Provider: 'Across' });
      // Another route's flow never signs this run, although every route shares the `xroute-` namespace.
      for (const other of routerNetworksOf('mainnet').filter(item => item !== network)) expect(await ask(routerSigningContext(run.id, other)!, tx, handed, owner, now), other).toEqual(NO_MATCH);
      expect(await ask(context, tx, { ...handed, provenance: 'PUBLIC_TESTNET' }, owner, now)).toEqual(NO_MATCH);
      // The provider quote's own expiry counts too.
      expect(await ask(context, tx, withReview(handed as never, { deadlines: { ...handed.review.deadlines, quoteExpiresAt: new Date(now).toISOString() } }), owner, now)).toEqual(EXPIRED);
      await service.report(run.id, { kind: 'HASH', hash: h.wallet.send(begun.transaction) });
      for (let round = 0; round < 6 && (await service.observe(run.id)).attempts.at(-1)?.state !== 'CONFIRMED'; round++) h.advance(5);
    }
    expect(steps).toEqual(['APPROVAL', 'DEPOSIT']);
  });
  it('the testnet route has no binding: FloFi Wallet refuses it by name', async () => {
    const id = 'xroute-' + 'a'.repeat(32);
    expect(routerSigningContext(id, 'testnet')).toBeNull();
    expect(explicitSigningContext('crosschain-router-testnet', id)).toBeNull();
    expect(await resolveManagedSigning({ flow: 'crosschain-router-testnet', runId: id }, { ecosystem: 'evm', tx: {} as never }, dep({}, EVM_OWNER, T0))).toEqual({ ok: false, code: 'FLOFI_WALLET_FLOW_NOT_SUPPORTED' });
  });
});

// ── Aave V3 ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
type AaveModel = { state: Json; history: Map<number, unknown>; rpc: (method: string, params: readonly unknown[]) => Promise<unknown> };
const AAVE = [['base-aave', 'baave', AAVE_V3_BASE], ['arbitrum-aave', 'araave', AAVE_V3_ARBITRUM], ['ethereum-aave', 'etaave', AAVE_V3_ETHEREUM]] as const;
/** `tip`: what the network answers for its suggested priority fee; absent, the read fails (as on the shared harness). */
async function aave(p: AaveLendingProfile, idPrefix: string, tip?: bigint) {
  const model = createSupplyHarness(p) as AaveModel;
  Object.assign(model.state, { owner: REPAY_OWNER, allowanceSlot: mockAllowanceSlot(REPAY_OWNER, p), balance: 1_000_000_000n });
  // Arbitrum One's reserve carries its own mocked configuration (as in `arbitrum-lending.test.ts`).
  if (p.chain === 'eip155:42161') Object.assign(model.state, { scaled: 800_000_000n, scaledDebt: 40_000_000n, userConfig: 3n << 24n,
    reserveConfig: 7500n | (7800n << 16n) | (6n << 48n) | (1n << 56n) | (1n << 58n) | (225000000n << 80n) | (250000000n << 116n) });
  model.history.set(model.state.block as number, { ...model.state });
  const service = createSupplyService({ rpc: async () => { throw new Error('SUPPLY_NETWORK_UNAVAILABLE'); }, rpcs: { [p.chain]: (tip === undefined ? model.rpc
    : async (method: string, params: readonly unknown[]) => method === 'eth_maxPriorityFeePerGas' ? '0x' + tip.toString(16) : model.rpc(method, params)) as never }, journalDir: await temporary('flofi-sign-aave-'),
    provenance: 'MOCKED', idPrefix: idPrefix as never, executionEnabled: true });
  return { model, service };
}
function aaveWorkflow(p: AaveLendingProfile, action: 'supply' | 'borrow' | 'repay' | 'withdraw', amount: string): SemanticWorkflow {
  const fields = { chain: p.chain, asset: { chainId: p.chain, address: p.asset, decimals: p.decimals }, amount, beneficiary: REPAY_OWNER as string };
  const node = action === 'supply' ? createSupplyNode(action, fields as never) : action === 'borrow' ? createBorrowNode(action, { ...fields, interestRateMode: 2 } as never)
    : action === 'repay' ? createRepayNode(action, { ...fields, interestRateMode: 2 } as never) : createWithdrawNode(action, { ...fields, recipient: 'CONNECTED_OWNER' } as never);
  return { schemaVersion: '1.0.0', workflowId: 'lending', revision: 0, nodes: [node], resourceEdges: [] };
}
describe('P05 R2: Aave V3 on Base, Arbitrum One and Ethereum', () => {
  it.each(AAVE)('%s: supply, borrow, repay and withdraw, with their exact approvals, signed as EIP-1559 within the reviewed gas price and reconciled', async (flow, prefix, p) => {
    const { model, service } = await aave(p, prefix), seen: string[] = [];
    for (const [action, amount] of [['supply', '1000000'], ['borrow', '10000'], ['repay', '5000'], ['withdraw', '100000']] as const) {
      const w = aaveWorkflow(p, action, amount);
      let run = await service.simulate(w, REPAY_OWNER); run = await service.review(run.id, run.review.commitment, w);
      const context = signingContextOf(run.id, 'aave-supply');
      expect(context).toEqual({ flow, runId: run.id });
      for (let i = 0; i < 2 && run.verdict === 'PENDING'; i++) {
        const begin = await service.begin(run.id, REPAY_OWNER, w);
        assertSupplyWalletTransaction(begin.transaction, run.review, begin.step);
        const handed = await service.handoff(run.id, begin.step, true), wallet = supplyFloFiWalletTransaction(begin.transaction);
        // The one EIP-1559 form of the reviewed legacy request: never above the reviewed gas price; no priority fee on Arbitrum (its reconciler's rule).
        expect(wallet).not.toHaveProperty('gasPrice');
        expect([BigInt(wallet.maxFeePerGas!), BigInt(wallet.maxPriorityFeePerGas!)]).toEqual([BigInt(run.review.gasPrice), p.chain === 'eip155:42161' ? 0n : BigInt(run.review.gasPrice)]);
        const tx = walletRequest(wallet, handed.attempts.at(-1)!.nonce), signed = await certify(context, handed as never, tx, Date.now());
        seen.push(`${action}:${begin.step}:${signed.action}:${signed.lines.Approve ?? signed.lines[Object.keys(signed.lines)[0]!]}`);
        for (const patch of [{ provenance: 'PUBLIC_TESTNET' }, { notSubmitted: true }]) expect(await ask(context, tx, { ...handed, ...patch }, REPAY_OWNER, Date.now())).toEqual(NO_MATCH);
        expect(await ask(context, tx, withReview(handed as never, { chain: 'eip155:84532' }), REPAY_OWNER, Date.now())).toEqual(NO_MATCH);
        const hash = await model.rpc('MOCK_submit', [{ ...tx, type: '0x2', value: '0x0' }]) as string;
        await service.report(run.id, begin.step, { kind: 'HASH', hash }); run = await service.observe(run.id);
        expect(run.attempts.at(-1)).toMatchObject({ step: begin.step, state: 'CONFIRMED', reconciled: true });
      }
      expect(run.verdict, action).toBe('RECONCILED');
    }
    expect(seen).toEqual(['supply:APPROVAL:Token approval:1 USDC', 'supply:SUPPLY:Supply:1 USDC', 'borrow:BORROW:Borrow:0.01 USDC', 'repay:APPROVAL:Token approval:0.005 USDC', 'repay:REPAY:Repay:0.005 USDC',
      'withdraw:WITHDRAW:Withdraw:0.1 USDC']);
  });
  // BUILD-FLOFI-WALLET-PARITY-MASTER-002 (P05): the tip is the Review's own, never the cap: on Base and Ethereum a tip equal to the cap paid twice the market price.
  it.each(AAVE)('%s: the tip the Review bound is the only one signed, under the same cap, and it reconciles', async (flow, prefix, p) => {
    const tip = 70_000n, { model, service } = await aave(p, prefix, tip), w = aaveWorkflow(p, 'supply', '1000000'), nitro = p.chain === 'eip155:42161';
    let run = await service.simulate(w, REPAY_OWNER);
    expect(run.review.priorityFee).toBe(nitro ? undefined : tip.toString());
    run = await service.review(run.id, run.review.commitment, w);
    const context = signingContextOf(run.id, 'aave-supply'), steps: string[] = [];
    for (let i = 0; i < 2 && run.verdict === 'PENDING'; i++) {
      const begin = await service.begin(run.id, REPAY_OWNER, w);
      // The prepared request, and so every other wallet's, is unchanged: the Review alone carries the tip.
      expect(begin.transaction).not.toHaveProperty('maxPriorityFeePerGas');
      assertSupplyWalletTransaction(begin.transaction, run.review, begin.step);
      const handed = await service.handoff(run.id, begin.step, true), wallet = supplyFloFiWalletTransaction(begin.transaction, run.review);
      expect([BigInt(wallet.maxFeePerGas!), BigInt(wallet.maxPriorityFeePerGas!)]).toEqual([BigInt(run.review.gasPrice), nitro ? 0n : tip]);
      const tx = walletRequest(wallet, handed.attempts.at(-1)!.nonce);
      await certify(context, handed as never, tx, Date.now());
      // Any other tip is refused: none, one wei more or less, the whole cap (a request built without the Review), and this one for a Review that bound none.
      for (const other of [nitro ? 1n : 0n, tip + 1n, tip - 1n, BigInt(run.review.gasPrice)])
        expect(await ask(context, { ...tx, maxPriorityFeePerGas: hex(other.toString()) }, handed, REPAY_OWNER, Date.now()), String(other)).toMatchObject({ ok: false });
      expect((await ask(context, tx, withReview(handed as never, { priorityFee: undefined }), REPAY_OWNER, Date.now())).ok).toBe(nitro);
      const hash = await model.rpc('MOCK_submit', [{ ...tx, type: '0x2', value: '0x0' }]) as string;
      await service.report(run.id, begin.step, { kind: 'HASH', hash }); run = await service.observe(run.id);
      expect(run.attempts.at(-1)).toMatchObject({ step: begin.step, state: 'CONFIRMED', reconciled: true }); steps.push(begin.step);
    }
    expect([steps, run.verdict]).toEqual([['APPROVAL', 'SUPPLY'], 'RECONCILED']);
  });
});

// ── Uniswap v3 liquidity ────────────────────────────────────────────────────────────────────────────────────────────────────────────────
const fixture = (name: string) => readFileSync(new URL(`../../../../packages/action-registry/test/fixtures/${name}`, import.meta.url), 'utf8');
const ARBITRUM = parseArbitrumTokenList(fixture('arbitrum-token-list-fixture.json'), '2026-10-12T00:00:00Z'), ETHEREUM = parseEthereumTokenList(fixture('ethereum-token-list-fixture.json'), '2026-10-17T00:00:00Z');
const BASE = baseCatalog(), ROBINHOOD = officialCatalog();
const sided = (asset: CanonicalAsset) => asset as { symbol: string; address: string; decimals: number };
const listed = (catalog: AssetCatalog, symbol: string) => sided(catalogAsset(catalog, { symbol })!);
type Net = { readonly name: string; readonly flow: string; readonly catalog: AssetCatalog; readonly profile: UniswapPoolProfile; readonly tick: number };
const NETS: readonly Net[] = [
  { name: 'Base', flow: 'base-liquidity', catalog: BASE, tick: -69_082, profile: catalogPoolOn('eip155:8453', listed(BASE, 'USDC'), listed(BASE, 'cbBTC'), 500) },
  { name: 'Arbitrum One', flow: 'arbitrum-liquidity', catalog: ARBITRUM, tick: -225_600, profile: catalogPoolOn(ARBITRUM_ONE.chain, listed(ARBITRUM, 'USDC'), listed(ARBITRUM, 'WETH'), 500) },
  { name: 'Ethereum', flow: 'ethereum-liquidity', catalog: ETHEREUM, tick: -195_000, profile: catalogPoolOn('eip155:1', listed(ETHEREUM, 'USDC'), listed(ETHEREUM, 'WETH'), 3000) },
  { name: 'Robinhood Chain', flow: 'robinhood-liquidity', catalog: ROBINHOOD, tick: 200_000, profile: robinhoodLiquidityPool(sided(robinhoodAsset(ROBINHOOD, 'USDG')), sided(robinhoodAsset(ROBINHOOD, 'WETH')), 500) },
];
async function uniswap(net: Net) {
  registerNetworkCatalog(net.catalog);
  const { profile } = net, chain = createUniswapLiquidityChain({ profile, tick: net.tick, usdc: 10n ** BigInt(profile.token0.decimals + 6), weth: 10n ** BigInt(profile.token1.decimals + 6) });
  const service = createUniswapLiquidityService({ storage: createFileExecutionStorage(await temporary('flofi-sign-lp-'), 'UNISWAP_LIQUIDITY_BUSY'), rpc: async () => { throw new Error('NO_OTHER_CHAIN_CLIENT'); },
    rpcs: { [profile.chain]: chain.rpc }, provenance: 'MOCKED', now: chain.clock, mockedCodePins: UNI_MOCK_CODE_PINS, executionEnabled: true,
    catalog: { chain: profile.chain, catalogFor: async () => net.catalog, codePins: chain.catalogPins } });
  const spacing = profile.tickSpacing, lower = Math.floor((net.tick - 40 * spacing) / spacing) * spacing, upper = Math.ceil((net.tick + 40 * spacing) / spacing) * spacing;
  return { chain, service, lower, upper };
}
const authoring = createBaseSepoliaReviewContext();
function managed(net: Net, tokenId: string, lower: number, upper: number, liquidity: bigint, operation: LiquidityPositionChoice['operation'], partBps: number | null, close: boolean): SemanticWorkflow {
  const { profile } = net, principal = uniswapAmountsForLiquidity(sqrtRatioAtTick(net.tick), lower, upper, liquidity);
  const side = (token: UniswapPoolProfile['token0']) => ({ symbol: token.symbol, address: token.address, decimals: token.decimals });
  const result = editorReducer(initialEditor(), { type: 'MANAGE_LIQUIDITY_POSITION', choice: { position: { protocol: 'UNISWAP_V3', chain: profile.chain, network: net.name, manager: profile.positionManager,
    pool: profile.pool, positionId: tokenId, owner: UNI_OWNER }, operation, partBps, close }, pool: { token0: side(profile.token0), token1: side(profile.token1), feeTier: profile.feeTier, tickLower: lower,
    tickUpper: upper, amount0: principal.amount0.toString(), amount1: principal.amount1.toString(), slippageBps: 100 }, source: 'CHAT', baseRevision: 0 }, authoring);
  if (result.error) throw new Error(result.error);
  return structuredClone(result.workflow) as unknown as SemanticWorkflow;
}
describe('P05 R4: Uniswap v3 liquidity on every catalog mainnet', () => {
  afterEach(() => resetNetworkCatalogs());
  it('Base: both exact approvals and the mint of a new position, reconciled', async () => {
    const net = NETS[0]!, { chain, service } = await uniswap(net);
    const added = editorReducer(initialEditor(), { type: 'ADD_CRYPTO_ACTION', source: 'CANVAS', baseRevision: 0, input: { selection: { action: 'pool', network: 'Base', from: 'USDC', to: 'cbBTC' }, amount: '100',
      secondAmount: '0.001', slippage: '100', fee: 500 } }, authoring);
    if (added.error) throw new Error(added.error);
    const w = structuredClone(added.workflow) as unknown as SemanticWorkflow, run = await service.simulate(w, UNI_OWNER); await service.review(run.id, run.review.commitment, w);
    const context = liquiditySigningContext(run.id, run.review.chainId, 'open')!, seen: string[] = [];
    expect(context).toEqual({ flow: 'base-liquidity', runId: run.id });
    for (let i = 0; i < 3; i++) {
      const begun = await service.begin(run.id, UNI_OWNER, w), tx = walletRequest(begun.transaction as never, begun.attempt.nonce), now = chain.clock().getTime();
      const handed = await service.handoff(run.id), signed = await certify(context, handed as never, tx, now);
      seen.push(`${begun.attempt.step}:${signed.action}:${signed.lines.Approve ?? signed.lines.Recipient}`);
      // A run of this network's shared namespace is never signed as a position operation, or on another network.
      expect(await ask(liquiditySigningContext(run.id, 8453, 'position')!, tx, handed, UNI_OWNER, now)).toEqual(NO_MATCH);
      expect(await ask(context, tx, withReview(handed as never, { chainId: 84532 }), UNI_OWNER, now)).toEqual(NO_MATCH);
      expect(await ask(context, tx, { ...handed, provenance: 'PUBLIC_TESTNET' }, UNI_OWNER, now)).toEqual(NO_MATCH);
      await service.report(run.id, { kind: 'HASH', hash: chain.wallet.send(begun.transaction) }); await service.observe(run.id);
    }
    expect((await service.load(run.id)).verdict).toBe('RECONCILED');
    expect(seen).toEqual([`APPROVE_TOKEN0:Token approval:${seen[0]!.split(':')[2]}`, `APPROVE_TOKEN1:Token approval:${seen[1]!.split(':')[2]}`, `MINT:Open liquidity position:${UNI_OWNER}`]);
    expect([seen[0], seen[1]].map(text => text!.split(' ').at(-1)).sort()).toEqual(['USDC', 'cbBTC']);
  });
  it.each(NETS.flatMap(net => ([['COLLECT', null, false, 'Collect fees'], ['DECREASE', 2_500, false, 'Withdraw liquidity'], ['EXIT', null, false, 'Withdraw all liquidity'], ['EXIT', null, true, 'Close liquidity position']] as const)
    .map(([operation, partBps, close, action]) => ({ net, network: net.name, operation, partBps, close, action }))))('$network: $action', async ({ net, operation, partBps, close, action }) => {
    const { chain, service, lower, upper } = await uniswap(net), tokenId = chain.seedPosition({ tickLower: lower, tickUpper: upper, liquidity: 9_000_000_000_000n });
    chain.accrueFees(tokenId, 4_321n, 8_765n);
    const w = managed(net, tokenId, lower, upper, 9_000_000_000_000n, operation, partBps, close);
    const run = await service.positionSimulate(w, UNI_OWNER, { operation, tokenId, partBps, close }); await service.positionReview(run.id, run.review.commitment, w);
    const context = liquiditySigningContext(run.id, run.review.chainId, 'position')!, begun = await service.positionBegin(run.id, UNI_OWNER, w);
    expect(context.flow).toBe(`${net.flow}-position`);
    const tx = walletRequest(begun.transaction as never, begun.attempt.nonce), now = chain.clock().getTime(), handed = await service.positionHandoff(run.id);
    const signed = await certify(context, handed as never, tx, now);
    expect(signed.action).toBe(action);
    expect(signed.lines).toMatchObject({ Position: `Uniswap v3 ${net.profile.token0.symbol} / ${net.profile.token1.symbol} #${tokenId}`, Recipient: UNI_OWNER });
    expect(signed.lines['Liquidity withdrawn']).toBe(operation === 'DECREASE' ? '25.00%' : undefined);
    expect('Minimum withdrawn' in signed.lines).toBe(operation !== 'COLLECT');
    // Never as an opening run, and never for another position.
    expect(await ask(liquiditySigningContext(run.id, run.review.chainId, 'open')!, tx, handed, UNI_OWNER, now)).toEqual(NO_MATCH);
    expect(await ask(context, tx, { ...handed, request: { ...handed.request, tokenId: '1' } }, UNI_OWNER, now)).toEqual(NO_MATCH);
    await service.positionReport(run.id, { kind: 'HASH', hash: chain.wallet.send(begun.transaction) });
    expect((await service.positionObserve(run.id)).verdict).toBe('RECONCILED');
  });
  it('a testnet position has no binding', () => {
    const id = 'balp-' + 'a'.repeat(32);
    for (const chainId of [84532, 11155111, 46630]) expect([liquiditySigningContext(id, chainId, 'open'), liquiditySigningContext(id, chainId, 'position')]).toEqual([null, null]);
    expect(liquiditySigningContext('unilp-' + 'a'.repeat(32), 84532, 'open')).toBeNull();
  });
});

// ── Solana ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
type SolanaRun = { readonly id: string; readonly review: { readonly owner: string; readonly expiresAt: string; readonly message: string }; readonly attempt: unknown };
async function askSolana(context: SigningContext, transaction: string, run: unknown, owner: string, now: number, address = owner, chain = 'solana:mainnet') {
  const parsed = parseSigningRequest({ op: 'solana_sign_transaction', address, chain, transaction, signing: context });
  return parsed ? resolveManagedSigning(parsed.context, parsed.request, dep(run, owner, now)) : NO_MATCH;
}
async function certifySolana(context: SigningContext, run: SolanaRun, unsigned: string, now: number) {
  const { owner } = run.review, exact = await askSolana(context, unsigned, run, owner, now);
  expect(exact).toMatchObject({ ok: true, value: { owner, summary: { flow: context.flow, runId: run.id, realFunds: true, chain: 'solana:mainnet', network: 'Solana' } } });
  if (!('value' in exact)) throw new Error('unreachable');
  const attemptOf = (patch: Json) => ({ ...run, attempt: { ...run.attempt as Json, ...patch } }), bytes = Buffer.from(unsigned, 'base64');
  const altered = Buffer.from(bytes); altered[altered.length - 1] = altered[altered.length - 1]! ^ 1;
  const presigned = Buffer.from(bytes); presigned[1] = 7;
  for (const other of [altered, presigned]) expect(await askSolana(context, other.toString('base64'), run, owner, now)).toEqual(NO_MATCH);
  expect(await askSolana(context, unsigned, run, createMockedSolanaWallet().owner, now, owner)).toEqual(NO_MATCH);
  expect(await askSolana(context, unsigned, run, owner, now, createMockedSolanaWallet().owner)).toEqual(NO_MATCH);
  expect((await askSolana(context, unsigned, run, owner, now, owner, 'solana:devnet')).ok).toBe(false);
  for (const patch of [{ state: 'SUBMITTING' }, { state: 'CANCELLED' }, { signature: 'sig' }, { transaction: 'AAAA' }, { messageHash: '0xother' }]) expect(await askSolana(context, unsigned, attemptOf(patch), owner, now), JSON.stringify(patch)).toEqual(NO_MATCH);
  for (const patch of [{ attempt: null }, { authorization: null }, { verdict: 'RECONCILED' }, { notSubmitted: true }, { format: 'other' }]) expect(await askSolana(context, unsigned, { ...run, ...patch }, owner, now), JSON.stringify(patch)).toEqual(NO_MATCH);
  expect(await askSolana(context, unsigned, run, owner, exact.value.expiresAtMs)).toEqual(EXPIRED);
  return { action: exact.value.summary.action, lines: Object.fromEntries(exact.value.summary.lines.map(line => [line.label, line.value])) };
}
const SOLANA_USDC = SOLANA_MAINNET_TOKENS.USDC.mint;
const lendingWorkflow = (input: SolanaLendingInput): SemanticWorkflow => ({ schemaVersion: '1.0.0', workflowId: 'workflow-lending', revision: 1, resourceEdges: [], nodes: [createSolanaLendingWorkflowNode('node-001', input)] });

describe('P05 R5: Kamino Lend and Jupiter Lend', () => {
  it('Kamino Lend: supply and withdraw, the exact reviewed message, submitted and reconciled', async () => {
    const NOW = Date.parse('2026-11-29T04:00:00.000Z'), chain = createMockedKaminoChain({}), wallet = createMockedSolanaWallet();
    chain.fundWallet(wallet.owner, 5_000_000_000n); chain.fundToken(wallet.owner, SOLANA_USDC, 100_000_000n);
    const service = createSolanaLendingService({ profile: KAMINO_LEND_MAINNET, rpc: chain.rpc, journalDir: await temporary('flofi-sign-kamino-'), provenance: 'MOCKED', executionEnabled: true, now: () => NOW });
    for (const [action, amount, title, label] of [['supply', '10', 'Supply', 'You supply at most'], ['withdraw', '5', 'Withdraw', 'You receive at least']] as const) {
      const w = lendingWorkflow({ protocol: 'kamino-lend', action, marketId: 'kamino-main-usdc', amount, mode: 'EXACT' });
      const simulated = await service.simulate(w, wallet.owner); await service.review(simulated.id, simulated.review.commitment, w);
      const begin = await service.begin(simulated.id, wallet.owner, w), context = signingContextOf(simulated.id, 'solana-lending');
      expect(context).toEqual({ flow: 'kamino-lending', runId: simulated.id });
      const signed = await certifySolana(context, begin.record as never, begin.unsignedTransaction, NOW);
      expect(signed.action).toBe(title);
      expect(signed.lines[label]).toMatch(/ USDC$/);
      expect(signed.lines).toMatchObject({ Protocol: begin.record.review.providerLabel, Market: begin.record.review.marketLabel });
      // A run of the other protocol never matches.
      expect(await askSolana(context, begin.unsignedTransaction, { ...begin.record, protocol: 'jupiter-lend' }, wallet.owner, NOW)).toEqual(NO_MATCH);
      await service.submit(simulated.id, wallet.sign(begin.unsignedTransaction));
      expect((await service.observe(simulated.id)).verdict).toBe('RECONCILED');
    }
  });
  it('Jupiter Lend: supply, the exact reviewed message, submitted and reconciled', async () => {
    const NOW = Date.parse('2026-11-29T04:00:00.000Z'), chain = createMockedJupiterLendChain({ nowSeconds: Math.floor(NOW / 1000) }), wallet = createMockedSolanaWallet();
    const market = JUPITER_LEND_MAINNET.markets.find(item => solanaLendingAssetOf(item, 'supply')?.mint === SOLANA_USDC)!;
    chain.fundWallet(wallet.owner, 10_000_000_000n); chain.fundToken(wallet.owner, SOLANA_USDC, 100_000_000n);
    const now = () => Number(chain.state.now) * 1000;
    const service = createSolanaLendingService({ profile: JUPITER_LEND_MAINNET, rpc: chain.rpc, journalDir: await temporary('flofi-sign-jlend-'), provenance: 'MOCKED', executionEnabled: true, ports: chain.ports, now });
    const w = lendingWorkflow({ protocol: 'jupiter-lend', action: 'supply', marketId: market.id, amount: '10', mode: 'EXACT' });
    const simulated = await service.simulate(w, wallet.owner); await service.review(simulated.id, simulated.review.commitment, w);
    const begin = await service.begin(simulated.id, wallet.owner, w), context = signingContextOf(simulated.id, 'solana-lending');
    expect(context).toEqual({ flow: 'jupiter-lend', runId: simulated.id });
    expect(await certifySolana(context, begin.record as never, begin.unsignedTransaction, now())).toMatchObject({ action: 'Supply', lines: { 'You supply at most': '10 USDC', Protocol: begin.record.review.providerLabel } });
    await service.submit(simulated.id, wallet.sign(begin.unsignedTransaction));
    expect((await service.observe(simulated.id)).verdict).toBe('RECONCILED');
  });
});

describe('P05 R7: Orca Whirlpools liquidity on Solana mainnet', () => {
  it('opens a position with both signature slots empty (its one-use mint key signs after the owner), and never a Devnet run of the same namespace', async () => {
    const env = createMockedSolanaDevnetOrca({ liquidityProfile: ORCA_WHIRLPOOLS_MAINNET_LIQUIDITY }), wallet = createMockedSolanaWallet(), NOW = Date.parse('2026-10-13T12:00:00.000Z'), key = await createPositionMintSigner();
    env.fund(wallet.owner, 3_000_000_000n, 50_000_000n);
    const service = createOrcaLiquidityService({ rpc: env.rpc, journalDir: await temporary('flofi-sign-orca-'), profile: ORCA_WHIRLPOOLS_MAINNET_LIQUIDITY, provenance: 'MOCKED', executionEnabled: true, now: () => NOW });
    const w: SemanticWorkflow = { schemaVersion: '1.0.0', workflowId: 'orca-mainnet', revision: 1, resourceEdges: [], nodes: [createSolanaLiquidityNode('node-002', { network: 'Solana', maxSol: '0.01', maxDevUsdc: '0.3',
      rangeUnit: 'TICK', lower: '-39104', upper: '-36992', slippage: '100' })] };
    const simulated = await service.simulate(w, wallet.owner, { operation: 'OPEN', positionMint: key.address }); await service.review(simulated.id, simulated.review.commitment, w);
    const begin = await service.begin(simulated.id, wallet.owner, w), context = explicitSigningContext('orca-liquidity-mainnet', simulated.id)!;
    expect(begin.signers).toEqual([wallet.owner, key.address]);
    const signed = await certifySolana(context, begin.record as never, begin.unsignedTransaction, NOW);
    expect(signed).toMatchObject({ action: 'Open liquidity position', lines: { Pool: 'Orca SOL / USDC', Position: key.address, 'Max slippage': '1.00%' } });
    expect(signed.lines['You deposit at most']).toMatch(/ SOL \+ .+ USDC$/);
    // `orcalp-` is shared with Devnet: the flow is named by its store, never inferred, and a Devnet Review or provenance never matches.
    expect(signingContextOf(simulated.id, 'orca-liquidity')).toEqual({ flow: 'orca-liquidity', runId: simulated.id });
    for (const run of [{ ...begin.record, provenance: 'PUBLIC_DEVNET' }, withReview(begin.record as never, { cluster: 'devnet' }), withReview(begin.record as never, { chain: ORCA_WHIRLPOOLS_DEVNET.chain })])
      expect(await askSolana(context, begin.unsignedTransaction, run, wallet.owner, NOW)).toEqual(NO_MATCH);
  });
});
