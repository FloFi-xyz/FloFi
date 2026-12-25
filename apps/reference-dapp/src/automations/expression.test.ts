// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest';
import { canonicalDecimal, compareDecimals, percentOf, subtractDecimals } from './decimal.ts';
import { conditionOfExpression, validateAutomationInput } from './definition.ts';
import { comparesWallet, conditionReport, evaluateExpression, evidenceOf, expressionEvidence, EXPRESSION_LIMITS, expressionText, insideWindow, METRICS, nodesOf, parseExpression, predicatesOf, privateMetric, publicReport, readExpression,
  readingText, subjectText, sustainedClocks, sustainedProgress, sustainedUnproven, sustainGapMs, sustainState, windowsReachable, type ConditionNode, type Predicate, type Reading, type SustainClock, type TimeWindow, type Truth } from './expression.ts';
import { AAVE_USDC, all, any, apy, balance, BASE_USDC, expression, held, idOf, LARGEST, not, price, read, unread, wide, WIF } from './expression.test-harness.ts';
import { conditionMet, stepMet, INITIAL_TRIGGER_STATE, type TriggerState } from './trigger.ts';
import { parseScaled, PRICE_SCALE } from './decimal.ts';
import { nextPriceCheck } from './schedule.ts';

const NOW = Date.parse('2026-10-08T10:00:00.000Z'), MINUTE = 60_000;
/** ETH < 100 is TRUE at 1, FALSE at 200, UNKNOWN unread: one letter names the truth of a leaf. */
const leaf = (id: string) => price(id, 'ETH', 'LT', '100');
const as = (truth: Truth): Reading => truth === 'TRUE' ? read('1') : truth === 'FALSE' ? read('200') : unread();
const TRUTHS: readonly Truth[] = ['TRUE', 'FALSE', 'UNKNOWN'];
const evaluate = (root: ConditionNode, readings: Readonly<Record<string, Reading>>, clocks: Readonly<Record<string, SustainClock>> | null = null, now = NOW, every = 15, unproven = false) =>
  evaluateExpression(expression(root, every), new Map(Object.entries(readings)), { now, timezone: 'UTC', clocks, unproven });
const codeOf = (value: unknown) => { const result = readExpression(value); return result.ok ? null : result.code; };

describe('three-valued logic (Kleene)', () => {
  it('AND, OR and NOT follow the full truth tables', () => {
    const AND: Record<string, Truth> = { 'TRUE,TRUE': 'TRUE', 'TRUE,FALSE': 'FALSE', 'TRUE,UNKNOWN': 'UNKNOWN', 'FALSE,TRUE': 'FALSE', 'FALSE,FALSE': 'FALSE', 'FALSE,UNKNOWN': 'FALSE', 'UNKNOWN,TRUE': 'UNKNOWN',
      'UNKNOWN,FALSE': 'FALSE', 'UNKNOWN,UNKNOWN': 'UNKNOWN' };
    const OR: Record<string, Truth> = { 'TRUE,TRUE': 'TRUE', 'TRUE,FALSE': 'TRUE', 'TRUE,UNKNOWN': 'TRUE', 'FALSE,TRUE': 'TRUE', 'FALSE,FALSE': 'FALSE', 'FALSE,UNKNOWN': 'UNKNOWN', 'UNKNOWN,TRUE': 'TRUE',
      'UNKNOWN,FALSE': 'UNKNOWN', 'UNKNOWN,UNKNOWN': 'UNKNOWN' };
    for (const a of TRUTHS) for (const b of TRUTHS) {
      expect(evaluate(all('r', leaf('a'), leaf('b')), { a: as(a), b: as(b) }).truth, `${a} AND ${b}`).toBe(AND[`${a},${b}`]);
      expect(evaluate(any('r', leaf('a'), leaf('b')), { a: as(a), b: as(b) }).truth, `${a} OR ${b}`).toBe(OR[`${a},${b}`]);
    }
    expect(TRUTHS.map(a => evaluate(not('r', leaf('a')), { a: as(a) }).truth)).toEqual(['FALSE', 'TRUE', 'UNKNOWN']);
  });

  it('a nested expression is decided only when no value of an unread part could change it', () => {
    // (a AND NOT b) OR (c AND (a OR d)): every assignment of three values, against every way the unknown ones could turn out.
    const root = any('r', all('x', leaf('a'), not('n', leaf('b'))), all('y', leaf('c'), any('z', leaf('a2'), leaf('d'))));
    const ids = ['a', 'b', 'c', 'd'] as const, truthOf = (v: Record<string, Truth>) => evaluate(root, { a: as(v.a!), a2: as(v.a!), b: as(v.b!), c: as(v.c!), d: as(v.d!) }).truth;
    let decided = 0;
    for (let i = 0; i < 3 ** ids.length; i++) {
      const assigned = Object.fromEntries(ids.map((id, n) => [id, TRUTHS[Math.floor(i / 3 ** n) % 3]!])) as Record<string, Truth>, truth = truthOf(assigned);
      const open = ids.filter(id => assigned[id] === 'UNKNOWN');
      const outcomes = new Set(Array.from({ length: 2 ** open.length }, (_, bits) => truthOf({ ...assigned, ...Object.fromEntries(open.map((id, n) => [id, bits >> n & 1 ? 'TRUE' as const : 'FALSE' as const])) })));
      if (truth === 'UNKNOWN') { expect(open.length).toBeGreaterThan(0); continue; }
      decided++;
      expect([...outcomes], JSON.stringify(assigned)).toEqual([truth]);
    }
    expect(decided).toBeGreaterThan(30);
  });

  it('a missing, failed or unreadable reading is UNKNOWN, never FALSE and never 0', () => {
    const below = leaf('a');
    for (const reading of [undefined, unread(), read('abc'), read(''), read('1e3'), read('NaN'), read(' 1'), read('9'.repeat(80))])
      expect(evaluateExpression(expression(below), new Map(reading ? [['a', reading]] : []), { now: NOW, timezone: 'UTC' }).truth).toBe('UNKNOWN');
    // The root reports each node, the unread one included.
    expect(evaluate(all('r', leaf('a'), leaf('b')), { a: read('200') }).nodes).toEqual({ r: 'FALSE', a: 'FALSE', b: 'UNKNOWN' });
  });

  it('compares signed decimals exactly at the threshold', () => {
    const at = (comparison: Predicate['comparison'], threshold: string, value: string) => evaluate(apy('a', comparison, threshold), { a: read(value) }).truth;
    expect((['LT', 'LTE', 'GT', 'GTE'] as const).map(c => at(c, '4.5', '4.50'))).toEqual(['FALSE', 'TRUE', 'FALSE', 'TRUE']);
    expect((['LT', 'LTE', 'GT', 'GTE'] as const).map(c => at(c, '-0.5', '-0.500000000000000001'))).toEqual(['TRUE', 'TRUE', 'FALSE', 'FALSE']);
    expect(at('GT', '-1', '-0.99')).toBe('TRUE');
    expect(at('LT', '0', '-0')).toBe('FALSE');
    expect([canonicalDecimal('-0.00'), canonicalDecimal('007'), canonicalDecimal('-3.1400'), subtractDecimals('0.3', '0.1'), compareDecimals('10', '9.999999999999999999999')]).toEqual(['0', null, '-3.14', '0.2', 1]);
  });

  it('a figure without an upper limit is above every threshold, and its placeholder is never kept', () => {
    const health = (comparison: Predicate['comparison'], value: string): Predicate => ({ op: 'IS', id: 'a', metric: 'HEALTH_FACTOR', subject: { protocol: 'Aave V3', network: 'base', positionId: null }, comparison, value });
    const debtFree: Reading = { ...read('1000000'), unbounded: 'POSITION_NO_DEBT' } as Reading, at = (p: Predicate) => evaluate(p, { a: debtFree }).truth;
    expect((['LT', 'LTE', 'GT', 'GTE'] as const).map(c => at(health(c, '1000')))).toEqual(['FALSE', 'FALSE', 'TRUE', 'TRUE']);
    const e = expression(health('LT', '1.2')), readings = new Map([['a', debtFree]]);
    expect(expressionEvidence(e, evaluateExpression(e, readings, { now: NOW, timezone: 'UTC' }), readings, new Date(NOW)).leaves).toEqual([
      { id: 'a', metric: 'HEALTH_FACTOR', truth: 'FALSE', value: null, code: 'POSITION_NO_DEBT', observedAt: '2026-10-08T10:00:00.000Z', source: 'FIXTURE' }]);
  });
  it('a percentage that does not end never reads as the round number beside it', () => {
    // 2850.000001 is 4.99999996…% below 3000: "at least 5% below" must not hold, and it holds exactly at 2850.
    const fallen = (now: string) => percentOf(subtractDecimals(now, '3000')!, '3000')!;
    expect([compareDecimals(fallen('2850'), '-5'), compareDecimals(fallen('2850.000001'), '-5'), compareDecimals(fallen('2849.999999'), '-5')]).toEqual([0, 1, -1]);
    expect(percentOf('1', '3')).toBe('33.333333331');
    expect(percentOf('-1', '3')).toBe('-33.333333339');
    expect([percentOf('1', '0'), percentOf('1', '-2'), percentOf('x', '1')]).toEqual([null, null, null]);
  });
});

describe('sustained conditions', () => {
  const root = held('s', 30, leaf('a'));
  /** Checks in order: [minutes after the start, the leaf's truth] → the root's truth each time. */
  const run = (checks: readonly (readonly [number, Truth])[], node: ConditionNode = root) => {
    let clocks: Readonly<Record<string, SustainClock>> | null = null;
    return checks.map(([at, truth]) => { const result = evaluate(node, { a: as(truth) }, clocks, NOW + at * MINUTE); clocks = result.clocks; return result.truth; });
  };
  it('is TRUE once the condition held at every check for the whole time, and FALSE clears it', () => {
    expect(run([[0, 'TRUE'], [15, 'TRUE'], [30, 'TRUE'], [45, 'TRUE'], [60, 'FALSE'], [75, 'TRUE'], [90, 'TRUE'], [105, 'TRUE']])).toEqual(['FALSE', 'FALSE', 'TRUE', 'TRUE', 'FALSE', 'FALSE', 'FALSE', 'TRUE']);
    expect(run([[0, 'TRUE'], [15, 'TRUE'], [29.9, 'TRUE']])).toEqual(['FALSE', 'FALSE', 'FALSE']);
  });
  it('an unknown check neither counts nor clears', () => {
    expect(run([[0, 'TRUE'], [15, 'UNKNOWN'], [30, 'TRUE'], [45, 'UNKNOWN'], [60, 'FALSE']])).toEqual(['FALSE', 'UNKNOWN', 'TRUE', 'UNKNOWN', 'FALSE']);
  });
  it('survives one missed check; a longer silence restarts it and nobody knows until the time completes', () => {
    expect(sustainGapMs(15)).toBe(32 * MINUTE);
    expect(run([[0, 'TRUE'], [31.5, 'TRUE']])).toEqual(['FALSE', 'TRUE']);
    expect(run([[0, 'TRUE'], [33, 'TRUE'], [48, 'TRUE'], [63, 'TRUE']])).toEqual(['FALSE', 'UNKNOWN', 'UNKNOWN', 'TRUE']);
    // The same silence through unread checks.
    expect(run([[0, 'TRUE'], [15, 'UNKNOWN'], [30, 'UNKNOWN'], [45, 'TRUE'], [60, 'TRUE'], [75, 'TRUE']])).toEqual(['FALSE', 'UNKNOWN', 'UNKNOWN', 'UNKNOWN', 'UNKNOWN', 'TRUE']);
    // Under NOT, "not sustained" is not claimed either.
    expect(run([[0, 'FALSE'], [15, 'TRUE'], [48, 'TRUE']], not('n', root))).toEqual(['TRUE', 'TRUE', 'UNKNOWN']);
  });
  it('what was true before the first check is not known: enough to wait for it, never enough to deny it', () => {
    const denied = not('n', root), first = (steps: readonly (readonly [number, Truth])[], node: ConditionNode, from: { clocks: Readonly<Record<string, SustainClock>> | null; fresh?: readonly string[] } = { clocks: null }) => {
      let { clocks, fresh } = from; return steps.map(([at, truth]) => { const result = evaluateExpression({ version: 1, checkEveryMinutes: 15, root: node }, new Map([['a', as(truth)]]) as never, { now: NOW + at * MINUTE, timezone: 'UTC', clocks, ...fresh ? { fresh } : {} }); clocks = result.clocks; fresh = result.fresh; return result.truth; }); };
    expect(first([[0, 'TRUE'], [15, 'TRUE'], [30, 'TRUE']], root)).toEqual(['FALSE', 'FALSE', 'TRUE']);
    expect(first([[0, 'TRUE'], [15, 'TRUE'], [30, 'TRUE']], denied)).toEqual(['UNKNOWN', 'UNKNOWN', 'FALSE']);
    // Seen false, it did not hold: that is known, and so is every minute after it.
    expect(first([[0, 'FALSE'], [15, 'TRUE'], [30, 'TRUE'], [45, 'TRUE']], denied)).toEqual(['TRUE', 'TRUE', 'TRUE', 'FALSE']);
    // A first check that could not read it leaves it as unknown as before.
    expect(first([[0, 'UNKNOWN'], [15, 'TRUE'], [30, 'TRUE'], [45, 'TRUE']], denied)).toEqual(['UNKNOWN', 'UNKNOWN', 'UNKNOWN', 'FALSE']);
  });
  it('downtime while the condition stays met does not make a second crossing', () => {
    let state: TriggerState = INITIAL_TRIGGER_STATE, clocks: Readonly<Record<string, SustainClock>> | null = null;
    const outcomes = [0, 15, 30, 45, /* the worker is down for three hours */ 225, 240, 255, 270].map(at => {
      const result = evaluate(root, { a: as('TRUE') }, clocks, NOW + at * MINUTE);
      clocks = result.clocks;
      const step = stepMet(result.truth === 'UNKNOWN' ? null : result.truth === 'TRUE', state, NOW + at * MINUTE, 0);
      state = step.state;
      return step.outcome;
    });
    expect(outcomes).toEqual(['ARMED', 'CONDITION_NOT_MET', 'TRIGGERED', 'CONDITION_STILL_MET', 'OBSERVATION_STALE', 'OBSERVATION_STALE', 'CONDITION_STILL_MET', 'CONDITION_STILL_MET']);
  });
  it('counts inside a branch that does not decide the root now', () => {
    const node = any('r', leaf('b'), held('s', 30, leaf('a'))), first = evaluate(node, { a: as('TRUE'), b: as('TRUE') });
    expect(first.truth).toBe('TRUE');
    expect(evaluate(node, { a: as('TRUE'), b: as('FALSE') }, first.clocks, NOW + 30 * MINUTE).truth).toBe('TRUE');
  });
  /** The same checks as a rule runs them: what one leaves in the row is all the next one has. `renamedAt`: the version changed and the trigger state stayed. */
  const stored = (checks: readonly (readonly [number, Truth])[], node: ConditionNode, renamedAt: number) => {
    let state: TriggerState = INITIAL_TRIGGER_STATE;
    return checks.map(([at, truth], i) => {
      const version = i < renamedAt ? 1 : 2, { clocks, ...prior } = state;
      const result = evaluateExpression(expression(node), new Map([['a', as(truth)], ['b', as('TRUE')]]), { now: NOW + at * MINUTE, timezone: 'UTC', clocks: sustainedClocks(clocks, version), unproven: sustainedUnproven(clocks, version, prior.armed !== null) });
      const step = stepMet(result.truth === 'UNKNOWN' ? null : result.truth === 'TRUE', prior, NOW + at * MINUTE, 0);
      state = JSON.parse(JSON.stringify({ ...step.state, clocks: sustainState(version, result) })) as TriggerState;
      return step.outcome === 'OBSERVATION_STALE' ? 'UNKNOWN' : step.outcome;
    });
  };
  it('a change that is not about the condition makes no crossing, however many checks after it could not read it', () => {
    const before = [[0, 'FALSE'], [15, 'TRUE'], [30, 'TRUE'], [45, 'TRUE']] as const, fired = ['ARMED', 'CONDITION_NOT_MET', 'CONDITION_NOT_MET', 'TRIGGERED'];
    expect(stored([...before, [60, 'TRUE'], [75, 'TRUE'], [90, 'TRUE']], root, 4)).toEqual([...fired, 'UNKNOWN', 'UNKNOWN', 'CONDITION_STILL_MET']);
    expect(stored([...before, [60, 'UNKNOWN'], [75, 'UNKNOWN'], [90, 'TRUE'], [105, 'TRUE'], [120, 'TRUE']], root, 4)).toEqual([...fired, 'UNKNOWN', 'UNKNOWN', 'UNKNOWN', 'UNKNOWN', 'CONDITION_STILL_MET']);
    // Seen false once, the next stretch is a new one.
    expect(stored([...before, [60, 'UNKNOWN'], [75, 'FALSE'], [90, 'TRUE'], [105, 'TRUE'], [120, 'TRUE']], root, 4)).toEqual([...fired, 'UNKNOWN', 'REARMED', 'CONDITION_NOT_MET', 'CONDITION_NOT_MET', 'TRIGGERED']);
  });
  it('keeps the doubt per sustained part, and only of its own version', () => {
    const node = all('r', held('s', 30, leaf('a')), held('t', 30, leaf('b'))), first = evaluate(node, { a: as('UNKNOWN'), b: as('FALSE') }, null, NOW, 15, true), state = sustainState(4, first);
    expect(state).toEqual({ version: 4, nodes: {}, unproven: ['s'] });
    expect([sustainedUnproven(state, 4, true), sustainedUnproven(state, 5, true), sustainedUnproven(state, 5, false), sustainedUnproven({ version: 4, nodes: {}, unproven: 'x' }, 4, true), sustainedUnproven({ version: 4, nodes: {} }, 4, true)])
      .toEqual([['s'], true, false, [], []]);
    expect(evaluateExpression(expression(node), new Map([['a', as('TRUE')], ['b', as('TRUE')]]), { now: NOW + 15 * MINUTE, timezone: 'UTC', clocks: {}, unproven: ['s'] }).nodes).toMatchObject({ s: 'UNKNOWN', t: 'FALSE' });
  });
  it('completes at the check that is due, whatever each check\'s delay in the queue', () => {
    const DAY = 1_440 * MINUTE, midnight = Date.parse('2026-10-08T00:00:00Z');
    const daily = (minutes: number, every: number, ...at: number[]) => { let clocks: Readonly<Record<string, SustainClock>> | null = null;
      return at.map(now => { const result = evaluate(held('s', minutes, leaf('a')), { a: as('TRUE') }, clocks, now, every); clocks = result.clocks; return result.truth; }); };
    expect(daily(1_440, 1_440, midnight + 10_000, midnight + DAY + 40_000)).toEqual(['FALSE', 'TRUE']);
    expect(daily(1_440, 1_440, midnight + 40_000, midnight + DAY + 10_000)).toEqual(['FALSE', 'TRUE']);
    // Only the known delay is forgiven: never a whole check, a time the interval does not divide, or a first check that was off the grid.
    expect(daily(32, 15, midnight, midnight + 15 * MINUTE, midnight + 30 * MINUTE + 90_000, midnight + 45 * MINUTE)).toEqual(['FALSE', 'FALSE', 'FALSE', 'TRUE']);
    expect(daily(30, 15, midnight + 7 * MINUTE, midnight + 15 * MINUTE, midnight + 30 * MINUTE, midnight + 45 * MINUTE)).toEqual(['FALSE', 'FALSE', 'FALSE', 'TRUE']);
  });
  it('clocks of another rule version, or malformed ones, are not used', () => {
    const nodes = { s: { since: NOW, seen: NOW } };
    expect(sustainedClocks({ version: 3, nodes }, 3)).toEqual(nodes);
    for (const [state, version] of [[{ version: 2, nodes }, 3], [undefined, 1], [null, 1], [{ version: 1 }, 1], ['x', 1]] as const) expect(sustainedClocks(state, version)).toBeNull();
    expect(sustainedClocks({ version: 1, nodes: { a: null, b: { since: 'x', seen: 1 }, c: { since: 5, seen: 1 }, d: { since: 1, seen: 5, gap: true } } }, 1)).toEqual({ d: { since: 1, seen: 5, gap: true } });
    // The owner opening a proposal without any clock of this version: held now, but for how long is not known.
    expect([evaluate(root, { a: as('TRUE') }, null, NOW, 15, true).truth, evaluate(root, { a: as('FALSE') }, null, NOW, 15, true).truth]).toEqual(['UNKNOWN', 'FALSE']);
    expect(sustainedProgress(expression(root), nodes)).toEqual([{ id: 's', minutes: 30, since: '2026-10-08T10:00:00.000Z', seen: '2026-10-08T10:00:00.000Z' }]);
  });
});

describe('time windows', () => {
  const window = (weekdays: number[], from: string, to: string): TimeWindow => ({ op: 'DURING', id: 'w', weekdays, from, to });
  const inside = (w: TimeWindow, iso: string, zone = 'Europe/Lisbon') => insideWindow(w, Date.parse(iso), zone);
  it('reads the zone\'s own clock, through a daylight-saving change', () => {
    const office = window([1, 2, 3, 4, 5], '09:00', '17:00');
    // Thursday 8 October 2026: Lisbon is UTC+1. Thursday 5 November: UTC+0.
    expect([inside(office, '2026-10-08T07:59:59Z'), inside(office, '2026-10-08T08:00:00Z'), inside(office, '2026-10-08T15:59:59Z'), inside(office, '2026-10-08T16:00:00Z')]).toEqual([false, true, true, false]);
    expect([inside(office, '2026-11-05T08:30:00Z'), inside(office, '2026-11-05T09:00:00Z')]).toEqual([false, true]);
    expect(inside(office, '2026-10-10T10:00:00Z')).toBe(false);
  });
  it('an overnight window belongs to the day it starts, and 24:00 ends a day', () => {
    const night = window([5], '22:00', '02:00');
    // Friday 9 October 22:30, Saturday 01:30, Saturday 22:30 (Lisbon).
    expect([inside(night, '2026-10-09T21:30:00Z'), inside(night, '2026-10-10T00:30:00Z'), inside(night, '2026-10-10T21:30:00Z'), inside(night, '2026-10-09T00:30:00Z')]).toEqual([true, true, false, false]);
    expect([inside(window([7], '23:00', '24:00'), '2026-10-11T22:59:00Z'), inside(window([7], '23:00', '24:00'), '2026-10-11T23:00:00Z')]).toEqual([true, false]);
  });
  it('is refused on input when no check can fall inside it', () => {
    const at = (node: TimeWindow, every: number, zone = 'UTC') => windowsReachable(expression(all('r', leaf('a'), node), every), zone, NOW), daily = [1, 2, 3, 4, 5, 6, 7];
    // Checks run at the multiples of the interval in UTC: once a day is midnight there, 1 am in Lisbon in October and 8 pm in New York.
    expect([at(window(daily, '09:00', '17:00'), 1_440), at(window(daily, '09:05', '09:55'), 60), at(window(daily, '14:10', '14:55'), 720)]).toEqual([false, false, false]);
    expect([at(window(daily, '00:00', '00:30'), 1_440), at(window(daily, '00:30', '02:00'), 1_440, 'Europe/Lisbon'), at(window(daily, '19:00', '21:00'), 1_440, 'America/New_York'), at(window(daily, '23:30', '24:00'), 1_440)]).toEqual([true, true, true, false]);
    expect([at(window([1, 2, 3, 4, 5], '09:00', '17:00'), 60), at(window([1], '09:00', '10:00'), 60), at(window([5], '22:00', '02:00'), 240), at(window(daily, '08:50', '09:01'), 60)]).toEqual([true, true, true, true]);
    // An interval that does not divide the day moves through it, so it gets there.
    expect(at(window(daily, '09:00', '12:00'), 1_000)).toBe(true);
    for (const [from, to, every] of [['09:05', '09:55', 60], ['09:00', '12:00', 1_000], ['22:00', '02:00', 240], ['14:10', '14:55', 720], ['06:00', '06:10', 45]] as const) {
      let now = NOW, hits = 0;
      while (now < NOW + 28 * 1_440 * MINUTE) { now = nextPriceCheck(now, every); if (insideWindow(window(daily, from, to), now, 'Europe/Lisbon')) hits++; }
      expect(at(window(daily, from, to), every, 'Europe/Lisbon'), `${from}-${to}/${every}`).toBe(hits > 0);
    }
    const sent = (every: number, node: ConditionNode) => { const result = validateAutomationInput(input(expression(node, every)), NOW); return result.ok ? null : result.code; };
    expect(sent(1_440, all('r', leaf('a'), leaf('b'), window(daily, '09:00', '17:00')))).toBe('CONDITION_WINDOW_NEVER_CHECKED');
    expect(sent(60, all('r', leaf('a'), leaf('b'), window(daily, '09:00', '17:00')))).toBeNull();
    // A stored rule is read as it was saved.
    expect(parseExpression(expression(all('r', leaf('a'), window(daily, '09:00', '17:00')), 1_440))).not.toBeNull();
  });
  it('is never UNKNOWN', () => {
    const node = all('r', window([4], '00:00', '24:00'), leaf('a'));
    expect([evaluate(node, {}).nodes.w, evaluate(node, {}).truth]).toEqual(['TRUE', 'UNKNOWN']);
    expect(evaluate(all('r', window([5], '00:00', '24:00'), leaf('a')), {}).truth).toBe('FALSE');
  });
});

/** One valid predicate of every metric. */
const market = { kind: 'MARKET', id: AAVE_USDC } as const, wallet = { wallet: 'OWNER' } as const, usdc = { network: 'base', address: BASE_USDC, symbol: 'USDC', decimals: 6 } as const;
const position = { protocol: 'Aave V3', network: 'base', positionId: null } as const, best = { kind: 'BEST_EXECUTABLE', asset: 'USDC', networks: ['base', 'arbitrum-one'], except: AAVE_USDC } as const;
const EVERY: readonly Predicate[] = [
  price('p', 'ETH', 'LT', '3000'), { op: 'IS', id: 'p', metric: 'PRICE_CHANGE', subject: { asset: 'ETH' }, reference: '3000', comparison: 'LTE', value: '-5' },
  { op: 'IS', id: 'p', metric: 'PRICE_DIFFERENCE', subject: { asset: 'TOKEN', token: WIF }, right: { asset: 'SOL' }, comparison: 'GTE', value: '2' },
  { op: 'IS', id: 'p', metric: 'PRICE_RETURN', subject: { asset: 'ETH' }, days: 30, comparison: 'LTE', value: '-20' }, { op: 'IS', id: 'p', metric: 'VOLATILITY', subject: { asset: 'ETH' }, days: 30, comparison: 'GT', value: '80' },
  { op: 'IS', id: 'p', metric: 'EWMA_VOLATILITY', subject: { asset: 'TOKEN', token: WIF }, days: 7, comparison: 'GT', value: '80' }, { op: 'IS', id: 'p', metric: 'BETA', subject: { asset: 'SOL' }, right: { asset: 'BTC' }, days: 90, comparison: 'GT', value: '-1.5' },
  { op: 'IS', id: 'p', metric: 'PEG_DEVIATION', subject: { asset: 'USDC' }, comparison: 'GT', value: '0.5' }, apy('p', 'LT', '4'),
  { op: 'IS', id: 'p', metric: 'APY_BASE', subject: market, comparison: 'GTE', value: '4' }, { op: 'IS', id: 'p', metric: 'APY_REWARD', subject: market, comparison: 'GT', value: '1' },
  { op: 'IS', id: 'p', metric: 'APY_DIFFERENCE', subject: best, right: market, comparison: 'GTE', value: '1' }, { op: 'IS', id: 'p', metric: 'TVL', subject: market, comparison: 'LT', value: '1000000' },
  { op: 'IS', id: 'p', metric: 'TVL_CHANGE', subject: market, days: 7, comparison: 'LTE', value: '-20' }, balance('p', 'GT', '1000'),
  { op: 'IS', id: 'p', metric: 'BALANCE_USD', subject: usdc, comparison: 'GT', value: '1000' }, { op: 'IS', id: 'p', metric: 'TOTAL_BALANCE', subject: usdc, comparison: 'LT', value: '500.25' },
  { op: 'IS', id: 'p', metric: 'TOTAL_BALANCE_USD', subject: usdc, comparison: 'GT', value: '1000' }, { op: 'IS', id: 'p', metric: 'ASSET_ALLOCATION', subject: usdc, comparison: 'GT', value: '60' },
  { op: 'IS', id: 'p', metric: 'NETWORK_ALLOCATION', subject: { network: 'base' }, comparison: 'GT', value: '60' }, { op: 'IS', id: 'p', metric: 'IDLE_USD', subject: wallet, comparison: 'GT', value: '500' },
  { op: 'IS', id: 'p', metric: 'DEFI_USD', subject: wallet, comparison: 'LT', value: '500' }, { op: 'IS', id: 'p', metric: 'DEBT_USD', subject: wallet, comparison: 'GT', value: '0' },
  { op: 'IS', id: 'p', metric: 'NET_USD', subject: wallet, comparison: 'LT', value: '-10' }, { op: 'IS', id: 'p', metric: 'HEALTH_FACTOR', subject: position, comparison: 'LT', value: '1.5' },
  { op: 'IS', id: 'p', metric: 'LTV', subject: position, comparison: 'GT', value: '70' }, { op: 'IS', id: 'p', metric: 'LIQUIDATION_DISTANCE', subject: position, comparison: 'LT', value: '10' },
  { op: 'IS', id: 'p', metric: 'POSITION_APY', subject: position, comparison: 'LT', value: '2' }, { op: 'IS', id: 'p', metric: 'POSITION_USD', subject: position, comparison: 'GT', value: '100' },
  { op: 'IS', id: 'p', metric: 'COLLECTABLE_FEES_USD', subject: { protocol: 'Uniswap V3', network: 'base', positionId: 'eip155:8453:Uniswap V3:812345' }, comparison: 'GTE', value: '25' },
  { op: 'IS', id: 'p', metric: 'IN_RANGE', subject: { protocol: 'Uniswap V3', network: 'base', positionId: 'eip155:8453:Uniswap V3:812345' }, comparison: 'LT', value: '1' }];

describe('reading an expression', () => {
  it('accepts one canonical form of every metric and reads it back unchanged', () => {
    expect(EVERY.map(p => p.metric)).toEqual([...METRICS]);
    for (const predicate of EVERY) {
      const parsed = parseExpression(expression(predicate));
      expect(readExpression(expression(predicate)), predicate.metric).toMatchObject({ ok: true });
      // jsonb keeps neither key order nor identity: what comes back is read to the same thing.
      expect(parseExpression(JSON.parse(JSON.stringify(parsed)))).toEqual(parsed);
    }
  });
  it('refuses any property, operator, id or shape it does not know, on input and on a stored row alike', () => {
    const ok = expression(all('r', leaf('a'), leaf('b')));
    expect(codeOf(ok)).toBeNull();
    const bad: [unknown, string][] = [
      [null, 'AUTOMATION_CONDITION_INVALID'], [[], 'AUTOMATION_CONDITION_INVALID'], [{}, 'AUTOMATION_CONDITION_INVALID'], [{ ...ok, note: 'x' }, 'AUTOMATION_CONDITION_INVALID'],
      [{ ...ok, version: 2 }, 'CONDITION_VERSION_UNSUPPORTED'], [{ ...ok, checkEveryMinutes: 4 }, 'AUTOMATION_CONDITION_INVALID'], [{ ...ok, checkEveryMinutes: 1441 }, 'AUTOMATION_CONDITION_INVALID'],
      [{ ...ok, checkEveryMinutes: 15.5 }, 'AUTOMATION_CONDITION_INVALID'], [expression({ op: 'XOR', id: 'r', nodes: [leaf('a'), leaf('b')] } as never), 'AUTOMATION_CONDITION_INVALID'],
      [expression(all('r', leaf('a'))), 'AUTOMATION_CONDITION_INVALID'], [expression(all('r')), 'AUTOMATION_CONDITION_INVALID'], [expression(all('r', leaf('a'), leaf('a'))), 'AUTOMATION_CONDITION_INVALID'],
      [expression(all('a', leaf('a'), leaf('b'))), 'AUTOMATION_CONDITION_INVALID'], [expression(leaf('')), 'AUTOMATION_CONDITION_INVALID'], [expression(leaf('__proto__')), 'AUTOMATION_CONDITION_INVALID'],
      [expression(leaf('a'.repeat(17))), 'AUTOMATION_CONDITION_INVALID'], [expression({ ...leaf('a'), note: 1 } as never), 'AUTOMATION_CONDITION_INVALID'],
      [expression({ ...leaf('a'), comparison: 'EQ' } as never), 'AUTOMATION_CONDITION_INVALID'], [expression({ ...leaf('a'), metric: 'SHARPE' } as never), 'CONDITION_METRIC_UNKNOWN'],
      [expression({ ...leaf('a'), metric: 'toString' } as never), 'CONDITION_METRIC_UNKNOWN'], [expression({ ...leaf('a'), value: 3000 } as never), 'CONDITION_THRESHOLD_INVALID'],
      [expression({ ...not('n', leaf('a')), nodes: [] } as never), 'AUTOMATION_CONDITION_INVALID'], [expression({ op: 'NOT', id: 'n' } as never), 'AUTOMATION_CONDITION_INVALID'],
      // A time window alone is a schedule.
      [expression({ op: 'DURING', id: 'w', weekdays: [1], from: '09:00', to: '10:00' }), 'AUTOMATION_CONDITION_INVALID']];
    for (const [value, code] of bad) expect(codeOf(value), JSON.stringify(value)?.slice(0, 160)).toBe(code);
    for (const [value] of bad) expect(parseExpression(value)).toBeNull();
  });
  it('keeps thresholds inside what the metric can reach, and refuses comparisons that are always or never true', () => {
    const accepted: Predicate[] = [balance('a', 'GT', '0'), balance('a', 'LTE', '0'), balance('a', 'LT', '0.000001'), { op: 'IS', id: 'a', metric: 'NET_USD', subject: wallet, comparison: 'LT', value: '0' }, apy('a', 'LT', '-0.25'),
      { op: 'IS', id: 'a', metric: 'ASSET_ALLOCATION', subject: usdc, comparison: 'GTE', value: '100' }, { op: 'IS', id: 'a', metric: 'IN_RANGE', subject: position, comparison: 'GTE', value: '1' }];
    for (const p of accepted) expect(codeOf(expression(p)), JSON.stringify(p)).toBeNull();
    const refused: Predicate[] = [price('a', 'ETH', 'LT', '0'), price('a', 'ETH', 'LT', '-1'), price('a', 'ETH', 'LT', '3000.123456789'), price('a', 'ETH', 'GT', '1000000000001'), price('a', 'ETH', 'LT', '1e3'), price('a', 'ETH', 'LT', ' 3000'),
      balance('a', 'LT', '0'), balance('a', 'GTE', '0'), balance('a', 'GT', '-1'), balance('a', 'GT', '0.0000001'), apy('a', 'LT', '4.12345'), apy('a', 'LT', '-100'),
      { op: 'IS', id: 'a', metric: 'ASSET_ALLOCATION', subject: usdc, comparison: 'GT', value: '100' }, { op: 'IS', id: 'a', metric: 'NETWORK_ALLOCATION', subject: { network: 'base' }, comparison: 'LTE', value: '100' },
      { op: 'IS', id: 'a', metric: 'IN_RANGE', subject: position, comparison: 'GT', value: '1' }, { op: 'IS', id: 'a', metric: 'IN_RANGE', subject: position, comparison: 'LT', value: '0' },
      { op: 'IS', id: 'a', metric: 'PRICE_CHANGE', subject: { asset: 'ETH' }, reference: '3000', comparison: 'LTE', value: '-100' }, { op: 'IS', id: 'a', metric: 'PRICE_CHANGE', subject: { asset: 'ETH' }, reference: '0', comparison: 'LTE', value: '-5' },
      { op: 'IS', id: 'a', metric: 'PEG_DEVIATION', subject: { asset: 'USDC' }, comparison: 'GT', value: '0' }, { op: 'IS', id: 'a', metric: 'HEALTH_FACTOR', subject: position, comparison: 'LT', value: '0' }];
    for (const p of refused) expect(codeOf(expression(p)), JSON.stringify(p)).toBe('CONDITION_THRESHOLD_INVALID');
  });
  it('keeps one canonical reference per asset, market and number', () => {
    const upper = '0x833589FCD6eDb6E08f4c7C32D4f71b54bdA02913';
    const p = (value: unknown) => { const e = parseExpression(expression(value as Predicate)); return e ? predicatesOf(e.root)[0]! : null; };
    expect(p({ ...price('a', 'ETH', 'LT', '3000.500'), subject: { asset: 'TOKEN', token: { network: 'base', mint: upper, decimals: 6, symbol: null } } })).toMatchObject({ value: '3000.5', subject: { token: { mint: BASE_USDC } } });
    expect(p(apy('a', 'LT', '04', `aave-v3:base:${upper}`))).toBeNull();
    expect(p(apy('a', 'LT', '4.0', `aave-v3:base:${upper}`))).toMatchObject({ value: '4', subject: { id: AAVE_USDC } });
    expect(p({ op: 'IS', id: 'a', metric: 'APY', subject: { ...best, networks: ['solana', 'base'] }, comparison: 'GT', value: '1' })).toMatchObject({ subject: { networks: ['base', 'solana'] } });
    expect(p(apy('a', 'LT', '4', 'solana-lending:kamino-main-usdc'))).toMatchObject({ subject: { id: 'solana-lending:kamino-main-usdc' } });
    const refused: [Predicate, string][] = [[apy('a', 'LT', '4', `aave-v3:base:0x${'12'.repeat(20)}`), 'CONDITION_SUBJECT_INVALID'], [apy('a', 'LT', '4', `aave-v3:base-sepolia:${BASE_USDC}`), 'CONDITION_SUBJECT_INVALID'],
      [apy('a', 'LT', '4', 'solana-lending:jupiter-lend-vault-1'), 'CONDITION_SUBJECT_INVALID'], [apy('a', 'LT', '4', 'solana-lending:unknown'), 'CONDITION_SUBJECT_INVALID'], [apy('a', 'LT', '4', 'defillama:nope'), 'CONDITION_SUBJECT_INVALID'],
      [{ op: 'IS', id: 'a', metric: 'APY_DIFFERENCE', subject: market, right: market, comparison: 'GT', value: '1' }, 'CONDITION_SUBJECT_INVALID'],
      [{ op: 'IS', id: 'a', metric: 'PRICE_DIFFERENCE', subject: { asset: 'ETH' }, right: { asset: 'ETH' }, comparison: 'GT', value: '1' }, 'CONDITION_SUBJECT_INVALID'],
      [{ op: 'IS', id: 'a', metric: 'PEG_DEVIATION', subject: { asset: 'ETH' as never }, comparison: 'GT', value: '1' }, 'CONDITION_SUBJECT_INVALID'], [{ ...price('a', 'ETH', 'LT', '1'), subject: { asset: 'DOGE' as never } } as Predicate, 'CONDITION_SUBJECT_INVALID'],
      [{ ...balance('a', 'GT', '1'), subject: { ...usdc, network: 'polygon' } } as Predicate, 'CONDITION_SUBJECT_INVALID'], [{ ...balance('a', 'GT', '1'), subject: { ...usdc, address: '0x1' } } as Predicate, 'AUTOMATION_TOKEN_INVALID'],
      [{ ...balance('a', 'GT', '1'), subject: { ...usdc, symbol: 'US\u202eDC' } } as Predicate, 'CONDITION_SUBJECT_INVALID'],
      [{ ...price('a', 'ETH', 'LT', '1'), subject: { asset: 'TOKEN', token: { ...WIF, mint: '0x' + '0'.repeat(40) } } } as Predicate, 'AUTOMATION_TOKEN_INVALID']];
    for (const [predicate, code] of refused) expect(codeOf(expression(predicate)), JSON.stringify(predicate)).toBe(code);
  });
  it('a native asset is the one its network has, by name and decimals', () => {
    const native = (network: string, symbol: string, decimals: number) => codeOf(expression({ ...balance('a', 'GT', '1'), subject: { network, address: null, symbol, decimals } } as Predicate));
    expect([native('base', 'ETH', 18), native('ethereum', 'ETH', 18), native('arbitrum-one', 'ETH', 18), native('robinhood', 'ETH', 18), native('solana', 'SOL', 9)]).toEqual([null, null, null, null, null]);
    expect([native('base', 'BTC', 8), native('base', 'BTC', 18), native('base', 'ETH', 8), native('base', 'WETH', 18), native('solana', 'USDC', 6), native('solana', 'ETH', 18)]).toEqual(Array(6).fill('CONDITION_SUBJECT_INVALID'));
  });
  it('bounds sustained times, windows, comparisons, nodes and depth', () => {
    expect([held('s', 14, leaf('a')), held('s', 10_081, leaf('a')), held('s', 30.5, leaf('a')), held('s', 60, held('t', 30, leaf('a')))].map(node => codeOf(expression(node)))).toEqual(Array(4).fill('CONDITION_SUSTAINED_INVALID'));
    expect([held('s', 15, leaf('a')), held('s', 10_080, leaf('a'))].map(node => codeOf(expression(node)))).toEqual([null, null]);
    const window = (patch: object) => codeOf(expression(all('r', leaf('a'), { op: 'DURING', id: 'w', weekdays: [1, 2], from: '09:00', to: '17:00', ...patch })));
    expect([window({}), window({ to: '24:00' }), window({ from: '22:00', to: '06:00' })]).toEqual([null, null, null]);
    expect([{ weekdays: [] }, { weekdays: [0] }, { weekdays: [1, 1] }, { weekdays: [8] }, { from: '9:00' }, { from: '24:00' }, { to: '09:00' }, { to: '25:00' }].map(window)).toEqual(Array(8).fill('CONDITION_WINDOW_INVALID'));
    const leaves = (n: number) => Array.from({ length: n }, (_, i) => leaf(`l${i}`));
    expect([codeOf(expression(all('r', ...leaves(EXPRESSION_LIMITS.predicates)))), codeOf(expression(all('r', ...leaves(EXPRESSION_LIMITS.predicates + 1))))]).toEqual([null, 'CONDITION_TOO_COMPLEX']);
    const chain = (n: number): ConditionNode => n === 1 ? leaf('a') : not(`n${n}`, chain(n - 1));
    expect([codeOf(expression(chain(EXPRESSION_LIMITS.depth))), codeOf(expression(chain(EXPRESSION_LIMITS.depth + 1)))]).toEqual([null, 'CONDITION_TOO_COMPLEX']);
    // A document nested thousands deep is refused at the limit, not by the stack.
    let deep: unknown = leaf('a');
    for (let i = 0; i < 20_000; i++) deep = { op: 'NOT', id: `n${i}`, node: deep };
    expect(codeOf(expression(deep as ConditionNode))).toBe('CONDITION_TOO_COMPLEX');
    const windows = (n: number) => Array.from({ length: n }, (_, i): TimeWindow => ({ op: 'DURING', id: `w${i}`, weekdays: [1], from: '09:00', to: '10:00' }));
    expect([codeOf(expression(all('r', leaf('a'), ...windows(EXPRESSION_LIMITS.nodes - 2)))), codeOf(expression(all('r', leaf('a'), ...windows(EXPRESSION_LIMITS.nodes - 1))))]).toEqual([null, 'CONDITION_TOO_COMPLEX']);
  });
});

/** PostgreSQL's own text of a jsonb value (the 0010 CHECKs count its bytes): a space after every ":" and ",", UTF-8, only control characters and quotes escaped. */
const jsonbBytes = (value: unknown): number => {
  const text = (v: unknown): string => Array.isArray(v) ? `[${v.map(text).join(', ')}]` : v && typeof v === 'object'
    ? `{${Object.entries(v).filter(([, x]) => x !== undefined).map(([k, x]) => `${JSON.stringify(k)}: ${text(x)}`).join(', ')}}` : JSON.stringify(v);
  return Buffer.byteLength(text(value), 'utf8');
};
describe('what an expression costs in the 0010 columns', () => {
  it('the largest definition, clocks and evidence fit their CHECKs', () => {
    expect(nodesOf(LARGEST.root)).toHaveLength(EXPRESSION_LIMITS.nodes);
    expect(parseExpression(LARGEST)).toEqual(LARGEST);
    const limits = { maxAmountPerExecution: '9'.repeat(30) + '.' + '9'.repeat(18), maxAmountPerPeriod: { amount: '9'.repeat(30) + '.' + '9'.repeat(18), period: 'MONTH' }, maxOccurrencesPerPeriod: { count: 1000, period: 'MONTH' },
      cooldownMinutes: 44_640, maxSlippageBps: 10_000 };
    const definition = { schedule: null, condition: null, expression: LARGEST, watch: null, token: { network: 'arbitrum-one', mint: '0x' + 'ab'.repeat(20), decimals: 255, symbol: wide }, limits, bitcoinSource: 'b'.repeat(90),
      bitcoinAccount: 'a'.repeat(64), proposal: { id: 'p'.repeat(256), digest: 'd'.repeat(80) } };
    expect(jsonbBytes(definition)).toBeLessThanOrEqual(8_192);
    // A yield condition with labels on both sides, and a wallet condition with the longest position id.
    const pool = (i: number) => ({ kind: 'MARKET' as const, id: `defillama:${String(i).padStart(8, '0')}-0000-4000-8000-000000000000`, label: '€'.repeat(40) });
    const labelled = expression(all(idOf(99), ...Array.from({ length: 8 }, (_, i): Predicate => ({ op: 'IS', id: idOf(i), metric: 'APY_DIFFERENCE', subject: pool(i), right: pool(i + 20), comparison: 'GTE', value: '-99999.1234' }))));
    const positions = expression(all(idOf(99), ...Array.from({ length: 8 }, (_, i): Predicate => ({ op: 'IS', id: idOf(i), metric: 'LIQUIDATION_DISTANCE', subject: { protocol: 'P'.repeat(40), network: 'arbitrum-one', positionId: 'x'.repeat(160) },
      comparison: 'GTE', value: '-999.1234' }))));
    for (const other of [labelled, positions]) { expect(parseExpression(other)).toEqual(other); expect(jsonbBytes({ ...definition, expression: other })).toBeLessThanOrEqual(8_192); }

    const readings = new Map(predicatesOf(LARGEST.root).map(p => [p.id, read(`-999999999999999999.${'1'.repeat(30)}`, '2026-10-08T10:00:00.000Z', 'X'.repeat(41))]));
    const evaluation = evaluateExpression(LARGEST, readings, { now: NOW, timezone: 'UTC', unproven: true }), evidence = expressionEvidence(LARGEST, evaluation, readings, new Date(NOW));
    expect(evidence.leaves).toHaveLength(8);
    expect(jsonbBytes(evidence)).toBeLessThanOrEqual(4_096);
    expect(jsonbBytes({ nodes: evaluation.nodes, action: 'x'.repeat(200), code: 'C'.repeat(61) })).toBeLessThanOrEqual(1_024);
    // As many clocks as nodes admit: a sustained root over a group of seven sustained comparisons.
    const clocked = expression(held(idOf(98), 10_080, all(idOf(99), ...Array.from({ length: 7 }, (_, i) => held(idOf(i + 50), 10_080, leaf(idOf(i)))))), 1_440);
    expect(parseExpression(clocked)).not.toBeNull();
    const nodes = evaluateExpression(clocked, new Map(predicatesOf(clocked.root).map(p => [p.id, read('1')])), { now: NOW, timezone: 'UTC', unproven: true,
      clocks: Object.fromEntries(Array.from({ length: 7 }, (_, i) => [idOf(i + 50), { since: NOW - 10_080 * MINUTE, seen: NOW, gap: true as const }])) }).clocks;
    expect(Object.values(nodes).filter(clock => clock.gap)).toHaveLength(8);
    // A part in doubt takes the place of its clock: the state never holds both.
    const doubt = evaluateExpression(clocked, new Map(), { now: NOW, timezone: 'UTC', unproven: true });
    expect([doubt.unproven, Object.keys(doubt.clocks)]).toEqual([[...Array.from({ length: 7 }, (_, i) => idOf(i + 50)), idOf(98)], []]);
    expect(jsonbBytes(sustainState(1, doubt))).toBeLessThan(jsonbBytes({ version: 1, nodes }));
    expect(jsonbBytes({ armed: false, epoch: Number.MAX_SAFE_INTEGER, cooldownUntil: '2026-10-08T10:00:00.000Z', lastTriggeredAt: '2026-10-08T10:00:00.000Z', clocks: { version: Number.MAX_SAFE_INTEGER, nodes } })).toBeLessThanOrEqual(1_024);
  });
});

describe('evidence', () => {
  it('records every comparison and window with its truth, value or code, and says which ones are private', () => {
    const e = expression(all('r', price('eth', 'ETH', 'LT', '3000'), apy('rate', 'GT', '4'), balance('usdc', 'GT', '10'), { op: 'DURING', id: 'w', weekdays: [4], from: '09:00', to: '17:00' }));
    const readings = new Map([['eth', read('2950.10', undefined, 'CHAINLINK')], ['rate', unread('YIELD_STALE')], ['usdc', read('12.5')]]), evaluation = evaluateExpression(e, readings, { now: NOW, timezone: 'UTC' });
    const evidence = expressionEvidence(e, evaluation, readings, new Date(NOW));
    expect(evidence).toEqual({ kind: 'EXPRESSION', version: 1, truth: 'UNKNOWN', asOf: '2026-10-08T10:00:00.000Z', leaves: [
      { id: 'eth', metric: 'PRICE', truth: 'TRUE', value: '2950.1', code: null, observedAt: '2026-10-08T10:00:00.000Z', source: 'CHAINLINK' },
      { id: 'rate', metric: 'APY', truth: 'UNKNOWN', value: null, code: 'YIELD_STALE', observedAt: null, source: null },
      { id: 'usdc', metric: 'BALANCE', truth: 'TRUE', value: '12.5', code: null, observedAt: '2026-10-08T10:00:00.000Z', source: 'FIXTURE' },
      { id: 'w', truth: 'TRUE', value: null, code: null, observedAt: null, source: null }] });
    expect(evidenceOf(JSON.parse(JSON.stringify(evidence)))).toEqual(evidence);
    for (const other of [null, { asset: 'ETH', priceUsd: '1' }, { assets: [] }, { kind: 'EXPRESSION', version: 2, leaves: [] }]) expect(evidenceOf(other)).toBeNull();
    const report = conditionReport(evidence);
    expect(report.leaves.map(l => [l.id, l.private])).toEqual([['eth', false], ['rate', false], ['usdc', true], ['w', false]]);
    // The owner's figure, and whether it passes its threshold, never leave with the public report.
    expect(publicReport(report).leaves[2]).toMatchObject({ id: 'usdc', value: null, truth: null, private: true, code: null });
    // Nor does the truth of the whole, which says the same as soon as the rest is known.
    expect(publicReport(report).truth).toBeNull();
    expect(publicReport({ ...report, leaves: report.leaves.filter(leaf => !leaf.private) }).truth).toBe('UNKNOWN');
    expect([comparesWallet(e), comparesWallet(expression(price('a', 'ETH', 'LT', '1')))]).toEqual([true, false]);
    expect(JSON.stringify(publicReport(report))).not.toContain('12.5');
    // A figure of a metric this version does not know is private until proved otherwise.
    expect(conditionReport({ ...evidence, leaves: [{ ...evidence.leaves[0]!, metric: 'NEW' as never }] }).leaves[0]).toMatchObject({ metric: null, private: true });
  });
  it('outside the owner\'s screen, why a wallet figure is missing is one neutral reason', () => {
    const e = expression(balance('a', 'GT', '1')), codes = ['PORTFOLIO_EMPTY', 'PORTFOLIO_PARTIAL', 'PORTFOLIO_BUSY', 'POSITION_NOT_FOUND', 'POSITION_AMBIGUOUS', 'POSITION_RISK_NOT_STATED', 'POSITION_FEES_NOT_READ', 'HOLDING_NOT_FOUND', 'LOW_LIQUIDITY', 'SUSPECTED_SPAM', 'NO_PRICE'];
    const outside = (reading: Reading) => { const readings = new Map([['a', reading]]); return publicReport(conditionReport(expressionEvidence(e, evaluateExpression(e, readings, { now: NOW, timezone: 'UTC' }), readings, new Date(NOW)))).leaves[0]!; };
    expect(new Set(codes.map(code => JSON.stringify(outside(unread(code)))))).toEqual(new Set([JSON.stringify({ id: 'a', metric: 'BALANCE', truth: null, value: null, code: 'WALLET_NOT_READ', observedAt: null, source: null, private: true })]));
    // A figure that was read looks the same whatever it was, also when it has no limit.
    expect(outside({ ...read('7'), unbounded: 'POSITION_NO_DEBT' } as Reading)).toEqual(outside(read('0')));
  });
  it('never keeps provider text: a code or a source that is not closed is replaced', () => {
    const e = expression(leaf('a')), of = (reading: Reading) => { const readings = new Map([['a', reading]]); return expressionEvidence(e, evaluateExpression(e, readings, { now: NOW, timezone: 'UTC' }), readings, new Date(NOW)).leaves[0]; };
    expect(of(unread('timeout at https://key@host'))).toMatchObject({ code: 'READING_FAILED', value: null });
    expect(of({ ok: true, value: '<b>1</b>', observedAt: 'x', source: 'evil source', evidence: 'MOCKED' })).toMatchObject({ code: 'READING_INVALID', value: null, source: null, observedAt: null, truth: 'UNKNOWN' });
  });
  it('knows which metrics are the owner\'s own money', () => {
    expect(METRICS.filter(metric => !privateMetric(metric))).toEqual(['PRICE', 'PRICE_CHANGE', 'PRICE_DIFFERENCE', 'PRICE_RETURN', 'VOLATILITY', 'EWMA_VOLATILITY', 'BETA', 'PEG_DEVIATION', 'APY', 'APY_BASE', 'APY_REWARD', 'APY_DIFFERENCE', 'TVL', 'TVL_CHANGE']);
  });
});

const LIMITS = { maxAmountPerExecution: null, maxAmountPerPeriod: null, maxOccurrencesPerPeriod: null, cooldownMinutes: 0, maxSlippageBps: null };
const input = (e: unknown, patch: Record<string, unknown> = {}) => ({ version: 1, kind: 'PRICE_TRIGGER', name: 'Rule', timezone: 'UTC', expression: e, action: null, limits: LIMITS, expiresAt: null, ...patch });
const route = (asset: string) => ({ kind: 'ROUTE', asset, side: 'BUY', network: asset === 'SOL' ? 'solana' : 'base', amount: '10', slippageBps: 50 });
describe('the automation input', () => {
  const definitionOf = (raw: unknown) => { const result = validateAutomationInput(raw, NOW); return result.ok ? result.value.definition : result.code; };
  it('takes a condition or an expression, never both and never neither', () => {
    const condition = { type: 'PRICE_BELOW', asset: 'ETH', threshold: '3000', checkEveryMinutes: 15 }, two = expression(all('r', leaf('a'), leaf('b')));
    expect(definitionOf(input(two))).toEqual({ schedule: null, condition: null, expression: two, watch: null, limits: LIMITS });
    expect(definitionOf(input(two, { condition }))).toBe('AUTOMATION_INPUT_INVALID');
    expect(definitionOf(input(undefined))).toBe('AUTOMATION_INPUT_INVALID');
    expect(definitionOf({ ...input(two), kind: 'DAILY_WATCH' })).toBe('AUTOMATION_INPUT_INVALID');
    expect(definitionOf(input({ ...two, version: 2 }))).toBe('CONDITION_VERSION_UNSUPPORTED');
    // The input every surface sends today keeps its exact stored shape: no expression key at all.
    const old = { version: 1, kind: 'PRICE_TRIGGER', name: 'Rule', timezone: 'UTC', condition, action: null, limits: LIMITS, expiresAt: null };
    expect(JSON.stringify(definitionOf(old))).toBe(JSON.stringify({ schedule: null, condition, watch: null, limits: LIMITS }));
  });
  it('stores one price comparison as the condition it already is, and nothing else', () => {
    const single = (p: Predicate) => definitionOf(input(expression(p)));
    const change = (comparison: Predicate['comparison'], value: string): Predicate => ({ op: 'IS', id: 'a', metric: 'PRICE_CHANGE', subject: { asset: 'BTC' }, reference: '100000', comparison, value });
    expect(single(price('a', 'ETH', 'LT', '3000'))).toEqual({ schedule: null, condition: { type: 'PRICE_BELOW', asset: 'ETH', threshold: '3000', checkEveryMinutes: 15 }, watch: null, limits: LIMITS });
    expect(single({ ...price('a', 'ETH', 'GT', '0.00002'), subject: { asset: 'TOKEN', token: WIF } } as Predicate)).toMatchObject({ condition: { type: 'PRICE_ABOVE', asset: 'TOKEN', token: WIF, threshold: '0.00002' } });
    expect(single(change('LTE', '-5'))).toMatchObject({ condition: { type: 'PERCENT_DROP', asset: 'BTC', reference: '100000', percent: '5' } });
    expect(single(change('GTE', '2.5'))).toMatchObject({ condition: { type: 'PERCENT_RISE', asset: 'BTC', reference: '100000', percent: '2.5' } });
    // What the single condition cannot say exactly stays an expression.
    for (const p of [price('a', 'ETH', 'LTE', '3000'), price('a', 'ETH', 'GTE', '3000'), price('a', 'USDC', 'LT', '0.99'), change('LT', '-5'), change('GT', '-5'), change('GTE', '-5'), change('LTE', '-5.125'), change('GTE', '1000.5'), change('LTE', '5'),
      change('GTE', '0'), apy('a', 'LT', '4')]) expect(single(p), JSON.stringify(p)).toMatchObject({ condition: null, expression: { root: p } });
    expect(definitionOf(input(expression(held('s', 30, price('a', 'ETH', 'LT', '3000')))))).toMatchObject({ condition: null });
  });
  it('the condition and the expression it came from agree on every price', () => {
    for (const p of [price('a', 'ETH', 'LT', '3000.5'), price('a', 'ETH', 'GT', '3000.5'), { op: 'IS', id: 'a', metric: 'PRICE_CHANGE', subject: { asset: 'ETH' }, reference: '2999.97', comparison: 'LTE', value: '-3.33' },
      { op: 'IS', id: 'a', metric: 'PRICE_CHANGE', subject: { asset: 'ETH' }, reference: '0.00000007', comparison: 'GTE', value: '7.77' }] as Predicate[]) {
      const e = expression(p), condition = conditionOfExpression(e)!;
      const reference = 'reference' in condition ? condition.reference : condition.threshold, around = parseScaled(reference, PRICE_SCALE)!;
      for (let i = -400n; i <= 400n; i++) {
        const units = around + (i % 2n === 0n ? i : i * around / 4_000n);
        if (units <= 0n) continue;
        const text = canonicalDecimal(`${units / 100_000_000n}.${(units % 100_000_000n).toString().padStart(8, '0')}`)!;
        const value = p.metric === 'PRICE' ? text : percentOf(subtractDecimals(text, (p as Extract<Predicate, { metric: 'PRICE_CHANGE' }>).reference)!, (p as Extract<Predicate, { metric: 'PRICE_CHANGE' }>).reference)!;
        expect(evaluateExpression(e, new Map([['a', read(value)]]), { now: NOW, timezone: 'UTC' }).truth === 'TRUE', `${JSON.stringify(p)} at ${text}`).toBe(conditionMet(condition, units));
      }
    }
  });
  it('an expression may trade any supported asset, and keeps the exact token it trades', () => {
    const two = expression(any('r', price('a', 'ETH', 'LT', '3000'), apy('b', 'LT', '4')));
    expect(definitionOf(input(two, { action: route('SOL') }))).toMatchObject({ expression: two, condition: null });
    // The same one comparison: a condition when it trades what it watches, an expression when it does not (today's condition refuses that action).
    const eth = expression(price('a', 'ETH', 'LT', '3000'));
    expect(definitionOf(input(eth, { action: route('ETH') }))).toMatchObject({ condition: { type: 'PRICE_BELOW' } });
    expect(definitionOf(input(eth, { action: route('SOL') }))).toMatchObject({ condition: null, expression: eth });
    expect(definitionOf({ ...input(undefined, { action: route('SOL'), condition: { type: 'PRICE_BELOW', asset: 'ETH', threshold: '3000', checkEveryMinutes: 15 } }), expression: undefined })).toBe('AUTOMATION_INPUT_INVALID');
    const buy = { kind: 'ROUTE', asset: 'TOKEN', token: WIF, side: 'BUY', network: 'solana', amount: '10', slippageBps: 50 };
    expect(definitionOf(input(two, { action: buy }))).toMatchObject({ token: WIF, expression: two });
    expect(definitionOf(input(two, { action: { ...buy, network: 'base' } }))).toBe('AUTOMATION_ROUTE_NETWORK_UNSUPPORTED');
  });
});

describe('the words of a condition', () => {
  it('brackets every nested group and denial, and keeps every digit (EN and PT)', () => {
    const e = expression(all('r', price('a', 'ETH', 'LT', '3000.505'), any('o', apy('b', 'GTE', '4.25'), not('n', held('s', 120, price('c', 'BTC', 'GT', '100000')))), { op: 'DURING', id: 'w', weekdays: [1, 2, 5], from: '09:00', to: '17:00' }));
    expect(expressionText(e, 'EN', 'Europe/Lisbon')).toBe('the ETH price is below $3,000.505 and (the APY of Aave V3 USDC on Base is at or above 4.25% or not (the BTC price is above $100,000 at every check for 2 hours))'
      + ' and (the time is from 09:00 to 17:00, Mon, Tue, Fri (Europe/Lisbon))');
    expect(expressionText(e, 'PT', 'Europe/Lisbon')).toBe('o preço de ETH está abaixo de $3.000,505 e (o APY de Aave V3 USDC na Base está igual ou acima de 4,25% ou não (o preço de BTC está acima de $100.000 em todas as verificações por 2 horas))'
      + ' e (o horário está entre 09:00 e 17:00, seg, ter, sex (Europe/Lisbon))');
  });
  it('says each metric in both languages', () => {
    const say = (language: 'EN' | 'PT') => EVERY.map(p => expressionText(expression(p), language));
    expect(say('EN')).toEqual([
      'the ETH price is below $3,000', 'the ETH price is at least 5% below $3,000', 'the WIF (EKpQ…zcjm) price is at least 2% above the SOL price', 'the change of the ETH price over 30 days is at or below −20%',
      'the volatility of ETH over 30 days, per year, is above 80%', 'the volatility of WIF (EKpQ…zcjm) over 7 days with recent days counting more (EWMA), per year, is above 80%', 'the beta of SOL against BTC over 90 days is above −1.5', 'USDC is more than 0.5% away from $1', 'the APY of Aave V3 USDC on Base is below 4%',
      'the APY without rewards of Aave V3 USDC on Base is at or above 4%', 'the rewards APY of Aave V3 USDC on Base is above 1%',
      'the APY of the highest-APY USDC market FloFi can use on Base/Arbitrum One (other than Aave V3 USDC on Base) is at least 1 percentage point above the APY of Aave V3 USDC on Base', 'the TVL of Aave V3 USDC on Base is below $1,000,000',
      'the change of the TVL of Aave V3 USDC on Base over 7 days is at or below −20%', 'your wallet balance of USDC (0x83…2913) on Base is above 1,000 USDC', 'the value of your wallet balance of USDC (0x83…2913) on Base is above $1,000',
      'your balance of USDC across your wallet’s networks is below 500.25 USDC', 'the value of your USDC across your wallet’s networks is above $1,000',
      'the share of USDC (0x83…2913) on Base in your priced assets is above 60%', 'the share of Base in your priced assets is above 60%', 'the value in your wallet outside positions is above $500', 'the value in your DeFi positions is below $500',
      'your total debt is above $0', 'your net value is below −$10', 'the health factor of your Aave V3 position on Base is below 1.5', 'the loan-to-value of your Aave V3 position on Base is above 70%',
      'the distance to liquidation of your Aave V3 position on Base is below 10%', 'the APY of your Aave V3 position on Base is below 2%', 'the value of your Aave V3 position on Base is above $100',
      'the value of the fees to collect from your Uniswap V3 position 812345 on Base is at or above $25', 'your Uniswap V3 position 812345 on Base is out of its price range']);
    expect(say('PT')).toEqual([
      'o preço de ETH está abaixo de $3.000', 'o preço de ETH está pelo menos 5% abaixo de $3.000', 'o preço de WIF (EKpQ…zcjm) está pelo menos 2% acima do preço de SOL', 'a variação do preço de ETH em 30 dias está igual ou abaixo de −20%',
      'a volatilidade de ETH em 30 dias, ao ano, está acima de 80%', 'a volatilidade de WIF (EKpQ…zcjm) em 7 dias com peso maior nos dias recentes (EWMA), ao ano, está acima de 80%', 'o beta de SOL em relação a BTC em 90 dias está acima de −1,5', 'USDC está a mais de 0,5% de $1', 'o APY de Aave V3 USDC na Base está abaixo de 4%',
      'o APY sem recompensas de Aave V3 USDC na Base está igual ou acima de 4%', 'o APY de recompensas de Aave V3 USDC na Base está acima de 1%',
      'o APY do mercado de USDC com o maior APY que o FloFi pode usar na Base/Arbitrum One (fora Aave V3 USDC na Base) está pelo menos 1 ponto percentual acima do APY de Aave V3 USDC na Base', 'o TVL de Aave V3 USDC na Base está abaixo de $1.000.000',
      'a variação do TVL de Aave V3 USDC na Base em 7 dias está igual ou abaixo de −20%', 'seu saldo na carteira de USDC (0x83…2913) na Base está acima de 1.000 USDC', 'o valor do seu saldo na carteira de USDC (0x83…2913) na Base está acima de $1.000',
      'seu saldo de USDC somado nas redes da sua carteira está abaixo de 500,25 USDC', 'o valor do seu USDC somado nas redes da sua carteira está acima de $1.000',
      'a parte de USDC (0x83…2913) na Base nos seus ativos com preço está acima de 60%', 'a parte da Base nos seus ativos com preço está acima de 60%', 'o valor na sua carteira fora de posições está acima de $500', 'o valor nas suas posições DeFi está abaixo de $500',
      'sua dívida total está acima de $0', 'seu valor líquido está abaixo de −$10', 'o fator de saúde da sua posição em Aave V3 na Base está abaixo de 1,5', 'o LTV da sua posição em Aave V3 na Base está acima de 70%',
      'a distância até a liquidação da sua posição em Aave V3 na Base está abaixo de 10%', 'o APY da sua posição em Aave V3 na Base está abaixo de 2%', 'o valor da sua posição em Aave V3 na Base está acima de $100',
      'o valor das taxas a coletar da sua posição 812345 em Uniswap V3 na Base está igual ou acima de $25', 'sua posição 812345 em Uniswap V3 na Base está fora da faixa de preço']);
    for (const text of [...say('EN'), ...say('PT')]) expect(text).not.toMatch(/—|undefined|null|\[object/);
  });
  it('two different conditions never read the same', () => {
    const seen = new Map<string, string>();
    const comparisons = ['LT', 'LTE', 'GT', 'GTE'] as const, one = leaf('a'), two = price('b', 'BTC', 'GT', '5'), three = price('c', 'SOL', 'LT', '7');
    const cases: ConditionNode[] = [
      ...comparisons.flatMap(comparison => ['-5', '5', '0.5', '-0.5'].map((value): Predicate => ({ op: 'IS', id: 'a', metric: 'PRICE_CHANGE', subject: { asset: 'ETH' }, reference: '3000', comparison, value }))),
      ...comparisons.flatMap(comparison => ['-5', '5'].map((value): Predicate => ({ op: 'IS', id: 'a', metric: 'APY_DIFFERENCE', subject: best, right: market, comparison, value }))), ...comparisons.map(c => price('a', 'ETH', c, '3000')),
      ...comparisons.map((comparison): Predicate => ({ op: 'IS', id: 'a', metric: 'PEG_DEVIATION', subject: { asset: 'USDC' }, comparison, value: '1' })),
      all('r', one, two), any('r', one, two), all('r', one, any('o', two, three)), any('r', all('x', one, two), three), all('r', any('x', one, two), three), any('r', one, all('o', two, three)), all('r', one, two, three), not('n', all('r', one, two)),
      all('r', not('n', one), two), all('r', one, held('s', 30, two)), held('s', 30, all('r', one, two)), not('n', held('s', 30, one)), held('s', 30, not('n', one)), held('s', 60, not('n', one)), not('n', not('m', one))];
    for (const node of cases) for (const language of ['EN', 'PT'] as const) {
      const text = `${language}:${expressionText(expression(node), language)}`;
      expect(seen.get(text), text).toBeUndefined();
      seen.set(text, JSON.stringify(node));
    }
  });
  it('shows a value in its unit, cut for reading and never rounded up', () => {
    const show = (p: Predicate, value: string) => [readingText(p, value, 'EN'), readingText(p, value, 'PT')];
    expect(show(leaf('a'), '2950.129')).toEqual(['$2,950.12', '$2.950,12']);
    expect(show(leaf('a'), '0.0000123456789')).toEqual(['$0.0000123456', '$0,0000123456']);
    expect(show(apy('a', 'LT', '4'), '-0.5')).toEqual(['−0.5%', '−0,5%']);
    expect(show(balance('a', 'GT', '1'), '1234.567891')).toEqual(['1,234.567891 USDC', '1.234,567891 USDC']);
    expect(show(EVERY.at(-1)!, '0')).toEqual(['out of range', 'fora da faixa']);
    expect(subjectText(leaf('a'), 'EN')).toBe('the ETH price');
  });
  it('names a provider market by its label and its id, and never by the label alone', () => {
    const pool = { kind: 'MARKET', id: 'defillama:747c1d2a-c668-4682-b9f9-296708a3dd90' } as const;
    expect(expressionText(expression({ ...apy('a', 'GT', '5'), subject: { ...pool, label: 'Example vault USDC' } } as Predicate), 'EN')).toBe('the APY of Example vault USDC (DefiLlama 747c1d…dd90) is above 5%');
    expect(expressionText(expression({ ...apy('a', 'GT', '5'), subject: pool } as Predicate), 'PT')).toBe('o APY de mercado 747c1d…dd90 da DefiLlama está acima de 5%');
  });
});
