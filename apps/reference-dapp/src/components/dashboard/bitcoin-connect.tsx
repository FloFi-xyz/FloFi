// SPDX-License-Identifier: AGPL-3.0-only
'use client';
/**
 * BUILD-BITCOIN-WALLET-005 (P01/P02): connecting a Bitcoin wallet that signs in the browser, shared by the Bitcoin wallet panel and by every card that
 * needs one (a transfer, a bridge from Bitcoin, an approval). One wallet is connected at a time: its address is proven to the server by a signed message
 * and the server remembers which wallet proved it.
 */
import { useState } from 'react';
import { beginBitcoinWalletConnection, bitcoinWalletList, finishBitcoinWalletConnection } from '../../app/account-action';
import { useLocale } from '../../i18n/locale';
import { BITCOIN_CONNECTOR_LIST, bitcoinConnector, holdsAddress, type BitcoinConnectorId } from './bitcoin-connectors';
import styles from './portfolio-widget.module.css';

const fail = (value: string): never => { throw new Error(value); };
const valueOf = <T,>(result: { ok: true; value: T } | { ok: false; code: string }): T => result.ok ? result.value : fail(result.code);

/** The wallet's address, proven to the server. The wallet must still hold it, on Bitcoin Mainnet, after it signed. */
export async function connectExternal(id: BitcoinConnectorId): Promise<string> {
  const connector = bitcoinConnector(id), account = await connector.connect();
  const { challenge, message } = valueOf(await beginBitcoinWalletConnection(account.address));
  const signature = await connector.prove(account, message);
  if (!await holdsAddress(id, account.address)) return fail('BITCOIN_CONNECTOR_CHANGED');
  return valueOf(await finishBitcoinWalletConnection(challenge, account.publicKey, signature, id));
}

/** The owner-facing sentence (a catalog key; `{0}` is the wallet's name). */
export const walletError = (error: unknown) => {
  switch (error instanceof Error ? error.message : '') {
    case 'BITCOIN_CONNECTOR_MISSING': return 'Open FloFi in a browser with the {0} extension.';
    case 'BITCOIN_CONNECTOR_NETWORK': return 'Switch {0} to Bitcoin Mainnet and try again.';
    case 'BITCOIN_CONNECTOR_CHANGED': return 'The selected {0} account or network changed. Connect again.';
    case 'BITCOIN_WALLET_ADDRESS_UNSUPPORTED': return 'Choose a Native SegWit (bc1q), Nested SegWit (3…) or Taproot (bc1p) address in {0}.';
    case 'BITCOIN_WALLET_PROVISIONING': return 'Your Bitcoin wallet was requested. Refresh to check when it is ready.';
    case 'BITCOIN_WALLET_PROOF_REQUIRED': return 'Reconnect your Bitcoin wallet to use this address.';
    case 'BITCOIN_WALLET_ALREADY_LINKED': return 'This Bitcoin address is already linked to another FloFi account.';
    case 'PRIVY_ACCOUNT_MISMATCH': case 'PRIVY_ACCOUNT_NOT_LINKED': return 'Sign in to the FloFi account that owns this wallet.';
    case 'ACCOUNT_SESSION_REQUIRED': return 'Sign in to manage your Bitcoin wallets.';
    case 'ACCOUNT_REAUTHENTICATION_REQUIRED': return 'For your security, confirm it’s you by signing in again.';
    // BUILD-FLOFI-WALLET-PARITY-MASTER-001 (P03): the person closed Privy's window during creation or export; nothing failed.
    case 'PRIVY_USER_CANCELLED': return 'You closed the window before it finished. Nothing changed.';
    default: return 'The Bitcoin wallet request could not finish. Try again.';
  }
};

/** One button per supported wallet, whether or not it is installed (a missing one says how to get it). */
export function BitcoinConnectButtons({ disabled, onConnect }: { disabled: boolean; onConnect(id: BitcoinConnectorId): void }) {
  const { t } = useLocale();
  return <>{BITCOIN_CONNECTOR_LIST.map(({ id, name }) => <button key={id} type="button" className="ux-button ux-button-small" disabled={disabled}
    onClick={() => onConnect(id)}>{t('Connect {0}', name)}</button>)}</>;
}

/** The wallet a card signs with: the account's proven address while its wallet still holds it, or what is missing. */
export type BitcoinOwner = { readonly kind: 'LOADING' } | { readonly kind: 'READY'; readonly owner: string; readonly wallet: BitcoinConnectorId }
  | { readonly kind: 'CONNECT'; readonly embeddedOnly: boolean } | { readonly kind: 'UNAVAILABLE'; readonly message: string };
export async function findBitcoinOwner(accessToken: string | null): Promise<BitcoinOwner> {
  const result = await bitcoinWalletList(accessToken);
  if (!result.ok) return { kind: 'UNAVAILABLE', message: walletError(new Error(result.code)) };
  const { external, externalWallet, embedded } = result.value;
  return external && await holdsAddress(externalWallet, external) ? { kind: 'READY', owner: external, wallet: bitcoinConnector(externalWallet).id }
    : { kind: 'CONNECT', embeddedOnly: embedded.length > 0 && !external };
}
/** `text`: why this card needs a wallet. A refusal is shown here, so the person can choose another wallet. */
export function BitcoinConnect({ text, onReady }: { text: string; onReady(owner: BitcoinOwner): void }) {
  const { t } = useLocale();
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<{ readonly text: string; readonly name: string } | null>(null);
  return <div className={styles.bitcoinReview}>
    <p className={styles.note}>{t(text)}</p>
    <div className={styles.controls}><BitcoinConnectButtons disabled={busy} onConnect={id => {
      setBusy(true); setRefusal(null);
      void connectExternal(id).then(owner => onReady({ kind: 'READY', owner, wallet: id }),
        cause => setRefusal({ text: walletError(cause), name: bitcoinConnector(id).name })).finally(() => setBusy(false));
    }}/></div>
    {refusal && <p className={styles.note} role="alert">{t(refusal.text, refusal.name)}</p>}
  </div>;
}
