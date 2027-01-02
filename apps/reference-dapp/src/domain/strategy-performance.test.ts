// SPDX-License-Identifier: AGPL-3.0-only
// BUILD-FLOFI-PHANTOM-STRATEGY-MONITORING-001 (P02): the figures of a strategy, each small enough to be worked out by hand. Every price, amount and date here is invented.
import { describe, expect, it } from 'vitest';
import { performanceOf, pricedSubjects, ranked, together, inCents, type Closes, type MovedAsset, type Movement, type StrategyFacts, type StrategyOccurrence } from './strategy-performance';
import { DAY_MS, type DailyClose } from './price-series';

const day = (date: string) => Date.parse(`${date}T00:00:00Z`) / DAY_MS, NOW = Date.parse('2026-12-31T12:00:00Z');
const USDC: MovedAsset = { key: 'eip155:8453/erc20:usdc', symbol: 'USDC', decimals: 6, price: null, dollar: true }, USDC_SOL: MovedAsset = { ...USDC, key: 'solana/token:usdc' };
const ETH: MovedAsset = { key: 'eip155:8453/native:ETH', symbol: 'ETH', decimals: 18, price: { asset: 'ETH' }, dollar: false }, SOL: MovedAsset = { key: 'solana/native:SOL', symbol: 'SOL', decimals: 9, price: { asset: 'SOL' }, dollar: false };
const AVAX: MovedAsset = { key: 'eip155:43114/native:AVAX', symbol: 'AVAX', decimals: 18, price: null, dollar: false };
const eth = (amount: number) => (BigInt(Math.round(amount * 1e6)) * 10n ** 12n).toString(), usdc = (amount: number) => String(Math.round(amount * 1e6));
/** Every day of December at one price, with the days that differ. */
const closes = (price: number, changes: Record<string, number | null> = {}): readonly DailyClose[] => Array.from({ length: 31 }, (_, i) => day('2026-12-01') + i).flatMap(d => { const date = new Date(d * DAY_MS).toISOString().slice(0, 10), at = date in changes ? changes[date] : price; return at === null || at === undefined ? [] : [{ day: d, price: at }]; });
const PRICES: Closes = new Map([['ETH', closes(2000, { '2026-12-31': 3000 })], ['SOL', closes(100)], ['BTC', closes(50_000, { '2026-12-31': 55_000 })]]);
const trade = (id: string, at: string, paid: number, got: number, patch: Partial<Movement> = {}): Movement => ({ id, occurrenceId: `occ-${id}`, at: `${at}T10:00:00Z`, kind: 'TRADE', spent: [{ asset: USDC, units: usdc(paid) }], received: [{ asset: ETH, units: eth(got) }], networkFees: [], ...patch });
const occurrence = (id: string, at: string, status: StrategyOccurrence['status'] = 'COMPLETED', patch: Partial<StrategyOccurrence> = {}): StrategyOccurrence => ({ id: `occ-${id}`, dueAt: `${at}T10:00:00Z`, status, ...patch });
const facts = (movements: readonly Movement[], occurrences: readonly StrategyOccurrence[], patch: Partial<StrategyFacts> = {}): StrategyFacts => ({ strategyId: 'aut_1', name: 'Weekly ETH', state: 'ACTIVE', createdAt: '2026-12-01T00:00:00Z', about: { kind: 'RECURRING_TRADE', assets: ['ETH', 'WETH'] }, movements, occurrences, ...patch });

describe('a recurring purchase', () => {
  const buys = [trade('a', '2026-12-07', 100, 0.05), trade('b', '2026-12-14', 100, 0.05), trade('c', '2026-12-21', 100, 0.05)];
  const weekly = facts(buys, [occurrence('a', '2026-12-07'), occurrence('b', '2026-12-14'), occurrence('c', '2026-12-21'), occurrence('d', '2026-12-28', 'MISSED')],
    { buys: { asset: { asset: 'ETH' }, amount: '100', schedule: { frequency: 'WEEKLY', weekday: 1, time: '10:00', timezone: 'UTC' } } });
  const result = performanceOf(weekly, PRICES, NOW), figures = result.figures!;
  it('states what was put in, what it is worth and the result, all from its own executions', () => {
    expect(result).toMatchObject({ status: 'MEASURED', measured: 3, counts: { COMPLETED: 3, MISSED: 1, FAILED: 0, PENDING: 0, PARTIAL: 0, CANCELLED: 0 }, notMeasured: {} });
    // 300 dollars bought 0.15 ETH, worth 3,000 each at the last close.
    expect(figures).toMatchObject({ investedUsd: '300', entries: 3, realizedUsd: '0', soldUsd: '0', holdings: [{ symbol: 'ETH', amount: '0.15', usd: '450' }], value: { usd: '450', close: '2026-12-31', unrealizedUsd: '150', netUsd: '150', returnPercent: '50' } });
  });
  it('weighs each amount by how long it was in (modified Dietz): the period is 24 days and 2 hours, and the three were in for all of it, 17 and 10 days of it', () => {
    const length = 24 * 24 + 2, average = 100 + 100 * (17 * 24 + 2) / length + 100 * (10 * 24 + 2) / length;
    expect(Number(figures.value!.weightedPercent)).toBeCloseTo(150 / average * 100, 6);
  });
  it('has a point for each close since the first purchase, with what was held then, and none before', () => {
    expect(figures.history[0]).toEqual({ date: '2026-12-08', investedUsd: '100', valueUsd: '100' }); expect(figures.history.at(-1)).toEqual({ date: '2026-12-31', investedUsd: '300', valueUsd: '450' }); expect(figures.history).toHaveLength(24);
    const gap = performanceOf(weekly, new Map([...PRICES, ['ETH', closes(2000, { '2026-12-10': null, '2026-12-31': 3000 })]]), NOW).figures!;
    expect(gap.history.some(point => point.date === '2026-12-10')).toBe(false); expect(gap.history).toHaveLength(23);
  });
  it('sets beside it the same dollars on the same days in Bitcoin, and the backtest of its own plan with every date carried out', () => {
    expect(result.benchmark).toEqual({ symbol: 'BTC', returnPercent: '10' });
    // Four Mondays at 2,000 each, worth 3,000: what the plan would have given before costs, and with the date that was missed.
    expect(result.simulation).toEqual({ purchases: 4, investedUsd: '400.00', returnPercent: '50' });
  });
  it('the order the executions are read in, and one that is named twice, change nothing', () => {
    expect(performanceOf({ ...weekly, movements: [buys[2]!, buys[0]!, buys[0]!, buys[1]!, buys[2]!] }, PRICES, NOW)).toEqual(result);
  });
  it('a daily plan is simulated on its own calendar too', () => {
    const daily = facts([trade('a', '2026-12-29', 10, 0.005)], [occurrence('a', '2026-12-29')], { buys: { asset: { asset: 'ETH' }, amount: '10', schedule: { frequency: 'DAILY', weekday: null, time: '10:00', timezone: 'UTC' } } });
    expect(performanceOf(daily, PRICES, NOW).simulation).toMatchObject({ purchases: 3, investedUsd: '30.00', returnPercent: '33.33' });
  });
});

describe('costs', () => {
  it('takes the network fee off the result once, and states FloFi\'s fee and the difference from the quote without taking them off again', () => {
    const { figures } = performanceOf(facts([trade('a', '2026-12-07', 100, 0.05, { networkFees: [{ asset: ETH, units: eth(0.001) }], platformFee: { asset: USDC, units: usdc(0.8) }, expected: eth(0.0505) })], [occurrence('a', '2026-12-07')]), PRICES, NOW);
    // Gas: 0.001 ETH at that day's 2,000. Value 150, less 100 put in, less 2.
    expect(figures).toMatchObject({ investedUsd: '100', value: { usd: '150', netUsd: '48', returnPercent: '48' }, costs: { network: { usd: '2', unpriced: [] }, platform: { usd: '0.8', unpriced: [] }, bridgeUsd: null, networkUnknown: 0 } });
    expect(Number(figures!.costs.quoteUsd)).toBeCloseTo(100 * 0.0005 / 0.0505, 9);
  });
  it('a network fee taken out of the trade itself is stated, and was already paid inside it; one in a coin nobody prices is stated as it was paid', () => {
    const inside = performanceOf(facts([trade('a', '2026-12-07', 100, 0.05, { networkFees: [{ asset: USDC, units: usdc(1), inside: true }] })], [occurrence('a', '2026-12-07')]), PRICES, NOW).figures!;
    expect(inside).toMatchObject({ value: { netUsd: '50' }, costs: { network: { usd: '1' } } });
    const avax = performanceOf(facts([trade('a', '2026-12-07', 100, 0.05, { networkFees: [{ asset: AVAX, units: eth(0.01) }] }), trade('b', '2026-12-14', 100, 0.05, { networkUnknown: true })], [occurrence('a', '2026-12-07'), occurrence('b', '2026-12-14')]), PRICES, NOW).figures!;
    expect(avax.value!.before).toEqual([{ symbol: 'AVAX', amount: '0.01' }]);
    expect(avax.costs).toMatchObject({ network: { usd: '0', unpriced: [{ symbol: 'AVAX', amount: '0.01' }] }, networkUnknown: 1 });
  });
  it('a failed execution that paid its network counts as a cost and as nothing else', () => {
    const { figures, counts } = performanceOf(facts([trade('a', '2026-12-07', 100, 0.05), { id: 'x', occurrenceId: 'occ-x', at: '2026-12-08T10:00:00Z', kind: 'TRADE', spent: [], received: [], networkFees: [{ asset: ETH, units: eth(0.0005) }] }], [occurrence('a', '2026-12-07'), occurrence('x', '2026-12-08', 'FAILED')]), PRICES, NOW);
    expect(counts).toMatchObject({ COMPLETED: 1, FAILED: 1 }); expect(figures).toMatchObject({ investedUsd: '100', entries: 1, value: { usd: '150', netUsd: '49' }, costs: { network: { usd: '1' } } });
  });
});

describe('several steps', () => {
  const bridge = (id: string, at: string, sent: number, came: number): Movement => ({ id, occurrenceId: 'occ-p', at: `${at}T10:00:00Z`, kind: 'BRIDGE', spent: [{ asset: USDC_SOL, units: usdc(sent) }], received: [{ asset: USDC, units: usdc(came) }], networkFees: [] });
  it('a bridge is neither new money nor a gain: only what it cost is, and the next step spends what it delivered', () => {
    const plan = facts([bridge('p1', '2026-12-07', 100, 99.5), { ...trade('p2', '2026-12-07', 99.5, 0.05), occurrenceId: 'occ-p', at: '2026-12-07T10:05:00Z' }], [occurrence('p', '2026-12-07')]);
    expect(performanceOf(plan, PRICES, NOW)).toMatchObject({ measured: 1, figures: { investedUsd: '100', entries: 1, realizedUsd: '-0.5', soldUsd: '0', holdings: [{ symbol: 'ETH', amount: '0.05' }], value: { usd: '150', unrealizedUsd: '50.5', netUsd: '50', returnPercent: '50' }, costs: { bridgeUsd: '0.5' } } });
  });
  it('a plan that stopped after its bridge keeps the dollars that arrived, and says it was carried out in part', () => {
    expect(performanceOf(facts([bridge('p1', '2026-12-07', 100, 99.5)], [occurrence('p', '2026-12-07', 'PARTIAL')]), PRICES, NOW)).toMatchObject({ counts: { PARTIAL: 1, COMPLETED: 0 },
      figures: { investedUsd: '100', holdings: [{ symbol: 'USDC', amount: '99.5', usd: '99.5' }], value: { usd: '99.5', close: null, netUsd: '-0.5', returnPercent: '-0.5' }, costs: { bridgeUsd: '0.5' } } });
  });
  it('a bridge that delivered more than the next step took leaves the rest, and a step that took more than it delivered puts the difference in', () => {
    const rest = performanceOf(facts([bridge('p1', '2026-12-07', 100, 100), { ...trade('p2', '2026-12-08', 60, 0.03), occurrenceId: 'occ-p' }], [occurrence('p', '2026-12-07')]), PRICES, NOW).figures!;
    expect(rest).toMatchObject({ investedUsd: '100', entries: 1, holdings: [{ symbol: 'USDC', amount: '40' }, { symbol: 'ETH', amount: '0.03' }], value: { usd: '130', netUsd: '30' } });
    expect(performanceOf(facts([bridge('p1', '2026-12-07', 100, 100), { ...trade('p2', '2026-12-08', 150, 0.075), occurrenceId: 'occ-p' }], [occurrence('p', '2026-12-07')]), PRICES, NOW).figures).toMatchObject({ investedUsd: '150', entries: 2 });
  });
  it('two tokens that only share a symbol are not one coin: what came is held, and no cost is made up', () => {
    const foo = (key: string, price: MovedAsset['price']): MovedAsset => ({ key, symbol: 'FOO', decimals: 18, price, dollar: false });
    const odd: Movement = { ...bridge('p1', '2026-12-07', 1, 1), spent: [{ asset: foo('a', { asset: 'ETH' }), units: eth(0.05) }], received: [{ asset: foo('b', null), units: eth(0.04) }] };
    expect(performanceOf(facts([odd], [occurrence('p', '2026-12-07')]), PRICES, NOW).figures).toMatchObject({ investedUsd: '100', holdings: [{ symbol: 'FOO', amount: '0.04', usd: null }], value: null, costs: { bridgeUsd: null } });
  });
  it('a deposit holds what reached the protocol, less FloFi\'s fee, and money that a swap of the same plan brought is not new; side by side it comes after what was measured whole', () => {
    const deposit = (units: string, more: object = {}): Movement => ({ id: 'd', occurrenceId: 'p', at: '2026-12-07T11:00:00Z', kind: 'DEPOSIT', spent: [{ asset: USDC, units }], received: [], networkFees: [], ...more });
    const alone = performanceOf(facts([deposit(usdc(100), { platformFee: { asset: USDC, units: usdc(0.8) } })], [occurrence('p', '2026-12-07')]), PRICES, NOW); expect(alone.figures).toMatchObject({ investedUsd: '100', holdings: [{ amount: '99.2', deposited: true }], value: { usd: '99.2', netUsd: '-0.8' } });
    const after = performanceOf(facts([bridge('p', '2026-12-07', 100, 99.5), deposit(usdc(99.5))], [occurrence('p', '2026-12-07')]), PRICES, NOW); expect(after.figures).toMatchObject({ investedUsd: '100', entries: 1, holdings: [{ amount: '99.5', deposited: true }] });
    const lost = performanceOf(facts([bridge('p', '2026-12-07', 100, 50)], [occurrence('p', '2026-12-07')]), PRICES, NOW), idle = performanceOf(facts([], []), PRICES, NOW); expect(ranked([idle, alone, lost])).toEqual([lost, alone, idle]);
  });
  it('what it bought and then sold is realized at its average cost; what it still holds is not', () => {
    const sold: Movement = { id: 's', occurrenceId: 'occ-s', at: '2026-12-20T10:00:00Z', kind: 'TRADE', spent: [{ asset: ETH, units: eth(0.05) }], received: [{ asset: USDC, units: usdc(130) }], networkFees: [] };
    const { figures } = performanceOf(facts([trade('a', '2026-12-07', 100, 0.05), trade('b', '2026-12-14', 120, 0.05), sold], [occurrence('a', '2026-12-07'), occurrence('b', '2026-12-14'), occurrence('s', '2026-12-20')]), PRICES, NOW);
    // 0.1 ETH cost 220: half of it, 110, became 130.
    expect(figures).toMatchObject({ investedUsd: '220', realizedUsd: '20', soldUsd: '130', value: { usd: '280', unrealizedUsd: '40', netUsd: '60' } });
  });
  it('a sale of what the wallet already had is priced at the close of its day, and what it became is the pot', () => {
    const sold: Movement = { id: 's', occurrenceId: 'occ-s', at: '2026-12-20T10:00:00Z', kind: 'TRADE', spent: [{ asset: ETH, units: eth(0.05) }], received: [{ asset: USDC, units: usdc(99) }], networkFees: [] };
    expect(performanceOf(facts([sold], [occurrence('s', '2026-12-20')]), PRICES, NOW).figures).toMatchObject({ investedUsd: '100', realizedUsd: '-1', soldUsd: '99', value: { usd: '99', netUsd: '-1', returnPercent: '-1' } });
  });
  it('a deposit keeps its principal and claims no interest', () => {
    const deposit: Movement = { id: 'd', occurrenceId: 'occ-d', at: '2026-12-07T10:00:00Z', kind: 'DEPOSIT', spent: [{ asset: USDC, units: usdc(50) }], received: [], networkFees: [] };
    expect(performanceOf(facts([deposit], [occurrence('d', '2026-12-07')]), PRICES, NOW).figures).toMatchObject({ investedUsd: '50', holdings: [{ symbol: 'USDC', amount: '50', usd: '50', deposited: true }], value: { usd: '50', netUsd: '0', returnPercent: '0' } });
  });
});

describe('what cannot be said is not', () => {
  it('a strategy that carried nothing out has no figures, whatever is scheduled, cancelled or waiting', () => {
    for (const occurrences of [[], [occurrence('a', '2026-12-07', 'PENDING'), occurrence('b', '2026-12-14', 'CANCELLED'), occurrence('c', '2026-12-21', 'MISSED')]])
      expect(performanceOf(facts([], occurrences), PRICES, NOW)).toMatchObject({ status: 'NONE', figures: null, benchmark: null, simulation: null, measured: 0 });
  });
  it('executions that cannot be measured are counted with their reason, never as zero', () => {
    const none = performanceOf(facts([], [occurrence('a', '2026-12-07', 'COMPLETED', { notMeasured: 'OPERATION' })]), PRICES, NOW); expect(none).toMatchObject({ status: 'NOT_MEASURED', figures: null, notMeasured: { OPERATION: 1 } });
    const some = performanceOf(facts([trade('a', '2026-12-07', 100, 0.05)], [occurrence('a', '2026-12-07'), occurrence('b', '2026-12-14', 'COMPLETED', { notMeasured: 'RECORD' })]), PRICES, NOW); expect(some).toMatchObject({ status: 'MEASURED', measured: 1, notMeasured: { RECORD: 1 } });
  });
  it('without a recent close there is what was put in and what is held, and no value, result or comparison', () => {
    for (const prices of [new Map(), new Map([['ETH', closes(2000).slice(0, 20)], ['BTC', closes(50_000)]])] as Closes[]) {
      const result = performanceOf(facts([trade('a', '2026-12-07', 100, 0.05)], [occurrence('a', '2026-12-07')]), prices, NOW);
      expect(result).toMatchObject({ status: 'MEASURED', benchmark: null, simulation: null, figures: { investedUsd: '100', holdings: [{ symbol: 'ETH', amount: '0.05', usd: null }], value: null } });
    }
  });
  it('money put in as a coin with no close for its day is not priced from another day', () => {
    const sold: Movement = { id: 's', occurrenceId: 'occ-s', at: '2026-12-20T10:00:00Z', kind: 'TRADE', spent: [{ asset: ETH, units: eth(0.05) }], received: [{ asset: USDC, units: usdc(99) }], networkFees: [] };
    expect(performanceOf(facts([sold], [occurrence('s', '2026-12-20')]), new Map([...PRICES, ['ETH', closes(2000, { '2026-12-20': null })]]), NOW)).toMatchObject({ status: 'NO_PRICE', figures: null, missingPrice: { symbol: 'ETH', date: '2026-12-20' } });
  });
  it('a strategy in Bitcoin is not set beside Bitcoin, and one of less than a day has no weighted return', () => {
    const BTC: MovedAsset = { key: 'btc', symbol: 'BTC', decimals: 8, price: { asset: 'BTC' }, dollar: false };
    expect(performanceOf(facts([trade('a', '2026-12-07', 100, 0, { received: [{ asset: BTC, units: '200000' }] })], [occurrence('a', '2026-12-07')]), PRICES, NOW)).toMatchObject({ benchmark: null, figures: { value: { usd: '110', returnPercent: '10' } } });
    expect(performanceOf(facts([trade('a', '2026-12-31', 100, 0.05)], [occurrence('a', '2026-12-31')]), PRICES, NOW).figures!.value).toMatchObject({ returnPercent: '50', weightedPercent: null });
  });
});

it('a figure is written to the cent, and what rounds to nothing has no side', () => { expect(['300', '-1.234', '0.005', '-0.004', '12.999', '-0.995', '400.00'].map(inCents)).toEqual(['300.00', '-1.23', '0.01', '0.00', '13.00', '-1.00', '400.00']); });
it('two strategies are kept apart, asked for together, and put in order by what they gave on the money that was in', () => {
  const eth1 = facts([trade('a', '2026-12-07', 100, 0.05)], [occurrence('a', '2026-12-07')]), sol = facts([trade('b', '2026-12-07', 100, 0, { received: [{ asset: SOL, units: '900000000' }] })], [occurrence('b', '2026-12-07')], { strategyId: 'aut_2', name: 'SOL' }), idle = facts([], [], { strategyId: 'aut_3', name: 'Idle' });
  expect(pricedSubjects([eth1, sol, idle])).toEqual([{ asset: 'ETH' }, { asset: 'BTC' }, { asset: 'SOL' }]); expect(pricedSubjects([idle])).toEqual([]);
  const all = [idle, sol, eth1].map(item => performanceOf(item, PRICES, NOW));
  expect(all.map(item => item.figures?.value?.returnPercent)).toEqual([undefined, '-10', '50']); expect(ranked(all).map(item => item.strategyId)).toEqual(['aut_1', 'aut_2', 'aut_3']);
  // 150 and 90 dollars: 50 up and 10 down. The one that did nothing is not missing from it.
  expect(together(all)).toEqual({ usd: '240', netUsd: '40', count: 2, left: 0 }); expect(together([performanceOf(idle, PRICES, NOW)])).toBeNull();
});
