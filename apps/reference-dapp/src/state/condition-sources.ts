// SPDX-License-Identifier: AGPL-3.0-only
'use client';
/**
 * BUILD-FLOFI-DEFI-INTELLIGENCE-001 (C05): what the condition editor offers to choose from. Read-only; nothing here is saved, and nothing reaches an AI model.
 *
 *   useConditionMarkets   the yield markets of one network, by name, asset or protocol (`/api/automations/markets`)
 *   useOwnerPortfolio     the assets and positions of the wallet that will own the automation, from its own snapshot (`state/portfolio-snapshot.ts`), read once the
 *                         condition asks something of a wallet and kept only while the editor is open
 */
import { useEffect, useState } from 'react';
import { conditionMarkets, type ConditionMarket, type ConditionMarkets } from '../app/automation-reads';
import type { WorkflowOwner } from '../domain/saved-workflow';
import type { PortfolioSnapshot } from '../domain/portfolio-snapshot';
import { loadPortfolioSnapshot } from './portfolio-snapshot';

/** Typing settles for this long before another list is asked for. */
export const MARKET_SEARCH_DEBOUNCE_MS = 400;
/**
 * What became of the words typed in the provider's longer list. NONE: nothing was typed, or the whole list is already here, so what it does not hold does not exist here.
 * NOT_SENT: the search does not take such words. FAILED: it was refused or did not answer, which says nothing about any market. DONE: it answered. It means nothing while loading.
 */
export type MarketSearch = 'NONE' | 'NOT_SENT' | 'FAILED' | 'DONE';
export type MarketList = { readonly status: 'loading' | 'ready' | 'unavailable'; readonly markets: readonly ConditionMarket[]; /** Another market can exist that is not listed: nobody searched for it, or the search found more than it lists. */ readonly more: boolean;
  /** False: a source did not answer, so a market may be missing from the list. */ readonly complete: boolean; readonly search: MarketSearch };
const words = (text: string) => text.toLowerCase().replaceAll('-', ' ');
/** Every word typed is in the market's asset, protocol or note. A protocol's own name can be typed with hyphens where the shown one has spaces. */
export const matchesMarket = (market: ConditionMarket, typed: string): boolean => {
  const text = words(`${market.symbol} ${market.protocolName} ${market.note ?? ''}`);
  return words(typed).split(/\s+/).filter(Boolean).every(word => text.includes(word));
};
/** What the server takes as a search: anything else can only be looked for in the list already shown. */
const SEARCHABLE = /^[A-Za-z0-9][A-Za-z0-9 .+-]{1,39}$/;
/** `network` empty: nothing is asked (a market is already chosen). */
export function useConditionMarkets(network: string, typed: string): MarketList & { readonly retry: () => void } {
  const [list, setList] = useState<{ readonly key: string; readonly value: Omit<MarketList, 'search'> } | null>(null), [found, setFound] = useState<{ readonly key: string; readonly value: ConditionMarkets | null } | null>(null);
  const [attempt, setAttempt] = useState(0), [searches, setSearches] = useState(0), query = typed.trim(), key = `${network}|${attempt}`;
  useEffect(() => {
    if (!network) return;
    const stop = new AbortController();
    void conditionMarkets(network, '', stop.signal).then(({ markets, more, complete }) => setList({ key, value: { status: 'ready', markets, more, complete } }),
      () => { if (!stop.signal.aborted) setList({ key, value: { status: 'unavailable', markets: [], more: false, complete: false } }); });
    return () => stop.abort();
  }, [key]);
  // The list of a network already holds every market FloFi reads itself: only the external provider's longer one is ever searched.
  const base = list?.key === key ? list.value : { status: 'loading' as const, markets: [], more: false, complete: true }, longer = base.more && query !== '', asks = longer && SEARCHABLE.test(query), searchKey = `${key}|${searches}|${query.toLowerCase()}`;
  useEffect(() => {
    if (!asks) return;
    const stop = new AbortController(), timer = setTimeout(() => {
      void conditionMarkets(network, query, stop.signal).then(value => setFound({ key: searchKey, value }), () => { if (!stop.signal.aborted) setFound({ key: searchKey, value: null }); });
    }, MARKET_SEARCH_DEBOUNCE_MS);
    return () => { stop.abort(); clearTimeout(timer); };
  }, [asks, searchKey]);
  const answered = asks && found?.key === searchKey ? found : null, answer = answered?.value ?? null, search: MarketSearch = !longer ? 'NONE' : !asks ? 'NOT_SENT' : answered && !answer ? 'FAILED' : 'DONE';
  // What a search adds was matched by the server, by an exact asset or protocol: the name a market is shown under need not hold the words typed.
  const markets = [...base.markets.filter(market => matchesMarket(market, query)), ...(answer?.markets ?? []).filter(market => !base.markets.some(known => known.id === market.id))];
  return { status: base.status === 'ready' && asks && !answered ? 'loading' : base.status, markets, search, more: answer ? answer.more : base.more, complete: base.complete && (answer?.complete ?? true),
    // Only what failed is asked for again: the reads share one public budget with every other market read.
    retry: () => base.status === 'ready' && base.complete ? setSearches(n => n + 1) : setAttempt(n => n + 1) };
}

export type OwnerPortfolio = { readonly status: 'idle' | 'loading' | 'ready' | 'unavailable'; readonly snapshot: PortfolioSnapshot | null };
/**
 * The owner's snapshot while `enabled`. `account`: the signed-in session the page sees, so two sessions never share an answer. The connected wallet alone is asked for;
 * the server can add the account's others, and only the owner's rows are used (`domain/condition-draft.ts`).
 */
export function useOwnerPortfolio(owner: WorkflowOwner, account: string, enabled: boolean): OwnerPortfolio & { readonly retry: () => void } {
  const [attempt, setAttempt] = useState(0), key = JSON.stringify([account, owner.namespace, owner.address, attempt]);
  const [read, setRead] = useState<{ readonly key: string; readonly snapshot: PortfolioSnapshot | null } | null>(null);
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    void loadPortfolioSnapshot(account, { evm: owner.namespace === 'eip155' ? owner.address : null, solana: owner.namespace === 'solana' ? owner.address : null, bitcoin: null }).then(
      result => { if (live) setRead({ key, snapshot: result.ok ? result.snapshot : null }); }, () => { if (live) setRead({ key, snapshot: null }); });
    return () => { live = false; };
  }, [enabled, key]);
  const current = read?.key === key ? read : null;
  return { status: !enabled ? 'idle' : !current ? 'loading' : current.snapshot ? 'ready' : 'unavailable', snapshot: current?.snapshot ?? null, retry: () => setAttempt(n => n + 1) };
}
