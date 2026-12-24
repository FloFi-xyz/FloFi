// SPDX-License-Identifier: AGPL-3.0-only
'use client';
/**
 * How V2 waits for a read (owner request of 2026-12-23): in the background. A page draws what it knows, and the answer comes in once, in its place. The words of a wait are there for
 * a screen reader from the start, and are drawn only when the wait is long enough for a person to wonder. Presentation only: what is read, and when, is each page's own.
 */
import { useEffect, useState, type ReactNode } from 'react';
import page from './page.module.css';

/** A wait longer than this is said on screen. */
export const SLOW_MS = 4_000;
/** Whether `waiting` has lasted long enough to be said. Each wait counts from its own start. */
export function useSlow(waiting = true): boolean {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    if (!waiting) return;
    const timer = setTimeout(() => setSlow(true), SLOW_MS);
    return () => { clearTimeout(timer); setSlow(false); };
  }, [waiting]);
  return waiting && slow;
}
/** The room of a text that is not known yet: as much as `like` takes here, at any width. It is laid out, never drawn and never read, so what comes in its place moves nothing below it. */
export const Room = ({ like }: { readonly like: string }) => <span className={page.room} data-room={like} aria-hidden="true"/>;
/** The words of a wait inside a box that stays: one empty line until they are drawn, or the room of `like`, so the answer that takes their place moves nothing. */
export function Waiting({ children, like }: { children: ReactNode; like?: string | undefined }) {
  const slow = useSlow();
  if (like !== undefined) return <span className={page.hold}><span className={slow ? undefined : page.srOnly}>{children}</span><Room like={like}/></span>;
  return slow ? <>{children}</> : <><span className={page.srOnly}>{children}</span><span aria-hidden="true">{'\u00a0'}</span></>;
}
/** The words of a wait for which the page keeps no box: nothing on screen until they are drawn as `className`. */
export function WaitingLine({ children, className }: { children: ReactNode; className?: string | undefined }) {
  return <p className={useSlow() ? className : page.srOnly} role="status">{children}</p>;
}
