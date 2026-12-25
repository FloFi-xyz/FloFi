// SPDX-License-Identifier: AGPL-3.0-only
/** BUILD-FLOFI-AUTOMATION-COMPLETE-001 (P04): what the form and the Canvas say of a schedule before it is saved, drawn by React itself. */
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EMPTY_CALENDAR, type ScheduleFields } from '../domain/schedule-fields';
import { ChosenDays, ScheduleOutlook } from './schedule-fields';

const outlook = (fields: ScheduleFields, timezone = 'UTC') => renderToStaticMarkup(<ScheduleOutlook fields={fields} timezone={timezone}/>);
beforeEach(() => { vi.useFakeTimers({ now: Date.parse('2027-01-20T12:00:00Z') }); });
afterEach(() => { vi.useRealTimers(); });

describe('what is said of a schedule before it is saved', () => {
  it('names the next run in the automation\'s own zone, and the day a short month runs on instead', () => {
    const shown = outlook({ frequency: 'MONTHLY', weekday: '1', time: '09:00', calendar: { ...EMPTY_CALENDAR, monthDay: '31' } }, 'America/Sao_Paulo');
    expect(shown).toContain('data-next-run'); expect(shown).toMatch(/Next: [^<]*31[^<]*09:00/); expect(shown).toMatch(/last day/i);
    expect(outlook({ frequency: 'MONTHLY', weekday: '1', time: '09:00', calendar: { ...EMPTY_CALENDAR, monthDay: '15' } })).not.toMatch(/last day/i);
  });
  it('says the hour the clocks skip, only where they do', () => {
    // Lisbon goes from 01:00 to 02:00 on 28 March 2027.
    const fields: ScheduleFields = { frequency: 'WEEKLY', weekday: '7', time: '01:30' };
    expect(outlook(fields, 'Europe/Lisbon')).toMatch(/clocks skip this time: it runs at 02:30/); expect(outlook(fields, 'America/Sao_Paulo')).not.toMatch(/clocks/);
  });
  it('says nothing of a schedule that is not whole', () => {
    for (const fields of [{ frequency: 'BIWEEKLY', weekday: '1', time: '09:00' }, { frequency: 'CUSTOM', weekday: '1', time: '09:00' }, { frequency: 'DAILY', weekday: '1', time: '' }] as const) expect(outlook(fields)).toBe('');
  });
  it('shows the chosen days and every further time, each with its own name', () => {
    const shown = renderToStaticMarkup(<ChosenDays calendar={{ ...EMPTY_CALENDAR, weekdays: [1, 5], times: ['18:00'] }} time="09:00" onChange={() => {}}/>);
    expect(shown.match(/type="checkbox"/g)).toHaveLength(7); expect(shown.match(/checked=""/g)!.length).toBeGreaterThanOrEqual(2); expect(shown).toContain('aria-label="Extra time 1"'); expect(shown).toContain('aria-label="Remove 18:00"');
    expect(renderToStaticMarkup(<ChosenDays calendar={{ ...EMPTY_CALENDAR, by: 'MONTH', monthDays: [1, 15] }} time="09:00" onChange={() => {}}/>)).toContain('value="1, 15"');
  });
});
