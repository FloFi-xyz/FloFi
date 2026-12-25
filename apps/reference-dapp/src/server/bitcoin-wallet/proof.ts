// SPDX-License-Identifier: AGPL-3.0-only
/**
 * The signed message that proves a Bitcoin address is the person's. Two formats, each checked against the address and the key the wallet named:
 *  - the compact signed message (65 bytes, base64): UniSat, and Xverse for its payment address;
 *  - BIP-322 "simple" (the witness of a transaction that can never be broadcast): Leather, and Xverse on a Ledger (BUILD-BITCOIN-WALLET-005, P01/P02).
 * Neither authorizes a transaction.
 */
import { createHash, createPublicKey, verify } from 'node:crypto';
import { bitcoinTaggedHash } from '@defi-workflow-engine/reference-compiler';
import { bitcoinOwnerScript, type BitcoinOwnerScript } from './owner-script.ts';
import { validBitcoinInputSignature } from './sighash.ts';

const MAX_MESSAGE_BYTES = 1_024;
const SIGNED_MESSAGE_PREFIX = Buffer.from('\x18Bitcoin Signed Message:\n', 'utf8');
// SubjectPublicKeyInfo for a compressed secp256k1 point.
const SECP256K1_SPKI_PREFIX = Buffer.from('3036301006072a8648ce3d020106052b8104000a032200', 'hex');
const sha256 = (value: Uint8Array) => createHash('sha256').update(value).digest();

function messageLengthBytes(length: number): Buffer {
  if (length < 253) return Buffer.from([length]);
  const size = Buffer.alloc(3);
  size[0] = 253;
  size.writeUInt16LE(length, 1);
  return size;
}

function validCompact(publicKey: string, message: Buffer, raw: Buffer): boolean {
  // The compact header is recovery metadata. UniSat uses the legacy header even for a native SegWit key.
  // The key rebuilds the address (`bitcoinOwnerScript`) regardless of the header's indicated script type.
  if (!/^0[23][a-f0-9]{64}$/i.test(publicKey) || raw[0]! < 27 || raw[0]! > 42) return false;
  const firstHash = sha256(Buffer.concat([SIGNED_MESSAGE_PREFIX, messageLengthBytes(message.length), message]));
  try {
    const key = createPublicKey({ key: Buffer.concat([SECP256K1_SPKI_PREFIX, Buffer.from(publicKey, 'hex')]), format: 'der', type: 'spki' });
    // Node hashes firstHash once more, as required by Bitcoin's double-SHA256 signed-message format.
    return verify('sha256', firstHash, { key, dsaEncoding: 'ieee-p1363' }, raw.subarray(1));
  } catch { return false; }
}

/** BIP-322: `to_spend` commits to the message and the address; the witness signs `to_sign`, which spends it into an empty OP_RETURN. */
function validBip322(owner: BitcoinOwnerScript, message: Buffer, witness: Buffer): boolean {
  const zero = Buffer.alloc(4), script = Buffer.from(owner.scriptPubKey, 'hex'), sized = Buffer.concat([Buffer.of(script.length), script]);
  const toSpend = Buffer.concat([zero, Buffer.of(1), Buffer.alloc(32), Buffer.from('ffffffff', 'hex'), Buffer.of(34, 0, 32), bitcoinTaggedHash('BIP0322-signed-message', message), zero,
    Buffer.of(1), Buffer.alloc(8), sized, zero]);
  const items: Buffer[] = [];
  let at = 1;
  // Every item of a single-key witness is shorter than 253 bytes, so each length is one byte.
  for (let left = witness[0] ?? 0; left > 0 && items.length < 3; left--) {
    const size = witness[at] ?? 253;
    if (size >= 253 || at + 1 + size > witness.length) return false;
    items.push(witness.subarray(at + 1, at + 1 + size));
    at += 1 + size;
  }
  if (at !== witness.length || items.length !== witness[0] || items.length !== (owner.internalKey ? 1 : 2)) return false;
  return validBitcoinInputSignature(owner, { version: zero, sequence: zero, locktime: zero, outpoints: [Buffer.concat([sha256(sha256(toSpend)), zero])],
    serializedOutputs: Buffer.concat([Buffer.alloc(8), Buffer.of(1, 0x6a)]), prevouts: [{ amount: Buffer.alloc(8), script: sized }] }, 0, { signature: items[0]!, pubkey: items[1] ?? null });
}

/** The owner's script when `signature` proves that whoever holds `publicKey`, the key of `address`, signed `message`; otherwise null. */
export function provenBitcoinOwner(address: unknown, publicKey: unknown, message: string, signature: unknown): BitcoinOwnerScript | null {
  const owner = typeof publicKey === 'string' ? bitcoinOwnerScript(address, publicKey) : null;
  if (!owner || typeof message !== 'string' || typeof signature !== 'string' || signature.length > 512 || !/^[A-Za-z0-9+/]+={0,2}$/.test(signature)) return null;
  const text = Buffer.from(message, 'utf8'), raw = Buffer.from(signature, 'base64');
  if (text.length === 0 || text.length > MAX_MESSAGE_BYTES || raw.toString('base64') !== signature) return null;
  return (raw.length === 65 ? validCompact(publicKey as string, text, raw) : validBip322(owner, text, raw)) ? owner : null;
}
/** Checks a connector's signed-message proof for a payment address FloFi can spend from. */
export const verifyBitcoinWalletMessage = (address: unknown, publicKey: unknown, message: string, signature: unknown): boolean =>
  provenBitcoinOwner(address, publicKey, message, signature) !== null;
