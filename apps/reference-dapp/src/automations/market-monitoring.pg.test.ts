// SPDX-License-Identifier: AGPL-3.0-only
/**
 * CG-008 on a disposable loopback PostgreSQL: token conditions and watches through the existing automation lifecycle (service, scheduler, evaluator,
 * occurrences, notifications and owner isolation), observed through a scripted token source standing in for CoinGecko (evidence MOCKED). The engine
 * runtime stub has no execution path: an occurrence is a proposal its owner would still quote, simulate, review and sign.
 */
import { readFile } from 'node:fs/promises';
import { createLogger, createPostgresWorkQueue, type Database } from '@defi-workflow-engine/cloud-runtime';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestDatabase, type TestDatabase } from '../../../../packages/cloud-runtime/test/pg-harness.ts';
import { resetNetworkCatalogs } from '../domain/asset-catalogs.ts';
import { baseCatalog } from '../server/base-mainnet.test-harness.ts';
import { automationHarness, OWNER_A, OWNER_B, scriptedTokens, type Harness } from './automation.test-harness.ts';
import { dispatchAutomations } from './dispatch.ts';
import { evaluateRule } from './evaluator.ts';
import { newAutomationId } from './runtime.ts';
import type { Owner } from './store.ts';
import type { MarketToken } from './trigger.ts';
import { draftOfReuse, editableRule, editWaits, initialDraft, inputOfRule, reusableRule, reusedInput } from '../domain/automation-form.ts';

// The official Base token list as this deployment would read it: available, or temporarily unreadable (never the network).
const official = vi.hoisted(() => ({ available: true, reads: 0, without: '' }));
vi.mock('../server/catalog-networks.ts', async original => {
  const actual = await original<typeof import('../server/catalog-networks.ts')>();
  return { ...actual, CATALOG_NETWORKS: { ...actual.CATALOG_NETWORKS, base: { ...actual.CATALOG_NETWORKS.base, mode: () => 'live' as const, catalogFor: () => async () => {
    official.reads++;
    if (!official.available) throw new Error('BASE_TOKEN_LIST_UNAVAILABLE');
    const list = baseCatalog(); return official.without ? { ...list, assets: list.assets.filter(asset => asset.address?.toLowerCase() !== official.without) } : list;
  } } } };
});

let t: TestDatabase;
beforeAll(async () => { t = await createTestDatabase(); });
afterAll(async () => { await t?.drop(); });
beforeEach(async () => { await t.db.query('TRUNCATE automation_notifications, automation_evaluations, automation_occurrences, automation_rules, automation_link_codes, automation_notification_targets, channel_conversations, work_items, mcp_handoffs, mcp_rate_limits CASCADE'); });

const BONK: MarketToken = { network: 'solana', mint: 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263', decimals: 5, symbol: 'BONK' };
const WIF: MarketToken = { network: 'solana', mint: 'EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm', decimals: 6, symbol: 'WIF' };
const SOLANA_OWNER: Owner = { namespace: 'solana', address: '9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM' };
const silent = createLogger({ service: 'test', sink: () => undefined });
const dispatch = (h: Harness, db: Database = t.db, worker = 'w1') => dispatchAutomations(h.rt(db), createPostgresWorkQueue({ db, ownerId: worker, tenantId: 'default' }), silent, worker);
const occurrences = (ruleId: string) => t.db.query<{ trigger_key: string; state: string; kind: string; spend_amount: string | null; observation: Record<string, unknown> }>(
  'SELECT trigger_key, state, kind, spend_amount::text, observation FROM automation_occurrences WHERE rule_id = $1 ORDER BY created_at', [ruleId]).then(r => r.rows);
const outcomes = (ruleId: string) => t.db.query<{ outcome: string }>('SELECT outcome FROM automation_evaluations WHERE rule_id = $1 ORDER BY evaluation_id', [ruleId])
  .then(r => r.rows.map(row => row.outcome));
const NO_LIMITS = { maxAmountPerExecution: null, maxAmountPerPeriod: null, maxOccurrencesPerPeriod: null, cooldownMinutes: 0, maxSlippageBps: null };
/** "Notify me when BONK rises above $0.00002", checked every 15 minutes, by exact mint. */
const tokenAlert = (patch: Record<string, unknown> = {}) => ({ version: 1, kind: 'PRICE_TRIGGER', name: 'BONK price alert', timezone: 'UTC',
  condition: { type: 'PRICE_ABOVE', asset: 'TOKEN', token: BONK, threshold: '0.00002', checkEveryMinutes: 15 }, action: null, limits: NO_LIMITS, expiresAt: null, ...patch });
const buyBonk = { kind: 'ROUTE', asset: 'TOKEN', token: BONK, side: 'BUY', network: 'solana', amount: '10', slippageBps: 50 };
function harness(options: { readonly mainnet?: boolean; readonly tokens?: boolean } = {}) {
  const tokens = scriptedTokens();
  const h = automationHarness(t.db, { ...options.tokens === false ? {} : { tokens: tokens.source }, ...options.mainnet ? { mainnetNetworks: ['solana'] } : {} });
  return { h, tokens };
}

describe('CG-008 token price conditions through the existing lifecycle', () => {
  it('serializes retries by Chat proposal per owner while retaining intentional identical alerts', async () => {
    const { h } = harness();
    const proposalId = 'chat-proposal-1';
    const create = () => h.service().create(OWNER_A, tokenAlert(), proposalId);
    const [first, concurrent] = await Promise.all([create(), create()]);
    expect(first.ruleId).toBe(concurrent.ruleId);
    expect((await create()).ruleId).toBe(first.ruleId);
    expect(await outcomes(first.ruleId)).toEqual(['AUTOMATION_CREATED']);
    expect((await h.service().overview(OWNER_A)).rules).toMatchObject([{ ruleId: first.ruleId, proposalId }]);
    await expect(h.service().create(OWNER_A, tokenAlert({ name: 'Different' }), proposalId)).rejects.toThrow('IDEMPOTENCY_KEY_REUSED');
    expect((await h.service().create(OWNER_A, tokenAlert(), 'chat-proposal-2')).ruleId).not.toBe(first.ruleId);
    expect((await h.service().create(OWNER_B, tokenAlert(), proposalId)).ruleId).not.toBe(first.ruleId);
    expect((await h.service().overview(OWNER_A)).rules).toHaveLength(2);
    await h.service().setState(OWNER_A, first.ruleId, first.version, 'ARCHIVE');
    expect(await create()).toMatchObject({ ruleId: first.ruleId, state: 'ARCHIVED' });
  });
  it('notify-only: arms, one occurrence per crossing, nothing while still met, rearms, and a new crossing is a new occurrence', async () => {
    const { h, tokens } = harness();
    tokens.set(BONK, '0.000015', h.now());
    const rule = await h.service().create(OWNER_A, tokenAlert());
    expect(rule).toMatchObject({ kind: 'PRICE_TRIGGER', action: null, condition: { type: 'PRICE_ABOVE', asset: 'TOKEN', token: BONK, threshold: '0.00002', effectiveThreshold: '0.00002' } });
    await dispatch(h);
    for (const price of ['0.000021', '0.000022', '0.000023', '0.000019', '0.000025']) {
      h.advance(15 * 60_000); tokens.set(BONK, price, h.now()); await dispatch(h);
    }
    const found = await occurrences(rule.ruleId);
    expect(found.map(o => [o.trigger_key, o.kind, o.state, o.spend_amount])).toEqual([['price:1', 'PRICE', 'PENDING_OWNER', null], ['price:2', 'PRICE', 'PENDING_OWNER', null]]);
    // The occurrence keeps what was observed: the exact token, its price at 18 decimals' precision, the source and its evidence level.
    expect(found[0]!.observation).toMatchObject({ asset: 'TOKEN', token: BONK, priceUsd: '0.000021', source: 'FIXTURE', evidence: 'MOCKED', provider: 'coingecko' });
    expect(await outcomes(rule.ruleId)).toEqual(['AUTOMATION_CREATED', 'ARMED', 'TRIGGERED', 'CONDITION_STILL_MET', 'REARMED', 'TRIGGERED']);
  });
  it('a failed, rate-limited or stale observation changes nothing and prepares nothing', async () => {
    const { h, tokens } = harness({ mainnet: true });
    tokens.set(BONK, '0.000015', h.now());
    const rule = await h.service().create(SOLANA_OWNER, tokenAlert({ action: buyBonk, limits: { ...NO_LIMITS, maxAmountPerExecution: '10' } }));
    await dispatch(h);
    h.advance(15 * 60_000); tokens.fail(BONK, 'PRICE_SOURCE_RATE_LIMITED'); await dispatch(h);
    h.advance(15 * 60_000); tokens.fail(BONK, 'PRICE_NOT_STATED'); await dispatch(h);
    h.advance(15 * 60_000); tokens.set(BONK, '0.00009', new Date(h.now().getTime() - 10 * 60_000)); await dispatch(h);    // ten minutes old
    expect(await occurrences(rule.ruleId)).toEqual([]);
    expect((await h.store.ruleById(rule.ruleId))?.triggerState).toMatchObject({ armed: true, epoch: 1 });
    expect(await outcomes(rule.ruleId)).toEqual(['AUTOMATION_CREATED', 'ARMED', 'PRICE_SOURCE_RATE_LIMITED', 'PRICE_NOT_STATED', 'PRICE_STALE']);
    h.advance(15 * 60_000); tokens.set(BONK, '0.00009', h.now()); await dispatch(h);
    expect((await occurrences(rule.ruleId)).map(o => o.trigger_key)).toEqual(['price:1']);
  });
  it('competing evaluators of one crossing create exactly one occurrence', async () => {
    const { h, tokens } = harness();
    tokens.set(BONK, '0.000015', h.now());
    const rule = await h.service().create(OWNER_A, tokenAlert());
    await dispatch(h);
    h.advance(15 * 60_000); tokens.set(BONK, '0.00003', h.now());
    const rt = h.rt(t.open(2)), deps = { store: rt.store, price: rt.price, tokens: rt.tokens, log: rt.log, now: rt.now, newId: newAutomationId };
    const results = await Promise.all(Array.from({ length: 8 }, () => evaluateRule(deps, rule.ruleId)));
    expect(results.filter(r => r.kind === 'COMMITTED' && r.occurrence)).toHaveLength(1);
    expect((await occurrences(rule.ruleId)).map(o => o.trigger_key)).toEqual(['price:1']);
  });
});

describe('CG-008 a prepared Solana swap, only through the existing binding, gates and owner wallet', () => {
  it('binds USDC into the exact mint through the Solana Jupiter route; a crossing proposes it to its owner, nothing is signed or sent', async () => {
    const { h, tokens } = harness({ mainnet: true });
    tokens.set(BONK, '0.000015', h.now());
    const rule = await h.service().create(SOLANA_OWNER, tokenAlert({ action: buyBonk, limits: { ...NO_LIMITS, maxAmountPerExecution: '10' } }));
    expect(rule.action).toMatchObject({ network: 'solana', inputAsset: 'USDC', outputAsset: `${BONK.mint}@5`, amount: '10', side: 'BUY', fundsClass: 'REAL_FUNDS' });
    const row = (await t.db.query('SELECT execution_mode, action_strategy FROM automation_rules WHERE rule_id = $1', [rule.ruleId])).rows[0]!;
    expect(row).toMatchObject({ execution_mode: 'CONFIRM_EACH_TIME', action_strategy: { action: 'swap', network: 'solana', inputAsset: 'USDC', outputAsset: `${BONK.mint}@5`, amount: '10' } });
    await dispatch(h);
    h.advance(15 * 60_000); tokens.set(BONK, '0.000021', h.now()); await dispatch(h);
    // A proposal awaiting its owner: no approval, signature or transaction exists until the owner opens it in their own wallet.
    expect((await occurrences(rule.ruleId)).map(o => [o.trigger_key, o.state, o.spend_amount])).toEqual([['price:1', 'PENDING_OWNER', '10.000000000000000000']]);
    expect((await t.db.query('SELECT count(*)::int AS n FROM mcp_handoffs')).rows[0]!.n).toBe(0);
  });
  it('refuses a swap the policy does not hand off, another wallet kind, another mint, and a token rule where no token source exists', async () => {
    const closed = harness();
    await expect(closed.h.service().create(SOLANA_OWNER, tokenAlert({ action: buyBonk, limits: { ...NO_LIMITS, maxAmountPerExecution: '10' } }))).rejects.toThrow('MAINNET_HANDOFF_DISABLED_BY_POLICY');
    const open = harness({ mainnet: true });
    await expect(open.h.service().create(OWNER_A, tokenAlert({ action: buyBonk, limits: { ...NO_LIMITS, maxAmountPerExecution: '10' } })))
      .rejects.toThrow('AUTOMATION_WALLET_NAMESPACE_MISMATCH');
    await expect(open.h.service().create(SOLANA_OWNER, tokenAlert({ action: { ...buyBonk, token: WIF }, limits: { ...NO_LIMITS, maxAmountPerExecution: '10' } })))
      .rejects.toThrow('AUTOMATION_ACTION_ASSET_MISMATCH');
    await expect(harness({ tokens: false }).h.service().create(OWNER_A, tokenAlert())).rejects.toThrow('PRICE_ASSET_NOT_OBSERVABLE');
  });
  it('BUILD-FLOFI-PRODUCT-FIX-008 (P05): never creates a monitoring for a token CoinGecko has no price for, on any surface; a read that failed proves nothing', async () => {
    const { h, tokens } = harness(), rules = async () => (await t.db.query('SELECT count(*)::int AS n FROM automation_rules')).rows[0]!.n as number, before = await rules();
    const watch = { version: 1, kind: 'DAILY_WATCH', name: 'Round', schedule: { frequency: 'DAILY', weekday: null, time: '09:00', timezone: 'UTC' }, watch: { assets: ['SOL'], tokens: [BONK, WIF] }, expiresAt: null };
    tokens.set(WIF, '1', h.now()); tokens.fail(BONK, 'PRICE_NOT_STATED');
    await expect(h.service().create(OWNER_A, tokenAlert())).rejects.toThrow('PRICE_NOT_STATED');
    await expect(h.service().create(OWNER_A, watch)).rejects.toThrow('PRICE_NOT_STATED');
    tokens.fail(BONK, 'PRICE_ASSET_UNSUPPORTED');
    await expect(h.service().create(OWNER_A, watch)).rejects.toThrow('PRICE_ASSET_NOT_OBSERVABLE');
    expect(await rules()).toBe(before);
    tokens.fail(BONK, 'PRICE_SOURCE_RATE_LIMITED');
    expect(await h.service().create(OWNER_A, watch)).toMatchObject({ state: 'ACTIVE' });
    // The deployment's CoinGecko key is shared: one owner's checks are bounded, and none is made past the limit.
    tokens.fail(BONK, 'PRICE_NOT_STATED');
    for (let n = 0; n < 40; n++) await h.service().create(OWNER_B, watch).catch(() => null);
    const read = tokens.calls.length;
    await expect(h.service().create(OWNER_B, watch)).rejects.toThrow('AUTOMATION_PRICE_CHECK_LIMITED'); expect(tokens.calls.length).toBe(read);
  });
});

describe('CG-008 token watches, capabilities and isolation', () => {
  it('a daily watch reads its tokens in one batch and reports each by exact mint beside the observed assets', async () => {
    const { h, tokens } = harness();
    const rule = await h.service().create(OWNER_A, { version: 1, kind: 'DAILY_WATCH', name: 'Morning tokens', schedule: { frequency: 'DAILY', weekday: null, time: '09:00', timezone: 'UTC' },
      watch: { assets: ['SOL'], tokens: [BONK, WIF] }, expiresAt: null });
    expect(rule.watch).toEqual({ assets: ['SOL'], tokens: [BONK, WIF] });
    h.set('2026-10-09T09:00:30Z');
    h.prices.set('SOL', '150', h.now()); tokens.set(BONK, '0.0000123456789', h.now()); tokens.fail(WIF, 'PRICE_SOURCE_RATE_LIMITED');
    // The rule's creation checked that its tokens have a price; the round below reads them again, once.
    tokens.calls.length = 0;
    await dispatch(h);
    const [watched] = await occurrences(rule.ruleId);
    expect(watched).toMatchObject({ kind: 'WATCH', state: 'PENDING_OWNER' });
    const assets = (watched!.observation as { assets: Record<string, unknown>[] }).assets;
    expect(assets).toEqual([expect.objectContaining({ asset: 'SOL', priceUsd: '150' }), expect.objectContaining({ asset: 'TOKEN', token: BONK, priceUsd: '0.0000123456789', source: 'FIXTURE' }),
      expect.objectContaining({ asset: 'TOKEN', token: WIF, code: 'PRICE_SOURCE_RATE_LIMITED' })]);
    expect(tokens.calls).toEqual([[BONK.mint, WIF.mint]]);
  });
  it('states the token source and its freshness, and never shows one owner\'s token rule to another', async () => {
    const { h, tokens } = harness();
    tokens.set(BONK, '0.000015', h.now());
    const rule = await h.service().create(OWNER_A, tokenAlert());
    expect((await h.service().overview(OWNER_A)).capabilities).toMatchObject({ tokenPrices: { source: 'fixture', maxAgeSeconds: 300, minCheckEveryMinutes: 5 } });
    expect((await harness({ tokens: false }).h.service().overview(OWNER_A)).capabilities).toMatchObject({ tokenPrices: null });
    expect((await h.service().overview(OWNER_B)).rules).toEqual([]);
    await expect(h.service().setState(OWNER_B, rule.ruleId, rule.version, 'PAUSE')).rejects.toThrow('AUTOMATION_NOT_FOUND');
    const paused = await h.service().setState(OWNER_A, rule.ruleId, rule.version, 'PAUSE');
    expect(paused.state).toBe('PAUSED');
  });
});

describe('multichain token rules', () => {
  const base: MarketToken = { network: 'base', mint: '0x4200000000000000000000000000000000000006', decimals: 18, symbol: 'WETH' };
  const other: MarketToken = { ...base, network: 'ethereum' };
  it('retains the exact condition and distinct network observations across a price crossing', async () => {
    const tokens = scriptedTokens(), h = automationHarness(t.db, { mainnetNetworks: ['base'], tokens: tokens.source });
    const input = tokenAlert({ condition: { type: 'PRICE_ABOVE', asset: 'TOKEN', token: base, threshold: '2000', checkEveryMinutes: 15 },
      action: { ...buyBonk, network: 'base', token: base }, limits: { ...NO_LIMITS, maxAmountPerExecution: '10' } });
    await expect(h.service().create(SOLANA_OWNER, input)).rejects.toThrow('AUTOMATION_WALLET_NAMESPACE_MISMATCH');
    const rule = await h.service().create(OWNER_A, input);
    expect(rule).toMatchObject({ executionMode: 'CONFIRM_EACH_TIME', condition: { token: base }, action: { network: 'base', inputAsset: 'USDC', outputAsset: 'WETH' } });
    tokens.set(base, '1900', h.now()); tokens.set(other, '2200', h.now()); await dispatch(h);
    expect((await h.store.ruleById(rule.ruleId))?.triggerState).toMatchObject({ armed: true });
    h.advance(15 * 60_000); tokens.set(base, '2100', h.now()); tokens.set(other, '1700', h.now()); await dispatch(h);
    expect(await occurrences(rule.ruleId)).toMatchObject([{ state: 'PENDING_OWNER', observation: { token: base, priceUsd: '2100' } }]);
    expect((await h.service().overview(OWNER_B)).pending).toEqual([]);
  });
  it('refuses at creation a sale no proposal could record (nothing stored); a token with a plain symbol is sold as before', async () => {
    const tokens = scriptedTokens(), h = automationHarness(t.db, { mainnetNetworks: ['base', 'solana'], tokens: tokens.source });
    // A Solana token is spent by its mint, which the store's own rule refuses: the evaluation failed and retried unseen at every crossing.
    const bonkSale = tokenAlert({ action: { ...buyBonk, side: 'SELL', amount: '1000' }, limits: { ...NO_LIMITS, maxAmountPerExecution: '1000' } });
    await expect(h.service().create(SOLANA_OWNER, bonkSale)).rejects.toThrow('AUTOMATION_TOKEN_SALE_UNAVAILABLE');
    expect((await h.service().overview(SOLANA_OWNER)).rules).toEqual([]);
    const rule = await h.service().create(OWNER_A, tokenAlert({ condition: { type: 'PRICE_ABOVE', asset: 'TOKEN', token: base, threshold: '2000', checkEveryMinutes: 15 },
      action: { ...buyBonk, network: 'base', token: base, side: 'SELL', amount: '0.1' }, limits: { ...NO_LIMITS, maxAmountPerExecution: '0.1' } }));
    tokens.set(base, '1900', h.now()); await dispatch(h);
    h.advance(15 * 60_000); tokens.set(base, '2100', h.now()); await dispatch(h);
    expect(await occurrences(rule.ruleId)).toMatchObject([{ state: 'PENDING_OWNER', observation: { token: base, priceUsd: '2100' } }]);
    expect((await h.service().overview(OWNER_A)).pending).toMatchObject([{ action: { side: 'SELL', inputAsset: 'WETH', outputAsset: 'USDC', amount: '0.1' } }]);
  });
  it('keeps scheduled watch baselines separate for the same address on two networks', async () => {
    const { h, tokens } = harness();
    const rule = await h.service().create(OWNER_A, { version: 1, kind: 'DAILY_WATCH', name: 'Two networks',
      schedule: { frequency: 'DAILY', weekday: null, time: '09:00', timezone: 'UTC' }, watch: { assets: [], tokens: [base, other] }, expiresAt: null });
    for (const day of ['09', '10']) {
      h.set(`2026-10-${day}T09:00:30Z`);
      tokens.set(base, '1', h.now()); tokens.set(other, '2', h.now()); await dispatch(h);
    }
    expect((await occurrences(rule.ruleId))[1]?.observation).toMatchObject({ assets: [{ token: base, previousPriceUsd: '1' }, { token: other, previousPriceUsd: '2' }] });
  });
});

describe('a recurring buy of any token with a supported swap, through the same lifecycle', () => {
  const CBBTC: MarketToken = { network: 'base', mint: '0xcbb7c0000ab88b473b1f5afd9ef808440eed33bf', decimals: 8, symbol: 'cbBTC' };
  const dca = (token: MarketToken, patch: Record<string, unknown> = {}) => ({ version: 1, kind: 'SCHEDULED_DCA', name: `Buy ${token.symbol}`,
    schedule: { frequency: 'DAILY', weekday: null, time: '09:00', timezone: 'UTC' }, action: { ...buyBonk, network: token.network, token, ...patch },
    limits: { ...NO_LIMITS, maxAmountPerExecution: '10' }, expiresAt: null });
  beforeEach(() => { official.available = true; resetNetworkCatalogs(); });

  it('Solana, by exact mint: created, due, proposed once, opened by its owner only; a schedule change keeps the exact token', async () => {
    const h = automationHarness(t.db, { mainnetNetworks: ['solana'] });     // a purchase observes no price: no CoinGecko source is needed
    const rule = await h.service().create(SOLANA_OWNER, dca(BONK));
    expect(rule).toMatchObject({ kind: 'SCHEDULED_DCA', executionMode: 'CONFIRM_EACH_TIME', action: { network: 'solana', inputAsset: 'USDC', outputAsset: `${BONK.mint}@5`, side: 'BUY', token: BONK } });
    const moved = await h.service().replace(SOLANA_OWNER, rule.ruleId, rule.version, { schedule: { frequency: 'DAILY', weekday: null, time: '10:00' } });
    expect(moved.created).toMatchObject({ schedule: { time: '10:00' }, action: { outputAsset: `${BONK.mint}@5`, token: BONK } });
    h.set('2026-10-09T10:00:30Z');
    await dispatch(h); await dispatch(h);
    const id = moved.created.ruleId;
    expect((await occurrences(id)).map(o => [o.trigger_key, o.kind, o.state, o.spend_amount])).toEqual([['slot:2026-10-09T10:00', 'SCHEDULE', 'PENDING_OWNER', '10.000000000000000000']]);
    expect(await occurrences(rule.ruleId)).toEqual([]);
    const [pending] = (await h.service().overview(SOLANA_OWNER)).pending;
    expect(pending).toMatchObject({ ruleId: id, action: { outputAsset: `${BONK.mint}@5`, token: BONK } });
    await expect(h.service().open(OWNER_A, pending!.occurrenceId)).rejects.toThrow('AUTOMATION_OCCURRENCE_NOT_FOUND');
    expect((await t.db.query('SELECT count(*)::int AS n FROM mcp_handoffs')).rows[0]!.n).toBe(0);
    expect((await h.service().open(SOLANA_OWNER, pending!.occurrenceId)).approvalUrl).toContain('/approve');
    expect((await t.db.query('SELECT count(*)::int AS n FROM mcp_handoffs')).rows[0]!.n).toBe(1);
  });
  it('Base, by exact contract, on instances that start with only the pinned catalog: an unreadable catalog waits, then proposes the same slot', async () => {
    const h = automationHarness(t.db, { mainnetNetworks: ['base'] });
    const rule = await h.service().create(OWNER_A, dca(CBBTC));
    expect(rule.action).toMatchObject({ network: 'base', inputAsset: 'USDC', outputAsset: 'cbBTC', side: 'BUY', token: CBBTC });
    resetNetworkCatalogs(); official.available = false;
    h.set('2026-10-09T09:00:30Z'); await dispatch(h);
    expect(await occurrences(rule.ruleId)).toEqual([]);
    expect(await h.store.ruleById(rule.ruleId)).toMatchObject({ state: 'ACTIVE', attention: null, lastOutcome: 'ASSET_CATALOG_UNAVAILABLE', nextEvaluationAt: new Date('2026-10-09T09:05:00Z') });
    h.set('2026-10-09T09:05:30Z'); await dispatch(h);
    official.available = true;
    h.set('2026-10-09T09:10:30Z'); await dispatch(h);
    expect((await occurrences(rule.ruleId)).map(o => [o.trigger_key, o.state])).toEqual([['slot:2026-10-09T09:00', 'PENDING_OWNER']]);
    expect(await outcomes(rule.ruleId)).toEqual(['AUTOMATION_CREATED', 'ASSET_CATALOG_UNAVAILABLE', 'TRIGGERED']);
    const [pending] = (await h.service().overview(OWNER_A)).pending;
    // Opening, rebinding and changing the schedule on another cold instance: a temporary failure is said as one, never as a stale rule.
    resetNetworkCatalogs(); official.available = false;
    const current = (await h.service().overview(OWNER_A)).rules[0]!;
    await expect(h.service().open(OWNER_A, pending!.occurrenceId)).rejects.toThrow('AUTOMATION_TOKEN_ROUTE_UNAVAILABLE');
    await expect(h.service().rebind(OWNER_A, rule.ruleId, current.version)).rejects.toThrow('AUTOMATION_TOKEN_ROUTE_UNAVAILABLE');
    await expect(h.service().replace(OWNER_A, rule.ruleId, current.version, { schedule: { frequency: 'DAILY', weekday: null, time: '11:00' } })).rejects.toThrow('AUTOMATION_TOKEN_ROUTE_UNAVAILABLE');
    official.available = true;
    expect((await h.service().open(OWNER_A, pending!.occurrenceId)).approvalUrl).toContain('/approve');
    resetNetworkCatalogs();
    const rebound = await h.service().rebind(OWNER_A, rule.ruleId, current.version);
    expect(rebound.action).toMatchObject({ outputAsset: 'cbBTC', token: CBBTC });
    resetNetworkCatalogs();
    expect((await h.service().replace(OWNER_A, rule.ruleId, rebound.version, { schedule: { frequency: 'DAILY', weekday: null, time: '11:00' } })).created.action)
      .toMatchObject({ outputAsset: 'cbBTC', token: CBBTC });
  });
  it('refuses an uncatalogued contract, a sale, another wallet kind and a closed policy', async () => {
    const h = automationHarness(t.db, { mainnetNetworks: ['base', 'solana'] });
    await expect(h.service().create(OWNER_A, dca({ ...CBBTC, mint: '0x' + 'ab'.repeat(20) }))).rejects.toThrow('AUTOMATION_TOKEN_ROUTE_UNAVAILABLE');
    await expect(h.service().create(SOLANA_OWNER, dca(BONK, { side: 'SELL' }))).rejects.toThrow('AUTOMATION_ACTION_UNSUPPORTED');
    await expect(h.service().create(OWNER_A, dca(BONK))).rejects.toThrow('AUTOMATION_WALLET_NAMESPACE_MISMATCH');
    await expect(h.service().create(SOLANA_OWNER, dca(CBBTC))).rejects.toThrow('AUTOMATION_WALLET_NAMESPACE_MISMATCH');
    await expect(automationHarness(t.db).service().create(SOLANA_OWNER, dca(BONK))).rejects.toThrow('MAINNET_HANDOFF_DISABLED_BY_POLICY');
    expect((await h.service().overview(OWNER_A)).rules).toEqual([]);
  });
  it('monitoring alone never needs a wallet of the monitored network: either wallet kind watches either network', async () => {
    const { h } = harness();
    const base = { type: 'PRICE_ABOVE', asset: 'TOKEN', token: CBBTC, threshold: '100000', checkEveryMinutes: 15 };
    expect(await h.service().create(SOLANA_OWNER, tokenAlert({ condition: base }))).toMatchObject({ action: null, condition: { token: CBBTC } });
    expect(await h.service().create(OWNER_A, { version: 1, kind: 'DAILY_WATCH', name: 'Watch', schedule: { frequency: 'DAILY', weekday: null, time: '09:00', timezone: 'UTC' },
      watch: { assets: [], tokens: [BONK, CBBTC] }, expiresAt: null })).toMatchObject({ watch: { tokens: [BONK, CBBTC] } });
  });
  describe('KAN-144: its Edit, once the versioned edits are there', () => {
    beforeAll(async () => { await t.db.query(await readFile(new URL('../../../../packages/cloud-runtime/optional-migrations/0048_automation_edits.sql', import.meta.url), 'utf8')); });
    it('Edit stays on a cold instance; it keeps the schedule, the history and the open occurrence, and never repeats a date', async () => {
      const h = automationHarness(t.db, { mainnetNetworks: ['base'] });
      const rule = await h.service().create(OWNER_A, dca(CBBTC));
      const route = { kind: 'ROUTE', asset: 'TOKEN', token: CBBTC, side: 'BUY', network: 'base', amount: '10' };
      h.set('2026-10-09T09:00:30Z'); await dispatch(h);
      resetNetworkCatalogs();
      const shown = (await h.service().overview(OWNER_A)).rules[0]!;
      expect(shown.editRoute).toMatchObject(route); expect(editableRule(shown)).toBe(true);
      resetNetworkCatalogs(); expect((await h.service().history(OWNER_A, rule.ruleId)).rule.editRoute).toMatchObject(route);
      resetNetworkCatalogs(); const paused = await h.service().setState(OWNER_A, rule.ruleId, shown.version, 'PAUSE');
      expect(editableRule(paused)).toBe(true);
      const active = await h.service().setState(OWNER_A, rule.ruleId, paused.version, 'RESUME');
      // What the form submits when nothing but the name was changed: the same operation on the same dates.
      const before = await occurrences(rule.ruleId), renamed = await h.service().edit(OWNER_A, rule.ruleId, active.version, { ...inputOfRule(active)!, name: 'Weekly cbBTC' }, true);
      expect(renamed).toMatchObject({ ruleId: rule.ruleId, name: 'Weekly cbBTC', executionMode: 'CONFIRM_EACH_TIME', schedule: shown.schedule, action: { outputAsset: 'cbBTC', token: CBBTC } });
      await dispatch(h);
      expect(before).toHaveLength(1); expect(await occurrences(rule.ruleId)).toEqual(before);
      // A larger amount is a new proposal to confirm on the next date; the date already proposed is not proposed again.
      const input = inputOfRule(renamed)!, larger = await h.service().edit(OWNER_A, rule.ruleId, renamed.version, { ...input, action: { ...(input as { action: object }).action, amount: '20' }, limits: { ...NO_LIMITS, maxAmountPerExecution: '20' } }, true);
      expect(larger).toMatchObject({ executionMode: 'CONFIRM_EACH_TIME', authorizationId: null, action: { amount: '20' } });
      await dispatch(h); h.set('2026-10-10T09:00:30Z'); await dispatch(h); await dispatch(h);
      expect((await occurrences(rule.ruleId)).map(o => o.trigger_key)).toEqual(['slot:2026-10-09T09:00', 'slot:2026-10-10T09:00']);
      expect((await t.db.query('SELECT count(*)::int AS n FROM mcp_handoffs')).rows[0]!.n).toBe(0);
    });
    it('a token list that cannot be read leaves the rule readable and says why it cannot be edited now', async () => {
      const h = automationHarness(t.db, { mainnetNetworks: ['base'] });
      await h.service().create(OWNER_A, dca(CBBTC));
      resetNetworkCatalogs(); official.available = false;
      const [rule] = (await h.service().overview(OWNER_A)).rules;
      expect(rule).toMatchObject({ name: 'Buy cbBTC', editWaits: true }); expect(rule!.editRoute).toBeUndefined();
      expect([editableRule(rule!), editWaits(rule!)]).toEqual([false, true]);
      official.available = true;
      const [again] = (await h.service().overview(OWNER_A)).rules; expect([editableRule(again!), editWaits(again!)]).toEqual([true, false]);
    });
    it('the same buy saved as an operation, which names no token of its own, is edited as that operation', async () => {
      const h = automationHarness(t.db, { mainnetNetworks: ['base'] }), strategy = { version: 1, action: 'swap', network: 'base', inputAsset: 'USDC', outputAsset: 'cbBTC', amount: '10', slippageBps: 50 };
      const rule = await h.service().create(OWNER_A, { ...dca(CBBTC), action: { kind: 'PLAN', strategy }, limits: { ...NO_LIMITS, maxAmountPerExecution: '10', maxSlippageBps: 60 } });
      h.set('2026-10-09T09:00:30Z'); await dispatch(h); resetNetworkCatalogs();
      const shown = (await h.service().overview(OWNER_A)).rules[0]!, before = await occurrences(rule.ruleId);
      expect(editableRule(shown)).toBe(true); expect(shown.editPlan).toEqual({ kind: 'PLAN', strategy });
      resetNetworkCatalogs();
      const renamed = await h.service().edit(OWNER_A, rule.ruleId, shown.version, { ...inputOfRule(shown)!, name: 'Weekly cbBTC' }, true);
      // Its own limit on slippage is not a field of a whole operation: it stays.
      expect(renamed).toMatchObject({ name: 'Weekly cbBTC', limits: shown.limits }); expect(renamed.limits.maxSlippageBps).toBe(60);
      await dispatch(h); expect(await occurrences(rule.ruleId)).toEqual(before);
      // Used again after it ended, it starts the same operation with that limit still on it.
      const again = { ...renamed, state: 'ARCHIVED' as const }; expect(reusableRule(again)).toBe(true);
      expect(reusedInput({ ...initialDraft(), ...draftOfReuse(again, Date.now()) }, again)).toMatchObject({ action: { kind: 'PLAN', strategy }, limits: { maxAmountPerExecution: '10', maxSlippageBps: 60 } });
      // Its schedule alone, from another cold instance: the same operation on the new time.
      resetNetworkCatalogs();
      const moved = await h.service().editSchedule(OWNER_A, rule.ruleId, renamed.version, { schedule: { frequency: 'DAILY', weekday: null, time: '11:00' } as never }, null);
      expect(moved).toMatchObject({ ruleId: rule.ruleId, schedule: { time: '11:00' }, action: { outputAsset: 'cbBTC', amount: '10' }, limits: shown.limits });
    });
    it('says nothing about trying again when the list was read and no longer has the token', async () => {
      const h = automationHarness(t.db, { mainnetNetworks: ['base'] }); await h.service().create(OWNER_A, dca(CBBTC)); resetNetworkCatalogs(); official.without = CBBTC.mint;
      const [rule] = (await h.service().overview(OWNER_A)).rules; official.without = '';
      expect(rule!.editRoute).toBeUndefined(); expect(rule!.editWaits).toBeUndefined();
    });
    it('asks for the list of a network once, however many rules name it', async () => {
      const h = automationHarness(t.db, { mainnetNetworks: ['base'] });
      for (const amount of ['1', '2', '3']) await h.service().create(OWNER_A, dca(CBBTC, { amount }));
      resetNetworkCatalogs(); official.reads = 0;
      expect((await h.service().overview(OWNER_A)).rules.map(editableRule)).toEqual([true, true, true]); expect(official.reads).toBe(1);
      await h.service().overview(OWNER_A); expect(official.reads).toBe(1);
    });
  });
});
