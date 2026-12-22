// SPDX-License-Identifier: AGPL-3.0-only
'use client';
/**
 * BUILD-FLOFI-AUTOMATION-CANVAS-001: the Canvas's Automation card and the Editor's primary action while that card is on the Canvas. One card
 * holds the three existing automation kinds; it says WHEN, and the operation card it is linked to says WHAT. It reuses the Canvas card's own
 * design system (the Batch Payment card's fields, notes and buttons) and the Automations page's shared wording (`automations/explain.ts`).
 *
 * A draft authors the engine's own input; a created (or opened) automation shows the server's view of the rule and runs the engine's own
 * operations. Nothing here simulates, signs or sends: "Create automation" prepares no transaction, and a proposal is reviewed and signed on
 * /approve exactly as before.
 */
import { Handle, Position, type NodeProps } from '@xyflow/react';
import { useId, type ReactNode } from 'react';
import { EXECUTION_ROUTES, type RouteAction } from '../automations/assets';
import type { AutomationKind } from '../automations/definition';
import { actionText, conditionText, formatWhen, KIND_LABEL, scheduleText, STATE_LABEL, tokenLabel, WEEKDAYS } from '../automations/explain';
import { CARD_CONDITION_LABEL, CARD_TIME_ZONES, canvasUnsupported, cardSchedulePatch, AUTOMATION_CARD_KINDS, type AutomationCard, type CardAsset, type CardCondition } from '../domain/canvas-automation';
import { quoteOfNetwork } from '../automations/assets';
import { NETWORKS } from '../engine/strategy-engine';
import { useLocale } from '../i18n/locale';
import { ActionIcon } from './action-icon';
import { AutomationTokenPicker, TokenRouteNote, WatchTokens } from './automation-token-picker';
import { useCanvasAutomation, type CanvasAutomationController } from '../state/canvas-automation';
import { WATCH_MAX } from '../domain/automation-token';

const CONDITIONS = Object.keys(CARD_CONDITION_LABEL) as CardCondition[];
/** What a route step trades, as the Automations page words an action: amount, pair and network. */
function routeLabel(route: RouteAction, tr: (value: string) => string): string {
  if (route.asset === 'TOKEN') {
    const token = tokenLabel({ mint: route.token.mint, symbol: route.token.symbol }), quote = quoteOfNetwork(route.network) ?? '';
    return `${route.amount} ${route.side === 'BUY' ? `${quote} → ${token}` : `${token} → ${quote}`} · ${tr(NETWORKS[route.network]?.label ?? route.network)}`;
  }
  const pair = EXECUTION_ROUTES[route.asset].find(item => item.network === route.network && (route.asset !== 'BTC' || item.quote === route.quote));
  const network = tr(NETWORKS[route.network]?.label ?? route.network);
  if (!pair) return `${route.amount} · ${network}`;
  const [from, to] = route.side === 'BUY' ? [pair.quote, pair.base] : [pair.base, pair.quote];
  return `${route.amount} ${from} → ${to} · ${network}`;
}

function Field({ label, children }: { label: string; children: (id: string) => ReactNode }) {
  const id = useId();
  return <div className="composer-recipient"><label htmlFor={id}>{label}</label>{children(id)}</div>;
}
/**
 * BUILD-FLOFI-UX-POLISH-001 (P07): a choice among a few named options, each visible in full (the card's type, its time zone): a group of radio
 * buttons drawn as pills, like the card's assets. The same value as the select it replaces; nothing else about the card changes.
 */
function Choice<T extends string>({ legend, value, options, disabled, onChange }: { legend: string; value: T; options: readonly { readonly value: T; readonly label: string }[];
  disabled: boolean; onChange(value: T): void }) {
  const name = useId();
  return <fieldset className="automation-card-choice" disabled={disabled}><legend>{legend}</legend>
    {options.map(option => <label key={option.value} data-on={option.value === value || undefined}>
      <input type="radio" name={name} value={option.value} checked={option.value === value} onChange={() => onChange(option.value)}/>{option.label}</label>)}
  </fieldset>;
}
/** The card's time zone: Brazil or Lisbon; a zone given elsewhere (the chat, the Automations page) stays offered as it is. */
function ZoneChoice({ value, disabled, edit }: { value: string; disabled: boolean; edit: CanvasAutomationController['edit'] }) {
  const { t: tr } = useLocale();
  const options = CARD_TIME_ZONES.map(zone => ({ value: zone.value, label: tr(zone.label) }));
  return <Choice legend={tr('Time zone')} value={value} disabled={disabled} onChange={timezone => edit({ timezone })}
    options={options.some(option => option.value === value) ? options : [...options, { value, label: value || tr('Not set') }]}/>;
}
/** Frequency, day, time and time zone: the engine's schedule. A created automation keeps its time zone (a schedule change never moves it). */
function ScheduleInputs({ card, edit, disabled, zoneLocked }: { card: AutomationCard; edit: CanvasAutomationController['edit']; disabled: boolean; zoneLocked: boolean }) {
  const { t: tr } = useLocale();
  return <><div className="batch-payment-selects automation-card-grid">
    <Field label={tr('Frequency')}>{id => <select id={id} className="composer-recipient-input" value={card.frequency} disabled={disabled} onChange={event => edit({ frequency: event.target.value as 'DAILY' | 'WEEKLY' })}>
      <option value="WEEKLY">{tr('Weekly')}</option><option value="DAILY">{tr('Daily')}</option></select>}</Field>
    {card.frequency === 'WEEKLY' && <Field label={tr('Day')}>{id => <select id={id} className="composer-recipient-input" value={card.weekday} disabled={disabled} onChange={event => edit({ weekday: event.target.value })}>
      {WEEKDAYS.map((day, index) => <option key={day} value={String(index + 1)}>{tr(day)}</option>)}</select>}</Field>}
    <Field label={tr('Time')}>{id => <input id={id} type="time" className="composer-recipient-input" value={card.time} disabled={disabled} required onChange={event => { if (event.target.value) edit({ time: event.target.value }); }}/>}</Field>
  </div>
  <ZoneChoice value={card.timezone} disabled={disabled || zoneLocked} edit={edit}/></>;
}

function DraftFields({ automation, card }: { automation: CanvasAutomationController; card: AutomationCard }) {
  const { t: tr } = useLocale();
  const { edit, paused } = automation, observable = automation.overview?.capabilities.observable ?? ['ETH', 'BTC', 'SOL'];
  const percent = card.condition === 'PERCENT_DROP' || card.condition === 'PERCENT_RISE';
  const route = card.target ? automation.routes?.get(card.target) ?? null : null;
  // A token by address is observed only where this deployment reads CoinGecko; a card that already names one keeps it.
  const watchesTokens = Boolean(automation.overview?.capabilities.tokenPrices), tokens = card.tokens ?? [];
  return <>
    <Choice legend={tr('Type')} value={card.kind} disabled={paused} options={AUTOMATION_CARD_KINDS.map(kind => ({ value: kind, label: tr(KIND_LABEL[kind]) }))}
      onChange={(kind: AutomationKind) => edit({ kind, ...kind === 'DAILY_WATCH' ? { target: null } : {} })}/>
    <div className="batch-payment-selects automation-card-grid">
      <Field label={tr('Name')}>{id => <input id={id} className="composer-recipient-input" value={card.name} maxLength={80} autoComplete="off" disabled={paused} onChange={event => edit({ name: event.target.value })}/>}</Field>
    </div>
    {card.kind === 'PRICE_TRIGGER' ? <><div className="batch-payment-selects automation-card-grid">
      <Field label={tr('Asset')}>{id => <select id={id} className="composer-recipient-input" value={card.token === undefined ? card.asset : 'TOKEN'} disabled={paused}
        onChange={event => edit(event.target.value === 'TOKEN' ? { token: null } : { asset: event.target.value as CardAsset, token: undefined })}>
        {[...new Set([card.asset, ...observable])].map(asset => <option key={asset} value={asset}>{asset}</option>)}
        {(watchesTokens || card.token !== undefined) && <option value="TOKEN">{tr('Another token')}</option>}</select>}</Field>
      <Field label={tr('Condition')}>{id => <select id={id} className="composer-recipient-input" value={card.condition} disabled={paused} onChange={event => edit({ condition: event.target.value as CardCondition })}>
        {CONDITIONS.map(condition => <option key={condition} value={condition}>{tr(CARD_CONDITION_LABEL[condition])}</option>)}</select>}</Field>
      {percent ? <>
        <Field label={tr('Reference price (USD)')}>{id => <input id={id} className="composer-recipient-input numeric" inputMode="decimal" autoComplete="off" maxLength={24} value={card.reference} disabled={paused}
          onChange={event => edit({ reference: event.target.value.trim() })}/>}</Field>
        <Field label={tr('Percent')}>{id => <input id={id} className="composer-recipient-input numeric" inputMode="decimal" autoComplete="off" maxLength={8} value={card.percent} disabled={paused}
          onChange={event => edit({ percent: event.target.value.trim() })}/>}</Field>
      </> : <Field label={tr('Target price (USD)')}>{id => <input id={id} className="composer-recipient-input numeric" inputMode="decimal" autoComplete="off" maxLength={24} value={card.threshold} disabled={paused}
        onChange={event => edit({ threshold: event.target.value.trim() })}/>}</Field>}
      <Field label={tr('Check every (minutes)')}>{id => <input id={id} className="composer-recipient-input numeric" inputMode="numeric" autoComplete="off" maxLength={4} value={card.every} disabled={paused}
        onChange={event => edit({ every: event.target.value.replace(/\D/g, '') })}/>}</Field>
    </div>
    {card.token !== undefined && <AutomationTokenPicker value={card.token} disabled={paused} onChange={token => edit({ token })}/>}
    <ZoneChoice value={card.timezone} disabled={paused} edit={edit}/></> : <ScheduleInputs card={card} edit={edit} disabled={paused} zoneLocked={false}/>}
    {card.kind === 'DAILY_WATCH' ? <fieldset className="automation-card-watch"><legend>{tr('Assets')}</legend>
      {observable.map(asset => <label key={asset}><input type="checkbox" checked={card.watch.includes(asset as CardAsset)} disabled={paused || !card.watch.includes(asset as CardAsset) && card.watch.length + tokens.length >= WATCH_MAX}
        onChange={event => edit({ watch: event.target.checked ? [...card.watch, asset as CardAsset] : card.watch.filter(item => item !== asset) })}/> {asset}</label>)}
      {(watchesTokens || tokens.length > 0) && <WatchTokens tokens={tokens} listed={card.watch.length} disabled={paused} onChange={next => edit({ tokens: next.length ? next : undefined })}/>}
    </fieldset> : <><p className="composer-quote-note automation-card-operation" data-linked={route ? 'true' : 'false'}>
      <span>{tr('Operation')}</span>{' '}
      {route ? <>{routeLabel(route, tr)} <button type="button" className="composer-amount-cancel" disabled={paused} onClick={() => automation.link(null)}>{tr('Disconnect')}</button></>
        : tr(card.kind === 'PRICE_TRIGGER' ? 'Notify me only' : 'Not connected')}
    </p>
    {route?.asset === 'TOKEN' && <TokenRouteNote route={automation.tokenRoute} onAlert={watchesTokens && !paused ? () => edit({ kind: 'PRICE_TRIGGER', target: null, token: route.token }) : undefined}/>}</>}
  </>;
}

function RuleFields({ automation, card }: { automation: CanvasAutomationController; card: AutomationCard }) {
  const { t: tr, language } = useLocale();
  const { rule, pending, busy, paused } = automation;
  if (!rule) return null;
  const unsupported = canvasUnsupported(rule), editable = !unsupported && Boolean(rule.schedule) && (rule.state === 'ACTIVE' || rule.state === 'PAUSED') && !rule.attention;
  const dirty = cardSchedulePatch(card, rule) !== null;
  const watched = rule.watch ? [...rule.watch.assets, ...(rule.watch.tokens ?? []).map(tokenLabel)].join(' / ') : null;
  const locked = busy || paused;
  return <>
    <dl className="automation-card-facts">
      {/* The name and type are facts of the card itself, so every presentation of the Canvas shows them. */}
      <div><dt>{tr('Name')}</dt><dd>{rule.name}</dd></div>
      <div><dt>{tr('Type')}</dt><dd>{tr(KIND_LABEL[rule.kind])}</dd></div>
      {rule.schedule && !editable && <div><dt>{tr('When')}</dt><dd>{scheduleText(rule, language)}</dd></div>}
      {rule.condition && <div><dt>{tr('Condition')}</dt><dd>{conditionText(rule.condition, language)} · {tr('checked every {0} min', String(rule.condition.checkEveryMinutes))}</dd></div>}
      {watched && <div><dt>{tr('Assets')}</dt><dd>{watched}</dd></div>}
      {rule.kind !== 'DAILY_WATCH' && <div><dt>{tr('Operation')}</dt><dd>{rule.executionMode === 'DELEGATED_WITH_LIMITS' && !rule.action ? tr('Multi-step workflow (see Automatic within limits)') : actionText(rule.action, language)}</dd></div>}
      <div><dt>{tr('Next evaluation')}</dt><dd>{rule.nextEvaluationAt ? formatWhen(rule.nextEvaluationAt, rule.timezone, language) : '—'}</dd></div>
      {pending.length > 0 && <div><dt>{tr('Waiting for you')}</dt><dd>{tr('{0} pending proposal(s)', String(pending.length))}</dd></div>}
    </dl>
    {editable && <ScheduleInputs card={card} edit={automation.edit} disabled={locked} zoneLocked/>}
    {unsupported && <p className="composer-quote-note" role="note">{tr(unsupported)}</p>}
    {rule.attention && <p className="composer-amount-error" role="status">{tr('This automation needs your attention in Automations.')}</p>}
    <div className="composer-amount-actions">
      {dirty && <button type="button" className="composer-amount-cancel" disabled={locked}
        onClick={() => automation.edit({ frequency: rule.schedule!.frequency, weekday: String(rule.schedule!.weekday ?? card.weekday), time: rule.schedule!.time })}>{tr('Discard changes')}</button>}
      {rule.state === 'ACTIVE' && <button type="button" className="composer-amount-review" disabled={locked} onClick={() => automation.setState('PAUSE')}>{tr('Pause')}</button>}
      {rule.state === 'PAUSED' && rule.executionMode !== 'DELEGATED_WITH_LIMITS' && <button type="button" className="composer-amount-review" disabled={locked} onClick={() => automation.setState('RESUME')}>{tr('Resume')}</button>}
      {rule.state !== 'ARCHIVED' && <button type="button" className="composer-amount-cancel" disabled={locked} onClick={() => automation.setState('ARCHIVE')}>{tr('Cancel automation')}</button>}
    </div>
  </>;
}

/** The React Flow node. It is not a workflow step: the workflow, its hash, its simulation and its Review are exactly what they are without it. */
export function AutomationCardNode({ data }: NodeProps) {
  const { t: tr } = useLocale();
  const automation = useCanvasAutomation(), card = automation?.card;
  if (!automation || !card) return null;
  const { rule, action, message } = automation;
  const bound = Boolean(card.ruleId), kind = rule?.kind ?? card.kind;
  const telegram = automation.overview?.telegram;
  const status = bound ? rule ? { kind: rule.state === 'ACTIVE' ? 'configured' : rule.state === 'PAUSED' ? 'attention' : 'draft', label: STATE_LABEL[rule.state] ?? rule.state } : null
    : { kind: 'draft', label: 'Draft' };
  return <div className={`flow-card composer-card automation-canvas-card${data.connecting ? ' active' : ''}`} data-automation-kind={kind} data-automation-state={rule?.state ?? 'DRAFT'} role="group" aria-label={tr('Automation')}>
    <div className="composer-card-head">
      <strong className="composer-action-title"><span className="composer-action-name">{tr('Automation')}</span><ActionIcon action="automation"/></strong>
      <span className="composer-metadata">{tr(KIND_LABEL[kind])}</span>
      <span className="composer-head-tools nodrag nopan">
        <button type="button" className="composer-amount-cancel automation-card-remove" aria-label={tr('Remove the Automation card')} title={tr(bound ? 'Remove from the Canvas (the automation is kept)' : 'Remove the Automation card')}
          onClick={automation.remove}>×</button></span>
    </div>
    <form className="composer-amount-form automation-card-fields nodrag nopan" aria-label={tr('Automation settings')} onClick={event => event.stopPropagation()} onKeyDown={event => event.stopPropagation()}
      onSubmit={event => { event.preventDefault(); if (!action.disabled && action.kind !== 'status' && action.kind !== 'verify') automation.act(); }}>
      {bound ? <RuleFields automation={automation} card={card}/> : <DraftFields automation={automation} card={card}/>}
      {telegram?.available && <p className="composer-quote-note">{tr(telegram.linked || telegram.account?.linked && telegram.account.holdsWallet ? 'Notifications: FloFi and Telegram' : 'Notifications: FloFi')}</p>}
      {action.note && <span className="composer-amount-error" role="status">{tr(action.note)}</span>}
      {message && <span className={message.tone === 'error' ? 'composer-amount-error' : 'composer-quote-note'} role={message.tone === 'error' ? 'alert' : 'status'}>{tr(message.text, message.code ?? '')}</span>}
    </form>
    <div className="automation-card-foot">{status && <span className="composer-status" data-card-status={status.kind}><span className="composer-status-dot" aria-hidden="true"/>{tr(status.label)}</span>}</div>
    {/* The card's one link: to the operation it prepares. A watch reports only, and a created automation's operation is the server's. */}
    <Handle id="output" type="source" position={Position.Right} isConnectable={!bound && card.kind !== 'DAILY_WATCH' && !automation.paused}/>
  </div>;
}

/**
 * The Editor's primary action while the Automation card is on the Canvas: always the automation's own lifecycle operation (create it, save its
 * schedule, open a proposal's review), never Simulate, Authorize or Execute. `verification` is the Editor's existing wallet-ownership control.
 */
export function CanvasAutomationAction({ automation, verification }: { automation: CanvasAutomationController; verification?: ReactNode }) {
  const { t: tr } = useLocale();
  const { action } = automation;
  return <div className="canvas-lifecycle-control" data-automation-action={action.kind}>
    {action.kind === 'verify' ? <><p role="status">{tr(action.label)}</p>{verification}</>
      : action.kind === 'status' ? <span role="status" data-lifecycle-action="status">{tr(action.label)}</span>
        : <button type="button" className="primary" data-lifecycle-action={`automation-${action.kind}`} disabled={action.disabled} aria-busy={automation.busy || undefined} onClick={automation.act}>{tr(action.label)}</button>}
    {action.kind === 'create' && action.note && <p role="status">{tr(action.note)}</p>}
  </div>;
}
