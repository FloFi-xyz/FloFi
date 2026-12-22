// SPDX-License-Identifier: AGPL-3.0-only
'use client';
import { useLocale } from '../i18n/locale';

import { useEffect, useId, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { learningAvailability } from '../app/learning-action';
import { disconnectToLogin } from '../accounts/disconnect';
import { useAccountsOffered, useFloFiPrivy } from '../accounts/privy-context';
import { forgetAccountPresence, useAccountPresence } from '../state/account-presence';
import { useProductBootstrap } from '../state/product-bootstrap';
import { lightTheme, readTheme, selectTheme, subscribeTheme } from '../accounts/account-theme';

/**
 * P0 approved UX (board 03b): Settings holds preferences and the account — Language, Theme, My account, Privacy and memory, Support, and the
 * session action. BUILD-P0-MAINNET-EXECUTION-RELIABILITY (Incident F): since the approved-UX shell (2026-11-12) the session action had been
 * hidden here on every surface with a drawer, so signed-in owners no longer found Log out under the gear. It is back, as the same flow
 * (`src/accounts/disconnect.ts`, also behind the drawer's Log out): signed in, "Log out" ends the FloFi session (server revocation, cookie, Privy,
 * this page's wallet connection) and lands on sign-in; without a FloFi session, "Disconnect" only closes this app's wallet connection — a wallet
 * disconnect is never presented as an account logout. Neither revokes on-chain permissions, sends a transaction or touches a run in progress.
 * `showDisconnect={false}` remains for surfaces that must not offer it.
 */
/**
 * APPV2 (owner authorization of 2026-12-05, presentation only): what this menu already resolved, for the V2 wallet menu and Settings. The
 * preferences, the account presence and the one session action are this component's own, unchanged; a V2 presentation only draws them.
 */
export type HeaderSettingsView = {
  readonly language: 'EN' | 'PT'; setLanguage(language: 'EN' | 'PT'): void; readonly theme: 'light' | 'dark'; setTheme(theme: 'light' | 'dark'): void;
  /** Whether the account row is part of the menu, the presence once known (null: still being read) and whether a FloFi session is signed in. */
  readonly accountRow: boolean; readonly presence: { readonly accounts: boolean; readonly signedIn: boolean } | null; readonly signedIn: boolean;
  /** Whether this deployment keeps learning data (Privacy and memory is listed only then). */ readonly privacy: boolean;
  prefetch(): void; disconnect(): void; readonly disconnectDisabled: boolean;
};
export function HeaderSettings({ onDisconnect, disconnectDisabled, onSupport, showDisconnect = true, render }: { onDisconnect: () => void; disconnectDisabled: boolean; onSupport?: () => void;
  showDisconnect?: boolean;
  /** APPV2: an optional presentation of this menu (see `HeaderSettingsView`). Absent, the menu renders exactly as before. */
  render?: ((view: HeaderSettingsView) => ReactNode) | undefined }) {
  const { t: tr } = useLocale();
  const [open, setOpen] = useState(false);
  // Language remains a presentation preference.
  const { language, setLanguage } = useLocale();
  const theme = useSyncExternalStore(subscribeTheme, readTheme, lightTheme);
  const container = useRef<HTMLDivElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  const menuId = useId();
  // BUILD-CHAT-LEARNING-002: Privacy & memory is listed only where the deployment keeps learning data. BUILD-FLOFI-UX-FIX-003: the product page
  // states the tier with its first HTML (no request, no row appearing after the menu opens); elsewhere it is read once at idle time.
  const bootstrapTier = useProductBootstrap().learningTier;
  const [fetchedTier, setFetchedTier] = useState<'OFF' | 'SESSION' | 'ENABLED' | null>(null);
  useEffect(() => {
    if (bootstrapTier !== undefined) return;
    let live = true;
    void learningAvailability().then(tier => { if (live) setFetchedTier(tier); }, () => undefined);
    return () => { live = false; };
  }, [bootstrapTier]);
  const privacy = (bootstrapTier ?? fetchedTier) === 'ENABLED';
  // BUILD-FLOFI-AUTH-WALLETS-001: the FloFi account entry, only where this deployment offers accounts — never inside the embedded MCP approval
  // (signing in there would navigate away from it). BUILD-FLOFI-UX-FIX-003: its row is part of the menu from the first open (a quiet placeholder
  // until the shared, prefetched presence arrives), so the menu never changes rows or size while it is open.
  const privy = useFloFiPrivy(), pathname = usePathname(), approval = pathname === '/mcp/approve';
  const offered = useAccountsOffered() && !approval;
  // BUILD-FLOFI-WALLET-PARITY-MASTER-001 (P09): from /approve, "Sign in" comes back to the proposal, which this tab keeps (approval-handoff.tsx).
  const signIn = pathname === '/approve' ? '/login?returnTo=%2Fapprove' : '/login';
  // BUILD-FLOFI-LIVE-CANVAS-WALLET-ACTIVITY-001: the product page states the verified presence with its first HTML (`accountPresence`), so
  // My Account is shown at once; elsewhere (or when it was not known) it is read as before, outside the Server Action queue.
  const { presence, prefetch } = useAccountPresence(offered, useProductBootstrap().accountPresence ?? null);
  // A different Privy user observed in this page (another tab signed in or out) never sees the previous presence: it is forgotten and read again.
  const seenUser = useRef<string | null>(null);
  useEffect(() => {
    if (!privy?.ready) return;
    const user = privy.userId ?? 'signed-out';
    if (seenUser.current !== null && seenUser.current !== user) { forgetAccountPresence(); prefetch(); }
    seenUser.current = user;
  }, [privy?.ready, privy?.userId, prefetch]);
  const accountRow = offered && presence?.accounts !== false;
  /**
   * BUILD-FLOFI-WALLET-UX-EXECUTION-FIX-001 (P1-04): one Disconnect replaces "Sign out" + "Disconnect". Signed in, it is the full flow of
   * src/accounts/disconnect.ts (wallet connection closed, FloFi session revoked, Privy logged out, sign-in page) — through the page's own
   * Disconnect when it has one, else directly. Without an account it closes the wallet connection only, as before. Nothing is deleted.
   */
  const signedIn = Boolean(offered && presence?.accounts && presence.signedIn);
  async function disconnect() { if (signedIn && disconnectDisabled) await disconnectToLogin(privy); else onDisconnect(); }
  const languageDescriptionId = useId(), themeDescriptionId = useId(), disconnectDescriptionId = useId();
  useEffect(() => {
    if (!open) return;
    function outside(event: PointerEvent) {
      if (event.target instanceof Node && !container.current?.contains(event.target)) setOpen(false);
    }
    function escape(event: KeyboardEvent) {
      if (event.key !== 'Escape') return;
      event.preventDefault(); event.stopPropagation();
      setOpen(false); toggle.current?.focus();
    }
    document.addEventListener('pointerdown', outside);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('keydown', escape);
    };
  }, [open]);
  // APPV2: the same values the menu below draws, handed to the V2 presentation instead (nothing above changes with it).
  if (render) return render({ language: language === 'PT' ? 'PT' : 'EN', setLanguage, theme, setTheme: selectTheme, accountRow, presence: presence ?? null, signedIn, privacy,
    prefetch, disconnect: () => void disconnect(), disconnectDisabled: disconnectDisabled && !signedIn });
  return <div className="header-settings-control" ref={container}
    onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false); }}>
    <button ref={toggle} type="button" className="header-settings" aria-label={tr("Settings")} title={tr("Settings")}
      aria-expanded={open} aria-controls={open ? menuId : undefined} onPointerEnter={prefetch} onFocus={prefetch} onClick={() => { prefetch(); setOpen(value => !value); }}>
      <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m10 3-.5 3-2 1.2L4.7 6l-2 3.5 2.3 2v1l-2.3 2 2 3.5 2.8-1.2 2 1.2.5 3h4l.5-3 2-1.2 2.8 1.2 2-3.5-2.3-2v-1l2.3-2-2-3.5-2.8 1.2-2-1.2-.5-3Z"/><circle cx="12" cy="12" r="3"/></svg>
    </button>
    {open && <div className="header-settings-menu" id={menuId} role="group" aria-label={tr("Settings options")}>
      <div className="header-settings-row"><span>{tr("Language")}</span>
        <button type="button" className="header-settings-choices" role="switch" aria-label={tr("Language")} aria-checked={language === 'EN'}
          aria-describedby={languageDescriptionId} title={tr(language === 'EN' ? 'Switch to Português' : 'Switch to English')}
          onClick={() => setLanguage(language === 'EN' ? 'PT' : 'EN')}>
          {(['PT', 'EN'] as const).map(value => <span key={value} aria-hidden="true" data-selected={language === value}>{tr(value)}</span>)}
        </button>
        <span id={languageDescriptionId} className="sr-only">{tr("Current language: ")}{tr(language === 'EN' ? 'English' : 'Português')}</span>
      </div>
      <div className="header-settings-row"><span>{tr("Theme")}</span>
        <button type="button" className="header-settings-choices header-settings-theme" role="switch" aria-label={tr("Theme")} aria-checked={theme === 'dark'}
          aria-describedby={themeDescriptionId} title={tr(theme === 'dark' ? 'Switch to Light theme' : 'Switch to Dark theme')}
          onClick={() => selectTheme(theme === 'light' ? 'dark' : 'light')}>
        <span aria-hidden="true" data-selected={theme === 'light'}>
          <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5"/></svg>
        </span>
        <span aria-hidden="true" data-selected={theme === 'dark'}>
          <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M20.5 14.5A9 9 0 0 1 9.5 3.5a9 9 0 1 0 11 11Z"/></svg>
        </span>
        </button>
        <span id={themeDescriptionId} className="sr-only">{tr("Current theme: ")}{tr(theme === 'dark' ? 'Dark' : 'Light')}</span>
      </div>
      <hr className="header-settings-separator"/>
      {accountRow && (presence === null ? <span className="header-settings-action header-settings-pending" role="status">
          <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/></svg><span className="header-settings-skeleton" aria-hidden="true"/><span className="sr-only">{tr("Checking your FloFi session…")}</span>
        </span> : presence.signedIn ? <>
        <Link href="/app/credentials" className="header-settings-action" onClick={() => setOpen(false)}>
          <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/></svg><span>{tr("My account")}</span>
        </Link></> : /* A full page load: sign-in runs under its own nonce policy (src/accounts/account-csp.ts), never this page's. */ <a href={signIn} className="header-settings-action" onClick={() => setOpen(false)}>
          <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/></svg><span>{tr("Sign in")}</span>
        </a>)}
      {privacy && <Link href="/app/privacy" className="header-settings-action" onClick={() => setOpen(false)}>
        <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 3 5 6v5c0 4.5 3 8.3 7 10 4-1.7 7-5.5 7-10V6Z"/><path d="m9 12 2 2 4-4"/></svg><span>{tr("Privacy & memory")}</span>
      </Link>}
      <button type="button" className="header-settings-action" onClick={() => { onSupport?.(); setOpen(false); toggle.current?.focus(); }}>
        <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="4"/><path d="m5.6 5.6 3.6 3.6m5.6 5.6 3.6 3.6M5.6 18.4l3.6-3.6m5.6-5.6 3.6-3.6"/></svg><span>{tr("Support")}</span>
      </button>
      {showDisconnect && <>
      <span id={disconnectDescriptionId} className="sr-only">{tr(signedIn ? 'End your FloFi session on this device and disconnect your wallet. Your account, wallets and history are kept.'
        : 'Clear this app’s wallet connection. Wallet permissions are managed in your wallet.')}</span>
      <button type="button" className="header-settings-action header-disconnect" disabled={disconnectDisabled && !signedIn} aria-describedby={disconnectDescriptionId}
        title={tr(signedIn ? 'End your FloFi session on this device and disconnect your wallet. Your account, wallets and history are kept.'
          : 'Clear this app’s wallet connection. Wallet permissions are managed in your wallet.')}
        onClick={() => { void disconnect(); setOpen(false); toggle.current?.focus(); }}>
        <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M10 4H5a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h5M10 12h11m-4-4 4 4-4 4"/></svg><span>{tr(signedIn ? 'Log out' : 'Disconnect')}</span>
      </button>
      </>}
    </div>}
  </div>;
}
