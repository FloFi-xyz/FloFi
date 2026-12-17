// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-PRODUCT-FIX-004 (P02): the deployment's capability answers (`deploymentCapabilities`, one server action) shared by every store that
 * used to ask its own probe on mount. Asked once per page; kept for the page only while every probe answered (a failed probe — a refusal before
 * sign-in, a momentary outage — makes the next caller ask again, as each store's own probe did). A probe's failure rejects, exactly where the
 * store's own action call rejected before, so each store keeps its existing fallback. Deployment facts only; every operation still checks on the
 * server when it runs.
 */
import { deploymentCapabilities, type CapabilityKey, type CapabilityValue, type DeploymentCapabilities } from '../app/capability-action';
import { acrossInfo } from '../app/across-action';
import { automationsAvailability } from '../app/automation-action';
import { editorWorkflowExecutionAvailability } from '../app/editor-workflow-execution-action';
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
  acrossInfo: () => acrossInfo(), automationsAvailability: () => automationsAvailability(), editorWorkflowExecutionAvailability: () => editorWorkflowExecutionAvailability(),
  jupiterInfo: () => jupiterInfo(), publicSwapAvailability: () => publicSwapAvailability(), solanaCompositionInfo: () => solanaCompositionInfo(),
  solanaDevnetInfo: () => solanaDevnetInfo(), solanaLiquidityInfo: () => solanaLiquidityInfo(), solanaMainnetLiquidityInfo: () => solanaMainnetLiquidityInfo(),
  solanaTransferMainnet: () => solanaTransferInfo('mainnet'), solanaTransferDevnet: () => solanaTransferInfo('devnet'),
  uniswapTestnetMode: () => uniswapLiquidityMode(), uniswapTestnetInfo: () => uniswapLiquidityInfo(), universalAvailability: () => universalRouterAvailability(),
  universalInfo: () => universalInfo(),
  routerModes: () => crossChainRouterModes(ROUTER_NETWORKS_ASKED), catalogLiquidity: () => catalogLiquidityCapabilities(CATALOG_NETWORK_IDENTITIES.map(network => network.chain)),
  jupiterPerpsInfo: () => jupiterPerpsCall('info', []), kaminoLendInfo: () => solanaLendingCall('kamino-lend', 'info', []),
  jupiterLendInfo: () => solanaLendingCall('jupiter-lend', 'info', []),
};

let snapshot: Promise<DeploymentCapabilities> | null = null;

function answers(): Promise<DeploymentCapabilities> {
  if (snapshot) return snapshot;
  const work = deploymentCapabilities();
  snapshot = work;
  work.then(all => { if (snapshot === work && Object.values(all).some(answer => !answer.ok)) snapshot = null; }, () => { if (snapshot === work) snapshot = null; });
  return work;
}

/**
 * A probe the shared answer did not hold (it failed, was refused, or did not answer within the batch's bound) is asked through its own action, as
 * the store did before: its result, or its own rejection, is exactly what the store always received.
 */
export async function deploymentCapability<K extends CapabilityKey>(key: K): Promise<CapabilityValue<K>> {
  const answer = await answers().then(all => all[key], () => undefined);
  if (answer?.ok) return answer.value as CapabilityValue<K>;
  return OWN[key]() as Promise<CapabilityValue<K>>;
}

/** Tests only. */
export function resetCapabilitySnapshot(): void { snapshot = null; }
