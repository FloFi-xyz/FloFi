// SPDX-License-Identifier: AGPL-3.0-only
/** BUILD-FLOFI-UNIVERSAL-ONRAMP-001: the door of the purchases: who may ask, for which account, how often and in what shape. What is behind it is `ramp/ramp.pg.test.ts`'s. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const fake = vi.hoisted(() => ({ session: 'acct_mine' as string | null, path: '/app', allow: true, installed: true, buckets: [] as string[], calls: [] as unknown[][], ramps: -1, breaks: false, after: [] as (() => Promise<unknown>)[], saved: [] as unknown[] }));
vi.mock('next/server', () => ({ after: (work: () => Promise<unknown>) => { fake.after.push(work); } }));
vi.mock('next/headers', () => ({ headers: async () => new Headers({ 'x-flofi-pathname': fake.path }) }));
vi.mock('../accounts/account-host', () => ({ accountHost: async () => ({ store: { walletAddresses: async (account: string) => [{ namespace: 'eip155', address: `wallet of ${account}` }, { namespace: 'solana', address: 'old' }, { namespace: 'solana', address: 'signs in' }], wallets: async () => fake.saved } }), currentAccountSession: async () => fake.session && { accountId: fake.session } }));
vi.mock('../accounts/privy-server', () => ({ privyBrowserConfig: () => ({ appId: 'app' }) }));
vi.mock('../server/platform-state-host', () => ({ platformStateHost: async () => ({ db: {}, tenantId: 'default' }) }));
vi.mock('../platform', () => ({ fixedWindow: () => ({ allow: async (bucket: string) => { fake.buckets.push(bucket); return fake.allow; } }) }));
vi.mock('../ramp/pg-store', () => ({ createRampStore: () => ({ installed: async () => fake.installed }) }));
vi.mock('../ramp/service', () => ({ createRampService: ({ ramps }: { ramps: unknown[] }) => { fake.ramps = ramps.length; return new Proxy({}, { get: (_, name) => async (...given: unknown[]) => { fake.calls.push([name, ...given]); if (fake.breaks) throw new Error('connect ECONNREFUSED internal-host'); return 'DONE'; } }); } }));
const { bindRamp, cancelRamp, rampOverview, reportRamp, startRamp } = await import('./ramp-action'), { conversationScopeKey, conversationScopeOf } = await import('../server/conversation-scope'), { EMBEDDED_APPROVAL_PATH } = await import('../server/embedded-approval');

const ID = `ramp_${'a'.repeat(26)}`, PRESS = 'press-000000000001', request = { provider: 'privy-moonpay', fiat: 'BRL', amount: '500', method: 'PIX', route: 'base-usdc', wallet: `0x${'1'.repeat(40)}` };
const scope = (account: string) => conversationScopeOf(conversationScopeKey(process.env), 'default', account);
/** Absent: the page names no account. Null: it was loaded with none, so a session that is here now is another one. */
const every = (of: string | null | undefined) => [rampOverview(of), startRamp(PRESS, request, of), bindRamp(ID, 'ses-1', of), reportRamp(ID, { signal: 'PAID', transaction: null }, of), cancelRamp(ID, of)];
beforeEach(() => { Object.assign(fake, { session: 'acct_mine', path: '/app', allow: true, installed: true, buckets: [], calls: [], ramps: -1, breaks: false, after: [], saved: [] }); vi.stubEnv('FLOFI_SESSION_SECRET', 's'.repeat(40)); vi.stubEnv('FLOFI_RAMP_PRIVY_MOONPAY', 'sandbox'); });
afterEach(() => { vi.unstubAllEnvs(); });

describe('the server actions of a purchase', () => {
  it('act for the account of the session, and for no other the page was loaded for', async () => {
    expect(await Promise.all(every(scope('acct_mine')))).toEqual(Array(5).fill({ ok: true, value: 'DONE' })); for (const [, account] of fake.calls) expect(account).toBe('acct_mine');
    fake.calls = []; fake.buckets = []; for (const result of await Promise.all(every(scope('acct_theirs')))) expect(result).toEqual({ ok: false, code: 'ACCOUNT_SESSION_CHANGED' });
    for (const result of await Promise.all(every(null))) expect(result).toEqual({ ok: false, code: 'ACCOUNT_SESSION_CHANGED' });
    fake.session = null; for (const result of await Promise.all(every(scope('acct_mine')))) expect(result).toEqual({ ok: false, code: 'ACCOUNT_SESSION_REQUIRED' }); expect(fake.calls).toEqual([]); expect(fake.buckets).toEqual([]);
  });
  it('are nowhere where no provider was configured, without the table, or inside an embedded approval', async () => {
    fake.installed = false; for (const result of await Promise.all(every(undefined))) expect(result).toEqual({ ok: false, code: 'RAMP_NOT_ENABLED' }); fake.installed = true;
    fake.path = EMBEDDED_APPROVAL_PATH; for (const result of await Promise.all(every(undefined))) expect(result).toEqual({ ok: false, code: 'RAMP_NOT_ENABLED' }); fake.path = '/app';
    vi.stubEnv('FLOFI_RAMP_PRIVY_MOONPAY', ''); for (const result of await Promise.all(every(undefined))) expect(result).toEqual({ ok: false, code: 'RAMP_NOT_ENABLED' }); expect(fake.calls).toEqual([]);
  });
  it('still read, follow and cancel what there is once it was turned off, with no provider to start with', async () => {
    vi.stubEnv('FLOFI_RAMP_PRIVY_MOONPAY', 'disabled'); expect(await rampOverview()).toEqual({ ok: true, value: 'DONE' }); expect(fake.ramps).toBe(0); expect(await cancelRamp(ID)).toEqual({ ok: true, value: 'DONE' });
  });
  it('answer before the network is looked at, and look at it after', async () => {
    await rampOverview(); expect(fake.calls.map(([name]) => name)).toEqual(['overview']); expect(fake.after).toHaveLength(1); await fake.after[0]!(); expect(fake.calls.at(-1)).toEqual(['settle', 'acct_mine']);
  });
  it('offer the account’s wallets by name, and none that is only kept for export', async () => {
    fake.saved = [{ ecosystem: 'evm', address: 'wallet of acct_mine', label: 'Main', origin: 'external', provider: 'io.metamask' }, { ecosystem: 'solana', address: 'old', label: 'Old', origin: 'generated', provider: 'turnkey' }]; await rampOverview();
    expect(fake.calls[0]![2]).toEqual([{ namespace: 'eip155', address: 'wallet of acct_mine', label: 'Main' }, { namespace: 'solana', address: 'signs in', label: '' }]);
  });
  it('are counted for each account, starting apart from reading', async () => {
    await Promise.all(every(undefined)); expect(fake.buckets.sort()).toEqual(['ramp:read:acct_mine', 'ramp:read:acct_mine', 'ramp:read:acct_mine', 'ramp:read:acct_mine', 'ramp:start:acct_mine']);
    fake.allow = false; fake.calls = []; for (const result of await Promise.all(every(undefined))) expect(result).toEqual({ ok: false, code: 'RAMP_RATE_LIMITED' }); expect(fake.calls).toEqual([]);
  });
  it('take only values of the right shape, and answer with nothing but a closed code', async () => {
    const wrong = [startRamp('short', request), startRamp(PRESS, { ...request, amount: '9'.repeat(40) }), startRamp(PRESS, null as never), startRamp(PRESS, { ...request, wallet: 7 as never }), bindRamp('ramp_x', 'ses-1'), bindRamp(ID, 'a b'), bindRamp(ID, 'x'.repeat(201)), reportRamp(ID, { signal: 'DELIVERED' as never, transaction: null }), reportRamp(ID, { signal: 'PAID', transaction: '<b>' }), cancelRamp("' OR 1=1")];
    for (const result of await Promise.all(wrong)) expect(result).toMatchObject({ ok: false, code: expect.stringMatching(/^RAMP_(?:INPUT_INVALID|OPERATION_NOT_FOUND)$/) }); expect(fake.calls).toEqual([]);
    // What a driver says of itself stays here.
    expect(await bindRamp(ID, 'ses-1')).toEqual({ ok: true, value: 'DONE' }); fake.breaks = true; expect(await bindRamp(ID, 'ses-1')).toEqual({ ok: false, code: 'RAMP_UNAVAILABLE' });
  });
});
