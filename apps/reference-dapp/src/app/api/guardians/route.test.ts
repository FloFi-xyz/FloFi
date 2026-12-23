// SPDX-License-Identifier: AGPL-3.0-only
/** BUILD-FLOFI-POSITION-GUARDIAN-001: the Guardians GET answers this browser alone, takes no wallet from the request but as the one the page shows, and is never cached. */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const guardians = vi.hoisted(() => ({ read: vi.fn() }));
vi.mock('../../../server/guardian-operation', () => ({ guardiansOf: guardians.read }));
const { GET } = await import('./route');
const view = { wallets: [], rules: [], pending: [], unread: [], omittedWallets: 0, metrics: [], telegramLinked: false }, EVM = '0x' + 'A'.repeat(40), SOLANA = 'So11111111111111111111111111111111111111112';
const get = (headers: Record<string, string> = { 'sec-fetch-site': 'same-origin' }, query = '') => GET(new Request(`https://flofi.test/api/guardians${query}`, { headers }));
beforeEach(() => { guardians.read.mockReset().mockResolvedValue({ ok: true, value: view }); });

describe('GET /api/guardians', () => {
  it('answers the session’s Guardians, never cached, and names no wallet by itself', async () => {
    const response = await get();
    expect([response.status, response.headers.get('cache-control'), response.headers.get('x-content-type-options')]).toEqual([200, 'private, no-store', 'nosniff']);
    expect(await response.json()).toEqual({ ok: true, value: view }); expect(guardians.read.mock.calls).toEqual([[null]]);
  });
  it('passes on which wallet the page shows, in its canonical spelling', async () => {
    await get({ 'x-flofi-account': EVM }); await get({ 'x-flofi-account': SOLANA });
    expect(guardians.read.mock.calls).toEqual([[{ namespace: 'eip155', address: EVM.toLowerCase() }], [{ namespace: 'solana', address: SOLANA }]]);
  });
  it('a refusal is its closed code and nothing else; a failure says no more than that', async () => {
    guardians.read.mockResolvedValueOnce({ ok: false, code: 'AUTOMATIONS_NOT_ENABLED', correlationId: 'internal' });
    expect(await (await get()).json()).toEqual({ ok: false, code: 'AUTOMATIONS_NOT_ENABLED' });
    guardians.read.mockRejectedValueOnce(new Error('connect ECONNREFUSED 10.0.0.5:5432'));
    const failed = await get(); expect(failed.status).toBe(500); expect(await failed.json()).toEqual({ ok: false, code: 'AUTOMATION_UNAVAILABLE' });
  });
  it.each([[{ 'sec-fetch-site': 'cross-site' }, '', 403], [{ 'sec-fetch-site': 'same-site' }, '', 403], [{ 'x-flofi-account': 'me' }, '', 400], [{}, '?wallet=0x1', 400]] as const)('refuses %j %s before any read', async (headers, query, status) => {
    const response = await get(headers as unknown as Record<string, string>, query);
    expect([response.status, response.headers.get('cache-control')]).toEqual([status, 'private, no-store']); expect(guardians.read).not.toHaveBeenCalled();
  });
});
