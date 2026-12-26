// SPDX-License-Identifier: AGPL-3.0-only
/** BUILD-FLOFI-STRATEGY-INTELLIGENCE-002 (P03, P09): an allocation on past prices, and the allocations of a conversation. Invented closes. */
import { describe, expect, it } from 'vitest';
import { targetAllocationOf, type TargetAllocation, type TargetAsset } from '../automations/allocation';
import { dueAt, nextSlotAfter } from '../automations/schedule';
import { FIXTURE_NOW, fixtureCloses } from '../test-utils/backtest-fixture';
import { refusalOf } from './automation-rules';
import { backtestMemoryOf } from './backtest-scenario';
import { closeDate } from './backtest';
import { backtestPortfolio, portfolioCoverage, type PortfolioBacktest, type PortfolioTested } from './portfolio-backtest';
import { allocationOf, allocationSaidOf, allocationView, boughtAt, portfolioMemoryOf, portfolioTestOf, readPortfolioCall, withAllocations, type PortfolioCall, type PortfolioMemory, type PortfolioTest, wroteIn } from './portfolio-target';
import { DAY_MS, type DailyClose } from './price-series';

const HALF: TargetAllocation = [{ coin: 'BTC', bps: 5_000 }, { coin: 'ETH', bps: 5_000 }], MIX: TargetAllocation = [{ coin: 'BTC', bps: 5_000 }, { coin: 'ETH', bps: 3_000 }, { coin: 'SOL', bps: 2_000 }];
const today = Math.floor(FIXTURE_NOW / DAY_MS), series = (price: (day: number) => number, more: Parameters<typeof fixtureCloses>[1] = {}) => fixtureCloses(FIXTURE_NOW, { price, ...more });
const closes = (own: Readonly<Record<string, readonly DailyClose[]>>) => new Map(Object.entries(own));
const test = (more: Partial<PortfolioTest> = {}): PortfolioTest => ({ capital: '1000', start: '2026-09-21', end: '2026-12-20', modes: ['HOLD'], monthDay: 21, time: '09:00', timezone: 'UTC', ...more });
const tested = (result: PortfolioBacktest): PortfolioTested => { if (result.status !== 'TESTED') throw new Error(JSON.stringify(result)); return result; };
const refused = (read: () => unknown) => { try { return read(); } catch (cause) { return refusalOf(cause) ?? cause; } };
const coin = (asset: string): TargetAsset => ({ coin: asset as 'BTC' });

describe('an allocation on past prices', () => {
  it('gives the figures a hand gives: one asset doubles, the other stands still', () => {
    // $500 of each. BTC goes from 100 to 200 on the last day; ETH stays at 100. 500×2 + 500 = 1,500.
    const prices = closes({ BTC: series(day => day === today ? 200 : 100), ETH: series(() => 100) }), result = tested(backtestPortfolio(HALF, test(), 'HOLD', prices, FIXTURE_NOW));
    expect(result).toMatchObject({ capitalUsd: '1000.00', finalUsd: '1500.00', resultUsd: '500.00', resultPercent: '50', drawdown: null, rebalances: [], tradedUsd: '0.00', boughtAtClose: '2026-09-21', valuedAtClose: '2026-12-20', daysWithoutClose: 0, days: 91 });
    expect(result.shares).toEqual([{ asset: 'BTC', percent: '66.67' }, { asset: 'ETH', percent: '33.33' }]); expect(result.drift).toEqual({ final: '16.67', largest: '16.67', at: '2026-12-20' });
  });
  it('puts the value back on the target on the days the monthly automation would run, and says what it traded', () => {
    // BTC doubles before the first rebalance and stands still after it: $1,500 becomes 750 and 750, which moves $250.
    const from = Date.parse('2026-10-01') / DAY_MS, prices = closes({ BTC: series(day => day < from ? 100 : 200), ETH: series(day => day === today ? 200 : 100) });
    const held = tested(backtestPortfolio(HALF, test(), 'HOLD', prices, FIXTURE_NOW)), monthly = tested(backtestPortfolio(HALF, test(), 'MONTHLY', prices, FIXTURE_NOW));
    expect(monthly.rebalances).toEqual(['2026-10-21', '2026-11-21']); expect(monthly).toMatchObject({ tradedUsd: '250.00', finalUsd: '2250.00' }); expect(held.finalUsd).toBe('2000.00');
    expect(monthly.drift).toMatchObject({ largest: '16.67', at: '2026-10-01' }); expect(held.boughtAtClose).toBe(monthly.boughtAtClose); expect(held.valuedAtClose).toBe(monthly.valuedAtClose); expect(held.capitalUsd).toBe(monthly.capitalUsd);
  });
  it('rebalances on the very slots of the worker, a month without the day and a clock change included', () => {
    const zone = 'America/New_York', monthly = test({ start: '2026-09-30', monthDay: 31, timezone: zone }), prices = closes({ BTC: series(day => 100 + day % 9), ETH: series(day => 50 + day % 4) }), result = tested(backtestPortfolio(HALF, monthly, 'MONTHLY', prices, FIXTURE_NOW));
    const schedule = { frequency: 'MONTHLY' as const, weekday: null, time: '09:00', timezone: zone, monthDays: [31] };
    expect(result.rebalances).toEqual(['2026-10-31', '2026-11-30']);
    for (const date of result.rebalances) { const slot = nextSlotAfter(schedule, Date.parse(`${date}T00:00:00Z`)); expect(slot.key.slice(0, 10)).toBe(date); expect(dueAt(schedule, boughtAt(monthly), slot.at)).toMatchObject({ kind: 'DUE', slot: { key: slot.key } }); }
  });
  it('knows nothing of later: no earlier day, purchase or rebalance moves with the prices that came after it', () => {
    const cut = Date.parse('2026-11-25') / DAY_MS, before = series(day => 100 + day % 13), after = before.map(item => item.day > cut ? { ...item, price: item.price * 10 } : item), eth = series(day => 80 + day % 5);
    const upTo = (own: readonly DailyClose[]) => tested(backtestPortfolio(HALF, test({ end: '2026-11-25' }), 'MONTHLY', closes({ BTC: own, ETH: eth }), FIXTURE_NOW));
    expect(upTo(after)).toEqual(upTo(before)); expect(upTo(before).valuedAtClose).toBe('2026-11-25');
    // A purchase at 00:10 UTC cannot know the close of that midnight, which is published 35 minutes after it.
    expect(tested(backtestPortfolio(HALF, test({ time: '00:10' }), 'HOLD', closes({ BTC: before, ETH: eth }), FIXTURE_NOW)).boughtAtClose).toBe('2026-09-20');
  });
  it('measures the largest fall from an earlier high, and the volatility of the daily returns', () => {
    const start = Date.parse('2026-09-21') / DAY_MS, path = (day: number) => day < start + 10 ? 100 : day < start + 20 ? 200 : day < start + 30 ? 150 : day < start + 40 ? 300 : 240, one: TargetAllocation = [{ coin: 'BTC', bps: 10_000 }];
    const result = tested(backtestPortfolio(one, test(), 'HOLD', closes({ BTC: series(path) }), FIXTURE_NOW)); expect(result.drawdown).toEqual({ percent: '25', from: closeDate(start + 10), to: closeDate(start + 20) }); expect(Number(result.volatilityPercent)).toBeGreaterThan(0); expect(result.drift.largest).toBe('0');
    // A price that never moves has no volatility to state, and neither has less than a week.
    expect(tested(backtestPortfolio(one, test(), 'HOLD', closes({ BTC: series(() => 100) }), FIXTURE_NOW))).toMatchObject({ volatilityPercent: '0', drawdown: null }); expect(tested(backtestPortfolio(one, test({ start: '2026-12-17' }), 'HOLD', closes({ BTC: series(path) }), FIXTURE_NOW)).volatilityPercent).toBeNull();
  });
  it('makes no test over a price it does not have: it names it, keeps the period and offers the part every asset has', () => {
    const btc = series(() => 100), eth = series(() => 100, { days: 40 }), gap = backtestPortfolio(HALF, test(), 'HOLD', closes({ BTC: btc, ETH: eth }), FIXTURE_NOW);
    expect(gap).toEqual({ status: 'GAP', mode: 'HOLD', missing: [{ asset: 'ETH', close: '2026-09-21', of: 'START' }], supported: { start: '2026-11-11', end: '2026-12-20' } });
    const hole = backtestPortfolio(HALF, test(), 'MONTHLY', closes({ BTC: btc, ETH: series(() => 100, { without: ['2026-10-21'] }) }), FIXTURE_NOW); expect(hole).toMatchObject({ status: 'GAP', missing: [{ asset: 'ETH', close: '2026-10-21', of: 'REBALANCE' }] });
    // The same hole is only a day less of the curve of a portfolio that is kept.
    expect(tested(backtestPortfolio(HALF, test(), 'HOLD', closes({ BTC: btc, ETH: series(() => 100, { without: ['2026-10-21'] }) }), FIXTURE_NOW))).toMatchObject({ daysWithoutClose: 1, days: 90 });
    expect(backtestPortfolio(HALF, test(), 'HOLD', closes({ BTC: btc }), FIXTURE_NOW)).toMatchObject({ status: 'GAP', supported: null }); expect(portfolioCoverage(HALF, closes({ BTC: btc, ETH: eth }))).toMatchObject({ first: '2026-11-11', last: '2026-12-20', missing: [] });
  });
  it('values an open period at the newest close every asset has, and says which', () => {
    const early = Date.parse('2026-12-20T00:50:00Z'), late = fixtureCloses(early, { price: () => 100 }), result = tested(backtestPortfolio(HALF, test(), 'HOLD', closes({ BTC: late, ETH: late.slice(0, -1) }), early));
    expect(result.valuedAtClose).toBe('2026-12-19'); expect(backtestPortfolio(HALF, test({ end: '2026-12-18' }), 'HOLD', closes({ BTC: late, ETH: late.filter(({ day }) => closeDate(day) !== '2026-12-18' && closeDate(day) !== '2026-12-19') }), early).status).toBe('GAP');
  });
  it('makes and loses no value in a rebalance, whatever the weights, the prices and the decimals', () => {
    const odd: TargetAllocation = [{ coin: 'BTC', bps: 3_333 }, { coin: 'ETH', bps: 3_333 }, { coin: 'USDC', bps: 3_334 }], flat = closes({ BTC: series(() => 98_765.4321), ETH: series(() => 3_123.456789), USDC: series(() => 0.9998) });
    for (const capital of ['0.01', '1000', '1234567.89']) expect(tested(backtestPortfolio(odd, test({ capital }), 'MONTHLY', flat, FIXTURE_NOW))).toMatchObject({ finalUsd: Number(capital).toFixed(2), resultPercent: '0' });
  });
});

describe('the allocations of a conversation', () => {
  const memory = (): PortfolioMemory => withAllocations(null, [MIX]).memory, change = (value: unknown, held: PortfolioMemory | null = memory()) => refused(() => allocationOf(allocationSaidOf(value, 'allocations[0]'), held, asset => coin(asset), { percent: () => true, words: () => false, number: () => true }, 'allocations[0]'));
  it('changes one weight and keeps the others only when that still makes 100%; the difference is asked, never placed', () => {
    expect(change({ from: 1, assets: [{ asset: 'BTC', percent: '40' }] })).toMatchObject({ code: 'ALLOCATION_NOT_100', detail: expect.stringContaining('BTC 40% + ETH 30% + SOL 20% adds up to 90%') });
    expect(change({ from: 1, assets: [{ asset: 'BTC', percent: '40' }, { asset: 'ETH', percent: '40' }] })).toEqual([{ coin: 'BTC', bps: 4_000 }, { coin: 'ETH', bps: 4_000 }, { coin: 'SOL', bps: 2_000 }]);
    expect(change({ from: 1, assets: [{ asset: 'BTC', percent: '40' }], others: 'PROPORTIONAL' })).toEqual([{ coin: 'BTC', bps: 4_000 }, { coin: 'ETH', bps: 3_600 }, { coin: 'SOL', bps: 2_400 }]);
    expect(change({ from: 1, assets: [{ asset: 'SOL', percent: '0' }, { asset: 'USDC', percent: '20%' }] })).toEqual([{ coin: 'BTC', bps: 5_000 }, { coin: 'ETH', bps: 3_000 }, { coin: 'USDC', bps: 2_000 }]); expect(change({ from: 1 })).toEqual(MIX);
  });
  it('splits what is left in proportion to exact hundredths that add up to it', () => {
    const thirds = withAllocations(null, [[{ coin: 'BTC', bps: 3_333 }, { coin: 'ETH', bps: 3_333 }, { coin: 'SOL', bps: 3_334 }]]).memory, next = change({ from: 1, assets: [{ asset: 'USDC', percent: '10' }], others: 'PROPORTIONAL' }, thirds) as TargetAllocation;
    expect(next.reduce((sum, item) => sum + item.bps, 0)).toBe(10_000); expect(next).toHaveLength(4);
  });
  it('refuses what nobody said, an allocation it does not have, a third decimal and the same asset twice', () => {
    expect(change({})).toMatchObject({ code: 'VALUE_MISSING' }); expect(change({ from: 4 })).toMatchObject({ code: 'ALLOCATION_UNKNOWN' }); expect(change({ from: 1 }, null)).toMatchObject({ code: 'ALLOCATION_UNKNOWN' }); expect(change({ assets: [{ asset: 'BTC' }] })).toMatchObject({ code: 'VALUE_MISSING' });
    expect(change({ assets: [{ asset: 'BTC', percent: '33.333' }] })).toMatchObject({ code: 'VALUE_INVALID' }); expect(change({ assets: [{ asset: 'BTC', percent: '60' }, { asset: 'BTC', percent: '40' }] })).toMatchObject({ code: 'ARGUMENTS_INVALID' }); expect(change({ assets: [{ asset: 'BTC', percent: '60' }, { asset: 'ETH', percent: '60' }] })).toMatchObject({ code: 'ALLOCATION_NOT_100', detail: expect.stringContaining('gives up 20%') });
  });
  it('gives each allocation one number, keeps six, and reads back only what it wrote', () => {
    const first = withAllocations(null, [MIX, HALF]); expect(first.kept.map(({ id }) => id)).toEqual([1, 2]); expect(withAllocations(first.memory, [MIX.toReversed()]).kept[0]!.id).toBe(1);
    const many = Array.from({ length: 8 }, (_, i): TargetAllocation => [{ coin: 'BTC', bps: 1_000 + i }, { coin: 'ETH', bps: 9_000 - i }]), full = withAllocations(first.memory, many).memory; expect(full.allocations.map(({ id }) => id)).toEqual([5, 6, 7, 8, 9, 10]);
    const whole = withAllocations(null, [MIX], test({ assumed: ['CAPITAL'] })).memory; expect(portfolioMemoryOf(JSON.parse(JSON.stringify(whole)))).toEqual(whole); expect(backtestMemoryOf({ scenarios: [], portfolio: whole })).toEqual({ scenarios: [], portfolio: whole }); expect(backtestMemoryOf({ scenarios: [] })).toBeNull();
    for (const wrong of [{ ...whole, allocations: [] }, { ...whole, shown: [9] }, { ...whole, allocations: [{ id: 1, target: [{ coin: 'BTC', bps: 9_000 }] }] }, { ...whole, test: { ...whole.test!, start: 'soon' } }, { ...whole, test: { ...whole.test!, capital: '1e9' } }]) { expect(portfolioMemoryOf(wrong)).toBeNull(); expect(backtestMemoryOf({ scenarios: [], portfolio: wrong })).toBeNull(); }
    expect(allocationView(whole.allocations[0]!)).toEqual({ allocation: 1, assets: [{ asset: 'BTC', percent: '50' }, { asset: 'ETH', percent: '30' }, { asset: 'SOL', percent: '20' }] });
  });
  it('takes no percentage the person did not write: in digits, in their own words quoted, or as it was', () => {
    const memory = withAllocations(null, [MIX]).memory, of = (value: unknown, ...texts: string[]) => () => allocationOf(allocationSaidOf(value, 'allocation'), memory, asset => coin(asset), wroteIn(texts), 'allocation'), share = (asset: string, percent: string) => ({ asset, percent }), half = { assets: [share('BTC', '50'), share('ETH', '30'), share('SOL', '20')] };
    expect(of(half, '50% BTC, 30,0 ETH e 20 SOL')()).toEqual(MIX); expect(refused(of(half, 'compare with a balanced one'))).toMatchObject({ code: 'VALUE_MISSING', detail: expect.stringContaining('did not write 50% for BTC') }); expect(refused(of(half, 'half BTC, 30% ETH, 20% SOL'))).toMatchObject({ code: 'VALUE_MISSING' });
    expect(of({ ...half, said: 'HALF  btc' }, 'half BTC, 30% ETH, 20% SOL')()).toEqual(MIX); expect(refused(of({ ...half, said: 'balanced and safe' }, 'half BTC, 30% ETH, 20% SOL'))).toMatchObject({ code: 'VALUE_MISSING' });
    // Words that say another number, or none at all, are no percentage: a quote of the assets alone proves nothing. Neither is one share said for all of them.
    const two = (a: string, b: string, said: string) => ({ assets: [share('BTC', a), share('ETH', b)], said }); expect(refused(of(two('60', '40', 'BTC and ETH'), 'compare my portfolio with BTC and ETH'))).toMatchObject({ code: 'VALUE_MISSING', detail: expect.stringContaining('did not write 60% for BTC') });
    expect(refused(of(two('60', '40', 'fifty percent'), 'fifty percent BTC and the other in ETH'))).toMatchObject({ code: 'VALUE_MISSING' }); expect(of(two('50', '50', 'half and half'), 'BTC and ETH, half and half')()).toHaveLength(2); expect(of({ assets: [share('ETH', '100')], said: 'everything in ETH' }, 'move everything in ETH')()).toHaveLength(1);
    // Of one there is, only what changes has to be theirs.
    expect(of({ from: 1 }, 'the first one')()).toEqual(MIX); expect(of({ from: 1, assets: [share('BTC', '50'), share('ETH', '25.5'), share('SOL', '24,5')].map(item => ({ ...item, percent: item.percent.replace(',', '.') })) }, 'ETH a 25,5 e SOL a 24,5')()).toHaveLength(3); expect(refused(of({ from: 1, assets: [share('ETH', '25'), share('SOL', '25')] }, 'less ETH'))).toMatchObject({ code: 'VALUE_MISSING' });
  });
  it('counts a coin and one of its own forms as one asset, and asks which', () => {
    const cbBtc = { token: { network: 'base' as const, mint: '0xcbb7c0000ab88b473b1f5afd9ef808440eed33bf', decimals: 8, symbol: 'cbBTC' } }, weth = { token: { network: 'base' as const, mint: '0x4200000000000000000000000000000000000006', decimals: 18, symbol: 'WETH' } };
    const of = (...assets: readonly string[]) => () => allocationOf(allocationSaidOf({ assets: assets.map(asset => ({ asset, percent: '50' })) }, 'allocation'), null, asset => asset === 'cbBTC' ? cbBtc : asset === 'WETH' ? weth : coin(asset), wroteIn(['50 50']), 'allocation');
    expect(refused(of('BTC', 'cbBTC'))).toMatchObject({ code: 'ARGUMENTS_INVALID', detail: expect.stringContaining('cbBTC is counted as BTC already') }); expect(refused(of('ETH', 'WETH'))).toMatchObject({ code: 'ARGUMENTS_INVALID' }); expect(of('ETH', 'cbBTC')()).toHaveLength(2);
    expect(targetAllocationOf([{ coin: 'BTC', bps: 5_000 }, { ...cbBtc, bps: 5_000 }])).toBeNull();
  });
  it('keeps the period, the capital and the clock of the last test, and says which of them nobody named', () => {
    const call = (value: Record<string, unknown>): PortfolioCall => { const read = readPortfolioCall(value); if (!read.ok) throw new Error(read.detail); return read.call; }, at = { timezone: 'America/Sao_Paulo', now: FIXTURE_NOW };
    const first = portfolioTestOf(call({ days: 90 }), undefined, at); expect(first).toEqual({ capital: '1000', start: '2026-09-21', end: '2026-12-20', modes: ['HOLD'], monthDay: 21, time: '09:00', timezone: 'America/Sao_Paulo', assumed: ['CAPITAL', 'MONTH_DAY', 'TIME', 'TIMEZONE'] });
    expect(portfolioTestOf(call({ rebalance: ['MONTHLY', 'HOLD'] }), first, at)).toEqual({ ...first, modes: ['HOLD', 'MONTHLY'] }); expect(portfolioTestOf(call({ days: 30, capital: '5000' }), first, at)).toEqual({ ...first, capital: '5000', start: '2026-11-20', monthDay: 20, assumed: ['MONTH_DAY', 'TIME', 'TIMEZONE'] });
    expect(refused(() => portfolioTestOf(call({}), undefined, at))).toMatchObject({ code: 'VALUE_MISSING', field: 'arguments.days' }); expect(refused(() => portfolioTestOf(call({ start: '2026-10-01', end: '2027-01-01' }), undefined, at))).toMatchObject({ field: 'arguments.end' });
    // A day has one price: a purchase and its value need more than that, and nothing offers the same period back.
    expect(refused(() => portfolioTestOf(call({ start: '2026-12-15', end: '2026-12-20' }), undefined, at))).toMatchObject({ code: 'VALUE_INVALID', field: 'arguments.start', detail: 'a period of at least 7 days' });
    for (const wrong of [{ days: 90, start: '2026-10-01' }, { rebalance: ['WEEKLY'] }, { capital: '0' }, { days: 3 }, { allocations: [{ assets: 'BTC' }] }, { leverage: 2 }]) expect(readPortfolioCall(wrong).ok).toBe(false);
  });
});
