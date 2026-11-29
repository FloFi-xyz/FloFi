// SPDX-License-Identifier: AGPL-3.0-only
import { ownDeclaration } from './node-declaration';
import { createSolanaLendingNode, isSolanaLendingNode, readSolanaLendingNode, SOLANA_LENDING_DEFAULT_POSITION, type SemanticWorkflow,
  type SolanaLendingAmountMode, type SolanaLendingOperation, type SolanaLendingProtocol } from '@defi-workflow-engine/workflow-contracts';
import { SOLANA_LENDING_PROFILES, solanaLendingAssetOf, solanaLendingMarket, solanaLendingMarketById, solanaLendingProfile, type SolanaLendingMarket,
  type SolanaLendingProduct, type SolanaLendingProfile } from '@defi-workflow-engine/action-registry';
import { formatTokenAmount, parseTokenAmount } from './jupiter-authoring';

/**
 * BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: Canvas cards, Chat, Copilot, MCP, Telegram and the Dashboard all author the same canonical Solana
 * lending node through this module. A market is chosen by its registry id (`kamino-main-usdc`, `jupiter-lend-earn-sol`, `jupiter-lend-vault-1`),
 * which fixes the protocol, the on-chain market and the exact asset (mint, decimals, token program) the operation moves; a symbol never selects
 * on its own. The owner is session state; a position is the owner's single position in that market (`DEFAULT`) or an explicit address.
 * Ethereum, Base and Arbitrum lending stays Aave V3 (supply-authoring.ts); the two families never read each other's nodes.
 */
export const SOLANA_LENDING_NETWORK = 'Solana' as const;
export type SolanaLendingProtocolId = SolanaLendingProtocol;
export type SolanaLendingAction = SolanaLendingOperation;
export const SOLANA_LENDING_PROTOCOL_IDS: readonly SolanaLendingProtocolId[] = Object.freeze(SOLANA_LENDING_PROFILES.map(profile => profile.protocol));
export const SOLANA_LENDING_PROTOCOL_LABELS: Readonly<Record<SolanaLendingProtocolId, string>> = Object.freeze(
  Object.fromEntries(SOLANA_LENDING_PROFILES.map(profile => [profile.protocol, profile.providerLabel])) as Record<SolanaLendingProtocolId, string>);
export const solanaLendingProtocolLabel = (protocol: string): string | null => SOLANA_LENDING_PROTOCOL_LABELS[protocol as SolanaLendingProtocolId] ?? null;
export const isSolanaLendingProtocol = (value: unknown): value is SolanaLendingProtocolId => typeof value === 'string' && (SOLANA_LENDING_PROTOCOL_IDS as readonly string[]).includes(value);

export type SolanaLendingAssetView = { readonly symbol: string; readonly mint: string; readonly decimals: number; readonly program: 'spl-token'; readonly native: boolean };
export type SolanaLendingMarketOption = {
  readonly protocol: SolanaLendingProtocolId; readonly providerLabel: string; readonly marketId: string; readonly market: string; readonly label: string;
  readonly product: SolanaLendingProduct;
  /** The asset this operation moves in this market (a vault: its collateral for supply/withdraw, its debt for borrow/repay). */
  readonly asset: SolanaLendingAssetView;
  /** Vaults only: the collateral and the debt asset of the pair, so a card can say "SOL collateral · USDC debt". */
  readonly collateral: SolanaLendingAssetView | null; readonly debt: SolanaLendingAssetView | null;
  /** Whether a deposit here can back a loan (Kamino reserve, Jupiter Lend vault); a Jupiter Lend Earn deposit never can. */
  readonly collateralEligible: boolean };
const assetView = (asset: NonNullable<ReturnType<typeof solanaLendingAssetOf>>): SolanaLendingAssetView =>
  ({ symbol: asset.symbol, mint: asset.mint, decimals: asset.decimals, program: asset.program, native: asset.native });
function optionOf(profile: SolanaLendingProfile, market: SolanaLendingMarket, action: SolanaLendingAction): SolanaLendingMarketOption | null {
  const asset = solanaLendingAssetOf(market, action);
  if (!asset) return null;
  return { protocol: profile.protocol, providerLabel: profile.providerLabel, marketId: market.id, market: market.address, label: market.label, product: market.product,
    asset: assetView(asset), collateral: market.product === 'JUPITER_VAULT' ? assetView(market.collateral) : null,
    debt: market.product === 'JUPITER_VAULT' ? assetView(market.debt) : null, collateralEligible: market.product !== 'JUPITER_EARN' };
}
/** Every pinned market of a protocol that supports the action, in registry order (optionally only those moving one exact mint). */
export function solanaLendingMarketOptions(protocol: SolanaLendingProtocolId, action: SolanaLendingAction, mint?: string): readonly SolanaLendingMarketOption[] {
  const profile = solanaLendingProfile(protocol);
  if (!profile) return [];
  return profile.markets.map(market => optionOf(profile, market, action)).filter((o): o is SolanaLendingMarketOption => o !== null && (mint === undefined || o.asset.mint === mint));
}
/** The verified symbols a protocol offers for an action (SOL, USDC, USDT), in registry order. */
export const solanaLendingSymbols = (protocol: SolanaLendingProtocolId, action: SolanaLendingAction): readonly string[] =>
  [...new Set(solanaLendingMarketOptions(protocol, action).map(option => option.asset.symbol))];
export const solanaLendingMarketOption = (marketId: string, action: SolanaLendingAction): SolanaLendingMarketOption | null => {
  const found = solanaLendingMarketById(marketId);
  return found ? optionOf(found.profile, found.market, action) : null;
};
/**
 * The market a symbol names for a protocol and action when exactly one exists (e.g. Kamino USDC supply, Jupiter Lend Earn USDC). Several markets
 * (Jupiter Lend SOL: Earn, vault 1, vault 2) need an explicit choice: null. `product` narrows Jupiter Lend to Earn or a Borrow vault.
 */
export function solanaLendingMarketFor(protocol: SolanaLendingProtocolId, action: SolanaLendingAction, symbol: string, product?: SolanaLendingProduct,
  debtSymbol?: string): SolanaLendingMarketOption | null {
  const matches = solanaLendingMarketOptions(protocol, action).filter(o => o.asset.symbol === symbol.toUpperCase() && (product === undefined || o.product === product) &&
    (debtSymbol === undefined || o.debt?.symbol === debtSymbol.toUpperCase()));
  return matches.length === 1 ? matches[0]! : null;
}

export type SolanaLendingInput = { readonly protocol: SolanaLendingProtocolId; readonly action: SolanaLendingAction; readonly marketId: string;
  /** Decimal amount in the market asset's units ("100", "0.5"). FULL repay: the owner's spending ceiling; FULL withdraw: the expected amount. */
  readonly amount: string; readonly mode?: SolanaLendingAmountMode;
  /** `DEFAULT` (the owner's single position in this market, resolved at Simulate) or an existing position address. */
  readonly position?: string };
/** The canonical node for a card, Chat or Dashboard request. Throws a closed `SOLANA_LENDING_*` code; never guesses a market or an amount. */
export function createSolanaLendingWorkflowNode(nodeId: string, input: SolanaLendingInput): SemanticWorkflow['nodes'][number] {
  const found = solanaLendingMarketById(input.marketId);
  if (!found || found.profile.protocol !== input.protocol) throw new Error('SOLANA_LENDING_MARKET_UNSUPPORTED');
  const asset = solanaLendingAssetOf(found.market, input.action);
  if (!asset) throw new Error('SOLANA_LENDING_OPERATION_UNSUPPORTED');
  const mode = input.mode ?? 'EXACT';
  if (mode === 'FULL' && input.action !== 'repay' && input.action !== 'withdraw') throw new Error('SOLANA_LENDING_FULL_UNSUPPORTED');
  let amount: string;
  try { amount = parseTokenAmount(input.amount.trim(), asset.decimals); } catch (cause) {
    throw new Error(cause instanceof Error && cause.message === 'AMOUNT_PRECISION' ? 'SOLANA_LENDING_AMOUNT_PRECISION' : 'SOLANA_LENDING_AMOUNT_INVALID', { cause });
  }
  const position = input.position?.trim() || SOLANA_LENDING_DEFAULT_POSITION;
  return createSolanaLendingNode(nodeId, { chain: found.profile.chain, protocol: input.protocol, operation: input.action, market: found.market.address,
    asset: { mint: asset.mint, decimals: asset.decimals, program: asset.program }, amount, mode, position });
}

export type SolanaLendingDetails = SolanaLendingMarketOption & { readonly network: typeof SOLANA_LENDING_NETWORK; readonly action: SolanaLendingAction;
  readonly amount: string; readonly units: string; readonly mode: SolanaLendingAmountMode; readonly position: string; readonly chain: string };
type NodeLike = SemanticWorkflow['nodes'][number] | { readonly actionType: string; readonly chainId: string; readonly adapterConstraints?: unknown };
/** The authored fields of a Solana lending node for display and editing, or null for any other node (Aave included). Never throws. */
export function solanaLendingDetails(input: NodeLike): SolanaLendingDetails | null {
  const node = ownDeclaration(input);
  if (!('adapterConstraints' in node) || !node.adapterConstraints || !isSolanaLendingNode(node as SemanticWorkflow['nodes'][number])) return null;
  try {
    const fields = readSolanaLendingNode({ ...(node as SemanticWorkflow['nodes'][number]), dependencies: [] });
    const profile = solanaLendingProfile(fields.protocol, fields.chain), market = profile ? solanaLendingMarket(profile, fields.market) : null;
    const option = profile && market ? optionOf(profile, market, fields.operation) : null;
    if (!option || option.asset.mint !== fields.asset.mint || option.asset.decimals !== fields.asset.decimals) return null;
    return { ...option, network: SOLANA_LENDING_NETWORK, action: fields.operation, amount: formatTokenAmount(fields.amount, fields.asset.decimals), units: fields.amount,
      mode: fields.mode, position: fields.position, chain: fields.chain };
  } catch { return null; }
}
/** The lending family of a node: Aave V3 (EVM), a Solana lending protocol, or null for a non-lending node. Never throws. */
export function lendingProtocolOf(node: NodeLike): 'aave-v3' | SolanaLendingProtocolId | null {
  if (!['supply', 'borrow', 'repay', 'withdraw'].includes(node.actionType)) return null;
  const constraints = 'adapterConstraints' in node ? node.adapterConstraints as { readonly protocols?: readonly string[]; readonly adapters?: readonly { readonly id: string }[] } | undefined : undefined;
  if (constraints?.adapters && isSolanaLendingNode(node as SemanticWorkflow['nodes'][number])) {
    const protocol = constraints.protocols?.[0];
    return isSolanaLendingProtocol(protocol) ? protocol : null;
  }
  return node.chainId.startsWith('eip155:') ? 'aave-v3' : null;
}
export const isSolanaLendingWorkflowNode = (node: NodeLike): boolean => solanaLendingDetails(node) !== null;
/** The workflow's Solana lending steps (in order), for sequence planning and runtime routing. */
export const solanaLendingNodes = (workflow: Pick<SemanticWorkflow, 'nodes'>) => workflow.nodes.filter(node => isSolanaLendingNode(node));
/** The protocol of a workflow's single Solana lending node (e.g. one sequence step's projection), or null (none, several, or not a lending node). */
export function solanaLendingProtocolOfWorkflow(workflow: Pick<SemanticWorkflow, 'nodes'>): SolanaLendingProtocolId | null {
  const nodes = solanaLendingNodes(workflow), protocol = nodes.length === 1 ? lendingProtocolOf(nodes[0]!) : null;
  return isSolanaLendingProtocol(protocol) ? protocol : null;
}
