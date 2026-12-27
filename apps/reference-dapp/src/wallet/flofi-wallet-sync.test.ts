// SPDX-License-Identifier: AGPL-3.0-only
// BUILD-FLOFI-AUTH-WALLETS-001: FloFi Wallet entries follow the account: one EVM provider and one Solana wallet per managed address,
// retired when the address leaves, and nothing at all inside an embedding frame.
import { afterEach, describe, expect, it, vi } from 'vitest';

const EVM_A = '0x' + 'a'.repeat(40), EVM_B = '0x' + 'b'.repeat(40), SOL = '7'.repeat(32) + 'abcd';
const info = vi.hoisted(() => ({ value: null as unknown, unread: false }));
vi.mock('../app/flofi-wallet-action', () => ({ floFiWalletInfo: async () => info.unread ? { ok: false, code: 'FLOFI_WALLET_UNAVAILABLE' } : { ok: true, value: info.value }, floFiWalletHandoff: async () => ({ ok: false, code: 'X' }),
  floFiEvmPendingNonce: async () => ({ ok: false, code: 'X' }), floFiEvmFees: async () => ({ ok: false, code: 'X' }), floFiEvmBroadcast: async () => ({ ok: false, code: 'X' }),
  floFiEvmAtomic: async () => ({ ok: false, code: 'X' }), floFiEvmBatchReceipt: async () => ({ ok: false, code: 'X' }) }));
async function load(framed = false) {
  vi.resetModules();
  const target = Object.assign(new EventTarget(), { localStorage: { getItem: () => null, setItem: () => undefined } });
  Object.assign(target, { self: target, top: framed ? {} : target });
  vi.stubGlobal('window', target);
  return { sync: await import('./flofi-wallet-sync'), evm: await import('./evm-discovery'), solana: await import('./solana-wallet'), channel: await import('./flofi-wallet-channel') };
}
afterEach(() => { vi.unstubAllGlobals(); vi.resetModules(); });

describe('FloFi Wallet entries', () => {
  it('registers one entry per managed address, names them apart, and retires removed ones', async () => {
    const { sync, evm, solana, channel } = await load();
    info.value = { walletOrigin: 'https://wallet.flofi.test', wallets: [{ ecosystem: 'evm', address: EVM_A, label: 'A' }, { ecosystem: 'evm', address: EVM_B, label: 'B' },
      { ecosystem: 'solana', address: SOL, label: 'S' }] };
    await sync.syncFloFiWallets({ force: true });
    expect(channel.floFiWalletSnapshot().configured).toBe(true);
    expect(evm.evmWalletEntries().map(entry => entry.choice.name)).toEqual(['FloFi Wallet 0xaaaa…aaaa', 'FloFi Wallet 0xbbbb…bbbb']);
    expect(solana.solanaWalletChoices('solana:mainnet').map(choice => choice.name)).toEqual(['FloFi Wallet']);
    expect(evm.evmWalletEntries().every(entry => sync.isFloFiWalletChoice(entry.choice))).toBe(true);
    expect(sync.isFloFiWalletChoice({ ecosystem: 'solana', key: 'FloFi Wallet' })).toBe(true);
    expect(sync.isFloFiWalletChoice({ ecosystem: 'solana', key: 'Phantom' })).toBe(false);
    const first = evm.evmWalletEntries()[0]!.provider;
    info.value = { walletOrigin: 'https://wallet.flofi.test', wallets: [{ ecosystem: 'evm', address: EVM_A, label: 'A' }] };
    await sync.syncFloFiWallets({ force: true });
    expect(evm.evmWalletEntries().map(entry => entry.provider)).toEqual([first]);
    expect(solana.solanaWalletChoices()).toEqual([]);
    info.value = null;
    await sync.syncFloFiWallets({ force: true });
    expect(evm.evmWalletEntries()).toEqual([]);
    expect(channel.floFiWalletSnapshot().configured).toBe(false);
  });
  it('reuses an in-flight read only when both verified ecosystems match', async () => {
    const { sync } = await load();
    const wallets = [{ ecosystem: 'evm', address: EVM_A }, { ecosystem: 'solana', address: SOL }] as const;
    info.value = { wallets };
    const pending = sync.syncFloFiWallets({ force: true });
    info.value = { wallets: [wallets[0]] };
    await Promise.all([pending, sync.refreshVerifiedInventory(wallets)]);
    expect(sync.floFiWalletProviderKey('solana', SOL)).toBeTruthy();
    await sync.refreshVerifiedInventory([wallets[0]]);
    expect(sync.floFiWalletProviderKey('solana', SOL)).toBeNull();
  });
  // BUILD-FLOFI-WALLET-PARITY-MASTER-001 (P07): the server now answers a session it could not read with an error (floFiWalletInfo), and only a real sign-out retires.
  it('keeps the connected wallets when the account could not be read, and retires them on a real sign-out', async () => {
    const { sync, solana } = await load();
    info.value = { walletOrigin: null, wallets: [{ ecosystem: 'solana', address: SOL, label: 'S' }] };
    await sync.syncFloFiWallets({ force: true });
    const session = await solana.connectSolanaWallet('FloFi Wallet'), changed = vi.fn();
    solana.subscribeSolanaSession(session, changed);
    info.unread = true; info.value = null;
    try { await sync.syncFloFiWallets({ force: true }); } finally { info.unread = false; }
    expect(solana.isSolanaSessionActive(session)).toBe(true);
    expect(solana.solanaSessionCanSign(session)).toBe(true);
    expect(changed).not.toHaveBeenCalled();
    await sync.syncFloFiWallets({ force: true });
    expect(solana.isSolanaSessionActive(session)).toBe(false);
    expect(solana.solanaSessionCanSign(session)).toBe(false);
    expect(changed).toHaveBeenCalledWith(null);
  });
  it('BUILD-FLOFI-WALLET-PARITY-MASTER-001 (P09): one of several Solana wallets is remembered and saved by the name it is listed with', async () => {
    const { sync, solana } = await load(), store = new Map<string, string>(), other = '8'.repeat(32) + 'dcba';
    Object.assign(window, { localStorage: { getItem: (key: string) => store.get(key) ?? null, setItem: (key: string, value: string) => { store.set(key, value); } } });
    info.value = { walletOrigin: null, wallets: [{ ecosystem: 'solana', address: SOL, label: 'S' }, { ecosystem: 'solana', address: other, label: 'T' }] };
    await sync.syncFloFiWallets({ force: true });
    const { updateWalletPreference, walletPreference } = await import('./wallet-registry'), { addWalletReference, EMPTY_CREDENTIALS } = await import('../domain/credentials');
    const names = solana.solanaWalletChoices('solana:mainnet').map(choice => choice.key);
    expect(names).toEqual(['FloFi Wallet 777777…abcd', 'FloFi Wallet 888888…dcba']);
    updateWalletPreference({ solana: names[1]! });
    expect(walletPreference().solana).toBe(names[1]);
    expect(addWalletReference(EMPTY_CREDENTIALS, { ecosystem: 'solana', address: other, providerKey: names[1]!, providerName: names[1]!, network: 'solana:mainnet' }, new Date(0)).wallets[0]!.providerKey).toBe(names[1]);
  });
  // MASTER-003 P13: the read goes out beside the page's Server Actions, no longer behind them.
  it('retires no wallet on a “nobody is signed in” read beside a sign-in that replaces the session: it asks once more, in turn with it', async () => {
    const { sync, evm } = await load(), wallets = [{ ecosystem: 'evm', address: EVM_A, label: 'A' }], asked = vi.fn();
    info.value = { walletOrigin: null, wallets }; await sync.syncFloFiWallets({ force: true });
    const provider = evm.evmWalletEntries()[0]!.provider;
    // The route answers with the session the sign-in just ended; the action, queued behind the sign-in, with the new one.
    Object.assign(window, { location: { pathname: '/app' } }); vi.stubGlobal('fetch', async (url: string) => { asked(url); return Response.json({ ok: true, value: { ok: true, value: null } }); });
    await sync.syncFloFiWallets({ force: true });
    expect(asked).toHaveBeenCalledExactlyOnceWith('/api/app/reads?read=flofi-wallet'); expect(evm.evmWalletEntries().map(entry => entry.provider)).toEqual([provider]);
    // A real sign-out: both say so.
    info.value = null; await sync.syncFloFiWallets({ force: true }); expect(evm.evmWalletEntries()).toEqual([]);
  });
  it('offers nothing inside a frame', async () => {
    const { sync, evm, channel } = await load(true);
    info.value = { walletOrigin: 'https://wallet.flofi.test', wallets: [{ ecosystem: 'evm', address: EVM_A, label: 'A' }] };
    await sync.syncFloFiWallets({ force: true });
    expect(evm.evmWalletEntries()).toEqual([]);
    expect(channel.floFiWalletSnapshot().configured).toBe(false);
  });
});
