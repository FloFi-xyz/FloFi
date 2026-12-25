// SPDX-License-Identifier: AGPL-3.0-only
'use client';
/**
 * BUILD-BITCOIN-WALLET-003 (P07): Send Bitcoin from a proven Bitcoin wallet address — native BTC on Bitcoin Mainnet only.
 *
 * Estimate (Prepare + Validate on the server: verified plain-BTC outpoints, live fee rate, exact unsigned transaction) → Review (the exact
 * recipient, amount, network fee, FloFi fee, total debit and remaining balance) → the owner signs THAT PSBT in their wallet → the server verifies the
 * signed bytes against the Review and broadcasts them once → confirmations are read from the server's durable record, which the worker keeps
 * reconciling with this page closed. Nothing here holds a key, builds a transaction or decides a status.
 *
 * BUILD-BITCOIN-WALLET-005: the wallet is UniSat, Xverse or Leather; a locked batch shows each of its payments; the owner chooses the network fee, and
 * any change to what is sent or to the fee ends the Review it had (also on the server); a pending transfer can be given a higher fee, as a new Review.
 */
import { revalidatePortfolio, watchPortfolio } from '../../appv2/portfolio-store';
import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { bitcoinTransferBegin, bitcoinTransferInvalidate, bitcoinTransferList, bitcoinTransferObserve, bitcoinTransferRebroadcast, bitcoinTransferReview, bitcoinTransferSimulate,
  bitcoinTransferSpendable, bitcoinTransferStatus, bitcoinTransferSubmit, bitcoinTransferWalletFailure, bitcoinUsdPrice } from '../../app/bitcoin-transfer-action';
import { listSavedRecipients } from '../../app/recipient-action';
import { btcUsdValue, formatBtc, formatSats, parseBitcoinAmount, type BitcoinTransferAmount } from '../../domain/bitcoin-amount';
import { bitcoinFeeWindow, STANDARD_FEE, type BitcoinFeeChoice } from '../../domain/bitcoin-fee';
import type { BitcoinPaymentLine } from '../../domain/bitcoin-transfer-authoring';
import { BITCOIN_EXPLORER_TX, bitcoinTransferPhaseLabel, bitcoinTransferView } from '../../domain/bitcoin-transfer-status';
import { useLocale } from '../../i18n/locale';
import type { BitcoinSpendable, BitcoinTransferRecord } from '../../server/bitcoin-wallet/transfer-service';
import { bitcoinConnector, signWith, walletCode, type BitcoinConnectorId } from './bitcoin-connectors';
import { BitcoinFeeHelp, FEE_HELP_REFUSALS, StepHeading } from './bitcoin-fee-help';
import { BITCOIN_FEE_LABELS, BitcoinFeePicker } from './bitcoin-fee-picker';
import styles from './portfolio-widget.module.css';

type Result<T> = { ok: true; value: T } | { ok: false; code: string };
/** A prefilled request (from the chat): shown for the owner to check, never sent without the same Review and signature. */
export type BitcoinSendPrefill = { readonly recipient?: string | undefined; readonly amount?: BitcoinTransferAmount | undefined;
  /** P04: every payment of a batch (`recipient` is the first and `amount` their total). */ readonly payments?: readonly BitcoinPaymentLine[] | undefined; readonly fee?: BitcoinFeeChoice | undefined };

const POLL_MS = 30_000;
const fail = (value: string): never => { throw new Error(value); };
const valueOf = <T,>(result: Result<T>): T => result.ok ? result.value : fail(result.code);
const btc = (sats: string) => `${formatBtc(sats)} BTC`;
const short = (text: string) => `${text.slice(0, 10)}…${text.slice(-8)}`;
const dollars = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 2 });
/** "≈ $12.34" at CoinGecko's native `bitcoin` price (display only), or nothing when no price is available. */
export function usdOf(sats: string, priceUsd: number | null): string {
  const value = btcUsdValue(sats, priceUsd);
  return value === null ? '' : ` ≈ ${dollars.format(value)}`;
}

const MESSAGES: Readonly<Record<string, string>> = {
  // `{0}` is the wallet's name.
  BITCOIN_CONNECTOR_MISSING: 'Open FloFi in a browser with the {0} extension.',
  BITCOIN_WALLET_NETWORK_CHANGED: 'Switch {0} to Bitcoin Mainnet and try again.',
  BITCOIN_WALLET_ACCOUNT_CHANGED: '{0} has a different account selected. Select the reviewed address and estimate again.',
  BITCOIN_WALLET_REJECTED: 'You declined the signature in {0}. Nothing was sent.',
  BITCOIN_WALLET_SIGNING_FAILED: '{0} did not return a signed transaction. Nothing was sent.',
  BITCOIN_TRANSFER_AUTHORIZATION_REPLACED: 'This Review was replaced by a newer estimate. Estimate again.',
  BITCOIN_TRANSFER_APPROVAL_ALREADY_USED: 'This approval already has a transaction, sent or waiting for a signature. Check it before paying again.',
  BITCOIN_WALLET_SIGNING_UNAVAILABLE: 'Sending from the FloFi embedded Bitcoin wallet is not available yet. Export it, or connect UniSat, Xverse or Leather to send.',
  BITCOIN_WALLET_ADDRESS_UNSUPPORTED: 'Sending is available from a Native SegWit (bc1q), Nested SegWit (3…) or Taproot (bc1p) address.',
  BITCOIN_ADDRESS_INVALID: 'Enter a valid Bitcoin Mainnet address (bc1…, 1… or 3…). Testnet addresses are not accepted.',
  BITCOIN_TRANSFER_RECIPIENT_IS_SOURCE: 'The recipient is this same wallet. Choose another address.',
  BITCOIN_TRANSFER_AMOUNT_INVALID: 'Enter an amount above zero with at most 8 decimal places.',
  BITCOIN_TRANSFER_INSUFFICIENT_SPENDABLE: 'Not enough spendable bitcoin for this amount and the network fee.',
  BITCOIN_TRANSFER_NO_SPENDABLE_BITCOIN: 'This wallet has no spendable plain bitcoin right now.',
  BITCOIN_TRANSFER_OUTPUT_DUST: 'This amount is below the Bitcoin dust limit. Send a larger amount.',
  BITCOIN_UTXO_CLASSIFIER_NOT_CONFIGURED: 'Bitcoin sending is not available yet: FloFi cannot verify which coins carry inscriptions, Runes or other assets.',
  BITCOIN_TRANSFER_NOT_ENABLED: 'Bitcoin sending is not available on this deployment yet.',
  BITCOIN_TRANSFER_MAINNET_EXECUTION_NOT_ENABLED: 'Bitcoin sending is not enabled on this deployment yet. Your estimate is real; nothing was signed.',
  BITCOIN_TRANSFER_REVIEW_EXPIRED: 'This Review expired. Estimate again for a current fee.',
  BITCOIN_TRANSFER_INPUTS_CHANGED_SIMULATE_AGAIN: 'Your wallet’s coins changed since the estimate. Estimate again.',
  BITCOIN_TRANSFER_OUTPOINT_RESERVED: 'Some of these coins are reserved by another transfer in progress. Estimate again.',
  BITCOIN_TRANSFER_WALLET_CHANGED: 'The selected wallet changed since the estimate. Estimate again.',
  BITCOIN_TRANSFER_TRANSACTION_CHANGED: 'The signed transaction does not match your Review. Nothing was sent.',
  BITCOIN_TRANSFER_FEE_RATE_INVALID: 'Enter a rate from 1 to 10,000 sat/vB, with at most 2 decimal places.',
  BITCOIN_TRANSFER_RECIPIENT_REPEATED: 'An address appears more than once in this batch. Pay each recipient once.',
  ...FEE_HELP_REFUSALS,
  EXECUTION_PAUSED: 'New transactions are paused on FloFi right now. Nothing was sent.',
};
const message = (cause: unknown) => {
  const code = cause instanceof Error ? cause.message : String(cause);
  return MESSAGES[code] ?? (code.startsWith('UNIVERSAL_RPC_BITCOIN') || code === 'BITCOIN_TRANSFER_SERVICE_UNAVAILABLE'
    ? 'Bitcoin network data is temporarily unavailable. Try again shortly.' : 'The Bitcoin transfer could not continue. Nothing new was signed.');
};

export function BitcoinSend({ locked = false, onContinue, handoffId, owner, wallet = 'UNISAT', currentPrivyToken, prefill, showForm = true, trackLatest = false, raiseLatest = false }: { owner: string;
  /** The wallet that proved `owner`: it signs. */ wallet?: BitcoinConnectorId;
  locked?: boolean; onContinue?: (() => void) | undefined; handoffId?: string | undefined; currentPrivyToken(): Promise<string | null>; prefill?: BitcoinSendPrefill | undefined;
  /** The chat's confirmations answer shows the transfers only; the form stays one click away. */
  showForm?: boolean;
  /** Follow the newest transfer that is still being observed (the chat's "show my transfer's confirmations"). */
  trackLatest?: boolean;
  /** P06: with `trackLatest`, open the ways to raise its fee (the chat's "speed up my transfer"). */ raiseLatest?: boolean }) {
  const { t } = useLocale();
  const form = useId(), walletName = bitcoinConnector(wallet).name, payments = prefill?.payments;
  const [spendable, setSpendable] = useState<BitcoinSpendable | null>(null);
  const [recipient, setRecipient] = useState(prefill?.recipient ?? '');
  const [saved, setSaved] = useState<readonly { readonly id: string; readonly label: string; readonly address: string }[]>([]);
  const [unit, setUnit] = useState<'BTC' | 'SATS'>('BTC');
  const [typed, setTyped] = useState(prefill?.amount?.kind === 'SATS' ? formatBtc(prefill.amount.sats) : '');
  const [share, setShare] = useState<number | null>(prefill?.amount?.kind === 'PERCENT' ? prefill.amount.percent : null);
  const [record, setRecord] = useState<BitcoinTransferRecord | null>(null);
  const [fee, setFee] = useState<BitcoinFeeChoice | null>(prefill?.fee ?? STANDARD_FEE);
  /** P06: the pending transfer whose fee is being raised. */ const [raising, setRaising] = useState<BitcoinTransferRecord | null>(null);
  const [history, setHistory] = useState<readonly BitcoinTransferRecord[]>([]);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [formOpen, setFormOpen] = useState(showForm);
  const [price, setPrice] = useState<number | null>(null);
  useEffect(() => { void bitcoinUsdPrice().then(result => { if (result.ok) setPrice(result.value.usd); }).catch(() => undefined); }, []);
  /** An approval is looked up before anything can be estimated for it: it may already have its transaction. */
  const [lookup, setLookup] = useState<'READING' | 'FAILED' | 'DONE'>(handoffId ? 'READING' : 'DONE');
  /** The last step was opened by a press here, so the next one takes the focus. */ const [stepped, setStepped] = useState(false);
  const pending = useRef(false);
  const token = useRef(currentPrivyToken);
  useEffect(() => { token.current = currentPrivyToken; }, [currentPrivyToken]);

  // The standard rate is what every flow runtime uses when none is named, so only another choice is sent.
  const chosenFee = fee && !(fee.kind === 'LEVEL' && fee.level === 'STANDARD') ? fee : undefined, feeKey = JSON.stringify(chosenFee ?? null);
  /** P05: what changes the transaction ends its Review, here and on the server, so an older one can no longer be authorized. */
  const drop = () => {
    if (record && view?.phase === 'REVIEW') void bitcoinTransferInvalidate(record.id).catch(() => undefined);
    setRecord(null);
  };

  const lastSpendable = useRef(0), spendableRead = useRef(0);
  const loadSpendable = useCallback(async () => {
    lastSpendable.current = Date.now();
    const read = ++spendableRead.current;
    try {
      const choice = JSON.parse(feeKey) as BitcoinFeeChoice | null;
      const balance = valueOf(await (choice ? bitcoinTransferSpendable(await token.current(), owner, undefined, choice) : bitcoinTransferSpendable(await token.current(), owner)));
      if (read === spendableRead.current) setSpendable(balance);
    } catch (cause) { if (read === spendableRead.current) { setSpendable(null); setNotice(message(cause)); } }
  }, [owner, feeKey]);
  const raiseAsked = useRef(raiseLatest);
  useEffect(() => { if (raiseAsked.current && record && view?.mayRaiseFee) { raiseAsked.current = false; setRaising(record); } });
  /** Read-only observation of one of the owner's transfers (never a resend). */
  const refreshOne = useCallback(async (id: string) => {
    const observed = await bitcoinTransferObserve(id).catch(() => null);
    if (!observed?.ok) return;
    setHistory(current => current.map(entry => entry.id === observed.value.id ? observed.value : entry));
    setRecord(current => current?.id === observed.value.id ? observed.value : current);
  }, []);
  const loadHistory = useCallback(async () => {
    if (locked && !handoffId) return;
    const result = await bitcoinTransferList().catch(() => null);
    if (!result?.ok) { if (locked) setLookup('FAILED'); return; }
    if (locked) {
      // An approval is one payment: opened again, it shows the transaction it already has instead of a form that could make another.
      const paid = approvalTransfer(result.value.filter(item => item.review.handoffId === handoffId));
      if (paid) { setRecord(current => current && !['REVIEW', 'CANCELLED'].includes(bitcoinTransferView(current, 6).phase) ? current : paid); void refreshOne(paid.id); }
      setLookup('DONE');
      return;
    }
    const mine = result.value.filter(item => item.review.owner === owner);
    setHistory(mine);
    // Unresolved transfers are observed again whenever the owner opens their wallet, however old (the worker also keeps observing them).
    for (const item of mine.filter(entry => bitcoinTransferView(entry, 6).observing).slice(0, 3)) void refreshOne(item.id);
    if (trackLatest) setRecord(current => current ?? mine.find(item => bitcoinTransferView(item, 6).observing) ?? null);
  }, [owner, trackLatest, refreshOne, locked, handoffId]);
  // Its own effect: the balance is read again for each fee, and nothing else is.
  useEffect(() => { void loadSpendable(); }, [loadSpendable]);
  useEffect(() => {
    void loadHistory();
    void listSavedRecipients().then(result => {
      if (result.ok) setSaved(result.value.filter(item => item.ecosystem === 'BITCOIN').map(({ id, label, address }) => ({ id, label, address })));
    }).catch(() => undefined);
  }, [loadHistory]);

  const finalDepth = spendable?.finalConfirmations ?? 6;
  const view = record ? bitcoinTransferView(record, finalDepth) : null;
  useEffect(() => watchPortfolio(settled => {
    if (!pending.current && (settled || Date.now() - lastSpendable.current >= POLL_MS)) void loadSpendable();
  }), [loadSpendable]);
  useEffect(() => { if (view?.phase === 'COMPLETE') revalidatePortfolio(); }, [view?.phase, record?.id]);
  // The server's record is the only status: while it still needs observation, ask the server to observe it (the worker does the same unattended).
  useEffect(() => {
    if (!record || !view?.observing) return;
    const id = record.id;
    const timer = window.setTimeout(() => {
      void bitcoinTransferObserve(id).then(result => { if (result.ok) setRecord(result.value); });
    }, POLL_MS);
    return () => window.clearTimeout(timer);
  }, [record, view?.observing]);

  async function act(work: () => Promise<void>) {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setNotice(null);
    try { await work(); } catch (cause) { setNotice(message(cause)); if (handoffId && cause instanceof Error && cause.message === 'BITCOIN_TRANSFER_APPROVAL_ALREADY_USED') void loadHistory(); }
    finally { pending.current = false; setBusy(false); }
  }

  function requested(): BitcoinTransferAmount {
    if (share !== null) return { kind: 'PERCENT', percent: share };
    const sats = parseBitcoinAmount(typed, unit);
    return sats ? { kind: 'SATS', sats } : fail('BITCOIN_TRANSFER_AMOUNT_INVALID');
  }
  const estimate = () => act(async () => {
    drop();
    if (!fee) fail('BITCOIN_TRANSFER_FEE_RATE_INVALID');
    const next = valueOf(await bitcoinTransferSimulate(await token.current(), { owner, recipient: recipient.trim(), amount: requested(), ...payments ? { payments } : {}, ...chosenFee ? { fee: chosenFee } : {} }, handoffId));
    setRecord(next);
  });
  /** Review accepted → outpoints reserved and PREPARED durable → the wallet signs the exact PSBT → the server verifies and broadcasts once. */
  const sign = (reviewed: BitcoinTransferRecord) => act(async () => {
    if (Date.now() >= Date.parse(reviewed.review.expiresAt)) fail('BITCOIN_TRANSFER_REVIEW_EXPIRED');
    await bitcoinConnector(wallet).ready(owner);
    setRecord(valueOf(await bitcoinTransferReview(reviewed.id, reviewed.review.commitment)));
    const started = await bitcoinTransferBegin(await token.current(), reviewed.id, owner);
    if (!started.ok) {
      // A refused Authorize may have cancelled the run on the server (inputs changed or reserved elsewhere): show the server's record, not the old Review.
      const current = await bitcoinTransferStatus(reviewed.id).catch(() => null);
      if (current?.ok) setRecord(current.value);
      return fail(started.code);
    }
    const begun = started.value;
    setRecord(begun.record);
    let signed: string;
    try { signed = await signWith(wallet, { owner, psbtHex: begun.psbtHex, toSignInputs: begun.toSignInputs }); }
    catch (cause) {
      const code = walletCode(cause);
      const released = await bitcoinTransferWalletFailure(reviewed.id, code);
      if (released.ok) setRecord(released.value);
      return fail(code);
    }
    // A lost answer is not a refusal: the transaction may be out, and only the server's record says so.
    const submitted = await bitcoinTransferSubmit(reviewed.id, signed).catch(() => ({ ok: false as const, code: 'BITCOIN_TRANSFER_SERVICE_UNAVAILABLE' }));
    if (!submitted.ok) {
      // The signed bytes may already be durable and broadcast (a lost response): show the server's record, which keeps being observed.
      const current = await bitcoinTransferStatus(reviewed.id).catch(() => null);
      if (current?.ok) setRecord(current.value);
      void loadHistory();
      return fail(submitted.code);
    }
    setRecord(submitted.value);
    void loadHistory();
    void loadSpendable();
  });

  const review = record?.review, recovery = review?.recovery;
  const expired = review ? Date.now() >= Date.parse(review.expiresAt) : false;
  const windowOf = (blocks: number | null) => { const { text, values } = bitcoinFeeWindow(blocks); return t(text, ...values); };
  /** From a version with a higher fee back to the transfer it was for, as the server has it now. */
  const backTo = (id: string) => {
    setStepped(true); setRecord(history.find(item => item.id === id) ?? null);
    void bitcoinTransferStatus(id).then(current => { if (current.ok) setRecord(current.value); }).catch(() => undefined);
  };
  const editing = lookup === 'DONE' && !raising && !recovery && (!record || view?.phase === 'REVIEW' || view?.phase === 'CANCELLED');
  return <section aria-busy={busy} aria-labelledby={`${form}-title`}>
    <h3 id={`${form}-title`}>{t(payments ? 'Batch Payment in Bitcoin' : 'Send Bitcoin')}</h3>
    {spendable ? <dl className={styles.identity}>
      <div><dt>{t('Spendable balance')}</dt><dd>{btc(spendable.spendableSats)}{usdOf(spendable.spendableSats, price)}</dd></div>
      {spendable.reservedSats !== '0' && <div><dt>{t('Reserved by transfers in progress')}</dt><dd>{btc(spendable.reservedSats)}</dd></div>}
      <div><dt>{t('Maximum you can send now')}</dt><dd>{spendable.maxSendableSats ? btc(spendable.maxSendableSats) : '—'}</dd></div>
      <div><dt>{t('Network fee rate')}</dt><dd>{t('{0} sat/vB', spendable.feeRateSatPerVbyte)}</dd></div>
    </dl> : !notice && <p className={styles.note} role="status">{t('Reading spendable bitcoin…')}</p>}
    <p className={styles.note}>{t('Only plain bitcoin is spendable: coins carrying inscriptions, Runes or other assets are never selected.')}</p>
    {price !== null && <p className={styles.note}>{t('US dollar values use CoinGecko’s native Bitcoin price and are for reference only.')}</p>}
    {lookup === 'READING' && !record && <p className={styles.note} role="status">{t('Checking whether this approval already has a transaction…')}</p>}
    {lookup === 'FAILED' && !record && <div className={styles.controls}><p className={styles.note} role="alert">{t('FloFi could not check whether this approval already has a transaction.')}</p>
      <button type="button" className="ux-button ux-button-small" onClick={() => { setLookup('READING'); void loadHistory(); }}>{t('Try again')}</button></div>}
    {!formOpen ? <div className={styles.controls}><button type="button" className="ux-button ux-button-small" onClick={() => setFormOpen(true)}>
      {t('Send Bitcoin')}</button></div>
    : editing ? <form className={styles.bitcoinSend} onSubmit={event => { event.preventDefault(); void estimate(); }}>
      {/* The Review below lists them again, as they will be signed: once is enough. */}
      {payments ? view?.phase !== 'REVIEW' && <Payments payments={payments} price={price}/> : <>
      <label htmlFor={`${form}-recipient`}>{t('Recipient Bitcoin address')}</label>
      <input id={`${form}-recipient`} readOnly={locked || busy} value={recipient} spellCheck={false} autoComplete="off" placeholder={t('Bitcoin address (bc1…, 1… or 3…)')}
        onChange={event => { setRecipient(event.currentTarget.value); drop(); }}/>
      {!locked && saved.length > 0 && <label>{t('Saved Bitcoin recipients')} <select value="" disabled={busy} onChange={event => {
        const chosen = saved.find(item => item.id === event.currentTarget.value);
        if (chosen) { setRecipient(chosen.address); drop(); }
      }}><option value="">{t('Choose a saved recipient')}</option>
        {saved.map(item => <option key={item.id} value={item.id}>{item.label} · {short(item.address)}</option>)}</select></label>}
      <label htmlFor={`${form}-amount`}>{t('Amount')}</label>
      <div className={styles.controls}>
        <input id={`${form}-amount`} inputMode="decimal" readOnly={locked || busy} value={share !== null ? '' : typed} autoComplete="off"
          placeholder={share !== null ? t('{0}% of your spendable balance', share) : unit === 'BTC' ? '0.001' : '10,000'}
          onChange={event => { setTyped(event.currentTarget.value); setShare(null); drop(); }}/>
        <select disabled={locked || busy} aria-label={t('Amount unit')} value={unit} onChange={event => { setUnit(event.currentTarget.value as 'BTC' | 'SATS'); drop(); }}>
          <option value="BTC">BTC</option><option value="SATS">{t('satoshis')}</option></select>
      </div>
      {!locked && <div className={styles.controls} role="group" aria-label={t('Amount shortcuts')}>
        {([25, 50, 100] as const).map(percent => <button key={percent} type="button" aria-pressed={share === percent}
          className="ux-button ux-button-small" disabled={busy} onClick={() => { setShare(percent); setTyped(''); drop(); }}>
          {percent === 25 ? '25%' : percent === 50 ? t('Half') : t('Max')}</button>)}
      </div>}</>}
      <BitcoinFeePicker rates={spendable?.feeRates ?? null} choice={fee} disabled={busy} onChoice={choice => { setFee(choice); drop(); }}/>
      <div className={styles.controls}><button type="submit" className="ux-button ux-button-small" disabled={busy || !fee || (!payments && (!recipient.trim() || (share === null && !typed.trim())))}>
        {t('Estimate transfer')}</button></div>
    </form> : null}
    {review && view?.phase === 'REVIEW' && !raising && <div className={styles.bitcoinReview} role="group" aria-label={t('Review Bitcoin transfer')}>
      <StepHeading key={record!.id} focus={Boolean(recovery)}>{t(recovery ? 'Review the higher fee' : 'Review')}</StepHeading>
      {review.payments && <Payments payments={review.payments} price={price}/>}
      <dl className={styles.identity}>
        <div><dt>{t('Network')}</dt><dd>{t('Bitcoin')}</dd></div>
        <div><dt>{t('From')}</dt><dd><code>{short(review.owner)}</code> · {walletName}</dd></div>
        {recovery && <div><dt>{t('Transaction it helps')}</dt><dd><a href={`${BITCOIN_EXPLORER_TX}${recovery.txid}`} target="_blank" rel="noopener noreferrer"
          aria-label={t('View Bitcoin transaction {0}', recovery.txid)}>{short(recovery.txid)}</a></dd></div>}
        {recovery?.kind === 'CPFP' ? <div><dt>{t('Returns to you')}</dt><dd>{btc(review.amountSats)}{usdOf(review.amountSats, price)}</dd></div> : <>
          {!review.payments && <div><dt>{t('To')}</dt><dd><code className={styles.bitcoinAddress}>{review.recipient}</code></dd></div>}
          <div><dt>{t(review.payments ? 'Total to {0} recipients' : 'Amount', review.payments?.length ?? 1)}</dt><dd>{btc(review.amountSats)} ({t('{0} sats', formatSats(review.amountSats))}){usdOf(review.amountSats, price)}</dd></div></>}
        {recovery && <div><dt>{t('Fee it pays now')}</dt><dd>{btc(recovery.originalFeeSats)}{usdOf(recovery.originalFeeSats, price)}</dd></div>}
        {recovery && <div><dt>{t('Additional fee')}</dt><dd><strong>{btc(recovery.additionalFeeSats)}</strong>{usdOf(recovery.additionalFeeSats, price)}</dd></div>}
        {recovery?.kind !== 'CPFP' && <div><dt>{t('Network fee')}</dt><dd>{btc(review.feeSats)}{usdOf(review.feeSats, price)} · {t('{0} sat/vB', review.feeRateSatPerVbyte)}
          {review.fee?.choice.kind === 'LEVEL' && <> · {t(BITCOIN_FEE_LABELS[review.fee.choice.level])}</>}</dd></div>}
        {recovery?.kind === 'CPFP' && <div><dt>{t('Rate of the two together')}</dt><dd>{t('{0} sat/vB', recovery.effectiveFeeRate)}</dd></div>}
        {review.fee && <div><dt>{t('Estimated confirmation')}</dt><dd>{windowOf(review.fee.targetBlocks)}</dd></div>}
        <div><dt>{t('FloFi fee')}</dt><dd>{t('None on Bitcoin transfers')}</dd></div>
        <div><dt>{t(recovery?.kind === 'CPFP' ? 'Leaves your wallet as a fee' : 'Total leaving your wallet')}</dt><dd><strong>{btc(review.debitSats)}</strong>{usdOf(review.debitSats, price)}</dd></div>
        {recovery?.kind !== 'CPFP' && review.changeSats !== '0' && <div><dt>{t('Change that returns to you')}</dt><dd>{btc(review.changeSats)}</dd></div>}
        {!recovery && <div><dt>{t('Estimated spendable balance after')}</dt><dd>{btc(review.remainingSpendableSats)}{usdOf(review.remainingSpendableSats, price)}</dd></div>}
      </dl>
      <p className={styles.note}>{recovery ? t(recovery.kind === 'RBF' ? 'It pays the same people the same amounts. Only one of the two versions can be paid.' : 'The people you paid are not affected: this only spends your own change.')
        : t('A Bitcoin payment cannot be reversed: check the address. Complete after {0} Bitcoin confirmations.', finalDepth)}</p>
      <p className={styles.note}>{t('The confirmation time is an estimate from the network’s current fees, not a promise.')}</p>
      {expired ? <p className={styles.note} role="alert">{t(recovery ? 'This Review expired. Go back and raise the fee again.' : 'This Review expired. Estimate again for a current fee.')}</p> : null}
      <div className={styles.controls}>
        {onContinue && !recovery ? <button type="button" className="ux-button" disabled={busy || expired} onClick={onContinue}>{t('Continue to authorization')}</button>
          : <button type="button" className="ux-button" disabled={busy || expired} onClick={() => void sign(record!)}>{t('Sign in {0} and send', walletName)}</button>}
        <button type="button" className="ux-button ux-button-small" disabled={busy} onClick={() => { drop(); if (recovery) backTo(recovery.of); }}>
          {t(locked || recovery ? 'Cancel' : 'Change recipient or amount')}</button>
      </div>
    </div>}
    {raising ? <BitcoinFeeHelp key={raising.id} record={raising} focus={stepped} currentPrivyToken={() => token.current()} onClose={() => { setStepped(true); setRaising(null); }}
      onReview={next => { setHistory(current => current.some(item => item.id === raising.id) ? current : [raising, ...current]); setRaising(null); setRecord(next); }}/>
    : record && view && view.phase !== 'REVIEW' && <BitcoinTransferProgressView record={record} finalDepth={finalDepth} busy={busy}
      focus={stepped} walletName={walletName} onRaiseFee={() => { setNotice(null); setStepped(true); setRaising(record); }}
      onCancel={() => void act(async () => setRecord(valueOf(await bitcoinTransferWalletFailure(record.id, 'BITCOIN_WALLET_REJECTED'))))}
      onRebroadcast={() => void act(async () => setRecord(valueOf(await bitcoinTransferRebroadcast(record.id))))}
      {...recovery && ['CANCELLED', 'NOT_EXECUTED'].includes(view.phase) ? { doneLabel: 'Back to the transfer' } : {}}
      onDone={recovery && ['CANCELLED', 'NOT_EXECUTED'].includes(view.phase) ? () => { setNotice(null); backTo(recovery.of); } : locked && !['CANCELLED', 'NOT_EXECUTED'].includes(view.phase) ? undefined : () => { setRecord(null); if (!locked) { setTyped(''); setShare(null); } void loadSpendable(); }}/>}
    {notice && <p className={styles.note} role="alert">{t(notice, walletName)}</p>}
    {busy && <p className={styles.note} role="status">{t('Waiting for your Bitcoin wallet…')}</p>}
    {!locked && history.length > 0 && <section>
      <h3>{t('Bitcoin transfers')}</h3>
      <ul className={`ux-list ${styles.holdings}`}>
        {history.map(item => {
          const itemView = bitcoinTransferView(item, finalDepth), itemLabel = bitcoinTransferPhaseLabel(itemView);
          return <li key={item.id} className={styles.bitcoinTx}>
            {itemView.txid ? <a href={`${BITCOIN_EXPLORER_TX}${itemView.txid}`} target="_blank" rel="noopener noreferrer"
              aria-label={t('View Bitcoin transaction {0}', itemView.txid)}>{itemView.txid.slice(0, 8)}…{itemView.txid.slice(-6)}</a> : <span>{short(item.review.recipient)}</span>}
            {item.review.payments && <span>{t('{0} recipients', item.review.payments.length)}</span>}
            {item.review.recovery && <span>{t(item.review.recovery.kind === 'RBF' ? 'Higher fee' : 'Fee paid from your change')}</span>}
            <span>{t(itemLabel.text, ...itemLabel.values)}</span>
            <strong>−{btc(item.review.debitSats)}</strong>
            {itemView.observing && <button type="button" className="ux-button ux-button-small" onClick={() => { setRaising(null); setRecord(item); }}>{t('Track')}</button>}
            {itemView.observing && <button type="button" className="ux-button ux-button-small" disabled={busy} onClick={() => void refreshOne(item.id)}>{t('Check now')}</button>}
          </li>;
        })}
      </ul>
    </section>}
  </section>;
}

/** The transaction an approval already has, the one that says most first; null when none was signed or the ones that were provably paid nobody. */
const SAYS_MOST = ['COMPLETE', 'CONFIRMING', 'MEMPOOL', 'BROADCASTING', 'SUBMISSION_UNKNOWN', 'OTHER_VERSION_PENDING', 'AWAITING_SIGNATURE', 'PAID_BY_OTHER_VERSION', 'PAID_DIFFERENTLY'];
function approvalTransfer(records: readonly BitcoinTransferRecord[]): BitcoinTransferRecord | null {
  const placed = records.map(record => ({ record, place: SAYS_MOST.indexOf(bitcoinTransferView(record, 6).phase) })).filter(({ place }) => place >= 0);
  return placed.sort((a, b) => a.place - b.place)[0]?.record ?? null;
}
/** P04: each payment of a batch: who is paid and exactly how much. */
function Payments({ payments, price }: { payments: readonly BitcoinPaymentLine[]; price: number | null }) {
  const { t } = useLocale();
  return <ol className={`ux-list ${styles.holdings}`} aria-label={t('Payments')}>{payments.map((payment, index) => <li key={payment.recipient} className={styles.bitcoinTx}>
    <span>{index + 1}</span><code className={styles.bitcoinAddress}>{payment.recipient}</code>
    <strong>{btc(payment.amountSats)}{usdOf(payment.amountSats, price)}</strong></li>)}</ol>;
}

/** What an approval already has, for a browser whose Bitcoin wallet is closed, on another account or not installed: the transaction is the account's, not the wallet's. */
export function BitcoinApprovalTransfer({ handoffId, children }: { handoffId: string; /** What is offered when it has none. */ children: ReactNode }) {
  const { t } = useLocale(), [found, setFound] = useState<BitcoinTransferRecord | null | undefined>(undefined);
  useEffect(() => {
    let active = true;
    void bitcoinTransferList().then(result => { if (active) setFound(result.ok ? approvalTransfer(result.value.filter(item => item.review.handoffId === handoffId)) : null); }, () => { if (active) setFound(null); });
    return () => { active = false; };
  }, [handoffId]);
  if (found === undefined) return <p className={styles.note} role="status">{t('Checking whether this approval already has a transaction…')}</p>;
  return found ? <BitcoinTransferProgressView record={found} finalDepth={6} busy={false}/> : <>{children}</>;
}
export function BitcoinTransferProgressView({ record, finalDepth, busy, focus = false, walletName = '', doneLabel, onRebroadcast, onRaiseFee, onCancel, onDone }: { record: BitcoinTransferRecord; finalDepth: number; busy: boolean;
  /** It took the place of the step the owner left. */ focus?: boolean; walletName?: string; doneLabel?: string;
  onRebroadcast?: (() => void) | undefined; /** Gives up a request the wallet never answered (the page was closed while it was open). */ onCancel?: (() => void) | undefined; /** P06: opens the ways to raise the fee of a transfer that waits in the mempool. */ onRaiseFee?: (() => void) | undefined; /** Absent: this card is one payment, already made or on its way. */ onDone?: (() => void) | undefined }) {
  const { t } = useLocale();
  const view = bitcoinTransferView(record, finalDepth), label = bitcoinTransferPhaseLabel(view), review = record.review;
  const terminal = ['COMPLETE', 'NOT_EXECUTED', 'PAID_BY_OTHER_VERSION', 'PAID_DIFFERENTLY', 'CANCELLED'].includes(view.phase);
  // What the wallet answered is already said beside the card; why the server ended it is said here.
  const why = view.phase === 'CANCELLED' && view.error && !view.error.startsWith('BITCOIN_WALLET_') ? MESSAGES[view.error] : undefined;
  return <div className={styles.bitcoinReview} aria-live="polite">
    <StepHeading focus={focus}>{t(view.phase === 'COMPLETE' ? 'Bitcoin transfer complete' : 'Bitcoin transfer')}</StepHeading>
    <p className={styles.note} role="status">{t(label.text, ...label.values)}</p>
    {why && <p className={styles.note}>{t(why, walletName)}</p>}
    {view.phase === 'CONFIRMING' && <progress max={finalDepth} value={Math.min(view.confirmations, finalDepth)} aria-label={t('Bitcoin confirmations')}/>}
    {view.reorganized && !terminal && <p className={styles.note}>{t('The block holding this transaction changed. FloFi keeps following the chain.')}</p>}
    {review.payments && <Payments payments={review.payments} price={null}/>}
    <dl className={styles.identity}>
      {!review.payments && review.recovery?.kind !== 'CPFP' && <div><dt>{t('To')}</dt><dd><code className={styles.bitcoinAddress}>{review.recipient}</code></dd></div>}
      <div><dt>{t(review.recovery?.kind === 'CPFP' ? 'Returns to you' : 'Sent amount')}</dt><dd>{btc(review.amountSats)}</dd></div>
      <div><dt>{t('Network fee')}</dt><dd>{btc(review.feeSats)}</dd></div>
      <div><dt>{t('FloFi fee')}</dt><dd>{t('None on Bitcoin transfers')}</dd></div>
      {view.txid && <div><dt>{t('Transaction')}</dt><dd><a href={`${BITCOIN_EXPLORER_TX}${view.txid}`} target="_blank" rel="noopener noreferrer"
        aria-label={t('View Bitcoin transaction {0}', view.txid)}>{view.txid.slice(0, 10)}…{view.txid.slice(-8)}</a></dd></div>}
    </dl>
    {view.observing && <p className={styles.note}>{t('You can close FloFi: the transfer keeps being tracked and its receipt stays in your history.')}</p>}
    <div className={styles.controls}>
      {onRaiseFee && view.mayRaiseFee && <button type="button" className="ux-button ux-button-small" disabled={busy} onClick={onRaiseFee}>{t('Raise the fee')}</button>}
      {onCancel && view.phase === 'AWAITING_SIGNATURE' && !busy && <button type="button" className="ux-button ux-button-small" onClick={onCancel}>{t('Cancel this request')}</button>}
      {onRebroadcast && view.canRebroadcast && <button type="button" className="ux-button ux-button-small" disabled={busy} onClick={onRebroadcast}>
        {t('Send the same signed transaction again')}</button>}
      {onDone && (terminal || view.observing) && <button type="button" className="ux-button ux-button-small" disabled={busy} onClick={onDone}>
        {t(doneLabel ?? (terminal ? 'New transfer' : 'Hide'))}</button>}
    </div>
  </div>;
}
