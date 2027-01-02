// SPDX-License-Identifier: AGPL-3.0-only
'use server';
/**
 * BUILD-AUTOMATION-001: the server actions of the Automations workspace. Each one goes through `server/automation-operation.ts`, which
 * re-verifies, server-side, that this browser holds a proven wallet session (HttpOnly EIP-4361 / Sign-In With Solana cookie) for EXACTLY
 * the owner it names — the browser's address is a selection hint only — and then runs the operation where this deployment's runtime
 * runs: in process on the embedded PostgreSQL runtime, or on the Railway API (remote runtime, production) with the verified owner in
 * the server-to-server owner header. Every store query is scoped to that owner, so another wallet's automation is never found by its id.
 *
 * None of these actions signs, submits, claims or applies anything. "Review in FloFi" returns an approval link of the shared approval
 * model; the owner then follows /approve (wallet proof, fresh simulation, Strategy Manifest Review, own signature).
 *
 * BUILD-FLOFI-AI-ORCHESTRATION-001: the ones the chat calls may name the account its page was loaded for (`scope`, `page-account.ts`): with another one signed in, nothing is read or changed. Without it each is
 * as it always was.
 */
import type { Side, TradedAsset } from '../automations/assets';
import type { LinkCodeView, OccurrenceView, OpenedView, OverviewView, ReplacedView, RuleHistoryView, RuleView, SchedulePatchView } from '../automations/views';
import { assertSchedule, canonicalSchedule, scheduleShape } from '../automations/schedule';
import type { WorkflowPlan } from '../automations/workflow-plan';
import type { Workflow } from '../domain/initial-workflow';
import type { Command } from '../domain/commands';
import type { WorkflowDocument, WorkflowOwner } from '../domain/saved-workflow';
import type { StrategyInput } from '../engine/strategy-spec';
import { workflowOperation } from '../server/workflow-persistence';
import type { StrategiesView } from '../server/strategy-performance';
import { automationAvailability, automationOperation } from '../server/automation-operation';
import { automationSteps, type AutomationSteps } from '../automations/automation-steps';
import { prepareWorkflowCatalogs } from '../automations/binding';
import { TEST_NETWORK_NOT_AVAILABLE, workflowTestNetworks } from '../domain/network-scope';
import { networkScope } from '../server/network-scope';
import { currentWalletPrincipals } from '../server/session-principal';
import { forPageAccount } from './page-account';

type Result<T> = { ok: true; value: T } | { ok: false; code: string; /** Of a refused plan: which of its steps, from 0. */ detail?: { readonly step?: number } };

/** Whether this deployment runs automations at all (no owner needed: it reveals nothing about anyone). */
export async function automationsAvailability(): Promise<{ readonly enabled: boolean; readonly code: string | null }> {
  return automationAvailability();
}
/**
 * BUILD-AUTOMATION-002 "Automate this workflow": the exact Canvas workflow → the steps FloFi's engine reproduces node for node (or the precise
 * refusal). Read-only (no state, no authority); it still requires a wallet this browser proved, so it is not an anonymous endpoint. A swap of a token
 * is read against its network's official catalog, loaded first; when that cannot be read, FloFi says so instead of calling the swap unsupported.
 */
export async function canvasAutomationSteps(workflow: unknown): Promise<Result<AutomationSteps & { /** What an automation linked to each card would repeat whole. */ readonly plans?: Readonly<Record<string, WorkflowPlan>> }>> {
  try {
    if (!(await currentWalletPrincipals()).length) return { ok: false, code: 'WALLET_SESSION_REQUIRED' };
    const prepared = await prepareWorkflowCatalogs(workflow), steps = automationSteps(workflow);
    if (!prepared && steps.steps.some(s => !s.route && s.actionType === 'asset.swap.exact-input')) return { ok: false, code: 'ASSET_CATALOG_UNAVAILABLE' };
    // BUILD-FLOFI-MAINNET-PRODUCT-001: a legacy test-network Canvas workflow is refused, never prefilled onto a mainnet route.
    if (networkScope() !== 'ENGINEERING' && workflowTestNetworks({ nodes: steps.steps }).length) return { ok: false, code: TEST_NETWORK_NOT_AVAILABLE };
    const { plansOfWorkflow } = await import('../automations/workflow-plan'), plans = await plansOfWorkflow(workflow as Workflow).catch(() => ({}));
    return { ok: true, value: { ...steps, plans } };
  } catch { return { ok: false, code: 'AUTOMATION_WORKFLOW_INVALID' }; }
}
/**
 * BUILD-FLOFI-AUTOMATION-COMPLETE-001: a saved workflow of this wallet as the plan an automation would repeat, or the exact step that cannot. Read-only, for the owner's own workflows alone; the
 * server composes and checks the plan again when the automation is created.
 */
export async function savedWorkflowPlan(owner: WorkflowOwner, workflowId: string): Promise<{ readonly ok: true; readonly value: { readonly strategy: StrategyInput } } | { readonly ok: false; readonly code: string; readonly step?: number; readonly plan?: StrategyInput }> {
  if (typeof workflowId !== 'string') return { ok: false, code: 'AUTOMATION_INPUT_INVALID' };
  const found = await workflowOperation<WorkflowDocument>('get', [workflowId], owner);
  return found.ok ? planOf(found.value.workflow) : { ok: false, code: found.code };
}
/** The same of the workflow on the Canvas, for a wallet this browser proved. */
export async function canvasPlan(workflow: unknown): ReturnType<typeof savedWorkflowPlan> {
  if (!(await currentWalletPrincipals()).length) return { ok: false, code: 'WALLET_SESSION_REQUIRED' };
  return planOf(workflow);
}
async function planOf(workflow: unknown): ReturnType<typeof savedWorkflowPlan> {
  try {
    const { planOfWorkflow } = await import('../automations/workflow-plan'), plan = await planOfWorkflow(workflow);
    if (!plan.ok) return { ok: false, code: plan.code, ...plan.step === null ? {} : { step: plan.step }, ...plan.strategy ? { plan: plan.strategy } : {} };
    return { ok: true, value: { strategy: plan.strategy } };
  } catch { return { ok: false, code: 'AUTOMATION_WORKFLOW_INVALID' }; }
}
export async function automationOverview(owner: WorkflowOwner, scope?: string): Promise<Result<OverviewView>> {
  return forPageAccount(scope, () => automationOperation<OverviewView>('overview', [], owner));
}
/** BUILD-FLOFI-PHANTOM-STRATEGY-MONITORING-001: how the strategies of this session's wallets did (`server/strategy-performance.ts`). A read: it proposes, binds and changes nothing. */
export async function strategiesPerformance(scope?: string): Promise<Result<StrategiesView>> {
  return forPageAccount(scope, async () => (await import('../server/strategy-performance')).readStrategies());
}
export async function createAutomation(owner: WorkflowOwner, input: unknown, proposalId?: string, scope?: string): Promise<Result<RuleView>> {
  return forPageAccount(scope, () => automationOperation<RuleView>('create', proposalId === undefined ? [input] : [input, proposalId], owner));
}
/** A new automation from one that ended (archived or expired), as its owner reviewed it again. The ended one stays ended, with its history. */
export async function reuseAutomation(owner: WorkflowOwner, ruleId: string, input: unknown, proposalId?: string, scope?: string): Promise<Result<RuleView>> {
  if (typeof ruleId !== 'string') return { ok: false, code: 'AUTOMATION_INPUT_INVALID' };
  return forPageAccount(scope, () => automationOperation<RuleView>('reuse', proposalId === undefined ? [ruleId, input] : [ruleId, input, proposalId], owner));
}
export async function editAutomationSchedule(owner: WorkflowOwner, ruleId: string, version: number, schedule: SchedulePatchView): Promise<Result<RuleView>> {
  return automationOperation('editSchedule', [ruleId, version, { schedule }], owner);
}
export async function editAutomation(owner: WorkflowOwner, ruleId: string, version: number, input: unknown, telegram: boolean, scope?: string): Promise<Result<RuleView>> {
  return forPageAccount(scope, () => automationOperation<RuleView>('edit', [ruleId, version, input, telegram], owner));
}
export async function changeAutomationState(owner: WorkflowOwner, ruleId: string, version: number, action: 'PAUSE' | 'RESUME' | 'ARCHIVE', scope?: string): Promise<Result<RuleView>> {
  if (!['PAUSE', 'RESUME', 'ARCHIVE'].includes(action) || typeof ruleId !== 'string' || !Number.isSafeInteger(version)) return { ok: false, code: 'AUTOMATION_INPUT_INVALID' };
  return forPageAccount(scope, () => automationOperation<RuleView>('setState', [ruleId, version, action], owner));
}
export async function rebindAutomation(owner: WorkflowOwner, ruleId: string, version: number): Promise<Result<RuleView>> {
  if (typeof ruleId !== 'string' || !Number.isSafeInteger(version)) return { ok: false, code: 'AUTOMATION_INPUT_INVALID' };
  return automationOperation('rebind', [ruleId, version], owner);
}
/**
 * The owner's explicit schedule change. A rule's definition never changes (AUTOMATION_RULE_IMMUTABLE), so FloFi replaces it: a new rule with
 * this schedule and the same action, limits, expiry and CONFIRM_EACH_TIME mode, and the old rule archived — one transaction, compare-and-set on
 * `version`. The time zone stays the rule's. Authorizes nothing: every proposal still needs the owner's review and wallet signature.
 */
export async function replaceAutomationSchedule(owner: WorkflowOwner, ruleId: string, version: number, schedule: SchedulePatchView, scope?: string): Promise<Result<ReplacedView>> {
  if (typeof ruleId !== 'string' || !Number.isSafeInteger(version) || !schedule || typeof schedule !== 'object') return { ok: false, code: 'AUTOMATION_INPUT_INVALID' };
  // Its zone is not a part of it, and nothing else travels. The same rule as where it is applied (`operations.ts`).
  try { assertSchedule({ ...canonicalSchedule(scheduleShape(schedule)), timezone: 'UTC' }); } catch { return { ok: false, code: 'AUTOMATION_INPUT_INVALID' }; }
  return forPageAccount(scope, () => automationOperation<ReplacedView>('replace', [ruleId, version, { schedule: scheduleShape(schedule) }], owner));
}
export async function automationHistory(owner: WorkflowOwner, ruleId: string, scope?: string): Promise<Result<RuleHistoryView>> {
  if (typeof ruleId !== 'string') return { ok: false, code: 'AUTOMATION_INPUT_INVALID' };
  return forPageAccount(scope, () => automationOperation<RuleHistoryView>('history', [ruleId], owner));
}
/** A fresh approval link (shared approval model) for an open occurrence; the browser then opens /approve. Authorizes nothing. */
export async function openAutomationOccurrence(owner: WorkflowOwner, occurrenceId: string, scope?: string): Promise<Result<OpenedView>> {
  if (typeof occurrenceId !== 'string') return { ok: false, code: 'AUTOMATION_INPUT_INVALID' };
  return forPageAccount(scope, () => automationOperation<OpenedView>('open', [occurrenceId], owner));
}
export async function dismissAutomationOccurrence(owner: WorkflowOwner, occurrenceId: string, scope?: string): Promise<Result<OccurrenceView>> {
  if (typeof occurrenceId !== 'string') return { ok: false, code: 'AUTOMATION_INPUT_INVALID' };
  return forPageAccount(scope, () => automationOperation<OccurrenceView>('dismiss', [occurrenceId], owner));
}
/** Buy / Sell on a watch report: FloFi's ordinary authoring command for the owner's own Build draft (Apply → Simulate → Review → sign). */
export async function prepareWatchProposal(owner: WorkflowOwner, occurrenceId: string, request: { wallet?: string; quote?: string; recipient?: string; asset: TradedAsset; side: Side; network: string; amount: string; slippageBps: number }):
  Promise<Result<{ readonly command: Command; readonly summary: string }>> {
  if (typeof occurrenceId !== 'string' || !request || typeof request !== 'object' || typeof request.amount !== 'string' || !/^(0|[1-9][0-9]{0,29})(\.[0-9]{1,18})?$/.test(request.amount)
    || !Number.isInteger(request.slippageBps)) return { ok: false, code: 'AUTOMATION_INPUT_INVALID' };
  return automationOperation('prepareWatch', [occurrenceId, { asset: request.asset, side: request.side, network: request.network, amount: request.amount,
    slippageBps: request.slippageBps, ...request.wallet ? { wallet: request.wallet } : {}, ...request.quote ? { quote: request.quote } : {},
    ...request.recipient ? { recipient: request.recipient } : {} }], owner);
}
export async function createTelegramLinkCode(owner: WorkflowOwner, scope?: string): Promise<Result<LinkCodeView>> {
  return forPageAccount(scope, () => automationOperation<LinkCodeView>('telegramLinkCode', [], owner));
}
export async function setTelegramPortfolio(owner: WorkflowOwner, revision: string, enabled: boolean, scope?: string): Promise<Result<{ readonly enabled: boolean }>> {
  return forPageAccount(scope, () => automationOperation<{ readonly enabled: boolean }>('telegramPortfolio', [revision, enabled], owner));
}
export async function unlinkTelegram(owner: WorkflowOwner, scope?: string): Promise<Result<{ readonly unlinked: boolean; readonly linked: boolean }>> {
  return forPageAccount(scope, () => automationOperation<{ readonly unlinked: boolean; readonly linked: boolean }>('telegramUnlink', [], owner));
}
