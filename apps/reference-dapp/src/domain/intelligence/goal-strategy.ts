// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-INTELLIGENCE-001: a goal plan as FloFi's canonical strategy contract — one v1 strategy, or a v2 step list whose funded steps carry
 * typed bindings (`{ step, amountFrom }`: the step spends what the earlier step actually delivered, capped by its own amount). MCP, the Developer
 * contract and the parity tests compose it with the same deterministic engine (`composeWorkflow`) as every other strategy; nothing here
 * composes, quotes or authorizes by itself. A supply needs its beneficiary (Aave credits that account): the caller passes the owner's address
 * the user gave, or the plan asks for it — FloFi never substitutes one. BUILD-FLOFI-POST-257-HOTFIX-001: MCP asks with the person's own linked
 * wallets as the options to confirm (`goalBeneficiary` in mcp/tools.ts), never choosing one itself.
 */
import type { StrategyInput, StrategySpec } from '../../engine/strategy-spec';
import { solanaLendingOffers } from '../authoring-capabilities';
import type { GoalStep } from './goal-planner';

/** The goal planner's protocol id (`kamino-lend` | `jupiter-lend`) as the strategy contract spells it (`kamino` | `jupiter-lend`), or null. */
const STRATEGY_PROTOCOL: Readonly<Record<string, string>> = Object.freeze({ 'kamino-lend': 'kamino', 'jupiter-lend': 'jupiter-lend' });
/**
 * BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: a supply step on the Solana lending protocol the goal named (no beneficiary: the signing Solana wallet owns
 * the position). The market is named only when the protocol has exactly one supply market for the asset; when it has several (Jupiter Lend SOL: Earn
 * or a Borrow vault's collateral) none is chosen here, so the composition refuses the ambiguity and the person names the market.
 */
function solanaLendingSupply(step: GoalStep, protocol: string): StrategySpec {
  const markets = solanaLendingOffers('supply').filter(offer => offer.protocol === protocol && offer.network.key === step.network &&
    offer.asset.toUpperCase() === step.inputAsset.toUpperCase()).map(offer => offer.marketId);
  return { action: 'supply', network: step.network, protocol, asset: step.inputAsset, amount: step.amount, ...markets.length === 1 ? { market: markets[0] } : {} } as StrategySpec;
}

export type GoalStrategy = { readonly ok: true; readonly strategy: StrategyInput } | { readonly ok: false; readonly code: 'GOAL_BENEFICIARY_REQUIRED' | 'GOAL_POOL_PRICE_REQUIRED' };
/** One plan step as a v1 strategy. Bridges: BEST is the universal router; otherwise the certified route's default routing. */
export function goalStepStrategy(step: GoalStep, beneficiary: string | null): StrategySpec | null {
  switch (step.action) {
    case 'swap': return { action: 'swap', network: step.network, inputAsset: step.inputAsset, outputAsset: step.outputAsset!, amount: step.amount } as StrategySpec;
    case 'bridge': return { action: 'bridge', sourceNetwork: step.network, destinationNetwork: step.destinationNetwork!, asset: step.inputAsset, amount: step.amount,
      ...step.routing === 'BEST' ? { routing: 'best', ...step.outputAsset ? { outputAsset: step.outputAsset } : {} } : { routing: 'auto' } } as StrategySpec;
    case 'supply': {
      const protocol = step.lendingProtocol ? STRATEGY_PROTOCOL[step.lendingProtocol] ?? null : null;
      if (step.lendingProtocol) return protocol ? solanaLendingSupply(step, protocol) : null;
      return beneficiary ? { action: 'supply', network: step.network, asset: step.inputAsset, amount: step.amount, beneficiary: beneficiary.toLowerCase() } as StrategySpec : null;
    }
    case 'add_liquidity': {
      const position = step.liquidity!;
      if (!position.rangeUnit || position.rangeUnit === 'PERCENT') return null;
      return { action: 'add_liquidity', network: step.network, maxAmounts: Object.fromEntries(position.deposits.map(deposit => [deposit.asset, deposit.maxAmount])),
        range: position.rangeUnit === 'FULL' ? { unit: 'full' } : { unit: position.rangeUnit.toLowerCase(), lower: position.lower!, upper: position.upper! },
        ...position.slippageBps !== null ? { slippageBps: Number(position.slippageBps) } : {},
        ...position.feeTier ? { feeTier: Number(position.feeTier) * 10_000 } : {} } as StrategySpec;
    }
  }
}
/** The whole plan as one strategy input (v1 for one step, v2 with bindings for several). */
export function goalStrategy(steps: readonly GoalStep[], beneficiary: string | null): GoalStrategy {
  if (steps.some(step => step.action === 'add_liquidity' && step.liquidity?.rangeUnit === 'PERCENT')) return { ok: false, code: 'GOAL_POOL_PRICE_REQUIRED' };
  const specs = steps.map(step => goalStepStrategy(step, beneficiary));
  if (specs.some(spec => spec === null)) return { ok: false, code: 'GOAL_BENEFICIARY_REQUIRED' };
  if (specs.length === 1) return { ok: true, strategy: { version: 1, ...specs[0]! } as StrategySpec };
  const bindings = steps.flatMap((step, index) => step.fundedBy === null ? [] : [{ step: index, amountFrom: step.fundedBy }]);
  return { ok: true, strategy: { version: 2, steps: specs as StrategySpec[], ...bindings.length ? { bindings } : {} } as StrategyInput };
}
