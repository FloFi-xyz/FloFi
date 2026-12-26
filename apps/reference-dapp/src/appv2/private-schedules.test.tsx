// SPDX-License-Identifier: AGPL-3.0-only
/** BUILD-FLOFI-INFRA-HARDENING-001 (P06): the private schedules are read and unsealed only for a page somebody sees. */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { HookHarness } from '../test-utils/hook-harness';
const f = vi.hoisted(() => ({ remote: vi.fn(async () => []), account: { accountId: 'a1', journalMode: 'account', sealing: { open: vi.fn() } } }));
vi.mock('react', async original => ({ ...await original<typeof import('react')>(), ...(await import('../test-utils/hook-harness')).hookMocks }));
vi.mock('../privacy/holder', () => ({ cloakAccountFor: () => f.account, refreshCloak: vi.fn(), useCloak: () => ({ address: 'wallet', journalMode: 'account' }) }));
vi.mock('../privacy/journal-sync', () => ({ journalRemote: () => f.remote }));
vi.mock('../state/jupiter-store', () => ({ useJupiter: () => ({}) }));
vi.mock('./private-balance', () => ({ OperationComposer: () => null, BatchComposer: () => null, UnlockButton: () => null, CloakFailure: () => null, useCloakEligibility: () => null, notEligible: () => false }));
import { PrivateSchedules } from './private-schedules';

let host: HookHarness, page: EventTarget & { visibilityState: string };
beforeEach(() => {
  vi.useFakeTimers(); f.remote.mockClear(); host = new HookHarness();
  page = Object.assign(new EventTarget(), { visibilityState: 'visible' });
  vi.stubGlobal('document', page); vi.stubGlobal('window', new EventTarget());
});
afterEach(() => { host.unmount(); vi.unstubAllGlobals(); vi.useRealTimers(); });

it('reads each minute while seen, never while hidden, at once on return, and stops when it closes', async () => {
  host.render(() => PrivateSchedules({ language: 'EN' }));
  expect(f.remote).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(f.remote).toHaveBeenCalledTimes(2);
  page.visibilityState = 'hidden'; page.dispatchEvent(new Event('visibilitychange'));
  await vi.advanceTimersByTimeAsync(10 * 60_000);
  expect(f.remote).toHaveBeenCalledTimes(2);
  // A schedule saved meanwhile is still read: that event is an answer to the person, not a poll.
  window.dispatchEvent(new Event('private-schedules'));
  expect(f.remote).toHaveBeenCalledTimes(3);
  page.visibilityState = 'visible'; page.dispatchEvent(new Event('visibilitychange'));
  expect(f.remote).toHaveBeenCalledTimes(4);
  // Back before the network: no alert from that read. The next minute's read tells, and a good one takes the alert away.
  const alert = () => JSON.stringify(host.render(() => PrivateSchedules({ language: 'EN' }))).includes('"role":"alert"');
  f.remote.mockRejectedValueOnce(new TypeError('Failed to fetch')); page.dispatchEvent(new Event('visibilitychange'));
  await vi.advanceTimersByTimeAsync(1); expect(alert()).toBe(false);
  f.remote.mockRejectedValueOnce(new TypeError('Failed to fetch')); await vi.advanceTimersByTimeAsync(60_000); expect(alert()).toBe(true);
  await vi.advanceTimersByTimeAsync(60_000); expect(alert()).toBe(false);
  const reads = f.remote.mock.calls.length;
  host.unmount();
  await vi.advanceTimersByTimeAsync(10 * 60_000); page.dispatchEvent(new Event('visibilitychange'));
  expect(f.remote).toHaveBeenCalledTimes(reads);
});
