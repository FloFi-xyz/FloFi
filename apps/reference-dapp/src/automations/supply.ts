// SPDX-License-Identifier: AGPL-3.0-only
/**
 * KAN-114: a recurring deposit in Aave V3, for a SCHEDULED_DCA rule. The markets and reserves are the registry's own (action-registry `AAVE_V3_MARKETS`), and the strategy is the one the
 * engine already composes for a deposit made by hand (`action: 'supply'`), credited to the wallet that owns the rule and to no other: an owner's input has no field for it.
 *
 * A reserve is offered when its registry label names exactly it (`lendingSelectable`) and a proposal can record it (`recordableSpend`, the store's own rule). Whether it takes a deposit now is
 * read live through the deployment's one yield port, which the worker already has: a reserve proved closed proposes nothing, and one that could not be read proves nothing.
 */
import type { AaveLendingProfile } from '@defi-workflow-engine/action-registry';
import { AUTOMATION_AAVE_MARKETS } from '../domain/automation-markets.ts';
import { networkIdentity } from '../domain/network-registry.ts';
import { lendingSelectable, parseLendingAmount } from '../domain/supply-authoring.ts';
import { aaveYieldId, type YieldReadPort } from '../domain/yield-market.ts';
import type { StrategySpec } from '../engine/strategy-spec';
import { recordableSpend } from './assets.ts';

export type SupplyNetwork = 'base' | 'arbitrum-one' | 'ethereum';
export type SupplyAction = { readonly kind: 'SUPPLY'; readonly protocol: 'AAVE_V3'; readonly network: SupplyNetwork; readonly asset: string; readonly amount: string };
/** An Aave deposit as the engine writes one: Solana lending names a protocol and no beneficiary. */
export type SupplyStrategy = Extract<StrategySpec, { beneficiary: string }> & { action: 'supply' };
export const SUPPLY_PROTOCOL = 'Aave V3';
const MARKETS = new Map(AUTOMATION_AAVE_MARKETS.map(market => [networkIdentity(market.chain)!.key as SupplyNetwork, market] as const));
/** The mainnets with an Aave V3 market in the registry. */
export const SUPPLY_NETWORKS: readonly SupplyNetwork[] = Object.freeze([...MARKETS.keys()]);
export const isSupplyNetwork = (network: string): network is SupplyNetwork => MARKETS.has(network as SupplyNetwork);
/** The reserves of a network a rule can deposit in, in the registry's order. */
export const supplyReserves = (network: SupplyNetwork): readonly AaveLendingProfile[] => { const market = MARKETS.get(network)!; return market.reserves.filter(reserve => recordableSpend(reserve.symbol) && lendingSelectable(market.network, reserve)); };
/** One of them by its exact label, or null: never another market's, and never one that only looks like it. */
export const supplyReserve = (network: SupplyNetwork, asset: string): AaveLendingProfile | null => supplyReserves(network).find(reserve => reserve.symbol === asset) ?? null;
/** The deposit of an action, credited to `owner`: the wallet that owns the rule, as the server verified it. */
export const supplyStrategy = ({ network, asset, amount }: SupplyAction, owner: string): SupplyStrategy => ({ version: 1, action: 'supply', network, asset, amount, beneficiary: owner });
/** The Aave deposit a bound strategy is, or null for every other action, Solana lending and the test networks included. */
export const supplyOf = (strategy: StrategySpec | null): (SupplyStrategy & { network: SupplyNetwork }) | null => strategy?.action === 'supply' && isSupplyNetwork(strategy.network) ? strategy as SupplyStrategy & { network: SupplyNetwork } : null;

// ── Whether it takes a deposit now ───────────────────────────────────────────────────────────────────────────────────────────────────────
/** Why a reserve provably takes no deposit, in the closed codes of the reader every other surface uses (`reference-compiler` aave-reserves). SUPPLY_CAP_EXCEEDED: its cap leaves less than this amount, as Simulate says it. */
export const CLOSED_RESERVE = ['RESERVE_FROZEN', 'RESERVE_PAUSED', 'RESERVE_INACTIVE', 'SUPPLY_CAP_REACHED', 'SUPPLY_CAP_EXCEEDED', 'NOT_LISTED_ON_CHAIN', 'RESERVE_IDENTITY_MISMATCH', 'RESERVE_UNAVAILABLE'] as const;
export type ClosedReserve = (typeof CLOSED_RESERVE)[number];
/** A due deposit whose reserve could not be read. The slot stays due and is tried again, as after a catalog that could not be read (`evaluator.ts`). */
export const RESERVE_NOT_READ = 'RESERVE_NOT_READ';
/** One on a network this deployment does not read Aave on. Nothing failed and Aave closed nothing; the slot waits the same way, for the network to be switched on. */
export const RESERVE_NETWORK_OFF = 'RESERVE_NETWORK_OFF';
/** OFF: this deployment does not serve that market. */
export type ReserveState = { readonly state: 'OPEN' } | { readonly state: 'CLOSED'; readonly code: ClosedReserve } | { readonly state: 'UNREAD' } | { readonly state: 'OFF' };
export type ReserveReader = (supply: Pick<SupplyAction, 'network' | 'asset' | 'amount'>) => Promise<ReserveState>;
const closed = (code: string): ReserveState => ({ state: 'CLOSED', code: CLOSED_RESERVE.find(known => known === code) ?? 'RESERVE_UNAVAILABLE' });
/** The reader of a deployment, over its yield port: one shared read of the market, bounded there. It never throws, and what it did not read is never open and never closed. */
export const reserveReader = (yields: Pick<YieldReadPort, 'byId'>): ReserveReader => async ({ network, asset, amount }) => {
  const reserve = supplyReserve(network, asset);
  if (!reserve) return closed('RESERVE_IDENTITY_MISMATCH');
  const id = aaveYieldId(network, reserve.asset), read = await yields.byId([id]).catch(() => null), market = read?.markets.find(item => item.id === id), execution = market?.execution;
  if (!execution) return { state: read?.sources.some(source => source.parts?.some(part => part.protocol === 'aave-v3' && part.network === network && part.status === 'DISABLED')) ? 'OFF' : 'UNREAD' };
  if (execution.kind !== 'EXECUTABLE') return closed(execution.kind === 'CLOSED_NOW' ? execution.reason : 'RESERVE_IDENTITY_MISMATCH');
  return market!.depositRoom !== undefined && BigInt(parseLendingAmount(amount, reserve.decimals)) > BigInt(market!.depositRoom) ? closed('SUPPLY_CAP_EXCEEDED') : { state: 'OPEN' };
};
