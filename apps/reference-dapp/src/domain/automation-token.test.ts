// SPDX-License-Identifier: AGPL-3.0-only
// The one description of a token an automation can watch or buy (page, Canvas and chat): exact network and address, never a symbol.
import { afterEach, describe, expect, it } from 'vitest';
import { baseCatalog } from '../server/base-mainnet.test-harness';
import type { CapabilityView } from '../automations/views';
import { registerNetworkCatalog, resetNetworkCatalogs } from './asset-catalogs';
import { addressKind, automationToken, CATALOG_UNREAD, sameToken, storedAutomationToken, TOKEN_NETWORKS, tokenRouteOf, TOKEN_SALE_UNAVAILABLE, tokenSaleIssue, tokenSellable, tokenSwapAsset } from './automation-token';

const CBBTC = '0xcbb7c0000ab88b473b1f5afd9ef808440eed33bf', BONK = 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263';
const cbbtc = { network: 'base' as const, mint: CBBTC, decimals: 8, symbol: 'cbBTC' }, bonk = { network: 'solana' as const, mint: BONK, decimals: 5, symbol: 'BONK' };
afterEach(() => resetNetworkCatalogs());

describe('an automation token', () => {
  it('covers exactly the five networks with market data', () => {
    expect(TOKEN_NETWORKS.map(network => network.label)).toEqual(['Solana', 'Base', 'Ethereum', 'Arbitrum One', 'Robinhood Chain']);
  });
  it('is read from a market row only with a usable address and decimals; the official catalog names an EVM contract', () => {
    expect(automationToken('solana', { address: BONK, symbol: 'BONK', decimals: 5 })).toEqual(bonk);
    expect(automationToken('base', { address: CBBTC, symbol: 'SCAM', decimals: 8 })).toEqual({ ...cbbtc, symbol: 'SCAM' });
    registerNetworkCatalog(baseCatalog());
    expect(automationToken('base', { address: CBBTC, symbol: 'SCAM', decimals: 8 })).toEqual(cbbtc);
    for (const row of [{ address: BONK, symbol: 'BONK', decimals: null }, { address: 'native', symbol: 'ETH', decimals: 18 }, { address: BONK, symbol: 'x', decimals: 5.5 }])
      expect(automationToken('base', row), JSON.stringify(row)).toBeNull();
    // A symbol with invisible or bidirectional characters is not shown as one.
    expect(automationToken('solana', { address: BONK, symbol: 'BO\u202eNK', decimals: 5 })).toEqual({ ...bonk, symbol: null });
  });
  it('is the same token only on the same network, address and decimals', () => {
    expect(sameToken(cbbtc, { ...cbbtc, symbol: null })).toBe(true);
    for (const other of [{ ...cbbtc, network: 'ethereum' as const }, { ...cbbtc, decimals: 18 }, bonk, null]) expect(sameToken(cbbtc, other)).toBe(false);
  });
  it('is read back from a stored card only in its exact shape', () => {
    expect(storedAutomationToken(JSON.parse(JSON.stringify(bonk)))).toEqual(bonk);
    for (const bad of [null, [], { ...bonk, network: 'polygon' }, { ...bonk, mint: CBBTC }, { ...cbbtc, mint: CBBTC.toUpperCase() }, { ...bonk, decimals: -1 }, { ...bonk, symbol: 7 }, { ...bonk, symbol: 'x'.repeat(21) }])
      expect(storedAutomationToken(bad), JSON.stringify(bad)).toBeNull();
  });
  it('has a swap only where the official catalog lists that contract and decimals, or by its mint on Solana', () => {
    expect(tokenSwapAsset(cbbtc)).toBeNull();
    registerNetworkCatalog(baseCatalog());
    expect(tokenSwapAsset(cbbtc)).toBe('cbBTC'); expect(tokenSwapAsset({ ...cbbtc, decimals: 18 })).toBeNull(); expect(tokenSwapAsset({ ...cbbtc, mint: '0x' + 'ab'.repeat(20) })).toBeNull();
    expect(tokenSwapAsset(bonk)).toContain(BONK);
    expect(tokenSellable(cbbtc)).toBe(true); expect(tokenSellable(bonk)).toBe(false);
    // A catalog that was not read refuses no token: it is asked again.
    expect([tokenSaleIssue(cbbtc), tokenSaleIssue(bonk)]).toEqual([null, TOKEN_SALE_UNAVAILABLE]);
    resetNetworkCatalogs(); expect(tokenSaleIssue(cbbtc)).toBe(CATALOG_UNREAD);
  });
  it('takes its route from this deployment\'s own capabilities', () => {
    const route = { networkLabel: 'Solana', executable: true, reason: null, fundsClass: 'REAL_FUNDS' as const };
    const capabilities = { priceSource: 'off', priceEvidence: null, observable: [], unavailable: [], tokenRoute: { ...route, network: 'solana' },
      routes: [{ ...route, asset: 'ETH', network: 'base', networkLabel: 'Base', quote: 'USDC', base: 'ETH', executable: false, reason: 'REAL_FUNDS_DISABLED' }] } as unknown as CapabilityView;
    expect(tokenRouteOf(capabilities, 'solana')).toMatchObject({ quote: 'USDC', executable: true });
    expect(tokenRouteOf(capabilities, 'base')).toMatchObject({ networkLabel: 'Base', executable: false, reason: 'REAL_FUNDS_DISABLED' });
    for (const network of ['robinhood', 'base-sepolia', 'polygon']) expect(tokenRouteOf(capabilities, network), network).toBeNull();
  });
  it('tells a mint, which names its network, from a contract, which does not', () => {
    expect(addressKind(` ${BONK} `)).toBe('SOLANA'); expect(addressKind(CBBTC)).toBe('EVM');
    for (const text of ['BONK', '0x1234', `${CBBTC}ab`, '']) expect(addressKind(text)).toBeNull();
  });
});
