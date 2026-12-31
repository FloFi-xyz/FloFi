// SPDX-License-Identifier: AGPL-3.0-only
'use client';
/**
 * BUILD-AUTOMATION-001: the Automations workspace — automated evaluation, owner-confirmed execution. The owner creates scheduled DCAs,
 * price triggers and daily market rounds, sees what FloFi is waiting on them for, and opens each proposal into FloFi's existing flow
 * (/approve → fresh simulation → Strategy Manifest Review → own wallet signature). Nothing here signs, submits or approves: every
 * server action re-verifies the owner's wallet session, and the only way forward from a proposal is the shared approval flow.
 */
import { lazy, Suspense } from 'react';
import { loadSavedRecipients, useSavedRecipients } from '../state/saved-recipients-store';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { accountProblem } from '../domain/account-action-text';
import { COINGECKO_API_URL } from '../domain/market-overview';
import { cloneElement, isValidElement, useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { automationHistory, automationOverview, changeAutomationState, editAutomation, createAutomation, reuseAutomation, createTelegramLinkCode, setTelegramPortfolio, dismissAutomationOccurrence,
  openAutomationOccurrence, prepareWatchProposal, rebindAutomation, unlinkTelegram } from '../app/automation-action';
import { AUTOMATIONS_OFF, automationSnapshot } from '../app/automation-reads';
import { automationsIdentity, earlyOr } from '../state/early-reads';
import { portfolioGeneration } from '../state/portfolio-changes';
import { forgetPage, keepPage, recallPage } from '../state/page-memory';
import { WALLET_PROOF_CHANGED } from '../domain/wallet-proof-events';
import { currentFloFiPrivy } from '../accounts/privy-context';
import type { CapabilityView, ConditionReportView, HistoryEntryView, LinkCodeView, ObservationView, OccurrenceView, OverviewView, RouteCapability, RuleHistoryView, RuleView } from '../automations/views';
import type { Command } from '../domain/commands';
import type { WorkflowOwner } from '../domain/saved-workflow';
import { useLocale } from '../i18n/locale';
import { automationRunLabel, pendingSignatures } from './automation-run-status';
import { ScheduledPayments } from './scheduled-payments';
import { WalletProof, type useWalletProof } from './wallet-proof';
import { ZoneChoice } from './zone-choice';
import { ChosenDays, FirstDateInput, MonthDaySelect, ScheduleOutlook } from './schedule-fields';
import { calendarIssue, fieldsOfSchedule, FREQUENCY_LABEL, scheduleOfFields, withFrequency } from '../domain/schedule-fields';
import { FREQUENCIES, validTimeZone } from '../automations/schedule';
import { nodesOf } from '../automations/expression';
import type { ReviewView } from '../delegation/views';
import { AuthorizationReview, DelegatedAuthorizations, DELEGATION_ERROR_TEXT, useDelegation } from './delegated-automations';
import { AutomaticAutomations } from './automatic-list';
import { AutomaticSetup, AutomaticSwapEstimate } from './automatic-setup';
import { automaticIssue, automaticText } from '../domain/automatic-mode';
import { CanvasAutomation, type CanvasAutomationDraft } from './canvas-automation';
import { bindingViolation, NO_LIMITS } from '../automations/limits';
import { endsBeforeFirstRun, movedBy, planBy, validateAutomationInput, type AutomationInput } from '../automations/definition';
import { automationCapabilityIssue } from '../domain/copilot-automation';
import { readAutomationHandoff, type AutomationHandoff } from '../domain/automation-link';
import { movedOf, named as assetName, operationOf, planSlippage, runsAsWorkflow } from '../automations/plan';
import { PlanChoice, PlanSummary } from './automation-plan';
import { browserZone, conditionCheck, deposits, draftOfPlan, draftOfRoute, draftOfReuse, draftOfRule, draftOfSupply, editableRule, editedInput, editWaits, initialDraft, inputOf, plannedOf, planOwner, plans, planSpend, reusableRule, reusedInput, type AutomationForm as Draft, type Traded } from '../domain/automation-form';
export { draftOfRoute, draftOfRule } from '../domain/automation-form';
import { observedOf, type RouteAction } from '../automations/assets';
import { TOKEN_SALE_UNAVAILABLE, tokenRouteOf, tokenSaleIssue, tokenSellable, tokenSwapAsset, sameToken, WATCH_MAX, type AutomationToken } from '../domain/automation-token';
import { useTokenRoute } from '../state/automation-tokens';
import { AutomationTokenPicker, TokenIdentity, TokenRouteNote, WatchTokens } from './automation-token-picker';
import { DEFAULT_SLIPPAGE_BPS, bpsToPercent, percentToBps } from '../domain/slippage-policy';
export { bpsToPercent, percentToBps } from '../domain/slippage-policy';
import { StatusTag } from './dashboard/dashboard-status';
// The label maps and the schedule / condition / action text are shared with the Copilot, Telegram and MCP (`automations/explain.ts`).
import { actionAssets, actionText, calendarDate, conditionText, depositText, ERROR_TEXT, KIND_LABEL, nextCheckText, OCCURRENCE_LABEL, OUTCOME_LABEL, workflowRunText, planErrorText, readingProblem, RECURRING_DEPOSIT, RECURRING_PLAN, rhythmText, ruleKindLabel, scheduleText, STATE_LABEL, tokenLabel, usd, WEEKDAYS } from '../automations/explain';
import { conditionLeaves, draftOf, draftSentence, expressionTokens, newerConditionText, newPredicate, ruleCondition, ruleConditionText, sourcesOf, startingPredicate, type DraftPredicate, type DraftPrice } from '../domain/condition-draft';
import type { Language } from '../i18n/language';
import { ConditionPreview, ConditionReadings, focusConditionProblem, sourceText } from './condition-report';
import { WaitingLine } from '../appv2/waiting';
import { alertPreparations, PrepareActions, PreparedPanel, useGuardianPrepare, type GuardianOpener } from '../appv2/guardian-prepare';
import { outcomeText, statusLabel, targetLine, typeLabel, unreadText, valueLine } from '../domain/guardian-view';
import type { GuardianTargetView } from '../automations/guardian';
import conditionStyles from './condition-editor.module.css';
// Loaded when somebody writes a condition with several parts: the Canvas and every other page share this module and never need it.
const ConditionEditor = lazy(() => import('./condition-editor').then(module => ({ default: module.ConditionEditor })));

export type AutomationNavigation = { readonly onOverview?: (value: OverviewView | null) => void; readonly owner: WorkflowOwner | null; readonly proof: ReturnType<typeof useWalletProof>; readonly onPropose: (command: Command) => void;
  /** BUILD-AUTOMATION-002: "Automate this workflow" — the exact Canvas workflow, when the owner came from the Canvas. */
  readonly addAutomation?: (() => void) | undefined; readonly openChat?: () => void; readonly canvas?: CanvasAutomationDraft | null; readonly restoring?: boolean;
  /** BUILD-FLOFI-PRODUCTION-CORRECTIONS-001: the person's wallet of the other kind (connected in this page, or none) and its proof (see `RouteWallet`). */
  readonly otherWallet?: RouteWallet | null;
  /** BUILD-FLOFI-AUTOMATION-CANVAS-001: shows this automation (of the page's wallet) as the Canvas's Automation card. It changes nothing on the server. */
  readonly openInCanvas?: ((rule: RuleView) => void) | undefined;
  /** P06: the sign-in wallet the header shows while this browser holds no connection to it. Connecting it is the person's own act; the address shown grants nothing. */
  readonly reconnect?: { readonly wallet: string; readonly connect: () => void } | null;
  /** BUILD-FLOFI-POSITION-GUARDIAN-001: how the workflow a Guardian prepared is opened, and the wallets it can be opened for. */
  readonly guardianOpener?: GuardianOpener | undefined };
/**
 * BUILD-FLOFI-PRODUCTION-CORRECTIONS-001: a route of the other wallet kind (Solana while an EVM wallet is shown, or the reverse) is owned by the person's
 * wallet of that kind, exactly as the chat's proposal resolves it (BUILD-FLOFI-UX-AUTOMATION-001): the connected wallet of that kind, which proves its own
 * session or is held by the signed-in FloFi account. The server re-verifies the owner of every operation; nothing here grants authority.
 */
export type RouteWallet = { readonly kind: 'solana' | 'eip155'; readonly owner: WorkflowOwner | null; readonly proof: ReturnType<typeof useWalletProof> };
const NAMESPACE_MISMATCH = 'AUTOMATION_WALLET_NAMESPACE_MISMATCH';
const routeKindOf = (network: string): RouteWallet['kind'] => network.startsWith('solana') ? 'solana' : 'eip155';
type Kind = RuleView['kind'];
const TRADED_CHOICES: readonly Traded[] = ['ETH', 'WETH', 'SOL', 'BTC'];

/** P0 approved UX (board 12): slippage is presented as "Max price difference" in percent; the draft and every submission stay in basis points. */
const INVALID_PERCENT = 'invalid';
const percentLabel = (bps: string) => `${bpsToPercent(bps)}%`;
function changeOf(o: ObservationView): string | null {
  if (!('priceUsd' in o) || !o.previousPriceUsd) return null;
  const a = Number(o.priceUsd), b = Number(o.previousPriceUsd);
  if (!(a > 0 && b > 0)) return null;
  const pct = (a - b) / b * 100;
  return `${pct >= 0 ? '+' : ''}${pct.toFixed(2)}%`;
}
let zoneList: readonly string[] | null = null;
const zones = () => zoneList ??= (() => { try { return [...new Set(['UTC', ...Intl.supportedValuesOf('timeZone')])]; } catch { return ['UTC']; } })();

function When({ iso, zone }: { iso: string | null; zone: string }) {
  const { language } = useLocale();
  if (!iso) return <>—</>;
  let text: string;
  try { text = new Intl.DateTimeFormat(language === 'PT' ? 'pt-BR' : 'en-GB', { timeZone: zone, weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }).format(new Date(iso)); }
  catch { text = iso; }
  return <time dateTime={iso}>{text}</time>;
}
/** What a watch reports: its verified assets and, by symbol and mint, its Solana tokens. */
const watched = (watch: NonNullable<RuleView['watch']>) => [...watch.assets, ...(watch.tokens ?? []).map(tokenLabel)].join(' / ');
function Observation({ o }: { o: ObservationView }) {
  const { t, language } = useLocale();
  // CG-009: a Solana token by exact mint is named by its symbol and mint (never the internal "TOKEN"), and its price by its real source.
  const subject = o.asset === 'TOKEN' && o.token ? tokenLabel(o.token) : o.asset;
  if (!('priceUsd' in o)) return <span className="automation-observation">{subject} · {readingProblem(o.code, language)}</span>;
  const change = changeOf(o);
  const source = o.source === 'CHAINLINK' ? 'Chainlink' : o.source === 'COINGECKO' ? <a href={COINGECKO_API_URL} target="_blank" rel="noopener noreferrer">{t('CoinGecko reference price')}</a> : t('fixture');
  return <span className="automation-observation"><strong>{subject}</strong> {usd(o.priceUsd)}{change && <> · {t('{0} since the last round', change)}</>} · {source}{o.evidence === 'MOCKED' ? ' · MOCKED' : ''}</span>;
}

function useAutomationText() {
  const { t, language } = useLocale();
  return useMemo(() => ({
    schedule: (r: Pick<RuleView, 'schedule' | 'timezone'>) => scheduleText(r, language),
    condition: (c: NonNullable<RuleView['condition']>) => conditionText(c, language),
    action: (a: RuleView['action']) => actionText(a, language),
    // A cap is counted in what each trade spends: of a sale, the asset it sells.
    limits: ({ limits: l, action }: Pick<RuleView, 'limits' | 'action'>, counted = (amount: string) => action ? `${amount} ${actionAssets(action).input}` : amount) => [
      l.maxAmountPerExecution ? t('Max {0} per execution', counted(l.maxAmountPerExecution)) : null,
      l.maxAmountPerPeriod ? t('Max {0} per {1}', counted(l.maxAmountPerPeriod.amount), t(l.maxAmountPerPeriod.period.toLowerCase())) : null,
      l.maxOccurrencesPerPeriod ? t('At most {0} proposals per {1}', String(l.maxOccurrencesPerPeriod.count), t(l.maxOccurrencesPerPeriod.period.toLowerCase())) : null,
      l.cooldownMinutes ? t('Cooldown {0} min', String(l.cooldownMinutes)) : null,
      l.maxSlippageBps !== null ? t('Max price difference {0}', percentLabel(String(l.maxSlippageBps))) : null,
    ].filter((v): v is string => Boolean(v)),
    error: (code: string) => ERROR_TEXT[code] ? t(ERROR_TEXT[code]) : automaticText(code, language === 'PT' ? 'PT' : 'EN') ?? (DELEGATION_ERROR_TEXT[code] ? t(DELEGATION_ERROR_TEXT[code]) : t('FloFi could not complete this ({0}).', code)),
  }), [t, language]);
}

/** A rule's expression as this page can read it, or null (no expression, or one from a newer FloFi). */
const conditionOf = (rule: Pick<RuleView, 'expression'> | undefined) => { const condition = rule ? ruleCondition(rule) : null; return condition?.kind === 'READABLE' ? condition.expression : null; };

// ── Pending decisions ────────────────────────────────────────────────────────────────────────────────────────────────────────
const routeValue = (r: Pick<RouteCapability, 'network' | 'quote'> & { readonly asset: string }) => r.asset === 'BTC' ? `${r.network}|${r.quote}` : `${r.asset}|${r.network}`;
function BitcoinRecipient({ route, value, change }: { route: RouteCapability; value: string; change: (value: string) => void }) {
  const { t } = useLocale(), saved = useSavedRecipients(), buy = route.side === 'BUY';
  useEffect(() => { if (buy) void loadSavedRecipients({ ifStale: true }); }, [buy]);
  return <label>{buy ? t('Bitcoin Mainnet recipient') : t('Recipient on {0}', route.networkLabel)}
    {!buy && <span>Bitcoin · {route.bitcoinSource}</span>}
    {buy && <select value="" onChange={e => change(e.currentTarget.value)}>
      <option value="">{t('Choose a saved address or enter one')}</option>
      {route.bitcoinSource && <option value={route.bitcoinSource}>Bitcoin · {route.bitcoinSource}</option>}
      {saved.recipients.filter(r => r.ecosystem === 'BITCOIN').map(r => <option key={r.address} value={r.address}>{r.label} · {r.address}</option>)}
    </select>}
    <input required value={value} autoComplete="off" onChange={e => change(e.currentTarget.value.trim())}/>
  </label>;
}

/** BUILD-FLOFI-POSITION-GUARDIAN-001: what a Guardian read of each target, for its owner's own screen. The Guardian itself is managed on the Agents page. */
function GuardianTargets({ targets }: { targets: readonly GuardianTargetView[] }) {
  const { language } = useLocale();
  return <ul className="automation-watch">{targets.map(target => <li key={target.key}><span>{targetLine(target)}</span> <strong title={unreadText(target, language) ?? undefined}>{valueLine(target, language)}</strong></li>)}</ul>;
}
const NO_GUARDIAN_OPENER: GuardianOpener = { wallets: { evm: null, solana: null }, open: () => 'GUARDIAN_PREPARE_UNAVAILABLE' };
const guardianLink = (rule: Pick<RuleView, 'ruleId'>) => `/app/agents?guardian=${encodeURIComponent(rule.ruleId)}`;
/** A Guardian's alert: what it found, the workflow its owner asked for if there is one, and nothing else to decide. */
function GuardianAlert({ o, rule, highlighted, busy, run, owner, opener = NO_GUARDIAN_OPENER }: { o: OccurrenceView; rule: RuleView | undefined; highlighted: boolean; busy: boolean; run: (work: () => Promise<{ ok: boolean; code?: string }>, done?: Done) => Promise<boolean>;
  owner: WorkflowOwner; opener?: GuardianOpener | undefined }) {
  const { t, language } = useLocale(), prepare = useGuardianPrepare(opener), zone = rule?.timezone ?? 'UTC';
  return <article className="automation-card automation-pending" id={`occurrence-${o.occurrenceId}`} data-highlighted={highlighted ? 'true' : undefined} aria-label={t('Alert from {0}', o.ruleName)}>
    <header className="automation-card-head"><div><h3>{o.ruleName}</h3><p>{!o.ruleName.startsWith(typeLabel({ guardian: rule?.guardian ?? null }, language)) && <>{typeLabel({ guardian: rule?.guardian ?? null }, language)} · </>}<When iso={o.dueAt} zone={zone}/></p></div></header>
    <GuardianTargets targets={o.guardian!.targets}/>
    <div className="automation-row-actions">
      <PrepareActions items={alertPreparations(o, owner)} prepare={prepare} disabled={busy} className="workspace-action primary-action"/>
      <button type="button" className="workspace-action" disabled={busy} onClick={() => void run(() => dismissAutomationOccurrence(owner, o.occurrenceId), 'Alert dismissed.')}>{t('Dismiss')}</button>
      {rule && <Link className="workspace-action" href={guardianLink(rule)}>{t('Manage Guardian')}</Link>}
    </div>
    <PreparedPanel prepare={prepare} opener={opener}/>
  </article>;
}

function PendingCard({ alternate, o, rule, highlighted, capabilities, busy, run, onPropose, owner }: { o: OccurrenceView; rule: RuleView | undefined; highlighted: boolean;
  alternate?: { owner: WorkflowOwner; capabilities: CapabilityView } | null; capabilities: CapabilityView; busy: boolean; run: (work: () => Promise<{ ok: boolean; code?: string }>, done?: Done) => Promise<boolean>; onPropose: (command: Command) => void;
  owner: WorkflowOwner }) {
  const { t, language } = useLocale(), text = useAutomationText();
  const [trade, setTrade] = useState<{ quote?: string; recipient?: string; asset: Traded; side: 'BUY' | 'SELL'; network: string; amount: string } | null>(null);
  const zone = rule?.timezone ?? 'UTC';
  async function review() {
    await run(async () => {
      const opened = await openAutomationOccurrence(owner, o.occurrenceId);
      if (opened.ok) window.location.assign(opened.value.approvalUrl);
      return opened;
    });
  }
  async function prepare(event: FormEvent) {
    event.preventDefault();
    if (!trade || !tradeRoute) return;
    await run(async () => {
      const prepared = await prepareWatchProposal(owner, o.occurrenceId, { ...trade, ...alternate && routeKindOf(trade.network) !== owner.namespace ? { wallet: alternate.owner.address } : {}, slippageBps: DEFAULT_SLIPPAGE_BPS });
      if (prepared.ok) onPropose(prepared.value.command);
      return prepared;
    }, 'Your own trade is in the Editor. Apply it, simulate and review before signing.');
  }
  // BUILD-FLOFI-PRODUCTION-CORRECTIONS-001: an ETH report offers its executable native ETH and WETH routes, each named (WETH follows ETH's price).
  const available = capabilities.routes.map(r => alternate?.capabilities.accountHeld && capabilities.accountHeld && routeKindOf(r.network) !== owner.namespace
    ? alternate.capabilities.routes.find(a => a.network === r.network && a.asset === r.asset && a.quote === r.quote && a.side === r.side) ?? r : r);
  const routes = (observed: string, side: 'BUY' | 'SELL') => available.filter(r => observedOf(r.asset) === observed && r.executable && (!r.side || r.side === side));
  const tradeRoute = trade ? routes(observedOf(trade.asset), trade.side).find(r => r.asset === trade.asset && r.network === trade.network && (r.asset !== 'BTC' || trade.quote === r.quote)) : undefined;
  return <article className="automation-card automation-pending" id={`occurrence-${o.occurrenceId}`} data-highlighted={highlighted ? 'true' : undefined}
    aria-label={t('Proposal from {0}', o.ruleName)}>
    <header className="automation-card-head"><div><h3>{o.ruleName}</h3><p>{t(o.kind === 'WATCH' ? 'Daily watch' : o.kind === 'PRICE' ? rule ? ruleKindLabel(rule) : 'Price trigger' : o.action?.protocol ? RECURRING_DEPOSIT : 'Recurring buy')} · {t(OCCURRENCE_LABEL[o.state] ?? o.state)}</p></div>
      <span className="automation-badge" data-state={o.state}>{t(OCCURRENCE_LABEL[o.state] ?? o.state)}</span></header>
    {o.kind === 'SCHEDULE' && <p>{t('Scheduled for')} <When iso={o.dueAt} zone={zone}/></p>}
    {o.observations.length > 0 && o.kind === 'PRICE' && rule?.condition && <p>{text.condition(rule.condition)} — {t('met')}: <Observation o={o.observations[0]!}/></p>}
    {o.kind === 'PRICE' && rule && rule.expression !== undefined && <p>{ruleConditionText(rule, language)}</p>}
    {o.kind === 'PRICE' && o.report && <ConditionReadings expression={conditionOf(rule)} report={o.report} timezone={zone}/>}
    {o.kind === 'WATCH' ? <ul className="automation-watch">{o.observations.map(obs => <li key={obs.asset === 'TOKEN' && obs.token ? `${obs.token.network}:${obs.token.mint}` : obs.asset}><Observation o={obs}/>
      {/* A token by address is reported only: its own trade is composed in the Editor, never guessed from a listed asset's routes. */}
      {'priceUsd' in obs && obs.asset !== 'TOKEN' && <span className="automation-row-actions">{(['BUY', 'SELL'] as const).map(side => {
        const first = routes(obs.asset, side)[0];
        if (!first) {
          const reason = available.find(r => observedOf(r.asset) === obs.asset && (!r.side || r.side === side))?.reason;
          return side === 'BUY' || routes(obs.asset, 'BUY').length ? <span className="muted" key={side}>{text.error(reason ?? (obs.asset === 'BTC' ? 'BTC_EXECUTION_ROUTE_UNAVAILABLE' : 'AUTOMATION_WALLET_NAMESPACE_MISMATCH'))}</span> : null;
        }
        return <button key={side} type="button" className="workspace-action" disabled={busy} onClick={() => setTrade({ asset: first.asset, side,
          network: first.asset === 'BTC' ? '' : first.network, amount: '' })}>{t(side === 'BUY' ? 'Buy' : 'Sell')}</button>;
      })}</span>}</li>)}</ul>
      : <p className="automation-action-line"><strong>{text.action(o.action)}</strong>{o.action?.fundsClass === 'REAL_FUNDS' && <> · {t('REAL FUNDS')}</>}</p>}
    {trade && <form className="automation-inline-form" aria-label={`${t(trade.side === 'BUY' ? 'Buy' : 'Sell')} ${trade.asset}`} onSubmit={event => void prepare(event)}>
      <label>{t('Network')}<select required aria-label={t('Network')} value={tradeRoute ? routeValue(tradeRoute) : ''} onChange={e => {
        const selected = routes(observedOf(trade.asset), trade.side).find(r => routeValue(r) === e.currentTarget.value);
        if (selected) setTrade({ asset: selected.asset, network: selected.network, side: trade.side, amount: '', ...selected.asset === 'BTC' ? { quote: selected.quote } : {} });
      }}>
        {trade.asset === 'BTC' && <option value="" disabled>{t('Choose network and stablecoin')}</option>}
        {routes(observedOf(trade.asset), trade.side).map(r => <option key={routeValue(r)} value={routeValue(r)}>{r.asset === 'BTC' ? r.quote : r.asset} · {t(r.networkLabel)}</option>)}</select></label>
      {tradeRoute && trade.asset === 'BTC' && <BitcoinRecipient route={tradeRoute} value={trade.recipient ?? ''} change={recipient => setTrade({ ...trade, recipient })}/>}
      <label>{t('Amount ({0})', trade.side === 'BUY' ? tradeRoute?.quote ?? '' : tradeRoute?.base ?? '')}
        <input inputMode="decimal" aria-label={t('Amount')} value={trade.amount} onChange={e => setTrade({ ...trade, amount: e.currentTarget.value.trim() })} required/></label>
      <div className="automation-row-actions"><button type="submit" className="workspace-action" disabled={busy}>{t('Prepare in the Editor')}</button>
        <button type="button" className="workspace-action" onClick={() => setTrade(null)}>{t('Cancel')}</button></div>
      <p className="muted">{t('This is your own new trade, not part of this automation: it goes to your Editor draft as an ordinary proposal, exactly as if you had composed it there. The automation adds no authority and no limits to it. Nothing is signed: apply it, simulate and review the Strategy Manifest first.')}</p>
    </form>}
    <p className="muted">{t('Waiting until')} <When iso={o.expiresAt} zone={zone}/>{o.notifications.map(n => <span key={n.channel}> · {t('Telegram')}: {t(n.status === 'QUEUED' ? 'sent to your chat' : 'not delivered')}</span>)}</p>
    <div className="automation-row-actions">
      {o.action && <button type="button" className="workspace-action primary-action" disabled={busy} onClick={() => void review()}>{t('Review in FloFi')}</button>}
      <button type="button" className="workspace-action" disabled={busy} onClick={() => void run(() => dismissAutomationOccurrence(owner, o.occurrenceId), 'Proposal dismissed.')}>
        {t(o.kind === 'WATCH' ? 'Ignore' : o.action ? 'Dismiss' : 'Acknowledge')}</button>
    </div>
    {o.action && <p className="muted automation-authority">{t('Nothing is authorized yet. Review opens FloFi’s approval: prove your wallet, run a fresh simulation, review the Strategy Manifest and sign with your own wallet.')}</p>}
  </article>;
}

// ── Rules ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
function RuleCard({ capabilities, rule, busy, run, owner, onHistory, onCanvas }: { capabilities?: CapabilityView; rule: RuleView; busy: boolean; run: (work: () => Promise<{ ok: boolean; code?: string }>, done?: Done) => Promise<boolean>;
  owner: WorkflowOwner; onHistory: () => void; onCanvas?: (() => void) | undefined }) {
  const { t, language } = useLocale(), text = useAutomationText(), condition = ruleCondition(rule), expression = conditionOf(rule);
  const [editing, setEditing] = useState<RuleView | null>(null), [reusing, setReusing] = useState<RuleView | null>(null);
  // An expression this page cannot read whole is never opened in the form: what the form does not hold it would drop.
  const guarded = rule.guardian !== undefined, editable = capabilities && editableRule(rule);
  const state = (action: 'PAUSE' | 'RESUME' | 'ARCHIVE', done: string) => void run(() => changeAutomationState(owner, rule.ruleId, rule.version, action), done);
  return <article className="automation-card automation-record" aria-label={t('Automation {0}', rule.name)}>
    <header className="automation-card-head"><div><h3>{rule.name}</h3><p>{guarded ? typeLabel({ guardian: rule.guardian ?? null }, language) : t(ruleKindLabel(rule))}{(rule.action || rule.executionMode === 'DELEGATED_WITH_LIMITS') && <> · {t(rule.executionMode === 'DELEGATED_WITH_LIMITS' ? 'Automatic within limits' : 'Ask me before every execution')}</>}</p></div>
      <span className="automation-badge" data-state={rule.state}>{guarded ? statusLabel(rule, language) : t(STATE_LABEL[rule.state] ?? rule.state)}</span></header>
    <div className="automation-record-summary"><p>{guarded ? rule.guardian?.report?.targets.length ? `${targetLine(rule.guardian.report.targets[0]!)}: ${valueLine(rule.guardian.report.targets[0]!, language)}${rule.guardian.report.targets.length > 1 ? ` · +${rule.guardian.report.targets.length - 1}` : ''}` : '—' : rule.action ? text.action(rule.action) : rule.watch ? watched(rule.watch) : t('Notify me only')}</p><span>{t('Next evaluation')}: {rule.nextEvaluationAt ? <When iso={rule.nextEvaluationAt} zone={rule.timezone}/> : nextCheckText(rule, language as Language)}</span>{rule.pending > 0 && <span className="automation-badge">{t('{0} pending proposal(s)', String(rule.pending))}</span>}</div>
    {guarded && <Link className="workspace-action" href={guardianLink(rule)}>{t('Manage Guardian')}</Link>}
    {editable && (editing ? <CreateForm editing={editing} initial={draftOfRule(editing)} capabilities={capabilities} owner={owner}
      busy={busy} run={run} onCreated={() => setEditing(null)}/>
      : <button type="button" className="workspace-action" disabled={busy} onClick={() => setEditing(rule)}>{t('Edit')}</button>)}
    {capabilities && editWaits(rule) && <p className="muted" data-edit-waits="">{t('Editing is unavailable right now: the token list of this network could not be read. Try again in a moment.')}</p>}
    {/* KAN-111: an ended automation never comes back by itself. It fills in the form of a new one, which its owner checks and creates; this one stays ended, with its history. */}
    {capabilities && reusableRule(rule) && (reusing ? <CreateForm reusing={reusing} initial={draftOfReuse(reusing, Date.now())} capabilities={capabilities} owner={owner} busy={busy} run={run} onCreated={() => setReusing(null)}/>
      : <button type="button" className="workspace-action" disabled={busy} data-reuse="" onClick={() => setReusing(rule)}>{t('Use again')}</button>)}
    {condition.kind !== 'NONE' && <p>{ruleConditionText(rule, language)}{expression && <> · {t('checked every {0} min', String(expression.checkEveryMinutes))}</>}</p>}
    {condition.kind === 'NEWER' && <p className="muted">{newerConditionText(language)}</p>}
    <details className="automation-record-details"><summary>{t('Details and management')}</summary>
    <dl className="automation-facts">
      {rule.schedule && <div><dt>{t('When')}</dt><dd>{text.schedule(rule)}</dd></div>}
      {rule.condition && <div><dt>{t('Condition')}</dt><dd>{text.condition(rule.condition)} · {t('checked every {0} min', String(rule.condition.checkEveryMinutes))}</dd></div>}
      {(rule.condition?.token || rule.watch?.tokens?.length) && <div><dt>{t('CoinGecko')}</dt><dd>{t('CoinGecko reference price, read at each check (not real-time)')}</dd></div>}
      {rule.watch && <div><dt>{t('Assets')}</dt><dd>{watched(rule.watch)} · {t('Notify me')}</dd></div>}
      {rule.guardian && <div><dt>{t('Condition')}</dt><dd>{rule.guardian.text[language === 'PT' ? 'PT' : 'EN']} · {rhythmText(rule, rule.guardian.expression.checkEveryMinutes, language === 'PT' ? 'PT' : 'EN')}</dd></div>}
      {rule.kind !== 'DAILY_WATCH' && !guarded && <div><dt>{t('Action')}</dt><dd>{rule.executionMode === 'DELEGATED_WITH_LIMITS' && !rule.action ? t('Multi-step workflow (see Automatic within limits)') : text.action(rule.action)}{rule.source && <> · {t('from saved workflow (version {0})', String(rule.source.version))}</>}</dd></div>}
      {rule.kind !== 'DAILY_WATCH' && text.limits(rule).length > 0 && <div><dt>{t('Limits')}</dt><dd>{text.limits(rule).join(' · ')}</dd></div>}
      <div><dt>{t('Next evaluation')}</dt><dd>{rule.nextEvaluationAt ? <When iso={rule.nextEvaluationAt} zone={rule.timezone}/> : nextCheckText(rule, language as Language)}</dd></div>
      {rule.lastObservation && <div><dt>{t('Last observation')}</dt><dd><Observation o={rule.lastObservation}/></dd></div>}
      {rule.lastOutcome && <div><dt>{t('Last evaluation')}</dt><dd>{guarded ? outcomeText(rule.lastOutcome, language) : t(OUTCOME_LABEL[rule.lastOutcome] ?? rule.lastOutcome)}{(guarded || condition.kind !== 'NONE') && rule.lastEvaluationAt && <> · <When iso={rule.lastEvaluationAt} zone={rule.timezone}/></>}</dd></div>}
      {expression && <div><dt>{t('Read from')}</dt><dd>{conditionSources(expression, capabilities, t)}</dd></div>}
      {rule.pending > 0 && <div><dt>{t('Waiting for you')}</dt><dd>{t('{0} pending proposal(s)', String(rule.pending))}</dd></div>}
      {rule.expiresAt && <div><dt>{t('Expires')}</dt><dd><When iso={rule.expiresAt} zone={rule.timezone}/></dd></div>}
    </dl>
    {rule.guardian?.report && rule.guardian.report.targets.length > 1 && <GuardianTargets targets={rule.guardian.report.targets}/>}
    {condition.kind !== 'NONE' && (rule.report ? <ConditionReadings title={t('Last values read')} expression={expression} report={rule.report} timezone={rule.timezone}/>
      : expression && <p className="muted">{t('FloFi has not read this condition yet.')}</p>)}
    {rule.attention && <p className="automation-attention" role="status">{t(rule.attention === 'WORKFLOW_CHANGED' ? 'The saved workflow changed after this automation was created. FloFi proposes nothing until you rebind it to the current version.'
      : 'This action no longer reproduces with FloFi’s current engine. FloFi proposes nothing until you rebind it.')}
      {rule.executionMode === 'DELEGATED_WITH_LIMITS' ? <> {t('Revoke it under Automatic within limits and create it again.')}</>
        : <button type="button" className="workspace-action" disabled={busy} onClick={() => void run(() => rebindAutomation(owner, rule.ruleId, rule.version), 'Automation rebound.')}>{t('Rebind')}</button>}</p>}
    <div className="automation-row-actions">
      {rule.state === 'ACTIVE' && <button type="button" className="workspace-action" disabled={busy} onClick={() => state('PAUSE', 'Automation paused.')}>{t('Pause')}</button>}
      {rule.state === 'PAUSED' && <button type="button" className="workspace-action" disabled={busy} onClick={() => state('RESUME', 'Automation resumed.')}>{t('Resume')}</button>}
      {rule.state !== 'ARCHIVED' && <button type="button" className="workspace-action" disabled={busy} onClick={() => state('ARCHIVE', 'Automation archived.')}>{t('Archive')}</button>}
      {onCanvas && !guarded && <button type="button" className="workspace-action" data-open-in-canvas onClick={onCanvas}>{t('Open in Canvas')}</button>}
      <button type="button" className="workspace-action" onClick={onHistory}>{t('History')}</button>
    </div></details>
  </article>;
}

export function HistoryPanel({ history, onClose }: { history: RuleHistoryView; onClose: () => void }) {
  const { t, language } = useLocale();
  const zone = history.rule.timezone;
  return <section className="ux-panel automation-history" aria-label={t('History of {0}', history.rule.name)}>
    <div className="ux-panel-head"><div><h2>{t('History of {0}', history.rule.name)}</h2></div>
      <button type="button" className="ux-button ux-button-small" onClick={onClose}>{t('Close')}</button></div>
    <p className="muted">{t('Evaluations and proposals are not transaction evidence. Executions, reconciliation and evidence are in your runs.')}</p>
    <h3>{t('Proposals')}</h3>
    {history.occurrences.length ? <ul className="automation-history-list">{history.occurrences.map(o => <li key={o.occurrenceId}>
      <When iso={o.dueAt} zone={zone}/> · {t(OCCURRENCE_LABEL[o.state] ?? o.state)}{o.outcome && OUTCOME_LABEL[o.outcome] && o.outcome !== 'APPROVAL_APPLIED' ? <> · {t(OUTCOME_LABEL[o.outcome])}</> : null}
      {o.approval?.status === 'APPLIED' && o.approval.runsComplete === false && <> · {t('Run status could not be read now — not evidence that nothing was sent')}</>}
      {o.approval?.workflow && <> · {workflowRunText(o.approval.workflow, language)}</>}
      {o.approval?.status === 'APPLIED' && !o.approval.workflow && o.approval.runsComplete !== false && o.approval.runs.length === 0 && <> · {t(o.approval.runsTruncated
        ? 'No run of this proposal among this wallet\'s recent runs — older runs were not checked' : 'No run of this exact proposal recorded yet')}</>}
      {o.approval?.runs.map(r => <span key={r.executionId}> · {t(automationRunLabel(r))}
        {r.evidenceEnvironment && <> ({t('evidence')}: {r.evidenceEnvironment})</>} · <a href={`/app/dashboard/runs/${encodeURIComponent(r.executionId)}`}>{t('Open run')}</a></span>)}
      {o.report && <Evidence report={o.report} rule={history.rule}/>}
    </li>)}</ul> : <p className="muted">{t('No proposals yet.')}</p>}
    <h3>{t('Evaluations')}</h3>
    <ul className="automation-history-list">{history.entries.map((e: HistoryEntryView, i) => <li key={`${e.at}-${i}`}><When iso={e.at} zone={zone}/> · {history.rule.guardian !== undefined ? outcomeText(e.outcome, language) : t(OUTCOME_LABEL[e.outcome] ?? e.outcome)}{Boolean(e.targets?.length) && <GuardianTargets targets={e.targets!}/>}
      {e.observation && <> · <Observation o={e.observation}/></>}{e.outcome === 'MISSED' && typeof e.detail?.count === 'number' ? <> · {t('{0} slot(s)', String(e.detail.count))}</> : null}
      {e.outcome === 'LIMIT_BLOCKED' && typeof e.detail?.code === 'string' ? <> · {t(ERROR_TEXT[e.detail.code] ?? e.detail.code)}</> : null}
      {e.report && <Evidence report={e.report} rule={history.rule}/>}</li>)}</ul>
  </section>;
}
/** What one recorded evaluation read, folded under it. */
function Evidence({ report, rule }: { report: ConditionReportView; rule: RuleView }) {
  const { t } = useLocale();
  return <details className="automation-advanced"><summary>{t('What FloFi read')}</summary><ConditionReadings expression={conditionOf(rule)} report={report} timezone={rule.timezone}/></details>;
}
/** The sources a condition is read from here, each once. */
const conditionSources = (expression: NonNullable<ReturnType<typeof conditionOf>>, capabilities: CapabilityView | undefined, t: (key: string) => string) => sourceText([...new Set([...conditionLeaves(expression).values()]
  .flatMap(leaf => leaf.op === 'IS' ? sourcesOf(draftOf(leaf) as DraftPredicate, capabilities ?? { priceSource: 'chainlink' }) : []))], t);

// ── Create ───────────────────────────────────────────────────────────────────────────────────────────────────────────────────
/** Whether this deployment reads any price: what one price condition and a daily watch need, and a condition about yields or a wallet does not. */
const readsPrices = (capabilities: Pick<CapabilityView, 'observable' | 'tokenPrices'>) => capabilities.observable.length > 0 || Boolean(capabilities.tokenPrices);

/** The route of the draft's token on its own network, in the shape of a listed route (its pair is the exact token and that network's stablecoin). */
type FormRoute = Omit<RouteCapability, 'asset'> & { readonly asset: RouteCapability['asset'] | 'TOKEN' };
function tokenFormRoute(capabilities: CapabilityView | null, token: AutomationToken | null): FormRoute | undefined {
  const found = capabilities && token ? tokenRouteOf(capabilities, token.network) : null;
  return found && token ? { ...found, asset: 'TOKEN', base: token.symbol ?? tokenSwapAsset(token) ?? '' } : undefined;
}
/**
 * BUILD-FLOFI-DEFI-INTELLIGENCE-001 (C07): an automation written in a chat, as the form's first draft. Every value was checked when the link was read (`domain/automation-link.ts`);
 * the form checks it all again, and nothing is created before the person presses Create.
 */
export function draftOfHandoff(handed: AutomationHandoff): Partial<Draft> {
  // The chat that wrote it knew no time zone: "9:00" is nine on the clock of whoever opens it.
  if (handed.deviceZone) { const { deviceZone: _device, ...said } = handed; void _device; return { ...draftOfHandoff(said), timezone: browserZone() }; }
  const traded = (action: RouteAction | null) => action ? draftOfRoute(action) : { source: 'NONE' as const };
  if (!handed.complete) return { kind: 'PRICE_TRIGGER', name: handed.name, timezone: handed.timezone, every: String(handed.checkEveryMinutes), several: true, expression: handed.root, ...traded(handed.action) };
  const { input } = handed, moved = movedBy(input), action = moved?.kind === 'ROUTE' ? moved : null, plan = planBy(input);
  const does = plan ? draftOfPlan(plan.strategy) : traded(action);
  if (input.kind === 'DAILY_WATCH') return { kind: input.kind, name: input.name, watch: [...input.watch.assets], tokens: 'tokens' in input.watch ? input.watch.tokens : [], ...fieldsOfSchedule(input.schedule), timezone: input.schedule.timezone };
  if (input.kind === 'SCHEDULED_DCA') return { kind: input.kind, name: input.name, ...fieldsOfSchedule(input.schedule), timezone: input.schedule.timezone, ...moved?.kind === 'SUPPLY' ? draftOfSupply(moved) : does };
  if (input.expression) return { kind: input.kind, name: input.name, timezone: input.timezone, several: true, expression: draftOf(input.expression.root), every: String(input.expression.checkEveryMinutes), ...does };
  const c = input.condition;
  return { kind: input.kind, name: input.name, timezone: input.timezone, condition: c.type, every: String(c.checkEveryMinutes), ...'percent' in c ? { reference: c.reference, percent: c.percent } : { threshold: c.threshold },
    asset: c.asset, ...c.asset === 'TOKEN' ? { token: c.token } : {}, ...does };
}

export function CreateForm({ editing, reusing, capabilities, owner, busy, run, initial, onCreated, initialStep = 1, unfinished = false, onHeld, onDraftChange, onStepChange, otherWallet = null, automatic = null }: { /** "Automatic within limits" was chosen: the last step sets it up instead of creating a rule that asks every time. */ automatic?: { readonly lock: (held: boolean) => void; readonly verify?: (() => void) | undefined; readonly onAuthorized: () => void; readonly onAskInstead: () => void } | null; /** The condition came with parts to choose: each says what it misses from the start. */ unfinished?: boolean; editing?: RuleView; /** The ended automation this new one starts from. */ reusing?: RuleView; capabilities: CapabilityView; owner: WorkflowOwner; busy: boolean;
  run: (work: () => Promise<{ ok: boolean; code?: string }>, done?: Done) => Promise<boolean>; initial?: Partial<Draft>; onCreated?: () => void; initialStep?: number; /** What the form holds now, its own defaults included; null when it is gone. Never a draft to restore: nobody may have typed any of it. */ onHeld?: (draft: Draft | null) => void; onDraftChange?: (draft: Draft) => void; onStepChange?: (step: number) => void;
  otherWallet?: RouteWallet | null }) {
  const { t, language } = useLocale(), text = useAutomationText();
  const [telegram, setTelegram] = useState(editing?.telegramEnabled ?? true);
  const [d, setD] = useState<Draft>(() => {
    const base = { ...initialDraft(), ...initial };
    // Without any price the one price condition could never be created: the form opens on what this deployment does read.
    const unpriced = !editing && base.kind === 'PRICE_TRIGGER' && !base.several && !readsPrices(capabilities) && Boolean(capabilities.conditionMetrics?.length);
    return { ...base, ...unpriced ? { several: true, expression: startingPredicate('c1', capabilities) } : {}, watch: editing ? base.watch : base.watch.filter(a => capabilities.observable.includes(a)),
      asset: initial?.asset ?? (base.kind === 'SCHEDULED_DCA' ? capabilities.routes.find(r => r.executable)?.asset : capabilities.observable[0] ?? (capabilities.tokenPrices ? 'TOKEN' : undefined)) ?? base.asset };
  });
  const [authorized, setAuthorized] = useState(false), [setupLocked, setSetupLocked] = useState(false);
  const parentLock = automatic?.lock;
  useEffect(() => { parentLock?.(setupLocked); return () => parentLock?.(false); }, [parentLock, setupLocked]);
  const [step, setStep] = useState(initialStep), [issue, setIssue] = useState<string | null>(null), [planIssue, setPlanIssue] = useState<string | null>(null);
  /** Whether the person tried to go on with the condition as it is: only then does each part say what it misses. */
  const [conditionTried, setConditionTried] = useState(unfinished);
  // What the owner typed in percent; the draft keeps the exact basis points (or an invalid marker validation refuses).
  const [percent, setPercent] = useState(() => ({ slippageBps: bpsToPercent(d.slippageBps), maxSlippage: d.maxSlippage ? bpsToPercent(d.maxSlippage) : '' }));
  const heading = useRef<HTMLHeadingElement | null>(null), reuseKey = useRef('');
  if (reusing && !reuseKey.current) reuseKey.current = `reuse.${crypto.randomUUID()}`;
  const move = (next: number) => { setStep(next); onStepChange?.(next); setIssue(null); requestAnimationFrame(() => heading.current?.focus()); };
  /** The form as it is when an answer comes back, not as it was when it was asked for. */
  const nowDraft = useRef(d); nowDraft.current = d;
  // Told also when nobody typed it: as the form opens, and when it moves to a network that can be used. What the page says about automatic mode is about this and nothing older.
  const tellHeld = useRef(onHeld); tellHeld.current = onHeld;
  useEffect(() => { tellHeld.current?.(d); }, [d]);
  useEffect(() => () => tellHeld.current?.(null), []);
  const update = (patch: Partial<Draft>) => { const next = { ...d, ...patch }; setD(next); onDraftChange?.(next); setIssue(null); setPlanIssue(null); };
  /** Another asset to deposit: what was typed of the one before, its amount and its caps, is not a number of this one. */
  const depositOf = (supplyAsset: string) => ({ supplyAsset, amount: '', maxPerExecution: '', periodAmount: '' });
  const set = <K extends keyof Draft>(key: K, value: Draft[K]) => update({ [key]: value, ...(key === 'asset' || key === 'side') && (value === 'BTC' || d.asset === 'BTC') ? { network: '', recipient: '', quote: '' } : {},
    ...key === 'asset' && value === 'TOKEN' ? { side: 'BUY', network: '' } : {},
    // The network and the asset of a deposit are chosen for it, and are never the ones of the trade before it.
    ...key === 'source' && ([value, d.source].includes('SUPPLY') || [value, d.source].includes('PLAN')) ? { network: '', plan: null, ...depositOf('') } : {} });
  const setPercentField = (key: 'slippageBps' | 'maxSlippage', text: string) => {
    setPercent(prior => ({ ...prior, [key]: text }));
    set(key, key === 'maxSlippage' && !text ? '' : percentToBps(text) ?? INVALID_PERCENT);
  };

  // An alert with several conditions names its assets in them: the asset of the first step is only what a trade trades.
  const several = d.kind === 'PRICE_TRIGGER' && d.several, supplying = deposits(d), repeating = plans(d), assetless = several && d.source !== 'ROUTE' || supplying || repeating && d.kind === 'SCHEDULED_DCA';
  /** An edit keeps the condition of the saved rule whole: it is never offered as one price condition instead. */
  const ruleConditionSaved = editing?.expression !== undefined;
  const trades = d.kind !== 'DAILY_WATCH' && d.source === 'ROUTE', tokenTrade = trades && d.asset === 'TOKEN';
  const routes: readonly RouteCapability[] = useMemo(() => capabilities.routes.filter(r => r.asset === d.asset && (!r.side || r.side === d.side)), [capabilities, d.asset, d.side]);
  const route: FormRoute | undefined = d.asset === 'TOKEN' ? tokenFormRoute(capabilities, d.token) : routes.find(r => r.network === d.network && (d.asset !== 'BTC' || r.quote === d.quote));
  const markets = capabilities.supplies ?? [], market = supplying ? markets.find(item => item.network === d.network) : undefined;
  // A token's swap is offered only while a live route answers for exactly this token, side and amount.
  const live = useTokenRoute(tokenTrade && d.token ? { asset: 'TOKEN', token: d.token, side: d.side, network: d.token.network, amount: d.amount, slippageBps: Number(d.slippageBps) } : null);
  // The network follows the asset: it is kept while the chosen asset has a usable route there, otherwise the first usable route is chosen
  // (BUILD-FLOFI-PRODUCTION-CORRECTIONS-001: native ETH has no test-network route, so ETH → WETH must not stay on a mainnet the deployment gates off).
  useEffect(() => {
    if (supplying || repeating || (editing && d.network && d.asset === initial?.asset) || d.asset === 'BTC' || d.asset === 'TOKEN') return;
    const usable = (r: RouteCapability) => r.executable || mayOwn(r, otherWallet);
    const current = routes.find(r => r.network === d.network && (d.asset !== 'BTC' || r.quote === d.quote));
    if (current && usable(current)) return;
    const next = routes.find(usable) ?? current ?? routes[0];
    if (next && next.network !== d.network) setD(prev => ({ ...prev, network: next.network }));
  }, [supplying, repeating, d.asset, d.quote, d.network, routes, otherWallet]);
  // BUILD-FLOFI-PRODUCTION-CORRECTIONS-001: a route of the other wallet kind is owned by the person's wallet of that kind (`RouteWallet`). Its own
  // capabilities are read for that wallet (the server decides, as for the shown wallet); until it is connected and its session proven (or held by the
  // signed-in account) the form asks for exactly that, in place, and keeps the draft.
  const otherRoute = (r: Pick<FormRoute, 'reason' | 'network'>) => mayOwn(r, otherWallet);
  const needsOther = trades && Boolean(route && otherRoute(route)) || Boolean(market && otherRoute(market)) || Boolean(otherWallet && planOwner(d) && planOwner(d) !== owner.namespace);
  const routeOwner = needsOther ? otherWallet?.owner ?? null : owner;
  const routeOwnerKey = routeOwner ? `${routeOwner.namespace}:${routeOwner.address}` : null;
  const otherProven = Boolean(needsOther && otherWallet?.owner && otherWallet.proof?.proven === otherWallet.owner.address);
  const [other, setOther] = useState<{ readonly key: string; readonly capabilities: CapabilityView | null; readonly required: boolean; readonly code: string | null } | null>(null);
  useEffect(() => {
    if (!needsOther || !routeOwner || !routeOwnerKey) return;
    let live = true;
    void automationOverview(routeOwner).then(result => {
      if (live) setOther({ key: routeOwnerKey, capabilities: result.ok ? result.value.capabilities : null, required: !result.ok && result.code === 'WALLET_SESSION_REQUIRED', code: result.ok ? null : result.code });
    }, () => { if (live) setOther({ key: routeOwnerKey, capabilities: null, required: false, code: 'AUTOMATION_UNAVAILABLE' }); });
    return () => { live = false; };
    // The owner object is rebuilt on every render: the read keys on its identity, and runs again once its proof changes.
  }, [needsOther, routeOwnerKey, otherProven, otherWallet?.proof?.proofRevision, otherWallet?.proof?.accountKey]);
  const otherState = needsOther && other?.key === routeOwnerKey ? other : null;
  const routeCapabilities = needsOther ? otherState?.capabilities ?? null : capabilities;
  const effectiveRoute: FormRoute | undefined = needsOther && d.asset === 'TOKEN' ? tokenFormRoute(routeCapabilities, d.token) : needsOther ? routeCapabilities?.routes.find(r => r.asset === d.asset && r.network === d.network && r.quote === route?.quote && r.side === route?.side) : route;
  const notifyOnly = d.kind === 'DAILY_WATCH' || d.source === 'NONE';
  const effectiveMarket = needsOther ? routeCapabilities?.supplies?.find(item => item.network === d.network) : market;
  const planCapability = (needsOther ? routeCapabilities : capabilities)?.plans, /* A swap repeated as an operation keeps the swap's own flow: it needs no workflow runs. */ planUnavailable = repeating && Boolean(d.plan) && runsAsWorkflow(d.plan) && !planCapability?.executable;
  const actionIssue = repeating ? planUnavailable : supplying ? Boolean(market) && !effectiveMarket?.executable : trades && (!effectiveRoute || !effectiveRoute.executable);
  /** Why this deposit cannot be created, at any step: its market has no such asset or is not handed over here, or none of them is. */
  const supplyIssue = !supplying ? null : market && d.supplyAsset && !market.assets.includes(d.supplyAsset) ? 'AUTOMATION_SUPPLY_ASSET_UNSUPPORTED' : needsOther || market?.executable ? null : market || d.network ? market?.reason ?? 'OWNER_EXECUTION_NOT_IMPLEMENTED'
    : markets.every(item => !item.executable && !otherRoute(item)) ? markets.find(item => item.reason)?.reason ?? 'OWNER_EXECUTION_NOT_IMPLEMENTED' : null;
  const subjectMissing = repeating && !d.plan ? true : repeating && d.kind === 'SCHEDULED_DCA' ? false : supplying ? !market?.assets.includes(d.supplyAsset) : d.kind === 'DAILY_WATCH' ? !d.watch.length && !d.tokens.length : d.asset === 'TOKEN' && !d.token && !assetless;
  const saleRefused = tokenTrade && d.side === 'SELL' && Boolean(d.token) && (d.kind === 'SCHEDULED_DCA' || tokenSaleIssue(d.token!) === TOKEN_SALE_UNAVAILABLE);
  const routeRefused = tokenTrade && (saleRefused || live.status === 'checking' || live.status === 'unavailable');
  // Watching needs no route and no wallet of the token's network, so an alert is always offered in place of a trade that cannot be prepared.
  const toAlert = tokenTrade && d.token && capabilities.tokenPrices ? () => update({ kind: 'PRICE_TRIGGER', source: 'NONE' }) : undefined;
  const subject = d.asset === 'TOKEN' ? d.token ? tokenLabel(d.token) : '' : observedOf(d.asset);
  const conditionCapabilities = routeCapabilities ?? capabilities;
  // A condition reads the wallet that will own the automation: the other one, once its trade needs it.
  const checked = several ? conditionCheck(d, Date.now(), needsOther ? otherWallet?.kind : owner.namespace) : null, sentence = several && d.expression ? draftSentence(d.expression, Number(d.every), language as Language, d.timezone).text : '';
  // What a person already typed as one price condition starts the longer one, so nothing is written twice.
  const startSeveral = () => {
    if (d.expression) { update({ several: true }); return; }
    const percent = d.condition.startsWith('PERCENT'), fall = d.condition === 'PERCENT_DROP', metric = percent ? 'PRICE_CHANGE' : 'PRICE', offered = conditionCapabilities.conditionMetrics ?? [];
    const watched = (d.asset === 'TOKEN' ? { asset: d.asset, token: d.token } : { asset: observedOf(d.asset) }) as DraftPrice;
    update({ several: true, expression: !offered.includes(metric) ? startingPredicate('c1', conditionCapabilities) : { ...newPredicate('c1', metric, watched), comparison: percent ? fall ? 'LTE' : 'GTE' : d.condition === 'PRICE_BELOW' ? 'LT' : 'GT',
      reference: percent ? d.reference : '', value: percent ? d.percent && `${fall ? '-' : ''}${d.percent}` : d.threshold } });
  };
  const summary = several ? `${t('If {0}', sentence)} · ${t('checked every {0} min', d.every)} (${d.timezone})` : d.kind === 'PRICE_TRIGGER'
    ? `${subject} · ${t(d.condition === 'PRICE_BELOW' ? 'Price falls below' : d.condition === 'PRICE_ABOVE' ? 'Price rises above' : d.condition === 'PERCENT_DROP' ? 'Price falls by a percentage' : 'Price rises by a percentage')} ${d.condition.startsWith('PERCENT') ? `${d.percent}% · $${d.reference}` : `$${d.threshold}`} · ${t('checked every {0} min', d.every)} (${d.timezone})`
    : scheduleText({ schedule: scheduleOfFields(d), timezone: d.timezone }, language as Language);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (subjectMissing || routeRefused) return;
    if (tokenTrade && live.status !== 'ready' && step !== 2) { setIssue('AUTOMATION_AMOUNT_INVALID'); return; }
    if (step === 1) { if (!actionIssue) move(2); return; }
    if (checked && !checked.ok) {
      // A review can lose what it reviewed (another wallet was selected): the condition is fixed where it is written.
      if (step !== 2) move(2);
      setConditionTried(true); setIssue(checked.message);
      requestAnimationFrame(() => focusConditionProblem(document));
      return;
    }
    const incomplete = d.kind === 'PRICE_TRIGGER' ? null : calendarIssue(d);
    if (incomplete) { setIssue(incomplete); return; }
    let input: AutomationInput;
    try {
      input = editing ? editedInput(d, editing) : reusing ? reusedInput(d, reusing) : inputOf(d);
    } catch { setIssue(validTimeZone(d.timezone) ? 'AUTOMATION_EXPIRY_INVALID' : 'AUTOMATION_ZONE_INVALID'); return; }
    const valid = validateAutomationInput(input, Date.now());
    if (!valid.ok) { setIssue(valid.code); return; }
    if (!editing && endsBeforeFirstRun(valid.value.definition.schedule, valid.value.expiresAt, Date.now())) { setIssue('AUTOMATION_EXPIRES_BEFORE_FIRST_RUN'); return; }
    const boundAction = valid.value.action;
    if (boundAction?.kind === 'ROUTE') {
      const limitIssue = bindingViolation(valid.value.definition.limits, { asset: d.side === 'BUY' ? route?.quote ?? '' : boundAction.asset === 'TOKEN' ? tokenSwapAsset(boundAction.token) ?? '' : route?.base ?? '', amount: boundAction.amount }, boundAction.slippageBps);
      if (limitIssue) { setIssue(limitIssue); return; }
    }
    const overDeposit = boundAction?.kind === 'SUPPLY' ? bindingViolation(valid.value.definition.limits, { asset: boundAction.asset, amount: boundAction.amount }, null) : null;
    if (overDeposit) { setIssue(overDeposit); return; }
    const overPlan = boundAction?.kind === 'PLAN' ? bindingViolation(valid.value.definition.limits, movedOf(boundAction.strategy), planSlippage(boundAction.strategy)) : null;
    if (overPlan) { setIssue(overPlan); return; }
    const blocked = automationCapabilityIssue(input, routeCapabilities ?? capabilities);
    if (blocked) { setIssue(blocked); return; }
    if (step === 2) { move(3); return; }
    // The last step of an automatic one is its own setup, with its own buttons: nothing is created by this form.
    if (automatic) return;
    if (needsOther && !routeOwner) { setIssue('ROUTE_WALLET_SESSION_REQUIRED'); return; }
    const target = routeOwner ?? owner, elsewhere = target !== owner;
    const created = await run(async () => {
      const submitted = 'action' in input && input.action?.kind === 'ROUTE' && input.action.asset === 'BTC' && input.action.side === 'SELL'
        ? { ...input, action: { ...input.action, bitcoinSource: effectiveRoute?.bitcoinSource } } : input;
      const result = editing ? await editAutomation(owner, editing.ruleId, editing.version, submitted, telegram)
        // Of the wallet that owned the ended one. Its key makes one press one automation, also when the answer is lost.
        : reusing && !elsewhere ? await reuseAutomation(owner, reusing.ruleId, submitted, reuseKey.current) : await createAutomation(target, submitted);
      // Which step of the plan stopped it, in its own words.
      if (!result.ok && boundAction?.kind === 'PLAN' && result.detail?.step !== undefined) setPlanIssue(planErrorText(result.code, result.detail.step, boundAction.strategy, language as Language));
      // The wallet the route uses lost its session: it is asked for again here; the shown wallet's own access is not affected.
      if (elsewhere && !result.ok && result.code === 'WALLET_SESSION_REQUIRED') {
        setOther(current => current && { ...current, capabilities: null, required: true });
        return { ok: false, code: 'ROUTE_WALLET_SESSION_REQUIRED' };
      }
      return result;
    }, editing ? 'Automation updated.' : notifyOnly || !elsewhere ? 'Automation created' : target.namespace === 'solana'
      ? 'Automation created for your Solana wallet. Select that wallet in the wallet selector to see and manage it.'
      : 'Automation created for your EVM wallet. Select that wallet in the wallet selector to see and manage it.');
    if (created) onCreated?.();
  }
  let automatedInput: AutomationInput | null = null;
  if (automatic && step === 3) try { automatedInput = inputOf(d); } catch { /* the step before it says what is missing */ }
  const named = (control: ReactNode, label: string) => isValidElement<{ 'aria-label'?: string }>(control) && (control.type === 'input' || control.type === 'select') ? cloneElement(control, { 'aria-label': label }) : control;
  const field = (label: string, control: ReactNode, wide = false) => <label className={wide ? 'automation-field automation-field-wide' : 'automation-field'}>{label}{named(control, label)}</label>;
  const periodSelect = (value: string, onChange: (v: string) => void, label: string) => <select aria-label={t(label)} value={value} onChange={e => onChange(e.currentTarget.value)}>{['DAY', 'WEEK', 'MONTH'].map(p => <option key={p} value={p}>{t(p.toLowerCase())}</option>)}</select>;
  /** A cap by its label, with what it is counted in: the coin a purchase spends, the asset a sale sells, or the one a deposit puts in. */
  const spent = repeating ? assetName(planSpend(d)?.asset ?? '') : supplying ? d.supplyAsset : route ? d.side === 'BUY' ? route.quote : route.base : '', capped = (label: string) => spent ? `${t(label)} (${spent})` : t(label);
  const checkEverySelect = <select value={d.every} onChange={e => set('every', e.currentTarget.value)}>{Array.from(new Set(['5', '15', '30', '60', '240', '1440', d.every])).map(m => <option key={m} value={m}>{t('{0} minutes', m)}</option>)}</select>;
  const expression = checked?.ok ? checked.expression : null, hours = d.kind !== 'PRICE_TRIGGER' || Boolean(expression && nodesOf(expression.root).some(node => node.op === 'DURING'));
  return <form className="automation-form automation-guided" aria-label={t(editing ? 'Edit automation' : reusing ? 'New automation from an ended one' : 'Create an automation')} onSubmit={event => void submit(event)}>
    <ol className="automation-stepper" aria-label={t('Creation steps')}>{['What', 'When', 'Review'].map((label, i) => <li key={label} aria-current={step === i + 1 ? 'step' : undefined}><span>{i + 1}</span>{t(label)}</li>)}</ol>
    <h3 ref={heading} tabIndex={-1}>{t(step === 1 ? 'What do you want to do?' : step === 2 ? 'When should it happen?' : notifyOnly ? 'Review' : 'Review and authorize')}</h3>
    {/* BUILD-FLOFI-PRODUCTION-CORRECTIONS-001: the wallet that will own an automation of the other kind is said before it is created. */}
    {step > 1 && needsOther && routeOwner && <p className="automation-route-owner">{t('This automation is created for your {0} wallet {1}.', routeOwner.namespace === 'solana' ? 'Solana' : 'EVM',
      `${routeOwner.address.slice(0, 6)}…${routeOwner.address.slice(-4)}`)}</p>}
    {step === 1 && <>
      <p className="muted">{t(supplying ? RECURRING_DEPOSIT : repeating && d.kind === 'SCHEDULED_DCA' ? RECURRING_PLAN : KIND_LABEL[d.kind])}</p>
      <div className="automation-grid">
        {field(t('Name'), <input value={d.name} maxLength={80} onChange={e => set('name', e.currentTarget.value)} required/>, true)}
        {editing?.source ? <p>{text.action(editing.action)}</p> : d.kind === 'DAILY_WATCH' ? <fieldset className="automation-assets automation-field-wide"><legend>{t('Assets to check')}</legend>{(['BTC', 'ETH', 'SOL'] as const).map(a => <label key={a}><input type="checkbox" checked={d.watch.includes(a)} disabled={!capabilities.observable.includes(a) || !d.watch.includes(a) && d.watch.length + d.tokens.length >= WATCH_MAX} onChange={e => set('watch', e.currentTarget.checked ? [...d.watch, a] : d.watch.filter(x => x !== a))}/>{a}</label>)}
          {(capabilities.tokenPrices || d.tokens.length > 0) && <WatchTokens tokens={d.tokens} listed={d.watch.length} disabled={busy} onChange={tokens => set('tokens', tokens)}/>}</fieldset> : <>
          {!assetless && field(t(d.kind === 'PRICE_TRIGGER' && !several ? 'Watched asset' : 'Asset'), <select value={d.asset} onChange={e => set('asset', e.currentTarget.value as Draft['asset'])}>{TRADED_CHOICES.map(a => <option key={a} value={a} disabled={d.kind === 'PRICE_TRIGGER' && !several && !capabilities.observable.includes(observedOf(a))}>{a}</option>)}
            {(capabilities.tokenPrices || d.asset === 'TOKEN') && <option value="TOKEN">{t('Another token')}</option>}</select>)}
          {!assetless && d.asset === 'TOKEN' && <div className="automation-field automation-field-wide">
            <AutomationTokenPicker value={d.token} disabled={busy} onChange={token => update({ token, network: token?.network ?? '', ...d.side === 'SELL' ? { side: 'BUY' } : {} })}/></div>}
          {field(t('Prepare'), <select value={d.source} onChange={e => set('source', e.currentTarget.value as Draft['source'])}><option value="ROUTE">{t('A buy or a sell')}</option>{d.kind === 'SCHEDULED_DCA' && (markets.length > 0 || supplying) && <option value="SUPPLY">{t('A deposit in Aave')}</option>}{(capabilities.plans || repeating) && <option value="PLAN">{t('A saved workflow')}</option>}{d.kind === 'PRICE_TRIGGER' && <option value="NONE">{t('Nothing — notify me only')}</option>}</select>)}

          {repeating && <>
            {(!editing && !reusing || !d.plan) && <PlanChoice owner={owner} plan={d.plan} shown={plannedOf(d)} disabled={busy} onChange={(plan, workflow) => { const at = nowDraft.current; if (!plans(at)) return;
              // A limit is a number of what the plan before it moved.
              const next = { ...at, maxPerExecution: '', periodAmount: '', ...plan ? draftOfPlan(plan) : { plan: null, amount: '' }, name: at.name || workflow }; nowDraft.current = next; setD(next); onDraftChange?.(next); setIssue(null); setPlanIssue(null); }}/>}
            {(editing || reusing) && d.plan && <div className="automation-field-wide"><PlanSummary plan={plannedOf(d) ?? d.plan}/></div>}
            {d.plan && operationOf(d.plan) && field(t('Amount ({0})', assetName(operationOf(d.plan)!.asset)), <input inputMode="decimal" value={d.amount} onChange={e => set('amount', e.currentTarget.value.trim())} required/>)}
          </>}
          {supplying && <>
            {field(t('Network'), <select required value={d.network} onChange={e => { const network = e.currentTarget.value; update({ network, ...markets.find(item => item.network === network)?.assets.includes(d.supplyAsset) ? {} : depositOf('') }); }}><option disabled value="">{t('Choose a network')}</option>
              {markets.map(item => <option key={item.network} value={item.network} disabled={!item.executable && !otherRoute(item)}>{t(item.networkLabel)}{item.executable || otherRoute(item) ? '' : ` — ${t('not available here')}`}</option>)}</select>)}
            {field(t('Asset'), <select required value={d.supplyAsset} disabled={!market} onChange={e => update(depositOf(e.currentTarget.value))}><option disabled value="">{t('Choose an asset')}</option>{market?.assets.map(asset => <option key={asset} value={asset}>{asset}</option>)}</select>)}
            {field(d.supplyAsset ? t('Amount ({0})', d.supplyAsset) : t('Amount'), <input inputMode="decimal" disabled={!d.supplyAsset} value={d.amount} onChange={e => set('amount', e.currentTarget.value.trim())} required/>)}
          </>}
          {d.source === 'ROUTE' && <>
            {field(t('Side'), <select value={d.side} onChange={e => set('side', e.currentTarget.value as Draft['side'])}><option value="BUY">{t('Buy')}</option>
              {(d.asset !== 'TOKEN' || d.side === 'SELL' || d.kind === 'PRICE_TRIGGER' && d.token && tokenSellable(d.token)) && <option value="SELL">{t('Sell')}</option>}</select>)}
            {d.asset === 'TOKEN' ? null : d.asset === 'BTC' ? <>
              {field(t('Network'), <select required value={route ? routeValue(route) : ''} onChange={e => {
                const selected = routes.find(r => routeValue(r) === e.currentTarget.value);
                if (selected) {
                  const next = { ...d, network: selected.network, quote: selected.quote, recipient: '', amount: '' };
                  setD(next); onDraftChange?.(next); setIssue(null);
                }
              }}><option disabled value="">{t('Choose network and stablecoin')}</option>{routes.map(r => <option key={routeValue(r)} value={routeValue(r)} disabled={!r.executable && !otherRoute(r)}>{t(r.networkLabel)} · {r.quote}</option>)}</select>)}
              {effectiveRoute && <BitcoinRecipient route={{ ...effectiveRoute, asset: 'BTC' }} value={d.recipient ?? ''} change={recipient => set('recipient', recipient)}/>}
            </> : field(t('Network'), <select value={d.network} onChange={e => set('network', e.currentTarget.value)} disabled={!routes.length}>{routes.map(r => <option key={r.network} value={r.network} disabled={!r.executable && !otherRoute(r)}>{t(r.networkLabel)}{r.executable || otherRoute(r) ? '' : ` — ${t('not available here')}`}</option>)}</select>)}
            {field(route ? t('Amount ({0})', d.side === 'BUY' ? route.quote : route.base) : t('Amount'), <input inputMode="decimal" value={d.amount} onChange={e => set('amount', e.currentTarget.value.trim())} required/>)}
          </>}
        </>}
      </div>
      {actionIssue && trades && d.asset === 'BTC' && d.side === 'SELL' && !routes.some(r => r.executable) && routes.some(r => r.reason === 'BITCOIN_WALLET_PROOF_REQUIRED') &&
        <p role="status">{text.error('BITCOIN_WALLET_PROOF_REQUIRED')}</p>}
      {saleRefused ? <p role="status">{t(TOKEN_SALE_UNAVAILABLE)}</p> : tokenTrade && !actionIssue && <TokenRouteNote route={live} onAlert={toAlert}/>}
      {actionIssue && trades && !needsOther && !subjectMissing && (d.asset !== 'BTC' || !routes.length || route) && <p role="status">{text.error(d.asset === 'BTC' ? 'BTC_EXECUTION_ROUTE_UNAVAILABLE' : route?.reason ?? 'OWNER_EXECUTION_NOT_IMPLEMENTED')}</p>}
      {actionIssue && toAlert && <p><button type="button" className="workspace-action" onClick={toAlert}>{t('Create a price alert instead')}</button></p>}
    </>}
    {supplyIssue && <p role="status">{text.error(supplyIssue)}</p>}
    {planUnavailable && !needsOther && <p role="status">{text.error(planCapability?.reason ?? 'WORKFLOW_RUNS_NOT_ENABLED')}</p>}
    {planIssue && <p role="alert">{planIssue}</p>}
    {step > 1 && tokenTrade && !actionIssue && !saleRefused && live.status !== 'ready' && <TokenRouteNote route={live} onAlert={toAlert}/>}
    {/* BUILD-FLOFI-PRODUCTION-CORRECTIONS-001: the wallet a route of the other kind needs, at any step (its session can lapse before Create). */}
    {actionIssue && needsOther && otherWallet && <div className="automation-route-wallet">
      <p role="status">{t(otherWallet.kind === 'solana' ? 'This network uses your Solana wallet. Connect or verify it to continue; your draft is kept.'
        : 'This network uses your EVM wallet. Connect or verify it to continue; your draft is kept.')}</p>
      {!otherWallet.owner || otherState?.required ? <WalletProof namespace={otherWallet.kind} proof={otherWallet.owner ? otherWallet.proof : { ...otherWallet.proof, proven: null }} automationOwner={otherWallet.owner?.address}/>
        : otherState ? <p>{text.error(repeating ? planCapability?.reason ?? 'WORKFLOW_RUNS_NOT_ENABLED' : effectiveMarket ? effectiveMarket.reason ?? 'OWNER_EXECUTION_NOT_IMPLEMENTED' : effectiveRoute ? effectiveRoute.reason ?? 'OWNER_EXECUTION_NOT_IMPLEMENTED' : otherState.code ?? 'AUTOMATION_UNAVAILABLE')}</p>
        : <p className="muted">{t('Checking this wallet…')}</p>}
    </div>}
    {step === 2 && <>{/* The one price condition is the form it always was. Several conditions are a choice beside it, where this deployment reads them; a saved one stays what it is. */}
    {d.kind === 'PRICE_TRIGGER' && !ruleConditionSaved && (readsPrices(conditionCapabilities) || !several) && Boolean(conditionCapabilities.conditionMetrics?.length) && <div className={`delegation-mode ${conditionStyles.mode}`} role="radiogroup" aria-label={t('How many conditions')}>
      <label><input type="radio" name="automation-condition" checked={!several} disabled={busy} onChange={() => update({ several: false })}/> {t('One price condition')}</label>
      <label><input type="radio" name="automation-condition" checked={several} disabled={busy} onChange={startSeveral}/> {t('Several conditions')}</label></div>}
    {several && d.expression && <Suspense fallback={<p role="status">{t('Loading…')}</p>}><ConditionEditor draft={d.expression} onChange={expression => update({ expression })} checkEveryMinutes={Number(d.every)} timezone={d.timezone}
      capabilities={conditionCapabilities} owner={routeOwner ?? owner} account={accountHere() ?? ''} issues={conditionTried && checked && !checked.ok ? checked.issues : null} disabled={busy}/></Suspense>}
    <div className="automation-grid">
      {d.kind !== 'PRICE_TRIGGER' ? <>
        {field(t('Repeat'), <select value={d.frequency} onChange={e => update(withFrequency(d, e.currentTarget.value as Draft['frequency'], d.timezone, Date.now()) as Partial<Draft>)}>{FREQUENCIES.map(item => <option key={item} value={item}>{t(FREQUENCY_LABEL[item])}</option>)}</select>)}
        {d.frequency === 'WEEKLY' && field(t('Day'), <select value={d.weekday} onChange={e => set('weekday', e.currentTarget.value)}>{WEEKDAYS.map((w, i) => <option key={w} value={String(i + 1)}>{t(w)}</option>)}</select>)}
        {d.frequency === 'BIWEEKLY' && field(t('First date'), <FirstDateInput value={d.calendar.from} timezone={d.timezone} onChange={from => set('calendar', { ...d.calendar, from })}/>)}
        {d.frequency === 'MONTHLY' && field(t('Day of the month'), <MonthDaySelect value={d.calendar.monthDay} onChange={monthDay => set('calendar', { ...d.calendar, monthDay })}/>)}
        {field(t('Time'), <input type="time" value={d.time} onChange={e => set('time', e.currentTarget.value)} required/>)}
        {d.frequency === 'CUSTOM' && <ChosenDays calendar={d.calendar} time={d.time} disabled={busy} onChange={calendar => set('calendar', calendar)}/>}
      </> : several ? field(t('Check every'), checkEverySelect) : <>
        {field(t('Condition'), <select value={d.condition} onChange={e => set('condition', e.currentTarget.value as Draft['condition'])}><option value="PRICE_BELOW">{t('Price falls below')}</option><option value="PRICE_ABOVE">{t('Price rises above')}</option><option value="PERCENT_DROP">{t('Price falls by a percentage')}</option><option value="PERCENT_RISE">{t('Price rises by a percentage')}</option></select>)}
        {d.condition === 'PRICE_BELOW' || d.condition === 'PRICE_ABOVE' ? field(t('Threshold (USD)'), <input inputMode="decimal" value={d.threshold} onChange={e => set('threshold', e.currentTarget.value.trim())} required/>) : <>{field(t('Reference price (USD)'), <input inputMode="decimal" value={d.reference} onChange={e => set('reference', e.currentTarget.value.trim())} required/>)}{field(t('Percentage'), <input inputMode="decimal" value={d.percent} onChange={e => set('percent', e.currentTarget.value.trim())} required/>)}</>}
        {field(t('Check every'), checkEverySelect)}
      </>}
      {/* The same named zones as every automation card, and a field for any other. */}
      <div className="automation-field-wide automation-zone"><ZoneChoice value={d.timezone} disabled={busy} others={false} onChange={timezone => set('timezone', timezone)}/>
        <label className="automation-field"><input list="automation-zones" aria-label={t('Time zone')} value={d.timezone} onChange={e => set('timezone', e.currentTarget.value.trim())} required/><datalist id="automation-zones">{zones().map(z => <option key={z} value={z}/>)}</datalist></label></div>
    </div>
    <details className="automation-advanced"><summary>{t('Advanced settings')}</summary><div className="automation-grid">
      {d.kind !== 'DAILY_WATCH' && <>
        {!editing?.source && d.source === 'ROUTE' && field(t('Max price difference (%)'), <input inputMode="decimal" value={percent.slippageBps} onChange={e => setPercentField('slippageBps', e.currentTarget.value.trim())} required/>)}
        {!notifyOnly && (!repeating || spent) && field(capped('Max per execution'), <input inputMode="decimal" value={d.maxPerExecution} placeholder={d.amount} onChange={e => set('maxPerExecution', e.currentTarget.value.trim())}/>)}
        {!notifyOnly && (!repeating || spent) && field(capped('Max amount per period'), <span className="automation-pair"><input inputMode="decimal" aria-label={capped('Max amount per period')} value={d.periodAmount} onChange={e => set('periodAmount', e.currentTarget.value.trim())}/>{periodSelect(d.periodAmountPeriod, v => set('periodAmountPeriod', v), 'Amount period')}</span>)}
        {field(t('Max proposals per period'), <span className="automation-pair"><input inputMode="numeric" aria-label={t('Max proposals per period')} value={d.periodCount} onChange={e => set('periodCount', e.currentTarget.value.trim())}/>{periodSelect(d.periodCountPeriod, v => set('periodCountPeriod', v), 'Proposal period')}</span>)}
        {field(t('Cooldown (minutes)'), <input inputMode="numeric" value={d.cooldown} onChange={e => set('cooldown', e.currentTarget.value.trim())}/>)}
        {!notifyOnly && !supplying && !repeating && field(t('Max price difference limit (%)'), <input inputMode="decimal" value={percent.maxSlippage} onChange={e => setPercentField('maxSlippage', e.currentTarget.value.trim())}/>)}
      </>}
      {field(t('Expires on'), <input type="date" disabled={Boolean(editing)} value={d.expires} onChange={e => set('expires', e.currentTarget.value)}/>)}
    </div></details></>}
    {step >= 2 && <div className="automation-review-summary"><strong>{d.name}</strong>{/* While a condition is written its editor already says it whole. */ !(several && step === 2) && <p>{summary}</p>}
      {d.kind !== 'PRICE_TRIGGER' && <ScheduleOutlook fields={d} timezone={d.timezone} next={!editing && !reusing}/>}
      {/* A link from a chat opens here: the clock its hours are on is chosen without going back. */}
      {step === 3 && !editing && hours && <ZoneChoice value={d.timezone} disabled={busy} onChange={timezone => set('timezone', timezone)}/>}
      {d.asset === 'BTC' && d.source === 'ROUTE' && d.kind !== 'DAILY_WATCH' && <p>{d.side === 'BUY' ? 'Bitcoin' : `Bitcoin ${effectiveRoute?.bitcoinSource} → ${d.quote}`} · {d.recipient}</p>}
      {repeating && d.plan ? <PlanSummary plan={plannedOf(d)!}/> : <p>{d.kind === 'DAILY_WATCH' ? `${t('Assets')}: ${[...d.watch, ...d.tokens.map(tokenLabel)].join(', ')} · ${t('Notify me only')}` : d.source === 'NONE' ? t('Notify me only') : supplying ? depositText(d.amount, d.supplyAsset, t(market?.networkLabel ?? d.network), language as Language) : t('Prepare {0} {1} → {2} on {3}', d.amount, d.side === 'BUY' ? route?.quote ?? '' : route?.base ?? '', d.side === 'BUY' ? route?.base ?? '' : route?.quote ?? '', t(route?.networkLabel ?? d.network))}</p>}
      {/* P04: the last look before Create names each exact token: a symbol alone cannot tell two tokens apart. */}
      {(d.kind === 'DAILY_WATCH' ? d.tokens : [...d.asset === 'TOKEN' && d.token && !assetless ? [d.token] : [], ...(expression ? expressionTokens(expression) : []).filter(token => assetless || d.asset !== 'TOKEN' || !sameToken(token, d.token))]).map(token => <TokenIdentity key={`${token.network}:${token.mint}`} token={token}/>)}
    </div>}
    {editing && step === 2 && <label><input type="checkbox" checked={telegram} onChange={event => setTelegram(event.currentTarget.checked)}/> {t('Telegram')}</label>}
    {step === 3 && expression && <ConditionPreview owner={routeOwner ?? owner} expression={expression} timezone={d.timezone} input={{ version: 1, kind: 'PRICE_TRIGGER', name: d.name, timezone: d.timezone, expression, action: null, limits: NO_LIMITS, expiresAt: null }}/>}
    {step === 3 && <>
      {editing && <p>{t(telegram ? 'Telegram when connected' : 'Notifications: FloFi')}</p>}
      {/* Owner decision of 2026-12-23: figures and short labels only, and a limit nobody set is not listed. How it runs is the mode chosen above. */}
      <dl className="automation-facts">
        {d.kind !== 'DAILY_WATCH' && <>
          {!notifyOnly && d.maxPerExecution && <div><dt>{t('Max per execution')}</dt><dd>{`${d.maxPerExecution} ${spent}`.trim()}</dd></div>}
          {!notifyOnly && d.periodAmount && <div><dt>{t('Max amount per period')}</dt><dd>{`${`${d.periodAmount} ${spent}`.trim()} / ${t(d.periodAmountPeriod.toLowerCase())}`}</dd></div>}
          {d.periodCount && <div><dt>{t('Max proposals per period')}</dt><dd>{`${d.periodCount} / ${t(d.periodCountPeriod.toLowerCase())}`}</dd></div>}
          {Number(d.cooldown) > 0 && <div><dt>{t('Cooldown (minutes)')}</dt><dd>{d.cooldown}</dd></div>}
          {d.source === 'ROUTE' && <div><dt>{t('Max price difference')}</dt><dd>{percentLabel(d.slippageBps)}</dd></div>}
          {!notifyOnly && !supplying && d.maxSlippage && <div><dt>{t('Max price difference limit')}</dt><dd>{percentLabel(d.maxSlippage)}</dd></div>}
        </>}
        {/* An automatic one always has a last day: it is one of the limits below. */}
        {!automatic && <div><dt>{t('Expires on')}</dt><dd>{d.expires ? `${calendarDate(d.expires, language as Language)} (${d.timezone})` : t('No expiration')}</dd></div>}
      </dl>
    </>}
    {issue && <p role="alert">{ERROR_TEXT[issue] ? text.error(issue) : t(issue)}</p>}
    {automatic && step === 3 && automatedInput && <AutomaticSetup key={JSON.stringify(automatedInput)} owner={owner} automation={automatedInput} verify={automatic.verify} onLock={setSetupLocked} onAuthorized={() => { setAuthorized(true); automatic.onAuthorized(); }} onAskInstead={automatic.onAskInstead} disabled={busy}/>}
    <div className="automation-row-actions">{(editing || reusing) && <button type="button" className="workspace-action" disabled={busy} onClick={onCreated}>{t('Cancel')}</button>}{step > 1 && <button type="button" className="workspace-action" disabled={busy || setupLocked} onClick={() => authorized ? onCreated?.() : move(step - 1)}>{t(authorized ? 'Close' : 'Back')}</button>}{!(automatic && step === 3) && <button type="submit" className="workspace-action primary-action" disabled={busy || Boolean(actionIssue) || subjectMissing || routeRefused}>{t(busy ? editing ? 'Saving…' : 'Creating automation…' : step === 3 ? editing ? 'Save changes' : 'Create automation' : 'Continue')}</button>}</div>
  </form>;
}

/** The notice after a successful operation: fixed, or read from the operation's own result (BUILD-FLOFI-PRODUCT-FIX-003 P01). */
type Done = string | ((result: { ok: boolean; code?: string; value?: unknown }) => string | undefined);
/** P01: how often an open connection code re-reads the persisted link state, and the bot's own link for a code. */
const LINK_POLL_MS = 4_000;
export const telegramStartUrl = (code: string) => `https://t.me/FloFiAppBot?start=auto_${encodeURIComponent(code)}`;
// ── Notifications ────────────────────────────────────────────────────────────────────────────────────────────────────────────
type Run = (work: () => Promise<{ ok: boolean; code?: string }>, done?: Done) => Promise<boolean>;
/**
 * BUILD-FLOFI-PRODUCT-FIX-005 (P04): fired after this page connects or disconnects Telegram, so every surface showing the link (Automations and
 * My account → Notifications) reads the same persisted state again. Carries only the instance that changed it (which already refreshed).
 */
export const LINK_CHANGED_EVENT = 'flofi:telegram-link-changed';
/**
 * BUILD-FLOFI-WALLET-PARITY-MASTER-002 (P11): the open connection codes of this page, in its memory only. The server keeps one unused code per account (or per
 * wallet, without one), so a code each surface kept for itself was dead the moment another surface asked for one, and a surface drawn again forgot the
 * code Telegram was about to send. Automations, My account and the Canvas card now open the same code. It is never shown or stored, and it is forgotten
 * when it links, once it expired, and when another FloFi account is signed in here. `refused`: the browser refused the tab, so the page offers the link.
 */
type OpenCode = { readonly view: LinkCodeView; readonly account: string | null; readonly askedAt: number; readonly refused: boolean };
/** How long another press opens the same code again. After it, Connect asks for a new one: the bot may have said that this one no longer works. */
const REOPEN_MS = 120_000;
const openCodes = new Map<string, OpenCode>(), codeListeners = new Set<() => void>();
const ACCOUNT_CODE = 'account', ownerCode = (owner: WorkflowOwner) => `${owner.namespace}:${owner.address}`;
/** Tells the page's other surfaces that the Telegram link changed. What Automations remembers of it is from before (MASTER-003 P13). */
const announceLink = (self: object) => { forgetPage('automations'); window.dispatchEvent(new CustomEvent(LINK_CHANGED_EVENT, { detail: self })); };
const codesChanged = () => { for (const listener of [...codeListeners]) listener(); };
/** The FloFi account signed in on this page ('' for none; null while that is not known), as the wallet proof reads it. */
const accountHere = (): string | null => { const privy = currentFloFiPrivy(); return privy?.ready ? privy.userId ?? '' : null; };
/** The account's own code serves every wallet of it; a wallet's code serves that wallet. */
function openCodeOf(owner: WorkflowOwner | null, account: string | null): OpenCode | null {
  if (!owner) return null;
  return [ACCOUNT_CODE, ownerCode(owner)].map(key => openCodes.get(key)).find(open => open && (open.account === null || open.account === account) && !codeExpired(open.view)) ?? null;
}
function forgetCodes(which: (open: OpenCode, key: string) => boolean): void {
  let changed = false;
  for (const [key, open] of [...openCodes]) if (which(open, key)) { openCodes.delete(key); changed = true; }
  if (changed) codesChanged();
}
const codeExpired = (view: LinkCodeView) => !(Date.parse(view.expiresAt) > Date.now());
/** Test seam: a fresh page. */
export const forgetTelegramCodes = () => forgetCodes(() => true);
/** A tab reserved while the click is handled (an await later the browser would refuse one), or null when the browser refuses it anyway. */
function reserveTab(): Window | null {
  let tab: Window | null = null;
  try { tab = window.open('about:blank', '_blank'); if (tab) tab.opener = null; return tab; }
  catch { tab?.close(); return null; }
}
/** Sends the reserved tab to the bot. This page is never sent there: it holds the person's work and shows when the link is made. */
function openBot(tab: Window | null, view: LinkCodeView): boolean {
  try { if (!tab || tab.closed) return false; tab.location.replace(telegramStartUrl(view.code)); return true; } catch { return false; }
}
/**
 * The one Telegram connection (BUILD-FLOFI-PRODUCT-FIX-004 P01, shared by Automations and My account in FIX-005 P04): the server's single-use
 * code, the bot's deep link opened directly, the persisted link re-read while a code is open, and the owner-verified disconnect. Nothing here
 * authorizes anything; every operation is the existing server action for this owner. `reload` starts a read after a change; `poll` (P11) joins one
 * already on its way, so a read slower than the interval is waited for, never thrown away and asked again.
 */
function useTelegramLink({ overview, owner, run, reload, poll = reload, scope }: { overview: OverviewView | null; owner: WorkflowOwner | null; run: Run;
  reload?: (() => void) | undefined; poll?: (() => void) | undefined; /** The account the page was loaded for: with another one signed in, nothing is connected or ended. */ scope?: string | undefined }) {
  const { t } = useLocale(), page = scope === undefined ? [] as const : [scope] as const;
  const linked = Boolean(overview?.telegram.linked || overview?.telegram.account?.linked);
  const account = accountHere(), self = useRef<object>({}), [, setDrawn] = useState(0);
  const open = openCodeOf(owner, account), code = open?.view ?? null;
  useEffect(() => {
    const redraw = () => setDrawn(value => value + 1);
    codeListeners.add(redraw);
    // A code that ran out while no surface showed it is not announced later.
    forgetCodes(open => codeExpired(open.view));
    return () => { codeListeners.delete(redraw); };
  }, []);
  useEffect(() => {
    if (account === null) return;
    // Asked for before the page knew who is signed in: it is this first known account's (the server bound the code to its session).
    for (const [key, open] of openCodes) if (open.account === null) openCodes.set(key, { ...open, account });
    forgetCodes(open => open.account !== account);
  }, [account]);
  // A link made in Telegram while this page showed its code is announced to the other surfaces once. Only by a surface that saw it not linked while the code
  // was open: one that has not read a disconnect yet still says "linked", and would drop the new code everywhere.
  const waited = useRef<LinkCodeView | null>(null);
  useEffect(() => {
    if (!linked && overview) waited.current = code;
    if (!linked || !code || !owner || waited.current !== code) return;
    forgetCodes((_, key) => key === ACCOUNT_CODE || key === ownerCode(owner));
    announceLink(self.current);
  }, [linked, code, owner, overview]);
  // A change made by another surface of this page (My account or Automations) is read again here.
  useEffect(() => {
    if (!reload) return;
    const changed = (event: Event) => { if ((event as CustomEvent<object>).detail !== self.current) reload(); };
    window.addEventListener(LINK_CHANGED_EVENT, changed);
    return () => window.removeEventListener(LINK_CHANGED_EVENT, changed);
  }, [reload]);
  // BUILD-FLOFI-PRODUCT-FIX-004 (P01): the link is made in Telegram (often on another device), so while a code is open and nothing is linked yet the
  // persisted state is read again every few seconds — bounded by the code's own expiry, stopped once linked, on unmount or when the code is replaced.
  useEffect(() => {
    if (!code || linked) return;
    const left = Date.parse(code.expiresAt) - Date.now();
    if (!(left > 0)) return;
    const timer = poll ? setInterval(() => { if (document.visibilityState === 'visible') poll(); }, LINK_POLL_MS) : undefined;
    const end = setTimeout(() => { clearInterval(timer); setDrawn(value => value + 1); }, left);
    // The person comes back from Telegram: read at once.
    const wake = () => { if (poll && document.visibilityState === 'visible') poll(); };
    window.addEventListener('focus', wake);
    window.addEventListener('pageshow', wake);
    document.addEventListener('visibilitychange', wake);
    return () => { clearInterval(timer); clearTimeout(end); window.removeEventListener('pageshow', wake); window.removeEventListener('focus', wake); document.removeEventListener('visibilitychange', wake); };
  }, [code, linked, poll]);
  const forget = () => { if (owner) forgetCodes((_, key) => key === ACCOUNT_CODE || key === ownerCode(owner)); };
  // BUILD-FLOFI-PRODUCT-FIX-003 (P01): success is what the server confirms. A link that is still in place after the call (one held through
  // another FloFi account than the one signed in here) is reported, never presented as disconnected; the overview refreshes either way.
  const unlink = async () => {
    if (!owner) return { ok: false, code: 'WALLET_SESSION_REQUIRED' };
    const result = await unlinkTelegram(owner, ...page);
    if (result.ok && result.value.linked) return { ok: false, code: 'AUTOMATION_CHAT_LINK_HELD_ELSEWHERE' };
    return result;
  };
  const disconnect = () => void run(unlink, result => (result.value as { unlinked?: boolean } | undefined)?.unlinked ? t('Telegram unlinked.') : t('Telegram was not linked.'))
    .then(done => {
      if (!done) return;
      // A code that already made this link is used up: the next Connect asks for a new one.
      forget();
      announceLink(self.current);
    });
  const connect = () => {
    if (!owner) return;
    // Straight to the bot, with the code just asked for when there is one. A refused tab leaves "Open Telegram", the same link for the person to tap.
    const tab = reserveTab();
    const show = (view: LinkCodeView, key: string, signedIn: string | null, askedAt: number) => {
      const opened = openBot(tab, view);
      openCodes.set(key, { view, account: signedIn, askedAt, refused: !opened });
      codesChanged();
      return opened;
    };
    if (open && Date.now() - open.askedAt < REOPEN_MS) { if (!show(open.view, open.view.scope === 'ACCOUNT' ? ACCOUNT_CODE : ownerCode(owner), open.account, open.askedAt)) tab?.close(); return; }
    let opened = false;
    void run(async () => {
      const result = await createTelegramLinkCode(owner, ...page);
      // Signed in as someone else meanwhile: the code is not theirs, so it is neither shown nor opened.
      const signedIn = accountHere();
      if (result.ok && (account === null || signedIn === account)) {
        for (const key of [ACCOUNT_CODE, ownerCode(owner)]) openCodes.delete(key);
        opened = show(result.value, result.value.scope === 'ACCOUNT' ? ACCOUNT_CODE : ownerCode(owner), signedIn, Date.now());
      }
      return result;
    }).finally(() => { if (!opened) tab?.close(); });
  };
  const consent = overview?.telegram.account?.portfolio;
  const portfolio = consent && owner ? (busy: boolean) => <p>
    {t('The linked private Telegram chat can read balances, tokens and DeFi positions for all current and future wallets on this account until disconnected or revoked. Each transaction still needs your approval.')}
    {' '}<button type="button" className="workspace-action" disabled={busy}
      onClick={() => void run(() => setTelegramPortfolio(owner, consent.revision, !consent.enabled, ...page))
        .then(done => { if (done) announceLink(self.current); })}>
      {t(consent.enabled ? 'Revoke portfolio access' : 'Allow read-only portfolio access')}
    </button>
  </p> : null;
  return { linked, tapToOpen: open?.refused ? open.view : null, connect, disconnect, portfolio };
}
/** Only when the browser refused the new tab: the bot's link, to tap. Otherwise Connect already opened it and nothing is said. A plain function: no hooks. */
const telegramLink = (link: ReturnType<typeof useTelegramLink>, t: ReturnType<typeof useLocale>['t']): ReactNode => link.tapToOpen
  ? <p role="status"><a href={telegramStartUrl(link.tapToOpen.code)} target="_blank" rel="noopener noreferrer">{t('Open Telegram')}</a></p> : null;
function Notifications({ overview, owner, busy, run, wallet, reload, poll }: { reload?: () => void; poll?: () => void; overview: OverviewView; owner: WorkflowOwner; busy: boolean; run: Run;
  /** BUILD-FLOFI-TOKEN-SELECTOR-WORKSPACE-001 (P04): the heading naming the wallet, when the page shows the Telegram link of more than one of the person's wallets (each has its own). */
  wallet?: string }) {
  const { t } = useLocale();
  const link = useTelegramLink({ overview, owner, run, reload, poll });
  const heading = `automation-notifications${wallet ? `-${owner.namespace}` : ''}`;
  // BUILD-FLOFI-PRODUCT-FIX-005 (P06): the Connect / Disconnect Telegram button states the link; no status sentence repeats it.
  // BUILD-FLOFI-WALLET-PARITY-MASTER-002 (P07): the page's panel is the card; this section draws no second one inside it.
  return <section className="automation-notifications" aria-labelledby={heading}>
    <div className="ux-panel-head"><div><h2 id={heading}>{wallet ?? t('Notifications')}</h2></div></div>
    <div>
      <p><strong>{t('In FloFi')}:</strong> {t('always on — proposals wait for you in this workspace.')}</p>
      {!overview.telegram.available ? <p><strong>{t('Telegram')}:</strong> {t('not available on this deployment.')}</p>
        : overview.telegram.linked ? <p><strong>{t('Telegram')}</strong>{' '}<button type="button" className="workspace-action" disabled={busy} onClick={link.disconnect}>{t('Disconnect Telegram')}</button></p>
          // P06: the account's chat covers only the wallets the account verifiably holds; this one is not among them (nothing to connect here).
          // P11: the account's own link can still be ended here, or the person could neither use it nor connect another chat from this wallet.
          : overview.telegram.account?.linked && !overview.telegram.account.holdsWallet ? <p><strong>{t('Telegram')}:</strong> {t('your FloFi account has a linked chat, but this wallet is not linked to your account, so its automations do not notify there. Link this wallet to your FloFi account to include it.')}
            {' '}<button type="button" className="workspace-action" disabled={busy} onClick={link.disconnect}>{t('Disconnect Telegram')}</button></p>
          : <><p><strong>{t('Telegram')}</strong>{' '}<button type="button" className="workspace-action primary-action telegram-connect" disabled={busy} onClick={link.connect}>{t('Connect Telegram')}</button></p>
            {telegramLink(link, t)}</>}
      {link.portfolio?.(busy)}
    </div>
  </section>;
}
/**
 * BUILD-FLOFI-EXECUTION-CONTINUITY-FIX-001 (P06): signed in, Telegram is one connection of the account. When the server did not see that account (its session ended
 * or could not be read), the wallet is not offered a connection of its own: that made a second one.
 */
const unseenAccount = (overview: OverviewView | null, signedIn: boolean): boolean => Boolean(signedIn && overview?.telegram.available && !overview.telegram.account && !overview.telegram.linked);
function AccountUnseen({ busy, reload }: { readonly busy: boolean; reload(): void }) {
  const { t } = useLocale();
  return <p role="status"><strong>{t('Telegram')}:</strong> {t('FloFi could not confirm your account session, so your Telegram connection is not shown. Nothing changed.')}{' '}
    <button type="button" className="ux-button ux-button-small" disabled={busy} onClick={reload}>{t('Retry')}</button>{' '}<a className="ux-link" href="/login?reauth=1&returnTo=%2Fapp%2Fautomations">{t('Sign in again')}</a></p>;
}
/** BUILD-FLOFI-PRODUCT-FIX-005 (P04): what My account → Notifications draws for Telegram (its own row layout), from the shared connection above. */
export type AccountTelegramView = {
  /** `unavailable`: no Telegram on this deployment; `wallet`: no wallet to link; `verify`: the wallet's session must be verified first (`detail`); `account`: signed in, but the
   * server did not see the account's session (`detail`: read it again, or sign in again). */
  readonly state: 'loading' | 'unavailable' | 'wallet' | 'verify' | 'account' | 'elsewhere' | 'linked' | 'unlinked';
  readonly busy: boolean; connect(): void; disconnect(): void;
  /** The wallet verification, the bot's link after a refused tab, or a genuine error / the server's answer to the last action; null: nothing to show. */
  readonly detail: ReactNode | null };
/**
 * BUILD-FLOFI-PRODUCT-FIX-005 (P04): Telegram connected and disconnected directly from My account, with the same owner-verified overview read, the
 * same server actions and the same code handling as Automations (`useTelegramLink`); both read each other's changes (`LINK_CHANGED_EVENT`).
 */
export function AccountTelegram({ owner: ownerProp, proof, restoring = false, scope, grant = true, render }: { owner?: WorkflowOwner | null | undefined; proof?: ReturnType<typeof useWalletProof> | undefined;
  restoring?: boolean | undefined; /** The account the page was loaded for, when its caller knows it. */ scope?: string | undefined; /** Offers the read-only portfolio access of the chat: given on a page, never in FloFi's chat. */ grant?: boolean | undefined; render(view: AccountTelegramView): ReactNode }) {
  const { t, language } = useLocale(), text = useAutomationText();
  const owner = useStableOwner(ownerProp ?? null);
  const reader = proof?.refresh, lost = useLostProofs(owner, proof);
  const key = useMemo(() => ({ owner, reader, lost }), [owner, reader, lost]);
  const [read, setRead] = useState<{ key: typeof key; available: boolean; overview: OverviewView | null; code: string | null } | null>(null);
  // Availability is read with the first overview only (as Automations does); later reads (a refresh, an open code's poll) read the overview alone.
  // Each read is this session's own (a signal: never joined to a request started under earlier credentials); a newer read or unmount aborts it.
  const generation = useRef(0), enabled = useRef<boolean | null>(null), reading = useRef<AbortController | null>(null);
  useEffect(() => () => reading.current?.abort(), []);
  const reloadAsync = useCallback(async () => {
    const mine = ++generation.current;
    reading.current?.abort();
    const controller = new AbortController();
    reading.current = controller;
    const scope = !owner ? 'availability' : enabled.current === true ? 'overview' : 'all';
    const value = await automationSnapshot(owner, scope, controller.signal).catch((cause: unknown) => ({ failed: cause instanceof Error ? cause.message : 'AUTOMATION_UNAVAILABLE' }));
    if (mine !== generation.current) return;
    reading.current = null;
    if ('failed' in value) { setRead(old => ({ key, available: enabled.current ?? true, overview: old?.key === key ? old.overview : null, code: value.failed })); return; }
    // Only a deployment that genuinely does not serve automations reads as unavailable; any other refusal is temporary (an error to retry).
    if (value.availability && !value.availability.enabled && !AUTOMATIONS_OFF.has(value.availability.code ?? '')) {
      setRead({ key, available: true, overview: null, code: value.availability.code ?? 'AUTOMATION_UNAVAILABLE' }); return;
    }
    if (value.availability) enabled.current = value.availability.enabled;
    const overview = value.overview?.ok ? value.overview.value : null;
    setRead({ key, available: enabled.current === true, overview, code: value.overview && !value.overview.ok ? value.overview.code : null });
  }, [owner, key]);
  const reload = useCallback(() => { void reloadAsync(); }, [reloadAsync]);
  /** P11: while a code is open; a read in flight is joined, never aborted (an overview slower than the interval otherwise never arrived). */
  const poll = useCallback(() => { if (!reading.current) reload(); }, [reload]);
  useEffect(() => { reload(); }, [reload]);
  useEffect(() => {
    if (!owner) return;
    const changed = (event: Event) => { if ((event as CustomEvent<{ namespace?: string }>).detail?.namespace === owner.namespace) reload(); };
    window.addEventListener(WALLET_PROOF_CHANGED, changed);
    return () => window.removeEventListener(WALLET_PROOF_CHANGED, changed);
  }, [owner, reload]);
  const [busy, setBusy] = useState(false), [error, setError] = useState<string | null>(null), [notice, setNotice] = useState('');
  const lock = useRef(false);
  const run: Run = useCallback(async (work, done) => {
    if (lock.current) return false;
    lock.current = true; setBusy(true); setError(null); setNotice('');
    try {
      const result = await work();
      if (!result.ok) { setError(result.code ?? 'AUTOMATION_UNAVAILABLE'); if (result.code === 'WALLET_SESSION_REQUIRED') reload(); return false; }
      const message = typeof done === 'function' ? done(result) : done;
      if (message) setNotice(message);
      await reloadAsync();
      return true;
    } catch { setError('AUTOMATION_UNAVAILABLE'); return false; }
    finally { lock.current = false; setBusy(false); }
  }, [reload, reloadAsync]);
  const current = read?.key === key ? read : null;
  const overview = current?.overview ?? null;
  const link = useTelegramLink({ overview, owner, run, reload, poll, scope }), portfolio = grant ? link.portfolio : null;
  const state: AccountTelegramView['state'] = !current ? 'loading' : !current.available ? 'unavailable' : !owner ? restoring ? 'loading' : 'wallet'
    : current.code === 'WALLET_SESSION_REQUIRED' ? 'verify' : !overview ? 'loading' : !overview.telegram.available ? 'unavailable'
    : unseenAccount(overview, scope !== undefined || Boolean(proof?.accountKey) || Boolean(accountHere())) ? 'account'
    : overview.telegram.linked ? 'linked' : overview.telegram.account?.linked && !overview.telegram.account.holdsWallet ? 'elsewhere' : 'unlinked';
  const failure = error ?? (state === 'loading' && current?.code && current.code !== 'WALLET_SESSION_REQUIRED' ? current.code : null);
  const shown = portfolio || state === 'account' || state === 'verify' && owner && proof || state === 'elsewhere' || state === 'unlinked' && link.tapToOpen || failure || notice;
  const detail = !shown ? null : <>
    {state === 'verify' && owner && proof && <WalletProof namespace={owner.namespace} proof={{ ...proof, proven: null }}/>}
    {state === 'account' && <AccountUnseen busy={busy} reload={reload}/>}
    {state === 'elsewhere' && <p>{t('your FloFi account has a linked chat, but this wallet is not linked to your account, so its automations do not notify there. Link this wallet to your FloFi account to include it.')}</p>}
    {portfolio?.(busy)}
    {state === 'unlinked' && telegramLink(link, t)}
    {failure && <p role="alert">{failure === 'ACCOUNT_SESSION_CHANGED' ? accountProblem(failure, language === 'PT' ? 'PT' : 'EN') : text.error(failure)}</p>}
    {notice && <p role="status">{notice}</p>}
  </>;
  return <>{render({ state, busy, connect: link.connect, disconnect: link.disconnect, detail })}</>;
}

// ── Workspace ────────────────────────────────────────────────────────────────────────────────────────────────────────────────
/** Whether this deployment offers a routine; unknown (no overview yet) offers it, and the overview decides. */
const routineAvailable = (capabilities: CapabilityView | null, kind: Kind, otherWallet: RouteWallet | null = null) => !capabilities
  || (kind === 'SCHEDULED_DCA' ? [...capabilities.routes, ...capabilities.supplies ?? []].some(r => r.executable || mayOwn(r, otherWallet)) || Boolean(capabilities.tokenRoute?.executable)
    : readsPrices(capabilities) || kind === 'PRICE_TRIGGER' && Boolean(capabilities.conditionMetrics?.length));
/** BUILD-FLOFI-PRODUCTION-CORRECTIONS-001: a route of the other wallet kind, which the form resolves to that wallet (its own read then decides). */
const mayOwn = (r: Pick<RouteCapability, 'reason' | 'network'>, otherWallet: RouteWallet | null) => r.reason === NAMESPACE_MISMATCH && otherWallet?.kind === routeKindOf(r.network);
/**
 * BUILD-FLOFI-TOKEN-SELECTOR-WORKSPACE-001 (P04, production feedback): an automation belongs to the wallet that created it — a Solana routine made
 * while an EVM wallet is shown belongs to the Solana wallet (the form's other-wallet route). The page listed only the wallet shown in the header,
 * so the automations of the person's other connected wallet looked gone ("Your automations — 0"). The other wallet's overview is read too, through
 * the same owner-verified route (the server re-verifies that wallet: proven in this browser or held by the signed-in account; nothing is
 * broadened). A refusal or a failed read is never shown as an empty list: it asks for that wallet's proof, or offers Retry, keeping what it showed.
 */
type OtherWalletRead = { readonly key: string; readonly status: 'loading' | 'ok' | 'required' | 'error'; readonly value: OverviewView | null };
function useOtherWalletOverview(other: WorkflowOwner | null, proof: Partial<Pick<AutomationNavigation['proof'], 'proven' | 'accountKey' | 'refresh'>> | null | undefined, enabled: boolean) {
  const reader = proof?.refresh, lost = useLostProofs(other, proof), proven = Boolean(other && proof?.proven === other.address);
  const key = other ? `${other.namespace}:${other.address}` : null;
  const [read, setRead] = useState<OtherWalletRead | null>(null);
  const [generation, setGeneration] = useState(0), reading = useRef<AbortController | null>(null);
  useEffect(() => {
    if (!enabled || !other || !key) return;
    const controller = new AbortController();
    reading.current = controller;
    setRead(current => current?.key === key ? current : { key, status: 'loading', value: null });
    automationSnapshot(other, 'overview', controller.signal).then(snapshot => {
      if (controller.signal.aborted) return;
      const result = snapshot.overview ?? { ok: false as const, code: 'AUTOMATION_UNAVAILABLE' };
      if (result.ok) setRead({ key, status: 'ok', value: result.value });
      else setRead(current => ({ key, status: result.code === 'WALLET_SESSION_REQUIRED' ? 'required' : 'error', value: result.code === 'WALLET_SESSION_REQUIRED' || current?.key !== key ? null : current.value }));
    }, (cause: unknown) => {
      if (controller.signal.aborted) return;
      const required = cause instanceof Error && cause.message === 'WALLET_SESSION_REQUIRED';
      setRead(current => ({ key, status: required ? 'required' : 'error', value: required || current?.key !== key ? null : current.value }));
    }).finally(() => { if (reading.current === controller) reading.current = null; });
    return () => controller.abort();
  // `other` is stable per identity (`useStableOwner`); another FloFi account, a proof that ended or an explicit reload reads it again.
  }, [enabled, key, reader, lost, generation]);
  const reload = useCallback(() => setGeneration(value => value + 1), []);
  // A proof that arrives changes only an answer the server had refused for want of it.
  const refused = read?.key === key && read.status === 'required';
  useEffect(() => { if (proven && refused) reload(); }, [proven, refused, reload]);
  /** P11: as the shown wallet's own section, an open code's repeated read joins the one in flight. */
  const poll = useCallback(() => { if (!reading.current) reload(); }, [reload]);
  return { read: enabled && read?.key === key ? read : null, reload, poll };
}

/** The shell builds a new owner object on every render: effects key on the owner's identity, never on the object. */
function useStableOwner(owner: WorkflowOwner | null | undefined): WorkflowOwner | null {
  const key = owner ? `${owner.namespace}:${owner.address}` : null;
  return useMemo(() => owner ? { namespace: owner.namespace, address: owner.address } : null, [key]);
}

/**
 * FLOFI-PRODUCT-FIX-013 (P01): how many times the proof of `owner` ended in this page (expired, revoked) or the FloFi account changed. What was read before is then
 * read again. A proof that arrives, or the account becoming known, is not one: the server answered from the sessions it already held.
 */
function useLostProofs(owner: WorkflowOwner | null, proof: { readonly proven?: string | null; readonly accountKey?: string | null } | null | undefined): number {
  const proven = Boolean(owner && proof?.proven === owner.address), [state, setState] = useState({ proven, account: proof?.accountKey ?? null, lost: 0 });
  const account = proof?.accountKey ?? state.account;
  const lost = state.lost + (state.proven && !proven || state.account !== null && account !== state.account ? 1 : 0);
  if (state.proven !== proven || state.account !== account) setState({ proven, account, lost });
  return lost;
}

/** The V2 sidebar and chat use one owner-verified overview. On Automations the workspace
 * supplies it directly, including its mutation refreshes. No count survives a scope change. */
export function usePendingSignatures(ownerProp: WorkflowOwner | null, proof: Pick<AutomationNavigation['proof'], 'proven' | 'accountKey' | 'refresh'>,
  workspace: boolean, plans: boolean) {
  const owner = useStableOwner(ownerProp);
  const lost = useLostProofs(owner, proof), latestProof = useRef(proof); latestProof.current = proof;
  const scope = useMemo(() => ({ owner, workspace, plans }), [owner, proof.refresh, lost, workspace, plans]);
  const [result, setResult] = useState<{ scope: typeof scope; count: number; proposals: number; rules?: OverviewView['rules'] } | null>(null);
  const expiry = useRef<ReturnType<typeof setTimeout> | null>(null);
  const publish = useCallback((view: OverviewView | null) => {
    if (expiry.current) clearTimeout(expiry.current);
    if (!scope.owner) return;
    const deadlines = view ? pendingSignatures(view, Date.now()).map(item => item.expires) : [];
    const update = () => {
      const remaining = deadlines.filter(time => time > Date.now());
      const count = remaining.length, proposals = view?.pending.length ?? 0, rules = scope.plans ? view?.rules : undefined;
      setResult(old => old?.scope === scope && old.count === count && old.proposals === proposals && old.rules === rules ? old : { scope, count, proposals, ...rules && { rules } });
      if (count) expiry.current = setTimeout(update, Math.max(0, Math.min(...remaining) - Date.now()));
    };
    update();
  }, [scope]);
  useEffect(() => {
    if (!scope.owner) return;
    const selected = scope.owner;
    let active = true, pending: AbortController | null = null, lastWake = -Infinity;
    const clear = () => { pending?.abort(); pending = null; publish(null); };
    const load = () => {
      if (scope.workspace || pending || document.visibilityState !== 'visible') return;
      const controller = new AbortController(), generation = portfolioGeneration();
      pending = controller;
      void automationSnapshot(selected, 'overview', controller.signal).then(result => {
        if (!active || pending !== controller) return;
        const view = result.overview?.ok ? result.overview.value : null;
        publish(view);
        // The page's own overview, read here every half minute: what it draws at once when it is opened, while it reads again (nothing of it is acted on before).
        // An answer asked before this tab was left, or before a wallet proof, is not kept: `forgetPages` ran meanwhile.
        if (view && generation === portfolioGeneration()) keepPage('automations', automationsIdentity(selected, latestProof.current), view);
      }, () => { if (active && pending === controller) publish(null); }).finally(() => { if (pending === controller) pending = null; });
    };
    const wake = () => {
      if (document.visibilityState !== 'visible') { lastWake = -Infinity; clear(); return; }
      if (Date.now() - lastWake < 250) return;
      lastWake = Date.now();
      load();
    };
    const changed = (event: Event) => {
      if ((event as CustomEvent<{ namespace?: string }>).detail?.namespace === selected.namespace) { clear(); load(); }
    };
    const created = (event: Event) => {
      if (!scope.workspace && scope.plans && (event as CustomEvent<string>).detail === `${selected.namespace}:${selected.address}`) { clear(); load(); }
    };
    window.addEventListener('flofi:automation-created', created);
    load();
    const timer = scope.workspace ? undefined : setInterval(load, 30_000);
    window.addEventListener(WALLET_PROOF_CHANGED, changed);
    window.addEventListener('focus', wake);
    document.addEventListener('visibilitychange', wake);
    return () => {
      active = false;
      pending?.abort();
      if (expiry.current) clearTimeout(expiry.current);
      clearInterval(timer);
      window.removeEventListener(WALLET_PROOF_CHANGED, changed);
      window.removeEventListener('flofi:automation-created', created);
      window.removeEventListener('focus', wake);
      document.removeEventListener('visibilitychange', wake);
    };
  }, [scope, publish]);
  const current = scope.owner && result?.scope === scope ? result : null;
  return { count: current?.count ?? 0, proposals: current?.proposals ?? 0, publish, rules: current?.rules };
}

export function AutomationsWorkspace({ onOverview, owner: ownerProp, proof, onPropose, openChat, addAutomation, canvas = null, restoring = false, otherWallet = null, openInCanvas, guardianOpener, reconnect = null }: Partial<AutomationNavigation>) {
  const { t, language } = useLocale(), text = useAutomationText();
  const owner = useStableOwner(ownerProp);
  const ownerKey = owner ? `${owner.namespace}:${owner.address}` : null;
  const proven = Boolean(owner && proof?.proven === owner.address);
  const proofGeneration = useLostProofs(owner, proof);
  // The proof reader changes when the connected wallet or signed-in FloFi account changes.
  const proofReader = proof?.refresh;
  const [sessionRevision, setSessionRevision] = useState(0);
  const scope = useMemo(() => ({ owner, proofReader, proofGeneration, sessionRevision }), [owner, proofReader, proofGeneration, sessionRevision]);
  const currentScope = useRef(scope);
  currentScope.current = scope;
  const reader = useRef<{ scope: typeof scope; pending: { promise: Promise<void>; controller: AbortController } | null; queued: Promise<void> | null } | null>(null);
  // MASTER-003 P13: a later visit for the same account, wallet and proof draws the overview this page last read, while it is read again.
  const identity = automationsIdentity(owner, proof);
  const readAs = useRef(identity);
  readAs.current = identity;
  const [remembered] = useState(() => recallPage<OverviewView>('automations', identity));
  const [enabled, setEnabled] = useState<boolean | null>(remembered ? true : null);
  const [snapshot, setSnapshot] = useState<{ scope: typeof scope; value: OverviewView; last?: true } | null>(remembered ? { scope, value: remembered, last: true } : null);
  const [access, setAccess] = useState<{ scope: typeof scope; required: boolean } | null>(null);
  const [creating, setCreating] = useState<Kind | null>(null);
  const [heldDraft, setHeldDraft] = useState<Draft | null>(null), [creationDraft, setCreationDraft] = useState<Partial<Draft>>({}), [creationStep, setCreationStep] = useState(1);
  const [handed, setHanded] = useState<'READY' | 'UNFINISHED' | null>(null);
  /** How many links opened the form: each one starts it again, so a second link never shows what the first one held. */
  const [opened, setOpened] = useState(0);
  const operationLock = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [history, setHistory] = useState<RuleHistoryView | null>(null);
  const [highlight, setHighlight] = useState<string | null>(null);
  const [mode, setMode] = useState<'CONFIRM' | 'DELEGATED'>('CONFIRM');
  const [review, setReview] = useState<ReviewView | null>(null);
  const delegation = useDelegation(enabled ? owner : null, proven, scope);
  const other = useStableOwner(otherWallet?.owner && owner && otherWallet.owner.namespace !== owner.namespace ? otherWallet.owner : null);
  const { read: otherRead, reload: reloadOther, poll: pollOther } = useOtherWalletOverview(other, otherWallet?.proof, enabled === true);
  const refreshDelegation = delegation.refresh;
  const overview = snapshot?.scope === scope ? snapshot.value : null, last = Boolean(overview && snapshot?.last);
  useEffect(() => { onOverview?.(error ? null : overview); }, [onOverview, overview, error]);
  const verificationRequired = access?.scope === scope && access.required;
  // `overview` is always the current scope's, so it is never kept for another account or wallet; a refusal, a failure and a deployment without automations keep nothing.
  // While a change is on its way what was read before it is not remembered: the read that follows it is, when this page is still here.
  useEffect(() => {
    if (verificationRequired || error || busy || enabled === false) keepPage('automations', null, null); else if (overview && !last) keepPage('automations', identity, overview);
  }, [identity, overview, last, verificationRequired, error, busy, enabled]);
  // What is remembered only shapes the page (as in Credentials): nothing of it is reviewed, changed or created before this visit read it again.
  const held = busy || last;
  // Its last read is being read again: only what it found is said meanwhile, never that there is nothing.
  const reading = last && !error;
  useEffect(() => { try { setHighlight(new URLSearchParams(window.location.search).get('occurrence')); } catch { /* no query */ } }, []);
  // BUILD-FLOFI-LIVE-CANVAS-WALLET-ACTIVITY-001 (Automations loading): availability and the owner's overview are read in ONE parallel GET
  // (`/api/automations/overview`), outside the page's Server Action queue; later refreshes read the overview alone. A refusal that is not
  // "this deployment does not serve automations" is temporary: it shows a retry, never the "Coming soon" state.
  const [availabilityIssue, setAvailabilityIssue] = useState<string | null>(null);
  const enabledNow = useRef(enabled);
  enabledNow.current = enabled;
  /** Whether this visit already asked if this deployment serves automations (a remembered overview does not answer that). */
  const asked = useRef(false);
  const read = useCallback(function read(initial: boolean, fresh = false): Promise<void> | undefined {
    const session = reader.current;
    if (!session || session.scope !== scope || currentScope.current !== scope) return;
    if (session.pending) {
      if (!fresh) return session.pending.promise;
      // Coalesce refreshes that need a read started after a mutation or an explicit retry.
      session.queued ??= session.pending.promise.then(() => {
        session.queued = null;
        return read(initial, true);
      });
      session.pending.controller.abort();
      return session.queued;
    }
    if (initial) setAvailabilityIssue(null);
    const current = () => currentScope.current === scope && reader.current === session && !session.queued;
    // MASTER-003 P13: said as on a first visit: what this visit only remembers neither stays on screen behind it nor is kept.
    const unserved = (code: string) => { setAvailabilityIssue(code); setEnabled(served => served ? null : served); setSnapshot(null); forgetPage('automations'); };
    const controller = new AbortController();
    // The first read of a visit may already be on its way for this same account, wallet and proof (`early-reads.ts`).
    const early = initial && !asked.current && readAs.current ? `automations:${readAs.current}` : null;
    const promise = earlyOr(early, () => automationSnapshot(scope.owner, initial && (!scope.owner || enabledNow.current !== true || !asked.current) ? 'all' : 'overview',
      controller.signal)).then(value => {
      if (!current()) return;
      asked.current = true;
      if (value.availability) {
        if (value.availability.enabled) setEnabled(true);
        else if (AUTOMATIONS_OFF.has(value.availability.code ?? '')) { setEnabled(false); setSnapshot(null); }
        else { unserved(value.availability.code ?? 'AUTOMATION_UNAVAILABLE'); return; }
      }
      if (!scope.owner || !(value.availability?.enabled ?? enabledNow.current)) return;
      const result = value.overview ?? { ok: false, code: 'AUTOMATION_UNAVAILABLE' };
      const required = !result.ok && result.code === 'WALLET_SESSION_REQUIRED';
      setAccess({ scope, required });
      if (result.ok) setSnapshot({ scope, value: result.value });
      else if (required) setSnapshot(null);
      // A refused access also ends what is only remembered; after a temporary failure it stays, held, with the error and its Retry.
      else if (/^BETA_/.test(result.code)) setSnapshot(shown => shown?.last ? null : shown);
      setError(result.ok || required ? null : result.code);
    }, (cause: unknown) => {
      if (!current()) return;
      const code = cause instanceof Error ? cause.message : 'AUTOMATION_UNAVAILABLE';
      if (initial && (enabledNow.current === null || !asked.current && /^BETA_/.test(code))) unserved(code);
      else if (!initial && code === 'WALLET_SESSION_REQUIRED') {
        setSnapshot(null); setAccess({ scope, required: true }); setError(null);
      } else setError(initial ? 'AUTOMATION_UNAVAILABLE' : code);
    }).finally(() => { session.pending = null; });
    session.pending = { promise, controller };
    return promise;
  }, [scope]);
  const load = useCallback(() => { void read(true); }, [read]);
  const refresh = useCallback(() => read(false, true), [read]);
  /** P01: the Notifications section re-reads the overview while a Telegram code is open; a read in flight is joined, never aborted. */
  const pollPrimary = useCallback(() => { void read(false); }, [read]);
  const reloadPrimary = useCallback(() => { void refresh(); }, [refresh]);
  useEffect(() => { setMode('CONFIRM'); setNotice(''); }, [ownerKey, proofReader]);
  // BUILD-FLOFI-PRODUCTION-CORRECTIONS-001: what the person typed survives a change of wallet (connecting or switching to the wallet a route needs
  // selects it in the header); it is discarded when the signed-in FloFi account changes, so nothing of another account's session stays (2f58e2b).
  const accountKey = proof?.accountKey ?? null;
  const keptAccount = useRef(accountKey);
  useEffect(() => {
    if (accountKey === null || keptAccount.current === accountKey) return;
    const previous = keptAccount.current;
    keptAccount.current = accountKey;
    if (previous !== null) { setCreating(null); setCreationDraft({}); setCreationStep(1); }
  }, [accountKey]);
  // With no wallet shown (disconnected), nothing typed earlier is kept for whoever connects next.
  useEffect(() => { if (!ownerKey) { setCreating(null); setCreationDraft({}); setCreationStep(1); } }, [ownerKey]);
  useEffect(() => {
    const session: NonNullable<typeof reader.current> = { scope, pending: null, queued: null };
    reader.current = session;
    setSnapshot(shown => shown?.scope === scope ? shown : null); setAccess(null); setHistory(null); setReview(null); setError(null);
    load();
    return () => { reader.current = null; session.pending?.controller.abort(); };
  }, [scope, load]);
  useEffect(() => {
    if (!owner) return;
    const changed = (event: Event) => {
      if ((event as CustomEvent<{ namespace?: string }>).detail?.namespace !== owner.namespace) return;
      const session = reader.current;
      reader.current = null;
      session?.pending?.controller.abort();
      setSessionRevision(value => value + 1);
    };
    window.addEventListener(WALLET_PROOF_CHANGED, changed);
    return () => window.removeEventListener(WALLET_PROOF_CHANGED, changed);
  }, [owner]);
  // The overview is read again after a proof only while the page waits for that verification (never for a session the first read already
  // covered); a server that still refuses keeps `verificationRequired`, so this cannot loop.
  useEffect(() => { if (enabled && proven && verificationRequired) void refresh(); }, [enabled, proven, verificationRequired, refresh]);
  // A routine chosen before the overview was readable (V2-QA-020) is checked once against the deployment's availability when it arrives.
  const unconfirmedRoutine = useRef(false);
  // C07: a link from a chat holds an automation in its fragment. It opens this form filled in and creates nothing; it is taken out of the address once read, and a link that is not
  // exactly one FloFi writes opens the page as usual. The wallet may still have to be connected or verified: the draft waits for it.
  useEffect(() => {
    const open = () => {
      const { hash, pathname, search } = window.location;
      if (!hash?.startsWith('#automation=')) return;
      const found = readAutomationHandoff(hash);
      window.history.replaceState(window.history.state, '', pathname + search);
      if (!found) { setNotice('That link holds no automation FloFi can open.'); return; }
      const draft = draftOfHandoff(found);
      unconfirmedRoutine.current = true;
      setMode('CONFIRM'); setCreationDraft(draft); setCreationStep(found.complete ? 3 : 2); setCreating(draft.kind!); setHanded(found.complete ? 'READY' : 'UNFINISHED'); setOpened(count => count + 1);
    };
    open();
    window.addEventListener('hashchange', open);
    return () => window.removeEventListener('hashchange', open);
  }, []);
  useEffect(() => {
    if (!overview || last || !unconfirmedRoutine.current) return;
    unconfirmedRoutine.current = false;
    if (creating && !routineAvailable(overview.capabilities, creating, otherWallet)) setCreating(null);
  }, [overview, last, creating, otherWallet]);
  useEffect(() => {
    if (!enabled || !owner) return;
    let timer: ReturnType<typeof setInterval> | undefined;
    let visible = document.visibilityState === 'visible';
    let lastWake = -Infinity;
    const poll = () => {
      if (document.visibilityState === 'visible') void read(false);
    };
    const wake = () => {
      // Browsers can deliver focus and visibilitychange in either order when restoring a tab.
      if (Date.now() - lastWake < 250) return;
      lastWake = Date.now();
      void read(false, true);
    };
    const show = () => {
      if (visible) return;
      visible = true;
      timer = setInterval(poll, 30_000);
      wake();
    };
    const visibility = () => {
      if (document.visibilityState === 'visible') show();
      else { visible = false; lastWake = -Infinity; clearInterval(timer); }
    };
    const focused = () => {
      if (document.visibilityState !== 'visible') return;
      if (visible) wake(); else show();
    };
    if (visible) timer = setInterval(poll, 30_000);
    document.addEventListener('visibilitychange', visibility);
    window.addEventListener('focus', focused);
    window.addEventListener('pageshow', focused);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', visibility);
      window.removeEventListener('focus', focused);
      window.removeEventListener('pageshow', focused);
    };
  }, [enabled, owner, read]);
  const run = useCallback(async (work: () => Promise<{ ok: boolean; code?: string }>, done?: Done) => {
    if (operationLock.current) return false;
    operationLock.current = true;
    setBusy(true); setNotice(''); setError(null); forgetPage('guardians');
    const session = reader.current;
    try {
      const result = await work();
      if (session !== reader.current || currentScope.current !== scope) return false;
      if (!result.ok) { await refreshDelegation(); setError(result.code ?? 'AUTOMATION_UNAVAILABLE'); if (result.code === 'WALLET_SESSION_REQUIRED' && ownerKey) { setSnapshot(null); setAccess({ scope, required: true }); } return false; }
      const message = typeof done === 'function' ? done(result) : done;
      if (message) setNotice(message);
      await refresh();
      if (session !== reader.current || currentScope.current !== scope) return false;
      await refreshDelegation();
      return true;
    } catch {
      if (session === reader.current && currentScope.current === scope) { await refreshDelegation(); setError('AUTOMATION_UNAVAILABLE'); }
      return false;
    } finally { forgetPage('guardians'); operationLock.current = false; setBusy(false); }
  }, [ownerKey, scope, refresh, refreshDelegation]);
  // The other wallet's automations are managed with that wallet (its own owner-verified operations); afterwards its overview is read again.
  const runOther = useCallback(async (work: () => Promise<{ ok: boolean; code?: string }>, done?: Done) => {
    if (operationLock.current) return false;
    operationLock.current = true;
    setBusy(true); setNotice(''); setError(null); forgetPage('guardians');
    try {
      const result = await work();
      if (!result.ok) { setError(result.code ?? 'AUTOMATION_UNAVAILABLE'); return false; }
      const message = typeof done === 'function' ? done(result) : done;
      if (message) setNotice(message);
      return true;
    } catch { setError('AUTOMATION_UNAVAILABLE'); return false; }
    finally { forgetPage('guardians'); operationLock.current = false; setBusy(false); reloadOther(); }
  }, [reloadOther]);
  useEffect(() => {
    const created = (event: Event) => {
      const key = (event as CustomEvent<string>).detail;
      if (key === ownerKey) void refresh();
      else if (other && key === `${other.namespace}:${other.address}`) reloadOther();
    };
    window.addEventListener('flofi:automation-created', created);
    return () => window.removeEventListener('flofi:automation-created', created);
  }, [ownerKey, other, refresh, reloadOther]);
  const refreshAll = () => { reloadOther(); return refresh(); };
  const loadHistory = async (ruleId: string, from: WorkflowOwner | null = owner) => {
    if (!from) return;
    const session = reader.current;
    const result = await automationHistory(from, ruleId).catch(() => ({ ok: false as const, code: 'AUTOMATION_UNAVAILABLE' }));
    if (session !== reader.current || currentScope.current !== scope) return;
    if (result.ok) setHistory(result.value); else setError(result.code);
  };
  const rules = overview?.rules ?? [], byId = new Map(rules.map(r => [r.ruleId, r]));
  const fromSignatures = useSearchParams()?.get('pending') === 'signatures';
  const signatures = overview && !error && fromSignatures ? pendingSignatures(overview, Date.now()) : [];
  const showSignatures = signatures.length > 0;
  const recent = showSignatures ? signatures.map(({ occurrence, run }) => ({ ...occurrence, approval: { ...occurrence.approval!, runs: [run] } })) : overview?.recent ?? [];
  const recentPanel = recent.length > 0 && <section className="ux-panel" aria-labelledby="automation-recent">
                <div className="ux-panel-head"><div><h2 id="automation-recent">{t(showSignatures ? 'Pending signatures' : 'Recent proposals')}</h2></div></div>
                <ul className="automation-history-list">{recent.map(o => <li key={o.occurrenceId}>{o.ruleName} · <When iso={o.dueAt} zone={byId.get(o.ruleId)?.timezone ?? 'UTC'}/> · {t(OCCURRENCE_LABEL[o.state] ?? o.state)}
                  {o.approval?.status === 'APPLIED' && o.approval.runsComplete === false && <> · {t('Run status could not be read now — not evidence that nothing was sent')}</>}
                  {o.approval?.runs.map(r => <span key={r.executionId}> · {t(automationRunLabel(r))} · <a href={`/app/dashboard/runs/${encodeURIComponent(r.executionId)}`}>{t('Open run')}</a></span>)}</li>)}</ul>
              </section>;
  const [automaticLocked, lockAutomatic] = useState(false);
  const solanaOwner = owner?.namespace === 'solana' ? owner : other?.namespace === 'solana' ? other : null;
  const delegationReady = delegation.overview?.availability.enabled === true;
  // ADR-0012: whether what is in the form now can be automatic. Without it the choice stays "Ask every time", with the reason beside it.
  const automaticKnown = proven && heldDraft !== null && Boolean(delegation.overview || delegation.code), automaticWhy = !automaticKnown ? null : automaticIssue({ kind: creating ?? 'SCHEDULED_DCA', several: heldDraft.kind === 'PRICE_TRIGGER' && heldDraft.several === true, action: heldDraft.source === 'SUPPLY' ? { kind: 'SUPPLY', network: heldDraft.network ?? '' }
    : heldDraft.source === 'PLAN' ? { kind: 'PLAN', strategy: heldDraft.plan ?? null } : heldDraft.source === 'NONE' ? null : { kind: 'ROUTE', asset: heldDraft.asset ?? '', side: heldDraft.side ?? 'BUY', network: heldDraft.network ?? '', token: heldDraft.asset === 'TOKEN' ? heldDraft.token ?? null : null, slippageBps: Number(heldDraft.slippageBps) } }, owner?.namespace ?? '', delegation.overview?.availability.automationWallet);
  let swapEstimate: AutomationInput | null = null;
  if (heldDraft && creationStep === 3 && automaticWhy === 'AUTOMATION_WALLET_SWAPS_OFF') {
    try { swapEstimate = inputOf(heldDraft); } catch { /* incomplete draft */ }
  }
  const automaticAllowed = automaticKnown && delegationReady && automaticWhy === null, automaticChosen = mode === 'DELEGATED' && automaticAllowed;
  // A choice that is no longer offered is over: it never comes back by itself when the form changes again.
  const automaticOver = automaticKnown && !automaticAllowed;
  useEffect(() => { if (automaticOver) setMode('CONFIRM'); }, [automaticOver]);
  const live = rules.filter(r => r.state !== 'ARCHIVED'), archived = rules.filter(r => r.state === 'ARCHIVED');
  const otherOverview = otherRead?.value ?? null, otherRules = otherOverview?.rules ?? [], otherById = new Map(otherRules.map(r => [r.ruleId, r]));
  const otherLive = otherRules.filter(r => r.state !== 'ARCHIVED'), otherArchived = otherRules.filter(r => r.state === 'ARCHIVED');
  const walletOf = (wallet: WorkflowOwner) => [wallet.namespace === 'solana' ? 'Solana' : 'EVM', `${wallet.address.slice(0, 6)}…${wallet.address.slice(-4)}`] as const;
  const otherKind_ = other ? walletOf(other) : null, ownerWallet = owner ? walletOf(owner) : null;
  const otherLabel = otherKind_ ? t('Automations of your {0} wallet {1}', ...otherKind_) : '';
  const ownerLabel = ownerWallet ? t('Automations of your {0} wallet {1}', ...ownerWallet) : '';
  const otherPending = otherOverview?.pending ?? [];
  // P06: signed in, Telegram is linked once for the FloFi account (every wallet it holds): one Notifications section. Only without an account
  // (wallet-level links) does the other wallet show its own.
  // The page of a signed-in person whose account the server did not see (its session ended or could not be read) is not a page without an account: no wallet is offered
  // a link of its own there. Without an account, one Connect: the other wallet's section is drawn only to end a link it already has.
  const signedInHere = Boolean(proof?.accountKey), accountUnseen = unseenAccount(overview, signedInHere);
  const perWalletLinks = Boolean(!signedInHere && other && otherOverview && !overview?.telegram.account && !otherOverview.telegram.account);
  // A link the other wallet made on its own can be ended here in either case.
  const otherLink = (perWalletLinks || accountUnseen) && other && otherOverview?.telegram.linked && !otherOverview.telegram.account && otherKind_
    ? <Notifications key={`${other.namespace}:${other.address}`} reload={reloadOther} poll={pollOther} overview={otherOverview} owner={other} busy={busy} run={runOther} wallet={t('Notifications for your {0} wallet {1}', ...otherKind_)}/> : null;
  // The other wallet's state is never an empty list while it is unknown: loading, a proof to give, or a read to retry.
  const otherNotice = !other || !otherRead || otherRead.status === 'ok' ? null
    : otherRead.status === 'loading' ? <WaitingLine className="ux-panel-text">{t('Loading the automations of your {0} wallet {1}…', ...otherKind_!)}</WaitingLine>
      : otherRead.status === 'required' ? <div className="ux-list-empty"><p>{t('Verify your {0} wallet {1} to see its automations.', ...otherKind_!)}</p>
        {otherWallet?.proof && <WalletProof namespace={other.namespace} proof={otherWallet.owner ? otherWallet.proof : { ...otherWallet.proof, proven: null }} automationOwner={other.address} onDemand/>}</div>
        : <p className="ux-panel-text" role="alert">{t('The automations of your {0} wallet {1} could not be loaded. This is not a change to your automations.', ...otherKind_!)}{' '}
          <button type="button" className="ux-button ux-button-small" onClick={reloadOther}>{t('Retry')}</button></p>;
  const [privateOpen,setPrivateOpen] = useState(false);
  const choose = (kind: Kind, unconfirmed = false) => { setHanded(null); setMode('CONFIRM'); setCreationDraft({}); setCreationStep(1); setCreating(kind); unconfirmedRoutine.current = unconfirmed; };
  // V2-QA-020: without the owner's overview (the wallet is not verified yet) the routines are offered as they are described; the deployment's
  // availability is read with the overview, and a routine chosen before it that turns out unavailable is closed again (effect above).
  const routines = (capabilities: CapabilityView | null) => <><div className="automation-choices">{(['SCHEDULED_DCA', 'PRICE_TRIGGER', 'DAILY_WATCH'] as const).map(kind => {
    const available = routineAvailable(capabilities, kind, otherWallet);
    return <button key={kind} type="button" className="automation-choice" disabled={!available} onClick={() => choose(kind, !capabilities || last)}><span className="automation-choice-icon" aria-hidden="true">{kind === 'SCHEDULED_DCA' ? '↻' : kind === 'PRICE_TRIGGER' ? '↗' : '◎'}</span><strong>{t(KIND_LABEL[kind])}</strong><span>{t(available ? kind === 'SCHEDULED_DCA' ? 'Prepares a buy, a deposit in Aave V3, or an operation or workflow you already make in FloFi, on the days you choose.' : kind === 'PRICE_TRIGGER' ? capabilities?.conditionMetrics?.length ? !readsPrices(capabilities) ? 'Prepares a buy or a sell, or only tells you, when the conditions you choose are met.' : 'Prepares a buy or a sell, or only tells you, when a price or several conditions you choose are met.' : 'Prepares a buy or a sell when the price reaches the value you chose.' : 'Tells you regularly how the assets you choose are doing.' : kind === 'SCHEDULED_DCA' ? 'Trade proposals are unavailable under this deployment’s policy.' : 'A verified price source is required on this deployment.')}</span></button>;
  })}</div>{openChat && <div className="automation-chat-entry"><span className="muted">{t('Prefer to describe?')}</span><button type="button" className="ux-link" onClick={openChat}>{t('Create with chat')}</button>
    {addAutomation && <button type="button" className="ux-link" onClick={addAutomation}>{t('Create in Canvas')}</button>}</div>}</>;
  const verify = proof && owner ? <WalletProof namespace={owner.namespace} proof={proof} automationOwner={owner.address} onDemand={!creating && !canvas}/> : null;
  return <section className="ux-page automations" aria-label={t('Automations')}>
    <header className="ux-page-head"><div><h1>{t('Automations')}</h1></div>
      {overview && owner && <span className="automation-session">{t('Wallet session verified')} · <code>{owner.address.slice(0, 6)}…{owner.address.slice(-4)}</code></span>}</header>
    {enabled && owner && overview && !verificationRequired && accountUnseen && <section className="ux-panel automation-notifications" aria-labelledby="automation-notifications">
      <div className="ux-panel-head"><div><h2 id="automation-notifications">{t('Notifications')}</h2></div></div>
      <AccountUnseen busy={busy} reload={reloadPrimary}/>{otherLink}</section>}
    {enabled && owner && overview && !verificationRequired && !accountUnseen && <div className="ux-panel"><Notifications key={`${ownerKey}:${accountKey}`} overview={overview} owner={owner} busy={held} run={run} reload={reloadPrimary} poll={pollPrimary}
                {...perWalletLinks && ownerWallet ? { wallet: t('Notifications for your {0} wallet {1}', ...ownerWallet) } : {}}/>{perWalletLinks && <p className="muted">{t('Without a FloFi account, Telegram follows one wallet at a time. Sign in to get the alerts of every wallet linked to your account in one connection.')}</p>}
                {otherLink}</div>}
    {PrivateAutomationPanel && enabled && <details className="ux-panel" onToggle={event => setPrivateOpen(event.currentTarget.open)}>
      <summary className="ux-link">{language === 'PT' ? 'Pagamentos privados' : 'Private payments'}</summary>
      {privateOpen && <Suspense fallback={<p role="status">{language === 'PT' ? 'Carregando…' : 'Loading…'}</p>}>
        <PrivateAutomationPanel language={language === 'PT' ? 'PT' : 'EN'}/>
      </Suspense>}
    </details>}
    <p className="workspace-notice" role="status">{t(notice)}</p>
    {error && <div className="ux-panel ux-notice automation-read-error" role="alert"><p>{text.error(error)}</p><button type="button" className="ux-button ux-button-small" onClick={() => void refresh()}>{t('Retry')}</button></div>}
    {enabled === null && availabilityIssue ? <div className="ux-panel ux-notice automation-availability-issue" role="status">
        {/* A FloFi access (Flight) refusal says what it is: retrying cannot change it. Anything else is temporary. */}
        {/^BETA_/.test(availabilityIssue) ? <p>{text.error(availabilityIssue)}</p> : <><p>{t('Automations are temporarily unavailable. This is not a change to your automations.')}</p>
        <button type="button" className="ux-button ux-button-small" onClick={load}>{t('Retry')}</button></>}</div>
      : enabled === null ? <div className="automation-loading" aria-busy="true"><WaitingLine className="ux-panel ux-list-empty">{t('Loading automations…')}</WaitingLine></div>
      // P0 approved UX (board 12): a deployment without automations shows one "Coming soon" state, never a form or a disabled control.
      : !enabled ? <section className="ux-panel ux-empty automation-coming-soon" aria-label={t('Automations')}><StatusTag tone="soon">{t('Coming soon')}</StatusTag>
        <h2>{t('Recurring buys, price triggers and daily watches')}</h2><p>{t('Automations are unavailable here.')}</p></section>
        : !owner ? restoring ? <WaitingLine className="ux-panel ux-list-empty">{t('Restoring wallet…')}</WaitingLine> : <div className="ux-panel ux-list-empty">{reconnect
          ? <p>{t('Your wallet {0} is shown here but is not connected in this browser. Connect it to use automations.', reconnect.wallet)}{' '}<button type="button" className="ux-button ux-button-small" onClick={reconnect.connect}>{t('Connect wallet')}</button></p>
          : <p>{t('Connect a wallet in the wallet selector to use automations.')}</p>}</div>
          // V2-QA-020: the page opens for the connected wallet. Its automations, proposals and settings are private: until this wallet is proven
          // in this browser or held by the signed-in FloFi account, those sections ask for the existing wallet proof in place (one explicit
          // signature, only when the owner asks for it) and creating asks for it before the form. Nothing private is read or shown without it.
          : verificationRequired ? <>
              <section className="ux-panel automation-create-section" aria-labelledby="automation-create">
                <div className="ux-panel-head"><div><h2 id="automation-create">{t('Create an automation')}</h2></div>{creating && !canvas && <button disabled={automaticLocked} type="button" className="ux-button ux-button-small" onClick={() => setCreating(null)}>{t('Close')}</button>}</div>
                {canvas || creating ? <div className="ux-list-empty"><p>{t(canvas ? 'Verify wallet ownership to automate this workflow.' : 'Verify wallet ownership to create an automation.')}</p>{verify}</div> : routines(null)}
              </section>
              <section className="ux-panel" aria-labelledby="automation-rules">
                <div className="ux-panel-head"><div><h2 id="automation-rules">{t('Your automations')}</h2></div></div>
                <div className="ux-list-empty"><p>{t('Verify wallet ownership to see your automations.')}</p>{!(canvas || creating) && verify}</div>
              </section>
            </>
            : !overview ? error ? <div role="status"><p>{t('Automations could not be loaded. Try again.')}</p><button type="button" className="ux-button ux-button-small" onClick={() => void refresh()}>{t('Retry')}</button></div> : <WaitingLine>{t('Loading automations…')}</WaitingLine> : <>
              {/* Board 12: "Waiting for you" opens the page only while something waits; empty, the page starts with creating. */}
              {showSignatures && recentPanel}
              {overview.pending.length + otherPending.length > 0 && <section className="ux-panel ux-panel-attention automation-waiting" aria-labelledby="automation-pending">
                <div className="ux-panel-head"><div><h2 id="automation-pending">{t('Waiting for you')}</h2><span className="ux-count">{overview.pending.length + otherPending.length}</span></div>
                  <button type="button" className="ux-button ux-button-small" disabled={busy || reading} onClick={() => void refreshAll()}>{t(reading ? 'Refreshing…' : 'Refresh')}</button></div>
                <div className="automation-list">{overview.pending.map(o => o.guardian ? <GuardianAlert key={o.occurrenceId} o={o} rule={byId.get(o.ruleId)} highlighted={o.occurrenceId === highlight} busy={held} run={run} owner={owner} opener={guardianOpener}/> : <PendingCard key={o.occurrenceId} o={o} rule={byId.get(o.ruleId)} highlighted={o.occurrenceId === highlight}
                  alternate={other && otherOverview ? { owner: other, capabilities: otherOverview.capabilities } : null} capabilities={overview.capabilities} busy={held} run={run} onPropose={command => onPropose?.(command)} owner={owner}/>)}
                  {other && otherOverview && otherPending.map(o => o.guardian ? <GuardianAlert key={o.occurrenceId} o={o} rule={otherById.get(o.ruleId)} highlighted={o.occurrenceId === highlight} busy={busy} run={runOther} owner={other} opener={guardianOpener}/> : <PendingCard key={o.occurrenceId} o={o} rule={otherById.get(o.ruleId)} highlighted={o.occurrenceId === highlight}
                    alternate={{ owner, capabilities: overview.capabilities }} capabilities={otherOverview.capabilities} busy={busy} run={runOther} onPropose={command => onPropose?.(command)} owner={other}/>)}</div>
              </section>}
              <section className="ux-panel automation-create-section" aria-labelledby="automation-create">
                <div className="ux-panel-head"><div><h2 id="automation-create">{t('Create an automation')}</h2></div>{creating && !canvas && <button disabled={automaticLocked} type="button" className="ux-button ux-button-small" onClick={() => setCreating(null)}>{t('Close')}</button>}</div>
                {canvas ? <CanvasAutomation canvas={canvas} confirm={route => <CreateForm key={JSON.stringify(route)} capabilities={overview.capabilities} owner={owner} busy={held} run={run} onCreated={() => setCreating(null)} otherWallet={otherWallet} initial={{ name: canvas.name.slice(0, 80), ...draftOfRoute(route) }}/>}/>
                  : <>
                    {!creating ? routines(overview.capabilities)
                      : <><div className="delegation-mode" role="radiogroup" aria-label={t('Execution')}>
                        <label><input type="radio" name="automation-mode" disabled={automaticLocked} checked={!automaticChosen} onChange={() => setMode('CONFIRM')}/> {t('Ask every time')}</label>
                        {/* KAN-110: a mode that cannot be used here is not offered; what keeps this automation from it is said in its place. */}
                        {automaticAllowed && <label><input type="radio" name="automation-mode" checked={automaticChosen} disabled={automaticLocked} onChange={() => setMode('DELEGATED')}/> {t('Automatic within limits')}</label>}
                      {automaticWhy && <p className="muted" id="automation-mode-why" aria-live="polite">{automaticText(automaticWhy, language === 'PT' ? 'PT' : 'EN')}
                        {swapEstimate && <AutomaticSwapEstimate key={JSON.stringify([owner, swapEstimate])} owner={owner} automation={swapEstimate}/>}</p>}</div>
                        {/* What spends without asking again needs this wallet's own signature in this browser, also where the FloFi account already holds it. */}
                        {!proven && proof && creating !== 'DAILY_WATCH' && <div className="automation-row-actions"><span className="muted">{t('To make it automatic, verify this wallet first.')}</span><WalletProof namespace={owner.namespace} proof={proof} automationOwner={owner.address} verifyLabel onDemand/></div>}
                        {handed && <p role="status">{t(handed === 'READY' ? 'Filled in from a link. Check it before you create it.' : 'Filled in from a link. Check it and choose what is missing.')}</p>}
                        <CreateForm key={`${ownerKey}:${creating}:${opened}`} automatic={automaticChosen ? { lock: lockAutomatic, verify: owner.namespace === 'solana' ? proof?.proveSolana : proof?.proveEvm, onAuthorized: () => { void refresh(); void refreshDelegation(); }, onAskInstead: () => setMode('CONFIRM') } : null} capabilities={overview.capabilities} owner={owner} busy={held} run={run} onCreated={() => { setHanded(null); setCreating(null); }} initialStep={creationStep} unfinished={handed === 'UNFINISHED'} onStepChange={setCreationStep} onHeld={setHeldDraft} onDraftChange={setCreationDraft} otherWallet={otherWallet} initial={{ kind: creating, ...(creating === 'PRICE_TRIGGER' && !overview.capabilities.routes.some(r => r.executable || mayOwn(r, otherWallet)) ? { source: 'NONE' as const } : {}), ...creationDraft }}/></>}
                  </>}
              </section>
              <section className="ux-panel" aria-labelledby="automation-rules">
                <div className="ux-panel-head"><div><h2 id="automation-rules">{t('Your automations')}</h2>{(!last || live.length + otherLive.length > 0) && <span className="ux-count">{live.length + otherLive.length}</span>}</div>
                  {overview.pending.length + otherPending.length === 0 && <button type="button" className="ux-button ux-button-small" disabled={busy || reading} onClick={() => void refreshAll()}>{t(reading ? 'Refreshing…' : 'Refresh')}</button>}</div>
                {live.length > 0 && otherLive.length > 0 && <p className="muted">{ownerLabel}</p>}
                {live.length ? <div className="automation-list">{live.map(rule => <RuleCard capabilities={overview.capabilities} key={rule.ruleId} rule={rule} busy={held} run={run} owner={owner}
                  onCanvas={openInCanvas && (() => openInCanvas(rule))} onHistory={() => void loadHistory(rule.ruleId)}/>)}</div>
                  : !otherLive.length && !otherNotice && <p className="ux-panel-text">{t(!last ? 'No automations yet. Choose a routine above.' : error ? 'Automations could not be loaded. Try again.' : 'Loading automations…')}</p>}
                {other && otherLive.length > 0 && <><p className="muted">{otherLabel}</p><div className="automation-list">{otherLive.map(rule => <RuleCard capabilities={otherOverview!.capabilities} key={rule.ruleId} rule={rule} busy={busy} run={runOther} owner={other}
                  onHistory={() => void loadHistory(rule.ruleId, other)}/>)}</div></>}
                {otherNotice}
                {archived.length + otherArchived.length > 0 && <details className="ux-details automation-archived"><summary>{t('Archived ({0})', String(archived.length + otherArchived.length))}</summary>
                  <div className="automation-list">{archived.map(rule => <RuleCard capabilities={overview.capabilities} key={rule.ruleId} rule={rule} busy={held} run={run} owner={owner}
                    onCanvas={openInCanvas && (() => openInCanvas(rule))} onHistory={() => void loadHistory(rule.ruleId)}/>)}
                    {other && otherArchived.map(rule => <RuleCard {...otherOverview ? { capabilities: otherOverview.capabilities } : {}} key={rule.ruleId} rule={rule} busy={busy} run={runOther} owner={other}
                      onHistory={() => void loadHistory(rule.ruleId, other)}/>)}</div></details>}
              </section>
              {history && <HistoryPanel history={history} onClose={() => setHistory(null)}/>}
              {!proven && proof && live.some(r => r.executionMode === 'DELEGATED_WITH_LIMITS') && <section className="ux-panel" aria-label={t('Automatic within limits')}><div className="ux-panel-head"><div><h2>{t('Automatic within limits')}</h2></div></div>
                <div className="ux-list-empty"><p>{t('Verify this wallet to see and manage what runs by itself.')}</p><WalletProof namespace={owner.namespace} proof={proof} automationOwner={owner.address} verifyLabel onDemand/></div></section>}
              {proven && delegation.code && delegation.code !== 'DELEGATION_NOT_ENABLED' && <p role="alert">{t('Unable to load automation wallets.')} <button type="button" className="ux-link" onClick={() => void refreshDelegation()}>{t('Try again')}</button></p>}
              {delegationReady && <section className="ux-panel" aria-labelledby="automation-delegated">
                <div className="ux-panel-head"><div><h2 id="automation-delegated">{t('Automatic within limits')}</h2>
                  <span className="ux-count">{delegation.overview!.authorizations.length}</span></div>
                  <button type="button" className="ux-button ux-button-small" disabled={busy} onClick={() => void refreshDelegation()}>{t('Refresh')}</button></div>
                {review && <AuthorizationReview key={review.challenge} review={review} owner={owner} busy={busy} run={run} onDone={() => setReview(null)}/>}
                <AutomaticAutomations overview={delegation.overview!} owner={owner} busy={busy} run={run} onReview={setReview}/>
                {delegation.overview!.authorizations.some(a => !a.wallet) && <DelegatedAuthorizations overview={delegation.overview!} owner={owner} busy={busy} run={run}/>}
              </section>}
              {!showSignatures && recentPanel}
            </>}
    {/* ADR-0014: signed in advance by the main Solana wallet, so it is not one of the routines above, and it does not wait for them: a plan can be paused and cancelled also where automations are off or could not be
        read. Draws nothing where the deployment does not offer it. While the page asks for the wallet's proof, that comes first. */}
    {solanaOwner && !verificationRequired && <ScheduledPayments key={solanaOwner.address} owner={solanaOwner} proof={solanaOwner === owner ? proof : otherWallet?.proof}/>}
  </section>;
}

/** The in-app notice of proposals waiting for the owner, shown on the product stages while there are any. */
export function AutomationInbox({ owner: ownerProp, proven, open, sharedCount }: { sharedCount?: number; owner: WorkflowOwner | null; proven: boolean; open: () => void }) {
  const { t } = useLocale();
  const owner = useStableOwner(ownerProp);
  const [localCount, setCount] = useState(0);
  const count = sharedCount ?? localCount;
  const shared = sharedCount !== undefined;
  useEffect(() => {
    if (shared) return;
    if (!owner || !proven) { setCount(0); return; }
    let live = true;
    // One GET outside the Server Action queue: availability alone until the deployment is known to serve automations (a deployment without them
    // is never asked for the owner's overview), then the overview alone on each poll.
    let enabled = false;
    const load = async () => {
      const wasEnabled = enabled;
      const snapshot = await automationSnapshot(owner, enabled ? 'overview' : 'availability').catch(() => null);
      if (!live || !snapshot) return;
      if (snapshot.availability) enabled = snapshot.availability.enabled;
      if (enabled && snapshot.overview?.ok) setCount(snapshot.overview.value.pending.length);
      // Just learned that automations are served: the overview is read now, not a minute later.
      if (enabled && !wasEnabled && live) void load();
    };
    void load();
    const timer = setInterval(() => { if (document.visibilityState === 'visible') void load(); }, 60_000);
    return () => { live = false; clearInterval(timer); };
  }, [owner, proven, shared]);
  if (!count) return null;
  return <div className="automation-inbox" role="status"><span>{t(count === 1 ? '1 automation proposal is waiting for you.' : '{0} automation proposals are waiting for you.', String(count))}</span>
    <button type="button" className="workspace-action" onClick={open}>{t('Open Automations')}</button></div>;
}

const PrivateAutomationPanel = process.env.FLOFI_CLOAK_REVISION ? lazy(() => import('../appv2/private-schedules')) : null;
