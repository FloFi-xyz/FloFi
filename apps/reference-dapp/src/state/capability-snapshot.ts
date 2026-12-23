// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-PRODUCT-FIX-004 (P02): the deployment's capability answers (`deploymentCapabilities`, one server action) shared by every store that
 * used to ask its own probe on mount. The shared action is asked once per page and answers each probe's FIRST read; reuse after that follows the
 * rules the stores had before it (an enabled flow is reused, anything else is asked again through the probe's own action). A probe's failure
 * rejects, exactly where the store's own action call rejected before, so each store keeps its existing fallback. Deployment facts only; every
 * operation still checks on the server when it runs.
 */
import { pageRead } from '../app/page-reads';
import { deploymentCapabilities, type CapabilityKey, type CapabilityValue, type DeploymentCapabilities } from '../app/capability-action';
import { acrossInfo } from '../app/across-action';
import { automationsAvailability } from '../app/automation-action';
import { jupiterInfo } from '../app/jupiter-action';
import { jupiterPerpsCall } from '../app/jupiter-perps-action';
import { publicSwapAvailability } from '../app/public-testnet-action';
import { crossChainRouterModes } from '../app/router-action';
import { solanaCompositionInfo } from '../app/solana-composition-action';
import { solanaDevnetInfo } from '../app/solana-devnet-action';
import { solanaLendingCall } from '../app/solana-lending-action';
import { solanaLiquidityInfo } from '../app/solana-liquidity-action';
import { solanaMainnetLiquidityInfo } from '../app/solana-mainnet-liquidity-action';
import { solanaTransferInfo } from '../app/solana-transfer-action';
import { catalogLiquidityCapabilities, uniswapLiquidityInfo, uniswapLiquidityMode } from '../app/uniswap-liquidity-action';
import { universalInfo, universalRouterAvailability } from '../app/universal-router-action';
import { CATALOG_NETWORK_IDENTITIES } from '../domain/network-registry';
import type { RouterNetwork } from '../server/router-runtime';

/** Each probe's own action, as its store called it before (the fallback for a probe the shared answer did not hold). */
const ROUTER_NETWORKS_ASKED: readonly RouterNetwork[] = ['mainnet', 'testnet', 'base-to-robinhood', 'robinhood-to-base', 'arbitrum-to-robinhood', 'robinhood-to-arbitrum',
  'arbitrum-to-base', 'ethereum-to-base', 'base-to-ethereum', 'ethereum-to-arbitrum', 'arbitrum-to-ethereum', 'ethereum-to-robinhood', 'robinhood-to-ethereum'];
const OWN: { readonly [K in CapabilityKey]: () => Promise<CapabilityValue<K>> } = {
  // Called only when needed (never read at load): each entry asks its own action at the moment of the fallback.
  acrossInfo: () => acrossInfo(), automationsAvailability: () => automationsAvailability(),
  jupiterInfo: () => jupiterInfo(), publicSwapAvailability: () => publicSwapAvailability(), solanaCompositionInfo: () => solanaCompositionInfo(),
  solanaDevnetInfo: () => solanaDevnetInfo(), solanaLiquidityInfo: () => solanaLiquidityInfo(), solanaMainnetLiquidityInfo: () => solanaMainnetLiquidityInfo(),
  solanaTransferMainnet: () => solanaTransferInfo('mainnet'), solanaTransferDevnet: () => solanaTransferInfo('devnet'),
  uniswapTestnetMode: () => uniswapLiquidityMode(), uniswapTestnetInfo: () => uniswapLiquidityInfo(), universalAvailability: () => universalRouterAvailability(),
  universalInfo: () => universalInfo(),
  routerModes: () => crossChainRouterModes(ROUTER_NETWORKS_ASKED), catalogLiquidity: () => catalogLiquidityCapabilities(CATALOG_NETWORK_IDENTITIES.map(network => network.chain)),
  jupiterPerpsInfo: () => jupiterPerpsCall('info', []), kaminoLendInfo: () => solanaLendingCall('kamino-lend', 'info', []),
  jupiterLendInfo: () => solanaLendingCall('jupiter-lend', 'info', []),
};

/**
 * Which answers are worth reusing for the page, exactly as before the shared action (PR #325, `probeOnce`): a flow that answered enabled. An `off`
 * (which a momentary API failure also produces) and every probe a store used to ask on each mount are asked again next time, through their own action.
 */
const enabledMode = (mode: unknown): boolean => mode === 'live' || mode === 'harness';
const okResult = (result: unknown): boolean => typeof result === 'object' && result !== null && (result as { ok?: unknown }).ok === true;
const KEEP: { readonly [K in CapabilityKey]?: (value: CapabilityValue<K>) => boolean } = {
  routerModes: modes => Object.values(modes).every(enabledMode),
  catalogLiquidity: capabilities => Object.values(capabilities).every(entry => enabledMode(entry.mode) && entry.executionEnabled !== null),
  uniswapTestnetMode: enabledMode, uniswapTestnetInfo: okResult,
};

/**
 * How long the shared answer serves first reads. It exists for the stores that mount with the page; a store that first asks later (another view,
 * after a session or grant may have changed) asks its own action, so it never shows an answer older than this.
 */
export const CAPABILITY_SNAPSHOT_MAX_AGE_MS = 30_000;
let snapshot: Promise<DeploymentCapabilities> | null = null;
let snapshotAt = 0;
/** Probes already answered from the shared action once: their next read is their own action (never the whole batch again). */
const served = new Set<CapabilityKey>();
const reads = new Map<CapabilityKey, Promise<unknown>>();

function answers(): Promise<DeploymentCapabilities> {
  if (snapshot) return snapshot;
  const work = pageRead('capabilities', deploymentCapabilities);
  snapshot = work; snapshotAt = Date.now();
  // Only a batch that did not answer at all is forgotten; a probe it does not hold is asked alone (below), so one failing probe never repeats the others.
  work.catch(() => { if (snapshot === work) snapshot = null; });
  return work;
}

/**
 * A store's first read of a probe comes from the page's one shared action. A probe that answer does not hold (it failed, was refused, or did not
 * answer within the batch's bound), and every later read of an answer not worth keeping, goes through the probe's own action, as the store did
 * before: its result, or its own rejection, is exactly what the store always received. Identical reads in flight share one request.
 */
export function deploymentCapability<K extends CapabilityKey>(key: K): Promise<CapabilityValue<K>> {
  const known = reads.get(key);
  if (known) return known as Promise<CapabilityValue<K>>;
  const first = !served.has(key);
  served.add(key);
  const read = async (): Promise<CapabilityValue<K>> => {
    if (first && (!snapshot || Date.now() - snapshotAt <= CAPABILITY_SNAPSHOT_MAX_AGE_MS)) {
      const answer = await answers().then(all => all[key], () => undefined);
      if (answer?.ok) return answer.value as CapabilityValue<K>;
    }
    return OWN[key]() as Promise<CapabilityValue<K>>;
  };
  const keep = KEEP[key] as ((value: CapabilityValue<K>) => boolean) | undefined;
  const work = read().then(value => { if (!keep?.(value)) reads.delete(key); return value; }, (error: unknown) => { reads.delete(key); throw error; });
  reads.set(key, work);
  return work;
}

/** Tests only. */
export function resetCapabilitySnapshot(): void { snapshot = null; snapshotAt = 0; served.clear(); reads.clear(); }
