// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-PRIVY-UX-001: the Privy configuration choices that are security properties, not styling: wallets are created only on an
 * explicit click, Privy's own confirmation screens are always on, WalletConnect is off, no session signer is configured, and FloFi signs
 * on exactly its four EVM mainnets (the action registry's chain ids).
 */
import { describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { ARBITRUM_ONE, ETHEREUM_MAINNET, ROBINHOOD_CHAIN_MAINNET } from '@defi-workflow-engine/action-registry';
import { automationWallets, embeddedWallets, floFiPrivyConfig, PRIVY_EVM_CHAINS, privyErrorCode, privyOwnSolanaWallets, privyTransaction, signerDocument } from './privy-client';
import { signerPolicy } from './signer-pages';
import { createExportSession, floFiPrivyWalletIssue, floFiSignerIssue, privyCanSign, privyExportErrorCode, type FloFiPrivy, type PrivySigningReadiness } from './privy-context';
import { markFloFiAccount } from '../wallet/flofi-wallet-channel';
import { PRIVY_CONNECT_SOURCES } from './privy-hosts';

/**
 * The one module of the installed Privy SDK that holds `marker`. The SDK's private file names change between releases, its rules must not: an upgrade that
 * drops a marker, or keeps it in two places, fails here and is looked at.
 */
const sdkRequire = createRequire(import.meta.url), sdk = dirname(sdkRequire.resolve('@privy-io/react-auth'));
function sdkModule(marker: string): string {
  const found = readdirSync(sdk).filter(name => name.endsWith('.js') && readFileSync(join(sdk, name), 'utf8').includes(marker));
  expect(found, marker).toHaveLength(1);
  return join(sdk, found[0]!);
}

describe('FloFi’s Privy configuration', () => {
  it('disables the actual SDK catalog fetch while retaining detected external wallets and Coinbase', () => {
    // Exercise the pinned SDK's own behavior, not a duplicate of its catalog wallet list.
    const { shouldFetchWcRegistryListings } = sdkRequire(sdkModule('exports.shouldFetchWcRegistryListings=')) as { shouldFetchWcRegistryListings(list: readonly string[]): boolean };
    const { WalletFilterer } = sdkRequire(sdkModule('exports.WalletFilterer=')) as { WalletFilterer: new (chain: string, list: readonly string[]) => {
      getWallets(connectors: unknown[], listings: unknown[]): { wallets: { id: string; source: string; chainType: string }[]; walletCount: number } } };
    const config = floFiPrivyConfig({ apple: false }), list = config.appearance!.walletList!;
    expect(shouldFetchWcRegistryListings([...list, 'metamask', 'phantom', 'rabby_wallet', 'solflare', 'backpack'])).toBe(true);
    expect(shouldFetchWcRegistryListings(list)).toBe(false);
    const connector = (walletClientType: string, chainType: string, connectorType: string) => ({ walletClientType, chainType, connectorType,
      walletBranding: { id: walletClientType, name: walletClientType } });
    const connectors = [connector('metamask', 'ethereum', 'injected'), connector('rabby_wallet', 'ethereum', 'injected'),
      connector('phantom', 'ethereum', 'injected'), connector('phantom', 'solana', 'solana_adapter'),
      connector('solflare', 'solana', 'solana_adapter'), connector('backpack', 'solana', 'solana_adapter'),
      connector('coinbase_wallet', 'ethereum', 'coinbase_wallet')];
    // BUILD-FLOFI-POST-257-HOTFIX-001 (P0-1): the wallet families come from the Privy app's own settings, as the SDK derives them.
    expect(config.appearance!.walletChainType).toBeUndefined();
    const both = new WalletFilterer('ethereum-and-solana', list).getWallets(connectors, []);
    expect(both.walletCount).toBe(6); // Phantom's two ecosystems share one entry.
    expect(both.wallets.map(wallet => wallet.id).sort()).toEqual(['backpack', 'coinbase', 'metamask', 'phantom', 'rabby', 'solflare']);
    expect(both.wallets.every(wallet => wallet.source === 'connector')).toBe(true);
    expect(both.wallets.find(wallet => wallet.id === 'phantom')?.chainType).toBe('multi');
    // Solana wallet login off at Privy (production on 26-11-2026): no Solana-only wallet is offered, Phantom signs in through its EVM side.
    const evmOnly = new WalletFilterer('ethereum-only', list).getWallets(connectors, []);
    expect(evmOnly.wallets.map(wallet => wallet.id).sort()).toEqual(['coinbase', 'metamask', 'phantom', 'rabby']);
  });
  it('lets Privy derive the wallet families from the app settings instead of forcing Solana wallets the app refuses (Phantom/Solflare P0)', () => {
    // The pinned SDK's own rule: an explicit `appearance.walletChainType` wins; otherwise `wallet_auth` / `solana_wallet_auth` decide.
    sdkModule('walletChainType:t?.appearance?.walletChainType??(({evmWalletAuth:e,solanaWalletAuth:t})=>e&&t?"ethereum-and-solana":e?"ethereum-only"'
      + ':t?"solana-only":"ethereum-only")({evmWalletAuth:e.wallet_auth??!1,solanaWalletAuth:e.solana_wallet_auth??!1})');
    const client = readFileSync(new URL('./privy-client.tsx', import.meta.url), 'utf8').replace(/\/\/.*$/gm, '');
    expect(client).not.toMatch(/walletChainType\s*:/);
  });
  it('creates no wallet at sign-in, always shows Privy’s confirmation screens and offers no WalletConnect', () => {
    const config = floFiPrivyConfig({ apple: false });
    expect(config.embeddedWallets).toMatchObject({ ethereum: { createOnLogin: 'off' }, solana: { createOnLogin: 'off' }, showWalletUIs: true });
    expect(config.externalWallets?.walletConnect).toEqual({ enabled: false });
    expect(config.loginMethods).toEqual(['google', 'email', 'wallet']);
    expect(floFiPrivyConfig({ apple: true }).loginMethods).toEqual(['google', 'apple', 'email', 'wallet']);
    expect(JSON.stringify(config)).not.toMatch(/signers|delegat|walletConnectCloudProjectId|sms|passkey/i);
    // No nonce is handed to Privy (its option serves only the bot protection's loader): what Privy loads must match the page policy's hosts.
    expect(Object.keys(config)).not.toContain('scriptNonce');
  });
  it('signs on exactly Base, Ethereum, Arbitrum One and Robinhood Chain mainnet, each reachable under the CSP', () => {
    expect(PRIVY_EVM_CHAINS.map(chain => chain.id)).toEqual([8453, ETHEREUM_MAINNET.chainId, ARBITRUM_ONE.chainId, ROBINHOOD_CHAIN_MAINNET.chainId]);
    const robinhood = PRIVY_EVM_CHAINS.find(chain => chain.id === 4663)!;
    expect(robinhood.rpc).toBe(ROBINHOOD_CHAIN_MAINNET.rpc);
    const config = floFiPrivyConfig({ apple: false });
    expect(config.defaultChain?.id).toBe(8453);
    for (const chain of PRIVY_EVM_CHAINS) {
      const host = new URL(chain.rpc).hostname;
      expect(PRIVY_CONNECT_SOURCES.some(source => source === `https://${host}` || (source.startsWith('https://*.') && host.endsWith(source.slice('https://*'.length))))).toBe(true);
    }
  });
});

describe('Privy errors and wallets', () => {
  it('reports export cancellation, blocked popups and generic failures through allowlisted codes', () => {
    expect(privyExportErrorCode(new Error('User exited the modal'))).toBe('PRIVY_USER_CANCELLED');
    expect(privyExportErrorCode(new Error('Popup was blocked by browser'))).toBe('FLOFI_WALLET_POPUP_BLOCKED');
    expect(privyExportErrorCode(new Error('UNRECOGNIZED_PROVIDER_DETAIL'))).toBe('PRIVY_WALLET_EXPORT_FAILED');
    expect(privyExportErrorCode(new Error('private key: harmless-fixture-marker'))).toBe('PRIVY_WALLET_EXPORT_FAILED');
  });
  it('maps provider errors to FloFi codes without ever echoing the provider’s text', () => {
    expect(privyErrorCode(new Error('User exited the modal before submitting'))).toBe('PRIVY_USER_CANCELLED');
    expect(privyErrorCode(new Error('User already has an embedded wallet'))).toBe('PRIVY_WALLET_LIMIT');
    expect(privyErrorCode(new Error('Invalid private key provided: 0xdeadbeef…'))).toBe('PRIVY_PRIVATE_KEY_INVALID');
    expect(privyErrorCode(new Error('FLOFI_WALLET_ACCOUNT_MISMATCH'))).toBe('FLOFI_WALLET_ACCOUNT_MISMATCH');
    expect(privyErrorCode(new Error('something odd 0xabc'))).toBe('PRIVY_REQUEST_FAILED');
    expect(privyErrorCode('weird', 'PRIVY_SIGN_IN_FAILED')).toBe('PRIVY_SIGN_IN_FAILED');
  });
  it('BUILD-FLOFI-WALLET-PARITY-MASTER-001 (P05): reads a cancel through the error Privy wraps its Solana transaction screen in, and nothing else', () => {
    const wrapped = (cause: unknown) => Object.assign(new Error('Failed to connect to wallet', { cause }), { privyErrorCode: 'transaction_failure' });
    expect(privyErrorCode(wrapped(new Error('User exited the modal before submitting the transaction')))).toBe('PRIVY_USER_CANCELLED');
    // Anything else may have signed: never a cancel, even with a word that means one elsewhere.
    for (const cause of [new Error('transport'), new Error('The request was cancelled by the network'), new Error('User exited the modal before submitting the transaction twice'), 'User exited the modal before submitting the transaction', undefined])
      expect(privyErrorCode(wrapped(cause)), String(cause)).not.toBe('PRIVY_USER_CANCELLED');
  });
  it('names a login Privy refused because a session was still open (the real SDK’s own texts), never the generic failure', () => {
    // Texts of @privy-io/react-auth 3.53.1 (login, loginWithSiwe, the OAuth completion step).
    for (const text of ['Attempted to log in, but user is already logged in. Use a `link` helper instead.', 'User already authenticated',
      'Cannot login with OAuth because no OAuth flow is in progress'])
      expect(privyErrorCode(new Error(text), 'PRIVY_SIGN_IN_FAILED'), text).toBe('PRIVY_SIGN_IN_INTERRUPTED');
    // Other "already" texts keep their own meaning.
    expect(privyErrorCode(new Error('User already has an embedded wallet'))).toBe('PRIVY_WALLET_LIMIT');
  });
  it('PR #254 follow-up: names Google sign-in refused inside an app\'s built-in browser (the real SDK\'s own text), never the generic retry', () => {
    // @privy-io/react-auth 3.53.1 `initLoginWithHeadlessOAuth`: a React Native WebView (a wallet app's browser), a Facebook/Instagram/Snapchat/LinkedIn
    // browser, or no usable local storage. Retrying in place can never succeed, so the person is told to open a regular browser or use another method.
    const text = 'It looks like you\'re using an in-app browser.  To log in, please try again using an external browser.';
    expect(privyErrorCode(new Error(text), 'PRIVY_SIGN_IN_FAILED')).toBe('PRIVY_OAUTH_EMBEDDED_BROWSER');
    expect(privyErrorCode(new Error(text), 'ACCOUNT_LINK_FAILED')).toBe('PRIVY_OAUTH_EMBEDDED_BROWSER');
    // BUILD-FLOFI-PRODUCT-FIX-010 (P01): what every Google sign-in met from any address but the bare /login, said until then as "Try again."
    expect(privyErrorCode(new Error('Redirect URL is not allowed'), 'PRIVY_SIGN_IN_FAILED')).toBe('PRIVY_RETURN_ADDRESS_REFUSED');
    // Every other outcome keeps its own code (a cancelled window, an open session, an unknown failure).
    expect(privyErrorCode(new Error('User exited the modal before submitting'), 'PRIVY_SIGN_IN_FAILED')).toBe('PRIVY_USER_CANCELLED');
    expect(privyErrorCode(new Error('User already authenticated'), 'PRIVY_SIGN_IN_FAILED')).toBe('PRIVY_SIGN_IN_INTERRUPTED');
    expect(privyErrorCode(new Error('something odd'), 'PRIVY_SIGN_IN_FAILED')).toBe('PRIVY_SIGN_IN_FAILED');
  });
  it('lists only Privy embedded wallets (not external wallets) with canonical EVM addresses', () => {
    const user = { linkedAccounts: [
      { type: 'wallet', walletClientType: 'privy', connectorType: 'embedded', chainType: 'ethereum', address: '0xABCDEF0123456789ABCDEF0123456789ABCDEF01', imported: false },
      { type: 'wallet', walletClientType: 'privy', connectorType: 'embedded', chainType: 'solana', address: '7EcDhSYGxXyscszYEp35KHN8vvw3svAuLKTzXwCFLtV', imported: true },
      { type: 'wallet', walletClientType: 'metamask', connectorType: 'injected', chainType: 'ethereum', address: '0x1111111111111111111111111111111111111111' },
      { type: 'email', address: 'a@example.com' },
    ] } as unknown as Parameters<typeof embeddedWallets>[0];
    expect(embeddedWallets(user)).toEqual([
      { ecosystem: 'evm', address: '0xabcdef0123456789abcdef0123456789abcdef01', imported: false },
      { ecosystem: 'solana', address: '7EcDhSYGxXyscszYEp35KHN8vvw3svAuLKTzXwCFLtV', imported: true },
    ]);
    expect(embeddedWallets(null)).toEqual([]);
  });
  it('ADR-0012: a further generated Solana wallet is an automation wallet too, listed apart from the EVM ones', () => {
    const at = (address: string, walletIndex: number | null, imported = false) => ({ type: 'wallet', walletClientType: 'privy', chainType: 'solana', address, walletIndex, imported }), [main, first, second, own] = ['A', 'B', 'C', 'D'].map(x => x.repeat(40)) as [string, string, string, string];
    const user = { linkedAccounts: [at(second, 2), at(main, 0), at(first, 1), at(own, 3, true)] } as never;
    expect(automationWallets(user, 'solana')).toEqual([first, second]); expect(automationWallets(user)).toEqual([]); expect(embeddedWallets(user).map(w => w.address)).toEqual([main, own]);
  });
  it('ADR-0012: a further generated EVM wallet is an automation wallet, never one of the person\'s FloFi Wallets', () => {
    const wallet = (address: string, more: Record<string, unknown>) => ({ type: 'wallet', walletClientType: 'privy', connectorType: 'embedded', chainType: 'ethereum', imported: false, address: `0x${address.repeat(40)}`, ...more });
    const user = { linkedAccounts: [wallet('B', { walletIndex: 2 }), wallet('A', { walletIndex: 0 }), wallet('C', { walletIndex: 1 }), wallet('D', { walletIndex: 3, imported: true }), wallet('E', { walletIndex: null }), wallet('F', { walletIndex: 1, walletClientType: 'metamask' })] } as unknown as Parameters<typeof embeddedWallets>[0];
    expect(automationWallets(user)).toEqual([`0x${'c'.repeat(40)}`, `0x${'b'.repeat(40)}`]); expect(embeddedWallets(user).map(w => w.address)).toEqual(['a', 'd', 'e'].map(x => `0x${x.repeat(40)}`)); expect(automationWallets(null)).toEqual([]);
  });
});

describe('Privy login events', () => {
  it('keeps an event that came before anyone listened for the first subscriber, once, and otherwise delivers live', async () => {
    const { createLoginChannel } = await import('./privy-context');
    const channel = createLoginChannel(), first: unknown[] = [], second: unknown[] = [];
    channel.emit({ wasAlreadyAuthenticated: true });
    const off = channel.subscribe(event => first.push(event));
    channel.subscribe(event => second.push(event));
    await Promise.resolve();
    expect(first).toEqual([{ wasAlreadyAuthenticated: true }]);
    expect(second).toEqual([]);
    channel.emit({ wasAlreadyAuthenticated: false });
    expect(first).toEqual([{ wasAlreadyAuthenticated: true }, { wasAlreadyAuthenticated: false }]);
    expect(second).toEqual([{ wasAlreadyAuthenticated: false }]);
    off();
    channel.emit({ wasAlreadyAuthenticated: false });
    expect(first).toHaveLength(2);
  });
});

describe('When FloFi may ask Privy to sign (issue #149)', () => {
  const evm = '0xABCDEF0123456789ABCDEF0123456789ABCDEF01', solana = '7EcDhSYGxXyscszYEp35KHN8vvw3svAuLKTzXwCFLtV';
  const state = (patch: Partial<PrivySigningReadiness> = {}): PrivySigningReadiness => ({ ready: true, authenticated: true,
    embedded: [{ ecosystem: 'evm', address: evm.toLowerCase(), imported: false }, { ecosystem: 'solana', address: solana, imported: true }],
    evmWalletsReady: true, solanaWalletsReady: true, solanaWallets: [solana], ...patch });
  it('needs Privy’s own EVM wallet readiness, not only its session, and follows it both ways', () => {
    expect(privyCanSign(state({ evmWalletsReady: false }), 'evm', evm)).toBe(false);
    expect(floFiPrivyWalletIssue({ ...state({ evmWalletsReady: false }) } as unknown as FloFiPrivy, 'evm', evm)).toBe('FLOFI_WALLET_NOT_READY');
    expect(privyCanSign(state(), 'evm', evm)).toBe(true);
    expect(privyCanSign(state(), 'evm', evm.toLowerCase())).toBe(true);
    // EVM readiness never stands in for Solana's, nor the reverse.
    expect(privyCanSign(state({ evmWalletsReady: false }), 'solana', solana)).toBe(true);
    expect(privyCanSign(state({ solanaWalletsReady: false }), 'evm', evm)).toBe(true);
  });
  it('BUILD-FLOFI-WALLET-PARITY-MASTER-001 (P10): says why it cannot sign: Privy still loading, its session ended, or not this person’s wallet', () => {
    const issue = (privy: FloFiPrivy | null) => floFiPrivyWalletIssue(privy, 'evm', evm), of = (patch: Partial<PrivySigningReadiness>) => ({ ...state(patch) } as unknown as FloFiPrivy);
    expect(issue(of({ ready: false, authenticated: false, embedded: [] }))).toBe('FLOFI_WALLET_NOT_READY');
    expect(issue(of({ authenticated: false, embedded: [] }))).toBe('FLOFI_WALLET_SIGN_IN_REQUIRED');
    expect(issue(null)).toBe('FLOFI_WALLET_SIGN_IN_REQUIRED');
    expect(issue(of({ embedded: [] }))).toBe('FLOFI_WALLET_ACCOUNT_MISMATCH');
    // A wallet that is not a connected FloFi Wallet is never held by any of it.
    expect(floFiSignerIssue('evm', evm)).toBeNull(); expect(floFiSignerIssue('solana', null)).toBeNull();
    markFloFiAccount(evm.toLowerCase(), true);
    try { expect(floFiSignerIssue('evm', evm)).toBe('FLOFI_WALLET_SIGN_IN_REQUIRED'); } finally { markFloFiAccount(evm.toLowerCase(), false); }
  });
  it('still needs the session, a wallet of the person’s own and, for Solana, Privy’s wallet object', () => {
    for (const patch of [{ ready: false }, { authenticated: false }, { embedded: [] }] as const) {
      expect(privyCanSign(state(patch), 'evm', evm), JSON.stringify(patch)).toBe(false);
      expect(privyCanSign(state(patch), 'solana', solana), JSON.stringify(patch)).toBe(false);
    }
    expect(privyCanSign(state(), 'evm', '0x' + '1'.repeat(40))).toBe(false);
    expect(privyCanSign(state(), 'evm', solana)).toBe(false);
    expect(privyCanSign(state({ solanaWalletsReady: false }), 'solana', solana)).toBe(false);
    expect(privyCanSign(state({ solanaWallets: [] }), 'solana', solana)).toBe(false);
    // Solana addresses are case-sensitive: never canonicalised like EVM ones.
    expect(privyCanSign(state(), 'solana', solana.toLowerCase())).toBe(false);
  });
});

describe('Privy Solana wallets', () => {
  it('signs only with Privy’s own embedded wallet, never an external wallet holding the same address, and tolerates odd entries', () => {
    const address = '7EcDhSYGxXyscszYEp35KHN8vvw3svAuLKTzXwCFLtV';
    const own = { address, standardWallet: { name: 'Privy', isPrivyWallet: true } }, phantom = { address, standardWallet: { name: 'Phantom' } };
    expect(privyOwnSolanaWallets([phantom, own, { address }, { address, standardWallet: null }, { address, standardWallet: { isPrivyWallet: 'yes' } }])).toEqual([own]);
  });
});

describe('Where Privy may mount', () => {
  it('classes each signer page by the script policy the proxy serves it', () => {
    expect(signerPolicy('/login')).toBe('login');
    for (const path of ['/onboarding', '/onboarding/wallets', '/onboarding/wallets/import/evm']) expect(signerPolicy(path), path).toBe('account');
    for (const path of ['/app', '/app/credentials', '/approve', '/connections', '/mcp/approve', '/__engineering']) expect(signerPolicy(path), path).toBe('product');
    for (const path of ['/', '/docs', '/privacy', '/admin', '/card-entry', '/login/x', '/application', '/%61pp']) expect(signerPolicy(path), path).toBeNull();
  });
  it('mounts at once in a document loaded on the page (never a remount after hydration), and reloads a document of another class', () => {
    // Server render and hydration: the document is the page being rendered.
    for (const path of ['/login', '/onboarding/wallets', '/app', '/mcp/approve']) expect(signerDocument(path, path)).toEqual({ mount: true, reload: false });
    // Client-side navigation within one class keeps the document (and its policy).
    expect(signerDocument('/app/credentials', '/app')).toEqual({ mount: true, reload: false });
    expect(signerDocument('/onboarding/wallets/import/evm', '/onboarding/wallets')).toEqual({ mount: true, reload: false });
    // Into a signer page from a page without its policy, or across classes (the bot check may be allowed on /login only): reload once.
    for (const [path, loaded] of [['/app', '/'], ['/app', '/docs'], ['/onboarding/wallets/import/evm', '/login'], ['/app', '/onboarding'], ['/login', '/app']] as const) {
      expect(signerDocument(path, loaded), `${loaded} -> ${path}`).toEqual({ mount: false, reload: true });
    }
    // After that reload the document is the page itself: no loop.
    expect(signerDocument('/onboarding/wallets/import/evm', '/onboarding/wallets/import/evm')).toEqual({ mount: true, reload: false });
    // Unknown load path: fails closed (no Privy) without reloading; a page that does not host the signer never mounts it.
    expect(signerDocument('/app', null)).toEqual({ mount: false, reload: false });
    expect(signerDocument('/', '/app')).toEqual({ mount: false, reload: false });
  });
});

it('waits for provider dismissal even if the SDK callback is missing and accepts sequential exports', async () => {
  const session = createExportSession();
  const first = session.run(() => new Promise<void>(() => undefined));
  session.observe(false);
  await expect(session.run(async () => undefined)).rejects.toThrow('PRIVY_EXPORT_IN_PROGRESS');
  session.observe(true);
  expect(session.active()).toBe(true);
  session.observe(false);
  await expect(first).rejects.toThrow('User exited the modal');
  await expect(session.run(async () => { throw new Error('provider failed'); })).rejects.toThrow('provider failed');
  await session.run(async () => undefined);
  expect(session.active()).toBe(false);
});

describe('MASTER-003 (P01, P02): a transaction that also upgrades the address, through the installed SDK', () => {
  const FROM = '0x' + '1'.repeat(40), DELEGATE = '0xe6cae83bde06e4c305530e199d7217f42808555b', tx = { to: FROM, value: '0x0', data: '0x34fcd5be00', chainId: 8453, nonce: '0x7', gas: '0x30d40', maxFeePerGas: '0x77359400', maxPriorityFeePerGas: '0xf4240' };
  const upgrade = { ...tx, authorization: { contractAddress: DELEGATE, nonce: '0x8', signature: '0x' + '5c'.repeat(32) + '6d'.repeat(32) + '1c' } };
  it('an ordinary transaction stays type 2 and names no list; a list larger than the SDK can count is refused', () => {
    expect(privyTransaction(FROM, tx)).toEqual({ from: FROM, to: FROM, value: '0x0', data: tx.data, chainId: 8453, nonce: '0x7', gasLimit: '0x30d40', maxFeePerGas: '0x77359400', maxPriorityFeePerGas: '0xf4240', type: 2 });
    expect(() => privyTransaction(FROM, { ...upgrade, authorization: { ...upgrade.authorization, nonce: '0xffffffffffffffff' } })).toThrow('FLOFI_WALLET_AUTHORIZATION_UNSUPPORTED');
  });
  // Types do not say it (Privy's `UnsignedTransactionRequest` has no `authorizationList`), so the real code is run: an SDK that drops the list, or asks a network for it, fails here.
  it('the SDK\'s own preparation and wallet request keep every field and the exact authorization, and ask no network', async () => {
    const file = sdkModule('authorizationList:e.authorizationList'), dependency = createRequire(file), module = sdkRequire(file) as Record<string, unknown>, asked: string[] = [];
    const { createPublicClient, custom } = dependency('viem') as { createPublicClient: (x: object) => object; custom: (x: object) => object }, { base } = dependency('viem/chains') as { base: object };
    const client = createPublicClient({ chain: base, transport: custom({ request: async ({ method }: { method: string }) => { asked.push(method); throw new Error('NO_NETWORK'); } }) });
    const prepare = Object.values(module).find(f => typeof f === 'function' && String(f).includes('authorizationList:e.authorizationList')) as (tx: object, client: object, from: string) => Promise<object>;
    const prepared = await prepare(privyTransaction(FROM, upgrade), client, FROM);
    const { toWalletApiUnsignedEthTransaction } = dependency('@privy-io/js-sdk-core') as { toWalletApiUnsignedEthTransaction: (x: object) => object };
    for (const value of [privyTransaction(FROM, upgrade), prepared]) expect(toWalletApiUnsignedEthTransaction(value)).toMatchObject({ type: 4, from: FROM, to: FROM, nonce: '0x7', chain_id: '0x2105', data: tx.data, value: '0x0', gas_limit: '0x30d40',
      max_fee_per_gas: '0x77359400', max_priority_fee_per_gas: '0xf4240', authorization_list: [{ contract: DELEGATE, chain_id: '0x2105', nonce: '0x8', r: '0x' + '5c'.repeat(32), s: '0x' + '6d'.repeat(32), y_parity: 1 }] });
    expect(asked).toEqual([]);
  });
});
