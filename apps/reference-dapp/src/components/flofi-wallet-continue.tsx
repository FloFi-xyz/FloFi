// SPDX-License-Identifier: AGPL-3.0-only
'use client';
/**
 * BUILD-FLOFI-AUTH-WALLETS-001: "Continue in FloFi Wallet" (spec F1.4). A FloFi Wallet request that reaches the page while FloFi Wallet is
 * closed (a sign-in proof during Simulate, a window the person closed) cannot open a popup by itself: browsers allow that only inside a
 * click. This dialog asks for that click. Continue opens or focuses FloFi Wallet and hands it the request; Cancel (or Escape) declines it
 * before FloFi Wallet ever saw it, so nothing was signed. Also exports the lock-state hints the Execute surfaces show (spec §9), and the way
 * back to a FloFi wallet from a page where nobody is signed in, or where Privy's own session ended (BUILD-FLOFI-WALLET-PARITY-MASTER-001).
 */
import { useEffect, useId, useRef, useSyncExternalStore } from 'react';
import { usePathname } from 'next/navigation';
import { useAccountsOffered, useFloFiPrivy } from '../accounts/privy-context';
import { useLocale } from '../i18n/locale';
import { useAccountPresence } from '../state/account-presence';
import { useProductBootstrap } from '../state/product-bootstrap';
import { cancelFloFiWalletRequest, continueInFloFiWallet, floFiWalletSnapshot, subscribeFloFiWallet, usesFloFiWallet, type FloFiWalletSnapshot } from '../wallet/flofi-wallet-channel';
import { floFiWalletMessage } from '../wallet/flofi-signing';

const PURPOSE: Readonly<Record<string, string>> = Object.freeze({
  evm_sign_transaction: 'FloFi Wallet needs to open to show the transaction you authorized.',
  solana_sign_transaction: 'FloFi Wallet needs to open to show the transaction you authorized.',
  evm_sign_message: 'FloFi Wallet needs to open to sign FloFi\'s sign-in message.',
  solana_sign_message: 'FloFi Wallet needs to open to sign FloFi\'s sign-in message.',
});
/** The channel's state, re-rendered on every change (the server render sees the initial, closed state). */
export function useFloFiWallet(): FloFiWalletSnapshot {
  return useSyncExternalStore(subscribeFloFiWallet, floFiWalletSnapshot, floFiWalletSnapshot);
}

export function FloFiWalletContinue() {
  const { t } = useLocale();
  const state = useFloFiWallet();
  const dialog = useRef<HTMLDialogElement>(null), primary = useRef<HTMLButtonElement>(null);
  const titleId = useId(), noteId = useId();
  const waiting = state.waiting !== null;
  useEffect(() => {
    const element = dialog.current;
    if (!waiting || !element) return;
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    if (!element.open) element.showModal();
    primary.current?.focus();
    return () => {
      if (element.open) element.close();
      if (previous?.isConnected) previous.focus({ preventScroll: true });
    };
  }, [waiting]);
  if (!state.waiting) return null;
  const error = state.error ? floFiWalletMessage(state.error) : null;
  function proceed() {
    // The click itself opens FloFi Wallet: no await may come before this call.
    try { continueInFloFiWallet(); } catch { /* the channel records why (blocked pop-up, unavailable); the dialog stays to retry or cancel */ }
  }
  return <dialog ref={dialog} className="wallet-selector flofi-wallet-continue" aria-labelledby={titleId} aria-describedby={noteId}
    onCancel={event => { event.preventDefault(); cancelFloFiWalletRequest(); }}>
    <div className="wallet-selector-panel">
      <div className="wallet-selector-head"><h2 id={titleId}>{t('Continue in FloFi Wallet')}</h2></div>
      <p id={noteId} className="wallet-selector-note">{t(PURPOSE[state.waiting.op] ?? 'FloFi Wallet needs to open to continue.')} {t('Nothing is signed until you confirm there.')}</p>
      {error && <p className="simulation-warning-blocking" role="alert">{t(error)}</p>}
      <div className="signing-actions-row">
        <button ref={primary} type="button" className="primary" onClick={proceed}>{t('Continue in FloFi Wallet')}</button>
        <button type="button" className="secondary" onClick={() => cancelFloFiWalletRequest()}>{t('Cancel')}</button>
      </div>
    </div>
  </dialog>;
}

/**
 * P09, P10: the sign-in page, coming back to `path` (a pathname only: no query or fragment ever enters it). The server returns there only where
 * `safeReturnPath` accepts it (src/accounts/account-session.ts), else to the application. `again`: the account signed in here confirms itself, which
 * brings back the Privy session its FloFi wallet signs with. Always loaded as a document: sign-in runs under its own policy (src/accounts/account-csp.ts).
 */
export const signInHref = (path: string | null | undefined, again = false) => `/login?${again ? 'reauth=1&' : ''}returnTo=${encodeURIComponent(path ?? '/app')}`;
/**
 * P09: whether to offer signing in to use a FloFi wallet: this deployment has accounts and the SERVER says nobody is signed in. Never Privy's own state,
 * which can outlive the FloFi session. Unknown: not offered.
 */
export function useFloFiSignInOffered(enabled = true): boolean {
  const offered = useAccountsOffered() && enabled;
  const { presence } = useAccountPresence(offered, useProductBootstrap().accountPresence ?? null);
  return Boolean(offered && presence?.accounts && !presence.signedIn);
}

/**
 * The FloFi wallet hint next to an Authorize action: shown only when the wallet that will sign is one of the person's FloFi wallets (Privy).
 * Authorize opens Privy's confirmation screen for the exact transaction; a stopped Authorize shows why (`issue`).
 */
export function FloFiWalletLockHint({ account, issue }: { account: string | null | undefined; issue?: string | null }) {
  const { t } = useLocale(), privy = useFloFiPrivy(), pathname = usePathname();
  useFloFiWallet();
  if (!usesFloFiWallet(account)) return null;
  // P10: Privy's session ended before FloFi's, so nothing on this page can make the wallet sign. The reason comes with its way out, as this control's plain
  // status: V2 draws no explanation beside an action (its Editor hides `canvas-sequence-note`), and this answers a press.
  if (issue === 'FLOFI_WALLET_SIGN_IN_REQUIRED' && privy?.ready && !privy.authenticated)
    return <p role="status" data-flofi-wallet-hint="issue">{t(floFiWalletMessage(issue))} <a className="secondary" href={signInHref(pathname, true)}>{t('Sign in again')}</a></p>;
  const text = issue ? floFiWalletMessage(issue) : 'Authorize opens your FloFi wallet, where you confirm the exact transaction.';
  return text ? <p className="canvas-sequence-note" role="status" data-flofi-wallet-hint={issue ? 'issue' : 'ready'}>{t(text)}</p> : null;
}
