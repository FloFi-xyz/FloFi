// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-BASE-001: the catalog-network runtime registry, shared by the cloud flows (`backend/flows.ts`) and the in-process server
 * actions. A catalog network is a mainnet (real funds) whose assets come from a validated official catalog: Robinhood Chain
 * (BUILD-RH-002, the Stock Token registry) and Base (the Uniswap Labs Default Token List). Each record binds, once, what every
 * capability of that network needs — its gates, chain-bound read client, catalog loader, run namespaces, journal and cloud flow
 * names — so no flow or action branches per network. Nothing here signs, sends or holds a key.
 *
 * BUILD-FLOFI-UNIVERSAL-NETWORK-ONBOARDING-001: who the network is comes from its profile (`EVM_NETWORKS`), so a row holds only its adapter: its runtime, run namespaces and flows. A row
 * makes the network readable where the deployment's gate says so. It adds no action: those are the certified rows of the execution capability registry.
 */
import { EVM_NETWORKS, type AssetCatalog, type EvmNetworkKey } from '@defi-workflow-engine/action-registry';
import { AVALANCHE_REGISTERED } from '@defi-workflow-engine/workflow-contracts';
import { avalancheRuntime, AVALANCHE_MAINNET_RPC_METHODS } from './avalanche-mainnet.ts';
import type { CatalogSwapRuntime, Rpc } from './public-testnet-service.ts';
import { robinhoodRuntime, robinhoodSwapRuntime, ROBINHOOD_LIQUIDITY_RPC_METHODS, ROBINHOOD_MAINNET_RPC_METHODS } from './robinhood-mainnet.ts';
import { baseRuntime, baseSwapRuntime, BASE_LIQUIDITY_RPC_METHODS, BASE_MAINNET_RPC_METHODS } from './base-mainnet.ts';
import { arbitrumRuntime, arbitrumSwapRuntime, ARBITRUM_LIQUIDITY_RPC_METHODS, ARBITRUM_MAINNET_RPC_METHODS } from './arbitrum-mainnet.ts';
import { ethereumRuntime, ethereumSwapRuntime, ETHEREUM_LIQUIDITY_RPC_METHODS, ETHEREUM_MAINNET_RPC_METHODS } from './ethereum-mainnet.ts';

type Env = Readonly<Record<string, string | undefined>>;
export type CatalogNetworkId = EvmNetworkKey;
/** The name a network's cloud flows start with. */
type FlowPrefix = 'robinhood' | 'base' | 'arbitrum' | 'ethereum' | 'avalanche';
export type CatalogNetworkMode = 'live' | 'harness' | 'off';
export type CatalogNetworkRuntime = {
  readonly id: CatalogNetworkId; readonly name: string; readonly chain: string; readonly chainId: number;
  /** The deployment gate (`GRYLOO_<NETWORK>_MAINNET=live`; the loopback MOCKED harness always wins). */
  readonly mode: (env: Env) => CatalogNetworkMode;
  /** The deployment-wide real-funds owner-execution opt-in (`GRYLOO_<NETWORK>_OWNER_EXECUTION=MAINNET_OWNER_APPROVED`). */
  readonly ownerExecutionEnabled: (mode: CatalogNetworkMode, env: Env) => boolean;
  /** The chain-bound read client (allowlisted read methods only). */
  readonly rpc: (mode: 'live' | 'harness', env: Env, methods?: readonly string[], purpose?: 'QUOTE' | 'EXECUTION' | 'REVIEW') => Rpc;
  /** The endpoint of a mode, as configured. A mode the network does not have is refused. */ readonly endpoint: (mode: 'live' | 'harness', env: Env) => string;
  readonly rpcMethods: readonly string[]; readonly liquidityRpcMethods: readonly string[];
  /** The process-wide validated official catalog of a mode (fails closed; never a recorded copy). */
  readonly catalogFor: (mode: 'live' | 'harness') => (chain: string) => Promise<AssetCatalog>;
  /** The official catalog for authoring outside the browser, where the deployment enables the network (`null`: the local gates decide). */
  readonly authoringCatalog: (mode: CatalogNetworkMode | null, env?: Env) => Promise<AssetCatalog>;
  readonly swapRuntime: (mode: 'live' | 'harness', env: Env, catalogFor: (chain: string) => Promise<AssetCatalog>) => CatalogSwapRuntime;
  /** Closed codes: the network is off here; its journal is not configured; its official catalog cannot be read. */
  readonly disabledCode: string; readonly storageCode: string; readonly catalogUnavailableCode: string;
  /** The local journal root of the in-process actions (each capability has its own subdirectory). */
  readonly journalEnv: string;
  /** Run namespaces; `lending` is null where the network has no Aave profile, and `liquidity` where it has no certified liquidity. */
  readonly prefixes: { readonly swap: 'rhs' | 'bas' | 'ars' | 'ets' | 'avs'; readonly transfer: 'rht' | 'bat' | 'art' | 'ett' | 'avt'; readonly liquidity: 'rhlp' | 'balp' | 'arlp' | 'etlp' | null; readonly lending: 'baave' | 'araave' | 'etaave' | 'avaave' | null };
  /** Cloud flow names of each capability. */
  readonly flows: { readonly swap: `${FlowPrefix}-swap`; readonly transfer: `${FlowPrefix}-mainnet-transfer`; readonly liquidity: `${Exclude<FlowPrefix, 'avalanche'>}-liquidity` | null;
    readonly lending: `${Exclude<FlowPrefix, 'robinhood'>}-aave` | null };
};
/** What one network's adapter brings. Its gates' names, codes and journal follow from the configuration name of its profile. */
type Adapter = { readonly runtime: Pick<CatalogNetworkRuntime, 'mode' | 'ownerExecutionEnabled' | 'rpc' | 'endpoint' | 'catalogFor' | 'authoringCatalog'>;
  /** The module's own export, not the runtime's copy: the suites replace that export to give a chain double the pins of its synthetic contracts. */ readonly swapRuntime: CatalogNetworkRuntime['swapRuntime']; readonly methods: readonly string[]; readonly liquidityMethods: readonly string[];
  readonly prefixes: CatalogNetworkRuntime['prefixes']; readonly flow: FlowPrefix; readonly lending: CatalogNetworkRuntime['flows']['lending']; /** When its catalog is not a token list. */ readonly catalogUnavailableCode?: string };
function catalogNetwork(id: CatalogNetworkId, { runtime, swapRuntime, methods, liquidityMethods, prefixes, flow, lending, catalogUnavailableCode }: Adapter): CatalogNetworkRuntime {
  const { name, chain, chainId, rpc: { configuration } } = EVM_NETWORKS.named(id)!;
  return Object.freeze({ id, name, chain, chainId, mode: runtime.mode, ownerExecutionEnabled: runtime.ownerExecutionEnabled, rpc: runtime.rpc, endpoint: runtime.endpoint,
    rpcMethods: methods, liquidityRpcMethods: liquidityMethods, catalogFor: runtime.catalogFor, authoringCatalog: runtime.authoringCatalog, swapRuntime,
    disabledCode: `${configuration}_MAINNET_NOT_ENABLED`, storageCode: `${configuration}_STORAGE_NOT_CONFIGURED`, catalogUnavailableCode: catalogUnavailableCode ?? `${configuration}_TOKEN_LIST_UNAVAILABLE`,
    journalEnv: `GRYLOO_${configuration}_JOURNAL`, prefixes: Object.freeze(prefixes), flows: Object.freeze({ swap: `${flow}-swap`, transfer: `${flow}-mainnet-transfer`, liquidity: flow === 'avalanche' ? null : `${flow}-liquidity`, lending }) });
}

export const CATALOG_NETWORKS: Readonly<Record<CatalogNetworkId, CatalogNetworkRuntime>> = Object.freeze({
  robinhood: catalogNetwork('robinhood', { runtime: robinhoodRuntime, swapRuntime: robinhoodSwapRuntime, methods: ROBINHOOD_MAINNET_RPC_METHODS, liquidityMethods: ROBINHOOD_LIQUIDITY_RPC_METHODS,
    prefixes: { swap: 'rhs', transfer: 'rht', liquidity: 'rhlp', lending: null }, flow: 'robinhood', lending: null, catalogUnavailableCode: 'STOCK_REGISTRY_UNAVAILABLE' }),
  base: catalogNetwork('base', { runtime: baseRuntime, swapRuntime: baseSwapRuntime, methods: BASE_MAINNET_RPC_METHODS, liquidityMethods: BASE_LIQUIDITY_RPC_METHODS,
    prefixes: { swap: 'bas', transfer: 'bat', liquidity: 'balp', lending: 'baave' }, flow: 'base', lending: 'base-aave' }),
  'arbitrum-one': catalogNetwork('arbitrum-one', { runtime: arbitrumRuntime, swapRuntime: arbitrumSwapRuntime, methods: ARBITRUM_MAINNET_RPC_METHODS, liquidityMethods: ARBITRUM_LIQUIDITY_RPC_METHODS,
    prefixes: { swap: 'ars', transfer: 'art', liquidity: 'arlp', lending: 'araave' }, flow: 'arbitrum', lending: 'arbitrum-aave' }),
  ethereum: catalogNetwork('ethereum', { runtime: ethereumRuntime, swapRuntime: ethereumSwapRuntime, methods: ETHEREUM_MAINNET_RPC_METHODS, liquidityMethods: ETHEREUM_LIQUIDITY_RPC_METHODS,
    prefixes: { swap: 'ets', transfer: 'ett', liquidity: 'etlp', lending: 'etaave' }, flow: 'ethereum', lending: 'ethereum-aave' }),
  // BUILD-FLOFI-AVALANCHE-001: absent unless the build registers the network, so the record has it only then.
  ...(AVALANCHE_REGISTERED ? { avalanche: avalancheNetwork() } : {}) as { avalanche: CatalogNetworkRuntime },
});
function avalancheNetwork(): CatalogNetworkRuntime {
  const runtime = avalancheRuntime();
  return catalogNetwork('avalanche', { runtime, swapRuntime: runtime.swapRuntime, methods: AVALANCHE_MAINNET_RPC_METHODS, liquidityMethods: AVALANCHE_MAINNET_RPC_METHODS,
    prefixes: { swap: 'avs', transfer: 'avt', liquidity: null, lending: 'avaave' }, flow: 'avalanche', lending: 'avalanche-aave' });
}
export const CATALOG_NETWORK_IDS: readonly CatalogNetworkId[] = Object.freeze(Object.keys(CATALOG_NETWORKS) as CatalogNetworkId[]);

/** The catalog network of a CAIP-2 chain or chain id, or null. */
export function catalogNetworkOfChain(chain: string | number | null | undefined): CatalogNetworkRuntime | null {
  return CATALOG_NETWORK_IDS.map(id => CATALOG_NETWORKS[id]).find(network => network.chain === chain || network.chainId === chain) ?? null;
}
/** The catalog network a run id belongs to by its namespace, or null (a testnet run). */
export function catalogNetworkOfRun(id: unknown, capability: keyof CatalogNetworkRuntime['prefixes']): CatalogNetworkRuntime | null {
  if (typeof id !== 'string') return null;
  return CATALOG_NETWORK_IDS.map(n => CATALOG_NETWORKS[n]).find(network => network.prefixes[capability] !== null && id.startsWith(`${network.prefixes[capability]}-`)) ?? null;
}
/** The catalog network whose cloud flow this is, or null for every other flow. */
export function catalogNetworkOfFlow(flow: string): CatalogNetworkRuntime | null {
  return CATALOG_NETWORK_IDS.map(id => CATALOG_NETWORKS[id]).find(({ flows }) => (Object.values(flows) as readonly (string | null)[]).includes(flow)) ?? null;
}
/** Each network's authoring catalog, read only when it is asked for. `modeOf`: how a surface learns the deployment's gate; without it the local gates decide. */
export const authoringCatalogLoaders = (env?: Env, modeOf: (network: CatalogNetworkRuntime) => Promise<CatalogNetworkMode | null> = async () => null): Readonly<Record<CatalogNetworkId, () => Promise<AssetCatalog>>> =>
  Object.fromEntries(CATALOG_NETWORK_IDS.map(id => [id, async () => CATALOG_NETWORKS[id].authoringCatalog(await modeOf(CATALOG_NETWORKS[id]), env)])) as Record<CatalogNetworkId, () => Promise<AssetCatalog>>;
/** The catalog network a workflow addresses: the chain of its first node of `actionType`, when that chain is a catalog network. */
export function catalogNetworkOfWorkflow(workflow: unknown, actionType: string): CatalogNetworkRuntime | null {
  if (!workflow || typeof workflow !== 'object' || !Array.isArray((workflow as { nodes?: unknown }).nodes)) return null;
  const node = ((workflow as { nodes: unknown[] }).nodes).find(n => !!n && typeof n === 'object' && (n as { actionType?: unknown }).actionType === actionType) as
    { chainId?: unknown } | undefined;
  return typeof node?.chainId === 'string' ? catalogNetworkOfChain(node.chainId) : null;
}
/**
 * The mode the in-process server actions may use: the MOCKED harness, or `live` only in local development (hosted deployments use the
 * cloud flows), else off.
 */
export function localCatalogNetworkMode(network: CatalogNetworkRuntime, env: Env): CatalogNetworkMode {
  const mode = network.mode(env);
  return mode === 'harness' || (mode === 'live' && env.NODE_ENV === 'development') ? mode : 'off';
}
