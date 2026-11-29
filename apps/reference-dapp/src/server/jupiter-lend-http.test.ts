// SPDX-License-Identifier: AGPL-3.0-only
/** Every transport below is an in-process test double; api.jup.ag is never contacted. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createJupiterLendHttp, JUPITER_LEND_API_PATHS } from './jupiter-lend-http';

const BASE = 'https://lend.invalid/lend/v1', PATH = '/borrow/operate-instructions', BODY = { vaultId: 1, positionId: 0, signer: 'owner', colAmount: '1', debtAmount: '0' };
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers(); });

describe('BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001 Jupiter Lend API port', () => {
  it('POSTs the operate builder request as JSON with the existing API key, and only that path', async () => {
    const fetcher = vi.fn(async () => Response.json({ nftId: 1, instructions: [], addressLookupTableAddresses: [] }));
    vi.stubGlobal('fetch', fetcher);
    expect(JUPITER_LEND_API_PATHS).toEqual(['/borrow/operate-instructions']);
    expect(await createJupiterLendHttp(BASE, 'fixture-key')(PATH, BODY)).toEqual({ nftId: 1, instructions: [], addressLookupTableAddresses: [] });
    const [url, init] = fetcher.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(BASE + PATH);
    expect(init).toMatchObject({ method: 'POST', cache: 'no-store', redirect: 'error', headers: { 'content-type': 'application/json', 'x-api-key': 'fixture-key' } });
    expect(JSON.parse(String(init.body))).toEqual(BODY);
    await createJupiterLendHttp(BASE, undefined)(PATH, BODY);
    expect((fetcher.mock.calls[1] as unknown as [string, RequestInit])[1].headers).toEqual({ 'content-type': 'application/json' });
    for (const path of ['/earn/deposit', '/borrow/operate-instructions/', '/borrow/operate-instructions?x=1', '../swap/v2/build', '']) {
      await expect(createJupiterLendHttp(BASE, 'fixture-key')(path, BODY)).rejects.toThrow('JUPITER_LEND_API_PATH_DENIED');
    }
    await expect(createJupiterLendHttp(BASE, undefined)(PATH, [] as never)).rejects.toThrow('JUPITER_LEND_API_REQUEST_INVALID');
    await expect(createJupiterLendHttp(BASE, undefined)(PATH, { blob: 'x'.repeat(5_000) })).rejects.toThrow('JUPITER_LEND_API_REQUEST_INVALID');
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('maps provider answers to closed codes: refusal, rate limit, unavailable, oversized and malformed answers', async () => {
    const answer = (response: () => Response) => { vi.stubGlobal('fetch', vi.fn(async () => response())); return createJupiterLendHttp(BASE, undefined)(PATH, BODY); };
    await expect(answer(() => new Response('{"error":"Position not found"}', { status: 400 }))).rejects.toThrow('JUPITER_LEND_API_REFUSED');
    await expect(answer(() => new Response('nope', { status: 404 }))).rejects.toThrow('JUPITER_LEND_API_REFUSED');
    await expect(answer(() => new Response(null, { status: 429, headers: { 'retry-after': '30' } }))).rejects.toThrow('JUPITER_LEND_API_RATE_LIMITED');
    await expect(answer(() => new Response(null, { status: 500 }))).rejects.toThrow('JUPITER_LEND_API_UNAVAILABLE');
    await expect(answer(() => new Response('x'.repeat(1_048_577)))).rejects.toThrow('JUPITER_LEND_API_RESPONSE_TOO_LARGE');
    await expect(answer(() => new Response('<html>'))).rejects.toThrow('JUPITER_LEND_API_RESPONSE_INVALID');
  });

  it('enforces the 1 MiB cap while reading: a larger declared length is refused unread; an undeclared stream stops (cancelled) past the cap', async () => {
    let pulled = 0, cancelled = 0;
    const endless = () => new ReadableStream<Uint8Array>({
      pull(controller) { pulled += 1; controller.enqueue(new Uint8Array(65_536).fill(0x20)); },
      cancel() { cancelled += 1; } });
    const declared = vi.fn(async () => new Response(endless(), { headers: { 'content-length': '1048577' } }));
    vi.stubGlobal('fetch', declared);
    await expect(createJupiterLendHttp(BASE, undefined)(PATH, BODY)).rejects.toThrow('JUPITER_LEND_API_RESPONSE_TOO_LARGE');
    expect(declared).toHaveBeenCalledTimes(1);
    expect(pulled).toBeLessThanOrEqual(1); expect(cancelled).toBe(1);
    // No length declared (or a smaller lie): the running byte count stops the stream right after the cap; never retried, never read further.
    pulled = 0; cancelled = 0;
    for (const headers of [{}, { 'content-length': '10' }]) {
      const stream = vi.fn(async () => new Response(endless(), { headers }));
      vi.stubGlobal('fetch', stream);
      await expect(createJupiterLendHttp(BASE, undefined)(PATH, BODY)).rejects.toThrow('JUPITER_LEND_API_RESPONSE_TOO_LARGE');
      expect(stream).toHaveBeenCalledTimes(1);
    }
    expect(pulled).toBeLessThanOrEqual(2 * (Math.ceil(1_048_576 / 65_536) + 3)); expect(cancelled).toBe(2);
    // Exactly at the cap is still read.
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ pad: 'x'.repeat(1_048_576 - 10) }))));
    await expect(createJupiterLendHttp(BASE, undefined)(PATH, BODY)).resolves.toMatchObject({ pad: expect.any(String) });
  });

  it('retries once on a short Retry-After and gives up after the second temporary failure', async () => {
    vi.useFakeTimers();
    const once = vi.fn().mockResolvedValueOnce(new Response(null, { status: 429, headers: { 'retry-after': '1' } })).mockResolvedValueOnce(Response.json({ ok: 1 }));
    vi.stubGlobal('fetch', once);
    const result = createJupiterLendHttp(BASE, undefined)(PATH, BODY);
    await vi.advanceTimersByTimeAsync(1_300);
    await expect(result).resolves.toEqual({ ok: 1 });
    expect(once).toHaveBeenCalledTimes(2);
    const failing = vi.fn(async () => new Response(null, { status: 503 }));
    vi.stubGlobal('fetch', failing);
    const refused = expect(createJupiterLendHttp(BASE, undefined)(PATH, BODY)).rejects.toThrow('JUPITER_LEND_API_UNAVAILABLE');
    await vi.advanceTimersByTimeAsync(1_000);
    await refused;
    expect(failing).toHaveBeenCalledTimes(2);
  });

  it('reports a timeout after the bounded attempts and stops when its caller cancels', async () => {
    vi.useFakeTimers();
    vi.spyOn(AbortSignal, 'timeout').mockImplementation(ms => { const controller = new AbortController(); setTimeout(() => controller.abort(), ms); return controller.signal; });
    const hanging = vi.fn((_url: string, { signal }: { signal: AbortSignal }) => new Promise((_resolve, reject) =>
      signal.addEventListener('abort', () => reject(signal.reason), { once: true })));
    vi.stubGlobal('fetch', hanging);
    const result = expect(createJupiterLendHttp(BASE, undefined)(PATH, BODY)).rejects.toThrow('JUPITER_LEND_API_TIMEOUT');
    await vi.advanceTimersByTimeAsync(8_000 + 800 + 8_000);
    await result;
    expect(hanging).toHaveBeenCalledTimes(2);
    vi.useRealTimers();
    const caller = new AbortController();
    const cancelled = expect(createJupiterLendHttp(BASE, undefined, caller.signal)(PATH, BODY)).rejects.toThrow('JUPITER_LEND_API_CANCELLED');
    caller.abort();
    await cancelled;
  });
});
