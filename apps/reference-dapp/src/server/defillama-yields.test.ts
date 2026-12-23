// SPDX-License-Identifier: AGPL-3.0-only
/** No network: every answer comes from a fetch double, in the provider's schema with invented figures (`test-utils/yield-provider-fixture.ts`). */
import { describe, expect, it, vi } from 'vitest';
import { poolId, rawYieldList, rawYieldPoint, rawYieldRow, YIELD_ROWS, type RawYieldRow } from '../test-utils/yield-provider-fixture';
import { createDefiLlamaYields, YIELD_ATTEMPTS, YIELD_FRESH_MS, YIELD_HOLD_MS, YIELD_MAX_STALE_MS, YIELD_PAUSE_MAX_MS, YIELD_PAUSE_MS, yieldProviderMode, type YieldProvider, type YieldProviderEvent } from './defillama-yields';

const KEY = 'unit-test-key-000', FREE = { FLOFI_YIELD_PROVIDER: 'defillama-free' }, PRO = { FLOFI_YIELD_PROVIDER: 'defillama-pro', FLOFI_DEFILLAMA_API_KEY: KEY };
const START = Date.parse('2026-12-23T12:00:00.000Z');
type Answer = Response | Error | ((url: string, init: RequestInit) => Response | Promise<Response>);
const pools = (rows: readonly RawYieldRow[] = Object.values(YIELD_ROWS), headers: Record<string, string> = {}) => () => new Response(JSON.stringify(rawYieldList(rows)), { headers });
const status = (code: number, headers: Record<string, string> = {}) => () => new Response('Forbidden: key unit-test-key-000 at https://upstream.example', { status: code, headers });

function setup(answers: Answer[] | ((url: string, init: RequestInit) => Response | Promise<Response>), env: Record<string, string> = FREE, options: { waitMs?: { cold: number; held: number } } = {}) {
  const clock = { at: START }, calls: { url: string; init: RequestInit }[] = [], events: YieldProviderEvent[] = [], slept: number[] = [];
  const fetcher = vi.fn(async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    const next = typeof answers === 'function' ? answers : answers.shift();
    if (!next) throw new Error('unexpected request');
    if (next instanceof Error) throw next;
    return typeof next === 'function' ? next(url, init) : next;
  });
  const provider = createDefiLlamaYields({ env, fetcher, now: () => clock.at, sleep: async ms => { slept.push(ms); }, report: event => { events.push(event); }, store: new Map(), ...options });
  return { provider, clock, calls, events, slept };
}
const timeout = () => Object.assign(new Error('timed out'), { name: 'TimeoutError' });

describe('configuration', () => {
  it('is off by default and never guesses a mode, and then asks nothing', async () => {
    for (const [env, reason] of [[{}, 'YIELD_PROVIDER_OFF'], [{ FLOFI_YIELD_PROVIDER: 'off' }, 'YIELD_PROVIDER_OFF'], [{ FLOFI_YIELD_PROVIDER: 'defillama' }, 'YIELD_PROVIDER_INVALID'], [{ FLOFI_DEFILLAMA_API_KEY: KEY }, 'YIELD_PROVIDER_OFF'],
      [{ FLOFI_YIELD_PROVIDER: 'defillama-pro' }, 'YIELD_PROVIDER_KEY_MISSING'], [{ FLOFI_YIELD_PROVIDER: 'defillama-pro', FLOFI_DEFILLAMA_API_KEY: 'a b\nc' }, 'YIELD_PROVIDER_KEY_MISSING']] as const) {
      const { provider, calls } = setup([], env as Record<string, string>);
      expect(await provider.pools()).toEqual({ kind: 'DISABLED', reason });
      expect(await provider.chart(poolId(1))).toEqual({ kind: 'DISABLED', reason });
      expect(provider.health()).toMatchObject({ mode: 'off', status: 'DISABLED', code: reason });
      expect(yieldProviderMode(env)).toBe('off');
      expect(calls).toEqual([]);
    }
  });
  it('sends the key only in pro mode, only as a header, to that one host', async () => {
    const free = setup([pools()], { ...FREE, FLOFI_DEFILLAMA_API_KEY: KEY }), pro = setup([pools()], PRO);
    await free.provider.pools(); await pro.provider.pools();
    expect(free.calls[0]!.url).toBe('https://yields.llama.fi/pools');
    expect(JSON.stringify(free.calls)).not.toContain(KEY);
    expect(pro.calls[0]!.url).toBe('https://pro-api.llama.fi/yields/v1/pools');
    expect(pro.calls[0]!.init).toMatchObject({ method: 'GET', cache: 'no-store', redirect: 'error', headers: { 'x-api-key': KEY } });
    expect(pro.calls[0]!.url).not.toContain(KEY);
  });
});

describe('the pool list', () => {
  it('keeps FloFi\'s networks above the floor, and the markets FloFi lends into whatever their size', async () => {
    const small = rawYieldRow(40, { tvlUsd: 99_999.99 }), unknown = rawYieldRow(41, { tvlUsd: null }), other = rawYieldRow(42, { chain: 'Polygon' }), bad = rawYieldRow(43, { apy: 'x' });
    const { provider, events } = setup([pools([YIELD_ROWS.morphoBaseUsdc, YIELD_ROWS.aaveArbitrumUsdce, small, unknown, other, bad])]);
    const read = await provider.pools();
    expect(read).toMatchObject({ kind: 'OK', stale: false, reason: null, retrievedAt: '2026-12-23T12:00:00.000Z' });
    expect(read.kind === 'OK' && read.data.map(row => row.pool)).toEqual([poolId(15), poolId(7)]);
    expect(provider.health()).toEqual({ mode: 'defillama-free', status: 'OK', code: null, retrievedAt: '2026-12-23T12:00:00.000Z', rows: 2, dropped: { otherNetwork: 1, malformed: 1, belowFloor: 2 }, failures: 0, pausedUntil: null });
    expect(events).toEqual([{ endpoint: 'pools', outcome: 'OK', reason: null, status: 200, rows: 2, durationMs: 0 }]);
  });
  it('is asked for once an hour, once for concurrent callers, and revalidated with its ETag', async () => {
    const changed = Object.values(YIELD_ROWS).slice(1);
    const { provider, clock, calls, events } = setup([pools(undefined, { etag: 'W/"abc-1"' }), () => new Response(null, { status: 304 }), pools(changed)]);
    const [first, second] = await Promise.all([provider.pools(), provider.pools()]);
    expect(first).toEqual(second);
    clock.at += YIELD_FRESH_MS - 1; await provider.pools();
    expect(calls).toHaveLength(1);
    expect(calls[0]!.init.headers).not.toHaveProperty('if-none-match');
    clock.at += 1;
    // Unchanged: the data is as old as when it arrived, and says so.
    expect(await provider.pools()).toMatchObject({ kind: 'OK', stale: false, retrievedAt: '2026-12-23T12:00:00.000Z' });
    expect(calls[1]!.init.headers).toMatchObject({ 'if-none-match': 'W/"abc-1"' });
    expect(events.at(-1)).toMatchObject({ outcome: 'NOT_MODIFIED', status: 304 });
    clock.at += YIELD_FRESH_MS;
    const third = await provider.pools();
    expect(third).toMatchObject({ kind: 'OK', retrievedAt: '2026-12-23T14:00:00.000Z' });
    expect(third.kind === 'OK' && third.data.map(row => row.pool)).toEqual(changed.map(row => row.pool));
  });
  it('does not present a list that stopped changing as current', async () => {
    const { provider, clock } = setup((_url, init) => (init.headers as Record<string, string>)['if-none-match'] ? new Response(null, { status: 304 }) : pools(undefined, { etag: '"same"' })());
    await provider.pools();
    for (let hour = 1; hour < 6; hour += 1) { clock.at += YIELD_FRESH_MS; expect((await provider.pools()).kind).toBe('OK'); }
    clock.at = START + YIELD_MAX_STALE_MS;
    expect(await provider.pools()).toMatchObject({ kind: 'UNAVAILABLE' });
  });
  it('rests when the list is too old to show and the source still sends the same one, instead of asking at every question', async () => {
    let etag = '"same"';
    const { provider, clock, calls, events } = setup((_url, init) => (init.headers as Record<string, string>)['if-none-match'] === etag ? new Response(null, { status: 304 }) : pools(undefined, { etag })());
    await provider.pools();
    clock.at = START + YIELD_MAX_STALE_MS;
    for (let asked = 0; asked < 20; asked += 1) { expect(await provider.pools()).toEqual({ kind: 'UNAVAILABLE', reason: 'SOURCE_STALLED' }); clock.at += 1_000; }
    expect(calls).toHaveLength(2);
    expect(events.at(-1)).toMatchObject({ outcome: 'FAILED', reason: 'SOURCE_STALLED', status: 304 });
    // The source answers, so this opens no circuit.
    expect(provider.health()).toMatchObject({ status: 'UNAVAILABLE', code: 'SOURCE_STALLED', failures: 0, pausedUntil: new Date(START + YIELD_MAX_STALE_MS + YIELD_PAUSE_MS).toISOString() });
    etag = '"new"'; clock.at = START + YIELD_MAX_STALE_MS + YIELD_PAUSE_MS;
    expect(await provider.pools()).toMatchObject({ kind: 'OK', stale: false, retrievedAt: new Date(clock.at).toISOString() });
  });
  it('gives the same list sent again in full the age it had, not a new one', async () => {
    const { provider, clock } = setup(() => pools(undefined, { etag: '"same"' })());
    await provider.pools();
    clock.at += YIELD_FRESH_MS;
    expect(await provider.pools()).toMatchObject({ kind: 'OK', stale: false, retrievedAt: '2026-12-23T12:00:00.000Z' });
    clock.at = START + YIELD_MAX_STALE_MS;
    expect(await provider.pools()).toEqual({ kind: 'UNAVAILABLE', reason: 'SOURCE_STALLED' });
  });
  it('waits for a new list as if there were none once the old one can no longer be shown', async () => {
    let first = true;
    const { provider, clock } = setup(async () => { if (!first) await new Promise(resolve => { setTimeout(resolve, 60); }); first = false; return pools()(); }, FREE, { waitMs: { cold: 2_000, held: 1 } });
    await provider.pools();
    clock.at += 8 * 3_600_000;
    expect(await provider.pools()).toMatchObject({ kind: 'OK', stale: false, retrievedAt: new Date(clock.at).toISOString() });
  });
  it('is idle, not broken, when nobody has asked for longer than a list may be shown', async () => {
    const { provider, clock } = setup([pools()]);
    await provider.pools();
    clock.at += 8 * 3_600_000;
    expect(provider.health()).toMatchObject({ status: 'IDLE', code: null, retrievedAt: '2026-12-23T12:00:00.000Z' });
  });
  it('refuses a list that is largely unreadable or far shorter than the one in hand, and keeps that one', async () => {
    const good = Array.from({ length: 200 }, (_, i) => rawYieldRow(100 + i)), drifted = (bad: number) => good.map((row, i) => i < bad ? { ...row, apy: '4.25' } : row);
    for (const [name, rows] of [['199 of 200 unreadable', drifted(199)], ['just over a fifth', drifted(41)], ['cut short', good.slice(0, 99)]] as const) {
      const { provider, clock, events } = setup([pools(good), pools(rows), pools(good.slice(0, 99))]);
      await provider.pools();
      clock.at += YIELD_FRESH_MS;
      expect(await provider.pools(), name).toMatchObject({ kind: 'OK', stale: true, reason: 'INVALID_RESPONSE', retrievedAt: '2026-12-23T12:00:00.000Z', data: { length: 200 } });
      expect(events.at(-1), name).toMatchObject({ outcome: 'FAILED', reason: 'INVALID_RESPONSE', status: 200 });
      expect(provider.health(), name).toMatchObject({ status: 'STALE', failures: 1, rows: 200, dropped: { malformed: 0 } });
      // Once nothing newer is in hand, a shorter list is the list.
      clock.at = START + YIELD_MAX_STALE_MS;
      expect(await provider.pools(), name).toMatchObject({ kind: 'OK', stale: false, data: { length: 99 } });
    }
    // Some unreadable rows cost only themselves, and are counted.
    const some = setup([pools(good), pools(drifted(40))]);
    await some.provider.pools(); some.clock.at += YIELD_FRESH_MS;
    expect(await some.provider.pools()).toMatchObject({ kind: 'OK', stale: false, data: { length: 160 } });
    expect(some.provider.health()).toMatchObject({ dropped: { malformed: 40 } });
    expect(await setup([pools(drifted(41))]).provider.pools()).toEqual({ kind: 'UNAVAILABLE', reason: 'INVALID_RESPONSE' });
  });
  it('serves the last list as stale while refreshes fail, for six hours and no longer', async () => {
    const { provider, clock } = setup([pools(), ...Array.from({ length: 60 }, () => status(503))]);
    await provider.pools();
    clock.at += YIELD_FRESH_MS;
    expect(await provider.pools()).toMatchObject({ kind: 'OK', stale: true, reason: 'UPSTREAM_ERROR', retrievedAt: '2026-12-23T12:00:00.000Z' });
    expect(provider.health()).toMatchObject({ status: 'STALE', code: 'UPSTREAM_ERROR', failures: 1 });
    clock.at = START + YIELD_MAX_STALE_MS - 1;
    expect((await provider.pools()).kind).toBe('OK');
    clock.at += 1;
    expect(await provider.pools()).toEqual({ kind: 'UNAVAILABLE', reason: 'UPSTREAM_ERROR' });
  });
  it('keeps a watched pool below the floor from the next full read on', async () => {
    const small = rawYieldRow(40, { tvlUsd: 60_000 });
    const { provider, clock, calls } = setup([pools([YIELD_ROWS.lidoEth, small], { etag: '"1"' }), pools([YIELD_ROWS.lidoEth, small], { etag: '"1"' })]);
    await provider.pools();
    provider.watch([poolId(40)]);
    clock.at += YIELD_FRESH_MS;
    expect(await provider.pools()).toMatchObject({ data: [{ pool: poolId(17) }, { pool: poolId(40), tvlUsd: '60000' }] });
    // "Not modified" would have kept it out.
    expect(calls[1]!.init.headers).not.toHaveProperty('if-none-match');
  });
});

describe('failures', () => {
  it('retries what may pass, with a growing pause, and then rests two minutes', async () => {
    const passing = setup([timeout(), status(502), pools()]);
    expect((await passing.provider.pools()).kind).toBe('OK');
    expect(passing.slept).toEqual([500, 2000]);
    const failing = setup([new TypeError('fetch failed'), timeout(), timeout(), pools()]);
    expect(await failing.provider.pools()).toEqual({ kind: 'UNAVAILABLE', reason: 'TIMEOUT' });
    expect(failing.calls).toHaveLength(YIELD_ATTEMPTS);
    failing.clock.at += YIELD_HOLD_MS - 1;
    expect(await failing.provider.pools()).toEqual({ kind: 'UNAVAILABLE', reason: 'TIMEOUT' });
    expect(failing.calls).toHaveLength(YIELD_ATTEMPTS);
    failing.clock.at += 1;
    expect((await failing.provider.pools()).kind).toBe('OK');
  });
  it('stops every read after a refusal, for the provider\'s own time when it is longer, at most an hour', async () => {
    for (const [code, headers, reason, pause] of [[401, {}, 'UNAUTHORIZED', YIELD_PAUSE_MS], [402, {}, 'PLAN_REQUIRED', YIELD_PAUSE_MS], [403, {}, 'FORBIDDEN', YIELD_PAUSE_MS], [429, { 'retry-after': '1800' }, 'RATE_LIMITED', 1_800_000],
      [429, { 'retry-after': '999999' }, 'RATE_LIMITED', YIELD_PAUSE_MAX_MS], [429, { 'retry-after': 'soon' }, 'RATE_LIMITED', YIELD_PAUSE_MS], [410, {}, 'SOURCE_RETIRED', YIELD_PAUSE_MAX_MS], [404, {}, 'SOURCE_RETIRED', YIELD_PAUSE_MAX_MS]] as const) {
      const { provider, clock, calls } = setup([status(code, headers), pools()]);
      expect(await provider.pools(), String(code)).toEqual({ kind: 'UNAVAILABLE', reason });
      // Not retried, and the chart endpoint rests with it.
      expect(await provider.chart(poolId(1))).toEqual({ kind: 'UNAVAILABLE', reason });
      expect(provider.health().pausedUntil).toBe(new Date(START + pause).toISOString());
      clock.at += pause - 1; await provider.pools();
      expect(calls).toHaveLength(1);
      clock.at += 1;
      expect((await provider.pools()).kind).toBe('OK');
      expect(provider.health()).toMatchObject({ failures: 0, pausedUntil: null });
    }
  });
  it('ends a refusal by its own time alone: a request that was already on its way does not lift it', async () => {
    let release = () => {};
    const gate = new Promise<void>(resolve => { release = resolve; }), history = () => new Response(JSON.stringify(rawYieldList([rawYieldPoint('2026-12-22T00:00:00.000Z', 3)])));
    const { provider, calls, clock } = setup(async url => { if (url.endsWith('/pools')) return status(429, { 'retry-after': '3000' })(); await gate; return history(); });
    const early = provider.chart(poolId(1));
    expect(await provider.pools()).toEqual({ kind: 'UNAVAILABLE', reason: 'RATE_LIMITED' });
    release();
    expect((await early).kind).toBe('OK');
    expect(await provider.chart(poolId(3))).toEqual({ kind: 'UNAVAILABLE', reason: 'RATE_LIMITED' });
    clock.at += 3_000_000 - 1;
    expect(await provider.chart(poolId(3))).toEqual({ kind: 'UNAVAILABLE', reason: 'RATE_LIMITED' });
    expect(calls).toHaveLength(2);
    clock.at += 1;
    expect((await provider.chart(poolId(3))).kind).toBe('OK');
  });
  it('does not retry a failed request into a refusal that came meanwhile', async () => {
    const calls: string[] = [], provider: YieldProvider = createDefiLlamaYields({ env: FREE, now: () => START, store: new Map(), sleep: async () => { await provider.chart(poolId(1)); },
      fetcher: async url => { calls.push(url); return url.endsWith('/pools') ? status(503)() : status(403)(); } });
    expect(await provider.pools()).toEqual({ kind: 'UNAVAILABLE', reason: 'FORBIDDEN' });
    expect(calls.map(url => url.split('/').at(-1))).toEqual(['pools', poolId(1)]);
  });
  it('opens the circuit at the third failure in a row, longer each time, and closes it on the first success', async () => {
    const { provider, clock, calls } = setup([...Array.from({ length: 4 }, () => status(400)), pools()]);
    const fail = async (rest: number) => { const before = calls.length; expect((await provider.pools()).kind).toBe('UNAVAILABLE'); expect(calls.length).toBe(before + 1); clock.at += rest - 1; await provider.pools(); expect(calls.length).toBe(before + 1); clock.at += 1; };
    await fail(YIELD_HOLD_MS); await fail(YIELD_HOLD_MS); await fail(YIELD_PAUSE_MS); await fail(YIELD_PAUSE_MS * 2);
    expect((await provider.pools()).kind).toBe('OK');
    expect(provider.health().failures).toBe(0);
  });
  it('refuses a body past the cap while it streams, whatever length it declared', async () => {
    let sent = 0, cancelled = false;
    const chunk = new TextEncoder().encode(' '.repeat(1_000_000));
    const endless = () => new Response(new ReadableStream({ pull(controller) { sent += 1; controller.enqueue(chunk); }, cancel() { cancelled = true; } }), { headers: { 'content-length': '10' } });
    const { provider } = setup([endless]);
    expect(await provider.pools()).toEqual({ kind: 'UNAVAILABLE', reason: 'TOO_LARGE' });
    expect(cancelled).toBe(true);
    expect(sent).toBeLessThan(45);
    expect(await setup([() => new Response('{}', { headers: { 'content-length': '99000000' } })]).provider.pools()).toEqual({ kind: 'UNAVAILABLE', reason: 'TOO_LARGE' });
  });
  it('treats anything but the list as unreadable, never as an empty market', async () => {
    for (const body of ['<html>', '{"status":"success","data":[]}', '{"status":"error"}', JSON.stringify(rawYieldList([rawYieldRow(1, { chain: 'Polygon' })])), new Uint8Array([0x7b, 0xff, 0xfe])])
      expect(await setup([() => new Response(body)]).provider.pools()).toEqual({ kind: 'UNAVAILABLE', reason: 'INVALID_RESPONSE' });
  });
  it('reports closed codes and counts, never the key, a URL, a pool or the provider\'s words', async () => {
    const { provider, events } = setup([status(500), status(500), status(500), pools(), status(403)], PRO);
    const answers = [await provider.pools(), provider.health()];
    expect(events).toEqual([{ endpoint: 'pools', outcome: 'FAILED', reason: 'UPSTREAM_ERROR', status: 500, rows: null, durationMs: 0 }]);
    expect(JSON.stringify([answers, events])).not.toMatch(/unit-test-key|upstream\.example|llama\.fi|Forbidden|https?:/);
  });
});

describe('waiting', () => {
  it('lets a caller go after its patience, keeps the download and gives it to the next one', async () => {
    let release = () => {};
    const gate = new Promise<void>(resolve => { release = resolve; });
    const { provider, calls } = setup(async () => { await gate; return pools()(); }, FREE, { waitMs: { cold: 5, held: 5 } });
    expect(await provider.pools()).toEqual({ kind: 'UNAVAILABLE', reason: 'REFRESHING' });
    const second = provider.pools();
    release();
    expect((await second).kind).toBe('OK');
    expect(calls).toHaveLength(1);
  });
  it('shows the older list, marked stale, while a slow refresh runs', async () => {
    let first = true;
    const { provider, clock } = setup(() => { if (first) { first = false; return pools()(); } return new Promise<Response>(() => {}); }, FREE, { waitMs: { cold: 500, held: 5 } });
    await provider.pools();
    clock.at += YIELD_FRESH_MS;
    expect(await provider.pools()).toMatchObject({ kind: 'OK', stale: true, reason: 'REFRESHING' });
  });
});

describe('history', () => {
  const chart = (count = 3) => () => new Response(JSON.stringify(rawYieldList(Array.from({ length: count }, (_, i) => rawYieldPoint(new Date(START - (i + 1) * 86_400_000).toISOString(), 3 + i / 10)))));
  it('reads one pool\'s chart, holds it an hour and asks only for a well-formed id', async () => {
    const { provider, calls, clock } = setup([chart(), chart(5)]);
    const [a, b] = await Promise.all([provider.chart(poolId(1)), provider.chart(poolId(1))]);
    expect(a).toEqual(b);
    expect(a).toMatchObject({ kind: 'OK', stale: false, data: [{ apy: '3.2' }, { apy: '3.1' }, { apy: '3' }] });
    expect(calls.map(call => call.url)).toEqual([`https://yields.llama.fi/chart/${poolId(1)}`]);
    for (const id of ['../pools', '', `${poolId(1)}?x=1`, poolId(1).toUpperCase().replace('0000', 'ZZZZ')]) expect(await provider.chart(id)).toEqual({ kind: 'UNAVAILABLE', reason: 'REJECTED' });
    expect(calls).toHaveLength(1);
    clock.at += YIELD_FRESH_MS;
    expect(await provider.chart(poolId(1))).toMatchObject({ data: { length: 5 } });
  });
  it('takes "no such pool" as an empty history, not as a failure of the source', async () => {
    const { provider } = setup([status(400), () => new Response('{"status":"success","data":[]}')]);
    expect(await provider.chart(poolId(1))).toMatchObject({ kind: 'OK', data: [] });
    expect(await provider.chart(poolId(2))).toMatchObject({ kind: 'OK', data: [] });
    expect(provider.health().failures).toBe(0);
  });
  it('does not let unreadable charts close the pool list', async () => {
    const { provider } = setup(url => url.endsWith('/pools') ? pools()() : new Response('nope'));
    for (let n = 1; n <= 4; n += 1) expect(await provider.chart(poolId(n))).toEqual({ kind: 'UNAVAILABLE', reason: 'INVALID_RESPONSE' });
    expect((await provider.pools()).kind).toBe('OK');
  });
  it('rests one failing chart longer each time, and neither the list nor the other charts with it', async () => {
    const { provider, clock, calls } = setup(url => url.endsWith('/pools') ? pools()() : url.endsWith(poolId(1)) ? status(500)() : chart()());
    for (const rest of [YIELD_HOLD_MS, YIELD_HOLD_MS, YIELD_PAUSE_MS, YIELD_PAUSE_MS * 2]) {
      const before = calls.length;
      expect(await provider.chart(poolId(1))).toEqual({ kind: 'UNAVAILABLE', reason: 'UPSTREAM_ERROR' });
      expect(calls).toHaveLength(before + YIELD_ATTEMPTS);
      clock.at += rest - 1; await provider.chart(poolId(1));
      expect(calls).toHaveLength(before + YIELD_ATTEMPTS);
      // While that chart's circuit is open, the list is asked for the first time, and another chart too.
      if (rest === YIELD_PAUSE_MS) expect([(await provider.pools()).kind, (await provider.chart(poolId(2))).kind]).toEqual(['OK', 'OK']);
      clock.at += 1;
    }
    expect(provider.health()).toMatchObject({ status: 'OK', failures: 0, pausedUntil: null });
  });
  it('rests the chart endpoint once three different charts failed in a row, and still reads the list', async () => {
    let down = true;
    const { provider, clock, calls } = setup(url => url.endsWith('/pools') ? pools()() : down ? status(502)() : chart()());
    for (const n of [1, 2, 3]) await provider.chart(poolId(n));
    down = false;
    const before = calls.length;
    expect(await provider.chart(poolId(4))).toEqual({ kind: 'UNAVAILABLE', reason: 'UPSTREAM_ERROR' });
    expect(calls).toHaveLength(before);
    expect((await provider.pools()).kind).toBe('OK');
    clock.at += YIELD_PAUSE_MS;
    expect((await provider.chart(poolId(4))).kind).toBe('OK');
  });
  it('asks for at most four charts at a time', async () => {
    const { provider, calls } = setup(() => new Promise<Response>(() => {}), FREE, { waitMs: { cold: 5, held: 5 } });
    const reads = await Promise.all([1, 2, 3, 4, 5].map(n => provider.chart(poolId(n))));
    expect(reads.map(read => read.kind === 'UNAVAILABLE' && read.reason)).toEqual(['REFRESHING', 'REFRESHING', 'REFRESHING', 'REFRESHING', 'BUSY']);
    expect(calls).toHaveLength(4);
  });
});
