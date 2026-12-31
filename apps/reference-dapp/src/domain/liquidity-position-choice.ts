// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-LIQUIDITY-LIFECYCLE-001: what an owner can choose to do with a verified position, and the pool it is prepared on. Moved here from the Dashboard's own component, so
 * that the server prepares the same command for a Guardian (BUILD-FLOFI-POSITION-GUARDIAN-001) without loading a screen. Pure: only what the verified view offers can be chosen.
 */
import type { LiquidityPositionPoolInput } from './commands.ts';
import { isSolanaPositionProtocol, liquidityPositionChoiceValid, type LiquidityPositionChoice, type LiquidityPositionView } from './liquidity-positions.ts';
import { DEFAULT_SLIPPAGE_BPS } from './slippage-policy.ts';

/** The Dashboard's three position actions; each is offered only when the verified view lists its operation. */
export type LiquidityPositionAction = 'COLLECT' | 'REMOVE' | 'CLOSE';
/** The actions a verified position offers now, only from `view.operations` (capability-driven; never inferred here). */
export function liquidityPositionActions(view: Pick<LiquidityPositionView, 'operations' | 'manageable'>): LiquidityPositionAction[] {
  if (!view.manageable.ok) return [];
  return [...view.operations.includes('COLLECT') ? ['COLLECT' as const] : [], ...view.operations.includes('DECREASE') ? ['REMOVE' as const] : [],
    ...view.operations.includes('EXIT') ? ['CLOSE' as const] : []];
}
/**
 * The owner's choice for one action. Remove liquidity: a share of the position (100% removes everything and keeps a Uniswap NFT); Close position:
 * a Uniswap exit that burns the emptied NFT only because the owner picked it, an Orca exit (which always closes the position). Null when the
 * view does not offer it.
 */
export function liquidityPositionChoiceFor(view: LiquidityPositionView, action: LiquidityPositionAction, shareBps = 5_000): LiquidityPositionChoice | null {
  if (!liquidityPositionActions(view).includes(action)) return null;
  const orca = isSolanaPositionProtocol(view.ref.protocol), position = view.ref;
  let choice: LiquidityPositionChoice | null;
  if (action === 'COLLECT') choice = { position, operation: 'COLLECT', partBps: null, close: false };
  else if (action === 'CLOSE') choice = { position, operation: 'EXIT', partBps: null, close: true };
  // 100%: every unit of liquidity, the Uniswap NFT kept (an Orca exit always closes its position, so it is "Close position" only).
  else if (shareBps >= 10_000) choice = !orca && view.operations.includes('EXIT') ? { position, operation: 'EXIT', partBps: null, close: false } : null;
  else choice = { position, operation: 'DECREASE', partBps: shareBps, close: false };
  return choice && liquidityPositionChoiceValid(choice) ? choice : null;
}
/** The pool node a position operation is prepared on: the verified pool, its exact range and the principal it held (never deposited). `slippageBps`: the bound of what a removal pays. */
export function liquidityPositionPoolOf(view: LiquidityPositionView, slippageBps: number = DEFAULT_SLIPPAGE_BPS): LiquidityPositionPoolInput {
  return { token0: view.token0, token1: view.token1, feeTier: view.feeTier, tickLower: view.tickLower, tickUpper: view.tickUpper,
    amount0: view.principal[0] ?? '0', amount1: view.principal[1] ?? '0', slippageBps };
}
