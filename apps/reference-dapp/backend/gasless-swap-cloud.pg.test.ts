// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-UFA-005 (P05): a 0x Gasless swap on the hosted runtime, on a real PostgreSQL. The record keeps 0x's own states; `execution_attempts` refuses five of them (SIGNING,
 * ABANDONED, SUBMITTED, REFUSED, FAILED), and the write that carries one fails whole. Everything outside is a double on loopback: the chain, 0x and the wallet (a disposable key).
 */
import { createServer, type Server } from 'node:http';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createCatalogSwapNode, type SemanticWorkflow } from '@defi-workflow-engine/workflow-contracts';
import { eip712 } from '@defi-workflow-engine/reference-compiler';
import type { CanonicalAsset } from '@defi-workflow-engine/action-registry';
import { createFilesystemEvidenceStore, createLogger, createPostgresWorkQueue, createWorker } from '@defi-workflow-engine/cloud-runtime';
import { createTestDatabase, type TestDatabase } from '../../../packages/cloud-runtime/test/pg-harness.ts';
import { createTestWallet, type TestWallet } from '../../../packages/reference-reconciler/test/test-wallet.ts';
import { asset, createRobinhoodMockChain, mockCatalogRuntime, officialCatalog, type RobinhoodMockChain } from '../src/server/robinhood-mainnet.test-harness.ts';
import { createZeroExDouble, MOCK_ZEROX_KEY, type ZeroExDouble } from '../src/server/zeroex-gasless/zeroex.test-harness.ts';
import type { PublicGaslessBegin, PublicRun } from '../src/server/public-testnet-service.ts';
import { canonicalRunLifecycle } from '../src/domain/canonical-execution-status.ts';
import { classifyRun } from '../src/admin/analytics/classify.ts';
import { createBackend, type FlowResult } from './app.ts';

// The double's contracts carry synthetic code, so the runtime is given their pins, as the service's own suites do. Everything else is the deployment's.
vi.mock('../src/server/robinhood-mainnet.ts', async original => {
  const real = await original<typeof import('../src/server/robinhood-mainnet.ts')>();
  return { ...real, robinhoodSwapRuntime: (...args: Parameters<typeof real.robinhoodSwapRuntime>) => ({ ...real.robinhoodSwapRuntime(...args), codePins: mockCatalogRuntime(officialCatalog()).codePins! }) };
});
const quiet = createLogger({ service: 'test', sink: () => undefined });
let t: TestDatabase, zeroEx: Server, url: string, chain: RobinhoodMockChain, zx: ZeroExDouble, usdg: CanonicalAsset, tsla: CanonicalAsset, owner: TestWallet, clock: number;

beforeAll(async () => {
  t = await createTestDatabase();
  // 0x's double, reached through FloFi's own transport as in a deployment.
  zeroEx = createServer((request, response) => void (async () => {
    const at = new URL(request.url!, 'http://127.0.0.1'), parts: Buffer[] = [];
    for await (const part of request) parts.push(part as Buffer);
    try {
      const answer = request.method === 'POST' ? await zx.http.post(at.pathname as never, JSON.parse(Buffer.concat(parts).toString()) as never) : await zx.http.get(at.pathname, Object.fromEntries(at.searchParams));
      response.writeHead(answer.status, { 'content-type': 'application/json' }).end(JSON.stringify(answer.body));
    } catch { response.destroy(); }
  })());
  await new Promise<void>(resolve => zeroEx.listen(0, '127.0.0.1', resolve));
  url = `http://127.0.0.1:${(zeroEx.address() as { port: number }).port}`;
});
afterAll(async () => { zeroEx?.close(); await t?.drop(); });
beforeEach(() => {
  clock = Date.now();
  vi.useFakeTimers({ toFake: ['Date'], now: clock });
  const catalog = officialCatalog();
  chain = createRobinhoodMockChain(catalog, { now: () => Date.now() });
  zx = createZeroExDouble(chain, { now: () => Date.now() });
  usdg = asset(catalog, 'USDG'); tsla = asset(catalog, 'TSLA'); owner = createTestWallet();
  chain.addPool(usdg.address!, tsla.address!, { fee: 3000, liquidity: 10n ** 20n, rate: { [usdg.address!]: 2_600_000_000_000_000_000_000_000_000n, [tsla.address!]: 384_000_000n } });
  chain.fund(usdg.address!, owner.address, 1_000_000_000n);
  chain.fundNative(owner.address, 0n);
  zx.script.permitTokens = new Set([usdg.address!]);
});
afterEach(() => { vi.useRealTimers(); });

const ok = <T>(result: FlowResult): T => { if (!result.ok) throw new Error(result.code); return result.value as T; };
const sign = (typed: eip712.TypedData | null) => typed ? owner.signDigest(eip712.hashTypedData(typed)) : null;
/** One process of the hosted API and its worker; nothing is shared between two of them but the database. */
async function deployment() {
  const db = t.open(4), holderId = `gasless-${Math.random().toString(16).slice(2, 8)}`;
  const env = { GRYLOO_ROBINHOOD_MAINNET_HARNESS: 'MOCKED_LOOPBACK_ONLY', FLOFI_ZEROX_GASLESS: 'enabled', FLOFI_ZEROX_API_KEY: MOCK_ZEROX_KEY, FLOFI_ZEROX_API_URL: url };
  const backend = createBackend({ db, env, logger: quiet, tenantId: 'default', holderId, evidenceStore: createFilesystemEvidenceStore(await mkdtemp(join(tmpdir(), 'flofi-gasless-'))),
    rpc: { 'robinhood-swap': zx.rpc }, catalog: async () => officialCatalog() });
  const worker = createWorker({ queue: createPostgresWorkQueue({ db, ownerId: holderId }), handlers: backend.handlers, logger: quiet, workerId: holderId, concurrency: 2 });
  return { call: (method: string, ...args: unknown[]) => backend.callFlow('robinhood-swap', method, args),
    async work() { await db.query(`UPDATE work_items SET available_at = now() WHERE state = 'READY'`); await worker.drainOnce(); } };
}
const workflow = (): SemanticWorkflow => {
  const ref = (a: CanonicalAsset) => ({ chain: a.chain, address: a.address!, decimals: a.decimals, officialId: a.stock?.officialId ?? null });
  return { schemaVersion: '1.0.0', workflowId: 'gasless', revision: 1, resourceEdges: [], nodes: [createCatalogSwapNode('node-002', { chain: 'eip155:4663', amount: '100000000', slippageBps: 50, input: ref(usdg), output: ref(tsla) })] };
};
async function begun(d: Awaited<ReturnType<typeof deployment>>) {
  const run = ok<PublicRun>(await d.call('prepare', workflow(), owner.address)), id = run.quote.executionId;
  expect(run.quote.gas?.mechanism).toBe('ZEROX_GASLESS_SWAP');
  ok(await d.call('review', id, run.quote.manifestHash));
  const begin = ok<PublicGaslessBegin>(await d.call('beginGasless', id, owner.address));
  return { id, attemptId: begin.attempt.attemptId, submit: () => d.call('submitGasless', id, begin.attempt.attemptId, { approval: sign(begin.approval), trade: sign(begin.trade) }) };
}
/** What the database says, and what the two readers of it (the owner's history and Admin) make of it. */
async function recorded(id: string) {
  const run = (await t.db.query<{ status: string; code: string | null; observing: boolean; evidence: boolean }>(
    `SELECT status, error_code AS code, needs_observation AS observing, has_evidence AS evidence FROM execution_runs WHERE run_id = $1`, [id])).rows[0]!;
  const attempts = (await t.db.query<{ step: string; state: string; hash: string | null; reconciled: boolean }>(
    `SELECT step, state, transaction_hash AS hash, reconciled FROM execution_attempts WHERE run_id = $1 ORDER BY created_at, attempt_id`, [id])).rows;
  const facts = { status: run.status, errorCode: run.code, needsObservation: run.observing, hasEvidence: run.evidence };
  return { ...run, attempts, says: canonicalRunLifecycle({ ...facts, attempts: attempts.map(a => ({ ...a, transactionHash: a.hash })) }).status,
    counted: classifyRun({ ...facts, flow: 'robinhood-swap', attentionRequired: false, journalAuthorized: false, attempts: attempts.map(a => ({ step: a.step, state: a.state, hash: a.hash !== null })) } as never).outcome };
}
const latest = async (d: Awaited<ReturnType<typeof deployment>>, id: string) => ok<PublicRun>(await d.call('status', id)).gasless!.at(-1)!;

describe('a gasless swap is recorded from the wallet request to its reconciliation', () => {
  it('is asked, sent and reconciled by a worker of another process', async () => {
    const d = await deployment(), swap = await begun(d);
    expect(await recorded(swap.id)).toMatchObject({ status: 'PREPARED', observing: false, attempts: [{ step: 'SWAP', state: 'PREPARED', hash: null }], says: 'AUTHORIZATION_PENDING', counted: 'NOT_STARTED' });
    zx.script.settle = false;
    ok(await swap.submit());
    expect(await latest(d, swap.id)).toMatchObject({ state: 'SUBMITTED' });
    expect(await recorded(swap.id)).toMatchObject({ status: 'PENDING', observing: true, attempts: [{ state: 'PENDING', hash: null }], says: 'SUBMITTED', counted: 'IN_PROGRESS' });
    const settlement = zx.settle(zx.submitted[0]!), other = await deployment();
    await other.work();
    expect(await recorded(swap.id)).toMatchObject({ status: 'RECONCILED', code: null, observing: false, evidence: true, attempts: [{ state: 'CONFIRMED', hash: settlement, reconciled: true }], says: 'RECONCILED', counted: 'COMPLETED' });
    expect(zx.calls.filter(call => call.method === 'POST')).toHaveLength(1);
  });

  it('keeps a trade whose answer was lost, never sends it again, and finds what became of it', async () => {
    const d = await deployment(), swap = await begun(d);
    zx.script.submit = 'timeout';
    ok(await swap.submit());
    expect(await recorded(swap.id)).toMatchObject({ status: 'UNKNOWN', observing: true, attempts: [{ state: 'UNKNOWN', hash: null }], says: 'INCONCLUSIVE', counted: 'IN_PROGRESS' });
    expect(await swap.submit()).toMatchObject({ ok: false });
    expect(await d.call('beginGasless', swap.id, owner.address)).toMatchObject({ ok: false, code: 'ATTEMPT_ALREADY_ACTIVE' });
    await (await deployment()).work();
    expect(await recorded(swap.id)).toMatchObject({ status: 'RECONCILED', attempts: [{ state: 'CONFIRMED', reconciled: true }] });
    expect(zx.calls.filter(call => call.method === 'POST')).toHaveLength(1);
  });

  it('a transaction that reverted before another one settled the same trade does not keep the settlement out', async () => {
    const d = await deployment(), swap = await begun(d);
    zx.script.revert = true;
    ok(await swap.submit());
    const reverted = zx.settlements.get(zx.submitted[0]!)!;
    ok(await d.call('observe', swap.id));
    expect(await latest(d, swap.id)).toMatchObject({ state: 'FAILED', final: false, txHash: reverted });
    // Not final: the signature can still be used until its deadline, so its result is unknown and no hash is claimed yet.
    expect(await recorded(swap.id)).toMatchObject({ status: 'UNKNOWN', code: null, observing: true, attempts: [{ state: 'UNKNOWN', hash: null }], says: 'INCONCLUSIVE', counted: 'IN_PROGRESS' });
    zx.script.revert = false;
    const settlement = zx.settle(zx.submitted[0]!);
    expect(settlement).not.toBe(reverted);
    await (await deployment()).work();
    expect(await recorded(swap.id)).toMatchObject({ status: 'RECONCILED', attempts: [{ state: 'CONFIRMED', hash: settlement, reconciled: true }] });
  });
});

describe('a gasless swap that does not happen is recorded as what it is', () => {
  const past = () => vi.setSystemTime(Date.now() + 3_600_000);

  it('a reverted trade is final once its signature expired, with its transaction', async () => {
    const d = await deployment(), swap = await begun(d);
    zx.script.revert = true;
    ok(await swap.submit());
    past();
    ok(await d.call('observe', swap.id));
    expect(await recorded(swap.id)).toMatchObject({ status: 'FAILED', code: 'ZEROX_TRADE_REVERTED', observing: false, attempts: [{ state: 'REVERTED', hash: zx.settlements.get(zx.submitted[0]!) }], says: 'FAILED', counted: 'FAILED' });
  });

  it('a trade nobody executed is final once its signature expired, and says nothing was sent', async () => {
    const d = await deployment(), swap = await begun(d);
    zx.script.settle = false;
    ok(await swap.submit());
    past();
    ok(await d.call('observe', swap.id));
    expect(await recorded(swap.id)).toMatchObject({ status: 'FAILED', code: 'ZEROX_TRADE_NOT_EXECUTED', observing: false, attempts: [{ state: 'EXPIRED', hash: null }], says: 'FAILED', counted: 'NOT_EXECUTED' });
  });

  it.each([['REJECTED', 'REJECTED'], ['ABANDONED', 'CANCELLED']] as const)('a prompt that ended %s', async (kind, state) => {
    const d = await deployment(), swap = await begun(d);
    ok(await d.call('reportGasless', swap.id, swap.attemptId, { kind }));
    expect(await recorded(swap.id)).toMatchObject({ status: state, observing: false, attempts: [{ state, hash: null }], says: 'REJECTED', counted: 'NOT_EXECUTED' });
    // It can be asked again, and the first prompt stays in the record.
    const again = ok<PublicGaslessBegin>(await d.call('beginGasless', swap.id, owner.address));
    expect(again.attempt.attemptId).not.toBe(swap.attemptId);
    expect((await recorded(swap.id)).attempts.map(a => a.state)).toEqual([state, 'PREPARED']);
  });

  it('a swap the wallet sends itself after a declined prompt is recorded as that swap, not as the prompt', async () => {
    const d = await deployment(), swap = await begun(d);
    ok(await d.call('reportGasless', swap.id, swap.attemptId, { kind: 'REJECTED' }));
    vi.setSystemTime(Date.now() + 1_000); chain.fundNative(owner.address, 10n ** 18n);
    // Its ETH covers the swap now, so asking again presents that one for a new review.
    expect(await d.call('beginGasless', swap.id, owner.address)).toMatchObject({ ok: false });
    const again = ok<PublicRun>(await d.call('status', swap.id)); expect(again.quote.gas?.mechanism).toBe('NATIVE_WALLET_GAS');
    ok(await d.call('review', swap.id, again.quote.manifestHash));
    const asked = ok<{ attempt: { attemptId: string } }>(await d.call('begin', swap.id, owner.address));
    expect(await recorded(swap.id)).toMatchObject({ status: 'PREPARED', attempts: [{ state: 'REJECTED' }, { state: 'PREPARED' }], says: 'AUTHORIZATION_PENDING' });
    ok(await d.call('report', swap.id, asked.attempt.attemptId, { kind: 'UNKNOWN' }));
    expect(await recorded(swap.id)).toMatchObject({ status: 'UNKNOWN', attempts: [{ state: 'REJECTED' }, { state: 'UNKNOWN' }] });
  });

  it('a trade 0x refused asks for a new review', async () => {
    const d = await deployment(), swap = await begun(d);
    zx.script.submit = { status: 400, name: 'INVALID_SIGNATURE' };
    expect(await swap.submit()).toMatchObject({ ok: false });
    expect(await latest(d, swap.id)).toMatchObject({ state: 'REFUSED' });
    expect(await recorded(swap.id)).toMatchObject({ status: 'REJECTED', observing: false, attempts: [{ state: 'REJECTED', hash: null }], says: 'REJECTED', counted: 'NOT_EXECUTED' });
  });
});
