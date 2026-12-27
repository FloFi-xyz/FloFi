// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-UFA-002: how much of what a person has can be used, wallet by wallet, network by network and asset by asset, worked out from the one portfolio snapshot every surface already reads. Pure: it
 * reads nothing, reserves nothing and decides nothing. What an operation really takes, its network fee included, is still checked by Simulate, Review and the wallet, each time.
 *
 * A SOURCE is one asset in one wallet on one network, because that is the most a single operation can take from. Its confirmed balance is split into parts that add up to it exactly:
 *
 *   units = free + reserved + networkFees + frozen + protected + unusable + unknown
 *
 *   reserved      what open work of FloFi still needs (`automations/commitments.ts`) and what was sent and is not settled
 *   networkFees   the native coin FloFi leaves for fees (`native-reserve.ts`), the same amount a Max leaves
 *   frozen        in accounts the token's issuer froze
 *   protected     bitcoin that carries another asset, is being spent, or that FloFi could not tell is plain
 *   unusable      a token outside FloFi's list, or a wallet that only receives: the person's, and no operation of FloFi can take it
 *   unknown       nobody could say how much of it is free
 *
 * What cannot be proved is never rounded into an answer. `least` and `most` are the bounds of what is free: equal when everything about it was read. When an operation was sent and nobody knows yet whether its
 * money left, or when FloFi's records could not be read, they are apart, and a question between them is answered "not known" (`spendCheck`). A balance that was not read has no `most`: it is never zero.
 *
 * Deposits, pools, fees and rewards to collect and money on its way are not sources. They are classes of their own, each amount in one class only.
 * The same asset on several networks is one line only where its issuer is proven to be the same (`issuerAsset`), never by its symbol, and each network stays its own source: nothing here assumes a bridge or a swap.
 */
import type { BitcoinHoldings } from './bitcoin-holdings.ts';
import { nativeReserveOf } from './native-reserve.ts';
import { centsText, signedCents, valueCents } from './portfolio-intelligence.ts';
import { countedAs, markedRow, type PortfolioSnapshot, type SnapshotAsset, type SnapshotHolds, type SnapshotRow, type SnapshotTransit } from './portfolio-snapshot.ts';
import { issuerAsset } from './price-assets.ts';

export const HELD_PARTS = ['reserved', 'networkFees', 'frozen', 'protected', 'unusable', 'unknown'] as const;
export type HeldPart = (typeof HELD_PARTS)[number];
export type SpendGap =
  /** The balance itself was not read, or is not one that moves as it is shown. */ 'BALANCE_NOT_READ' | 'OWN_RULES'
  /** FloFi's records of open work were not read for this wallet, or the wallet is not proven to be the caller's. */ | 'HOLDS_NOT_READ' | 'WALLET_NOT_PROVEN'
  /** Something was sent and is not settled. */ | 'OPERATION_UNSETTLED'
  /** Bitcoin: which outputs are plain and free was not read here. */ | 'BITCOIN_NOT_READ';
export type BalanceSource = { /** Index into the snapshot's `wallets`. */ readonly wallet: number; readonly network: string; readonly asset: SnapshotAsset;
  /** Confirmed on chain, in base units. Null: not read. */ readonly units: bigint | null;
  /** What nothing known holds back. Null with `units`. */ readonly free: bigint | null;
  readonly held: Readonly<Record<HeldPart, bigint>>;
  readonly least: bigint; readonly most: bigint | null; /** Why `least` and `most` are not the same. */ readonly gap: SpendGap | null;
  /** Pieces of open work that need part of it. */ readonly operations: number;
  /** In cents, at the snapshot's own price: the parts add up to the row's value. Null: no price. */ readonly valueCents: bigint | null; readonly freeCents: bigint | null; readonly heldCents: Readonly<Record<HeldPart, bigint>> | null;
  /** A token that shows another amount than the one that moves: that amount, or null when FloFi can state none. Absent: they are the same. */ readonly shown?: string | null;
  /** Where the balance and its time come from. */ readonly discovery: SnapshotRow['discovery']; readonly observedAt: string | null };

const UNITS = /^[0-9]{1,78}$/, WRAPPED_SOL = 'solana:So11111111111111111111111111111111111111112';
const none = (): Record<HeldPart, bigint> => ({ reserved: 0n, networkFees: 0n, frozen: 0n, protected: 0n, unusable: 0n, unknown: 0n });
const least = (a: bigint, b: bigint) => a < b ? a : b;
/** Takes the parts out of a balance in this order, each no more than what is left. The one subtraction every surface uses, the idle balance Guardian included (`automations/guardian-assets.ts`). */
export function freeOf(units: bigint, taken: { readonly frozen: bigint; readonly reserved: bigint; readonly networkFees: bigint }): { readonly free: bigint; readonly frozen: bigint; readonly reserved: bigint; readonly networkFees: bigint } {
  const frozen = least(units, taken.frozen), reserved = least(units - frozen, taken.reserved), networkFees = least(units - frozen - reserved, taken.networkFees);
  return { free: units - frozen - reserved - networkFees, frozen, reserved, networkFees };
}

type Parts = Pick<BalanceSource, 'free' | 'held' | 'least' | 'most' | 'gap' | 'operations'>;
const all = (units: bigint, part: HeldPart, most: bigint, gap: SpendGap | null): Parts => ({ free: 0n, held: { ...none(), [part]: units }, least: 0n, most, gap, operations: 0 });
function bitcoinParts(units: bigint, holdings: BitcoinHoldings | undefined): Parts {
  if (holdings?.code === 'BITCOIN_WALLET_SIGNING_UNAVAILABLE') return all(units, 'unusable', 0n, null);
  const [free, reserved, kept] = [holdings?.spendableSats, holdings?.reservedSats, holdings?.protectedSats].map(sats => sats != null && UNITS.test(sats) ? BigInt(sats) : null);
  // The three are read together, of one balance. Any other sum is of another moment, and says nothing of this one.
  if (free == null || reserved == null || kept == null || free + reserved + kept !== units) return all(units, 'unknown', units, 'BITCOIN_NOT_READ');
  return { free, held: { ...none(), reserved, protected: kept }, least: free, most: free, gap: null, operations: 0 };
}
/** Every balance a person could use a part of, one source each. Rows marked as spam or as too thin a market are none, and neither is a token that stands for a position. */
export function balanceSources(snapshot: PortfolioSnapshot): readonly BalanceSource[] {
  const holds = new Map((snapshot.holds ?? []).map(item => [item.wallet, item])), groups = new Map<string, SnapshotRow[]>();
  for (const row of snapshot.rows) if (countedAs(row) === 'WALLET') { const key = `${row.wallet}|${row.asset.key}`; groups.set(key, [...groups.get(key) ?? [], row]); }
  const rows = [...groups.values()], unitsOf = (list: readonly SnapshotRow[]) => list.every(row => row.units !== null && UNITS.test(row.units)) ? list.reduce((sum, row) => sum + BigInt(row.units!), 0n) : null;
  // SOL and its wrapped token are spent under one identity, so what is needed comes out of the coin first and only the rest out of the token: never out of both.
  const needOf = (wallet: number, key: string) => { const own = holds.get(wallet)?.held.find(item => item.asset === key); return own ? { units: BigInt(own.units), sent: BigInt(own.sent), operations: own.operations } : { units: 0n, sent: 0n, operations: 0 }; };
  const needed = (wallet: number, key: string) => {
    if (key !== WRAPPED_SOL) return needOf(wallet, key);
    const coin = groups.get(`${wallet}|solana:native`), { units, sent, operations } = needOf(wallet, 'solana:native'), covered = least(units, coin ? unitsOf(coin) ?? 0n : 0n), rest = units - covered;
    return { units: rest, sent: least(sent, rest), operations: rest > 0n ? operations : 0 };
  };
  return rows.map(list => {
    const [row] = list as [SnapshotRow], { wallet, network, asset } = row, units = unitsOf(list), owner = snapshot.wallets[wallet]!, read = holds.get(wallet);
    const parts = ((): Parts => {
      if (units === null) return { free: null, held: none(), least: 0n, most: null, gap: 'BALANCE_NOT_READ', operations: 0 };
      if (network === 'bitcoin') return bitcoinParts(units, snapshot.bitcoin?.find(item => item.wallet === wallet));
      if (!row.catalog) return all(units, 'unusable', 0n, null);
      // A share or a scaled amount: what is shown is not what moves, so FloFi states no free part of it.
      if (list.some(item => item.displayUnits !== undefined)) return all(units, 'unknown', units, 'OWN_RULES');
      const reserve = asset.address === null ? nativeReserveOf(network) : 0n;
      if (reserve === null) return all(units, 'unknown', units, 'OWN_RULES');
      const need = needed(wallet, asset.key), { free, ...taken } = freeOf(units, { frozen: list.reduce((sum, item) => sum + BigInt(item.frozenUnits ?? '0'), 0n), reserved: need.units, networkFees: reserve }), held = { ...none(), ...taken };
      if (read?.code !== null) return { free, held, least: 0n, most: free, gap: owner.verified ? 'HOLDS_NOT_READ' : 'WALLET_NOT_PROVEN', operations: 0 };
      const unsettled = least(need.sent, taken.reserved);
      return { free, held, least: free, most: free + unsettled, gap: unsettled > 0n ? 'OPERATION_UNSETTLED' : null, operations: need.operations };
    })();
    return { wallet, network, asset, units, ...parts, ...valued(list, units, parts), ...list.some(item => item.displayUnits !== undefined) ? { shown: list.length === 1 ? row.displayUnits ?? null : null } : {}, discovery: row.discovery,
      observedAt: snapshot.coverage.networks.find(item => item.wallet === wallet && item.network === network)?.observedAt ?? null };
  });
}
/** The row's own value, split by the parts in one fixed order, so that they add up to it to the cent. */
function valued(list: readonly SnapshotRow[], units: bigint | null, { free, held }: Pick<Parts, 'free' | 'held'>): Pick<BalanceSource, 'valueCents' | 'freeCents' | 'heldCents'> {
  const total = list.every(row => row.valueUsd !== null) ? list.reduce((sum, row) => sum + signedCents(row.valueUsd)!, 0n) : null, price = list.find(row => row.price !== null)?.price?.usd;
  if (total === null || units === null || free === null || units > 0n && price === undefined) return { valueCents: null, freeCents: null, heldCents: null };
  const cents = none(); let upTo = free, before = units === 0n ? 0n : least(total, valueCents(free.toString(), list[0]!.asset.decimals, price!) ?? 0n);
  const freeCents = free === units ? total : before;
  before = freeCents;
  for (const part of HELD_PARTS) {
    if (held[part] === 0n) continue;
    upTo += held[part];
    const next = upTo === units ? total : least(total, valueCents(upTo.toString(), list[0]!.asset.decimals, price!) ?? before);
    cents[part] = next - before; before = next;
  }
  return { valueCents: total, freeCents, heldCents: cents };
}

// ── All of it, by class ────────────────────────────────────────────────────────────────────────────────────────────────────────────────
export type BalanceOverview = { /** What can be used, over every source. Null: nothing about it is known. */ readonly availableUsd: string | null;
  /** Everything it covers was read, priced and settled. */ readonly complete: boolean; /** What makes it incomplete, each once. `NETWORK_NOT_READ` and `NO_PRICE` can only hide more; the others can only hide less. */ readonly gaps: readonly (SpendGap | 'NETWORK_NOT_READ' | 'NO_PRICE')[];
  /** The rest of `totals.walletUsd`, by why it is not free. With `availableUsd` it adds up to it. */ readonly heldUsd: Readonly<Record<HeldPart, string>>;
  /** In DeFi, apart from what is in the wallets. */ readonly deployedUsd: string | null; /** Liquidity locked for good: in no total. */ readonly lockedUsd: string | null;
  readonly inTransit: readonly (SnapshotTransit & { readonly wallet: number })[]; readonly sources: readonly BalanceSource[] };
/** `sources`: a part of them, for a question about one asset, network or wallet. `covers`: the networks that question is about. */
export function balanceOverview(snapshot: PortfolioSnapshot, sources: readonly BalanceSource[] = balanceSources(snapshot), covers: (item: { readonly wallet: number; readonly network: string }) => boolean = () => true): BalanceOverview {
  const networks = snapshot.coverage.networks.filter(item => item.status !== 'NOT_ENABLED' && covers(item)), usable = sources.filter(source => source.units === null || source.units > 0n && source.held.unusable < source.units);
  const gaps = [...new Set([...networks.some(item => item.status !== 'COMPLETE') ? ['NETWORK_NOT_READ' as const] : [], ...usable.flatMap(source => source.gap ?? []), ...usable.some(source => source.free !== null && source.free > 0n && source.freeCents === null) ? ['NO_PRICE' as const] : []])];
  const held = none(); let free = 0n;
  for (const source of sources) { free += source.freeCents ?? 0n; if (source.heldCents) for (const part of HELD_PARTS) held[part] += source.heldCents[part]; }
  const locked = snapshot.rows.filter(row => row.locked && !markedRow(row) && covers(row)), sum = (rows: readonly SnapshotRow[]) => rows.reduce((total, row) => total + (signedCents(row.valueUsd) ?? 0n), 0n);
  // Nothing free is zero only when all of it was looked at.
  return { availableUsd: free > 0n || !gaps.length && networks.length > 0 ? centsText(free) : null, complete: !gaps.length && networks.length > 0, gaps,
    heldUsd: Object.fromEntries(HELD_PARTS.map(part => [part, centsText(held[part])])) as Record<HeldPart, string>, deployedUsd: snapshot.totals.defiUsd, lockedUsd: locked.length ? centsText(sum(locked)) : null,
    inTransit: (snapshot.holds ?? []).flatMap(item => item.inTransit.filter(transit => covers({ wallet: item.wallet, network: transit.from }) || transit.to !== null && covers({ wallet: item.wallet, network: transit.to })).map(transit => ({ ...transit, wallet: item.wallet }))), sources };
}

// ── One asset over several networks ──────────────────────────────────────────────────────────────────────────────────────────────────────
/** What makes two balances the same asset: the issuer FloFi's registry proves, or the exact contract or mint on its one network. */
export const assetIdentity = (source: { readonly network: string; readonly asset: Pick<SnapshotAsset, 'key' | 'address'> }): string => issuerAsset(source.network, source.asset.address) ?? source.asset.key;
export type AssetBalance = { readonly identity: string; readonly symbol: string; readonly decimals: number;
  /** Over every source. Null: one of them was not read. */ readonly units: bigint | null; readonly free: bigint | null; readonly least: bigint; readonly most: bigint | null;
  /** Each keeps its own contract, network and wallet: an operation uses one of them. */ readonly sources: readonly BalanceSource[] };
/** The sources by asset, largest value first. Amounts of two contracts are only added when they count in the same unit. */
export function assetBalances(sources: readonly BalanceSource[]): readonly AssetBalance[] {
  const groups = new Map<string, BalanceSource[]>();
  for (const source of sources) { const id = `${assetIdentity(source)}|${source.asset.decimals}`; groups.set(id, [...groups.get(id) ?? [], source]); }
  const sum = (list: readonly BalanceSource[], of: (source: BalanceSource) => bigint | null) => list.reduce<bigint | null>((total, source) => { const value = of(source); return total === null || value === null ? null : total + value; }, 0n);
  const worth = (list: readonly BalanceSource[]) => list.reduce((total, source) => total + (source.valueCents ?? 0n), 0n);
  return [...groups.values()].toSorted((a, b) => { const difference = worth(b) - worth(a); return difference > 0n ? 1 : difference < 0n ? -1 : 0; }).map(list => ({ identity: assetIdentity(list[0]!), symbol: list[0]!.asset.symbol, decimals: list[0]!.asset.decimals,
    units: sum(list, source => source.units), free: sum(list, source => source.free), least: sum(list, source => source.least)!, most: sum(list, source => source.most), sources: list }));
}

// ── Whether an amount can be used ────────────────────────────────────────────────────────────────────────────────────────────────────────
export type SpendCheck = { /** ENOUGH: one source surely has it. SPLIT: only several together do, and one operation takes from one. NOT_ENOUGH: nothing that was read could hide it. UNKNOWN: something was not read, or is not settled. */
  readonly verdict: 'ENOUGH' | 'SPLIT' | 'NOT_ENOUGH' | 'UNKNOWN';
  /** ENOUGH and UNKNOWN: the sources that have it, or may. SPLIT and NOT_ENOUGH: every source of the asset, the one with the most first. */ readonly sources: readonly BalanceSource[] };
/** An amount in the asset's own units ("12.5") as base units, or null when it is none, or finer than the asset counts. */
export function amountUnits(amount: string, decimals: number): bigint | null {
  const match = /^(\d{1,40})(?:\.(\d{1,40}))?$/.exec(amount), fraction = (match?.[2] ?? '').replace(/0+$/, '');
  return !match || fraction.length > decimals ? null : BigInt(match[1]! + fraction.padEnd(decimals, '0'));
}
/** `whole`: every network the asset could be on was read, so a source that is not here is not there. The network fee is never part of the answer: it depends on the operation. */
export function spendCheck(sources: readonly BalanceSource[], amount: string, whole: boolean): SpendCheck | null {
  const asked = sources.flatMap(source => { const units = amountUnits(amount, source.asset.decimals); return units === null || units === 0n ? [] : [{ source, units }]; });
  if (asked.length !== sources.length) return null;
  const order = (list: typeof asked) => list.toSorted((a, b) => { const [x, y] = [a.source.free ?? -1n, b.source.free ?? -1n]; return x === y ? 0 : x > y ? -1 : 1; }).map(item => item.source);
  const enough = asked.filter(({ source, units }) => source.least >= units);
  if (enough.length) return { verdict: 'ENOUGH', sources: order(enough) };
  const maybe = asked.filter(({ source, units }) => source.most === null || source.most >= units);
  if (maybe.length || !whole) return { verdict: 'UNKNOWN', sources: order(maybe) };
  const split = assetBalances(sources).some(group => { const units = amountUnits(amount, group.decimals)!; return group.sources.length > 1 && group.least >= units; });
  return { verdict: split ? 'SPLIT' : 'NOT_ENOUGH', sources: order(asked) };
}
export type { SnapshotHolds };
