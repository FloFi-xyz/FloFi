// SPDX-License-Identifier: AGPL-3.0-only
/** BUILD-AUTOMATION-001: short, content-free descriptions of a bound action, for history rows and notifications (no address, no id). */
import type { StrategySpec } from '../engine/strategy-spec';
import { NETWORKS } from '../engine/strategy-engine';
import { depositText, swapAssetLabel } from './explain.ts';
import { supplyOf } from './supply.ts';

export function routeStrategyLabel(strategy: StrategySpec | null): string | null {
  if (strategy?.action === 'bridge') return `${strategy.amount} ${strategy.asset} (${strategy.sourceNetwork}) → ${strategy.outputAsset} (${strategy.destinationNetwork})`;
  const supply = supplyOf(strategy);
  if (supply) return depositText(supply.amount, supply.asset, NETWORKS[supply.network].label, 'EN');
  if (!strategy || strategy.action !== 'swap') return null;
  return `${strategy.amount} ${swapAssetLabel(strategy.inputAsset)} → ${swapAssetLabel(strategy.outputAsset)} on ${NETWORKS[strategy.network].label}`;
}
