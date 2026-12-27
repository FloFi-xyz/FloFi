// SPDX-License-Identifier: AGPL-3.0-only
'use client';
/**
 * BUILD-BITCOIN-CROSSCHAIN-004: bridge native BTC from the proven Bitcoin wallet address to Ethereum, Base, Arbitrum One, Solana or Robinhood Chain (Relay).
 *
 * Quote + Prepare (server: Relay's route checked against the order, the deposit's exact unsigned transaction from verified plain-BTC outpoints) →
 * Review (amount, Bitcoin network fee, Relay's fees, expected and minimum output, total debit, settlement time) → the owner signs THAT PSBT in
 * their wallet → the server verifies and broadcasts it once → the deposit's depth, the verified delivery or refund are read from the durable record,
 * which the worker keeps reconciling with this page closed. Nothing here holds a key, builds a transaction or decides a status.
 */
import { revalidatePortfolio } from '../../appv2/portfolio-store';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { BITCOIN_ORIGIN_RELAY_OUTPUTS, ELEVATED_SLIPPAGE_WARNING_BPS, UNIVERSAL_NETWORKS, UNIVERSAL_SOURCE_NETWORK_KEYS, type UniversalSourceNetworkKey } from '@defi-workflow-engine/workflow-contracts';
import { bitcoinBridgeBegin, bitcoinBridgeInfo, bitcoinBridgeList, bitcoinBridgeObserve, bitcoinBridgeReview, bitcoinBridgeSimulate, bitcoinBridgeStatus,
  bitcoinBridgeSubmit, bitcoinBridgeWalletFailure, bitcoinTransferInvalidate, bitcoinTransferSpendable } from '../../app/bitcoin-transfer-action';
import { formatBtc, parseBitcoinAmount, type BitcoinTransferAmount } from '../../domain/bitcoin-amount';
import { approvalBridge, BITCOIN_BRIDGE_STATUS_LABELS, bitcoinBridgeLinks, bitcoinBridgeObserving } from '../../domain/bitcoin-bridge-status';
import type { BitcoinOriginLockedRequest } from '../../domain/bitcoin-bridge-authoring';
import { SLIPPAGE_WARNING } from '../../domain/simulation-presentation';
import { useLocale } from '../../i18n/locale';
import type { BitcoinBridgeRecord } from '../../server/bitcoin-wallet/bridge-service';
import { useVisiblePoll } from '../../state/settlement-sync';
import { bitcoinFeeTarget, bitcoinFeeWindow, STANDARD_FEE, type BitcoinFeeChoice, type BitcoinFeeRates } from '../../domain/bitcoin-fee';
import { bitcoinConnector, signWith, walletCode, type BitcoinConnectorId } from './bitcoin-connectors';
import { BitcoinFeePicker } from './bitcoin-fee-picker';
import styles from './portfolio-widget.module.css';

type Result<T> = { ok: true; value: T } | { ok: false; code: string };
const fail = (value: string): never => { throw new Error(value); };
const valueOf = <T,>(result: Result<T>): T => result.ok ? result.value : fail(result.code);
const btc = (sats: string) => `${formatBtc(sats)} BTC`;
const POLL_MS = 30_000;
/** Base units of a destination asset as a decimal string (no float rounding). */
export function unitsText(units: string, decimals: number): string {
  const padded = units.padStart(decimals + 1, '0'), whole = padded.slice(0, -decimals) || '0', fraction = decimals ? padded.slice(-decimals).replace(/0+$/, '') : '';
  return fraction ? `${whole}.${fraction}` : whole;
}
const MESSAGES: Readonly<Record<string, string>> = {
  BITCOIN_ORIGIN_BRIDGE_NOT_ENABLED: 'Bridging from Bitcoin is not enabled on this deployment.',
  BITCOIN_BRIDGE_ROUTE_UNSUPPORTED: 'This destination asset is not supported from Bitcoin.',
  BITCOIN_BRIDGE_QUOTE_EXPIRED: 'The quote expired. Get a new quote.',
  RELAY_INSUFFICIENT_FUNDS: 'Relay found no spendable bitcoin at this address.',
  RELAY_TRANSACTION_MISMATCH: 'Relay’s answer did not match the order. Nothing was signed.',
  BITCOIN_TRANSFER_APPROVAL_ALREADY_USED: 'This approval already has a transaction, sent or waiting for a signature. Check it before paying again.',
  BITCOIN_TRANSFER_INSUFFICIENT_SPENDABLE: 'Not enough spendable bitcoin for this amount and its network fee.',
  BITCOIN_TRANSFER_NO_SPENDABLE_BITCOIN: 'No spendable bitcoin at this address.',
  // `{0}` is the wallet's name.
  BITCOIN_WALLET_REJECTED: 'You declined in {0}. Nothing was sent.',
  // BUILD-FLOFI-WALLET-PARITY-MASTER-001 (P04): refusals the generic sentence hid.
  BITCOIN_WALLET_SIGNING_UNAVAILABLE: 'Bridging from the FloFi embedded Bitcoin wallet is not available yet. Connect UniSat, Xverse or Leather to bridge from Bitcoin.',
  BITCOIN_TRANSFER_FEE_RATE_INVALID: 'Enter a rate from 1 to 10,000 sat/vB, with at most 2 decimal places.',
  BITCOIN_WALLET_SIGNING_FAILED: '{0} did not return a signed transaction. Nothing was sent.',
  BITCOIN_WALLET_PROOF_REQUIRED: 'Reconnect your Bitcoin wallet to use this address.',
  EXECUTION_PAUSED: 'New transactions are paused on FloFi right now. Nothing was sent.',
  BITCOIN_CONNECTOR_MISSING: 'Open {0} to sign.',
  BITCOIN_WALLET_NETWORK_CHANGED: '{0} is not on Bitcoin Mainnet. Nothing was signed.',
  BITCOIN_WALLET_ACCOUNT_CHANGED: '{0} switched to another address. Nothing was signed.',
  UNIVERSAL_RECIPIENT_INVALID: 'Enter a valid address on the destination network.',
};
const message = (cause: unknown) => {
  const code = cause instanceof Error ? cause.message : '';
  return MESSAGES[code] ?? 'The bridge could not continue. Nothing new was signed.';
};

/**
 * BUILD-BITCOIN-CROSSCHAIN-004-COMPLETION: a request fixed by a reviewed workflow (chat, Canvas, an approval handoff from MCP, Telegram or the Developer
 * API). The panel then offers no other destination, asset, amount or recipient; a handoff's run is bound to it on the server.
 */
export type BitcoinBridgeLockedRequest = BitcoinOriginLockedRequest;
export function BitcoinBridge({ owner, wallet = 'UNISAT', currentPrivyToken, defaultRecipients = {}, request: locked, handoffId, onDone, trackLatest = false, onContinue }: { owner: string;
  /** The wallet that proved `owner`: it signs. */ wallet?: BitcoinConnectorId; currentPrivyToken: () => Promise<string | null>;
  /** The connected EVM and Solana addresses, offered as the recipient (never assumed). */ defaultRecipients?: Partial<Record<'EVM' | 'SOLANA', string>>;
  /** A request fixed by a reviewed workflow (see `BitcoinBridgeLockedRequest`). */ request?: BitcoinBridgeLockedRequest;
  /** The approval handoff this run belongs to (server-checked at Simulate and Authorize). */ handoffId?: string;
  /** Called once the run is settled (completed, refunded or not executed). */ onDone?: (record: BitcoinBridgeRecord) => void;
  /** Show the account's latest Bitcoin-origin run (status questions in chat) instead of a new quote. */ trackLatest?: boolean;
  /**
   * The Canvas Simulate stage: the Review offers "Continue to authorization" (the Execute stage, which shows this same Review and its signature)
   * instead of the signature itself.
   */ onContinue?: (() => void) | undefined }) {
  const { t } = useLocale(), form = useId(), walletName = bitcoinConnector(wallet).name;
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const lockedKey = locked ? UNIVERSAL_SOURCE_NETWORK_KEYS.find(key => UNIVERSAL_NETWORKS[key].chain === locked.destinationChain) : undefined;
  const [destination, setDestination] = useState<UniversalSourceNetworkKey>(lockedKey ?? 'base');
  const [asset, setAsset] = useState(0);
  const [typed, setTyped] = useState(''), [unit, setUnit] = useState<'BTC' | 'SATS'>('BTC'), [share, setShare] = useState<number | null>(null);
  const network = UNIVERSAL_NETWORKS[destination], outputs = BITCOIN_ORIGIN_RELAY_OUTPUTS[destination];
  const [recipient, setRecipient] = useState(locked?.recipient ?? defaultRecipients.EVM ?? '');
  const [record, setRecord] = useState<BitcoinBridgeRecord | null>(null), [history, setHistory] = useState<readonly BitcoinBridgeRecord[]>([]);
  const [busy, setBusy] = useState(false), [notice, setNotice] = useState<string | null>(null);
  const pending = useRef(false), token = useRef(currentPrivyToken); token.current = currentPrivyToken;

  // BUILD-BITCOIN-WALLET-005 (P05): the fee of the deposit. The rates are read once the panel can quote; the standard one is what is used when none is sent.
  const [fee, setFee] = useState<BitcoinFeeChoice | null>(STANDARD_FEE), [rates, setRates] = useState<BitcoinFeeRates | null>(null);
  useEffect(() => {
    if (enabled !== true || trackLatest && !locked) return;
    let active = true;
    void token.current().then(session => bitcoinTransferSpendable(session, owner)).then(result => { if (active && result.ok) setRates(result.value.feeRates ?? null); }).catch(() => undefined);
    return () => { active = false; };
  }, [enabled, owner, trackLatest, locked === undefined]);
  const [listed, setListed] = useState(false);
  const loadHistory = useCallback(async () => { const result = await bitcoinBridgeList().catch(() => null); if (result?.ok) {
      setHistory(result.value);
      // An approval is one deposit: opened again, it shows the one it has.
      const own = handoffId ? approvalBridge(result.value, handoffId) : null;
      if (own) setRecord(own);
    }
    setListed(true); }, [handoffId]);
  useEffect(() => { void bitcoinBridgeInfo().then(info => { setEnabled(info.ok && info.value.enabled); if (info.ok && info.value.enabled) void loadHistory(); }).catch(() => setEnabled(false)); }, [loadHistory]);
  useEffect(() => { if (trackLatest) setRecord(current => current ?? history[0] ?? null); }, [trackLatest, history]);
  const settled = useRef<string | null>(null);
  useEffect(() => {
    if (record && record.verdict !== 'PENDING' && settled.current !== record.id) { settled.current = record.id; revalidatePortfolio(); onDone?.(record); }
  }, [record, onDone]);
  // Also a request the wallet has: one left open, or whose answer was lost on the way back, is settled by the server's own record. The worker follows the
  // same run, so a hidden page asks nothing and reads at once when it is seen again (BUILD-FLOFI-INFRA-HARDENING-001, P06).
  useVisiblePoll({ due: Boolean(record && (bitcoinBridgeObserving(record) || record.status === 'AWAITING_SIGNATURE' && !busy)), id: record?.id ?? null, everyMs: POLL_MS,
    read: async stopped => { const id = record?.id, result = id ? await bitcoinBridgeObserve(id) : null; if (!stopped() && result?.ok) setRecord(result.value); } });
  async function act(work: () => Promise<void>) {
    if (pending.current) return;
    pending.current = true; setBusy(true); setNotice(null);
    try { await work(); } catch (cause) { setNotice(message(cause)); if (handoffId && cause instanceof Error && cause.message === 'BITCOIN_TRANSFER_APPROVAL_ALREADY_USED') void loadHistory(); }
    finally { pending.current = false; setBusy(false); }
  }
  function requested(): BitcoinTransferAmount {
    if (locked) return locked.amount;
    if (share !== null) return { kind: 'PERCENT', percent: share };
    const sats = parseBitcoinAmount(typed, unit);
    return sats ? { kind: 'SATS', sats } : fail('BITCOIN_TRANSFER_AMOUNT_INVALID');
  }
  /** P05: what changes the deposit ends its Review, here and on the server: the deposit is an ordinary transfer run, so an older quote can no longer be signed. */
  const drop = () => {
    const { id, status, review } = record ?? {};
    if (id && (status === 'REVIEW_READY' || status === 'AUTHORIZED')) void bitcoinTransferInvalidate(review!.deposit.transferId).then(() => bitcoinBridgeObserve(id)).catch(() => undefined);
    setRecord(null);
  };
  const quote = () => act(async () => {
    drop();
    if (!fee) return fail('BITCOIN_TRANSFER_FEE_RATE_INVALID');
    const output = outputs[asset] ?? outputs[0]!;
    const outputAsset: BitcoinBridgeLockedRequest['outputAsset'] = locked ? locked.outputAsset
      : output.kind === 'NATIVE' ? { kind: 'NATIVE' } : { kind: 'TOKEN', address: output.address! };
    setRecord(valueOf(await bitcoinBridgeSimulate(await token.current(), { owner, destinationChain: locked?.destinationChain ?? network.chain, outputAsset, amount: requested(),
      recipient: (locked?.recipient ?? recipient).trim(), ...locked?.slippageBps !== undefined ? { slippageBps: locked.slippageBps } : {}, ...fee.kind === 'LEVEL' && fee.level === 'STANDARD' ? {} : { fee } }, handoffId)));
  });
  /** Review accepted → the deposit's outpoints reserved → the wallet signs the exact PSBT → the server verifies and broadcasts once. */
  const sign = (reviewed: BitcoinBridgeRecord) => act(async () => {
    if (Date.now() >= Date.parse(reviewed.review.expiresAt)) fail('BITCOIN_BRIDGE_QUOTE_EXPIRED');
    await bitcoinConnector(wallet).ready(owner);
    setRecord(valueOf(await bitcoinBridgeReview(reviewed.id, reviewed.review.commitment)));
    const started = await bitcoinBridgeBegin(await token.current(), reviewed.id, owner);
    if (!started.ok) { const current = await bitcoinBridgeStatus(reviewed.id).catch(() => null); if (current?.ok) setRecord(current.value); return fail(started.code); }
    setRecord(started.value.record);
    let signed: string;
    try { signed = await signWith(wallet, { owner, psbtHex: started.value.psbtHex, toSignInputs: started.value.toSignInputs }); }
    catch (cause) {
      const code = walletCode(cause), released = await bitcoinBridgeWalletFailure(reviewed.id, code);
      if (released.ok) setRecord(released.value);
      return fail(code);
    }
    // A lost answer is not a refusal: the deposit may be out, and only the server's record says so.
    const submitted = await bitcoinBridgeSubmit(reviewed.id, signed).catch(() => ({ ok: false as const, code: 'BITCOIN_TRANSFER_SERVICE_UNAVAILABLE' }));
    if (!submitted.ok) { const current = await bitcoinBridgeStatus(reviewed.id).catch(() => null); if (current?.ok) setRecord(current.value); void loadHistory(); return fail(submitted.code); }
    setRecord(submitted.value);
    void loadHistory();
  });

  if (enabled !== true) return null;
  const windowOf = (rate: number, live: BitcoinFeeRates) => { const { text, values } = bitcoinFeeWindow(bitcoinFeeTarget(rate, live)); return t(text, ...values); };
  const lockedAssetIndex = locked ? Math.max(0, outputs.findIndex(o => locked.outputAsset.kind === 'NATIVE' ? o.kind === 'NATIVE'
    : o.address !== null && o.address.toLowerCase() === locked.outputAsset.address.toLowerCase())) : 0;
  const review = record?.review, output = review?.output;
  const expired = review ? Date.now() >= Date.parse(review.expiresAt) : false;
  const relayFees = review ? review.providerFees.filter(f => f.included && f.decimals === 8).reduce((sum, f) => sum + BigInt(f.amount), 0n) : 0n;
  // BUILD-BITCOIN-CROSSCHAIN-004-COMPLETION: a status question shows the latest run alone (no new quote form); a locked request shows its own run only.
  const statusOnly = trackLatest && !locked;
  // A locked card is one order: once its deposit is out, nothing here may take its status away or quote it again.
  const placed = Boolean(locked && record && (record.submittedAt || record.status === 'AWAITING_SIGNATURE' || bitcoinBridgeObserving(record)));
  return <section aria-busy={busy} aria-labelledby={`${form}-title`}>
    <h3 id={`${form}-title`}>{t('Bridge from Bitcoin')}</h3>
    <p className={styles.note}>{t('Native BTC only, through Relay. You sign one Bitcoin transaction in {0}; delivery is verified on the destination network.', walletName)}</p>
    {statusOnly ? record || !listed ? null : <p className={styles.note} role="status">{t('No bridge from Bitcoin yet.')}</p> : <>
    <div className={styles.controls}>
      <label>{t('Destination network')}<select value={destination} disabled={busy || Boolean(locked)} onChange={event => {
        const key = event.target.value as UniversalSourceNetworkKey;
        setDestination(key); setAsset(0); drop();
        setRecipient((UNIVERSAL_NETWORKS[key].ecosystem === 'SOLANA' ? defaultRecipients.SOLANA : defaultRecipients.EVM) ?? '');
      }}>{UNIVERSAL_SOURCE_NETWORK_KEYS.map(key => <option key={key} value={key}>{UNIVERSAL_NETWORKS[key].name}</option>)}</select></label>
      <label>{t('Receive')}<select value={locked ? lockedAssetIndex : asset} disabled={busy || Boolean(locked)} onChange={event => { setAsset(Number(event.target.value)); drop(); }}>
        {outputs.map((o, index) => <option key={o.symbol} value={index}>{o.symbol}</option>)}</select></label>
    </div>
    {locked ? <p className={styles.note}>{t('Amount')}: {locked.amount.kind === 'SATS' ? btc(locked.amount.sats) : t('{0}% of spendable', locked.amount.percent)}
      · {t('Recipient on {0}', network.name)}: {locked.recipient}</p> : <>
    <div className={styles.controls}>
      <label>{t('Amount')}<input inputMode="decimal" value={share !== null ? '' : typed} disabled={busy} placeholder={share !== null ? t('{0}% of spendable', share) : ''}
        onChange={event => { setShare(null); setTyped(event.target.value); drop(); }}/></label>
      <select aria-label={t('Amount unit')} value={unit} disabled={busy} onChange={event => { setUnit(event.target.value as 'BTC' | 'SATS'); drop(); }}>
        <option value="BTC">BTC</option><option value="SATS">sats</option></select>
      <button type="button" className="ux-button ux-button-small" disabled={busy} aria-pressed={share === 50} onClick={() => { setShare(50); drop(); }}>{t('Half')}</button>
      <button type="button" className="ux-button ux-button-small" disabled={busy} aria-pressed={share === 100} onClick={() => { setShare(100); drop(); }}>{t('Max')}</button>
    </div>
    <label>{t('Recipient on {0}', network.name)}<input value={recipient} disabled={busy} spellCheck={false} onChange={event => { setRecipient(event.target.value); drop(); }}/></label></>}
    <div className={styles.bitcoinSend}><BitcoinFeePicker rates={rates} choice={fee} disabled={busy || placed} onChoice={choice => { setFee(choice); drop(); }}/></div>
    <div className={styles.controls}><button type="button" className="ux-button ux-button-small" disabled={busy || placed || Boolean(handoffId) && !listed || !fee || (!locked && (!recipient.trim() || (share === null && !typed.trim())))}
      onClick={() => void quote()}>{t('Get quote')}</button></div></>}
    {review && output && <dl className={styles.identity} aria-label={t('Bridge review')}>
      <div><dt>{t('You send')}</dt><dd>{btc(review.amountSats)}</dd></div>
      <div><dt>{t('Bitcoin network fee')}</dt><dd>{btc(review.deposit.networkFeeSats)} · {t('{0} sat/vB', review.deposit.feeRateSatPerVbyte)}</dd></div>
      {rates && <div><dt>{t('Estimated confirmation')}</dt><dd>{windowOf(review.deposit.feeRateSatPerVbyte, rates)}</dd></div>}
      <div><dt>{t('Total debit')}</dt><dd>{btc(review.deposit.debitSats)}</dd></div>
      <div><dt>{t('Relay fees (inside the quote)')}</dt><dd>{btc(relayFees.toString())}</dd></div>
      <div><dt>{t('Expected to receive')}</dt><dd>{unitsText(review.expectedOutput, output.decimals)} {output.symbol}</dd></div>
      <div><dt>{t('Minimum to receive')}</dt><dd>{unitsText(review.minimumOutput, output.decimals)} {output.symbol}</dd></div>
      <div><dt>{t('Recipient')}</dt><dd>{review.recipient}</dd></div>
      <div><dt>{t('Refund address')}</dt><dd>{review.refundTo}</dd></div>
      {review.estimatedDurationSeconds > 0 && <div><dt>{t('Relay’s settlement estimate')}</dt><dd>{t('{0} s after the deposit is seen', review.estimatedDurationSeconds)}</dd></div>}
      <div><dt>{t('Status')}</dt><dd>{t(BITCOIN_BRIDGE_STATUS_LABELS[record!.status])}</dd></div>
    </dl>}
    {record?.status === 'REVIEW_READY' && <p className={styles.note}>{t('The network fee of this deposit cannot be raised later: a low one may keep it waiting.')}</p>}
    {record?.status === 'REVIEW_READY' && (locked?.slippageBps ?? 0) > ELEVATED_SLIPPAGE_WARNING_BPS && <p className={styles.note}>{t(SLIPPAGE_WARNING)}</p>}
    {record?.status === 'REVIEW_READY' && <div className={styles.controls}>
      {onContinue ? <button type="button" className="ux-button ux-button-small" disabled={busy || expired} onClick={onContinue}>{t('Continue to authorization')}</button>
        : <button type="button" className="ux-button ux-button-small" disabled={busy || expired} onClick={() => void sign(record)}>{t('Approve and sign in {0}', walletName)}</button>}
      {expired && <span className={styles.note}>{t('The quote expired. Get a new quote.')}</span>}</div>}
    {record && bitcoinBridgeLinks(record).map(link => <p key={link.href} className={styles.note}>
      <a href={link.href} target="_blank" rel="noopener noreferrer">{t(link.label)}</a></p>)}
    {record?.attention && <p className={styles.note} role="status">{t('Delivery is taking longer than expected. FloFi keeps checking; nothing is retried automatically.')}</p>}
    {notice && <p className={styles.note} role="status">{t(notice, walletName)}</p>}
    {!locked && history.length > 0 && <ul className={`ux-list ${styles.holdings}`} aria-label={t('Bitcoin bridges')}>
      {history.slice(0, 5).map(item => <li key={item.id}><span>{btc(item.review.amountSats)} → {item.review.output.symbol} · {item.review.destination.name}</span>
        <strong>{t(BITCOIN_BRIDGE_STATUS_LABELS[item.status])}</strong></li>)}
    </ul>}
  </section>;
}
