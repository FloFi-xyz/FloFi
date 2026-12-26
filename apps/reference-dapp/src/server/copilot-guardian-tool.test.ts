// SPDX-License-Identifier: AGPL-3.0-only
// BUILD-FLOFI-POSITION-GUARDIAN-001 (P09, P17): the content-free way a model takes part in a message about the person's Guardians, through both providers' real transports with the HTTP body
// captured. Scripted HTTP only: no provider is reached and nothing here measures a model.
import { describe, expect, it, vi } from 'vitest';
import { AUTHORED_METRICS, GUARDIAN_TYPES, WATCHED_TYPES } from '../automations/guardian';
import type { ChatMessage } from '../domain/chat-message';
import { COPILOT_AGENT_VERSION, type CopilotAgentRequest } from '../domain/copilot-agent';
import { emptyConversation, startTurn, withRecall, type CopilotConversation, type CopilotEnvironment } from '../domain/copilot-conversation';
import { CopilotSession } from '../domain/copilot-session.test-harness';
import { GUARDIAN_RECALL, type GuardianFacts } from '../domain/guardian-chat';
import { GUARDIAN_CALL_OPS, GUARDIAN_REFS, GUARDIAN_STEPS, readGuardianCall } from '../domain/guardian-spec';
import { recalledText } from '../domain/portfolio-chat';
import { storedMessage } from '../domain/conversation-persistence';
import { copilotToolkitOf } from '../platform/copilot-tools';
import { EVM_A, guardianRule, guardiansView, guardianView, NOW, reading, report, target } from '../test-utils/guardian-fixture';
import { fixtureSnapshot } from '../test-utils/portfolio-snapshot-fixture';
import { agentLeanStart, copilotAgentInstructions, runCopilotAgent } from './copilot-agent';
import { GUARDIAN_TOOL, GUARDIAN_TOOL_NAME } from './copilot-guardian-tool';
import { createProviderTransport } from './copilot-providers';

type Call = { readonly name: string; readonly args: unknown };
const asked = (text = 'Zeig mir meine Wächter'): CopilotAgentRequest => ({ version: COPILOT_AGENT_VERSION, messages: [{ role: 'user', text }] }) as CopilotAgentRequest;
const json = (value: unknown) => new Response(JSON.stringify(value), { status: 200, headers: { 'content-type': 'application/json' } });
const answers = { OPENAI: (item: Call | string) => ({ id: 'resp_1', status: 'completed', output: [typeof item === 'string' ? { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: item }] }
    : { type: 'function_call', call_id: 'call_1', name: item.name, arguments: JSON.stringify(item.args) }], usage: { input_tokens: 10, output_tokens: 5 } }),
  ANTHROPIC: (item: Call | string) => ({ id: 'msg_1', type: 'message', role: 'assistant', model: 'model-test', stop_reason: typeof item === 'string' ? 'end_turn' : 'tool_use',
    content: [typeof item === 'string' ? { type: 'text', text: item } : { type: 'tool_use', id: 'toolu_1', name: item.name, input: item.args }], usage: { input_tokens: 10, output_tokens: 5 } }) };
/** One agent turn through a provider's real transport, as the web service starts it (`leanStart` is the provider's own); `sent` are the exact HTTP bodies. */
async function run(provider: 'OPENAI' | 'ANTHROPIC', script: readonly (Call | string)[], request: CopilotAgentRequest, options: { surface?: 'WEB' | 'TELEGRAM' | 'WHATSAPP'; toolkit?: boolean } = {}) {
  const sent: string[] = [], fetchImpl = (async (_url: unknown, init?: { body?: unknown }) => { sent.push(String(init?.body)); return json(answers[provider](script[Math.min(sent.length, script.length) - 1]!)); }) as typeof fetch;
  const result = await runCopilotAgent(request, { transport: createProviderTransport(provider, 'sk-test', fetchImpl), settings: { model: 'model-test', temperature: null, maxOutputTokens: 2048, reasoningEffort: null }, surface: options.surface ?? 'WEB', leanStart: agentLeanStart(provider),
    ...options.toolkit === false ? {} : { toolkit: copilotToolkitOf('PUBLIC_MAINNET', { discover: vi.fn() }) } });
  return { result, sent, tools: sent.map(body => (JSON.parse(body) as { tools: { name: string }[] }).tools.map(tool => tool.name)) };
}
const loan = guardianRule(EVM_A, 'a', guardianView('LENDING', { attention: 'ALERT', report: report([target({ alerted: true, label: 'Secret vault', readings: [reading('HEALTH_FACTOR', '1.4242', 'TRUE')] })]) }), { name: 'My hidden loan' });
const PRIVATE = /1[.,]42|Secret vault|hidden|0xa1a1|grd_|aut_|7[,.]?162|cbBTC/;

describe.each(['OPENAI', 'ANTHROPIC'] as const)('manage_guardians on %s', provider => {
  it.each(['WEB', 'TELEGRAM'] as const)('is there on %s from the first round, and its call ends the model\'s part of the turn with closed fields only', async surface => {
    const guardian = { type: 'LENDING', networks: ['base'], conditions: [{ metric: 'HEALTH_FACTOR', comparison: 'LT', threshold: '1.8' }] };
    const { result, sent, tools } = await run(provider, [{ name: GUARDIAN_TOOL_NAME, args: { op: 'CREATE', guardians: [guardian] } }], asked(), { surface });
    expect(sent).toHaveLength(1);
    expect(tools[0]).toContain(GUARDIAN_TOOL_NAME);
    const read = readGuardianCall({ op: 'CREATE', guardians: [guardian] }); if (!read.ok) throw new Error(read.code);
    expect(result).toEqual({ ok: true, text: '', intent: null, lifecycle: null, asks: [{ kind: 'GUARDIANS', asked: read.call }], tools: [GUARDIAN_TOOL_NAME] });
  });
  // BUILD-FLOFI-AI-ORCHESTRATION-001 (intentional): a call that is not whole was a list the person did not ask for. The model hears which field, and corrects it or asks.
  it('a call filled in badly shows nothing: the model hears what is wrong in the same turn', async () => {
    for (const [args, code] of [[{}, 'OP_INVALID'], [{ op: 'CONFIRM' }, 'OP_INVALID'], [{ op: 'PAUSE' }, 'WHICH_REQUIRED'], [{ op: 'CREATE', guardians: [{ type: 'LENDING', networks: ['mars'] }] }, null]] as const) {
      const { result, sent } = await run(provider, [{ name: GUARDIAN_TOOL_NAME, args }, { name: GUARDIAN_TOOL_NAME, args: { op: 'LIST' } }], asked()), read = readGuardianCall(args); if (read.ok) throw new Error('expected a refusal');
      expect(sent).toHaveLength(2); if (code) expect(read.code).toBe(code);
      for (const part of [read.code, read.field]) expect(sent[1], JSON.stringify(args)).toContain(part);
      expect(result).toMatchObject({ ok: true, asks: [{ kind: 'GUARDIANS', asked: { op: 'LIST' } }] });
    }
  });
  it('is not offered where FloFi shows none, WhatsApp; turning FloFi\'s read-only tools off does not take it away', async () => {
    expect((await run(provider, ['Hello.'], asked(), { surface: 'WHATSAPP' })).tools[0]).not.toContain(GUARDIAN_TOOL_NAME);
    for (const surface of ['WEB', 'TELEGRAM'] as const) expect((await run(provider, ['Hello.'], asked(), { surface, toolkit: false })).tools[0]).toContain(GUARDIAN_TOOL_NAME);
  });
  it.each(['live', 'after a reload'])('no request holds a Guardian, a target or a figure after FloFi showed them (%s)', async when => {
    const base = new CopilotSession([], EVM_A.address), facts: GuardianFacts = { view: { ok: true, value: guardiansView([loan], { metrics: [] }) }, portfolio: { ok: true, value: fixtureSnapshot() },
      history: [{ ruleId: loan.ruleId, read: { ok: true, value: { rule: loan, occurrences: [], entries: [{ at: NOW, outcome: 'TRIGGERED', occurrenceId: null, observation: null, detail: null, targets: loan.guardian!.report!.targets }] } } }] };
    const env = (): CopilotEnvironment => ({ ...base.env(), surface: 'WEB', agent: true, /* FloFi's own answers, as after a button: what a model may read of them afterwards is what this pins. */ structured: true, guardianReads: true, portfolioReads: true, accountKey: 'one', guardianFacts: facts, now: Date.parse(NOW) });
    let state: CopilotConversation = emptyConversation(); const messages: ChatMessage[] = [];
    for (const text of ['Show my Guardians', 'and its history?', 'Which positions need attention?', 'Mostra meus guardians', 'Pause my loan Guardian', 'yes', 'Monitor all my DeFi positions', 'Edit my loan Guardian']) {
      const start = startTurn(state, text, env()); if (start.kind !== 'LOCAL') throw new Error(`FloFi did not answer: ${text}`);
      const reply = withRecall(start.reply, start.next); state = start.next;
      expect(JSON.stringify([reply.text, reply.guardianCards ?? null]), text).toMatch(text === 'yes' ? /button/ : /hidden|LENDING/);
      messages.push({ id: messages.length, role: 'you', text }, { id: messages.length + 1, role: 'ai', text: reply.text, ...reply.markdown ? { rich: true } : {}, ...reply.recall ? { recall: reply.recall } : {}, ...reply.guardians ? { guardians: reply.guardians } : {} });
    }
    if (when !== 'live') state = { ...emptyConversation(), transcript: messages.map(message => storedMessage(JSON.parse(JSON.stringify(message)))!).map(message => ({ role: message.role === 'you' ? 'user' as const : 'assistant' as const, text: message.role === 'you' ? message.text : recalledText(message), agent: true as const })) };
    const start = startTurn(state, 'and what is slippage?', env());
    if (start.kind !== 'REMOTE') throw new Error('expected the model');
    const { sent } = await run(provider, [{ name: 'get_workflow_context', args: {} }, { name: 'get_wallet_context', args: {} }, 'Slippage is the gap between the quoted and the executed price.'], start.agentRequest!);
    expect(sent.length).toBeGreaterThan(1);
    for (const body of sent) { const { input, messages: turns } = JSON.parse(body) as Record<string, unknown>, said = JSON.stringify(input ?? turns); expect(said).toContain(GUARDIAN_RECALL.SHOWN); expect(said).toContain(GUARDIAN_RECALL.CARD); expect(said).not.toMatch(PRIVATE); }
  });
});

type Field = { type?: string; enum?: string[]; required?: string[]; additionalProperties?: boolean; properties?: Record<string, Field>; items?: Field; description?: string; $ref?: string };
/** The tool's arguments with each shape it writes once (`$defs`) in every place that uses it. */
const whole = (): Field => { const { $defs, ...parameters } = (GUARDIAN_TOOL as { parameters: Field & { $defs: Record<string, Field> } }).parameters;
  const at = (value: unknown): unknown => Array.isArray(value) ? value.map(at) : !value || typeof value !== 'object' ? value : '$ref' in value ? at($defs[String(value.$ref).replace('#/$defs/', '')]) : Object.fromEntries(Object.entries(value).map(([key, item]) => [key, at(item)]));
  return at(parameters) as Field; };
it('the model is told to hand the message over, never to say that something was created, and its fields are closed', () => {
  for (const surface of ['WEB', 'TELEGRAM'] as const) { const told = copilotAgentInstructions(surface); expect(told).toContain('when manage_guardians is among your tools, call it at once'); expect(told).toContain('only the user\'s own confirmation creates, changes, pauses or deletes one'); }
  const parameters = whole(), { which, where, guardians, set } = parameters.properties!;
  expect(parameters).toMatchObject({ required: ['op'], additionalProperties: false });
  // BUILD-FLOFI-AI-ORCHESTRATION-001: the fields hold the whole request, because no word is read again after them (`domain/guardian-spec.ts`). Their names are the ones that module reads.
  expect(Object.keys(parameters.properties!)).toEqual(['op', 'which', 'where', 'days', 'alertsOnly', 'guardians', 'set', 'type', 'prepare', 'continueRebalance']);
  expect(parameters.properties!.op!.enum).toEqual([...GUARDIAN_CALL_OPS]); expect(which).toMatchObject({ required: ['ref'], properties: { ref: { enum: [...GUARDIAN_REFS] } } }); expect(where!.properties!.types!.items!.enum).toEqual([...WATCHED_TYPES]); expect(guardians!.items!.properties!.type!.enum).toEqual([...GUARDIAN_TYPES]);
  expect(guardians!.items!.required).toEqual(['type']);
  // Every metric and every step is named once, under the kinds it is for.
  const { metric } = guardians!.items!.properties!.conditions!.items!.properties!; for (const name of AUTHORED_METRICS) expect(metric!.description).toMatch(new RegExp(`\\b${name}\\b`)); for (const name of GUARDIAN_STEPS) expect(parameters.properties!.prepare!.properties!.step!.description).toMatch(new RegExp(`\\b${name}\\b`));
  expect(set!.properties!.threshold!.required).toEqual(['value']);
  // Every turn of a conversation carries it.
  expect(JSON.stringify(GUARDIAN_TOOL).length).toBeLessThan(9_400);
});
it('every field the tool offers is one FloFi reads, and an answer a model fills in with it is whole', () => {
  const { properties } = whole(), names = (field: Field | undefined) => Object.keys(field?.properties ?? {}), unknown = (path: string, value: unknown) => { const read = readGuardianCall(value); expect(read.ok ? null : read.code, `${path} is a field of the reader`).not.toBe('FIELD_UNKNOWN'); };
  for (const name of names(properties!.guardians!.items)) unknown(`guardians.${name}`, { op: 'CREATE', guardians: [{ type: 'LENDING', [name]: 'x' }] });
  for (const name of names(properties!.set)) unknown(`set.${name}`, { op: 'EDIT', which: { ref: 'CARD' }, set: { [name]: 'x' } });
  for (const place of [properties!.prepare, properties!.set!.properties!.prepare, properties!.guardians!.items!.properties!.prepare]) expect(names(place)).toContain('step');
  for (const name of names(properties!.prepare)) unknown(`prepare.${name}`, { op: 'PREPARE', prepare: { step: 'REPAY', [name]: 'x' } });
  for (const name of names(properties!.which)) unknown(`which.${name}`, { op: 'PAUSE', which: { ref: 'ALL', [name]: 'x' } });
  for (const name of names(properties!.guardians!.items!.properties!.conditions!.items)) unknown(`conditions.${name}`, { op: 'CREATE', guardians: [{ type: 'LENDING', conditions: [{ metric: 'LTV', [name]: 'x' }] }] });
  expect(readGuardianCall({ op: 'EDIT', which: { ref: 'CARD' }, set: { threshold: { value: '1.8', unit: 'RATIO', said: '1.8' } } }).ok).toBe(true);
});
