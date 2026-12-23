// SPDX-License-Identifier: AGPL-3.0-only
'use client';
import { useId } from 'react';
import { CARD_TIME_ZONES } from '../domain/automation-zone';
import { useLocale } from '../i18n/locale';

/**
 * BUILD-FLOFI-UX-POLISH-001 (P07): a choice among a few named options, each visible in full (the Automation card's type, a time zone): a group of radio
 * buttons drawn as pills, like the card's assets. The same value as the select it replaces.
 */
export function Choice<T extends string>({ legend, value, options, disabled = false, onChange }: { legend: string; value: T; options: readonly { readonly value: T; readonly label: string }[];
  disabled?: boolean; onChange(value: T): void }) {
  const name = useId();
  return <fieldset className="automation-card-choice" disabled={disabled}><legend>{legend}</legend>
    {options.map(option => <label key={option.value} data-on={option.value === value || undefined}>
      <input type="radio" name={name} value={option.value} checked={option.value === value} onChange={() => onChange(option.value)}/>{option.label}</label>)}
  </fieldset>;
}
/**
 * The time zone an automation's hours are said in, the same on every card that has one (the Canvas, the chat, the Automations form): Brazil, Lisbon or UTC. Another zone (the device's own, one the person
 * wrote) stays offered as it is, but where the form has its own field for it (`others`).
 */
export function ZoneChoice({ value, disabled = false, others = true, onChange }: { value: string; disabled?: boolean; others?: boolean; onChange(timezone: string): void }) {
  const { t } = useLocale();
  const options = CARD_TIME_ZONES.map(zone => ({ value: zone.value, label: t(zone.label) }));
  return <Choice legend={t('Time zone')} value={value} disabled={disabled} onChange={onChange}
    options={!others || options.some(option => option.value === value) ? options : [...options, { value, label: value || t('Not set') }]}/>;
}
