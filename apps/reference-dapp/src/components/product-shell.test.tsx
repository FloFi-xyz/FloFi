// SPDX-License-Identifier: AGPL-3.0-only
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { initialWorkflow, freeze, type Workflow } from '../domain/initial-workflow';
import { setActiveNetworkScope } from '../domain/network-scope';
import { createRouterNode } from '../domain/router-authoring';
import { createSwapNode } from '../domain/swap-authoring';
import { cryptoReviewContext } from '../domain/crypto-action-picker';
import { TopBar, type TopBarWalletView } from './top-bar';
import { HeaderSettings } from './header-settings';
import { NavigationDrawer } from './navigation-drawer';
import { attentionChain, WORKFLOW_STAGES } from '../domain/product-shell';
import { BUILD_ENTRY } from '../domain/build-entry';
import { translate } from '../i18n/locale';
import { portuguese } from '../i18n/pt';
import { ProductBootstrapProvider } from '../state/product-bootstrap';
import { FloFiAccountsContext, FloFiPrivyContext, type FloFiPrivy } from '../accounts/privy-context';
import type { SolanaSession } from '../wallet/solana-wallet';
import { currentSelectedWallet, forgetWalletSelection } from '../wallet/wallet-hint';
import { resetWalletLifecycleForTests, runWalletLifecycle, type SavedWallet } from '../state/account-wallet-lifecycle';
import { markFloFiAccount } from '../wallet/flofi-wallet-channel';
import { safeReturnPath } from '../accounts/account-session';
import { LocaleProvider } from '../i18n/locale';
import { whereAvalanche } from '@defi-workflow-engine/workflow-contracts';

const fixture = vi.hoisted(() => ({ workflow: null as unknown as Workflow, diagnosticsAvailable: false }));
const wallet = vi.hoisted(() => ({ account: null as string | null, chainId: null as string | null,
  provider: null as { name: string; icon: string | null } | null,
  busy: false, restoring: false, providerError: null, error: null as string | null, notice: null as [string, ...string[]] | null, connect: vi.fn(), switchTo: vi.fn(), reset: vi.fn(),
  switchNetwork: vi.fn() }));
const solana = vi.hoisted(() => ({ record: null, recovered: false, owner: null, network: 'Solana', session: null as SolanaSession | null,
  busy: false, restoring: false, disconnect: vi.fn() }));
vi.mock('../state/workflow-store', () => ({ useWorkflow: () => ({ state: { workflow: fixture.workflow } }) }));
vi.mock('./header-settings', async importOriginal => {
  const actual = await importOriginal<typeof import('./header-settings')>();
  return { HeaderSettings: vi.fn(actual.HeaderSettings) };
});
vi.mock('./navigation-drawer', async importOriginal => {
  const actual = await importOriginal<typeof import('./navigation-drawer')>();
  return { NavigationDrawer: vi.fn(actual.NavigationDrawer) };
});
vi.mock('../state/build009-wallet-store', async () => {
  const { walletChainLabel } = await import('../wallet/evm-networks');
  return { useBuild009Wallet: () => wallet, chainName: walletChainLabel,
    BASE_HEX: '0x2105', ARBITRUM_HEX: '0xa4b1', BASE_SEPOLIA_HEX: '0x14a34', ROBINHOOD_TESTNET_HEX: '0xb626' };
});
vi.mock('../state/mode-a-store', () => ({ useModeA: () => ({ info: fixture.diagnosticsAvailable ? { available: true, environment: 'MOCKED' } : null, wallet: null }) }));
vi.mock('../state/mode-b-store', () => ({ useModeB: () => ({ info: fixture.diagnosticsAvailable ? { available: true } : null, wallet: null }) }));
// The shared environment hook also reads these inactive execution providers.
vi.mock('../state/liquidity-store', () => ({ useLiquidity: () => ({}) }));
vi.mock('../state/composition-store', () => ({ useComposition: () => ({}) }));
vi.mock('../state/lending-store', () => ({ useLending: () => ({ record: null, recovered: false, retired: false }) }));
vi.mock('../state/bridge-swap-store', () => ({ useBridgeSwap: () => ({ run: null, recovered: false }) }));
vi.mock('../state/router-store', () => ({ useRouter: () => ({ record: null, recovered: false, network: 'testnet' }) }));
vi.mock('../state/jupiter-store', () => ({ useJupiter: () => solana }));
// Header → Connect Wallet goes through the canonical selector hook; rendering never opens it or touches a wallet.
vi.mock('../state/wallet-connection', async importOriginal => ({ walletNetworkTarget: (await importOriginal<typeof import('../state/wallet-connection')>()).walletNetworkTarget,
  useWalletConnection: () => ({ connect: wallet.connect, switchNetwork: wallet.switchNetwork, error: null, solanaChain: 'solana:devnet' }) }));

beforeEach(() => {
  fixture.workflow = initialWorkflow();
  fixture.diagnosticsAvailable = false;
  wallet.account = null; wallet.chainId = null;
  wallet.provider = null;
  wallet.busy = false; wallet.error = null; wallet.notice = null;
  solana.session = null; solana.restoring = false;
  vi.clearAllMocks();
});
afterEach(() => { setActiveNetworkScope(null); resetWalletLifecycleForTests(); });


describe('product shell rendering', () => {
  // KAN-39: an email/Google account whose own wallet is Solana (created during onboarding) also gets an embedded EVM wallet provisioned by /app.
  // Both auto-connect; the EVM one starts on Base. With no workflow network, the header follows the account's first wallet, not "EVM wins".
  describe('KAN-39 account wallet ecosystem without a workflow network', () => {
    const SOL = 'So11111111111111111111111111111111111111112', EVM = '0x1111111111111111111111111111111111111111';
    const chains = ['solana:mainnet'], features = ['solana:signTransaction'];
    const managed = { copilotMode: null, walletHint: ['evm', 'solana'] as const, accountPresence: { accounts: true, signedIn: true } };
    // A deployment with FloFi accounts (the wallet slot reports the account wallet lifecycle).
    const render = (bootstrap: Parameters<typeof ProductBootstrapProvider>[0]['value'] = managed) => renderToStaticMarkup(createElement(FloFiAccountsContext.Provider,
      { value: true, children: createElement(ProductBootstrapProvider, { value: bootstrap, children: createElement(TopBar, { tab: 'Dashboard', setTab: vi.fn() }) }) }));
    const connectBoth = () => {
      wallet.account = EVM; wallet.chainId = '0x2105';
      solana.session = { wallet: { name: 'FloFi Wallet', chains, accounts: [], features: {} }, account: { address: SOL, chains, features }, chain: 'solana:mainnet' };
    };
    /** Deterministic account read: the server's saved wallets with their real `addedAt`, nothing to provision. */
    const lifecycle = (wallets: SavedWallet[], hold?: Promise<void>) => runWalletLifecycle({
      privy: { userId: 'did:privy:kan39', embedded: wallets.map(item => ({ ecosystem: item.ecosystem, address: item.address, imported: false })),
        getAccessToken: async () => 'token', createWallet: vi.fn() },
      sync: async () => { await hold; return { ok: true, value: { wallets, method: 'email' } }; }, refresh: async () => undefined });
    const solanaFirst: SavedWallet[] = [{ ecosystem: 'solana', address: SOL, addedAt: '2026-12-01T10:00:00.000Z' },
      { ecosystem: 'evm', address: EVM, addedAt: '2026-12-01T10:05:00.000Z' }];

    it('shows the Solana wallet of a Solana-first account, never the auto-provisioned EVM wallet on Base (login and every refresh)', async () => {
      connectBoth();
      await lifecycle(solanaFirst);
      const html = render();
      expect(html).toContain(`data-wallet-address="${SOL}" data-ecosystem="solana"`);
      expect(html).not.toContain(' · Base</span>');
      expect(wallet.switchTo).not.toHaveBeenCalled();
    });
    it('keeps a Solana-only session on Solana once the account is read', async () => {
      solana.session = { wallet: { name: 'FloFi Wallet', chains, accounts: [], features: {} }, account: { address: SOL, chains, features }, chain: 'solana:mainnet' };
      await lifecycle([{ ecosystem: 'solana', address: SOL, addedAt: '2026-12-01T10:00:00.000Z' }]);
      expect(render()).toContain(`data-wallet-address="${SOL}" data-ecosystem="solana"`);
    });
    it('shows no session while the account wallets are still read, so a Base session connecting first never flashes', async () => {
      connectBoth();
      let release!: () => void;
      const running = lifecycle(solanaFirst, new Promise<void>(resolve => { release = resolve; }));
      const pending = render();
      expect(pending).toContain('Setting up your wallet…');
      expect(pending).not.toContain(' · Base</span>');
      expect(pending).not.toContain(`data-wallet-address="${EVM}"`);
      release(); await running;
      expect(render()).toContain(`data-wallet-address="${SOL}" data-ecosystem="solana"`);
    });
    it('shows a visitor\'s direct wallet at once: only a signed-in account waits for its wallets (review: wallet-execution)', async () => {
      connectBoth();
      let release!: () => void;
      const running = lifecycle(solanaFirst, new Promise<void>(resolve => { release = resolve; }));
      const visitor = render({ copilotMode: null, walletHint: ['evm'], accountPresence: { accounts: true, signedIn: false } });
      expect(visitor).toContain(`data-wallet-address="${EVM}" data-ecosystem="evm"`);
      release(); await running;
    });
    it('keeps an EVM-first account on its EVM wallet and network', async () => {
      connectBoth();
      await lifecycle([{ ecosystem: 'evm', address: EVM, addedAt: '2026-12-01T10:00:00.000Z' }, { ecosystem: 'solana', address: SOL, addedAt: '2026-12-01T10:00:01.000Z' }]);
      const html = render();
      expect(html).toContain(`data-wallet-address="${EVM}" data-ecosystem="evm"`);
      expect(html).toContain(' · Base</span>');
    });
    it('respects the explicitly selected wallet of a mixed account over the account first wallet', async () => {
      connectBoth();
      await lifecycle(solanaFirst);
      expect(render({ ...managed, selectedWallet: 'evm' })).toContain(`data-wallet-address="${EVM}" data-ecosystem="evm"`);
      expect(render({ ...managed, selectedWallet: 'solana' })).toContain(`data-wallet-address="${SOL}" data-ecosystem="solana"`);
    });
  });

  it('keeps a verified Privy Solana login neutral while Solana hydrates and then renders that wallet on a mixed-wallet account', () => {
    const address = 'So11111111111111111111111111111111111111112';
    const bootstrap = { copilotMode: null, walletHint: ['evm', 'solana'] as const,
      accountPresence: { accounts: true, signedIn: true }, loginWallet: { ecosystem: 'solana', address } as const };
    const render = () => renderToStaticMarkup(createElement(ProductBootstrapProvider, { value: bootstrap,
      children: createElement(TopBar, { tab: 'Dashboard', setTab: vi.fn() }) }));
    // The sign-in is verified before /app. A previously authorized Base wallet answers before the Solana wallet hydrates.
    solana.restoring = true;
    wallet.account = '0x1111111111111111111111111111111111111111'; wallet.chainId = '0x2105';
    expect.soft(render()).toContain('Restoring wallet…');
    expect.soft(render()).not.toContain(' · Base</span>');
    const chains = ['solana:mainnet'], features = ['solana:signTransaction'];
    solana.session = { wallet: { name: 'Phantom', chains, accounts: [], features: {} }, account: { address, chains, features }, chain: 'solana:mainnet' };
    solana.restoring = false;
    const connected = render();
    expect(connected).toContain('title="Phantom"');
    expect(connected).toContain(`data-wallet-address="${address}" data-ecosystem="solana"`);
    expect(connected).toContain('>Solana</span>');
    expect(connected).not.toContain(' · Base</span>');
    expect(wallet.switchTo).not.toHaveBeenCalled();
    const switched = renderToStaticMarkup(createElement(ProductBootstrapProvider, { value: { ...bootstrap, selectedWallet: 'evm' },
      children: createElement(TopBar, { tab: 'Dashboard', setTab: vi.fn() }) }));
    expect(switched).toContain(`data-wallet-address="${wallet.account}" data-ecosystem="evm"`);
    expect(switched).toContain(' · Base</span>');
  });
  it.each([['0x1', 'Ethereum'], ['0x2105', 'Base'], ['0xa4b1', 'Arbitrum'], ['0x1237', 'Robinhood Chain']])(
    'renders the current EVM connection %s as %s', (chainId, label) => {
      const address = '0x1111111111111111111111111111111111111111';
      const bootstrap = { copilotMode: null, walletHint: [], loginWallet: { ecosystem: 'evm', address } as const };
      const render = () => renderToStaticMarkup(createElement(ProductBootstrapProvider, { value: bootstrap,
        children: createElement(TopBar, { tab: 'Dashboard', setTab: vi.fn() }) }));
      wallet.account = address;
      expect(render()).not.toContain('class="wallet-network"');
      wallet.chainId = chainId;
      expect(render()).toContain(` · ${label}</span>`);
      expect(wallet.switchTo).not.toHaveBeenCalled();
    });
  it('uses the verified Privy connection when a different provider has the same EVM address', () => {
    const address = '0x1111111111111111111111111111111111111111';
    wallet.account = address; wallet.chainId = '0x2105'; wallet.provider = { name: 'MetaMask', icon: null };
    const snapshot: Pick<FloFiPrivy, 'ready' | 'authenticated' | 'externalWallets'> = {
      ready: true, authenticated: true, externalWallets: { ready: { evm: true, solana: false },
        connected: [{ ecosystem: 'evm', address, name: 'Rabby Wallet', icon: null, chainId: '0x1' }] },
    };
    const props = { copilotMode: null, walletHint: [], loginWallet: { ecosystem: 'evm', address } as const };
    const render = (value: typeof snapshot) => renderToStaticMarkup(createElement(FloFiPrivyContext.Provider, { value: value as FloFiPrivy, children:
      createElement(ProductBootstrapProvider, { value: props, children: createElement(TopBar, { tab: 'Dashboard', setTab: vi.fn() }) }) }));
    const pending = render({ ...snapshot, ready: false });
    expect(pending).toContain('Restoring wallet…');
    expect(pending).not.toContain(' · Base</span>');
    expect(render({ ...snapshot, authenticated: false })).toContain(' · Base</span>');
    const markup = render(snapshot);
    expect(markup).toContain('title="Rabby Wallet"');
    expect(markup).toContain(' · Ethereum</span>');
    expect(markup).not.toContain(' · Base</span>');
  });
  it('keeps older Solana logins neutral even if the verified session has no address', () => {
    wallet.account = '0x1111111111111111111111111111111111111111'; wallet.chainId = '0x2105';
    const value = { copilotMode: null, walletHint: ['evm'] as const, loginWallet: { ecosystem: 'solana' } as const };
    const markup = renderToStaticMarkup(createElement(ProductBootstrapProvider, { value, children: createElement(TopBar, { tab: 'Dashboard', setTab: vi.fn() }) }));
    expect(markup).toContain('Restoring wallet…');
    expect(markup).not.toContain(' · Base</span>');
  });
  it.each(['Build', 'Simulate', 'Execute'] as const)('keeps available fork diagnostics out of normal %s and preserves the engineering disclosure', tab => {
    fixture.diagnosticsAvailable = true;
    const normal = renderToStaticMarkup(createElement(TopBar, { tab, setTab: vi.fn() }));
    expect(normal).not.toMatch(/Technical connection details|Local fork|Chain 31337|Wallet permissions · local fork/);
    const engineering = renderToStaticMarkup(createElement(TopBar, { tab, setTab: vi.fn(), engineering: true }));
    expect(engineering).toContain('Technical connection details');
    expect(engineering).toContain('Chain 31337');
    expect(wallet.connect).not.toHaveBeenCalled();
    expect(wallet.switchTo).not.toHaveBeenCalled();
  });

  // BUILD UX POLISH 004 (intentional change): UX-01 — the navigation control (the rail's chevron on a desktop, ☰ on a phone) precedes the logo and
  // the server renders the collapsed desktop rail; UX-02 — the logo is a link to the Dashboard with a named destination.
  // BUILD-FLOFI-UX-EDITOR-FINOPS-001 (Caio, A2/B2/C2, intentional change): the logo opens Operate (/app), and the global navigation beside it names the
  // product areas Operate | Dashboard | My Workflows (the drawer keeps its own Dashboard link).
  it('places the navigation control before the approved FloFi logo, which links to Operate, then the product areas', () => {
    const html = renderToStaticMarkup(createElement(TopBar, { tab: 'Build', setTab: vi.fn() }));
    const logo = html.indexOf('class="flofi-logo"');
    expect(html.indexOf('class="navigation-trigger" aria-label="Expand navigation"')).toBeGreaterThan(-1);
    expect(html.indexOf('class="navigation-trigger" aria-label="Expand navigation"')).toBeLessThan(logo);
    expect(html).toContain('class="navigation-layer" data-open="false" data-expanded="false">');
    expect(html).toMatch(/<a class="flofi-logo-link" aria-label="FloFi — go to Operate" href="\/app"><span class="flofi-logo" role="img" aria-label="FloFi">/);
    expect(html).toContain('<nav class="product-areas" aria-label="Product areas"><a class="product-area" aria-current="page" href="/app">Operate</a>'
      + '<a class="product-area" href="/app/dashboard">Dashboard</a><a class="product-area" href="/app/workflows">My Workflows</a></nav>');
    expect(html.indexOf('class="product-areas"')).toBeGreaterThan(logo);
    expect(html.match(/href="\/app\/dashboard"/g)).toHaveLength(2);
    expect(wallet.connect).not.toHaveBeenCalled();
    expect(wallet.switchTo).not.toHaveBeenCalled();
  });

  it('keeps the logo inert on the compact signing header, which has no navigation', () => {
    const html = renderToStaticMarkup(createElement(TopBar, { tab: 'Build', setTab: vi.fn(), compact: true }));
    expect(html).toContain('class="flofi-logo"');
    expect(html).not.toMatch(/flofi-logo-link|navigation-control|href="\/app\/dashboard"/);
  });

  // BUILD-FLOFI-MAINNET-PRODUCT-001: FloFi is Mainnet-only, so the header has no Mainnet/Testnet selector, whatever network the wallet is on.
  it.each([
    { chain: '0x2105', connected: true }, { chain: '0x14a34', connected: true }, { chain: '0x2105', connected: false },
  ])('has no environment selector for a wallet on $chain (connected=$connected), and never changes the wallet', ({ chain, connected }) => {
    wallet.account = connected ? '0x1111111111111111111111111111111111111111' : null;
    wallet.chainId = chain;
    const html = renderToStaticMarkup(createElement(TopBar, { tab: 'Dashboard', setTab: vi.fn() }));
    expect(html).not.toMatch(/data-environment=|aria-label="Environment"|role="combobox"|Testnet|role="listbox"/);
    expect(wallet.switchTo).not.toHaveBeenCalled();
    expect(wallet.connect).not.toHaveBeenCalled();
  });

  it.each([false, true])('boxes the wallet and renders Settings collapsed when connected=%s', connected => {
    if (connected) { wallet.account = '0x1111111111111111111111111111111111111111'; wallet.chainId = '0x14a34'; }
    const html = renderToStaticMarkup(createElement(TopBar, { tab: 'Build', setTab: vi.fn() }));
    expect(html).toMatch(/class="header-wallet" role="group" aria-label="Wallet connection">[\s\S]*?<\/div><div class="header-settings-control"><button type="button" class="header-settings"/);
    expect(html.replace(/<[^>]*>/g, '')).toContain(connected ? '0x1111…1111' : 'Wallet not connected');
    if (connected) {
      // BUILD-FLOFI-BETA-UX-INTELLIGENCE-001 (WS02): the short address stays the visible text; the full address is its tooltip, is read to screen
      // readers and is what Copy copies.
      expect(html).toContain('<code class="numeric wallet-address" title="0x1111111111111111111111111111111111111111"><span aria-hidden="true">0x1111…1111</span><span class="sr-only">0x1111111111111111111111111111111111111111</span></code>');
      expect(html).toContain('aria-label="Copy EVM address"');
      expect(html).not.toContain('EVM Default:');
      // P0 approved UX (board 03b): the wallet identity names its network ("0x90f5…d303 · Base").
      expect(html).toContain('<span class="wallet-network"> · Base Sepolia</span>');
      expect(html).not.toContain('header-wallet-provider');
      // Board 16: on mainnet the visible label is the network's name, never its chain id (the hover title keeps the technical label).
      wallet.chainId = '0x2105';
      const mainnet = renderToStaticMarkup(createElement(TopBar, { tab: 'Build', setTab: vi.fn() }));
      expect(mainnet).toContain('<span class="wallet-network"> · Base</span>');
      expect(mainnet.replace(/title="[^"]*"/g, '')).not.toMatch(/\(8453\)/);
    }
    expect(html).not.toContain('>Disconnect</button>');
    if (!connected) expect(html).toContain('>Connect Wallet</button>');
    expect(vi.mocked(HeaderSettings).mock.calls.at(-1)?.[0]).toMatchObject({ onDisconnect: wallet.reset, disconnectDisabled: !connected });
    expect(vi.mocked(NavigationDrawer).mock.calls.at(-1)?.[0]).toMatchObject({ onDisconnect: wallet.reset, disconnectDisabled: !connected });
    expect(html).toMatch(/class="header-settings" aria-label="Settings" title="Settings" aria-expanded="false"><svg[\s\S]*?<\/svg><\/button>/);
    expect(html).not.toMatch(/role="dialog"|role="menu"|aria-haspopup="listbox"/);
    expect(wallet.connect).not.toHaveBeenCalled();
    expect(wallet.reset).not.toHaveBeenCalled();
    expect(wallet.switchTo).not.toHaveBeenCalled();
  });

  it.each([false, true])('preserves busy disabling for wallet actions when connected=%s', connected => {
    wallet.busy = true;
    if (connected) { wallet.account = '0x1111111111111111111111111111111111111111'; wallet.chainId = '0x14a34'; }
    const html = renderToStaticMarkup(createElement(TopBar, { tab: 'Build', setTab: vi.fn() }));
    if (!connected) expect(html).toMatch(/<button type="button" disabled=""[^>]*>Connect Wallet<\/button>/);
    expect(vi.mocked(HeaderSettings).mock.calls.at(-1)?.[0]).toMatchObject({ onDisconnect: wallet.reset, disconnectDisabled: true });
    expect(vi.mocked(NavigationDrawer).mock.calls.at(-1)?.[0]).toMatchObject({ onDisconnect: wallet.reset, disconnectDisabled: true });
  });

  // P0 approved UX (board 03b): no Dashboard | Chat | Editor tabs in the top bar (the ☰ drawer is the one navigation); its center holds what the
  // shell gives it — the Editor stepper on the Editor's sections — and the drawer marks the Editor current on each of them.
  it.each(WORKFLOW_STAGES)('holds the Editor stepper in the center on its %s section, with no stage tabs and without wallet actions', stage => {
    const setTab = vi.fn();
    const html = renderToStaticMarkup(createElement(TopBar, { tab: stage, setTab, center: createElement('span', { 'data-stepper': 'yes' }) }));
    expect(html).not.toContain('aria-label="Workflow stages"');
    expect(html).not.toMatch(/class="tabs"|>(Dashboard|Chat|Editor)<\/button>/);
    expect(html).toContain('<div class="top-bar-center"><span data-stepper="yes"></span></div>');
    expect(vi.mocked(NavigationDrawer).mock.calls.at(-1)?.[0]).toMatchObject({ section: stage });
    expect(html).not.toMatch(/Draft · Untitled workflow|Current stage ·|workspace-title|stage-guidance/);
    expect(setTab).not.toHaveBeenCalled();
    expect(wallet.connect).not.toHaveBeenCalled();
    expect(wallet.switchTo).not.toHaveBeenCalled();
    expect(wallet.reset).not.toHaveBeenCalled();
  });

  it('names the connected provider beside the address without changing the address text', () => {
    wallet.account = '0x1111111111111111111111111111111111111111'; wallet.chainId = '0x14a34';
    Object.assign(wallet, { provider: { key: 'io.rabby', name: 'Rabby Wallet', icon: 'data:image/svg+xml;base64,PHN2Zy8+' } });
    const html = renderToStaticMarkup(createElement(TopBar, { tab: 'Build', setTab: vi.fn() }));
    expect(html).toContain('<span class="header-wallet-provider" title="Rabby Wallet">');
    expect(html).toContain('<span class="sr-only">Rabby Wallet</span>');
    expect(html).toMatch(/class="build009-wallet-info wallet-connection"[^>]*title="Rabby Wallet · 0x1111111111111111111111111111111111111111 · Base Sepolia"><span class="wallet-status-dot" aria-hidden="true"><\/span><span class="wallet-address-value" data-wallet-address="0x1111111111111111111111111111111111111111" data-ecosystem="evm"><code class="numeric wallet-address" title="0x1111111111111111111111111111111111111111"><span aria-hidden="true">0x1111…1111<\/span>/);
    expect(html).not.toContain('EVM Default:');
    expect(wallet.connect).not.toHaveBeenCalled();
    Object.assign(wallet, { provider: undefined });
  });

  it('shows the actual connected network and the canonical Journey network separately', () => {
    setActiveNetworkScope('PUBLIC_MAINNET');
    fixture.workflow = freeze({ ...initialWorkflow(), revision: 3, nodes: [createRouterNode('bridge', {
      source: 'Base Sepolia', destination: 'Arbitrum Sepolia', token: 'USDC', amount: '1', recipient: '', slippage: '50', routing: 'AUTO',
    })] });
    wallet.account = '0x1111111111111111111111111111111111111111'; wallet.chainId = '0x2105';
    const html = renderToStaticMarkup(createElement(TopBar, { tab: 'Simulate', setTab: vi.fn() }));
    expect(html.replace(/<[^>]*>/g, '')).toContain('0x1111…1111');
    expect(html).not.toContain('EVM Default:');
    expect(html).toContain('title="EVM · 0x1111111111111111111111111111111111111111 · Base (8453)"');
    // P0 approved UX (board 04): the passive "Workflow network" label is gone (the Canvas header chip names the network); the Mainnet-only product
    // still never offers a switch into a test network, and no attention strip is invented.
    expect(html).not.toContain('Workflow network:');
    expect(html).not.toContain('Switch to Base Sepolia');
    expect(html).not.toContain('network-attention');
    expect(wallet.switchTo).not.toHaveBeenCalled();
  });

  // KAN-122: a swap and a bridge on Base, then Aave on Arbitrum. The header asked for the workflow's FIRST network at every step, after the last one and after a reload.
  it('asks for the network of the step that needs its owner now, and for none once the steps are done', () => {
    setActiveNetworkScope('PUBLIC_MAINNET');
    fixture.workflow = freeze({ ...initialWorkflow(), revision: 3, nodes: [createSwapNode('node-002', 'USDC_TO_WETH', '0.1', '50', cryptoReviewContext('Base'))] });
    const strip = (chainId: string, attentionChain?: string | null) => {
      Object.assign(wallet, { account: '0x1111111111111111111111111111111111111111', chainId });
      return /class="network-attention"[^>]*>(.*?)<\/p>/.exec(renderToStaticMarkup(createElement(TopBar, { tab: 'Execute', setTab: vi.fn(), attentionChain })))?.[1]?.replace(/<[^>]*>/g, ' ') ?? null;
    };
    const steps = { finished: false }, at = (stepChain: string, settled = false) => attentionChain({ stepChain, sequence: steps, settled });
    // First step on Base, wallet on Arbitrum.
    expect(strip('0xa4b1', at('eip155:8453'))).toContain('Switch to Base');
    // The Aave steps, on Arbitrum: nothing is asked of a wallet that is already there, and never Base.
    expect(strip('0xa4b1', at('eip155:42161'))).toBeNull();
    expect(strip('0x2105', at('eip155:42161'))).toContain('Switch to Arbitrum');
    // Done, still being checked after a reload, or a grouped run: none.
    expect(strip('0xa4b1', attentionChain({ stepChain: 'eip155:42161', sequence: { finished: true }, settled: false }))).toBeNull();
    expect(strip('0xa4b1', at('eip155:8453', true))).toBeNull();
    // Without a sequence the workflow's own network stands, as before.
    expect(attentionChain({ stepChain: 'eip155:8453', sequence: null, settled: false })).toBeUndefined();
    expect(strip('0xa4b1', undefined)).toContain('Switch to Base');
  });

  it('an empty canvas never shows a invented workflow network', () => {
    fixture.workflow = initialWorkflow();
    wallet.account = '0x1111111111111111111111111111111111111111'; wallet.chainId = '0x2105';
    const html = renderToStaticMarkup(createElement(TopBar, { tab: 'Build', setTab: vi.fn() }));
    expect(html).not.toContain('Workflow network:');
    expect(html).toContain('<span aria-hidden="true">0x1111…1111</span>');
  });

  // P0 approved UX (board 03b): the top bar keeps the brand, the wallet and Settings; Dashboard, Chat (New workflow) and the Editor are reached
  // from the drawer only, with no stage numbers and no standalone Simulate or Execute tab.
  it('keeps the brand and no navigation tabs on the Dashboard', () => {
    const html = renderToStaticMarkup(createElement(TopBar, { tab: 'Dashboard', setTab: vi.fn() }));
    expect(html).not.toMatch(/<nav aria-label="Workflow stages"|>(Dashboard|Chat|Editor)<\/button>/);
    // The stage indicator never sits in the global bar (BUILD-FLOFI-UX-EDITOR-FINOPS-001); the Dashboard area is the one marked current.
    expect(html).not.toContain('top-bar-center');
    expect(html).not.toContain('Editor steps');
    expect(html).toContain('<a class="product-area" aria-current="page" href="/app/dashboard">Dashboard</a>');
    expect(html).not.toContain('stage-number');
    expect(html).not.toContain('data-build-stage');
    expect(html).toContain('class="flofi-logo" role="img" aria-label="FloFi"');
    expect(html).toContain('src="/brand/flofi-symbol-light.svg"');
    expect(html).toContain('src="/brand/flofi-symbol-dark.svg"');
    expect(html).not.toContain('/brand/flofi-logo.png');
    expect(html).not.toContain('Compose · Verify · Execute');
    expect(html).not.toContain('Workflow workspace');
    expect(wallet.connect).not.toHaveBeenCalled();
    expect(wallet.switchTo).not.toHaveBeenCalled();
    expect(wallet.reset).not.toHaveBeenCalled();
  });

  it.each([
    { tab: BUILD_ENTRY, section: 'Chat' }, { tab: 'Build', section: 'Build' }, { tab: 'Simulate', section: 'Simulate' }, { tab: 'Execute', section: 'Execute' },
    { tab: 'Dashboard', section: 'Dashboard' },
  ] as const)('gives the drawer New workflow in the chat-first workspace and the $section section on $tab, without wallet activity', ({ tab, section }) => {
    const html = renderToStaticMarkup(createElement(TopBar, { tab, setTab: vi.fn(), entry: true }));
    expect(html).not.toMatch(/<nav aria-label="Workflow stages"|class="tabs"/);
    const props = vi.mocked(NavigationDrawer).mock.calls.at(-1)![0];
    expect(props.section).toBe(section);
    expect(typeof props.onChat).toBe('function');
    expect(wallet.connect).not.toHaveBeenCalled();
    expect(wallet.switchTo).not.toHaveBeenCalled();
    expect(wallet.reset).not.toHaveBeenCalled();
  });

  // BUILD-P0-MAINNET-EXECUTION-RELIABILITY (Incident F): since the approved-UX shell Settings hid its session action wherever a drawer existed, so
  // Log out disappeared from under the gear. It is offered on every surface again (the drawer keeps its own entry to the same flow).
  it('offers the session action in Settings on every surface (desktop drawer shell and the compact signing surface)', () => {
    renderToStaticMarkup(createElement(TopBar, { tab: 'Build', setTab: vi.fn() }));
    expect(vi.mocked(HeaderSettings).mock.calls.at(-1)?.[0].showDisconnect).not.toBe(false);
    renderToStaticMarkup(createElement(TopBar, { tab: 'Build', setTab: vi.fn(), compact: true }));
    expect(vi.mocked(HeaderSettings).mock.calls.at(-1)?.[0].showDisconnect).not.toBe(false);
  });
  it('the drawer New workflow starts a genuinely new workflow when the shell provides one (never only a section switch)', () => {
    const setTab = vi.fn(), newWorkflow = vi.fn();
    renderToStaticMarkup(createElement(TopBar, { tab: 'Build', setTab, entry: true, newWorkflow }));
    vi.mocked(NavigationDrawer).mock.calls.at(-1)![0].onChat!();
    expect(newWorkflow).toHaveBeenCalledTimes(1); expect(setTab).not.toHaveBeenCalled();
  });

  it('renders the Chat and Editor labels from the Portuguese catalog', () => {
    expect(translate('PT', 'Chat')).toBe('Chat');
    expect(translate('PT', 'Editor')).toBe('Editor');
    expect(Object.hasOwn(portuguese, 'Chat') && Object.hasOwn(portuguese, 'Editor')).toBe(true);
  });

  it('uses the existing Build lifecycle transition from the drawer without wallet activity', () => {
    const setTab = vi.fn();
    renderToStaticMarkup(createElement(TopBar, { tab: 'Execute', pathname: '/', setTab }));
    const props = vi.mocked(NavigationDrawer).mock.calls.at(-1)![0];
    expect(props.section).toBe('Execute');
    props.onBuild();
    expect(setTab).toHaveBeenCalledExactlyOnceWith('Build');
    expect(props.onChat).toBeUndefined();
    expect(wallet.reset).not.toHaveBeenCalled();
    expect(wallet.connect).not.toHaveBeenCalled();
  });

  // BUILD-FLOFI-CHAT-EDITOR-UX-001: the drawer agrees with the top bar: Chat where the entry is offered, current on it.
  it('gives the drawer the Chat entry and section where the top bar offers Chat', () => {
    const setTab = vi.fn();
    renderToStaticMarkup(createElement(TopBar, { tab: BUILD_ENTRY, pathname: '/app', setTab, entry: true }));
    const props = vi.mocked(NavigationDrawer).mock.calls.at(-1)![0];
    expect(props.section).toBe('Chat');
    props.onChat?.();
    expect(setTab).toHaveBeenCalledExactlyOnceWith(BUILD_ENTRY);
    props.onBuild();
    expect(setTab).toHaveBeenLastCalledWith('Build');
    expect(wallet.reset).not.toHaveBeenCalled();
    expect(wallet.connect).not.toHaveBeenCalled();
  });

});

// KAN-40: the V2 sidebar wallet menu's controls come from the header's own sessions and the existing explicit switch.
describe('KAN-40 sidebar wallet menu view', () => {
  const EVM = '0x1111111111111111111111111111111111111111', SOL = 'So11111111111111111111111111111111111111112';
  const chains = ['solana:mainnet'], features = ['solana:signTransaction'];
  const view = (bootstrap: Parameters<typeof ProductBootstrapProvider>[0]['value'] = { copilotMode: null, walletHint: [] }) => {
    let captured: TopBarWalletView | null = null;
    renderToStaticMarkup(createElement(ProductBootstrapProvider, { value: bootstrap,
      children: createElement(TopBar, { tab: 'Dashboard', setTab: vi.fn(), wallet: value => { captured = value; return null; } }) }));
    return captured! as TopBarWalletView;
  };
  it('offers the supported EVM mainnets with the wallet\'s real network checked, and switches only through the explicit switch', () => {
    wallet.account = EVM; wallet.chainId = '0x2105';
    const shown = view();
    expect(shown.active).toMatchObject({ ecosystem: 'evm', network: 'Base' });
    expect(shown.networks?.options.map(option => [option.label, option.current])).toEqual([['Base', true], ['Arbitrum', false], ['Robinhood Chain', false], ['Ethereum', false], ...whereAvalanche(['Avalanche', false])]);
    expect(shown.networks?.options.map(option => option.chain)).not.toEqual(expect.arrayContaining(['eip155:84532', 'eip155:11155111']));
    expect(wallet.switchNetwork).not.toHaveBeenCalled();
    shown.networks!.switchNetwork('eip155:42161');
    expect(wallet.switchNetwork).toHaveBeenCalledWith('eip155:42161');
    expect(wallet.switchTo).not.toHaveBeenCalled();
    // Only the wallet's own report moves the check (a refused switch leaves it, and its notice is shown).
    wallet.notice = ['You declined the network switch in {0}. Nothing changed.', 'MetaMask']; wallet.error = 'You declined the network switch in MetaMask. Nothing changed.';
    const refused = view();
    expect(refused.networks?.options.find(option => option.current)?.label).toBe('Base');
    expect(refused.error).toEqual(['You declined the network switch in {0}. Nothing changed.', 'MetaMask']);
  });
  it('Switch wallet selects the other connected wallet in both directions, and otherwise opens the existing connection for that ecosystem only', () => {
    wallet.connect.mockClear();
    try {
      // No wallet shown: the existing connection flow, for any ecosystem.
      view().switchWallet!();
      expect(wallet.connect).toHaveBeenLastCalledWith({});
      // One ecosystem connected: the selector for the other one only; nothing is selected until that connection succeeds.
      wallet.account = EVM; wallet.chainId = '0x2105';
      view().switchWallet!();
      expect(wallet.connect).toHaveBeenLastCalledWith({ ecosystems: ['solana'] });
      wallet.account = null; wallet.chainId = null;
      solana.session = { wallet: { name: 'Phantom', chains, accounts: [], features: {} }, account: { address: SOL, chains, features }, chain: 'solana:mainnet' };
      view().switchWallet!();
      expect(wallet.connect).toHaveBeenLastCalledWith({ ecosystems: ['evm'] });
      expect(currentSelectedWallet()).toBeNull();
      // Both connected: an explicit selection of the other wallet, EVM ⇄ Solana, with no wallet asked for anything.
      wallet.account = EVM; wallet.chainId = '0xa4b1';
      const calls = wallet.connect.mock.calls.length;
      view({ copilotMode: null, walletHint: [], selectedWallet: 'solana' }).switchWallet!();
      expect(currentSelectedWallet()).toBe('evm');
      view({ copilotMode: null, walletHint: [], selectedWallet: 'evm' }).switchWallet!();
      expect(currentSelectedWallet()).toBe('solana');
      // A signed-in account whose sign-in wallet is Solana: the header shows it until the person switches, and Switch wallet then selects EVM.
      forgetWalletSelection();
      const signedIn = view({ copilotMode: null, walletHint: [], loginWallet: { ecosystem: 'solana', address: SOL } });
      expect(signedIn.active).toMatchObject({ ecosystem: 'solana', address: SOL });
      signedIn.switchWallet!();
      expect(currentSelectedWallet()).toBe('evm');
      expect(view({ copilotMode: null, walletHint: [], loginWallet: { ecosystem: 'solana', address: SOL }, selectedWallet: 'evm' }).active)
        .toMatchObject({ ecosystem: 'evm', address: EVM });
      expect(wallet.connect).toHaveBeenCalledTimes(calls);
      expect(wallet.switchTo).not.toHaveBeenCalled();
    } finally { forgetWalletSelection(); }
  });
  it('has no EVM network list for a Solana wallet, and lists both wallets for an explicit choice when both are connected', () => {
    solana.session = { wallet: { name: 'Phantom', chains, accounts: [], features: {} }, account: { address: SOL, chains, features }, chain: 'solana:mainnet' };
    const solanaOnly = view();
    expect(solanaOnly.active).toMatchObject({ ecosystem: 'solana', network: 'Solana' });
    expect(solanaOnly.networks).toBeNull();
    expect(solanaOnly.wallets).toEqual([]);
    wallet.account = EVM; wallet.chainId = '0xa4b1';
    const both = view({ copilotMode: null, walletHint: [], selectedWallet: 'solana' });
    expect(both.wallets).toEqual([{ ecosystem: 'evm', address: EVM, selected: false }, { ecosystem: 'solana', address: SOL, selected: true }]);
    expect(both.networks).toBeNull();
    expect(view({ copilotMode: null, walletHint: [], selectedWallet: 'evm' }).networks?.options.find(option => option.current)?.label).toBe('Arbitrum');
  });
});

// BUILD-FLOFI-WALLET-PARITY-MASTER-001 (P10): the FloFi session and Privy's end separately. When Privy's ends first, the page still holds the account's wallet but
// nothing can sign with it: the slot says what to do instead of "not connected" with a Connect that changes nothing.
describe('P10 the header when Privy\'s session ended before FloFi\'s', () => {
  const EVM = '0x2222222222222222222222222222222222222222', SOL = '8'.repeat(32) + 'dcba';
  const chains = ['solana:mainnet'], features = ['solana:signTransaction'];
  const privy = (state: Partial<FloFiPrivy>) => ({ ready: true, authenticated: false, userId: null, embedded: [], canSign: () => false, ...state }) as unknown as FloFiPrivy;
  const page = (state: Partial<FloFiPrivy> | null, props: Partial<Parameters<typeof TopBar>[0]> = {}, language: 'EN' | 'PT' = 'EN') => renderToStaticMarkup(createElement(LocaleProvider, { initialLanguage: language,
    children: createElement(FloFiAccountsContext.Provider, { value: true, children: createElement(FloFiPrivyContext.Provider, { value: state && privy(state), children: createElement(ProductBootstrapProvider,
      { value: { copilotMode: null, walletHint: [], accountPresence: { accounts: true, signedIn: true } }, children: createElement(TopBar, { tab: 'Dashboard', setTab: vi.fn(), ...props }) }) }) }) }));
  const slot = (html: string) => html.slice(html.indexOf('class="header-wallet"'), html.indexOf('class="header-settings-control"')).replace(/<svg[\s\S]*?<\/svg>/g, '');
  const view = (state: Partial<FloFiPrivy>) => { let shown: TopBarWalletView | null = null; page(state, { wallet: value => { shown = value; return null; } }); return shown! as TopBarWalletView; };
  beforeEach(() => { markFloFiAccount(EVM, true); markFloFiAccount(SOL, true); wallet.account = EVM; wallet.chainId = '0x2105'; });
  afterEach(() => { markFloFiAccount(EVM, false); markFloFiAccount(SOL, false); vi.unstubAllGlobals(); });

  it.each([{}, { compact: true }])('says to sign in again, with the existing action, in English and Portuguese (%o)', props => {
    const html = slot(page({}, props));
    expect(html).toContain('role="status" data-wallet-lifecycle="failed">Sign in again to use your FloFi wallet.</span>');
    expect(html).toContain('<button type="button">Sign in again</button>');
    // Another wallet can still be connected.
    expect(html).toContain('>Connect Wallet</button>');
    expect(html).not.toContain('Wallet not connected');
    const pt = slot(page({}, props, 'PT'));
    expect(pt).toContain('>Entre novamente para usar sua carteira FloFi.</span>');
    expect(pt).toContain('<button type="button">Entrar novamente</button>');
  });
  it('says it for the Solana wallet too, and hands the same state to the V2 card', () => {
    wallet.account = null; wallet.chainId = null;
    solana.session = { wallet: { name: 'FloFi Wallet', chains, accounts: [], features: {} }, account: { address: SOL, chains, features }, chain: 'solana:mainnet' };
    expect(slot(page({}))).toContain('Sign in again to use your FloFi wallet.');
    expect(view({})).toMatchObject({ state: 'failed', failureCode: 'FLOFI_WALLET_SIGN_IN_REQUIRED', active: null });
  });
  it('confirms the same account on the sign-in page and comes back to this page, where sign-in accepts it', () => {
    const assign = vi.fn();
    for (const [path, back] of [['/app/workflows', '/app/workflows'], ['/approve', '/approve'], ['/__engineering', '/app']] as const) {
      vi.stubGlobal('window', { location: { pathname: path, search: '?view=canvas', hash: '#flofi_hs_x', assign } });
      view({}).retry();
      const target = new URL(assign.mock.lastCall![0], 'https://flofi.test');
      expect([target.pathname, target.searchParams.get('reauth'), safeReturnPath(target.searchParams.get('returnTo'))]).toEqual(['/login', '1', back]);
      expect(target.href).not.toMatch(/flofi_hs_|canvas/);
    }
    expect(wallet.connect).not.toHaveBeenCalled();
  });
  it('says nothing of it while Privy loads, once it can sign, without Privy, or for another wallet', () => {
    expect(slot(page({ ready: false }))).toContain('Restoring wallet…');
    // Nor when that wait ends without an answer: a slow Privy is not an ended session.
    expect(view({ ready: false }).failureCode).toBeNull();
    expect(slot(page({ authenticated: true, userId: 'did:privy:x', canSign: () => true }))).toContain(`data-wallet-address="${EVM}"`);
    for (const html of [page(null), page({ authenticated: true, userId: 'did:privy:x' })]) expect(slot(html)).not.toContain('Sign in again');
    wallet.account = '0x3333333333333333333333333333333333333333';
    const external = slot(page({}));
    expect(external).toContain('data-wallet-address="0x3333333333333333333333333333333333333333"');
    expect(external).not.toContain('Sign in again');
  });
});
