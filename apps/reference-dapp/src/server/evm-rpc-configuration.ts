// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-UNIVERSAL-NETWORK-ONBOARDING-001: where a deployment writes its own endpoint for an EVM mainnet, `GRYLOO_<configuration>_RPC_URL`, with the name its profile states. The
 * Universal Router, the certified Router and Aave each kept a ladder of chains that ended in Arbitrum One's setting, so a network missing from it would have been read through
 * Arbitrum's endpoint. A chain without a profile is refused here, and every client still checks `eth_chainId` before its first read.
 *
 * It returns the setting as written. Whoever uses it validates it (HTTPS, no credentials) and names its own error.
 */
import { EVM_NETWORKS } from '@defi-workflow-engine/action-registry';

type Env = Readonly<Record<string, string | undefined>>;
export function evmRpcOverride(chain: string | number, env: Env): string | undefined {
  const profile = EVM_NETWORKS.of(chain);
  if (!profile) throw new Error('EVM_NETWORK_UNREGISTERED');
  return env[`GRYLOO_${profile.rpc.configuration}_RPC_URL`];
}
