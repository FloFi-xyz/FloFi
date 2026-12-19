// SPDX-License-Identifier: AGPL-3.0-only
'use client';
/**
 * P0 hotfix (Flight transition): FloFi's branded full-screen state between the Flight pages and the product, so entering FloFi never
 * shows a half-styled page and never jumps abruptly.
 * `FlightTransition`: "Checking your boarding…" while /board checks the campaign, kept on screen until the next document replaces it.
 */
import { useEffect, useRef, type ReactNode } from 'react';
import styles from './flight-transition.module.css';

function Logo() {
  return <img className={styles.logo} src="/brand/flight/flofi-logo-on-blue.svg" alt="FloFi"/>;
}

/** The busy state: the message is a status (announced); `focus` moves focus to it when it appears after the person's own action. */
export function FlightTransition({ message, focus = false, fade = false }: { message: ReactNode; focus?: boolean; fade?: boolean }) {
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => { if (focus) root.current?.focus(); }, [focus]);
  return <div ref={root} className={`${styles.screen}${fade ? ` ${styles.fadeIn}` : ''}`} role="status" aria-busy="true" tabIndex={-1} data-flight-transition="">
    <Logo/>
    {message ? <p className={styles.message}>{message}</p> : null}
    <span className={styles.dots} aria-hidden="true"><span/><span/><span/></span>
  </div>;
}
