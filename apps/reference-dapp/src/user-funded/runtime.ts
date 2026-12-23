// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-UNIVERSAL-WORKFLOW-002: the user-funded runtime of a process (web tier or worker), from its fail-closed configuration
 * (`config.ts`). It holds NO signer: every transport here reads, simulates, or relays bytes the owner's own wallet signed (the bundler takes
 * owner-signed user operations; Solana `sendTransaction` takes owner-signed transactions whose fee payer is the owner). There is no
 * FloFi-funded account anywhere in it, and nothing here can create one.
 *
 * P0 hotfix (E1): a certified Router pair (Across, same asset both sides) whose two chains are opted in with a read RPC is a batchable bridge
 * route (`bridgeRoutes`): the Router's own Across provider adapter quotes it (read-only HTTPS, the Router's optional API key and integrator id),
 * with the profile's own code pins. The Router flow's own deployment gates (live mode and its real-funds owner-execution opt-in) still decide,
 * per step, whether a run may prepare it (`evaluateGates` when the group is prepared).
 */
import type { Database } from '@defi-workflow-engine/cloud-runtime';
import { CROSSCHAIN_ROUTER_PROFILES, JUPITER_SOLANA_MAINNET } from '@defi-workflow-engine/action-registry';
import { allowedMethods, guarded } from '../delegation/chains.ts';
import { configuredEvmReadRpc } from '../server/bridge-read-rpc.ts';
import { RPC_METHOD_UNAVAILABLE } from '../server/public-testnet-rpc.ts';
import type { UserFundedFacts } from '../workflow-runs/execution-groups.ts';
import { createJupiterHttp } from '../server/jupiter-http.ts';
import { createSolanaRpc, solanaRpcOverride } from '../server/solana-rpc.ts';
import { createRouteProviders, createRouterHttp } from '../server/router-providers.ts';
import { batchBridgeProfile, batchBridgeRoutes, type AcrossRoute } from './bridge-calls.ts';
import { bundlerRpc, createBundlerClient, type BundlerClient } from './bundler.ts';
import { readUserFundedConfig } from './config.ts';
import type { UserFundedDeps } from './groups.ts';
import { sponsorshipPort, sponsorshipStorage } from '../gas-sponsorship/runtime.ts';
import { deploymentPriceSource } from '../automations/config.ts';
import { circleDepsOf } from './circle-gas.ts';
import { readCircleGasConfig, readKoraGasConfig } from '../gas-abstraction/config.ts';
import { gaslessSwapChains } from './gasless-groups.ts';
import { koraGasForFlow } from '../gas-abstraction/kora/runtime.ts';

type Env = Readonly<Record<string, string | undefined>>;
/**
 * Review B1/LQ1 (ADR-0010 §4, §5): where a step's OWN flow may pay its network fee in a token (Kora on Solana swaps and transfers, 0x Gasless on
 * Robinhood Chain swaps), whatever the user-funded execution's own switch: read only to warn about a later step on the same chain that still
 * needs the native coin (`gas-abstraction/native-later.ts`). Never a plan input.
 */
function flowTokenGas(env: Env): Pick<UserFundedFacts, 'koraTokenGas' | 'gaslessSwapChains'> {
  const gasless = gaslessSwapChains(env);
  return { ...readKoraGasConfig(env).enabled ? { koraTokenGas: true } : {}, ...gasless.length ? { gaslessSwapChains: gasless } : {} };
}
/**
 * MASTER-003 (P02): where a plain FloFi Wallet address may upgrade itself in its own first Batch Payment: every EVM mainnet this deployment serves, unless the
 * operator turned it off (`FLOFI_FIRST_BATCH=off`: the payment then goes through Circle or a bundler, as before). Each preparation still reads the chain first.
 */
const firstBatchChainsOf = (env: Env, chains: readonly string[]): readonly string[] => env.FLOFI_FIRST_BATCH === 'off' ? [] : chains.filter(c => c.startsWith('eip155:'));
/** The chains where such an address has any way to make it: its own transaction, or a bundler. */
const firstUseChainsOf = (env: Env, chains: readonly string[], bundlers: readonly string[]) => {
  const all = [...new Set([...firstBatchChainsOf(env, chains), ...bundlers])];
  return all.length ? { firstUseChains: all } : {};
};
export type UserFundedRuntime = { readonly facts: UserFundedFacts; readonly deps: UserFundedDeps | null };

/**
 * The deployment's user-funded facts only (no transport is created): the same chains the runtime below serves — Solana when enabled, an EVM
 * chain only with a read RPC, a bundler chain only with both. Used where a plan is described (MCP, channels) without executing anything.
 */
export function userFundedFactsOf(env: Env): UserFundedFacts {
  const config = readUserFundedConfig(env);
  if (!config.enabled) return { enabled: false, code: config.code, chains: [], bundlerChains: [], solanaNonceAccounts: false, ...flowTokenGas(env) };
  const chains = config.chains.filter(c => c.startsWith('solana:') || Boolean(config.rpc[c]));
  const bundlerChains = Object.keys(config.bundlers).filter(c => chains.includes(c) && c.startsWith('eip155:'));
  // ADR-0010 review (C5): where a group's fee may be paid in USDC through Circle (the same chains `circleDepsOf` serves): its plan says "at least".
  const circle = readCircleGasConfig(env), tokenGasChains = circle.enabled ? circle.chains.filter(c => bundlerChains.includes(c)) : [];
  return { enabled: true, code: null, chains, bundlerChains, solanaNonceAccounts: config.solanaNonceAccounts, bridgeRoutes: batchBridgeRoutes(chains, CROSSCHAIN_ROUTER_PROFILES),
    ...tokenGasChains.length ? { tokenGasChains } : {}, ...firstUseChainsOf(env, chains, bundlerChains), ...flowTokenGas(env) };
}
/** The deployment's user-funded facts and transports. Disabled or misconfigured: facts say why, and there are no transports at all. */
export function userFundedRuntime(env: Env, fetchImpl: typeof fetch = fetch, host?: { db: Database; tenantId: string }): UserFundedRuntime {
  const config = readUserFundedConfig(env);
  if (!config.enabled) return { facts: { enabled: false, code: config.code, chains: [], bundlerChains: [], solanaNonceAccounts: false, ...flowTokenGas(env) }, deps: null };
  const evm = new Map<string, ReturnType<typeof guarded>>(), bundlers = new Map<string, BundlerClient>();
  for (const [chain, urls] of Object.entries(config.rpc)) {
    const methodScope = 'user-funded-read';
    const pool = configuredEvmReadRpc(Number(chain.slice('eip155:'.length)), urls, [...allowedMethods(chain, methodScope)], env, fetchImpl);
    const transport = guarded(chain, methodScope, 'PUBLIC', async (method, params, context) => {
      try { return await pool.read(method, params, context); }
      catch (cause) {
        if (cause instanceof Error && (cause.message === 'PUBLIC_RPC_UNAVAILABLE' || cause.message === 'PUBLIC_RPC_HISTORY_UNAVAILABLE'
          || cause.message === RPC_METHOD_UNAVAILABLE && method !== 'eth_simulateV1'))
          throw new Error('DELEGATION_RPC_UNAVAILABLE', { cause });
        throw cause;
      }
    });
    evm.set(chain, { ...transport, withReadProvider: (key, observe, context) => pool.within(key,
      rpc => observe(guarded(chain, methodScope, 'PUBLIC', rpc).rpc), context) });
  }
  for (const [chain, url] of Object.entries(config.bundlers)) if (config.chains.includes(chain) && evm.has(chain))
    bundlers.set(chain, createBundlerClient(Number(chain.slice('eip155:'.length)), bundlerRpc(url, fetchImpl)));
  const solanaEnabled = config.chains.includes(JUPITER_SOLANA_MAINNET.chain);
  const solanaUrl = solanaEnabled ? solanaRpcOverride(env.GRYLOO_SOLANA_RPC_URL, 'USER_FUNDED_SOLANA_RPC_INVALID') ?? JUPITER_SOLANA_MAINNET.rpc : null;
  const chains = config.chains.filter(c => c.startsWith('solana:') || evm.has(c));
  // ADR-0010: Circle's USDC paymaster on the chains the operator enabled (`FLOFI_CIRCLE_USDC_GAS`) that also have a bundler and a read RPC here,
  // priced from the deployment's verified price source; offered only when the owner's native gas falls short (`groups.ts`).
  const circle = circleDepsOf(env, [...bundlers.keys()], () => deploymentPriceSource(env, fetchImpl));
  const facts: UserFundedFacts = { enabled: true, code: null, chains, bundlerChains: [...bundlers.keys()],
    solanaNonceAccounts: config.solanaNonceAccounts, bridgeRoutes: batchBridgeRoutes(chains, CROSSCHAIN_ROUTER_PROFILES),
    // Review C5: a plan counts a group on these chains as "at least" one interaction (two signatures when Circle pays).
    ...circle ? { tokenGasChains: circle.chains } : {}, ...firstUseChainsOf(env, chains, [...bundlers.keys()]), ...flowTokenGas(env) };
  // The Router's own Across adapter per batchable route (read-only quotes and deposit status; pins: the profile's own, never overridden here).
  const http = createRouterHttp(fetchImpl), acrossRoutes = new Map<string, AcrossRoute>();
  const across = (source: string, destination: string): AcrossRoute | null => {
    if (!facts.bridgeRoutes?.includes(`${source}>${destination}`)) return null;
    const key = `${source}>${destination}`, cached = acrossRoutes.get(key);
    if (cached) return cached;
    const profile = batchBridgeProfile(source, destination);
    if (!profile) return null;
    const provider = createRouteProviders({ http, profile, ...env.ACROSS_API_KEY ? { acrossApiKey: env.ACROSS_API_KEY } : {},
      ...env.ACROSS_INTEGRATOR_ID ? { acrossIntegratorId: env.ACROSS_INTEGRATOR_ID } : {} }).across;
    const route: AcrossRoute = { profile, pins: profile.codeSha256, quote: provider.quote, status: provider.status };
    acrossRoutes.set(key, route);
    return route;
  };
  // ADR-0009: network-fee sponsorship of wallet batches — offered only where the operator configured a paymaster; grants are read from the
  // shared PostgreSQL state wherever there is a host (a worker without the configuration still reconciles a batch sponsored by the web tier).
  const sponsorship = host ? sponsorshipPort(env, () => sponsorshipStorage(host)) : null;
  // BUILD-FLOFI-INTEGRATED-FEE-UX-POLISH-001: the platform fee inside a whole-workflow EVM batch, from THIS process's trusted configuration only. The
  // policy modules load on first use (plain-Node runtimes install the backend's source resolution before any workflow code runs); a planner that
  // cannot load leaves the batch available WITHOUT a fee leg (and says so), never fails the workflow.
  const platformFee: UserFundedDeps['platformFee'] = async input => {
    // Charged only under the run's own authorization (0038); a Review preview is planned as the run will be (it records one at creation).
    const authorization = input.group.feeAuthorization !== undefined ? input.group.feeAuthorization : input.group.preview === true ? 'PREVIEW' as const : null;
    try { return (await import('../platform-fee/integrated.ts')).groupFeePlan(env, { ...input, authorization }); }
    // Collection off: nothing to say (the preparation is exactly as without the fee); on: not charged, with the reason.
    catch { return env.FLOFI_PLATFORM_FEE_COLLECTION === 'on' ? { kind: 'NOT_COLLECTED', code: 'PLATFORM_FEE_PLANNER_UNAVAILABLE' } : null; }
  };
  // A frozen leg the planner cannot re-check is never accepted or sent (fail closed: the next preparation carries none).
  const platformFeeStillCollectable: UserFundedDeps['platformFeeStillCollectable'] = async fee => {
    try { return (await import('../platform-fee/integrated.ts')).groupFeeStillCollectable(env, fee); }
    catch { return false; }
  };
  const deps: UserFundedDeps = { chains: facts.chains, evm: chain => evm.get(chain) ?? null, bundler: chain => bundlers.get(chain) ?? null, across, sponsorship, circle, platformFee, platformFeeStillCollectable, firstBatchChains: firstBatchChainsOf(env, chains),
    solana: solanaUrl ? createSolanaRpc(solanaUrl, false) : null,
    jupiter: solanaEnabled ? createJupiterHttp(JUPITER_SOLANA_MAINNET.api + JUPITER_SOLANA_MAINNET.endpoint, env.JUPITER_API_KEY) : null, now: () => new Date(),
    // ADR-0010 §4: Pimlico's Kora fee payer for Solana groups the owner's SOL cannot pay (FLOFI_KORA_TOKEN_GAS=enabled; the public endpoint only).
    kora: solanaEnabled ? koraGasForFlow(env, false) : null };
  return { facts, deps };
}
