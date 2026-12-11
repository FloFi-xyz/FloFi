// SPDX-License-Identifier: AGPL-3.0-only
'use client';
/**
 * BUILD-FLOFI-COPILOT-PRESENTATION-001: the compact cookie notice. A small card at the bottom right, shown until the visitor chooses "Reject all" or
 * "Accept all"; the answer is kept in a first-party cookie (`domain/cookie-choice.ts`) and the notice is not shown again. Its links go to the
 * existing Privacy Policy and that policy's Cookies section. No backdrop, no modal, no banner across the page: the page stays usable behind it.
 * The server does not render it for a visitor who already answered; the browser checks again after loading (a page served from a cache).
 */
import { useEffect, useState } from 'react';
import { useLocale } from '../i18n/locale';
import { cookieChoiceCookie, cookieChoiceFromCookies, cookieNoticeShownOn, type CookieChoice } from '../domain/cookie-choice';
import styles from './cookie-notice.module.css';

export function CookieNotice() {
  const { t: tr } = useLocale();
  const [open, setOpen] = useState(false);
  useEffect(() => { if (cookieNoticeShownOn(window.location.pathname) && cookieChoiceFromCookies(document.cookie) === null) setOpen(true); }, []);
  if (!open) return null;
  const choose = (choice: CookieChoice) => {
    try { document.cookie = cookieChoiceCookie(choice, window.location.protocol === 'https:'); } catch { /* Cookies blocked: this visit only. */ }
    setOpen(false);
  };
  return <aside className={styles.notice} role="region" aria-label={tr('Cookie preferences')} data-cookie-notice="open">
    <p className={styles.text}>{tr('We use essential cookies to keep FloFi working. With your consent, we may also measure how it is used. We never use advertising cookies.')}{' '}
      <span className={styles.links}><a className={styles.link} href="/privacy">{tr('Privacy Policy')}</a>{' · '}
        <a className={styles.link} href="/privacy#privacy-10">{tr('Cookie Policy')}</a></span></p>
    <div className={styles.actions}>
      <button type="button" className={styles.button} onClick={() => choose('REJECTED')}>{tr('Reject all')}</button>
      <button type="button" className={`${styles.button} ${styles.accept}`} onClick={() => choose('ACCEPTED')}>{tr('Accept all')}</button>
    </div>
  </aside>;
}
