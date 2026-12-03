// SPDX-License-Identifier: AGPL-3.0-only
import { createHash, createPublicKey, verify } from 'node:crypto';
import { parseBitcoinAddress } from '@defi-workflow-engine/workflow-contracts';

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

/** Checks a connector's compact Bitcoin signed-message proof for a native SegWit payment address. */
export function verifyBitcoinWalletMessage(address: unknown, publicKey: unknown, message: string, signature: unknown): boolean {
  const wallet = parseBitcoinAddress(address);
  if (!wallet || wallet.type !== 'P2WPKH' || typeof publicKey !== 'string' || !/^0[23][a-f0-9]{64}$/i.test(publicKey) ||
      typeof message !== 'string' || typeof signature !== 'string' || !/^[A-Za-z0-9+/]{87}=$/.test(signature)) return false;
  const messageLength = Buffer.byteLength(message, 'utf8');
  if (messageLength === 0 || messageLength > MAX_MESSAGE_BYTES) return false;

  const compressed = Buffer.from(publicKey, 'hex');
  const keyHash = createHash('ripemd160').update(sha256(compressed)).digest('hex');
  if (wallet.scriptPubKey !== `0014${keyHash}`) return false;

  const raw = Buffer.from(signature, 'base64');
  // The compact header is recovery metadata. UniSat uses the legacy header even for a native SegWit key.
  // The compressed key's witness hash above establishes the address regardless of the header's indicated script type.
  if (raw.length !== 65 || raw.toString('base64') !== signature || raw[0]! < 27 || raw[0]! > 42) return false;

  const firstHash = sha256(Buffer.concat([SIGNED_MESSAGE_PREFIX, messageLengthBytes(messageLength), Buffer.from(message, 'utf8')]));
  try {
    const key = createPublicKey({ key: Buffer.concat([SECP256K1_SPKI_PREFIX, compressed]), format: 'der', type: 'spki' });
    // Node hashes firstHash once more, as required by Bitcoin's double-SHA256 signed-message format.
    return verify('sha256', firstHash, { key, dsaEncoding: 'ieee-p1363' }, raw.subarray(1));
  } catch { return false; }
}
