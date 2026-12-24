// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-AI-ORCHESTRATION-001: scripted answers of the agent for the chat's tests. Each call is read by the reader the server uses, so a test never hands the chat fields a server would have
 * refused; nothing here says what a live model understands.
 */
import { readAccountCall, type AccountToolName } from '../domain/account-actions';
import { readAutomationCall } from '../domain/automation-rules';
import type { CopilotAgentResult, SurfaceAsk } from '../domain/copilot-agent';
import { readGuardianCall } from '../domain/guardian-spec';
import { readGuidedCall } from '../domain/guided-flows';
import { workflowCall } from '../server/copilot-agent';

type Raw = Readonly<Record<string, unknown>>;
type Answered = Extract<CopilotAgentResult, { ok: true }>;
export type AgentCall = { readonly ask: SurfaceAsk } | { readonly plan: Pick<Answered, 'intent' | 'lifecycle' | 'typed'> };
export const portfolio = (asked: Raw = { ask: 'TOTAL' }): AgentCall => ({ ask: { kind: 'PORTFOLIO', asked: asked as never } });
export const earning = (asked: Raw = {}): AgentCall => ({ ask: { kind: 'EARNING', asked: asked as never } });
export const automations = (args: Raw): AgentCall => { const read = readAutomationCall(args); if (!read.ok) throw new Error(`${read.code} ${read.field}: ${read.detail}`); return { ask: { kind: 'AUTOMATIONS', asked: read.call } }; };
export const propose = (rules: readonly Raw[], more: Raw = {}): AgentCall => automations({ op: 'PROPOSE', rules, ...more });
export const guardians = (args: Raw): AgentCall => { const read = readGuardianCall(args); if (!read.ok) throw new Error(`${read.code} ${read.field}: ${read.detail}`); return { ask: { kind: 'GUARDIANS', asked: read.call } }; };
export const account = (tool: AccountToolName, args: Raw): AgentCall => { const read = readAccountCall(tool, args); if (!read.ok) throw new Error(read.detail); return { ask: { kind: 'ACCOUNT', asked: read.call } }; };
export const guided = (args: Raw): AgentCall => { const read = readGuidedCall(args); if (!read.ok) throw new Error(`${read.code} ${read.field}`); return { ask: { kind: 'GUIDED', asked: read.call } }; };
/** A call of a workflow tool, as `workflowCall` of the server reads it. */
export const plan = (name: string, args: Raw): AgentCall => {
  const read = workflowCall(name, JSON.stringify({ language: 'EN', ...args }), null);
  if (!read?.ok) throw new Error(JSON.stringify(read));
  const { terminal } = read;
  return { plan: terminal.kind === 'INTENT' ? { intent: terminal.intent, lifecycle: null, ...terminal.typed ? { typed: terminal.typed } : {} } : { intent: null, lifecycle: terminal.step } };
};
export const journey = (step: NonNullable<Answered['lifecycle']>): AgentCall => ({ plan: { intent: null, lifecycle: step } });
export const steps = (actions: readonly Raw[], more: Raw = {}): AgentCall => plan('propose_workflow_steps', { actions, ...more });
const price = (id: string, asset: string, side: string, value: string) => ({ id, type: 'COMPARE', metric: 'PRICE', side, value, about: { type: 'ASSET', asset } });
export const alert = (asset: string, side: 'LT' | 'GT', value: string) => ({ kind: 'CONDITION', condition: { root: 'c1', nodes: [price('c1', asset, side, value)] } });
/** The whole answer: the calls in the order the model made them, then its own words. */
export function answer(calls: readonly AgentCall[], text = '', more: Raw = {}): Answered {
  const asks: SurfaceAsk[] = [];
  let planned: Raw | null = null, notRun = 0;
  // As the server keeps them: one change of the plan or journey step a turn, the first, and the rest counted.
  for (const call of calls) if ('ask' in call) asks.push(call.ask); else if (planned) notRun += 1; else planned = { ...call.plan, intentAt: asks.length };
  return { ok: true, text, ...planned ?? { intent: null, lifecycle: null }, ...asks.length ? { asks } : {}, ...notRun ? { notRun } : {}, ...more } as unknown as Answered;
}
