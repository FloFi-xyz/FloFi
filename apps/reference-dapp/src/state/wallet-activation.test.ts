// SPDX-License-Identifier: AGPL-3.0-only
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ActivationTarget } from './wallet-activation';

const f = vi.hoisted(() => ({ evm: [] as { choice: { id: string; key: string } }[], solana: [] as { key: string }[], own: null as string | null }));
vi.mock('../wallet/evm-discovery', () => ({ evmWalletEntries: () => f.evm })); vi.mock('../wallet/solana-wallet', () => ({ solanaWalletChoices: () => f.solana })); vi.mock('../wallet/flofi-wallet-sync', () => ({ floFiWalletProviderKey: () => f.own }));
const { activateWallet } = await import('./wallet-activation');
const EVM = '0x' + 'a1'.repeat(20), SOL = 'GsWtMd3S5133XPhnfeR1CvPLcLxBSknhVhmaW7fHevBq';
const target = (over: Partial<ActivationTarget> = {}): ActivationTarget => ({ ecosystem: 'evm', address: EVM, designation: 'external', providerKey: 'io.metamask', providerName: 'MetaMask', saved: null, ...over });
const evm = { connectWith: vi.fn() }, solana = { connectWith: vi.fn() }, activate = (over?: Partial<ActivationTarget>) => activateWallet(target(over), { evm, solana, solanaChain: 'solana:mainnet' });
beforeEach(() => { vi.resetAllMocks(); f.evm = [{ choice: { id: 'mm', key: 'io.metamask' } }]; f.solana = [{ key: 'Phantom' }]; f.own = null; });
describe('one exact wallet', () => {
  it('is connected through its own provider, and another address is not taken for it', async () => {
    evm.connectWith.mockResolvedValueOnce({ account: EVM }).mockResolvedValueOnce({ account: '0xother' }).mockResolvedValueOnce(null);
    expect(await activate()).toEqual({ ok: true, address: EVM }); expect(evm.connectWith).toHaveBeenCalledWith('mm'); expect(await activate()).toEqual({ ok: false, code: 'OTHER_ADDRESS', providerName: 'MetaMask', address: '0xother' });
    // The EVM store says why by itself.
    expect(await activate()).toEqual({ ok: false, code: 'REFUSED', providerName: 'MetaMask', said: true });
  });
  it('on Solana too', async () => {
    solana.connectWith.mockResolvedValueOnce({ account: { address: SOL } }).mockResolvedValueOnce(null); const phantom = { ecosystem: 'solana' as const, address: SOL, providerKey: 'Phantom', providerName: 'Phantom' };
    expect(await activate(phantom)).toEqual({ ok: true, address: SOL }); expect(solana.connectWith).toHaveBeenCalledWith('Phantom', 'solana:mainnet'); expect(await activate(phantom)).toEqual({ ok: false, code: 'REFUSED', providerName: 'Phantom' });
    expect(await activate({ ...phantom, providerKey: 'Solflare', providerName: 'Solflare' })).toEqual({ ok: false, code: 'NOT_DETECTED', providerName: 'Solflare' });
  });
  it('that this browser does not have, or that FloFi is still loading, asks no provider', async () => {
    expect(await activate({ providerKey: 'io.rabby', providerName: 'Rabby' })).toMatchObject({ code: 'NOT_DETECTED' }); expect(await activate({ designation: 'privy', providerName: 'FloFi Wallet' })).toMatchObject({ code: 'LOADING' }); expect(evm.connectWith).not.toHaveBeenCalled();
    f.own = 'xyz.flofi.wallet'; f.evm = [{ choice: { id: 'own', key: 'xyz.flofi.wallet' } }]; evm.connectWith.mockResolvedValue({ account: EVM }); expect(await activate({ designation: 'privy' })).toMatchObject({ ok: true }); expect(evm.connectWith).toHaveBeenCalledWith('own');
  });
});
