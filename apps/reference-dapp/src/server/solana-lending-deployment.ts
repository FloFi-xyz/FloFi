// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: the deployment facts of Kamino Lend and Jupiter Lend (each protocol's flow, switches, effective mode and
 * read transport), apart from the execution coordinator (`solana-lending-service.ts`, which re-exports them). The shared read-only reads
 * (`solana-lending-reads.ts`: Chat, Copilot, MCP, Telegram, Developer API, Dashboard, card pickers) need only these facts, so the conversational
 * surfaces never reach the executor, the reconciler or the owner-signed submission path. Pure configuration: no execution package is imported here.
 */
import { JUPITER_LEND_PROGRAM, SOLANA_LENDING_PROFILES, type SolanaLendingProfile } from '@defi-workflow-engine/action-registry';
import type { SolanaLendingPorts, SolanaRpc } from '@defi-workflow-engine/reference-compiler';
import type { SolanaLendingProtocol } from '@defi-workflow-engine/workflow-contracts';
import { createSolanaRpc, solanaRpcOverride } from './solana-rpc.ts';
import { createJupiterLendHttp } from './jupiter-lend-http.ts';
import { isHostedDeployment } from './deployment.ts';

type Env = Readonly<Record<string, string | undefined>>;
// ---------------------------------------------------------------------------------------------------------------- deployment configuration
/** The MOCKED closed-replay loopback (e2e/solana-devnet-harness.mjs); never a public network, never mainnet evidence. */
export const SOLANA_LENDING_HARNESS = 'http://127.0.0.1:8552';
export type SolanaLendingFlowName = 'kamino-lending' | 'jupiter-lend';
/**
 * Per-protocol deployment switches (everything off by default; production configuration is not changed by this build):
 * `live` enables read-only Simulate / Review / markets / positions on mainnet-beta; owner execution additionally needs `ownerExecution`;
 * the MOCKED loopback harness wins (and is never used by a hosted deployment).
 */
export const SOLANA_LENDING_DEPLOYMENT: Readonly<Record<SolanaLendingProtocol, { readonly flow: SolanaLendingFlowName; readonly live: string; readonly harness: string;
  readonly ownerExecution: string; readonly journal: string; readonly rpcPath: string; readonly apiPath: string | null; readonly disabledCode: string }>> = Object.freeze({
  'kamino-lend': Object.freeze({ flow: 'kamino-lending', live: 'GRYLOO_KAMINO_LENDING', harness: 'GRYLOO_KAMINO_LENDING_HARNESS', ownerExecution: 'GRYLOO_KAMINO_OWNER_EXECUTION',
    journal: 'GRYLOO_KAMINO_LENDING_JOURNAL', rpcPath: '/kamino-rpc', apiPath: null, disabledCode: 'KAMINO_LENDING_PUBLIC_MAINNET_NOT_ENABLED' }),
  'jupiter-lend': Object.freeze({ flow: 'jupiter-lend', live: 'GRYLOO_JUPITER_LEND', harness: 'GRYLOO_JUPITER_LEND_HARNESS', ownerExecution: 'GRYLOO_JUPITER_LEND_OWNER_EXECUTION',
    journal: 'GRYLOO_JUPITER_LEND_JOURNAL', rpcPath: '/jupiter-lend-rpc', apiPath: '/jupiter-lend-api', disabledCode: 'JUPITER_LEND_PUBLIC_MAINNET_NOT_ENABLED' }),
});
const profileOf = (protocol: SolanaLendingProtocol): SolanaLendingProfile => {
  const profile = SOLANA_LENDING_PROFILES.find(p => p.protocol === protocol);
  if (!profile) throw new Error('SOLANA_LENDING_PROTOCOL_UNSUPPORTED');
  return profile;
};
/** The protocol of a backend flow name (`kamino-lending` → `kamino-lend`), or null. */
export const solanaLendingProtocolOfFlow = (flow: string): SolanaLendingProtocol | null =>
  flow === 'kamino-lending' ? 'kamino-lend' : flow === 'jupiter-lend' ? 'jupiter-lend' : null;
/** The configured mode: the MOCKED loopback harness wins, then `live`; anything else is off (fail closed). */
export function solanaLendingConfiguredMode(protocol: SolanaLendingProtocol, env: Env): 'live' | 'harness' | 'off' {
  const d = SOLANA_LENDING_DEPLOYMENT[protocol];
  return env[d.harness] === 'MOCKED_LOOPBACK_ONLY' ? 'harness' : env[d.live] === 'live' ? 'live' : 'off';
}
/** The effective mode: a hosted deployment never talks to a loopback harness (a harness gate set there by mistake leaves the flow off). */
export function solanaLendingMode(protocol: SolanaLendingProtocol, env: Env): 'live' | 'harness' | 'off' {
  const mode = solanaLendingConfiguredMode(protocol, env);
  return mode === 'harness' && isHostedDeployment(env) ? 'off' : mode;
}
/** Real-funds owner execution: the harness (MOCKED), or the deployment's explicit owner approval. */
export const solanaLendingExecutionEnabled = (protocol: SolanaLendingProtocol, mode: 'live' | 'harness', env: Env): boolean =>
  mode === 'harness' || env[SOLANA_LENDING_DEPLOYMENT[protocol].ownerExecution] === 'MAINNET_OWNER_APPROVED';
/**
 * The network transport of one protocol: the allowlisted Solana RPC (harness loopback, or `GRYLOO_SOLANA_RPC_URL` / the profile's public RPC) and,
 * for Jupiter Lend, the official Lend API port (harness loopback, or the existing api.jup.ag gateway with the existing `JUPITER_API_KEY`).
 * `readRpc` is a second, independent transport to the same endpoint for the read-only position discovery (`positions`, including the owner-scoped
 * `getProgramAccounts` lookups), so a slow discovery never queues ahead of an owner's Simulate, submit or observe; `marketsRpc` a third one for the
 * pinned market reads (`markets`, a handful of calls the card pickers, Chat and Dashboard need fast), so a wallet's long position discovery (up to
 * 64 position lookups) never queues ahead of them either.
 */
export function solanaLendingTransport(protocol: SolanaLendingProtocol, mode: 'live' | 'harness', env: Env):
  { readonly rpc: SolanaRpc; readonly readRpc: SolanaRpc; readonly marketsRpc: SolanaRpc; readonly ports: SolanaLendingPorts } {
  const profile = profileOf(protocol), d = SOLANA_LENDING_DEPLOYMENT[protocol], harness = mode === 'harness';
  const endpoint = harness ? SOLANA_LENDING_HARNESS + d.rpcPath
    : solanaRpcOverride(env.GRYLOO_SOLANA_RPC_URL, `${profile.codePrefix}_RPC_CONFIGURATION_INVALID`) ?? profile.rpc;
  const ports: SolanaLendingPorts = d.apiPath === null ? {} : { jupiterLendApi: createJupiterLendHttp(harness ? SOLANA_LENDING_HARNESS + d.apiPath : JUPITER_LEND_PROGRAM.api,
    harness ? undefined : env.JUPITER_API_KEY) };
  return { rpc: createSolanaRpc(endpoint, harness), readRpc: createSolanaRpc(endpoint, harness), marketsRpc: createSolanaRpc(endpoint, harness), ports };
}
