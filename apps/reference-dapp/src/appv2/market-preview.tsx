// SPDX-License-Identifier: AGPL-3.0-only
'use client';
/**
 * Build 14 — the V2 token selector's market preview: lingering on a token (pointer, keyboard focus, or a long press on a touch screen) shows,
 * beside the selector, CoinGecko's price, 24h change, last-24-hours prices, 24h volume and market cap for that token, and a link to its CoinGecko
 * page. Informational only: it never changes the selection, a quote, a simulation or an execution, and a tap or click still selects the token.
 *
 * - The token is named by its canonical identity (network chain + contract, or the network's native coin; `domain/market-asset.ts`), never by its
 *   ticker; a token CoinGecko does not list for exactly that contract shows no preview.
 * - Data is requested only when a preview opens (after a short delay), once per token: concurrent requests share one, and an answer is reused
 *   for 5 minutes (a missing one, 1 minute). Opening the selector requests nothing. The server keeps its own cache and backoff.
 * - The preview is placed beside the selector (or under or over the token where there is no room beside it), always inside the window, and
 *   stays open while the pointer moves into it, so its link can be followed. Leaving both, Escape, scrolling or a press elsewhere closes it.
 */
import { createContext, useCallback, useContext, useEffect, useId, useLayoutEffect, useRef, useState, type ButtonHTMLAttributes, type ReactNode,
  type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { useLocale } from '../i18n/locale';
import { coinGeckoAssetPage, marketAssetFrom, marketAssetKey, type MarketAsset, type MarketAssetIdentity } from '../domain/market-asset';
import { marketCap, percent, price, sparklinePath } from './market-cards';
import { Icon, paths } from './icons';
import styles from './market-preview.module.css';

export const PREVIEW_DELAY_MS = 350;
const SWITCH_DELAY_MS = 120, CLOSE_DELAY_MS = 160, LONG_PRESS_MS = 500, CLIENT_TTL_MS = 5 * 60_000, MISSING_TTL_MS = 60_000;

/** What a token row or tile hands the preview: its identity, and the name, symbol and mark it already shows. */
export type PreviewToken = { readonly key: string; readonly identity: MarketAssetIdentity; readonly name: string; readonly symbol: string; readonly mark: ReactNode };

const answers = new Map<string, { readonly at: number; readonly value: MarketAsset | null }>(), running = new Map<string, Promise<MarketAsset | null>>();
/** One token's market data from FloFi's own route: a fresh answer is reused, and concurrent requests for the same token share one. */
export function loadMarketAsset(identity: MarketAssetIdentity, fetcher: typeof fetch = fetch, now: () => number = Date.now): Promise<MarketAsset | null> {
  const key = marketAssetKey(identity), kept = answers.get(key);
  if (kept && now() - kept.at < (kept.value ? CLIENT_TTL_MS : MISSING_TTL_MS)) return Promise.resolve(kept.value);
  const pending = running.get(key);
  if (pending) return pending;
  const query = new URLSearchParams({ chain: identity.chain, asset: identity.asset, ...identity.decimals !== null ? { decimals: String(identity.decimals) } : {} });
  const request = fetcher(`/api/market/asset?${query}`, { credentials: 'same-origin' })
    .then(async response => response.ok ? marketAssetFrom(((await response.json()) as { value?: unknown } | null)?.value) : null, () => null)
    .then(value => { answers.set(key, { at: now(), value }); return value; })
    .finally(() => running.delete(key));
  running.set(key, request);
  return request;
}
/** Forgets the answers kept in this page (tests). */
export function resetMarketAssets() { answers.clear(); running.clear(); }

/** `keys: false` (the shortcut tiles, whose arrows move between tiles): → does not move into the preview. */
type Bind = (token: PreviewToken | null, options?: { readonly keys?: boolean }) => ButtonHTMLAttributes<HTMLButtonElement>;
const PreviewContext = createContext<Bind>(() => ({}));
/** The handlers a token row or tile spreads on its button (none outside a selector that offers previews). */
export const usePreviewBind = () => useContext(PreviewContext);
export const PreviewProvider = PreviewContext.Provider;

type Open = { readonly token: PreviewToken; readonly anchor: HTMLElement; readonly via: 'pointer' | 'focus' | 'touch' };
const clamp = (value: number, low: number, high: number) => Math.min(Math.max(value, low), Math.max(low, high));

/** The preview's state and handlers for one selector panel. */
export function useMarketPreview(panel: RefObject<HTMLElement | null>) {
  const [open, setOpen] = useState<Open | null>(null);
  const [data, setData] = useState<{ readonly key: string; readonly value: MarketAsset | null } | null>(null);
  const box = useRef<HTMLDivElement>(null), link = useRef<HTMLAnchorElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null), press = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pressed = useRef(false), start = useRef<{ x: number; y: number } | null>(null), current = useRef<Open | null>(null);
  current.current = open;
  const id = useId();
  const clear = () => { if (timer.current) clearTimeout(timer.current); timer.current = null; };
  const show = useCallback((next: Open) => { clear(); setOpen(next); }, []);
  const close = useCallback(() => { clear(); setOpen(null); }, []);
  const later = (ms: number, action: () => void) => { clear(); timer.current = setTimeout(action, ms); };

  // Requested only once a preview is open, and only for that token.
  const key = open ? marketAssetKey(open.token.identity) : null;
  useEffect(() => {
    if (!open || !key) return;
    let live = true;
    void loadMarketAsset(open.token.identity).then(value => { if (live) setData({ key, value }); });
    return () => { live = false; };
  }, [key]);
  const value = data && data.key === key ? data.value : undefined;
  // A token CoinGecko does not list (or no answer): nothing to show.
  useEffect(() => { if (open && value === null) close(); }, [open, value, close]);

  // Beside the selector (right, else left); without room beside it, under (else over) the token; always inside the window.
  useLayoutEffect(() => {
    const element = box.current, anchor = open?.anchor, frame = panel.current;
    if (!element || !anchor || !frame) return;
    const place = () => {
      const side = frame.getBoundingClientRect(), row = anchor.getBoundingClientRect(), own = element.getBoundingClientRect();
      const gap = 8, margin = 8, width = window.innerWidth, height = window.innerHeight;
      let left = side.right + gap, top = row.top + row.height / 2 - own.height / 2;
      if (left + own.width > width - margin) left = side.left - gap - own.width;
      if (left < margin) {
        left = clamp(row.left, margin, width - own.width - margin);
        top = row.bottom + gap + own.height <= height - margin ? row.bottom + gap : row.top - gap - own.height;
      }
      element.style.left = `${Math.round(left)}px`;
      element.style.top = `${Math.round(clamp(top, margin, height - own.height - margin))}px`;
    };
    place();
    window.addEventListener('resize', place);
    return () => window.removeEventListener('resize', place);
  }, [open, value, panel]);

  // Scrolling the list, or a press outside the token and the preview, closes it.
  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => {
      const target = event.target as Node;
      if (!box.current?.contains(target) && !open.anchor.contains(target)) close();
    };
    const scrolled = (event: Event) => { if (!box.current?.contains(event.target as Node)) close(); };
    document.addEventListener('pointerdown', outside, true);
    document.addEventListener('scroll', scrolled, true);
    return () => { document.removeEventListener('pointerdown', outside, true); document.removeEventListener('scroll', scrolled, true); };
  }, [open, close]);
  useEffect(() => () => { clear(); if (press.current) clearTimeout(press.current); }, []);

  const bind: Bind = useCallback((token, options) => {
    if (!token) return {};
    const shown = current.current?.token.key === token.key;
    return {
      'aria-describedby': shown ? id : undefined,
      onPointerEnter: event => {
        if (event.pointerType === 'touch') return;
        const anchor = event.currentTarget;
        later(current.current ? SWITCH_DELAY_MS : PREVIEW_DELAY_MS, () => show({ token, anchor, via: 'pointer' }));
      },
      onPointerLeave: event => { if (event.pointerType !== 'touch') later(CLOSE_DELAY_MS, close); },
      onFocus: event => {
        const anchor = event.currentTarget;
        if (anchor.matches(':focus-visible')) later(PREVIEW_DELAY_MS, () => show({ token, anchor, via: 'focus' }));
      },
      onBlur: event => { if (!box.current?.contains(event.relatedTarget as Node | null)) later(CLOSE_DELAY_MS, close); },
      // From a token whose preview is open, → reaches the preview's link (← or Escape comes back).
      onKeyDown: event => {
        if (options?.keys !== false && event.key === 'ArrowRight' && current.current?.token.key === token.key && link.current) { event.preventDefault(); event.stopPropagation(); link.current.focus(); }
      },
      // Touch: a long press shows the preview instead of choosing the token; a tap still chooses it.
      onPointerDown: event => {
        if (event.pointerType !== 'touch') return;
        const anchor = event.currentTarget;
        pressed.current = false; start.current = { x: event.clientX, y: event.clientY };
        if (press.current) clearTimeout(press.current);
        press.current = setTimeout(() => { pressed.current = true; show({ token, anchor, via: 'touch' }); }, LONG_PRESS_MS);
      },
      onPointerMove: event => {
        if (press.current && start.current && Math.hypot(event.clientX - start.current.x, event.clientY - start.current.y) > 8) { clearTimeout(press.current); press.current = null; }
      },
      onPointerUp: () => { if (press.current) clearTimeout(press.current); press.current = null; },
      onPointerCancel: () => { if (press.current) clearTimeout(press.current); press.current = null; },
      onContextMenu: event => { if (pressed.current) event.preventDefault(); },
      onClickCapture: event => { if (pressed.current) { pressed.current = false; event.preventDefault(); event.stopPropagation(); } },
    };
  }, [id, show, close]);

  const contains = (node: Node | null) => Boolean(node && box.current?.contains(node));
  const root = panel.current?.closest<HTMLElement>('[data-appv2]') ?? (typeof document === 'undefined' ? null : document.body);
  const element = open && value !== null && root ? createPortal(<MarketPreview id={id} token={open.token} value={value} box={box} link={link}
    onPointerEnter={clear} onPointerLeave={() => { if (open.via === 'pointer') later(CLOSE_DELAY_MS, close); }}
    onBack={escape => { open.anchor.focus({ preventScroll: true }); if (escape) close(); }}/>, root) : null;
  return { bind, element, contains, close, isOpen: open !== null };
}

/** The preview itself: the token's mark, name and symbol, then only what CoinGecko sent (nothing estimated), and its CoinGecko page. */
export function MarketPreview({ id, token, value, box, link, onPointerEnter, onPointerLeave, onBack }: { id: string; token: PreviewToken;
  value: MarketAsset | undefined; box?: RefObject<HTMLDivElement | null>; link?: RefObject<HTMLAnchorElement | null>; onPointerEnter?(): void;
  onPointerLeave?(): void; onBack?(escape: boolean): void }) {
  const { t: tr, language } = useLocale();
  const change = value?.change24h ?? null;
  return <div ref={box} id={id} className={styles.preview} role="group" aria-label={tr('{0} market information', token.name)}
    onPointerEnter={onPointerEnter} onPointerLeave={onPointerLeave}>
    <div className={styles.head}>
      <span className={styles.mark} aria-hidden="true">{token.mark}</span>
      <span className={styles.names}><span className={styles.name}>{token.name}</span><span className={styles.symbol}>{token.symbol}</span></span>
    </div>
    {value === undefined ? <p className={styles.note} role="status">{tr('Loading…')}</p> : <>
      {value.usd !== null && <p className={styles.quote}><span className={styles.price}>{price(value.usd, language)}</span>
        {change !== null && <span className={styles.change} data-direction={change > 0 ? 'up' : change < 0 ? 'down' : 'flat'}>{percent(change, language)}</span>}</p>}
      {value.history && <svg className={styles.chart} viewBox="0 0 120 32" preserveAspectRatio="none" role="img" aria-label={tr('Price over the last 24 hours')}>
        <path className={styles.area} d={`${sparklinePath(value.history)}L120,32L0,32Z`}/>
        <path className={styles.line} d={sparklinePath(value.history)} vectorEffect="non-scaling-stroke"/>
      </svg>}
      {(value.volume24hUsd !== null || value.marketCapUsd !== null) && <dl className={styles.facts}>
        {value.volume24hUsd !== null && <div><dt>{tr('24h volume')}</dt><dd>{marketCap(value.volume24hUsd, language)}</dd></div>}
        {value.marketCapUsd !== null && <div><dt>{tr('Market cap')}</dt><dd>{marketCap(value.marketCapUsd, language)}</dd></div>}
      </dl>}
      <a ref={link} className={styles.link} href={coinGeckoAssetPage(value.slug)} target="_blank" rel="noopener noreferrer"
        onKeyDown={event => { if (event.key === 'ArrowLeft' || event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); onBack?.(event.key === 'Escape'); } }}>
        {tr('View on CoinGecko')}<span className={styles.srOnly}>{` (${tr('opens in a new tab')})`}</span>
        <Icon size={12} stroke={2}>{paths.external}</Icon></a>
    </>}
  </div>;
}
