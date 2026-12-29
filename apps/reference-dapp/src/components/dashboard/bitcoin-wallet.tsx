// SPDX-License-Identifier: AGPL-3.0-only
'use client';

import { watchPortfolio } from '../../appv2/portfolio-store';
import { useEffect, useId, useRef, useState } from 'react';
import { useFloFiPrivy, type FloFiPrivy } from '../../accounts/privy-context';
import { bitcoinReceivingAddress, bitcoinReceivingQr, bitcoinWalletList, bitcoinWalletSnapshot, disconnectBitcoinWallet } from '../../app/account-action';
import { useLocale } from '../../i18n/locale';
import type { BitcoinWalletSnapshot } from '../../server/bitcoin-wallet/read';
import { NetworkBrandIcon } from '../brand-icon';
import { BitcoinSend, usdOf } from './bitcoin-send';
import { BitcoinBridge } from './bitcoin-bridge';
import { BitcoinConnectButtons, connectExternal, walletError } from './bitcoin-connect';
import { bitcoinConnector, holdsAddress, type BitcoinConnectorId } from './bitcoin-connectors';
import { bitcoinUsdPrice } from '../../app/bitcoin-transfer-action';
import styles from './portfolio-widget.module.css';

type Wallets = { embedded: readonly string[]; external: string | null; externalLinked: boolean; /** The wallet that proved `external`. */ externalWallet?: string | null };

const code = (value: string): never => { throw new Error(value); };
const ownershipLost = (code: string) => ['BITCOIN_WALLET_PROOF_REQUIRED', 'ACCOUNT_SESSION_REQUIRED', 'PRIVY_ACCOUNT_MISMATCH', 'PRIVY_ACCOUNT_NOT_LINKED'].includes(code);
function valueOf<T>(result: { ok: true; value: T } | { ok: false; code: string }): T {
  return result.ok ? result.value : code(result.code);
}

/** How long the panel waits for Privy to create the wallet (as for an EVM or Solana wallet). */
const CREATE_TIMEOUT_MS = 60_000;
/**
 * BUILD-FLOFI-WALLET-PARITY-MASTER-001 (P03): the Privy users whose Bitcoin wallet was already asked for on this page. Kept outside React: opening
 * another page of the app unmounts the panel while Privy may still be answering, and a late answer must never meet a second request.
 */
const requested = new Set<string>();
/** Asks Privy once: true when it created the wallet, false when it has not answered in time. A refusal in time throws and may be tried again. */
async function requestWallet(person: string, create: () => Promise<void>): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  requested.add(person);
  try {
    return await Promise.race([create().then(() => true), new Promise<boolean>(resolve => { timer = setTimeout(() => resolve(false), CREATE_TIMEOUT_MS); })]);
  } catch (cause) { requested.delete(person); throw cause; }
  finally { clearTimeout(timer); }
}

function bitcoinAmount(sats: string): string {
  const amount = BigInt(sats), magnitude = amount < 0n ? -amount : amount;
  const digits = magnitude.toString().padStart(9, '0');
  const fraction = digits.slice(-8).replace(/0+$/, '');
  return `${amount < 0n ? '−' : ''}${digits.slice(0, -8)}${fraction ? `.${fraction}` : ''} BTC`;
}

export function BitcoinWallet({ activityOnly = false }: { activityOnly?: boolean } = {}) {
  const { t } = useLocale();
  const privy = useFloFiPrivy(), title = useId();
  const [open, setOpen] = useState(false);
  if (activityOnly) return <details onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>{t('Details and actions')}</summary>
    <BitcoinWalletControls key={privy?.ready && privy.authenticated ? privy.userId : null} privy={privy} open={open} activityOnly/>
  </details>;
  return <section className={`ux-panel ${styles.root}`} aria-labelledby={title}>
    <div className={styles.head}><div className={styles.title}>
      <span className={styles.networkIcon}><NetworkBrandIcon network="Bitcoin"/></span>
      <h2 id={title}>{t('Bitcoin wallet')}</h2>
    </div><button type="button" className="ux-button ux-button-small" aria-expanded={open} onClick={() => setOpen(current => !current)}>
      {t(open ? 'Close' : 'Open Bitcoin wallet')}
    </button></div>
    <BitcoinWalletControls key={privy?.ready && privy.authenticated ? privy.userId : null} privy={privy} open={open}/>
  </section>;
}

function BitcoinWalletControls({ privy, open, activityOnly = false }: { privy: FloFiPrivy | null; open: boolean; activityOnly?: boolean }) {
  const { t } = useLocale();
  const [wallets, setWallets] = useState<Wallets | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const person = privy?.userId ?? '', receiveOnlyId = useId();
  const [created, setCreated] = useState(() => requested.has(person));
  const [refresh, setRefresh] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [connected, setConnected] = useState<string | null>(null);
  /** The wallet the last request was about: its name completes a refusal. */ const [asked, setAsked] = useState<BitcoinConnectorId | null>(null);
  const pending = useRef(false);
  const privyRef = useRef(privy);
  useEffect(() => { privyRef.current = privy; }, [privy]);

  async function currentPrivyToken(): Promise<string | null> {
    const active = privyRef.current;
    return active?.ready && active.authenticated ? active.getAccessToken() : null;
  }
  async function loadWallets() {
    const token = await currentPrivyToken().catch(() => null);
    const result = await bitcoinWalletList(token);
    return valueOf(!result.ok && token ? await bitcoinWalletList(null) : result);
  }
  useEffect(() => {
    if (!open) return;
    let active = true;
    void loadWallets().then(list => { if (active) setWallets(list); }, error => { if (active) setError(walletError(error)); });
    return () => { active = false; };
  }, [open]);

  const external = wallets?.external, wallet = bitcoinConnector(wallets?.externalWallet);
  useEffect(() => {
    setConnected(null);
    if (!open || !external) return;
    let revision = 0;
    const check = () => {
      const current = ++revision;
      setConnected(null);
      void holdsAddress(wallet.id, external).then(matches => {
        if (current === revision && matches) setConnected(external);
      });
    };
    const stop = wallet.watch(check);
    check();
    return () => { revision++; stop(); };
  }, [open, external, wallet]);

  async function act(work: () => Promise<void>) {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setError(null);
    try { await work(); } catch (error) { setError(walletError(error)); }
    finally { pending.current = false; setBusy(false); }
  }

  const addresses = [...new Set([...(wallets?.embedded ?? []), ...(external && connected === external ? [external] : [])])];
  const address = selected && addresses.includes(selected) ? selected : addresses[0];
  const canCreate = privy?.ready && privy.authenticated && privy.createBitcoinWallet && privy.exportBitcoinWallet;
  const offered = canCreate && !created && wallets?.embedded.length === 0;
  // The wallet was asked for and is not listed yet: said for as long as that is why Create is not offered.
  const notice = error ?? (created && !busy && wallets?.embedded.length === 0 ? walletError(new Error('BITCOIN_WALLET_PROVISIONING')) : null);
  // BUILD-FLOFI-WALLET-PARITY-MASTER-001 (P03): the same sentence before the wallet is created and before its address is shown for funding.
  const receiveOnly = t('This wallet receives bitcoin. FloFi cannot send or bridge from it yet: to spend, export its key, or connect UniSat, Xverse or Leather.');
  return open && <>
      {!activityOnly && <>
      {offered && <p id={receiveOnlyId} className={styles.note}>{receiveOnly}</p>}
      <div className={styles.controls}>
        {offered && <button type="button" className="ux-button ux-button-small" disabled={busy} aria-describedby={receiveOnlyId}
          onClick={() => void act(async () => {
            const token = await currentPrivyToken();
            if (!token) return code('ACCOUNT_SESSION_REQUIRED');
            const current = valueOf(await bitcoinWalletList(token));
            if (current.embedded.length) { setWallets(current); return; }
            const answered = await requestWallet(person, () => privy.createBitcoinWallet!());
            setCreated(true);
            if (answered) setWallets(valueOf(await bitcoinWalletList(token)));
          })}>{t('Create Bitcoin wallet')}</button>}
        {wallets?.externalLinked ? <button type="button" className="ux-button ux-button-small" disabled={busy} onClick={() => void act(async () => {
          valueOf(await disconnectBitcoinWallet());
          setWallets(previous => previous && { ...previous, external: null, externalLinked: false });
        })}>{t('Disconnect {0}', wallet.name)}</button> : null}
        {(!external || connected !== external) && <BitcoinConnectButtons disabled={busy || !wallets} onConnect={id => { setAsked(id); void act(async () => {
          const external = await connectExternal(id);
          setWallets(previous => previous && { ...previous, external, externalLinked: true, externalWallet: id });
          setConnected(external);
          setSelected(external);
        }); }}/>}
        <button type="button" className="ux-button ux-button-small" disabled={busy} onClick={() => void act(async () => {
          setWallets(await loadWallets());
          setRefresh(current => current + 1);
        })}>{t('Refresh')}</button>
      </div>
      </>}
      {notice && <p className={styles.note} role="alert">{t(notice, bitcoinConnector(asked ?? wallet.id).name)}</p>}
      {busy && <p className={styles.note} role="status">{t('Waiting for your Bitcoin wallet…')}</p>}
      {addresses.length > 1 && <label>{t('Bitcoin address')} <select value={address} onChange={event => setSelected(event.currentTarget.value)}>
        {addresses.map(item => <option key={item} value={item}>{item.slice(0, 9)}…{item.slice(-6)}</option>)}
      </select></label>}
      {address && <BitcoinWalletAddress key={`${address}:${refresh}`} address={address} currentPrivyToken={currentPrivyToken}
        wallet={wallet.id} canSend={connected === address} receiveOnly={connected !== address && wallets?.embedded.includes(address) ? receiveOnly : null}
        checkConnection={!wallets?.embedded.includes(address) ? async () => {
          if (!await holdsAddress(wallet.id, address)) return code('BITCOIN_CONNECTOR_CHANGED');
        } : undefined}
        exportWallet={!activityOnly && wallets?.embedded.includes(address) && privy?.exportBitcoinWallet ? async () => {
          const token = await currentPrivyToken();
          if (!token || !valueOf(await bitcoinWalletList(token)).embedded.includes(address)) return code('BITCOIN_WALLET_PROOF_REQUIRED');
          await privy.exportBitcoinWallet!(address);
        } : undefined}/>}
  </>;
}

function BitcoinWalletAddress({ address, wallet, currentPrivyToken, exportWallet, checkConnection, canSend, receiveOnly }: { address: string; /** The connected wallet, which signs for `address` when `canSend`. */ wallet: BitcoinConnectorId;
  currentPrivyToken(): Promise<string | null>; exportWallet?: (() => Promise<void>) | undefined; checkConnection?: (() => Promise<void>) | undefined;
  /**
   * BUILD-BITCOIN-WALLET-003: only a connected, proven external address can sign a transfer (the embedded wallet has no safe signing path).
   * BUILD-FLOFI-WALLET-PARITY-MASTER-001 (P03): also when the same address is embedded, its key exported into such a wallet (the server then proves it as that wallet's).
   */
  canSend: boolean;
  /** What an embedded address that no connected wallet holds cannot do, said before the address. */ receiveOnly: string | null }) {
  const { t } = useLocale();
  const [snapshot, setSnapshot] = useState<BitcoinWalletSnapshot | null>(null);
  const [qr, setQr] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [unavailable, setUnavailable] = useState(false);
  const [price, setPrice] = useState<number | null>(null);
  const pending = useRef(false);
  const revision = useRef(0);
  const request = useRef(currentPrivyToken);
  useEffect(() => { void bitcoinUsdPrice().then(result => { if (result.ok) setPrice(result.value.usd); }).catch(() => undefined); }, []);
  useEffect(() => { request.current = currentPrivyToken; }, [currentPrivyToken]);
  useEffect(() => {
    if (unavailable) return;
    let active = true;
    const recheck = () => {
      void request.current().then(token => bitcoinReceivingAddress(token, address)).then(result => {
        if (active && !result.ok && ownershipLost(result.code)) {
          setUnavailable(true);
          setQr(null);
          setSnapshot(null);
          setNotice(walletError(new Error(result.code)));
        }
      }).catch(() => undefined);
    };
    window.addEventListener('focus', recheck);
    let last = 0;
    const refresh = (settled: boolean) => {
      if (pending.current || (!settled && Date.now() - last < 30_000)) return;
      last = Date.now();
      const id = ++revision.current;
      void request.current().then(token => bitcoinWalletSnapshot(token, address)).then(valueOf).then(result => {
        if (!active || id !== revision.current) return;
        // Keep older history pages when the head has not moved.
        setSnapshot(previous => previous && previous.nextCursor !== result.nextCursor && result.transactions.length &&
          result.transactions.every((tx, i) => previous.transactions[i]?.txid === tx.txid)
          ? { ...result, transactions: [...result.transactions, ...previous.transactions.slice(result.transactions.length)], nextCursor: previous.nextCursor }
          : result);
      }, error => {
        if (!active || id !== revision.current) return;
        if (error instanceof Error && ownershipLost(error.message)) {
          setUnavailable(true); setQr(null); setSnapshot(null); setNotice(walletError(error));
        } else setNotice('Bitcoin balances and history are temporarily unavailable.');
      });
    };
    refresh(true);
    const stop = watchPortfolio(refresh);
    return () => { active = false; stop(); window.removeEventListener('focus', recheck); };
  }, [address, unavailable]);

  async function action(work: () => Promise<void>) {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setNotice(null);
    try { await work(); } catch (error) {
      if (error instanceof Error && ownershipLost(error.message)) {
        setUnavailable(true);
        setQr(null);
        setSnapshot(null);
      }
      setNotice(walletError(error));
    }
    finally { pending.current = false; setBusy(false); }
  }

  async function read(cursor?: string) {
    revision.current++;
    const page = valueOf(await bitcoinWalletSnapshot(await currentPrivyToken(), address, cursor));
    setSnapshot(previous => !cursor || !previous ? page : { ...page, transactions: [...previous.transactions,
      ...page.transactions.filter(item => !previous.transactions.some(existing => existing.txid === item.txid))] });
  }

  if (unavailable) return <p role="alert" className={styles.note}>{notice ? t(notice) : t('Reconnect your Bitcoin wallet to use this address.')}</p>;
  return <div className={styles.detailsBody}>
    <section>
      <h3>{t('Receive Bitcoin')}</h3>
      <p className={styles.note}>{t('Use this address for native BTC on Bitcoin.')}</p>
      {receiveOnly && <p className={styles.note}>{receiveOnly}</p>}
      <code className={styles.bitcoinAddress}>{address}</code>
      <div className={styles.controls}>
        <button type="button" className="ux-button ux-button-small" disabled={busy} onClick={() => void action(async () => {
          await checkConnection?.();
          const verified = valueOf(await bitcoinReceivingAddress(await currentPrivyToken(), address));
          await checkConnection?.();
          await navigator.clipboard.writeText(verified);
          setNotice('Bitcoin address copied.');
        })}>{t('Copy address')}</button>
        <button type="button" className="ux-button ux-button-small" disabled={busy} aria-expanded={Boolean(qr)} onClick={() => {
          if (qr) setQr(null);
          else void action(async () => {
            await checkConnection?.();
            setQr(valueOf(await bitcoinReceivingQr(await currentPrivyToken(), address)));
          });
        }}>{t(qr ? 'Hide QR code' : 'Show QR code')}</button>
        {exportWallet && <button type="button" className="ux-button ux-button-small" disabled={busy}
          onClick={() => void action(exportWallet)}>{t('Export wallet')}</button>}
      </div>
      {qr && <img className={styles.bitcoinQr} src={qr} width={176} height={176} alt={t('QR code for the Bitcoin receiving address')}/>}
    </section>
    {canSend && <BitcoinBridge owner={address} wallet={wallet} currentPrivyToken={currentPrivyToken}/>}
    {canSend && <BitcoinSend owner={address} wallet={wallet} currentPrivyToken={currentPrivyToken}/>}
    <section aria-busy={busy}>
      <div className={styles.head}><h3>{t('Bitcoin balance and history')}</h3>
        <button type="button" className="ux-button ux-button-small" disabled={busy} onClick={() => void action(() => read())}>{t('Refresh balances')}</button></div>
      {snapshot ? <>
        <dl className={styles.identity}><div><dt>{t('Confirmed balance')}</dt><dd>{bitcoinAmount(snapshot.confirmedSats)}{usdOf(snapshot.confirmedSats, price)}</dd></div>
          <div><dt>{t('Pending change')}</dt><dd>{bitcoinAmount(snapshot.pendingDeltaSats)}</dd></div></dl>
        {snapshot.transactions.length ? <ul className={`ux-list ${styles.holdings}`}>
          {snapshot.transactions.map(tx => <li key={tx.txid} className={styles.bitcoinTx}>
            <a href={`https://mempool.space/tx/${tx.txid}`} target="_blank" rel="noopener noreferrer" aria-label={t('View Bitcoin transaction {0}', tx.txid)}>
              {tx.txid.slice(0, 8)}…{tx.txid.slice(-6)}</a>
            <span>{t(tx.confirmed ? 'Confirmed' : 'Pending')}</span><strong>{bitcoinAmount(tx.netSats)}</strong>
          </li>)}
        </ul> : <p className={styles.note}>{t('No Bitcoin transactions yet.')}</p>}
        {snapshot.nextCursor && <button type="button" className="ux-button ux-button-small" disabled={busy}
          onClick={() => void action(() => read(snapshot.nextCursor!))}>{t('Load more history')}</button>}
      </> : !notice && <p className={styles.note} role="status">{t('Reading wallet balances…')}</p>}
      {notice && <p className={styles.note} role="status">{t(notice, bitcoinConnector(wallet).name)}</p>}
    </section>
  </div>;
}
