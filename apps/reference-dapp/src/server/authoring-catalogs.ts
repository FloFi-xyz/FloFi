// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-BASE-001: server-side authoring catalogs for surfaces that compose outside the browser (channels). Each catalog network's validated
 * official catalog is read only where this deployment enables that network (its own `GRYLOO_<NETWORK>_MAINNET` gate or loopback harness);
 * otherwise nothing is registered and only pinned assets resolve. Reading a catalog authorizes nothing.
 */
import { solanaAuthoringCatalog } from './solana-asset-catalog.ts';
import { prepareCatalogsForText, prepareNetworkCatalogs } from '../platform/catalogs.ts';
import { robinhoodAuthoringCatalog } from './robinhood-mainnet.ts';
import { ethereumAuthoringCatalog } from './ethereum-mainnet.ts';
import { arbitrumAuthoringCatalog } from './arbitrum-mainnet.ts';
import { baseAuthoringCatalog } from './base-mainnet.ts';

type Env = Readonly<Record<string, string | undefined>>;
const loaders = (env: Env) => ({ solana: () => solanaAuthoringCatalog(env), ethereum: () => ethereumAuthoringCatalog(null, env), robinhood: () => robinhoodAuthoringCatalog(null, env),
  base: () => baseAuthoringCatalog(null, env), 'arbitrum-one': () => arbitrumAuthoringCatalog(null, env) });
export function authoringCatalogPreparer(env: Env): (text: string, intent?: unknown) => Promise<void> {
  return (text, intent) => prepareCatalogsForText(text, loaders(env), intent);
}
/**
 * The official catalogs of the networks a stored strategy names (network, bridge source or destination), for a surface that recomposes a
 * proposal or run another instance made (`/approve`, workflow runs: the engine runtime's `prepareCatalogs`, called only when the strategy does
 * not recompose as it stands). Never throws; true when every named catalog loaded.
 */
export function strategyCatalogPreparer(env: Env): (strategy: unknown) => Promise<boolean> {
  // A canonical Solana strategy carries SOL/USDC/USDT or `mint@decimals`: its hash never depends on the Solana display catalog, so it is not read.
  const all = loaders(env), networks = { ethereum: all.ethereum, robinhood: all.robinhood, base: all.base, 'arbitrum-one': all['arbitrum-one'] };
  return strategy => prepareNetworkCatalogs(strategy, networks);
}
