// SPDX-License-Identifier: AGPL-3.0-only
import type { SolanaRpc } from '@defi-workflow-engine/reference-compiler';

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
 * The correction: while the recorded blockhash is still valid and the recorded signature is not yet seen, every observation re-sends the EXACT
 * recorded, owner-signed bytes. The same bytes carry the same signature, and Solana executes a signature at most once, so a re-send can never be a
 * second swap, deposit or transfer; nothing is re-signed, re-built or re-quoted, and once the blockhash expires nothing is sent at all.
 */

/**
 * Blocks that must remain on the reviewed blockhash when the wallet is asked to sign: the wallet prompt and the network need time. Below this the
 * owner would sign a transaction that is expected to expire unexecuted, so the hand-off asks for a fresh Simulate first (~8 s at 4.8 blocks/s).
 */
export const SOLANA_HANDOFF_MIN_REMAINING_BLOCKS = 40;

/** Whether a hand-off at `height` still leaves the transaction a realistic window to be signed and land. */
export const solanaHandoffWindowOpen = (height: number, lastValidBlockHeight: number) =>
  Number.isSafeInteger(height) && Number.isSafeInteger(lastValidBlockHeight) && lastValidBlockHeight - height >= SOLANA_HANDOFF_MIN_REMAINING_BLOCKS;

export type SolanaRebroadcast = { readonly transaction: string | null | undefined; readonly signature: string | null | undefined;
  readonly currentHeight: number; readonly lastValidBlockHeight: number };

/**
 * Re-sends recorded signed bytes, only while their blockhash can still land. Never throws: a refusal (already processed, blockhash gone, an
 * operator pause at the transport, an outage) changes nothing, and the observation that called it decides the outcome from the chain alone.
 * Returns whether the RPC accepted the bytes under the recorded signature.
 */
export async function rebroadcastSolanaTransaction(rpc: SolanaRpc, input: SolanaRebroadcast): Promise<boolean> {
  if (!input.transaction || !input.signature || !Number.isSafeInteger(input.currentHeight) || !Number.isSafeInteger(input.lastValidBlockHeight)) return false;
  if (input.currentHeight > input.lastValidBlockHeight) return false;
  try {
    // Preflight already ran on the first send; the RPC forwards these bytes to the current leaders once (the next observation re-sends again).
    return await rpc('sendTransaction', [input.transaction, { encoding: 'base64', skipPreflight: true, maxRetries: 0 }]) === input.signature;
  } catch { return false; }
}
