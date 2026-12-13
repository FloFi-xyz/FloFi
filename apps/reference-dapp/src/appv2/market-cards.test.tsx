// SPDX-License-Identifier: AGPL-3.0-only
// Build 10, Build 13 — the V2 start's three market cards: information only, real values only, each with its own fallback, in both languages.
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { LocaleProvider } from '../i18n/locale';
import type { MarketOverview } from '../domain/market-overview';
import { AppV2Locale } from './locale';
import { COIN_PAGES, MARKET_LINKS, MarketCardsView, gaugePoint, marketCap, percent, price, sparklinePath, type MarketRead } from './market-cards';

const OVERVIEW: MarketOverview = { marketCap: { usd: 1_754_007_085_563, change24h: -0.975, volume24hUsd: 102_636_480_418, btcDominance: 54.306 },
  marketCapHistory: [1.7699e12, 1.7603e12, 1.791e12, 1.8187e12], fearGreed: { value: 15, sentiment: 'extreme_fear' },
  prices: [{ symbol: 'BTC', usd: 47243, change24h: 1.577 }, { symbol: 'ETH', usd: 1450.54, change24h: 0 }, { symbol: 'SOL', usd: 59.91, change24h: -3.26 }] };
const render = (read: MarketRead, language: 'EN' | 'PT' = 'EN') => renderToStaticMarkup(<LocaleProvider initialLanguage={language}><AppV2Locale>
  <MarketCardsView read={read}/></AppV2Locale></LocaleProvider>);
const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ');

describe('V2 start market cards', () => {
  it('shows the market cap with its 24h change, volume and CoinGecko\'s own 24h line, the three prices with their marks, and the index', () => {
    const html = render({ state: 'done', overview: OVERVIEW });
    expect(text(html)).toContain('Market cap , on CoinGecko, opens in a new tab 24h $1.75T -0.98% 24h volume $102.64B');
    expect(text(html)).toContain('Prices 24h BTC , on CoinGecko, opens in a new tab $47,243 +1.58% ETH , on CoinGecko, opens in a new tab $1,451 0.00% SOL , on CoinGecko, opens in a new tab $59.91 -3.26%');
    expect(text(html)).toContain('Fear & Greed , on CoinGecko, opens in a new tab 15 Extreme Fear Index from CoinGecko');
    expect(html).toContain('data-direction="up"'); expect(html).toContain('data-direction="down"'); expect(html).toContain('data-direction="flat"');
    // The line is the chart as given; with it, BTC dominance is not shown.
    expect(html).toContain('role="img" aria-label="Market cap over the last 24 hours"');
    expect(html).toContain(`d="${sparklinePath(OVERVIEW.marketCapHistory!)}"`);
    expect(text(html)).not.toContain('BTC dominance');
    // The existing marks of BTC, ETH and SOL.
    for (const mark of ['/brand/crypto/bitcoin.svg', '/brand/crypto/tokens/eth.svg', '/brand/crypto/solana.svg']) expect(html).toContain(`src="${mark}"`);
    expect(html).toContain('aria-label="Market overview"');
    expect(text(html)).toContain('Market data from CoinGecko');
    // Information only: the only controls are links to CoinGecko (each card, each price), opened in a new tab; the index is CoinGecko's own.
    expect([...html.matchAll(/<(button|a|input|form)\b[^>]*>/g)].map(match => /href="([^"]+)"/.exec(match[0])?.[1])).toEqual([MARKET_LINKS.marketCap,
      COIN_PAGES.BTC, COIN_PAGES.ETH, COIN_PAGES.SOL, MARKET_LINKS.fearGreed, 'https://www.coingecko.com/en/api']);
    expect(html.match(/<a [^>]*>/g)!.every(tag => tag.includes('target="_blank"') && tag.includes('rel="noopener noreferrer"'))).toBe(true);
    expect(MARKET_LINKS).toEqual({ marketCap: 'https://www.coingecko.com/en/charts', fearGreed: 'https://www.coingecko.com/en/charts/fear-and-greed-index' });
    expect(COIN_PAGES).toEqual({ BTC: 'https://www.coingecko.com/en/coins/bitcoin', ETH: 'https://www.coingecko.com/en/coins/ethereum', SOL: 'https://www.coingecko.com/en/coins/solana' });
    expect(html).not.toContain('alternative.me');
  });
  it('without CoinGecko\'s chart (plans that do not offer it) shows BTC dominance instead, never a drawn line', () => {
    const html = render({ state: 'done', overview: { ...OVERVIEW, marketCapHistory: null } });
    expect(text(html)).toContain('Market cap , on CoinGecko, opens in a new tab 24h $1.75T -0.98% BTC dominance 54.3% 24h volume $102.64B');
    expect(html).not.toContain('Market cap over the last 24 hours');
  });
  it('draws the gauge in four bands, with its marker at the index itself', () => {
    const html = render({ state: 'done', overview: OVERVIEW });
    expect(html.match(/data-tone="(red|orange|yellow|green)"/g)).toEqual(['data-tone="red"', 'data-tone="orange"', 'data-tone="yellow"', 'data-tone="green"']);
    const [x, y] = gaugePoint(15);
    expect(html).toContain(`data-gauge-marker="" cx="${x.toFixed(2)}" cy="${y.toFixed(2)}"`);
    expect(gaugePoint(0).map(Math.round)).toEqual([10, 50]);
    expect(gaugePoint(50).map(Math.round)).toEqual([50, 10]);
    expect(gaugePoint(100).map(Math.round)).toEqual([90, 50]);
  });
  it('a sparkline is the points in order, scaled to their own range, and adds none', () => {
    expect(sparklinePath([1, 3, 2], 120, 32, 3)).toBe('M0.00,29.00L60.00,3.00L120.00,16.00');
    expect(sparklinePath([5, 5], 120, 32, 3)).toBe('M0.00,16.00L120.00,16.00');
  });
  it('says each card is unavailable on its own, and is loading before the answer', () => {
    expect(text(render({ state: 'done', overview: null })).match(/Unavailable/g)).toHaveLength(3);
    const partial = text(render({ state: 'done', overview: { ...OVERVIEW, fearGreed: null, prices: OVERVIEW.prices!.slice(0, 2) } }));
    expect(partial).toContain('Market cap , on CoinGecko, opens in a new tab 24h $1.75T');
    expect(partial).toContain('SOL , on CoinGecko, opens in a new tab Unavailable');
    expect(partial).toContain('Fear & Greed , on CoinGecko, opens in a new tab Unavailable');
    const loading = render({ state: 'loading' });
    expect(text(loading).match(/Loading…/g)).toHaveLength(3);
    expect(loading).toContain('aria-busy="true"');
  });
  it('speaks Portuguese and writes dollars as the rest of V2', () => {
    const html = text(render({ state: 'done', overview: { ...OVERVIEW, marketCapHistory: null } }, 'PT'));
    expect(html).toContain('Capitalização de mercado');
    expect(html).toContain('Dominância do BTC 54,3% Volume em 24h $102,64 bi');
    expect(html).toContain('Medo e Ganância , na CoinGecko, abre em uma nova aba 15 Medo extremo Índice da CoinGecko');
    expect(marketCap(3_214_000_000_000, 'PT')).toMatch(/^\$3,21\stri$/);
    expect(price(97123.45, 'PT')).toBe('$97.123');
    expect(percent(-0.456, 'PT')).toBe('-0,46%');
    expect(price(0.5, 'EN')).toBe('$0.5000');
  });
  // P01: while the overview loads (or is unavailable) the attribution line keeps its place, empty and hidden from assistive technology, so its
  // arrival never inserts a row; each card keeps its loaded height in CSS (market-cards.module.css).
  it('keeps the attribution line\'s slot while loading or unavailable, without any CoinGecko link or figure', () => {
    for (const read of [{ state: 'loading' } as MarketRead, { state: 'done', overview: null } as MarketRead]) {
      const html = render(read);
      expect(html).toMatch(/<p class="[^"]*source[^"]*" aria-hidden="true">\u00a0<\/p>/);
      expect(text(html)).not.toContain('Market data from CoinGecko');
    }
  });
});
