// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-UFA-006 (P01, P04): a run is held to what its owner agreed to, through the real approval service and run store on a disposable PostgreSQL and a MOCKED chain double. Nothing is signed by a real wallet.
 * What is proven is what FloFi decides: whose run it is, what leaves the server for a wallet, and what the owner has to be asked again.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestDatabase, type TestDatabase } from '../../../../packages/cloud-runtime/test/pg-harness.ts';
import type { AuthorizationTerms, TermChange } from '../domain/authorization-terms.ts';
import { commitmentsOf } from '../automations/commitments.ts';
import { networkIdentity } from '../domain/network-registry.ts';
import { approvalProgress } from '../platform/approvals.ts';
import { claimApproval } from '../platform/index.ts';
import { workflowRunCancel, workflowRunStatus, workflowRunUserFundedPrepare, workflowRunUserFundedRenew, workflowRunUserFundedStart } from '../platform/approve.ts';
import { ownedRun } from '../platform/workflow-run-approvals.ts';
import { agreedTerms, keptTerms, MOST_RENEWALS, termsDigest } from './run-authorization.ts';
import { workflowRunHarness, type RunHarness } from './workflow-run.test-harness.ts';

const CHAIN = 'eip155:84532', NETWORK = 'base-sepolia', SWAP = { action: 'swap', network: NETWORK, inputAsset: 'USDC', outputAsset: 'WETH', amount: '10', slippageBps: 50 };
const PLAN = { version: 2, steps: [SWAP, { ...SWAP, inputAsset: 'WETH', outputAsset: 'USDC', amount: '1' }], bindings: [{ step: 1, amountFrom: 0 }] };
const METAMASK = { eip155: { wallet: 'INJECTED', atomic: { [CHAIN]: 'supported' }, typedData: true } };
let t: TestDatabase;
beforeEach(async () => { await t.db.query('TRUNCATE workflow_runs, mcp_handoffs CASCADE'); });
beforeAll(async () => { t = await createTestDatabase(); });
afterAll(async () => { await t?.drop(); });

/** What an unbound run of this plan does now: the assets, amounts and minimums of its two swaps, as the terms say them. */
async function observed() {
  const h = await workflowRunHarness(t.db, { userFundedChains: [CHAIN] }); h.d.evm.control.fundNative(h.d.evmOwner.address, 10n ** 18n);
  const approval = await h.request(PLAN); await claimApproval(h.surface, approval.secret, [h.evm, h.sol], true, h.d.now()); await workflowRunUserFundedStart(h.surface, approval.approvalId, [h.evm, h.sol], METAMASK);
  await workflowRunUserFundedPrepare(h.surface, approval.approvalId, [h.evm, h.sol], 0);
  return (await workflowRunStatus(h.surface, approval.approvalId, [h.evm, h.sol])).view.workflowRun!.run.groups[0]!.planned!.steps.map(step => ({ spend: step.spend!, minimum: step.minimum! }));
}
const key = (asset: string) => `${NETWORK}:${asset.split(':').at(-1)!.toLowerCase()}`;
async function agreed(owner: string, least: (units: bigint, step: number) => bigint = units => units): Promise<AuthorizationTerms> {
  const steps = await observed();
  return { format: 'flofi.authorization-terms.v1', wallets: { eip155: owner }, budget: [], fees: steps.map(() => ({ way: 'UNKNOWN', asset: null, symbol: null, most: null, usd: null, asks: null })), routes: null, limit: null, walletAsks: 1, cost: null, steps: steps.map(({ spend, minimum }, index) => ({ action: 'SWAP', network: NETWORK, to: null, exact: false, recipient: null, uses: index ? [0] : [],
    spends: [{ asset: key(spend.asset), symbol: spend.symbol, decimals: spend.decimals, units: index ? (10n ** 18n).toString() : spend.units }], brings: { asset: key(minimum.asset), symbol: minimum.symbol, decimals: minimum.decimals, expected: null, least: least(BigInt(minimum.units), index).toString() } })) };
}
async function started(terms: (owner: string) => Promise<AuthorizationTerms>) {
  const h = await workflowRunHarness(t.db, { userFundedChains: [CHAIN] }), authorization = await terms(h.evm.address);
  // As the Editor's server writes it with the approval (`editor/approval.ts`).
  Object.assign(h.requester, { context: { authorization: keptTerms(authorization) } }); h.d.evm.control.fundNative(h.d.evmOwner.address, 10n ** 18n);
  const approval = await h.request(PLAN), wallets = [h.evm, h.sol], claimed = await claimApproval(h.surface, approval.secret, wallets, true, h.d.now());
  return { h, approval, wallets, claimed, authorization, run: await ownedRun(h.runs, approval.approvalId, wallets), start: () => workflowRunUserFundedStart(h.surface, approval.approvalId, wallets, METAMASK),
    prepare: () => workflowRunUserFundedPrepare(h.surface, approval.approvalId, wallets, 0), renew: (changes: unknown, handout?: string | null) => workflowRunUserFundedRenew(h.surface, approval.approvalId, wallets, 0, changes, handout ?? undefined) };
}
const group = async (h: RunHarness, runId: string) => (await h.store.groups(runId))[0]!;

describe('a run keeps what its owner agreed to', () => {
  it('writes it once with the run, shows it to its owner and to nobody else', async () => {
    const { h, approval, run, claimed, authorization } = await started(owner => agreed(owner));
    expect(await h.store.authorizationFacts(run.runId)).toEqual([{ kind: 'AUTHORIZATION_BOUND', detail: { digest: termsDigest(authorization), terms: keptTerms(authorization), fees: [] } }]); expect(agreedTerms(await h.store.authorizationFacts(run.runId))).toEqual(authorization);
    expect(claimed.view.workflowRun!.terms).toEqual(authorization);
    const seen = await approvalProgress((await h.handoffs.forRequester(approval.approvalId, { kind: h.requester.kind, ref: h.requester.ref }, h.d.now()))!, h.flows.runtime, h.handoffs, 'http://localhost:3999', h.store); expect(JSON.stringify(seen)).not.toContain('authorization-terms'); expect(JSON.stringify(seen)).not.toContain(authorization.steps[0]!.brings!.least);
    await expect(t.db.query('UPDATE workflow_run_events SET detail = NULL WHERE run_id = $1', [run.runId])).rejects.toThrow('WORKFLOW_RUN_RECORD_APPEND_ONLY');
  });
  it('has no run for another wallet than the one that was agreed', async () => {
    await expect(started(() => agreed('0x9999999999999999999999999999999999999999'))).rejects.toThrow('AUTHORIZATION_WALLET_CHANGED');
  });
  it('hands the wallet a request as good as what was agreed without asking anything', async () => {
    const { start, prepare, h, run } = await started(owner => agreed(owner, units => units * 99n / 100n)); await start();
    const ready = await prepare(); expect(ready.changes).toBeUndefined(); expect(ready.prepared.kind).toBe('EVM_WALLET_BATCH'); expect(await group(h, run.runId)).toMatchObject({ state: 'PREPARED' });
    // BUILD-FLOFI-HARDENING-002 (P02): from here the coin it was prepared with is what this wallet's open work holds for gas.
    const g = await group(h, run.runId), fee = g.prepared!.fee as { maxCost: string }, read = async (at: Date) => { const open = await commitmentsOf(t.db, h.d.tenantId, { ...h.evm, namespace: 'eip155' }, at, { gasApart: true }); return open.ok ? [...open.gas!] : open.code; };
    expect(BigInt(fee.maxCost)).toBeGreaterThan(0n); expect(await read(h.d.now())).toEqual([[`${networkIdentity(g.chain)!.key}:native`, BigInt(fee.maxCost)]]); expect(await read(g.validUntil!)).toEqual([]);
  });
  it('withholds one that brings less: nothing is stored or handed out, and the run can still be ended at once', async () => {
    const { start, prepare, h, run, approval, wallets } = await started(owner => agreed(owner, (units, step) => step ? units * 2n : units)); await start();
    const asked = await prepare(); expect(asked).toMatchObject({ prepared: { kind: 'AUTHORIZATION_RENEWAL_REQUIRED' }, handout: null, validUntil: null, changes: [{ step: 1, kind: 'MINIMUM' }] }); expect(asked.prepared).not.toHaveProperty('request'); expect(asked.prepared).not.toHaveProperty('group');
    expect(await group(h, run.runId)).toMatchObject({ state: 'PLANNED', prepared: null }); expect((await workflowRunCancel(h.surface, approval.approvalId, wallets)).view.workflowRun!.run.state).toBe('CANCELLED');
  });
  it('goes on with the new bound its owner agreed to, and with no other', async () => {
    const { start, prepare, renew, h, run } = await started(owner => agreed(owner, (units, step) => step ? units * 2n : units)); await start();
    const [change] = (await prepare()).changes as readonly [TermChange]; expect(BigInt(change.now)).toBeLessThan(BigInt(change.agreed!));
    for (const other of [null, [], [{ ...change, step: 7 }], [{ ...change, asset: `${NETWORK}:native` }], [{ ...change, now: '0' }], [{ ...change, kind: 'RECIPIENT' }]]) await expect(renew(other)).rejects.toThrow('AUTHORIZATION_PLAN_MISMATCH');
    // Still short of what the quote brings now: it is asked again, and nothing left the server.
    expect((await renew([{ ...change, now: (BigInt(change.agreed!) - 1n).toString() }])).changes).toHaveLength(1);
    const ready = await renew([change]); expect(ready.changes).toBeUndefined(); expect(ready.prepared.kind).toBe('EVM_WALLET_BATCH');
    expect((await h.store.authorizationFacts(run.runId)).map(fact => fact.kind)).toEqual(['AUTHORIZATION_BOUND', 'AUTHORIZATION_RENEWED', 'AUTHORIZATION_RENEWED']);
  });
  it('takes an answer from another tab that is agreed to already as no news, and stops being asked for ever', async () => {
    const { start, prepare, renew, h, run } = await started(owner => agreed(owner, (units, step) => step ? units * 2n : units)); await start();
    const [change] = (await prepare()).changes as readonly [TermChange]; const taken = await renew([change]); expect(taken.changes).toBeUndefined(); expect((await renew([{ ...change, now: (BigInt(change.now) + 1n).toString() }], taken.handout)).prepared.kind).toBe('EVM_WALLET_BATCH');
    expect(await h.store.authorizationFacts(run.runId)).toHaveLength(2);
    for (let left = BigInt(change.now) - 1n, count = 2; count <= MOST_RENEWALS; left -= 1n, count += 1) await h.store.atomically(run.runId, scope => scope.appendEvent('AUTHORIZATION_RENEWED', null, { group: 0, changes: [{ ...change, now: left.toString() }] }));
    await expect(renew([{ ...change, now: '1' }], taken.handout)).rejects.toThrow('AUTHORIZATION_PLAN_MISMATCH'); expect(await h.store.authorizationFacts(run.runId)).toHaveLength(MOST_RENEWALS + 1);
  });
  it('refuses a request that spends more than was agreed, whatever its owner would say', async () => {
    const { start, prepare } = await started(async owner => { const terms = await agreed(owner); return { ...terms, steps: terms.steps.map((step, index) => index ? step : { ...step, spends: [{ ...step.spends[0]!, units: '9000000' }] }) }; }); await start();
    await expect(prepare()).rejects.toThrow('AUTHORIZATION_PLAN_MISMATCH');
  });
});
