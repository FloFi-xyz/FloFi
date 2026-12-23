// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-DEFI-INTELLIGENCE-001 (A08): what makes an earlier read of the person's portfolio no longer the answer, for every surface that reads the whole of it (`portfolio-snapshot.ts`):
 * the Portfolio page, the chat and the condition editor.
 */
import { WALLET_PROOF_CHANGED } from '../domain/wallet-proof-events';

let generation = 0, listening = false, settlements = 0, settlementsRead = 0;
const outdate = () => { generation += 1; };
/**
 * Which reads under way a later question may still join: an operation is signed in the Editor or the chat, not on the page that shows its result. A read of another generation was asked
 * before something that can change its answer: an operation that settled, a wallet proof, or this tab left and come back to (`page-memory.ts` forgets what it kept for the same reason: a
 * sign-out elsewhere is not known here yet).
 */
export function portfolioGeneration(): number {
  if (!listening && typeof window !== 'undefined') {
    listening = true;
    window.addEventListener(WALLET_PROOF_CHANGED, outdate); window.addEventListener('focus', outdate);
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', outdate);
  }
  return generation;
}
/** An operation settled: what was read before it is no longer the answer. */
export const portfolioSettled = (): void => { settlements += 1; outdate(); };
/** The last settlement no whole-portfolio read has answered since, or null: until one does, the server must drop the balances it holds, whichever surface asks. */
export const settlementToRead = (): number | null => settlements > settlementsRead ? settlements : null;
export const settlementRead = (settlement: number): void => { settlementsRead = Math.max(settlementsRead, settlement); };
