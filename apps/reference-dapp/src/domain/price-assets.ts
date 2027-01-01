// SPDX-License-Identifier: AGPL-3.0-only
import { ETHEREUM_BASE_ASSETS, EVM_NETWORKS, JUPITER_SOLANA_MAINNET, SOLANA_MAINNET_TOKENS } from '@defi-workflow-engine/action-registry';
import { ETHER, evmNativeNetwork, whereAvalanche } from '@defi-workflow-engine/workflow-contracts';
import { networkIdentity } from './network-registry.ts';

export type DisplayPriceAsset = 'ETH' | 'SOL' | 'USDC' | 'USDT' | 'AVAX';
/** AVAX only where the build registers Avalanche C-Chain, and only from a feed the deployment names. */
export const DISPLAY_PRICE_ASSETS: readonly DisplayPriceAsset[] = Object.freeze<DisplayPriceAsset[]>(['ETH', 'SOL', 'USDC', 'USDT', ...whereAvalanche('AVAX' as const)]);
const isDisplayPriceAsset = (value: string | null): value is DisplayPriceAsset => (DISPLAY_PRICE_ASSETS as readonly (string | null)[]).includes(value);
export const ETHEREUM_USDT = '0xdac17f958d2ee523a2206206994597c13d831ec7';
/** Issuer-canonical stablecoins. The same symbol at another address says nothing about the asset's value. */
export const CANONICAL_STABLECOINS: ReadonlyMap<string, { readonly asset: 'USDC' | 'USDT'; readonly decimals: number }> = new Map([
  ...EVM_NETWORKS.profiles.map(profile => profile.assets).flatMap(pinned => pinned.assets
    .filter(asset => asset.symbol === 'USDC' && asset.assetClass === 'STABLECOIN' && asset.address)
    .map(asset => [`${pinned.chain}:${asset.address!.toLowerCase()}`, { asset: 'USDC' as const, decimals: asset.decimals }] as const)),
  [`${ETHEREUM_BASE_ASSETS.chain}:${ETHEREUM_USDT}`, { asset: 'USDT', decimals: 6 }],
  [`${JUPITER_SOLANA_MAINNET.chain}:${SOLANA_MAINNET_TOKENS.USDC.mint}`, { asset: 'USDC', decimals: SOLANA_MAINNET_TOKENS.USDC.decimals }],
  [`${JUPITER_SOLANA_MAINNET.chain}:${SOLANA_MAINNET_TOKENS.USDT.mint}`, { asset: 'USDT', decimals: SOLANA_MAINNET_TOKENS.USDT.decimals }],
]);

export function canonicalStablecoin(chain: string, address: string, decimals: number): 'USDC' | 'USDT' | null {
  const known = CANONICAL_STABLECOINS.get(`${chain}:${chain.startsWith('eip155:') ? address.toLowerCase() : address}`);
  return known && known.decimals === decimals ? known.asset : null;
}

/** Whether an address is the canonical wrapped form of its network's own coin. */
const isWrappedNative = (chain: string, address: string): boolean => EVM_NETWORKS.of(chain)?.wrappedNative === address.toLowerCase();
/** Whether a chain's coin is ether itself, by its registered identity. A coin with the same decimals, or another one in the same place, is not. */
const paysInEther = (chain: string): boolean => evmNativeNetwork(chain)?.coin.slip44 === ETHER.slip44;

/** The issuer's asset behind an address, for the few identities FloFi holds on several networks (ether, its wrapped form, USDC and USDT); null for any other, a network's own coin included, which is then its own network's alone. */
export function issuerAsset(network: string, address: string | null): string | null {
  const chain = networkIdentity(network)?.chain;
  if (!chain) return null;
  if (address === null) return paysInEther(chain) ? 'ETH' : null;
  const key = address.startsWith('0x') ? address.toLowerCase() : address;
  return CANONICAL_STABLECOINS.get(`${chain}:${key}`)?.asset ?? (paysInEther(chain) && isWrappedNative(chain, key) ? 'WETH' : null);
}

/** Whether the same issuer's asset is one FloFi holds the address of on more than one EVM network: only then does a total across them mean more than one balance. */
export function onSeveralNetworks(network: string, address: string | null): boolean {
  const asset = network === 'solana' ? null : issuerAsset(network, address);
  return asset === 'ETH' || asset === 'WETH' || asset !== null && [...CANONICAL_STABLECOINS].filter(([key, known]) => key.startsWith('eip155:') && known.asset === asset).length > 1;
}
export function knownPriceDecimals(chain: string, address: string): number | undefined {
  if (chain === JUPITER_SOLANA_MAINNET.chain && address === SOLANA_MAINNET_TOKENS.SOL.mint) return 9;
  if (isWrappedNative(chain, address)) return EVM_NETWORKS.of(chain)!.native.decimals;
  return CANONICAL_STABLECOINS.get(`${chain}:${chain.startsWith('eip155:') ? address.toLowerCase() : address}`)?.decimals;
}

export function displayPriceAsset(ref: { chainId: string; decimals: number } & ({ address: string } | { nativeId: string })): DisplayPriceAsset | null {
  const address = 'address' in ref ? ref.address : null;
  const nativeId = 'nativeId' in ref ? ref.nativeId : null;
  // The network's own coin and its canonical wrapped form follow the feed its profile names; without one they have no price, whatever their symbol says.
  const profile = EVM_NETWORKS.of(ref.chainId);
  if (profile && ref.decimals === profile.native.decimals && (nativeId === profile.native.symbol || address !== null && isWrappedNative(profile.chain, address)))
    return isDisplayPriceAsset(profile.pricing.feed) ? profile.pricing.feed : null;
  if (ref.chainId === JUPITER_SOLANA_MAINNET.chain && ref.decimals === 9 && (nativeId === 'SOL' || address === SOLANA_MAINNET_TOKENS.SOL.mint)) return 'SOL';
  return address ? canonicalStablecoin(ref.chainId, address, ref.decimals) : null;
}
