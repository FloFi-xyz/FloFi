// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-NORA-002: LayerZero OFT (canonical BRS) inside the universal router service — selection by guaranteed minimum (never forced), the owner's
 * one signature (no allowance: a native OFT burns from its caller), the source proven from its own OFTSent and burn, the GUID persisted,
 * settlement only on a proven destination receipt of that GUID, no duplicate settlement, attention without resubmission, and a fee rise between
 * Review and the wallet prompt treated as a route change.
 * The quote is the real adapter on a closed replay of mainnet reads; the source chain is the MOCKED loopback harness (an OFT double logs what the
 * deployed contract logs); the on-chain pins and the destination scan are proven in layerzero-oft.test.ts and given here.
 * Nothing is signed by a real owner and nothing reaches a public network.
 */
import { readFileSync } from 'node:fs';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createFileExecutionStorage } from '@defi-workflow-engine/reference-executor';
import { NORA_BRS } from '@defi-workflow-engine/action-registry';
import { createUniversalBridgeNode, UNIVERSAL_NETWORKS, type SemanticWorkflow, type UniversalBridgeFields } from '@defi-workflow-engine/workflow-contracts';
import { createRelayProvider } from './relay-provider.ts';
import type * as LayerZero from './layerzero-oft.ts';
import { createLayerZeroOftAdapter } from './layerzero-oft.ts';
import { createUniversalRouterService, type EvmReviewSource, type UniversalRecord } from './service.ts';
import type { UniversalPriceReader } from './route-economics.ts';
import { createEvmMockChain, createRelayMock, createSolanaMock, mockedUniversalDeployment, type EvmMock } from './universal.test-harness.ts';

const proofs = vi.hoisted(() => ({ admission: vi.fn<() => Promise<string>>(), delivery: vi.fn<(claim: (hash: string) => Promise<boolean>) => unknown>() }));
vi.mock('./layerzero-oft.ts', async importOriginal => {
  const real = await importOriginal<typeof LayerZero>();
  return { ...real, assertLayerZeroAdmission: async () => proofs.admission(),
    findLayerZeroDelivery: async (_deps: unknown, _route: unknown, _guid: string, _from: unknown, claim: (hash: string) => Promise<boolean>) => proofs.delivery(claim) };
});

type Call = { rpc: string; method: string; params: unknown[]; result: unknown };
const REPLAY = JSON.parse(readFileSync(new URL('../testdata/universal/layerzero-brs-replay-2026-12-18.json', import.meta.url), 'utf8')) as { nowMs: number; calls: Call[] };
const BRS = NORA_BRS.evm['eip155:8453']!, IMPLEMENTATION_SHA256 = '9fcdc1daa02352a6aefa477b4b86b9be79050816b4490847d67b493cc6085247';
const OWNER = '0x1111111111111111111111111111111111111111', RECIPIENT = '0x2222222222222222222222222222222222222222';
const FEE = 2_321_003_086_776_624n;
const USDC = { base: '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913', ethereum: '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48' };
const canon = (v: unknown): string => Array.isArray(v) ? '[' + v.map(canon).join(',') + ']' : v && typeof v === 'object'
  ? '{' + Object.keys(v).sort().map(k => JSON.stringify(k) + ':' + canon((v as Record<string, unknown>)[k])).join(',') + '}' : JSON.stringify(v);
/** The closed replay, answering a quote for any recipient from the recorded answer of the same selector, destination and amount. */
function replay(feeOverride: () => bigint | null) {
  const quoteKey = (data: string) => { const sel = data.slice(0, 10), body = data.slice(10), head = sel === '0x3b6f743b' ? 128 : 64;
    return sel + body.slice(head, head + 64) + body.slice(head + 128, head + 192); };
  const answer = (rpc: string) => async (method: string, params: readonly unknown[]) => {
    const p = ['eth_call', 'eth_getCode', 'eth_getStorageAt'].includes(method) ? [...params.slice(0, -1), 'BLOCK'] : [...params];
    const data = method === 'eth_call' ? String((p[0] as { data: string }).data) : '';
    const hit = REPLAY.calls.find(c => canon([c.rpc, c.method, c.params]) === canon([rpc, method, p])) ?? (/^0x(0d35b415|3b6f743b)/.test(data)
      ? REPLAY.calls.find(c => c.rpc === rpc && c.method === 'eth_call' && quoteKey(String((c.params[0] as { data: string }).data)) === quoteKey(data)) : undefined);
    if (!hit && data.startsWith('0xe5839836')) return '0x' + '0'.repeat(64);
    if (!hit && method === 'getMultipleAccounts' && (p[1] as { commitment?: string }).commitment === 'confirmed') return { context: { slot: 1 }, value: [null] };
    if (!hit) throw new Error('REPLAY_MISS');
    const fee = feeOverride();
    return fee !== null && data.startsWith('0x3b6f743b') ? '0x' + fee.toString(16).padStart(64, '0') + '0'.repeat(64) : structuredClone(hit.result);
  };
  return { evmRpcs: { 'eip155:8453': answer('eip155:8453'), 'eip155:1': answer('eip155:1') }, solanaRpc: answer('solana') };
}

function bridge(fields: Partial<UniversalBridgeFields> = {}): SemanticWorkflow {
  const node = createUniversalBridgeNode('node-bridge', { sourceChain: UNIVERSAL_NETWORKS.base.chain, destinationChain: UNIVERSAL_NETWORKS.ethereum.chain,
    inputAsset: { kind: 'TOKEN', address: BRS, decimals: 6 }, outputAsset: { kind: 'TOKEN', address: BRS, decimals: 6 }, amount: '100000000',
    recipient: RECIPIENT, slippageBps: 50, providers: ['layerzero'], selection: 'PREFERENCE_ORDER', ...fields });
  return { schemaVersion: '1.0.0', workflowId: 'wf-layerzero', revision: 1, nodes: [node], resourceEdges: [] } as SemanticWorkflow;
}

async function setup(options: { relayFeeUnits?: bigint; native?: bigint; relayRate?: bigint; prices?: UniversalPriceReader } = {}) {
  let clock = REPLAY.nowMs, fee: bigint | null = null, entropy = 0;
  const D = mockedUniversalDeployment();
  const evm: Record<string, EvmMock> = Object.fromEntries(Object.keys(D.evm).map(chain => [chain, createEvmMockChain(D.evm[chain]!, { now: () => clock,
    tokens: chain === 'eip155:8453' ? { [BRS]: 6, [USDC.base]: 6 } : chain === 'eip155:1' ? { [BRS]: 6, [USDC.ethereum]: 6 } : {}, oft: chain === 'eip155:8453' ? { [BRS]: { eid: 30184, messagingFee: FEE } } : {} })]));
  const solana = createSolanaMock(D.solana, { mints: {} });
  const relayMock = createRelayMock({ now: () => clock, decimals: () => 6, symbol: () => 'BRS', ...options.relayFeeUnits !== undefined ? { feeUnits: options.relayFeeUnits } : {},
    ...options.relayRate !== undefined ? { rate: () => options.relayRate! } : {} });
  const dir = await mkdtemp(join(tmpdir(), 'flofi-layerzero-')), storage = createFileExecutionStorage(dir, 'UNIVERSAL_BUSY');
  const service = createUniversalRouterService({ storage, evmRpcs: Object.fromEntries(Object.entries(evm).map(([c, m]) => [c, m.rpc])),
    solanaRpc: solana.rpc, providers: { relay: createRelayProvider({ http: relayMock.http }),
      layerzero: createLayerZeroOftAdapter({ ...replay(() => fee), entropy: () => new Uint8Array(32).fill(++entropy % 251) }) },
    provenance: 'MOCKED', executionEnabled: true, now: () => new Date(clock), mockedDeployment: D, ...options.prices ? { prices: options.prices } : {} });
  const base = evm['eip155:8453']!;
  base.setNative(OWNER, options.native ?? 10n ** 18n);
  base.setToken(BRS, OWNER, 1_000_000_000n);
  return { service, storage, base, relayMock, ethereum: evm['eip155:1']!, tick: (ms: number) => { clock += ms; }, raiseFee: (value: bigint | null) => { fee = value; } };
}
type Ctx = Awaited<ReturnType<typeof setup>>;
async function execute(c: Ctx, id: string, w: SemanticWorkflow): Promise<UniversalRecord> {
  const begun = await c.service.begin(id, OWNER, w);
  if (begun.ecosystem !== 'EVM') throw new Error('expected EVM');
  expect(begun.attempt.step).toBe('DEPOSIT');
  await c.service.handoff(id);
  const { hash } = c.base.wallet.send(begun.transaction);
  await c.service.report(id, { kind: 'HASH', hash });
  return c.service.observe(id);
}
const deliveryAt = async (c: Ctx, record: UniversalRecord, hash = '0x' + 'cd'.repeat(32)) => {
  const block = await (c.ethereum.rpc('eth_getBlockByNumber', ['latest', false]) as Promise<{ number: string; hash: string }>);
  return { delivery: { chainId: 'eip155:1', transactionHash: hash, position: { kind: 'BLOCK' as const, height: Number(block.number) }, blockHash: block.hash,
    timestamp: Math.floor(REPLAY.nowMs / 1000), recipient: RECIPIENT, token: BRS, amount: record.review.route.minimumOutput, orderBound: true,
    orderProof: 'LAYERZERO_OFT_V2_V1' as const, discoveredBy: 'CHAIN_SCAN' as const, contentHash: '0x' + '12'.repeat(32), final: true } };
};

beforeEach(() => {
  proofs.admission.mockReset().mockResolvedValue(IMPLEMENTATION_SHA256);
  proofs.delivery.mockReset().mockResolvedValue({ waiting: 'UNIVERSAL_DESTINATION_PENDING', scanFrom: 5_010 });
});

describe('BUILD-NORA-002: LayerZero OFT BRS in the universal router', () => {
  it('reviews one signature: the owner\'s own send with the messaging fee as value, no allowance, simulated and proven from OFTSent and the burn', async () => {
    const c = await setup(), w = bridge();
    const run = await c.service.simulate(w, OWNER), src = run.review.source as EvmReviewSource;
    expect(run.review.route).toMatchObject({ provider: 'layerzero', order: { kind: 'LAYERZERO_OFT_V2' }, minimumOutput: '100000000', expectedOutput: '100000000' });
    expect(src.approvals).toEqual([]);
    expect(src.calls.map(x => [x.purpose, x.to])).toEqual([['BRIDGE_DEPOSIT', BRS]]);
    expect(src.simulation.ownerDebit).toBe('100000000');
    expect(src.depositoryCodeSha256).toBe(IMPLEMENTATION_SHA256);
    expect(run.review.authorizations.sourceSignatures).toBe(1);
    expect(run.review.selection.considered).toEqual([expect.objectContaining({ provider: 'layerzero', outcome: 'SELECTED' })]);
  });

  it('settles only on the proven destination receipt of its GUID; the source confirmation alone is never a delivery', async () => {
    const c = await setup(), w = bridge();
    const sim = await c.service.simulate(w, OWNER), run = await c.service.review(sim.id, sim.review.commitment, w);
    let record = await execute(c, run.id, w);
    expect(record).toMatchObject({ phase: 'SOURCE_CONFIRMED', destination: null, source: { ownerDebit: '100000000', messageGuid: expect.stringMatching(/^0x[0-9a-f]{64}$/) } });
    expect(record.attempts.map(a => [a.step, a.state])).toEqual([['DEPOSIT', 'CONFIRMED']]);
    for (let i = 0; i < 3; i++) c.base.mine();
    record = await c.service.observe(run.id);
    expect(record).toMatchObject({ phase: 'IN_FLIGHT', destination: null, verdict: 'PENDING', error: 'UNIVERSAL_DESTINATION_PENDING' });
    // A cursor that moved less than a full observation's budget is not recorded: waiting polls append nothing (the run log stays bounded).
    expect(record.layerZeroScanFrom).toBeUndefined();
    const before = await c.service.load(run.id);
    for (let i = 0; i < 20; i++) expect(await c.service.observe(run.id)).toEqual(before);
    proofs.delivery.mockResolvedValue({ waiting: 'UNIVERSAL_DESTINATION_PENDING', scanFrom: run.review.destination.position.height + 10_000 });
    expect(await c.service.observe(run.id)).toMatchObject({ layerZeroScanFrom: run.review.destination.position.height + 10_000 });
    const proof = await deliveryAt(c, record);
    proofs.delivery.mockImplementation(async claim => (await claim(proof.delivery.transactionHash)) ? proof : { divergent: 'UNIVERSAL_DELIVERY_CLAIMED_BY_ANOTHER_RUN' });
    for (let i = 0; i < 3; i++) c.ethereum.mine();
    record = await c.service.observe(run.id);
    expect(record).toMatchObject({ phase: 'RECONCILED', verdict: 'RECONCILED', received: '100000000', destination: { orderProof: 'LAYERZERO_OFT_V2_V1', discoveredBy: 'CHAIN_SCAN' },
      feeObligation: { status: 'OBLIGATED' } });
    expect(record.evidence!.bundle.reconciliation.limitations).toContain('LAYERZERO_MESSAGE_GUID_BOUND_DVN_VERIFIED');
    expect(record.evidence!.transactions).toEqual(expect.arrayContaining([expect.objectContaining({ step: 'LAYERZERO_MESSAGE',
      explorer: `https://layerzeroscan.com/tx/${record.source!.transactionHash}` })]));
    // Duplicate events: the same destination receipt never settles a second run.
    const sim2 = await c.service.simulate(w, OWNER), run2 = await c.service.review(sim2.id, sim2.review.commitment, w);
    await execute(c, run2.id, w);
    for (let i = 0; i < 3; i++) c.base.mine();
    expect(await c.service.observe(run2.id)).toMatchObject({ phase: 'RECONCILIATION_REQUIRED', verdict: 'DIVERGENT', error: 'UNIVERSAL_DELIVERY_CLAIMED_BY_ANOTHER_RUN' });
  });

  // BUILD-NORA-002 wallet-execution review: transaction identification, the source-message claim, allowance handling and fee evidence.
  it('records the messaging fee actually paid, observes no allowance, and never claims one source message for two runs', async () => {
    // (A native balance the mock's quantities hold exactly.)
    const c = await setup({ native: 8_000_000_000_000_000n }), w = bridge();
    const sim = await c.service.simulate(w, OWNER), run = await c.service.review(sim.id, sim.review.commitment, w);
    const record = await execute(c, run.id, w);
    const sent = (run.review.route.source as { deposit: { value: string } }).deposit.value;
    // The send carried the reviewed maximum; the endpoint kept the fee and refunded the rest in the same transaction (isolated from the owner's balance).
    expect(record.source!.messagingFee).toEqual({ quoted: FEE.toString(), sent, paid: FEE.toString() });
    // A native OFT grants no allowance: nothing is observed (never an allowance to Relay's Depository).
    expect(record.allowanceObservation).toBeUndefined();
    // A second run never takes over a source message another run already holds.
    const sim2 = await c.service.simulate(w, OWNER), run2 = await c.service.review(sim2.id, sim2.review.commitment, w);
    const begun = await c.service.begin(run2.id, OWNER, w);
    if (begun.ecosystem !== 'EVM') throw new Error('expected EVM');
    await c.service.handoff(run2.id);
    const { hash } = c.base.wallet.send(begun.transaction);
    const receipt = await (c.base.rpc('eth_getTransactionReceipt', [hash]) as Promise<{ logs: { topics: string[] }[] }>);
    const guid = receipt.logs.find(l => l.topics.length === 3 && l.topics[0]!.startsWith('0x85496b76'))!.topics[1]!;
    await c.storage.log.create(`layerzero-source-${guid.slice(2)}.xuni-source`, new TextEncoder().encode('xuni-another-run\n'));
    await c.service.report(run2.id, { kind: 'HASH', hash });
    expect(await c.service.observe(run2.id)).toMatchObject({ phase: 'RECONCILIATION_REQUIRED', verdict: 'DIVERGENT', error: 'UNIVERSAL_SOURCE_CLAIMED_BY_ANOTHER_RUN' });
  });

  it('finds a send whose hash the wallet never returned from its own OFTSent; a send under another nonce is identified and needs reconciliation', async () => {
    const c = await setup(), w = bridge();
    const sim = await c.service.simulate(w, OWNER), run = await c.service.review(sim.id, sim.review.commitment, w);
    const begun = await c.service.begin(run.id, OWNER, w);
    if (begun.ecosystem !== 'EVM') throw new Error('expected EVM');
    await c.service.handoff(run.id);
    const { hash } = c.base.wallet.send(begun.transaction);
    for (let i = 0; i < 3; i++) c.base.mine();
    // No hash was reported: the source OFT's OFTSent from the owner, for the reviewed destination and amount, names the exact reviewed send.
    expect(await c.service.observe(run.id)).toMatchObject({ verdict: 'PENDING', source: { transactionHash: hash, messageGuid: expect.stringMatching(/^0x[0-9a-f]{64}$/) } });

    const d = await setup();
    const sim2 = await d.service.simulate(w, OWNER), run2 = await d.service.review(sim2.id, sim2.review.commitment, w);
    const begun2 = await d.service.begin(run2.id, OWNER, w);
    if (begun2.ecosystem !== 'EVM') throw new Error('expected EVM');
    await d.service.handoff(run2.id);
    // The wallet spends the reviewed nonce on something else, then sends the exact reviewed bytes under the next nonce.
    d.base.wallet.send({ from: OWNER, to: BRS, data: '0x095ea7b3' + '0'.repeat(24) + RECIPIENT.slice(2) + '0'.repeat(64), value: '0' });
    const shifted = d.base.wallet.send(begun2.transaction).hash;
    for (let i = 0; i < 3; i++) d.base.mine();
    const divergent = await d.service.observe(run2.id);
    expect(divergent).toMatchObject({ phase: 'RECONCILIATION_REQUIRED', verdict: 'DIVERGENT' });
    expect(divergent.attempts.at(-1)).toMatchObject({ state: 'RECONCILIATION_REQUIRED', note: 'UNIVERSAL_NONCE_MISMATCH', transactionHash: shifted });
  });

  it('past the attention window the run needs attention and keeps verifying a late delivery; nothing is resubmitted', async () => {
    const c = await setup(), w = bridge();
    const sim = await c.service.simulate(w, OWNER), run = await c.service.review(sim.id, sim.review.commitment, w);
    await execute(c, run.id, w);
    for (let i = 0; i < 3; i++) c.base.mine();
    c.tick(3 * 60 * 60 * 1000);
    let record = await c.service.observe(run.id);
    expect(record).toMatchObject({ phase: 'RECOVERY_REQUIRED', verdict: 'PENDING', error: 'UNIVERSAL_DELIVERY_DELAYED' });
    expect(record.attempts).toHaveLength(1);
    await expect(c.service.begin(run.id, OWNER, w)).rejects.toThrow();
    proofs.delivery.mockResolvedValue(await deliveryAt(c, record));
    for (let i = 0; i < 3; i++) c.ethereum.mine();
    record = await c.service.observe(run.id);
    expect(record).toMatchObject({ phase: 'RECONCILED', verdict: 'RECONCILED' });
  });

  it('a messaging fee above the reviewed value between Review and the wallet prompt is a route change, never signed', async () => {
    const c = await setup(), w = bridge();
    const sim = await c.service.simulate(w, OWNER), run = await c.service.review(sim.id, sim.review.commitment, w);
    const value = BigInt((run.review.route.source as { deposit: { value: string } }).deposit.value);
    c.raiseFee(value + 1n);
    await expect(c.service.begin(run.id, OWNER, w)).rejects.toThrow('ROUTE_CHANGED');
    expect((await c.service.load(run.id)).routeChanges).toContain('FEES_OUT_OF_BOUNDS');
    // A fee that rose but still fits the reviewed value (the endpoint refunds the excess) is not a change.
    c.raiseFee(value);
    const sim2 = await c.service.simulate(w, OWNER), run2 = await c.service.review(sim2.id, sim2.review.commitment, w);
    c.raiseFee(BigInt((run2.review.route.source as { deposit: { value: string } }).deposit.value));
    expect((await c.service.begin(run2.id, OWNER, w)).attempt.step).toBe('DEPOSIT');
  });

  it('pins that change after authorization ask for a new Review; an owner who cannot pay the fee is told so', async () => {
    const c = await setup(), w = bridge();
    const sim = await c.service.simulate(w, OWNER), run = await c.service.review(sim.id, sim.review.commitment, w);
    proofs.admission.mockRejectedValue(new Error('UNIVERSAL_UNEXPECTED_CONTRACT'));
    await expect(c.service.begin(run.id, OWNER, w)).rejects.toThrow('UNIVERSAL_STATE_CHANGED_REVIEW_REQUIRED');
    proofs.admission.mockResolvedValue(IMPLEMENTATION_SHA256);
    const poor = await setup({ native: FEE / 2n });
    await expect(poor.service.simulate(w, OWNER)).rejects.toThrow('UNIVERSAL_INSUFFICIENT_GAS');
  });

  // BUILD-NORA-002 (owner decision 4): BEST ranks by total economic cost when a candidate pays a fee outside its quote (the messaging fee and source gas).
  const BEST = { providers: ['relay', 'layerzero'] as UniversalBridgeFields['providers'], selection: 'BEST_MINIMUM_OUTPUT' as const };
  it('BEST never ranks LayerZero by its minimum alone: a cheaper route with a lower minimum and no verified price to compare them selects nothing', async () => {
    const c = await setup({ relayFeeUnits: 0n });
    // Relay: 99.5 BRS guaranteed for 30,000 wei of gas; LayerZero: 100 BRS for ~0.0023 ETH plus gas. Neither dominates; BRS has no verified price.
    await expect(c.service.simulate(bridge(BEST), OWNER)).rejects.toThrow('UNIVERSAL_ROUTES_NOT_COMPARABLE');
    // A price for the native coin alone is not enough: both prices are required, never one assumed.
    const ethOnly = await setup({ relayFeeUnits: 0n, prices: async t => t.kind === 'NATIVE' ? 3_000n * 10n ** 8n : null });
    await expect(ethOnly.service.simulate(bridge(BEST), OWNER)).rejects.toThrow('UNIVERSAL_ROUTES_NOT_COMPARABLE');
    // A Relay quote without a source network fee estimate cannot be costed: not comparable either.
    const noGas = await setup({ relayFeeUnits: 0n, prices: async t => t.kind === 'NATIVE' ? 3_000n * 10n ** 8n : 17_500_000n });
    noGas.relayMock.setTamper(raw => { delete raw.originGas; });
    await expect(noGas.service.simulate(bridge(BEST), OWNER)).rejects.toThrow('UNIVERSAL_ROUTES_NOT_COMPARABLE');
  });

  it('BEST selects a dominant route without any price, and otherwise the best net value at verified prices', async () => {
    // Relay guarantees more BRS (rate 2) and costs less: it dominates and is selected; LayerZero stays a ranked fallback.
    const relayWins = await setup({ relayFeeUnits: 0n, relayRate: 2n * 10n ** 18n });
    const a = await relayWins.service.simulate(bridge(BEST), OWNER);
    expect(a.review.route.provider).toBe('relay');
    expect(a.review.selection.considered.find(x => x.provider === 'layerzero')!.outcome).toBe('AVAILABLE');
    // Relay's source gas costs more than LayerZero's fee and gas, for a lower minimum: LayerZero dominates and is selected.
    const lzWins = await setup({ relayFeeUnits: 0n });
    lzWins.relayMock.setTamper(raw => { raw.originGas.amount = (10n ** 17n).toString(); raw.originGas.minimumAmount = raw.originGas.amount; });
    expect((await lzWins.service.simulate(bridge(BEST), OWNER)).review.route.provider).toBe('layerzero');
    // Neither dominates: verified prices decide. ETH at $3,000 makes LayerZero's ~0.0023 ETH fee outweigh 0.5 BRS ($0.0875) — Relay is selected.
    const dear = await setup({ relayFeeUnits: 0n, prices: async t => t.kind === 'NATIVE' ? 3_000n * 10n ** 8n : 17_500_000n });
    expect((await dear.service.simulate(bridge(BEST), OWNER)).review.route.provider).toBe('relay');
    // At $1 per ETH the fee is worth less than the 0.5 BRS Relay keeps: LayerZero is selected.
    const cheap = await setup({ relayFeeUnits: 0n, prices: async t => t.kind === 'NATIVE' ? 10n ** 8n : 17_500_000n });
    expect((await cheap.service.simulate(bridge(BEST), OWNER)).review.route.provider).toBe('layerzero');
    // PREFERENCE_ORDER keeps the owner's order, whatever the cost.
    const ordered = await setup({ relayFeeUnits: 0n });
    expect((await ordered.service.simulate(bridge({ providers: ['layerzero', 'relay'], selection: 'PREFERENCE_ORDER' }), OWNER)).review.route.provider).toBe('layerzero');
    const c = await setup({ relayFeeUnits: 0n });
    // A pair LayerZero does not carry states it as not executable and never reads the chain for it.
    c.base.setToken(USDC.base, OWNER, 1_000_000_000n);
    const other = await c.service.simulate(bridge({ ...BEST, inputAsset: { kind: 'TOKEN', address: USDC.base, decimals: 6 },
      outputAsset: { kind: 'TOKEN', address: USDC.ethereum, decimals: 6 } }), OWNER).catch((cause: Error) => cause);
    expect(other).not.toBeInstanceOf(Error);
    expect((other as UniversalRecord).review.selection.considered).toEqual(expect.arrayContaining([expect.objectContaining({ provider: 'layerzero',
      outcome: 'NOT_EXECUTABLE', code: 'LAYERZERO_ASSET_NOT_REGISTERED' })]));
  });
});
