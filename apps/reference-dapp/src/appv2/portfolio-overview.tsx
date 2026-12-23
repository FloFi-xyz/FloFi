// SPDX-License-Identifier: AGPL-3.0-only
'use client';
/**
 * BUILD-FLOFI-DEFI-INTELLIGENCE-001 (A07): what the Portfolio board shows of the whole snapshot (`domain/portfolio-snapshot.ts`): the figure that leads with its state
 * beside it, its three parts, where the assets are, every wallet, tokens FloFi does not vouch for, fees to collect, loan risk, and what the figures leave out.
 *
 * Presentation only: no read, price or sum of its own. Each figure is the snapshot's (or an exact sum of its rows) and each sentence is the one every surface says.
 */
import { useId, type ReactNode } from 'react';
import { useLocale } from '../i18n/locale';
import type { PortfolioSnapshot, SnapshotRow, SnapshotShare } from '../domain/portfolio-snapshot';
import { liquidatable, moneyText, networkName, riskText, rowsPart, snapshotGaps, snapshotGroups, snapshotHeadline, snapshotLimits, snapshotParts, UNPRICED_TEXT, walletFigures, walletsLeft, type Said,
  type SnapshotLeft, type SnapshotPart } from '../domain/portfolio-snapshot-text';
import { centsText, signedCents } from '../domain/portfolio-intelligence';
import { formatAllocationShare, formatObservedAt, formatTokenAmount, shortAddress } from '../domain/wallet-portfolio';
import { formatUsd } from './portfolio-store';
import styles from './page.module.css';
import own from './portfolio.module.css';

type Language = 'EN' | 'PT';
/** As the approved boards write USD in both languages ("$1.248,30"), signed. */
export const money = (value: string | null, language: Language) => moneyText(value, language).replace('US$ ', '$');
/** `left`: what the page knows about the wallets the snapshot does not hold. */
export type PortfolioOverview = { readonly snapshot: PortfolioSnapshot; readonly left: SnapshotLeft };
/** Fees and rewards that have no value: in no total, and still something that was not priced. */
const unpricedFees = (snapshot: PortfolioSnapshot) => snapshotGroups(snapshot).collectable.filter(row => row.valueUsd === null);

const useSay = () => { const { t } = useLocale(); return (sentence: Said) => t(sentence.text, ...sentence.values); };
function Panel({ title, aside, children }: { title: string; aside?: ReactNode; children: ReactNode }) {
  const id = useId();
  return <section className={styles.panel} aria-labelledby={id}><div className={styles.panelHead}><h2 id={id} className={styles.panelTitle}>{title}</h2>{aside}</div>{children}</section>;
}
const amountOf = (row: SnapshotRow, language: Language) => { const units = row.displayUnits === undefined ? row.units : row.displayUnits; return units === null ? null : formatTokenAmount(units, row.asset.decimals, language); };

/** The state of the page's leading figure: the snapshot's, or the connected wallets' balances until it is read (or when it could not be). */
export type Leading = { readonly label: string; readonly usd: string | null; readonly state: 'complete' | 'partial' | 'reading' | 'unavailable'; readonly notes: readonly string[]; readonly failed?: boolean };
export function Headline({ leading, readAt, language }: { leading: Leading; readAt: string | null; language: Language }) {
  const { t: tr } = useLocale(), label = useId();
  return <section className={own.headline} aria-labelledby={label} aria-busy={leading.state === 'reading'}>
    <h2 id={label} className={styles.statLabel}>{leading.label}</h2>
    <p className={own.figure}><strong>{leading.usd === null ? '—' : money(leading.usd, language)}</strong>{' '}
      <span className={styles.pill} data-tone={leading.state === 'complete' ? 'success' : leading.state === 'reading' ? undefined : 'attention'} role="status">
        {tr(leading.state === 'complete' ? 'Complete' : leading.state === 'partial' ? 'Partial' : leading.state === 'reading' ? 'Reading…' : 'Unavailable')}</span></p>
    {leading.notes.map(note => <p key={note} className={own.said} role={leading.failed ? 'alert' : undefined}>{note}</p>)}
    {readAt && <p className={own.said}>{tr('Read {0}', readAt)}</p>}
  </section>;
}
/** What leads once the snapshot is read. */
export function leadingOf({ snapshot, left }: PortfolioOverview, tr: ReturnType<typeof useLocale>['t']): Leading {
  const { kind, usd, complete, why } = snapshotHeadline(snapshot, left);
  return { label: tr(kind === 'NET' ? 'Net worth' : 'Assets found'), usd, state: complete ? 'complete' : 'partial',
    notes: [why ? tr(why.text, ...why.values) : tr(!complete ? 'Something is missing from this figure. See what below.' : unpricedFees(snapshot).length ? 'Everything in this figure was read and priced.' : 'Everything FloFi looks for was read and priced.')] };
}

/** One part of the total. Its state is in its label, where the figure is. */
export function PartCard({ label, part, language, busy = false, note }: { label: string; part: SnapshotPart; language: Language; busy?: boolean; note?: ReactNode }) {
  const { t: tr } = useLocale();
  return <div className={styles.stat} aria-busy={busy}>
    <span className={styles.statLabel}>{part.complete ? label : tr('{0} · partial', label)}</span>
    <p className={styles.statValue}>{money(part.usd, language)}</p>
    {note ?? (part.usd === null && !busy ? <p className={styles.statNote}>{tr('Not known')}</p> : null)}
  </div>;
}
export function Parts({ snapshot, left, language }: PortfolioOverview & { language: Language }) {
  const { t: tr } = useLocale(), parts = snapshotParts(snapshot, left);
  return <><PartCard label={tr('In wallets')} part={parts.wallet} language={language}/><PartCard label={tr('In DeFi positions')} part={parts.defi} language={language}/>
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
  </div><div className={styles.panelFoot}><p className={styles.note}>{tr('Share of the assets that have a price, before debts.')}</p></div></Panel>;
}

const FAMILY = { eip155: 'EVM', solana: 'Solana', bip122: 'Bitcoin' } as const;
export function WalletList({ snapshot, left, language }: PortfolioOverview & { language: Language }) {
  const { t: tr } = useLocale(), say = useSay(), notes = walletsLeft(left);
  return <Panel title={tr('Wallets')}><ul className={own.rows}>{walletFigures(snapshot).map(({ index, wallet, assetsUsd, debtUsd, debtComplete, complete }) => <li key={index} className={own.row}>
    <div title={wallet.address}>{FAMILY[wallet.namespace]} · {shortAddress(wallet.address)}<small>{tr(wallet.origin === 'CONNECTED' ? 'Connected here' : 'In your account')}{!wallet.verified && <> · {tr('Not verified')}</>}</small></div>
    <div>{money(assetsUsd, language)}{!complete && <small>{tr('Partial')}</small>}{debtUsd && <small>{debtComplete ? tr('Debt {0}', money(debtUsd, language)) : tr('{0} · partial', tr('Debt {0}', money(debtUsd, language)))}</small>}
      {!debtUsd && !debtComplete && <small>{tr('A debt may be missing')}</small>}</div></li>)}</ul>
    {notes.length > 0 && <div className={styles.panelFoot}>{notes.map(note => <p key={note.text} className={styles.note}>{say(note)}</p>)}</div>}
  </Panel>;
}

function TokenRow({ row, snapshot, language }: { row: SnapshotRow; snapshot: PortfolioSnapshot; language: Language }) {
  const { t: tr } = useLocale(), amount = amountOf(row, language), wallet = snapshot.wallets[row.wallet]!;
  // The contract is what tells two tokens of one name apart, so it is beside the name, not behind it.
  return <li className={own.row}><div>{row.asset.symbol}<small>{networkName(row.network)} · {row.asset.address ? shortAddress(row.asset.address) : '—'}{snapshot.wallets.length > 1 && <> · {tr('Wallet')} {shortAddress(wallet.address)}</>}</small></div>
    <div>{amount ?? tr('Unavailable')}<small>{row.valueUsd !== null ? formatUsd(row.valueUsd, language) : tr(row.kind === 'RECEIPT' ? 'Stands for a position FloFi does not read' : UNPRICED_TEXT[row.unpriced ?? 'NO_PRICE'])}</small></div></li>;
}
/** Tokens outside the catalog, apart from the assets FloFi names. Nothing here is offered for a step. */
export function UnverifiedTokens({ snapshot, language }: { snapshot: PortfolioSnapshot; language: Language }) {
  const { t: tr } = useLocale(), { unverified, marked } = snapshotGroups(snapshot);
  if (!unverified.length && !marked.length) return null;
  const rows = (list: readonly SnapshotRow[]) => <ul className={own.rows}>{list.map((row, i) => <TokenRow key={`${row.wallet}:${row.asset.key}:${row.positionId ?? i}`} row={row} snapshot={snapshot} language={language}/>)}</ul>;
  return <Panel title={tr('Tokens outside FloFi’s list')} aside={<span className={styles.pill} data-tone="attention">{tr('Not verified by FloFi')}</span>}>
    {unverified.length > 0 && rows(unverified)}
    {marked.length > 0 && <details className={own.hidden}><summary>{marked.length === 1 ? tr('1 token hidden: suspected spam or too little market. Not counted.')
      : tr('{0} tokens hidden: suspected spam or too little market. Not counted.', marked.length)}</summary>{rows(marked)}</details>}
    <div className={styles.panelFoot}><p className={styles.note}>{tr('Anyone can create a token with any name, and FloFi has not checked these. Being listed here does not make one safe, or usable in a step.')}</p></div>
  </Panel>;
}

/** Fees and rewards, and the risk of what is borrowed: beside the positions, apart from every total. */
export function PositionFacts({ snapshot, language }: { snapshot: PortfolioSnapshot; language: Language }) {
  const { t: tr } = useLocale(), say = useSay(), { collectable } = snapshotGroups(snapshot), total = rowsPart(collectable);
  const risks = snapshot.risk.flatMap(risk => { const text = riskText(risk, language); return text ? [{ risk, text }] : []; });
  if (!collectable.length && !risks.length) return null;
  const of = (wallet: number) => snapshot.wallets.length > 1 && <> · {shortAddress(snapshot.wallets[wallet]!.address)}</>;
  return <div className={own.pair}>
    {risks.length > 0 && <Panel title={tr('Loan risk')}><ul className={own.rows}>{risks.map(({ risk, text }) => <li key={`${risk.wallet}:${risk.network}:${risk.protocol}:${risk.positionId}`} className={own.row}>
      <div>{risk.protocol} · {networkName(risk.network)}{of(risk.wallet)}{text.map(sentence => <small key={sentence.text}>{say(sentence)}</small>)}</div>
      {liquidatable(risk) && <span className={styles.pill} data-tone="attention">{tr('Past its limit')}</span>}</li>)}</ul></Panel>}
    {collectable.length > 0 && <Panel title={tr('Fees and rewards to collect')} aside={<span className={styles.pill}>{tr('Not in the total')}</span>}><ul className={own.rows}>
      {collectable.map((row, i) => <li key={`${row.wallet}:${row.positionId}:${row.asset.key}:${i}`} className={own.row}><div>{amountOf(row, language) ?? '—'} {row.asset.symbol}<small>{row.protocol} · {networkName(row.network)}{of(row.wallet)}</small></div>
        <div>{row.valueUsd !== null ? formatUsd(row.valueUsd, language) : <small>{tr(UNPRICED_TEXT[row.unpriced ?? 'NO_PRICE'])}</small>}</div></li>)}</ul>
      {total.usd !== null && collectable.length > 1 && <div className={styles.panelFoot}><p className={styles.note}>{tr(total.complete ? '{0} in all' : '{0} in all (partial)', money(total.usd, language))}</p></div>}</Panel>}
  </div>;
}

const UNPRICED_SHOWN = 8;
/** What is not in the figures, in words: what could not be read, what has no value and why, and what this deployment does not look for. */
export function Coverage({ snapshot, left, language, privateBalances }: PortfolioOverview & { language: Language; privateBalances: boolean }) {
  const { t: tr } = useLocale(), say = useSay(), fees = unpricedFees(snapshot), unpriced = [...snapshotGroups(snapshot).unpriced, ...fees], oldest = formatObservedAt(snapshot.oldestObservedAt, language);
  const gaps = [...walletsLeft(left), ...snapshotGaps(snapshot)], limits = snapshotLimits(snapshot), { complete, why } = snapshotHeadline(snapshot, left);
  return <Panel title={tr('What these figures leave out')}><div className={styles.panelBody}>
    {gaps.length + unpriced.length === 0 && <p className={own.said}>{complete || !why ? tr('Everything FloFi looks for was read and priced.') : say(why)}</p>}
    {gaps.length + unpriced.length > 0 && <ul className={own.missing}>{gaps.map(sentence => <li key={sentence.text}>{say(sentence)}</li>)}
      {unpriced.slice(0, UNPRICED_SHOWN).map((row, i) => <li key={`${row.wallet}:${row.kind}:${row.asset.key}:${i}`}>{row.asset.symbol} · {networkName(row.network)}{row.protocol && <> · {row.protocol}</>}{fees.includes(row) && <> · {tr('to collect')}</>}: {tr(UNPRICED_TEXT[row.unpriced ?? 'NO_PRICE'])}</li>)}
      {unpriced.length > UNPRICED_SHOWN && <li>{tr('and {0} more', unpriced.length - UNPRICED_SHOWN)}</li>}</ul>}
  </div>{(limits.length > 0 || privateBalances || oldest) && <div className={styles.panelFoot}>{limits.map(sentence => <p key={sentence.text} className={styles.note}>{say(sentence)}</p>)}
    {privateBalances && <p className={styles.note}>{tr('Your private balance is never part of these figures.')}</p>}
    {oldest && <p className={styles.note}>{tr('Oldest figure from {0}', oldest)}</p>}</div>}
  </Panel>;
}
