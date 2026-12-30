// SPDX-License-Identifier: AGPL-3.0-only
/** BUILD-FLOFI-COPILOT-PRESENTATION-001: the cookie notice's answer, kept in a first-party cookie (versioned, a year, whole site, Lax). */
import { describe, expect, it } from 'vitest';
import { acquisition, COOKIE_CHOICE_COOKIE, cookieChoiceCookie, cookieChoiceFromCookies, cookieNoticeShownOn, parseCookieChoice } from './cookie-choice';

describe('BUILD-FLOFI-COPILOT-PRESENTATION-001: cookie notice answer', () => {
  it('writes either answer for a year on the whole site, Secure over HTTPS', () => {
    expect(cookieChoiceCookie('REJECTED', true)).toBe(`${COOKIE_CHOICE_COOKIE}=2.REJECTED; Path=/; Max-Age=31536000; SameSite=Lax; Secure`);
    expect(cookieChoiceCookie('ACCEPTED', false)).toBe(`${COOKIE_CHOICE_COOKIE}=2.ACCEPTED; Path=/; Max-Age=31536000; SameSite=Lax`);
  });
  it('reads the current version only; anything else asks again', () => {
    expect(cookieChoiceFromCookies(`flofi_language=PT; ${COOKIE_CHOICE_COOKIE}=2.ACCEPTED; x=y`)).toBe('ACCEPTED');
    expect(cookieChoiceFromCookies(`${COOKIE_CHOICE_COOKIE}=2.REJECTED`)).toBe('REJECTED');
    expect(parseCookieChoice('1.ACCEPTED')).toBeNull();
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

it('KAN-155: names Instagram, LCC, WhatsApp and LinkedIn from their links and referrers, and never guesses', () => {
  const link = (query: string, referrer = '') => acquisition(new URLSearchParams(query), referrer).source;
  expect(['instagram', 'ig', 'lcc', 'whatsapp', 'linkedin'].map(source => link('utm_source=' + source))).toEqual(['Instagram', 'Instagram', 'LCC', 'WhatsApp', 'LinkedIn']);
  expect(['https://l.instagram.com/', 'https://www.instagram.com/', 'https://lnkd.in/x', 'https://www.linkedin.com/feed', 'https://web.whatsapp.com/', 'https://wa.me/1'].map(from => link('', from)))
    .toEqual(['Instagram', 'Instagram', 'LinkedIn', 'LinkedIn', 'WhatsApp', 'WhatsApp']);
  expect(['com.linkedin.android', 'com.instagram.android', 'com.whatsapp'].map(app => link('', `android-app://${app}/`))).toEqual(['LinkedIn', 'Instagram', 'WhatsApp']);
  // The temporary links say "other": what they were for is not in them.
  expect(link('utm_source=other&utm_medium=social', 'https://l.instagram.com/')).toBe('Other');
  expect(link('utm_source=lcc.example')).toBe('Unknown');
  expect(link('', 'https://notinstagram.com/')).toBe('Other');
});
