// SPDX-License-Identifier: AGPL-3.0-only
'use client';
/**
 * BUILD AAVE-V3-CARD-CATALOG-FIX-001: the Aave V3 reserve catalog inside a lending card's own token picker (Supply, Borrow, Repay, Withdraw).
 * It lists every registered reserve of the card's market for the card's action (`lendingCardCatalog`), ordered and explained by the live market
 * read, with a search over the whole catalog and a toggle that reveals the reserves outside the action's first group. Choosing a reserve only
 * edits the card's draft: Review and Apply author it, and a fresh Simulation and Review follow before any wallet signature.
 */
import { displayTokenAmount } from '../domain/token-amount-display';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { useLocale } from '../i18n/locale';
import { TokenBrandIcon } from './brand-icon';
import { RESERVE_REASON_TEXT, SolanaLendingMarketFacts, solanaLendingPercent, useAaveReserves } from './lending-reserve-status';
import { hiddenCardReserves, lendingCardCatalog, solanaLendingCardCatalog, visibleCardReserves, type CardReserveEntry, type CardReserveNote, type CardReserveReason, type LendingKind,
  type SolanaCardMarketEntry, type SolanaCardMarketReason } from '../domain/lending-card-catalog';
import { useSolanaLendingMarkets } from '../state/solana-lending-reads';
import { solanaLendingProtocolLabel, type SolanaLendingProtocolId } from '../domain/solana-lending-authoring';

/** The earlier step funding the card's saved step, with the saved step's own network and reserve label. */
export type LendingPickerFunding = { readonly step: number; readonly symbol: string; readonly network: string };
export type LendingPickerData = { readonly kind: LendingKind; readonly account: string | null;
  /** The card's market by its registry network name ("Base"), never the card's display label ("Base (8453)"). */ readonly network: string;
  /** The earlier step whose delivered output this card's committed step spends (Swap → Supply), if any. */ readonly funded?: LendingPickerFunding | null;
  /** Reserves (underlying addresses) whose position an earlier step of this workflow opens: Withdraw after its Supply, Repay after its Borrow. */
  readonly opened?: readonly string[];
  /** BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: a Solana lending card's protocol and registry market id (absent on every Aave card). */
  readonly protocol?: SolanaLendingProtocolId; readonly market?: string };

const SHORT_REASON: Readonly<Record<CardReserveReason, string>> = Object.freeze({
  RESERVE_INACTIVE: 'Inactive', RESERVE_PAUSED: 'Paused', RESERVE_FROZEN: 'Frozen', SUPPLY_CAP_REACHED: 'Supply cap reached', BORROWING_DISABLED: 'Borrowing disabled',
  BORROW_CAP_REACHED: 'Borrow cap reached', NO_LIQUIDITY: 'No liquidity', ORACLE_UNAVAILABLE: 'No oracle price', ISOLATED_RESERVE_UNSUPPORTED: 'Isolated reserve',
  RESERVE_IDENTITY_MISMATCH: 'Unverified', NOT_LISTED_ON_CHAIN: 'Not listed', ACCOUNT_EMODE_UNSUPPORTED: 'E-Mode account', ACCOUNT_STATE_UNKNOWN: 'Account state unknown',
  LABEL_CONFLICT: 'Name conflicts with the token list', NO_DEBT: 'No debt to repay', NO_SUPPLY: 'Nothing supplied',
  ACCOUNT_ISOLATION_MODE: 'Isolation-mode account', SILOED_BORROWING_CONFLICT: 'Siloed borrowing conflict',
});
const NOTE_TEXT: Readonly<Record<CardReserveNote, string>> = Object.freeze({
  NOT_COLLATERAL: 'Doesn’t count as collateral', NO_WALLET_BALANCE: '0 in wallet', NO_COLLATERAL: 'Needs collateral first', NO_BORROW_CAPACITY: 'No borrowing capacity now',
  HEALTH_FACTOR_BELOW_MINIMUM: 'Health factor below 2', ACCOUNT_STATE_UNKNOWN: 'Account state unknown', STATUS_UNKNOWN: 'Live status unavailable',
  OPENED_BY_EARLIER_STEP: 'Opened by an earlier step',
});
const TOGGLE: Readonly<Record<LendingKind, string>> = Object.freeze({
  supply: 'Show assets with 0 balance', borrow: "Show reserves you can't borrow now", repay: 'Show reserves without debt', withdraw: 'Show reserves without a supplied position',
});
const EMPTY: Readonly<Record<LendingKind, string>> = Object.freeze({
  supply: 'Your wallet holds none of these assets on {0}.', borrow: 'No reserve can be borrowed on {0} right now.',
  repay: 'You have no Aave debt on {0}.', withdraw: 'You have no Aave supplied position on {0}.',
});
const REASON_CODES: Readonly<Record<string, string>> = Object.freeze({
  BASE_MAINNET_NOT_ENABLED: '{0} lending is not enabled on this deployment.', ARBITRUM_MAINNET_NOT_ENABLED: '{0} lending is not enabled on this deployment.',
  ETHEREUM_MAINNET_NOT_ENABLED: '{0} lending is not enabled on this deployment.', AVALANCHE_MAINNET_NOT_ENABLED: '{0} lending is not enabled on this deployment.', SUPPLY_RPC_RATE_LIMITED: 'The {0} network is busy. Try again in a moment.',
});
/** A base-unit amount for a compact row: six significant digits (the global rule), rounded down (a balance or liquidity is never overstated). */
export function compactLendingAmount(units: string, decimals: number): string {
  return displayTokenAmount({ units, decimals }, { rounding: 'down' })?.value ?? '—';
}
function figures(entry: CardReserveEntry, kind: LendingKind, tr: (value: string, ...args: (string | number)[]) => string): string | null {
  const amount = (units: string | undefined) => units === undefined ? null : `${compactLendingAmount(units, entry.decimals)} ${entry.symbol}`;
  const apy = entry.apyPercent === undefined ? null : tr('APY {0}%', entry.apyPercent.toFixed(2));
  const parts = kind === 'supply' ? [entry.walletBalance !== undefined ? tr('Wallet {0}', amount(entry.walletBalance)!) : null, apy]
    // The pool's liquidity bounds every Borrow; the owner's own limit (capacity, health factor 2) is checked by Simulate.
    : kind === 'borrow' ? [apy, entry.available !== undefined ? tr('Pool liquidity {0}', amount(entry.available)!) : null, entry.debt && entry.debt !== '0' ? tr('Debt {0}', amount(entry.debt)!) : null]
    : kind === 'repay' ? [entry.debt !== undefined ? tr('Debt {0}', amount(entry.debt)!) : null, entry.walletBalance !== undefined ? tr('Wallet {0}', amount(entry.walletBalance)!) : null]
    : [entry.supplied !== undefined ? tr('Supplied {0}', amount(entry.supplied)!) : null, apy];
  const shown = parts.filter((part): part is string => Boolean(part));
  return shown.length ? shown.join(' · ') : null;
}

/**
 * Final review (LENDING-1): the search field "Try again" moves focus to, as the market is read again (the button leaves the page then): this
 * picker's own, or, in V2's token selector, which draws the search field itself, that one. Never the page itself, where the Canvas's keys act.
 */
export function retrySearchField(own: HTMLInputElement | null, button: Pick<Element, 'closest'>): HTMLInputElement | null {
  return own ?? button.closest('[data-asset-picker]')?.querySelector<HTMLInputElement>('input[type="search"]') ?? null;
}
/**
 * The lending card's catalog picker: the Aave market's reserves, or (BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001) a Solana lending card's
 * protocol markets. A Solana card never reads the Aave market, and an Aave card never reads a Solana protocol.
 */
export function LendingReservePicker({ selected, data, onSelect, onSelectMarket, query }: { readonly selected: string; readonly data: LendingPickerData; onSelect(symbol: string): void;
  /** Solana lending: one exact registry market id of the card's protocol. */ onSelectMarket?: ((market: string) => void) | undefined;
  /**
   * APPV2 (the V2 token selector): the text of a search field the presentation draws itself. Given, the picker draws no search field of its own
   * and narrows its list by this text exactly as its own field would (a Solana market list, which has no field, is narrowed by symbol or market).
   * Absent (every existing page), the picker is unchanged.
   */
  query?: string | undefined }) {
  return data.protocol ? <SolanaLendingMarketPicker data={{ ...data, protocol: data.protocol }} onSelect={market => onSelectMarket?.(market)} query={query}/>
    : <AaveReservePicker selected={selected} data={data} onSelect={onSelect} query={query}/>;
}
function AaveReservePicker({ selected, data, onSelect, query: shownQuery }: { readonly selected: string; readonly data: LendingPickerData; onSelect(symbol: string): void; query?: string | undefined }) {
  const network = data.network;
  const { t: tr } = useLocale();
  const name = useId(), searchId = useId();
  const live = useAaveReserves(network, data.account);
  const opened = useMemo(() => new Set(data.opened ?? []), [data.opened]);
  const catalog = useMemo(() => lendingCardCatalog(data.kind, network, live, { opened }), [data.kind, network, live, opened]);
  const [showAll, setShowAll] = useState(false);
  const [ownQuery, setQuery] = useState('');
  const query = shownQuery ?? ownQuery;
  // The reserve selected when the picker opened stays in view, so moving the selection (keyboard or pointer) never hides where it started.
  const [pinned] = useState(() => new Set([selected]));
  const search = useRef<HTMLInputElement>(null);
  const hidden = hiddenCardReserves(catalog);
  // While the market is read, only the current reserve is listed: the list never narrows or re-sorts under the pointer when the read arrives.
  const options = catalog.state === 'LOADING' && !query ? catalog.entries.filter(entry => entry.symbol === selected)
    : visibleCardReserves(catalog, { showAll, query, selected, pinned });
  const retryable = !/_NOT_ENABLED$/.test(live?.code ?? '');
  const primaryCount = catalog.entries.filter(entry => entry.primary).length;
  const funded = data.funded ?? null;
  // Like the other token pickers, opening the list focuses the current reserve (keyboard users continue from the selection).
  const list = useRef<HTMLFieldSetElement>(null);
  useEffect(() => { list.current?.querySelector<HTMLInputElement>('input:checked')?.focus(); }, []);
  return <div className="lending-card-picker" data-kind={data.kind} data-live={catalog.state} data-provenance={catalog.provenance ?? 'UNKNOWN'} data-wallet-known={catalog.walletKnown || undefined}>
    <div className="lending-card-picker-status" role="status">
      {catalog.state === 'LOADING' && <p>{tr('Reading the {0} Aave market…', network)}</p>}
      {catalog.state === 'UNAVAILABLE' && <p>{tr(REASON_CODES[live?.code ?? ''] ?? 'Live {0} market data is unavailable right now. You can still choose a reserve; Simulate checks it on chain.', network)}
        {/* Retrying cannot enable a market the deployment has switched off. Focus moves to the search field, which stays while the market is read. */}
        {retryable && <>{' '}<button type="button" className="lending-card-picker-retry" onClick={event => {
          retrySearchField(search.current, event.currentTarget)?.focus(); live?.retry();
        }}>{tr('Try again')}</button></>}</p>}
      {catalog.state === 'LIVE' && catalog.provenance === 'MOCKED' && <p>{tr('Test fixture data (MOCKED): not a live market read.')}</p>}
      {catalog.state === 'LIVE' && !data.account && data.kind !== 'borrow' && <p>{tr('Connect a wallet to see your balances and positions.')}</p>}
      {catalog.state === 'NONE' && <p>{tr('Test network: reserves are listed from the registry; Simulate reads their state.')}</p>}
    </div>
    {funded && (selected === funded.symbol && network === funded.network
      ? <p className="lending-card-picker-funding">{tr('This step spends the {0} delivered by step {1}.', funded.symbol, funded.step)}</p>
      : <p className="lending-card-picker-funding" data-changed>{tr('Step {0} delivers {1} on {2}: with {3} on {4} this step is no longer funded by it and needs its own {3}. Review the change before applying it.',
        funded.step, funded.symbol, funded.network, selected, network)}</p>)}
    {shownQuery === undefined && <label className="lending-card-picker-search" htmlFor={searchId}>
      <span className="sr-only">{tr('Search {0} Aave reserves', network)}</span>
      <input ref={search} id={searchId} type="search" autoComplete="off" spellCheck={false} maxLength={64} value={query} placeholder={tr('Search by symbol or address…')}
        onChange={event => setQuery(event.target.value)}/>
    </label>}
    {!query && catalog.state === 'LIVE' && primaryCount === 0 && (catalog.walletKnown || data.kind === 'borrow') && <p className="muted lending-card-picker-empty">{tr(EMPTY[data.kind], network)}</p>}
    {options.length ? <fieldset ref={list} className="composer-stock-options composer-token-options lending-card-options">
      <legend className="sr-only">{tr('Choose an Aave reserve on {0}', network)}</legend>
      {options.map(entry => {
        const current = entry.symbol === selected, disabled = !entry.selectable && !current, detail = figures(entry, data.kind, tr);
        // "0 in wallet" only where the wallet figure itself is not shown.
        const notes = entry.notes.filter(note => note !== 'NO_WALLET_BALANCE' || entry.walletBalance === undefined);
        const why = entry.reason ? tr(SHORT_REASON[entry.reason]) : notes.length ? notes.map(note => tr(NOTE_TEXT[note])).join(' · ') : null;
        const describedBy = `${name}-${entry.address}`;
        return <label key={entry.address} className="composer-stock-option lending-card-option" data-selected={current || undefined} data-disabled={disabled || undefined}
          data-reserve={entry.address} data-reason={entry.reason ?? undefined} title={entry.reason ? tr(RESERVE_TEXT[entry.reason] ?? SHORT_REASON[entry.reason]) : undefined}>
          <input className="sr-only" type="radio" name={name} value={entry.symbol} aria-label={entry.symbol} aria-describedby={describedBy} checked={current} disabled={disabled}
            onChange={() => { if (!disabled && !current) onSelect(entry.symbol); }}/>
          <span className="composer-token-chip">
            <span className="composer-token-avatar" data-token={entry.symbol}><TokenBrandIcon symbol={entry.symbol} network={entry.chain} address={entry.address}/></span>
            <span className="lending-card-option-text">
              <span className="composer-amount-token">{entry.symbol}</span>
              <span id={describedBy} className="lending-card-option-detail">{[detail, why].filter(Boolean).join(' · ')}</span>
            </span>
          </span>
          <svg className="composer-stock-check" viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><path d="m3 8 3 3 7-7"/></svg>
        </label>;
      })}
    </fieldset> : <p className="muted lending-card-picker-empty">{tr(query ? 'No reserve matches this search.' : 'No reserve to show.')}</p>}
    {!query && hidden > 0 && <label className="lending-card-picker-toggle">
      <input type="checkbox" checked={showAll} onChange={event => setShowAll(event.target.checked)}/>
      <span>{tr(TOGGLE[data.kind])} ({hidden})</span>
    </label>}
  </div>;
}
const RESERVE_TEXT: Readonly<Partial<Record<CardReserveReason, string>>> = Object.freeze({ ...RESERVE_REASON_TEXT,
  LABEL_CONFLICT: 'This reserve label names a different token in the network token list, so it cannot be chosen by name.',
  NO_DEBT: 'You have no debt in this reserve to repay.', NO_SUPPLY: 'You have no supplied position in this reserve to withdraw.',
  ACCOUNT_ISOLATION_MODE: 'Your Aave account is in isolation mode. Flofi does not borrow against isolated collateral yet.',
  SILOED_BORROWING_CONFLICT: 'This reserve uses siloed borrowing and cannot be combined with your other Aave debt.' });

// ---------------------------------------------------------------------------------------------- BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001
const SOLANA_REASON: Readonly<Record<SolanaCardMarketReason, string>> = Object.freeze({
  MARKET_UNAVAILABLE: 'Market unavailable now', OPERATION_UNSUPPORTED: 'Not offered for this action', CAP_REACHED: 'Protocol cap reached',
});
/** Short market names: the Kamino Lend Main Market reserve, a Jupiter Lend Earn deposit, or a Jupiter Lend Borrow vault (its pair). */
export function solanaMarketName(entry: Pick<SolanaCardMarketEntry, 'product' | 'pair'>, tr: (value: string, ...args: (string | number)[]) => string, short = false): string {
  if (entry.product === 'JUPITER_VAULT' && entry.pair) return short ? `${entry.pair[0]}/${entry.pair[1]}` : tr('Borrow vault {0}/{1}', entry.pair[0], entry.pair[1]);
  return short ? tr(entry.product === 'JUPITER_EARN' ? 'Earn' : 'Main Market') : tr(entry.product === 'JUPITER_EARN' ? 'Earn (not collateral)' : 'Main Market');
}
/**
 * A Solana lending card's market list for its action and protocol (Kamino Lend: the Main Market reserves; Jupiter Lend: Earn and the Borrow
 * vaults), each with its base APR read on chain, and the full facts of the selected market below it. A symbol with several markets (Jupiter
 * Lend SOL: Earn, the SOL/USDC vault, the SOL/USDT vault) is several options, chosen explicitly. Choosing one only edits the card's draft.
 */
function SolanaLendingMarketPicker({ data, onSelect, query }: { readonly data: LendingPickerData & { readonly protocol: SolanaLendingProtocolId }; onSelect(market: string): void; query?: string | undefined }) {
  const { t: tr, language } = useLocale();
  const name = useId();
  // Opening the picker reads the protocol's markets afresh (never an earlier page's cached read); its facts say when they age past 2 minutes.
  const live = useSolanaLendingMarkets(data.protocol, true, true);
  const catalog = useMemo(() => solanaLendingCardCatalog(data.kind, data.protocol, live), [data.kind, data.protocol, live]);
  const provider = solanaLendingProtocolLabel(data.protocol) ?? data.protocol;
  const selected = catalog.entries.find(entry => entry.marketId === data.market) ?? null;
  const retryable = !/_NOT_ENABLED$/.test(live?.code ?? '');
  const funded = data.funded ?? null;
  const list = useRef<HTMLFieldSetElement>(null);
  useEffect(() => { list.current?.querySelector<HTMLInputElement>('input:checked')?.focus(); }, []);
  // APPV2: narrowed by the presentation's own search field (by symbol or market name); the selected market always stays listed.
  const wanted = query?.trim().toLowerCase() ?? '';
  const entries = wanted ? catalog.entries.filter(entry => entry.marketId === data.market
    || [entry.symbol, solanaMarketName(entry, tr), solanaMarketName(entry, tr, true)].some(text => text.toLowerCase().includes(wanted))) : catalog.entries;
  return <div className="lending-card-picker solana-lending-picker" data-kind={data.kind} data-protocol={data.protocol} data-live={catalog.state} data-provenance={catalog.provenance ?? 'UNKNOWN'}>
    <div className="lending-card-picker-status" role="status">
      {catalog.state === 'LOADING' && <p>{tr('Reading the {0} markets…', provider)}</p>}
      {catalog.state === 'UNAVAILABLE' && <p>{tr(/_NOT_ENABLED$/.test(live?.code ?? '') ? '{0} markets are not enabled on this deployment.' : 'Live {0} market data is unavailable right now. You can still choose a market; Simulate reads it on chain.', provider)}
        {retryable && <>{' '}<button type="button" className="lending-card-picker-retry" onClick={event => {
          // Re-review (frontend-ux 1): in V2's selector, as the Aave picker's (LENDING-1); on /app nothing surrounds it, so nothing changes there.
          retrySearchField(null, event.currentTarget)?.focus(); live?.retry();
        }}>{tr('Try again')}</button></>}</p>}
      {catalog.state === 'LIVE' && catalog.provenance === 'MOCKED' && <p>{tr('Test fixture data (MOCKED): not a live market read.')}</p>}
    </div>
    {funded && <p className="lending-card-picker-funding">{selected?.symbol === funded.symbol && data.network === funded.network
      ? tr('This step spends the {0} delivered by step {1}.', funded.symbol, funded.step)
      : tr('Step {0} delivers {1} on {2}: with {3} on {4} this step is no longer funded by it and needs its own {3}. Review the change before applying it.',
        funded.step, funded.symbol, funded.network, selected?.symbol ?? '', data.network)}</p>}
    {entries.length ? <fieldset ref={list} className="composer-stock-options composer-token-options lending-card-options">
      <legend className="sr-only">{tr('Choose a {0} market', provider)}</legend>
      {entries.map(entry => {
        const current = entry.marketId === data.market, disabled = !entry.selectable && !current, market = solanaMarketName(entry, tr);
        const rate = solanaLendingPercent(entry.aprBps, language === 'PT' ? 'PT' : 'EN'), describedBy = `${name}-${entry.marketId}`;
        // A compact row: the short market name (its full name stays the option's accessible name and hover title) and its base APR.
        const detail = [solanaMarketName(entry, tr, true), entry.rate === 'BORROW' ? tr('Borrow APR {0}', rate ?? tr('Unavailable')) : tr('Supply APR {0}', rate ?? tr('Unavailable')),
          entry.reason ? tr(SOLANA_REASON[entry.reason]) : null].filter(Boolean).join(' · ');
        return <label key={entry.marketId} className="composer-stock-option lending-card-option" data-selected={current || undefined} data-disabled={disabled || undefined}
          data-market={entry.marketId} data-reason={entry.reason ?? undefined} title={market}>
          <input className="sr-only" type="radio" name={name} value={entry.marketId} aria-label={`${entry.symbol} · ${market}`} aria-describedby={describedBy} checked={current} disabled={disabled}
            onChange={() => { if (!disabled && !current) onSelect(entry.marketId); }}/>
          <span className="composer-token-chip">
            <span className="composer-token-avatar" data-token={entry.symbol}><TokenBrandIcon symbol={entry.symbol} network="Solana" address={entry.mint}/></span>
            <span className="lending-card-option-text">
              <span className="composer-amount-token">{entry.symbol}</span>
              <span id={describedBy} className="lending-card-option-detail">{detail}</span>
            </span>
          </span>
          <svg className="composer-stock-check" viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><path d="m3 8 3 3 7-7"/></svg>
        </label>;
      })}
    </fieldset> : <p className="muted lending-card-picker-empty">{tr('No market to show.')}</p>}
    {/* Re-review (flofi-lending 1): "Refresh values" removes these facts while the market is read; in V2 focus moves to the selector's search
        field, as after "Try again" (nothing surrounds the picker on /app, so nothing changes there). */}
    {selected && catalog.state !== 'LOADING' && <SolanaLendingMarketFacts entry={selected} onRefresh={live ? () => {
      if (list.current) retrySearchField(null, list.current)?.focus();
      live.retry();
    } : undefined}/>}
  </div>;
}
