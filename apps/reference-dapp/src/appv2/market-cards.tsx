// SPDX-License-Identifier: AGPL-3.0-only
'use client';
import { useEffect, useState } from 'react';
import { useLocale } from '../i18n/locale';
import { MARKET_ASSETS, marketOverviewFrom, type FearGreedSentiment, type MarketOverview } from '../domain/market-overview';
import styles from './market-cards.module.css';

/**
 * Build 10 — three informational market cards below "Build on the canvas" on the V2 start: total crypto market cap, BTC/ETH/SOL prices and the
 * Fear & Greed index. Read once per visit from FloFi's own `GET /api/market/overview` (CoinGecko, read by the server with its key, which never
 * reaches the browser). Nothing here starts, changes or prices a workflow; if the data cannot be read, each card says so and the page is unchanged.
 */
export type MarketRead = { readonly state: 'loading' } | { readonly state: 'done'; readonly overview: MarketOverview | null };
type Locale = 'EN' | 'PT';
const intl = (language: Locale) => language === 'PT' ? 'pt-BR' : 'en-US';
// V2 writes US dollars as "$" in both languages (portfolio-store.ts `formatUsd`).
const dollars = (text: string) => text.replace(/US\$\s?/, '$');

export const marketCap = (usd: number, language: Locale) => dollars(new Intl.NumberFormat(intl(language),
  { style: 'currency', currency: 'USD', notation: 'compact', minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(usd));
export const price = (usd: number, language: Locale) => {
  const digits = usd >= 1000 ? 0 : usd >= 1 ? 2 : 4;
  return dollars(new Intl.NumberFormat(intl(language), { style: 'currency', currency: 'USD', minimumFractionDigits: digits, maximumFractionDigits: digits }).format(usd));
};
export const percent = (change: number, language: Locale) => new Intl.NumberFormat(intl(language),
  { style: 'percent', signDisplay: 'exceptZero', minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(change / 100);
const direction = (change: number) => change > 0 ? 'up' : change < 0 ? 'down' : 'flat';

function Change({ value, language }: { value: number | null; language: Locale }) {
  if (value === null) return null;
  return <span className={styles.change} data-direction={direction(value)}>{percent(value, language)}</span>;
}

export function MarketCards() {
  const [read, setRead] = useState<MarketRead>({ state: 'loading' });
  useEffect(() => {
    const controller = new AbortController();
    fetch('/api/market/overview', { credentials: 'same-origin', signal: controller.signal })
      .then(async response => response.ok ? marketOverviewFrom(((await response.json()) as { value?: unknown })?.value) : null)
      .then(overview => setRead({ state: 'done', overview }), () => { if (!controller.signal.aborted) setRead({ state: 'done', overview: null }); });
    return () => controller.abort();
  }, []);
  return <MarketCardsView read={read}/>;
}

export function MarketCardsView({ read }: { read: MarketRead }) {
  const { t: tr, language } = useLocale();
  const overview = read.state === 'done' ? read.overview : null;
  const missing = <p className={styles.note}>{tr(read.state === 'loading' ? 'Loading…' : 'Unavailable')}</p>;
  const label = (sentiment: FearGreedSentiment) => tr(sentiment === 'extreme_fear' ? 'Extreme Fear' : sentiment === 'fear' ? 'Fear'
    : sentiment === 'neutral' ? 'Neutral' : sentiment === 'greed' ? 'Greed' : 'Extreme Greed');

  return <section className={styles.market} aria-label={tr('Market overview')} aria-busy={read.state === 'loading'}>
    <div className={styles.cards}>
      <div className={styles.card}>
        <h2 className={styles.title}>{tr('Market cap')}</h2>
        {overview?.marketCap ? <>
          <p className={styles.value}>{marketCap(overview.marketCap.usd, language)}</p>
          <p className={styles.note}><Change value={overview.marketCap.change24h} language={language}/> <span>{tr('24h')}</span></p>
        </> : missing}
      </div>

      <div className={`${styles.card} ${styles.wide}`}>
        <h2 className={styles.title}>{tr('Prices')}<span className={styles.window}>{tr('24h')}</span></h2>
        {overview?.prices ? <ul className={styles.rows}>
          {MARKET_ASSETS.map(asset => {
            const item = overview.prices?.find(entry => entry.symbol === asset.symbol);
            return <li key={asset.symbol} className={styles.row}>
              <abbr className={styles.symbol} title={asset.name}>{asset.symbol}</abbr>
              {item ? <><span className={styles.price}>{price(item.usd, language)}</span><Change value={item.change24h} language={language}/></>
                : <span className={styles.price}>{tr('Unavailable')}</span>}
            </li>;
          })}
        </ul> : missing}
      </div>

      <div className={styles.card}>
        <h2 className={styles.title}>{tr('Fear & Greed')}</h2>
        {overview?.fearGreed ? <>
          <p className={styles.value}>{overview.fearGreed.value} <span className={styles.sentiment}>{label(overview.fearGreed.sentiment)}</span></p>
          <span className={styles.meter} aria-hidden="true"><span style={{ width: `${overview.fearGreed.value}%` }}/></span>
        </> : missing}
      </div>
    </div>
    <p className={styles.source}>{tr('Market data from CoinGecko')}</p>
  </section>;
}
