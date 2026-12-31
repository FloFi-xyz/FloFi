// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-EXECUTION-RECONCILIATION-003 (P03, P05, P07): a confirmed Base transfer of a MetaMask Smart Account whose observation budget ran out, end to
 * end on PostgreSQL with the real backend, transfer flow, worker loop and sweeper.
 *
 * Production (2026-12-09 … 2026-12-24), sanitized: the receipt was final within seconds, the provider refused every log query, three work items spent 500
 * deliveries each, and the run then waited for an operator for good, although other providers of the same deployment answered. MOCKED Base double and
 * providers; synthetic wallets and amounts; no network, no key, no transaction.
 */
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createFilesystemEvidenceStore, createPostgresWorkQueue, createWorker, sweep, type Logger } from '@defi-workflow-engine/cloud-runtime';
import { createTokenTransferNode, type SemanticWorkflow } from '@defi-workflow-engine/workflow-contracts';
import { createTestDatabase, type TestDatabase } from '../../../packages/cloud-runtime/test/pg-harness.ts';
import { baseAsset, baseCatalog } from '../src/server/base-mainnet.test-harness.ts';
import { withLogFailover } from '../src/server/log-scan-rpc.ts';
import type { Rpc } from '../src/server/public-testnet-service.ts';
import { createRobinhoodMockChain, MOCK_DELEGATOR_IMPL } from '../src/server/robinhood-mainnet.test-harness.ts';
import { createBackend } from './app.ts';

const FLOW = 'base-mainnet-transfer', owner = '0x' + '4b'.repeat(20), recipient = '0x' + '90'.repeat(20);
let t: TestDatabase | null = null;
afterEach(async () => { await t?.drop(); t = null; });

async function setup() {
  t = await createTestDatabase();
  const db = t.db, catalog = baseCatalog(), chain = createRobinhoodMockChain(catalog, { now: Date.now, network: 'base' }), usdc = baseAsset(catalog, 'USDC');
  chain.fundNative(owner, 10n ** 16n); chain.fund(usdc.address!, owner, 1_000_000n);
  chain.state.codeOverride.set(owner, '0xef0100' + MOCK_DELEGATOR_IMPL.slice(2));
  const asked = { primary: 0, archive: 0 }, archive = { cap: 2_000 }, lines: { event: string; [key: string]: unknown }[] = [];
  const head = async () => Number(BigInt(String(await chain.rpc('eth_blockNumber', []))));
  /** The network's own provider: every read but the logs. */
  const primary: Rpc = async (method, params) => {
    if (method === 'eth_getLogs') { asked.primary++; throw Object.assign(new Error('PUBLIC_RPC_UNAVAILABLE'), { rpcErrorCode: -32011 }); }
    return method === 'eth_getBlockByNumber' && params[0] === 'finalized' ? chain.rpc(method, ['0x' + (await head() - 5).toString(16), false]) : chain.rpc(method, params);
  };
  const other: Rpc = async (method, params) => {
    if (method !== 'eth_getLogs') return chain.rpc(method, params);
    asked.archive++;
    const { fromBlock, toBlock } = params[0] as { fromBlock: string; toBlock: string };
    if (Number(BigInt(toBlock) - BigInt(fromBlock)) + 1 > archive.cap) throw Object.assign(new Error('PUBLIC_RPC_UNAVAILABLE'), { rpcErrorCode: -32600, rpcRangeRefused: true });
    return chain.rpc(method, params);
  };
  const log = (event: string, fields?: object) => { lines.push({ event, ...fields }); };
  const logger: Logger = { info: log, warn: log, error: log, child: () => logger } as unknown as Logger;
  /** One worker process: its own backend and memory, over the shared database. `providers`: what its deployment configures besides the primary. */
  const worker = async (providers: readonly Rpc[]) => {
    const backend = createBackend({ db, env: { GRYLOO_BASE_MAINNET: 'live', GRYLOO_BASE_OWNER_EXECUTION: 'MAINNET_OWNER_APPROVED' }, logger, tenantId: 'default', holderId: 'w',
      evidenceStore: createFilesystemEvidenceStore(await mkdtemp(join(tmpdir(), 'flofi-ex-'))), rpc: { [FLOW]: withLogFailover(primary, providers, 8453) }, catalog: async () => catalog } as never);
    const queue = createPostgresWorkQueue({ db, ownerId: 'w' }), loop = createWorker({ queue, handlers: backend.handlers, logger, workerId: 'w', concurrency: 1 });
    const pass = async () => { await db.query(`UPDATE work_items SET available_at = now() WHERE state = 'READY'`); return loop.drainOnce(); };
    return { backend, pass };
  };
  const run = async () => (await db.query<{ status: string; error_code: string | null; needs_observation: boolean; attention_required: boolean; has_evidence: boolean }>(
    'SELECT status, error_code, needs_observation, attention_required, has_evidence FROM execution_runs')).rows[0]!;
  const items = async () => (await db.query<{ kind: string; state: string; deliveries: number; delay: number }>(
    `SELECT kind, state, deliveries, extract(epoch FROM available_at - now())::int AS delay FROM work_items ORDER BY id`)).rows;
  return { db, chain, usdc, asked, archive, lines, worker, other, run, items };
}
type Setup = Awaited<ReturnType<typeof setup>>;
/** The owner's page, up to the reported hash; the transaction is confirmed at once. */
async function confirmedTransfer(s: Setup) {
  const workflow: SemanticWorkflow = { schemaVersion: '1.0.0', workflowId: 'workflow-exhausted', revision: 1, resourceEdges: [],
    nodes: [createTokenTransferNode('node-002', { chain: 'eip155:8453', amount: '250000', recipient, token: { address: s.usdc.address!, decimals: 6, officialId: null } })] };
  const page = (await s.worker([])).backend.service(FLOW as never, 'default');
  const simulated = await page.call('simulate', [workflow, owner]) as { id: string; review: { commitment: string } };
  await page.call('review', [simulated.id, simulated.review.commitment, workflow]);
  const { transaction } = await page.call('begin', [simulated.id, owner, workflow]) as { transaction: Parameters<Setup['chain']['apply']>[0] };
  await page.call('handoff', [simulated.id]);
  const hash = s.chain.apply(transaction);
  await page.call('report', [simulated.id, { kind: 'HASH', hash }]);
  s.chain.mine(5);
  return { id: simulated.id, hash, sent: s.chain.balance(s.usdc.address!, recipient) };
}

describe('BUILD-FLOFI-EXECUTION-RECONCILIATION-003: a transfer whose checks ran out is reconciled by the worker alone', () => {
  it('stopped, flagged and forgotten; after the pause, with a provider that answers, it goes on, reconciles, archives its evidence and lowers its flag', async () => {
    const s = await setup(), { id, hash, sent } = await confirmedTransfer(s);
    const before = await s.worker([]);
    await before.pass(); await before.pass();
    expect(await s.run()).toMatchObject({ status: 'PENDING', error_code: 'TRANSFER_RELAY_SCAN_UNAVAILABLE', needs_observation: true });
    await s.db.query(`UPDATE work_items SET deliveries = 500 WHERE kind = 'reconcile' AND state = 'READY'`);
    await before.pass();
    expect(await s.run()).toMatchObject({ status: 'PENDING', needs_observation: true, attention_required: true, has_evidence: false });
    expect(await s.items()).toMatchObject([{ kind: 'reconcile', state: 'DEAD' }]);
    // Weeks go by: more blocks than one observation may read.
    s.chain.mine(900_000); s.archive.cap = 2_000;
    await sweep(s.db);
    expect(await s.items()).toHaveLength(1);
    await s.db.query(`UPDATE work_items SET completed_at = now() - interval '7 hours'`);
    await sweep(s.db);
    const after = await s.worker([s.other]);
    expect(await after.pass()).toBe(1);
    // Still pending, but further: the prefix is in the journal, and the next look is seconds away although the item and the run are old.
    expect(await s.run()).toMatchObject({ status: 'PENDING', error_code: 'TRANSFER_RELAYED_EXECUTION_PENDING' });
    const kept = (await after.backend.service(FLOW as never, 'default', true).load(id) as { relayCleanScan?: { through: number; from: number } }).relayCleanScan!;
    expect(kept.through - kept.from).toBeGreaterThan(20_000);
    expect((await s.items()).at(-1)).toMatchObject({ kind: 'reconcile', state: 'READY' });
    expect((await s.items()).at(-1)!.delay).toBeLessThanOrEqual(20);
    // A restart (a deploy) goes on from the journal, never from the prepared block.
    const restarted = await s.worker([s.other]), read = s.asked.archive;
    for (let i = 0; i < 4 && (await s.run()).needs_observation; i++) await restarted.pass();
    expect(s.asked.archive - read).toBeLessThan(500);
    await restarted.pass();
    expect(await s.run()).toEqual({ status: 'RECONCILED', error_code: null, needs_observation: false, attention_required: false, has_evidence: true });
    const record = await restarted.backend.service(FLOW as never, 'default', true).load(id) as { attempt: { transactionHash: string; reconciled: boolean }; evidence: { bundle: { outcome: string } } };
    expect(record).toMatchObject({ attempt: { transactionHash: hash, reconciled: true }, evidence: { bundle: { outcome: 'RECONCILED' } } });
    // Read-only: the one transfer, never a second.
    expect(s.chain.balance(s.usdc.address!, recipient)).toBe(sent);
    expect(s.lines.map(l => l.event)).toEqual(expect.arrayContaining(['reconcile.settled', 'evidence.attention_released']));
    // The stopped item stays as history.
    expect((await s.items()).filter(i => i.kind === 'reconcile').map(i => i.state)).toEqual(['DEAD', 'DONE']);
  }, 120_000);
  it('while no provider answers it stays unknown and flagged, and is asked less and less', async () => {
    const s = await setup(); await confirmedTransfer(s);
    const w = await s.worker([]);
    await w.pass(); await w.pass();
    await s.db.query(`UPDATE execution_runs SET updated_at = now() - interval '30 hours'`);
    await s.db.query(`UPDATE work_items SET deliveries = 20, created_at = now() - interval '30 hours'`);
    await w.pass();
    expect(await s.run()).toMatchObject({ status: 'PENDING', error_code: 'TRANSFER_RELAY_SCAN_UNAVAILABLE', needs_observation: true, has_evidence: false });
    expect((await s.items()).at(-1)!.delay).toBeGreaterThan(45 * 60);
    expect(s.lines.filter(l => l.event === 'reconcile.observed').at(-1)).toMatchObject({ still_pending: true, quiet_ms: expect.any(Number), observation_ms: expect.any(Number) });
    expect(s.lines.filter(l => l.event === 'reconcile.transfer_wait').at(-1)).toMatchObject({ proposed_delay_ms: expect.any(Number), observation_reason: expect.any(String) });
  }, 120_000);
});
