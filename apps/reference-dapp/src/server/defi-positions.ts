// SPDX-License-Identifier: AGPL-3.0-only

import type { SolanaRpc } from '@defi-workflow-engine/reference-compiler';
import { AAVE_V3_MARKETS, AVALANCHE_C_CHAIN, ORCA_WHIRLPOOLS_MAINNET_LIQUIDITY as ORCA, type CanonicalAsset, EVM_NETWORKS as EVM_PROFILES } from '@defi-workflow-engine/action-registry';
import { deploymentPriceSource } from '../automations/config.ts';
import { feedMaxAgeMs, observationFresh, type PriceFeedAsset, type PriceObservation, type PriceSource } from '../automations/price-source.ts';
import { positionsWalletKey, type PositionAsset, type PositionScan, type PositionWallet } from '../domain/defi-positions.ts';
import { usdAmount } from '../domain/usd-estimate.ts';
import { CATALOG_NETWORKS, type CatalogNetworkId } from './catalog-networks.ts';
import { aaveMarketReserves } from './aave-market-reads.ts';
import { createAdmissionLimiter } from './admission-limiter.ts';
import { isHostedDeployment } from './deployment.ts';
import { MULTICALL3, rememberingRpc } from './endpoint-memory.ts';
import { aavePositions, POSITION_EVM_METHODS, uniswapPositions, UNISWAP_POSITION_DEPLOYMENTS, type ValuePositionAsset } from './defi-positions-evm.ts';
import { orcaPositions, positionCertificates, type PositionCertificates } from './defi-positions-solana.ts';
import { raydiumPositions } from './raydium-positions.ts';
import { SOLANA_LENDING_POSITION_PROTOCOLS, SOLANA_LENDING_POSITION_SETUP, solanaLendingScan } from './defi-positions-solana-lending.ts';
import { createSolanaRpc, solanaRpcOverride } from './solana-rpc.ts';
import { METEORA_MAINNET_HARNESS_RPC, ORCA_MAINNET_HARNESS_RPC } from './orca-mainnet-harness.ts';
import { meteoraPositions } from './meteora-positions.ts';
import { recordLiquidityOutcome } from './liquidity-lifecycle-telemetry.ts';
import { positionScanCache, type CachedPositionScan } from './defi-positions-cache.ts';
import { CANONICAL_STABLECOINS, EVM_NETWORKS, portfolioGate, strictFlowMode } from './wallet-portfolio.ts';
import { displayPriceAsset } from '../domain/price-assets.ts';

const registeredAssets = Object.fromEntries(EVM_PROFILES.profiles.map(({ key, assets }) => [key, assets.assets])) as Readonly<Record<CatalogNetworkId, readonly CanonicalAsset[]>>;
const SOLANA_SETUP = { protocol: 'Orca Whirlpools', network: ORCA.network, chain: ORCA.chain } as const;
/** BUILD-FLOFI-AUTOMATION-COMPLETE-001 (P05): Raydium's concentrated liquidity, read from the same endpoint and the same list of the wallet's NFTs as Orca's. Read only. */
const RAYDIUM_SETUP = { ...SOLANA_SETUP, protocol: 'Raydium CLMM' } as const;
/** BUILD-FLOFI-CLAIM-AND-YIELD-AUTOMATION-001: Meteora DLMM, behind its own switch. A deployment that has it off scans nothing and says nothing of it. */
const METEORA_SETUP = { ...SOLANA_SETUP, protocol: 'Meteora DLMM' } as const;
const CACHE_LIMIT = 200, COMPLETE_TTL_MS = 30_000, PARTIAL_TTL_MS = 5_000, BUDGET_MS = 12_000;
/** Wallets scanned at once in this process, whoever asks: a caller with several wallets takes turns (`portfolio-service.ts`). */
export const POSITION_SCANS_AT_ONCE = 2;
// The same window as the balances (`portfolio-admission.ts`): one snapshot scans up to six wallets, and 16 scans a minute refused the third person to ask.
const limiter = createAdmissionLimiter({ windowMs: 60_000, maxConcurrent: POSITION_SCANS_AT_ONCE, maxPerWindow: 60 });
type CachedScan = CachedPositionScan;
/** The shared per-wallet scan cache (server/defi-positions-cache.ts), which position actions reach without importing this module. */
const cache: Map<string, CachedScan> = positionScanCache;
let processPriceSource: PriceSource | null | undefined;

function snapshotState(source: Pick<PositionScan, 'protocol' | 'network' | 'chain'>, status: PositionScan['status']): PositionScan {
  return { ...source, status, provenance: null, observedAt: null, positions: [] };
}
function budget<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const stop = () => reject(new Error('POSITION_SCAN_TIMEOUT'));
    signal.addEventListener('abort', stop, { once: true });
    work.then(resolve, reject).finally(() => signal.removeEventListener('abort', stop));
    if (signal.aborted) stop();
  });
}
function rpcBeforeDeadline<R extends string>(rpc: (method: R, params: readonly unknown[], context: { readonly signal: AbortSignal }) => Promise<unknown>, signal: AbortSignal) {
  return (method: R, params: readonly unknown[]) => {
    if (signal.aborted) return Promise.reject(new Error('POSITION_SCAN_TIMEOUT'));
    // The signal travels with the call: one still queued on a paced client when the budget ends is dropped, never sent.
    return budget(rpc(method, params, { signal }), signal);
  };
}

async function usdObservations(now: Date, requested: ReadonlySet<PriceFeedAsset>): Promise<{ readonly source: PriceSource; readonly observations: ReadonlyMap<PriceFeedAsset, PriceObservation> } | null> {
  try {
    processPriceSource ??= deploymentPriceSource(process.env);
    const source = processPriceSource;
    // The dashboard only displays live, verified feeds. Tests can exercise the pure valuation helper with an explicit observation.
    if (source?.id !== 'chainlink') return null;
    const readings = await Promise.all(source.assets.filter(asset => requested.has(asset)).map(async asset => ({ asset, result: await source.observe(asset, now).catch(() => null) })));
    return { source, observations: new Map(readings.flatMap(({ asset, result }) => result?.ok ? [[asset, result.observation]] : [])) };
  } catch { return null; }
}

export function valuePositionAmounts(asset: Omit<PositionAsset, 'valuation'>, observation: PriceObservation | undefined, configuredMaxAgeMs: number, now: Date): PositionAsset {
  // P03 (BUILD-FLOFI-PRODUCT-FIX-002): each feed's own freshness bound (a stablecoin's 24-hour heartbeat), the same one the source applied.
  const maxAgeMs = observation ? feedMaxAgeMs(observation.asset, configuredMaxAgeMs) : configuredMaxAgeMs;
  if (!observation || observation.source !== 'CHAINLINK' || observation.evidence !== 'PUBLIC_READ_ONLY' || !observationFresh(observation, now, maxAgeMs) ||
      asset.units === null || asset.units === '0') return { ...asset, valuation: null };
  const usd = usdAmount(asset.units, asset.decimals, observation.priceUsd);
  return { ...asset, valuation: usd === null ? null : { usd, observedAt: observation.observedAt,
    expiresAt: new Date(Date.parse(observation.observedAt) + maxAgeMs).toISOString() } };
}
function priceFeed(chain: string, asset: PositionAsset): PriceFeedAsset | undefined {
  if (chain === ORCA.chain && asset.address === ORCA.token0.mint && asset.decimals === ORCA.token0.decimals) return 'SOL';
  // The canonical wrapped coin of a network follows the feed its profile names, or none.
  if (EVM_PROFILES.of(chain)?.wrappedNative === asset.address) return displayPriceAsset({ chainId: chain, address: asset.address, decimals: asset.decimals }) ?? undefined;
  const stablecoin = CANONICAL_STABLECOINS.get(`${chain}:${asset.address}`);
  return stablecoin?.decimals === asset.decimals ? stablecoin.asset : undefined;
}
function attachPrices(scans: readonly PositionScan[], prices: Awaited<ReturnType<typeof usdObservations>>, now: Date): readonly PositionScan[] {
  if (!prices) return scans;
  return scans.map(scan => scan.provenance !== 'PUBLIC_MAINNET' ? scan : { ...scan, positions: scan.positions.map(position => ({
    ...position, assets: position.assets.map(asset => {
      const feed = priceFeed(scan.chain, asset);
      return valuePositionAmounts(asset, feed ? prices.observations.get(feed) : undefined, prices.source.maxAgeMs, now);
    }),
  })) });
}

const unvalued: ValuePositionAsset = asset => ({ ...asset, valuation: null });
type ScanJob = { readonly source: Pick<PositionScan, 'protocol' | 'network' | 'chain'>; readonly work: () => Promise<PositionScan> };
async function scanOne({ source, work }: ScanJob, signal: AbortSignal): Promise<PositionScan> {
  try { return await budget(work(), signal); }
  catch { return snapshotState(source, 'UNAVAILABLE'); }
}

function evmScans(owner: string, now: Date, signal: AbortSignal): readonly ScanJob[] {
  return EVM_NETWORKS.flatMap(id => {
    const network = CATALOG_NETWORKS[id], context = { network: network.name, chain: network.chain };
    const aave = { ...context, protocol: 'Aave V3' } as const, uniswap = { ...context, protocol: 'Uniswap V3' } as const;
    const lending = AAVE_V3_MARKETS.some(market => market.chain === network.chain);
    const deployment = id === 'avalanche' ? null : UNISWAP_POSITION_DEPLOYMENTS[id];
    return [
      { source: aave, work: async () => {
        if (!lending) return snapshotState(aave, 'UNSUPPORTED');
        const result = await aaveMarketReserves(network.chain, owner, { signal });
        if (!result.ok) return snapshotState(aave, /NOT_ENABLED|NETWORK_UNAVAILABLE/.test(result.code) ? 'NETWORK_UNAVAILABLE' : 'UNAVAILABLE');
        if (result.value.chain !== network.chain || !result.value.provenance || (result.value.provenance === 'MOCKED' && isHostedDeployment(process.env)))
          return snapshotState(aave, 'UNAVAILABLE');
        return { ...aave, ...aavePositions(result.value, unvalued), provenance: result.value.provenance };
      } },
      ...deployment ? [{ source: uniswap, work: async () => {
        // Read strictly: a gate that could not answer is an unavailable scan, never a network this deployment switched off.
        const mode = await portfolioGate(id, process.env, signal);
        if (mode === 'off') return snapshotState(uniswap, 'NETWORK_UNAVAILABLE');
        // The manager and the factory are not proxies and their code is pinned; `uniswapPositions` still checks each answer against its pin.
        const client = network.rpc(mode, process.env, POSITION_EVM_METHODS), { positionManager, factory, codeSha256 } = deployment;
        const rpc = rpcBeforeDeadline(mode === 'live' ? rememberingRpc(client, { chainId: network.chainId, endpoint: network.endpoint(mode, process.env), chain: true,
          contracts: { [MULTICALL3]: null, [positionManager]: codeSha256.positionManager, [factory]: codeSha256.factory } }, process.env) : client, signal);
        // BUILD-FLOFI-LIQUIDITY-LIFECYCLE-001: the network's validated catalog decides which pools FloFi can manage; if it cannot be read in time,
        // positions are still shown but no operation is offered.
        const catalog = await budget(network.catalogFor(mode)(network.chain), signal).catch(() => null);
        return { ...uniswap, ...await uniswapPositions(rpc, deployment, owner, now, registeredAssets[id], unvalued, mode === 'live',
          { network: network.name, catalog }), provenance: mode === 'live' ? 'PUBLIC_MAINNET' as const : 'MOCKED' as const };
      } }] : [],
    ];
  });
}
/** Every scan a wallet of this namespace gets, in order: what a caller reports when it did not scan (an unproven wallet) or the whole read failed. */
export function positionScanSources(namespace: PositionWallet['namespace']): readonly Pick<PositionScan, 'protocol' | 'network' | 'chain'>[] {
  return namespace === 'solana' ? [SOLANA_SETUP, RAYDIUM_SETUP, ...localMeteoraMode(process.env) === 'off' ? [] : [METEORA_SETUP], ...SOLANA_LENDING_POSITION_PROTOCOLS.map(protocol => SOLANA_LENDING_POSITION_SETUP[protocol])]
    : EVM_NETWORKS.flatMap(id => {
      const { name: network, chain } = CATALOG_NETWORKS[id];
      return [...AAVE_V3_MARKETS.some(market => market.chain === chain) ? [{ protocol: 'Aave V3', network, chain } as const] : [], ...id === 'avalanche' ? [] : [{ protocol: 'Uniswap V3', network, chain } as const]];
    });
}
type Env = Readonly<Record<string, string | undefined>>;
/**
 * Where the Dashboard reads Orca positions on Solana mainnet-beta (`cloud`: the deployment's `orca-liquidity-mainnet` mode, null in local mode):
 * the configured (or public) mainnet RPC when that flow is live. BUILD-FLOFI-LIQUIDITY-LIFECYCLE-001: a local server running the MOCKED Orca
 * mainnet harness (`GRYLOO_ORCA_MAINNET_HARNESS=MOCKED_LOOPBACK_ONLY`, the same switch as the app's Orca mainnet runtime) reads only the loopback
 * copy of the pool, as MOCKED, never a public endpoint; a hosted deployment never reads the harness. Null: no position read here.
 */
export function solanaPositionSource(env: Env, cloud: string | null): { readonly endpoint: string; readonly loopback: boolean; readonly provenance: 'PUBLIC_MAINNET' | 'MOCKED' } | null {
  const harness = env.GRYLOO_ORCA_MAINNET_HARNESS === 'MOCKED_LOOPBACK_ONLY';
  if (cloud === null && harness) return isHostedDeployment(env) ? null : { endpoint: ORCA_MAINNET_HARNESS_RPC, loopback: true, provenance: 'MOCKED' };
  if ((cloud ?? (env.GRYLOO_ORCA_MAINNET === 'live' ? 'live' : 'off')) !== 'live') return null;
  return { endpoint: solanaRpcOverride(env.GRYLOO_SOLANA_RPC_URL, 'POSITION_SOLANA_RPC_CONFIGURATION_INVALID') ?? ORCA.rpc, loopback: false, provenance: 'PUBLIC_MAINNET' };
}
/** The pool protocols of one Solana wallet. Its NFTs are listed once and serve both; each protocol then answers for itself. */
function solanaPoolScans(owner: string, now: Date, signal: AbortSignal, until: number): readonly ScanJob[] {
  let opened: Promise<{ readonly rpc: SolanaRpc; readonly provenance: 'PUBLIC_MAINNET' | 'MOCKED'; readonly certificates: Promise<PositionCertificates> } | null> | undefined;
  const open = () => opened ??= solanaPoolReader(signal).then(reader => reader && { ...reader, certificates: positionCertificates(reader.rpc, owner) });
  return [{ source: SOLANA_SETUP, read: orcaPositions }, { source: RAYDIUM_SETUP, read: raydiumPositions }].map(({ source, read }) => ({ source, work: async () => {
    const reader = await open();
    return reader ? { ...source, ...await read(reader.rpc, owner, now, unvalued, await reader.certificates, until), provenance: reader.provenance } : snapshotState(source, 'NETWORK_UNAVAILABLE');
  } }));
}
/** Meteora's positions name their owner, so they are found by one program read and not among the wallet's NFTs. */
function meteoraScan(owner: string, now: Date, signal: AbortSignal): ScanJob {
  return { source: METEORA_SETUP, work: async () => {
    const mode = await strictFlowMode('meteora-liquidity-mainnet', process.env, signal) ?? localMeteoraMode(process.env);
    if (mode !== 'live' && mode !== 'harness' || mode === 'harness' && isHostedDeployment(process.env)) return snapshotState(METEORA_SETUP, 'NETWORK_UNAVAILABLE');
    const endpoint = mode === 'harness' ? METEORA_MAINNET_HARNESS_RPC : solanaRpcOverride(process.env.GRYLOO_SOLANA_RPC_URL, 'POSITION_SOLANA_RPC_CONFIGURATION_INVALID') ?? ORCA.rpc;
    const rpc = rpcBeforeDeadline(createSolanaRpc(endpoint, mode === 'harness') as (method: string, params: readonly unknown[], context: { readonly signal: AbortSignal }) => Promise<unknown>, signal);
    return { ...METEORA_SETUP, ...await meteoraPositions(rpc, owner, now, unvalued), provenance: mode === 'live' ? 'PUBLIC_MAINNET' : 'MOCKED' };
  } };
}
const localMeteoraMode = (env: Env) => env.GRYLOO_METEORA_MAINNET_HARNESS === 'MOCKED_LOOPBACK_ONLY' ? 'harness' : env.GRYLOO_METEORA_MAINNET === 'live' ? 'live' : 'off';
/** A Meteora scan of a deployment that has the protocol off is no scan at all. */
const reported = (scans: readonly PositionScan[]) => scans.filter(scan => scan.protocol !== 'Meteora DLMM' || scan.status !== 'NETWORK_UNAVAILABLE');
async function solanaPoolReader(signal: AbortSignal): Promise<{ readonly rpc: SolanaRpc; readonly provenance: 'PUBLIC_MAINNET' | 'MOCKED' } | null> {
  const source = solanaPositionSource(process.env, await strictFlowMode('orca-liquidity-mainnet', process.env, signal));
  if (!source) return null;
  const transport = createSolanaRpc(source.endpoint, source.loopback) as (method: string, params: readonly unknown[], context?: { readonly signal?: AbortSignal }) => Promise<unknown>;
  const rpc = rpcBeforeDeadline((method, params, context) => {
    if (method !== 'getGenesisHash' && method !== 'getTokenAccountsByOwner' && method !== 'getMultipleAccounts')
      return Promise.reject(new Error('POSITION_SOLANA_METHOD_DENIED'));
    return transport(method, params, context);
  }, signal);
  return { rpc, provenance: source.provenance };
}

/** Lending scans can hold a debt, and are not liquidity: they never count as liquidity discovery telemetry (BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001). */
export const LENDING_PROTOCOLS: ReadonlySet<PositionScan['protocol']> = new Set(['Aave V3', 'Kamino Lend', 'Jupiter Lend']);
/** BUILD-FLOFI-LIQUIDITY-LIFECYCLE-001: content-free discovery outcomes per liquidity network (bucketed counts; no address or position id). */
function discoveryOutcomes(scans: readonly PositionScan[]): void {
  for (const scan of scans) {
    if (LENDING_PROTOCOLS.has(scan.protocol) || scan.status === 'UNSUPPORTED' || scan.status === 'NETWORK_UNAVAILABLE') continue;
    const protocol = scan.protocol === 'Orca Whirlpools' ? 'ORCA' as const : scan.protocol === 'Meteora DLMM' ? 'METEORA' as const : scan.protocol === 'Raydium CLMM' ? 'RAYDIUM' as const : 'UNISWAP_V3' as const, provenance = scan.provenance ?? 'UNKNOWN';
    if (scan.status !== 'UNAVAILABLE')
      recordLiquidityOutcome({ outcome: 'POSITIONS_DISCOVERED', protocol, network: scan.network, count: scan.positions.filter(position => position.liquidity).length, provenance });
    if (scan.status !== 'COMPLETE') recordLiquidityOutcome({ outcome: 'INSPECTION_UNAVAILABLE', protocol, network: scan.network, code: `POSITION_SCAN_${scan.status}`, provenance });
  }
}
/** One wallet's scans, and at any moment what they have read so far: a protocol that has not answered yet is unavailable, never empty. */
function readPositions(owner: PositionWallet, budgetMs: number): { readonly read: Promise<readonly PositionScan[]>; readonly soFar: () => readonly PositionScan[] } {
  const started = new Date(), signal = AbortSignal.timeout(budgetMs);
  // BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: a Solana wallet is also scanned for its Kamino Lend and Jupiter Lend positions, one scan per protocol,
  // through the shared lending reads (their own flow gates, transports, 10 s budget and cache), within this scan's budget.
  const jobs: readonly ScanJob[] = owner.namespace === 'eip155' ? evmScans(owner.address, started, signal)
    : [...solanaPoolScans(owner.address, started, signal, started.getTime() + budgetMs), meteoraScan(owner.address, started, signal),
      ...SOLANA_LENDING_POSITION_PROTOCOLS.map(protocol => ({ source: SOLANA_LENDING_POSITION_SETUP[protocol],
        work: () => solanaLendingScan(protocol, owner.address, process.env, started) }))];
  const finished = jobs.map(job => snapshotState(job.source, 'UNAVAILABLE'));
  const read = Promise.all(jobs.map(async (job, i) => (finished[i] = await scanOne(job, signal)))).then(scans => valuedScans(reported(scans), signal));
  return { read, soFar: () => reported(finished) };
}
async function valuedScans(scans: readonly PositionScan[], signal: AbortSignal): Promise<readonly PositionScan[]> {
  discoveryOutcomes(scans);
  const requested = new Set<PriceFeedAsset>();
  for (const scan of scans) {
    if (scan.provenance !== 'PUBLIC_MAINNET') continue;
    for (const asset of scan.positions.flatMap(position => position.assets)) {
      if (asset.units === null || asset.units === '0') continue;
      const feed = priceFeed(scan.chain, asset);
      if (feed) requested.add(feed);
    }
  }
  if (!requested.size || signal.aborted) return scans;
  const prices = await budget(usdObservations(new Date(), requested), signal).catch(() => null);
  return attachPrices(scans, prices, new Date());
}

/**
 * A scan that will not change by reading again soon: complete, unsupported, or (BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001) a Kamino Lend / Jupiter
 * Lend scan whose flow this deployment switched off — configuration, not a failed read, so it never shortens the wallet's cache to 5 s.
 * One whose rewards could not be read is asked again soon.
 */
const settledScan = (scan: PositionScan) => scan.status === 'COMPLETE' && !scan.positions.some(position => position.rewards?.state === 'UNREAD') || scan.status === 'UNSUPPORTED' ||
  // BUILD-FLOFI-AVALANCHE-001: registered before its gate is opened, its market is off by configuration too.
  (scan.status === 'NETWORK_UNAVAILABLE' && scan.chain === AVALANCHE_C_CHAIN.chain && CATALOG_NETWORKS.avalanche.mode(process.env) === 'off') ||
  (scan.status === 'NETWORK_UNAVAILABLE' && (scan.protocol === 'Kamino Lend' || scan.protocol === 'Jupiter Lend'));
/** `entry` after at most `ms`: the whole scan when it ends by then, else the protocols that finished, with the others unavailable. */
function scansWithin(entry: CachedScan, ms: number): Promise<readonly PositionScan[]> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([entry.read, new Promise<readonly PositionScan[]>(resolve => { timer = setTimeout(() => resolve(entry.soFar()), Math.max(ms, 0)); })])
    .finally(() => clearTimeout(timer));
}
/**
 * Callers check ownership first: the Dashboard's owner-checked route, and (BUILD-FLOFI-UNIVERSAL-CHANNELS-001) MCP `get_portfolio` for wallets an
 * OAuth account linked after `/connections` disclosed position reads. Short, bounded, wallet-scoped cache, including inflight deduplication.
 *
 * `budgetMs`: the time a caller with several wallets has for this one (at most the scan's own 12 s). A scan it starts ends by then and gives its slot back; one
 * it joins goes on for whoever started it. Either way the caller gets every protocol that answered: one that hangs costs only itself.
 */
export function readWalletPositions(owner: PositionWallet, options: { readonly budgetMs?: number } = {}): Promise<readonly PositionScan[]> {
  const key = positionsWalletKey(owner), now = Date.now(), existing = cache.get(key);
  if (existing && existing.expires > now) return options.budgetMs === undefined ? existing.read : scansWithin(existing, options.budgetMs);
  const release = limiter.acquire();
  if (!release) return Promise.reject(new Error('POSITION_SCAN_BUSY'));
  const budgetMs = Math.max(1, Math.min(BUDGET_MS, Math.floor(options.budgetMs ?? BUDGET_MS))), { read: scans, soFar } = readPositions(owner, budgetMs), read = scans.finally(release);
  const entry: CachedScan = { read, soFar, startedAt: now, expires: now + budgetMs };
  cache.set(key, entry);
  void read.then(scans => {
    entry.expires = Date.now() + (scans.every(settledScan) ? COMPLETE_TTL_MS : PARTIAL_TTL_MS);
  }, () => { if (cache.get(key) === entry) cache.delete(key); });
  while (cache.size > CACHE_LIMIT) cache.delete(cache.keys().next().value!);
  return read;
}
/** Re-exported for the Dashboard's own callers and tests. */
export { forgetWalletPositions } from './defi-positions-cache.ts';
