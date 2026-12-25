// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-AUTOMATION-001: schedules in IANA time zones — pure, deterministic, no clock of its own.
 *
 * A schedule is a local wall-clock time (`HH:MM`) every day, or on one ISO weekday (1 = Monday … 7 = Sunday), in a named IANA zone.
 *
 * BUILD-FLOFI-AUTOMATION-COMPLETE-001 (additive; a DAILY or WEEKLY schedule keeps exactly its former shape and slots):
 *
 *   BIWEEKLY   every 14 days, on the weekday of its first date (`from`, a local calendar date), never before it
 *   MONTHLY    one day of every month (`monthDays: [n]`)
 *   CUSTOM     several weekdays or several days of the month, at one or more times of day (`times`; `time` is the first of them)
 *
 * A day a month does not have is that month's last day (31 → 30 April, 28 or 29 February), once, also when two of its days become the same date.
 * Every slot is computed from the zone's own rules for that local date, never stored as a fixed UTC hour, so daylight-saving changes
 * move the UTC instant and keep the local time. Ambiguous and missing local times follow the `compatible` rule (as in Temporal):
 *
 *   overlap (clocks go back, the local time happens twice)   the EARLIER instant
 *   gap (clocks go forward, the local time does not exist)    shifted forward by the gap (02:30 → 03:30 in a one-hour gap)
 *
 * A slot's identity is its LOGICAL local date and configured time (`2026-10-12T09:00`), not its instant: one slot per local date and time,
 * stable across retries, replicas and DST, which is what makes "at most one occurrence per slot" enforceable by a unique key. Two times of
 * one day that a gap turns into the same instant are one slot (the later configured time).
 *
 * Missed runs (`LATEST_WITHIN_GRACE`): after downtime only the most recent due slot may still produce a proposal, and only within
 * `MISSED_RUN_GRACE_MS` of its time; every earlier slot is reported as missed and is never proposed.
 */

export const FREQUENCIES = ['DAILY', 'WEEKLY', 'BIWEEKLY', 'MONTHLY', 'CUSTOM'] as const;
export type Frequency = (typeof FREQUENCIES)[number];
/** When a rule repeats, without its zone. The optional parts belong to one frequency each (`assertSchedule`) and are absent everywhere else. */
export type ScheduleShape = {
  readonly frequency: Frequency; readonly weekday: number | null; readonly time: string;
  /** BIWEEKLY: the local date of the first run, `YYYY-MM-DD`. */ readonly from?: string;
  /** MONTHLY: one day. CUSTOM: the days of the month, instead of `weekdays`. */ readonly monthDays?: readonly number[];
  /** CUSTOM: ISO weekdays, instead of `monthDays`. */ readonly weekdays?: readonly number[];
  /** CUSTOM: every time of day it runs, in order. */ readonly times?: readonly string[];
};
export type Schedule = ScheduleShape & { readonly timezone: string };
/** At most how many times a day, and days of the month, a CUSTOM schedule names. */
export const MAX_TIMES = 6, MAX_MONTH_DAYS = 12, /** Minutes between two times of one day. */ MIN_BETWEEN_RUNS = 30;
export type Slot = { readonly at: number; readonly key: string };
export type LocalDate = { readonly year: number; readonly month: number; readonly day: number };

export const MISSED_RUN_GRACE_MS = 6 * 3_600_000;
const DAY_MS = 86_400_000;
const TIME = /^([01][0-9]|2[0-3]):([0-5][0-9])$/;
/** More days than two runs of any schedule can be apart (a month), on either side of a day that a zone moves. */
const SEARCH_DAYS = 33;
/** How far ahead the first run of a BIWEEKLY schedule may be. */
const MAX_FROM_DAYS = 366;

let zones: ReadonlySet<string> | null = null;
/** The IANA zone identifiers this runtime knows (plus `UTC`): anything else, an abbreviation or an offset string, is refused. */
export function validTimeZone(value: unknown): value is string {
  if (typeof value !== 'string' || value.length < 1 || value.length > 64) return false;
  // The list names each zone once, and UTC under neither of its names.
  zones ??= new Set([...Intl.supportedValuesOf('timeZone'), 'UTC', 'Etc/UTC']);
  if (!zones.has(value)) return false;
  try { new Intl.DateTimeFormat('en-US', { timeZone: value }); return true; } catch { return false; }
}
export const validTime = (value: unknown): value is string => typeof value === 'string' && TIME.test(value);

const formatters = new Map<string, Intl.DateTimeFormat>();
function formatter(timezone: string): Intl.DateTimeFormat {
  let f = formatters.get(timezone);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', { timeZone: timezone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit',
      minute: '2-digit', second: '2-digit' });
    formatters.set(timezone, f);
  }
  return f;
}
export type LocalParts = LocalDate & { readonly hour: number; readonly minute: number; readonly second: number };
/** The wall-clock reading of an instant in a zone. */
export function zonedParts(at: number, timezone: string): LocalParts {
  const parts: Record<string, number> = {};
  for (const p of formatter(timezone).formatToParts(new Date(at))) if (p.type !== 'literal') parts[p.type] = Number(p.value);
  return { year: parts.year!, month: parts.month!, day: parts.day!, hour: parts.hour! % 24, minute: parts.minute!, second: parts.second! };
}
/** The zone's offset from UTC at an instant, in milliseconds (wall clock − UTC). */
export function zoneOffsetMs(at: number, timezone: string): number {
  const p = zonedParts(at, timezone), whole = Math.floor(at / 1000) * 1000;
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - whole;
}

/** The instant a local wall time names in a zone, with the `compatible` rule for overlaps (earlier) and gaps (shifted forward). */
export function localToInstant(date: LocalDate, hour: number, minute: number, timezone: string): number {
  const wall = Date.UTC(date.year, date.month - 1, date.day, hour, minute);
  const before = zoneOffsetMs(wall - DAY_MS, timezone), after = zoneOffsetMs(wall + DAY_MS, timezone);
  const valid = [...new Set([before, after, zoneOffsetMs(wall, timezone)])].map(offset => wall - offset)
    .filter(at => zoneOffsetMs(at, timezone) === wall - at).sort((a, b) => a - b);
  if (valid.length) return valid[0]!;
  // A gap: read the wall time with the offset in force before it, which lands after the transition by the gap's length.
  return wall - Math.min(before, after);
}

export const addDays = (date: LocalDate, days: number): LocalDate => {
  const d = new Date(Date.UTC(date.year, date.month - 1, date.day + days));
  return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate() };
};
/** ISO weekday of a calendar date: 1 = Monday … 7 = Sunday. */
export const isoWeekday = (date: LocalDate) => ((new Date(Date.UTC(date.year, date.month - 1, date.day)).getUTCDay() + 6) % 7) + 1;
const pad = (n: number, width = 2) => String(n).padStart(width, '0');
export const dateKey = (date: LocalDate) => `${pad(date.year, 4)}-${pad(date.month)}-${pad(date.day)}`;

const DATE = /^([0-9]{4})-([0-9]{2})-([0-9]{2})$/;
/** A real calendar date from `YYYY-MM-DD`, or null. */
export function dateOf(value: unknown): LocalDate | null {
  const m = typeof value === 'string' ? DATE.exec(value) : null;
  if (!m) return null;
  const date = { year: Number(m[1]), month: Number(m[2]), day: Number(m[3]) };
  return dateKey(addDays(date, 0)) === value ? date : null;
}
const dayNumber = (date: LocalDate) => Math.round(Date.UTC(date.year, date.month - 1, date.day) / DAY_MS);
const lastDay = (date: LocalDate) => new Date(Date.UTC(date.year, date.month, 0)).getUTCDate();

/** Whether the schedule runs on this local date. */
function runsOn(schedule: Schedule, date: LocalDate): boolean {
  switch (schedule.frequency) {
    case 'DAILY': return true;
    case 'WEEKLY': return isoWeekday(date) === schedule.weekday;
    case 'BIWEEKLY': { const days = dayNumber(date) - dayNumber(dateOf(schedule.from)!); return days >= 0 && days % 14 === 0; }
    case 'MONTHLY': case 'CUSTOM': return schedule.weekdays ? schedule.weekdays.includes(isoWeekday(date))
      : schedule.monthDays!.some(day => day === date.day || day > date.day && date.day === lastDay(date));
  }
}
/** The slots of one local date, in the order they happen. */
function slotsOn(schedule: Schedule, date: LocalDate): readonly Slot[] {
  if (!runsOn(schedule, date)) return [];
  const slots = (schedule.times ?? [schedule.time]).map(time => {
    const [, h, m] = TIME.exec(time)!;
    return { at: localToInstant(date, Number(h), Number(m), schedule.timezone), key: `${dateKey(date)}T${time}` };
  });
  if (slots.length === 1) return slots;
  slots.sort((a, b) => a.at - b.at || (a.key < b.key ? -1 : 1));
  return slots.filter((slot, i) => slots[i + 1]?.at !== slot.at);
}
const ascending = (values: readonly unknown[], valid: (value: unknown) => boolean, max: number) => values.length >= 1 && values.length <= max
  && values.every((value, i) => valid(value) && (i === 0 || (values[i - 1] as number | string) < (value as number | string)));
const whole = (from: number, to: number) => (value: unknown): boolean => Number.isInteger(value) && (value as number) >= from && (value as number) <= to;
/** Throws `AUTOMATION_SCHEDULE_INVALID` for anything that is not a well-formed schedule. */
export function assertSchedule(schedule: Schedule): void {
  const { frequency, weekday, time, timezone, from, monthDays, weekdays, times } = schedule, weekdayOf = whole(1, 7);
  const only = (...parts: readonly unknown[]) => [from, monthDays, weekdays, times].every(part => part === undefined || parts.includes(part));
  const valid = validTime(time) && validTimeZone(timezone) && (frequency === 'DAILY' ? weekday === null && only()
    : frequency === 'WEEKLY' ? weekdayOf(weekday) && only()
    : frequency === 'BIWEEKLY' ? weekdayOf(weekday) && only(from) && dateOf(from) !== null && isoWeekday(dateOf(from)!) === weekday
    : frequency === 'MONTHLY' ? weekday === null && Array.isArray(monthDays) && only(monthDays) && ascending(monthDays, whole(1, 31), 1)
    : frequency === 'CUSTOM' && weekday === null && from === undefined && Array.isArray(times) && ascending(times, validTime, MAX_TIMES) && times[0] === time
      && (weekdays === undefined) !== (monthDays === undefined)
      && (Array.isArray(weekdays) ? ascending(weekdays, weekdayOf, 7) : Array.isArray(monthDays) && ascending(monthDays, whole(1, 31), MAX_MONTH_DAYS)));
  if (!valid) throw new Error('AUTOMATION_SCHEDULE_INVALID');
  // A proposal waits only until the next run: two that nearly touch leave the first one no time to be reviewed and signed. The last time of a day is beside the first of the next.
  const minutes = (times ?? []).map(value => Number(value.slice(0, 2)) * 60 + Number(value.slice(3)));
  if (minutes.length > 1 && minutes.some((at, i) => (i ? at - minutes[i - 1]! : at + 1_440 - minutes.at(-1)!) < MIN_BETWEEN_RUNS)) throw new Error('AUTOMATION_TIMES_TOO_CLOSE');
}
/**
 * One meaning has one stored form: lists are ordered and each value is kept once, and a CUSTOM schedule that is only every day, one weekday or one day of the
 * month at one time is that schedule. A schedule that needs none of this is returned as it was, with no part it did not have.
 */
export function canonicalSchedule<T extends ScheduleShape>(schedule: T): T {
  if (schedule.frequency !== 'CUSTOM' || !Array.isArray(schedule.times)) return schedule;
  const order = <V extends number | string>(values: readonly V[]): V[] => [...new Set(values)].sort((a, b) => a < b ? -1 : a > b ? 1 : 0);
  const { from: _from, monthDays, weekdays, times: said, ...rest } = schedule, times = order(said as readonly string[]), time = times[0] ?? schedule.time; void _from;
  const days = Array.isArray(weekdays) ? order(weekdays as readonly number[]) : null, dates = Array.isArray(monthDays) ? order(monthDays as readonly number[]) : null;
  if (times.length === 1 && !dates && days?.length === 7) return { ...rest, frequency: 'DAILY', weekday: null, time } as unknown as T;
  if (times.length === 1 && !dates && days?.length === 1) return { ...rest, frequency: 'WEEKLY', weekday: days[0]!, time } as unknown as T;
  if (times.length === 1 && !days && dates?.length === 1) return { ...rest, frequency: 'MONTHLY', weekday: null, time, monthDays: dates } as unknown as T;
  return { ...rest, time, times, ...days ? { weekdays: days } : {}, ...dates ? { monthDays: dates } : {} } as unknown as T;
}
/** The parts of a schedule an owner chooses, without its zone and with nothing else a stored or sent object may carry. */
export const scheduleShape = ({ frequency, weekday, time, from, monthDays, weekdays, times }: ScheduleShape): ScheduleShape => ({ frequency, weekday, time,
  ...from !== undefined ? { from } : {}, ...monthDays ? { monthDays: [...monthDays] } : {}, ...weekdays ? { weekdays: [...weekdays] } : {}, ...times ? { times: [...times] } : {} });
export const sameSchedule = (a: ScheduleShape, b: ScheduleShape): boolean => JSON.stringify(scheduleShape(a)) === JSON.stringify(scheduleShape(b));

/** The first slot strictly after `after`. */
export function nextSlotAfter(schedule: Schedule, after: number): Slot {
  assertSchedule(schedule);
  const now = zonedParts(after, schedule.timezone), first = dateOf(schedule.from), start = first && dayNumber(first) > dayNumber(now) ? first : now;
  for (let d = -1; d <= SEARCH_DAYS; d++) {
    const slot = slotsOn(schedule, addDays(start, d)).find(({ at }) => at > after);
    if (!slot) continue;
    // Where the clocks change across midnight, a late time of one date comes after an early one of the next.
    const beside = slotsOn(schedule, addDays(start, d + 1)).find(({ at }) => at > after);
    return beside && beside.at < slot.at ? beside : slot;
  }
  throw new Error('AUTOMATION_SCHEDULE_INVALID');
}
/** The latest slot at or before `at`, or null when none exists: only a BIWEEKLY schedule that has not started has none. */
export function latestSlotAtOrBefore(schedule: Schedule, at: number): Slot | null {
  assertSchedule(schedule);
  const today = zonedParts(at, schedule.timezone);
  for (let d = 1; d >= -SEARCH_DAYS; d--) {
    const slot = slotsOn(schedule, addDays(today, d)).findLast(slot => slot.at <= at);
    if (!slot) continue;
    const beside = slotsOn(schedule, addDays(today, d - 1)).findLast(slot => slot.at <= at);
    return beside && beside.at > slot.at ? beside : slot;
  }
  return null;
}
/** The last moment of a local date: "until the 31st" has the evening of the 31st in it. */
export function endOfDay(day: string, timezone: string): string {
  const date = dateOf(day);
  if (!date) throw new Error('AUTOMATION_EXPIRY_INVALID');
  return `${new Date(localToInstant(addDays(date, 1), 0, 0, timezone) - 1_000).toISOString().slice(0, 19)}Z`;
}
/** The local date an instant falls on. */
export const localDay = (at: number, timezone: string): string => dateKey(zonedParts(at, timezone));
/** Whether a new schedule starts within a year: a first date further away is a mistake, and one in the past only says which weeks count. */
export const startsSoon = (schedule: Schedule, now: number): boolean => { const first = dateOf(schedule.from); return !first || dayNumber(first) - dayNumber(zonedParts(now, schedule.timezone)) <= MAX_FROM_DAYS; };
/** The first date, today or later, a BIWEEKLY schedule on this weekday can start: the one FloFi proposes and shows when nobody named a date. */
export function firstDateOn(weekday: number, time: string, timezone: string, now: number): string {
  const slot = nextSlotAfter({ frequency: 'WEEKLY', weekday, time, timezone }, now);
  return slot.key.slice(0, 10);
}
/**
 * What an owner has to know of a schedule whose dates do not all exist. MONTH_END: a day that some months do not have, and runs on their last one. CLOCK_GAP: within a year a clock change
 * skips this local time, and that day it runs right after the change.
 */
export type ScheduleNote = { readonly kind: 'MONTH_END'; readonly day: number } | { readonly kind: 'CLOCK_GAP'; readonly date: string; readonly runs: string };
export function scheduleNotes(schedule: Schedule, now: number): readonly ScheduleNote[] {
  assertSchedule(schedule);
  const day = schedule.monthDays?.find(value => value > 28), notes: ScheduleNote[] = day ? [{ kind: 'MONTH_END', day }] : [];
  const today = zonedParts(now, schedule.timezone), offsetOn = (date: LocalDate) => zoneOffsetMs(Date.UTC(date.year, date.month - 1, date.day, 12), schedule.timezone);
  for (let d = 0, before = offsetOn(addDays(today, -1)); d <= 366; d++) {
    const date = addDays(today, d), after = offsetOn(date);
    // Only a day whose offset moved forward can skip a time.
    const skipped = after > before ? slotsOn(schedule, date).find(slot => { const at = zonedParts(slot.at, schedule.timezone); return `${pad(at.hour)}:${pad(at.minute)}` !== slot.key.slice(11); }) : undefined;
    if (skipped) { const at = zonedParts(skipped.at, schedule.timezone); notes.push({ kind: 'CLOCK_GAP', date: skipped.key.slice(0, 10), runs: `${pad(at.hour)}:${pad(at.minute)}` }); break; }
    before = after;
  }
  return notes;
}

export type DueDecision =
  | { readonly kind: 'NOT_DUE'; readonly next: Slot }
  /** `slot` is proposed; `missed` earlier slots since `since` are only reported. */
  | { readonly kind: 'DUE'; readonly slot: Slot; readonly missed: number; readonly next: Slot }
  /** Every due slot is older than the grace window: nothing is proposed. */
  | { readonly kind: 'MISSED'; readonly missed: number; readonly next: Slot };
/**
 * What a scheduled rule does when evaluated at `now`, having handled every slot up to `since` (exclusive of later ones): the
 * `LATEST_WITHIN_GRACE` missed-run policy. `next` is the first slot after `now` (the rule's next evaluation).
 */
export function dueAt(schedule: Schedule, since: number, now: number, grace = MISSED_RUN_GRACE_MS): DueDecision {
  // A cursor ahead of now (`continueAfter`) has already handled the slots up to it: none of them is next.
  const next = nextSlotAfter(schedule, Math.max(now, since)), latest = latestSlotAtOrBefore(schedule, now);
  if (!latest || latest.at <= since) return { kind: 'NOT_DUE', next };
  let count = 0;
  for (let cursor = nextSlotAfter(schedule, since); cursor.at <= now && count < 10_000; cursor = nextSlotAfter(schedule, cursor.at)) count++;
  return now - latest.at <= grace ? { kind: 'DUE', slot: latest, missed: Math.max(0, count - 1), next } : { kind: 'MISSED', missed: count, next };
}

export type Period = 'DAY' | 'WEEK' | 'MONTH';
/** The start of the local day, ISO week (Monday) or month containing `at`, in the zone. */
export function periodStart(period: Period, at: number, timezone: string): number {
  const today = zonedParts(at, timezone);
  const date = period === 'DAY' ? today : period === 'WEEK' ? addDays(today, 1 - isoWeekday(today)) : { year: today.year, month: today.month, day: 1 };
  return localToInstant(date, 0, 0, timezone);
}

/** How long one run of a schedule stands for: the period in which a second one would repeat it. Several runs a day stand for no period at all. */
const COVERS: Readonly<Record<Period, number>> = { DAY: 1, WEEK: 7, MONTH: 31 };
const periodOf = ({ frequency, times }: ScheduleShape): Period | null => frequency === 'WEEKLY' || frequency === 'BIWEEKLY' ? 'WEEK' : frequency === 'MONTHLY' ? 'MONTH'
  : frequency === 'DAILY' || times?.length === 1 ? 'DAY' : null;
/**
 * Where a changed, replaced or reused schedule continues when its owner already took up a run of it at `taken`: the period that run stood for is over for the new schedule too, so moving
 * a monthly payment from the 5th to the 10th on the 6th pays next in the following month. The shorter period of the two decides. Returns the cursor (every slot up to it is handled).
 *
 * `previous`: the schedule that run was made under, which also says in whose clock its day and month are. Null: another one since then, so the run is counted in the new schedule's own period.
 * Every two weeks stands for the week of its run alone: its first date is one its owner chose, and is kept.
 */
export function continueAfter(previous: Schedule | null, schedule: Schedule, taken: number | null, now: number): number {
  const periods = [previous ?? schedule, schedule].map(periodOf), zone = (previous ?? schedule).timezone;
  if (taken === null || taken > now || periods.includes(null)) return now;
  const period = (periods as Period[]).sort((a, b) => COVERS[a] - COVERS[b])[0]!, start = zonedParts(periodStart(period, taken, zone), zone);
  const end = period === 'MONTH' ? { year: start.year + Math.floor(start.month / 12), month: start.month % 12 + 1, day: 1 } : addDays(start, COVERS[period]);
  return Math.max(now, localToInstant(end, 0, 0, schedule.timezone) - 1);
}

/** The next check of a price rule: the next multiple of `minutes` on the epoch minute grid after `after`; `offsetMinutes` moves that grid (`walletOffset`). */
export function nextPriceCheck(after: number, minutes: number, offsetMinutes = 0): number {
  if (!Number.isInteger(minutes) || minutes < 5 || minutes > 1_440) throw new Error('AUTOMATION_CADENCE_INVALID');
  const step = minutes * 60_000, phase = (offsetMinutes % minutes) * 60_000;
  return (Math.floor((after - phase) / step) + 1) * step + phase;
}
