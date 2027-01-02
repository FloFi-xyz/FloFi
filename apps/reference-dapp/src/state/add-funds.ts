// SPDX-License-Identifier: AGPL-3.0-only
'use client';
/**
 * BUILD-FLOFI-UNIVERSAL-ONRAMP-001: adding funds with fiat money, in the page: whether its dialog is open and with what, and the steps of one purchase with the server (`app/ramp-action.ts`) and with the
 * provider (`ramp/privy-moonpay.ts`).
 *
 * One press of the button is one purchase (`requestKey`). It is written down before the provider is asked for anything, and its reference is kept before the payment page opens, so a page that is closed or
 * reloaded finds the purchase again. What the provider says is only reported; the server decides what arrived.
 */
import { useSyncExternalStore } from 'react';
import { bindRamp, cancelRamp, rampOverview, reportRamp, startRamp } from '../app/ramp-action';
import { isPaymentPage, type PrivyPurchase, type PrivyRamp } from '../ramp/privy-moonpay';
import type { RampMethod } from '../ramp/providers';
import type { RampOverview, RampProviderView, RampView } from '../ramp/views';

/** What the dialog opens with: what a person already said, in the chat. Null: not said. */
export type FundsPrefill = { readonly amount: string | null; readonly routeId: string | null };
type Shown = { readonly open: boolean; readonly prefill: FundsPrefill; /** Counts the openings, so each starts from its own prefill. */ readonly opening: number; /** The purchase to show, when one was pressed. */ readonly item: string | null };
const CLOSED: Shown = { open: false, prefill: { amount: null, routeId: null }, opening: 0, item: null };
let shown: Shown = CLOSED;
const listeners = new Set<() => void>();
const publish = (next: Shown) => { shown = next; for (const listener of listeners) listener(); };
/** What had focus when the dialog opened, to go back to. */
let opener: HTMLElement | null = null;
export const openAddFunds = (prefill: FundsPrefill = CLOSED.prefill, item: string | null = null): void => {
  const active = typeof document === 'undefined' ? null : document.activeElement;
  if (!shown.open) opener = active && active !== document.body && 'focus' in active ? active as HTMLElement : null;
  publish({ open: true, prefill, item, opening: shown.opening + 1 });
};
export const closeAddFunds = (): void => { if (shown.open) publish({ ...shown, open: false }); };
/** Closed by the person: focus goes back to what opened it, or to the page when that is gone (a line of the Portfolio that had nothing more to say). Never away from where they already are. */
export function returnFromFunds(): void {
  const back = opener;
  opener = null;
  // What is behind a drawer that closed is still on the page and takes no focus.
  requestAnimationFrame(() => { const active = document.activeElement; if (!active || active === document.body || !active.isConnected) (back?.isConnected && !back.closest('[inert]') ? back : document.getElementById('appv2-main'))?.focus({ preventScroll: true }); });
}
export const useAddFunds = (): Shown => useSyncExternalStore(listener => { listeners.add(listener); return () => { listeners.delete(listener); }; }, () => shown, () => CLOSED);

/**
 * Typed money as the page's language writes it ("1.000,50" in Portuguese, "1,000.50" in English), as a canonical decimal; null when it is not one. One or two digits after a mark can only be cents, whichever
 * mark the person's keyboard has ("10.50" and "10,50"). Three after the other language's mark could be either, and are refused.
 */
export function typedMoney(value: string, language: 'EN' | 'PT'): string | null {
  const [group, mark] = language === 'PT' ? ['.', ','] : [',', '.'], text = value.trim().replace(/^R\$\s*/, '').replace(/^(\d{1,9})[.,](\d{1,2})$/, `$1${mark}$2`), [whole = '', cents, more] = text.split(mark!);
  if (more !== undefined || cents !== undefined && !/^\d{1,2}$/.test(cents) || !(/^\d{1,9}$/.test(whole) || new RegExp(`^\\d{1,3}(\\${group}\\d{3}){1,2}$`).test(whole))) return null;
  const canonical = `${whole.replaceAll(group!, '').replace(/^0+(?=\d)/, '')}${cents === undefined ? '' : `.${cents.padEnd(2, '0')}`}`;
  return Number(canonical) > 0 ? canonical : null;
}
/** A canonical decimal as the field shows it. */
export const shownMoney = (amount: string, language: 'EN' | 'PT'): string => language === 'PT' ? amount.replace('.', ',') : amount;

const CODE = /^[A-Z][A-Z0-9_]{2,80}$/, codeOf = (cause: unknown) => cause instanceof Error && CODE.test(cause.message) ? cause.message : 'RAMP_UNAVAILABLE';
const settled = async <T>(answer: Promise<{ ok: true; value: T } | { ok: false; code: string }>): Promise<T> => { const result = await answer.catch(() => ({ ok: false as const, code: 'RAMP_UNAVAILABLE' })); if (!result.ok) throw new Error(result.code); return result.value; };
export const readRamps = (scope: string | null): Promise<RampOverview> => settled(rampOverview(scope));
export const cancelPurchase = (id: string, scope: string | null): Promise<RampView> => settled(cancelRamp(id, scope));

/** The provider's page, opened by the press itself (a browser refuses a window that opens later) and sent to the payment once there is one. */
export type PaymentWindow = { readonly go: (url: string) => void; readonly close: () => void };
export function paymentWindow(): PaymentWindow | null {
  const opened = window.open('about:blank', '_blank');
  if (!opened) return null;
  return { close: () => opened.close(), go: url => { opened.opener = null; opened.location.replace(url); } };
}
export type Asked = { readonly provider: RampProviderView; readonly routeId: string; readonly amount: string; readonly wallet: string };
const purchaseOf = ({ provider, routeId, amount, wallet }: Asked): PrivyPurchase => ({ environment: provider.test ? 'sandbox' : 'production', fiat: provider.fiat[0]!, amount, method: provider.methods[0]! as RampMethod, route: provider.routes.find(route => route.id === routeId)!, wallet });
export const quoteOf = (ramp: PrivyRamp, asked: Asked, signal?: AbortSignal) => ramp.quote(purchaseOf(asked), signal).catch((cause: unknown) => { if (codeOf(cause) === 'RAMP_SIGN_IN_REQUIRED') throw cause; return { status: 'UNAVAILABLE' as const }; });
/** One purchase, from the press to the open payment page. It fails whole: the window is closed, and what was written down is cancelled. */
export async function startPurchase(ramp: PrivyRamp, asked: Asked, requestKey: string, page: PaymentWindow, scope: string | null, returnTo: string): Promise<{ readonly view: RampView; readonly url: string }> {
  const purchase = purchaseOf(asked);
  let written: RampView | null = null;
  try {
    // The provider's word of now, for exactly this purchase: what the form checked may be minutes old.
    const quote = await quoteOf(ramp, asked);
    if (quote.status !== 'AVAILABLE') throw new Error(quote.status === 'NOT_OFFERED' ? 'RAMP_METHOD_NOT_OFFERED' : 'RAMP_QUOTE_UNAVAILABLE');
    written = await settled(startRamp(requestKey, { provider: asked.provider.id, fiat: purchase.fiat, amount: asked.amount, method: purchase.method, route: asked.routeId, wallet: asked.wallet }, scope));
    const session = await ramp.session(purchase, quote.paymentMethod, returnTo), view = await settled(bindRamp(written.id, session.reference, scope));
    page.go(session.url);
    return { view, url: session.url };
  } catch (cause) {
    page.close();
    if (written) await cancelPurchase(written.id, scope).catch(() => undefined);
    throw new Error(codeOf(cause), { cause });
  }
}
/** Paid, and the person has to look for themselves. */
export const unresolved = (item: RampView): boolean => item.state === 'PAID' && item.code !== null;
const LATE_MS = 14 * 86_400_000;
/** Over, as far as is known, and the provider may say otherwise: paid after all, or refunded. Only the person's own browser can ask it, so that is found when they come back. */
const late = (item: RampView, now = Date.now()): boolean => (item.state === 'EXPIRED' || item.state === 'CANCELLED' || item.state === 'FAILED' || unresolved(item)) && item.reference !== null && now - Date.parse(item.updatedAt) < LATE_MS;
/** One look at the purchases: the provider's status of each that waits for it, reported when it says something new, and then everything as the server has it. `again`: those that are over too. */
export async function followPurchases(ramp: PrivyRamp | null, operations: readonly RampView[], scope: string | null, again = false): Promise<RampOverview> {
  const asked = operations.filter(item => item.reference !== null && (item.state === 'AWAITING_PAYMENT' || item.state === 'PROCESSING' || again && late(item))).slice(0, 5);
  if (ramp) await Promise.all(asked.map(async item => {
    const report = await ramp.status(item.test ? 'sandbox' : 'production', item.reference!).catch(() => null);
    if (report && report.signal !== item.state) await settled(reportRamp(item.id, report, scope)).catch(() => undefined);
  }));
  return readRamps(scope);
}

/** What this page knows of the account's purchases: one copy, for the dialog and the Portfolio's line. */
type Known = { readonly scope: string | null; readonly overview: RampOverview | null; readonly failure: string | null; /** The payment page of a purchase this tab opened. */ readonly pages: Readonly<Record<string, string>>; /** What arrived while this page was open, whoever read it: the balances every surface shows are old. */ readonly arrived: RampView | null };
const UNKNOWN: Known = { scope: null, overview: null, failure: null, pages: {}, arrived: null };
let known: Known = UNKNOWN, reading: { readonly scope: string | null; readonly done: Promise<void> } | null = null;
const readers = new Set<() => void>();
const learn = (scope: string | null, next: Partial<Omit<Known, 'scope'>>) => {
  const before = known.scope === scope ? known : UNKNOWN, arrived = next.overview?.operations.find(item => item.state === 'DELIVERED' && before.overview?.operations.some(old => old.id === item.id && old.state !== 'DELIVERED'));
  known = { ...before, ...arrived ? { arrived } : {}, ...next, scope };
  for (const reader of readers) reader();
};
export const ramps = (scope: string | null): Known => known.scope === scope ? known : UNKNOWN;
export const useRamps = (scope: string | null): Known => { const now = useSyncExternalStore(listener => { readers.add(listener); return () => { readers.delete(listener); }; }, () => known, () => UNKNOWN); return now.scope === scope ? now : UNKNOWN; };
export const learnRamps = learn;
/** Reads them, once for everyone who asks at the same time. */
export function loadRamps(scope: string | null): Promise<void> {
  if (reading?.scope === scope) return reading.done;
  const done = readRamps(scope).then(overview => learn(scope, { overview, failure: null }), (cause: unknown) => learn(scope, { failure: codeOf(cause) })).finally(() => { if (reading?.done === done) reading = null; });
  reading = { scope, done };
  return done;
}
/** The payment page of a purchase, kept by this tab alone until it is closed: a phone may reload FloFi while its owner is in the bank's app, and nobody should have to pay from the start again. */
const PAGE_KEY = 'flofi.ramp.page.', tab = (): Storage | null => { try { return window.sessionStorage; } catch { return null; } };
export const paymentPage = (id: string, pages: Readonly<Record<string, string>>): string | null => { const kept = pages[id] ?? tab()?.getItem(PAGE_KEY + id) ?? null; return kept && isPaymentPage(kept) ? kept : null; };
export const learnPurchase = (scope: string | null, view: RampView, url?: string): void => { const { overview, pages } = ramps(scope);
  try { if (url) tab()?.setItem(PAGE_KEY + view.id, url); else if (view.state !== 'AWAITING_PAYMENT') tab()?.removeItem(PAGE_KEY + view.id); } catch { /* The page is still known until a reload. */ }
  if (overview) learn(scope, { overview: { ...overview, operations: [view, ...overview.operations.filter(item => item.id !== view.id)] }, ...url ? { pages: { ...pages, [view.id]: url } } : {} }); };
/** One look, kept. */
export const lookAgain = async (ramp: PrivyRamp | null, scope: string | null, again = false): Promise<void> => learn(scope, { overview: await followPurchases(ramp, ramps(scope).overview?.operations ?? [], scope, again), failure: null });
/** Asks the provider about one purchase, because the person did. Throws when it did not answer: no news is an answer, and silence is not. */
export async function checkPurchase(ramp: PrivyRamp | null, item: RampView, scope: string | null): Promise<void> {
  if (!ramp || !item.reference) throw new Error('RAMP_STATUS_UNAVAILABLE');
  const report = await ramp.status(item.test ? 'sandbox' : 'production', item.reference);
  if (report && report.signal !== item.state) await settled(reportRamp(item.id, report, scope));
  learn(scope, { overview: await readRamps(scope), failure: null });
}
/** Cancels a purchase nobody paid. The provider is asked first: one that was paid meanwhile goes on instead. */
export async function giveUp(ramp: PrivyRamp | null, item: RampView, scope: string | null): Promise<void> {
  await lookAgain(ramp, scope).catch(() => undefined);
  const now = ramps(scope).overview?.operations.find(known => known.id === item.id) ?? item;
  if (now.state === 'CREATED' || now.state === 'AWAITING_PAYMENT') learnPurchase(scope, await cancelPurchase(item.id, scope));
}
export const forgetArrived = (scope: string | null): void => { if (ramps(scope).arrived) learn(scope, { arrived: null }); };
/** How long until the next look, `looks` after the first: soon while the person pays, then rarely. */
export const followDelay = (looks: number): number => looks < 24 ? 5_000 : looks < 60 ? 15_000 : 60_000;
export const underWay = (item: RampView): boolean => item.state === 'AWAITING_PAYMENT' || item.state === 'PROCESSING' || item.state === 'PAID' && item.code === null && !item.test;
export const canCheckAgain = late;
/** Ended badly within the last day, or left for the person to look into: something they should see without looking for it. */
export const needsAttention = (item: RampView, now = Date.now()): boolean => unresolved(item) || (item.state === 'FAILED' || item.state === 'REFUNDED' || item.state === 'EXPIRED' && item.code === 'RAMP_NOT_CONFIRMED') && now - Date.parse(item.updatedAt) < 86_400_000;
