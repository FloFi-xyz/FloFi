// SPDX-License-Identifier: AGPL-3.0-only
'use client';
/**
 * APPV2 — the token and network selector of the V2 Canvas cards (owner-requested 2026-12-05; a familiar token-selector interaction drawn with
 * FloFi's own Design System). It is a presentation of the existing side panel (`AssetPickerPresentationContext` in `composer-card.tsx`): it opens
 * beside its card where the existing panel opens, shows that panel's own data, and every choice it offers is that panel's own choice
 * (`AssetPickerView`). The token registry, the networks offered, the searches and what a choice does are unchanged.
 *
 * Top to bottom: the title and Close; the search field, with the network control at its right; the action's shortcuts as tiles (the existing
 * shortcuts of this action and network — never a popularity or volume ranking); then the list: the existing search's results (the network's
 * validated catalog, or the verified Solana catalog), a lending card's reserve or market catalog, or, where the network has no catalog search,
 * the shortcuts themselves narrowed by the field. "All networks" is not offered: no card browses tokens across networks.
 */
import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from 'react';
import { assetDisplayName, SOLANA_MAINNET_CHAIN, type CanonicalAsset } from '@defi-workflow-engine/action-registry';
import { hasRegisteredMark } from '../domain/asset-identity';
import { useLocale } from '../i18n/locale';
import type { AssetPickerView } from '../components/composer-card';
import { NetworkBrandIcon, ProviderLogo, TokenBrandIcon } from '../components/brand-icon';
import { assetSelected, useAssetSearch } from '../components/asset-search';
import { solanaReference, useSolanaVerifiedSearch } from '../components/solana-verified-asset-search';
import { LendingReservePicker, retrySearchField } from '../components/lending-card-picker';
import { PANEL_SAFE_BOTTOM, PANEL_SAFE_TOP, useRevealPanel } from '../components/canvas-panel-reveal';
import { networkCatalog, resolveNetworkAsset } from '../domain/asset-catalogs';
import { networkIdentity } from '../domain/network-registry';
import { marketAssetIdentity, type MarketAssetIdentity } from '../domain/market-asset';
import { Icon, paths } from './icons';
import { PreviewProvider, useMarketPreview, usePreviewBind } from './market-preview';
import styles from './asset-picker.module.css';
import { useTokenSearch } from '../state/automation-tokens';
import { unavailableText } from '../domain/market-intelligence-chat';
import { useKeptPortfolio } from './portfolio-store';
import { balanceText, holdingRef, holdingsOn, orderByBalance, type PickerHoldings } from './picker-balances';

/** BUILD-FLOFI-PRODUCT-FIX-004 (P03): a kept balance answer older than this is read again (in the background) when the selector opens. */
const BALANCE_FRESH_MS = 60_000;
type Balances = { readonly holdings: PickerHoldings; readonly chain: string | null; readonly language: 'EN' | 'PT' };
const heldOf = (b: Balances, address: string | null, native: boolean) =>
  b.holdings.state === 'ready' && b.chain ? b.holdings.held.get(holdingRef(b.chain, address, native)) : undefined;

/** How long a closing selector (and its network list) animates before it goes; matches the CSS. */
export const PICKER_EXIT_MS = 140;
type Translate = (value: string, ...parameters: (string | number)[]) => string;

/** Networks are named without their chain number (board 16 §9): "Base (8453)" reads "Base". */
export const plainNetwork = (network: string) => network.replace(/ \(\d+\)$/, '');
/** A contract address as a row shows it (the whole address is the row's title): `0x8335…2913`, or a Solana mint `EPjF…Dt1v`. */
export const shortAddress = (address: string) => /^0x/i.test(address) ? `${address.slice(0, 6)}…${address.slice(-4)}` : `${address.slice(0, 4)}…${address.slice(-4)}`;
const fold = (text: string) => text.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
/** The networks offered, narrowed by what was typed in the network list's field (by the shown name). */
export function networkMatches(options: readonly string[], query: string): readonly string[] {
  const wanted = fold(query.trim());
  return wanted ? options.filter(option => fold(plainNetwork(option)).includes(wanted)) : options;
}
/** A shortcut's real metadata: the network's catalog asset for that symbol (its name and contract), or nothing beyond the symbol. */
export function shortcutAsset(network: string, symbol: string): CanonicalAsset | null {
  const identity = networkIdentity(network) ?? networkIdentity(plainNetwork(network));
  return identity ? resolveNetworkAsset(identity.chain, { symbol }) : null;
}

/**
 * Build 14: a token's canonical identity for the market preview — the network's chain and its contract (or the network's native coin; on
 * Bitcoin the only asset is native BTC) — or null when the selector does not know it. Never a ticker alone.
 */
export function previewIdentity(network: string, address: string | null, decimals: number | null, native: boolean): MarketAssetIdentity | null {
  const identity = networkIdentity(network) ?? networkIdentity(plainNetwork(network));
  if (!identity) return null;
  return marketAssetIdentity(identity.chain, native || (!address && identity.key === 'bitcoin') ? 'native' : address, decimals);
}

/** A token's mark with its network's badge, as the card's own token chip shows it (decorative: the network control names the network). */
function Mark({ network, children }: { network: string; children: ReactNode }) {
  return <span className={styles.mark} aria-hidden="true">
    <span className={styles.markIcon}>{children}</span>
    <span className={styles.badge} title={plainNetwork(network)}><NetworkBrandIcon network={network}/></span>
  </span>;
}

type Row = { readonly key: string; readonly symbol: string; readonly name: string | null; readonly address: string | null; readonly selected: boolean;
  readonly mark: ReactNode; readonly identity: MarketAssetIdentity | null; choose(): void;
  /** P03: the wallet's balance of this token on this network and its USD value, when the shared read holds a positive one. */
  readonly balance?: { readonly amount: string; readonly usd: string | null } | undefined };
/** The list's rows: mark and badge, name, symbol, contract (when there is one) and the selection's check. */
function Rows({ rows, label, network }: { rows: readonly Row[]; label: string; network: string }) {
  const preview = usePreviewBind();
  return <ul className={styles.rows} aria-label={label}>
    {rows.map(row => <li key={row.key}>
      {/* The full contract is the row's native tooltip only where the market preview does not open: both at once, the tooltip covered the
          preview's chart. The row still shows the shortened contract. */}
      <button type="button" className={styles.row} data-picker-row="" aria-pressed={row.selected} data-selected={row.selected || undefined}
        title={row.identity ? undefined : row.address ?? undefined} onClick={row.choose}
        {...preview(row.identity && { key: row.key, identity: row.identity, name: row.name ?? row.symbol, symbol: row.symbol, mark: row.mark })}>
        <Mark network={network}>{row.mark}</Mark>
        <span className={styles.rowText}>
          <span className={styles.rowName} data-symbol={row.name ? undefined : ''}>{row.name ?? row.symbol}</span>
          {(row.name || row.address) && <span className={styles.rowMeta}>
            {row.name && <span className={styles.rowSymbol}>{row.symbol}</span>}
            {row.address && <span className={styles.rowAddress}>{shortAddress(row.address)}</span>}
          </span>}
        </span>
        {row.balance && <span className={styles.rowBalance} data-picker-balance="">
          <span className={styles.rowAmount}>{row.balance.amount}</span>{row.balance.usd && <span className={styles.rowUsd}>{row.balance.usd}</span>}
        </span>}
        {row.selected && <span className={styles.check}><Icon size={18} stroke={2}>{paths.check}</Icon></span>}
      </button>
    </li>)}
  </ul>;
}
function Status({ children }: { children: ReactNode }) { return <p className={styles.status} role="status">{children}</p>; }

const coinsMatching = (view: AssetPickerView, query: string) => { const wanted = fold(query.trim());
  return (view.coins ?? []).filter(coin => !wanted || fold(coin.symbol).includes(wanted) || fold(coin.name).includes(wanted)); };
/** Nothing in the network's own list; said only when no coin above it matched either. */
const noMatch = (view: AssetPickerView, query: string, tr: Translate) => coinsMatching(view, query).length ? null : <Status>{tr('No token matches this search.')}</Status>;
function DiscoveryRows({ view, query, balances, shown, tr }: { view: AssetPickerView; query: string; balances: Balances; shown: readonly (string | null)[]; tr: Translate }) {
  const discovery = view.discovery!;
  const search = useTokenSearch(discovery.network, query);
  if (search.status === 'loading') return <Status>{tr('Searching tokens…')}</Status>;
  if (search.status === 'unavailable') return <Status>{unavailableText(search.code, balances.language)}{' '}
    <button type="button" className={styles.retry} onClick={search.retry}>{tr('Try again')}</button></Status>;
  const known = new Set(shown.map(address => discovery.network === 'solana' ? address : address?.toLowerCase()));
  const matches = search.matches.filter(({ token }) => !known.has(token.mint) && discovery.accept(token));
  if (!matches.length) return shown.length ? null : noMatch(view, query, tr);
  const held = ({ token }: (typeof matches)[number]) => heldOf(balances, token.mint, false);
  return <Rows network={view.network} label={tr('Tokens found')} rows={orderByBalance(matches, held).map(match => {
    const { token, name } = match, symbol = token.symbol ?? tr('Token');
    return { key: token.mint, name, symbol, address: token.mint, selected: view.selectedReference === `${token.mint}@${token.decimals}`,
      identity: previewIdentity(view.network, token.mint, token.decimals, false), balance: rowBalance(held(match), balances),
      mark: <TokenBrandIcon symbol={symbol} network={view.network} address={token.mint}/>,
      choose: () => { discovery.choose(token); view.collapse(); } };
  })}/>;
}

/** A network's validated catalog, through the existing search (`useAssetSearch`): its results, states and total. */
function CatalogList({ view, chain, query, choose, tr, balances }: { view: AssetPickerView; chain: string; query: string; choose(asset: CanonicalAsset): void; tr: Translate;
  balances: Balances }) {
  const search = view.search?.source === 'catalog' ? view.search : null;
  const { status, results: found, total, retry } = useAssetSearch(chain, query, search?.assetClass, search?.accept);
  const held = (asset: CanonicalAsset) => heldOf(balances, asset.address, asset.kind === 'NATIVE');
  // P03: with nothing typed, the tokens the wallet holds lead the one list even when the catalog's first page does not include them (the action's own
  // filters still apply); a search lists its own matches, held ones first.
  const extra = !query.trim() && balances.holdings.state === 'ready' && status === 'ready' ? (networkCatalog(chain)?.assets ?? [])
    .filter(asset => (!search?.assetClass || asset.assetClass === search.assetClass) && (!search?.accept || search.accept(asset)) && held(asset)
      && !found.some(result => result.id === asset.id)) : [];
  const results = orderByBalance([...extra, ...found], held);
  const plain = plainNetwork(view.network), stocks = view.kind === 'stocks';
  const selected = view.selectedReference ?? view.symbol;
  const discovery = view.discovery && query.trim().length >= 2 ? <DiscoveryRows view={view} query={query} balances={balances} shown={results.map(a => a.address)} tr={tr}/> : null;
  if (!results.length && discovery) return discovery;
  if (status === 'loading' || status === 'idle') return <Status>{stocks ? tr('Loading Robinhood Stock Tokens…') : tr('Loading {0} tokens…', plain)}</Status>;
  if (status === 'unavailable') return <Status>{stocks ? tr('Robinhood Stock Tokens are unavailable right now.') : tr('{0} tokens are unavailable right now.', plain)}{' '}
    <button type="button" className={styles.retry} onClick={event => { retrySearchField(null, event.currentTarget)?.focus(); retry(); }}>{tr('Try again')}</button></Status>;
  if (!results.length) return stocks ? <Status>{tr('No Stock Token matches this search.')}</Status> : noMatch(view, query, tr);
  return <>
    <Rows network={view.network} label={stocks ? tr('Stock Token results') : tr('{0} token results', plain)} rows={results.map(asset => ({ key: asset.id, symbol: asset.symbol,
      name: assetDisplayName(asset), address: asset.address, selected: assetSelected(asset, selected), choose: () => choose(asset),
      identity: previewIdentity(view.network, asset.address, asset.decimals, asset.kind === 'NATIVE'), balance: rowBalance(held(asset), balances),
      mark: <TokenBrandIcon symbol={asset.symbol} network={chain} address={asset.address ?? undefined}/> }))}/>
    {discovery}
    {!query.trim() && total > results.length && <p className={styles.note}>{stocks ? tr('{0} Stock Tokens · type to search', total) : tr('{0} tokens · type to search', total)}</p>}
  </>;
}
/** The verified Solana catalog, through the existing search (`useSolanaVerifiedSearch`). */
function SolanaList({ view, query, choose, tr, balances }: { view: AssetPickerView; query: string; choose(reference: string): void; tr: Translate; balances: Balances }) {
  const accept = view.search?.source === 'solana' ? view.search.accept : undefined;
  const { status, catalog, results: found, retry } = useSolanaVerifiedSearch(query, accept);
  const held = (token: { readonly native: boolean; readonly mint: string }) => heldOf(balances, token.native ? null : token.mint, token.native);
  const extra = !query.trim() && catalog && balances.holdings.state === 'ready' ? catalog.assets
    .filter(token => (!accept || accept(token)) && held(token) && !found.some(result => result.native === token.native && result.mint === token.mint)) : [];
  const results = orderByBalance([...extra, ...found], held);
  const selected = view.selectedReference ?? view.symbol;
  const discovery = view.discovery && query.trim().length >= 2 ? <DiscoveryRows view={view} query={query} balances={balances} shown={results.map(a => a.native ? null : a.mint)} tr={tr}/> : null;
  if (!results.length && discovery) return discovery;
  if (status === 'loading') return <Status>{tr('Loading {0} tokens…', view.network)}</Status>;
  // Re-review (protocol-integrations 1): "Try again" leaves the page as the catalog is read again; focus goes to the selector's search field.
  if (status === 'unavailable') return <Status>{tr('{0} tokens are unavailable right now.', view.network)} <button type="button" className={styles.retry}
    onClick={event => { retrySearchField(null, event.currentTarget)?.focus(); retry(); }}>{tr('Try again')}</button></Status>;
  return <>
    {results.length ? <Rows network={view.network} label={tr('{0} token results', view.network)} rows={results.map(token => ({ key: token.native ? 'native' : token.mint,
      symbol: token.symbol, name: token.name, address: token.native ? null : token.mint, selected: selected === solanaReference(token), choose: () => choose(solanaReference(token)),
      balance: rowBalance(held(token), balances),
      identity: previewIdentity(view.network, token.native ? null : token.mint, token.decimals, token.native),
      mark: token.logoUrl && !hasRegisteredMark(SOLANA_MAINNET_CHAIN, token.native ? null : token.mint) ? <ProviderLogo mark={{ kind: 'logo', src: token.logoUrl, fallback: { kind: 'monogram', text: token.symbol.slice(0, 2), hue: 160 } }}/>
        : <TokenBrandIcon symbol={token.symbol} network={SOLANA_MAINNET_CHAIN} address={token.native ? undefined : token.mint}/> }))}/>
      : noMatch(view, query, tr)}
    {discovery}
    {catalog && catalog.excludedRecords > 0 && <p className={styles.note}>{tr('{0} entries excluded because display metadata is incomplete.', catalog.excludedRecords)}</p>}
    {catalog && !query.trim() && <p className={styles.note}>{tr('{0} tokens · type to search', catalog.assets.length)}</p>}
  </>;
}
/** The coins offered above any network's list, each with its own network's badge. */
function CoinRows({ view, query, tr, done }: { view: AssetPickerView; query: string; tr: Translate; done(): void }) {
  return <>{coinsMatching(view, query).map(coin => <Rows key={coin.symbol} network={coin.network} label={tr(coin.name)} rows={[{ key: coin.symbol, symbol: coin.symbol, name: coin.name, address: null, selected: coin.selected,
    identity: previewIdentity(coin.network, null, null, true), mark: <TokenBrandIcon symbol={coin.symbol} network={coin.network}/>, choose: () => { coin.choose(); done(); } }]}/>)}</>;
}
/** Where the network has no catalog search: the shortcuts themselves, narrowed by symbol or catalog name. */
function ShortcutList({ view, query, tr, balances }: { view: AssetPickerView; query: string; tr: Translate; balances: Balances }) {
  const wanted = fold(query.trim());
  const held = ({ asset }: { asset: CanonicalAsset | null }) => asset ? heldOf(balances, asset.address, asset.kind === 'NATIVE') : undefined;
  const choices = view.tokens.map(symbol => ({ symbol, asset: shortcutAsset(view.network, symbol) }))
    .filter(({ symbol, asset }) => !wanted || fold(symbol).includes(wanted) || (asset ? fold(assetDisplayName(asset)).includes(wanted) : false));
  const rows = view.localRows ? choices : orderByBalance(choices, held);
  if (!rows.length) return noMatch(view, query, tr);
  return <Rows network={view.network} label={tr('Tokens')} rows={rows.map(({ symbol, asset }) => ({ key: symbol, symbol, name: asset ? assetDisplayName(asset) : null,
    address: asset?.address ?? null, selected: symbol === view.symbol, choose: () => { view.chooseShortcut(symbol); view.collapse(); },
    identity: view.localRows ? null : previewIdentity(view.network, asset?.address ?? null, asset?.decimals ?? null, asset?.kind === 'NATIVE'),
    balance: view.localRows ? localBalance(view.localRows.get(symbol)) : rowBalance(held({ asset }), balances),
    mark: <TokenBrandIcon symbol={symbol} network={view.network} address={asset?.address ?? undefined}/> }))}/>;
}
const localBalance = (amount: string | undefined) => amount === undefined ? undefined : { amount, usd: null };
const rowBalance = (balance: ReturnType<typeof heldOf>, balances: Balances) => balance ? balanceText(balance, balances.language) : undefined;

/** The selector's height: 480px, or what a shorter Canvas holds between its top margin and its bottom controls (at least 280px). */
export function selectorHeight(paneHeight: number, zoom: number): number {
  const room = (paneHeight - PANEL_SAFE_TOP - PANEL_SAFE_BOTTOM) / (zoom > 0 ? zoom : 1);
  return Math.round(Math.max(280, Math.min(480, room)));
}
/** Sizes the selector to its Canvas (`--picker-h`), now and whenever the Canvas is resized; outside a Canvas the stylesheet's height stays. */
function useFitToCanvas(panel: RefObject<HTMLElement | null>) {
  useLayoutEffect(() => {
    const element = panel.current, pane = element?.closest<HTMLElement>('.react-flow');
    if (!element || !pane) return;
    const fit = () => {
      const viewport = pane.querySelector<HTMLElement>('.react-flow__viewport');
      const transform = viewport ? getComputedStyle(viewport).transform : 'none';
      const zoom = transform && transform !== 'none' ? new DOMMatrixReadOnly(transform).a : 1;
      element.style.setProperty('--picker-h', `${selectorHeight(pane.getBoundingClientRect().height, zoom)}px`);
    };
    fit();
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(fit) : null;
    observer?.observe(pane);
    return () => observer?.disconnect();
  }, [panel]);
}

/** Keeps a closing popover for its animation (`state: 'closing'`), then unmounts it. */
function usePresence(open: boolean, ms: number) {
  const [mounted, setMounted] = useState(open);
  useEffect(() => {
    if (open) { setMounted(true); return; }
    const timer = setTimeout(() => setMounted(false), ms);
    return () => clearTimeout(timer);
  }, [open, ms]);
  return { mounted: open || mounted, state: open ? 'open' : 'closing' } as const;
}

export function AssetPicker(view: AssetPickerView) {
  const { t: tr, language } = useLocale();
  // P03: the shared balance answer of the connected wallets (no request of its own); read again in the background when it is older than a minute.
  const kept = useKeptPortfolio(), refreshKept = useRef(kept.refresh); refreshKept.current = kept.refresh;
  const keptStale = (kept.evm || kept.solana) && !kept.loading && (!kept.portfolio || Date.now() - kept.at > BALANCE_FRESH_MS);
  // Once per opening (the selector is mounted when it opens).
  const staleAtOpen = useRef(!view.localRows && keptStale);
  useEffect(() => { if (staleAtOpen.current) refreshKept.current(); }, []);
  const balanceChain = view.search?.source === 'catalog' ? view.search.chain : (networkIdentity(view.network) ?? networkIdentity(plainNetwork(view.network)))?.chain ?? null;
  const balances: Balances = { holdings: holdingsOn(kept.portfolio, balanceChain), chain: balanceChain, language: language === 'PT' ? 'PT' : 'EN' };
  const titleId = useId(), menuId = useId();
  const panel = useRef<HTMLElement>(null), search = useRef<HTMLInputElement>(null);
  const networkButton = useRef<HTMLButtonElement>(null), menu = useRef<HTMLDivElement>(null), networkSearch = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState('');
  const [networksOpen, setNetworksOpen] = useState(false);
  const [networkQuery, setNetworkQuery] = useState('');
  const networkMenu = usePresence(networksOpen, PICKER_EXIT_MS);
  useFitToCanvas(panel);
  // Build 14: the market preview of the token the pointer or keyboard lingers on; a new search or network closes it.
  const preview = useMarketPreview(panel), closePreview = preview.close;
  useEffect(() => { closePreview(); }, [query, view.network, closePreview]);
  // Revealed like every side panel; where the card and the selector cannot both fit the Canvas's width, the selector comes first.
  useRevealPanel(panel, true);
  // Opening the selector puts the caret in its search field (the canvas never scrolls to it).
  useEffect(() => { search.current?.focus({ preventScroll: true }); }, []);
  useEffect(() => {
    if (!networksOpen) return;
    networkSearch.current?.focus({ preventScroll: true });
    const outside = (event: PointerEvent) => {
      const target = event.target as Node;
      if (!menu.current?.contains(target) && !networkButton.current?.contains(target)) setNetworksOpen(false);
    };
    document.addEventListener('pointerdown', outside);
    return () => document.removeEventListener('pointerdown', outside);
  }, [networksOpen]);

  const plain = plainNetwork(view.network);
  const lending = view.kind === 'token' ? view.lending : undefined;
  const offered = [...view.networks, ...view.unavailable.filter(option => !view.networks.includes(option))];
  const shownNetworks = networkMatches(offered, networkQuery);
  const isCurrent = (option: string) => option === view.network || plainNetwork(option) === plain;
  const closeNetworks = (focus: boolean) => { setNetworksOpen(false); setNetworkQuery(''); if (focus) networkButton.current?.focus({ preventScroll: true }); };
  function chooseNetwork(option: string) {
    if (view.unavailable.includes(option) && !view.networks.includes(option)) return;
    closeNetworks(true);
    view.chooseNetwork?.(option);
  }
  /**
   * APPV2 (FRONTEND-UX-6d): the token and bridge panels' own collapse returns focus to the card's control; the Stocks panel's does not. Closed
   * from the keyboard (a key was the last thing pressed in it), the Stocks selector returns focus to the control that names it (the card's
   * stock, `aria-controls`). After a pointer choice focus stays where it was: moved, it would reveal the card's own controls, shown on focus.
   */
  const keyed = useRef(true);
  const collapse = () => {
    const opener = view.kind === 'stocks' && keyed.current
      ? [...panel.current?.ownerDocument.querySelectorAll<HTMLElement>('[aria-controls]') ?? []].find(element => element.getAttribute('aria-controls') === view.id) : undefined;
    view.collapse();
    opener?.focus({ preventScroll: true });
  };
  // A token choice is the existing panel's own choice; the selector then closes and focus returns to the card's token control. A lending card's
  // picker stays open: it shows what the choice means there (funding by an earlier step, the selected market's facts).
  const done = () => { if (!lending) collapse(); };
  const chooseAsset = view.chooseAsset ? (asset: CanonicalAsset) => { view.chooseAsset!(asset); done(); } : undefined;
  const chooseReference = view.chooseReference ? (reference: string) => { view.chooseReference!(reference); done(); } : undefined;
  // P03: once the wallet's balances on this network are known, the shortcut tiles are the tokens it holds (none: no tiles); until then, as before.
  const chips = view.localRows || lending || query.trim() ? [] : balances.holdings.state === 'ready'
    ? view.tokens.filter(symbol => { const asset = shortcutAsset(view.network, symbol); return asset ? heldOf(balances, asset.address, asset.kind === 'NATIVE') : false; })
    : view.tokens;

  const searchCopy = lending ? lending.protocol ? { label: tr('Search tokens'), placeholder: tr('Search tokens') }
    : { label: tr('Search {0} Aave reserves', lending.network), placeholder: tr('Search by symbol or address…') }
    : view.kind === 'stocks' ? { label: tr('Search Stock Tokens'), placeholder: tr('Search by symbol or company name…') }
    : view.search?.source === 'solana' ? { label: tr('Search Solana tokens'), placeholder: tr('Search by symbol or mint…') }
    : view.search ? { label: tr('Search {0} tokens', plain), placeholder: tr('Search by symbol or name…') }
    : { label: tr('Search tokens'), placeholder: tr('Search tokens') };

  /** Arrow keys move between the field, the tiles (left and right) and the list (up and down); Home and End reach the list's ends. */
  function onKey(event: KeyboardEvent<HTMLElement>) {
    event.stopPropagation();
    const root = panel.current, target = event.target as HTMLElement;
    if (!root || !['ArrowDown', 'ArrowUp', 'ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    if (menu.current?.contains(target)) {
      const items = [...menu.current.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]:not(:disabled)')];
      const at = items.indexOf(target as HTMLButtonElement);
      if (event.key === 'ArrowLeft' || event.key === 'ArrowRight' || !items.length) return;
      event.preventDefault();
      if (event.key === 'ArrowUp' && at <= 0) { networkSearch.current?.focus(); return; }
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 : event.key === 'ArrowDown' ? Math.min(at + 1, items.length - 1) : at - 1;
      items[next]?.focus();
      return;
    }
    const tiles = [...root.querySelectorAll<HTMLButtonElement>('[data-picker-tile]')];
    const rows = [...root.querySelectorAll<HTMLButtonElement>('[data-picker-row]:not(:disabled)')];
    const firstRow = (): HTMLElement | null => rows[0] ?? root.querySelector<HTMLInputElement>('fieldset input[type="radio"]:checked')
      ?? root.querySelector<HTMLInputElement>('fieldset input[type="radio"]:not(:disabled)');
    const move = (element: HTMLElement | null | undefined) => { if (!element) return; event.preventDefault(); element.focus(); };
    if (target === search.current) {
      if (event.key === 'ArrowDown') move(tiles.find(tile => tile.dataset.selected !== undefined) ?? tiles[0] ?? firstRow());
      return;
    }
    const tile = tiles.indexOf(target as HTMLButtonElement);
    if (tile >= 0) {
      if (event.key === 'ArrowRight') move(tiles[Math.min(tile + 1, tiles.length - 1)]);
      else if (event.key === 'ArrowLeft') move(tiles[Math.max(tile - 1, 0)]);
      else if (event.key === 'ArrowDown') move(firstRow());
      else if (event.key === 'ArrowUp') move(search.current);
      return;
    }
    const row = rows.indexOf(target as HTMLButtonElement);
    if (row < 0) return;
    if (event.key === 'ArrowDown') move(rows[Math.min(row + 1, rows.length - 1)]);
    else if (event.key === 'ArrowUp') move(row > 0 ? rows[row - 1] : tiles.find(item => item.dataset.selected !== undefined) ?? tiles[0] ?? search.current);
    else if (event.key === 'Home') move(rows[0]);
    else if (event.key === 'End') move(rows[rows.length - 1]);
  }

  const title = view.kind === 'stocks' ? tr('Select stock') : tr('Select a token');
  const hide = view.kind === 'stocks' ? tr('Hide Stocks configuration') : view.kind === 'bridge' ? tr('Hide bridge picker') : tr('Hide token picker');
  return <section ref={panel} id={view.id} className={`${styles.picker} nodrag nopan nowheel`} data-asset-picker={view.kind} data-state={view.closing ? 'closing' : 'open'}
    role={view.localRows ? 'region' : 'dialog'} aria-modal={view.localRows ? undefined : false} aria-labelledby={titleId} inert={view.closing}
    onClick={event => event.stopPropagation()} onKeyDown={onKey} onPointerDownCapture={() => { keyed.current = false; }} onKeyDownCapture={event => {
      keyed.current = true;
      if (view.localRows && event.key === 'Enter' && event.target === search.current) event.preventDefault();
      if (event.key !== 'Escape') return;
      // Build 14: Escape in the market preview is the preview's own (back to its token); on a token with an open preview it closes the preview.
      if (preview.contains(event.target as Node)) return;
      event.preventDefault(); event.stopPropagation();
      if (networksOpen) closeNetworks(true); else if (preview.isOpen) preview.close(); else collapse();
    }}>
    <header className={styles.head}>
      <h2 id={titleId} className={styles.title}>{title}</h2>
      <button type="button" className={styles.close} aria-label={hide} title={hide} onClick={collapse}><Icon size={18}>{paths.close}</Icon></button>
    </header>

    <div className={styles.searchRow}>
      <div className={styles.search}>
        <label className={styles.searchField}>
          <Icon size={18}>{paths.search}</Icon>
          <span className={styles.srOnly}>{searchCopy.label}</span>
          <input ref={search} type="search" value={query} placeholder={searchCopy.placeholder} autoComplete="off" spellCheck={false} maxLength={64}
            onChange={event => setQuery(event.target.value)}/>
        </label>
        {view.chooseNetwork ? <button ref={networkButton} type="button" className={styles.network} aria-haspopup="menu" aria-expanded={networksOpen} aria-controls={networksOpen ? menuId : undefined}
          aria-label={`${tr(view.kind === 'bridge' ? view.side === 'destination' ? 'Destination network picker' : 'Source network picker' : 'Choose network')}: ${plain}`} title={plain}
          onClick={() => { if (networksOpen) closeNetworks(false); else setNetworksOpen(true); }}>
          <span className={styles.networkMark} aria-hidden="true"><NetworkBrandIcon network={view.network}/></span>
          <span className={styles.chevron} data-open={networksOpen || undefined}><Icon size={16} stroke={2}>{paths.down}</Icon></span>
        </button>
          : <span className={`${styles.network} ${styles.networkFixed}`} role="img" aria-label={tr(`${plain} network`)} title={plain}>
            <span className={styles.networkMark} aria-hidden="true"><NetworkBrandIcon network={view.network}/></span></span>}
      </div>
      {networkMenu.mounted && view.chooseNetwork && <div ref={menu} id={menuId} className={styles.menu} data-state={networkMenu.state} inert={!networksOpen}>
        <label className={styles.menuSearch}>
          <Icon size={16}>{paths.search}</Icon><span className={styles.srOnly}>{tr('Search networks')}</span>
          <input ref={networkSearch} type="search" value={networkQuery} placeholder={tr('Search networks')} autoComplete="off" spellCheck={false} maxLength={40}
            onChange={event => setNetworkQuery(event.target.value)} onKeyDown={event => {
              if (event.key === 'ArrowDown') { event.preventDefault(); menu.current?.querySelector<HTMLButtonElement>('[role="menuitemradio"]:not(:disabled)')?.focus(); }
            }}/>
        </label>
        <div role="menu" aria-label={tr('Choose network')} className={styles.menuList}>
          {shownNetworks.map(option => <button key={option} type="button" role="menuitemradio" aria-checked={isCurrent(option)} className={styles.menuItem}
            disabled={view.unavailable.includes(option) && !view.networks.includes(option)} onClick={() => chooseNetwork(option)}>
            <span className={styles.networkMark} aria-hidden="true"><NetworkBrandIcon network={option}/></span>
            <span className={styles.menuName}>{plainNetwork(option)}</span>
            {isCurrent(option) && <span className={styles.menuCheck}><Icon size={16} stroke={2}>{paths.check}</Icon></span>}
          </button>)}
          {!shownNetworks.length && <p className={styles.menuEmpty} role="status">{offered.length ? tr('No network matches this search.')
            : tr('No supported networks in the connected wallet environment.')}</p>}
        </div>
      </div>}
    </div>

    <PreviewProvider value={preview.bind}><div className={styles.body}>
      {chips.length > 0 && <div className={styles.tiles} role="group" aria-label={tr('Common tokens')}>
        {chips.map(symbol => {
          const asset = shortcutAsset(view.network, symbol), selected = symbol === view.symbol;
          const identity = previewIdentity(view.network, asset?.address ?? null, asset?.decimals ?? null, asset?.kind === 'NATIVE');
          const mark = <TokenBrandIcon symbol={symbol} network={view.network} address={asset?.address ?? undefined}/>;
          return <button key={symbol} type="button" className={styles.tile} data-picker-tile="" aria-pressed={selected} data-selected={selected || undefined}
            title={identity ? undefined : asset ? `${assetDisplayName(asset)}${asset.address ? ` · ${asset.address}` : ''}` : symbol} onClick={() => { view.chooseShortcut(symbol); done(); }}
            {...preview.bind(identity && { key: `tile:${symbol}`, identity, name: asset ? assetDisplayName(asset) : symbol, symbol, mark }, { keys: false })}>
            <Mark network={view.network}>{mark}</Mark>
            <span className={styles.tileSymbol}>{symbol}</span>
          </button>;
        })}
      </div>}
      <div className={styles.list} data-picker-list="">
        {view.kind !== 'stocks' && <p className={styles.listTitle} aria-hidden="true">{tr('Tokens')}</p>}
        {view.coins && <CoinRows view={view} query={query} tr={tr} done={done}/>}
        {lending ? <div className={styles.lending}><LendingReservePicker selected={view.symbol} data={lending} onSelect={view.chooseShortcut} onSelectMarket={view.chooseMarket} query={query}/></div>
          : view.search?.source === 'catalog' && chooseAsset ? <CatalogList view={view} chain={view.search.chain} query={query} choose={chooseAsset} tr={tr} balances={balances}/>
          : view.search?.source === 'solana' && chooseReference ? <SolanaList view={view} query={query} choose={chooseReference} tr={tr} balances={balances}/>
          : <ShortcutList view={view} query={query} tr={tr} balances={balances}/>}
      </div>
    </div></PreviewProvider>
    {preview.element}
  </section>;
}

/** The V2 Canvas's presentation of the token, bridge and Stocks side panels (given around the Canvas by the V2 editor). */
export const assetPickerPresentation = { Picker: AssetPicker, exitMs: PICKER_EXIT_MS } as const;
