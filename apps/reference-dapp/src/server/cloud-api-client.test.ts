// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it, vi } from 'vitest';
import { callCloudFlow, cloudApiBaseUrl, CloudDeadlineError, listCloudRuns, previewCloudFlow, readCloudRun } from './cloud-api-client';

const env = { API_BASE_URL: 'https://api.flofi.example', API_AUTH_TOKEN: 'fixture' };
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const noSleep = async () => undefined;

describe('BUILD-CLOUD-001 BFF forwarding client', () => {
  it('BUILD-FLOFI-POST-257-HOTFIX-001: keeps a Router no-route\'s code and its validated provider refusals, dropping anything malformed', async () => {
    const refusals = [{ provider: 'lifi', outcome: 'REFUSED', code: 'LIFI_NO_ROUTE' }, { provider: 'across', outcome: 'UNAVAILABLE', code: 'ROUTER_PROVIDER_UNAVAILABLE' }];
    const answer = (body: unknown) => vi.fn<typeof fetch>().mockResolvedValue(json(200, body));
    expect(await previewCloudFlow('crosschain-router', ['workflow', 'owner'], { env, transport: answer({ ok: false, code: 'ROUTER_NO_EXECUTABLE_ROUTE', refusals }), maxAttempts: 1 }))
      .toEqual({ ok: false, code: 'ROUTER_NO_EXECUTABLE_ROUTE', refusals });
    for (const bad of [[{ provider: 'lifi', outcome: 'REFUSED', code: 'no route: see https://example' }], 'LIFI_NO_ROUTE', Array(9).fill(refusals[0])])
      expect(await previewCloudFlow('crosschain-router', ['workflow', 'owner'], { env, transport: answer({ ok: false, code: 'ROUTER_NO_EXECUTABLE_ROUTE', refusals: bad }), maxAttempts: 1 }))
        .toEqual({ ok: false, code: 'ROUTER_NO_EXECUTABLE_ROUTE' });
    // A forged or faulty body: refusals on another code never reword it, and an outage never shows its HTTP status (flofi-security review).
    expect(await previewCloudFlow('crosschain-router', ['workflow', 'owner'], { env, transport: answer({ ok: false, code: 'SIMULATION_SUBJECT_INVALID', refusals }), maxAttempts: 1 }))
      .toEqual({ ok: false, code: 'SIMULATION_SUBJECT_INVALID' });
    expect(await previewCloudFlow('crosschain-router', ['workflow', 'owner'], { env, maxAttempts: 1,
      transport: answer({ ok: false, code: 'ROUTER_NO_EXECUTABLE_ROUTE', refusals: [{ provider: 'lifi', outcome: 'UNAVAILABLE', code: 'ROUTER_PROVIDER_HTTP_401' }] }) }))
      .toEqual({ ok: false, code: 'ROUTER_NO_EXECUTABLE_ROUTE', refusals: [{ provider: 'lifi', outcome: 'UNAVAILABLE', code: 'ROUTER_PROVIDER_UNAVAILABLE' }] });
  });
  it('fails closed without retry when an older backend rejects the Jupiter QUOTE payload', async () => {
    const transport = vi.fn<typeof fetch>().mockResolvedValue(json(400, { ok: false, code: 'ARGUMENTS_INVALID' }));
    expect(await previewCloudFlow('jupiter-swap', ['workflow', 'quote-subject'], { env, transport, purpose: 'QUOTE', maxAttempts: 1 }))
      .toEqual({ ok: false, code: 'ARGUMENTS_INVALID' });
    expect(transport).toHaveBeenCalledOnce();
  });

  it('a Build quote uses one bounded read-only preview and carries no wallet principal or idempotency authority', async () => {
    const transport = vi.fn<typeof fetch>().mockResolvedValue(json(503, { ok: false, code: 'JUPITER_HTTP_UNAVAILABLE', correlationId: '12345678-abcd-4321-9876-123456789abc' }));
    const result = await previewCloudFlow('jupiter-swap', ['workflow', 'quote-subject'], { env, transport, timeoutMs: 30_000, maxAttempts: 1, purpose: 'QUOTE' });
    expect(result).toEqual({ ok: false, code: 'JUPITER_HTTP_UNAVAILABLE', correlationId: '12345678-abcd-4321-9876-123456789abc' });
    expect(transport).toHaveBeenCalledOnce();
    const [url, init] = transport.mock.calls[0]!;
    expect(String(url)).toBe('https://api.flofi.example/v1/previews/jupiter-swap');
    expect(JSON.parse(String(init?.body))).toEqual({ args: ['workflow', 'quote-subject'], purpose: 'QUOTE' });
    expect(init?.headers).not.toHaveProperty('idempotency-key'); expect(init?.headers).not.toHaveProperty('x-flofi-wallet-principal');
    expect(init?.signal).toBeInstanceOf(AbortSignal);
    // P0 catalog reliability: the API stops 1.5 s before this attempt's own timeout, so the BFF hears a classified CLOUD_PREVIEW_TIMEOUT.
    expect(init?.headers).toMatchObject({ 'x-flofi-deadline-ms': '28500' });
  });
  it('accepts only https (or loopback http) base URLs without credentials', () => {
    expect(cloudApiBaseUrl({})).toBeNull();
    expect(cloudApiBaseUrl({ API_BASE_URL: 'http://127.0.0.1:8080' })?.href).toBe('http://127.0.0.1:8080/');
    const userinfo = new URL('https://user@api.flofi.example');
    userinfo.password = 'fixture';
    for (const bad of ['http://api.flofi.example', userinfo.href, 'not a url', 'https://api.flofi.example/?x=1'])
      expect(() => cloudApiBaseUrl({ API_BASE_URL: bad })).toThrow('CLOUD_API_CONFIGURATION_INVALID');
  });
  it('requires HTTPS and usable service authentication before a hosted BFF forwards an owner request', async () => {
    const transport = vi.fn<typeof fetch>();
    const hosted = { ...env, VERCEL: '1', API_AUTH_TOKEN: 'fixture'.padEnd(32, 'x') };
    expect(cloudApiBaseUrl(hosted)?.href).toBe('https://api.flofi.example/');
    for (const invalid of [{ API_BASE_URL: 'http://127.0.0.1:8080' }, { API_BASE_URL: 'https://localhost' },
      { API_AUTH_TOKEN: '' }, { API_AUTH_TOKEN: 'x'.repeat(31) }, { API_AUTH_TOKEN: hosted.API_AUTH_TOKEN + '\n' }]) {
      expect(await callCloudFlow('robinhood-transfer', 'status', [], { env: { ...hosted, ...invalid }, transport, principal: 'owner-reference' }))
        .toEqual({ ok: false, code: 'CLOUD_API_CONFIGURATION_INVALID' });
    }
    expect(transport).not.toHaveBeenCalled();
  });
  it('forwards the exact contract with bearer token, idempotency key and trace header; retries transport loss with the SAME key', async () => {
    const calls: { url: string; headers: Record<string, string>; body: unknown }[] = [];
    let attempt = 0;
    const transport = (async (url: URL, init: RequestInit) => {
      calls.push({ url: String(url), headers: init.headers as Record<string, string>, body: JSON.parse(String(init.body)) });
      if (attempt++ === 0) throw new TypeError('socket hang up');
      return json(200, { ok: true, value: { id: 'rhx-1' } });
    }) as unknown as typeof fetch;
    expect(await callCloudFlow('robinhood-transfer', 'begin', ['rhx-1', '0xabc', {}], { env, transport, sleep: noSleep })).toEqual({ ok: true, value: { id: 'rhx-1' } });
    expect(calls).toHaveLength(2);
    expect(calls[0]!.url).toBe('https://api.flofi.example/v1/flows/robinhood-transfer/begin');
    expect(calls[0]!.body).toEqual({ args: ['rhx-1', '0xabc', {}] });
    expect(calls[0]!.headers.authorization).toBe(`Bearer ${env.API_AUTH_TOKEN}`);
    expect(calls[0]!.headers['idempotency-key']).toMatch(/^[0-9a-f-]{36}$/);
    expect(calls[1]!.headers['idempotency-key']).toBe(calls[0]!.headers['idempotency-key']);
    expect(calls[0]!.headers.traceparent).toMatch(/^00-[0-9a-f]{32}-[0-9a-f]{16}-01$/);
  });
  it('passes domain failures through, waits on an in-progress duplicate, and fails closed on anything unexpected', async () => {
    const sequence = [json(409, { ok: false, code: 'IDEMPOTENCY_IN_PROGRESS' }), json(200, { ok: false, code: 'TRANSFER_EXISTING_ATTEMPT_OBSERVE_ONLY' })];
    const transport = (async () => sequence.shift()!) as unknown as typeof fetch;
    expect(await callCloudFlow('robinhood-transfer', 'begin', [], { env, transport, sleep: noSleep })).toEqual({ ok: false, code: 'TRANSFER_EXISTING_ATTEMPT_OBSERVE_ONLY' });
    const garbage = (async () => new Response('<html>', { status: 200 })) as unknown as typeof fetch;
    expect(await callCloudFlow('robinhood-transfer', 'status', ['rhx-1'], { env, transport: garbage, sleep: noSleep })).toEqual({ ok: false, code: 'CLOUD_API_UNAVAILABLE' });
    const leaky = (async () => json(500, { ok: false, code: 'Error: stack trace at db.ts' })) as unknown as typeof fetch;
    expect(await callCloudFlow('robinhood-transfer', 'status', ['rhx-1'], { env, transport: leaky, sleep: noSleep })).toEqual({ ok: false, code: 'CLOUD_API_UNAVAILABLE' });
    const statusCalls: Record<string, string>[] = [];
    const read = (async (_url: URL, init: RequestInit) => { statusCalls.push(init.headers as Record<string, string>); return json(200, { ok: true, value: 1 }); }) as unknown as typeof fetch;
    await callCloudFlow('robinhood-transfer', 'status', ['rhx-1'], { env, transport: read, sleep: noSleep });
    expect(statusCalls[0]!['idempotency-key']).toBeUndefined();
    expect(await callCloudFlow('x', 'status', [], { env: {}, sleep: noSleep })).toEqual({ ok: false, code: 'CLOUD_API_NOT_CONFIGURED' });
  });
  it('a caller deadline ends every read with CLOUD_API_DEADLINE_EXCEEDED, never as "not found" and never retried', async () => {
    const ended = AbortSignal.abort(), transport = vi.fn<typeof fetch>();
    const deadline = { ok: false, code: 'CLOUD_API_DEADLINE_EXCEEDED' };
    expect(await readCloudRun('rhx-1', '0xabc', { env, transport, signal: ended })).toEqual(deadline);
    expect(await listCloudRuns('robinhood-transfer', '0xabc', { env, transport, signal: ended })).toEqual(deadline);
    expect(await previewCloudFlow('aave-supply', [], { env, transport, signal: ended, sleep: noSleep })).toEqual(deadline);
    expect(transport).not.toHaveBeenCalled();
    // A transport that reports the caller's deadline (the MCP budget transport) is not retried either.
    const deadlineTransport = vi.fn<typeof fetch>().mockRejectedValue(new CloudDeadlineError());
    expect(await callCloudFlow('robinhood-transfer', 'status', ['rhx-1'], { env, transport: deadlineTransport, sleep: noSleep })).toEqual(deadline);
    expect(await readCloudRun('rhx-1', '0xabc', { env, transport: deadlineTransport })).toEqual(deadline);
    expect(deadlineTransport).toHaveBeenCalledTimes(2);
    // Without a deadline, a lost read is still the plain unavailable answer (unchanged).
    expect(await readCloudRun('rhx-1', '0xabc', { env, transport: vi.fn<typeof fetch>().mockRejectedValue(new TypeError('reset')) })).toEqual({ ok: false, code: 'CLOUD_API_UNAVAILABLE' });
  });
});
