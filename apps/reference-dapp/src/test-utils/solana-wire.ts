// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-WALLET-PARITY-MASTER-001 (P05): a well-formed Solana wire transaction for the signing-gate tests, in either format a wallet may be handed.
 * The gate reads the message strictly, so a test names real signers and real bytes. Nothing here reaches a network.
 */
import { base58Encode, compileMessageV0, serializeMessageV0, serializeSignedTransaction } from '@defi-workflow-engine/reference-compiler';

const MEMO = 'MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr';
/** `signers` in slot order (the first pays the fee), one memo instruction, every signature slot empty unless `signatures` fills it. */
export function solanaWire(signers: readonly string[], options: { readonly version?: 'legacy' | 0; readonly memo?: string; readonly signatures?: readonly (Uint8Array | null)[] } = {}) {
  const message = compileMessageV0(signers[0]!, [{ programId: MEMO, accounts: signers.map(pubkey => ({ pubkey, isSigner: true, isWritable: true })),
    data: new TextEncoder().encode(options.memo ?? 'FloFi') }], base58Encode(new Uint8Array(32).fill(7)), {});
  const v0 = serializeMessageV0(message);
  // Without lookup tables, the legacy form is the same message without the version byte and the empty lookup list.
  const bytes = options.version === 'legacy' ? v0.slice(1, -1) : v0;
  return { message: bytes, wire: serializeSignedTransaction(options.signatures ?? signers.map(() => null), bytes) };
}
