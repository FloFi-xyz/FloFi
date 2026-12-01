// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-SECURITY-HARDENING-001: the interpreters consult the distributed admission after validation and before the first provider call.
 * A refusal (or a throwing gate) returns without contacting the provider; an admitted request releases its admission exactly once with the
 * provider calls and tokens it used, including when the provider fails. A live channel turn without a subject or without an admission is
 * refused. Fake transports only.
 */
import { describe, expect, it, vi } from 'vitest';
import { channelInterpreter } from '../channels/core/interpreter';
import { copilotCallTokens, CopilotServiceError, createCopilotLimiter, createOpenAITransport, interpretCopilot, interpretCopilotV2, type CopilotHttpResponse } from './copilot-service';
import { createAnthropicTransport } from './copilot-providers';
import { UNREPORTED_CALL_TOKENS, type CopilotAdmissionDecision } from './copilot-admission';
import { failureText } from '../domain/copilot-conversation';

const settings = { model: 'test-model', temperature: 0, maxOutputTokens: 512, reasoningEffort: null };
const V2 = { version: '2', messages: [{ role: 'user', text: 'Swap 1 USDC to WETH on Base' }] };
const V1 = { messages: [{ role: 'user', text: 'Swap 1 USDC to WETH on Base' }] };
const answer = (usage: Record<string, number> | null): CopilotHttpResponse => ({ status: 200, body: JSON.stringify({ status: 'completed', model: 'test-model',
  ...usage ? { usage } : {}, output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '{"kind":"UNSUPPORTED"}' }] }] }) });

describe('BUILD-FLOFI-SECURITY-HARDENING-001 admission inside the interpreters', () => {
  it('a refusal or a failing gate reaches no provider (V2 and V1); a daily refusal carries no "seconds" hint', async () => {
    const transport = vi.fn(async () => answer(null));
    const refusals: CopilotAdmissionDecision[] = [{ ok: false, code: 'COPILOT_RATE_LIMITED', retryAfterSeconds: 9 }, { ok: false, code: 'COPILOT_DAILY_LIMIT', retryAfterSeconds: 40_000 }];
    expect(await interpretCopilotV2(V2, { transport, settings, mode: 'live', admission: async () => refusals[0]! }))
      .toEqual({ ok: false, code: 'COPILOT_RATE_LIMITED', retryAfterSeconds: 9 });
    expect(await interpretCopilotV2(V2, { transport, settings, mode: 'live', admission: async () => refusals[1]! })).toEqual({ ok: false, code: 'COPILOT_DAILY_LIMIT' });
    expect(await interpretCopilotV2(V2, { transport, settings, mode: 'live', admission: async () => { throw new Error('database down'); } }))
      .toEqual({ ok: false, code: 'COPILOT_ADMISSION_UNAVAILABLE' });
    expect(await interpretCopilot(V1, { transport, model: 'test-model', temperature: 0, admission: async () => refusals[1]! })).toEqual({ ok: false, code: 'COPILOT_DAILY_LIMIT' });
    // Invalid input is refused before admission is even consulted.
    const gate = vi.fn(async (): Promise<CopilotAdmissionDecision> => refusals[0]!);
    expect(await interpretCopilotV2({ version: '2', messages: [] }, { transport, settings, mode: 'live', admission: gate })).toEqual({ ok: false, code: 'COPILOT_INPUT_INVALID' });
    expect(gate).not.toHaveBeenCalled();
    expect(transport).not.toHaveBeenCalled();
  });

  it('releases once with the measured provider calls and tokens, also when the provider fails', async () => {
    const release = vi.fn(async () => undefined), admission = async (): Promise<CopilotAdmissionDecision> => ({ ok: true, release });
    await interpretCopilotV2(V2, { transport: async () => answer({ input_tokens: 900, output_tokens: 100 }), settings, mode: 'live', admission });
    expect(release).toHaveBeenLastCalledWith({ providerCalls: 1, tokens: 1_000 });
    // Timeouts and failures without usage leave the provider charge unknown.
    await interpretCopilotV2(V2, { transport: async () => { throw new CopilotServiceError('COPILOT_TIMEOUT'); }, settings, mode: 'live', admission });
    expect(release).toHaveBeenLastCalledWith({ providerCalls: 1, tokens: UNREPORTED_CALL_TOKENS });
    await interpretCopilotV2(V2, { transport: async () => { throw new CopilotServiceError('COPILOT_UPSTREAM_UNAVAILABLE'); }, settings, mode: 'live', admission });
    expect(release).toHaveBeenLastCalledWith({ providerCalls: 1, tokens: UNREPORTED_CALL_TOKENS });
    await interpretCopilotV2(V2, { transport: async () => ({ status: 429, body: '{}', retryAfter: '3' }), settings, mode: 'live', admission });
    expect(release).toHaveBeenLastCalledWith({ providerCalls: 1, tokens: UNREPORTED_CALL_TOKENS });
    await interpretCopilot(V1, { transport: async () => answer({ input_tokens: 10, output_tokens: 5 }), model: 'test-model', temperature: 0, admission });
    expect(release).toHaveBeenLastCalledWith({ providerCalls: 1, tokens: 15 });
    expect(release).toHaveBeenCalledTimes(5);
    expect(copilotCallTokens(answer(null))).toBe(UNREPORTED_CALL_TOKENS);
    expect(copilotCallTokens({ status: 500, body: 'upstream' })).toBe(UNREPORTED_CALL_TOKENS);
  });

  it('estimates unknown Anthropic usage and counts reported input without cache fields', async () => {
    const release = vi.fn(async () => undefined), admission = async (): Promise<CopilotAdmissionDecision> => ({ ok: true, release });
    const claude = { model: 'claude-sonnet-5-5', temperature: null, maxOutputTokens: 4096, reasoningEffort: 'medium' as const };
    let sent = 0;
    for (const status of [529, 400, 500]) {
      const fetchImpl = (async () => { sent += 1; return new Response(JSON.stringify({ type: 'error', error: { type: 'overloaded_error', message: 'x' } }), { status }); }) as typeof fetch;
      await interpretCopilotV2(V2, { transport: createAnthropicTransport('test-key', fetchImpl), settings: claude, mode: 'live', admission });
      expect(release).toHaveBeenLastCalledWith({ providerCalls: 1, tokens: UNREPORTED_CALL_TOKENS });
    }
    expect(sent).toBe(3); // each request reached the (fake) provider, which refused it
    const answered = (async () => { sent += 1; return new Response(JSON.stringify({ id: 'msg_1', type: 'message', role: 'assistant', model: 'claude-sonnet-5-5',
      stop_reason: 'end_turn', content: [{ type: 'text', text: JSON.stringify({ version: '2', language: 'EN', kind: 'UNSUPPORTED', reason: 'Not available in this test.' }) }],
      usage: { input_tokens: 900, output_tokens: 60 } }), { status: 200, headers: { 'content-type': 'application/json' } }); }) as typeof fetch;
    await interpretCopilotV2(V2, { transport: createAnthropicTransport('test-key', answered), settings: claude, mode: 'live', admission });
    expect(sent).toBe(4);
    expect(release).toHaveBeenLastCalledWith({ providerCalls: 1, tokens: 960 }); // no cache fields: input and output still counted
  });

  it('a paid transport without an admission is refused at run time, and a refused admission returns its process window slot', async () => {
    const fetchSpy = vi.fn(async () => { throw new Error('no network in this test'); }) as unknown as typeof fetch;
    expect(await interpretCopilotV2(V2, { transport: createOpenAITransport('test-key', fetchSpy), settings, mode: 'live' })).toEqual({ ok: false, code: 'COPILOT_ADMISSION_UNAVAILABLE' });
    expect(await interpretCopilot(V1, { transport: createAnthropicTransport('test-key', fetchSpy), model: 'm', temperature: 0 })).toEqual({ ok: false, code: 'COPILOT_ADMISSION_UNAVAILABLE' });
    expect(fetchSpy).not.toHaveBeenCalled();
    const limiter = createCopilotLimiter({ windowMs: 60_000, maxConcurrent: 1, maxPerWindow: 1 });
    const refused = async (): Promise<CopilotAdmissionDecision> => ({ ok: false, code: 'COPILOT_DAILY_LIMIT' });
    for (let i = 0; i < 3; i += 1) expect(await interpretCopilotV2(V2, { transport: async () => answer(null), settings, mode: 'live', limiter, admission: refused }))
      .toEqual({ ok: false, code: 'COPILOT_DAILY_LIMIT' }); // never COPILOT_BUSY: refused requests did not use the instance's window
  });

  it('a live channel turn needs a subject and an admission from its entry point', async () => {
    const env = { FLOFI_COPILOT: 'live', OPENAI_API_KEY: 'test-key-not-real', OPENAI_COPILOT_MODEL: 'test-model', FLOFI_COPILOT_TOOLS: 'off' };
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => { throw new Error('no network in this test'); });
    const live = async () => ({ ok: true as const, provider: 'OPENAI' as const, apiKey: 'test-key', settings: { ...settings, timeoutMs: 5_000 } });
    try {
      const unwired = channelInterpreter(env, { enabled: true, live, toolkit: null })!;
      expect(await unwired(V2 as never, { subject: 'channel:c1' })).toEqual({ ok: false, code: 'COPILOT_ADMISSION_UNAVAILABLE' });
      const subjects: string[] = [];
      const wired = channelInterpreter(env, { enabled: true, live, toolkit: null,
        admission: subject => async () => { subjects.push(subject); return { ok: false, code: 'COPILOT_BUSY', retryAfterSeconds: 15 }; } })!;
      expect(await wired(V2 as never)).toEqual({ ok: false, code: 'COPILOT_ADMISSION_UNAVAILABLE' });
      expect(await wired(V2 as never, { subject: 'channel:c1' })).toEqual({ ok: false, code: 'COPILOT_BUSY', retryAfterSeconds: 15 });
      expect(subjects).toEqual(['channel:c1']);
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally { fetchSpy.mockRestore(); }
  });

  it('every admission refusal has its own EN and PT message', () => {
    for (const code of ['COPILOT_SIGN_IN_REQUIRED', 'COPILOT_RATE_LIMITED', 'COPILOT_DAILY_LIMIT', 'COPILOT_CAPACITY_EXHAUSTED', 'COPILOT_ADMISSION_UNAVAILABLE'] as const) {
      for (const language of ['EN', 'PT'] as const) expect(failureText(code, language)).not.toBe(failureText('COPILOT_SOMETHING_UNKNOWN', language));
    }
    expect(failureText('COPILOT_SIGN_IN_REQUIRED', 'PT')).toContain('carteira verificada');
    expect(failureText('COPILOT_RATE_LIMITED', 'EN', 9)).toContain('Try again in about 9 s.');
  });
});
