// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-AGENTIC-INTELLIGENCE-001: the agent turn through the Anthropic transport: the same provider-neutral request (no output schema) becomes a
 * Messages request with native tools and cache breakpoints, and its answer comes back as text and tool calls. Scripted HTTP only: no provider is
 * reached and nothing here measures a model.
 */
import { describe, expect, it } from 'vitest';
import { anthropicRequestPlan, createAnthropicTransport, responsesBodyFromAnthropic } from './copilot-providers';
import { agentToolDefinitions, buildAgentRequest, readAgentRound, runCopilotAgent } from './copilot-agent';
import { COPILOT_TOOL_DEFINITIONS } from '../platform/copilot-tools';
import { COPILOT_AGENT_VERSION } from '../domain/copilot-agent';

const settings = { model: 'claude-test', temperature: null, maxOutputTokens: 2048, reasoningEffort: null };
const tools = [...COPILOT_TOOL_DEFINITIONS, ...agentToolDefinitions({ surface: 'WEB', workflow: true })];
const body = (extra: Record<string, unknown> = {}) => ({ ...buildAgentRequest(settings, [{ role: 'user', text: 'what is slippage?' }], { surface: 'WEB', tools, replyLanguage: 'EN' }), ...extra });
const ok = (value: unknown) => new Response(JSON.stringify(value), { status: 200, headers: { 'content-type': 'application/json' } });
const message = (content: unknown[], stop_reason = 'end_turn') => ({ id: 'msg_1', type: 'message', role: 'assistant', model: 'claude-test', content, stop_reason,
  usage: { input_tokens: 50, output_tokens: 20, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } });

describe('the agent turn on Anthropic', () => {
  it('plans a plain natural-language request: no output format, native tools, the fixed prefix and the conversation cached', () => {
    const plan = anthropicRequestPlan(body());
    expect(plan.structure.output).toBe('TEXT');
    const request = plan.request as { system: { cache_control?: unknown }[]; messages: { role: string; content: { cache_control?: unknown }[] }[]; tools: { name: string }[];
      tool_choice: unknown; output_config?: unknown };
    expect(request).not.toHaveProperty('output_config');
    expect(request.tools.map(tool => tool.name)).toEqual(tools.map(tool => tool.name));
    expect(request.tool_choice).toEqual({ type: 'auto' });
    // The fixed prefix is shared by every conversation and kept for an hour (BUILD-FLOFI-AGENTIC-PERFORMANCE-001); the conversation keeps five minutes.
    expect(request.system[0]!.cache_control).toEqual({ type: 'ephemeral', ttl: '1h' });
    const last = request.messages.at(-1)!;
    expect(last.role).toBe('user');
    expect(last.content.at(-1)!.cache_control).toEqual({ type: 'ephemeral' });
    // A turn out of budget tells the provider to stop calling tools.
    expect((anthropicRequestPlan(body({ tool_choice: 'none' })).request as { tool_choice: unknown }).tool_choice).toEqual({ type: 'none' });
    // A request that names an output format is still the interpreter's and still needs its schema.
    expect(() => anthropicRequestPlan(body({ text: { format: { type: 'text' } } }))).toThrow();
  });
  it('reads text and tool calls back, and keeps text the provider cut at the output limit', () => {
    const called = readAgentRound({ status: 200, body: responsesBodyFromAnthropic(JSON.stringify(message([{ type: 'text', text: 'Let me check.' },
      { type: 'tool_use', id: 'toolu_1', name: 'flofi_reference', input: { kind: 'CONCEPT', id: 'SLIPPAGE' } }], 'tool_use')), { plain: true }) });
    expect(called.text).toBe('Let me check.');
    expect(called.calls).toEqual([{ call_id: 'toolu_1', name: 'flofi_reference', arguments: JSON.stringify({ kind: 'CONCEPT', id: 'SLIPPAGE' }) }]);
    const cut = readAgentRound({ status: 200, body: responsesBodyFromAnthropic(JSON.stringify(message([{ type: 'text', text: 'Slippage is the difference' }], 'max_tokens')), { plain: true }) });
    expect(cut).toMatchObject({ text: 'Slippage is the difference', incomplete: true, calls: [] });
  });
  it('runs a whole turn through the transport: a tool round, then the reply', async () => {
    const sent: Record<string, unknown>[] = [];
    const replies = [message([{ type: 'tool_use', id: 'toolu_1', name: 'flofi_reference', input: { kind: 'CONCEPT', id: 'SLIPPAGE' } }], 'tool_use'),
      message([{ type: 'text', text: 'Slippage is how far the price you get can move from the quote.' }])];
    const fetchImpl = (async (_url: unknown, init?: { body?: unknown }) => { sent.push(JSON.parse(String(init?.body)) as Record<string, unknown>); return ok(replies[sent.length - 1]); }) as typeof fetch;
    const result = await runCopilotAgent({ version: COPILOT_AGENT_VERSION, messages: [{ role: 'user', text: 'what is slippage?' }] },
      { transport: createAnthropicTransport('sk-ant-test', fetchImpl), settings });
    // The read-only tools the turn ran are named (no arguments or outputs): a market list the model shows replaces nothing FloFi stored.
    expect(result).toEqual({ ok: true, text: 'Slippage is how far the price you get can move from the quote.', intent: null, lifecycle: null, tools: ['flofi_reference'] });
    expect(sent).toHaveLength(2);
    // The second round carries the tool call and its result back as Anthropic expects them.
    const second = sent[1]!.messages as { role: string; content: { type: string; tool_use_id?: string }[] }[];
    expect(second.at(-2)!.content.some(block => block.type === 'tool_use')).toBe(true);
    expect(second.at(-1)!.content.some(block => block.type === 'tool_result' && block.tool_use_id === 'toolu_1')).toBe(true);
  });
});
