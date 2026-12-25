// SPDX-License-Identifier: AGPL-3.0-only
'use client';
/**
 * BUILD-BITCOIN-WALLET-005 (P06): helping a transfer that waits in the mempool. The server says, from the chain, which of the two ways is open and from
 * which rate; the owner chooses the way and the fee and gets a new Review of the additional cost. Nothing here signs or sends: the new version is
 * reviewed and signed exactly as a transfer is.
 */
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { bitcoinTransferBump, bitcoinTransferFeeOptions } from '../../app/bitcoin-transfer-action';
import { bitcoinRateOf, type BitcoinFeeChoice } from '../../domain/bitcoin-fee';
import { useLocale } from '../../i18n/locale';
import type { BitcoinFeeOptions, BitcoinTransferRecord } from '../../server/bitcoin-wallet/transfer-service';
import { BitcoinFeePicker } from './bitcoin-fee-picker';
import styles from './portfolio-widget.module.css';

type Kind = 'RBF' | 'CPFP';
const WAYS: Readonly<Record<Kind, { readonly label: string; readonly text: string }>> = Object.freeze({
  RBF: { label: 'Replace it with a higher fee', text: 'A new version pays the same people the same amounts. The extra fee comes out of your change, and only one of the two versions can ever be paid.' },
  CPFP: { label: 'Add a second transaction that pays for it', text: 'Your own change from this transfer returns to you, minus a fee that makes miners take both transactions together.' } });
/** Why a pending transfer cannot be helped, in plain words. */
export const FEE_HELP_REFUSALS: Readonly<Record<string, string>> = Object.freeze({
  BITCOIN_FEE_BUMP_CONFIRMED: 'This transfer is already in a block: it needs no higher fee.',
  BITCOIN_FEE_BUMP_CONFLICTED: 'Another transaction already spent the same bitcoin. FloFi keeps following both.',
  BITCOIN_FEE_BUMP_IN_PROGRESS: 'You already raised the fee of this transfer. Follow the newer version.',
  BITCOIN_FEE_BUMP_NO_CHANGE: 'This transfer left no change, so there is nothing to pay a higher fee with.',
  BITCOIN_FEE_BUMP_CHANGE_INSUFFICIENT: 'The change of this transfer cannot pay that fee. Choose a lower rate.',
  BITCOIN_FEE_BUMP_HAS_DESCENDANTS: 'Someone already spent an output of this transfer, so it cannot be changed.',
  BITCOIN_FEE_BUMP_NOT_REPLACEABLE: 'This transfer was sent before FloFi allowed its fee to be raised.',
  BITCOIN_FEE_BUMP_NOT_IN_MEMPOOL: 'The network does not show this transfer right now.',
  BITCOIN_FEE_BUMP_NOT_PENDING: 'This transfer is no longer waiting.',
  BITCOIN_FEE_BUMP_BRIDGE_UNSUPPORTED: 'The fee of a deposit to a bridge cannot be raised: its order is tied to this exact transaction.',
  BITCOIN_FEE_BUMP_RATE_TOO_LOW: 'The new fee must be higher than the current one.',
  BITCOIN_FEE_BUMP_RATE_TOO_HIGH: 'That rate is so high that the network would refuse it. Choose a lower rate.',
  BITCOIN_WALLET_PROOF_REQUIRED: 'Reconnect your Bitcoin wallet to use this address.',
  BITCOIN_TRANSFER_BUSY: 'This transfer is being updated in another tab. Try again in a moment.',
  ACCOUNT_SESSION_REQUIRED: 'Sign in to manage your Bitcoin wallets.',
});
/** Only a failed read of the network is said to be one. */
const refusal = (code: string) => FEE_HELP_REFUSALS[code] ?? (!code || code.startsWith('UNIVERSAL_RPC_BITCOIN') || code === 'BITCOIN_TRANSFER_SERVICE_UNAVAILABLE'
  ? 'Bitcoin network data is temporarily unavailable. Try again shortly.' : 'The Bitcoin transfer could not continue. Nothing new was signed.');

/** The title of a step that took another's place: it takes the focus the pressed button had, so the keyboard stays here and a screen reader says where it is. */
export function StepHeading({ id, focus, children }: { id?: string | undefined; focus: boolean; children: ReactNode }) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => { if (focus) heading.current?.focus(); }, [focus]);
  return <h3 id={id} ref={heading} tabIndex={focus ? -1 : undefined}>{children}</h3>;
}
export function BitcoinFeeHelp({ record, currentPrivyToken, focus = false, onReview, onClose }: { /** Opened by a press here. */ focus?: boolean; record: BitcoinTransferRecord; currentPrivyToken(): Promise<string | null>;
  /** The new version, waiting for the owner's Review. */ onReview(next: BitcoinTransferRecord): void; onClose(): void }) {
  const { t } = useLocale(), id = useId();
  const [options, setOptions] = useState<BitcoinFeeOptions | null>(null), [chosen, setChosen] = useState<Kind | null>(null);
  const [picked, setPicked] = useState<BitcoinFeeChoice | null>(null), [busy, setBusy] = useState(false), [notice, setNotice] = useState<string | null>(null);
  const token = useRef(currentPrivyToken); token.current = currentPrivyToken;
  useEffect(() => {
    let active = true;
    void bitcoinTransferFeeOptions(record.id).then(result => { if (!active) return; if (result.ok) setOptions(result.value); else setNotice(refusal(result.code)); },
      () => { if (active) setNotice(refusal('')); });
    return () => { active = false; };
  }, [record.id]);
  const open = options ? (['RBF', 'CPFP'] as const).filter(kind => options[kind === 'RBF' ? 'rbf' : 'cpfp'].eligible) : [];
  const kind = chosen && open.includes(chosen) ? chosen : open[0] ?? null, way = kind && options ? options[kind === 'RBF' ? 'rbf' : 'cpfp'] : null;
  const minimum = way?.eligible ? way.minimumFeeRate : undefined;
  // When not even Priority is enough, the lowest rate that helps is already written, so there is always something to review.
  const start: BitcoinFeeChoice = options && minimum !== undefined && options.rates.PRIORITY < minimum ? { kind: 'CUSTOM', satPerVbyte: minimum } : { kind: 'LEVEL', level: 'PRIORITY' };
  const [touched, setTouched] = useState(false), fee = touched ? picked : start, usable = fee && options && minimum !== undefined && bitcoinRateOf(fee, options.rates) >= minimum ? fee : null;
  async function prepare() {
    if (!kind || !usable || busy) return;
    setBusy(true); setNotice(null);
    try {
      const next = await bitcoinTransferBump(await token.current(), { id: record.id, kind, fee: usable });
      if (next.ok) onReview(next.value); else setNotice(refusal(next.code));
    } catch { setNotice(refusal('')); } finally { setBusy(false); }
  }
  return <div className={styles.bitcoinReview} aria-busy={busy} aria-labelledby={`${id}-title`} role="group">
    <StepHeading id={`${id}-title`} focus={focus}>{t('Raise the fee')}</StepHeading>
    {options && <p className={styles.note}>{t('This transfer pays {0} sat/vB now.', options.currentFeeRate)}</p>}
    {!options && !notice && <p className={styles.note} role="status">{t('Checking this transfer on the Bitcoin network…')}</p>}
    {options && !kind && options.rbf.eligible === false && <p className={styles.note} role="status">{t(refusal(options.rbf.code))}</p>}
    {options && kind && <form className={styles.bitcoinSend} onSubmit={event => { event.preventDefault(); void prepare(); }}>
      {open.length > 1 && <fieldset className={styles.bitcoinFees} disabled={busy}><legend>{t('How')}</legend>
        {open.map(name => <label key={name}><input type="radio" name={`${id}-kind`} checked={kind === name} onChange={() => { setChosen(name); setTouched(false); }}/><span><strong>{t(WAYS[name].label)}</strong></span></label>)}
      </fieldset>}
      <p className={styles.note}>{t(WAYS[kind].text)}</p>
      <BitcoinFeePicker key={kind} rates={options.rates} choice={fee} onChoice={choice => { setTouched(true); setPicked(choice); }} disabled={busy} minimum={minimum}/>
      <div className={styles.controls}><button type="submit" className="ux-button ux-button-small" disabled={busy || !usable}>{t('Review the new fee')}</button></div>
    </form>}
    {notice && <p className={styles.note} role="alert">{t(notice)}</p>}
    <div className={styles.controls}><button type="button" className="ux-button ux-button-small" disabled={busy} onClick={onClose}>{t('Back to the transfer')}</button></div>
  </div>;
}
