// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-AVALANCHE-001: Avalanche C-Chain on the shared catalog runtime. Real funds, off by default: GRYLOO_AVALANCHE_MAINNET=live turns on reads, Simulate and Review, and
 * GRYLOO_AVALANCHE_OWNER_EXECUTION=MAINNET_OWNER_APPROVED also lets the owner sign. Neither is set here, and neither does anything where the network is not registered.
 */
import { AVALANCHE_TOKEN_LIST, EVM_NETWORKS, parseAvalancheTokenList } from '@defi-workflow-engine/action-registry';
import { createEvmCatalogRuntime, EVM_CATALOG_RPC_METHODS } from './evm-catalog-runtime.ts';

/** Only for a build that registers the network (`AVALANCHE_REGISTERED`): without its profile there is nothing to read. */
export const avalancheRuntime = () => createEvmCatalogRuntime(EVM_NETWORKS.named('avalanche')!, { tokenList: AVALANCHE_TOKEN_LIST, parse: parseAvalancheTokenList, userAgent: 'FloFi/BUILD-FLOFI-AVALANCHE-001 asset catalog' });
/** Without `eth_simulateV1`, which its nodes do not have. */
export const AVALANCHE_MAINNET_RPC_METHODS = EVM_CATALOG_RPC_METHODS;
