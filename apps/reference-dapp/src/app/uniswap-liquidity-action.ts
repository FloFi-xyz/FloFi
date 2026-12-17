// SPDX-License-Identifier: AGPL-3.0-only
'use server';
import { withFlightAccess, withFlightOwner } from '../server/flight-access';
import { readFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import type { SemanticWorkflow } from '@defi-workflow-engine/workflow-contracts';
import { createFileExecutionStorage } from '@defi-workflow-engine/reference-executor';
import { createUniswapLiquidityService, type UniswapLiquidityService, type UniswapWalletDiagnostic } from '../server/uniswap-liquidity-service';
import type { UniswapPositionRecord, UniswapPositionRequest } from '../server/uniswap-position-service';
import { forgetWalletPositions } from '../server/defi-positions-cache';
import { baseSepoliaLiquidityRpc, createBaseSepoliaReadRpc, ethereumSepoliaSwapRpc, UNISWAP_LIQUIDITY_RPC_METHODS } from '../server/public-testnet-rpc';
import { UNI_MOCK_CATALOG_PINS, UNI_MOCK_CODE_PINS, UNI_MOCK_RPC_URL } from '../server/uniswap-liquidity-mock';
import { cloudFlow, cloudFlowMode } from './cloud-flow';
import { CATALOG_NETWORKS, catalogNetworkOfChain, catalogNetworkOfRun, catalogNetworkOfWorkflow, localCatalogNetworkMode, type CatalogNetworkId,
  type CatalogNetworkRuntime } from '../server/catalog-networks';

/**
 * BUILD-UNISWAP-LIQUIDITY-PUBLIC: Uniswap v3 liquidity on Base Sepolia with test tokens. Simulation and Review are read-only;
 * each approval and the mint need the owner's Review, Execute click and wallet signature. Flofi never signs or sends.
 * Deployed: forwards the identical contract to the Flofi API (PostgreSQL, workers). Local: the same service on files.
 */
type Mode = 'live' | 'harness' | 'off';
function localMode(): Mode {
  if (process.env.GRYLOO_UNISWAP_LIQUIDITY_HARNESS === 'MOCKED_LOOPBACK_ONLY') return 'harness';
  return process.env.GRYLOO_UNISWAP_LIQUIDITY_TESTNET === 'live' ? 'live' : 'off';
}
/**
 * BUILD-FLOFI-LIQUIDITY-EXECUTION-UX-FIX-001 (EXEC-01), MOCKED loopback harness only: the browser suite moves the harness chain and this
 * service's clock forward together (`advanceUniswapHarness`), so a Review can expire between two wallet requests without waiting minutes.
 * The offset sits next to the disposable journal; a live or deployed service never reads it (it always uses the wall clock).
 */
function harnessClock(journalDir: string): () => Date {
  const offsetOf = () => { try { return Number(readFileSync(`${journalDir}.clock`, 'utf8')); } catch { return 0; } };
  return () => {
    const offset = offsetOf();
    return new Date(Date.now() + (Number.isSafeInteger(offset) && offset >= 0 && offset <= 86_400_000 ? offset : 0));
  };
}
let service: UniswapLiquidityService | null = null;
function current(): UniswapLiquidityService {
  const mode = localMode();
  if (mode === 'off') throw new Error('UNISWAP_LIQUIDITY_PUBLIC_TESTNET_NOT_ENABLED');
  const journalDir = process.env.GRYLOO_UNISWAP_LIQUIDITY_JOURNAL;
  if (!journalDir || !isAbsolute(journalDir)) throw new Error('UNISWAP_LIQUIDITY_STORAGE_NOT_CONFIGURED');
  service ??= createUniswapLiquidityService({ storage: createFileExecutionStorage(journalDir, 'UNISWAP_LIQUIDITY_BUSY'),
    rpc: mode === 'harness' ? createBaseSepoliaReadRpc(UNI_MOCK_RPC_URL, UNISWAP_LIQUIDITY_RPC_METHODS) : baseSepoliaLiquidityRpc(process.env.GRYLOO_BASE_SEPOLIA_RPC_URL),
    // BUILD-ETHEREUM-001: live Ethereum Sepolia reads use their own chain-bound client; the MOCKED harness is Base Sepolia only.
    ...mode === 'live' ? { rpcs: { 'eip155:11155111': ethereumSepoliaSwapRpc(process.env.GRYLOO_ETHEREUM_SEPOLIA_RPC_URL, UNISWAP_LIQUIDITY_RPC_METHODS) } } : {},
    provenance: mode === 'harness' ? 'MOCKED' : 'PUBLIC_TESTNET', executionEnabled: process.env.GRYLOO_UNISWAP_LIQUIDITY_EXECUTION !== 'DISABLED',
    ...mode === 'harness' ? { mockedCodePins: UNI_MOCK_CODE_PINS, now: harnessClock(journalDir) } : {} });
  return service;
}
/**
 * BUILD-RH-002 / BUILD-BASE-001: catalog-network (real funds) positions on catalog pairs — Robinhood Chain `rhlp-`, Base `balp-` — at
 * `$<journal root>/liquidity`: `GRYLOO_<NETWORK>_MAINNET=live` in local development (hosted deployments use the cloud flow) or the loopback
 * harness; owner execution additionally needs `GRYLOO_<NETWORK>_OWNER_EXECUTION=MAINNET_OWNER_APPROVED`.
 */
const catalogServices = new Map<CatalogNetworkId, UniswapLiquidityService>();
function catalogService(network: CatalogNetworkRuntime): UniswapLiquidityService {
  const mode = localCatalogNetworkMode(network, process.env);
  if (mode === 'off') throw new Error(network.disabledCode);
  const journalDir = process.env[network.journalEnv];
  if (!journalDir || !isAbsolute(journalDir)) throw new Error('UNISWAP_LIQUIDITY_STORAGE_NOT_CONFIGURED');
  let service = catalogServices.get(network.id);
  if (!service) {
    // BUILD-FLOFI-LIQUIDITY-LIFECYCLE-001: the loopback MOCKED harness (`e2e/base-mainnet-serve.ts`) serves synthetic contract code, so its runs
    // check the synthetic pins and follow the harness clock, exactly like the Base Sepolia harness above. `live` always uses the verified pins and
    // the wall clock (the service refuses synthetic pins unless provenance is MOCKED).
    const harness = mode === 'harness', liquidityDir = join(journalDir, 'liquidity');
    service = createUniswapLiquidityService({ storage: createFileExecutionStorage(liquidityDir, 'UNISWAP_LIQUIDITY_BUSY'),
      rpc: async () => { throw new Error('UNISWAP_NETWORK_UNAVAILABLE'); }, rpcs: { [network.chain]: network.rpc(mode, process.env, network.liquidityRpcMethods) },
      provenance: harness ? 'MOCKED' : 'PUBLIC_MAINNET', executionEnabled: network.ownerExecutionEnabled(mode, process.env),
      catalog: { chain: network.chain, catalogFor: network.catalogFor(mode), ...harness ? { codePins: UNI_MOCK_CATALOG_PINS } : {} },
      ...harness ? { mockedCodePins: UNI_MOCK_CODE_PINS, now: harnessClock(liquidityDir) } : {} });
    catalogServices.set(network.id, service);
  }
  return service;
}
/** The catalog network a call addresses: its run's namespace, a named chain, or the chain of its workflow's position. */
const catalogCall = (args: readonly unknown[]) => typeof args[0] === 'string' ? catalogNetworkOfRun(args[0], 'liquidity') ?? catalogNetworkOfChain(args[0])
  : catalogNetworkOfWorkflow(args[0], 'asset.liquidity.concentrated');
async function run<T>(method: string, args: readonly unknown[], action: (service: UniswapLiquidityService) => Promise<T>,
  explicit?: CatalogNetworkRuntime): Promise<{ ok: true; value: T } | { ok: false; code: string }> {
  const network = explicit ?? catalogCall(args);
  if (network && !network.flows.liquidity) return { ok: false, code: 'UNISWAP_LIQUIDITY_NETWORK_UNSUPPORTED' };
  // Cloud deployment: the remote Flofi API (BUILD-CLOUD-001) or the embedded PostgreSQL runtime (BUILD-CLOUD-PARITY-001).
  const cloud = await cloudFlow<T>(network?.flows.liquidity ?? 'uniswap-liquidity', method, args);
  if (cloud) return cloud;
  try { return { ok: true, value: await action(network ? catalogService(network) : current()) }; }
  catch (cause) { const code = cause instanceof Error ? cause.message : ''; return { ok: false, code: /^[A-Z][A-Z0-9_]{2,80}$/.test(code) ? code : 'UNISWAP_LIQUIDITY_SERVICE_UNAVAILABLE' }; }
}
export async function uniswapLiquidityMode(): Promise<Mode> {
  return withFlightAccess(async () => {
  return await cloudFlowMode('uniswap-liquidity') ?? localMode();

  });
}
export async function uniswapLiquidityInfo() {
  return withFlightAccess(async () => { return run('info', [], async s => ({ executionEnabled: s.executionEnabled }));
  });
}
/** BUILD-RH-002 / BUILD-BASE-001: whether this instance serves a catalog network's positions (live or the MOCKED loopback harness). */
async function catalogModeOf(chain: string): Promise<Mode> {
  const network = catalogNetworkOfChain(chain);
  if (!network?.flows.liquidity) return 'off';
  const cloud = await cloudFlowMode(network.flows.liquidity);
  if (cloud) return cloud;
  return localCatalogNetworkMode(network, process.env);
}
async function catalogInfoOf(chain: string) {
  const network = catalogNetworkOfChain(chain);
  if (!network) return { ok: false as const, code: 'UNISWAP_LIQUIDITY_NETWORK_UNSUPPORTED' };
  return run('info', [], async s => ({ executionEnabled: s.executionEnabled }), network);
}
export async function catalogLiquidityMode(chain: string): Promise<Mode> {
  return withFlightAccess(async () => catalogModeOf(chain));
}
/** A catalog network's owner-execution switch. */
export async function catalogLiquidityInfo(chain: string) {
  return withFlightAccess(async () => catalogInfoOf(chain));
}
/**
 * BUILD-FLOFI-PRODUCT-FIX-003 (P06): each catalog network's liquidity mode and execution switch in ONE action (one access check, networks read in
 * parallel). The liquidity and position stores asked mode then info per network, each: 16 sequential server actions on every page load.
 * `executionEnabled` is null where the mode is off or the switch could not be read (the stores then keep execution off, as before).
 */
export async function catalogLiquidityCapabilities(chains: readonly string[]): Promise<Record<string, { readonly mode: Mode; readonly executionEnabled: boolean | null }>> {
  return withFlightAccess(async () => {
    const wanted = [...new Set(Array.isArray(chains) ? chains.filter((chain): chain is string => typeof chain === 'string') : [])].filter(chain => catalogNetworkOfChain(chain));
    return Object.fromEntries(await Promise.all(wanted.map(async chain => {
      const mode = await catalogModeOf(chain).catch((): Mode => 'off');
      const info = mode === 'off' ? null : await catalogInfoOf(chain).catch(() => null);
      return [chain, { mode, executionEnabled: info?.ok ? info.value.executionEnabled : null }] as const;
    })));
  });
}
/** The current price of one catalog-network pool (its two catalog token addresses and fee tier). */
export async function catalogLiquidityPrice(chain: string, pair: { tokenA: string; tokenB: string; fee: number }) {
  return withFlightAccess(async () => {
  const network = catalogNetworkOfChain(chain);
  if (!network) return { ok: false as const, code: 'UNISWAP_LIQUIDITY_NETWORK_UNSUPPORTED' };
  return run('price', [network.chain, pair], s => s.price(network.chain, pair), network);

  });
}
export async function robinhoodLiquidityMode(): Promise<Mode> {
  return withFlightAccess(async () => { return catalogLiquidityMode(CATALOG_NETWORKS.robinhood.chain);
  });
}
export async function robinhoodLiquidityInfo() {
  return withFlightAccess(async () => { return catalogLiquidityInfo(CATALOG_NETWORKS.robinhood.chain);
  });
}
export async function uniswapLiquidityPrice(chain?: 'eip155:84532' | 'eip155:11155111') {
  return withFlightAccess(async () => { return run('price', chain ? [chain] : [], s => s.price(chain));
  });
}
/** BUILD-RH-002: the current price of one Robinhood Chain pool (its two catalog token addresses and fee tier). */
export async function robinhoodLiquidityPrice(pair: { tokenA: string; tokenB: string; fee: number }) {
  return withFlightAccess(async () => { return catalogLiquidityPrice(CATALOG_NETWORKS.robinhood.chain, pair);
  });
}
export async function uniswapLiquiditySimulate(workflow: SemanticWorkflow, owner: string) {
  return withFlightAccess(async () => { return run('simulate', [workflow, owner], s => s.simulate(workflow, owner));
  });
}
export async function uniswapLiquidityRefresh(id: string) {
  return withFlightAccess(async () => { return run('refresh', [id], s => s.refresh(id));
  });
}
export async function uniswapLiquidityReview(id: string, commitment: string, workflow: SemanticWorkflow) {
  return withFlightAccess(async () => { return run('review', [id, commitment, workflow], s => s.review(id, commitment, workflow));
  });
}
export async function uniswapLiquidityInvalidate(id: string) {
  return withFlightOwner(async () => { return run('invalidate', [id], s => s.invalidate(id));
  });
}
export async function uniswapLiquidityBegin(id: string, owner: string, workflow: SemanticWorkflow) {
  return withFlightAccess(async () => { return run('begin', [id, owner, workflow], s => s.begin(id, owner, workflow));
  });
}
export async function uniswapLiquidityHandoff(id: string) {
  return withFlightAccess(async () => { return run('handoff', [id], s => s.handoff(id));
  });
}
export async function uniswapLiquidityReport(id: string, result: { kind: 'HASH'; hash: string } | { kind: 'UNKNOWN' | 'REJECTED'; code?: string }) {
  return withFlightOwner(async () => {
  return run('report', [id, result], s => s.report(id, result));

  });
}
export async function uniswapLiquidityWalletFailure(id: string, diagnostic: UniswapWalletDiagnostic) {
  return withFlightOwner(async () => { return run('walletFailure', [id, diagnostic], s => s.walletFailure(id, diagnostic));
  });
}
export async function uniswapLiquidityObserve(id: string) {
  return withFlightOwner(async () => { return run('observe', [id], s => s.observe(id));
  });
}
export async function uniswapLiquidityStatus(id: string) {
  return withFlightOwner(async () => { return run('status', [id], s => s.load(id));
  });
}

/**
 * BUILD-FLOFI-LIQUIDITY-LIFECYCLE-001: managing an existing Uniswap v3 position on a catalog mainnet (collect, partial withdrawal, exit, explicit close).
 * The same flows and method names as minting (the run id's kind selects the operation), the same Flight gates, and the owner's wallet signs each
 * request; FloFi never signs or sends. Simulate and Review are read-only.
 */
export async function uniswapPositionSimulate(workflow: SemanticWorkflow, owner: string, request: UniswapPositionRequest) {
  return withFlightAccess(async () => run('simulate', [workflow, owner, request], s => s.positionSimulate(workflow, owner, request)));
}
export async function uniswapPositionRefresh(id: string) {
  return withFlightAccess(async () => run('refresh', [id], s => s.positionRefresh(id)));
}
export async function uniswapPositionReview(id: string, commitment: string, workflow: SemanticWorkflow) {
  return withFlightAccess(async () => run('review', [id, commitment, workflow], s => s.positionReview(id, commitment, workflow)));
}
export async function uniswapPositionInvalidate(id: string) {
  return withFlightOwner(async () => run('invalidate', [id], s => s.positionInvalidate(id)));
}
export async function uniswapPositionBegin(id: string, owner: string, workflow: SemanticWorkflow) {
  return withFlightAccess(async () => run('begin', [id, owner, workflow], s => s.positionBegin(id, owner, workflow)));
}
export async function uniswapPositionHandoff(id: string) {
  return withFlightAccess(async () => run('handoff', [id], s => s.positionHandoff(id)));
}
export async function uniswapPositionReport(id: string, result: { kind: 'HASH'; hash: string } | { kind: 'UNKNOWN' | 'REJECTED'; code?: string }) {
  return withFlightOwner(async () => run('report', [id, result], s => s.positionReport(id, result)));
}
export async function uniswapPositionWalletFailure(id: string, diagnostic: UniswapWalletDiagnostic) {
  return withFlightOwner(async () => run('walletFailure', [id, diagnostic], s => s.positionWalletFailure(id, diagnostic)));
}
export async function uniswapPositionObserve(id: string) {
  return withFlightOwner(async () => landed(await run('observe', [id], s => s.positionObserve(id))));
}
export async function uniswapPositionStatus(id: string) {
  return withFlightOwner(async () => landed(await run('status', [id], s => s.positionStatus(id))));
}
/**
 * A position operation that reached a final verdict changed the owner's positions on chain: the Dashboard's cached scan of that wallet from before
 * it is dropped (`forgetWalletPositions`), so the owner never keeps reading the pre-operation facts. Read-only; the result is returned unchanged.
 */
function landed<T>(result: { ok: true; value: T } | { ok: false; code: string }) {
  if (result.ok) {
    const record = result.value as Partial<UniswapPositionRecord> | null;
    if (record?.format === 'flofi.uniswap-position-run.v1' && record.owner && (record.verdict === 'RECONCILED' || record.verdict === 'DIVERGENT'))
      forgetWalletPositions({ namespace: 'eip155', address: record.owner.toLowerCase() },
        Date.parse(record.evidence?.observedAt ?? record.attempts?.findLast(a => a.transactionHash)?.createdAt ?? ''));
  }
  return result;
}
