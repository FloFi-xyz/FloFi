// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-AI-ORCHESTRATION-001: what the chat reads and writes of the person's saved automations, through the actions the Automations page uses. Every wallet the page holds is read at once; one that
 * did not answer is said to be missing, never empty. The server proves the owner of each call and each write is a compare-and-set on the version that was shown, so the same press sent twice changes nothing
 * the second time. Nothing here is part of a request to a model. `account`: the one the page was loaded for, when the chat knows it: with another one signed in, the server reads and changes nothing.
 */
import { automationHistory, automationOverview, changeAutomationState, dismissAutomationOccurrence, editAutomation, openAutomationOccurrence, replaceAutomationSchedule } from '../app/automation-action';
import { conditionMarkets } from '../app/automation-reads';
import type { AutomationInput } from '../automations/definition';
import type { OccurrenceView, RuleView } from '../automations/views';
import { changeRule, onlySchedule, type ChangeOutcome, type ChangePick, type OwnedRule } from '../domain/automation-changes';
import type { RuleChange, RuleContext } from '../domain/automation-rules';
import { inputOfRule } from '../domain/automation-form';
import { readableRule } from '../domain/condition-draft';
import type { PortfolioReadResult } from '../domain/copilot-conversation';
import type { WorkflowOwner } from '../domain/saved-workflow';
import { CONDITION_READS_PER_TURN, conditionReader } from './copilot-condition-reads';
import { forgetPage } from './page-memory';

export type OwnedOccurrence = { readonly owner: WorkflowOwner; readonly occurrence: OccurrenceView; readonly rule: RuleView | null };
export type OwnedAutomations = { readonly rules: readonly OwnedRule[]; readonly pending: readonly OwnedOccurrence[]; /** Alerts of Guardians, which have cards and answers of their own. */ readonly guardianAlerts: number;
  /** Wallets that did not answer: their automations are missing here, not gone. */ readonly unread: readonly { readonly owner: WorkflowOwner; readonly code: string }[] };
/** No answer came back: a read is missing, and a write may have happened. */
export const ANSWER_LOST = 'AUTOMATION_UNAVAILABLE';
/** The account of the page, as the last argument of each action. */
export type PageAccount = readonly [scope?: string];
const ANY: PageAccount = [];
export const ownerKey = (owner: WorkflowOwner): string => `${owner.namespace}:${owner.address}`;
/** The saved automations of every wallet the page holds, Guardians apart, and what waits for the person. */
export async function readAutomations(owners: readonly WorkflowOwner[], account: PageAccount = ANY): Promise<OwnedAutomations> {
  const read = await Promise.all([...new Map(owners.map(owner => [ownerKey(owner), owner])).values()].map(async owner => ({ owner, answer: await automationOverview(owner, ...account).catch(() => ({ ok: false as const, code: ANSWER_LOST })) })));
  const rules = read.flatMap(({ owner, answer }) => { const bitcoinSource = answer.ok ? answer.value.capabilities?.routes?.find(route => route.asset === 'BTC' && route.side === 'SELL')?.bitcoinSource : undefined; return answer.ok ? answer.value.rules.map(rule => ({ owner, rule: readableRule(rule), ...bitcoinSource ? { bitcoinSource } : {} })) : []; }), occurrences = read.flatMap(({ owner, answer }) => answer.ok ? (answer.value.pending ?? []).map(occurrence => ({ owner, occurrence, rule: rules.find(({ rule }) => rule.ruleId === occurrence.ruleId)?.rule ?? null })) : []);
  const watched = ({ occurrence, rule }: OwnedOccurrence) => occurrence.guardian !== undefined || rule?.guardian !== undefined;
  return { rules: rules.filter(({ rule }) => rule.guardian === undefined), pending: occurrences.filter(item => !watched(item)), guardianAlerts: occurrences.filter(watched).length, unread: read.flatMap(({ owner, answer }) => answer.ok ? [] : [{ owner, code: answer.code }]) };
}
export const readHistory = (item: OwnedRule, account: PageAccount = ANY) => automationHistory(item.owner, item.rule.ruleId, ...account).catch(() => ({ ok: false as const, code: ANSWER_LOST }));

export type Written<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly code: string };
/** What the Automations page remembers is from before a write, whatever its answer. A lost answer is no failure of the write: the next read says what is saved. */
async function written<T>(write: () => Promise<Written<T>>): Promise<Written<T>> { try { return await write(); } catch { return { ok: false, code: ANSWER_LOST }; } finally { forgetPage('automations'); } }
export const setRuleState = (item: OwnedRule, action: 'PAUSE' | 'RESUME' | 'ARCHIVE', account: PageAccount = ANY): Promise<Written<RuleView>> => written(() => changeAutomationState(item.owner, item.rule.ruleId, item.rule.version, action, ...account));
/** Saves a change in place, with its notifications as they are. A sale of BTC names the UniSat wallet that is linked now, as the form does: the server asks for that wallet again when there is none. */
export const saveRule = (item: OwnedRule, input: AutomationInput, account: PageAccount = ANY): Promise<Written<RuleView>> => { const { bitcoinSource } = item, sale = 'action' in input && input.action?.kind === 'ROUTE' && input.action.asset === 'BTC' && input.action.side === 'SELL' ? input.action : null;
  return written(() => editAutomation(item.owner, item.rule.ruleId, item.rule.version, sale && bitcoinSource ? { ...input, action: { ...sale, bitcoinSource } } as AutomationInput : input, item.rule.telegramEnabled ?? true, ...account)); };
/** A deployment that cannot edit in place takes a new day or time alone, as a new automation that replaces this one. */
export const replacesRule = (item: OwnedRule, changes: readonly RuleChange[]): boolean => item.rule.telegramEnabled === undefined && item.rule.schedule !== null && item.rule.executionMode === 'CONFIRM_EACH_TIME' && onlySchedule(changes);
export const replaceSchedule = (item: OwnedRule, schedule: NonNullable<RuleView['schedule']>, account: PageAccount = ANY): Promise<Written<RuleView>> => written(async () => { const result = await replaceAutomationSchedule(item.owner, item.rule.ruleId, item.rule.version, schedule, ...account); return result.ok ? { ok: true, value: result.value.created } : result; });
export const openOccurrence = (item: OwnedOccurrence, account: PageAccount = ANY) => written(() => openAutomationOccurrence(item.owner, item.occurrence.occurrenceId, ...account));
export const dismissOccurrence = (item: OwnedOccurrence, account: PageAccount = ANY) => written(() => dismissAutomationOccurrence(item.owner, item.occurrence.occurrenceId, ...account));

/** The change a call asks of one saved automation, with what a new part names read first: the markets of a network, and the wallet of its owner in this browser. Null: FloFi cannot write this automation. */
export async function changeSaved(item: OwnedRule, changes: readonly RuleChange[], picks: readonly ChangePick[], given: { readonly language: 'EN' | 'PT'; readonly timezone: string; readonly said: readonly string[]; readonly portfolio?: (() => Promise<PortfolioReadResult>) | undefined; readonly now?: number }): Promise<ChangeOutcome | null> {
  const input = inputOfRule(item.rule), { portfolio } = given;
  if (!input) return null;
  const look = conditionReader({ markets: conditionMarkets, portfolio: portfolio ?? (async () => ({ ok: false, code: 'PORTFOLIO_UNAVAILABLE' }) as PortfolioReadResult) });
  const context: RuleContext = { language: given.language, timezone: given.timezone, now: given.now ?? Date.now(), reads: { markets: true, portfolio: Boolean(portfolio), tokens: false }, owners: [item.owner], market: null, said: given.said };
  let facts: RuleContext['facts'], outcome = changeRule(input, changes, context, picks);
  for (let reads = 0; outcome.kind === 'READ' && outcome.conditionRead && reads < CONDITION_READS_PER_TURN; reads++) { facts = { ...facts, ...await look(outcome.conditionRead, facts) }; outcome = changeRule(input, changes, { ...context, facts }, picks); }
  return outcome.kind === 'READ' ? null : outcome;
}
