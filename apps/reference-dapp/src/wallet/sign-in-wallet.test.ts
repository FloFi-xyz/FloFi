// SPDX-License-Identifier: AGPL-3.0-only
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { accountWalletReconnectAllowed, forgetAccountWalletReconnect, rememberSignIn, walletPreferenceAfterSignIn } from './sign-in-wallet';
import { floFiWalletKey } from './evm-discovery';
import { walletPreference } from './wallet-registry';
import { beginWalletSelection, currentSelectedWallet, forgetWalletSelection, selectorWalletOwner, subscribeSelectedWallet, walletSwitchStep } from './wallet-hint';

const disconnected = { evm: 'io.metamask', solana: 'Phantom', evmDisconnected: true, solanaDisconnected: true };
function memoryStorage() {
  const values = new Map<string, string>();
  return { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => { values.set(key, value); }, removeItem: (key: string) => { values.delete(key); } };
}
beforeEach(() => { vi.stubGlobal('window', { localStorage: memoryStorage() }); forgetWalletSelection(); });
afterEach(() => { vi.unstubAllGlobals(); });

describe('BUILD-FLOFI-WALLET-UX-EXECUTION-FIX-001 a verified sign-in re-allows only what the person just used (P1-06, T06/T08)', () => {
  it('a MetaMask sign-in clears only the EVM Disconnect mark and is not hidden by an earlier FloFi wallet choice', () => {
    expect(walletPreferenceAfterSignIn('eip155', disconnected)).toEqual({ evmDisconnected: false });
    expect(walletPreferenceAfterSignIn('eip155', { ...disconnected, evm: floFiWalletKey('0x' + 'a'.repeat(40)) })).toEqual({ evmDisconnected: false, evm: null });
  });
  it('a Solana wallet sign-in clears only the Solana mark', () => {
    expect(walletPreferenceAfterSignIn('solana', disconnected)).toEqual({ solanaDisconnected: false });
  });
  it('Google, email or Apple keep every Disconnect mark: another person\'s external wallet on a shared browser never reconnects', () => {
    for (const method of ['google', 'email', 'apple'] as const) expect(walletPreferenceAfterSignIn(method, disconnected)).toEqual({});
  });
  it('any verified sign-in allows the account\'s own FloFi wallets once; an explicit Disconnect ends that until the next sign-in', () => {
    window.localStorage.setItem('flofi.wallet.preference.v1', JSON.stringify(disconnected));
    expect(accountWalletReconnectAllowed('evm')).toBe(false);
    rememberSignIn('google');
    expect(walletPreference()).toMatchObject({ evmDisconnected: true, solanaDisconnected: true });
    expect([accountWalletReconnectAllowed('evm'), accountWalletReconnectAllowed('solana')]).toEqual([true, true]);
    forgetAccountWalletReconnect('evm');
    expect([accountWalletReconnectAllowed('evm'), accountWalletReconnectAllowed('solana')]).toEqual([false, true]);
  });
  it('only a current explicit connection can change the header and a new sign-in forgets the old selection', () => {
    const observed: unknown[] = [];
    const unsubscribe = subscribeSelectedWallet(() => observed.push(currentSelectedWallet()));
    try {
      const lateEvm = beginWalletSelection('evm');
      const solana = beginWalletSelection('solana');
      solana();
      lateEvm();
      expect(currentSelectedWallet()).toBe('solana');
      const lateAfterLogout = beginWalletSelection('evm');
      rememberSignIn('eip155');
      lateAfterLogout();
      expect(currentSelectedWallet()).toBeNull();
      expect(observed).toEqual(['solana', null]);
    } finally { unsubscribe(); }
  });
});

// V2-UX-TRANSFERS-002 (#6): Automations acts for the wallet the wallet selector shows, never for the plan's ecosystem alone.
describe('selectorWalletOwner', () => {
  const evm = '0x' + 'a'.repeat(40), solana = '5'.repeat(44);
  const plan = { namespace: 'solana' as const, address: solana };
  it('follows the chosen ecosystem, then the sign-in wallet, then the only connected wallet', () => {
    // The reported case: MetaMask connected and shown in the selector while the plan has a Solana step and no Solana wallet is connected.
    expect(selectorWalletOwner({ chosen: null, login: null, evm, solana: null, fallback: null })).toEqual({ namespace: 'eip155', address: evm });
    expect(selectorWalletOwner({ chosen: 'evm', login: 'solana', evm, solana, fallback: plan })).toEqual({ namespace: 'eip155', address: evm });
    expect(selectorWalletOwner({ chosen: null, login: 'evm', evm, solana, fallback: plan })).toEqual({ namespace: 'eip155', address: evm });
    expect(selectorWalletOwner({ chosen: 'solana', login: null, evm, solana, fallback: null })).toEqual(plan);
    // Both connected and nothing chosen: the plan's wallet, as the selector itself shows then.
    expect(selectorWalletOwner({ chosen: null, login: null, evm, solana, fallback: plan })).toEqual(plan);
  });
  it('never acts for a wallet that is not connected in this browser (switched away, disconnected, still restoring)', () => {
    expect(selectorWalletOwner({ chosen: 'solana', login: null, evm, solana: null, fallback: null })).toBeNull();
    expect(selectorWalletOwner({ chosen: 'evm', login: null, evm: null, solana, fallback: plan })).toBeNull();
    expect(selectorWalletOwner({ chosen: null, login: null, evm: null, solana: null, fallback: null })).toBeNull();
  });
});

// Switch wallet: the wallet menu's switch goes to the other ecosystem, never to the wallet already shown, in both directions.
describe('walletSwitchStep', () => {
  it('selects the other connected wallet: EVM to Solana and Solana to EVM', () => {
    expect(walletSwitchStep('evm', ['evm', 'solana'])).toEqual({ kind: 'select', ecosystem: 'solana' });
    expect(walletSwitchStep('solana', ['evm', 'solana'])).toEqual({ kind: 'select', ecosystem: 'evm' });
    // The wallet shown may be a display-only one (the account's Solana wallet): the connected EVM session is still the other choice.
    expect(walletSwitchStep('solana', ['evm'])).toEqual({ kind: 'select', ecosystem: 'evm' });
  });
  it('offers the existing connection flow for the other ecosystem when it has no connected wallet', () => {
    expect(walletSwitchStep('evm', ['evm'])).toEqual({ kind: 'connect', ecosystems: ['solana'] });
    expect(walletSwitchStep('solana', ['solana'])).toEqual({ kind: 'connect', ecosystems: ['evm'] });
    expect(walletSwitchStep('evm', [])).toEqual({ kind: 'connect', ecosystems: ['solana'] });
  });
  it('with no wallet shown, the connection flow for any ecosystem (never a selection of a wallet that is not shown)', () => {
    expect(walletSwitchStep(null, [])).toEqual({ kind: 'connect', ecosystems: null });
    expect(walletSwitchStep(null, ['evm', 'solana'])).toEqual({ kind: 'connect', ecosystems: null });
  });
});
