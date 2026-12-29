// SPDX-License-Identifier: AGPL-3.0-only
import type { ReactNode } from 'react';

/** The prototype's line icons: 24px grid, round caps, drawn in the current color. Decorative: the control that holds one carries the name. */
export const Icon = ({ children, size = 18, stroke = 1.8 }: { children: ReactNode; size?: number; stroke?: number }) =>
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={stroke} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">{children}</svg>;

export const paths = {
  flask: <path d="M9 3h6m-5 0v6L4 18a2 2 0 0 0 2 3h12a2 2 0 0 0 2-3l-6-9V3M7 14h10"/>,
  plus: <path d="M12 5v14M5 12h14"/>,
  close: <path d="M6 6l12 12M18 6 6 18"/>,
  menu: <path d="M4 6h16M4 12h16M4 18h16"/>,
  sidebar: <><rect x="3" y="4" width="18" height="16" rx="3"/><path d="M9 4v16"/></>,
  send: <path d="M12 19V5M6 11l6-6 6 6"/>,
  copy: <><rect x="8" y="8" width="12" height="12" rx="2.5"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/></>,
  // BUILD-CLOAK-AUTHORIZATION-HOTFIX-001 (P03): a QR code (three finder squares and a few modules), for "show the QR" controls.
  qr: <><rect x="4" y="4" width="6" height="6" rx="1"/><rect x="14" y="4" width="6" height="6" rx="1"/><rect x="4" y="14" width="6" height="6" rx="1"/><path d="M14 14h2v2h-2zM18 18h2v2h-2zM14 18h.01M18 14h2"/></>,
  check: <path d="M5 12.5l4.5 4.5L19 7.5"/>,
  updown: <path d="m7 10 5-5 5 5M7 14l5 5 5-5"/>,
  wallet: <><rect x="3" y="6" width="18" height="13" rx="3"/><path d="M3 10h18M16 14.5h2"/></>,
  workflows: <><circle cx="6" cy="6" r="2.5"/><circle cx="18" cy="18" r="2.5"/><path d="M8.5 6H14a3 3 0 0 1 3 3v6.5"/></>,
  automations: <><circle cx="12" cy="13" r="7.5"/><path d="M12 9v4l2.5 2M9 2.5h6"/></>,
  agents: <><rect x="4" y="8" width="16" height="11" rx="3"/><path d="M12 4v4M9 13h.01M15 13h.01"/></>,
  portfolio: <path d="M4 19V5M4 19h16M8 15l4-4 3 3 5-6"/>,
  search: <><circle cx="11" cy="11" r="6.5"/><path d="m20 20-4-4"/></>,
  refresh: <><path d="M20 11a8 8 0 0 0-14.5-4.5L4 8"/><path d="M4 4v4h4"/><path d="M4 13a8 8 0 0 0 14.5 4.5L20 16"/><path d="M20 20v-4h-4"/></>,
  chevron: <path d="m9 6 6 6-6 6"/>,
  down: <path d="m6 9 6 6 6-6"/>,
  // Build 14: an external page (opens in a new tab).
  external: <path d="M14 4h6v6M20 4l-9 9M18 14v4a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4"/>,
  route: <><circle cx="6" cy="19" r="2"/><circle cx="18" cy="5" r="2"/><path d="M8 19h7.5a3.5 3.5 0 0 0 0-7h-7a3.5 3.5 0 0 1 0-7H16"/></>,
  percent: <><path d="M19 5 5 19"/><circle cx="7" cy="7" r="2.5"/><circle cx="17" cy="17" r="2.5"/></>,
  grid: <><rect x="4" y="4" width="6.5" height="6.5" rx="1.5"/><rect x="13.5" y="4" width="6.5" height="6.5" rx="1.5"/><rect x="4" y="13.5" width="6.5" height="6.5" rx="1.5"/><rect x="13.5" y="13.5" width="6.5" height="6.5" rx="1.5"/></>,
  sun: <><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M2 12h2M20 12h2M5 5l1.5 1.5M17.5 17.5 19 19M5 19l1.5-1.5M17.5 6.5 19 5"/></>,
  moon: <path d="M20 14.5A8 8 0 0 1 9.5 4 8 8 0 1 0 20 14.5Z"/>,
  mail: <><rect x="3" y="5" width="18" height="14" rx="3"/><path d="m4 8 8 5.5L20 8"/></>,
  canvas: <><rect x="3" y="4" width="18" height="16" rx="3"/><path d="M14 4v16"/></>,
  undo: <><path d="m10 8-4 4 4 4"/><path d="M6 12h9a5 5 0 0 1 0 10"/></>,
  redo: <><path d="m14 8 4 4-4 4"/><path d="M18 12H9a5 5 0 0 0 0 10"/></>,
  more: <path d="M5 12h.01M12 12h.01M19 12h.01" strokeWidth="2.6"/>,
  pencil: <path d="M4 20h4L19 9l-4-4L4 16v4Z"/>,
  pin: <><path d="M9 4h6l-1 6 3 3v2H7v-2l3-3-1-6Z"/><path d="M12 15v5"/></>,
  trash: <path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13"/>,
  // BUILD-FLOFI-UX-POLISH-001 (P05): the private workflow (Cloak) — an original ghost in the library's stroke: rounded head, wavy hem, two eyes.
  ghost: <><path d="M5.5 21V11a6.5 6.5 0 0 1 13 0v10l-2.17-2-2.16 2L12 19l-2.17 2-2.16-2Z"/><circle cx="9.6" cy="11.2" r="1.25" fill="currentColor" stroke="none"/><circle cx="14.4" cy="11.2" r="1.25" fill="currentColor" stroke="none"/></>,
} as const;

/** The FloFi droplet of the approved boards (an empty state's mark), in the page's own ink and paper so it reads in both themes. Decorative. */
export const Droplet = () => <svg viewBox="0 0 400 400" width="72" height="72" aria-hidden="true" focusable="false">
  <path fill="var(--v2-paper)" stroke="var(--v2-ink)" strokeWidth="10" strokeLinejoin="round" d="M200 55 C238 128 292 180 292 248 a92 92 0 0 1 -184 0 C108 180 162 128 200 55 Z"/>
  <rect x="166" y="222" width="12" height="30" rx="6" fill="var(--v2-ink)"/><rect x="222" y="222" width="12" height="30" rx="6" fill="var(--v2-ink)"/>
  <path fill="var(--v2-ink)" d="M188 264 h24 a12 12 0 0 1 -24 0 Z"/>
</svg>;
