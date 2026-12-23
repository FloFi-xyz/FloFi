// SPDX-License-Identifier: AGPL-3.0-only
/** BUILD-FLOFI-DEFI-INTELLIGENCE-001 (C05): the yield markets a condition can name. Every figure here is invented. */
import { AAVE_V3_MARKETS } from '@defi-workflow-engine/action-registry';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { YieldMarket, YieldMarketsResult, YieldQuery, YieldSourceStatus } from '../../../../domain/yield-market';

const f = vi.hoisted(() => ({ byId: vi.fn(), markets: vi.fn(), allowed: vi.fn() }));
vi.mock('../../../../server/yield-service', () => ({ yieldService: () => ({ byId: f.byId, markets: f.markets }) }));
vi.mock('../../../../server/platform-state-host', () => ({ platformStateHost: vi.fn() }));
vi.mock('../../../../server/public-request-limit', () => ({ WEB_MARKET_LIMIT: { scope: 'market' }, webMarketDeploymentLimit: () => ({ scope: 'market-all' }), publicRequestAllowed: f.allowed }));
const { GET } = await import('./route');
const AT = '2027-01-05T10:00:00Z', POOL = 'defillama:00000000-0000-4000-8000-000000000001';
const market = (id: string, patch: Partial<YieldMarket> = {}): YieldMarket => ({ id, source: id.startsWith('defillama') ? 'DEFILLAMA' : 'FLOFI_ONCHAIN', providerId: null, protocol: 'aave-v3', protocolName: 'Aave V3', network: 'base', symbol: 'USDC', tokens: [], address: '0xpool',
  category: 'LENDING', note: null, apy: '4', apyBase: '4', apyReward: null, borrowApy: '5', apyMean30d: null, tvlUsd: '100', tvlBasis: 'SUPPLIED', stablecoin: true, outlier: false, observedAt: AT, retrievedAt: AT,
  execution: { kind: 'CLOSED_NOW', reason: 'SUPPLY_CAP_REACHED' }, ...patch });
const source = (status: YieldSourceStatus['status'], name: YieldSourceStatus['source'] = 'DEFILLAMA'): YieldSourceStatus => ({ source: name, status, code: null, retrievedAt: AT });
const answer = (markets: YieldMarket[], sources = [source('OK', 'FLOFI_ONCHAIN'), source('DISABLED')], total = markets.length): YieldMarketsResult => ({ markets, total, sources, observedAt: AT });
const get = (query: string, headers: Record<string, string> = { 'sec-fetch-site': 'same-origin' }) => GET(new Request(`https://flofi.test/api/automations/markets${query}`, { headers }));
beforeEach(() => { f.allowed.mockReset().mockResolvedValue(true); f.markets.mockReset().mockResolvedValue(answer([])); f.byId.mockReset().mockImplementation(async (ids: string[]) => answer(ids.slice(0, 2).map((id, i) => market(id, { tvlUsd: i ? '900' : null })))); });

describe('GET /api/automations/markets', () => {
  it('lists every market FloFi reads itself on the network, the largest first, with public figures only', async () => {
    const response = await get('?network=base'), registered = AAVE_V3_MARKETS.find(item => item.chain === 'eip155:8453')!.reserves.length, body = await response.json();
    expect(f.byId.mock.calls[0]![0]).toHaveLength(registered); expect(body.value).toMatchObject({ more: false, complete: true }); expect(body.value.markets.map((item: { tvlUsd: string }) => item.tvlUsd)).toEqual(['900', null]);
    expect(Object.keys(body.value.markets[0]).toSorted()).toEqual(['apy', 'executable', 'id', 'network', 'note', 'observedAt', 'protocol', 'protocolName', 'retrievedAt', 'source', 'symbol', 'tvlBasis', 'tvlUsd']);
    // With no external provider nothing else is asked, whatever is searched.
    expect(f.markets).not.toHaveBeenCalled(); await get('?network=base&search=usdc'); expect(f.markets).not.toHaveBeenCalled(); expect(response.headers.get('cache-control')).toBe('public, max-age=60, s-maxage=60');
  });
  it('adds the provider’s markets where the owner enabled one, by asset or protocol, each market once', async () => {
    f.byId.mockResolvedValue(answer([market('aave-v3:base:0x1')], [source('OK', 'FLOFI_ONCHAIN'), source('OK')])); f.markets.mockImplementation(async (query: YieldQuery) => answer([market(POOL), market('aave-v3:base:0x1')], [source('STALE')], query.protocols ? 2 : 80));
    const body = await (await get('?network=base&search=Example%20Vaults')).json(); expect(body.value.markets.map((item: { id: string }) => item.id).toSorted()).toEqual(['aave-v3:base:0x1', POOL]);
    expect(f.markets.mock.calls.map(([query]) => query)).toEqual([expect.objectContaining({ networks: ['base'], asset: { network: 'base', address: null, symbol: 'Example Vaults' } }), expect.objectContaining({ networks: ['base'], protocols: ['example-vaults'] })]);
    // More exist than are listed, and one source was stale: neither is hidden, and such an answer is not kept.
    expect(body.value).toMatchObject({ more: true, complete: false }); expect((await get('?network=base')).headers.get('cache-control')).toBe('no-store');
  });
  it('spends the public market budget first, per caller and per deployment, and reads nothing over it', async () => {
    f.allowed.mockResolvedValueOnce(true).mockResolvedValueOnce(false); const response = await get('?network=base');
    expect(response.status).toBe(429); expect(await response.json()).toEqual({ ok: false, code: 'MARKET_REQUEST_LIMITED' }); expect(f.byId).not.toHaveBeenCalled(); expect(f.allowed.mock.calls.map(call => call[1].scope)).toEqual(['market', 'market-all']);
  });
  it.each([['?network=base', { 'sec-fetch-site': 'cross-site' }, 403], ['', undefined, 400], ['?network=bitcoin', undefined, 400], ['?network=base&network=solana', undefined, 400], ['?network=base&wallet=0x1', undefined, 400],
    ['?network=base&search=%3Cscript%3E', undefined, 400], [`?network=base&search=${'a'.repeat(41)}`, undefined, 400]] as const)('refuses %s before any read', async (query, headers, status) => {
    const response = await get(query, headers as Record<string, string> | undefined); expect(response.status).toBe(status); expect(f.allowed).not.toHaveBeenCalled(); expect(f.byId).not.toHaveBeenCalled();
  });
  it('a failure is a closed code, never its text', async () => { f.byId.mockRejectedValue(new Error('https://provider.example/key')); const response = await get('?network=solana'); expect(response.status).toBe(503); expect(await response.json()).toEqual({ ok: false, code: 'MARKET_DATA_UNAVAILABLE' }); });
});
