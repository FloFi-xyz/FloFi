// SPDX-License-Identifier: AGPL-3.0-only
import { AAVE_V3_MARKETS, registeredStablecoinCurrency, ROBINHOOD_BASE_ASSETS } from '@defi-workflow-engine/action-registry';
import { describe, expect, it } from 'vitest';
import { YIELD_TOKENS } from '../test-utils/yield-provider-fixture';
import { networkIdentity } from './network-registry';
import { PEGGED_ASSETS, peggedAsset } from './pegged-assets';
import { CANONICAL_STABLECOINS } from './price-assets';

const reserves = AAVE_V3_MARKETS.flatMap(market => market.reserves.map(reserve => ({ chain: market.chain, network: networkIdentity(market.chain)!.key, address: reserve.asset.toLowerCase(), symbol: reserve.symbol, decimals: reserve.decimals })));
const all = [...PEGGED_ASSETS.values()];

describe('the coins that are meant to be one dollar', () => {
  it('names every one by an address FloFi registers, with the registry\'s own decimals', () => {
    expect(all.length).toBeGreaterThanOrEqual(28);
    for (const coin of all) {
      expect(coin.key).toBe(`${coin.network}:${coin.address}`);
      expect(networkIdentity(coin.network)).toMatchObject({ chain: coin.chain, environment: 'MAINNET' });
      const canonical = CANONICAL_STABLECOINS.get(`${coin.chain}:${coin.address}`), reserve = reserves.find(item => item.chain === coin.chain && item.address === coin.address);
      const usdg = ROBINHOOD_BASE_ASSETS.assets.find(asset => asset.chain === coin.chain && asset.address?.toLowerCase() === coin.address);
      expect([canonical?.decimals, reserve?.decimals, usdg?.decimals].filter(decimals => decimals !== undefined), coin.key).toEqual(expect.arrayContaining([coin.decimals]));
      // A feed is of the issuer's canonical coin alone: another coin with the same letters, or bridged by somebody else, never takes its price.
      expect(coin.feed, coin.key).toBe(canonical?.asset ?? null);
      expect(peggedAsset(coin.network, coin.address.startsWith('0x') ? coin.address.toUpperCase().replace('0X', '0x') : coin.address)).toBe(coin);
    }
  });
  it('holds every canonical dollar stablecoin and Robinhood Chain\'s USDG', () => {
    for (const [id, { decimals }] of CANONICAL_STABLECOINS) { const at = id.lastIndexOf(':'); expect(PEGGED_ASSETS.get(`${networkIdentity(id.slice(0, at))!.key}:${id.slice(at + 1)}`), id).toMatchObject({ decimals }); }
    expect(peggedAsset('robinhood', '0x5fc5360d0400a0fd4f2af552add042d716f1d168')).toMatchObject({ symbol: 'USDG', feed: null });
    expect(peggedAsset('base', YIELD_TOKENS.baseUsdc)).toMatchObject({ symbol: 'USDC', feed: 'USDC', decimals: 6 });
    // The bridged coin and Tether's own coin on Arbitrum are pegged, and no feed describes them.
    expect([peggedAsset('arbitrum-one', YIELD_TOKENS.arbitrumUsdce), peggedAsset('arbitrum-one', YIELD_TOKENS.arbitrumUsdt)]).toMatchObject([{ symbol: 'USDC.e', feed: null }, { symbol: 'USDT', feed: null }]);
  });
  it('decides on every Aave reserve that could look like a dollar: a new one fails here until somebody does', () => {
    const looks = reserves.filter(item => item.network !== 'avalanche' /* no Guardian and no peg is offered there */ && /USD|DAI|GHO|FRAX|MAI|EUR|BRL|BRS/.test(item.symbol) && !item.symbol.startsWith('PT-')), left = looks.filter(item => !peggedAsset(item.network, item.address));
    // Shares whose price grows by design, and euros: a distance from one dollar says nothing of them, or something false.
    expect(left.map(item => `${item.network} ${item.symbol}`).sort()).toEqual(['arbitrum-one EURS', 'base EURC', 'base syrupUSDC', 'ethereum EURC', 'ethereum eUSDe', 'ethereum sDAI', 'ethereum sUSDe', 'ethereum syrupUSDT']);
    expect(reserves.filter(item => item.symbol.startsWith('PT-')).every(item => peggedAsset(item.network, item.address) === null)).toBe(true);
    for (const coin of all) expect(registeredStablecoinCurrency(coin.chain, coin.address), coin.key).not.toBe('BRL');
  });
  it('knows nothing by a symbol, and nothing about the native coin', () => {
    expect(peggedAsset('base', '0x9999999999999999999999999999999999999999')).toBeNull();
    expect(peggedAsset('base', null)).toBeNull();
    // An address on another network is another coin.
    expect(peggedAsset('ethereum', YIELD_TOKENS.baseUsdc)).toBeNull();
  });
});
