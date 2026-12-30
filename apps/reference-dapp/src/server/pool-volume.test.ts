// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest';
import { poolVolumeReader } from './pool-volume';

const POOL = '0x' + 'Ab'.repeat(20), source = { provider: 'coingecko', api: 'onchain', endpoint: 'search_pools', network: 'base' } as const;
const pool = (address: string, h24: number | null) => ({ address, volumeUsd: { h24 } });
const read = (answer: unknown) => { const asked: unknown[] = []; return { asked, volume: poolVolumeReader({ searchPools: async (input: unknown) => { asked.push(input); if (answer instanceof Error) throw answer; return answer; } } as never) }; };
const page = (...pools: readonly object[]) => ({ kind: 'OK', stale: false, retrievedAt: '2026-12-25T11:59:00.000Z', source, data: { pools } });

describe('what was traded in one pool', () => {
  it('is the figure of that exact address, whatever else the search found', async () => {
    const { volume, asked } = read(page(pool('0x' + '1'.repeat(40), 9), pool(POOL.toLowerCase(), 1_234.5)));
    expect(await volume('eip155:8453', POOL)).toEqual({ ok: true, volumeUsd: 1_234.5, observedAt: '2026-12-25T11:59:00.000Z', source: 'COINGECKO', mocked: false }); expect(asked).toEqual([{ chain: 'eip155:8453', query: POOL, essential: true }]);
    // Solana addresses are exact, letter by letter.
    expect(await read(page(pool('AbC', 5))).volume('solana:x', 'abc')).toEqual({ ok: false, code: 'POOL_VOLUME_NOT_STATED' });
  });
  it('is a closed reason when it was not stated, is old, or was not answered: never zero', async () => {
    for (const [answer, code] of [[page(pool(POOL, null)), 'POOL_VOLUME_NOT_STATED'], [page(), 'POOL_VOLUME_NOT_STATED'], [{ ...page(pool(POOL, 5)), stale: true }, 'POOL_VOLUME_STALE'], [{ kind: 'NOT_FOUND', source }, 'POOL_VOLUME_NOT_STATED'],
      [{ kind: 'UNAVAILABLE', reason: 'RATE_LIMITED' }, 'POOL_VOLUME_UNAVAILABLE'], [new Error('down'), 'POOL_VOLUME_UNAVAILABLE']] as const) expect(await read(answer).volume('eip155:8453', POOL)).toEqual({ ok: false, code });
    expect(await read(page(pool(POOL, 0))).volume('eip155:8453', POOL)).toMatchObject({ ok: true, volumeUsd: 0 });
  });
});
