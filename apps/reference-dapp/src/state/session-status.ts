// SPDX-License-Identifier: AGPL-3.0-only
/**
 * The one place of a page that reads which wallets the server holds a verified session for, and that says when one of them changed.
 *
 * BUILD-FLOFI-PRODUCT-FIX-004 (P02): the router and universal-router stores each read the wallet session when they mount — identical server actions
 * queued one after another on every page load. Only those simultaneous mount reads share whatever is in flight. FLOFI-PRODUCT-FIX-013 (P01): the proofs of a
 * page (`wallet-proof.tsx`) read the same session at the same moment, so a read started less than JOIN_MS ago for the same connected wallet is shared by them
 * too, never one from before a sign-in, a sign-out or another FloFi account seen in this page. An answer is never kept as a proof: the next read asks the server again. What is remembered is
 * only which account the last answer named, to notice that it changed.
 */
import { pageRead } from '../app/page-reads';
import { solanaSessionStatus, walletSessionStatus } from '../app/wallet-session-action';
import { LEARNING_CHANGED, WALLET_PROOF_CHANGED } from '../domain/wallet-proof-events';

export type SessionNamespace = 'eip155' | 'solana';
type Session<N extends SessionNamespace> = N extends 'solana' ? Awaited<ReturnType<typeof solanaSessionStatus>> : Awaited<ReturnType<typeof walletSessionStatus>>;
type Held<N extends SessionNamespace> = { readonly at: number; readonly generation: number; readonly scope: string | null; readonly work: Promise<Session<N>> };
/** Reads of the same session started within this time are one question asked by several parts of a page. */
export const JOIN_MS = 250;
const held: { eip155?: Held<'eip155'> | undefined; solana?: Held<'solana'> | undefined } = {};
const known: { eip155?: string | null; solana?: string | null } = {};
const changed = new Set<() => void>();
let generation = 0, observedAccount: string | null = null;

/** The account the last answer named for this ecosystem; null: no session; undefined: never answered in this page. */
export const knownSession = (namespace: SessionNamespace): string | null | undefined => known[namespace];
/** Told when a session answer names another account than the one before it, or a session of this page ended. Answers how to stop being told. */
export function whenSessionChanges(listener: () => void): () => void { changed.add(listener); return () => { changed.delete(listener); }; }
/** Which answers are still about now: one asked under another generation came before a sign-in, a sign-out or another FloFi account. */
export const sessionGeneration = (): number => generation;
export function noteSession(namespace: SessionNamespace, account: string | null, asked: number): void {
  if (asked !== generation) return;
  const before = known[namespace];
  known[namespace] = account;
  if (before !== undefined && before !== account) for (const listener of changed) listener();
}
function readSession<N extends SessionNamespace>(namespace: N, within: number, scope: string | null = null): Promise<Session<N>> {
  const running = held[namespace] as Held<N> | undefined;
  if (running && running.generation === generation && (within === Infinity || running.scope === scope) && Date.now() - running.at < within) return running.work;
  const asked = generation;
  const work = (namespace === 'solana' ? pageRead('solana-session', solanaSessionStatus) : pageRead('wallet-session', walletSessionStatus)) as Promise<Session<N>>;
  const mine = { at: Date.now(), generation: asked, scope, work };
  (held as Record<SessionNamespace, unknown>)[namespace] = mine;
  const done = () => { if (held[namespace] === mine as unknown) held[namespace] = undefined; };
  void work.then(session => { done(); noteSession(namespace, session?.account ?? null, asked); }, done);
  return work;
}
export const sharedWalletSession = (): ReturnType<typeof walletSessionStatus> => readSession('eip155', Infinity);
export const sharedSolanaSession = (): ReturnType<typeof solanaSessionStatus> => readSession('solana', Infinity);
/** What is being read may come from before something this page just did: the next read is a new request. */
export const outdateSessionReads = (): void => { generation += 1; };
/** A proof's read of its session, for the wallet and network its `scope` names. `accountKey`: the FloFi account the page sees (null: unknown); a read from before another one is never joined. */
export function proofSession<N extends SessionNamespace>(namespace: N, scope: string, accountKey: string | null): Promise<Session<N>> {
  if (accountKey !== null) {
    if (observedAccount !== null && observedAccount !== accountKey) generation += 1;
    observedAccount = accountKey;
  }
  return readSession(namespace, JOIN_MS, scope);
}
/**
 * The server verified a wallet in this page, whichever part of it asked (a proof, a bridge, the history): every other part reads the session again — a read,
 * never a second signature. `origin`: the proof that asked, which already has the answer.
 */
export function announceProof(namespace: SessionNamespace, account: string, origin?: object): void {
  generation += 1; known[namespace] = account;
  if (typeof window === 'undefined') return;
  // BUILD-CHAT-LEARNING-002: a newly proven wallet changes whose Copilot memory applies.
  window.dispatchEvent(new Event(LEARNING_CHANGED));
  // BUILD-CLOAK-AUTHORIZATION-HOTFIX-001 (P01): the proven public address, so a listener can tell a wallet proving itself again from another one.
  window.dispatchEvent(new CustomEvent(WALLET_PROOF_CHANGED, { detail: { namespace, origin, account } }));
}
/** This page ended the session: nothing read under it is used any more. */
export function sessionEnded(namespace: SessionNamespace): void {
  generation += 1; known[namespace] = null;
  for (const listener of changed) listener();
}
/**
 * BUILD-FLOFI-UX-COPILOT-RELIABILITY-001 (P06): the session a sign-in would replace, read before the wallet is asked to sign. A read that failed says nothing about the session, so it is
 * made once more and then refused: only the server's own "none", or another wallet's, may open a signature.
 */
export async function sessionBeforeSignIn<T>(read: () => Promise<T | null>): Promise<T | null> {
  try { return await read(); } catch { /* asked once more */ }
  await new Promise(resolve => setTimeout(resolve, SESSION_REREAD_MS));
  try { return await read(); } catch { throw new Error('WALLET_SESSION_UNREADABLE'); }
}
const SESSION_REREAD_MS = 400;
/** Only for tests: a new page. */
export function resetSessionsForTests(): void { generation += 1; observedAccount = null; delete held.eip155; delete held.solana; delete known.eip155; delete known.solana; }
