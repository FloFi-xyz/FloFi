// SPDX-License-Identifier: AGPL-3.0-only
/** BUILD-FLOFI-STRATEGY-INTELLIGENCE-001: the simulation on invented closes. Every expected figure is worked out here in another way than the code does, or by hand. */
import { describe, expect, it } from 'vitest';
import { validateAutomationInput } from '../automations/definition';
import { dueAt, nextSlotAfter, type Schedule } from '../automations/schedule';
import { decimalFromNumber } from '../automations/decimal';
import { fixtureCloses } from '../test-utils/backtest-fixture';
import { backtest, boughtAtOnce, closeKnownAt, coverageOf, feeEstimateUsd, occurrencesOf, withSameTotal, type Tested } from './backtest';
import type { Scenario } from './backtest-scenario';
import { DAY_MS } from './price-series';

const NOW = Date.parse('2026-12-20T12:00:00Z'), day = (date: string) => Date.parse(date) / DAY_MS;
const of = (more: Partial<Omit<Scenario, 'schedule'>> & { readonly schedule?: Partial<Scenario['schedule']> } = {}): Scenario => ({ asset: { coin: 'ETH' }, network: null, amount: '100', spend: 'USDC', start: '2026-09-21', end: '2026-12-20', ...more,
  schedule: { frequency: 'WEEKLY', weekday: 1, time: '09:00', timezone: 'America/Sao_Paulo', ...more.schedule } as Scenario['schedule'] });
const tested = (scenario: Scenario, closes = fixtureCloses(NOW), now = NOW): Tested => { const result = backtest(scenario, closes, now); expect(result.status).toBe('TESTED'); return result as Tested; };

describe('the calendar', () => {
  /** The instants an automation with this schedule is proposed at, by the worker's own decision, one evaluation at a time. */
  const automated = (schedule: Schedule, from: number, until: number): number[] => {
    const input = { version: 1, kind: 'SCHEDULED_DCA', name: 'x', schedule, action: { kind: 'ROUTE', asset: 'ETH', side: 'BUY', network: 'base', amount: '100', slippageBps: 50 }, expiresAt: null, limits: { maxAmountPerExecution: null, maxAmountPerPeriod: null, maxOccurrencesPerPeriod: null, cooldownMinutes: 0, maxSlippageBps: null } };
    const saved = validateAutomationInput(input, from); if (!saved.ok) throw new Error(saved.code);
    const stored = saved.value.definition.schedule!, proposed: number[] = [];
    for (let since = from, wake = nextSlotAfter(stored, from).at; wake <= until;) { const decision = dueAt(stored, since, wake); if (decision.kind === 'DUE') proposed.push(decision.slot.at); since = wake; wake = decision.next.at; }
    return proposed;
  };
  it.each([
    ['clocks go back (New York, 1 November)', { timezone: 'America/New_York', weekday: 7, time: '01:30' }, '2026-10-01', '2026-11-30', NOW, ['2026-10-25T05:30', '2026-11-01T05:30', '2026-11-08T06:30']],
    ['clocks go back (Lisbon, 25 October), every two weeks', { frequency: 'BIWEEKLY', from: '2026-10-05', timezone: 'Europe/Lisbon', weekday: 1, time: '09:00' }, '2026-10-01', '2026-11-30', NOW, ['2026-10-05T08:00', '2026-10-19T08:00', '2026-11-02T09:00', '2026-11-16T09:00', '2026-11-30T09:00']],
    ['clocks go forward over the very time (Lisbon, 28 March)', { timezone: 'Europe/Lisbon', weekday: 7, time: '01:30' }, '2027-03-15', '2027-04-10', Date.parse('2027-05-01T12:00:00Z'), ['2027-03-21T01:30', '2027-03-28T01:30', '2027-04-04T00:30']],
  ] as const)('is the one the automation runs on when %s', (_, schedule, start, end, now, some) => {
    const scenario = of({ start, end, schedule: schedule as Partial<Scenario['schedule']> }), slots = occurrencesOf(scenario, now).map(slot => slot.at), [first] = slots;
    expect(slots).toEqual(automated(scenario.schedule, first! - DAY_MS, Date.parse(`${end}T23:59:59Z`)));
    const said = slots.map(at => new Date(at).toISOString().slice(0, 16)); for (const at of some) expect(said).toContain(at);
  });
  it('counts a purchase on the date it is of, where the clocks change at midnight', () => {
    // 23:00 becomes 00:00 there on Saturday 27 March 2027, so a purchase at 23:30 of that day is made in the first hour of the next.
    const late = { frequency: 'WEEKLY', weekday: 6, time: '23:30', timezone: 'America/Scoresbysund' } as const, now = Date.parse('2027-04-10T12:00:00Z'), dates = (start: string, end: string) => occurrencesOf(of({ start, end, schedule: late }), now).map(slot => slot.key.slice(0, 10));
    expect(dates('2027-03-20', '2027-03-27')).toEqual(['2027-03-20', '2027-03-27']); expect(dates('2027-03-28', '2027-04-04')).toEqual(['2027-04-03']);
  });
  it('runs on a zone by any of its names, as a browser may give it', () => { for (const [theirs, ours] of [['Asia/Kolkata', 'Asia/Calcutta'], ['Europe/Kyiv', 'Europe/Kiev']] as const) expect(occurrencesOf(of({ schedule: { timezone: theirs } }), NOW).map(({ at }) => at)).toEqual(occurrencesOf(of({ schedule: { timezone: ours } }), NOW).map(({ at }) => at)); });
  it('has the first and the last day whole, on their own clock, and nothing after now', () => {
    const daily = (start: string, end: string, now = NOW) => occurrencesOf(of({ start, end, schedule: { weekday: 1, time: '23:30' } }), now).map(slot => slot.key);
    expect(daily('2026-12-07', '2026-12-14')).toEqual(['2026-12-07T23:30', '2026-12-14T23:30']); // 02:30 UTC of the next day, still the 14th there
    expect(daily('2026-12-08', '2026-12-13')).toEqual([]); expect(backtest(of({ start: '2026-12-08', end: '2026-12-13' }), fixtureCloses(NOW), NOW)).toEqual({ status: 'NO_PURCHASES' });
    expect(occurrencesOf(of({ schedule: { weekday: 7, time: '09:00' } }), NOW).at(-1)!.key).toBe('2026-12-20T09:00'); expect(occurrencesOf(of({ schedule: { weekday: 7, time: '09:01' } }), NOW).at(-1)!.key).toBe('2026-12-13T09:01');
  });
});

describe('the price of a purchase', () => {
  it('is the newest close already published at its time: never one of a day that was not out yet', () => {
    expect(closeKnownAt(Date.parse('2026-12-14T00:34:59Z'))).toBe(day('2026-12-13')); expect(closeKnownAt(Date.parse('2026-12-14T00:35:00Z'))).toBe(day('2026-12-14')); expect(closeKnownAt(Date.parse('2026-12-14T23:59:00Z'))).toBe(day('2026-12-14'));
    const closes = [{ day: day('2026-12-13'), price: 1000 }, { day: day('2026-12-14'), price: 2000 }, { day: day('2026-12-15'), price: 4000 }, { day: day('2026-12-20'), price: 4000 }], at = (time: string) => tested(of({ start: '2026-12-14', end: '2026-12-20', schedule: { time, timezone: 'UTC' } }), closes).purchases[0]!;
    expect(at('00:30')).toMatchObject({ close: '2026-12-13', priceUsd: '1000', quantity: '0.1' }); expect(at('00:35')).toMatchObject({ close: '2026-12-14', priceUsd: '2000', quantity: '0.05' }); expect(at('23:59')).toMatchObject({ close: '2026-12-14', priceUsd: '2000' });
  });
  it('does not move when a later price does: no purchase knows a close that came after it', () => {
    const closes = fixtureCloses(NOW), scenario = of(), before = tested(scenario, closes);
    for (const { at, close, date } of before.purchases) {
      expect(Date.parse(`${close}T00:35:00Z`), date).toBeLessThanOrEqual(at);
      const later = closes.map(item => item.day * DAY_MS + 35 * 60_000 > at ? { ...item, price: item.price * 10 } : item), again = tested(scenario, later);
      expect(again.purchases.filter(item => item.at <= at)).toEqual(before.purchases.filter(item => item.at <= at));
    }
  });
});

describe('the figures', () => {
  it('are the sums of the purchases, exact, with the date and the price the end was valued at', () => {
    const closes = [['2026-11-30', 2000], ['2026-12-07', 2500], ['2026-12-14', 4000], ['2026-12-20', 3000]].map(([date, price]) => ({ day: day(String(date)), price: Number(price) }));
    // 0.05 + 0.04 + 0.025 = 0.115 ETH, worth 345 at 3000.
    expect(tested(of({ start: '2026-11-30' }), closes)).toMatchObject({ count: 3, investedUsd: '300.00', quantity: '0.115', averagePriceUsd: '2608.695652173913043478', valueUsd: '345.00', resultUsd: '45.00', resultPercent: '15', valuation: { close: '2026-12-20', priceUsd: '3000' } });
    expect(tested(of({ start: '2026-11-30', end: '2026-12-14' }), [...closes, { day: day('2026-12-15'), price: 1000 }])).toMatchObject({ count: 3, valueUsd: '115.00', resultUsd: '-185.00', resultPercent: '-61.67', valuation: { close: '2026-12-15' } });
  });
  it('agree with the same sum in floating point, to the cent, over a whole period', () => {
    const closes = fixtureCloses(NOW, { price: item => 2500 + Math.sin(item) * 700 }), price = new Map(closes.map(item => [item.day, item.price])), result = tested(of(), closes), held = result.purchases.reduce((sum, item) => sum + 100 / price.get(day(item.close))!, 0);
    expect(result.count).toBe(13); expect(Number(result.quantity)).toBeCloseTo(held, 12); expect(Number(result.valueUsd)).toBeCloseTo(held * price.get(day('2026-12-20'))!, 1);
    expect(Number(result.valueUsd) - Number(result.investedUsd)).toBeCloseTo(Number(result.resultUsd), 9); expect(tested(of(), closes)).toEqual(result);
  });
  it('keep a price of many zeros, and cut a quantity to what the asset can hold', () => {
    expect([1.2345e-7, 1e21, 0.1, 3456.78, 5e-19, 0, -1, Number.NaN].map(value => decimalFromNumber(value, 18))).toEqual(['0.00000012345', '1000000000000000000000', '0.1', '3456.78', null, null, null, null]);
    const token = { token: { network: 'solana' as const, mint: 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263', decimals: 5, symbol: 'BONK' } }, closes = fixtureCloses(NOW, { price: () => 0.0000123 });
    expect(tested(of({ asset: token }), closes)).toMatchObject({ averagePriceUsd: expect.stringMatching(/^0\.0000123/), purchases: expect.arrayContaining([expect.objectContaining({ quantity: '8130081.30081' })]) });
    expect(tested(of({ asset: { coin: 'BTC' } }), fixtureCloses(NOW, { price: () => 90_000 })).purchases[0]!.quantity).toBe('0.00111111');
  });
  it('of FloFi\'s fee are an estimate of today\'s rate, beside the result and never in it', () => { expect(feeEstimateUsd(tested(of()))).toBe('10.40'); expect(feeEstimateUsd(tested(of({ amount: '185.714285', schedule: { frequency: 'BIWEEKLY', from: '2026-09-21' } })))).toBe('10.40'); });
});

describe('a comparison', () => {
  const total = (scenario: Scenario) => Number(scenario.amount) * occurrencesOf(scenario, NOW).length;
  it('with the same total stays fair when the number of purchases changes: the amount of each follows, and the totals differ by less than a cent', () => {
    const weekly = of(), fortnight = of({ schedule: { frequency: 'BIWEEKLY', from: '2026-09-21' } }), equal = withSameTotal(weekly, fortnight, NOW);
    expect([occurrencesOf(weekly, NOW).length, occurrencesOf(fortnight, NOW).length]).toEqual([13, 7]); expect(equal.amount).toBe('185.714285'); expect(1300 - total(equal)).toBeGreaterThanOrEqual(0); expect(1300 - total(equal)).toBeLessThan(0.00001);
    const [a, b] = [tested(weekly), tested(equal)]; expect(b.investedUsd).toBe(a.investedUsd); expect(equal.schedule).toEqual(fortnight.schedule);
    // Nothing but the days they buy on can tell them apart: at one price they are the same.
    const flat = fixtureCloses(NOW, { price: () => 2000 }); expect(tested(equal, flat)).toMatchObject({ investedUsd: '1300.00', valueUsd: '1300.00', resultUsd: '0.00', resultPercent: '0' });
  });
  it('with the same total comes back to the amount it started from: 100, not 99.999999', () => {
    const weekly = of(), fortnight = of({ schedule: { frequency: 'BIWEEKLY', from: '2026-09-21' } });
    for (const amount of ['100', '50.5', '33.33', '1000000']) { const there = withSameTotal({ ...weekly, amount }, { ...fortnight, amount }, NOW); expect(withSameTotal(there, { ...weekly, amount: there.amount }, NOW).amount, amount).toBe(amount); }
  });
  it('with the same number of purchases changes no amount', () => { expect(withSameTotal(of(), of({ schedule: { weekday: 5 } }), NOW).amount).toBe('100'); });
  it('with everything bought at once uses the first purchase, its price and the whole total', () => {
    const scenario = of(), result = tested(scenario), once = boughtAtOnce(scenario, result, fixtureCloses(NOW));
    expect(once).toMatchObject({ date: '2026-09-21', count: 1, investedUsd: '1300.00', valuation: result.valuation }); expect(Number(once.valueUsd)).toBeCloseTo(1300 / Number(result.purchases[0]!.priceUsd) * Number(result.valuation.priceUsd), 2);
  });
});

describe('missing closes', () => {
  it('are said by the purchase that needs them: the period stays, and the longest part that can be tested is offered', () => {
    const closes = fixtureCloses(NOW, { without: ['2026-11-02', '2026-11-04'] }), result = backtest(of(), closes, NOW);
    expect(result).toEqual({ status: 'GAP', count: 13, missing: [{ date: '2026-11-02', close: '2026-11-02' }], supported: { start: '2026-11-09', end: '2026-12-20', purchases: 6 } });
    expect(coverageOf(closes)).toEqual({ first: '2026-09-20', last: '2026-12-20', missing: ['2026-11-02', '2026-11-04'] });
    if (result.status === 'GAP') expect(tested(of({ ...result.supported! }), closes).count).toBe(6);
    // A day nobody buys on is a hole in the history, and no hole in the result.
    expect(backtest(of(), fixtureCloses(NOW, { without: ['2026-11-04'] }), NOW).status).toBe('TESTED');
  });
  it('before the history begins leave the part after it, never a shorter period in silence', () => {
    const result = backtest(of({ start: '2026-06-22' }), fixtureCloses(NOW), NOW); expect(result).toMatchObject({ status: 'GAP', count: 26, supported: { start: '2026-09-21', end: '2026-12-20', purchases: 13 } }); if (result.status === 'GAP') expect(result.missing).toHaveLength(13);
    expect(backtest(of({ start: '2026-06-01', end: '2026-06-30' }), fixtureCloses(NOW), NOW)).toMatchObject({ status: 'GAP', supported: null });
  });
  it('at the end leave no value for a period that is over; while it is open the newest close there is says its own date', () => {
    const over = of({ end: '2026-12-15' }); expect(backtest(over, fixtureCloses(NOW, { without: ['2026-12-16'] }), NOW)).toMatchObject({ status: 'GAP', missing: [{ date: null, close: '2026-12-16' }], supported: { start: '2026-09-21', end: '2026-12-14', purchases: 13 } });
    expect(tested(of(), fixtureCloses(NOW, { without: ['2026-12-20'] })).valuation.close).toBe('2026-12-19'); expect(backtest(of(), fixtureCloses(NOW, { without: ['2026-12-20', '2026-12-19'] }), NOW)).toMatchObject({ status: 'GAP', missing: [{ date: null, close: '2026-12-20' }] });
  });
});
