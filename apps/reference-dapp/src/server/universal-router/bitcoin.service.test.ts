// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BTC-NATIVE-001: buying native BTC through the universal router on MOCKED in-memory chains — EVM and Solana sources, a MOCKED Relay
 * whose orders are hashed for real (bitcoin-vm addresses), and a MOCKED Bitcoin Mainnet behind two Esplora-compatible indexers.
 * No network, no real key, no public send path. Mocks prove the control flow only; they are never evidence of a real delivery.
 */
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createFileExecutionStorage } from '@defi-workflow-engine/reference-executor';
import { BITCOIN_MAINNET, compareUniversalRoutes, createUniversalBridgeNode, UNIVERSAL_NETWORKS, type SemanticWorkflow, type UniversalBridgeFields } from '@defi-workflow-engine/workflow-contracts';
import { encodeRelayDepositErc20, relayOrderId, type RelayOrderData } from '@defi-workflow-engine/reference-compiler';
import { createBaseSepoliaReviewContext } from '@defi-workflow-engine/reference-linter';
import { lifecycleCanvasExecution } from '../../domain/canvas-execution';
import { executionQuestion, executionStatusAnswer, type LifecycleView } from '../../domain/conversation-lifecycle';
import { projectExecutionEvidence } from '../../domain/execution-evidence';
import { projectExecutionLifecycle, type ExecutionLifecycleSource } from '../../domain/execution-lifecycle';
import { projectExecutionReceipt, projectLiveExecutionResult } from '../../domain/execution-receipt';
import type { Workflow } from '../../domain/initial-workflow';
import { projectDashboardRun } from '../../lib/dashboard/run-mapping';
import { projectSimulation, simulationError, type SimulationSource } from '../../domain/simulation-presentation';
import { reportUniversalFailure } from './failure.ts';
import { createRelayProvider, type UniversalProviderAdapter } from './relay-provider.ts';
import { createUniversalRouterService, universalExplorerTx, universalNeedsObservation, validateUniversalLog, type UniversalRecord } from './service.ts';
import { createBitcoinReader } from './bitcoin-chain.ts';
import { createBitcoinMock, createEvmMockChain, createRelayMock, createSolanaMock, mockedUniversalDeployment, solanaTestWallet, type EvmMock } from './universal.test-harness.ts';

const T0 = Date.parse('2026-11-30T12:00:00.000Z');
const USDC_BASE = '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913', USDC_SOLANA = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const USDC_ARBITRUM = '0xaf88d065e77c8cc2239327c5edb3a432268e5831';
const EVM_OWNER = '0x1111111111111111111111111111111111111111';
const BTC_RECIPIENT = 'bc1p2zffkaxp5py4fdutfdsrt6t6tcrc5ks09rkfd428hlhf4n5q8tqqwv7ahk', OTHER_BTC = 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4';
const RELAY_BTC = 'bc1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqmql8k8';

function workflow(fields: Partial<UniversalBridgeFields> = {}): SemanticWorkflow {
  const node = createUniversalBridgeNode('node-bridge', { sourceChain: UNIVERSAL_NETWORKS.base.chain, destinationChain: BITCOIN_MAINNET,
    inputAsset: { kind: 'TOKEN', address: USDC_BASE, decimals: 6 }, outputAsset: { kind: 'NATIVE', decimals: 8 }, amount: '100000000', recipient: BTC_RECIPIENT,
    slippageBps: 100, providers: ['relay'], selection: 'BEST_MINIMUM_OUTPUT', ...fields });
  return { schemaVersion: '1.0.0', workflowId: 'wf-btc', revision: 1, nodes: [node], resourceEdges: [] } as SemanticWorkflow;
}
async function setup(options: { bitcoin?: boolean; incidentPricing?: boolean } = {}) {
  let clock = T0;
  const now = () => clock, D = mockedUniversalDeployment();
  const evm: Record<string, EvmMock> = Object.fromEntries(Object.keys(D.evm).map(chain => [chain, createEvmMockChain(D.evm[chain]!, { now,
    tokens: chain === UNIVERSAL_NETWORKS.base.chain ? { [USDC_BASE]: 6 } : chain === UNIVERSAL_NETWORKS['arbitrum-one'].chain ? { [USDC_ARBITRUM]: 6 } : {} })]));
  const solana = createSolanaMock(D.solana, { mints: { [USDC_SOLANA]: 6 } });
  const bitcoin = createBitcoinMock();
  // 1 BTC = 60,000 USDC = 15 ETH; decimals: USDC 6, ETH 18, BTC 8.
  const SOL = '11111111111111111111111111111111';
  const price = (c: string) => c === RELAY_BTC ? options.incidentPricing ? 61_000n : 60_000n : c === '0x0000000000000000000000000000000000000000' ? 4_000n : c === SOL ? 150n : 1n;
  const decimals = (_chainId: number, c: string) => c === RELAY_BTC ? 8 : c === '0x0000000000000000000000000000000000000000' ? 18 : c === SOL ? 9 : 6;
  const relayMock = createRelayMock({ now, decimals, rate: (i, o) => 10n ** 18n * price(i) / price(o),
    ...options.incidentPricing ? { feeUnits: 473_562n, serviceFeeUnits: 20_450n } : {},
    symbol: (_id, c) => c === RELAY_BTC ? 'BTC' : c.startsWith('0x0000') ? 'ETH' : c === SOL ? 'SOL' : 'USDC' });
  const dir = await mkdtemp(join(tmpdir(), 'flofi-btc-'));
  const provider = createRelayProvider({ http: relayMock.http });
  const restart = (relay = provider) => createUniversalRouterService({ storage: createFileExecutionStorage(dir, 'UNIVERSAL_BUSY'),
    evmRpcs: Object.fromEntries(Object.entries(evm).map(([c, m]) => [c, m.rpc])), solanaRpc: solana.rpc, ...options.bitcoin === false ? {} : { bitcoin: bitcoin.reader },
    providers: { relay }, provenance: 'MOCKED', executionEnabled: true, now: () => new Date(clock), mockedDeployment: D });
  const base = evm[UNIVERSAL_NETWORKS.base.chain]!;
  base.setNative(EVM_OWNER, 10n ** 18n);
  base.setToken(USDC_BASE, EVM_OWNER, 1_000_000_000n);
  const arbitrum = evm[UNIVERSAL_NETWORKS['arbitrum-one'].chain]!;
  arbitrum.setNative(EVM_OWNER, 10n ** 18n);
  arbitrum.setToken(USDC_ARBITRUM, EVM_OWNER, 1_000_000_000n);
  const wallet = solanaTestWallet();
  solana.setLamports(wallet.publicKey, 2_000_000_000n);
  solana.setToken(wallet.publicKey, USDC_SOLANA, 500_000_000n);
  return { service: restart(), restart, provider, base, arbitrum, evm, solana, bitcoin, relayMock, wallet, storage: createFileExecutionStorage(dir, 'UNIVERSAL_BUSY'), tick: (ms: number) => { clock += ms; } };
}
type Ctx = Awaited<ReturnType<typeof setup>>;
async function executeBase(c: Ctx, w = workflow()): Promise<UniversalRecord> {
  const run = await c.service.simulate(w, EVM_OWNER);
  await c.service.review(run.id, run.review.commitment, w);
  for (let i = 0; i < 2; i++) {
    const begun = await c.service.begin(run.id, EVM_OWNER, w);
    if (begun.ecosystem !== 'EVM') throw new Error('expected EVM');
    await c.service.handoff(run.id);
    const { hash } = c.base.wallet.send(begun.transaction);
    await c.service.report(run.id, { kind: 'HASH', hash });
    await c.service.observe(run.id);
    if (begun.attempt.step === 'DEPOSIT') { c.base.mine(); c.base.mine(); c.base.mine(); return c.service.observe(run.id); }
  }
  throw new Error('no deposit');
}
const fillAndReport = (c: Ctx, record: UniversalRecord, patch: { amount?: bigint; recipient?: string; orderId?: string | null; extraMarker?: string } = {}) => {
  const route = record.review.route;
  const txid = c.bitcoin.fill({ recipient: patch.recipient ?? route.recipient, amount: patch.amount ?? BigInt(route.expectedOutput),
    orderId: patch.orderId === undefined ? route.order.orderId : patch.orderId, ...patch.extraMarker ? { extraMarker: patch.extraMarker } : {} });
  c.relayMock.setStatus(route.quote.id, { status: 'success', inTxHashes: [record.source?.transactionHash], txHashes: [txid] });
  return txid;
};

/** Use synthetic chain evidence to exercise the production receipt links. */
function progressOf(record: UniversalRecord) {
  const source = { kind: 'universal', state: { record: { ...record, provenance: 'PUBLIC_MAINNET' }, busy: false,
    signing: false, recovered: false } } as ExecutionLifecycleSource;
  const progress = projectExecutionLifecycle(record.workflow as unknown as Workflow, createBaseSepoliaReviewContext(), source);
  progress.evidence = projectExecutionEvidence(source, progress);
  return progress;
}

// Incident economics only. Recipient, order, owner and transactions are all synthetic.
const incident = (recipient = BTC_RECIPIENT) => workflow({ sourceChain: UNIVERSAL_NETWORKS['arbitrum-one'].chain,
  inputAsset: { kind: 'TOKEN', address: USDC_ARBITRUM, decimals: 6 }, amount: '746507', slippageBps: 89, recipient });

describe('BTC purchase minimums and fresh wallet authorization', () => {
  it('refuses 447 sats to legacy scripts and keeps the same expensive Taproot route available', async () => {
    const c = await setup({ incidentPricing: true });
    await expect(c.service.simulate(incident('1BoatSLRHtKNngkdXEeobR76b53LETtpyT'), EVM_OWNER)).rejects.toThrow('RELAY_BITCOIN_DUST_P2PKH');
    await expect(c.service.simulate(incident('3J98t1WpEZ73CNmQviecrnyiWrnqRhWNLy'), EVM_OWNER)).rejects.toThrow('RELAY_BITCOIN_DUST_P2SH');
    const { review } = await c.service.simulate(incident(), EVM_OWNER);
    expect(review.route).toMatchObject({ inputAmount: '746507', expectedOutput: '447', minimumOutput: '443',
      fees: expect.arrayContaining([expect.objectContaining({ kind: 'RELAYER_SERVICE', amount: '20450' }),
        expect.objectContaining({ kind: 'RELAYER_DESTINATION_GAS', amount: '453112' })]) });
  });
  it('distinguishes Relay’s quote refusal from a contradictory exact-input summary', async () => {
    const c = await setup({ incidentPricing: true });
    c.relayMock.setTamper(raw => {
      raw.__httpStatus = 400;
      raw.__body = { errorCode: 'AMOUNT_TOO_LOW', message: 'Route not available' };
    });
    await expect(c.service.simulate(incident(), EVM_OWNER)).rejects.toThrow('RELAY_AMOUNT_TOO_LOW');
    c.relayMock.setTamper(raw => { raw.details.currencyIn.minimumAmount = '746508'; });
    await expect(c.service.simulate(incident(), EVM_OWNER)).rejects.toThrow('RELAY_INPUT_MISMATCH');
    c.relayMock.setTamper(raw => { raw.details.currencyIn.minimumAmount = '746507'; });
    expect((await c.service.simulate(incident(), EVM_OWNER)).review.route.inputAmount).toBe('746507');
  });
  it('accepts a relayable Taproot output even if the signed slippage bound is lower than the relay floor', async () => {
    const c = await setup({ incidentPricing: true });
    const run = await c.service.simulate(workflow({ amount: '674863' }), EVM_OWNER);
    expect(run.review.route).toMatchObject({ expectedOutput: '330', minimumOutput: '326' });
  });
  it('refuses the original below-dust order from a saved Review even after the current quote improves', async () => {
    const c = await setup({ incidentPricing: true });
    c.relayMock.setExpectedFactor(13_000n);
    const w = incident('1BoatSLRHtKNngkdXEeobR76b53LETtpyT');
    const legacyProvider: UniversalProviderAdapter = { ...c.provider, async quote(request) {
      const current = await c.provider.quote(request);
      if (current.source.ecosystem !== 'EVM') throw new Error('expected EVM');
      // Re-create the old adapter's accepted output with a real order commitment and matching deposit data.
      const expectedOutput = '447', minimumOutput = '443';
      const data = current.order.orderData as unknown as RelayOrderData;
      const orderData = { ...data, output: { ...data.output, payments: data.output.payments.map(payment =>
        ({ ...payment, expectedAmount: expectedOutput, minimumAmount: minimumOutput })) } };
      const orderId = relayOrderId(orderData, slug => slug === 'bitcoin' ? 'bitcoin-vm' : 'ethereum-vm');
      const deposit = { ...current.source.deposit, data: encodeRelayDepositErc20(EVM_OWNER, USDC_ARBITRUM, BigInt(request.amount), orderId) };
      return { ...current, expectedOutput, minimumOutput, order: { ...current.order, orderData, orderId }, source: { ...current.source, deposit } };
    } };
    const historical = await c.restart(legacyProvider).simulate(w, EVM_OWNER);
    const healthy = await c.service.simulate(w, EVM_OWNER);
    expect(healthy.review.route.expectedOutput).toBe('581');
    expect(compareUniversalRoutes(historical.review.route, healthy.review.route, 'REQUOTE')).toEqual([]);
    const authorized = { ...historical, phase: 'AUTHORIZED', authorization: historical.review.commitment };
    const history = new TextEncoder().encode([historical, authorized].map(record => JSON.stringify(record) + '\n').join(''));
    await c.storage.log.extend(`${historical.id}.jsonl`, history, validateUniversalLog);

    await expect(c.restart().begin(historical.id, EVM_OWNER, w)).rejects.toThrow('RELAY_BITCOIN_DUST_P2PKH');
    expect(await c.service.load(historical.id)).toMatchObject({ phase: 'PREPARED', authorization: null, requote: true, attempts: [], source: null });
  });
  it('cancels the prepared deposit and clears Review if a fee changes before wallet handoff', async () => {
    const c = await setup({ incidentPricing: true });
    const w = incident();
    const prepared = await c.service.simulate(w, EVM_OWNER);
    await c.service.review(prepared.id, prepared.review.commitment, w);
    const approval = await c.service.begin(prepared.id, EVM_OWNER, w);
    if (approval.ecosystem !== 'EVM') throw new Error('expected EVM');
    await c.service.handoff(prepared.id, approval.attempt.attemptId);
    const { hash } = c.arbitrum.wallet.send(approval.transaction);
    await c.service.report(prepared.id, { kind: 'HASH', hash });
    await c.service.observe(prepared.id);

    const deposit = await c.service.begin(prepared.id, EVM_OWNER, w);
    expect(deposit.attempt.step).toBe('DEPOSIT');
    c.relayMock.setTamper(raw => { raw.fees.relayerGas.amount = '453113'; });
    await expect(c.service.handoff(prepared.id, deposit.attempt.attemptId)).rejects.toThrow('ROUTE_CHANGED');
    const retired = await c.service.observe(prepared.id);
    expect(retired).toMatchObject({ phase: 'PREPARED', authorization: null, requote: true, source: null, routeChanges: ['FEES_OUT_OF_BOUNDS'] });
    expect(retired.attempts.at(-1)).toMatchObject({ step: 'DEPOSIT', state: 'CANCELLED', transactionHash: null });
  });
});

describe('BTC-NATIVE-001 Review: native BTC to an explicit Bitcoin address', () => {
  it('quotes, verifies and simulates Base USDC → BTC; the Review binds the recipient, minimum, fees, expiry and the FloFi fee policy', async () => {
    const c = await setup();
    const run = await c.service.simulate(workflow(), EVM_OWNER);
    const r = run.review;
    expect(r).toMatchObject({ recipient: BTC_RECIPIENT, recipientKind: 'EXPLICIT', recipientHasCode: false,
      destination: { chainId: BITCOIN_MAINNET, position: { kind: 'BLOCK', height: c.bitcoin.tip() }, recipientBalance: 'NOT_OBSERVED' },
      tokens: { output: { chainId: BITCOIN_MAINNET, kind: 'NATIVE', address: null, decimals: 8, symbol: 'BTC' } },
      feePolicy: { flofiFee: 'WORKFLOW_0_80_PCT', flofiFeeRateBps: 80, networkFeeSymbol: 'ETH' }, authorizations: { destinationAuthorization: 'NONE' } });
    // 100 USDC − 0.1 relayer fee at 60,000 USDC/BTC ≈ 0.001665 BTC: 166,499 satoshis in exact integer arithmetic (the mock rate is floored); the minimum is the owner's 1% bound, floored.
    expect(r.route).toMatchObject({ provider: 'relay', outputToken: { kind: 'NATIVE', decimals: 8 }, expectedOutput: '166499', minimumOutput: '164834',
      recipient: BTC_RECIPIENT, order: { kind: 'RELAY_V2' } });
    expect(Date.parse(r.expiresAt)).toBeLessThanOrEqual(Date.parse(r.route.quote.expiresAt));
    expect(r.source.ecosystem).toBe('EVM');
  });
  it('a different recipient is a different order and a new Review (the old authorization cannot be reused)', async () => {
    const c = await setup();
    const w1 = workflow(), w2 = workflow({ recipient: OTHER_BTC });
    const a = await c.service.simulate(w1, EVM_OWNER), b = await c.service.simulate(w2, EVM_OWNER);
    expect(a.review.route.order.orderId).not.toBe(b.review.route.order.orderId);
    await expect(c.service.review(a.id, a.review.commitment, w2)).rejects.toThrow('UNIVERSAL_SEMANTIC_REVISION_CHANGED');
    await expect(c.service.review(a.id, b.review.commitment, w1)).rejects.toThrow('UNIVERSAL_REVIEW_CHANGED');
  });
  it('refuses a provider order paying another Bitcoin address, an expired Review, and an unconfigured Bitcoin reader', async () => {
    const c = await setup();
    c.relayMock.setTamper(raw => { raw.protocol.v2.orderData.output.payments[0].recipient = OTHER_BTC; raw.details.recipient = OTHER_BTC; });
    await expect(c.service.simulate(workflow(), EVM_OWNER)).rejects.toThrow();
    c.relayMock.setTamper(null);
    const run = await c.service.simulate(workflow(), EVM_OWNER);
    c.tick(121_000);
    await expect(c.service.review(run.id, run.review.commitment, workflow())).rejects.toThrow('UNIVERSAL_REVIEW_EXPIRED');
    const off = await setup({ bitcoin: false });
    await expect(off.service.simulate(workflow(), EVM_OWNER)).rejects.toThrow('UNIVERSAL_NETWORK_NOT_ENABLED');
  });
  it('maps provider refusals to stable codes (liquidity, no route, amount too low) and insufficient balance before any wallet request', async () => {
    const c = await setup();
    for (const [message, code] of [['Insufficient liquidity', 'RELAY_INSUFFICIENT_LIQUIDITY'], ['no routes found', 'RELAY_NO_ROUTE'],
      ['Amount is too low', 'RELAY_AMOUNT_TOO_LOW']] as const) {
      c.relayMock.setRefusal(message);
      await expect(c.service.simulate(workflow(), EVM_OWNER)).rejects.toThrow(code);
    }
    c.relayMock.setRefusal(null);
    await expect(c.service.simulate(workflow({ amount: '2000000000' }), EVM_OWNER)).rejects.toThrow('UNIVERSAL_INSUFFICIENT_TOKEN');
  });
  it('native SOL → BTC is not hard-coded away: when the provider quotes it, the verified deposit_native order is built and simulated; when it does not, the live answer says so', async () => {
    const c = await setup();
    const w = workflow({ sourceChain: UNIVERSAL_NETWORKS.solana.chain, inputAsset: { kind: 'NATIVE', decimals: 9 }, amount: '500000000' });
    const run = await c.service.simulate(w, c.wallet.publicKey);
    expect(run.review).toMatchObject({ source: { ecosystem: 'SOLANA' }, route: { inputToken: { kind: 'NATIVE', decimals: 9 }, destinationChain: BITCOIN_MAINNET,
      source: { ecosystem: 'SOLANA', instruction: { programId: '99vQwtBwYtrqqD9YSXbdum3KBdxPAVxYTaQ3cfnJSrN2' } } } });
    // Today Relay answers "route … is disabled" (live, 2026-11-30): a per-request RELAY_NO_ROUTE, never a permanent FloFi rule.
    c.relayMock.setRefusal('Route from Solana (792703809) 11111111111111111111111111111111 to Bitcoin (8253038) bc1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqmql8k8 is disabled');
    await expect(c.service.simulate(w, c.wallet.publicKey)).rejects.toThrow('RELAY_NO_ROUTE');
  });
  it('Solana USDC → BTC builds and simulates the verified Relay Solana deposit', async () => {
    const c = await setup();
    const w = workflow({ sourceChain: UNIVERSAL_NETWORKS.solana.chain, inputAsset: { kind: 'TOKEN', address: USDC_SOLANA, decimals: 6 }, amount: '50000000' });
    const run = await c.service.simulate(w, c.wallet.publicKey);
    expect(run.review).toMatchObject({ recipient: BTC_RECIPIENT, source: { ecosystem: 'SOLANA' }, feePolicy: { networkFeeSymbol: 'SOL' },
      route: { sourceChain: UNIVERSAL_NETWORKS.solana.chain, destinationChain: BITCOIN_MAINNET, expectedOutput: '83249' } });
  });
  it('refuses a new Relay minimum before the Solana wallet prompt; a signed deposit is never discarded for a re-quote', async () => {
    const c = await setup();
    const w = workflow({ sourceChain: UNIVERSAL_NETWORKS.solana.chain, inputAsset: { kind: 'TOKEN', address: USDC_SOLANA, decimals: 6 }, amount: '50000000' });
    const run = await c.service.simulate(w, c.wallet.publicKey);
    await c.service.review(run.id, run.review.commitment, w);
    const tooLow = (raw: Record<string, unknown>) => { raw.__httpStatus = 400; raw.__body = { errorCode: 'AMOUNT_TOO_LOW', message: 'Route not available' }; };
    c.relayMock.setTamper(tooLow);
    // The re-check runs before any transaction exists for the wallet to sign.
    await expect(c.service.begin(run.id, c.wallet.publicKey, w)).rejects.toThrow('RELAY_AMOUNT_TOO_LOW');
    expect(await c.service.load(run.id)).toMatchObject({ phase: 'PREPARED', authorization: null, requote: true, source: null, attempts: [] });
  });
});

describe('KAN-143: 1 USDC on Solana to native BTC, when Relay does not answer the re-check just before the wallet', () => {
  /** The same run, stored once; its Relay answers through `fails` until that list is empty. */
  async function authorized() {
    const c = await setup(), fails: string[] = [], quotes = { asked: 0 };
    const service = c.restart(createRelayProvider({ http: { ...c.relayMock.http, post: async (...args) => {
      quotes.asked++; const code = fails.shift(); if (code) throw new Error(code);
      return c.relayMock.http.post(...args);
    } } }));
    const w = workflow({ sourceChain: UNIVERSAL_NETWORKS.solana.chain, inputAsset: { kind: 'TOKEN', address: USDC_SOLANA, decimals: 6 }, amount: '1000000' });
    const run = await service.simulate(w, c.wallet.publicKey), record = await service.review(run.id, run.review.commitment, w);
    quotes.asked = 0;
    return { c, service, w, record, fails, quotes, begin: () => service.begin(run.id, c.wallet.publicKey, w) };
  }
  const shown = (record: UniversalRecord, error: string | null, now = T0) => projectSimulation(record.workflow as unknown as Workflow, createBaseSepoliaReviewContext(),
    { kind: 'universal', state: { record: { ...record, provenance: 'PUBLIC_MAINNET' }, busy: false, error } } as unknown as SimulationSource, now);

  it.each(['UNIVERSAL_PROVIDER_RATE_LIMITED', 'RELAY_HTTP_503', 'UNIVERSAL_PROVIDER_UNAVAILABLE'])('asks once more after %s and prepares the same reviewed transaction', async code => {
    const t = await authorized(); t.fails.push(code);
    const begun = await t.begin();
    expect(begun).toMatchObject({ ecosystem: 'SOLANA', attempt: { step: 'DEPOSIT', state: 'PREPARED', reviewCommitment: t.record.review.commitment } });
    expect(t.quotes.asked).toBe(2); expect(begun.record.attempts).toHaveLength(1);
  });
  it('still stops when it stays unanswered: nothing is prepared, the authorization stands and the log can name the cause', async () => {
    const t = await authorized(); t.fails.push('UNIVERSAL_PROVIDER_RATE_LIMITED', 'RELAY_HTTP_503');
    const refusal = await t.begin().then(() => null, (cause: unknown) => cause as Error);
    expect(refusal).toMatchObject({ message: 'UNIVERSAL_ROUTE_REVALIDATION_UNAVAILABLE', cause: { message: 'RELAY_HTTP_503' } }); expect(t.quotes.asked).toBe(2);
    const logged: Record<string, string>[] = []; reportUniversalFailure(refusal, 'begin', fields => { logged.push(fields); });
    expect(logged).toMatchObject([{ code: 'UNIVERSAL_ROUTE_REVALIDATION_UNAVAILABLE', causeCode: 'RELAY_HTTP_503', provider: 'relay' }]);
    const saved = await t.service.load(t.record.id);
    expect(saved).toMatchObject({ phase: 'AUTHORIZED', attempts: [], error: null });
    // The same authorization goes on once the provider answers, with one request to the wallet.
    expect((await t.begin()).record.attempts).toHaveLength(1);
  });
  it.each(['UNIVERSAL_PROVIDER_TIMEOUT', 'RELAY_HTTP_401'])('does not ask again after %s', async code => {
    const t = await authorized(); t.fails.push(code);
    await expect(t.begin()).rejects.toThrow('UNIVERSAL_ROUTE_REVALIDATION_UNAVAILABLE'); expect(t.quotes.asked).toBe(1);
  });
  it('keeps the accepted quote on screen, with its BTC, minimum, fees and validity, and says why nothing was sent', async () => {
    const { record } = await authorized(), before = shown(record, null), after = shown(record, 'UNIVERSAL_ROUTE_REVALIDATION_UNAVAILABLE');
    expect(before.steps[0]!.result).toMatch(/^0\.0000\d+ BTC$/);
    expect(after).toMatchObject({ status: 'attention', expiresAt: before.expiresAt, fees: before.fees, steps: [{ result: before.steps[0]!.result, minimum: before.steps[0]!.minimum, resultLabel: 'Estimated BTC', provider: 'Relay' }] });
    expect(after.expiresAt).toBeGreaterThan(T0); expect(after.fees.length).toBeGreaterThan(0);
    expect(after.warnings).toContainEqual({ severity: 'attention', message: simulationError('UNIVERSAL_ROUTE_REVALIDATION_UNAVAILABLE', 'universal') });
  });
  it('never revives a quote that expired, was not accepted, belongs to another workflow or already has a request', async () => {
    const { record } = await authorized(), code = 'UNIVERSAL_ROUTE_REVALIDATION_UNAVAILABLE';
    expect(shown(record, code, Date.parse(record.review.expiresAt))).toMatchObject({ status: 'blocked', steps: [{ result: null }] });
    expect(shown({ ...record, authorization: null, phase: 'PREPARED' }, code).status).toBe('blocked');
    const attempts = (...list: object[]) => shown({ ...record, attempts: list as unknown as UniversalRecord['attempts'] }, code);
    const commitment = record.review.commitment, sent = { step: 'DEPOSIT', state: 'SUBMITTED', transactionHash: 'sig', reviewCommitment: commitment };
    for (const open of [{}, sent, { ...sent, state: 'UNKNOWN', transactionHash: null }, { ...sent, state: 'CONFIRMED', reconciled: true }, { step: 'APPROVAL', state: 'CONFIRMED', reconciled: false }, { ...sent, state: 'CANCELLED', transactionHash: null }])
      expect(attempts(open).status, JSON.stringify(open)).toBe('blocked');
    // What leaves nothing open does not take the quote away: a request declined under an earlier Review, and a confirmed approval.
    expect(attempts({ step: 'DEPOSIT', state: 'CANCELLED', transactionHash: null, reviewCommitment: 'earlier' }, { step: 'APPROVAL', state: 'CONFIRMED', transactionHash: '0x1', reconciled: true }).steps[0]!.result).toMatch(/BTC$/);
    expect(projectSimulation({ ...record.workflow, revision: 9 } as unknown as Workflow, createBaseSepoliaReviewContext(),
      { kind: 'universal', state: { record: { ...record, provenance: 'PUBLIC_MAINNET' }, busy: false, error: code } } as unknown as SimulationSource, T0).status).toBe('blocked');
    expect(shown(record, 'RELAY_NO_ROUTE')).toMatchObject({ status: 'blocked', steps: [{ result: null }] });
  });
});

describe('BTC-NATIVE-001 reconciliation on Bitcoin Mainnet', () => {
  it('replays a rejected exact-input purchase through independent source and refund finality, without resending', async () => {
    const c = await setup({ incidentPricing: true });
    const w = incident();
    const run = await c.service.simulate(w, EVM_OWNER);
    await c.service.review(run.id, run.review.commitment, w);
    for (const step of ['APPROVAL', 'DEPOSIT']) {
      const request = await c.service.begin(run.id, EVM_OWNER, w);
      if (request.ecosystem !== 'EVM') throw new Error('expected EVM');
      expect(request.attempt.step).toBe(step);
      await c.service.handoff(run.id, request.attempt.attemptId);
      await c.service.report(run.id, { kind: 'HASH', hash: c.arbitrum.wallet.send(request.transaction).hash });
      await c.service.observe(run.id);
    }
    const included = await c.service.load(run.id);
    expect(included.source).toMatchObject({ final: false, ownerDebit: '746507' });
    const reason = 'DEPOSITED_AMOUNT_TOO_LOW_TO_FILL';
    const { route } = run.review;
    c.relayMock.setStatus(route.quote.id, { status: 'failure', failReason: reason });
    const expected = await c.service.observe(run.id);
    expect(expected).toMatchObject({ verdict: 'PENDING', error: 'UNIVERSAL_PROVIDER_REPORTED_FAILURE_REFUND_EXPECTED' });
    expect(progressOf(expected).active?.label).toBe('Provider rejected · refund expected');

    c.relayMock.setStatus(route.quote.id, { status: 'pending' });
    const retrying = await c.restart().observe(run.id);
    expect(retrying).toMatchObject({ phase: 'RECOVERY_REQUIRED', verdict: 'PENDING', error: 'UNIVERSAL_PROVIDER_PROCESSING', refund: null,
      lastHint: { status: 'PENDING', failReason: reason } });
    expect(universalNeedsObservation(retrying)).toBe(true);
    c.tick(24 * 3_600_000);
    expect(await c.restart().observe(run.id)).toMatchObject({ phase: 'RECOVERY_REQUIRED', error: 'UNIVERSAL_DELIVERY_DELAYED' });

    c.relayMock.setStatus(route.quote.id, { status: 'refund' });
    const announced = await c.service.observe(run.id);
    expect(progressOf(announced).active?.label).toBe('Refund reported · awaiting transaction reference');
    const refund = c.arbitrum.deliver({ recipient: EVM_OWNER, token: USDC_ARBITRUM, amount: 744628n, orderId: route.order.orderId });
    c.relayMock.setStatus(route.quote.id, { status: 'refund', txHashes: [refund] });
    const reported = await c.restart().observe(run.id);
    expect(reported).toMatchObject({ verdict: 'PENDING', source: { final: false }, refund: null,
      error: 'UNIVERSAL_REFUND_NOT_OBSERVED', lastHint: { failReason: reason } });
    const pending = progressOf(reported);
    expect(pending.active?.operations.at(-1)).toMatchObject({ label: 'Refund pending verification', hash: null, explorer: null,
      providerExplorer: `https://arbiscan.io/tx/${refund}` });
    expect(projectLiveExecutionResult(pending).settlementTransaction).toBeNull();
    const conversation = { source: { kind: 'universal', state: { record: reported } }, progress: pending } as LifecycleView;
    expect(executionQuestion('Meu reembolso chegou?')).toBe('RECEIVED');
    expect(executionStatusAnswer(conversation, 'RECEIVED', 'PT')?.text).toContain('Um reembolso foi informado e está sendo verificado.');
    expect(executionStatusAnswer(conversation, 'SIGNATURE', 'EN')?.text).toBe('No. Nothing in this execution needs your signature right now.');
    expect(universalNeedsObservation(reported)).toBe(true);
    c.arbitrum.mine();
    expect(await c.restart().observe(run.id)).toMatchObject({ verdict: 'PENDING', source: { final: true }, refund: null });
    c.arbitrum.mine();
    const confirmed = await c.restart().observe(run.id);
    expect(confirmed).toMatchObject({ verdict: 'REFUNDED', refund: { transactionHash: refund, recipient: EVM_OWNER, amount: '744628' },
      destination: null, error: null, feeObligation: { status: 'WAIVED', feeAmount: '0', reason: 'WORKFLOW_REFUNDED' } });
    expect(universalNeedsObservation(confirmed)).toBe(false);
    await expect(c.service.begin(run.id, EVM_OWNER, w)).rejects.toThrow('UNIVERSAL_DEPOSIT_ALREADY_CONFIRMED');
    expect(confirmed.attempts.filter(a => a.step === 'DEPOSIT')).toHaveLength(1);

    const flow = w as unknown as Workflow;
    const progress = progressOf(confirmed);
    expect(lifecycleCanvasExecution(flow, progress)).toMatchObject({ settled: true, nodes: { 'node-bridge': { visual: 'refunded', text: { key: 'Refunded' } } } });
    const receipt = projectExecutionReceipt(projectDashboardRun({ runId: run.id, workflowId: w.workflowId, flow: 'crosschain-universal',
      status: 'REFUNDED', provenance: 'PUBLIC_MAINNET', ownerAccount: EVM_OWNER, needsObservation: false, errorCode: null,
      attentionRequired: false, hasEvidence: false, createdAt: null, updatedAt: null }, progress));
    expect(receipt).toMatchObject({ status: 'Refunded', completed: 0,
      transaction: { label: 'View source deposit', explorer: `https://arbiscan.io/tx/${confirmed.source!.transactionHash}` },
      settlementTransaction: { label: 'View refund transaction', explorer: `https://arbiscan.io/tx/${refund}` },
      values: expect.arrayContaining([expect.objectContaining({ label: 'You sent', value: '0.746507 USDC' }),
        expect.objectContaining({ label: 'Refunded', value: '0.744628 USDC' }), expect.objectContaining({ label: 'FloFi fee', value: 'Waived' }),
        expect.objectContaining({ label: 'Difference between sent and refunded', value: '0.001879 USDC' })]),
      fees: [{ label: 'Network fee', value: expect.stringMatching(/^0\.[0-9]+ ETH$/), observed: true }] });
    expect(receipt.values.some(row => row.label === 'Delivered')).toBe(false);
  });
  it('is not complete when the source confirms; awaits six confirmations of the order-bound payment, then reconciles once with on-chain evidence', async () => {
    const c = await setup();
    const confirmed = await executeBase(c);
    expect(confirmed).toMatchObject({ phase: 'IN_FLIGHT', verdict: 'PENDING', destination: null, evidence: null });
    const txid = fillAndReport(c, confirmed);
    // In the mempool: verified and bound to the order, 0 confirmations; never complete, never a second signature.
    const mempool = await c.service.observe(confirmed.id);
    expect(mempool).toMatchObject({ verdict: 'PENDING', destination: null, error: 'UNIVERSAL_BITCOIN_AWAITING_CONFIRMATIONS',
      bitcoinDelivery: { transactionHash: txid, confirmations: 0, required: 6, amount: confirmed.review.route.expectedOutput } });
    expect(universalNeedsObservation(mempool)).toBe(true);
    const live = projectLiveExecutionResult(progressOf(mempool));
    expect(live.settlementTransaction).toMatchObject({ label: 'View Bitcoin delivery', explorer: `https://mempool.space/tx/${txid}` });
    expect(live.values).toContainEqual({ label: 'Destination amount observed · awaiting reconciliation', value: '0.00166499 BTC', observed: true });
    expect(live.values.some(row => row.label === 'Delivered')).toBe(false);
    c.bitcoin.mine(1);
    expect(await c.service.observe(confirmed.id)).toMatchObject({ verdict: 'PENDING', bitcoinDelivery: { confirmations: 1 } });
    // Review finding: repeated checks at an unchanged depth append nothing to the run's log (no unbounded growth while confirming).
    const lines = async () => new TextDecoder().decode((await c.storage.log.read(confirmed.id + '.jsonl'))!).trimEnd().split('\n').length;
    const before = await lines();
    for (let i = 0; i < 20; i++) { c.tick(15_000); await c.service.observe(confirmed.id); }
    expect(await lines()).toBe(before);
    // Hours later, a block-confirmed payment is only deepening: never "needs attention".
    c.tick(4 * 3_600_000);
    c.bitcoin.mine(4);
    expect(await c.service.observe(confirmed.id)).toMatchObject({ phase: 'IN_FLIGHT', verdict: 'PENDING', bitcoinDelivery: { confirmations: 5 } });
    c.bitcoin.mine(1);
    const reconciled = await c.service.observe(confirmed.id);
    expect(reconciled).toMatchObject({ phase: 'RECONCILED', verdict: 'RECONCILED', received: confirmed.review.route.expectedOutput,
      destination: { chainId: BITCOIN_MAINNET, transactionHash: txid, recipient: BTC_RECIPIENT, token: 'native', orderBound: true, final: true },
      feeObligation: { status: 'OBLIGATED', rateBps: 80, notional: { token: USDC_BASE, amount: '100000000' }, feeAmount: '800000' } });
    expect(reconciled.evidence!.transactions.at(-1)).toEqual({ chain: BITCOIN_MAINNET, step: 'DELIVERY', transactionHash: txid, explorer: `https://mempool.space/tx/${txid}` });
    expect(reconciled.evidence!.bundle.reconciliation.limitations).toContain('DELIVERY_REFERENCES_ORDER_ON_CHAIN');
    expect(universalExplorerTx(BITCOIN_MAINNET, txid)).toBe(`https://mempool.space/tx/${txid}`);
    // Idempotent: observing again issues no new evidence; the fee is obligated exactly once.
    const again = await c.restart().observe(confirmed.id);
    expect(again.evidence?.bundleHash).toBe(reconciled.evidence?.bundleHash);
    expect(again.attempts.filter(a => a.step === 'DEPOSIT')).toHaveLength(1);
  });
  it('a fill without the order marker, with two markers, below the minimum or to another address never completes the run', async () => {
    for (const [patch, expected] of [
      [{ orderId: null }, { verdict: 'PENDING', error: 'UNIVERSAL_DELIVERY_ORDER_NOT_BOUND' }],
      [{ extraMarker: '0x' + 'ab'.repeat(32) }, { verdict: 'PENDING', error: 'UNIVERSAL_DELIVERY_ORDER_NOT_BOUND' }],
      [{ amount: 1_000n }, { verdict: 'DIVERGENT', phase: 'RECONCILIATION_REQUIRED', error: 'UNIVERSAL_DELIVERY_BELOW_MINIMUM' }],
      [{ recipient: OTHER_BTC }, { verdict: 'DIVERGENT', error: 'UNIVERSAL_DELIVERY_RECIPIENT_MISMATCH' }],
    ] as const) {
      const c = await setup();
      const confirmed = await executeBase(c);
      fillAndReport(c, confirmed, patch);
      c.bitcoin.mine(6);
      const observed = await c.service.observe(confirmed.id);
      expect(observed, Object.keys(patch).join()).toMatchObject(expected);
      expect(observed.evidence).toBeNull();
    }
  });
  it('indexer disagreement (a reorganization or a lying indexer) and an indexer outage keep the run waiting; agreement then reconciles', async () => {
    const c = await setup();
    const confirmed = await executeBase(c);
    fillAndReport(c, confirmed);
    c.bitcoin.mine(6);
    const at = c.bitcoin.tip() - 5;
    c.bitcoin.diverge(at);
    expect(await c.service.observe(confirmed.id)).toMatchObject({ verdict: 'PENDING', destination: null, error: 'UNIVERSAL_DESTINATION_PENDING' });
    c.bitcoin.diverge(at, false);
    c.bitcoin.setDown('witness.mock');
    expect(await c.service.observe(confirmed.id)).toMatchObject({ verdict: 'PENDING', destination: null, observation: { outcome: 'TEMPORARY_FAILURE' } });
    c.bitcoin.setDown('witness.mock', false);
    expect(await c.service.observe(confirmed.id)).toMatchObject({ verdict: 'RECONCILED' });
  });
  it('a short payment in the mempool, or a non-paying hash beside a deepening fill, never ends the run before final depth (review finding)', async () => {
    const shallow = await setup();
    const run = await executeBase(shallow);
    fillAndReport(shallow, run, { amount: 1_000n });
    // 0 confirmations (replaceable): waiting, not a terminal divergence.
    expect(await shallow.service.observe(run.id)).toMatchObject({ verdict: 'PENDING', error: 'UNIVERSAL_DESTINATION_PENDING' });
    shallow.bitcoin.mine(6);
    expect(await shallow.service.observe(run.id)).toMatchObject({ verdict: 'DIVERGENT', error: 'UNIVERSAL_DELIVERY_BELOW_MINIMUM' });
    const mixed = await setup();
    const paid = await executeBase(mixed), route = paid.review.route;
    const other = mixed.bitcoin.fill({ recipient: OTHER_BTC, amount: 50_000n, orderId: null });
    mixed.bitcoin.mine(6);
    const fill = mixed.bitcoin.fill({ recipient: route.recipient, amount: BigInt(route.expectedOutput), orderId: route.order.orderId });
    mixed.bitcoin.mine(2);
    mixed.relayMock.setStatus(route.quote.id, { status: 'success', inTxHashes: [paid.source?.transactionHash], txHashes: [other, fill] });
    expect(await mixed.service.observe(paid.id)).toMatchObject({ verdict: 'PENDING', error: 'UNIVERSAL_BITCOIN_AWAITING_CONFIRMATIONS',
      bitcoinDelivery: { transactionHash: fill, confirmations: 2 } });
    mixed.bitcoin.mine(4);
    expect(await mixed.service.observe(paid.id)).toMatchObject({ verdict: 'RECONCILED', destination: { transactionHash: fill } });
  });
  it('a provider-reported refund is verified on the source chain (owner credited, order-bound) and ends the run as REFUNDED', async () => {
    const c = await setup();
    const confirmed = await executeBase(c), route = confirmed.review.route;
    const hash = c.base.deliver({ recipient: EVM_OWNER, token: USDC_BASE, amount: BigInt(route.inputAmount), orderId: route.order.orderId });
    c.relayMock.setStatus(route.quote.id, { status: 'refund', inTxHashes: [confirmed.source?.transactionHash], txHashes: [hash] });
    c.base.mine(); c.base.mine(); c.base.mine();
    const refunded = await c.service.observe(confirmed.id);
    expect(refunded).toMatchObject({ phase: 'REFUNDED', verdict: 'REFUNDED', refund: { chainId: UNIVERSAL_NETWORKS.base.chain, transactionHash: hash, recipient: EVM_OWNER },
      feeObligation: { status: 'WAIVED' }, evidence: null });
  });
  it('a public Bitcoin reader needs two HTTPS indexers on distinct hosts (indexer agreement proves depth)', () => {
    for (const urls of [['https://mempool.space/api'], ['https://mempool.space/api', 'https://mempool.space/api/'], ['https://mempool.space/api', 'http://127.0.0.1:8566/bitcoin']])
      expect(() => createBitcoinReader(urls, { finalConfirmations: 6 }), urls.join()).toThrow('UNIVERSAL_BITCOIN_INDEXER_INVALID');
    expect(createBitcoinReader(['https://mempool.space/api', 'https://blockstream.info/api'], { finalConfirmations: 6 }).indexers).toHaveLength(2);
  });
  it('no delivery past the Bitcoin attention window needs attention, and FloFi never re-sends or asks for another signature', async () => {
    const c = await setup();
    const confirmed = await executeBase(c);
    c.tick(3 * 3_600_000 + 1_000);
    expect(await c.service.observe(confirmed.id)).toMatchObject({ phase: 'RECOVERY_REQUIRED', verdict: 'PENDING', error: 'UNIVERSAL_DELIVERY_DELAYED' });
    // Unknown outcome: FloFi never re-sends funds or asks for another signature on its own.
    await expect(c.service.begin(confirmed.id, EVM_OWNER, confirmed.workflow)).rejects.toThrow();
  });
  it('one Bitcoin delivery can settle only one run', async () => {
    const c = await setup();
    const first = await executeBase(c), second = await executeBase(c);
    const txid = fillAndReport(c, first);
    c.relayMock.setStatus(second.review.route.quote.id, { status: 'success', inTxHashes: [second.source?.transactionHash], txHashes: [txid] });
    c.bitcoin.mine(6);
    expect(await c.service.observe(first.id)).toMatchObject({ verdict: 'RECONCILED' });
    // The other run's order id is not in that transaction: it is not bound, never a second claim of the same delivery.
    expect(await c.service.observe(second.id)).toMatchObject({ verdict: 'PENDING', destination: null, error: 'UNIVERSAL_DELIVERY_ORDER_NOT_BOUND' });
  });
});
