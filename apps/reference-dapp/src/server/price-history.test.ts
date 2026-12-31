// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it, vi } from 'vitest';
import { DAY_MS } from '../domain/price-series';
import { createPriceHistory, dailyCloses, deploymentPriceHistory } from './price-history';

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
    // The next day's close can be there: asked again within the hour, each asset at a minute of its own.
    clock.at = (TODAY + 1) * DAY_MS + 61 * 60_000; await history.daily(ETH); expect(fetcher).toHaveBeenCalledTimes(3);
  });
  it('are asked a few at a time, however many rules want them at once', async () => {
    let running = 0, most = 0; const fetcher = vi.fn(async () => { most = Math.max(most, ++running); await new Promise(resolve => setTimeout(resolve, 2)); running -= 1; return Response.json(chart()); });
    const history = createPriceHistory({ env, fetcher, now: () => NOON })!, tokens = Array.from({ length: 11 }, (_, i) => ({ asset: 'TOKEN' as const, token: { ...TOKEN.token, mint: '0x' + String(i).padStart(40, '0') } }));
    expect((await Promise.all(tokens.map(token => history.daily(token)))).every(read => read.ok)).toBe(true); expect([most, fetcher.mock.calls.length]).toEqual([4, 11]);
  });
  it('a person looking at the past never takes what the conditions have left: what is kept is free, and a refusal of theirs is nobody else\'s', async () => {
    let left = false; const fetcher = vi.fn(async () => Response.json(chart())), history = createPriceHistory({ env, fetcher, now: () => NOON, mayBrowse: () => left })!;
    expect(await history.daily(ETH, 'OPEN')).toEqual({ ok: false, code: 'HISTORY_UNAVAILABLE' }); expect(fetcher).not.toHaveBeenCalled();
    expect(await history.daily(ETH)).toMatchObject({ ok: true }); expect(await history.daily(ETH, 'OPEN')).toMatchObject({ ok: true }); expect(fetcher).toHaveBeenCalledTimes(1);
    left = true; expect(await history.daily(TOKEN, 'OPEN')).toMatchObject({ ok: true });
  });
  it('have a closed reason when there are none, and a refusal pauses every one of them', async () => {
    expect(await port(() => new Response('', { status: 404 })).history.daily(TOKEN)).toEqual({ ok: false, code: 'PRICE_NOT_STATED' });
    expect(await port(() => new Response('not json')).history.daily(ETH)).toEqual({ ok: false, code: 'HISTORY_UNAVAILABLE' });
    const limited = port(() => new Response('', { status: 429 }));
    expect(await limited.history.daily(ETH)).toEqual({ ok: false, code: 'HISTORY_UNAVAILABLE' }); expect(await limited.history.daily(TOKEN)).toEqual({ ok: false, code: 'HISTORY_UNAVAILABLE' });
    expect(limited.fetcher).toHaveBeenCalledTimes(1); expect(createPriceHistory({ env: {} })).toBeNull();
  });
});
it('are one history for a process and its environment, whoever reads it: the conditions of the automations and a backtest', () => {
  const one = deploymentPriceHistory(env); expect(one).not.toBeNull(); expect(deploymentPriceHistory(env)).toBe(one); expect(deploymentPriceHistory({ ...env })).not.toBe(one); expect(deploymentPriceHistory({})).toBeNull();
});
