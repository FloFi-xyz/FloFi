// SPDX-License-Identifier: AGPL-3.0-only
'use client';
/**
 * BUILD-FLOFI-PHANTOM-STRATEGY-MONITORING-001 (P02): how the person's strategies did, on the surfaces that exist: a panel of rows on the Agents page, one line on the Portfolio, and the same rows in the
 * chat's card. Presentation only: every figure is of `domain/strategy-performance.ts`, and what it does not give is said, never drawn as zero.
 */
import { useEffect, useId, useRef, useState, type PointerEvent, type ReactNode } from 'react';
import type { Language as Locale } from '../i18n/language';
import { useLocale } from '../i18n/locale';
import { ERROR_TEXT } from '../automations/explain';
import { accountProblem } from '../domain/account-action-text';
import { signedCents } from '../domain/portfolio-intelligence';
import { DAY_MS } from '../domain/price-series';
import { inCents, together, type CostLine, type NotMeasured, type OccurrenceStatus, type PerformancePoint } from '../domain/strategy-performance';
import type { OwnedPerformance, StrategiesView } from '../server/strategy-performance';
import type { Strategies } from '../state/strategies';
import { money as written } from './portfolio-overview';
import { routePath } from './paths';
import { Waiting } from './waiting';
import page from './page.module.css';
import styles from './strategies.module.css';

type Say = ReturnType<typeof useLocale>['t'];
const words = (language: Locale) => language === 'PT' ? 'PT' as const : 'EN' as const, intl = (language: Locale) => language === 'PT' ? 'pt-BR' : 'en';
/** Every figure is exact where it is worked out, and drawn to the cent. */
const money = (usd: string, language: 'EN' | 'PT') => written(inCents(usd), language), cents = (usd: string): bigint => signedCents(inCents(usd)) ?? 0n;
/** A result says its side with a sign, and in colour only beside it. */
export const signedMoney = (usd: string, language: Locale): string => `${cents(usd) > 0n ? '+' : ''}${money(usd, words(language))}`;
export const signedPercent = (percent: string, language: Locale): string => `${new Intl.NumberFormat(intl(language), { minimumFractionDigits: 2, maximumFractionDigits: 2, signDisplay: 'exceptZero' }).format(Number(percent)).replace('-', '−')}%`;
const tone = (value: string): 'up' | 'down' | undefined => cents(value) > 0n ? 'up' : cents(value) < 0n ? 'down' : undefined;
const shortDate = (iso: string, language: Locale) => new Intl.DateTimeFormat(intl(language), { dateStyle: 'medium', timeZone: 'UTC' }).format(new Date(iso));
/** At six significant digits at most: the exact units are in each execution's receipt. */
const quantity = (amount: string, language: Locale) => new Intl.NumberFormat(intl(language), { maximumSignificantDigits: 6 }).format(Number(amount));

const COUNTED: Readonly<Record<OccurrenceStatus, string>> = { COMPLETED: 'Completed: {0}', PENDING: 'Pending: {0}', PARTIAL: 'In part: {0}', FAILED: 'Failed: {0}', CANCELLED: 'Cancelled: {0}', MISSED: 'Not carried out: {0}' };
const REASONS: Readonly<Record<NotMeasured, string>> = { OPERATION: 'Not measured: {0} (payments, loans or liquidity).', RECORD: 'Not measured: {0} (amounts their records do not prove).', SHARED: 'Not measured: {0} (also of another strategy).' };
const counted = ({ counts }: OwnedPerformance, t: Say): string => (Object.keys(COUNTED) as OccurrenceStatus[]).filter(status => counts[status]).map(status => t(COUNTED[status], counts[status])).join(' · ');
/** It holds something it deposited, whose interest nobody states here: what it lost in fees is known, and what it earned is not. */
const deposits = (item: OwnedPerformance): boolean => item.figures?.holdings.some(({ deposited }) => deposited) ?? false;
/** The side of a result, where it is the whole of it. */
const toneOf = (item: OwnedPerformance, value: string): 'up' | 'down' | undefined => deposits(item) ? undefined : tone(value);
/** What is missing from a strategy's figures, each thing once. */
const gapsOf = (item: OwnedPerformance, t: Say, language: Locale): readonly string[] => [...deposits(item) ? [t('Interest is not counted.')] : [], ...item.figures?.costs.networkUnknown ? [t('Executions without their network fee: {0}.', item.figures.costs.networkUnknown)] : [],
  ...item.figures?.value?.before.length ? [t('The net result is before {0} of network fees, without a price.', item.figures.value.before.map(({ symbol, amount }) => `${quantity(amount, language)} ${symbol}`).join(' + '))] : [],
  ...(Object.keys(REASONS) as NotMeasured[]).filter(reason => item.notMeasured[reason]).map(reason => t(REASONS[reason], item.notMeasured[reason]!)), ...item.truncated ? [t('Older executions are not included.')] : []];
/** Why there is no result, in one sentence. Null: there is one. */
function without(item: OwnedPerformance, t: Say, language: Locale): string | null {
  if (item.status === 'NONE') return t('Nothing carried out yet.');
  if (item.status === 'NOT_MEASURED') return t('Carried out, without a result FloFi can measure.');
  if (item.status === 'NO_PRICE') return t('No {0} price for {1}, so no result in dollars.', item.missingPrice!.symbol, shortDate(item.missingPrice!.date, language));
  return item.figures?.value ? null : t('No recent price, so no current value.');
}

/** What the strategy was worth at each daily close, beside what had been put in. A day without a close stays open. The day under the pointer is read below it. */
function Evolution({ points, language }: { readonly points: readonly PerformancePoint[]; readonly language: Locale }) {
  const { t } = useLocale(), [at, setAt] = useState<number | null>(null);
  if (points.length < 2) return null;
  const days = points.map(point => Date.parse(point.date) / DAY_MS), from = days[0]!, width = days.at(-1)! - from, both = points.flatMap(point => [Number(point.valueUsd), Number(point.investedUsd)]), high = Math.max(...both);
  // Never less than a twentieth of what is drawn: the cost of a bridge is not a collapse.
  const span = Math.max(high - Math.min(...both), high * 0.05) || 1, low = high - span;
  const x = (i: number) => (days[i]! - from) / width * 300, path = (of: (point: PerformancePoint) => string) => points.map((point, i) => { const apart = !i || days[i]! - days[i - 1]! > 1, alone = apart && (i === points.length - 1 || days[i + 1]! - days[i]! > 1); return `${apart ? 'M' : 'L'}${x(i).toFixed(2)},${(76 - (Number(of(point)) - low) / span * 72).toFixed(2)}${alone ? 'h0.01' : ''}`; }).join('');
  const first = points[0]!, last = points.at(-1)!, shown = at === null ? undefined : points[at], says = (point: PerformancePoint) => `${shortDate(point.date, language)}: ${money(point.valueUsd, words(language))}`;
  const follow = (event: PointerEvent<SVGSVGElement>) => { const box = event.currentTarget.getBoundingClientRect(), day = from + (event.clientX - box.left) / box.width * width; setAt(days.reduce((best, own, i) => Math.abs(own - day) < Math.abs(days[best]! - day) ? i : best, 0)); };
  return <div className={styles.evolution}>
    <svg className={styles.chart} viewBox="0 0 300 80" preserveAspectRatio="none" role="img" aria-label={`${t('Value')}: ${says(first)} → ${says(last)}`} onPointerMove={follow} onPointerDown={follow} onPointerLeave={() => setAt(null)}>
      <path className={styles.put} d={path(point => point.investedUsd)} vectorEffect="non-scaling-stroke"/><path className={styles.worth} d={path(point => point.valueUsd)} vectorEffect="non-scaling-stroke"/>
      {shown && <path className={styles.cursor} d={`M${x(at!).toFixed(2)},0V80`} vectorEffect="non-scaling-stroke"/>}</svg>
    <div className={styles.axis} aria-hidden="true"><span>{shortDate(first.date, language)}</span><span>{shortDate(last.date, language)}</span></div>
    <div className={styles.legend} aria-hidden="true">{shown && <span>{shortDate(shown.date, language)}</span>}<span data-series="worth">{t('Value')}{shown && ` ${money(shown.valueUsd, words(language))}`}</span><span data-series="put">{t('Put in')}{shown && ` ${money(shown.investedUsd, words(language))}`}</span></div>
  </div>;
}

/** One strategy's figures, each with the word that says what it is. Only what is known has a row. */
function Figures({ item, language }: { readonly item: OwnedPerformance; readonly language: Locale }) {
  const { t } = useLocale(), { figures, benchmark, simulation } = item, usd = (value: string) => money(value, words(language)), runs = counted(item, t), gaps = gapsOf(item, t, language);
  const row = (label: string, value: ReactNode, note?: ReactNode, side?: 'up' | 'down') => <div key={label} className={styles.figure}><dt>{t(label)}</dt><dd><span data-tone={side}>{value}</span>{note && <small>{note}</small>}</dd></div>;
  // A fee below a cent is a fee: it is not drawn as none.
  const paid = (dollars: string) => cents(dollars) === 0n && Number(dollars) > 0 ? `< ${usd('0.01')}` : usd(dollars);
  const cost = ({ usd: dollars, unpriced }: CostLine) => [...Number(dollars) > 0 || !unpriced.length ? [paid(dollars)] : [], ...unpriced.map(({ symbol, amount }) => `${quantity(amount, language)} ${symbol}`)].join(' + ');
  const value = figures?.value ?? null, costs = figures?.costs, quote = costs?.quoteUsd ? cents(costs.quoteUsd) : null;
  return <div className={styles.details}>
    {figures && <><Evolution points={figures.history} language={language}/><dl className={styles.figures}>
      {row('Put in', usd(figures.investedUsd), t('Since {0}', shortDate(figures.from, language)))}
      {value && row('Worth now', usd(value.usd), value.close && t('Close of {0}', shortDate(value.close, language)))}
      {row('Counted assets', figures.holdings.map(({ symbol, amount }) => `${quantity(amount, language)} ${symbol}`).join(' + ') || '—', undefined)}
      {value && row('Unrealized result', signedMoney(value.unrealizedUsd, language), undefined, toneOf(item, value.unrealizedUsd))}
      {row('Realized result', signedMoney(figures.realizedUsd, language), undefined, tone(figures.realizedUsd))}
      {value?.weightedPercent && row('Return for the time invested', signedPercent(value.weightedPercent, language))}
      {costs && row('Network fees', costs.networkUnknown > 0 && Number(costs.network.usd) === 0 && !costs.network.unpriced.length ? t('Not recorded') : cost(costs.network))}
      {costs?.platform && row('FloFi fee', cost(costs.platform))}
      {costs?.bridgeUsd && row('Bridge cost', paid(costs.bridgeUsd))}
      {costs?.quoteUsd && quote !== null && row('Against the quotes', quote === 0n ? usd('0') : t(quote > 0n ? '{0} less' : '{0} more', usd(costs.quoteUsd.replace('-', ''))))}
      {benchmark && row('Bitcoin, same amounts and days', signedPercent(benchmark.returnPercent, language))}
      {simulation && row('Backtest of this plan', signedPercent(simulation.returnPercent, language), t('Purchases at daily closes, before costs: {0}', simulation.purchases))}
    </dl></>}
    {runs && <p className={page.note}>{runs}</p>}
    {gaps.map(gap => <p key={gap} className={page.note}>{gap}</p>)}
    {figures && <details className={styles.method}><summary>{t('How it is calculated')}</summary>
      <p className={page.note}>{t('Only what these executions moved, from their records. A bridge is not new money. Network fees come off the result; the other costs are already in the amounts.')}</p>
      {value?.weightedPercent && <p className={page.note}>{t('Return for the time invested: the net result over the average money that was in.')}</p>}
      {item.owner.namespace === 'solana' && <p className={page.note}>{t('The SOL that Solana holds for a new account is not counted.')}</p>}
      <p className={page.note}>{t('Prices: CoinGecko daily closes. A dollar stablecoin is one dollar. What you moved later still counts.')}</p></details>}
  </div>;
}

/** The strategies, each a row that opens. `compared`: side by side, in the order they are given, so each also says its return for the time its money was in. */
export function StrategyRows({ strategies, compared = false, open = false, flush = false }: { readonly strategies: readonly OwnedPerformance[]; readonly compared?: boolean; readonly open?: boolean; /** In a card that has its own edges. */ readonly flush?: boolean }) {
  const { t, language } = useLocale();
  return <ul className={styles.rows} data-flush={flush || undefined}>{strategies.map(item => { const value = item.figures?.value ?? null, missing = without(item, t, language), partial = value !== null && gapsOf(item, t, language).length > 0, opens = item.figures !== null || Object.values(item.counts).some(Boolean);
    const head = <><span className={styles.about}><span className={styles.name}><strong>{item.name}</strong>{item.state === 'PAUSED' && <span className={page.pill}>{t('Paused')}</span>}{(item.state === 'ARCHIVED' || item.state === 'EXPIRED') && <span className={page.pill}>{t('Ended')}</span>}
      {partial && <span className={page.pill} title={gapsOf(item, t, language).join('\n')}>{t('Partial')}</span>}</span>
      <span className={styles.line}>{missing ?? t('{0} now · {1} put in', money(value!.usd, words(language)), money(item.figures!.investedUsd, words(language)))}</span>
      {compared && value?.weightedPercent && <span className={styles.line}>{t('For the time invested: {0}', signedPercent(value.weightedPercent, language))}</span>}</span>
      {value && <span className={styles.result} data-tone={toneOf(item, value.netUsd)}><span className={page.srOnly}>{t('Net result')}: </span><strong>{signedMoney(value.netUsd, language)}</strong><span>{signedPercent(value.returnPercent, language)}</span></span>}</>;
    return <li key={`${item.owner.address}:${item.strategyId}`} className={styles.row}>{opens ? <details open={open || undefined}><summary className={styles.head}>{head}</summary><Figures item={item} language={language}/></details> : <div className={styles.head}>{head}</div>}</li>; })}</ul>;
}
/** What a read says beside its rows: nothing, when it is whole. `again`: reads it once more. */
export function StrategyGaps({ view, again, busy = false, flush = false }: { readonly view: StrategiesView; readonly again?: (() => void) | undefined; readonly busy?: boolean; readonly flush?: boolean }) {
  const { t } = useLocale(), gaps = viewGaps(view, t);
  return gaps.length ? <div className={styles.gap} data-flush={flush || undefined} role="status"><span>{gaps.join(' ')}</span>{again && (view.unread > 0 || view.pricesUnread) && <Again press={again} busy={busy}/>}</div> : null;
}
const viewGaps = (view: StrategiesView, t: Say): readonly string[] => [...view.unread > 0 ? [t('Some wallets could not be read now.')] : [], ...view.pricesUnread ? [t('Some prices could not be read now.')] : [], ...view.more ? [t('Some older strategies are not included.')] : []];
/** It stays while it works, so the keyboard keeps its place. */
function Again({ press, busy }: { readonly press: () => void; readonly busy: boolean }) { const { t } = useLocale(); return <button type="button" className={page.outline} aria-disabled={busy || undefined} aria-busy={busy || undefined} onClick={() => { if (!busy) press(); }}>{t(busy ? 'Refreshing…' : 'Retry')}</button>; }
/** Why nothing could be read, and whether asking again can change it: another account signed in needs the page loaded again. */
export function strategiesProblem(code: string, t: Say, language: Locale): { readonly text: string; readonly again: boolean } {
  const account = code === 'ACCOUNT_SESSION_CHANGED' ? accountProblem(code, words(language)) : null;
  return { text: account ?? t(ERROR_TEXT[code] ?? 'Strategies could not be read now.'), again: account === null && code !== OFF };
}
/** Why there is no strategy to draw. Null: a wallet was not read, so nobody knows that there is none. */
export const noStrategy = (view: StrategiesView, connected: boolean): string | null => view.unread > 0 ? null : view.wallets ? 'No strategy yet.' : connected ? 'Verify your wallet to see its strategies.' : 'Connect a wallet to see its strategies.';
const OFF = 'AUTOMATIONS_NOT_ENABLED', ANCHOR = 'strategies';
/** The longest what follows waits for the first answer of a visit: it comes in with it, and is not pushed down by it. Where nobody is known there is no answer to wait for. */
const WAIT_MS = 1_500;

/** The panel of the Agents page, and then the rest of the page in the place it keeps. `connected`: a wallet is, whether or not it was verified. */
export function StrategiesFirst({ strategies, connected, children }: { readonly strategies: Strategies; readonly connected: boolean; readonly children: ReactNode }) {
  const [waited, setWaited] = useState(false), answered = strategies.view !== null || strategies.code !== null, waits = !answered && strategies.expected;
  useEffect(() => { if (!waits) return; const timer = setTimeout(() => setWaited(true), WAIT_MS); return () => clearTimeout(timer); }, [waits]);
  // Where nobody is known the panel comes with an answer or not at all: a title that goes away again is no answer.
  return <>{(answered || waits && waited) && <StrategiesSection strategies={strategies} connected={connected}/>}<div className={styles.after} data-held={waits && !waited || undefined}>{children}</div></>;
}
export function StrategiesSection({ strategies: { view, read, code, busy, retry }, connected }: { readonly strategies: Strategies; readonly connected: boolean }) {
  const { t, language } = useLocale(), id = useId(), section = useRef<HTMLElement>(null), list = view?.strategies ?? [], problem = code === null ? null : strategiesProblem(code, t, language), none = view && read ? noStrategy(view, connected) : null, drawn = list.length > 0;
  // The Portfolio's line leads here, which is not in the page yet when the browser looks for it.
  useEffect(() => { if (drawn && window.location?.hash === `#${ANCHOR}`) section.current?.scrollIntoView({ block: 'start' }); }, [drawn]);
  // Without a wallet the page already asks for one, above.
  if (code === OFF || none && !connected && !view?.wallets) return null;
  const say = (children: ReactNode, more?: ReactNode) => <div className={styles.empty} role="status"><span>{children}</span>{more}</div>;
  return <section ref={section} id={ANCHOR} className={page.section} aria-labelledby={id} aria-busy={!read && !code || busy}>
    <div className={page.sectionHead}><h2 id={id} className={page.panelTitle}>{t('Strategies')}</h2><a className={`${page.link} ${styles.tap}`} href={routePath('/app/automations')}>{t('Open Automations')}</a></div>
    <div className={page.panel}>{drawn ? <StrategyRows strategies={list}/> : problem ? say(problem.text, problem.again && <Again press={retry} busy={busy}/>) : !read ? say(<Waiting>{t('Loading your strategies…')}</Waiting>) : none && say(t(none))}
      {view && read && <StrategyGaps view={view} again={retry} busy={busy}/>}
      {drawn && !read && !problem && <div className={styles.gap} role="status"><span>{t('Refreshing…')}</span></div>}
      {drawn && problem && <div className={styles.gap} role="status"><span>{problem.text}</span>{problem.again && <Again press={retry} busy={busy}/>}</div>}</div>
  </section>;
}
/**
 * The Portfolio's one line: what the strategies come to together, and where each one is. A sum that lacks something says so. Nothing is drawn of an account without one that was carried out, nor of a read
 * that failed: the Agents page says why.
 */
export function StrategiesLine({ strategies: { view, code } }: { readonly strategies: Strategies }) {
  const { t, language } = useLocale(), id = useId(), list = view?.strategies.filter(({ status }) => status !== 'NONE') ?? [], all = together(list);
  if (code !== null || !view || !list.length) return null;
  const gaps = [...viewGaps(view, t), ...new Set(list.flatMap(item => item.figures?.value ? gapsOf(item, t, language) : []))], whole = !list.some(deposits);
  return <section className={page.panel} aria-labelledby={id}><div className={styles.together}>
    <div className={styles.about}><span className={styles.name}><h2 id={id} className={page.panelTitle}>{t('Strategies')}</h2>{all && gaps.length > 0 && <span className={page.pill} title={gaps.join('\n')}>{t('Partial')}</span>}</span>
      <span className={styles.line}>{all ? t('{0} now. Already in your balances, if you still hold it.', money(all.usd, words(language))) : t(view.pricesUnread ? 'Some prices could not be read now.' : 'No result to add yet.')}{all && all.left > 0 && <> {t('Not included: {0}.', all.left)}</>}</span>
      {all && gaps.map(gap => <span key={gap} className={page.srOnly}>{gap}</span>)}</div>
    {all && <span className={styles.result} data-tone={whole ? tone(all.netUsd) : undefined}><strong>{signedMoney(all.netUsd, language)}</strong><span>{t('Net result')}</span></span>}
    <a className={`${page.link} ${styles.tap}`} href={`${routePath('/app/agents')}#${ANCHOR}`}>{t('See each one')}</a></div></section>;
}
