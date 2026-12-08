// SPDX-License-Identifier: AGPL-3.0-only
'use client';
/**
 * V2-UX-TRANSFERS-002: the private messages a sender has written for the transfer steps on screen, keyed by workflow and step
 * (`transferMessageKey`). Kept in this page's memory only — never in the workflow, a saved plan, a share or approval link, local storage or a
 * request other than the sender's own attach at Execute — so a reload clears it. Written by the Send card's field and by a chat request that
 * names a quoted message; read by Review and by Execute.
 */
import { useEffect, useState, useSyncExternalStore } from 'react';
import { transferMessageOf } from '../domain/transfer-message';
import { transferMessagesAvailable } from '../app/transfer-message-action';

let drafts: ReadonlyMap<string, string> = new Map();
const listeners = new Set<() => void>();
const emit = () => { for (const listener of listeners) listener(); };
/** Sets (or, with an empty text, clears) the message of one transfer step. */
export function setTransferMessage(key: string, text: string | null): void {
  const next = new Map(drafts), value = text === null ? '' : text;
  if (value.trim()) next.set(key, value); else next.delete(key);
  if (next.get(key) === drafts.get(key)) return;
  drafts = next; emit();
}
/** The message of a transfer step as it will be kept (trimmed), or null without one. */
export function transferMessageFor(key: string): string | null {
  const value = drafts.get(key);
  return value === undefined ? null : transferMessageOf(value) || null;
}
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
const snapshot = () => drafts;
const empty: ReadonlyMap<string, string> = new Map();
/** Every message draft on the page (re-rendered when one changes). */
export function useTransferMessages(): ReadonlyMap<string, string> {
  return useSyncExternalStore(subscribe, snapshot, () => empty);
}
/** Test seam: forget every draft. */
export function clearTransferMessages(): void { if (drafts.size) { drafts = new Map(); emit(); } }
let availability: Promise<boolean> | null = null;
/** Whether this deployment keeps private messages (asked once per page; null while unknown). */
export function useTransferMessagesAvailable(): boolean | null {
  const [value, setValue] = useState<boolean | null>(null);
  useEffect(() => {
    let live = true;
    (availability ??= transferMessagesAvailable().catch(() => false)).then(next => { if (live) setValue(next); }, () => undefined);
    return () => { live = false; };
  }, []);
  return value;
}
/**
 * A message written in a chat request (`chatTransferMessage`), waiting for that request's Send: it is given to the first single Send step that
 * has no message yet, then forgotten. A later request with its own message replaces it; a new conversation clears it.
 */
let pendingChat: string | null = null;
export function setPendingChatMessage(message: string | null): void { pendingChat = message; }
export const pendingChatMessage = () => pendingChat;
/** Gives the waiting chat message to this transfer step if it has none; returns whether it did. */
export function claimPendingChatMessage(key: string): boolean {
  if (pendingChat === null || drafts.has(key)) return false;
  const message = pendingChat; pendingChat = null;
  setTransferMessage(key, message);
  return true;
}
