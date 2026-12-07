// SPDX-License-Identifier: AGPL-3.0-only
// Build 10 — the V2 start's three market cards: information only, each with its own fallback, in both languages.
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { LocaleProvider } from '../i18n/locale';
import type { MarketOverview } from '../domain/market-overview';
import { AppV2Locale } from './locale';
import { MarketCardsView, marketCap, percent, price, type MarketRead } from './market-cards';

const OVERVIEW: MarketOverview = { marketCap: { usd: 3_214_000_000_000, change24h: 1.234 }, fearGreed: { value: 44, sentiment: 'fear' },
  prices: [{ symbol: 'BTC', usd: 97123.45, change24h: -0.456 }, { symbol: 'ETH', usd: 3456.78, change24h: 0 }, { symbol: 'SOL', usd: 189.123, change24h: null }] };
const render = (read: MarketRead, language: 'EN' | 'PT' = 'EN') => renderToStaticMarkup(<LocaleProvider initialLanguage={language}><AppV2Locale>
  <MarketCardsView read={read}/></AppV2Locale></LocaleProvider>);
const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ');

describe('V2 start market cards', () => {
  it('shows the market cap, the three prices and the Fear & Greed index, with each 24h change signed and colored by direction', () => {
    const html = render({ state: 'done', overview: OVERVIEW });
    expect(text(html)).toContain('Market cap $3.21T +1.23% 24h');
    expect(text(html)).toContain('Prices 24h BTC $97,123 -0.46% ETH $3,457 0.00% SOL $189.12');
    expect(text(html)).toContain('Fear & Greed 44 Fear');
    expect(html).toContain('data-direction="up"'); expect(html).toContain('data-direction="down"'); expect(html).toContain('data-direction="flat"');
    expect(html).toContain('aria-label="Market overview"');
    expect(text(html)).toContain('Market data from CoinGecko');
    // Information only: nothing here is a control.
    expect(html).not.toMatch(/<(button|a|input|form)\b/);
  });
  it('says each card is unavailable on its own, and is loading before the answer', () => {
    expect(text(render({ state: 'done', overview: null })).match(/Unavailable/g)).toHaveLength(3);
    const partial = text(render({ state: 'done', overview: { ...OVERVIEW, fearGreed: null, prices: OVERVIEW.prices!.slice(0, 2) } }));
    expect(partial).toContain('Market cap $3.21T');
    expect(partial).toContain('SOL Unavailable');
    expect(partial).toContain('Fear & Greed Unavailable');
    const loading = render({ state: 'loading' });
    expect(text(loading).match(/Loading…/g)).toHaveLength(3);
    expect(loading).toContain('aria-busy="true"');
  });
  it('speaks Portuguese and writes dollars as the rest of V2', () => {
    const html = text(render({ state: 'done', overview: OVERVIEW }, 'PT'));
    expect(html).toContain('Capitalização de mercado');
    expect(html).toContain('Medo e Ganância 44 Medo');
    expect(marketCap(3_214_000_000_000, 'PT')).toMatch(/^\$3,21\stri$/);
    expect(price(97123.45, 'PT')).toBe('$97.123');
    expect(percent(-0.456, 'PT')).toBe('-0,46%');
    expect(price(0.5, 'EN')).toBe('$0.5000');
  });
});
