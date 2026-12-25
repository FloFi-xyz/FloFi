// SPDX-License-Identifier: AGPL-3.0-only
'use client';
/**
 * BUILD-BITCOIN-CROSSCHAIN-004-COMPLETION (P01, P02): a Bitcoin-origin bridge completed where it was asked (the chat, or the Canvas Simulate and
 * Execute stages of a lone Bitcoin-origin bridge node), without the wallet panel. The card proves the account's Bitcoin address exactly as the
 * native BTC transfer card does (`bitcoin-chat-card.tsx`), then runs the existing Bridge from Bitcoin lifecycle (`BitcoinBridge`) with the request
 * locked: Relay's genuine quote, the Review, the owner's explicit approval and wallet signature, the verified broadcast, the status and the receipt
 * links. Nothing here quotes, builds or signs anything itself.
 */
import { useEffect, useRef, useState } from 'react';
import { useFloFiPrivy } from '../../accounts/privy-context';
import { bitcoinBridgeInfo } from '../../app/bitcoin-transfer-action';
import type { BitcoinOriginLockedRequest } from '../../domain/bitcoin-bridge-authoring';
import type { BitcoinBridgeRecord } from '../../server/bitcoin-wallet/bridge-service';
import { useLocale } from '../../i18n/locale';
import { BitcoinBridge } from './bitcoin-bridge';
import { BitcoinConnect, findBitcoinOwner, walletError, type BitcoinOwner } from './bitcoin-connect';
import styles from './portfolio-widget.module.css';

type State = BitcoinOwner | { readonly kind: 'DISABLED' };

/** `request`: a locked bridge; without one (`trackLatest`), the account's latest Bitcoin-origin run and its status. */
export function BitcoinBridgeChatCard({ request, trackLatest = false, handoffId, onContinue, onDone }: { request?: BitcoinOriginLockedRequest | undefined;
  trackLatest?: boolean; handoffId?: string | undefined; onContinue?: (() => void) | undefined; onDone?: ((record: BitcoinBridgeRecord) => void) | undefined }) {
  const { t } = useLocale();
  const privy = useFloFiPrivy();
  const privyRef = useRef(privy);
  useEffect(() => { privyRef.current = privy; }, [privy]);
  const [state, setState] = useState<State>({ kind: 'LOADING' });
  const token = async () => {
    const active = privyRef.current;
    return active?.ready && active.authenticated ? active.getAccessToken().catch(() => null) : null;
  };

  async function locate(): Promise<State> {
    const info = await bitcoinBridgeInfo().catch(() => null);
    if (!info?.ok || !info.value.enabled) return { kind: 'DISABLED' };
    return findBitcoinOwner(await token());
  }
  useEffect(() => {
    let active = true;
    void locate().then(next => { if (active) setState(next); }, cause => { if (active) setState({ kind: 'UNAVAILABLE', message: walletError(cause) }); });
    return () => { active = false; };
  }, []);

  if (state.kind === 'LOADING') return <p className={styles.note} role="status">{t('Reading your Bitcoin wallet…')}</p>;
  if (state.kind === 'DISABLED') return <p className={styles.note} role="status">{t('Bridging from Bitcoin is not enabled on this deployment.')}</p>;
  if (state.kind === 'UNAVAILABLE') return <p className={styles.note} role="alert">{t(state.message)}</p>;
  if (state.kind === 'CONNECT') return <BitcoinConnect onReady={setState} text={state.embeddedOnly
    ? 'Bridging from the FloFi embedded Bitcoin wallet is not available yet. Connect UniSat, Xverse or Leather to bridge from Bitcoin.'
    : 'Connect UniSat, Xverse or Leather on Bitcoin Mainnet to bridge from Bitcoin.'}/>;
  return <div className="bitcoin-chat-card">
    <BitcoinBridge key={JSON.stringify([state.owner, handoffId, request ?? null, trackLatest])} owner={state.owner} wallet={state.wallet} currentPrivyToken={token}
      {...request ? { request } : {}} {...handoffId !== undefined ? { handoffId } : {}} {...onDone ? { onDone } : {}} onContinue={onContinue} trackLatest={!request && trackLatest}/>
  </div>;
}
