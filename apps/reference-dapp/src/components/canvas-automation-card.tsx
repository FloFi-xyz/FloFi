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
import { lazy, Suspense, useId, useRef, useState, type ReactNode } from 'react';
import { EXECUTION_ROUTES, type RouteAction } from '../automations/assets';
import type { AutomationKind } from '../automations/definition';
import { actionText, conditionText, KIND_LABEL, nextCheckText, RECURRING_PLAN, ruleKindLabel, scheduleText, STATE_LABEL, tokenLabel, WEEKDAYS } from '../automations/explain';
import { planText } from '../automations/plan';
import { newPredicate, ruleCondition, ruleConditionText, type DraftIssue, type DraftNode, type DraftPrice } from '../domain/condition-draft';
import { CARD_CONDITION_LABEL, canvasUnsupported, cardCondition, cardSchedulePatch, AUTOMATION_CARD_KINDS, type AutomationCard, type CardAsset, type CardCondition } from '../domain/canvas-automation';
import { observedOf, tokenStrategyAsset, quoteOfNetwork } from '../automations/assets';
import { NETWORKS } from '../engine/strategy-engine';
import { useLocale } from '../i18n/locale';
import { ActionIcon } from './action-icon';
import { TokenIdentity, TokenRouteNote } from './automation-token-picker';
import { AccountTelegram } from './automations-workspace';
import { AutomaticStatus } from './automatic-list';
import { currentFloFiPrivy } from '../accounts/privy-context';
import { useCanvasAutomation, type CanvasAutomationController } from '../state/canvas-automation';
import { SOLANA_MAINNET_TOKENS } from '@defi-workflow-engine/action-registry';
import { MARKET_ASSETS } from '../domain/market-overview';
import { nativeCoinOf, networkIdentity } from '../domain/network-registry';
import { solanaDisplayAsset } from '../domain/solana-asset-catalog';
import { AssetPicker, PICKER_EXIT_MS } from '../appv2/asset-picker';
import { Icon, paths } from '../appv2/icons';
import { Dropdown } from '../appv2/settings-select';
import { TokenChip, useClosingPanel } from './composer-card';
import { Choice, ZoneChoice } from './zone-choice';
import { ChosenDays, FirstDateInput, ScheduleOutlook } from './schedule-fields';
import { EMPTY_CALENDAR, fieldsOfSchedule, FREQUENCY_LABEL, withFrequency } from '../domain/schedule-fields';
import { FREQUENCIES, type Frequency } from '../automations/schedule';
import { unsupportedSwapMint } from '../state/automation-tokens';
import { WATCH_MAX, TOKEN_NETWORKS, automationToken, sameToken, tokenNetwork, tokenSwapAsset, routeOfToken, type AutomationToken } from '../domain/automation-token';

/** The editor of a condition with several parts is loaded when one is written. */
const CONDITION_EDITOR = '.automation-card-condition :is(select, input, button):not([disabled])', CONDITION_FIELD = '.automation-card-grid [role="combobox"]:not([disabled])';
/** Where the keyboard goes on after a button that leaves with what it opened or closed: the first control of what took its place, once that is drawn (the editor is loaded on first use). */
function focusNext(from: HTMLElement, selector: string): void {
  const card = from.closest('.automation-canvas-card');
  let tries = 60;
  const look = () => { const next = card?.querySelector<HTMLElement>(selector); if (next && !(from.isConnected && card!.contains(from))) next.focus(); else if (tries-- > 0) requestAnimationFrame(look); };
  requestAnimationFrame(look);
}
/** The card's own short names, as it always had them. */
const CARD_FREQUENCY: Readonly<Partial<Record<Frequency, string>>> = { DAILY: 'Daily', WEEKLY: 'Weekly' };
const ConditionEditor = lazy(() => import('./condition-editor').then(module => ({ default: module.ConditionEditor })));
const CONDITIONS = Object.keys(CARD_CONDITION_LABEL) as CardCondition[];
/** BUILD-FLOFI-PRODUCT-FIX-008 (P03): a condition as its direction and its unit; the words are the option's name and tooltip. */
const ConditionMark = ({ condition }: { condition: CardCondition }) => <span className="automation-condition-mark" data-direction={condition === 'PRICE_ABOVE' || condition === 'PERCENT_RISE' ? 'up' : 'down'}>
  <Icon size={14} stroke={2.2}>{paths.send}</Icon><b>{condition.startsWith('PERCENT') ? '%' : '$'}</b></span>;
const HOURS = Array.from({ length: 24 }, (_, hour) => String(hour).padStart(2, '0')), MINUTES = Array.from({ length: 60 }, (_, minute) => String(minute).padStart(2, '0'));
const plainOptions = (values: readonly string[]) => values.map(value => ({ value, label: value }));
const MONTH_DAYS = Array.from({ length: 31 }, (_, day) => String(day + 1));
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
/** A field whose value is one of FloFi's dropdown options (the same component as the cards' settings). */
function Choices({ label, value, options, disabled, onChange }: { label: string; value: string; options: Parameters<typeof Dropdown>[0]['options']; disabled: boolean; onChange(value: string): void }) {
  return <div className="composer-recipient"><span className="automation-card-label" aria-hidden="true">{label}</span><Dropdown fill name={label} value={value} options={options} disabled={disabled} onChange={onChange}/></div>;
}
/** Frequency, day, time and time zone: the engine's schedule. A created automation keeps its time zone (a schedule change never moves it). */
function ScheduleInputs({ card, edit, disabled, zoneLocked }: { card: AutomationCard; edit: CanvasAutomationController['edit']; disabled: boolean; zoneLocked: boolean }) {
  const { t: tr } = useLocale();
  const [hour = '09', minute = '00'] = card.time.split(':');
  const calendar = card.calendar ?? EMPTY_CALENDAR;
  return <><div className="batch-payment-selects automation-card-grid">
    <Choices label={tr('Frequency')} value={card.frequency} disabled={disabled} onChange={value => edit(withFrequency(card, value as Frequency, card.timezone, Date.now()))}
      options={FREQUENCIES.map(value => ({ value, label: tr(CARD_FREQUENCY[value] ?? FREQUENCY_LABEL[value]) }))}/>
    {card.frequency === 'BIWEEKLY' && <div className="composer-recipient"><span className="automation-card-label" aria-hidden="true">{tr('First date')}</span><span className="automation-card-date"><FirstDateInput key={card.key} className="composer-recipient-input" value={calendar.from} timezone={card.timezone} disabled={disabled} onChange={from => edit({ calendar: { ...calendar, from } })}/></span></div>}
    {card.frequency === 'MONTHLY' && <Choices label={tr('Day of the month')} value={calendar.monthDay} disabled={disabled} onChange={monthDay => edit({ calendar: { ...calendar, monthDay } })} options={plainOptions(MONTH_DAYS)}/>}
    {card.frequency === 'WEEKLY' && <Choices label={tr('Day')} value={card.weekday} disabled={disabled} onChange={weekday => edit({ weekday })}
      options={WEEKDAYS.map((day, index) => ({ value: String(index + 1), label: tr(day).replace(/-feira$/, '') }))}/>}
    <div className="composer-recipient" role="group" aria-label={tr('Time')}><span className="automation-card-label" aria-hidden="true">{tr('Time')}</span>
      <span className="automation-card-time"><Dropdown fill name={tr('Hour')} value={hour} disabled={disabled} options={plainOptions(HOURS)} onChange={next => edit({ time: `${next}:${minute}` })}/>
        <span aria-hidden="true">:</span><Dropdown fill name={tr('Minute')} value={minute} disabled={disabled} options={plainOptions(MINUTES)} onChange={next => edit({ time: `${hour}:${next}` })}/></span></div>
  </div>
  {card.frequency === 'CUSTOM' && <ChosenDays key={card.key} calendar={calendar} time={card.time} disabled={disabled} onChange={next => edit({ calendar: next })}/>}
  <ZoneChoice value={card.timezone} disabled={disabled || zoneLocked} onChange={timezone => edit({ timezone })}/>
  <ScheduleOutlook fields={card} timezone={card.timezone} next={!card.ruleId}/></>;
}

type PanelRules = { readonly id: string; readonly networkKey: string; readonly networks: readonly string[]; readonly symbol: string; readonly selected: string;
  /** Whether exact tokens can be named here at all (a price needs CoinGecko); without it only the network's own coin is offered. */ readonly exact: boolean;
  readonly native: string; readonly nativeAllowed: boolean; chooseNative(): void; accept(token: AutomationToken): boolean; choose(token: AutomationToken): void;
  /** The verified Solana list's own filter: its rows know their token program. */
  readonly solana?: (asset: { readonly native: boolean; readonly mint: string; readonly decimals: number; readonly symbol: string; readonly program?: string | undefined }) => boolean;
  readonly coins?: Parameters<typeof AssetPicker>[0]['coins'];
  /** Absent where the network is the linked operation's. */ browse?: ((key: string | null) => void) | undefined; collapse(): void };
/** The network an automation asset's native coin is browsed on, and the coin of a network. */
const nativeOf = (key: string | null | undefined) => key ? nativeCoinOf(key)?.symbol ?? '' : 'ETH';
/** The Canvas's own token selector beside the card, for any asset field of it: the networks' catalogs, a search by address, and the network's native coin. */
function assetPanel({ id, networkKey, networks, symbol, selected, exact, native, nativeAllowed, chooseNative, accept, choose, solana, coins, browse, collapse }: PanelRules) {
  const network = tokenNetwork(networkKey), pick = (token: AutomationToken | null) => { if (token && accept(token)) choose(token); };
  return <AssetPicker id={id} kind="token" symbol={symbol} selectedReference={selected} coins={coins}
    network={network?.label ?? 'Bitcoin'} networks={networks} unavailable={[]} closing={false}
    chooseNetwork={browse ? label => browse(networkIdentity(label)?.key ?? null) : undefined} collapse={collapse}
    tokens={nativeAllowed ? [native] : []} chooseShortcut={chooseNative}
    discovery={network && exact ? { network: network.key, accept, choose: pick } : undefined}
    search={!network || !exact ? undefined : network.key === 'solana' ? { source: 'solana', accept: asset => asset.native ? nativeAllowed : solana ? solana(asset)
      : accept({ network: 'solana', mint: asset.mint, decimals: asset.decimals, symbol: asset.symbol }) } : { source: 'catalog', chain: network.chain, accept: asset => {
      if (asset.kind === 'NATIVE') return nativeAllowed && asset.symbol === native;
      return Boolean(asset.address) && accept({ network: network.key, mint: asset.address!, decimals: asset.decimals, symbol: asset.symbol });
    } }}
    chooseAsset={asset => asset.kind === 'NATIVE' ? chooseNative() : pick(network && asset.address ? automationToken(network.key, { ...asset, address: asset.address }) : null)}
    chooseReference={reference => {
      if (reference === 'SOL') return chooseNative();
      const [mint, decimals] = reference.split('@');
      if (mint) pick(automationToken('solana', { address: mint, decimals: Number(decimals), symbol: solanaDisplayAsset(mint)?.symbol ?? null }));
    }}/>;
}
const Chevron = () => <svg viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true"><path d="m3 4 3 3 3-3"/></svg>;
const PILL = 'composer-token-chip composer-equity-pill composer-token-pill nodrag nopan';
/** Whether a price rule may name exact tokens, and the networks its assets are browsed on (Bitcoin only while its price can be read). */
function priceAssets(automation: CanvasAutomationController) {
  const capabilities = automation.overview?.capabilities, observable = capabilities?.observable ?? ['ETH', 'SOL', 'BTC'];
  return { observable, exact: !capabilities || automation.watchTokenSearch, networks: [...TOKEN_NETWORKS.map(network => network.label), ...observable.includes('BTC') ? ['Bitcoin'] : []] };
}

/** The swap panel beside a draft. Browsing another chain never mutates the card. Only picking an exact row edits it. */
function useAutomationPicker(automation: CanvasAutomationController, card: AutomationCard) {
  const { t } = useLocale(), id = useId(), trigger = useRef<HTMLButtonElement>(null);
  const [browse, setBrowse] = useState<string | null>(null);
  const price = card.kind === 'PRICE_TRIGGER', route = card.target && !automation.plan ? automation.routes?.get(card.target) : null;
  const purchase = !price && !route ? card.purchase : undefined;
  const token = price ? card.token : route?.asset === 'TOKEN' ? route.token : purchase && 'mint' in purchase ? purchase : undefined;
  const listed = price ? card.token === undefined ? card.asset : undefined : route?.asset ?? (purchase && 'native' in purchase ? purchase.native : undefined);
  const symbol = token ? token.symbol ?? t('Token') : listed ?? '';
  const current = token?.network ?? (listed === 'BTC' ? 'bitcoin' : route?.network ?? purchase?.network ?? (listed === 'SOL' ? 'solana' : 'base'));
  // The operation may have changed network while the saved observation still refers to its old token.
  const destination = route ? route.asset === 'BTC' ? 'bitcoin' : route.network : current;
  const disabled = automation.paused || automation.busy || Boolean(card.target && !automation.plan && (!route || !price && (route.side !== 'BUY' || route.asset === 'BTC')));
  const field = <Field label={t(price ? 'Asset' : 'Token')}>{fieldId => <button ref={trigger} id={fieldId} type="button" disabled={disabled}
    className={PILL} aria-expanded={Boolean(browse)} aria-controls={id} onClick={() => setBrowse(browse ? null : destination)}>
    {symbol ? <TokenChip symbol={symbol} network={networkIdentity(current)?.name ?? current} address={token?.mint}/>
      : <span className="composer-token-chip" data-empty=""><span className="composer-amount-token">{t('Select')}</span></span>}
    <Chevron/>
  </button>}</Field>;
  const watches = priceAssets(automation), exact = !price || watches.exact;
  const network = tokenNetwork(browse), native = nativeOf(browse), observed = watches.observable.find(asset => asset === native);
  const nativeAllowed = !price || observed !== undefined && (!route || route.asset !== 'TOKEN' && observedOf(route.asset) === native);
  const accept = (item: AutomationToken) => {
    if (item.network !== network?.key || !exact) return false;
    if (price) return !route || Boolean(routeOfToken(route, item));
    if (item.network === 'solana') return item.mint !== SOLANA_MAINNET_TOKENS.USDC.mint && item.decimals <= 18 && !unsupportedSwapMint(item.mint);
    const asset = tokenSwapAsset(item);
    return Boolean(asset && asset !== quoteOfNetwork(item.network));
  };
  const picker = browse && (!route || browse === destination) && !disabled && assetPanel({ id, networkKey: browse, symbol: current === browse ? symbol : '',
    selected: current !== browse ? '' : token ? tokenStrategyAsset(token) : symbol, exact, native, nativeAllowed, accept,
    networks: route ? [network?.label ?? 'Bitcoin'] : price ? watches.networks : TOKEN_NETWORKS.map(item => item.label), browse: route ? undefined : setBrowse,
    collapse: () => { setBrowse(null); trigger.current?.focus({ preventScroll: true }); },
    chooseNative: () => {
      if (!nativeAllowed) return;
      if (price) { if (observed) automation.edit({ asset: observed, token: undefined }); }
      else if (network && native !== 'BTC') automation.choosePurchase({ network: network.key, native });
    },
    choose: item => { if (price) automation.edit({ token: item }); else automation.choosePurchase(item); },
    ...price ? {} : { solana: asset => asset.program !== 'TOKEN_2022' && asset.mint !== SOLANA_MAINNET_TOKENS.USDC.mint && !unsupportedSwapMint(asset.mint) } });
  return { field, token, panel: useClosingPanel(picker, PICKER_EXIT_MS) };
}

type Watched = { readonly asset: CardAsset } | { readonly token: AutomationToken };
/**
 * BUILD-FLOFI-PRODUCT-FIX-008 (P02): the assets of a daily watch, each shown as the Canvas shows a token, chosen in the same selector as every other card's
 * token: three at most, each replaced by pressing it or removed. All of them are shown, so an asset the deployment cannot price is never watched unseen.
 */
function useWatchPicker(automation: CanvasAutomationController, card: AutomationCard) {
  const { t } = useLocale(), id = useId(), field = useRef<HTMLFieldSetElement>(null);
  const items: readonly Watched[] = [...card.watch.map(asset => ({ asset })), ...(card.tokens ?? []).map(token => ({ token }))];
  /** `slot`: the asset being replaced, or the next one. */
  const [open, setOpen] = useState<{ readonly slot: number; readonly network: string } | null>(null);
  const disabled = automation.paused || automation.busy, { observable, exact } = priceAssets(automation);
  const write = (next: readonly Watched[]) => {
    const tokens = next.flatMap(item => 'token' in item ? [item.token] : []);
    automation.edit({ watch: next.flatMap(item => 'asset' in item ? [item.asset] : []), tokens: tokens.length ? tokens : undefined });
  };
  const keyOf = (item: Watched) => 'token' in item ? `${item.token.network}:${item.token.mint}` : item.asset;
  /** The asset the keyboard returns to: the one being replaced, then the one that took its place. Null: the next control of the field. */
  const target = useRef<string | null>(null);
  // The pressed control can leave with the change: without a target the keyboard goes on from "Add asset", or the last asset when three are held.
  const refocus = () => requestAnimationFrame(() => { const held = [...field.current?.querySelectorAll<HTMLElement>('[data-watch-key]') ?? []];
    (held.find(control => control.dataset.watchKey === target.current) ?? field.current?.querySelector<HTMLElement>('[data-watch-add]') ?? held.at(-1))?.focus({ preventScroll: true }); });
  const put = (item: Watched) => { if (!open) return; target.current = open.slot < items.length ? keyOf(item) : null; write(open.slot < items.length ? items.map((held, index) => index === open.slot ? item : held) : [...items, item]); };
  const others = items.filter((_, index) => index !== open?.slot), chosen = open ? items[open.slot] : undefined;
  // A coin is watched by its own price, whatever network the person browses: every coin with a price source is listed first, then the network's tokens.
  const homeOf = (asset: CardAsset) => asset === 'BTC' ? 'bitcoin' : asset === 'SOL' ? 'solana' : 'ethereum';
  const start = (slot: number) => { const held = items[slot] ?? items.at(-1); target.current = items[slot] ? keyOf(items[slot]!) : null; setOpen(open?.slot === slot ? null : { slot, network: held && 'token' in held ? held.token.network : 'ethereum' }); };
  const network = open?.network ?? '';
  const panel = open && !disabled && assetPanel({ id, networkKey: network, networks: TOKEN_NETWORKS.map(item => item.label), exact, native: '', nativeAllowed: false, chooseNative: () => undefined, symbol: '',
    selected: chosen && 'token' in chosen && chosen.token.network === network ? tokenStrategyAsset(chosen.token) : '',
    coins: MARKET_ASSETS.filter(coin => observable.includes(coin.symbol) && !others.some(item => 'asset' in item && item.asset === coin.symbol)).map(coin => ({ symbol: coin.symbol, name: coin.name,
      network: networkIdentity(homeOf(coin.symbol))?.name ?? coin.name, selected: Boolean(chosen && 'asset' in chosen && chosen.asset === coin.symbol), choose: () => put({ asset: coin.symbol }) })),
    accept: token => token.network === network && !others.some(item => 'token' in item && sameToken(item.token, token)),
    browse: key => { if (key) setOpen({ slot: open.slot, network: key }); }, collapse: () => { setOpen(null); refocus(); }, choose: token => put({ token }) });
  const lacksPrice = (item: Watched) => 'token' in item ? !exact : !observable.includes(item.asset);
  const node = <fieldset ref={field} className="automation-card-watch"><legend>{t('Assets')}</legend>
    {items.map((item, index) => { const token = 'token' in item ? item.token : null, symbol = token ? token.symbol ?? t('Token') : (item as { asset: CardAsset }).asset;
      const missing = lacksPrice(item);
      return <span key={keyOf(item)} className="automation-watch-asset" data-watch-asset-state={missing ? 'unpriced' : undefined}>
        <button type="button" className={PILL} data-watch-asset={token?.mint ?? symbol} data-watch-key={keyOf(item)} disabled={disabled} title={token?.mint} aria-expanded={open?.slot === index} aria-controls={id}
          aria-label={t('Replace {0}', token ? `${symbol}, ${t(tokenNetwork(token.network)!.label)}` : symbol)} onClick={() => start(index)}>
          <TokenChip symbol={symbol} {...token ? { network: networkIdentity(token.network)?.name ?? token.network, address: token.mint } : { markNetwork: homeOf((item as { asset: CardAsset }).asset) }}/></button>
        <button type="button" className="automation-watch-remove" disabled={disabled} aria-label={t('Remove {0}', symbol)} onClick={() => { setOpen(null); target.current = null; write(items.filter((_, other) => other !== index)); refocus(); }}>
          <Icon size={12} stroke={2.2}>{paths.close}</Icon></button></span>; })}
    {items.length < WATCH_MAX && <button type="button" className={PILL} data-watch-add="" disabled={disabled} aria-expanded={open?.slot === items.length} aria-controls={id} onClick={() => start(items.length)}>
      <span className="composer-token-chip" data-empty=""><Icon size={14} stroke={2}>{paths.plus}</Icon><span className="composer-amount-token">{t('Add asset')}</span></span></button>}
    <span className="automation-watch-count" aria-live="polite">{t('{0} of {1}', items.length, WATCH_MAX)}</span>
    {items.filter(lacksPrice).map(item => <span key={keyOf(item)} className="automation-watch-missing">{t('{0}: no price source', 'token' in item ? item.token.symbol ?? t('Token') : item.asset)}</span>)}
  </fieldset>;
  return { node, panel: useClosingPanel(panel, PICKER_EXIT_MS) };
}

/** The price condition already on the card, as the first part of a longer one. */
function severalOf(card: AutomationCard): DraftNode {
  const percent = card.condition === 'PERCENT_DROP' || card.condition === 'PERCENT_RISE', fall = card.condition === 'PERCENT_DROP', subject = card.token !== undefined ? { asset: 'TOKEN' as const, token: card.token } : { asset: card.asset };
  return { ...newPredicate('c1', percent ? 'PRICE_CHANGE' : 'PRICE', subject as DraftPrice), comparison: percent ? fall ? 'LTE' : 'GTE' : card.condition === 'PRICE_BELOW' ? 'LT' : 'GT', reference: percent ? card.reference : '', value: percent ? card.percent && `${fall ? '-' : ''}${card.percent}` : card.threshold };
}
/** A condition with several parts, on the card: the Automations page's own editor, over the same draft and the same check. */
function ConditionFields({ automation, card, disabled, issues }: { automation: CanvasAutomationController; card: AutomationCard; disabled: boolean; issues: ReadonlyMap<string, DraftIssue> | null }) {
  const { t: tr } = useLocale(), capabilities = automation.overview?.capabilities;
  if (!card.expression || !automation.owner || !capabilities) return <p className="composer-quote-note" role="status">{tr('Loading…')}</p>;
  return <div className="automation-card-condition nowheel">
    <Suspense fallback={<p className="composer-quote-note" role="status">{tr('Loading…')}</p>}><ConditionEditor draft={card.expression} onChange={expression => automation.edit({ expression })} checkEveryMinutes={Number(card.every)} timezone={card.timezone}
      capabilities={capabilities} owner={automation.owner} account={currentFloFiPrivy()?.userId ?? ''} issues={issues} disabled={disabled}/></Suspense>
    <Field label={tr('Check every (minutes)')}>{id => <input id={id} className="composer-recipient-input numeric" inputMode="numeric" autoComplete="off" maxLength={4} value={card.every} disabled={disabled}
      onChange={event => automation.edit({ every: event.target.value.replace(/\D/g, '') })}/>}</Field>
  </div>;
}
function DraftFields({ automation, card, picker, watch }: { picker: ReturnType<typeof useAutomationPicker>; watch: ReactNode; automation: CanvasAutomationController; card: AutomationCard }) {
  const { t: tr, language } = useLocale();
  const { edit, paused } = automation;
  const several = card.kind === 'PRICE_TRIGGER' && Boolean(card.expression);
  const percent = card.condition === 'PERCENT_DROP' || card.condition === 'PERCENT_RISE';
  const { plan } = automation, route = card.target && !plan ? automation.routes?.get(card.target) ?? null : null;
  // A token by address is observed only where this deployment reads CoinGecko.
  const watchesTokens = Boolean(automation.overview?.capabilities.tokenPrices);
  return <>
    <Choice legend={tr('Type')} value={card.kind} disabled={paused} options={AUTOMATION_CARD_KINDS.map(kind => ({ value: kind, label: tr(plan && kind === 'SCHEDULED_DCA' ? RECURRING_PLAN : KIND_LABEL[kind]) }))}
      onChange={(kind: AutomationKind) => edit({ kind, ...kind === 'DAILY_WATCH' ? { target: null }
        : kind === 'PRICE_TRIGGER' && route && !(card.token && routeOfToken(route, card.token))
          ? route.asset === 'TOKEN' ? { token: route.token } : { token: undefined, asset: observedOf(route.asset) } : {} })}/>
    <div className="batch-payment-selects automation-card-grid">
      <Field label={tr('Name')}>{id => <input id={id} className="composer-recipient-input" value={card.name} maxLength={80} autoComplete="off" disabled={paused} onChange={event => edit({ name: event.target.value })}/>}</Field>
    </div>
    {/* A repeated operation names its assets itself, and so does a condition with several parts. */}
    {card.kind === 'DAILY_WATCH' ? watch : plan && card.kind === 'SCHEDULED_DCA' || several ? null : picker.field}
    {card.kind !== 'DAILY_WATCH' && !(plan && card.kind === 'SCHEDULED_DCA' || several) && picker.token && <TokenIdentity token={picker.token}/>}
    {card.kind === 'PRICE_TRIGGER' && card.expression ? <><ConditionFields automation={automation} card={card} disabled={paused} issues={null}/>
      <button type="button" className="composer-amount-cancel" disabled={paused} onClick={event => { edit({ expression: undefined }); focusNext(event.currentTarget, CONDITION_FIELD); }}>{tr('One price condition')}</button>
    <ZoneChoice value={card.timezone} disabled={paused} onChange={timezone => edit({ timezone })}/></> : card.kind === 'PRICE_TRIGGER' ? <><div className="batch-payment-selects automation-card-grid">
      <Choices label={tr('Condition')} value={card.condition} disabled={paused} onChange={condition => edit({ condition: condition as CardCondition })}
        options={CONDITIONS.map(condition => ({ value: condition, label: tr(CARD_CONDITION_LABEL[condition]), mark: <ConditionMark condition={condition}/> }))}/>
      {percent ? <>
        <Field label={tr('Reference price (USD)')}>{id => <input id={id} className="composer-recipient-input numeric" inputMode="decimal" autoComplete="off" maxLength={24} value={card.reference} disabled={paused}
          onChange={event => edit({ reference: event.target.value.trim() })}/>}</Field>
        <Field label={tr('Target change (%)')}>{id => <input id={id} className="composer-recipient-input numeric" inputMode="decimal" autoComplete="off" maxLength={8} value={card.percent} disabled={paused}
          onChange={event => edit({ percent: event.target.value.trim() })}/>}</Field>
      </> : <Field label={tr('Target price (USD)')}>{id => <input id={id} className="composer-recipient-input numeric" inputMode="decimal" autoComplete="off" maxLength={24} value={card.threshold} disabled={paused}
        onChange={event => edit({ threshold: event.target.value.trim() })}/>}</Field>}
      <Field label={tr('Check every (minutes)')}>{id => <input id={id} className="composer-recipient-input numeric" inputMode="numeric" autoComplete="off" maxLength={4} value={card.every} disabled={paused}
        onChange={event => edit({ every: event.target.value.replace(/\D/g, '') })}/>}</Field>
    </div>
    {Boolean(automation.overview?.capabilities.conditionMetrics?.length) && <button type="button" className="composer-amount-cancel" disabled={paused} onClick={event => { edit({ expression: severalOf(card) }); focusNext(event.currentTarget, CONDITION_EDITOR); }}>{tr('Several conditions')}</button>}
    <ZoneChoice value={card.timezone} disabled={paused} onChange={timezone => edit({ timezone })}/></> : <ScheduleInputs card={card} edit={edit} disabled={paused} zoneLocked={false}/>}
    {card.kind !== 'DAILY_WATCH' && <><p className="composer-quote-note automation-card-operation" data-linked={route || plan ? 'true' : 'false'}>
      <span>{tr('Operation')}</span>{' '}
      {route || plan ? <>{plan ? planText(plan, language) : routeLabel(route!, tr)} <button type="button" className="composer-amount-cancel" disabled={paused} onClick={() => automation.link(null)}>{tr('Disconnect')}</button></>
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
  const dirty = cardSchedulePatch(card, rule) !== null, held = !unsupported && !rule.attention && (rule.state === 'ACTIVE' || rule.state === 'PAUSED') ? cardCondition(rule) : null;
  const condition = ruleCondition(rule), every = condition.kind === 'READABLE' ? condition.expression.checkEveryMinutes : null;
  const watched = rule.watch ? [...rule.watch.assets, ...(rule.watch.tokens ?? []).map(tokenLabel)].join(' / ') : null;
  const locked = busy || paused;
  return <>
    <dl className="automation-card-facts">
      {/* The name and type are facts of the card itself, so every presentation of the Canvas shows them. */}
      <div><dt>{tr('Name')}</dt><dd>{rule.name}</dd></div>
      <div><dt>{tr('Type')}</dt><dd>{tr(ruleKindLabel(rule))}</dd></div>
      {rule.schedule && !editable && <div><dt>{tr('When')}</dt><dd>{scheduleText(rule, language)}</dd></div>}
      {rule.condition && <div><dt>{tr('Condition')}</dt><dd>{conditionText(rule.condition, language)} · {tr('checked every {0} min', String(rule.condition.checkEveryMinutes))}</dd></div>}
      {condition.kind !== 'NONE' && <div><dt>{tr('Condition')}</dt><dd>{ruleConditionText(rule, language)}{every !== null && <> · {tr('checked every {0} min', String(every))}</>}</dd></div>}
      {watched && <div><dt>{tr('Assets')}</dt><dd>{watched}</dd></div>}
      {rule.kind !== 'DAILY_WATCH' && <div><dt>{tr('Operation')}</dt><dd>{rule.executionMode === 'DELEGATED_WITH_LIMITS' && !rule.action ? tr('Multi-step workflow (see Automatic within limits)') : actionText(rule.action, language)}</dd></div>}
      <div><dt>{tr('Next evaluation')}</dt><dd>{nextCheckText(rule, language)}</dd></div>
      {pending.length > 0 && <div><dt>{tr('Waiting for you')}</dt><dd>{tr('{0} pending proposal(s)', String(pending.length))}</dd></div>}
    </dl>
    {editable && <ScheduleInputs card={card} edit={automation.edit} disabled={locked} zoneLocked/>}
    {held && card.expression && <ConditionFields automation={automation} card={card} disabled={locked} issues={automation.change && !automation.change.ok ? automation.change.issues : null}/>}
    {rule.executionMode === 'DELEGATED_WITH_LIMITS' && automation.owner && <AutomaticStatus owner={automation.owner} ruleId={rule.ruleId} version={rule.version}/>}
    {unsupported && <p className="composer-quote-note" role="note">{tr(unsupported)}{(condition.kind !== 'NONE' || rule.executionMode === 'DELEGATED_WITH_LIMITS') && <> <a href="/app/automations">{tr('Open Automations')}</a></>}</p>}
    {rule.attention && <p className="composer-amount-error" role="status">{tr('This automation needs your attention in Automations.')}</p>}
    <div className="composer-amount-actions">
      {held && !card.expression && <button type="button" className="composer-amount-review" disabled={locked} onClick={event => { automation.edit(held); focusNext(event.currentTarget, CONDITION_EDITOR); }}>{tr('Edit the condition')}</button>}
      {card.expression && <button type="button" className="composer-amount-cancel" disabled={locked} onClick={event => { automation.edit({ expression: undefined, ...held ? { every: held.every } : {} }); focusNext(event.currentTarget, 'button.composer-amount-review:not([disabled])'); }}>{tr(automation.change ? 'Discard changes' : 'Close')}</button>}
      {dirty && <button type="button" className="composer-amount-cancel" disabled={locked}
        onClick={() => automation.edit(fieldsOfSchedule(rule.schedule!))}>{tr('Discard changes')}</button>}
      {rule.state === 'ACTIVE' && <button type="button" className="composer-amount-review" disabled={locked} onClick={() => automation.setState('PAUSE')}>{tr('Pause')}</button>}
      {rule.state === 'PAUSED' && rule.executionMode !== 'DELEGATED_WITH_LIMITS' && <button type="button" className="composer-amount-review" disabled={locked} onClick={() => automation.setState('RESUME')}>{tr('Resume')}</button>}
      {rule.state !== 'ARCHIVED' && <button type="button" className="composer-amount-cancel" disabled={locked} onClick={() => automation.setState('ARCHIVE')}>{tr('Cancel automation')}</button>}
    </div>
  </>;
}

/** The React Flow node. It is not a workflow step: the workflow, its hash, its simulation and its Review are exactly what they are without it. */
export function AutomationCardNode({ data }: NodeProps) {
  const automation = useCanvasAutomation(), card = automation?.card;
  return automation && card ? <Card key={card.key + card.kind + card.target + card.ruleId} automation={automation} card={card} connecting={Boolean(data.connecting)}/> : null;
}

function Card({ automation, card, connecting }: { automation: CanvasAutomationController; card: AutomationCard; connecting: boolean }) {
  const { t: tr } = useLocale(), picker = useAutomationPicker(automation, card), watch = useWatchPicker(automation, card);
  const { rule, action, message } = automation;
  const bound = Boolean(card.ruleId), kind = rule?.kind ?? card.kind, kindLabel = rule ? ruleKindLabel(rule) : automation.plan && kind === 'SCHEDULED_DCA' ? RECURRING_PLAN : KIND_LABEL[kind];
  const telegram = automation.overview?.telegram;
  const status = bound ? rule ? { kind: rule.state === 'ACTIVE' ? 'configured' : rule.state === 'PAUSED' ? 'attention' : 'draft', label: STATE_LABEL[rule.state] ?? rule.state } : null
    : { kind: 'draft', label: 'Draft' };
  return <div className="composer-token-node"><div className={`flow-card composer-card automation-canvas-card${connecting ? ' active' : ''}`} data-automation-kind={kind} data-condition={card.expression && kind === 'PRICE_TRIGGER' ? '' : undefined} data-automation-state={rule?.state ?? 'DRAFT'} role="group" aria-label={tr('Automation')}>
    <div className="composer-card-head">
      <strong className="composer-action-title"><span className="composer-action-name">{tr('Automation')}</span><ActionIcon action="automation"/></strong>
      <span className="composer-metadata">{tr(kindLabel)}</span>
      <span className="composer-head-tools nodrag nopan">
        <button type="button" className="composer-amount-cancel automation-card-remove" aria-label={tr('Remove the Automation card')} title={tr(bound ? 'Remove from the Canvas (the automation is kept)' : 'Remove the Automation card')}
          onClick={automation.remove}>×</button></span>
    </div>
    <form className="composer-amount-form automation-card-fields nodrag nopan" aria-label={tr('Automation settings')} onClick={event => event.stopPropagation()} onKeyDown={event => event.stopPropagation()}
      onSubmit={event => { event.preventDefault(); if (!action.disabled && action.kind !== 'status' && action.kind !== 'verify') automation.act(); }}>
      {bound ? <RuleFields automation={automation} card={card}/> : <DraftFields automation={automation} card={card} picker={picker} watch={watch.node}/>}
      {telegram?.available && automation.owner ? <AccountTelegram key={automation.owner.namespace + automation.owner.address + (currentFloFiPrivy()?.userId ?? '')} owner={automation.owner} render={view =>
        <div className="automation-card-notifications">
          <span>{tr(view.state === 'linked' && rule?.telegramEnabled !== false ? 'Notifications: FloFi and Telegram' : 'Notifications: FloFi')}</span>
          {view.state === 'unlinked' && <button type="button" className="telegram-connect" disabled={view.busy} onClick={view.connect}>{tr('Connect Telegram')}</button>}
          {view.state !== 'linked' && view.detail}
          {view.state === 'verify' && <span>{tr('Verify this wallet to connect Telegram.')}</span>}
        </div>}/> : <span className="composer-quote-note">{tr('Notifications: FloFi')}</span>}
      {action.note && <span className="composer-amount-error" role="status">{tr(action.note)}</span>}
      {message && <span className={message.tone === 'error' ? 'composer-amount-error' : 'composer-quote-note'} role={message.tone === 'error' ? 'alert' : 'status'}>{tr(message.text, message.code ?? '')}</span>}
    </form>
    <div className="automation-card-foot">{status && <span className="composer-status" data-card-status={status.kind}><span className="composer-status-dot" aria-hidden="true"/>{tr(status.label)}</span>}</div>
    {/* The card's one link: to the operation it prepares. A watch reports only, and a created automation's operation is the server's. */}
    <Handle id="output" type="source" position={Position.Right} isConnectable={!bound && card.kind !== 'DAILY_WATCH' && !automation.paused}/>
  </div>{card.kind === 'DAILY_WATCH' ? watch.panel : picker.panel}</div>;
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
