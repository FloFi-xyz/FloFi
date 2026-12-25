// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-BITCOIN-WALLET-005 (P03): the Taproot arithmetic FloFi needs to check what a wallet signed, and nothing that signs. Key-path only: an output
 * key is derived from an internal key with no script tree (BIP-341/BIP-86), and a signature is verified against the output key (BIP-340). Script-path
 * spends are never recognised.
 */
import { schnorr } from '@noble/curves/secp256k1.js';
import { sha256Bytes } from '@defi-workflow-engine/workflow-contracts';

const text = new TextEncoder();
const concat = (parts: readonly Uint8Array[]): Uint8Array => {
  const out = new Uint8Array(parts.reduce((size, part) => size + part.length, 0));
  let at = 0;
  for (const part of parts) { out.set(part, at); at += part.length; }
  return out;
};
const number = (bytes: Uint8Array): bigint => bytes.reduce((value, byte) => (value << 8n) | BigInt(byte), 0n);

/** BIP-340's tagged hash. */
export function bitcoinTaggedHash(tag: string, ...parts: readonly Uint8Array[]): Uint8Array {
  const name = sha256Bytes(text.encode(tag));
  return sha256Bytes(concat([name, name, ...parts]));
}
/** The x-only output key of a key-path-only Taproot output for a 32-byte x-only internal key, or null when the key is not on the curve. */
export function taprootOutputKey(internalKey: Uint8Array): Uint8Array | null {
  if (internalKey.length !== 32) return null;
  try {
    const { Point } = schnorr, order = Point.Fn.ORDER, tweak = number(bitcoinTaggedHash('TapTweak', internalKey));
    if (tweak >= order) return null;
    // lift_x: the point with an even y.
    const internal = Point.fromHex('02' + Array.from(internalKey, byte => byte.toString(16).padStart(2, '0')).join(''));
    const output = tweak === 0n ? internal : internal.add(Point.BASE.multiply(tweak));
    output.assertValidity();
    return output.toBytes(true).slice(1);
  } catch { return null; }
}
/** Verifies a 64-byte BIP-340 signature of a 32-byte message under an x-only key. */
export function verifyTaprootSignature(signature: Uint8Array, message: Uint8Array, outputKey: Uint8Array): boolean {
  if (signature.length !== 64 || message.length !== 32 || outputKey.length !== 32) return false;
  try { return schnorr.verify(signature, message, outputKey); } catch { return false; }
}
