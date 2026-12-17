// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-PRODUCT-FIX-003 (P05): production recorded COPILOT_TIMEOUT on a live agent turn that succeeded when the person sent it again.
 *
 *   - Cause: the provider request was bound by ONE `AbortSignal.timeout(timeoutMs)` (20 s by default) that also covered the streamed body, so a
 *     healthy round still streaming its answer after 20 s was aborted. The bound is now progress: the wait for a response, then the silence
 *     between chunks, under a hard total.
 *   - A round that fails before producing anything (no response in time, provider unreachable) is asked once more while the turn has time.
 *     Provider rounds only read: tools already answered are not run again; nothing visible is repeated; never twice, never after a
 *     cancellation, a refusal or a rate limit.
 * Engineering evidence on recorded-shape streams and a scripted transport; it proves nothing about a real provider's latency.
 */
import { describe, expect, it } from 'vitest';
import { createAnthropicTransport } from './copilot-providers';
import { CopilotServiceError, createOpenAITransport, progressSignal, type CopilotHttpResponse, type CopilotTelemetry, type CopilotTransport } from './copilot-service';
import { runCopilotAgent } from './copilot-agent';
import { COPILOT_AGENT_VERSION, type CopilotAgentRequest } from '../domain/copilot-agent';

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const sse = (events: readonly Record<string, unknown>[]) => events.map(event => `data: ${JSON.stringify(event)}\n\n`);
const anthropicText = (text: string) => [
  { type: 'message_start', message: { id: 'msg_1', type: 'message', role: 'assistant', model: 'claude-test', content: [], stop_reason: null, usage: { input_tokens: 5, output_tokens: 1 } } },
  { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
  ...text.split(' ').map(word => ({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: word + ' ' } })),
  { type: 'content_block_stop', index: 0 },
  { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 9 } },
  { type: 'message_stop' },
];
/** A fetch whose response arrives after `headerMs` and whose chunks arrive every `gapMs` (honouring the request's abort signal). */
const pacedFetch = (chunks: readonly string[], headerMs: number, gapMs: number): typeof fetch => async (_url, init) => {
  const signal = init?.signal ?? undefined;
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(resolve, headerMs);
    signal?.addEventListener('abort', () => { clearTimeout(timer); reject(signal.reason); }, { once: true });
  });
  const encoder = new TextEncoder();
  return new Response(new ReadableStream<Uint8Array>({
    async start(controller) {
      const abort = () => controller.error(signal!.reason);
      signal?.addEventListener('abort', abort, { once: true });
      for (const chunk of chunks) { await sleep(gapMs); if (signal?.aborted) return; controller.enqueue(encoder.encode(chunk)); }
      signal?.removeEventListener('abort', abort);
      controller.close();
    },
  }), { status: 200, headers: { 'content-type': 'text/event-stream' } });
};
const agentBody = JSON.stringify({ model: 'claude-test', instructions: 'Be brief.', input: [{ role: 'user', content: 'hi' }], max_output_tokens: 256 });

describe('P05: a streamed provider answer is bound by progress, not by its length', () => {
  it('a stream that keeps arriving runs past timeoutMs and completes (it was aborted before)', async () => {
    const chunks = sse(anthropicText('one two three four five six seven eight'));
    const transport = createAnthropicTransport('k', pacedFetch(chunks, 10, 25), { timeoutMs: 120, maxResponseBytes: 262_144 });
    const seen: string[] = [], started = Date.now();
    const response = await transport({ body: agentBody, onText: delta => seen.push(delta) });
    expect(Date.now() - started).toBeGreaterThan(120 * 2);
    expect(response.status).toBe(200);
    expect(seen.join('')).toBe('one two three four five six seven eight ');
  });

  it('no response in time, or silence between chunks longer than timeoutMs, is still COPILOT_TIMEOUT', async () => {
    const chunks = sse(anthropicText('one two'));
    await expect(createAnthropicTransport('k', pacedFetch(chunks, 300, 5), { timeoutMs: 80, maxResponseBytes: 262_144 })({ body: agentBody, onText: () => undefined }))
      .rejects.toThrow('COPILOT_TIMEOUT');
    await expect(createAnthropicTransport('k', pacedFetch(chunks, 5, 300), { timeoutMs: 80, maxResponseBytes: 262_144 })({ body: agentBody, onText: () => undefined }))
      .rejects.toThrow('COPILOT_TIMEOUT');
    await expect(createOpenAITransport('k', pacedFetch(['data: {}\n\n'], 5, 300), { timeoutMs: 80, maxResponseBytes: 262_144 })({ body: agentBody, onText: () => undefined }))
      .rejects.toThrow('COPILOT_TIMEOUT');
  });

  it('a caller cancellation is COPILOT_CANCELLED and the hard total still ends a stream that never stops', async () => {
    const controller = new AbortController();
    const pending = createAnthropicTransport('k', pacedFetch(sse(anthropicText('a b c d e f g')), 5, 30), { timeoutMs: 200, maxResponseBytes: 262_144 })(
      { body: agentBody, onText: () => undefined, signal: controller.signal });
    setTimeout(() => controller.abort(), 50);
    await expect(pending).rejects.toThrow('COPILOT_CANCELLED');
    const bound = progressSignal(50, undefined, 100);
    const ticking = setInterval(bound.progress, 10);
    await sleep(60);
    expect(bound.signal.aborted).toBe(false); // progress keeps the idle bound from firing
    await sleep(100);
    clearInterval(ticking); bound.stop();
    expect(bound.signal.aborted).toBe(true);
  });
});

const usage = { input_tokens: 100, output_tokens: 10, output_tokens_details: { reasoning_tokens: 0 } };
const say = (text: string): CopilotHttpResponse => ({ status: 200, body: JSON.stringify({ id: 'resp', status: 'completed', model: 'test-model-1', usage,
  output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text }] }] }) });
const request: CopilotAgentRequest = { version: COPILOT_AGENT_VERSION, messages: [{ role: 'user', text: 'Quero fazer um swap de usdc para Aave na ethereum de1 usdc' }] };
const settings = { model: 'test-model', temperature: null, maxOutputTokens: 4096, reasoningEffort: null };
/** Each step: a failure code (thrown), or an answer (optionally streamed first). */
function flaky(steps: readonly ({ fail: string; text?: string } | { answer: CopilotHttpResponse })[]) {
  let n = 0;
  const transport: CopilotTransport = async ({ onText }) => {
    const step = steps[Math.min(n++, steps.length - 1)]!;
    if ('fail' in step) { if (step.text) onText?.(step.text); throw new CopilotServiceError(step.fail); }
    return step.answer;
  };
  return { transport, calls: () => n };
}

describe('P05: one bounded retry of a provider round that produced nothing', () => {
  it.each(['COPILOT_TIMEOUT', 'COPILOT_UPSTREAM_UNAVAILABLE'])('%s before any output: asked once more, and the turn answers', async code => {
    const f = flaky([{ fail: code }, { answer: say('Certo: 1 USDC por AAVE na Ethereum.') }]), records: CopilotTelemetry[] = [];
    const result = await runCopilotAgent(request, { transport: f.transport, settings, telemetry: record => records.push(record), onEvent: () => undefined });
    expect(result).toMatchObject({ ok: true, text: 'Certo: 1 USDC por AAVE na Ethereum.' });
    expect(f.calls()).toBe(2);
    expect(records.at(-1)).toMatchObject({ outcome: 'OK', providerRetries: 1 });
  });

  it('never more than once, never after visible text, a rate limit, a refusal or a cancellation', async () => {
    const twice = flaky([{ fail: 'COPILOT_TIMEOUT' }, { fail: 'COPILOT_TIMEOUT' }, { answer: say('late') }]);
    expect(await runCopilotAgent(request, { transport: twice.transport, settings })).toMatchObject({ ok: false, code: 'COPILOT_TIMEOUT' });
    expect(twice.calls()).toBe(2);
    const shown = flaky([{ fail: 'COPILOT_TIMEOUT', text: 'Vou preparar ' }, { answer: say('again') }]);
    await runCopilotAgent(request, { transport: shown.transport, settings, onEvent: () => undefined });
    expect(shown.calls()).toBe(1);
    for (const code of ['COPILOT_UPSTREAM_RATE_LIMITED', 'COPILOT_UPSTREAM_REJECTED', 'COPILOT_UPSTREAM_BILLING', 'COPILOT_CANCELLED']) {
      const refused = flaky([{ fail: code }, { answer: say('no') }]);
      expect((await runCopilotAgent(request, { transport: refused.transport, settings })).ok).toBe(false);
      expect(refused.calls()).toBe(1);
    }
    const controller = new AbortController(); controller.abort();
    const cancelled = flaky([{ fail: 'COPILOT_TIMEOUT' }, { answer: say('no') }]);
    await runCopilotAgent(request, { transport: cancelled.transport, settings, signal: controller.signal });
    expect(cancelled.calls()).toBe(1);
  });

  it('not when the turn has too little time left for another round', async () => {
    let clock = 0;
    const slow: CopilotTransport = async () => { clock += 90_000; throw new CopilotServiceError('COPILOT_TIMEOUT'); };
    let n = 0;
    const counted: CopilotTransport = async input => { n += 1; return slow(input); };
    expect(await runCopilotAgent(request, { transport: counted, settings, now: () => clock })).toMatchObject({ ok: false, code: 'COPILOT_TIMEOUT' });
    expect(n).toBe(1);
  });
});
