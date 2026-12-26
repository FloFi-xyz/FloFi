// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-AGENTIC-HARNESS-002: what the agent's loop does with a turn that would have lost half of a request, said something that did not happen, or read the same thing twice. Played through both providers' real
 * adapters: the bytes that would have left are what is read. A scripted answer proves what FloFi does once a model has answered, never what a model understands.
 */
import { describe, expect, it } from 'vitest';
import { COPILOT_AGENT_VERSION, type CopilotAgentRequest, type CopilotAgentStreamEvent } from '../domain/copilot-agent';
import { nothingDoneText } from '../domain/agent-claims';
import { scriptedProvider, type ProviderId, type Round } from '../evaluation/provider-double.test-harness';
import { copilotToolkitOf, type CopilotToolkit, type CopilotToolResult } from '../platform/copilot-tools';
import { NEXT } from '../platform/tool-recovery';
import { runCopilotAgent, type CopilotAgentDeps } from './copilot-agent';
import { createProviderTransport } from './copilot-providers';
import type { CopilotTelemetry } from './copilot-service';

const settings = { model: 'm', temperature: null, maxOutputTokens: 1_000, reasoningEffort: null }, PROVIDERS = ['OPENAI', 'ANTHROPIC'] as const;
type Body = { readonly system?: readonly { readonly text: string }[]; readonly instructions?: string; readonly messages?: readonly { readonly role: string; readonly content: readonly Record<string, unknown>[] }[]; readonly input?: readonly Record<string, unknown>[]; readonly tools?: readonly { readonly name: string }[] };
async function turn(provider: ProviderId, rounds: readonly Round[], deps: Partial<CopilotAgentDeps> = {}, sent: Partial<CopilotAgentRequest> = {}, text = 'x') {
  const script = scriptedProvider((_request, at) => rounds[at] ?? { text: 'Ok.' }), records: CopilotTelemetry[] = [], events: CopilotAgentStreamEvent[] = [];
  const result = await runCopilotAgent({ version: COPILOT_AGENT_VERSION, messages: [{ role: 'user', text }], replyLanguage: 'EN', ...sent }, { transport: createProviderTransport(provider, 'sk-test', script.fetch), settings, toolkit: copilotToolkitOf('PUBLIC_MAINNET', {}), telemetry: record => { records.push(record); }, onEvent: event => { events.push(event); }, ...deps });
  const bodies = script.raw.map(raw => JSON.parse(raw) as Body), answers = (at: number) => script.sent[at]!.conversation.filter(entry => entry.role === 'tool').map(entry => JSON.parse(entry.text) as Record<string, unknown>);
  return { result, bodies, sent: script.sent, answers, record: records[0]!, events };
}
const good = (result: Awaited<ReturnType<typeof runCopilotAgent>>) => { if (!result.ok) throw new Error(JSON.stringify(result)); return result; };
const SEND = { type: 'TRANSFER', network: 'BASE', asset: 'USDC', amount: '10', recipientRef: '#1' }, FRIDAY = { rules: [{ kind: 'RECURRING_PLAN', schedule: { frequency: 'WEEKLY', weekdays: ['FRI'], times: ['09:00'] } }] };
const steps = (more: object = {}) => ['propose_workflow_steps', { language: 'EN', actions: [SEND], placement: null, ...more }] as const;

describe.each(PROVIDERS)('"send 10 USDC to Ana every Friday" on %s', provider => {
  const lean = provider === 'OPENAI';
  it('the plan alone is half of it: the turn goes on with what makes it repeat, and the automation is asked for beside it', async () => {
    const { result, sent, answers } = await turn(provider, [{ calls: [steps({ repeats: true })] }, { calls: [['propose_automations', FRIDAY]] }], { leanStart: lean });
    expect(sent).toHaveLength(2); expect(answers(1)).toEqual([{ ok: true, status: 'HANDED_TO_FLOFI', done: false, hint: expect.stringContaining('propose_automations') }]); expect(sent[1]!.tools).toContain('propose_automations');
    expect(good(result)).toMatchObject({ intent: { kind: 'ACTION', action: { type: 'TRANSFER' } }, asks: [{ kind: 'AUTOMATIONS', asked: { op: 'PROPOSE', rules: [{ kind: 'RECURRING_PLAN' }] } }] }); expect(good(result)).not.toHaveProperty('notRun');
  });
  it('a model that stops there does not lose it in silence: FloFi says that the automation was not made', async () => {
    const { result, sent } = await turn(provider, [{ calls: [steps({ repeats: true })] }, { text: 'The payment is ready.' }], { leanStart: lean }); expect(sent).toHaveLength(2);
    expect(good(result)).toMatchObject({ intent: { kind: 'ACTION' }, notRun: 1, notRunKinds: ['AUTOMATIONS'] });
  });
  it('a request about other automations is not that half, and what the model asks to complete it is no failure', async () => {
    const pause = await turn(provider, [{ calls: [steps({ repeats: true }), ['manage_automations', { op: 'PAUSE', target: { asset: 'ETH' } }]] }, { text: 'The payment is ready.' }], { leanStart: lean }); expect(pause.sent).toHaveLength(2); expect(good(pause.result)).toMatchObject({ notRunKinds: ['AUTOMATIONS'] });
    const hour = await turn(provider, [{ calls: [steps({ repeats: true })] }, { text: 'At what time every Friday?' }], { leanStart: lean }); expect(good(hour.result).text).toBe('At what time every Friday?'); expect(good(hour.result)).not.toHaveProperty('notRun');
  });
  it('a corrected plan does not ask for the automation again: the first answer already did', async () => {
    const first = good((await turn(provider, [{ calls: [steps({ repeats: true }), ['propose_automations', FRIDAY]] }])).result), [asked] = first.asks!, engine = { intent: first.intent, outcome: 'CLARIFICATION' as const, text: 'Which network?', options: [], final: false };
    const { result, sent } = await turn(provider, [{ calls: [steps({ repeats: true })] }], { leanStart: lean }, { engine } as never); expect(sent).toHaveLength(1); expect(good(result)).not.toHaveProperty('notRun');
    // Of more proposals than a call holds one is changed by dismissing it, so that tool is there for this answer and for no other.
    const left = await turn(provider, [{ text: 'Ok.' }], {}, { engine: { ...engine, intent: { kind: 'AUTOMATIONS', call: asked!.asked }, text: 'PROPOSALS_LEFT_OUT at rules: 4 proposals wait' } } as never); expect(left.sent[0]!.tools).toContain('manage_automations'); expect(sent[0]!.tools).not.toContain('manage_automations');
  });
  it('said whole in one answer it takes one request, and a plan that does not repeat takes one too', async () => {
    const both = await turn(provider, [{ calls: [steps({ repeats: true }), ['propose_automations', FRIDAY]] }]); expect(both.sent).toHaveLength(1); expect(good(both.result)).not.toHaveProperty('notRun');
    const once = await turn(provider, [{ calls: [steps()] }], { leanStart: lean }); expect(once.sent).toHaveLength(1); expect(good(once.result)).not.toHaveProperty('notRun');
  });
});

describe.each(PROVIDERS)('a reply that says something was done, with nothing called, on %s', provider => {
  const SAVE = ['manage_recipients', { op: 'SAVE', label: 'Ana', address: '0x1111111111111111111111111111111111111111' }] as const, ALERT = ['propose_automations', { rules: [{ kind: 'PRICE_REPORT', schedule: { frequency: 'DAILY', times: ['08:00'] }, report: [{ asset: 'ETH' }] }] }] as const;
  it('goes back once. The model hears that nothing was called, after its own words and never in the system prompt, and what it says then is what is shown', async () => {
    const { result, bodies, sent, record, events } = await turn(provider, [{ text: 'Done! I saved the contact.' }, { text: 'I have not saved it yet. Which address is it?' }]);
    expect(good(result).text).toBe('I have not saved it yet. Which address is it?'); expect(sent).toHaveLength(2); expect(record).toMatchObject({ corrections: 1, modelCalls: 2 });
    const [first, second] = bodies as [Body, Body];
    if (provider === 'ANTHROPIC') { expect(second.system).toEqual(first.system); expect(second.messages!.slice(-2)).toMatchObject([{ role: 'assistant', content: [{ type: 'text', text: 'Done! I saved the contact.' }] }, { role: 'user', content: [{ type: 'text', text: expect.stringContaining("FloFi's own check, not the user speaking") }] }]); }
    else expect(second.input!.slice(-2)).toMatchObject([{ role: 'assistant', content: 'Done! I saved the contact.' }, { role: 'developer', content: expect.stringContaining('no tool that does it was called in this turn') }]);
    // What was on screen is taken off before the correction is written.
    const shown = events.flatMap(event => event.type === 'text' ? [event.text] : []); expect(shown).toContain(''); expect(shown.indexOf('')).toBeGreaterThan(0); expect(shown.at(-1)).toBe('I have not saved it yet. Which address is it?');
  });
  it('may then make the call, when it waits for the person\'s button. A change that runs at once is asked about first', async () => {
    const card = await turn(provider, [{ text: 'I created the alert.' }, { calls: [ALERT] }]); expect(good(card.result)).toMatchObject({ asks: [{ kind: 'AUTOMATIONS' }] });
    const now = await turn(provider, [{ text: 'I saved the contact.' }, { calls: [SAVE] }, { text: 'It is not saved. Should I save it now?' }]); expect(now.answers(2)).toEqual([{ ok: false, code: 'ASK_THE_USER', hint: expect.any(String) }]);
    expect(good(now.result)).not.toHaveProperty('asks'); expect(good(now.result).text).toBe('It is not saved. Should I save it now?');
  });
  it.each([['says it again', [{ text: 'I saved the contact.' }, { text: 'As I said, I saved the contact.' }]], ['does not answer', [{ text: 'I saved the contact.' }, { fails: 500 }, { fails: 500 }]]] as const)('a model that %s is not believed: FloFi says that nothing was done', async (_, rounds) => {
    const { result } = await turn(provider, rounds); expect(good(result).text).toBe(nothingDoneText('EN')); expect(good(result)).not.toHaveProperty('asks');
  });
  it('is left alone when the call was made and when it is no such claim. When FloFi told of something before, it goes back once and then stands', async () => {
    const made = await turn(provider, [{ text: 'I saved the contact.', calls: [SAVE] }]); expect(made.sent).toHaveLength(1); expect(good(made.result)).toMatchObject({ asks: [{ kind: 'ACCOUNT' }] });
    const earlier = await turn(provider, [{ text: 'Yes, FloFi saved the contact.' }, { text: 'Yes, FloFi saved the contact.' }], {}, { messages: [{ role: 'user', text: 'save Ana' }, { role: 'assistant', text: 'Flofi saved the contact the user asked for.' }, { role: 'user', text: 'did you save it?' }] }); expect(earlier.sent).toHaveLength(2); expect(good(earlier.result).text).toBe('Yes, FloFi saved the contact.');
    const plain = await turn(provider, [{ text: 'A saved contact is a name for an address.' }]); expect(plain.sent).toHaveLength(1); expect(plain.record).not.toHaveProperty('corrections');
  });
});

describe('a read of the turn', () => {
  const answer = (outcome: string, output: Record<string, unknown>, category = 'QUOTE'): CopilotToolResult => ({ name: 'x', category, outcome, output });
  /** The toolkit with a counted runner. */
  const counted = (run: (name: string, at: number) => CopilotToolResult) => { const calls: string[] = []; return { calls, toolkit: { definitions: copilotToolkitOf('PUBLIC_MAINNET', {}).definitions, run: async (name: string) => { calls.push(name); return run(name, calls.length); } } satisfies CopilotToolkit }; };
  const ASSET = ['resolve_asset', { network: 'base', reference: 'USDC' }] as const, QUOTE = ['get_quote', { sourceNetwork: 'base', destinationNetwork: 'solana', inputAsset: 'USDC', outputAsset: 'SOL', amount: '37' }] as const;
  it.each(PROVIDERS)('%s: what FloFi knows of itself is read once, and the model is pointed to it. A quote is read again', async provider => {
    const { calls, toolkit } = counted(name => answer('OK', { ok: true, name }, name === 'get_quote' ? 'QUOTE' : 'ASSET'));
    const { result, answers, record } = await turn(provider, [{ calls: [ASSET, QUOTE] }, { calls: [ASSET, QUOTE] }, { calls: [ASSET] }, { text: 'Here.' }], { toolkit });
    expect(calls).toEqual(['resolve_asset', 'get_quote', 'get_quote']); expect(answers(3).filter(told => told.code === 'ALREADY_ANSWERED')).toHaveLength(2); expect(answers(3).at(-1)).toEqual({ ok: false, code: 'ALREADY_ANSWERED', next: NEXT.ANSWERED });
    expect(good(result).text).toBe('Here.'); expect(record).toMatchObject({ toolFailures: 0, modelCalls: 4 });
  });
  it('one whose source did not answer is asked for once more, one refused for good is not, and each says what may be done', async () => {
    const slow = counted((_name, at) => at === 1 ? answer('ROUTE_DISCOVERY_TIMEOUT', { ok: false, code: 'ROUTE_DISCOVERY_TIMEOUT' }) : answer('NO_ROUTE', { ok: false, code: 'NO_ROUTE' }));
    const { answers } = await turn('OPENAI', [{ calls: [QUOTE] }, { calls: [QUOTE] }, { calls: [QUOTE] }, { text: 'No route.' }], { toolkit: slow.toolkit }); expect(slow.calls).toHaveLength(2);
    expect(answers(3)).toEqual([{ ok: false, code: 'ROUTE_DISCOVERY_TIMEOUT', next: NEXT.AGAIN }, { ok: false, code: 'NO_ROUTE', next: NEXT.NO_ROUTE }, { ok: false, code: 'ALREADY_ANSWERED', next: NEXT.ANSWERED }]);
  });
  it('that is wrong says which field and what it takes, and never what the model wrote', async () => {
    const { answers } = await turn('OPENAI', [{ calls: [['resolve_asset', { network: 'base' }], ['get_capabilities', { network: 'base', action: 'steal' }], ['get_wallet_context', { secret: 'hunter2' }], ['get_quote', { ...QUOTE[1], amount: '1,5; drop' }]] }, { text: 'Ok.' }]), told = answers(1);
    expect(told[0]).toEqual({ ok: false, code: 'TOOL_ARGUMENTS_INVALID', field: 'reference', detail: 'missing', next: NEXT.CORRECT }); expect(told[1]).toMatchObject({ field: 'action', detail: expect.stringContaining('swap') }); expect(told[2]).toMatchObject({ field: 'arguments', detail: 'takes no fields' });
    expect(JSON.stringify(told)).not.toMatch(/steal|hunter2|secret|drop/);
  });
  it('that had no room is not "answered above": the output the model never got is read when it asks again', async () => {
    const { calls, toolkit } = counted(() => answer('OK', { ok: true, filler: 'x'.repeat(9_000) }, 'ASSET')); const { answers } = await turn('OPENAI', [{ calls: [ASSET] }, { calls: [ASSET] }, { text: 'Ok.' }], { toolkit, budget: { maxToolOutputBytes: 8_192 } });
    expect(calls).toHaveLength(2); expect(answers(2).map(told => told.code)).toEqual(['TOOL_BUDGET_EXHAUSTED', 'TOOL_BUDGET_EXHAUSTED']);
  });
});

describe('what stands behind a figure or an address in the reply', () => {
  const MADE_UP = '0x3333333333333333333333333333333333333333', block = (value: number) => `Here.\n\`\`\`flofi\n{"type":"metrics","items":[{"label":"Rate","value":${value},"format":"number"}]}\n\`\`\``;
  const one = (outcome: string, output: Record<string, unknown>, category: string): CopilotToolkit => ({ definitions: copilotToolkitOf('PUBLIC_MAINNET', {}).definitions, run: async name => ({ name, category, outcome, output }) });
  const said = async (call: readonly [string, Record<string, unknown>], toolkit: CopilotToolkit, text: string) => good((await turn('OPENAI', [{ calls: [call] }, { text }], { toolkit })).result).text;
  it('a figure the market gave is one; the same figure in a reviewed text, in what FloFi can do, in a refusal, or in the model\'s own call is not', async () => {
    const quote = { sourceNetwork: 'base', destinationNetwork: 'solana', inputAsset: 'USDC', outputAsset: 'SOL', amount: '37' };
    expect(await said(['get_quote', quote], one('OK', { ok: true, expected: '24.56' }, 'QUOTE'), block(24.56))).toContain('24.56');
    expect(await said(['get_quote', quote], one('OK', { ok: true, amount: '37', expected: '24.56' }, 'QUOTE'), block(37))).not.toContain('37');
    expect(await said(['get_capabilities', { network: 'base' }], one('OK', { ok: true, count: 24.56 }, 'CAPABILITY'), block(24.56))).not.toContain('24.56');
    expect(await said(['get_quote', quote], one('NO_ROUTE', { ok: false, code: 'NO_ROUTE', expected: '24.56' }, 'QUOTE'), block(24.56))).not.toContain('24.56');
  });
  it('an address the model made up does not become known by being looked up', async () => {
    const token = ['research_token', { network: 'base', address: MADE_UP }] as const;
    expect(await said(token, one('MARKET_TOKEN_NOT_FOUND', { ok: false, code: 'MARKET_TOKEN_NOT_FOUND', address: MADE_UP }, 'MARKET_DATA'), `Send it to ${MADE_UP}.`)).toBe('Send it to [address].');
    expect(await said(token, one('OK', { ok: true, pools: [{ address: MADE_UP }] }, 'MARKET_DATA'), `The pool is ${MADE_UP}.`)).toContain(MADE_UP);
  });
});

describe('a turn that used up its budget', () => {
  it('ANTHROPIC: is told so after what it has read, with the system prompt it started with', async () => {
    const { result, bodies } = await turn('ANTHROPIC', [{ calls: [['flofi_reference', { kind: 'CONCEPT', id: 'SLIPPAGE' }]] }, { text: 'This is what I have.' }], { budget: { maxRounds: 1 } }); expect(good(result).text).toBe('This is what I have.');
    const [first, last] = bodies as [Body, Body]; expect(last.system).toEqual(first.system); expect(last.messages!.at(-1)).toMatchObject({ role: 'user', content: [{ type: 'tool_result' }, { type: 'text', text: expect.stringContaining('used the tool budget') }] });
  });
});
it('the record of a turn says what it cost in requests and tokens and when something useful was there, and nothing it was about', async () => {
  let clock = 0; const { record } = await turn('OPENAI', [{ calls: [['flofi_reference', { kind: 'CONCEPT', id: 'SLIPPAGE' }]] }, { calls: [steps()] }], { now: () => (clock += 5) }, {}, 'send Ana 10');
  expect(record).toMatchObject({ modelCalls: 2, toolRounds: 2 }); expect(record.totalTokens).toBe(record.inputTokens! + record.outputTokens!); expect(record.firstUsefulMs).toBeGreaterThan(0); expect(record.firstUsefulMs!).toBeLessThanOrEqual(record.durationMs); expect(record).not.toHaveProperty('firstTextMs'); expect(JSON.stringify(record)).not.toContain('Ana');
});
