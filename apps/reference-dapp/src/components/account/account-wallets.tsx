// SPDX-License-Identifier: AGPL-3.0-only
'use client';
/**
 * FloFi account pieces of Credentials → Wallets (BUILD-FLOFI-AUTH-WALLETS-001; Privy since BUILD-FLOFI-PRIVY-UX-001; one section since
 * BUILD-FLOFI-WALLET-UX-EXECUTION-FIX-001, see src/domain/wallet-inventory.ts and secondary-product-workspace.tsx).
 *
 * Export:
 * - a Privy wallet opens Privy's own export screen (the key is shown inside Privy's isolated frame, never to FloFi);
 * - a legacy FloFi Wallet (Turnkey) wallet, created before Privy, keeps its export in FloFi Wallet on its own origin (fresh unlock,
 *   explicit confirmation, the secret shown only inside Turnkey's frame). That is its migration path: export it, then import the key
 *   with Privy (Credentials → Wallets → Import wallet). FloFi never moves funds or replaces an address by itself.
 * MetaMask, Phantom and other external wallets never offer key export: FloFi never held their keys.
 */
import { useEffect, useId, useRef, useState } from 'react';
import { useLocale } from '../../i18n/locale';
import { deleteFloFiAccount, type AccountState } from '../../app/account-action';
import { openFloFiWallet, requestFloFiWallet } from '../../wallet/flofi-wallet-channel';
import { syncFloFiWallets } from '../../wallet/flofi-wallet-sync';
import { exportActions, isLegacyWallet, type AccountWallet } from '../../accounts/account-model';
import { useFloFiPrivy } from '../../accounts/privy-client';
import { invalidateSavedRecipients } from '../../state/saved-recipients-store';
import { beginPageExit } from '../../accounts/page-exit';
import { conversationStorage, forgetConversations } from '../../domain/conversation-persistence';
import { forgetLastWorkflows, visitStorage } from '../../domain/last-workflow';
import { forgetTour } from '../../appv2/tour-state';
import { useFloFiWallet } from '../flofi-wallet-continue';
import { AccountIcon } from './account-icons';
import { accountMessage } from './account-messages';
import styles from './account.module.css';

const PRIVY_EXPORT_WAIT_MS = 45_000;
// Privy's export promise resolves on dismissal. Keep a lock across wallet cards and route changes,
// even if FloFi stops waiting for an SDK invocation that might still open its secure modal.
let privyExportPending = false;
export const isPrivyExportPending = () => privyExportPending;

/**
 * The export entry point. It never shows a secret itself: a Privy wallet's key appears only in Privy's own export screen; a legacy
 * FloFi Wallet (Turnkey) wallet exports in FloFi Wallet (another origin), which asks for a fresh unlock and confirmation there.
 */
export function ExportWalletDialog({ wallet, state, onClose }: { wallet: AccountWallet; state: AccountState; onClose(): void }) {
  const { t } = useLocale();
  const privy = useFloFiPrivy();
  const legacyChannel = useFloFiWallet();
  const dialog = useRef<HTMLDialogElement>(null), titleId = useId();
  const legacy = isLegacyWallet(wallet);
  const [copyStatus, setCopyStatus] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const [handedOff, setHandedOff] = useState(false);
  const wait = useRef<ReturnType<typeof setTimeout> | null>(null);
  const mounted = useRef(false);
  const inProgress = useRef(false);
  const actions = exportActions(wallet);
  const ready = legacy ? state.availability.legacyWallets && legacyChannel.configured : Boolean(privy?.ready && privy.authenticated);
  useEffect(() => {
    mounted.current = true;
    const element = dialog.current, previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    if (element && !element.open) element.showModal();
    return () => {
      mounted.current = false;
      if (wait.current !== null) clearTimeout(wait.current);
      if (element?.open) element.close();
      if (previous?.isConnected) previous.focus({ preventScroll: true });
    };
  }, []);
  useEffect(() => { if (legacy && state.availability.legacyWallets) void syncFloFiWallets({ force: true }); }, [legacy, state.availability.legacyWallets]);
  async function openPrivy() {
    if (!privy || privyExportPending) {
      setError('PRIVY_EXPORT_IN_PROGRESS');
      return;
    }
    privyExportPending = true;
    const element = dialog.current;
    // Privy's modal is outside this native dialog. Closing the browser's top layer gives it focus
    // and pointer access. Call the SDK in the initiating click, before awaiting anything.
    element?.close();
    setHandedOff(true);
    wait.current = setTimeout(() => {
      setBusy(false);
      setError('PRIVY_EXPORT_TIMEOUT');
    }, PRIVY_EXPORT_WAIT_MS);
    try {
      await privy.exportWallet(wallet.ecosystem, wallet.address);
      if (mounted.current) { setError(null); setDone(true); }
    } catch (cause) {
      if (mounted.current) setError(cause instanceof Error ? cause.message : 'PRIVY_WALLET_EXPORT_FAILED');
    } finally {
      if (wait.current !== null) clearTimeout(wait.current);
      wait.current = null;
      privyExportPending = false;
      if (mounted.current) {
        setHandedOff(false);
        if (element?.isConnected && !element.open) element.showModal();
      }
    }
  }
  async function open(kind: 'private-key' | 'recovery-phrase') {
    if (!ready || inProgress.current) return;
    inProgress.current = true; setCopyStatus('');
    setBusy(true); setError(null); setDone(false);
    try {
      if (!legacy) { await openPrivy(); return; }
      // The separate legacy window needs this click's browser gesture.
      openFloFiWallet();
      await requestFloFiWallet({ op: 'export', walletId: wallet.id, kind });
      if (mounted.current) setDone(true);
    } catch (cause) {
      if (mounted.current) setError(cause instanceof Error ? cause.message : 'MANAGED_EXPORT_UNAVAILABLE');
    } finally {
      inProgress.current = false;
      if (mounted.current) setBusy(false);
    }
  }
  return <>{handedOff && <div className="workspace-inline-form">
    {busy && <p role="status">{t('Continue in the export screen…')}</p>}
    {error && <p className={styles.error} role="alert">{t(accountMessage(error))}</p>}
    <button type="button" className="workspace-action" onClick={onClose}>{t('Close')}</button>
  </div>}
  <dialog ref={dialog} className={styles.frameDialog} aria-labelledby={titleId} onCancel={event => { event.preventDefault(); onClose(); }}>
    <div className={styles.frameBody}>
      <button type="button" className={styles.close} aria-label={t('Close')} onClick={onClose}><AccountIcon name="close" size={16}/></button>
      <h2 id={titleId}>{t('Export wallet')}</h2>
      <p>{t(actions.includes('recovery-phrase') ? 'Copy either your private key or recovery phrase to use this wallet in another app.' : 'Copy your private key to use this wallet in another app.')}</p>
      <div className={styles.warning} role="note"><AccountIcon name="warning" size={18}/><span>{t('Never share your private key or recovery phrase with anyone. Whoever has it controls this wallet and its funds. FloFi will never ask for it.')}</span></div>
      <div className={styles.walletBox}><span>{t('Your wallet')}</span>
        <div className={styles.walletLine}><span><strong>{wallet.label}</strong><br/><code title={wallet.address}>{wallet.address}</code></span>
          <button type="button" className={styles.copyAddress} aria-label={t('Copy {0} address', wallet.label)} onClick={async () => {
            try { await navigator.clipboard.writeText(wallet.address); setCopyStatus(t('{0} address copied.', wallet.label)); }
            catch { setCopyStatus(t('Address could not be copied.')); }
          }}><AccountIcon name="copy" size={15}/></button>
        </div>{copyStatus && <small role="status">{copyStatus}</small>}</div>
      <p className={styles.small}>{t(legacy
        ? 'This wallet was created in the earlier FloFi Wallet. Export happens there, in a separate secure window: you unlock it again, confirm, and the secret is shown only inside Turnkey’s secure frame. To keep using it in FloFi, import the key afterwards in Add wallets.'
        : 'Export happens in Privy’s own secure screen. The key is shown only there; FloFi never sees it.')}</p>
      {!ready && <p className={styles.small} role="status">{t(accountMessage(legacy ? 'MANAGED_WALLETS_NOT_CONFIGURED' : 'PRIVY_SESSION_REQUIRED'))}</p>}
      <div className={styles.exportActions}>
        {actions.includes('private-key') && <button type="button" className={styles.primary} disabled={busy || !ready} onClick={() => void open('private-key')}>
          <AccountIcon name="key" size={18}/>{t(legacy ? 'Export private key in FloFi Wallet' : 'Export private key')}</button>}
        {actions.includes('recovery-phrase') && <button type="button" className={styles.primary} disabled={busy || !ready} onClick={() => void open('recovery-phrase')}>
          <AccountIcon name="phrase" size={18}/>{t('Export recovery phrase in FloFi Wallet')}</button>}
      </div>
      {busy && <p className={styles.status} role="status">{t(legacy ? 'Continue in FloFi Wallet…' : 'Continue in the export screen…')}</p>}
      {done && <p className={styles.status} role="status">{t(legacy ? 'Export finished in FloFi Wallet.' : 'Export screen closed.')}</p>}
      {error && <p className={styles.error} role="alert">{t(accountMessage(error))}</p>}
      <p className={styles.protected}><AccountIcon name="lock" size={14}/>{t('Protected by')} <strong>{legacy ? 'Turnkey' : 'Privy'}</strong></p>
    </div>
  </dialog></>;
}

/** Deleting the FloFi account: explicit confirmation, a recent sign-in, and an honest statement of what is and is not deleted. */
/** `actionLabel` (APPV2, optional): the words on the control that opens the confirmation; absent, they are the existing ones. Nothing else changes. */
/**
 * BUILD-FLOFI-UX-POLISH-001 (P03): deleting the FloFi account — the one deletion of both presentations (this inline confirmation and V2's
 * dialog). The server action decides (session, recent sign-in, its own checks); a request already sent is never sent again (`busy`).
 */
export function useAccountDeletion() {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const sending = useRef(false);
  async function remove() {
    if (sending.current) return;
    sending.current = true; setBusy(true); setError(null);
    const result = await deleteFloFiAccount().catch(() => ({ ok: false as const, code: 'ACCOUNTS_UNAVAILABLE' }));
    if (!result.ok) { sending.current = false; setBusy(false); setError(result.code); return; }
    invalidateSavedRecipients();
    // HOTFIX-P1-CHAT-RECOVERY: the deleted account's FloFi conversations kept in this tab go with it; the leaving page keeps none again.
    beginPageExit(); forgetConversations(conversationStorage()); forgetLastWorkflows(visitStorage());
    // BUILD-FLOFI-ONBOARDING-RESPONSIVE-001 (P01): the deleted account's first-access tour record in this browser goes with it.
    forgetTour();
    window.location.assign('/login');
  }
  return { remove, busy, error, clearError: () => setError(null) };
}

export function DeleteAccount({ state, actionLabel = 'Delete FloFi account' }: { state: AccountState; actionLabel?: string }) {
  const { t } = useLocale();
  const [confirming, setConfirming] = useState(false);
  const { remove, busy, error, clearError } = useAccountDeletion();
  const managed = state.account?.wallets.some(wallet => wallet.origin !== 'external') ?? false;
  return <div className="workspace-inline-form" role="group" aria-label={t('Delete FloFi account')}>
    {confirming ? <>
      <p>{t('Delete your FloFi account? Your sign-in identities, sessions, saved wallet addresses and saved recipients are deleted from FloFi.')}{' '}
        {t('Deleting your account also disables your developer projects and revokes their credentials.')}{' '}
        {t(managed ? 'Wallets created or imported in FloFi are not deleted: they stay with their provider and their funds are unchanged. Export them first if you want to keep using them elsewhere.'
          : 'Your wallets and their funds are not affected.')}{' '}
        {state.account?.privy ? t('Your sign-in and wallets at our wallet provider, Privy, are not deleted by this. To have Privy delete them too, export your wallets first, then ask FloFi (see Privacy).') : null}</p>
      <div className="workspace-wallet-actions"><button type="button" className="workspace-action workspace-action-danger" disabled={busy} onClick={() => void remove()}>{t('Delete account')}</button>
        <button type="button" className="workspace-action" onClick={() => { setConfirming(false); clearError(); }}>{t('Cancel')}</button></div>
      {error === 'ACCOUNT_REAUTHENTICATION_REQUIRED' ? <p className="workspace-inline-error" role="alert">{t(accountMessage(error))}{' '}
        <a className="workspace-action" style={{ textDecoration: 'none' }} href="/login?returnTo=%2Fapp%2Fcredentials">{t('Sign in again')}</a></p>
        : error && <p className="workspace-inline-error" role="alert">{t(accountMessage(error))}</p>}
    </> : <div className="workspace-wallet-actions"><button type="button" className="workspace-action workspace-action-danger" onClick={() => setConfirming(true)}>{t(actionLabel)}</button></div>}
  </div>;
}
