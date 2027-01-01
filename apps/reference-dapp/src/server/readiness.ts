// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-CLOUD-PARITY-001: a bounded, non-secret readiness report for one deployment (served at `/api/flofi/readiness`).
 *
 * It answers "what is this deployment wired to?" without the hosting dashboard: the runtime kind, whether its database and
 * schema are usable, its tenant, each flow's enablement, whether the wallet session and Copilot are configured and, on request,
 * whether each public network endpoint the flows would use answers with the expected chain identity.
 *
 * It never returns a URL (an RPC URL may embed a credential), a key, a connection string, an upstream message or a stack trace:
 * only fixed labels, upper-case codes, chain ids, block numbers and latencies. Results are cached briefly per instance so the
 * public endpoint cannot be used to amplify provider traffic.
 *
 * BUILD-FLOFI-SECURITY-HARDENING-001: unauthenticated callers receive only `publicReadiness` (service, ok, checkedAt and the deployed commit of
 * this public repository, which release runbooks compare); the full report and the outbound network probe need the operator's readiness
 * token (`readinessDetailAuthorized`, `FLOFI_READINESS_TOKEN`). Branch, region, runtime, tenant, schema, flows, Copilot mode, simulation
 * capacity and endpoint kinds are operational reconnaissance, and the probe spends paid RPC quota.
 */
import { whereAvalanche } from '@defi-workflow-engine/workflow-contracts';
import { AVALANCHE_C_CHAIN, EVM_NETWORKS, AAVE_V3_BASE_SEPOLIA, AAVE_V3_ETHEREUM_SEPOLIA, CROSSCHAIN_ROUTER_BASE_ARBITRUM as ROUTER, CROSSCHAIN_ROUTER_BASE_SEPOLIA_ARBITRUM_SEPOLIA as ROUTER_TESTNET,
  JUPITER_SOLANA_MAINNET, ORCA_WHIRLPOOLS_DEVNET, ROBINHOOD_TESTNET_TRANSFER } from '@defi-workflow-engine/action-registry';
import type { FlowName } from '../../backend/flows.ts';
import { copilotConfig, copilotTuning } from './copilot-service.ts';
import { copilotConfiguredMode } from './copilot-providers.ts';
import { deploymentEnvironment, isHostedDeployment, type DeploymentEnvironment } from './deployment.ts';
import { cloudFlowMode, embeddedRuntime, flowRuntimeKind, type FlowRuntimeKind } from './flow-runtime.ts';
import { cloudApiBaseUrl } from './cloud-api-client.ts';
import { baseSepoliaRpcUrl } from './public-testnet-rpc.ts';
import { configuredEvmReadRpc } from './bridge-read-rpc.ts';
import type { Rpc } from './public-testnet-service.ts';
import { routerRpcUrl } from './router-runtime.ts';
import { solanaRpcOverride } from './solana-rpc.ts';
import { supplyRpcUrl } from './supply-rpc.ts';
import { transferRpcUrl } from './robinhood-rpc.ts';
import { walletSessionKey } from './wallet-session.ts';
import { readUserFundedConfig } from '../user-funded/config.ts';
import { readEditorRunConfig } from '../editor/approval.ts';
import { simulationAdmission } from '../platform/preview.ts';
import { simulationFailureKind } from '../user-funded/batch-simulation.ts';
import { createHash, timingSafeEqual } from 'node:crypto';

type Env = Readonly<Record<string, string | undefined>>;
const CODE = /^[A-Z][A-Z0-9_]{2,80}$/;
const code = (error: unknown, fallback: string) => error instanceof Error && CODE.test(error.message) ? error.message : fallback;
export const READINESS_FLOWS: readonly FlowName[] = Object.freeze(['base-sepolia-swap', 'uniswap-liquidity', 'aave-supply', 'robinhood-transfer',
  'crosschain-router-testnet', 'solana-devnet-swap', 'orca-liquidity', 'lending-composition', 'crosschain-router', 'jupiter-swap', 'orca-liquidity-mainnet', 'meteora-liquidity-mainnet',
  'solana-transfer', 'solana-devnet-transfer',
  // BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: Solana lending (Kamino Lend, Jupiter Lend), each with its own enablement.
  'kamino-lending', 'jupiter-lend',
  // BUILD-FLOFI-JUPITER-PERPS-HACKATHON-001: Jupiter Perps on Solana mainnet-beta, with its own enablement.
  'jupiter-perps']);

/**
 * Whether an EVM endpoint answers `eth_simulateV1` (read-only, one empty call at the latest block). SUPPORTED: it simulated; UNSUPPORTED: the
 * node refused the METHOD (user-funded batches with Aave calls are then refused on that chain, never signed blind); UNKNOWN: anything else
 * (throttled, lagging, unreachable) — never reported as support.
 */
export type SimulationSupport = 'SUPPORTED' | 'UNSUPPORTED' | 'UNKNOWN';
export type NetworkStatus = { readonly status: 'REACHABLE' | 'WRONG_CHAIN' | 'UNREACHABLE' | 'RATE_LIMITED' | 'CONFIGURATION_INVALID';
  readonly chain: string; readonly endpoint: 'PUBLIC_DEFAULT' | 'DEPLOYMENT_OVERRIDE'; readonly block?: number; readonly latencyMs?: number;
  readonly simulateV1?: SimulationSupport };
export type Readiness = {
  readonly service: 'flofi-web'; readonly ok: boolean; readonly checkedAt: string;
  readonly deployment: { readonly environment: DeploymentEnvironment; readonly hosted: boolean; readonly commit: string | null; readonly branch: string | null; readonly region: string | null };
  readonly runtime: { readonly kind: FlowRuntimeKind; readonly status: string; readonly tenant: string | null; readonly schemaVersion: number | null };
  readonly session: { readonly status: string };
  readonly copilot: { readonly mode: string };
  readonly flows: Readonly<Partial<Record<FlowName, string>>>;
  /** Supported user-facing capabilities that never run on a hosted deployment, with the reason code. */
  readonly localOnly: Readonly<Record<string, string>>;
  readonly networks?: Readonly<Record<string, NetworkStatus>>;
  /**
   * P0 catalog reliability (P0-F): THIS service's own multi-step workflow gates. Every web gate (Editor, Chat, MCP, `/approve`, Developer API)
   * reads the web tier's environment, never the worker's: `FLOFI_WORKFLOW_RUNS=enabled` on the Railway worker alone leaves every multi-step
   * workflow refused here. Fixed labels and codes only.
   */
  readonly workflows: { readonly runs: 'ENABLED' | 'DISABLED'; readonly userFunded: string; readonly editorRuns: string;
    readonly simulation: { readonly slots: number; readonly waitMs: number } };
};

type Probe = { readonly name: string; readonly chain: string; readonly kind: 'evm'; readonly chainId: number; readonly url: () => string; readonly override: string | undefined;
    /** Also ask whether the endpoint offers `eth_simulateV1` (mainnet endpoints whose flows or user-funded batches simulate with it). */
    readonly simulate?: boolean; readonly read?: (fetcher: typeof fetch) => Rpc }
  | { readonly name: string; readonly chain: string; readonly kind: 'solana'; readonly genesisHash: string; readonly url: () => string; readonly override: string | undefined };
/** The endpoints the flows themselves would call, resolved by the flows' own configuration functions. */
export function readinessProbes(env: Env): readonly Probe[] {
  const solana = (value: string | undefined, fallback: string) => solanaRpcOverride(value, 'CONFIGURATION_INVALID') ?? fallback;
  return [
    { name: 'base-sepolia', chain: 'eip155:84532', kind: 'evm', chainId: 84532, override: env.GRYLOO_BASE_SEPOLIA_RPC_URL, url: () => baseSepoliaRpcUrl(env.GRYLOO_BASE_SEPOLIA_RPC_URL) },
    { name: 'base-sepolia-aave', chain: 'eip155:84532', kind: 'evm', chainId: 84532, override: env.GRYLOO_BASE_SEPOLIA_RPC_URL, url: () => supplyRpcUrl(AAVE_V3_BASE_SEPOLIA, env.GRYLOO_BASE_SEPOLIA_RPC_URL) },
    { name: 'ethereum-sepolia', chain: 'eip155:11155111', kind: 'evm', chainId: 11155111, override: env.GRYLOO_ETHEREUM_SEPOLIA_RPC_URL,
      url: () => supplyRpcUrl(AAVE_V3_ETHEREUM_SEPOLIA, env.GRYLOO_ETHEREUM_SEPOLIA_RPC_URL) },
    { name: 'arbitrum-sepolia', chain: 'eip155:421614', kind: 'evm', chainId: 421614, override: env.GRYLOO_ARBITRUM_SEPOLIA_RPC_URL,
      url: () => routerRpcUrl(env.GRYLOO_ARBITRUM_SEPOLIA_RPC_URL, ROUTER_TESTNET.destination.rpc) },
    { name: 'robinhood-testnet', chain: ROBINHOOD_TESTNET_TRANSFER.chain, kind: 'evm', chainId: ROBINHOOD_TESTNET_TRANSFER.chainId, override: undefined,
      url: () => transferRpcUrl(ROBINHOOD_TESTNET_TRANSFER, undefined) },
    { name: 'solana-devnet', chain: ORCA_WHIRLPOOLS_DEVNET.chain, kind: 'solana', genesisHash: ORCA_WHIRLPOOLS_DEVNET.genesisHash, override: env.GRYLOO_SOLANA_DEVNET_RPC_URL,
      url: () => solana(env.GRYLOO_SOLANA_DEVNET_RPC_URL, ORCA_WHIRLPOOLS_DEVNET.rpc) },
    // Mainnets are probed read-only because their flows offer read-only Simulate/Review; nothing here enables execution.
    { name: 'base', chain: ROUTER.source.chain, kind: 'evm', chainId: ROUTER.source.chainId, override: env.GRYLOO_BASE_RPC_URL, simulate: true,
      url: () => routerRpcUrl(env.GRYLOO_BASE_RPC_URL, ROUTER.source.rpc) },
    { name: 'ethereum', chain: 'eip155:1', kind: 'evm', chainId: 1, override: env.GRYLOO_ETHEREUM_RPC_URL, simulate: true,
      url: () => routerRpcUrl(env.GRYLOO_ETHEREUM_RPC_URL, 'https://ethereum-rpc.publicnode.com') },
    { name: 'arbitrum', chain: ROUTER.destination.chain, kind: 'evm', chainId: ROUTER.destination.chainId, override: env.GRYLOO_ARBITRUM_RPC_URL, simulate: true,
      url: () => routerRpcUrl(env.GRYLOO_ARBITRUM_RPC_URL, ROUTER.destination.rpc) },
    { name: 'solana', chain: JUPITER_SOLANA_MAINNET.chain, kind: 'solana', genesisHash: JUPITER_SOLANA_MAINNET.genesisHash, override: env.GRYLOO_SOLANA_RPC_URL,
      url: () => solana(env.GRYLOO_SOLANA_RPC_URL, JUPITER_SOLANA_MAINNET.rpc) },
    // BUILD-FLOFI-AVALANCHE-001: no `simulate`: nothing FloFi runs there needs `eth_simulateV1`, which its nodes do not have.
    ...whereAvalanche({ name: 'avalanche', chain: AVALANCHE_C_CHAIN.chain, kind: 'evm' as const, chainId: AVALANCHE_C_CHAIN.chainId, override: env.GRYLOO_AVALANCHE_RPC_URL,
      url: () => routerRpcUrl(env.GRYLOO_AVALANCHE_RPC_URL, AVALANCHE_C_CHAIN.rpc) }),
    ...userFundedProbes(env),
  ];
}
const USER_FUNDED_NAMES: Readonly<Record<string, string>> = Object.freeze(Object.fromEntries(EVM_NETWORKS.profiles.map(({ chain, rpc }) => [chain, rpc.configuration.toLowerCase()])));
/**
 * P0 universal execution: the read endpoints user-funded groups simulate their wallet batches on (`FLOFI_USER_FUNDED_RPC_<id>`, else
 * `FLOFI_DELEGATION_RPC_<id>` and the bridge's configured fallbacks), for every opted-in EVM chain. A chain whose primary endpoint is
 * missing is reported CONFIGURATION_INVALID.
 */
function userFundedProbes(env: Env): readonly Probe[] {
  const config = readUserFundedConfig(env);
  if (!config.enabled) return [];
  return config.chains.filter(chain => chain.startsWith('eip155:')).map(chain => {
    const chainId = Number(chain.slice('eip155:'.length)), urls = config.rpc[chain], override = urls?.[0];
    return { name: `user-funded-${USER_FUNDED_NAMES[chain] ?? chainId}`, chain, kind: 'evm' as const, chainId, override, simulate: true,
      url: () => { if (!override) throw new Error('CONFIGURATION_INVALID'); return override; },
      ...urls ? { read: (fetcher: typeof fetch) => configuredEvmReadRpc(chainId, urls, ['eth_chainId', 'eth_blockNumber', 'eth_simulateV1'], env, fetcher).read } : {} };
  });
}
/** One read-only `eth_simulateV1` of an empty call from and to a precompile-free placeholder address, at the latest block. */
const SIMULATE_PROBE = [{ blockStateCalls: [{ calls: [{ from: '0x' + '0'.repeat(39) + '1', to: '0x' + '0'.repeat(39) + '1', data: '0x', value: '0x0' }] }],
  validation: false, traceTransfers: false, returnFullTransactions: false }, 'latest'] as const;
async function configuredSimulationSupport(rpc: Rpc): Promise<SimulationSupport> {
  try {
    const result = await rpc('eth_simulateV1', SIMULATE_PROBE);
    return Array.isArray(result) && result.length === 1 ? 'SUPPORTED' : 'UNKNOWN';
  } catch (error) {
    return error instanceof Error && simulationFailureKind(error.message) === 'UNSUPPORTED' ? 'UNSUPPORTED' : 'UNKNOWN';
  }
}
async function simulationSupport(url: string, fetcher: typeof fetch): Promise<SimulationSupport> {
  try {
    const response = await fetcher(url, { method: 'POST', cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(5_000),
      headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_simulateV1', params: SIMULATE_PROBE }) });
    if (response.status === 429) return 'UNKNOWN';
    const text = await response.text();
    if (text.length > 65_536) return 'UNKNOWN';
    const value = JSON.parse(text) as { result?: unknown; error?: { code?: unknown; message?: unknown } } | null;
    if (value && Array.isArray(value.result) && value.result.length === 1) return 'SUPPORTED';
    const error = value?.error;
    if (error && (error.code === -32601 || simulationFailureKind(typeof error.message === 'string' ? error.message : '') === 'UNSUPPORTED')) return 'UNSUPPORTED';
    return 'UNKNOWN';
  } catch { return 'UNKNOWN'; }
}
async function probe(target: Probe, fetcher: typeof fetch, now: () => number): Promise<NetworkStatus> {
  const base = { chain: target.chain, endpoint: target.override ? 'DEPLOYMENT_OVERRIDE' as const : 'PUBLIC_DEFAULT' as const };
  let url: string;
  try { url = target.url(); } catch { return { ...base, status: 'CONFIGURATION_INVALID' }; }
  const rpc = async (method: string) => {
    const response = await fetcher(url, { method: 'POST', cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(5_000),
      headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params: [] }) });
    if (response.status === 429) throw new Error('RATE_LIMITED');
    const text = await response.text();
    if (!response.ok || text.length > 65_536) throw new Error('UNREACHABLE');
    const value = JSON.parse(text) as { result?: unknown };
    if (!value || typeof value !== 'object' || !('result' in value)) throw new Error('UNREACHABLE');
    return value.result;
  };
  const started = now(), configured = target.kind === 'evm' ? target.read?.(fetcher) : undefined;
  try {
    if (target.kind === 'evm') {
      const read = configured ?? rpc;
      const id = await read('eth_chainId', []);
      if (typeof id !== 'string' || !/^0x[0-9a-fA-F]{1,16}$/.test(id) || BigInt(id) !== BigInt(target.chainId)) return { ...base, status: 'WRONG_CHAIN' };
      const block = await read('eth_blockNumber', []);
      const latencyMs = now() - started;
      return { ...base, status: 'REACHABLE', ...typeof block === 'string' && /^0x[0-9a-fA-F]{1,16}$/.test(block) ? { block: Number(BigInt(block)) } : {}, latencyMs,
        ...target.simulate ? { simulateV1: await (configured ? configuredSimulationSupport(configured) : simulationSupport(url, fetcher)) } : {} };
    }
    if (await rpc('getGenesisHash') !== target.genesisHash) return { ...base, status: 'WRONG_CHAIN' };
    const height = await rpc('getBlockHeight');
    return { ...base, status: 'REACHABLE', ...Number.isSafeInteger(height) ? { block: height as number } : {}, latencyMs: now() - started };
  } catch (error) {
    return { ...base, status: error instanceof Error && error.message === 'WRONG_PROVIDER_CHAIN' ? 'WRONG_CHAIN'
      : error instanceof Error && (error.message === 'RATE_LIMITED' || 'rpcErrorCode' in error && [429, -32005, -32007, -32011, -32016].includes(Number(error.rpcErrorCode)))
        ? 'RATE_LIMITED' : 'UNREACHABLE' };
  }
}

/** Capabilities that are user-facing locally but deliberately never run on a hosted deployment (see the cloud parity matrix). */
const LOCAL_ONLY: Readonly<Record<string, string>> = Object.freeze({
  'across-mocked-demo': 'ACROSS_MOCKED_DEMO_LOCAL_ONLY', 'cow-mocked-loopback': 'COW_OFF', 'lifi-bridge-mocked': 'BRIDGE_OFF', 'local-fork-modes': 'LOCAL_FORK_ONLY' });

/** The runtime this deployment serves with, and whether it is usable now (one bounded probe, no flow or network probing). */
async function runtimeReadiness(env: Env, fetcher: typeof fetch): Promise<Readiness['runtime']> {
  const kind = flowRuntimeKind(env);
  let runtime: Readiness['runtime'] = { kind, status: kind === 'local' ? 'LOCAL_DEVELOPMENT' : 'NOT_CONFIGURED', tenant: null, schemaVersion: null };
  if (kind === 'embedded') {
    try { const host = await embeddedRuntime(env); await host.ping(); runtime = { kind, status: 'READY', tenant: host.tenantId, schemaVersion: host.schemaVersion }; }
    catch (error) { runtime = { kind, status: code(error, 'CLOUD_RUNTIME_UNAVAILABLE'), tenant: null, schemaVersion: null }; }
  } else if (kind === 'remote') {
    let status = 'CLOUD_API_UNAVAILABLE';
    try {
      const base = cloudApiBaseUrl(env)!;
      const target = new URL('readyz', base.href.endsWith('/') ? base : new URL(base.href + '/'));
      const response = await fetcher(target, { cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(10_000) });
      if (response.ok && (await response.json() as { ok?: unknown }).ok === true) status = 'READY';
    } catch { /* reported as unavailable; the URL is never echoed */ }
    runtime = { kind, status, tenant: null, schemaVersion: null };
  }
  return runtime;
}
const runtimeOk = (runtime: Readiness['runtime']) => runtime.status === 'READY' || runtime.status === 'LOCAL_DEVELOPMENT';
const deployedCommit = (env: Env) => /^[0-9a-f]{7,40}$/.test(env.VERCEL_GIT_COMMIT_SHA ?? '') ? env.VERCEL_GIT_COMMIT_SHA! : null;

/** What anyone may read: whether this deployment can serve, and which commit of the public repository it runs. */
export type PublicReadiness = { readonly service: 'flofi-web'; readonly ok: boolean; readonly checkedAt: string; readonly deployment: { readonly commit: string | null } };
export async function publicReadiness(options: { readonly env?: Env; readonly fetcher?: typeof fetch; readonly now?: () => number } = {}): Promise<PublicReadiness> {
  const env = options.env ?? process.env, runtime = await runtimeReadiness(env, options.fetcher ?? fetch);
  return { service: 'flofi-web', ok: runtimeOk(runtime), checkedAt: new Date((options.now ?? Date.now)()).toISOString(), deployment: { commit: deployedCommit(env) } };
}
/** At least 32 characters, compared by digest in constant time. Unset: no caller is authorized (the public answer still works). */
export function readinessDetailAuthorized(authorization: string | null, env: Env = process.env): boolean {
  const token = env.FLOFI_READINESS_TOKEN ?? '', presented = /^Bearer (\S{1,512})$/.exec(authorization ?? '')?.[1];
  if (token.length < 32 || !presented) return false;
  const digest = (value: string) => createHash('sha256').update(value).digest();
  return timingSafeEqual(digest(presented), digest(token));
}

export async function readiness(options: { readonly env?: Env; readonly networks?: boolean; readonly fetcher?: typeof fetch; readonly now?: () => number } = {}): Promise<Readiness> {
  const env = options.env ?? process.env, fetcher = options.fetcher ?? fetch, now = options.now ?? Date.now, kind = flowRuntimeKind(env);
  const runtime = await runtimeReadiness(env, fetcher);
  let session = 'CONFIGURED';
  try { walletSessionKey(env); if (!env.FLOFI_SESSION_SECRET && !env.API_AUTH_TOKEN) session = 'LOCAL_PROCESS_KEY'; } catch (error) { session = code(error, 'WALLET_SESSION_NOT_CONFIGURED'); }
  // BUILD-ADMIN-AI-PROVIDERS-001: an Anthropic-only live Copilot reads live (its settings are the Admin's; OPENAI_COPILOT_* tuning does not apply).
  const configured = copilotConfiguredMode(env), anthropicOnly = configured === 'live' && copilotConfig(env).mode === 'unavailable';
  const copilotMode = configured === 'live' && !anthropicOnly && !copilotTuning(env) ? 'unavailable' : configured;
  const flows: Partial<Record<FlowName, string>> = {};
  // A runtime that is not ready serves no flow: every flow reads `off` without probing further.
  if (kind !== 'local') await Promise.all(READINESS_FLOWS.map(async flow => {
    flows[flow] = runtime.status === 'READY' ? await cloudFlowMode(flow, env, fetcher) ?? 'off' : 'off';
  }));
  const networks: Record<string, NetworkStatus> = {};
  // Different hosts, probed concurrently: the report stays within one serverless invocation even when every endpoint times out.
  if (options.networks) for (const [name, status] of await Promise.all(readinessProbes(env).map(async target => [target.name, await probe(target, fetcher, now)] as const)))
    networks[name] = status;
  const hosted = isHostedDeployment(env);
  const runs = env.FLOFI_WORKFLOW_RUNS === 'enabled', userFunded = readUserFundedConfig(env);
  let editorRuns: string;
  try { const editor = readEditorRunConfig(env); editorRuns = editor.enabled ? 'ENABLED' : editor.code; } catch (error) { editorRuns = code(error, 'EDITOR_RUNS_CONFIGURATION_INVALID'); }
  const workflows: Readiness['workflows'] = { runs: runs ? 'ENABLED' : 'DISABLED',
    // User-funded groups run only inside workflow runs: enabled without them is reported as ineffective, never as available.
    userFunded: userFunded.enabled ? runs ? 'ENABLED' : 'INEFFECTIVE_WORKFLOW_RUNS_DISABLED' : userFunded.code, editorRuns, simulation: simulationAdmission(env) };
  return { service: 'flofi-web', ok: runtimeOk(runtime), checkedAt: new Date(now()).toISOString(),
    deployment: { environment: deploymentEnvironment(env), hosted, commit: deployedCommit(env),
      branch: env.VERCEL_GIT_COMMIT_REF && env.VERCEL_GIT_COMMIT_REF.length <= 200 ? env.VERCEL_GIT_COMMIT_REF : null,
      region: /^[a-z0-9]{2,12}$/.test(env.VERCEL_REGION ?? '') ? env.VERCEL_REGION! : null },
    runtime, session: { status: session }, copilot: { mode: copilotMode }, flows, localOnly: hosted ? LOCAL_ONLY : {}, ...options.networks ? { networks } : {}, workflows };
}

/** Per-instance cache (performance only) of the public answer: at most one runtime probe every 15 s, shared by concurrent requests. */
const PUBLIC_CACHE = Symbol.for('flofi.readiness.public');
export function cachedPublicReadiness(): Promise<PublicReadiness> {
  const holder = globalThis as unknown as Record<symbol, { at: number; value: Promise<PublicReadiness> } | undefined>, hit = holder[PUBLIC_CACHE];
  if (hit && Date.now() - hit.at < 15_000) return hit.value;
  const value = publicReadiness().catch(error => { holder[PUBLIC_CACHE] = undefined; throw error; });
  holder[PUBLIC_CACHE] = { at: Date.now(), value };
  return value;
}
/** Per-instance cache (performance only): at most one computation per variant every 15 s, shared by concurrent requests. */
const CACHE = Symbol.for('flofi.readiness');
export function cachedReadiness(networks: boolean): Promise<Readiness> {
  const holder = globalThis as unknown as Record<symbol, Map<boolean, { at: number; value: Promise<Readiness> }> | undefined>;
  const cache = holder[CACHE] ??= new Map(), hit = cache.get(networks);
  if (hit && Date.now() - hit.at < 15_000) return hit.value;
  const value = readiness({ networks }).catch(error => { cache.delete(networks); throw error; });
  cache.set(networks, { at: Date.now(), value });
  return value;
}
