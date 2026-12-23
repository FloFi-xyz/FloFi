// SPDX-License-Identifier: AGPL-3.0-only
/** BUILD-FLOFI-DEFI-INTELLIGENCE-001 (C05): what the condition editor offers: one list per network, the provider searched only when it has more, and the owner's own wallet only when asked. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HookHarness } from '../test-utils/hook-harness';
import type { ConditionMarket } from '../app/automation-reads';
import { MARKET_SEARCH_DEBOUNCE_MS, useConditionMarkets, useOwnerPortfolio } from './condition-sources';

const f = vi.hoisted(() => ({ markets: vi.fn(), snapshot: vi.fn() }));
vi.mock('react', async original => ({ ...await original<typeof import('react')>(), ...(await import('../test-utils/hook-harness')).hookMocks }));
vi.mock('../app/automation-reads', () => ({ conditionMarkets: f.markets }));
vi.mock('./portfolio-snapshot', () => ({ loadPortfolioSnapshot: f.snapshot }));
const market = (id: string, symbol: string, protocolName = 'Aave V3', note: string | null = null) => ({ id, symbol, protocolName, note }) as ConditionMarket;
const flush = async () => { for (let i = 0; i < 6; i++) await Promise.resolve(); };
let host: HookHarness;
beforeEach(() => { vi.useFakeTimers(); host = new HookHarness(); f.markets.mockReset(); f.snapshot.mockReset(); });
afterEach(() => { host.unmount(); vi.useRealTimers(); });

describe('useConditionMarkets', () => {
  const list = (network: string, typed = '') => host.render(() => useConditionMarkets(network, typed));
  it('reads a network once and finds a market in it by asset, protocol or note, without another request', async () => {
    f.markets.mockResolvedValue({ markets: [market('a', 'USDC'), market('b', 'USDC', 'Jupiter Lend', 'Earn'), market('c', 'WETH')], more: false, complete: true });
    expect(list('base').status).toBe('loading'); await flush();
    expect(list('base').markets.map(item => item.id)).toEqual(['a', 'b', 'c']); expect(list('base', 'usdc jupiter').markets.map(item => item.id)).toEqual(['b']); expect(list('base', 'earn').markets).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(MARKET_SEARCH_DEBOUNCE_MS * 2); expect(f.markets).toHaveBeenCalledExactlyOnceWith('base', '', expect.any(AbortSignal));
    list('solana'); expect(f.markets).toHaveBeenCalledTimes(2); expect(f.markets.mock.calls[0]![2].aborted).toBe(true);
  });
  it('searches the provider’s longer list only when there is one, once typing settles, and shows each market once', async () => {
    f.markets.mockImplementation(async (_network: string, search: string) => search ? { markets: [market('a', 'USDC'), market('z', 'USDC', 'Example Vaults')], more: false, complete: true } : { markets: [market('a', 'USDC')], more: true, complete: true });
    list('base'); await flush(); list('base', 'us'); list('base', 'usd'); expect(list('base', 'usdc').status).toBe('loading'); await vi.advanceTimersByTimeAsync(MARKET_SEARCH_DEBOUNCE_MS); await flush();
    expect(list('base', 'usdc')).toMatchObject({ status: 'ready', markets: [{ id: 'a' }, { id: 'z' }] }); expect(f.markets.mock.calls.map(call => call[1])).toEqual(['', 'usdc']);
  });
  it('a list that could not be read is unavailable, not empty, and is asked for again on request; no network asks nothing', async () => {
    f.markets.mockRejectedValueOnce(new Error('MARKET_REQUEST_LIMITED')).mockResolvedValue({ markets: [market('a', 'USDC')], more: false, complete: true });
    list('base'); await flush(); expect(list('base').status).toBe('unavailable'); list('base').retry(); list('base'); await flush(); expect(list('base')).toMatchObject({ status: 'ready', markets: [{ id: 'a' }] });
    host.unmount(); host = new HookHarness(); f.markets.mockClear(); list(''); await flush(); expect(f.markets).not.toHaveBeenCalled();
  });
});
describe('a search of the provider’s longer list', () => {
  const base = { markets: [market('a', 'USDC')], more: true, complete: true }, typed = (words: string) => host.render(() => useConditionMarkets('base', words));
  const search = async (words: string) => { typed(''); await flush(); typed(words); await vi.advanceTimersByTimeAsync(MARKET_SEARCH_DEBOUNCE_MS); await flush(); return typed(words); };
  it('that was refused or failed is not "nothing found": what is known stays, and only the search is asked again', async () => {
    let refuse = true; f.markets.mockImplementation(async (_network: string, words: string) => { if (!words) return base; if (refuse) throw new Error('MARKET_REQUEST_LIMITED'); return { markets: [market('m', 'WETH', 'Morpho')], more: false, complete: true }; });
    const failed = await search('morpho'); expect(failed).toMatchObject({ status: 'ready', search: 'FAILED', markets: [], complete: true }); expect(typed('usd')).toMatchObject({ markets: [{ id: 'a' }] });
    typed('morpho'); await vi.advanceTimersByTimeAsync(MARKET_SEARCH_DEBOUNCE_MS); await flush(); refuse = false; f.markets.mockClear(); typed('morpho').retry(); expect(typed('morpho').status).toBe('loading');
    await vi.advanceTimersByTimeAsync(MARKET_SEARCH_DEBOUNCE_MS); await flush(); expect(typed('morpho')).toMatchObject({ status: 'ready', search: 'DONE', markets: [{ id: 'm' }] }); expect(f.markets.mock.calls.map(call => call[1])).toEqual(['morpho']);
  });
  it('that missed a source says so, and one with more answers than it lists does too', async () => {
    f.markets.mockImplementation(async (_network: string, words: string) => words ? { markets: [], more: false, complete: false } : base); expect(await search('morpho')).toMatchObject({ search: 'DONE', complete: false, more: false, markets: [] });
    host.unmount(); host = new HookHarness(); f.markets.mockImplementation(async (_network: string, words: string) => words ? { markets: [market('b', 'USDC')], more: true, complete: true } : base); expect(await search('usdc')).toMatchObject({ search: 'DONE', complete: true, more: true });
  });
  it('asks again for a list whose source was down, once the person asks', async () => {
    f.markets.mockResolvedValueOnce({ markets: [], more: false, complete: false }).mockResolvedValue({ markets: [market('a', 'USDC')], more: false, complete: true }); typed(''); await flush(); expect(typed('').complete).toBe(false);
    typed('').retry(); typed(''); await flush(); expect(typed('')).toMatchObject({ complete: true, markets: [{ id: 'a' }] });
  });
  it('is not sent for words it does not take, and says that; a list that is whole is never searched', async () => {
    f.markets.mockResolvedValue(base); for (const words of ['é', 'm', 'aave/usdc']) expect(await search(words), words).toMatchObject({ status: 'ready', search: 'NOT_SENT', more: true });
    expect(typed('')).toMatchObject({ search: 'NONE', more: true }); host.unmount(); host = new HookHarness(); f.markets.mockClear(); f.markets.mockResolvedValue({ ...base, more: false }); expect(await search('é')).toMatchObject({ search: 'NONE', markets: [] });
    expect(f.markets).toHaveBeenCalledOnce();
  });
  it('keeps what the server found by a protocol’s own name, whatever its shown name is', async () => {
    f.markets.mockImplementation(async (_network: string, words: string) => words ? { markets: [market('v', 'WETH', 'Example Vaults')], more: false, complete: true } : { ...base, markets: [market('w', 'USDC', 'Example Vaults')] });
    expect((await search('example-vaults')).markets.map(item => item.id)).toEqual(['w', 'v']);
  });
});
describe('useOwnerPortfolio', () => {
  const owner = { namespace: 'solana' as const, address: 'So1' }, read = (enabled: boolean, account = 'acct', wallet: Parameters<typeof useOwnerPortfolio>[0] = owner) => host.render(() => useOwnerPortfolio(wallet, account, enabled));
  it('asks for the owner’s own wallet only while the condition needs it, and never keeps one session’s answer for another', async () => {
    f.snapshot.mockResolvedValue({ ok: true, snapshot: { rows: [] } }); expect(read(false).status).toBe('idle'); expect(f.snapshot).not.toHaveBeenCalled();
    expect(read(true).status).toBe('loading'); expect(f.snapshot).toHaveBeenCalledExactlyOnceWith('acct', { evm: null, solana: 'So1', bitcoin: null }); await flush(); expect(read(true)).toMatchObject({ status: 'ready', snapshot: { rows: [] } });
    expect(read(true, 'other')).toMatchObject({ status: 'loading', snapshot: null }); expect(read(true, 'other', { namespace: 'eip155', address: '0x1' })).toMatchObject({ status: 'loading', snapshot: null });
    expect(f.snapshot).toHaveBeenLastCalledWith('other', { evm: '0x1', solana: null, bitcoin: null });
  });
  it('a refused or failed read is unavailable, and can be asked again', async () => {
    f.snapshot.mockResolvedValueOnce({ ok: false, code: 'PORTFOLIO_BUSY' }).mockRejectedValueOnce(new Error('x')); read(true); await flush(); expect(read(true).status).toBe('unavailable'); read(true).retry(); read(true); await flush(); expect(read(true).status).toBe('unavailable'); expect(f.snapshot).toHaveBeenCalledTimes(2);
  });
});
