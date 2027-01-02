// SPDX-License-Identifier: Apache-2.0
/**
 * BUILD-FLOFI-UNIVERSAL-NETWORK-ONBOARDING-001: the profile registry. The four current networks are written out here by hand: a refactor that moves one of these facts fails against
 * a literal, not against itself. The synthetic network exists only in tests.
 */
import { describe, expect, it } from 'vitest';
import { createAssetCatalog, createEvmNetworkRegistry, defineEvmNetworkProfile, EVM_NETWORK_KEYS, EVM_NETWORKS, executionCapabilityRegistry, networkCapabilities, networkExecutes,
  type EvmNetworkProfile } from '../src/index.js';
import { whereAvalanche } from '@defi-workflow-engine/workflow-contracts';

const chain = 'eip155:990099', wrapped = `0x${'ab'.repeat(20)}`;
const asset = (input: object) => ({ chain, chainId: 990099, network: 'Synthetic Chain', stock: null, logoUrl: null, source: { provider: 'test', url: 'https://docs.synthetic.example', officialId: null }, ...input });
const assets = createAssetCatalog({ chain, network: 'Synthetic Chain', provenance: [], assets: [
  asset({ id: `${chain}/slip44:990099`, kind: 'NATIVE', assetClass: 'NATIVE', symbol: 'SYN', name: 'Synthetic', address: null, decimals: 12 }),
  asset({ id: `${chain}/erc20:${wrapped}`, kind: 'ERC20', assetClass: 'WRAPPED_NATIVE', symbol: 'WSYN', name: 'Wrapped Synthetic', address: wrapped, decimals: 12 })] as never });
const synthetic: EvmNetworkProfile = { key: 'synthetic', name: 'Synthetic Chain', aliases: ['Synthetic Mainnet'], chain, chainId: 990099, chainHex: '0xf1b93', environment: 'MAINNET',
  native: { symbol: 'SYN', name: 'Synthetic', decimals: 12, slip44: 990099 }, wrappedNative: wrapped, pricing: { feed: null, coinGecko: null },
  rpc: { endpoint: 'https://rpc.synthetic.example', configuration: 'SYNTHETIC', alchemy: null }, explorer: 'https://explorer.synthetic.example', officialSource: 'https://docs.synthetic.example',
  fees: { model: 'L1', reserve: null }, confirmations: 12, assets };

describe('the profiles of the current networks', () => {
  it('are exactly what the product had before, written out', () => {
    expect(EVM_NETWORK_KEYS).toEqual(['ethereum', 'base', 'arbitrum-one', 'robinhood', ...whereAvalanche('avalanche')]);
    // Avalanche's own profile is written out in `avalanche-network.test.ts`.
    expect(EVM_NETWORKS.profiles.filter(({ key }) => key !== 'avalanche').map(({ key, name, chain, chainHex, native, wrappedNative, pricing, rpc, explorer, fees, confirmations }) =>
      [key, name, chain, chainHex, native.symbol, native.decimals, native.slip44, wrappedNative, pricing.feed, pricing.coinGecko, rpc.configuration, rpc.alchemy, rpc.endpoint, explorer, fees.model, fees.reserve, confirmations])).toEqual([
      ['ethereum', 'Ethereum', 'eip155:1', '0x1', 'ETH', 18, 60, '0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2', 'ETH', { platform: 'ethereum', native: 'ethereum' }, 'ETHEREUM', 'eth-mainnet',
        'https://ethereum-rpc.publicnode.com', 'https://etherscan.io', 'L1', 10_000_000_000_000_000n, 3],
      ['base', 'Base', 'eip155:8453', '0x2105', 'ETH', 18, 60, '0x4200000000000000000000000000000000000006', 'ETH', { platform: 'base', native: 'ethereum' }, 'BASE', 'base-mainnet',
        'https://mainnet.base.org', 'https://basescan.org', 'OP_STACK', 500_000_000_000_000n, 2],
      ['arbitrum-one', 'Arbitrum One', 'eip155:42161', '0xa4b1', 'ETH', 18, 60, '0x82af49447d8a07e3bd95bd0d56f35241523fbab1', 'ETH', { platform: 'arbitrum-one', native: 'ethereum' }, 'ARBITRUM', 'arb-mainnet',
        'https://arb1.arbitrum.io/rpc', 'https://arbiscan.io/', 'NITRO', 500_000_000_000_000n, 2],
      ['robinhood', 'Robinhood Chain', 'eip155:4663', '0x1237', 'ETH', 18, 60, '0x0bd7d308f8e1639fab988df18a8011f41eacad73', 'ETH', { platform: 'robinhood', native: 'ethereum' }, 'ROBINHOOD', null,
        'https://rpc.mainnet.chain.robinhood.com', 'https://robinhoodchain.blockscout.com', 'NITRO', 500_000_000_000_000n, 2]]);
  });
  it('are found by chain, chain id or key, and nothing else is', () => {
    expect(EVM_NETWORKS.of('eip155:8453')).toBe(EVM_NETWORKS.of(8453)); expect(EVM_NETWORKS.named('base')).toBe(EVM_NETWORKS.of(8453));
    for (const value of ['base', '8453', 'eip155:84532', 'eip155:10', 0, null, undefined]) expect(EVM_NETWORKS.of(value)).toBeNull();
    expect(EVM_NETWORKS.named('synthetic')).toBeNull();
  });
});

describe('a new profile', () => {
  it('is checked whole and frozen', () => {
    const profile = defineEvmNetworkProfile(synthetic);
    expect(profile.native).toEqual({ symbol: 'SYN', name: 'Synthetic', decimals: 12, slip44: 990099 });
    expect(Object.isFrozen(profile) && Object.isFrozen(profile.rpc) && Object.isFrozen(profile.fees)).toBe(true);
    expect(createEvmNetworkRegistry([...EVM_NETWORKS.profiles, synthetic]).of(990099)?.name).toBe('Synthetic Chain');
  });
  it.each([
    ['chain', { chain: 'eip155:1' }], ['chainHex', { chainHex: '0x1' }], ['environment', { environment: 'TESTNET' }], ['key', { key: 'Synthetic' }], ['confirmations', { confirmations: 0 }],
    ['native', { native: { ...synthetic.native, decimals: 1.5 } }], ['assets', { native: { ...synthetic.native, decimals: 18 } }], ['assets', { native: { ...synthetic.native, symbol: 'ETH' } }],
    ['wrappedNative', { wrappedNative: `0x${'cd'.repeat(20)}` }], ['wrappedNative', { wrappedNative: null }], ['fees', { fees: { model: 'L1', reserve: 0n } }], ['fees', { fees: { model: 'OTHER', reserve: null } }],
    ['rpc', { rpc: { ...synthetic.rpc, endpoint: 'http://rpc.synthetic.example' } }], ['rpc', { rpc: { ...synthetic.rpc, endpoint: Object.assign(new URL('https://rpc.synthetic.example'), { username: 'user', password: 'x' }).href } }],
    ['rpc', { rpc: { ...synthetic.rpc, endpoint: 'https://rpc.synthetic.example/?key=1' } }], ['rpc', { rpc: { ...synthetic.rpc, endpoint: `https://rpc.synthetic.example/v2/${'a1'.repeat(16)}` } }],
    ...['https://10.0.0.5', 'https://localhost', 'https://node.internal', 'https://rpc.synthetic.example:8545', `https://${'a1'.repeat(10)}.rpc.synthetic.example`, 'https://rpc.synthetic.example/abcdefghij.klmnopqrst.uvwxyz',
      `https://rpc.synthetic.example/${'abcdef'.repeat(5)}`].map(endpoint => ['rpc', { rpc: { ...synthetic.rpc, endpoint } }] as const),
    ['rpc', { rpc: { ...synthetic.rpc, apiKey: 'x' } }], ['execution', { execution: true }],
  ] as const)('is refused by the name of the field that is wrong: %s', (field, change) => {
    expect(() => defineEvmNetworkProfile({ ...synthetic, ...change } as EvmNetworkProfile)).toThrow(`EVM_NETWORK_PROFILE_INVALID:${field}`);
  });
  it('cannot take the place of another, nor give one symbol to two coins', () => {
    const add = (change: Partial<EvmNetworkProfile>) => () => createEvmNetworkRegistry([synthetic, { ...synthetic, ...change }]);
    expect(add({})).toThrow('EVM_NETWORK_REGISTRY_DUPLICATE:key'); expect(add({ key: 'other' })).toThrow('EVM_NETWORK_REGISTRY_DUPLICATE:chain');
    const second = 'eip155:990100', other = createAssetCatalog({ chain: second, network: 'Other Chain', provenance: [], assets: [{ ...assets.assets[0]!, id: `${second}/slip44:7`, chain: second, chainId: 990100, network: 'Other Chain' }] as never });
    expect(() => createEvmNetworkRegistry([synthetic, { ...synthetic, key: 'other', name: 'Other Chain', aliases: [], chain: second, chainId: 990100, chainHex: '0xf1b94', native: { ...synthetic.native, slip44: 7 },
      wrappedNative: null, rpc: { ...synthetic.rpc, configuration: 'OTHER' }, assets: other }])).toThrow('EVM_NETWORK_REGISTRY_DUPLICATE:native');
  });
});

describe('what a network can run', () => {
  it('is only its certified rows: a registered network without one runs nothing', () => {
    expect(networkCapabilities(chain)).toEqual([]);
    for (const actionType of new Set(executionCapabilityRegistry.map(row => row.actionType))) expect(networkExecutes(chain, actionType)).toBe(false);
  });
  it('reads the registry by exact chain and environment, for every current network', () => {
    for (const { chain } of EVM_NETWORKS.profiles) {
      const rows = executionCapabilityRegistry.filter(row => row.chainId === chain && row.environment === 'MAINNET');
      expect(rows.length).toBeGreaterThan(0); expect(networkCapabilities(chain)).toEqual(rows);
      for (const row of rows) expect(networkExecutes(chain, row.actionType, row.adapterId)).toBe(rows.some(other => other.actionType === row.actionType && other.adapterId === row.adapterId && other.capabilities.EXECUTE));
    }
    expect(networkExecutes('eip155:8453', executionCapabilityRegistry[0]!.actionType, 'an-adapter-nobody-certified')).toBe(false);
  });
});
