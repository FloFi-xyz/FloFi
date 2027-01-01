// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-POSITION-GUARDIAN-001: what one check of a Guardian reads of its rule's own wallet, position by position. Read-only: it proposes, prepares and moves nothing.
 * Loans, pools and their fees are read here; stablecoins, deposits' markets and idle balances in `guardian-assets.ts`.
 *
 *   one read      every target of a check comes from ONE snapshot of ONE wallet, the owner's, and a snapshot of any other is refused. It is the positions-only read, through the
 *                 memo every rule of the process shares, so watching a loan costs no balance, no search for tokens and no market request
 *   one position  is every row and risk under one position id: a whole Aave account on a network, one Kamino obligation, one Jupiter Lend vault or Earn deposit, one pool NFT
 *   the scope     a Guardian of one position is given that position or nothing, never another one. One of the wallet is given all of its kind, new ones too, in one stable order
 *   set aside     anyone can send a position to a wallet, and a loan can be repaid: a pool position of tokens nobody verified or worth less than a dollar, and a deposit whose loan is
 *                 gone, are given with that mark. The evaluator keeps the ones it already follows, so that they can end, and takes on no new one. This read asks no market, so a side of a
 *                 pool position can have no price: one that is not known to be worth a dollar without it (all of it in cbBTC, which no feed follows) asks the market for its tokens, until it is
 *                 followed. Where the market says nothing and FloFi verified the pool, the pool's own price does (`pooled`), and the position waits behind every one of a known value: anyone can
 *                 open a pool at a price nobody would pay. Where that says nothing either it is marked too (`unvalued`): it is not taken on, and it is counted among the ones that are not followed
 *   rewards       what the protocol's own program owes the position is a figure of its own: never part of what a loan is worth or of a pool's fees. A side of a pool that was locked for good is watched for its
 *                 range, its fees and its rewards, and nobody holds what is in it
 *   what is gone  only a scan that accounted for everything it found proves that a position is not there. After any other one it was only not listed
 *
 * A figure that was not read whole is a closed code, so its comparison is UNKNOWN: never zero, never the part that was read. What the protocol says is said as it says it:
 * a health factor is Aave's own and nobody else's, a loan Kamino values at prices past their age has no figure now, and a vault that was liquidated is LIQUIDATED, not missing.
 */
import { SOLANA_MAINNET_TOKENS } from '@defi-workflow-engine/action-registry';
import { AUTOMATION_AAVE_MARKETS } from '../domain/automation-markets.ts';
import { networkIdentity } from '../domain/network-registry.ts';
import type { PositionRange } from '../domain/pool-range.ts';
import { REWARD_PROTOCOLS, type PortfolioSnapshot, type SnapshotProtocolCoverage, type SnapshotRisk, type SnapshotRow } from '../domain/portfolio-snapshot.ts';
import { marketOfPosition } from '../domain/yield-comparison.ts';
import type { AaveReward, AaveRewardReader, AaveRewards } from '../server/aave-rewards.ts';
import type { PoolVolume, PoolVolumeReader } from '../server/pool-volume.ts';
import type { OpeningReader, PositionOpening, PositionOpenings } from '../server/position-openings.ts';
import { ABOVE_ANY_THRESHOLD, atLeast, bounded, debtFree, evidenceOf, failed, fresh, joined, LENDING, MAX_AGE_MS, NO_DEBT, noUnits, older, PORTFOLIO_SOURCE, reading, riskFigure, valueOf,
  type ConditionObserverDeps, type Price, type Rate, type ReadSources, type RiskMetric } from './condition-observer.ts';
import { canonicalDecimal, compareDecimals, formatScaled, parseScaled, percentOf, subtractDecimals, TOKEN_PRICE_SCALE, truncateDecimal } from './decimal.ts';
import { leavesOf, predicateTruth, priceSubjectKey, yieldSubjectKey, type PriceSubject, type Reading } from './expression.ts';
import { allocationGuardian } from './guardian-allocation.ts';
import { assetGuardian, assetGuardianMetrics, type AssetGuardianDeps } from './guardian-assets.ts';
import { scopeNames, GUARDIAN_METRICS, targetKey, targetMark, type Guardian, type GuardianMetric, type GuardianObserved, type GuardianObserver, type GuardianPredicate, type GuardianScope,
  type GuardianSubject } from './guardian.ts';
import { MARKET_NETWORKS } from './trigger.ts';

/** `sources`: the reads this process shares with its rules (`createReadSources`). `assets`: the reader of the other three types; default: `guardian-assets.ts`. */
export type GuardianObserverDeps = ConditionObserverDeps & Pick<AssetGuardianDeps, 'commitments'> & {
  /** What was traded in a pool, and what this owner's own runs put into a position when they opened it. Null: this deployment cannot say, and offers no figure that needs it. */
  readonly volumes?: PoolVolumeReader | null; readonly openings?: OpeningReader | null; /** What the wallet can claim on an Aave market. */ readonly rewards?: AaveRewardReader | null; readonly sources: ReadSources; readonly assets?: typeof assetGuardian };
type Input = Parameters<GuardianObserver['observe']>[0];
type Target = GuardianObserved['targets'][number];

/** Compared only of a loan: over a whole wallet, a deposit that backs no debt is not one of them. */
const OF_A_DEBT: ReadonlySet<GuardianMetric> = new Set(['HEALTH_FACTOR', 'LTV', 'LIQUIDATION_DISTANCE', 'DEBT_USD', 'BORROW_APY']);
const LENDING_METRICS: readonly GuardianMetric[] = ['HEALTH_FACTOR', 'LTV', 'LIQUIDATION_DISTANCE', 'COLLATERAL_USD', 'DEBT_USD', 'BORROW_APY', 'SUPPLY_APY'];
const LIQUIDITY_METRICS: readonly GuardianMetric[] = ['IN_RANGE', 'RANGE_DISTANCE', 'POSITION_USD', 'POOL_TVL_USD', 'FEES_USD'];
/** The most pools one check asks the volume of, and the most positions it prices rewards or fees of: more than a Guardian can follow. */
const MAX_POOLS = 12;
const AAVE_NETWORKS: ReadonlySet<string> = new Set(AUTOMATION_AAVE_MARKETS.flatMap(market => networkIdentity(market.chain)?.key ?? []));

// ── The positions of a scope ─────────────────────────────────────────────────────────────────────────────────────────────────────────────
type Position = { readonly subject: GuardianSubject; readonly liquidated: boolean; readonly rows: readonly SnapshotRow[]; readonly risk: SnapshotRisk | null;
  /** What its protocol's own program owes it, or why that is not known (a closed code). Aave's is asked apart (`claimable`). */ readonly rewards: readonly SnapshotRow[] | string;
  /** When its protocol was scanned; null: longer ago than a check may use. */ readonly observedAt: string | null;
  /** Its rows are all of it. An Aave account is one position over many reserves, so one that was not read leaves the account's sums unknown; any other position is read whole
   *  or not at all. */ readonly whole: boolean };
type Place = { readonly network: string; readonly protocol: string | null; readonly positionId: string | null };
const named = (names: readonly string[], name: string | null) => !names.length || name !== null && names.includes(name);
const inScope = (scope: GuardianScope, { network, protocol, positionId }: Place): boolean => scope.kind === 'POSITION'
  ? network === scope.network && protocol === scope.protocol && positionId === scope.positionId
  : named(scopeNames(scope).networks, network) && named(scopeNames(scope).protocols, protocol);
const kinds = (rows: readonly SnapshotRow[], kind: SnapshotRow['kind']) => rows.filter(row => row.kind === kind);
const left = (rows: readonly SnapshotRow[]) => rows.filter(row => !noUnits(row));
const owes = (position: Position) => position.liquidated || position.risk !== null || left(kinds(position.rows, 'DEBT')).length > 0;
/** "Aave V3" for the one account a wallet has there; "Jupiter Lend · SOL/USDC" and "WETH/USDC" where it can have several. No figure is ever part of it. */
function labelOf(protocol: string, rows: readonly SnapshotRow[]): string {
  const symbols = (kind: SnapshotRow['kind']) => {
    const all = [...new Set(kinds(rows, kind).map(row => row.asset.symbol))];
    return all.length > 2 ? `${all.slice(0, 2).join('+')}+…` : all.join('+');
  };
  const pool = kinds(rows, 'LIQUIDITY'), range = pool.find(row => row.range)?.range;
  if (pool.length) return range ? `${range.base}/${range.quote}` : pool.map(row => row.asset.symbol).join('/');
  const assets = protocol === 'Aave V3' ? '' : [symbols('SUPPLIED'), symbols('DEBT')].filter(Boolean).join('/');
  return assets ? `${protocol} · ${assets}` : protocol;
}
/** Every position of this kind the snapshot lists in the scope, by its key. */
function positionsOf(snapshot: PortfolioSnapshot, { type, scope }: Guardian, now: Date): readonly Position[] {
  const lending = type === 'LENDING', { rows, risk, coverage } = snapshot;
  const found = new Map<string, { place: Place; rows: SnapshotRow[]; risk: SnapshotRisk | null; liquidated: boolean }>();
  const held = (item: Place) => {
    if (item.protocol === null || item.positionId === null || LENDING.has(item.protocol) !== lending || !inScope(scope, item)) return null;
    const place = { network: item.network, protocol: item.protocol, positionId: item.positionId }, key = targetKey({ ...place, asset: null });
    const known = found.get(key) ?? { place, rows: [], risk: null, liquidated: false };
    found.set(key, known);
    return known;
  };
  const own = lending ? new Set(['SUPPLIED', 'DEBT']) : new Set(['LIQUIDITY', 'COLLECTABLE_FEE']);
  for (const row of rows) if (own.has(row.kind)) held(row)?.rows.push(row);
  // A risk is stated beside a debt, so it alone proves a loan whose rows could not be read.
  if (lending) for (const item of risk) { const position = held(item); if (position) position.risk = item; }
  if (lending) for (const item of snapshot.liquidated ?? []) { const position = held(item); if (position) position.liquidated = true; }
  const assets = scope.kind === 'WALLET' ? scope.assets : [];
  return [...found].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).flatMap(([key, { place, rows: listed, ...rest }]): Position[] => {
    // What a liquidated position held is not known, so no filter of assets hides it.
    if (assets.length && !rest.liquidated && !listed.some(row => assets.includes(row.asset.key))) return [];
    const scan = coverage.protocols.find(item => item.network === place.network && item.protocol === place.protocol), at = scan?.observedAt ?? snapshot.observedAt;
    const read = snapshot.rewards?.find(item => targetKey({ network: item.network, protocol: item.protocol, positionId: item.positionId, asset: null }) === key);
    const owed = rows.filter(row => row.kind === 'REWARD' && row.protocol === place.protocol && row.network === place.network && row.positionId === place.positionId);
    const rewards = REWARD_PROTOCOLS.has(place.protocol!) ? read?.code === null ? owed : 'REWARDS_UNAVAILABLE' : place.positionId!.includes(':JUPITER_EARN:') ? 'REWARDS_IN_DEPOSIT' : 'REWARDS_NOT_READ';
    return [{ ...rest, rows: listed, rewards, subject: { key, label: labelOf(place.protocol!, listed), ...place, asset: null, symbol: null },
      observedAt: fresh(at, now, MAX_AGE_MS.portfolio) ? at : null, whole: place.protocol !== 'Aave V3' || scan?.status === 'COMPLETE' }];
  });
}
type Found = Pick<Target, 'worth' | 'pooled' | 'aside' | 'unvalued'> & { readonly position: Position; /** A market could still say what it is worth. */ readonly doubtful?: true };
/** Less than this is what a stranger sends, or what a withdrawal leaves. */
const DUST_USD = '1';
/** Which of them a Guardian can follow. One position is followed whatever is left in it, as long as it is there: its owner asked about that one. `market`: what the market says a side is worth. */
function followed(positions: readonly Position[], { type, scope }: Guardian, metrics: ReadonlySet<GuardianMetric>, market: ReadonlyMap<SnapshotRow, string> = new Map()): readonly Found[] {
  const lending = type === 'LENDING', one = scope.kind === 'POSITION', loans = [...metrics].some(metric => OF_A_DEBT.has(metric)), backed = metrics.has('COLLATERAL_USD');
  // Fees can wait in a pool position whose liquidity is gone.
  const part = (position: Position) => left(type === 'LIQUIDITY' ? kinds(position.rows, 'LIQUIDITY') : position.rows);
  return positions.filter(position => part(position).length > 0 || lending && (position.liquidated || position.risk !== null)).map((position): Found => {
    if (one) return { position };
    if (lending) {
      // A loan is what it owes; a position without a debt, what is in it. A part of an account is not the account.
      const debts = left(kinds(position.rows, 'DEBT')), counted = debts.length ? debts : owes(position) ? [] : part(position), sum = position.whole && counted.length ? valueOf(counted) : null;
      return { position, ...sum?.ok ? { worth: sum.usd } : {}, ...(!loans || owes(position)) && (!backed || owes(position) || kinds(position.rows, 'SUPPLIED').some(row => row.collateral !== false)) ? {} : { aside: true } };
    }
    const pool = kinds(position.rows, 'LIQUIDITY'), sides = part(position), known = pool.length > 0 && pool.every(row => row.catalog) || pool.some(row => row.poolVerified);
    // The sides that have a value are the least it is worth, and a dollar of them is enough.
    const worth = (of: (row: SnapshotRow) => string | null) => { const valued = sides.flatMap(row => { const valueUsd = of(row); return valueUsd === null ? [] : [{ ...row, valueUsd }]; }), sum = valueOf(valued);
      return { is: sum.ok ? { worth: sum.usd } : {}, whole: valued.length === sides.length, small: !sum.ok || compareDecimals(sum.usd, DUST_USD) === -1 }; };
    const stated = worth(row => row.valueUsd ?? market.get(row) ?? null);
    if (!known || stated.whole || !stated.small) return { position, ...stated.is, ...!known || stated.small ? { aside: true } : {} };
    const own = worth(row => row.valueUsd ?? market.get(row) ?? row.poolValueUsd ?? null);
    return { position, doubtful: true, ...own.small && !own.whole ? { unvalued: true } : { ...own.is, pooled: true, ...own.small ? { aside: true } : {} } };
  });
}
/** The most tokens one check asks the market about to know what is worth following. */
const MARKET_TOKENS = 20;
/** What the market says each side without a price of these positions is worth, by its row. It only decides which positions are taken on: no figure a Guardian compares or shows comes from here. */
async function marketWorth(positions: readonly Position[], sources: ReadSources, now: Date): Promise<ReadonlyMap<SnapshotRow, string>> {
  const tokens = new Map<string, Extract<PriceSubject, { asset: 'TOKEN' }>>(), subjects = new Map<SnapshotRow, string>();
  for (const row of positions.flatMap(position => left(position.rows)).filter(row => row.valueUsd === null)) {
    const { address, decimals } = row.asset, network = MARKET_NETWORKS.find(item => item === row.network);
    if (!network || address === null || decimals === null) continue;
    const subject = { asset: 'TOKEN' as const, token: { network, mint: address, decimals, symbol: null } }, key = priceSubjectKey(subject);
    if (!tokens.has(key) && tokens.size >= MARKET_TOKENS) continue;
    tokens.set(key, subject); subjects.set(row, key);
  }
  const prices = tokens.size ? await sources.prices([...tokens.values()], now) : new Map<string, Price>(), worth = new Map<SnapshotRow, string>();
  for (const [row, key] of subjects) {
    const price = prices.get(key), scaled = price?.ok ? parseScaled(price.usd, TOKEN_PRICE_SCALE) : null, units = row.units, cents = scaled === null || units === null || !/^\d+$/.test(units) ? null
      : truncateDecimal(formatScaled(BigInt(units) * scaled, row.asset.decimals! + TOKEN_PRICE_SCALE), 2);
    if (cents !== null) worth.set(row, cents);
  }
  return worth;
}
/**
 * What the scans of the scope prove together. COMPLETE: a position that is not listed is not there. A network this deployment does not serve is outside a Guardian of the whole
 * wallet, as it is outside its Portfolio, and a gap for one that names it: the owner would take silence for an answer.
 */
function scanOf(snapshot: PortfolioSnapshot, { type, scope }: Guardian, now: Date): Pick<GuardianObserved, 'scan' | 'code'> {
  const positionId = scope.kind === 'POSITION' ? scope.positionId : null, asked = scopeNames(scope).networks.length > 0;
  const scans = snapshot.coverage.protocols.filter(({ network, protocol }) => LENDING.has(protocol) === (type === 'LENDING') && inScope(scope, { network, protocol, positionId }));
  const exists = (scan: SnapshotProtocolCoverage) => scan.protocol !== 'Aave V3' || AAVE_NETWORKS.has(scan.network);
  // A position in a pool FloFi never lists is no target of anybody: it takes nothing away from what is said of the ones that are.
  const proves = (scan: SnapshotProtocolCoverage) => (scan.status === 'COMPLETE' || scan.accounted === true || scan.otherPools === true) && fresh(scan.observedAt ?? snapshot.observedAt, now, MAX_AGE_MS.portfolio);
  const missing = scans.filter(scan => scan.status === 'UNSUPPORTED' ? scan.notServed === true || asked && exists(scan) : !proves(scan));
  const read = scans.some(scan => scan.status === 'COMPLETE' || scan.status === 'PARTIAL');
  const code = missing.some(scan => scan.status === 'WALLET_UNVERIFIED') ? 'PORTFOLIO_WALLET_UNVERIFIED' : 'POSITIONS_UNAVAILABLE';
  return !read ? { scan: 'UNAVAILABLE', code } : missing.length ? { scan: 'PARTIAL', code } : { scan: 'COMPLETE', code: null };
}

// ── The figures of one position ──────────────────────────────────────────────────────────────────────────────────────────────────────────
type Figures = { readonly mocked: boolean; readonly rates: ReadonlyMap<string, Rate>; /** By the pool's network and address. */ readonly volumes?: ReadonlyMap<string, PoolVolume>; readonly openings?: PositionOpenings | null; /** What can be claimed, in dollars, by the key of the position. */ readonly claims?: ReadonlyMap<string, Reading>;
  /** What each position earned in fees since it was opened, the same way. */ readonly earnings?: ReadonlyMap<string, Reading> };
type PoolRow = SnapshotRow & { readonly pool: NonNullable<SnapshotRow['pool']> };
const poolRows = (rows: readonly SnapshotRow[]): readonly [PoolRow, PoolRow] | null => { const [first, second] = [0, 1].map(side => rows.find((row): row is PoolRow => row.kind === 'LIQUIDITY' && row.pool?.side === side)); return first && second ? [first, second] : null; };
const poolKey = (row: PoolRow) => `${row.network}:${row.pool.address}`;
/**
 * A year of the fees the pool's liquidity earned in the last 24 hours, over what the pool holds now, in percent. Measured, simple (nothing is compounded) and of the whole pool: it is no forecast
 * and not the position's own rate. The volume is CoinGecko's of that exact address; the fee, the liquidity's part of it and the reserves are the pool's own.
 */
export function poolRate(fee: { readonly tier: number; readonly lpBps: number }, volumeUsd: number, tvlUsd: string): string | null {
  const rate = Number(tvlUsd) > 0 ? volumeUsd * (fee.tier / 1_000_000) * (fee.lpBps / 10_000) * 365 / Number(tvlUsd) * 100 : Number.NaN;
  return Number.isFinite(rate) && rate >= 0 && rate < 1e9 ? canonicalDecimal(rate.toFixed(4)) : null;
}
/**
 * How much less the position's tokens are worth now than the ones that opened it would be, in percent, both at the pool's own price of this moment: no price of anybody else enters, so nothing but the
 * move of the pool is measured. Fees are outside it. Null: the figures do not say. `price`: units of the other token for one of token `base`.
 */
export function impermanentLoss(now: readonly [string, string], opened: readonly [string, string], decimals: readonly [number, number], base: 0 | 1, price: string): string | null {
  const other = base === 0 ? 1 : 0, worth = (amounts: readonly [string, string]) => summed([[scaledOf(formatScaled(BigInt(amounts[base]), decimals[base])), scaledOf(price)], [{ units: BigInt(amounts[other]), scale: decimals[other] }, ONE]]);
  const [held, kept] = aligned(worth(now), worth(opened));
  // A price in eight digits can put the two a hair apart when nothing moved.
  return kept <= 0n ? null : held >= kept ? '0' : canonicalDecimal(formatScaled((kept - held) * 10n ** 10n / kept, 8));
}
/**
 * How far the pool's price is from the nearest edge of the range, in percent of that price: 0 at an edge or past it. Prices carry eight significant digits, and the percent is cut so that
 * comparing it with a threshold answers like the exact one. Null: the price was not read, or the range is the whole pool and has no edge.
 */
export function rangeDistance({ lower, upper, current, full }: PositionRange): string | null {
  if (current === null || full) return null;
  const [below, above] = [percentOf(subtractDecimals(current, lower), current), percentOf(subtractDecimals(upper, current), current)];
  return below === null || above === null ? null : below.startsWith('-') || above.startsWith('-') ? '0' : compareDecimals(below, above) === 1 ? above : below;
}
/** Amounts and prices as whole numbers of a power of ten: a token of 18 decimals at a price of 15 has more digits than a decimal here may be written with, and none of them is dropped before the end. */
type Scaled = { readonly units: bigint; readonly scale: number };
const ONE: Scaled = { units: 1n, scale: 0 };
const scaledOf = (value: string): Scaled => { const [whole = '0', fraction = ''] = value.split('.'); return { units: BigInt(`${whole}${fraction}`), scale: fraction.length }; };
/** a₁ × b₁ + a₂ × b₂ + …, exactly. */
function summed(products: readonly (readonly [Scaled, Scaled])[]): Scaled {
  const scale = Math.max(0, ...products.map(([a, b]) => a.scale + b.scale));
  return { scale, units: products.reduce((sum, [a, b]) => sum + a.units * b.units * 10n ** BigInt(scale - a.scale - b.scale), 0n) };
}
const aligned = (a: Scaled, b: Scaled): readonly [bigint, bigint] => { const scale = Math.max(a.scale, b.scale); return [a.units * 10n ** BigInt(scale - a.scale), b.units * 10n ** BigInt(scale - b.scale)]; };
/** a × b, exactly. */
function times(a: string, b: string): string { const { units, scale } = summed([[scaledOf(a), scaledOf(b)]]); return formatScaled(units, scale); }
const plus = (a: string | null, b: string) => a === null ? null : subtractDecimals(a, b.startsWith('-') ? b.slice(1) : `-${b}`);
/** What a deposit earns: with the rewards its protocol pays into the deposit itself, where it does. */
const earned = (row: SnapshotRow) => canonicalDecimal(row.apyRewardedPercent ?? row.apyPercent);
/** The rate of the deposits together, each counted by its value. One deposit needs no value; among several, one without a rate or a value leaves the whole unknown. */
function supplyRate(deposits: readonly SnapshotRow[]): { readonly ok: true; readonly rate: string | null } | Extract<Reading, { ok: false }> {
  const rates = deposits.map(earned);
  if (!deposits.length) return failed('POSITION_EMPTY');
  if (rates.some(rate => rate === null)) return failed('YIELD_NOT_STATED');
  if (new Set(rates).size === 1) return { ok: true, rate: rates[0]! };
  const worth = valueOf(deposits);
  if (!worth.ok) return worth;
  // Σ(value × rate ÷ 100) out of Σ value, as a percent.
  return { ok: true, rate: percentOf(deposits.reduce<string | null>((sum, row, i) => plus(sum, times(times(row.valueUsd!, rates[i]!), '0.01')), '0'), worth.usd) };
}
function readingOf(leaf: GuardianPredicate, position: Position, { mocked, rates, volumes, openings, claims, earnings }: Figures): Reading {
  const { rows, risk, observedAt, whole, subject } = position;
  if (position.liquidated) return failed('POSITION_LIQUIDATED');
  if (observedAt === null) return failed('PORTFOLIO_STALE');
  const stated = (figure: string | null): Reading => reading(figure, observedAt, PORTFOLIO_SOURCE, mocked);
  const worth = (part: readonly SnapshotRow[]): Reading => { const sum = valueOf(part); return sum.ok ? stated(sum.usd) : sum; };
  const deposits = kinds(rows, 'SUPPLIED'), debts = left(kinds(rows, 'DEBT')), pool = kinds(rows, 'LIQUIDITY');
  switch (leaf.metric) {
    case 'HEALTH_FACTOR': case 'LTV': case 'LIQUIDATION_DISTANCE': {
      const metric: RiskMetric = leaf.metric, figure = risk && riskFigure(metric, risk);
      if (risk) return figure === null ? failed(risk.unread ?? 'POSITION_RISK_NOT_STATED') : stated(figure);
      // No risk was stated: it owes nothing, unless something says otherwise or part of it was not read.
      return !whole ? failed('POSITIONS_UNAVAILABLE') : debts.length || !deposits.length ? failed('POSITION_RISK_NOT_STATED') : debtFree(metric, subject.protocol, observedAt, mocked);
    }
  }
  if (!whole) return failed('POSITIONS_UNAVAILABLE');
  switch (leaf.metric) {
    // A deposit its owner switched off as collateral is money, and backs nothing.
    case 'COLLATERAL_USD': return left(deposits).some(row => row.collateral === null) ? failed('POSITION_COLLATERAL_NOT_READ') : worth(deposits.filter(row => row.collateral !== false));
    case 'DEBT_USD': return worth(debts);
    case 'BORROW_APY': {
      // A position that owes nothing pays nothing. That can only say that a condition on its rate does not hold: it is no rate a condition could be met by, nor one to measure a change from.
      if (!debts.length) { const none = stated('0'); return leaf.change || predicateTruth(leaf, none) !== 'FALSE' ? failed(NO_DEBT) : none; }
      const costs = debts.map(row => canonicalDecimal(row.apyPercent));
      return costs.some(cost => cost === null) ? failed('YIELD_NOT_STATED') : stated(costs.reduce((top, cost) => compareDecimals(cost, top) === 1 ? cost : top));
    }
    case 'CLAIMABLE_USD': {
      const read = claims?.get(subject.key) ?? failed(subject.protocol === 'Aave V3' ? 'AAVE_REWARDS_UNAVAILABLE' : typeof position.rewards === 'string' ? position.rewards : 'REWARDS_UNAVAILABLE');
      // More may be owed than was recorded, so what is known can only say that a figure was passed.
      return typeof position.rewards !== 'string' && position.rewards.some(row => row.recorded) ? atLeast(leaf, read, 'REWARDS_RECORDED_ONLY') : read;
    }
    case 'SUPPLY_APY': { const read = supplyRate(left(deposits)); return read.ok ? stated(read.rate) : read; }
    case 'MARKET_LIQUIDITY_USD': {
      const markets = left(deposits).map(marketOfPosition).map(id => id === null ? null : rates.get(yieldSubjectKey({ kind: 'MARKET', id })) ?? failed('READING_MISSING'));
      if (!markets.length) return failed('POSITION_EMPTY');
      const read: Extract<Rate, { ok: true }>[] = [];
      for (const rate of markets) {
        if (rate === null || rate.ok && rate.market.availableUsd == null) return failed('LIQUIDITY_NOT_STATED');
        if (!rate.ok) return rate;
        read.push(rate);
      }
      const least = read.reduce((low, rate) => compareDecimals(rate.market.availableUsd, low.market.availableUsd) === -1 ? rate : low);
      return reading(canonicalDecimal(least.market.availableUsd), older(...read.map(rate => rate.observedAt)), joined(...read.map(rate => rate.market.source)),
        read.some(rate => rate.market.mocked === true));
    }
    case 'IN_RANGE': { const state = pool[0]?.rangeState; return state ? stated(state === 'IN_RANGE' ? '1' : '0') : failed('POSITION_RANGE_NOT_READ'); }
    case 'RANGE_DISTANCE': {
      const range = pool[0]?.range, state = pool[0]?.rangeState;
      if (!range || !state || range.current === null) return failed('POSITION_RANGE_NOT_READ');
      if (range.full) return { ok: true, value: ABOVE_ANY_THRESHOLD, unbounded: 'POSITION_FULL_RANGE', observedAt, source: PORTFOLIO_SOURCE, evidence: evidenceOf(mocked) };
      // Whether it is outside is the pool's own rule, which a price cut at eight digits could miss by a hair.
      return stated(state === 'IN_RANGE' ? rangeDistance(range) : '0');
    }
    case 'POSITION_USD': return worth(pool);
    case 'POOL_APY': {
      const sides = poolRows(pool), fee = sides?.[0].pool.fee, tvl = pool[0]?.poolTvlUsd, volume = sides ? volumes?.get(poolKey(sides[0])) : undefined;
      if (!sides) return failed('POSITION_RANGE_NOT_READ');
      if (!fee) return failed('POOL_FEE_NOT_FIXED');
      if (tvl == null) return failed('POOL_TVL_NOT_READ');
      return !volume ? failed('POOL_VOLUME_UNAVAILABLE') : !volume.ok ? failed(volume.code) : reading(poolRate(fee, volume.volumeUsd, tvl), older(observedAt, volume.observedAt), joined(PORTFOLIO_SOURCE, volume.source), mocked || volume.mocked);
    }
    case 'IMPERMANENT_LOSS': {
      const found = openingOf(position, openings);
      if (typeof found === 'string') return failed(found);
      const { opened, sides: [first, second] } = found;
      if (first.units === null || second.units === null || first.asset.decimals === null || second.asset.decimals === null) return failed('POSITION_RANGE_NOT_READ');
      return stated(impermanentLoss([first.units, second.units], opened.amounts, [first.asset.decimals, second.asset.decimals], first.pool.base, first.pool.price));
    }
    case 'POOL_TVL_USD': { const held = pool[0]?.poolTvlUsd; return held == null ? failed('POOL_TVL_NOT_READ') : stated(canonicalDecimal(held)); }
    case 'FEES_EARNED_USD': {
      const read = earnings?.get(subject.key) ?? failed('OPENINGS_UNAVAILABLE'), waiting = kinds(rows, 'COLLECTABLE_FEE');
      // What waits is known only as what was recorded, or not at all: the sum is then the least it is.
      return !waiting.length || waiting.some(row => row.recorded) ? atLeast(leaf, read, 'POSITION_FEES_RECORDED_ONLY') : read;
    }
    case 'FEES_USD': {
      const fees = kinds(rows, 'COLLECTABLE_FEE');
      // Collecting pays at least what the protocol last recorded, and possibly more.
      return !fees.length ? failed('POSITION_FEES_NOT_READ') : fees.some(row => row.recorded) ? atLeast(leaf, worth(fees), 'POSITION_FEES_RECORDED_ONLY') : worth(fees);
    }
    default: return failed('CONDITION_METRIC_UNAVAILABLE');
  }
}

// ── One check ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
/** This process had no room to read: that says nothing about the wallet or a protocol, and the next try may be soon. */
const BUSY: ReadonlySet<string> = new Set(['PORTFOLIO_BUSY', 'POSITION_SCAN_BUSY']);
const unread = (code: string): GuardianObserved => ({ scan: 'UNAVAILABLE', code: failed(code).code, targets: [], ...BUSY.has(code) ? { busy: true as const } : {} });
/** What an Aave account can claim, by the market's own contract. */
async function claimable(position: Position, owner: string, rewards: AaveRewardReader, sources: ReadSources, now: Date, mocked: boolean): Promise<Reading> {
  const { network } = position.subject, read = await sources.once<AaveRewards>(now, `rewards:${network}:${owner}`, () => bounded<AaveRewards>(() => rewards(network, owner, now), () => ({ ok: false, code: 'AAVE_REWARDS_UNAVAILABLE' })), value => value.ok);
  return read.ok ? rewardsWorth(network, read.rewards, read.observedAt, 'AAVE_REWARDS', sources, now, mocked) : failed(read.code);
}
/** What a position's own rewards are worth, by its rows. One the protocol does not let be claimed yet is not to claim now. */
async function rewardsOf({ subject: { network }, rewards, observedAt }: Position, sources: ReadSources, now: Date, mocked: boolean): Promise<Reading> {
  if (typeof rewards === 'string') return failed(rewards);
  if (observedAt === null) return failed('PORTFOLIO_STALE');
  const due = rewards.filter(row => !row.waiting && row.units !== null && !noUnits(row) && row.asset.address !== null);
  // Anyone can open a pool that pays a token of their own, and send a position of it: only a token FloFi lists has a price here that is worth an alert.
  if (due.some(row => !LENDING.has(row.protocol!) && !row.catalog)) return failed('NO_PRICE');
  return rewardsWorth(network, due.map(row => ({ address: row.asset.address!, units: row.units!, decimals: row.asset.decimals, underlying: null })), observedAt, PORTFOLIO_SOURCE, sources, now, mocked);
}
/** In dollars, every reward at its own price, or nothing is said. An aToken paid as a reward is worth its reserve, one for one. */
async function rewardsWorth(network: string, rewards: readonly AaveReward[], observedAt: string, source: string, sources: ReadSources, now: Date, mocked: boolean): Promise<Reading> {
  const market = MARKET_NETWORKS.find(item => item === network);
  if (!rewards.length) return reading('0', observedAt, source, mocked);
  if (!market) return failed('AAVE_REWARDS_UNSUPPORTED');
  const priced = rewards.map(({ address, underlying, units, decimals }) => ({ units, decimals, subject: { asset: 'TOKEN' as const, token: { network: market, mint: underlying ?? address, decimals, symbol: null } } }));
  const prices = await sources.prices(priced.map(item => item.subject), now);
  const due: (readonly [Scaled, Scaled])[] = []; let oldest = observedAt; const from = new Set<string>([source]); let doubled = mocked;
  for (const { units, decimals, subject } of priced) {
    const price = prices.get(priceSubjectKey(subject)) ?? failed('READING_MISSING');
    if (!price.ok) return price;
    due.push([{ units: BigInt(units), scale: decimals }, scaledOf(price.usd)]); oldest = older(oldest, price.observedAt); from.add(price.source); doubled ||= price.mocked;
  }
  const { units, scale } = summed(due);
  return reading(truncateDecimal(formatScaled(units, scale), 2), oldest, joined(...from), doubled);
}
/** A token as its pool names it: a snapshot can write the native coin of Solana for its wrapped mint. */
const poolToken = ({ network, asset: { address } }: SnapshotRow): string => address === null ? network === 'solana' ? SOLANA_MAINNET_TOKENS.SOL.mint : '' : address.startsWith('0x') ? address.toLowerCase() : address;
/** What opened a position, as what is left of it, when its owner's own records account for its liquidity as it is now; else why not. */
function openingOf({ rows, subject }: Position, openings: PositionOpenings | null | undefined): string | { readonly opened: PositionOpening; readonly sides: readonly [PoolRow, PoolRow] } {
  const sides = poolRows(rows), opened = openings?.ok ? openings.byPosition.get(subject.positionId ?? '') : undefined;
  if (!sides) return 'POSITION_RANGE_NOT_READ';
  if (!openings?.ok) return 'OPENINGS_UNAVAILABLE';
  if (!opened) return 'OPENING_NOT_RECORDED';
  // Something was added or taken out since outside FloFi: what is left is to be compared with nothing FloFi knows.
  return opened.liquidity !== sides[0].pool.liquidity || opened.tokens[0] !== poolToken(sides[0]) || opened.tokens[1] !== poolToken(sides[1]) ? 'OPENING_CHANGED' : { opened, sides };
}
/**
 * The fees FloFi's own runs collected from a position and the ones waiting in it now, each at today's price of its token. Realized and measured: no rate and no forecast, and nothing about fees collected elsewhere.
 * A run settled after the position was read is not added to it: what it collected may still be among the fees that were read.
 */
async function earnedFees(position: Position, openings: PositionOpenings | null, sources: ReadSources, now: Date, mocked: boolean): Promise<Reading> {
  const found = openingOf(position, openings), { observedAt, subject: { network } } = position, waiting = kinds(position.rows, 'COLLECTABLE_FEE');
  if (typeof found === 'string') return failed(found);
  if (observedAt === null) return failed('PORTFOLIO_STALE');
  const { opened: { collected, tokens, changedAt }, sides } = found;
  if (!collected) return failed('FEES_RECORD_INCOMPLETE');
  if (changedAt !== undefined && (changedAt === null || Date.parse(changedAt) >= Date.parse(observedAt))) return failed('PORTFOLIO_STALE');
  const all = tokens.map((address, i) => ({ address, decimals: sides[i]!.asset.decimals, underlying: null, units: waiting.reduce((sum, row) => poolToken(row) === address && row.units !== null ? sum + BigInt(row.units) : sum, BigInt(collected[i]!)).toString() })).filter(item => item.units !== '0');
  return rewardsWorth(network, all, observedAt, PORTFOLIO_SOURCE, sources, now, mocked);
}
async function positionGuardian({ owner, guardian, now, known }: Input, sources: ReadSources, { volumes, openings, rewards }: Pick<GuardianObserverDeps, 'volumes' | 'openings' | 'rewards'>): Promise<GuardianObserved> {
  const read = await sources.snapshot(owner, now, 'POSITIONS'), leaves = leavesOf(guardian.expression.root), metrics = new Set(leaves.map(leaf => leaf.metric));
  if (!read.ok) return unread(read.code);
  const { snapshot } = read, listed = positionsOf(snapshot, guardian, now), first = followed(listed, guardian, metrics);
  const doubtful = first.filter(item => item.doubtful && !known?.has(targetMark(item.position.subject.key))).map(item => item.position), worth = doubtful.length ? await marketWorth(doubtful, sources, now) : null;
  const positions = worth?.size ? followed(listed, guardian, metrics, worth) : first;
  const deposits = metrics.has('MARKET_LIQUIDITY_USD') ? positions.flatMap(({ position }) => left(kinds(position.rows, 'SUPPLIED'))) : [];
  const markets = [...new Set(deposits.flatMap(row => marketOfPosition(row) ?? []))];
  // A position somebody else sent, or one with no value, is followed by nobody: its pool takes no place among the ones that are read.
  const pools = metrics.has('POOL_APY') && volumes ? [...new Map(positions.filter(({ position, aside, unvalued }) => !aside && !unvalued || known?.has(targetMark(position.subject.key))).flatMap(({ position }) => { const sides = poolRows(position.rows); return sides?.[0].pool.fee ? [[poolKey(sides[0]), sides[0]] as const] : []; }))].slice(0, MAX_POOLS) : [];
  const [rates, traded, opened] = await Promise.all([markets.length ? sources.rates(markets.map(id => ({ kind: 'MARKET', id })), now) : new Map<string, Rate>(),
    Promise.all(pools.map(async ([key, row]) => [key, await sources.once<PoolVolume>(now, `volume:${key}`, () => bounded<PoolVolume>(() => volumes!(networkIdentity(row.network)?.chain ?? '', row.pool.address), () => ({ ok: false, code: 'POOL_VOLUME_UNAVAILABLE' })), value => value.ok)] as const)),
    // One tenant's own records, so never through the memo every rule of the process shares.
    (metrics.has('IMPERMANENT_LOSS') || metrics.has('FEES_EARNED_USD')) && openings ? bounded<PositionOpenings>(() => openings(owner), () => ({ ok: false, code: 'OPENINGS_UNAVAILABLE' })) : null]);
  const priced = metrics.has('CLAIMABLE_USD') || metrics.has('FEES_EARNED_USD') ? positions.filter(({ position, aside, unvalued }) => !position.liquidated && (!aside && !unvalued || known?.has(targetMark(position.subject.key)))).map(({ position }) => position).slice(0, MAX_POOLS) : [];
  const claims = new Map((await Promise.all((metrics.has('CLAIMABLE_USD') ? priced : []).map(async position => [position.subject.key, position.subject.protocol !== 'Aave V3' ? await rewardsOf(position, sources, now, snapshot.mocked)
    : rewards ? await claimable(position, owner.address, rewards, sources, now, snapshot.mocked) : null] as const))).flatMap(([key, read]) => read ? [[key, read] as const] : []));
  const earnings = new Map(metrics.has('FEES_EARNED_USD') ? await Promise.all(priced.map(async position => [position.subject.key, await earnedFees(position, opened, sources, now, snapshot.mocked)] as const)) : []);
  const figures: Figures = { mocked: snapshot.mocked, rates, volumes: new Map(traded), openings: opened, claims, earnings };
  // One figure that cannot be worked out costs only itself.
  const of = (leaf: GuardianPredicate, position: Position): Reading => { try { return readingOf(leaf, position, figures); } catch { return failed('READING_FAILED'); } };
  return { ...scanOf(snapshot, guardian, now), targets: positions.map(({ position, doubtful: _asked, ...place }): Target => { void _asked; return { subject: position.subject, state: position.liquidated ? 'LIQUIDATED' : 'OPEN',
    readings: new Map(leaves.map(leaf => [leaf.id, of(leaf, position)])), ...place }; }) };
}
export function createGuardianObserver(deps: GuardianObserverDeps): GuardianObserver {
  const { sources, assets = assetGuardian } = deps, portfolio = Boolean(deps.portfolio), yields = sources.yields !== null;
  const forAssets: AssetGuardianDeps = { price: deps.price, tokens: deps.tokens, commitments: deps.commitments ?? null };
  const own: readonly GuardianMetric[] = portfolio ? [...LENDING_METRICS, ...LIQUIDITY_METRICS, 'ALLOCATION_DRIFT', ...yields ? ['MARKET_LIQUIDITY_USD' as const] : [], ...deps.volumes ? ['POOL_APY' as const] : [], ...deps.openings ? ['IMPERMANENT_LOSS' as const] : [], ...deps.openings && deps.tokens ? ['FEES_EARNED_USD' as const] : [], ...deps.tokens ? ['CLAIMABLE_USD' as const] : []] : [];
  const offered = new Set<GuardianMetric>([...own, ...assetGuardianMetrics({ ...forAssets, yields, portfolio })]);
  const metrics: ReadonlySet<GuardianMetric> = new Set(GUARDIAN_METRICS.filter(metric => offered.has(metric)));
  return Object.freeze({
    metrics: () => metrics,
    async observe(input: Input) {
      try {
        const { type } = input.guardian;
        return await (type === 'ALLOCATION' ? allocationGuardian(input, sources) : type === 'LENDING' || type === 'LIQUIDITY' || type === 'REWARDS' ? positionGuardian(input, sources, deps) : assets(input, sources, forAssets));
      } catch { return unread('READING_FAILED'); }
    },
  } satisfies GuardianObserver);
}
