// SPDX-License-Identifier: AGPL-3.0-only
/**
 * An automation as the fields of its form, and back: a saved rule as the draft the Automations page edits, and a draft as the input the server validates. Moved from the page
 * (`components/automations-workspace.tsx`) so the chat changes a saved rule through exactly what its form submits (`automation-rules.ts`). Pure: no I/O.
 *
 * KAN-114: `source` SUPPLY is a recurring deposit in Aave V3 of `supplyAsset` on `network`. It is only of a schedule, and the fields of a trade (`asset`, `side`, the price difference) say nothing of it.
 */
import { observedOf, type RouteAction } from '../automations/assets.ts';
import type { ActionRequest, AutomationInput } from '../automations/definition.ts';
import type { SupplyAction, SupplyNetwork } from '../automations/supply.ts';
import type { RuleView } from '../automations/views.ts';
import type { AutomationToken } from './automation-token.ts';
import { checkDraft, draftOf, RULE_CONDITION_NEWER, ruleCondition, type DraftCheck, type DraftNode } from './condition-draft.ts';
import { DEFAULT_SLIPPAGE } from './slippage-policy.ts';

export type Asset = 'ETH' | 'BTC' | 'SOL';
/** BUILD-FLOFI-PRODUCTION-CORRECTIONS-001: what a buy or sell trades — native ETH and WETH are distinct choices (both follow ETH's price). */
export type Traded = 'ETH' | 'WETH' | 'BTC' | 'SOL';
export const browserZone = () => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'; } catch { return 'UTC'; } };
export type AutomationForm = { quote?: string; recipient?: string; kind: RuleView['kind']; name: string; source: 'ROUTE' | 'SUPPLY' | 'NONE'; /** What a deposit puts in Aave V3, by the label of its reserve. */ supplyAsset: string; side: 'BUY' | 'SELL'; /** 'TOKEN': the exact `token`, by network and address. */ asset: Traded | 'TOKEN';
  token: AutomationToken | null; tokens: readonly AutomationToken[]; network: string; amount: string;
  slippageBps: string; frequency: 'DAILY' | 'WEEKLY'; weekday: string; time: string; timezone: string; condition: 'PRICE_BELOW' | 'PRICE_ABOVE' | 'PERCENT_DROP' | 'PERCENT_RISE';
  threshold: string; reference: string; percent: string; every: string; maxPerExecution: string; periodAmount: string; periodAmountPeriod: string; periodCount: string;
  periodCountPeriod: string; cooldown: string; maxSlippage: string; expires: string; watch: Asset[];
  /** BUILD-FLOFI-DEFI-INTELLIGENCE-001: the trigger is a condition with several parts, in `expression`; the one price condition's own fields stay as they were typed. */ several: boolean;
  /** Null until several conditions are chosen, or when the saved one cannot be read here (then it is never edited). */ expression: DraftNode | null };
export const initialDraft = (): AutomationForm => ({ kind: 'SCHEDULED_DCA', name: '', source: 'ROUTE', supplyAsset: '', side: 'BUY', asset: 'ETH', token: null, tokens: [], network: '', amount: '', slippageBps: DEFAULT_SLIPPAGE,
  frequency: 'WEEKLY', weekday: '1', time: '09:00', timezone: browserZone(), condition: 'PRICE_BELOW', threshold: '', reference: '', percent: '', every: '15', maxPerExecution: '',
  periodAmount: '', periodAmountPeriod: 'WEEK', periodCount: '', periodCountPeriod: 'DAY', cooldown: '0', maxSlippage: '', expires: '', watch: ['BTC', 'ETH', 'SOL'], several: false, expression: null });
/** The draft's expression, checked; a condition that is not there (or not readable here) is never turned into the one price condition. `namespace`: the kind of wallet that will own it. */
export const conditionCheck = (d: AutomationForm, now: number, namespace?: string): DraftCheck => d.expression ? checkDraft(d.expression, Number(d.every), d.timezone, now, namespace) : { ok: false, issues: new Map(), message: RULE_CONDITION_NEWER };
/** Whether the draft deposits in Aave V3 instead of trading. */
export const deposits = (d: Pick<AutomationForm, 'kind' | 'source'>): boolean => d.kind === 'SCHEDULED_DCA' && d.source === 'SUPPLY';
/** What the form would submit, not validated yet; it throws where a part it needs is missing. */
export function inputOf(d: AutomationForm): AutomationInput {
  const limits = { maxAmountPerExecution: d.source === 'NONE' ? null : d.maxPerExecution || d.amount || null,
    maxAmountPerPeriod: d.source !== 'NONE' && d.periodAmount ? { amount: d.periodAmount, period: d.periodAmountPeriod as 'DAY' | 'WEEK' | 'MONTH' } : null,
    maxOccurrencesPerPeriod: d.periodCount ? { count: Number(d.periodCount), period: d.periodCountPeriod as 'DAY' | 'WEEK' | 'MONTH' } : null, cooldownMinutes: Number(d.cooldown || '0'),
    maxSlippageBps: d.source === 'ROUTE' && d.maxSlippage ? Number(d.maxSlippage) : null };
  const supply: SupplyAction | null = deposits(d) ? { kind: 'SUPPLY', protocol: 'AAVE_V3', network: d.network as SupplyNetwork, asset: d.supplyAsset, amount: d.amount } : null;
  const token = d.asset === 'TOKEN' ? d.token : null;
  if (!supply && d.asset === 'TOKEN' && !token && d.kind !== 'DAILY_WATCH' && !(d.several && d.source === 'NONE')) throw new Error('AUTOMATION_TOKEN_INVALID');
  const action: Extract<ActionRequest, { kind: 'ROUTE' }> | null = d.source !== 'ROUTE' ? null
    : d.asset === 'TOKEN' ? { kind: 'ROUTE', asset: 'TOKEN', token: token!, side: d.side, network: token?.network ?? 'solana', amount: d.amount, slippageBps: Number(d.slippageBps) } : { kind: 'ROUTE', asset: d.asset, side: d.side,  ...d.asset === 'BTC' ? { quote: d.quote ?? '', recipient: d.recipient ?? '' } : {}, network: d.network as Extract<ActionRequest, { kind: 'ROUTE' }>['network'], amount: d.amount, slippageBps: Number(d.slippageBps) };
  const schedule = { frequency: d.frequency, weekday: d.frequency === 'WEEKLY' ? Number(d.weekday) : null, time: d.time, timezone: d.timezone };
  const expiresAt = d.expires ? new Date(`${d.expires}T00:00:00Z`).toISOString().replace('.000Z', 'Z') : null;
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

export function draftOfRule(rule: RuleView): Partial<AutomationForm> {
  const c = rule.condition, l = rule.limits, s = rule.schedule, condition = ruleCondition(rule);
  return { kind: rule.kind, name: rule.name, timezone: rule.timezone, expires: rule.expiresAt?.slice(0, 10) ?? '',
    ...s ? { frequency: s.frequency, time: s.time, weekday: String(s.weekday ?? 1) } : {},
    watch: [...rule.watch?.assets ?? []] as Asset[], tokens: rule.watch?.tokens ?? [],
    ...c ? { asset: c.asset as AutomationForm['asset'], token: c.token ?? null, condition: c.type as AutomationForm['condition'], threshold: c.threshold ?? '',
      reference: c.reference ?? '', percent: c.percent ?? '', every: String(c.checkEveryMinutes) } : {},
    // The whole expression, node for node. One this page cannot read leaves the form without a condition, which it then refuses to save.
    ...condition.kind === 'READABLE' ? { several: true, expression: draftOf(condition.expression.root), every: String(condition.expression.checkEveryMinutes) } : condition.kind === 'NEWER' ? { several: true, expression: null } : {},
    ...rule.editRoute ? draftOfRoute(rule.editRoute) : rule.editSupply ? draftOfSupply(rule.editSupply) : { source: 'NONE' as const },
    // The form writes the amount itself where nobody set a limit: that one is not shown as theirs, and it follows the amount (`inputOf`).
    maxPerExecution: l.maxAmountPerExecution === (rule.editRoute ?? rule.editSupply)?.amount ? '' : l.maxAmountPerExecution ?? '', periodAmount: l.maxAmountPerPeriod?.amount ?? '', periodAmountPeriod: l.maxAmountPerPeriod?.period ?? 'WEEK',
    periodCount: String(l.maxOccurrencesPerPeriod?.count ?? ''), periodCountPeriod: l.maxOccurrencesPerPeriod?.period ?? 'DAY',
    cooldown: String(l.cooldownMinutes), maxSlippage: String(l.maxSlippageBps ?? '') };
}

/** Whether the form can change this rule. An expression this page cannot read whole is never opened in it: what the form does not hold it would drop. */
export const editableRule = (rule: RuleView): boolean => rule.guardian === undefined && rule.telegramEnabled !== undefined && !rule.attention && ruleCondition(rule).kind !== 'NEWER'
  && Boolean(!rule.action || rule.editRoute || rule.editSupply) && rule.executionMode === 'CONFIRM_EACH_TIME' && (rule.state === 'ACTIVE' || rule.state === 'PAUSED');
/** What an edit of `rule` submits: its expiry, the plan it came from and a limit nobody set stay as they are saved. */
export function editedInput(d: AutomationForm, rule: RuleView): AutomationInput {
  let input: AutomationInput = { ...inputOf(d), expiresAt: rule.expiresAt };
  if (rule.source && 'action' in input) input = { ...input, action: { kind: 'SAVED_WORKFLOW', workflowId: rule.source.workflowId } };
  if ('limits' in input && !d.maxPerExecution && rule.limits.maxAmountPerExecution === null)
    input = { ...input, limits: { ...input.limits, maxAmountPerExecution: null } };
  return input;
}
/** A saved rule as the input that would save it again unchanged, or null when FloFi cannot write one (a Guardian, a condition of a newer FloFi, a delegated or an older binding). */
export function inputOfRule(rule: RuleView): AutomationInput | null {
  if (!editableRule(rule)) return null;
  try { return editedInput({ ...initialDraft(), ...draftOfRule(rule) }, rule); } catch { return null; }
}
