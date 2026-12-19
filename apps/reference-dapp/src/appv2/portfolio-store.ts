// SPDX-License-Identifier: AGPL-3.0-only
'use client';
import { useEffect, useState, useSyncExternalStore } from 'react';
import { walletPortfolio } from '../app/portfolio-action';
import { formatUsdValue, holdingKey, sumUsd, type WalletPortfolioResult, type PortfolioEcosystem, type WalletPortfolio } from '../domain/wallet-portfolio';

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
let pending: Promise<WalletPortfolio | null> | null = null;
const listeners = new Set<() => void>();
const publish = (next: Entry) => { entry = next; for (const listener of listeners) listener(); };
const keyOf = (evm: string | null, solana: string | null) => JSON.stringify([evm?.toLowerCase() ?? null, solana]);
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
const getEntry = () => entry;
const serverEntry = () => EMPTY;

export function samePortfolioWallet(portfolio: WalletPortfolio, ecosystem: PortfolioEcosystem, address: string): boolean {
  const accounts = portfolio.accounts.filter(account => account.ecosystem === ecosystem);
  return accounts.length === 1 && (ecosystem === 'evm' ? accounts[0]!.address.toLowerCase() === address.toLowerCase() : accounts[0]!.address === address);
}

async function fetchPortfolio(evm: string | null, solana: string | null) {
  const response = await fetch('/api/dashboard/portfolio', { cache: 'no-store', credentials: 'same-origin',
    headers: { ...evm ? { 'x-flofi-evm': evm } : {}, ...solana ? { 'x-flofi-solana': solana } : {} } });
  if (!response.ok) return null;
  const result = await response.json() as WalletPortfolioResult;
  if (!result.ok || (evm && !samePortfolioWallet(result.portfolio, 'evm', evm)) || (solana && !samePortfolioWallet(result.portfolio, 'solana', solana))) return null;
  return result.portfolio;
}

// The SDK may restore the displayed wallet before its native connector. Join identical reads during that transition.
const inFlight = new Map<string, Promise<WalletPortfolio | null>>();
function readPortfolio(evm: string | null, solana: string | null) {
  const key = keyOf(evm, solana);
  const existing = inFlight.get(key);
  if (existing) return existing;
  const work = fetchPortfolio(evm, solana).catch(() => null).finally(() => inFlight.delete(key));
  inFlight.set(key, work);
  return work;
}

/** A connected SDK wallet may be different from the signer. Never publish its balances to Canvas or chat. */
export function useDisplayedPortfolio(evm: string | null, solana: string | null, active: { ecosystem: PortfolioEcosystem; address: string } | null) {
  const shared = useSharedPortfolio(evm, solana);
  const [separate, setSeparate] = useState<{ key: string; portfolio: WalletPortfolio | null } | null>(null);
  const otherEvm = active?.ecosystem === 'evm' && active.address.toLowerCase() !== evm?.toLowerCase() ? active.address.toLowerCase() : null;
  const otherSolana = active?.ecosystem === 'solana' && active.address !== solana ? active.address : null;
  const key = otherEvm || otherSolana ? keyOf(otherEvm, otherSolana) : null;
  useEffect(() => {
    if (!key) return;
    let live = true;
    void readPortfolio(otherEvm, otherSolana).then(portfolio => { if (live) setSeparate({ key, portfolio }); });
    return () => { live = false; };
  }, [key, otherEvm, otherSolana]);
  if (!key) return shared;
  return { portfolio: separate?.key === key ? separate.portfolio : null, loading: separate?.key !== key };
}

function load(evm: string | null, solana: string | null) {
  const key = keyOf(evm, solana);
  if (entry.key === key && pending) return pending;
  const work = readPortfolio(evm, solana);
  pending = work;
  publish({ key, snapshot: entry.key === key ? entry.snapshot : null, loading: true, failed: false, at: entry.key === key ? entry.at : 0 });
  void work.then(snapshot => {
    if (pending !== work) return;
    pending = null;
    publish({ key, snapshot: snapshot ?? entry.snapshot, loading: false, failed: snapshot === null, at: snapshot ? Date.now() : entry.at });
  });
  return work;
}

/**
 * BUILD-FLOFI-PRODUCT-FIX-004 (P02/P03): after a run that may have moved funds settles, the kept answer of the connected wallets is read again once (in
 * the background; the figures on screen stay until the new answer arrives). Display only: execution always validates balances on its own.
 */
export function revalidatePortfolio(): void {
  if (!entry.key) return;
  const [evm, solana] = JSON.parse(entry.key) as [string | null, string | null];
  if (evm || solana) load(evm, solana);
}

/** Join the sidebar's read for the same connected wallets. A legacy surface without that store reads only the signer. */
export async function shortcutPortfolio(evm: string | null, solana: string | null, ecosystem: PortfolioEcosystem, fresh: number) {
  if (entry.key === keyOf(evm, solana)) {
    if (pending) return pending;
    if (!entry.failed && entry.snapshot && Date.now() - entry.at < fresh) return entry.snapshot;
    return load(evm, solana);
  }
  const result = await walletPortfolio({ evm: ecosystem === 'evm' ? evm : null, solana: ecosystem === 'solana' ? solana : null });
  return result.ok ? result.portfolio : null;
}

/** `fresh`: ask again when the answer kept is older than this many milliseconds (the Portfolio page); otherwise the kept answer is used. */
export function useSharedPortfolio(evm: string | null, solana: string | null, fresh?: number) {
  const key = keyOf(evm, solana);
  const current = useSyncExternalStore(subscribe, getEntry, serverEntry);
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
  const current = useSyncExternalStore(subscribe, getEntry, serverEntry);
  const [evm = null, solana = null] = current.key ? JSON.parse(current.key) as [string | null, string | null] : [];
  return { evm, solana, portfolio: current.snapshot, at: current.at, loading: current.loading, failed: current.failed,
    refresh: () => { if (evm || solana) load(evm, solana); } };
}

/** The verified USD value of one ecosystem's holdings in an answer: the exact sum of the values the read returned; null when none is priced. */
export function ecosystemValue(portfolio: WalletPortfolio, ecosystem: PortfolioEcosystem): string | null {
  const networks = new Map(portfolio.networks.filter(network => network.ecosystem === ecosystem && network.status === 'READ')
    .map(network => [network.id, network.chain]));
  const values = new Map<string, string>();
  for (const holding of portfolio.holdings) {
    if (!networks.has(holding.networkId) || networks.get(holding.networkId) !== holding.chain || holding.valueUsd === null || holding.unavailableCode) continue;
    const key = holdingKey(holding);
    values.set(ecosystem === 'evm' ? key.toLowerCase() : key, holding.valueUsd);
  }
  return sumUsd([...values.values()]);
}
/** A USD value as the approved boards write it: "$1,248.30" in English, "$1.248,30" in Portuguese (the existing formatter's digits and separators). */
export const formatUsd = (value: string, language: 'EN' | 'PT') => formatUsdValue(value, language).replace('US$ ', '$');
