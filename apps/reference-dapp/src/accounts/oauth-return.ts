// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-PRODUCT-FIX-010 (P01): where Google (and Apple) come back to, and what the page was doing when it left.
 *
 * Privy returns only to an address registered for the app, compared whole: `https://flofi.xyz/login?move=1` is not `https://flofi.xyz/login`, and is refused before Google opens
 * ("Redirect URL is not allowed", reproduced on 2026-12-25). The SDK sends the page's whole address by default, so Google worked only from a bare `/login`. Every OAuth start now
 * names that one address. The mode of the sign-in (a move, a step-up), where it returns to and the address's own query are kept in this tab and restored when it comes back; a link
 * started in Sign-in methods is sent on to that page with the provider's answer.
 *
 * Nothing here is authority: the server checks the move intent, the session and the return path itself (`privySignIn`). No token, code or identity is kept.
 */
export const SIGN_IN_PAGE = '/login';
export const LINK_PAGE = '/account/sign-in-methods';
/** The one address registered at Privy for OAuth returns. */
export const oauthReturnUrl = (origin: string) => `${origin}${SIGN_IN_PAGE}`;

type Tab = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
export type KeptSignIn = { readonly search: string; readonly mode: 'reauth' | 'move' | null; readonly returnTo: string };
const KEY = 'flofi.sign-in-return', OAUTH = 'privy_oauth_';
/** As long as the move a sign-in may belong to (`ACCOUNT_MOVE_MS`). */
const KEPT_MS = 15 * 60_000;

/** Before leaving for the provider. A tab that cannot keep it does not leave: the return would sign in to something the person did not ask for. */
export function keepSignIn(tab: Tab, from: KeptSignIn, now = Date.now()): void {
  const query = new URLSearchParams(from.search);
  for (const key of [...query.keys()]) if (key === 'error' || key.startsWith(OAUTH)) query.delete(key);
  try { tab.setItem(KEY, JSON.stringify({ search: query.size ? `?${query}` : '', mode: from.mode, returnTo: from.returnTo, at: now })); }
  catch { throw new Error('PRIVY_UNAVAILABLE'); }
}
/**
 * Back from the provider (`search`: the address's query then): what the page was doing, its query completed with the provider's answer. Read once. Null: this tab kept nothing (an ordinary
 * sign-in, as before). LOST: it kept something that is too old or not readable, so what the return was for is unknown: a step-up or a move never falls through to an ordinary sign-in.
 */
export function takeSignIn(tab: Tab, search: string, now = Date.now()): KeptSignIn | 'LOST' | null {
  let kept: { readonly search?: unknown; readonly mode?: unknown; readonly returnTo?: unknown; readonly at?: unknown } | null, written: string | null;
  try { written = tab.getItem(KEY); tab.removeItem(KEY); } catch { return null; }
  if (written === null) return null;
  try { kept = JSON.parse(written) as typeof kept; } catch { return 'LOST'; }
  if (!kept || typeof kept.search !== 'string' || typeof kept.at !== 'number' || now - kept.at > KEPT_MS || now < kept.at) return 'LOST';
  const { mode, returnTo } = kept;
  if ((mode !== null && mode !== 'move' && mode !== 'reauth') || typeof returnTo !== 'string' || !/^\/(?!\/)/.test(returnTo)) return 'LOST';
  return { search: `?${[kept.search.replace(/^\?/, ''), answerOf(search)].filter(Boolean).join('&')}`, mode, returnTo };
}
/** The provider's answer alone, from a return's query. */
function answerOf(search: string): string {
  const answer = new URLSearchParams();
  for (const [key, value] of new URLSearchParams(search)) if (key.startsWith(OAUTH)) answer.append(key, value);
  return answer.toString();
}
/** Where a link's return goes on from the sign-in page; null when the address carries no answer or no link of this tab waits for one (`waiting`). */
export function linkReturnAddress(search: string, waiting: boolean): string | null {
  const answer = answerOf(search);
  return waiting && answer ? `${LINK_PAGE}?${answer}` : null;
}

const LINK_MARKER = 'flofi.privy-link';
/** The Privy user FloFi checked before a link left for the provider: only that user's return is completed. */
export function readLinkMarker(): string | null {
  try { const value = JSON.parse(sessionStorage.getItem(LINK_MARKER) ?? 'null') as { did?: unknown } | null; return typeof value?.did === 'string' ? value.did : null; }
  catch { return null; }
}
export function writeLinkMarker(did: string): void {
  try { sessionStorage.setItem(LINK_MARKER, JSON.stringify({ did })); } catch { throw new Error('PRIVY_UNAVAILABLE'); }
}
export function clearLinkMarker(): void { try { sessionStorage.removeItem(LINK_MARKER); } catch { /* nothing to clear */ } }
