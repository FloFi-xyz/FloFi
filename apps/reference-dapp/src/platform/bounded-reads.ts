// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-PERFORMANCE-AND-ENGINEERING-OPTIMIZATION-002 (WS04): independent reads of one request, overlapped without changing its verdict.
 *
 * A status or discovery answer that waits for one read after another makes the person wait for the sum of them. These helpers start reads that
 * do not depend on each other together and keep three things exactly as the sequential code had them:
 *
 *   order      results come back in the order the reads were written, whatever order they answered in
 *   verdict    when several reads fail, the failure the caller sees is the first in written order (the one the sequential code reported);
 *              a later read's failure is observed and dropped, never left as an unhandled rejection
 *   bound      at most `READ_FAN_OUT` owner-scoped reads are in flight: one fewer than the default PostgreSQL pool (3 connections,
 *              `DATABASE_POOL_MAX`), so on the embedded runtime a read that needs a second connection while it holds one can always get
 *              it and the reads of one request can never hold the whole pool waiting for each other
 *
 * Reads only. A step with an effect (a save, a claim, a counter, a rate window) is never started ahead of the verdicts that precede it, and
 * nothing here remembers a result: every call reads again. The server layer has the same rule for the reads of a Review
 * (`server/ordered-reads.ts`, which takes `started` from here: the shared platform never imports a surface or the server layer, `boundary.test.ts`).
 */

/** The most owner-scoped runtime reads one request keeps in flight at once: one fewer than the default PostgreSQL pool (`DATABASE_POOL_MAX`, 3). */
export const READ_FAN_OUT = 2;
/** The most independent catalog sources (HTTP, no database connection) one request loads at once. */
export const SOURCE_FAN_OUT = 3;

/** A read already in flight. Calling it waits for that read and returns its value or throws its failure; it never starts a second read. */
export type Started<T> = () => Promise<T>;

/** Starts nothing itself: takes the in-flight read, observes its outcome at once, and hands back the way to judge it later. */
export function started<T>(read: Promise<T>): Started<T> {
  const outcome = read.then(value => ({ ok: true as const, value }), (error: unknown) => ({ ok: false as const, error }));
  return async () => {
    const result = await outcome;
    if (!result.ok) throw result.error;
    return result.value;
  };
}

/**
 * `work` over every item with at most `limit` in flight, results in item order. Items start in order, and no further item starts once one has
 * failed: every item before the first failure has then already started, so the failure thrown (the first in item order) is the one a
 * sequential loop would have thrown. With `limit` 1 this is that sequential loop.
 */
export async function mapBounded<T, R>(items: readonly T[], limit: number, work: (item: T, index: number) => Promise<R>): Promise<R[]> {
  const settled: ({ readonly ok: true; readonly value: R } | { readonly ok: false; readonly error: unknown } | undefined)[] = new Array(items.length).fill(undefined);
  let next = 0, failed = false;
  const lane = async () => {
    while (!failed && next < items.length) {
      const index = next++;
      try { settled[index] = { ok: true, value: await work(items[index]!, index) }; }
      catch (error) { settled[index] = { ok: false, error }; failed = true; }
    }
  };
  // A limit that is not a number is the sequential loop, never "no lanes" (which would return an empty list for items that were never read).
  const width = Number.isFinite(limit) ? Math.max(1, Math.floor(limit)) : 1;
  await Promise.all(Array.from({ length: Math.min(width, items.length) }, lane));
  const values: R[] = [];
  for (const result of settled) {
    // Never reached before a failure: an item that did not start comes after every item that did.
    if (result === undefined) break;
    if (!result.ok) throw result.error;
    values.push(result.value);
  }
  return values;
}

/**
 * The first item, in order, for which `work` answers something other than null, reading at most `limit` items ahead of the verdicts. Items are
 * judged strictly in order: a failure of an earlier item is thrown even when a later one already answered, and whatever a read past the
 * answer did (a value or a failure) is dropped, as the sequential loop never made that read.
 */
export async function firstInOrder<T, R>(items: readonly T[], limit: number, work: (item: T, index: number) => Promise<R | null>): Promise<R | null> {
  const width = Number.isFinite(limit) ? Math.max(1, Math.floor(limit)) : 1, reads: Started<R | null>[] = [];
  const start = (index: number) => { reads[index] = started((async () => work(items[index]!, index))()); };
  for (let index = 0; index < items.length; index += 1) {
    // Keep the window `[index, index + width)` in flight: one new read per verdict.
    for (let ahead = reads.length; ahead < Math.min(items.length, index + width); ahead += 1) start(ahead);
    const found = await reads[index]!();
    if (found !== null) return found;
  }
  return null;
}
