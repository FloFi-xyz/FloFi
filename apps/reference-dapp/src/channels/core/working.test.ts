// SPDX-License-Identifier: AGPL-3.0-only
/** BUILD-FLOFI-AGENTIC-PERFORMANCE-001: the provider's own "working" signal while the model answers (Telegram's typing action). No network. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { showWorking, WORKING_REFRESH_MS } from './service.ts';
import { createTelegramAdapter } from '../telegram/adapter.ts';
import type { ChannelAdapter } from './types.ts';

afterEach(() => { vi.useRealTimers(); });
describe('the working signal', () => {
  it('starts at once, is refreshed before Telegram lets it fade, stops with the answer, and never fails a turn', async () => {
    vi.useFakeTimers();
    const calls: string[] = [];
    const api = vi.fn(async (method: string, params: Record<string, unknown>) => { calls.push(`${method}:${String(params.chat_id)}:${String(params.action)}`);
      return { kind: 'ANSWER' as const, status: 200, body: '{"ok":true,"result":true}', retryAfter: null }; });
    const adapter = createTelegramAdapter('1', api as never);
    const stop = showWorking(adapter, { kind: 'telegram', value: '42' });
    expect(calls).toEqual(['sendChatAction:42:typing']);
    await vi.advanceTimersByTimeAsync(WORKING_REFRESH_MS * 2);
    expect(calls).toHaveLength(3);
    stop();
    await vi.advanceTimersByTimeAsync(WORKING_REFRESH_MS * 3);
    expect(calls).toHaveLength(3);
    const failing = { ...adapter, working: async () => { throw new Error('PROVIDER_UNAVAILABLE'); } } as ChannelAdapter;
    expect(() => showWorking(failing, { kind: 'telegram', value: '42' })()).not.toThrow();
    const { working: _working, ...silent } = adapter;
    void _working;
    expect(() => showWorking(silent, { kind: 'telegram', value: '42' })()).not.toThrow();
  });
});
