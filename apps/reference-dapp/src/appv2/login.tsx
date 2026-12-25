// SPDX-License-Identifier: AGPL-3.0-only
'use client';
import { useId, useState, useSyncExternalStore, type ComponentProps } from 'react';
import { useLocale } from '../i18n/locale';
import { METHOD_KIND_LABEL, SignInScreen, type SignInView } from '../components/account/sign-in';
import { accountMessage } from '../components/account/account-messages';
import { lightTheme, readTheme, selectTheme, subscribeTheme } from '../accounts/account-theme';
import { Icon, paths } from './icons';
import { AppV2Locale } from './locale';
import './tokens.css';
import styles from './login.module.css';

/**
 * APPV2 — sign-in ("/login · Entrar" board).
 *
 * The presentation of `/login` (owner authorization of 2026-12-05): `SignInScreen` keeps every piece of state and every action (the Privy
 * calls, the server's verification, the OAuth return, the duplicate-account choice, the step-up and move modes); this file only draws what
 * it hands over (`SignInView`). The page keeps its own script policy, frame rules and Privy completer, unchanged.
 *
 * Design gaps kept honest (owner decision 4):
 * - The board lists a browser wallet, Phantom, WalletConnect and "other wallets" as four rows. FloFi has one wallet sign-in: it opens the wallet
 *   provider's own chooser, which lists the wallets installed in this browser and Coinbase Wallet. One row is that sign-in (MASTER-003 P09: "other
 *   wallets" opened the same chooser and is gone). There is no row for Phantom (no call opens one named wallet: it is in the chooser when installed) or WalletConnect
 *   (turned off in FloFi's configuration).
 * - "Criar carteira com email ou Google" is one row on the board and two methods in FloFi (plus Apple where configured): the row opens them.
 * - A method this deployment cannot run is shown disabled, saying so; nothing is simulated.
 */
export function SignInV2(props: Omit<ComponentProps<typeof SignInScreen>, 'render'>) {
  // The approved /login translates with V2's catalog (`appv2/locale.tsx`), as it did when V2's labels were in the product catalog.
  return <AppV2Locale><SignInScreen {...props} render={view => <LoginView view={view}/>}/></AppV2Locale>;
}

export function LoginView({ view }: { view: SignInView }) {
  const { t: tr, language, setLanguage } = useLocale();
  const dark = useSyncExternalStore(subscribeTheme, readTheme, lightTheme) === 'dark';
  const [managedChosen, setManagedOpen] = useState<boolean | null>(null), [everyMethod, setEveryMethod] = useState(false);
  const titleId = useId(), managedId = useId(), emailId = useId(), codeId = useId(), statusId = useId();
  const { availability, busy, prepared, existing } = view;
  const idle = prepared && busy === null;
  // BUILD-FLOFI-PRODUCT-FIX-010 (P02): this page also signs in to an account that already exists (a step-up, or the account that keeps everything when two are joined). It then never speaks of
  // creating a wallet, its methods are open at once, and while joining only the ones that account signs in with are offered, when FloFi knows them (every method stays one press away).
  const joining = view.mode === 'move', known = joining && !everyMethod && view.accountKinds?.length ? view.accountKinds : null;
  const managed = (['google', 'apple', 'email'] as const).filter(method => (method !== 'apple' || availability.apple) && !view.unavailable(method) && (!known || known.includes(method)));
  const walletOff = view.unavailable('wallet'), walletShown = !known || known.includes('eip155') || known.includes('solana');
  const managedOpen = managedChosen ?? view.mode !== null, open = managedOpen || view.emailOpen, managedShown = !known || managed.length > 0;
  const status = view.notice || (view.configured && !prepared && busy === null ? tr('Getting sign-in ready…') : '');

  return <div data-appv2="" className={styles.root}>
    <header className={styles.top}>
      <a className={styles.logo} href={view.returnTo} aria-label="FloFi">
        <img className={styles.symbol} src={`/brand/flofi-symbol-${dark ? 'dark' : 'light'}.svg`} alt="" width={370} height={345}/>
        <img className={styles.wordmark} src={`/brand/flofi-wordmark-${dark ? 'dark' : 'light'}.png`} alt="" width={738} height={280}/>
      </a>
      <div className={styles.controls}>
        {/* APPV2 (FRONTEND-UX-14): its name states the language shown ("Language: English"), which its PT · EN marks show only by their emphasis. */}
        <button type="button" className={styles.language} aria-label={`${tr('Language')}: ${language === 'PT' ? 'Português' : 'English'}`} onClick={() => setLanguage(language === 'PT' ? 'EN' : 'PT')}>
          <span data-on={language === 'PT' || undefined} lang="pt-BR">PT</span><span aria-hidden="true"> · </span><span data-on={language !== 'PT' || undefined} lang="en">EN</span>
        </button>
        <button type="button" className={styles.theme} role="switch" aria-checked={dark} aria-label={tr('Dark theme')} onClick={() => selectTheme(dark ? 'light' : 'dark')}>
          <Icon size={16}>{dark ? paths.moon : paths.sun}</Icon></button>
      </div>
    </header>

    <main className={styles.main}>
      <section className={styles.card} aria-labelledby={titleId}>
        <h1 id={titleId} className={styles.title}>{tr('Connect')}</h1>

        {view.mode === 'reauth' && <div className={styles.note} role="status" data-sign-in-mode="reauth"><strong>{tr('Confirm it’s you')}</strong>
          <p>{tr('Sign in again with any method of this account.')}</p></div>}
        {view.mode === 'move' && <div className={styles.note} role="status" data-sign-in-mode="move"><strong>{tr('Sign in to the account that keeps everything')}</strong>
          <p>{view.accountKinds?.length ? tr('That account signs in with {0}.', view.accountKinds.map(kind => tr(METHOD_KIND_LABEL[kind] ?? kind)).join(', ')) : tr('Use the sign-in for the account you want to keep.')}</p>
          <p>{tr('You have 15 minutes to finish. Nothing changes until you confirm it.')}</p>
          <button type="button" className={styles.text} disabled={busy !== null} onClick={view.leaveMove}>{tr('Cancel and sign in normally')}</button></div>}

        {existing && <div className={styles.note} role="alert" data-existing-account="true"><strong>{tr('This email already belongs to a FloFi account.')}</strong>
          <p>{tr('That account signs in with {0}.', existing.map(kind => tr(METHOD_KIND_LABEL[kind] ?? kind)).join(', '))}</p>
          <div className={styles.choices}>
            <button type="button" className={styles.primary} onClick={view.addToExisting}>{tr('Add this sign-in to that account')}</button>
            <button type="button" className={styles.text} onClick={view.anotherMethod}>{tr('Use another sign-in method')}</button>
            <button type="button" className={styles.text} onClick={view.separateAccount}>{tr('Create a separate account')}</button>
          </div></div>}

        {busy === 'finish' ? <p className={styles.status} role="status" data-signing-in="true">{tr('Signing you in…')}</p> : existing ? null : <>
          {managedShown && <><button type="button" className={styles.managed} aria-expanded={open} aria-controls={managedId} disabled={!managed.length || !idle}
            aria-describedby={managed.length && !prepared ? statusId : undefined} onClick={() => { if (view.emailOpen) view.toggleEmail(); setManagedOpen(!open); }}>
            <img src={`/brand/flofi-droplet-wave${dark ? '-dark' : ''}.svg`} alt="" width={40} height={40}/>
            <span className={styles.rowText}><span className={styles.rowTitle}>{tr(view.mode ? 'Sign in with email or Google' : 'Create a wallet with email or Google')}</span>
              <span className={styles.rowHint}>{tr(!managed.length ? 'Not available yet' : joining ? 'The account you want to keep' : view.mode ? 'The account you are using' : 'The wallet is yours. Ready in seconds.')}</span></span>
            <Icon size={16} stroke={2}>{paths.chevron}</Icon>
          </button>
          <div id={managedId} className={styles.methods} hidden={!open}>
            {open && <>
              <div className={styles.methodRow} role="group" aria-label={tr('Sign-in methods')}>
                {managed.includes('google') && <button type="button" className={styles.method} disabled={!idle} onClick={view.google}>{busy === 'google' ? tr('Opening…') : 'Google'}</button>}
                {managed.includes('apple') && <button type="button" className={styles.method} disabled={!idle} onClick={view.apple}>{busy === 'apple' ? tr('Opening…') : 'Apple'}</button>}
                {managed.includes('email') && <button type="button" className={styles.method} aria-expanded={view.emailOpen} disabled={!idle} onClick={view.toggleEmail}><Icon size={16}>{paths.mail}</Icon>{tr('Email')}</button>}
              </div>
              {view.emailOpen && managed.includes('email') && (view.sent === null ? <form className={styles.form} onSubmit={view.sendCode} aria-label={tr('Email sign-in')}>
                <label htmlFor={emailId}>{tr('Email address')}</label>
                <input id={emailId} className={styles.input} type="email" inputMode="email" autoComplete="email" required maxLength={254} value={view.email} autoFocus
                  onChange={event => view.setEmail(event.currentTarget.value)} placeholder="you@example.com"/>
                <button type="submit" className={styles.primary} disabled={!idle || !view.email.includes('@')}>{tr(busy === 'email' ? 'Sending code…' : 'Email me a code')}</button>
              </form> : <form className={styles.form} onSubmit={view.verify} aria-label={tr('Enter your code')}>
                <label htmlFor={codeId}>{tr('Enter the 6-digit code we sent to {0}', view.sent)}</label>
                <input id={codeId} className={`${styles.input} ${styles.code}`} inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6} required autoFocus
                  value={view.code} onChange={event => view.setCode(event.currentTarget.value)}/>
                <button type="submit" className={styles.primary} disabled={!idle || view.code.length !== 6}>{tr(busy === 'email' ? 'Verifying…' : 'Verify and continue')}</button>
                <div className={styles.choices}><button type="button" className={styles.text} onClick={() => view.sendCode()} disabled={!idle}>{tr('Send a new code')}</button>
                  <button type="button" className={styles.text} disabled={busy !== null} onClick={view.anotherEmail}>{tr('Use another email')}</button></div>
              </form>)}
            </>}
          </div></>}

          {managedShown && walletShown && <div className={styles.divider}><span/>{tr('or use your wallet')}<span/></div>}

          {/* The wallet provider's own chooser: the wallets installed here and Coinbase Wallet; the two named are examples. */}
          {walletShown && <button type="button" className={styles.wallet} disabled={walletOff || !idle} aria-describedby={!walletOff && !prepared ? statusId : undefined} onClick={view.wallet}>
            <span className={styles.tile} aria-hidden="true"><Icon>{paths.wallet}</Icon></span>
            <span className={styles.walletName}>{tr('Browser wallet')}</span>
            <span className={styles.walletHint}>{walletOff ? tr('Not available yet') : busy === 'wallet' ? tr('Opening…') : 'MetaMask, Rabby…'}</span>
          </button>}
          {known && <button type="button" className={styles.text} disabled={!idle} onClick={() => setEveryMethod(true)}>{tr('Use another sign-in method')}</button>}
        </>}

        {!availability.accounts && <div className={styles.note} role="status"><strong>{tr("Accounts aren't available on this deployment yet.")}</strong>
          <p>{tr('You can still build workflows and use your own wallet in FloFi without an account.')}</p>
          <a className={styles.primary} href={view.returnTo}>{tr('Continue to FloFi')}</a></div>}
        {availability.accounts && !availability.google && <div className={styles.note} role="status"><strong>{tr("Sign-in isn't configured on this deployment yet.")}</strong>
          <p>{tr('You can still build workflows and use your own wallet in FloFi without an account.')}</p></div>}

        <p id={statusId} className={styles.status} role="status">{status}</p>
        {view.error && <p className={styles.error} role="alert">{tr(accountMessage(view.error))}</p>}

        <p className={styles.foot}>{tr('FloFi never holds your keys. You review and sign every transaction.')}<br/>
          {tr('By connecting, you accept the ')}<a href="/terms">{tr('Terms')}</a>{tr(' and the ')}<a href="/privacy">{tr('Privacy')}</a>.</p>
      </section>
    </main>
  </div>;
}
