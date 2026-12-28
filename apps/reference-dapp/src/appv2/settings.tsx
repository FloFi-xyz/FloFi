// SPDX-License-Identifier: AGPL-3.0-only
'use client';
import { reservedWallets } from '../domain/wallet-context';
import { solanaSessionCanSign } from '../wallet/solana-wallet';
import { useFloFiPrivy } from '../accounts/privy-context';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useLocale } from '../i18n/locale';
import type { ShellView } from '../components/app-shell';
import type { TopBarWalletView } from '../components/top-bar';
import type { HeaderSettingsView } from '../components/header-settings';
import { ExportWalletDialog, isPrivyExportPending, useAccountDeletion } from '../components/account/account-wallets';
import { accountMessage } from '../components/account/account-messages';
import { accountState, type AccountState } from '../app/account-action';
import { exportActions, IDENTITY_LABEL, type AccountWallet } from '../accounts/account-model';
import { accountWalletContext, canonicalWalletAddress } from '../domain/wallet-inventory';
import { useBuild009Wallet } from '../state/build009-wallet-store';
import { useJupiter } from '../state/jupiter-store';
import { useCredentials } from '../state/credentials-store';
import { evmNetworkRef, type ConnectedWallet } from '../state/wallet-connection';
import { isFloFiWalletChoice } from '../wallet/flofi-wallet-sync';
import { pageRead } from '../app/page-reads';
import { useProductBootstrap } from '../state/product-bootstrap';
import { sessionIdentity } from '../state/early-reads';
import { forgetPage, keepPage, recallPage } from '../state/page-memory';
import { identityEpoch } from '../state/returned-identity';
import { SITE_LINKS } from '../components/site/site-copy';
import type { AccountSection } from './account-dialog';
import { ExecutionHistory } from './history';
import { useConversations } from './recents';
import { chooseHistory, deleteAllKept, downloadKept, keepVisit, refreshHistory, visitItems } from './conversation-sync';
import { Icon, paths } from './icons';
import { requestProductTour } from './tour-state';
import { SIGN_IN } from './paths';
import { Waiting } from './waiting';
import { Row } from './settings-row';
import styles from './settings.module.css';
import shell from './shell.module.css';

/**
 * APPV2 — "Minha conta": one dialog with the board's seven sections and the execution history (Configurações board), opened from the wallet menu.
 *
 * Every section draws existing functionality and stores nothing of its own:
 * - Geral: the language and theme of the existing Settings menu.
 * - Conta e login: the signed-in account as the server reports it (`accountState`), its sign-in methods (managed on their own page, which has
 *   its own script policy), the one session action, and the existing account deletion with its own confirmation.
 * - Carteiras: the wallets FloFi knows for this person — the account's, this device's and the ones connected now — from the same inventory the
 *   Credentials page lists, each with its whole address; the existing Connect; the existing create-or-import page; and the way to export.
 * - Histórico de execuções: the wallet's execution records, the existing list moved here whole (it is no longer part of Saved plans).
 * - Passkeys and Privacidade e memória: the existing pages, shown as they are.
 * - Notificações: what exists today — always on in FloFi, and Telegram connected or disconnected here directly with the Automations page's own
 *   connection (BUILD-FLOFI-PRODUCT-FIX-005 P04).
 * - Suporte: FloFi's existing public help destinations.
 *
 * Design gaps kept honest (owner decision 4): there is no support inbox, chat or ticket in FloFi today, so Support offers none. Exporting a key (Carteiras) opens the existing Privy export screen, the one Credentials uses, for the
 * account's own FloFi wallets only: the key is shown by Privy, never in a FloFi page (final review SECURITY-2: this entry point is the approved
 * design's, under the never-framed headers of every V2 route).
 */
export type SettingsTab = AccountSection;
const TABS: readonly SettingsTab[] = ['general', 'account', 'wallets', 'history', 'passkeys', 'notifications', 'support', 'privacy'];
const TAB_LABEL: Readonly<Record<SettingsTab, string>> = { general: 'General', account: 'Account and sign-in', wallets: 'Wallets', history: 'Execution history', passkeys: 'Passkeys',
  notifications: 'Notifications', support: 'Support', privacy: 'Privacy & memory' };

export function SettingsDialog({ tab, setTab, close, settings, wallet, wallets, page, closeDrawer, host }: {
  tab: SettingsTab; setTab(tab: SettingsTab): void; close(): void;
  settings: HeaderSettingsView; wallet: TopBarWalletView; wallets: ShellView['wallets']; page: ShellView['page']; closeDrawer(): void;
  /** The V2 root: the dialog is its descendant, so it reads the V2 tokens. */ host: HTMLElement | null;
}) {
  const { t: tr } = useLocale();
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId(), panelId = useId();
  const tabs = TABS, shown = tab;
  // The account as the server reports it (public data only), read when the dialog opens and again after a change made here.
  // What it last said for this same person is drawn at once while it is read again.
  const { conversationScope = null } = useProductBootstrap(), identity = sessionIdentity(conversationScope, useFloFiPrivy());
  const readFor = useRef(identity); readFor.current = identity;
  const [remembered] = useState(() => recallPage<AccountState>('account', identity));
  const [account, setAccount] = useState<AccountState | null>(remembered), [accountRead, setAccountRead] = useState(remembered !== null);
  const loadAccount = useCallback(() => {
    setAccountRead(shown => shown && remembered !== null);
    const asked = readFor.current, epoch = identityEpoch();
    // Remembered only for whoever was asked about: not across a return to the tab, a proof, or another Privy user.
    void pageRead('account', accountState).then(value => { setAccount(value); if (epoch === identityEpoch() && (asked === null || asked === readFor.current)) keepPage('account', readFor.current, value); }, () => { setAccount(null); forgetPage('account'); }).finally(() => setAccountRead(true));
  }, [remembered]);
  useEffect(() => { loadAccount(); }, [loadAccount]);
  // A modal dialog of the platform: focus is held inside it, Escape closes it, and the page behind is inert.
  useEffect(() => {
    const element = dialog.current;
    if (!element || element.open) return;
    // Opened once; it leaves the top layer with its element (closing it here would report a close the person never asked for).
    element.showModal();
  }, [host]);
  if (!host) return null;
  const leave = () => { close(); closeDrawer(); };
  return createPortal(<dialog ref={dialog} className={styles.dialog} aria-labelledby={titleId} data-appv2-layer=""
    onClose={event => { if (event.target === event.currentTarget) close(); }} onCancel={event => { if (event.target !== event.currentTarget) return; event.preventDefault(); close(); }}
    onClick={event => { if (event.target === event.currentTarget) close(); }}>
    <div className={styles.sheet}>
      <nav className={styles.nav} aria-label={tr('Settings sections')}>
        <h1 id={titleId} className={styles.navTitle}>{tr('My account')}</h1>
        <div className={styles.navList} role="tablist" aria-orientation="vertical">
          {tabs.map(item => <button key={item} type="button" role="tab" id={`${panelId}-${item}`} aria-selected={shown === item} aria-controls={panelId} tabIndex={shown === item ? 0 : -1}
            className={styles.navItem} onClick={() => setTab(item)}
            onKeyDown={event => {
              if (!['ArrowDown', 'ArrowUp', 'ArrowRight', 'ArrowLeft', 'Home', 'End'].includes(event.key)) return;
              event.preventDefault();
              const at = tabs.indexOf(shown), forward = event.key === 'ArrowDown' || event.key === 'ArrowRight';
              const next = event.key === 'Home' ? tabs[0]! : event.key === 'End' ? tabs.at(-1)! : tabs[(at + (forward ? 1 : -1) + tabs.length) % tabs.length]!;
              setTab(next);
              requestAnimationFrame(() => document.getElementById(`${panelId}-${next}`)?.focus());
            }}>{tr(TAB_LABEL[item])}</button>)}
        </div>
      </nav>
      <div className={styles.panel}>
        <div className={styles.panelHead}>
          <h2 className={styles.panelTitle}>{tr(TAB_LABEL[shown])}</h2>
          <button type="button" className={styles.close} aria-label={tr('Close settings')} onClick={close}><Icon size={16} stroke={1.9}>{paths.close}</Icon></button>
        </div>
        <div id={panelId} role="tabpanel" aria-labelledby={`${panelId}-${shown}`} className={styles.panelBody} tabIndex={-1}>
          {shown === 'general' && <General settings={settings}/>}
          {shown === 'account' && <Account settings={settings} account={account} read={accountRead}/>}
          {shown === 'wallets' && <Wallets wallet={wallet} wallets={wallets} account={account} read={accountRead} retry={loadAccount} leave={leave}/>}
          {/* The wallet's execution records: the existing list, with the existing page's own data and actions (see history.tsx). A record opens
              on its own page, so the dialog closes behind the link. */}
          {shown === 'history' && <div className="app-shell" style={{ display: 'contents' }} onClick={event => { if (event.target instanceof Element && event.target.closest('a[href*="/dashboard/runs/"]')) leave(); }}>
            {page('workflows', { workflows: nav => <ExecutionHistory nav={nav}/> })}</div>}
          {shown === 'notifications' && <Notifications page={page}/>}
          {shown === 'support' && <Support tour={settings.signedIn ? () => { leave(); requestProductTour(); } : null}/>}
          {/* The existing pages, as they are: their own state, actions and server checks. */}
          {shown === 'privacy' && <ConversationHistory/>}
          {(shown === 'passkeys' || shown === 'privacy') && <div className={`app-shell ${styles.embedded}`}>{page(shown)}</div>}
        </div>
      </div>
    </div>
  </dialog>, host);
}

/** APPV2 (FRONTEND-UX-7): the choice an arrow key moves a radio group to (the next or the previous one, wrapping); null for any other key. */
export function arrowChoice<T>(values: readonly T[], current: T, key: string): T | null {
  const step = key === 'ArrowRight' || key === 'ArrowDown' ? 1 : key === 'ArrowLeft' || key === 'ArrowUp' ? -1 : 0;
  if (!step || !values.length) return null;
  return values[(Math.max(0, values.indexOf(current)) + step + values.length) % values.length]!;
}
/**
 * A radio group as the platform's: one Tab stop (the checked choice), and the arrow keys choose (FRONTEND-UX-7).
 * BUILD-FLOFI-PRODUCT-FIX-005 (P03): a two-choice group (language, theme) is one toggle — clicking either side, the selected one included, switches
 * to the other value, and focus follows the checked choice as with the arrow keys.
 */
export function Segmented<T extends string>({ label, value, options, onChange }: { label: string; value: T; options: readonly { readonly value: T; readonly text: string; readonly lang?: string }[]; onChange(value: T): void }) {
  const values = options.map(option => option.value), stop = values.includes(value) ? value : values[0];
  return <span className={styles.segmented} role="radiogroup" aria-label={label} onKeyDown={event => {
    const next = arrowChoice(values, value, event.key);
    if (next === null) return;
    event.preventDefault();
    onChange(next);
    event.currentTarget.querySelectorAll<HTMLElement>('[role="radio"]')[values.indexOf(next)]?.focus();
  }}>
    {options.map(option => <button key={option.value} type="button" role="radio" aria-checked={value === option.value} tabIndex={option.value === stop ? 0 : -1} lang={option.lang}
      onClick={event => {
        const next = values.length === 2 ? values.find(item => item !== value) ?? option.value : option.value;
        onChange(next);
        if (next !== option.value) event.currentTarget.parentElement?.querySelectorAll<HTMLElement>('[role="radio"]')[values.indexOf(next)]?.focus();
      }}>{option.text}</button>)}
  </span>;
}

function General({ settings }: { settings: HeaderSettingsView }) {
  const { t: tr } = useLocale();
  return <div className={styles.group}>
    <Row label={tr('Language')}><Segmented label={tr('Language')} value={settings.language} onChange={settings.setLanguage}
      options={[{ value: 'PT', text: 'Português', lang: 'pt-BR' }, { value: 'EN', text: 'English', lang: 'en' }]}/></Row>
    <Row label={tr('Theme')}><Segmented label={tr('Theme')} value={settings.theme} onChange={settings.setTheme}
      options={[{ value: 'light', text: tr('Light') }, { value: 'dark', text: tr('Dark') }]}/></Row>
  </div>;
}

function Account({ settings, account, read }: { settings: HeaderSettingsView; account: AccountState | null; read: boolean }) {
  const { t: tr } = useLocale();
  const signedIn = settings.signedIn, view = account?.account ?? null;
  const dangerId = useId();
  const sessionHint = signedIn ? 'End your FloFi session on this device and disconnect your wallet. Your account, wallets and history are kept.'
    : 'Clear this app’s wallet connection. Wallet permissions are managed in your wallet.';
  return <>
    <div className={styles.group}>
      {!read ? <p className={styles.empty} role="status"><Waiting>{tr('Checking your FloFi session…')}</Waiting></p>
        : account && !account.availability.accounts ? <Row label={tr('FloFi account')} hint={tr("Accounts aren't available on this deployment yet.")}>{null}</Row>
        : view ? <>
          <Row label={tr('FloFi account')} hint={tr('Signed in with {0}', tr(IDENTITY_LABEL[view.method]))}><span className={styles.tag} data-tone="success"><i aria-hidden="true"/>{tr('Signed in')}</span></Row>
          {/* The methods that open this account, as the account lists them (their own labels: an address or a masked email). */}
          {view.identities.filter(identity => identity.kind !== 'privy').map(identity => <div key={`${identity.kind}:${identity.label}`} className={styles.row}>
            <span className={styles.rowText}><span className={styles.rowLabel}>{tr(IDENTITY_LABEL[identity.kind])}</span><span className={styles.fullAddress}>{identity.label}</span></span>
          </div>)}
          {/* Sign-in methods is an account page with its own script policy: it stays a page, reached by a full load. */}
          <Row label={tr('Sign-in methods')} hint={tr('Add Google or an email so they open this same account.')}><a className={styles.pill} href="/account/sign-in-methods">{tr('Manage')}</a></Row>
        </>
        : <Row label={tr('FloFi account')} hint={tr('You are not signed in to a FloFi account.')}><a className={styles.primary} href={SIGN_IN} data-own-sign-in="">{tr('Sign in')}</a></Row>}
      <Row label={tr(signedIn ? 'Log out' : 'Disconnect')} hint={tr(sessionHint)}>
        <button type="button" className={styles.pill} disabled={settings.disconnectDisabled} onClick={settings.disconnect}>{tr(signedIn ? 'Log out' : 'Disconnect')}</button></Row>
    </div>
    {/* Deleting the account: its own section, apart from the ordinary settings. BUILD-FLOFI-UX-POLISH-001 (P03): it asks in a dialog of its own;
        the deletion itself is the existing one (`useAccountDeletion`): its server checks and the fresh sign-in it may ask for. */}
    {view && account && <section className={styles.danger} aria-labelledby={dangerId}>
      <div className={styles.dangerText}><h3 id={dangerId} className={styles.dangerTitle}>{tr('Delete account')}</h3>
        <p className={styles.dangerHint}>{tr('Permanent. Your wallets and their funds are not affected.')}</p></div>
      <DeleteAccountConfirm managed={account.account?.wallets.some(wallet => wallet.origin !== 'external') ?? false}/>
    </section>}
  </>;
}

/**
 * BUILD-FLOFI-UX-POLISH-001 (P03): "Delete account" asks in a centred modal dialog over a dim (a native modal dialog above Minha conta: nothing
 * behind it takes a pointer, a key or focus). Focus starts on Cancel; Cancel, Escape and the dim cancel before the request is sent; only the
 * destructive button sends it, once. The deletion, its server checks and the fresh sign-in it may ask for are the existing ones.
 */
function DeleteAccountConfirm({ managed }: { managed: boolean }) {
  const { t: tr, language } = useLocale();
  const { remove, busy, error, clearError } = useAccountDeletion();
  const [open, setOpen] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null), trigger = useRef<HTMLButtonElement>(null), cancel = useRef<HTMLButtonElement>(null), status = useRef<HTMLParagraphElement>(null);
  const titleId = useId(), textId = useId();
  // While the request runs, focus rests on its status (the pressed button is disabled), so it never leaves the dialog.
  useEffect(() => { if (busy) status.current?.focus({ preventScroll: true }); }, [busy]);
  useEffect(() => {
    const element = dialog.current;
    if (!open || !element || element.open) return;
    element.showModal();
    cancel.current?.focus();
  }, [open]);
  const close = () => {
    if (busy) return;
    dialog.current?.close();
    setOpen(false); clearError();
    requestAnimationFrame(() => trigger.current?.focus({ preventScroll: true }));
  };
  return <>
    <div><button ref={trigger} type="button" className={`${styles.dangerFill} ${styles.dangerTrigger}`} onClick={() => setOpen(true)}>{tr('Delete account')}</button></div>
    {open && <dialog ref={dialog} className={styles.confirmDialog} role="alertdialog" aria-labelledby={titleId} aria-describedby={textId} aria-busy={busy || undefined}
      // Its cancel and close are its own (they never reach Minha conta below, whose dialog they would otherwise also close).
      onCancel={event => { event.preventDefault(); event.stopPropagation(); close(); }}
      onClose={event => { event.stopPropagation(); if (!busy) { setOpen(false); clearError(); } }}
      onClick={event => { if (event.target === event.currentTarget) close(); }}
      // Escape cancels this confirmation only: Minha conta, below it, stays open (the key never reaches the platform's dialog stack).
      onKeyDown={event => { if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(); } }}>
      <div className={shell.confirm}>
        <h2 id={titleId}>{tr('Delete your account?')}</h2>
        <p id={textId}>{tr('This permanently deletes your FloFi account data and revokes your developer credentials. Your wallets, funds and Privy account are not deleted.')}
          {' '}{tr('Return funds and revoke automation wallets first. Deleting stops future runs but cannot reverse transactions already sent or remove the signer at Privy.')}
          {/* The existing advice for wallets created or imported in FloFi: export them first to keep using them elsewhere. */}
          {managed && <>{' '}{tr('Wallets created or imported in FloFi are not deleted: they stay with their provider and their funds are unchanged. Export them first if you want to keep using them elsewhere.')}</>}</p>
        <p><a className={styles.confirmLink} href={language === 'PT' ? '/privacy#terceiros-transferencias' : '/privacy#service-providers'} target="_blank" rel="noopener noreferrer">{tr('How deletion and wallet export work')}<span className={styles.srOnly}>{' ('}{tr('opens in a new tab')}{')'}</span></a></p>
        {busy && <p ref={status} className={styles.confirmStatus} role="status" tabIndex={-1}>{tr('Deleting your account…')}</p>}
        {error === 'ACCOUNT_REAUTHENTICATION_REQUIRED' ? <p className={styles.confirmError} role="alert">{tr(accountMessage(error))}{' '}
          <a className={styles.confirmLink} href="/login?returnTo=%2Fapp%2Fcredentials">{tr('Sign in again')}</a></p>
          : error && <p className={styles.confirmError} role="alert">{tr(accountMessage(error))}</p>}
        <div className={shell.confirmActions}>
          <button ref={cancel} type="button" className={shell.confirmCancel} disabled={busy} onClick={close}>{tr('Cancel')}</button>
          <button type="button" className={shell.confirmDelete} disabled={busy} aria-busy={busy || undefined} onClick={() => void remove()}>{tr('Delete account')}</button>
        </div>
      </div>
    </dialog>}
  </>;
}

function Wallets({ wallet, wallets, account, read, retry, leave }: { read: boolean; retry(): void; wallet: TopBarWalletView; wallets: ShellView['wallets']; account: AccountState | null; leave(): void }) {
  const { t: tr } = useLocale();
  const evm = useBuild009Wallet(), solana = useJupiter(), credentials = useCredentials(), privy = useFloFiPrivy();
  const [copied, setCopied] = useState<{ readonly key: string; readonly ok: boolean } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);
  // The same inventory the Credentials page lists: the account's wallets, this device's saved ones and the ones connected now.
  const active: (ConnectedWallet & { canSign?: boolean })[] = [];
  if (evm.account) active.push({ ecosystem: 'evm', address: evm.account, providerKey: evm.provider?.key ?? 'injected', providerName: evm.provider?.name ?? 'Browser wallet', network: evmNetworkRef(evm.chainId) });
  if (solana.session) active.push({ ecosystem: 'solana', address: solana.session.account.address, providerKey: solana.session.wallet.name, providerName: solana.session.wallet.name, network: solana.session.chain, canSign: solanaSessionCanSign(solana.session) });
  const signedIn = Boolean(account?.availability.accounts && account.account);
  const { primary: entries } = accountWalletContext(signedIn ? account!.account : null, { saved: credentials.wallets, active,
    isFloFiProvider: item => isFloFiWalletChoice({ ecosystem: item.ecosystem, key: item.providerKey }) }, reservedWallets(privy?.automation));
  const shown = wallet.active;
  const primary = (ecosystem: string, address: string) => Boolean(shown && shown.ecosystem === ecosystem && canonicalWalletAddress(shown.ecosystem, shown.address) === canonicalWalletAddress(shown.ecosystem, address));
  // Export and import are the existing ones, with their own eligibility: a wallet FloFi's provider keeps for the account can be exported (an
  // external wallet's key never leaves its own app), and a wallet is imported on the existing page built for typing a key.
  const exportable: readonly AccountWallet[] = signedIn ? account!.account!.wallets.filter(item => exportActions(item).length > 0) : [];
  const canImport = Boolean(account?.availability.accounts && account.availability.managedWallets);
  const [choosing, setChoosing] = useState(false), [exporting, setExporting] = useState<AccountWallet | null>(null), [exportNote, setExportNote] = useState<string | null>(null);
  function startExport(item: AccountWallet) {
    setChoosing(false);
    if (isPrivyExportPending()) { setExportNote('An export is already open. Finish it in the export screen first.'); return; }
    setExportNote(null); setExporting(item);
  }
  async function copy(key: string, address: string) {
    if (timer.current) clearTimeout(timer.current);
    try { await navigator.clipboard.writeText(address); setCopied({ key, ok: true }); timer.current = setTimeout(() => setCopied(null), 2000); }
    catch { setCopied({ key, ok: false }); }
  }
  const unavailable = !account || account.accountUnavailable || account.accountChanged;
  const connected = Boolean(wallets.evm || wallets.solana);
  return <>
    <div className={styles.group}>
      {!read ? <p className={styles.empty} role="status"><Waiting>{tr('Checking your FloFi session…')}</Waiting></p>
        : unavailable && <Row label={tr(accountMessage('ACCOUNTS_UNAVAILABLE'))}><button type="button" className={styles.pill} onClick={retry}>{tr('Try again')}</button></Row>}
      {entries.length ? entries.map(entry => <div key={entry.key} className={styles.row}>
        <span className={styles.rowText}>
          <span className={styles.rowLabel}>{entry.ecosystem === 'solana' ? 'Solana' : tr('Ethereum and EVM networks')}
            {primary(entry.ecosystem, entry.address) && <span className={styles.tag}><i aria-hidden="true"/>{tr('Primary')}</span>}</span>
          {/* The address is whole and selectable here, whatever the clipboard allows. */}
          <span className={styles.fullAddress}>{entry.address}</span>
          <span className={styles.rowHint}>{entry.label}</span>
        </span>
        <button type="button" className={styles.pill} onClick={() => void copy(entry.key, entry.address)}>{tr(copied?.key === entry.key && copied.ok ? 'Copied' : 'Copy')}</button>
      </div>) : read && !unavailable && <p className={styles.empty}>{wallet.state === 'restoring' || wallet.state === 'initializing' ? <Waiting>{tr(wallet.state === 'restoring' ? 'Restoring wallet…' : 'Setting up your wallet…')}</Waiting> : tr('No wallet connected.')}</p>}
    </div>
    <span className={styles.srOnly} role="status" aria-live="polite">{copied ? tr(copied.ok ? 'Address copied.' : 'Copy unavailable.') : ''}</span>
    <div className={styles.actions}>
      <button type="button" className={styles.primary} disabled={wallet.connectBusy} onClick={() => { leave(); wallet.connect(); }}>{tr(connected ? 'Connect another wallet' : 'Connect Wallet')}</button>
      {/* The existing page that imports a wallet into the account (its own page and policy, built for typing a key: a full load; it asks
          for sign-in itself). Where the deployment has no account wallets, the action is there and closed, with its reason. */}
      {canImport ? <a className={styles.pill} href="/app/credentials#import-wallet">{tr('Import wallet')}</a>
        : <button type="button" className={styles.pill} disabled title={tr("Wallet import isn't available on this deployment yet.")}>{tr('Import wallet')}</button>}
      {/* The existing export, started here: its own dialog, and the key shown only in the wallet provider's own screen. */}
      <button type="button" className={styles.pill} disabled={!exportable.length} aria-expanded={exportable.length > 1 ? choosing : undefined}
        title={exportable.length ? undefined : tr(signedIn ? 'Only a wallet created or imported in FloFi can be exported here. An external wallet exports its key in its own app.' : 'Sign in to export a wallet created or imported in FloFi.')}
        onClick={() => (exportable.length === 1 ? startExport(exportable[0]!) : setChoosing(value => !value))}>{tr('Export private key')}</button>
    </div>
    {choosing && exportable.length > 1 && <div className={styles.group} role="group" aria-label={tr('Export private key')}>
      {exportable.map(item => <div key={item.id} className={styles.row}>
        <span className={styles.rowText}><span className={styles.rowLabel}>{item.ecosystem === 'solana' ? 'Solana' : tr('Ethereum and EVM networks')}</span><span className={styles.fullAddress}>{item.address}</span></span>
        <button type="button" className={styles.pill} onClick={() => startExport(item)}>{tr('Export')}</button>
      </div>)}
    </div>}
    {exportNote && <p className={styles.note} role="status">{tr(exportNote)}</p>}
    <p className={styles.note}>{tr('The full address, always copyable here. FloFi never holds your keys. The wallet created with your email is yours too, and only you export its key.')}</p>
    {exporting && account && <ExportWalletDialog wallet={exporting} state={account} onClose={() => setExporting(null)}/>}
  </>;
}

/**
 * BUILD-FLOFI-CONVERSATION-HISTORY-001: Privacy & memory → Conversation history — the person's own choice to keep their conversations in their
 * FloFi account (off until they turn it on), the download of what is kept, and its deletion. Separate from the Copilot's memory below: kept
 * conversations are not used for memory, personalization, profiling or training.
 */
export function ConversationHistory() {
  const { t: tr, language } = useLocale();
  const { status, entries } = useConversations();
  const [busy, setBusy] = useState<'toggle' | 'download' | 'delete' | 'keep' | null>(null), [confirming, setConfirming] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const titleId = useId(), keepId = useId();
  // APPV2 (FRONTEND-UX-6c): "Delete all" and its confirmation replace each other; focus moves to the one shown (after a confirmed deletion, to
  // this section: every control in it is closed while the deletion runs).
  const section = useRef<HTMLElement>(null), deleteAll = useRef<HTMLButtonElement>(null), cancelDelete = useRef<HTMLButtonElement>(null);
  const confirm = (next: boolean, focus: { current: HTMLElement | null }) => { setConfirming(next); requestAnimationFrame(() => focus.current?.focus({ preventScroll: true })); };
  // The choice is the account's (remembered across sessions and devices): read it again when this section opens.
  useEffect(() => { void refreshHistory(); }, []);
  const visit = status.available && status.enabled ? visitItems() : [];
  // The server's own count (every kept conversation, readable or not); the list loaded here only while it is unknown.
  const keptCount = status.kept ?? entries.filter(item => item.persisted).length;
  const act = async (kind: NonNullable<typeof busy>, work: () => Promise<boolean | number>, done: string, failed: string) => {
    setBusy(kind); setNote(null);
    const result = await work().catch(() => false);
    setBusy(null); setNote(result === false ? failed : done);
  };
  return <section ref={section} className={styles.historySection} aria-labelledby={titleId} tabIndex={-1}>
    <h3 id={titleId} className={styles.historyTitle}>{tr('Conversation history')}</h3>
    <div className={styles.group}>
      {!status.signedIn ? <Row label={tr('Keep my conversations')} hint={tr('Sign in to your FloFi account to keep your conversations across sessions and devices.')}>
        <a className={styles.pill} href={SIGN_IN} data-own-sign-in="">{tr('Sign in')}</a></Row>
        : !status.available && !status.erasable ? <Row label={tr('Keep my conversations')} hint={tr("Conversation history isn't available on this deployment yet.")}>{null}</Row>
        : <>
          {/* Without the whole feature (e.g. its key withdrawn), history can still be turned off and what is kept deleted: never turned on. */}
          {/* APPV2 (FRONTEND-UX-1): the switch is named by its row's label. */}
          <Row label={tr('Keep my conversations')} labelId={keepId} hint={status.available ? tr('Your conversations, their plans and an open question are kept in your FloFi account, encrypted, until you delete them. Off by default; turning it off keeps what is already there.')
            : tr('New conversations cannot be kept on this deployment right now. You can still turn this off and delete what is kept.')}>
            <button type="button" role="switch" aria-checked={status.enabled} aria-labelledby={keepId} className={styles.switch} disabled={busy !== null || !status.available && !status.enabled}
              onClick={() => void act('toggle', () => chooseHistory(!status.enabled), status.enabled ? 'Conversation history is off. New conversations are not kept.' : 'Conversation history is on.',
                'Your choice could not be saved. Try again.')}><span aria-hidden="true"/></button></Row>
          {visit.length > 0 && <Row label={tr('This visit')} hint={tr(visit.length === 1 ? '1 conversation of this visit is not kept yet.' : '{0} conversations of this visit are not kept yet.', visit.length)}>
            <button type="button" className={styles.pill} disabled={busy !== null} onClick={() => void act('keep', () => keepVisit(visitItems()),
              'Kept in your conversation history.', 'They could not be kept. Try again.')}>{tr('Keep them')}</button></Row>}
          {status.available && <Row label={tr('Download conversations')} hint={tr('A JSON file with every kept conversation, its messages and its plan.')}>
            <button type="button" className={styles.pill} disabled={busy !== null} onClick={() => void act('download', downloadKept, 'Downloaded.', 'The download failed. Try again.')}>
              {tr('Download')}</button></Row>}
          <Row label={tr('Delete all conversations')} hint={tr('Removes every kept conversation. Saved plans, execution records and operations in progress are not affected.')}>
            {confirming ? <span className={styles.confirmPair}>
              <button ref={cancelDelete} type="button" className={styles.pill} onClick={() => confirm(false, deleteAll)}>{tr('Cancel')}</button>
              <button type="button" className={styles.dangerFill} disabled={busy !== null} onClick={() => { confirm(false, section); void act('delete', deleteAllKept,
                'Every kept conversation was deleted.', 'They could not be deleted. Try again.'); }}>{tr('Delete all')}</button></span>
              : <button ref={deleteAll} type="button" className={styles.dangerOutline} disabled={busy !== null || keptCount === 0} onClick={() => confirm(true, cancelDelete)}>{tr('Delete all')}</button>}</Row>
        </>}
    </div>
    {note && <p className={styles.note} role="status">{tr(note)}</p>}
    <p className={styles.note}>{tr('Kept conversations are not used for memory, personalization, profiling or training.')}{' '}
      <a href={language === 'PT' ? '/privacy#historico-conversas' : '/privacy#conversation-history'}>{tr('How FloFi keeps conversations')}</a></p>
  </section>;
}

/**
 * BUILD-FLOFI-PRODUCT-FIX-005 (P04/P06): Telegram is connected and disconnected here directly — the Automations page's own connection (its
 * single-use code, the bot's deep link, Telegram Web and the manual command), never a second one — and the button alone states the link.
 */
function Notifications({ page }: { page: ShellView['page'] }) {
  const { t: tr } = useLocale();
  return <>
    <div className={styles.group}>
      <Row label={tr('In FloFi')} hint={tr('Always on: what an automation prepares waits for you in the app.')}><span className={styles.tag} data-tone="success"><i aria-hidden="true"/>{tr('Active')}</span></Row>
      {page('automations', { notifications: view => <>
        <Row label="Telegram" hint={view.state === 'unavailable' ? tr('Not available on this deployment yet') : view.state === 'wallet' ? tr('No wallet connected.') : undefined}>
          {/* P11: a chat linked to the account is ended here also while the wallet shown is not one of the account's. */}
          {view.state === 'linked' || view.state === 'elsewhere' ? <button type="button" className={styles.pill} disabled={view.busy} onClick={view.disconnect}>{tr('Disconnect Telegram')}</button>
            : view.state === 'unavailable' ? null
            : <button type="button" className={styles.pill} disabled={view.busy || view.state !== 'unlinked'} aria-busy={view.state === 'loading' && !view.detail || undefined} onClick={view.connect}>{tr('Connect Telegram')}</button>}</Row>
        {view.detail && <div className={`app-shell ${styles.embedded}`}>{view.detail}</div>}</> })}
    </div>
  </>;
}

/** `tour` (BUILD-FLOFI-UX-POLISH-001, P02): replays the product tour, for a signed-in account (null: not offered). */
function Support({ tour }: { tour: (() => void) | null }) {
  const { t: tr } = useLocale();
  const out = { target: '_blank', rel: 'noopener noreferrer' } as const;
  return <>
    <div className={styles.group}>
      <Row label={tr('Frequently asked questions')} hint={tr('Answers about wallets, signatures, fees and networks.')}><a className={styles.pill} href="/faq" {...out}>{tr('Open')}</a></Row>
      <Row label={tr('Documentation')} hint={tr('How FloFi builds, simulates and executes.')}><a className={styles.pill} href="/docs" {...out}>{tr('Open')}</a></Row>
      <Row label="Discord" hint={tr('The FloFi community, where the team answers.')}><a className={styles.pill} href={SITE_LINKS.discord} {...out}>{tr('Open')}</a></Row>
      {/* P02: Minha conta closes and the existing tour starts at its first step, over what is on screen; nothing is navigated or reset. */}
      {tour && <Row label={tr('Product tour')} hint={tr('Learn how to use FloFi.')}><button type="button" className={styles.pill} onClick={tour}>{tr('Start tour')}</button></Row>}
    </div>
    <p className={styles.note}>{tr('FloFi never asks for your recovery phrase or private key, on any channel.')}</p>
  </>;
}
