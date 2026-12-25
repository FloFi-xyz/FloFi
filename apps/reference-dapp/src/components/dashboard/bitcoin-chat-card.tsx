// SPDX-License-Identifier: AGPL-3.0-only
'use client';
/**
 * BUILD-BITCOIN-WALLET-003 (P07): the chat's native BTC transfer card. The owner completes the transfer here, without opening the Canvas: the card
 * finds the account's proven address in UniSat, Xverse or Leather (the same proof as the Bitcoin wallet panel), then runs the same `BitcoinSend`
 * lifecycle — server estimate, exact Review, wallet signature, verified broadcast and confirmations. The chat's reading only pre-fills what the owner
 * wrote.
 */
import { useEffect, useRef, useState } from 'react';
import { useFloFiPrivy } from '../../accounts/privy-context';
import type { BitcoinChatCard as BitcoinChatCardRequest } from '../../domain/bitcoin-send-chat';
import { useLocale } from '../../i18n/locale';
import { BitcoinApprovalTransfer, BitcoinSend } from './bitcoin-send';
import { BitcoinConnect, findBitcoinOwner, walletError, type BitcoinOwner } from './bitcoin-connect';
import styles from './portfolio-widget.module.css';

export function BitcoinChatCard({ request, locked = false, onContinue, handoffId }: { request: BitcoinChatCardRequest; locked?: boolean; onContinue?: (() => void) | undefined; handoffId?: string | undefined }) {
  const { t } = useLocale();
  const privy = useFloFiPrivy();
  const privyRef = useRef(privy);
  useEffect(() => { privyRef.current = privy; }, [privy]);
  const [state, setState] = useState<BitcoinOwner>({ kind: 'LOADING' });
  const token = async () => {
    const active = privyRef.current;
    return active?.ready && active.authenticated ? active.getAccessToken().catch(() => null) : null;
  };

  useEffect(() => {
    let active = true;
    void token().then(findBitcoinOwner).then(next => { if (active) setState(next); }, cause => { if (active) setState({ kind: 'UNAVAILABLE', message: walletError(cause) }); });
    return () => { active = false; };
  }, []);

  if (state.kind === 'LOADING') return <p className={styles.note} role="status">{t('Reading your Bitcoin wallet…')}</p>;
  if (state.kind === 'UNAVAILABLE') return <p className={styles.note} role="alert">{t(state.message)}</p>;
  if (state.kind === 'CONNECT') {
    const connect = <BitcoinConnect onReady={setState} text={state.embeddedOnly
      ? 'Sending from the FloFi embedded Bitcoin wallet is not available yet. Export it, or connect UniSat, Xverse or Leather to send.'
      : 'Connect UniSat, Xverse or Leather on Bitcoin Mainnet to send bitcoin.'}/>;
    return handoffId ? <BitcoinApprovalTransfer handoffId={handoffId}>{connect}</BitcoinApprovalTransfer> : connect;
  }
  return <div className="bitcoin-chat-card">
    <BitcoinSend onContinue={onContinue} locked={locked || handoffId !== undefined} handoffId={handoffId} key={JSON.stringify([state.owner, handoffId, request])} owner={state.owner} wallet={state.wallet} currentPrivyToken={token} showForm={request.intent !== 'STATUS'} trackLatest={request.intent === 'STATUS'} raiseLatest={request.raiseFee === true}
      prefill={request.intent === 'SEND' ? { recipient: request.recipient, amount: request.amount, payments: request.payments, fee: request.fee } : undefined}/>
  </div>;
}
