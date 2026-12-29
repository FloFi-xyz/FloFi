// SPDX-License-Identifier: AGPL-3.0-only
'use client';
import { useEffect, useRef } from 'react';
import { OBSERVATION_TIMEOUT_MS } from '../domain/observation-schedule';
import { adoptRunRead, adoptSettlementRead, runSyncDue, SETTLEMENT_SYNC_MS, settlementSyncDue, type RunRecord, type SettlementRecord } from '../domain/settlement-sync';

/**
 * BUILD-FLOFI-EXECUTION-UX-RELIABILITY-001 (EXEC-02): while the shown bridge run settles, re-read its DURABLE record (`read`: the store's status
 * read — a database read, never a chain observation) every `SETTLEMENT_SYNC_MS` while the page is visible, and once when it becomes visible again,
 * so every surface follows the worker's reconciliation without "Check status" (which stays as the manual fallback).
 *
 * An answer is adopted only if nothing else changed the store since the read started (`epoch`: any operation — a check, an execution, opening
 * another run — advances it), the same run is still shown, and the answer does not move the run back (`adoptSettlementRead`). The read is
 * owner-scoped by the server (the store's status action); the router store's `accept` also checks the signed-in wallet. Stops by itself once
 * the run is final. Nothing is observed, retried, signed or submitted.
 */
export function useSettlementSync<T extends SettlementRecord>(input: DurableSyncInput<T>): void {
  useDurableRecordSync({ ...input, due: settlementSyncDue, adopt: adoptSettlementRead });
}
/**
 * BUILD-FLOFI-WALLET-PARITY-MASTER-001 (P11): the same durable re-read for a run whose submitted request the worker still settles. A page that stopped
 * following it (its schedule ended, a read failed, the tab was suspended while the wallet was open, the page was reloaded) then shows the result Telegram
 * and the history already show, without "Check status". `busy` also covers the page's own follow, which needs no second reader.
 */
export function useRunRecordSync<T extends RunRecord>(input: DurableSyncInput<T>): void {
  useDurableRecordSync({ ...input, due: runSyncDue, adopt: adoptRunRead });
}
type DurableSyncInput<T extends { readonly id: string }> = {
  readonly record: T | null; readonly busy: () => boolean; readonly epoch: () => number; readonly visible: () => string | null | undefined;
  readonly read: (record: T) => Promise<{ readonly ok: true; readonly value: T } | { readonly ok: false } | null>; readonly accept: (value: T) => void;
};
/**
 * BUILD-V2-002: the same durable re-read for any run whose record the worker keeps reconciling after the page stopped following it (an EVM
 * transfer whose follow ended unsettled: the worker reconciles it later). `due` says whether the shown record can still change without the
 * owner; `adopt` whether an answer may replace it (same run, never back). Reads only; nothing is observed, retried, signed or submitted.
 */
export function useDurableRecordSync<T extends { readonly id: string }>(input: DurableSyncInput<T> & {
  readonly due: (record: T | null) => boolean; readonly adopt: (shown: T | null, incoming: T) => boolean;
}): void {
  const latest = useRef(input); latest.current = input;
  const id = input.record?.id ?? null;
  useVisiblePoll({ due: input.due(input.record), id, everyMs: SETTLEMENT_SYNC_MS, read: async stopped => {
    const now = latest.current, shown = now.record;
    if (now.busy() || !shown || shown.id !== id) return;
    const epoch = now.epoch(), result = await now.read(shown).catch(() => null), current = latest.current;
    if (stopped() || !result?.ok || current.epoch() !== epoch || current.visible() !== id || current.busy()) return;
    if (current.adopt(current.record, result.value)) current.accept(result.value);
  } });
}
/**
 * BUILD-FLOFI-WALLET-PARITY-MASTER-001 (P11): one read of what the page shows about `id`, every `everyMs` while the page is visible and at once when it
 * comes back to the front (a phone suspends the page while the wallet or Telegram is open), never two at a time, and none once `due` ends.
 */
export function useVisiblePoll(input: { readonly due: boolean; readonly id: string | null; readonly everyMs: number; readonly read: (stopped: () => boolean) => Promise<void> }): void {
  const latest = useRef(input.read); latest.current = input.read;
  const { due, id, everyMs } = input;
  useEffect(() => {
    if (!due || !id || typeof document === 'undefined') return;
    let stopped = false, reading = false;
    const tick = async () => {
      if (stopped || reading || document.visibilityState !== 'visible') return;
      reading = true;
      // A read that never answers would otherwise be the last one: the next tick, and coming back to the page, both wait for it.
      let timer: ReturnType<typeof setTimeout> | undefined;
      const bounded = new Promise<void>(resolve => { timer = setTimeout(resolve, OBSERVATION_TIMEOUT_MS); });
      try { await Promise.race([latest.current(() => stopped), bounded]); } catch { /* the next read decides */ } finally { clearTimeout(timer); reading = false; }
    };
    const timer = setInterval(() => { void tick(); }, everyMs);
    const visible = () => { if (document.visibilityState === 'visible') void tick(); };
    document.addEventListener('visibilitychange', visible);
    return () => { stopped = true; clearInterval(timer); document.removeEventListener('visibilitychange', visible); };
  }, [due, id, everyMs]);
}
