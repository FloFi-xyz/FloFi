// SPDX-License-Identifier: AGPL-3.0-only
// CG-004: the chat's read-only market actions validate what the browser sends and answer the chat's view or a closed code (never upstream text).
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SOLANA_MAINNET_CHAIN } from '@defi-workflow-engine/action-registry';

const discovery = { trending: vi.fn(), newPools: vi.fn(), search: vi.fn(), screen: vi.fn() };
const research = vi.fn();
vi.mock('../server/market-discovery', () => ({ marketDiscovery: discovery }));
vi.mock('../server/token-intelligence', () => ({ tokenIntelligence: { research } }));
// CG-009: the existing public request limiter (its own PostgreSQL suite covers the counter); here: whether a read is admitted.
const admission = vi.fn(async (...args: unknown[]) => { void args; return true; });
vi.mock('next/headers', () => ({ headers: async () => new Headers() }));
vi.mock('../server/platform-state-host', () => ({ platformStateHost: async () => { throw new Error('not used'); } }));
// The request costs are the real ones (`marketDiscoveryCost`, `marketResearchCost`, shared with the web agent's market tools); only admission is faked.
vi.mock('../server/public-request-limit', async original => ({ ...await original<typeof import('../server/public-request-limit')>(), publicRequestAllowed: admission,
  WEB_MARKET_LIMIT: { scope: 'market', perMinute: 96 }, webMarketDeploymentLimit: () => ({ scope: 'market-all', perMinute: 24, shared: true }) }));
const { discoverMarketAction, researchTokenAction } = await import('./market-intelligence-action');

const MINT = '8J69rbLTzWWgUJziFY8jeu5tDwEPBwUz4pKBMr5rpump';
const RESULT = { mode: 'trending', chain: SOLANA_MAINNET_CHAIN, network: 'solana', pools: [], tokens: [], sources: [], retrievedAt: '2026-12-10T12:00:00.000Z', stale: false,
  degraded: false, counts: { scanned: 0, matched: 0, returned: 0, excludedByCriteria: 0, excludedForUnstated: 0 },
  coverage: { kind: 'UNFILTERED_LIST', comprehensive: false, appliedLocally: [], providerFiltering: 'NOT_APPLICABLE', morePages: false } };
beforeEach(() => { vi.clearAllMocks(); admission.mockResolvedValue(true); });

describe('discoverMarketAction', () => {
  it('refuses a malformed ask before any read', async () => {
    for (const ask of [null, 'trending', { mode: 'all' }, { mode: 'search' }, { mode: 'search', query: 'x'.repeat(61) }, { mode: 'trending', query: 'x' },
      { mode: 'screen', criteria: { liquidityUsd: { min: 5, max: 1 } } }, { mode: 'screen', sort: { by: 'risk' } }, { mode: 'new', extra: 1 }])
      expect(await discoverMarketAction(ask), JSON.stringify(ask)).toEqual({ ok: false, code: 'MARKET_REQUEST_INVALID' });
    expect(Object.values(discovery).every(fn => fn.mock.calls.length === 0)).toBe(true);
  });
  it('reads Solana only, with bounded pages and rows, and answers the chat view', async () => {
    discovery.screen.mockResolvedValue({ kind: 'EMPTY', result: { ...RESULT, mode: 'screen' } });
    const answer = await discoverMarketAction({ mode: 'screen', criteria: { liquidityUsd: { min: 100_000 } } });
    expect(discovery.screen).toHaveBeenCalledWith({ chain: SOLANA_MAINNET_CHAIN, criteria: { liquidityUsd: { min: 100_000 } }, pages: 2, limit: 20 });
    expect(answer).toMatchObject({ ok: true, value: { mode: 'screen', outcome: 'EMPTY', rows: [] } });
    discovery.search.mockResolvedValue({ kind: 'OK', result: { ...RESULT, mode: 'search' } });
    await discoverMarketAction({ mode: 'search', query: ' WOJAK ' });
    expect(discovery.search).toHaveBeenCalledWith({ chain: SOLANA_MAINNET_CHAIN, query: 'WOJAK', pages: 1, limit: 20 });
  });
  it('answers a failed read with its closed code', async () => {
    discovery.trending.mockResolvedValue({ kind: 'UNAVAILABLE', reason: 'RATE_LIMITED', status: 429, retryAfterMs: 1000, sources: [] });
    expect(await discoverMarketAction({ mode: 'trending' })).toEqual({ ok: false, code: 'MARKET_DATA_RATE_LIMITED' });
    discovery.newPools.mockRejectedValue(new Error('upstream said: secret'));
    expect(await discoverMarketAction({ mode: 'new' })).toEqual({ ok: false, code: 'MARKET_DATA_UNAVAILABLE' });
  });
});

describe('researchTokenAction', () => {
  it('reads an exact Solana mint only', async () => {
    for (const address of [null, 'WOJAK', '0x2222222222222222222222222222222222222222', `${MINT}0`]) expect(await researchTokenAction(address)).toEqual({ ok: false, code: 'MARKET_REQUEST_INVALID' });
    expect(research).not.toHaveBeenCalled();
  });
  it('maps not found and unavailable to closed codes', async () => {
    research.mockResolvedValueOnce({ kind: 'NOT_FOUND', identity: {}, sections: [] });
    expect(await researchTokenAction(MINT)).toEqual({ ok: false, code: 'MARKET_TOKEN_NOT_FOUND' });
    expect(research).toHaveBeenCalledWith({ chain: SOLANA_MAINNET_CHAIN, address: MINT });
    research.mockResolvedValueOnce({ kind: 'UNAVAILABLE', identity: {}, plan: null, sections: [{ section: 'market', outcome: 'UNAVAILABLE', reason: 'NOT_CONFIGURED' }] });
    expect(await researchTokenAction(MINT)).toEqual({ ok: false, code: 'MARKET_DATA_NOT_CONFIGURED' });
  });
});

describe('CG-009 admission: neither one caller nor many together spend the shared CoinGecko allowance', () => {
  const admissions = () => admission.mock.calls.map(call => [(call[1] as { scope: string }).scope, call[4]]);
  it('admits each well-formed read per address and then for the deployment, at the cost of its upstream requests, before CoinGecko is asked', async () => {
    discovery.trending.mockResolvedValue({ kind: 'OK', result: RESULT });
    discovery.screen.mockResolvedValue({ kind: 'OK', result: RESULT });
    research.mockResolvedValue({ kind: 'NOT_FOUND', identity: {}, sections: [] });
    await discoverMarketAction({ mode: 'trending' });
    expect(admissions()).toEqual([['market', 1], ['market-all', 1]]);
    admission.mockClear();
    await discoverMarketAction({ mode: 'trending', sort: { by: 'volumeUsd' } });
    await discoverMarketAction({ mode: 'screen', criteria: { liquidityUsd: { min: 1000 } } });
    await researchTokenAction(MINT);
    expect(admissions()).toEqual([['market', 2], ['market-all', 2], ['market', 4], ['market-all', 4], ['market', 5], ['market-all', 5]]);
    // A paid plan also reads holders, the token's own chart and trades, and the filter across all pools.
    admission.mockClear();
    vi.stubEnv('COINGECKO_API_PLAN', 'pro');
    try {
      await discoverMarketAction({ mode: 'screen', criteria: { liquidityUsd: { min: 1000 } } });
      await researchTokenAction(MINT);
      expect(admissions()).toEqual([['market', 6], ['market-all', 6], ['market', 8], ['market-all', 8]]);
    } finally { vi.unstubAllEnvs(); }
  });
  it('a caller over their own budget takes nothing from the deployment budget', async () => {
    admission.mockResolvedValueOnce(false);
    expect(await researchTokenAction(MINT)).toEqual({ ok: false, code: 'MARKET_REQUEST_LIMITED' });
    expect(admissions()).toEqual([['market', 5]]);
    admission.mockClear();
    admission.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    expect(await discoverMarketAction({ mode: 'new' })).toEqual({ ok: false, code: 'MARKET_REQUEST_LIMITED' });
    expect(discovery.newPools).not.toHaveBeenCalled();
  });
  it('a refused read answers MARKET_REQUEST_LIMITED and asks nothing upstream; a malformed request is refused before it is counted', async () => {
    admission.mockResolvedValue(false);
    expect(await discoverMarketAction({ mode: 'search', query: 'wojak' })).toEqual({ ok: false, code: 'MARKET_REQUEST_LIMITED' });
    expect(await researchTokenAction(MINT)).toEqual({ ok: false, code: 'MARKET_REQUEST_LIMITED' });
    expect(Object.values(discovery).every(fn => fn.mock.calls.length === 0) && research.mock.calls.length === 0).toBe(true);
    admission.mockClear();
    expect(await discoverMarketAction({ mode: 'all' })).toEqual({ ok: false, code: 'MARKET_REQUEST_INVALID' });
    expect(await researchTokenAction('not-a-mint')).toEqual({ ok: false, code: 'MARKET_REQUEST_INVALID' });
    expect(admission).not.toHaveBeenCalled();
  });
});
