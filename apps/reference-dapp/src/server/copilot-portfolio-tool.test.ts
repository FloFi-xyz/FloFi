// SPDX-License-Identifier: AGPL-3.0-only
// BUILD-FLOFI-DEFI-INTELLIGENCE-001 (A04): the content-free way a model takes part in an answer about the person's own money, through both providers' real transports with the HTTP body
// captured. Scripted HTTP only: no provider is reached and nothing here measures a model.
import { describe, expect, it, vi } from 'vitest';
import { COPILOT_AGENT_VERSION, type CopilotAgentRequest } from '../domain/copilot-agent';
import { startTurn, type CopilotEnvironment } from '../domain/copilot-conversation';
import { CopilotSession } from '../domain/copilot-session.test-harness';
import { PORTFOLIO_ASKS } from '../domain/portfolio-intent';
import { PORTFOLIO_RECALL } from '../domain/portfolio-chat';
import { copilotToolkitOf } from '../platform/copilot-tools';
import { fixtureSnapshot } from '../test-utils/portfolio-snapshot-fixture';
import { copilotAgentInstructions, PORTFOLIO_TOOL, PORTFOLIO_TOOL_NAME, runCopilotAgent } from './copilot-agent';
import { createProviderTransport } from './copilot-providers';

type Call = { readonly name: string; readonly args: unknown };
const PRIVATE = /7[,.]?162|5[,.]?662|1[,.]?500|2[,.]?162|5[,.]?112|cbBTC|NOPE|0x1111|0x2222|7xKX|\$\d/;
const asked = (text = 'Combien ai-je en tout ?'): CopilotAgentRequest => ({ version: COPILOT_AGENT_VERSION, messages: [{ role: 'user', text }] }) as CopilotAgentRequest;
const json = (value: unknown) => new Response(JSON.stringify(value), { status: 200, headers: { 'content-type': 'application/json' } });
const answers = { OPENAI: (item: Call | string) => ({ id: 'resp_1', status: 'completed', output: [typeof item === 'string' ? { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: item }] }
    : { type: 'function_call', call_id: 'call_1', name: item.name, arguments: JSON.stringify(item.args) }], usage: { input_tokens: 10, output_tokens: 5 } }),
  ANTHROPIC: (item: Call | string) => ({ id: 'msg_1', type: 'message', role: 'assistant', model: 'model-test', stop_reason: typeof item === 'string' ? 'end_turn' : 'tool_use',
    content: [typeof item === 'string' ? { type: 'text', text: item } : { type: 'tool_use', id: 'toolu_1', name: item.name, input: item.args }], usage: { input_tokens: 10, output_tokens: 5 } }) };
/** One agent turn through a provider's real transport; `sent` are the exact HTTP bodies. */
async function run(provider: 'OPENAI' | 'ANTHROPIC', script: readonly (Call | string)[], request: CopilotAgentRequest, options: { surface?: 'WEB' | 'TELEGRAM' | 'WHATSAPP'; toolkit?: boolean } = {}) {
  const sent: string[] = [], fetchImpl = (async (_url: unknown, init?: { body?: unknown }) => { sent.push(String(init?.body)); return json(answers[provider](script[Math.min(sent.length, script.length) - 1]!)); }) as typeof fetch;
  const transport = createProviderTransport(provider, 'sk-test', fetchImpl);
  const result = await runCopilotAgent(request, { transport, settings: { model: 'model-test', temperature: null, maxOutputTokens: 2048, reasoningEffort: null }, surface: options.surface ?? 'WEB',
    ...options.toolkit === false ? {} : { toolkit: copilotToolkitOf('PUBLIC_MAINNET', { discover: vi.fn() }) } });
  return { result, sent, tools: sent.map(body => (JSON.parse(body) as { tools: { name: string }[] }).tools.map(tool => tool.name)) };
}

describe.each(['OPENAI', 'ANTHROPIC'] as const)('show_portfolio_report on %s', provider => {
  it.each(['WEB', 'TELEGRAM'] as const)('is offered on %s from the first round, and its call ends the model\'s part of the turn with closed fields only', async surface => {
    const { result, sent, tools } = await run(provider, [{ name: PORTFOLIO_TOOL_NAME, args: { ask: 'BALANCE', assets: ['usdc', '0x' + '1'.repeat(40)], networks: ['base', 'mars'], total: '7162.00', note: 'they hold 7162' } }], asked(), { surface });
    expect(sent).toHaveLength(1);
    expect(tools[0]).toContain(PORTFOLIO_TOOL_NAME);
    expect(result).toMatchObject({ ok: true, text: '', intent: null, lifecycle: null, portfolio: { ask: 'BALANCE', assets: ['USDC'], networks: ['base'] }, tools: [PORTFOLIO_TOOL_NAME] });
    // The same question in the list of what the turn asked for, which a tab of this version reads.
    expect(result).toMatchObject({ asks: [{ kind: 'PORTFOLIO', asked: { ask: 'BALANCE', assets: ['USDC'], networks: ['base'] } }] });
    expect(JSON.stringify(result)).not.toMatch(/7162|mars|0x1/);
  });
  it('a call filled in badly still asks for the portfolio, never an error', async () => {
    for (const args of [{}, { ask: 'SEND_ALL' }, { ask: 7, networks: 'base' }]) expect((await run(provider, [{ name: PORTFOLIO_TOOL_NAME, args }], asked())).result).toMatchObject({ ok: true, portfolio: { ask: 'OVERVIEW' } });
  });
  it('is not offered where FloFi shows no portfolio, WhatsApp; turning FloFi\'s read-only tools off does not take it away', async () => {
    expect((await run(provider, ['Hello.'], asked(), { surface: 'WHATSAPP' })).tools[0]).not.toContain(PORTFOLIO_TOOL_NAME);
    // BUILD-FLOFI-AI-ORCHESTRATION-001 (intentional): FloFi reads the portfolio where the person is, not in the toolkit, and no phrase reader answers for the model any more.
    for (const surface of ['WEB', 'TELEGRAM'] as const) expect((await run(provider, ['Hello.'], asked(), { surface, toolkit: false })).tools[0]).toContain(PORTFOLIO_TOOL_NAME);
  });
  it('after FloFi showed the person everything they have, the next request holds none of it', async () => {
    const s = new CopilotSession([]); s.surface = 'WEB'; s.accountKey = 'account-one';
    s.portfolioReader = () => ({ ok: true, report: { snapshot: fixtureSnapshot(), omittedWallets: 0, bitcoin: 'NONE' } });
    for (const text of ['Quanto que eu tenho no meu portfolio?', 'What tokens do I have?', 'Quanto eu devo?', 'e na Base?']) expect(s.say(text)!.text).toMatch(/\$/);
    const start = startTurn(s.state, 'and what is slippage?', { ...s.env(), agent: true } as CopilotEnvironment);
    if (start.kind !== 'REMOTE') throw new Error('expected the model');
    const { sent } = await run(provider, [{ name: 'get_workflow_context', args: {} }, { name: 'get_wallet_context', args: {} }, 'Slippage is the gap between the quoted and the executed price.'], start.agentRequest!);
    expect(sent.length).toBeGreaterThan(1);
    // What the request adds to FloFi's fixed instructions and tools (the same bytes as for a person who never asked): the conversation, the context and every tool result.
    const parts = (body: string) => { const { input, messages, ...fixed } = JSON.parse(body) as Record<string, unknown>; return { said: JSON.stringify(input ?? messages), fixed: JSON.stringify(fixed) }; };
    const fresh = startTurn(new CopilotSession([]).state, 'and what is slippage?', { ...new CopilotSession([]).env(), agent: true, surface: 'WEB', portfolioReads: true } as CopilotEnvironment);
    if (fresh.kind !== 'REMOTE') throw new Error('expected the model');
    const never = await run(provider, ['Slippage is a gap.'], fresh.agentRequest!);
    expect(parts(sent[0]!).fixed).toBe(parts(never.sent[0]!).fixed);
    for (const body of sent) { expect(parts(body).said).toContain(PORTFOLIO_RECALL.SHOWN); expect(parts(body).said).not.toMatch(PRIVATE); }
  });
});

describe('what the model is told', () => {
  it('to hand the question over, never to refuse it, on every surface', () => {
    for (const surface of ['WEB', 'TELEGRAM'] as const) {
      const told = copilotAgentInstructions(surface);
      expect(told).toContain('When show_portfolio_report is among your tools, call it at once');
      expect(told).toContain('Never answer that FloFi or you cannot see, access or show their balance or portfolio');
      expect(told).not.toContain('get_telegram_portfolio');
    }
  });
  it('the tool takes the closed questions and no figure, and only the question is required', () => {
    const parameters = PORTFOLIO_TOOL.parameters as { required: string[]; additionalProperties: boolean; properties: Record<string, { enum?: string[] }> };
    expect(parameters.required).toEqual(['ask']);
    expect(parameters.additionalProperties).toBe(false);
    expect(Object.keys(parameters.properties)).toEqual(['ask', 'networks', 'assets', 'protocols', 'amount', 'wallet', 'days', 'unserved']); expect(parameters.properties.unserved!.enum).toEqual(['EXCLUDED', 'CONVERTED', 'PAST']);
    expect(parameters.properties.ask!.enum).toEqual([...PORTFOLIO_ASKS]);
  });
});
