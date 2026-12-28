// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-UFA-004 (P04, P05): the plan of the brief, 500 USDC on Base out of 300 there and what a bridge brings from Solana, through the real approval service, run store, runner and worker on a disposable
 * PostgreSQL. The owner's own flow runs are the harness's double, so nothing is signed and nothing reaches a network. What is proven is what FloFi decides: when a step may start, with which amount, and which of
 * two plans holds the money.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { SOLANA_MAINNET_TOKENS } from '@defi-workflow-engine/action-registry';
import { createTestDatabase, type TestDatabase } from '../../../../packages/cloud-runtime/test/pg-harness.ts';
import { commitmentsOf } from '../automations/commitments.ts';
import { claimApproval } from '../platform/index.ts';
import { workflowRunCancel, workflowRunContinue } from '../platform/approve.ts';
import { ownedRun } from '../platform/workflow-run-approvals.ts';
import type { AuthorizationTerms } from '../domain/authorization-terms.ts';
import type { NetworkFeeFacts } from '../domain/network-fees.ts';
import { composeWorkflowBound } from '../engine/strategy-engine';
import { assertFunded, type FundingBalances, type FundingFees } from './funding-reservation.ts';
import { keptTerms } from './run-authorization.ts';
import { workflowRunHarness, type RunHarness } from './workflow-run.test-harness.ts';

const BASE = 'eip155:8453', SOLANA = 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp', PEDRO = '0x6666666666666666666666666666666666666666', BASE_USDC = 'base:0x833589fcd6edb6e08f4c7c32d4f71b54bda02913', SOLANA_USDC = `solana:${SOLANA_MAINNET_TOKENS.USDC.mint}`;
const BRIDGE = (amount: string) => ({ action: 'bridge', sourceNetwork: 'solana', destinationNetwork: 'base', asset: 'USDC', outputAsset: 'USDC', amount, routing: 'best', slippageBps: 100 }), PAY = (amount: string) => ({ action: 'transfer', network: 'base', asset: 'USDC', amount, recipient: PEDRO });
const PLAN = { version: 2, steps: [BRIDGE('206.68'), PAY('500')] };

let t: TestDatabase;
beforeAll(async () => { t = await createTestDatabase(); });
afterAll(async () => { await t?.drop(); });
beforeEach(async () => { await t.db.query('TRUNCATE workflow_runs, mcp_handoffs CASCADE'); });
/** BUILD-FLOFI-UFA-006: with the coins that pay the network fees, unless a test takes them away: a plan without them has no run. */
const COINS = { eth: 10n ** 17n, sol: 1_000_000_000n };
const held = (base: bigint, solana: bigint, networks: readonly string[] = ['base', 'solana'], coins = COINS) => async (): Promise<FundingBalances> => ({ units: new Map([[BASE_USDC, base], [SOLANA_USDC, solana], ['base:native', coins.eth], ['solana:native', coins.sol]]), networks: new Map(networks.map(network => [network, new Date().toISOString()])) });
const world = (funding: () => Promise<FundingBalances>, more: Parameters<typeof workflowRunHarness>[1] = {}) => workflowRunHarness(t.db, { flows: ['crosschain-universal', 'base-mainnet-transfer', 'base-swap'] as never, policyEnv: { FLOFI_MCP_HANDOFF_MAINNET_NETWORKS: 'base,solana' }, funding, ...more });
const claim = (h: RunHarness, secret: string) => claimApproval(h.surface, secret, [h.evm, h.sol], true, h.d.now());
/** What the open work of the owner still holds. */
const holds = async (h: RunHarness, namespace: 'eip155' | 'solana', key: string) => { const read = await commitmentsOf(t.db, h.d.tenantId, namespace === 'eip155' ? { ...h.evm, namespace } : { ...h.sol, namespace }, h.d.now()); return read.ok ? (read.byAsset.get(key)?.units ?? 0n).toString() : read.code; };

describe('a plan that several balances pay for', () => {
  it('pays the exact amount, after the bridge settled and never before, and holds both balances meanwhile', async () => {
    const h = await world(held(300_000_000n, 250_000_000n)), wallets = [h.evm, h.sol], approval = await h.request(PLAN);
    const first = await claim(h, approval.secret), run = await ownedRun(h.runs, approval.approvalId, wallets);
    expect(run).toMatchObject({ state: 'RUNNING', mode: 'CONFIRM_EACH_STEP', currentStep: 0 }); expect(first.view.workflowRun!.step).toEqual({ index: 0, count: 2 });
    expect([await holds(h, 'eip155', BASE_USDC), await holds(h, 'solana', SOLANA_USDC)]).toEqual(['500000000', '206680000']);
    // Sent, and nobody knows its result: the payment does not start, and nothing is sent again.
    const sent = h.flows.ownerExecutes('crosschain-universal', h.sol.address, first.workflow, 'PENDING'); await h.drain(run.runId);
    expect(await h.store.byId(run.runId)).toMatchObject({ state: 'ATTENTION', currentStep: 0 }); expect((await workflowRunContinue(h.surface, approval.approvalId, wallets)).view.workflowRun!.step).toBeNull();
    expect((await h.store.steps(run.runId)).map(step => step.state)).toEqual(['UNCERTAIN', 'PENDING']);
    // Delivered: now the payment, of exactly what was asked, whatever arrived.
    sent.recordExtras = { receivedAmounts: [{ asset: `${BASE}/erc20:${BASE_USDC.slice(5)}`, amount: '204400000' }], spentAmounts: [{ asset: `${SOLANA}/token:${SOLANA_MAINNET_TOKENS.USDC.mint}`, amount: '206680000' }] };
    h.flows.reconcile(sent); await h.drain(run.runId);
    const pay = await workflowRunContinue(h.surface, approval.approvalId, wallets); expect(pay.view.workflowRun!.step).toEqual({ index: 1, count: 2 });
    expect((await h.store.steps(run.runId))[1]).toMatchObject({ state: 'AWAITING_OWNER', bound: null, strategy: { action: 'transfer', amount: '500', recipient: PEDRO } });
    expect(await holds(h, 'solana', SOLANA_USDC)).toBe('0');
    h.flows.ownerExecutes('base-mainnet-transfer', h.evm.address, pay.workflow, 'RECONCILED'); await h.drain(run.runId);
    expect(await h.store.byId(run.runId)).toMatchObject({ state: 'COMPLETED' }); expect(await holds(h, 'eip155', BASE_USDC)).toBe('0');
  });
  it('stops when the bridge fails: nobody is paid, and what it held is free again', async () => {
    const h = await world(held(300_000_000n, 250_000_000n)), approval = await h.request(PLAN), first = await claim(h, approval.secret), run = await ownedRun(h.runs, approval.approvalId, [h.evm, h.sol]);
    h.flows.ownerExecutes('crosschain-universal', h.sol.address, first.workflow, 'REVERTED'); await h.drain(run.runId);
    expect(await h.store.byId(run.runId)).toMatchObject({ state: 'FAILED' }); expect((await h.store.steps(run.runId)).map(step => step.state)).toEqual(['FAILED', expect.stringMatching(/^(?:PENDING|SKIPPED|BLOCKED)$/)]);
    expect([await holds(h, 'eip155', BASE_USDC), await holds(h, 'solana', SOLANA_USDC)]).toEqual(['0', '0']);
  });
  it('one of two plans asked at the same time holds the money; the other has no run, no approval and no hold', async () => {
    const h = await world(held(300_000_000n, 250_000_000n)), asked = [await h.request(PLAN), await h.request({ version: 2, steps: [BRIDGE('120'), PAY('410')] })];
    const done = await Promise.allSettled(asked.map(item => claim(h, item.secret)));
    expect(done.map(item => item.status).toSorted()).toEqual(['fulfilled', 'rejected']); expect((done.find(item => item.status === 'rejected') as PromiseRejectedResult).reason.message).toBe('FUNDING_BALANCE_RESERVED');
    const lost = asked[done.findIndex(item => item.status === 'rejected')]!, won = asked[done.findIndex(item => item.status === 'fulfilled')]!;
    expect(await h.store.byHandoff(lost.approvalId)).toBeNull(); expect((await t.db.query('SELECT status FROM mcp_handoffs WHERE handoff_id = $1', [lost.approvalId])).rows[0]).toMatchObject({ status: 'REVOKED' });
    // Asked again by its own owner it is the same run, not a second plan.
    const before = await h.store.byHandoff(won.approvalId); await claim(h, won.secret); expect((await h.store.byHandoff(won.approvalId))!.runId).toBe(before!.runId);
    // It holds the money while its step may still be answered in a wallet, which no request to end it changes, and lets it go once that step is known to have failed.
    const again = async () => claim(h, (await h.request({ version: 2, steps: [BRIDGE('125'), PAY('415')] })).secret), wallets = [h.evm, h.sol], open = done.find(item => item.status === 'fulfilled') as PromiseFulfilledResult<Awaited<ReturnType<typeof claim>>>;
    await expect(again()).rejects.toThrow('FUNDING_BALANCE_RESERVED'); await expect(workflowRunCancel(h.surface, won.approvalId, wallets)).rejects.toThrow('WORKFLOW_RUN_STEP_IN_FLIGHT');
    h.flows.ownerExecutes('crosschain-universal', h.sol.address, open.value.workflow, 'REVERTED'); await h.drain(before!.runId); await expect(again()).resolves.toBeTruthy();
  });
  it('is one of them every time, never none and never both', async () => {
    for (let round = 0; round < 6; round += 1) { await t.db.query('TRUNCATE workflow_runs, mcp_handoffs CASCADE'); const h = await world(held(300_000_000n, 250_000_000n)), asked = await Promise.all([PLAN, { version: 2, steps: [BRIDGE('130'), PAY('420')] }, { version: 2, steps: [BRIDGE('140'), PAY('430')] }].map(plan => h.request(plan)));
      expect((await Promise.allSettled(asked.map(item => claim(h, item.secret)))).map(item => item.status).toSorted(), String(round)).toEqual(['fulfilled', 'rejected', 'rejected']); }
  });
  it('is refused when the balances are too small now, or were not read', async () => {
    for (const [balances, code] of [[held(200_000_000n, 250_000_000n), 'FUNDING_BALANCE_SHORT'], [held(300_000_000n, 200_000_000n), 'FUNDING_BALANCE_SHORT'], [held(300_000_000n, 250_000_000n, ['base']), 'FUNDING_BALANCE_UNREAD'],
      [async () => { throw new Error('RPC'); }, 'FUNDING_BALANCE_UNREAD']] as const) { const h = await world(balances); await expect(claim(h, (await h.request(PLAN)).secret)).rejects.toThrow(code); expect((await t.db.query('SELECT 1 FROM workflow_runs')).rows).toHaveLength(0); }
  });
  it('counts on what a bridge is sure to bring, not on what it sends', async () => {
    // 206.68 sent brings 204.61 at least: with 295.38 there is a cent too little for 500, and with 295.40 there is not.
    await expect(claim(...await asked(295_380_000n))).rejects.toThrow('FUNDING_BALANCE_SHORT'); await expect(claim(...await asked(295_400_000n))).resolves.toBeTruthy();
    async function asked(base: bigint): Promise<[RunHarness, string]> { const h = await world(held(base, 250_000_000n)); return [h, (await h.request(PLAN)).secret]; }
  });
  it('a claim that is refused never ends the approval of a run another tab made, and an approval that ended makes no run', async () => {
    // Two tabs open the same link: one makes the run, and only then the other learns that it could not read the balances.
    let reads = 0; const once = held(300_000_000n, 250_000_000n), until = async (done: () => unknown) => { while (!await done()) await new Promise(resolve => setTimeout(resolve, 5)); };
    const h = await world(async () => { reads += 1; if (reads === 1) { await until(() => reads === 2); return once(); } await until(() => h.store.byHandoff(approval.approvalId)); throw new Error('RPC'); }), approval = await h.request(PLAN);
    const done = await Promise.allSettled([claim(h, approval.secret), claim(h, approval.secret)]); expect(done.map(item => item.status).toSorted()).toEqual(['fulfilled', 'rejected']); expect((done.find(item => item.status === 'rejected') as PromiseRejectedResult).reason.message).toBe('FUNDING_BALANCE_UNREAD');
    const status = async (id: string) => (await t.db.query('SELECT status FROM mcp_handoffs WHERE handoff_id = $1', [id])).rows[0]!.status, scope = { kind: 'CHANNEL_CONVERSATION', ref: 'cnv_workflowrunharness0001' } as const;
    expect(await h.store.byHandoff(approval.approvalId)).not.toBeNull(); expect(await status(approval.approvalId)).toBe('CLAIMED');
    expect(await h.surface.handoffs.revokeForRequester(approval.approvalId, scope, h.d.now(), { unstarted: true })).toMatchObject({ status: 'CLAIMED' }); expect(await status(approval.approvalId)).toBe('CLAIMED');
    await t.db.query('TRUNCATE workflow_runs, mcp_handoffs CASCADE');
    // Ended while its balances were being read: the claim already took the approval, and the run is not made.
    let ended: string | null = null; const late = await world(async () => { await late.surface.handoffs.revokeForRequester(ended!, scope, late.d.now(), { unstarted: true }); return once(); }), other = await late.request(PLAN); ended = other.approvalId;
    await expect(claim(late, other.secret)).rejects.toThrow('APPROVAL_REVOKED'); expect((await t.db.query('SELECT 1 FROM workflow_runs')).rows).toHaveLength(0);
  });
  it('counts what every other open run of the wallets needs', async () => {
    const h = await world(held(300_000_000n, 250_000_000n)), buy = { action: 'swap', network: 'base', inputAsset: 'USDC', outputAsset: 'WETH', amount: '100', slippageBps: 50 };
    await claim(h, (await h.request({ version: 2, steps: [buy, PAY('5')] })).secret); expect(await holds(h, 'eip155', BASE_USDC)).toBe('105000000');
    await expect(claim(h, (await h.request(PLAN)).secret)).rejects.toThrow('FUNDING_BALANCE_RESERVED');
    // What is left covers a smaller one.
    await expect(claim(h, (await h.request({ version: 2, steps: [BRIDGE('206.68'), PAY('390')] })).secret)).resolves.toBeTruthy();
  });
});

describe('BUILD-FLOFI-UFA-006 (P05): a plan is whole only with its network fees', () => {
  /** A gwei on Base, Circle on there and Kora on Solana. A payment is about 65,000 gas and half as much for posting it. */
  const facts = (more: Partial<NetworkFeeFacts> = {}) => async () => ({ facts: { gasPrice: { [BASE]: '1000000000' }, circle: [], kora: [], gasless: [], bridges: [], ...more }, prices: { ETH: '4000', SOL: '200' } }), none = { eth: 0n, sol: 0n };
  const short = async (coins: typeof COINS, fees?: () => Promise<FundingFees>, base = 300_000_000n) => { const h = await world(held(base, 250_000_000n, undefined, coins), fees ? { fundingFees: fees } : {}); return claim(h, (await h.request(PLAN)).secret).then(() => h, (cause: Error) => cause.message); };
  it('has no run when a step has nothing to pay its network with, or nobody can tell', async () => {
    expect(await short({ ...COINS, sol: 0n }, facts())).toBe('FUNDING_FEE_UNPAID'); expect(await short({ ...COINS, eth: 0n }, facts())).toBe('FUNDING_FEE_UNPAID');
    // What this deployment offers was not read, and there is no coin: nobody can say it is paid. The refused plan leaves no run and ends its approval.
    expect(await short(none)).toBe('FUNDING_FEE_UNREAD'); expect((await t.db.query('SELECT 1 FROM workflow_runs')).rows).toHaveLength(0); expect((await t.db.query(`SELECT DISTINCT status FROM mcp_handoffs`)).rows).toEqual([{ status: 'REVOKED' }]);
    // A little of the coin is not the fee: the payment is about 97,500 gwei here.
    expect(await short({ ...COINS, eth: 60_000n * 10n ** 9n }, facts())).toBe('FUNDING_FEE_UNPAID'); expect(typeof await short({ ...COINS, eth: 120_000n * 10n ** 9n }, facts())).toBe('object');
  });
  it('holds what a token has to pay of them until its step ends, so another plan cannot spend it first', async () => {
    // Circle pays the payment's fee in USDC: what its permit can ask for is set aside whole, here 11.31.
    const circle = facts({ circle: [BASE] }), h = await world(held(320_000_000n, 250_000_000n, undefined, { ...COINS, eth: 0n }), { fundingFees: circle }), approval = await h.request(PLAN), first = await claim(h, approval.secret), run = await ownedRun(h.runs, approval.approvalId, [h.evm, h.sol]);
    const bound = (await h.store.authorizationFacts(run.runId))[0]!; expect(bound).toMatchObject({ kind: 'AUTHORIZATION_BOUND', detail: { digest: null, terms: null, fees: [{ step: 1, asset: BASE_USDC, units: '11314880' }] } });
    expect(await holds(h, 'eip155', BASE_USDC)).toBe('511314880'); expect(await holds(h, 'solana', SOLANA_USDC)).toBe('206680000');
    const sent = h.flows.ownerExecutes('crosschain-universal', h.sol.address, first.workflow, 'RECONCILED'); void sent; await h.drain(run.runId); expect(await holds(h, 'eip155', BASE_USDC)).toBe('511314880');
    const pay = await workflowRunContinue(h.surface, approval.approvalId, [h.evm, h.sol]); h.flows.ownerExecutes('base-mainnet-transfer', h.evm.address, pay.workflow, 'RECONCILED'); await h.drain(run.runId);
    expect(await h.store.byId(run.runId)).toMatchObject({ state: 'COMPLETED' }); expect(await holds(h, 'eip155', BASE_USDC)).toBe('0');
  });
  it('is short when a balance covers the payment and not the fee it has to pay out of the same token', async () => {
    // 295.40 and what the bridge is sure to bring are 500 and a cent. The fee takes 11.31 more of the same balance.
    expect(await short({ ...COINS, eth: 0n }, facts({ circle: [BASE] }), 295_400_000n)).toBe('FUNDING_FEE_UNPAID'); expect(typeof await short({ ...COINS, eth: 0n }, facts({ circle: [BASE] }), 306_800_000n)).toBe('object');
  });
  it('keeps what was agreed for a fee when gas rose a little since, and asks for no more than was gathered', async () => {
    // Agreed at one gwei: 11.31. At 1.05 it would be 11.88, and the balance has what was agreed and a cent.
    const later = async () => ({ facts: { gasPrice: { [BASE]: '1050000000' }, circle: [BASE], kora: [], gasless: [], bridges: [] }, prices: { ETH: '4000', SOL: '200' } }), funds = held(306_800_000n, 250_000_000n, undefined, { ...COINS, eth: 0n });
    const plain = await world(funds, { fundingFees: later }); await expect(claim(plain, (await plain.request(PLAN)).secret)).rejects.toThrow('FUNDING_FEE_UNPAID');
    const h = await world(funds, { fundingFees: later }), fees = [{ way: 'NATIVE', asset: 'solana:native', symbol: 'SOL', most: '315000', usd: '21000', asks: null }, { way: 'TOKEN', asset: BASE_USDC, symbol: 'USDC', most: '11314880', usd: '390000', asks: null }];
    Object.assign(h.requester, { context: { funding: true, authorization: keptTerms({ format: 'flofi.authorization-terms.v1', wallets: { eip155: h.evm.address.toLowerCase(), solana: h.sol.address }, steps: [], budget: [], fees, cost: null, routes: null, limit: null, walletAsks: 3 } as AuthorizationTerms) } });
    const approval = await h.request(PLAN); await claim(h, approval.secret); const run = await ownedRun(h.runs, approval.approvalId, [h.evm, h.sol]); expect((await h.store.authorizationFacts(run.runId))[0]!.detail!.fees).toEqual([{ step: 1, asset: BASE_USDC, units: '11314880' }]);
    // What its owner agrees to since takes the place of it, and nobody else can spend it.
    await h.store.atomically(run.runId, scope => scope.appendEvent('AUTHORIZATION_RENEWED', null, { group: 1, changes: [{ step: 1, through: 1, kind: 'FEE', agreed: '11314880', now: '15000000', asset: BASE_USDC, symbol: 'USDC', decimals: 6 }] })); expect(await holds(h, 'eip155', BASE_USDC)).toBe('515000000');
  });
  it('counts what arrives once, for the step that takes it first, wherever that step is', async () => {
    const SWAP = { action: 'swap', network: 'base', inputAsset: 'USDC', outputAsset: 'WETH', amount: '1', slippageBps: 50 }, longer = { version: 2, steps: [BRIDGE('206.68'), PAY('500'), SWAP] }, paid = facts({ circle: [BASE] });
    const run = async (base: bigint) => { const h = await world(held(base, 250_000_000n, undefined, { ...COINS, eth: 0n }), { fundingFees: paid }); return claim(h, (await h.request(longer)).secret).then(() => 'RUN', (cause: Error) => cause.message); };
    // 501 and the fees of both, 11.31 and 16.90, less the 204.61 the bridge is sure to bring.
    expect(await run(324_700_000n)).toBe('RUN'); expect(await run(319_000_000n)).toBe('FUNDING_FEE_UNPAID');
  });
  it('counts the fee of a step that takes nothing from the wallet too', async () => {
    const composed = composeWorkflowBound({ version: 2, steps: [BRIDGE('206.68'), PAY('500'), { action: 'withdraw', network: 'base', asset: 'USDC', amount: '10' }] }, undefined); if (!composed.ok) throw new Error(composed.code);
    const h = await world(held(300_000_000n, 250_000_000n)), wallets = { eip155: h.evm.address, solana: h.sol.address }, now = h.d.now(), check = async (coins: typeof COINS) => assertFunded(t.db, h.d.tenantId, wallets, composed, await held(300_000_000n, 250_000_000n, undefined, coins)(), now, { fees: await facts()() });
    expect(await check(COINS)).toEqual([]); // Enough for the payment and not for the withdrawal after it.
    await expect(check({ ...COINS, eth: 300_000n * 10n ** 9n })).rejects.toThrow('FUNDING_FEE_UNPAID');
  });
  it('asks for what a route charges beside its gas, and never takes gas that fell for one', async () => {
    // The payment was agreed at one gwei and gas is a fifth of it now. 40,000 gwei cover twice what it costs, and a route that charges 50,000 beside it is not covered.
    const now = async () => ({ facts: { gasPrice: { [BASE]: '200000000' }, circle: [], kora: [], gasless: [], bridges: [] }, prices: { ETH: '4000', SOL: '200' } }), run = async (asks: string | null) => {
      const h = await world(held(300_000_000n, 250_000_000n, undefined, { ...COINS, eth: 40_000n * 10n ** 9n }), { fundingFees: now }), fees = [{ way: 'NATIVE', asset: 'solana:native', symbol: 'SOL', most: '315000', usd: '21000', asks: null }, { way: 'NATIVE', asset: 'base:native', symbol: 'ETH', most: '472500000000000', usd: '390000', asks }];
      Object.assign(h.requester, { context: { funding: true, authorization: keptTerms({ format: 'flofi.authorization-terms.v1', wallets: { eip155: h.evm.address.toLowerCase(), solana: h.sol.address }, steps: [], budget: [], fees, cost: null, routes: null, limit: null, walletAsks: 2 } as AuthorizationTerms) } });
      return claim(h, (await h.request(PLAN)).secret).then(() => 'RUN', (cause: Error) => cause.message); };
    expect(await run(null)).toBe('RUN'); expect(await run('50000000000000')).toBe('FUNDING_FEE_UNPAID');
  });
});
