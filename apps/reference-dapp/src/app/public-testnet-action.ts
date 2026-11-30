// SPDX-License-Identifier: AGPL-3.0-only
'use server';
import { withFlightOwner } from '../server/flight-access';
import type { SemanticWorkflow } from '@defi-workflow-engine/workflow-contracts';
import { isAbsolute, join } from 'node:path';
import { createPublicTestnetService, publicRecordingEnabled,
  type PublicTestnetService, type PublicRun, type PublicBegin, type PublicGaslessBegin } from '../server/public-testnet-service';
import { baseSepoliaSwapRpc, ethereumSepoliaSwapRpc } from '../server/public-testnet-rpc';
import { cloudFlow, cloudFlowMode, withFlightFlowAccess } from './cloud-flow';
import { integratedFeePlanner } from '../platform-fee/integrated';
import { CATALOG_NETWORK_IDENTITIES } from '../domain/network-registry';
import { CATALOG_NETWORKS, catalogNetworkOfChain, catalogNetworkOfRun, catalogNetworkOfWorkflow, localCatalogNetworkMode, type CatalogNetworkId,
  type CatalogNetworkRuntime } from '../server/catalog-networks';

export type PublicResult<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly code: string };
let service: PublicTestnetService | null = null;
let serviceDir: string | null = null;
function current(): PublicTestnetService {
  if (!publicRecordingEnabled(process.env)) throw new Error('PUBLIC_RECORDING_OFF');
  const dir = process.env.GRYLOO_PUBLIC_TESTNET_JOURNAL!;
  // Base Sepolia and Ethereum Sepolia each have their own chain-bound read client; the authored chain selects one.
  if (!service || serviceDir !== dir) { service = createPublicTestnetService({ rpc: baseSepoliaSwapRpc(process.env.GRYLOO_BASE_SEPOLIA_RPC_URL), rpcs: { 'eip155:11155111': ethereumSepoliaSwapRpc(process.env.GRYLOO_ETHEREUM_SEPOLIA_RPC_URL) }, journalDir: dir }); serviceDir = dir; }
  return service;
}
/**
 * BUILD-RH-002 / BUILD-BASE-001: catalog-network mainnet swaps (Robinhood Chain `rhs-`, Base `bas-`) on the same shared swap service, each
 * with its own runtime from the catalog-network registry. Live public reads need the network's `GRYLOO_<NETWORK>_MAINNET=live` in local
 * development (hosted deployments use the cloud flow); automated tests use only the loopback harness. Journal: `$<journal root>/swap`.
 */
const catalogServices = new Map<CatalogNetworkId, PublicTestnetService>();
function catalogService(network: CatalogNetworkRuntime): PublicTestnetService {
  const mode = localCatalogNetworkMode(network, process.env);
  if (mode === 'off') throw new Error(network.disabledCode);
  const dir = process.env[network.journalEnv];
  if (!dir || !isAbsolute(dir)) throw new Error(network.storageCode);
  let service = catalogServices.get(network.id);
  if (!service) {
    service = createPublicTestnetService({ rpc: async () => { throw new Error('PUBLIC_NETWORK_UNAVAILABLE'); },
      rpcs: { [network.chain]: network.rpc(mode, process.env) }, journalDir: join(dir, 'swap'), idPrefix: network.prefixes.swap,
      catalog: network.swapRuntime(mode, process.env, network.catalogFor(mode)),
      // BUILD-FLOFI-INTEGRATED-FEE-UX-POLISH-001: the platform fee inside the swap (the trusted server configuration).
      feePlan: integratedFeePlanner(process.env) });
    catalogServices.set(network.id, service);
  }
  return service;
}
function code(error: unknown): string {
  const message = error instanceof Error ? error.message : '';
  return /^[A-Z][A-Z0-9_]{2,63}$/.test(message) ? message : 'PUBLIC_INTERNAL_ERROR';
}
async function run<T>(method: string, args: readonly unknown[], action: (service: PublicTestnetService) => T | Promise<T>,
  network: CatalogNetworkRuntime | null = catalogNetworkOfRun(args[0], 'swap')): Promise<PublicResult<T>> {
  // Cloud deployment: the remote Flofi API (BUILD-CLOUD-001) or the embedded PostgreSQL runtime (BUILD-CLOUD-PARITY-001).
  const cloud = await cloudFlow<T>(network ? network.flows.swap : 'base-sepolia-swap', method, args);
  if (cloud) return cloud;
  try { return { ok: true, value: await action(network ? catalogService(network) : current()) }; }
  catch (error) { return { ok: false, code: code(error) }; }
}
const id = (value: unknown) => typeof value === 'string' && /^(pub|rhs|bas|ars|ets)-[0-9a-f]{24}$/.test(value) ? value : (() => { throw new Error('INPUT_INVALID'); })();
export async function publicPrepare(workflow: SemanticWorkflow, account?: string): Promise<PublicResult<PublicRun>> {
  return withFlightFlowAccess(async () => {
  // The authored swap's chain selects the deployment: a catalog network (Base's USDC ⇄ WETH reference swap included), else the testnets.
  return run('prepare', account ? [workflow, account] : [workflow], service => service.prepare(workflow, account), catalogNetworkOfWorkflow(workflow, 'asset.swap.exact-input'));

  });
}
export async function publicRefresh(executionId: string): Promise<PublicResult<PublicRun>> {
  return withFlightFlowAccess(async () => {
  return run('refresh', [executionId], service => service.refresh(id(executionId)));

  });
}
export async function publicReview(executionId: string, manifestHash: string): Promise<PublicResult<PublicRun>> {
  return withFlightFlowAccess(async () => {
  return run('review', [executionId, manifestHash], service => service.review(id(executionId), manifestHash));

  });
}
export async function publicBegin(executionId: string, account: string): Promise<PublicResult<PublicBegin>> {
  return withFlightFlowAccess(async () => {
  return run('begin', [executionId, account], service => service.begin(id(executionId), account));

  });
}
export async function publicReport(executionId: string, attemptId: string,
  result: { kind: 'HASH'; txHash: string } | { kind: 'REJECTED' | 'UNKNOWN' }): Promise<PublicResult<PublicRun>> {
  return withFlightOwner(async () => {
  return run('report', [executionId, attemptId, result], service => service.report(id(executionId), attemptId, result));

  });
}
/**
 * BUILD-FLOFI-GAS-ABSTRACTION-MULTICHAIN-003 (ADR-0010 §5): a reviewed Robinhood Chain swap whose fee 0x takes out of the trade. `begin` hands back
 * exactly the reviewed typed data for the owner's wallet; `submit` relays the owner's two signatures to 0x once (the server verifies them first);
 * `report` records a declined prompt. The browser never talks to 0x and never holds the 0x key.
 */
const gaslessAttempt = (value: unknown) => typeof value === 'string' && /^rhs-[0-9a-f]{24}\.gasless\.[1-8]$/.test(value) ? value : (() => { throw new Error('INPUT_INVALID'); })();
const typedSignature = (value: unknown) => typeof value === 'string' && /^0x[0-9a-fA-F]{130}$/.test(value);
export async function publicBeginGasless(executionId: string, account: string): Promise<PublicResult<PublicGaslessBegin>> {
  return withFlightFlowAccess(async () => run('beginGasless', [executionId, account], service => service.beginGasless(id(executionId), account)));
}
export async function publicSubmitGasless(executionId: string, attemptId: string, signatures: { readonly trade: string; readonly approval: string | null }):
  Promise<PublicResult<PublicRun>> {
  return withFlightFlowAccess(async () => {
    if (!signatures || !typedSignature(signatures.trade) || !(signatures.approval === null || typedSignature(signatures.approval))) return { ok: false, code: 'INPUT_INVALID' };
    const clean = { trade: signatures.trade, approval: signatures.approval };
    return run('submitGasless', [executionId, attemptId, clean], service => service.submitGasless(id(executionId), gaslessAttempt(attemptId), clean));
  });
}
export async function publicReportGasless(executionId: string, attemptId: string, result: { readonly kind: 'REJECTED' | 'ABANDONED' }): Promise<PublicResult<PublicRun>> {
  return withFlightOwner(async () => {
    const clean = { kind: result?.kind === 'ABANDONED' ? 'ABANDONED' as const : 'REJECTED' as const };
    return run('reportGasless', [executionId, attemptId, clean], service => service.reportGasless(id(executionId), gaslessAttempt(attemptId), clean));
  });
}
export async function publicObserve(executionId: string): Promise<PublicResult<PublicRun>> {
  return withFlightOwner(async () => {
  return run('observe', [executionId], service => service.observe(id(executionId)));

  });
}
export async function publicStatus(executionId: string): Promise<PublicResult<PublicRun>> {
  return withFlightOwner(async () => {
  return run('status', [executionId], service => service.load(id(executionId)));

  });
}
async function testnetSwapAvailable(): Promise<boolean> {
  const cloud = await cloudFlowMode('base-sepolia-swap');
  if (cloud) return cloud === 'live';
  return publicRecordingEnabled(process.env);
}
export async function publicAvailability(): Promise<boolean> {
  return withFlightFlowAccess(testnetSwapAvailable);
}
/** BUILD-RH-002 / BUILD-BASE-001: whether this instance serves a catalog network's mainnet swaps (live or the MOCKED loopback harness). */
async function catalogSwapAvailable(chain: string): Promise<boolean> {
  const network = catalogNetworkOfChain(chain);
  if (!network) return false;
  const cloud = await cloudFlowMode(network.flows.swap);
  if (cloud) return cloud !== 'off';
  const dir = process.env[network.journalEnv];
  return localCatalogNetworkMode(network, process.env) !== 'off' && Boolean(dir && isAbsolute(dir));
}
export async function catalogSwapAvailability(chain: string): Promise<boolean> {
  return withFlightFlowAccess(() => catalogSwapAvailable(chain));
}
/** One authorized read for the swap store's initial view, with each network's own deployment checks. */
export async function publicSwapAvailability(): Promise<{ testnet: boolean; catalogs: Record<string, boolean> }> {
  return withFlightFlowAccess(async () => {
    const [testnet, catalogs] = await Promise.all([
      testnetSwapAvailable(),
      Promise.all(CATALOG_NETWORK_IDENTITIES.map(async ({ chain }) => [chain, await catalogSwapAvailable(chain)] as const)),
    ]);
    return { testnet, catalogs: Object.fromEntries(catalogs) };
  });
}
/** BUILD-RH-002: whether this instance serves Robinhood Chain mainnet swaps (live or the MOCKED loopback harness). */
export async function robinhoodSwapAvailability(): Promise<boolean> {
  return withFlightFlowAccess(() => catalogSwapAvailable(CATALOG_NETWORKS.robinhood.chain));
}
