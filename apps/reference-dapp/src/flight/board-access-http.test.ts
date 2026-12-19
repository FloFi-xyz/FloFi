// SPDX-License-Identifier: AGPL-3.0-only
/**
 * "Board now" on the public product (BUILD-POST-LAUNCH-CLEANUP-001 retired the closed-beta grant and the product-layout check it repeated):
 * the signed-in account claims its verified list entry and gets its campaign state; a pending proof of a list address binds first and its
 * notice is reported, never a loss of the account's own state. Request-boundary tests: the host stands in for an already verified session.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const harness = vi.hoisted(() => ({ person: null as { accountId: string; emails: string[] } | null, cookie: null as string | null,
  now: Date.parse('2026-11-16T13:15:00Z'), account: vi.fn(), claim: vi.fn(), bind: vi.fn(), record: vi.fn() }));
vi.mock('next/headers', () => ({ cookies: async () => ({ get: () => harness.cookie ? { value: harness.cookie } : undefined }) }));
vi.mock('./host', () => ({
  flightPerson: async () => harness.person,
  flightNow: async () => harness.now,
  flightStore: async () => ({ account: harness.account, claimVerifiedEntry: harness.claim, recordEvent: harness.record, calendar: {} }),
  flightAccessStore: async () => ({ bindSession: harness.bind }),
  flightOutbox: async () => null, clientDigest: async () => null, requestClient: async () => null,
}));
vi.mock('../server/platform-state-host', () => ({ platformStateHost: async () => ({}) }));
import { handleBoard } from './http';
import { boardOutcome } from './board-arrival';
import { FLIGHT_COPY } from '../components/flight/flight-copy';

const request = () => new Request('http://localhost/api/board/board', { method: 'POST', headers: { origin: 'http://localhost', 'content-type': 'application/json' }, body: '{}' });
const eligible = { access: { kind: 'eligible', origin: 'LIST' }, pass: null, invites: [], listed: 'FIRST' };
beforeEach(() => {
  vi.clearAllMocks();
  harness.person = { accountId: 'acct_server', emails: [] }; harness.cookie = null;
  harness.account.mockResolvedValue(eligible); harness.bind.mockResolvedValue('NONE'); harness.claim.mockResolvedValue('NONE');
});

describe('Board now on the public product', () => {
  it('asks to sign in first', async () => {
    harness.person = null;
    const answer = await (await handleBoard(request())).json();
    expect(boardOutcome(answer)).toEqual({ kind: 'SIGN_IN' });
  });
  it('claims the verified list entry and opens /app for an eligible account, with no beta grant', async () => {
    const response = await handleBoard(request());
    expect(response.status).toBe(200);
    expect(boardOutcome(await response.json())).toEqual({ kind: 'APP', notice: null });
    expect(harness.claim).toHaveBeenCalledExactlyOnceWith({ accountId: 'acct_server', emails: [], now: harness.now });
    expect(response.headers.get('set-cookie')).toBeNull();
  });
  it('a pending proof of a second list email that this account cannot hold is a notice, not a loss of its own state', async () => {
    harness.cookie = 'a'.repeat(43); harness.bind.mockResolvedValue('ACCOUNT_HAS_OTHER_ENTRY');
    const response = await handleBoard(request());
    const answer = await response.json();
    expect(answer).toMatchObject({ ok: true, access: 'ACCOUNT_HAS_OTHER_ENTRY' });
    expect(boardOutcome(answer)).toEqual({ kind: 'APP', notice: 'ACCESS_ACCOUNT_HAS_OTHER_ENTRY' });
    expect(harness.bind).toHaveBeenCalledExactlyOnceWith({ session: harness.cookie, accountId: 'acct_server', now: harness.now });
    expect(harness.claim).not.toHaveBeenCalled();
    expect(response.headers.get('set-cookie')).toContain('Max-Age=0');
  });
  it('the second-email notice has its own message in both languages', () => {
    expect(FLIGHT_COPY.EN.errors.ACCESS_ACCOUNT_HAS_OTHER_ENTRY).toMatch(/current access is unchanged.*Board now/);
    expect(FLIGHT_COPY.PT.errors.ACCESS_ACCOUNT_HAS_OTHER_ENTRY).toMatch(/acesso atual não muda.*Embarcar agora/);
  });
});
