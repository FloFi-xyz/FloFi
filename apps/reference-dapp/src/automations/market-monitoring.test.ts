// SPDX-License-Identifier: AGPL-3.0-only
// CG-008: CoinGecko-backed observations of Solana tokens for automations. CoinGecko is a mocked HTTP fixture read through the real CG-001 provider
// (its cache, pauses and dating); the trigger, the definition, the route binding and the notification copy are the real ones. No network, no
// signature: a swap action is a canonical strategy the owner would still quote, simulate, review and sign.
import { describe, expect, it, vi } from 'vitest';
import { createCoinGeckoOnchainProvider } from '../server/coingecko-onchain';
import { routeStrategy, tradedMintOf } from './assets.ts';
import { notificationText } from './copy.ts';
import { validateAutomationInput } from './definition.ts';
import { usd } from './explain.ts';
import { coinGeckoTokenSource, tokenSourceOf, TOKEN_PRICE_MAX_AGE_MS } from './market-source.ts';
import type { OccurrenceRecord, RuleRecord } from './store.ts';
import { conditionMet, conditionThreshold, INITIAL_TRIGGER_STATE, stepTrigger, type MarketToken, type PriceCondition, type TriggerState } from './trigger.ts';

const KEY = 'CG-monitoring-test-key-0123456789';
const BONK = 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263', WIF = 'EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm';
const BONK_TOKEN: MarketToken = { network: 'solana', mint: BONK, decimals: 5, symbol: 'BONK' };
const WIF_TOKEN: MarketToken = { network: 'solana', mint: WIF, decimals: 6, symbol: 'WIF' };
const START = Date.parse('2026-12-10T12:00:00Z');

/** CoinGecko's onchain token_price answer, shaped as documented; `prices` by mint. */
const priceBody = (prices: Record<string, string>) => ({ data: { id: 'x', type: 'simple_token_price', attributes: { token_prices: prices,
  h24_price_change_percentage: {}, market_cap_usd: {}, h24_volume_usd: {}, total_reserve_in_usd: {},
  last_trade_timestamp: Object.fromEntries(Object.keys(prices).map(mint => [mint, String(START / 1000 - 30)])) } } });
type Answer = { readonly status?: number; readonly body?: unknown; readonly date?: number | null; readonly retryAfter?: string };
/** A CoinGecko fixture on a controllable clock: each request takes the next scripted answer (or the default), dated by CoinGecko's `Date` header. */
function coinGecko(answers: Answer[] = [], fallback: Answer = { body: priceBody({ [BONK]: '0.0000123456789', [WIF]: '1.84' }) }) {
  let clock = START;
  const fetcher = vi.fn(async (url: string) => {
    void url;
    const answer = answers.shift() ?? fallback, date = answer.date === undefined ? clock : answer.date;
    const headers: Record<string, string> = { 'content-type': 'application/json', ...date === null ? {} : { date: new Date(date).toUTCString() },
      ...answer.retryAfter ? { 'retry-after': answer.retryAfter } : {} };
    return new Response(JSON.stringify(answer.body ?? {}), { status: answer.status ?? 200, headers });
  });
  const provider = createCoinGeckoOnchainProvider({ env: { COINGECKO_API_KEY: KEY }, fetcher, now: () => clock, sleep: async () => {} });
  return { fetcher, source: coinGeckoTokenSource(provider, 'PUBLIC_READ_ONLY'), at: () => new Date(clock), advance(ms: number) { clock += ms; } };
}
const priceUrls = (fetcher: ReturnType<typeof coinGecko>['fetcher']) => fetcher.mock.calls.map(([url]) => url).filter(url => url.includes('/token_price/'));

describe('CoinGecko observations of Solana tokens by exact mint', () => {
  it('observes the exact mint at CoinGecko\'s reference price, dated by CoinGecko\'s own answer time, with source attribution', async () => {
    const cg = coinGecko([{ body: priceBody({ [BONK]: '0.0000123456789012345678901', [WIF]: '1.84' }), date: START - 20_000 }]);
    const results = await cg.source.observe([BONK_TOKEN, WIF_TOKEN], cg.at());
    expect(results.get(BONK)).toEqual({ ok: true, observation: { asset: 'TOKEN', token: BONK_TOKEN,
      // 25 digits stated: cut to 18 (never rounded up), never zero.
      priceUsd: '0.000012345678901234', observedAt: new Date(START - 20_000).toISOString(), receivedAt: new Date(START).toISOString(), source: 'COINGECKO',
      evidence: 'PUBLIC_READ_ONLY', provenance: { provider: 'coingecko', api: 'onchain', network: 'solana', mint: BONK, lastTradeAt: new Date(START - 30_000).toISOString() } } });
    expect(results.get(WIF)).toMatchObject({ ok: true, observation: { priceUsd: '1.84', token: WIF_TOKEN } });
    // Both mints in one request, by exact address.
    expect(priceUrls(cg.fetcher)).toHaveLength(1);
    expect(priceUrls(cg.fetcher)[0]).toContain(`/token_price/${[BONK, WIF].sort().join(',')}?`);
  });
  it('shares one request among the rules watching the same mint within CoinGecko\'s refresh window', async () => {
    const cg = coinGecko();
    for (let rule = 0; rule < 5; rule++) expect((await cg.source.observe([BONK_TOKEN], cg.at())).get(BONK)?.ok).toBe(true);
    expect(priceUrls(cg.fetcher)).toHaveLength(1);
    cg.advance(61_000);
    await cg.source.observe([BONK_TOKEN], cg.at());
    expect(priceUrls(cg.fetcher)).toHaveLength(2);
  });
  it('a mint CoinGecko does not price, a price below 18 decimals and an unreadable answer are closed codes, never zero or a guess', async () => {
    const cg = coinGecko([{ body: priceBody({ [WIF]: '1.84' }) }, { body: priceBody({ [BONK]: '0.0000000000000000001' }) }, { body: { data: null } }]);
    expect((await cg.source.observe([BONK_TOKEN, WIF_TOKEN], cg.at())).get(BONK)).toEqual({ ok: false, code: 'PRICE_NOT_STATED' });
    expect((await cg.source.observe([BONK_TOKEN], cg.at())).get(BONK)).toEqual({ ok: false, code: 'PRICE_BELOW_PRECISION' });
    cg.advance(61_000);
    expect((await cg.source.observe([BONK_TOKEN], cg.at())).get(BONK)).toMatchObject({ ok: false });
  });
  it('an answer without CoinGecko\'s time is not used (FloFi never dates it), and an old one is stale', async () => {
    const undated = coinGecko([{ body: priceBody({ [BONK]: '0.00002' }), date: null }]);
    expect((await undated.source.observe([BONK_TOKEN], undated.at())).get(BONK)).toEqual({ ok: false, code: 'PRICE_OBSERVATION_TIME_UNAVAILABLE' });
    const old = coinGecko([{ body: priceBody({ [BONK]: '0.00002' }), date: START - TOKEN_PRICE_MAX_AGE_MS - 1_000 }]);
    expect((await old.source.observe([BONK_TOKEN], old.at())).get(BONK)).toEqual({ ok: false, code: 'PRICE_STALE' });
  });
  it('a last answer served from the cache after a failed refresh is stale, never a current observation', async () => {
    const cg = coinGecko([{ body: priceBody({ [BONK]: '0.00002' }) }, { status: 500 }, { status: 500 }]);
    expect((await cg.source.observe([BONK_TOKEN], cg.at())).get(BONK)?.ok).toBe(true);
    cg.advance(90_000);
    expect((await cg.source.observe([BONK_TOKEN], cg.at())).get(BONK)).toEqual({ ok: false, code: 'PRICE_STALE' });
  });
  it('a rate limit is a closed code and pauses the key: the next evaluation does not ask CoinGecko again', async () => {
    const cg = coinGecko([{ status: 429, retryAfter: '60' }]);
    expect((await cg.source.observe([BONK_TOKEN], cg.at())).get(BONK)).toEqual({ ok: false, code: 'PRICE_SOURCE_RATE_LIMITED' });
    const asked = cg.fetcher.mock.calls.length;
    cg.advance(15_000);
    expect((await cg.source.observe([WIF_TOKEN], cg.at())).get(WIF)).toEqual({ ok: false, code: 'PRICE_SOURCE_RATE_LIMITED' });
    expect(cg.fetcher.mock.calls.length).toBe(asked);
  });
  it('exists only where the server-side CoinGecko configuration is usable', () => {
    expect(tokenSourceOf({})).toBeNull();
    expect(tokenSourceOf({ COINGECKO_API_KEY: KEY })?.id).toBe('coingecko');
  });
  it('CG-009: an observation read from the browser tests\' loopback fixture server is labelled MOCKED, and a hosted deployment never has that source', async () => {
    const fetcher = vi.fn(async (url: string | URL | Request, init?: RequestInit) => { void url; void init; return new Response(JSON.stringify(priceBody({ [BONK]: '0.00002' })),
      { status: 200, headers: { 'content-type': 'application/json', date: new Date().toUTCString() } }); });
    const source = tokenSourceOf({ FLOFI_COINGECKO_HARNESS: 'MOCKED_LOOPBACK_ONLY' }, fetcher as unknown as typeof fetch);
    expect((await source!.observe([BONK_TOKEN], new Date())).get(BONK)).toMatchObject({ ok: true, observation: { evidence: 'MOCKED', priceUsd: '0.00002' } });
    expect(String(fetcher.mock.calls[0]![0])).toMatch(/^http:\/\/127\.0\.0\.1:8572\/api\/v3\/onchain\/simple\/networks\/solana\/token_price\//);
    // A rule's check is never handed the copy an earlier check left in a shared cache.
    expect(fetcher.mock.calls[0]![1]).toMatchObject({ cache: 'no-store' });
    expect(tokenSourceOf({ FLOFI_COINGECKO_HARNESS: 'MOCKED_LOOPBACK_ONLY', RAILWAY_PROJECT_ID: 'p' })).toBeNull();
  });
});

describe('token conditions at 18 decimals: the existing edge semantics', () => {
  const step = (condition: PriceCondition, state: TriggerState, price: string | null, fresh = true) =>
    stepTrigger(condition, state, price === null ? null : { priceUsd: price, observedAt: new Date(START).toISOString() }, fresh, START, 0);
  it('arms, fires once per crossing, holds while still met, rearms and fires again on a new epoch', () => {
    const above: PriceCondition = { type: 'PRICE_ABOVE', asset: 'TOKEN', token: BONK_TOKEN, threshold: '0.00002' };
    const outcomes: string[] = [], keys: (string | null)[] = [];
    let state = INITIAL_TRIGGER_STATE;
    for (const price of ['0.000015', '0.000021', '0.000022', '0.000019', '0.000025']) {
      const next = step(above, state, price);
      outcomes.push(next.outcome); keys.push(next.triggerKey); state = next.state;
    }
    expect(outcomes).toEqual(['ARMED', 'TRIGGERED', 'CONDITION_STILL_MET', 'REARMED', 'TRIGGERED']);
    expect(keys.filter(Boolean)).toEqual(['price:1', 'price:2']);
  });
  it('a stale, missing or zero observation changes nothing', () => {
    const below: PriceCondition = { type: 'PRICE_BELOW', asset: 'TOKEN', token: BONK_TOKEN, threshold: '0.00001' };
    const armed = step(below, INITIAL_TRIGGER_STATE, '0.00002').state;
    for (const next of [step(below, armed, '0.000001', false), step(below, armed, null), step(below, armed, '0')]) expect(next).toMatchObject({ outcome: 'OBSERVATION_STALE', state: armed });
  });
  it('represents prices and thresholds far below a cent exactly (no silent zero), and keeps ETH, BTC and SOL at their existing scale', () => {
    const tiny: PriceCondition = { type: 'PRICE_BELOW', asset: 'TOKEN', token: BONK_TOKEN, threshold: '0.000000000123' };
    expect(conditionThreshold(tiny)).toBe(123_000_000n);
    expect(conditionMet(tiny, 100_000_000n)).toBe(true);
    expect(conditionMet(tiny, 123_000_000n)).toBe(false);
    const drop: PriceCondition = { type: 'PERCENT_DROP', asset: 'TOKEN', token: BONK_TOKEN, reference: '0.0000001', percent: '10' };
    expect(conditionThreshold(drop)).toBe(90_000_000_000n);
    // A token drop that would round to zero at 18 decimals is refused, never changed; an existing ETH rule keeps its behaviour.
    expect(() => conditionThreshold({ type: 'PERCENT_DROP', asset: 'TOKEN', token: BONK_TOKEN, reference: '0.000000000000000001', percent: '50' })).toThrow('AUTOMATION_CONDITION_INVALID');
    expect(conditionThreshold({ type: 'PERCENT_DROP', asset: 'ETH', reference: '0.00000001', percent: '50' })).toBe(0n);
    expect(conditionThreshold({ type: 'PRICE_BELOW', asset: 'ETH', threshold: '3000' })).toBe(300_000_000_000n);
  });
});

const tokenAlert = (patch: Record<string, unknown> = {}) => ({ version: 1, kind: 'PRICE_TRIGGER', name: 'BONK price alert', timezone: 'UTC',
  condition: { type: 'PRICE_ABOVE', asset: 'TOKEN', token: BONK_TOKEN, threshold: '0.00002', checkEveryMinutes: 15 }, action: null,
  limits: { maxAmountPerExecution: null, maxAmountPerPeriod: null, maxOccurrencesPerPeriod: null, cooldownMinutes: 0, maxSlippageBps: null }, expiresAt: null, ...patch });
const tokenSwap = (patch: Record<string, unknown> = {}) => ({ kind: 'ROUTE', asset: 'TOKEN', token: BONK_TOKEN, side: 'BUY', network: 'solana', amount: '10', slippageBps: 50, ...patch });
const watch = (watched: Record<string, unknown>) => ({ version: 1, kind: 'DAILY_WATCH', name: 'Watch', schedule: { frequency: 'DAILY', weekday: null, time: '09:00', timezone: 'UTC' },
  watch: watched, expiresAt: null });

describe('the automation definition, extended backward-compatibly', () => {
  it('accepts a notify-only token rule, and refuses an invalid mint, a price past 18 decimals and an unsafe symbol', () => {
    expect(validateAutomationInput(tokenAlert(), START)).toMatchObject({ ok: true, value: { definition: { condition: { asset: 'TOKEN', token: BONK_TOKEN, threshold: '0.00002' } } } });
    expect(validateAutomationInput(tokenAlert({ condition: { type: 'PRICE_ABOVE', asset: 'TOKEN', token: { ...BONK_TOKEN, mint: 'not-a-mint' }, threshold: '1', checkEveryMinutes: 15 } }), START))
      .toMatchObject({ ok: false });
    expect(validateAutomationInput(tokenAlert({ condition: { type: 'PRICE_ABOVE', asset: 'TOKEN', token: BONK_TOKEN, threshold: '0.0000000000000000001', checkEveryMinutes: 15 } }), START))
      .toEqual({ ok: false, code: 'AUTOMATION_INPUT_INVALID' });
    expect(validateAutomationInput(tokenAlert({ condition: { type: 'PRICE_ABOVE', asset: 'TOKEN', token: { ...BONK_TOKEN, symbol: 'BO\u202eNK' }, threshold: '1', checkEveryMinutes: 15 } }), START))
      .toEqual({ ok: false, code: 'AUTOMATION_INPUT_INVALID' });
  });
  it('a swap action must trade the exact mint the condition watches; a recurring buy of a token is not offered', () => {
    expect(validateAutomationInput(tokenAlert({ action: tokenSwap(), limits: { maxAmountPerExecution: '10', maxAmountPerPeriod: null, maxOccurrencesPerPeriod: null,
      cooldownMinutes: 0, maxSlippageBps: null } }), START).ok).toBe(true);
    expect(validateAutomationInput(tokenAlert({ action: tokenSwap({ token: WIF_TOKEN }) }), START)).toEqual({ ok: false, code: 'AUTOMATION_ACTION_ASSET_MISMATCH' });
    expect(validateAutomationInput(tokenAlert({ action: tokenSwap({ token: { ...BONK_TOKEN, decimals: 6 } }) }), START)).toEqual({ ok: false, code: 'AUTOMATION_ACTION_ASSET_MISMATCH' });
    expect(validateAutomationInput(tokenAlert({ action: { kind: 'ROUTE', asset: 'SOL', side: 'BUY', network: 'solana', amount: '10', slippageBps: 50 } }), START))
      .toEqual({ ok: false, code: 'AUTOMATION_ACTION_ASSET_MISMATCH' });
    expect(validateAutomationInput({ version: 1, kind: 'SCHEDULED_DCA', name: 'x', schedule: { frequency: 'DAILY', weekday: null, time: '09:00', timezone: 'UTC' }, action: tokenSwap(),
      limits: { maxAmountPerExecution: '10', maxAmountPerPeriod: null, maxOccurrencesPerPeriod: null, cooldownMinutes: 0, maxSlippageBps: null }, expiresAt: null }, START))
      .toEqual({ ok: false, code: 'AUTOMATION_ACTION_UNSUPPORTED' });
  });
  it('a watch of tokens is at most three subjects with distinct mints; a stored watch of assets keeps exactly its shape', () => {
    expect(validateAutomationInput(watch({ assets: ['SOL'], tokens: [BONK_TOKEN, WIF_TOKEN] }), START)).toMatchObject({ ok: true,
      value: { definition: { watch: { assets: ['SOL'], tokens: [BONK_TOKEN, WIF_TOKEN] } } } });
    expect(validateAutomationInput(watch({ assets: ['SOL', 'ETH'], tokens: [BONK_TOKEN, WIF_TOKEN] }), START)).toEqual({ ok: false, code: 'AUTOMATION_WATCH_INVALID' });
    expect(validateAutomationInput(watch({ assets: [], tokens: [BONK_TOKEN, BONK_TOKEN] }), START)).toEqual({ ok: false, code: 'AUTOMATION_WATCH_INVALID' });
    const legacy = validateAutomationInput(watch({ assets: ['ETH', 'BTC'] }), START);
    expect(legacy.ok && legacy.value.definition.watch).toEqual({ assets: ['ETH', 'BTC'] });
  });
  it('binds a token swap to the existing Solana Jupiter route by exact mint@decimals: USDC into the token, or the token into USDC', () => {
    const buy = routeStrategy(tokenSwap() as Parameters<typeof routeStrategy>[0]), sell = routeStrategy(tokenSwap({ side: 'SELL', amount: '5000' }) as Parameters<typeof routeStrategy>[0]);
    expect(buy).toMatchObject({ ok: true, strategy: { action: 'swap', network: 'solana', inputAsset: 'USDC', outputAsset: `${BONK}@5`, amount: '10' } });
    expect(sell).toMatchObject({ ok: true, strategy: { action: 'swap', network: 'solana', inputAsset: `${BONK}@5`, outputAsset: 'USDC', amount: '5000' } });
    expect(buy.ok && tradedMintOf(buy.strategy)).toBe(BONK);
    expect(routeStrategy(tokenSwap({ network: 'base' }) as Parameters<typeof routeStrategy>[0])).toEqual({ ok: false, code: 'AUTOMATION_ROUTE_NETWORK_UNSUPPORTED' });
  });
});

describe('what a person reads', () => {
  it('a price below a cent keeps six significant digits, never "$0.00"; prices at or above a cent are unchanged', () => {
    expect(usd('0.0000123456789')).toBe('$0.0000123456');
    expect(usd('0.000000000123')).toBe('$0.000000000123');
    expect(usd('0.05')).toBe('$0.05');
    expect(usd('3000')).toBe('$3,000');
    expect(usd('2950.5')).toBe('$2,950.50');
  });
  it('a token notification names the token by symbol and mint and the CoinGecko reference price, and authorizes nothing', () => {
    const rule = { name: 'BONK price alert', owner: { namespace: 'solana', address: 'So1anaWa11et' + '1'.repeat(30) },
      definition: { condition: { type: 'PRICE_ABOVE', asset: 'TOKEN', token: BONK_TOKEN, threshold: '0.00002' } } } as unknown as RuleRecord;
    const occurrence = { kind: 'PRICE', strategy: null, observation: { asset: 'TOKEN', token: BONK_TOKEN, priceUsd: '0.0000213', source: 'COINGECKO', evidence: 'PUBLIC_READ_ONLY' } } as unknown as OccurrenceRecord;
    const en = notificationText('EN', rule, occurrence), pt = notificationText('PT', rule, occurrence);
    expect(en).toContain('BONK (DezX…B263) observed at $0.0000213 (CoinGecko reference price)');
    expect(en).toContain('“BONK (DezX…B263) above $0.00002”');
    expect(en).toContain('This automation only notifies you.');
    // P06: the wallet it belongs to (no network: it prepares no trade).
    expect(en).toContain('\nWallet: Solana So1a…1111\n');
    expect(pt).toContain('\nCarteira: Solana So1a…1111\n');
    expect(pt).toContain('preço de referência da CoinGecko');
  });
});

describe('mainnet token monitoring', () => {
  const mint = '0x4200000000000000000000000000000000000006';
  const base: MarketToken = { network: 'base', mint, symbol: 'ETH', decimals: 18 };
  const eth: MarketToken = { ...base, network: 'ethereum' };
  const condition = { type: 'PRICE_ABOVE', asset: 'TOKEN', token: base, threshold: '2000', checkEveryMinutes: 15 };
  it('batches by chain and deduplicates within it, preserving identical addresses on two networks', async () => {
    const other = { ...base, mint: '0x' + 'a'.repeat(40) };
    const cg = coinGecko([{ body: priceBody({ [mint]: '1', [other.mint]: '2' }) }, { body: priceBody({ [mint]: '3' }) }]);
    const data = await cg.source.observe([base, other, eth, base], cg.at());
    expect(data.get(`base:${mint}`)).toMatchObject({ observation: { token: base, priceUsd: '1' } });
    expect(data.get(`ethereum:${mint}`)).toMatchObject({ observation: { token: eth, priceUsd: '3', provenance: { network: 'ethereum' } } });
    expect(priceUrls(cg.fetcher)).toEqual([expect.stringContaining(`/networks/base/token_price/${mint},${other.mint}`),
      expect.stringContaining(`/networks/eth/token_price/${mint}`)]);
    expect(validateAutomationInput(watch({ assets: [], tokens: [base, eth] }), START).ok).toBe(true);
    expect(validateAutomationInput(watch({ assets: [], tokens: [other, { ...other, mint: '0x' + 'A'.repeat(40) }] }), START).ok).toBe(false);
  });
  it('rejects mismatched networks and decimals, and binds by catalog address despite a misleading symbol', () => {
    for (const patch of [{ network: 'ethereum', token: base }, { network: 'base', token: eth }])
      expect(validateAutomationInput(tokenAlert({ condition, action: tokenSwap(patch) }), START)).toEqual({ ok: false, code: 'AUTOMATION_ACTION_ASSET_MISMATCH' });
    const buy = { network: 'base', asset: 'TOKEN', side: 'BUY', token: base, amount: '10', slippageBps: 50 } as const;
    expect(routeStrategy(buy)).toMatchObject({ strategy: { network: 'base', inputAsset: 'USDC', outputAsset: 'WETH' } });
    expect(routeStrategy({ ...buy, side: 'SELL' })).toMatchObject({ strategy: { network: 'base', inputAsset: 'WETH', outputAsset: 'USDC' } });
    expect(routeStrategy({ ...buy, token: { ...base, decimals: 6 } })).toEqual({ ok: false, code: 'AUTOMATION_TOKEN_ROUTE_UNAVAILABLE' });
    expect(routeStrategy({ ...buy, network: 'ethereum', token: eth })).toEqual({ ok: false, code: 'AUTOMATION_TOKEN_ROUTE_UNAVAILABLE' });
  });
});
