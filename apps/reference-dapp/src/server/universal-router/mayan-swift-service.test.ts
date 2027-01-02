// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-MULTICHAIN-AUTOMATION-001 (P02): a Mayan Swift V2 order inside the universal router service — automatic selection against
 * FAST_MCTP from the same recorded quote, the owner's single signature over the reviewed bytes, observation, settlement on the order's proven
 * fulfilment (and a second run refused on the same order), and a refund on Solana to the owner. The wallet bytes are FloFi's real Swift message
 * (`mayanSwiftInitInstruction` of the route's own order); the proofs that need mainnet state (deployments, simulation, the finalized debit, the
 * destination fulfilment, the Solana refund) are the functions tested against recorded mainnet evidence in mayan-swift.test.ts, replaced here
 * by their verdicts. MOCKED loopback state only: no real owner signs and nothing reaches a public network.
 */
import { generateKeyPairSync, sign } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createFileExecutionStorage } from '@defi-workflow-engine/reference-executor';
import { base58Encode, compileMessageV0, decompileMessageV0, fromBase64, parseMessageV0, parseTransaction, serializeMessageV0, serializeSignedTransaction, setComputeUnitLimit, setComputeUnitPrice, solanaMessageHash, toBase64,
  unsignedTransactionBytes } from '@defi-workflow-engine/reference-compiler';
import { createUniversalBridgeNode, UNIVERSAL_NETWORKS, type SemanticWorkflow, type UniversalBridgeFields, type UniversalRoute } from '@defi-workflow-engine/workflow-contracts';
import { createRelayProvider } from './relay-provider.ts';
import { createMayanProvider } from './mayan-provider.ts';
import type * as MayanSwift from './mayan-swift.ts';
import type * as MayanExecution from './mayan-execution.ts';
import { createUniversalRouterService, validateUniversalLog, type SolanaReviewSource, type UniversalRecord } from './service.ts';
import { creditedAmounts } from '../../workflow-runs/received-amounts.ts';
import { createEvmMockChain, createRelayMock, createSolanaMock, mockedUniversalDeployment } from './universal.test-harness.ts';

const proofs = vi.hoisted(() => ({
  height: 0,
  admission: vi.fn<() => Promise<void>>(),
  landed: vi.fn<(signature: string) => unknown>(),
  delivery: vi.fn<(orderHash: string, claim: (nonce: string, hash: string) => Promise<boolean>) => unknown>(),
}));
vi.mock('./mayan-swift.ts', async importOriginal => {
  const real = await importOriginal<typeof MayanSwift>();
  return { ...real,
    assertMayanSwiftAdmission: async () => proofs.admission(),
    /** FloFi's exact Swift message for the route's own order (simulation is a mainnet read; its verdict is given). */
    buildMayanSwiftSource: async (_solana: unknown, route: UniversalRoute) => {
      const o = real.mayanSwiftRouteOrder(route), units = 200_000, price = '50000', { fee, maximumFee } = real.mayanSwiftNetworkFee(units, price, 1_997_500_000n), blockhash = base58Encode(Buffer.alloc(32, 7));
      const message = serializeMessageV0(compileMessageV0(o.owner, [setComputeUnitLimit(units), ...setComputeUnitPrice(price), real.mayanSwiftInitInstruction(o)], blockhash, {}));
      const source: SolanaReviewSource = { ecosystem: 'SOLANA', slot: 300_000_000, balance: '500000000', lamports: '2000000000', program: { ...real.MAYAN_SWIFT_PROGRAM_PIN },
        message: toBase64(message), messageHash: solanaMessageHash(message), unsignedTransaction: toBase64(unsignedTransactionBytes(message)), blockhash,
        lastValidBlockHeight: proofs.height + 150, computeUnitLimit: units, computeUnitPrice: price, estimatedFeeLamports: fee.toString(), maximumFeeLamports: maximumFee.toString(), vaultTokenCreationLamports: '2500000',
        simulation: { provenance: 'TRANSACTION_SIMULATION', method: 'simulateTransaction', slot: 300_000_000, unitsConsumed: 90_000, orderId: route.order.orderId,
          ownerDebit: route.inputAmount, notSimulated: ['DESTINATION_DELIVERY', 'SOLVER_BEHAVIOUR', 'REFUND'] },
        mayanSwift: { orderHash: o.orderHash, state: o.state, stateAccount: o.stateAccount, lookupTables: {} } };
      return { source, networkFee: (maximumFee + 2_500_000n).toString() };
    },
    mayanSwiftSourceLanded: async (_solana: unknown, _route: unknown, signature: string) => proofs.landed(signature),
    findMayanSwiftDelivery: async (_deps: unknown, route: UniversalRoute, _hint: unknown, claim: (nonce: string, hash: string) => Promise<boolean>) =>
      proofs.delivery(route.order.orderId, claim) };
});
// FAST_MCTP from the same response stays available, but its deployments are not admitted here: Swift is the route under test.
vi.mock('./mayan-execution.ts', async importOriginal => ({ ...await importOriginal<typeof MayanExecution>(),
  assertMayanAdmission: async () => { throw new Error('UNIVERSAL_UNEXPECTED_CONTRACT'); } }));

const RECORDED = JSON.parse(readFileSync(new URL('../testdata/universal/mayan-swift-2026-12-15.json', import.meta.url), 'utf8'));
const QUOTES = RECORDED.quote as { quotes: Record<string, unknown>[] };
const DEADLINE = Number(QUOTES.quotes.find(q => q.type === 'SWIFT')!.deadline64);
const T0 = (DEADLINE - 600) * 1000;
const SOL_USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', BASE_USDC = '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913';
const RECIPIENT = '0x2222222222222222222222222222222222222222', FULFIL = '0x' + 'cd'.repeat(32);

function bridge(fields: Partial<UniversalBridgeFields> = {}): SemanticWorkflow {
  const node = createUniversalBridgeNode('node-bridge', { sourceChain: UNIVERSAL_NETWORKS.solana.chain, destinationChain: UNIVERSAL_NETWORKS.base.chain,
    inputAsset: { kind: 'TOKEN', address: SOL_USDC, decimals: 6 }, outputAsset: { kind: 'TOKEN', address: BASE_USDC, decimals: 6 }, amount: '100000000', recipient: RECIPIENT,
    slippageBps: 100, providers: ['mayan'], selection: 'BEST_MINIMUM_OUTPUT', ...fields });
  return { schemaVersion: '1.0.0', workflowId: 'wf-mayan-swift', revision: 1, nodes: [node], resourceEdges: [] } as SemanticWorkflow;
}
function owner() {
  const pair = generateKeyPairSync('ed25519');
  const publicKey = base58Encode(Buffer.from(pair.publicKey.export({ format: 'jwk' }).x!, 'base64url'));
  /** `change`: what the wallet did to the message before it signed it. */
  return { publicKey, sign(unsigned: string, change: (message: Uint8Array) => Uint8Array = same => same): string {
    const { signatures, message: reviewed } = parseTransaction(fromBase64(unsigned)), message = change(reviewed);
    return toBase64(serializeSignedTransaction([new Uint8Array(sign(null, message, pair.privateKey)), ...signatures.slice(1)], message));
  } };
}
async function setup(status: Record<string, unknown> = { clientStatus: 'COMPLETED', fulfillTxHash: FULFIL }) {
  const clock = T0, D = mockedUniversalDeployment();
  const evm = Object.fromEntries(Object.keys(D.evm).map(chain => [chain, createEvmMockChain(D.evm[chain]!, { now: () => clock,
    tokens: chain === UNIVERSAL_NETWORKS.base.chain ? { [BASE_USDC]: 6 } : {} })]));
  const solana = createSolanaMock(D.solana, { mints: { [SOL_USDC]: 6 } });
  /** What the Solana node answers otherwise than the chain (an Error is thrown; undefined: the chain's own answer). */
  const node: { answer?: (method: string, params: readonly unknown[]) => unknown } = {};
  const solanaRpc: typeof solana.rpc = async (method, params) => { const said = node.answer?.(method, params); if (said instanceof Error) throw said; return said === undefined ? solana.rpc(method, params) : said; };
  proofs.height = solana.state.height;
  const relayMock = createRelayMock({ now: () => clock, decimals: () => 6, symbol: () => 'USDC' });
  const mayanCalls: string[] = [];
  let entropy = 0;
  const mayanHttp = { get: async (url: string) => { mayanCalls.push(url); return url.includes('/swap/trx/') ? structuredClone(status) : structuredClone(QUOTES); },
    post: async () => { throw new Error('UNEXPECTED_POST'); } };
  const dir = await mkdtemp(join(tmpdir(), 'flofi-mayan-swift-'));
  const service = createUniversalRouterService({ storage: createFileExecutionStorage(dir, 'UNIVERSAL_BUSY'), evmRpcs: Object.fromEntries(Object.entries(evm).map(([c, m]) => [c, m.rpc])),
    solanaRpc, providers: { relay: createRelayProvider({ http: relayMock.http }),
      mayan: createMayanProvider({ http: mayanHttp, swiftEntropy: () => Uint8Array.from({ length: 16 }, () => ++entropy % 256) }) },
    provenance: 'MOCKED', executionEnabled: true, now: () => new Date(clock), mockedDeployment: D });
  const wallet = owner();
  solana.setLamports(wallet.publicKey, 2_000_000_000n);
  solana.setToken(wallet.publicKey, SOL_USDC, 500_000_000n);
  return { service, node, solana, wallet, mayanCalls, dir, evm };
}
type Ctx = Awaited<ReturnType<typeof setup>>;
async function authorized(c: Ctx) {
  const run = await c.service.simulate(bridge(), c.wallet.publicKey);
  return c.service.review(run.id, run.review.commitment, bridge());
}
async function submitted(c: Ctx, run: UniversalRecord) {
  const begun = await c.service.begin(run.id, c.wallet.publicKey, bridge());
  if (begun.ecosystem !== 'SOLANA') throw new Error('expected Solana');
  const record = await c.service.submit(run.id, c.wallet.sign(begun.unsignedTransaction));
  const signature = record.attempts.at(-1)!.transactionHash!;
  c.solana.state.transactions.set(signature, { slot: c.solana.state.slot, meta: { err: null } });
  return { record, signature, begun };
}
/** A proven fulfilment in the (mocked) Base chain's own current block: the service re-reads that block before it records the delivery. */
const delivery = (orderHash: string, block: { number: string; hash: string }) => ({ nonce: orderHash, delivery: { chainId: UNIVERSAL_NETWORKS.base.chain, transactionHash: FULFIL,
  position: { kind: 'BLOCK' as const, height: Number(block.number) }, blockHash: block.hash, timestamp: Math.floor(T0 / 1000), recipient: RECIPIENT, token: BASE_USDC, amount: '99950000', orderBound: true,
  orderProof: 'MAYAN_SWIFT_V2_V1' as const, discoveredBy: 'PROVIDER_HINT' as const, contentHash: '0x' + '12'.repeat(32), final: true } });

beforeEach(() => {
  proofs.admission.mockReset().mockResolvedValue(undefined);
  proofs.landed.mockReset().mockImplementation(() => ({ status: 'FINALIZED', slot: 300_000_010, timestamp: Math.floor(T0 / 1000), ownerDebit: 100_000_000n, fee: 5_000n,
    contentHash: '0x' + '34'.repeat(32) }));
  proofs.delivery.mockReset().mockResolvedValue({ waiting: 'UNIVERSAL_DESTINATION_PENDING' });
});

describe('BUILD-FLOFI-MULTICHAIN-AUTOMATION-001: a Mayan Swift order through the universal router', () => {
  it('is selected automatically, signed once by the owner over the reviewed bytes, and settles only on the proven fulfilment of its own order', async () => {
    const c = await setup();
    const run = await authorized(c);
    // BEST: the Swift order's on-chain minimum beats FAST_MCTP's provable floor from the same response; the owner never chose a mode.
    expect(run.review.route).toMatchObject({ provider: 'mayan', protocol: 'mayan-swift', minimumOutput: '99945757', order: { kind: 'MAYAN_SWIFT_V2' } });
    expect(run.review.authorizations.sourceSignatures).toBe(1);
    const { record, signature, begun } = await submitted(c, run);
    if (begun.ecosystem !== 'SOLANA') throw new Error('expected Solana');
    expect(begun.unsignedTransaction).toBe((run.review.source as SolanaReviewSource).unsignedTransaction);
    expect(parseTransaction(fromBase64(begun.unsignedTransaction)).signatures).toHaveLength(1);
    expect(record.phase).toBe('SOURCE_SUBMITTED');
    expect(c.solana.state.sent.has(signature)).toBe(true);
    // Finalized with the exact debit; Mayan says COMPLETED but nothing is proven yet: pending, never a delivery from a status.
    let observed = await c.service.observe(run.id);
    expect(observed).toMatchObject({ phase: 'IN_FLIGHT', source: { transactionHash: signature, ownerDebit: '100000000', final: true }, destination: null,
      error: 'UNIVERSAL_DESTINATION_PENDING', lastHint: { source: 'mayan.status', status: 'FILLED', destinationTxHashes: [FULFIL] } });
    const block = await c.evm[UNIVERSAL_NETWORKS.base.chain]!.rpc('eth_getBlockByNumber', ['latest', false]) as { number: string; hash: string };
    proofs.delivery.mockImplementation(async (orderHash, claim) => (await claim(orderHash, FULFIL)) ? delivery(orderHash, block) : { divergent: 'UNIVERSAL_DELIVERY_CLAIMED_BY_ANOTHER_RUN' });
    observed = await c.service.observe(run.id);
    expect(observed).toMatchObject({ phase: 'RECONCILED', verdict: 'RECONCILED', received: '99950000', destination: { orderProof: 'MAYAN_SWIFT_V2_V1', final: true } });
    expect(observed.evidence!.bundle.reconciliation.limitations).toContain('MAYAN_SWIFT_ORDER_HASH_FULFILLED_BY_PINNED_CONTRACT');
    expect(observed.evidence!.route).toMatchObject({ provider: 'mayan', protocol: 'mayan-swift', orderId: run.review.route.order.orderId });
    expect(() => validateUniversalLog(readFileSync(join(c.dir, `${run.id}.jsonl`)))).not.toThrow();
    // Another run can never settle on the same fulfilment.
    const other = await authorized(c);
    await submitted(c, other);
    await c.service.observe(other.id);
    expect(await c.service.observe(other.id)).toMatchObject({ phase: 'RECONCILIATION_REQUIRED', verdict: 'DIVERGENT', error: 'UNIVERSAL_DELIVERY_CLAIMED_BY_ANOTHER_RUN' });
  });

  it('BUILD-FLOFI-WORKFLOW-FAST-CONTINUATION-001: a fulfilment that is not final yet is a credit and no delivery of the run; when its block is gone the credit is lost, whatever fulfils the order next', async () => {
    const c = await setup(), run = await authorized(c), base = c.evm[UNIVERSAL_NETWORKS.base.chain]!;
    await submitted(c, run);
    await c.service.observe(run.id);
    base.mine(); base.setToken(BASE_USDC, RECIPIENT, 99_950_000n);
    const block = await base.rpc('eth_getBlockByNumber', ['latest', false]) as { number: string; hash: string };
    base.mine();
    // Mayan's verifier finds nothing at the safe block; with the newest block it proves the order there.
    const early = (hash: string, amount: string) => proofs.delivery.mockResolvedValueOnce({ waiting: 'UNIVERSAL_AWAITING_FINALITY' }).mockImplementationOnce(async orderHash => {
      const found = delivery(orderHash, block); return { ...found, delivery: { ...found.delivery, transactionHash: hash, amount } }; });
    early(FULFIL, '99950000');
    const seen = await c.service.observe(run.id);
    expect(seen).toMatchObject({ phase: 'IN_FLIGHT', verdict: 'PENDING', destination: null, received: null, evidence: null, error: 'UNIVERSAL_AWAITING_FINALITY', credit: { level: 'CONFIRMED', others: '0', delivery: { transactionHash: FULFIL, final: false } } });
    expect(creditedAmounts(seen)).toMatchObject({ received: [{ amount: '99950000' }], credit: { level: 'CONFIRMED' } });
    proofs.delivery.mockReset();
    base.state.hashes.set(Number(block.number), '0x' + 'e'.repeat(64));
    early('0x' + 'ab'.repeat(32), '99946000');
    const lost = await c.service.observe(run.id);
    expect(lost).toMatchObject({ destination: null, credit: { level: 'LOST', delivery: { transactionHash: FULFIL } } });
    expect(creditedAmounts(lost)).toBeNull();
    expect(() => validateUniversalLog(readFileSync(join(c.dir, `${run.id}.jsonl`)))).not.toThrow();
  });
  it('MASTER-003 P03: a Mayan Swift deposit FloFi does not see expires only on the chain\'s proof; one that landed late is recognised, never repeated', async () => {
    for (const landed of [true, false]) {
      const c = await setup(), run = await authorized(c), begun = await c.service.begin(run.id, c.wallet.publicKey, bridge());
      if (begun.ecosystem !== 'SOLANA') throw new Error('expected Solana');
      const sent = await c.service.submit(run.id, c.wallet.sign(begun.unsignedTransaction)), signature = sent.attempts.at(-1)!.transactionHash!, since = (run.review.source as SolanaReviewSource).slot;
      const seen = proofs.landed.getMockImplementation()!;
      proofs.landed.mockImplementation(() => null);
      c.solana.advance(1_000);
      // Past its validity and not seen, by a node that no longer keeps the window it was sent in: nothing is said of it, and nothing is asked again.
      c.node.answer = (method, params) => method === 'getBlock' && (params[0] as number) <= since ? new Error('MOCK_BLOCK_NOT_AVAILABLE') : undefined;
      const unproven = await c.service.observe(run.id);
      expect(unproven).toMatchObject({ error: 'UNIVERSAL_TRANSACTION_NOT_OBSERVED', authorization: sent.authorization });
      expect([unproven.requote ?? false, unproven.attempts.at(-1)!.state === 'NOT_FOUND']).toEqual([false, false]);
      await expect(c.service.begin(run.id, c.wallet.publicKey, bridge())).rejects.toThrow('UNIVERSAL_ATTEMPT_ACTIVE_OBSERVE_EXISTING');
      delete c.node.answer;
      if (landed) {
        c.solana.state.transactions.set(signature, { slot: c.solana.state.slot, meta: { err: null } }); proofs.landed.mockImplementation(seen);
        expect(await c.service.observe(run.id)).toMatchObject({ source: { transactionHash: signature } });
      } else {
        expect(await c.service.observe(run.id)).toMatchObject({ requote: true, authorization: null, error: 'UNIVERSAL_TRANSACTION_EXPIRED_NOT_EXECUTED', attempts: [{ state: 'NOT_FOUND' }] });
        await expect(c.service.review(run.id, run.review.commitment, bridge())).rejects.toThrow('UNIVERSAL_REQUOTE_REQUIRED');
      }
      expect([...c.solana.state.sent.keys()]).toEqual([signature]);
    }
  });

  it('refuses another signer or other bytes before anything is sent', async () => {
    const c = await setup();
    const run = await authorized(c);
    const begun = await c.service.begin(run.id, c.wallet.publicKey, bridge());
    if (begun.ecosystem !== 'SOLANA') throw new Error('expected Solana');
    const refused = await c.service.submit(run.id, owner().sign(begun.unsignedTransaction));
    expect(refused).toMatchObject({ attempts: [{ state: 'CANCELLED', note: 'UNIVERSAL_SIGNATURE_INVALID' }] });
    expect(c.solana.state.sent.size).toBe(0);
  });

  it('KAN-158: Phantom\'s checks around the order and its own fee, inside the maximum the Review shows, are signed and sent once; above it nothing is', async () => {
    const c = await setup(), phantom = (units: number) => (message: Uint8Array) => { const m = parseMessageV0(message), [limit, price, ...rest] = decompileMessageV0(m, {});
      const check = { programId: 'L2TExMFKdjpN9kozasaurPirfHy9P8sbXoAN1qA3S95', accounts: [{ pubkey: c.wallet.publicKey, isSigner: false, isWritable: false }], data: Uint8Array.from([5, 4, 0, 1, 0, 0, 0, 0, 0, 0, 0, 4]) };
      return serializeMessageV0(compileMessageV0(c.wallet.publicKey, [{ ...limit!, data: setComputeUnitLimit(units).data }, price!, check, ...rest, check], m.blockhash, {})); };
    const first = await authorized(c), source = first.review.source as SolanaReviewSource; expect(source.maximumFeeLamports).toBe('55000'); expect(first.review.feePolicy.networkFeeUpperBound).toBe('2555000');
    const begun = await c.service.begin(first.id, c.wallet.publicKey, bridge()); if (begun.ecosystem !== 'SOLANA') throw new Error('expected Solana');
    expect(await c.service.submit(first.id, c.wallet.sign(begun.unsignedTransaction, phantom(1_000_001)))).toMatchObject({ attempts: [{ state: 'CANCELLED', note: 'UNIVERSAL_TRANSACTION_CHANGED' }] }); expect(c.solana.state.sent.size).toBe(0);
    const again = await authorized(c), next = await c.service.begin(again.id, c.wallet.publicKey, bridge()); if (next.ecosystem !== 'SOLANA') throw new Error('expected Solana');
    const sent = await c.service.submit(again.id, c.wallet.sign(next.unsignedTransaction, phantom(212_000)));
    expect(sent.attempts.at(-1)).toMatchObject({ state: 'PENDING', walletGuard: { fee: { unitLimit: 212_000, lamports: '15600' }, instructions: [{ index: 2 }, { index: 4 }] } }); expect(c.solana.state.sent.size).toBe(1);
  });

  it('an order nobody fulfils is refunded on Solana to the owner, in the token it locked, proven before it is recorded', async () => {
    const c = await setup({ clientStatus: 'REFUNDED', refundTxHash: '5'.repeat(88) });
    const run = await authorized(c);
    await submitted(c, run);
    await c.service.observe(run.id);
    const refund = { chainId: UNIVERSAL_NETWORKS.solana.chain, transactionHash: '5'.repeat(88), recipient: c.wallet.publicKey, token: SOL_USDC, amount: '99988000' };
    proofs.delivery.mockImplementation(async (orderHash, claim) => (await claim(orderHash, refund.transactionHash)) ? { nonce: orderHash, refund } : { divergent: 'X' });
    const observed = await c.service.observe(run.id);
    expect(observed).toMatchObject({ phase: 'REFUNDED', verdict: 'REFUNDED', refund, destination: null });
    expect(() => validateUniversalLog(readFileSync(join(c.dir, `${run.id}.jsonl`)))).not.toThrow();
  });
});
