// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-GAS-ABSTRACTION-MULTICHAIN-003 (ADR-0010 §4): read-only recovery of a Kora transaction whose answer was lost.
 *
 * A Kora transaction's id is the fee payer's signature, which exists only in Kora's answer. FloFi recorded the owner's signature (slot 1) and the
 * owner-signed bytes durably before calling Kora, so a lost answer is recovered from the chain: the owner's history (`getSignaturesForAddress`,
 * newest first, paged with `before`) is read back to the Review's slot, and the transactions in that window are fetched OLDEST first (the one
 * sought was sent right after the Review) for one whose slot-1 signature IS the owner's and whose message IS the owner-signed message.
 *
 * Absence is decided only by the one rule every Solana path shares (`solana-absence.ts`, MASTER-003 P03): the window is closed at a finalized block, the
 * owner's history was read whole by a node that reached it, and the window's start is still served. While the blockhash can still land the answer is OPEN
 * (not there yet). A busy owner (51 or more transactions inside the window) is still decided, chunk by chunk; when the window holds more than one scan
 * reads and the blockhash has provably expired the answer is INCOMPLETE: it can never be decided by scanning, and the caller surfaces it instead of
 * waiting forever. Otherwise nothing is decided. Nothing here sends, signs or re-creates anything.
 */
import { base58Encode, fromBase64, parseMessageV0, parseTransaction, verifyEd25519, type SolanaRpc } from '@defi-workflow-engine/reference-compiler';
import { scanSolanaOwnerWindow } from './solana-absence.js';

/** The scan's bounds, shared by every Solana history scan. */
export { SOLANA_HISTORY_PAGE as KORA_RECOVERY_PAGE, SOLANA_HISTORY_PAGES as KORA_RECOVERY_PAGES, SOLANA_HISTORY_FETCHES as KORA_RECOVERY_FETCHES,
  SOLANA_HISTORY_MAX_FETCHES as KORA_RECOVERY_MAX_FETCHES } from './solana-absence.js';
/**
 * INCOMPLETE (final review P3): the blockhash provably expired (finalized height past its last valid height), yet the owner's history inside the
 * window is more than one scan reads — scanning again can never decide it. The transaction may have landed: never ABSENT, never waited on silently.
 * OPEN: not on chain yet, while its blockhash can still land. ABSENT (MASTER-003 P03): it never ran and never can.
 */
export type KoraRecovery = { readonly state: 'FOUND'; readonly signature: string; readonly transaction: string } | { readonly state: 'ABSENT' } | { readonly state: 'OPEN' }
  | { readonly state: 'UNKNOWN' } | { readonly state: 'INCOMPLETE' };
export type KoraRecoveryInput = { readonly owner: string; readonly ownerSignature: string; readonly ownerSigned: string; readonly feePayer: string;
  /** The slot the Review read the chain at: the transaction cannot be older. */
  readonly sinceSlot?: number | undefined;
  /** The blockhash's last valid block height: the transaction cannot be in a later block (without it, absence is never decided). */
  readonly lastValidBlockHeight?: number };
const sameBytes = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((v, i) => v === b[i]);

/**
 * The fully signed transaction that carries the owner's recorded signature over the owner-signed message, found on chain (confirmed or later);
 * ABSENT when it provably never ran and never can; OPEN when it is not there and its blockhash can still land; UNKNOWN when it cannot be decided yet
 * (an RPC failure, a malformed answer, a node behind or without the window); INCOMPLETE when scanning can never decide it.
 */
export async function recoverKoraTransaction(rpc: SolanaRpc, input: KoraRecoveryInput): Promise<KoraRecovery> {
  let ownerSigned: ReturnType<typeof parseTransaction>;
  try { ownerSigned = parseTransaction(fromBase64(input.ownerSigned, 2048)); } catch { return { state: 'UNKNOWN' }; }
  if (ownerSigned.signatures.length !== 2 || base58Encode(ownerSigned.signatures[1]!) !== input.ownerSignature) return { state: 'UNKNOWN' };
  let found: { readonly signature: string; readonly transaction: string } | null = null;
  const scan = await scanSolanaOwnerWindow(rpc, input, ({ signature, wire }) => {
    let parsed: ReturnType<typeof parseTransaction>;
    try { parsed = parseTransaction(fromBase64(wire, 2048)); } catch { return 'NEXT'; }
    if (parsed.signatures.length !== 2 || !sameBytes(parsed.signatures[1]!, ownerSigned.signatures[1]!) || !sameBytes(parsed.message, ownerSigned.message)) return 'NEXT';
    // The completed transaction: the pinned signer's valid slot-0 signature over the same message, whose base58 is the listed id.
    if (parseMessageV0(parsed.message).staticKeys[0] !== input.feePayer || !verifyEd25519(parsed.signatures[0]!, parsed.message, input.feePayer) ||
        base58Encode(parsed.signatures[0]!) !== signature) return 'UNKNOWN';
    found = { signature, transaction: wire };
    return 'STOP';
  });
  if (found) return { state: 'FOUND', ...found as { readonly signature: string; readonly transaction: string } };
  return { state: scan === 'COVERED' ? 'ABSENT' : scan === 'STOPPED' ? 'UNKNOWN' : scan };
}
