// SPDX-License-Identifier: AGPL-3.0-only
/** BUILD-FLOFI-DEFI-INTELLIGENCE-001: the deployment's own wiring of condition readings (`runtime.ts`), with both composers doubled: no network, no database. */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Database } from '@defi-workflow-engine/cloud-runtime';
import { OWNER_A, scriptedPrices } from './automation.test-harness.ts';
import { apy, balance } from './expression.test-harness.ts';
import { guardianPreset, type Guardian } from './guardian.ts';
import { automationLogger } from './log.ts';
import { automationWorkRuntime } from './runtime.ts';
import { AVALANCHE_REGISTERED } from '@defi-workflow-engine/workflow-contracts';

const doubles = vi.hoisted(() => ({ portfolio: vi.fn(), byId: vi.fn(), envs: [] as unknown[], broken: false }));
vi.mock('../server/portfolio-service.ts', () => ({ readPortfolioSnapshot: doubles.portfolio }));
vi.mock('../server/yield-service.ts', () => ({ yieldService: (env: unknown) => {
  if (doubles.broken) throw new Error('module failed at /srv/secret');
  doubles.envs.push(env);
  return { byId: doubles.byId, markets: vi.fn(), history: vi.fn() };
} }));
const settings = { origin: 'https://flofi.test', price: { kind: 'off' as const } }, now = new Date('2026-10-08T10:00:00Z');
const work = (env: Record<string, string>, seams = {}, slotWaitMs?: number | null) => automationWorkRuntime(env, settings, { db: {} as Database, tenantId: 'default' }, automationLogger(null), () => now, seams, slotWaitMs);
const runtime = (env: Record<string, string>, seams = {}) => work(env, seams).conditions!;
const codes = async (env: Record<string, string>) => [...(await runtime(env).observe({ owner: OWNER_A, predicates: [apy('a', 'LT', '4'), balance('b', 'GT', '1')], now })).values()].map(r => r.ok ? r.value : r.code);
beforeEach(() => { doubles.portfolio.mockReset().mockResolvedValue({ ok: false, code: 'PORTFOLIO_BUSY' }); doubles.byId.mockReset().mockResolvedValue({ markets: [], total: 0, sources: [], observedAt: now.toISOString() }); doubles.envs.length = 0; doubles.broken = false; });

/** BUILD-FLOFI-AVALANCHE-001: rules and Guardians leave Avalanche out of what they read, where the build registers it. */
const WITHOUT = AVALANCHE_REGISTERED ? { without: ['avalanche'] } : {};
describe('the condition readings of a deployment', () => {
  it('offers yields and the owner\'s wallet, and a TVL change only with a provider that has history', () => {
    const offered = (env: Record<string, string>) => [...runtime(env).metrics()];
    expect(offered({})).toEqual(expect.arrayContaining(['APY', 'TVL', 'BALANCE', 'HEALTH_FACTOR', 'NET_USD']));
    for (const env of [{}, { FLOFI_YIELD_PROVIDER: 'off' }, { FLOFI_YIELD_PROVIDER: 'defillama-pro' }, { FLOFI_YIELD_PROVIDER: 'defillama-pro', FLOFI_DEFILLAMA_API_KEY: 'short' }, { FLOFI_YIELD_PROVIDER: 'other' }] as Record<string, string>[]) expect(offered(env)).not.toContain('TVL_CHANGE');
    for (const env of [{ FLOFI_YIELD_PROVIDER: 'defillama-free' }, { FLOFI_YIELD_PROVIDER: 'defillama-pro', FLOFI_DEFILLAMA_API_KEY: 'x'.repeat(16) }] as Record<string, string>[]) expect(offered(env)).toContain('TVL_CHANGE');
    expect(offered({})).toContain('IN_RANGE');
  });
  it('asks for exactly the rule owner\'s wallet, in this environment, and loads nothing before it is needed', async () => {
    const env = {}, watch = runtime(env);
    expect(doubles.envs).toEqual([]);
    expect(await codes(env)).toEqual(['YIELD_SOURCE_UNAVAILABLE', 'PORTFOLIO_BUSY']);
    // Nobody waits at a page for the worker's checks, so they wait longer for a slot than a page does.
    expect(doubles.portfolio.mock.calls).toEqual([[{ wallets: [{ namespace: 'eip155', address: OWNER_A.address, verified: true, origin: 'ACCOUNT' }], env, ...WITHOUT, seams: { slotWaitMs: 15_000 } }]]);
    expect(doubles.envs).toEqual([env]);
    // One observer per environment, so every rule of the process shares its reads; a test's own sources never enter it.
    expect(runtime(env)).toBe(watch);
    expect(runtime(env, { price: scriptedPrices().source })).not.toBe(watch);
    expect([...runtime(env, { price: scriptedPrices().source }).metrics()]).toEqual(['PRICE', 'PRICE_CHANGE', 'PRICE_DIFFERENCE']);
  });
  it('BUILD-FLOFI-POSITION-GUARDIAN-001: reads the positions alone for a Guardian of a loan, the whole wallet for a rule, and one of them for both when they meet', async () => {
    const scope = { kind: 'WALLET', networks: [], protocols: [], assets: [] } as const;
    const watched: Guardian = { version: 1, id: `grd_${'a'.repeat(26)}`, account: null, type: 'LENDING', mode: 'NOTIFY', scope, recipe: null, ...guardianPreset('LENDING') };
    const wallets = [{ namespace: 'eip155', address: OWNER_A.address, verified: true, origin: 'ACCOUNT' }], guard = (rt: ReturnType<typeof work>) => rt.guardians!.observe({ owner: OWNER_A, guardian: watched, now });
    const alone = {}, page = {}, both = {};
    expect(await guard(work(alone))).toEqual({ scan: 'UNAVAILABLE', code: 'PORTFOLIO_BUSY', busy: true, targets: [] });
    // At a page its owner is waiting: the reader's own few seconds.
    await guard(work(page, {}, null));
    expect(doubles.portfolio.mock.calls).toEqual([[{ wallets, env: alone, parts: 'POSITIONS', ...WITHOUT, seams: { slotWaitMs: 15_000 } }], [{ wallets, env: page, parts: 'POSITIONS', ...WITHOUT }]]);
    const at = now.toISOString(), coverage = { networks: [], protocols: [{ wallet: 0, network: 'base', protocol: 'Aave V3', status: 'COMPLETE', observedAt: at }] };
    doubles.portfolio.mockReset().mockResolvedValue({ ok: true, snapshot: { observedAt: at, wallets, rows: [], risk: [], coverage, mocked: false } });
    const rt = work(both), [, seen] = await Promise.all([rt.conditions!.observe({ owner: OWNER_A, predicates: [balance('b', 'GT', '1')], now }), guard(rt)]);
    expect(seen).toEqual({ scan: 'COMPLETE', code: null, targets: [] });
    expect(doubles.portfolio.mock.calls.map(([asked]) => (asked as { parts?: string }).parts ?? 'ALL')).toEqual(['ALL']);
  });
  it('BUILD-FLOFI-POSITION-GUARDIAN-001: refuses the market budget for a peg of the whole wallet, and a Guardian of loans shares that read', async () => {
    const scope = { kind: 'WALLET', networks: [], protocols: [], assets: [] } as const, at = now.toISOString(), wallets = [{ namespace: 'eip155', address: OWNER_A.address, verified: true, origin: 'ACCOUNT' }];
    const of = (type: 'STABLECOIN' | 'LENDING'): Guardian => ({ version: 1, id: `grd_${'a'.repeat(26)}`, account: null, type, mode: 'NOTIFY', scope, recipe: null, ...guardianPreset(type) });
    doubles.portfolio.mockReset().mockResolvedValue({ ok: true, snapshot: { observedAt: at, wallets, rows: [], risk: [], coverage: { networks: [], protocols: [{ wallet: 0, network: 'base', protocol: 'Aave V3', status: 'COMPLETE', observedAt: at }] }, mocked: false } });
    const rt = work({}), look = (type: 'STABLECOIN' | 'LENDING') => rt.guardians!.observe({ owner: OWNER_A, guardian: of(type), now });
    await Promise.all([look('STABLECOIN'), look('LENDING')]);
    expect(doubles.portfolio).toHaveBeenCalledTimes(1);
    const [asked] = doubles.portfolio.mock.calls[0]! as [{ parts?: string; admit?: () => Promise<boolean> }];
    expect(asked).not.toHaveProperty('parts');
    expect(await asked.admit!()).toBe(false);
  });
  it('a composer that cannot be loaded or throws is an unread value', async () => {
    doubles.broken = true;
    doubles.portfolio.mockRejectedValue(new Error('https://key@host'));
    expect(await codes({})).toEqual(['YIELD_SOURCE_UNAVAILABLE', 'PORTFOLIO_UNAVAILABLE']);
  });
});
