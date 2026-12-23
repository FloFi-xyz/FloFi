// SPDX-License-Identifier: AGPL-3.0-only
import { afterEach, describe, expect, it, vi } from 'vitest';
import { guardianPreset } from '../automations/guardian';
import type { GuardianSettings } from '../domain/guardian-view';
import { guardiansSnapshot, previewGuardianNow } from './guardian-reads';

const A = { namespace: 'eip155' as const, address: '0x' + 'a'.repeat(40) }, view = (name: string) => ({ wallets: [A], rules: [{ name }], pending: [], unread: [], omittedWallets: 0, metrics: [], telegramLinked: false });
const answer = (value: unknown, status = 200) => new Response(JSON.stringify(status === 200 ? { ok: true, value } : value), { status });
let pending: ((response: Response) => void)[] = [];
const held = () => { const fetch = vi.fn(() => new Promise<Response>(resolve => { pending.push(resolve); })); vi.stubGlobal('fetch', fetch); return fetch; };
/** Whatever a test left waiting ends with it: the next one starts with nothing in flight. */
afterEach(async () => { for (const release of pending) release(answer(view('over'))); pending = []; await new Promise(resolve => setTimeout(resolve, 0)); vi.unstubAllGlobals(); });

describe('guardiansSnapshot', () => {
  it('callers at the same moment share one request, which names no wallet', async () => {
    const fetch = held(), first = guardiansSnapshot(), second = guardiansSnapshot();
    expect(fetch.mock.calls).toEqual([['/api/guardians', expect.objectContaining({ method: 'GET', cache: 'no-store', credentials: 'same-origin', headers: {} })]]);
    pending[0]!(answer(view('one'))); expect(await first).toBe(await second);
    // Over, so the next question is asked again.
    void guardiansSnapshot(); expect(fetch).toHaveBeenCalledTimes(2);
  });
  it('a read of one session never joins another’s, and can be given up', async () => {
    const fetch = held(), before = guardiansSnapshot(), stop = new AbortController(), fresh = guardiansSnapshot(stop.signal);
    expect(fetch).toHaveBeenCalledTimes(2);
    pending[0]!(answer(view('old'))); pending[1]!(answer(view('new')));
    expect([(await before).rules[0]!.name, (await fresh).rules[0]!.name]).toEqual(['old', 'new']);
    stop.abort(); expect((fetch.mock.calls[1] as unknown as [string, RequestInit])[1].signal?.aborted).toBe(true);
  });
  it('the wallet a page shows travels in a header, and is a question of its own', async () => {
    const fetch = held(); void guardiansSnapshot(); void guardiansSnapshot(undefined, A); void guardiansSnapshot(undefined, A);
    expect(fetch.mock.calls.map(call => (call as unknown as [string, RequestInit])[1].headers)).toEqual([{}, { 'x-flofi-account': A.address }]);
    expect(fetch.mock.calls.every(call => (call as unknown as [string])[0] === '/api/guardians')).toBe(true);
  });
  it('rejects with the closed code of a refusal, or a general one; an answer that is not one is a failure, not an empty list', async () => {
    const fetch = vi.fn(async () => answer({ ok: false, code: 'AUTOMATIONS_NOT_ENABLED' }, 403)); vi.stubGlobal('fetch', fetch);
    await expect(guardiansSnapshot()).rejects.toThrow('AUTOMATIONS_NOT_ENABLED');
    fetch.mockResolvedValueOnce(new Response(JSON.stringify({ ok: false, code: 'BETA_SESSION_REQUIRED' }))); await expect(guardiansSnapshot()).rejects.toThrow('BETA_SESSION_REQUIRED');
    for (const broken of [new Response('<html>', { status: 502 }), answer({}), answer(null), new Response(JSON.stringify({ ok: false, code: 'secret: x' }))]) { fetch.mockResolvedValueOnce(broken); await expect(guardiansSnapshot()).rejects.toThrow('AUTOMATION_UNAVAILABLE'); }
    expect(fetch).toHaveBeenCalledTimes(6);
  });
});

it('a preview while its owner types is the automation it would be, posted for one wallet outside the queue of server actions', async () => {
  const fetch = vi.fn(async () => answer({ guardian: null })); vi.stubGlobal('fetch', fetch);
  const settings: GuardianSettings = { name: 'My loans', type: 'LENDING', mode: 'NOTIFY', scope: { kind: 'WALLET', networks: [], protocols: [], assets: [] }, ...guardianPreset('LENDING'), recipe: null, timezone: 'UTC', telegram: true };
  expect(await previewGuardianNow(settings, A, new AbortController().signal)).toMatchObject({ ok: true });
  const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit], { input } = JSON.parse(String(init.body)) as { input: Record<string, unknown> };
  expect([url, init.headers]).toEqual(['/api/automations/preview', { 'content-type': 'application/json', 'x-flofi-account': A.address }]);
  expect(input).toMatchObject({ kind: 'PRICE_TRIGGER', action: null, guardian: { type: 'LENDING', mode: 'NOTIFY' } }); expect(input).not.toHaveProperty('telegram');
  // Over several networks each wallet is asked about its own, exactly as it would be created there; one that can have none of them is not asked at all.
  const over = (...networks: string[]) => ({ ...settings, scope: { kind: 'WALLET' as const, networks, protocols: [], assets: [] } }), sol = { namespace: 'solana' as const, address: '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU' };
  await previewGuardianNow(over('base', 'solana'), A, new AbortController().signal);
  expect((JSON.parse(String((fetch.mock.calls[1] as unknown as [string, RequestInit])[1].body)) as { input: { guardian: { scope: unknown } } }).input.guardian.scope).toEqual({ kind: 'WALLET', networks: ['base'], protocols: [], assets: [] });
  expect(await previewGuardianNow(over('base'), sol, new AbortController().signal)).toEqual({ ok: false, code: 'CONDITION_WALLET_NETWORK_MISMATCH' }); expect(fetch).toHaveBeenCalledTimes(2);
});
