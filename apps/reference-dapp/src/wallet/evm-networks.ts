// SPDX-License-Identifier: AGPL-3.0-only
/**
 * The EVM networks the single shared injected wallet recognizes. A network is a switch target
 * only where a Gryloo flow may ask the owner to move there, and is added to the wallet only from
 * official parameters after the wallet reports it unknown (EIP-1193 code 4902). Switching never
 * signs, sends or retries a transaction.
 */
import { avalancheAddChainParameters, AVALANCHE_C_CHAIN, ARBITRUM_ONE, ETHEREUM_MAINNET, ETHEREUM_SEPOLIA, ROBINHOOD_CHAIN_MAINNET, ROBINHOOD_CHAIN_TESTNET, baseAddChainParameters, ethereumAddChainParameters, ethereumSepoliaAddChainParameters,
  robinhoodAddChainParameters } from '@defi-workflow-engine/action-registry';
import { whereAvalanche } from '@defi-workflow-engine/workflow-contracts';

export type AddChainParameters = { readonly chainId: string; readonly chainName: string;
  readonly nativeCurrency: { readonly name: string; readonly symbol: string; readonly decimals: number };
  readonly rpcUrls: readonly string[]; readonly blockExplorerUrls: readonly string[] };
export type EvmWalletNetwork = { readonly hex: string; readonly chain: string; readonly label: string;
  readonly environment: 'testnet' | 'mainnet'; readonly switchable: boolean; readonly add: AddChainParameters | null };
type Provider = { request(input: { method: string; params?: unknown[] }): Promise<unknown> };

export const EVM_WALLET_NETWORKS: readonly EvmWalletNetwork[] = Object.freeze(([
  // BUILD-BASE-001: a first-class mainnet; added only from the official network record after the wallet reports 4902.
  { hex: '0x2105', chain: 'eip155:8453', label: 'Base (8453)', environment: 'mainnet', switchable: true, add: baseAddChainParameters() },
  { hex: ARBITRUM_ONE.chainHex, chain: ARBITRUM_ONE.chain, label: 'Arbitrum (42161)', environment: 'mainnet', switchable: true, add: null },
  { hex: '0x14a34', chain: 'eip155:84532', label: 'Base Sepolia', environment: 'testnet', switchable: true, add: { chainId: '0x14a34',
    chainName: 'Base Sepolia', nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
    rpcUrls: ['https://sepolia.base.org'], blockExplorerUrls: ['https://sepolia.basescan.org'] } },
  { hex: '0x66eee', chain: 'eip155:421614', label: 'Arbitrum Sepolia', environment: 'testnet', switchable: false, add: null },
  { hex: ROBINHOOD_CHAIN_TESTNET.chainHex, chain: ROBINHOOD_CHAIN_TESTNET.chain, label: 'Robinhood Chain Testnet (46630)',
    environment: 'testnet', switchable: true, add: robinhoodAddChainParameters(ROBINHOOD_CHAIN_TESTNET) },
  // BUILD-ETHEREUM-001: a public testnet; added only from the official network record after the wallet reports 4902.
  { hex: ETHEREUM_SEPOLIA.chainHex, chain: ETHEREUM_SEPOLIA.chain, label: 'Ethereum Sepolia (11155111)', environment: 'testnet', switchable: true,
    add: ethereumSepoliaAddChainParameters() },
  // BUILD-RH-002: a first-class mainnet. A switch target; added only from the official network record after the wallet reports 4902.
  { hex: ROBINHOOD_CHAIN_MAINNET.chainHex, chain: ROBINHOOD_CHAIN_MAINNET.chain, label: 'Robinhood Chain (4663)',
    environment: 'mainnet', switchable: true, add: robinhoodAddChainParameters(ROBINHOOD_CHAIN_MAINNET) },
  // Mainnet and Sepolia remain separate explicit switch targets. Switching never signs or submits. BUILD-FLOFI-PRODUCT-FIX-005 (P05): the public
  // product is mainnet-only, so the mainnet's label is its canonical name ("Ethereum"), as Base's and Arbitrum's are; the chain stays eip155:1.
  { hex: ETHEREUM_MAINNET.chainHex, chain: ETHEREUM_MAINNET.chain, label: 'Ethereum (1)', environment: 'mainnet', switchable: true, add: ethereumAddChainParameters() },
  // BUILD-FLOFI-AVALANCHE-001: any injected wallet, added only from the official record after it reports 4902. Only where the build registers the network.
  ...whereAvalanche({ hex: AVALANCHE_C_CHAIN.chainHex, chain: AVALANCHE_C_CHAIN.chain, label: 'Avalanche (43114)', environment: 'mainnet' as const, switchable: true, add: avalancheAddChainParameters() }),
] satisfies EvmWalletNetwork[]).map(network => Object.freeze(network)));

export function walletNetwork(hex: string | null | undefined): EvmWalletNetwork | null {
  if (typeof hex !== 'string') return null;
  const value = hex.toLowerCase();
  return EVM_WALLET_NETWORKS.find(network => network.hex === value) ?? null;
}
/** The CAIP-2 reference of the wallet's reported chain, or null when the chain is not recognized. */
export function walletChainRef(hex: string | null | undefined): string | null { return walletNetwork(hex)?.chain ?? null; }
export function walletChainLabel(hex: string | null | undefined): string {
  if (!hex) return 'Unknown';
  return walletNetwork(hex)?.label ?? `Other chain (${hex})`;
}

/**
 * Asks the wallet to switch, adds the network from official parameters only on 4902, switches
 * again, and requires the wallet to report the target chain afterwards. Any other failure throws.
 */
export async function switchWalletNetwork(provider: Provider, hex: string): Promise<void> {
  const target = walletNetwork(hex);
  if (!target || !target.switchable) throw new Error('WALLET_NETWORK_NOT_SWITCHABLE');
  try { await provider.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: target.hex }] }); }
  catch (cause) {
    if (!target.add || !cause || typeof cause !== 'object' || !('code' in cause) || cause.code !== 4902) throw cause;
    await provider.request({ method: 'wallet_addEthereumChain', params: [{ ...target.add,
      rpcUrls: [...target.add.rpcUrls], blockExplorerUrls: [...target.add.blockExplorerUrls] }] });
    await provider.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: target.hex }] });
  }
  const actual = await provider.request({ method: 'eth_chainId' });
  if (typeof actual !== 'string' || actual.toLowerCase() !== target.hex) throw new Error('WALLET_DID_NOT_SWITCH');
}
