// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-BASE-001: Aave V3.7 USDC on Base mainnet (real funds) through the unchanged lending service, executor, reconcilers and evidence, in
 * its own `baave-` namespace, against the MOCKED loopback reserve. Every owner transaction is "sent" only by the harness wallet stand-in.
 * Evidence is MOCKED here; MAINNET_EXECUTED is reserved for a real owner-signed, reconciled run (PUBLIC_MAINNET provenance).
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createBorrowNode, createRepayNode, createSupplyNode, createWithdrawNode, type SemanticWorkflow } from '@defi-workflow-engine/workflow-contracts';
import { AAVE_V3_ARBITRUM, AAVE_V3_BASE as baseAave, AAVE_V3_ETHEREUM, AAVE_V3_BASE_SEPOLIA as sepolia, type AaveLendingProfile } from '@defi-workflow-engine/action-registry';
import { assertSupplyReview } from '@defi-workflow-engine/reference-compiler';
import { validateSupplyRun } from '@defi-workflow-engine/reference-executor';
import { supplyExternalWalletTransaction } from '../domain/supply-authoring';
import { createSupplyReadRpc } from './supply-rpc';
import { createSupplyService, type SupplyRecord } from './supply-service';
// @ts-expect-error The MOCKED loopback harness is plain JavaScript shared with the browser suite.
import { createSupplyHarness, mockAllowanceSlot, REPAY_OWNER as OWNER } from '../../e2e/supply-harness.mjs';

type Rpc = (method: string, params: readonly unknown[]) => Promise<unknown>;
type Model = { state: Record<string, unknown> & { nonce: number; price: bigint; balance: bigint }; rpc: Rpc };
const assetOf = (p: AaveLendingProfile) => ({ chainId: p.chain, address: p.asset, decimals: p.decimals });
const flow = (node: SemanticWorkflow['nodes'][number]): SemanticWorkflow => ({ schemaVersion: '1.0.0', workflowId: 'base-lending', revision: 0, nodes: [node], resourceEdges: [] });
const supply = (p: AaveLendingProfile = baseAave, amount = '1000000') => flow(createSupplyNode('supply', { chain: p.chain, asset: assetOf(p), amount, beneficiary: OWNER }));
const borrow = (amount = '10000') => flow(createBorrowNode('borrow', { chain: baseAave.chain, asset: assetOf(baseAave), amount, beneficiary: OWNER, interestRateMode: 2 }));
const repay = (amount = '5000') => flow(createRepayNode('repay', { chain: baseAave.chain, asset: assetOf(baseAave), amount, beneficiary: OWNER, interestRateMode: 2 }));
const withdraw = (amount = '100000') => flow(createWithdrawNode('withdraw', { chain: baseAave.chain, asset: assetOf(baseAave), amount, recipient: 'CONNECTED_OWNER' }));
function baseReserve(): Model {
  const model = createSupplyHarness(baseAave) as Model;
  Object.assign(model.state, { owner: OWNER, allowanceSlot: mockAllowanceSlot(OWNER, baseAave) });
  return model;
}
async function fixture(action: (f: { model: Model; service: ReturnType<typeof createSupplyService>; dir: string }) => Promise<void>, executionEnabled = true) {
  const dir = await mkdtemp(join(tmpdir(), 'build-base-001-lending-')), model = baseReserve();
  const service = createSupplyService({ rpc: async () => { throw new Error('SUPPLY_NETWORK_UNAVAILABLE'); }, rpcs: { [baseAave.chain]: model.rpc }, journalDir: dir,
    provenance: 'MOCKED', idPrefix: 'baave', executionEnabled });
  try { await action({ model, service, dir }); } finally { await rm(dir, { recursive: true, force: true }); }
}
async function execute(service: ReturnType<typeof createSupplyService>, model: Model, workflow: SemanticWorkflow): Promise<SupplyRecord> {
  let run = await service.simulate(workflow, OWNER);
  run = await service.review(run.id, run.review.commitment, workflow);
  for (let step = 0; run.verdict === 'PENDING' && step < 3; step++) {
    const begin = await service.begin(run.id, OWNER, workflow);
    expect(begin.transaction.chainId).toBe('0x2105');
    await service.handoff(run.id, begin.step);
    const hash = await model.rpc('MOCK_submit', [begin.transaction]) as string;
    await service.report(run.id, begin.step, { kind: 'HASH', hash });
    run = await service.observe(run.id);
  }
  return run;
}

describe('BUILD-FLOFI-WALLET-PARITY-MASTER-002 (P05): the tip an Aave Review binds', () => {
  /** The Review of a Supply on `p` when the network answers `tip` for its suggested priority fee (an error is thrown). */
  async function reviewed(p: AaveLendingProfile, idPrefix: 'baave' | 'etaave' | 'araave' | 'supply', tip: unknown) {
    const dir = await mkdtemp(join(tmpdir(), 'build-aave-tip-')), model = createSupplyHarness(p) as Model;
    Object.assign(model.state, { owner: OWNER, allowanceSlot: mockAllowanceSlot(OWNER, p), balance: 1_000_000_000n });
    const rpc: Rpc = async (method, params) => { if (method !== 'eth_maxPriorityFeePerGas') return model.rpc(method, params); if (tip instanceof Error) throw tip; return tip; };
    const service = createSupplyService({ rpc, rpcs: { [p.chain]: rpc }, journalDir: dir, provenance: 'MOCKED', idPrefix, executionEnabled: true });
    try { return (await service.simulate(supply(p), OWNER)).review; } finally { await rm(dir, { recursive: true, force: true }); }
  }
  it.each([['Base', baseAave, 'baave'], ['Ethereum', AAVE_V3_ETHEREUM, 'etaave']] as const)('%s: the network\'s own tip, never above the reviewed ceiling, with the maximum fee unchanged', async (_name, p, prefix) => {
    const none = await reviewed(p, prefix, new Error('SUPPLY_RPC_RESPONSE_INVALID')), bound = await reviewed(p, prefix, '0x11170');
    expect([none.priorityFee, bound.priorityFee]).toEqual([undefined, '70000']);
    expect('priorityFee' in none).toBe(false);
    expect([bound.gasPrice, bound.gasLimits, bound.manifest.gasBudgets]).toEqual([none.gasPrice, none.gasLimits, none.manifest.gasBudgets]);
    expect((await reviewed(p, prefix, '0x' + (BigInt(none.gasPrice) * 9n).toString(16))).priorityFee).toBe(none.gasPrice);
    // Nothing usable was read: the Review binds none instead of refusing the Supply.
    for (const answer of ['0x0', '0x', null, 7, 'fast']) expect((await reviewed(p, prefix, answer)).priorityFee, String(answer)).toBeUndefined();
  });
  it('no tip is read or bound on Arbitrum One, whose node suggests none, nor on a test network', async () => {
    expect((await reviewed(AAVE_V3_ARBITRUM, 'araave', '0x11170')).priorityFee).toBeUndefined();
    expect((await reviewed(sepolia, 'supply', '0x11170')).priorityFee).toBeUndefined();
  });
  it('the Review\'s commitment covers it: another tip, or its removal, is no longer that Review', async () => {
    const review = await reviewed(baseAave, 'baave', '0x11170'), at = Date.parse(review.expiresAt) - 60_000, { priorityFee, ...without } = review;
    expect(priorityFee).toBe('70000');
    expect(() => assertSupplyReview(review, review.workflow, OWNER, review.state, at)).not.toThrow();
    for (const changed of [{ ...review, priorityFee: '70001' }, { ...review, priorityFee: '0' }, without])
      expect(() => assertSupplyReview(changed, review.workflow, OWNER, review.state, at)).toThrow('SUPPLY_AUTHORIZATION_STALE');
  });
});
describe('BUILD-BASE-001 Base mainnet Aave V3 USDC', () => {
  it('supplies, borrows, repays and withdraws USDC in the baave- namespace, each reconciled with MOCKED evidence on chain 8453', async () => fixture(async ({ model, service }) => {
    const supplied = await execute(service, model, supply());
    expect(supplied.id).toMatch(/^baave-[a-f0-9]{32}$/);
    expect(supplied).toMatchObject({ verdict: 'RECONCILED', provenance: 'MOCKED', review: { chain: baseAave.chain, pool: baseAave.pool, asset: baseAave.asset, aToken: baseAave.aToken } });
    expect(supplied.evidence?.bundle).toMatchObject({ environment: 'MOCKED', outcome: 'RECONCILED' });
    expect(supplied.evidence?.publicExecution).toMatchObject({ network: 'Base', chainId: 8453 });
    for (const workflow of [borrow(), repay(), withdraw()]) {
      const run = await execute(service, model, workflow);
      expect([run.id.startsWith('baave-'), run.verdict, run.evidence?.bundle.environment]).toEqual([true, 'RECONCILED', 'MOCKED']);
    }
  }));
  it('refuses begin without GRYLOO_BASE_OWNER_EXECUTION; Simulate and Review stay available', async () => fixture(async ({ service }) => {
    const workflow = supply();
    let run = await service.simulate(workflow, OWNER);
    run = await service.review(run.id, run.review.commitment, workflow);
    await expect(service.begin(run.id, OWNER, workflow)).rejects.toThrow('OWNER_EXECUTION_NOT_ENABLED');
    expect((await service.load(run.id)).attempts).toEqual([]);
  }, false));
  it('keeps the mainnet and testnet namespaces, networks and provenance apart', async () => fixture(async ({ service, dir }) => {
    await expect(service.simulate(supply(sepolia), OWNER)).rejects.toThrow('SUPPLY_NETWORK_UNAVAILABLE');
    const testnet = createSupplyService({ rpc: (createSupplyHarness(sepolia) as Model).rpc, rpcs: { [baseAave.chain]: baseReserve().rpc }, journalDir: dir, provenance: 'MOCKED' });
    await expect(testnet.simulate(supply(), OWNER)).rejects.toThrow('SUPPLY_NETWORK_UNAVAILABLE');
    expect(() => createSupplyService({ rpc: baseReserve().rpc, journalDir: dir, provenance: 'PUBLIC_TESTNET', idPrefix: 'baave' })).toThrow('SUPPLY_PROVENANCE_INVALID');
    expect(() => createSupplyService({ rpc: baseReserve().rpc, journalDir: dir, provenance: 'PUBLIC_MAINNET' })).toThrow('SUPPLY_PROVENANCE_INVALID');
    const run = await service.simulate(supply(), OWNER);
    await expect(testnet.load(run.id)).rejects.toThrow('SUPPLY_ID_INVALID');
    // A mainnet run is only ever a Base run in the baave- namespace; a PUBLIC_MAINNET label never sits on a testnet run.
    expect(() => validateSupplyRun({ ...run, id: run.id.replace('baave-', 'supply-') })).toThrow('SUPPLY_STORE_CORRUPT');
    expect(() => validateSupplyRun({ ...run, provenance: 'PUBLIC_TESTNET' })).toThrow('SUPPLY_STORE_CORRUPT');
  }));
});

/**
 * MASTER-003 P04. `legacy`: the request external wallets got before (the reviewed price, twice the network's, as a legacy gas price), as MetaMask and Rabby send it: that price
 * is the maximum and the tip. `reviewed`: the request they get now. The mocked network charges as EIP-1559 does. The first is also a run prepared before this change and
 * settled after it.
 */
describe('MASTER-003 P04: Aave from an external wallet: what it pays, and what FloFi settles', () => {
  const ACTIONS = [['supply', '1000000'], ['borrow', '10000'], ['repay', '5000'], ['withdraw', '100000']] as const;
  const node = (p: AaveLendingProfile, action: typeof ACTIONS[number][0], amount: string) => {
    const fields = { chain: p.chain, asset: assetOf(p), amount, beneficiary: OWNER as string };
    return flow(action === 'supply' ? createSupplyNode(action, fields) : action === 'borrow' ? createBorrowNode(action, { ...fields, interestRateMode: 2 })
      : action === 'repay' ? createRepayNode(action, { ...fields, interestRateMode: 2 }) : createWithdrawNode(action, { chain: p.chain, asset: assetOf(p), amount, recipient: 'CONNECTED_OWNER' }));
  };
  type Asked = (prepared: Record<string, string>, review: { priorityFee?: string }) => Record<string, string>;
  const legacy: Asked = prepared => ({ ...prepared, maxFeePerGas: prepared.gasPrice!, maxPriorityFeePerGas: prepared.gasPrice! });
  /** A wallet that signs the legacy request as it is: a type 0 transaction. */
  const type0: Asked = prepared => ({ ...prepared, type: '0x0' });
  /** Every action on one network, each request built by `asked` and mined by the mocked network; the settled runs. */
  async function settled(p: AaveLendingProfile, idPrefix: 'baave' | 'etaave' | 'araave', tip: bigint, asked: Asked, actions: readonly (typeof ACTIONS[number])[] = ACTIONS): Promise<SupplyRecord[]> {
    const dir = await mkdtemp(join(tmpdir(), 'flofi-aave-paid-')), model = createSupplyHarness(p) as Model & { history: Map<number, unknown> };
    // The network asks one million wei per gas in all, tip included, and that is what `eth_gasPrice` answers.
    Object.assign(model.state, { owner: OWNER, allowanceSlot: mockAllowanceSlot(OWNER, p), balance: 1_000_000_000n, baseFee: 1_000_000n - tip });
    if (p.chain === 'eip155:42161') Object.assign(model.state, { scaled: 800_000_000n, scaledDebt: 40_000_000n, userConfig: 3n << 24n,
      reserveConfig: 7500n | (7800n << 16n) | (6n << 48n) | (1n << 56n) | (1n << 58n) | (225000000n << 80n) | (250000000n << 116n) });
    model.history.set(10, { ...model.state });
    const rpc: Rpc = async (method, params) => method === 'eth_maxPriorityFeePerGas' ? '0x' + tip.toString(16) : model.rpc(method, params), runs: SupplyRecord[] = [];
    const service = createSupplyService({ rpc, rpcs: { [p.chain]: rpc }, journalDir: dir, provenance: 'MOCKED', idPrefix, executionEnabled: true });
    try {
      for (const [action, amount] of actions) {
        const workflow = node(p, action, amount);
        let run = await service.simulate(workflow, OWNER);
        run = await service.review(run.id, run.review.commitment, workflow);
        for (let step = 0; run.verdict === 'PENDING' && step < 2; step++) {
          const begin = await service.begin(run.id, OWNER, workflow);
          await service.handoff(run.id, begin.step, true);
          const hash = await model.rpc('MOCK_submit', [{ ...asked(begin.transaction, run.review), nonce: begin.transaction.nonce }]) as string;
          await service.report(run.id, begin.step, { kind: 'HASH', hash });
          run = await service.observe(run.id);
        }
        runs.push(run);
      }
      return runs;
    } finally { await rm(dir, { recursive: true, force: true }); }
  }
  const costs = (runs: readonly SupplyRecord[]) => runs.flatMap(run => run.observations.map(o => BigInt(o.cost!)));
  it.each([['Base', baseAave, 'baave', 70_000n], ['Ethereum', AAVE_V3_ETHEREUM, 'etaave', 70_000n], ['Arbitrum One', AAVE_V3_ARBITRUM, 'araave', 0n]] as const)(
    '%s: the network\'s price instead of the whole ceiling, twice as much, under the same maximum; both kinds of request reconcile', async (_name, p, prefix, tip) => {
      const before = await settled(p, prefix, tip, legacy), signedLegacy = await settled(p, prefix, tip, type0), now = await settled(p, prefix, tip, supplyExternalWalletTransaction);
      for (const runs of [before, signedLegacy, now]) expect(runs.map(run => [run.verdict, run.attempts.map(a => a.step)])).toEqual([['RECONCILED', ['APPROVAL', 'SUPPLY']], ['RECONCILED', ['BORROW']],
        ['RECONCILED', ['APPROVAL', 'REPAY']], ['RECONCILED', ['WITHDRAW']]]);
      expect(costs(now)).toEqual([45_000n, 140_000n, 140_000n, 45_000n, 140_000n, 140_000n].map(gas => gas * 1_000_000n));
      expect(costs(before)).toEqual(costs(now).map(cost => cost * 2n));
      expect(costs(signedLegacy)).toEqual(costs(before));
      for (const run of [...before, ...signedLegacy, ...now]) expect(run.observations.reduce((sum, o) => sum + BigInt(o.cost!), 0n)).toBeLessThanOrEqual(BigInt(run.review.manifest.gasBudgets[0]!.maximumAmount));
      expect(now.map(run => run.review.manifest.gasBudgets)).toEqual(before.map(run => run.review.manifest.gasBudgets));
      // Repay and Withdraw also prove who signed, whatever the transaction's type.
      expect([signedLegacy, now].map(runs => runs.slice(2).map(run => (run.evidence!.publicExecution as { ownerAuthorization: unknown }).ownerAuthorization))).toEqual(
        ['DIRECT_LEGACY', 'DIRECT_EIP1559'].map(kind => [expect.objectContaining({ kind, owner: OWNER }), expect.objectContaining({ kind, owner: OWNER })]));
    }, 30_000);
  it('Arbitrum One: a wallet that sets its own tip is settled by the price it was charged; one above the reviewed maximum still diverges', async () => {
    const supplied = [ACTIONS[0]!], own = (maxFeePerGas: string, maxPriorityFeePerGas: string): Asked => prepared => ({ ...supplyExternalWalletTransaction(prepared), maxFeePerGas, maxPriorityFeePerGas });
    const [tipped] = await settled(AAVE_V3_ARBITRUM, 'araave', 0n, own('0x1e8480', '0x186a0'), supplied);
    expect([tipped!.verdict, costs([tipped!])]).toEqual(['RECONCILED', [45_000n * 1_100_000n, 140_000n * 1_100_000n]]);
    const [above] = await settled(AAVE_V3_ARBITRUM, 'araave', 0n, own('0x1e8481', '0x186a0'), supplied);
    expect([above!.verdict, above!.error]).toEqual(['DIVERGENT', 'SUPPLY_TRANSACTION_MISMATCH']);
  });
});

describe('MASTER-002 (P05): the read client and the suggested tip', () => {
  afterEach(() => vi.unstubAllGlobals());
  it('may read the network\'s suggested tip, from its own chain only', async () => {
    const asked: string[] = [];
    vi.stubGlobal('fetch', async (_url: string, init: { body: string }) => {
      const { method, id } = JSON.parse(init.body) as { method: string; id: number };
      asked.push(method);
      return new Response(JSON.stringify({ jsonrpc: '2.0', id, result: method === 'eth_chainId' ? '0x14a34' : '0x1' }), { status: 200 });
    });
    await expect(createSupplyReadRpc(true, sepolia)('eth_maxPriorityFeePerGas', [])).resolves.toBe('0x1');
    expect(asked).toContain('eth_maxPriorityFeePerGas');
  });
});
