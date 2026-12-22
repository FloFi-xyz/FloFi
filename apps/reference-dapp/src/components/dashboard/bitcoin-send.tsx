// SPDX-License-Identifier: AGPL-3.0-only
'use client';
/**
 * BUILD-BITCOIN-WALLET-003 (P07): Send Bitcoin from a proven UniSat Native SegWit address — native BTC on Bitcoin Mainnet only.
 *
 * Estimate (Prepare + Validate on the server: verified plain-BTC outpoints, live fee rate, exact unsigned transaction) → Review (the exact
 * recipient, amount, network fee, FloFi fee, total debit and remaining balance) → the owner signs THAT PSBT in UniSat → the server verifies the
 * signed bytes against the Review and broadcasts them once → confirmations are read from the server's durable record, which the worker keeps
 * reconciling with this page closed. Nothing here holds a key, builds a transaction or decides a status.
 */
import { revalidatePortfolio, watchPortfolio } from '../../appv2/portfolio-store';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { bitcoinTransferBegin, bitcoinTransferList, bitcoinTransferObserve, bitcoinTransferRebroadcast, bitcoinTransferReview, bitcoinTransferSimulate,
  bitcoinTransferSpendable, bitcoinTransferStatus, bitcoinTransferSubmit, bitcoinTransferWalletFailure, bitcoinUsdPrice } from '../../app/bitcoin-transfer-action';
import { listSavedRecipients } from '../../app/recipient-action';
import { btcUsdValue, formatBtc, formatSats, parseBitcoinAmount, type BitcoinTransferAmount } from '../../domain/bitcoin-amount';
import { BITCOIN_EXPLORER_TX, bitcoinTransferPhaseLabel, bitcoinTransferView } from '../../domain/bitcoin-transfer-status';
import { useLocale } from '../../i18n/locale';
import type { BitcoinSpendable, BitcoinTransferRecord } from '../../server/bitcoin-wallet/transfer-service';
import styles from './portfolio-widget.module.css';

type Result<T> = { ok: true; value: T } | { ok: false; code: string };
type UniSatSigner = {
  getChain(): Promise<{ enum?: string }>;
  getAccounts(): Promise<string[]>;
  signPsbt(psbtHex: string, options: { autoFinalized: boolean; toSignInputs: readonly { index: number; address: string }[] }): Promise<string>;
};
/** A prefilled request (from the chat): shown for the owner to check, never sent without the same Review and signature. */
export type BitcoinSendPrefill = { readonly recipient?: string | undefined; readonly amount?: BitcoinTransferAmount | undefined };

const POLL_MS = 30_000;
const fail = (value: string): never => { throw new Error(value); };
const valueOf = <T,>(result: Result<T>): T => result.ok ? result.value : fail(result.code);
const uniSat = () => (window as Window & { unisat?: Partial<UniSatSigner> }).unisat;
const btc = (sats: string) => `${formatBtc(sats)} BTC`;
const short = (text: string) => `${text.slice(0, 10)}…${text.slice(-8)}`;
const dollars = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 2 });
/** "≈ $12.34" at CoinGecko's native `bitcoin` price (display only), or nothing when no price is available. */
export function usdOf(sats: string, priceUsd: number | null): string {
  const value = btcUsdValue(sats, priceUsd);
  return value === null ? '' : ` ≈ ${dollars.format(value)}`;
}

/** UniSat must still be on Bitcoin Mainnet with the reviewed address selected (account and network switches are refused, never followed). */
export async function signer(owner: string): Promise<UniSatSigner> {
  const wallet = uniSat();
  if (!wallet || typeof wallet.signPsbt !== 'function' || typeof wallet.getAccounts !== 'function' || typeof wallet.getChain !== 'function')
    return fail('BITCOIN_CONNECTOR_MISSING');
  const [accounts, chain] = await Promise.all([wallet.getAccounts(), wallet.getChain()]);
  if (chain.enum !== 'BITCOIN_MAINNET') return fail('BITCOIN_WALLET_NETWORK_CHANGED');
  if (accounts[0] !== owner) return fail('BITCOIN_WALLET_ACCOUNT_CHANGED');
  return wallet as UniSatSigner;
}
/** A closed code for what the wallet returned instead of a signature (UniSat rejects with code 4001 when the owner declines). */
export function walletCode(cause: unknown): string {
  const message = cause instanceof Error ? cause.message : '';
  if (/^BITCOIN_[A-Z0-9_]{2,70}$/.test(message)) return message;
  const code = typeof cause === 'object' && cause !== null ? (cause as { code?: unknown }).code : undefined;
  return code === 4001 || /reject|cancel|denied/i.test(message) ? 'BITCOIN_WALLET_REJECTED' : 'BITCOIN_WALLET_SIGNING_FAILED';
}

const MESSAGES: Readonly<Record<string, string>> = {
  BITCOIN_CONNECTOR_MISSING: 'Open FloFi in a browser with the UniSat extension.',
  BITCOIN_WALLET_NETWORK_CHANGED: 'Switch UniSat to Bitcoin Mainnet and try again.',
  BITCOIN_WALLET_ACCOUNT_CHANGED: 'UniSat has a different account selected. Select the reviewed address and estimate again.',
  BITCOIN_WALLET_REJECTED: 'You declined the signature in UniSat. Nothing was sent.',
  BITCOIN_WALLET_SIGNING_FAILED: 'UniSat did not return a signed transaction. Nothing was sent.',
  BITCOIN_WALLET_SIGNING_UNAVAILABLE: 'Sending from the FloFi embedded Bitcoin wallet is not available yet. Export it or use UniSat to send.',
  BITCOIN_WALLET_ADDRESS_UNSUPPORTED: 'Sending is available from a Native SegWit (bc1q) address.',
  BITCOIN_WALLET_PROOF_REQUIRED: 'Reconnect your Bitcoin wallet to use this address.',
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
  BITCOIN_TRANSFER_BUSY: 'This transfer is being updated in another tab. Try again in a moment.',
  EXECUTION_PAUSED: 'New transactions are paused on FloFi right now. Nothing was sent.',
};
const message = (cause: unknown) => {
  const code = cause instanceof Error ? cause.message : String(cause);
  return MESSAGES[code] ?? (code.startsWith('UNIVERSAL_RPC_BITCOIN') || code === 'BITCOIN_TRANSFER_SERVICE_UNAVAILABLE'
    ? 'Bitcoin network data is temporarily unavailable. Try again shortly.' : 'The Bitcoin transfer could not continue. Nothing new was signed.');
};

export function BitcoinSend({ locked = false, onContinue, handoffId, owner, currentPrivyToken, prefill, showForm = true, trackLatest = false }: { owner: string;
  locked?: boolean; onContinue?: (() => void) | undefined; handoffId?: string | undefined; currentPrivyToken(): Promise<string | null>; prefill?: BitcoinSendPrefill | undefined;
  /** The chat's confirmations answer shows the transfers only; the form stays one click away. */
  showForm?: boolean;
  /** Follow the newest transfer that is still being observed (the chat's "show my transfer's confirmations"). */
  trackLatest?: boolean }) {
  const { t } = useLocale();
  const form = useId();
  const [spendable, setSpendable] = useState<BitcoinSpendable | null>(null);
  const [recipient, setRecipient] = useState(prefill?.recipient ?? '');
  const [saved, setSaved] = useState<readonly { readonly id: string; readonly label: string; readonly address: string }[]>([]);
  const [unit, setUnit] = useState<'BTC' | 'SATS'>('BTC');
  const [typed, setTyped] = useState(prefill?.amount?.kind === 'SATS' ? formatBtc(prefill.amount.sats) : '');
  const [share, setShare] = useState<number | null>(prefill?.amount?.kind === 'PERCENT' ? prefill.amount.percent : null);
  const [record, setRecord] = useState<BitcoinTransferRecord | null>(null);
  const [history, setHistory] = useState<readonly BitcoinTransferRecord[]>([]);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [formOpen, setFormOpen] = useState(showForm);
  const [price, setPrice] = useState<number | null>(null);
  useEffect(() => { void bitcoinUsdPrice().then(result => { if (result.ok) setPrice(result.value.usd); }).catch(() => undefined); }, []);
  const pending = useRef(false);
  const token = useRef(currentPrivyToken);
  useEffect(() => { token.current = currentPrivyToken; }, [currentPrivyToken]);

  const lastSpendable = useRef(0), spendableRead = useRef(0);
  const loadSpendable = useCallback(async () => {
    lastSpendable.current = Date.now();
    const read = ++spendableRead.current;
    try {
      const balance = valueOf(await bitcoinTransferSpendable(await token.current(), owner));
      if (read === spendableRead.current) setSpendable(balance);
    } catch (cause) { if (read === spendableRead.current) { setSpendable(null); setNotice(message(cause)); } }
  }, [owner]);
  /** Read-only observation of one of the owner's transfers (never a resend). */
  const refreshOne = useCallback(async (id: string) => {
    const observed = await bitcoinTransferObserve(id).catch(() => null);
    if (!observed?.ok) return;
    setHistory(current => current.map(entry => entry.id === observed.value.id ? observed.value : entry));
    setRecord(current => current?.id === observed.value.id ? observed.value : current);
  }, []);
  const loadHistory = useCallback(async () => {
    if (locked) return;
    const result = await bitcoinTransferList().catch(() => null);
    if (!result?.ok) return;
    const mine = result.value.filter(item => item.review.owner === owner);
    setHistory(mine);
    // Unresolved transfers are observed again whenever the owner opens their wallet, however old (the worker also keeps observing them).
    for (const item of mine.filter(entry => bitcoinTransferView(entry, 6).observing).slice(0, 3)) void refreshOne(item.id);
    if (trackLatest) setRecord(current => current ?? mine.find(item => bitcoinTransferView(item, 6).observing) ?? null);
  }, [owner, trackLatest, refreshOne, locked]);
  useEffect(() => {
    void loadSpendable();
    void loadHistory();
    void listSavedRecipients().then(result => {
      if (result.ok) setSaved(result.value.filter(item => item.ecosystem === 'BITCOIN').map(({ id, label, address }) => ({ id, label, address })));
    }).catch(() => undefined);
  }, [loadSpendable, loadHistory]);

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
    try { await work(); } catch (cause) { setNotice(message(cause)); }
    finally { pending.current = false; setBusy(false); }
  }

  function requested(): BitcoinTransferAmount {
    if (share !== null) return { kind: 'PERCENT', percent: share };
    const sats = parseBitcoinAmount(typed, unit);
    return sats ? { kind: 'SATS', sats } : fail('BITCOIN_TRANSFER_AMOUNT_INVALID');
  }
  const estimate = () => act(async () => {
    setRecord(null);
    const next = valueOf(await bitcoinTransferSimulate(await token.current(), { owner, recipient: recipient.trim(), amount: requested() }, handoffId));
    setRecord(next);
  });
  /** Review accepted → outpoints reserved and PREPARED durable → UniSat signs the exact PSBT → the server verifies and broadcasts once. */
  const sign = (reviewed: BitcoinTransferRecord) => act(async () => {
    if (Date.now() >= Date.parse(reviewed.review.expiresAt)) fail('BITCOIN_TRANSFER_REVIEW_EXPIRED');
    await signer(owner);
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
    try {
      const wallet = await signer(owner);
      signed = await wallet.signPsbt(begun.psbtHex, { autoFinalized: true, toSignInputs: begun.toSignInputs });
      await signer(owner);
      if (typeof signed !== 'string' || !signed) fail('BITCOIN_WALLET_SIGNING_FAILED');
    } catch (cause) {
      const code = walletCode(cause);
      const released = await bitcoinTransferWalletFailure(reviewed.id, code);
      if (released.ok) setRecord(released.value);
      return fail(code);
    }
    const submitted = await bitcoinTransferSubmit(reviewed.id, signed);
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

  const review = record?.review;
  const expired = review ? Date.now() >= Date.parse(review.expiresAt) : false;
  return <section aria-busy={busy} aria-labelledby={`${form}-title`}>
    <h3 id={`${form}-title`}>{t('Send Bitcoin')}</h3>
    {spendable ? <dl className={styles.identity}>
      <div><dt>{t('Spendable balance')}</dt><dd>{btc(spendable.spendableSats)}{usdOf(spendable.spendableSats, price)}</dd></div>
      {spendable.reservedSats !== '0' && <div><dt>{t('Reserved by transfers in progress')}</dt><dd>{btc(spendable.reservedSats)}</dd></div>}
      <div><dt>{t('Maximum you can send now')}</dt><dd>{spendable.maxSendableSats ? btc(spendable.maxSendableSats) : '—'}</dd></div>
      <div><dt>{t('Network fee rate')}</dt><dd>{t('{0} sat/vB', spendable.feeRateSatPerVbyte)}</dd></div>
    </dl> : !notice && <p className={styles.note} role="status">{t('Reading spendable bitcoin…')}</p>}
    <p className={styles.note}>{t('Only plain bitcoin is spendable: coins carrying inscriptions, Runes or other assets are never selected.')}</p>
    {price !== null && <p className={styles.note}>{t('US dollar values use CoinGecko’s native Bitcoin price and are for reference only.')}</p>}
    {!formOpen ? <div className={styles.controls}><button type="button" className="ux-button ux-button-small" onClick={() => setFormOpen(true)}>
      {t('Send Bitcoin')}</button></div>
    : !record || view?.phase === 'REVIEW' || view?.phase === 'CANCELLED' ? <form className={styles.bitcoinSend} onSubmit={event => { event.preventDefault(); void estimate(); }}>
      <label htmlFor={`${form}-recipient`}>{t('Recipient Bitcoin address')}</label>
      <input id={`${form}-recipient`} readOnly={locked} value={recipient} spellCheck={false} autoComplete="off" placeholder={t('Bitcoin address (bc1…, 1… or 3…)')}
        onChange={event => { setRecipient(event.currentTarget.value); setRecord(null); }}/>
      {!locked && saved.length > 0 && <label>{t('Saved Bitcoin recipients')} <select value="" onChange={event => {
        const chosen = saved.find(item => item.id === event.currentTarget.value);
        if (chosen) { setRecipient(chosen.address); setRecord(null); }
      }}><option value="">{t('Choose a saved recipient')}</option>
        {saved.map(item => <option key={item.id} value={item.id}>{item.label} · {short(item.address)}</option>)}</select></label>}
      <label htmlFor={`${form}-amount`}>{t('Amount')}</label>
      <div className={styles.controls}>
        <input id={`${form}-amount`} inputMode="decimal" readOnly={locked} value={share !== null ? '' : typed} autoComplete="off"
          placeholder={share !== null ? t('{0}% of your spendable balance', share) : unit === 'BTC' ? '0.001' : '10,000'}
          onChange={event => { setTyped(event.currentTarget.value); setShare(null); setRecord(null); }}/>
        <select disabled={locked} aria-label={t('Amount unit')} value={unit} onChange={event => { setUnit(event.currentTarget.value as 'BTC' | 'SATS'); setRecord(null); }}>
          <option value="BTC">BTC</option><option value="SATS">{t('satoshis')}</option></select>
      </div>
      {!locked && <div className={styles.controls} role="group" aria-label={t('Amount shortcuts')}>
        {([25, 50, 100] as const).map(percent => <button key={percent} type="button" aria-pressed={share === percent}
          className="ux-button ux-button-small" disabled={busy} onClick={() => { setShare(percent); setTyped(''); setRecord(null); }}>
          {percent === 25 ? '25%' : percent === 50 ? t('Half') : t('Max')}</button>)}
      </div>}
      <div className={styles.controls}><button type="submit" className="ux-button ux-button-small" disabled={busy || !recipient.trim() || (share === null && !typed.trim())}>
        {t('Estimate transfer')}</button></div>
    </form> : null}
    {review && view?.phase === 'REVIEW' && <div className={styles.bitcoinReview} aria-label={t('Review Bitcoin transfer')}>
      <h3>{t('Review')}</h3>
      <dl className={styles.identity}>
        <div><dt>{t('Network')}</dt><dd>{t('Bitcoin')}</dd></div>
        <div><dt>{t('From')}</dt><dd><code>{short(review.owner)}</code> · UniSat</dd></div>
        <div><dt>{t('To')}</dt><dd><code className={styles.bitcoinAddress}>{review.recipient}</code></dd></div>
        <div><dt>{t('Amount')}</dt><dd>{btc(review.amountSats)} ({t('{0} sats', formatSats(review.amountSats))}){usdOf(review.amountSats, price)}</dd></div>
        <div><dt>{t('Network fee')}</dt><dd>{btc(review.feeSats)}{usdOf(review.feeSats, price)} · {t('{0} sat/vB', review.feeRateSatPerVbyte)}</dd></div>
        <div><dt>{t('FloFi fee')}</dt><dd>{t('None on Bitcoin transfers')}</dd></div>
        <div><dt>{t('Total leaving your wallet')}</dt><dd><strong>{btc(review.debitSats)}</strong>{usdOf(review.debitSats, price)}</dd></div>
        <div><dt>{t('Estimated spendable balance after')}</dt><dd>{btc(review.remainingSpendableSats)}{usdOf(review.remainingSpendableSats, price)}</dd></div>
      </dl>
      <p className={styles.note}>{t('A Bitcoin payment cannot be reversed: check the address. Complete after {0} Bitcoin confirmations.', finalDepth)}</p>
      {expired ? <p className={styles.note} role="alert">{t('This Review expired. Estimate again for a current fee.')}</p> : null}
      <div className={styles.controls}>
        {onContinue ? <button type="button" className="ux-button" disabled={busy || expired} onClick={onContinue}>{t('Continue to authorization')}</button>
          : <button type="button" className="ux-button" disabled={busy || expired} onClick={() => void sign(record!)}>{t('Sign in UniSat and send')}</button>}
        <button type="button" className="ux-button ux-button-small" disabled={busy} onClick={() => setRecord(null)}>{t(locked ? 'Cancel' : 'Change recipient or amount')}</button>
      </div>
    </div>}
    {record && view && view.phase !== 'REVIEW' && <BitcoinTransferProgressView record={record} finalDepth={finalDepth} busy={busy}
      onRebroadcast={() => void act(async () => setRecord(valueOf(await bitcoinTransferRebroadcast(record.id))))}
      onDone={() => { setRecord(null); if (!locked) { setTyped(''); setShare(null); } void loadSpendable(); }}/>}
    {notice && <p className={styles.note} role="alert">{t(notice)}</p>}
    {busy && <p className={styles.note} role="status">{t('Waiting for your Bitcoin wallet…')}</p>}
    {!locked && history.length > 0 && <section>
      <h3>{t('Bitcoin transfers')}</h3>
      <ul className={`ux-list ${styles.holdings}`}>
        {history.map(item => {
          const itemView = bitcoinTransferView(item, finalDepth), itemLabel = bitcoinTransferPhaseLabel(itemView);
          return <li key={item.id} className={styles.bitcoinTx}>
            {itemView.txid ? <a href={`${BITCOIN_EXPLORER_TX}${itemView.txid}`} target="_blank" rel="noopener noreferrer"
              aria-label={t('View Bitcoin transaction {0}', itemView.txid)}>{itemView.txid.slice(0, 8)}…{itemView.txid.slice(-6)}</a> : <span>{short(item.review.recipient)}</span>}
            <span>{t(itemLabel.text, ...itemLabel.values)}</span>
            <strong>−{btc(item.review.debitSats)}</strong>
            {itemView.observing && <button type="button" className="ux-button ux-button-small" onClick={() => setRecord(item)}>{t('Track')}</button>}
            {itemView.observing && <button type="button" className="ux-button ux-button-small" disabled={busy} onClick={() => void refreshOne(item.id)}>{t('Check now')}</button>}
          </li>;
        })}
      </ul>
    </section>}
  </section>;
}

export function BitcoinTransferProgressView({ record, finalDepth, busy, onRebroadcast, onDone }: { record: BitcoinTransferRecord; finalDepth: number; busy: boolean;
  onRebroadcast(): void; onDone(): void }) {
  const { t } = useLocale();
  const view = bitcoinTransferView(record, finalDepth), label = bitcoinTransferPhaseLabel(view), review = record.review;
  const terminal = view.phase === 'COMPLETE' || view.phase === 'NOT_EXECUTED' || view.phase === 'CANCELLED';
  return <div className={styles.bitcoinReview} aria-live="polite">
    <h3>{t(view.phase === 'COMPLETE' ? 'Bitcoin transfer complete' : 'Bitcoin transfer')}</h3>
    <p className={styles.note} role="status">{t(label.text, ...label.values)}</p>
    {view.phase === 'CONFIRMING' && <progress max={finalDepth} value={Math.min(view.confirmations, finalDepth)} aria-label={t('Bitcoin confirmations')}/>}
    {view.reorganized && !terminal && <p className={styles.note}>{t('The block holding this transaction changed. FloFi keeps following the chain.')}</p>}
    <dl className={styles.identity}>
      <div><dt>{t('To')}</dt><dd><code className={styles.bitcoinAddress}>{review.recipient}</code></dd></div>
      <div><dt>{t('Sent amount')}</dt><dd>{btc(review.amountSats)}</dd></div>
      <div><dt>{t('Network fee')}</dt><dd>{btc(review.feeSats)}</dd></div>
      <div><dt>{t('FloFi fee')}</dt><dd>{t('None on Bitcoin transfers')}</dd></div>
      {view.txid && <div><dt>{t('Transaction')}</dt><dd><a href={`${BITCOIN_EXPLORER_TX}${view.txid}`} target="_blank" rel="noopener noreferrer"
        aria-label={t('View Bitcoin transaction {0}', view.txid)}>{view.txid.slice(0, 10)}…{view.txid.slice(-8)}</a></dd></div>}
    </dl>
    {view.observing && <p className={styles.note}>{t('You can close FloFi: the transfer keeps being tracked and its receipt stays in your history.')}</p>}
    <div className={styles.controls}>
      {view.canRebroadcast && <button type="button" className="ux-button ux-button-small" disabled={busy} onClick={onRebroadcast}>
        {t('Send the same signed transaction again')}</button>}
      {(terminal || view.observing) && <button type="button" className="ux-button ux-button-small" disabled={busy} onClick={onDone}>
        {t(terminal ? 'New transfer' : 'Hide')}</button>}
    </div>
  </div>;
}
