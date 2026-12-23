// SPDX-License-Identifier: AGPL-3.0-only
import type { SolanaRpc } from '@defi-workflow-engine/reference-compiler';
import { proveSolanaAbsence } from '@defi-workflow-engine/reference-reconciler';
import { executionRefusal } from './execution-guard.ts';

/**
 * BUILD-FLOFI-RELIABILITY-FIX-001 (P01/P02): keeping a signed Solana transaction alive until it can no longer land.
 *
 * Root cause of both production incidents (Mayan `xuni-c06b8952…`, Jupiter `jupiter-b0c47703…`, 2026-12-16): mainnet-beta now advances about
 * 4.8 blocks a second (measured on the public RPC: ~97 blocks in 20 s), so the 150-block validity of a `confirmed` blockhash is about 31 seconds,
 * not the ~60–90 s the original Solana timing assumed. Both reviews kept their blockhash from Simulate; at the wallet hand-off only 94 (Mayan) and
 * 119 (Jupiter) blocks remained — ~20 s and ~25 s, exactly when each run was classified expired. FloFi broadcast each transaction ONCE
 * (`maxRetries: 10` left to one public RPC node), and nothing re-sent the owner-signed bytes while they could still land. Neither signature exists
 * on chain (`getSignatureStatuses` with `searchTransactionHistory` and `getTransaction` at `finalized` both return null), so the expired verdict was
 * right; the transactions simply never propagated to a leader within the short window.
 *
 * The correction: while the recorded blockhash is still valid (by the CONFIRMED tip) and the recorded signature is not yet seen, every observation
 * re-sends the EXACT recorded, owner-signed bytes, but only of an attempt the RPC already ACCEPTED (state PENDING: `sendTransaction` returned its
 * signature). The same bytes carry the same signature, and Solana executes a signature at most once, so a re-send can never be a second swap,
 * deposit or transfer; nothing is re-signed, re-built or re-quoted. A submission whose first send was refused (preflight, the operator pause, an RPC
 * error) or never made (a crash) stays SUBMISSION_RESULT_UNKNOWN and is never sent by observation; the operator pause is checked here too.
 */

/**
 * Blocks that must remain on the reviewed blockhash when the wallet is asked to sign: the wallet prompt and the network need time. Below this the
 * owner would sign a transaction that is expected to expire unexecuted, so the hand-off asks for a fresh Simulate first (~8 s at 4.8 blocks/s).
 */
export const SOLANA_HANDOFF_MIN_REMAINING_BLOCKS = 40;

/** Whether a hand-off at `height` still leaves the transaction a realistic window to be signed and land. */
export const solanaHandoffWindowOpen = (height: number, lastValidBlockHeight: number) =>
  Number.isSafeInteger(height) && Number.isSafeInteger(lastValidBlockHeight) && lastValidBlockHeight - height >= SOLANA_HANDOFF_MIN_REMAINING_BLOCKS;

export type SolanaRebroadcast = { readonly state: string; readonly transaction: string | null | undefined; readonly signature: string | null | undefined;
  readonly lastValidBlockHeight: number };

/**
 * Re-sends the recorded signed bytes of an ACCEPTED attempt, only while their blockhash can still land and execution is not paused. Never throws: a
 * refusal (already processed, blockhash gone, a pause, an outage) changes nothing, and the observation that called it decides the outcome from the
 * chain alone. Returns whether the RPC accepted the bytes under the recorded signature.
 */
export async function rebroadcastSolanaTransaction(rpc: SolanaRpc, input: SolanaRebroadcast, env: Readonly<Record<string, string | undefined>> = process.env): Promise<boolean> {
  if (input.state !== 'PENDING' || !input.transaction || !input.signature || !Number.isSafeInteger(input.lastValidBlockHeight)) return false;
  if (executionRefusal(env)) return false;
  try {
    // The confirmed tip, not the lagging finalized height the expiry verdict uses: nothing is sent once the blockhash is past at the tip.
    const height = await rpc('getBlockHeight', [{ commitment: 'confirmed' }]);
    if (!Number.isSafeInteger(height) || (height as number) > input.lastValidBlockHeight) return false;
    // Preflight already ran on the first send; the RPC forwards these bytes to the current leaders once (the next observation re-sends again).
    return await rpc('sendTransaction', [input.transaction, { encoding: 'base64', skipPreflight: true, maxRetries: 0 }]) === input.signature;
  } catch { return false; }
}

/**
 * MASTER-003 P03: a signed attempt is "expired, never executed" only on the chain's own proof (`solana-absence.ts` in the reconciler), never on a height and
 * a status read apart. A failed status read, a node behind the finalized slot or one that no longer keeps the attempt's window says "not seen" too, and the
 * owner would be told to make the same payment again. Without the proof the attempt stays as it is and is observed again.
 */
export async function provenSolanaDecision<D extends 'FOUND' | 'WAIT' | 'EXPIRED'>(rpc: SolanaRpc, decision: D,
  attempt: { readonly signature: string | null | undefined; /** The slot the Review read the chain at. */ readonly sinceSlot: number; readonly lastValidBlockHeight: number }): Promise<D | 'WAIT'> {
  if (decision !== 'EXPIRED') return decision;
  if (!attempt.signature) return 'WAIT';
  const { signature, sinceSlot, lastValidBlockHeight } = attempt, proof = await proveSolanaAbsence(rpc, { signatures: [signature], sinceSlot, lastValidBlockHeight });
  return proof.state === 'PROVEN' && proof.absent.length ? decision : 'WAIT';
}
