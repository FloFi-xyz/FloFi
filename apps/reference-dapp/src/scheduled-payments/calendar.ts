// SPDX-License-Identifier: AGPL-3.0-only
/** BUILD-FLOFI-AUTOMATION-SOLANA-003 (ADR-0014): the dates of a plan. All of them are fixed when it is signed: a plan has no "every month" that goes on, only the payments its owner signed. Pure. */
import { addDays, dateOf, localToInstant, validTime, validTimeZone, type LocalDate } from '../automations/schedule.ts';
import { MOST_PAYMENTS, type PaymentWindow } from './payment.ts';

export const REPEATS = ['ONCE', 'DAILY', 'WEEKLY', 'BIWEEKLY', 'MONTHLY'] as const;
export type Repeat = (typeof REPEATS)[number];
export type PaymentDates = { readonly first: string; readonly time: string; readonly timezone: string; readonly repeat: Repeat; readonly count: number };
/** A payment may go out from its time until this long after. Then the network itself refuses it. */
export const WINDOW_SECONDS = 12 * 3_600;
/** Time to open the nonce accounts and sign. */
const SOONEST_SECONDS = 10 * 60, LATEST_SECONDS = 400 * 86_400;

const months = (date: LocalDate, n: number): LocalDate => { const at = date.year * 12 + date.month - 1 + n, year = Math.floor(at / 12), month = at % 12 + 1; return { year, month, day: Math.min(date.day, new Date(Date.UTC(year, month, 0)).getUTCDate()) }; };
export function paymentWindows(dates: PaymentDates, now: number): readonly PaymentWindow[] {
  const first = dateOf(dates.first);
  if (!first || !validTime(dates.time) || !validTimeZone(dates.timezone) || !REPEATS.includes(dates.repeat) || !Number.isInteger(dates.count) || dates.count < 1 || dates.count > MOST_PAYMENTS || dates.repeat === 'ONCE' && dates.count !== 1)
    throw new Error('SCHEDULED_PAYMENT_DATES_INVALID');
  const [hour = 0, minute = 0] = dates.time.split(':').map(Number), days = { ONCE: 0, DAILY: 1, WEEKLY: 7, BIWEEKLY: 14, MONTHLY: 0 }[dates.repeat];
  const windows = Array.from({ length: dates.count }, (_, i) => { const from = Math.floor(localToInstant(dates.repeat === 'MONTHLY' ? months(first, i) : addDays(first, days * i), hour, minute, dates.timezone) / 1000); return { from, until: from + WINDOW_SECONDS }; });
  const seconds = Math.floor(now / 1000);
  if (windows[0]!.from < seconds + SOONEST_SECONDS) throw new Error('SCHEDULED_PAYMENT_TOO_SOON');
  if (windows.at(-1)!.from > seconds + LATEST_SECONDS) throw new Error('SCHEDULED_PAYMENT_TOO_LATE');
  return windows;
}
