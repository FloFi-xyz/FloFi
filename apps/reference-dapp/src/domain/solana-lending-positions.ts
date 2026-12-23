// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001 (Dashboard): one Kamino Lend obligation, Jupiter Lend Borrow vault position or Jupiter Lend Earn deposit
 * of the connected Solana wallet as the Dashboard shows it, and the position actions it offers (Add supply, Borrow, Repay, Withdraw, Repay all,
 * Withdraw all). Every action authors the protocol's canonical node through `createSolanaLendingWorkflowNode`, bound to this position's protocol,
 * market and explicit position address (never another market, never the DEFAULT lookup for a position that has an address); it only PREPARES the
 * step on the Canvas: the owner still simulates, reviews and signs in their wallet.
 *
 * Risk is protocol-native and never an Aave health factor: Kamino LTV vs max LTV vs liquidation LTV; Jupiter Lend vault debt ratio vs collateral
 * factor vs liquidation threshold; Earn has no risk metric (it is not collateral). A value that was not read is null ("Unavailable"), never zero.
 */
import type { CryptoActionInput } from './crypto-action-picker';
import { formatTokenAmount } from './jupiter-authoring';
import { DEFAULT_SLIPPAGE } from './slippage-policy';
import { createSolanaLendingWorkflowNode, SOLANA_LENDING_NETWORK, solanaLendingMarketOption, solanaLendingMarketOptions, type SolanaLendingAction,
  type SolanaLendingInput, type SolanaLendingProtocolId } from './solana-lending-authoring';

export type LendingPositionKind = 'KAMINO_OBLIGATION' | 'JUPITER_VAULT' | 'JUPITER_EARN';
export type LendingPositionRef = { readonly protocol: SolanaLendingProtocolId; readonly chain: string; readonly kind: LendingPositionKind;
  /** Kamino: the obligation address; Jupiter Lend vault: the Position account; Earn: the jlToken (share) mint. */
  readonly positionId: string; readonly owner: string };
/** One supplied or borrowed asset of a position (raw units of the asset; null when it was not read, never zero). */
export type LendingPositionAmount = { readonly marketId: string | null; readonly symbol: string; readonly mint: string; readonly decimals: number;
  readonly units: string | null;
  /** The protocol's own oracle value in USD (Kamino), never a Chainlink valuation; null when the protocol gives none. */
  readonly valueUsd: string | null;
  /** Current base rate of this market read on chain (supplied: supply APR; borrowed: borrow APR), bps; null when unread. */
  readonly aprBps: number | null;
  /** Jupiter Lend Earn rewards stream verified on chain, shown separately and never added to the base rate. */
  readonly rewardsAprBps: number | null;
  /** Supplied only: what can be withdrawn now where FloFi can compute it (no debt, and the market's available liquidity read), else null. */
  readonly withdrawableUnits: string | null;
  /** Borrowed only: the ceiling "Repay all" proposes (`solanaLendingFullRepayCeiling`, the most the owner authorizes), else null. */
  readonly repayAllUnits: string | null };
/** A position total: protocol-oracle USD (Kamino), or units of the vault's debt asset at the vault oracle price (Jupiter Lend vault). */
export type LendingPositionValue = { readonly kind: 'USD'; readonly amount: string } | { readonly kind: 'TOKEN'; readonly units: string; readonly symbol: string; readonly decimals: number };
export type LendingPositionRisk =
  /** `unread`: why the figures are null when Kamino has them and they are not current (a closed code): by a reserve's own rule, its price is too old. */
  | { readonly model: 'KAMINO_LTV'; readonly ltvBps: number | null; readonly maxLtvBps: number | null; readonly liquidationLtvBps: number | null; readonly unread?: string }
  | { readonly model: 'JUPITER_VAULT_RATIO'; readonly debtRatioBps: number | null; readonly collateralFactorBps: number | null;
    readonly liquidationThresholdBps: number | null; readonly liquidationMaxLimitBps: number | null }
  | { readonly model: 'NONE' };
/** Why FloFi shows a position read-only (it never prepares an action on it). */
export type LendingPositionReadOnly = 'ELEVATION_GROUP' | 'OBLIGATION_TYPE' | 'RESERVE_NOT_SUPPORTED' | 'MARKET_NOT_SUPPORTED' | 'POSITION_UNIDENTIFIED' | 'NOT_MANAGEABLE';
export type LendingPositionIdentifier = { readonly kind: 'OBLIGATION' | 'LENDING_MARKET' | 'VAULT' | 'POSITION' | 'POSITION_NFT' | 'POSITION_MINT' | 'SHARE_MINT' |
  'SHARE_ACCOUNT' | 'SHARES' | 'ELEVATION_GROUP'; readonly value: string };
export type LendingPositionView = {
  readonly ref: LendingPositionRef;
  /** The registry market of a vault or Earn position (`jupiter-lend-vault-1`, `jupiter-lend-earn-usdc`); null for a Kamino obligation (it spans reserves). */
  readonly marketId: string | null;
  /** Market or vault name: 'Kamino Main Market', 'Jupiter Lend Borrow · SOL/USDC', 'Jupiter Lend Earn · USDC'. */
  readonly label: string;
  readonly identifiers: readonly LendingPositionIdentifier[];
  readonly supplied: readonly LendingPositionAmount[]; readonly borrowed: readonly LendingPositionAmount[];
  readonly collateralValue: LendingPositionValue | null; readonly debtValue: LendingPositionValue | null;
  /** The protocol's remaining borrowing capacity (its max LTV), not FloFi's stricter limit; null when not computable. */
  readonly borrowCapacity: LendingPositionValue | null;
  readonly risk: LendingPositionRisk;
  readonly manageable: boolean; readonly readOnly: LendingPositionReadOnly | null;
  /** Freshness: the slot the position was read at, and when / at which slot the rates were read (null when they were not). */
  readonly slot: number; readonly ratesObservedAt: string | null; readonly ratesSlot: number | null };
export const lendingPositionKey = (ref: LendingPositionRef) => `${ref.chain}:${ref.protocol}:${ref.kind}:${ref.positionId}`;

export type LendingPositionAction = 'SUPPLY' | 'BORROW' | 'REPAY' | 'WITHDRAW' | 'REPAY_ALL' | 'WITHDRAW_ALL';
export const LENDING_POSITION_ACTIONS: readonly LendingPositionAction[] = Object.freeze(['SUPPLY', 'BORROW', 'REPAY', 'WITHDRAW', 'REPAY_ALL', 'WITHDRAW_ALL']);
const OPERATION: Readonly<Record<LendingPositionAction, SolanaLendingAction>> = Object.freeze({ SUPPLY: 'supply', BORROW: 'borrow', REPAY: 'repay', WITHDRAW: 'withdraw',
  REPAY_ALL: 'repay', WITHDRAW_ALL: 'withdraw' });
/** One market an action can use for this position. FULL targets carry the amount they author (Repay all: the ceiling; Withdraw all: what is held now). */
export type LendingPositionTarget = { readonly action: LendingPositionAction; readonly operation: SolanaLendingAction; readonly marketId: string; readonly label: string;
  readonly symbol: string; readonly decimals: number; readonly mode: 'EXACT' | 'FULL'; readonly amount: string | null;
  /** What the position holds or owes in this market now (raw), when read. */ readonly current: string | null };
const positive = (units: string | null | undefined) => typeof units === 'string' && /^[0-9]{1,40}$/.test(units) && BigInt(units) > 0n;
const exactZero = (units: string | null | undefined) => typeof units === 'string' && /^0+$/.test(units);

/**
 * The markets each action can use for a manageable position, from what was read (capability-driven, never inferred from a symbol):
 * Kamino: Add supply / Borrow on any pinned Main Market reserve (Borrow only with collateral), Repay / Withdraw on the reserves it owes / holds;
 * a Jupiter Lend vault: its own collateral and debt; Earn: Add supply and Withdraw of its own asset. Repay all needs the ceiling the scan computed;
 * Withdraw all needs a position whose debt was read as none.
 */
export function lendingPositionTargets(view: LendingPositionView): LendingPositionTarget[] {
  if (!view.manageable) return [];
  const protocol = view.ref.protocol, targets: LendingPositionTarget[] = [];
  const add = (action: LendingPositionAction, marketId: string | null, current: string | null, units?: string | null) => {
    const option = marketId ? solanaLendingMarketOption(marketId, OPERATION[action]) : null;
    if (!option || option.protocol !== protocol || targets.some(t => t.action === action && t.marketId === option.marketId)) return;
    if (units !== undefined && !positive(units)) return;
    targets.push({ action, operation: OPERATION[action], marketId: option.marketId, label: option.label, symbol: option.asset.symbol, decimals: option.asset.decimals,
      mode: units === undefined ? 'EXACT' : 'FULL', amount: units === undefined || units === null ? null : formatTokenAmount(units, option.asset.decimals), current });
  };
  const held = view.supplied.filter(entry => entry.marketId !== null && positive(entry.units));
  const owed = view.borrowed.filter(entry => entry.marketId !== null && positive(entry.units));
  // "No debt" only when every debt of the position was read as exactly zero (an unread debt is never assumed to be none).
  const noDebt = view.borrowed.every(entry => exactZero(entry.units));
  const collateral = view.ref.kind !== 'JUPITER_EARN' && held.length > 0;
  if (view.ref.kind === 'KAMINO_OBLIGATION') {
    for (const option of solanaLendingMarketOptions(protocol, 'supply')) add('SUPPLY', option.marketId, view.supplied.find(e => e.marketId === option.marketId)?.units ?? null);
    if (collateral) for (const option of solanaLendingMarketOptions(protocol, 'borrow')) add('BORROW', option.marketId, view.borrowed.find(e => e.marketId === option.marketId)?.units ?? null);
  } else {
    add('SUPPLY', view.marketId, held[0]?.units ?? view.supplied[0]?.units ?? null);
    if (collateral && view.ref.kind === 'JUPITER_VAULT') add('BORROW', view.marketId, view.borrowed[0]?.units ?? null);
  }
  for (const entry of owed) add('REPAY', entry.marketId, entry.units);
  for (const entry of owed) add('REPAY_ALL', entry.marketId, entry.units, entry.repayAllUnits);
  for (const entry of held) add('WITHDRAW', entry.marketId, entry.units);
  if (noDebt) for (const entry of held) add('WITHDRAW_ALL', entry.marketId, entry.units, entry.units);
  return LENDING_POSITION_ACTIONS.flatMap(action => targets.filter(target => target.action === action));
}
/** The actions a position offers now, in display order. */
export const lendingPositionActions = (view: LendingPositionView): LendingPositionAction[] =>
  LENDING_POSITION_ACTIONS.filter(action => lendingPositionTargets(view).some(target => target.action === action));

/**
 * The step one action authors for this position: its protocol, the target's market, the amount (FULL: the target's own amount) and this position's
 * explicit address (an Earn deposit has none: the owner's own Earn shares). Validated with `createSolanaLendingWorkflowNode`; throws its closed
 * `SOLANA_LENDING_*` code (an empty or invalid amount: `SOLANA_LENDING_AMOUNT_INVALID`). A target that is not this position's own is refused.
 */
export function lendingPositionChoice(view: LendingPositionView, target: Pick<LendingPositionTarget, 'action' | 'marketId'>, amountText?: string): SolanaLendingInput {
  const own = lendingPositionTargets(view).find(t => t.action === target.action && t.marketId === target.marketId);
  if (!own) throw new Error('SOLANA_LENDING_POSITION_ACTION_UNAVAILABLE');
  const amount = own.mode === 'FULL' ? own.amount! : (amountText ?? '').trim();
  const position = view.ref.kind === 'JUPITER_EARN' ? null : view.ref.positionId;
  const input: SolanaLendingInput = { protocol: view.ref.protocol, action: own.operation, marketId: own.marketId, amount, ...own.mode === 'FULL' ? { mode: 'FULL' as const } : {},
    ...position ? { position } : {} };
  createSolanaLendingWorkflowNode('node-position-preview', input);
  return input;
}
/** The Canvas command input of a prepared choice (the same ADD_CRYPTO_ACTION a Solana lending card commits), validated again. */
export function lendingPositionCommandInput(choice: SolanaLendingInput): CryptoActionInput {
  const option = solanaLendingMarketOption(choice.marketId, choice.action);
  if (!option || option.protocol !== choice.protocol) throw new Error('SOLANA_LENDING_MARKET_UNSUPPORTED');
  createSolanaLendingWorkflowNode('node-position-preview', choice);
  return { selection: { action: choice.action, network: SOLANA_LENDING_NETWORK, from: option.asset.symbol, protocol: choice.protocol, market: choice.marketId },
    amount: choice.amount, slippage: DEFAULT_SLIPPAGE, ...choice.mode === 'FULL' ? { amountMode: 'FULL' as const } : {}, ...choice.position ? { position: choice.position } : {} };
}
/**
 * Why the Dashboard may not prepare a lending position action on the open workflow now (null: it may): while that workflow is being executed or
 * checked nothing changes; a workflow with other steps is replaced only after the owner explicitly starts a new workflow for the position.
 */
export function lendingPositionPreparationRefusal(workflow: { readonly nodes: readonly { readonly actionType: string }[] }, executing: boolean):
  'POSITION_WORKFLOW_EXECUTING' | 'POSITION_WORKFLOW_HAS_OTHER_STEPS' | null {
  if (executing) return 'POSITION_WORKFLOW_EXECUTING';
  return workflow.nodes.some(node => !node.actionType.startsWith('mock-')) ? 'POSITION_WORKFLOW_HAS_OTHER_STEPS' : null;
}
