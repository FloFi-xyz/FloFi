// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-COPILOT-PRESENTATION-001: the visitor's answer to the compact cookie notice (`components/cookie-notice.tsx`), kept in this first-party
 * cookie (as the Privacy & Memory notice keeps its answer, `privacy-notice.ts`) so the server renders the same page the browser keeps (no flash)
 * and the notice does not reappear; a new notice version asks again. FloFi's own cookies are the ones it needs (session, language, these answers)
 * and none is for advertising or optional: today "Accept all" enables nothing. It is not consent to memory or learning (the Privacy & Memory
 * notice has its own answer), nor to the deployment's journey telemetry (an operator setting that uses no cookie).
 * Before any optional cookie or measurement relies on this answer: raise `COOKIE_CHOICE_VERSION` (a version-1 ACCEPTED was given for nothing
 * described, so it is never consent), describe the cookie in the Privacy Policy's Cookies section, and add a lasting way to change the choice.
 * Presentation and preference only: the cookie is never authority for any workflow, approval, signature or funds.
 */
export const COOKIE_CHOICE_COOKIE = 'flofi_cookie_choice';
export const COOKIE_CHOICE_VERSION = 1;
export type CookieChoice = 'ACCEPTED' | 'REJECTED';
/** Either answer is kept for a year. */
const MAX_AGE_SECONDS = 365 * 24 * 60 * 60;

/** The answer recorded for the current notice version, or null (never answered, an older version, or anything malformed). */
export function parseCookieChoice(value: string | null | undefined): CookieChoice | null {
  const match = /^(\d{1,4})\.(ACCEPTED|REJECTED)$/.exec(value ?? '');
  return match && Number(match[1]) === COOKIE_CHOICE_VERSION ? match[2] as CookieChoice : null;
}
/** The `document.cookie` assignment recording an answer: host-only, whole site, Lax; Secure over HTTPS. */
export function cookieChoiceCookie(choice: CookieChoice, secure: boolean): string {
  return `${COOKIE_CHOICE_COOKIE}=${COOKIE_CHOICE_VERSION}.${choice}; Path=/; Max-Age=${MAX_AGE_SECONDS}; SameSite=Lax${secure ? '; Secure' : ''}`;
}
/** The answer in a `Cookie` header or `document.cookie` string, or null. */
export function cookieChoiceFromCookies(cookies: string | null | undefined): CookieChoice | null {
  for (const part of (cookies ?? '').split(';')) {
    const [name, ...value] = part.trim().split('=');
    if (name === COOKIE_CHOICE_COOKIE) return parseCookieChoice(value.join('='));
  }
  return null;
}
/**
 * Where the notice is never shown: the card origin's only page (`/card-entry`), FloFi Wallet's own origin (`/wallet…`, which serves nothing else,
 * so the policy links would not open there), the MCP approval page that assistants embed in a frame (`/mcp/approve`: a cross-site frame keeps no
 * Lax cookie and may not open FloFi's pages), and the owner's approval page (`/approve`: nothing covers its controls while the owner signs).
 */
export const cookieNoticeShownOn = (pathname: string | null | undefined): boolean => !/^\/(?:card-entry|wallet|mcp\/approve|approve)(?:\/|$)/.test(pathname ?? '');
