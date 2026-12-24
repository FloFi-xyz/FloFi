// SPDX-License-Identifier: AGPL-3.0-only
/**
 * PR #254 follow-up (bridge reconciliation within multi-step workflows): a workflow run's advance that throws for a moment (a bridge delivery read,
 * the database) is retried within a minute inside the settlement window, never after the generic doubling backoff that reaches ten minutes;
 * past the window the worker's own backoff and budget apply unchanged. The handler is the real one; only its store fails.
 */
import { describe, expect, it, vi } from 'vitest';
import { backoffMs, type WorkItem } from '@defi-workflow-engine/cloud-runtime';
import { answered, answeredRetryMs, LONG_STALLED_AFTER_MS, LONG_STALLED_RETRY_MS, pacedRetryMs, STALLED_AFTER_MS, STALLED_RETRY_MS, stalledRetryMs, workflowRunHandlers } from './worker.ts';
import { ADVANCE_TRANSIENT_RETRY_MS, ADVANCE_TRANSIENT_WINDOW_MS, WORKFLOW_RUN_ADVANCE_KIND } from './state-machine.ts';
import type { RunnerDeps } from './runner.ts';

const RUN = 'wfr_' + 'a'.repeat(26);
const createdAt = new Date('2026-11-26T01:00:00Z');
const item = (deliveries: number): WorkItem => ({ id: 'w1', tenantId: 'default', kind: WORKFLOW_RUN_ADVANCE_KIND, dedupeKey: RUN, runId: RUN, payload: { runId: RUN },
  deliveries, leaseToken: 'l', traceParent: null, createdAt });
function handler(at: number, failure: Error) {
  const log = vi.fn();
  const deps = { store: { byId: async () => { throw failure; } }, runtime: null, delegation: null, policyFor: () => null,
    now: () => new Date(createdAt.getTime() + at), log } as unknown as RunnerDeps;
  return { handle: workflowRunHandlers(deps)[WORKFLOW_RUN_ADVANCE_KIND], log };
}

describe('workflow-run advance: transient failures inside the settlement window', () => {
  it('retries within a minute however many deliveries the item already had (never the ten-minute backoff), with a closed code only', async () => {
    for (const deliveries of [1, 6, 12, 40]) {
      const { handle, log } = handler(7 * 60_000, new Error('USER_FUNDED_RPC_UNAVAILABLE')), settle = vi.fn(async () => true);
      await handle(item(deliveries), settle, undefined as never);
      expect(settle).toHaveBeenCalledOnce();
      const settled = (settle.mock.calls[0] as unknown as [{ outcome: string; delayMs: number; reason: string }])[0];
      expect(settled).toMatchObject({ outcome: 'RETRY', reason: 'USER_FUNDED_RPC_UNAVAILABLE' });
      expect(settled.delayMs).toBeLessThanOrEqual(ADVANCE_TRANSIENT_RETRY_MS);
      // The generic worker would have waited the doubling backoff instead (ten minutes once the item had a dozen deliveries).
      if (deliveries >= 12) expect(backoffMs(deliveries, () => 0.5)).toBe(600_000);
      expect(log).toHaveBeenCalledWith('workflow_run.advance_failed', { run: RUN, code: 'USER_FUNDED_RPC_UNAVAILABLE' });
    }
    // Provider or library text is never recorded: an unclassified failure is a closed code.
    const { handle, log } = handler(60_000, new Error('fetch failed: ECONNRESET 10.0.0.1')), settle = vi.fn(async () => true);
    await handle(item(3), settle, undefined as never);
    expect(log).toHaveBeenCalledWith('workflow_run.advance_failed', { run: RUN, code: 'WORKFLOW_RUN_ADVANCE_FAILED' });
  });
  it('past the window the failure is the worker\'s again (its backoff and observation budget, unchanged)', async () => {
    const { handle } = handler(ADVANCE_TRANSIENT_WINDOW_MS, new Error('USER_FUNDED_RPC_UNAVAILABLE')), settle = vi.fn(async () => true);
    await expect(handle(item(12), settle, undefined as never)).rejects.toThrow('USER_FUNDED_RPC_UNAVAILABLE');
    expect(settle).not.toHaveBeenCalled();
  });
});

/**
 * KAN-31 (FIX-01): production on 2026-11-28 re-ran four waiting workflow jobs 295–458 times each (deliveries), every 15–60 s for days: an
 * batch whose chain reads failed (DELEGATION_RPC_UNAVAILABLE, 20 s), a bridge delivery not readable (BRIDGE_AWAITING_DELIVERY, 15 s), an owner
 * step waiting for its signature (code null, 60 s) and a group waiting for the owner (OWNER_SIGNS_GROUP, 5 min). They stay observed, less often.
 */
describe('KAN-31: waits of a run that stopped changing are paced, never dropped', () => {
  const now = new Date('2026-06-15T12:00:00Z'), quiet = new Date('2026-06-15T08:00:00Z'), expires = new Date('2026-06-19T08:00:00Z');
  const facts = (lastProgressAt: Date | null, open = true, expiresAt: Date | null = expires) => ({ lastProgressAt, expiresAt, open });
  it('backs the four production waits off to ten minutes once nothing changed for an hour', () => {
    for (const retryMs of [20_000, 15_000, 60_000, 5 * 60_000]) expect(stalledRetryMs(retryMs, facts(quiet), now)).toBe(STALLED_RETRY_MS);
  });
  it('keeps every cadence while the run is moving, and the deliberately tight ones always', () => {
    const recent = new Date(now.getTime() - STALLED_AFTER_MS + 1_000);
    for (const retryMs of [15_000, 20_000, 60_000, 300_000]) expect(stalledRetryMs(retryMs, facts(recent), now)).toBe(retryMs);
    for (const retryMs of [2_000, 10_000]) expect(stalledRetryMs(retryMs, facts(quiet), now)).toBe(retryMs);
    expect(stalledRetryMs(12 * 3600_000, facts(quiet), now)).toBe(12 * 3600_000);
    expect(stalledRetryMs(20_000, facts(null), now)).toBe(20_000);
  });
  it('never schedules an open run past its expiry (its expiry pass stays prompt), never below the pass\'s own cadence', () => {
    expect(stalledRetryMs(20_000, facts(quiet, true, new Date(now.getTime() + 120_000)), now)).toBe(121_000);
    expect(stalledRetryMs(60_000, facts(quiet, true, new Date(now.getTime() + 5_000)), now)).toBe(60_000);
    expect(stalledRetryMs(20_000, facts(quiet, false, new Date(now.getTime() + 5_000)), now)).toBe(STALLED_RETRY_MS);
  });
  it('BUILD-FLOFI-EXECUTION-RECONCILIATION-002: a run unchanged for a day is paced to thirty minutes, still never past its expiry', () => {
    const dayQuiet = new Date(now.getTime() - LONG_STALLED_AFTER_MS);
    for (const retryMs of [15_000, 20_000, 60_000, 5 * 60_000]) expect(stalledRetryMs(retryMs, facts(dayQuiet), now)).toBe(LONG_STALLED_RETRY_MS);
    expect(stalledRetryMs(60_000, facts(new Date(now.getTime() - LONG_STALLED_AFTER_MS + 1_000)), now)).toBe(STALLED_RETRY_MS);
    expect(stalledRetryMs(20_000, facts(dayQuiet, true, new Date(now.getTime() + 120_000)), now)).toBe(121_000);
    // Measured effect on one stalled wait: passes per day drop from 1440 (60 s) to 144 after an hour quiet and to 48 after a day quiet.
    const perDay = (ms: number) => Math.round(86_400_000 / ms);
    expect([perDay(60_000), perDay(stalledRetryMs(60_000, facts(quiet), now)), perDay(stalledRetryMs(60_000, facts(dayQuiet), now))]).toEqual([1440, 144, 48]);
  });
  it('reads the latest run, step or group change; a failed read keeps the pass\'s own cadence', async () => {
    const run = { state: 'ATTENTION', updatedAt: quiet, expiresAt: expires };
    const deps = (lastProgressAt: () => Promise<Date | null>) => ({ store: { byId: async () => run, lastProgressAt }, now: () => now }) as unknown as RunnerDeps;
    expect(await pacedRetryMs(deps(async () => quiet), RUN, 20_000)).toBe(STALLED_RETRY_MS);
    // A group that moved a minute ago (its event) keeps the cadence even though the run row itself is two days old.
    expect(await pacedRetryMs(deps(async () => new Date(now.getTime() - 60_000)), RUN, 15_000)).toBe(15_000);
    expect(await pacedRetryMs(deps(async () => { throw new Error('DB down'); }), RUN, 15_000)).toBe(15_000);
  });
});

describe('BUILD-FLOFI-EXECUTION-RECONCILIATION-003 (P05): an answer is not asked for again at the pace of an unanswered read', () => {
  it('tells an answer about the run from a read nobody could make', () => {
    for (const code of ['WORKFLOW_RUN_STALE', 'BRIDGE_DELIVERY_NOT_OBSERVED', 'RECONCILIATION_CALLS_MISMATCH']) expect(answered({ state: 'ATTENTION', code })).toBe(true);
    for (const code of ['USER_FUNDED_RPC_UNAVAILABLE', 'SOLANA_RPC_RATE_LIMITED', 'KORA_RECOVERY_INCOMPLETE', 'RECONCILIATION_FAILED']) expect(answered({ state: 'ATTENTION', code })).toBe(false);
    expect(answered({ state: 'RUNNING', code: 'BRIDGE_AWAITING_DELIVERY' })).toBe(false);
  });
  it('the first hour of the same answer takes some twenty passes, not 180, and never ends', () => {
    let quiet = 0, passes = 0;
    while (quiet < STALLED_AFTER_MS) { passes++; quiet += answeredRetryMs(20_000, quiet); }
    expect(passes).toBeLessThan(30);
    expect(answeredRetryMs(20_000, 100 * STALLED_AFTER_MS)).toBe(STALLED_RETRY_MS);
  });
});
