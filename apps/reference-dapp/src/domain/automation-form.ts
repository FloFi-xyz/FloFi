// SPDX-License-Identifier: AGPL-3.0-only
/**
 * An automation as the fields of its form, and back: a saved rule as the draft the Automations page edits, and a draft as the input the server validates. Moved from the page
 * (`components/automations-workspace.tsx`) so the chat changes a saved rule through exactly what its form submits (`automation-rules.ts`). Pure: no I/O.
 *
 * KAN-114: `source` SUPPLY is a recurring deposit in Aave V3 of `supplyAsset` on `network`. It is only of a schedule, and the fields of a trade (`asset`, `side`, the price difference) say nothing of it.
 *
 * BUILD-FLOFI-AUTOMATION-COMPLETE-001: `source` PLAN repeats an operation or a workflow whole (`plan`), on a schedule or under a condition. Its assets, networks and recipients are the plan's: only the
 * amount of a single operation is a field here.
 */
import { observedOf, type RouteAction } from '../automations/assets.ts';
import type { ActionRequest, AutomationInput } from '../automations/definition.ts';
import { movedOf, operationOf, planNamespacesOf, withAmount } from '../automations/plan.ts';
import { recordableSpend } from '../automations/assets.ts';
import type { StrategyInput } from '../engine/strategy-spec';
import type { SupplyAction, SupplyNetwork } from '../automations/supply.ts';
import type { RuleView } from '../automations/views.ts';
import type { AutomationToken } from './automation-token.ts';
import { endOfDay, localDay, type Frequency } from '../automations/schedule.ts';
import { EMPTY_CALENDAR, fieldsOfSchedule, scheduleOfFields, type Calendar } from './schedule-fields.ts';
import { checkDraft, draftOf, RULE_CONDITION_NEWER, ruleCondition, type DraftCheck, type DraftNode } from './condition-draft.ts';
import { DEFAULT_SLIPPAGE } from './slippage-policy.ts';

export type Asset = 'ETH' | 'BTC' | 'SOL';
/** BUILD-FLOFI-PRODUCTION-CORRECTIONS-001: what a buy or sell trades — native ETH and WETH are distinct choices (both follow ETH's price). */
export type Traded = 'ETH' | 'WETH' | 'BTC' | 'SOL';
export const browserZone = () => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'; } catch { return 'UTC'; } };
export type AutomationForm = { quote?: string; recipient?: string; kind: RuleView['kind']; name: string; source: 'ROUTE' | 'SUPPLY' | 'PLAN' | 'NONE'; /** What a PLAN repeats; null until it is chosen. */ plan: StrategyInput | null; /** What a deposit puts in Aave V3, by the label of its reserve. */ supplyAsset: string; side: 'BUY' | 'SELL'; /** 'TOKEN': the exact `token`, by network and address. */ asset: Traded | 'TOKEN';
  token: AutomationToken | null; tokens: readonly AutomationToken[]; network: string; amount: string;
  slippageBps: string; frequency: Frequency; weekday: string; time: string; /** The dates, days and times only some frequencies use. */ calendar: Calendar; timezone: string; condition: 'PRICE_BELOW' | 'PRICE_ABOVE' | 'PERCENT_DROP' | 'PERCENT_RISE';
  threshold: string; reference: string; percent: string; every: string; maxPerExecution: string; periodAmount: string; periodAmountPeriod: string; periodCount: string;
  periodCountPeriod: string; cooldown: string; maxSlippage: string; /** The last day it runs, `YYYY-MM-DD` on its own clock, that day included. */ expires: string; watch: Asset[];
  /** BUILD-FLOFI-DEFI-INTELLIGENCE-001: the trigger is a condition with several parts, in `expression`; the one price condition's own fields stay as they were typed. */ several: boolean;
  /** Null until several conditions are chosen, or when the saved one cannot be read here (then it is never edited). */ expression: DraftNode | null };
export const initialDraft = (): AutomationForm => ({ kind: 'SCHEDULED_DCA', name: '', source: 'ROUTE', plan: null, supplyAsset: '', side: 'BUY', asset: 'ETH', token: null, tokens: [], network: '', amount: '', slippageBps: DEFAULT_SLIPPAGE,
  frequency: 'WEEKLY', weekday: '1', time: '09:00', calendar: EMPTY_CALENDAR, timezone: browserZone(), condition: 'PRICE_BELOW', threshold: '', reference: '', percent: '', every: '15', maxPerExecution: '',
  periodAmount: '', periodAmountPeriod: 'WEEK', periodCount: '', periodCountPeriod: 'DAY', cooldown: '0', maxSlippage: '', expires: '', watch: ['BTC', 'ETH', 'SOL'], several: false, expression: null });
/** The draft's expression, checked; a condition that is not there (or not readable here) is never turned into the one price condition. `namespace`: the kind of wallet that will own it. */
export const conditionCheck = (d: AutomationForm, now: number, namespace?: string): DraftCheck => d.expression ? checkDraft(d.expression, Number(d.every), d.timezone, now, namespace) : { ok: false, issues: new Map(), message: RULE_CONDITION_NEWER };
/** Whether the draft deposits in Aave V3 instead of trading. */
export const deposits = (d: Pick<AutomationForm, 'kind' | 'source'>): boolean => d.kind === 'SCHEDULED_DCA' && d.source === 'SUPPLY';
/** Whether the draft repeats a plan. */
export const plans = (d: Pick<AutomationForm, 'kind' | 'source'>): boolean => d.kind !== 'DAILY_WATCH' && d.source === 'PLAN';
/** The plan with the amount typed for its one operation. */
export const plannedOf = (d: AutomationForm): StrategyInput | null => { const own = d.plan && operationOf(d.plan); return own && d.amount ? withAmount(own.step, d.amount) : d.plan; };
/** What one occurrence of the draft's plan moves, where a limit can count it. */
export const planSpend = (d: AutomationForm) => { const plan = plannedOf(d), moved = plan && movedOf(plan); return moved && recordableSpend(moved.asset) ? moved : null; };
/** The kind of wallet that owns an automation of this plan. */
export const planOwner = (d: AutomationForm): 'eip155' | 'solana' | null => plans(d) && d.plan ? planNamespacesOf(d.plan)[0]! : null;
/** What the form would submit, not validated yet; it throws where a part it needs is missing. */
export function inputOf(d: AutomationForm): AutomationInput {
  const plan = plans(d) ? plannedOf(d) : null, counted = plan ? planSpend(d) : null;
  if (plans(d) && !plan) throw new Error('AUTOMATION_PLAN_INVALID');
  const limits = { maxAmountPerExecution: d.source === 'NONE' ? null : d.maxPerExecution || (plan ? counted?.amount : d.amount) || null,
    maxAmountPerPeriod: d.source !== 'NONE' && d.periodAmount ? { amount: d.periodAmount, period: d.periodAmountPeriod as 'DAY' | 'WEEK' | 'MONTH' } : null,
    maxOccurrencesPerPeriod: d.periodCount ? { count: Number(d.periodCount), period: d.periodCountPeriod as 'DAY' | 'WEEK' | 'MONTH' } : null, cooldownMinutes: Number(d.cooldown || '0'),
    maxSlippageBps: d.source === 'ROUTE' && d.maxSlippage ? Number(d.maxSlippage) : null };
  const supply: SupplyAction | null = deposits(d) ? { kind: 'SUPPLY', protocol: 'AAVE_V3', network: d.network as SupplyNetwork, asset: d.supplyAsset, amount: d.amount } : null;
  const token = d.asset === 'TOKEN' ? d.token : null;
  if (!supply && d.asset === 'TOKEN' && !token && d.kind !== 'DAILY_WATCH' && !(d.several && d.source !== 'ROUTE') && !(plan && d.kind === 'SCHEDULED_DCA')) throw new Error('AUTOMATION_TOKEN_INVALID');
  const action: Extract<ActionRequest, { kind: 'ROUTE' } | { kind: 'PLAN' }> | null = plan ? { kind: 'PLAN', strategy: plan } : d.source !== 'ROUTE' ? null
    : d.asset === 'TOKEN' ? { kind: 'ROUTE', asset: 'TOKEN', token: token!, side: d.side, network: token?.network ?? 'solana', amount: d.amount, slippageBps: Number(d.slippageBps) } : { kind: 'ROUTE', asset: d.asset, side: d.side,  ...d.asset === 'BTC' ? { quote: d.quote ?? '', recipient: d.recipient ?? '' } : {}, network: d.network as Extract<ActionRequest, { kind: 'ROUTE' }>['network'], amount: d.amount, slippageBps: Number(d.slippageBps) };
  const schedule = { ...scheduleOfFields(d), timezone: d.timezone } as Extract<AutomationInput, { schedule: unknown }>['schedule'];
  const expiresAt = d.expires ? endOfDay(d.expires, d.timezone) : null;
  if (d.kind === 'DAILY_WATCH') return { version: 1, kind: d.kind, name: d.name, schedule, watch: d.tokens.length ? { assets: d.watch, tokens: [...d.tokens] } : { assets: d.watch }, expiresAt };
  if (d.kind === 'SCHEDULED_DCA') {
    const does = supply ?? action;
    if (!does) throw new Error('AUTOMATION_INPUT_INVALID');
    return { version: 1, kind: d.kind, name: d.name, schedule, action: does, limits, expiresAt };
  }
  if (d.several) {
    const check = conditionCheck(d, Date.now());
    if (!check.ok) throw new Error('AUTOMATION_CONDITION_INVALID');
    return { version: 1, kind: d.kind, name: d.name, timezone: d.timezone, expression: check.expression, action, limits, expiresAt };
  }
  // The condition watches the price the traded asset follows (WETH: ETH's); the action trades exactly the asset chosen.
  const watched = d.asset === 'TOKEN' ? { asset: 'TOKEN' as const, token: token! } : { asset: observedOf(d.asset) };
  const condition: NonNullable<Extract<AutomationInput, { kind: 'PRICE_TRIGGER' }>['condition']> = d.condition === 'PRICE_BELOW' || d.condition === 'PRICE_ABOVE' ? { type: d.condition, ...watched, threshold: d.threshold, checkEveryMinutes: Number(d.every) }
    : { type: d.condition, ...watched, reference: d.reference, percent: d.percent, checkEveryMinutes: Number(d.every) };
  return { version: 1, kind: d.kind, name: d.name, timezone: d.timezone, condition, action, limits, expiresAt };
}

/** A Canvas step as the form's first draft: the same operation. A token is only ever bought on a schedule, so its sale starts as a price trigger. */
export const draftOfRoute = (route: RouteAction): Partial<AutomationForm> => ({ source: 'ROUTE', asset: route.asset, side: route.side, network: route.network, amount: route.amount, slippageBps: String(route.slippageBps),
  ...route.asset === 'TOKEN' ? { token: route.token, ...route.side === 'SELL' ? { kind: 'PRICE_TRIGGER' as const } : {} } : route.quote ? { quote: route.quote, recipient: route.recipient ?? '' } : {} });

/** A deposit as the form's first draft. */
export const draftOfSupply = ({ network, asset, amount }: SupplyAction): Partial<AutomationForm> => ({ source: 'SUPPLY', network, supplyAsset: asset, amount });

/** An operation or a workflow as the form's first draft. */
export const draftOfPlan = (plan: StrategyInput): Partial<AutomationForm> => ({ source: 'PLAN', plan, amount: operationOf(plan)?.amount ?? '' });

export function draftOfRule(rule: RuleView): Partial<AutomationForm> {
  const c = rule.condition, l = rule.limits, s = rule.schedule, condition = ruleCondition(rule);
  return { kind: rule.kind, name: rule.name, timezone: rule.timezone, expires: rule.expiresAt ? localDay(Date.parse(rule.expiresAt), rule.timezone) : '',
    ...s ? fieldsOfSchedule(s) : {},
    watch: [...rule.watch?.assets ?? []] as Asset[], tokens: rule.watch?.tokens ?? [],
    ...c ? { asset: c.asset as AutomationForm['asset'], token: c.token ?? null, condition: c.type as AutomationForm['condition'], threshold: c.threshold ?? '',
      reference: c.reference ?? '', percent: c.percent ?? '', every: String(c.checkEveryMinutes) } : {},
    // The whole expression, node for node. One this page cannot read leaves the form without a condition, which it then refuses to save.
    ...condition.kind === 'READABLE' ? { several: true, expression: draftOf(condition.expression.root), every: String(condition.expression.checkEveryMinutes) } : condition.kind === 'NEWER' ? { several: true, expression: null } : {},
    ...rule.editRoute ? draftOfRoute(rule.editRoute) : rule.editSupply ? draftOfSupply(rule.editSupply) : rule.editPlan ? draftOfPlan(rule.editPlan.strategy) : { source: 'NONE' as const },
    // The form writes the amount itself where nobody set a limit: that one is not shown as theirs, and it follows the amount (`inputOf`).
    maxPerExecution: l.maxAmountPerExecution === (rule.editPlan ? movedOf(rule.editPlan.strategy) : rule.editRoute ?? rule.editSupply)?.amount ? '' : l.maxAmountPerExecution ?? '', periodAmount: l.maxAmountPerPeriod?.amount ?? '', periodAmountPeriod: l.maxAmountPerPeriod?.period ?? 'WEEK',
    periodCount: String(l.maxOccurrencesPerPeriod?.count ?? ''), periodCountPeriod: l.maxOccurrencesPerPeriod?.period ?? 'DAY',
    cooldown: String(l.cooldownMinutes), maxSlippage: String(l.maxSlippageBps ?? '') };
}

/** Whether the form can change this rule. An expression this page cannot read whole is never opened in it: what the form does not hold it would drop. */
export const editableRule = (rule: RuleView): boolean => rule.guardian === undefined && rule.telegramEnabled !== undefined && !rule.attention && ruleCondition(rule).kind !== 'NEWER'
  && Boolean(!rule.action || rule.editRoute || rule.editSupply || rule.editPlan) && rule.executionMode === 'CONFIRM_EACH_TIME' && (rule.state === 'ACTIVE' || rule.state === 'PAUSED');
/** KAN-144: a rule the form could change if FloFi had been able to read its token list: the page says so in the place of Edit. */
export const editWaits = (rule: RuleView): boolean => rule.editWaits === true && !rule.attention && rule.executionMode === 'CONFIRM_EACH_TIME' && (rule.state === 'ACTIVE' || rule.state === 'PAUSED');
/** Whether an ended rule can be the start of a new one in the form: the form has to hold all of it. */
export const reusableRule = (rule: RuleView): boolean => rule.guardian === undefined && (rule.state === 'ARCHIVED' || rule.state === 'EXPIRED') && rule.executionMode === 'CONFIRM_EACH_TIME' && ruleCondition(rule).kind !== 'NEWER'
  && Boolean(!rule.action || rule.editRoute || rule.editSupply || rule.editPlan);
/** An ended rule as the form's first draft: everything it did, and its last day only while that is still ahead. */
export const draftOfReuse = (rule: RuleView, now: number): Partial<AutomationForm> => ({ ...draftOfRule(rule), ...rule.expiresAt && Date.parse(rule.expiresAt) > now ? {} : { expires: '' } });
/** KAN-144: a whole operation has no field for the slippage limit, so the one the rule was saved with stays: it is never dropped by a form that did not ask. */
const withSlippageOf = (input: AutomationInput, d: AutomationForm, rule: RuleView): AutomationInput => 'limits' in input && d.source === 'PLAN' && rule.limits.maxSlippageBps !== null
  ? { ...input, limits: { ...input.limits, maxSlippageBps: rule.limits.maxSlippageBps } } : input;
/** What a new automation started from an ended one submits. */
export const reusedInput = (d: AutomationForm, rule: RuleView): AutomationInput => withSlippageOf(inputOf(d), d, rule);
/** What an edit of `rule` submits: its expiry, the plan it came from and a limit nobody set stay as they are saved. */
export function editedInput(d: AutomationForm, rule: RuleView): AutomationInput {
  let input: AutomationInput = { ...inputOf(d), expiresAt: rule.expiresAt };
  if (rule.source && 'action' in input) input = { ...input, action: { kind: 'SAVED_WORKFLOW', workflowId: rule.source.workflowId } };
  if ('limits' in input && !d.maxPerExecution && rule.limits.maxAmountPerExecution === null)
    input = { ...input, limits: { ...input.limits, maxAmountPerExecution: null } };
  return withSlippageOf(input, d, rule);
}
/** A saved rule as the input that would save it again unchanged, or null when FloFi cannot write one (a Guardian, a condition of a newer FloFi, a delegated or an older binding). */
export function inputOfRule(rule: RuleView): AutomationInput | null {
  if (!editableRule(rule)) return null;
  try { return editedInput({ ...initialDraft(), ...draftOfRule(rule) }, rule); } catch { return null; }
}
