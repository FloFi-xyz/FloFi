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
 *   what is gone  only a scan that accounted for everything it found proves that a position is not there. After any other one it was only not listed
 *
 * A figure that was not read whole is a closed code, so its comparison is UNKNOWN: never zero, never the part that was read. What the protocol says is said as it says it:
 * a health factor is Aave's own and nobody else's, a loan Kamino values at prices past their age has no figure now, and a vault that was liquidated is LIQUIDATED, not missing.
 */
import { AAVE_V3_MARKETS } from '@defi-workflow-engine/action-registry';
import { networkIdentity } from '../domain/network-registry.ts';
import type { PositionRange } from '../domain/pool-range.ts';
import type { PortfolioSnapshot, SnapshotProtocolCoverage, SnapshotRisk, SnapshotRow } from '../domain/portfolio-snapshot.ts';
import { marketOfPosition } from '../domain/yield-comparison.ts';
import { ABOVE_ANY_THRESHOLD, atLeast, debtFree, evidenceOf, failed, fresh, joined, LENDING, MAX_AGE_MS, NO_DEBT, noUnits, older, PORTFOLIO_SOURCE, reading, riskFigure, valueOf,
  type ConditionObserverDeps, type Price, type Rate, type ReadSources, type RiskMetric } from './condition-observer.ts';
import { canonicalDecimal, compareDecimals, formatScaled, parseScaled, percentOf, subtractDecimals, TOKEN_PRICE_SCALE, truncateDecimal } from './decimal.ts';
import { leavesOf, predicateTruth, priceSubjectKey, yieldSubjectKey, type PriceSubject, type Reading } from './expression.ts';
import { assetGuardian, assetGuardianMetrics, type AssetGuardianDeps } from './guardian-assets.ts';
import { GUARDIAN_METRICS, targetKey, targetMark, type Guardian, type GuardianMetric, type GuardianObserved, type GuardianObserver, type GuardianPredicate, type GuardianScope,
  type GuardianSubject } from './guardian.ts';
import { MARKET_NETWORKS } from './trigger.ts';

/** `sources`: the reads this process shares with its rules (`createReadSources`). `assets`: the reader of the other three types; default: `guardian-assets.ts`. */
export type GuardianObserverDeps = ConditionObserverDeps & Pick<AssetGuardianDeps, 'commitments'> & { readonly sources: ReadSources; readonly assets?: typeof assetGuardian };
type Input = Parameters<GuardianObserver['observe']>[0];
type Target = GuardianObserved['targets'][number];

/** Compared only of a loan: over a whole wallet, a deposit that backs no debt is not one of them. */
const OF_A_DEBT: ReadonlySet<GuardianMetric> = new Set(['HEALTH_FACTOR', 'LTV', 'LIQUIDATION_DISTANCE', 'DEBT_USD', 'BORROW_APY']);
const LENDING_METRICS: readonly GuardianMetric[] = ['HEALTH_FACTOR', 'LTV', 'LIQUIDATION_DISTANCE', 'COLLATERAL_USD', 'DEBT_USD', 'BORROW_APY', 'SUPPLY_APY'];
const LIQUIDITY_METRICS: readonly GuardianMetric[] = ['IN_RANGE', 'RANGE_DISTANCE', 'POSITION_USD', 'POOL_TVL_USD', 'FEES_USD'];
const AAVE_NETWORKS: ReadonlySet<string> = new Set(AAVE_V3_MARKETS.flatMap(market => networkIdentity(market.chain)?.key ?? []));

// ── The positions of a scope ─────────────────────────────────────────────────────────────────────────────────────────────────────────────
type Position = { readonly subject: GuardianSubject; readonly liquidated: boolean; readonly rows: readonly SnapshotRow[]; readonly risk: SnapshotRisk | null;
  /** When its protocol was scanned; null: longer ago than a check may use. */ readonly observedAt: string | null;
  /** Its rows are all of it. An Aave account is one position over many reserves, so one that was not read leaves the account's sums unknown; any other position is read whole
   *  or not at all. */ readonly whole: boolean };
type Place = { readonly network: string; readonly protocol: string | null; readonly positionId: string | null };
const named = (names: readonly string[], name: string | null) => !names.length || name !== null && names.includes(name);
const inScope = (scope: GuardianScope, { network, protocol, positionId }: Place): boolean => scope.kind === 'POSITION'
  ? network === scope.network && protocol === scope.protocol && positionId === scope.positionId
  : named(scope.networks, network) && named(scope.protocols, protocol);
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
    return [{ ...rest, rows: listed, subject: { key, label: labelOf(place.protocol!, listed), ...place, asset: null, symbol: null },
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
  const positionId = scope.kind === 'POSITION' ? scope.positionId : null, asked = scope.kind === 'POSITION' || scope.networks.length > 0;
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
type Figures = { readonly mocked: boolean; readonly rates: ReadonlyMap<string, Rate> };
/**
 * How far the pool's price is from the nearest edge of the range, in percent of that price: 0 at an edge or past it. Prices carry eight significant digits, and the percent is cut so that
 * comparing it with a threshold answers like the exact one. Null: the price was not read, or the range is the whole pool and has no edge.
 */
export function rangeDistance({ lower, upper, current, full }: PositionRange): string | null {
  if (current === null || full) return null;
  const [below, above] = [percentOf(subtractDecimals(current, lower), current), percentOf(subtractDecimals(upper, current), current)];
  return below === null || above === null ? null : below.startsWith('-') || above.startsWith('-') ? '0' : compareDecimals(below, above) === 1 ? above : below;
}
/** a × b, exactly. */
function times(a: string, b: string): string {
  const [x, y] = [a, b].map(value => { const [whole = '0', fraction = ''] = value.split('.'); return { units: BigInt(`${whole}${fraction}`), scale: fraction.length }; });
  return formatScaled(x!.units * y!.units, x!.scale + y!.scale);
}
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
function readingOf(leaf: GuardianPredicate, position: Position, { mocked, rates }: Figures): Reading {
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
    case 'POOL_TVL_USD': { const held = pool[0]?.poolTvlUsd; return held == null ? failed('POOL_TVL_NOT_READ') : stated(canonicalDecimal(held)); }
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
async function positionGuardian({ owner, guardian, now, known }: Input, sources: ReadSources): Promise<GuardianObserved> {
  const read = await sources.snapshot(owner, now, 'POSITIONS'), leaves = leavesOf(guardian.expression.root), metrics = new Set(leaves.map(leaf => leaf.metric));
  if (!read.ok) return unread(read.code);
  const { snapshot } = read, listed = positionsOf(snapshot, guardian, now), first = followed(listed, guardian, metrics);
  const doubtful = first.filter(item => item.doubtful && !known?.has(targetMark(item.position.subject.key))).map(item => item.position), worth = doubtful.length ? await marketWorth(doubtful, sources, now) : null;
  const positions = worth?.size ? followed(listed, guardian, metrics, worth) : first;
  const deposits = metrics.has('MARKET_LIQUIDITY_USD') ? positions.flatMap(({ position }) => left(kinds(position.rows, 'SUPPLIED'))) : [];
  const markets = [...new Set(deposits.flatMap(row => marketOfPosition(row) ?? []))];
  const figures: Figures = { mocked: snapshot.mocked, rates: markets.length ? await sources.rates(markets.map(id => ({ kind: 'MARKET', id })), now) : new Map() };
  // One figure that cannot be worked out costs only itself.
  const of = (leaf: GuardianPredicate, position: Position): Reading => { try { return readingOf(leaf, position, figures); } catch { return failed('READING_FAILED'); } };
  return { ...scanOf(snapshot, guardian, now), targets: positions.map(({ position, doubtful: _asked, ...place }): Target => { void _asked; return { subject: position.subject, state: position.liquidated ? 'LIQUIDATED' : 'OPEN',
    readings: new Map(leaves.map(leaf => [leaf.id, of(leaf, position)])), ...place }; }) };
}
export function createGuardianObserver(deps: GuardianObserverDeps): GuardianObserver {
  const { sources, assets = assetGuardian } = deps, portfolio = Boolean(deps.portfolio), yields = sources.yields !== null;
  const forAssets: AssetGuardianDeps = { price: deps.price, tokens: deps.tokens, commitments: deps.commitments ?? null };
  const own: readonly GuardianMetric[] = portfolio ? [...LENDING_METRICS, ...LIQUIDITY_METRICS, ...yields ? ['MARKET_LIQUIDITY_USD' as const] : []] : [];
  const offered = new Set<GuardianMetric>([...own, ...assetGuardianMetrics({ ...forAssets, yields, portfolio })]);
  const metrics: ReadonlySet<GuardianMetric> = new Set(GUARDIAN_METRICS.filter(metric => offered.has(metric)));
  return Object.freeze({
    metrics: () => metrics,
    async observe(input: Input) {
      try {
        const { type } = input.guardian;
        return await (type === 'LENDING' || type === 'LIQUIDITY' || type === 'REWARDS' ? positionGuardian(input, sources) : assets(input, sources, forAssets));
      } catch { return unread('READING_FAILED'); }
    },
  } satisfies GuardianObserver);
}
