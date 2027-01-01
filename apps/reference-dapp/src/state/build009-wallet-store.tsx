// SPDX-License-Identifier: AGPL-3.0-only
'use client';
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import type { AVALANCHE_C_CHAIN } from '@defi-workflow-engine/action-registry';
import { switchWalletNetwork, walletChainLabel } from '../wallet/evm-networks';
import { chooseEvmWallet, chosenEvmProvider, clearChosenEvmWallet, evmWalletEntries, evmWalletIdentity, incompatibleWalletMessage, injected,
  subscribeEvmDiscovery, subscribeEvmSelection, type EvmProvider } from '../wallet/evm-discovery';
import { updateWalletPreference, walletPreference, type WalletChoice } from '../wallet/wallet-registry';
import { useWalletSelector } from '../components/wallet-selector';
import { evmWalletNotice, walletNoticeText, type WalletNotice } from '../wallet/wallet-errors';
import { useProductBootstrap } from './product-bootstrap';
import { beginWalletSelection, forgetWalletSelection, rememberWalletHint } from '../wallet/wallet-hint';
import { forgetAccountWalletReconnect } from '../wallet/sign-in-wallet';
import { WALLET_RESTORE_TIMEOUT_MS } from './wallet-restore';

export const BASE_HEX = '0x2105';
export const ARBITRUM_HEX = '0xa4b1';
export const BASE_SEPOLIA_HEX = '0x14a34';
export const ROBINHOOD_TESTNET_HEX = '0xb626';
export const ETHEREUM_SEPOLIA_HEX = '0xaa36a7';
/** BUILD-RH-002: Robinhood Chain mainnet (4663), a first-class network and switch target. */
export const ROBINHOOD_HEX = '0x1237';
type Chain = '0x1' | typeof BASE_HEX | typeof ARBITRUM_HEX | typeof BASE_SEPOLIA_HEX | typeof ROBINHOOD_TESTNET_HEX | typeof ETHEREUM_SEPOLIA_HEX | typeof ROBINHOOD_HEX | typeof AVALANCHE_C_CHAIN.chainHex;
export type WalletSession = { readonly account: string; readonly chainId: string };
/**
 * BUILD-FLOFI-SINGLE-CARD-ONE-CONFIRMATION-001: a simulation FloFi starts by itself (`interactive: false`) never opens the wallet selector or asks
 * for a sign-in: without a connected session it ends with the store's existing inline error, and the owner's own Simulate click asks as before.
 */
export type SimulateOptions = { readonly interactive?: boolean };
type Wallet = { readonly available: boolean; readonly account: string | null; readonly chainId: string | null;
  /** Public identity of the provider in use (explicit choice, or the passive provider of an already-authorized wallet). */
  readonly provider: Pick<WalletChoice, 'key' | 'name' | 'icon'> | null;
  /** Object identity used by the header to keep following an already-bound wallet across account changes. */
  readonly providerRef: EvmProvider | null;
  readonly providerError: string | null;
  readonly error: string | null;
  /** The same notice as a catalog message and its values (P0 hotfix, locale contract): render it with `tr(...notice)`. */
  readonly notice?: WalletNotice | null;
  /** Monotonic authority epoch: genuine provider/account/chain transitions and disconnects only. */
  readonly revision: number; readonly networkRevision: number; readonly busy: boolean;
  /**
   * BUILD-FLOFI-PRODUCT-UX-001: a remembered EVM session is still being read back silently (`eth_accounts`): the header shows a neutral slot, never a
   * false "not connected". Bounded by the wallet's answer or `WALLET_RESTORE_TIMEOUT_MS`.
   */
  readonly restoring: boolean;
  session(): Promise<WalletSession | null>;
  /** Opens the canonical wallet selector (EVM wallets) and connects only the wallet the owner picks. */
  connect(): Promise<WalletSession | null>;
  /** Connects one selector choice. Only this path sends `eth_requestAccounts`, and only to that provider. */
  connectWith(choiceId: string, explicit?: boolean): Promise<WalletSession | null>;
  switchTo(chain: Chain): Promise<void>; reset(): void };
const Context = createContext<Wallet | null>(null);
const validAccount = (value: unknown): value is string => typeof value === 'string' && /^0x[0-9a-fA-F]{40}$/.test(value);
const normalizedAccount = (value: unknown) => validAccount(value) ? value.toLowerCase() : null;
const normalizedChain = (value: unknown) => typeof value === 'string' && /^0x[0-9a-fA-F]+$/.test(value) ? '0x' + BigInt(value).toString(16) : null;
export { injected } from '../wallet/evm-discovery';
/** Silent reads reuse an already-authorized wallet unless the owner explicitly disconnected it in FloFi. */
const passiveReuseAllowed = () => Boolean(chosenEvmProvider()) || !walletPreference().evmDisconnected;
export function chainName(id: string | null): string { return walletChainLabel(id); }
export function Build009WalletProvider({ children }: { children: ReactNode }) {
  const selector = useWalletSelector();
  const [available, setAvailable] = useState(false);
  const [providerError, setProviderError] = useState<string | null>(null);
  const [identity, setIdentity] = useState<Wallet['provider']>(null);
  const [account, setAccount] = useState<string | null>(null);
  const [chainId, setChainId] = useState<string | null>(null);
  // P0 hotfix (locale contract): a wallet notice is a catalog message and its values, rendered in the interface's current language (`notice`);
  // `error` keeps the English sentence for existing readers.
  const [notice, setNotice] = useState<WalletNotice | null>(null);
  const error = notice ? walletNoticeText(notice) : null;
  const setError = (value: string | WalletNotice | null) => setNotice(value === null ? null : typeof value === 'string' ? [value] : value);
  const [revision, setRevision] = useState(0);
  const [networkRevision, setNetworkRevision] = useState(0);
  const [busy, setBusy] = useState(false);
  const { walletHint } = useProductBootstrap();
  const [restoring, setRestoring] = useState(() => walletHint.includes('evm'));
  useEffect(() => { if (!restoring) return; const timer = window.setTimeout(() => setRestoring(false), WALLET_RESTORE_TIMEOUT_MS); return () => window.clearTimeout(timer); }, [restoring]);
  // A session (restored or connected) is remembered as a hint for the next visit's first frame; only an explicit Disconnect forgets it.
  useEffect(() => { if (account) { rememberWalletHint('evm', true); setRestoring(false); } }, [account]);
  useEffect(() => { if (!error) return; const timer = window.setTimeout(() => setError(null), 6000);
    return () => window.clearTimeout(timer); }, [error]);
  const connected = useRef(false);
  const generation = useRef(0);
  const events = useRef(0);
  /** Chain events only: a network change during Connect makes its response stale (wallet A accepts only an account announcement). */
  const chainEvents = useRef(0);
  const suppressed = useRef(false);
  // Observe authority synchronously, before React can batch A → B → A into one render.
  // generation/events remain transport race guards; their churn is not Review revocation.
  const authority = useRef<{ provider: EvmProvider | null; account: string | null; chainId: string | null }>({ provider: null, account: null, chainId: null });
  const updateAuthority = useCallback((update: Partial<typeof authority.current>, disconnect = false) => {
    const previous = authority.current, next = { ...previous, ...update };
    if (!disconnect && next.provider === previous.provider && next.account === previous.account && next.chainId !== previous.chainId)
      setNetworkRevision(n => n + 1);
    if (disconnect || next.provider !== previous.provider || next.account !== previous.account || next.chainId !== previous.chainId) setRevision(n => n + 1);
    authority.current = next;
    connected.current = Boolean(next.account); setAccount(next.account); setChainId(next.chainId);
  }, []);
  useEffect(() => {
    let detach: (() => void) | undefined;
    const describe = () => {
      const provider = injected();
      setAvailable(Boolean(provider) || evmWalletEntries().length > 0);
      setIdentity(evmWalletIdentity(provider));
      setProviderError(provider || evmWalletEntries().length ? null : incompatibleWalletMessage());
      return provider;
    };
    const bind = () => {
      detach?.();
      ++generation.current; setBusy(false);
      const provider = describe();
      if (provider !== authority.current.provider) updateAuthority({ provider, account: null, chainId: null });
      if (!provider) return;
      suppressed.current = false;
      // Passive reuse never opens a wallet prompt, and never runs after the owner disconnected in FloFi (HOTFIX-WALLET-SELECTOR).
      // Provider identity and event epoch protect passive reads from overwriting newer wallet state.
      const synchronize = () => {
        if (!passiveReuseAllowed()) { setRestoring(false); return; }
        const op = generation.current, epoch = events.current;
        Promise.all([provider.request({ method: 'eth_accounts' }), provider.request({ method: 'eth_chainId' })]).then(([accounts, chain]) => {
          if (op !== generation.current || epoch !== events.current || injected() !== provider || suppressed.current || !passiveReuseAllowed()) return;
          const next = normalizedAccount(Array.isArray(accounts) ? accounts[0] : null);
          updateAuthority({ account: next, chainId: next ? normalizedChain(chain) : null });
        }).catch(() => undefined).finally(() => setRestoring(false));
      };
      const active = () => injected() === provider && !suppressed.current && passiveReuseAllowed();
      const accountsChanged = (...args: unknown[]) => {
        if (!active()) return;
        ++events.current;
        const accounts = args[0];
        const next = normalizedAccount(Array.isArray(accounts) ? accounts[0] : null);
        // A duplicate account event must not manufacture a transient network change.
        updateAuthority({ account: next, chainId: next && next === authority.current.account ? authority.current.chainId : null });
        if (next) synchronize();
      };
      const chainChanged = (...args: unknown[]) => {
        if (!active()) return;
        ++events.current; ++chainEvents.current;
        updateAuthority({ chainId: normalizedChain(args[0]) });
        if (!connected.current) synchronize();
      };
      const disconnected = () => {
        if (!active()) return;
        ++generation.current; ++events.current;
        updateAuthority({ account: null, chainId: null }, true); setBusy(false);
      };
      const reconnected = () => { if (active()) synchronize(); };
      synchronize();
      provider.on?.('connect', reconnected);
      provider.on?.('accountsChanged', accountsChanged);
      provider.on?.('chainChanged', chainChanged);
      provider.on?.('disconnect', disconnected);
      detach = () => { provider.removeListener?.('accountsChanged', accountsChanged); provider.removeListener?.('chainChanged', chainChanged);
        provider.removeListener?.('disconnect', disconnected); provider.removeListener?.('connect', reconnected); };
    };
    const unsubscribe = subscribeEvmSelection(bind);
    // A new announcement can change availability and names without changing the provider in use.
    const unsubscribeDiscovery = subscribeEvmDiscovery(() => { describe(); });
    bind();
    return () => { unsubscribe(); unsubscribeDiscovery(); detach?.(); ++generation.current; };
  }, [updateAuthority]);
  const session = useCallback(async (): Promise<WalletSession | null> => {
    const provider = injected();
    if (!provider || !passiveReuseAllowed()) return null;
    const op = generation.current, epoch = events.current;
    try {
      const accounts = await provider.request({ method: 'eth_accounts' });
      const chain = await provider.request({ method: 'eth_chainId' });
      if (op !== generation.current || epoch !== events.current || injected() !== provider) return null;
      if (!Array.isArray(accounts) || !validAccount(accounts[0]) || typeof chain !== 'string' || !/^0x[0-9a-fA-F]+$/.test(chain)) return null;
      const session = { account: accounts[0].toLowerCase(), chainId: normalizedChain(chain)! };
      updateAuthority(session);
      return session;
    } catch { return null; }
  }, [updateAuthority]);
  const connectWith = useCallback(async (choiceId: string, explicit = true) => {
    // Recording the choice rebinds listeners to this provider before the single account request below.
    const provider = chooseEvmWallet(choiceId);
    if (!provider) { setError('That wallet is no longer available. Refresh the page and choose it again.'); return null; }
    const selectForHeader = explicit ? beginWalletSelection('evm') : null;
    suppressed.current = false;
    setBusy(true); setError(null); const op = ++generation.current, epoch = events.current, chainEpoch = chainEvents.current;
    try {
      const accounts = await provider.request({ method: 'eth_requestAccounts' });
      const chain = await provider.request({ method: 'eth_chainId' });
      if (!Array.isArray(accounts) || !validAccount(accounts[0]) || typeof chain !== 'string' || !/^0x[0-9a-fA-F]+$/.test(chain))
        throw new Error('Wallet returned an invalid account or chain');
      if (op !== generation.current || injected() !== provider) return null;
      const session = { account: accounts[0].toLowerCase(), chainId: normalizedChain(chain)! };
      // BUILD-FLOFI-MAINNET-PRODUCT-001 (wallet A): MetaMask's provider announces the account it just granted (`accountsChanged`) before this
      // request resolves (first connection, unlock). That event is this connection, not a newer one: the result stands when only account events
      // arrived and they reported this same account. Another account, or any network change, is newer wallet state: this response is dropped.
      if (epoch !== events.current && (chainEvents.current !== chainEpoch || authority.current.account !== session.account)) return null;
      updateAuthority(session);
      setIdentity(evmWalletIdentity(provider));
      selectForHeader?.();
      return session;
    } catch (cause) { if (op === generation.current) setError(evmWalletNotice(cause, evmWalletIdentity(provider)?.name ?? null, 'connect')); }
    finally { if (op === generation.current) setBusy(false); }
    return null;
  }, [updateAuthority]);
  const connect = useCallback(async () => {
    const choice = await selector.choose({ ecosystems: ['evm'] });
    return choice ? connectWith(choice.id) : null;
  }, [selector, connectWith]);
  const switchTo = useCallback(async (chain: Chain) => {
    const provider = injected();
    if (!provider || !connected.current) { setError('Connect your wallet first.'); return; }
    if (chainId === chain) return;
    setBusy(true); setError(null); const op = ++generation.current;
    try {
      await switchWalletNetwork(provider, chain);
      const epoch = events.current;
      const actual = await provider.request({ method: 'eth_chainId' });
      if (op !== generation.current || epoch !== events.current || injected() !== provider) return;
      updateAuthority({ chainId: normalizedChain(actual) });
    } catch (cause) { if (op === generation.current) setError(evmWalletNotice(cause, evmWalletIdentity(provider)?.name ?? null, 'switch')); }
    finally { if (op === generation.current) setBusy(false); }
  }, [chainId, updateAuthority]);
  // Disconnect ends FloFi's use of the wallet: no silent reuse until the owner picks a wallet again.
  const reset = useCallback(() => { ++generation.current; ++events.current; updateAuthority({ account: null, chainId: null }, true);
    updateWalletPreference({ evmDisconnected: true }); forgetAccountWalletReconnect('evm'); clearChosenEvmWallet(); suppressed.current = true;
    forgetWalletSelection('evm');
    rememberWalletHint('evm', false); setRestoring(false);
    setError(null); setBusy(false); }, [updateAuthority]);
  return <Context.Provider value={{ available, providerError, account, chainId, provider: identity, providerRef: authority.current.provider, error, notice, revision, networkRevision, busy, restoring, session, connect, connectWith, switchTo, reset }}>{children}</Context.Provider>;
}
export function useBuild009Wallet(): Wallet { const value = useContext(Context); if (!value) throw new Error('BUILD009_WALLET_MISSING'); return value; }
/** The operational EVM wallet where the product shell provides one; null elsewhere (e.g. `/connections`, outside the shell). */
export function useOptionalBuild009Wallet(): Wallet | null { return useContext(Context); }
