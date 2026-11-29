// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: the owner-facing projection of one Kamino Lend / Jupiter Lend Review and its run (the execution panel,
 * the Simulate presentation and their tests share it). Presentation only: every figure is the Review's or the reconciled observation's own; nothing
 * is quoted, estimated or recomputed. Risk is protocol-native — Kamino LTV against max LTV and liquidation LTV, a Jupiter Lend vault's debt ratio
 * against its collateral factor and liquidation threshold, nothing for Earn — and never an Aave health factor. A figure FloFi could not read is
 * "—", never zero. Ratios that bound risk round UP (never understated); amounts the owner spends round UP, amounts received round DOWN.
 */
import type { SolanaLendingPositionView, SolanaLendingReview, SolanaLendingSetupAccount, SolanaLendingTokenAmount } from '@defi-workflow-engine/reference-compiler';
import { formatDisplayTokenAmount, type DisplayLanguage, type DisplayRounding } from './token-amount-display';

export type SolanaLendingText = { readonly key: string; readonly params: readonly string[] };
/** One row of the Review: a catalog label and a value already formatted (an amount, a percent, an address, or a catalog word when `translate`). */
export type SolanaLendingRow = { readonly label: string; readonly value: string; readonly translate?: true };
/** One before → after row of the position. */
export type SolanaLendingChange = { readonly label: string; readonly before: string; readonly after: string };
export type SolanaLendingRiskView = {
  readonly model: SolanaLendingReview['risk']['model'];
  /** The protocol's own limits after the operation (max LTV / liquidation LTV, collateral factor / liquidation threshold); empty for Earn. */
  readonly limits: readonly SolanaLendingRow[];
  /** FloFi's 2x margin when it applies (after a borrow, or a withdraw with debt): measured value against FloFi's limit. */
  readonly policy: SolanaLendingText | null;
  /** Earn, or an operation the policy does not apply to: why no risk figure is shown. */
  readonly note: SolanaLendingText | null };
export type SolanaLendingReviewView = {
  readonly protocol: string; readonly market: string; readonly operation: 'Supply' | 'Borrow' | 'Repay' | 'Withdraw';
  readonly summary: readonly SolanaLendingRow[]; readonly position: readonly SolanaLendingChange[]; readonly risk: SolanaLendingRiskView;
  readonly setup: readonly SolanaLendingRow[]; readonly costs: readonly SolanaLendingRow[]; readonly expiresAt: number; readonly mocked: boolean };

export const SOLANA_LENDING_OPERATION_LABELS: Readonly<Record<SolanaLendingReview['operation'], 'Supply' | 'Borrow' | 'Repay' | 'Withdraw'>> =
  Object.freeze({ supply: 'Supply', borrow: 'Borrow', repay: 'Repay', withdraw: 'Withdraw' });
/** One-time accounts a lending transaction may create (each named by what it is, its rent shown once beside the network fee). */
export const SOLANA_LENDING_SETUP_LABELS: Readonly<Record<SolanaLendingSetupAccount['kind'], string>> = Object.freeze({
  ASSOCIATED_TOKEN_ACCOUNT: 'Token account', WRAPPED_SOL_ACCOUNT: 'Temporary wrapped SOL account', USER_METADATA: 'Kamino Lend user account',
  OBLIGATION: 'Kamino Lend position (obligation)', FARM_USER_STATE: 'Kamino Lend rewards account', POSITION: 'Jupiter Lend vault position',
  TICK: 'Jupiter Lend vault tick account', BRANCH: 'Jupiter Lend vault branch account' });
export const SOLANA_LENDING_POSITION_KINDS: Readonly<Record<SolanaLendingReview['position']['kind'], string>> = Object.freeze({
  KAMINO_OBLIGATION: 'Kamino Lend obligation', JUPITER_VAULT_POSITION: 'Jupiter Lend vault position', JUPITER_EARN_SHARES: 'Jupiter Lend Earn shares' });
/** The run's reconciliation verdict in words (the record's own verdict; nothing inferred). */
export const SOLANA_LENDING_VERDICTS: Readonly<Record<string, string>> = Object.freeze({
  PENDING: 'Not reconciled yet', RECONCILED: 'Independently reconciled', DIVERGENT: 'Did not match the Review: kept for review, nothing retried',
  INCONCLUSIVE: 'Not determined yet: FloFi keeps checking, nothing is resent', NOT_EXECUTED: 'Not executed: nothing moved' });
/** What the run's evidence proves, honestly (MOCKED closed replay is never a public execution). */
export const SOLANA_LENDING_EVIDENCE: Readonly<Record<string, string>> = Object.freeze({
  MOCKED: 'MOCKED closed-replay evidence: a test run on a simulated chain, not a public execution.',
  PUBLIC_READ_ONLY: 'Read-only evidence: no executed transaction is claimed.',
  PUBLIC_EXECUTED: 'Owner-signed on Solana mainnet and independently reconciled from finalized chain data.' });

const UNITS = /^(0|[1-9][0-9]{0,77})$/;
/** Basis points as a percent with two decimals (exact: a basis point is 0.01%); null stays "—". */
export const lendingPercent = (bps: number | null | undefined): string => typeof bps === 'number' && Number.isSafeInteger(bps) && bps >= 0 ? `${(bps / 100).toFixed(2)}%` : '—';
export function lendingAmount(units: string | null | undefined, decimals: number, symbol: string | null, language: DisplayLanguage, rounding: DisplayRounding = 'nearest'): string {
  return typeof units === 'string' && UNITS.test(units) ? formatDisplayTokenAmount({ units, decimals }, { rounding, language, symbol: symbol ?? null, unavailable: '—' }) : '—';
}
const token = (value: SolanaLendingTokenAmount, language: DisplayLanguage, rounding: DisplayRounding = 'nearest') => lendingAmount(value.amount, value.decimals, value.symbol, language, rounding);
/** A Kamino obligation's deposits or borrows: each reserve's amount, or "None". */
const holdings = (items: readonly SolanaLendingTokenAmount[], language: DisplayLanguage) => items.length ? items.map(item => token(item, language)).join(' + ') : 'None';
/** Lamports as SOL. A ceiling or a cost rounds UP. */
export const lendingSol = (lamports: string | null | undefined, language: DisplayLanguage, rounding: DisplayRounding = 'up') => lendingAmount(lamports, 9, 'SOL', language, rounding);

/** The position before → after, in the protocol's own terms. */
export function solanaLendingPositionChanges(before: SolanaLendingPositionView, after: SolanaLendingPositionView, language: DisplayLanguage): SolanaLendingChange[] {
  if (before.model === 'KAMINO_OBLIGATION' && after.model === 'KAMINO_OBLIGATION') return [
    { label: 'Deposits', before: holdings(before.deposits, language), after: holdings(after.deposits, language) },
    { label: 'Borrows', before: holdings(before.borrows, language), after: holdings(after.borrows, language) },
    { label: 'LTV', before: lendingPercent(before.ltvBps), after: lendingPercent(after.ltvBps) }];
  if (before.model === 'JUPITER_VAULT' && after.model === 'JUPITER_VAULT') return [
    { label: 'Collateral', before: token(before.collateral, language), after: token(after.collateral, language) },
    { label: 'Debt', before: token(before.debt, language, 'up'), after: token(after.debt, language, 'up') },
    { label: 'Debt ratio', before: lendingPercent(before.debtRatioBps), after: lendingPercent(after.debtRatioBps) }];
  if (before.model === 'JUPITER_EARN' && after.model === 'JUPITER_EARN') return [
    // jlToken shares carry the underlying asset's decimals (verified on chain at Simulate); they are shares, not the asset itself.
    { label: 'Earn shares', before: lendingAmount(before.shares, before.underlying.decimals, null, language), after: lendingAmount(after.shares, after.underlying.decimals, null, language) },
    { label: 'Underlying value', before: token(before.underlying, language), after: token(after.underlying, language) }];
  return [];
}
/** The protocol's limits and FloFi's policy line (`risk.applies`), never an Aave health factor, never "safe". */
export function solanaLendingRisk(review: Pick<SolanaLendingReview, 'risk' | 'after'>): SolanaLendingRiskView {
  const { risk, after } = review;
  const limits: SolanaLendingRow[] = after.model === 'KAMINO_OBLIGATION' ? [{ label: 'Max LTV', value: lendingPercent(after.maxLtvBps) },
      { label: 'Liquidation LTV', value: lendingPercent(after.liquidationLtvBps) }]
    : after.model === 'JUPITER_VAULT' ? [{ label: 'Max LTV (collateral factor)', value: lendingPercent(after.collateralFactorBps) },
      { label: 'Liquidation threshold', value: lendingPercent(after.liquidationThresholdBps) }, { label: 'Liquidation max limit', value: lendingPercent(after.liquidationMaxLimitBps) }]
    : [];
  const measured = risk.model === 'KAMINO_LTV' ? 'LTV' : 'Debt ratio';
  const policy = risk.applies && risk.model !== 'NONE' ? { key: 'FloFi keeps debt at or below half of the liquidation limit: {0} {1} · FloFi limit {2} · liquidation {3}',
    params: [measured, lendingPercent(risk.measuredBps), lendingPercent(risk.limitBps), lendingPercent(risk.liquidationBps)] } : null;
  const note = after.model === 'JUPITER_EARN' ? { key: 'Jupiter Lend Earn holds no debt and backs no loan, so it has no liquidation limit to show.', params: [] }
    : policy ? null : { key: 'This operation adds no debt; the protocol re-checks its own limits on chain.', params: [] };
  return { model: risk.model, limits, policy, note };
}
/** The whole Review as the owner reads it before authorizing. */
export function solanaLendingReviewView(review: SolanaLendingReview, provenance: string, language: DisplayLanguage): SolanaLendingReviewView {
  const operation = SOLANA_LENDING_OPERATION_LABELS[review.operation], decimals = review.asset.decimals, symbol = review.asset.symbol;
  const amount = (units: string, rounding: DisplayRounding) => lendingAmount(units, decimals, symbol, language, rounding);
  const full = review.mode === 'FULL';
  const summary: SolanaLendingRow[] = [{ label: 'Operation', value: operation, translate: true }, { label: 'Protocol', value: review.providerLabel },
    { label: 'Market', value: review.marketLabel },
    // A FULL repay's amount is the owner's spending ceiling. A FULL withdraw takes everything: what Simulate measured is the amount expected back,
    // and the authored amount is the floor the owner receives at least (`minimumReceive`, below).
    full && review.operation === 'repay' ? { label: 'Repay all, at most', value: amount(review.amount, 'up') }
      : full && review.operation === 'withdraw' ? { label: 'Withdraw all, expected', value: amount(UNITS.test(review.simulatedAmount) ? review.simulatedAmount : review.amount, 'down') }
      : { label: 'Amount', value: amount(review.amount, review.operation === 'supply' || review.operation === 'repay' ? 'up' : 'down') }];
  if (UNITS.test(review.maximumSpend) && review.maximumSpend !== '0') summary.push({ label: 'Spends at most', value: amount(review.maximumSpend, 'up') });
  if (UNITS.test(review.minimumReceive) && review.minimumReceive !== '0') summary.push({ label: 'Receives at least', value: amount(review.minimumReceive, 'down') });
  summary.push({ label: 'Position', value: SOLANA_LENDING_POSITION_KINDS[review.position.kind], translate: true },
    { label: review.position.created ? 'New position (created by this transaction)' : 'Existing position', value: review.position.address ?? '—' });
  const setup: SolanaLendingRow[] = review.setup.map(account => ({ label: SOLANA_LENDING_SETUP_LABELS[account.kind] ?? 'Account', value: account.address }));
  const costs: SolanaLendingRow[] = [{ label: 'Estimated network fee', value: lendingSol(review.estimatedFeeLamports, language, 'up') },
    { label: 'Network fee and account rent, at most', value: lendingSol(review.maximumNetworkCostLamports, language, 'up') }];
  if (UNITS.test(review.accountCreationLamports) && review.accountCreationLamports !== '0')
    costs.push({ label: 'One-time account rent', value: lendingSol(review.accountCreationLamports, language, 'up') });
  return { protocol: review.providerLabel, market: review.marketLabel, operation, summary, position: solanaLendingPositionChanges(review.before, review.after, language),
    risk: solanaLendingRisk(review), setup, costs, expiresAt: Date.parse(review.expiresAt), mocked: provenance === 'MOCKED' };
}

/**
 * A refused Repay all whose ceiling FloFi could name from the owner's current debt: the refusal with the ceiling to authorize (rounded up), or null.
 * The ceiling is FloFi's proposed one (`solanaLendingFullRepayCeiling`: the debt plus twice the protocol's minimum headroom), shown as the most the
 * owner would authorize; nothing is prepared until the owner changes the step and simulates again.
 */
export function solanaLendingRequiredCeilingText(code: string | null | undefined, required: { readonly code: string; readonly units: string; readonly decimals: number;
  readonly symbol: string } | null | undefined, language: DisplayLanguage): SolanaLendingText | null {
  if (!code || !required || required.code !== code || !/_REPAY_CEILING_(?:INSUFFICIENT|BELOW_DEBT)$/.test(code)) return null;
  const value = lendingAmount(required.units, required.decimals, required.symbol, language, 'up');
  return value === '—' ? null : { key: 'The most you authorized for Repay all does not cover your debt plus the interest that can accrue before the transaction lands, so nothing was sent. Raise the maximum to repay to at least {0}, then simulate again.',
    params: [value] };
}

/** The reconciled observation fields the panel reads (the reconciler's observation is a structural superset of the run's stored record). */
export type SolanaLendingObservedFacts = { readonly verdict?: string; readonly signature?: string | null; readonly slot?: number | null; readonly explorer?: string | null;
  readonly assetMoved?: string | null; readonly feeLamports?: string | null; readonly positionEffect?: string | null;
  readonly repayOutcome?: 'FULLY_REPAID' | 'RESIDUAL_DEBT' | 'PARTIAL' | 'NOT_CONFIRMED' | null; readonly residualDebt?: string | null };
/**
 * A repay's outcome, only as the reconciled observation proves it: "Repaid in full" ONLY for `FULLY_REPAID` (a FULL repay whose position read
 * shows no debt left); residual debt is named with its amount; a repayment without that read says so. Never inferred from mode FULL. Null for
 * anything that is not a reconciled repay.
 */
export function solanaLendingRepayOutcome(review: Pick<SolanaLendingReview, 'operation' | 'asset'>, observation: SolanaLendingObservedFacts | null | undefined,
  language: DisplayLanguage): SolanaLendingText | null {
  if (review.operation !== 'repay' || observation?.verdict !== 'RECONCILED') return null;
  if (observation.repayOutcome === 'FULLY_REPAID') return { key: 'Repaid in full', params: [] };
  if (observation.repayOutcome === 'RESIDUAL_DEBT')
    return { key: 'Not fully repaid: {0} {1} still owed', params: [lendingAmount(observation.residualDebt, review.asset.decimals, null, language, 'up'), review.asset.symbol] };
  if (observation.repayOutcome === 'NOT_CONFIRMED') return { key: 'Repayment confirmed; remaining debt not yet confirmed', params: [] };
  return null;
}
/** What the reconciled operation moved for the owner, in the Review's asset (supply / repay spent; borrow / withdraw received). */
export function solanaLendingMoved(review: Pick<SolanaLendingReview, 'operation' | 'asset'>, observation: SolanaLendingObservedFacts | null | undefined,
  language: DisplayLanguage): SolanaLendingText | null {
  if (observation?.verdict !== 'RECONCILED' || typeof observation.assetMoved !== 'string' || !UNITS.test(observation.assetMoved)) return null;
  const value = lendingAmount(observation.assetMoved, review.asset.decimals, review.asset.symbol, language);
  return review.operation === 'supply' || review.operation === 'repay' ? { key: 'Your wallet spent {0}', params: [value] } : { key: 'Your wallet received {0}', params: [value] };
}
