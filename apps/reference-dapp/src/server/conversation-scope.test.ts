// SPDX-License-Identifier: AGPL-3.0-only
/** HOTFIX-P1-FLIGHT-ACCESS-AND-CHAT-RECOVERY-001: the chat's account scope comes only from the server-verified account session. */
import { beforeEach, describe, expect, it, vi } from 'vitest';
const h = vi.hoisted(() => ({ session: null as { accountId: string; method?: string; loginWallet?: string } | null,
  host: {} as object | null, fail: false, catalog: [] as { accountId?: string }[] }));
vi.mock('../accounts/account-host.ts', () => ({ accountHost: async () => { if (h.fail) throw new Error('db down'); return h.host; },
  accountAvailability: () => ({ accounts: true }), currentAccountSession: async (host: object | null) => host ? h.session : null }));
vi.mock('./platform-state-host.ts', () => ({ platformStateHost: async () => ({ tenantId: 'default', db: {} }) }));
vi.mock('../platform/studio-catalog.ts', () => ({ listPublishedStudioIntegrations: async (_db: unknown, tenantId: string, requester: { accountId?: string }) => {
  h.catalog.push(requester); return [{ slug: 'public-network', tenantId, ...requester }];
} }));
import { conversationScopeKey, conversationScopeOf, currentAccountBootstrap, currentConversationScope } from './conversation-scope';
const env = { DATABASE_URL: 'postgres://127.0.0.1/fixture', FLOFI_SESSION_SECRET: 's'.repeat(40) };
beforeEach(() => { h.session = null; h.host = {}; h.fail = false; h.catalog = []; });

describe('conversation scope of this request', () => {
  it('is the tenant and verified account digest, and null without an account session, accounts or database', async () => {
    expect(await currentConversationScope({})).toBeNull();
    expect(await currentConversationScope(env)).toBeNull();
    h.session = { accountId: 'acct_0123456789abcdef0123456789abcdef' };
    expect(await currentConversationScope(env)).toBe(conversationScopeOf(conversationScopeKey(env), 'default', 'acct_0123456789abcdef0123456789abcdef'));
    // Keyed: another deployment secret gives another scope for the same account; an invalid secret keeps the chat in memory only.
    expect(await currentConversationScope({ ...env, FLOFI_SESSION_SECRET: 't'.repeat(40) })).not.toBe(await currentConversationScope(env));
    expect(await currentConversationScope({ ...env, FLOFI_SESSION_SECRET: 'short' })).toBeNull();
    h.host = null; expect(await currentConversationScope(env)).toBeNull();
    h.host = {}; h.fail = true; expect(await currentConversationScope(env)).toBeNull();
  });
  it('BUILD-FLOFI-LIVE-CANVAS-WALLET-ACTIVITY-001: the same verified read gives the Settings menu its account presence; unknown on failure, never assumed', async () => {
    expect((await currentAccountBootstrap({})).accountPresence).toEqual({ accounts: false, signedIn: false });
    h.host = null; expect((await currentAccountBootstrap(env)).accountPresence).toEqual({ accounts: false, signedIn: false });
    h.host = {}; expect(await currentAccountBootstrap(env)).toEqual({ conversationScope: null, accountPresence: { accounts: true, signedIn: false } });
    h.session = { accountId: 'acct_0123456789abcdef0123456789abcdef' };
    expect(await currentAccountBootstrap(env)).toEqual({ conversationScope: conversationScopeOf(conversationScopeKey(env), 'default', 'acct_0123456789abcdef0123456789abcdef'),
      accountPresence: { accounts: true, signedIn: true } });
    // A chat-scope key that cannot be derived keeps the chat in memory only, without hiding the verified session.
    expect(await currentAccountBootstrap({ ...env, FLOFI_SESSION_SECRET: 'short' })).toEqual({ conversationScope: null, accountPresence: { accounts: true, signedIn: true } });
    h.fail = true; expect(await currentAccountBootstrap(env)).toEqual({ conversationScope: null, accountPresence: null });
  });
  it('BUILD-FLOFI-STUDIO-UNIVERSAL-002: lists PUBLIC Studio metadata without accounts and scopes PRIVATE entries to the verified session only', async () => {
    expect(await currentAccountBootstrap(env)).not.toHaveProperty('publishedIntegrations');
    expect(h.catalog).toEqual([]);
    h.host = null;
    expect((await currentAccountBootstrap(env, true)).publishedIntegrations).toEqual([{ slug: 'public-network', tenantId: 'default' }]);
    h.host = {};
    expect((await currentAccountBootstrap(env, true)).publishedIntegrations).toEqual([{ slug: 'public-network', tenantId: 'default' }]);
    h.session = { accountId: 'acct_0123456789abcdef0123456789abcdef' };
    expect(await currentAccountBootstrap(env, true)).toMatchObject({ accountPresence: { accounts: true, signedIn: true },
      publishedIntegrations: [{ slug: 'public-network', accountId: 'acct_0123456789abcdef0123456789abcdef' }] });
    expect(h.catalog).toEqual([{}, {}, { accountId: 'acct_0123456789abcdef0123456789abcdef' }]);
  });
  it('seeds only the Credentials document from the verified account, without rereading the session', async () => {
    const view = vi.fn().mockResolvedValue({ name: 'Owner' });
    h.host = { service: { view }, privy: null };
    expect(await currentAccountBootstrap(env, true, true)).not.toHaveProperty('credentialsAccount');
    h.session = { accountId: 'acct_0123456789abcdef0123456789abcdef' };
    expect(await currentAccountBootstrap(env, true)).not.toHaveProperty('credentialsAccount');
    expect(await currentAccountBootstrap(env, true, true)).toMatchObject({ credentialsAccount: { account: { name: 'Owner' } } });
    expect(view).toHaveBeenCalledExactlyOnceWith(h.session);
    view.mockRejectedValueOnce(new Error('unavailable'));
    expect(await currentAccountBootstrap(env, true, true)).not.toHaveProperty('credentialsAccount');
  });
  it('provides the exact public login wallet from the current verified session', async () => {
    const accountId = 'acct_0123456789abcdef0123456789abcdef';
    const address = 'So11111111111111111111111111111111111111112';
    h.session = { accountId, method: 'solana', loginWallet: address };
    expect((await currentAccountBootstrap(env)).loginWallet).toEqual({ ecosystem: 'solana', address });
    h.session = { accountId, method: 'solana' };
    expect((await currentAccountBootstrap(env)).loginWallet).toEqual({ ecosystem: 'solana' });
    h.session = { accountId, method: 'google' };
    expect((await currentAccountBootstrap(env)).loginWallet).toBeUndefined();
  });
});
