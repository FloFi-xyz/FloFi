// SPDX-License-Identifier: AGPL-3.0-only
import { afterEach, describe, expect, it } from 'vitest';
import { metered } from './operation-meter';

const METER = Symbol.for('flofi.operation-meter'), host = globalThis as unknown as Record<symbol, unknown>, before = host[METER];
afterEach(() => { host[METER] = before; });

describe('BUILD-FLOFI-PERFORMANCE-CORE-001 what a transport reports', () => {
  it('leaves every answer and failure as it was, and counts a refusal to serve as failed', async () => {
    const seen: unknown[][] = []; host[METER] = (...call: unknown[]) => { seen.push(call); };
    for (const status of [200, 404, 429, 503]) { const answer = new Response(null, { status }); expect(await metered('provider', async () => answer)).toBe(answer); }
    expect(await metered('rpc', async () => '0x1')).toBe('0x1'); const error = new Error('DOWN'); await expect(metered('rpc', async () => { throw error; })).rejects.toBe(error);
    expect(seen.map(([kind, , failed]) => [kind, failed])).toEqual([['provider', false], ['provider', false], ['provider', true], ['provider', true], ['rpc', false], ['rpc', true]]);
    expect(seen.every(call => call.length === 3 && typeof call[1] === 'number')).toBe(true); // a kind, a duration, whether it failed: nothing else
  });
  it('changes nothing in a process without the log', async () => { host[METER] = undefined; expect(await metered('rpc', async () => 1)).toBe(1); });
});
