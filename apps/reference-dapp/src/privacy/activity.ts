// SPDX-License-Identifier: AGPL-3.0-only
/** One in-memory execution indicator across the private surfaces in this tab. No SDK or financial data. */
import { useSyncExternalStore } from 'react';

let running = 0;
const listeners = new Set<() => void>();
const notify = () => { for (const listener of listeners) listener(); };
export const privateOperationRunning = (): boolean => running > 0;
export const usePrivateOperationRunning = () => useSyncExternalStore(listener => {
  listeners.add(listener);
  return () => listeners.delete(listener);
}, privateOperationRunning, () => false);
export async function trackPrivateOperation<T>(run: () => Promise<T>): Promise<T> {
  running++;
  notify();
  try { return await run(); } finally { running--; notify(); }
}
