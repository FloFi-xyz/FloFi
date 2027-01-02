// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-MAYAN-INTEGRATION-001: Mayan's direct FAST_MCTP route inside the universal router service — selection (explicit, BEST, provider
 * failure isolation, pre-authorization fallback), the exact two-signature handoff and the owner's signature, and settlement, duplicate-settlement
 * protection and reconciliation. Every byte the wallet sees and returns is FloFi's real Mayan construction (`mayanDirectMessage`, a real message
 * account signature); the chain proofs that need mainnet state (official deployments, the finalized debit, Circle's message and the Base
 * redemption) are the functions unit-tested against recorded mainnet evidence in mayan-cctp.test.ts, replaced here by their verdicts.
 * MOCKED loopback state only: nothing is signed by a real owner and nothing reaches a public network.
 */
import { generateKeyPairSync, sign } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createFileExecutionStorage } from '@defi-workflow-engine/reference-executor';
import { base58Encode, compileMessageV0, decompileMessageV0, fromBase64, parseMessageV0, parseTransaction, serializeMessageV0, serializeSignedTransaction, solanaMessageHash, toBase64 } from '@defi-workflow-engine/reference-compiler';
import { createUniversalBridgeNode, UNIVERSAL_NETWORKS, type SemanticWorkflow, type UniversalBridgeFields, type UniversalRoute } from '@defi-workflow-engine/workflow-contracts';
import { createRelayProvider } from './relay-provider.ts';
import { createMayanProvider } from './mayan-provider.ts';
import { mayanDirectMessage, MAYAN_PROGRAM_PIN } from './mayan-cctp.ts';
import type * as MayanExecution from './mayan-execution.ts';
import { createUniversalRouterService, validateUniversalLog, type SolanaReviewSource, type UniversalRecord, type UniversalSolanaAttempt } from './service.ts';
import { createEvmMockChain, createRelayMock, createSolanaMock, mockedUniversalDeployment } from './universal.test-harness.ts';

const proofs = vi.hoisted(() => ({
  admission: vi.fn<() => Promise<void>>(),
  height: 0,
  landed: vi.fn<(signature: string) => unknown>(),
  delivery: vi.fn<(nonce: string, claim: (nonce: string, hash: string) => Promise<boolean>) => unknown>(),
}));
vi.mock('./mayan-execution.ts', async importOriginal => {
  const real = await importOriginal<typeof MayanExecution>();
  return { ...real,
    assertMayanAdmission: async () => proofs.admission(),
    /** FloFi's exact Mayan transaction for the route, signed by a fresh message account (simulation is a mainnet read; its verdict is given). */
    buildMayanSolanaSource: async (_solana: unknown, route: UniversalRoute, _price: unknown, browserAccount?: string) => {
      const terms = real.mayanRouteTerms(route), aux = generateKeyPairSync('ed25519');
      const messageAccount = browserAccount ?? base58Encode(Buffer.from(aux.publicKey.export({ format: 'jwk' }).x!, 'base64url'));
      const blockhash = base58Encode(Buffer.alloc(32, 7)), computeUnitLimit = 200_000, computeUnitPrice = '50000', { fee, maximumFee } = real.mayanDirectFees(computeUnitLimit, computeUnitPrice, 1_996_000_000n, browserAccount !== undefined);
      const message = mayanDirectMessage({ ...terms, messageAccount, blockhash, computeUnitLimit, computeUnitPrice });
      const partial = toBase64(serializeSignedTransaction([null, browserAccount ? null : new Uint8Array(sign(null, message, aux.privateKey))], message));
      const source: SolanaReviewSource = { ecosystem: 'SOLANA', slot: 300_000_000, balance: '500000000', lamports: '2000000000',
        program: { id: MAYAN_PROGRAM_PIN.id, programData: MAYAN_PROGRAM_PIN.programData, authority: MAYAN_PROGRAM_PIN.authority, deploymentSlot: MAYAN_PROGRAM_PIN.deploymentSlot },
        message: toBase64(message), messageHash: solanaMessageHash(message), unsignedTransaction: partial, blockhash, lastValidBlockHeight: proofs.height + 150,
        computeUnitLimit, computeUnitPrice, estimatedFeeLamports: fee.toString(), maximumFeeLamports: maximumFee.toString(), vaultTokenCreationLamports: '4000000',
        simulation: { provenance: 'TRANSACTION_SIMULATION', method: 'simulateTransaction', slot: 300_000_000, unitsConsumed: 150_000, orderId: route.order.orderId,
          ownerDebit: route.inputAmount, notSimulated: ['DESTINATION_DELIVERY', 'SOLVER_BEHAVIOUR', 'REFUND'] },
        mayan: { messageAccount, ledger: terms.ledger, randomKey: terms.randomKey, redeemFee: terms.redeemFee.toString(), ...browserAccount ? { signsAfterWallet: true as const } : {} } };
      return { source, networkFee: (maximumFee + 4_000_000n).toString() };
    },
    mayanSourceLanded: async (_solana: unknown, _review: unknown, signature: string) => proofs.landed(signature),
    findMayanDelivery: async (_deps: unknown, _review: unknown, _signature: string, _signed: string, _hint: unknown, claim: (nonce: string, hash: string) => Promise<boolean>) =>
      proofs.delivery('0x' + '0'.repeat(63) + '1', claim) };
});

const T0 = Date.parse('2026-12-15T12:00:00.000Z');
const SOL_USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', BASE_USDC = '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913';
const RECIPIENT = '0x2222222222222222222222222222222222222222';
const DIRECT = JSON.parse(readFileSync(new URL('../testdata/universal/mayan-quote-sol-base-direct.json', import.meta.url), 'utf8')).response as { quotes: Record<string, unknown>[] };
/** BUILD-FLOFI-MULTICHAIN-COVERAGE-001 (P01): the recorded official direct quotes to Arbitrum One and Ethereum, chosen by the request's `toChain`. */
const QUOTES: Readonly<Record<string, { quotes: Record<string, unknown>[] }>> = { base: DIRECT, ...Object.fromEntries(['arbitrum', 'ethereum'].map(chain =>
  [chain, JSON.parse(readFileSync(new URL(`../testdata/universal/mayan-quote-sol-${chain}-direct.json`, import.meta.url), 'utf8')).response])) };
const ARB_USDC = '0xaf88d065e77c8cc2239327c5edb3a432268e5831', ETH_USDC = '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48';

function bridge(fields: Partial<UniversalBridgeFields> = {}): SemanticWorkflow {
  const node = createUniversalBridgeNode('node-bridge', { sourceChain: UNIVERSAL_NETWORKS.solana.chain, destinationChain: UNIVERSAL_NETWORKS.base.chain,
    inputAsset: { kind: 'TOKEN', address: SOL_USDC, decimals: 6 }, outputAsset: { kind: 'TOKEN', address: BASE_USDC, decimals: 6 }, amount: '20000000', recipient: RECIPIENT,
    slippageBps: 100, providers: ['relay', 'mayan'], selection: 'BEST_MINIMUM_OUTPUT', ...fields });
  return { schemaVersion: '1.0.0', workflowId: 'wf-mayan', revision: 1, nodes: [node], resourceEdges: [] } as SemanticWorkflow;
}
/** The owner's Solana key: signs its own slot of the given transaction and keeps every other signature (as a Wallet Standard wallet does). */
function owner() {
  const pair = generateKeyPairSync('ed25519');
  const publicKey = base58Encode(Buffer.from(pair.publicKey.export({ format: 'jwk' }).x!, 'base64url'));
  return { publicKey, sign(partial: string): string {
    const { signatures, message } = parseTransaction(fromBase64(partial));
    return toBase64(serializeSignedTransaction([new Uint8Array(sign(null, message, pair.privateKey)), ...signatures.slice(1)], message));
  } };
}

async function setup(options: { relayFeeUnits?: bigint; mayan?: (url: string) => unknown } = {}) {
  let clock = T0;
  const D = mockedUniversalDeployment();
  const evm = Object.fromEntries(Object.keys(D.evm).map(chain => [chain, createEvmMockChain(D.evm[chain]!, { now: () => clock,
    tokens: chain === UNIVERSAL_NETWORKS.base.chain ? { [BASE_USDC]: 6 } : chain === UNIVERSAL_NETWORKS['arbitrum-one'].chain ? { [ARB_USDC]: 6 }
      : chain === UNIVERSAL_NETWORKS.ethereum.chain ? { [ETH_USDC]: 6 } : {} })]));
  const solana = createSolanaMock(D.solana, { mints: { [SOL_USDC]: 6 } });
  /** What the Solana node answers otherwise than the chain (an Error is thrown; undefined: the chain's own answer). */
  const node: { answer?: (method: string, params: readonly unknown[]) => unknown } = {};
  const solanaRpc: typeof solana.rpc = async (method, params) => { const said = node.answer?.(method, params); if (said instanceof Error) throw said; return said === undefined ? solana.rpc(method, params) : said; };
  proofs.height = solana.state.height;
  const relayMock = createRelayMock({ now: () => clock, decimals: () => 6, symbol: () => 'USDC', ...options.relayFeeUnits !== undefined ? { feeUnits: options.relayFeeUnits } : {} });
  const mayanCalls: string[] = [];
  let seeds = 0;
  const mayanHttp = { get: async (url: string) => {
    mayanCalls.push(url);
    if (options.mayan) return options.mayan(url);
    return url.includes('/swap/trx/') ? { clientStatus: 'COMPLETED', redeemTxHash: '0x' + 'ab'.repeat(32) }
      : structuredClone(QUOTES[new URL(url).searchParams.get('toChain') ?? 'base'] ?? { quotes: [] });
  }, post: async () => { throw new Error('UNEXPECTED_POST'); } };
  const dir = await mkdtemp(join(tmpdir(), 'flofi-mayan-'));
  const create = () => createUniversalRouterService({ storage: createFileExecutionStorage(dir, 'UNIVERSAL_BUSY'), evmRpcs: Object.fromEntries(Object.entries(evm).map(([c, m]) => [c, m.rpc])),
    solanaRpc, providers: { relay: createRelayProvider({ http: relayMock.http }), mayan: createMayanProvider({ http: mayanHttp, randomKey: () => 4242 + seeds++ }) },
    provenance: 'MOCKED', executionEnabled: true, now: () => new Date(clock), mockedDeployment: D });
  const wallet = owner();
  solana.setLamports(wallet.publicKey, 2_000_000_000n);
  solana.setToken(wallet.publicKey, SOL_USDC, 500_000_000n);
  return { service: create(), create, node, solana, evm, wallet, mayanCalls, dir, tick: (ms: number) => { clock += ms; } };
}
type Ctx = Awaited<ReturnType<typeof setup>>;
async function authorized(c: Ctx, w = bridge()) {
  const run = await c.service.simulate(w, c.wallet.publicKey);
  return c.service.review(run.id, run.review.commitment, w);
}
/** Begin → the owner signs exactly what the wallet received → submit → finalized on the (mocked) chain. */
async function submitted(c: Ctx, run: UniversalRecord, w = bridge()) {
  const begun = await c.service.begin(run.id, c.wallet.publicKey, w);
  if (begun.ecosystem !== 'SOLANA') throw new Error('expected Solana');
  const record = await c.service.submit(run.id, c.wallet.sign(begun.unsignedTransaction));
  const signature = record.attempts.at(-1)!.transactionHash!;
  c.solana.state.transactions.set(signature, { slot: c.solana.state.slot, meta: { err: null } });
  return { record, signature, begun };
}
function baseBlock(c: Ctx) {
  const chain = c.evm[UNIVERSAL_NETWORKS.base.chain]!;
  return chain.rpc('eth_getBlockByNumber', ['latest', false]) as Promise<{ number: string; hash: string }>;
}
async function delivered(c: Ctx, hash = '0x' + 'ab'.repeat(32)) {
  const block = await baseBlock(c);
  return { nonce: '0x' + '0'.repeat(63) + '1', delivery: { chainId: UNIVERSAL_NETWORKS.base.chain, transactionHash: hash, position: { kind: 'BLOCK' as const, height: Number(block.number) },
    blockHash: block.hash, timestamp: Math.floor(T0 / 1000), recipient: RECIPIENT, token: BASE_USDC, amount: '19980000', orderBound: true, orderProof: 'MAYAN_CCTP_V2_V1' as const,
    discoveredBy: 'PROVIDER_HINT' as const, contentHash: '0x' + '12'.repeat(32), final: true } };
}

beforeEach(() => {
  proofs.admission.mockReset().mockResolvedValue(undefined);
  proofs.landed.mockReset().mockImplementation(() => ({ status: 'FINALIZED', slot: 300_000_010, timestamp: Math.floor(T0 / 1000), ownerDebit: 20_000_000n, fee: 10_000n, contentHash: '0x' + '34'.repeat(32) }));
  proofs.delivery.mockReset().mockResolvedValue({ waiting: 'UNIVERSAL_ATTESTATION_PENDING' });
});

describe('BUILD-FLOFI-MAYAN-INTEGRATION-001 selection', () => {
  it('preserves both modes from one quote and falls back by commitment before authorization', async () => {
    const auction = { ...DIRECT.quotes[1], hasAuction: true, deadline64: String(T0 / 1000 + 300) };
    const c = await setup({ mayan: () => ({ quotes: [auction, DIRECT.quotes[1]] }) });
    const w = bridge({ providers: ['mayan'] });
    const best = await c.service.simulate(w, c.wallet.publicKey);
    expect(best.review.route.order.orderData.mode).toBe('FAST_MCTP_ORDER');
    expect(best.review.route.order.deadline).toBe(Number(auction.deadline64));
    expect(best.review.selection.considered.map(x => x.outcome)).toEqual(['SELECTED', 'AVAILABLE']);
    proofs.admission.mockRejectedValueOnce(new Error('MAYAN_SIMULATION_FAILED'));
    const fallback = await c.service.simulate(w, c.wallet.publicKey);
    expect(fallback.review.route.order.orderData.mode).toBe('FAST_MCTP_BRIDGE');
    expect(fallback.review.selection.considered.map(x => x.outcome)).toEqual(['REFUSED', 'SELECTED']);
    expect(c.mayanCalls).toHaveLength(2);
    const run = await c.service.review(fallback.id, fallback.review.commitment, w);
    const begun = await c.service.begin(run.id, c.wallet.publicKey, w);
    expect(begun.record.review.routeCommitment).toBe(fallback.review.routeCommitment);
  });
  it('requires fresh review when the signed auction refund fee would increase', async () => {
    let refundRelayerFee64 = '6000';
    const c = await setup({ mayan: () => ({ quotes: [{ ...DIRECT.quotes[1], hasAuction: true, deadline64: String(T0 / 1000 + 300), refundRelayerFee64 }] }) });
    const w = bridge({ providers: ['mayan'] });
    const sim = await c.service.simulate(w, c.wallet.publicKey), run = await c.service.review(sim.id, sim.review.commitment, w);
    refundRelayerFee64 = '6001';
    await expect(c.service.begin(run.id, c.wallet.publicKey, w)).rejects.toThrow('ROUTE_CHANGED');
    expect((await c.service.load(run.id)).routeChanges).toContain('FEES_OUT_OF_BOUNDS');
  });
  it('BEST compares minimum outputs: Mayan\'s provable floor wins over a lower Relay minimum and loses to a higher one; never a preference', async () => {
    const won = await setup();
    const a = await won.service.simulate(bridge(), won.wallet.publicKey);
    expect(a.review.selection.considered.map(x => [x.provider, x.outcome, x.minimumOutput])).toEqual([['relay', 'AVAILABLE', '19780200'], ['mayan', 'SELECTED', '19794061']]);
    expect(a.review.route).toMatchObject({ provider: 'mayan', protocol: 'mayan-fast-mctp', minimumOutput: '19794061', order: { kind: 'MAYAN_FAST_MCTP_V1', refunds: [] } });
    expect(a.review.authorizations.sourceSignatures).toBe(1);
    const lost = await setup({ relayFeeUnits: 0n });
    const b = await lost.service.simulate(bridge(), lost.wallet.publicKey);
    expect(b.review.selection.considered.map(x => [x.provider, x.outcome])).toEqual([['relay', 'SELECTED'], ['mayan', 'AVAILABLE']]);
    expect(b.review.route.provider).toBe('relay');
  });
  it('explicit Mayan selection reviews Mayan only; other pairs and assets are stated as not executable, never quoted for execution', async () => {
    const c = await setup({ relayFeeUnits: 0n });
    const run = await c.service.simulate(bridge({ providers: ['mayan'], selection: 'PREFERENCE_ORDER' }), c.wallet.publicKey);
    expect(run.review.selection.considered.map(x => [x.provider, x.outcome])).toEqual([['mayan', 'SELECTED']]);
    // An output Mayan delivers only through an auction order: the recorded quote has none for it, so nothing is executable (stated).
    const eth = bridge({ providers: ['mayan'], outputAsset: { kind: 'NATIVE', decimals: 18 } });
    await expect(c.service.simulate(eth, c.wallet.publicKey)).rejects.toThrow('MAYAN_NO_ROUTE');
    // BUILD-FLOFI-MULTICHAIN-AUTOMATION-001: native SOL is a Swift order now; the recorded response holds no Swift quote for it, so none executes (stated).
    c.mayanCalls.length = 0;
    const sol = bridge({ providers: ['mayan'], inputAsset: { kind: 'NATIVE', decimals: 9 } });
    await expect(c.service.simulate(sol, c.wallet.publicKey)).rejects.toThrow('MAYAN_NO_ROUTE');
    expect(c.mayanCalls).toHaveLength(1);
  });
  it('a Mayan outage, refusal or invalid quote never blocks Relay, and is stated', async () => {
    for (const [answer, outcome, code] of [[{ __httpStatus: 503, __body: {} }, 'UNAVAILABLE', 'MAYAN_HTTP_503'], [{ quotes: [] }, 'REFUSED', 'MAYAN_NO_ROUTE'],
      [{ quotes: [{ ...DIRECT.quotes[1], expectedAmountOutBaseUnits: '19994002' }] }, 'REFUSED', 'MAYAN_QUOTE_INCONSISTENT']] as const) {
      const c = await setup({ mayan: () => answer });
      const run = await c.service.simulate(bridge(), c.wallet.publicKey);
      expect(run.review.route.provider).toBe('relay');
      expect(run.review.selection.considered.find(x => x.provider === 'mayan')).toMatchObject({ outcome, code });
    }
    const down = await setup({ mayan: () => { throw new Error('UNIVERSAL_PROVIDER_TIMEOUT'); } });
    const run = await down.service.simulate(bridge(), down.wallet.publicKey);
    expect(run.review.selection.considered.find(x => x.provider === 'mayan')).toMatchObject({ outcome: 'UNAVAILABLE', code: 'UNIVERSAL_PROVIDER_TIMEOUT' });
  });
  it('before authorization only: a Mayan Review refused for its own deployments falls back to Relay and says why; an owner refusal never falls back', async () => {
    const c = await setup();
    proofs.admission.mockRejectedValue(new Error('UNIVERSAL_UNEXPECTED_CONTRACT'));
    const run = await c.service.simulate(bridge(), c.wallet.publicKey);
    expect(run.review.route.provider).toBe('relay');
    expect(run.review.selection.considered.map(x => [x.provider, x.outcome, x.code])).toEqual([['relay', 'SELECTED', null], ['mayan', 'REFUSED', 'UNIVERSAL_UNEXPECTED_CONTRACT']]);
    await expect(c.service.simulate(bridge({ providers: ['mayan'] }), c.wallet.publicKey)).rejects.toThrow('UNIVERSAL_UNEXPECTED_CONTRACT');
    proofs.admission.mockRejectedValue(new Error('UNIVERSAL_INSUFFICIENT_SOL_FOR_FEES'));
    await expect(c.service.simulate(bridge(), c.wallet.publicKey)).rejects.toThrow('UNIVERSAL_INSUFFICIENT_SOL_FOR_FEES');
  });
});

describe('BUILD-FLOFI-MAYAN-INTEGRATION-001 signing, settlement and reconciliation', () => {
  it('the wallet receives the reviewed two-signature bytes; only the owner\'s signature over them is submitted, once; settlement needs the proven redemption', async () => {
    const c = await setup();
    const run = await authorized(c);
    expect(run.review.route.provider).toBe('mayan');
    const { record, signature, begun } = await submitted(c, run);
    if (begun.ecosystem !== 'SOLANA') throw new Error('expected Solana');
    expect(begun.unsignedTransaction).toBe((run.review.source as SolanaReviewSource).unsignedTransaction);
    expect(parseTransaction(fromBase64(begun.unsignedTransaction)).signatures[0]!.every(b => b === 0)).toBe(true);
    expect(record.phase).toBe('SOURCE_SUBMITTED');
    expect(c.solana.state.sent.has(signature)).toBe(true);
    // Source finalized with the exact debit; Circle has not attested yet: pending destination, never a delivery from Mayan's "COMPLETED".
    let observed = await c.service.observe(run.id);
    expect(observed).toMatchObject({ phase: 'IN_FLIGHT', source: { transactionHash: signature, ownerDebit: '20000000', final: true }, destination: null,
      error: 'UNIVERSAL_ATTESTATION_PENDING', lastHint: { source: 'mayan.status', status: 'FILLED' } });
    expect(proofs.landed).toHaveBeenCalledWith(signature);
    expect(c.mayanCalls.at(-1)).toContain(`/swap/trx/${signature}`);
    // The proven redemption of the run's own message: delivered and reconciled with Mayan's evidence class and trust statement.
    const proof = await delivered(c);
    proofs.delivery.mockImplementation(async (nonce, claim) => (await claim(nonce, proof.delivery.transactionHash)) ? proof : { divergent: 'UNIVERSAL_DELIVERY_CLAIMED_BY_ANOTHER_RUN' });
    observed = await c.service.observe(run.id);
    expect(observed).toMatchObject({ phase: 'RECONCILED', verdict: 'RECONCILED', received: '19980000', destination: { orderProof: 'MAYAN_CCTP_V2_V1', final: true } });
    expect(observed.evidence!.bundle.reconciliation.limitations).toContain('MAYAN_CIRCLE_SOURCE_ASSOCIATION_TRUSTED');
    expect(observed.evidence!.route).toMatchObject({ provider: 'mayan', protocol: 'mayan-fast-mctp' });
    expect(() => validateUniversalLog(readFileSync(join(c.dir, `${run.id}.jsonl`)))).not.toThrow();
    // The same message and redemption can never settle a second run.
    const other = await authorized(c);
    await submitted(c, other);
    await c.service.observe(other.id);
    const second = await c.service.observe(other.id);
    expect(second).toMatchObject({ phase: 'RECONCILIATION_REQUIRED', verdict: 'DIVERGENT', error: 'UNIVERSAL_DELIVERY_CLAIMED_BY_ANOTHER_RUN' });
  });
  it('MASTER-003 P03: a Mayan deposit FloFi does not see expires only on the chain\'s proof; one that landed late is recognised, never repeated', async () => {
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
  it('a changed transaction is refused before anything is sent: a missing message-account signature, other bytes, or another signer', async () => {
    const c = await setup();
    const run = await authorized(c);
    const begun = await c.service.begin(run.id, c.wallet.publicKey, bridge());
    if (begun.ecosystem !== 'SOLANA') throw new Error('expected Solana');
    const { signatures, message } = parseTransaction(fromBase64(begun.unsignedTransaction));
    const stripped = toBase64(serializeSignedTransaction([null, null], message));
    const refused = await c.service.submit(run.id, c.wallet.sign(stripped));
    expect(refused.attempts.at(-1)).toMatchObject({ state: 'CANCELLED', note: 'UNIVERSAL_TRANSACTION_CHANGED' });
    expect(c.solana.state.sent.size).toBe(0);
    expect(signatures[1]!.some(b => b !== 0)).toBe(true);
    const again = await authorized(c), next = await c.service.begin(again.id, c.wallet.publicKey, bridge());
    if (next.ecosystem !== 'SOLANA') throw new Error('expected Solana');
    const intruder = owner();
    const foreign = await c.service.submit(again.id, intruder.sign(next.unsignedTransaction));
    expect(foreign.attempts.at(-1)).toMatchObject({ state: 'CANCELLED', note: 'UNIVERSAL_TRANSACTION_CHANGED' });
    expect(c.solana.state.sent.size).toBe(0);
  });
  it('KAN-164: with a one-use key of the browser the wallet is the first signer: it gets both slots empty, and the key signs what it returned', async () => {
    const c = await setup(), key = owner(), w = bridge(), second = (signed: string) => { const { signatures, message } = parseTransaction(fromBase64(signed));
      return toBase64(serializeSignedTransaction([signatures[0]!, parseTransaction(fromBase64(key.sign(toBase64(serializeSignedTransaction([null, null], message))))).signatures[0]!], message)); };
    const run = await c.service.simulate(w, c.wallet.publicKey, undefined, key.publicKey);
    expect((run.review.source as SolanaReviewSource).mayan).toMatchObject({ messageAccount: key.publicKey, signsAfterWallet: true });
    const begin = async () => { const fresh = await c.service.simulate(w, c.wallet.publicKey, undefined, key.publicKey); await c.service.review(fresh.id, fresh.review.commitment, w);
      const begun = await c.service.begin(fresh.id, c.wallet.publicKey, w); if (begun.ecosystem !== 'SOLANA') throw new Error('expected Solana'); return { id: fresh.id, wire: begun.unsignedTransaction }; };
    const first = await begin();
    expect(parseTransaction(fromBase64(first.wire)).signatures.every(signature => signature.every(b => b === 0))).toBe(true);
    // The wallet's signature alone, as when the key refuses what came back, sends nothing.
    expect((await c.service.submit(first.id, c.wallet.sign(first.wire))).attempts.at(-1)).toMatchObject({ state: 'CANCELLED', note: 'UNIVERSAL_TRANSACTION_CHANGED' });
    expect(c.solana.state.sent.size).toBe(0);
    const next = await begin(), record = await c.service.submit(next.id, second(c.wallet.sign(next.wire))), signature = record.attempts.at(-1)!.transactionHash!;
    expect(record.phase).toBe('SOURCE_SUBMITTED'); expect([...c.solana.state.sent.keys()]).toEqual([signature]);
    c.solana.state.transactions.set(signature, { slot: c.solana.state.slot, meta: { err: null } });
    const proof = await delivered(c); proofs.delivery.mockImplementation(async (nonce, claim) => (await claim(nonce, proof.delivery.transactionHash)) ? proof : { divergent: 'UNIVERSAL_DELIVERY_CLAIMED_BY_ANOTHER_RUN' });
    await c.service.observe(next.id);
    expect(await c.service.observe(next.id)).toMatchObject({ phase: 'RECONCILED', verdict: 'RECONCILED' });
    expect(() => validateUniversalLog(readFileSync(join(c.dir, `${next.id}.jsonl`)))).not.toThrow();
    // A new quote takes the page's new key; an address that is no key is refused before anything is read.
    const other = owner(), refreshed = await c.service.refresh(run.id, undefined, other.publicKey);
    expect((refreshed.review.source as SolanaReviewSource).mayan!.messageAccount).toBe(other.publicKey);
    await expect(c.service.simulate(w, c.wallet.publicKey, undefined, '1'.repeat(31))).rejects.toThrow('UNIVERSAL_MESSAGE_ACCOUNT_INVALID');
  });
  it('KAN-158: the wallet\'s checks around the deposit and its own fee under the Review\'s maximum are signed by both keys and sent once; above it, nothing is', async () => {
    const c = await setup(), key = owner(), w = bridge(), LIGHTHOUSE = 'L2TExMFKdjpN9kozasaurPirfHy9P8sbXoAN1qA3S95';
    const both = (signed: string) => { const { signatures, message } = parseTransaction(fromBase64(signed)); return toBase64(serializeSignedTransaction([signatures[0]!, parseTransaction(fromBase64(key.sign(toBase64(serializeSignedTransaction([null, null], message))))).signatures[0]!], message)); };
    const begin = async () => { const run = await c.service.simulate(w, c.wallet.publicKey, undefined, key.publicKey); await c.service.review(run.id, run.review.commitment, w); const begun = await c.service.begin(run.id, c.wallet.publicKey, w); if (begun.ecosystem !== 'SOLANA') throw new Error('expected Solana'); return { run, wire: begun.unsignedTransaction }; };
    const phantom = (wire: string, units: number) => { const { message } = parseTransaction(fromBase64(wire)), m = parseMessageV0(message), [limit, price, ...rest] = decompileMessageV0(m, {}), check = { programId: LIGHTHOUSE, accounts: [{ pubkey: c.wallet.publicKey, isSigner: false, isWritable: false }], data: Uint8Array.from([5, 4, 0, 1, 0, 0, 0, 0, 0, 0, 0, 4]) };
      return toBase64(serializeSignedTransaction([null, null], serializeMessageV0(compileMessageV0(c.wallet.publicKey, [{ ...limit!, data: Uint8Array.from([2, ...new Uint8Array(new Uint32Array([units]).buffer)]) }, price!, check, ...rest, check], m.blockhash, {})))); };
    const first = await begin(), src = first.run.review.source as SolanaReviewSource;
    // Two signatures and the 600,000 units it is measured with, at the reviewed price: what the Review shows as the maximum, with the rent.
    expect(src.maximumFeeLamports).toBe('40000'); expect(first.run.review.feePolicy.networkFeeUpperBound).toBe(String(40_000 + Number(src.vaultTokenCreationLamports)));
    expect((await c.service.submit(first.run.id, both(c.wallet.sign(phantom(first.wire, 600_001))))).attempts.at(-1)).toMatchObject({ state: 'CANCELLED', note: 'UNIVERSAL_TRANSACTION_CHANGED' }); expect(c.solana.state.sent.size).toBe(0);
    const next = await begin(), sent = await c.service.submit(next.run.id, both(c.wallet.sign(phantom(next.wire, src.computeUnitLimit + 12_000)))), attempt = sent.attempts.at(-1) as UniversalSolanaAttempt;
    expect(attempt.walletGuard).toMatchObject({ fee: { unitLimit: src.computeUnitLimit + 12_000 }, instructions: [{ index: 2 }, { index: 7 }] }); expect([...c.solana.state.sent.keys()]).toEqual([attempt.transactionHash]);
    // Its source is observed like any other. The proof of the burn with checks before it is `mayan-cctp.test.ts`.
    c.solana.state.transactions.set(attempt.transactionHash!, { slot: c.solana.state.slot, meta: { err: null } }); expect(await c.service.observe(next.run.id)).toMatchObject({ source: { transactionHash: attempt.transactionHash } });
    // Without a key of the browser the message account signs before the wallet: that message cannot change, and its maximum is its own fee.
    const old = (await c.service.simulate(w, c.wallet.publicKey)).review.source as SolanaReviewSource; expect(old.maximumFeeLamports).toBe(old.estimatedFeeLamports);
  });
  it('a changed redeem fee or deployment between Review and the wallet prompt asks for a new Review; nothing is substituted', async () => {
    const c = await setup({ mayan: url => url.includes('/swap/trx/') ? {} : (() => {
      const quote = { ...DIRECT.quotes[1], redeemRelayerFee64: raised ? '6999' : '5999', expectedAmountOutBaseUnits: raised ? '19987002' : '19988002' };
      return { quotes: [quote] };
    })() });
    let raised = false;
    const run = await authorized(c, bridge({ providers: ['mayan'] }));
    raised = true;
    await expect(c.service.begin(run.id, c.wallet.publicKey, bridge({ providers: ['mayan'] }))).rejects.toThrow('ROUTE_CHANGED');
    const after = await c.service.load(run.id);
    expect(after.routeChanges).toContain('FEES_OUT_OF_BOUNDS');
    raised = false;
    const fresh = await authorized(c, bridge({ providers: ['mayan'] }));
    proofs.admission.mockRejectedValue(new Error('UNIVERSAL_UNEXPECTED_CONTRACT'));
    await expect(c.service.begin(fresh.id, c.wallet.publicKey, bridge({ providers: ['mayan'] }))).rejects.toThrow('UNIVERSAL_STATE_CHANGED_REVIEW_REQUIRED');
    expect(c.solana.state.sent.size).toBe(0);
  });
  it('a provider failure report is not a refund: the direct mode has none, so the run needs attention and keeps verifying a late redemption; it is never resubmitted', async () => {
    const c = await setup({ mayan: url => url.includes('/swap/trx/') ? { clientStatus: 'REFUNDED' } : structuredClone(DIRECT) });
    const run = await authorized(c);
    await submitted(c, run);
    await c.service.observe(run.id);
    let observed = await c.service.observe(run.id);
    expect(observed).toMatchObject({ phase: 'RECOVERY_REQUIRED', verdict: 'PENDING', refund: null, error: 'UNIVERSAL_PROVIDER_REPORTED_FAILURE_NO_AUTOMATIC_REFUND' });
    const sends = c.solana.state.sent.size;
    await expect(c.service.begin(run.id, c.wallet.publicKey, bridge())).rejects.toThrow();
    const proof = await delivered(c, '0x' + 'cd'.repeat(32));
    proofs.delivery.mockImplementation(async (nonce, claim) => (await claim(nonce, proof.delivery.transactionHash)) ? proof : { divergent: 'X' });
    observed = await c.service.observe(run.id);
    expect(observed).toMatchObject({ phase: 'RECONCILED', verdict: 'RECONCILED' });
    expect(c.solana.state.sent.size).toBe(sends);
  });
  it('a destination that stays unproven past the attention window needs attention, without a verdict', async () => {
    const c = await setup();
    const run = await authorized(c);
    await submitted(c, run);
    await c.service.observe(run.id);
    c.tick(48 * 3600 * 1000);
    proofs.delivery.mockResolvedValue({ waiting: 'UNIVERSAL_DESTINATION_PENDING' });
    expect(await c.service.observe(run.id)).toMatchObject({ phase: 'RECOVERY_REQUIRED', verdict: 'PENDING', error: 'UNIVERSAL_DELIVERY_DELAYED' });
    proofs.delivery.mockResolvedValue({ divergent: 'UNIVERSAL_MAYAN_EVIDENCE_MISMATCH' });
    expect(await c.service.observe(run.id)).toMatchObject({ phase: 'RECONCILIATION_REQUIRED', verdict: 'DIVERGENT', error: 'UNIVERSAL_MAYAN_EVIDENCE_MISMATCH' });
  });
});

describe('BUILD-FLOFI-MULTICHAIN-COVERAGE-001 (P01): Solana USDC to Arbitrum One and Ethereum USDC', () => {
  it.each([['arbitrum-one', ARB_USDC], ['ethereum', ETH_USDC]] as const)('%s: BEST selects among executable routes, the exact handoff is signed once, settlement needs the proven redemption',
    async (key, usdc) => {
      const c = await setup();
      const network = UNIVERSAL_NETWORKS[key];
      const w = bridge({ destinationChain: network.chain, outputAsset: { kind: 'TOKEN', address: usdc, decimals: 6 } });
      const run = await c.service.simulate(w, c.wallet.publicKey);
      // Both providers answered for the same output (USDC on that chain, same recipient); the higher guaranteed minimum is selected, with no preference.
      const considered = run.review.selection.considered;
      expect(considered.map(x => x.provider)).toEqual(['relay', 'mayan']);
      const best = [...considered].filter(x => x.minimumOutput !== null).sort((a, b) => BigInt(b.minimumOutput!) > BigInt(a.minimumOutput!) ? 1 : -1)[0]!;
      expect(run.review.route.provider).toBe(best.provider);
      expect(c.mayanCalls.some(url => url.includes(`toChain=${key === 'ethereum' ? 'ethereum' : 'arbitrum'}`))).toBe(true);
      // Mayan explicitly: its route binds that destination, domain and USDC; the owner signs the reviewed two-signature bytes and nothing else.
      const wm = bridge({ destinationChain: network.chain, outputAsset: { kind: 'TOKEN', address: usdc, decimals: 6 }, providers: ['mayan'], selection: 'PREFERENCE_ORDER' });
      const mayan = await c.service.simulate(wm, c.wallet.publicKey);
      expect(mayan.review.route).toMatchObject({ provider: 'mayan', destinationChain: network.chain, outputToken: { address: usdc },
        order: { orderData: { destinationDomain: key === 'ethereum' ? 0 : 3 } } });
      const reviewed = await c.service.review(mayan.id, mayan.review.commitment, wm);
      const { signature } = await submitted(c, reviewed, wm);
      expect(c.solana.state.sent.has(signature)).toBe(true);
      expect(await c.service.observe(reviewed.id)).toMatchObject({ phase: 'IN_FLIGHT', destination: null, error: 'UNIVERSAL_ATTESTATION_PENDING' });
      const block = await (c.evm[network.chain]!.rpc('eth_getBlockByNumber', ['latest', false]) as Promise<{ number: string; hash: string }>);
      const proof = { nonce: '0x' + '0'.repeat(63) + '2', delivery: { chainId: network.chain, transactionHash: '0x' + 'ef'.repeat(32), position: { kind: 'BLOCK' as const,
        height: Number(block.number) }, blockHash: block.hash, timestamp: Math.floor(T0 / 1000), recipient: RECIPIENT, token: usdc, amount: mayan.review.route.minimumOutput,
        orderBound: true, orderProof: 'MAYAN_CCTP_V2_V1' as const, discoveredBy: 'PROVIDER_HINT' as const, contentHash: '0x' + '13'.repeat(32), final: true } };
      proofs.delivery.mockImplementation(async (nonce, claim) => (await claim(nonce, proof.delivery.transactionHash)) ? proof : { divergent: 'X' });
      expect(await c.service.observe(reviewed.id)).toMatchObject({ phase: 'RECONCILED', verdict: 'RECONCILED', received: mayan.review.route.minimumOutput,
        destination: { chainId: network.chain, token: usdc, orderProof: 'MAYAN_CCTP_V2_V1' } });
    });
});
