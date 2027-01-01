// SPDX-License-Identifier: AGPL-3.0-only
/** BUILD-FLOFI-AVALANCHE-001: the app as it is built by default. Avalanche C-Chain is in no registry, menu, schema or flow, and no gate of it opens anything. */
import { describe, expect, it, vi } from 'vitest';
import { AAVE_V3_MARKETS, EVM_NETWORKS, executionCapabilityRegistry, TOKEN_LIST_NETWORKS } from '@defi-workflow-engine/action-registry';
import { AVALANCHE_REGISTERED, CATALOG_SWAP_CHAINS, createNativeTransferNode, UNIVERSAL_NETWORKS } from '@defi-workflow-engine/workflow-contracts';
import { flowMode, FLOWS, type FlowName } from '../backend/flows';
import { parseFeeds } from './automations/config';
import { inCoinOf } from './domain/coin-words';
import { cryptoNetworks, type CryptoAction } from './domain/crypto-action-picker';
import { networkIdentity, NETWORKS } from './domain/network-registry';
import { DISPLAY_PRICE_ASSETS } from './domain/price-assets';
import { CANVAS_BRIDGE_NETWORK_OPTIONS } from './domain/canvas-action-setup';
import { UNIVERSAL_CANVAS_LABEL } from './domain/universal-bridge-authoring';
import { NETWORK_IDS } from './engine/strategy-spec';
import { CATALOG_NETWORK_IDS } from './server/catalog-networks';
import { readinessProbes } from './server/readiness';
import { EVM_WALLET_NETWORKS } from './wallet/evm-networks';

// The default build, whatever the environment of the run registers.
vi.hoisted(() => { delete process.env.NEXT_PUBLIC_FLOFI_AVALANCHE; });

const CHAIN = 'eip155:43114';
describe('a build that does not register Avalanche', () => {
  it('has it nowhere', () => {
    expect(AVALANCHE_REGISTERED).toBe(false); expect(networkIdentity(CHAIN)).toBeNull(); expect(networkIdentity('avalanche')).toBeNull();
    const everything = JSON.stringify([EVM_NETWORKS.profiles.map(({ key, chain }) => [key, chain]), executionCapabilityRegistry, TOKEN_LIST_NETWORKS.map(({ pinned }) => pinned.chain), AAVE_V3_MARKETS.map(({ chain }) => chain), CATALOG_SWAP_CHAINS, UNIVERSAL_NETWORKS,
      NETWORKS, DISPLAY_PRICE_ASSETS, NETWORK_IDS, UNIVERSAL_CANVAS_LABEL, CANVAS_BRIDGE_NETWORK_OPTIONS, CATALOG_NETWORK_IDS, Object.keys(FLOWS), EVM_WALLET_NETWORKS, readinessProbes({}), (['transfer', 'swap', 'pool', 'supply', 'borrow', 'repay', 'withdraw'] as CryptoAction[]).map(action => cryptoNetworks(action, 'mainnet'))],
      (_key, value: unknown) => typeof value === 'bigint' ? value.toString() : value);
    expect(everything).not.toMatch(/avalanche|43114|AVAX/i); expect(everything.length).toBeGreaterThan(5_000);
  });
  it('opens nothing for its settings, and authors nothing there', () => {
    const env = { GRYLOO_AVALANCHE_MAINNET: 'live', GRYLOO_AVALANCHE_OWNER_EXECUTION: 'MAINNET_OWNER_APPROVED' };
    for (const flow of ['avalanche-swap', 'avalanche-mainnet-transfer', 'avalanche-aave'] as FlowName[]) expect(flowMode(flow, env)).toBe('off');
    expect(() => createNativeTransferNode('send', { chain: CHAIN, amount: '1', recipient: `0x${'11'.repeat(20)}` })).toThrow();
    expect(inCoinOf(CHAIN, 'ETH')).toBe('ETH');
    // Set ahead of the registration, its feed is left out and the others stay.
    expect(parseFeeds('ETH=0x71041dddad3595F9CEd3DcCFBe3D1F4b0a16Bb70,AVAX=0xE70f2D34Fd04046aaEC26a198A35dD8F2dF5cd92')).toEqual({ ETH: '0x71041dddad3595f9ced3dccfbe3d1f4b0a16bb70' });
  });
});
