// SPDX-License-Identifier: AGPL-3.0-only
/** FLOFI-PRODUCT-FIX-013 (P02): the answer a page gets when the person comes back says whether the account is the same, never which one it is. */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ host: {} as object | null, session: null as object | null, fail: false }));
vi.mock('../../../../accounts/account-host', () => ({ accountHost: async () => h.host, currentAccountSession: async (host: object | null, _env: unknown, unread: string) => {
  if (h.fail) { if (unread === 'throw') throw new Error('db down'); return null; } return host && h.session; } }));
vi.mock('../../../../accounts/account-scope', () => ({ assertAccountScope: (scope: unknown, tenant: string, account: string) => { if (scope !== `${tenant}:${account}`) throw new Error('ACCOUNT_SESSION_CHANGED'); } }));
vi.mock('../../../../server/platform-state-host', () => ({ platformStateHost: async () => ({ tenantId: 't' }) }));
vi.mock('../../../wallet-session-action', () => ({ walletSessionStatus: async () => ({ account: '0xa', expiresAt: 'later' }), solanaSessionStatus: async () => null }));
const { GET } = await import('./route');
const get = (scope: string | null, site: string | null = 'same-origin', query = '') => GET(new Request(`https://flofi.test/api/account/return${query}`,
  { headers: { ...site ? { 'sec-fetch-site': site } : {}, ...scope === null ? {} : { 'x-flofi-conversation-scope': scope } } }));
const account = async (scope: string | null) => (await (await get(scope)).json()).value.account;

describe('GET /api/account/return', () => {
  beforeEach(() => { h.host = {}; h.session = { accountId: 'one' }; h.fail = false; });
  it('is the same only for the account the page names, or for none when it was loaded signed out', async () => {
    expect(await account('t:one')).toBe('SAME'); expect(await account('t:two')).toBe('OTHER'); expect(await account('signed-out')).toBe('OTHER'); expect(await account(null)).toBe('UNKNOWN');
    h.session = null; expect(await account('t:one')).toBe('OTHER'); expect(await account('signed-out')).toBe('SAME');
    h.host = null; expect(await account('signed-out')).toBe('SAME');
  });
  it('an account that cannot be read is never the same, and the wallet sessions are answered all the same', async () => {
    h.fail = true; const response = await get('t:one');
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(await response.json()).toEqual({ ok: true, value: { account: 'UNKNOWN', wallet: { account: '0xa', expiresAt: 'later' }, solana: null } });
    expect(await account('signed-out')).toBe('UNKNOWN');
  });
  it('names no account, and refuses another site and any query', async () => {
    expect(JSON.stringify(await (await get('t:two')).json())).not.toContain('one');
    expect((await get('t:one', 'cross-site')).status).toBe(403); expect((await get('t:one', 'same-origin', '?x=1')).status).toBe(400);
  });
});
