// SPDX-License-Identifier: AGPL-3.0-only
'use client';
/**
 * BUILD-BITCOIN-WALLET-005 (P05): the Bitcoin network fee, chosen by the owner: three live rates and a custom one, each with the confirmation window
 * today's estimates give it (never a promise). It only chooses; the server reads the live rates again and prices the exact transaction.
 */
import { useId, useState } from 'react';
import { BITCOIN_FEE_LEVELS, bitcoinFeeTarget, bitcoinFeeWindow, parseBitcoinFeeRate, type BitcoinFeeChoice, type BitcoinFeeLevel, type BitcoinFeeRates } from '../../domain/bitcoin-fee';
import { useLocale } from '../../i18n/locale';
import styles from './portfolio-widget.module.css';

export const BITCOIN_FEE_LABELS: Readonly<Record<BitcoinFeeLevel, string>> = Object.freeze({ ECONOMY: 'Economy', STANDARD: 'Standard', PRIORITY: 'Priority' });

export function BitcoinFeePicker({ rates, choice, onChoice, disabled = false, minimum }: { rates: BitcoinFeeRates | null; choice: BitcoinFeeChoice | null;
  /** Null while the custom rate is not a valid one yet. */ onChoice(choice: BitcoinFeeChoice | null): void; disabled?: boolean;
  /** The lowest rate that helps a pending transfer. */ minimum?: number | undefined }) {
  const { t } = useLocale(), id = useId();
  const [custom, setCustom] = useState(choice?.kind !== 'LEVEL'), [typed, setTyped] = useState(choice?.kind === 'CUSTOM' ? String(choice.satPerVbyte) : '');
  const windowOf = (rate: number) => { const { text, values } = bitcoinFeeWindow(rates ? bitcoinFeeTarget(rate, rates) : null); return t(text, ...values); };
  const rate = custom ? parseBitcoinFeeRate(typed) : null, low = rate !== null && minimum !== undefined && rate < minimum;
  const invalid = custom && typed.trim() !== '' && (rate === null || low);
  const type = (text: string) => {
    setTyped(text);
    const next = parseBitcoinFeeRate(text);
    onChoice(next !== null && (minimum === undefined || next >= minimum) ? { kind: 'CUSTOM', satPerVbyte: next } : null);
  };
  return <fieldset className={styles.bitcoinFees} disabled={disabled}>
    <legend>{t('Network fee')}</legend>
    {BITCOIN_FEE_LEVELS.map(level => <label key={level}>
      <input type="radio" name={`${id}-fee`} checked={!custom && choice?.kind === 'LEVEL' && choice.level === level} disabled={minimum !== undefined && (!rates || rates[level] < minimum)}
        onChange={() => { setCustom(false); onChoice({ kind: 'LEVEL', level }); }}/>
      <span><strong>{t(BITCOIN_FEE_LABELS[level])}</strong>{rates && <> · {t('{0} sat/vB', rates[level])}</>}</span>
      {rates && <span className={styles.note}>{windowOf(rates[level])}</span>}
    </label>)}
    <label>
      <input type="radio" name={`${id}-fee`} checked={custom} onChange={() => { setCustom(true); type(typed); }}/>
      <span><strong>{t('Custom')}</strong></span>
      {custom && rate !== null && !low && <span className={styles.note}>{windowOf(rate)}</span>}
    </label>
    {custom && <div className={styles.controls}>
      <input inputMode="decimal" autoComplete="off" value={typed} placeholder={String(minimum ?? 1)} aria-label={t('Custom fee rate (sat/vB)')} aria-invalid={invalid || undefined}
        aria-describedby={invalid ? `${id}-invalid` : undefined} onChange={event => type(event.currentTarget.value)}/><span className={styles.note}>sat/vB</span></div>}
    {invalid && <p id={`${id}-invalid`} className={styles.note} role="alert">{low ? t('Enter at least {0} sat/vB.', minimum!) : t('Enter a rate from 1 to 10,000 sat/vB, with at most 3 decimal places.')}</p>}
  </fieldset>;
}
