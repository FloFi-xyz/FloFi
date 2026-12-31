// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-CROSSCHAIN-UNIVERSAL-001 universal Cross-chain Router on the BUILD-CLOUD-001 runtime: PostgreSQL state, fenced leases, outbox, worker
 * reconciliation of BOTH chains and the EvidenceStore, with MOCKED in-process chains (five networks) and a MOCKED Relay API whose orders are
 * hashed for real. The only wallets are the test's own (`chain.wallet.send`, a disposable in-memory ed25519 key); workers cannot submit anything.
 */
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createFilesystemEvidenceStore, createLogger, createPostgresWorkQueue, createWorker, type Database } from '@defi-workflow-engine/cloud-runtime';
import { BITCOIN_MAINNET, createUniversalBridgeNode, UNIVERSAL_NETWORKS, type SemanticWorkflow, type UniversalNetworkKey } from '@defi-workflow-engine/workflow-contracts';
import { createTestDatabase, type TestDatabase } from '../../../packages/cloud-runtime/test/pg-harness.ts';
import type { UniversalRecord } from '../src/server/universal-router/service.ts';
import { createBitcoinMock, createEvmMockChain, createRelayMock, createSolanaMock, mockedUniversalDeployment, solanaTestWallet, type EvmMock } from '../src/server/universal-router/universal.test-harness.ts';
import { createBackend, type FlowResult } from './app.ts';

const quiet = createLogger({ service: 'test', sink: () => undefined });
const env = { GRYLOO_UNIVERSAL_ROUTER_HARNESS: 'MOCKED_LOOPBACK_ONLY' } as const;
const SEND = ['eth_sendTransaction', 'eth_sendRawTransaction', 'sendTransaction'];
const USDC = { base: '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913', solana: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v' } as const;
const EVM_OWNER = '0x1111111111111111111111111111111111111111';
const RELAY_BTC = 'bc1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqmql8k8', BTC_RECIPIENT = 'bc1p2zffkaxp5py4fdutfdsrt6t6tcrc5ks09rkfd428hlhf4n5q8tqqwv7ahk';
/** BTC-NATIVE-001: Buy Bitcoin — 100 USDC on Base for native BTC to an explicit Bitcoin address. */
function btcWorkflow(): SemanticWorkflow {
  const node = createUniversalBridgeNode('node-bridge', { sourceChain: UNIVERSAL_NETWORKS.base.chain, destinationChain: BITCOIN_MAINNET,
    inputAsset: { kind: 'TOKEN', address: USDC.base, decimals: 6 }, outputAsset: { kind: 'NATIVE', decimals: 8 }, amount: '100000000', recipient: BTC_RECIPIENT,
    slippageBps: 100, providers: ['relay'], selection: 'BEST_MINIMUM_OUTPUT' });
  return { schemaVersion: '1.0.0', workflowId: 'wf-base-bitcoin', revision: 1, nodes: [node], resourceEdges: [] } as SemanticWorkflow;
}
function ok<T>(result: FlowResult): T { if (!result.ok) throw new Error(result.code); return result.value as T; }
function workflow(source: UniversalNetworkKey, destination: UniversalNetworkKey, recipient: string): SemanticWorkflow {
  const node = createUniversalBridgeNode('node-bridge', { sourceChain: UNIVERSAL_NETWORKS[source].chain, destinationChain: UNIVERSAL_NETWORKS[destination].chain,
    inputAsset: { kind: 'TOKEN', address: USDC[source as keyof typeof USDC], decimals: 6 }, outputAsset: { kind: 'TOKEN', address: USDC[destination as keyof typeof USDC], decimals: 6 },
    amount: '25000000', recipient, slippageBps: 50, providers: ['relay'], selection: 'BEST_MINIMUM_OUTPUT' });
  return { schemaVersion: '1.0.0', workflowId: `wf-${source}-${destination}`, revision: 1, nodes: [node], resourceEdges: [] } as SemanticWorkflow;
}
/** MOCKED chains shared by every "process" of a test (one public chain state), with every RPC method each process called recorded. */
function chains() {
  const now = () => Date.now(), D = mockedUniversalDeployment();
  const evm: Record<string, EvmMock> = Object.fromEntries(Object.keys(D.evm).map(chain => [chain, createEvmMockChain(D.evm[chain]!, { now,
    tokens: chain === UNIVERSAL_NETWORKS.base.chain ? { [USDC.base]: 6 } : {} })]));
  const solana = createSolanaMock(D.solana, { mints: { [USDC.solana]: 6 } });
  // BTC-NATIVE-001: the Relay mock also quotes native BTC (8 decimals, 1 BTC = 60,000 USDC); the Bitcoin chain is a MOCKED Esplora pair.
  const relay = createRelayMock({ now, decimals: (_id, currency) => currency === RELAY_BTC ? 8 : 6, symbol: (_id, currency) => currency === RELAY_BTC ? 'BTC' : 'USDC',
    rate: (input, output) => output === RELAY_BTC ? 10n ** 18n / 60_000n : 10n ** 18n });
  const btc = createBitcoinMock(), bitcoin = btc.reader;
  const wallet = solanaTestWallet();
  solana.setLamports(wallet.publicKey, 2_000_000_000n);
  solana.setToken(wallet.publicKey, USDC.solana, 500_000_000n);
  const base = evm[UNIVERSAL_NETWORKS.base.chain]!;
  base.setNative(EVM_OWNER, 10n ** 18n);
  base.setToken(USDC.base, EVM_OWNER, 1_000_000_000n);
  return { evm, solana, relay, wallet, base, bitcoin, btc, mine: () => { for (const m of Object.values(evm)) { m.mine(); m.mine(); m.mine(); } } };
}
type Chains = ReturnType<typeof chains>;

let t: TestDatabase;
beforeAll(async () => { t = await createTestDatabase(); await t.db.query(`INSERT INTO tenants (tenant_id) VALUES ('tenant-b'), ('tenant-btc')`); });
afterAll(async () => { await t?.drop(); });
async function deployment(c: Chains, principal: string, options: { tenantId?: string; evidenceDir?: string } = {}) {
  const methods: string[] = [];
  const record = <R extends (method: string, params: readonly unknown[]) => Promise<unknown>>(rpc: R) => ((method: string, params: readonly unknown[]) => {
    methods.push(method); return rpc(method, params); }) as R;
  const universal = { evmRpcs: Object.fromEntries(Object.entries(c.evm).map(([chain, m]) => [chain, record(m.rpc)])), solanaRpc: record(c.solana.rpc), http: c.relay.http, apis: {}, bitcoin: c.bitcoin };
  const db: Database = t.open(6), workerId = `worker-${Math.random().toString(16).slice(2, 8)}`;
  const evidenceDir = options.evidenceDir ?? await mkdtemp(join(tmpdir(), 'flofi-universal-evidence-'));
  const backend = createBackend({ db, env, logger: quiet, tenantId: options.tenantId ?? 'default', holderId: workerId, evidenceStore: createFilesystemEvidenceStore(evidenceDir),
    universal, busyRetries: 3 });
  const worker = createWorker({ queue: createPostgresWorkQueue({ db, ownerId: workerId }), handlers: backend.handlers, logger: quiet, workerId, concurrency: 8 });
  return { db, backend, worker, evidenceDir, methods, call: (method: string, ...args: unknown[]) => backend.callFlow('crosschain-universal', method, args,
    options.tenantId ?? 'default', principal) };
}
const due = (db: Database) => db.query(`UPDATE work_items SET available_at = now() WHERE state = 'READY'`);
/** The solver fills the reviewed order on the destination and Relay reports it; then both chains reach finality. */
function fill(c: Chains, record: UniversalRecord) {
  const route = record.review.route;
  const hash = route.destinationChain === UNIVERSAL_NETWORKS.solana.chain
    ? c.solana.deliver({ recipient: route.recipient, mint: route.outputToken.address, amount: BigInt(route.expectedOutput), orderId: route.order.orderId })
    : c.evm[route.destinationChain]!.deliver({ recipient: route.recipient, token: route.outputToken.address, amount: BigInt(route.expectedOutput), orderId: route.order.orderId });
  c.relay.setStatus(route.quote.id, { status: 'success', inTxHashes: [record.source?.transactionHash], txHashes: [hash] });
}
async function drain(c: Chains, d: Awaited<ReturnType<typeof deployment>>, id: string, until: UniversalRecord['phase'], rounds = 8) {
  for (let i = 0; i < rounds; i++) {
    await due(d.db); await d.worker.drainOnce();
    const run = ok<UniversalRecord>(await d.call('status', id));
    if (run.phase === until) return run;
    c.mine();
  }
  return ok<UniversalRecord>(await d.call('status', id));
}

it('restarts observation of a lost approval response, distinguishes temporary RPC failure, and never broadcasts from recovery', async () => {
  const c = chains(), w = workflow('base', 'solana', c.wallet.publicKey), api = await deployment(c, EVM_OWNER);
  const r = ok<UniversalRecord>(await api.call('simulate', w, EVM_OWNER));
  ok(await api.call('review', r.id, r.review.commitment, w));
  const begun = ok<{ transaction: Parameters<EvmMock['wallet']['send']>[0] }>(await api.call('begin', r.id, EVM_OWNER, w));
  ok(await api.call('handoff', r.id)); ok(await api.call('report', r.id, { kind: 'UNKNOWN' }));
  const originalRpc = c.base.rpc;
  c.base.rpc = async () => { throw Error('PUBLIC_RPC_UNAVAILABLE'); };
  const unavailable = await deployment(c, EVM_OWNER);
  await due(unavailable.db); await unavailable.worker.drainOnce();
  const preserved = ok<UniversalRecord>(await unavailable.call('status', r.id));
  expect(preserved.attempts[0]?.state).toBe('SUBMISSION_RESULT_UNKNOWN');
  expect(preserved.observation).toMatchObject({ outcome: 'TEMPORARY_FAILURE', reason: 'PUBLIC_RPC_UNAVAILABLE' });
  c.base.rpc = originalRpc;
  const sent = c.base.wallet.send(begun.transaction, { mineNow: false });
  const restart = await deployment(c, EVM_OWNER);
  await due(restart.db); await restart.worker.drainOnce();
  const pending = ok<UniversalRecord>(await restart.call('status', r.id));
  expect(pending.attempts[0]).toMatchObject({ state: 'PENDING', transactionHash: sent.hash });
  await due(restart.db); await restart.worker.drainOnce();
  expect((await restart.call('begin', r.id, EVM_OWNER, w)).ok).toBe(false);
  sent.land(); await due(restart.db); await restart.worker.drainOnce();
  expect(ok<UniversalRecord>(await restart.call('status', r.id)).attempts[0]?.state).toBe('CONFIRMED');
  for (const d of [unavailable, restart]) expect(d.methods.filter(m => SEND.includes(m))).toEqual([]);
});

describe('BUILD-CROSSCHAIN-UNIVERSAL-001 universal router on durable cloud state (MOCKED chains)', () => {
  it('Solana → Base: Solana session owns the run, FloFi broadcasts the verified owner-signed bytes once, fresh workers reconcile both chains, evidence', async () => {
    const c = chains(), owner = c.wallet.publicKey, w = workflow('solana', 'base', '0x2222222222222222222222222222222222222222');
    const api1 = await deployment(c, owner);
    expect(ok<string>(await api1.call('mode'))).toBe('harness');
    const run = ok<UniversalRecord>(await api1.call('simulate', w, owner)), id = run.id;
    expect(run.owner).toBe(owner);
    ok(await api1.call('review', id, run.review.commitment, w));
    // Another wallet (an EVM session) can neither read nor continue the run.
    const stranger = await deployment(c, EVM_OWNER, { evidenceDir: api1.evidenceDir });
    expect(await stranger.call('status', id)).toMatchObject({ ok: false, code: 'RUN_OWNER_MISMATCH', correlationId: expect.stringMatching(/^[a-f0-9-]{36}$/) });
    const begun = ok<{ unsignedTransaction: string }>(await api1.call('begin', id, owner, w));
    const signed = c.wallet.sign(begun.unsignedTransaction);
    const submitted = ok<UniversalRecord>(await api1.call('submit', id, signed));
    // The same signed bytes again (a duplicate click, another tab) are never broadcast twice.
    const api1b = await deployment(c, owner, { evidenceDir: api1.evidenceDir });
    expect((await api1b.call('submit', id, signed)).ok).toBe(false);
    expect(api1.methods.filter(m => m === 'sendTransaction')).toHaveLength(1);
    expect(api1b.methods.filter(m => m === 'sendTransaction')).toHaveLength(0);
    c.solana.land(submitted.attempts.at(-1)!.transactionHash!);
    const worker1 = await deployment(c, owner, { evidenceDir: api1.evidenceDir });
    const inFlight = await drain(c, worker1, id, 'IN_FLIGHT');
    expect(inFlight).toMatchObject({ phase: 'IN_FLIGHT', verdict: 'PENDING', source: { final: true } });
    expect((await t.db.query(`SELECT needs_observation FROM execution_runs WHERE run_id = $1`, [id])).rows[0]).toEqual({ needs_observation: true });
    fill(c, inFlight);
    const worker2 = await deployment(c, owner, { evidenceDir: api1.evidenceDir });
    const final = await drain(c, worker2, id, 'RECONCILED');
    expect(final).toMatchObject({ phase: 'RECONCILED', verdict: 'RECONCILED', destination: { orderBound: true, final: true } });
    expect(final.evidence?.bundle).toMatchObject({ environment: 'MOCKED', outcome: 'RECONCILED' });
    await due(worker2.db); await worker2.worker.drainOnce();            // the outbox archives the Evidence Bundle
    for (const d of [worker1, worker2]) expect(d.methods.filter(m => SEND.includes(m))).toEqual([]);
    const projected = await t.db.query(`SELECT status, provenance, needs_observation, has_evidence, owner_account FROM execution_runs WHERE run_id = $1`, [id]);
    expect(projected.rows[0]).toEqual({ status: 'RECONCILED', provenance: 'MOCKED', needs_observation: false, has_evidence: true, owner_account: owner });
    expect(await (await deployment(c, owner, { tenantId: 'tenant-b' })).call('status', id)).toMatchObject({ ok: false });
  });
  it('Base → Solana: exact approval then deposit through the API; the browser closes before reporting; workers reconcile the Solana delivery', async () => {
    const c = chains(), recipient = solanaTestWallet().publicKey, w = workflow('base', 'solana', recipient);
    const api = await deployment(c, EVM_OWNER);
    const run = ok<UniversalRecord>(await api.call('simulate', w, EVM_OWNER)), id = run.id;
    ok(await api.call('review', id, run.review.commitment, w));
    type Begun = { attempt: { step: string }; transaction: Parameters<EvmMock['wallet']['send']>[0] };
    const approval = ok<Begun>(await api.call('begin', id, EVM_OWNER, w));
    expect(approval.attempt.step).toBe('APPROVAL');
    ok(await api.call('handoff', id));
    ok(await api.call('report', id, { kind: 'HASH', hash: c.base.wallet.send(approval.transaction).hash }));
    ok(await api.call('observe', id));
    const deposit = ok<Begun>(await api.call('begin', id, EVM_OWNER, w));
    expect(deposit.attempt.step).toBe('DEPOSIT');
    ok(await api.call('handoff', id));
    c.base.wallet.send(deposit.transaction);                           // never reported: the browser is gone
    const worker = await deployment(c, EVM_OWNER, { evidenceDir: api.evidenceDir });
    const confirmed = await drain(c, worker, id, 'SOURCE_CONFIRMED');
    expect(confirmed.source?.final).toBe(false);
    fill(c, confirmed);
    const rpc = c.solana.rpc;
    let failures = 0;
    c.solana.rpc = async (method, params) => {
      if (method === 'getTransaction') { failures++; throw new Error('SOLANA_RPC_ERROR', { cause: { code: -32015 } }); }
      return rpc(method, params);
    };
    const interrupted = await deployment(c, EVM_OWNER, { evidenceDir: api.evidenceDir });
    c.solana.rpc = rpc;
    // The same FILLED hint survives both reads. Only source finality changes on the second.
    await due(t.db); await interrupted.worker.drainOnce();
    expect(ok<UniversalRecord>(await api.call('status', id))).toMatchObject({ lastHint: { status: 'FILLED' }, source: { final: false } });
    c.mine();
    await due(t.db); await interrupted.worker.drainOnce();
    expect(failures).toBe(2);
    expect(ok<UniversalRecord>(await api.call('status', id))).toMatchObject({ phase: 'IN_FLIGHT', source: { final: true }, destination: null });
    expect(interrupted.methods.filter(m => SEND.includes(m))).toEqual([]);
    const final = await drain(c, worker, id, 'RECONCILED');
    await due(t.db); await worker.worker.drainOnce();
    expect(ok<UniversalRecord>(await api.call('status', id)).evidence).toEqual(final.evidence);
    expect(final).toMatchObject({ phase: 'RECONCILED', verdict: 'RECONCILED', destination: { recipient, final: true } });
    expect(worker.methods.filter(m => SEND.includes(m))).toEqual([]);
    const attempts = await t.db.query(`SELECT step, state, reconciled FROM execution_attempts WHERE run_id = $1 ORDER BY attempt_id`, [id]);
    expect(attempts.rows).toEqual([{ step: 'APPROVAL', state: 'CONFIRMED', reconciled: true }, { step: 'DEPOSIT', state: 'CONFIRMED', reconciled: true }]);
  });

  it('a delivery awaiting finality is observed again at the settlement cadence (not the long backoff) and reconciles with no owner action', async () => {
    const c = chains(), owner = c.wallet.publicKey, w = workflow('solana', 'base', '0x3333333333333333333333333333333333333333');
    // Its own tenant: the MOCKED fill hash is deterministic per chain instance, and a delivery already claimed by another run is (rightly) divergent.
    const api = await deployment(c, owner, { tenantId: 'tenant-b' });
    const run = ok<UniversalRecord>(await api.call('simulate', w, owner)), id = run.id;
    ok(await api.call('review', id, run.review.commitment, w));
    const begun = ok<{ unsignedTransaction: string }>(await api.call('begin', id, owner, w));
    const submitted = ok<UniversalRecord>(await api.call('submit', id, c.wallet.sign(begun.unsignedTransaction)));
    c.solana.land(submitted.attempts.at(-1)!.transactionHash!);
    const worker = await deployment(c, owner, { tenantId: 'tenant-b', evidenceDir: api.evidenceDir });
    fill(c, await drain(c, worker, id, 'IN_FLIGHT'));
    // The delivery has the depth FloFi asks for (one in the newest block is not written down yet), and its network is not final there.
    c.base.state.safeLag = 8; c.mine();
    // The run has already been observed many times (a long bridge, a slow source): the generic backoff would now wait ten minutes.
    await t.db.query(`UPDATE work_items SET deliveries = 12 WHERE run_id = $1 AND kind = 'reconcile' AND state = 'READY'`, [id]);
    await due(worker.db); await worker.worker.drainOnce();
    const observed = ok<UniversalRecord>(await worker.call('status', id));
    expect(observed).toMatchObject({ phase: 'DESTINATION_OBSERVED', verdict: 'PENDING', error: 'UNIVERSAL_AWAITING_FINALITY', destination: { final: false },
      observation: { outcome: 'DESTINATION_OBSERVED', reason: 'UNIVERSAL_AWAITING_FINALITY' } });
    const next = (await t.db.query(`SELECT extract(epoch FROM available_at - now())::float AS delay_s, last_error FROM work_items
      WHERE run_id = $1 AND kind = 'reconcile' AND state = 'READY'`, [id])).rows[0] as { delay_s: number; last_error: string };
    expect(next.last_error).toBe('UNIVERSAL_AWAITING_FINALITY');
    expect(next.delay_s).toBeGreaterThan(5);
    expect(next.delay_s).toBeLessThanOrEqual(18);                  // 15 s ±20 %, never the 480–720 s backoff of a twelfth delivery
    // The destination block becomes safe: the very next observation reconciles; no status request, wallet or signature is involved.
    c.base.state.safeLag = 1; c.mine();
    await due(worker.db); await worker.worker.drainOnce();
    expect(ok<UniversalRecord>(await worker.call('status', id))).toMatchObject({ phase: 'RECONCILED', verdict: 'RECONCILED', destination: { final: true } });
    expect(worker.methods.filter(m => SEND.includes(m))).toEqual([]);
  });

  it('BTC-NATIVE-001 Base → BTC: the browser closes after the deposit; the worker alone follows six Bitcoin confirmations, paced for Bitcoin blocks, and reconciles', async () => {
    const c = chains(), w = btcWorkflow();
    // Its own tenant: owner nonce claims are durable per tenant, and this fresh MOCKED Base chain restarts EVM_OWNER's nonces at 0, which the
    // Base → Solana run above already claimed in the default tenant (UNIVERSAL_OWNER_NONCE_IN_USE, rightly).
    const api = await deployment(c, EVM_OWNER, { tenantId: 'tenant-btc' });
    const run = ok<UniversalRecord>(await api.call('simulate', w, EVM_OWNER)), id = run.id;
    expect(run.review).toMatchObject({ recipient: BTC_RECIPIENT, recipientKind: 'EXPLICIT', route: { destinationChain: BITCOIN_MAINNET, outputToken: { kind: 'NATIVE', decimals: 8 } } });
    ok(await api.call('review', id, run.review.commitment, w));
    type Begun = { attempt: { step: string }; transaction: Parameters<EvmMock['wallet']['send']>[0] };
    const approval = ok<Begun>(await api.call('begin', id, EVM_OWNER, w));
    ok(await api.call('handoff', id));
    ok(await api.call('report', id, { kind: 'HASH', hash: c.base.wallet.send(approval.transaction).hash }));
    ok(await api.call('observe', id));
    const deposit = ok<Begun>(await api.call('begin', id, EVM_OWNER, w));
    expect(deposit.attempt.step).toBe('DEPOSIT');
    ok(await api.call('handoff', id));
    c.base.wallet.send(deposit.transaction);                           // never reported: the browser is gone
    const worker = await deployment(c, EVM_OWNER, { tenantId: 'tenant-btc', evidenceDir: api.evidenceDir });
    const inFlight = await drain(c, worker, id, 'IN_FLIGHT');
    expect(inFlight).toMatchObject({ phase: 'IN_FLIGHT', verdict: 'PENDING', destination: null });
    const route = inFlight.review.route;
    const txid = c.btc.fill({ recipient: route.recipient, amount: BigInt(route.expectedOutput), orderId: route.order.orderId });
    c.relay.setStatus(route.quote.id, { status: 'success', inTxHashes: [inFlight.source?.transactionHash], txHashes: [txid] });
    for (let confirmations = 0; confirmations < 6; confirmations++) {
      await due(worker.db); await worker.worker.drainOnce();
      // Never complete before six confirmations; no signature, no status request and no open page are involved.
      expect(ok<UniversalRecord>(await worker.call('status', id))).toMatchObject({ verdict: 'PENDING', destination: null, evidence: null, feeObligation: null,
        error: 'UNIVERSAL_BITCOIN_AWAITING_CONFIRMATIONS', bitcoinDelivery: { transactionHash: txid, confirmations, required: 6 } });
      const next = (await t.db.query(`SELECT extract(epoch FROM available_at - now())::float AS delay_s, last_error FROM work_items
        WHERE run_id = $1 AND kind = 'reconcile' AND state = 'READY'`, [id])).rows[0] as { delay_s: number; last_error: string };
      expect(next.last_error).toBe('UNIVERSAL_BITCOIN_AWAITING_CONFIRMATIONS');
      expect(next.delay_s).toBeGreaterThan(180);                    // ~4 minutes ±20 %: Bitcoin blocks, never a 15 s poll of the public indexers
      expect(next.delay_s).toBeLessThanOrEqual(290);
      c.btc.mine(1);
    }
    await due(worker.db); await worker.worker.drainOnce();
    const final = ok<UniversalRecord>(await worker.call('status', id));
    expect(final).toMatchObject({ phase: 'RECONCILED', verdict: 'RECONCILED', received: route.expectedOutput,
      destination: { chainId: BITCOIN_MAINNET, transactionHash: txid, recipient: BTC_RECIPIENT, token: 'native', orderBound: true, final: true },
      feeObligation: { status: 'OBLIGATED', rateBps: 80, feeAmount: '800000' } });
    expect(final.evidence?.bundle).toMatchObject({ environment: 'MOCKED', outcome: 'RECONCILED' });
    expect(worker.methods.filter(m => SEND.includes(m))).toEqual([]);
    const projected = await t.db.query(`SELECT status, needs_observation, has_evidence FROM execution_runs WHERE run_id = $1`, [id]);
    expect(projected.rows[0]).toEqual({ status: 'RECONCILED', needs_observation: false, has_evidence: true });
  });
});
