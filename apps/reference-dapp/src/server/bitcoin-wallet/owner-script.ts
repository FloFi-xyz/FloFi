// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-BITCOIN-WALLET-005 (P03): the source scripts FloFi can spend from, because it can check everything a wallet signs for them:
 *
 *   P2WPKH        `bc1q…` (42 characters)  one ECDSA signature by the key the address hashes
 *   P2SH-P2WPKH   `3…`                     the same, behind a redeem script that the owner's public key determines
 *   P2TR          `bc1p…`                  one Schnorr signature of the key path; the address must be the owner's key with no script tree (BIP-86)
 *
 * A `3…` or `bc1p…` address does not say what is behind it, so it needs the public key its owner proved, and the key must rebuild the exact address.
 * Any other script (multisig, a Taproot script tree, P2WSH, P2PKH) is refused.
 */
import { createHash } from 'node:crypto';
import { taprootOutputKey } from '@defi-workflow-engine/reference-compiler';
import { parseBitcoinAddress } from '@defi-workflow-engine/workflow-contracts';

export type BitcoinOwnerKind = 'P2WPKH' | 'P2SH_P2WPKH' | 'P2TR';
export type BitcoinOwnerScript = {
  readonly address: string;
  readonly kind: BitcoinOwnerKind;
  readonly scriptPubKey: string;
  /** The hash160 of the public key whose ECDSA signature spends it (hex), or null for Taproot. */ readonly keyHash: string | null;
  /** P2SH-P2WPKH only: the redeem script (hex), pushed by the final scriptSig. */ readonly redeemScript: string | null;
  /** P2TR only: the x-only internal key (hex). */ readonly internalKey: string | null;
  /** What a plan has to keep to rebuild this: the key in its canonical form, or null when the address is enough. */ readonly publicKey: string | null;
  /** Weight units of one input's witness, at most. */ readonly witnessWeight: number;
};
/** Witness item count, signature with hash type, and compressed public key, with their lengths. */
const ECDSA_WITNESS_WEIGHT = 1 + 1 + 73 + 1 + 33;
/** Witness item count and one Schnorr signature with its length and an explicit hash type. */
const SCHNORR_WITNESS_WEIGHT = 1 + 1 + 65;

const hash160 = (bytes: Uint8Array) => createHash('ripemd160').update(createHash('sha256').update(bytes).digest()).digest('hex');
const COMPRESSED = /^0[23][0-9a-f]{64}$/;

export function bitcoinOwnerScript(address: unknown, publicKey?: unknown): BitcoinOwnerScript | null {
  const parsed = parseBitcoinAddress(address), key = typeof publicKey === 'string' ? publicKey.toLowerCase() : null;
  if (!parsed) return null;
  const base = { address: parsed.address, scriptPubKey: parsed.scriptPubKey };
  if (parsed.type === 'P2WPKH') {
    const keyHash = parsed.scriptPubKey.slice(4);
    if (key !== null && (!COMPRESSED.test(key) || hash160(Buffer.from(key, 'hex')) !== keyHash)) return null;
    return { ...base, kind: 'P2WPKH', keyHash, redeemScript: null, internalKey: null, publicKey: null, witnessWeight: ECDSA_WITNESS_WEIGHT };
  }
  if (key === null) return null;
  if (parsed.type === 'P2SH') {
    if (!COMPRESSED.test(key)) return null;
    const keyHash = hash160(Buffer.from(key, 'hex')), redeemScript = `0014${keyHash}`;
    if (parsed.scriptPubKey !== `a914${hash160(Buffer.from(redeemScript, 'hex'))}87`) return null;
    return { ...base, kind: 'P2SH_P2WPKH', keyHash, redeemScript, internalKey: null, publicKey: key, witnessWeight: ECDSA_WITNESS_WEIGHT };
  }
  if (parsed.type === 'P2TR') {
    // Wallets name a Taproot key as 32 bytes (x-only) or 33 (with a parity byte the internal key does not use).
    const internalKey = /^[0-9a-f]{64}$/.test(key) ? key : COMPRESSED.test(key) ? key.slice(2) : null;
    const output = internalKey && taprootOutputKey(Buffer.from(internalKey, 'hex'));
    if (!internalKey || !output || parsed.scriptPubKey !== `5120${Buffer.from(output).toString('hex')}`) return null;
    return { ...base, kind: 'P2TR', keyHash: null, redeemScript: null, internalKey, publicKey: internalKey, witnessWeight: SCHNORR_WITNESS_WEIGHT };
  }
  return null;
}
/** Address types a wallet may connect with: the ones above. Whether a `3…` or `bc1p…` really is one is known only once its key is proven. */
export const isBitcoinOwnerAddress = (address: unknown): boolean => ['P2WPKH', 'P2SH', 'P2TR'].includes(parseBitcoinAddress(address)?.type ?? '');
