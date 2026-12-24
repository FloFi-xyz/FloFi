// SPDX-License-Identifier: AGPL-3.0-only
/**
 * Horizontally scalable worker loop. Any number of processes may run it against the same database: claiming
 * uses SKIP LOCKED, every item carries a lease token, and correctness never depends on which process (or how
 * many) handle an item. Handlers settle their own item — normally while still holding the run lease, so a
 * concurrent state change can never be lost between "decide" and "complete". An unsettled or failed item is
 * retried with exponential backoff; exhausted items become DEAD and flag the run for attention.
 * Idle polling backs off (1 s → 10 s). SIGTERM stops claiming and lets in-flight items finish.
 *
 * BUILD-FLOFI-PERFORMANCE-CORE-001: due work never waits for something else, and an idle worker asks the database no more than it must.
 *   sweep   runs beside the claim loop (one at a time, at most every `sweepEveryMs`), so a slow sweep holds back no due item; its end claims what it queued
 *   claim   a claim that filled only part of the free capacity took everything that was due, so it is not asked again until something changes
 *   wake    an item that ends (it may have queued the next step), a sweep that ends and an item this process put back for later each wake the loop
 *           at that moment, also while a claim is running, instead of at the next poll
 */
import type { Logger } from './telemetry.js';
import { parseTraceparent, withSpan } from './telemetry.js';
import type { WorkItem, WorkQueue } from './work-queue.js';

export type Settlement = { readonly outcome: 'DONE' } | { readonly outcome: 'RETRY'; readonly delayMs: number; readonly reason: string } |
  { readonly outcome: 'DEAD'; readonly reason: string };
export type Settle = (settlement: Settlement) => Promise<boolean>;
export type WorkHandler = (item: WorkItem, settle: Settle, logger: Logger) => Promise<void>;

const MAX_DUE_HINTS = 1_000;
export const MAX_DELIVERIES = 500;
export const MAX_AGE_MS = 7 * 24 * 3600 * 1000;
export function backoffMs(deliveries: number, random: () => number = Math.random): number {
  const base = Math.min(600_000, 15_000 * 2 ** Math.max(0, Math.min(16, deliveries - 1)));
  return Math.round(base * (0.8 + 0.4 * random()));
}

export type WorkerOptions = { readonly queue: WorkQueue; readonly handlers: Readonly<Record<string, WorkHandler>>; readonly logger: Logger;
  readonly workerId: string; readonly concurrency?: number; readonly idleMinMs?: number; readonly idleMaxMs?: number; readonly leaseMs?: number;
  readonly sweep?: () => Promise<unknown>; readonly sweepEveryMs?: number; readonly now?: () => number };

export function createWorker(options: WorkerOptions) {
  const concurrency = options.concurrency ?? 4, idleMin = options.idleMinMs ?? 1_000, idleMax = options.idleMaxMs ?? 10_000;
  const leaseMs = options.leaseMs ?? 60_000, now = options.now ?? Date.now, logger = options.logger.child({ worker_id: options.workerId });
  let stopping = false, wake: (() => void) | null = null, changed = false;
  const inFlight = new Set<Promise<void>>();
  /** Something may be due now: ends the current wait, or the next one when none is running. */
  const nudge = () => { changed = true; wake?.(); };
  /** When items this process put back become due (its own clock): the loop wakes for the earliest instead of finding it at a later poll. */
  let due: number[] = [], askedAt = 0;

  async function handle(item: WorkItem): Promise<void> {
    let settled = false;
    const settle: Settle = async settlement => {
      if (settled) return false;
      settled = true;
      if (settlement.outcome === 'DONE') return options.queue.complete(item);
      if (settlement.outcome === 'DEAD') return options.queue.dead(item, settlement.reason);
      const exhausted = item.deliveries >= MAX_DELIVERIES || now() - item.createdAt.getTime() > MAX_AGE_MS;
      if (exhausted) return options.queue.dead(item, 'OBSERVATION_BUDGET_EXHAUSTED');
      const kept = await options.queue.retry(item, settlement.delayMs, settlement.reason);
      // Only a hint: an item past the bound, or put back by another process, is found by the poll.
      if (kept && due.length < MAX_DUE_HINTS) due.push(now() + Math.max(0, settlement.delayMs));
      return kept;
    };
    const handler = options.handlers[item.kind];
    const heartbeat = setInterval(() => { options.queue.heartbeat(item).catch(() => undefined); }, Math.floor(leaseMs / 3));
    heartbeat.unref();
    const fields = { tenant_id: item.tenantId, run_id: item.runId, work_kind: item.kind, work_id: item.id, delivery: item.deliveries };
    try {
      await withSpan(logger, 'work.process', fields, async () => {
        if (!handler) { await settle({ outcome: 'DEAD', reason: 'WORK_KIND_UNKNOWN' }); return; }
        try { await handler(item, settle, logger.child(fields)); }
        catch (error) {
          const code = error instanceof Error && /^[A-Z][A-Z0-9_]{2,80}$/.test(error.message) ? error.message : 'WORK_HANDLER_FAILED';
          await settle({ outcome: 'RETRY', delayMs: backoffMs(item.deliveries), reason: code });
          throw error;
        }
        if (!settled) await settle({ outcome: 'RETRY', delayMs: backoffMs(item.deliveries), reason: 'WORK_NOT_SETTLED' });
      }, parseTraceparent(item.traceParent));
    } catch { /* Already logged with its error code and rescheduled. */ }
    finally { clearInterval(heartbeat); }
  }

  let sweeping: Promise<void> | null = null, lastSweep: number | null = null;
  const sweepEvery = options.sweepEveryMs ?? 60_000;
  const sweepWhenDue = () => {
    if (!options.sweep || sweeping || lastSweep !== null && now() - lastSweep < sweepEvery) return;
    lastSweep = now();
    sweeping = withSpan(logger, 'work.sweep', {}, options.sweep).then(() => undefined, () => undefined).finally(() => { sweeping = null; nudge(); });
  };
  /** How long the loop may wait: the idle backoff, or less when an item it put back or the next sweep is due sooner. */
  const waitMs = (idle: number) => {
    const at = now();
    // One that came due while the last claim ran may have been missed by it: only those the claim could see are dropped.
    due = due.filter(time => time > askedAt);
    const sweepIn = options.sweep && !sweeping && lastSweep !== null ? lastSweep + sweepEvery - at + 5 : idle;
    // A few milliseconds past the due time (an item's clock is the database's), so an exact minute is not read as a little less.
    return Math.max(1, due.reduce((soonest, time) => Math.min(soonest, time - at + 5), Math.min(idle, sweepIn)));
  };

  async function loop(): Promise<void> {
    let idle = idleMin;
    while (!stopping) {
      sweepWhenDue();
      changed = false; askedAt = now();
      let claimed: readonly WorkItem[] = [];
      const capacity = concurrency - inFlight.size;
      if (capacity > 0) {
        try { claimed = await options.queue.claim(capacity); }
        catch (error) {
          const code = error instanceof Error && 'code' in error && typeof error.code === 'string' ? error.code : '';
          logger.warn('work.claim_failed', {
            error_code: error instanceof Error && error.message === 'WORK_CLAIM_LIMIT_INVALID' ? error.message : 'WORK_CLAIM_FAILED',
            sql_state: /^[0-9A-Z]{5}$/.test(code) ? code : undefined,
            system_error: /^E[A-Z]{2,20}$/.test(code) ? code : undefined,
          });
        }
      }
      for (const item of claimed) {
        const task = handle(item).finally(() => { inFlight.delete(task); nudge(); });
        inFlight.add(task);
      }
      if (claimed.length) idle = idleMin;
      // What changed while the claim ran may have missed it. After a full claim there is no capacity: the first item that ends wakes the loop.
      if (changed || stopping) continue;
      await new Promise<void>(resolve => { const timer = setTimeout(resolve, waitMs(idle)); wake = () => { clearTimeout(timer); resolve(); }; });
      wake = null;
      if (!inFlight.size && !claimed.length) idle = Math.min(idleMax, idle * 2);
    }
    await Promise.allSettled([...inFlight, sweeping]);
  }

  let running: Promise<void> | null = null;
  return {
    start(): Promise<void> { running ??= loop(); return running; },
    async stop(): Promise<void> { stopping = true; wake?.(); await running; },
    /** Claims and processes at most one batch synchronously (tests and one-shot jobs). */
    async drainOnce(): Promise<number> {
      const claimed = await options.queue.claim(concurrency);
      await Promise.all(claimed.map(handle));
      return claimed.length;
    },
  };
}
export type Worker = ReturnType<typeof createWorker>;
