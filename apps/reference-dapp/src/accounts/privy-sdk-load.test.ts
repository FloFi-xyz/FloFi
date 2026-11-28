// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-PERFORMANCE-001 (flofi-security review): the Privy server SDK is loaded on the first Privy call. A load that fails, or a client
 * that cannot be constructed, is an outage on every call (never a verdict on a token, an absent user or a completed freeze/delete), and the
 * next call loads again instead of keeping the failure. The SDK itself is replaced here; privy-server.test.ts covers it for real.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PrivyServerConfig } from './privy-server';

const USER = 'did:privy:cmuser000000000000000000001';
const TOKEN = 'eyJhbGciOiJFUzI1NiJ9.eyJzdWIiOiJ4In0.c2ln';
let construction: 'throws' | 'works' = 'throws', loads = 0;
class FakeClient {
  constructor(readonly options: { appId: string }) { if (construction === 'throws') throw new Error('constructor failed'); }
  utils() { return { auth: () => ({ verifyAccessToken: async () => ({ app_id: this.options.appId, user_id: USER, session_id: 's', issued_at: 1, expiration: 4_102_444_800 }) }) }; }
  users() { return { _get: async () => ({ id: USER, linked_accounts: [] }), freeze: async () => ({}), unfreeze: async () => ({}), delete: async () => ({}) }; }
}
const config = (appId: string): PrivyServerConfig => ({ appId, appSecret: 'test-secret-not-real-0001', apiUrl: 'https://api.privy.io', verificationKey: null,
  apple: false, e2e: false });

afterEach(() => { vi.doUnmock('@privy-io/node'); vi.resetModules(); construction = 'throws'; loads = 0; });

async function load(mode: 'module-fails-once' | 'constructor') {
  vi.resetModules();
  vi.doMock('@privy-io/node', () => { loads++; if (mode === 'module-fails-once' && loads === 1) throw new Error('chunk load failed'); return { PrivyClient: FakeClient }; });
  return import('./privy-server');
}

describe('lazily loaded Privy server SDK', () => {
  it('maps a client that cannot be constructed to an outage on every call, then recovers on the next call', async () => {
    const { createPrivyServer, officialPrivyApi } = await load('constructor');
    const settings = config('cmflofisdkload0000000001'), privy = createPrivyServer(settings, officialPrivyApi(settings));
    await expect(privy.verify(TOKEN)).rejects.toThrow('PRIVY_UNAVAILABLE');
    await expect(privy.user(USER)).rejects.toThrow('PRIVY_UNAVAILABLE');
    await expect(privy.retirement(USER)).rejects.toThrow('PRIVY_UNAVAILABLE');
    await expect(privy.freeze(USER)).rejects.toThrow('PRIVY_UNAVAILABLE');
    await expect(privy.remove(USER)).rejects.toThrow('PRIVY_UNAVAILABLE');
    construction = 'works';
    await expect(privy.verify(TOKEN)).resolves.toMatchObject({ userId: USER });
    await expect(privy.freeze(USER)).resolves.toBeUndefined();
  });
  it('maps an SDK module that fails to load to an outage, not an invalid token, and loads it again on the next call', async () => {
    construction = 'works';
    const { createPrivyServer, officialPrivyApi } = await load('module-fails-once');
    const settings = config('cmflofisdkload0000000002'), privy = createPrivyServer(settings, officialPrivyApi(settings));
    await expect(privy.verify(TOKEN)).rejects.toThrow('PRIVY_UNAVAILABLE');
    await expect(privy.verify(TOKEN)).resolves.toMatchObject({ userId: USER });
  });
  it('loads the SDK once per configuration and shares one client between concurrent first calls', async () => {
    construction = 'works';
    const { officialPrivyApi } = await load('constructor');
    const settings = config('cmflofisdkload0000000003'), api = officialPrivyApi(settings);
    expect(officialPrivyApi(settings)).toBe(api);
    expect(loads).toBe(0);
    await Promise.all([api.verifyAccessToken(TOKEN), api.getUser(USER), api.verifyAccessToken(TOKEN)]);
    expect(loads).toBe(1);
  });
});
