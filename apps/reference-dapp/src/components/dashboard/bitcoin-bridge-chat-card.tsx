// SPDX-License-Identifier: AGPL-3.0-only
'use client';
/**
 * BUILD-BITCOIN-CROSSCHAIN-004-COMPLETION (P01, P02): a Bitcoin-origin bridge completed where it was asked (the chat, or the Canvas Simulate and
 * Execute stages of a lone Bitcoin-origin bridge node), without the wallet panel. The card proves the account's UniSat address exactly as the
 * native BTC transfer card does (`bitcoin-chat-card.tsx`), then runs the existing Bridge from Bitcoin lifecycle (`BitcoinBridge`) with the request
 * locked: Relay's genuine quote, the Review, the owner's explicit approval and UniSat signature, the verified broadcast, the status and the receipt
 * links. Nothing here quotes, builds or signs anything itself.
 */
import { useEffect, useRef, useState } from 'react';
import { useFloFiPrivy } from '../../accounts/privy-context';
import { bitcoinWalletList } from '../../app/account-action';
import { bitcoinBridgeInfo } from '../../app/bitcoin-transfer-action';
import type { BitcoinOriginLockedRequest } from '../../domain/bitcoin-bridge-authoring';
import type { BitcoinBridgeRecord } from '../../server/bitcoin-wallet/bridge-service';
import { useLocale } from '../../i18n/locale';
import { BitcoinBridge } from './bitcoin-bridge';
import { connectExternal, matchesUniSat, uniSat, walletError } from './bitcoin-wallet';
import styles from './portfolio-widget.module.css';

type State = { readonly kind: 'LOADING' } | { readonly kind: 'READY'; readonly owner: string } | { readonly kind: 'DISABLED' }
  | { readonly kind: 'CONNECT'; readonly embeddedOnly: boolean } | { readonly kind: 'UNAVAILABLE'; readonly message: string };

/** `request`: a locked bridge; without one (`trackLatest`), the account's latest Bitcoin-origin run and its status. */
export function BitcoinBridgeChatCard({ request, trackLatest = false, handoffId, onContinue, onDone }: { request?: BitcoinOriginLockedRequest | undefined;
  trackLatest?: boolean; handoffId?: string | undefined; onContinue?: (() => void) | undefined; onDone?: ((record: BitcoinBridgeRecord) => void) | undefined }) {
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
    const info = await bitcoinBridgeInfo().catch(() => null);
    if (!info?.ok || !info.value.enabled) return { kind: 'DISABLED' };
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
  if (state.kind === 'DISABLED') return <p className={styles.note} role="status">{t('Bridging from Bitcoin is not enabled on this deployment.')}</p>;
  if (state.kind === 'UNAVAILABLE') return <p className={styles.note} role="alert">{t(state.message)}</p>;
  if (state.kind === 'CONNECT') return <div className={styles.bitcoinReview}>
    <p className={styles.note}>{t(state.embeddedOnly
      ? 'Bridging from the FloFi embedded Bitcoin wallet is not available yet. Use UniSat to bridge from Bitcoin.'
      : 'Connect your UniSat wallet (a Native SegWit bc1q address on Bitcoin Mainnet) to bridge from Bitcoin.')}</p>
    <div className={styles.controls}><button type="button" className="ux-button ux-button-small" disabled={busy} onClick={() => {
      setBusy(true);
      void connectExternal().then(owner => setState({ kind: 'READY', owner }),
        cause => setState({ kind: 'UNAVAILABLE', message: walletError(cause) })).finally(() => setBusy(false));
    }}>{t('Connect UniSat')}</button></div>
  </div>;
  return <div className="bitcoin-chat-card">
    <BitcoinBridge key={JSON.stringify([state.owner, handoffId, request ?? null, trackLatest])} owner={state.owner} currentPrivyToken={token}
      {...request ? { request } : {}} {...handoffId !== undefined ? { handoffId } : {}} {...onDone ? { onDone } : {}} onContinue={onContinue} trackLatest={!request && trackLatest}/>
  </div>;
}
