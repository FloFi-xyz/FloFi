// SPDX-License-Identifier: AGPL-3.0-only
// APPV2: the token and network selector of the V2 Canvas cards. Proven: every choice it offers is the existing panel's own choice with the
// existing guards (a shortcut outside the action's options, the current network or a network not offered changes nothing; a bridge result is
// reported by its exact reference); the layout (title, search with the network control, shortcut tiles, list) in English and Portuguese; Stocks
// offer no network choice; a lending card lists its own catalog under the selector's single search field; "All networks" is never offered.
import { createElement } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { CanonicalAsset } from '@defi-workflow-engine/action-registry';
import { LocaleProvider } from '../i18n/locale';
import { AppV2Locale } from './locale';
import { assetPickerView, stocksPickerView, type AssetNetworkPickerProps, type AssetPickerView } from '../components/composer-card';
import { featuredStockSymbols } from '../domain/asset-catalogs';
import { AssetPicker, networkMatches, plainNetwork, selectorHeight, shortAddress, shortcutAsset } from './asset-picker';

const props = (over: Partial<AssetNetworkPickerProps> = {}): AssetNetworkPickerProps => ({ id: 'picker', side: 'source', symbol: 'ETH', network: 'Base',
  tokens: ['USDC', 'WETH', 'ETH'], networks: ['Base', 'Arbitrum One', 'Ethereum'], onTokenChange: vi.fn(), onNetworkChange: vi.fn(), onCollapse: vi.fn(), ...over });
const asset = (symbol: string, address: string | null, decimals = 6) => ({ id: `${symbol}-${address}`, symbol, address, decimals }) as unknown as CanonicalAsset;
// As in production: V2 surfaces translate with V2's catalog (`appv2/locale.tsx`).
const render = (view: AssetPickerView, language: 'EN' | 'PT' = 'EN') => renderToStaticMarkup(createElement(LocaleProvider, { initialLanguage: language, children: createElement(AppV2Locale, { children: createElement(AssetPicker, view) }) }));
const count = (html: string, pattern: RegExp) => html.match(pattern)?.length ?? 0;

describe('APPV2 token selector: the existing panel\'s own choices', () => {
  it('a shortcut is chosen only when it is one of the action\'s options on this network', () => {
    const given = props(), view = assetPickerView(given);
    view.chooseShortcut('DAI');
    expect(given.onTokenChange).not.toHaveBeenCalled();
    view.chooseShortcut('USDC');
    expect(given.onTokenChange).toHaveBeenCalledWith('USDC');
  });
  it('a network is chosen only when it is offered and is not the current one', () => {
    const given = props({ unavailable: ['Solana'] }), view = assetPickerView(given);
    view.chooseNetwork?.('Base');
    view.chooseNetwork?.('Solana');
    view.chooseNetwork?.('Polygon');
    expect(given.onNetworkChange).not.toHaveBeenCalled();
    view.chooseNetwork?.('Arbitrum One');
    expect(given.onNetworkChange).toHaveBeenCalledWith('Arbitrum One');
    expect(view.unavailable).toEqual(['Solana']);
  });
  it('a search result is reported as the existing search reports it: a bridge by its exact reference, a swap by its symbol', () => {
    const onSelect = vi.fn();
    const bridge = assetPickerView(props({ bridge: true, search: { chain: 'eip155:8453', accept: () => true, identity: true, onSelect } }));
    bridge.chooseAsset?.(asset('USDC', '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913'));
    bridge.chooseAsset?.(asset('ETH', null, 18));
    expect(onSelect.mock.calls).toEqual([['0x833589fcd6edb6e08f4c7c32d4f71b54bda02913@6'], ['ETH']]);
    expect(bridge.kind).toBe('bridge');
    const swapSelect = vi.fn();
    assetPickerView(props({ search: { chain: 'eip155:8453', accept: () => true, onSelect: swapSelect } })).chooseAsset?.(asset('USDC', '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913'));
    expect(swapSelect).toHaveBeenCalledWith('USDC');
  });
  it('Solana searches the verified catalog, whose result is passed on as given; without a search there is no result choice', () => {
    const onSelect = vi.fn();
    const solana = assetPickerView(props({ network: 'Solana', symbol: 'SOL', search: { chain: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp', accept: () => true, onSelect } }));
    expect(solana.search).toEqual({ source: 'solana' });
    solana.chooseReference?.('EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v@6');
    expect(onSelect).toHaveBeenCalledWith('EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v@6');
    const plain = assetPickerView(props());
    expect(plain.search).toBeUndefined();
    expect(plain.chooseAsset).toBeUndefined();
  });
  it('Stocks: the featured shortcuts and the Stock Token search set the equity by symbol, with no network choice', () => {
    const onChange = vi.fn(), onCollapse = vi.fn();
    const view = stocksPickerView({ id: 'stocks', equity: 'TSLA', onChange, onCollapse });
    expect(view.chooseNetwork).toBeUndefined();
    expect(view.tokens).toEqual(featuredStockSymbols());
    expect(view.search).toMatchObject({ source: 'catalog', assetClass: 'STOCK_TOKEN' });
    view.chooseAsset?.(asset('AAPL', '0x1111111111111111111111111111111111111111', 18));
    view.chooseShortcut('NVDA');
    expect(onChange.mock.calls).toEqual([['AAPL'], ['NVDA']]);
  });
});

describe('APPV2 token selector: layout', () => {
  it('draws the title, the search field with the network control, the shortcuts as tiles and the list, never "All networks"', () => {
    const html = render(assetPickerView(props()));
    expect(html).toContain('>Select a token</h2>');
    expect(html).toContain('aria-label="Choose network: Base"');
    expect(html).toContain('aria-haspopup="menu"');
    expect(count(html, /data-picker-tile=""/g)).toBe(3);
    expect(html).toMatch(/data-picker-tile="" aria-pressed="true" data-selected="true"[^>]*>.*?ETH<\/span><\/button>/);
    expect(html).toContain('aria-label="Common tokens"');
    // Without a catalog search the list is the shortcuts themselves, with the catalog's name and contract where the network's catalog has them.
    expect(count(html, /data-picker-row=""/g)).toBe(3);
    expect(html).toContain('USD Coin');
    expect(html).toContain('0x8335…2913');
    expect(html).not.toMatch(/All networks/);
    expect(html).toContain('data-state="open"');
  });
  it('shows no native contract tooltip on a token whose market preview opens (it covered the chart); a token without a preview keeps it', () => {
    const html = render(assetPickerView(props()));
    expect(html).toContain('0x8335…2913');
    expect(html).not.toMatch(/<button[^>]*data-picker-(?:row|tile)[^>]*title=/);
    const testnet = render(assetPickerView(props({ network: 'Base Sepolia', networks: ['Base Sepolia'], tokens: ['USDC'], symbol: 'USDC' })));
    expect(testnet).toMatch(/<button[^>]*data-picker-tile[^>]*title="USDC"/);
  });
  it('speaks Portuguese', () => {
    const html = render(assetPickerView(props()), 'PT');
    expect(html).toContain('>Selecionar um token</h2>');
    expect(html).toContain('aria-label="Tokens comuns"');
    expect(html).toContain('aria-label="Escolher rede: Base"');
    expect(html).toContain('placeholder="Pesquisar tokens"');
  });
  it('a bridge side names its network control as the existing panel does', () => {
    expect(render(assetPickerView(props({ bridge: true, side: 'destination' })))).toContain('aria-label="Destination network picker: Base"');
  });
  it('a bridge delivering to Bitcoin (BTC-NATIVE-001, the one Bitcoin operation): Bitcoin with its mark, native BTC as the only token, no catalog search', () => {
    const destinations = ['Arbitrum', 'Ethereum', 'Robinhood Chain', 'Bitcoin', 'Solana'];
    const toArbitrum = props({ bridge: true, side: 'destination', symbol: 'USDC', network: 'Arbitrum', tokens: ['USDC'], networks: destinations });
    assetPickerView(toArbitrum).chooseNetwork?.('Bitcoin');
    expect(toArbitrum.onNetworkChange).toHaveBeenCalledWith('Bitcoin');
    const html = render(assetPickerView(props({ bridge: true, side: 'destination', symbol: 'BTC', network: 'Bitcoin', tokens: ['BTC'], networks: destinations })));
    expect(html).toContain('aria-label="Destination network picker: Bitcoin"');
    expect(count(html, /src="\/brand\/crypto\/bitcoin\.svg"/g)).toBeGreaterThanOrEqual(2);
    expect(count(html, /data-picker-tile=""/g)).toBe(1);
    expect(count(html, /data-picker-row=""/g)).toBe(1);
    expect(html).toMatch(/data-picker-row="" aria-pressed="true"[^>]*>.*?BTC/);
    expect(html).not.toMatch(/WBTC|cbBTC/);
  });
  it('Stocks show their one network as a mark, not a control', () => {
    const html = render(stocksPickerView({ id: 'stocks', equity: 'TSLA', onChange: vi.fn(), onCollapse: vi.fn() }));
    expect(html).toContain('>Select stock</h2>');
    expect(html).not.toContain('aria-haspopup');
    expect(html).toContain('aria-label="Robinhood Chain network"');
    expect(html).toContain('placeholder="Search by symbol or company name…"');
  });
  it('a lending card lists its own catalog under the selector\'s single search field (no second field, no tiles)', () => {
    const html = render(assetPickerView(props({ symbol: 'USDC', tokens: ['USDC', 'WETH'], lending: { kind: 'supply', account: null, network: 'Base' } })));
    expect(html).toContain('lending-card-picker');
    expect(html).not.toContain('lending-card-picker-search');
    expect(count(html, /type="search"/g)).toBe(1);
    // Re-review (protocol-integrations 2): the picker sits inside the selector that "Try again" finds (`retrySearchField`), before its search field.
    expect(html).toMatch(/<section[^>]*data-asset-picker="[a-z]+"[\s\S]*type="search"[\s\S]*lending-card-picker/);
    expect(html).not.toContain('data-picker-tile');
    expect(html).toContain('placeholder="Search by symbol or address…"');
  });
  it('a closing selector is marked for its animation and takes no input', () => {
    const html = render(assetPickerView(props(), true));
    expect(html).toContain('data-state="closing"');
    expect(html).toMatch(/<section[^>]* inert=""/);
  });
});

describe('APPV2 token selector: helpers', () => {
  it('narrows networks by their shown name, ignoring case and accents', () => {
    expect(networkMatches(['Base (8453)', 'Arbitrum One', 'Ethereum'], 'ARB')).toEqual(['Arbitrum One']);
    expect(networkMatches(['Base (8453)', 'Arbitrum One'], ' base ')).toEqual(['Base (8453)']);
    expect(networkMatches(['Base'], '8453')).toEqual([]);
    expect(networkMatches(['Base', 'Ethereum'], '')).toEqual(['Base', 'Ethereum']);
  });
  it('names networks without chain numbers and shortens contracts', () => {
    expect(plainNetwork('Base (8453)')).toBe('Base');
    expect(shortAddress('0x833589fcd6edb6e08f4c7c32d4f71b54bda02913')).toBe('0x8335…2913');
    expect(shortAddress('EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v')).toBe('EPjF…Dt1v');
  });
  it('fits a short Canvas: 480px at most, what the Canvas holds between its margins (at its zoom), never under 280px', () => {
    expect(selectorHeight(900, 1)).toBe(480);
    expect(selectorHeight(458, 1)).toBe(336);
    expect(selectorHeight(458, 0.5)).toBe(480);
    expect(selectorHeight(300, 1)).toBe(280);
  });
  it('a shortcut\'s metadata is the network catalog\'s, or nothing', () => {
    expect(shortcutAsset('Base', 'USDC')?.address?.toLowerCase()).toBe('0x833589fcd6edb6e08f4c7c32d4f71b54bda02913');
    expect(shortcutAsset('Base', 'NOT-A-TOKEN')).toBeNull();
    expect(shortcutAsset('Nowhere', 'USDC')).toBeNull();
  });
});

describe('APPV2 token selector: lending "Try again" (final review LENDING-1)', () => {
  it('moves focus to the selector\'s own search field when the picker draws none, and to the picker\'s field when it does', async () => {
    const { retrySearchField } = await import('../components/lending-card-picker');
    const v2Field = { id: 'v2' } as unknown as HTMLInputElement, own = { id: 'own' } as unknown as HTMLInputElement;
    const selector = { querySelector: (query: string) => (query === 'input[type="search"]' ? v2Field : null) };
    const inV2 = { closest: (query: string) => (query === '[data-asset-picker]' ? selector : null) } as unknown as Pick<Element, 'closest'>;
    const alone = { closest: () => null } as unknown as Pick<Element, 'closest'>;
    expect(retrySearchField(null, inV2)).toBe(v2Field);
    expect(retrySearchField(own, inV2)).toBe(own);
    expect(retrySearchField(own, alone)).toBe(own);
    expect(retrySearchField(null, alone)).toBeNull();
  });
});

it('uses only supplied wallet-local rows with balances, including verified zeroes, on a fixed network', () => {
  const html = render({ id: 'assets', kind: 'token', network: 'Solana', networks: ['Solana'], unavailable: [], tokens: ['SOL', 'USDT', 'USDC'],
    symbol: 'USDT', closing: false, localRows: new Map([['SOL', '0.015'], ['USDT', '0']]), chooseShortcut: vi.fn(), collapse: vi.fn() });
  expect(count(html, /data-picker-row=""/g)).toBe(3);
  expect(count(html, /data-picker-balance=""/g)).toBe(2);
  expect(html).toContain('>0.015</span>');
  expect(html).toContain('>0</span>');
  expect(html).not.toMatch(/data-picker-tile|Choose network|BRS/);
});

describe('BUILD-FLOFI-PRODUCT-FIX-008 (P02): coins watched by their own price', () => {
  const coins = [['BTC', 'Bitcoin'], ['ETH', 'Ethereum'], ['SOL', 'Solana']].map(([symbol, name]) => ({ symbol: symbol!, name: name!, network: name!, selected: symbol === 'ETH', choose: vi.fn() }));
  it('are listed above whichever network is browsed, each with its own network and selection', () => {
    const html = render({ ...assetPickerView(props({ network: 'Base', tokens: [] })), coins });
    expect([...html.matchAll(/data-picker-row=""[^>]*/g)]).toHaveLength(3);
    for (const name of ['Bitcoin', 'Ethereum', 'Solana']) expect(html).toContain(`>${name}<`);
    expect(count(html, /aria-pressed="true"/g)).toBe(1);
  });
  it('no other selector has them', () => expect(render(assetPickerView(props({ tokens: ['USDC'] })))).not.toContain('>Bitcoin<'));
});
