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
  solanaWallets: [] as { address: string; standardWallet: unknown }[], signedSolana: [] as Record<string, unknown>[],
  /** Automation wallets (ADR-0012): the person's further wallets, and what was asked of Privy about signers. */ further: [] as Record<string, unknown>[], signers: [] as unknown[] }));
const unused = () => { throw new Error('not used by this test'); };
vi.mock('@privy-io/react-auth', () => ({
  PrivyProvider: ({ children }: { children: unknown }) => children,
  useUser: () => ({ refreshUser: unused }),
  usePrivy: () => ({ ready: sdk.ready, authenticated: sdk.authenticated, getAccessToken: async () => null, user: { id: 'did:privy:test', linkedAccounts: [
    { type: 'wallet', walletClientType: 'privy', chainType: 'ethereum', address: EVM, imported: false },
    { type: 'wallet', walletClientType: 'privy', chainType: 'solana', address: SOLANA, imported: false }, ...sdk.further] } }),
  useWallets: () => ({ wallets: sdk.evmWallets, ready: sdk.evmWalletsReady }),
  useLogin: () => ({ login: unused }), useLoginWithOAuth: () => ({ initOAuth: unused }), useLoginWithEmail: () => ({ sendCode: unused, loginWithCode: unused }),
  useLogout: () => ({ logout: unused }), useCreateWallet: () => ({ createWallet: unused }), useImportWallet: () => ({ importWallet: unused }),
  useExportWallet: () => ({ exportWallet: unused }), useSignTransaction: () => ({ signTransaction: unused }), useSignMessage: () => ({ signMessage: unused }),
  // BUILD-FLOFI-GAS-ABSTRACTION-MULTICHAIN-003: the bridge also wires Privy's typed-data signer (0x Gasless).
  useSignTypedData: () => ({ signTypedData: unused }),
  useSign7702Authorization: () => ({ signAuthorization: unused }),
  useSigners: () => ({ addSigners: async (input: unknown) => { sdk.signers.push({ add: input }); }, removeSigners: async (input: unknown) => { sdk.signers.push({ remove: input }); } }),
}));
vi.mock('@privy-io/react-auth/solana', () => ({
  defaultSolanaRpcsPlugin: () => ({}), toSolanaWalletConnectors: () => ({}),
  useCreateWallet: () => ({ createWallet: unused }), useImportWallet: () => ({ importWallet: unused }), useExportWallet: () => ({ exportWallet: unused }),
  useSignTransaction: () => ({ signTransaction: async (input: Record<string, unknown>) => { sdk.signedSolana.push(input); return { signedTransaction: Uint8Array.of(9) }; } }), useSignMessage: () => ({ signMessage: async (input: Record<string, unknown>) => { sdk.signedSolana.push(input); return { signature: Uint8Array.of(1, 255) }; } }),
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
afterEach(() => Object.assign(sdk, { ready: true, authenticated: true, evmWalletsReady: false, solanaReady: false, evmWallets: [], solanaWallets: [], further: [], signers: [] }));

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
  it('ADR-0012: a FloFi key goes only on an automation wallet, always under a policy, and never on the person’s FloFi Wallet', async () => {
    const AUTOMATION = '0x' + 'a7'.repeat(20);
    sdk.further = [{ type: 'wallet', walletClientType: 'privy', chainType: 'ethereum', address: AUTOMATION, imported: false, walletIndex: 1 }]; sdk.evmWalletsReady = true;
    const privy = await bridge(), automation = privy.automation!, signer = { signerId: 'flofi-signer', policyId: 'policy-1' };
    expect(automation.wallets).toEqual([AUTOMATION]); expect(privy.embedded.map(w => w.address)).toEqual([EVM.toLowerCase(), SOLANA]);
    // Nothing that signs a workflow can use it, and nothing of the automatic mode can use the main wallet.
    expect(privy.canSign('evm', AUTOMATION)).toBe(false); await expect(privy.signEvmMessage(AUTOMATION, 'x')).rejects.toThrow('FLOFI_WALLET_ACCOUNT_MISMATCH');
    for (const attempt of [() => automation.addSigner(EVM, signer), () => automation.removeSigners(EVM), () => automation.signTypedData(EVM, {} as never), () => automation.signTransaction(EVM, {} as never), () => automation.addSigner('0x' + '1'.repeat(40), signer)])
      await expect(attempt()).rejects.toThrow('FLOFI_WALLET_ACCOUNT_MISMATCH');
    await expect(automation.addSigner(AUTOMATION, { signerId: 'flofi-signer', policyId: '' })).rejects.toThrow('AUTOMATION_POLICY_REFUSED'); expect(sdk.signers).toEqual([]);
    await automation.addSigner(AUTOMATION, signer); await automation.removeSigners(AUTOMATION);
    expect(sdk.signers).toEqual([{ add: { address: AUTOMATION, signers: [{ signerId: 'flofi-signer', policyIds: ['policy-1'] }] } }, { remove: { address: AUTOMATION } }]);
  });
  it('ADR-0012: the same on Solana, on Privy’s own screens, and never with the person’s FloFi Wallet', async () => {
    const AUTOMATION = 'So1ana'.repeat(7).replaceAll('0', 'o').replaceAll('l', 'L').slice(0, 40), object = { address: AUTOMATION, standardWallet: { name: 'Privy', isPrivyWallet: true } };
    sdk.further = [{ type: 'wallet', walletClientType: 'privy', chainType: 'solana', address: AUTOMATION, imported: false, walletIndex: 1 }]; sdk.solanaReady = true; sdk.solanaWallets = [object, { address: SOLANA, standardWallet: { name: 'Privy', isPrivyWallet: true } }]; sdk.signedSolana = [];
    const privy = await bridge(), automation = privy.automation!, solana = automation.solana!, review = { title: 'Automation wallet', action: 'Allow one automation', description: 'Only this' };
    expect(solana.wallets).toEqual([AUTOMATION]); expect(automation.wallets).toEqual([]); expect(privy.embedded.map(w => w.address)).toEqual([EVM.toLowerCase(), SOLANA]); expect(privy.canSign('solana', AUTOMATION)).toBe(false);
    for (const attempt of [() => solana.signMessage(SOLANA, 'x'), () => solana.signTransaction(SOLANA, 'AQID'), () => automation.addSigner(SOLANA, { signerId: 'flofi-signer', policyId: 'policy-1' }), () => automation.removeSigners(SOLANA)]) await expect(attempt()).rejects.toThrow('FLOFI_WALLET_ACCOUNT_MISMATCH');
    expect(await solana.signMessage(AUTOMATION, 'Let FloFi run', review)).toBe('0x01ff'); expect(await solana.signTransaction(AUTOMATION, 'AQID', review)).toBe('CQ=='); await automation.addSigner(AUTOMATION, { signerId: 'flofi-signer', policyId: 'policy-1' });
    expect(sdk.signedSolana).toMatchObject([{ message: new TextEncoder().encode('Let FloFi run'), wallet: object, options: { uiOptions: { title: review.title, description: review.description } } }, { transaction: Uint8Array.of(1, 2, 3), wallet: object, chain: 'solana:mainnet' }]);
    expect(sdk.signers).toEqual([{ add: { address: AUTOMATION, signers: [{ signerId: 'flofi-signer', policyIds: ['policy-1'] }] } }]);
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
