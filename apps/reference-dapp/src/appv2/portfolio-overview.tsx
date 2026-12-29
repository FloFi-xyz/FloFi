// SPDX-License-Identifier: AGPL-3.0-only
'use client';
/**
 * BUILD-FLOFI-DEFI-INTELLIGENCE-001 (A07): what the Portfolio board shows of the whole snapshot (`domain/portfolio-snapshot.ts`): the figure that leads with its state
 * and what is missing beside it, its three parts, where the assets are, fees to collect and loan risk. Neither a list of the wallets nor one of the tokens outside FloFi's
 * list is drawn (owner request of 2026-12-24): what is missing or partial in either is still said beside the figure that leads.
 *
 * Presentation only: no read, price or sum of its own. Each figure is the snapshot's (or an exact sum of its rows) and each sentence is the one every surface says.
 */
import { Fragment, useId, type ReactNode } from 'react';
import { useLocale } from '../i18n/locale';
import type { PortfolioSnapshot, SnapshotRow, SnapshotShare } from '../domain/portfolio-snapshot';
import { availablePart, collectableGaps, collectablePart, leastKnown, liquidatable, moneyText, networkName, riskText, snapshotGaps, snapshotGroups, snapshotHeadline, networksOff, snapshotParts, UNPRICED_TEXT, unreadRewards, walletsLeft, type Said,
  type SnapshotLeft, type SnapshotPart } from '../domain/portfolio-snapshot-text';
import { holdingsTotal, type BitcoinHoldings } from '../domain/bitcoin-holdings';
import { centsText, signedCents } from '../domain/portfolio-intelligence';
import { formatAllocationShare, formatTokenAmount, shortAddress } from '../domain/wallet-portfolio';
import { formatUsd } from './portfolio-store';
import styles from './page.module.css';
import own from './portfolio.module.css';

type Language = 'EN' | 'PT';
/** As the approved boards write USD in both languages ("$1.248,30"), signed. */
export const money = (value: string | null, language: Language) => moneyText(value, language).replace('US$ ', '$');
/** `left`: what the page knows about the wallets the snapshot does not hold. */
export type PortfolioOverview = { readonly snapshot: PortfolioSnapshot; readonly left: SnapshotLeft };

const useSay = () => { const { t } = useLocale(); return (sentence: Said) => t(sentence.text, ...sentence.values); };
function Panel({ title, aside, children }: { title: string; aside?: ReactNode; children: ReactNode }) {
  const id = useId();
  return <section className={styles.panel} aria-labelledby={id}><div className={styles.panelHead}><h2 id={id} className={styles.panelTitle}>{title}</h2>{aside}</div>{children}</section>;
}
const amountOf = (row: SnapshotRow, language: Language) => { const units = row.displayUnits === undefined ? row.units : row.displayUnits; return units === null ? null : formatTokenAmount(units, row.asset.decimals, language); };

/** The state of the page's leading figure: the snapshot's, or the connected wallets' balances until it is read (or when it could not be). */
export type Leading = { readonly label: string; readonly usd: string | null; /** WAITING: the read is under way and nothing of it is drawn yet. */ readonly state: 'complete' | 'partial' | 'waiting' | 'reading' | 'unavailable'; /** Why the figure is not whole: a hint, never drawn as text. */ readonly notes: readonly string[]; /** What the person should do again. */ readonly failed?: string };
export function Headline({ leading, language }: { leading: Leading; language: Language }) {
  const { t: tr } = useLocale(), label = useId();
  return <section className={own.headline} aria-labelledby={label} aria-busy={leading.state === 'reading' || leading.state === 'waiting'}>
    <h2 id={label} className={styles.statLabel}>{leading.label}</h2>
    <p className={own.figure}>{leading.state === 'waiting' ? <span className={styles.srOnly} role="status">{tr('Reading…')}</span> : null}<strong>{leading.state === 'waiting' ? '\u00a0' : leading.usd === null ? '—' : money(leading.usd, language)}</strong>{' '}
      {/* Why it is partial is the pill's own hint, and is read aloud: a sentence under the figure is not drawn (owner request of 2026-12-23). */}
      {leading.state !== 'waiting' && <span className={styles.pill} title={leading.notes.join('\n') || undefined} data-tone={leading.state === 'complete' ? 'success' : leading.state === 'reading' ? undefined : 'attention'} role="status">
        {tr(leading.state === 'complete' ? 'Complete' : leading.state === 'partial' ? 'Partial' : leading.state === 'reading' ? 'Reading…' : 'Unavailable')}</span>}</p>
    {leading.failed ? <p className={own.said} role="alert">{leading.failed}</p> : null}
    {leading.notes.map(note => <p key={note} className={styles.srOnly}>{note}</p>)}
  </section>;
}
const REASONS_SHOWN = 3;
/** What leads once the snapshot is read. A complete figure says nothing about itself; a partial one says what is missing, here and only here. */
export function leadingOf({ snapshot, left }: PortfolioOverview, tr: ReturnType<typeof useLocale>['t']): Leading {
  const { kind, usd, complete, why } = snapshotHeadline(snapshot, left), said = (sentence: Said) => tr(sentence.text, ...sentence.values);
  // What withholds the net worth comes first, and is not said again as a gap.
  // A balance without a verified price is in no row of the table when it is not on FloFi's list: this is where the page says that there is one.
  const unpriced = snapshot.coverage.unpricedCount > 0 && !why ? [{ text: 'Some balances have no verified price and are not in this figure.', values: [] }] : [];
  const reasons = complete ? [] : [...why ? [why] : [], ...unpriced, ...walletsLeft(left), ...[...snapshotGaps(snapshot), ...networksOff(snapshot)].filter(gap => gap.values.join() !== why?.values.join())];
  return { label: tr(kind === 'NET' ? 'Net worth' : 'Assets found'), usd, state: complete ? 'complete' : 'partial',
    notes: complete ? [] : reasons.length ? [...reasons.slice(0, REASONS_SHOWN).map(said), ...reasons.length > REASONS_SHOWN ? [tr('and {0} more', reasons.length - REASONS_SHOWN)] : []] : [tr('Some balances have no verified price and are not in this figure.')] };
}

/** One part of the total. Its state is in its label, where the figure is. */
export function PartCard({ label, part, language, busy = false, waiting = false, why = [], note }: { label: string; part: SnapshotPart; language: Language; busy?: boolean; /** Nothing of it is drawn yet: its place is kept. */ waiting?: boolean;
  /** Why it is partial: a hint, read aloud and never drawn. */ why?: readonly string[]; note?: ReactNode }) {
  const { t: tr } = useLocale();
  return <div className={styles.stat} aria-busy={busy}>
    <span className={styles.statLabel} title={why.join('\n') || undefined}>{part.complete || waiting ? label : tr('{0} · partial', label)}</span>
    <p className={styles.statValue}>{waiting ? '\u00a0' : money(part.usd, language)}</p>
    {why.map(reason => <span key={reason} className={styles.srOnly}>{reason}</span>)}
    {!waiting && part.usd === null && !busy && <span className={styles.srOnly}>{tr('Not known')}</span>}
    {note}
  </div>;
}
export function Parts({ snapshot, left, language, scanned = true }: PortfolioOverview & { language: Language; /** False: the positions drawn on the page were not read whole. */ scanned?: boolean }) {
  const { t: tr } = useLocale(), say = useSay(), parts = snapshotParts(snapshot, left), available = availablePart(snapshot, left);
  return <><PartCard label={tr('In wallets')} part={parts.wallet} language={language}/>
    <PartCard label={tr('Available')} part={available} language={language} why={available.why.map(say)} note={<p className={styles.statNote}>{available.held.map(({ label, usd }, i) => <Fragment key={label}>{i > 0 && ' · '}<span className={own.whole}>{tr(label)} {money(usd, language)}</span></Fragment>)}{!available.held.length && '\u00a0'}</p>}/>
    <PartCard label={tr('In DeFi positions')} part={scanned ? parts.defi : { ...parts.defi, complete: false }} language={language}/>
    <PartCard label={tr('Debt')} part={parts.debt} language={language}/></>;
}

const SHARES_SHOWN = 5;
function Shares({ title, shares, nameOf, language }: { title: string; shares: readonly SnapshotShare[]; nameOf: (share: SnapshotShare) => string; language: Language }) {
  const { t: tr } = useLocale();
  // The rest is one line, so the shares shown still add up to the whole.
  const rest = shares.length > SHARES_SHOWN ? shares.slice(SHARES_SHOWN - 1) : [];
  const shown = [...shares.slice(0, rest.length ? SHARES_SHOWN - 1 : SHARES_SHOWN).map(share => ({ key: share.key, name: nameOf(share), valueUsd: share.valueUsd, perMille: share.perMille })),
    ...rest.length ? [{ key: 'others', name: tr('Others'), valueUsd: centsText(rest.reduce((sum, share) => sum + (signedCents(share.valueUsd) ?? 0n), 0n)), perMille: rest.reduce((sum, share) => sum + share.perMille, 0) }] : []];
  return <div><h3>{title}</h3><ul className={own.shares}>{shown.map(share => <li key={share.key} className={own.share}>
    <span title={share.name}>{share.name}</span><span>{formatAllocationShare(share.perMille, language)}</span>
    <span className={own.bar} aria-hidden="true"><span style={{ width: `${share.perMille / 10}%` }}/></span><small>{money(share.valueUsd, language)}</small></li>)}</ul></div>;
}
export function Allocation({ snapshot, language }: { snapshot: PortfolioSnapshot; language: Language }) {
  const { t: tr } = useLocale(), { byNetwork, byAsset, byProtocol } = snapshot.allocation;
  if (!byNetwork.length) return null;
  return <Panel title={tr('Allocation')}><div className={`${styles.panelBody} ${own.allocation}`}>
    <Shares title={tr('By network')} shares={byNetwork} nameOf={share => share.label} language={language}/>
    <Shares title={tr('By asset')} shares={byAsset} nameOf={share => share.label} language={language}/>
    <Shares title={tr('By protocol')} shares={byProtocol} nameOf={share => share.key === 'WALLET' ? tr('In wallets') : share.label} language={language}/>
  </div></Panel>;
}

/** Fees and rewards, and the risk of what is borrowed: beside the positions, apart from every total. */
export function PositionFacts({ snapshot, language }: { snapshot: PortfolioSnapshot; language: Language }) {
  const { t: tr } = useLocale(), say = useSay(), { collectable } = snapshotGroups(snapshot), total = collectablePart(snapshot), gaps = total.complete ? [] : collectableGaps(snapshot).map(say);
  // Not read, or known only to be at least nothing: a dash, never left out.
  const unknown = [...unreadRewards(snapshot), ...snapshot.rows.filter(row => row.kind === 'REWARD' && leastKnown(row) && /^0+$/.test(row.units ?? ''))];
  const risks = snapshot.risk.flatMap(risk => { const text = riskText(risk, language); return text ? [{ risk, text }] : []; });
  if (!collectable.length && !risks.length && !unknown.length) return null;
  const of = (wallet: number) => snapshot.wallets.length > 1 && <> · {shortAddress(snapshot.wallets[wallet]!.address)}</>;
  return <div className={own.pair}>
    {risks.length > 0 && <Panel title={tr('Loan risk')}><ul className={own.rows}>{risks.map(({ risk, text }) => <li key={`${risk.wallet}:${risk.network}:${risk.protocol}:${risk.positionId}`} className={own.row}>
      <div>{risk.protocol} · {networkName(risk.network)}{of(risk.wallet)}{text.map(sentence => <small key={sentence.text}>{say(sentence)}</small>)}</div>
      {liquidatable(risk) && <span className={styles.pill} data-tone="attention">{tr('Past its limit')}</span>}</li>)}</ul></Panel>}
    {(collectable.length > 0 || unknown.length > 0) && <Panel title={tr('Fees and rewards to collect')} aside={<span className={styles.headActions}>{!total.complete && <span className={styles.pill} data-tone="attention" title={gaps.join('\n') || undefined}>{tr('Partial')}</span>}<span className={styles.pill}>{tr('Not in the total')}</span></span>}>
      {gaps.map(gap => <p key={gap} className={styles.srOnly}>{gap}</p>)}<ul className={own.rows}>
      {collectable.map((row, i) => <li key={`${row.wallet}:${row.positionId}:${row.asset.key}:${i}`} className={own.row}><div>{row.recorded && '≥ '}{amountOf(row, language) ?? '—'} {row.asset.symbol}<small>{row.kind === 'REWARD' && <>{tr('Reward')} · </>}{row.protocol} · {networkName(row.network)}{of(row.wallet)}{row.waiting && <> · {tr('not claimable yet')}</>}</small></div>
        <div>{row.valueUsd !== null ? formatUsd(row.valueUsd, language) : <small>{tr(UNPRICED_TEXT[row.unpriced ?? 'NO_PRICE'])}</small>}</div></li>)}
      {unknown.map((item, i) => <li key={`unknown:${i}`} className={own.row}><div>—<small>{tr('Reward')} · {item.protocol} · {networkName(item.network)}{of(item.wallet)}</small></div></li>)}</ul>
      {total.usd !== null && collectable.length > 1 && <div className={styles.panelFoot}><p className={styles.note}>{tr(total.complete ? '{0} in all' : '{0} in all (partial)', money(total.usd, language))}</p></div>}</Panel>}
  </div>;
}

const HOLDING_PARTS = [['spendableSats', 'Spendable now'], ['reservedSats', 'Reserved by transfers in progress'], ['protectedSats', 'Protected or in use: being spent, carrying another asset, or not verified yet']] as const;
/**
 * BUILD-BITCOIN-WALLET-005 (P07): the account's native bitcoin, wallet by wallet: the confirmed balance the figures above count, what the mempool would change, and what of
 * it can be used. A part that was not read is left out, never drawn as zero. Nothing says what the bitcoin cost, so no profit or loss is drawn either.
 */
export function BitcoinFacts({ snapshot, language, activity }: { snapshot: PortfolioSnapshot; language: Language; activity?: ReactNode }) {
  const { t: tr } = useLocale(), list = snapshot.bitcoin ?? [];
  if (!list.length) return null;
  const amount = (sats: bigint | string) => { const value = BigInt(sats); return `${value < 0n ? '−' : ''}${formatTokenAmount((value < 0n ? -value : value).toString(), 8, language)} BTC`; };
  const valueOf = (item: BitcoinHoldings) => snapshot.rows.find(row => row.wallet === item.wallet && row.network === 'bitcoin')?.valueUsd ?? null, total = holdingsTotal(list, 'confirmedSats')!;
  return <Panel title={tr('Native bitcoin')} aside={list.length > 1 ? <span className={styles.pill}>{amount(total)}</span> : undefined}>
    <ul className={own.rows}>{list.map(item => <li key={item.wallet} className={own.row}>
      <div>{shortAddress(snapshot.wallets[item.wallet]!.address)}
        {item.pendingSats !== '0' && <small>{tr('Waiting to confirm: {0}, not in the total', amount(item.pendingSats))}</small>}
        {HOLDING_PARTS.map(([part, label]) => item[part] !== null && (part === 'spendableSats' || item[part] !== '0') && <small key={part}>{tr(label)}: {amount(item[part])}</small>)}
        {item.code === 'BITCOIN_WALLET_SIGNING_UNAVAILABLE' && <small>{tr('This wallet only receives for now')}</small>}</div>
      <div>{amount(item.confirmedSats)}{valueOf(item) !== null && <small>{formatUsd(valueOf(item)!, language)}</small>}</div></li>)}</ul>
    {activity && <div className={`${styles.panelBody} ${styles.legacy}`}>{activity}</div>}
    <div className={styles.panelFoot}><p className={styles.note}>{tr('No profit or loss is shown: FloFi does not know what this bitcoin cost.')}</p></div>
  </Panel>;
}
