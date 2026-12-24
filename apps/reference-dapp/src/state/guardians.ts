// SPDX-License-Identifier: AGPL-3.0-only
'use client';
/**
 * BUILD-FLOFI-POSITION-GUARDIAN-001: the one copy of the person's Guardians in this tab. The Agents page, the Portfolio and the chat read the same rules the server keeps, through one request and
 * one refresh cycle however many of them are on screen.
 *
 *   quiet      every 30 s while the tab is visible, when the person comes back to it, and after a change made anywhere in this page. What is shown stays until the answer
 *   one owner  an answer belongs to the session it was read for. Another account, or a wallet proof, drops it before anything of it can be drawn, and a late answer is not heard
 *   honest     a failed read keeps what was read before it and says why; "none" is only for a page whose own read said so (`read`)
 *
 * Between two visits the last answer lives in the page memory (`page-memory.ts`), by its rules: this tab only, five minutes, gone when the person comes back from elsewhere. It shapes the page
 * while it is read again, and nothing of it is changed before that.
 */
import { useEffect, useState, useSyncExternalStore } from 'react';
import { useFloFiPrivy } from '../accounts/privy-context';
import { AUTOMATIONS_OFF } from '../app/automation-reads';
import { guardiansSnapshot } from '../app/guardian-reads';
import type { GuardianChangeView, GuardiansView } from '../automations/views';
import { keepUnread, walletKey, type GuardianWallet } from '../domain/guardian-view';
import { WALLET_PROOF_CHANGED } from '../domain/wallet-proof-events';
import { forgetPage, keepPage, recallPage } from './page-memory';
import { earlyOr, readEarly, sessionIdentity } from './early-reads';
import { useProductBootstrap } from './product-bootstrap';

export const GUARDIANS_POLL_MS = 30_000;
/** Browsers deliver focus and visibilitychange in either order when a tab comes back: one return is one read. */
const WAKE_MS = 250;
/** A change is over when the list shows it, or after this long: a slow read never holds the page. */
const SETTLE_MS = 8_000;
/** Every surface that lists automations already listens to it (`<namespace>:<address>` of the wallet whose rules changed). */
const AUTOMATIONS_CHANGED = 'flofi:automation-created';
export type GuardianChangeResult = { readonly ok: true; readonly value: GuardianChangeView } | { readonly ok: false; readonly code: string };
type Entry = { /** The session this is about; null while the page does not know who is here yet. */ readonly identity: string | null; readonly view: GuardiansView | null;
  /** This visit read it: until then `view` is only remembered. */ readonly read: boolean; /** Why the last read has no answer. */ readonly code: string | null; readonly busy: boolean };
const EMPTY: Entry = Object.freeze({ identity: null, view: null, read: false, code: null, busy: false });
/** Whom this visit's first read may have been started for already (`early-reads.ts`). */
let opening: string | null = null;
/** The list read before a page that shows it is opened: that page's first read, and what it draws if it is opened later. */
export function readGuardiansEarly(identity: string): void {
  if (!readers) void readEarly(`guardians:${identity}`, () => guardiansSnapshot(new AbortController().signal)).then(view => { if (view && !readers) keepPage('guardians', identity, view); });
}
let entry: Entry = EMPTY, reading: AbortController | null = null, readers = 0, shown: GuardianWallet | null = null, queued: Promise<void> | null = null, stop: (() => void) | null = null;
const listeners = new Set<() => void>();
const publish = (next: Entry) => { entry = next; for (const listener of listeners) listener(); };
const visible = () => typeof document === 'undefined' || document.visibilityState !== 'hidden';
/** A deployment without automations, or a session with no wallet, has nothing that changes by itself: only a return, a proof or another account asks again. */
const idle = () => entry.code !== null && AUTOMATIONS_OFF.has(entry.code) || entry.view?.wallets.length === 0;

/** Settles when this read has been drawn, failed, or was replaced by a later one. */
async function ask(fresh: boolean): Promise<void> {
  if (!readers || !visible() || reading && !fresh) return;
  reading?.abort();
  const controller = reading = new AbortController(), current = () => reading === controller, early = opening !== null && !shown ? `guardians:${opening}` : null;
  opening = null;
  await earlyOr(early, () => guardiansSnapshot(controller.signal, shown)).then(view => {
    if (!current()) return;
    reading = null;
    publish({ ...entry, view: keepUnread(entry.view, view), read: true, code: null });
    remember();
  }, (cause: unknown) => {
    if (!current()) return;
    reading = null;
    const code = cause instanceof Error ? cause.message : 'AUTOMATION_UNAVAILABLE', refused = AUTOMATIONS_OFF.has(code) || /^(?:BETA|WALLET_SESSION)_/.test(code);
    // A refusal ends what was shown; any other failure is of this moment, and what was read before it stays.
    publish({ ...entry, view: refused ? null : entry.view, code });
    if (refused) forgetPage('guardians');
  });
}
const remember = () => { if (entry.identity !== null && entry.read) keepPage('guardians', entry.identity, entry.view); };
/** Several wallets can change in one act: their events are answered by one read, started after the last of them. */
const askSoon = (): Promise<void> => queued ??= Promise.resolve().then(() => { queued = null; return ask(true); });
/** Nothing read before this moment is drawn again: whose wallets these are may have changed. */
function drop(identity: string | null): void {
  reading?.abort(); reading = null;
  forgetPage('guardians');
  publish({ ...EMPTY, identity, busy: entry.busy });
}
/**
 * The session this page sees. Unknown changes nothing. The first one known is the one this visit already asked for (the server reads its cookie), so its answer is kept, and until it comes what
 * that session last saw is drawn. Any later one starts from nothing.
 */
function adopt(identity: string | null): void {
  if (identity === null || entry.identity === identity) return;
  if (entry.identity !== null) { drop(identity); void ask(true); return; }
  publish({ ...entry, identity, view: entry.view ?? (entry.read ? null : recallPage<GuardiansView>('guardians', identity)) });
  remember();
}
function start(): () => void {
  let woke = -Infinity;
  const poll = () => { if (!idle()) void ask(false); }, proved = () => { drop(entry.identity); void ask(true); }, changed = () => { void askSoon(); };
  const wake = () => { if (visible() && Date.now() - woke >= WAKE_MS) { woke = Date.now(); void ask(true); } };
  const timer = setInterval(poll, GUARDIANS_POLL_MS);
  window.addEventListener('focus', wake); document.addEventListener('visibilitychange', wake);
  window.addEventListener(WALLET_PROOF_CHANGED, proved); window.addEventListener(AUTOMATIONS_CHANGED, changed);
  void ask(true);
  return () => {
    clearInterval(timer); reading?.abort(); reading = null; shown = null;
    window.removeEventListener('focus', wake); document.removeEventListener('visibilitychange', wake);
    window.removeEventListener(WALLET_PROOF_CHANGED, proved); window.removeEventListener(AUTOMATIONS_CHANGED, changed);
    // What this visit read is in the page memory now; a change still on its way keeps its place in the queue.
    entry = { ...EMPTY, busy: entry.busy };
  };
}
function join(): () => void {
  if (++readers === 1) stop = start();
  return () => { if (--readers === 0) { stop?.(); stop = null; } };
}
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };

/**
 * Tells the rest of the page that rules of these wallets changed: what the pages remember is from before it, and every list that is on screen reads again. For a caller that changed a Guardian
 * without `change` below.
 */
export function announceGuardianChange(change: readonly Pick<GuardianChangeView[number], 'namespace' | 'address' | 'ok'>[]): void {
  forgetPage('automations'); forgetPage('guardians');
  if (typeof window !== 'undefined') for (const key of new Set(change.filter(item => item.ok).map(walletKey))) window.dispatchEvent(new CustomEvent(AUTOMATIONS_CHANGED, { detail: key }));
}
/**
 * One change at a time, whichever surface asks. Whatever it answers, the list is read again before the page is free: a refusal usually means that what is on screen is no longer so. A change that
 * ends after the account did is not reported to the next one.
 */
async function change(work: () => Promise<GuardianChangeResult>): Promise<GuardianChangeResult> {
  if (entry.busy) return { ok: false, code: 'GUARDIAN_CHANGE_IN_PROGRESS' };
  const { identity } = entry;
  publish({ ...entry, busy: true });
  let result: GuardianChangeResult;
  try { result = await work(); } catch { result = { ok: false, code: 'AUTOMATION_UNAVAILABLE' }; }
  // The server compared the account the page was loaded for with the one signed in now.
  if (!result.ok && result.code === 'ACCOUNT_SESSION_CHANGED') result = { ok: false, code: 'ACCOUNT_CHANGED' };
  announceGuardianChange(result.ok ? result.value : []);
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([askSoon(), new Promise<void>(resolve => { timer = setTimeout(resolve, SETTLE_MS); })]);
  clearTimeout(timer);
  publish({ ...entry, busy: false });
  return identity !== null && entry.identity !== null && entry.identity !== identity ? { ok: false, code: 'ACCOUNT_CHANGED' } : result;
}

const refresh = () => { void askSoon(); };

export type Guardians = {
  /** Every Guardian of this session's wallets (`groupGuardians`, `guardiansOfPosition`), or null when none was read. Never another account's. */ readonly view: GuardiansView | null;
  /** This visit read it: only then is "none" said and a change offered. */ readonly read: boolean;
  /** Why the last read has no answer, a closed code (`refusalText`); `view` is then what was read before it. */ readonly code: string | null;
  /** This deployment serves no Guardians: nothing of them is drawn or offered. */ readonly off: boolean;
  /** A change is being saved, here or on another surface of this page. */ readonly busy: boolean;
  readonly refresh: () => void; /** Runs one of the changes of `app/guardian-action.ts` and reads the list again. */ readonly change: typeof change;
};
/**
 * `enabled` false reads nothing and shows nothing. `wallet`: the one the page is about, when it is about one. An account can hold more wallets than one answer covers; when that one is not in the
 * answer, it is asked for again with that wallet first.
 */
export function useGuardians({ enabled, wallet = null }: { readonly enabled: boolean; readonly wallet?: GuardianWallet | null }): Guardians {
  const { conversationScope = null } = useProductBootstrap(), privy = useFloFiPrivy();
  // The FloFi account of this document and the one Privy sees now: null while Privy restores it.
  const identity = sessionIdentity(conversationScope, privy);
  // The last visit's answer is in the first paint of this one. Browser only: no request's answer is ever kept in the server's process.
  useState(() => {
    if (!enabled || readers || typeof window === 'undefined') return null;
    const view = recallPage<GuardiansView>('guardians', identity);
    opening = identity;
    entry = { ...EMPTY, ...view ? { identity, view } : {}, busy: entry.busy };
    return null;
  });
  const held = useSyncExternalStore(subscribe, () => entry, () => EMPTY), mine = enabled && (held.identity === identity || held.identity === null) ? held : EMPTY;
  useEffect(() => enabled ? join() : undefined, [enabled]);
  useEffect(() => { if (enabled) adopt(identity); }, [enabled, identity]);
  const left = Boolean(wallet && mine.read && mine.view?.omittedWallets && !mine.view.wallets.some(item => walletKey(item) === walletKey(wallet))), key = wallet ? walletKey(wallet) : null;
  useEffect(() => { if (left && wallet && (!shown || walletKey(shown) !== key)) { shown = { namespace: wallet.namespace, address: wallet.address }; void ask(true); } }, [left, key]);
  return { view: mine.view, read: mine.read, code: mine.code, off: mine.code !== null && AUTOMATIONS_OFF.has(mine.code), busy: held.busy, refresh, change };
}
