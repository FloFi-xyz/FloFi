// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-DEFI-INTELLIGENCE-001 (B03): which yield markets FloFi can act on, decided from FloFi's own registries by exact identity. A provider's row never says
 * so: it only states facts that are compared with the registry's, and anything those facts leave open is IDENTITY_UNPROVEN. What each protocol needs:
 *
 *   Aave V3        the Core market only (the provider names every other instance in its note: Prime, Horizon, Umbrella, Legacy), the reserve's underlying address
 *                  and its symbol. The address alone is not enough: savings GHO lists GHO as its underlying and pays another rate.
 *   Kamino Lend    the Main Market, which the provider calls "SOL/BTC Market", and one of its three registered mints
 *   Jupiter Lend   the "Earn" market and one of its three registered mints. Its pair rows ("WSOL/USDC") are Borrow vaults: a deposit there is collateral
 *   Uniswap v3     both tokens in the network's asset catalog and a fee tier FloFi uses: the pool address is then derived, never taken from the row
 *   Orca           one registered pool. The free list cannot tell it from the other SOL-USDC pools; the paid one states the address
 *
 * EXECUTABLE means FloFi's code can prepare the step for the owner's wallet (`executionCapabilityRegistry`) and the agent surfaces may offer it
 * (`agentRolloutAllows`). Whether the market takes a deposit now, and whether this deployment serves it, is read live by `server/yield-service.ts`; Simulate checks it again.
 */
import { EVM_NETWORKS, aaveReserveProfile, catalogPoolOn, executionCapabilityRegistry, ORCA_WHIRLPOOLS_MAINNET_LIQUIDITY, SOLANA_LENDING_PROFILES, SOLANA_MAINNET_TOKENS,
  solanaLendingAssetOf, solanaLendingMarketById, uniswapCatalogDeployment, type AaveLendingProfile, type SolanaLendingMarket, type SolanaLendingProfile } from '@defi-workflow-engine/action-registry';
import { AUTOMATION_AAVE_MARKETS } from './automation-markets.ts';
import { agentRolloutAllows } from './agent-rollout.ts';
import { exactCatalogSymbol, networkCatalog, resolveNetworkAsset } from './asset-catalogs.ts';
import { networkIdentity } from './network-registry.ts';
import { solanaDisplayAsset, solanaDisplaySymbolCount } from './solana-asset-catalog.ts';
import { aaveLendingSentence, lendingSelectable } from './supply-authoring.ts';
import { aaveYieldId, categoryOf, parseYieldMarketId, protocolNameOf, providerYieldId, solanaLendingYieldId, yieldAssetKey, type ProviderYieldRow, type YieldExecution, type YieldMarket,
  type YieldToken } from './yield-market.ts';

type Research = Extract<YieldExecution, { kind: 'RESEARCH_ONLY' }>['reason'];
export type YieldIdentity = {
  readonly execution: YieldExecution;
  /** The FloFi market the row was proved to be (`aave-v3:…`, `solana-lending:…`), or null. */ readonly id: string | null;
  /** The protocol's own market or pool address, only when proved. */ readonly address: string | null;
};
const research = (reason: Research): YieldIdentity => ({ execution: { kind: 'RESEARCH_ONLY', reason }, id: null, address: null });
const chainOf = (network: string) => networkIdentity(network)?.chain ?? null;

// ── What the code supports ──────────────────────────────────────────────────────────────────────────────────────────────────────────
/** The strategy spelling of a Solana lending protocol in the agent rollout. */
const ROLLOUT_PROTOCOL: Readonly<Record<string, string>> = Object.freeze({ 'kamino-lend': 'kamino', 'jupiter-lend': 'jupiter-lend' });
/** Implemented for an owner's wallet on mainnet, and released to the agent surfaces. */
function supported(actionType: 'supply' | 'asset.liquidity.concentrated', adapterId: string, network: string, protocol?: string): boolean {
  const chain = chainOf(network);
  return executionCapabilityRegistry.some(row => row.actionType === actionType && row.adapterId === adapterId && row.chainId === chain && row.environment === 'MAINNET' && row.capabilities.EXECUTE)
    && agentRolloutAllows(actionType === 'supply' ? 'supply' : 'add_liquidity', network, undefined, protocol);
}
/** The registered Aave reserve of a network and underlying address, or null. */
export function aaveYieldProfile(network: string, asset: string): AaveLendingProfile | null {
  const chain = chainOf(network);
  if (!chain || !AUTOMATION_AAVE_MARKETS.some(market => market.chain === chain)) return null;
  try { return aaveReserveProfile(chain, asset); } catch { return null; }
}
/** What FloFi can do with a registered Aave reserve, before its live state is read. */
export function aaveSupplyExecution(network: string, asset: string): YieldExecution {
  const profile = aaveYieldProfile(network, asset);
  if (!profile) return { kind: 'RESEARCH_ONLY', reason: 'ASSET_NOT_REGISTERED' };
  if (!supported('supply', 'aave-v3', network)) return { kind: 'RESEARCH_ONLY', reason: 'PROTOCOL_NOT_INTEGRATED' };
  // The request names the asset by its label. A label the network's token list gives to another contract would author another asset, so it is not offered.
  if (!lendingSelectable(profile.network, profile)) return { kind: 'RESEARCH_ONLY', reason: 'IDENTITY_UNPROVEN' };
  return { kind: 'EXECUTABLE', action: 'supply', network, asset: profile.symbol, protocol: 'aave-v3', market: null,
    request: aaveLendingSentence({ action: 'supply', asset: profile.symbol, network: profile.network }) };
}
/** A registered Solana lending market in which a deposit earns the shown rate. A Jupiter Lend Borrow vault is not one: a deposit there backs a loan. */
export function solanaYieldMarket(marketId: string): { readonly profile: SolanaLendingProfile; readonly market: Exclude<SolanaLendingMarket, { product: 'JUPITER_VAULT' }> } | null {
  const found = solanaLendingMarketById(marketId);
  return found && found.market.product !== 'JUPITER_VAULT' ? { profile: found.profile, market: found.market } : null;
}
export function solanaSupplyExecution(marketId: string): YieldExecution {
  const found = solanaYieldMarket(marketId), asset = found ? solanaLendingAssetOf(found.market, 'supply') : null;
  if (!found || !asset) return { kind: 'RESEARCH_ONLY', reason: 'MARKET_NOT_REGISTERED' };
  const { profile, market } = found;
  if (!supported('supply', profile.adapterId, 'solana', ROLLOUT_PROTOCOL[profile.protocol])) return { kind: 'RESEARCH_ONLY', reason: 'PROTOCOL_NOT_INTEGRATED' };
  return { kind: 'EXECUTABLE', action: 'supply', network: 'solana', asset: asset.symbol, protocol: profile.protocol, market: market.id,
    request: `Supply ${asset.symbol} to ${profile.providerLabel}${market.product === 'JUPITER_EARN' ? ' Earn' : ''} on Solana` };
}
/**
 * The request with the amounts the person wrote, in the form FloFi's exact grammar parses without a model: "Supply USDC to Aave on Base" and 100 give
 * "Supply 100 USDC to Aave on Base". Liquidity takes one amount per token, in the request's order. Null when the amounts do not fit the request.
 */
export function yieldRequestWithAmounts(execution: YieldExecution, amounts: readonly string[]): string | null {
  if (execution.kind !== 'EXECUTABLE' || amounts.some(amount => !/^(?:0|[1-9][0-9]*)(?:\.[0-9]+)?$/.test(amount))) return null;
  if (execution.action === 'supply') return amounts.length === 1 ? execution.request.replace(/^Supply /, `Supply ${amounts[0]!} `) : null;
  // An Orca position also needs its price range, which only the person can give: the conversation asks for it.
  const pair = execution.protocol === 'uniswap-v3' ? /^Add liquidity (\S+) and (\S+) (.+)$/.exec(execution.request) : null;
  return pair && amounts.length === 2 ? `Add liquidity ${amounts[0]!} ${pair[1]!} and ${amounts[1]!} ${pair[2]!} ${pair[3]!}` : null;
}

// ── A provider's row against the registries ─────────────────────────────────────────────────────────────────────────────────────────
/** Provider spellings of a registered label. The address is already equal; this only separates the token from a wrapper that lists it as its underlying. */
const spelled = (symbol: string) => symbol.toUpperCase().replaceAll('₮', 'T').replace(/[^A-Z0-9]/g, '');
const LABEL_SPELLINGS: Readonly<Record<string, readonly string[]>> = Object.freeze({ USDCE: ['USDC'], USDT: ['USDT0'] });
const symbolAgrees = (symbol: string, label: string) => { const written = spelled(symbol), wanted = spelled(label);
  return written === wanted || (LABEL_SPELLINGS[wanted] ?? []).includes(written); };
/** A key the paid route states must be the registered one (it lower-cases some base58 keys, so case is not compared); a row without one is judged by the rest. */
const keyAgrees = (row: ProviderYieldRow, expected: string) => row.marketKey === null || row.marketKey.toLowerCase() === expected.toLowerCase();

const PINNED_MINTS: ReadonlyMap<string, string> = new Map(Object.values(SOLANA_MAINNET_TOKENS).map(token => [token.mint.toLowerCase(), token.mint]));
/**
 * The row's underlying assets with exact mints. The paid route documents its token addresses as lower case, which destroys a base58 mint: a registered mint is recovered
 * (no other key can share its letters), any other mint without a capital letter is treated as unknown rather than shown wrong.
 */
function underlyingOf(row: ProviderYieldRow): readonly (string | null)[] {
  if (row.network !== 'solana') return row.underlying;
  const mints = row.underlying.map(mint => mint === null ? null : PINNED_MINTS.get(mint.toLowerCase()) ?? (/[A-Z]/.test(mint) ? mint : undefined));
  return mints.some(mint => mint === undefined) ? [] : mints as (string | null)[];
}
function aaveRow(row: ProviderYieldRow): YieldIdentity {
  const chain = chainOf(row.network);
  if (!AUTOMATION_AAVE_MARKETS.some(market => market.chain === chain)) return research('NETWORK_NOT_SUPPORTED');
  if (row.meta !== null) return research('MARKET_NOT_REGISTERED');
  const [asset] = row.underlying;
  if (row.underlying.length !== 1 || !asset) return research('IDENTITY_UNPROVEN');
  const profile = aaveYieldProfile(row.network, asset);
  if (!profile) return research('ASSET_NOT_REGISTERED');
  if (!symbolAgrees(row.symbol, profile.symbol) || !keyAgrees(row, profile.aToken)) return research('IDENTITY_UNPROVEN');
  const execution = aaveSupplyExecution(row.network, asset);
  return { execution, id: aaveYieldId(row.network, asset), address: profile.pool };
}
/** The provider's names for the two registered Solana markets. */
const KAMINO_MAIN_NOTE = 'SOL/BTC Market', JUPITER_EARN_NOTE = 'Earn';
function solanaLendingRow(row: ProviderYieldRow, protocol: 'kamino-lend' | 'jupiter-lend'): YieldIdentity {
  if (row.network !== 'solana') return research('NETWORK_NOT_SUPPORTED');
  if (row.meta !== (protocol === 'kamino-lend' ? KAMINO_MAIN_NOTE : JUPITER_EARN_NOTE)) return research('MARKET_NOT_REGISTERED');
  const underlying = underlyingOf(row), [mint] = underlying;
  if (underlying.length !== 1 || !mint) return research('IDENTITY_UNPROVEN');
  const markets = SOLANA_LENDING_PROFILES.find(profile => profile.protocol === protocol)!.markets;
  const market = markets.find(item => item.product !== 'JUPITER_VAULT' && solanaLendingAssetOf(item, 'supply')?.mint === mint);
  if (!market) return research('ASSET_NOT_REGISTERED');
  if (!keyAgrees(row, market.product === 'JUPITER_EARN' ? market.fTokenMint : market.address)) return research('IDENTITY_UNPROVEN');
  return { execution: solanaSupplyExecution(market.id), id: solanaLendingYieldId(market.id), address: market.address };
}
const FEES: Readonly<Record<string, number>> = Object.freeze({ '0.01%': 100, '0.05%': 500, '0.3%': 3000, '1%': 10000 });
function uniswapRow(row: ProviderYieldRow): YieldIdentity {
  const chain = chainOf(row.network), deployment = uniswapCatalogDeployment(chain);
  if (!chain || !deployment) return research('NETWORK_NOT_SUPPORTED');
  const fee = row.meta !== null && Object.hasOwn(FEES, row.meta) ? FEES[row.meta]! : null;
  if (fee === null || !deployment.feeTiers.some(tier => tier.fee === fee)) return research('MARKET_NOT_REGISTERED');
  if (row.underlying.length !== 2 || row.underlying.some(address => address === null)) return research('IDENTITY_UNPROVEN');
  const assets = row.underlying.map(address => resolveNetworkAsset(chain, { address: address! }));
  // Each symbol must lead back to exactly this contract: the request names the pair by symbol.
  const symbols = row.underlying.map(address => exactCatalogSymbol(chain, address!, null));
  if (assets.some(asset => !asset?.address || asset.kind !== 'ERC20') || symbols.some(symbol => !symbol || /\s/.test(symbol))) return research('ASSET_NOT_REGISTERED');
  let pool: string;
  try { const [a, b] = assets.map(asset => ({ symbol: asset!.symbol, address: asset!.address!.toLowerCase(), decimals: asset!.decimals })); pool = catalogPoolOn(chain, a!, b!, fee).pool; }
  catch { return research('IDENTITY_UNPROVEN'); }
  if (!keyAgrees(row, pool)) return research('IDENTITY_UNPROVEN');
  if (!supported('asset.liquidity.concentrated', 'uniswap.v3', row.network)) return research('PROTOCOL_NOT_INTEGRATED');
  return { id: null, address: pool, execution: { kind: 'EXECUTABLE', action: 'liquidity', network: row.network, asset: symbols.join('/'), protocol: 'uniswap-v3', market: pool,
    request: `Add liquidity ${symbols[0]!} and ${symbols[1]!} on ${deployment.network} fee ${row.meta!}` } };
}
function orcaRow(row: ProviderYieldRow): YieldIdentity {
  if (row.network !== 'solana') return research('NETWORK_NOT_SUPPORTED');
  const { pool, token0, token1 } = ORCA_WHIRLPOOLS_MAINNET_LIQUIDITY, underlying = underlyingOf(row), [a, b] = underlying;
  if (underlying.length !== 2 || ![[pool.tokenMintA, pool.tokenMintB], [pool.tokenMintB, pool.tokenMintA]].some(pair => pair[0] === a && pair[1] === b)) return research('MARKET_NOT_REGISTERED');
  // Several Orca pools hold SOL and USDC: only the pool's own address, which the free list does not carry, tells which one the figures are of.
  if (row.marketKey === null) return research('IDENTITY_UNPROVEN');
  if (row.marketKey.toLowerCase() !== pool.address.toLowerCase()) return research('MARKET_NOT_REGISTERED');
  if (!supported('asset.liquidity.concentrated', 'orca.whirlpools-mainnet-liquidity', 'solana')) return research('PROTOCOL_NOT_INTEGRATED');
  return { id: null, address: pool.address, execution: { kind: 'EXECUTABLE', action: 'liquidity', network: 'solana', asset: `${token0.symbol}/${token1.symbol}`, protocol: 'orca-dex',
    market: pool.address, request: `Add liquidity ${token0.symbol} and ${token1.symbol} on Solana` } };
}
function identityOf(row: ProviderYieldRow): YieldIdentity {
  switch (row.project) {
    case 'aave-v3': return aaveRow(row);
    case 'kamino-lend': case 'jupiter-lend': return solanaLendingRow(row, row.project);
    case 'uniswap-v3': return uniswapRow(row);
    case 'orca-dex': return orcaRow(row);
    default: return research(row.network === 'bitcoin' ? 'NETWORK_NOT_SUPPORTED' : 'PROTOCOL_NOT_INTEGRATED');
  }
}
/**
 * One row alone: what it was proved to be and what FloFi can do with it. Every proof rests on the provider's note (or on there being none), so a note that had to be
 * cleaned proves nothing: a blank one, or one that was only a link, is not Aave's Core market.
 */
export function identifyYieldRow(row: ProviderYieldRow): YieldIdentity {
  const identity = identityOf(row);
  return row.metaChanged && (identity.id !== null || identity.address !== null) ? research('IDENTITY_UNPROVEN') : identity;
}
export const executionOf = (row: ProviderYieldRow): YieldExecution => identifyYieldRow(row).execution;
/** Every row of one list. When two rows claim the same market neither is proved to be it, so neither is executable and neither lends its figures to it. */
export function identifyYieldRows(rows: readonly ProviderYieldRow[]): ReadonlyMap<string, YieldIdentity> {
  const found = rows.map(row => ({ row, identity: identifyYieldRow(row) })), claims = new Map<string, number>();
  const claimed = (identity: YieldIdentity, row: ProviderYieldRow) => identity.id ?? (identity.address ? `${row.network}:${identity.address}` : null);
  for (const { row, identity } of found) { const key = claimed(identity, row); if (key) claims.set(key, (claims.get(key) ?? 0) + 1); }
  return new Map(found.map(({ row, identity }) => { const key = claimed(identity, row); return [row.pool, key && claims.get(key)! > 1 ? research('IDENTITY_UNPROVEN') : identity]; }));
}
/** A Jupiter Lend Borrow vault reports what its collateral earns while it backs a loan. That is not an offer to earn a yield, so it is never listed as one. */
export const collateralOnly = (row: Pick<ProviderYieldRow, 'project' | 'meta'>): boolean => row.project === 'jupiter-lend' && row.meta !== null && row.meta.includes('/');

// ── Tokens and rows as markets ──────────────────────────────────────────────────────────────────────────────────────────────────────
const NATIVE_SYMBOL: Readonly<Record<string, string>> = Object.freeze({ ...Object.fromEntries(EVM_NETWORKS.profiles.map(({ key, native }) => [key, native.symbol])), solana: 'SOL', bitcoin: 'BTC' });
/** The asset as FloFi's registries name it: `verified` only for a native asset or an address the reserve registry or the network's catalog holds. */
export function yieldTokenOf(network: string, address: string | null, providerSymbol: string | null = null): YieldToken {
  if (address === null) return { address, symbol: NATIVE_SYMBOL[network] ?? providerSymbol, verified: Object.hasOwn(NATIVE_SYMBOL, network) };
  if (network === 'solana') {
    const pinned = Object.values(SOLANA_MAINNET_TOKENS).find(token => token.mint === address), listed = pinned ? undefined : solanaDisplayAsset(address);
    // Jupiter's verified list may give one symbol to several mints: such a symbol names none of them.
    const symbol = pinned?.symbol ?? (listed && solanaDisplaySymbolCount(listed.symbol) === 1 ? listed.symbol : null);
    return { address, symbol: symbol ?? providerSymbol, verified: symbol !== null };
  }
  const chain = chainOf(network), symbol = aaveYieldProfile(network, address)?.symbol ?? (chain && networkCatalog(chain) ? resolveNetworkAsset(chain, { address })?.symbol : null) ?? null;
  return { address: address.toLowerCase(), symbol: symbol ?? providerSymbol, verified: symbol !== null };
}
/** A provider's row as a market of its own (`defillama:<pool>`), with FloFi's verdict on it. */
export function marketOfProviderRow(row: ProviderYieldRow, identity: YieldIdentity, retrievedAt: string): YieldMarket {
  const underlying = underlyingOf(row), parts = underlying.length === 1 ? [row.symbol] : row.symbol.split('-'), named = parts.length === underlying.length;
  const category = categoryOf(row);
  return { id: providerYieldId(row.pool), source: 'DEFILLAMA', providerId: row.pool, protocol: row.project, protocolName: protocolNameOf(row.project), network: row.network, symbol: row.symbol,
    tokens: underlying.map((address, index) => yieldTokenOf(row.network, address, named ? parts[index]!.trim() || null : null)), address: identity.address, category, note: row.meta,
    apy: row.apy, apyBase: row.apyBase, apyReward: row.apyReward, borrowApy: null, apyMean30d: row.apyMean30d, tvlUsd: row.tvlUsd,
    // DefiLlama documents a lending market's figure as the liquidity still available, not everything supplied.
    tvlBasis: row.tvlUsd === null ? null : category === 'LENDING' ? 'AVAILABLE_LIQUIDITY' : 'POOL', stablecoin: row.stablecoin, outlier: row.outlier, observedAt: row.observedAt, retrievedAt,
    execution: identity.execution, ilRisk: row.ilRisk };
}
/** Whether an id names a market FloFi registers, or has the shape of a provider's. */
export function knownYieldMarketId(id: unknown): boolean {
  const ref = parseYieldMarketId(id);
  if (!ref) return false;
  return ref.kind === 'PROVIDER' || (ref.kind === 'AAVE' ? aaveYieldProfile(ref.network, ref.asset) !== null : solanaYieldMarket(ref.marketId) !== null);
}
/** Whether two assets, each on its network, are the same exact asset. */
export const sameYieldAsset = (network: string, a: string | null, b: string | null): boolean => yieldAssetKey(network, a) === yieldAssetKey(network, b);
