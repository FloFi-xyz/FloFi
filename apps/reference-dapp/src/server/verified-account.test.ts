// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-SECURITY-HARDENING-001: `verifiedAccount` is the account session the store verified (sealed cookie AND unrevoked, unexpired server
 * record, `currentAccountSession`), never a wallet. No database, no session, a revoked/expired record (the store answers null) or any error is
 * "not signed in". It returns only the opaque ids, never the token.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const fake = vi.hoisted(() => ({ host: null as object | null, session: null as unknown, fail: false }));
vi.mock('../accounts/account-host.ts', () => ({
  accountHost: async () => fake.host,
  currentAccountSession: async (host: object | null) => { if (fake.fail) throw new Error('store unavailable'); return host ? fake.session : null; },
}));
const { verifiedAccount } = await import('./verified-account');
const token = { accountId: 'acct_' + 'e'.repeat(32), sessionId: 'f'.repeat(32), method: 'email', loginWallet: null, expiresAt: 4_102_444_800, domain: 'flofi.test' };
beforeEach(() => { fake.host = { store: {} }; fake.session = null; fake.fail = false; });

describe('BUILD-FLOFI-SECURITY-HARDENING-001 verifiedAccount', () => {
  it('is the verified session\'s ids only', async () => {
    fake.session = token;
    expect(await verifiedAccount({})).toEqual({ accountId: token.accountId, sessionId: token.sessionId });
  });
  it('is null without a database, without a verified session (missing, invalid, revoked or expired cookie) or on any failure', async () => {
    fake.host = null; fake.session = token;
    expect(await verifiedAccount({})).toBeNull();
    fake.host = { store: {} }; fake.session = null;
    expect(await verifiedAccount({})).toBeNull();
    fake.fail = true;
    expect(await verifiedAccount({})).toBeNull();
  });
});
