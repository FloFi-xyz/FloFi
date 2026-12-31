// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-UFA-008 (P04): what a rebalance leaves undone because the surplus is on another network (`portfolio-rebalance.ts`, OTHER_NETWORK), as bridges that convert on their way. Swaps inside one wallet and
 * network come first, and all of them: a bridge is offered only for what is left above one target and below another.
 *
 *   consent     moving money between networks is the owner's to allow. Each crossing is a button of its own, and nothing is prepared before it is pressed
 *   the way     the button is an ordinary bridge of the chat's exact grammar, "via best": the router, its costs, the fee checks, the Review and the signature are the ones every bridge has
 *   the amount  what the surplus asset is above its target, of what is free in that balance (`least`), never the coin kept for fees and never a deposit, a debt, a pool or collateral
 *   the names   only when a symbol means exactly that contract on its network, on both sides. The wallets are the two that sign on this page
 *
 * One press is one bridge. What it leaves is worked out again from what is there. Pure: no quote, no read, no route is promised.
 */
import { UNIVERSAL_NETWORKS, type UniversalNetworkKey } from '@defi-workflow-engine/workflow-contracts';
import { formsOf, type AssetForm } from '../automations/allocation.ts';
import { compareDecimals, formatScaled, percentOf, subtractDecimals } from '../automations/decimal.ts';
import { decimalOf } from '../engine/workflow-bindings';
import type { Signers } from './financial-intent';
import { nativeReserveOf } from './native-reserve.ts';
import { networkIdentity } from './network-registry.ts';
import { centsText, valueCents } from './portfolio-intelligence.ts';
import { targetCents, type AllocationHolding, type MeasuredAllocation } from './portfolio-allocation.ts';
import { REBALANCE_DUST_CENTS, type RebalancePlan } from './portfolio-rebalance.ts';
import type { PortfolioSnapshot } from './portfolio-snapshot.ts';
import { DEFAULT_SLIPPAGE } from './slippage-policy';
import { balanceSources } from './spendable-balance';
import { resolveUniversalAsset } from './universal-bridge-authoring';

export type RebalanceCrossing = { readonly from: AssetForm; readonly to: AssetForm; /** Base units of `from`, and the same as a person reads it. */ readonly units: bigint; readonly amount: string; readonly cents: bigint };
export type RebalanceCrossings = { readonly crossings: readonly RebalanceCrossing[]; /** What stays below target after the swaps and these bridges, in cents. */ readonly unresolvedCents: bigint; /** The farthest any asset stays from its target, in percentage points. */ readonly driftAfter: string };
/** Buttons under one answer. The largest first. */
const CROSSINGS_MAX = 3;
const least = (a: bigint, b: bigint) => a < b ? a : b;
const universal = (network: string): network is UniversalNetworkKey => Object.hasOwn(UNIVERSAL_NETWORKS, network) && UNIVERSAL_NETWORKS[network as UniversalNetworkKey].ecosystem !== 'BITCOIN';
/** Whether the bridge written with this symbol moves exactly this asset. */
function named({ network, address, symbol, decimals }: Pick<AssetForm, 'network' | 'address' | 'symbol' | 'decimals'>): boolean {
  if (!universal(network)) return false;
  try { const { asset } = resolveUniversalAsset(network, symbol); return asset.decimals === decimals && (asset.kind === 'TOKEN' ? asset.address : null) === (address?.startsWith('0x') ? address.toLowerCase() : address); } catch { return false; }
}
/** An amount a person can read, never more than there is: cents of a dollar and six decimals of anything else. */
const readable = (units: bigint, decimals: number, cents: bigint): bigint => { const whole = 10n ** BigInt(decimals), kept = cents * whole / 100n === units ? 2 : 6, step = 10n ** BigInt(Math.max(0, decimals - kept)); return units - units % step; };

/** The bridges for what the swaps of this plan leave. Null: there is nothing one could do, or nothing of it may be planned (part of the portfolio was not read). */
export function planCrossings(measured: MeasuredAllocation, plan: RebalancePlan, snapshot: PortfolioSnapshot, signers: Signers): RebalanceCrossings | null {
  if (measured.gaps.length || measured.mocked || plan.unresolvedCents < REBALANCE_DUST_CENTS) return null;
  const wanted = targetCents(measured), after = plan.lines.map(line => line.afterCents), free = new Map(balanceSources(snapshot).map(source => [`${snapshot.wallets[source.wallet]!.address}|${source.asset.key}`, source.gap === null || source.most === source.least ? source.least : 0n]));
  const signs = ({ namespace, address }: AllocationHolding['wallet']) => namespace === 'solana' ? address === signers.solana : namespace === 'eip155' && signers.evm !== null && address.toLowerCase() === signers.evm.toLowerCase();
  const hasWallet = (network: string) => networkIdentity(network)!.chain.startsWith('solana:') ? signers.solana !== null : signers.evm !== null;
  /** What of a balance is left after the swaps and may leave, with what it is worth. */
  const leftOf = (holding: AllocationHolding) => {
    const swapped = plan.places.filter(place => place.network === holding.network && place.wallet.address === holding.wallet.address).flatMap(place => place.swaps).filter(swap => swap.from.key === holding.asset.key).reduce((sum, swap) => sum + swap.units, 0n);
    const kept = holding.asset.address === null ? nativeReserveOf(holding.network) : 0n, there = least(holding.units, free.get(`${holding.wallet.address}|${holding.asset.key}`) ?? 0n);
    return kept === null || there <= swapped + kept ? 0n : there - swapped - kept;
  };
  const sources = measured.lines.flatMap((line, at) => after[at]! - wanted[at]! < REBALANCE_DUST_CENTS ? [] : line.holdings.filter(item => item.catalog && signs(item.wallet) && named({ ...item.asset, network: item.network })).map(holding => ({ at, holding, units: leftOf(holding) })).filter(item => item.units > 0n));
  const worth = (units: bigint, { asset, priceUsd }: AllocationHolding) => valueCents(units.toString(), asset.decimals, priceUsd) ?? 0n;
  const crossings: RebalanceCrossing[] = [], short = measured.lines.map((_, at) => at).filter(at => wanted[at]! - after[at]! >= REBALANCE_DUST_CENTS).toSorted((a, b) => { const [x, y] = [wanted[a]! - after[a]!, wanted[b]! - after[b]!]; return x === y ? a - b : x > y ? -1 : 1; });
  for (const to of short) {
    const { target, holdings } = measured.lines[to]!;
    if (!target) continue;
    // Where the person has most of it already, else the first network FloFi verified it on.
    const held = (network: string) => holdings.filter(item => item.network === network && signs(item.wallet)).reduce((sum, item) => sum + item.cents, 0n), forms = formsOf(target).filter(form => hasWallet(form.network) && named(form)).toSorted((a, b) => { const [x, y] = [held(a.network), held(b.network)]; return x === y ? 0 : x > y ? -1 : 1; });
    for (const source of sources.toSorted((a, b) => { const [x, y] = [worth(a.units, a.holding), worth(b.units, b.holding)]; return x === y ? a.holding.asset.key < b.holding.asset.key ? -1 : 1 : x > y ? -1 : 1; })) {
      const room = least(after[source.at]! - wanted[source.at]!, wanted[to]! - after[to]!), all = worth(source.units, source.holding), form = forms.find(item => item.network !== source.holding.network);
      if (crossings.length >= CROSSINGS_MAX || !form || room < REBALANCE_DUST_CENTS || all < REBALANCE_DUST_CENTS) continue;
      const { asset, network } = source.holding, part = all <= room ? source.units : source.units * room / all, units = readable(part, asset.decimals, worth(part, source.holding)), cents = worth(units, source.holding);
      if (units <= 0n || cents < REBALANCE_DUST_CENTS) continue;
      crossings.push({ from: { key: asset.key, network, address: asset.address, symbol: asset.symbol, decimals: asset.decimals }, to: form, units, amount: decimalOf(units, asset.decimals), cents });
      source.units -= units; after[source.at]! -= cents; after[to]! += cents;
    }
  }
  if (!crossings.length) return null;
  const share = (cents: bigint, bps: number) => subtractDecimals(percentOf(centsText(cents), centsText(measured.totalCents))!, formatScaled(BigInt(bps), 2))!.replace(/^-/, '');
  return { crossings, unresolvedCents: after.reduce((sum, cents, at) => wanted[at]! > cents ? sum + wanted[at]! - cents : sum, 0n), driftAfter: measured.lines.map((line, at) => share(after[at]!, line.targetBps)).reduce((far, drift) => compareDecimals(drift, far) === 1 ? drift : far, '0') };
}

const nameOf = (network: string) => networkIdentity(network)!.name;
/** The button that allows one crossing: what leaves, from where, and what it becomes. */
export const crossingButton = ({ amount, from, to }: Pick<RebalanceCrossing, 'amount' | 'from' | 'to'>, language: 'EN' | 'PT'): string => language === 'PT' ? `Levar ${amount.replace('.', ',')} ${from.symbol} da ${nameOf(from.network)} para ${to.symbol} na ${nameOf(to.network)}`
  : `Move ${amount} ${from.symbol} on ${nameOf(from.network)} to ${to.symbol} on ${nameOf(to.network)}`;
/** FloFi's own button, exactly as it writes it, as a sentence of the exact grammar and its amount; null for any other words. Never read from what a person types. */
export function crossingButtonRequest(text: string): { readonly sentence: string; readonly amount: string } | null {
  const match = /^(?:Move (\S+) (\S+) on (.+) to (\S+) on (.+)|Levar (\S+) (\S+) da (.+) para (\S+) na (.+))$/.exec(text), [written, spent, source, received, destination] = match ? match[1] ? match.slice(1, 6) : match.slice(6, 11) : [];
  const amount = match && !match[1] ? written!.replace(',', '.') : written, from = source === undefined ? null : networkIdentity(source), to = destination === undefined ? null : networkIdentity(destination);
  return amount && /^(?:0|[1-9][0-9]*)(?:\.[0-9]+)?$/.test(amount) && from && to && from.name === source && to.name === destination && from !== to && universal(from.key) && universal(to.key)
    ? { sentence: `bridge ${amount} ${spent} from ${from.name} to ${to.name} receive ${received} via best slippage ${DEFAULT_SLIPPAGE} bps`, amount } : null;
}
