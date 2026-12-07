// SPDX-License-Identifier: AGPL-3.0-only
// Build 14 — the V2 token selector's market preview: only what CoinGecko sent, for a token named by its identity, requested once and reused.
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SOLANA_MAINNET_CHAIN } from '@defi-workflow-engine/action-registry';
import { BITCOIN_MAINNET } from '@defi-workflow-engine/workflow-contracts';
import { LocaleProvider } from '../i18n/locale';
import type { MarketAsset } from '../domain/market-asset';
import { AppV2Locale } from './locale';
import { previewIdentity } from './asset-picker';
import { MarketPreview, loadMarketAsset, resetMarketAssets, type PreviewToken } from './market-preview';

const USDC_BASE = '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913';
const TOKEN: PreviewToken = { key: 'usdc', identity: { chain: 'eip155:8453', asset: USDC_BASE, decimals: 6 }, name: 'USD Coin', symbol: 'USDC', mark: <img src="/usdc.png" alt=""/> };
const USDC: MarketAsset = { id: 'usd-coin', slug: 'usdc', usd: 0.999821, change24h: 0.0144, volume24hUsd: 18_880_000_000, marketCapUsd: 69_220_000_000, history: [1, 0.9998, 1.0001] };
const render = (value: MarketAsset | undefined, language: 'EN' | 'PT' = 'EN') => renderToStaticMarkup(<LocaleProvider initialLanguage={language}><AppV2Locale>
  <MarketPreview id="preview" token={TOKEN} value={value}/></AppV2Locale></LocaleProvider>);
const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();
const answer = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } });
beforeEach(() => resetMarketAssets());

describe('V2 token selector market preview', () => {
  it('shows the token\'s own mark, name and symbol, then CoinGecko\'s price, change, 24h line, volume, market cap and page', () => {
    const html = render(USDC);
    expect(text(html)).toBe('USD Coin USDC $0.9998 +0.01% 24h volume $18.88B Market cap $69.22B View on CoinGecko (opens in a new tab)');
    expect(html).toContain('src="/usdc.png"');
    expect(html).toContain('role="group" aria-label="USD Coin market information"');
    expect(html).toContain('role="img" aria-label="Price over the last 24 hours"');
    expect(html).toContain('href="https://www.coingecko.com/en/coins/usdc" target="_blank" rel="noopener noreferrer"');
  });
  it('leaves out what CoinGecko did not send (no line, no figure is drawn or estimated), and says it is loading before the answer', () => {
    const html = render({ ...USDC, usd: null, change24h: null, history: null, volume24hUsd: null, marketCapUsd: null });
    expect(text(html)).toBe('USD Coin USDC View on CoinGecko (opens in a new tab)');
    expect(html).not.toContain('<svg class');
    expect(text(render(undefined))).toBe('USD Coin USDC Loading…');
    expect(text(render(USDC, 'PT'))).toContain('Volume em 24h $18,88 bi Capitalização de mercado $69,22 bi Ver na CoinGecko (abre em uma nova aba)');
  });
  it('names a token by its network\'s chain and contract, or the network\'s native coin, never by its ticker', () => {
    expect(previewIdentity('Base', USDC_BASE, 6, false)).toEqual({ chain: 'eip155:8453', asset: USDC_BASE, decimals: 6 });
    expect(previewIdentity('Base (8453)', null, 18, true)).toEqual({ chain: 'eip155:8453', asset: 'native', decimals: 18 });
    expect(previewIdentity('Solana', 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', 6, false)?.chain).toBe(SOLANA_MAINNET_CHAIN);
    expect(previewIdentity('Bitcoin', null, null, false)).toEqual({ chain: BITCOIN_MAINNET, asset: 'native', decimals: null });
    // A symbol alone, a test network or an unknown network has no identity: no preview is requested.
    expect(previewIdentity('Base', null, null, false)).toBeNull();
    expect(previewIdentity('Base Sepolia', null, 18, true)).toBeNull();
    expect(previewIdentity('Polygon', USDC_BASE, 6, false)).toBeNull();
  });
  it('requests a token once (concurrent requests share it), reuses the answer, and retries a missing one after a minute', async () => {
    let now = 0;
    const fetcher = vi.fn(async (url: string) => url.includes('native') ? answer({ ok: false, code: 'MARKET_ASSET_UNMAPPED' }, 404) : answer({ ok: true, value: USDC }));
    const [first, second] = await Promise.all([loadMarketAsset(TOKEN.identity, fetcher as unknown as typeof fetch, () => now),
      loadMarketAsset(TOKEN.identity, fetcher as unknown as typeof fetch, () => now)]);
    expect(first).toEqual(USDC); expect(second).toEqual(USDC);
    expect(fetcher).toHaveBeenCalledExactlyOnceWith(`/api/market/asset?chain=eip155%3A8453&asset=${USDC_BASE}&decimals=6`, { credentials: 'same-origin' });
    now = 4 * 60_000;
    await loadMarketAsset(TOKEN.identity, fetcher as unknown as typeof fetch, () => now);
    expect(fetcher).toHaveBeenCalledTimes(1);
    const native = { chain: 'eip155:8453', asset: 'native', decimals: 18 };
    expect(await loadMarketAsset(native, fetcher as unknown as typeof fetch, () => now)).toBeNull();
    now += 59_999;
    await loadMarketAsset(native, fetcher as unknown as typeof fetch, () => now);
    expect(fetcher).toHaveBeenCalledTimes(2);
    now += 1;
    await loadMarketAsset(native, fetcher as unknown as typeof fetch, () => now);
    expect(fetcher).toHaveBeenCalledTimes(3);
  });
});
