// SPDX-License-Identifier: AGPL-3.0-only
'use client';
import { useEffect, useState, type ReactNode } from 'react';
import { useLocale } from '../i18n/locale';
import { TokenBrandIcon } from '../components/brand-icon';
import { COINGECKO_API_URL, MARKET_ASSETS, marketOverviewFrom, type FearGreedSentiment, type MarketAssetSymbol, type MarketOverview } from '../domain/market-overview';
import { Icon, paths } from './icons';
import { Waiting } from './waiting';
import styles from './market-cards.module.css';

/**
 * Build 10, Build 13 — three informational market cards below "Build on the canvas" on the V2 start: the global market cap (its 24h change and
 * volume, and CoinGecko's own last-24-hours chart, or BTC dominance on a plan without it), BTC/ETH/SOL prices and Alternative.me's Fear & Greed
 * index (CoinGecko's own, since Build 14). Each card and price links to its CoinGecko page. Read once per visit from FloFi's own `GET /api/market/overview` (the server reads CoinGecko with its key, which never reaches the
 * browser). Nothing here starts, changes or prices a workflow; if a part cannot be read, its card says so and the page is unchanged. Every
 * drawing is of real values only: the line is CoinGecko's points as given, the gauge's marker sits at the index itself.
 */
export type MarketRead = { readonly state: 'loading' } | { readonly state: 'done'; readonly overview: MarketOverview | null };
type Locale = 'EN' | 'PT';
const intl = (language: Locale) => language === 'PT' ? 'pt-BR' : 'en-US';
// V2 writes US dollars as "$" in both languages (portfolio-store.ts `formatUsd`).
const dollars = (text: string) => text.replace(/US\$\s?/, '$');
/** Build 14: where each card and price leads on CoinGecko (opened in a new tab). */
export const MARKET_LINKS = { marketCap: 'https://www.coingecko.com/en/charts', fearGreed: 'https://www.coingecko.com/en/charts/fear-and-greed-index' } as const;
export const COIN_PAGES: Readonly<Record<MarketAssetSymbol, string>> = { BTC: 'https://www.coingecko.com/en/coins/bitcoin',
  ETH: 'https://www.coingecko.com/en/coins/ethereum', SOL: 'https://www.coingecko.com/en/coins/solana' };

export const marketCap = (usd: number, language: Locale) => dollars(new Intl.NumberFormat(intl(language),
  { style: 'currency', currency: 'USD', notation: 'compact', minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(usd));
export const price = (usd: number, language: Locale) => {
  const digits = usd >= 1000 ? 0 : usd >= 1 ? 2 : 4;
  return dollars(new Intl.NumberFormat(intl(language), { style: 'currency', currency: 'USD', minimumFractionDigits: digits, maximumFractionDigits: digits }).format(usd));
};
export const percent = (change: number, language: Locale) => new Intl.NumberFormat(intl(language),
  { style: 'percent', signDisplay: 'exceptZero', minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(change / 100);
const dominance = (share: number, language: Locale) => new Intl.NumberFormat(intl(language),
  { style: 'percent', minimumFractionDigits: 1, maximumFractionDigits: 1 }).format(share / 100);
const direction = (change: number) => change > 0 ? 'up' : change < 0 ? 'down' : 'flat';

/** The sparkline's path: each of the source's points in order, spread evenly across the width and scaled to its own range (nothing added). */
export function sparklinePath(points: readonly number[], width = 120, height = 32, pad = 3): string {
  const low = Math.min(...points), span = Math.max(...points) - low;
  return points.map((value, index) => `${index ? 'L' : 'M'}${(index / (points.length - 1) * width).toFixed(2)},`
    + `${(span ? pad + (1 - (value - low) / span) * (height - 2 * pad) : height / 2).toFixed(2)}`).join('');
}
/** The gauge: a half circle from 0 (left) to 100 (right), in four equal bands; `at` places a point on it. */
const GAUGE_RADIUS = 40;
const GAUGE_BANDS = [{ from: 0, to: 25, tone: 'red' }, { from: 25, to: 50, tone: 'orange' }, { from: 50, to: 75, tone: 'yellow' }, { from: 75, to: 100, tone: 'green' }] as const;
export const gaugePoint = (value: number, radius = GAUGE_RADIUS): readonly [number, number] => {
  const angle = Math.PI * (1 - Math.min(Math.max(value, 0), 100) / 100);
  return [50 + radius * Math.cos(angle), 50 - radius * Math.sin(angle)];
};
const arc = (from: number, to: number) => {
  const [x0, y0] = gaugePoint(from), [x1, y1] = gaugePoint(to);
  return `M${x0.toFixed(2)},${y0.toFixed(2)}A${GAUGE_RADIUS},${GAUGE_RADIUS} 0 0 1 ${x1.toFixed(2)},${y1.toFixed(2)}`;
};

function Change({ value, language }: { value: number | null; language: Locale }) {
  if (value === null) return null;
  return <span className={styles.change} data-direction={direction(value)}>{percent(value, language)}</span>;
}
/**
 * Build 14: a link to CoinGecko whose hit area covers its card (or its price row); its mark shows on hover and keyboard focus (always, faintly,
 * on touch screens). Its name says where it goes and that it opens a new tab.
 */
function OutLink({ href, className, children }: { href: string; className: string | undefined; children: ReactNode }) {
  const { t: tr } = useLocale();
  return <a className={className} href={href} target="_blank" rel="noopener noreferrer">{children}
    <span className={styles.srOnly}>{`, ${tr('on CoinGecko, opens in a new tab')}`}</span>
    <span className={styles.external} aria-hidden="true"><Icon size={12} stroke={2}>{paths.external}</Icon></span></a>;
}
function Sparkline({ points, label }: { points: readonly number[]; label: string }) {
  const line = sparklinePath(points);
  return <svg className={styles.sparkline} viewBox="0 0 120 32" preserveAspectRatio="none" role="img" aria-label={label}>
    <path className={styles.sparkArea} d={`${line}L120,32L0,32Z`}/>
    <path className={styles.sparkLine} d={line} vectorEffect="non-scaling-stroke"/>
  </svg>;
}
function Gauge({ value }: { value: number }) {
  const [x, y] = gaugePoint(value);
  return <svg className={styles.gauge} viewBox="0 0 100 58" aria-hidden="true">
    {GAUGE_BANDS.map(band => <path key={band.tone} className={styles.band} data-tone={band.tone} d={arc(band.from + (band.from ? 1 : 0), band.to - (band.to < 100 ? 1 : 0))}/>)}
    <circle className={styles.marker} data-gauge-marker="" cx={x.toFixed(2)} cy={y.toFixed(2)} r="6"/>
  </svg>;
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
  const missing = <p className={styles.note}>{read.state === 'loading' ? <Waiting>{tr('Loading…')}</Waiting> : tr('Unavailable')}</p>;
  const label = (sentiment: FearGreedSentiment) => tr(sentiment === 'extreme_fear' ? 'Extreme Fear' : sentiment === 'fear' ? 'Fear'
    : sentiment === 'neutral' ? 'Neutral' : sentiment === 'greed' ? 'Greed' : 'Extreme Greed');
  const cap = overview?.marketCap, history = overview?.marketCapHistory, fear = overview?.fearGreed;

  return <section className={styles.market} aria-label={tr('Market overview')} aria-busy={read.state === 'loading'}>
    <div className={styles.cards}>
      <div className={styles.card}>
        <h2 className={styles.title}><OutLink href={MARKET_LINKS.marketCap} className={styles.cardLink}>{tr('Market cap')}</OutLink><span className={styles.window}>{tr('24h')}</span></h2>
        {cap ? <>
          <p className={styles.headline}><span className={styles.big}>{marketCap(cap.usd, language)}</span><Change value={cap.change24h} language={language}/></p>
          {history ? <Sparkline points={history} label={tr('Market cap over the last 24 hours')}/>
            : cap.btcDominance !== null && <p className={styles.metric}><span>{tr('BTC dominance')}</span><span className={styles.metricValue}>{dominance(cap.btcDominance, language)}</span></p>}
          {cap.volume24hUsd !== null && <p className={styles.metric}><span>{tr('24h volume')}</span><span className={styles.metricValue}>{marketCap(cap.volume24hUsd, language)}</span></p>}
        </> : missing}
      </div>

      <div className={styles.card}>
        <h2 className={styles.title}>{tr('Prices')}<span className={styles.window}>{tr('24h')}</span></h2>
        {overview?.prices ? <ul className={styles.rows}>
          {MARKET_ASSETS.map(asset => {
            const item = overview.prices?.find(entry => entry.symbol === asset.symbol);
            return <li key={asset.symbol} className={styles.row}>
              <span className={styles.assetIcon} aria-hidden="true"><TokenBrandIcon symbol={asset.symbol}/></span>
              <OutLink href={COIN_PAGES[asset.symbol]} className={styles.rowLink}><abbr className={styles.symbol} title={asset.name}>{asset.symbol}</abbr></OutLink>
              {item ? <><span className={styles.price}>{price(item.usd, language)}</span><Change value={item.change24h} language={language}/></>
                : <span className={styles.price}>{tr('Unavailable')}</span>}
            </li>;
          })}
        </ul> : missing}
      </div>

      <div className={styles.card}>
        <h2 className={styles.title}><OutLink href={MARKET_LINKS.fearGreed} className={styles.cardLink}>{tr('Fear & Greed')}</OutLink></h2>
        {fear ? <div className={styles.fear}>
          <Gauge value={fear.value}/>
          <p className={styles.score}><span className={styles.big}>{fear.value}</span><span className={styles.sentiment}>{label(fear.sentiment)}</span></p>
        </div> : missing}
        <p className={styles.attribution}>{tr('Index from')} CoinGecko</p>
      </div>
    </div>
    {/* P01: the attribution line keeps its place while the overview loads (it is filled, not inserted, when the data arrives). */}
    <p className={styles.source} aria-hidden={overview ? undefined : true}>{overview ? <a href={COINGECKO_API_URL} target="_blank" rel="noopener noreferrer">{tr('Market data from CoinGecko')}</a> : '\u00a0'}</p>
  </section>;
}
