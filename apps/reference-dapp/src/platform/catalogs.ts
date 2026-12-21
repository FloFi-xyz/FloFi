// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-RH-002: the official asset catalogs a strategy needs, registered before it is composed outside the browser (MCP).
 *
 * Composition is pure and synchronous: an asset beyond a catalog network's pinned ones (a Robinhood Chain Stock Token; BUILD-BASE-001 a
 * listed Base token such as cbBTC) resolves only in that network's validated official catalog registered in this process
 * (`registerNetworkCatalog`). Before composing a strategy that names such a network, a surface awaits this with the deployment's own
 * loader (`robinhoodAuthoringCatalog`, `baseAuthoringCatalog`): it reads and validates the source where the deployment enables that network
 * and fails otherwise. On any failure nothing is registered and such a symbol is refused at composition (ASSET_CATALOG_UNAVAILABLE); the
 * pinned assets (USDG/WETH on Robinhood, ETH/USDC/WETH on Base) always resolve. Never a recorded copy.
 */
import type { AssetCatalog } from '@defi-workflow-engine/action-registry';
import { registerNetworkCatalog } from '../domain/asset-catalogs';
import { registerSolanaDisplayCatalog, clearSolanaDisplayCatalog, type SolanaAssetCatalog } from '../domain/solana-asset-catalog';
import { CATALOG_NETWORK_IDENTITIES, catalogNetworksNamed } from '../domain/network-registry';
import { mapBounded, SOURCE_FAN_OUT } from './bounded-reads';

const isObject = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
export type CatalogNetworkId = 'robinhood' | 'base' | 'arbitrum-one' | 'ethereum';
type CatalogLoaders = Readonly<Partial<Record<CatalogNetworkId, () => Promise<AssetCatalog>>> & { solana?: () => Promise<SolanaAssetCatalog> }>;
/** One catalog to prepare: its source, and what registering it (or failing to) does. */
type Preparation = { readonly load: () => Promise<unknown>; readonly register: (catalog: never) => void; readonly unavailable?: () => void };
const solanaPreparation = (load: () => Promise<SolanaAssetCatalog>): Preparation => ({ load, register: registerSolanaDisplayCatalog, unavailable: clearSolanaDisplayCatalog });
const networkPreparation = (chain: string, load: () => Promise<AssetCatalog>): Preparation => ({
  load, register: catalog => {
    if ((catalog as AssetCatalog).chain !== chain) throw new Error('CATALOG_NETWORK_MISMATCH');
    registerNetworkCatalog(catalog);
  },
});
/**
 * BUILD-FLOFI-PERFORMANCE-AND-ENGINEERING-OPTIMIZATION-002: the sources are independent, so they are read together, at most `SOURCE_FAN_OUT` at a
 * time. Register in the order given. A failed source (or a refused catalog) leaves exactly what it left before: the last validated
 * registration of that network stays (Solana: its display catalog is cleared), and no other network is affected. Never throws.
 */
async function prepare(preparations: readonly Preparation[]): Promise<boolean> {
  const loaded = await mapBounded(preparations, SOURCE_FAN_OUT, async preparation => {
    try { return { ok: true as const, catalog: await preparation.load() }; } catch { return { ok: false as const }; }
  });
  let all = true;
  preparations.forEach((preparation, index) => {
    const result = loaded[index]!;
    try { if (!result.ok) throw new Error('ASSET_CATALOG_UNAVAILABLE'); preparation.register(result.catalog as never); }
    catch { all = false; preparation.unavailable?.(); /* unavailable source: composition refuses that network's listed symbols */ }
  });
  return all;
}
/** Whether a v1 strategy or a v2 step list names a network anywhere (network, bridge source or destination). */
export function strategyNamesNetwork(strategy: unknown, network: CatalogNetworkId | 'solana'): boolean {
  const steps = isObject(strategy) && strategy.version === 2 && Array.isArray(strategy.steps) ? strategy.steps : [strategy];
  return steps.some(step => isObject(step) && [step.network, step.sourceNetwork, step.destinationNetwork].includes(network));
}
/** Whether a v1 strategy or a v2 step list names Robinhood Chain anywhere (network, bridge source or destination). */
export const strategyNamesRobinhood = (strategy: unknown) => strategyNamesNetwork(strategy, 'robinhood');
/** Registers the catalog of every named catalog network that has a loader; true when each one loaded. Never throws: a failure only leaves its
 * listed symbols unresolvable (or an older registration in place). */
export async function prepareNetworkCatalogs(strategy: unknown, loaders: CatalogLoaders): Promise<boolean> {
  const preparations: Preparation[] = [];
  if (loaders.solana && strategyNamesNetwork(strategy, 'solana')) preparations.push(solanaPreparation(loaders.solana));
  for (const identity of CATALOG_NETWORK_IDENTITIES) {
    const network = identity.key as CatalogNetworkId;
    const load = loaders[network];
    if (load && strategyNamesNetwork(strategy, network)) preparations.push(networkPreparation(identity.chain, load));
  }
  return prepare(preparations);
}
/**
 * BUILD-BASE-001: registers the catalog of every catalog network a message names (channels: before the exact grammar and the Copilot plan
 * read it). Never throws: a failure only leaves that network's listed symbols unresolvable (pinned assets always resolve).
 */
export async function prepareCatalogsForText(text: string, loaders: CatalogLoaders, intent?: unknown): Promise<void> {
  const preparations: Preparation[] = [];
  if (loaders.solana && /\bsolana\b/i.test(text)) preparations.push(solanaPreparation(loaders.solana));
  for (const network of catalogNetworksNamed(text, intent)) {
    const load = loaders[network.key as CatalogNetworkId];
    if (load) preparations.push(networkPreparation(network.chain, load));
  }
  await prepare(preparations);
}
/** Registers the Robinhood Chain catalog `load` returns when `strategy` names Robinhood Chain. Never throws: a failure only leaves Stock Token symbols unresolvable. */
export async function prepareStrategyCatalogs(strategy: unknown, load: () => Promise<AssetCatalog>): Promise<void> {
  await prepareNetworkCatalogs(strategy, { robinhood: load });
}
