// SPDX-License-Identifier: AGPL-3.0-only
'use client';
import { useEffect, useState, useSyncExternalStore } from 'react';
import { walletPortfolio } from '../app/portfolio-action';
import { forgetPage, forgetPages } from '../state/page-memory';
import { portfolioSettled } from '../state/portfolio-changes';
import { formatUsdValue, holdingKey, sumUsd, type WalletPortfolioResult, type PortfolioEcosystem, type WalletPortfolio } from '../domain/wallet-portfolio';

/** One visible-page refresh cycle for all wallet surfaces. Refreshes replace the entire snapshot
 * (including holdings that disappeared), never a union with last cycle's positive balances. */
const POLL_MS = 35_000; // Longer than the server's 30 s cache.
const watchers = new Set<(settled: boolean) => void>();
let stopWatching: (() => void) | null = null;
export function watchPortfolio(refresh: (settled: boolean) => void) {
  watchers.add(refresh);
  if (!stopWatching) {
    const poll = () => {
      if (!document.hidden && navigator.onLine !== false) for (const watcher of watchers) watcher(false);
    };
    const timer = setInterval(poll, POLL_MS);
    document.addEventListener('visibilitychange', poll);
    window.addEventListener('focus', poll);
    window.addEventListener('online', poll);
    stopWatching = () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', poll);
      window.removeEventListener('focus', poll);
      window.removeEventListener('online', poll);
      stopWatching = null;
    };
  }
  return () => { watchers.delete(refresh); if (!watchers.size) stopWatching?.(); };
}

type Entry = { readonly key: string; readonly snapshot: WalletPortfolio | null; readonly loading: boolean; readonly failed: boolean; readonly at: number };
const EMPTY: Entry = { key: '', snapshot: null, loading: false, failed: false, at: 0 };
let entry: Entry = EMPTY;
let lastRead = 0;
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

async function fetchPortfolio(evm: string | null, solana: string | null, settled: boolean) {
  const response = await fetch('/api/dashboard/portfolio', { cache: 'no-store', credentials: 'same-origin',
    headers: { ...settled ? { 'x-flofi-refresh': 'settled' } : {}, ...evm ? { 'x-flofi-evm': evm } : {}, ...solana ? { 'x-flofi-solana': solana } : {} } });
  if (!response.ok) return null;
  const result = await response.json() as WalletPortfolioResult;
  if (!result.ok || result.portfolio.accounts.length !== Number(Boolean(evm)) + Number(Boolean(solana)) || (evm && !samePortfolioWallet(result.portfolio, 'evm', evm)) || (solana && !samePortfolioWallet(result.portfolio, 'solana', solana))) return null;
  return result.portfolio;
}

// The SDK may restore the displayed wallet before its native connector. Join identical reads during that transition.
const inFlight = new Map<string, Promise<WalletPortfolio | null>>();
function readPortfolio(evm: string | null, solana: string | null, settled = false) {
  const key = keyOf(evm, solana);
  const existing = inFlight.get(key);
  if (existing && !settled) return existing;
  // A pre-confirmation read can never satisfy a settlement. Queue the replacement behind
  // it to free the server admission slot first. Drop superseded queued reads.
  const work: Promise<WalletPortfolio | null> = Promise.resolve(existing).then(async () => {
    if (inFlight.get(key) !== work) return null;
    const answer = await fetchPortfolio(evm, solana, settled);
    return inFlight.get(key) === work ? answer : null;
  }).catch(() => null).finally(() => { if (inFlight.get(key) === work) inFlight.delete(key); });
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
    let generation = 0, last = 0;
    const refresh = (settled: boolean) => {
      if (!settled && generation && Date.now() - last < 30_000) return;
      last = Date.now();
      const request = ++generation;
      if (settled) setSeparate(null);
      void readPortfolio(otherEvm, otherSolana, settled).then(portfolio => {
        if (generation === request) setSeparate({ key, portfolio });
      });
    };
    refresh(false);
    const stop = watchPortfolio(refresh);
    return () => { generation++; stop(); };
  }, [key, otherEvm, otherSolana]);
  if (!key) return shared;
  return { portfolio: separate?.key === key ? separate.portfolio : null, loading: separate?.key !== key };
}

function load(evm: string | null, solana: string | null, settled = false) {
  const key = keyOf(evm, solana);
  if (entry.key === key && pending && !settled) return pending;
  lastRead = Date.now();
  const work = readPortfolio(evm, solana, settled);
  pending = work;
  publish({ key, snapshot: !settled && entry.key === key ? entry.snapshot : null, loading: true, failed: false, at: entry.key === key ? entry.at : 0 });
  void work.then(snapshot => {
    if (pending !== work) return;
    pending = null;
    publish({ key, snapshot: snapshot ?? entry.snapshot, loading: false, failed: snapshot === null, at: snapshot ? Date.now() : entry.at });
  });
  return work;
}

/** Execution only signals invalidation. The current subscribers supply their own wallet identities. */
export function revalidatePortfolio(): void {
  // The DeFi positions a page kept may be what this execution changed.
  forgetPage('positions');
  portfolioSettled();
  for (const watcher of watchers) watcher(true);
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
    if (!evm && !solana) {
      pending = null;
      // MASTER-003 P13: the last wallet was disconnected: what the pages kept goes with its balances.
      if (entry !== EMPTY) { publish(EMPTY); forgetPages(); }
      return;
    }
    const own = entry.key === key ? entry : null;
    if (!own || own.failed || Date.now() - own.at >= (fresh ?? POLL_MS)) load(evm, solana);
    return watchPortfolio(settled => {
      if (entry.key !== key) return;
      if (settled || Date.now() - lastRead >= 30_000) load(evm, solana, settled);
    });
  }, [evm, solana, key, fresh]);
  const own = current.key === key && (evm || solana) ? current : null;
  return { portfolio: own?.snapshot ?? null, loading: Boolean((evm || solana) && (!own || own.loading)), failed: Boolean(own?.failed), refresh: () => { if (evm || solana) load(evm, solana); } };
}

/**
 * The answer kept for the connected wallets (whichever wallets the sidebar's card read), without ever asking for other wallets: a Canvas card
 * uses it only when its own signing wallet is one of these. `refresh` asks again for the same wallets (the same single request).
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
