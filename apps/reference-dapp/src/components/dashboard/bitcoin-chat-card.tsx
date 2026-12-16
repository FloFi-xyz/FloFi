// SPDX-License-Identifier: AGPL-3.0-only
'use client';
/**
 * BUILD-BITCOIN-WALLET-003 (P07): the chat's native BTC transfer card. The owner completes the transfer here, without opening the Canvas: the card
 * finds the account's proven UniSat address (the same proof as the Bitcoin wallet panel), then runs the same `BitcoinSend` lifecycle — server
 * estimate, exact Review, UniSat signature, verified broadcast and confirmations. The chat's reading only pre-fills what the owner wrote.
 */
import { useEffect, useRef, useState } from 'react';
import { useFloFiPrivy } from '../../accounts/privy-context';
import { bitcoinWalletList } from '../../app/account-action';
import type { BitcoinChatCard as BitcoinChatCardRequest } from '../../domain/bitcoin-send-chat';
import { useLocale } from '../../i18n/locale';
import { BitcoinSend } from './bitcoin-send';
import { connectExternal, matchesUniSat, uniSat, walletError } from './bitcoin-wallet';
import styles from './portfolio-widget.module.css';

type State = { readonly kind: 'LOADING' } | { readonly kind: 'READY'; readonly owner: string }
  | { readonly kind: 'CONNECT'; readonly embeddedOnly: boolean } | { readonly kind: 'UNAVAILABLE'; readonly message: string };

export function BitcoinChatCard({ request, locked = false, onContinue, handoffId }: { request: BitcoinChatCardRequest; locked?: boolean; onContinue?: (() => void) | undefined; handoffId?: string | undefined }) {
  const { t } = useLocale();
  const privy = useFloFiPrivy();
  const privyRef = useRef(privy);
  useEffect(() => { privyRef.current = privy; }, [privy]);
  const [state, setState] = useState<State>({ kind: 'LOADING' });
  const [busy, setBusy] = useState(false);
  const token = async () => {
    const active = privyRef.current;
    return active?.ready && active.authenticated ? active.getAccessToken().catch(() => null) : null;
  };

  async function locate(): Promise<State> {
    const result = await bitcoinWalletList(await token());
    if (!result.ok) return { kind: 'UNAVAILABLE', message: walletError(new Error(result.code)) };
    const external = result.value.external;
    if (external && await matchesUniSat(uniSat(), external).catch(() => false)) return { kind: 'READY', owner: external };
    return { kind: 'CONNECT', embeddedOnly: result.value.embedded.length > 0 && !external };
  }
  useEffect(() => {
    let active = true;
    void locate().then(next => { if (active) setState(next); }, cause => { if (active) setState({ kind: 'UNAVAILABLE', message: walletError(cause) }); });
    return () => { active = false; };
  }, []);

  if (state.kind === 'LOADING') return <p className={styles.note} role="status">{t('Reading your Bitcoin wallet…')}</p>;
  if (state.kind === 'UNAVAILABLE') return <p className={styles.note} role="alert">{t(state.message)}</p>;
  if (state.kind === 'CONNECT') return <div className={styles.bitcoinReview}>
    <p className={styles.note}>{t(state.embeddedOnly
      ? 'Sending from the FloFi embedded Bitcoin wallet is not available yet. Export it or use UniSat to send.'
      : 'Connect your UniSat wallet (a Native SegWit bc1q address on Bitcoin Mainnet) to send bitcoin.')}</p>
    <div className={styles.controls}><button type="button" className="ux-button ux-button-small" disabled={busy} onClick={() => {
      setBusy(true);
      void connectExternal().then(owner => setState({ kind: 'READY', owner }),
        cause => setState({ kind: 'UNAVAILABLE', message: walletError(cause) })).finally(() => setBusy(false));
    }}>{t('Connect UniSat')}</button></div>
  </div>;
  return <div className="bitcoin-chat-card">
    <BitcoinSend onContinue={onContinue} locked={locked || handoffId !== undefined} handoffId={handoffId} key={JSON.stringify([state.owner, handoffId, request])} owner={state.owner} currentPrivyToken={token} showForm={request.intent !== 'STATUS'} trackLatest={request.intent === 'STATUS'}
      prefill={request.intent === 'SEND' ? { recipient: request.recipient, amount: request.amount } : undefined}/>
  </div>;
}
