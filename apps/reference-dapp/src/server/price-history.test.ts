// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it, vi } from 'vitest';
import { DAY_MS } from '../domain/price-series';
import { createPriceHistory, dailyCloses } from './price-history';

const TODAY = 20_000, NOON = TODAY * DAY_MS + DAY_MS / 2, env = { COINGECKO_API_KEY: 'not-a-real-key' };
const chart = (last = TODAY, days = 5) => ({ prices: [...Array.from({ length: days }, (_, i) => [(last - days + 1 + i) * DAY_MS, 100 + i]), [last * DAY_MS + 3_600_000, 999]] });
const ETH = { asset: 'ETH' } as const, TOKEN = { asset: 'TOKEN', token: { network: 'base', mint: '0x' + 'a'.repeat(40), decimals: 18, symbol: 'X' } } as const;
function port(answer: () => Response, clock = { at: NOON }) {
  const fetcher = vi.fn(async (_url: string, _init: RequestInit) => { void _url; void _init; return answer(); });
  return { fetcher, clock, history: createPriceHistory({ env, fetcher, now: () => clock.at })! };
}

describe('the daily closes of an asset', () => {
  it('are the prices at midnight UTC alone: the price of now is none of them', () => {
    expect(dailyCloses(chart())).toEqual([0, 1, 2, 3, 4].map(i => ({ day: TODAY - 4 + i, price: 100 + i })));
    for (const wrong of [null, {}, { prices: 'x' }, { prices: [[1, 2, 3]] }, { prices: [[DAY_MS, '5']] }, { prices: [[DAY_MS, 0]] }, { prices: [[DAY_MS, 5], [DAY_MS, 6]] }]) expect(dailyCloses(wrong)).toBeNull();
  });
  it('are asked once a day for each asset, by the coin or the exact address, whoever asks', async () => {
    const { history, fetcher, clock } = port(() => Response.json(chart()));
    const [first, second] = await Promise.all([history.daily(ETH), history.daily(ETH)]);
    expect(first).toMatchObject({ ok: true, source: 'COINGECKO' }); expect(second).toBe(first);
    await history.daily(TOKEN); clock.at += 11 * 3_600_000; await history.daily(ETH);
    expect(fetcher.mock.calls.map(([url]) => new URL(url).pathname.replace('/api/v3', ''))).toEqual(['/coins/ethereum/market_chart', `/coins/base/contract/${TOKEN.token.mint}/market_chart`]);
    expect(fetcher.mock.calls[0]![0]).toContain('interval=daily'); expect(fetcher.mock.calls[0]![0]).not.toContain('not-a-real-key');
    // The next day's close can be there: asked again.
    clock.at = (TODAY + 1) * DAY_MS + 21 * 60_000; await history.daily(ETH); expect(fetcher).toHaveBeenCalledTimes(3);
  });
  it('have a closed reason when there are none, and a refusal pauses every one of them', async () => {
    expect(await port(() => new Response('', { status: 404 })).history.daily(TOKEN)).toEqual({ ok: false, code: 'PRICE_NOT_STATED' });
    expect(await port(() => new Response('not json')).history.daily(ETH)).toEqual({ ok: false, code: 'HISTORY_UNAVAILABLE' });
    const limited = port(() => new Response('', { status: 429 }));
    expect(await limited.history.daily(ETH)).toEqual({ ok: false, code: 'HISTORY_UNAVAILABLE' }); expect(await limited.history.daily(TOKEN)).toEqual({ ok: false, code: 'HISTORY_UNAVAILABLE' });
    expect(limited.fetcher).toHaveBeenCalledTimes(1); expect(createPriceHistory({ env: {} })).toBeNull();
  });
});
