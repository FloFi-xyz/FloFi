// SPDX-License-Identifier: AGPL-3.0-only
/**
 * The Dashboard wallet portfolio: a read-only snapshot of the connected wallet's balances on the mainnets this deployment enables.
 * No signer, no submission port, no session, nothing persisted: it reads public chain state and the verified USD price source only.
 *
 *  - Networks: Ethereum, Base, Arbitrum One and Robinhood Chain for an EVM wallet; Solana mainnet-beta for a Solana wallet. A network is read
 *    only where the deployment enables it — its cloud flow's gate (`GRYLOO_<NETWORK>_MAINNET=live`, Jupiter/Solana transfer for Solana) or,
 *    in local development, the same local gate; the loopback harness is `MOCKED` test data. Test networks are never part of a portfolio.
 *  - Assets: only the network's validated official catalog (the same catalogs authoring uses; Solana: the Jupiter verified list). EVM
 *    balances are one Multicall3 `aggregate3` per ≤ 120 listed tokens at one pinned block (native balance included); a network without
 *    Multicall3 reads its native balance only. Solana reads the owner account and its SPL/Token-2022 accounts; mints outside the verified
 *    list are counted (`unlisted`), never shown or valued. A listed Token-2022 mint is read with the cluster clock in one call and its
 *    balance shown by its own Scaled UI Amount / Interest-Bearing rules (`solana-token-amount.ts`); one it cannot interpret is listed as
 *    unavailable. The raw amount stays separate from the shown amount (a Stock Token shows underlying shares the same way).
 *  - Prices: the deployment's verified price source only (`automations/config.ts` `deploymentPriceSource`: Chainlink USD feeds on Base, or
 *    a MOCKED fixture in tests): ETH/WETH and SOL/WSOL (the native asset or the canonical wrapped native), and USDC/USDT only at their
 *    issuer-canonical contract or mint (`CANONICAL_STABLECOINS`) and only from their own USD feed — never a token that merely shares the
 *    symbol, never a stablecoin assumed to be $1. A feed the deployment does not configure leaves that asset unpriced.
 *  - Each network is isolated (one failure leaves the others), and the whole read has a time budget: a network that exceeds it stops its queued calls.
 *    A deployment gate that could not answer makes its network UNAVAILABLE, never NOT_ENABLED.
 *  - Results are cached per ACCOUNT (BUILD-FLOFI-DEFI-INTELLIGENCE-001), so the Dashboard's pair and a channel's single wallet share one read: joined
 *    while in flight, 30 s once everything asked for was read, 5 s with a gap (an unread network, token or price). A settled operation drops the
 *    wallet's entry.
 */
import { CATALOG_NETWORKS, type CatalogNetworkId } from './catalog-networks.ts';
import { AAVE_V3_MARKETS, EVM_NETWORKS as EVM_PROFILES, EVM_NETWORK_KEYS, JUPITER_LEND_MAINNET, JUPITER_SOLANA_MAINNET, NORA_BRS, SOLANA_MAINNET_TOKENS, underlyingShares, type AssetCatalog,
  type CanonicalAsset } from '@defi-workflow-engine/action-registry';
import { decodeRpcAccount, decodeSplTokenAccount, readSolanaAccounts, verifySolanaCluster, type SolanaRpc } from '@defi-workflow-engine/reference-compiler';
import { isSolanaPublicKey } from '@defi-workflow-engine/workflow-contracts';
import { cloudFlow, cloudFlowMode } from './flow-runtime.ts';
import { TEST_NETWORK_FLOW_REFUSAL } from './test-network-flows.ts';
import { isHostedDeployment } from './deployment.ts';
import { createSolanaRpc, solanaRpcOverride } from './solana-rpc.ts';
import { MULTICALL3, rememberingRpc } from './endpoint-memory.ts';
import { loadSolanaCatalog } from './solana-asset-catalog.ts';
import type { Rpc } from './public-testnet-service.ts';
import { deploymentPriceSource } from '../automations/config.ts';
import type { PriceObservation, PriceSource } from '../automations/price-source.ts';
import { clockUnixTimestamp, SOLANA_CLOCK_SYSVAR, SOLANA_TOKEN_2022_PROGRAM, token2022AccountIssue, token2022Display, token2022Rule,
  type Token2022Rule } from './solana-token-amount.ts';
import { usdAmount, type PriceAsset } from '../domain/usd-estimate.ts';
import { canonicalStablecoin, displayPriceAsset } from '../domain/price-assets.ts';
export { CANONICAL_STABLECOINS, ETHEREUM_USDT } from '../domain/price-assets.ts';
import type { SolanaAssetCatalog, SolanaCatalogAsset } from '../domain/solana-asset-catalog.ts';
import { normalizeEvmAddress, sumUsd, type PortfolioAccount, type PortfolioHolding, type PortfolioNetwork, type PortfolioNetworkId,
  type PortfolioPriceSource, type PortfolioProvenance, type PortfolioTokenCoverage, type WalletPortfolio } from '../domain/wallet-portfolio.ts';

type Env = Readonly<Record<string, string | undefined>>;
export type PortfolioMode = 'live' | 'harness' | 'off';
type ReadMode = Exclude<PortfolioMode, 'off'>;

/** Multicall3: its presence is checked on chain before use (`endpoint-memory.ts` keeps that answer for a while). */
export { MULTICALL3 };
export const SELECTOR = Object.freeze({ aggregate3: '82ad56cb', getEthBalance: '4d2301cc', balanceOf: '70a08231' });
/** The EVM catalog mainnets, in display order. */
export const EVM_NETWORKS: readonly CatalogNetworkId[] = EVM_NETWORK_KEYS;
/** Listed tokens per `aggregate3` call, and the most listed tokens checked per network (the rest are reported as unchecked). */
export const PORTFOLIO_CHUNK = 120, PORTFOLIO_MAX_TOKENS = 600;
/** Read methods only: nothing here can sign, send or simulate. */
export const PORTFOLIO_EVM_RPC_METHODS = Object.freeze(['eth_chainId', 'eth_blockNumber', 'eth_getCode', 'eth_call', 'eth_getBalance']);
const SOLANA_TOKEN_PROGRAMS = Object.freeze([
  { id: JUPITER_SOLANA_MAINNET.programs.token, token2022: false },
  { id: SOLANA_TOKEN_2022_PROGRAM, token2022: true },
]);
/** Token-2022 mints interpreted per read: one `getMultipleAccounts` (≤ 100 keys) also carries the Clock sysvar. */
export const PORTFOLIO_MAX_TOKEN_2022_MINTS = 99;
const WSOL_MINT = SOLANA_MAINNET_TOKENS.SOL.mint;
/** Loopback MOCKED harnesses of the Solana mainnet flows (tests only; never a public provider). */
const SOLANA_HARNESS_RPC = Object.freeze({ jupiter: 'http://127.0.0.1:8551/rpc', transfer: 'http://127.0.0.1:8552/transfer-rpc' });
const BUDGET_MS = 12_000, CACHE_COMPLETE_MS = 30_000, CACHE_INCOMPLETE_MS = 5_000, CACHE_ENTRIES = 200;
/** A read in flight is joined until it settles; every read settles within its own budget, so this only bounds an entry whose read never did. */
const CACHE_PENDING_MS = 60_000;
const CODE = /^[A-Z][A-Z0-9_]{2,80}$/;
const codeOf = (error: unknown, fallback: string) => error instanceof Error && CODE.test(error.message) ? error.message : fallback;

/** One entry per ACCOUNT (`evm:0x…`, `solana:…`): a pair and a single read of the same wallet share it (BUILD-FLOFI-DEFI-INTELLIGENCE-001). */
export type PortfolioCache = Map<string, { readonly at: number; readonly ttlMs: number; readonly value: Promise<WalletPortfolio> }>;
/** A non-zero Solana balance of a mint outside the verified list: what token discovery (`token-discovery.ts`) identifies. Never a holding. */
export type OutsideMint = { readonly mint: string; readonly amount: bigint; readonly token2022: boolean; readonly issue: string | null; /** As `frozenUnits` of a listed one. */ readonly frozenUnits?: string };
export type WalletPortfolioSeams = {
  /** The deployment's enablement of a network (default: its cloud flow's gate, else the local gate). Rejecting: the gate could not answer. */
  readonly mode?: (network: PortfolioNetworkId, signal?: AbortSignal) => Promise<PortfolioMode>;
  readonly evmRpc?: (network: CatalogNetworkId, mode: ReadMode) => Rpc;
  readonly evmCatalog?: (network: CatalogNetworkId, mode: ReadMode) => Promise<AssetCatalog>;
  readonly solanaRpc?: (mode: ReadMode) => SolanaRpc;
  readonly solanaCatalog?: (mode: ReadMode) => Promise<SolanaAssetCatalog>;
  /** The verified price source (default: the deployment's, built once per process); null: none. */
  readonly prices?: PriceSource | null;
  readonly now?: () => Date;
  readonly budgetMs?: number;
  /** Result cache (default: the process cache for the process environment; none for any other environment). */
  readonly cache?: PortfolioCache | null;
  /** Only after public read admission, invalidate pre-settlement balances. */
  readonly settled?: boolean;
};

// ── Input ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
/** The wallet accounts to read, validated strictly: EVM 0x + 40 hex (lowercased), Solana base58 that decodes to 32 bytes. */
export function portfolioAccounts(input: unknown): readonly PortfolioAccount[] {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('PORTFOLIO_INPUT_INVALID');
  const { evm, solana } = input as { evm?: unknown; solana?: unknown };
  const accounts: PortfolioAccount[] = [];
  if (evm !== null && evm !== undefined) {
    const address = normalizeEvmAddress(evm);
    if (!address || /^0x0{40}$/.test(address)) throw new Error('PORTFOLIO_EVM_ADDRESS_INVALID');
    accounts.push({ ecosystem: 'evm', address });
  }
  if (solana !== null && solana !== undefined) {
    if (!isSolanaPublicKey(solana) || solana === JUPITER_SOLANA_MAINNET.programs.system) throw new Error('PORTFOLIO_SOLANA_ADDRESS_INVALID');
    accounts.push({ ecosystem: 'solana', address: solana });
  }
  if (!accounts.length) throw new Error('PORTFOLIO_NO_ACCOUNT');
  return accounts;
}

// ── Deployment gates ───────────────────────────────────────────────────────────────────────────────────────────────────────────
function localSolanaMode(env: Env): PortfolioMode {
  if (env.GRYLOO_JUPITER_HARNESS === 'MOCKED_LOOPBACK_ONLY' || env.GRYLOO_SOLANA_TRANSFER_HARNESS === 'MOCKED_LOOPBACK_ONLY') return 'harness';
  return env.GRYLOO_JUPITER === 'live' || env.GRYLOO_SOLANA_TRANSFER === 'live' ? 'live' : 'off';
}
/**
 * The flows that carry each network's deployment gate; the first enabled one decides. A hosted deployment never reads a harness. Also read by
 * the History's wallet activity (`wallet-activity.ts`).
 */
export async function defaultMode(network: PortfolioNetworkId, env: Env,
  /** How one flow's gate is read (default: `cloudFlowMode`, where any runtime failure reads as off); the History reads it stricter. */
  flowMode: (flow: Parameters<typeof cloudFlowMode>[0], env: Env) => ReturnType<typeof cloudFlowMode> = cloudFlowMode): Promise<PortfolioMode> {
  let mode: PortfolioMode;
  if (network === 'solana') {
    const modes = await Promise.all((['jupiter-swap', 'solana-transfer'] as const).map(flow => flowMode(flow, env)));
    mode = modes.every(m => m === null) ? localSolanaMode(env) : modes.find(m => m && m !== 'off') ?? 'off';
  } else {
    const runtime = CATALOG_NETWORKS[network];
    mode = (await flowMode(runtime.flows.swap, env)) ?? runtime.mode(env);
  }
  return mode === 'harness' && isHostedDeployment(env) ? 'off' : mode;
}

/**
 * BUILD-FLOFI-DEFI-INTELLIGENCE-001: one flow's gate read strictly (the History's `activityGate` distinction, shared by the portfolio and the position
 * scans). `cloudFlowMode` reads any runtime failure as `off`, so an API outage said "not enabled": here a gate that could not answer throws, and the
 * caller reports the network as unavailable. A flow the deployment refuses, or a runtime without configuration, is still off. Null: local mode.
 */
export const GATE_UNAVAILABLE = 'PORTFOLIO_NETWORK_GATE_UNAVAILABLE';
export async function strictFlowMode(flow: Parameters<typeof cloudFlowMode>[0], env: Env, signal?: AbortSignal): Promise<PortfolioMode | null> {
  const result = await cloudFlow<unknown>(flow, 'mode', [], { env, maxAttempts: 2, ...signal ? { signal } : {} });
  if (result === null) return null;
  if (result.ok) return result.value === 'live' || result.value === 'harness' ? result.value : 'off';
  if (result.code === TEST_NETWORK_FLOW_REFUSAL || result.code === 'CLOUD_RUNTIME_NOT_CONFIGURED') return 'off';
  throw new Error(GATE_UNAVAILABLE);
}
/** `defaultMode` read strictly: a network with two gate flows (Solana) is unknown only when neither answered enabled and one could not answer. */
export async function portfolioGate(network: PortfolioNetworkId, env: Env, signal?: AbortSignal): Promise<PortfolioMode> {
  let unanswered = false;
  const mode = await defaultMode(network, env, (flow, flowEnv) => strictFlowMode(flow, flowEnv, signal).catch(() => { unanswered = true; return 'off' as const; }));
  if (mode === 'off' && unanswered) throw new Error(GATE_UNAVAILABLE);
  return mode;
}

// ── Time budget ────────────────────────────────────────────────────────────────────────────────────────────────────────────────
function withDeadline<T>(work: Promise<T>, ms: number, code: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([work, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(code)), Math.max(ms, 0)); })])
    .finally(() => clearTimeout(timer));
}
/** `withDeadline` that also stops the work: its reads carry the signal, so the ones still queued on the shared paced clients are dropped, never sent. */
export function withBudget<T>(work: (signal: AbortSignal) => Promise<T>, ms: number, code: string): Promise<T> {
  const controller = new AbortController();
  return withDeadline(work(controller.signal), ms, code).finally(() => controller.abort());
}
/** A read client whose every call belongs to `signal` (both paced transports take it as an optional context). */
export const scopedRpc = <R extends Rpc | SolanaRpc>(rpc: R, signal: AbortSignal): R => ((method: string, params: readonly unknown[]) =>
  signal.aborted ? Promise.reject(new Error('RPC_READ_ABANDONED')) : (rpc as Rpc)(method, params, { signal })) as R;

// ── Multicall3 (hand-encoded ABI; exact and bounded) ─────────────────────────────────────────────────────────────────────────────
const word = (value: bigint) => value.toString(16).padStart(64, '0');
export const addressWord = (address: string) => address.slice(2).toLowerCase().padStart(64, '0');
const QUANTITY = /^0x[0-9a-fA-F]{1,64}$/;
function quantity(value: unknown, code = 'PORTFOLIO_RPC_RESPONSE_INVALID'): bigint {
  if (typeof value !== 'string' || !QUANTITY.test(value)) throw new Error(code);
  return BigInt(value);
}
/** `aggregate3((address target, bool allowFailure, bytes callData)[])`, every call allowed to fail. */
export function encodeAggregate3(calls: readonly { readonly target: string; readonly data: string }[]): string {
  const tuples = calls.map(call => {
    const bytes = call.data.slice(2), length = bytes.length / 2;
    return addressWord(call.target) + word(1n) + word(0x60n) + word(BigInt(length)) + bytes.padEnd(Math.ceil(length / 32) * 64, '0');
  });
  let offset = tuples.length * 32;
  const offsets = tuples.map(tuple => { const at = offset; offset += tuple.length / 2; return word(BigInt(at)); });
  return `0x${SELECTOR.aggregate3}${word(0x20n)}${word(BigInt(calls.length))}${offsets.join('')}${tuples.join('')}`;
}
/** `(bool success, bytes returnData)[]`, bounds-checked; anything malformed fails the whole call (its balances are then unchecked). */
export function decodeAggregate3(hex: unknown, count: number): { readonly success: boolean; readonly data: string }[] {
  if (typeof hex !== 'string' || !/^0x[0-9a-fA-F]*$/.test(hex) || (hex.length - 2) % 64 !== 0) throw new Error('PORTFOLIO_MULTICALL_INVALID');
  const body = hex.slice(2), size = body.length / 2;
  const at = (offset: number) => {
    if (!Number.isSafeInteger(offset) || offset < 0 || offset % 32 !== 0 || offset + 32 > size) throw new Error('PORTFOLIO_MULTICALL_INVALID');
    return BigInt(`0x${body.slice(offset * 2, offset * 2 + 64)}`);
  };
  const small = (value: bigint) => { if (value > BigInt(size)) throw new Error('PORTFOLIO_MULTICALL_INVALID'); return Number(value); };
  const array = small(at(0));
  if (small(at(array)) !== count) throw new Error('PORTFOLIO_MULTICALL_INVALID');
  const base = array + 32;
  return Array.from({ length: count }, (_, i) => {
    const tuple = base + small(at(base + i * 32)), success = at(tuple);
    if (success > 1n) throw new Error('PORTFOLIO_MULTICALL_INVALID');
    const data = tuple + small(at(tuple + 32)), length = small(at(data)), start = (data + 32) * 2;
    if (start + length * 2 > body.length) throw new Error('PORTFOLIO_MULTICALL_INVALID');
    return { success: success === 1n, data: `0x${body.slice(start, start + length * 2)}` };
  });
}
/** A single uint256 return value, else null (a call that failed or returned anything else is unchecked, never zero). */
export const uint256 = (result: { readonly success: boolean; readonly data: string } | undefined) =>
  result?.success && /^0x[0-9a-fA-F]{64}$/.test(result.data) ? BigInt(result.data) : null;

// ── EVM networks ───────────────────────────────────────────────────────────────────────────────────────────────────────────────
type NetworkRead = { readonly network: PortfolioNetwork; readonly holdings: readonly HoldingDraft[]; readonly unlisted: number; readonly outside?: readonly OutsideMint[] };
type PortfolioPriceAsset = PriceAsset | 'USDC' | 'USDT' | 'AVAX';
type HoldingDraft = Omit<PortfolioHolding, 'price' | 'valueUsd'> & { readonly priceAsset: PortfolioPriceAsset | null };
const raw = (units: string) => ({ units, displayUnits: units, displayBasis: 'RAW' as const, unavailableCode: null });
/** Tether USDt on Ethereum (issuer list: https://tether.to/en/supported-protocols/). */
const ASSET_ORDER: Readonly<Record<CanonicalAsset['assetClass'], number>> = { NATIVE: 0, WRAPPED_NATIVE: 1, STABLECOIN: 2, STOCK_TOKEN: 3, TOKEN: 3 };
/** Registered receipt and debt tokens are represented only in the separate DeFi positions scan. */
export const POSITION_TOKENS: ReadonlySet<string> = new Set(AAVE_V3_MARKETS.flatMap(market => market.reserves.flatMap(reserve =>
  [`${market.chain}:${reserve.aToken}`, `${market.chain}:${reserve.variableDebtToken}`])));
/**
 * BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: the pinned Jupiter Lend Earn share mints (jlTokens). A jlToken balance is an Earn deposit, shown (with its
 * underlying amount) only in the separate DeFi positions scan as a Jupiter Lend Earn position — never as a liquid holding, never counted as unlisted.
 */
const SOLANA_POSITION_TOKENS: ReadonlySet<string> = new Set(JUPITER_LEND_MAINNET.markets.flatMap(market => market.product === 'JUPITER_EARN' ? [market.fTokenMint] : []));
/** The listed ERC-20s, featured and base assets first (so a capped catalog still checks the common ones). */
function listedTokens(catalog: AssetCatalog): CanonicalAsset[] {
  const featured = new Map(catalog.featured.map((id, i) => [id, i] as const));
  const seen = new Set<string>();
  return catalog.assets.map((asset, index) => ({ asset, index })).filter(({ asset }) => asset.kind === 'ERC20' && asset.address !== null &&
    !POSITION_TOKENS.has(`${catalog.chain}:${asset.address}`))
    .sort((a, b) => (featured.get(a.asset.id) ?? 1e6) - (featured.get(b.asset.id) ?? 1e6) ||
      ASSET_ORDER[a.asset.assetClass] - ASSET_ORDER[b.asset.assetClass] || a.index - b.index).map(({ asset }) => asset).filter(asset => {
      const address = asset.address!.toLowerCase();
      if (seen.has(address)) return false;
      seen.add(address);
      return true;
    });
}
/**
 * The feed an EVM asset follows: the native asset and the canonical wrapped native follow the one their network's profile names, a canonical USDC/USDT contract
 * its own feed; a token that merely shares a symbol follows none.
 */
const evmPriceAsset = (chainId: string, asset: Pick<CanonicalAsset, 'kind' | 'address' | 'decimals' | 'symbol'>): PortfolioPriceAsset | null =>
  asset.kind === 'NATIVE' ? displayPriceAsset({ chainId, nativeId: asset.symbol, decimals: asset.decimals })
    : asset.address ? displayPriceAsset({ chainId, address: asset.address, decimals: asset.decimals }) : null;

/** One paced client per network endpoint for the whole process (BUILD-FLOFI-CHAT-E2E-DASHBOARD-UX-001 review): concurrent reads share its pacing. */
export const portfolioEvmRpc = (id: CatalogNetworkId, mode: ReadMode, env: Env, seams: WalletPortfolioSeams = {}): Rpc => seams.evmRpc ? seams.evmRpc(id, mode)
  : sharedClient(env, `evm:${id}:${mode}:${CATALOG_NETWORKS[id].endpoint(mode, env)}`, () => {
    const network = CATALOG_NETWORKS[id], rpc = network.rpc(mode, env, PORTFOLIO_EVM_RPC_METHODS);
    return mode === 'live' ? rememberingRpc(rpc, { chainId: network.chainId, endpoint: network.endpoint(mode, env), contracts: { [MULTICALL3]: null }, chain: true }, env) : rpc;
  });
export const portfolioEvmCatalog = (id: CatalogNetworkId, mode: ReadMode, seams: WalletPortfolioSeams = {}): Promise<AssetCatalog> =>
  seams.evmCatalog ? seams.evmCatalog(id, mode) : CATALOG_NETWORKS[id].catalogFor(mode)(CATALOG_NETWORKS[id].chain);
async function readEvmNetwork(id: CatalogNetworkId, mode: ReadMode, owner: string, env: Env, seams: WalletPortfolioSeams, now: () => Date, signal: AbortSignal): Promise<NetworkRead> {
  const runtime = CATALOG_NETWORKS[id], provenance: PortfolioProvenance = mode === 'harness' ? 'MOCKED' : 'PUBLIC_MAINNET';
  const rpc = scopedRpc(portfolioEvmRpc(id, mode, env, seams), signal);
  const catalog = portfolioEvmCatalog(id, mode, seams)
    .then(value => ({ ok: true as const, value }), (error: unknown) => ({ ok: false as const, code: codeOf(error, runtime.catalogUnavailableCode) }));
  const chainId = await rpc('eth_chainId', []);
  if (quantity(chainId) !== BigInt(runtime.chainId)) throw new Error('WRONG_PROVIDER_CHAIN');
  // The time of the block every balance is read at, not of the last answer: money that leaves in between is not in them (`besideBalances`, `portfolio-service.ts`).
  const observedAt = now().toISOString(), block = quantity(await rpc('eth_blockNumber', [])), at = `0x${block.toString(16)}`;
  const code = await rpc('eth_getCode', [MULTICALL3, at]);
  const multicall = typeof code === 'string' && /^0x[0-9a-fA-F]+$/.test(code) && code.length > 2;
  const listed = await catalog;
  const nativeAsset = listed.ok ? listed.value.assets.find(asset => asset.kind === 'NATIVE') : undefined;
  const tokens = listed.ok ? listedTokens(listed.value) : [];
  const checked = multicall ? tokens.slice(0, PORTFOLIO_MAX_TOKENS) : [];
  const balances = new Map<string, bigint>();
  let native: bigint | null = null, unchecked = tokens.length - checked.length, failure: string | null = listed.ok ? null : listed.code;
  if (!multicall) failure ??= 'MULTICALL_UNAVAILABLE';
  // The chunks are independent reads of the same block: asked together (five at most, and the client still starts and holds no more than its endpoint's own pace allows), then taken in their order.
  const starts = multicall ? Array.from({ length: Math.max(1, Math.ceil(checked.length / PORTFOLIO_CHUNK)) }, (_, i) => i * PORTFOLIO_CHUNK) : [];
  const answers = starts.map(start => {
    const chunk = checked.slice(start, start + PORTFOLIO_CHUNK), first = start === 0;
    const calls = [...first ? [{ target: MULTICALL3, data: `0x${SELECTOR.getEthBalance}${addressWord(owner)}` }] : [],
      ...chunk.map(token => ({ target: token.address!, data: `0x${SELECTOR.balanceOf}${addressWord(owner)}` }))];
    return { chunk, first, work: rpc('eth_call', [{ to: MULTICALL3, data: encodeAggregate3(calls) }, at]).then(answer => ({ ok: true as const, results: decodeAggregate3(answer, calls.length) }))
      .catch((error: unknown) => ({ ok: false as const, code: codeOf(error, 'PORTFOLIO_MULTICALL_FAILED') })) };
  });
  for (const { chunk, first, work } of answers) {
    const answer = await work;
    if (!answer.ok) { unchecked += chunk.length; failure ??= answer.code; continue; }
    if (first) native = uint256(answer.results[0]);
    chunk.forEach((token, i) => { const value = uint256(answer.results[i + (first ? 1 : 0)]); if (value === null) unchecked++; else balances.set(token.address!, value); });
  }
  // The native balance never depends on Multicall3: read it directly when the aggregate could not.
  if (native === null) native = quantity(await rpc('eth_getBalance', [owner, at]));
  const coverage: PortfolioTokenCoverage = !listed.ok || !multicall || (tokens.length > 0 && unchecked >= tokens.length) ? 'NATIVE_ONLY' : unchecked > 0 ? 'PARTIAL' : 'ALL';
  if (coverage === 'PARTIAL') failure ??= tokens.length > checked.length ? 'PORTFOLIO_TOKEN_LIMIT' : 'PORTFOLIO_TOKEN_UNCHECKED';
  const base = { networkId: id, network: runtime.name, chain: runtime.chain, provenance } as const;
  const holdings: HoldingDraft[] = [];
  if (native > 0n) {
    const { native: coin } = EVM_PROFILES.named(id)!, asset = nativeAsset ?? { kind: 'NATIVE' as const, assetClass: 'NATIVE' as const, symbol: coin.symbol, name: coin.name, decimals: coin.decimals, logoUrl: null };
    holdings.push({ ...base, symbol: asset.symbol, name: asset.name, address: null, decimals: asset.decimals, ...raw(native.toString()), native: true,
      logo: asset.logoUrl, priceAsset: evmPriceAsset(runtime.chain, { ...asset, address: null }) });
  }
  for (const token of checked) {
    const units = balances.get(token.address!);
    // A Robinhood Stock Token's balance scales by its official multiplier (ERC-8056): show the underlying shares, as Robinhood does; the
    // raw token balance stays the canonical amount.
    if (units && units > 0n) holdings.push({ ...base, symbol: token.symbol, name: token.name, address: token.address, decimals: token.decimals,
      ...token.stock ? { units: units.toString(), displayUnits: underlyingShares(units.toString(), token.stock.multiplierWad), displayBasis: 'STOCK_MULTIPLIER' as const,
        unavailableCode: null } : raw(units.toString()),
      native: false, logo: token.logoUrl, priceAsset: evmPriceAsset(runtime.chain, token) });
  }
  return { holdings, unlisted: 0, network: { id, name: runtime.name, chain: runtime.chain, chainId: runtime.chainId, ecosystem: 'evm', status: 'READ', provenance,
    observedAt, block: block.toString(), slot: null, tokens: coverage, uncheckedTokens: unchecked, code: coverage === 'ALL' ? null : failure } };
}

// ── Solana ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
const SOLANA_NAME = 'Solana';
/** Harness: the code-pinned mainnet tokens only (no public catalog read from a test run). */
function pinnedSolanaCatalog(): SolanaAssetCatalog {
  const names: Readonly<Record<string, string>> = { SOL: 'Solana', USDC: 'USD Coin', USDT: 'Tether USD', BRS: NORA_BRS.name };
  return { assets: Object.values(SOLANA_MAINNET_TOKENS).map(token => ({ symbol: token.symbol, name: names[token.symbol] ?? token.symbol, mint: token.mint,
    decimals: token.decimals, native: token.native, logoUrl: null })), fetchedAt: new Date(0).toISOString(), source: 'pinned', contentSha256: '', excludedRecords: 0 };
}
function solanaReadRpc(mode: ReadMode, env: Env): SolanaRpc {
  if (mode === 'harness') {
    const url = env.GRYLOO_JUPITER_HARNESS === 'MOCKED_LOOPBACK_ONLY' ? SOLANA_HARNESS_RPC.jupiter : SOLANA_HARNESS_RPC.transfer;
    return createSolanaRpc(url, true);
  }
  return createSolanaRpc(solanaRpcOverride(env.GRYLOO_SOLANA_RPC_URL, 'SOLANA_RPC_CONFIGURATION_INVALID') ?? JUPITER_SOLANA_MAINNET.rpc, false);
}
/**
 * Token balances per mint, summed over the owner's accounts of one token program: non-zero ones, and (Token-2022) any account whose
 * balance is partly confidential. An account the RPC attributes to another program or owner fails the whole program (the response is not
 * trusted); an account whose layout cannot be decoded is skipped and counted. `issue`: why a Token-2022 account's public amount is not
 * its whole balance (the mint is then shown as unavailable).
 */
type MintBalance = { readonly amount: bigint; readonly issue: string | null; /** Part of `amount` in accounts the mint's authority froze (SPL account state 2): nobody can move it. */ readonly frozen: bigint };
const frozenOf = (balance: MintBalance) => balance.frozen > 0n ? { frozenUnits: balance.frozen.toString() } : {};
async function solanaTokenBalances(rpc: SolanaRpc, owner: string, program: { readonly id: string; readonly token2022: boolean }):
  Promise<{ readonly balances: Map<string, MintBalance>; readonly unreadable: number }> {
  const result = await rpc('getTokenAccountsByOwner', [owner, { programId: program.id }, { encoding: 'base64', commitment: 'confirmed' }]);
  const value = result && typeof result === 'object' ? (result as { value?: unknown }).value : undefined;
  if (!Array.isArray(value)) throw new Error('SOLANA_RPC_INVALID');
  const balances = new Map<string, MintBalance>();
  let unreadable = 0;
  for (const entry of value) {
    const account = decodeRpcAccount(entry && typeof entry === 'object' ? (entry as { account?: unknown }).account ?? null : null);
    if (!account || account.owner !== program.id) throw new Error('SOLANA_TOKEN_ACCOUNT_MISMATCH');
    let decoded: ReturnType<typeof decodeSplTokenAccount>;
    try { decoded = decodeSplTokenAccount(account.data, program.token2022); } catch { unreadable++; continue; }
    if (decoded.owner !== owner) throw new Error('SOLANA_TOKEN_ACCOUNT_MISMATCH');
    const issue = program.token2022 ? token2022AccountIssue(decoded.extensions.map(extension => extension.type)) : null;
    if (decoded.state === 0 || (decoded.amount === 0n && issue !== 'SOLANA_TOKEN_CONFIDENTIAL_BALANCE')) continue;
    const prior = balances.get(decoded.mint);
    balances.set(decoded.mint, { amount: (prior?.amount ?? 0n) + decoded.amount, issue: prior?.issue ?? issue, frozen: (prior?.frozen ?? 0n) + (decoded.state === 2 ? decoded.amount : 0n) });
  }
  return { balances, unreadable };
}
/**
 * The display rule of each listed Token-2022 mint, read with the Clock sysvar in one `getMultipleAccounts` (one slot, one cluster time).
 * A failed read makes these mints unavailable, never the network; mints past the per-read cap are unavailable too.
 */
async function token2022Rules(rpc: SolanaRpc, mints: readonly string[]): Promise<ReadonlyMap<string, Token2022Rule>> {
  const keys = mints.slice(0, PORTFOLIO_MAX_TOKEN_2022_MINTS);
  const rules = new Map<string, Token2022Rule>(mints.slice(keys.length).map(mint => [mint, { ok: false, code: 'PORTFOLIO_TOKEN_LIMIT' }] as const));
  if (!keys.length) return rules;
  try {
    const { accounts } = await readSolanaAccounts(rpc, [...keys, SOLANA_CLOCK_SYSVAR]);
    const now = clockUnixTimestamp(accounts[keys.length] ?? null);
    keys.forEach((mint, i) => rules.set(mint, token2022Rule(accounts[i] ?? null, now)));
  } catch (error) {
    const code = codeOf(error, 'SOLANA_TOKEN_MINT_UNAVAILABLE');
    keys.forEach(mint => rules.set(mint, { ok: false, code }));
  }
  return rules;
}
export const portfolioSolanaRpc = (mode: ReadMode, env: Env, seams: WalletPortfolioSeams = {}): SolanaRpc =>
  seams.solanaRpc ? seams.solanaRpc(mode) : sharedClient(env, `solana:${mode}`, () => solanaReadRpc(mode, env));
export const portfolioSolanaCatalog = (mode: ReadMode, seams: WalletPortfolioSeams = {}): Promise<SolanaAssetCatalog> =>
  seams.solanaCatalog ? seams.solanaCatalog(mode) : mode === 'harness' ? Promise.resolve(pinnedSolanaCatalog()) : loadSolanaCatalog();
async function readSolanaNetwork(mode: ReadMode, owner: string, env: Env, seams: WalletPortfolioSeams, now: () => Date, signal: AbortSignal): Promise<NetworkRead> {
  const provenance: PortfolioProvenance = mode === 'harness' ? 'MOCKED' : 'PUBLIC_MAINNET';
  const rpc = scopedRpc(portfolioSolanaRpc(mode, env, seams), signal);
  const catalog = portfolioSolanaCatalog(mode, seams)
    .then(value => ({ ok: true as const, value }), () => ({ ok: false as const }));
  await verifySolanaCluster(rpc, JUPITER_SOLANA_MAINNET.genesisHash);
  const observedAt = now().toISOString(), { slot, accounts } = await readSolanaAccounts(rpc, [owner]);
  const lamports = accounts[0]?.lamports ?? 0n;
  const classic = new Map<string, MintBalance>(), token2022 = new Map<string, MintBalance>();
  let failedPrograms = 0, unreadable = 0, failure: string | null = null;
  for (const program of SOLANA_TOKEN_PROGRAMS) {
    try {
      const read = await solanaTokenBalances(rpc, owner, program);
      // A mint belongs to exactly one token program, so the two maps never share a mint.
      for (const [mint, balance] of read.balances) (program.token2022 ? token2022 : classic).set(mint, balance);
      unreadable += read.unreadable;
    } catch (error) { failedPrograms++; failure ??= codeOf(error, 'SOLANA_TOKEN_ACCOUNTS_UNAVAILABLE'); }
  }
  const listed = await catalog;
  const verified = new Map<string, SolanaCatalogAsset>(listed.ok ? listed.value.assets.filter(asset => !asset.native).map(asset => [asset.mint, asset] as const) : []);
  const base = { networkId: 'solana', network: SOLANA_NAME, chain: JUPITER_SOLANA_MAINNET.chain, provenance } as const;
  const holdings: HoldingDraft[] = [];
  if (lamports > 0n) holdings.push({ ...base, symbol: 'SOL', name: 'Solana', address: null, decimals: 9, ...raw(lamports.toString()), native: true, logo: null, priceAsset: 'SOL' });
  let unidentified = 0;
  // Counted here (`unlisted`), never shown or valued; discovery identifies them apart, so pickers and percentages keep reading the verified list only.
  const outside: OutsideMint[] = [];
  for (const [mint, balance] of classic) {
    const { amount, issue } = balance;
    if (SOLANA_POSITION_TOKENS.has(mint)) continue;
    // Wrapped SOL is the canonical SPL form of SOL; it keeps its own name so it never reads as native SOL twice.
    const asset = mint === WSOL_MINT ? { symbol: 'WSOL', name: 'Wrapped SOL', decimals: 9, logoUrl: verified.get(mint)?.logoUrl ?? null } : verified.get(mint);
    if (!listed.ok && mint !== WSOL_MINT) { unidentified++; continue; }
    if (!asset) { outside.push({ mint, amount, token2022: false, issue, ...frozenOf(balance) }); continue; }
    holdings.push({ ...base, symbol: asset.symbol, name: asset.name, address: mint, decimals: asset.decimals, ...raw(amount.toString()), ...frozenOf(balance), native: false,
      logo: asset.logoUrl, priceAsset: mint === WSOL_MINT ? 'SOL' : canonicalStablecoin(JUPITER_SOLANA_MAINNET.chain, mint, asset.decimals) });
  }
  // Token-2022: identified by the verified list first; each listed mint is then shown by its own on-chain rules at the cluster time.
  const shown: { readonly mint: string; readonly balance: MintBalance; readonly asset: SolanaCatalogAsset }[] = [];
  for (const [mint, balance] of token2022) {
    if (SOLANA_POSITION_TOKENS.has(mint)) continue;
    if (!listed.ok) { unidentified++; continue; }
    const asset = verified.get(mint);
    if (!asset) { outside.push({ mint, amount: balance.amount, token2022: true, issue: balance.issue, ...frozenOf(balance) }); continue; }
    shown.push({ mint, balance, asset });
  }
  const rules = await token2022Rules(rpc, shown.filter(entry => !entry.balance.issue).map(entry => entry.mint));
  for (const { mint, balance, asset } of shown) {
    const rule = rules.get(mint);
    const display = balance.issue ? { ok: false as const, code: balance.issue } : !rule ? { ok: false as const, code: 'SOLANA_TOKEN_MINT_UNAVAILABLE' }
      : rule.ok && rule.decimals !== asset.decimals ? { ok: false as const, code: 'SOLANA_TOKEN_DECIMALS_MISMATCH' } : token2022Display(balance.amount, rule);
    // Token-2022 mints are never valued: no canonical stablecoin or verified feed is a Token-2022 mint.
    holdings.push({ ...base, symbol: asset.symbol, name: asset.name, address: mint, decimals: asset.decimals, units: balance.amount.toString(),
      ...display.ok ? { displayUnits: display.units.toString(), displayBasis: display.basis, unavailableCode: null }
        : { displayUnits: null, displayBasis: 'RAW' as const, unavailableCode: display.code },
      ...frozenOf(balance), native: false, logo: asset.logoUrl, priceAsset: null });
  }
  const coverage: PortfolioTokenCoverage = failedPrograms === SOLANA_TOKEN_PROGRAMS.length || !listed.ok ? 'NATIVE_ONLY'
    : failedPrograms || unreadable ? 'PARTIAL' : 'ALL';
  if (!listed.ok) failure ??= 'SOLANA_TOKEN_CATALOG_UNAVAILABLE';
  if (unreadable) failure ??= 'SOLANA_TOKEN_ACCOUNT_UNREADABLE';
  return { holdings, unlisted: outside.length, outside, network: { id: 'solana', name: SOLANA_NAME, chain: JUPITER_SOLANA_MAINNET.chain, chainId: null, ecosystem: 'solana', status: 'READ',
    provenance, observedAt, block: null, slot, tokens: coverage, uncheckedTokens: unidentified + unreadable,
    code: coverage === 'ALL' ? null : failure } };
}

// ── Prices ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
let processPrices: PriceSource | null | undefined;
export function portfolioPriceSource(env: Env, seams: WalletPortfolioSeams = {}): PriceSource | null {
  if (seams.prices !== undefined) return seams.prices;
  try {
    if (env !== process.env) return deploymentPriceSource(env);
    if (processPrices === undefined) processPrices = deploymentPriceSource(env);
    return processPrices;
  } catch { return null; }
}
const sourceOf = (prices: PriceSource | null): PortfolioPriceSource | null => prices?.id === 'chainlink' ? 'CHAINLINK' : prices?.id === 'fixture' ? 'FIXTURE' : null;

// ── The snapshot ───────────────────────────────────────────────────────────────────────────────────────────────────────────────
const unreadNetwork = (id: PortfolioNetworkId, status: 'UNAVAILABLE' | 'NOT_ENABLED', code: string, provenance: PortfolioProvenance | null): PortfolioNetwork => {
  const runtime = id === 'solana' ? null : CATALOG_NETWORKS[id];
  return { id, name: runtime?.name ?? SOLANA_NAME, chain: runtime?.chain ?? JUPITER_SOLANA_MAINNET.chain, chainId: runtime?.chainId ?? null,
    ecosystem: runtime ? 'evm' : 'solana', status, provenance, observedAt: null, block: null, slot: null, tokens: null, uncheckedTokens: 0, code };
};
type AccountRead = { readonly portfolio: WalletPortfolio; /** Reading again soon would not change it: every token and price asked for was read. */ readonly settled: boolean };
async function readAccount(account: PortfolioAccount, env: Env, seams: WalletPortfolioSeams): Promise<AccountRead> {
  const now = seams.now ?? (() => new Date()), started = now().getTime(), budget = seams.budgetMs ?? BUDGET_MS;
  const remaining = () => started + budget - now().getTime();
  const ids: readonly PortfolioNetworkId[] = account.ecosystem === 'evm' ? EVM_NETWORKS : ['solana'];
  const resolveMode = seams.mode ?? ((id: PortfolioNetworkId, signal?: AbortSignal) => portfolioGate(id, env, signal));
  // Prices: one observation per feed per account read. ETH or SOL starts alongside the balance reads of an enabled network; a stablecoin
  // feed is observed only when a canonical USDC/USDT holding was actually found.
  const prices = portfolioPriceSource(env, seams), observedAt = now();
  const observations = new Map<PortfolioPriceAsset, Promise<PriceObservation | null>>();
  const observe = (asset: PortfolioPriceAsset) => {
    if (!prices?.assets.includes(asset)) return null;
    let observation = observations.get(asset);
    if (!observation) {
      observation = prices.observe(asset, observedAt).then(result => result.ok ? result.observation : null, () => null);
      observations.set(asset, observation);
    }
    return observation;
  };
  // Each network's gate and read share its time budget, and nothing waits for a slower network. A gate that could not answer is an outage.
  const reads = await Promise.all(ids.map(async (id): Promise<NetworkRead> => {
    let mode: PortfolioMode | null = null;
    try {
      const read = await withBudget(async signal => {
        mode = await resolveMode(id, signal).catch(() => { throw new Error(GATE_UNAVAILABLE); });
        if (mode === 'off') return null;
        const feed = id === 'solana' ? 'SOL' : displayPriceAsset({ chainId: CATALOG_NETWORKS[id].chain, nativeId: EVM_PROFILES.named(id)!.native.symbol, decimals: EVM_PROFILES.named(id)!.native.decimals });
        if (feed) observe(feed);
        return id === 'solana' ? readSolanaNetwork(mode, account.address, env, seams, now, signal) : readEvmNetwork(id, mode, account.address, env, seams, now, signal);
      }, remaining(), 'PORTFOLIO_READ_TIMEOUT');
      if (!read) return { network: unreadNetwork(id, 'NOT_ENABLED', 'NETWORK_NOT_ENABLED', null), holdings: [], unlisted: 0 };
      // Don't wait for a slower chain before requesting a verified price for this holding.
      for (const holding of read.holdings) if (holding.priceAsset && holding.displayUnits !== null) observe(holding.priceAsset);
      return read;
    } catch (error) {
      const known = mode as PortfolioMode | null;
      return { network: unreadNetwork(id, 'UNAVAILABLE', codeOf(error, 'PORTFOLIO_NETWORK_UNAVAILABLE'), known === null ? null : known === 'harness' ? 'MOCKED' : 'PUBLIC_MAINNET'),
        holdings: [], unlisted: 0 };
    }
  }));
  // Each feed has the remaining read budget. A timeout must not erase the other networks' prices.
  const observed = new Map<PortfolioPriceAsset, PriceObservation>();
  let unobserved = false;
  await Promise.all([...observations].map(async ([asset, work]) => {
    if (!reads.some(read => read.holdings.some(holding => holding.priceAsset === asset && holding.displayUnits !== null))) return;
    const observation = await withDeadline(work, remaining(), 'PRICE_TIMEOUT').catch(() => null);
    if (observation) observed.set(asset, observation); else unobserved = true;
  }));
  const holdings: PortfolioHolding[] = reads.flatMap(read => read.holdings).map(({ priceAsset, ...holding }) => {
    // The value follows the shown balance (underlying shares, scaled or accrued amount); a balance that cannot be shown has no value.
    const observation = priceAsset && holding.displayUnits !== null ? observed.get(priceAsset) : undefined;
    const valueUsd = observation && holding.displayUnits !== null ? usdAmount(holding.displayUnits, holding.decimals, observation.priceUsd) : null;
    return { ...holding, price: observation && valueUsd !== null ? { usd: observation.priceUsd, source: observation.source, observedAt: observation.observedAt } : null,
      valueUsd: observation ? valueUsd : null };
  });
  const networks = reads.map(read => read.network), priceSource = sourceOf(prices);
  const portfolio: WalletPortfolio = { format: 'flofi.wallet-portfolio.v2', observedAt: now().toISOString(), accounts: [account], networks, holdings,
    pricedTotalUsd: sumUsd(holdings.map(holding => holding.valueUsd)), unpricedCount: holdings.filter(holding => holding.valueUsd === null).length,
    unlisted: reads.reduce((sum, read) => sum + read.unlisted, 0), priceSource,
    mocked: networks.some(network => network.status === 'READ' && network.provenance === 'MOCKED') || holdings.some(holding => holding.price?.source === 'FIXTURE') };
  outsideOf.set(portfolio, reads.flatMap(read => read.outside ?? []));
  // A catalog larger than the per-read cap stays partial however often it is read; any other gap may close on the next read.
  const settled = !unobserved && networks.every(network => network.status === 'NOT_ENABLED' ||
    (network.status === 'READ' && (network.tokens === 'ALL' || network.code === 'PORTFOLIO_TOKEN_LIMIT')));
  return { portfolio, settled };
}
/**
 * One snapshot of an EVM and a Solana wallet from their own account reads (the same shape as one read of both). The same two reads always give the
 * same object, so what a caller keeps per snapshot (its valuation) is kept.
 */
const pairs = new WeakMap<WalletPortfolio, WeakMap<WalletPortfolio, WalletPortfolio>>();
function combined(reads: readonly WalletPortfolio[]): WalletPortfolio {
  const [first, second] = reads;
  if (!second) return first!;
  const of = pairs.get(first!) ?? new WeakMap<WalletPortfolio, WalletPortfolio>();
  pairs.set(first!, of);
  const held = of.get(second);
  if (held) return held;
  const holdings = [...first!.holdings, ...second.holdings];
  const pair: WalletPortfolio = { ...first!, observedAt: first!.observedAt < second.observedAt ? first!.observedAt : second.observedAt,
    accounts: [...first!.accounts, ...second.accounts], networks: [...first!.networks, ...second.networks], holdings,
    pricedTotalUsd: sumUsd(holdings.map(holding => holding.valueUsd)), unpricedCount: holdings.filter(holding => holding.valueUsd === null).length,
    unlisted: first!.unlisted + second.unlisted, mocked: first!.mocked || second.mocked };
  of.set(second, pair);
  return pair;
}

// The dashboard route and chat server actions can live in separate bundles of one process.
const shared = globalThis as unknown as Record<symbol, PortfolioCache | undefined>;
const processCache: PortfolioCache = shared[Symbol.for('flofi.wallet-portfolio.cache')] ??= new Map();
/** The mints outside the verified list each account read found, beside the snapshot (whose `unlisted` count is all its consumers know). */
const outsideHolder = globalThis as unknown as Record<symbol, WeakMap<WalletPortfolio, readonly OutsideMint[]> | undefined>;
const outsideOf = outsideHolder[Symbol.for('flofi.wallet-portfolio.outside')] ??= new WeakMap();
/** What `read` (one account's snapshot, exactly as `readWalletPortfolio` returned it) held outside Solana's verified list; null: not such a read. */
export const outsideMints = (read: WalletPortfolio): readonly OutsideMint[] | null => outsideOf.get(read) ?? null;
const processClients = new Map<string, unknown>();
/** The process environment's clients are shared (their pacing then bounds every concurrent read); any other environment gets its own. */
function sharedClient<T>(env: Env, key: string, create: () => T): T {
  if (env !== process.env) return create();
  if (!processClients.has(key)) processClients.set(key, create());
  return processClients.get(key) as T;
}
const accountKey = (account: PortfolioAccount) => `${account.ecosystem}:${account.address}`;
/** A fresh (or still loading) cached snapshot of these wallets, or null — lets the action answer from cache without taking an admission slot. */
export function cachedWalletPortfolio(input: { readonly evm: string | null; readonly solana: string | null }): Promise<WalletPortfolio> | null {
  let accounts: readonly PortfolioAccount[];
  try { accounts = portfolioAccounts(input); } catch { return null; }
  const hits = accounts.map(account => { const hit = processCache.get(accountKey(account)); return hit && Date.now() - hit.at < hit.ttlMs ? hit.value : null; });
  return hits.every(hit => hit !== null) ? Promise.all(hits).then(combined) : null;
}
function readAccountShared(account: PortfolioAccount, env: Env, seams: WalletPortfolioSeams, cache: PortfolioCache | null): Promise<WalletPortfolio> {
  if (!cache) return readAccount(account, env, seams).then(read => read.portfolio);
  const key = accountKey(account);
  // An operation of this account settled: its earlier snapshot is dropped, and an earlier read still in flight cannot put it back.
  if (seams.settled) cache.delete(key);
  const at = Date.now(), hit = cache.get(key);
  if (hit && at - hit.at < hit.ttlMs) return hit.value;
  const work = readAccount(account, env, seams), value = work.then(read => read.portfolio);
  cache.set(key, { at, ttlMs: CACHE_PENDING_MS, value });
  work.then(read => {
    // Reused for 30 s when complete; one with a gap (a network, a token or a price not read) only coalesces bursts, so Retry reads again soon.
    if (cache.get(key)?.value === value) cache.set(key, { at: Date.now(), ttlMs: read.settled ? CACHE_COMPLETE_MS : CACHE_INCOMPLETE_MS, value });
  }, () => { if (cache.get(key)?.value === value) cache.delete(key); });
  while (cache.size > CACHE_ENTRIES) cache.delete(cache.keys().next().value!);
  return value;
}
/**
 * The wallet's portfolio snapshot. Throws only a closed input code (PORTFOLIO_INPUT_INVALID, PORTFOLIO_EVM_ADDRESS_INVALID,
 * PORTFOLIO_SOLANA_ADDRESS_INVALID, PORTFOLIO_NO_ACCOUNT); every network or price failure is reported inside the snapshot.
 */
export async function readWalletPortfolio(input: { readonly evm: string | null; readonly solana: string | null }, env: Env = process.env,
  seams: WalletPortfolioSeams = {}): Promise<WalletPortfolio> {
  const accounts = portfolioAccounts(input);
  const cache = seams.cache !== undefined ? seams.cache : env === process.env ? processCache : null;
  return combined(await Promise.all(accounts.map(account => readAccountShared(account, env, seams, cache))));
}
