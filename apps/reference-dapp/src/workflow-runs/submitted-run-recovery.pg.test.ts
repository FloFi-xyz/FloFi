// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-EXECUTION-RECONCILIATION-003 (P01, P02): a swap of a CATALOG token and an Across bridge the owner's wallet sent as one batch, when the
 * process that observes it is not the one that prepared it.
 *
 * Production (2026-12-23), sanitized: WBTC → USDC → Across in one wallet batch on Arbitrum One. The process that served the owner's page held the
 * network's official asset catalog and recorded the swap. The worker did not: it composed the run's workflow again only to know HOW to record what the
 * chain had already decided, got ASSET_CATALOG_UNAVAILABLE, and moved the run to ATTENTION (WORKFLOW_RUN_STALE) on every pass, although the bridge had
 * been filled one second after its deposit. The observed fill was lost each time as well.
 *
 * Real approval service, store, runner and worker loop on a disposable loopback PostgreSQL; MOCKED chain and Across doubles; synthetic wallets, ids and
 * amounts. `worker()` loads the run worker in its own module graph (`vi.resetModules`), so it starts without any official catalog, as another process does.
 */
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CROSSCHAIN_ROUTER_ARBITRUM_BASE as P, parseArbitrumTokenList } from '@defi-workflow-engine/action-registry';
import { createPostgresWorkQueue, createWorker, type Logger } from '@defi-workflow-engine/cloud-runtime';
import { createTestDatabase, type TestDatabase } from '../../../../packages/cloud-runtime/test/pg-harness.ts';
import { registerNetworkCatalog } from '../domain/asset-catalogs.ts';
import { ARBITRUM_MAINNET_SWAP, BASE_MAINNET_SWAP } from '../domain/public-testnet-swap.ts';
import { claimApproval, workflowRunStatus } from '../platform/index.ts';
import { workflowRunUserFundedAuthorize, workflowRunUserFundedPrepare, workflowRunUserFundedReport, workflowRunUserFundedStart } from '../platform/approve.ts';
import { ownedRun } from '../platform/workflow-run-approvals.ts';
import { ACROSS_DOUBLE_SPOKE_CODE, acrossDouble } from '../delegation/harness/across-double.ts';
import { createEvmDouble } from '../delegation/harness/evm-double.ts';
import type { AcrossDepositUserCall } from '../user-funded/bridge-calls.ts';
import { bridgeProgressOf, observeBridgeDelivery } from '../user-funded/bridge-delivery.ts';
import type { ChainTransport } from '../delegation/chains.ts';
import { evmCallsOf, type EvmGroupCalls } from '../user-funded/evm-calls.ts';
import { WORKFLOW_RUN_ADVANCE_KIND } from './state-machine.ts';
import { surfacesOf } from './surface-parity.test-harness.ts';
import { workflowRunHarness } from './workflow-run.test-harness.ts';

const ARB = 'eip155:42161', BASE = 'eip155:8453', ROUTE = `${ARB}>${BASE}`;
const FIXTURE = readFileSync(new URL('../../../../packages/action-registry/test/fixtures/arbitrum-token-list-fixture.json', import.meta.url), 'utf8');
const LISTED = '2026-10-11T22:06:20.000Z';
const WBTC = (JSON.parse(FIXTURE) as { tokens: { symbol: string; address: string }[] }).tokens.find(t => t.symbol === 'WBTC')!.address.toLowerCase();
/** The official list after its publisher removed WBTC: a valid catalog that can no longer compose the run's workflow. */
const DELISTED = JSON.stringify({ ...JSON.parse(FIXTURE) as object, tokens: (JSON.parse(FIXTURE) as { tokens: { symbol: string }[] }).tokens.filter(t => t.symbol !== 'WBTC') });
const USDC = ARBITRUM_MAINNET_SWAP.usdc.toLowerCase(), B_USDC = BASE_MAINNET_SWAP.usdc.toLowerCase();
const METAMASK = { eip155: { wallet: 'INJECTED', atomic: { [ARB]: 'supported', [BASE]: 'supported' }, typedData: true } };
const WORKFLOW = { version: 2, steps: [
  { action: 'swap', network: 'arbitrum-one', inputAsset: 'WBTC', outputAsset: 'USDC', amount: '0.00003', slippageBps: 100 },
  { action: 'bridge', sourceNetwork: 'arbitrum-one', destinationNetwork: 'base', asset: 'USDC', amount: '2.3', routing: 'auto', slippageBps: 100 }], bindings: [{ step: 1, amountFrom: 0 }] };
type Batch = { group: EvmGroupCalls; request: { id: string } };

/** The owner's page, up to the reported wallet batch: this process holds the official catalog, as the API does once a page asked for it. */
async function sent(db: TestDatabase['db']) {
  registerNetworkCatalog(parseArbitrumTokenList(FIXTURE, LISTED));
  let clock: () => Date = () => new Date();
  const now = () => Math.floor(clock().getTime() / 1000);
  const arb = createEvmDouble(42161, now, { profile: { ...ARBITRUM_MAINNET_SWAP, weth: WBTC }, across: { spokePool: P.source.spokePool, token: P.source.token,
    code: ACROSS_DOUBLE_SPOKE_CODE, role: 'origin' } });
  arb.control.setDecimals(WBTC, 8); arb.control.setPrice(1_300n);
  const base = createEvmDouble(8453, now, { profile: BASE_MAINNET_SWAP, across: { spokePool: P.destination.spokePool, token: P.destination.token, code: ACROSS_DOUBLE_SPOKE_CODE,
    role: 'destination' } });
  const across = acrossDouble(P, now), faults: { base: boolean; range: number | null; burst: number | null } = { base: false, range: null, burst: null };
  const ranges: number[] = [];
  const baseReads: typeof base.rpc = (method, params) => {
    if (faults.base) return Promise.reject(new Error('DELEGATION_RPC_UNAVAILABLE'));
    if (method === 'eth_getLogs' && faults.range !== null) {
      const { fromBlock, toBlock } = params[0] as { fromBlock: string; toBlock: string }, blocks = Number(BigInt(toBlock) - BigInt(fromBlock)) + 1;
      ranges.push(blocks);
      // A provider that answers narrow ranges only, as its transport reports it (`public-testnet-rpc.ts`).
      // And only so many of them in a row, as a rate limit does.
      if (faults.burst !== null && blocks <= faults.range && ranges.filter(n => n <= faults.range!).length % faults.burst === 0) return Promise.reject(new Error('PUBLIC_RPC_UNAVAILABLE'));
      if (blocks > faults.range) return Promise.reject(Object.assign(new Error('PUBLIC_RPC_UNAVAILABLE'), { rpcErrorCode: -32600, rpcRangeRefused: true }));
    }
    return base.rpc(method, params);
  };
  const h = await workflowRunHarness(db, { flows: ['arbitrum-swap', 'crosschain-router-arbitrum-to-base'] as never, policyEnv: { FLOFI_MCP_HANDOFF_MAINNET_NETWORKS: 'arbitrum-one,base' },
    userFundedChains: [ARB, BASE], userFundedRpc: c => c === ARB ? arb.rpc : c === BASE ? baseReads : null,
    across: { routes: [ROUTE], route: (s, d) => s === ARB && d === BASE ? across.route : null } });
  clock = h.d.now;
  const owner = h.d.evmOwner.address.toLowerCase(), wallets = [h.evm, h.sol];
  arb.control.fundToken(owner, WBTC, 10n ** 8n); arb.control.fundNative(owner, 10n ** 17n);
  const approval = await h.request(WORKFLOW);
  await claimApproval(h.surface, approval.secret, wallets, true, h.d.now());
  await workflowRunUserFundedStart(h.surface, approval.approvalId, wallets, METAMASK);
  const p = (await workflowRunUserFundedPrepare(h.surface, approval.approvalId, wallets, 0)).prepared as unknown as Batch;
  const hash = arb.control.walletBatch(owner, evmCallsOf(p.group));
  await workflowRunUserFundedAuthorize(h.surface, approval.approvalId, wallets, 0, { kind: 'EVM_WALLET_BATCH', batchId: p.request.id });
  await workflowRunUserFundedReport(h.surface, approval.approvalId, wallets, 0, [hash]);
  const runId = (await ownedRun(h.runs, approval.approvalId, wallets)).runId;
  const deposit = p.group.calls.find(c => c.kind === 'ACROSS_DEPOSIT') as AcrossDepositUserCall;
  const fill = () => base.control.acrossFill({ originChainId: 42161n, depositId: 7n, depositor: owner, recipient: owner, inputToken: deposit.inputToken,
    inputAmount: BigInt(deposit.inputAmount), outputAmount: BigInt(deposit.outputAmount), fillDeadline: deposit.fillDeadline });
  return { db, h, arb, base, across, owner, wallets, approval, p, hash, runId, deposit, fill, faults, ranges };
}
type Sent = Awaited<ReturnType<typeof sent>>;

const silent: Logger = { info: () => undefined, warn: () => undefined, error: () => undefined, child: () => silent } as unknown as Logger;
/**
 * The Railway worker: another process. `source`: the official token list its catalog loader reads when asked ('DOWN': the source does not answer).
 * One call drains what is due, as a worker started after a deploy does.
 */
async function worker(s: Sent, source: string | 'DOWN') {
  vi.resetModules();
  const [{ workflowRunHandlers }, catalogs] = await Promise.all([import('./worker.ts'), import('../domain/asset-catalogs.ts')]);
  expect(catalogs.officialCatalogLoaded(ARB)).toBe(false);
  let loads = 0;
  const log: { event: string; [key: string]: unknown }[] = [];
  const runtime = { ...s.h.flows.runtime, prepareCatalogs: async () => {
    loads++;
    if (source === 'DOWN') return false;
    catalogs.registerNetworkCatalog(parseArbitrumTokenList(source, LISTED));
    return true;
  } };
  const queue = createPostgresWorkQueue({ db: s.db, ownerId: 'another-process', tenantId: s.h.d.tenantId });
  const handlers = workflowRunHandlers({ store: s.h.store, runtime, delegation: s.h.d.store, policyFor: () => null, now: s.h.d.now,
    log: (event: string, fields: Readonly<Record<string, unknown>>) => { log.push({ event, ...fields }); }, userFunded: s.h.runs.userFunded ?? null } as never);
  const loop = createWorker({ queue: { ...queue, claim: limit => queue.claim(limit, [WORKFLOW_RUN_ADVANCE_KIND]) }, handlers, logger: silent, workerId: 'another-process' });
  await s.h.store.advanceLater(s.runId);
  while (await loop.drainOnce() > 0) { /* what is due now */ }
  return { log, loads: () => loads };
}

afterEach(() => { vi.resetModules(); });
/** What the owner's page shows, and what the store holds, of a run that ended well: both steps, the fill, one source transaction, nothing asked again. */
async function expectCompleted(s: Sent, fillHash: string) {
  expect(await s.h.store.byId(s.runId)).toMatchObject({ state: 'COMPLETED', code: null });
  const steps = await s.h.store.steps(s.runId), [group] = await s.h.store.groups(s.runId);
  expect(steps.map(x => [x.state, x.code])).toEqual([['RECONCILED', null], ['RECONCILED', null]]);
  expect(steps[0]!.outcome).toMatchObject({ spent: [{ asset: `${ARB}/erc20:${WBTC}`, amount: '3000' }], received: [{ asset: `${ARB}/erc20:${USDC}` }] });
  expect(steps[1]!.outcome).toMatchObject({ kind: 'USER_FUNDED_GROUP', spent: [{ asset: `${ARB}/erc20:${USDC}`, amount: s.deposit.inputAmount }],
    received: [{ asset: `${BASE}/erc20:${B_USDC}`, amount: s.deposit.outputAmount }], transactions: [{ chain: ARB, hash: s.hash }, { chain: BASE, hash: fillHash }] });
  // What the bridge was signed to spend of the swap's delivery stays recorded: a later consumer of that delivery is funded only by what is left.
  expect(steps[1]!.bound).toMatchObject({ amountFrom: 0, used: s.deposit.inputAmount, asset: { chainId: ARB, address: USDC, decimals: 6 } });
  expect(steps[1]!.strategy).toMatchObject({ action: 'bridge', asset: 'USDC', amount: (Number(s.deposit.inputAmount) / 1e6).toString() });
  expect(group).toMatchObject({ state: 'RECONCILED', code: null, outcome: { bridge: { state: 'DELIVERED', fill: { transactionHash: fillHash } } } });
  const { run } = (await workflowRunStatus(s.h.surface, s.approval.approvalId, s.wallets)).view.workflowRun!;
  expect(run).toMatchObject({ state: 'COMPLETED', nextAction: 'NONE' });
  // Read-only recovery: one quote, one deposit, and nothing sent by FloFi on either chain.
  expect(s.across.controls.quotes).toBe(1);
  expect(s.arb.control.sends() + s.base.control.sends()).toBe(0);
  await expect(workflowRunUserFundedPrepare(s.h.surface, s.approval.approvalId, s.wallets, 0)).rejects.toThrow(/WORKFLOW_RUN_(COMPLETED|GROUP_RECONCILED)/);
}
const withDatabase = (run: (db: TestDatabase['db']) => Promise<void>) => async () => {
  const t = await createTestDatabase();
  try { await run(t.db); } finally { await t.drop(); }
};

describe('BUILD-FLOFI-EXECUTION-RECONCILIATION-003: a submitted run is reconciled by a process that never held its asset catalog', () => {
  it('the delivered bridge completes the run in the worker', withDatabase(async db => {
    const s = await sent(db);
    expect((await s.h.store.steps(s.runId)).map(x => x.state)).toEqual(['RECONCILED', 'DELEGATED']);
    const fillHash = s.fill();
    await worker(s, FIXTURE);
    await expectCompleted(s, fillHash);
  }));
  it('nor does it depend on the catalog source, or on the token still being listed', withDatabase(async db => {
    const s = await sent(db), fillHash = s.fill();
    await worker(s, 'DOWN');
    await expectCompleted(s, fillHash);
  }));
  it('a token its publisher delisted while the bridge was on its way changes nothing about what was executed', withDatabase(async db => {
    const s = await sent(db);
    await worker(s, DELISTED);
    expect(await s.h.store.byId(s.runId)).toMatchObject({ state: 'RUNNING' });
    const fillHash = s.fill();
    await worker(s, DELISTED);
    await expectCompleted(s, fillHash);
  }));
  it('a run left in ATTENTION by an earlier release completes by itself, past its expiry too, with an artifact that names no identity', withDatabase(async db => {
    const s = await sent(db), fillHash = s.fill();
    // Exactly the rows production holds: the swap recorded; the bridge step, its group and the run stopped as stale; the group prepared before this build.
    await db.query(`ALTER TABLE workflow_run_groups DISABLE TRIGGER USER`);
    await db.query(`UPDATE workflow_run_groups SET prepared = prepared - 'stepIdentities', state = 'UNCERTAIN', code = 'WORKFLOW_RUN_STALE' WHERE run_id = $1`, [s.runId]);
    await db.query(`ALTER TABLE workflow_run_groups ENABLE TRIGGER USER`);
    await db.query(`UPDATE workflow_run_steps SET state = 'UNCERTAIN', code = 'WORKFLOW_RUN_STALE', version = version + 1 WHERE run_id = $1 AND step_index = 1`, [s.runId]);
    await db.query(`UPDATE workflow_runs SET state = 'ATTENTION', code = 'WORKFLOW_RUN_STALE', version = version + 1 WHERE run_id = $1`, [s.runId]);
    s.h.d.advance((await s.h.store.byId(s.runId))!.expiresAt.getTime() - s.h.d.now().getTime() + 3_600_000);
    const { log } = await worker(s, 'DOWN');
    await expectCompleted(s, fillHash);
    expect(log.map(x => x.event)).not.toContain('workflow_run.group_unmatched');
    expect(log.filter(x => x.event === 'workflow_run.recovered')).toEqual([expect.objectContaining({ from: 'WORKFLOW_RUN_STALE' })]);
  }));
  it('an earlier artifact with both steps still to record: the delisted swap is recorded from what the owner approved and the group spent', withDatabase(async db => {
    const s = await sent(db), fillHash = s.fill();
    await db.query(`ALTER TABLE workflow_run_groups DISABLE TRIGGER USER; ALTER TABLE workflow_run_steps DISABLE TRIGGER USER`);
    await db.query(`UPDATE workflow_run_groups SET prepared = prepared - 'stepIdentities', outcome = NULL WHERE run_id = $1`, [s.runId]);
    const before = (await s.h.store.steps(s.runId))[0]!;
    await db.query(`UPDATE workflow_run_steps SET state = 'DELEGATED', strategy = NULL, workflow_hash = NULL, outcome = NULL WHERE run_id = $1 AND step_index = 0`, [s.runId]);
    await db.query(`ALTER TABLE workflow_run_groups ENABLE TRIGGER USER; ALTER TABLE workflow_run_steps ENABLE TRIGGER USER`);
    const { log } = await worker(s, DELISTED);
    await expectCompleted(s, fillHash);
    const [swap] = await s.h.store.steps(s.runId);
    expect(swap!.strategy).toEqual(before.strategy);
    // It cannot be composed any more, so it carries an identity of its own within its run, never the hash of a composition nobody made.
    expect(swap!.workflowHash).toMatch(/^0x[0-9a-f]{64}$/);
    expect(swap!.workflowHash).not.toBe(before.workflowHash);
    // The bridge still composes on its own, so it keeps the hash its frozen identity had.
    expect((await s.h.store.steps(s.runId))[1]!.workflowHash).toBe((s.p as unknown as { stepIdentities: { workflowHash: string }[] }).stepIdentities[1]!.workflowHash);
    expect(log.filter(x => x.event === 'workflow_run.step_recorded_from_artifact').map(x => x.step)).toEqual([0, 1]);
  }));
  it('an unanswered chain read decides nothing, and a restart between two passes repeats nothing', withDatabase(async db => {
    const s = await sent(db), fillHash = s.fill();
    s.faults.base = true;
    await worker(s, FIXTURE);
    expect(await s.h.store.byId(s.runId)).toMatchObject({ state: 'RUNNING' });
    s.faults.base = false;
    await worker(s, FIXTURE);
    await expectCompleted(s, fillHash);
    const events = async () => Number((await db.query('SELECT count(*) AS n FROM workflow_run_events WHERE run_id = $1', [s.runId])).rows[0]!.n);
    const recorded = await events();
    await worker(s, FIXTURE);
    expect(await events()).toBe(recorded);
  }));
});

describe('BUILD-FLOFI-EXECUTION-RECONCILIATION-003 (P02, P03): a destination provider that answers narrow log ranges only', () => {
  it('is read in narrower windows, keeping what it covered, until the fill is found; no window is left out', withDatabase(async db => {
    const s = await sent(db);
    s.base.control.mineBlocks(5_000); const fillHash = s.fill(); s.base.control.mineBlocks(5);
    s.faults.range = 100;
    const from: string[] = [];
    for (let pass = 0; pass < 6 && (await s.h.store.byId(s.runId))!.state !== 'COMPLETED'; pass++) {
      s.h.d.advance(3_600_000); await worker(s, 'DOWN');
      from.push(String(((await s.h.store.groups(s.runId))[0]!.outcome as { bridge?: { scanFrom?: string } } | null)?.bridge?.scanFrom));
    }
    await expectCompleted(s, fillHash);
    // Each pass went on from the last one, and none asked for more than it takes to learn the provider's limit.
    expect(from.map(Number)).toEqual([...from.map(Number)].sort((a, b) => a - b)); expect(new Set(from).size).toBe(from.length);
    expect(s.ranges.filter(n => n > 100).length).toBeLessThanOrEqual(2 * from.length);
  }));
});

describe('BUILD-FLOFI-EXECUTION-RECONCILIATION-003 (bridge review): a provider of narrow ranges that also stops answering after a few', () => {
  it('keeps every window it answered, so each pass goes further and the fill is reached', withDatabase(async db => {
    const s = await sent(db);
    s.base.control.mineBlocks(1_500); const fillHash = s.fill(); s.base.control.mineBlocks(5);
    s.faults.range = 100; s.faults.burst = 6;
    for (let pass = 0; pass < 8 && (await s.h.store.byId(s.runId))!.state !== 'COMPLETED'; pass++) { s.h.d.advance(3_600_000); await worker(s, 'DOWN'); }
    await expectCompleted(s, fillHash);
  }));
});

describe('BUILD-FLOFI-EXECUTION-RECONCILIATION-003 (security review): a provider that answers a log query with nothing at all', () => {
  it('did not answer it: the next one is asked, and the delivery is found', withDatabase(async db => {
    const s = await sent(db), fillHash = s.fill(), prior = bridgeProgressOf((await s.h.store.groups(s.runId))[0]!.outcome);
    const empty: typeof s.base.rpc = async (method, params) => method === 'eth_getLogs' ? null : s.base.rpc(method, params);
    const within: NonNullable<ChainTransport['withReadProvider']> = async (_key, observe) => { try { return await observe(empty); } catch { return observe(s.base.rpc); } };
    const evm = (chain: string): ChainTransport => chain === BASE ? { chain, provenance: 'MOCKED', rpc: empty, withReadProvider: within } : { chain, provenance: 'MOCKED', rpc: s.arb.rpc };
    expect(await observeBridgeDelivery({ evm }, s.p.group, [], prior)).toMatchObject({ status: 'DELIVERED', transaction: { chain: BASE, hash: fillHash } });
  }));
});

describe('BUILD-FLOFI-EXECUTION-RECONCILIATION-003 (P06): every surface reads the same state of a bridge on its way', () => {
  it('while its delivery cannot be read it is still in progress, never failed; delivered, it is completed everywhere', withDatabase(async db => {
    const s = await sent(db);
    s.faults.base = true;
    await worker(s, 'DOWN');
    const waiting = await surfacesOf(db, s.h, s.approval.approvalId);
    expect(waiting).toMatchObject({ owner: { state: 'RUNNING', steps: ['RECONCILED', 'DELEGATED'] }, conversation: { state: 'PENDING_CONFIRMATION', final: false }, panel: 'IN_PROGRESS', chat: { outcome: 'PENDING' }, incidents: [] });
    expect(waiting.canvas[0]).toBe('done'); expect(['pending', 'active']).toContain(waiting.canvas[1]);
    for (const text of [waiting.telegram, waiting.chat.text]) expect(text).not.toMatch(/fail|did not complete|not run/i);
    s.faults.base = false; s.fill();
    await worker(s, 'DOWN');
    expect(await surfacesOf(db, s.h, s.approval.approvalId)).toMatchObject({ owner: { state: 'COMPLETED' }, conversation: { state: 'CONFIRMED', final: true }, panel: 'COMPLETED', chat: { outcome: 'COMPLETED' },
      canvas: ['done', 'done'], incidents: [], committed: 0 });
  }));
});
