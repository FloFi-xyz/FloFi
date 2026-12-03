// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest';
import { firstInOrder, mapBounded, READ_FAN_OUT, SOURCE_FAN_OUT, started } from './bounded-reads';

/** A read the test answers by hand, so order and concurrency are observed without a clock. */
function deferred<T>() {
  let resolve!: (value: T) => void, reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}
const settle = async () => { for (let i = 0; i < 20; i += 1) await Promise.resolve(); };
/** `count` reads that record when each starts and how many were in flight at once. */
function probe<T>(count: number) {
  const reads = Array.from({ length: count }, () => deferred<T>()), startedOrder: number[] = [];
  let inFlight = 0, peak = 0;
  const work = async (_item: unknown, index: number) => {
    startedOrder.push(index); inFlight += 1; peak = Math.max(peak, inFlight);
    try { return await reads[index]!.promise; } finally { inFlight -= 1; }
  };
  return { reads, startedOrder, work, peak: () => peak, inFlight: () => inFlight };
}

describe('BUILD-FLOFI-PERFORMANCE-AND-ENGINEERING-OPTIMIZATION-002 bounded, ordered reads', () => {
  it('owner-scoped reads leave one connection of the default pool free; catalog sources (no connection) load three at a time', () => {
    expect(READ_FAN_OUT).toBe(2);
    expect(SOURCE_FAN_OUT).toBe(3);
  });

  it('started: judging later returns the value or throws the failure, and a failure nobody judges is not an unhandled rejection', async () => {
    const ok = started(Promise.resolve(7)), bad = started(Promise.reject(new Error('READ_FAILED')));
    started(Promise.reject(new Error('NEVER_JUDGED')));
    await settle();
    expect(await ok()).toBe(7);
    expect(await ok()).toBe(7);
    await expect(bad()).rejects.toThrow('READ_FAILED');
  });

  it('mapBounded: at most the limit in flight, started in item order, results in item order whatever order they answer in', async () => {
    const p = probe<string>(7), done = mapBounded([0, 1, 2, 3, 4, 5, 6], 3, p.work);
    await settle();
    expect(p.startedOrder).toEqual([0, 1, 2]);
    // Answered out of order: the next items start as lanes free up, and never more than three are in flight.
    p.reads[2]!.resolve('c'); await settle();
    expect(p.startedOrder).toEqual([0, 1, 2, 3]);
    p.reads[0]!.resolve('a'); p.reads[3]!.resolve('d'); await settle();
    expect(p.startedOrder).toEqual([0, 1, 2, 3, 4, 5]);
    for (const [index, value] of [[6, 'g'], [5, 'f'], [4, 'e'], [1, 'b']] as const) { p.reads[index]!.resolve(value); await settle(); }
    expect(await done).toEqual(['a', 'b', 'c', 'd', 'e', 'f', 'g']);
    expect(p.peak()).toBe(3);
  });

  it('mapBounded: with limit 1 it is the sequential loop (one in flight, each after the previous)', async () => {
    const p = probe<number>(3), done = mapBounded(['x', 'y', 'z'], 1, p.work);
    await settle(); expect(p.startedOrder).toEqual([0]);
    p.reads[0]!.resolve(1); await settle(); expect(p.startedOrder).toEqual([0, 1]);
    p.reads[1]!.resolve(2); await settle(); p.reads[2]!.resolve(3);
    expect(await done).toEqual([1, 2, 3]);
    expect(p.peak()).toBe(1);
  });

  it('mapBounded and firstInOrder: a limit that is not a number reads every item one after another, never none', async () => {
    expect(await mapBounded(['x', 'y'], Number.NaN, async item => item.toUpperCase())).toEqual(['X', 'Y']);
    expect(await firstInOrder(['x', 'y'], Number.NaN, async item => item === 'y' ? 'found' : null)).toBe('found');
  });

  it('mapBounded: the failure thrown is the first in item order, later items never start, and a later failure is observed and dropped', async () => {
    const p = probe<string>(6), done = mapBounded([0, 1, 2, 3, 4, 5], 3, p.work);
    const outcome = done.then(value => ({ value }), (error: Error) => ({ error: error.message }));
    await settle();
    // Item 2 fails first in TIME; item 1 fails later but is first in ORDER: the sequential loop would have reported item 1.
    p.reads[2]!.reject(new Error('THIRD_FAILED')); await settle();
    p.reads[1]!.reject(new Error('SECOND_FAILED')); await settle();
    p.reads[0]!.resolve('a'); await settle();
    expect(await outcome).toEqual({ error: 'SECOND_FAILED' });
    expect(p.startedOrder).toEqual([0, 1, 2]);
    expect(p.inFlight()).toBe(0);
  });

  it('mapBounded: a synchronous throw of the work is that item\'s failure; no items is no work', async () => {
    await expect(mapBounded([1, 2], 3, (item => { if (item === 2) throw new Error('SYNC_FAILED'); return Promise.resolve(item); }))).rejects.toThrow('SYNC_FAILED');
    expect(await mapBounded([], 3, async () => 1)).toEqual([]);
  });

  it('firstInOrder: reads a bounded window ahead and answers with the first hit in order', async () => {
    const p = probe<string | null>(5), done = firstInOrder([0, 1, 2, 3, 4], 3, p.work);
    await settle();
    expect(p.startedOrder).toEqual([0, 1, 2]);
    // The third item answers first: it is not the verdict while an earlier item is still unread.
    p.reads[2]!.resolve('third'); await settle();
    p.reads[0]!.resolve(null); await settle();
    expect(p.startedOrder).toEqual([0, 1, 2, 3]);
    p.reads[1]!.resolve('second');
    expect(await done).toBe('second');
    // The read past the answer may fail or answer: neither is anyone's verdict, and neither is left unhandled.
    p.reads[3]!.reject(new Error('READ_PAST_THE_ANSWER')); await settle();
    expect(p.startedOrder).toEqual([0, 1, 2, 3]);
    expect(p.peak()).toBe(3);
  });

  it('firstInOrder: an earlier failure wins over a later hit; nothing found is null after every item was read', async () => {
    const p = probe<string | null>(3), done = firstInOrder([0, 1, 2], 3, p.work);
    const outcome = done.then(value => ({ value }), (error: Error) => ({ error: error.message }));
    await settle();
    p.reads[1]!.resolve('hit'); p.reads[2]!.resolve('later hit'); await settle();
    p.reads[0]!.reject(new Error('FIRST_FAILED'));
    expect(await outcome).toEqual({ error: 'FIRST_FAILED' });
    const none = probe<null>(7), nothing = firstInOrder([0, 1, 2, 3, 4, 5, 6], 3, none.work);
    for (let index = 0; index < 7; index += 1) { await settle(); none.reads[index]!.resolve(null); }
    expect(await nothing).toBeNull();
    expect(none.startedOrder).toEqual([0, 1, 2, 3, 4, 5, 6]);
    expect(none.peak()).toBe(3);
  });
});
