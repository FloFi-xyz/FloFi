// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-POSITION-GUARDIAN-001 (P02): how much of a debt to repay, or how much collateral to add, until a loan is at the target its owner chose, and how much of a deposit can
 * be taken out while the loan keeps the margin FloFi asks of every withdrawal. Integer arithmetic on what the protocol itself states: no float, and no price of FloFi's own.
 *
 * One shape for the three protocols. A loan is what its collateral is worth and what its debts weigh, both in the protocol's own unit of value:
 *   Aave V3        USD with 8 decimals. health factor = worth × threshold ÷ debt, loan-to-value = debt ÷ worth
 *   Kamino Lend    USD with 6 decimals. A debt weighs its borrow factor, as in the loan-to-value Kamino shows
 *   Jupiter Lend   units of the debt token, at the vault's own oracle
 *
 * Every rounding goes to the careful side: collateral down, debt up, an amount to repay or to add up, an amount to take out down. Interest also runs between this read and the
 * transaction, so a target is computed for a debt one ten-thousandth larger than the one read: the loan does not land a hair short of the target because a few minutes passed. A
 * price that moves meanwhile is not covered, and that is why a figure of what comes after is an estimate. Pure.
 */
import type { AaveMarketCatalog, AaveReserveStatus, SolanaLendingMarketView } from '@defi-workflow-engine/reference-compiler';
import type { GuardianRecipe } from '../automations/guardian.ts';
import type { LendingPositionAmount, LendingPositionView } from './solana-lending-positions.ts';

export type RestoreGoal = Extract<GuardianRecipe, { readonly kind: 'REPAY' | 'ADD_COLLATERAL' }>['target'];
/** `worth`: the collateral, rounded down. `debt`: every debt as the protocol weighs it, rounded up. `thresholdBps`: the liquidation threshold of all the collateral together, rounded down. */
export type Loan = { readonly worth: bigint; readonly debt: bigint; readonly thresholdBps: bigint };
/** One asset of a loan. One base unit of it is worth `num / den`. `weightBps`: what a debt weighs (10 000 is all of it), or the liquidation threshold of a deposit. */
export type LoanLeg = { readonly units: bigint; readonly num: bigint; readonly den: bigint; readonly weightBps: bigint };

const BPS = 10_000n, INTEREST = 10_000n;
/** The protocols round shares by a unit or two on the way in and out, and Jupiter Lend asks for one unit less than it is told. */
const ROUNDING = 3n;
/**
 * FloFi's rule for a withdrawal that leaves a debt (Aave: a health factor of 2; Kamino and Jupiter Lend: half of the liquidation limit), and the hundredth more that is left here so
 * that a small move of a price does not make the step itself refuse it.
 */
const MARGIN = 2n, ROOM = { n: 101n, d: 100n };
const up = (a: bigint, b: bigint): bigint => (a + b - 1n) / b;
const most = (a: bigint, b: bigint): bigint => a > b ? a : b;
/** A decimal string as an exact fraction. */
function fraction(text: string): { readonly n: bigint; readonly d: bigint } {
  const match = /^([0-9]{1,30})(?:\.([0-9]{1,18}))?$/.exec(text), rest = match?.[2] ?? '';
  const n = match ? BigInt(match[1]! + rest) : 0n;
  if (n <= 0n) throw new Error('GUARDIAN_PREPARE_GOAL_INVALID');
  return { n, d: 10n ** BigInt(rest.length) };
}
/** The most the debts may weigh for the collateral to be at the goal. */
function carried(loan: Loan, goal: RestoreGoal): bigint {
  const { n, d } = fraction(goal.value);
  return goal.metric === 'HEALTH_FACTOR' ? loan.worth * loan.thresholdBps * d / (BPS * n) : loan.worth * n / (100n * d);
}
/** Whether the loan is at the goal, or past it, as it was read. */
export const atGoal = (loan: Loan, goal: RestoreGoal): boolean => loan.debt <= carried(loan, goal);

const weighed = (leg: LoanLeg, units: bigint): bigint => up(units * leg.num * leg.weightBps, leg.den * BPS);
/** What the other debts weigh: the whole, minus the least this one can weigh. */
const others = (loan: Loan, leg: LoanLeg): bigint => most(loan.debt - leg.units * leg.num * leg.weightBps / (leg.den * BPS), 0n);

/**
 * The least of one debt to repay for the loan to be at the goal, or null when this debt alone cannot take it there: the others already weigh too much, or it would take all but
 * `dust` of it. A debt is never repaid whole here, because its interest goes on until the transaction lands.
 */
export function repayUnits(loan: Loan, goal: RestoreGoal, debt: LoanLeg, dust: bigint): bigint | null {
  const room = carried(loan, goal) * INTEREST / (INTEREST + 1n) - others(loan, debt);
  if (room < 0n || debt.num <= 0n || debt.weightBps <= 0n) return null;
  const units = most(debt.units - room * debt.den * BPS / (debt.num * debt.weightBps) + ROUNDING, ROUNDING);
  return units <= debt.units - dust ? units : null;
}
/**
 * The least of one collateral to add for the loan to be at the goal, or null when this asset cannot count toward it. For a health factor the protocol first averages the thresholds
 * of all the collateral and drops the fraction, so what the average may lose is added back here: at most one basis point of what the collateral is worth.
 */
export function collateralUnits(loan: Loan, goal: RestoreGoal, deposit: LoanLeg): bigint | null {
  if (deposit.num <= 0n || deposit.weightBps <= 1n) return null;
  const { n, d } = fraction(goal.value), debt = loan.debt + up(loan.debt, INTEREST);
  const value = goal.metric === 'LTV' ? up(debt * 100n * d, n) - loan.worth
    : up(up(debt * n * BPS, d) - loan.worth * (loan.thresholdBps - 1n), deposit.weightBps - 1n);
  return value <= 0n ? ROUNDING : up(value * deposit.den, deposit.num) + ROUNDING;
}
/** Whether the loan keeps FloFi's margin with room to spare. Without it nothing is taken out of the position, not even a deposit that backs no debt. */
export const keepsMargin = (loan: Loan): boolean => loan.debt === 0n || loan.worth * loan.thresholdBps * ROOM.d >= MARGIN * ROOM.n * BPS * loan.debt;
/** The most of one collateral that can be taken out while a debt stays and the loan keeps FloFi's margin; 0 when nothing can. Never more than the deposit. */
export function withdrawUnits(loan: Loan, deposit: LoanLeg): bigint {
  if (loan.debt === 0n) return deposit.units;
  if (!keepsMargin(loan) || deposit.num <= 0n || deposit.weightBps <= 1n) return 0n;
  // (worth − v) × (average threshold − 1) ≥ margin × debt, with the average taken again after the withdrawal.
  const spare = loan.worth * (loan.thresholdBps - 1n) - up(MARGIN * ROOM.n * BPS * loan.debt, ROOM.d);
  if (spare <= 0n) return 0n;
  const units = spare / (deposit.weightBps - 1n) * deposit.den / deposit.num - ROUNDING;
  return units <= 0n ? 0n : units < deposit.units ? units : deposit.units;
}

export const afterRepay = (loan: Loan, debt: LoanLeg, units: bigint): Loan => ({ ...loan, debt: others(loan, debt) + weighed(debt, most(debt.units - units, 0n)) });
/** The loan after `units` of a collateral enter it (or leave it, when negative). */
export function afterCollateral(loan: Loan, deposit: LoanLeg, units: bigint): Loan {
  const value = units < 0n ? -up(-units * deposit.num, deposit.den) : units * deposit.num / deposit.den, worth = loan.worth + value;
  return worth <= 0n ? { worth: 0n, debt: loan.debt, thresholdBps: 0n } : { worth, debt: loan.debt, thresholdBps: (loan.worth * loan.thresholdBps + value * deposit.weightBps) / worth };
}
/** The figure a person reads, cut to four decimals on the careful side: a health factor down, a loan-to-value (in percent) up. Null when the loan has none. */
export function measured(loan: Loan, metric: RestoreGoal['metric']): string | null {
  if (loan.debt <= 0n || loan.worth <= 0n) return null;
  const units = metric === 'HEALTH_FACTOR' ? loan.worth * loan.thresholdBps / loan.debt : up(loan.debt * 1_000_000n, loan.worth);
  const fractionText = (units % BPS).toString().padStart(4, '0').replace(/0+$/, '');
  return `${units / BPS}${fractionText ? `.${fractionText}` : ''}`;
}

// ── What each protocol says of a loan ────────────────────────────────────────────────────────────────────────────────────────────────────
/** An asset of a loan the owner can change. `address`: the token's own, never a symbol. `market`: FloFi's Solana lending market; null on Aave, which has one market per asset. */
export type LoanAsset = { readonly address: string; readonly market: string | null; readonly symbol: string; readonly decimals: number; readonly leg: LoanLeg;
  /** The most the market takes in of it now: null when it states no limit, 0 when it is closed. */ readonly takes: bigint | null;
  /** What can leave the market now: null when it does not say. */ readonly gives: bigint | null };
/** `idle`: deposits that back no debt, which is all of them when `loan.debt` is 0. */
export type LoanView = { readonly loan: Loan; readonly debts: readonly LoanAsset[]; readonly collateral: readonly LoanAsset[]; readonly idle: readonly LoanAsset[] };
export type LoanRead = { readonly ok: true; readonly view: LoanView } | { readonly ok: false; readonly code: 'GUARDIAN_PREPARE_POSITION_UNREADABLE' | 'GUARDIAN_PREPARE_EMODE' };
const UNREADABLE: LoanRead = { ok: false, code: 'GUARDIAN_PREPARE_POSITION_UNREADABLE' };
const loanOf = (loan: Loan, debts: readonly LoanAsset[], collateral: readonly LoanAsset[], idle: readonly LoanAsset[]): LoanRead => ({ ok: true, view: { loan, debts, collateral, idle } });
const base = (text: string | null | undefined): bigint | null => typeof text === 'string' && /^[0-9]{1,78}$/.test(text) ? BigInt(text) : null;
/** A USD text of six decimals as micro-dollars. */
const micro = (text: string | null | undefined): bigint | null => { const match = /^([0-9]{1,30})\.([0-9]{6})$/.exec(text ?? ''); return match ? BigInt(match[1]! + match[2]!) : null; };

/**
 * An Aave V3 account, from the market read of its owner. Anything the read could not say makes the whole answer unreadable: a health factor computed from part of an account is
 * another account's. An E-Mode account has other thresholds than the ones listed, and FloFi's own steps refuse it.
 */
export function aaveLoan(catalog: AaveMarketCatalog): LoanRead {
  const account = catalog.account, worth = base(account?.collateralBase), debt = base(account?.debtBase), thresholdBps = base(account?.liquidationThresholdBps);
  if (!account || worth === null || debt === null || thresholdBps === null) return UNREADABLE;
  if (catalog.unlisted.some(asset => !catalog.unlistedEmpty?.includes(asset))) return UNREADABLE;
  if (account.eMode !== '0') return { ok: false, code: 'GUARDIAN_PREPARE_EMODE' };
  const debts: LoanAsset[] = [], collateral: LoanAsset[] = [], idle: LoanAsset[] = [];
  for (const reserve of catalog.reserves) if (reserve.listed) {
    const supplied = base(reserve.wallet?.supplied), owed = base(reserve.wallet?.debt), price = base(reserve.price);
    if (!reserve.verified || reserve.complete === false || supplied === null || owed === null || price === null) return UNREADABLE;
    if (supplied === 0n && owed === 0n) continue;
    const enabled = reserve.wallet!.collateralEnabled, live = reserve.active && !reserve.paused, den = 10n ** BigInt(reserve.decimals);
    if (price === 0n || supplied > 0n && enabled === null) return UNREADABLE;
    const own = { address: reserve.asset, market: null, symbol: reserve.symbol, decimals: reserve.decimals, gives: live ? base(reserve.availableLiquidity) : 0n };
    // A frozen reserve still takes a repayment.
    if (owed > 0n) debts.push({ ...own, leg: { units: owed, num: price, den, weightBps: BPS }, takes: live ? null : 0n });
    const weightBps = enabled ? BigInt(reserve.liquidationThresholdBps) : 0n;
    if (supplied > 0n) (debt > 0n && weightBps > 0n ? collateral : idle).push({ ...own, leg: { units: supplied, num: price, den, weightBps }, takes: aaveRoom(reserve) });
  }
  return debt > 0n && (!debts.length || thresholdBps === 0n) ? UNREADABLE : loanOf({ worth, debt, thresholdBps }, debts, collateral, idle);
}
/** What an Aave reserve still takes in: its cap is in whole tokens, and 0 means it has none. */
export function aaveRoom(reserve: AaveReserveStatus): bigint | null {
  const cap = base(reserve.supplyCap), supplied = base(reserve.supplied);
  if (!reserve.supply.available || cap === null || supplied === null) return 0n;
  return cap === 0n ? null : most(cap * 10n ** BigInt(reserve.decimals) - supplied, 0n);
}

/** A Kamino obligation, a Jupiter Lend vault position or a Jupiter Lend Earn deposit, from the position and its markets as they were read. */
export function solanaLoan(view: LendingPositionView, markets: readonly SolanaLendingMarketView[]): LoanRead {
  const entries = (list: readonly LendingPositionAmount[]) => list.filter(entry => base(entry.units) !== 0n);
  const held = entries(view.supplied), owed = entries(view.borrowed);
  if (!view.manageable || [...held, ...owed].some(entry => base(entry.units) === null || entry.marketId === null)) return UNREADABLE;
  const marketOf = (entry: LendingPositionAmount) => markets.find(market => market.marketId === entry.marketId && market.protocol === view.ref.protocol) ?? null;
  return view.ref.kind === 'KAMINO_OBLIGATION' ? kaminoLoan(view, held, owed, marketOf) : view.ref.kind === 'JUPITER_VAULT' ? vaultLoan(view, held, owed)
    : loanOf({ worth: 0n, debt: 0n, thresholdBps: 0n }, [], [], held.map(entry => { const market = marketOf(entry);
      return solanaAsset(entry, 0n, 1n, 0n, base(market?.depositCapRemaining), base(market?.availableLiquidity)); }));
}
const solanaAsset = (entry: LendingPositionAmount, num: bigint, den: bigint, weightBps: bigint, takes: bigint | null, gives: bigint | null): LoanAsset =>
  ({ address: entry.mint, market: entry.marketId, symbol: entry.symbol, decimals: entry.decimals, leg: { units: base(entry.units)!, num, den, weightBps }, takes, gives });
type Entries = readonly LendingPositionAmount[];
function kaminoLoan(view: LendingPositionView, held: Entries, owed: Entries, marketOf: (entry: LendingPositionAmount) => SolanaLendingMarketView | null): LoanRead {
  const worth = view.collateralValue?.kind === 'USD' ? micro(view.collateralValue.amount) : null, threshold = view.risk.model === 'KAMINO_LTV' ? view.risk.liquidationLtvBps : null;
  const debts: LoanAsset[] = [], collateral: LoanAsset[] = [], idle: LoanAsset[] = [];
  for (const entry of owed) {
    const market = marketOf(entry), value = micro(entry.valueUsd);
    if (value === null || !market || market.borrowFactorPct === null) return UNREADABLE;
    debts.push(solanaAsset(entry, value, base(entry.units)!, 100n * most(BigInt(market.borrowFactorPct), 100n), market.status === 'ACTIVE' ? null : 0n, base(market.availableLiquidity)));
  }
  for (const entry of held) {
    const market = marketOf(entry), value = micro(entry.valueUsd), weightBps = BigInt(market?.liquidationThresholdBps ?? 0), gives = base(market?.availableLiquidity);
    // Nothing is owed: a deposit is only its amount, whatever Kamino can say of its price now.
    if (!owed.length) { idle.push(solanaAsset(entry, 0n, 1n, 0n, null, gives)); continue; }
    if (value === null || !market) return UNREADABLE;
    // What the market no longer lends against still counts when it leaves, and does not when it enters.
    const takes = market.status === 'ACTIVE' && market.collateralEligible ? base(market.depositCapRemaining) : 0n;
    (weightBps > 0n ? collateral : idle).push(solanaAsset(entry, value, base(entry.units)!, weightBps, takes, gives));
  }
  if (!owed.length) return loanOf({ worth: 0n, debt: 0n, thresholdBps: 0n }, [], [], idle);
  return worth === null || threshold === null ? UNREADABLE
    : loanOf({ worth, debt: debts.reduce((sum, item) => sum + weighed(item.leg, item.leg.units), 0n), thresholdBps: BigInt(threshold) }, debts, collateral, idle);
}
/**
 * One collateral and one debt. FloFi keeps the debt at half of the liquidation threshold and never above what the vault lends, so twice the smaller of the two is the threshold its
 * margin is measured from.
 */
function vaultLoan(view: LendingPositionView, held: Entries, owed: Entries): LoanRead {
  const risk = view.risk.model === 'JUPITER_VAULT_RATIO' ? view.risk : null, [deposit] = held, [debt] = owed;
  const worth = view.collateralValue?.kind === 'TOKEN' ? base(view.collateralValue.units) : null;
  if (!debt) return loanOf({ worth: 0n, debt: 0n, thresholdBps: 0n }, [], [], held.map(entry => solanaAsset(entry, 0n, 1n, 0n, null, null)));
  if (!deposit || held.length > 1 || owed.length > 1 || !worth || !risk || risk.liquidationThresholdBps === null || risk.collateralFactorBps === null) return UNREADABLE;
  const half = BigInt(risk.liquidationThresholdBps) / MARGIN, lends = BigInt(risk.collateralFactorBps), thresholdBps = MARGIN * (half < lends ? half : lends);
  return loanOf({ worth, debt: base(debt.units)!, thresholdBps }, [solanaAsset(debt, 1n, 1n, BPS, null, null)], [solanaAsset(deposit, worth, base(deposit.units)!, thresholdBps, null, null)], []);
}

// ── What can take a loan to its goal ─────────────────────────────────────────────────────────────────────────────────────────────────────
/** What a repayment leaves at least. Aave rounds shares, and a debt that grows by the second cannot be repaid to nothing with an amount fixed now. */
export const REPAY_DUST = 10n;
/** `after`: the loan once `units` are repaid or added, at the figures that were read. */
export type RestoreOption = { readonly item: LoanAsset; readonly units: bigint; readonly after: Loan };
/** Every debt (or collateral) that takes the loan to the goal by itself, with the least of it that does. FloFi does not spread it over several, and does not pick when there are several. */
export function restoreOptions(view: LoanView, kind: 'REPAY' | 'ADD_COLLATERAL', goal: RestoreGoal): readonly RestoreOption[] {
  const repaying = kind === 'REPAY';
  return (repaying ? view.debts : view.collateral).flatMap(item => {
    const amount = repaying ? repayUnits(view.loan, goal, item.leg, REPAY_DUST) : collateralUnits(view.loan, goal, item.leg);
    return amount === null || item.takes !== null && item.takes < amount ? []
      : [{ item, units: amount, after: repaying ? afterRepay(view.loan, item.leg, amount) : afterCollateral(view.loan, item.leg, amount) }];
  });
}
