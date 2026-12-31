// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-UNIVERSAL-NETWORK-ONBOARDING-001: an EVM network that does not exist, for tests only. Its coin is not ether and does not have 18 decimals, so shared code that still assumes
 * either gives a wrong answer here. It is also the example of a profile in `docs/engineering/NETWORK-ONBOARDING.md`. No product module may import this file (`network-onboarding.test.ts` checks it).
 */
import type { CanonicalAsset, createAssetCatalog as CreateAssetCatalog, EvmNetworkProfile } from '@defi-workflow-engine/action-registry';

const chain = 'eip155:990099', name = 'Synthetic Chain', wrapped = `0x${'ab'.repeat(20)}`, dollar = `0x${'cd'.repeat(20)}`;
const asset = (input: Pick<CanonicalAsset, 'id' | 'kind' | 'assetClass' | 'symbol' | 'name' | 'address' | 'decimals'>): CanonicalAsset =>
  ({ chain, chainId: 990099, network: name, logoUrl: null, source: { provider: 'test', url: 'https://docs.synthetic.example/network', officialId: null }, stock: null, ...input });
export const SYNTHETIC_DOLLAR = dollar;
/** `createAssetCatalog` is the caller's: a test that puts this profile in the registry replaces the module it comes from. */
export const syntheticNetwork = (createAssetCatalog: typeof CreateAssetCatalog): EvmNetworkProfile => ({
  key: 'synthetic', name, aliases: ['Synthetic Mainnet'], chain, chainId: 990099, chainHex: '0xf1b93', environment: 'MAINNET',
  native: { symbol: 'SYN', name: 'Synthetic', decimals: 12, slip44: 990099 }, wrappedNative: wrapped,
  pricing: { feed: null, coinGecko: { platform: 'synthetic', native: 'synthetic' } },
  rpc: { endpoint: 'https://rpc.synthetic.example', configuration: 'SYNTHETIC', alchemy: null },
  explorer: 'https://explorer.synthetic.example', officialSource: 'https://docs.synthetic.example/network',
  fees: { model: 'L1', reserve: 5_000_000_000n }, confirmations: 12,
  assets: createAssetCatalog({ chain, network: name, provenance: [], assets: [
    asset({ id: `${chain}/slip44:990099`, kind: 'NATIVE', assetClass: 'NATIVE', symbol: 'SYN', name: 'Synthetic', address: null, decimals: 12 }),
    asset({ id: `${chain}/erc20:${wrapped}`, kind: 'ERC20', assetClass: 'WRAPPED_NATIVE', symbol: 'WSYN', name: 'Wrapped Synthetic', address: wrapped, decimals: 12 }),
    asset({ id: `${chain}/erc20:${dollar}`, kind: 'ERC20', assetClass: 'TOKEN', symbol: 'USDC', name: 'Not a registered dollar', address: dollar, decimals: 6 })] }),
});
