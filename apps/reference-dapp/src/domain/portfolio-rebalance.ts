// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-STRATEGY-INTELLIGENCE-002 (P04): what would bring the wallets to a target allocation, with swaps FloFi can make. Pure and deterministic. It rebalances what a portfolio holds; the range of a pool
 * position is another thing (`liquidity-rebalance.ts`).
 *
 *   adjustments   what each asset is worth now minus what it would be worth at its target, in cents. They add up to zero
 *   swaps         an asset above its target pays for one below it only in the same wallet and on the same network. FloFi crosses no network for a rebalance and never puts another network, wallet or asset in the
 *                 place of one: what no such swap can do is `unresolved`, with why
 *   the most      which surplus pays for which shortfall is a maximum flow, so nothing is left undone that some choice of swaps would have done. Ties fall in one fixed order: the same portfolio gives the same plan
 *   named         only what a prepared workflow can name (`guardian-prepare.ts`). On Solana the tokens of FloFi's registry, and never SOL that sits wrapped in its own account; on Robinhood Chain no Stock Token is sold, because
 *                 its balance is counted in shares of its own. One token no swap can name would refuse the whole workflow
 *   spendable     never the native coin kept for network fees (`native-reserve.ts`), nor a frozen part. The server takes away what open workflows need, and reads every balance again, before it builds anything
 *   figures       at the prices of the snapshot, before fees, the network cost and the price difference. The executable price is the quote of Simulate
 *
 * One wallet on one network is one workflow (`places`): each is simulated, reviewed and signed by itself. Nothing here quotes, prepares, signs or sends.
 */
import { ROBINHOOD_BASE_ASSETS, SOLANA_MAINNET_TOKENS } from '@defi-workflow-engine/action-registry';
import { formsOf, type AssetForm } from '../automations/allocation.ts';
import { compareDecimals, percentOf, subtractDecimals, formatScaled } from '../automations/decimal.ts';
import { MARKET_NETWORKS } from '../automations/trigger.ts';
import { officialCatalogLoaded, resolveNetworkAsset } from './asset-catalogs.ts';
import { nativeReserveOf } from './native-reserve.ts';
import { networkIdentity } from './network-registry.ts';
import { peggedAsset } from './pegged-assets.ts';
import { centsText, valueCents } from './portfolio-intelligence.ts';
import { targetCents, type AllocationHolding, type AllocationLine, type AllocationWallet, type MeasuredAllocation } from './portfolio-allocation.ts';

/** Below this a swap costs more than it moves, and is left as a difference. Not a limit on what may be moved. */
export const REBALANCE_DUST_CENTS = 100n;
/** A workflow holds this many steps (`MAX_WORKFLOW_STEPS`). */
export const REBALANCE_STEPS_MAX = 8;
export type RebalanceSwap = { readonly from: AssetForm; readonly to: AssetForm; /** Base units of `from`. */ readonly units: bigint; readonly cents: bigint; /** The assets of the comparison, by their place in it. */ readonly sells: number; readonly buys: number };
export type RebalancePlace = { readonly wallet: AllocationWallet; readonly network: string; readonly swaps: readonly RebalanceSwap[]; readonly cents: bigint };
/**
 * Why part of an adjustment is left. OTHER_NETWORK: the surplus is where the asset to buy does not exist, and only a bridge would reach it. NO_SWAP: FloFi swaps nothing there, as native bitcoin, or cannot name the token.
 * KEPT_FOR_FEES: the native coin its network needs. TOO_SMALL: worth less than a swap. TOO_MANY: more swaps than one workflow holds; preparing again after it gives the rest.
 */
export const UNRESOLVED_REASONS = ['OTHER_NETWORK', 'NO_SWAP', 'KEPT_FOR_FEES', 'TOO_SMALL', 'TOO_MANY'] as const;
export type UnresolvedReason = (typeof UNRESOLVED_REASONS)[number];
export type RebalanceLine = { readonly line: AllocationLine; readonly targetCents: bigint; /** Above the target when positive. */ readonly excessCents: bigint; /** After the swaps, at the same prices. */ readonly afterCents: bigint; readonly afterShare: string };
export type RebalancePlan = { readonly lines: readonly RebalanceLine[]; readonly places: readonly RebalancePlace[]; /** What the swaps move, in cents. */ readonly movedCents: bigint; /** What stays below target after them. */ readonly unresolvedCents: bigint;
  readonly reasons: readonly UnresolvedReason[]; /** The farthest any asset stays from its target, in percentage points. */ readonly driftAfter: string | null; /** Every asset is at its target already, within the dust. */ readonly balanced: boolean };

const swapsOn: ReadonlySet<string> = new Set(MARKET_NETWORKS);
const SOLANA_NAMED: ReadonlySet<string> = new Set(Object.values(SOLANA_MAINNET_TOKENS).flatMap(({ mint }) => mint === SOLANA_MAINNET_TOKENS.SOL.mint ? [] : [mint]));
const ROBINHOOD_BASE: ReadonlySet<string> = new Set(ROBINHOOD_BASE_ASSETS.assets.flatMap(({ address }) => address ? [address.toLowerCase()] : []));
/** Whether a prepared swap can sell a balance the catalog holds. */
const sold = ({ network, asset: { address }, catalog }: AllocationHolding): boolean => swapsOn.has(network) && catalog && (address === null || network !== 'solana' && network !== 'robinhood' || (network === 'solana' ? SOLANA_NAMED : ROBINHOOD_BASE).has(address));
/** Whether one can buy an asset there. A list of tokens this process has not loaded refuses nothing: the server reads it before it builds. */
function bought({ network, address }: AssetForm): boolean {
  if (!swapsOn.has(network)) return false;
  if (address === null) return true;
  if (network === 'solana') return SOLANA_NAMED.has(address);
  const { chain } = networkIdentity(network)!;
  return peggedAsset(network, address) !== null || !officialCatalogLoaded(chain) || resolveNetworkAsset(chain, { address }) !== null;
}
const min = (a: bigint, b: bigint): bigint => a < b ? a : b;
const walletId = ({ namespace, address }: AllocationWallet): string => `${namespace}:${address}`;
type Source = { readonly holding: AllocationHolding; readonly line: number; readonly units: bigint; readonly cents: bigint; readonly blocked: UnresolvedReason | null };
/** What of a balance a swap can sell, and why none of it when none. */
function sourceOf(holding: AllocationHolding, line: number): readonly Source[] {
  const none = (reason: UnresolvedReason, cents: bigint): Source => ({ holding, line, units: 0n, cents, blocked: reason });
  if (!sold(holding)) return [none('NO_SWAP', holding.cents)];
  const reserve = holding.asset.address === null ? nativeReserveOf(holding.network) : 0n;
  if (reserve === null) return [none('KEPT_FOR_FEES', holding.cents)];
  const units = holding.units > reserve ? holding.units - reserve : 0n, cents = valueCents(units.toString(), holding.asset.decimals, holding.priceUsd) ?? 0n;
  return [...units > 0n && cents > 0n ? [{ holding, line, units, cents, blocked: null }] : [], ...holding.cents > cents ? [none('KEPT_FOR_FEES', holding.cents - cents)] : []];
}
/** What a purchase of an asset buys in one wallet on one network: the form it holds most of there already, else the first FloFi verified. Null: the asset is not on that network. */
function boughtIn({ target, holdings }: AllocationLine, wallet: AllocationWallet, network: string): AssetForm | null {
  const forms = target ? formsOf(target).filter(item => item.network === network && bought(item)) : [];
  const held = holdings.filter(item => item.network === network && walletId(item.wallet) === walletId(wallet) && item.catalog).toSorted((a, b) => a.cents === b.cents ? 0 : a.cents > b.cents ? -1 : 1);
  return forms.find(item => held[0] && item.key === held[0].asset.key) ?? forms[0] ?? null;
}
const formOfHolding = ({ network, asset }: AllocationHolding): AssetForm => ({ key: asset.key, network, address: asset.address, symbol: asset.symbol, decimals: asset.decimals });

/**
 * The most the sources can deliver to the shortfalls. `reach[s]`: the shortfalls source `s` can pay for. A surplus asset gives at most its own excess over all its sources. Augmenting paths found by breadth in the order
 * the lists have, over whole cents (Edmonds and Karp): the same input gives the same flow, and no other choice of swaps moves more.
 */
function largestFlow(sources: readonly Source[], excess: readonly bigint[], short: readonly bigint[], reach: readonly (readonly number[])[]): readonly ReadonlyMap<number, bigint>[] {
  const assets = excess.length, first = 1 + assets, buys = first + sources.length, end = buys + assets, room: Map<number, bigint>[] = Array.from({ length: end + 1 }, () => new Map());
  const join = (from: number, to: number, cents: bigint) => { room[from]!.set(to, cents); if (!room[to]!.has(from)) room[to]!.set(from, 0n); };
  excess.forEach((cents, i) => { if (cents > 0n) join(0, 1 + i, cents); });
  sources.forEach(({ line, cents }, s) => { join(1 + line, first + s, cents); for (const to of reach[s]!) join(first + s, buys + to, cents); });
  short.forEach((cents, i) => { if (cents > 0n) join(buys + i, end, cents); });
  for (;;) {
    const before = new Map<number, number>([[0, -1]]), queue = [0];
    for (let at = 0; at < queue.length && !before.has(end); at++) for (const [to, cents] of room[queue[at]!]!) if (cents > 0n && !before.has(to)) { before.set(to, queue[at]!); queue.push(to); }
    if (!before.has(end)) break;
    const path: (readonly [number, number])[] = [];
    for (let to = end; to !== 0; to = before.get(to)!) path.push([before.get(to)!, to]);
    const most = path.map(([from, to]) => room[from]!.get(to)!).reduce(min);
    for (const [from, to] of path) { room[from]!.set(to, room[from]!.get(to)! - most); room[to]!.set(from, room[to]!.get(from)! + most); }
  }
  // What was sent along an edge is what can be sent back.
  return sources.map((_, s) => new Map(reach[s]!.map(to => [to, room[buys + to]!.get(first + s)!] as const)));
}

/** The plan of a measured portfolio. Without anything to compare it moves nothing. */
export function planRebalance(measured: MeasuredAllocation): RebalancePlan {
  const { lines, totalCents } = measured, wanted = targetCents(measured), excess = lines.map(({ cents }, i) => cents - wanted[i]!), order = lines.map((_, i) => i).toSorted((a, b) => excess[a]! === excess[b]! ? a - b : excess[a]! > excess[b]! ? -1 : 1);
  const all = order.flatMap(i => excess[i]! > 0n ? lines[i]!.holdings.toSorted((a, b) => a.cents === b.cents ? a.asset.key < b.asset.key ? -1 : 1 : a.cents > b.cents ? -1 : 1).flatMap(item => sourceOf(item, i)) : []);
  const sources = all.filter(source => source.blocked === null), over = excess.map(cents => cents > 0n ? cents : 0n), short = excess.map(cents => cents < 0n ? -cents : 0n), reasons = new Set<UnresolvedReason>();
  const reach = sources.map(({ holding }) => order.toReversed().filter(i => short[i]! > 0n && boughtIn(lines[i]!, holding.wallet, holding.network) !== null)), flow = largestFlow(sources, over, short, reach);
  const places = new Map<string, { readonly wallet: AllocationWallet; readonly network: string; swaps: RebalanceSwap[] }>();
  sources.forEach((source, s) => {
    const { holding, line } = source, paid = [...flow[s]!].filter(([, cents]) => cents > 0n), total = paid.reduce((sum, [, cents]) => sum + cents, 0n);
    let left = source.units, due = total;
    for (const [to, cents] of paid) {
      // The whole of a source is spent to its last unit; a part of it is cut to a whole one.
      const units = total === source.cents ? cents === due ? left : source.units * cents / total : source.units * cents / source.cents;
      left -= units; due -= cents;
      if (cents < REBALANCE_DUST_CENTS || units <= 0n) { reasons.add('TOO_SMALL'); continue; }
      const id = `${walletId(holding.wallet)}|${holding.network}`, place = places.get(id) ?? { wallet: holding.wallet, network: holding.network, swaps: [] };
      place.swaps.push({ from: formOfHolding(holding), to: boughtIn(lines[to]!, holding.wallet, holding.network)!, units, cents, sells: line, buys: to });
      places.set(id, place);
    }
  });
  const dropped = lines.map(() => 0n), made = [...places.values()].map(({ wallet, network, swaps }): RebalancePlace => {
    const kept = swaps.toSorted((a, b) => a.cents === b.cents ? 0 : a.cents > b.cents ? -1 : 1).slice(0, REBALANCE_STEPS_MAX);
    for (const swap of swaps) if (!kept.includes(swap)) { reasons.add('TOO_MANY'); dropped[swap.sells]! += swap.cents; }
    return { wallet, network, swaps: kept, cents: kept.reduce((sum, swap) => sum + swap.cents, 0n) };
  }).toSorted((a, b) => a.cents === b.cents ? a.network < b.network ? -1 : 1 : a.cents > b.cents ? -1 : 1);
  const after = lines.map(({ cents }) => cents);
  for (const { swaps } of made) for (const swap of swaps) { after[swap.sells]! -= swap.cents; after[swap.buys]! += swap.cents; }
  const unresolved = lines.reduce((sum, _, i) => { const missing = wanted[i]! - after[i]!; return missing > 0n ? sum + missing : sum; }, 0n);
  if (unresolved >= REBALANCE_DUST_CENTS) {
    // What stays below its target and no swap can name anywhere is not "on another network".
    const below = lines.filter((_, i) => wanted[i]! > after[i]!), nameless = below.filter(({ target }) => target?.token && !formsOf(target).some(bought));
    if (nameless.length) reasons.add('NO_SWAP');
    // Of each asset that stays above its target: what of it no swap could take, and why.
    lines.forEach((_, i) => {
      const stays = after[i]! - wanted[i]!;
      if (stays < REBALANCE_DUST_CENTS || !(over[i]! > 0n)) return;
      const own = all.filter(source => source.line === i), free = own.filter(source => source.blocked === null).reduce((sum, source) => sum + source.cents, 0n), gone = lines[i]!.cents - after[i]!;
      if (free - gone - dropped[i]! >= REBALANCE_DUST_CENTS && nameless.length < below.length) reasons.add('OTHER_NETWORK');
      for (const { blocked, cents } of own) if (blocked && cents >= REBALANCE_DUST_CENTS && free - gone < stays) reasons.add(blocked);
    });
    // Several assets, each a little above its target.
    if (!reasons.size) reasons.add('TOO_SMALL');
  }
  const shares = after.map(cents => totalCents > 0n ? percentOf(centsText(cents), centsText(totalCents))! : '0'), drifts = lines.map(({ targetBps }, i) => subtractDecimals(shares[i]!, formatScaled(BigInt(targetBps), 2))!.replace(/^-/, ''));
  return { lines: lines.map((line, i) => ({ line, targetCents: wanted[i]!, excessCents: excess[i]!, afterCents: after[i]!, afterShare: shares[i]! })), places: made, movedCents: made.reduce((sum, place) => sum + place.cents, 0n), unresolvedCents: unresolved,
    reasons: UNRESOLVED_REASONS.filter(reason => reasons.has(reason)), driftAfter: totalCents > 0n ? drifts.reduce((far, drift) => compareDecimals(drift, far) === 1 ? drift : far, '0') : null, balanced: excess.every(cents => (cents < 0n ? -cents : cents) < REBALANCE_DUST_CENTS) };
}
