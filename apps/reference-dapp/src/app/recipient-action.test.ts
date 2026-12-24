// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BTC-NATIVE-001 (Bitcoin Address Book): the Saved Recipients server action refuses a Bitcoin address on a deployment without migration 0040
 * BEFORE the account's write bucket is counted (and before the store is asked to write), with its own closed code; EVM and Solana saves are
 * unchanged; a Bitcoin recipient's status is always EXTERNAL (FloFi connects no Bitcoin wallet). The session, store and rate limit are fakes.
 *
 * BUILD-FLOFI-AI-ORCHESTRATION-001: a caller that names the account its page was loaded for is refused when the session is another one's, before anything is counted, read or written.
 * The digest it names is the real one (`server/conversation-scope.ts`).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const BTC = 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4', EVM = '0x52908400098527886e0f7030069857d2e4169ee7', at = '2026-11-30T12:00:00.000Z';
const fake = vi.hoisted(() => ({
  bitcoin: false, allow: vi.fn(async (bucket: string) => bucket.length > 0), create: vi.fn(), wallets: [] as { namespace: string; address: string }[],
  session: 'acct_fixture' as string | null, path: '/app/credentials', touched: [] as string[],
}));
vi.mock('next/headers', () => ({ headers: async () => new Headers({ 'x-flofi-pathname': fake.path }) }));
vi.mock('../accounts/account-host', () => ({
  accountHost: async () => ({ store: { walletAddresses: async () => { fake.touched.push('wallets'); return fake.wallets; } } }), currentAccountSession: async () => fake.session && { accountId: fake.session } }));
vi.mock('../server/platform-state-host', () => ({ platformStateHost: async () => ({ db: {}, tenantId: 'default' }) }));
vi.mock('../server/session-principal', () => ({ currentWalletPrincipals: async () => fake.wallets }));
vi.mock('../platform/fixed-window', () => ({ fixedWindow: () => ({ allow: fake.allow }) }));
vi.mock('../accounts/recipient-store', () => ({ createRecipientStore: () => ({
  available: async () => { fake.touched.push('available'); return true; }, ecosystemAvailable: async (ecosystem: string) => ecosystem !== 'BITCOIN' || fake.bitcoin, create: fake.create,
  list: async (account: string) => { fake.touched.push(`list ${account}`); return [row(EVM, 'EVM')]; }, rename: async (account: string, id: string, label: string) => { fake.touched.push(`rename ${account} ${id}`); return { ...row(EVM, 'EVM'), label }; },
  remove: async (account: string, id: string) => { fake.touched.push(`remove ${account} ${id}`); } }) }));
const { listSavedRecipients, removeSavedRecipient, renameSavedRecipient, saveRecipient } = await import('./recipient-action');
const { conversationScopeKey, conversationScopeOf } = await import('../server/conversation-scope'), { EMBEDDED_APPROVAL_PATH } = await import('../server/embedded-approval');

const row = (address: string, ecosystem: string) => ({ id: `rcp_${'a'.repeat(26)}`, label: 'Cofre frio', address, ecosystem, createdAt: at, updatedAt: at });
beforeEach(() => {
  fake.bitcoin = false; fake.wallets = []; fake.session = 'acct_fixture'; fake.path = '/app/credentials'; fake.touched = []; fake.allow.mockClear(); fake.create.mockReset(); vi.stubEnv('FLOFI_SESSION_SECRET', 's'.repeat(40));
  fake.create.mockImplementation(async (_account: string, input: { address: string; ecosystem: string }) => ({ created: true, recipient: row(input.address, input.ecosystem) }));
});
afterEach(() => { vi.unstubAllEnvs(); });

describe('BTC-NATIVE-001 saveRecipient: Bitcoin before and after migration 0040', () => {
  it('without 0040 a Bitcoin address (stated or inferred, in any Bech32 case) is RECIPIENT_ECOSYSTEM_UNAVAILABLE before any write is counted', async () => {
    for (const input of [{ label: 'Cofre frio', address: BTC, ecosystem: 'BITCOIN' as const }, { label: 'Cofre frio', address: BTC }, { label: 'Cofre frio', address: BTC.toUpperCase() }])
      expect(await saveRecipient(input)).toEqual({ ok: false, code: 'RECIPIENT_ECOSYSTEM_UNAVAILABLE' });
    expect(fake.allow).not.toHaveBeenCalled();
    expect(fake.create).not.toHaveBeenCalled();
  });
  it('EVM saves are unchanged on the same deployment: one write counted, then the store', async () => {
    expect(await saveRecipient({ label: 'Maria', address: EVM })).toMatchObject({ ok: true, value: { address: EVM, ecosystem: 'EVM', status: 'EXTERNAL' } });
    expect(fake.allow).toHaveBeenCalledTimes(1);
    expect(fake.create).toHaveBeenCalledWith('acct_fixture', { label: 'Maria', address: EVM, ecosystem: 'EVM' });
  });
  it('with 0040 the Bitcoin save reaches the store, and its status is EXTERNAL whatever wallets are listed', async () => {
    fake.bitcoin = true; fake.wallets = [{ namespace: 'bip122', address: BTC }, { namespace: 'eip155', address: BTC }, { namespace: 'solana', address: BTC }];
    expect(await saveRecipient({ label: 'Cofre frio', address: BTC })).toEqual({ ok: true, value: { ...row(BTC, 'BITCOIN'), status: 'EXTERNAL' } });
    expect(fake.allow).toHaveBeenCalledTimes(1);
    expect(fake.create).toHaveBeenCalledWith('acct_fixture', { label: 'Cofre frio', address: BTC, ecosystem: 'BITCOIN' });
  });
});

describe('the account a page was loaded for', () => {
  const of = (account: string, tenant = 'default') => conversationScopeOf(conversationScopeKey(process.env), tenant, account), ID = `rcp_${'a'.repeat(26)}`;
  const all = (...scope: (string | null)[]) => [() => listSavedRecipients(...scope), () => saveRecipient({ label: 'Maria', address: EVM }, ...scope), () => renameSavedRecipient(ID, 'Mãe', ...scope), () => removeSavedRecipient(ID, ...scope)];
  it('is the one of the session, or nothing is counted, read or written', async () => {
    // Another account signed in meanwhile, another deployment's or tenant's page, a page loaded signed out, and what is no digest at all.
    for (const scope of [of('acct_other'), of('acct_fixture', 'tenant-2'), null, '', 'acct_fixture', { toString: () => of('acct_fixture') } as unknown as string]) for (const action of all(scope)) expect(await action()).toEqual({ ok: false, code: 'ACCOUNT_SESSION_CHANGED' });
    expect(fake.touched).toEqual([]); expect(fake.allow).not.toHaveBeenCalled(); expect(fake.create).not.toHaveBeenCalled();
    // The digest only compares: naming the other account's never reaches it, and naming one's own reaches the session's.
    for (const action of all(of('acct_fixture'))) expect(await action()).toMatchObject({ ok: true });
    expect(fake.create).toHaveBeenCalledExactlyOnceWith('acct_fixture', expect.anything()); expect(fake.touched.filter(call => / /.test(call))).toEqual(['list acct_fixture', `rename acct_fixture ${ID}`, `remove acct_fixture ${ID}`]); expect(fake.allow.mock.calls.map(([bucket]) => bucket)).toEqual(Array(3).fill('recipients:acct_fixture'));
  });
  it('unnamed, is the one signed in, as the pages always asked', async () => {
    fake.session = 'acct_other'; for (const action of all()) expect(await action()).toMatchObject({ ok: true });
    expect(fake.create).toHaveBeenCalledExactlyOnceWith('acct_other', { label: 'Maria', address: EVM, ecosystem: 'EVM' });
  });
  it('signed out, or on the approval page, is no account at all, whatever is named', async () => {
    fake.session = null; for (const action of [...all(), ...all(of('acct_fixture')), ...all(null)]) expect(await action()).toEqual({ ok: false, code: 'ACCOUNT_SESSION_REQUIRED' });
    fake.session = 'acct_fixture'; fake.path = EMBEDDED_APPROVAL_PATH; for (const action of all(of('acct_fixture'))) expect(await action()).toEqual({ ok: false, code: 'ACCOUNT_SESSION_REQUIRED' });
    expect(fake.touched).toEqual([]); expect(fake.allow).not.toHaveBeenCalled(); expect(fake.create).not.toHaveBeenCalled();
  });
  it('that cannot be compared is refused', async () => {
    const mine = of('acct_fixture'); vi.stubEnv('FLOFI_SESSION_SECRET', 'short'); for (const action of [...all(mine), ...all(null)]) expect(await action()).toEqual({ ok: false, code: 'ACCOUNT_SESSION_CHANGED' }); expect(fake.touched).toEqual([]);
  });
});
