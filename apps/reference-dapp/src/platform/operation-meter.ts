// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-PERFORMANCE-CORE-001: how the application's transports report what a request waited for. The meter itself lives with the structured log
 * (`packages/cloud-runtime` `recordOperation`), which registers it for the process; a transport reaches it here without importing that package, and the
 * PostgreSQL driver with it, into its own bundle. In a process that never loaded the log nothing is measured and nothing changes.
 *
 * Only a kind, a duration and whether it failed: never a method, a URL, an address, a parameter or an answer.
 */
export type MeteredKind = 'rpc' | 'rpc_wait' | 'provider';
type Recorder = (kind: MeteredKind, durationMs: number, failed?: boolean) => void;
const METER = Symbol.for('flofi.operation-meter');

export function meter(kind: MeteredKind, startedAt: number, failed = false): void {
  (globalThis as unknown as Record<symbol, Recorder | undefined>)[METER]?.(kind, performance.now() - startedAt, failed);
}
/** `work` as one operation of the running span: its own answer or failure, unchanged. An HTTP answer that says to come back later, or that the server failed, counts as failed. */
export async function metered<T>(kind: MeteredKind, work: () => Promise<T>): Promise<T> {
  const startedAt = performance.now();
  let failed = true;
  try { const value = await work(); failed = value instanceof Response && (value.status === 429 || value.status >= 500); return value; } finally { meter(kind, startedAt, failed); }
}
