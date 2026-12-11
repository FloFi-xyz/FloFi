// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-AGENTIC-PERFORMANCE-001: the streamed agent turn endpoint's own boundary (same origin, Flight access, bounded body, one result,
 * cancellation). The turn itself is replaced by a scripted one: nothing here calls a model.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const access = vi.hoisted(() => ({ refuse: null as string | null }));
const turn = vi.hoisted(() => ({ signal: null as AbortSignal | null, deadlineMs: null as number | null, hold: false }));
vi.mock('../../../../server/flight-access', () => ({
  requireFlightAccess: async () => { if (access.refuse) throw new Error(access.refuse); return null; },
}));
vi.mock('../../../../server/copilot-web', () => ({
  webAgentTurn: async (_request: unknown, _options: unknown, stream: { onEvent: (event: unknown) => void; signal: AbortSignal; deadlineMs: number }) => {
    turn.signal = stream.signal; turn.deadlineMs = stream.deadlineMs;
    stream.onEvent({ type: 'progress', step: 'TOOLS', tools: ['get_quote'] });
    stream.onEvent({ type: 'text', text: 'About 25 USDC.' });
    if (turn.hold) await new Promise(resolve => stream.signal.addEventListener('abort', resolve, { once: true }));
    return stream.signal.aborted ? { ok: false, code: 'COPILOT_CANCELLED' } : { ok: true, text: 'About 25 USDC.', intent: null, lifecycle: null };
  },
}));
const { POST } = await import('./route');

const url = 'https://flofi.test/api/copilot/agent';
const post = (body: BodyInit | null, headers: Record<string, string> = {}) =>
  POST(new Request(url, { method: 'POST', body, headers: { 'sec-fetch-site': 'same-origin', 'content-type': 'application/json', ...headers }, ...body instanceof ReadableStream ? { duplex: 'half' } as RequestInit : {} }));
const lines = async (response: Response) => (await response.text()).trim().split('\n').map(line => JSON.parse(line) as Record<string, unknown>);

beforeEach(() => { access.refuse = null; turn.signal = null; turn.deadlineMs = null; turn.hold = false; });
describe('/api/copilot/agent', () => {
  it('refuses another site, a closed beta session, an oversized or unreadable body, before any turn runs', async () => {
    expect((await post('{}', { 'sec-fetch-site': 'cross-site' })).status).toBe(403);
    access.refuse = 'BETA_SIGN_IN_REQUIRED';
    const closed = await post('{}');
    expect(closed.status).toBe(403);
    expect(await closed.json()).toEqual({ ok: false, code: 'BETA_SIGN_IN_REQUIRED' });
    access.refuse = null;
    expect((await post('x'.repeat(600_000))).status).toBe(413);
    // A body without a length is read with a byte count and refused past the bound.
    const chunked = new ReadableStream<Uint8Array>({ start(controller) { for (let i = 0; i < 70; i++) controller.enqueue(new Uint8Array(10_000)); controller.close(); } });
    expect((await post(chunked)).status).toBe(413);
    expect((await post('not json')).status).toBe(400);
    expect((await post('[1]')).status).toBe(400);
    expect(turn.signal).toBeNull();
  });
  it('streams the display events, then exactly one result, under a deadline below the route maximum', async () => {
    const response = await post(JSON.stringify({ request: { version: '3' } }));
    expect(response.headers.get('content-type')).toContain('application/x-ndjson');
    expect(await lines(response)).toEqual([{ type: 'progress', step: 'TOOLS', tools: ['get_quote'] }, { type: 'text', text: 'About 25 USDC.' },
      { type: 'result', result: { ok: true, text: 'About 25 USDC.', intent: null, lifecycle: null } }]);
    expect(turn.deadlineMs).toBeLessThan(120_000);
  });
  it('closing the stream cancels the turn', async () => {
    turn.hold = true;
    const response = await post(JSON.stringify({ request: { version: '3' } }));
    const reader = response.body!.getReader();
    await reader.read();
    await reader.cancel();
    await vi.waitFor(() => expect(turn.signal?.aborted).toBe(true));
  });
});
