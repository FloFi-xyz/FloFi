// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it, vi } from 'vitest';
import { fixtureSnapshot } from '../test-utils/portfolio-snapshot-fixture';
import { conditionReader } from './copilot-condition-reads';

const market = { id: 'defillama:11111111-1111-4111-8111-111111111111', source: 'DEFILLAMA' as const, protocol: 'morpho-blue', protocolName: 'Morpho Blue', network: 'base', symbol: 'USDC' };
const snapshot = fixtureSnapshot(), report = { ok: true, report: { snapshot } } as never;
describe('what the web chat looks up for a condition', () => {
  it('reads the lists it is asked for and the wallet only when the condition is about it', async () => {
    const markets = vi.fn(async (network: string, search: string) => ({ markets: [{ ...market, network }], more: search === '', complete: true }) as never), portfolio = vi.fn(async () => report);
    const read = conditionReader({ markets, portfolio }), first = await read({ markets: [{ network: 'base', search: '' }, { network: 'arbitrum-one', search: '' }], portfolio: false });
    expect(first.markets?.map(item => [item.network, item.search, item.more, item.markets.length])).toEqual([['base', '', true, 1], ['arbitrum-one', '', true, 1]]); expect(first.portfolio).toBeUndefined(); expect(portfolio).not.toHaveBeenCalled();
    const second = await read({ markets: [{ network: 'base', search: 'morpho' }], portfolio: true }, first);
    expect(second.markets?.map(item => `${item.network}:${item.search}`)).toEqual(['base:', 'arbitrum-one:', 'base:morpho']); expect(second.portfolio).toEqual({ ok: true, snapshot });
  });
  it('a list or a wallet that did not answer is unread, never empty', async () => {
    const read = conditionReader({ markets: async () => { throw new Error('offline'); }, portfolio: async () => { throw new Error('offline'); } });
    expect(await read({ markets: [{ network: 'base', search: '' }], portfolio: true })).toEqual({ markets: [{ network: 'base', search: '', markets: [], more: false, complete: false }], portfolio: { ok: false } });
    expect((await conditionReader({ markets: async () => ({}) as never, portfolio: async () => ({ ok: false, code: 'PORTFOLIO_UNAVAILABLE' }) as never })({ markets: [], portfolio: true })).portfolio).toEqual({ ok: false });
  });
});
