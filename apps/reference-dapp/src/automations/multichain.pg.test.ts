// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-AUTOMATION-MULTICHAIN-001 on a disposable loopback PostgreSQL: Arbitrum One (USDC ⇄ WETH) and Robinhood Chain (USDG ⇄ WETH) through the
 * existing automation lifecycle, with the real shared platform (handoff store, claim/apply on the /approve surface) and an engine runtime with no
 * execution path. Prices are scripted (evidence MOCKED); nothing is quoted, signed or sent here:
 *
 *   rule → persisted canonical swap → due slot or price crossing → occurrence → the owner opens it → AUTOMATION_RULE handoff
 *   → claim by the owner's proven EVM wallet only → the exact canonical workflow is applied → the occurrence completes in the history.
 *
 * Plus: the mainnet hand-off policy closes a network until it is listed, a Solana wallet cannot own these routes, and Base, Ethereum and Solana
 * keep their routes. BUILD-FLOFI-PRODUCTION-CORRECTIONS-001: every case runs for native ETH and for WETH, each trading exactly the asset named, and a
 * rule bound to WETH keeps WETH through a schedule change.
 */
import { createLogger, createPostgresWorkQueue } from '@defi-workflow-engine/cloud-runtime';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestDatabase, type TestDatabase } from '../../../../packages/cloud-runtime/test/pg-harness.ts';
import { composeStrategy } from '../engine/strategy-engine';
import { applyApproval, claimApproval, PlatformRefusal, type WalletRef } from '../platform/index.ts';
import { automationHarness, ethDip, OWNER_A, OWNER_B, weeklyDca, type Harness } from './automation.test-harness.ts';
import { dispatchAutomations } from './dispatch.ts';
import type { Owner } from './store.ts';

let t: TestDatabase;
beforeAll(async () => { t = await createTestDatabase(); });
afterAll(async () => { await t?.drop(); });
beforeEach(async () => { await t.db.query('TRUNCATE automation_notifications, automation_evaluations, automation_occurrences, automation_rules, work_items, saved_workflows, mcp_handoffs, mcp_rate_limits CASCADE'); });

const silent = createLogger({ service: 'test', sink: () => undefined });
const dispatch = (h: Harness) => dispatchAutomations(h.rt(), createPostgresWorkQueue({ db: t.db, ownerId: 'w', tenantId: 'default' }), silent, 'w');
const wallet = (owner: Owner): WalletRef => ({ namespace: owner.namespace, address: owner.address });
const secretOf = (url: string) => decodeURIComponent(new URL(url).hash.slice(1));
const refusal = async (work: Promise<unknown>) => { try { await work; return 'NO_REFUSAL'; } catch (e) { return e instanceof PlatformRefusal || e instanceof Error ? e.message : String(e); } };
const SOLANA_OWNER: Owner = { namespace: 'solana', address: '9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM' };
const occurrences = (ruleId: string) => t.db.query<{ trigger_key: string; state: string; kind: string; spend_amount: string | null }>(
  'SELECT trigger_key, state, kind, spend_amount::text FROM automation_occurrences WHERE rule_id = $1 ORDER BY created_at', [ruleId]).then(r => r.rows);
const NETWORKS = [
  { network: 'arbitrum-one', label: 'Arbitrum One', quote: 'USDC', flow: 'arbitrum-swap', asset: 'ETH' },
  { network: 'arbitrum-one', label: 'Arbitrum One', quote: 'USDC', flow: 'arbitrum-swap', asset: 'WETH' },
  { network: 'robinhood', label: 'Robinhood Chain', quote: 'USDG', flow: 'robinhood-swap', asset: 'ETH' },
  { network: 'robinhood', label: 'Robinhood Chain', quote: 'USDG', flow: 'robinhood-swap', asset: 'WETH' },
] as const;
const ALL_MAINNETS = ['base', 'ethereum', 'solana', 'arbitrum-one', 'robinhood'];

describe.each(NETWORKS)('BUILD-FLOFI-AUTOMATION-MULTICHAIN-001 $label automations of $asset', ({ network, label, quote, flow, asset }) => {
  const buy = (amount: string) => ({ kind: 'ROUTE', asset, side: 'BUY', network, amount, slippageBps: 50 });
  const routeOf = (routes: readonly { readonly network: string; readonly asset: string }[]) => routes.find(r => r.network === network && r.asset === asset);

  it('is closed until the hand-off policy lists the network, and is owned by an EVM wallet only', async () => {
    const closed = automationHarness(t.db, { mainnetNetworks: ['base', 'ethereum', 'solana'] });
    await expect(closed.service().create(OWNER_A, weeklyDca({ action: buy('50') }))).rejects.toThrow('MAINNET_HANDOFF_DISABLED_BY_POLICY');
    expect(routeOf((await closed.service().overview(OWNER_A)).capabilities.routes)).toMatchObject({ executable: false,
      reason: 'MAINNET_HANDOFF_DISABLED_BY_POLICY', networkLabel: label, quote, base: asset, fundsClass: 'REAL_FUNDS' });
    const open = automationHarness(t.db, { mainnetNetworks: [network] });
    expect(routeOf((await open.service().overview(OWNER_A)).capabilities.routes)).toMatchObject({ asset, executable: true, reason: null, quote, base: asset });
    await expect(open.service().create(SOLANA_OWNER, weeklyDca({ action: buy('50') }))).rejects.toThrow('AUTOMATION_WALLET_NAMESPACE_MISMATCH');
    expect(routeOf((await open.service().overview(SOLANA_OWNER)).capabilities.routes)).toMatchObject({ executable: false, reason: 'AUTOMATION_WALLET_NAMESPACE_MISMATCH' });
  });

  it('a weekly purchase: persisted swap → due slot → occurrence → the owner\'s approval → the exact workflow applied → history', async () => {
    const h = automationHarness(t.db, { mainnetNetworks: [network] });
    const rule = await h.service().create(OWNER_A, weeklyDca({ action: buy('50') }));
    expect(rule.action).toMatchObject({ network, networkLabel: label, inputAsset: quote, outputAsset: asset, amount: '50', side: 'BUY', fundsClass: 'REAL_FUNDS' });
    const row = (await t.db.query('SELECT execution_mode, action_strategy FROM automation_rules WHERE rule_id = $1', [rule.ruleId])).rows[0]!;
    expect(row).toMatchObject({ execution_mode: 'CONFIRM_EACH_TIME', action_strategy: { action: 'swap', network, inputAsset: quote, outputAsset: asset, amount: '50', slippageBps: 50 } });
    // A scheduled purchase reads no price: the due slot alone proposes it (Monday 2026-10-12 09:00 Europe/Lisbon).
    h.set('2026-10-12T08:00:30Z');
    await dispatch(h);
    expect(await occurrences(rule.ruleId)).toEqual([{ trigger_key: 'slot:2026-10-12T09:00', state: 'PENDING_OWNER', kind: 'SCHEDULE', spend_amount: '50.000000000000000000' }]);
    const [occurrence] = (await h.service().overview(OWNER_A)).pending;
    expect(occurrence).toMatchObject({ kind: 'SCHEDULE', action: { network, inputAsset: quote, outputAsset: asset, amount: '50' } });

    const opened = await h.service().open(OWNER_A, occurrence!.occurrenceId);
    // The proposal is handed to this network's own owner-wallet swap flow, never another network's.
    const handoff = (await t.db.query<{ plan: { kind: string; flow: string | null } }>('SELECT plan FROM mcp_handoffs')).rows[0]!;
    expect(handoff.plan).toMatchObject({ kind: 'SINGLE_FLOW', flow });
    const surface = h.surface(), secret = secretOf(opened.approvalUrl);
    expect(await refusal(claimApproval(surface, secret, [wallet(OWNER_B)], false, h.now()))).toBe('AUTOMATION_OWNER_MISMATCH');
    expect(await refusal(claimApproval(surface, secret, [wallet(SOLANA_OWNER)], false, h.now()))).toBe('EVM_WALLET_PROOF_REQUIRED');
    const claimed = await claimApproval(surface, secret, [wallet(OWNER_A)], false, h.now());
    // The proposal the owner simulates, reviews and signs in their own flow is exactly the canonical swap on this network.
    const canonical = composeStrategy({ action: 'swap', network, inputAsset: quote, outputAsset: asset, amount: '50', slippageBps: 50 });
    if (!canonical.ok) throw new Error(canonical.code);
    expect(claimed.view.automationOwner).toBe(OWNER_A.address);
    expect(claimed.workflowHash).toBe(canonical.workflowHash);
    expect(await refusal(applyApproval(surface, secret, [wallet(OWNER_A)], { ...canonical.workflow, revision: 99 }, h.now()))).toBe('HANDOFF_WORKFLOW_MISMATCH');
    // An edited trade (another amount) is not this proposal either.
    const edited = composeStrategy({ action: 'swap', network, inputAsset: quote, outputAsset: asset, amount: '51', slippageBps: 50 });
    if (!edited.ok) throw new Error(edited.code);
    expect(await refusal(applyApproval(surface, secret, [wallet(OWNER_A)], edited.workflow, h.now()))).toBe('HANDOFF_WORKFLOW_MISMATCH');
    // Nor is the same trade in the other ether (WETH for native ETH, or native ETH for WETH): never substituted.
    const other = composeStrategy({ action: 'swap', network, inputAsset: quote, outputAsset: asset === 'ETH' ? 'WETH' : 'ETH', amount: '50', slippageBps: 50 });
    if (!other.ok) throw new Error(other.code);
    expect(await refusal(applyApproval(surface, secret, [wallet(OWNER_A)], other.workflow, h.now()))).toBe('HANDOFF_WORKFLOW_MISMATCH');
    expect((await applyApproval(surface, secret, [wallet(OWNER_A)], canonical.workflow, h.now())).status).toBe('APPLIED');
    await dispatch(h);
    const history = await h.service().history(OWNER_A, rule.ruleId);
    expect(history.occurrences[0]).toMatchObject({ state: 'COMPLETED', outcome: 'APPROVAL_APPLIED', approval: { status: 'APPLIED' } });
    expect(history.entries.map(e => e.outcome)).toEqual(expect.arrayContaining(['TRIGGERED', 'APPROVAL_REQUESTED', 'APPROVAL_APPLIED']));
  });

  it('a price-triggered purchase and sale observe the same ETH price: one occurrence per crossing', async () => {
    const h = automationHarness(t.db, { mainnetNetworks: [network] });
    h.prices.set('ETH', '3200', h.now());
    const dip = await h.service().create(OWNER_A, ethDip({ action: buy('100') }));
    const rally = await h.service().create(OWNER_A, ethDip({ name: 'ETH rally', condition: { type: 'PRICE_ABOVE', asset: 'ETH', threshold: '3500', checkEveryMinutes: 15 },
      action: { kind: 'ROUTE', asset, side: 'SELL', network, amount: '0.02', slippageBps: 50 },
      limits: { maxAmountPerExecution: '0.02', maxAmountPerPeriod: null, maxOccurrencesPerPeriod: null, cooldownMinutes: 0, maxSlippageBps: null } }));
    expect(rally.action).toMatchObject({ network, inputAsset: asset, outputAsset: quote, side: 'SELL' });
    await dispatch(h);
    for (const price of ['2950', '2900', '3600']) { h.advance(15 * 60_000); h.prices.set('ETH', price, h.now()); await dispatch(h); }
    expect((await occurrences(dip.ruleId)).map(o => [o.trigger_key, o.kind, o.state, o.spend_amount])).toEqual([['price:1', 'PRICE', 'PENDING_OWNER', '100.000000000000000000']]);
    expect((await occurrences(rally.ruleId)).map(o => [o.trigger_key, o.kind, o.state, o.spend_amount])).toEqual([['price:1', 'PRICE', 'PENDING_OWNER', '0.020000000000000000']]);
    // A met condition prepared a proposal only: no hand-off exists until the owner opens it.
    expect((await t.db.query('SELECT count(*)::int AS n FROM mcp_handoffs')).rows[0]!.n).toBe(0);
  });

  it('pause, resume and archive manage the rule as on every other network', async () => {
    const h = automationHarness(t.db, { mainnetNetworks: [network] });
    const rule = await h.service().create(OWNER_A, weeklyDca({ action: buy('50') }));
    const paused = await h.service().setState(OWNER_A, rule.ruleId, rule.version, 'PAUSE');
    expect(paused.state).toBe('PAUSED');
    h.set('2026-10-12T08:00:30Z'); await dispatch(h);
    expect(await occurrences(rule.ruleId)).toEqual([]);
    const resumed = await h.service().setState(OWNER_A, rule.ruleId, paused.version, 'RESUME');
    expect(resumed.state).toBe('ACTIVE');
    expect((await h.service().setState(OWNER_A, rule.ruleId, resumed.version, 'ARCHIVE')).state).toBe('ARCHIVED');
  });

  it('a schedule change keeps exactly the asset the rule trades (a rule bound to WETH stays WETH; one bound to native ETH stays ETH)', async () => {
    const h = automationHarness(t.db, { mainnetNetworks: [network] });
    const rule = await h.service().create(OWNER_A, weeklyDca({ action: buy('50') }));
    const { created } = await h.service().replace(OWNER_A, rule.ruleId, rule.version, { schedule: { frequency: 'WEEKLY', weekday: 5, time: '09:30' } });
    expect(created.action).toEqual(rule.action);
    expect(created.action).toMatchObject({ inputAsset: quote, outputAsset: asset });
  });
});

describe('BUILD-FLOFI-AUTOMATION-MULTICHAIN-001 existing networks are preserved', () => {
  it('with every mainnet listed, Base, Ethereum and Solana keep their routes beside Arbitrum One and Robinhood Chain', async () => {
    const h = automationHarness(t.db, { mainnetNetworks: ALL_MAINNETS });
    const evm = (await h.service().overview(OWNER_A)).capabilities.routes, sol = (await h.service().overview(SOLANA_OWNER)).capabilities.routes;
    // The tests run with the engineering network scope, which also lists the test-network routes: the real-funds routes are compared here.
    const mainnet = (routes: typeof evm) => routes.filter(r => r.executable && r.fundsClass === 'REAL_FUNDS').map(r => [r.asset, r.network, r.quote, r.base]);
    // BUILD-FLOFI-PRODUCTION-CORRECTIONS-001: native ETH and WETH are each their own route on every EVM mainnet.
    expect(mainnet(evm)).toEqual([['ETH', 'base', 'USDC', 'ETH'], ['ETH', 'ethereum', 'USDC', 'ETH'], ['ETH', 'arbitrum-one', 'USDC', 'ETH'], ['ETH', 'robinhood', 'USDG', 'ETH'],
      ['WETH', 'base', 'USDC', 'WETH'], ['WETH', 'ethereum', 'USDC', 'WETH'], ['WETH', 'arbitrum-one', 'USDC', 'WETH'], ['WETH', 'robinhood', 'USDG', 'WETH']]);
    expect(mainnet(sol)).toEqual([['SOL', 'solana', 'USDC', 'SOL']]);
    for (const network of ['base', 'ethereum']) for (const asset of ['ETH', 'WETH']) {
      const rule = await h.service().create(OWNER_A, weeklyDca({ name: `Weekly ${asset} ${network}`, action: { kind: 'ROUTE', asset, side: 'BUY', network, amount: '50', slippageBps: 50 } }));
      expect(rule.action).toMatchObject({ network, inputAsset: 'USDC', outputAsset: asset });
    }
    const solRule = await h.service().create(SOLANA_OWNER, weeklyDca({ name: 'Weekly SOL', action: { kind: 'ROUTE', asset: 'SOL', side: 'BUY', network: 'solana', amount: '50', slippageBps: 50 } }));
    expect(solRule.action).toMatchObject({ network: 'solana', inputAsset: 'USDC', outputAsset: 'SOL' });
    h.set('2026-10-12T08:00:30Z');
    await dispatch(h);
    const [proposal] = (await h.service().overview(SOLANA_OWNER)).pending;
    const secret = secretOf((await h.service().open(SOLANA_OWNER, proposal!.occurrenceId)).approvalUrl);
    const surface = h.surface();
    expect(await refusal(claimApproval(surface, secret, [wallet(OWNER_A)], false, h.now()))).toBe('SOLANA_WALLET_PROOF_REQUIRED');
    const claimed = await claimApproval(surface, secret, [wallet(OWNER_A), wallet(SOLANA_OWNER)], false, h.now());
    expect(claimed.view).toMatchObject({ walletNamespace: 'solana', automationOwner: SOLANA_OWNER.address });
    const exact = composeStrategy({ action: 'swap', network: 'solana', inputAsset: 'USDC', outputAsset: 'SOL', amount: '50', slippageBps: 50 });
    if (!exact.ok) throw new Error(exact.code);
    expect(claimed.workflowHash).toBe(exact.workflowHash);
    expect(claimed.workflow).toEqual(exact.workflow);
  });
});
