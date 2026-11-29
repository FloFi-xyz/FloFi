// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001 (cards review follow-up): the page's shared Solana lending market read — one read per protocol reused
 * for 30 s, a failure never cached, `forgetSolanaLendingMarkets()` (after the owner's own lending step) drops every read; only the protocol's
 * own well-formed views are kept, and an Aave card never reads here. The server action is a double: no network.
 */
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const action = vi.hoisted(() => ({ readSolanaLendingMarketsAction: vi.fn() }));
vi.mock('../app/solana-lending-action', () => action);
import { forgetSolanaLendingMarkets, readSolanaLendingMarkets, solanaLendingMarketsOf, useSolanaLendingMarkets } from './solana-lending-reads';

const view = (protocol: string, marketId: string) => ({ protocol, marketId, market: 'm', asset: { mint: 'x', decimals: 6 }, operations: ['supply'], status: 'ACTIVE', provenance: 'MOCKED' });
const ok = (markets: unknown[], unavailable: unknown[] = []) => ({ ok: true, value: { markets, unavailable } });
beforeEach(() => { forgetSolanaLendingMarkets(); action.readSolanaLendingMarketsAction.mockReset(); vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(Date.parse('2026-11-29T04:00:00.000Z')); });
afterEach(() => { vi.useRealTimers(); forgetSolanaLendingMarkets(); });

describe('the shared Solana lending market read (client)', () => {
  it('reuses one protocol read for 30 s, reads again after it, and asks the server for that protocol only', async () => {
    action.readSolanaLendingMarketsAction.mockResolvedValue(ok([view('kamino-lend', 'kamino-main-usdc')]));
    const first = await readSolanaLendingMarkets('kamino-lend', false);
    expect(first).toEqual({ markets: [view('kamino-lend', 'kamino-main-usdc')], failed: false, code: null });
    await readSolanaLendingMarkets('kamino-lend', false);
    expect(action.readSolanaLendingMarketsAction).toHaveBeenCalledTimes(1);
    expect(action.readSolanaLendingMarketsAction).toHaveBeenCalledWith(['kamino-lend']);
    vi.setSystemTime(Date.parse('2026-11-29T04:00:29.000Z'));
    await readSolanaLendingMarkets('kamino-lend', false);
    expect(action.readSolanaLendingMarketsAction).toHaveBeenCalledTimes(1);
    vi.setSystemTime(Date.parse('2026-11-29T04:00:31.000Z'));
    await readSolanaLendingMarkets('kamino-lend', false);
    expect(action.readSolanaLendingMarketsAction).toHaveBeenCalledTimes(2);
    // A retry ("fresh") always reads, and another protocol has its own read.
    await readSolanaLendingMarkets('kamino-lend', true);
    await readSolanaLendingMarkets('jupiter-lend', false);
    expect(action.readSolanaLendingMarketsAction.mock.calls.map(call => call[0])).toEqual([['kamino-lend'], ['kamino-lend'], ['kamino-lend'], ['jupiter-lend']]);
  });

  it('never caches a failure (a closed code, a protocol reported unavailable, a thrown action), and forget drops every read', async () => {
    action.readSolanaLendingMarketsAction.mockResolvedValueOnce({ ok: false, code: 'KAMINO_LENDING_PUBLIC_MAINNET_NOT_ENABLED' });
    expect(await readSolanaLendingMarkets('kamino-lend', false)).toEqual({ markets: null, failed: true, code: 'KAMINO_LENDING_PUBLIC_MAINNET_NOT_ENABLED' });
    action.readSolanaLendingMarketsAction.mockResolvedValueOnce(ok([], [{ protocol: 'kamino-lend', reason: 'SOLANA_LENDING_READ_TIMEOUT' }]));
    expect(await readSolanaLendingMarkets('kamino-lend', false)).toEqual({ markets: null, failed: true, code: 'SOLANA_LENDING_READ_TIMEOUT' });
    action.readSolanaLendingMarketsAction.mockRejectedValueOnce(new Error('network down'));
    expect(await readSolanaLendingMarkets('kamino-lend', false)).toEqual({ markets: null, failed: true, code: null });
    action.readSolanaLendingMarketsAction.mockResolvedValue(ok([view('kamino-lend', 'kamino-main-sol')]));
    await readSolanaLendingMarkets('kamino-lend', false);
    expect(action.readSolanaLendingMarketsAction).toHaveBeenCalledTimes(4);
    await readSolanaLendingMarkets('kamino-lend', false);
    expect(action.readSolanaLendingMarketsAction).toHaveBeenCalledTimes(4);
    forgetSolanaLendingMarkets();
    await readSolanaLendingMarkets('kamino-lend', false);
    expect(action.readSolanaLendingMarketsAction).toHaveBeenCalledTimes(5);
  });

  it('keeps only the protocol\'s own well-formed views (never repaired); an Aave card never reads; a mounted reader starts as loading, claiming nothing', () => {
    const read = solanaLendingMarketsOf(ok([view('kamino-lend', 'a'), view('jupiter-lend', 'b'), { ...view('kamino-lend', 'c'), provenance: 'GUESSED' }, 'junk']), 'kamino-lend');
    expect(read.markets!.map(m => m.marketId)).toEqual(['a']);
    expect(solanaLendingMarketsOf({ markets: 'all' }, 'kamino-lend')).toEqual({ markets: null, failed: true, code: null });
    expect(solanaLendingMarketsOf({ ok: false, code: 'not a code' }, 'kamino-lend')).toEqual({ markets: null, failed: true, code: null });
    const probe = (protocol: string) => renderToStaticMarkup(createElement(() => createElement('span', null, JSON.stringify(useSolanaLendingMarkets(protocol)))));
    expect(probe('aave-v3')).toBe('<span>null</span>');
    expect(probe('kamino-lend')).toContain('&quot;loading&quot;:true');
    expect(probe('kamino-lend')).toContain('&quot;markets&quot;:null');
    expect(action.readSolanaLendingMarketsAction).not.toHaveBeenCalled();
  });
});
