// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-PRODUCT-FIX-004 (P03): the Canvas token selector shows the wallet's balance and USD value on the right of each held token, from the
 * shared portfolio answer only. One continuous list (held first, by USD value; the rest in the list's own order), no new section, no zero for a
 * token not held, shortcut tiles only for held tokens, nothing from another network, and nothing at all where the network was not read.
 */
import { createElement } from 'react';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { PortfolioHolding, PortfolioNetwork, WalletPortfolio } from '../domain/wallet-portfolio';
import { registerFixtureCatalogs, resetNetworkCatalogs } from '../domain/intelligence/intelligence.test-harness';
import { resolveNetworkAsset } from '../domain/asset-catalogs';

const kept = vi.hoisted(() => ({ portfolio: null as WalletPortfolio | null, at: 0, refresh: vi.fn(), loading: false }));
vi.mock('./portfolio-store', async original => ({ ...await original<typeof import('./portfolio-store')>(),
  useKeptPortfolio: () => ({ evm: '0x1111111111111111111111111111111111111111', solana: null, portfolio: kept.portfolio, at: kept.at, loading: kept.loading, failed: false,
    refresh: kept.refresh }) }));
const { LocaleProvider } = await import('../i18n/locale');
const { AppV2Locale } = await import('./locale');
const { assetPickerView } = await import('../components/composer-card');
const { AssetPicker } = await import('./asset-picker');
const { balanceText, holdingsOn, orderByBalance } = await import('./picker-balances');

const BASE = 'eip155:8453', ARBITRUM = 'eip155:42161';
const network = (chain: string, id: string, status: PortfolioNetwork['status'] = 'READ') => ({ id, name: id, chain, chainId: Number(chain.split(':')[1]), ecosystem: 'evm',
  status, provenance: 'PUBLIC_MAINNET', observedAt: '2026-12-17T12:00:00.000Z', block: '1', slot: null, tokens: 'ALL', uncheckedTokens: 0, code: null }) as unknown as PortfolioNetwork;
const holding = (chain: string, networkId: string, symbol: string, address: string | null, decimals: number, units: string, valueUsd: string | null,
  extra: Partial<PortfolioHolding> = {}) => ({ networkId, network: networkId, chain, symbol, name: symbol, address, decimals, units, displayUnits: units, displayBasis: 'RAW',
  unavailableCode: null, native: address === null, provenance: 'PUBLIC_MAINNET', price: null, valueUsd, logo: null, ...extra }) as unknown as PortfolioHolding;
const portfolio = (networks: PortfolioNetwork[], holdings: PortfolioHolding[]) => ({ format: 'flofi.wallet-portfolio.v2', observedAt: '2026-12-17T12:00:00.000Z',
  accounts: [{ ecosystem: 'evm', address: '0x1111111111111111111111111111111111111111' }], networks, holdings, pricedTotalUsd: null, unpricedCount: 0, unlisted: 0,
  priceSource: null, mocked: false }) as unknown as WalletPortfolio;
const render = (language: 'EN' | 'PT' = 'EN', over: Record<string, unknown> = {}) => renderToStaticMarkup(createElement(LocaleProvider, { initialLanguage: language,
  children: createElement(AppV2Locale, { children: createElement(AssetPicker, assetPickerView({ id: 'picker', side: 'source', symbol: 'WETH', network: 'Base',
    tokens: ['USDC', 'WETH', 'ETH'], networks: ['Base', 'Arbitrum One'], onTokenChange: vi.fn(), onNetworkChange: vi.fn(), onCollapse: vi.fn(), ...over })) }) }));
const order = (html: string, labels: string[]) => labels.map(label => html.indexOf(label));

let USDC = '';
beforeAll(() => { registerFixtureCatalogs(); USDC = resolveNetworkAsset(BASE, { symbol: 'USDC' })!.address!; });
afterAll(() => { resetNetworkCatalogs(); });
beforeEach(() => { kept.portfolio = null; kept.at = Date.now(); kept.refresh.mockReset(); kept.loading = false; });

describe('P03 balances: the shared answer for one network', () => {
  it('only that network, only positive and interpretable balances, EVM contracts by lowercase; an unread network shows nothing', () => {
    const answer = portfolio([network(BASE, 'base'), network(ARBITRUM, 'arbitrum', 'UNAVAILABLE')], [
      holding(BASE, 'base', 'ETH', null, 18, '738000000000000', '1.08'),
      holding(BASE, 'base', 'USDC', USDC.toUpperCase().replace('0X', '0x'), 6, '361052', '0.36'),
      holding(BASE, 'base', 'ODD', '0x2222222222222222222222222222222222222222', 18, '5', null, { unavailableCode: 'TOKEN_SCALED', displayUnits: null }),
      holding(ARBITRUM, 'arbitrum', 'ARB', '0x3333333333333333333333333333333333333333', 18, '10', '1.00')]);
    const base = holdingsOn(answer, BASE);
    expect(base.state).toBe('ready');
    if (base.state !== 'ready') return;
    expect([...base.held.keys()].sort()).toEqual(['native', USDC.toLowerCase()].sort());
    expect(holdingsOn(answer, ARBITRUM)).toEqual({ state: 'none' });
    expect(holdingsOn(null, BASE)).toEqual({ state: 'none' });
    expect(holdingsOn(answer, 'eip155:1')).toEqual({ state: 'none' });
  });
  it('orders held tokens by USD value, then unpriced held ones, then the rest, all in one list; a tiny balance never reads as zero', () => {
    const v = (valueUsd: string | null) => ({ units: 1n, decimals: 0, symbol: 'X', valueUsd });
    const values: Record<string, ReturnType<typeof v> | undefined> = { a: undefined, b: v('0.15'), c: v(null), d: v('1.08'), e: undefined, f: v(null) };
    expect(orderByBalance(['a', 'b', 'c', 'd', 'e', 'f'], key => values[key])).toEqual(['d', 'b', 'c', 'f', 'a', 'e']);
    expect(balanceText({ units: 2n, decimals: 18, symbol: 'ETH', valueUsd: '0.00' }, 'EN')).toEqual({ amount: '0.000000000000000002', usd: '< $0.01' });
    expect(balanceText({ units: 361052n, decimals: 6, symbol: 'USDC', valueUsd: '0.36' }, 'PT')).toEqual({ amount: '0,361052', usd: '$0,36' });
  });
});

describe('P03 selector: one continuous list with the balances on the right', () => {
  it('held tokens lead with quantity and USD, the rest stay below without zeros; tiles show held tokens only; no new heading', () => {
    kept.portfolio = portfolio([network(BASE, 'base')], [holding(BASE, 'base', 'ETH', null, 18, '738000000000000', '1.08'),
      holding(BASE, 'base', 'USDC', USDC, 6, '361052', '0.36')]);
    const html = render();
    const list = html.slice(html.indexOf('data-picker-list'));
    const [eth, usdc, weth] = order(list, ['>Ether<', '>USD Coin<', '>Wrapped Ether<']);
    expect(eth).toBeGreaterThanOrEqual(0); expect(eth).toBeLessThan(usdc!); expect(usdc).toBeLessThan(weth!);
    expect(list).toContain('0.000738'); expect(list).toContain('$1.08'); expect(list).toContain('0.361052'); expect(list).toContain('$0.36');
    expect((list.match(/data-picker-balance/g) ?? []).length).toBe(2);
    const tiles = html.slice(html.indexOf('Common tokens'), html.indexOf('data-picker-list'));
    expect(tiles).toContain('>ETH<'); expect(tiles).toContain('>USDC<'); expect(tiles).not.toContain('>WETH<');
    expect(html).not.toMatch(/in your wallet|Other tokens|Owned|na sua carteira|Outros tokens/i);
    expect((html.match(/>Tokens</g) ?? []).length).toBe(1);
    expect(kept.refresh).not.toHaveBeenCalled();
  });
  it('without a read of this network: the list and tiles as before, no figure, never a zero; a stale answer is read again once in the background', () => {
    kept.portfolio = portfolio([network(BASE, 'base', 'UNAVAILABLE')], []);
    kept.at = Date.now() - 120_000;
    const html = render();
    expect(html).not.toContain('data-picker-balance');
    const tiles = html.slice(html.indexOf('Common tokens'), html.indexOf('data-picker-list'));
    expect(tiles).toContain('>WETH<'); expect(tiles).toContain('>USDC<');
    // The other network's holdings never appear on Arbitrum's selector.
    kept.portfolio = portfolio([network(BASE, 'base')], [holding(BASE, 'base', 'ETH', null, 18, '738000000000000', '1.08')]);
    expect(render('EN', { network: 'Arbitrum One' })).not.toContain('data-picker-balance');
  });
});
