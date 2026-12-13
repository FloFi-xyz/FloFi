// SPDX-License-Identifier: AGPL-3.0-only
import { composeWorkflowBound } from '../engine/strategy-engine';

/**
 * BUILD-FLOFI-MARKET-INTELLIGENCE-MULTICHAIN-001: a stored strategy recomposed (bound to `hash` when given). The official catalogs it names are
 * loaded only when this process cannot recompose it as it stands (another instance made it, or this one holds an older catalog), then it is
 * recomposed once more. `catalogUnavailable`: a catalog could not be read now, a temporary condition (refuse or retry), never a stale proposal.
 */
export async function recomposeWithCatalogs(strategy: unknown, hash: string | undefined, prepareCatalogs: ((strategy: unknown) => Promise<boolean | void>) | undefined):
  Promise<{ readonly composed: ReturnType<typeof composeWorkflowBound>; readonly catalogUnavailable: boolean }> {
  const first = composeWorkflowBound(strategy, hash);
  if (first.ok || !prepareCatalogs) return { composed: first, catalogUnavailable: !first.ok && first.code === 'ASSET_CATALOG_UNAVAILABLE' };
  const loaded = await prepareCatalogs(strategy);
  const composed = composeWorkflowBound(strategy, hash);
  return { composed, catalogUnavailable: !composed.ok && (composed.code === 'ASSET_CATALOG_UNAVAILABLE' || loaded === false) };
}
