// SPDX-License-Identifier: AGPL-3.0-only
'use client';
import { useEffect, useState } from 'react';
import { useLocale } from '../i18n/locale';
import { acquisition, grantCookie } from '../domain/cookie-choice';
import { cookieChoiceCookie, cookieChoiceFromCookies, cookieNoticeShownOn, type CookieChoice } from '../domain/cookie-choice';
import styles from './cookie-notice.module.css';

export function ChangeCookies({ label }: { label: string }) {
  return <button type="button" onClick={() => window.dispatchEvent(new Event('flofi-cookie-settings'))}>{label}</button>;
}

// Send only approved campaign vocabulary to our own server. Never forward a URL or arbitrary text.
async function observe(visit = true) {
  const path = location.pathname;
  if (!cookieNoticeShownOn(path) || path.startsWith('/admin') || document.hidden ||
      cookieChoiceFromCookies(document.cookie) !== 'ACCEPTED') return;
  const query = new URLSearchParams(location.search);
  const campaign = acquisition(query, document.referrer);
  await fetch('/api/analytics', { method: 'POST', credentials: 'same-origin', referrerPolicy: 'origin',
    headers: { 'x-flofi-visit': visit ? '1' : '0', 'x-flofi-acquisition': JSON.stringify(campaign) }, signal: AbortSignal.timeout(4500) });
}

export function CookieNotice() {
  const { t: tr } = useLocale();
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const settings = () => setOpen(true);
    let last = 0;
    const sync = () => {
      if (document.hidden || Date.now() - last < 10000) return;
      const visit = last === 0;
      last = Date.now();
      void observe(visit).catch(() => undefined);
    };
    if (cookieNoticeShownOn(location.pathname) && cookieChoiceFromCookies(document.cookie) === null) settings();
    sync();
    const timer = window.setInterval(() => { if (location.pathname === '/app') sync(); }, 90000);
    window.addEventListener('flofi-cookie-settings', settings);
    document.addEventListener('visibilitychange', sync);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('flofi-cookie-settings', settings);
      document.removeEventListener('visibilitychange', sync);
    };
  }, []);
  if (!open) return null;
  const choose = (choice: CookieChoice) => {
    try {
      const secure = location.protocol === 'https:';
      document.cookie = cookieChoiceCookie(choice, secure);
      document.cookie = grantCookie(secure, choice === 'ACCEPTED' ? crypto.randomUUID() : null);
      if (choice === 'ACCEPTED') void observe().catch(() => undefined);
      else void fetch('/api/analytics', { method: 'DELETE', referrerPolicy: 'origin' }).catch(() => undefined);
    } catch { /* Cookies blocked: this visit only. */ }
    setOpen(false);
  };
  return <aside className={styles.notice} role="region" aria-label={tr('Cookie preferences')} data-cookie-notice="open">
    <p className={styles.text}>{tr('We use essential cookies to keep you signed in and remember your language. Accept all to enable optional PostHog analytics linking visits and sign-in to workflow stages. Change this in the Cookie Policy. We never use advertising cookies.')}{' '}
      <span className={styles.links}><a className={styles.link} href="/privacy">{tr('Privacy Policy')}</a>{' · '}
        <a className={styles.link} href="/privacy#privacy-10">{tr('Cookie Policy')}</a></span></p>
    <div className={styles.actions}>
      <button type="button" className={styles.button} onClick={() => choose('REJECTED')}>{tr('Reject all')}</button>
      <button type="button" className={styles.button} onClick={() => choose('ACCEPTED')}>{tr('Accept all')}</button>
    </div>
  </aside>;
}
