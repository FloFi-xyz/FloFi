// SPDX-License-Identifier: AGPL-3.0-only
'use client';
/**
 * P01 (BUILD-FLOFI-COINGECKO-NOTIFICATIONS-PORTFOLIO-001): the first page of one wallet's execution history this tab last read — what the
 * Portfolio's "Needs you" and Your workflows draw. A later visit draws it at once while the page reads again (every visit still reads once:
 * the history's single-read contract is unchanged). Memory only (never Web Storage), for exactly the wallet that read it (`sameOwner`), only a
 * CONNECTED answer, dropped on any wallet proof or history change (`forgetOverview`). Nothing here grants access: the server checks the
 * wallet session on every read.
 */
import { WALLET_PROOF_CHANGED } from '../domain/wallet-proof-events';
import { sameOwner } from '../lib/dashboard/run-mapping';
import type { DashboardSnapshot } from '../lib/dashboard/types';

let listening = false;
let memory: { readonly account: string; readonly snapshot: DashboardSnapshot } | null = null;

/** The kept first page of this wallet, or null. */
export const peekOverview = (account: string | null): DashboardSnapshot | null =>
  account && memory && sameOwner(memory.account, account) ? memory.snapshot : null;
/** Keeps a CONNECTED first page read for this wallet (any other answer drops what was kept). */
export function rememberOverview(account: string, snapshot: DashboardSnapshot): void {
  // BUILD-FLOFI-PERFORMANCE-CORE-001: also without a page that shows the history on screen (it can be read before one is opened), by the rules of `page-memory.ts`:
  // a wallet proof, and coming back to this tab (another tab may have signed out), drop it.
  if (!listening && typeof window !== 'undefined') {
    listening = true;
    window.addEventListener(WALLET_PROOF_CHANGED, forgetOverview); window.addEventListener('focus', forgetOverview);
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', forgetOverview);
  }
  memory = snapshot.connection === 'CONNECTED' && sameOwner(snapshot.account, account) ? { account, snapshot } : null;
}
/** A wallet proof or a history change: nothing kept is drawn again. */
export function forgetOverview(): void { memory = null; }
