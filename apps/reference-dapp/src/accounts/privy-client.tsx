// SPDX-License-Identifier: AGPL-3.0-only
'use client';
/**
 * BUILD-FLOFI-PRIVY-UX-001: FloFi's browser side of Privy (sign-in, embedded wallets, signing).
 *
 * FloFi's pages talk to Privy only through `useFloFiPrivy()`, one small interface: sign in (Google, email code, Web3 wallet), read the
 * person's embedded wallets, create one, import one, export one, sign, log out. Its implementation is the official Privy React SDK
 * (`@privy-io/react-auth`). Only the MOCKED loopback browser suite replaces it, with a driver the test injects into the page (see
 * `EmulatedPrivy`); FloFi itself contains no emulator.
 *
 * Guarantees kept here, whatever the caller does:
 * - Every wallet operation shows Privy's own confirmation screen (`showWalletUIs: true`, never overridden): a signature always needs the
 *   person's click in Privy's frame, after FloFi's Review and Strategy Manifest.
 * - Creating or importing a wallet authorizes nothing, and no session signer, delegated action or authorization key is ever added to the person's FloFi Wallet. The one exception is a separate
 *   automation wallet (ADR-0012): the person adds FloFi's key to it, under a policy they own, when they turn on "Automatic within limits", and takes it off when they revoke.
 * - Keys live in Privy's isolated frame (`auth.privy.io`); an imported private key is handed to Privy's `importWallet` and nowhere else.
 * - Wallet login is offered for injected browser wallets only; WalletConnect stays off (and is not shipped; pnpm-workspace.yaml).
 */
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { PrivyProvider, useCreateWallet, useExportWallet, useImportWallet, useLinkEmail, useLinkWithOAuth, useLogin, useLoginWithEmail, useLoginWithOAuth, useLogout, usePrivy, useUser,
  useSign7702Authorization, useSigners, useSignMessage, useSignTransaction, useSignTypedData, useWallets as useEvmWallets, type PrivyClientConfig, type User } from '@privy-io/react-auth';
import { useCreateWallet as useCreateExtendedWallet, useExportWallet as useExportExtendedWallet } from '@privy-io/react-auth/extended-chains';
import { defaultSolanaRpcsPlugin, toSolanaWalletConnectors, useCreateWallet as useCreateSolanaWallet, useExportWallet as useExportSolanaWallet,
  useImportWallet as useImportSolanaWallet, useSignMessage as useSignSolanaMessage, useSignTransaction as useSignSolanaTransaction,
  useWallets as useSolanaWallets } from '@privy-io/react-auth/solana';
import type { PrivyBrowserConfig } from './privy-server';
import { signerPolicy } from './signer-pages';
import { PRIVY_WALLET_LIST } from './privy-hosts';
import { usePathname } from 'next/navigation';
import { createExportSession, createLoginChannel, FloFiAccountsContext as AccountsContext, FloFiPrivyContext as Context, privyCanSign, privyErrorCode, privyExportErrorCode, Registrar, useFloFiPrivy, type FloFiPrivy,
  type PrivyAutomationWallets, type PrivyEmbedded, type PrivyEvmTransaction, type PrivyExternalWallet, type PrivyLinkResult, type PrivyLoginEvent, type PrivyReview } from './privy-context';
export { currentFloFiPrivy, FloFiPrivyContext, privyErrorCode, useAccountsOffered, useFloFiPrivy, type FloFiPrivy, type PrivyEmbedded, type PrivyEvmTransaction,
  type PrivyLoginEvent, type PrivyReview } from './privy-context';
import { createWalletFrame } from './wallet-frame';
import { clearLinkMarker, LINK_PAGE, linkReturnAddress, oauthReturnUrl, readLinkMarker, writeLinkMarker } from './oauth-return';
import { safeWalletIcon, safeWalletName, type WalletEcosystem } from '../wallet/wallet-registry';
import { rememberPrivySolanaWallet } from '../wallet/wallet-hint';
import { EVM_NETWORKS } from '@defi-workflow-engine/action-registry';

/** The four mainnets FloFi signs on (privy-client.test.ts checks them against the action registry). Base is the default. */
export const PRIVY_EVM_CHAINS = Object.freeze([
  { id: 8453, name: 'Base', rpc: 'https://base-mainnet.rpc.privy.systems' },
  { id: 1, name: 'Ethereum', rpc: 'https://mainnet.rpc.privy.systems' },
  { id: 42161, name: 'Arbitrum One', rpc: 'https://arbitrum-mainnet.rpc.privy.systems' },
  { id: 4663, name: 'Robinhood Chain', rpc: 'https://rpc.mainnet.chain.robinhood.com' },
] as const);
type Chain = NonNullable<PrivyClientConfig['supportedChains']>[number];
/** The coin of each network Privy is given, from its profile. Which networks those are stays this file's own list. */
const currency = (id: number) => { const { name, symbol, decimals } = EVM_NETWORKS.of(id)!.native; return { name, symbol, decimals }; };
const chains = PRIVY_EVM_CHAINS.map(chain => ({ id: chain.id, name: chain.name, nativeCurrency: currency(chain.id),
  rpcUrls: { default: { http: [chain.rpc] } } }) as unknown as Chain);

/** Privy's configuration for FloFi. Exported for its unit test: these choices are security properties, not styling. */
export function floFiPrivyConfig(config: Pick<PrivyBrowserConfig, 'apple'>, origin?: string): PrivyClientConfig {
  return {
    // BUILD-FLOFI-PRODUCT-FIX-010 (P01): the registered return address, never this page's own (Privy refuses any other, its query included).
    ...origin ? { customOAuthRedirectUrl: oauthReturnUrl(origin) } : {},
    loginMethods: config.apple ? ['google', 'apple', 'email', 'wallet'] : ['google', 'email', 'wallet'],
    appearance: { theme: 'dark', accentColor: '#2343D9', logo: '/brand/flofi-wordmark-dark.png', landingHeader: 'Sign in to FloFi',
      // BUILD-FLOFI-POST-257-HOTFIX-001 (P0-1): no `walletChainType` here. Privy derives it from the app's own dashboard settings
      // (`wallet_auth`, `solana_wallet_auth`), so a wallet family the app does not accept is never offered. Forcing 'ethereum-and-solana'
      // listed Phantom and Solflare as Solana wallets while production had Solana wallet login off: Privy then refused every SIWS sign-in
      // ("Could not log in with wallet", then "Unable to connect wallet").
      showWalletLoginFirst: false,
      // Named catalog wallets make Privy fetch WalletConnect's explorer even with WalletConnect disabled.
      // Detected entries retain installed EVM/Solana wallets; Coinbase uses its existing separate relay.
      walletList: [...PRIVY_WALLET_LIST] },
    // Privy never creates a wallet on its own at login. BUILD-FLOFI-BETA-UX-INTELLIGENCE-001 (WS01): FloFi provisions the account's missing embedded
    // wallets itself, after its server confirmed the account (managed logins only, one per ecosystem; state/account-wallet-lifecycle.ts), or the
    // person clicks Create wallet. Creating authorizes nothing; Privy's confirmation screens are always shown for every signature.
    embeddedWallets: { ethereum: { createOnLogin: 'off' }, solana: { createOnLogin: 'off' }, showWalletUIs: true },
    externalWallets: { walletConnect: { enabled: false }, solana: { connectors: toSolanaWalletConnectors({ shouldAutoConnect: false }) } },
    supportedChains: chains, defaultChain: chains[0]!,
    plugins: [defaultSolanaRpcsPlugin()],
    legal: { privacyPolicyUrl: '/privacy' },
  };
}

const fail = (code: string): never => { throw new Error(code); };
/**
 * MASTER-003 (P02): the transaction as Privy's `useSignTransaction` takes it. The SDK passes `authorizationList` to its signer since 3.52.0, but its published type
 * leaves it out, hence the cast. What Privy signed is compared with what was approved, list included, before it is used (`wallet/evm-signed-transaction.ts`).
 */
export function privyTransaction(from: string, tx: PrivyEvmTransaction) {
  const a = tx.authorization, authorizationList = a && [{ address: a.contractAddress, chainId: tx.chainId, nonce: Number(BigInt(a.nonce)), r: `0x${a.signature.slice(2, 66)}`,
    s: `0x${a.signature.slice(66, 130)}`, yParity: Number.parseInt(a.signature.slice(130, 132), 16) - 27 }];
  if (a && BigInt(a.nonce) > BigInt(Number.MAX_SAFE_INTEGER)) fail('FLOFI_WALLET_AUTHORIZATION_UNSUPPORTED');
  return { from, to: tx.to, value: tx.value, data: tx.data, chainId: tx.chainId, nonce: tx.nonce, gasLimit: tx.gas, maxFeePerGas: tx.maxFeePerGas, maxPriorityFeePerGas: tx.maxPriorityFeePerGas,
    type: a ? 4 : 2, ...authorizationList ? { authorizationList } : {} };
}
/** Privy's confirmation screen, always shown, with FloFi's server summary of the reviewed attempt when there is one. */
const uiOptions = (review?: PrivyReview) => ({ showWalletUIs: true, buttonText: 'Sign',
  ...review ? { description: review.description, transactionInfo: { title: review.title, action: review.action } } : {} });

/**
 * BUILD-FLOFI-WALLET-PARITY-MASTER-001 (P02): after a Solana signature, @privy-io/react-auth (3.51.0, 3.53.1) shows "Transaction signed! You're all set." and gives
 * the signature back only when the person closes that screen (its EVM screen closes by itself). A person who stops there leaves FloFi without the signature
 * until the transaction expires (25 seconds for Jupiter Perps), so the screen says what is left to do. FloFi sends a transaction only after Privy answers.
 */
const SOLANA_SIGNED = Object.freeze({ successHeader: 'Signed. Close this window to send it', successDescription: 'FloFi sends nothing until you close this window.' });
/** ADR-0014: a scheduled payment is not sent when that screen closes. */
const SOLANA_SIGNED_FOR_LATER = Object.freeze({ successHeader: 'Signed. Close this window to continue', successDescription: 'FloFi sends this payment on its date.' });

/** ADR-0012: a wallet Privy generated after the person's first one. FloFi makes one only as an automation wallet; a wallet with an imported key has no place in that order. */
const isAutomationWallet = (wallet: { readonly chainType?: string; readonly walletIndex?: number | null; readonly imported?: boolean }) => (wallet.chainType === 'ethereum' || wallet.chainType === 'solana') && wallet.imported !== true && (wallet.walletIndex ?? 0) > 0;
export function automationWallets(user: User | null, ecosystem: WalletEcosystem = 'evm'): string[] {
  return (user?.linkedAccounts ?? []).map(account => account as { type?: string; walletClientType?: string; chainType?: string; address?: string; imported?: boolean; walletIndex?: number | null })
    .filter(wallet => wallet.type === 'wallet' && wallet.walletClientType === 'privy' && isAutomationWallet(wallet) && wallet.chainType === (ecosystem === 'evm' ? 'ethereum' : 'solana') && (ecosystem === 'evm' ? /^0x[0-9a-fA-F]{40}$/ : /^[1-9A-HJ-NP-Za-km-z]{32,44}$/).test(wallet.address ?? ''))
    .sort((a, b) => a.walletIndex! - b.walletIndex!).map(wallet => ecosystem === 'evm' ? wallet.address!.toLowerCase() : wallet.address!);
}
/** Embedded wallets of a Privy user (client view), without the automation wallets. */
export function embeddedWallets(user: User | null): PrivyEmbedded[] {
  return (user?.linkedAccounts ?? []).flatMap(account => {
    const wallet = account as { type?: string; walletClientType?: string; connectorType?: string; chainType?: string; address?: string; imported?: boolean; walletIndex?: number | null };
    if (isAutomationWallet(wallet)) return [];
    if (wallet.type !== 'wallet' || wallet.walletClientType !== 'privy' || (wallet.chainType !== 'ethereum' && wallet.chainType !== 'solana') || typeof wallet.address !== 'string') return [];
    const ecosystem: WalletEcosystem = wallet.chainType === 'ethereum' ? 'evm' : 'solana';
    return [{ ecosystem, address: ecosystem === 'evm' ? wallet.address.toLowerCase() : wallet.address, imported: wallet.imported === true }];
  });
}

/**
 * Privy's own embedded Solana wallets among the connected ones: their Wallet Standard wallet carries `isPrivyWallet` (Privy's SDK uses the
 * same flag). An external wallet connected through Privy (Phantom, …) never counts, even when it holds the same imported key.
 */
export function privyOwnSolanaWallets<T extends { readonly standardWallet?: unknown }>(wallets: readonly T[]): T[] {
  return wallets.filter(wallet => (wallet.standardWallet as { readonly isPrivyWallet?: unknown } | undefined)?.isPrivyWallet === true);
}

/**
 * BUILD-FLOFI-IDENTITY-RECOVERY-UX-001: Privy finishes ANY headless OAuth return through one shared step that links when a Privy session exists
 * and signs in (or signs up) otherwise. So exactly one completer is mounted per document: the login one on `/login` only, the link one on the
 * Sign-in methods page only — and the link one only for the Privy user FloFi checked before the redirect (`oauth-return.ts`, set by
 * `linkWithOAuth`). Any other return is stripped from the address, the Privy session ended, and nothing is linked or signed in.
 */
const OAUTH_RETURN = /[?&]privy_oauth_(?:code|state)=/;
function stripOAuthReturn() {
  const url = new URL(window.location.href);
  for (const key of [...url.searchParams.keys()]) if (key.startsWith('privy_oauth_')) url.searchParams.delete(key);
  window.history.replaceState(window.history.state, '', `${url.pathname}${url.search}${url.hash}`);
}
/** A buffered channel of link outcomes (the result of a return can arrive before the page subscribes). */
function createLinkChannel() {
  const listeners = new Set<(result: PrivyLinkResult) => void>();
  let pending: PrivyLinkResult | null = null;
  return {
    emit(result: PrivyLinkResult) { if (!listeners.size) { pending = result; return; } for (const listener of [...listeners]) listener(result); },
    subscribe(listener: (result: PrivyLinkResult) => void): () => void {
      listeners.add(listener);
      if (pending) { const result = pending; pending = null; queueMicrotask(() => { if (listeners.has(listener)) listener(result); }); }
      return () => { listeners.delete(listener); };
    },
  };
}
type OAuthStart = (input: { provider: 'google' | 'apple' }) => Promise<void>;
function LoginOAuthCompleter({ callbacks, start }: { callbacks: Parameters<typeof useLoginWithOAuth>[0]; start: { current: OAuthStart | null } }) {
  const oauth = useLoginWithOAuth(callbacks);
  useEffect(() => { start.current = oauth.initOAuth; return () => { start.current = null; }; }, [oauth.initOAuth, start]);
  return null;
}
type EmailLink = { sendCode: (input: { email: string }) => Promise<void>; linkWithCode: (input: { code: string }) => Promise<unknown> };
function LinkCompleter({ start, email, emit }: { start: { current: OAuthStart | null }; email: { current: EmailLink | null }; emit: (result: PrivyLinkResult) => void }) {
  const oauth = useLinkWithOAuth(), linkEmail = useLinkEmail();
  useEffect(() => { start.current = oauth.initOAuth as OAuthStart; return () => { start.current = null; }; }, [oauth.initOAuth, start]);
  useEffect(() => { email.current = linkEmail as unknown as EmailLink; return () => { email.current = null; }; }, [linkEmail, email]);
  const status = oauth.state.status;
  useEffect(() => {
    if (status === 'done') { clearLinkMarker(); emit({ status: 'linked' }); }
    else if (status === 'error') { clearLinkMarker(); emit({ status: 'error', code: privyErrorCode((oauth.state as { error?: unknown }).error, 'ACCOUNT_LINK_FAILED') }); }
  }, [status]); // Reports each terminal state once.
  return null;
}

function PrivyBridge({ children, page }: { children: ReactNode; page: string }) {
  const privy = usePrivy();
  const { refreshUser } = useUser();
  const refreshing = useRef(Promise.resolve());
  const activeUser = useRef(privy.user?.id);
  activeUser.current = privy.user?.id;
  const creations = useRef(new Map<string, Promise<{ address: string }>>());
  const exporting = useRef(createExportSession());
  useEffect(() => exporting.current.observe(privy.isModalOpen), [privy.isModalOpen]);
  useEffect(() => { creations.current.clear(); made.current.clear(); }, [privy.user?.id]);
  const logins = useRef(createLoginChannel()), errorListeners = useRef(new Set<(code: string) => void>());
  const emit = useCallback((event: PrivyLoginEvent) => logins.current.emit(event), []);
  const emitError = useCallback((cause: unknown) => { const code = privyErrorCode(cause, 'PRIVY_SIGN_IN_FAILED'); for (const listener of [...errorListeners.current]) listener(code); }, []);
  type LoginCompleted = Parameters<NonNullable<NonNullable<Parameters<typeof useLogin>[0]>['onComplete']>>[0];
  const callbacks = useMemo(() => ({ onComplete: ({ wasAlreadyAuthenticated, loginAccount }: Pick<LoginCompleted, 'wasAlreadyAuthenticated' | 'loginAccount'>) => {
    if (page === '/login' && !wasAlreadyAuthenticated && loginAccount?.type === 'wallet' && loginAccount.chainType === 'solana' &&
        loginAccount.walletClientType && loginAccount.walletClientType !== 'privy' && loginAccount.connectorType !== 'embedded')
      rememberPrivySolanaWallet(loginAccount.address, loginAccount.walletClientType);
    emit({ wasAlreadyAuthenticated });
  },
    onError: (cause: unknown) => emitError(cause) }), [emit, emitError, page]);
  const { login } = useLogin(callbacks);
  const loginStart = useRef<OAuthStart | null>(null), linkStart = useRef<OAuthStart | null>(null), linkEmail = useRef<EmailLink | null>(null);
  const links = useRef(createLinkChannel());
  const email = useLoginWithEmail(callbacks);
  // The link completer runs only on the Sign-in methods page, signed in at Privy, and (for a return) as the Privy user FloFi checked.
  const linkPage = page === LINK_PAGE, returning = typeof window !== 'undefined' && OAUTH_RETURN.test(window.location.search);
  const expected = linkPage && returning ? readLinkMarker() : null;
  const linkReturning = !linkPage && returning && linkReturnAddress(window.location.search, readLinkMarker() !== null) !== null;
  const linkAllowed = linkPage && privy.ready && privy.authenticated && (!returning || (expected !== null && privy.user?.id === expected));
  useEffect(() => {
    if (!linkPage || !returning || !privy.ready || linkAllowed) return;
    // A return FloFi did not start for this Privy user: never completed (it could link to someone else or sign up a new user).
    stripOAuthReturn(); clearLinkMarker();
    void logout().catch(() => undefined);
    links.current.emit({ status: 'error', code: 'ACCOUNT_LINK_NOT_CONFIRMED' });
  }, [linkPage, returning, privy.ready, linkAllowed]); // `logout` is stable.
  const { logout } = useLogout();
  const { createWallet: createEvm } = useCreateWallet();
  const { createWallet: createExtended } = useCreateExtendedWallet();
  const { exportWallet: exportExtended } = useExportExtendedWallet();
  const { createWallet: createSolana } = useCreateSolanaWallet();
  const { importWallet: importEvm } = useImportWallet();
  const { importWallet: importSolana } = useImportSolanaWallet();
  const { exportWallet: exportEvm } = useExportWallet();
  const { exportWallet: exportSolana } = useExportSolanaWallet();
  const { signTransaction: signEvm } = useSignTransaction();
  const { signMessage: signEvmText } = useSignMessage();
  const { signTypedData: signEvmTyped } = useSignTypedData();
  const { signAuthorization: signEvm7702 } = useSign7702Authorization();
  const { addSigners, removeSigners } = useSigners();
  /** Automation wallets made on this page, before Privy's view of the person lists them. */ const made = useRef(new Set<string>());
  const { signTransaction: signSolana } = useSignSolanaTransaction();
  const { signMessage: signSolanaText } = useSignSolanaMessage();
  // Privy's own wallet readiness (issue #149): the EVM embedded wallet's frame and the Solana wallet objects load after `usePrivy().ready`.
  const { wallets: connectedEvm, ready: evmWalletsReady } = useEvmWallets();
  const { wallets: connectedSolana, ready: solanaReady } = useSolanaWallets();
  // BUILD-FLOFI-PRODUCT-FIX-010 (P04): a wallet is created by the function of the latest render, once Privy's frame is up (`wallet-frame.ts`), and not by the one kept from the sign-in.
  const creators = { evm: async () => (await createEvm()).address, solana: async () => (await createSolana()).wallet.address };
  const frameRef = useRef<ReturnType<typeof createWalletFrame<string>> | null>(null), frame = frameRef.current ??= createWalletFrame(creators);
  useEffect(() => { frame.rendered(creators, { evm: evmWalletsReady, solana: solanaReady }); });
  const [evmDisplay, setEvmDisplay] = useState<ReadonlyMap<object, Pick<PrivyExternalWallet, 'chainId' | 'connectionRef'>>>(new Map());
  useEffect(() => {
    if (!evmWalletsReady || !privy.authenticated || !/^\/app(?:\/|$)/.test(page)) return;
    let active = true;
    const subscriptions: Array<() => void> = [];
    for (const wallet of connectedEvm) {
      if (wallet.connectorType === 'embedded') continue;
      void wallet.getEthereumProvider().then(async provider => {
        if (!active) return;
        const publish = (id: unknown) => {
          if (!active) return;
          const chainId = typeof id === 'string' && /^0x[0-9a-f]{1,16}$/i.test(id) ? `0x${BigInt(id).toString(16)}` : null;
          setEvmDisplay(current => new Map(connectedEvm.flatMap(candidate => {
            const info = candidate === wallet ? { chainId, connectionRef: provider } : current.get(candidate);
            return info ? [[candidate, info] as const] : [];
          })));
        };
        let changed = false;
        const chainChanged = (chain: unknown) => { changed = true; publish(chain); };
        const connected = (info: { chainId?: unknown } | undefined) => chainChanged(info?.chainId);
        const disconnected = () => { changed = true; publish(null); };
        provider.on('connect', connected);
        provider.on('chainChanged', chainChanged);
        provider.on('disconnect', disconnected);
        subscriptions.push(() => {
          provider.removeListener('connect', connected);
          provider.removeListener('chainChanged', chainChanged);
          provider.removeListener('disconnect', disconnected);
        });
        const id: unknown = await provider.request({ method: 'eth_chainId' }).catch(() => null);
        if (!changed) publish(id);
      }).catch(() => undefined);
    }
    return () => { active = false; subscriptions.forEach(stop => stop()); };
  }, [connectedEvm, evmWalletsReady, privy.authenticated, page]);
  // Only Privy's own embedded Solana wallet (its standard wallet carries `isPrivyWallet`, as Privy's SDK checks): never an external wallet
  // (Phantom, …) connected through Privy, even one holding the same imported key.
  const solanaWallets = useMemo(() => privyOwnSolanaWallets(connectedSolana), [connectedSolana]);
  const solanaWallet = useCallback((address: string) => solanaWallets.find(wallet => wallet.address === address)
    ?? fail('FLOFI_WALLET_ACCOUNT_MISMATCH'), [solanaWallets]);

  const value = useMemo<FloFiPrivy>(() => {
    const embedded = embeddedWallets(privy.user);
    const externalEvm: PrivyExternalWallet[] = evmWalletsReady ? connectedEvm.filter(wallet => wallet.connectorType !== 'embedded').map(wallet => ({
      ecosystem: 'evm', address: wallet.address.toLowerCase(), name: safeWalletName(wallet.meta.name, 'EVM wallet'),
      icon: safeWalletIcon(wallet.meta.icon), chainId: null, ...evmDisplay.get(wallet),
    })) : [];
    const externalSolana: PrivyExternalWallet[] = solanaReady ? connectedSolana.filter(wallet => !solanaWallets.includes(wallet)).map(wallet => ({
      ecosystem: 'solana', address: wallet.address, name: safeWalletName(wallet.standardWallet.name, 'Solana wallet'),
      icon: safeWalletIcon(wallet.standardWallet.icon), chainId: null, connectionRef: wallet.standardWallet,
    })) : [];
    const listed = (ecosystem: WalletEcosystem, address: string) => embedded.some(wallet => wallet.ecosystem === ecosystem
      && wallet.address === (ecosystem === 'evm' ? address.toLowerCase() : address));
    const own = (ecosystem: WalletEcosystem, address: string) => listed(ecosystem, address) || fail('FLOFI_WALLET_ACCOUNT_MISMATCH');
    // Signing needs Privy's own readiness for the wallet's ecosystem, not only its session (`privyCanSign`); Solana also its wallet object.
    const readiness = { ready: privy.ready, authenticated: privy.authenticated, embedded, evmWalletsReady, solanaWalletsReady: solanaReady,
      solanaWallets: solanaWallets.map(wallet => wallet.address) };
    const canSign = (ecosystem: WalletEcosystem, address: string) => privyCanSign(readiness, ecosystem, address);
    const wrap = async <T,>(run: () => Promise<T>, fallback: string): Promise<T> => { try { return await run(); } catch (cause) { throw new Error(privyErrorCode(cause, fallback), { cause }); } };
    const automated = automationWallets(privy.user), automatedSolana = automationWallets(privy.user, 'solana'), key = (address: string) => address.startsWith('0x') ? address.toLowerCase() : address;
    const automatic = (address: string) => automated.includes(key(address)) || automatedSolana.includes(address) || made.current.has(key(address)) || fail('FLOFI_WALLET_ACCOUNT_MISMATCH');
    // ADR-0012: every method here refuses the person's FloFi Wallet, so FloFi's key can never be added to it from this page.
    const automation: PrivyAutomationWallets = {
      wallets: automated,
      create: () => wrap(async () => {
        const id = privy.user?.id ?? fail('PRIVY_SESSION_REQUIRED'), address = (await createEvm({ createAdditional: true })).address.toLowerCase();
        if (activeUser.current !== id || embedded.some(wallet => wallet.address === address)) fail('PRIVY_SESSION_CHANGED');
        made.current.add(address);
        await refreshUser().catch(() => undefined);
        return { address };
      }, 'PRIVY_WALLET_CREATE_FAILED'),
      signTypedData: (address, typedData, review) => wrap(async () => { automatic(address); return (await signEvmTyped(typedData as unknown as Parameters<typeof signEvmTyped>[0], { address, uiOptions: uiOptions(review) })).signature; }, 'FLOFI_WALLET_SIGNATURE_UNKNOWN'),
      signTransaction: (address, tx, review) => wrap(async () => { automatic(address); return (await signEvm(privyTransaction(address, tx) as Parameters<typeof signEvm>[0], { address, uiOptions: uiOptions(review) })).signature; }, 'FLOFI_WALLET_SIGNATURE_UNKNOWN'),
      addSigner: (address, { signerId, policyId }) => wrap(async () => { automatic(address); if (!signerId || !policyId) fail('AUTOMATION_POLICY_REFUSED'); await addSigners({ address, signers: [{ signerId, policyIds: [policyId] }] }); }, 'AUTOMATION_SIGNER_NOT_ADDED'),
      removeSigners: address => wrap(async () => { automatic(address); await removeSigners({ address }); }, 'AUTOMATION_SIGNER_NOT_REMOVED'),
      solana: {
        wallets: automatedSolana,
        create: () => wrap(async () => {
          const id = privy.user?.id ?? fail('PRIVY_SESSION_REQUIRED'), { address } = (await createSolana({ createAdditional: true })).wallet;
          if (activeUser.current !== id || embedded.some(wallet => wallet.address === address)) fail('PRIVY_SESSION_CHANGED');
          made.current.add(address);
          await refreshUser().catch(() => undefined);
          return { address };
        }, 'PRIVY_WALLET_CREATE_FAILED'),
        signMessage: (address, message, review) => wrap(async () => { automatic(address); const { signature } = await signSolanaText({ message: new TextEncoder().encode(message), wallet: solanaWallet(address), options: { uiOptions: { title: review?.title ?? '', description: review?.description ?? '' } } });
          return `0x${Array.from(signature, byte => byte.toString(16).padStart(2, '0')).join('')}`; }, 'FLOFI_WALLET_SIGNATURE_UNKNOWN'),
        signTransaction: (address, transaction, review) => wrap(async () => { automatic(address); const { signedTransaction } = await signSolana({ transaction: Uint8Array.from(atob(transaction), c => c.charCodeAt(0)), wallet: solanaWallet(address), chain: 'solana:mainnet', options: { uiOptions: { ...uiOptions(review), ...SOLANA_SIGNED } } });
          return btoa(String.fromCharCode(...signedTransaction)); }, 'FLOFI_WALLET_SIGNATURE_UNKNOWN'),
      },
    };
    return {
      automation,
      ready: privy.ready, authenticated: privy.ready && privy.authenticated, userId: privy.user?.id ?? null, embedded, canSign,
      externalWallets: { ready: { evm: evmWalletsReady, solana: solanaReady }, connected: [...externalEvm, ...externalSolana] },
      getAccessToken: () => privy.getAccessToken().catch(() => null),
      onLogin: listener => logins.current.subscribe(listener),
      onLoginError: listener => { errorListeners.current.add(listener); return () => { errorListeners.current.delete(listener); }; },
      loginWithOAuth: provider => wrap(() => (loginStart.current ?? fail('PRIVY_UNAVAILABLE'))({ provider }), 'PRIVY_SIGN_IN_FAILED'),
      linkWithOAuth: provider => wrap(async () => {
        const start = linkStart.current ?? fail('PRIVY_UNAVAILABLE'), did = privy.user?.id ?? fail('PRIVY_SESSION_REQUIRED');
        writeLinkMarker(did);
        await start!({ provider });
      }, 'ACCOUNT_LINK_FAILED'),
      sendLinkEmailCode: address => wrap(() => (linkEmail.current ?? fail('PRIVY_UNAVAILABLE'))!.sendCode({ email: address }), 'PRIVY_EMAIL_CODE_FAILED'),
      linkWithEmailCode: code => wrap(async () => { await (linkEmail.current ?? fail('PRIVY_UNAVAILABLE'))!.linkWithCode({ code }); }, 'PRIVY_EMAIL_CODE_INVALID'),
      onLinkResult: listener => links.current.subscribe(listener),
      sendEmailCode: address => wrap(() => email.sendCode({ email: address }), 'PRIVY_EMAIL_CODE_FAILED'),
      loginWithEmailCode: code => wrap(() => email.loginWithCode({ code }), 'PRIVY_EMAIL_CODE_INVALID'),
      loginWithWallet: () => login({ loginMethods: ['wallet'] }), // the wallet families the Privy app accepts (see `appearance`)
      createBitcoinWallet: () => wrap(async () => { await createExtended({ chainType: 'bitcoin-segwit' }); }, 'PRIVY_WALLET_CREATE_FAILED'),
      exportBitcoinWallet: address => wrap(() => exportExtended({ address }), 'PRIVY_WALLET_EXPORT_FAILED'),
      createWallet: ecosystem => wrap(async () => {
        const id = privy.user?.id ?? fail('PRIVY_SESSION_REQUIRED');
        const key = id + ':' + ecosystem;
        const existing = embedded.find(w => w.ecosystem === ecosystem && !w.imported);
        if (existing) return { address: existing.address };
        const pending = creations.current.get(key);
        if (pending) return pending;
        const creation = (async () => {
          const address = await frame.create(ecosystem, () => activeUser.current === id);
          // Refresh the SDK view concurrently with server verification. Neither proves
          // ownership to FloFi until the server reads the account directly from Privy.
          refreshing.current = refreshing.current.then(async () => {
            if (activeUser.current === id) await refreshUser();
          }).catch(() => undefined);
          return { address: ecosystem === 'evm' ? address.toLowerCase() : address };
        })();
        creations.current.set(key, creation);
        try { return await creation; }
        catch (cause) { creations.current.delete(key); throw cause; }
      }, 'PRIVY_WALLET_CREATE_FAILED'),
      importWallet: (ecosystem, privateKey) => wrap(async () => {
        const wallet = ecosystem === 'evm' ? await importEvm({ privateKey }) : await importSolana({ privateKey });
        return { address: ecosystem === 'evm' ? wallet.address.toLowerCase() : wallet.address };
      }, 'PRIVY_WALLET_IMPORT_FAILED'),
      exportWallet: async (ecosystem, address) => {
        if (privy.isModalOpen || exporting.current.active()) fail('PRIVY_EXPORT_IN_PROGRESS');
        try {
          own(ecosystem, address);
          await exporting.current.run(() => ecosystem === 'evm' ? exportEvm({ address }) : exportSolana({ address }));
        } catch (cause) { fail(privyExportErrorCode(cause)); }
      },
      signEvmTransaction: (address, tx, review) => wrap(async () => {
        own('evm', address);
        const { signature } = await signEvm(privyTransaction(address, tx) as Parameters<typeof signEvm>[0], { address, uiOptions: uiOptions(review) });
        return signature;
      }, 'FLOFI_WALLET_SIGNATURE_UNKNOWN'),
      signEvmMessage: (address, message) => wrap(async () => { own('evm', address); return (await signEvmText({ message }, { address })).signature; }, 'FLOFI_WALLET_SIGNATURE_UNKNOWN'),
      signEvmTypedData: (address, typedData, review) => wrap(async () => {
        own('evm', address);
        const input = { types: typedData.types, domain: typedData.domain, primaryType: typedData.primaryType, message: typedData.message } as unknown as Parameters<typeof signEvmTyped>[0];
        return (await signEvmTyped(input, { address, uiOptions: uiOptions(review) })).signature;
      }, 'FLOFI_WALLET_SIGNATURE_UNKNOWN'),
      signEvmAuthorization: (address, authorization) => wrap(async () => {
        own('evm', address);
        // Privy's nonce is a JS number: only a tuple it can carry exactly is asked (FloFi's server bound it to the account's nonce).
        if (authorization.nonce > BigInt(Number.MAX_SAFE_INTEGER) || authorization.chainId <= 0) fail('FLOFI_WALLET_AUTHORIZATION_UNSUPPORTED');
        const signed = await signEvm7702({ contractAddress: authorization.contractAddress as `0x${string}`, chainId: authorization.chainId,
          nonce: Number(authorization.nonce) }, { address });
        // Exactly the tuple asked for (Privy fills nothing else): another chain, contract or nonce is never returned as this signature.
        if (signed.chainId !== authorization.chainId || String(signed.address).toLowerCase() !== authorization.contractAddress.toLowerCase()
          || BigInt(signed.nonce) !== authorization.nonce || (signed.yParity !== 0 && signed.yParity !== 1)) fail('FLOFI_WALLET_SIGNATURE_UNKNOWN');
        const word = (v: string) => /^0x[0-9a-fA-F]{1,64}$/.test(v) ? v.slice(2).toLowerCase().padStart(64, '0') : fail('FLOFI_WALLET_SIGNATURE_UNKNOWN');
        return `0x${word(signed.r)}${word(signed.s)}${(signed.yParity + 27).toString(16)}`;
      }, 'FLOFI_WALLET_SIGNATURE_UNKNOWN'),
      signSolanaTransaction: (address, transaction, review) => wrap(async () => {
        own('solana', address);
        return (await signSolana({ transaction, wallet: solanaWallet(address), chain: 'solana:mainnet', options: { uiOptions: { ...uiOptions(review), ...review?.later ? SOLANA_SIGNED_FOR_LATER : SOLANA_SIGNED } } })).signedTransaction;
      }, 'FLOFI_WALLET_SIGNATURE_UNKNOWN'),
      signSolanaMessage: (address, message) => wrap(async () => { own('solana', address); return (await signSolanaText({ message, wallet: solanaWallet(address) })).signature; },
        'FLOFI_WALLET_SIGNATURE_UNKNOWN'),
      logout: () => logout().catch(() => undefined),
    };
  }, [privy, refreshUser, email, login, logout, frame, createExtended, exportExtended, importEvm, importSolana, exportEvm, exportSolana, signEvm, signEvmText, signEvmTyped, signEvm7702, addSigners, removeSigners, createEvm, signSolana,
    signSolanaText, connectedEvm, connectedSolana, solanaWallet, solanaWallets, solanaReady, evmWalletsReady, evmDisplay]);
  return <Context.Provider value={value}><Registrar/>
    {/* Privy's login completer can link an OAuth return to the active user. Wait for the session check before mounting it. */}
    {/* A link's return only passes through here (`linkReturnAddress`): it is completed in Sign-in methods, never as a sign-in. */}
    {page === '/login' && privy.ready && (!returning || !privy.authenticated && !linkReturning) && <LoginOAuthCompleter callbacks={callbacks} start={loginStart}/>}
    {linkAllowed && <LinkCompleter start={linkStart} email={linkEmail} emit={result => links.current.emit(result)}/>}
    {children}</Context.Provider>;
}

/**
 * The MOCKED loopback browser suite's stand-in for Privy (e2e/privy-emulator-client.js, injected by the test into the page). FloFi uses it
 * only when the server itself runs in MOCKED loopback mode (`FLOFI_PRIVY_E2E`, refused on every hosted deployment) and the page is served
 * from a loopback host; otherwise there is no Privy at all (fail closed). The implementation lives in the test harness, not in FloFi.
 */
export type PrivyDriver = Omit<FloFiPrivy, 'ready' | 'authenticated' | 'userId' | 'embedded' | 'externalWallets' | 'canSign' | 'signEvmTypedData' | 'signEvmAuthorization' | 'automation'> & {
  /** ADR-0012: optional in the stand-in; its wallets come with the snapshot. */ readonly automation?: Omit<PrivyAutomationWallets, 'wallets' | 'solana'> & { readonly solana?: Omit<NonNullable<PrivyAutomationWallets['solana']>, 'wallets'> };
  /** BUILD-FLOFI-GAS-ABSTRACTION-MULTICHAIN-003: optional in the stand-in; without it typed data is refused (nothing is signed). */
  readonly signEvmTypedData?: FloFiPrivy['signEvmTypedData'];
  /** Owner requirement (FloFi Wallet + Circle): optional in the stand-in; without it an authorization is refused (nothing is signed). */
  readonly signEvmAuthorization?: FloFiPrivy['signEvmAuthorization'];
  readonly snapshot: () => Pick<FloFiPrivy, 'ready' | 'authenticated' | 'userId' | 'embedded' | 'externalWallets'> & { readonly automationWallets?: readonly string[]; readonly solanaAutomationWallets?: readonly string[] };
  readonly subscribe: (listener: () => void) => () => void;
  /** Test only: receives FloFi's own signing request function (src/wallet/flofi-privy-signer.ts). */
  readonly attachFloFi?: (flofi: { readonly request: (request: never) => Promise<unknown> }) => void;
};
const LOOPBACK_HOSTS: ReadonlySet<string> = new Set(['127.0.0.1', 'localhost']);
function loopbackDriver(): PrivyDriver | null {
  if (typeof window === 'undefined' || !LOOPBACK_HOSTS.has(window.location.hostname)) return null;
  const driver = (window as { __FLOFI_PRIVY_E2E__?: PrivyDriver }).__FLOFI_PRIVY_E2E__;
  return driver && typeof driver.snapshot === 'function' && typeof driver.subscribe === 'function' ? driver : null;
}
const NO_DRIVER = Object.freeze({ ready: false, authenticated: false, userId: null, embedded: Object.freeze([]) as readonly PrivyEmbedded[] });
/** Stub FloFiPrivy while the loopback driver has not attached yet (SSR and the first client paint). Non-null so sign-in SSR matches
 * PrivyBridge: methods unavailable-but-configured, never the false "not configured on this deployment" status. */
const PENDING: FloFiPrivy = Object.freeze({
  ...NO_DRIVER,
  canSign: () => false,
  getAccessToken: async () => null,
  onLogin: () => () => undefined,
  onLoginError: () => () => undefined,
  loginWithOAuth: async () => fail('PRIVY_UNAVAILABLE'),
  sendEmailCode: async () => fail('PRIVY_UNAVAILABLE'),
  loginWithEmailCode: async () => fail('PRIVY_UNAVAILABLE'),
  loginWithWallet: () => fail('PRIVY_UNAVAILABLE'),
  createWallet: async () => fail('PRIVY_UNAVAILABLE'),
  importWallet: async () => fail('PRIVY_UNAVAILABLE'),
  exportWallet: async () => fail('PRIVY_UNAVAILABLE'),
  signEvmTransaction: async () => fail('PRIVY_UNAVAILABLE'),
  signEvmMessage: async () => fail('PRIVY_UNAVAILABLE'),
  signEvmTypedData: async () => fail('PRIVY_UNAVAILABLE'),
  signEvmAuthorization: async () => fail('PRIVY_UNAVAILABLE'),
  signSolanaTransaction: async () => fail('PRIVY_UNAVAILABLE'),
  signSolanaMessage: async () => fail('PRIVY_UNAVAILABLE'),
  logout: async () => undefined,
});
function EmulatedPrivy({ children }: { children: ReactNode }) {
  const [driver, setDriver] = useState<PrivyDriver | null>(null);
  const logins = useRef(createLoginChannel());
  useEffect(() => { setDriver(loopbackDriver()); }, []);
  useEffect(() => driver?.onLogin(event => logins.current.emit(event)), [driver]);
  // The suite drives FloFi's own signing path (gate → Privy → result) the way a wallet store does, through FloFi's real function.
  useEffect(() => { if (driver?.attachFloFi) void import('../wallet/flofi-privy-signer').then(module => driver.attachFloFi!({ request: module.requestThroughPrivy })); }, [driver]);
  const subscribe = useCallback((listener: () => void) => driver?.subscribe(listener) ?? (() => undefined), [driver]);
  const snapshot: ReturnType<PrivyDriver['snapshot']> = useSyncExternalStore(subscribe, () => driver?.snapshot() ?? NO_DRIVER, () => NO_DRIVER);
  const value = useMemo<FloFiPrivy>(() => {
    if (!driver) return PENDING;
    // The stand-in's errors go through the same mapping as Privy's (PrivyBridge): FloFi only ever sees its own codes.
    const wrap = <A extends unknown[], R>(run: (...args: A) => Promise<R>, fallback: string) => async (...args: A): Promise<R> => {
      try { return await run(...args); } catch (cause) { throw new Error(privyErrorCode(cause, fallback), { cause }); }
    };
    const canSign = (ecosystem: WalletEcosystem, address: string) => snapshot.ready && snapshot.authenticated && snapshot.embedded.some(wallet =>
      wallet.ecosystem === ecosystem && wallet.address === (ecosystem === 'evm' ? address.toLowerCase() : address));
    return { ...snapshot, canSign, getAccessToken: driver.getAccessToken, onLogin: listener => logins.current.subscribe(listener), onLoginError: driver.onLoginError, loginWithWallet: driver.loginWithWallet,
      logout: driver.logout, loginWithOAuth: wrap(driver.loginWithOAuth, 'PRIVY_SIGN_IN_FAILED'), sendEmailCode: wrap(driver.sendEmailCode, 'PRIVY_EMAIL_CODE_FAILED'),
      loginWithEmailCode: wrap(driver.loginWithEmailCode, 'PRIVY_EMAIL_CODE_INVALID'), createWallet: wrap(driver.createWallet, 'PRIVY_WALLET_CREATE_FAILED'),
      importWallet: wrap(driver.importWallet, 'PRIVY_WALLET_IMPORT_FAILED'), exportWallet: async (ecosystem, address) => {
        try { await driver.exportWallet(ecosystem, address); }
        catch (cause) { fail(privyExportErrorCode(cause)); }
      },
      signEvmTransaction: wrap(driver.signEvmTransaction, 'FLOFI_WALLET_SIGNATURE_UNKNOWN'), signEvmMessage: wrap(driver.signEvmMessage, 'FLOFI_WALLET_SIGNATURE_UNKNOWN'),
      signEvmTypedData: driver.signEvmTypedData ? wrap(driver.signEvmTypedData, 'FLOFI_WALLET_SIGNATURE_UNKNOWN') : async () => fail('PRIVY_UNAVAILABLE'),
      signEvmAuthorization: driver.signEvmAuthorization ? wrap(driver.signEvmAuthorization, 'FLOFI_WALLET_SIGNATURE_UNKNOWN') : async () => fail('PRIVY_UNAVAILABLE'),
      signSolanaTransaction: wrap(driver.signSolanaTransaction, 'FLOFI_WALLET_SIGNATURE_UNKNOWN'), signSolanaMessage: wrap(driver.signSolanaMessage, 'FLOFI_WALLET_SIGNATURE_UNKNOWN'),
      ...driver.automation ? { automation: { wallets: snapshot.automationWallets ?? [], create: wrap(driver.automation.create, 'PRIVY_WALLET_CREATE_FAILED'), signTypedData: wrap(driver.automation.signTypedData, 'FLOFI_WALLET_SIGNATURE_UNKNOWN'),
        signTransaction: wrap(driver.automation.signTransaction, 'FLOFI_WALLET_SIGNATURE_UNKNOWN'), addSigner: wrap(driver.automation.addSigner, 'AUTOMATION_SIGNER_NOT_ADDED'), removeSigners: wrap(driver.automation.removeSigners, 'AUTOMATION_SIGNER_NOT_REMOVED'),
        ...driver.automation.solana ? { solana: { wallets: snapshot.solanaAutomationWallets ?? [], create: wrap(driver.automation.solana.create, 'PRIVY_WALLET_CREATE_FAILED'), signMessage: wrap(driver.automation.solana.signMessage, 'FLOFI_WALLET_SIGNATURE_UNKNOWN'), signTransaction: wrap(driver.automation.solana.signTransaction, 'FLOFI_WALLET_SIGNATURE_UNKNOWN') } } : {} } } : {},
      // BUILD-FLOFI-IDENTITY-RECOVERY-UX-001: the stand-in links in place (no redirect); a stand-in without linking offers none.
      ...driver.linkWithOAuth ? { linkWithOAuth: wrap(driver.linkWithOAuth, 'ACCOUNT_LINK_FAILED') } : {},
      ...driver.sendLinkEmailCode ? { sendLinkEmailCode: wrap(driver.sendLinkEmailCode, 'PRIVY_EMAIL_CODE_FAILED') } : {},
      ...driver.linkWithEmailCode ? { linkWithEmailCode: wrap(driver.linkWithEmailCode, 'PRIVY_EMAIL_CODE_INVALID') } : {},
      ...driver.onLinkResult ? { onLinkResult: driver.onLinkResult } : {} };
  }, [driver, snapshot]);
  return <Context.Provider value={value}><Registrar/>{children}</Context.Provider>;
}

const NO_CHANGES = () => () => undefined;
/** The path this document was loaded at (Navigation Timing), or null when the browser does not say. */
export function loadedDocumentPath(): string | null {
  try {
    const entry = performance.getEntriesByType('navigation')[0];
    return entry?.name ? new URL(entry.name).pathname : null;
  } catch { return null; }
}
/**
 * Whether Privy may mount for the page at `pathname` in a document loaded at `loaded`, and whether the document must be reloaded first.
 * Privy mounts only when the document was served the same class of signer policy as the page needs (src/accounts/signer-pages.ts); a
 * document that was not (one reached by a client-side navigation) is reloaded once, so it is served that page's own policy. When the
 * browser does not say where the document was loaded, Privy stays unmounted (fails closed, never a reload loop).
 */
export function signerDocument(pathname: string, loaded: string | null): { readonly mount: boolean; readonly reload: boolean } {
  const policy = signerPolicy(pathname);
  if (policy === null || loaded === null) return { mount: false, reload: false };
  const same = signerPolicy(loaded) === policy;
  return { mount: same, reload: !same };
}

/**
 * Wraps a page in FloFi's Privy context. `config` comes from the server (`accountState().privy`): null means Privy is not configured here.
 *
 * Privy is mounted only in a document that was loaded as a page hosting the signer with that page's class of policy (signerDocument).
 * On the server and while hydrating, the document is the page being rendered (the proxy served it its own policy), so a page loaded
 * directly renders Privy from the start and is never remounted; a page reached by a client-side navigation from another class of page is
 * reloaded instead, and renders nothing until then.
 */
export function FloFiPrivyProvider({ config, accounts = false, children }: { config: PrivyBrowserConfig | null; accounts?: boolean; children: ReactNode }) {
  // BUILD-FLOFI-EXECUTION-PERFORMANCE-001: keyed on the configuration's content, not its object identity. A server action that sets a cookie
  // re-renders the layout with an equal but new `config` object; Privy must not receive new settings (and possibly re-initialise) for it.
  const configKey = config ? JSON.stringify(config) : null;
  const settings = useMemo(() => configKey ? floFiPrivyConfig(JSON.parse(configKey) as PrivyBrowserConfig, typeof window === 'undefined' ? undefined : window.location.origin) : null, [configKey]);
  const pathname = usePathname();
  // getServerSnapshot is this page's path (the proxy just served its policy). If the server path still evaluates the
  // client snapshot, Navigation Timing is empty and would leave Privy unmounted in the SSR HTML ("not configured").
  // Fall back to pathname only on the server; keep null on the client so a missing Timing entry stays fail-closed.
  const timed = useSyncExternalStore(NO_CHANGES, loadedDocumentPath, () => pathname);
  const loaded = timed ?? (typeof window === 'undefined' ? pathname : null);
  const { mount, reload } = signerDocument(pathname, loaded);
  useEffect(() => { if (reload) location.reload(); }, [reload]);
  const inner = reload ? null : !config || !settings || !mount ? <Context.Provider value={null}>{children}</Context.Provider>
    : config.e2e ? <EmulatedPrivy>{children}</EmulatedPrivy>
      : <PrivyProvider appId={config.appId} config={settings}><PrivyBridge page={pathname}>{children}</PrivyBridge></PrivyProvider>;
  return <AccountsContext.Provider value={accounts}>{inner}</AccountsContext.Provider>;
}
/** Re-renders when Privy finishes loading (for effects that must wait for `ready`). */
export function useWhenPrivyReady(run: (privy: FloFiPrivy) => void | (() => void)) {
  const privy = useFloFiPrivy();
  const ready = privy?.ready ?? false;
  useEffect(() => { if (privy && ready) return run(privy) ?? undefined; }, [ready]);
}
