// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-PRODUCT-FIX-004 (P02): the deployment's probes in one server action per page, shared by every store; a failed probe rejects where the
 * store's own call rejected and makes the next caller ask again; identical in-flight wallet-session reads share one request and are never kept.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const f = vi.hoisted(() => ({ calls: 0, failing: false, sessions: 0 }));
vi.mock('../app/capability-action', () => ({ deploymentCapabilities: async () => {
  f.calls += 1;
  return { acrossInfo: { ok: true, value: { ok: true, value: { liveQuoteAvailable: false } } }, copilotStatus: f.failing ? { ok: false } : { ok: true, value: { mode: 'live', agent: true } } };
} }));
vi.mock('../app/wallet-session-action', () => ({ walletSessionStatus: async () => { f.sessions += 1; await new Promise(resolve => setTimeout(resolve, 1)); return { account: '0xabc' }; },
  solanaSessionStatus: async () => null }));
const { deploymentCapability, resetCapabilitySnapshot } = await import('./capability-snapshot');
const { sharedWalletSession } = await import('./session-status');

beforeEach(() => { resetCapabilitySnapshot(); f.calls = 0; f.failing = false; f.sessions = 0; });

describe('P02 deployment capability snapshot', () => {
  it('every store reads its probe from one server action for the page', async () => {
    const [status, across] = await Promise.all([deploymentCapability('copilotStatus'), deploymentCapability('acrossInfo')]);
    expect(status).toEqual({ mode: 'live', agent: true });
    expect(across).toEqual({ ok: true, value: { liveQuoteAvailable: false } });
    await deploymentCapability('copilotStatus');
    expect(f.calls).toBe(1);
  });
  it('a failed probe rejects for its store, and the next caller asks again', async () => {
    f.failing = true;
    await expect(deploymentCapability('copilotStatus')).rejects.toThrow('CAPABILITY_UNAVAILABLE');
    expect(await deploymentCapability('acrossInfo')).toMatchObject({ ok: true });
    f.failing = false;
    expect(await deploymentCapability('copilotStatus')).toEqual({ mode: 'live', agent: true });
    // Each answer with a failed probe was dropped: three reads, the last one complete (and kept).
    expect(f.calls).toBe(3);
    await deploymentCapability('acrossInfo');
    expect(f.calls).toBe(3);
  });
  it('identical wallet-session reads in flight share one request; a later read asks again', async () => {
    const [a, b, c] = await Promise.all([sharedWalletSession(), sharedWalletSession(), sharedWalletSession()]);
    expect([a, b, c]).toEqual([{ account: '0xabc' }, { account: '0xabc' }, { account: '0xabc' }]);
    expect(f.sessions).toBe(1);
    await sharedWalletSession();
    expect(f.sessions).toBe(2);
  });
});
