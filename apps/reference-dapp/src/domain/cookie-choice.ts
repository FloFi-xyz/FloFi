// SPDX-License-Identifier: AGPL-3.0-only
/** V1 never authorized analytics. V2 preferences confer no financial authority. */
export const COOKIE_CHOICE_COOKIE = 'flofi_cookie_choice';
export const COOKIE_CHOICE_VERSION = 2;
export type CookieChoice = 'ACCEPTED' | 'REJECTED';
/** Either answer is kept for a year. */
const MAX_AGE_SECONDS = 365 * 24 * 60 * 60;

/** The answer recorded for the current notice version, or null (never answered, an older version, or anything malformed). */
export function parseCookieChoice(value: string | null | undefined): CookieChoice | null {
  const match = /^(\d{1,4})\.(ACCEPTED|REJECTED)$/.exec(value ?? '');
  return match && match[1] === String(COOKIE_CHOICE_VERSION) ? match[2] as CookieChoice : null;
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

export const grantName = (secure: boolean) => secure ? '__Host-flofi_measure' : 'flofi_measure';
export const grantCookie = (secure: boolean, value: string | null) =>
  `${grantName(secure)}=${value ?? ''}; Path=/; Max-Age=${value ? MAX_AGE_SECONDS : 0}; SameSite=Strict${secure ? '; Secure' : ''}`;

const vocabulary = {
  utm_source: ['x', 'twitter', 'linkedin', 'partner', 'partners', 'direct', 'google', 'telegram', 'discord', 'other'],
  utm_medium: ['social', 'organic', 'referral', 'email', 'paid', 'cpc', 'partner'],
  utm_campaign: ['launch', 'flight', 'community', 'education', 'partners'],
  utm_content: ['post', 'video', 'profile', 'bio', 'article', 'newsletter'],
  utm_term: ['defi', 'swap', 'bridge', 'automation', 'payments'],
};
export function acquisition(query: URLSearchParams, referrer: string) {
  const utm: Record<string, string> = {};
  for (const [key, values] of Object.entries(vocabulary)) {
    const value = query.get(key)?.toLowerCase();
    if (value && values.includes(value) && query.getAll(key).length === 1) utm[key] = value;
  }
  let host = '';
  try { if (referrer) host = new URL(referrer).hostname; } catch { host = 'unknown'; }
  const origin = utm.utm_source;
  const source = origin === 'x' || origin === 'twitter' ? 'X' : origin === 'linkedin' ? 'LinkedIn' :
    origin === 'partners' || origin === 'partner' ? 'Partners' : origin === 'direct' ? 'Direct' : origin ? 'Other' :
    query.has('utm_source') ? 'Unknown' : /(^|\.)(x\.com|twitter\.com|t\.co)$/.test(host) ? 'X' :
    /(^|\.)linkedin\.com$/.test(host) ? 'LinkedIn' : host === 'unknown' ? 'Unknown' : host ? 'Other' :
    Object.keys(utm).length ? 'Unknown' : 'Direct';
  return { source, ...utm };
}
