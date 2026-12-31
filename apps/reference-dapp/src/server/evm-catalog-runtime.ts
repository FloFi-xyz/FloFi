// SPDX-License-Identifier: AGPL-3.0-only
import type { AssetCatalog, EvmNetworkProfile } from '@defi-workflow-engine/action-registry';
import { chainBoundRpc, createBaseSepoliaReadRpc, createCatalogQuoteReadRpc, createCatalogReviewReadRpc, pacedReadRpc, readPacingFor } from './public-testnet-rpc.ts';
import { hostedHarnessOff } from './deployment.ts';
import { logScanRpc } from './log-scan-rpc.ts';
import { createOfficialCatalogLoader, type RegistryFetch } from './network-catalog.ts';
import type { CatalogSwapRuntime, Rpc } from './public-testnet-service.ts';

type Env = Readonly<Record<string, string | undefined>>;
export type EvmCatalogMode = 'live' | 'harness' | 'off';
export type CatalogRpcPurpose = 'QUOTE' | 'EXECUTION' | 'REVIEW';
export const EVM_CATALOG_RPC_METHODS = Object.freeze(['eth_chainId', 'eth_blockNumber', 'eth_getBlockByNumber', 'eth_getCode', 'eth_call',
  'eth_getStorageAt', 'eth_getBalance', 'eth_getTransactionCount', 'eth_estimateGas', 'eth_gasPrice', 'eth_maxPriorityFeePerGas',
  'eth_getTransactionReceipt', 'eth_getTransactionByHash', 'eth_getLogs']);
/**
 * Profile-bound reads, catalog and gates of one EVM mainnet. No signer or submission port. The network says who it is and where it is read; `source` is what only its adapter knows:
 * the official token list, its parser, and a loopback harness where one exists. Nothing here switches the network on: both gates are the deployment's and default to off.
 */
export function createEvmCatalogRuntime(network: Pick<EvmNetworkProfile, 'chain' | 'chainId' | 'rpc'>, source: { tokenList: { url: string; maximumBytes: number };
  parse: (text: string, fetchedAt: string) => AssetCatalog; userAgent: string; harness?: { rpc: string; tokenList: string } }) {
  const profile = { ...source, chain: network.chain, chainId: network.chainId, rpc: network.rpc.endpoint, prefix: network.rpc.configuration };
  const envPrefix = `GRYLOO_${profile.prefix}`;
  const mode = (env: Env): EvmCatalogMode => profile.harness && env[`${envPrefix}_MAINNET_HARNESS`] === 'MOCKED_LOOPBACK_ONLY' ? 'harness'
    : env[`${envPrefix}_MAINNET`] === 'live' ? 'live' : 'off';
  const ownerExecutionEnabled = (m: EvmCatalogMode, env: Env) => Boolean(m === 'harness' && profile.harness) ||
    (m === 'live' && env[`${envPrefix}_OWNER_EXECUTION`] === 'MAINNET_OWNER_APPROVED');
  function rpcUrl(override: string | undefined): string {
    if (!override) return profile.rpc;
    let url: URL;
    try { url = new URL(override); } catch { throw new Error(`${profile.prefix}_RPC_CONFIGURATION_INVALID`); }
    if (url.protocol !== 'https:' || url.username || url.password || url.hash) throw new Error(`${profile.prefix}_RPC_CONFIGURATION_INVALID`);
    return url.href;
  }
  /** The one endpoint of a mode: the deployment's override or the public one, or the harness's own. */
  const endpoint = (m: 'live' | 'harness', env: Env): string => {
    if (m === 'live') return rpcUrl(env[`${envPrefix}_RPC_URL`]);
    if (!profile.harness) throw new Error(`${profile.prefix}_MAINNET_NOT_ENABLED`);
    return profile.harness.rpc;
  };
  // `REVIEW` (BUILD-FLOFI-PERFORMANCE-AND-ENGINEERING-OPTIMIZATION-002): the same reads as `EXECUTION`, with the state reads a Review asks
  // together sharing one paced envelope (`createCatalogReviewReadRpc`). The harness transport is unpaced and unchanged.
  const rpc = (m: 'live' | 'harness', env: Env, methods: readonly string[] = EVM_CATALOG_RPC_METHODS, purpose: CatalogRpcPurpose = 'EXECUTION'): Rpc => {
    const override = env[`${envPrefix}_RPC_URL`], url = endpoint(m, env);
    const pacing = readPacingFor(env, Boolean(override));
    if (m === 'live' && purpose === 'QUOTE') return createCatalogQuoteReadRpc(url, profile.chainId, pacing);
    const read = m === 'live' && purpose === 'REVIEW' ? createCatalogReviewReadRpc(url, profile.chainId, pacing, methods)
      : chainBoundRpc(m === 'harness' ? createBaseSepoliaReadRpc(url, methods) : pacedReadRpc(createBaseSepoliaReadRpc(url, methods), pacing), profile.chainId);
    // BUILD-FLOFI-EXECUTION-RECONCILIATION-003 (P03): log reads (duplicate and refusal checks) also ask the chain's other configured endpoints.
    return m === 'live' && methods.includes('eth_getLogs') ? logScanRpc(read, profile.chainId, url, env) : read;
  };
  function createCatalogLoader(options: { mode: 'live' | 'harness'; fetcher?: RegistryFetch; now?: () => Date; ttlMs?: number }) {
    if (options.mode === 'harness' && !profile.harness) throw new Error(`${profile.prefix}_MAINNET_NOT_ENABLED`);
    return createOfficialCatalogLoader({ chain: profile.chain, url: options.mode === 'harness' ? profile.harness!.tokenList : profile.tokenList.url,
      maximumBytes: profile.tokenList.maximumBytes, userAgent: profile.userAgent, unavailableCode: `${profile.prefix}_TOKEN_LIST_UNAVAILABLE`,
      parse: profile.parse }, { ...options, ttlMs: options.ttlMs ?? 300_000 });
  }
  const loaders = new Map<'live' | 'harness', (chain: string) => Promise<AssetCatalog>>();
  function catalogFor(m: 'live' | 'harness') {
    let loader = loaders.get(m);
    if (!loader) { loader = createCatalogLoader({ mode: m }); loaders.set(m, loader); }
    return loader;
  }
  const swapRuntime = (m: 'live' | 'harness', env: Env, load: (chain: string) => Promise<AssetCatalog>): CatalogSwapRuntime =>
    ({ catalogFor: load, provenance: m === 'harness' ? 'MOCKED' : 'PUBLIC_MAINNET', executionEnabled: ownerExecutionEnabled(m, env),
      // BUILD-FLOFI-EXECUTION-PERFORMANCE-001: `GRYLOO_DEPLOYMENT_FACT_CACHE=off` re-verifies every immutable deployment fact on every quote.
      ...env.GRYLOO_DEPLOYMENT_FACT_CACHE === 'off' ? { deploymentFacts: null } : {} });
  async function authoringCatalog(deploymentMode: EvmCatalogMode | null, env: Env = process.env) {
    const m = hostedHarnessOff(deploymentMode ?? mode(env), env);
    if (m === 'off') throw new Error(`${profile.prefix}_MAINNET_NOT_ENABLED`);
    return catalogFor(m)(profile.chain);
  }
  return { mode, ownerExecutionEnabled, rpcUrl, endpoint, rpc, createCatalogLoader, catalogFor, swapRuntime, authoringCatalog };
}
