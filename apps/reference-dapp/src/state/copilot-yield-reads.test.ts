// SPDX-License-Identifier: AGPL-3.0-only
/** BUILD-FLOFI-DEFI-INTELLIGENCE-001 (B03): the yield reads a chat makes. No network: the browser's fetch is a double. */
import { describe, expect, it, vi } from 'vitest';
import { answerYieldRead, marketsRead, yieldReadKey, type YieldRead } from '../domain/yield-chat';
import { aaveYieldId } from '../domain/yield-market';
import { yieldFixture } from '../test-utils/yield-chat-fixture';
import { YIELD_TOKENS } from '../test-utils/yield-provider-fixture';
import { askYields, yieldAnswerOf, yieldReader } from './copilot-yield-reads';

const USDC = aaveYieldId('base', YIELD_TOKENS.baseUsdc), READ = marketsRead({ assets: ['USDC'] }, 8), HISTORY: YieldRead = { kind: 'HISTORY', id: USDC, days: 30 }, port = yieldFixture({ provider: true });
const wire = async (read: YieldRead) => JSON.parse(JSON.stringify(await answerYieldRead(port, read))) as Record<string, unknown>;

describe('the browser\'s read', () => {
  it('asks its own server for the markets, with nothing about the person in the body', async () => {
    const fetcher = vi.fn<typeof fetch>(async () => Response.json({ ok: true, value: { any: 1 } })); expect(await askYields({ kind: 'HOLDINGS' }, fetcher)).toEqual({ ok: true, value: { any: 1 } });
    const [url, init] = fetcher.mock.calls[0]!; expect(url).toBe('/api/yields'); expect(init).toMatchObject({ method: 'POST', cache: 'no-store', credentials: 'same-origin' }); expect(init!.body).toBe('{"kind":"HOLDINGS"}');
  });
  it('a refusal, a timeout and a failure each keep a closed code', async () => {
    const code = async (fetcher: () => Promise<Response>) => { const result = await askYields(READ, fetcher as never); return result.ok ? null : result.code; };
    expect(await code(async () => Response.json({ ok: false, code: 'YIELD_REQUEST_LIMITED' }, { status: 429 }))).toBe('YIELD_REQUEST_LIMITED'); expect(await code(async () => { throw new DOMException('x', 'TimeoutError'); })).toBe('YIELD_READ_TIMEOUT'); expect(await code(async () => { throw new TypeError('offline'); })).toBe('YIELD_DATA_UNAVAILABLE'); expect(await code(async () => new Response('<html>'))).toBe('YIELD_DATA_UNAVAILABLE');
  });
});
describe('an answer read back', () => {
  it('is the service\'s, whole, or nothing', async () => {
    const markets = await wire(READ), history = await wire(HISTORY); expect(yieldAnswerOf(markets, READ)).toEqual(markets); expect(yieldAnswerOf(history, HISTORY)).toEqual(history);
    const first = (markets.markets as { markets: object[] }).markets[0]!, broken = (patch: object) => ({ markets: { ...markets.markets as object, markets: [{ ...first, ...patch }] } });
    for (const bad of [null, {}, broken({ id: 'https://evil.example' }), broken({ apy: 4.12 }), broken({ execution: { kind: 'BUY_NOW' } }), broken({ tokens: [1] }), { markets: { ...markets.markets as object, sources: [1] } }]) expect(yieldAnswerOf(bad, READ)).toBeNull();
    expect(yieldAnswerOf(history, { ...HISTORY, id: 'solana-lending:kamino-main-usdc' }), 'another market\'s chart').toBeNull();
  });
  it('joins what this message already read, and one failure never hides another answer', async () => {
    const answer = await wire(READ), read = yieldReader(async asked => asked.kind === 'HISTORY' ? { ok: false, code: 'not a code' } : { ok: true, value: answer }), first = await read(READ), both = await read(HISTORY, first);
    expect(both).toEqual([{ key: yieldReadKey(READ), answer }, { key: yieldReadKey(HISTORY), code: 'YIELD_DATA_UNAVAILABLE' }]); expect(await yieldReader(async () => ({ ok: true, value: {} }))(READ)).toEqual([{ key: yieldReadKey(READ), code: 'YIELD_INVALID_RESPONSE' }]); expect(await yieldReader(async () => { throw new Error('x'); })(READ)).toEqual([{ key: yieldReadKey(READ), code: 'YIELD_DATA_UNAVAILABLE' }]);
  });
});
