// SPDX-License-Identifier: AGPL-3.0-only
/**
 * CG-008 on a disposable loopback PostgreSQL: token conditions and watches through the existing automation lifecycle (service, scheduler, evaluator,
 * occurrences, notifications and owner isolation), observed through a scripted token source standing in for CoinGecko (evidence MOCKED). The engine
 * runtime stub has no execution path: an occurrence is a proposal its owner would still quote, simulate, review and sign.
 */
import { createLogger, createPostgresWorkQueue, type Database } from '@defi-workflow-engine/cloud-runtime';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestDatabase, type TestDatabase } from '../../../../packages/cloud-runtime/test/pg-harness.ts';
import { automationHarness, OWNER_A, OWNER_B, scriptedTokens, type Harness } from './automation.test-harness.ts';
import { dispatchAutomations } from './dispatch.ts';
import { evaluateRule } from './evaluator.ts';
import { newAutomationId } from './runtime.ts';
import type { Owner } from './store.ts';
import type { MarketToken } from './trigger.ts';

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
});

describe('CG-008 token watches, capabilities and isolation', () => {
  it('a daily watch reads its tokens in one batch and reports each by exact mint beside the observed assets', async () => {
    const { h, tokens } = harness();
    const rule = await h.service().create(OWNER_A, { version: 1, kind: 'DAILY_WATCH', name: 'Morning tokens', schedule: { frequency: 'DAILY', weekday: null, time: '09:00', timezone: 'UTC' },
      watch: { assets: ['SOL'], tokens: [BONK, WIF] }, expiresAt: null });
    expect(rule.watch).toEqual({ assets: ['SOL'], tokens: [BONK, WIF] });
    h.set('2026-10-09T09:00:30Z');
    h.prices.set('SOL', '150', h.now()); tokens.set(BONK, '0.0000123456789', h.now()); tokens.fail(WIF, 'PRICE_SOURCE_RATE_LIMITED');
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
