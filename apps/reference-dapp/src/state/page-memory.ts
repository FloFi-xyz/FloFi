// SPDX-License-Identifier: AGPL-3.0-only
/**
 * MASTER-003 P13: what a page last showed, for its next visit in this tab: drawn at once while the page reads again, instead of its loading state on every
 * visit (what Credentials and the Portfolio's history already did for themselves). One answer per page, in memory only (never Web Storage), and only for
 * exactly the identity it was read for: another account or wallet recalls nothing. A wallet proof made in this page, the last wallet disconnected and coming back to
 * this tab drop everything: a sign-out or another account in another tab ends this one's session before Privy says so here. It is the last read, never said to be the
 * current one: a page says "none" only from its own visit's read. It grants nothing and settles nothing: every visit reads again, and the server checks every read and action.
 */
import { WALLET_PROOF_CHANGED } from '../domain/wallet-proof-events';
import { dropEarly } from './early-reads';

export type RememberedPage = 'agents' | 'automations' | 'guardians' | 'positions' | 'history-wait';
const kept = new Map<RememberedPage, { readonly identity: string; readonly value: unknown; readonly at: number }>();
let listening = false;
/** An answer older than this is not drawn again: that visit starts from the page's own loading state, as the first one does. */
export const PAGE_KEPT_MS = 5 * 60_000;

/** Keeps what the page shows for `identity`; no identity, or nothing to show, drops what was kept. */
export function keepPage<T>(page: RememberedPage, identity: string | null, value: T | null): void {
  if (!listening && typeof window !== 'undefined') {
    listening = true;
    window.addEventListener(WALLET_PROOF_CHANGED, forgetPages); window.addEventListener('focus', forgetPages);
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', forgetPages);
  }
  if (identity === null || value === null) kept.delete(page); else kept.set(page, { identity, value, at: Date.now() });
}
/** What this page last showed for exactly this identity, not older than `maxAge`; null otherwise. */
export function recallPage<T>(page: RememberedPage, identity: string | null, maxAge = PAGE_KEPT_MS): T | null {
  const entry = kept.get(page);
  return entry && identity !== null && entry.identity === identity && Date.now() - entry.at <= maxAge ? entry.value as T : null;
}
/** The page's answer changed: neither what it last showed nor a read started for it before this (`early-reads.ts`) is drawn. */
export function forgetPage(page: RememberedPage): void { kept.delete(page); dropEarly(page); }
export function forgetPages(): void { kept.clear(); dropEarly(); }
