// SPDX-License-Identifier: AGPL-3.0-only
'use client';
import { useLocale } from '../i18n/locale';

import type { ComponentProps } from 'react';

/**
 * BUILD-FLOFI-RELIABILITY-FIX-001 (P03): a Portuguese decimal comma is the decimal separator ("0,1" is 0.1), as is a comma after dot-grouped
 * thousands ("1.234,5"); a comma-grouped English entry ("1,234.5") drops its grouping. An ambiguous "1,234" is left to the validators unchanged.
 */
export function decimalSeparatorEntry(value: string): string {
  // "1,234" could be 1.234 or 1234: never guessed (left invalid, so nothing is simulated with a 1,000x different amount).
  if (/^\d*,\d*$/.test(value)) return /^[1-9]\d{0,2},\d{3}$/.test(value) ? value : value.replace(',', '.');
  if (/^\d{1,3}(?:\.\d{3})+,\d*$/.test(value)) return value.replace(/\./g, '').replace(',', '.');
  if (/^\d{1,3}(?:,\d{3})+(?:\.\d*)?$/.test(value)) return value.replace(/,/g, '');
  return value;
}
/** Entry formatting only: leave precision and invalid input to the existing validators. */
export function normalizeAmountEntry(entry: string): string {
  const value = decimalSeparatorEntry(entry);
  if (!/^\d*(?:\.\d*)?$/.test(value)) return value;
  const [integer, fraction] = value.split('.');
  const whole = integer!.replace(/^0+(?=\d)/, '');
  return fraction === undefined ? whole : `${whole || '0'}.${fraction}`;
}

type Props = Omit<ComponentProps<'input'>, 'value' | 'defaultValue' | 'onChange'> & {
  value: string; onValueChange(value: string): void;
};

/** A zero starting value is replaced on entry; an empty field stays editable until blur. */
export function TokenAmountInput({ value, onValueChange, onFocus, onClick, onBlur, onKeyDown, onBeforeInput, onPaste, ...props }: Props) {
  const { t: tr } = useLocale();
  return <input type="text" inputMode="decimal" autoComplete="off" spellCheck={false} placeholder={tr("0")} {...props}
    value={value} onChange={event => onValueChange(normalizeAmountEntry(event.target.value))}
    onFocus={event => { if (event.currentTarget.value === '0') event.currentTarget.select(); onFocus?.(event); }}
    onClick={event => { if (event.currentTarget.value === '0') event.currentTarget.select(); onClick?.(event); }}
    onKeyDown={event => { if (event.currentTarget.value === '0' && !event.ctrlKey && !event.metaKey && !event.altKey && /^[0-9.]$/.test(event.key)) event.currentTarget.select(); onKeyDown?.(event); }}
    onBeforeInput={event => { if (event.currentTarget.value === '0') event.currentTarget.select(); onBeforeInput?.(event); }}
    onPaste={event => { if (event.currentTarget.value === '0') event.currentTarget.select(); onPaste?.(event); }}
    onBlur={event => { if (event.currentTarget.value === '') onValueChange('0'); onBlur?.(event); }}/>
}
