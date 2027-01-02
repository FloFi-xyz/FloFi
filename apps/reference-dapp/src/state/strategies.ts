// SPDX-License-Identifier: AGPL-3.0-only
'use client';
/**
 * BUILD-FLOFI-PHANTOM-STRATEGY-MONITORING-001 (P02): how the person's strategies did, for the Agents page and the Portfolio. One read a visit, outside the page's Server Action queue, for the account the
 * page was loaded for. A later visit draws what the last one read while it is read again (`page-memory.ts`, by its rules); another account, or a wallet proof, starts from nothing.
 */
import { useEffect, useState } from 'react';
import { useFloFiPrivy } from '../accounts/privy-context';
import { strategiesPerformance } from '../app/automation-action';
import { pageRead } from '../app/page-reads';
import { WALLET_PROOF_CHANGED } from '../domain/wallet-proof-events';
import type { StrategiesView } from '../server/strategy-performance';
import { sessionIdentity } from './early-reads';
import { forgetPage, keepPage, recallPage } from './page-memory';
import { useProductBootstrap } from './product-bootstrap';
import { whenSessionChanges } from './session-status';

export type StrategiesAnswer = Awaited<ReturnType<typeof strategiesPerformance>>;
export const readStrategyPerformance = (scope?: string): Promise<StrategiesAnswer> => pageRead('strategies', () => strategiesPerformance(...scope === undefined ? [] : [scope]), scope).catch((): StrategiesAnswer => ({ ok: false, code: 'AUTOMATION_UNAVAILABLE' }));
export type Strategies = { readonly view: StrategiesView | null; /** This visit read it: until then `view` is only remembered. */ readonly read: boolean; /** Why the last read has no answer. */ readonly code: string | null; /** The same is being read again. */ readonly busy: boolean; /** A wallet is connected or somebody is signed in, as far as this page knows: there may be something to wait for. */ readonly expected: boolean; readonly retry: () => void };
/** What one read answered, and for whom it was asked. */
type Entry = Pick<Strategies, 'view' | 'read' | 'code'> & { readonly key: string; readonly asked: number };
const REFUSED = /^(?:BETA|WALLET_SESSION|ACCOUNT_SESSION)_/;

/** `wallets`: the connected ones. Nothing read for a person, a session or a wallet is drawn for the next: an answer is only ever shown under the key it was asked for. */
export function useStrategies(wallets: { readonly evm: string | null; readonly solana: string | null }, enabled = true): Strategies {
  const { conversationScope = null } = useProductBootstrap(), privy = useFloFiPrivy(), identity = sessionIdentity(conversationScope, privy), held = JSON.stringify([wallets.evm?.toLowerCase() ?? null, wallets.solana]);
  // The first identity known is the one this visit already asked for (the server reads its cookie); any later one is somebody else.
  const [seen, setSeen] = useState({ identity, others: 0 }), other = identity !== null && seen.identity !== null && identity !== seen.identity ? 1 : 0;
  if (identity !== null && identity !== seen.identity) setSeen({ identity, others: seen.others + other });
  const [sessions, setSessions] = useState(0), [reads, setReads] = useState(0), key = JSON.stringify([held, seen.others + other, sessions]), memory = identity === null ? null : `${identity}|${held}`;
  const [entry, setEntry] = useState<Entry | null>(null), current = enabled && entry?.key === key ? entry : null;
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    void readStrategyPerformance(conversationScope ?? undefined).then(answer => {
      if (!live) return;
      if (!answer.ok && REFUSED.test(answer.code)) forgetPage('strategies');
      setEntry(before => answer.ok ? { key, asked: reads, view: answer.value, read: true, code: null } : { key, asked: reads, view: before?.key === key && !REFUSED.test(answer.code) ? before.view : null, read: false, code: answer.code });
    });
    return () => { live = false; };
  }, [enabled, key, reads]);
  useEffect(() => { if (current?.read) keepPage('strategies', memory, current.view); }, [memory, current]);
  useEffect(() => {
    // A wallet proof, or a session that ended: whose strategies these are may have changed.
    const changed = () => { forgetPage('strategies'); setSessions(count => count + 1); }, stop = whenSessionChanges(changed);
    window.addEventListener(WALLET_PROOF_CHANGED, changed);
    return () => { stop(); window.removeEventListener(WALLET_PROOF_CHANGED, changed); };
  }, []);
  const view = current ? current.view : enabled ? recallPage<StrategiesView>('strategies', memory) : null;
  return { view, read: current?.read ?? false, code: current?.code ?? null, busy: current !== null && current.asked !== reads, expected: Boolean(wallets.evm || wallets.solana || conversationScope || privy && (!privy.ready || privy.userId)), retry: () => { setReads(count => count + 1); } };
}
