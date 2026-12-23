// SPDX-License-Identifier: AGPL-3.0-only
/** BUILD-FLOFI-DEFI-INTELLIGENCE-001 (B03): the public read behind the chat's yield answers. Every figure here is invented. */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { marketsRead } from '../../../domain/yield-chat';
import { yieldFixture } from '../../../test-utils/yield-chat-fixture';

const f = vi.hoisted(() => ({ allowed: vi.fn(), service: vi.fn() }));
vi.mock('../../../server/yield-service', async original => ({ ...await original<typeof import('../../../server/yield-service')>(), yieldService: f.service }));
vi.mock('../../../server/platform-state-host', () => ({ platformStateHost: vi.fn() }));
vi.mock('../../../server/public-request-limit', () => ({ WEB_MARKET_LIMIT: { scope: 'market' }, webMarketDeploymentLimit: () => ({ scope: 'market-all' }), publicRequestAllowed: f.allowed }));
const { POST } = await import('./route');
const READ = marketsRead({ assets: ['USDC'], networks: ['base'] }, 8);
const post = (body: unknown, headers: Record<string, string> = {}) => POST(new Request('https://flofi.test/api/yields', { method: 'POST', headers: { 'sec-fetch-site': 'same-origin', 'content-type': 'application/json', ...headers }, body: typeof body === 'string' ? body : JSON.stringify(body) }));
beforeEach(() => { f.allowed.mockReset().mockResolvedValue(true); f.service.mockReset().mockReturnValue(yieldFixture()); });

describe('POST /api/yields', () => {
  it('answers with the service\'s own markets, never kept', async () => {
    const response = await post(READ), body = await response.json(); expect(response.status).toBe(200); expect(response.headers.get('cache-control')).toBe('no-store');
    expect(body.value.markets.markets).toMatchObject([{ protocol: 'aave-v3', network: 'base', symbol: 'USDC', apy: '4.1234', source: 'FLOFI_ONCHAIN' }]); expect(JSON.stringify(body)).not.toMatch(/llama\.fi|api[_-]?key/i);
  });
  it('spends the public budgets first, per caller and per deployment, and reads nothing over them', async () => {
    f.allowed.mockResolvedValueOnce(true).mockResolvedValueOnce(false); const response = await post(READ); expect(response.status).toBe(429); expect(await response.json()).toEqual({ ok: false, code: 'YIELD_REQUEST_LIMITED' }); expect(f.service).not.toHaveBeenCalled(); expect(f.allowed.mock.calls.map(call => call[1].scope)).toEqual(['market', 'market-all']);
  });
  it.each([[READ, { 'sec-fetch-site': 'cross-site' }, 403, 'YIELD_CROSS_ORIGIN_REFUSED'], [READ, { 'content-type': 'text/plain' }, 400, 'YIELD_REQUEST_INVALID'], ['{', {}, 400, 'YIELD_REQUEST_INVALID'], [{ kind: 'HOLDINGS', wallet: '0x1' }, {}, 400, 'YIELD_REQUEST_INVALID'], [{ kind: 'IDS', ids: ['x'] }, {}, 400, 'YIELD_REQUEST_INVALID'], [{ ...READ, note: 'x'.repeat(9_000) }, {}, 400, 'YIELD_REQUEST_INVALID']] as const)('refuses %j %j before any read', async (body, headers, status, code) => {
    const response = await post(body, headers); expect(response.status).toBe(status); expect(await response.json()).toEqual({ ok: false, code }); expect(f.allowed).not.toHaveBeenCalled(); expect(f.service).not.toHaveBeenCalled();
  });
  it('a failure is a closed code, never its text', async () => { f.service.mockImplementation(() => { throw new Error('https://provider.example/secret'); }); const response = await post(READ); expect(response.status).toBe(503); expect(await response.json()).toEqual({ ok: false, code: 'YIELD_DATA_UNAVAILABLE' }); });
});
