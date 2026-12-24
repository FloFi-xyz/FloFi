// SPDX-License-Identifier: AGPL-3.0-only
'use client';
/**
 * BUILD-FLOFI-UNIFIED-COPILOT-001: the signed-in account's Saved Recipients in this page, IN MEMORY ONLY (never Web Storage). The server actions
 * in `app/recipient-action.ts` are the only source: the account comes from the verified session cookie, so a signed-out page reads nothing and
 * stores nothing. A saved recipient is a name for a public address — never proof of ownership, a delegation or an authorization; `status` of
 * each recipient is derived by the server from verified wallets.
 *
 * Isolation between accounts (one page, one session): the list is dropped by `invalidateSavedRecipients()` — called on Disconnect, on a
 * completed sign-in, after account deletion and whenever Credentials re-reads the account — and automatically when the page observes another
 * Privy user (or none) than the one it read the list for, and it is read again once older than `SAVED_RECIPIENTS_FRESH_MS`. A refusal that says
 * the session ended clears it at once. So a later sign-in in this page never sees another account's names.
 *
 * Public API (stable; consumed by Credentials, the Review destination tag and the Copilot):
 *   - `useSavedRecipients(): SavedRecipientsState` — React hook (useSyncExternalStore): `{ status, recipients, code }`. The server render and
 *     the first client render see `status: 'IDLE'` and no recipients. Reading the hook never calls the server.
 *   - `savedRecipientsSnapshot()` / `subscribeSavedRecipients(listener)` — the same state outside React.
 *   - `loadSavedRecipients({ ifStale? })` — reads the list from the server; concurrent calls share one request; `ifStale: true` reads only when
 *     nothing was read yet for this session or the list is older than `SAVED_RECIPIENTS_FRESH_MS`. Resolves to the new state.
 *   - `saveRecipientReference({ label, address, ecosystem? })`, `renameRecipientReference(id, label)`, `removeRecipientReference(id)` —
 *     `RecipientOutcome<T>`: `{ ok: true, value }` or `{ ok: false, code, existing? }` with a closed code (see recipient-action.ts).
 *     RECIPIENT_EXISTS carries the record already saved for that address (nothing was changed). RECIPIENT_ECOSYSTEM_UNAVAILABLE (BTC-NATIVE-001:
 *     a Bitcoin address on a deployment without migration 0040) refuses only that save: the list and its status are kept.
 *   - `changeRecipientAddress({ id, label, address })` — the same name for another address. The store has no such write by design (an address never changes in place), so it is a new
 *     record beside the old one, the old one removed, and the name given to the new one: at no moment is the person left without either. Read from the server first, so asking again after
 *     an answer that never came goes on from what was done.
 *   - `scope` (BUILD-FLOFI-AI-ORCHESTRATION-001): a caller that names the account its page was loaded for gets that account's list, or none: the server compares it with the session before anything is read
 *     or written, and a list read without it is asked for again. The state says for which account its list was proven (`scope`, absent: read for whichever was signed in). ACCOUNT_SESSION_CHANGED, another
 *     account signed in in another tab, drops the list. Without it every function is as it always was.
 *   - `savedRecipientForAddress(address, recipients)` — the saved recipient whose canonical address equals `address` exactly (display only:
 *     an address is never derived from a name), or null.
 *   - `invalidateSavedRecipients()` — drops the list (status `IDLE`); the next `loadSavedRecipients` reads the current session again.
 *   - `revalidateSavedRecipients()` — reads again while a READY list of this session stays shown (P01).
 * Status: IDLE (not read for this session) → LOADING → READY | SIGNED_OUT (no account session: no recipients) | UNAVAILABLE (accounts or
 * migration 0028 are not available on this deployment: no recipients) | ERROR (`code` says why; recipients of THIS session already read are kept).
 */
import { useEffect, useSyncExternalStore } from 'react';
import { useFloFiPrivy } from '../accounts/privy-context';
import { pageRead } from '../app/page-reads';
import { listSavedRecipients, removeSavedRecipient, renameSavedRecipient, saveRecipient, type SaveRecipientInput } from '../app/recipient-action';
import { ecosystemOfAddress, recipientLabelKey, savedRecipientAddress, SAVED_RECIPIENT_LIMITS, type SavedRecipient, type SavedRecipientView } from '../domain/saved-recipients';

export type SavedRecipientsStatus = 'IDLE' | 'LOADING' | 'READY' | 'SIGNED_OUT' | 'UNAVAILABLE' | 'ERROR';
export type SavedRecipientsState = { readonly status: SavedRecipientsStatus; readonly recipients: readonly SavedRecipientView[]; readonly code: string | null;
  /** The account the server compared this list with, as its reader named it. Absent: it was read for whichever account was signed in. */ readonly scope?: string | null;
  /** The account answered that it has no contact, and that list is being read again or could not be. Without it, an empty list that is not READY is one nobody read yet. */ readonly none?: true };
export type RecipientOutcome<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly code: string; readonly existing?: SavedRecipientView };
/** A list read longer ago than this is read again by `loadSavedRecipients({ ifStale: true })`. */
export const SAVED_RECIPIENTS_FRESH_MS = 60_000;

const NONE: readonly SavedRecipientView[] = Object.freeze([]);
const IDLE: SavedRecipientsState = Object.freeze({ status: 'IDLE', recipients: NONE, code: null });
const SIGNED_OUT = new Set(['ACCOUNT_SESSION_REQUIRED', 'ACCOUNT_NOT_FOUND']);
// The whole feature is unavailable. RECIPIENT_ECOSYSTEM_UNAVAILABLE is deliberately NOT here: it refuses one Bitcoin save, never the EVM/Solana list.
const UNAVAILABLE = new Set(['RECIPIENTS_UNAVAILABLE', 'ACCOUNTS_NOT_CONFIGURED']);
const CODE = /^[A-Z][A-Z0-9_]{2,80}$/;
/** The session is another account's than the one the caller named. */
const CHANGED = 'ACCOUNT_SESSION_CHANGED';
type Scope = string | null | undefined;
const proven = (scope: Scope): Pick<SavedRecipientsState, 'scope'> => scope === undefined ? {} : { scope };
const listeners = new Set<() => void>();
let state: SavedRecipientsState = IDLE;
/** Bumped by every change and invalidation, so a read started earlier never overwrites what came after it (or another session's state). */
let generation = 0;
let inflight: { readonly generation: number; readonly scope: Scope; readonly promise: Promise<SavedRecipientsState> } | null = null;
let readAt = 0;
/** The Privy user (or null) the page last observed; undefined until a component first observes it. */
let observedUser: string | null | undefined;

function publish(next: SavedRecipientsState): SavedRecipientsState {
  state = Object.freeze({ ...next, recipients: Object.freeze([...next.recipients]) });
  for (const listener of listeners) listener();
  return state;
}
const closed = (code: unknown) => (typeof code === 'string' && CODE.test(code) ? code : 'RECIPIENTS_REQUEST_FAILED');
/** The state a refusal leads to: an ended session, another account's or an unavailable feature has no recipients at all. `kept`: the list on the page, with the account it was read for. */
const after = (code: string, kept: SavedRecipientsState): SavedRecipientsState =>
  SIGNED_OUT.has(code) ? { status: 'SIGNED_OUT', recipients: NONE, code } : UNAVAILABLE.has(code) ? { status: 'UNAVAILABLE', recipients: NONE, code }
    : code === CHANGED ? { status: 'ERROR', recipients: NONE, code } : { status: 'ERROR', recipients: kept.recipients, code, ...proven(kept.scope), ...answeredNone(kept) };
/** What a list that is not READY any more still says of an account without contacts. */
const answeredNone = ({ status, recipients, none }: SavedRecipientsState): Pick<SavedRecipientsState, 'none'> => !recipients.length && (none || status === 'READY') ? { none: true } : {};
function refused<T>(code: string): RecipientOutcome<T> {
  if (SIGNED_OUT.has(code) || UNAVAILABLE.has(code) || code === CHANGED) { generation++; publish(after(code, IDLE)); }
  return { ok: false, code };
}
/** `scope`: the account the write was made for. A list proven for one account is not so any more after a write that named another, or none. */
function changed(recipients: readonly SavedRecipientView[], scope: Scope): void {
  generation++; readAt = Date.now(); publish({ status: 'READY', recipients, code: null, ...proven(scope === state.scope ? scope : undefined) });
}
/**
 * BUILD-FLOFI-UNIFIED-COPILOT-001: a write that finishes after the list was invalidated (another sign-in, a re-read) or left READY never publishes a
 * list built from the old one: the next read fetches the current session's list instead.
 */
function changedSince(started: number, scope: Scope, next: () => readonly SavedRecipientView[]): void {
  if (started !== generation || state.status !== 'READY') {
    readAt = 0;
    // MASTER-003 P13: a list read beside the write, no longer in turn with it, may predate it: the list shown is read once more.
    const again = () => { if (state.status === 'READY') void revalidateSavedRecipients(state.scope); };
    if (inflight?.generation === generation) void inflight.promise.then(again); else again();
    return;
  }
  changed(next(), scope);
}
const upsert = (recipient: SavedRecipientView) => {
  const at = state.recipients.findIndex(other => other.id === recipient.id);
  return at < 0 ? [...state.recipients, recipient] : state.recipients.map((other, index) => index === at ? recipient : other);
};

export function savedRecipientsSnapshot(): SavedRecipientsState { return state; }
export function subscribeSavedRecipients(listener: () => void): () => void { listeners.add(listener); return () => { listeners.delete(listener); }; }
export function invalidateSavedRecipients(): void { generation++; inflight = null; readAt = 0; publish(IDLE); }
/** The current session's saved recipients. Observes the Privy user: another user (or none) than before drops the list at once. */
export function useSavedRecipients(): SavedRecipientsState {
  const user = useFloFiPrivy()?.userId ?? null;
  useEffect(() => {
    if (observedUser !== undefined && observedUser !== user) invalidateSavedRecipients();
    observedUser = user;
  }, [user]);
  return useSyncExternalStore(subscribeSavedRecipients, savedRecipientsSnapshot, () => IDLE);
}

/**
 * P01 (BUILD-FLOFI-COINGECKO-NOTIFICATIONS-PORTFOLIO-001): reads this session's list again while the list already read for it stays shown
 * (READY until the answer replaces it), so a revisit of Credentials does not swap the list for "Loading…" and back. Anything but a READY list of
 * this session reads as `loadSavedRecipients` does. Another Privy user or account still drops the list first (`invalidateSavedRecipients`).
 */
export function revalidateSavedRecipients(scope?: string | null): Promise<SavedRecipientsState> {
  if (state.status !== 'READY') return loadSavedRecipients({ scope });
  return joined(scope, () => revalidateSavedRecipients(scope)) ?? read(scope);
}
/** The read that is running now, when it answers this caller too. One that names an account waits for a read that named none, or another, and then asks its own (`again`). */
function joined(scope: Scope, again: () => Promise<SavedRecipientsState>): Promise<SavedRecipientsState> | null {
  if (!inflight || inflight.generation !== generation) return null;
  return scope === undefined || inflight.scope === scope ? inflight.promise : inflight.promise.then(again);
}
/** The state as a caller that named `scope` may have it: a list that was not compared with that account is no answer to it. */
const answered = (scope: Scope): SavedRecipientsState =>
  scope === undefined || state.scope === scope || state.status !== 'READY' && !state.recipients.length ? state : { status: 'ERROR', recipients: NONE, code: 'RECIPIENTS_REQUEST_FAILED' };
/** Asks the server for the list, over the route of a page's reads (`pageRead`). A page that was loaded signed out names no account the route could be told of, and asks the action itself. */
function read(scope: Scope): Promise<SavedRecipientsState> {
  const started = ++generation;
  const promise = (scope === undefined ? pageRead('recipients', listSavedRecipients) : scope === null ? listSavedRecipients(scope) : pageRead('recipients', () => listSavedRecipients(scope), scope)).catch(() => ({ ok: false as const, code: 'RECIPIENTS_REQUEST_FAILED' })).then(result => {
    if (started !== generation) return answered(scope);
    if (inflight?.generation === started) inflight = null;
    readAt = Date.now();
    publish(result.ok ? { status: 'READY', recipients: result.value, code: null, ...proven(scope) } : after(closed(result.code), state));
    return answered(scope);
  });
  inflight = { generation: started, scope, promise };
  return promise;
}
export function loadSavedRecipients(options: { readonly ifStale?: boolean; readonly scope?: string | null | undefined } = {}): Promise<SavedRecipientsState> {
  const { scope } = options, running = joined(scope, () => loadSavedRecipients(options));
  if (running) return running;
  // Signed out or not available on this deployment: nothing to re-read until the session changes (sign-in invalidates the list). The page of an account may be signed in to it again from another tab.
  if (options.ifStale && (state.status === 'SIGNED_OUT' && !scope || state.status === 'UNAVAILABLE')) return Promise.resolve(state);
  if (options.ifStale && (scope === undefined || state.scope === scope) && state.status !== 'IDLE' && state.status !== 'ERROR' && Date.now() - readAt < SAVED_RECIPIENTS_FRESH_MS) return Promise.resolve(state);
  publish({ ...state, status: 'LOADING', code: null, ...answeredNone(state) });
  return read(scope);
}

export async function saveRecipientReference(input: SaveRecipientInput, scope?: string | null): Promise<RecipientOutcome<SavedRecipientView>> {
  const started = generation;
  const result = await saveRecipient(input, scope).catch(() => ({ ok: false as const, code: 'RECIPIENTS_REQUEST_FAILED' }));
  if (!result.ok && 'existing' in result) {
    // Nothing was written: the account already holds this address, and the list shows that record (under its own name).
    changedSince(started, scope, () => upsert(result.existing));
    return { ok: false, code: 'RECIPIENT_EXISTS', existing: result.existing };
  }
  if (!result.ok) return refused(closed(result.code));
  changedSince(started, scope, () => upsert(result.value));
  return { ok: true, value: result.value };
}
export async function renameRecipientReference(id: string, label: string, scope?: string | null): Promise<RecipientOutcome<SavedRecipientView>> {
  const started = generation;
  const result = await renameSavedRecipient(id, label, scope).catch(() => ({ ok: false as const, code: 'RECIPIENTS_REQUEST_FAILED' }));
  // Already gone (removed elsewhere): the list drops it, as a remove does.
  if (!result.ok && result.code === 'RECIPIENT_NOT_FOUND') { changedSince(started, scope, () => state.recipients.filter(recipient => recipient.id !== id)); return { ok: false, code: 'RECIPIENT_NOT_FOUND' }; }
  if (!result.ok) return refused(closed(result.code));
  changedSince(started, scope, () => upsert(result.value));
  return { ok: true, value: result.value };
}
export async function removeRecipientReference(id: string, scope?: string | null): Promise<RecipientOutcome<null>> {
  const started = generation;
  const result = await removeSavedRecipient(id, scope).catch(() => ({ ok: false as const, code: 'RECIPIENTS_REQUEST_FAILED' }));
  // Already gone (removed elsewhere): the list drops it too, and the caller still learns it was not found.
  if (!result.ok && result.code !== 'RECIPIENT_NOT_FOUND') return refused(closed(result.code));
  changedSince(started, scope, () => state.recipients.filter(recipient => recipient.id !== id));
  return result.ok ? { ok: true, value: null } : { ok: false, code: 'RECIPIENT_NOT_FOUND' };
}

/** The name a new address carries while the old record still holds the person's own: "Ana (2)". The first one is always the same, so a repeat finds what it started. */
const spareLabels = (label: string): readonly string[] => {
  const room = SAVED_RECIPIENT_LIMITS.labelMax - 4, base = [...label].reduce((kept, char) => kept.length + char.length <= room ? kept + char : kept, '').trimEnd();
  return [2, 3, 4, 5].map(turn => `${base} (${turn})`);
};
export async function changeRecipientAddress({ id, label, address }: { readonly id: string; readonly label: string; readonly address: string }, scope?: string | null): Promise<RecipientOutcome<SavedRecipientView>> {
  const list = await loadSavedRecipients({ scope });
  if (list.status !== 'READY') return { ok: false, code: list.code ?? 'RECIPIENTS_REQUEST_FAILED' };
  const spares = spareLabels(label), spare = (recipient: SavedRecipient) => spares.some(name => recipientLabelKey(name) === recipientLabelKey(recipient.label));
  const old = list.recipients.find(recipient => recipient.id === id), held = savedRecipientForAddress(address, list.recipients);
  if (held && held.id === id) return { ok: true, value: held };
  // Done by an earlier press whose answer never came.
  if (!old && held && recipientLabelKey(held.label) === recipientLabelKey(label)) return { ok: true, value: held };
  if (!old && !held) return { ok: false, code: 'RECIPIENT_NOT_FOUND' };
  if (held && !spare(held)) return { ok: false, code: 'RECIPIENT_EXISTS', existing: held };
  let next = held;
  if (!next) {
    const free = spares.find(name => !list.recipients.some(recipient => recipientLabelKey(recipient.label) === recipientLabelKey(name)));
    const saved = await saveRecipientReference({ label: free ?? spares[0]!, address }, scope);
    if (!saved.ok) return saved;
    next = saved.value;
  }
  if (old) {
    const removed = await removeRecipientReference(old.id, scope);
    if (!removed.ok && removed.code !== 'RECIPIENT_NOT_FOUND') {
      // An answer that never came may still have removed it, so the list is read before anything is taken back: only while the old record is there does the new one go.
      const now = await loadSavedRecipients({ scope }), left = now.status === 'READY' ? now.recipients.some(recipient => recipient.id === old.id) : null;
      if (left !== false) {
        const back = left ? await removeRecipientReference(next.id, scope) : null;
        return { ok: false, code: removed.code, ...back && (back.ok || back.code === 'RECIPIENT_NOT_FOUND') ? {} : { existing: next } };
      }
    }
  }
  // Renamed since the change was shown: it keeps the name it has now.
  const named = await renameRecipientReference(next.id, old?.label ?? label, scope);
  return named.ok ? named : { ok: false, code: named.code, existing: next };
}

/** The saved recipient whose canonical address is exactly `address` (EVM compared in lower case after the EIP-55 rule; Solana as typed; Bitcoin
 * Bech32 in lower case — an all-upper-case `BC1…` is the same address — and Base58Check as typed). */
export function savedRecipientForAddress<T extends SavedRecipient>(address: string | null | undefined, recipients: readonly T[]): T | null {
  if (!address || !recipients.length) return null;
  const ecosystem = ecosystemOfAddress(address), canonical = ecosystem ? savedRecipientAddress(ecosystem, address) : null;
  return canonical ? recipients.find(recipient => recipient.ecosystem === ecosystem && recipient.address === canonical) ?? null : null;
}
