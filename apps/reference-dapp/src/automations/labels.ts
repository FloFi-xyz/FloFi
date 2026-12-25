// SPDX-License-Identifier: AGPL-3.0-only
/** BUILD-AUTOMATION-001: short, content-free descriptions of a bound action, for history rows and notifications (no address, no id). */
import type { StrategyInput, StrategySpec } from '../engine/strategy-spec';
import { planText, runsAsWorkflow } from './plan.ts';
import { NETWORKS } from '../engine/strategy-engine';
import { depositText, swapAssetLabel } from './explain.ts';
import { supplyOf } from './supply.ts';

/** The same of whatever a rule prepares, a plan of several steps included. */
export const actionLabel = (strategy: StrategyInput | null): string | null => runsAsWorkflow(strategy) ? planText(strategy, 'EN') : routeStrategyLabel(strategy as StrategySpec | null);
export function routeStrategyLabel(strategy: StrategySpec | null): string | null {
  if (strategy?.action === 'bridge') return `${strategy.amount} ${strategy.asset} (${strategy.sourceNetwork}) → ${strategy.outputAsset} (${strategy.destinationNetwork})`;
  const supply = supplyOf(strategy);
  if (supply) return depositText(supply.amount, supply.asset, NETWORKS[supply.network].label, 'EN');
  if (!strategy || strategy.action !== 'swap') return null;
  return `${strategy.amount} ${swapAssetLabel(strategy.inputAsset)} → ${swapAssetLabel(strategy.outputAsset)} on ${NETWORKS[strategy.network].label}`;
}
