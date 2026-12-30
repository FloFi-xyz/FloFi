// SPDX-License-Identifier: AGPL-3.0-only
import { beforeAll, expect, it, vi } from 'vitest';
import { acquisition } from '../domain/cookie-choice';
import { campaignOf, collect, ingestion, internalMark, isInternalMark, linkTeamVisits, personOf, runProof, tenantTag } from './product-analytics';
import type { PlatformStateHost } from './platform-state-host';

const config = { host: 'https://eu.i.posthog.com', token: 'fixture', secret: 'b'.repeat(32) };
// The route reads the accounts module, whose first import can take longer than one test may.
beforeAll(async () => { await import('../app/api/analytics/route'); }, 30_000);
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

it('KAN-155: a team sign-in claims only the anonymous visits this browser signed, once, and the mark holds for its own consent', async () => {
  const host = { tenantId: 'default', db: { query: vi.fn(async () => ({ rows: [] })) } } as unknown as PlatformStateHost;
  const bodies: { batch: { event: string; properties: Record<string, unknown> }[] }[] = [];
  const send = async (_url: unknown, init?: RequestInit) => { bodies.push(JSON.parse(String(init?.body))); return new Response(); };
  const anonymous = (await collect(config, host, null, 'g', undefined, { source: 'Direct' }, 10000, send))!.cursor;
  const visitor = bodies[0]!.batch[0]!.properties.distinct_id;
  expect(await linkTeamVisits(config, 'default', 'acct_team', 'g', anonymous, 11000, send)).toBe(true);
  expect(bodies[1]!.batch).toHaveLength(1);
  expect(bodies[1]!.batch[0]).toMatchObject({ event: '$identify', properties: { distinct_id: personOf(config.secret, 'default', 'acct_team'), $anon_distinct_id: visitor } });
  expect(JSON.stringify(bodies)).not.toContain('acct_team');
  // Nothing of another consent, of a forged cursor, or of a browser without one.
  for (const [grant, cookie] of [['other', anonymous], ['g', anonymous + '0'], ['g', undefined]] as const) await linkTeamVisits(config, 'default', 'acct_team', grant, cookie, 11000, send);
  expect(bodies).toHaveLength(2);
  expect(await linkTeamVisits(config, 'default', 'acct_team', 'g', anonymous, 11000, async () => new Response(null, { status: 500 }))).toBe(false);
  const mark = internalMark(config.secret, 'default', 'g');
  expect(isInternalMark(config.secret, 'default', 'g', mark)).toBe(true);
  for (const [grant, value] of [['other', mark], ['g', 'a'.repeat(64)], ['g', undefined], ['g', 'é'.repeat(64)]] as const) expect(isInternalMark(config.secret, 'default', grant, value)).toBe(false);
});
it('KAN-155: signed out, a marked browser sends nothing; withdrawing consent clears the mark', async () => {
  const { POST, DELETE } = await import('../app/api/analytics/route');
  const { platformStateHost } = await import('./platform-state-host');
  const { currentAccountSession } = await import('../accounts/account-host');
  const team = 'acct_' + '1'.repeat(32), grant = 'a'.repeat(36), held = new Map([['__Host-flofi_measure', grant]]);
  const send = vi.fn<(url: unknown, init?: RequestInit) => Promise<Response>>(async () => new Response());
  const request = (method = 'POST') => new Request('https://example.org/api/analytics', { method, headers: { host: 'example.org', origin: 'https://example.org',
    'sec-fetch-site': 'same-origin', 'content-length': '0', 'x-flofi-visit': '1', 'x-flofi-acquisition': '{"source":"Direct"}', cookie: 'flofi_cookie_choice=2.ACCEPTED' } });
  const run = async (method = 'POST') => { jar.set.mockClear(); await (method === 'DELETE' ? DELETE : POST)(request(method));
    for (const [name, value] of jar.set.mock.calls as [string, string][]) if (value) held.set(name, value); else held.delete(name); };
  try {
    for (const [name, value] of Object.entries({ HOST: config.host, SECRET: config.secret, TOKEN: config.token, PROJECT_ID: '1', READ_KEY: 'read' })) vi.stubEnv('FLOFI_POSTHOG_' + name, value);
    vi.stubEnv('FLOFI_ANALYTICS_TEAM_ACCOUNT_IDS', team); vi.stubEnv('FLOFI_ANALYTICS_TEAM_WALLETS', 'none');
    vi.stubGlobal('fetch', send);
    jar.get.mockImplementation(((name: string) => held.has(name) ? { value: held.get(name)! } : undefined) as never);
    vi.mocked(platformStateHost).mockResolvedValue({ tenantId: 'default', db: { query: async () => ({ rows: [{ hits: 1, count: 1 }], rowCount: 1 }) } } as never);
    vi.mocked(currentAccountSession).mockResolvedValue(null);
    await run();
    expect(send).toHaveBeenCalledTimes(1);
    vi.mocked(currentAccountSession).mockResolvedValue({ accountId: team, sessionId: 's', authenticatedAt: 1, expiresAt: 2, method: 'email' } as never);
    await run();
    expect(String(send.mock.calls[1]?.[1]?.body)).toContain('$identify');
    expect(held.has('__Host-flofi_measure_internal')).toBe(true); expect(held.has('__Host-flofi_measure_state')).toBe(false);
    vi.mocked(currentAccountSession).mockResolvedValue(null);
    await run();
    expect(send).toHaveBeenCalledTimes(2);
    // Someone else who signs in there is counted, with nothing of the team's visits.
    held.set('__Host-flofi_measure_state', (await collect(config, { tenantId: 'default', db: {} } as never, null, grant, undefined, { source: 'X' }, Date.now(), async () => new Response()))!.cursor);
    vi.mocked(currentAccountSession).mockResolvedValue({ accountId: 'acct_' + '2'.repeat(32), sessionId: 'b', authenticatedAt: 5, expiresAt: 9, method: 'email' } as never);
    await run();
    const other = String(send.mock.calls[2]?.[1]?.body);
    expect(other).toContain('account_connected'); expect(other).not.toContain('$identify');
    // Lists nobody can read send nothing and drop nothing.
    vi.stubEnv('FLOFI_ANALYTICS_TEAM_WALLETS', 'broken');
    await run();
    expect(send).toHaveBeenCalledTimes(3); expect(jar.set).not.toHaveBeenCalled();
    await run('DELETE');
    expect(held.has('__Host-flofi_measure_internal')).toBe(false);
  } finally { vi.unstubAllEnvs(); vi.unstubAllGlobals(); }
});
