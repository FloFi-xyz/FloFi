// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest';
import { backoffMs } from '@defi-workflow-engine/cloud-runtime';
import { BITCOIN_CONFIRMATION_CADENCE_MS, BITCOIN_UNCONFIRMED_CADENCE_MS, BITCOIN_UNCONFIRMED_FAST_MS, reconcileDelayMs, SETTLEMENT_CADENCE_MS, SETTLEMENT_WINDOW_MS, SETTLING_OUTCOMES, TRANSIENT_RETRY_MS } from './reconcile-pacing.ts';
import { ADVANCE_RETRY_MS } from '../src/workflow-runs/state-machine.ts';

const createdAt = new Date('2026-11-25T12:00:00Z'), mid = () => 0.5;
const at = (ms: number) => createdAt.getTime() + ms;

describe('reconcile pacing (execution reconciliation regression)', () => {
  it('observes a settling bridge at the settlement cadence however many deliveries it already had', () => {
    for (const outcome of SETTLING_OUTCOMES) for (const deliveries of [1, 5, 8, 12, 40]) {
      const delay = reconcileDelayMs({ outcome, deliveries, createdAt, now: at(20 * 60_000), random: mid });
      expect(delay).toBe(Math.min(backoffMs(deliveries, mid), SETTLEMENT_CADENCE_MS));
      expect(delay).toBeLessThanOrEqual(SETTLEMENT_CADENCE_MS);
    }
  });
  it('a delivery awaiting finality after many observations no longer waits for the ten-minute backoff', () => {
    expect(backoffMs(12, mid)).toBe(600_000);
    expect(reconcileDelayMs({ outcome: 'DESTINATION_OBSERVED', phase: 'DESTINATION_OBSERVED', deliveries: 12, createdAt, now: at(15 * 60_000), random: mid })).toBe(15_000);
    // Jitter stays within ±20 %.
    expect(reconcileDelayMs({ outcome: 'DESTINATION_OBSERVED', deliveries: 12, createdAt, now: at(60_000), random: () => 0 })).toBe(12_000);
    expect(reconcileDelayMs({ outcome: 'DESTINATION_OBSERVED', deliveries: 12, createdAt, now: at(60_000), random: () => 1 })).toBe(18_000);
  });
  it('the window starts at the source confirmation when that is later than the work item (a long wallet prompt or unknown submission first)', () => {
    const confirmed = new Date(at(90 * 60_000)).toISOString();
    expect(reconcileDelayMs({ outcome: 'CONFIRMED', phase: 'IN_FLIGHT', settlingSince: confirmed, deliveries: 30, createdAt, now: at(100 * 60_000), random: mid })).toBe(15_000);
    expect(reconcileDelayMs({ outcome: 'CONFIRMED', phase: 'IN_FLIGHT', settlingSince: confirmed, deliveries: 30, createdAt, now: at(151 * 60_000), random: mid })).toBe(backoffMs(30, mid));
    // An unparseable confirmation time falls back to the work item's creation.
    expect(reconcileDelayMs({ outcome: 'CONFIRMED', settlingSince: 'not-a-date', deliveries: 30, createdAt, now: at(61 * 60_000), random: mid })).toBe(backoffMs(30, mid));
  });
  it('an unclassified recovery keeps the backoff, so the observation budget lasts for it', () => {
    expect(reconcileDelayMs({ outcome: 'CONFIRMED', phase: 'RECOVERY_REQUIRED', deliveries: 9, createdAt, now: at(60_000), random: mid })).toBe(backoffMs(9, mid));
  });
  it('checks an expected or reported refund at the one-minute cadence inside the settlement window', () => {
    const pending = { outcome: 'CONFIRMED', phase: 'RECOVERY_REQUIRED', deliveries: 24, createdAt, random: mid };
    for (const reason of ['UNIVERSAL_PROVIDER_REPORTED_FAILURE_REFUND_EXPECTED', 'UNIVERSAL_REFUND_NOT_OBSERVED']) {
      expect(reconcileDelayMs({ ...pending, reason, now: at(6 * 60_000) })).toBe(TRANSIENT_RETRY_MS);
      expect(reconcileDelayMs({ ...pending, reason, now: at(SETTLEMENT_WINDOW_MS) })).toBe(backoffMs(24, mid));
    }
    expect(reconcileDelayMs({ ...pending, reason: 'UNIVERSAL_PROVIDER_REPORTED_FAILURE_NO_AUTOMATIC_REFUND', now: at(6 * 60_000) })).toBe(backoffMs(24, mid));
  });
  it('a transient network failure inside the window is retried within a minute, never after the long backoff', () => {
    expect(reconcileDelayMs({ outcome: 'TEMPORARY_FAILURE', deliveries: 24, createdAt, now: at(6 * 60_000), random: mid })).toBe(TRANSIENT_RETRY_MS);
    expect(reconcileDelayMs({ outcome: 'TEMPORARY_FAILURE', deliveries: 1, createdAt, now: at(60_000), random: mid })).toBe(backoffMs(1, mid));
    expect(reconcileDelayMs({ outcome: 'TEMPORARY_FAILURE', deliveries: 24, createdAt, now: at(SETTLEMENT_WINDOW_MS), random: mid })).toBe(backoffMs(24, mid));
  });
  it('keeps the backoff for an unknown submission, a missing outcome and past the settlement window', () => {
    for (const outcome of ['UNDETERMINED', 'NOT_SUBMITTED', 'REVERTED', null, undefined])
      expect(reconcileDelayMs({ outcome, deliveries: 9, createdAt, now: at(60_000), random: mid })).toBe(backoffMs(9, mid));
    expect(reconcileDelayMs({ outcome: 'DESTINATION_OBSERVED', deliveries: 9, createdAt, now: at(SETTLEMENT_WINDOW_MS), random: mid })).toBe(backoffMs(9, mid));
  });
  it('PR #254 follow-up: a bridge in a multi-step workflow is paced the same way (no ten-minute wait on any path)', () => {
    // A step-by-step sequence runs each bridge as its own Router or universal run: the same flow records this worker observes, so the settlement
    // cadence above is theirs. A whole-workflow run's bridge step is observed by the workflow-run worker on every advance, at a fixed interval
    // that is never the doubling backoff.
    expect(ADVANCE_RETRY_MS).toBeLessThanOrEqual(20_000);
    expect(ADVANCE_RETRY_MS).toBeLessThan(backoffMs(12, mid));
    for (const flowOutcome of ['CONFIRMED', 'DESTINATION_OBSERVED'])
      expect(reconcileDelayMs({ outcome: flowOutcome, phase: flowOutcome === 'CONFIRMED' ? 'IN_FLIGHT' : 'DESTINATION_OBSERVED', deliveries: 20, createdAt, now: at(7 * 60_000), random: mid }))
        .toBe(SETTLEMENT_CADENCE_MS);
  });
  it('spends at most 300 of the 500-delivery observation budget inside the window', () => {
    expect(SETTLEMENT_WINDOW_MS / (SETTLEMENT_CADENCE_MS * 0.8)).toBeLessThanOrEqual(300);
  });
  it('BTC-NATIVE-001: a Bitcoin delivery awaiting its six confirmations is checked every ~4 minutes, in and past the window and at any delivery count', () => {
    const base = { outcome: 'CONFIRMED', phase: 'IN_FLIGHT', createdAt, reason: 'UNIVERSAL_BITCOIN_AWAITING_CONFIRMATIONS', random: mid };
    for (const [now, deliveries] of [[at(60_000), 3], [at(2 * 3_600_000), 40], [at(30 * 3_600_000), 400]] as const)
      expect(reconcileDelayMs({ ...base, now, deliveries })).toBe(BITCOIN_CONFIRMATION_CADENCE_MS);
    // The budget lasts: at the shortest jittered cadence, 500 deliveries cover more than a day of confirmations.
    expect(500 * BITCOIN_CONFIRMATION_CADENCE_MS * 0.8).toBeGreaterThan(24 * 3_600_000);
    // Any other reason keeps the ordinary pacing.
    expect(reconcileDelayMs({ ...base, reason: 'UNIVERSAL_DESTINATION_PENDING', now: at(60_000), deliveries: 3 })).toBeLessThanOrEqual(18_000);
  });
  it('BUILD-BITCOIN-WALLET-003: an unconfirmed native BTC transfer keeps the backoff for a day, then is observed hourly within one item\'s budget', () => {
    const base = { outcome: null, createdAt, reason: 'BITCOIN_TRANSFER_UNCONFIRMED', random: mid };
    expect(reconcileDelayMs({ ...base, now: at(60_000), deliveries: 2 })).toBeLessThanOrEqual(36_000);
    expect(reconcileDelayMs({ ...base, now: at(BITCOIN_UNCONFIRMED_FAST_MS + 1), deliveries: 200 })).toBe(BITCOIN_UNCONFIRMED_CADENCE_MS);
    // A first day at the backoff (at most one delivery per ~12 s, then per ~8 min at its cap) plus six hourly days stays inside 500 deliveries.
    expect(Math.ceil(BITCOIN_UNCONFIRMED_FAST_MS / (600_000 * 0.8)) + 20 + Math.ceil(6 * 24 * 3_600_000 / (BITCOIN_UNCONFIRMED_CADENCE_MS * 0.8))).toBeLessThan(500);
  });
});

describe('BUILD-FLOFI-EXECUTION-RECONCILIATION-003 (P05) the same question is asked less and less, and work that moves goes on at once', () => {
  const HOUR = 3600_000;
  const wait = (quietMs: number, more: Partial<Parameters<typeof reconcileDelayMs>[0]> = {}) => reconcileDelayMs({ outcome: undefined, reason: 'TRANSFER_RELAY_SCAN_UNAVAILABLE', deliveries: 40,
    createdAt, now: at(quietMs), quietMs, random: mid, ...more });
  it('an unchanged run: ten minutes for its first hours, then half an hour, an hour and three hours', () => {
    expect([2, 7, 30, 100].map(hours => wait(hours * HOUR))).toEqual([600_000, 1_800_000, HOUR, 3 * HOUR]);
  });
  it('seven days of the same answer take some 200 observations (60 in the first hour), not the 500 of the whole budget in under four days', () => {
    let t = 0, deliveries = 0;
    while (t < 7 * 24 * HOUR) { deliveries++; t += reconcileDelayMs({ outcome: undefined, reason: 'TRANSFER_RELAY_SCAN_UNAVAILABLE', deliveries, createdAt, now: at(t), quietMs: t, random: mid }); }
    expect(deliveries).toBeLessThan(220);
  });
  it('a scan that read further goes on within seconds, however old its run and its item are', () => {
    expect(wait(100 * HOUR, { quietMs: 0, progressed: true })).toBe(SETTLEMENT_CADENCE_MS);
  });
  it('a change is prompt again, and a bridge settling inside its window is never slowed', () => {
    expect(wait(100 * HOUR, { quietMs: 0 })).toBe(600_000);
    expect(reconcileDelayMs({ outcome: 'CONFIRMED', deliveries: 40, createdAt, now: at(20 * 60_000), quietMs: 20 * 60_000, random: mid })).toBe(SETTLEMENT_CADENCE_MS);
    expect(reconcileDelayMs({ outcome: undefined, reason: 'BITCOIN_TRANSFER_AWAITING_CONFIRMATIONS', deliveries: 40, createdAt, now: at(30 * HOUR), quietMs: 30 * HOUR, random: mid })).toBe(BITCOIN_CONFIRMATION_CADENCE_MS);
  });
});
