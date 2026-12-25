// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest';
import { canonicalSchedule, continueAfter, dueAt, firstDateOn, latestSlotAtOrBefore, localToInstant, nextPriceCheck, nextSlotAfter, periodStart, sameSchedule, scheduleNotes, startsSoon, validTimeZone, zonedParts,
  type Schedule, type Slot } from './schedule.ts';

const iso = (at: number) => new Date(at).toISOString();
const t = (value: string) => Date.parse(value);
const daily = (time: string, timezone = 'Europe/Lisbon'): Schedule => ({ frequency: 'DAILY', weekday: null, time, timezone });
const weekly = (weekday: number, time: string, timezone = 'Europe/Lisbon'): Schedule => ({ frequency: 'WEEKLY', weekday, time, timezone });

describe('BUILD-AUTOMATION-001 schedules in IANA zones', () => {
  it('accepts IANA zone identifiers only', () => {
    for (const zone of ['Europe/Lisbon', 'America/Sao_Paulo', 'America/New_York', 'Asia/Tokyo', 'UTC']) expect(validTimeZone(zone), zone).toBe(true);
    for (const zone of ['+01:00', 'GMT+1', 'Mars/Olympus', '', 'europe/lisbon', 'Europe/Lisbon ', 42]) expect(validTimeZone(zone), String(zone)).toBe(false);
  });

  it('computes daily slots at the local time, keyed by the local date', () => {
    expect(nextSlotAfter(daily('09:00'), t('2026-10-08T07:59:00Z'))).toEqual({ at: t('2026-10-08T08:00:00Z'), key: '2026-10-08T09:00' });
    // The slot itself is not "after" itself: the next one is tomorrow.
    expect(nextSlotAfter(daily('09:00'), t('2026-10-08T08:00:00Z'))).toEqual({ at: t('2026-10-09T08:00:00Z'), key: '2026-10-09T09:00' });
    expect(latestSlotAtOrBefore(daily('09:00'), t('2026-10-08T08:00:00Z'))?.key).toBe('2026-10-08T09:00');
    expect(latestSlotAtOrBefore(daily('09:00'), t('2026-10-08T07:59:59Z'))?.key).toBe('2026-10-07T09:00');
    expect(nextSlotAfter(daily('18:00', 'America/Sao_Paulo'), t('2026-10-08T12:00:00Z'))).toEqual({ at: t('2026-10-08T21:00:00Z'), key: '2026-10-08T18:00' });
  });

  it('computes weekly slots on the ISO weekday (Monday = 1)', () => {
    expect(nextSlotAfter(weekly(1, '09:00'), t('2026-10-08T10:00:00Z'))).toEqual({ at: t('2026-10-12T08:00:00Z'), key: '2026-10-12T09:00' });
    expect(nextSlotAfter(weekly(7, '23:30', 'Asia/Tokyo'), t('2026-10-08T00:00:00Z'))).toEqual({ at: t('2026-10-11T14:30:00Z'), key: '2026-10-11T23:30' });
  });

  it('keeps the local time across daylight-saving changes (never a fixed UTC hour)', () => {
    // Lisbon leaves summer time on 2026-10-25: 09:00 is 08:00Z before and 09:00Z after.
    expect(iso(nextSlotAfter(daily('09:00'), t('2026-10-24T00:00:00Z')).at)).toBe('2026-10-24T08:00:00.000Z');
    expect(iso(nextSlotAfter(daily('09:00'), t('2026-10-24T12:00:00Z')).at)).toBe('2026-10-25T09:00:00.000Z');
    expect(iso(nextSlotAfter(weekly(1, '09:00'), t('2026-10-20T00:00:00Z')).at)).toBe('2026-10-26T09:00:00.000Z');
    // ...and enters it on 2026-03-29.
    expect(iso(nextSlotAfter(daily('09:00'), t('2026-03-28T12:00:00Z')).at)).toBe('2026-03-29T08:00:00.000Z');
    expect(iso(nextSlotAfter(daily('09:00', 'America/New_York'), t('2026-03-07T20:00:00Z')).at)).toBe('2026-03-08T13:00:00.000Z');
  });

  it('runs a local time that does not exist one gap later, and an ambiguous one at its first occurrence', () => {
    // New York, 2026-03-08: 02:00 → 03:00. 02:30 does not exist and runs at 03:30 EDT (07:30Z).
    const gap = nextSlotAfter(daily('02:30', 'America/New_York'), t('2026-03-08T00:00:00Z'));
    expect(gap).toEqual({ at: t('2026-03-08T07:30:00Z'), key: '2026-03-08T02:30' });
    expect(zonedParts(gap.at, 'America/New_York')).toMatchObject({ hour: 3, minute: 30 });
    // New York, 2026-11-01: 01:30 happens twice; the first (EDT, 05:30Z) is the slot, once.
    expect(nextSlotAfter(daily('01:30', 'America/New_York'), t('2026-11-01T00:00:00Z'))).toEqual({ at: t('2026-11-01T05:30:00Z'), key: '2026-11-01T01:30' });
    expect(nextSlotAfter(daily('01:30', 'America/New_York'), t('2026-11-01T05:30:00Z')).key).toBe('2026-11-02T01:30');
    // Lisbon, 2026-10-25: 01:30 happens at 00:30Z (WEST) and 01:30Z (WET); 2026-03-29: 01:30 does not exist (→ 02:30 WEST, 01:30Z).
    expect(iso(localToInstant({ year: 2026, month: 10, day: 25 }, 1, 30, 'Europe/Lisbon'))).toBe('2026-10-25T00:30:00.000Z');
    expect(iso(localToInstant({ year: 2026, month: 3, day: 29 }, 1, 30, 'Europe/Lisbon'))).toBe('2026-03-29T01:30:00.000Z');
  });

  it('applies the LATEST_WITHIN_GRACE missed-run policy: one proposal at most, never a backlog', () => {
    const s = daily('09:00'), since = t('2026-10-01T08:00:00Z');
    // A week down, back 30 minutes after today's slot: today's slot is proposed, the six before it are reported as missed.
    expect(dueAt(s, since, t('2026-10-08T08:30:00Z'))).toEqual({ kind: 'DUE', slot: { at: t('2026-10-08T08:00:00Z'), key: '2026-10-08T09:00' }, missed: 6,
      next: { at: t('2026-10-09T08:00:00Z'), key: '2026-10-09T09:00' } });
    // Back eight hours after today's slot (past the six-hour grace): nothing is proposed; all seven are missed.
    expect(dueAt(s, since, t('2026-10-08T16:00:00Z'))).toMatchObject({ kind: 'MISSED', missed: 7, next: { key: '2026-10-09T09:00' } });
    // Ten missed weekly purchases are never ten proposals.
    const w = weekly(1, '09:00'), down = dueAt(w, t('2026-08-03T08:00:00Z'), t('2026-10-12T08:05:00Z'));
    expect(down).toMatchObject({ kind: 'DUE', missed: 9, slot: { key: '2026-10-12T09:00' } });
    // Nothing new since the last handled slot.
    expect(dueAt(s, t('2026-10-08T08:00:00Z'), t('2026-10-08T12:00:00Z'))).toEqual({ kind: 'NOT_DUE', next: { at: t('2026-10-09T08:00:00Z'), key: '2026-10-09T09:00' } });
  });

  it('starts local periods at local midnight (day, ISO week, month)', () => {
    expect(iso(periodStart('DAY', t('2026-10-08T23:30:00Z'), 'Europe/Lisbon'))).toBe('2026-10-08T23:00:00.000Z');
    expect(iso(periodStart('WEEK', t('2026-10-08T12:00:00Z'), 'Europe/Lisbon'))).toBe('2026-10-04T23:00:00.000Z');
    expect(iso(periodStart('MONTH', t('2026-10-08T12:00:00Z'), 'America/Sao_Paulo'))).toBe('2026-10-01T03:00:00.000Z');
    expect(iso(periodStart('WEEK', t('2026-10-26T12:00:00Z'), 'Europe/Lisbon'))).toBe('2026-10-26T00:00:00.000Z');
  });

  it('aligns price checks to the minute grid and bounds the cadence', () => {
    expect(iso(nextPriceCheck(t('2026-10-08T10:07:30Z'), 15))).toBe('2026-10-08T10:15:00.000Z');
    expect(iso(nextPriceCheck(t('2026-10-08T10:15:00Z'), 15))).toBe('2026-10-08T10:30:00.000Z');
    expect(() => nextPriceCheck(0, 1)).toThrow('AUTOMATION_CADENCE_INVALID');
    expect(() => nextPriceCheck(0, 1441)).toThrow('AUTOMATION_CADENCE_INVALID');
  });

  it('refuses malformed schedules', () => {
    for (const bad of [{ ...daily('9:00') }, { ...daily('24:00') }, { ...weekly(0, '09:00') }, { ...weekly(8, '09:00') }, { ...daily('09:00'), weekday: 1 },
      { ...daily('09:00', 'Nowhere/Land') }] as Schedule[]) expect(() => nextSlotAfter(bad, 0)).toThrow('AUTOMATION_SCHEDULE_INVALID');
  });
});

describe('BUILD-FLOFI-AUTOMATION-COMPLETE-001 calendars', () => {
  const zone = 'America/Sao_Paulo';
  const monthly = (day: number, time = '09:00', timezone = zone): Schedule => ({ frequency: 'MONTHLY', weekday: null, time, timezone, monthDays: [day] });
  const every2 = (from: string, weekday: number, time = '09:00', timezone = zone): Schedule => ({ frequency: 'BIWEEKLY', weekday, time, timezone, from });
  const custom = (parts: Partial<Schedule>): Schedule => ({ frequency: 'CUSTOM', weekday: null, time: parts.times?.[0] ?? '09:00', timezone: zone, times: ['09:00'], ...parts });
  /** The keys of every run from `from`, one after another. */
  const run = (schedule: Schedule, from: string, count: number) => { const keys: string[] = []; for (let at = t(from); keys.length < count;) { const slot = nextSlotAfter(schedule, at); keys.push(slot.key); at = slot.at; } return keys; };

  it('runs a monthly schedule once in every month, on the last day of a month that is too short', () => {
    expect(run(monthly(31), '2027-01-01T00:00:00Z', 6)).toEqual(['2027-01-31T09:00', '2027-02-28T09:00', '2027-03-31T09:00', '2027-04-30T09:00', '2027-05-31T09:00', '2027-06-30T09:00']);
    // A leap year has its own last day of February.
    expect(run(monthly(30), '2028-01-31T12:00:00Z', 2)).toEqual(['2028-02-29T09:00', '2028-03-30T09:00']);
    expect(run(monthly(5), '2026-12-05T12:00:00Z', 2)).toEqual(['2027-01-05T09:00', '2027-02-05T09:00']);
    // 09:00 in São Paulo is 12:00Z, and the slot of a day is found from both sides of it.
    expect(nextSlotAfter(monthly(5), t('2027-01-05T11:59:59Z')).at).toBe(t('2027-01-05T12:00:00Z'));
    expect(latestSlotAtOrBefore(monthly(31), t('2027-03-30T00:00:00Z'))?.key).toBe('2027-02-28T09:00');
  });

  it('runs every two weeks from its first date, and never before it', () => {
    expect(run(every2('2027-01-08', 5), '2026-12-25T00:00:00Z', 4)).toEqual(['2027-01-08T09:00', '2027-01-22T09:00', '2027-02-05T09:00', '2027-02-19T09:00']);
    // The weeks between are not skipped runs, and a first date far ahead is still found.
    expect(latestSlotAtOrBefore(every2('2027-01-08', 5), t('2027-01-20T00:00:00Z'))?.key).toBe('2027-01-08T09:00');
    expect(latestSlotAtOrBefore(every2('2027-01-08', 5), t('2027-01-07T00:00:00Z'))).toBeNull();
    expect(nextSlotAfter(every2('2027-09-03', 5), t('2026-12-25T00:00:00Z')).key).toBe('2027-09-03T09:00');
    // Years later it still counts from the same date.
    expect(nextSlotAfter(every2('2027-01-08', 5), t('2028-12-25T00:00:00Z')).key).toBe('2029-01-05T09:00');
    expect(dueAt(every2('2027-01-08', 5), t('2026-12-25T00:00:00Z'), t('2027-01-08T12:01:00Z'))).toMatchObject({ kind: 'DUE', missed: 0, slot: { key: '2027-01-08T09:00' }, next: { key: '2027-01-22T09:00' } });
  });

  it('runs chosen weekdays, days of the month and times', () => {
    expect(run(custom({ weekdays: [1, 3, 5], times: ['09:00', '18:30'] }), '2026-12-25T00:00:00Z', 5)).toEqual(['2026-12-25T09:00', '2026-12-25T18:30', '2026-12-28T09:00', '2026-12-28T18:30', '2026-12-30T09:00']);
    expect(run(custom({ monthDays: [1, 15] }), '2026-12-25T00:00:00Z', 3)).toEqual(['2027-01-01T09:00', '2027-01-15T09:00', '2027-02-01T09:00']);
    // Two days that become the same date are one run, not two.
    expect(run(custom({ monthDays: [30, 31] }), '2027-02-01T00:00:00Z', 3)).toEqual(['2027-02-28T09:00', '2027-03-30T09:00', '2027-03-31T09:00']);
    // Each time of a day is a slot of its own, with its own key; what was missed in between is counted, never proposed.
    const twice = custom({ weekdays: [5], times: ['09:00', '12:00'] });
    expect(dueAt(twice, t('2026-12-24T00:00:00Z'), t('2026-12-25T15:05:00Z'))).toMatchObject({ kind: 'DUE', missed: 1, slot: { key: '2026-12-25T12:00' }, next: { key: '2027-01-01T09:00' } });
  });

  it('makes one slot of two times a clock change turns into the same instant', () => {
    // New York, 2026-03-08: 02:30 does not exist and runs at 03:30, which is a time of this schedule too.
    const both: Schedule = { frequency: 'CUSTOM', weekday: null, time: '02:30', times: ['02:30', '03:30'], weekdays: [6, 7], timezone: 'America/New_York' };
    expect(run(both, '2026-03-08T00:00:00Z', 2)).toEqual(['2026-03-08T03:30', '2026-03-14T02:30']);
    expect(latestSlotAtOrBefore(both, t('2026-03-08T08:00:00Z'))?.key).toBe('2026-03-08T03:30');
  });

  it('says what it does with a date or a time that does not exist', () => {
    const now = t('2026-12-25T00:00:00Z');
    expect(scheduleNotes(monthly(31), now)).toEqual([{ kind: 'MONTH_END', day: 31 }]);
    expect(scheduleNotes(monthly(28), now)).toEqual([]);
    expect(scheduleNotes(daily('02:30', 'America/New_York'), now)).toEqual([{ kind: 'CLOCK_GAP', date: '2027-03-14', runs: '03:30' }]);
    // The hour is skipped on a Sunday, when this one does not run.
    expect(scheduleNotes(weekly(1, '02:30', 'America/New_York'), now)).toEqual([]);
    expect(scheduleNotes(daily('09:00', 'America/New_York'), now)).toEqual([]);
  });

  it('keeps one stored form for one meaning', () => {
    const shape = { frequency: 'CUSTOM', weekday: null, time: '18:00', timezone: zone } as const;
    expect(canonicalSchedule({ ...shape, times: ['18:00', '09:00', '09:00'], weekdays: [5, 1, 5] })).toEqual({ ...shape, time: '09:00', times: ['09:00', '18:00'], weekdays: [1, 5] });
    expect(canonicalSchedule({ ...shape, times: ['18:00'], weekdays: [7, 6, 5, 4, 3, 2, 1] })).toEqual({ frequency: 'DAILY', weekday: null, time: '18:00', timezone: zone });
    expect(canonicalSchedule({ ...shape, times: ['18:00'], weekdays: [2] })).toEqual({ frequency: 'WEEKLY', weekday: 2, time: '18:00', timezone: zone });
    expect(canonicalSchedule({ ...shape, times: ['18:00'], monthDays: [31] })).toEqual({ ...monthly(31), time: '18:00' });
    // A stored daily or weekly schedule is untouched.
    const plain = daily('09:00');
    expect(canonicalSchedule(plain)).toBe(plain);
    expect(sameSchedule(custom({ weekdays: [1, 2] }), { ...custom({ weekdays: [1, 2] }), timezone: 'UTC' } as Schedule)).toBe(true);
    expect(sameSchedule(monthly(1), monthly(2))).toBe(false);
  });

  it('refuses a calendar that says two things, nothing, or a date that does not exist', () => {
    for (const bad of [{ ...monthly(0) }, { ...monthly(32) }, { ...monthly(5), monthDays: [5, 6] }, { ...monthly(5), weekday: 1 }, { ...monthly(5), times: ['09:00'] }, { ...daily('09:00'), monthDays: [1] },
      every2('2027-02-30', 2), every2('2027-01-08', 4), { ...every2('2027-01-08', 5), from: undefined }, { ...every2('2027-01-08', 5), from: '2027-1-8' },
      custom({}), custom({ weekdays: [1], monthDays: [1] }), custom({ weekdays: [] }), custom({ weekdays: [2, 1] }), custom({ weekdays: [1, 1] }), custom({ weekdays: [1], times: [] }),
      custom({ weekdays: [1], times: ['18:00', '09:00'] }), { ...custom({ weekdays: [1], times: ['09:00', '18:00'] }), time: '18:00' }, custom({ weekdays: [1], times: ['9:00'] }),
      custom({ weekdays: [1], times: ['01:00', '02:00', '03:00', '04:00', '05:00', '06:00', '07:00'] }), { ...daily('09:00'), frequency: 'YEARLY' }] as unknown as Schedule[])
      expect(() => nextSlotAfter(bad, 0), JSON.stringify(bad)).toThrow('AUTOMATION_SCHEDULE_INVALID');
    expect(startsSoon(every2('2028-01-07', 5), t('2026-12-25T00:00:00Z'))).toBe(false);
    expect(startsSoon(every2('2027-12-24', 5), t('2026-12-25T00:00:00Z'))).toBe(true);
    expect(firstDateOn(5, '09:00', zone, t('2026-12-25T11:59:00Z'))).toBe('2026-12-25');
    expect(firstDateOn(5, '09:00', zone, t('2026-12-25T12:00:00Z'))).toBe('2027-01-01');
  });

  it('leaves each proposal time to be signed: two times of a day are half an hour apart, also across midnight', () => {
    const days = { weekdays: [1, 2, 3, 4, 5, 6, 7] };
    for (const times of [['09:00', '09:01'], ['09:00', '09:29'], ['00:10', '12:00', '23:50']]) expect(() => nextSlotAfter({ ...custom({ ...days, times }), time: times[0]! }, 0), times.join()).toThrow('AUTOMATION_TIMES_TOO_CLOSE');
    for (const times of [['09:00', '09:30'], ['00:10', '23:40']]) expect(nextSlotAfter({ ...custom({ ...days, times }), time: times[0]! }, 0).at).toBeGreaterThan(0);
  });
  it('keeps every run in the order it happens where the clocks change across midnight', () => {
    // Nuuk, 28 to 29 March 2026: 23:30 of Saturday does not exist and runs one gap later, after 00:15 of Sunday.
    const nuuk: Schedule = { ...custom({ weekdays: [1, 2, 3, 4, 5, 6, 7], times: ['00:15', '23:30'] }), time: '00:15', timezone: validTimeZone('America/Nuuk') ? 'America/Nuuk' : 'America/Godthab' }, from = t('2026-03-28T12:00:00Z'), seen: Slot[] = [];
    for (let at = from; seen.length < 4; at = seen.at(-1)!.at) seen.push(nextSlotAfter(nuuk, at));
    expect(seen.map(slot => slot.at)).toEqual([...seen.map(slot => slot.at)].sort((a, b) => a - b)); expect(new Set(seen.map(slot => slot.key)).size).toBe(4);
    for (const slot of seen) expect(latestSlotAtOrBefore(nuuk, slot.at)).toEqual(slot);
    expect(dueAt(nuuk, from, seen[1]!.at)).toMatchObject({ kind: 'DUE', slot: seen[1], missed: 1 });
  });
  it('never runs a second time in the period an owner already took up', () => {
    const next = (previous: Schedule, schedule: Schedule, taken: string | null, now: string) => dueAt(schedule, continueAfter(previous, schedule, taken === null ? null : t(taken), t(now)), t(now)).next.key;
    // Rent paid on the 5th and moved to the 10th on the 6th: next month, not four days later.
    expect(next(monthly(5), monthly(10), '2027-01-05T12:00:00Z', '2027-01-06T12:00:00Z')).toBe('2027-02-10T09:00');
    expect(next(monthly(5), monthly(10), null, '2027-01-06T12:00:00Z')).toBe('2027-01-10T09:00');
    expect(next(monthly(5), monthly(10), '2026-12-05T12:00:00Z', '2027-01-03T12:00:00Z')).toBe('2027-01-10T09:00');
    // Daily and weekly: tomorrow, and next week.
    expect(next(daily('09:00', zone), daily('18:00', zone), '2027-01-06T12:00:00Z', '2027-01-06T13:00:00Z')).toBe('2027-01-07T18:00');
    expect(next(weekly(1, '09:00', zone), weekly(5, '09:00', zone), '2027-01-04T12:00:00Z', '2027-01-05T13:00:00Z')).toBe('2027-01-15T09:00');
    // A weekly run stands for its week, not for the month of the schedule that follows it, and the other way round.
    expect(next(weekly(1, '09:00', zone), monthly(20), '2027-01-04T12:00:00Z', '2027-01-05T13:00:00Z')).toBe('2027-01-20T09:00');
    expect(next(monthly(5), weekly(5, '09:00', zone), '2027-01-05T12:00:00Z', '2027-01-06T13:00:00Z')).toBe('2027-01-15T09:00');
    // Several runs a day repeat nothing: the next one is the next one.
    expect(next(custom({ weekdays: [1, 2, 3, 4, 5, 6, 7], times: ['09:00', '12:00'] }), custom({ weekdays: [1, 2, 3, 4, 5, 6, 7], times: ['09:00', '15:00'] }), '2027-01-06T12:00:00Z', '2027-01-06T13:00:00Z')).toBe('2027-01-06T15:00');
    // The day and the month of a run are the ones on the clock it was made by, whatever clock the schedule has now.
    const lisbon = (day: number, time = '09:00'): Schedule => ({ ...monthly(day), time, timezone: 'Europe/Lisbon' });
    expect(next({ ...monthly(31), time: '22:00' }, { ...lisbon(31), time: '22:00' }, '2027-02-01T01:00:00Z', '2027-02-02T12:00:00Z')).toBe('2027-02-28T22:00');
    expect(next(lisbon(1, '01:00'), monthly(10), '2027-02-01T01:00:00Z', '2027-02-02T12:00:00Z')).toBe('2027-03-10T09:00');
    // Made under a schedule that is gone: it counts in the new one's own period.
    expect(dueAt(monthly(10), continueAfter(null, monthly(10), t('2027-01-05T12:00:00Z'), t('2027-01-06T12:00:00Z')), t('2027-01-06T12:00:00Z')).next.key).toBe('2027-02-10T09:00');
    // The cursor ahead of now is itself handled: at the skipped time nothing is due.
    const cursor = continueAfter(monthly(5), monthly(10), t('2027-01-05T12:00:00Z'), t('2027-01-06T12:00:00Z'));
    expect(dueAt(monthly(10), cursor, t('2027-01-10T12:00:00Z'))).toMatchObject({ kind: 'NOT_DUE', next: { key: '2027-02-10T09:00' } });
    expect(dueAt(monthly(10), cursor, t('2027-02-10T12:01:00Z'))).toMatchObject({ kind: 'DUE', missed: 0, slot: { key: '2027-02-10T09:00' } });
  });
});
