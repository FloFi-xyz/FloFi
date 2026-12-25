// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-POSITION-GUARDIAN-001 (P04): the coins that are meant to be worth one US dollar, by network and exact address. This is the one list FloFi may call a peg by: a
 * coin is one of them by where it is, and never by a symbol, because anybody can deploy a token called USDC.
 *
 * It holds the issuer-canonical USDC and USDT (`CANONICAL_STABLECOINS`), Robinhood Chain's USDG, and the reserves of the registered Aave V3 markets that target one dollar and
 * neither grow nor expire. Those are named by the label the pinned address book gives them and resolved here to its pinned address, so an entry can only be an address FloFi
 * already registers. Left out on purpose, because a distance from $1 would say nothing of them, or something false:
 *   savings and vault shares (sDAI, sUSDe, eUSDe, syrupUSDC, syrupUSDT) and principal tokens (PT-…), whose price grows by design
 * BUILD-FLOFI-AUTOMATION-COMPLETE-001 (P05): the euro coins (EURC, EURS) and the BRL coin (BRS) are a list of their own (`FIAT_PEGS`). They are never worth one dollar, so nothing that counts dollars may
 * read them from here; how far they are from their peg is their price against that currency's own rate.
 * A coin of another network or issuer is not here until its address is registered: an unknown coin has no peg FloFi can state. Pure.
 */
import { AAVE_V3_MARKETS, NORA_BRS, ROBINHOOD_BASE_ASSETS } from '@defi-workflow-engine/action-registry';
import { networkIdentity } from './network-registry.ts';
import { CANONICAL_STABLECOINS } from './price-assets.ts';

export type PeggedAsset = {
  /** The asset's identity in a portfolio snapshot: `<network>:<lowercase address | mint>`. */ readonly key: string;
  readonly network: string; readonly chain: string; readonly address: string; readonly decimals: number; /** Display only. */ readonly symbol: string;
  /** The verified dollar feed that describes this very coin, or null: then only a market price of the exact address does. */ readonly feed: 'USDC' | 'USDT' | null;
  /** The currency it follows when that is not the dollar: its peg is one unit of it, at that currency's own dollar rate. */ readonly currency?: 'EUR' | 'BRL';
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

/** By chain, the reserves that target one euro, by the pinned address book's own names. */
const EURO_RESERVES: Readonly<Record<string, readonly string[]>> = Object.freeze({ 'eip155:1': ['EURC'], 'eip155:8453': ['EURC'], 'eip155:42161': ['EURS'] });
function fiat(): readonly PeggedAsset[] {
  const entry = (chain: string, address: string, decimals: number, symbol: string, currency: 'EUR' | 'BRL'): readonly PeggedAsset[] => { const network = networkIdentity(chain)?.key;
    return network ? [{ key: `${network}:${address}`, network, chain, address, decimals, symbol, feed: null, currency }] : []; };
  return [...AAVE_V3_MARKETS.flatMap(market => (EURO_RESERVES[market.chain] ?? []).flatMap(label => { const reserve = market.reserves.find(item => item.symbol === label);
    return reserve ? entry(market.chain, reserve.asset.toLowerCase(), reserve.decimals, reserve.symbol, 'EUR') : []; })),
  ...Object.entries(NORA_BRS.evm).flatMap(([chain, address]) => entry(chain, address.toLowerCase(), NORA_BRS.decimals, NORA_BRS.symbol, 'BRL')), ...entry(NORA_BRS.solana.chain, NORA_BRS.solana.mint, NORA_BRS.decimals, NORA_BRS.symbol, 'BRL')];
}
/** The coins that follow the euro or the real, by snapshot key. */
export const FIAT_PEGS: ReadonlyMap<string, PeggedAsset> = new Map(fiat().map(asset => [asset.key, Object.freeze(asset)] as const).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0));
/** Every coin with a peg FloFi can state, whatever its currency: what a Guardian of stablecoins follows. */
export const PEGS: ReadonlyMap<string, PeggedAsset> = new Map([...PEGGED_ASSETS, ...FIAT_PEGS]);
