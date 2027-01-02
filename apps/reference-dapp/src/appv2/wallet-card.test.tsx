// SPDX-License-Identifier: AGPL-3.0-only
// BUILD-FLOFI-WALLET-PARITY-MASTER-001 (P10): the V2 wallet card and its menu when the header reports that Privy's session ended before FloFi's: the card says what
// to do, and its menu offers the "Sign in again" it already had. The header decides (product-shell.test.tsx); this card only draws it.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { isValidElement, type ReactElement, type ReactNode } from 'react';
import type { HeaderSettingsView } from '../components/header-settings';
import type { TopBarWalletView } from '../components/top-bar';
import { HookHarness } from '../test-utils/hook-harness';

const f = vi.hoisted(() => ({ language: 'EN' as 'EN' | 'PT', addFunds: undefined as 'OFFERED' | undefined }));
vi.mock('../state/product-bootstrap', () => ({ useProductBootstrap: () => ({ addFunds: f.addFunds, accountPresence: { accounts: true, signedIn: true } }) }));
vi.mock('react', async original => { const { hookMocks } = await import('../test-utils/hook-harness');
  return { ...await original<typeof import('react')>(), ...hookMocks, useLayoutEffect: hookMocks.useEffect, useId: () => 'id', useSyncExternalStore: (_subscribe: unknown, read: () => unknown) => read() }; });
vi.mock('react-dom', async original => ({ ...await original<typeof import('react-dom')>(), createPortal: (node: ReactNode) => node }));
vi.mock('../i18n/locale', async original => {
  const actual = await original<typeof import('../i18n/locale')>();
  return { ...actual, useLocale: () => ({ language: f.language, t: (text: string, ...values: (string | number)[]) => actual.translate(f.language, text, ...values) }) };
});
vi.mock('./portfolio-store', async original => ({ ...await original<typeof import('./portfolio-store')>(), useDisplayedPortfolio: () => ({ portfolio: null, loading: false }) }));
vi.mock('./settings', () => ({ SettingsDialog: () => null }));
const { WalletCard, walletWorth } = await import('./wallet-card');

type Props = Record<string, unknown>;
const elements = (node: ReactNode): ReactElement<Props>[] => Array.isArray(node) ? node.flatMap(elements) : isValidElement<Props>(node) ? [node, ...elements(node.props.children as ReactNode)] : [];
const textOf = (node: ReactNode): string => typeof node === 'string' || typeof node === 'number' ? String(node) : Array.isArray(node) ? node.map(textOf).join('') : isValidElement<{ children?: ReactNode }>(node) ? textOf(node.props.children) : '';
const settings = { language: 'EN', theme: 'light', setLanguage: vi.fn(), setTheme: vi.fn(), prefetch: vi.fn(), disconnect: vi.fn(), signedIn: true, disconnectDisabled: false } as unknown as HeaderSettingsView;
const retry = vi.fn(), connect = vi.fn();
const wallet = (view: Partial<TopBarWalletView>) => ({ state: 'failed', active: null, displayedKind: 'evm', failureCode: 'FLOFI_WALLET_SIGN_IN_REQUIRED', retry, connect, connectBusy: false, disconnect: vi.fn(), disconnectDisabled: false,
  networkAttention: null, providerError: null, error: null, wallets: [], ...view }) as TopBarWalletView;
let host: HookHarness;
/** The card of `view` with its menu opened by its own button, as a press opens it. */
function opened(view: Partial<TopBarWalletView>, rail = false) {
  host = new HookHarness();
  const outer = WalletCard({ wallet: wallet(view), wallets: { evm: null, solana: null }, rail, attention: null, page: null as never, closeDrawer: vi.fn() }) as ReactElement<{ render(view: HeaderSettingsView): ReactElement<Props> }>;
  const card = outer.props.render(settings), read = () => elements(host.render(() => (card.type as (props: unknown) => ReactNode)(card.props)));
  const box = { getBoundingClientRect: () => ({ left: 0, right: 240, top: 600, bottom: 650, width: 240 }), closest: () => null, contains: () => false };
  for (const element of read()) if (element.props.ref && 'data-state' in element.props) (element.props.ref as { current: unknown }).current = box;
  const trigger = read().find(element => element.type === 'button' && element.props['aria-haspopup'] === 'menu')!;
  (trigger.props.onClick as () => void)();
  const all = read(), menu = all.find(element => element.props.role === 'menu')!;
  return { card: all.find(element => element.props['data-wallet-lifecycle']), title: trigger.props.title, items: elements(menu.props.children as ReactNode).filter(element => element.props.role === 'menuitem') };
}
beforeEach(() => {
  f.language = 'EN'; f.addFunds = undefined;
  vi.stubGlobal('window', Object.assign(new EventTarget(), { innerHeight: 800 }));
  vi.stubGlobal('document', Object.assign(new EventTarget(), { body: {} }));
});
afterEach(() => { host.unmount(); vi.clearAllMocks(); vi.unstubAllGlobals(); });

describe('the V2 wallet card when only signing in again brings the wallet back', () => {
  it('says so and offers the existing "Sign in again" first, in English and Portuguese; another wallet can still be connected', () => {
    for (const [language, sentence, action, other] of [['EN', 'Sign in again to use your FloFi wallet.', 'Sign in again', 'Connect Wallet'],
      ['PT', 'Entre novamente para usar sua carteira FloFi.', 'Entrar novamente', 'Conectar carteira']] as const) {
      f.language = language;
      const { card, items } = opened({});
      expect(card).toMatchObject({ props: { role: 'status', 'data-wallet-lifecycle': 'failed' } });
      expect(textOf(card)).toBe(sentence);
      expect(items.slice(0, 2).map(textOf)).toEqual([action, other]);
      (items[0]!.props.onClick as () => void)();
      expect(retry).toHaveBeenCalledOnce(); expect(connect).not.toHaveBeenCalled();
      retry.mockClear(); host.unmount();
    }
    host = new HookHarness();
  });
  it('keeps the collapsed rail\'s name and every other failure as they were', () => {
    expect(opened({}, true).title).toBe('Sign in again to use your FloFi wallet.');
    host.unmount();
    for (const [failureCode, sentence, action] of [['PRIVY_ACCOUNT_MISMATCH', 'Your wallet couldn\'t be set up.', 'Sign in again'], ['ACCOUNT_WALLET_SAVE_FAILED', 'Your wallet couldn\'t be set up.', 'Try again'],
      ['ACCOUNT_WALLET_LINKED_ELSEWHERE', 'That wallet already belongs to another FloFi account. Nothing was merged or moved.', 'Connect Wallet']] as const) {
      const { card, items } = opened({ failureCode });
      expect([textOf(card), textOf(items[0])]).toEqual([sentence, action]);
      host.unmount();
    }
    host = new HookHarness();
  });
});

describe('BUILD-FLOFI-UNIVERSAL-ONRAMP-001: adding funds from the wallet menu', () => {
  it('is an item of the menu only where a provider is on, and opens the one dialog', async () => {
    const { closeAddFunds, useAddFunds } = await import('../state/add-funds'), names = (items: readonly ReactNode[]) => items.map(textOf);
    expect(names(opened({}).items)).not.toContain('Add funds'); host.unmount();
    f.addFunds = 'OFFERED'; const { items } = opened({}), item = items.find(entry => textOf(entry) === 'Add funds')!; (item.props.onClick as () => void)();
    expect(useAddFunds()).toMatchObject({ open: true, item: null, prefill: { amount: null, routeId: null } }); closeAddFunds();
  });
});

describe('BUILD-FLOFI-PRODUCT-FIX-010 (P05): what the card says the wallet is worth', () => {
  const network = (id: string, status: 'READ' | 'UNAVAILABLE' = 'READ') => ({ id, chain: `chain:${id}`, ecosystem: 'evm', status, tokens: 'ALL', uncheckedTokens: 0 });
  const held = (networkId: string, valueUsd: string | null) => ({ networkId, chain: `chain:${networkId}`, address: null, native: true, symbol: 'ETH', decimals: 18, units: '1', displayUnits: '1', valueUsd, unavailableCode: null });
  const worth = (networks: unknown[], holdings: unknown[] = []) => walletWorth({ networks, holdings, unlisted: 0 } as never, 'evm', 'PT', (text, ...values) => ({ Partial: 'Parcial', 'Partial {0}': `Parcial ${values[0]}` })[text] ?? text);
  it('zero only when everything was read and there is nothing; partial when a network was not; a dash for a balance without a price', () => {
    expect(worth([network('base'), network('ethereum')])).toBe('$0,00'); expect(worth([network('base'), network('ethereum', 'UNAVAILABLE')])).toBe('Parcial');
    expect(worth([network('base')], [held('base', '3.40')])).toBe('$3,40'); expect(worth([network('base'), network('ethereum', 'UNAVAILABLE')], [held('base', '3.40')])).toBe('Parcial $3,40');
    expect(worth([network('base')], [held('base', null)])).toBe('—'); expect(walletWorth(null, 'evm', 'PT', text => text)).toBe('—'); expect(worth([])).toBe('—');
  });
});
