// SPDX-License-Identifier: AGPL-3.0-only
// BUILD-FLOFI-TOKEN-SELECTOR-WORKSPACE-001 (P05): the GET read of a kept conversation page keeps the action's boundary and refuses malformed input.
import { beforeEach, describe, expect, it, vi } from 'vitest';
const read = vi.hoisted(() => vi.fn());
vi.mock('../../../conversation-action', () => ({ readConversationRecord: read }));
const { GET } = await import('./route');
const ID = 'cnv_' + 'a'.repeat(26), SCOPE = 'A'.repeat(32);
const get = (query: string, headers: Record<string, string> = {}) => GET(new Request(`https://flofi.test/api/conversations/read?${query}`, { headers }));
beforeEach(() => { read.mockReset(); read.mockResolvedValue({ ok: true, value: { id: ID, messages: [], next: null, stateVersion: 1, state: null } }); });

describe('GET /api/conversations/read', () => {
  it('reads one page through the same account-scoped read, never cached', async () => {
    const response = await get(`id=${ID}&after=3`, { 'x-flofi-conversation-scope': SCOPE, 'sec-fetch-site': 'same-origin' });
    expect(read).toHaveBeenCalledExactlyOnceWith(ID, 3, SCOPE);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(await response.json()).toMatchObject({ ok: true });
  });
  it('a page loaded signed out names no account (null), as the action expects', async () => {
    await get(`id=${ID}`);
    expect(read).toHaveBeenCalledExactlyOnceWith(ID, 0, null);
  });
  it.each([['id=nope', {}], [`id=${ID}&after=-1`, {}], [`id=${ID}&extra=1`, {}], [`id=${ID}`, { 'x-flofi-conversation-scope': 'short' }]])('refuses %s', async (query, headers) => {
    const response = await get(query, headers as Record<string, string>);
    expect(response.status).toBe(400);
    expect(read).not.toHaveBeenCalled();
  });
  it('refuses a cross-site request', async () => {
    expect((await get(`id=${ID}`, { 'sec-fetch-site': 'cross-site' })).status).toBe(403);
    expect(read).not.toHaveBeenCalled();
  });
});
