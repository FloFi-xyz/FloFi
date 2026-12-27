// SPDX-License-Identifier: AGPL-3.0-only
/** BUILD-FLOFI-POSITION-GUARDIAN-001: one check of a Guardian, target by target (pure). The database, the worker and the owner's operations are `guardian.pg.test.ts`. */
import { describe, expect, it } from 'vitest';
import type { Reading } from './expression.ts';
import { read } from './expression.test-harness.ts';
import { GUARDIAN_LIMITS, readGuardianExpression, targetKey, type Guardian, type GuardianMetric, type GuardianObserved, type GuardianReportView, type GuardianSubject } from './guardian.ts';
import { BUSY_RETRIES, encodeGuardianReport, GUARD_BYTES, guardianReport, jsonbBytes, postponedGuard, recheckGuardian, REPORT_BYTES, stepGuardian, trackable, unreadChecks, walletOffset, type GuardianContext, type GuardianStep } from './guardian-evaluator.ts';
import { aave, all, any, coin, deposit, guardianOf, held, is, markOf, not, observed, partial, pool, target, tree, unavailable, type Figures } from './guardian-evaluator.test-harness.ts';
import { nextPriceCheck } from './schedule.ts';
import { INITIAL_TRIGGER_STATE, type TriggerState } from './trigger.ts';

const MIN = 60_000, START = Date.parse('2026-10-08T10:00:00Z'), HF = tree(is('c1', 'HEALTH_FACTOR', 'LT', '1.5'));
/** A Guardian checked over and over. Between two checks everything it remembers goes through JSON, as in its row: nothing a process holds matters. */
function watch(guardian: Guardian, options: { readonly every?: number; readonly start?: number } = {}) {
  let state: TriggerState = INITIAL_TRIGGER_STATE, previous: GuardianReportView | null = null, now = options.start ?? START, version = 1, first = true;
  const json = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
  const context = (more: Partial<GuardianContext> = {}): GuardianContext => ({ version, now: new Date(now), timezone: 'UTC', previous, ...more });
  return {
    check(found: GuardianObserved, minutes = options.every ?? guardian.expression.checkEveryMinutes, more: Partial<GuardianContext> = {}): GuardianStep {
      if (!first) now += minutes * MIN;
      first = false;
      const step = stepGuardian(guardian, found, state, context(more));
      if (!step) throw new Error('UNREADABLE_STATE');
      state = json(step.state);
      previous = guardianReport(json(encodeGuardianReport(step.report)));
      return step;
    },
    /** What a pause and a resume, or a rename, leave: the same state under another version. */ renewed() { version += 2; },
    recheck: (found: GuardianObserved, of: GuardianSubject, minutes = 1) => recheckGuardian(guardian, found, state, markOf(of), { version, now: new Date(now + minutes * MIN), timezone: 'UTC' }),
    get state() { return state; }, get now() { return now; } };
}
const loan = (health: string | null, network = 'base') => target(aave(network), { c1: health });
const keys = (list: readonly { readonly key: string }[]) => list.map(item => item.key);

describe('what one check decides, target by target', () => {
  it('tells of a danger that is already there at the first check, and once', () => {
    const w = watch(guardianOf('LENDING', { expression: HF }));
    const first = w.check(observed(loan('1.42')));
    expect(first).toMatchObject({ outcome: 'TRIGGERED', truth: 'TRUE', state: { epoch: 1, armed: null, lastTriggeredAt: '2026-10-08T10:00:00.000Z' }, crossed: [{ label: 'Aave V3', alerted: true, truth: 'TRUE', readings: [{ id: 'c1', metric: 'HEALTH_FACTOR', value: '1.42' }] }], cleared: [] });
    for (const health of ['1.41', '1.2', '1.49']) expect(w.check(observed(loan(health)))).toMatchObject({ outcome: 'CONDITION_STILL_MET', crossed: [], state: { epoch: 1 } });
    expect(w.check(observed(loan('1.6')))).toMatchObject({ outcome: 'REARMED', truth: 'FALSE', cleared: [1], over: [{ alerted: false }] });
    expect(w.check(observed(loan('1.7')))).toMatchObject({ outcome: 'CONDITION_NOT_MET', cleared: [], over: [] });
    expect(w.check(observed(loan('1.1')))).toMatchObject({ outcome: 'TRIGGERED', state: { epoch: 2 } });
  });
  it('watches each target by itself: one alert for those that cross together, another for one that crosses later, each cleared by its own', () => {
    const w = watch(guardianOf('LENDING', { expression: HF }));
    expect(w.check(observed(loan('2'), loan('3', 'ethereum'), loan('4', 'arbitrum-one'))).outcome).toBe('CONDITION_NOT_MET');
    const pair = w.check(observed(loan('1.4'), loan('1.3', 'ethereum'), loan('4', 'arbitrum-one')));
    expect([pair.outcome, keys(pair.crossed), pair.state.epoch]).toEqual(['TRIGGERED', [aave().key, aave('ethereum').key], 1]);
    // The danger of the first two hides nothing of the third.
    const third = w.check(observed(loan('1.4'), loan('1.3', 'ethereum'), loan('1.2', 'arbitrum-one')));
    expect([third.outcome, keys(third.crossed), third.state.epoch]).toEqual(['TRIGGERED', [aave('arbitrum-one').key], 2]);
    // Half of the first alert is over: it is not.
    expect(w.check(observed(loan('1.9'), loan('1.3', 'ethereum'), loan('1.2', 'arbitrum-one')))).toMatchObject({ outcome: 'REARMED', truth: 'TRUE', cleared: [], over: [{ network: 'base' }] });
    expect(w.check(observed(loan('1.9'), loan('1.8', 'ethereum'), loan('1.2', 'arbitrum-one')))).toMatchObject({ cleared: [1] });
    // One crosses again while another clears: both are said, by the alert each belongs to.
    const both = w.check(observed(loan('1.1'), loan('1.8', 'ethereum'), loan('2', 'arbitrum-one')));
    expect([both.outcome, keys(both.crossed), keys(both.over), both.cleared, both.state.epoch]).toEqual(['TRIGGERED', [aave().key], [aave('arbitrum-one').key], [2], 3]);
  });
  it('a figure nothing states, or known only as the least it is, was read: the owner is not told that FloFi could not', () => {
    for (const code of ['REWARDS_NOT_READ', 'REWARDS_IN_DEPOSIT', 'OPENING_NOT_RECORDED', 'OPENING_CHANGED', 'POSITION_FEES_RECORDED_ONLY', 'REWARDS_RECORDED_ONLY']) { const w = watch(guardianOf('LENDING', { expression: HF }));
      for (let i = 0; i < 4; i++) w.check(observed(target(aave(), { c1: { ok: false, code } }))); expect([code, unreadChecks(w.state)]).toEqual([code, 0]); }
    const w = watch(guardianOf('LENDING', { expression: HF })); w.check(observed(target(aave(), { c1: { ok: false, code: 'REWARDS_UNAVAILABLE' } }))); expect(unreadChecks(w.state)).toBe(1);
  });
  it('a cooldown delays an alert and never swallows it', () => {
    const w = watch(guardianOf('LENDING', { expression: HF, cooldownMinutes: 60 }));
    w.check(observed(loan('1.4')));
    expect(w.check(observed(loan('1.6'))).outcome).toBe('REARMED');
    // Dangerous again 30 and 45 minutes after the alert: told when the hour is over, because it still is.
    for (let i = 0; i < 2; i++) expect(w.check(observed(loan('1.3')))).toMatchObject({ outcome: 'COOLDOWN', crossed: [], state: { epoch: 1 }, report: { targets: [{ truth: 'TRUE', alerted: false }] } });
    expect(w.check(observed(loan('1.3')))).toMatchObject({ outcome: 'TRIGGERED', state: { epoch: 2 } });
    // One that is over before the cooldown ends is not told.
    w.check(observed(loan('1.6'))); expect(w.check(observed(loan('1.3'))).outcome).toBe('COOLDOWN');
    expect(w.check(observed(loan('1.7')))).toMatchObject({ outcome: 'CONDITION_NOT_MET', cleared: [] });
    expect(w.check(observed(loan('1.7')), 60).outcome).toBe('CONDITION_NOT_MET');
    // Each target has its own: the alert of one does not hold back another's.
    expect(w.check(observed(loan('1.3'), loan('1.2', 'ethereum'))).crossed).toHaveLength(2);
    const alone = watch(guardianOf('LENDING', { expression: HF, cooldownMinutes: 60 }));
    alone.check(observed(loan('1.3'), loan('3', 'ethereum')));
    expect(keys(alone.check(observed(loan('1.3'), loan('1.2', 'ethereum'))).crossed)).toEqual([aave('ethereum').key]);
  });
  it('an unknown changes nothing: it never fires, clears or closes', () => {
    const w = watch(guardianOf('LENDING', { expression: HF }));
    const guard = () => w.state.guard!.t;
    expect(w.check(observed(loan(null)))).toMatchObject({ outcome: 'CONDITION_UNKNOWN', truth: 'UNKNOWN', code: 'POSITIONS_UNAVAILABLE', state: { epoch: 0 } });
    w.check(observed(loan('1.4')));
    const told = guard();
    for (const found of [observed(loan(null)), partial(), unavailable('PORTFOLIO_BUSY'), partial(loan(null)), observed(target(aave(), {}))]) {
      const step = w.check(found);
      expect(step).toMatchObject({ outcome: 'CONDITION_UNKNOWN', crossed: [], over: [], closed: [], cleared: [], ended: [], state: { epoch: 1 } });
      expect(guard()).toEqual(told);
      // It is still named, still told of, and nothing is invented about it.
      expect(step.report.targets).toMatchObject([{ key: aave().key, label: 'Aave V3', truth: 'UNKNOWN', alerted: true }]);
      expect(step.report.targets[0]!.readings.every(reading => reading.value === null)).toBe(true);
    }
    expect(w.check(observed(loan('1.3'))).outcome).toBe('CONDITION_STILL_MET');
    expect(w.check(observed(loan('1.8')))).toMatchObject({ outcome: 'REARMED', cleared: [1] });
    // One target that cannot be read hides nothing of the others.
    expect(w.check(observed(loan('1.8'), loan('1.2', 'ethereum')))).toMatchObject({ outcome: 'TRIGGERED' });
    const mixed = w.check(partial(loan(null), loan('1.9', 'ethereum')));
    expect(mixed).toMatchObject({ outcome: 'REARMED', truth: 'UNKNOWN', cleared: [2] });
  });
  it('counts the checks in a row that left something unread, and a partial scan that read every target is not one', () => {
    const w = watch(guardianOf('LENDING', { expression: HF }));
    w.check(observed(loan('2')));
    for (const n of [1, 2, 3, 4]) { w.check(n % 2 ? unavailable() : partial()); expect(unreadChecks(w.state)).toBe(n); }
    w.check(partial(loan('2')));
    expect([unreadChecks(w.state), w.check(partial(loan('2'))).outcome]).toEqual([0, 'CONDITION_NOT_MET']);
    // A clock that has to complete again after missed checks is unknown, and everything was read.
    const clock = watch(guardianOf('LENDING', { expression: tree(held('s', 60, is('c1', 'HEALTH_FACTOR', 'LT', '1.5'))) }));
    clock.check(observed(loan('1.2'))); expect(clock.check(observed(loan('1.2')), 200).outcome).toBe('CONDITION_UNKNOWN');
    expect(unreadChecks(clock.state)).toBe(0);
  });
  it('a target no comparison can ever answer for neither fires nor makes the others, or the Guardian, look unread', () => {
    const never = (code: string) => ({ ok: false, code }) as const, better = guardianOf('YIELD', { expression: tree(is('c1', 'BETTER_APY', 'GTE', '2', { market: { networks: [], minTvlUsd: null } }), 60) }), w = watch(better);
    const seen = (one: string) => observed(target(deposit(), { c1: never('NO_OTHER_MARKET') }), target(deposit('ethereum', 'ethereum:0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48'), { c1: one }));
    expect(w.check(seen('1'))).toMatchObject({ outcome: 'CONDITION_NOT_MET', truth: 'FALSE', code: null, report: { targets: [{ truth: 'UNKNOWN', readings: [{ value: null, code: 'NO_OTHER_MARKET' }] }, { truth: 'FALSE' }] } });
    expect(unreadChecks(w.state)).toBe(0);
    expect(w.check(seen('3')).crossed).toHaveLength(1);
    // One that failed for now is another matter.
    expect(w.check(observed(target(deposit(), { c1: never('YIELD_SOURCE_UNAVAILABLE') })))).toMatchObject({ truth: 'UNKNOWN', code: 'YIELD_SOURCE_UNAVAILABLE' });
    expect(unreadChecks(w.state)).toBe(1);
    // Nor does it take back what was told.
    const told = watch(better); told.check(observed(target(deposit(), { c1: '3' })));
    expect(told.check(observed(target(deposit(), { c1: never('NO_OTHER_MARKET') })))).toMatchObject({ cleared: [], report: { targets: [{ alerted: true }] } });
  });
  it('MONITOR records the change and tells nobody', () => {
    const w = watch(guardianOf('LENDING', { expression: HF, mode: 'MONITOR' }));
    expect(w.check(observed(loan('1.2')))).toMatchObject({ outcome: 'CONDITION_MET', crossed: [{ alerted: false, truth: 'TRUE' }], report: { targets: [{ alerted: false }] } });
    expect(w.check(observed(loan('1.2'))).outcome).toBe('CONDITION_STILL_MET');
    expect(w.check(observed(loan('1.9'))).outcome).toBe('REARMED');
  });
});

describe('targets that come, go and are liquidated', () => {
  it('follows a new position of the wallet from the check that finds it, and drops one a whole scan no longer lists', () => {
    const w = watch(guardianOf('LENDING', { expression: HF }));
    expect(w.check(observed())).toMatchObject({ outcome: 'CONDITION_NOT_MET', truth: 'FALSE', report: { targets: [], untracked: 0 } });
    // Opened since, and already in danger.
    expect(w.check(observed(loan('1.3'), loan('2', 'ethereum')))).toMatchObject({ outcome: 'TRIGGERED', crossed: [{ network: 'base' }] });
    const gone = w.check(observed(loan('2', 'ethereum')));
    // Its alert has nobody left to be about, and that is no recovery.
    expect(gone).toMatchObject({ outcome: 'CONDITION_NOT_MET', closed: [{ key: aave().key, state: 'CLOSED', truth: 'FALSE', alerted: false }], cleared: [], ended: [1], over: [] });
    expect(gone.report.targets.map(item => [item.network, item.state])).toEqual([['ethereum', 'OPEN'], ['base', 'CLOSED']]);
    expect(Object.keys(w.state.guard!.t)).toEqual([markOf(aave('ethereum'))]);
    expect(w.check(observed(loan('2', 'ethereum'))).report.targets).toHaveLength(1);
    // Opened again: another position to it, told of again.
    expect(w.check(observed(loan('1.3'), loan('2', 'ethereum')))).toMatchObject({ outcome: 'TRIGGERED', state: { epoch: 2 } });
    // An alert about two of them, of which one is gone and the other is clear, is cleared.
    const two = watch(guardianOf('LENDING', { expression: HF }));
    two.check(observed(loan('1.3'), loan('1.2', 'ethereum')));
    expect(two.check(observed(loan('1.2', 'ethereum')))).toMatchObject({ cleared: [], ended: [] });
    expect(two.check(observed(loan('1.9', 'ethereum')))).toMatchObject({ cleared: [1], ended: [] });
  });
  it('a Guardian of one position says once that it was closed, and starts again when it is back', () => {
    const { network, protocol, positionId } = aave(), scope = { kind: 'POSITION' as const, network, protocol: protocol!, positionId: positionId!, asset: null }, w = watch(guardianOf('LENDING', { expression: HF, scope }));
    w.check(observed(loan('1.3')));
    const closed = w.check(observed());
    expect(closed).toMatchObject({ outcome: 'GUARDIAN_POSITION_CLOSED', truth: 'FALSE', ended: [1], cleared: [], closed: [{ label: 'Aave V3', state: 'CLOSED' }] });
    // Said again as the state it is in, not as something that happened.
    expect(w.check(observed())).toMatchObject({ outcome: 'GUARDIAN_POSITION_CLOSED', closed: [], report: { targets: [{ state: 'CLOSED', label: 'Aave V3' }] } });
    // A scan that failed does not make a closed position unread.
    expect(w.check(unavailable())).toMatchObject({ outcome: 'GUARDIAN_POSITION_CLOSED', truth: 'FALSE', report: { targets: [{ state: 'CLOSED' }] } });
    expect(unreadChecks(w.state)).toBe(0);
    expect(w.check(observed(loan('1.3')))).toMatchObject({ outcome: 'TRIGGERED', state: { epoch: 2 }, report: { targets: [{ state: 'OPEN' }] } });
    // One it never saw is not called closed by a scan that did not finish.
    const blind = watch(guardianOf('LENDING', { expression: HF, scope }));
    expect(blind.check(partial())).toMatchObject({ outcome: 'CONDITION_UNKNOWN', report: { targets: [{ state: 'UNREAD', truth: 'UNKNOWN', positionId, label: 'Aave V3' }] } });
  });
  it('a liquidated loan is an alert, whatever else could not be read of it', () => {
    const gone = (figures: Figures) => target(aave(), figures, 'LIQUIDATED'), none = { ok: false, code: 'POSITION_LIQUIDATED' } as const;
    const tells = (root: Parameters<typeof tree>[0], figures: Figures = { c1: none, c2: null }) => watch(guardianOf('LENDING', { expression: tree(root) })).check(observed(gone(figures)));
    expect(tells(is('c1', 'HEALTH_FACTOR', 'LT', '1.5'))).toMatchObject({ outcome: 'TRIGGERED', crossed: [{ state: 'LIQUIDATED', truth: 'TRUE', readings: [{ truth: 'TRUE', value: null, code: 'POSITION_LIQUIDATED', observedAt: null }] }] });
    for (const root of [is('c1', 'LTV', 'GTE', '80'), is('c1', 'LIQUIDATION_DISTANCE', 'LTE', '20'), all('a', is('c1', 'LTV', 'GT', '80'), is('c2', 'DEBT_USD', 'GT', '1000')), held('s', 120, is('c1', 'LIQUIDATION_DISTANCE', 'LT', '20')),
      not('n', is('c1', 'HEALTH_FACTOR', 'GTE', '1.5')), any('o', is('c1', 'HEALTH_FACTOR', 'GT', '3'), is('c2', 'LTV', 'GT', '80'))]) expect(tells(root).outcome, JSON.stringify(root)).toBe('TRIGGERED');
    // "Tell me when it is safe again" is not said of a loan that was liquidated; a condition about something else reads what it reads.
    for (const root of [is('c1', 'HEALTH_FACTOR', 'GT', '3'), is('c1', 'LTV', 'LT', '40'), not('n', is('c1', 'LTV', 'GT', '80'))]) expect(tells(root).outcome, JSON.stringify(root)).toBe('CONDITION_NOT_MET');
    expect(tells(is('c1', 'BORROW_APY', 'GT', '9')).outcome).toBe('CONDITION_UNKNOWN');
    // An alert of its own, although its owner was told of the danger before. Gone afterwards, it did not recover: that alert stays open. Healthy again, it is over.
    const w = watch(guardianOf('LENDING', { expression: HF }));
    w.check(observed(loan('1.4'))); expect(w.check(observed(gone({ c1: none })))).toMatchObject({ outcome: 'TRIGGERED', state: { epoch: 2 }, replaced: [1], cleared: [], ended: [], report: { targets: [{ state: 'LIQUIDATED', alerted: true }] } });
    expect(w.check(observed())).toMatchObject({ closed: [{ state: 'CLOSED' }], cleared: [], ended: [], replaced: [] });
    const back = watch(guardianOf('LENDING', { expression: HF }));
    back.check(observed(gone({ c1: none }))); expect(back.check(observed(loan('2')))).toMatchObject({ outcome: 'REARMED', cleared: [1] });
  });
  it('tells of each liquidation once, whatever was told before and whatever the time between two alerts', () => {
    const gone = (network = 'base') => target(aave(network), { c1: { ok: false, code: 'POSITION_LIQUIDATED' } }, 'LIQUIDATED'), w = watch(guardianOf('LENDING', { expression: HF, cooldownMinutes: 360 }));
    w.check(observed(loan('1.4'))); w.check(observed(loan('1.8')));
    expect(w.check(observed(loan('1.3'))).outcome).toBe('COOLDOWN');
    expect(w.check(observed(gone()))).toMatchObject({ outcome: 'TRIGGERED', state: { epoch: 2 }, crossed: [{ state: 'LIQUIDATED' }] });
    for (const found of [observed(gone()), partial(), observed(gone())]) expect(w.check(found)).toMatchObject({ crossed: [], replaced: [], state: { epoch: 2 } });
    w.renewed(); expect(w.check(observed(gone())).crossed).toEqual([]);
    // It was saved, and it was liquidated again: that is another one.
    expect(w.check(observed(loan('2')))).toMatchObject({ outcome: 'REARMED', cleared: [2] });
    expect(w.check(observed(gone()))).toMatchObject({ outcome: 'TRIGGERED', state: { epoch: 3 } });
    // One alert about two loans stays open for the other one, and when both change at once nothing is said to be back to normal.
    const two = watch(guardianOf('LENDING', { expression: HF })); two.check(observed(loan('1.4'), loan('1.3', 'ethereum')));
    expect(two.check(observed(gone(), loan('1.3', 'ethereum')))).toMatchObject({ outcome: 'TRIGGERED', replaced: [], cleared: [], ended: [] });
    expect(two.check(observed(gone(), loan('1.9', 'ethereum')))).toMatchObject({ outcome: 'REARMED', cleared: [1] });
    const both = watch(guardianOf('LENDING', { expression: HF })); both.check(observed(loan('1.4'), loan('1.3', 'ethereum')));
    expect(both.check(observed(gone(), loan('1.9', 'ethereum')))).toMatchObject({ outcome: 'TRIGGERED', replaced: [1], cleared: [], ended: [] });
  });
  it('gives a free place to what is worth most, takes on nothing that was set aside, and keeps what it follows', () => {
    const w = watch(guardianOf('LIQUIDITY', { expression: tree(is('c1', 'IN_RANGE', 'LT', '1')) })), worth = (id: number, usd: string | null, aside = false) => ({ ...target(pool(id), { c1: '0' }), ...usd === null ? {} : { worth: usd }, ...aside ? { aside: true as const } : {} });
    const ids = (list: readonly { readonly positionId: string | null }[]) => list.map(item => Number(item.positionId!.split(':').at(-1))), dust = Array.from({ length: 12 }, (_, i) => worth(100 + i, '0.02', true));
    // Eight strangers' positions beside three real ones: nobody is told of them, and they are not said to be left out.
    const first = w.check(observed(...dust, worth(1, '50'), worth(2, null), worth(3, '9.5')));
    expect([ids(first.crossed), first.report.untracked]).toEqual([[1, 2, 3], 0]);
    const many = [worth(4, null), worth(5, '20'), worth(6, '1000'), worth(7, '3'), worth(8, null), worth(9, '40'), worth(10, '100'), worth(11, '7')];
    // Seven places for eight: the ones without a known value come last, in the order of the scan.
    const full = w.check(observed(...dust, worth(1, '50'), worth(2, null), worth(3, '9.5'), ...many));
    expect([ids(full.crossed), full.report.untracked]).toEqual([[4, 5, 6, 7, 9, 10, 11], 1]);
    // What was worth something and is dust now keeps its place, and can end.
    const now = w.check(observed(worth(1, '0.10', true), worth(2, null), worth(3, '9.5'), ...many));
    expect([ids(now.report.targets), now.report.untracked]).toEqual([[1, 2, 3, 4, 5, 6, 7, 9, 10, 11], 1]);
    expect(w.check(observed(worth(2, null), worth(3, '9.5'), ...many))).toMatchObject({ closed: [{ positionId: pool(1).positionId }], crossed: [{ positionId: pool(8).positionId }] });
  });
  it('takes on nothing whose value nobody can state, tells nobody of it and counts it, and keeps one it follows', () => {
    const w = watch(guardianOf('LIQUIDITY', { expression: tree(is('c1', 'IN_RANGE', 'LT', '1')) })), at = (id: number, more: object = {}) => ({ ...target(pool(id), { c1: '0' }), ...more }), unvalued = { unvalued: true as const };
    const first = w.check(observed(at(1, { worth: '50' }), at(2, unvalued), at(3, unvalued)));
    expect([first.crossed.map(item => item.positionId), first.report.targets.length, first.report.untracked]).toEqual([[pool(1).positionId], 1, 2]);
    // Its value is known now: it is taken on, and told of. The first one's is not any more, and it stays.
    const next = w.check(observed(at(1, unvalued), at(2, { worth: '7' }), at(3, unvalued)));
    expect([next.crossed.map(item => item.positionId), next.closed, next.report.targets.length, next.report.untracked]).toEqual([[pool(2).positionId], [], 2, 1]);
  });
  it('a loan that was repaid ends its alert as a recovery, and is not a loan to take on', () => {
    const repaid = (figure: Reading) => observed({ ...target(aave(), { c1: figure }), aside: true as const }), free = { ...read('1000000'), unbounded: 'POSITION_NO_DEBT' }, w = watch(guardianOf('LENDING', { expression: HF }));
    w.check(observed(loan('1.3')));
    expect(w.check(repaid(free))).toMatchObject({ outcome: 'REARMED', cleared: [1], ended: [], closed: [], report: { targets: [{ state: 'OPEN', alerted: false }] } });
    expect(w.check(repaid(free))).toMatchObject({ outcome: 'CONDITION_NOT_MET', closed: [] });
    expect(watch(guardianOf('LENDING', { expression: HF })).check(repaid(free)).report).toMatchObject({ targets: [], untracked: 0 });
    // A rate it does not pay any more has no answer: then it is no target of this Guardian, as before.
    const rate = watch(guardianOf('LENDING', { expression: tree(is('c1', 'BORROW_APY', 'LT', '3')) })), none = { ok: false, code: 'POSITION_NO_DEBT' } as const; rate.check(observed(target(aave(), { c1: '2' })));
    expect(rate.check(repaid(none))).toMatchObject({ outcome: 'CONDITION_NOT_MET', closed: [{ state: 'CLOSED' }], ended: [1], cleared: [] });
    expect(rate.check(repaid(none)).report.targets).toEqual([]);
  });
  it('an asset that was spent and came back waits for the time between two alerts like one that stayed', () => {
    const idle = guardianOf('IDLE', { expression: tree(is('c1', 'AVAILABLE_USD', 'GT', '500'), 60), cooldownMinutes: 240 }), money = (value: string) => observed(target(coin(), { c1: value })), w = watch(idle);
    expect(w.check(money('600')).outcome).toBe('TRIGGERED');
    expect(w.check(observed())).toMatchObject({ outcome: 'CONDITION_NOT_MET', closed: [{ state: 'CLOSED' }], ended: [1] });
    // Remembered, and neither there nor missed.
    expect(w.check(partial())).toMatchObject({ outcome: 'CONDITION_UNKNOWN', closed: [], report: { targets: [] } });
    expect(w.check(money('600'))).toMatchObject({ outcome: 'COOLDOWN', crossed: [], state: { epoch: 1 } });
    expect(w.check(money('600'))).toMatchObject({ outcome: 'TRIGGERED', state: { epoch: 2 } });
    // When the time is over nothing is left of it.
    w.check(observed()); w.check(observed(), 180); w.check(observed());
    expect(w.state.guard!.t).toEqual({});
    // It never takes the place of an asset that is there.
    const assets = Array.from({ length: 11 }, (_, i) => coin(`base:0x${(i + 1).toString(16).padStart(40, '0')}`, 'X')), full = watch(idle), ten = (from: number) => observed(...assets.slice(from, from + 10).map(item => target(item, { c1: '600' })));
    full.check(ten(0));
    expect(full.check(ten(1))).toMatchObject({ crossed: [{ key: assets[10]!.key }], report: { untracked: 0 } });
    expect(Object.keys(full.state.guard!.t)).toHaveLength(10);
  });
  it('a position that a rebalance closed stays in the report of the wallet for as long as an alert waits, and no other Guardian keeps one', () => {
    const rebalance = guardianOf('LIQUIDITY', { mode: 'PREPARE', expression: tree(is('c1', 'IN_RANGE', 'LT', '1'), 60), recipe: { kind: 'REBALANCE', range: { kind: 'KEEP_WIDTH' }, slippageBps: 50 } }), w = watch(rebalance), out = target(pool(1), { c1: '0' }), next = target(pool(2), { c1: '1' });
    w.check(observed(out));
    const closed = w.check(observed(next)), at = new Date(w.now).toISOString(), kept = { positionId: pool(1).positionId, label: 'WETH/USDC', state: 'CLOSED', truth: 'FALSE', alerted: false, closedAt: at };
    expect(closed).toMatchObject({ ended: [1], report: { targets: [{ state: 'OPEN' }, kept] } });
    // At the next checks, one that failed included, and it takes no place, no state and no news of its own.
    for (const found of [observed(next), partial(), observed(next)]) expect(w.check(found)).toMatchObject({ closed: [], report: { untracked: 0, targets: [{ positionId: pool(2).positionId }, kept] } });
    expect(Object.keys(w.state.guard!.t)).toEqual([markOf(pool(2))]);
    expect(w.check(observed(next), 68 * 60).report.targets).toMatchObject([{ state: 'OPEN' }, kept]);
    expect(w.check(observed(next)).report.targets).toHaveLength(1);
    const exit = watch({ ...rebalance, recipe: { kind: 'EXIT' } }); exit.check(observed(out)); exit.check(observed(next));
    expect(exit.check(observed(next)).report.targets).toHaveLength(1);
  });
  it('follows at most ten, in the order they were found, says how many are left, and gives a free place to the next', () => {
    const w = watch(guardianOf('LIQUIDITY', { expression: tree(is('c1', 'IN_RANGE', 'LT', '1')) })), inside = (...ids: number[]) => observed(...ids.map(id => target(pool(id), { c1: '1' }))), many = Array.from({ length: 13 }, (_, i) => i + 1);
    expect(trackable(tree(is('c1', 'IN_RANGE', 'LT', '1')))).toBe(GUARDIAN_LIMITS.targets);
    const first = w.check(inside(...many));
    expect([first.report.targets.length, first.report.untracked]).toEqual([10, 3]);
    // A newer one that sorts first does not push out one it already follows.
    expect(w.check(inside(99, ...many)).report).toMatchObject({ untracked: 4, targets: Array.from({ length: 10 }, (_, i) => ({ positionId: `eip155:8453:Uniswap V3:${i + 1}` })) });
    const freed = w.check(inside(...many.filter(id => id !== 4)));
    expect([freed.report.targets.filter(item => item.state === 'OPEN').map(item => item.positionId!.split(':').at(-1)), freed.report.untracked]).toEqual([['1', '2', '3', '5', '6', '7', '8', '9', '10', '11'], 2]);
    // The same target twice is one, and the second is counted, not lost.
    expect(watch(guardianOf('LENDING', { expression: HF })).check(observed(loan('2'), loan('1.2'))).report).toMatchObject({ untracked: 1, targets: [{ truth: 'FALSE' }] });
  });
});

describe('a change from the first figure', () => {
  const change = (metric: GuardianMetric, comparison: 'GT' | 'GTE' | 'LT' | 'LTE', value: string) => tree(is('c1', metric, comparison, value, { change: true }));
  const seen = (value: string | null) => observed(target(aave(), { c1: value }));
  it('counts points for a rate from what it first was, and keeps that figure through a pause', () => {
    const w = watch(guardianOf('LENDING', { expression: change('BORROW_APY', 'GT', '2') }));
    expect(w.check(seen(null)).outcome).toBe('CONDITION_UNKNOWN');
    expect(w.check(seen('5.25'))).toMatchObject({ outcome: 'CONDITION_NOT_MET', report: { targets: [{ readings: [{ value: '5.25', from: '5.25' }] }] } });
    expect(w.check(seen('7.25')).outcome).toBe('CONDITION_NOT_MET');
    w.renewed();
    expect(w.check(seen('7.2501'))).toMatchObject({ outcome: 'TRIGGERED', crossed: [{ readings: [{ value: '7.2501', from: '5.25', truth: 'TRUE' }] }] });
    // Each target has its own first figure, the ones a rate below zero included.
    const two = watch(guardianOf('LENDING', { expression: change('BORROW_APY', 'GTE', '1.5') }));
    two.check(observed(target(aave(), { c1: '3' }), target(aave('ethereum'), { c1: '-1' })));
    expect(keys(two.check(observed(target(aave(), { c1: '4' }), target(aave('ethereum'), { c1: '0.5' }))).crossed)).toEqual([aave('ethereum').key]);
  });
  it('divides an amount by what it first was, exactly, and an amount of nothing is no base', () => {
    const w = watch(guardianOf('LENDING', { expression: change('MARKET_LIQUIDITY_USD', 'LTE', '-20') }));
    expect(w.check(seen('0'))).toMatchObject({ outcome: 'CONDITION_NOT_MET', report: { targets: [{ readings: [{ value: '0', from: null }] }] } });
    expect(w.check(seen('0.001')).outcome).toBe('CONDITION_NOT_MET');
    w.check(seen('1000000.019'));
    // Kept in cents: 800,000.00 is 20.00000008% less than 1,000,000.01, and 800,000.02 is less than 20%.
    expect([w.check(seen('800000.02')).outcome, w.check(seen('800000')).outcome]).toEqual(['CONDITION_NOT_MET', 'TRIGGERED']);
    expect(w.check(seen('0')).outcome).toBe('CONDITION_STILL_MET');
    // A figure that is no number, or too long to keep, is not read.
    for (const bad of ['1e5', '12345678901234567890.12']) expect(watch(guardianOf('LENDING', { expression: change('DEBT_USD', 'GT', '5') })).check(seen(bad))).toMatchObject({ outcome: 'CONDITION_UNKNOWN', code: 'READING_INVALID' });
  });
  it('a target that was closed and opened again starts from its new first figure', () => {
    const w = watch(guardianOf('LENDING', { expression: change('DEBT_USD', 'GT', '50') }));
    w.check(seen('100')); w.check(observed());
    expect(w.check(seen('1000')).outcome).toBe('CONDITION_NOT_MET');
    expect(w.check(seen('1500.01'))).toMatchObject({ outcome: 'TRIGGERED', crossed: [{ readings: [{ from: '1000' }] }] });
  });
});

describe('sustained conditions', () => {
  const twoHours = guardianOf('LIQUIDITY', { expression: tree(held('s', 120, is('c1', 'IN_RANGE', 'LT', '1'))) }), at = (one: '0' | '1' | null, two: '0' | '1' | null = '1') => observed(target(pool(1), { c1: one }), target(pool(2), { c1: two }));
  it('times each target by itself, through restarts, and alerts when its own time is complete', () => {
    const w = watch(twoHours);
    w.check(at('1'));
    for (let i = 0; i < 4; i++) expect(w.check(at('0')).outcome).toBe('CONDITION_NOT_MET');
    // The second one goes out an hour later; the first one alerts alone.
    for (let i = 0; i < 4; i++) expect(w.check(at('0', '0')).outcome).toBe('CONDITION_NOT_MET');
    expect(w.check(at('0', '0'))).toMatchObject({ outcome: 'TRIGGERED', crossed: [{ key: pool(1).key }] });
    for (let i = 0; i < 3; i++) expect(w.check(at('0', '0')).outcome).toBe('CONDITION_STILL_MET');
    expect(w.check(at('0', '0'))).toMatchObject({ outcome: 'TRIGGERED', crossed: [{ key: pool(2).key }], state: { epoch: 2 } });
    // Back in range and out again: its two hours start again.
    w.check(at('1', '0'));
    for (let i = 0; i < 8; i++) expect(w.check(at('0', '0')).outcome).toBe('CONDITION_STILL_MET');
    expect(w.check(at('0', '0')).crossed).toHaveLength(1);
  });
  it('counts between the instants the checks were due, wherever a wallet\'s checks are, however late each one runs', () => {
    // Ten minutes, checked every five at minute 3: due 10:03, 10:08 and 10:13, and run 90, 5 and 0 seconds later.
    const w = watch(guardianOf('STABLECOIN')), off = observed(target(coin(), { c1: '0.7' })), run = (due: string, late: number) => w.check(off, 0, { due: new Date(due), now: new Date(Date.parse(due) + late * 1_000) });
    expect(run('2026-10-08T10:03:00Z', 90).outcome).toBe('CONDITION_NOT_MET');
    expect(run('2026-10-08T10:08:00Z', 5).outcome).toBe('CONDITION_NOT_MET');
    expect(run('2026-10-08T10:13:00Z', 0).outcome).toBe('TRIGGERED');
    // Later than that it is not called on time: what was read at 10:05 says nothing of 10:00.
    const slow = watch(guardianOf('STABLECOIN')), late = (due: string, seconds: number) => slow.check(off, 0, { due: new Date(due), now: new Date(Date.parse(due) + seconds * 1_000) });
    late('2026-10-08T10:00:00Z', 299); late('2026-10-08T10:05:00Z', 0);
    expect([late('2026-10-08T10:10:00Z', 0).outcome, late('2026-10-08T10:15:00Z', 0).outcome]).toEqual(['CONDITION_NOT_MET', 'TRIGGERED']);
  });
  it('missed checks are no proof: nothing is told, or taken back, on a silence', () => {
    const w = watch(twoHours);
    w.check(at('1')); for (let i = 0; i < 5; i++) w.check(at('0'));
    // Down for an hour: the clock starts again, and until it completes nobody knows.
    expect(w.check(at('0'), 60).outcome).toBe('CONDITION_UNKNOWN');
    for (let i = 0; i < 7; i++) expect(w.check(at('0')).outcome).toBe('CONDITION_UNKNOWN');
    expect(w.check(at('0')).outcome).toBe('TRIGGERED');
    // The same silence after an alert does not end it.
    expect(w.check(at('0'), 60)).toMatchObject({ outcome: 'CONDITION_UNKNOWN', cleared: [], report: { targets: [{ alerted: true, truth: 'UNKNOWN' }, {}] } });
    for (let i = 0; i < 8; i++) expect(w.check(at('0'))).toMatchObject({ crossed: [], cleared: [] });
    expect(w.check(at('1'))).toMatchObject({ outcome: 'REARMED', cleared: [1] });
  });
  it('a pause keeps what was told and starts the clocks again', () => {
    const w = watch(twoHours);
    for (let i = 0; i < 9; i++) w.check(at('0'));
    expect(w.state.epoch).toBe(1);
    w.renewed();
    // Told before, still out: not taken back while its time is counted again, and not told again when it completes. The other one is timed from now.
    for (let i = 0; i < 9; i++) expect(w.check(at('0', '0'))).toMatchObject(i < 8 ? { outcome: 'CONDITION_UNKNOWN', crossed: [], cleared: [] } : { outcome: 'TRIGGERED', crossed: [{ key: pool(2).key }] });
    w.renewed();
    expect(w.check(at('1', '0'))).toMatchObject({ outcome: 'REARMED', cleared: [1] });
  });
  it('is asked again when its owner opens it, with the clocks of its checks', () => {
    const w = watch(twoHours);
    expect(w.recheck(at('0'), pool(1))).toMatchObject({ truth: 'UNKNOWN', closed: false });
    for (let i = 0; i < 8; i++) w.check(at('0'));
    expect(w.recheck(at('0'), pool(1), 1)!.truth).toBe('FALSE');
    w.check(at('0'));
    expect(w.recheck(at('0'), pool(1), 2)).toMatchObject({ truth: 'TRUE', subject: { positionId: 'eip155:8453:Uniswap V3:1' } });
    expect([w.recheck(at('1'), pool(1))!.truth, w.recheck(at(null), pool(1))!.truth]).toEqual(['FALSE', 'UNKNOWN']);
    expect([w.recheck(observed(), pool(1)), w.recheck(partial(), pool(1))]).toEqual([{ truth: 'UNKNOWN', subject: null, closed: true, liquidated: false }, { truth: 'UNKNOWN', subject: null, closed: false, liquidated: false }]);
    // Another version of the rule did not time it.
    w.renewed(); expect(w.recheck(at('0'), pool(1), 2)!.truth).toBe('UNKNOWN');
  });
});

describe('when it looks again', () => {
  const next = (every: number, health: string, root = is('c1', 'HEALTH_FACTOR', 'LT', '1.5')) => watch(guardianOf('LENDING', { expression: tree(root, every) })).check(observed(loan(health))).nextCheckMinutes;
  it('sooner near the threshold, never under five minutes and never later than its owner chose', () => {
    expect([next(15, '3'), next(15, '1.66'), next(15, '1.65'), next(15, '1.35'), next(15, '1.34')]).toEqual([15, 15, 5, 5, 15]);
    expect([next(60, '1.6'), next(1_440, '1.6'), next(10, '1.6'), next(30, '1.6'), next(45, '1.6')]).toEqual([20, 480, 5, 10, 15]);
    // Only at a divisor of the interval, so the ordinary checks stay where they are.
    expect([next(5, '1.6'), next(7, '1.6'), next(13, '1.6'), next(25, '1.6')]).toEqual([5, 7, 13, 5]);
    // In range or out of it is no distance.
    expect(watch(guardianOf('LIQUIDITY')).check(observed(target(pool(1), { c1: '1' }))).nextCheckMinutes).toBe(15);
  });
  it('sooner while a clock runs, and on time when it completes', () => {
    const w = watch(guardianOf('YIELD', { expression: tree(held('s', 90, is('c1', 'BETTER_APY', 'GTE', '2', { market: { networks: [], minTvlUsd: null } })), 60) })), better = observed(target(deposit(), { c1: '9' }));
    const steps = [w.check(better)];
    while (steps.at(-1)!.outcome === 'CONDITION_NOT_MET') steps.push(w.check(better, steps.at(-1)!.nextCheckMinutes));
    expect(steps.map(step => step.nextCheckMinutes)).toEqual([20, 20, 20, 20, 10, 60]);
    expect([steps.at(-1)!.outcome, (w.now - START) / MIN]).toEqual(['TRIGGERED', 90]);
  });
  it('the Guardians of one wallet are checked together and those of another wallet at another minute', () => {
    const one = { namespace: 'eip155', address: `0x${'a1'.repeat(20)}` }, other = { namespace: 'eip155', address: `0x${'b2'.repeat(20)}` }, [a, b] = [walletOffset(one), walletOffset(other)];
    expect(a).toBe(walletOffset({ ...one }));
    expect(a % 15).not.toBe(b % 15);
    const due = (offset: number, minutes: number) => nextPriceCheck(START, minutes, offset);
    // A check every hour is one of the checks every fifteen minutes, and those are some of the ones every five.
    expect((due(a, 60) - due(a, 15)) % (15 * MIN)).toBe(0);
    expect((due(a, 15) - due(a, 5)) % (5 * MIN)).toBe(0);
    for (const minutes of [5, 15, 60, 1_440]) { expect(due(a, minutes) - START).toBeGreaterThan(0); expect(due(a, minutes) - START).toBeLessThanOrEqual(minutes * MIN); expect(nextPriceCheck(due(a, minutes), minutes, a) - due(a, minutes)).toBe(minutes * MIN); }
    const minutes = new Set(Array.from({ length: 200 }, (_, i) => walletOffset({ namespace: 'eip155', address: `0x${i.toString(16).padStart(40, '0')}` }) % 15));
    expect(minutes.size).toBe(15);
  });
  it('a read that found no room is asked again a few times and leaves nothing but that count', () => {
    const guardian = guardianOf('LENDING', { expression: tree(held('s', 60, is('c1', 'HEALTH_FACTOR', 'LT', '1.5'))) }), w = watch(guardian);
    for (let i = 0; i < 5; i++) w.check(observed(loan('1.2')));
    let state: TriggerState | null = w.state;
    for (let i = 1; i <= BUSY_RETRIES; i++) { state = postponedGuard(guardian, state!); expect(state).toEqual({ ...w.state, guard: { ...w.state.guard!, b: i } }); }
    expect(postponedGuard(guardian, state!)).toBeNull();
    // The next check that is made forgets them.
    expect(stepGuardian(guardian, observed(loan('1.2')), state!, { version: 1, now: new Date(w.now + 15 * MIN), timezone: 'UTC' })!.state.guard).not.toHaveProperty('b');
    // Before the first check there is nothing to keep, and it is still the first one afterwards.
    const waiting = postponedGuard(guardianOf('LENDING', { expression: HF }), INITIAL_TRIGGER_STATE)!;
    expect(waiting.guard).toEqual({ v: 0, t: {}, b: 1 });
    expect(stepGuardian(guardianOf('LENDING', { expression: HF }), observed(loan('1.2')), waiting, { version: 1, now: new Date(START), timezone: 'UTC' })!.outcome).toBe('TRIGGERED');
  });
});

// ── What it costs in the 0010 columns ────────────────────────────────────────────────────────────────────────────────────────────────────
/** A Solana lending position as a snapshot names it: the longest id a protocol gives, beside a deposit's 44 character mint. */
const wide = (i: number): GuardianSubject => { const of = { network: 'solana', protocol: 'Kamino Lend', positionId: `solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp:kamino-lend:KAMINO_OBLIGATION:${String(i % 10 || 1).repeat(44)}`, asset: `solana:${'ABCDEFGHJK'[i % 10]!.repeat(44)}` }; return { ...of, key: targetKey(of), label: `syrupUSDC${i}/USDtb`, symbol: `syrupUSDC${i}` }; };
describe('the formats PostgreSQL keeps', () => {
  const FULL = tree(all('a1', held('s1', 10_080, is('comparison_00001', 'BETTER_APY', 'GTE', '99999.1234', { market: { networks: [], minTvlUsd: null } })), is('comparison_00002', 'MARKET_LIQUIDITY_USD', 'LTE', '-99.1234', { change: true })), 1_440);
  it('the state of ten targets with a clock, a first figure, a cooldown and an alert each fits trigger_state', () => {
    expect(readGuardianExpression(FULL, 'YIELD').ok).toBe(true);
    expect(trackable(FULL)).toBe(10);
    const guardian = guardianOf('YIELD', { expression: FULL, cooldownMinutes: 44_640 }), start = Date.parse('2043-11-30T23:59:00Z'), longest = '999999999999999.99';
    const found = (holds: boolean) => observed(...Array.from({ length: 10 }, (_, i) => target(wide(i), { comparison_00001: holds ? '99999.5' : '0', comparison_00002: holds ? '1' : longest })));
    let state: TriggerState = { ...INITIAL_TRIGGER_STATE, epoch: 9_999_999_998 };
    for (let day = 0; day <= 30; day++) {
      const step = stepGuardian(guardian, found(day > 0), state, { version: Number.MAX_SAFE_INTEGER, now: new Date(start + day * 1_440 * MIN), timezone: 'UTC' })!;
      expect(step.outcome, `day ${day}`).toBe(day < 8 ? 'CONDITION_NOT_MET' : day === 8 ? 'TRIGGERED' : 'CONDITION_STILL_MET');
      state = step.state;
      expect(jsonbBytes(state)).toBeLessThanOrEqual(GUARD_BYTES);
    }
    // Every part is really there, at its longest: told of, cooling, timed for weeks, with a first figure and the retries of a full worker.
    const tuples = Object.values(state.guard!.t);
    expect(tuples).toHaveLength(10);
    for (const [told, last, , since, length, base] of tuples) expect([told, String(last).length, String(since).length, String(length).length > 5, base]).toEqual([9_999_999_999, 7, 7, true, longest]);
    expect(jsonbBytes({ ...state, guard: { ...state.guard!, b: 3, u: 99 } })).toBeLessThanOrEqual(GUARD_BYTES);
  });
  it('a condition with more clocks and changes follows fewer targets, whatever its shape, and still fits', () => {
    const change = (i: number) => is(`change_${i}`, 'MARKET_TVL_USD', 'GT', '5', { change: true }), window = (i: number) => held(`window_${i}`, 60, { op: 'DURING', id: `during_${i}`, weekdays: [1], from: '09:00', to: '10:00' });
    for (const root of [held('s0', 60, all('a', ...[1, 2, 3, 4].map(i => held(`s${i}`, 60, change(i))))), any('o', change(1), change(2), change(3), change(4)), all('w', change(1), ...[1, 2, 3, 4, 5, 6].map(window))]) {
      const expression = tree(root, 60), room = trackable(expression), guardian = guardianOf('YIELD', { expression });
      expect(readGuardianExpression(expression, 'YIELD').ok).toBe(true);
      expect(room).toBeGreaterThanOrEqual(3); expect(room).toBeLessThan(10);
      const figures = Object.fromEntries([1, 2, 3, 4].map(i => [`change_${i}`, '999999999999999.99'])), found = observed(...Array.from({ length: 12 }, (_, i) => target(wide(i), figures)));
      let state: TriggerState = { ...INITIAL_TRIGGER_STATE, epoch: 9_999_999_998 };
      for (let i = 0; i < 4; i++) { const step = stepGuardian(guardian, found, state, { version: Number.MAX_SAFE_INTEGER, now: new Date(Date.parse('2043-06-01T09:30:00Z') + i * 60 * MIN), timezone: 'UTC' })!; state = step.state; expect([Object.keys(state.guard!.t).length, step.report.untracked]).toEqual([room, 12 - room]); expect(jsonbBytes({ ...state, guard: { ...state.guard!, b: 3, u: 99 } })).toBeLessThanOrEqual(GUARD_BYTES); }
    }
  });
  it('a state this version cannot read is never guessed at', () => {
    const guardian = guardianOf('LENDING', { expression: tree(held('s', 60, is('c1', 'BORROW_APY', 'GT', '2', { change: true }))) }), w = watch(guardian);
    w.check(observed(target(aave(), { c1: '5' }))); w.check(observed(target(aave(), { c1: '9' }))); w.check(observed(target(aave(), { c1: '9' })));
    const good = w.state.guard!, [mark, tuple] = Object.entries(good.t)[0]!, step = (guard: unknown) => stepGuardian(guardian, observed(target(aave(), { c1: '9' })), { ...w.state, guard } as TriggerState, { version: 1, now: new Date(w.now + 15 * MIN), timezone: 'UTC' });
    expect(tuple).toHaveLength(6);
    expect(step(good)).not.toBeNull();
    const swapped = (i: number, value: unknown) => ({ ...good, t: { [mark]: tuple.map((item, at) => at === i ? value : item) } });
    for (const guard of [null, 1, 'x', [], {}, { v: 1 }, { ...good, v: '1' }, { ...good, v: -1 }, { ...good, t: [] }, { ...good, b: 'x' }, { ...good, u: -1 }, { ...good, t: { nope: tuple } }, { ...good, t: { [mark]: {} } }, { ...good, t: { [mark]: tuple.slice(1) } }, { ...good, t: { [mark]: [...tuple, 0] } },
      swapped(0, -1), swapped(0, '1'), swapped(1, 1.5), swapped(2, 2), swapped(3, null), swapped(4, 3), swapped(4, 7), swapped(3, 0), swapped(5, 5), swapped(5, '05'), swapped(5, '1e3'), swapped(5, '9'.repeat(19))]) {
      expect(step(guard), JSON.stringify(guard)).toBeNull();
      expect(postponedGuard(guardian, { ...w.state, guard } as TriggerState), JSON.stringify(guard)).toBeNull();
      expect(recheckGuardian(guardian, observed(target(aave(), { c1: '9' })), { ...w.state, guard } as TriggerState, mark, { version: 1, now: new Date(w.now), timezone: 'UTC' })).toBeNull();
    }
  });
  const report = (count: number, wideFigures: boolean, over: Partial<GuardianReportView['targets'][number]> = {}): GuardianReportView => ({ asOf: '2026-10-08T10:00:00.000Z', scan: 'PARTIAL', code: 'POSITIONS_UNAVAILABLE', untracked: 3, targets: Array.from({ length: count }, (_, i) => ({ ...wide(i), state: 'OPEN' as const, truth: i % 3 ? 'FALSE' as const : 'TRUE' as const, alerted: i % 3 === 0,
    readings: (['MARKET_LIQUIDITY_USD', 'MARKET_APY', 'BETTER_APY', 'MARKET_TVL_USD'] as const).map((metric, n) => ({ id: `c${n}`, metric, truth: n % 2 ? 'FALSE' as const : 'TRUE' as const, value: wideFigures ? `${98_765_432 + i * 10 + n}.${41 + n}` : '1', code: null, observedAt: '2026-10-08T09:59:48.000Z', source: 'FLOFI_PORTFOLIO+FLOFI_ONCHAIN', ...n === 0 ? { from: `${123_456_789 + i}.99` } : {} })), ...over })) });
  it('a report of ten targets with every comparison a Guardian may have fits an observation whole, and is read back exactly', () => {
    const full = report(10, true), stored = encodeGuardianReport(full);
    expect(jsonbBytes(stored)).toBeLessThanOrEqual(REPORT_BYTES);
    expect(guardianReport(JSON.parse(JSON.stringify(stored)))).toEqual(full);
    expect(full.targets.map(item => item.key)).toEqual(full.targets.map(targetKey));
    // Every kind of target and of figure, the empty one included.
    const odd: GuardianReportView = { asOf: '2026-10-08T10:00:00.123Z', scan: 'COMPLETE', code: null, untracked: 0, targets: [{ ...coin(), state: 'UNREAD', truth: 'UNKNOWN', alerted: true, readings: [] }, { ...pool(7), state: 'CLOSED', truth: 'FALSE', alerted: false, readings: [] },
      { ...deposit(), backsDebt: true, state: 'OPEN', truth: 'TRUE', alerted: true, readings: [] }, { ...deposit('ethereum'), backsDebt: true, state: 'OPEN', truth: 'FALSE', alerted: false, readings: [] },
      { ...aave(), state: 'LIQUIDATED', truth: 'TRUE', alerted: true, readings: [{ id: 'c1', metric: 'DEBT_USD', truth: 'UNKNOWN', value: null, code: 'NO_PRICE', observedAt: null, source: null, from: null }] }] };
    expect(guardianReport(JSON.parse(JSON.stringify(encodeGuardianReport(odd))))).toEqual(odd);
    expect(guardianReport(encodeGuardianReport({ ...odd, targets: [] }))).toEqual({ ...odd, targets: [] });
  });
  it('one that cannot fit gives up what matters least first, and never what its owner has to know', () => {
    const huge = (count: number) => { const base = report(count, true); return { ...base, targets: base.targets.map((item, i) => ({ ...item, protocol: `P${i}`.padEnd(40, 'x'), positionId: `${i}`.padEnd(160, 'z'), label: '€'.repeat(40), symbol: '₿'.repeat(20), readings: item.readings.map(reading => ({ ...reading, value: `${'9'.repeat(24)}.${'1'.repeat(18)}` })) })) }; };
    for (const count of [5, 7, 10]) {
      const all = huge(count), stored = encodeGuardianReport(all), kept = guardianReport(JSON.parse(JSON.stringify(stored)))!;
      expect(jsonbBytes(stored)).toBeLessThanOrEqual(REPORT_BYTES);
      expect(kept.targets.length + kept.untracked).toBe(count + 3);
      expect(kept.targets.filter(item => item.alerted)).toHaveLength(all.targets.filter(item => item.alerted).length);
    }
  });
  it('writes no character that hides, reorders or breaks the row, whatever a token calls itself', () => {
    const lure = { ...coin(), label: `\u202eCDSU\u0000\ud800 \u200bcoin\n<b>${'x'.repeat(80)}`, symbol: 'US\u2066DC' }, [seen] = watch(guardianOf('STABLECOIN')).check(observed(target(lure, { c1: '1' }))).report.targets, text = JSON.stringify(encodeGuardianReport({ asOf: '2026-10-08T10:00:00.000Z', scan: 'COMPLETE', code: null, untracked: 0, targets: [seen!] }));
    const [shown] = guardianReport(JSON.parse(text))!.targets;
    expect([shown!.label, shown!.symbol]).toEqual([`CDSU\ufffd coin<b>${'x'.repeat(25)}`, 'USDC']);
    // JSON writes a control character as an escape, so there must be none of those either.
    expect(text).not.toMatch(/\\[bfnrtu]|[\u202e\u200b\u2066]/);
  });
  it('reads no other observation as a report', () => {
    const good = JSON.parse(JSON.stringify(encodeGuardianReport(report(2, true)))) as Record<string, unknown> & { t: unknown[][] };
    for (const other of [null, 1, { asset: 'ETH', priceUsd: '1' }, { assets: [] }, { kind: 'EXPRESSION', version: 1, leaves: [] }, { ...good, v: 2 }, { ...good, asOf: 'never' }, { ...good, scan: 'SOME' }, { ...good, s: null }, { ...good, s: [] }, { ...good, t: [[0, 0]] }, { ...good, t: [null] }, { ...good, p: [['c1', 'NEW_METRIC']] },
      { ...good, p: [] }, { ...good, t: [good.t[0]!.with(0, 9)] }, { ...good, t: [good.t[0]!.with(2, 4)] }, { ...good, t: [good.t[0]!.with(3, 999)] }, { ...good, t: [good.t[0]!.with(11, 'x')] }]) expect(guardianReport(other), JSON.stringify(other)?.slice(0, 80)).toBeNull();
    expect(guardianReport(good)).not.toBeNull();
  });
});

describe('what a report shows', () => {
  it('a figure without a limit, an unread one and a changed one say what they are, and a report keeps no more digits than it needs', () => {
    const w = watch(guardianOf('LENDING', { expression: tree(any('o', is('c1', 'HEALTH_FACTOR', 'LT', '1.5'), is('c2', 'LTV', 'GT', '80'), is('c3', 'BORROW_APY', 'GT', '2', { change: true }))) }));
    const free = { ...read('1000000', '2026-10-08T09:59:30.000Z', 'FLOFI_PORTFOLIO'), unbounded: 'POSITION_NO_DEBT' } as const, [seen] = w.check(observed(target(aave(), { c1: free, c2: null, c3: '4.123456789123' }))).report.targets;
    expect(seen!.readings).toEqual([{ id: 'c1', metric: 'HEALTH_FACTOR', truth: 'FALSE', value: null, code: 'POSITION_NO_DEBT', observedAt: '2026-10-08T09:59:30.000Z', source: 'FLOFI_PORTFOLIO' },
      { id: 'c2', metric: 'LTV', truth: 'UNKNOWN', value: null, code: 'POSITIONS_UNAVAILABLE', observedAt: null, source: null },
      { id: 'c3', metric: 'BORROW_APY', truth: 'FALSE', value: '4.12345678', code: null, observedAt: '2026-10-08T10:00:00.000Z', source: 'FLOFI_PORTFOLIO', from: '4.123456' }]);
    expect([seen!.truth, seen!.state]).toEqual(['UNKNOWN', 'OPEN']);
  });
});
