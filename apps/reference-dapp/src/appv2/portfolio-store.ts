// SPDX-License-Identifier: AGPL-3.0-only
'use client';
import { useEffect, useSyncExternalStore } from 'react';
import { walletPortfolio } from '../app/portfolio-action';
import { formatUsdValue, sumUsd, type PortfolioEcosystem, type WalletPortfolio } from '../domain/wallet-portfolio';

/**
 * APPV2 — the connected wallets' balances, read once and shared by everything in V2 that shows them (the sidebar's wallet card and the
 * Portfolio page). The read is the existing one (`walletPortfolio`, the Dashboard's): this file only keeps its answer for the page visit, so
 * two places never ask twice. One request per set of wallets; nothing polls. It is asked again only on an explicit Refresh, or when the
 * Portfolio page is opened with an answer older than a minute. A refresh keeps the last answer of the same wallets on screen; other wallets
 * never show the previous wallets' figures. Nothing is priced, converted or assumed here: without an answer there is no value.
 */
type Entry = { readonly key: string; readonly snapshot: WalletPortfolio | null; readonly loading: boolean; readonly failed: boolean; readonly at: number };
const EMPTY: Entry = { key: '', snapshot: null, loading: false, failed: false, at: 0 };
let entry: Entry = EMPTY;
let request = 0;
const listeners = new Set<() => void>();
const publish = (next: Entry) => { entry = next; for (const listener of listeners) listener(); };
const keyOf = (evm: string | null, solana: string | null) => JSON.stringify([evm, solana]);

function load(evm: string | null, solana: string | null) {
  const key = keyOf(evm, solana), id = ++request;
  publish({ key, snapshot: entry.key === key ? entry.snapshot : null, loading: true, failed: false, at: entry.key === key ? entry.at : 0 });
  const finish = (snapshot: WalletPortfolio | null) => {
    if (id !== request) return;
    publish({ key, snapshot: snapshot ?? entry.snapshot, loading: false, failed: snapshot === null, at: snapshot ? Date.now() : entry.at });
  };
  Promise.resolve().then(() => walletPortfolio({ evm, solana })).then(result => finish(result.ok ? result.portfolio : null), () => finish(null));
}

/** `fresh`: ask again when the answer kept is older than this many milliseconds (the Portfolio page); otherwise the kept answer is used. */
export function useSharedPortfolio(evm: string | null, solana: string | null, fresh?: number) {
  const key = keyOf(evm, solana);
  const current = useSyncExternalStore(listener => { listeners.add(listener); return () => { listeners.delete(listener); }; }, () => entry, () => EMPTY);
  useEffect(() => {
    if (!evm && !solana) return;
    const own = entry.key === key ? entry : null;
    if (own?.loading) return;
    if (!own || (!own.snapshot && !own.failed) || (fresh !== undefined && Date.now() - own.at > fresh)) load(evm, solana);
  }, [evm, solana, key, fresh]);
  const own = current.key === key && (evm || solana) ? current : null;
  return { portfolio: own?.snapshot ?? null, loading: Boolean((evm || solana) && (!own || own.loading)), failed: Boolean(own?.failed), refresh: () => { if (evm || solana) load(evm, solana); } };
}

/**
 * The answer kept for the connected wallets (whichever wallets the sidebar's card read), without ever asking for other wallets: a Canvas card
 * uses it only when its own signing wallet is one of these. `refresh` asks again for the same wallets (the same single request); nothing polls.
 */
export function useKeptPortfolio() {
  const current = useSyncExternalStore(listener => { listeners.add(listener); return () => { listeners.delete(listener); }; }, () => entry, () => EMPTY);
  const [evm = null, solana = null] = current.key ? JSON.parse(current.key) as [string | null, string | null] : [];
  return { evm, solana, portfolio: current.snapshot, at: current.at, loading: current.loading, failed: current.failed,
    refresh: () => { if (evm || solana) load(evm, solana); } };
}

/** The verified USD value of one ecosystem's holdings in an answer: the exact sum of the values the read returned; null when none is priced. */
export function ecosystemValue(portfolio: WalletPortfolio, ecosystem: PortfolioEcosystem): string | null {
  const networks = new Set(portfolio.networks.filter(network => network.ecosystem === ecosystem).map(network => network.id));
  return sumUsd(portfolio.holdings.filter(holding => networks.has(holding.networkId)).map(holding => holding.valueUsd));
}
/** A USD value as the approved boards write it: "$1,248.30" in English, "$1.248,30" in Portuguese (the existing formatter's digits and separators). */
export const formatUsd = (value: string, language: 'EN' | 'PT') => formatUsdValue(value, language).replace('US$ ', '$');
