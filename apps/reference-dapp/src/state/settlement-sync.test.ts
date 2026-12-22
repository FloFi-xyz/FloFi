// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-EXECUTION-UX-RELIABILITY-001 (EXEC-02): the settling bridge re-reads its durable record (a status read, never an observation) on a
 * modest cadence while visible, follows the worker's reconciliation, discards a late answer, and stops once the run is final.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HookHarness, deferred } from '../test-utils/hook-harness';
import { useRunRecordSync, useSettlementSync, useVisiblePoll } from './settlement-sync';
import { SETTLEMENT_SYNC_MS, type SettlementRecord } from '../domain/settlement-sync';
vi.mock('react', async original => ({ ...await original<typeof import('react')>(), ...(await import('../test-utils/hook-harness')).hookMocks }));

type Run = SettlementRecord & { owner: string };
const run = (over: Partial<Run> = {}): Run => ({ id: 'xroute-1', owner: '0xowner', verdict: 'PENDING', phase: 'IN_FLIGHT', source: { safe: true }, destination: null, ...over });
let host: HookHarness, doc: EventTarget & { visibilityState: string };
let state: { record: Run | null; busy: boolean; epoch: number; accepted: Run[] };
type Read = (shown: Run) => Promise<{ ok: true; value: Run } | { ok: false }>;
let read: ReturnType<typeof vi.fn<Read>>;
const mount = () => host.render(() => useSettlementSync<Run>({ record: state.record, busy: () => state.busy, epoch: () => state.epoch, visible: () => state.record?.id,
  read: shown => read(shown), accept: value => { state.accepted.push(value); state.record = value; } }));
const tick = async (ms = SETTLEMENT_SYNC_MS) => { await vi.advanceTimersByTimeAsync(ms); mount(); };

beforeEach(() => {
  vi.useFakeTimers(); host = new HookHarness();
  doc = Object.assign(new EventTarget(), { visibilityState: 'visible' });
  vi.stubGlobal('document', doc); vi.stubGlobal('window', { setInterval, clearInterval });
  state = { record: run(), busy: false, epoch: 0, accepted: [] };
  read = vi.fn<Read>(async () => ({ ok: true as const, value: run({ phase: 'DESTINATION_OBSERVED', destination: { safe: false } }) }));
});
afterEach(() => { host.unmount(); vi.unstubAllGlobals(); vi.useRealTimers(); });

describe('settlement sync', () => {
  it('re-reads every 15 s while settling and adopts the worker’s progress, then stops once final', async () => {
    mount();
    await vi.advanceTimersByTimeAsync(SETTLEMENT_SYNC_MS - 1); expect(read).not.toHaveBeenCalled();
    await tick(1);
    expect(read).toHaveBeenCalledTimes(1); expect(state.accepted.map(r => r.phase)).toEqual(['DESTINATION_OBSERVED']);
    read.mockResolvedValueOnce({ ok: true, value: run({ phase: 'RECONCILED', verdict: 'RECONCILED', destination: { safe: true } }) });
    await tick();
    expect(state.accepted.at(-1)).toMatchObject({ phase: 'RECONCILED', verdict: 'RECONCILED' });
    await tick(); await tick();
    expect(read).toHaveBeenCalledTimes(2);
  });
  it('never reads before the deposit settles, nor while hidden or busy; a visible page reads once on return', async () => {
    state.record = run({ phase: 'AUTHORIZED' }); mount(); await tick(); expect(read).not.toHaveBeenCalled();
    state.record = run(); mount();
    doc.visibilityState = 'hidden'; await tick(); expect(read).not.toHaveBeenCalled();
    doc.visibilityState = 'visible'; doc.dispatchEvent(new Event('visibilitychange')); await vi.advanceTimersByTimeAsync(0);
    expect(read).toHaveBeenCalledTimes(1);
    state.busy = true; await tick(); expect(read).toHaveBeenCalledTimes(1);
  });
  it('discards an answer that arrives after another operation or run, and one that would move the run back', async () => {
    const late = deferred<{ ok: true; value: Run }>();
    read.mockReturnValueOnce(late.promise);
    mount(); await tick();
    state.epoch++; // e.g. the owner pressed "Check status" and its observation answered first
    late.resolve({ ok: true, value: run({ phase: 'DESTINATION_OBSERVED', destination: { safe: false } }) }); await vi.advanceTimersByTimeAsync(0);
    expect(state.accepted).toEqual([]);
    state.record = run({ phase: 'DESTINATION_OBSERVED', destination: { safe: true } }); mount();
    read.mockResolvedValueOnce({ ok: true, value: run({ phase: 'IN_FLIGHT' }) });
    await tick(); expect(state.accepted).toEqual([]);
    read.mockResolvedValueOnce({ ok: false }); await tick(); expect(state.accepted).toEqual([]);
  });
});
describe('BUILD-FLOFI-WALLET-PARITY-MASTER-001 (P11): one visible poll for every followed run', () => {
  it('never reads twice at once, survives a read that throws, and ends with `due`', async () => {
    let due = true; const pending = deferred<void>(), reads = vi.fn<(stopped: () => boolean) => Promise<void>>().mockReturnValueOnce(pending.promise).mockRejectedValueOnce(new Error('Failed to fetch')).mockResolvedValue(undefined);
    const show = () => host.render(() => useVisiblePoll({ due, id: 'run-1', everyMs: 4_000, read: reads }));
    show(); await vi.advanceTimersByTimeAsync(12_000); expect(reads).toHaveBeenCalledTimes(1); expect(reads.mock.calls[0]![0]()).toBe(false);
    pending.resolve(); await vi.advanceTimersByTimeAsync(4_000); expect(reads).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(4_000); expect(reads).toHaveBeenCalledTimes(3);
    // Another run, or none due: the read in flight is told, and nothing is read any more.
    due = false; show(); expect(reads.mock.calls[2]![0]()).toBe(true); await vi.advanceTimersByTimeAsync(20_000); expect(reads).toHaveBeenCalledTimes(3);
  });
  it('a submitted request is re-read until its own record is final; a prepared, declined or finished one is not', async () => {
    type Single = { id: string; verdict: string; attempt: { state: string } | null; journal: { entries: unknown[] } };
    const single = (state: string, entries: number, verdict = 'PENDING'): Single => ({ id: 'jperp-1', verdict, attempt: { state }, journal: { entries: Array(entries).fill({}) } });
    let shown = single('PENDING', 3); const answers = vi.fn(async () => ({ ok: true as const, value: single('CONFIRMED', 5, 'RECONCILED') }));
    const show = () => host.render(() => useRunRecordSync<Single>({ record: shown, busy: () => false, epoch: () => 0, visible: () => shown.id, read: answers, accept: value => { shown = value; } }));
    show(); await vi.advanceTimersByTimeAsync(SETTLEMENT_SYNC_MS); expect(shown).toMatchObject({ verdict: 'RECONCILED' });
    show(); await vi.advanceTimersByTimeAsync(3 * SETTLEMENT_SYNC_MS); expect(answers).toHaveBeenCalledTimes(1);
    for (const idle of [single('PREPARED', 2), single('CANCELLED', 3), single('EXPIRED', 4)]) { shown = idle; show(); await vi.advanceTimersByTimeAsync(2 * SETTLEMENT_SYNC_MS); }
    expect(answers).toHaveBeenCalledTimes(1);
  });
});
