// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-AGENTIC-PERFORMANCE-001: native streaming of a natural-language agent round, over RECORDED-SHAPE event streams (no network, no model).
 * Engineering evidence only: that FloFi forwards the visible text, rebuilds exactly the non-streamed response (tool calls and thinking blocks
 * included), refuses what it cannot rebuild, and never shows a half-written address. Nothing here proves what a real model understands.
 */
import { describe, expect, it } from 'vitest';
import { createAnthropicTransport } from './copilot-providers';
import { createOpenAITransport, CopilotServiceError } from './copilot-service';
import { anthropicStreamCollector, openAiStreamCollector } from './copilot-stream';
import { runCopilotAgent } from './copilot-agent';
import { COPILOT_AGENT_VERSION, type CopilotAgentStreamEvent } from '../domain/copilot-agent';
import { nextStreamView, streamCopilotAgent, streamProgressLabel } from '../state/copilot-agent-stream';

const sse = (events: readonly Record<string, unknown>[], named = false) =>
  events.map(event => `${named ? `event: ${String(event.type)}\n` : ''}data: ${JSON.stringify(event)}\n\n`).join('');
const streamed = (text: string, split = 7) => new Response(new ReadableStream<Uint8Array>({
  start(controller) {
    const bytes = new TextEncoder().encode(text);
    for (let at = 0; at < bytes.length; at += split) controller.enqueue(bytes.slice(at, at + split));
    controller.close();
  },
}), { status: 200, headers: { 'content-type': 'text/event-stream' } });
const limits = { timeoutMs: 5_000, maxResponseBytes: 262_144 };

const anthropicEvents = [
  { type: 'message_start', message: { id: 'msg_1', type: 'message', role: 'assistant', model: 'claude-test', content: [], stop_reason: null,
    usage: { input_tokens: 12, cache_read_input_tokens: 9_000, cache_creation_input_tokens: 0, output_tokens: 1 } } },
  { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '', signature: '' } },
  { type: 'content_block_delta', index: 0, delta: { type: 'signature_delta', signature: 'sig-abc' } },
  { type: 'content_block_stop', index: 0 },
  { type: 'ping' },
  { type: 'content_block_start', index: 1, content_block: { type: 'text', text: '' } },
  { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'Let me check ' } },
  { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'the routes.' } },
  { type: 'content_block_stop', index: 1 },
  { type: 'content_block_start', index: 2, content_block: { type: 'tool_use', id: 'toolu_1', name: 'find_routes', input: {} } },
  { type: 'content_block_delta', index: 2, delta: { type: 'input_json_delta', partial_json: '{"from":"BASE",' } },
  { type: 'content_block_delta', index: 2, delta: { type: 'input_json_delta', partial_json: '"to":"ARBITRUM"}' } },
  { type: 'content_block_stop', index: 2 },
  { type: 'message_delta', delta: { stop_reason: 'tool_use', stop_sequence: null }, usage: { output_tokens: 40 } },
  { type: 'message_stop' },
];

describe('Anthropic: the message rebuilt from its events', () => {
  it('forwards only the visible text and rebuilds thinking, text and the tool call exactly as the non-streamed API returns them', () => {
    const texts: string[] = [], collector = anthropicStreamCollector(delta => texts.push(delta));
    for (const event of anthropicEvents) collector.event(JSON.stringify(event));
    expect(texts.join('')).toBe('Let me check the routes.');
    expect(JSON.parse(collector.body())).toMatchObject({ id: 'msg_1', stop_reason: 'tool_use', usage: { input_tokens: 12, cache_read_input_tokens: 9_000, output_tokens: 40 },
      content: [{ type: 'thinking', thinking: '', signature: 'sig-abc' }, { type: 'text', text: 'Let me check the routes.' },
        { type: 'tool_use', id: 'toolu_1', name: 'find_routes', input: { from: 'BASE', to: 'ARBITRUM' } }] });
  });
  it('a stream cut before message_stop is never an answer; a delta it cannot fold back, an error event and broken JSON are refused', () => {
    const cut = anthropicStreamCollector(() => undefined);
    for (const event of anthropicEvents.slice(0, 8)) cut.event(JSON.stringify(event));
    expect(() => cut.body()).toThrow('COPILOT_TIMEOUT');
    const unknown = anthropicStreamCollector(() => undefined);
    unknown.event(JSON.stringify(anthropicEvents[0])); unknown.event(JSON.stringify({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }));
    expect(() => unknown.event(JSON.stringify({ type: 'content_block_delta', index: 0, delta: { type: 'future_delta', x: 1 } }))).toThrow('COPILOT_RESPONSE_INVALID');
    // Blocks arrive in order: an index past the next one is refused, never allocated.
    const skipped = anthropicStreamCollector(() => undefined);
    skipped.event(JSON.stringify(anthropicEvents[0]));
    expect(() => skipped.event(JSON.stringify({ type: 'content_block_start', index: 1_000_000, content_block: { type: 'text', text: '' } }))).toThrow('COPILOT_RESPONSE_INVALID');
    expect(() => anthropicStreamCollector(() => undefined).event(JSON.stringify({ type: 'error', error: { type: 'overloaded_error' } }))).toThrow('COPILOT_UPSTREAM_UNAVAILABLE');
    const broken = anthropicStreamCollector(() => undefined);
    for (const event of anthropicEvents.slice(0, 10)) broken.event(JSON.stringify(event));
    broken.event(JSON.stringify({ type: 'content_block_delta', index: 2, delta: { type: 'input_json_delta', partial_json: '{"from":' } }));
    expect(() => broken.event(JSON.stringify({ type: 'content_block_stop', index: 2 }))).toThrow('COPILOT_RESPONSE_INVALID');
  });
  it('the transport streams a natural-language turn (stream: true, events split anywhere) and returns the same translated body', async () => {
    const sent: Record<string, unknown>[] = [], texts: string[] = [];
    const transport = createAnthropicTransport('key', async (_url, init) => { sent.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      return streamed(sse(anthropicEvents, true)); }, limits);
    const response = await transport({ body: JSON.stringify({ model: 'claude-test', instructions: 'x', input: [{ role: 'user', content: 'hi' }], max_output_tokens: 100,
      tools: [{ type: 'function', name: 'find_routes', description: 'd', strict: false, parameters: { type: 'object', properties: {} } }], tool_choice: 'auto' }),
    onText: delta => texts.push(delta) });
    expect(sent[0]).toMatchObject({ stream: true });
    expect(texts.join('')).toBe('Let me check the routes.');
    expect(JSON.parse(response.body)).toMatchObject({ usage: { input_tokens: 9_012, input_tokens_details: { cached_tokens: 9_000 } },
      output: [{ type: 'reasoning' }, { type: 'message', content: [{ type: 'output_text', text: 'Let me check the routes.' }] },
        { type: 'function_call', call_id: 'toolu_1', name: 'find_routes', arguments: '{"from":"BASE","to":"ARBITRUM"}' }] });
  });
});

describe('OpenAI: the terminal event carries the response', () => {
  const completed = { id: 'resp_1', status: 'completed', model: 'gpt-test', usage: { input_tokens: 10, output_tokens: 5 },
    output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Hello there' }] }] };
  it('forwards text deltas and returns the completed response; a stream without its terminal event is not an answer', async () => {
    const texts: string[] = [], collector = openAiStreamCollector(delta => texts.push(delta));
    for (const event of [{ type: 'response.created' }, { type: 'response.output_text.delta', delta: 'Hello ' }, { type: 'response.output_text.delta', delta: 'there' },
      { type: 'response.completed', response: completed }]) collector.event(JSON.stringify(event));
    expect(texts.join('')).toBe('Hello there');
    expect(JSON.parse(collector.body())).toEqual(completed);
    expect(() => openAiStreamCollector(() => undefined).body()).toThrow('COPILOT_TIMEOUT');
    const sent: Record<string, unknown>[] = [];
    const transport = createOpenAITransport('key', async (_url, init) => { sent.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      return streamed(sse([{ type: 'response.output_text.delta', delta: 'Hello there' }, { type: 'response.completed', response: completed }])); }, limits);
    const response = await transport({ body: JSON.stringify({ model: 'gpt-test', input: [] }), onText: () => undefined });
    expect(sent[0]).toMatchObject({ stream: true });
    expect(JSON.parse(response.body)).toEqual(completed);
  });
  it('a cancelled request is COPILOT_CANCELLED, never a timeout or an outage', async () => {
    const controller = new AbortController(); controller.abort();
    const transport = createOpenAITransport('key', async (_url, init) => { init?.signal?.throwIfAborted(); return streamed(''); }, limits);
    await expect(transport({ body: '{}', onText: () => undefined, signal: controller.signal })).rejects.toThrow(new CopilotServiceError('COPILOT_CANCELLED'));
  });
});

describe('the agent turn streams what FloFi would show', () => {
  const address = '0x' + 'ab'.repeat(20);
  it('never shows a half-written or invented address or link; the last snapshot is the final reply', async () => {
    const pieces = ['Send it to ', address.slice(0, 20), address.slice(20), ' or see https://evil.example', '/x now.'];
    const completed = { id: 'r', status: 'completed', model: 'm', usage: { input_tokens: 1, output_tokens: 1 },
      output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: pieces.join('') }] }] };
    const events: CopilotAgentStreamEvent[] = [];
    const result = await runCopilotAgent({ version: COPILOT_AGENT_VERSION, messages: [{ role: 'user', text: 'where do I send it?' }] }, {
      settings: { model: 'm', temperature: null, maxOutputTokens: 100, reasoningEffort: null }, now: (() => { let t = 0; return () => (t += 1_000); })(),
      transport: async ({ onText }) => { for (const piece of pieces) onText?.(piece); return { status: 200, body: JSON.stringify(completed) }; },
      onEvent: event => events.push(event) });
    const texts = events.flatMap(event => event.type === 'text' ? [event.text] : []);
    expect(texts.length).toBeGreaterThan(1);
    for (const text of texts) { expect(text).not.toMatch(/0x[0-9a-f]{3,}/i); expect(text).not.toMatch(/https?:/); }
    expect(result).toMatchObject({ ok: true, text: texts.at(-1) });
    expect(texts.at(-1)).toContain('[address]');
  });
});

describe('the browser reads the stream', () => {
  const ndjson = (lines: readonly unknown[]) => new Response(lines.map(line => JSON.stringify(line)).join('\n') + '\n', { status: 200 });
  it('hands display events over and returns the one result; an unusable endpoint asks the caller to fall back; a cut turn is never asked twice', async () => {
    const seen: CopilotAgentStreamEvent[] = [];
    const ok = await streamCopilotAgent({ version: '3' }, undefined, { signal: new AbortController().signal, onEvent: event => seen.push(event),
      fetchImpl: async () => ndjson([{ type: 'progress', step: 'TOOLS', tools: ['get_quote'] }, { type: 'text', text: 'Quote: ' },
        { type: 'result', result: { ok: true, text: 'Quote: 25 USDC', intent: null, lifecycle: null } }]) });
    expect(ok).toEqual({ ok: true, text: 'Quote: 25 USDC', intent: null, lifecycle: null });
    expect(seen).toEqual([{ type: 'progress', step: 'TOOLS', tools: ['get_quote'] }, { type: 'text', text: 'Quote: ' }]);
    expect(await streamCopilotAgent({}, undefined, { signal: new AbortController().signal, onEvent: () => undefined,
      fetchImpl: async () => new Response('', { status: 404 }) })).toBeNull();
    expect(await streamCopilotAgent({}, undefined, { signal: new AbortController().signal, onEvent: () => undefined,
      fetchImpl: async () => ndjson([{ type: 'text', text: 'partial' }]) })).toEqual({ ok: false, code: 'COPILOT_UNAVAILABLE' });
    const stopped = new AbortController(); stopped.abort();
    expect(await streamCopilotAgent({}, undefined, { signal: stopped.signal, onEvent: () => undefined,
      fetchImpl: async () => { throw new DOMException('aborted', 'AbortError'); } })).toEqual({ ok: false, code: 'COPILOT_CANCELLED' });
  });
  it('names only the step really running', () => {
    expect(streamProgressLabel(nextStreamView(null, { type: 'progress', step: 'TOOLS', tools: ['find_routes'] }))).toBe('Checking routes and quotes…');
    expect(streamProgressLabel(nextStreamView(null, { type: 'progress', step: 'WORKFLOW' }))).toBe('Preparing the proposal…');
    // What FloFi does itself is named by the same words, and one with none of its own is FloFi working.
    for (const [tool, label] of [['manage_guardians', 'Reading your Guardians…'], ['show_portfolio_report', 'Reading your portfolio…'], ['propose_automations', 'Preparing the proposal…'], ['manage_recipients', 'Checking with FloFi…'], ['start_guided_flow', 'Checking with FloFi…']] as const)
      expect(streamProgressLabel(nextStreamView(null, { type: 'progress', step: 'TOOLS', tools: [tool] })), tool).toBe(label);
    expect(streamProgressLabel(nextStreamView(null, { type: 'text', text: 'hi' }))).toBeNull();
  });
});
