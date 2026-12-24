// SPDX-License-Identifier: AGPL-3.0-only
/** MASTER-003 P13: independent opening reads run together, outside the Server Action queue; the action stays the way in wherever the route cannot answer. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { pageRead } from './page-reads';

const page = (pathname: string) => vi.stubGlobal('window', { location: { pathname } });
const answer = (value: unknown, status = 200) => new Response(JSON.stringify(status === 200 ? { ok: true, value } : { ok: false, code: 'X' }), { status });
afterEach(() => vi.unstubAllGlobals());

describe('pageRead', () => {
  it('sends every read at once, not one after another, and asks no action', async () => {
    page('/app');
    const pending: (() => void)[] = [], action = vi.fn();
    const fetch = vi.fn((url: string) => new Promise<Response>(resolve => { pending.push(() => resolve(answer(url))); }));
    vi.stubGlobal('fetch', fetch);
    const reads = [pageRead('wallet-session', action), pageRead('flofi-wallet', action), pageRead('account', action)];
    // None has answered, and all three are already on their way.
    expect(fetch.mock.calls.map(([url]) => url)).toEqual(['/api/app/reads?read=wallet-session', '/api/app/reads?read=flofi-wallet', '/api/app/reads?read=account']);
    expect(fetch).toHaveBeenLastCalledWith(expect.any(String), expect.objectContaining({ method: 'GET', cache: 'no-store', credentials: 'same-origin' }));
    for (const release of pending.reverse()) release();
    expect(await Promise.all(reads)).toEqual(['/api/app/reads?read=wallet-session', '/api/app/reads?read=flofi-wallet', '/api/app/reads?read=account']);
    expect(action).not.toHaveBeenCalled();
  });
  it('never joins or keeps an answer: a read after a sign-in or a wallet switch is a new request', async () => {
    page('/app');
    const answers = [null, { account: '0xabc' }];
    vi.stubGlobal('fetch', vi.fn(async () => answer(answers.shift())));
    const before = pageRead('wallet-session', vi.fn()), after = pageRead('wallet-session', vi.fn());
    expect(await before).toBeNull(); expect(await after).toEqual({ account: '0xabc' });
    expect(fetch).toHaveBeenCalledTimes(2);
  });
  it('asks the action when the route did not answer, with the action’s own answer or failure', async () => {
    page('/app/agents');
    const own = { mode: 'off' as const, agent: false };
    for (const failure of [async () => answer(null, 500), async () => new Response('<html>', { status: 200 }), async () => { throw new TypeError('offline'); }]) {
      vi.stubGlobal('fetch', vi.fn(failure));
      const action = vi.fn(async () => own);
      expect(await pageRead('copilot', action)).toBe(own); expect(action).toHaveBeenCalledOnce();
      await expect(pageRead('copilot', async () => { throw new Error('REFUSED'); })).rejects.toThrow('REFUSED');
    }
  });
  it('names the account the page was loaded for, and takes no answer that was not compared with it', async () => {
    page('/app');
    const fetch = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(async () => new Response(JSON.stringify({ ok: true, scoped: true, value: ['mine'] }))), action = vi.fn(async () => ['asked']);
    vi.stubGlobal('fetch', fetch);
    expect(await pageRead('recipients', action, 'digest')).toEqual(['mine']); expect(action).not.toHaveBeenCalled();
    expect(fetch.mock.calls[0]).toEqual(['/api/app/reads?read=recipients', expect.objectContaining({ headers: { 'x-flofi-conversation-scope': 'digest' } })]);
    // A server that read whichever account was signed in says nothing of it: the action is asked, which compares it.
    vi.stubGlobal('fetch', vi.fn(async () => answer(['another account\'s'])));
    expect(await pageRead('recipients', action, 'digest')).toEqual(['asked']);
  });
  it('keeps the embedded approval page on its own actions: its wallet proof is a cookie of that path', async () => {
    page('/mcp/approve');
    const fetch = vi.fn(), action = vi.fn(async () => null);
    vi.stubGlobal('fetch', fetch);
    await pageRead('wallet-session', action);
    expect(action).toHaveBeenCalledOnce(); expect(fetch).not.toHaveBeenCalled();
  });
});
