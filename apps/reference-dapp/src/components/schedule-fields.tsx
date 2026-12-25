// SPDX-License-Identifier: AGPL-3.0-only
'use client';
/**
 * BUILD-FLOFI-AUTOMATION-COMPLETE-001 (P04): the days and times of a schedule that is not only daily or weekly, the same on the Automations form and the Canvas card, and what FloFi does with
 * them: the next run, and the date or the hour the calendar does not have. Everything said here is computed by the engine's own rules (`automations/schedule.ts`) before anything is saved.
 */
import { useId, useState } from 'react';
import { calendarDate, formatWhen, scheduleNotesOf, WEEKDAYS } from '../automations/explain';
import { MAX_TIMES, nextSlotAfter, validTime, zonedParts } from '../automations/schedule';
import { EMPTY_CALENDAR, monthDaysOf, scheduleOfFields, type Calendar, type ScheduleFields } from '../domain/schedule-fields';
import { useLocale } from '../i18n/locale';
import { Icon, paths } from '../appv2/icons';
import { Choice } from './zone-choice';
import styles from './schedule-fields.module.css';

const two = (n: number) => String(n).padStart(2, '0');
const DAYS = Array.from({ length: 31 }, (_, day) => String(day + 1));
/** Today, on the clock of the automation. */
const todayIn = (timezone: string): string | undefined => { try { const now = zonedParts(Date.now(), timezone); return `${now.year}-${two(now.month)}-${two(now.day)}`; } catch { return undefined; } };

/** A day of the month, on its own beside the frequency. */
export function MonthDaySelect({ value, disabled = false, onChange, id }: { value: string; disabled?: boolean; onChange(day: string): void; id?: string }) {
  const { t } = useLocale();
  return <select id={id} aria-label={t('Day of the month')} value={value} disabled={disabled} onChange={event => onChange(event.currentTarget.value)}>{DAYS.map(day => <option key={day} value={day}>{day}</option>)}</select>;
}
/** A first date that has passed says which weeks count, so the one a saved schedule has stays valid: only a new one starts from today. */
export function FirstDateInput({ value, timezone, disabled = false, onChange, id, className }: { value: string; timezone: string; disabled?: boolean; onChange(date: string): void; id?: string; className?: string }) {
  const { t } = useLocale(), [saved] = useState(value), today = todayIn(timezone);
  return <input id={id} className={className} type="date" aria-label={t('First date')} required value={value} min={saved && today && saved < today ? saved : today} disabled={disabled} onChange={event => onChange(event.currentTarget.value)}/>;
}
/** The chosen days and every time after the first one. */
export function ChosenDays({ calendar = EMPTY_CALENDAR, time, disabled = false, onChange }: { calendar?: Calendar | undefined; time: string; disabled?: boolean; onChange(calendar: Calendar): void }) {
  const { t } = useLocale(), problem = useId(), [typed, setTyped] = useState(() => calendar.monthDays.join(', '));
  const set = (patch: Partial<Calendar>) => onChange({ ...calendar, ...patch }), written = monthDaysOf(typed), days = calendar.monthDays.join(', ');
  // What was typed is shown while it is what the calendar holds: days that were put back from outside are shown instead.
  const shown = (written ?? []).join(', ') === days ? typed : days, wrong = shown.trim() !== '' && monthDaysOf(shown) === null, none = calendar.by === 'WEEK' ? !calendar.weekdays.length : !calendar.monthDays.length && !wrong;
  return <div className={styles.chosen}>
    <Choice legend={t('Days')} value={calendar.by} disabled={disabled} options={[{ value: 'WEEK', label: t('Of the week') }, { value: 'MONTH', label: t('Of the month') }]} onChange={by => set({ by })}/>
    {calendar.by === 'WEEK' ? <fieldset className="automation-card-choice" disabled={disabled}><legend>{t('Weekdays')}</legend>
      {WEEKDAYS.map((day, i) => { const on = calendar.weekdays.includes(i + 1); return <label key={day} data-on={on || undefined}><input type="checkbox" checked={on}
        onChange={() => set({ weekdays: on ? calendar.weekdays.filter(item => item !== i + 1) : [...calendar.weekdays, i + 1].sort((a, b) => a - b) })}/>{t(day).replace(/-feira$/, '')}</label>; })}</fieldset>
      : <label className={styles.field}><span>{t('Days of the month')}</span><input inputMode="numeric" autoComplete="off" maxLength={48} placeholder="1, 15" value={shown} disabled={disabled} aria-invalid={wrong || undefined} aria-describedby={wrong ? problem : undefined}
        onChange={event => { setTyped(event.currentTarget.value); set({ monthDays: monthDaysOf(event.currentTarget.value) ?? [] }); }}/>
        {wrong && <small id={problem} className={styles.problem} role="status">{t('Write up to 12 days from 1 to 31, for example 1, 15.')}</small>}</label>}
    {none && <small className={styles.problem} role="status">{t('Choose at least one day.')}</small>}
    <div className={styles.times} role="group" aria-label={t('Other times of the day')}>
      {calendar.times.map((value, i) => <span key={i} className={styles.time}><input type="time" aria-label={t('Extra time {0}', String(i + 1))} required value={value} disabled={disabled}
        onChange={event => set({ times: calendar.times.map((item, at) => at === i ? event.currentTarget.value : item) })}/>
        <button type="button" disabled={disabled} aria-label={t('Remove {0}', value)} onClick={() => set({ times: calendar.times.filter((_, at) => at !== i) })}><Icon size={12} stroke={2.2}>{paths.close}</Icon></button></span>)}
      {calendar.times.length + 1 < MAX_TIMES && <button type="button" className={styles.add} disabled={disabled} onClick={() => set({ times: [...calendar.times, freeTime([time, ...calendar.times])] })}><Icon size={14} stroke={2}>{paths.plus}</Icon>{t('Add a time')}</button>}
    </div>
  </div>;
}
/** The first whole hour of the day, from noon on, that is not one of these times. */
const freeTime = (times: readonly string[]): string => [12, 18, 15, 21, 9, 6, 0].map(hour => `${two(hour)}:00`).find(time => !times.includes(time)) ?? '12:30';

/** When it would run next (not said of a saved automation, whose next run also depends on the ones it already made: `next` false), and what happens on a date or at an hour that does not exist. Nothing is said of a schedule that is not whole yet. */
export function ScheduleOutlook({ fields, timezone, next: said = true }: { fields: ScheduleFields; timezone: string; next?: boolean }) {
  const { t, language } = useLocale();
  if (!validTime(fields.time)) return null;
  const schedule = { ...scheduleOfFields(fields), timezone }, now = Date.now();
  let next: number;
  try { next = nextSlotAfter(schedule, now).at; } catch { return null; }
  const notes = scheduleNotesOf(schedule, now, language);
  if (!said && !notes.length) return null;
  return <p className={styles.outlook} role="note">{said && <span data-next-run="">{t('Next: {0}', formatWhen(new Date(next).toISOString(), timezone, language))}</span>}{notes.map(note => <span key={note}> {note}</span>)}</p>;
}
export { calendarDate };
