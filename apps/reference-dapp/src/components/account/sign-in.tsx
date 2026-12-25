// SPDX-License-Identifier: AGPL-3.0-only
'use client';
/**
 * The sign-in screen between the landing page and the app (BUILD-FLOFI-AUTH-WALLETS-001; Privy since BUILD-FLOFI-PRIVY-UX-001).
 * Google, Email and Web3 Wallet (Apple once configured), all completed in Privy. FloFi's server then verifies Privy's access token and
 * reads the person's identities from Privy itself (privy-server.ts); the browser never decides who is signed in. A method this
 * deployment cannot run is shown disabled with the reason, never simulated. Signing in approves nothing and moves no funds.
 *
 * No automatic reconnection: a Privy session left in this browser (for example right after Disconnect) never signs anyone in by itself.
 * Only a sign-in the person completes on this page (or Google's redirect back to it) reaches FloFi's server; anything else is logged out.
 */
import { useEffect, useEffectEvent, useId, useRef, useState, type ReactNode } from 'react';
import { useLocale } from '../../i18n/locale';
import { cancelAccountMove, privyMoveToExisting, privySignIn, type AccountState } from '../../app/account-action';
import { useFloFiPrivy } from '../../accounts/privy-client';
import { clearLinkMarker, keepSignIn, linkReturnAddress, readLinkMarker, takeSignIn, type KeptSignIn } from '../../accounts/oauth-return';
import { rememberSignIn } from '../../wallet/sign-in-wallet';
import { invalidateSavedRecipients } from '../../state/saved-recipients-store';
import { AccountIcon } from './account-icons';
import { accountMessage } from './account-messages';
import { forgetMoveTarget, keepMoveTarget, readMoveTarget } from './move-target';
import { currentSignInPage, signInCallFailure, SIGN_IN_PAGE_OUTDATED } from './sign-in-failure';
import { AccountShell, accountStyles as styles } from './account-shell';

type Method = 'google' | 'apple' | 'email' | 'wallet';
/** Whether this page load is Privy's OAuth redirect back (its completion then signs the person in). */
const oauthReturn = () => typeof window !== 'undefined' && /[?&]privy_oauth_(?:code|state)=/.test(window.location.search);
function withoutOAuthReturn() {
  const url = new URL(window.location.href);
  for (const key of [...url.searchParams.keys()]) if (key.startsWith('privy_oauth_')) url.searchParams.delete(key);
  return url;
}
/** Removes Privy's OAuth return from the address, so a reload never tries to finish that return again. */
function stripOAuthReturn() {
  const url = withoutOAuthReturn();
  window.history.replaceState(window.history.state, '', `${url.pathname}${url.search}${url.hash}`);
}
/**
 * Authentication UX & Login Regression Fix (P0): a return from Google that Privy has not finished within this time is ended (with a reason).
 * Privy's real SDK finishes nothing — no completion, no error — when a session already existed in the browser and has Google; the page then
 * waited on "Signing you in…" forever.
 */
export const OAUTH_RETURN_TIMEOUT_MS = 20_000;
/** How long the page waits for Privy to load before saying the wallet provider could not be reached (the methods stay disabled until it loads). */
export const PRIVY_READY_TIMEOUT_MS = 15_000;
export const SIGN_IN_INTERRUPTED = 'PRIVY_SIGN_IN_INTERRUPTED';
/** How long the page waits for the end of a Privy session left in the browser before saying the provider did not answer. */
export const LOGOUT_TIMEOUT_MS = 10_000;

/** BUILD-FLOFI-IDENTITY-RECOVERY-UX-001: the sign-in methods of another account, named by kind only (never an address). */
export const METHOD_KIND_LABEL: Readonly<Record<string, string>> = { google: 'Google', apple: 'Apple', email: 'Email', eip155: 'Web3 wallet', solana: 'Solana wallet' };
/**
 * APPV2: what an optional presentation of this screen draws. Every value is this screen's own state and every action is the one its own
 * buttons run (the same Privy calls, the same server verification); the presentation decides nothing about who is signed in.
 */
export type SignInView = {
  readonly availability: AccountState['availability']; readonly configured: boolean; readonly prepared: boolean;
  readonly busy: Method | 'finish' | null; readonly error: string | null; readonly notice: string; readonly mode: 'reauth' | 'move' | null;
  readonly existing: readonly string[] | null; readonly returnTo: string;
  readonly emailOpen: boolean; readonly email: string; readonly code: string; readonly sent: string | null;
  unavailable(method: Method): boolean;
  google(): void; apple(): void; wallet(): void; toggleEmail(): void;
  setEmail(value: string): void; setCode(value: string): void; sendCode(event?: { preventDefault(): void }): void; verify(event: { preventDefault(): void }): void; anotherEmail(): void;
  addToExisting(): void; anotherMethod(): void; separateAccount(): void;
  /** While joining accounts: how the account that keeps everything signs in (kinds of method), when FloFi knows; and the way out of joining. */
  readonly accountKinds: readonly string[] | null; leaveMove(): void;
};
export function SignInScreen({ state, initialError, returnTo: openedTo, returningFromOAuth = false, mode: openedMode = null, render }: { state: AccountState; initialError: string | null; returnTo: string;
  /** APPV2: an optional presentation (see SignInView). Absent, the screen renders exactly as before. */
  render?: ((view: SignInView) => ReactNode) | undefined;
  returningFromOAuth?: boolean;
  /** `reauth`: confirm the account already signed in (a step-up). `move`: sign in to the account that keeps everything (a duplicate is closing). */
  mode?: 'reauth' | 'move' | null }) {
  const { t, language } = useLocale();
  const [privateComplete, setPrivateComplete] = useState(false);
  const privy = useFloFiPrivy();
  const [open, setOpen] = useState<Method | null>(null);
  const [busy, setBusy] = useState<Method | 'finish' | null>(privy && returningFromOAuth ? 'finish' : null);
  const [error, setError] = useState<string | null>(initialError);
  const [email, setEmail] = useState(''), [code, setCode] = useState(''), [sent, setSent] = useState<string | null>(null), [notice, setNotice] = useState('');
  const emailId = useId(), codeId = useId(), statusId = useId();
  /** BUILD-FLOFI-IDENTITY-RECOVERY-UX-001: a new account would be created for an email another account already verified (its method kinds). */
  const [existing, setExisting] = useState<readonly string[] | null>(null);
  /** Set when the person started a sign-in on this page; a Privy session without it is never used. */
  const started = useRef(false), finishing = useRef(false), returning = useRef(false);
  /**
   * BUILD-FLOFI-PRODUCT-FIX-010 (P01): Google returns to the bare `/login` (the one address Privy accepts), so this page's address and the server say nothing of the sign-in that left. This
   * tab kept it (`oauth-return.ts`), and it is this page's from here on. `leaving`: this document only passes the return on to another page.
   */
  const kept = useRef<KeptSignIn | null>(null), leaving = useRef(false);
  const mode = kept.current ? kept.current.mode : openedMode, returnTo = kept.current ? kept.current.returnTo : openedTo;
  const [accountKinds, setAccountKinds] = useState<readonly string[] | null>(null);
  const [mounted, setMounted] = useState(false);
  const ready = privy?.ready === true, authenticated = privy?.authenticated === true;
  const prepared = mounted && ready && !authenticated;
  useEffect(() => {
    const leave = (to: string) => { leaving.current = true; setBusy('finish'); window.location.replace(to); };
    if (oauthReturn()) {
      const link = linkReturnAddress(window.location.search, readLinkMarker() !== null);
      if (link) { leave(link); return; }
      const back = takeSignIn(window.sessionStorage, window.location.search);
      // An account is open here and this tab left for no sign-in: an old address, never a new sign-in.
      if (!back && state.account) { leave(openedTo); return; }
      // What this return was for can no longer be told (`LOST`): it ends here, with its reason, and is never completed as an ordinary sign-in.
      if (back === 'LOST') { stripOAuthReturn(); setBusy(null); setError(SIGN_IN_INTERRUPTED); setMounted(true); return; }
      if (back) { kept.current = back; window.history.replaceState(window.history.state, '', `/login${back.search}`); }
      started.current = true; returning.current = true; setBusy('finish');
    }
    else if (returningFromOAuth) setBusy(null);
    if ((kept.current ? kept.current.mode : openedMode) === 'move') setAccountKinds(readMoveTarget(window.sessionStorage));
    setMounted(true);
  }, []);
  const available = state.availability, configured = privy !== null;
  /** Ends a sign-in that cannot finish here (nothing was signed in at FloFi): the return is removed and the Privy session ended. */
  const interrupt = (code: string) => {
    if (finishing.current) return;
    if (returning.current) { stripOAuthReturn(); returning.current = false; }
    started.current = false; setBusy(null); setError(code);
  };
  const interruptReturn = useEffectEvent(interrupt);
  const endStaleSession = useEffectEvent(() => { void privy?.logout().catch(() => undefined); });
  const watchOAuthReturn = useEffectEvent(() => {
    if (!returning.current) return;
    if (authenticated) { interrupt(SIGN_IN_INTERRUPTED); return; }
    const timer = setTimeout(() => {
      if (!returning.current) return;
      // A pending SDK callback belongs to this document. A fresh page prevents it from completing the next attempt.
      returning.current = false;
      started.current = false;
      const url = withoutOAuthReturn();
      url.searchParams.set('error', SIGN_IN_INTERRUPTED);
      window.location.replace(url);
    }, OAUTH_RETURN_TIMEOUT_MS);
    return () => clearTimeout(timer);
  });

  /** Hands the completed Privy sign-in to FloFi's server, which verifies it and opens the FloFi session. */
  async function finish(allowNew = false) {
    if (!privy || finishing.current) return;
    finishing.current = true; setBusy('finish'); setError(null); setExisting(null);
    // The return (if any) is finished here: its timer no longer applies and a reload never retries it.
    if (returning.current) { returning.current = false; stripOAuthReturn(); }
    const token = await privy.getAccessToken();
    const result = token ? await privySignIn(token, returnTo, { allowNew, ...mode ? { mode } : {} })
      .catch((cause: unknown) => ({ ok: false as const, code: signInCallFailure(cause) })) : { ok: false as const, code: 'PRIVY_SESSION_REQUIRED' };
    // BUILD-FLOFI-WALLET-UX-EXECUTION-FIX-001: the verified sign-in re-allows silent restore of the wallet just used (no prompt, no authority).
    const privateAccess = mode === 'reauth' && new URLSearchParams(location.search).get('privateAccess') === '1';
    if (result.ok) {
      if (mode === 'move') forgetMoveTarget(window.sessionStorage);
      rememberSignIn(result.value.method); invalidateSavedRecipients();
      if (privateAccess) {
        // OAuth uses its own redirect context. The original document independently rechecks its account and wallet.
        window.close();
        setPrivateComplete(true);
        return;
      }
      window.location.assign(result.value.next); return;
    }
    // Nothing was created: the person chooses between the account that already has this email and a separate account (the Privy session stays
    // for "Create a separate account"; "Use another method" ends it).
    if (result.code === 'ACCOUNT_EXISTS_FOR_EMAIL' && 'kinds' in result && Array.isArray(result.kinds)) {
      finishing.current = false; setBusy(null); setExisting((result.kinds as unknown[]).filter((kind): kind is string => typeof kind === 'string'));
      return;
    }
    // HOTFIX-FLOFI-PRODUCTION-RECOVERY-001: this page belongs to an earlier deployment, whose sign-in call no longer exists. Retrying here
    // would fail forever; the current deployment's page is loaded instead, saying why (nothing was signed in).
    if (result.code === SIGN_IN_PAGE_OUTDATED) {
      await privy.logout();
      window.location.replace(privateAccess ? '/login?reauth=1&privateAccess=1' : currentSignInPage(returnTo));
      return;
    }
    finishing.current = false; started.current = false; setBusy(null); setError(result.code);
  }
  useEffect(() => {
    if (!privy) return;
    // Only a login this page just completed signs in. A session that already existed (Privy reports `wasAlreadyAuthenticated`) is never
    // turned into a FloFi sign-in, even when the URL looks like an OAuth return: it is ended instead — and on a return from Google, the person is
    // told so (Privy cannot finish that return as a sign-in while another session was open), never left waiting.
    const offLogin = privy.onLogin(event => {
      if (leaving.current) return;
      if (!event.wasAlreadyAuthenticated) {
        // Privy finished the return: it is done (never ended later by the return's timer), and a reload never retries it.
        if (returning.current) { returning.current = false; stripOAuthReturn(); }
        if (started.current) void finish();
        return;
      }
      if (finishing.current) return;
      if (returning.current) { interrupt(SIGN_IN_INTERRUPTED); return; }
      if (privy.authenticated) { started.current = false; setBusy(null); }
    });
    const offError = privy.onLoginError(failure => {
      if (leaving.current) return;
      interrupt(failure);
    });
    return () => { offLogin(); offError(); };
  }); // re-subscribes with the latest `privy` on every render
  const staleSession = mounted && ready && authenticated && busy === null && existing === null;
  useEffect(() => {
    if (!staleSession || started.current || finishing.current) return;
    // Only the provider's signed-out state makes the methods available. Its logout promise can settle before that state changes.
    endStaleSession();
    const timer = setTimeout(() => setError('PRIVY_UNAVAILABLE'), LOGOUT_TIMEOUT_MS);
    return () => clearTimeout(timer);
  }, [staleSession]);
  useEffect(() => {
    if (!configured || ready) return;
    const timer = setTimeout(() => {
      if (returning.current) interruptReturn('PRIVY_UNAVAILABLE');
      else setError(current => current ?? 'PRIVY_UNAVAILABLE');
    }, PRIVY_READY_TIMEOUT_MS);
    return () => clearTimeout(timer);
  }, [configured, ready]);
  useEffect(() => { if (prepared) setError(current => current === 'PRIVY_UNAVAILABLE' ? null : current); }, [prepared]);
  useEffect(() => {
    // Only inspect authentication when the provider becomes ready. A successful return then authenticates the user.
    if (ready) return watchOAuthReturn();
  }, [ready]);

  /**
   * BUILD-FLOFI-IDENTITY-RECOVERY-UX-001: bring this just-verified sign-in to the account that already has the email: FloFi starts the move (the
   * server checks everything), then the person signs in to that account to confirm it and link this method there.
   */
  async function addToExisting() {
    if (!privy || finishing.current) return;
    finishing.current = true; setBusy('finish'); setError(null);
    const token = await privy.getAccessToken();
    const result = token ? await privyMoveToExisting(token).catch((cause: unknown) => ({ ok: false as const, code: signInCallFailure(cause) }))
      : { ok: false as const, code: 'PRIVY_SESSION_REQUIRED' };
    await privy.logout();
    if (result.ok) { keepMoveTarget(window.sessionStorage, existing ?? []); window.location.assign(result.value.next); return; }
    finishing.current = false; started.current = false; setBusy(null); setExisting(null); setError(result.code);
  }
  /** P03: joining accounts is left: this browser's move ends (nothing was changed by it), and an ordinary sign-in, which may open a new account, takes its place. */
  async function leaveMove() {
    if (finishing.current) return;
    finishing.current = true; setBusy('finish'); setError(null);
    await cancelAccountMove().catch(() => undefined);
    forgetMoveTarget(window.sessionStorage);
    if (privy?.authenticated) await privy.logout().catch(() => undefined);
    window.location.replace(`/login?returnTo=${encodeURIComponent(returnTo)}`);
  }
  /** Google and Apple leave this page and come back to its bare address: what it is doing is kept first, and a link left unfinished in this tab no longer waits for a return. */
  const leaveFor = (provider: 'google' | 'apple') => begin(provider, () => { keepSignIn(window.sessionStorage, { search: window.location.search, mode, returnTo }); clearLinkMarker(); return privy!.loginWithOAuth(provider); });
  async function begin(method: Method, run: () => Promise<void> | void) {
    if (!prepared || busy !== null) return;
    setError(null); setNotice(''); started.current = true; setBusy(method);
    try { await run(); } catch (cause) { started.current = false; setBusy(null); setError(cause instanceof Error ? cause.message : 'PRIVY_SIGN_IN_FAILED'); return; }
    // OAuth navigates away; the wallet chooser and the email code answer through `onLogin` / `onLoginError`.
    if (method === 'wallet') setBusy(null);
  }
  async function sendCode(event?: { preventDefault(): void }) {
    event?.preventDefault();
    if (!privy || !prepared || busy !== null) return;
    // The old code is cleared when the new one is requested, never after: a code typed while the request runs is kept.
    setError(null); setNotice(''); setCode(''); setBusy('email');
    try {
      await privy.sendEmailCode(email.trim());
      if (sent) setNotice(t('A new code was sent to {0}.', email.trim()));
      setSent(email.trim());
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'PRIVY_EMAIL_CODE_FAILED'); }
    setBusy(null);
  }
  async function verify(event: { preventDefault(): void }) {
    event.preventDefault();
    if (!privy) return;
    await begin('email', async () => {
      await privy.loginWithEmailCode(code);
      // Privy also reports the completion through `onLogin`; `finish` runs once either way.
      if (started.current) await finish();
    });
  }

  const unavailable = (method: Method) => !configured || !available[method];
  const methodButton = (method: Method, label: string, icon: 'apple' | 'google' | 'email' | 'wallet', onClick: () => void) => {
    const disabled = unavailable(method);
    // The reason a method cannot be used is visible (not only a tooltip); while Privy gets ready, the status says so.
    return <button type="button" className={styles.method} onClick={onClick} disabled={disabled || !prepared || busy !== null}
      aria-expanded={method === 'email' ? open === method : undefined} aria-describedby={!disabled && !prepared ? statusId : undefined}
      title={disabled ? t('Not available on this deployment yet') : undefined}>
      <AccountIcon name={icon}/><span>{t(label)}{disabled ? <small>{t('Not available yet')}</small>
        : busy === method && method !== 'email' ? <small>{t('Opening…')}</small> : null}</span></button>;
  };

  if (privateComplete) return <p role="status">{language === 'PT' ? 'Conta confirmada. Volte à aba original.' : 'Account confirmed. Return to the original tab.'}</p>;
  if (render) return <>{render({ availability: available, configured, prepared, busy, error, notice, mode, existing, returnTo,
    emailOpen: open === 'email', email, code, sent, unavailable,
    google: () => void leaveFor('google'), apple: () => void leaveFor('apple'), accountKinds, leaveMove: () => void leaveMove(),
    wallet: () => void begin('wallet', () => privy!.loginWithWallet()), toggleEmail: () => { setError(null); setOpen(open === 'email' ? null : 'email'); },
    setEmail, setCode: value => setCode(value.replace(/\D/g, '').slice(0, 6)), sendCode: event => void sendCode(event), verify: event => void verify(event),
    anotherEmail: () => { setSent(null); setCode(''); }, addToExisting: () => void addToExisting(),
    anotherMethod: () => { setExisting(null); started.current = false; }, separateAccount: () => { started.current = true; void finish(true); } })}</>;
  return <AccountShell showcase="account">
    <h1 className={styles.title}>{t('Sign in')}<span>{t('your way')}</span></h1>
    <p className={styles.lead}>{t('Sign in to your FloFi account or create one with Google, your email or your wallet.')}</p>
    {!available.accounts && <div className={styles.banner} role="status"><strong>{t("Accounts aren't available on this deployment yet.")}</strong>
      <p>{t('You can still build workflows and use your own wallet in FloFi without an account.')}</p>
      <a className={styles.primary} href="/app">{t('Continue to FloFi')}</a></div>}
    {available.accounts && !available.google && <div className={styles.banner} role="status"><strong>{t("Sign-in isn't configured on this deployment yet.")}</strong>
      <p>{t('You can still build workflows and use your own wallet in FloFi without an account.')}</p></div>}
    {mode === 'reauth' && <div className={styles.banner} role="status" data-sign-in-mode="reauth"><strong>{t('Confirm it’s you')}</strong>
      <p>{t('Sign in again with any method of this account.')}</p></div>}
    {mode === 'move' && <div className={styles.banner} role="status" data-sign-in-mode="move"><strong>{t('Sign in to the account that keeps everything')}</strong>
      <p>{t('Use the sign-in for the account you want to keep.')}</p></div>}
    {existing && <div className={styles.banner} role="alert" data-existing-account="true"><strong>{t('This email already belongs to a FloFi account.')}</strong>
      <p>{t('That account signs in with {0}.', existing.map(kind => t(METHOD_KIND_LABEL[kind] ?? kind)).join(', '))}</p>
      <div className={styles.row}>
        <button type="button" className={styles.primary} onClick={() => void addToExisting()}>{t('Add this sign-in to that account')}</button>
        <button type="button" className={styles.textLink} onClick={() => { setExisting(null); started.current = false; }}>{t('Use another sign-in method')}</button>
        <button type="button" className={styles.textLink} onClick={() => { started.current = true; void finish(true); }}>{t('Create a separate account')}</button>
      </div></div>}
    {busy === 'finish' ? <p className={styles.status} role="status" data-signing-in="true">{t('Signing you in…')}</p> : existing ? null : <>
      <div className={styles.methods} role="group" aria-label={t('Sign-in methods')}>
        {methodButton('google', 'Google', 'google', () => void leaveFor('google'))}
        {available.apple && methodButton('apple', 'Apple', 'apple', () => void leaveFor('apple'))}
        {methodButton('email', 'Email', 'email', () => { setError(null); setOpen(open === 'email' ? null : 'email'); })}
        {methodButton('wallet', 'Web3 Wallet', 'wallet', () => void begin('wallet', () => privy!.loginWithWallet()))}
      </div>
      {open === 'email' && !unavailable('email') && (sent === null ? <form className={styles.form} onSubmit={event => void sendCode(event)} aria-label={t('Email sign-in')}>
        <label htmlFor={emailId}>{t('Email address')}</label>
        <input id={emailId} className={styles.input} type="email" inputMode="email" autoComplete="email" required maxLength={254} value={email} autoFocus
          onChange={event => setEmail(event.currentTarget.value)} placeholder="you@example.com"/>
        <button type="submit" className={styles.primary} disabled={!prepared || busy !== null || !email.includes('@')}>{t(busy === 'email' ? 'Sending code…' : 'Email me a code')}</button>
      </form> : <form className={styles.form} onSubmit={event => void verify(event)} aria-label={t('Enter your code')}>
        <label htmlFor={codeId}>{t('Enter the 6-digit code we sent to {0}', sent ?? '')}</label>
        <input id={codeId} className={`${styles.input} ${styles.code}`} inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6} required autoFocus
          value={code} onChange={event => setCode(event.currentTarget.value.replace(/\D/g, '').slice(0, 6))}/>
        <button type="submit" className={styles.primary} disabled={!prepared || busy !== null || code.length !== 6}>{t(busy === 'email' ? 'Verifying…' : 'Verify and continue')}</button>
        <div className={styles.row}><button type="button" className={styles.textLink} onClick={() => void sendCode()} disabled={!prepared || busy !== null}>{t('Send a new code')}</button>
          <button type="button" className={styles.textLink} disabled={busy !== null} onClick={() => { setSent(null); setCode(''); }}>{t('Use another email')}</button></div>
      </form>)}
    </>}
    <p id={statusId} className={styles.status} role="status">{notice || (configured && !prepared && busy === null ? t('Getting sign-in ready…') : '')}</p>
    {error && <p className={styles.error} role="alert">{t(accountMessage(error))}</p>}
    <div className={styles.notice}><span className={styles.noticeIcon}><AccountIcon name="shield" size={18}/></span><div>
      <strong>{t('Nothing executes without your review')}</strong>
      <p>{t('Your account is how you sign in. Transactions are always simulated, reviewed and signed by your own wallet.')}</p></div></div>
    <div className={styles.footerLinks}><a href="/app">{t('Explore the builder without an account')}</a><a href="/privacy">{t('Privacy')}</a></div>
  </AccountShell>;
}
