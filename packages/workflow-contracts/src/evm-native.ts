// SPDX-License-Identifier: Apache-2.0
/**
 * BUILD-FLOFI-UNIVERSAL-NETWORK-ONBOARDING-001: the native coin of every EVM network FloFi names, by CAIP-2 chain. The one place that says what a network's fees and native
 * transfers are paid in; the workflow nodes, the asset catalogs and the network profiles (`evm-network-profiles.ts` in action-registry) read it. An EVM network is never assumed to
 * use ETH: a chain without a row here has no native asset, and whatever asks for one is refused.
 *
 * Free of outside dependencies, so schema validation can use it. A row grants nothing: what a network supports stays in the capability registry and in each deployment's own gates.
 */
import { whereAvalanche } from './network-offer.js';
export type EvmNativeCoin = {
  /** The coin's symbol, which is also its `nativeId` in the workflow IR. */ readonly symbol: string;
  readonly name: string; readonly decimals: number;
  /** SLIP-44 coin type (60 is ether). Two networks share a coin only when this is the same: never because their symbols or decimals look alike. */ readonly slip44: number;
};
export type EvmNativeNetwork = { readonly chain: string; readonly coin: EvmNativeCoin;
  /** The canonical wrapped form (WETH9 or its equivalent), lower case; null where FloFi has verified none. */ readonly wrapped: string | null };

/** Ether, the one coin several of these networks share. */
export const ETHER: EvmNativeCoin = Object.freeze({ symbol: 'ETH', name: 'Ether', decimals: 18, slip44: 60 });
/** BUILD-FLOFI-AVALANCHE-001: the coin of Avalanche C-Chain (SLIP-44 9005; 9000 is the X-Chain's). Ether's decimals, another coin. */
export const AVAX: EvmNativeCoin = Object.freeze({ symbol: 'AVAX', name: 'Avalanche', decimals: 18, slip44: 9005 });
const row = (chain: string, coin: EvmNativeCoin, wrapped: string | null = null): EvmNativeNetwork => Object.freeze({ chain, coin, wrapped });
/**
 * The wrapped addresses of the mainnets are the ones each network's SwapRouter02 reports as `WETH9()` (verified read-only; `scripts/verify-native-eth.mjs`). The test networks and
 * Optimism (named, never executed on) have none stated here.
 */
export const EVM_NATIVE_NETWORKS: readonly EvmNativeNetwork[] = Object.freeze([
  row('eip155:1', ETHER, '0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2'),
  row('eip155:8453', ETHER, '0x4200000000000000000000000000000000000006'),
  row('eip155:42161', ETHER, '0x82af49447d8a07e3bd95bd0d56f35241523fbab1'),
  row('eip155:4663', ETHER, '0x0bd7d308f8e1639fab988df18a8011f41eacad73'),
  row('eip155:10', ETHER), row('eip155:11155111', ETHER), row('eip155:84532', ETHER), row('eip155:421614', ETHER), row('eip155:46630', ETHER),
  ...whereAvalanche(row('eip155:43114', AVAX, '0xb31f66aa3c1e785363f0875a1b74e27b85fd66c7')),
]);
export function evmNativeNetwork(chain: string | null | undefined): EvmNativeNetwork | null { return EVM_NATIVE_NETWORKS.find(network => network.chain === chain) ?? null; }
/** The IR asset of a network's native coin. A chain without a registered coin is refused, never given ETH. */
export function evmNativeAsset(chain: string, code = 'EVM_NATIVE_ASSET_UNREGISTERED'): { chainId: string; nativeId: string; decimals: number } {
  const network = evmNativeNetwork(chain);
  if (!network) throw new Error(code);
  return { chainId: chain, nativeId: network.coin.symbol, decimals: network.coin.decimals };
}
/** Whether an asset is exactly the native coin of its own registered chain (id and decimals). */
export function isEvmNativeAsset(asset: { readonly chainId: string; readonly nativeId?: unknown; readonly decimals: number }): boolean {
  const coin = evmNativeNetwork(asset.chainId)?.coin;
  return coin !== undefined && asset.nativeId === coin.symbol && asset.decimals === coin.decimals;
}
