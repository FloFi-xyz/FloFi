// SPDX-License-Identifier: AGPL-3.0-only
import { METEORA_DLMM_MAINNET_LIQUIDITY as METEORA, AAVE_V3_LENDING_PROFILES, ASSET_SYMBOL, transferAllowsTokens, UNISWAP_LIQUIDITY_PROFILES, baseAssetRegistry, SOLANA_SWAP_RUNTIMES, ORCA_LIQUIDITY_PROFILES, SOLANA_TRANSFER_PROFILES } from '@defi-workflow-engine/action-registry';
import { createBaseSepoliaReviewContext, createEthereumSepoliaReviewContext, createReviewContext } from '@defi-workflow-engine/reference-linter';
import { isEvmNativeAsset, BITCOIN_MAINNET, type Asset, type SemanticWorkflow } from '@defi-workflow-engine/workflow-contracts';
import { createAuthoredTransfer, transferDetails, TRANSFER_NETWORKS, type TransferNetwork } from './robinhood-transfer-authoring';
import { classifyWalletEnvironment, type WalletEnvironment } from '../wallet/environment';
import type { Workflow } from './initial-workflow';
import { createSwapNode, swapDetails } from './swap-authoring';
import { createSolanaSwapNode, isSolanaTokenReference, solanaSwapDetails, type SolanaSwapInput } from './jupiter-authoring';
import { createUniswapLiquidityNode, uniswapLiquidityDetails } from './uniswap-liquidity-authoring';
import { createSolanaLiquidityNode, solanaLiquidityDetails } from './solana-liquidity-authoring';
import { createAuthoredSupply, createAuthoredBorrow, createAuthoredRepay, createAuthoredWithdraw, supplyDetails, borrowDetails, repayDetails, withdrawDetails, lendingProfileFor, lendingProfileOfReserve, lendingNodeAsset, lendingReservesFor, lendingSelectable } from './supply-authoring';
import { BASE_CHAIN, BASE_NETWORK, ROBINHOOD_CHAIN, ROBINHOOD_NETWORK, authoringAssetSymbol, featuredNetworkSymbols, featuredStockSymbols, resolveNetworkAsset } from './asset-catalogs';
import { CATALOG_SWAP_NETWORKS, catalogSwapDetails, createCatalogSwapAuthoringNode, type CatalogSwapNetwork } from './catalog-swap-authoring';
import { nativeUnitOf, networkIdentity } from './network-registry';
import { workflowPositionManagement } from './liquidity-positions';
import { DEFAULT_SLIPPAGE, DEFAULT_SLIPPAGE_BPS } from './slippage-policy';
import { CATALOG_LIQUIDITY_NETWORKS, createCatalogLiquidityNode, catalogLiquidityDetails, robinhoodFullRange, ROBINHOOD_LIQUIDITY_DEFAULT_FEE, type CatalogLiquidityNetwork } from './robinhood-liquidity-authoring';
import { SOLANA_LENDING_PROFILES } from '@defi-workflow-engine/action-registry';
import { SOLANA_LENDING_DEFAULT_POSITION, type SolanaLendingAmountMode } from '@defi-workflow-engine/workflow-contracts';
import { createSolanaLendingWorkflowNode, isSolanaLendingProtocol, SOLANA_LENDING_NETWORK, solanaLendingDetails, solanaLendingMarketOption, solanaLendingMarketOptions, solanaLendingSymbols,
  type SolanaLendingAction, type SolanaLendingMarketOption, type SolanaLendingProtocolId } from './solana-lending-authoring';

export type CryptoAction = 'swap' | 'pool' | 'supply' | 'borrow' | 'repay' | 'withdraw' | 'transfer';
/**
 * One network for the entire action. Assets never carry separate network selections. BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: a Solana lending
 * selection also names its protocol and its registry market id (`kamino-main-usdc`, `jupiter-lend-vault-1`), which fix the exact asset it moves;
 * every other selection (Aave included) never has these keys.
 */
export type CryptoSelection = { action: CryptoAction; network: string; from: string; to?: string; protocol?: SolanaLendingProtocolId; market?: string;
  /** The pool's protocol where a network has the pair in two: Meteora on Solana. Absent is Orca, as before. */ pool?: 'Meteora DLMM' };
export type CryptoSelections = Readonly<Record<string, CryptoSelection>>;
/**
 * `catalog`: the network's assets come from its official asset catalog (BUILD-RH-002 Robinhood Chain, BUILD-BASE-001 Base). `tokens` are
 * then the shortcuts shown as chips; any other catalog asset is reached through search and stays valid only while it resolves.
 */
export type CryptoPickerProfile = { network: string; chain: string; provider: string; tokens: readonly string[]; pair?: readonly [string, string]; catalog?: true;
  /** BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: a Solana lending protocol (one profile per protocol on the same network); absent everywhere else. */
  protocol?: SolanaLendingProtocolId };
const mainnetContext = createReviewContext({ registryId: 'reference.registry', capabilityId: 'swap.direct-transaction', actionId: 'asset.swap.exact-input', assets: baseAssetRegistry });
export function cryptoReviewContext(network: string) { return network === 'Base Sepolia' ? createBaseSepoliaReviewContext() : network === 'Ethereum Sepolia' ? createEthereumSepoliaReviewContext() : mainnetContext; }
/** BUILD-BASE-001: Base is a catalog network — USDC and WETH are its shortcuts; search reaches the validated catalog. */
const baseCatalog = (provider: string): CryptoPickerProfile => ({ network: BASE_NETWORK, chain: BASE_CHAIN, provider,
  get tokens() { return featuredNetworkSymbols(BASE_CHAIN); }, catalog: true });
const evm: readonly CryptoPickerProfile[] = [
  baseCatalog('Uniswap'),
  ...UNISWAP_LIQUIDITY_PROFILES.map(profile => ({ network: profile.network, chain: profile.chain, provider: 'Uniswap', tokens: ['USDC', 'WETH'] })),
];
/** Base's reference pair keeps its BUILD-002 declaration (`createSwapNode`); every other Base pair is a catalog swap. */
const isBaseReferencePair = (selection: CryptoSelection) => selection.network === BASE_NETWORK && ['USDC', 'WETH'].includes(selection.from) &&
  ['USDC', 'WETH'].includes(selection.to ?? '') && selection.from !== selection.to;
/** Robinhood Chain shortcuts: its stablecoin and wrapped ETH, then the featured Stock Tokens. Search reaches the full catalog. */
const robinhoodSwap: CryptoPickerProfile = { network: ROBINHOOD_NETWORK, chain: ROBINHOOD_CHAIN, provider: 'Uniswap',
  get tokens() { return ['USDG', 'WETH', ...featuredStockSymbols()]; }, catalog: true };
const swaps: readonly CryptoPickerProfile[] = [...evm, ...SOLANA_SWAP_RUNTIMES.map(runtime => ({ network: runtime.network, chain: runtime.chain, provider: runtime.providerLabel, tokens: Object.keys(runtime.tokens) })),
  robinhoodSwap, ...Object.entries(CATALOG_SWAP_NETWORKS).filter(([network]) => network !== BASE_NETWORK && network !== ROBINHOOD_NETWORK)
    .map(([network, chain]): CryptoPickerProfile => ({ network, chain, provider: 'Uniswap', get tokens() { return featuredNetworkSymbols(chain); }, catalog: true }))];
/** Pools on a catalog network take ERC-20s only; swaps take ERC-20s and native ETH (a native swap or a WETH9 wrap/unwrap); transfers may also send ETH. */
const erc20Only = (action: CryptoAction) => action === 'swap' || action === 'pool';
/** Aave V3 actions: one reserve of the network's market, identified by the registry (chain + address + decimals), never by the token list. */
export const lendingAction = (action: CryptoAction): action is 'supply' | 'borrow' | 'repay' | 'withdraw' =>
  action === 'supply' || action === 'borrow' || action === 'repay' || action === 'withdraw';
/**
 * BUILD-FLOFI-TOKEN-SELECTOR-WORKSPACE-001 (P01): a swap side on a Solana runtime that routes unlisted mints (Jupiter, mainnet) may be one exact
 * `mint@decimals` reference — the token picked from the verified Solana catalog search, the same reference Chat authors (CG-005). It is never a
 * symbol guess: authoring re-checks it (`createSolanaSwapNode`) and Simulate verifies the mint, its decimals and its token program on chain.
 */
function solanaExactSwapSide(profile: CryptoPickerProfile, symbol: string, action: CryptoAction): boolean {
  return action === 'swap' && isSolanaTokenReference(symbol) && SOLANA_SWAP_RUNTIMES.some(runtime => runtime.unlistedMints && runtime.chain === profile.chain);
}
/** A token of a profile: a shortcut, (catalog networks) any ERC-20 the current catalog resolves, or (Jupiter) an exact Solana mint reference. */
function profileHasToken(profile: CryptoPickerProfile, symbol: string | undefined, action: CryptoAction): boolean {
  if (!symbol) return false;
  if (solanaExactSwapSide(profile, symbol, action)) return true;
  // BUILD-FLOFI-BRIDGE-LIVE-FIX-003: a catalog network's native coin is a swap side of its own (a native swap or a WETH9 wrap/unwrap), never WETH.
  const nativeSwap = (asset: ReturnType<typeof resolveNetworkAsset>) => action === 'swap' && asset?.kind === 'NATIVE';
  if (profile.tokens.includes(symbol)) { const asset = profile.catalog ? resolveNetworkAsset(profile.chain, { symbol }) : null;
    return !profile.catalog || !erc20Only(action) || asset?.kind !== 'NATIVE' || nativeSwap(asset); }
  if (!profile.catalog || !ASSET_SYMBOL.test(symbol)) return false;
  const asset = resolveNetworkAsset(profile.chain, { symbol });
  return Boolean(asset && (!erc20Only(action) || asset.kind === 'ERC20' || nativeSwap(asset)));
}
const pools: readonly CryptoPickerProfile[] = [
  // BUILD-BASE-001: any two Base catalog ERC-20s at a standard tier (the canonical, owner-executable position), replacing the fork-only pair.
  baseCatalog('Uniswap v3'),
  ...UNISWAP_LIQUIDITY_PROFILES.map(profile => ({ network: profile.network, chain: profile.chain, provider: 'Uniswap v3', tokens: [profile.token0.symbol, profile.token1.symbol], pair: [profile.token0.symbol, profile.token1.symbol] as const })),
  // Orca Whirlpools: Solana Devnet (SOL/devUSDC test pool) and, BUILD-SOLANA-MAINNET-001, Solana mainnet-beta (SOL/USDC 0.30%, real funds).
  ...ORCA_LIQUIDITY_PROFILES.map(profile => ({ network: profile.network, chain: profile.chain, provider: profile.providerLabel,
    tokens: [profile.token0.symbol, profile.token1.symbol], pair: [profile.token0.symbol, profile.token1.symbol] as const })),
  // BUILD-RH-002: any two Robinhood Chain catalog ERC-20s (USDG, WETH, Stock Tokens); the pool follows the pair and fee tier.
  { network: ROBINHOOD_NETWORK, chain: ROBINHOOD_CHAIN, provider: 'Uniswap v3', get tokens() { return ['USDG', 'WETH', ...featuredStockSymbols()]; }, catalog: true },
  ...Object.entries(CATALOG_LIQUIDITY_NETWORKS).filter(([network]) => network !== BASE_NETWORK && network !== ROBINHOOD_NETWORK)
    .map(([network, chain]): CryptoPickerProfile => ({ network, chain, provider: 'Uniswap v3', get tokens() { return featuredNetworkSymbols(chain); }, catalog: true })),
];
/** Beside the network list, never in it: Solana stays one network, and its card's settings choose between the two protocols. */
const meteoraPool: CryptoPickerProfile = { network: METEORA.network, chain: METEORA.chain, provider: METEORA.providerLabel, tokens: [METEORA.token0.symbol, METEORA.token1.symbol], pair: [METEORA.token0.symbol, METEORA.token1.symbol] };
const transfers: readonly CryptoPickerProfile[] = Object.entries(TRANSFER_NETWORKS).map(([network, profile]): CryptoPickerProfile => profile.chain === ROBINHOOD_CHAIN
  // BUILD-RH-002: Robinhood Chain transfers native ETH and catalog assets; non-shortcut assets come from the official catalog.
  ? { network, chain: profile.chain, provider: 'Send', get tokens() { return ['ETH', 'USDG', 'WETH', ...featuredStockSymbols()]; }, catalog: true }
  // BUILD-BASE-001: Base likewise (ETH, then its shortcuts; search reaches the validated token list).
  : transferAllowsTokens(profile) ? { network, chain: profile.chain, provider: 'Send', get tokens() { return [nativeUnitOf(profile.chain).symbol, ...featuredNetworkSymbols(profile.chain)]; }, catalog: true }
  : { network, chain: profile.chain, provider: 'Native transfer', tokens: ['ETH'] })
  // BUILD-SOLANA-TRANSFER-UX-001: Solana mainnet-beta (SOL, USDC, USDT, real funds) and Devnet (SOL, devUSDC) on the same Send card.
  .concat(SOLANA_TRANSFER_PROFILES.map(profile => ({ network: profile.network, chain: profile.chain, provider: 'Send', tokens: profile.assets.map(asset => asset.symbol) })))
  .concat({ network: 'Bitcoin', chain: BITCOIN_MAINNET, provider: 'Send', tokens: ['BTC'] });
// BUILD AAVE-V3-EXPANSION-001: one entry per Aave market, listing every registered reserve (its original verified asset first). Live reserve
// state (frozen, paused, caps, liquidity, the owner's positions) is read by the card picker through `supplyReserves` and only orders and
// explains the options (`lending-card-catalog.ts`); Simulate re-reads it and refuses fail-closed.
const lending: readonly CryptoPickerProfile[] = [...new Set(AAVE_V3_LENDING_PROFILES.map(profile => profile.network))].map(network => {
  const reserves = AAVE_V3_LENDING_PROFILES.filter(profile => profile.network === network);
  return { network, chain: reserves[0]!.chain, provider: 'Aave V3', tokens: reserves.map(profile => profile.symbol) };
});
/**
 * BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: the same Supply / Borrow / Repay / Withdraw cards on Solana mainnet-beta, one profile per protocol
 * (Kamino Lend, Jupiter Lend) after the unchanged Aave markets. A protocol lists the verified symbols it offers for that action (Jupiter Lend
 * borrows only USDC / USDT against SOL); the market id in the selection, never the symbol alone, fixes the asset.
 */
const solanaLending = (action: SolanaLendingAction): readonly CryptoPickerProfile[] => SOLANA_LENDING_PROFILES.map(profile => ({ network: profile.network, chain: profile.chain,
  provider: profile.providerLabel, protocol: profile.protocol, tokens: solanaLendingSymbols(profile.protocol, action) })).filter(profile => profile.tokens.length > 0);
const lendingProfiles: Readonly<Record<SolanaLendingAction, readonly CryptoPickerProfile[]>> = {
  supply: [...lending, ...solanaLending('supply')], borrow: [...lending, ...solanaLending('borrow')],
  repay: [...lending, ...solanaLending('repay')], withdraw: [...lending, ...solanaLending('withdraw')] };
export function cryptoProfiles(action: CryptoAction): readonly CryptoPickerProfile[] { return action === 'swap' ? swaps : action === 'pool' ? pools : action === 'transfer' ? transfers : lendingProfiles[action]; }
export function cryptoNetworks(action: CryptoAction, environment: WalletEnvironment) {
  return cryptoProfiles(action).filter(profile => profile.chain === BITCOIN_MAINNET ? environment === 'mainnet' : environment !== 'unknown' && classifyWalletEnvironment(profile.chain) === environment);
}
/**
 * The network a new card starts on (an authoring default only; the owner can change it): the network the connected EVM wallet is on when it serves
 * the action, else the environment's first network. BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001 (final UX review UX-M3): a lending card of an owner
 * connected with a Solana mainnet wallet and no EVM account starts on Solana (its first protocol) — the only lending its wallet can sign — instead of
 * an Aave network. An owner with an EVM account keeps exactly the previous default.
 */
export function newCardProfile(action: CryptoAction, environment: WalletEnvironment, wallets: { readonly evmAccount: string | null | undefined;
  readonly evmChain: string | null | undefined; readonly solanaMainnet: boolean }): CryptoPickerProfile | null {
  const available = cryptoNetworks(action, environment);
  const solanaOnly = !wallets.evmAccount && wallets.solanaMainnet && lendingAction(action);
  const solana = solanaOnly ? available.find(profile => profile.network === SOLANA_LENDING_NETWORK && profile.protocol) : undefined;
  return solana ?? available.find(profile => profile.chain === wallets.evmChain) ?? available[0] ?? null;
}
/** The setup selection a Solana-only owner's new lending card starts with (`newCardProfile`), or null when the owner has an EVM account or none applies. */
export function solanaOnlyLendingStart(action: CryptoAction, environment: WalletEnvironment, wallets: { readonly evmAccount: string | null | undefined;
  readonly solanaMainnet: boolean }): CryptoSelection | null {
  if (wallets.evmAccount || !wallets.solanaMainnet || !lendingAction(action)) return null;
  const profile = newCardProfile(action, environment, { ...wallets, evmChain: null });
  return profile?.protocol ? selectCryptoNetwork(action, profile.network) : null;
}
/** The selection's profile: its network and (Solana lending) its protocol; a Solana lending network without a named protocol is its first protocol. */
export function cryptoProfile(selection: CryptoSelection) {
  if (selection.pool !== undefined) return selection.action === 'pool' && selection.network === meteoraPool.network && selection.pool === meteoraPool.provider ? meteoraPool : undefined;
  const profiles = cryptoProfiles(selection.action).filter(profile => profile.network === selection.network);
  return profiles.find(profile => profile.protocol === selection.protocol) ?? (selection.protocol === undefined ? profiles[0] : undefined);
}
/** BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: the lending protocols a network offers for an action (two on Solana; none on an Aave network). */
export function lendingProtocols(action: CryptoAction, network: string): readonly { readonly id: SolanaLendingProtocolId; readonly label: string }[] {
  return lendingAction(action) ? cryptoProfiles(action).filter(profile => profile.network === network && profile.protocol)
    .map(profile => ({ id: profile.protocol!, label: profile.provider })) : [];
}
/** The registry markets a Solana lending selection's asset can use (Jupiter Lend SOL supply: Earn and two Borrow vaults), in registry order. */
export function lendingMarketChoices(selection: CryptoSelection): readonly SolanaLendingMarketOption[] {
  if (!lendingAction(selection.action) || !isSolanaLendingProtocol(selection.protocol)) return [];
  return solanaLendingMarketOptions(selection.protocol, selection.action).filter(option => option.asset.symbol === selection.from);
}
const solanaSelection = (action: SolanaLendingAction, option: SolanaLendingMarketOption): CryptoSelection =>
  ({ action, network: SOLANA_LENDING_NETWORK, from: option.asset.symbol, protocol: option.protocol, market: option.marketId });
/** A Solana lending selection names one registry market of its protocol, for its action, whose moved asset is `from`; nothing else. */
function validSolanaLendingSelection(profile: CryptoPickerProfile, selection: CryptoSelection): boolean {
  if (!lendingAction(selection.action) || !profile.protocol || selection.protocol !== profile.protocol || selection.to !== undefined || typeof selection.market !== 'string') return false;
  const option = solanaLendingMarketOption(selection.market, selection.action);
  return Boolean(option && option.protocol === profile.protocol && option.asset.symbol === selection.from);
}
export function validCryptoSelection(selection: CryptoSelection): boolean {
  if (!selection || !['swap', 'pool', 'supply', 'borrow', 'repay', 'withdraw', 'transfer'].includes(selection.action) || Object.keys(selection).some(key => !['action', 'network', 'from', 'to', 'protocol', 'market', 'pool'].includes(key))) return false;
  const profile = cryptoProfile(selection);
  if (profile?.protocol) return validSolanaLendingSelection(profile, selection);
  // Only a Solana lending selection carries a protocol or a market (an Aave or any other selection stays exactly {action, network, from, to?}).
  if ('protocol' in selection || 'market' in selection) return false;
  if (!profile || !profileHasToken(profile, selection.from, selection.action)) return false;
  if (selection.action === 'pool' && profile.pair) return selection.from === profile.pair[0] && selection.to === profile.pair[1];
  return erc20Only(selection.action) ? Boolean(selection.to && selection.to !== selection.from && profileHasToken(profile, selection.to, 'swap')) : selection.to === undefined;
}
export function selectCryptoNetwork(action: CryptoAction, network: string, current?: CryptoSelection): CryptoSelection {
  const candidates = cryptoProfiles(action).filter(entry => entry.network === network);
  const profile = candidates.find(entry => current?.protocol !== undefined && entry.protocol === current.protocol) ?? candidates[0];
  if (!profile) throw new Error('ACTION_NETWORK_UNSUPPORTED');
  // BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: Solana lending starts on the current protocol (else the first), keeping the current asset — and its
  // market when it is one of this protocol's — where the protocol offers it.
  if (profile.protocol && lendingAction(action)) return solanaLendingSelectionFor(action, profile.protocol, current?.from, current?.market);
  const from = profile.pair?.[0] ?? (current && profile.tokens.includes(current.from) ? current.from : profile.tokens[0]!);
  // A Robinhood Chain pool starts as USDG against the first featured Stock Token (the live Stock Token / USDG pools), never USDG/WETH by accident;
  // a Base pool starts as USDC/WETH.
  const pooled = action === 'pool' && profile.catalog ? profile.chain !== ROBINHOOD_CHAIN ? profile.tokens.find(token => token !== from)
    : (from === 'USDG' ? featuredStockSymbols()[0] : 'USDG') : undefined;
  const to = profile.pair?.[1] ?? (erc20Only(action) ? current?.to && current.to !== from && profile.tokens.includes(current.to) ? current.to : pooled ?? profile.tokens.find(token => token !== from) : undefined);
  return { action, network, from, ...(to ? { to } : {}), ...action === 'pool' && current?.pool && network === current.network ? { pool: current.pool } : {} };
}

/** The Solana lending selection of a protocol: `market` when it is this protocol's market for `symbol`, else the first market of `symbol`, else the first. */
function solanaLendingSelectionFor(action: SolanaLendingAction, protocol: SolanaLendingProtocolId, symbol?: string, market?: string): CryptoSelection {
  const options = solanaLendingMarketOptions(protocol, action);
  const option = options.find(item => item.marketId === market && item.asset.symbol === symbol) ?? options.find(item => item.asset.symbol === symbol) ?? options[0];
  if (!option) throw new Error('ACTION_NETWORK_UNSUPPORTED');
  return solanaSelection(action, option);
}
/**
 * BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: the card's protocol choice on Solana (Kamino Lend ⇄ Jupiter Lend). The asset is kept when the other
 * protocol offers it for this action (its first market of that asset), else that protocol's first market. Only edits the card's draft.
 */
export function selectCryptoProtocol(selection: CryptoSelection, protocol: string): CryptoSelection {
  if (!lendingAction(selection.action) || !isSolanaLendingProtocol(protocol) || !cryptoProfiles(selection.action).some(p => p.network === selection.network && p.protocol === protocol))
    throw new Error('ACTION_PROTOCOL_UNSUPPORTED');
  if (selection.protocol === protocol) return selection;
  return solanaLendingSelectionFor(selection.action, protocol, selection.from);
}
/** BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: one exact registry market of the selection's protocol (e.g. Jupiter Lend Earn SOL or the SOL/USDC vault). */
export function selectCryptoMarket(selection: CryptoSelection, market: string): CryptoSelection {
  const option = lendingAction(selection.action) ? solanaLendingMarketOption(market, selection.action) : null;
  if (!option || option.protocol !== selection.protocol) throw new Error('ACTION_TOKEN_UNSUPPORTED');
  return solanaSelection(selection.action as SolanaLendingAction, option);
}

export type FollowOnSelection = { selection: CryptoSelection; issue?: never } | { selection?: CryptoSelection; issue: 'network' | 'asset' | 'ambiguous' };

/** An appended action can suggest the unique terminal step's output. Only authoring fields are seeded. */
export function followOnSelection(workflow: Workflow, action: CryptoAction, environment?: WalletEnvironment): FollowOnSelection | null {
  const nodes = workflow.nodes.filter(node => !node.actionType.startsWith('mock-'));
  if (!nodes.length) return null;
  const sources = new Set([...nodes.flatMap(node => node.dependencies), ...workflow.resourceEdges.map(edge => edge.fromNodeId)]);
  const tails = nodes.filter(node => !sources.has(node.nodeId));
  if (tails.length !== 1) return { issue: 'ambiguous' };
  return followOnSelectionFrom(tails[0]!, action, environment);
}
/**
 * BUILD-FLOFI-BETA-UX-INTELLIGENCE-001 (WS04): the same suggestion for an explicitly named predecessor — a Canvas connection between two existing
 * cards proposes the consumer's network and spending asset from the step it was just connected to. Same rules as `followOnSelection`.
 */
export function followOnSelectionFrom(predecessor: Workflow['nodes'][number], action: CryptoAction, environment?: WalletEnvironment): FollowOnSelection | null {
  const declaration = predecessor.inputs.find(input => input.kind === 'ASSET' && input.name === 'asset-out');
  const output = declaration?.kind === 'ASSET' ? declaration.value : predecessor.expectedOutputs.find(item => item.outputId === 'amount-out')?.asset;
  if (!output) return null;
  const profiles = environment ? cryptoNetworks(action, environment) : cryptoProfiles(action);
  const profile = profiles.find(item => item.chain === output.chainId);
  if (!profile) return { issue: 'network' };
  const sameNetwork = selectCryptoNetwork(action, profile.network);
  const symbol = followOnAsset(action, profile, output, predecessor.actionType === 'asset.swap.exact-input');
  if (!symbol) return { selection: sameNetwork, issue: 'asset' };
  try {
    const next = action === 'transfer' ? { ...sameNetwork, from: symbol } : selectCryptoToken(sameNetwork, 'source', symbol);
    if (next.from === symbol && validCryptoSelection(next)) return { selection: next };
  } catch { /* The authoring picker is the authority for action-specific combinations. */ }
  return { selection: sameNetwork, issue: 'asset' };
}

function followOnAsset(action: CryptoAction, profile: CryptoPickerProfile, output: Asset, swapOutput: boolean): string | null {
  // BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: a Solana lending market is matched by the delivered mint and decimals (Swap SOL → USDC → Supply USDC).
  // SOL is lent from the owner's native balance (wrapped inside the reviewed transaction): only a swap's unwrapped SOL output, or native SOL, funds it.
  if (lendingAction(action) && profile.protocol) {
    const options = solanaLendingMarketOptions(profile.protocol, action);
    const option = 'address' in output ? options.find(item => item.asset.mint === output.address && item.asset.decimals === output.decimals)
      : output.nativeId === 'SOL' && output.decimals === 9 ? options.find(item => item.asset.native) : undefined;
    return !option || (option.asset.native && 'address' in output && !swapOutput) ? null : option.asset.symbol;
  }
  if (lendingAction(action)) {
    const reserve = 'address' in output && lendingProfileOfReserve(output.chainId, output.address);
    return reserve && reserve.decimals === output.decimals ? reserve.symbol : null;
  }
  if (profile.chain.startsWith('solana:')) {
    const swap = SOLANA_SWAP_RUNTIMES.find(runtime => runtime.chain === profile.chain);
    const token = 'address' in output ? Object.values(swap?.tokens ?? {}).find(item => item.mint === output.address && item.decimals === output.decimals)
      : output.nativeId === 'SOL' && output.decimals === 9 ? swap?.tokens.SOL : undefined;
    // A swap unwraps its SOL output. A bridge's wrapped-SOL mint cannot be substituted for native SOL.
    return token?.symbol === 'SOL' && 'address' in output && !swapOutput ? null : token?.symbol ?? null;
  }
  if ('nativeId' in output) return isEvmNativeAsset(output) && output.chainId === profile.chain ? output.nativeId : null;
  const asset = resolveNetworkAsset(profile.chain, { address: output.address.toLowerCase() });
  if (!asset || asset.decimals !== output.decimals) return null;
  // A label is safe to seed only when the picker resolves it back to the very same asset.
  try { return authoringAssetSymbol(profile.chain, asset.symbol) === asset.symbol ? asset.symbol : null; }
  catch { return null; }
}
/** A test token and its mainnet asset, as one step moves between its network family's environments; any other token keeps its symbol. */
const TOKEN_COUNTERPARTS: readonly (readonly [string, string])[] = [['devUSDC', 'USDC']];
function counterpartToken(symbol: string, profile: CryptoPickerProfile, action: CryptoAction): string | null {
  if (profileHasToken(profile, symbol, action)) return symbol;
  const mapped = TOKEN_COUNTERPARTS.find(pair => pair.includes(symbol))?.find(token => token !== symbol);
  return mapped && profileHasToken(profile, mapped, action) ? mapped : null;
}
/**
 * BUILD-SOLANA-MAINNET-001: the same step on its own network family's counterpart in `environment` (Base Sepolia ↔ Base, Solana Devnet ↔
 * Solana, Robinhood Chain Testnet ↔ Robinhood Chain), each token kept or mapped to its explicit test/mainnet counterpart. Null when the family
 * has no such network there or a token has no counterpart: the step then stays as it is (blocked) instead of moving to another chain or asset.
 */
export function counterpartSelection(selection: CryptoSelection, environment: WalletEnvironment): CryptoSelection | null {
  const available = cryptoNetworks(selection.action, environment);
  if (available.some(profile => profile.network === selection.network)) return selection;
  const family = networkIdentity(cryptoProfile(selection)?.chain)?.family;
  const profile = family ? available.find(candidate => networkIdentity(candidate.chain)?.family === family) : undefined;
  if (!profile) return null;
  const from = counterpartToken(selection.from, profile, selection.action);
  const to = selection.to === undefined ? undefined : counterpartToken(selection.to, profile, selection.action);
  if (!from || to === null) return null;
  const next: CryptoSelection = { action: selection.action, network: profile.network, from, ...(to === undefined ? {} : { to }) };
  return validCryptoSelection(next) ? next : null;
}
/**
 * BUILD-SOLANA-MAINNET-001 (requirement C): the Swap card's arrow exchanges From and To on the same network; the new From is the spending
 * asset. Null for anything that is not a two-token swap, or when the reversed pair is not available on that network. The amount the owner typed
 * stays the owner's input (now in the new From token, re-validated against its decimals and limits); an estimated output is never used.
 */
export function invertCryptoSelection(selection: CryptoSelection): CryptoSelection | null {
  if (selection.action !== 'swap' || !selection.to || selection.to === selection.from) return null;
  const inverted: CryptoSelection = { action: 'swap', network: selection.network, from: selection.to, to: selection.from };
  return validCryptoSelection(inverted) ? inverted : null;
}
export function cryptoTokenOptions(selection: CryptoSelection, side: 'source' | 'destination') {
  const profile = cryptoProfile(selection);
  // A Solana lending card spends one asset: its protocol's symbols for this action (the market picker chooses among a symbol's markets).
  if (profile?.protocol) return side === 'source' ? profile.tokens : [];
  if (selection.action === 'pool' && !profile?.catalog) return [side === 'source' ? profile?.pair?.[0] : profile?.pair?.[1]].filter((token): token is string => Boolean(token));
  const current = side === 'source' ? selection.from : selection.to;
  // A catalog asset chosen through search stays visible next to the shortcuts.
  return profile?.catalog && current && !profile.tokens.includes(current) ? [...profile.tokens, current] : profile?.tokens ?? [];
}
export function selectCryptoToken(selection: CryptoSelection, side: 'source' | 'destination', token: string): CryptoSelection {
  const found = cryptoProfile(selection);
  // BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: a Solana lending card picks an asset its protocol offers (its current market when that market moves this
  // asset, else the asset's first market) or one exact market id of its protocol. Never another protocol's market, never the destination side.
  if (found?.protocol && lendingAction(selection.action)) {
    const options = solanaLendingMarketOptions(found.protocol, selection.action);
    const option = side !== 'source' ? undefined : options.find(item => item.marketId === token) ?? options.find(item => item.marketId === selection.market && item.asset.symbol === token)
      ?? options.find(item => item.asset.symbol === token);
    if (!option) throw new Error('ACTION_TOKEN_UNSUPPORTED');
    return solanaSelection(selection.action as SolanaLendingAction, option);
  }
  // P01: the verified Solana search names every token by `mint@decimals`; a listed token (USDC, USDT) stays its listed symbol, exactly as a
  // node reads back (`solanaSwapDetails`), and a listed mint with other decimals is refused rather than corrected.
  if (found && solanaExactSwapSide(found, token, selection.action)) {
    const [mint, decimals] = token.split('@');
    const listed = Object.entries(SOLANA_SWAP_RUNTIMES.find(runtime => runtime.chain === found.chain)?.tokens ?? {}).find(([, asset]) => asset.mint === mint);
    if (listed) { if (listed[1].decimals !== Number(decimals)) throw new Error('ACTION_TOKEN_UNSUPPORTED'); token = listed[0]; }
  }
  if (found?.catalog) {
    try { token = authoringAssetSymbol(found.chain, token); }
    catch (cause) {
      if (cause instanceof Error && cause.message === 'ASSET_REFERENCE_AMBIGUOUS') throw cause;
      throw new Error('ACTION_TOKEN_UNSUPPORTED', { cause });
    }
  }
  // BUILD-BASE-001: on a catalog network a searched asset is valid for transfers too (their source asset), not only swaps and pools.
  const searchable = (found?.catalog && (erc20Only(selection.action) || (selection.action === 'transfer' && side === 'source'))) || (found && solanaExactSwapSide(found, token, selection.action));
  if (!found || (!cryptoTokenOptions(selection, side).includes(token) && !(searchable && profileHasToken(found, token, selection.action))))
    throw new Error('ACTION_TOKEN_UNSUPPORTED');
  // KAN-39: a Send card's asset is its source token on every network, catalog or not (Solana's SOL / USDC / USDT shortcuts). Before, a
  // non-catalog network fell through to the unchanged selection below, so the Solana Send card silently ignored every token choice.
  if (selection.action === 'transfer') return side === 'source' ? { ...selection, from: token } : selection;
  // BUILD AAVE-V3-CARD-CATALOG-FIX-001: a lending card selects one registered reserve of its market (its only asset). The label must name exactly
  // that reserve (a label the token list resolves to another token is refused), so the authored node carries the registry's address and decimals.
  if (lendingAction(selection.action)) {
    const reserve = side === 'source' ? lendingReservesFor(selection.network).find(item => item.symbol === token) : undefined;
    if (!reserve || !lendingSelectable(selection.network, reserve)) throw new Error('ACTION_TOKEN_UNSUPPORTED');
    return { ...selection, from: reserve.symbol };
  }
  if (!erc20Only(selection.action) || (selection.action === 'pool' && !found.catalog)) return selection;
  const profile = found;
  const next = side === 'source' ? { ...selection, from: token } : { ...selection, to: token };
  if (next.from === next.to) {
    if (side === 'source') next.to = selection.from !== token ? selection.from : profile.tokens.find(asset => asset !== token)!;
    else next.from = selection.to !== token ? selection.to! : profile.tokens.find(asset => asset !== token)!;
  }
  return next;
}
type Node = Workflow['nodes'][number];
export function cryptoSelectionOf(node: Node): CryptoSelection | null {
  // BUILD-FLOFI-LIQUIDITY-LIFECYCLE-001: a step that manages an existing position is that position's own node: its network, pair and range are the
  // position's, never re-picked on the Canvas (a pool selection would re-author it as a deposit). The owner changes it from the Dashboard or chat.
  if (workflowPositionManagement({ nodes: [node] })) return null;
  // BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: a Solana lending step is its protocol and registry market (never an Aave reserve, never a symbol guess).
  const solanaLending = solanaLendingDetails(node);
  if (solanaLending) return solanaSelection(solanaLending.action, solanaLending);
  const network = [...swaps, ...pools, ...lending, ...transfers].find(profile => profile.chain === node.chainId)?.network;
  if (!network) return null;
  const transfer = transferDetails(node as Parameters<typeof transferDetails>[0]);
  // A Solana SPL token named by mint (decimals/program stated) is shown on its card but not re-picked from the shortcut list.
  if (transfer) return transfer.asset === 'Token' || transfer.asset === 'Stock Token' || transfer.decimals !== undefined ? null : { action: 'transfer', network, from: transfer.asset };
  if (node.actionType === 'asset.swap.exact-input') {
    const catalog = catalogSwapDetails(node);
    if (catalog) return catalog.fromAsset && catalog.toAsset ? { action: 'swap', network, from: catalog.from, to: catalog.to } : null;
    const solana = solanaSwapDetails(node);
    const evmSwap = node.chainId.startsWith('eip155:') ? swapDetails(node, cryptoReviewContext(network)) : null;
    return solana ? { action: 'swap', network, from: solana.from, to: solana.to } : evmSwap ? { action: 'swap', network, from: evmSwap.from, to: evmSwap.to } : null;
  }
  const catalogPool = catalogLiquidityDetails(node);
  if (catalogPool) return catalogPool.tokenA === 'Token' || catalogPool.tokenB === 'Token' ? null : { action: 'pool', network, from: catalogPool.tokenA, to: catalogPool.tokenB };
  // The BUILD-006 fork-only Base position (`asset.liquidity.uniswap-v3`) is a legacy declaration: the network picker never edits or converts it.
  if (uniswapLiquidityDetails(node) || solanaLiquidityDetails(node)) return { ...selectCryptoNetwork('pool', network), ...solanaLiquidityDetails(node)?.provider === 'Meteora DLMM' ? { pool: 'Meteora DLMM' as const } : {} };
  if (['supply', 'borrow', 'repay', 'withdraw', 'transfer'].includes(node.actionType) && AAVE_V3_LENDING_PROFILES.some(profile => profile.chain === node.chainId)) {
    // The node's own reserve (chain + address), never the market's first token.
    // A reserve that is not registered on this market is never shown (or re-picked) as the market's first token: the card stays fixed.
    const selection = selectCryptoNetwork(node.actionType as CryptoAction, network), reserve = lendingProfileOfReserve(node.chainId, lendingNodeAsset(node as SemanticWorkflow['nodes'][number]));
    return reserve && reserve.network === network ? { ...selection, from: reserve.symbol } : null;
  }
  return null;
}
export function canSelectCryptoAssets(node: Node, workflow: Workflow) {
  return Boolean(cryptoSelectionOf(node) && !node.lockedParameters.length && !node.inputs.some(input => input.kind === 'OUTPUT_REFERENCE') &&
    !workflow.resourceEdges.some(edge => edge.fromNodeId === node.nodeId || edge.toNodeId === node.nodeId));
}
export type CryptoActionInput = { selection: CryptoSelection; amount: string; secondAmount?: string; beneficiary?: string; slippage: string;
  /** Solana lending only (BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001): `FULL` repay / withdraw (absent: EXACT) and an explicit position (absent: the owner's DEFAULT). */
  amountMode?: SolanaLendingAmountMode; position?: string;
  /** Catalog-network pools only (BUILD-RH-002 Robinhood Chain, BUILD-BASE-001 Base): the Uniswap v3 fee tier (0.3% when absent). */ fee?: number;
  /** Transfer only (BUILD-RH-002): an explicit recipient address; the connected owner when absent. */ recipient?: string;
  rangeUnit?: 'PRICE' | 'TICK'; lower?: string; upper?: string };
/**
 * The tick range a new or re-networked pool starts with: Solana Devnet's and Ethereum Sepolia's full ranges, a catalog network's full range
 * at its default fee tier (BUILD-BASE-001: Base as well as Robinhood Chain — never Base Sepolia's 0.05% ticks, which a 0.3% pool cannot
 * use), else Base Sepolia's.
 */
export function defaultPoolRange(network: string): { readonly rangeUnit: 'TICK'; readonly lower: string; readonly upper: string } {
  const full = (tick: number) => ({ rangeUnit: 'TICK' as const, lower: String(-tick), upper: String(tick) });
  if (network === 'Solana Devnet' || network === 'Solana') return full(443584);
  if (network === 'Ethereum Sepolia') return full(887220);
  const catalog = networkIdentity(network);
  return catalog?.catalog ? full(robinhoodFullRange(ROBINHOOD_LIQUIDITY_DEFAULT_FEE, catalog.chain).tickUpper) : full(887270);
}
export function createCryptoActionNode(id: string, input: CryptoActionInput): SemanticWorkflow['nodes'][number] {
  const { amount, slippage } = input;
  const identity = networkIdentity(input.selection.network);
  // A lending reserve is resolved by `lendingProfileFor` (registry identity, cross-checked against the token list); the token list's own
  // label for that address is never substituted for the reserve's label.
  const selection = identity?.catalog && !lendingAction(input.selection.action) ? { ...input.selection, from: authoringAssetSymbol(identity.chain, input.selection.from),
    ...input.selection.to === undefined ? {} : { to: authoringAssetSymbol(identity.chain, input.selection.to) } } : input.selection;
  if (!validCryptoSelection(selection)) throw new Error('ACTION_ASSETS_UNSUPPORTED');
  // BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: a Solana lending selection authors the protocol's canonical node; its amount mode and position never
  // reach (or are silently dropped by) any other action.
  if (selection.protocol !== undefined) return solanaLendingActionNode(id, selection, input);
  if (input.amountMode !== undefined || input.position !== undefined) throw new Error('ACTION_ASSETS_UNSUPPORTED');
  if (selection.action === 'swap') {
    if (selection.network === 'Solana' || selection.network === 'Solana Devnet') return createSolanaSwapNode(id, { network: selection.network, from: selection.from, to: selection.to, amount, slippage } as SolanaSwapInput);
    if (Object.hasOwn(CATALOG_SWAP_NETWORKS, selection.network) && !isBaseReferencePair(selection))
      return createCatalogSwapAuthoringNode(id, { network: selection.network as CatalogSwapNetwork, from: selection.from, to: selection.to!, amount, slippage });
    return createSwapNode(id, selection.from === 'USDC' ? 'USDC_TO_WETH' : 'WETH_TO_USDC', amount, slippage, cryptoReviewContext(selection.network));
  }
  if (selection.action === 'pool' && Object.hasOwn(CATALOG_LIQUIDITY_NETWORKS, selection.network)) {
    const network = selection.network as CatalogLiquidityNetwork, fee = input.fee ?? ROBINHOOD_LIQUIDITY_DEFAULT_FEE, full = robinhoodFullRange(fee, CATALOG_LIQUIDITY_NETWORKS[network]);
    // No explicit range, or exactly the tier's full range, is the full range.
    const ranged = input.lower !== undefined && input.upper !== undefined && !(Number(input.lower) === full.tickLower && Number(input.upper) === full.tickUpper);
    if (ranged && input.rangeUnit !== 'TICK') throw new Error('LIQUIDITY_RANGE_INVALID');
    return createCatalogLiquidityNode(id, { network, tokenA: selection.from, tokenB: selection.to!, amountA: amount, amountB: input.secondAmount ?? '0', fee,
      ...ranged ? { rangeUnit: 'TICK' as const, lower: input.lower!, upper: input.upper! } : { rangeUnit: 'FULL' as const }, slippage });
  }
  if (selection.action === 'pool') {
    const range = { rangeUnit: input.rangeUnit ?? 'TICK', lower: input.lower ?? defaultPoolRange(selection.network).lower, upper: input.upper ?? defaultPoolRange(selection.network).upper, slippage };
    if (selection.network === 'Solana Devnet' || selection.network === 'Solana') return createSolanaLiquidityNode(id, { ...range, network: selection.network, maxSol: amount, maxDevUsdc: input.secondAmount ?? '0', ...selection.pool ? { provider: selection.pool } : {} });
    if (selection.network === 'Base Sepolia' || selection.network === 'Ethereum Sepolia') return createUniswapLiquidityNode(id, { ...range, network: selection.network, maxUsdc: amount, maxWeth: input.secondAmount ?? '0' });
    throw new Error('ACTION_NETWORK_UNSUPPORTED');
  }
  if (selection.action === 'transfer') return createAuthoredTransfer(id, { network: selection.network as TransferNetwork, asset: selection.from, amount, recipient: input.recipient ?? 'CONNECTED_OWNER' });
  const profile = lendingProfileFor(selection.network, selection.from);
  const lendingInput = { network: profile.network, asset: profile.symbol, amount, beneficiary: input.beneficiary ?? '' };
  return selection.action === 'supply' ? createAuthoredSupply(id, lendingInput) : selection.action === 'borrow' ? createAuthoredBorrow(id, lendingInput) : selection.action === 'repay' ? createAuthoredRepay(id, lendingInput) : createAuthoredWithdraw(id, { network: profile.network, asset: profile.symbol, amount, recipient: 'CONNECTED_OWNER' });
}
const SOLANA_POSITION = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
/**
 * BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: the canonical Kamino Lend / Jupiter Lend node of a validated Solana lending selection. The owner is
 * always the connected wallet (session state): the Canvas's EVM `beneficiary` is not part of this node, and fields no lending node has (a
 * recipient, a pool fee tier, a second amount, a price range) are refused rather than dropped. A position is the owner's DEFAULT position or an
 * explicit base58 address; a Jupiter Lend Earn deposit has no position.
 */
function solanaLendingActionNode(id: string, selection: CryptoSelection, input: CryptoActionInput): SemanticWorkflow['nodes'][number] {
  if (input.recipient !== undefined || input.fee !== undefined || input.secondAmount !== undefined || input.rangeUnit !== undefined || input.lower !== undefined || input.upper !== undefined)
    throw new Error('SOLANA_LENDING_FIELDS_UNSUPPORTED');
  const action = selection.action as SolanaLendingAction, position = input.position?.trim();
  if (position && position !== SOLANA_LENDING_DEFAULT_POSITION) {
    if (!SOLANA_POSITION.test(position)) throw new Error('SOLANA_LENDING_POSITION_INVALID');
    if (solanaLendingMarketOption(selection.market!, action)?.product === 'JUPITER_EARN') throw new Error('SOLANA_LENDING_POSITION_UNSUPPORTED');
  }
  return createSolanaLendingWorkflowNode(id, { protocol: selection.protocol!, action, marketId: selection.market!, amount: input.amount,
    ...input.amountMode ? { mode: input.amountMode } : {}, ...input.position !== undefined ? { position: input.position } : {} });
}
export function cryptoInputOf(node: Node): CryptoActionInput | null {
  const selection = cryptoSelectionOf(node);
  if (!selection) return null;
  const catalogSwap = catalogSwapDetails(node);
  if (catalogSwap) return { selection, amount: catalogSwap.amount, slippage: String(catalogSwap.slippage) };
  const catalogPool = catalogLiquidityDetails(node);
  if (catalogPool) return { selection, amount: catalogPool.amountA, secondAmount: catalogPool.amountB, rangeUnit: 'TICK', lower: String(catalogPool.tickLower),
    upper: String(catalogPool.tickUpper), slippage: catalogPool.slippage, fee: catalogPool.fee };
  const solana = solanaSwapDetails(node), uni = uniswapLiquidityDetails(node), orca = solanaLiquidityDetails(node);
  const evmSwap = selection.action === 'swap' && !solana ? swapDetails(node, cryptoReviewContext(selection.network)) : null;
  if (solana || evmSwap) return { selection, amount: (solana ?? evmSwap)!.amount, slippage: solana?.slippage ?? String(evmSwap!.slippage ?? DEFAULT_SLIPPAGE_BPS) };
  if (uni || orca) return { selection, amount: uni?.maxUsdc ?? orca!.maxSol, secondAmount: uni?.maxWeth ?? orca!.maxDevUsdc, rangeUnit: 'TICK', lower: String((uni ?? orca)!.tickLower), upper: String((uni ?? orca)!.tickUpper), slippage: (uni ?? orca)!.slippage };
  const transfer = transferDetails(node as Parameters<typeof transferDetails>[0]);
  if (transfer) return { selection, amount: transfer.amount, slippage: DEFAULT_SLIPPAGE, ...transfer.recipient !== 'CONNECTED_OWNER' ? { recipient: transfer.recipient } : {} };
  const solanaLending = solanaLendingDetails(node);
  if (solanaLending) return { selection, amount: solanaLending.amount, slippage: DEFAULT_SLIPPAGE, ...solanaLending.mode === 'FULL' ? { amountMode: 'FULL' as const } : {},
    ...solanaLending.position !== SOLANA_LENDING_DEFAULT_POSITION ? { position: solanaLending.position } : {} };
  const lending = supplyDetails(node as SemanticWorkflow['nodes'][number]) ?? borrowDetails(node as SemanticWorkflow['nodes'][number]) ?? repayDetails(node as SemanticWorkflow['nodes'][number]) ?? withdrawDetails(node as SemanticWorkflow['nodes'][number]);
  return lending ? { selection, amount: lending.amount, slippage: DEFAULT_SLIPPAGE, ...('beneficiary' in lending ? { beneficiary: lending.beneficiary } : {}) } : null;
}
