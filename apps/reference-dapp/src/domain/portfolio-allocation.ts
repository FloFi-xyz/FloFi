// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-STRATEGY-INTELLIGENCE-002 (P02): what the wallets hold against a target allocation. Pure and deterministic, from the one portfolio snapshot every surface reads (`portfolio-snapshot.ts`).
 *
 *   counted     liquid balances alone, at the snapshot's own prices. A deposit, collateral, a debt, a pool position and a part an issuer froze are said apart: none of them can be moved by a swap
 *   the whole   every liquid balance with a price, so an asset the target does not name has a target of zero. With `only`, just the assets the target names
 *   a share     the value over the whole, exact (`percentOf`). A drift is that share minus the target, in percentage points
 *   missing     a balance whose price could not be asked for, or a network that did not answer, is in no share and is named in `gaps`. Every share is another number then: no Guardian alerts and no swap is planned
 *   unpriced    a token outside the catalog that nobody prices is counted apart (`valueGap`): anyone can send one, and it stops nothing. One the target names is missing
 *
 * Every sum is of integers: cents for values and hundredths of a percent for targets. The figures are the person's own: never for a model, a log or a chat without consent.
 */
import { isOfTarget, targetAssetKey, WHOLE_BPS, type TargetAllocation, type TargetAsset } from '../automations/allocation.ts';
import { compareDecimals, formatScaled, percentOf, subtractDecimals } from '../automations/decimal.ts';
import { peggedAsset } from './pegged-assets.ts';
import { centsText, signedCents, valueCents } from './portfolio-intelligence.ts';
import { countedAs, markedRow, valueGap, type PortfolioSnapshot, type SnapshotAsset, type SnapshotRow } from './portfolio-snapshot.ts';

export type AllocationWallet = { readonly namespace: PortfolioSnapshot['wallets'][number]['namespace']; readonly address: string };
/** One liquid balance that counts. `units`: what its owner can move, a frozen part left out. */
export type AllocationHolding = { readonly wallet: AllocationWallet; readonly network: string; readonly asset: SnapshotAsset; readonly units: bigint; readonly priceUsd: string; readonly cents: bigint; /** FloFi's swap catalog holds this exact asset. */ readonly catalog: boolean };
/** One asset of the comparison. `target` null: the target does not name it. */
export type AllocationLine = { readonly key: string; readonly target: TargetAsset | null; readonly symbol: string; readonly targetBps: number; readonly cents: bigint; /** Percent of the whole, exact. */ readonly share: string;
  /** Percentage points away from the target: above it when positive. */ readonly drift: string; readonly holdings: readonly AllocationHolding[] };
/** Why the shares are not of everything the wallets hold. */
export type AllocationGap = 'BALANCE_WITHOUT_PRICE' | 'NETWORK_NOT_READ' | 'TOKENS_NOT_READ';
/** What the wallets have that is no liquid balance, in cents. Null: it could not be stated. */
export type AllocationApart = { readonly inProtocols: bigint | null; readonly debt: bigint | null; readonly frozen: bigint; /** Tokens nobody prices, which count for nothing. */ readonly unpriced: number };
/** What could not be read: registry keys of networks, and symbols of balances. */
export type AllocationUnread = { readonly networks: readonly string[]; readonly symbols: readonly string[] };
export type MeasuredAllocation = { readonly lines: readonly AllocationLine[]; readonly totalCents: bigint; /** The farthest any asset is from its target, in percentage points; null when there is nothing to compare. */ readonly drift: string | null;
  /** The asset that is. */ readonly farthest: string | null; readonly byNetwork: readonly { readonly network: string; readonly cents: bigint; readonly share: string }[]; /** Coins pegged to a dollar, by verified address. */ readonly stablecoinShare: string;
  readonly apart: AllocationApart; readonly gaps: readonly AllocationGap[]; readonly unread: AllocationUnread; /** The oldest observation any figure rests on. A price feed can be hours old and current. */ readonly observedAt: string;
  /** When the balances were read: how old a plan made of them is. */ readonly readAt: string; readonly only: boolean; readonly mocked: boolean };

const ZERO = '0', NEVER = new Date(0).toISOString();
const shareOf = (part: bigint, whole: bigint): string => whole > 0n ? percentOf(centsText(part), centsText(whole))! : ZERO;
const targetPercent = (bps: number): string => formatScaled(BigInt(bps), 2);
const away = (drift: string): string => drift.replace(/^-/, '');
/** The wallet's own balance rows: a receipt stands for a position, and a row nobody vouches for counts nowhere. */
const liquid = (row: SnapshotRow): boolean => countedAs(row) === 'WALLET';
const some = (units: string | null): boolean => units === null || !/^0+$/.test(units);
const byKey = (a: { readonly key: string }, b: { readonly key: string }): number => a.key < b.key ? -1 : a.key > b.key ? 1 : 0;
const larger = (a: { readonly cents: bigint; readonly key: string }, b: { readonly cents: bigint; readonly key: string }): number => a.cents === b.cents ? byKey(a, b) : a.cents > b.cents ? -1 : 1;

/**
 * The wallets of these snapshots against a target. Several snapshots are several wallets of one person, read apart (`condition-observer.ts` reads one wallet at a time); a row counts once in each.
 */
export function measureAllocation(snapshots: readonly PortfolioSnapshot[], target: TargetAllocation, { only = false }: { readonly only?: boolean } = {}): MeasuredAllocation {
  const gaps = new Set<AllocationGap>(), networksUnread = new Set<string>(), symbolsUnread = new Set<string>(), holdings: AllocationHolding[] = [];
  // Tokens outside the catalog are of no matter to a comparison of nothing but coins FloFi knows by address.
  const coins = only && target.every(item => item.coin);
  let unpriced = 0, frozen = 0n, inProtocols: bigint | null = 0n, debt: bigint | null = 0n;
  const add = (sum: bigint | null, value: string | null): bigint | null => { const cents = signedCents(value); return sum === null || cents === null ? null : sum + cents; };
  for (const snapshot of snapshots) {
    inProtocols = add(inProtocols, snapshot.totals.defiUsd); debt = add(debt, snapshot.totals.debtUsd);
    for (const { network, status, discovery } of snapshot.coverage.networks) {
      const gap = status === 'NOT_ENABLED' ? null : status !== 'COMPLETE' ? 'NETWORK_NOT_READ' : !coins && (discovery === 'PARTIAL' || discovery === 'UNAVAILABLE') ? 'TOKENS_NOT_READ' : null;
      if (gap) { gaps.add(gap); networksUnread.add(network); }
    }
    for (const row of snapshot.rows) {
      const wanted = target.some(item => isOfTarget(row.asset, item));
      if (row.kind !== 'LIQUID' || markedRow(row) || only && !wanted || !some(row.units)) continue;
      if (!liquid(row) || row.units === null || row.price === null || row.valueUsd === null) {
        if (wanted || row.valueUsd !== null || valueGap(row)) { gaps.add('BALANCE_WITHOUT_PRICE'); symbolsUnread.add(row.asset.symbol); } else unpriced++;
        continue;
      }
      const all = BigInt(row.units), held = BigInt(row.frozenUnits ?? '0'), units = all > held ? all - held : 0n, cents = valueCents(units.toString(), row.asset.decimals, row.price.usd) ?? 0n;
      frozen += (signedCents(row.valueUsd) ?? 0n) - cents;
      const { namespace, address } = snapshot.wallets[row.wallet]!;
      if (units > 0n) holdings.push({ wallet: { namespace, address }, network: row.network, asset: row.asset, units, priceUsd: row.price.usd, cents, catalog: row.catalog });
    }
  }
  const totalCents = holdings.reduce((sum, item) => sum + item.cents, 0n), left = new Set(holdings);
  const line = (key: string, asset: TargetAsset | null, symbol: string, targetBps: number, own: readonly AllocationHolding[]): AllocationLine => {
    const cents = own.reduce((sum, item) => sum + item.cents, 0n), share = shareOf(cents, totalCents);
    return { key, target: asset, symbol, targetBps, cents, share, drift: totalCents > 0n ? subtractDecimals(share, targetPercent(targetBps))! : ZERO, holdings: own };
  };
  const named = target.map(({ bps, ...asset }) => {
    const own = holdings.filter(item => left.has(item) && isOfTarget(item.asset, asset as TargetAsset));
    for (const item of own) left.delete(item);
    return line(targetAssetKey(asset as TargetAsset), asset as TargetAsset, asset.coin ?? asset.token!.symbol ?? asset.token!.mint, bps, own);
  });
  const groups = new Map<string, AllocationHolding[]>();
  for (const item of left) groups.set(item.asset.group, [...groups.get(item.asset.group) ?? [], item]);
  const others = [...groups].map(([group, own]) => line(group, null, group === own[0]!.asset.key ? own[0]!.asset.symbol : group, 0, own)).sort(larger);
  const lines = [...named, ...others], worst = totalCents > 0n ? lines.reduce<AllocationLine | null>((far, item) => !far || compareDecimals(away(item.drift), away(far.drift)) === 1 ? item : far, null) : null;
  const networks = new Map<string, bigint>();
  for (const { network, cents } of holdings) networks.set(network, (networks.get(network) ?? 0n) + cents);
  const pegged = holdings.reduce((sum, { network, asset, cents }) => peggedAsset(network, asset.address) ? sum + cents : sum, 0n);
  const observed = snapshots.map(({ oldestObservedAt, observedAt }) => oldestObservedAt ?? observedAt).toSorted();
  return { lines, totalCents, drift: worst && away(worst.drift), farthest: worst?.symbol ?? null, byNetwork: [...networks].map(([network, cents]) => ({ network, key: network, cents, share: shareOf(cents, totalCents) })).sort(larger).map(({ network, cents, share }) => ({ network, cents, share })),
    stablecoinShare: shareOf(pegged, totalCents), apart: { inProtocols, debt, frozen, unpriced }, gaps: [...gaps].sort(), unread: { networks: [...networksUnread].sort(), symbols: [...symbolsUnread].sort() }, observedAt: observed[0] ?? NEVER, readAt: snapshots.map(({ observedAt }) => observedAt).toSorted()[0] ?? NEVER, only, mocked: snapshots.some(({ mocked }) => mocked) };
}
/** What each asset of the comparison would be worth at its target: whole cents that add up to the total. The cents a division leaves go to the largest remainders, the first of two equal ones first. */
export function targetCents({ lines, totalCents }: Pick<MeasuredAllocation, 'lines' | 'totalCents'>): readonly bigint[] {
  const whole = BigInt(WHOLE_BPS), cut = lines.map(({ targetBps }) => totalCents * BigInt(targetBps) / whole), rest = lines.map(({ targetBps }, at) => ({ at, rest: totalCents * BigInt(targetBps) % whole }));
  const short = Number(totalCents - cut.reduce((sum, cents) => sum + cents, 0n)), next = new Set(rest.toSorted((a, b) => a.rest === b.rest ? a.at - b.at : a.rest > b.rest ? -1 : 1).slice(0, short).map(({ at }) => at));
  return cut.map((cents, at) => next.has(at) ? cents + 1n : cents);
}
