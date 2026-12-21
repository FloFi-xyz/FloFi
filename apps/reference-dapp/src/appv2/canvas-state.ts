// SPDX-License-Identifier: AGPL-3.0-only
'use client';
import type { CloakSeed } from '../domain/cloak-intent';
import { createContext, useSyncExternalStore } from 'react';
import { flushSync } from 'react-dom';

/**
 * APPV2: whether the Canvas is shown beside the conversation, for this visit. Presentation only: the Canvas, its cards and the conversation
 * stay mounted either way, so opening or closing it changes nothing of the workflow. Kept outside the shell component because the existing
 * shell mounts its pages on different branches (the choice must outlive those remounts). Nothing is written to storage.
 *
 * `repeat` is the saved plan a person asked to repeat, between its restore and the press of the footer's own Simulate (see `editor.tsx`).
 */
export type CanvasState = { readonly open: boolean; readonly repeat: string | null;
  /** Beside the Canvas: the conversation column's width, and whether it is collapsed (the Canvas then takes the whole workspace). */
  readonly chatWidth: number; readonly chatCollapsed: boolean };
/** The conversation column beside the Canvas: the board's width, the range a drag or the keyboard gives it, and where a drag collapses it. */
export const CHAT = Object.freeze({ min: 280, max: 560, initial: 320, collapseBelow: 180, step: 16 });

let state: CanvasState = { open: false, repeat: null, chatWidth: CHAT.initial, chatCollapsed: false };
const INITIAL = state;
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
function set(next: CanvasState) {
  if (next.open === state.open && next.repeat === state.repeat && next.chatWidth === state.chatWidth && next.chatCollapsed === state.chatCollapsed) return;
  state = next;
  for (const listener of listeners) listener();
}
export const openCanvas = () => set({ ...state, open: true });
/** Closing the Canvas returns to the conversation: the next time the Canvas opens, the conversation is beside it again, at the width it had. */
export const closeCanvas = () => set({ ...state, open: false, chatCollapsed: false });
export const clampChatWidth = (width: number) => Math.round(Math.min(CHAT.max, Math.max(CHAT.min, width)));
/** Collapsing keeps the width, so reopening restores it. */
export const setChatCollapsed = (chatCollapsed: boolean) => set({ ...state, chatCollapsed });
export const setChatWidth = (width: number) => set({ ...state, chatCollapsed: false, chatWidth: clampChatWidth(width) });
/**
 * A drag to `width` (the pointer's distance from the column's left edge): narrower than the threshold collapses, wider resizes. A drag that ends
 * collapsed keeps the width the column had when the drag began (`from`), so reopening restores that width, not the narrowest the drag passed.
 */
export function dragChatTo(width: number, from?: number) {
  if (width < CHAT.collapseBelow) set({ ...state, chatCollapsed: true, chatWidth: from === undefined ? state.chatWidth : clampChatWidth(from) }); else setChatWidth(width);
}
/** When the pending repeat was asked for: a request older than the Editor's wait presses nothing (the person went elsewhere meanwhile). */
let repeatAt = 0;
export const repeatRequestedAt = () => repeatAt;
/** A plan was restored to be repeated: it is followed in the conversation (no Canvas), and the Editor presses its own Simulate once that plan is the one shown. */
export const requestRepeat = (workflowId: string) => { repeatAt = Date.now(); set({ ...state, open: false, chatCollapsed: false, repeat: workflowId }); };
export const settleRepeat = () => set({ ...state, repeat: null });
/**
 * "Editar": the existing reopen of a saved plan; restored, it is shown on the Canvas. A plan whose read failed changes nothing. Choosing to edit
 * ends any repeat still pending (nothing is pressed for a plan the person chose to edit).
 */
export async function editPlan(reopen: (workflowId: string) => Promise<boolean>, workflowId: string) { settleRepeat(); if (await reopen(workflowId)) openCanvas(); }
/** "Repetir": the same reopen; restored, the Editor is asked to press its own Simulate for it (`editor.tsx`). Nothing here simulates. */
export async function repeatPlan(reopen: (workflowId: string) => Promise<boolean>, workflowId: string) { if (await reopen(workflowId)) requestRepeat(workflowId); }
export const useCanvasState = () => useSyncExternalStore(subscribe, () => state, () => INITIAL);
/** For tests. */
export const resetCanvasState = () => { repeatAt = 0; set(INITIAL); };
export const canvasState = () => state;


/** Only a presentation flag. The unlocked account owns its lifetime, including expiry and wallet changes. */
let privateSession: AbortSignal | null = null;
export const usePrivateMode = () => useSyncExternalStore(subscribe, () => !!privateSession, () => false);
/**
 * BUILD-FLOFI-PRIVATE-EXPERIENCE-002 (P04): entering or leaving private mode cross-fades the frame once (the browser's view transition: a
 * snapshot, no component remount, no layout animation). Without support, under reduced motion or in a hidden tab, the change is immediate.
 */
function announcePrivateMode() {
  const notify = () => { for (const listener of listeners) listener(); };
  const doc = typeof document === 'undefined' ? null : document as Document & { startViewTransition?: (update: () => void) => unknown };
  const still = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (!doc?.startViewTransition || still || doc.visibilityState !== 'visible') { notify(); return; }
  try { doc.startViewTransition(() => flushSync(notify)); } catch { notify(); }
}
export function enterPrivateMode(expired: AbortSignal) {
  if (expired.aborted || privateSession === expired) return;
  privateSession = expired;
  expired.addEventListener('abort', () => {
    if (privateSession !== expired) return;
    privateSession = null;
    announcePrivateMode();
  }, { once: true });
  announcePrivateMode();
}
export const PrivateChatHost = createContext<{
  host: HTMLElement | null;
  interpret?: ((text: string, prior?: CloakSeed) => CloakSeed | null) | undefined;
  /** Whether the private Chat shows its start screen (the conversation header then offers no Canvas button: it is under the composer). */
  setLanding?: ((landing: boolean) => void) | undefined;
  /**
   * BUILD-FLOFI-PRODUCT-POLISH-006 (P09): where the private Canvas shows the current step's Review and its authorization: a dock under the
   * Canvas, as public V2 shows its review panel, so a Canvas card stays compact. Null in Chat, where each card keeps its own Review.
   */
  dock?: HTMLElement | null;
} | null>(null);
