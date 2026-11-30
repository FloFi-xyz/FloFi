// SPDX-License-Identifier: AGPL-3.0-only
'use client';
/**
 * BUILD AAVE-V3-EXPANSION-001: the live state of the Aave reserve chosen in a lending form — whether it can be used now (and why not), the
 * owner's wallet, supplied and debt balances, collateral eligibility, informational variable APY and the account's borrowing capacity and
 * health factor. Read from the market by the server (`supplyReserves`), never a quote or a mocked value; when it cannot be read nothing is
 * claimed and Simulate still checks everything on chain.
 */
import { useEffect, useState } from 'react';
import { AAVE_V3_MARKETS } from '@defi-workflow-engine/action-registry';
import type { AaveMarketCatalog, AaveReserveReason, AaveReserveStatus } from '@defi-workflow-engine/reference-compiler';
import { useLocale } from '../i18n/locale';
import { readAaveReserves, useAaveReadGeneration, type ReserveRead } from '../state/aave-reserve-reads';
import { formatLendingAmount, lendingSelectable } from '../domain/supply-authoring';
import { displayTokenAmount, type DisplayLanguage } from '../domain/token-amount-display';
import { SOLANA_CARD_MARKET_NOTE_TEXT, type SolanaCardMarketEntry } from '../domain/lending-card-catalog';
import { lendingPercentText } from '../domain/solana-lending-review';

export type LendingKind = 'supply' | 'borrow' | 'repay' | 'withdraw';
export const RESERVE_REASON_TEXT: Readonly<Record<AaveReserveReason, string>> = Object.freeze({
  RESERVE_INACTIVE: 'This reserve is not active.', RESERVE_PAUSED: 'This reserve is paused.',
  RESERVE_FROZEN: 'This reserve is frozen: new Supply and Borrow are closed; Repay and Withdraw stay open.',
  SUPPLY_CAP_REACHED: 'This reserve has reached its supply cap.', BORROWING_DISABLED: 'Borrowing is disabled for this reserve.',
  BORROW_CAP_REACHED: 'This reserve has reached its borrow cap.', NO_LIQUIDITY: 'No liquidity is available to borrow from this reserve.',
  ORACLE_UNAVAILABLE: 'The price oracle did not answer for this reserve.', ISOLATED_RESERVE_UNSUPPORTED: 'Flofi does not borrow isolated reserves yet.',
  RESERVE_IDENTITY_MISMATCH: 'This reserve does not match its verified registration.', NOT_LISTED_ON_CHAIN: 'This reserve is not listed by the market.',
  ACCOUNT_EMODE_UNSUPPORTED: 'Your Aave account uses E-Mode, which Flofi does not support yet.',
  ACCOUNT_STATE_UNKNOWN: 'Your Aave account state could not be read right now; Simulate checks it on chain.',
});
/** The live catalog of the market serving `network` (null for a network without a mainnet Aave market). */
export function useAaveReserves(network: string, account: string | null, enabled = true): { readonly catalog: AaveMarketCatalog | null; readonly failed: boolean; readonly loading: boolean; readonly code: string | null; retry(): void } | null {
  const market = AAVE_V3_MARKETS.find(item => item.network === network), key = `${market?.chain ?? ''}|${account ?? ''}`;
  const [state, setState] = useState<{ key: string; round: string } & ReserveRead | null>(null);
  const [attempt, setAttempt] = useState(0);
  // A forgotten read (the owner's own transaction executed) is read again by every mounted reader.
  const generation = useAaveReadGeneration(), round = `${attempt}:${generation}`;
  useEffect(() => {
    if (!market || !enabled) return;
    let live = true;
    readAaveReserves(market.chain, account, attempt > 0).then(result => { if (live) setState({ key, round, ...result }); });
    return () => { live = false; };
  }, [market, account, key, enabled, attempt, round]);
  if (!market) return null;
  const current = state?.key === key && state.round === round ? state : null;
  return { catalog: current?.catalog ?? null, failed: current?.failed ?? false, loading: !current, code: current?.code ?? null, retry: () => setAttempt(value => value + 1) };
}
/** The reason a reserve cannot be used for `kind` now (Repay and Withdraw stay open on a frozen reserve), or null. */
export function reserveBlocker(status: AaveReserveStatus | undefined, kind: LendingKind): AaveReserveReason | null {
  if (!status) return null;
  if (kind === 'supply') return status.supply.reason;
  if (kind === 'borrow') return status.borrow.reason;
  if (!status.listed) return 'NOT_LISTED_ON_CHAIN';
  if (!status.verified) return 'RESERVE_IDENTITY_MISMATCH';
  if (!status.active) return 'RESERVE_INACTIVE';
  return status.paused ? 'RESERVE_PAUSED' : null;
}
const usd = (base: string) => { const value = BigInt(base); return `$${(value / 100_000_000n).toLocaleString('en-US')}.${(value % 100_000_000n).toString().padStart(8, '0').slice(0, 2)}`; };
const health = (value: string) => BigInt(value) >= (1n << 255n) ? '∞' : `${BigInt(value) / 10n ** 18n}.${(BigInt(value) % 10n ** 18n).toString().padStart(18, '0').slice(0, 2)}`;
/**
 * The live status of the registry reserve labelled `symbol`, matched by its address (a server on another snapshot never lends its status). A
 * reserve whose reads failed has no live facts (`null`): its zero defaults are never shown as market values.
 */
function liveStatus(live: ReturnType<typeof useAaveReserves>, symbol: string): AaveReserveStatus | null {
  const catalog = live?.catalog, profile = catalog && AAVE_V3_MARKETS.find(market => market.chain === catalog.chain)?.reserves.find(reserve => reserve.symbol === symbol);
  const status = profile ? catalog.reserves.find(reserve => reserve.asset === profile.asset && reserve.symbol === profile.symbol) : undefined;
  return status && status.complete !== false ? status : null;
}
export function LendingReserveStatus({ live, asset, kind }: { readonly live: ReturnType<typeof useAaveReserves>; readonly asset: string; readonly kind: LendingKind }) {
  const { t: tr } = useLocale();
  if (!live) return null;
  const matched = live.loading ? null : liveStatus(live, asset), blocker = matched ? reserveBlocker(matched, kind) : null;
  // An unlisted or unverified reserve shows only why it cannot be used, none of its figures.
  const status = matched && matched.listed && matched.verified ? matched : null;
  const note = blocker === 'ACCOUNT_STATE_UNKNOWN', amount = (value: string) => `${formatLendingAmount(value, status!.decimals)} ${status!.symbol}`, account = live.catalog?.account;
  // One status region for every state (screen readers announce its updates); a blocker is a separate alert beside it.
  return <>
    <div className="reserve-status" role="status" data-reserve={status?.asset ?? ''} data-available={status ? blocker && !note ? 'false' : 'true' : 'unknown'} data-provenance={live.catalog?.provenance ?? 'UNKNOWN'}>
      {live.loading ? <p>{tr('Reading the live Aave reserve…')}</p> : !status ? <p>{tr('Live reserve status is unavailable right now; Simulate checks it on chain.')}</p> : <>
    {live.catalog?.provenance === 'MOCKED' && <p>{tr('Test fixture data (MOCKED): not a live market read.')}</p>}
    {note && <p>{tr(RESERVE_REASON_TEXT.ACCOUNT_STATE_UNKNOWN)}</p>}
    {status.wallet && <p>{tr('Wallet: {0} · Supplied: {1} · Debt: {2}', amount(status.wallet.balance), amount(status.wallet.supplied), amount(status.wallet.debt))}</p>}
    {(kind === 'supply' || kind === 'withdraw') && <p>{tr(status.collateralEligible ? 'Can be used as collateral (LTV {0}%).' : 'Not usable as collateral.', String(status.ltvBps / 100))}</p>}
    <p>{tr(kind === 'borrow' || kind === 'repay' ? 'Variable borrow APY {0}% (informational, changes with the market).' : 'Variable supply APY {0}% (informational, changes with the market).',
      String(kind === 'borrow' || kind === 'repay' ? status.borrowApyPercent : status.supplyApyPercent))}</p>
    {account && (kind === 'borrow' || kind === 'withdraw' || kind === 'repay') && <p>{tr('Borrowing capacity {0} · Health factor {1}', usd(account.availableBorrowBase), health(account.healthFactor))}</p>}
      </>}
    </div>
    {blocker && !note && <p className="reserve-status-alert" role="alert">{tr(RESERVE_REASON_TEXT[blocker])}</p>}
  </>;
}
/** A reserve option label: its symbol, and why it cannot be used now. */
export function reserveOptionLabel(reserve: { readonly symbol: string; readonly asset: string }, live: ReturnType<typeof useAaveReserves>, kind: LendingKind, tr: (value: string) => string,
  network: string): { readonly label: string; readonly disabled: boolean } {
  const symbol = reserve.symbol;
  if (!lendingSelectable(network, reserve)) return { label: `${symbol} — ${tr('name conflicts with the token list')}`, disabled: true };
  const status = liveStatus(live, symbol), blocker = status ? reserveBlocker(status, kind) : null;
  // An unknown account state is a note (Simulate checks it on chain), never a reason to refuse the option.
  return blocker && blocker !== 'ACCOUNT_STATE_UNKNOWN' ? { label: `${symbol} — ${tr(UNAVAILABLE_SHORT[blocker])}`, disabled: true } : { label: symbol, disabled: false };
}
const UNAVAILABLE_SHORT: Readonly<Record<AaveReserveReason, string>> = Object.freeze({
  RESERVE_INACTIVE: 'inactive', RESERVE_PAUSED: 'paused', RESERVE_FROZEN: 'frozen', SUPPLY_CAP_REACHED: 'supply cap reached', BORROWING_DISABLED: 'borrowing disabled',
  BORROW_CAP_REACHED: 'borrow cap reached', NO_LIQUIDITY: 'no liquidity', ORACLE_UNAVAILABLE: 'no oracle price', ISOLATED_RESERVE_UNSUPPORTED: 'isolated',
  RESERVE_IDENTITY_MISMATCH: 'unverified', NOT_LISTED_ON_CHAIN: 'not listed', ACCOUNT_EMODE_UNSUPPORTED: 'E-Mode account', ACCOUNT_STATE_UNKNOWN: 'account state unknown',
});

// ---------------------------------------------------------------------------------------------- BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001
/** Basis points as a percentage with two decimals in the reader's separators ("5.20%" / "5,20%"), sign kept; null stays unavailable (never 0%). */
export function solanaLendingPercent(value: number | null, language: DisplayLanguage = 'EN'): string | null {
  return value === null || !Number.isFinite(value) ? null : lendingPercentText(value, language);
}
/** A market read older than this is labelled stale (the comparison's own threshold: such a market is never ranked). */
export const SOLANA_LENDING_FACTS_STALE_MS = 120_000;
/** Whether a market read at `observedAt` is older than the stale threshold at `now` (an absent or unreadable time is not claimed either way). */
export function solanaLendingFactsStale(observedAt: string | null, now: number): boolean {
  const at = observedAt ? Date.parse(observedAt) : Number.NaN;
  return Number.isFinite(at) && now - at > SOLANA_LENDING_FACTS_STALE_MS;
}
/** The read time in UTC minutes ("2026-11-29 12:00 UTC"), or null when absent or unreadable. */
export function solanaLendingObservedAt(value: string | null): string | null {
  if (!value) return null;
  const time = new Date(value);
  return Number.isNaN(time.getTime()) ? null : `${time.toISOString().slice(0, 16).replace('T', ' ')} UTC`;
}
/** The read time as the compact panel shows it ("12:00" UTC), or null when absent or unreadable (never a made-up time). */
export function solanaLendingObservedClock(value: string | null): string | null {
  if (!value) return null;
  const time = new Date(value);
  return Number.isNaN(time.getTime()) ? null : time.toISOString().slice(11, 16);
}
/** One compact metric row: a short label, its aligned value and, where the figure needs it, its qualification as an accessible hint. */
function Metric({ label, value, hint, ...data }: { readonly label: string; readonly value: string; readonly hint?: string | undefined } & Record<`data-${string}`, string | undefined>) {
  return <div {...data}>
    <dt>{hint ? <span className="solana-lending-metric-hint" title={hint}>{label}<span className="sr-only"> ({hint})</span></span> : label}</dt>
    <dd>{value}</dd>
  </div>;
}
/**
 * The protocol-native facts of one Kamino Lend / Jupiter Lend market for a card's action, as compact metric rows: the base APR read on chain, the
 * APY derived from it (labelled as an estimate, its derivation in the hint: never a protocol figure or a promise), incentives separately,
 * utilization, the liquidity that bounds the action in its own asset, the collateral parameters (an Earn deposit is never collateral) and when the
 * market was read. An unread fact says "Unavailable" — never 0 — and MOCKED data is labelled. Never a health factor: risk is checked in the
 * protocol's own terms at Simulate and shown at Review. The read's slot and exact instant stay on the element (`data-slot`, `dateTime`), not in
 * the visible text; a read past the stale threshold is marked outdated, and the refresh repeats the protocol read (Simulate reads it again anyway).
 */
export function SolanaLendingMarketFacts({ entry, onRefresh }: { readonly entry: SolanaCardMarketEntry;
  /** Reads the protocol's markets again; absent where the caller has no read to repeat. */ readonly onRefresh?: (() => void) | undefined }) {
  const { t: tr, language } = useLocale();
  const lang: DisplayLanguage = language === 'PT' ? 'PT' : 'EN';
  const unavailable = tr('Unavailable');
  const percent = (bps: number | null) => solanaLendingPercent(bps, lang);
  const amount = (units: string | null, decimals: number, symbol: string) => {
    const shown = units === null ? null : displayTokenAmount({ units, decimals }, { rounding: 'down', language: lang })?.value;
    return shown ? `${shown} ${symbol}` : unavailable;
  };
  // A facts panel left open keeps aging: the read is labelled stale past the comparison's threshold (checked every 15 s).
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { const timer = setInterval(() => setNow(Date.now()), 15_000); return () => clearInterval(timer); }, []);
  const stale = solanaLendingFactsStale(entry.observedAt, now);
  const apr = percent(entry.aprBps), apy = percent(entry.apyBps), clock = entry.live ? solanaLendingObservedClock(entry.observedAt) : null;
  // "Read on chain" only for a rate that was read: an unread one is plainly unavailable.
  const rateHint = apr === null ? undefined : entry.incentives === 'NOT_INCLUDED' ? tr('Base rate read on chain, variable. Protocol incentives are not included.')
    : tr('Base rate read on chain, variable.');
  // Kamino Lend's reserve limits are LTVs (as its Review and the Dashboard name them); a Jupiter Lend vault's is a liquidation threshold.
  const liquidation = entry.product === 'KAMINO_RESERVE' ? 'Liquidation LTV' : 'Liquidation threshold';
  return <div className="reserve-status solana-lending-facts" role="status" data-market={entry.marketId} data-live={entry.live || undefined} data-provenance={entry.provenance ?? 'UNKNOWN'}
    data-stale={stale || undefined} data-slot={entry.slot ?? undefined}>
    {entry.provenance === 'MOCKED' && <p>{tr('Test fixture data (MOCKED): not a live market read.')}</p>}
    {!entry.live && <p>{tr('Live market data is unavailable right now: nothing is shown as zero. Simulate reads this market on chain.')}</p>}
    <dl className="solana-lending-metrics">
      <Metric label={tr(entry.rate === 'BORROW' ? 'Borrow APR' : 'Supply APR')} value={apr ?? unavailable} hint={rateHint} data-metric="apr"/>
      {apy && <Metric label={tr('Est. APY')} value={apy} hint={tr('Derived from the APR: not a protocol figure, not a promise.')} data-metric="apy"/>}
      {entry.incentives === 'INCLUDED_SEPARATELY' && <Metric label={tr('Rewards APR')} value={percent(entry.rewardsAprBps) ?? unavailable}
        hint={tr('Shown separately: not included in the rate above.')} data-metric="rewards"/>}
      {entry.live && <Metric label={tr('Utilization')} value={percent(entry.utilizationBps) ?? unavailable} data-metric="utilization"/>}
      {/* A remaining deposit cap is read as null both when uncapped and when unread: it is shown only when it was read as a number. */}
      {entry.liquidity && entry.live && (entry.liquidity.kind === 'AVAILABLE' || entry.liquidity.units !== null) && <Metric
        label={tr(entry.liquidity.kind === 'DEPOSIT_CAP' ? 'Remaining deposit cap' : 'Available liquidity')}
        value={amount(entry.liquidity.units, entry.liquidity.decimals, entry.liquidity.symbol)} data-metric="liquidity"/>}
      {entry.live && entry.borrowCap && <Metric label={tr('Remaining borrow cap')} value={amount(entry.borrowCap.units, entry.borrowCap.decimals, entry.borrowCap.symbol)}
        data-metric="borrow-cap"/>}
      {entry.product === 'JUPITER_EARN' ? <Metric label={tr('Collateral')} value={tr('No (Earn deposit)')} hint={tr('A Jupiter Lend Earn deposit cannot back a loan.')}
        data-metric="collateral"/>
        : entry.collateral && <>
          <Metric label={tr('Max LTV')} value={percent(entry.collateral.maxLtvBps) ?? unavailable} data-metric="max-ltv"/>
          <Metric label={tr(liquidation)} value={percent(entry.collateral.liquidationThresholdBps) ?? unavailable} data-metric="liquidation"/>
        </>}
      {entry.product === 'JUPITER_VAULT' && entry.pair && <Metric label={tr('Isolated vault')} value={tr('{0} collateral · {1} debt', entry.pair[0], entry.pair[1])} data-metric="vault"/>}
    </dl>
    {entry.notes.map(note => <p key={note} data-market-note={note}>{tr(SOLANA_CARD_MARKET_NOTE_TEXT[note])}</p>)}
    {(clock || stale || onRefresh) && <p className="solana-lending-freshness">
      {clock && <time dateTime={entry.observedAt!}>{tr('Updated at {0} UTC', clock)}</time>}
      {stale && <span className="solana-lending-stale" data-market-stale>{tr('Outdated values')}</span>}
      {onRefresh && <button type="button" className="lending-card-picker-retry" onClick={onRefresh}>{tr('Refresh values')}</button>}
    </p>}
  </div>;
}
