// SPDX-License-Identifier: AGPL-3.0-only
'use server';
/**
 * BUILD-FLOFI-PRODUCT-FIX-004 (P02): what THIS deployment offers, in ONE server action. After PR #325 a cold /app load still made ~37 server
 * actions, which Next.js runs one after another (~120 ms each in production); about 17 of them were these probes, each asked by its own store on
 * mount. Here they run in parallel on the server, each through its own existing action (and so its own access check), and the page waits for one
 * round trip. Deployment facts only — a flow's mode, whether its execution is enabled — never a person's data, wallet, run or balance.
 * A probe that fails is reported as failed (its store keeps its existing fallback), never as off or as a default. The chat's model status stays its
 * own action: approval-side code imports this snapshot and must stay model-free (channels boundary). The Editor's whole-workflow availability stays
 * its own action too: its answer depends on the visitor's FloFi account session (it is read again when the wallet changes), so it is not a
 * deployment fact and Simulate/Review never wait for an unrelated probe.
 */
import { acrossInfo } from './across-action';
import { automationsAvailability } from './automation-action';
import { jupiterInfo } from './jupiter-action';
import { jupiterPerpsCall } from './jupiter-perps-action';
import { crossChainRouterModes } from './router-action';
import { solanaLendingCall } from './solana-lending-action';
import { publicSwapAvailability } from './public-testnet-action';
import { solanaCompositionInfo } from './solana-composition-action';
import { solanaDevnetInfo } from './solana-devnet-action';
import { solanaLiquidityInfo } from './solana-liquidity-action';
import { solanaMainnetLiquidityInfo } from './solana-mainnet-liquidity-action';
import { solanaTransferInfo } from './solana-transfer-action';
import { catalogLiquidityCapabilities, uniswapLiquidityInfo, uniswapLiquidityMode } from './uniswap-liquidity-action';
import { CATALOG_NETWORK_IDENTITIES } from '../domain/network-registry';
import { ROUTER_NETWORKS } from '../server/router-runtime';
import { universalInfo, universalRouterAvailability } from './universal-router-action';

const probes = () => ({
  acrossInfo, automationsAvailability, jupiterInfo, publicSwapAvailability, solanaCompositionInfo,
  solanaDevnetInfo, solanaLiquidityInfo, solanaMainnetLiquidityInfo, solanaTransferMainnet: () => solanaTransferInfo('mainnet'),
  solanaTransferDevnet: () => solanaTransferInfo('devnet'), uniswapTestnetMode: uniswapLiquidityMode, uniswapTestnetInfo: uniswapLiquidityInfo,
  universalAvailability: universalRouterAvailability, universalInfo,
  routerModes: () => crossChainRouterModes([...ROUTER_NETWORKS]),
  catalogLiquidity: () => catalogLiquidityCapabilities(CATALOG_NETWORK_IDENTITIES.map(network => network.chain)),
  jupiterPerpsInfo: () => jupiterPerpsCall('info', []),
  kaminoLendInfo: () => solanaLendingCall('kamino-lend', 'info', []), jupiterLendInfo: () => solanaLendingCall('jupiter-lend', 'info', []),
});
type Probes = ReturnType<typeof probes>;
export type CapabilityKey = keyof Probes;
export type CapabilityValue<K extends CapabilityKey> = Awaited<ReturnType<Probes[K]>>;
export type DeploymentCapabilities = { readonly [K in CapabilityKey]: { readonly ok: true; readonly value: CapabilityValue<K> } | { readonly ok: false } };

/**
 * The longest one probe may hold the shared answer. A slower probe (an external read on a deployment where its flow is configured) is reported as
 * not answered, and its store asks its own action exactly as before, so no store ever waits for another store's probe.
 */
const PROBE_BOUND_MS = 1_500;
export async function deploymentCapabilities(): Promise<DeploymentCapabilities> {
  const table = probes();
  const answers = await Promise.all((Object.keys(table) as CapabilityKey[]).map(async key => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const late = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('CAPABILITY_LATE')), PROBE_BOUND_MS); });
      const work = (table[key] as () => Promise<unknown>)();
      work.catch(() => undefined);
      return [key, { ok: true, value: await Promise.race([work, late]) }] as const;
    } catch { return [key, { ok: false }] as const; } finally { clearTimeout(timer); }
  }));
  return Object.fromEntries(answers) as DeploymentCapabilities;
}
