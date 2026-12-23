// SPDX-License-Identifier: AGPL-3.0-only
import { afterEach, describe, expect, it, vi } from 'vitest';
import { automationSnapshot, conditionMarkets, previewCondition } from './automation-reads';

const owner = { namespace: 'eip155' as const, address: '0x' + 'a'.repeat(40) };
const answer = (value: unknown, status = 200) => new Response(JSON.stringify(status === 200 ? { ok: true, value } : value), { status });
afterEach(() => vi.unstubAllGlobals());

describe('automationSnapshot', () => {
  it('joins concurrent readers of the same owner and scope; the owner travels in a header, never in the URL', async () => {
    let release!: (r: Response) => void;
    const fetch = vi.fn(() => new Promise<Response>(resolve => { release = resolve; }));
    vi.stubGlobal('fetch', fetch);
    const a = automationSnapshot(owner), b = automationSnapshot(owner);
    expect(fetch).toHaveBeenCalledOnce();
    expect(fetch).toHaveBeenCalledWith('/api/automations/overview', expect.objectContaining({ method: 'GET', headers: { 'x-flofi-account': owner.address } }));
    release(answer({ availability: { enabled: true, code: null }, overview: null }));
    expect(await a).toBe(await b);
  });
  it('a session-scoped read is abortable and never joins a shared read for the same address', async () => {
    const pending: ((r: Response) => void)[] = [];
    const fetch = vi.fn(() => new Promise<Response>(resolve => { pending.push(resolve); }));
    vi.stubGlobal('fetch', fetch);
    const before = automationSnapshot(owner, 'overview');
    const controller = new AbortController();
    const fresh = automationSnapshot(owner, 'overview', controller.signal);
    expect(fetch).toHaveBeenCalledTimes(2);
    pending[0]!(answer({ availability: null, overview: { ok: true, value: 'old' } }));
    pending[1]!(answer({ availability: null, overview: { ok: true, value: 'new' } }));
    expect((await before).overview).toEqual({ ok: true, value: 'old' });
    expect((await fresh).overview).toEqual({ ok: true, value: 'new' });
    const [, options] = fetch.mock.calls[1] as unknown as [string, RequestInit];
    controller.abort();
    expect(options.signal?.aborted).toBe(true);
    expect(fetch.mock.calls.every(call => (call as unknown[])[0] === '/api/automations/overview?scope=overview')).toBe(true);
  });
  it('availability alone is asked without any wallet', async () => {
    const fetch = vi.fn(async () => answer({ availability: { enabled: false, code: 'AUTOMATIONS_NOT_ENABLED' }, overview: null }));
    vi.stubGlobal('fetch', fetch);
    await automationSnapshot(owner, 'availability');
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('/api/automations/overview?scope=availability'); expect(init.headers).toEqual({});
  });
  it('rejects with the route’s closed code, or a generic one; a failed read is not cached', async () => {
    const fetch = vi.fn(async () => answer({ ok: false, code: 'BETA_SESSION_REQUIRED' }, 403));
    vi.stubGlobal('fetch', fetch);
    await expect(automationSnapshot(owner)).rejects.toThrow('BETA_SESSION_REQUIRED');
    fetch.mockResolvedValueOnce(new Response('<html>', { status: 502 }));
    await expect(automationSnapshot(owner)).rejects.toThrow('AUTOMATION_UNAVAILABLE');
    expect(fetch).toHaveBeenCalledTimes(2);
  });
});

describe('BUILD-FLOFI-DEFI-INTELLIGENCE-001: the condition editor’s reads', () => {
  const input = { version: 1, kind: 'PRICE_TRIGGER' } as never, live = () => new AbortController().signal, call = (fetch: ReturnType<typeof vi.fn>) => fetch.mock.calls[0] as unknown as [string, RequestInit];
  it('a preview posts the condition for the named wallet and is never kept; a refusal or a failure is a closed code', async () => {
    const fetch = vi.fn(async () => answer({ report: null })); vi.stubGlobal('fetch', fetch); expect(await previewCondition(owner, input, live())).toEqual({ ok: true, value: { report: null } });
    const [url, init] = call(fetch); expect(url).toBe('/api/automations/preview'); expect(init).toMatchObject({ method: 'POST', cache: 'no-store', credentials: 'same-origin', body: JSON.stringify({ input }), headers: { 'content-type': 'application/json', 'x-flofi-account': owner.address } });
    fetch.mockResolvedValueOnce(answer({ ok: false, code: 'AUTOMATION_PRICE_CHECK_LIMITED' }, 400)).mockResolvedValueOnce(new Response('<html>', { status: 502 })).mockRejectedValueOnce(new Error('offline'));
    for (const code of ['AUTOMATION_PRICE_CHECK_LIMITED', 'AUTOMATION_UNAVAILABLE', 'AUTOMATION_UNAVAILABLE']) expect(await previewCondition(owner, input, live())).toEqual({ ok: false, code });
    const stop = new AbortController(); stop.abort(); fetch.mockRejectedValueOnce(new Error('aborted')); await expect(previewCondition(owner, input, stop.signal)).rejects.toThrow();
  });
  it('the markets of a network name no wallet, and a failed list rejects', async () => {
    const fetch = vi.fn(async () => answer({ markets: [], more: false, complete: true })); vi.stubGlobal('fetch', fetch); expect(await conditionMarkets('base', 'usdc e', live())).toEqual({ markets: [], more: false, complete: true });
    const [url, init] = call(fetch); expect(url).toBe('/api/automations/markets?network=base&search=usdc+e'); expect(init.headers).toBeUndefined();
    fetch.mockResolvedValueOnce(answer({ ok: false, code: 'MARKET_REQUEST_LIMITED' }, 429)); await expect(conditionMarkets('base', '', live())).rejects.toThrow('MARKET_REQUEST_LIMITED');
  });
});
