// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-ONBOARDING-RESPONSIVE-001 (P01): the first-access tour's record, per FloFi account.
 *
 * Kept under the account's opaque scope (`server/conversation-scope.ts`: a keyed digest of tenant and account, never a wallet address), so
 * changing wallets, reloading, signing out and back in, or navigating never shows it again once it was completed or skipped. Only the outcome
 * and its time are kept; nothing of a conversation, a wallet or a plan. Presentation only: it authorizes nothing.
 *
 * Fail-quiet: when the browser's storage cannot be read, the tour is not offered automatically (it would otherwise reappear on every visit);
 * when it cannot be written, the outcome still holds for this document, and the application is never held back.
 */
export type TourOutcome = 'COMPLETED' | 'SKIPPED';
const PREFIX = 'flofi:v2-tour:v1:';
/** Outcomes of this document (also when storage refused the write). */
const decided = new Map<string, TourOutcome>();
/** Accounts the tour already opened for in this document: it never opens twice in one visit. */
const offered = new Set<string>();

export const tourKey = (scope: string) => `${PREFIX}${scope}`;
/** The account's recorded outcome; 'UNREADABLE' when the browser's storage cannot be read. */
export function tourRecord(scope: string): TourOutcome | 'UNREADABLE' | null {
  const known = decided.get(scope);
  if (known) return known;
  let raw: string | null;
  try { raw = window.localStorage.getItem(tourKey(scope)); } catch { return 'UNREADABLE'; }
  if (!raw) return null;
  try {
    const outcome = (JSON.parse(raw) as { outcome?: unknown } | null)?.outcome;
    return outcome === 'COMPLETED' || outcome === 'SKIPPED' ? outcome : null;
  } catch { return null; }
}
/** Records the outcome for the account. False when the browser refused the write (the outcome still holds for this document). */
export function recordTour(scope: string, outcome: TourOutcome, now = Date.now()): boolean {
  decided.set(scope, outcome);
  try { window.localStorage.setItem(tourKey(scope), JSON.stringify({ outcome, at: new Date(now).toISOString() })); return true; } catch { return false; }
}
export const tourOffered = (scope: string) => offered.has(scope);
export const markTourOffered = (scope: string) => { offered.add(scope); };

/** What decides whether the tour opens by itself now. Every condition is the person's state; none is a wallet's. */
export type TourLaunch = {
  /** The server's answer for the signed-in account (`server/product-tour.ts`). */
  readonly eligible: boolean;
  /** The account's opaque scope; null without a verified account session. */
  readonly scope: string | null;
  /** The start of a conversation is shown and the application accepts input. */
  readonly chatStart: boolean;
  readonly interactive: boolean;
  /** Nothing is in progress: no draft typed, no message sent, no request running. */
  readonly idle: boolean;
  /** A consent notice, a dialog or the phone drawer is open over the page. */
  readonly blocked: boolean;
};
export function shouldLaunchTour(state: TourLaunch): boolean {
  if (!state.eligible || !state.scope || !state.chatStart || !state.interactive || !state.idle || state.blocked) return false;
  if (offered.has(state.scope)) return false;
  return tourRecord(state.scope) === null;
}
/** Tests only. */
export function resetTourDocument() { decided.clear(); offered.clear(); }
