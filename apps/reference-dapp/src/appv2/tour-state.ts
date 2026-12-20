// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-ONBOARDING-RESPONSIVE-001 (P01): the first-access tour's record, per FloFi account in this browser.
 *
 * Kept under the tour's own opaque key for the account (`server/product-tour.ts`: a keyed digest of tenant and account for this purpose only,
 * never a wallet address, and unlinkable to the chat's scope), which the server sends only while the account may be offered the tour. So
 * changing wallets, reloading, signing out and back in, or navigating never shows it again in this browser once it was completed or skipped.
 * Only the outcome and its time are kept; nothing of a conversation, a wallet or a plan. A record is removed once the tour's window has passed
 * (it has no purpose after that) and when the account is deleted from this page. Presentation only: it authorizes nothing.
 *
 * Fail-quiet: when the browser's storage cannot be read, the tour is not offered automatically (it would otherwise reappear on every visit);
 * when it cannot be written, the outcome still holds for this document, and the application is never held back.
 */
export type TourOutcome = 'COMPLETED' | 'SKIPPED';
/**
 * BUILD-FLOFI-UX-POLISH-001 (P04): the tours — the first-access home tour and the contextual Canvas tour, each with its own record per account
 * (the home tour's key is unchanged, so its existing records stay valid).
 */
export type TourKind = 'home' | 'canvas';
const PREFIX = 'flofi:v2-tour:v1:';
/** The server offers the tour for 30 days after the account is created; a record older than that (plus a day) has no purpose left. */
export const TOUR_RECORD_RETENTION_MS = 31 * 24 * 60 * 60 * 1000;
/** The tour key this page was loaded with (the shell registers it), so deleting the account removes its record. */
let current: string | null = null;
/** Outcomes of this document (also when storage refused the write), by record key. */
const decided = new Map<string, TourOutcome>();
/** Tours already opened in this document, by record key: one never opens by itself twice in one visit. */
const offered = new Set<string>();

export const tourKey = (scope: string, kind: TourKind = 'home') => kind === 'home' ? `${PREFIX}${scope}` : `${PREFIX}${kind}:${scope}`;
/** The account's recorded outcome for a tour; 'UNREADABLE' when the browser's storage cannot be read. */
export function tourRecord(scope: string, kind: TourKind = 'home'): TourOutcome | 'UNREADABLE' | null {
  const known = decided.get(tourKey(scope, kind));
  if (known) return known;
  let raw: string | null;
  try { raw = window.localStorage.getItem(tourKey(scope, kind)); } catch { return 'UNREADABLE'; }
  if (!raw) return null;
  try {
    const outcome = (JSON.parse(raw) as { outcome?: unknown } | null)?.outcome;
    return outcome === 'COMPLETED' || outcome === 'SKIPPED' ? outcome : null;
  } catch { return null; }
}
/** Removes this browser's tour records whose window has passed, and any that cannot be read. Best effort. */
export function pruneTourRecords(now = Date.now()) {
  try {
    const storage = window.localStorage;
    for (let index = storage.length - 1; index >= 0; index--) {
      const key = storage.key(index);
      if (!key?.startsWith(PREFIX)) continue;
      let at = Number.NaN;
      try { at = Date.parse(String((JSON.parse(storage.getItem(key) ?? 'null') as { at?: unknown } | null)?.at)); } catch { /* unreadable: removed below */ }
      if (!Number.isFinite(at) || now - at > TOUR_RECORD_RETENTION_MS) storage.removeItem(key);
    }
  } catch { /* Storage is optional. */ }
}
/** The shell's tour key for this page (null: none). */
export function registerTourScope(scope: string | null) { current = scope; }
/** The FloFi account was deleted from this page: its tour record goes with it. */
export function forgetTour() {
  const scope = current;
  if (!scope) return;
  for (const kind of ['home', 'canvas'] as const) {
    const key = tourKey(scope, kind);
    decided.delete(key); offered.delete(key);
    try { window.localStorage.removeItem(key); } catch { /* Storage is optional. */ }
  }
}
/** Records the outcome of a tour for the account. False when the browser refused the write (the outcome still holds for this document). */
export function recordTour(scope: string, outcome: TourOutcome, now = Date.now(), kind: TourKind = 'home'): boolean {
  decided.set(tourKey(scope, kind), outcome);
  try { window.localStorage.setItem(tourKey(scope, kind), JSON.stringify({ outcome, at: new Date(now).toISOString() })); return true; } catch { return false; }
}
/** A tour run from Support: it never replaces an outcome the account already has (completed or skipped stays as it is). */
export function recordReplay(scope: string | null, outcome: TourOutcome, kind: TourKind) {
  if (scope && tourRecord(scope, kind) === null) recordTour(scope, outcome, Date.now(), kind);
}
export const tourOffered = (scope: string, kind: TourKind = 'home') => offered.has(tourKey(scope, kind));
export const markTourOffered = (scope: string, kind: TourKind = 'home') => { offered.add(tourKey(scope, kind)); };

/**
 * BUILD-FLOFI-UX-POLISH-001 (P02): "Product tour" in Support — any signed-in account replays the tour, whatever its age or earlier outcome. The
 * request reaches the shell's tour; the Canvas tour is then replayed too (now if the Canvas is open, else the next time it opens in this visit).
 */
const requests = new Set<() => void>();
export function requestProductTour() { canvasReplay = true; for (const listener of requests) listener(); }
export function onProductTourRequest(listener: () => void) { requests.add(listener); return () => { requests.delete(listener); }; }
let canvasReplay = false;
/** Whether a replay asked from Support still owes the Canvas tour (taken once). */
export function takeCanvasReplay() { const owed = canvasReplay; canvasReplay = false; return owed; }
export const canvasReplayOwed = () => canvasReplay;

/** What decides whether the tour opens by itself now. Every condition is the person's state; none is a wallet's. */
export type TourLaunch = {
  /** The tour's own opaque key for the account (`server/product-tour.ts`); null unless the server offers the tour to this new account. */
  readonly scope: string | null;
  /** The start of a conversation is shown and the application accepts input. */
  readonly chatStart: boolean;
  readonly interactive: boolean;
  /** Nothing is in progress: no draft typed, no message sent, no request running, no conversation being opened from Recents or the address. */
  readonly idle: boolean;
  /** A consent notice, a dialog or the phone drawer is open over the page. */
  readonly blocked: boolean;
};
export function shouldLaunchTour(state: TourLaunch): boolean {
  if (!state.scope || !state.chatStart || !state.interactive || !state.idle || state.blocked) return false;
  if (offered.has(tourKey(state.scope))) return false;
  return tourRecord(state.scope) === null;
}
/**
 * P04: the Canvas tour opens by itself the first time an eligible new account (the same server key as the home tour) opens the Canvas — never
 * after the person skipped the home tour (an explicit dismissal), never twice in a visit, never once it was completed or skipped.
 */
export function shouldLaunchCanvasTour(state: { readonly scope: string | null; readonly canvasOpen: boolean; readonly interactive: boolean; readonly blocked: boolean }): boolean {
  if (!state.scope || !state.canvasOpen || !state.interactive || state.blocked) return false;
  if (offered.has(tourKey(state.scope, 'canvas'))) return false;
  const home = tourRecord(state.scope);
  return home !== 'SKIPPED' && home !== 'UNREADABLE' && tourRecord(state.scope, 'canvas') === null;
}
/** Tests only. */
export function resetTourDocument() { decided.clear(); offered.clear(); current = null; canvasReplay = false; }
