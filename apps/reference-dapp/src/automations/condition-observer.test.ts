// SPDX-License-Identifier: AGPL-3.0-only
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AAVE_V3_MARKETS, JUPITER_LEND_MAINNET } from '@defi-workflow-engine/action-registry';
import type { PortfolioSnapshot, PortfolioSnapshotResult, SnapshotNetworkCoverage, SnapshotProtocolCoverage, SnapshotRow } from '../domain/portfolio-snapshot.ts';
import { selectYieldMarkets, type YieldHistoryResult, type YieldMarket, type YieldMarketsResult, type YieldQuery, type YieldReadPort, type YieldSourceStatus } from '../domain/yield-market.ts';
import { OWNER_A, OWNER_B, scriptedTokens } from './automation.test-harness.ts';
import { createConditionObserver, MAX_AGE_MS, MEMO_MS, type ConditionObserverDeps } from './condition-observer.ts';
import { METRICS, readExpression, type Predicate, type Reading } from './expression.ts';
import { AAVE_USDC, apy, balance, BASE_USDC, price, WIF } from './expression.test-harness.ts';
import type { PriceFeedAsset, PriceResult, PriceSource } from './price-source.ts';

// Every price, rate, market and wallet below is invented; the shapes are the real contracts.
const NOW = new Date('2026-10-08T10:00:00.000Z'), later = (ms: number) => new Date(NOW.getTime() + ms), ago = (ms: number) => new Date(NOW.getTime() - ms).toISOString();
function prices(values: Partial<Record<PriceFeedAsset, string | { usd: string; at: string } | { code: string }>>, id: PriceSource['id'] = 'chainlink') {
  const calls: string[] = [];
  const source: PriceSource = { id, maxAgeMs: 3_600_000, assets: Object.keys(values) as PriceFeedAsset[], observe: async asset => {
    calls.push(asset);
    const value = values[asset]!, result: PriceResult = typeof value === 'object' && 'code' in value ? { ok: false, code: value.code } : { ok: true, observation: { asset, priceUsd: typeof value === 'string' ? value : value.usd,
      observedAt: typeof value === 'string' ? NOW.toISOString() : value.at, receivedAt: NOW.toISOString(), source: 'CHAINLINK', evidence: 'PUBLIC_READ_ONLY', provenance: {} } };
    return result;
  } };
  return { source, calls };
}
const KAMINO = 'solana-lending:kamino-main-usdc', POOL = 'defillama:747c1d2a-c668-4682-b9f9-296708a3dd90';
const market = (id: string, patch: Partial<YieldMarket> = {}): YieldMarket => ({ id, source: id.startsWith('defillama') ? 'DEFILLAMA' : 'FLOFI_ONCHAIN', providerId: null, protocol: id.split(':')[0]!, protocolName: 'Example',
  network: id === KAMINO ? 'solana' : 'base', symbol: 'USDC', tokens: [], address: null, category: 'LENDING', note: null, apy: '4', apyBase: '3.5', apyReward: null, borrowApy: null, apyMean30d: null, tvlUsd: '1000000', tvlBasis: 'SUPPLIED',
  stablecoin: true, outlier: false, observedAt: NOW.toISOString(), retrievedAt: NOW.toISOString(),
  execution: { kind: 'EXECUTABLE', action: 'supply', network: id === KAMINO ? 'solana' : 'base', asset: 'USDC', protocol: 'aave-v3', market: null, request: 'Supply USDC' }, ...patch });
const status = (patch: Partial<YieldSourceStatus> = {}): YieldSourceStatus => ({ source: 'FLOFI_ONCHAIN', status: 'OK', code: null, retrievedAt: NOW.toISOString(), ...patch });
function yields(markets: readonly YieldMarket[], sources: readonly YieldSourceStatus[] = [status(), status({ source: 'DEFILLAMA', status: 'DISABLED' })], history: YieldHistoryResult = { ok: false, code: 'HISTORY_UNAVAILABLE' }) {
  const calls: (readonly string[] | YieldQuery | string)[] = [], result = (found: readonly YieldMarket[]): YieldMarketsResult => ({ markets: found, total: found.length, sources, observedAt: NOW.toISOString() });
  const port: YieldReadPort = { byId: async ids => { calls.push([...ids]); return result(markets.filter(item => ids.includes(item.id))); }, markets: async query => { calls.push(query); return result(markets); },
    history: async (id, days) => { calls.push(`${id}/${days}`); return history; } };
  return { port, calls };
}
const observer = (deps: Partial<ConditionObserverDeps>) => createConditionObserver({ price: prices({}).source, tokens: null, ...deps });
const one = async (deps: Partial<ConditionObserverDeps>, predicate: Predicate, now = NOW, owner: { namespace: string; address: string } = OWNER_A): Promise<Reading> =>
  (await observer(deps).observe({ owner, predicates: [predicate], now })).get(predicate.id)!;
const valueOf = (reading: Reading | undefined) => !reading ? 'MISSING' : reading.ok ? reading.value : reading.code;
afterEach(() => { vi.useRealTimers(); });

describe('how an asset moved over a number of days', () => {
  const today = Math.floor(NOW.getTime() / 86_400_000), swing = (size: number, days = 40) => Array.from({ length: days }, (_, i) => ({ day: today - i, price: i % 2 ? 100 * Math.exp(size) : 100 }));
  const history = { daily: async (subject: { readonly asset: string }) => subject.asset === 'SOL' ? { ok: false as const, code: 'HISTORY_UNAVAILABLE' } : { ok: true as const, closes: swing(subject.asset === 'ETH' ? 0.04 : 0.02), source: 'COINGECKO' as const, mocked: false } };
  const quant = (patch: object) => one({ history }, { op: 'IS', id: 'a', comparison: 'GT', value: '1', subject: { asset: 'ETH' }, days: 30, ...patch } as Predicate);
  it('states the window it was asked for, the day of its newest close and its source; two assets are compared on the same days', async () => {
    expect(await quant({ metric: 'BETA', right: { asset: 'BTC' } })).toEqual({ ok: true, value: '2', observedAt: new Date(today * 86_400_000).toISOString(), source: 'COINGECKO', evidence: 'PUBLIC_READ_ONLY' });
    expect(Number(valueOf(await quant({ metric: 'EWMA_VOLATILITY' })))).toBeCloseTo(0.04 * Math.sqrt(365) * 100, 3);
    expect(valueOf(await quant({ metric: 'VOLATILITY', days: 60 }))).toBe('HISTORY_GAP'); expect(valueOf(await quant({ metric: 'BETA', right: { asset: 'SOL' } }))).toBe('HISTORY_UNAVAILABLE');
    expect(valueOf(await one({}, { op: 'IS', id: 'a', comparison: 'GT', value: '1', metric: 'VOLATILITY', subject: { asset: 'ETH' }, days: 30 }))).toBe('CONDITION_METRIC_UNAVAILABLE');
  });
  it('is no condition without its days, with too few or too many of them, or of an asset against itself', () => {
    const read = (patch: object) => readExpression({ version: 1, checkEveryMinutes: 60, root: { op: 'IS', id: 'a', comparison: 'GT', value: '1', subject: { asset: 'ETH' }, metric: 'VOLATILITY', days: 30, ...patch } });
    expect(read({}).ok).toBe(true); expect(read({ days: 6 })).toEqual({ ok: false, code: 'CONDITION_DAYS_INVALID' }); expect(read({ days: 91 })).toEqual({ ok: false, code: 'CONDITION_DAYS_INVALID' });
    expect(read({ days: undefined }).ok).toBe(false); expect(read({ metric: 'BETA', right: { asset: 'ETH' } })).toEqual({ ok: false, code: 'CONDITION_SUBJECT_INVALID' });
    expect(read({ metric: 'BETA', right: { asset: 'BTC' }, days: 13 })).toEqual({ ok: false, code: 'CONDITION_DAYS_INVALID' }); expect(read({ metric: 'VOLATILITY', value: '-1' }).ok).toBe(false);
  });
});

describe('what a deployment can offer', () => {
  it('lists only metrics it has a source for: never history without a provider', () => {
    const { source } = prices({ ETH: '3000' }), { port } = yields([]), portfolio = async (): Promise<PortfolioSnapshotResult> => ({ ok: false, code: 'X' });
    expect([...createConditionObserver({ price: prices({}).source, tokens: null }).metrics()]).toEqual([]);
    expect([...observer({ price: source }).metrics()]).toEqual(['PRICE', 'PRICE_CHANGE', 'PRICE_DIFFERENCE']);
    expect([...observer({ price: prices({ USDC: '1' }).source }).metrics()]).toContain('PEG_DEVIATION');
    expect([...observer({ yields: port }).metrics()]).toEqual(['APY', 'APY_BASE', 'APY_REWARD', 'APY_DIFFERENCE', 'TVL']);
    expect([...observer({ yields: port, yieldHistory: true }).metrics()]).toContain('TVL_CHANGE');
    const full = createConditionObserver({ price: prices({ ETH: '1', USDC: '1' }).source, tokens: null, yields: port, yieldHistory: true, portfolio, history: { daily: async () => ({ ok: false, code: 'X' }) } }).metrics();
    expect(METRICS.filter(metric => !full.has(metric))).toEqual([]);
    // Whether a pool position is in its range is a figure of the wallet, like its value.
    expect([...observer({ portfolio }).metrics()]).toContain('IN_RANGE');
  });
  it('a metric it does not list is a coded reading, never a value', async () => {
    expect(await one({}, apy('a', 'LT', '4'))).toEqual({ ok: false, code: 'CONDITION_METRIC_UNAVAILABLE' });
  });
});

describe('prices', () => {
  const change = (reference: string): Predicate => ({ op: 'IS', id: 'a', metric: 'PRICE_CHANGE', subject: { asset: 'ETH' }, reference, comparison: 'LTE', value: '-5' });
  it('reads a price, its signed change, a difference between two assets and the distance from $1', async () => {
    const { source } = prices({ ETH: '2850', BTC: { usd: '95000', at: ago(600_000) }, USDC: '0.985' });
    expect(await one({ price: source }, price('a', 'ETH', 'LT', '3000'))).toEqual({ ok: true, value: '2850', observedAt: NOW.toISOString(), source: 'CHAINLINK', evidence: 'PUBLIC_READ_ONLY' });
    expect(valueOf(await one({ price: source }, change('3000')))).toBe('-5');
    expect(valueOf(await one({ price: source }, change('2500')))).toBe('14');
    // (2850 − 95000) / 95000, dated by the older of the two.
    expect(await one({ price: source }, { op: 'IS', id: 'a', metric: 'PRICE_DIFFERENCE', subject: { asset: 'ETH' }, right: { asset: 'BTC' }, comparison: 'LT', value: '-90' })).toMatchObject({ value: '-97', observedAt: ago(600_000) });
    expect(valueOf(await one({ price: source }, { op: 'IS', id: 'a', metric: 'PEG_DEVIATION', subject: { asset: 'USDC' }, comparison: 'GT', value: '1' }))).toBe('1.5');
  });
  it('a stale, failed or missing price is a code: a stablecoin feed keeps its own heartbeat', async () => {
    const two = 2 * 3_600_000;
    expect(valueOf(await one({ price: prices({ ETH: { usd: '3000', at: ago(two) } }).source }, price('a', 'ETH', 'LT', '1')))).toBe('PRICE_STALE');
    expect(valueOf(await one({ price: prices({ USDC: { usd: '1', at: ago(two) } }).source }, price('a', 'USDC', 'LT', '1')))).toBe('1');
    expect(valueOf(await one({ price: prices({ ETH: { usd: '3000', at: later(300_000).toISOString() } }).source }, price('a', 'ETH', 'LT', '1')))).toBe('PRICE_STALE');
    expect(valueOf(await one({ price: prices({ ETH: { code: 'PRICE_SOURCE_TIMEOUT' } }).source }, price('a', 'ETH', 'LT', '1')))).toBe('PRICE_SOURCE_TIMEOUT');
    expect(valueOf(await one({ price: prices({ ETH: { code: 'timeout at https://key@host' } }).source }, price('a', 'ETH', 'LT', '1')))).toBe('READING_FAILED');
    const broken: PriceSource = { ...prices({ ETH: '1' }).source, observe: async () => { throw new Error('secret'); } };
    expect(valueOf(await one({ price: broken }, price('a', 'ETH', 'LT', '1')))).toBe('PRICE_SOURCE_ERROR');
    // One unread side leaves a difference unread.
    expect(valueOf(await one({ price: prices({ ETH: '1', BTC: { code: 'PRICE_SOURCE_ERROR' } }).source }, { op: 'IS', id: 'a', metric: 'PRICE_DIFFERENCE', subject: { asset: 'ETH' }, right: { asset: 'BTC' }, comparison: 'LT', value: '1' })))
      .toBe('PRICE_SOURCE_ERROR');
  });
  it('asks every token of an evaluation in one request, and shares it with the rules of the same sweep', async () => {
    const tokens = scriptedTokens(), bonk = { ...WIF, mint: 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263', symbol: 'BONK', decimals: 5 };
    tokens.set(WIF, '2.5', NOW); tokens.set(bonk, '0.00002', NOW);
    const watch = observer({ tokens: tokens.source }), token = (id: string, item: typeof WIF): Predicate => ({ op: 'IS', id, metric: 'PRICE', subject: { asset: 'TOKEN', token: item }, comparison: 'GT', value: '1' });
    const read = await watch.observe({ owner: OWNER_A, predicates: [token('a', WIF), token('b', bonk), token('c', WIF)], now: NOW });
    expect([valueOf(read.get('a')), valueOf(read.get('b')), valueOf(read.get('c'))]).toEqual(['2.5', '0.00002', '2.5']);
    expect(tokens.calls).toEqual([[WIF.mint, bonk.mint]]);
    await Promise.all([watch.observe({ owner: OWNER_B, predicates: [token('x', WIF)], now: later(5_000) }), watch.observe({ owner: OWNER_A, predicates: [token('y', bonk)], now: later(5_000) })]);
    expect(tokens.calls).toHaveLength(1);
    // Past the memo it is read again.
    await watch.observe({ owner: OWNER_A, predicates: [token('a', WIF)], now: later(MEMO_MS.ok + 1) });
    expect(tokens.calls).toHaveLength(2);
  });
  it('concurrent rules on one asset share one read; a failure is kept for less time', async () => {
    const eth = prices({ ETH: '3000' }), watch = observer({ price: eth.source }), ask = (now: Date) => watch.observe({ owner: OWNER_A, predicates: [price('a', 'ETH', 'LT', '1')], now });
    await Promise.all([ask(NOW), ask(NOW), ask(later(1_000))]);
    expect(eth.calls).toHaveLength(1);
    const down = prices({ ETH: { code: 'PRICE_SOURCE_ERROR' } }), retry = observer({ price: down.source }), again = (now: Date) => retry.observe({ owner: OWNER_A, predicates: [price('a', 'ETH', 'LT', '1')], now });
    await again(NOW); await again(later(MEMO_MS.failed)); await again(later(MEMO_MS.failed + 1));
    expect(down.calls).toHaveLength(2);
  });
});

describe('yields', () => {
  const best = (patch: object = {}): Predicate => ({ op: 'IS', id: 'a', metric: 'APY', subject: { kind: 'BEST_EXECUTABLE', asset: 'USDC', networks: [], except: null, ...patch }, comparison: 'GT', value: '5' });
  it('reads exact markets in one request, each figure in its own unit', async () => {
    const { port, calls } = yields([market(AAVE_USDC), market(KAMINO, { apy: '6.25', apyReward: '0.75' })]);
    const metric = (id: string, name: 'APY_BASE' | 'APY_REWARD' | 'TVL', subject = AAVE_USDC) => ({ ...apy(id, 'GT', '1', subject), metric: name }) as Predicate;
    const read = await observer({ yields: port }).observe({ owner: OWNER_A, now: NOW, predicates: [apy('a', 'LT', '4'), metric('b', 'APY_BASE'), metric('c', 'APY_REWARD'), metric('d', 'APY_REWARD', KAMINO), metric('e', 'TVL'),
      { op: 'IS', id: 'f', metric: 'APY_DIFFERENCE', subject: { kind: 'MARKET', id: AAVE_USDC }, right: { kind: 'MARKET', id: KAMINO }, comparison: 'LT', value: '-1' }] });
    expect([...read.values()].map(valueOf)).toEqual(['4', '3.5', 'YIELD_NOT_STATED', '0.75', '1000000', '-2.25']);
    expect(calls).toEqual([[AAVE_USDC, KAMINO]]);
  });
  it('says why a market has no figure: too old, failed, disabled or unknown, never zero', async () => {
    const at = (markets: YieldMarket[], sources?: YieldSourceStatus[], id = AAVE_USDC) => one({ yields: yields(markets, sources).port }, apy('a', 'LT', '4', id)).then(valueOf);
    expect(await at([market(AAVE_USDC, { observedAt: ago(MAX_AGE_MS.chainYield + 1) })])).toBe('YIELD_STALE');
    expect(await at([market(AAVE_USDC, { apy: null })])).toBe('YIELD_NOT_STATED');
    expect(await at([])).toBe('YIELD_MARKET_NOT_FOUND');
    expect(await at([], [status({ status: 'UNAVAILABLE' })])).toBe('YIELD_SOURCE_UNAVAILABLE');
    expect(await at([], [])).toBe('YIELD_SOURCE_UNAVAILABLE');
    // Another network's failure does not hide that this market does not exist; its own does.
    const part = (network: string, state: 'OK' | 'UNAVAILABLE' | 'DISABLED') => ({ protocol: 'aave-v3', network, status: state, code: null, observedAt: null });
    expect(await at([], [status({ status: 'PARTIAL', parts: [part('ethereum', 'UNAVAILABLE'), part('base', 'OK')] })])).toBe('YIELD_MARKET_NOT_FOUND');
    expect(await at([], [status({ status: 'PARTIAL', parts: [part('ethereum', 'OK'), part('base', 'UNAVAILABLE')] })])).toBe('YIELD_SOURCE_UNAVAILABLE');
    expect(await at([], undefined, POOL)).toBe('YIELD_SOURCE_DISABLED');
    // The provider publishes hourly: an hour old is current for it, and a figure it does not date is dated by its retrieval.
    expect(await at([market(POOL, { observedAt: null, retrievedAt: ago(3_600_000) })], undefined, POOL)).toBe('4');
    const thrown: YieldReadPort = { ...yields([]).port, byId: async () => { throw new Error('boom'); } };
    expect(valueOf(await one({ yields: thrown }, apy('a', 'LT', '4')))).toBe('YIELD_SOURCE_ERROR');
  });
  it('the best market is the highest rate FloFi can execute for that exact asset, without the excluded one or an outlier', async () => {
    const markets = [market(AAVE_USDC, { apy: '7' }), market(KAMINO, { apy: '6.25' }), market('aave-v3:ethereum:x', { apy: '10', network: 'ethereum' }),
      market('closed', { apy: '50', execution: { kind: 'CLOSED_NOW', reason: 'SUPPLY_CAP_REACHED' } }), market('research', { apy: '90', execution: { kind: 'RESEARCH_ONLY', reason: 'PROTOCOL_NOT_INTEGRATED' } }),
      market('strange', { apy: '80', outlier: true }), market('pool', { apy: '70', execution: { kind: 'EXECUTABLE', action: 'liquidity', network: 'base', asset: 'USDC/WETH', protocol: 'uniswap-v3', market: 'x', request: '' } })];
    const { port, calls } = yields(markets);
    expect(valueOf(await one({ yields: port }, best()))).toBe('10');
    expect(calls[0]).toMatchObject({ executableOnly: true, asset: { symbol: 'USDC', address: null } });
    expect(valueOf(await one({ yields: port }, best({ networks: ['base', 'solana'] })))).toBe('7');
    expect(valueOf(await one({ yields: port }, best({ networks: ['base', 'solana'], except: AAVE_USDC })))).toBe('6.25');
    expect(valueOf(await one({ yields: port }, best({ asset: 'GHO' })))).toBe('YIELD_MARKET_NOT_FOUND');
    // "The best" of an incomplete list is not known.
    expect(valueOf(await one({ yields: yields(markets, [status({ status: 'PARTIAL' })]).port }, best()))).toBe('YIELD_SOURCE_UNAVAILABLE');
  });
  it('one market FloFi would use, without a rate, may be the best one: then nobody knows', async () => {
    const ask = (patch: Partial<YieldMarket>, subject: object = {}) => one({ yields: yields([market(AAVE_USDC), market(KAMINO, { apy: '6.2', ...patch })]).port }, best(subject)).then(valueOf);
    expect([await ask({}), await ask({ apy: null })]).toEqual(['6.2', 'YIELD_SOURCE_UNAVAILABLE']);
    // Unless it is not one of the markets compared: excluded, on another network, of another asset, or closed.
    expect([await ask({ apy: null }, { except: KAMINO }), await ask({ apy: null }, { networks: ['base'] }), await ask({ apy: null, execution: { kind: 'CLOSED_NOW', reason: 'SUPPLY_CAP_REACHED' } })]).toEqual(['4', '4', '4']);
    expect(await ask({ apy: null, execution: { kind: 'EXECUTABLE', action: 'supply', network: 'solana', asset: 'SOL', protocol: 'kamino-lend', market: null, request: '' } })).toBe('4');
  });
  it('pools that pay more never push the lending markets out of the answer', async () => {
    const pools = Array.from({ length: 60 }, (_, i) => market(`defillama:${String(i).padStart(8, '0')}-c668-4682-b9f9-296708a3dd90`, { apy: String(10 + i), category: 'LIQUIDITY', tokens: [{ address: BASE_USDC, symbol: 'USDC', verified: true }],
      execution: { kind: 'EXECUTABLE', action: 'liquidity', network: 'base', asset: 'USDC/WETH', protocol: 'uniswap-v3', market: 'x', request: '' } }));
    const { port } = yields([]), offered = [market(AAVE_USDC, { tokens: [{ address: BASE_USDC, symbol: 'USDC', verified: true }] }), ...pools];
    const ranked: YieldReadPort = { ...port, markets: async query => ({ ...await port.markets(query), ...selectYieldMarkets(offered, query) }) };
    expect(valueOf(await one({ yields: ranked }, best()))).toBe('4');
  });
  it('names and dates a figure that came from the provider as the provider\'s', async () => {
    const enrichment = { source: 'DEFILLAMA', providerId: 'x', apy: '4', apyReward: '1.5', apyMean30d: null, tvlUsd: null, tvlBasis: null, observedAt: null, retrievedAt: ago(3_600_000), stale: false } as const;
    const reward = { ...apy('a', 'GT', '1'), metric: 'APY_REWARD' } as Predicate, of = (patch: object) => one({ yields: yields([market(AAVE_USDC, { apyReward: '1.5', enrichment: { ...enrichment, ...patch } })]).port }, reward);
    expect(await of({})).toMatchObject({ value: '1.5', source: 'DEFILLAMA', observedAt: ago(3_600_000) });
    expect(await of({ stale: true })).toEqual({ ok: false, code: 'YIELD_STALE' });
  });
  it('a TVL change needs both ends of the period', async () => {
    const DAY = 86_400_000, point = (days: number, tvlUsd: string | null) => ({ at: ago(days * DAY), apy: null, apyBase: null, apyReward: null, tvlUsd });
    const change = (points: ReturnType<typeof point>[], patch: object = {}): Promise<string> => one({ yieldHistory: true, yields: yields([], undefined, { ok: true, market: POOL, source: 'DEFILLAMA', points, retrievedAt: NOW.toISOString(), stale: false, ...patch } as YieldHistoryResult).port },
      { op: 'IS', id: 'a', metric: 'TVL_CHANGE', subject: { kind: 'MARKET', id: POOL }, days: 7, comparison: 'LTE', value: '-20' }).then(valueOf);
    expect(await change([point(9, '900'), point(7.2, '1000'), point(6, '2000'), point(0.2, '750')])).toBe('-25');
    expect(await change([point(9, '900'), point(4, '2000'), point(0.2, '750')])).toBe('YIELD_HISTORY_GAP');
    expect(await change([point(0.2, '750')])).toBe('YIELD_HISTORY_GAP');
    expect(await change([point(12, '900'), point(5, '750')])).toBe('YIELD_STALE');
    expect(await change([point(7, '0'), point(0, '750')])).toBe('READING_INVALID');
    expect(await change([point(7, '1000'), point(0, '750')], { stale: true })).toBe('YIELD_STALE');
    expect(await change([], { ok: false, code: 'SOURCE_DISABLED' })).toBe('YIELD_HISTORY_UNAVAILABLE');
  });
});

describe('the owner\'s own wallet', () => {
  const row = (patch: Partial<Omit<SnapshotRow, 'asset'>> & { asset?: Partial<SnapshotRow['asset']> } = {}): SnapshotRow => ({ wallet: 0, network: 'base', kind: 'LIQUID', protocol: null, positionId: null, units: '1500000', price: null, valueUsd: '1.50',
    unpriced: null, discovery: 'CATALOG', catalog: true, apyPercent: null, ...patch, asset: { key: `base:${BASE_USDC}`, group: 'USDC', address: BASE_USDC, symbol: 'USDC', name: null, decimals: 6, logo: null, ...patch.asset } });
  const net = (network: string, state: SnapshotNetworkCoverage['status'] = 'COMPLETE', discovery: SnapshotNetworkCoverage['discovery'] = 'NOT_CONFIGURED'): SnapshotNetworkCoverage => ({ wallet: 0, network, status: state, discovery, observedAt: ago(30_000), code: null });
  const scan = (protocol: string, state: SnapshotProtocolCoverage['status'] = 'COMPLETE', patch: object = {}): SnapshotProtocolCoverage => ({ wallet: 0, network: 'base', protocol, status: state, observedAt: ago(20_000), ...patch });
  const eth = { key: 'base:native', group: 'ETH', address: null, symbol: 'ETH', decimals: 18 };
  const supplied = row({ kind: 'SUPPLIED', protocol: 'Aave V3', positionId: 'eip155:8453:Aave V3', units: '300000000', valueUsd: '300.00', apyPercent: '4.1' });
  const base: PortfolioSnapshot = { format: 'flofi.portfolio-snapshot.v1', observedAt: NOW.toISOString(), oldestObservedAt: ago(30_000), wallets: [{ namespace: 'eip155', address: OWNER_A.address, verified: true, origin: 'ACCOUNT' }],
    rows: [row({ units: '600000000', valueUsd: '600.00' }), row({ asset: eth, units: '100000000000000000', valueUsd: '300.00' }), supplied,
      row({ kind: 'DEBT', protocol: 'Aave V3', positionId: 'eip155:8453:Aave V3', asset: eth, units: '1', valueUsd: '100.00' }), row({ asset: { key: 'base:0xspam', address: '0xspam', symbol: 'SPAM' }, valueUsd: null, unpriced: 'NO_PRICE', discovery: 'INDEXER', catalog: false })],
    totals: { grossUsd: '1200.00', walletUsd: '900.00', defiUsd: '300.00', debtUsd: '100.00', netUsd: '1100.00', complete: false }, allocation: { byNetwork: [], byAsset: [], byProtocol: [], byWallet: [] },
    risk: [{ wallet: 0, network: 'base', protocol: 'Aave V3', positionId: 'eip155:8453:Aave V3', healthFactor: '1.8042', ltvBps: 3333, liquidationLtvBps: 7800 }],
    coverage: { networks: [net('base'), net('ethereum', 'NOT_ENABLED')], protocols: [scan('Aave V3'), scan('Uniswap V3')], unpricedCount: 1, suspectedSpamCount: 0, privateBalances: 'NOT_INCLUDED' }, mocked: false };
  const having = (patch: Partial<PortfolioSnapshot> = {}): PortfolioSnapshot => ({ ...base, ...patch });
  const covered = (networks: SnapshotNetworkCoverage[], protocols: SnapshotProtocolCoverage[] = [...base.coverage.protocols]) => ({ coverage: { ...base.coverage, networks, protocols } });
  const ask = (predicate: unknown, snapshot: PortfolioSnapshot | PortfolioSnapshotResult = base, owner = OWNER_A) =>
    one({ portfolio: async () => 'format' in snapshot ? { ok: true, snapshot } : snapshot }, { op: 'IS', id: 'a', comparison: 'GT', value: '1', ...predicate as object } as Predicate, NOW, owner).then(valueOf);
  const usdc = { network: 'base', address: BASE_USDC, symbol: 'USDC', decimals: 6 }, aave = { protocol: 'Aave V3', network: 'base', positionId: null }, wallet = { wallet: 'OWNER' };

  it('reads balances, shares and totals exactly', async () => {
    expect(await one({ portfolio: async () => ({ ok: true, snapshot: base }) }, balance('a', 'GT', '1'))).toEqual({ ok: true, value: '600', observedAt: ago(30_000), source: 'FLOFI_PORTFOLIO', evidence: 'PUBLIC_READ_ONLY' });
    expect(await ask({ metric: 'BALANCE_USD', subject: usdc })).toBe('600');
    expect(await ask({ metric: 'BALANCE', subject: { network: 'base', address: null, symbol: 'ETH', decimals: 18 } })).toBe('0.1');
    // USDC in the wallet and in Aave: 900 of 1200.
    expect(await ask({ metric: 'ASSET_ALLOCATION', subject: usdc })).toBe('75');
    expect(await ask({ metric: 'NETWORK_ALLOCATION', subject: { network: 'base' } })).toBe('100');
    expect(await Promise.all(['IDLE_USD', 'DEFI_USD', 'DEBT_USD', 'NET_USD'].map(metric => ask({ metric, subject: wallet })))).toEqual(['900.00', '300.00', '100.00', '1100.00']);
  });
  it('adds the same issuer\'s asset over the wallet\'s networks, each balance once, and only when every network was read', async () => {
    const at = (network: string, address: string | null, units: string, patch: object = {}) => row({ network, units, valueUsd: '10.00', ...patch, asset: { key: `${network}:${address ?? 'native'}`, address, decimals: address ? 6 : 18 } });
    const MAINNET_USDC = '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48', rows = [at('base', BASE_USDC, '1500000'), at('ethereum', MAINNET_USDC, '2500000'), at('base', '0x' + '7'.repeat(40), '9000000'), at('ethereum', null, '1000000000000000000'),
      at('base', BASE_USDC, '4000000', { kind: 'SUPPLIED', protocol: 'Aave V3', positionId: 'p' })], total = { metric: 'TOTAL_BALANCE', subject: usdc };
    expect(await ask(total, having({ rows, ...covered([net('base'), net('ethereum'), net('arbitrum-one', 'NOT_ENABLED')]) }))).toBe('4');
    expect(await ask({ ...total, metric: 'TOTAL_BALANCE_USD' }, having({ rows, ...covered([net('base'), net('ethereum')]) }))).toBe('20');
    // Whichever network the asset was named on, the total is the same; ether is its own asset, and a token of the same letters elsewhere is none of them.
    expect(await ask({ ...total, subject: { ...usdc, network: 'ethereum', address: MAINNET_USDC } }, having({ rows, ...covered([net('base'), net('ethereum')]) }))).toBe('4');
    expect(await ask({ ...total, subject: { network: 'base', address: null, symbol: 'ETH', decimals: 18 } }, having({ rows, ...covered([net('base'), net('ethereum')]) }))).toBe('1');
    expect(await ask(total, having({ rows, ...covered([net('base'), net('ethereum', 'PARTIAL')]) }))).toBe('PORTFOLIO_PARTIAL');
    expect(readExpression({ version: 1, checkEveryMinutes: 15, root: { op: 'IS', id: 'a', comparison: 'GT', value: '1', metric: 'TOTAL_BALANCE', subject: { ...usdc, address: '0x' + '7'.repeat(40) } } })).toEqual({ ok: false, code: 'CONDITION_ASSET_ONE_NETWORK' });
  });
  it('reads one position\'s own figures', async () => {
    expect(await Promise.all(['HEALTH_FACTOR', 'LTV', 'LIQUIDATION_DISTANCE', 'POSITION_APY', 'POSITION_USD'].map(metric => ask({ metric, subject: aave })))).toEqual(['1.8042', '33.33', '57.269230761', '4.1', '300']);
    expect(await ask({ metric: 'HEALTH_FACTOR', subject: { ...aave, positionId: 'eip155:8453:Aave V3' } })).toBe('1.8042');
    const pool = (id: string, kind: SnapshotRow['kind'], valueUsd: string | null) => row({ kind, protocol: 'Uniswap V3', positionId: id, valueUsd, unpriced: valueUsd === null ? 'NO_PRICE' : null });
    const fees = having({ rows: [pool('n:1', 'LIQUIDITY', '50.00'), pool('n:1', 'LIQUIDITY', '60.00'), pool('n:1', 'COLLECTABLE_FEE', '2.10'), pool('n:1', 'COLLECTABLE_FEE', '0.05'), pool('n:2', 'LIQUIDITY', '5.00')] });
    const uni = (positionId: string | null) => ({ protocol: 'Uniswap V3', network: 'base', positionId });
    expect([await ask({ metric: 'POSITION_USD', subject: uni('n:1') }, fees), await ask({ metric: 'POSITION_USD', subject: uni(null) }, fees), await ask({ metric: 'COLLECTABLE_FEES_USD', subject: uni('n:1') }, fees),
      await ask({ metric: 'COLLECTABLE_FEES_USD', subject: uni('n:2') }, fees)]).toEqual(['110', '115', '2.15', 'POSITION_FEES_NOT_READ']);
    expect(await ask({ metric: 'POSITION_USD', subject: uni('n:1') }, having({ rows: [pool('n:1', 'LIQUIDITY', '50.00'), pool('n:1', 'LIQUIDITY', null)] }))).toBe('NO_PRICE');
    // Liquidity locked for good is read where that position is asked about, and is in no sum; its fees are its owner's like any other.
    const locked = having({ rows: [pool('n:1', 'LIQUIDITY', '50.00'), pool('n:1', 'COLLECTABLE_FEE', '1.00'), { ...pool('n:3', 'LIQUIDITY', '10000.00'), locked: true }, pool('n:3', 'COLLECTABLE_FEE', '7.00')] });
    expect([await ask({ metric: 'POSITION_USD', subject: uni(null) }, locked), await ask({ metric: 'POSITION_USD', subject: uni('n:3') }, locked), await ask({ metric: 'COLLECTABLE_FEES_USD', subject: uni(null) }, locked)]).toEqual(['50', '10000', '8']);
  });
  it('a missing position is unknown, never zero; several and none named is not a choice FloFi makes', async () => {
    // Part of a lending account was not read: what is left of it is not its value, nor the rate of the only deposit still listed.
    const account = { ...aave, positionId: 'eip155:8453:Aave V3' }, partly = { rows: [supplied], ...covered([net('base')], [scan('Aave V3', 'PARTIAL', { debtUnknown: true })]) };
    expect(await Promise.all(['POSITION_USD', 'POSITION_APY'].map(metric => ask({ metric, subject: account }, having(partly))))).toEqual(['POSITIONS_UNAVAILABLE', 'POSITIONS_UNAVAILABLE']);
    expect(await ask({ metric: 'POSITION_USD', subject: { ...aave, positionId: 'other' } })).toBe('POSITION_NOT_FOUND');
    expect(await ask({ metric: 'HEALTH_FACTOR', subject: aave }, having({ risk: [], rows: [] }))).toBe('POSITION_NOT_FOUND');
    // It owes, and its risk was not stated: that is not a position without a debt.
    expect(await ask({ metric: 'HEALTH_FACTOR', subject: aave }, having({ risk: [] }))).toBe('POSITION_RISK_NOT_STATED');
    expect(await ask({ metric: 'HEALTH_FACTOR', subject: aave }, having({ risk: [], ...covered([net('base')], [scan('Aave V3', 'UNAVAILABLE')]) }))).toBe('POSITIONS_UNAVAILABLE');
    expect(await ask({ metric: 'HEALTH_FACTOR', subject: aave }, having({ risk: [], ...covered([net('base')], [scan('Aave V3', 'WALLET_UNVERIFIED')]) }))).toBe('PORTFOLIO_WALLET_UNVERIFIED');
    expect(await ask({ metric: 'HEALTH_FACTOR', subject: aave }, having({ risk: [...base.risk, { ...base.risk[0]!, positionId: 'second' }] }))).toBe('POSITION_AMBIGUOUS');
    expect(await ask({ metric: 'HEALTH_FACTOR', subject: aave }, having({ risk: [{ ...base.risk[0]!, healthFactor: null }] }))).toBe('POSITION_RISK_NOT_STATED');
    expect(await ask({ metric: 'POSITION_APY', subject: aave }, having({ rows: [supplied, { ...supplied }] }))).toBe('POSITION_AMBIGUOUS');
  });
  it('a position that supplies and owes nothing is safe, not missing', async () => {
    const owing = (units: string) => row({ kind: 'DEBT', protocol: 'Aave V3', positionId: 'eip155:8453:Aave V3', asset: eth, units, valueUsd: '0.00' }), metrics = ['HEALTH_FACTOR', 'LTV', 'LIQUIDATION_DISTANCE'] as const;
    const read = (snapshot: PortfolioSnapshot, subject: object = aave) => Promise.all(metrics.map(metric => one({ portfolio: async () => ({ ok: true, snapshot }) }, { op: 'IS', id: 'a', comparison: 'GT', value: '1', metric, subject } as Predicate)));
    const clear = having({ risk: [], rows: [supplied] }), [health, ...rest] = await read(clear);
    expect(health).toMatchObject({ ok: true, unbounded: 'POSITION_NO_DEBT', observedAt: ago(20_000), source: 'FLOFI_PORTFOLIO' });
    expect(rest.map(valueOf)).toEqual(['0', '100']);
    expect((await read(clear, { ...aave, positionId: 'eip155:8453:Aave V3' })).map(item => item.ok)).toEqual([true, true, true]);
    expect((await read(having({ risk: [], rows: [supplied, owing('0')] }))).slice(1).map(valueOf)).toEqual(['0', '100']);
    // Only a scan that was read whole proves there is no debt, and only Aave states a health factor.
    expect((await read(having({ risk: [], rows: [supplied], ...covered([net('base')], [scan('Aave V3', 'PARTIAL', { debtUnknown: true })]) }), { ...aave, positionId: 'eip155:8453:Aave V3' })).map(valueOf)).toEqual(Array(3).fill('POSITIONS_UNAVAILABLE'));
    const kamino = { protocol: 'Kamino Lend', network: 'base', positionId: null };
    expect((await read(having({ risk: [], rows: [{ ...supplied, protocol: 'Kamino Lend' }], ...covered([net('base')], [scan('Kamino Lend', 'PARTIAL')]) }), kamino)).map(valueOf)).toEqual(['POSITION_RISK_NOT_STATED', '0', '100']);
    // A pool position has no such figure.
    expect((await read(having({ risk: [], rows: [row({ kind: 'LIQUIDITY', protocol: 'Uniswap V3', positionId: 'n:1' })] }), { protocol: 'Uniswap V3', network: 'base', positionId: null })).map(valueOf)).toEqual(Array(3).fill('POSITION_RISK_NOT_STATED'));
  });
  it('fees of several positions are a sum only when every one was read', async () => {
    const pool = (id: string, kind: SnapshotRow['kind'], valueUsd: string) => row({ kind, protocol: 'Uniswap V3', positionId: id, valueUsd }), all = { metric: 'COLLECTABLE_FEES_USD', subject: { protocol: 'Uniswap V3', network: 'base', positionId: null } };
    const rows = [pool('n:1', 'LIQUIDITY', '50.00'), pool('n:1', 'COLLECTABLE_FEE', '3.00'), pool('n:2', 'LIQUIDITY', '5.00')];
    expect([await ask(all, having({ rows })), await ask(all, having({ rows: [...rows, pool('n:2', 'COLLECTABLE_FEE', '0.50')] }))]).toEqual(['POSITION_FEES_NOT_READ', '3.5']);
  });
  it('fees that were read as nothing are zero, and what a protocol only recorded settles a comparison only where more would not change it', async () => {
    const subject = { protocol: 'Uniswap V3', network: 'base', positionId: 'n:1' };
    const pool = (kind: SnapshotRow['kind'], valueUsd: string, patch: Partial<SnapshotRow> = {}) => row({ kind, protocol: 'Uniswap V3', positionId: 'n:1', valueUsd, ...patch });
    const fees = (rows: SnapshotRow[], comparison = 'GT', value = '20') => ask({ metric: 'COLLECTABLE_FEES_USD', subject, comparison, value }, having({ rows: [pool('LIQUIDITY', '50.00'), ...rows] }));
    expect([await fees([pool('COLLECTABLE_FEE', '0.00', { units: '0' }), pool('COLLECTABLE_FEE', '0.00', { units: '0' })]), await fees([])]).toEqual(['0', 'POSITION_FEES_NOT_READ']);
    const recorded = (valueUsd: string) => [pool('COLLECTABLE_FEE', valueUsd, { recorded: true })];
    expect([await fees(recorded('25.00')), await fees(recorded('5.00')), await fees(recorded('25.00'), 'LT'), await fees(recorded('5.00'), 'LT')]).toEqual(['25', 'POSITION_FEES_RECORDED_ONLY', '25', 'POSITION_FEES_RECORDED_ONLY']);
  });
  it('says whether one pool position is in its range, by the pool\'s own rule', async () => {
    const pool = (positionId: string, rangeState: NonNullable<SnapshotRow['rangeState']> | null, units: string | null = '5') =>
      ['0', units].map(side => row({ kind: 'LIQUIDITY', protocol: 'Uniswap V3', positionId, rangeState, units: side }));
    const range = (rows: SnapshotRow[], positionId: string | null = 'n:1', patch: Partial<PortfolioSnapshot> = {}) => ask({ metric: 'IN_RANGE', subject: { protocol: 'Uniswap V3', network: 'base', positionId } }, having({ rows, ...patch }));
    // One side of a position that is out of its range is exactly nothing: it is still there.
    expect([await range(pool('n:1', 'IN_RANGE')), await range(pool('n:1', 'BELOW_RANGE')), await range(pool('n:1', 'ABOVE_RANGE'))]).toEqual(['1', '0', '0']);
    expect([await range(pool('n:1', null)), await range(pool('n:1', 'BELOW_RANGE', '0')), await range([])]).toEqual(['POSITION_RANGE_NOT_READ', 'POSITION_EMPTY', 'POSITION_NOT_FOUND']);
    const two = [...pool('n:1', 'BELOW_RANGE'), ...pool('n:2', 'IN_RANGE')], partly = covered([net('base')], [scan('Uniswap V3', 'PARTIAL')]);
    // Named: that one, also when others were not read. Not named: the only one that has something left.
    expect([await range(two), await range(two, 'n:2'), await range(two, null), await range([...two, ...pool('n:3', 'IN_RANGE', '0')].slice(2), null)]).toEqual(['0', '1', 'POSITION_AMBIGUOUS', '1']);
    expect([await range(two, 'n:1', partly), await range(two, null, partly), await range(two, 'n:9', partly)]).toEqual(['0', 'POSITIONS_UNAVAILABLE', 'POSITIONS_UNAVAILABLE']);
  });
  it('a risk that rests on prices past their age is unknown with that reason', async () => {
    const stale = having({ risk: [{ ...base.risk[0]!, healthFactor: null, ltvBps: null, liquidationLtvBps: null, unread: 'KAMINO_PRICES_STALE' }] });
    expect(await Promise.all(['LTV', 'LIQUIDATION_DISTANCE'].map(metric => ask({ metric, subject: aave }, stale)))).toEqual(['KAMINO_PRICES_STALE', 'KAMINO_PRICES_STALE']);
  });
  it('a token that stands for a lending position is never read as a wallet balance', async () => {
    const market = AAVE_V3_MARKETS.find(item => item.network === 'Base')!, reserve = market.reserves.find(item => item.asset === BASE_USDC)!, earn = JUPITER_LEND_MAINNET.markets.find(item => item.product === 'JUPITER_EARN')!;
    const whole = having({ rows: [], ...covered([net('base', 'COMPLETE', 'COMPLETE'), net('solana', 'COMPLETE', 'COMPLETE')]) });
    const tokens = [{ network: 'base', address: reserve.aToken.toLowerCase() }, { network: 'base', address: reserve.variableDebtToken.toLowerCase() }, { network: 'solana', address: earn.product === 'JUPITER_EARN' ? earn.fTokenMint : '' }];
    for (const token of tokens) for (const metric of ['BALANCE', 'BALANCE_USD', 'ASSET_ALLOCATION']) expect(await ask({ metric, subject: { ...token, symbol: 'X', decimals: 6 } }, whole), `${metric} ${token.address}`).toBe('HOLDING_IS_POSITION');
    // Said whether the wallet could be read or not, so a creation is refused for the reason that will not pass.
    expect(await ask({ metric: 'BALANCE', subject: { ...tokens[0], symbol: 'X', decimals: 6 } }, { ok: false, code: 'PORTFOLIO_BUSY' })).toBe('HOLDING_IS_POSITION');
    // A share of another protocol is listed without a price: it is held, and its part of the assets is not zero.
    const share = '0x' + '34'.repeat(20), held = having({ rows: [row(), row({ kind: 'RECEIPT', asset: { key: `base:${share}`, address: share, symbol: 'vUSDC' }, valueUsd: null, unpriced: 'NO_PRICE', catalog: false })], ...covered([net('base', 'COMPLETE', 'COMPLETE')]) });
    const subject = { network: 'base', address: share, symbol: 'vUSDC', decimals: 6 };
    expect([await ask({ metric: 'BALANCE', subject }, held), await ask({ metric: 'ASSET_ALLOCATION', subject }, held)]).toEqual(['1.5', 'NO_PRICE']);
    // The Solana search leaves out what looks like an NFT, so it proves nothing about one.
    expect(await ask({ metric: 'BALANCE', subject: { network: 'solana', address: WIF.mint, symbol: 'NFT', decimals: 0 } }, whole)).toBe('HOLDING_NOT_FOUND');
  });
  it('an absent asset is zero only when the read proves it', async () => {
    const empty = (network: SnapshotNetworkCoverage) => having({ rows: [], ...covered([network]) }), unlisted = { network: 'base', address: '0x' + '12'.repeat(20), symbol: 'X', decimals: 18 };
    expect([await ask({ metric: 'BALANCE', subject: usdc }, empty(net('base'))), await ask({ metric: 'BALANCE_USD', subject: usdc }, empty(net('base')))]).toEqual(['0', '0']);
    expect(await ask({ metric: 'BALANCE', subject: unlisted }, empty(net('base')))).toBe('HOLDING_NOT_FOUND');
    expect(await ask({ metric: 'BALANCE', subject: unlisted }, empty(net('base', 'COMPLETE', 'COMPLETE')))).toBe('0');
    expect(await ask({ metric: 'BALANCE', subject: usdc }, empty(net('base', 'PARTIAL')))).toBe('PORTFOLIO_NETWORK_UNAVAILABLE');
    expect(await ask({ metric: 'BALANCE', subject: usdc }, empty(net('base', 'NOT_ENABLED')))).toBe('PORTFOLIO_NETWORK_NOT_ENABLED');
    expect(await ask({ metric: 'BALANCE', subject: usdc }, having({ rows: [row({ units: null })] }))).toBe('BALANCE_UNAVAILABLE');
    expect(await ask({ metric: 'BALANCE', subject: { ...usdc, decimals: 18 } })).toBe('ASSET_IDENTITY_MISMATCH');
    expect(await ask({ metric: 'BALANCE_USD', subject: usdc }, having({ rows: [row({ valueUsd: null, unpriced: 'PRICES_UNAVAILABLE' })] }))).toBe('PRICES_UNAVAILABLE');
    // A Stock Token's balance is the one its holder sees.
    expect(await ask({ metric: 'BALANCE', subject: usdc }, having({ rows: [row({ units: '1000000', displayUnits: '2500000' })] }))).toBe('2.5');
  });
  it('a total that a failed read only bounds is unknown; spam without a price does not make it so', async () => {
    const total = (patch: Partial<PortfolioSnapshot>, metric = 'IDLE_USD') => ask({ metric, subject: wallet }, having(patch));
    expect(await total(covered([net('base'), net('arbitrum-one', 'UNAVAILABLE')]))).toBe('PORTFOLIO_PARTIAL');
    expect(await total({ rows: [row(), row({ valueUsd: null, unpriced: 'PRICES_UNAVAILABLE' })] })).toBe('PORTFOLIO_PARTIAL');
    expect(await total({ totals: { ...base.totals, walletUsd: null } })).toBe('PORTFOLIO_TOTAL_WITHHELD');
    expect(await total({ totals: { ...base.totals, netUsd: null } }, 'NET_USD')).toBe('PORTFOLIO_TOTAL_WITHHELD');
    expect(await total(covered([net('base')], [scan('Aave V3', 'UNAVAILABLE')]), 'DEFI_USD')).toBe('PORTFOLIO_PARTIAL');
    // The wallet's own part does not wait for the positions.
    expect(await total(covered([net('base')], [scan('Aave V3', 'UNAVAILABLE')]))).toBe('900.00');
    // Kamino's reader always says which obligations it does not search; the snapshot's totals accept that, unless a debt may be missing.
    expect(await total(covered([net('base')], [scan('Kamino Lend', 'PARTIAL')]), 'NET_USD')).toBe('1100.00');
    expect(await total(covered([net('base')], [scan('Kamino Lend', 'PARTIAL', { debtUnknown: true })]), 'NET_USD')).toBe('PORTFOLIO_PARTIAL');
    expect(await total(covered([net('base')], [scan('Uniswap V3', 'PARTIAL')]), 'DEFI_USD')).toBe('PORTFOLIO_PARTIAL');
    expect(await ask({ metric: 'NETWORK_ALLOCATION', subject: { network: 'base' } }, having({ rows: [], totals: { ...base.totals, grossUsd: '0.00' } }))).toBe('PORTFOLIO_EMPTY');
  });
  it('a search for other tokens that failed, or a listed asset without a price, leaves only a lower bound', async () => {
    const figures = async (patch: Partial<PortfolioSnapshot>) => [...await Promise.all(['IDLE_USD', 'NET_USD'].map(metric => ask({ metric, subject: wallet }, having(patch)))), await ask({ metric: 'ASSET_ALLOCATION', subject: usdc }, having(patch)),
      await ask({ metric: 'NETWORK_ALLOCATION', subject: { network: 'base' } }, having(patch))];
    for (const discovery of ['UNAVAILABLE', 'PARTIAL'] as const) expect(await figures(covered([net('base', 'COMPLETE', discovery)])), discovery).toEqual(Array(4).fill('PORTFOLIO_PARTIAL'));
    // A source this deployment does not have is a stated limit of every read, not a failure of this one; a network that is off is outside the figure.
    for (const discovery of ['NOT_CONFIGURED', 'UNSUPPORTED', 'COMPLETE'] as const) expect((await figures(covered([net('base', 'COMPLETE', discovery), net('robinhood', 'NOT_ENABLED', 'UNAVAILABLE')])))[0], discovery).toBe('900.00');
    expect(await figures({ rows: [...base.rows, row({ asset: { key: 'base:0xdai', address: '0xdai', symbol: 'DAI' }, valueUsd: null, unpriced: 'NO_PRICE' })] })).toEqual(Array(4).fill('PORTFOLIO_PARTIAL'));
    // The value in positions does not stand on that search.
    expect(await ask({ metric: 'DEFI_USD', subject: wallet }, having(covered([net('base', 'COMPLETE', 'UNAVAILABLE')])))).toBe('300.00');
  });
  it('what a stranger can send does not make the totals unknown', async () => {
    const figures = (rows: readonly SnapshotRow[], totals: Partial<PortfolioSnapshot['totals']> = {}) => Promise.all(['IDLE_USD', 'DEFI_USD', 'NET_USD'].map(metric => ask({ metric, subject: wallet }, having({ rows, totals: { ...base.totals, ...totals } }))));
    const junk = (patch: object) => row({ asset: { key: 'base:0xjunk', address: '0xjunk', symbol: 'JUNK' }, valueUsd: null, discovery: 'INDEXER', catalog: false, ...patch }), pool = { kind: 'LIQUIDITY' as const, protocol: 'Uniswap V3', positionId: 'n:9', discovery: 'POSITION' as const };
    for (const sent of [junk({ unpriced: 'BALANCE_UNAVAILABLE', displayUnits: null }), junk({ unpriced: 'NO_PRICE' }), junk({ unpriced: 'SUSPECTED_SPAM' }), junk({ ...pool, unpriced: 'LOW_LIQUIDITY' }), junk({ ...pool, unpriced: 'SUSPECTED_SPAM' }), junk({ ...pool, unpriced: 'NO_PRICE' })])
      expect(await figures([...base.rows, sent]), `${sent.kind} ${sent.unpriced}`).toEqual(['900.00', '300.00', '1100.00']);
    // The snapshot withholds a zero beside such a row. Nothing that counts is there, so the total is zero, and a rule on it still works.
    expect(await figures([row({ units: '0', valueUsd: '0.00' }), junk({ unpriced: 'NO_PRICE' }), junk({ ...pool, unpriced: 'NO_PRICE' })], { walletUsd: null, defiUsd: null, netUsd: null, grossUsd: null, debtUsd: '0.00' })).toEqual(['0', '0', '0']);
    // What was not read, or is FloFi's own to price, still does.
    for (const own of [junk({ ...pool, unpriced: 'PRICES_UNAVAILABLE' }), junk({ ...pool, unpriced: 'BALANCE_UNAVAILABLE', units: null }), junk({ ...pool, unpriced: 'NO_PRICE', catalog: true }), junk({ kind: 'SUPPLIED', protocol: 'Aave V3', unpriced: 'NO_PRICE' })])
      expect((await figures([...base.rows, own]))[1], `${own.kind} ${own.unpriced}`).toBe('PORTFOLIO_PARTIAL');
  });
  it('a protocol this deployment does not read leaves a gap in what it could hold', async () => {
    const figures = (protocols: SnapshotProtocolCoverage[]) => Promise.all(['DEFI_USD', 'DEBT_USD', 'NET_USD'].map(metric => ask({ metric, subject: wallet }, having(covered([net('base')], protocols)))));
    expect(await figures([scan('Aave V3'), scan('Uniswap V3', 'UNSUPPORTED', { notServed: true })])).toEqual(['PORTFOLIO_PARTIAL', '100.00', 'PORTFOLIO_PARTIAL']);
    expect(await figures([scan('Aave V3', 'UNSUPPORTED', { notServed: true, debtUnknown: true }), scan('Uniswap V3')])).toEqual(Array(3).fill('PORTFOLIO_PARTIAL'));
    // No such market on that network: nothing to read there.
    expect(await figures([scan('Aave V3'), scan('Uniswap V3', 'UNSUPPORTED')])).toEqual(['300.00', '100.00', '1100.00']);
  });
  it('uses only a recent snapshot of exactly this wallet', async () => {
    expect(await ask({ metric: 'BALANCE', subject: usdc }, having({ observedAt: ago(MAX_AGE_MS.portfolio + 1) }))).toBe('PORTFOLIO_STALE');
    expect(await ask({ metric: 'BALANCE', subject: usdc }, base, OWNER_B)).toBe('PORTFOLIO_WALLET_MISMATCH');
    expect(await ask({ metric: 'BALANCE', subject: usdc }, having({ wallets: [...base.wallets, ...base.wallets] }))).toBe('PORTFOLIO_WALLET_MISMATCH');
    expect(await ask({ metric: 'BALANCE', subject: usdc }, { ok: false, code: 'PORTFOLIO_BUSY' })).toBe('PORTFOLIO_BUSY');
  });
  it('shares one snapshot among the rules of one wallet and never between wallets', async () => {
    const asked: string[] = [], watch = observer({ portfolio: async ({ address }) => { asked.push(address); return { ok: true, snapshot: having({ wallets: [{ ...base.wallets[0]!, address }], rows: [row({ units: address === OWNER_A.address ? '1000000' : '2000000' })] }) }; } });
    const read = (owner: typeof OWNER_A, now = NOW) => watch.observe({ owner, predicates: [balance('a', 'GT', '1'), { ...balance('b', 'GT', '1'), metric: 'BALANCE_USD' } as Predicate], now }).then(r => valueOf(r.get('a')));
    expect(await Promise.all([read(OWNER_A), read(OWNER_B), read(OWNER_A), read(OWNER_B, later(10_000))])).toEqual(['1', '2', '1', '2']);
    expect(asked).toEqual([OWNER_A.address, OWNER_B.address]);
  });
  it('a wallet is read only when a comparison needs it', async () => {
    const portfolio = vi.fn(async (): Promise<PortfolioSnapshotResult> => ({ ok: true, snapshot: base }));
    await observer({ price: prices({ ETH: '1' }).source, portfolio }).observe({ owner: OWNER_A, predicates: [price('a', 'ETH', 'LT', '1')], now: NOW });
    expect(portfolio).not.toHaveBeenCalled();
  });
});

describe('a source that never answers', () => {
  it('is a coded failure after its budget, and the other comparisons keep their values', async () => {
    vi.useFakeTimers({ now: NOW });
    const never = new Promise<never>(() => undefined), watch = observer({ price: prices({ ETH: '3000' }).source, yields: { ...yields([]).port, byId: () => never }, portfolio: () => never });
    const reading = watch.observe({ owner: OWNER_A, predicates: [price('a', 'ETH', 'LT', '1'), apy('b', 'LT', '4'), balance('c', 'GT', '1')], now: NOW });
    await vi.advanceTimersByTimeAsync(30_000);
    expect([...(await reading).values()].map(valueOf)).toEqual(['3000', 'YIELD_SOURCE_TIMEOUT', 'PORTFOLIO_SOURCE_TIMEOUT']);
  });
});
