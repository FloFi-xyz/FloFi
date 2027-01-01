// SPDX-License-Identifier: AGPL-3.0-only
'use client';
import { disconnectToLogin } from '../accounts/disconnect';
import { usesFloFiWallet } from '../wallet/flofi-wallet-channel';
import { useAccountsOffered, useFloFiPrivy } from '../accounts/privy-context';
import { useAccountWalletLifecycle } from '../state/account-wallet-provisioner';
import { neutralWalletEcosystem, walletSlotState } from '../state/account-wallet-lifecycle';
import { operationWalletEcosystem } from '../domain/wallet-inventory';
import { useProductBootstrap } from '../state/product-bootstrap';
import { WalletAddress } from './wallet-address';
import { useLocale } from '../i18n/locale';

import { product } from '../config/product';
import { useModeB } from '../state/mode-b-store';
import { useModeA } from '../state/mode-a-store';
import { StatusBadge } from './status-badge';
import { useBuild009Wallet, chainName } from '../state/build009-wallet-store';
import { withoutChainId } from '../domain/approved-ux';
/** Board 16: the visible network name never carries its chain id ("Base", not "Base (8453)"); the hover title keeps the full technical label. */
const networkName = (id: string | null) => withoutChainId(chainName(id));
import { isLendingComposition } from '@defi-workflow-engine/workflow-contracts';
import { useLending } from '../state/lending-store';
import { useBridgeSwap } from '../state/bridge-swap-store';
import { useWorkflow } from '../state/workflow-store';
import { workflowShellContext, type WorkflowStage } from '../domain/product-shell';
import { isPristineDraft } from '../domain/initial-workflow';
import { EVM_WALLET_NETWORKS } from '../wallet/evm-networks';
import { activeNetworkScope, networkAllowed } from '../domain/network-scope';
import { useRouter } from '../state/router-store';
import { ROUTER_NETWORK_OPTIONS } from '../domain/router-authoring';
import { useJupiter } from '../state/jupiter-store';
import { FloFiLogo } from './flofi-logo';
import { HeaderSettings } from './header-settings';
import { signInHref } from './flofi-wallet-continue';
import { useExecutionEnvironment } from '../state/capability-store';
import { NavigationDrawer } from './navigation-drawer';
import { useWalletConnection, walletNetworkTarget } from '../state/wallet-connection';
import { WalletMark } from './wallet-selector';
import { BUILD_ENTRY, type BuildEntrySection } from '../domain/build-entry';
import { PRODUCT_AREAS, productArea } from '../domain/product-areas';
import { beginWalletSelection, currentSelectedWallet, walletSwitchStep, isNativeWalletSelection, nativeWalletSelection, privySolanaWalletHint, rememberNativeWalletSelection, rememberPrivySolanaWallet,
  subscribeSelectedWallet } from '../wallet/wallet-hint';
import { connectSolanaWallet, solanaWallets, subscribeSolanaDiscovery, subscribeSolanaSession, subscribeSolanaWalletAccounts, type SolanaSession } from '../wallet/solana-wallet';
import { safeWalletIcon, safeWalletName, walletPreference } from '../wallet/wallet-registry';
import { WALLET_RESTORE_TIMEOUT_MS } from '../state/wallet-restore';
import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import Link from 'next/link';

export type Tab = WorkflowStage;
/**
 * BUILD0-UX-001: Build 0 (the intent entry) precedes the existing Build (Build 1), Simulate and Execute stages.
 * BUILD-FLOFI-CHAT-EDITOR-UX-001: the navigation is Dashboard | Chat | Editor. Chat is the intent entry (`BUILD_ENTRY`); the Editor is the
 * existing Build workspace (Canvas and side chat), and Simulate and Execute remain its sections, reached through the shared lifecycle, never
 * through top-level tabs. The section values are unchanged, so every existing transition keeps its target.
 */
export type ProductSection = Tab | 'Dashboard' | BuildEntrySection;

const providerNameKey = (name: string) => name.toLowerCase().replace(/[^a-z0-9]/g, '');
const sdkProviderKey = (name: string) => `privy:${providerNameKey(name)}`;
function usePrivySolanaDisplay(address: string | undefined, loginKey: string | null, enabled: boolean) {
  const restore = useMemo(() => ({ address, loginKey, enabled }), [address, loginKey, enabled]);
  const [restored, setRestored] = useState<{ restore: typeof restore; session: SolanaSession } | null>(null);
  // BUILD-FLOFI-PRODUCT-EVOLUTION-001 (P10): the remembered wallet answered this restore without a session (refused silently, another account).
  const [answered, setAnswered] = useState<typeof restore | null>(null);
  useEffect(() => {
    const { address, loginKey, enabled } = restore;
    if (!address || !loginKey || !enabled) return;
    const hint = privySolanaWalletHint(address);
    if (!hint) return;
    const key = providerNameKey(hint);
    const selectionKey = sdkProviderKey(hint);
    let activeAddress = nativeWalletSelection(loginKey, selectionKey) ?? address;
    let live = true, inFlight = false, retry = false, connected = false;
    let stopSession: (() => void) | undefined;
    let stopAccounts: (() => void) | undefined;
    let watchedName: string | null = null;
    const attempt = (allowFollowUp = true) => {
      if (connected) return;
      if (inFlight) { retry = true; return; }
      const wallets = solanaWallets().filter(wallet => providerNameKey(wallet.name) === key);
      if (wallets.length !== 1) return;
      const wallet = wallets[0]!;
      if (watchedName !== wallet.name) {
        stopAccounts?.();
        watchedName = wallet.name;
        stopAccounts = subscribeSolanaWalletAccounts(wallet.name, attempt);
      }
      inFlight = true; retry = false;
      // Bind the live provider to the verified or previously selected account before following account changes.
      void connectSolanaWallet(wallet.name, 'solana:mainnet', 'JUPITER', { silent: true, account: activeAddress }).then(session => {
        if (!live || session.wallet !== wallet || !solanaWallets().includes(wallet)) return;
        const update = (next: SolanaSession | null) => {
          if (!live) return;
          connected = next !== null;
          if (next && next.account.address !== activeAddress) {
            activeAddress = next.account.address;
            rememberNativeWalletSelection(loginKey, selectionKey, activeAddress);
          }
          setRestored(next ? { restore, session: next } : null);
          if (!connected) { stopSession?.(); stopSession = undefined; }
        };
        update(session);
        stopSession = subscribeSolanaSession(session, update);
      }).catch(() => undefined).finally(() => {
        inFlight = false;
        if (live && !connected) setAnswered(restore);
        // A provider can emit its own account event from connect(). Coalesce at most one follow-up.
        if (allowFollowUp && retry && live && !connected) attempt(false);
      });
    };
    const unsubscribe = subscribeSolanaDiscovery(attempt);
    attempt();
    return () => { live = false; stopSession?.(); stopAccounts?.(); unsubscribe(); };
  }, [restore]);
  const session = enabled && restored?.restore === restore ? restored.session : null;
  // Still restoring: a remembered Privy Solana wallet that has not registered or answered yet. Read only to end the header's restore window early.
  const pending = Boolean(enabled && !session && address && loginKey && answered !== restore && privySolanaWalletHint(address));
  return { session, pending };
}

/** `compact` (BUILD-SOLANA-TRANSFER-UX-001, the `/approve` signing surface): brand, wallet and settings only — no stage navigation and no
 * Mainnet/Testnet switch, because the proposal fixes its own network. `entry` (BUILD0-UX-001) offers Chat (the intent entry) before the Editor
 * in the public chat-first workspace only. */
/**
 * BUILD-FLOFI-UX-EDITOR-FINOPS-001 (Caio's approved UX): beside the logo, the global navigation names the product areas — Operate | Dashboard |
 * My Workflows — with a discreet blue indication of the current one; the drawer keeps every other destination. The Editor's Create → Simulate →
 * Execute indicator moved into the Editor's own header (`editor-chrome.tsx`), so it never appears here. `center` remains for a caller that
 * still passes content (none does). The right side keeps the wallet identity and Settings. The passive "Workflow network" label is gone (the
 * Canvas header chip shows it); its row keeps the real jobs: the attention strip and switch button when the wallet is on another network, and
 * provider errors.
 */
/**
 * APPV2 (owner authorization of 2026-12-05, presentation only): what this header already resolved about the wallet, for the V2 wallet card. The
 * identity, its restoration, the session actions and the network attention are computed by this component exactly as before; a V2 presentation
 * only draws them. `network`, `current`, `target` and the messages are catalog keys (the caller translates them, as this header does).
 */
export type TopBarWalletView = {
  readonly state: 'connected' | 'restoring' | 'initializing' | 'failed' | 'disconnected';
  readonly active: { readonly ecosystem: 'evm' | 'solana'; readonly address: string; readonly network: string | null; readonly providerName: string | null; readonly providerIcon: string | null } | null;
  /** The ecosystem the empty slot names ("Solana wallet not connected"), and why the account's own wallets could not be set up, or need a new sign-in. */
  readonly displayedKind: 'evm' | 'solana'; readonly failureCode: string | null;
  retry(): void; connect(): void; readonly connectBusy: boolean; disconnect(): void; readonly disconnectDisabled: boolean;
  readonly networkAttention: { readonly current: string; readonly target: string; switchNetwork(): void; readonly busy: boolean } | null;
  readonly providerError: string | null; readonly error: readonly [string, ...(string | number)[]] | null;
  /**
   * KAN-40: the wallets connected in this page (one per ecosystem; listed when there are two) and the owner's explicit choice between them, the
   * same choice the wallet selector records (`beginWalletSelection`). Choosing one connects, signs and authorizes nothing.
   */
  readonly wallets?: readonly { readonly ecosystem: 'evm' | 'solana'; readonly address: string; readonly selected: boolean }[];
  selectWallet?(ecosystem: 'evm' | 'solana'): void;
  /**
   * Switch wallet: the other ecosystem's connected wallet, the same explicit choice as `selectWallet`; where that ecosystem has no wallet
   * connected in this page, the existing connection flow for it (`walletSwitchStep`). Cancelling or refusing it keeps the wallet shown.
   */
  switchWallet?(): void;
  /**
   * KAN-40: the supported EVM networks the shown EVM wallet can be asked to switch to (the existing explicit switch, `useWalletConnection`), with the
   * wallet's own current network checked. The wallet decides: a refusal leaves its network as it was and is reported in `error`. Never automatic.
   */
  readonly networks?: { readonly options: readonly { readonly chain: string; readonly label: string; readonly current: boolean }[]; switchNetwork(chain: string): void;
    readonly busy: boolean } | null;
};
export function TopBar({ tab, setTab, pathname, engineering = false, compact = false, entry = false, center, newWorkflow, wallet: walletView, attentionChain }: { /** KAN-122: the network of the step that now needs its owner (`product-shell.ts`): `null` asks for none, absent keeps the workflow's first. */ attentionChain?: string | null | undefined;  tab: ProductSection; setTab: (value: ProductSection) => void; pathname?: string | null; engineering?: boolean; compact?: boolean; entry?: boolean;
  /** APPV2: an optional presentation of the wallet this header resolved (see `TopBarWalletView`). Absent, the header renders exactly as before. */
  wallet?: ((view: TopBarWalletView) => ReactNode) | undefined;
  /**
   * BUILD-P0-MAINNET-EXECUTION-RELIABILITY (Incident F): the drawer's "New workflow" starts a genuinely new workflow (new identity, clean Canvas and
   * conversation) and opens Chat on it. Before, it only switched to the Chat section, which kept talking to the previous Canvas and its run.
   */
  newWorkflow?: () => void;
  /** The Editor stepper, only while the Editor (Create, Simulate, Execute) is open. */ center?: ReactNode }) {
  const { t: tr } = useLocale();
  const { walletKind } = useExecutionEnvironment();
  const { info, wallet } = useModeA();
  const modeB = useModeB();
  const build009 = useBuild009Wallet();
  const bridgeSwap = useBridgeSwap();
  const { state } = useWorkflow();
  const workflow = state.workflow;
  const context = workflowShellContext(workflow);
  const router = useRouter();
  const jupiter = useJupiter();
  const lending = useLending();
  // BUILD-FLOFI-PRODUCT-UX-001: only a genuinely empty / untouched draft may inherit a recovered run's network; a canvas with real actions
  // always takes `requiredChain` from those actions. An empty canvas never invents a workflow network.
  const pristine = isPristineDraft(workflow);
  const lendingActive = isLendingComposition(workflow) || Boolean(pristine && lending.recovered && lending.record && !lending.retired);
  const build009Active = workflow.nodes[0]?.nodeId === 'build009-bridge' || Boolean(pristine && bridgeSwap.recovered && bridgeSwap.run);
  const destination = bridgeSwap.run && ['PARTIAL_COMPLETION','SWAP_QUOTED','SWAP_AUTHORIZED','SWAP_UNKNOWN','SWAP_SUBMITTED','SWAP_RECONCILED'].includes(bridgeSwap.run.state);
  const routerRecovery = router.recovered && router.record && pristine;
  const requiredChain = destination && build009Active ? 'eip155:42161' : context.requiredChain
    ?? (routerRecovery ? ROUTER_NETWORK_OPTIONS[router.network].pair.source.chainId : lendingActive ? 'eip155:84532'
      : pristine && jupiter.recovered && jupiter.record ? jupiter.record.review.chain : null);
  // This is only a shortcut to existing user-driven wallet switching, never a capability or execution decision.
  // BUILD-FLOFI-MAINNET-PRODUCT-001: never a test network (a legacy test-network workflow is rebuilt on its mainnet, not switched to).
  const askedChain = attentionChain === undefined ? requiredChain : attentionChain;
  const switchTarget = networkAllowed(askedChain, activeNetworkScope()) ? EVM_WALLET_NETWORKS.find(network => network.chain === askedChain && network.switchable) : undefined;
  const solanaActive = walletKind === 'solana';
  const connection = useWalletConnection();
  // BUILD-FLOFI-PRIVY-UX-001: where FloFi accounts exist, Disconnect always ends the FloFi session and Privy too and lands on the sign-in
  // page; a deployment without accounts has no sign-in to return to, so there it only closes the wallet connection, as before.
  const privy = useFloFiPrivy(), accounts = useAccountsOffered();
  const lifecycle = useAccountWalletLifecycle(), bootstrap = useProductBootstrap();
  const selected = useSyncExternalStore(subscribeSelectedWallet, currentSelectedWallet, () => bootstrap.selectedWallet ?? null);
  // The account's sign-in wallet chooses the header until the person connects another wallet explicitly. The compact signer still
  // names the wallet of its workflow. An unrelated session restoring faster cannot replace a chosen wallet in the global header.
  const login = !compact && !selected ? bootstrap.loginWallet : undefined;
  // A network taken from a recovered run (no workflow network) keeps naming its own ecosystem: the account's first wallet (KAN-39) never
  // replaces the wallet that run needs.
  const recoveredKind = context.requiredChain ? null : operationWalletEcosystem(requiredChain);
  const connectedKind = requiredChain ? recoveredKind ?? walletKind : jupiter.restoring && !jupiter.session ? 'solana'
    : build009.account && jupiter.session ? walletKind : jupiter.session ? 'solana' : walletKind;
  const displayedKind = compact ? walletKind : selected ?? login?.ecosystem ?? connectedKind;
  // KAN-39: with no workflow network and the account's wallets still being read or provisioned, no session is shown yet ("Setting up your
  // wallet…"): the embedded EVM wallet connecting first on Base must not stand in for the account's own (e.g. Solana) wallet.
  // Review (wallet-execution): only for a browser the server knows is signed in; a visitor's direct wallet session is shown at once, as before.
  const ecosystemPending = !compact && !requiredChain && bootstrap.accountPresence?.signedIn === true && neutralWalletEcosystem({ selected, login: login?.ecosystem ?? null,
    lifecycle, evm: Boolean(build009.account), solana: Boolean(jupiter.session) }) === null;
  const evm = build009.account ? { ecosystem: 'evm' as const, address: build009.account, chainId: build009.chainId, provider: build009.provider } : null;
  const solana = jupiter.session ? { ecosystem: 'solana' as const, address: jupiter.session.account.address, chainId: jupiter.session.chain,
    provider: { name: jupiter.session.wallet.name, icon: jupiter.session.wallet.icon ?? null } } : null;
  const candidate = displayedKind === 'solana' ? solana : evm;
  const waitingForSigner = Boolean(candidate && usesFloFiWallet(candidate.address) && !privy?.canSign(candidate.ecosystem, candidate.address));
  const session = ecosystemPending || waitingForSigner ? null : candidate;
  // BUILD-FLOFI-WALLET-PARITY-MASTER-001 (P10): Privy's session ended before FloFi's. The wallet is still this account's, and connecting it again changes
  // nothing: only signing in again (the same account, `reauth`) lets it sign. It is not the account wallet lifecycle, so the compact header says it too.
  const signInAgain = waitingForSigner && Boolean(privy?.ready && !privy.authenticated);
  const loginKey = login?.address ? `${login.ecosystem}:${login.address}` : null;
  const loginRestoreKey = login ? `${login.ecosystem}:${login.address ?? ''}` : null;
  const [timedOut, setTimedOut] = useState<string | null>(null);
  // Privy's hydration only defers the native match for the restore window: a Privy SDK that never becomes ready (blocked frame, outage)
  // must not hide a live direct MetaMask/Phantom session of the sign-in wallet. A Privy wallet seen later still takes over the display.
  const privyHydrating = Boolean(login && privy && timedOut !== loginRestoreKey && (!privy.ready ||
    privy.authenticated && privy.externalWallets?.ready[login.ecosystem] === false));
  const sdkCandidates = login && privy?.ready && privy.authenticated && privy.externalWallets?.ready[login.ecosystem]
    ? privy.externalWallets.connected.filter(item => item.ecosystem === login.ecosystem) : [];
  const boundSdk = useRef<{ key: string; provider: object } | null>(null);
  const sdkSwitches = loginKey ? sdkCandidates.filter(item => item.address !== login?.address &&
    (item.connectionRef && boundSdk.current?.key === loginKey && item.connectionRef === boundSdk.current.provider ||
      isNativeWalletSelection(loginKey, sdkProviderKey(item.name), item.address))) : [];
  const sdkMatches = sdkCandidates.filter(item => item.address === login?.address);
  const sdkWallet = sdkSwitches.length === 1 && !sdkMatches.some(item => item.connectionRef === sdkSwitches[0]?.connectionRef)
    ? sdkSwitches[0] : sdkMatches.length === 1 ? sdkMatches[0] : null;
  useEffect(() => {
    if (!loginKey || !sdkWallet || !privy?.authenticated) return;
    if (sdkWallet.connectionRef) boundSdk.current = { key: loginKey, provider: sdkWallet.connectionRef };
    if (sdkWallet.address !== login?.address)
      rememberNativeWalletSelection(loginKey, sdkProviderKey(sdkWallet.name), sdkWallet.address);
  }, [loginKey, login?.address, privy?.authenticated, sdkWallet]);
  const connectionRef = displayedKind === 'solana' ? jupiter.session?.wallet : build009.providerRef;
  const providerKey = displayedKind === 'solana' ? jupiter.session?.wallet.name : build009.provider?.key;
  const sessionAddress = session?.address;
  const boundConnection = useRef<{ key: string; provider: object } | null>(null);
  const nativeMatchesSdk = !sdkWallet || Boolean(connectionRef && sdkWallet.connectionRef === connectionRef);
  const initialMatch = Boolean(!privyHydrating && loginKey && session?.address === login?.address && nativeMatchesSdk);
  const restoredSwitch = Boolean(loginKey && connectionRef && providerKey && sessionAddress &&
    isNativeWalletSelection(loginKey, providerKey, sessionAddress));
  const nativeSwitch = Boolean(nativeMatchesSdk && loginKey && connectionRef && (restoredSwitch || boundConnection.current?.key === loginKey &&
    boundConnection.current.provider === connectionRef && sessionAddress !== login?.address));
  useEffect(() => {
    if (!nativeMatchesSdk && boundConnection.current?.key === loginKey) boundConnection.current = null;
    if (nativeMatchesSdk && loginKey && connectionRef && (initialMatch || restoredSwitch)) boundConnection.current = { key: loginKey, provider: connectionRef };
    if (nativeSwitch && loginKey && providerKey && sessionAddress) rememberNativeWalletSelection(loginKey, providerKey, sessionAddress);
  }, [loginKey, connectionRef, initialMatch, restoredSwitch, nativeMatchesSdk, nativeSwitch, providerKey, sessionAddress]);
  const activeSession = session && (!login || nativeSwitch || !privyHydrating && (!login.address || session.address === login.address)) ? session : null;
  const solanaLoginAddress = login?.ecosystem === 'solana' ? login.address : undefined;
  const sdkSolanaName = sdkWallet?.ecosystem === 'solana' ? sdkWallet.name : null;
  useEffect(() => {
    if (solanaLoginAddress && sdkSolanaName) rememberPrivySolanaWallet(solanaLoginAddress, sdkSolanaName);
  }, [solanaLoginAddress, sdkSolanaName]);
  const { session: passiveSolana, pending: passivePending } = usePrivySolanaDisplay(solanaLoginAddress, loginKey, Boolean(privy?.ready && privy.authenticated && !activeSession && !sdkWallet));
  const active = nativeSwitch ? activeSession : sdkWallet ? { ...sdkWallet, provider: { name: sdkWallet.name, icon: sdkWallet.icon } }
    : activeSession ?? (passiveSolana ? { ecosystem: 'solana' as const, address: passiveSolana.account.address, chainId: passiveSolana.chain,
      provider: { name: safeWalletName(passiveSolana.wallet.name, 'Solana wallet'), icon: safeWalletIcon(passiveSolana.wallet.icon) } } : null);
  const closeWallet = displayedKind === 'solana' ? () => { void jupiter.disconnect(); } : build009.reset;
  // Logout also closes a native session of the sign-in wallet that Privy reports under the same wallet name: Privy's EVM provider may be its
  // own wrapper (never the injected object), and an identity-only rule would leave the native connection and its hint behind.
  const sameNamedSdk = Boolean(loginKey && sdkWallet && session?.address === login?.address && session?.provider?.name === sdkWallet.name);
  const closesOperationalSession = activeSession && (!sdkWallet || nativeSwitch || initialMatch || sameNamedSdk);
  const disconnect = accounts ? () => { void disconnectToLogin(privy, closesOperationalSession ? closeWallet : undefined); } : closeWallet;
  // BUILD-FLOFI-MAINNET-PRODUCT-001: there is no Mainnet/Testnet selector. FloFi runs on mainnets; a wallet on another network is offered the
  // workflow's own network below ("Switch to …"), and nothing moves a wallet to a test network.
  const walletBusy = displayedKind === 'solana' ? jupiter.busy : build009.busy;
  const disconnectDisabled = walletBusy || !accounts && !active;
  const walletError = solanaActive ? connection.error : build009.error ?? connection.error;
  // P0 hotfix (locale contract): the notice as a catalog message and its values, in the current language (never English spliced into Portuguese).
  const walletNotice = solanaActive ? connection.notice : build009.notice ?? connection.notice;
  // BUILD-FLOFI-PRODUCT-EVOLUTION-001 (P10): an external Solana sign-in wallet's restore window ends as soon as nothing is left that could still
  // restore it: Privy answered (ready, its Solana wallets read), no native silent reconnect is pending or remembered without the hint that
  // tracks it, the remembered Privy wallet answered, and FloFi is not reading or connecting the account's wallets. Before, the person always
  // waited the full WALLET_RESTORE_TIMEOUT_MS for "Connect Wallet" after signing in. Presentation only: nothing connects or is granted here.
  // Privy is ready only in the browser after hydration, so the server's first frame is unchanged.
  const nativeRemembered = () => { const preference = walletPreference(); return preference.solana !== null && !preference.solanaDisconnected; };
  const loginRestoreSettled = Boolean(login?.ecosystem === 'solana' && login.address && !usesFloFiWallet(login.address) &&
    privy?.ready && (!privy.authenticated || privy.externalWallets?.ready.solana === true) &&
    !jupiter.restoring && !jupiter.busy && !passivePending && lifecycle.status !== 'initializing' && lifecycle.status !== 'authenticating' &&
    (bootstrap.walletHint.includes('solana') || !nativeRemembered()));
  const restoreKey = !active && waitingForSigner && candidate && lifecycle.status !== 'failed' && (privy?.authenticated || privy && !privy.ready)
    ? candidate.ecosystem + ':' + candidate.address : !active && !loginRestoreSettled ? loginRestoreKey : null;
  useEffect(() => {
    if (!restoreKey) return;
    const timer = window.setTimeout(() => setTimedOut(restoreKey), WALLET_RESTORE_TIMEOUT_MS);
    return () => window.clearTimeout(timer);
  }, [restoreKey]);
  const restoring = Boolean(restoreKey && timedOut !== restoreKey)
    || (displayedKind === 'solana' ? jupiter.restoring : build009.restoring);
  // BUILD-FLOFI-BETA-UX-INTELLIGENCE-001 (WS01): while FloFi reads, recovers or creates the account's own wallets the slot says so, never
  // "Wallet not connected"; a failure offers Try again (no Credentials visit needed).
  // A ready lifecycle whose auto-connect is still connecting is still "setting up" (no brief false "Wallet not connected").
  // The compact approval header never shows or retries the account wallet lifecycle (channels review).
  const slot = signInAgain ? 'failed' : !accounts || compact || restoreKey && timedOut === restoreKey ? 'disconnected' : lifecycle.status === 'ready' && lifecycle.provisioned.length && (build009.busy || jupiter.busy) ? 'initializing'
    : walletSlotState(lifecycle, bootstrap.accountPresence?.signedIn ?? null, Boolean(privy && !privy.ready));
  const failureCode = signInAgain ? 'FLOFI_WALLET_SIGN_IN_REQUIRED' : lifecycle.code ?? null;
  const retry = signInAgain ? () => window.location.assign(signInHref(window.location.pathname, true)) : lifecycle.retry;
  const fork = info?.available ? info : null;
  const title = active ? `${active.provider?.name ?? 'EVM'} · ${active.address} · ${active.ecosystem === 'evm' ? chainName(active.chainId)
    : active.chainId === 'solana:devnet' ? 'Solana Devnet' : 'Solana'}` : undefined;
  // The wallet is on another network than the workflow's: the one attention strip with the existing user-driven switch (never automatic).
  const networkAttention = Boolean(!solanaActive && build009.account && switchTarget && build009.chainId !== switchTarget.hex);
  const walletProviderError = Boolean(!solanaActive && !build009.account && build009.providerError);
  const area = productArea(pathname, tab);
  // APPV2: the same values the header below draws, handed to the V2 wallet card instead (presentation only; nothing above changes with it).
  // KAN-40: the sidebar wallet menu's own controls, from the page's operational sessions (never a display-only Privy wallet).
  const connectedWallets = [evm, solana].filter((item): item is NonNullable<typeof item> => Boolean(item))
    .map(item => ({ ecosystem: item.ecosystem, address: item.address, selected: active?.ecosystem === item.ecosystem &&
      (item.ecosystem === 'evm' ? active.address.toLowerCase() === item.address.toLowerCase() : active.address === item.address) }));
  const evmShown = Boolean(active?.ecosystem === 'evm' && build009.account && active.address.toLowerCase() === build009.account.toLowerCase());
  const networks = evmShown ? { busy: build009.busy, switchNetwork: (chain: string) => void connection.switchNetwork(chain),
    options: EVM_WALLET_NETWORKS.filter(network => network.environment === 'mainnet' && walletNetworkTarget(network.chain))
      .map(network => ({ chain: network.chain, label: networkName(network.hex), current: network.hex.toLowerCase() === build009.chainId?.toLowerCase() })) } : null;
  if (walletView) return walletView({
    state: active ? 'connected' : restoring ? 'restoring' : slot,
    active: active ? { ecosystem: active.ecosystem, address: active.address, network: active.ecosystem === 'evm' ? active.chainId ? networkName(active.chainId) : null : 'Solana',
      providerName: active.provider?.name ?? null, providerIcon: active.provider?.icon ?? null } : null,
    displayedKind: displayedKind === 'solana' ? 'solana' : 'evm', failureCode, retry,
    connect: () => void connection.connect(), connectBusy: build009.busy || jupiter.busy, disconnect, disconnectDisabled,
    networkAttention: networkAttention ? { current: networkName(build009.chainId), target: networkName(switchTarget!.hex), switchNetwork: () => void connection.switchNetwork(switchTarget!.chain), busy: build009.busy } : null,
    providerError: walletProviderError ? build009.providerError! : null,
    // The shown EVM wallet's own notice (a refused or failed network switch from the menu) is reported even while a Solana workflow is open.
    error: walletError ? walletNotice ?? [walletError] : evmShown && build009.error ? build009.notice ?? [build009.error] : null,
    wallets: connectedWallets.length > 1 ? connectedWallets : [], selectWallet: ecosystem => { if (connectedWallets.some(item => item.ecosystem === ecosystem)) beginWalletSelection(ecosystem)(); },
    switchWallet: () => {
      const step = walletSwitchStep(active?.ecosystem ?? null, connectedWallets.map(item => item.ecosystem));
      if (step.kind === 'select') beginWalletSelection(step.ecosystem)();
      else void connection.connect(step.ecosystems ? { ecosystems: step.ecosystems } : {});
    },
    networks });
  return <header className={`top-bar${compact ? ' top-bar-compact' : ''}`}>
    <div className="brand">{!compact && <NavigationDrawer pathname={pathname ?? null} section={tab === BUILD_ENTRY ? 'Chat' : tab} onBuild={() => setTab('Build')} onChat={entry ? newWorkflow ?? (() => setTab(BUILD_ENTRY)) : undefined}
      onDisconnect={disconnect} disconnectDisabled={disconnectDisabled}/>}
      {/* BUILD-FLOFI-UX-EDITOR-FINOPS-001 (Caio, A2/B2/C2): the symbol and name open Operate (/app), a client navigation inside this persistent
          workspace: the open workflow, its Canvas, the chat and the session stay. The compact /approve signing header keeps the logo inert. */}
      {compact ? <FloFiLogo/> : <Link href="/app" className="flofi-logo-link" aria-label={tr('FloFi — go to Operate')}><FloFiLogo/></Link>}
      {/* The global navigation names product areas (Operate | Dashboard | My Workflows); the Create → Simulate → Execute indicator lives only in the
          Editor's own header. The selected area has a discreet blue indication. */}
      {!compact && <nav className="product-areas" aria-label={tr('Product areas')}>
        {PRODUCT_AREAS.map(item => <Link key={item.id} href={item.href} className="product-area" aria-current={area === item.id ? 'page' : undefined}>{tr(item.label)}</Link>)}
      </nav>}</div>
    {!compact && center ? <div className="top-bar-center">{center}</div> : null}
    <div className="top-meta">
      <div className="header-wallet" role="group" aria-label={tr("Wallet connection")}>
      {active?.provider && <span className="header-wallet-provider" title={active.provider.name}><WalletMark icon={active.provider.icon}/><span className="sr-only">{active.provider.name}</span></span>}
      {active?.ecosystem === 'solana' ? <span className="wallet-connection" title={title}><WalletAddress address={active.address} ecosystem="solana"/></span>
        : active?.ecosystem === 'evm' ? <span className="build009-wallet-info wallet-connection" title={title}><span className="wallet-status-dot" aria-hidden="true"/><WalletAddress address={active.address} ecosystem="evm" showEcosystem={false}/>
          {active.chainId && <span className="wallet-network">{' · '}{tr(networkName(active.chainId))}</span>}</span>
          : restoring ? <span className="wallet-connection" role="status">{tr("Restoring wallet…")}</span>
          : slot === 'initializing' ? <span className="wallet-connection" role="status" data-wallet-lifecycle="initializing">{tr("Setting up your wallet…")}</span>
          : slot === 'failed' ? <><span className="wallet-connection" role="status" data-wallet-lifecycle="failed">{tr(failureCode === 'ACCOUNT_WALLET_LINKED_ELSEWHERE' ? 'That wallet already belongs to another FloFi account. Nothing was merged or moved.'
              : signInAgain ? 'Sign in again to use your FloFi wallet.' : "Your wallet couldn't be set up.")}</span>
            {failureCode !== 'ACCOUNT_WALLET_LINKED_ELSEWHERE' && <button type="button" onClick={retry}>{tr(signInAgain || failureCode === 'PRIVY_ACCOUNT_MISMATCH' ? 'Sign in again' : 'Try again')}</button>}
            {/* Any other wallet (MetaMask, Phantom) can still be connected: it does not depend on FloFi's own wallets. */}
            <button type="button" onClick={() => void connection.connect()} disabled={build009.busy || jupiter.busy}>{tr("Connect Wallet")}</button></>
            : <><span className="wallet-connection">{tr(displayedKind === 'solana' ? 'Solana wallet not connected' : 'Wallet not connected')}</span><button type="button" onClick={() => void connection.connect()} disabled={build009.busy || jupiter.busy}>{tr("Connect Wallet")}</button></>}
      </div>
      {/* BUILD-P0-MAINNET-EXECUTION-RELIABILITY (Incident F): Log out is under the gear on every surface again (the drawer keeps its own entry to
          the same flow). */}
      <HeaderSettings onDisconnect={disconnect} disconnectDisabled={disconnectDisabled}/>
    </div>
    {!compact && <div className="shell-network-row" data-empty={networkAttention || walletProviderError || engineering ? undefined : 'true'}>
      {networkAttention && <p className="network-attention" role="status"><span>{tr('Your wallet is on {0}. Switch to {1} to continue.', tr(networkName(build009.chainId)), tr(networkName(switchTarget!.hex)))}</span>
        <button type="button" className="secondary" onClick={() => void connection.switchNetwork(switchTarget!.chain)} disabled={build009.busy}>{tr('Switch to {0}', tr(networkName(switchTarget!.hex)))}</button></p>}
      {walletProviderError && <span role="status">{tr(build009.providerError!)}</span>}
      {engineering && (fork || modeB.info?.available) && <details className="shell-technical"><summary>{tr("Technical connection details")}</summary><div>
        {fork && <span className="fork-badge"><StatusBadge label={`Local fork · ${fork.environment}`} tone="warning"/></span>}
        {modeB.info?.available && <StatusBadge label="Wallet permissions · local fork" tone="warning"/>}
        <span>{tr("EVM Default: ")}{tr(modeB.wallet ? `injected · ${modeB.wallet.account.slice(0, 6)}…${modeB.wallet.account.slice(-4)}` : wallet ? `injected · ${wallet.account.slice(0, 6)}…${wallet.account.slice(-4)}` : product.forkWallet)}</span>
        <span>{tr("Chain 31337 · local environment")}</span>
      </div></details>}
    </div>}
    {walletError && <div role="alert" className="wallet-toast">{tr("Wallet: ")}{walletNotice ? tr(...walletNotice) : tr(walletError)}</div>}
  </header>;
}
