// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-RELIABILITY-FIX-001 (P07): "quanto de solana eu preciso ter para ter 2 usd". In-process doubles only: no price source or provider is
 * contacted. The real sources are the deployment's verified Chainlink feeds (the price-trigger automations' own) and CoinGecko's simple price.
 */
import { describe, expect, it } from 'vitest';
import { combineExtraTools, convertAtPrice, copilotPriceTool, COPILOT_PRICE_TOOL_DEFINITION, readCopilotPrice, type CopilotPriceDeps } from './copilot-price-tool';
import { pricesFromSimplePrice, type MarketOverview } from '../domain/market-overview';
import type { PriceSource } from '../automations/price-source';
import { declaredAnswers } from './copilot-tool-answers.test-harness';

const NOW = new Date('2026-12-17T01:20:00.000Z');
const overview = (prices: MarketOverview['prices']): MarketOverview => ({ marketCap: null, marketCapHistory: null, prices, fearGreed: null });
const coingecko = pricesFromSimplePrice({ solana: { usd: 54.85, usd_24h_change: -0.39, last_updated_at: Date.parse('2026-12-17T01:18:30.000Z') / 1000 },
  ethereum: { usd: 1387.47 }, bitcoin: { usd: 45030 } });
const chainlink = (priceUsd: string, observedAt = '2026-12-17T01:19:00.000Z'): PriceSource => ({ id: 'chainlink', maxAgeMs: 3_600_000, assets: ['ETH', 'BTC', 'SOL'],
  observe: async asset => ({ ok: true, observation: { asset, priceUsd, observedAt, receivedAt: NOW.toISOString(), source: 'CHAINLINK', evidence: 'PUBLIC_READ_ONLY', provenance: {} } }) });
const deps = (over: Partial<CopilotPriceDeps> = {}): CopilotPriceDeps => ({ priceSource: () => null, overview: async () => overview(coingecko), now: () => NOW, ...over });
const { declared, both } = declaredAnswers(), run = async (d: CopilotPriceDeps, args: Record<string, unknown>) => declared(await copilotPriceTool(d).run('get_market_price', JSON.stringify(args), { language: 'PT' })).output as Record<string, unknown>;

describe('P07: native SOL price and conversion from FloFi\'s own sources', () => {
  it('answers the reproduction from CoinGecko with source and freshness: 2 USD → SOL, rounded up to lamports; never a workflow', async () => {
    const output = await run(deps(), { asset: 'SOL', usdAmount: '2', assetAmount: null });
    expect(output).toMatchObject({ ok: true, readOnly: true, asset: 'SOL', priceUsd: '54.85', source: 'CoinGecko', observedAt: '2026-12-17T01:18:30.000Z',
      usdAmount: '2', assetNeeded: '0.036463082' });
    // 0.036463082 SOL × 54.85 ≥ 2 USD, and one lamport less is not enough.
    expect(Number('0.036463082') * 54.85).toBeGreaterThanOrEqual(2);
    expect(Number('0.036463081') * 54.85).toBeLessThan(2);
    expect(String(output.note)).toMatch(/not an executable quote/);
    // Its own category: the agent's CoinGecko credit line is for the CoinGecko market tools, never added to a Chainlink-sourced price.
    expect((await copilotPriceTool(deps()).run('get_market_price', '{"asset":"SOL","usdAmount":"2","assetAmount":null}', { language: 'PT' })).category).toBe('PRICE');
  });
  it('converts both directions exactly (coin → USD rounded down to the cent)', () => {
    expect(convertAtPrice({ asset: 'SOL', priceUsd: '54.85' }, { usdAmount: null, assetAmount: '0.5' })).toEqual({ assetAmount: '0.5', usdValue: '27.42' });
    expect(convertAtPrice({ asset: 'ETH', priceUsd: '1387.47' }, { usdAmount: '100', assetAmount: null })).toEqual({ usdAmount: '100', assetNeeded: '0.07207364' });
    expect(convertAtPrice({ asset: 'BTC', priceUsd: '45030' }, { usdAmount: '1', assetAmount: '0.001' })).toEqual({ usdAmount: '1', assetNeeded: '0.00002221', assetAmount: '0.001', usdValue: '45.03' });
  });
  it('prefers the price-trigger automations\' verified source, and falls back to CoinGecko when it is unavailable or stale', async () => {
    expect(await run(deps({ priceSource: () => chainlink('55.12345678') }), { asset: 'SOL', usdAmount: null, assetAmount: null }))
      .toMatchObject({ ok: true, priceUsd: '55.12345678', source: 'Chainlink USD price feed (Base)', observedAt: '2026-12-17T01:19:00.000Z' });
    expect(await run(deps({ priceSource: () => chainlink('55', '2026-12-16T20:00:00.000Z') }), { asset: 'SOL', usdAmount: null, assetAmount: null }))
      .toMatchObject({ ok: true, priceUsd: '54.85', source: 'CoinGecko' });
    const failing: PriceSource = { ...chainlink('1'), observe: async () => ({ ok: false, code: 'PRICE_SOURCE_TIMEOUT' }) };
    expect(await readCopilotPrice(deps({ priceSource: () => failing }), 'SOL')).toMatchObject({ ok: true, reading: { source: 'COINGECKO' } });
  });
  it('reports the actual temporary failure of every source and never fills in a price', async () => {
    const output = await run(deps({ overview: async () => { throw new Error('down'); } }), { asset: 'SOL', usdAmount: '2', assetAmount: null });
    expect(output).toMatchObject({ ok: false, code: 'PRICE_UNAVAILABLE', failures: [{ source: 'CHAINLINK', code: 'PRICE_SOURCE_OFF' }, { source: 'COINGECKO', code: 'COINGECKO_UNAVAILABLE' }] });
    expect(JSON.stringify(output)).not.toMatch(/priceUsd|assetNeeded/);
    expect(await run(deps({ overview: async () => null }), { asset: 'SOL', usdAmount: null, assetAmount: null }))
      .toMatchObject({ ok: false, failures: [{ source: 'CHAINLINK' }, { source: 'COINGECKO', code: 'COINGECKO_NOT_CONFIGURED' }] });
    const stale = pricesFromSimplePrice({ solana: { usd: 54.85, last_updated_at: Date.parse('2026-12-16T20:00:00.000Z') / 1000 } });
    expect(await run(deps({ overview: async () => overview(stale) }), { asset: 'SOL', usdAmount: null, assetAmount: null }))
      .toMatchObject({ ok: false, failures: [{ source: 'CHAINLINK' }, { source: 'COINGECKO', code: 'PRICE_STALE' }] });
  });
  it('refuses arguments it cannot use, and other tool names; offered beside the market tools', async () => {
    for (const args of [{ asset: 'BONK', usdAmount: '2', assetAmount: null }, { asset: 'SOL', usdAmount: '2 USD', assetAmount: null }, { asset: 'SOL', usdAmount: '0', assetAmount: null }])
      expect(await run(deps(), args)).toMatchObject({ ok: false, code: 'TOOL_ARGUMENTS_INVALID' });
    const other = { definitions: [{ name: 'research_token' }], run: async () => ({ name: 'research_token', category: 'MARKET_DATA', outcome: 'OK', output: { ok: true } }) } as never;
    const combined = combineExtraTools(other, copilotPriceTool(deps()));
    expect(combined.definitions.map(definition => definition.name)).toEqual(['research_token', 'get_market_price']);
    expect((await combined.run('get_market_price', '{"asset":"SOL","usdAmount":"2","assetAmount":null}', { language: 'EN' })).output).toMatchObject({ ok: true });
    expect((await combined.run('send_transaction', '{}', { language: 'EN' })).outcome).toBe('TOOL_NOT_ALLOWED');
    expect(JSON.stringify(COPILOT_PRICE_TOOL_DEFINITION)).toMatch(/never build a swap or workflow to learn a price/);
  });
});
it('every answer above was the one the tool declares, served and refused', () => { both(['get_market_price']); });
