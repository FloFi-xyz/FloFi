// SPDX-License-Identifier: AGPL-3.0-only
'use client';
/**
 * BUILD-FLOFI-DEFI-INTELLIGENCE-001 (C05): the editor of a condition with several parts, on the Automations page. It edits a draft (`domain/condition-draft.ts`) of the one
 * expression contract (`automations/expression.ts`) and offers no step that would leave its limits. Nothing here is evaluated, saved or sent.
 *
 *   a card       one comparison, a time window, or a group ("all of these", "any of these") that holds other cards inside a rule at its side, never in smaller type
 *   modifiers    "not" and "at every check for at least N minutes", said on the card they apply to, in their own order
 *   subjects     exact identities only: a token by network and address, a market by its id, an asset and a position of the owner's own wallet
 *   sentence     what FloFi will evaluate, in the words of `expressionText`, always at the foot of the editor: it is what the person confirms
 *
 * Every control is a native one with its own name inside its card's group, so a keyboard and a screen reader meet the same structure the sentence says. A card that moves or
 * goes away leaves the focus on the next thing to do.
 */
import { SOLANA_LENDING_PROFILES } from '@defi-workflow-engine/action-registry';
import { AUTOMATION_AAVE_MARKETS } from '../domain/automation-markets';
import { cloneElement, useId, useRef, useState, type ReactElement } from 'react';
import { WEEKDAYS } from '../automations/explain';
import { daysOf, EXPRESSION_LIMITS, marketName, METRIC_LABEL, METRICS, metricUnit, readingText, subjectText, type Comparison, type HoldingSubject, type Metric, type PositionSubject, type Predicate,
  type PriceSubject, type TimeWindow, type YieldSubject } from '../automations/expression';
import { tokenLabel } from '../automations/trigger';
import type { CapabilityView } from '../automations/views';
import type { ConditionMarket } from '../app/automation-reads';
import { Icon, paths } from '../appv2/icons';
import { TOKEN_NETWORKS, type AutomationToken, type TokenNetwork } from '../domain/automation-token';
import { addCards, addHold, addNot, changeCard, draftSentence, fits, foreignSubject, holdingChoices, holdingId, idMaker, marketLabel, METRIC_GROUPS, moveCard, newPredicate, positionChoices, positionKey, positionStates, priceChoices,
  removeModifier, searchableAsset, setCore, setHold, signedMetric, sourcesOf, startingPredicate, subjectKind, unreadPart, unwrap, walletIssues, walletNetworks, withMetric, type DraftGroup, type DraftIssue, type DraftNode, type DraftPredicate, type DraftPrice,
  type DraftSubject } from '../domain/condition-draft';
import { Waiting, WaitingLine } from '../appv2/waiting';
import { networkIdentity } from '../domain/network-registry';
import type { WorkflowOwner } from '../domain/saved-workflow';
import { aaveSupplyExecution, solanaSupplyExecution } from '../domain/yield-execution';
import { useLocale } from '../i18n/locale';
import { useConditionMarkets, useOwnerPortfolio, type OwnerPortfolio } from '../state/condition-sources';
import { AutomationTokenPicker } from './automation-token-picker';
import { sourceText } from './condition-report';
import styles from './condition-editor.module.css';

const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
const COMPARISON_LABEL: Readonly<Record<Comparison, string>> = { LT: 'Below', LTE: 'At or below', GT: 'Above', GTE: 'At or above' };
/** What a signed number means where it is not obvious. */
const SIGN_HINT: Readonly<Partial<Record<Metric, string>>> = { PRICE_CHANGE: 'A minus sign means a fall: “at or below -5” is a fall of at least 5%.', TVL_CHANGE: 'A minus sign means a fall: “at or below -5” is a fall of at least 5%.',
  PRICE_RETURN: 'A minus sign means a fall: “at or below -5” is a fall of at least 5%.', VOLATILITY: 'From the closes of each day at 00:00 UTC. It describes days that are over, not what comes next.',
  EWMA_VOLATILITY: 'From the closes of each day at 00:00 UTC. It describes days that are over, not what comes next.', BETA: '1 moves as the other one does, 2 twice as much, below 0 the opposite way. It describes days that are over.',
  TOTAL_BALANCE: 'The same issuer’s token on every network of this wallet, outside positions. Each balance counts once.', TOTAL_BALANCE_USD: 'The same issuer’s token on every network of this wallet, outside positions. Each balance counts once.',
  PRICE_DIFFERENCE: 'A minus sign means that the first one is lower.', APY_DIFFERENCE: 'A minus sign means that the first one is lower.' };
const networkLabel = (key: string) => networkIdentity(key)?.name ?? key;
/** The networks FloFi can deposit on: where "the highest APY FloFi can use" is looked for. */
const YIELD_NETWORKS = TOKEN_NETWORKS.filter(network => network.key !== 'robinhood');
let deposits: readonly string[] | null = null;
/** The assets FloFi can prepare a deposit of, by the name its own registry gives them, that a condition can name: what "the highest APY FloFi can use" can be asked for. */
const depositAssets = (): readonly string[] => deposits ??= [...new Set([...AUTOMATION_AAVE_MARKETS.flatMap(market => market.reserves.map(reserve => aaveSupplyExecution(networkIdentity(market.chain)?.key ?? '', reserve.asset))),
  ...SOLANA_LENDING_PROFILES.flatMap(profile => profile.markets.map(market => solanaSupplyExecution(market.id)))].flatMap(execution => execution.kind === 'EXECUTABLE' && searchableAsset(execution.asset) ? [execution.asset] : []))].sort((a, b) => a.localeCompare(b));

type Capabilities = Pick<CapabilityView, 'observable' | 'conditionMetrics' | 'tokenPrices' | 'priceSource' | 'referencePrices'>;
type Editing = {
  readonly root: DraftNode; readonly uid: string; readonly disabled: boolean; readonly capabilities: Capabilities; readonly owner: WorkflowOwner; readonly portfolio: OwnerPortfolio & { readonly retry: () => void };
  readonly timezone: string; readonly checkEveryMinutes: number; readonly issues: ReadonlyMap<string, DraftIssue>;
  /** Applies a change, says it, and puts the focus on the first of these selectors that is there once it is drawn. */
  readonly edit: (next: DraftNode | null, said?: string, ...focus: readonly string[]) => void;
};
type Edits = { readonly editing: Editing };

/** A control under its visible name. The name is also given to the control itself: a select's label would otherwise be read with every one of its options. */
function Field({ label, wide = false, children }: { label: string; wide?: boolean; children: ReactElement<{ 'aria-label'?: string }> }) {
  return <label className={wide ? `${styles.field} ${styles.wide}` : styles.field}><span className={styles.label}>{label}</span>{cloneElement(children, { 'aria-label': label })}</label>;
}

/** What one part still misses, with its card's name. It can take the focus: a problem that is no field's own is read out where it is (`focusConditionProblem`). */
function Problem({ editing, id, name }: Edits & { id: string; name: string }) {
  const { t } = useLocale(), issue = editing.issues.get(id);
  return issue ? <p id={`${editing.uid}-${id}`} tabIndex={-1} className={`${styles.wide} ${styles.problem}`} data-issue={id}>{t('{0}:', name)} {t(issue.text)}</p> : null;
}

// ── Subjects ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
export function PriceField({ editing, label, value, onChange }: Edits & { label: string; value: DraftPrice | null; onChange(value: DraftPrice): void }) {
  const { t } = useLocale(), offered = priceChoices(editing.capabilities), current = value?.asset ?? 'ETH';
  return <><Field label={label}><select value={current} disabled={editing.disabled} onChange={event => { const asset = event.currentTarget.value as DraftPrice['asset']; onChange(asset === 'TOKEN' ? { asset, token: null } : { asset }); }}>
    {[...offered, ...offered.includes(current) ? [] : [current]].map(asset => <option key={asset} value={asset}>{asset === 'TOKEN' ? t('Another token') : asset}{offered.includes(asset) ? '' : ` (${t('not read here')})`}</option>)}</select></Field>
  {value?.asset === 'TOKEN' && <div className={styles.wide}><AutomationTokenPicker value={value.token} disabled={editing.disabled} onChange={token => onChange({ asset: 'TOKEN', token } as DraftPrice)}/></div>}</>;
}

/** One yield market, chosen from the ones FloFi lists on a network. The largest are first; the order recommends nothing. */
export function MarketPicker({ label, value, disabled, start, onChange }: { label: string; /** The network the list opens on. */ start: TokenNetwork; value: Extract<YieldSubject, { kind: 'MARKET' }> | null; disabled: boolean; onChange(value: YieldSubject): void }) {
  const { t, language } = useLocale(), [network, setNetwork] = useState<string>(start), [typed, setTyped] = useState(''), note = useId(), box = useRef<HTMLDivElement | null>(null);
  const chosen = Boolean(value?.id), list = useConditionMarkets(chosen ? '' : network, typed);
  // The pressed control goes away with the change: the keyboard goes on from the field that takes its place.
  const refocus = (selector: string) => requestAnimationFrame(() => box.current?.querySelector<HTMLElement>(selector)?.focus());
  if (value && chosen) return <div ref={box} className={`${styles.wide} ${styles.chosen}`} role="group" aria-label={label}>
    <span className={styles.option}><span className={styles.label}>{label}</span><strong>{marketName(value, language)}</strong></span>
    <button type="button" className={styles.quiet} data-change-market="" disabled={disabled} aria-label={t('Change {0}', label)} onClick={() => { onChange({ kind: 'MARKET', id: '' }); refocus('select'); }}>{t('Change')}</button></div>;
  // Only a provider's market needs a label of its own: FloFi's registered ones have their name.
  const pick = (market: ConditionMarket) => { onChange({ kind: 'MARKET', id: market.id, ...market.source === 'DEFILLAMA' ? { label: marketLabel(market) } : {} }); refocus('[data-change-market]'); };
  const where = networkLabel(network), count = list.markets.length;
  // "No market has that name" needs the whole list, read whole. Otherwise only what was looked at is spoken of, and what was not is said beside it.
  const none = t(!typed.trim() ? 'FloFi reads no yield market on {0}.' : list.search === 'DONE' ? 'No market on {0} with that asset or protocol. Write one whole name, for example USDC.'
    : list.search === 'NONE' && list.complete ? 'No market on {0} matches that name.' : 'None of the markets listed on {0} matches that name.', where);
  const beside = list.search === 'FAILED' ? t('FloFi could not search for other markets now.') : list.search === 'NOT_SENT' ? t('Write at least two letters or numbers.')
    : list.more && count ? t(list.search === 'DONE' ? 'More markets have that name than this list shows.' : 'Write an asset or a protocol to find others.') : null;
  const said = list.status === 'loading' ? <Waiting>{t('Looking for markets on {0}…', where)}</Waiting> : list.status === 'unavailable' ? t('The markets on {0} could not be read now.', where)
    : [count ? t(count === 1 ? 'One market on {0}.' : '{1} markets on {0}, largest first.', where, String(count)) : none, beside, !list.complete && t('Some markets could not be read now.')].filter(Boolean).join(' ');
  const again = list.status === 'unavailable' || list.status === 'ready' && (list.search === 'FAILED' || !list.complete);
  return <div ref={box} className={`${styles.wide} ${styles.picker}`} role="group" aria-label={label}>
    <span className={styles.label} aria-hidden="true">{label}</span>
    <div className={styles.fields}>
      <Field label={t('Network')}><select value={network} disabled={disabled} onChange={event => setNetwork(event.currentTarget.value)}>{TOKEN_NETWORKS.map(item => <option key={item.key} value={item.key}>{t(item.label)}</option>)}</select></Field>
      {/* Enter never submits the form around the field: a market is only ever chosen from the list. */}
      <Field label={t('Asset or protocol')}><input type="search" value={typed} maxLength={40} autoComplete="off" autoCapitalize="none" spellCheck={false} disabled={disabled} aria-describedby={note} onChange={event => setTyped(event.currentTarget.value)}
        onKeyDown={event => { if (event.key === 'Enter') event.preventDefault(); }}/></Field>
    </div>
    <p id={note} className={styles.note} role="status">{said}{again && <> <button type="button" className={styles.quiet} onClick={list.retry}>{t('Try again')}</button></>}</p>
    {list.markets.length > 0 && <ul className={styles.markets} aria-label={t('Markets found')}>{list.markets.map(market => <li key={market.id}><button type="button" className={styles.market} data-market={market.id} disabled={disabled} onClick={() => pick(market)}>
      <span className={styles.option}><strong>{market.symbol}</strong><span className={styles.meta}>{market.protocolName}{market.note ? ` · ${market.note}` : ''} · {t(networkLabel(market.network))}</span></span>
      <span className={styles.meta}>{[market.apy === null ? t('APY not stated') : t('{0} APY', readingText({ metric: 'APY' } as Predicate, market.apy, language)),
        market.tvlUsd === null ? null : t(market.tvlBasis === 'AVAILABLE_LIQUIDITY' ? '{0} still available' : 'TVL {0}', readingText({ metric: 'TVL' } as Predicate, market.tvlUsd, language)), market.mocked ? 'MOCKED' : null].filter(Boolean).join(' · ')}</span></button></li>)}</ul>}
  </div>;
}

/** A market, or the highest rate among the ones FloFi can use for one asset. `other`: the market on the other side of a difference, which can be left out of that search. */
export function YieldField({ editing, label, value, other, search, onChange }: Edits & { label: string; value: YieldSubject | null; other: YieldSubject | null; /** Whether the metric can be asked of a search. */ search: boolean; onChange(value: YieldSubject): void }) {
  const { t, language } = useLocale(), best = value?.kind === 'BEST_EXECUTABLE' ? value : null, assets = search ? depositAssets() : [];
  const leave = best ? [...new Set([best.except, other?.kind === 'MARKET' && other.id ? other.id : null])].filter((id): id is string => id !== null) : [];
  return <>{search && <Field label={label} wide><select value={best ? 'BEST_EXECUTABLE' : 'MARKET'} disabled={editing.disabled} onChange={event => onChange(event.currentTarget.value === 'MARKET' ? { kind: 'MARKET', id: '' }
    : { kind: 'BEST_EXECUTABLE', asset: 'USDC', networks: [], except: other?.kind === 'MARKET' && other.id ? other.id : null })}>
    <option value="MARKET">{t('One market')}</option><option value="BEST_EXECUTABLE">{t('The highest APY FloFi can use')}</option></select></Field>}
  {best ? <><Field label={t('Asset to deposit')}><select value={best.asset} disabled={editing.disabled} onChange={event => onChange({ ...best, asset: event.currentTarget.value })}>
    {[...assets, ...assets.includes(best.asset) ? [] : [best.asset]].map(asset => <option key={asset} value={asset}>{asset}</option>)}</select></Field>
  <fieldset className={`${styles.wide} ${styles.choices}`} disabled={editing.disabled}><legend className={styles.label}>{t('Networks (none chosen: all of them)')}</legend>
    {[...new Set([...YIELD_NETWORKS.map(network => network.key as string), ...best.networks])].map(network => <label key={network}><input type="checkbox" checked={best.networks.includes(network)}
      onChange={event => onChange({ ...best, networks: event.currentTarget.checked ? [...best.networks, network].sort() : best.networks.filter(item => item !== network) })}/>{t(networkLabel(network))}</label>)}</fieldset>
  {leave.map(id => <label key={id} className={`${styles.wide} ${styles.check}`}><input type="checkbox" disabled={editing.disabled} checked={best.except === id} onChange={event => onChange({ ...best, except: event.currentTarget.checked ? id : null })}/>
    {t('Leave out {0}', marketName({ kind: 'MARKET', id }, language))}</label>)}
  <p className={`${styles.wide} ${styles.note}`}>{t('A higher APY is not a safer one.')}</p></>
    : <MarketPicker label={search ? t('{0}, by name', label) : label} value={value?.kind === 'MARKET' ? value : null} disabled={editing.disabled} start={editing.owner.namespace === 'solana' ? 'solana' : 'base'} onChange={onChange}/>}</>;
}

/** Why the wallet's own assets or positions are not listed, or not all of them, with a way to ask again. A list with a gap is never called empty (`ready` is said of a whole one). */
function WalletNote({ editing, of, ready }: Edits & { of: 'ASSETS' | 'POSITIONS'; ready?: string | undefined }) {
  const { t } = useLocale(), { portfolio } = editing, unread = unreadPart(portfolio.snapshot, editing.owner, of), where = unread.networks.map(network => t(networkLabel(network))).join(', ');
  if (portfolio.status === 'loading') return <WaitingLine className={`${styles.wide} ${styles.note}`}>{t('Reading your wallet…')}</WaitingLine>;
  const said = portfolio.status === 'unavailable' ? t('Your wallet could not be read now.') : !where ? ready
    : of === 'ASSETS' ? t('Part of your wallet on {0} could not be read now.', where)
      : unread.temporary ? t('Part of your wallet on {0} could not be read now.', where) : t('Some protocols on {0} are not read here.', where);
  return said && <p className={`${styles.wide} ${styles.note}`} role="status">{said}{(portfolio.status === 'unavailable' || portfolio.status === 'ready' && unread.temporary) && <> <button type="button" className={styles.quiet} onClick={portfolio.retry}>{t('Try again')}</button></>}</p>;
}
/** What marks a choice that belongs to another wallet: it stays shown, because it is what the condition still says. */
const foreignMark = (editing: Editing, subject: DraftSubject | null, t: (key: string) => string) => foreignSubject(subject, editing.owner.namespace) ? ` (${t('not this wallet’s network')})` : '';
export function HoldingField({ editing, value, onChange }: Edits & { value: HoldingSubject | null; onChange(value: HoldingSubject | null): void }) {
  const { t, language } = useLocale(), [byAddress, setByAddress] = useState(false), [refused, setRefused] = useState(false);
  const choices = holdingChoices(editing.portfolio.snapshot, editing.owner), id = value ? holdingId(value) : '', listed = choices.some(choice => holdingId(choice.subject) === id);
  const name = (subject: HoldingSubject) => `${subject.address ? tokenLabel({ mint: subject.address, symbol: subject.symbol }) : subject.symbol} · ${t(networkLabel(subject.network))}`;
  const other = editing.capabilities.tokenPrices ? 'OTHER' : null;
  const accept = (token: AutomationToken | null) => {
    if (!token) return;
    // The rule reads this wallet only, so a token of a network it does not live on could never be found in it.
    if (!walletNetworks(editing.owner.namespace).includes(token.network)) { setRefused(true); return; }
    setByAddress(false); setRefused(false); onChange({ network: token.network, address: token.mint, symbol: token.symbol ?? 'Token', decimals: token.decimals });
  };
  return <><Field label={t('Asset')} wide><select value={byAddress ? 'OTHER' : id} disabled={editing.disabled} onChange={event => {
    const chosen = event.currentTarget.value;
    setByAddress(chosen === 'OTHER'); setRefused(false);
    onChange(chosen === 'OTHER' ? null : choices.find(choice => holdingId(choice.subject) === chosen)?.subject ?? value);
  }}>
    <option value="" disabled>{t('Choose an asset')}</option>
    {value && !listed && <option value={id}>{name(value)}{foreignMark(editing, value, t)}</option>}
    {choices.map(({ subject, balance }) => <option key={holdingId(subject)} value={holdingId(subject)}>{name(subject)}{balance === null ? '' : ` · ${readingText({ metric: 'BALANCE', subject } as Predicate, balance, language)}`}</option>)}
    {other && <option value={other}>{t('Another token')}</option>}</select></Field>
  {byAddress && <div className={styles.wide}><AutomationTokenPicker value={null} disabled={editing.disabled} initialNetwork={editing.owner.namespace === 'solana' ? 'solana' : 'base'} onChange={accept}/>
    {refused && <p className={styles.problem} role="alert">{t('This wallet does not use that network. Choose a token of a network it uses.')}</p>}</div>}
  {editing.owner.namespace === 'solana' && <p className={`${styles.wide} ${styles.note}`}>{t('Private balances (Cloak) are not read by automations.')}</p>}
  <WalletNote editing={editing} of="ASSETS"/></>;
}
export function PositionField({ editing, metric, value, onChange }: Edits & { metric: Metric; value: PositionSubject | null; onChange(value: PositionSubject): void }) {
  const { t, language } = useLocale(), held = positionChoices(editing.portfolio.snapshot, editing.owner), choices = held.filter(choice => positionStates(choice, metric)), id = value ? positionKey(value) : '';
  // Several deposits have one rate each, so the engine could never read "the" APY of such a position.
  const several = metric === 'POSITION_APY' && held.some(choice => choice.supplied > 1);
  const name = (subject: PositionSubject) => capital(subjectText({ op: 'IS', id: 'p', metric: 'IN_RANGE', comparison: 'LT', value: '1', subject }, language)), listed = choices.some(choice => positionKey(choice.subject) === id);
  return <><Field label={t('Position')} wide><select value={id} disabled={editing.disabled} onChange={event => { const chosen = choices.find(choice => positionKey(choice.subject) === event.currentTarget.value); if (chosen) onChange(chosen.subject); }}>
    <option value="" disabled>{t('Choose a position')}</option>
    {value && !listed && <option value={id}>{name(value)}{foreignMark(editing, value, t)}</option>}
    {choices.map(({ subject, assets }) => <option key={positionKey(subject)} value={positionKey(subject)}>{name(subject)} · {assets.join(', ')}</option>)}</select></Field>
  {several && <p className={`${styles.wide} ${styles.note}`}>{t('Positions with more than one deposit are not listed.')}</p>}
  <WalletNote editing={editing} of="POSITIONS" ready={choices.length || several ? undefined : t('FloFi found no position in this wallet that states this value.')}/></>;
}

// ── Cards ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
function PredicateFields({ editing, p, name }: Edits & { p: DraftPredicate; name: string }) {
  const { t } = useLocale(), { disabled, capabilities } = editing, kind = subjectKind(p.metric), issue = editing.issues.get(p.id), offered = capabilities.conditionMetrics ?? [], unit = metricUnit(p.metric);
  const set = (patch: Partial<DraftPredicate>) => editing.edit(setCore<DraftPredicate>(editing.root, p.id, core => ({ ...core, ...patch })));
  /** Only the field the problem is about is marked; one about what is compared is said by its own text (`Problem`). */
  const marks = (field: DraftIssue['field']) => issue?.field === field ? { 'aria-invalid': true as const, 'aria-describedby': `${editing.uid}-${p.id}` } : {}, typed = (value: string) => value.replace('−', '-').trim();
  const symbol = (p.metric === 'BALANCE' || p.metric === 'TOTAL_BALANCE') && p.subject && 'symbol' in p.subject ? p.subject.symbol : '';
  const threshold = unit === 'USD' ? t('Threshold (USD)') : unit === 'PERCENT' ? t('Threshold (%)') : unit === 'POINTS' ? t('Threshold (percentage points)') : symbol ? t('Threshold ({0})', symbol) : t('Threshold');
  const subject = (value: DraftSubject | null) => set({ subject: value }), sources = sourceText(sourcesOf(p, capabilities), t), hint = SIGN_HINT[p.metric];
  return <div className={styles.fields}>
    <Field label={t('What to compare')} wide><select value={p.metric} data-metric="" disabled={disabled} onChange={event => editing.edit(setCore<DraftPredicate>(editing.root, p.id, core => withMetric(core, event.currentTarget.value as Metric)))}>
      {METRIC_GROUPS.map(group => { const metrics = group.metrics.filter(metric => METRICS.includes(metric) && (offered.includes(metric) || metric === p.metric));
        return metrics.length > 0 && <optgroup key={group.label} label={t(group.label)}>{metrics.map(metric => <option key={metric} value={metric}>{t(METRIC_LABEL[metric])}{offered.includes(metric) ? '' : ` (${t('not read here')})`}</option>)}</optgroup>; })}</select></Field>
    {kind === 'PRICE' && <PriceField editing={editing} label={t('Asset')} value={p.subject as DraftPrice | null} onChange={subject}/>}
    {(p.metric === 'PRICE_DIFFERENCE' || p.metric === 'BETA') && <PriceField editing={editing} label={t('Compared with')} value={p.right as DraftPrice | null} onChange={right => set({ right })}/>}
    {kind === 'PEG' && <Field label={t('Asset')}><select value={(p.subject as PriceSubject | null)?.asset ?? 'USDC'} disabled={disabled} onChange={event => subject({ asset: event.currentTarget.value as 'USDC' | 'USDT' })}><option value="USDC">USDC</option><option value="USDT">USDT</option></select></Field>}
    {(kind === 'YIELD' || kind === 'MARKET') && <YieldField editing={editing} label={t(p.metric === 'APY_DIFFERENCE' ? 'First market' : 'Market')} search={kind === 'YIELD'} value={p.subject as YieldSubject | null} other={p.right as YieldSubject | null} onChange={subject}/>}
    {p.metric === 'APY_DIFFERENCE' && <YieldField editing={editing} label={t('Second market')} search value={p.right as YieldSubject | null} other={p.subject as YieldSubject | null} onChange={right => set({ right })}/>}
    {kind === 'HOLDING' && <HoldingField editing={editing} value={p.subject as HoldingSubject | null} onChange={subject}/>}
    {kind === 'POSITION' && <PositionField editing={editing} metric={p.metric} value={p.subject as PositionSubject | null} onChange={subject}/>}
    {kind === 'NETWORK' && <Field label={t('Network')}><select value={(p.subject as { network: string } | null)?.network ?? ''} disabled={disabled} onChange={event => subject({ network: event.currentTarget.value })}>
      <option value="" disabled>{t('Choose a network')}</option>{foreignSubject(p.subject, editing.owner.namespace) && <option value={(p.subject as { network: string }).network}>{t(networkLabel((p.subject as { network: string }).network))}{foreignMark(editing, p.subject, t)}</option>}
      {walletNetworks(editing.owner.namespace).map(network => <option key={network} value={network}>{t(networkLabel(network))}</option>)}</select></Field>}
    {p.metric === 'PRICE_CHANGE' && <Field label={t('Reference price (USD)')}><input inputMode="decimal" autoComplete="off" value={p.reference} maxLength={32} disabled={disabled} {...marks('reference')} onChange={event => set({ reference: typed(event.currentTarget.value) })}/></Field>}
    {daysOf(p.metric) && <Field label={t('Over how many days')}><input inputMode="numeric" autoComplete="off" value={p.days} maxLength={3} disabled={disabled} {...marks('days')} onChange={event => set({ days: typed(event.currentTarget.value) })}/></Field>}
    {p.metric === 'IN_RANGE' ? <Field label={t('Is')}><select value={p.comparison} disabled={disabled} onChange={event => set({ comparison: event.currentTarget.value as Comparison })}><option value="LT">{t('Out of its price range')}</option><option value="GTE">{t('In its price range')}</option></select></Field>
      : <><Field label={t('Comparison')}><select value={p.comparison} disabled={disabled} onChange={event => set({ comparison: event.currentTarget.value as Comparison })}>{(['LT', 'LTE', 'GT', 'GTE'] as const).map(item => <option key={item} value={item}>{t(COMPARISON_LABEL[item])}</option>)}</select></Field>
        {/* A phone's decimal keyboard has no minus sign, so a number that can be negative is typed on the full one. */}
        <Field label={threshold}><input data-threshold="" inputMode={signedMetric(p.metric) ? 'text' : 'decimal'} autoComplete="off" value={p.value} maxLength={40} disabled={disabled} {...marks('value')} onChange={event => set({ value: typed(event.currentTarget.value) })}/></Field></>}
    {hint && <p className={`${styles.wide} ${styles.note}`}>{t(hint)}</p>}
    <Problem editing={editing} id={p.id} name={name}/>
    <p className={`${styles.wide} ${styles.meta}`}>{t('Read from: {0}', sources)}</p>
  </div>;
}
function WindowFields({ editing, window, name }: Edits & { window: TimeWindow; name: string }) {
  const { t } = useLocale(), { disabled } = editing, midnight = window.to === '24:00';
  const set = (patch: Partial<TimeWindow>) => editing.edit(setCore<TimeWindow>(editing.root, window.id, core => ({ ...core, ...patch })));
  return <div className={styles.fields}>
    <fieldset className={`${styles.wide} ${styles.choices}`} disabled={disabled}><legend className={styles.label}>{t('Days')}</legend>{WEEKDAYS.map((day, i) => <label key={day}><input type="checkbox" checked={window.weekdays.includes(i + 1)}
      onChange={event => set({ weekdays: event.currentTarget.checked ? [...window.weekdays, i + 1].sort((a, b) => a - b) : window.weekdays.filter(item => item !== i + 1) })}/>{t(day)}</label>)}</fieldset>
    <Field label={t('From')}><input type="time" value={window.from} disabled={disabled} onChange={event => set({ from: event.currentTarget.value })}/></Field>
    {!midnight && <Field label={t('To')}><input type="time" value={window.to} disabled={disabled} onChange={event => set({ to: event.currentTarget.value })}/></Field>}
    <label className={`${styles.wide} ${styles.check}`}><input type="checkbox" disabled={disabled} checked={midnight} onChange={event => set({ to: event.currentTarget.checked ? '24:00' : '18:00' })}/>{t('Until midnight')}</label>
    <Problem editing={editing} id={window.id} name={name}/>
    <p className={`${styles.wide} ${styles.meta}`}>{t('In this time zone: {0}', editing.timezone)}</p>
  </div>;
}
const GROUP_TEXT: Readonly<Record<'AND' | 'OR', string>> = { AND: 'All of these must be met', OR: 'Any one of these is enough' };
/** The controls that put something new in a group (or beside a condition that is not in one yet). A step that would pass the limits of a condition is not offered. */
function AddButtons({ editing, group }: Edits & { group: string | null }) {
  const { t } = useLocale(), ids = idMaker(editing.root), fresh = () => startingPredicate(ids('c'), editing.capabilities);
  const one = fresh(), first = fresh(), nested: DraftNode = { op: 'OR', id: ids('g'), nodes: [first, fresh()] };
  const window: DraftNode = { op: 'DURING', id: ids('w'), weekdays: [1, 2, 3, 4, 5], from: '09:00', to: '18:00' };
  const add = (node: DraftNode, label: string, said: string, focus: string) => {
    const next = addCards(editing.root, group, [node]);
    return <button type="button" className={styles.add} disabled={editing.disabled || !fits(next)} onClick={() => editing.edit(next, said, focus)}><Icon size={14} stroke={2}>{paths.plus}</Icon>{label}</button>;
  };
  return <div className={styles.adds}>
    {add(one, t('Add a condition'), t('Condition added.'), `[data-card="${one.id}"] [data-metric]`)}
    {add(nested, t('Add a group'), t('Group added.'), `[data-card="${first.id}"] [data-metric]`)}
    {add(window, t('Add days and times'), t('Days and times added.'), `[data-card="${window.id}"] input`)}
  </div>;
}
export function ConditionCard({ editing, node, path, siblings }: Edits & { node: DraftNode; /** "2.1": the place of the card, as its name says it. Empty for the whole condition. */ path: string;
  /** Its place in its own group, and the card beside it; null for the whole condition. */ siblings: { readonly at: number; readonly count: number; readonly beside: string | null } | null }) {
  const { t } = useLocale(), { modifiers, core } = unwrap(node), { root, disabled, edit, issues } = editing, group = core.op === 'AND' || core.op === 'OR' ? core as DraftGroup : null;
  const name = (group ? t('Group {0}', path) : core.op === 'DURING' ? t('Days and times {0}', path) : t('Condition {0}', path)).trim(), at = `[data-card="${core.id}"]`;
  const without = siblings ? changeCard(root, core.id, () => null) : null, negated = addNot(root, core.id), held = addHold(root, core.id, String(Math.max(30, editing.checkEveryMinutes)));
  const has = (op: 'NOT' | 'SUSTAINED') => modifiers.some(modifier => modifier.op === op), tight = t('At most {0} parts in {1} levels', String(EXPRESSION_LIMITS.nodes), String(EXPRESSION_LIMITS.depth));
  const move = (step: -1 | 1) => { const next = moveCard(root, core.id, step), last = step === -1 ? siblings!.at === 1 : siblings!.at === siblings!.count - 2;
    // At the end of its group the pressed arrow is no longer there to press: the other one keeps the focus.
    edit(next, t('{0} moved to place {1} of {2}.', name, String(siblings!.at + step + 1), String(siblings!.count)), `${at} [data-move="${last ? -step : step}"]`); };
  return <div className={styles.card} data-card={core.id} role="group" aria-label={name}>
    <div className={styles.head}><strong className={styles.name}>{name}</strong>
      <span className={styles.tools}>
        {siblings && siblings.count > 1 && <>
          <button type="button" className={styles.tool} data-move="-1" disabled={disabled || siblings.at === 0} aria-label={t('Move {0} up', name)} onClick={() => move(-1)}><Icon size={16} stroke={2}>{paths.send}</Icon></button>
          <button type="button" className={`${styles.tool} ${styles.down}`} data-move="1" disabled={disabled || siblings.at === siblings.count - 1} aria-label={t('Move {0} down', name)} onClick={() => move(1)}><Icon size={16} stroke={2}>{paths.send}</Icon></button></>}
        {siblings && <button type="button" className={styles.tool} disabled={disabled} aria-label={t('Remove {0}', name)} onClick={() => edit(without, t('{0} removed.', name), `[data-card="${siblings.beside}"] :is(select, input):enabled`, '[data-add] button:enabled')}><Icon size={16} stroke={2}>{paths.trash}</Icon></button>}
      </span></div>
    {modifiers.map(modifier => <div key={modifier.id} className={styles.modifier} data-modifier={modifier.op}>
      {modifier.op === 'NOT' ? <span><strong>{t('Not')}</strong>: {t('what follows must not be so.')}</span>
        : <label>{t('At every check for at least')} <input inputMode="numeric" autoComplete="off" value={modifier.minutes} maxLength={5} disabled={disabled} aria-label={t('Minutes {0} has to hold', name)} {...issues.has(modifier.id) ? { 'aria-invalid': true as const, 'aria-describedby': `${editing.uid}-${modifier.id}` } : {}}
          onChange={event => edit(setHold(root, core.id, modifier.id, event.currentTarget.value.replace(/\D/g, '')))}/> {t('minutes')}</label>}
      <button type="button" className={styles.quiet} disabled={disabled} aria-label={modifier.op === 'NOT' ? t('Remove “not” from {0}', name) : t('Remove the time {0} has to hold', name)}
        onClick={() => edit(removeModifier(root, core.id, modifier.id), undefined, `${at} [data-modify]:enabled`)}>{t('Remove')}</button>
      <Problem editing={editing} id={modifier.id} name={name}/>
    </div>)}
    {group ? <>
      <Field label={t('How they combine')} wide><select value={group.op} disabled={disabled} onChange={event => edit(setCore<DraftGroup>(root, group.id, held => ({ ...held, op: event.currentTarget.value as 'AND' | 'OR' })))}>
        {(['AND', 'OR'] as const).map(op => <option key={op} value={op}>{t(GROUP_TEXT[op])}</option>)}</select></Field>
      <ol className={styles.members}>{group.nodes.map((child, i, all) => <li key={unwrap(child).core.id}>{i > 0 && <span className={styles.joiner} aria-hidden="true">{t(group.op === 'AND' ? 'and' : 'or')}</span>}
        <ConditionCard editing={editing} node={child} path={path ? `${path}.${i + 1}` : String(i + 1)} siblings={{ at: i, count: all.length, beside: all.length > 1 ? unwrap(all[i + 1] ?? all[i - 1]!).core.id : null }}/></li>)}</ol>
      <Problem editing={editing} id={group.id} name={name}/>
      <div data-add={group.id}><AddButtons editing={editing} group={group.id}/></div>
    </> : core.op === 'DURING' ? <WindowFields editing={editing} window={core} name={name}/> : <PredicateFields editing={editing} p={core as DraftPredicate} name={name}/>}
    <div className={styles.adds}>
      {!has('NOT') && <button type="button" className={styles.quiet} data-modify="NOT" title={fits(negated) ? undefined : tight} disabled={disabled || !fits(negated)} aria-label={t('Add “not” to {0}', name)} onClick={() => edit(negated, t('“Not” added to {0}.', name), `${at} [data-modifier="NOT"] button`)}>{t('Add “not”')}</button>}
      {core.op !== 'DURING' && !has('SUSTAINED') && <button type="button" className={styles.quiet} data-modify="SUSTAINED" title={fits(held) ? undefined : tight} disabled={disabled || !fits(held)} aria-label={t('Has to hold for a time: {0}', name)}
        onClick={() => edit(held, undefined, `${at} [data-modifier="SUSTAINED"] input`)}>{t('Has to hold for a time')}</button>}
    </div>
  </div>;
}

export function ConditionEditor({ draft, onChange, checkEveryMinutes, timezone, capabilities, owner, account, issues = null, disabled = false }: { draft: DraftNode; onChange(draft: DraftNode): void; checkEveryMinutes: number;
  timezone: string; capabilities: Capabilities; /** The wallet the automation will belong to: the only one its conditions read. */ owner: WorkflowOwner; /** The signed-in session, so two of them never share a read. */ account: string;
  /** What is missing, once the person tried to go on (`checkDraft`). */ issues?: ReadonlyMap<string, DraftIssue> | null; disabled?: boolean }) {
  const { t, language } = useLocale(), uid = useId(), box = useRef<HTMLDivElement | null>(null), [said, setSaid] = useState('');
  const own = (node: DraftNode): boolean => { const { core } = unwrap(node); return core.op === 'IS' ? ['HOLDING', 'POSITION'].includes(subjectKind(core.metric)) : core.op !== 'DURING' && core.nodes.some(own); };
  const portfolio = useOwnerPortfolio(owner, account, own(draft));
  const edit: Editing['edit'] = (next, words, ...focus) => {
    if (!next || disabled) return;
    onChange(next);
    if (words) setSaid(words);
    if (focus.length) requestAnimationFrame(() => { for (const selector of focus) { const target = box.current?.querySelector<HTMLElement>(selector); if (target) { target.focus(); return; } } });
  };
  const editing: Editing = { root: draft, uid, disabled, capabilities, owner, portfolio, timezone, checkEveryMinutes, issues: issues ?? walletIssues(draft, owner.namespace), edit };
  const { text: sentence, complete } = draftSentence(draft, checkEveryMinutes, language, timezone), { core } = unwrap(draft), full = !fits(addCards(draft, null, [newPredicate('flofi-probe')]));
  return <div ref={box} className={styles.editor} data-condition-editor="">
    <p className={styles.announce} role="status">{said}</p>
    <ConditionCard editing={editing} node={draft} path="" siblings={null}/>
    {/* One condition alone is no group yet: the next one makes it "all of these". A group with a modifier is joined from outside too. */}
    {(core.op === 'IS' || core.op === 'DURING' || core !== draft) && <div data-add=""><AddButtons editing={editing} group={null}/></div>}
    {full && <p className={styles.note}>{t('This condition is as long as one can be: at most {0} comparisons, {1} parts and {2} levels.', String(EXPRESSION_LIMITS.predicates), String(EXPRESSION_LIMITS.nodes), String(EXPRESSION_LIMITS.depth))}</p>}
    <section className={styles.sentence} aria-label={t('What FloFi will evaluate')} tabIndex={0} data-complete={complete ? 'true' : 'false'}>
      <strong className={styles.label}>{t('What FloFi will evaluate')}</strong>
      <p>{t('If {0}', sentence)}</p>
      {!complete && <p className={styles.note}>{t('“…” marks what is still missing.')}</p>}
    </section>
  </div>;
}
