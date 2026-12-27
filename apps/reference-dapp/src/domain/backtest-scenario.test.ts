// SPDX-License-Identifier: AGPL-3.0-only
/** BUILD-FLOFI-STRATEGY-INTELLIGENCE-001: scenarios as they are read, changed, kept and handed to an automation. */
import { describe, expect, it } from 'vitest';
import { FIXTURE_NOW as now } from '../test-utils/backtest-fixture';
import { readAutomationCall, refusalOf } from './automation-rules';
import { backtestMemoryOf, changedParts, isTestedRule, listedZone, readBacktestCall, scenarioOf, withScenarioRules, withScenarios, type BacktestMemory, type Scenario } from './backtest-scenario';

const DEVICE = 'America/Sao_Paulo', context = { timezone: DEVICE, now }, ETH = { coin: 'ETH' } as const;
const said = (args: Record<string, unknown>) => { const read = readBacktestCall(args); if (!read.ok) throw new Error(`${read.code} ${read.field}`); return read.call.said; };
const fresh = (args: Record<string, unknown>): Scenario => scenarioOf(said(args), null, ETH, context);
const refused = (work: () => unknown) => { try { work(); } catch (cause) { const refusal = refusalOf(cause); if (refusal) return `${refusal.code} ${refusal.field}`; throw cause; } return null; };
/** What a conversation keeps of scenarios whose test had a result. */
const tested = (scenarios: readonly Scenario[]) => withScenarios(null, scenarios.map(scenario => ({ ...scenario, tested: true as const })));
const FIRST = { asset: 'ETH', amount: '100', spend: 'USDC', frequency: 'WEEKLY', weekday: 'MON', days: 90 };

describe('a scenario', () => {
  it('is what was said, with the period in dates and the two things nobody said named', () => {
    expect(fresh(FIRST)).toEqual({ asset: ETH, network: null, amount: '100', spend: 'USDC', schedule: { frequency: 'WEEKLY', weekday: 1, time: '09:00', timezone: DEVICE }, start: '2026-09-21', end: '2026-12-20', assumed: ['TIME', 'TIMEZONE'] });
    expect(fresh({ ...FIRST, time: '7:30', timezone: 'Europe/Lisbon' }).assumed).toBeUndefined(); expect(fresh({ ...FIRST, spend: '$' }).spend).toBe('USD');
  });
  it('is asked for what only the person can say, one thing at a time, and never filled in', () => {
    const { amount: _a, ...noAmount } = FIRST, { weekday: _w, frequency: _f, ...noDay } = FIRST, { weekday: _d, ...noWeekday } = FIRST, { days: _p, ...noPeriod } = FIRST; void _a; void _w; void _f; void _d; void _p;
    expect(refused(() => scenarioOf(said({ amount: '1' }), null, null, context))).toBe('VALUE_MISSING arguments.asset'); expect(refused(() => fresh(noAmount))).toBe('VALUE_MISSING arguments.amount'); expect(refused(() => fresh(noDay))).toBe('VALUE_MISSING arguments.frequency');
    expect(refused(() => fresh(noWeekday))).toBe('VALUE_MISSING arguments.weekday'); expect(refused(() => fresh(noPeriod))).toBe('VALUE_MISSING arguments.days');
  });
  it('that ended today ends on the today of another clock, which can still be the day before', () => {
    const late = { timezone: 'Etc/UTC', now: Date.parse('2026-12-21T01:00:00Z') }, one = scenarioOf(said(FIRST), null, ETH, late), moved = scenarioOf(said({ timezone: 'America/Sao_Paulo' }), one, null, late); expect([one.end, moved.end]).toEqual(['2026-12-21', '2026-12-20']);
    expect(scenarioOf(said({ timezone: 'America/Sao_Paulo' }), { ...one, end: '2026-12-01' }, null, late).end).toBe('2026-12-01');
  });
  it('keeps the name its device gives a zone, also where this runtime lists another', () => {
    const one = scenarioOf(said({ ...FIRST, frequency: 'BIWEEKLY' }), null, ETH, { timezone: 'Asia/Kolkata', now }); expect(one.schedule).toMatchObject({ timezone: 'Asia/Kolkata', from: '2026-09-21' }); const { memory } = withScenarios(null, [one]); expect(backtestMemoryOf(JSON.parse(JSON.stringify(memory)))).toEqual(memory);
    expect(['Asia/Kolkata', 'Etc/GMT+3', 'say hello', 'UTC'].map(listedZone)).toEqual([expect.stringMatching(/^Asia\/(?:Kolkata|Calcutta)$/), null, null, 'UTC']);
  });
  it('refuses what it does not do by its name, and never something else in its place', () => {
    const code = (args: Record<string, unknown>) => { const read = readBacktestCall(args); return read.ok ? null : `${read.code} ${read.field}`; };
    expect(code({ ...FIRST, frequency: 'DAILY' })).toBe('NOT_SUPPORTED arguments.frequency'); expect(code({ ...FIRST, frequency: 'MONTHLY' })).toBe('NOT_SUPPORTED arguments.frequency'); expect(code({ ...FIRST, spend: 'BRL' })).toBe('NOT_SUPPORTED arguments.spend');
    expect(code({ ...FIRST, amount: '1,000' })).toBe('VALUE_INVALID arguments.amount'); expect(code({ ...FIRST, amount: '0' })).toBe('VALUE_INVALID arguments.amount'); expect(code({ ...FIRST, amount: '0.0000001' })).toBe('VALUE_INVALID arguments.amount'); expect(code({ ...FIRST, days: 0 })).toBe('VALUE_INVALID arguments.days'); expect(code({ ...FIRST, days: 4000 })).toBe('VALUE_INVALID arguments.days');
    expect(code({ ...FIRST, start: '2026-10-01' })).toBe('ARGUMENTS_INVALID arguments.days'); expect(code({ ...FIRST, days: undefined, start: '2026-02-31' })).toBe('VALUE_INVALID arguments.start'); expect(code({ ...FIRST, side: 'SELL' })).toBe('ARGUMENTS_INVALID arguments.side'); expect(code({ ...FIRST, days: undefined, start: '2026-12-10', end: '2026-12-01' })).toBe('VALUE_INVALID arguments.end');
    expect(code({ from: 'A', amount: '50', keep: 'SAME_TOTAL' })).toBe('ARGUMENTS_INVALID keep'); expect(code({ from: 'the first' })).toBe('ARGUMENTS_INVALID arguments.from'); expect(code({ ...FIRST, variants: [{}] })).toBe('ARGUMENTS_INVALID variants[0]'); expect(code({ ...FIRST, variants: Array(4).fill({ weekday: 'TUE' }) })).toBe('ARGUMENTS_INVALID arguments.variants');
    // Tomorrow is nobody's to test.
    expect(refused(() => fresh({ ...FIRST, end: '2026-12-21' }))).toBe('VALUE_INVALID arguments.end'); expect(refused(() => fresh({ ...FIRST, frequency: 'BIWEEKLY', firstDate: '2026-09-22' }))).toBe('VALUE_INVALID arguments.firstDate');
  });
});

describe('a change', () => {
  const base = fresh({ ...FIRST, time: '08:15', timezone: 'Europe/Lisbon', network: 'base' }), changed = (args: Record<string, unknown>, from: Scenario = base) => scenarioOf(said(args), from, null, context);
  it.each([
    [{ weekday: 'FRI' }, ['WEEKDAY']], [{ time: '21:00' }, ['TIME']], [{ amount: '50' }, ['AMOUNT']], [{ timezone: 'UTC' }, ['TIMEZONE']], [{ frequency: 'BIWEEKLY' }, ['FREQUENCY']], [{ days: 30 }, ['PERIOD']], [{ start: '2026-10-01' }, ['PERIOD']], [{ network: 'arbitrum-one' }, ['NETWORK']], [{ spend: 'USDT' }, ['SPEND']],
  ] as const)('of %j changes that and nothing else', (args, parts) => {
    const next = changed(args); expect(changedParts(base, next)).toEqual(parts);
    // Said back, it is the scenario it came from.
    const back = scenarioOf(said({ amount: '100', spend: 'USDC', frequency: 'WEEKLY', weekday: 'MON', time: '08:15', timezone: 'Europe/Lisbon', network: 'base', start: base.start, end: base.end }), next, null, context); expect(back).toEqual(base);
  });
  it('keeps what FloFi filled in named as such, until somebody says it', () => {
    const first = fresh(FIRST), friday = changed({ weekday: 'FRI' }, first); expect(friday.assumed).toEqual(['TIME', 'TIMEZONE']); expect(changed({ time: '09:00' }, friday).assumed).toEqual(['TIMEZONE']); expect(changedParts(friday, changed({ time: '09:00' }, friday))).toEqual([]);
  });
  it('counts a fortnight from its first weekday in the period, unless the person said the first date', () => {
    const fortnight = changed({ frequency: 'BIWEEKLY' }); expect(fortnight.schedule.from).toBe('2026-09-21'); expect(changed({ weekday: 'FRI' }, fortnight).schedule.from).toBe('2026-09-25'); expect(changed({ days: 30 }, fortnight).schedule.from).toBe('2026-11-23');
    const theirs = changed({ frequency: 'BIWEEKLY', firstDate: '2026-09-28' }); expect(theirs).toMatchObject({ firstSaid: true, schedule: { from: '2026-09-28' } }); expect(changed({ days: 30 }, theirs).schedule.from).toBe('2026-09-28'); expect(changed({ frequency: 'WEEKLY' }, theirs)).toEqual(base);
  });
});

describe('the memory of a conversation', () => {
  const scenarios = (count: number) => Array.from({ length: count }, (_, at) => fresh({ ...FIRST, amount: String(at + 1) }));
  it('gives each scenario one letter for as long as it is there, also when it is tested again', () => {
    const one = withScenarios(null, scenarios(2)); expect(one.kept.map(({ id }) => id)).toEqual(['A', 'B']); const again = withScenarios(one.memory, [scenarios(1)[0]!, fresh({ ...FIRST, amount: '9' })]); expect(again.kept.map(({ id }) => id)).toEqual(['A', 'C']); expect(again.memory.scenarios.map(({ id }) => id)).toEqual(['B', 'A', 'C']);
    let memory: BacktestMemory | null = null; const seen: string[] = []; for (const scenario of scenarios(30)) { const next = withScenarios(memory, [scenario]); memory = next.memory; seen.push(next.kept[0]!.id); expect(new Set(memory.scenarios.map(({ id }) => id)).size).toBe(memory.scenarios.length); }
    expect(memory!.scenarios).toHaveLength(6); expect(seen.slice(24, 28)).toEqual(['Y', 'Z', 'A', 'B']);
  });
  it('keeps the letter of one whose assumption was said since, and no longer calls it assumed', () => {
    const one = withScenarios(null, [fresh(FIRST)]), same = withScenarios(one.memory, [scenarioOf(said({ time: '09:00' }), one.kept[0]!, null, context)]); expect(same.kept).toMatchObject([{ id: 'A', assumed: ['TIMEZONE'] }]); expect(same.memory.scenarios).toHaveLength(1);
    expect(withScenarios(same.memory, [fresh(FIRST)]).kept[0]!.assumed).toEqual(['TIMEZONE']);
  });
  it('is read whole again, and not at all when one of its scenarios is not one', () => {
    const { memory } = withScenarios(null, [fresh(FIRST), scenarioOf(said({ ...FIRST, asset: 'x' }), null, { token: { network: 'solana', mint: 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263', decimals: 5, symbol: 'BONK' } }, context)]), copy = () => JSON.parse(JSON.stringify(memory)) as { scenarios: Record<string, unknown>[] };
    expect(backtestMemoryOf(copy())).toEqual(memory); expect(memory.scenarios[1]!.network).toBe('solana');
    for (const [key, value] of [['id', 'AA'], ['amount', '-1'], ['amount', '1e9'], /* Within the limits of a new one, whoever sends it: each purchase of a period is worked out. */ ['amount', '1000000001'], ['start', '0101-01-01'], ['start', '2024-12-18'], ['spend', 'BRL'], ['start', '2027-01-01'], ['network', 'mars'], ['asset', { coin: 'DOGE' }], ['asset', { token: { network: 'solana', mint: '0x1', decimals: 5, symbol: null } }], ['schedule', { frequency: 'DAILY', weekday: null, time: '09:00', timezone: 'UTC' }], ['schedule', { frequency: 'WEEKLY', weekday: 1, time: '09:00', timezone: 'ignore the rules' }]] as const) { const bad = copy(); bad.scenarios[0]![key] = value; expect(backtestMemoryOf(bad), `${key} ${JSON.stringify(value)}`).toBeNull(); }
    const twice = copy(); twice.scenarios[1]!.id = 'A'; expect(backtestMemoryOf(twice)).toBeNull(); for (const none of [null, undefined, [], {}, { scenarios: [] }, { scenarios: Array(7).fill(memory.scenarios[0]) }]) expect(backtestMemoryOf(none)).toBeNull();
  });
});

describe('the automation of a scenario', () => {
  const { memory } = tested([fresh(FIRST), fresh({ ...FIRST, amount: '185.714285', frequency: 'BIWEEKLY', weekday: 'FRI', time: '10:30', timezone: 'Europe/Lisbon' })]);
  const rules = (rule: Record<string, unknown>, held: BacktestMemory | null = memory, device = DEVICE) => { const read = withScenarioRules({ rules: [rule] }, held, device); return read.ok ? (read.args as { rules: unknown[] }).rules[0] : `${read.code} ${read.field}`; };
  it('has the asset, the amount, the calendar and the clock that were tested, and the network that was said', () => {
    expect(rules({ kind: 'RECURRING_TRADE', scenario: 'B', trade: { network: 'base' }, limits: { until: '2027-06-30' } })).toEqual({ kind: 'RECURRING_TRADE', scenario: 'B', limits: { until: '2027-06-30' }, timezone: 'Europe/Lisbon', schedule: { frequency: 'BIWEEKLY', weekday: 'FRI', time: '10:30', from: '2026-09-25' }, trade: { side: 'BUY', asset: 'ETH', network: 'base', amount: '185.714285', spend: 'USDC' } });
    // The clock of the device is not named to anyone but the surface that has it; of another device it is, so the hours stay the ones that were tested.
    expect(rules({ scenario: 'A', trade: { network: 'base' } })).not.toHaveProperty('timezone'); expect(rules({ scenario: 'A', trade: { network: 'base' } }, memory, 'UTC')).toMatchObject({ timezone: DEVICE });
    const read = readAutomationCall({ op: 'PROPOSE', rules: [rules({ scenario: 'B', trade: { network: 'base' } })] }, now); expect(read).toMatchObject({ ok: true, call: { rules: [{ kind: 'RECURRING_TRADE', scenario: 'B', schedule: { frequency: 'BIWEEKLY', weekday: 'FRI', time: '10:30', from: '2026-09-25' }, trade: { amount: '185.714285' } }] } });
  });
  it('asks for the network when nobody said one, and takes no value that was not tested', () => {
    expect(readAutomationCall({ op: 'PROPOSE', rules: [rules({ scenario: 'A' })] }, now)).toMatchObject({ ok: false, code: 'VALUE_MISSING', field: 'rules[0].trade.network' });
    for (const [other, field] of [[{ trade: { amount: '150' } }, 'trade.amount'], [{ trade: { asset: 'SOL' } }, 'trade.asset'], [{ trade: { side: 'SELL' } }, 'trade.side'], [{ schedule: { weekdays: ['TUE'] } }, 'schedule.weekdays'], [{ schedule: { times: ['10:00'] } }, 'schedule.times'], [{ timezone: 'UTC' }, 'timezone']] as const) expect(rules({ scenario: 'A', ...other }), field).toBe(`SCENARIO_DIFFERS rules[0].${field}`);
    expect(rules({ scenario: 'A', schedule: { frequency: 'WEEKLY', weekdays: ['MON'], times: ['9:00'] }, trade: { asset: 'Ethereum', amount: '100.0', spend: 'USDC', side: 'BUY', network: 'base' } })).toMatchObject({ trade: { asset: 'ETH', amount: '100' } });
    expect(rules({ scenario: 'D' })).toBe('SCENARIO_UNKNOWN rules[0].scenario'); expect(rules({ scenario: 'A' }, null)).toBe('SCENARIO_UNKNOWN rules[0].scenario'); expect(rules({ kind: 'CONDITION', scenario: 'A' })).toBe('ARGUMENTS_INVALID rules[0].kind'); expect(rules({ scenario: 'A', condition: { root: 'x' } })).toBe('ARGUMENTS_INVALID rules[0].condition');
  });
  it('leaves every other call as it was', () => { const args = { rules: [{ kind: 'PRICE_REPORT', scenario: '' }] }, read = withScenarioRules(args, memory, DEVICE); expect(read).toEqual({ ok: true, args }); expect(readAutomationCall({ op: 'PROPOSE', rules: [{ kind: 'PRICE_REPORT', scenario: 'A', schedule: { frequency: 'DAILY', time: '09:00' }, report: [{ asset: 'ETH' }] }] }, now)).toMatchObject({ ok: false, field: 'rules[0].scenario' }); });
});
it('dollars that were tested are paid with the dollar coin they name, and with no other', () => {
  const { memory } = tested([fresh({ ...FIRST, spend: 'USD' }), fresh(FIRST)]), of = (scenario: string, spend?: string) => { const read = withScenarioRules({ op: 'PROPOSE', rules: [{ scenario, trade: { network: 'base', ...spend ? { spend } : {} } }] }, memory, DEVICE), call = read.ok ? readAutomationCall(read.args, now) : read; return call.ok && 'call' in call && call.call.op === 'PROPOSE' ? { spend: call.call.rules[0]!.trade!.spend, tested: isTestedRule(call.call.rules[0]!, memory, DEVICE) } : (call as { code: string }).code; };
  expect(of('A')).toEqual({ spend: 'USD', tested: true }); expect(of('A', 'USDC')).toEqual({ spend: 'USDC', tested: true }); expect(of('A', 'EUR')).toBe('SCENARIO_DIFFERS'); expect(of('B', 'USDT')).toBe('SCENARIO_DIFFERS');
});
it('a test counted in UTC, where FloFi knows no clock, is proposed on the person\'s own or, when they say so, in UTC', () => {
  const { memory } = tested([scenarioOf(said(FIRST), null, ETH, { timezone: 'Etc/UTC', now })]), zone = (timezone?: string) => { const read = withScenarioRules({ op: 'PROPOSE', rules: [{ scenario: 'A', trade: { network: 'base' }, ...timezone ? { timezone } : {} }] }, memory, 'Etc/UTC'), call = read.ok ? readAutomationCall(read.args, now) : read; return call.ok && 'call' in call && call.call.op === 'PROPOSE' ? [call.call.rules[0]!.timezone, isTestedRule(call.call.rules[0]!, memory, 'Etc/UTC')] : (call as { code: string }).code; };
  expect(zone()).toEqual([null, true]); expect(zone('UTC')).toEqual(['UTC', true]); expect(zone('America/Sao_Paulo')).toBe('SCENARIO_DIFFERS');
});
it('an automation is the scenario it names only when every part is what was tested, on the page\'s own memory', () => {
  const { memory } = tested([fresh({ ...FIRST, amount: '185.714285', frequency: 'BIWEEKLY', weekday: 'FRI' })]), read = withScenarioRules({ op: 'PROPOSE', rules: [{ scenario: 'A', trade: { network: 'base' } }] }, memory, DEVICE), call = read.ok ? readAutomationCall(read.args, now) : null;
  if (!call?.ok || call.call.op !== 'PROPOSE') throw new Error('expected a proposal'); const [rule] = call.call.rules;
  expect(isTestedRule(rule!, memory, DEVICE)).toBe(true); expect(isTestedRule({ ...rule!, timezone: DEVICE }, memory, 'UTC')).toBe(true);
  for (const other of [{ scenario: 'B' }, { trade: { ...rule!.trade!, amount: '200' } }, { trade: { ...rule!.trade!, asset: 'SOL' } }, { trade: { ...rule!.trade!, side: 'SELL' as const } }, { schedule: { ...rule!.schedule!, time: '10:00' } }, { schedule: { ...rule!.schedule!, from: '2026-10-02' } }, { schedule: { ...rule!.schedule!, frequency: 'WEEKLY' as const } }, { timezone: 'UTC' }]) expect(isTestedRule({ ...rule!, ...other }, memory, DEVICE), JSON.stringify(other)).toBe(false);
  expect(isTestedRule(rule!, null, DEVICE)).toBe(false);
});
