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
import { formatTokenAmount, shortAddress } from '../domain/wallet-portfolio';
import { useLocale } from '../i18n/locale';
import { createPrivyRamp, type PrivyRamp } from '../ramp/privy-moonpay';
import { PRIVY_MOONPAY } from '../ramp/providers';
import { fiatText } from '../ramp/text';
import type { RampView } from '../ramp/views';
import { canCheckAgain, closeAddFunds, followDelay, forgetArrived, giveUp, learnPurchase, loadRamps, lookAgain, openAddFunds, paymentPage, paymentWindow, quoteOf, shownMoney, startPurchase, typedMoney, underWay, unresolved, useAddFunds, useRamps, type Asked } from '../state/add-funds';
import { useProductBootstrap } from '../state/product-bootstrap';
import { Icon, paths } from './icons';
import { revalidatePortfolio } from './portfolio-store';
import { Waiting } from './waiting';
import styles from './add-funds.module.css';

/** What is said of a code, in the person's words. Any other one is the general sentence. */
const SAID: Readonly<Record<string, string>> = {
  RAMP_METHOD_NOT_OFFERED: 'PIX isn’t available for this purchase right now.', RAMP_QUOTE_UNAVAILABLE: 'PIX couldn’t be checked. Try again.', RAMP_ALREADY_OPEN: 'You already have a purchase under way for this wallet. Finish or cancel it first.',
  RAMP_TOO_MANY_OPEN: 'You have too many purchases under way. Finish or cancel one first.', RAMP_AMOUNT_TOO_HIGH: 'That amount is too high for one purchase.', RAMP_WALLET_NOT_YOURS: 'Link this wallet to your FloFi account first.', RAMP_RATE_LIMITED: 'Too many attempts. Wait a few minutes.',
  RAMP_SIGN_IN_REQUIRED: 'Sign in again to add funds.', ACCOUNT_SESSION_REQUIRED: 'Sign in again to add funds.', ACCOUNT_SESSION_CHANGED: 'Another account is signed in. Reload the page.', RAMP_NETWORK_UNAVAILABLE: 'The network isn’t answering. Nothing was started. Try again.',
  RAMP_NOT_ENABLED: 'Adding funds isn’t available right now.', RAMP_POPUP_BLOCKED: 'Allow pop-ups for FloFi, then try again.' };
const sayCode = (code: string) => SAID[code] ?? 'The purchase couldn’t start. You weren’t charged. Try again.';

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

/** A purchase that is not over, or what has just arrived, on the Portfolio: in a line of its own, and never in a balance. */
export function FundsStatus() {
  const followed = useFundsFollowed(), { t: tr, language } = useLocale(), lang = language === 'PT' ? 'PT' as const : 'EN' as const, { conversationScope: scope = null } = useProductBootstrap(), { overview, arrived } = useRamps(scope);
  useEffect(() => { if (followed) void loadRamps(scope); }, [followed, scope]);
  const item = overview?.operations.find(underWay) ?? arrived ?? overview?.operations.find(unresolved);
  if (!followed || !item) return null;
  return <button type="button" className={styles.line} onClick={() => { openAddFunds(undefined, item.id); forgetArrived(scope); }}><span>{item.received ? `${received(item, lang)} ${item.route.symbol}` : `${fiatText(item.amount, item.fiat, lang)} · ${item.route.symbol}`} · {item.route.networkName}</span><b data-tone={stateText(item).tone} role="status">{tr(stateText(item).short)}</b></button>;
}
const received = (item: RampView, lang: 'EN' | 'PT'): string => formatTokenAmount(item.received!, item.route.decimals, lang);

/** Mounted once, in the V2 frame: the dialog, and the following of what is under way, which goes on when the dialog is closed. */
export function AddFunds({ host, evm, solana }: { readonly host: HTMLElement | null; /** The wallets connected here: of several that fit, one of these is the first choice. */ readonly evm: string | null; readonly solana: string | null }) {
  const followed = useFundsFollowed(), { open, opening, prefill, item } = useAddFunds(), { conversationScope: scope = null } = useProductBootstrap(), { overview } = useRamps(scope), privy = useFloFiPrivy();
  const token = useRef(privy); token.current = privy;
  const appId = overview?.appId ?? null, ramp = useMemo(() => appId ? createPrivyRamp({ appId, token: async () => await token.current?.getAccessToken() ?? null }) : null, [appId]);
  const following = followed && Boolean(overview?.operations.some(underWay));
  useEffect(() => {
    if (!following) return;
    let looks = 0, timer: ReturnType<typeof setTimeout> | undefined, active = true;
    const look = async () => {
      clearTimeout(timer);
      if (!document.hidden && navigator.onLine !== false) await lookAgain(ramp, scope).then(arrived => { if (arrived) revalidatePortfolio(); }, () => undefined);
      if (active) timer = setTimeout(() => { void look(); }, followDelay(looks++));
    };
    // Back from paying on another page or in the bank's app: look at once.
    const back = () => { if (!document.hidden) { looks = Math.min(looks, 12); void look(); } };
    timer = setTimeout(() => { void look(); }, followDelay(looks++));
    document.addEventListener('visibilitychange', back);
    return () => { active = false; clearTimeout(timer); document.removeEventListener('visibilitychange', back); };
  }, [following, ramp, scope]);
  // Paid after it had ended: asked once for each page, when the purchases are first known.
  const asked = useRef<string | null | undefined>(undefined), ready = ramp !== null && overview !== null;
  useEffect(() => {
    if (!ready || asked.current === scope) return;
    asked.current = scope;
    if (overview.operations.some(known => canCheckAgain(known))) void lookAgain(ramp, scope, true).then(arrived => { if (arrived) revalidatePortfolio(); }, () => undefined);
  }, [ready, scope]);
  return followed && open && host ? createPortal(<Dialog key={opening} prefill={prefill} first={item} ramp={ramp} scope={scope} connected={[evm?.toLowerCase() ?? null, solana]}/>, host) : null;
}

type Checked = { readonly of: string; readonly status: 'CHECKING' | 'AVAILABLE' | 'NOT_OFFERED' | 'UNAVAILABLE' };
function Dialog({ prefill, first, ramp, scope, connected }: { readonly prefill: ReturnType<typeof useAddFunds>['prefill']; readonly first: string | null; readonly ramp: PrivyRamp | null; readonly scope: string | null; readonly connected: readonly (string | null)[] }) {
  const { t: tr, language } = useLocale(), lang = language === 'PT' ? 'PT' as const : 'EN' as const, { overview, failure, pages } = useRamps(scope);
  const dialog = useRef<HTMLDialogElement>(null), heading = useRef<HTMLHeadingElement>(null), ids = { title: useId(), amount: useId(), route: useId(), wallet: useId(), note: useId() };
  const [read, setRead] = useState(false), [picked, setPicked] = useState<string | null | undefined>(first ?? undefined);
  const [typed, setTyped] = useState(prefill.amount === null ? '' : shownMoney(prefill.amount, lang)), [routeId, setRouteId] = useState(prefill.routeId), [walletAt, setWalletAt] = useState<string | null>(null);
  const [checked, setChecked] = useState<Checked | null>(null), [again, setAgain] = useState(0), [busy, setBusy] = useState(false), [problem, setProblem] = useState<string | null>(null);
  const press = useRef<string | null>(null), mounted = useRef(true);
  useEffect(() => { mounted.current = true; const element = dialog.current; if (element && !element.open) { element.showModal(); heading.current?.focus(); } return () => { mounted.current = false; }; }, []);
  const load = useCallback(() => { void loadRamps(scope).then(() => { if (mounted.current) setRead(true); }); }, [scope]);
  useEffect(load, [load]);

  const provider = overview?.providers.find(item => item.id === PRIVY_MOONPAY) ?? null, route = provider?.routes.find(item => item.id === routeId) ?? provider?.routes.find(item => overview!.wallets.some(wallet => wallet.ecosystem === item.ecosystem)) ?? provider?.routes[0] ?? null;
  const wallets = overview && route ? overview.wallets.filter(wallet => wallet.ecosystem === route.ecosystem).map(wallet => wallet.address) : [], wallet = wallets.find(address => address === walletAt) ?? wallets.find(address => connected.includes(address)) ?? wallets[0] ?? null;
  const amount = typedMoney(typed, lang), asked: Asked | null = read && provider && route && wallet && amount ? { provider, routeId: route.id, amount, wallet } : null, askedKey = asked ? JSON.stringify([asked.provider.id, asked.routeId, asked.amount, asked.wallet]) : null;
  // Opened with something said in the chat: that is a new purchase. Otherwise one that is under way comes first.
  const chosen = picked !== undefined ? picked : prefill.amount === null && prefill.routeId === null ? overview?.operations.find(underWay)?.id ?? null : null, shown = chosen ? overview?.operations.find(item => item.id === chosen) ?? null : null;
  // Once it is on screen it stays there, also when it is over.
  useEffect(() => { if (picked === undefined && chosen) setPicked(chosen); }, [picked, chosen]);

  // One question for one purchase, after the typing stops. A later one takes the place of the one before.
  useEffect(() => {
    press.current = null;
    if (!askedKey || !asked || !ramp || shown) { setChecked(null); return; }
    const abort = new AbortController(), timer = setTimeout(() => { void quoteOf(ramp, asked, abort.signal).then(({ status }) => { if (!abort.signal.aborted) setChecked({ of: askedKey, status }); }, (cause: Error) => { if (!abort.signal.aborted) { setChecked({ of: askedKey, status: 'UNAVAILABLE' }); setProblem(cause.message); } }); }, 600);
    setChecked({ of: askedKey, status: 'CHECKING' }); setProblem(null);
    return () => { clearTimeout(timer); abort.abort(); };
  }, [askedKey, ramp, again, shown === null]);

  async function buy() {
    if (!asked || !ramp || busy) return;
    // In the press itself, or the browser refuses the window.
    const page = paymentWindow();
    if (!page) { setProblem('RAMP_POPUP_BLOCKED'); return; }
    setBusy(true); setProblem(null); press.current ??= crypto.randomUUID();
    try {
      const { view, url } = await startPurchase(ramp, asked, press.current, page, scope, `${window.location.origin}/app/dashboard`);
      learnPurchase(scope, view, url);
      if (!mounted.current) return;
      setPicked(view.id);
    } catch (cause) {
      if (!mounted.current) return;
      const code = (cause as Error).message; setProblem(code);
      if (code === 'RAMP_ALREADY_OPEN') load();
    } finally { press.current = null; if (mounted.current) setBusy(false); }
  }
  async function cancel(item: RampView) {
    setBusy(true); setProblem(null);
    try { await giveUp(ramp, item, scope); } catch { load(); } finally { if (mounted.current) { setPicked(item.id); setBusy(false); } }
  }
  const pick = (id: string) => { setPicked(id); setProblem(null); };
  async function check() {
    setBusy(true);
    try { if (await lookAgain(ramp, scope, true)) revalidatePortfolio(); } catch { /* It stays as it was, with the same button. */ } finally { if (mounted.current) setBusy(false); }
  }
  const verdict = checked && checked.of === askedKey ? checked.status : null, rest = (overview?.operations ?? []).filter(item => item.id !== shown?.id && item.state !== 'CREATED'), others = rest.filter(item => underWay(item) || unresolved(item)), over = rest.filter(item => !others.includes(item));

  return <dialog ref={dialog} className={styles.dialog} aria-labelledby={ids.title} data-appv2-layer="" onClose={event => { if (event.target === event.currentTarget) closeAddFunds(); }} onCancel={event => { if (event.target !== event.currentTarget) return; event.preventDefault(); closeAddFunds(); }}
    onClick={event => { if (event.target === event.currentTarget) closeAddFunds(); }}>
    <div className={styles.sheet}>
      <div className={styles.head}><h2 ref={heading} id={ids.title} tabIndex={-1}>{tr('Add funds')}</h2><button type="button" className={styles.close} aria-label={tr('Close')} onClick={closeAddFunds}><Icon size={16} stroke={1.9}>{paths.close}</Icon></button></div>
      {failure && !overview ? <><p className={styles.problem} role="alert">{tr(sayCode(failure))}</p><button type="button" className={styles.secondary} onClick={load}>{tr('Try again')}</button></>
        : !overview || !read && !shown ? <p role="status"><Waiting>{tr('Loading…')}</Waiting></p>
        : shown ? <Purchase item={shown} page={paymentPage(shown.id, pages)} busy={busy} onCancel={() => void cancel(shown)} onCheck={() => void check()} onNew={() => { setPicked(null); setProblem(null); }}/>
        : !provider ? <p role="status">{tr(sayCode('RAMP_NOT_ENABLED'))}</p>
        : <form className={styles.form} onSubmit={event => { event.preventDefault(); void buy(); }}>
          {provider.test && <p className={styles.test}>{tr('Test mode: no money or USDC moves.')}</p>}
          <label className={styles.field} htmlFor={ids.amount}><span>{tr('Amount in reais')}</span><span className={styles.money}><i aria-hidden="true">R$</i>
            <input id={ids.amount} inputMode="decimal" autoComplete="off" placeholder="0,00" value={typed} disabled={busy} aria-invalid={typed.trim() !== '' && amount === null} aria-describedby={ids.note} onChange={event => setTyped(event.target.value)}/><b>PIX</b></span></label>
          <label className={styles.field} htmlFor={ids.route}><span>{tr('You receive')}</span>
            <select id={ids.route} value={route?.id} disabled={busy} onChange={event => setRouteId(event.target.value)}>{provider.routes.map(item => <option key={item.id} value={item.id}>{item.symbol} · {item.networkName}</option>)}</select></label>
          {wallet === null ? <><p className={styles.problem} role="status">{tr('No {0} wallet is linked to your account.', route?.networkName ?? '')}</p><a className={styles.secondary} href="/app/credentials">{tr('Add wallet')}</a></>
            : wallets.length > 1 ? <label className={styles.field} htmlFor={ids.wallet}><span>{tr('Wallet')}</span><select id={ids.wallet} value={wallet} disabled={busy} onChange={event => setWalletAt(event.target.value)}>{wallets.map(address => <option key={address} value={address}>{shortAddress(address)}</option>)}</select></label>
            : <p className={styles.fact}><span>{tr('Wallet')}</span><code title={wallet}>{shortAddress(wallet)}</code></p>}
          <p id={ids.note} className={styles.note}>{tr('MoonPay takes the payment and may ask for ID. It shows the rate, fees and final amount before you pay.')}</p>
          <div className={styles.said} aria-live="polite">{problem ? <p className={styles.problem}>{tr(sayCode(problem))}</p> : typed.trim() && amount === null ? <p className={styles.problem}>{tr('Enter an amount in reais.')}</p>
            : verdict === 'NOT_OFFERED' ? <p className={styles.problem}>{tr(sayCode('RAMP_METHOD_NOT_OFFERED'))}</p> : verdict === 'UNAVAILABLE' ? <p className={styles.problem}>{tr(sayCode('RAMP_QUOTE_UNAVAILABLE'))}</p> : null}</div>
          {verdict === 'UNAVAILABLE' ? <button type="button" className={styles.primary} onClick={() => setAgain(count => count + 1)}>{tr('Check again')}</button>
            : <button type="submit" className={styles.primary} disabled={busy || verdict !== 'AVAILABLE'} aria-busy={busy || verdict === 'CHECKING' || undefined}>{busy ? tr('Opening MoonPay…') : verdict === 'CHECKING' ? tr('Checking PIX…') : amount ? tr('Pay {0} with PIX', fiatText(amount, 'BRL', lang)) : tr('Pay with PIX')}</button>}
        </form>}
      {others.length > 0 && !failure && <Purchases items={others} onPick={pick}/>}
      {over.length > 0 && !failure && read && <details className={styles.past}><summary>{tr('Past purchases')}</summary><Purchases items={over} onPick={pick}/></details>}
    </div>
  </dialog>;
}

function Purchases({ items, onPick }: { readonly items: readonly RampView[]; readonly onPick: (id: string) => void }) {
  const { t: tr, language } = useLocale(), lang = language === 'PT' ? 'PT' as const : 'EN' as const;
  return <ul className={styles.others} aria-label={tr('Purchases')}>{items.map(item => <li key={item.id}><button type="button" onClick={() => onPick(item.id)}>{fiatText(item.amount, item.fiat, lang)} · {item.route.symbol} · {item.route.networkName}<span>{tr(stateText(item).short)}</span></button></li>)}</ul>;
}
type StateText = { readonly short: string; readonly text: string; readonly tone: 'wait' | 'done' | 'over' | 'attention' };
/** Where a purchase is. "Confirmed" is the payment and "arrived" is the network: the two are never one. */
export function stateText(item: RampView): StateText {
  switch (item.state) {
    case 'CREATED': case 'AWAITING_PAYMENT': return { short: 'Waiting for payment', text: 'Pay on the MoonPay page.', tone: 'wait' };
    case 'PROCESSING': return { short: 'Payment in progress', text: 'MoonPay is processing your payment.', tone: 'wait' };
    case 'PAID': return item.test ? { short: 'Test confirmed', text: 'Test payment confirmed. No USDC is sent.', tone: 'done' }
      : item.code === 'RAMP_DELIVERY_AMBIGUOUS' ? { short: 'Check your Portfolio', text: 'Payment confirmed. More than one deposit arrived, so check the amount in your Portfolio.', tone: 'attention' }
      : item.code ? { short: 'Not arrived yet', text: 'Payment confirmed, but the funds weren’t found on the network. Contact MoonPay with your receipt.', tone: 'attention' }
      : { short: 'On its way', text: 'Payment confirmed. Waiting for the funds to arrive.', tone: 'wait' };
    case 'DELIVERED': return { short: 'Funds arrived', text: '{0} arrived on {1}.', tone: 'done' };
    case 'EXPIRED': return item.code === 'RAMP_NOT_CONFIRMED' ? { short: 'Not confirmed', text: 'MoonPay hasn’t confirmed this payment yet. Check it.', tone: 'attention' } : { short: 'Purchase expired', text: 'No payment was seen. Already paid? Check it.', tone: 'over' };
    case 'CANCELLED': return { short: 'Purchase cancelled', text: 'Purchase cancelled. Already paid? Check it.', tone: 'over' };
    case 'FAILED': return { short: 'Purchase not completed', text: 'MoonPay couldn’t complete this payment.', tone: 'attention' };
    case 'REFUNDED': return { short: 'Purchase refunded', text: 'MoonPay refunded this payment.', tone: 'over' };
  }
}
function Purchase({ item, page, busy, onCancel, onCheck, onNew }: { readonly item: RampView; readonly page: string | null; readonly busy: boolean; readonly onCancel: () => void; readonly onCheck: () => void; readonly onNew: () => void }) {
  const { t: tr, language } = useLocale(), lang = language === 'PT' ? 'PT' as const : 'EN' as const, { text, tone } = stateText(item), got = item.received ? `${received(item, lang)} ${item.route.symbol}` : '';
  const paying = item.state === 'CREATED' || item.state === 'AWAITING_PAYMENT', stuck = item.state === 'FAILED' || item.state === 'PAID' && item.code !== null;
  return <div className={styles.form}>
    <p className={styles.state} data-tone={tone} role="status">{tr(paying && !page ? 'Finish on the MoonPay page. Already paid? Don’t cancel.' : text, got, item.route.networkName)}</p>
    <dl className={styles.facts}><div><dt>{tr('Payment')}</dt><dd>{fiatText(item.amount, item.fiat, lang)} · PIX</dd></div><div><dt>{tr('You receive')}</dt><dd>{`${got || item.route.symbol} · ${item.route.networkName}`}</dd></div>
      <div><dt>{tr('Wallet')}</dt><dd><code title={item.wallet}>{shortAddress(item.wallet)}</code></dd></div>{stuck && item.reference && <div><dt>{tr('Reference')}</dt><dd><CopyValue value={item.reference} shown={item.reference} label="Reference"/></dd></div>}</dl>
    <div className={styles.actions}>
      {paying && page && <a className={styles.primary} href={page} target="_blank" rel="noopener noreferrer">{tr('Open MoonPay')}</a>}
      {paying && <button type="button" className={styles.secondary} disabled={busy} onClick={onCancel}>{tr('Cancel purchase')}</button>}
      {canCheckAgain(item) && <button type="button" className={styles.secondary} disabled={busy} aria-busy={busy || undefined} onClick={onCheck}>{tr('Check payment')}</button>}
      {!paying && tone !== 'wait' && <button type="button" className={styles.secondary} onClick={onNew}>{tr('Add more funds')}</button>}
    </div>
  </div>;
}
