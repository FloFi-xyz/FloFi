// SPDX-License-Identifier: AGPL-3.0-only
/**
 * Build 008 (PR #276 residual finding 4): HTTP transport failures of the Jupiter Perps API port and what the compiler makes of them. `fetch` is a
 * test double (nothing reaches a network); the replayed transcripts are the recorded PUBLIC_READ_ONLY captures. Every failure is said as itself,
 * a read or a build is asked at most twice, and the execute call is sent once whatever happens.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { JUPITER_PERPS_MAINNET as P } from '@defi-workflow-engine/action-registry';
import { JupiterPerpsRefusal, readJupiterPerpsPositions, simulateJupiterPerps, type JupiterPerpsHttp } from '@defi-workflow-engine/reference-compiler';
import { perpsReplay, perpsScenario, perpsTestWallet, perpsWorkflow } from '../../../../packages/reference-compiler/test/jupiter-perps-replay';
import { createJupiterPerpsHttp } from './jupiter-perps-http';
import { jupiterPerpsRefusal } from '../domain/jupiter-perps-presentation';

const BASE = 'https://perps.invalid/v2', owner = perpsTestWallet().owner;
const read = { method: 'GET' as const, path: P.endpoints.positions, query: { walletAddress: owner } };
const execute = { method: 'POST' as const, path: P.endpoints.execute, body: { action: 'increase-position', serializedTxBase64: 'AAAA' } };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
/** `fetch` answering each call in turn (a function throws or answers), recording the calls. */
function stubFetch(...answers: ((init: RequestInit) => Response | Promise<Response>)[]) {
  const calls: string[] = [];
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => { calls.push(`${init.method} ${url}`); const next = answers.shift(); if (!next) throw new Error('UNEXPECTED_CALL'); return next(init); });
  return calls;
}
const networkDown = () => { throw new TypeError('fetch failed'); };
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); vi.unstubAllEnvs(); });

describe('transport: timeouts, rate limits, provider errors, malformed and oversized answers', () => {
  it('a read that times out twice is JUPITER_PERPS_API_TIMEOUT; the execute call times out once and is never repeated', async () => {
    vi.spyOn(AbortSignal, 'timeout').mockImplementation(() => AbortSignal.abort(new DOMException('timed out', 'TimeoutError')));
    let calls = stubFetch(networkDown, networkDown);
    await expect(createJupiterPerpsHttp(BASE)(read)).rejects.toThrow('JUPITER_PERPS_API_TIMEOUT');
    expect(calls).toHaveLength(2);
    calls = stubFetch(networkDown, networkDown);
    await expect(createJupiterPerpsHttp(BASE)(execute)).rejects.toThrow('JUPITER_PERPS_API_TIMEOUT');
    expect(calls).toEqual([`POST ${BASE}/transaction/execute`]);
  });
  it('a network failure is retried once for a read (then answered) and never for the execute call', async () => {
    let calls = stubFetch(networkDown, () => json({ dataList: [] }));
    await expect(createJupiterPerpsHttp(BASE)(read)).resolves.toEqual({ status: 200, body: { dataList: [] } });
    expect(calls).toHaveLength(2);
    calls = stubFetch(networkDown, networkDown);
    await expect(createJupiterPerpsHttp(BASE)(read)).rejects.toThrow('JUPITER_PERPS_API_UNAVAILABLE');
    expect(calls).toHaveLength(2);
    calls = stubFetch(networkDown);
    await expect(createJupiterPerpsHttp(BASE)(execute)).rejects.toThrow('JUPITER_PERPS_API_UNAVAILABLE');
    expect(calls).toHaveLength(1);
  });
  it.each([429, 502, 503, 504])('a transient %i is asked once more for a read (the second answer is returned as is), never for execute', async status => {
    let calls = stubFetch(() => json({ error: 'busy' }, status), () => json({ dataList: [] }));
    await expect(createJupiterPerpsHttp(BASE)(read)).resolves.toEqual({ status: 200, body: { dataList: [] } });
    expect(calls).toHaveLength(2);
    calls = stubFetch(() => json({ error: 'busy' }, status), () => json({ error: 'busy' }, status));
    await expect(createJupiterPerpsHttp(BASE)(read)).resolves.toEqual({ status, body: { error: 'busy' } });
    expect(calls).toHaveLength(2);
    calls = stubFetch(() => json({ error: 'busy' }, status));
    await expect(createJupiterPerpsHttp(BASE)(execute)).resolves.toEqual({ status, body: { error: 'busy' } });
    expect(calls).toHaveLength(1);
  });
  it('hands back a malformed body as null, and refuses an answer above 1 MiB without buffering it', async () => {
    stubFetch(() => new Response('<html>gateway</html>', { status: 200 }));
    await expect(createJupiterPerpsHttp(BASE)(read)).resolves.toEqual({ status: 200, body: null });
    stubFetch(() => new Response('x'.repeat(1_048_577), { status: 200 }));
    await expect(createJupiterPerpsHttp(BASE)(read)).rejects.toThrow('JUPITER_PERPS_API_RESPONSE_TOO_LARGE');
  });
});

describe('compiler: each failure is said as itself, and nothing is prepared on it', () => {
  const answering = (answer: Awaited<ReturnType<JupiterPerpsHttp>> | Error): JupiterPerpsHttp => async () => { if (answer instanceof Error) throw answer; return answer; };
  const positions = (http: JupiterPerpsHttp) => readJupiterPerpsPositions(http, owner, '2026-12-08T12:00:00.000Z');
  it('a timeout, a rate limit, a provider error or an unavailable endpoint is "did not answer"; a malformed answer is "could not verify"', async () => {
    for (const http of [answering(new Error('JUPITER_PERPS_API_TIMEOUT')), answering({ status: 429, body: null }), answering({ status: 500, body: { error: 'x' } }),
      answering({ status: 503, body: null }), answering({ status: 404, body: null })]) {
      const error = await positions(http).catch((cause: Error) => cause);
      expect((error as Error).message).toBe('JUPITER_PERPS_API_UNAVAILABLE');
      expect(jupiterPerpsRefusal((error as Error).message)).toBe('Jupiter Perps did not answer, so nothing was prepared, signed or sent. Try again shortly.');
    }
    for (const http of [answering({ status: 200, body: null }), answering({ status: 200, body: ['not', 'an', 'object'] })]) {
      const error = await positions(http).catch((cause: Error) => cause);
      expect((error as Error).message).toBe('JUPITER_PERPS_API_RESPONSE_INVALID');
      expect(jupiterPerpsRefusal((error as Error).message)).toBe('Jupiter Perps returned an answer FloFi could not verify, so nothing was prepared, signed or sent.');
    }
    // A request the API refuses with its own code stays the protocol's refusal (never "unavailable").
    await expect(positions(answering({ status: 400, body: { code: 'collateral_size_below_minimum', message: 'min 10' } }))).rejects.toBeInstanceOf(JupiterPerpsRefusal);
  });
  it.each([404, 503])('Simulate stops when the build endpoint answers %i: no transaction is inspected, simulated or shown', async status => {
    const s = perpsScenario('open-short-sol'), r = perpsReplay(s.simulate);
    const http: JupiterPerpsHttp = request => request.path === P.endpoints.increase ? Promise.resolve({ status, body: null }) : r.http(request);
    await expect(simulateJupiterPerps({ workflow: perpsWorkflow(s.fields), owner: s.owner, rpc: r.rpc, http, now: s.now })).rejects.toThrow('JUPITER_PERPS_API_UNAVAILABLE');
    expect(r.log).not.toContain('simulateTransaction');
  });
});
