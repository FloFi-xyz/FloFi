// SPDX-License-Identifier: AGPL-3.0-only
'use client';
/**
 * BUILD-BITCOIN-CROSSCHAIN-004-COMPLETION (P03/P04/P05): /approve for a Bitcoin-origin conversion handed off by MCP, a channel or the Developer API. The
 * reviewed workflow is ONE Bitcoin-origin bridge node; this runs it in the existing Bridge from Bitcoin panel, locked to that node (destination, asset,
 * exact amount, slippage, recipient) and bound to the approval on the server (`bitcoinBridgeSimulate` with the handoff, re-checked at Authorize). The
 * source is the account's proven UniSat address (the same proof as the chat's Bitcoin card); a `CONNECTED_DESTINATION_WALLET` recipient is the wallet
 * of the destination network the owner proved on this page. Nothing here signs: the owner reviews the live quote and signs the deposit in UniSat.
 */
import { useEffect, useRef, useState } from 'react';
import { universalNetworkOfChain, type BitcoinOriginBridgeFields } from '@defi-workflow-engine/workflow-contracts';
import { useFloFiPrivy } from '../accounts/privy-context';
import { bitcoinWalletList } from '../app/account-action';
import { useLocale } from '../i18n/locale';
import { BitcoinBridge } from './dashboard/bitcoin-bridge';
import { connectExternal, matchesUniSat, uniSat, walletError } from './dashboard/bitcoin-wallet';
import styles from './dashboard/portfolio-widget.module.css';

type Owner = { readonly kind: 'LOADING' } | { readonly kind: 'READY'; readonly owner: string } | { readonly kind: 'CONNECT'; readonly embeddedOnly: boolean }
  | { readonly kind: 'UNAVAILABLE'; readonly message: string };

/** The recipient of the locked run: the node's explicit address, or the proven wallet of the destination network (never guessed). */
export function approvalBitcoinBridgeRecipient(bridge: BitcoinOriginBridgeFields, wallets: { readonly eip155: string | null; readonly solana: string | null }): string | null {
  if (bridge.recipient !== 'CONNECTED_DESTINATION_WALLET' && bridge.recipient !== 'CONNECTED_OWNER') return bridge.recipient;
  const ecosystem = universalNetworkOfChain(bridge.destinationChain)?.ecosystem;
  return ecosystem === 'SOLANA' ? wallets.solana : ecosystem === 'EVM' ? wallets.eip155 : null;
}

export function ApprovalBitcoinBridge({ approvalId, bridge, wallets }: { approvalId: string; bridge: BitcoinOriginBridgeFields;
  wallets: { readonly eip155: string | null; readonly solana: string | null } }) {
  const { t } = useLocale();
  const privy = useFloFiPrivy(), privyRef = useRef(privy);
  useEffect(() => { privyRef.current = privy; }, [privy]);
  const [owner, setOwner] = useState<Owner>({ kind: 'LOADING' });
  const [busy, setBusy] = useState(false);
  const token = async () => {
    const active = privyRef.current;
    return active?.ready && active.authenticated ? active.getAccessToken().catch(() => null) : null;
  };
  useEffect(() => {
    let active = true;
    void (async (): Promise<Owner> => {
      const result = await bitcoinWalletList(await token());
      if (!result.ok) return { kind: 'UNAVAILABLE', message: walletError(new Error(result.code)) };
      const external = result.value.external;
      return external && await matchesUniSat(uniSat(), external).catch(() => false) ? { kind: 'READY', owner: external }
        : { kind: 'CONNECT', embeddedOnly: result.value.embedded.length > 0 && !external };
    })().then(next => { if (active) setOwner(next); }, cause => { if (active) setOwner({ kind: 'UNAVAILABLE', message: walletError(cause) }); });
    return () => { active = false; };
  }, []);

  const network = universalNetworkOfChain(bridge.destinationChain), recipient = approvalBitcoinBridgeRecipient(bridge, wallets);
  if (owner.kind === 'LOADING') return <p className={styles.note} role="status">{t('Reading your Bitcoin wallet…')}</p>;
  if (owner.kind === 'UNAVAILABLE') return <p className={styles.note} role="alert">{t(owner.message)}</p>;
  // BUILD-FLOFI-WALLET-PARITY-MASTER-001 (P04): with only the FloFi Bitcoin wallet, the card says why it cannot approve this, as the chat's card does.
  if (owner.kind === 'CONNECT') return <div className={styles.bitcoinReview}>
    <p className={styles.note}>{t(owner.embeddedOnly
      ? 'Bridging from the FloFi embedded Bitcoin wallet is not available yet. Use UniSat to bridge from Bitcoin.'
      : 'Connect your UniSat wallet (a Native SegWit bc1q address on Bitcoin Mainnet) to convert bitcoin.')}</p>
    <div className={styles.controls}><button type="button" className="ux-button ux-button-small" disabled={busy} onClick={() => {
      setBusy(true);
      void connectExternal().then(address => setOwner({ kind: 'READY', owner: address }),
        cause => setOwner({ kind: 'UNAVAILABLE', message: walletError(cause) })).finally(() => setBusy(false));
    }}>{t('Connect UniSat')}</button></div>
  </div>;
  if (!recipient || !network) return <p className={styles.note} role="status">{t('Prove your {0} wallet above: it receives the converted funds.',
    network?.ecosystem === 'SOLANA' ? 'Solana' : 'EVM')}</p>;
  return <div className="bitcoin-chat-card">
    <BitcoinBridge key={JSON.stringify([owner.owner, approvalId, recipient])} owner={owner.owner} currentPrivyToken={token} handoffId={approvalId}
      request={{ destinationChain: bridge.destinationChain, outputAsset: bridge.outputAsset, amount: { kind: 'SATS', sats: bridge.amountSats }, recipient,
        slippageBps: bridge.slippageBps }}/>
  </div>;
}
