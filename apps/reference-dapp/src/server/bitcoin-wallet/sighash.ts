// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-BITCOIN-WALLET-005 (P02/P03): what a Bitcoin signature commits to, and whether it is the owner's. Shared by the check of a signed transfer
 * (`signed-transfer.ts`) and of a wallet proof (`proof.ts`, BIP-322). Verification only: nothing here signs.
 */
import { createHash, createPublicKey, verify } from 'node:crypto';
import { bitcoinTaggedHash, verifyTaprootSignature } from '@defi-workflow-engine/reference-compiler';
import type { BitcoinOwnerScript } from './owner-script.ts';

const SECP256K1_SPKI_PREFIX = Buffer.from('3036301006072a8648ce3d020106052b8104000a032200', 'hex');
const HALF_CURVE_ORDER = 0x7fffffffffffffffffffffffffffffff5d576e7357a4501ddfe92f46681b20a0n;
const SIGHASH_ALL = 1;
const sha256 = (...parts: readonly Buffer[]) => parts.reduce((hash, part) => hash.update(part), createHash('sha256')).digest();
const sha256d = (...parts: readonly Buffer[]) => sha256(sha256(...parts));

/** The parts of a transaction a signature commits to. Every input has the same sequence. */
export type BitcoinSignedParts = {
  readonly version: Buffer; readonly sequence: Buffer; readonly locktime: Buffer;
  readonly outpoints: readonly Buffer[]; readonly serializedOutputs: Buffer;
  /** Per input: its amount (8 bytes, little endian) and its output script with its length. */
  readonly prevouts: readonly { readonly amount: Buffer; readonly script: Buffer }[];
};
/** One input's evidence: an ECDSA signature with its key, or a Schnorr signature alone. */
export type BitcoinInputSignature = { readonly signature: Buffer; readonly pubkey: Buffer | null };

function validDer(signature: Buffer): boolean {
  // BIP66 requires strict DER. Also enforce low S for standard relay policy and one explicit SIGHASH_ALL byte.
  if (signature.length < 9 || signature.length > 73 || signature.at(-1) !== SIGHASH_ALL ||
    signature[0] !== 0x30 || signature[1] !== signature.length - 3 || signature[2] !== 2) return false;
  const rLength = signature[3]!, sStart = 4 + rLength;
  if (!rLength || sStart + 2 >= signature.length || signature[sStart] !== 2) return false;
  const sLength = signature[sStart + 1]!;
  if (!sLength || sStart + 2 + sLength + 1 !== signature.length) return false;
  const encoded = (start: number, width: number) => signature[start]! < 0x80 &&
    !(width > 1 && signature[start] === 0 && signature[start + 1]! < 0x80);
  if (!encoded(4, rLength) || !encoded(sStart + 2, sLength)) return false;
  return BigInt(`0x${signature.subarray(sStart + 2, -1).toString('hex')}`) <= HALF_CURVE_ORDER;
}

/** BIP-143 with SIGHASH_ALL, for a P2WPKH program (native or behind P2SH). */
function validSegwitV0(parts: BitcoinSignedParts, index: number, { signature, pubkey }: BitcoinInputSignature, keyHash: string): boolean {
  if (pubkey?.length !== 33 || (pubkey[0] !== 2 && pubkey[0] !== 3) || !validDer(signature)) return false;
  if (createHash('ripemd160').update(sha256(pubkey)).digest('hex') !== keyHash) return false;
  const hashType = Buffer.alloc(4);
  hashType.writeUInt32LE(SIGHASH_ALL);
  const first = sha256(parts.version, sha256d(...parts.outpoints), sha256d(...parts.outpoints.map(() => parts.sequence)), parts.outpoints[index]!,
    Buffer.from(`1976a914${keyHash}88ac`, 'hex'), parts.prevouts[index]!.amount, parts.sequence, sha256d(parts.serializedOutputs), parts.locktime, hashType);
  const key = createPublicKey({ format: 'der', type: 'spki', key: Buffer.concat([SECP256K1_SPKI_PREFIX, pubkey]) });
  // Node's SHA-256 step supplies the second hash of the BIP143 preimage.
  return verify('sha256', first, key, signature.subarray(0, -1));
}
/** BIP-341 key path, no annex. SIGHASH_DEFAULT (64 bytes) and an explicit SIGHASH_ALL commit to the same whole transaction; nothing else is accepted. */
function validTaproot(parts: BitcoinSignedParts, index: number, { signature, pubkey }: BitcoinInputSignature, outputKey: Buffer): boolean {
  if (pubkey !== null || (signature.length !== 64 && !(signature.length === 65 && signature[64] === SIGHASH_ALL))) return false;
  const at = Buffer.alloc(4);
  at.writeUInt32LE(index);
  const message = bitcoinTaggedHash('TapSighash', Buffer.of(0, signature.length === 65 ? SIGHASH_ALL : 0), parts.version, parts.locktime, sha256(...parts.outpoints),
    sha256(...parts.prevouts.map(prevout => prevout.amount)), sha256(...parts.prevouts.map(prevout => prevout.script)),
    sha256(...parts.outpoints.map(() => parts.sequence)), sha256(parts.serializedOutputs), Buffer.of(0), at);
  return verifyTaprootSignature(signature.subarray(0, 64), message, outputKey);
}
/** Whether `evidence` is the owner's signature of the whole transaction for input `index`. */
export function validBitcoinInputSignature(owner: BitcoinOwnerScript, parts: BitcoinSignedParts, index: number, evidence: BitcoinInputSignature): boolean {
  try {
    return owner.keyHash !== null ? validSegwitV0(parts, index, evidence, owner.keyHash) : validTaproot(parts, index, evidence, Buffer.from(owner.scriptPubKey.slice(4), 'hex'));
  } catch { return false; }
}
