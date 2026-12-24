// SPDX-License-Identifier: AGPL-3.0-only
'use client';
/**
 * BUILD-FLOFI-PERFORMANCE-CORE-001 (owner request of 2026-12-24): Agents, Automations and the Portfolio opened as an empty page that filled in later, because none of
 * them asked for anything before it was on screen. Each now asks when the person reaches for it (the pointer or the focus on its link) and once when the app is idle,
 * so the page opens with its answer, or closer to it. The reads are the pages' own (`early-reads.ts`): nothing new is asked, shown, kept or allowed.
 *
 *   reached   the section's own first reads; a page that is already open asks for itself
 *   idle      once for each person and set of wallets in this document, in a visible tab, never on a connection that asks to save data. The Automations page needs
 *             none: its overview is already read every half minute for the count beside its link
 */
import { useCallback, useEffect, useRef } from 'react';
import { useFloFiPrivy } from '../accounts/privy-context';
import { automationSnapshot } from '../app/automation-reads';
import type { ShellView } from '../components/app-shell';
import { readHistoryEarly } from '../components/dashboard/dashboard-workspace';
import { forgetOverview } from '../state/dashboard-overview';
import { dropEarly, readEarly, sessionIdentity } from '../state/early-reads';
import { readGuardiansEarly } from '../state/guardians';
import { useProductBootstrap } from '../state/product-bootstrap';
import { readAgentsEarly } from './agents';
import { historyAnswered, readPortfolioEarly } from './portfolio';

/** After the start of the app: its own opening reads and the first paint come first. */
export const IDLE_AFTER_MS = 2_000;
export function useEarlySections(view: Pick<ShellView, 'interactive' | 'wallets' | 'automations' | 'historyAccount'>, active: string | null): (section: string) => void {
  const { conversationScope = null, accountPresence } = useProductBootstrap(), privy = useFloFiPrivy();
  const identity = sessionIdentity(conversationScope, privy), { evm, solana } = view.wallets, { automations, historyAccount } = view;
  const latest = useRef<(section: string, idle?: boolean) => void>(() => undefined);
  latest.current = (section, idle = false) => {
    if (section === active || identity === null) return;
    if (section === 'agents') { readAgentsEarly(identity); readGuardiansEarly(identity); }
    // `bitcoin`: as the page is given the account's Bitcoin wallet (`ShellView.portfolio`).
    // The history comes first on that page: what needs the person is above the balances, so they wait for it. Never for a page nobody reached for: the page reads it again.
    else if (section === 'portfolio') { if (historyAccount && !idle) void readHistoryEarly(identity, historyAccount).then(answered => { if (answered) historyAnswered(evm, solana); }); readPortfolioEarly({ conversationScope, privy, evm, solana, bitcoin: Boolean(accountPresence?.signedIn), idle }); }
    else if (section === 'automations' && automations?.owner && automations.identity)
      void readEarly(`automations:${automations.identity}`, () => automationSnapshot(automations.owner, 'all', new AbortController().signal));
  };
  // The history kept for the Portfolio names the wallet only: another person here starts from nothing.
  const seen = useRef<string | null>(null);
  useEffect(() => { if (identity === null) return; if (seen.current !== null && seen.current !== identity) { forgetOverview(); dropEarly('history'); } seen.current = identity; }, [identity]);
  const who = view.interactive && identity !== null ? JSON.stringify([identity, evm, solana]) : null;
  useEffect(() => {
    if (who === null || (navigator as { connection?: { saveData?: boolean } }).connection?.saveData) return;
    const timer = setTimeout(() => { if (document.visibilityState === 'visible') for (const section of ['agents', 'portfolio']) latest.current(section, true); }, IDLE_AFTER_MS);
    return () => clearTimeout(timer);
  }, [who]);
  return useCallback((section: string) => latest.current(section), []);
}
