// SPDX-License-Identifier: AGPL-3.0-only
'use client';
/**
 * BUILD-FLOFI-UNIVERSAL-ONRAMP-001: Add funds. One dialog: what to buy, then where the purchase is. It is opened from the wallet menu, the Portfolio and the chat's card, and it also finds a purchase that
 * was left under way. The payment, its PIX code and the identity check are on the provider's own page, and nothing of them is drawn here.
 *
 * PIX is offered only after the provider said that it takes PIX for exactly this purchase. The rate and the fees are not known to FloFi, so the dialog says where they are shown and estimates nothing.
 */
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useFloFiPrivy } from '../accounts/privy-context';
import { CopyValue } from '../components/copy-value';
import { signInHref } from '../components/flofi-wallet-continue';
import { formatTokenAmount, shortAddress } from '../domain/wallet-portfolio';
import { useLocale } from '../i18n/locale';
import { createPrivyRamp, type PrivyRamp } from '../ramp/privy-moonpay';
import { PRIVY_MOONPAY } from '../ramp/providers';
import { fiatText } from '../ramp/text';
import type { RampView } from '../ramp/views';
import { canCheckAgain, checkPurchase, closeAddFunds, followDelay, forgetArrived, giveUp, learnPurchase, loadRamps, lookAgain, needsAttention, openAddFunds, paymentPage, paymentWindow, quoteOf, ramps, returnFromFunds, shownMoney, startPurchase, typedMoney, underWay, unresolved, useAddFunds, useRamps, type Asked } from '../state/add-funds';
import { useProductBootstrap } from '../state/product-bootstrap';
import { Icon, paths } from './icons';
import { revalidatePortfolio } from './portfolio-store';
import { Waiting } from './waiting';
import styles from './add-funds.module.css';

/** What is said of a code, in the person's words. */
const SAID: Readonly<Record<string, string>> = {
  RAMP_METHOD_NOT_OFFERED: 'PIX isn’t available for this purchase right now.', RAMP_QUOTE_UNAVAILABLE: 'PIX couldn’t be checked. Try again.', RAMP_ALREADY_OPEN: 'A purchase for this wallet is under way. Wait for it, or choose another wallet or network.',
  RAMP_TOO_MANY_OPEN: 'You have too many purchases under way. Finish or cancel one first.', RAMP_AMOUNT_TOO_HIGH: 'That amount is too high for one purchase.', RAMP_WALLET_NOT_YOURS: 'Link this wallet to your FloFi account first.', RAMP_RATE_LIMITED: 'Too many attempts. Wait a few minutes.',
  RAMP_SIGN_IN_REQUIRED: 'Sign in again to add funds.', ACCOUNT_SESSION_REQUIRED: 'Sign in again to add funds.', ACCOUNT_SESSION_CHANGED: 'Another account is signed in. Reload the page.', RAMP_NETWORK_UNAVAILABLE: 'The network isn’t answering. Nothing was started. Try again.',
  RAMP_NOT_ENABLED: 'Adding funds isn’t available right now.', RAMP_POPUP_BLOCKED: 'Allow pop-ups for FloFi, then try again.' };
const START_FAILED = 'The purchase couldn’t start. You weren’t charged. Try again.', READ_FAILED = 'Your purchases couldn’t be loaded. Try again.', NO_NEWS = 'No news from MoonPay yet.', CHECK_FAILED = 'It couldn’t be checked now. Try again.', CANCEL_FAILED = 'It couldn’t be cancelled now. Try again.', FOLLOW_SIGN_IN = 'Sign in again to follow this payment.';
/** Everything this dialog may say from a table, for the catalog's test. */
export const SPOKEN: readonly string[] = [...Object.values(SAID), START_FAILED, READ_FAILED, NO_NEWS, CHECK_FAILED, CANCEL_FAILED, FOLLOW_SIGN_IN];

/** Signing in again, also where FloFi's own session goes on and only the provider's ended: without `reauth` the sign-in page would send the person straight back. */
const signInAgain = (): string => signInHref(typeof location === 'undefined' ? null : location.pathname, true);
const NEEDS_SIGN_IN: ReadonlySet<string> = new Set(['RAMP_SIGN_IN_REQUIRED', 'ACCOUNT_SESSION_REQUIRED']);
/** How long the provider's part of the page may take to be ready before it counts as not answering. */
const READY_MS = 10_000;
/** Whether this page may offer it: a provider is on, and the person is signed in to a FloFi account. */
export function useFundsOffered(): boolean {
  const { addFunds, accountPresence } = useProductBootstrap();
  return addFunds === 'OFFERED' && accountPresence?.signedIn === true;
}
/** Whether there may be purchases to follow: also where new ones were stopped. */
function useFundsFollowed(): boolean {
  const { addFunds, accountPresence } = useProductBootstrap();
  return addFunds !== undefined && accountPresence?.signedIn === true;
}
export function AddFundsButton({ className }: { readonly className: string | undefined }) {
  const { t: tr } = useLocale();
  return useFundsOffered() ? <button type="button" className={className} onClick={() => openAddFunds()}>{tr('Add funds')}</button> : null;
}
const useLang = () => useLocale().language === 'PT' ? 'PT' as const : 'EN' as const;
const received = (item: RampView, lang: 'EN' | 'PT'): string => `${formatTokenAmount(item.received!, item.route.decimals, lang)} ${item.route.symbol}`;

/** A purchase that is not over, that went wrong, or that has just arrived, on the Portfolio: in a line of its own, and never in a balance. */
export function FundsStatus() {
  const followed = useFundsFollowed(), { t: tr } = useLocale(), lang = useLang(), { conversationScope: scope = null } = useProductBootstrap(), { overview, arrived } = useRamps(scope);
  useEffect(() => { if (followed) void loadRamps(scope); }, [followed, scope]);
  if (!followed) return null;
  const item = overview?.operations.find(underWay) ?? arrived ?? overview?.operations.find(known => needsAttention(known)), short = item ? tr(stateText(item).short) : '';
  return <>{item && <button type="button" className={styles.line} onClick={() => { openAddFunds(undefined, item.id); forgetArrived(scope); }}><span>{item.received ? received(item, lang) : `${fiatText(item.amount, item.fiat, lang)} · ${item.route.symbol}`} · {item.route.networkName}</span><b data-tone={stateText(item).tone}>{short}</b></button>}
    <span className={styles.srOnly} role="status">{short && `${tr('Add funds')}: ${short}`}</span></>;
}

/** Mounted once, in the V2 frame: the dialog, and the following of what is under way, which goes on when the dialog is closed. */
export function AddFunds({ host, evm, solana }: { readonly host: HTMLElement | null; /** The wallets connected here: of several that fit, one of these is the first choice. */ readonly evm: string | null; readonly solana: string | null }) {
  const followed = useFundsFollowed(), { open, opening, prefill, item } = useAddFunds(), { conversationScope: scope = null } = useProductBootstrap(), { overview, arrived } = useRamps(scope), privy = useFloFiPrivy();
  const token = useRef(privy); token.current = privy;
  // Until Privy is ready nobody knows whether the person is signed in to it, and nothing is asked.
  const appId = overview?.appId ?? null, known = privy?.ready === true, ramp = useMemo(() => appId && known ? createPrivyRamp({ appId, token: async () => await token.current?.getAccessToken() ?? null }) : null, [appId, known]);
  const following = followed && Boolean(overview?.operations.some(underWay));
  useEffect(() => {
    if (!following) return;
    let looks = 0, timer: ReturnType<typeof setTimeout> | undefined, active = true;
    const look = async () => {
      clearTimeout(timer);
      if (!document.hidden && navigator.onLine !== false) await lookAgain(ramp, scope).catch(() => undefined);
      if (active) { clearTimeout(timer); timer = setTimeout(() => { void look(); }, followDelay(looks++)); }
    };
    // Back from paying on another page or in the bank's app: look at once.
    const back = () => { if (!document.hidden) { looks = Math.min(looks, 12); void look(); } };
    timer = setTimeout(() => { void look(); }, followDelay(looks++));
    document.addEventListener('visibilitychange', back);
    return () => { active = false; clearTimeout(timer); document.removeEventListener('visibilitychange', back); };
  }, [following, ramp, scope]);
  // However it was learned: funds that arrived make every balance on the page old.
  const arrival = arrived?.id ?? null;
  useEffect(() => { if (arrival) revalidatePortfolio(); }, [arrival]);
  // Paid after it had ended: asked once for each page, when the purchases are first known.
  const asked = useRef<string | null | undefined>(undefined), ready = ramp !== null && overview !== null;
  useEffect(() => {
    if (!ready || asked.current === scope) return;
    asked.current = scope;
    if (overview.operations.some(past => canCheckAgain(past))) void lookAgain(ramp, scope, true).catch(() => undefined);
  }, [ready, scope]);
  return followed && open && host ? createPortal(<Dialog key={opening} prefill={prefill} first={item} ramp={ramp} signedOut={known && !privy?.authenticated} scope={scope} connected={[evm?.toLowerCase() ?? null, solana]}/>, host) : null;
}

type Checked = { readonly of: string; readonly status: 'CHECKING' | 'AVAILABLE' | 'NOT_OFFERED' | 'UNAVAILABLE' };
type DialogProps = { readonly prefill: ReturnType<typeof useAddFunds>['prefill']; readonly first: string | null; readonly ramp: PrivyRamp | null; /** Privy's own session ended, and only it can ask the provider. */ readonly signedOut: boolean; readonly scope: string | null; readonly connected: readonly (string | null)[] };
function Dialog({ prefill, first, ramp, signedOut, scope, connected }: DialogProps) {
  const { t: tr } = useLocale(), lang = useLang(), { overview, failure, pages } = useRamps(scope);
  const dialog = useRef<HTMLDialogElement>(null), heading = useRef<HTMLHeadingElement>(null), ids = { title: useId(), amount: useId(), route: useId(), wallet: useId(), note: useId(), said: useId() };
  const [read, setRead] = useState(false), [picked, setPicked] = useState<string | null | undefined>(first ?? undefined);
  const [typed, setTyped] = useState(prefill.amount === null ? '' : shownMoney(prefill.amount, lang)), [left, setLeft] = useState(false), [routeId, setRouteId] = useState(prefill.routeId), [walletAt, setWalletAt] = useState<string | null>(null);
  const [checked, setChecked] = useState<Checked | null>(null), [again, setAgain] = useState(0), [working, setWorking] = useState<string | null>(null), [problem, setProblem] = useState<string | null>(null), [noted, setNoted] = useState<{ readonly of: string; readonly text: string } | null>(null);
  /** What is being done, and what is said of it, belong to the view they were asked in: the form or one purchase. */
  const begin = (of: string) => { setWorking(of); setNoted(null); }, end = (of: string) => setWorking(now => now === of ? null : now);
  const press = useRef<string | null>(null), mounted = useRef(true), pressedAt = useRef<EventTarget | null>(null);
  useEffect(() => { mounted.current = true; const element = dialog.current; if (element && !element.open) { element.showModal(); heading.current?.focus(); } return () => { mounted.current = false; }; }, []);
  const load = useCallback(() => { setRead(false); void loadRamps(scope).then(() => { if (mounted.current) setRead(true); }); }, [scope]);
  useEffect(load, [load]);

  const provider = overview?.providers.find(item => item.id === PRIVY_MOONPAY) ?? null, route = provider?.routes.find(item => item.id === routeId) ?? provider?.routes.find(item => overview!.wallets.some(wallet => wallet.ecosystem === item.ecosystem)) ?? provider?.routes[0] ?? null;
  const wallets = overview && route ? overview.wallets.filter(wallet => wallet.ecosystem === route.ecosystem) : [], has = (address: string | null) => address !== null && wallets.some(wallet => wallet.address === address);
  // The one in use here, or the only one there is. Of several with none in use the person says which: it is where the money goes.
  const wallet = has(walletAt) ? walletAt : connected.find(has) ?? (wallets.length === 1 ? wallets[0]!.address : null);
  const amount = typedMoney(typed, lang), asked: Asked | null = read && provider && route && wallet && amount ? { provider, routeId: route.id, amount, wallet } : null, askedKey = asked ? JSON.stringify([asked.provider.id, asked.routeId, asked.amount, asked.wallet]) : null;
  // Opened with something said in the chat: that is a new purchase. Otherwise one that is under way comes first.
  const chosen = picked !== undefined ? picked : prefill.amount === null && prefill.routeId === null ? overview?.operations.find(underWay)?.id ?? null : null, shown = chosen ? overview?.operations.find(item => item.id === chosen) ?? null : null;
  // Once it is on screen it stays there, also when it is over.
  useEffect(() => { if (picked === undefined && chosen) setPicked(chosen); }, [picked, chosen]);
  // What the person pressed is gone with the view it was in: focus goes to the title of the next one.
  const view = shown?.id ?? 'form', busy = working === view, note = noted?.of === view ? noted.text : null, drawn = useRef(view);
  useEffect(() => { if (drawn.current !== view) { drawn.current = view; heading.current?.focus(); } }, [view]);
  // So is a button that gave way to another one in the same view ("Try again").
  useEffect(() => { if (dialog.current?.open && document.activeElement === document.body) heading.current?.focus({ preventScroll: true }); });

  // One question for one purchase, after the typing stops. A later one takes the place of the one before.
  useEffect(() => {
    press.current = null;
    if (!askedKey || !asked || shown || signedOut) { setChecked(null); return; }
    if (!ramp) { setChecked({ of: askedKey, status: 'CHECKING' }); const late = setTimeout(() => setChecked({ of: askedKey, status: 'UNAVAILABLE' }), READY_MS); return () => clearTimeout(late); }
    const abort = new AbortController(), timer = setTimeout(() => { void quoteOf(ramp, asked, abort.signal).then(({ status }) => { if (!abort.signal.aborted) setChecked({ of: askedKey, status }); }, (cause: Error) => { if (!abort.signal.aborted) { setChecked({ of: askedKey, status: 'UNAVAILABLE' }); setProblem(cause.message); } }); }, 600);
    setChecked({ of: askedKey, status: 'CHECKING' }); setProblem(null);
    return () => { clearTimeout(timer); abort.abort(); };
  }, [askedKey, ramp, again, signedOut, shown === null]);
  const verdict = checked && checked.of === askedKey ? checked.status : null;

  const close = () => { closeAddFunds(); returnFromFunds(); };
  async function buy() {
    if (!asked || !ramp || busy || verdict !== 'AVAILABLE') return;
    // In the press itself, or the browser refuses the window.
    const page = paymentWindow();
    if (!page) { setProblem('RAMP_POPUP_BLOCKED'); return; }
    begin('form'); setProblem(null); press.current ??= crypto.randomUUID();
    try {
      const { view: bought, url } = await startPurchase(ramp, asked, press.current, page, scope, `${window.location.origin}/app/dashboard`);
      learnPurchase(scope, bought, url);
      if (mounted.current) pick(bought.id);
    } catch (cause) {
      if (!mounted.current) return;
      const code = (cause as Error).message; setProblem(code);
      if (code === 'RAMP_ALREADY_OPEN') load();
    } finally { press.current = null; if (mounted.current) end('form'); }
  }
  const pick = (id: string | null) => { setPicked(id); setProblem(null); setNoted(null); };
  /** What a button of a purchase did, or that it did nothing: never silence. */
  async function act(item: RampView, work: () => Promise<void>, failed: string, unchanged: string | null) {
    const say = (text: string | null) => { if (mounted.current) setNoted(text === null ? null : { of: item.id, text }); };
    begin(item.id);
    try { await work(); const now = ramps(scope).overview?.operations.find(known => known.id === item.id); say(unchanged && now?.state === item.state && now.code === item.code ? unchanged : null); }
    catch { say(failed); } finally { if (mounted.current) end(item.id); }
  }
  const rest = (overview?.operations ?? []).filter(item => item.id !== shown?.id && item.state !== 'CREATED'), others = rest.filter(item => underWay(item) || unresolved(item)), over = rest.filter(item => !others.includes(item));
  const wrong = left && typed.trim() !== '' && amount === null, said = problem ? SAID[problem] ?? START_FAILED : wrong ? 'Enter an amount in reais, such as {0}.' : verdict === 'NOT_OFFERED' ? SAID.RAMP_METHOD_NOT_OFFERED! : verdict === 'UNAVAILABLE' ? SAID.RAMP_QUOTE_UNAVAILABLE! : signedOut ? SAID.RAMP_SIGN_IN_REQUIRED! : null;
  const loading = !read && !shown, missing = !shown && !loading && provider !== null && wallets.length === 0;
  const spoken = said && tr(said, lang === 'PT' ? '1.000,50' : '1,000.50'), followed = shown && stateOf(shown, paymentPage(shown.id, pages) !== null);

  return <dialog ref={dialog} className={styles.dialog} aria-labelledby={ids.title} data-appv2-layer="" onClose={event => { if (event.target === event.currentTarget) close(); }} onCancel={event => { if (event.target !== event.currentTarget) return; event.preventDefault(); close(); }}
    onPointerDown={event => { pressedAt.current = event.target; }} onClick={event => { if (event.target === event.currentTarget && pressedAt.current === event.currentTarget) close(); }}>
    <div className={styles.sheet}>
      <div className={styles.head}><h2 ref={heading} id={ids.title} tabIndex={-1}>{tr('Add funds')}</h2><button type="button" className={styles.close} aria-label={tr('Close')} onClick={close}><Icon size={16} stroke={1.9}>{paths.close}</Icon></button></div>
      {/* One region for all that changes by itself, there from the start, so a screen reader hears it. */}
      <p className={styles.srOnly} role="status">{shown && followed ? `${tr(followed.text, shown.received ? received(shown, lang) : '', shown.route.networkName)} ${note ? tr(note) : ''}` : loading ? tr('Loading…') : failure && !overview ? tr(SAID[failure] ?? READ_FAILED) : !provider ? tr(SAID.RAMP_NOT_ENABLED!) : missing ? tr('No {0} wallet is linked to your account.', route?.networkName ?? '') : spoken}</p>
      {loading ? <p><Waiting>{tr('Loading…')}</Waiting></p>
        : !overview ? <><p className={styles.problem}>{tr(failure ? SAID[failure] ?? READ_FAILED : READ_FAILED)}</p>{failure && NEEDS_SIGN_IN.has(failure) ? <a className={styles.primary} href={signInAgain()}>{tr('Sign in again')}</a> : <button type="button" className={styles.secondary} onClick={load}>{tr('Try again')}</button>}</>
        : shown ? <Purchase item={shown} page={paymentPage(shown.id, pages)} busy={busy} note={note} signedOut={signedOut} onCancel={() => void act(shown, () => giveUp(ramp, shown, scope), CANCEL_FAILED, null)} onCheck={() => void act(shown, () => checkPurchase(ramp, shown, scope), CHECK_FAILED, NO_NEWS)} onNew={provider ? () => pick(null) : null}/>
        : !provider ? <p>{tr(SAID.RAMP_NOT_ENABLED!)}</p>
        : <form className={styles.form} onSubmit={event => { event.preventDefault(); setLeft(true); void buy(); }}>
          {provider.test && <p className={styles.test}>{tr('Test mode: no money or USDC moves.')}</p>}
          <label className={styles.field} htmlFor={ids.amount}><span>{tr('Amount in reais')}</span><span className={styles.money}><i aria-hidden="true">R$</i>
            <input id={ids.amount} inputMode="decimal" autoComplete="off" placeholder="0,00" value={typed} disabled={busy} aria-invalid={wrong || undefined} aria-describedby={`${ids.said} ${ids.note}`} onBlur={() => setLeft(true)} onChange={event => { setTyped(event.target.value); setLeft(false); setProblem(null); setPicked(now => now ?? null); }}/><b>PIX</b></span></label>
          <label className={styles.field} htmlFor={ids.route}><span>{tr('You receive')}</span>
            <select id={ids.route} value={route?.id} disabled={busy} onChange={event => { setRouteId(event.target.value); setProblem(null); }}>{provider.routes.map(item => <option key={item.id} value={item.id}>{item.symbol} · {item.networkName}</option>)}</select></label>
          {wallets.length === 0 ? <><p className={styles.problem}>{tr('No {0} wallet is linked to your account.', route?.networkName ?? '')}</p><a className={styles.secondary} href="/app/credentials">{tr('Add wallet')}</a></>
            : wallets.length > 1 ? <label className={styles.field} htmlFor={ids.wallet}><span>{tr('Wallet')}</span><select id={ids.wallet} value={wallet ?? ''} disabled={busy} onChange={event => { setWalletAt(event.target.value); setProblem(null); }}>{!wallet && <option value="" disabled>{tr('Choose a wallet')}</option>}{wallets.map(item => <option key={item.address} value={item.address}>{shortAddress(item.address)}{item.label ? ` · ${item.label}` : ''}</option>)}</select></label>
            : <p className={styles.fact}><span>{tr('Wallet')}</span><code title={wallet!}>{shortAddress(wallet!)}</code></p>}
          <p id={ids.note} className={styles.note}>{tr('MoonPay takes the payment and may ask for ID. It shows the rate, fees and final amount before you pay.')}</p>
          <p id={ids.said} className={styles.problem} hidden={!spoken}>{spoken}</p>
          {signedOut || problem !== null && NEEDS_SIGN_IN.has(problem) ? <a className={styles.primary} href={signInAgain()}>{tr('Sign in again')}</a>
            : verdict === 'UNAVAILABLE' ? <button type="button" className={styles.primary} onClick={() => setAgain(count => count + 1)}>{tr('Check again')}</button>
            : <button type="submit" className={styles.primary} disabled={busy || verdict !== 'AVAILABLE'} aria-busy={busy || verdict === 'CHECKING' || undefined}>{busy ? tr('Opening MoonPay…') : verdict === 'CHECKING' ? tr('Checking PIX…') : amount ? tr('Pay {0} with PIX', fiatText(amount, 'BRL', lang)) : tr('Pay with PIX')}</button>}
        </form>}
      {others.length > 0 && overview && <Purchases items={others} onPick={pick}/>}
      {over.length > 0 && read && <details className={styles.past}><summary>{tr('Past purchases')}</summary><Purchases items={over} onPick={pick}/></details>}
    </div>
  </dialog>;
}

function Purchases({ items, onPick }: { readonly items: readonly RampView[]; readonly onPick: (id: string) => void }) {
  const { t: tr } = useLocale(), lang = useLang();
  return <ul className={styles.others} aria-label={tr('Purchases')}>{items.map(item => <li key={item.id}><button type="button" onClick={() => onPick(item.id)}>{fiatText(item.amount, item.fiat, lang)} · {item.route.symbol} · {item.route.networkName}<span>{tr(stateText(item).short)}</span></button></li>)}</ul>;
}
type StateText = { readonly short: string; readonly text: string; readonly tone: 'wait' | 'done' | 'over' | 'attention' };
/** Where a purchase is. "Confirmed" is the payment and "arrived" is the network: the two are never one. What can still be asked about says so, and nothing else does. */
export function stateText(item: RampView, now?: number): StateText {
  const check = canCheckAgain(item, now);
  switch (item.state) {
    case 'CREATED': case 'AWAITING_PAYMENT': return { short: 'Waiting for payment', text: 'Pay on the MoonPay page. Already paid? Don’t cancel.', tone: 'wait' };
    case 'PROCESSING': return { short: 'Payment in progress', text: 'MoonPay is processing your payment.', tone: 'wait' };
    case 'PAID': return item.test ? { short: 'Test confirmed', text: 'Test payment confirmed. No USDC is sent.', tone: 'done' }
      : item.code === 'RAMP_DELIVERY_AMBIGUOUS' ? { short: 'Check your Portfolio', text: 'Payment confirmed. More than one deposit arrived, so check the amount in your Portfolio.', tone: 'attention' }
      : item.code ? { short: 'Not arrived yet', text: 'Payment confirmed, but the funds weren’t found on the network. Contact MoonPay with your receipt.', tone: 'attention' }
      : { short: 'On its way', text: 'Payment confirmed. Waiting for the funds to arrive.', tone: 'wait' };
    case 'DELIVERED': return { short: 'Funds arrived', text: '{0} arrived on {1}.', tone: 'done' };
    case 'EXPIRED': return item.code === 'RAMP_NOT_CONFIRMED' ? { short: 'Not confirmed', text: 'MoonPay didn’t confirm this payment. Contact them with your receipt.', tone: 'attention' } : { short: 'Purchase expired', text: check ? 'No payment was seen. Already paid? Check it.' : 'No payment was seen.', tone: 'over' };
    case 'CANCELLED': return { short: 'Purchase cancelled', text: check ? 'Purchase cancelled. Already paid? Check it.' : 'This purchase was cancelled.', tone: 'over' };
    case 'FAILED': return { short: 'Purchase not completed', text: 'MoonPay couldn’t complete this payment.', tone: 'attention' };
    case 'REFUNDED': return { short: 'Purchase refunded', text: 'MoonPay refunded this payment.', tone: 'over' };
  }
}
const paying = (item: RampView): boolean => item.state === 'CREATED' || item.state === 'AWAITING_PAYMENT';
/** The same, beside what the page can offer: without the payment page there is only starting again. */
export const stateOf = (item: RampView, page: boolean): StateText => paying(item) && !page ? { ...stateText(item), text: 'Finish on the MoonPay page. Closed it without paying? Cancel and start again.' } : stateText(item);
type PurchaseProps = { readonly item: RampView; readonly page: string | null; readonly busy: boolean; /** What the last press did, when it changed nothing. */ readonly note: string | null; readonly signedOut: boolean; readonly onCancel: () => void; readonly onCheck: () => void; readonly onNew: (() => void) | null };
function Purchase({ item, page, busy, note, signedOut, onCancel, onCheck, onNew }: PurchaseProps) {
  const { t: tr } = useLocale(), lang = useLang(), { text, tone } = stateOf(item, page !== null), got = item.received ? received(item, lang) : '', check = canCheckAgain(item);
  const open = paying(item), stuck = item.state === 'FAILED' || unresolved(item) || item.code === 'RAMP_NOT_CONFIRMED', blind = signedOut && (open || item.state === 'PROCESSING' || check);
  return <div className={styles.form}>
    <p className={styles.state} data-tone={tone}>{tr(text, got, item.route.networkName)}</p>
    <dl className={styles.facts}><div><dt>{tr('Payment')}</dt><dd>{fiatText(item.amount, item.fiat, lang)} · PIX</dd></div><div><dt>{tr('You receive')}</dt><dd>{got || item.route.symbol} · {item.route.networkName}</dd></div>
      <div><dt>{tr('Wallet')}</dt><dd><code title={item.wallet}>{shortAddress(item.wallet)}</code></dd></div>{stuck && item.reference && <div><dt>{tr('Reference')}</dt><dd><CopyValue value={item.reference} shown={item.reference} label="Reference"/></dd></div>}</dl>
    {(note || blind) && <p className={styles.note}>{tr(note ?? FOLLOW_SIGN_IN)}</p>}
    <div className={styles.actions}>
      {blind && <a className={styles.primary} href={signInAgain()}>{tr('Sign in again')}</a>}
      {open && page && <a className={blind ? styles.secondary : styles.primary} href={page} target="_blank" rel="noopener noreferrer">{tr('Open MoonPay')}</a>}
      {open && <button type="button" className={styles.secondary} disabled={busy} aria-busy={busy || undefined} onClick={onCancel}>{tr('Cancel purchase')}</button>}
      {check && !blind && <button type="button" className={styles.secondary} disabled={busy} aria-busy={busy || undefined} onClick={onCheck}>{tr('Check payment')}</button>}
      {!open && onNew && <button type="button" className={styles.secondary} onClick={onNew}>{tr('Add more funds')}</button>}
    </div>
  </div>;
}
