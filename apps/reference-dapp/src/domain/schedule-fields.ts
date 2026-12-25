// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-AUTOMATION-COMPLETE-001 (P04): when an automation repeats, as the fields a person fills in, and back. The Automations form, the Canvas card and the
 * chat's proposal hold the same fields and submit the one stored form of a schedule (`automations/schedule.ts`). Pure: no I/O; the clock is given.
 */
import { canonicalSchedule, dateOf, firstDateOn, FREQUENCIES, isoWeekday, MAX_MONTH_DAYS, MAX_TIMES, validTime, type Frequency, type ScheduleShape } from '../automations/schedule.ts';

/** What only some frequencies use. Each part keeps what was typed while another frequency is looked at. */
export type Calendar = {
  /** BIWEEKLY: the first date, `YYYY-MM-DD`; its weekday is the schedule's. */ readonly from: string;
  /** MONTHLY. */ readonly monthDay: string;
  /** CUSTOM: which days are chosen, weekdays or days of the month. */ readonly by: 'WEEK' | 'MONTH'; readonly weekdays: readonly number[]; readonly monthDays: readonly number[];
  /** CUSTOM: the times of day after the first one. */ readonly times: readonly string[];
};
export type ScheduleFields = { readonly frequency: Frequency; readonly weekday: string; readonly time: string; readonly calendar?: Calendar | undefined };
export const EMPTY_CALENDAR: Calendar = Object.freeze({ from: '', monthDay: '1', by: 'WEEK', weekdays: Object.freeze([]) as readonly number[], monthDays: Object.freeze([]) as readonly number[], times: Object.freeze([]) as readonly string[] });
export const FREQUENCY_LABEL: Readonly<Record<Frequency, string>> = Object.freeze({ DAILY: 'Every day', WEEKLY: 'Every week', BIWEEKLY: 'Every two weeks', MONTHLY: 'Every month', CUSTOM: 'Chosen days and times' });

/** The schedule of these fields. One that is not whole yet (no day chosen, no first date) is one the engine refuses, never another one. */
export function scheduleOfFields({ frequency, weekday, time, calendar: c = EMPTY_CALENDAR }: ScheduleFields): ScheduleShape {
  switch (frequency) {
    case 'DAILY': return { frequency, weekday: null, time };
    case 'WEEKLY': return { frequency, weekday: Number(weekday), time };
    case 'BIWEEKLY': { const first = dateOf(c.from); return { frequency, weekday: first ? isoWeekday(first) : Number(weekday), time, from: c.from }; }
    case 'MONTHLY': return { frequency, weekday: null, time, monthDays: [Number(c.monthDay)] };
    case 'CUSTOM': return canonicalSchedule({ frequency, weekday: null, time, times: [time, ...c.times], ...c.by === 'WEEK' ? { weekdays: c.weekdays } : { monthDays: c.monthDays } });
  }
}
/** What is still to be chosen before these fields are a schedule, as the code of its message. Null: nothing of the calendar. */
export function calendarIssue({ frequency, calendar: c = EMPTY_CALENDAR }: Pick<ScheduleFields, 'frequency' | 'calendar'>): 'AUTOMATION_DAYS_REQUIRED' | 'AUTOMATION_FIRST_DATE_REQUIRED' | 'AUTOMATION_TIME_REQUIRED' | null {
  if (frequency === 'BIWEEKLY') return dateOf(c.from) ? null : 'AUTOMATION_FIRST_DATE_REQUIRED';
  if (frequency !== 'CUSTOM') return null;
  return !(c.by === 'WEEK' ? c.weekdays : c.monthDays).length ? 'AUTOMATION_DAYS_REQUIRED' : c.times.every(validTime) ? null : 'AUTOMATION_TIME_REQUIRED';
}
/** A saved schedule as its fields. */
export function fieldsOfSchedule(s: ScheduleShape): { readonly frequency: Frequency; readonly weekday: string; readonly time: string; readonly calendar: Calendar } {
  return { frequency: s.frequency, weekday: String(s.weekday ?? 1), time: s.time, calendar: { ...EMPTY_CALENDAR, ...s.from !== undefined ? { from: s.from } : {},
    ...s.frequency === 'MONTHLY' && s.monthDays?.length ? { monthDay: String(s.monthDays[0]) } : {},
    ...s.frequency === 'CUSTOM' ? { by: s.weekdays ? 'WEEK' as const : 'MONTH' as const, weekdays: [...s.weekdays ?? []], monthDays: [...s.monthDays ?? []], times: (s.times ?? []).slice(1) } : {} } };
}
/** Another frequency, with what it needs to mean something at once: a first date on the same weekday, the weekday already chosen. */
export function withFrequency(fields: ScheduleFields, frequency: Frequency, timezone: string, now: number): Pick<ScheduleFields, 'frequency' | 'calendar'> {
  const calendar = fields.calendar ?? EMPTY_CALENDAR;
  if (frequency === 'BIWEEKLY' && !dateOf(calendar.from)) try { return { frequency, calendar: { ...calendar, from: firstDateOn(Number(fields.weekday), fields.time, timezone, now) } }; } catch { /* the time or the zone is still being written */ }
  if (frequency === 'CUSTOM' && !calendar.weekdays.length && !calendar.monthDays.length) return { frequency, calendar: { ...calendar, weekdays: [Number(fields.weekday)] } };
  return { frequency, calendar };
}
/** Days of the month as they are written ("1, 15"): null for anything that is not a list of them. */
export function monthDaysOf(text: string): readonly number[] | null {
  const parts = text.split(/[\s,;]+/).filter(Boolean), days = parts.map(Number);
  return parts.every(part => /^\d{1,2}$/.test(part)) && days.every(day => day >= 1 && day <= 31) && new Set(days).size <= MAX_MONTH_DAYS ? [...new Set(days)].sort((a, b) => a - b) : null;
}
/** A stored calendar, only when every part is one these fields can hold. */
export function readCalendar(value: unknown): Calendar | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const c = value as Record<string, unknown>, days = (list: unknown, max: number, most: number) => Array.isArray(list) && list.length <= most && new Set(list).size === list.length && list.every(day => Number.isInteger(day) && day >= 1 && day <= max);
  return typeof c.from === 'string' && (c.from === '' || dateOf(c.from)) && typeof c.monthDay === 'string' && /^([1-9]|[12][0-9]|3[01])$/.test(c.monthDay) && (c.by === 'WEEK' || c.by === 'MONTH')
    && days(c.weekdays, 7, 7) && days(c.monthDays, 31, MAX_MONTH_DAYS) && Array.isArray(c.times) && c.times.length < MAX_TIMES && c.times.every(time => time === '' || validTime(time))
    ? { from: c.from, monthDay: c.monthDay, by: c.by, weekdays: c.weekdays as number[], monthDays: c.monthDays as number[], times: c.times as string[] } : null;
}
export const isFrequency = (value: unknown): value is Frequency => (FREQUENCIES as readonly unknown[]).includes(value);
