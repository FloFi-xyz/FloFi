// SPDX-License-Identifier: AGPL-3.0-only
// BUILD-FLOFI-AUTOMATION-COMPLETE-001 (P04): the fields of a schedule on the form, the Canvas and the chat's card say exactly the stored one, both ways.
import { describe, expect, it } from 'vitest';
import { assertSchedule, type ScheduleShape } from '../automations/schedule';
import { calendarIssue, EMPTY_CALENDAR, fieldsOfSchedule, monthDaysOf, readCalendar, scheduleOfFields, withFrequency } from './schedule-fields';

const NOW = Date.parse('2026-12-25T12:00:00Z');
const SAVED: readonly ScheduleShape[] = [{ frequency: 'DAILY', weekday: null, time: '07:30' }, { frequency: 'WEEKLY', weekday: 5, time: '09:00' }, { frequency: 'BIWEEKLY', weekday: 1, time: '09:00', from: '2027-01-04' },
  { frequency: 'MONTHLY', weekday: null, time: '10:00', monthDays: [31] }, { frequency: 'CUSTOM', weekday: null, time: '09:00', times: ['09:00', '18:00'], weekdays: [1, 3, 5] }, { frequency: 'CUSTOM', weekday: null, time: '09:00', times: ['09:00'], monthDays: [1, 15] }];

describe('the fields of a schedule', () => {
  it('a saved schedule comes back from its own fields unchanged, whatever its frequency', () => {
    for (const schedule of SAVED) { expect(scheduleOfFields(fieldsOfSchedule(schedule)), schedule.frequency).toEqual(schedule); expect(readCalendar(JSON.parse(JSON.stringify(fieldsOfSchedule(schedule).calendar)))).toEqual(fieldsOfSchedule(schedule).calendar); }
  });
  it('the weekday of every two weeks is the one of its first date, never the one left in another field', () => {
    expect(scheduleOfFields({ frequency: 'BIWEEKLY', weekday: '5', time: '09:00', calendar: { ...EMPTY_CALENDAR, from: '2027-01-04' } })).toEqual({ frequency: 'BIWEEKLY', weekday: 1, time: '09:00', from: '2027-01-04' });
  });
  it('a schedule that is not whole is one the engine refuses, never another schedule', () => {
    for (const fields of [{ frequency: 'BIWEEKLY' as const, weekday: '1', time: '09:00' }, { frequency: 'CUSTOM' as const, weekday: '1', time: '09:00' }, { frequency: 'CUSTOM' as const, weekday: '1', time: '09:00', calendar: { ...EMPTY_CALENDAR, by: 'MONTH' as const } }])
      expect(() => assertSchedule({ ...scheduleOfFields(fields), timezone: 'UTC' }), JSON.stringify(fields)).toThrow();
  });
  it('changing the frequency starts from the weekday already chosen and keeps what was typed for the other ones', () => {
    const weekly = { frequency: 'WEEKLY' as const, weekday: '3', time: '09:00', calendar: { ...EMPTY_CALENDAR, monthDay: '20' } };
    // The next Wednesday after Friday 25 December 2026.
    expect(withFrequency(weekly, 'BIWEEKLY', 'UTC', NOW)).toEqual({ frequency: 'BIWEEKLY', calendar: { ...EMPTY_CALENDAR, monthDay: '20', from: '2026-12-30' } });
    expect(withFrequency(weekly, 'CUSTOM', 'UTC', NOW).calendar).toMatchObject({ by: 'WEEK', weekdays: [3], monthDay: '20' }); expect(withFrequency(weekly, 'MONTHLY', 'UTC', NOW).calendar!.monthDay).toBe('20');
  });
  it('names what is still to be chosen, and keeps a time that was cleared for whoever goes on writing it', () => {
    const custom = (patch: object) => calendarIssue({ frequency: 'CUSTOM', calendar: { ...EMPTY_CALENDAR, ...patch } });
    expect([custom({}), custom({ by: 'MONTH' }), custom({ weekdays: [1], times: [''] }), custom({ weekdays: [1], times: ['18:00'] })]).toEqual(['AUTOMATION_DAYS_REQUIRED', 'AUTOMATION_DAYS_REQUIRED', 'AUTOMATION_TIME_REQUIRED', null]);
    expect(calendarIssue({ frequency: 'BIWEEKLY' })).toBe('AUTOMATION_FIRST_DATE_REQUIRED'); expect(calendarIssue({ frequency: 'DAILY' })).toBeNull(); expect(readCalendar({ ...EMPTY_CALENDAR, times: ['18:00', ''] })).toMatchObject({ times: ['18:00', ''] });
  });
  it('days of the month are read as a list of them or not at all', () => {
    expect(monthDaysOf('15, 1')).toEqual([1, 15]); expect(monthDaysOf('1 15;31')).toEqual([1, 15, 31]); expect(monthDaysOf('')).toEqual([]);
    for (const text of ['0', '32', '1-15', 'primeiro', '1.5']) expect(monthDaysOf(text), text).toBeNull();
    for (const bad of [null, [], { ...EMPTY_CALENDAR, monthDay: '32' }, { ...EMPTY_CALENDAR, weekdays: [8] }, { ...EMPTY_CALENDAR, times: ['25:00'] }, { ...EMPTY_CALENDAR, from: '2027-02-30' }]) expect(readCalendar(bad)).toBeNull();
  });
});
