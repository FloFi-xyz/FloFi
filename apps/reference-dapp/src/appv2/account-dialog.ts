// SPDX-License-Identifier: AGPL-3.0-only
'use client';
import { useSyncExternalStore } from 'react';

/**
 * APPV2 — which section of "Minha conta" is open, if any. Presentation state only, kept for the page visit: the wallet menu opens it, and so
 * does anything in V2 that leads to one of its sections (the way to the execution history, for one).
 */
export type AccountSection = 'general' | 'account' | 'wallets' | 'history' | 'passkeys' | 'notifications' | 'support' | 'privacy';
let section: AccountSection | null = null;
/** APPV2 (FRONTEND-UX-6f): the control that had focus when Minha conta opened (what opened it: the Portfolio's link, a wallet menu item). */
let opener: HTMLElement | null = null;
const listeners = new Set<() => void>();
const publish = (next: AccountSection | null) => { if (section === next) return; section = next; for (const listener of listeners) listener(); };
export const openAccount = (next: AccountSection) => {
  if (section === null && typeof document !== 'undefined') opener = document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : null;
  publish(next);
};
export const closeAccount = () => publish(null);
/**
 * APPV2 (FRONTEND-UX-6f): Minha conta was closed by the person: focus returns to what opened it, or to `fallback` (the wallet menu's button)
 * when that is gone (a menu item). Once the modal dialog has gone (while it is open, the page behind it takes no focus); focus the person
 * moved elsewhere meanwhile is left where it is.
 */
export function returnFromAccount(fallback: HTMLElement | null) {
  const back = opener?.isConnected ? opener : fallback;
  opener = null;
  requestAnimationFrame(() => {
    const active = document.activeElement;
    if (active && active !== document.body && active.isConnected) return;
    back?.focus({ preventScroll: true });
  });
}
export function useAccountSection(): AccountSection | null {
  return useSyncExternalStore(listener => { listeners.add(listener); return () => { listeners.delete(listener); }; }, () => section, () => null);
}
