// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BTC-NATIVE-001 (Bitcoin Address Book): the Saved Recipients server action refuses a Bitcoin address on a deployment without migration 0040
 * BEFORE the account's write bucket is counted (and before the store is asked to write), with its own closed code; EVM and Solana saves are
 * unchanged; a Bitcoin recipient's status is always EXTERNAL (FloFi connects no Bitcoin wallet). The session, store and rate limit are fakes.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const BTC = 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4', EVM = '0x52908400098527886e0f7030069857d2e4169ee7', at = '2026-11-30T12:00:00.000Z';
const fake = vi.hoisted(() => ({
  bitcoin: false, allow: vi.fn(async () => true), create: vi.fn(), wallets: [] as { namespace: string; address: string }[],
}));
vi.mock('next/headers', () => ({ headers: async () => new Headers({ 'x-flofi-pathname': '/app/credentials' }) }));
vi.mock('../accounts/account-host', () => ({
  accountHost: async () => ({ store: { walletAddresses: async () => fake.wallets } }), currentAccountSession: async () => ({ accountId: 'acct_fixture' }) }));
vi.mock('../server/platform-state-host', () => ({ platformStateHost: async () => ({ db: {}, tenantId: 'default' }) }));
vi.mock('../server/session-principal', () => ({ currentWalletPrincipals: async () => fake.wallets }));
vi.mock('../platform/fixed-window', () => ({ fixedWindow: () => ({ allow: fake.allow }) }));
vi.mock('../accounts/recipient-store', () => ({ createRecipientStore: () => ({
  available: async () => true, ecosystemAvailable: async (ecosystem: string) => ecosystem !== 'BITCOIN' || fake.bitcoin, create: fake.create }) }));
const { saveRecipient } = await import('./recipient-action');

const row = (address: string, ecosystem: string) => ({ id: `rcp_${'a'.repeat(26)}`, label: 'Cofre frio', address, ecosystem, createdAt: at, updatedAt: at });
beforeEach(() => {
  fake.bitcoin = false; fake.wallets = []; fake.allow.mockClear(); fake.create.mockReset();
  fake.create.mockImplementation(async (_account: string, input: { address: string; ecosystem: string }) => ({ created: true, recipient: row(input.address, input.ecosystem) }));
});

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
