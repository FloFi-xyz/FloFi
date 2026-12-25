// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-AUTOMATION-002: one authoring model. The Automations form and the chat's grounded draft (PR #77) both produce the canonical
 * `AutomationInput`; delegated mode compiles that same object, plus the delegation terms only the owner enters, into the delegated
 * input. Its single step goes through the same `routeStrategy` as every confirm-mode rule, so the rule, its strategy and its workflow
 * hash are identical whichever surface authored it.
 *
 *   - the canonical object is validated by the canonical `validateAutomationInput`, never by a second schema;
 *   - nothing here decides the execution mode: a caller reaches this only after the owner explicitly chose "Automatic within limits";
 *   - confirm-mode limits are proposal limits, not authority: delegated limits come from `terms` (what the owner reviews and signs);
 *   - a condition expression is never delegated: its owner confirms every occurrence, and it is evaluated again when they open one (`DELEGATION_NOT_APPLICABLE`);
 *   - a daily watch or a notify-only trigger executes nothing, so there is nothing to delegate (`DELEGATION_NOT_APPLICABLE`);
 *   - a recurring Aave deposit is never delegated: its owner confirms every one (`DELEGATION_NOT_APPLICABLE`);
 *   - a saved-workflow action is refused until it reuses AUTOMATION-001's saved-workflow binding (`DELEGATED_SAVED_WORKFLOW_NOT_IMPLEMENTED`);
 *   - "Automate this workflow" sends the exact Canvas workflow: its steps are re-derived here from the document by exact node reproduction
 *     (`automations/automation-steps.ts`), never taken from the browser.
 *
 * Pure: no IO, no authority.
 */
import { validateAutomationInput, type AutomationInput } from '../automations/definition.ts';
import { automationSteps } from '../automations/automation-steps.ts';
import { isCanonicalDelegatedSource, isCanvasDelegatedSource, isDelegatedAutomationInput, type DelegatedAutomationInput, type DelegatedTrigger,
  type DelegationTerms } from './definition.ts';

type Result<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly code: string };
/** The widest per-step slippage a delegated step accepts (the delegated schema's bound). */
export const DELEGATED_MAX_STEP_SLIPPAGE_BPS = 1_000;
type DelegatedNetwork = DelegatedAutomationInput['steps'][number]['network'];
/**
 * BUILD-FLOFI-AUTOMATION-MULTICHAIN-001: the networks delegated execution covers are its own and did not change; an owner-confirmed route on another
 * automation network (Arbitrum One, Robinhood Chain) is never delegated.
 */
const DELEGATED_NETWORKS: ReadonlySet<string> = new Set<DelegatedNetwork>(['base', 'base-sepolia', 'ethereum-sepolia', 'solana', 'solana-devnet', 'ethereum']);
const delegatedNetwork = (network: string): network is DelegatedNetwork => DELEGATED_NETWORKS.has(network);

export function delegatedSourceFromAutomation(automation: unknown, terms: DelegationTerms, now: number): Result<DelegatedAutomationInput> {
  const canonical = validateAutomationInput(automation, now);
  if (!canonical.ok) return canonical;
  const input = automation as AutomationInput;
  // Also an expression FloFi would store as a single condition: what the owner wrote decides, not how it is kept.
  if (input.kind === 'DAILY_WATCH' || !input.action || input.kind === 'PRICE_TRIGGER' && !input.condition) return { ok: false, code: 'DELEGATION_NOT_APPLICABLE' };
  if (input.action.kind === 'SUPPLY') return { ok: false, code: 'DELEGATION_NOT_APPLICABLE' };
  if (input.action.kind !== 'ROUTE') return { ok: false, code: 'DELEGATED_SAVED_WORKFLOW_NOT_IMPLEMENTED' };
  // CG-008: a token by mint is never delegated (owner-confirmed occurrences only).
  const action = input.action, condition = input.kind === 'PRICE_TRIGGER' ? input.condition : null;
  if (action.asset === 'BTC' || action.asset === 'TOKEN' || condition?.asset === 'TOKEN') return { ok: false, code: 'DELEGATION_NOT_APPLICABLE' };
  if (action.slippageBps > DELEGATED_MAX_STEP_SLIPPAGE_BPS) return { ok: false, code: 'DELEGATED_STEP_SLIPPAGE_TOO_HIGH' };
  const { asset, side, network, amount, slippageBps } = action;
  // Delegated execution covers the schedules it always did; another calendar is confirmed by its owner each time.
  const daily = input.kind === 'SCHEDULED_DCA' ? input.schedule : null;
  if (daily && daily.frequency !== 'DAILY' && daily.frequency !== 'WEEKLY') return { ok: false, code: 'DELEGATION_NOT_APPLICABLE' };
  if (!delegatedNetwork(network)) return { ok: false, code: 'DELEGATION_NOT_APPLICABLE' };
  const value: DelegatedAutomationInput = {
    version: 1, name: input.name,
    trigger: input.kind === 'SCHEDULED_DCA' ? { kind: 'SCHEDULE', schedule: { frequency: input.schedule.frequency as 'DAILY' | 'WEEKLY', weekday: input.schedule.weekday, time: input.schedule.time, timezone: input.schedule.timezone } }
      : { kind: 'PRICE', timezone: input.timezone, condition: { ...condition! } as Extract<DelegatedAutomationInput['trigger'], { kind: 'PRICE' }>['condition'] },
    steps: [{ asset, side, network, amount, slippageBps }],
    limits: terms.limits, expiresAt: terms.expiresAt,
  };
  return isDelegatedAutomationInput(value) ? { ok: true, value } : { ok: false, code: 'DELEGATION_INPUT_INVALID' };
}

/** The exact Canvas workflow (+ the owner's name, trigger and terms) → the same delegated input. Any node FloFi cannot reproduce refuses. */
export function delegatedSourceFromWorkflow(workflow: unknown, name: string, trigger: DelegatedTrigger, terms: DelegationTerms): Result<DelegatedAutomationInput> {
  const derived = automationSteps(workflow);
  if (!derived.ok) return { ok: false, code: derived.code };
  if (derived.steps.some(s => s.route.slippageBps > DELEGATED_MAX_STEP_SLIPPAGE_BPS)) return { ok: false, code: 'DELEGATED_STEP_SLIPPAGE_TOO_HIGH' };
  const value: DelegatedAutomationInput = { version: 1, name, trigger,
    steps: derived.steps.map(({ route: { asset, side, network, amount, slippageBps } }) => ({ asset, side, network, amount, slippageBps })) as DelegatedAutomationInput['steps'],
    limits: terms.limits, expiresAt: terms.expiresAt };
  return isDelegatedAutomationInput(value) ? { ok: true, value } : { ok: false, code: 'DELEGATION_INPUT_INVALID' };
}

/** Any delegated input form → the one delegated input the service validates and compiles. */
export function delegatedInputOf(raw: unknown, now: number): Result<DelegatedAutomationInput> {
  if (isCanonicalDelegatedSource(raw)) return delegatedSourceFromAutomation(raw.automation, raw.terms, now);
  if (isCanvasDelegatedSource(raw)) return delegatedSourceFromWorkflow(raw.workflow, raw.name, raw.trigger, raw.terms);
  return isDelegatedAutomationInput(raw) ? { ok: true, value: raw } : { ok: false, code: 'DELEGATION_INPUT_INVALID' };
}
