// SPDX-License-Identifier: AGPL-3.0-only
'use client';
import { useSyncExternalStore } from 'react';

/**
 * APPV2 — which section of "Minha conta" is open, if any. Presentation state only, kept for the page visit: the wallet menu opens it, and so
 * does anything in V2 that leads to one of its sections (the way to the execution history, for one).
 */
export type AccountSection = 'general' | 'account' | 'wallets' | 'history' | 'passkeys' | 'notifications' | 'support' | 'privacy';
let section: AccountSection | null = null;
const listeners = new Set<() => void>();
const publish = (next: AccountSection | null) => { if (section === next) return; section = next; for (const listener of listeners) listener(); };
export const openAccount = (next: AccountSection) => publish(next);
export const closeAccount = () => publish(null);
export function useAccountSection(): AccountSection | null {
  return useSyncExternalStore(listener => { listeners.add(listener); return () => { listeners.delete(listener); }; }, () => section, () => null);
}
