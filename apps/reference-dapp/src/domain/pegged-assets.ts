// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-POSITION-GUARDIAN-001 (P04): the coins that are meant to be worth one US dollar, by network and exact address. This is the one list FloFi may call a peg by: a
 * coin is one of them by where it is, and never by a symbol, because anybody can deploy a token called USDC.
 *
 * It holds the issuer-canonical USDC and USDT (`CANONICAL_STABLECOINS`), Robinhood Chain's USDG, and the reserves of the registered Aave V3 markets that target one dollar and
 * neither grow nor expire. Those are named by the label the pinned address book gives them and resolved here to its pinned address, so an entry can only be an address FloFi
 * already registers. Left out on purpose, because a distance from $1 would say nothing of them, or something false:
 *   savings and vault shares (sDAI, sUSDe, eUSDe, syrupUSDC, syrupUSDT) and principal tokens (PT-…), whose price grows by design
 *   euro coins (EURC, EURS) and the BRL coin (BRS), which FloFi has no reference price for
 * A coin of another network or issuer is not here until its address is registered: an unknown coin has no peg FloFi can state. Pure.
 */
import { AAVE_V3_MARKETS, ROBINHOOD_BASE_ASSETS } from '@defi-workflow-engine/action-registry';
import { networkIdentity } from './network-registry.ts';
import { CANONICAL_STABLECOINS } from './price-assets.ts';

export type PeggedAsset = {
  /** The asset's identity in a portfolio snapshot: `<network>:<lowercase address | mint>`. */ readonly key: string;
  readonly network: string; readonly chain: string; readonly address: string; readonly decimals: number; /** Display only. */ readonly symbol: string;
  /** The verified dollar feed that describes this very coin, or null: then only a market price of the exact address does. */ readonly feed: 'USDC' | 'USDT' | null;
};
/** By chain, the labels of the reserves that target one dollar (the pinned address book's own names; the address comes from the registry). */
const DOLLAR_RESERVES: Readonly<Record<string, readonly string[]>> = Object.freeze({
  'eip155:1': ['USDC', 'USDT', 'DAI', 'USDS', 'GHO', 'LUSD', 'FRAX', 'crvUSD', 'PYUSD', 'USDe', 'RLUSD', 'USDtb', 'mUSD', 'USDG'],
  'eip155:8453': ['USDC', 'USDbC', 'GHO'],
  'eip155:42161': ['USDC', 'USDC.e', 'USDT', 'DAI', 'MAI', 'LUSD', 'FRAX', 'GHO'],
});
function registered(): readonly PeggedAsset[] {
  const entry = (chain: string, address: string, decimals: number, symbol: string): readonly PeggedAsset[] => {
    const network = networkIdentity(chain)?.key, canonical = CANONICAL_STABLECOINS.get(`${chain}:${address}`);
    return network ? [{ key: `${network}:${address}`, network, chain, address, decimals, symbol: canonical?.asset ?? symbol, feed: canonical?.asset ?? null }] : [];
  };
  return [
    ...[...CANONICAL_STABLECOINS].flatMap(([id, { asset, decimals }]) => { const at = id.lastIndexOf(':'); return entry(id.slice(0, at), id.slice(at + 1), decimals, asset); }),
    ...ROBINHOOD_BASE_ASSETS.assets.flatMap(asset => asset.symbol === 'USDG' && asset.assetClass === 'STABLECOIN' && asset.address ? entry(asset.chain, asset.address.toLowerCase(), asset.decimals, asset.symbol) : []),
    ...AAVE_V3_MARKETS.flatMap(market => (DOLLAR_RESERVES[market.chain] ?? []).flatMap(label => { const reserve = market.reserves.find(item => item.symbol === label);
      return reserve ? entry(market.chain, reserve.asset.toLowerCase(), reserve.decimals, reserve.symbol) : []; })),
  ];
}
/** Every pegged coin by its snapshot key, in a stable order. */
export const PEGGED_ASSETS: ReadonlyMap<string, PeggedAsset> = new Map(registered().map(asset => [asset.key, Object.freeze(asset)] as const).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0));
/** The pegged coin at an address of a network, or null for any other asset (the native one included). */
export const peggedAsset = (network: string, address: string | null): PeggedAsset | null => address === null ? null : PEGGED_ASSETS.get(`${network}:${address.startsWith('0x') ? address.toLowerCase() : address}`) ?? null;
