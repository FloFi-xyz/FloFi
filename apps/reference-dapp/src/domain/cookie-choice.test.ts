// SPDX-License-Identifier: AGPL-3.0-only
/** BUILD-FLOFI-COPILOT-PRESENTATION-001: the cookie notice's answer, kept in a first-party cookie (versioned, a year, whole site, Lax). */
import { describe, expect, it } from 'vitest';
import { COOKIE_CHOICE_COOKIE, cookieChoiceCookie, cookieChoiceFromCookies, cookieNoticeShownOn, parseCookieChoice } from './cookie-choice';

describe('BUILD-FLOFI-COPILOT-PRESENTATION-001: cookie notice answer', () => {
  it('writes either answer for a year on the whole site, Secure over HTTPS', () => {
    expect(cookieChoiceCookie('REJECTED', true)).toBe(`${COOKIE_CHOICE_COOKIE}=1.REJECTED; Path=/; Max-Age=31536000; SameSite=Lax; Secure`);
    expect(cookieChoiceCookie('ACCEPTED', false)).toBe(`${COOKIE_CHOICE_COOKIE}=1.ACCEPTED; Path=/; Max-Age=31536000; SameSite=Lax`);
  });
  it('reads the current version only; anything else asks again', () => {
    expect(cookieChoiceFromCookies(`flofi_language=PT; ${COOKIE_CHOICE_COOKIE}=1.ACCEPTED; x=y`)).toBe('ACCEPTED');
    expect(cookieChoiceFromCookies(`${COOKIE_CHOICE_COOKIE}=1.REJECTED`)).toBe('REJECTED');
    expect(parseCookieChoice('2.ACCEPTED')).toBeNull();
    expect(parseCookieChoice('1.MAYBE')).toBeNull();
    expect(cookieChoiceFromCookies('')).toBeNull();
    expect(cookieChoiceFromCookies(null)).toBeNull();
  });
  it('is shown on every page except the card entry frame, FloFi Wallet\'s origin and the approval pages', () => {
    expect(cookieNoticeShownOn('/')).toBe(true);
    expect(cookieNoticeShownOn('/app')).toBe(true);
    expect(cookieNoticeShownOn(null)).toBe(true);
    expect(cookieNoticeShownOn('/card-entry')).toBe(false);
    expect(cookieNoticeShownOn('/wallet')).toBe(false);
    expect(cookieNoticeShownOn('/wallet/send')).toBe(false);
    expect(cookieNoticeShownOn('/mcp/approve')).toBe(false);
    expect(cookieNoticeShownOn('/approve')).toBe(false);
    expect(cookieNoticeShownOn('/approved')).toBe(true);
    expect(cookieNoticeShownOn('/wallets')).toBe(true);
  });
});
