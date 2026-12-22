// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-WALLET-PARITY-MASTER-001 (P10): the one wallet selector treats FloFi Wallet as any other wallet, and when this browser has none it also names the way to
 * a FloFi wallet, only where signing in would help. The dialog runs on the real EVM discovery; the session's presence and the wallets are doubles.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { isValidElement, type ReactElement, type ReactNode } from 'react';
import { floFiWalletKey, registerManagedEvmProvider } from '../wallet/evm-discovery';
import { updateWalletPreference } from '../wallet/wallet-registry';
import { HookHarness } from '../test-utils/hook-harness';

const f = vi.hoisted(() => ({ language: 'EN' as 'EN' | 'PT', pathname: '/app' as string | null, offered: true, presence: null as { accounts: boolean; signedIn: boolean } | null }));
vi.mock('react', async original => ({ ...await original<typeof import('react')>(), ...(await import('../test-utils/hook-harness')).hookMocks, useId: () => 'id' }));
vi.mock('next/navigation', () => ({ usePathname: () => f.pathname }));
vi.mock('../i18n/locale', async original => {
  const actual = await original<typeof import('../i18n/locale')>();
  return { ...actual, useLocale: () => ({ language: f.language, t: (text: string, ...values: (string | number)[]) => actual.translate(f.language, text, ...values) }) };
});
vi.mock('../accounts/privy-context', () => ({ useAccountsOffered: () => f.offered, useFloFiPrivy: () => null }));
vi.mock('../state/product-bootstrap', () => ({ useProductBootstrap: () => ({ walletHint: [], copilotMode: null }) }));
vi.mock('../state/account-presence', () => ({ useAccountPresence: (enabled: boolean) => ({ presence: enabled ? f.presence : null, prefetch: () => undefined }) }));
vi.mock('../wallet/flofi-wallet-sync', async () => { const { isFloFiWalletKey } = await import('../wallet/evm-discovery');
  return { syncFloFiWallets: async () => undefined, isFloFiWalletChoice: (choice: { key: string }) => isFloFiWalletKey(choice.key) }; });
const { WalletSelectorProvider } = await import('./wallet-selector');

type Props = Record<string, unknown>;
const elements = (node: ReactNode): ReactElement<Props>[] => Array.isArray(node) ? node.flatMap(elements) : isValidElement<Props>(node) ? [node, ...elements(node.props.children as ReactNode)] : [];
const textOf = (node: ReactNode): string => typeof node === 'string' || typeof node === 'number' ? String(node) : Array.isArray(node) ? node.map(textOf).join('') : isValidElement<{ children?: ReactNode }>(node) ? textOf(node.props.children) : '';
const FLOFI = '0x' + 'a'.repeat(40);
const wallet = (flags: Props = {}) => ({ ...flags, request: async () => [] });
let hosts: HookHarness[] = [];
function browser(options: { ethereum?: unknown; metaMask?: boolean } = {}) {
  const store = new Map<string, string>(), target = Object.assign(new EventTarget(), { ethereum: options.ethereum, setInterval: () => 0, clearInterval: () => undefined,
    localStorage: { getItem: (key: string) => store.get(key) ?? null, setItem: (key: string, value: string) => { store.set(key, value); } } });
  if (options.metaMask) { const provider = wallet(); target.addEventListener('eip6963:requestProvider', () => target.dispatchEvent(new CustomEvent('eip6963:announceProvider', { detail: { provider, info: { rdns: 'io.metamask', uuid: 'm', name: 'MetaMask' } } }))); }
  vi.stubGlobal('window', target);
  vi.stubGlobal('document', Object.assign(new EventTarget(), { visibilityState: 'visible', activeElement: null }));
}
/** What the opened selector shows: its options (name, description, status) or the sentence and link of its empty state. */
function open(embedded = false) {
  const host = new HookHarness(), dialog = new HookHarness(); hosts.push(host, dialog);
  const read = () => host.render(() => WalletSelectorProvider({ children: null, embedded }));
  void (read() as ReactElement<{ value: { choose(request: object): Promise<unknown> } }>).props.value.choose({ ecosystems: ['evm'] });
  const shown = elements(read()).find(element => 'request' in element.props)!;
  const view = elements(dialog.render(() => (shown.type as (props: unknown) => ReactNode)(shown.props)));
  const empty = view.find(element => element.props.className === 'wallet-selector-empty');
  return { empty: empty && textOf(empty), links: view.filter(element => element.type === 'a').map(link => [link.props.href, textOf(link)]),
    options: view.filter(element => 'data-wallet-option' in element.props).map(option => [textOf(elements(option).find(element => element.type === 'strong')), option.props['aria-description'],
      textOf(elements(option).find(element => element.props.className === 'wallet-option-status'))]) };
}
beforeEach(() => { hosts = []; Object.assign(f, { language: 'EN', pathname: '/app', offered: true, presence: { accounts: true, signedIn: false } }); browser(); });
afterEach(() => { for (const host of hosts) host.unmount(); vi.unstubAllGlobals(); });

describe('FloFi Wallet in the wallet selector', () => {
  it('has the same status as any other wallet, and says how it asks for a confirmation', () => {
    browser({ metaMask: true }); registerManagedEvmProvider(wallet(), { address: FLOFI, name: 'FloFi Wallet' });
    const description = 'Your FloFi account wallet. You confirm each request on its own screen before it is signed.';
    expect(open().options).toEqual([['FloFi Wallet', description, 'Detected'], ['MetaMask', undefined, 'Detected']]);
    updateWalletPreference({ evm: floFiWalletKey(FLOFI) });
    expect(open().options).toEqual([['FloFi Wallet', description, 'Last used'], ['MetaMask', undefined, 'Detected']]);
    updateWalletPreference({ evm: 'io.metamask' });
    expect(open().options).toEqual([['MetaMask', undefined, 'Last used'], ['FloFi Wallet', description, 'Detected']]);
    f.language = 'PT';
    expect(open().options[1]).toEqual(['FloFi Wallet', 'A carteira da sua conta FloFi. Você confirma cada pedido na tela dela antes de assinar.', 'Detetada']);
  });
});

describe('the selector when this browser has no wallet', () => {
  const TODAY = 'No wallet detected in this browser. Install or enable a wallet extension, then refresh.';
  it('also offers signing in, back to this page, when nobody is signed in to FloFi', () => {
    for (const [pathname, back] of [['/app/automations', '%2Fapp%2Fautomations'], ['/approve', '%2Fapprove'], ['/connections', '%2Fconnections'], [null, '%2Fapp']] as const) {
      f.pathname = pathname;
      expect(open()).toEqual({ options: [], empty: 'No browser wallet found. Sign in to use your FloFi wallet, or install a wallet extension and refresh. Sign in', links: [[`/login?returnTo=${back}`, 'Sign in']] });
    }
    f.language = 'PT'; f.pathname = '/app';
    expect(open()).toMatchObject({ empty: 'Nenhuma carteira encontrada no navegador. Entre para usar sua carteira FloFi ou instale uma extensão de carteira e atualize a página. Entrar', links: [['/login?returnTo=%2Fapp', 'Entrar']] });
  });
  it('keeps today\'s sentence for a signed-in person, an unknown session and a deployment without accounts', () => {
    for (const presence of [{ accounts: true, signedIn: true }, { accounts: false, signedIn: false }, null]) { f.presence = presence; expect(open()).toEqual({ options: [], empty: TODAY, links: [] }); }
    f.presence = { accounts: true, signedIn: false }; f.offered = false;
    expect(open()).toEqual({ options: [], empty: TODAY, links: [] });
  });
  it('keeps its own sentence inside a chat and for a wallet FloFi cannot use, with no link; with a wallet there is nothing to say', () => {
    expect(open(true)).toMatchObject({ empty: expect.stringMatching(/^No compatible wallet is available inside this chat\./), links: [] });
    browser({ ethereum: wallet({ isBraveWallet: true }) });
    expect(open()).toMatchObject({ empty: expect.stringMatching(/Brave Wallet cannot be used\.$/), links: [] });
    browser({ metaMask: true });
    expect(open()).toMatchObject({ options: [['MetaMask', undefined, 'Detected']], empty: undefined, links: [] });
  });
});
