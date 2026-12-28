// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-EXECUTION-RELIABILITY-004 (P02): independent reads leave together and are checked in the order they are written.
 *
 * `ahead` starts a read whose answer is awaited later. Its failure is not lost: it is thrown where the read is awaited, so every check keeps its place and its
 * own refusal code, exactly as when each read waited for the one before it. A read nobody reaches (an earlier check refused) ends quietly.
 */
export function ahead<T>(read: Promise<T>): Promise<T> {
  read.catch(() => undefined);
  return read;
}
