// SPDX-License-Identifier: AGPL-3.0-only
'use client';
import { useSyncExternalStore } from 'react';

/**
 * APPV2: the sidebar's two presentation choices — collapsed to its rail, and its width — for this visit. Kept outside the shell component
 * because the existing shell mounts its pages on different branches (the choice must outlive those remounts). Nothing is written to storage.
 */
export const SIDEBAR = Object.freeze({ min: 220, max: 420, initial: 264, rail: 68, /** Dragged narrower than this, the sidebar collapses. */ collapseBelow: 150, step: 16 });
export type SidebarState = { readonly collapsed: boolean; readonly width: number };

let state: SidebarState = { collapsed: false, width: SIDEBAR.initial };
const INITIAL = state;
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
function set(next: SidebarState) {
  if (next.collapsed === state.collapsed && next.width === state.width) return;
  state = next;
  for (const listener of listeners) listener();
}
export const clampSidebarWidth = (width: number) => Math.round(Math.min(SIDEBAR.max, Math.max(SIDEBAR.min, width)));
export const setSidebarCollapsed = (collapsed: boolean) => set({ ...state, collapsed });
export const setSidebarWidth = (width: number) => set({ collapsed: false, width: clampSidebarWidth(width) });
/** A drag to `width` (the pointer's distance from the sidebar's left edge): narrower than the threshold collapses, wider resizes. */
export function dragSidebarTo(width: number) {
  if (width < SIDEBAR.collapseBelow) set({ ...state, collapsed: true }); else setSidebarWidth(width);
}
export const useSidebarState = () => useSyncExternalStore(subscribe, () => state, () => INITIAL);
/**
 * APPV2 (FRONTEND-UX-2): Escape belongs to the layer on top. While a V2 layer opened over the phone-width drawer is open (the wallet menu or
 * Minha conta: `data-appv2-layer`), or when the key comes from inside an open dialog, that layer takes it and the drawer stays open.
 */
export function drawerLeavesEscape(target: EventTarget | null, root: Pick<ParentNode, 'querySelector'> = document): boolean {
  const element = target && typeof (target as Element).closest === 'function' ? target as Element : null;
  return root.querySelector('[data-appv2-layer]') !== null || element?.closest('dialog[open]') != null;
}
