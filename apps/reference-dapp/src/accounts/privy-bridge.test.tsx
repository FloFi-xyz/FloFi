// SPDX-License-Identifier: AGPL-3.0-only
/**
 * Issue #149: the official Privy bridge reports "can sign" for an embedded EVM wallet only once Privy's own wallet readiness
 * (`useWallets().ready` of `@privy-io/react-auth`) says so, and follows that readiness when it changes. Privy's SDK is replaced by a
 * stand-in exposing only the hook results the bridge reads; nothing here signs, and the signing gate is untouched.
 */
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { FloFiPrivy } from './privy-context';

const EVM = '0xABCDEF0123456789ABCDEF0123456789ABCDEF01', SOLANA = '7EcDhSYGxXyscszYEp35KHN8vvw3svAuLKTzXwCFLtV';
const sdk = vi.hoisted(() => ({ ready: true, authenticated: true, evmWalletsReady: false, solanaReady: false,
  evmWallets: [] as { address: string; chainId: string; connectorType: string; meta: { name: string } }[],
  solanaWallets: [] as { address: string; standardWallet: unknown }[], signedSolana: [] as Record<string, unknown>[] }));
const unused = () => { throw new Error('not used by this test'); };
vi.mock('@privy-io/react-auth', () => ({
  PrivyProvider: ({ children }: { children: unknown }) => children,
  useUser: () => ({ refreshUser: unused }),
  usePrivy: () => ({ ready: sdk.ready, authenticated: sdk.authenticated, getAccessToken: async () => null, user: { id: 'did:privy:test', linkedAccounts: [
    { type: 'wallet', walletClientType: 'privy', chainType: 'ethereum', address: EVM, imported: false },
    { type: 'wallet', walletClientType: 'privy', chainType: 'solana', address: SOLANA, imported: false }] } }),
  useWallets: () => ({ wallets: sdk.evmWallets, ready: sdk.evmWalletsReady }),
  useLogin: () => ({ login: unused }), useLoginWithOAuth: () => ({ initOAuth: unused }), useLoginWithEmail: () => ({ sendCode: unused, loginWithCode: unused }),
  useLogout: () => ({ logout: unused }), useCreateWallet: () => ({ createWallet: unused }), useImportWallet: () => ({ importWallet: unused }),
  useExportWallet: () => ({ exportWallet: unused }), useSignTransaction: () => ({ signTransaction: unused }), useSignMessage: () => ({ signMessage: unused }),
  // BUILD-FLOFI-GAS-ABSTRACTION-MULTICHAIN-003: the bridge also wires Privy's typed-data signer (0x Gasless).
  useSignTypedData: () => ({ signTypedData: unused }),
  useSign7702Authorization: () => ({ signAuthorization: unused }),
}));
vi.mock('@privy-io/react-auth/solana', () => ({
  defaultSolanaRpcsPlugin: () => ({}), toSolanaWalletConnectors: () => ({}),
  useCreateWallet: () => ({ createWallet: unused }), useImportWallet: () => ({ importWallet: unused }), useExportWallet: () => ({ exportWallet: unused }),
  useSignTransaction: () => ({ signTransaction: async (input: Record<string, unknown>) => { sdk.signedSolana.push(input); return { signedTransaction: Uint8Array.of(9) }; } }), useSignMessage: () => ({ signMessage: unused }),
  useWallets: () => ({ wallets: sdk.solanaWallets, ready: sdk.solanaReady }),
}));
vi.mock('next/navigation', () => ({ usePathname: () => '/app' }));

/** The FloFi Privy interface the bridge provides for the current stand-in state (server render of `/app`, where Privy mounts). */
async function bridge(): Promise<FloFiPrivy> {
  const { FloFiPrivyProvider, useFloFiPrivy } = await import('./privy-client');
  let seen: FloFiPrivy | null = null;
  const Probe = () => { seen = useFloFiPrivy(); return null; };
  renderToStaticMarkup(createElement(FloFiPrivyProvider, { config: { appId: 'app-test', apple: false, e2e: false }, children: createElement(Probe) }));
  if (!seen) throw new Error('Privy did not mount');
  return seen;
}
afterEach(() => Object.assign(sdk, { ready: true, authenticated: true, evmWalletsReady: false, solanaReady: false, evmWallets: [], solanaWallets: [] }));

describe('Privy bridge signing readiness (issue #149)', () => {
  it('does not offer EVM signing until Privy reports its wallets ready, then does', async () => {
    const { floFiPrivyWalletIssue } = await import('./privy-context');
    const loading = await bridge();
    expect(loading.ready).toBe(true);
    expect(loading.embedded.map(wallet => wallet.ecosystem)).toEqual(['evm', 'solana']);
    expect(loading.canSign('evm', EVM)).toBe(false);
    expect(floFiPrivyWalletIssue(loading, 'evm', EVM)).toBe('FLOFI_WALLET_NOT_READY');
    sdk.evmWalletsReady = true;
    const ready = await bridge();
    expect(ready.canSign('evm', EVM)).toBe(true);
    expect(ready.canSign('evm', EVM.toLowerCase())).toBe(true);
    expect(ready.canSign('evm', '0x' + '1'.repeat(40))).toBe(false);
    // Wallet readiness never replaces the session.
    sdk.ready = false;
    expect((await bridge()).canSign('evm', EVM)).toBe(false);
  });
  it('keeps Solana on its own readiness and Privy’s own wallet object, never an external wallet', async () => {
    sdk.evmWalletsReady = true;
    sdk.solanaReady = true;
    sdk.solanaWallets = [{ address: SOLANA, standardWallet: { name: 'Phantom' } }];
    expect((await bridge()).canSign('solana', SOLANA)).toBe(false);
    sdk.solanaWallets = [{ address: SOLANA, standardWallet: { name: 'Privy', isPrivyWallet: true } }];
    expect((await bridge()).canSign('solana', SOLANA)).toBe(true);
    sdk.solanaReady = false;
    expect((await bridge()).canSign('solana', SOLANA)).toBe(false);
  });
  it('BUILD-FLOFI-WALLET-PARITY-MASTER-001: a Solana signature always shows Privy’s screen with the Review, and says it is sent only once that screen is closed', async () => {
    sdk.solanaReady = true; sdk.solanaWallets = [{ address: SOLANA, standardWallet: { name: 'Privy', isPrivyWallet: true } }]; sdk.signedSolana = [];
    const transaction = Uint8Array.of(1, 2, 3), review = { title: 'FloFi reviewed strategy', action: 'Open long position', description: 'Solana (real funds) · You pay: 20 USDC' };
    expect(await (await bridge()).signSolanaTransaction(SOLANA, transaction, review)).toEqual(Uint8Array.of(9));
    expect(sdk.signedSolana).toEqual([{ transaction, wallet: sdk.solanaWallets[0], chain: 'solana:mainnet', options: { uiOptions: { showWalletUIs: true, buttonText: 'Sign', description: review.description,
      transactionInfo: { title: review.title, action: review.action }, successHeader: 'Signed. Close this window to send it', successDescription: 'FloFi sends nothing until you close this window.' } } }]);
  });
  it('publishes the connected external wallets for display as their ecosystems become ready', async () => {
    sdk.evmWallets = [{ address: EVM, chainId: 'eip155:42161', connectorType: 'injected', meta: { name: 'MetaMask' } }];
    sdk.solanaWallets = [{ address: SOLANA, standardWallet: { name: 'Phantom' } }, { address: 'embedded-address', standardWallet: { name: 'Privy', isPrivyWallet: true } }];
    sdk.evmWalletsReady = true;
    const evm = { ecosystem: 'evm', address: EVM.toLowerCase(), name: 'MetaMask', icon: null, chainId: null };
    expect((await bridge()).externalWallets).toEqual({ ready: { evm: true, solana: false }, connected: [evm] });
    sdk.solanaReady = true;
    const solana = { ecosystem: 'solana', address: SOLANA, name: 'Phantom', icon: null, chainId: null, connectionRef: { name: 'Phantom' } };
    expect((await bridge()).externalWallets).toEqual({ ready: { evm: true, solana: true }, connected: [evm, solana] });
    sdk.evmWallets = [{ ...sdk.evmWallets[0]!, chainId: 'eip155:1' }];
    // The SDK chain can be its default before the external provider answers.
    expect((await bridge()).externalWallets?.connected[0]?.chainId).toBeNull();
    sdk.solanaWallets = [];
    expect((await bridge()).externalWallets?.connected).toHaveLength(1);
  });
});
