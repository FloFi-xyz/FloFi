// SPDX-License-Identifier: AGPL-3.0-only
/** BUILD-FLOFI-DEFI-INTELLIGENCE-001: the deployment's own wiring of condition readings (`runtime.ts`), with both composers doubled: no network, no database. */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Database } from '@defi-workflow-engine/cloud-runtime';
import { OWNER_A, scriptedPrices } from './automation.test-harness.ts';
import { apy, balance } from './expression.test-harness.ts';
import { automationLogger } from './log.ts';
import { automationWorkRuntime } from './runtime.ts';

const doubles = vi.hoisted(() => ({ portfolio: vi.fn(), byId: vi.fn(), envs: [] as unknown[], broken: false }));
vi.mock('../server/portfolio-service.ts', () => ({ readPortfolioSnapshot: doubles.portfolio }));
vi.mock('../server/yield-service.ts', () => ({ yieldService: (env: unknown) => {
  if (doubles.broken) throw new Error('module failed at /srv/secret');
  doubles.envs.push(env);
  return { byId: doubles.byId, markets: vi.fn(), history: vi.fn() };
} }));
const settings = { origin: 'https://flofi.test', price: { kind: 'off' as const } }, now = new Date('2026-10-08T10:00:00Z');
const runtime = (env: Record<string, string>, seams = {}) => automationWorkRuntime(env, settings, { db: {} as Database, tenantId: 'default' }, automationLogger(null), () => now, seams).conditions!;
const codes = async (env: Record<string, string>) => [...(await runtime(env).observe({ owner: OWNER_A, predicates: [apy('a', 'LT', '4'), balance('b', 'GT', '1')], now })).values()].map(r => r.ok ? r.value : r.code);
beforeEach(() => { doubles.portfolio.mockReset().mockResolvedValue({ ok: false, code: 'PORTFOLIO_BUSY' }); doubles.byId.mockReset().mockResolvedValue({ markets: [], total: 0, sources: [], observedAt: now.toISOString() }); doubles.envs.length = 0; doubles.broken = false; });

describe('the condition readings of a deployment', () => {
  it('offers yields and the owner\'s wallet, and a TVL change only with a provider that has history', () => {
    const offered = (env: Record<string, string>) => [...runtime(env).metrics()];
    expect(offered({})).toEqual(expect.arrayContaining(['APY', 'TVL', 'BALANCE', 'HEALTH_FACTOR', 'NET_USD']));
    for (const env of [{}, { FLOFI_YIELD_PROVIDER: 'off' }, { FLOFI_YIELD_PROVIDER: 'defillama-pro' }, { FLOFI_YIELD_PROVIDER: 'defillama-pro', FLOFI_DEFILLAMA_API_KEY: 'short' }, { FLOFI_YIELD_PROVIDER: 'other' }] as Record<string, string>[]) expect(offered(env)).not.toContain('TVL_CHANGE');
    for (const env of [{ FLOFI_YIELD_PROVIDER: 'defillama-free' }, { FLOFI_YIELD_PROVIDER: 'defillama-pro', FLOFI_DEFILLAMA_API_KEY: 'x'.repeat(16) }] as Record<string, string>[]) expect(offered(env)).toContain('TVL_CHANGE');
    expect(offered({})).not.toContain('IN_RANGE');
  });
  it('asks for exactly the rule owner\'s wallet, in this environment, and loads nothing before it is needed', async () => {
    const env = {}, watch = runtime(env);
    expect(doubles.envs).toEqual([]);
    expect(await codes(env)).toEqual(['YIELD_SOURCE_UNAVAILABLE', 'PORTFOLIO_BUSY']);
    expect(doubles.portfolio.mock.calls).toEqual([[{ wallets: [{ namespace: 'eip155', address: OWNER_A.address, verified: true, origin: 'ACCOUNT' }], env }]]);
    expect(doubles.envs).toEqual([env]);
    // One observer per environment, so every rule of the process shares its reads; a test's own sources never enter it.
    expect(runtime(env)).toBe(watch);
    expect(runtime(env, { price: scriptedPrices().source })).not.toBe(watch);
    expect([...runtime(env, { price: scriptedPrices().source }).metrics()]).toEqual(['PRICE', 'PRICE_CHANGE', 'PRICE_DIFFERENCE']);
  });
  it('a composer that cannot be loaded or throws is an unread value', async () => {
    doubles.broken = true;
    doubles.portfolio.mockRejectedValue(new Error('https://key@host'));
    expect(await codes({})).toEqual(['YIELD_SOURCE_UNAVAILABLE', 'PORTFOLIO_UNAVAILABLE']);
  });
});
