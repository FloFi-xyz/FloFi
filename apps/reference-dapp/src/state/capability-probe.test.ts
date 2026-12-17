// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-PRODUCT-FIX-003 (P06): deployment capability probes are asked once per page and in one action per family. Production: ~45 sequential
 * server actions on a cold /app load (crossChainRouterMode 13×, catalog liquidity mode and info 8× each), ~10 s before the page was idle.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const calls = vi.hoisted(() => ({ capabilities: 0 }));
// FIX-004: the catalog networks' liquidity capabilities come with the page's one deployment capability answer.
vi.mock('./capability-snapshot', () => ({ deploymentCapability: async (key: string) => {
  if (key !== 'catalogLiquidity') throw new Error('CAPABILITY_UNAVAILABLE');
  calls.capabilities += 1; return { 'eip155:8453': { mode: 'live', executionEnabled: true }, 'eip155:42161': { mode: 'live', executionEnabled: true } };
} }));
const { catalogLiquidity, enabledMode, okResult, probeOnce, resetCapabilityProbes } = await import('./capability-probe');

beforeEach(() => { resetCapabilityProbes(); calls.capabilities = 0; });

describe('P06 capability probes', () => {
  it('identical probes share one request, and an enabled answer is reused for the page', async () => {
    const read = vi.fn(async () => 'live' as const);
    expect(await Promise.all([probeOnce('k', read, enabledMode), probeOnce('k', read, enabledMode)])).toEqual(['live', 'live']);
    expect(await probeOnce('k', read, enabledMode)).toBe('live');
    expect(read).toHaveBeenCalledTimes(1);
  });

  it('a failure, a refusal or an answer that may be momentary (off, not ok) is asked again next time', async () => {
    const failing = vi.fn().mockRejectedValueOnce(new Error('BETA_SIGN_IN_REQUIRED')).mockResolvedValue('live');
    await expect(probeOnce('a', failing, enabledMode)).rejects.toThrow('BETA_SIGN_IN_REQUIRED');
    expect(await probeOnce('a', failing, enabledMode)).toBe('live');
    const off = vi.fn().mockResolvedValueOnce('off').mockResolvedValue('live');
    expect(await probeOnce('b', off, enabledMode)).toBe('off');
    expect(await probeOnce('b', off, enabledMode)).toBe('live');
    const info = vi.fn().mockResolvedValueOnce({ ok: false, code: 'X' }).mockResolvedValue({ ok: true, value: { executionEnabled: true } });
    expect(await probeOnce('c', info, okResult)).toEqual({ ok: false, code: 'X' });
    expect(await probeOnce('c', info, okResult)).toMatchObject({ ok: true });
    expect(info).toHaveBeenCalledTimes(2);
  });

  it('the liquidity and position stores read every catalog network from the page\'s capability answer', async () => {
    const [a, b] = await Promise.all([catalogLiquidity(), catalogLiquidity()]);
    expect(a).toEqual(b);
    expect(Object.keys(a).length).toBeGreaterThan(1);
  });
});
