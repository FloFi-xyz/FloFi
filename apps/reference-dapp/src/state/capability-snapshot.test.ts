// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-PRODUCT-FIX-004 (P02): the deployment's probes in one server action per page, answering each store's first read; a probe it does not
 * hold, and a later read of an answer not worth reusing, go through that probe's own action alone; identical in-flight wallet-session reads share one request and are never kept.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const f = vi.hoisted(() => ({ calls: 0, failing: false, sessions: 0, own: 0, ownModes: 0, modes: { mainnet: 'live' } as Record<string, string> }));
vi.mock('../app/capability-action', () => ({ deploymentCapabilities: async () => {
  f.calls += 1;
  return { acrossInfo: { ok: true, value: { ok: true, value: { liveQuoteAvailable: false } } }, automationsAvailability: f.failing ? { ok: false } : { ok: true, value: { enabled: true, code: null } },
    routerModes: { ok: true, value: f.modes } };
} }));
vi.mock('../app/router-action', () => ({ crossChainRouterModes: async () => { f.ownModes += 1; return { mainnet: 'live' }; } }));
vi.mock('../app/automation-action', () => ({ automationsAvailability: async () => { f.own += 1; return { enabled: true, code: 'OWN' }; } }));
vi.mock('../app/wallet-session-action', () => ({ walletSessionStatus: async () => { f.sessions += 1; await new Promise(resolve => setTimeout(resolve, 1)); return { account: '0xabc' }; },
  solanaSessionStatus: async () => null }));
const { deploymentCapability, resetCapabilitySnapshot, CAPABILITY_SNAPSHOT_MAX_AGE_MS } = await import('./capability-snapshot');
const { sharedWalletSession } = await import('./session-status');

beforeEach(() => { resetCapabilitySnapshot(); f.calls = 0; f.failing = false; f.sessions = 0; f.own = 0; f.ownModes = 0; f.modes = { mainnet: 'live' }; });

describe('P02 deployment capability snapshot', () => {
  it('every store reads its probe from one server action for the page; simultaneous reads of a probe share one request', async () => {
    const [status, again, across] = await Promise.all([deploymentCapability('automationsAvailability'), deploymentCapability('automationsAvailability'), deploymentCapability('acrossInfo')]);
    expect(status).toEqual({ enabled: true, code: null });
    expect(again).toBe(status);
    expect(across).toEqual({ ok: true, value: { liveQuoteAvailable: false } });
    expect(f.calls).toBe(1);
    expect(f.own).toBe(0);
  });
  it('a later read of a probe asks its own action, as the store did on every mount before; the batch is never asked again', async () => {
    await deploymentCapability('automationsAvailability');
    expect(await deploymentCapability('automationsAvailability')).toEqual({ enabled: true, code: 'OWN' });
    expect(f.own).toBe(1);
    expect(f.calls).toBe(1);
  });
  it('a store that first asks long after the page loaded does not get the page-load answer: it asks its own action (security review)', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(1_000_000);
      await deploymentCapability('acrossInfo');
      vi.setSystemTime(1_000_000 + CAPABILITY_SNAPSHOT_MAX_AGE_MS);
      expect(await deploymentCapability('routerModes')).toEqual({ mainnet: 'live' });
      expect(f.ownModes).toBe(0);
      vi.setSystemTime(1_000_000 + CAPABILITY_SNAPSHOT_MAX_AGE_MS + 1);
      expect(await deploymentCapability('automationsAvailability')).toEqual({ enabled: true, code: 'OWN' });
      expect(f.own).toBe(1); expect(f.calls).toBe(1);
    } finally { vi.useRealTimers(); }
  });
  it('a probe the shared answer does not hold (failed, refused or late) is asked through its own action alone; the other probes are not repeated', async () => {
    f.failing = true;
    expect(await deploymentCapability('automationsAvailability')).toEqual({ enabled: true, code: 'OWN' });
    expect(f.own).toBe(1);
    expect(await deploymentCapability('acrossInfo')).toMatchObject({ ok: true });
    expect(f.calls).toBe(1);
  });
  it('an enabled flow is reused for the page; an off answer (possibly momentary) is asked again through its own action', async () => {
    f.modes = { mainnet: 'live' };
    await deploymentCapability('routerModes'); await deploymentCapability('routerModes');
    expect(f.ownModes).toBe(0);
    resetCapabilitySnapshot(); f.modes = { mainnet: 'off' };
    expect(await deploymentCapability('routerModes')).toEqual({ mainnet: 'off' });
    expect(await deploymentCapability('routerModes')).toEqual({ mainnet: 'live' });
    expect(f.ownModes).toBe(1);
    // The own action answered enabled: reused from here on.
    await deploymentCapability('routerModes');
    expect(f.ownModes).toBe(1);
  });
  it('identical wallet-session reads in flight share one request; a later read asks again', async () => {
    const [a, b, c] = await Promise.all([sharedWalletSession(), sharedWalletSession(), sharedWalletSession()]);
    expect([a, b, c]).toEqual([{ account: '0xabc' }, { account: '0xabc' }, { account: '0xabc' }]);
    expect(f.sessions).toBe(1);
    await sharedWalletSession();
    expect(f.sessions).toBe(2);
  });
});
