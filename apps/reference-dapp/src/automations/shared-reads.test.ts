// SPDX-License-Identifier: AGPL-3.0-only
/** BUILD-FLOFI-PERFORMANCE-CORE-001: rules of one sweep read a public feed once; freshness stays each evaluation's own; nothing of an account is shared. MOCKED sources. */
import { describe, expect, it, vi } from 'vitest';
import { coinGeckoTokenSource } from './market-source';
import { chainlinkSource, fixtureSource, observationFresh, sharedPriceSource, SHARED_OBSERVATION_MS, type PriceResult } from './price-source';
import { automationWorkRuntime } from './runtime';
import type { AutomationHost } from './runtime';

const NOW = new Date('2026-12-24T12:00:00Z'), later = (ms: number) => new Date(NOW.getTime() + ms), word = (value: bigint) => value.toString(16).padStart(64, '0');
/** A feed answering as a Chainlink proxy does, counting every request. `at`: the round's own time. */
function feed(at = () => NOW.getTime() / 1000) {
  const asked: string[] = [];
  const text = (value: string) => `0x${word(32n)}${word(BigInt(value.length))}${Buffer.from(value).toString('hex').padEnd(64, '0')}`;
  const source = chainlinkSource({ maxAgeMs: 3_600_000, feeds: { ETH: '0x' + 'e'.repeat(40), BTC: '0x' + 'b'.repeat(40) }, rpc: async (method, params) => {
    await Promise.resolve(); if (method === 'eth_chainId') { asked.push('chain'); return '0x2105'; }
    const { to, data } = params[0] as { to: string; data: string }, asset = to.includes('e') ? 'ETH' : 'BTC';
    if (data === '0x7284e416') { asked.push('description'); return text(`${asset} / USD`); }
    if (data === '0x313ce567') { asked.push('decimals'); return `0x${word(8n)}`; }
    asked.push(`round:${asset}`); return `0x${word(7n)}${word(3000n * 10n ** 8n)}${word(0n)}${word(BigInt(Math.floor(at())))}${word(7n)}`;
  } });
  return { source, asked, rounds: () => asked.filter(call => call.startsWith('round:')).length };
}

describe('one observation for the rules that ask at the same time', () => {
  it('ten rules on one feed read it once, with the same price each of them would have read', async () => {
    const alone = feed(), shared = feed(), source = sharedPriceSource(shared.source);
    const before = await Promise.all(Array.from({ length: 10 }, () => alone.source.observe('ETH', NOW))), after = await Promise.all(Array.from({ length: 10 }, () => source.observe('ETH', NOW)));
    expect(after).toEqual(before); expect([alone.rounds(), shared.rounds()]).toEqual([10, 1]);
    await source.observe('BTC', NOW); expect(shared.asked.filter(call => call === 'round:BTC')).toHaveLength(1);
    expect([source.id, source.maxAgeMs, source.assets]).toEqual([shared.source.id, shared.source.maxAgeMs, shared.source.assets]);
  });
  it('is read again after the window', async () => {
    const { source: inner, rounds } = feed(), source = sharedPriceSource(inner);
    const first = await source.observe('ETH', NOW); expect(await source.observe('ETH', later(SHARED_OBSERVATION_MS))).toBe(first); expect(rounds()).toBe(1);
    await source.observe('ETH', later(SHARED_OBSERVATION_MS + 1)); expect(rounds()).toBe(2);
  });
  it('an answer that aged past the maximum is not handed on: a round published since is found, once for everyone who asks', async () => {
    let round = NOW.getTime() / 1000 - 3_595; const { source: inner, rounds } = feed(() => round), source = sharedPriceSource(inner);
    const first = await source.observe('ETH', NOW); expect(first.ok && observationFresh(first.observation, NOW, inner.maxAgeMs)).toBe(true);
    round = NOW.getTime() / 1000 + 6;
    const next = await Promise.all([source.observe('ETH', later(8_000)), source.observe('ETH', later(8_000))]);
    expect(next.map(result => result.ok && observationFresh(result.observation, later(8_000), inner.maxAgeMs))).toEqual([true, true]); expect(rounds()).toBe(2);
  });
  it('a failure is shared with whoever was already waiting and with nobody after', async () => {
    const answers: PriceResult[] = [{ ok: false, code: 'PRICE_SOURCE_TIMEOUT' }, { ok: false, code: 'PRICE_SOURCE_ERROR' }], observe = vi.fn(async () => answers.shift()!), source = sharedPriceSource({ id: 'chainlink', maxAgeMs: 1, assets: ['ETH'], observe });
    const together = await Promise.all([source.observe('ETH', NOW), source.observe('ETH', NOW)]); expect(together[0]).toEqual(together[1]); expect(observe).toHaveBeenCalledTimes(1);
    expect(await source.observe('ETH', NOW)).toEqual({ ok: false, code: 'PRICE_SOURCE_ERROR' });
    const broken = sharedPriceSource({ id: 'chainlink', maxAgeMs: 1, assets: ['ETH'], observe: vi.fn().mockRejectedValueOnce(new Error('X')).mockResolvedValue({ ok: false, code: 'PRICE_STALE' }) });
    await expect(broken.observe('ETH', NOW)).rejects.toThrow('X'); expect(await broken.observe('ETH', NOW)).toEqual({ ok: false, code: 'PRICE_STALE' });
  });
  it('the worker shares a verified feed, and reads a test\'s own source or fixture each time', () => {
    const host = { db: { query: vi.fn() }, tenantId: 't' } as unknown as AutomationHost, log = { info: vi.fn(), warn: vi.fn() } as never, { source } = feed();
    const seam = automationWorkRuntime({}, { origin: 'https://flofi.xyz', price: { kind: 'off' } as never }, host, log, () => NOW, { price: source, tokens: null }); expect(seam.price).toBe(source);
    const fixture = automationWorkRuntime({}, { origin: 'https://flofi.xyz', price: { kind: 'fixture', path: '/tmp/none.json', maxAgeMs: 1 } as never }, host, log, () => NOW); expect(fixture.price.id).toBe(fixtureSource('/tmp/none.json', 1).id);
  });
});

describe('tokens of several networks', () => {
  it('are asked in the same number of requests, at most three at once, and one network that fails costs only its own', async () => {
    let running = 0, most = 0; const asked: string[] = [];
    const source = coinGeckoTokenSource({ tokenPrices: async ({ chain, addresses }) => { asked.push(chain); most = Math.max(most, ++running); await new Promise(resolve => setTimeout(resolve, 5)); running--;
      if (chain === 'eip155:8453') throw new Error('DOWN');
      return { kind: 'UNAVAILABLE', reason: 'TIMEOUT', status: null, retryAfterMs: null, source: { provider: 'coingecko', api: 'onchain', endpoint: 'token_price', network: addresses[0]! } } as never; } }, 'MOCKED');
    const token = (network: 'solana' | 'base' | 'ethereum' | 'arbitrum-one', mint: string) => ({ network, mint, decimals: 6, symbol: null }) as never;
    const read = await source.observe([token('base', '0x' + '1'.repeat(40)), token('base', '0x' + '2'.repeat(40)), token('ethereum', '0x' + '3'.repeat(40)), token('arbitrum-one', '0x' + '4'.repeat(40)), token('solana', 'So11111111111111111111111111111111111111112')], NOW);
    expect(asked).toHaveLength(4); expect(most).toBe(3); expect(read.size).toBe(5);
    expect([...read.values()].map(result => result.ok ? 'OK' : result.code).sort()).toEqual(['PRICE_SOURCE_ERROR', 'PRICE_SOURCE_ERROR', 'PRICE_SOURCE_TIMEOUT', 'PRICE_SOURCE_TIMEOUT', 'PRICE_SOURCE_TIMEOUT']);
  });
});
