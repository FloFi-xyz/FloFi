// SPDX-License-Identifier: AGPL-3.0-only
'use client';
/**
 * P01 (BUILD-FLOFI-COINGECKO-NOTIFICATIONS-PORTFOLIO-001): the first page of one wallet's execution history — what the Portfolio's "Needs you"
 * and Your workflows draw — read once per wallet and shared. The shell starts it as soon as the wallet is known (`prefetchOverview`), so the
 * Portfolio opened after it, or loaded with it, finds the answer instead of inserting "Needs you" above balances it already drew; the page's
 * own read joins the one in flight instead of asking again.
 *
 * Memory only (this tab, never Web Storage), for exactly the wallet that read it (`sameOwner`), and only a CONNECTED answer for that wallet is
 * kept. Dropped on any wallet proof or history change (`forgetOverview`). Every visit still reads again once the kept answer is older than
 * `OVERVIEW_FRESH_MS`; nothing here grants access: the server checks the wallet session on every read.
 */
import { dashboardSnapshot } from '../app/dashboard-reads';
import { sameOwner } from '../lib/dashboard/run-mapping';
import type { DashboardSnapshot } from '../lib/dashboard/types';

/** A kept first page younger than this is drawn and not read again (a page opened right after the shell's read reuses it). */
export const OVERVIEW_FRESH_MS = 15_000;
let memory: { readonly account: string; readonly snapshot: DashboardSnapshot; readonly at: number } | null = null;
let inflight: { readonly account: string; readonly promise: Promise<DashboardSnapshot> } | null = null;
let generation = 0;

/** The kept first page of this wallet, or null. */
export const peekOverview = (account: string | null): DashboardSnapshot | null =>
  account && memory && sameOwner(memory.account, account) ? memory.snapshot : null;
const fresh = (account: string, now: number) => Boolean(memory && sameOwner(memory.account, account) && now - memory.at < OVERVIEW_FRESH_MS);

/**
 * This wallet's first page: the read already in flight for it, the kept one when younger than `OVERVIEW_FRESH_MS` (unless `force`), else a
 * new read. Rejects as the read does; the caller decides what a failure shows.
 */
export function readOverview(account: string, options: { readonly force?: boolean } = {}): Promise<DashboardSnapshot> {
  if (inflight && sameOwner(inflight.account, account)) return inflight.promise;
  if (!options.force && fresh(account, Date.now())) return Promise.resolve(memory!.snapshot);
  const started = generation;
  const promise = dashboardSnapshot(account, null).then(snapshot => {
    if (started === generation) memory = snapshot.connection === 'CONNECTED' && sameOwner(snapshot.account, account) ? { account, snapshot, at: Date.now() } : null;
    return snapshot;
  }).finally(() => { if (inflight?.promise === promise) inflight = null; });
  inflight = { account, promise };
  return promise;
}
/** Starts this wallet's read early (the shell, as soon as the wallet is known); a failure is left to the page's own read. */
export function prefetchOverview(account: string | null): void {
  if (account) void readOverview(account).catch(() => undefined);
}
/** A wallet proof or a history change: nothing kept or in flight is used again. */
export function forgetOverview(): void { generation++; memory = null; inflight = null; }
