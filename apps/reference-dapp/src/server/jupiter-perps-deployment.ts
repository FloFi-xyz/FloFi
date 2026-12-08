// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-JUPITER-PERPS-HACKATHON-001: the deployment facts of Jupiter Perps on Solana mainnet-beta (its flow, switches, effective mode and
 * transport), apart from the execution coordinator (`jupiter-perps-service.ts`, which re-exports them). Pure configuration.
 *
 * Everything is off by default: `GRYLOO_JUPITER_PERPS=live` enables the read-only surfaces (positions, Simulate, Review); real-funds owner
 * execution additionally needs `GRYLOO_JUPITER_PERPS_OWNER_EXECUTION=MAINNET_OWNER_APPROVED`. There is no loopback harness and no mock mode:
 * this integration only ever talks to the real protocol (tests replace the ports in process and are labelled MOCKED).
 */
import { JUPITER_PERPS_MAINNET } from '@defi-workflow-engine/action-registry';
import type { JupiterPerpsHttp, SolanaRpc } from '@defi-workflow-engine/reference-compiler';
import { createSolanaRpc, solanaRpcOverride } from './solana-rpc.ts';
import { createJupiterPerpsHttp } from './jupiter-perps-http.ts';

type Env = Readonly<Record<string, string | undefined>>;
export const JUPITER_PERPS_DEPLOYMENT = Object.freeze({ flow: 'jupiter-perps', live: 'GRYLOO_JUPITER_PERPS', ownerExecution: 'GRYLOO_JUPITER_PERPS_OWNER_EXECUTION',
  journal: 'GRYLOO_JUPITER_PERPS_JOURNAL', disabledCode: 'JUPITER_PERPS_PUBLIC_MAINNET_NOT_ENABLED' } as const);
if (JUPITER_PERPS_MAINNET.flow !== JUPITER_PERPS_DEPLOYMENT.flow) throw new Error('JUPITER_PERPS_FLOW_INVALID');
/** `live`, or off (fail closed). */
export const jupiterPerpsMode = (env: Env): 'live' | 'off' => env[JUPITER_PERPS_DEPLOYMENT.live] === 'live' ? 'live' : 'off';
/** Real-funds owner execution: only the deployment's explicit owner approval. */
export const jupiterPerpsExecutionEnabled = (env: Env): boolean => env[JUPITER_PERPS_DEPLOYMENT.ownerExecution] === 'MAINNET_OWNER_APPROVED';
/** The allowlisted Solana RPC (`GRYLOO_SOLANA_RPC_URL`, or the profile's public RPC) and the official Perps API port. */
export function jupiterPerpsTransport(env: Env): { readonly rpc: SolanaRpc; readonly http: JupiterPerpsHttp } {
  const endpoint = solanaRpcOverride(env.GRYLOO_SOLANA_RPC_URL, `${JUPITER_PERPS_MAINNET.codePrefix}_RPC_CONFIGURATION_INVALID`) ?? JUPITER_PERPS_MAINNET.rpc;
  return { rpc: createSolanaRpc(endpoint, false), http: createJupiterPerpsHttp() };
}
