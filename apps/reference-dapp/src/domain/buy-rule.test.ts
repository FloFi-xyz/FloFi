// SPDX-License-Identifier: AGPL-3.0-only
/** BUILD-FLOFI-STRATEGY-RISK-INTELLIGENCE-001 (P02, P03): a recurring purchase with a rule, on invented closes. Every expected figure is worked out here by hand or in another way than the code does. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { evaluateExpression, predicatesOf, type Expression, type Reading } from '../automations/expression';
import { OCCURRENCE_TTL } from '../automations/evaluator';
import { validateAutomationInput } from '../automations/definition';
import { stepMet, INITIAL_TRIGGER_STATE, type TriggerState } from '../automations/trigger';
import { fixtureCloses } from '../test-utils/backtest-fixture';
import { readAutomationCall, proposeRules, type RuleContext } from './automation-rules';
import { backtest, boughtAtOnce, closeKnownAt, feeEstimateUsd, occurrencesOf, sharedOut, withCapital, withSameTotal, type Tested } from './backtest';
import { automatable, backtestMemoryOf, isTestedRule, scenariosOf, withScenarioRules, withScenarios, type Scenario } from './backtest-scenario';
import { buyRuleOf, readBuyRule, ruleHolds, storedBuyRule, type BuyRule } from './buy-rule';
import { registerFixtureCatalogs, resetNetworkCatalogs } from './intelligence/intelligence.test-harness';
import { DAY_MS, levelFigure, seriesFigure, type DailyClose } from './price-series';

const NOW = Date.parse('2026-12-20T12:00:00Z'), day = (date: string) => Date.parse(date) / DAY_MS;
/** One price for each run of days, each from its date on. */
const steps = (...runs: readonly (readonly [from: string, price: number])[]): readonly DailyClose[] => fixtureCloses(NOW, { price: at => runs.findLast(([from]) => day(from) <= at)?.[1] ?? runs[0]![1] });
/** A price that rises and falls over some weeks, calm in one fortnight and restless in the next. */
const moody = fixtureCloses(NOW, { price: at => 100 + 22 * Math.sin(at / 5) + (at % 28 < 14 ? at % 2 : (at * 7919) % 17) });
const FELL: BuyRule = { metric: 'PRICE_RETURN', side: 'LTE', value: '-10', days: 7, times: '2', otherwise: 'USUAL' };
const of = (more: Partial<Omit<Scenario, 'schedule'>> & { readonly schedule?: Partial<Scenario['schedule']> } = {}): Scenario => ({ asset: { coin: 'ETH' }, network: null, amount: '100', spend: 'USDC', start: '2026-10-05', end: '2026-11-08', ...more,
  schedule: { frequency: 'WEEKLY', weekday: 1, time: '09:00', timezone: 'UTC', ...more.schedule } as Scenario['schedule'] });
const ruled = (rule: BuyRule, more: Parameters<typeof of>[0] = {}, beside?: Scenario) => withCapital(of({ rule, ...more }), NOW, beside);
const tested = (scenario: Scenario, closes: readonly DailyClose[]): Tested => { const result = backtest(scenario, closes, NOW); expect(result.status).toBe('TESTED'); return result as Tested; };

describe('a figure of a rule', () => {
  it('is worked out at the close of its day and older ones, never at a later one', () => {
    const closes = [100, 90, 120, 60, 75, 80, 90, 81].map((price, at) => ({ day: 1000 + at, price })), at = 1007 * DAY_MS;
    // The highest of the eight is 120, and the average of the last seven is (90+120+60+75+80+90+81)/7.
    expect(levelFigure('FROM_HIGH', 7, at, closes)).toEqual({ ok: true, day: 1007, value: '-32.5' }); expect(Number((levelFigure('FROM_AVERAGE', 7, at, closes) as { value: string }).value)).toBeCloseTo((81 / (596 / 7) - 1) * 100, 3);
    const later = [...closes, { day: 1008, price: 10_000 }];
    for (const metric of ['PRICE', 'PRICE_RETURN', 'FROM_HIGH', 'FROM_AVERAGE', 'VOLATILITY'] as const) for (const side of ['LTE', 'GTE'] as const) { const rule = { metric, side, value: metric === 'PRICE' ? '81' : metric === 'VOLATILITY' ? '50' : '-20', days: metric === 'PRICE' ? null : 7, otherwise: 'SKIP' } as const; expect(ruleHolds(rule, later, 1007), `${metric} ${side}`).toBe(ruleHolds(rule, closes, 1007)); expect(ruleHolds(rule, closes, 1007), metric).not.toBeNull(); }
  });
  it('is unknown when a close it needs is missing: a day left out could be the high', () => {
    const closes = Array.from({ length: 8 }, (_, at) => ({ day: 1000 + at, price: 100 })).filter(({ day: own }) => own !== 1003), at = 1007;
    expect(levelFigure('FROM_HIGH', 7, at * DAY_MS, closes)).toEqual({ ok: false, code: 'HISTORY_GAP' }); expect(ruleHolds({ metric: 'FROM_AVERAGE', side: 'GT', value: '0', days: 7, otherwise: 'SKIP' }, closes, at)).toBeNull();
    // The close of the day itself: an older one is never read in its place.
    expect(ruleHolds({ metric: 'PRICE', side: 'LT', value: '200', days: null, otherwise: 'SKIP' }, closes, 1003)).toBeNull(); expect(ruleHolds({ metric: 'PRICE_RETURN', side: 'LTE', value: '0', days: 7, otherwise: 'SKIP' }, [...closes, { day: 1009, price: 5 }], 1008)).toBeNull();
  });
  it.each([['LT', false], ['LTE', true], ['GT', false], ['GTE', true]] as const)('at its very number holds with %s: %s', (side, holds) => expect(ruleHolds({ metric: 'PRICE', side, value: '100', days: null, otherwise: 'SKIP' }, [{ day: 5, price: 100 }], 5)).toBe(holds));
});

describe('the purchases of a rule', () => {
  // Mondays 5, 12, 19 and 26 October and 2 November. The price falls 20% on 15 October, so only the 19th is 10% or more below the week before.
  const closes = steps(['2026-09-20', 100], ['2026-10-15', 80]), fixed = of(), double = ruled(FELL, {}, fixed);
  it('are the same dates, with more on the one it holds, on the same capital as the purchase that is always the same', () => {
    const plain = tested(fixed, closes), result = tested(double, closes); expect(plain).toMatchObject({ count: 5, capitalUsd: '500.00', investedUsd: '500.00', uninvestedUsd: '0.00' }); expect(double).toMatchObject({ budget: '500', assumed: ['BUDGET'] });
    // 100, 100, 200, 100 and nothing: the fourth date used the last of the capital, and the fifth had none.
    expect(result.purchases.map(({ date, amount }) => [date, amount])).toEqual([['2026-10-05', '100'], ['2026-10-12', '100'], ['2026-10-19', '200'], ['2026-10-26', '100']]); expect(result.rule).toEqual({ dates: 5, held: 1, shortOn: '2026-10-26' });
    // 2 at 100 and 3.75 at 80: 5.75 × 80 = 460 of 500, against 2 + 3.75 = 5.75 of the other: the same asset for the same capital here.
    expect(result).toMatchObject({ quantity: '5.75', valueUsd: '460.00', resultUsd: '-40.00', resultPercent: '-8', uninvestedUsd: '0.00' }); expect(plain.quantity).toBe('5.75');
  });
  it('leave what was not used as dollars in the final value, and the amounts add up', () => {
    const half = ruled({ ...FELL, times: '3' }, { amount: '50' }, fixed), result = tested(half, closes);
    // 50, 50, 150, 50, 50 of 500: 150 waits. 1 at 100 and 250 / 80 = 3.125: 4.125 × 80 = 330, and 150.
    expect(half.budget).toBe('500'); expect(result).toMatchObject({ investedUsd: '350.00', uninvestedUsd: '150.00', valueUsd: '480.00', resultUsd: '-20.00', resultPercent: '-4', rule: { dates: 5, held: 1, shortOn: null } });
    expect(Number(result.investedUsd) + Number(result.uninvestedUsd)).toBe(Number(result.capitalUsd)); expect(feeEstimateUsd(result)).toBe('2.80');
    expect(boughtAtOnce(half, result, closes)).toMatchObject({ date: '2026-10-05', investedUsd: '500.00', valueUsd: '400.00' });
  });
  it('do not change when a later price does', () => {
    const wild = moody;
    for (const rule of [FELL, { ...FELL, metric: 'FROM_HIGH', days: 14 }, { ...FELL, metric: 'FROM_AVERAGE', side: 'GT', value: '0' }, { ...FELL, metric: 'VOLATILITY', side: 'GTE', value: '100' }, { ...FELL, metric: 'PRICE', side: 'LT', value: '100', days: null }] as readonly BuyRule[]) {
      const scenario = ruled(rule, { budget: '100000' }), before = tested(scenario, wild); expect(before.rule!.held, rule.metric).toBeGreaterThan(0); expect(before.rule!.held, rule.metric).toBeLessThan(5);
      for (const { at } of before.purchases) { const again = tested(scenario, wild.map(item => item.day > closeKnownAt(at) ? { ...item, price: item.price * 10 } : item)); expect(again.purchases.filter(item => item.at <= at), rule.metric).toEqual(before.purchases.filter(item => item.at <= at)); }
    }
  });
  it('are a gap where the rule cannot be worked out, said apart from a purchase without a price, with the part that can', () => {
    const early = ruled({ ...FELL, days: 14 }, { start: '2026-09-21', end: '2026-10-18' }), result = backtest(early, closes, NOW);
    // The closes begin on 20 September: fourteen days before a purchase are there from 5 October on.
    expect(result).toEqual({ status: 'GAP', count: 4, missing: [{ date: '2026-09-21', close: '2026-09-21', rule: true }, { date: '2026-09-28', close: '2026-09-28', rule: true }], supported: { start: '2026-10-05', end: '2026-10-18', purchases: 2 } });
    const hole = fixtureCloses(NOW, { price: () => 100, without: ['2026-10-12'] }); expect(backtest(ruled({ ...FELL, metric: 'FROM_HIGH' }), hole, NOW)).toMatchObject({ status: 'GAP', missing: [{ date: '2026-10-12', close: '2026-10-12' }, { date: '2026-10-19', rule: true }] });
  });
  it('that never held are no test of a purchase', () => expect(backtest(ruled({ ...FELL, value: '-50', otherwise: 'SKIP' }), closes, NOW)).toEqual({ status: 'NO_PURCHASES', rule: { dates: 5, held: 0, shortOn: null } }));
});

describe('the largest fall and the volatility', () => {
  it('are of the whole capital day by day, the money that waits included', () => {
    const closes = fixtureCloses(NOW, { price: at => 100 + (at * 31 % 17) }), result = tested(of(), closes), priceOn = new Map(closes.map(item => [item.day, item.price]));
    const values = Array.from({ length: day(result.valuation.close) - day('2026-10-05') + 1 }, (_, at) => { const on = day('2026-10-05') + at, done = result.purchases.filter(item => day(item.close) <= on); return done.reduce((sum, item) => sum + Number(item.quantity), 0) * priceOn.get(on)! + 500 - 100 * done.length; });
    let high = 0, worst = 0; for (const value of values) { high = Math.max(high, value); worst = Math.max(worst, (high - value) / high); }
    const returns = values.slice(1).map((value, at) => Math.log(value / values[at]!)), mean = returns.reduce((a, b) => a + b, 0) / returns.length, deviation = Math.sqrt(returns.reduce((sum, value) => sum + (value - mean) ** 2, 0) / (returns.length - 1));
    expect(Number(result.fall!.percent)).toBeCloseTo(worst * 100, 1); expect(Number(result.volatilityPercent)).toBeCloseTo(deviation * Math.sqrt(365) * 100, 1);
  });
  it('are nothing for a price that never fell, and unknown for a period under a week', () => { expect(tested(of(), steps(['2026-09-20', 100])).fall).toBeNull(); expect(tested(of({ start: '2026-10-05', end: '2026-10-07' }), steps(['2026-09-20', 100])).volatilityPercent).toBeNull(); });
});

describe('the capital', () => {
  const fixed = of(), rule = FELL;
  it('is the same beside another over the same dates, in proportion over another period, and theirs when they said it', () => {
    const fortnight = { frequency: 'BIWEEKLY', from: '2026-10-05' } as const, longer = { start: '2026-10-05', end: '2026-12-13' };
    expect(ruled(rule, { schedule: fortnight }, fixed).budget).toBe('500'); expect(ruled(rule, longer, fixed).budget).toBe('1000'); expect(ruled(rule).budget).toBe('500'); expect(withCapital(of({ rule, budget: '777', ...longer }), NOW, fixed)).toMatchObject({ budget: '777' });
    // Back to a purchase that is always the same: the whole capital over its dates, and no capital of its own.
    const half = ruled(rule, { amount: '50' }, fixed), { rule: _rule, budget: _budget, ...plain } = half; void _rule; void _budget; const back = withCapital(withSameTotal(half, plain, NOW), NOW, half); expect(back).toMatchObject({ amount: '100' }); expect(back).not.toHaveProperty('budget'); expect(back).not.toHaveProperty('assumed');
    expect(sharedOut(of({ amount: '1' }), '1300', NOW).amount).toBe('260');
  });
});

describe('reading a rule', () => {
  const read = (value: unknown) => { try { return readBuyRule(value, 'rule', '1000000000'); } catch (cause) { return (cause as { code: string; field: string }).code + ' ' + (cause as { field: string }).field; } };
  const whole = (value: unknown, base?: BuyRule) => { try { return buyRuleOf(readBuyRule(value, 'rule', '1000000000'), base, 'rule'); } catch (cause) { return `${(cause as { code: string }).code} ${(cause as { field: string }).field}`; } };
  it('asks for what nobody said and refuses what is always true', () => {
    expect(whole({ side: 'LTE', value: '-10' })).toBe('VALUE_MISSING rule.metric'); expect(whole({ metric: 'PRICE_RETURN', side: 'LTE', value: '-10', times: '2', otherwise: 'USUAL' })).toBe('VALUE_MISSING rule.days'); expect(whole({ metric: 'PRICE_RETURN', side: 'LTE', value: '-10', days: 7, times: '2' })).toBe('VALUE_MISSING rule.otherwise');
    expect(whole({ metric: 'PRICE_RETURN', side: 'LTE', value: '-10', days: 7, otherwise: 'USUAL' })).toBe('VALUE_MISSING rule.amount'); expect(whole({ metric: 'PRICE_RETURN', side: 'LTE', value: '10', days: 7, times: '2', otherwise: 'USUAL' })).toBe('VALUE_INVALID rule.value'); expect(whole({ metric: 'FROM_HIGH', side: 'LTE', value: '10', days: 30, otherwise: 'SKIP' })).toBe('VALUE_INVALID rule.value');
    expect(whole({ metric: 'PRICE', side: 'LT', value: '3000', days: 7, otherwise: 'SKIP' })).toBe('ARGUMENTS_INVALID rule.days'); for (const bad of [{ amount: '5', times: '2' }, { days: 5 }, { days: 91 }, { times: '101' }, { colour: 'red' }]) expect(read(bad), JSON.stringify(bad)).toMatch(/^(?:ARGUMENTS|VALUE)_INVALID/);
  });
  it('changes one part and keeps the rest, but nothing of another figure', () => {
    expect(whole({ value: '-15' }, FELL)).toEqual({ ...FELL, value: '-15' }); expect(whole({ amount: '300' }, FELL)).toEqual({ metric: 'PRICE_RETURN', side: 'LTE', value: '-10', days: 7, amount: '300', otherwise: 'USUAL' }); expect(whole('NONE', FELL)).toBeUndefined(); expect(whole(undefined, FELL)).toBe(FELL);
    expect(whole({ metric: 'FROM_HIGH' }, FELL)).toBe('VALUE_MISSING rule.side');
  });
  it('is read whole again from a stored conversation, or the conversation has no scenario', () => {
    const { memory } = withScenarios(null, [{ ...of(), tested: true }, { ...ruled(FELL), tested: true, short: true }, of({ amount: '70' })]), [own] = memory.ruled!; expect(backtestMemoryOf(JSON.parse(JSON.stringify(memory)))).toEqual(memory); expect(scenariosOf(memory).map(({ id, tested: has, short }) => [id, has, short])).toEqual([['A', true, undefined], ['B', true, true], ['C', undefined, undefined]]);
    // A reader from before rules sees the two that are always the same, and never the other as one of them.
    expect(memory.scenarios.map(({ id }) => id)).toEqual(['A', 'C']); expect(backtestMemoryOf({ scenarios: [own] })).toBeNull(); expect(backtestMemoryOf({ scenarios: [], ruled: [memory.scenarios[0]] })).toBeNull(); expect(backtestMemoryOf({ ...memory, ruled: 'x' })).toBeNull();
    for (const bad of [{ ...FELL, days: 3 }, { ...FELL, value: '10' }, { ...FELL, times: undefined }, { ...FELL, metric: 'BETA' }, 'x']) { expect(storedBuyRule(bad, '100')).toBeNull(); expect(backtestMemoryOf({ scenarios: [memory.scenarios[0]], ruled: [{ ...own, rule: bad }] })).toBeNull(); }
    for (const budget of [undefined, '0', '-5', '1e9', 5]) expect(backtestMemoryOf({ scenarios: [], ruled: [{ ...own, budget }] }), String(budget)).toBeNull(); expect(backtestMemoryOf({ scenarios: [{ ...memory.scenarios[0], budget: '500' }] })).toBeNull();
  });
});

describe('the automation of a rule', () => {
  beforeEach(() => registerFixtureCatalogs()); afterEach(() => resetNetworkCatalogs());
  const ONLY: BuyRule = { metric: 'PRICE_RETURN', side: 'LTE', value: '-10', days: 7, otherwise: 'SKIP' };
  const why = (scenario: Parameters<typeof automatable>[0]) => automatable(scenario);
  it('is offered only where one does exactly what was tested', () => {
    expect(why(of())).toBeNull(); expect(why(ruled(ONLY))).toBeNull(); expect(why(ruled({ ...ONLY, metric: 'VOLATILITY', side: 'GTE', value: '60' }))).toBeNull();
    expect(why(ruled({ ...ONLY, metric: 'PRICE', value: '3000', days: null }))).toBe('PRICE'); expect(why(ruled({ ...ONLY, metric: 'FROM_HIGH' }))).toBe('FIGURE'); expect(why(ruled(FELL))).toBe('AMOUNTS'); expect(why(ruled({ ...ONLY, times: '2' }))).toBeNull(); expect(why({ ...ruled({ ...ONLY, times: '2' }), short: true })).toBe('CAPITAL'); expect(why(of({ rule: ONLY, budget: '300' }))).toBe('CAPITAL');
    expect(why(ruled(ONLY, { schedule: { frequency: 'BIWEEKLY', from: '2026-10-05' } }))).toBe('FORTNIGHT'); expect(why(ruled(ONLY, { schedule: { timezone: 'Etc/UTC' } }))).toBe('CLOCK');
    // The six hours of a proposal have to end before the next close: 21:20 in São Paulo is 00:20 UTC. On the other side of the world 9 in the morning is midnight there. Where the clocks go back, an hour of the night comes twice.
    const at = (time: string, timezone: string) => why(ruled(ONLY, { schedule: { time, timezone } }));
    for (const [time, zone, reason] of [['09:00', 'America/Sao_Paulo', null], ['15:20', 'America/Sao_Paulo', null], ['15:21', 'America/Sao_Paulo', 'HOUR'], ['21:30', 'America/Sao_Paulo', 'HOUR'], ['09:00', 'Asia/Tokyo', 'HOUR'], ['11:30', 'Asia/Tokyo', null], ['01:30', 'America/New_York', 'HOUR'], ['02:00', 'America/New_York', 'HOUR'], ['09:00', 'America/New_York', null], ['23:30', 'America/Santiago', 'HOUR']] as const) expect(at(time, zone), `${time} ${zone}`).toBe(reason);
  });
  const context = (memory: ReturnType<typeof withScenarios>['memory']): RuleContext => ({ language: 'EN', now: NOW, timezone: 'America/Sao_Paulo', said: ['buy 100 USDC of ETH every Monday at 9 only when it fell 10% in 7 days, on Base'], positions: null, holdings: null, markets: null, tested: (rule: Parameters<typeof isTestedRule>[0]) => isTestedRule(rule, memory, 'America/Sao_Paulo') ? 'SEEN' : null }) as unknown as RuleContext;
  const proposed = (scenario: Scenario) => {
    const { memory, kept } = withScenarios(null, [{ ...scenario, tested: true }]), args = withScenarioRules({ rules: [{ scenario: kept[0]!.id, trade: { network: 'base' } }] }, memory, 'America/Sao_Paulo'); if (!args.ok) throw new Error(`${args.code} ${args.detail}`);
    const read = readAutomationCall({ op: 'PROPOSE', ...args.args as object }, NOW); if (!read.ok || read.call.op !== 'PROPOSE') throw new Error(JSON.stringify(read));
    return { rule: read.call.rules[0]!, memory, out: proposeRules(read.call, context(memory)) };
  };
  it('is proposed as its weekday, its hour and its comparison, and is the scenario in every part', () => {
    const { rule, memory, out } = proposed(ruled(ONLY, { schedule: { timezone: 'America/Sao_Paulo' } })); expect(rule).toMatchObject({ kind: 'CONDITION', scenario: 'A', schedule: null, trade: { side: 'BUY', asset: 'ETH', amount: '100', spend: 'USDC', network: 'base' } }); expect(isTestedRule(rule, memory, 'America/Sao_Paulo')).toBe(true);
    if (out.kind !== 'PROPOSALS') throw new Error(JSON.stringify(out)); const [item] = out.items; expect(item!.notes.join(' ')).toContain('From scenario A of the backtest'); expect(validateAutomationInput(item!.input, NOW)).toMatchObject({ ok: true, value: { kind: 'PRICE_TRIGGER', timezone: 'America/Sao_Paulo' } });
    const node = rule.condition!.nodes[2]!; for (const other of [{ ...rule, condition: { ...rule.condition!, nodes: [...rule.condition!.nodes.slice(0, 2), { ...node, value: '-9' }] } }, { ...rule, checkEveryMinutes: '60' }, { ...rule, condition: null }, { ...rule, trade: { ...rule.trade!, amount: '200' } }, { ...rule, kind: 'RECURRING_TRADE' }, { ...rule, timezone: 'UTC' }]) expect(isTestedRule(other as typeof rule, memory, 'America/Sao_Paulo')).toBe(false);
  });
  it.each(['America/Sao_Paulo', 'America/New_York', 'Europe/Lisbon'])('buys on the dates the backtest did, as the worker would decide it, on the clock of %s', zone => {
    const closes = moody, scenario = ruled(ONLY, { start: '2026-10-01', end: '2026-12-13', schedule: { timezone: zone } }), result = tested(scenario, closes), { out } = proposed(scenario);
    if (out.kind !== 'PROPOSALS') throw new Error('no proposal'); const expression = (out.items[0]!.input as { expression: Expression }).expression, predicates = predicatesOf(expression.root), bought: string[] = [], opened: number[] = [], step = expression.checkEveryMinutes * 60_000;
    expect(result.rule!.held).toBeGreaterThan(1); expect(result.rule!.held).toBeLessThan(result.rule!.dates);
    let state: TriggerState = INITIAL_TRIGGER_STATE;
    for (let at = Date.parse('2026-10-01T00:00:00Z'); at <= Date.parse('2026-12-14T00:00:00Z'); at += step) {
      // What a reader has then: nothing of a day before it is published.
      const known = closes.filter(item => item.day <= closeKnownAt(at)), readings = new Map(predicates.map(p => { if (p.metric !== 'PRICE_RETURN') throw new Error(p.metric); const figure = seriesFigure(p.metric, p.days, at, known); return [p.id, (figure.ok ? { ok: true, value: figure.value, observedAt: '', source: 'x', evidence: 'MOCKED' } : { ok: false, code: figure.code }) as Reading] as const; }));
      const { truth } = evaluateExpression(expression, readings, { now: at, timezone: zone, clocks: {}, unproven: [] }), next = stepMet(truth === 'UNKNOWN' ? null : truth === 'TRUE', state, at, 0); state = next.state;
      if (next.outcome === 'TRIGGERED') { bought.push(new Intl.DateTimeFormat('en-CA', { timeZone: zone }).format(at)); opened.push(at); }
      // Opened at any check while its proposal is open, the condition is asked again and still holds.
      if (opened.length && at < opened.at(-1)! + OCCURRENCE_TTL.priceMs) expect(truth, new Date(at).toISOString()).toBe('TRUE');
    }
    expect(bought).toEqual(result.purchases.map(item => item.date)); expect(occurrencesOf(scenario, NOW)).toHaveLength(result.rule!.dates);
  });
  it('of anything else is refused, with why, and never becomes another one', () => {
    const { memory } = withScenarios(null, [{ ...of(), tested: true }, { ...ruled(FELL), tested: true }, ruled(ONLY), of({ amount: '70' })]); expect(withScenarioRules({ rules: [{ scenario: 'B', trade: { network: 'base' } }] }, memory, 'UTC')).toMatchObject({ ok: false, code: 'SCENARIO_NOT_AUTOMATABLE', detail: expect.stringContaining('buys one amount') });
    expect(withScenarioRules({ rules: [{ scenario: 'A', trade: { network: 'base' } }] }, memory, 'UTC')).toMatchObject({ ok: true, args: { rules: [{ kind: 'RECURRING_TRADE' }] } });
    // Without a result there is nothing to come from, for a rule and for a purchase that is always the same.
    for (const scenario of ['C', 'D']) expect(withScenarioRules({ rules: [{ scenario, trade: { network: 'base' } }] }, memory, 'UTC'), scenario).toMatchObject({ ok: false, code: 'SCENARIO_NOT_TESTED' });
    const plain = { kind: 'RECURRING_TRADE', scenario: 'D', timezone: 'UTC', trade: { side: 'BUY', asset: 'ETH', amount: '70', spend: 'USDC', network: 'base' }, schedule: { frequency: 'WEEKLY', weekday: 'MON', time: '09:00' } } as unknown as Parameters<typeof isTestedRule>[0]; expect(isTestedRule(plain, memory, 'UTC')).toBe(false); expect(isTestedRule(plain, withScenarios(memory, [{ ...of({ amount: '70' }), tested: true }]).memory, 'UTC')).toBe(true);
  });
});
