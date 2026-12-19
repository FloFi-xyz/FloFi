// SPDX-License-Identifier: AGPL-3.0-only
import { expect, it, vi } from 'vitest';
import { acquisition } from '../domain/cookie-choice';
import { campaignOf, collect, ingestion, runProof, tenantTag } from './product-analytics';
import type { PlatformStateHost } from './platform-state-host';

const config = { host: 'https://eu.i.posthog.com', token: 'fixture', secret: 'b'.repeat(32) };
it('discards all raw UTM, URL and unexpected fields outside the campaign vocabulary', () => {
  const values = { utm_source: 'x', utm_term: 'person@example.org', utm_content: '0x123', utm_medium: 'social', payload: 'sensitive' };
  const expected = { source: 'X', utm_source: 'x', utm_medium: 'social' };
  expect(acquisition(new URLSearchParams(values), 'https://example.org/private')).toEqual(expected);
  expect(campaignOf(JSON.stringify({ ...values, source: 'X' }))).toEqual(expected);
  expect(campaignOf('invalid')).toEqual({ source: 'Unknown' });
  expect(ingestion({})).toBeNull();
  expect(ingestion({ FLOFI_POSTHOG_HOST: 'https://example.org', FLOFI_POSTHOG_SECRET: config.secret, FLOFI_POSTHOG_TOKEN: config.token,
    FLOFI_POSTHOG_READ_KEY: 'test', FLOFI_POSTHOG_PROJECT_ID: '1' })).toBeNull();
});

it('links only the signed anonymous cursor, deduplicates replay and resets on account changes or new consent', async () => {
  const query = vi.fn<(sql: string) => Promise<{ rows: never[] }>>(async () => ({ rows: [] }));
  const host = { tenantId: 'default', db: { query } } as unknown as PlatformStateHost;
  const session = { accountId: 'acct_example', sessionId: 'private', authenticatedAt: 12, method: 'email' as const, expiresAt: 5000 };
  const batches: string[] = [];
  const send = async (_url: unknown, init?: RequestInit) => { batches.push(String(init?.body)); return new Response(); };
  const first = await collect(config, host, null, 'g', undefined, { source: 'X' }, 10000, send);
  await collect(config, { ...host, tenantId: 'other' }, session, 'g', first!.cursor, { source: 'Other' }, 13000, send);
  expect(batches.pop()).not.toContain('$identify');
  const connect = () => collect(config, host, session, 'g', first!.cursor, { source: 'Other' }, 13000, send);
  const next = (await connect())!.cursor;
  await connect();
  expect(batches[1]).toEqual(batches[2]);
  expect(batches[1]).toContain('$identify');
  expect(batches[1]).toContain(tenantTag(config.secret, 'default'));
  const proof = runProof(config.secret, 'default', session, 'g', new Map([['simulation', 0]]))!;
  for (const invalid of [proof + 'a', runProof(config.secret, 'other', session, 'g', new Map([['simulation', 0]]))!,
    runProof(config.secret, 'default', { ...session, sessionId: 'other' }, 'g', new Map([['simulation', 0]]))!]) {
    // Forged or foreign proofs are dropped; the browser only re-signs what it can claim itself (nothing, here).
    expect((await collect(config, host, session, 'g', next, { source: 'Other' }, 25000, send, false, invalid))!.proof).toBeNull();
  }
  expect(batches[1]).toContain('account_connected');
  await collect(config, host, { ...session, accountId: 'acct_other' }, 'g', next, { source: 'X' }, 15000, send);
  expect(batches[3]).not.toContain('$identify');
  await collect(config, host, session, 'changed', next, { source: 'Partners' }, 16000, send);
  expect(batches[4]).not.toContain('account_connected');
  await collect(config, host, { ...session, sessionId: 'private2', authenticatedAt: 17 }, 'g', next, { source: 'X' }, 18000, send);
  expect(batches.at(-1)).toContain('account_connected');
  expect(batches.at(-1)).not.toContain('$identify');
  expect(batches.join('')).not.toMatch(/acct_|private/);
  // Only the bounded claim lookup ran: no transitions were read for an unproven run.
  expect(query.mock.calls.length).toBeGreaterThan(0);
  for (const [sql] of query.mock.calls) expect(sql).toContain('ORDER BY r.created_at DESC LIMIT 16');
});

const jar = vi.hoisted(() => ({ set: vi.fn(), get: vi.fn(() => ({ value: 'a'.repeat(36) })) }));
vi.mock('next/headers', () => ({ cookies: async () => jar }));
vi.mock('../accounts/account-host', () => ({ accountHost: vi.fn(), currentAccountSession: vi.fn() }));
vi.mock('./platform-state-host', () => ({ platformStateHost: vi.fn() }));

it('refuses missing, old, withdrawn or cross-origin consent before resolving any account', async () => {
  const { POST, DELETE } = await import('../app/api/analytics/route');
  const { platformStateHost } = await import('./platform-state-host');
  const request = (choice: string, method = 'POST', site = 'same-origin') => new Request('https://example.org/api/analytics',
    { method, headers: { host: 'example.org', origin: 'https://example.org', 'sec-fetch-site': site, cookie: 'flofi_cookie_choice=' + choice } });
  try {
    vi.stubEnv('FLOFI_POSTHOG_HOST', config.host);
    vi.stubEnv('FLOFI_POSTHOG_SECRET', config.secret);
    vi.stubEnv('FLOFI_POSTHOG_TOKEN', config.token);
    vi.stubEnv('FLOFI_POSTHOG_PROJECT_ID', '1');
    vi.stubEnv('FLOFI_POSTHOG_READ_KEY', 'read');
    for (const choice of ['', '1.ACCEPTED', '2.REJECTED']) await POST(request(choice));
    await POST(request('2.ACCEPTED', 'POST', 'cross-site'));
    await DELETE(request('2.REJECTED', 'DELETE'));
    expect(platformStateHost).not.toHaveBeenCalled();
    expect(jar.set).toHaveBeenCalledWith('__Host-flofi_measure_state', '', expect.objectContaining({ maxAge: 0 }));
    await POST(request('2.ACCEPTED'));
    expect(platformStateHost).toHaveBeenCalled();
  } finally { vi.unstubAllEnvs(); }
});
