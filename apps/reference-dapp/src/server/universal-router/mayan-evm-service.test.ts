// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-MULTICHAIN-COVERAGE-001 (P01/P02): Mayan's direct FAST_MCTP from an EVM source inside the universal router service — BEST selection
 * among executable routes, the Forwarder approval and deposit the owner signs (FloFi's construction, simulated and proven from logs), settlement
 * only on the proven redemption, duplicate-settlement protection, and Relay's EVM routes unchanged. The Forwarder double in the harness logs what
 * the mainnet contracts log; the pins and the Circle/destination proofs (mainnet reads) are proven in mayan-evm.test.ts and given here.
 * MOCKED loopback state only: nothing is signed by a real owner and nothing reaches a public network.
 */
import { readFileSync } from 'node:fs';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createFileExecutionStorage } from '@defi-workflow-engine/reference-executor';
import { createUniversalBridgeNode, UNIVERSAL_NETWORKS, type SemanticWorkflow, type UniversalBridgeFields } from '@defi-workflow-engine/workflow-contracts';
import { MAYAN_SOURCE_USDC } from './mayan-cctp.ts';
import { createRelayProvider } from './relay-provider.ts';
import { createMayanProvider } from './mayan-provider.ts';
import type * as MayanEvm from './mayan-evm.ts';
import { createUniversalRouterService, type EvmReviewSource, type UniversalRecord } from './service.ts';
import { createEvmMockChain, createRelayMock, createSolanaMock, mockedUniversalDeployment, type EvmMock } from './universal.test-harness.ts';

const proofs = vi.hoisted(() => ({ admission: vi.fn<() => Promise<string>>(), delivery: vi.fn<(claim: (nonce: string, hash: string) => Promise<boolean>) => unknown>() }));
vi.mock('./mayan-evm.ts', async importOriginal => {
  const real = await importOriginal<typeof MayanEvm>();
  return { ...real, assertMayanEvmAdmission: async () => proofs.admission(),
    findMayanEvmDelivery: async (_deps: unknown, _route: unknown, _hash: string, _hint: unknown, claim: (nonce: string, hash: string) => Promise<boolean>) => proofs.delivery(claim) };
});

const T0 = Date.parse('2026-12-15T12:00:00.000Z');
const USDC = { base: '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913', 'arbitrum-one': '0xaf88d065e77c8cc2239327c5edb3a432268e5831', ethereum: '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48' };
const OWNER = '0x1111111111111111111111111111111111111111', RECIPIENT = '0x2222222222222222222222222222222222222222';
const FORWARDER = '0x337685fdab40d39bd02028545a4ffa7d287cc3e2';
const quote = (name: string) => JSON.parse(readFileSync(new URL(`../testdata/universal/mayan-quote-${name}-direct.json`, import.meta.url), 'utf8')).response;
const QUOTES: Record<string, unknown> = { 'base-arbitrum': quote('base-arbitrum'), 'arbitrum-ethereum': quote('arbitrum-ethereum') };

function bridge(source: 'base' | 'arbitrum-one', destination: 'arbitrum-one' | 'ethereum', fields: Partial<UniversalBridgeFields> = {}): SemanticWorkflow {
  const node = createUniversalBridgeNode('node-bridge', { sourceChain: UNIVERSAL_NETWORKS[source].chain, destinationChain: UNIVERSAL_NETWORKS[destination].chain,
    inputAsset: { kind: 'TOKEN', address: USDC[source], decimals: 6 }, outputAsset: { kind: 'TOKEN', address: USDC[destination], decimals: 6 }, amount: '20000000',
    recipient: RECIPIENT, slippageBps: 100, providers: ['relay', 'mayan'], selection: 'BEST_MINIMUM_OUTPUT', ...fields });
  return { schemaVersion: '1.0.0', workflowId: 'wf-mayan-evm', revision: 1, nodes: [node], resourceEdges: [] } as SemanticWorkflow;
}

async function setup(options: { relayFeeUnits?: bigint; mayan?: (url: string) => unknown } = {}) {
  let clock = T0;
  const D = mockedUniversalDeployment();
  const evm: Record<string, EvmMock> = Object.fromEntries(Object.keys(D.evm).map(chain => [chain, createEvmMockChain(D.evm[chain]!, { now: () => clock,
    tokens: Object.fromEntries(Object.entries(USDC).filter(([k]) => UNIVERSAL_NETWORKS[k as keyof typeof USDC].chain === chain).map(([, a]) => [a, 6])) })]));
  const solana = createSolanaMock(D.solana, { mints: { [MAYAN_SOURCE_USDC]: 6 } });
  const relayMock = createRelayMock({ now: () => clock, decimals: () => 6, symbol: () => 'USDC', ...options.relayFeeUnits !== undefined ? { feeUnits: options.relayFeeUnits } : {} });
  const mayanCalls: string[] = [];
  const mayanHttp = { get: async (url: string) => {
    mayanCalls.push(url);
    if (options.mayan) return options.mayan(url);
    if (url.includes('/swap/trx/')) return { clientStatus: 'COMPLETED', redeemTxHash: '0x' + 'ab'.repeat(32) };
    const p = new URL(url).searchParams;
    return structuredClone(QUOTES[`${p.get('fromChain')}-${p.get('toChain')}`] ?? { quotes: [] });
  }, post: async () => { throw new Error('UNEXPECTED_POST'); } };
  let entropy = 0;
  const dir = await mkdtemp(join(tmpdir(), 'flofi-mayan-evm-'));
  const service = createUniversalRouterService({ storage: createFileExecutionStorage(dir, 'UNIVERSAL_BUSY'), evmRpcs: Object.fromEntries(Object.entries(evm).map(([c, m]) => [c, m.rpc])),
    solanaRpc: solana.rpc, providers: { relay: createRelayProvider({ http: relayMock.http }),
      mayan: createMayanProvider({ http: mayanHttp, entropy: () => new Uint8Array(32).fill(++entropy) }) },
    provenance: 'MOCKED', executionEnabled: true, now: () => new Date(clock), mockedDeployment: D });
  for (const [chain, m] of Object.entries(evm)) {
    m.setNative(OWNER, 10n ** 18n);
    for (const [key, address] of Object.entries(USDC)) if (UNIVERSAL_NETWORKS[key as keyof typeof USDC].chain === chain) m.setToken(address, OWNER, 1_000_000_000n);
  }
  return { service, evm, mayanCalls, relayMock, chain: (key: keyof typeof USDC) => evm[UNIVERSAL_NETWORKS[key].chain]!, tick: (ms: number) => { clock += ms; } };
}
type Ctx = Awaited<ReturnType<typeof setup>>;
/** The owner's Execute clicks: approval (when needed) then the deposit, each sent by the owner's own wallet and reported. */
async function execute(c: Ctx, chain: EvmMock, id: string, w: SemanticWorkflow): Promise<UniversalRecord> {
  for (let i = 0; i < 2; i++) {
    const begun = await c.service.begin(id, OWNER, w);
    if (begun.ecosystem !== 'EVM') throw new Error('expected EVM');
    await c.service.handoff(id);
    const { hash } = chain.wallet.send(begun.transaction);
    await c.service.report(id, { kind: 'HASH', hash });
    const record = await c.service.observe(id);
    if (begun.attempt.step === 'DEPOSIT') return record;
  }
  throw new Error('no deposit');
}

beforeEach(() => {
  proofs.admission.mockReset().mockResolvedValue('fd1e4d3166b3aeabd0a40a4d6bf47f94a7a9300d94ca6efb74b1790a76418597');
  proofs.delivery.mockReset().mockResolvedValue({ waiting: 'UNIVERSAL_ATTESTATION_PENDING' });
});

describe('BUILD-FLOFI-MULTICHAIN-COVERAGE-001: Mayan EVM-source FAST_MCTP in the universal router', () => {
  it.each([['base', 'arbitrum-one'], ['arbitrum-one', 'ethereum']] as const)('%s → %s: BEST compares guaranteed minimums of the same output; no provider preference',
    async (source, destination) => {
      const won = await setup();
      const run = await won.service.simulate(bridge(source, destination), OWNER);
      const considered = run.review.selection.considered;
      expect(considered.map(x => x.provider)).toEqual(['relay', 'mayan']);
      const best = [...considered].sort((a, b) => BigInt(b.minimumOutput ?? '0') > BigInt(a.minimumOutput ?? '0') ? 1 : -1)[0]!;
      expect(run.review.route.provider).toBe(best.provider);
      // Explicit Mayan: the Forwarder is the reviewed spender and the deposit target; the deposit was simulated and its effects proven.
      const mayan = await won.service.simulate(bridge(source, destination, { providers: ['mayan'], selection: 'PREFERENCE_ORDER' }), OWNER);
      const src = mayan.review.source as EvmReviewSource;
      expect(mayan.review.route).toMatchObject({ provider: 'mayan', order: { kind: 'MAYAN_FAST_MCTP_EVM_V1', solver: '0xc1062b7c5dc8e4b1df9f200fe360cdc0ed6e7741', refunds: [] },
        source: { ecosystem: 'EVM', approval: { spender: FORWARDER, amount: '20000000' }, deposit: { to: FORWARDER, value: '0' } } });
      expect(src.approvals).toEqual([expect.objectContaining({ spender: FORWARDER, required: true })]);
      expect(src.calls.map(x => [x.purpose, x.to])).toEqual([['APPROVAL', USDC[source]], ['BRIDGE_DEPOSIT', FORWARDER]]);
      expect(src.simulation.ownerDebit).toBe('20000000');
      expect(src.depositoryCodeSha256).toBe('fd1e4d3166b3aeabd0a40a4d6bf47f94a7a9300d94ca6efb74b1790a76418597');
      expect(won.mayanCalls.some(u => u.includes('fromChain=' + (source === 'base' ? 'base' : 'arbitrum')))).toBe(true);
    });

  it.each(['base', 'arbitrum-one', 'ethereum'] as const)('%s → Solana persists and reloads a finalized Mayan slot proof', async source => {
    const recipient = 'D8cJRpXaCWVK8c3doDq7Ymoz2XE4WyhFhbgNytWwqptA';
    const signature = '3'.repeat(88);
    const q = quote('base-arbitrum').quotes[0];
    const c = await setup({ mayan: url => url.includes('/swap/trx/') ? { clientStatus: 'COMPLETED', redeemTxHash: signature } : {
      quotes: [{ ...q, fromChain: UNIVERSAL_NETWORKS[source].providers.mayan, toChain: 'solana', fastMctpInputContract: USDC[source],
        fromToken: { ...q.fromToken, contract: USDC[source] }, toToken: { ...q.toToken, contract: MAYAN_SOURCE_USDC } }] } });
    const w = bridge('base', 'arbitrum-one', { sourceChain: UNIVERSAL_NETWORKS[source].chain, destinationChain: UNIVERSAL_NETWORKS.solana.chain,
      inputAsset: { kind: 'TOKEN', address: USDC[source], decimals: 6 }, outputAsset: { kind: 'TOKEN', address: MAYAN_SOURCE_USDC, decimals: 6 },
      recipient, providers: ['mayan'] });
    const sim = await c.service.simulate(w, OWNER), run = await c.service.review(sim.id, sim.review.commitment, w);
    await execute(c, c.chain(source), run.id, w);
    for (let i = 0; i < 3; i++) c.chain(source).mine();
    proofs.delivery.mockResolvedValue({ nonce: '0x' + 'ab'.repeat(32), delivery: { chainId: UNIVERSAL_NETWORKS.solana.chain, transactionHash: signature,
      position: { kind: 'SLOT', height: 123 }, blockHash: null, timestamp: Math.floor(T0 / 1000), recipient, token: MAYAN_SOURCE_USDC,
      amount: run.review.route.minimumOutput, orderBound: true, orderProof: 'MAYAN_CCTP_V2_V1', discoveredBy: 'PROVIDER_HINT', contentHash: '0x' + '12'.repeat(32), final: true } });
    await c.service.observe(run.id);
    expect(await c.service.load(run.id)).toMatchObject({ phase: 'RECONCILED', received: run.review.route.minimumOutput, destination: { position: { kind: 'SLOT' } } });
  });

  it('the owner approves the Forwarder and deposits exactly the reviewed bytes once; settlement needs the proven redemption, never Mayan\'s status', async () => {
    const c = await setup(), w = bridge('base', 'arbitrum-one', { providers: ['mayan'], selection: 'PREFERENCE_ORDER' });
    const sim = await c.service.simulate(w, OWNER), run = await c.service.review(sim.id, sim.review.commitment, w);
    let record = await execute(c, c.chain('base'), run.id, w);
    expect(record.attempts.map(a => [a.step, a.state])).toEqual([['APPROVAL', 'CONFIRMED'], ['DEPOSIT', 'CONFIRMED']]);
    expect(record).toMatchObject({ phase: 'SOURCE_CONFIRMED', source: { ownerDebit: '20000000', orderId: run.review.route.order.orderId } });
    for (let i = 0; i < 3; i++) c.chain('base').mine();
    record = await c.service.observe(run.id);
    expect(record).toMatchObject({ phase: 'IN_FLIGHT', destination: null, error: 'UNIVERSAL_ATTESTATION_PENDING', lastHint: { source: 'mayan.status', status: 'FILLED' } });
    expect(c.mayanCalls.at(-1)).toContain('/swap/trx/' + record.source!.transactionHash);
    const arb = c.chain('arbitrum-one'), block = await (arb.rpc('eth_getBlockByNumber', ['latest', false]) as Promise<{ number: string; hash: string }>);
    const proof = { nonce: '0x' + '0'.repeat(63) + '5', delivery: { chainId: UNIVERSAL_NETWORKS['arbitrum-one'].chain, transactionHash: '0x' + 'ab'.repeat(32),
      position: { kind: 'BLOCK' as const, height: Number(block.number) }, blockHash: block.hash, timestamp: Math.floor(T0 / 1000), recipient: RECIPIENT, token: USDC['arbitrum-one'],
      amount: run.review.route.minimumOutput, orderBound: true, orderProof: 'MAYAN_CCTP_V2_V1' as const, discoveredBy: 'PROVIDER_HINT' as const, contentHash: '0x' + '12'.repeat(32), final: true } };
    proofs.delivery.mockImplementation(async claim => (await claim(proof.nonce, proof.delivery.transactionHash)) ? proof : { divergent: 'UNIVERSAL_DELIVERY_CLAIMED_BY_ANOTHER_RUN' });
    record = await c.service.observe(run.id);
    expect(record).toMatchObject({ phase: 'RECONCILED', verdict: 'RECONCILED', received: run.review.route.minimumOutput, destination: { orderProof: 'MAYAN_CCTP_V2_V1' } });
    expect(record.evidence!.bundle.reconciliation.limitations).toContain('MAYAN_CIRCLE_SOURCE_ASSOCIATION_TRUSTED');
    // The same message and redemption never settle a second run.
    const sim2 = await c.service.simulate(w, OWNER), run2 = await c.service.review(sim2.id, sim2.review.commitment, w);
    await execute(c, c.chain('base'), run2.id, w);
    for (let i = 0; i < 3; i++) c.chain('base').mine();
    await c.service.observe(run2.id);
    expect(await c.service.observe(run2.id)).toMatchObject({ phase: 'RECONCILIATION_REQUIRED', verdict: 'DIVERGENT', error: 'UNIVERSAL_DELIVERY_CLAIMED_BY_ANOTHER_RUN' });
  });

  it('before authorization only: a Mayan route refused for its own deployments gives way to Relay; after authorization nothing is substituted', async () => {
    const c = await setup({ relayFeeUnits: 200_000n });
    proofs.admission.mockRejectedValue(new Error('UNIVERSAL_UNEXPECTED_CONTRACT'));
    // BEST with Mayan ranked first: its Review fails for its own deployments, so Relay's executable route is reviewed and the refusal is stated.
    const ranked = await c.service.simulate(bridge('base', 'arbitrum-one'), OWNER);
    expect(ranked.review.route.provider).toBe('relay');
    expect(ranked.review.selection.considered.map(x => [x.provider, x.outcome, x.code])).toEqual([['relay', 'SELECTED', null], ['mayan', 'REFUSED', 'UNIVERSAL_UNEXPECTED_CONTRACT']]);
    // Mayan alone: nothing to fall back to.
    await expect(c.service.simulate(bridge('base', 'arbitrum-one', { providers: ['mayan'] }), OWNER)).rejects.toThrow('UNIVERSAL_UNEXPECTED_CONTRACT');
    proofs.admission.mockResolvedValue('fd1e4d3166b3aeabd0a40a4d6bf47f94a7a9300d94ca6efb74b1790a76418597');
    const w = bridge('base', 'arbitrum-one', { providers: ['mayan'], selection: 'PREFERENCE_ORDER' });
    const sim = await c.service.simulate(w, OWNER), run = await c.service.review(sim.id, sim.review.commitment, w);
    // A pin that changes after the owner's authorization asks for a new Review: no other provider, no other transaction.
    proofs.admission.mockRejectedValue(new Error('UNIVERSAL_UNEXPECTED_CONTRACT'));
    await expect(c.service.begin(run.id, OWNER, w)).rejects.toThrow('UNIVERSAL_STATE_CHANGED_REVIEW_REQUIRED');
    expect((await c.service.load(run.id)).review.route.provider).toBe('mayan');
  });

  it('a higher redeem fee or Circle fee cap between Review and the wallet prompt is a route change, never signed', async () => {
    let raised: 'redeem' | 'circle' | null = null;
    const c = await setup({ mayan: url => {
      if (url.includes('/swap/trx/')) return {};
      const base = (QUOTES['base-arbitrum'] as { quotes: Record<string, unknown>[] }).quotes[0]!;
      return { quotes: [{ ...base, ...raised === 'redeem' ? { redeemRelayerFee64: '34119', expectedAmountOutBaseUnits: '19957036' } : {},
        ...raised === 'circle' ? { circleMaxFee64: '3861' } : {} }] };
    } });
    for (const kind of ['redeem', 'circle'] as const) {
      raised = null;
      const w = bridge('base', 'arbitrum-one', { providers: ['mayan'], selection: 'PREFERENCE_ORDER' });
      const sim = await c.service.simulate(w, OWNER), run = await c.service.review(sim.id, sim.review.commitment, w);
      raised = kind;
      await expect(c.service.begin(run.id, OWNER, w)).rejects.toThrow('ROUTE_CHANGED');
      expect((await c.service.load(run.id)).routeChanges.length).toBeGreaterThan(0);
    }
  });

  it('Relay\'s EVM route is unchanged: its Depository is the spender and its own events prove the deposit', async () => {
    const c = await setup({ relayFeeUnits: 0n }), w = bridge('base', 'arbitrum-one', { providers: ['relay'], selection: 'PREFERENCE_ORDER' });
    const run = await c.service.simulate(w, OWNER);
    const src = run.review.source as EvmReviewSource;
    expect(run.review.route.provider).toBe('relay');
    expect(src.approvals[0]!.spender).not.toBe(FORWARDER);
    expect(c.mayanCalls).toEqual([]);
  });
});
