// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-PERFORMANCE-CORE-001: what the worker's loop asks of the database and how soon due work starts, on a queue in memory with a virtual clock (no
 * wall-clock measurement). The counts stated beside `before` are what the same scenario gave on the loop of `fcbc6aa5`.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createLogger, createWorker, recordOperation, withSpan, type WorkItem, type WorkQueue } from '../src/index.js';

type Entry = { readonly id: string; readonly kind: string; at: number; state: 'READY' | 'LEASED' | 'DONE' | 'DEAD'; deliveries: number };
/** Claims by due time, as the PostgreSQL queue does. `claimMs`: how long one claim takes. */
function memoryQueue(claimMs = 0) {
  const entries: Entry[] = [], claims: number[] = [];
  const add = (id: string, kind = 'job', delayMs = 0) => { entries.push({ id, kind, at: Date.now() + delayMs, state: 'READY', deliveries: 0 }); };
  const settle = (item: WorkItem, change: (entry: Entry) => void) => { const entry = entries.find(candidate => candidate.id === item.id && candidate.state === 'LEASED'); if (entry) change(entry); return Promise.resolve(Boolean(entry)); };
  const queue: WorkQueue = {
    enqueue: async (_tenant, kind, key, _run, _payload, delayMs = 0) => { add(key, kind, delayMs); return true; },
    async claim(limit) {
      claims.push(Date.now());
      const due = entries.filter(entry => entry.state === 'READY' && entry.at <= Date.now()).slice(0, limit);
      for (const entry of due) { entry.state = 'LEASED'; entry.deliveries++; }
      if (claimMs) await new Promise(resolve => setTimeout(resolve, claimMs));
      return due.map(entry => ({ id: entry.id, tenantId: 't', kind: entry.kind, dedupeKey: entry.id, runId: null, payload: {}, deliveries: entry.deliveries, leaseToken: 'x', traceParent: null, createdAt: new Date(0 + Date.now()) }));
    },
    heartbeat: async () => true,
    complete: item => settle(item, entry => { entry.state = 'DONE'; }),
    retry: (item, delayMs) => settle(item, entry => { entry.state = 'READY'; entry.at = Date.now() + delayMs; }),
    dead: item => settle(item, entry => { entry.state = 'DEAD'; }),
  };
  return { queue, add, claims, entries };
}
const quiet = createLogger({ service: 'test', sink: () => undefined });
const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
beforeEach(() => { vi.useFakeTimers({ now: 1_000_000 }); });
afterEach(() => { vi.useRealTimers(); });

describe('the worker loop', () => {
  it('starts due work while a sweep is still running, and never runs two sweeps at once', async () => {
    const { queue, add } = memoryQueue(), started: number[] = [];
    let sweeps = 0, running = 0, most = 0;
    const worker = createWorker({ queue, logger: quiet, workerId: 'w', sweepEveryMs: 60_000,
      sweep: async () => { sweeps++; most = Math.max(most, ++running); await sleep(90_000); running--; },
      handlers: { job: async (_item, settle) => { started.push(Date.now() - 1_000_000); await settle({ outcome: 'DONE' }); } } });
    add('a');
    void worker.start();
    await vi.advanceTimersByTimeAsync(80_000);
    // Before: nothing had started by now; the item waited for the whole sweep (90 s).
    expect(started).toEqual([0]); expect([sweeps, most]).toEqual([1, 1]);
    await vi.advanceTimersByTimeAsync(15_000);
    // The second was due at 60 s and starts when the first one ends.
    expect([sweeps, most]).toEqual([2, 1]);
    const stopped = worker.stop(); await vi.advanceTimersByTimeAsync(100_000); await stopped; expect(running).toBe(0);
  });
  it('claims at once what a sweep queued, and sweeps on time in an idle process', async () => {
    const { queue, add } = memoryQueue(), started: number[] = [], sweptAt: number[] = [];
    const worker = createWorker({ queue, logger: quiet, workerId: 'w', sweepEveryMs: 60_000,
      sweep: async () => { sweptAt.push(Date.now() - 1_000_000); await sleep(40); add(`rule-${sweptAt.length}`); },
      handlers: { job: async (_item, settle) => { started.push(Date.now() - 1_000_000); await settle({ outcome: 'DONE' }); } } });
    void worker.start();
    await vi.advanceTimersByTimeAsync(185_000);
    expect(sweptAt).toEqual([0, 60_005, 120_010, 180_015]); // before: 0, 64,040 and 128,080, each later than the one before it
    expect(started).toEqual([40, 60_045, 120_050, 180_055]);
    await worker.stop();
  });
  it('looks at an item it put back when it is due, not at a later poll', async () => {
    const { queue, add } = memoryQueue(), seen: number[] = [];
    const worker = createWorker({ queue, logger: quiet, workerId: 'w',
      handlers: { job: async (item, settle) => { seen.push(Date.now() - 1_000_000); await settle(item.deliveries < 4 ? { outcome: 'RETRY', delayMs: 15_000, reason: 'OBSERVATION_PENDING' } : { outcome: 'DONE' }); } } });
    add('bridge');
    void worker.start();
    await vi.advanceTimersByTimeAsync(80_000);
    const late = seen.slice(1).map((at, i) => at - seen[i]! - 15_000);
    // Before: up to 9,000 ms late, wherever the idle wait was.
    expect(seen).toHaveLength(4); expect(Math.max(...late)).toBeLessThanOrEqual(10);
    await worker.stop();
  });
  it('a hint that came due inside a claim is not dropped by it', async () => {
    const { queue, add } = memoryQueue(200), seen: number[] = [];
    const worker = createWorker({ queue, logger: quiet, workerId: 'w', concurrency: 2, handlers: { job: async (item, settle) => { seen.push(Date.now() - 1_000_000);
      await settle(item.deliveries < 2 ? { outcome: 'RETRY', delayMs: 100, reason: 'OBSERVATION_PENDING' } : { outcome: 'DONE' }); } } });
    add('a');
    void worker.start(); await vi.advanceTimersByTimeAsync(5_000);
    // Due at 300, inside the claim of 200 to 400, whose answer was decided at 200. The next claim starts at 401; before, the idle wait of a second came first.
    expect(seen[1]).toBeLessThanOrEqual(610);
    const stopped = worker.stop(); await vi.advanceTimersByTimeAsync(300); await stopped;
  });
  it('does not ask again for what a claim already said is not there', async () => {
    const { queue, add, claims } = memoryQueue();
    const worker = createWorker({ queue, logger: quiet, workerId: 'w', concurrency: 4, handlers: { job: async (_item, settle) => { await sleep(300); await settle({ outcome: 'DONE' }); } } });
    void worker.start(); await vi.advanceTimersByTimeAsync(0); claims.length = 0;
    // One item every 10 s for a minute, each found by a poll.
    for (let i = 0; i < 6; i++) { add(`i${i}`); await vi.advanceTimersByTimeAsync(10_000); }
    expect(claims.length).toBeLessThanOrEqual(26); // before: 27, now 26: the polls are the same, only the claim after each filled one is gone
    await worker.stop();
  });
  it('an idle process polls no more than before', async () => {
    const { queue, claims } = memoryQueue(), worker = createWorker({ queue, logger: quiet, workerId: 'w', handlers: {} });
    void worker.start(); await vi.advanceTimersByTimeAsync(600_000);
    expect(claims.length).toBe(63); // before: 63 (1, 2, 4, 8 s, then every 10 s)
    await worker.stop();
  });
  it('an item that ends while a claim runs is followed at once', async () => {
    const { queue, add } = memoryQueue(200), started: [string, number][] = [];
    const worker = createWorker({ queue, logger: quiet, workerId: 'w', concurrency: 2, handlers: {
      first: async (_item, settle) => { started.push(['first', Date.now() - 1_000_000]); await sleep(1_100); add('next', 'second'); await settle({ outcome: 'DONE' }); },
      second: async (_item, settle) => { started.push(['second', Date.now() - 1_000_000]); await settle({ outcome: 'DONE' }); } } });
    add('one', 'first');
    void worker.start(); await vi.advanceTimersByTimeAsync(5_000);
    // `first` starts at 200 and ends at 1,300, inside the claim of 1,200 to 1,400, which began before `next` existed.
    expect(started).toEqual([['first', 200], ['second', 1_600]]); // without the note of what changed: one more wait, 2,600
    const stopped = worker.stop(); await vi.advanceTimersByTimeAsync(300); await stopped;
  });
  it('keeps the bound on concurrency and never claims without room', async () => {
    const { queue, add, claims } = memoryQueue();
    let running = 0, most = 0;
    const worker = createWorker({ queue, logger: quiet, workerId: 'w', concurrency: 3, handlers: { job: async (_item, settle) => { most = Math.max(most, ++running); await sleep(5_000); running--; await settle({ outcome: 'DONE' }); } } });
    for (let i = 0; i < 9; i++) add(`i${i}`);
    void worker.start(); await vi.advanceTimersByTimeAsync(4_900);
    expect([running, claims.length]).toEqual([3, 1]);
    await vi.advanceTimersByTimeAsync(15_000); expect(most).toBe(3); expect(running).toBe(0);
    await worker.stop();
  });
});

describe('what a span waited for', () => {
  const spans = () => { const lines: Record<string, unknown>[] = []; return { lines, logger: createLogger({ service: 'api', sink: line => lines.push(JSON.parse(line) as Record<string, unknown>) }) }; };
  it('counts the operations of a span and of the spans around it, and says nothing when there were none', async () => {
    const { lines, logger } = spans();
    await withSpan(logger, 'http.request', {}, async () => { recordOperation('db', 4); await withSpan(logger, 'flow.call', {}, async () => { recordOperation('db', 10); recordOperation('rpc', 20, true); recordOperation('rpc_wait', 250); recordOperation('provider', 30); }); });
    await withSpan(logger, 'work.sweep', {}, async () => undefined);
    expect(lines[0]).toMatchObject({ event: 'flow.call', db_queries: 1, db_ms: 10, db_slowest_ms: 10, rpc_requests: 1, rpc_ms: 20, rpc_failed: 1, rpc_wait_ms: 250, provider_requests: 1, provider_ms: 30, provider_failed: 0 });
    expect(lines[1]).toMatchObject({ event: 'http.request', db_queries: 2, db_ms: 14, db_slowest_ms: 10, rpc_requests: 1 });
    expect(Object.keys(lines[2]!).filter(key => /^(db|rpc|provider)_/.test(key))).toEqual([]);
  });
  it('keeps two requests apart, states a failed span too, and takes only numbers under closed names', async () => {
    const { lines, logger } = spans();
    await Promise.allSettled([withSpan(logger, 'http.request', { n: 1 }, async () => { await sleep(0); recordOperation('db', 1); }), withSpan(logger, 'http.request', { n: 2 }, async () => { recordOperation('db', 2); recordOperation('db', 3); throw new Error('RPC_DOWN'); }), vi.advanceTimersByTimeAsync(1)]);
    expect(lines.find(line => line.n === 1)).toMatchObject({ outcome: 'ok', db_queries: 1 }); expect(lines.find(line => line.n === 2)).toMatchObject({ outcome: 'error', db_queries: 2 });
    await withSpan(logger, 'http.request', {}, async () => { recordOperation('0xabc' as 'db', 1); recordOperation('db', Number.NaN); recordOperation('db', -1); });
    expect(lines.at(-1)).not.toHaveProperty('db_queries'); expect(JSON.stringify(lines)).not.toContain('0xabc');
    expect(() => recordOperation('db', 1)).not.toThrow(); // outside every span
  });
  it('is reachable by the application\'s transports without importing this package', () => {
    expect((globalThis as unknown as Record<symbol, unknown>)[Symbol.for('flofi.operation-meter')]).toBe(recordOperation);
  });
});
