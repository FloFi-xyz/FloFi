// SPDX-License-Identifier: AGPL-3.0-only
/**
 * FLOFI-PRODUCT-FIX-013 (P02): who this browser is signed in as when the person comes back to the tab.
 *
 * Another tab may have signed out or changed the account meanwhile, so what a page remembers (`page-memory.ts`, `dashboard-overview.ts`) is not drawn until the
 * server says that the FloFi account and both wallet sessions are the ones it was read for. Before, coming back dropped it all, and a wallet's own window takes the
 * focus and gives it back: every signature made each page start empty again. One request per return answers it, and the proofs of the page (`wallet-proof.tsx`)
 * take their session from the same answer instead of asking one each. It fails closed: no answer, one that names someone else, an account the page does not
 * know, or a sign-in made meanwhile, and nothing remembered is drawn. It authorizes nothing: the server checks every read and action.
 */
import type { ReturnedIdentity } from '../app/api/account/return/route';
import { WALLET_PROOF_CHANGED } from '../domain/wallet-proof-events';
import { JOIN_MS, knownSession, noteSession, sessionGeneration, whenSessionChanges, type SessionNamespace } from './session-status';

type Memory = { readonly holds: () => boolean; readonly forget: () => void };
type Asked = { readonly at: number; readonly generation: number; readonly work: Promise<ReturnedIdentity | null> };
const EMBEDDED_APPROVAL_PATH = '/mcp/approve', memories = new Set<Memory>();
/** The account this page was loaded for: its opaque scope, null signed out, undefined while no page has said (then nothing can be confirmed). */
let page: string | null | undefined, confirmed = true, visit = 0, listening = false, last: Asked | null = null;
/** The last return did not find this page's own account: what is read from then on may be someone else's, so nothing is kept until a return finds it again. */
let lost = false;

export function pageAccount(scope: string | null | undefined): void { page = scope; }
/** Whether what is remembered may be drawn now. */
export const identityConfirmed = (): boolean => confirmed && !lost;
/** Whether an answer that arrives now may be remembered. */
export const mayRemember = (): boolean => !lost;
/** Changes with everything that may change who a read is about: one asked under another value is not remembered. */
export const identityEpoch = (): number => visit;

async function ask(scope: string | null | undefined): Promise<ReturnedIdentity | null> {
  try {
    const response = await fetch('/api/account/return', { method: 'GET', cache: 'no-store', credentials: 'same-origin', signal: AbortSignal.timeout(10_000),
      ...scope === undefined ? {} : { headers: { 'x-flofi-conversation-scope': scope ?? 'signed-out' } } });
    const body = await response.json() as { readonly ok?: unknown; readonly value: ReturnedIdentity };
    return response.ok && body.ok === true ? body.value : null;
  } catch { return null; }
}
/** The one question of this return, shared by whoever asks; null where it cannot be asked (outside a page, or on the embedded approval page, whose sessions are its own). */
function question(): Asked | null {
  if (typeof window === 'undefined' || !window.location || window.location.pathname === EMBEDDED_APPROVAL_PATH) return null;
  const generation = sessionGeneration();
  if (last && last.generation === generation && Date.now() - last.at < JOIN_MS) return last;
  const asked: Asked = { at: Date.now(), generation, work: ask(page).then(answer => { answered(asked, answer); return answer; }) };
  return last = asked;
}
/** What this return says, whoever asked: it is newer than the sessions the page knew. */
function answered(asked: Asked, answer: ReturnedIdentity | null): void {
  if (asked.generation !== sessionGeneration()) return;
  lost = page !== undefined && answer?.account !== 'SAME';
  if (answer) { noteSession('eip155', answer.wallet?.account ?? null, asked.generation); noteSession('solana', answer.solana?.account ?? null, asked.generation); }
}
/** The verified session of one ecosystem as this return's answer gives it; null: ask for it as usual. */
export function returnedSession(namespace: SessionNamespace): Promise<{ readonly session: ReturnedIdentity['wallet'] | ReturnedIdentity['solana'] } | null> | null {
  const asked = question();
  return asked && asked.work.then(answer => answer && asked.generation === sessionGeneration() ? { session: namespace === 'solana' ? answer.solana : answer.wallet } : null);
}
function forgetAll(): void { visit += 1; confirmed = true; for (const memory of memories) memory.forget(); }
function returned(): void {
  if (!lost && ![...memories].some(memory => memory.holds())) return;
  const mine = ++visit;
  if (page === undefined) { forgetAll(); return; }
  confirmed = false;
  // Left, not come back to: asked when it is seen again.
  if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
  const asked = question();
  if (!asked) { forgetAll(); return; }
  const wallets = [knownSession('eip155'), knownSession('solana')];
  void asked.work.then(answer => {
    if (mine !== visit) return;
    const same = answer !== null && asked.generation === sessionGeneration() && answer.account === 'SAME'
      && wallets[0] === (answer.wallet?.account ?? null) && wallets[1] === (answer.solana?.account ?? null);
    if (same) confirmed = true; else forgetAll();
  });
}
/** What a page remembers, dropped by a wallet proof, a session that changed or ended, and a return the server did not confirm. */
export function rememberFor(memory: Memory): void {
  memories.add(memory);
  if (listening || typeof window === 'undefined') return;
  listening = true;
  whenSessionChanges(forgetAll);
  window.addEventListener(WALLET_PROOF_CHANGED, forgetAll); window.addEventListener('focus', returned);
  if (typeof document !== 'undefined') document.addEventListener('visibilitychange', returned);
}
/** Only for tests: a new page. */
export function resetReturnForTests(): void { page = undefined; confirmed = true; lost = false; visit += 1; last = null; }
