// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-STRATEGY-INTELLIGENCE-002 (P02, P04, P05, P06): what a model asks FloFi about the person's own portfolio and a target allocation, in closed fields. The person's words were read by the model; the assets and
 * percentages were made whole by the server (`allocationOf`), so what a surface gets is the target itself. No figure of theirs is part of it.
 *
 *   COMPARE   what the wallets hold against the target, and the swaps that would bring them to it
 *   PREPARE   the same, with one button for each network where FloFi can swap: a press opens a draft that is simulated, reviewed and signed like any other
 *   MONITOR   a card for a Guardian of the target, which only its button creates
 *
 * Pure.
 */
import { targetAllocationOf, type TargetAllocation } from '../automations/allocation.ts';
import { canonicalDecimal, compareDecimals } from '../automations/decimal.ts';
import { validTime, type ScheduleShape } from '../automations/schedule.ts';
import { CALL_FIELDS, refusalOf, type CallRefusal } from './automation-rules.ts';

export const ALLOCATION_ASK_OPS = ['COMPARE', 'PREPARE', 'MONITOR'] as const;
export type AllocationAskOp = (typeof ALLOCATION_ASK_OPS)[number];
export type AllocationMonitorAsk = { /** Percentage points. */ readonly drift: string; /** Nobody wrote that number: the card shows it as a starting point. */ readonly guessed?: true; readonly frequency: 'DAILY' | 'WEEKLY' | 'MONTHLY'; readonly monthDay?: number; readonly weekday?: number; readonly time?: string; readonly notifyOnly?: true; readonly telegram?: false };
export type AllocationAsk = { readonly op: AllocationAskOp; readonly target: TargetAllocation; /** Nothing but the assets of the target counts. */ readonly only?: true; readonly monitor?: AllocationMonitorAsk };
/** A drift nobody could mean: an asset is at most 100 points from its target, and prices move one by less than a tenth of a point all the time. */
export const DRIFT_RANGE = Object.freeze({ least: '0.1', most: '100' });

const { refuse, absent, record, one, flag, positive, whole, clock } = CALL_FIELDS;
const OWN = ['op', 'allocation', 'only', 'drift', 'frequency', 'monthDay', 'weekday', 'time', 'notifyOnly', 'telegram'];
/** A call of the tool with its allocation made whole by `target`, or the first thing wrong with it. `wrote`: whether a number is the person's own. */
export function readAllocationCall(value: unknown, target: (allocation: unknown) => TargetAllocation, wrote: (value: string) => boolean): { readonly ok: true; readonly ask: AllocationAsk } | CallRefusal {
  try {
    const raw = record(value, 'arguments', OWN), op = one(raw, 'op', 'arguments', ALLOCATION_ASK_OPS) ?? refuse('ARGUMENTS_INVALID', 'arguments.op', `one of ${ALLOCATION_ASK_OPS.join(', ')}`), only = flag(raw, 'only', 'arguments') ? { only: true as const } : {};
    const drift = positive(raw, 'drift', 'arguments'), frequency = one(raw, 'frequency', 'arguments', ['DAILY', 'WEEKLY', 'MONTHLY'] as const), monthDay = whole(raw, 'monthDay', 'arguments', 1, 31), weekday = whole(raw, 'weekday', 'arguments', 1, 7), time = clock(raw, 'time', 'arguments');
    if (op !== 'MONITOR') {
      const extra = Object.entries({ drift, frequency, monthDay, weekday, time, notifyOnly: flag(raw, 'notifyOnly', 'arguments') || null }).find(([, said]) => said !== null);
      if (extra) return refuse('ARGUMENTS_INVALID', `arguments.${extra[0]}`, 'only of MONITOR');
      return { ok: true, ask: { op, target: target(raw.allocation), ...only } };
    }
    const own = target(raw.allocation);
    if (drift === null) return absent('arguments.drift', 'how many percentage points away from the target they accept');
    if (compareDecimals(drift, DRIFT_RANGE.least) === -1 || compareDecimals(drift, DRIFT_RANGE.most) !== -1) return refuse('VALUE_INVALID', 'arguments.drift', `percentage points from ${DRIFT_RANGE.least} to under ${DRIFT_RANGE.most}`);
    const every = frequency ?? 'MONTHLY';
    if (monthDay && every !== 'MONTHLY') return refuse('ARGUMENTS_INVALID', 'arguments.monthDay', 'only of MONTHLY');
    if (every === 'WEEKLY' && !weekday) return absent('arguments.weekday', 'on which weekday');
    if (weekday && every !== 'WEEKLY') return refuse('ARGUMENTS_INVALID', 'arguments.weekday', 'only of WEEKLY');
    return { ok: true, ask: { op, target: own, ...only, monitor: { drift, ...wrote(drift) ? {} : { guessed: true as const }, frequency: every, ...monthDay ? { monthDay: Number(monthDay) } : {}, ...weekday ? { weekday: Number(weekday) } : {}, ...time ? { time } : {}, ...flag(raw, 'notifyOnly', 'arguments') ? { notifyOnly: true as const } : {}, ...raw.telegram === false || raw.telegram === 'false' ? { telegram: false as const } : {} } } };
  } catch (cause) { return refusalOf(cause) ?? { ok: false, code: 'ARGUMENTS_INVALID', field: 'arguments', detail: 'not readable' }; }
}
/** An ask as a surface reads it from the server: closed again, or null. */
export function allocationAskOf(value: unknown): AllocationAsk | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const { op, target, only, monitor } = value as Record<string, unknown>, own = targetAllocationOf(target);
  if (!own || !(ALLOCATION_ASK_OPS as readonly unknown[]).includes(op) || only !== undefined && only !== true || (op === 'MONITOR') !== (monitor !== undefined)) return null;
  const head = { op: op as AllocationAskOp, target: own, ...only ? { only: true as const } : {} };
  if (op !== 'MONITOR') return head;
  if (!monitor || typeof monitor !== 'object') return null;
  const { drift, guessed, frequency, monthDay, weekday, time, notifyOnly, telegram } = monitor as Record<string, unknown>, said = typeof drift === 'string' && drift.length <= 12 ? canonicalDecimal(drift) : null, within = (day: unknown, most: number) => day === undefined || Number.isInteger(day) && (day as number) >= 1 && (day as number) <= most;
  if (said === null || compareDecimals(said, DRIFT_RANGE.least) === -1 || compareDecimals(said, DRIFT_RANGE.most) !== -1 || frequency !== 'DAILY' && frequency !== 'WEEKLY' && frequency !== 'MONTHLY' || !within(monthDay, 31) || !within(weekday, 7) || (frequency === 'WEEKLY') !== (weekday !== undefined) || monthDay !== undefined && frequency !== 'MONTHLY'
    || time !== undefined && !validTime(time) || notifyOnly !== undefined && notifyOnly !== true || guessed !== undefined && guessed !== true || telegram !== undefined && telegram !== false) return null;
  return { ...head, monitor: { drift: said, ...guessed ? { guessed: true as const } : {}, frequency, ...monthDay === undefined ? {} : { monthDay: monthDay as number }, ...weekday === undefined ? {} : { weekday: weekday as number }, ...time === undefined ? {} : { time: time as string }, ...notifyOnly ? { notifyOnly: true as const } : {}, ...telegram === false ? { telegram: false as const } : {} } };
}
/** The schedule of a monitor, in the shape of every automation. `today`: the day of the month to use when nobody named one, so the first check is a month away, or later today when that time has not come yet. */
export function monitorSchedule({ frequency, monthDay, weekday, time }: AllocationMonitorAsk, today: number): ScheduleShape {
  const at = time ?? '09:00';
  return frequency === 'MONTHLY' ? { frequency, weekday: null, time: at, monthDays: [monthDay ?? today] } : frequency === 'WEEKLY' ? { frequency, weekday: weekday!, time: at } : { frequency, weekday: null, time: at };
}
