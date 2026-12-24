// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-AI-ORCHESTRATION-001: the account actions of a page that names the account it was loaded for. The session follows the browser, so another tab may have signed in to a second account: its
 * wallets are then neither renamed, removed nor read. The digest is the real one (`server/conversation-scope.ts`); the session and the store are fakes, and nothing is stored.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const fake = vi.hoisted(() => ({ session: null as { accountId: string } | null, touched: [] as string[], tenants: 0, tenant: async (): Promise<string> => 'default' }));
const touch = (name: string, value?: unknown) => async (...args: unknown[]) => { fake.touched.push([name, ...args.map(arg => typeof arg === 'object' && arg ? (arg as { accountId?: string }).accountId : arg)].join(' ')); return value; };
vi.mock('next/headers', () => ({ headers: async () => new Headers(), cookies: async () => ({ get: () => undefined, set: () => undefined }) }));
vi.mock('../accounts/account-host', () => ({ accountAvailability: () => ({ accounts: true, managedWallets: true }), currentAccountSession: async () => fake.session,
  accountHost: async () => ({ privy: null, store: { renameWallet: touch('rename'), removeWallet: touch('remove') }, service: { view: touch('view', { accountId: 'x', wallets: [] }), ownedBitcoinWallets: touch('bitcoin', ['bc1q']) } }) }));
vi.mock('../server/platform-state-host', () => ({ platformStateHost: async () => { fake.tenants += 1; return { db: {}, tenantId: await fake.tenant() }; } }));
vi.mock('../server/bitcoin-wallet/ownership', () => ({ externalBitcoinWallet: async (_host: unknown, session: { accountId: string }) => { fake.touched.push(`external ${session.accountId}`); return { address: null, linked: false }; }, provenBitcoinWallet: vi.fn() }));
const { accountState, bitcoinWalletList, removeAccountWallet, renameAccountWallet } = await import('./account-action'), { conversationScopeKey, conversationScopeOf } = await import('../server/conversation-scope');

const OWN = '0x' + 'a1'.repeat(20), ID = `evm:${OWN}`, of = (account: string) => conversationScopeOf(conversationScopeKey(process.env), 'default', account);
const all = (...scope: (string | null)[]) => [() => renameAccountWallet(ID, 'Cofre', ...scope), () => removeAccountWallet(ID, ...scope), () => bitcoinWalletList('token', ...scope)];
beforeEach(() => { vi.stubEnv('FLOFI_SESSION_SECRET', 's'.repeat(40)); fake.session = { accountId: 'acct_mine' }; fake.touched = []; fake.tenants = 0; fake.tenant = async () => 'default'; });
afterEach(() => { vi.unstubAllEnvs(); });

describe('the account a page was loaded for', () => {
  it('is the one of the session, or none of its wallets is read or changed', async () => {
    for (const scope of [of('acct_other'), null, '', 'acct_mine']) {
      for (const action of all(scope)) expect(await action()).toEqual({ ok: false, code: 'ACCOUNT_SESSION_CHANGED' });
      // The page learns that it is another account's, and nothing about that one.
      expect(await accountState(scope)).toEqual({ availability: { accounts: true, managedWallets: true }, account: null, privy: null, accountChanged: true });
    }
    // A wallet id that is not one says nothing about whose session it is either.
    expect(await renameAccountWallet('nonsense', 'Cofre', of('acct_other'))).toEqual({ ok: false, code: 'ACCOUNT_SESSION_CHANGED' }); expect(fake.touched).toEqual([]);
    for (const action of all(of('acct_mine'))) expect(await action()).toMatchObject({ ok: true });
    expect(await accountState(of('acct_mine'))).toEqual({ availability: { accounts: true, managedWallets: true }, account: { accountId: 'x', wallets: [] }, privy: null });
    expect(fake.touched).toEqual([`rename acct_mine evm ${OWN} Cofre`, `remove acct_mine evm ${OWN}`, 'external acct_mine', 'bitcoin acct_mine token', 'view acct_mine']);
  });
  it('unnamed, is the one signed in, with no more read than before', async () => {
    fake.session = { accountId: 'acct_other' }; for (const action of all()) expect(await action()).toMatchObject({ ok: true }); expect((await accountState()).account).not.toBeNull();
    expect(fake.touched).toEqual([`rename acct_other evm ${OWN} Cofre`, `remove acct_other evm ${OWN}`, 'external acct_other', 'bitcoin acct_other token', 'view acct_other']); expect(fake.tenants).toBe(0);
  });
  it('signed out, is no account at all, whatever is named', async () => {
    fake.session = null; for (const action of [...all(), ...all(of('acct_mine')), ...all(null)]) expect(await action()).toEqual({ ok: false, code: 'ACCOUNT_SESSION_REQUIRED' });
    expect(await accountState(of('acct_mine'))).toEqual({ availability: { accounts: true, managedWallets: true }, account: null, privy: null }); expect(fake.touched).toEqual([]);
  });
  it('that cannot be compared now is not said to be another one, and nothing is read or changed', async () => {
    fake.tenant = async () => { throw Error('connection reset'); }; for (const action of all(of('acct_mine'))) expect(await action()).toMatchObject({ ok: false }); expect(await accountState(of('acct_mine'))).toMatchObject({ account: null, accountUnavailable: true });
    expect(await renameAccountWallet(ID, 'Cofre', of('acct_mine'))).toEqual({ ok: false, code: 'ACCOUNT_REQUEST_FAILED' }); expect(fake.touched).toEqual([]);
  });
});
