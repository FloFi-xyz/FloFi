// SPDX-License-Identifier: AGPL-3.0-only
import { base58Encode, describeSolanaWalletChange, parseTransaction, serializeSignedTransaction, verifySolanaWalletGuard, type SolanaFeeAuthorization, type SolanaWalletChange } from '@defi-workflow-engine/reference-compiler';
import type { SolanaWalletGuardPlacement } from '@defi-workflow-engine/reference-compiler';
import { base64ToBytes, bytesToBase64, signWithSolanaWallet, type SolanaSession } from './solana-wallet';

/**
 * Orca's `open_position_with_token_extensions` creates the position mint at a fresh keypair address, and that keypair must
 * sign the creating transaction. Gryloo generates it here, in the browser, as a NON-EXTRACTABLE WebCrypto Ed25519 key:
 * the secret cannot be read by page code, is never serialized, uploaded or persisted, and disappears with this tab.
 * Only its public key (the mint address) is sent to the server for compilation and Review.
 *
 * Scope: the key signs one reviewed message, only after the owner's wallet has signed it (byte-identical, or with verified
 * Lighthouse assertions the wallet appended). Once the mint exists the program moves its mint/freeze/close authority to the
 * position PDA and removes the mint authority, so this key holds no authority over the position or any funds. The position
 * owner is the connected wallet.
 */
export type PositionMintSigner = { readonly address: string; sign(message: Uint8Array): Promise<Uint8Array> };
export const createPositionMintSigner = (subtle: SubtleCrypto = globalThis.crypto.subtle): Promise<PositionMintSigner> => createOneUseSigner('ORCA_LIQUIDITY_POSITION', subtle);
/**
 * The same key for the other Solana account a reviewed transaction creates at a fresh address: the CCTP message account of a Mayan deposit (KAN-164). It
 * pays nothing, owns nothing and signs one message; `prefix` names its refusals.
 */
export async function createOneUseSigner(prefix: 'ORCA_LIQUIDITY_POSITION' | 'UNIVERSAL_MESSAGE', subtle: SubtleCrypto = globalThis.crypto.subtle): Promise<PositionMintSigner> {
  const pair = await subtle.generateKey({ name: 'Ed25519' }, false, ['sign', 'verify']) as CryptoKeyPair;
  if (pair.privateKey.extractable) throw new Error(`${prefix}_KEY_EXTRACTABLE`);
  const address = base58Encode(new Uint8Array(await subtle.exportKey('raw', pair.publicKey)));
  let used = false;
  return { address, async sign(message: Uint8Array) {
    if (used) throw new Error(`${prefix}_KEY_ALREADY_USED`);
    used = true;
    const signature = new Uint8Array(await subtle.sign({ name: 'Ed25519' }, pair.privateKey, Uint8Array.from(message)));
    if (signature.length !== 64) throw new Error(`${prefix}_SIGNATURE_INVALID`);
    return signature;
  } };
}
const sameBytes = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((v, i) => v === b[i]);
/** The reviewed message, or it plus only verified Lighthouse assertions the wallet appended (HOTFIX-PHANTOM-LIGHTHOUSE-001) and a fee inside the one the Review authorized (KAN-163). */
function reviewedOrGuarded(returned: Uint8Array, reviewed: Uint8Array, fee: SolanaFeeAuthorization | null, placement?: SolanaWalletGuardPlacement): boolean {
  if (sameBytes(returned, reviewed)) return true;
  try { return verifySolanaWalletGuard(reviewed, returned, {}, fee, placement) !== null; } catch { return false; }
}
/**
 * Wallet first: the owner's wallet signs the reviewed message (or the reviewed message plus verified Lighthouse assertions). If it
 * returns anything else, nothing else is signed and nothing is sent. Only then does the position-mint key add its signature in its
 * own slot, over exactly the message the owner signed; the server verifies every signature and the guard again. `assertCurrent` runs
 * right before the wallet is asked and right after it answers (`signWithSolanaWallet`), before the position key signs.
 */
export async function signOrcaLiquidityTransaction(session: SolanaSession, unsignedTransaction: string, reviewedMessage: string,
  signers: readonly string[], mintSigner: PositionMintSigner | null, assertCurrent?: () => void, fee: SolanaFeeAuthorization | null = null): Promise<string> {
  const walletSigned = await signWithSolanaWallet(session, unsignedTransaction, 'ORCA_LIQUIDITY', assertCurrent);
  const parsed = parseTransaction(base64ToBytes(walletSigned));
  if (parsed.signatures.length !== signers.length || !reviewedOrGuarded(parsed.message, base64ToBytes(reviewedMessage), fee)) {
    // Refused before the position key signs. The diagnostic says what the wallet changed (keys, counts, hashes, and the data of a Lighthouse check; never a signature or the transaction).
    let change: SolanaWalletChange | undefined;
    try { change = describeSolanaWalletChange(reviewedMessage, walletSigned); } catch { change = undefined; }
    throw Object.assign(new Error('ORCA_LIQUIDITY_TRANSACTION_CHANGED'), change ? { change } : {});
  }
  if (signers.length === 1) return walletSigned;
  if (signers.length !== 2 || !mintSigner || mintSigner.address !== signers[1]) throw new Error('ORCA_LIQUIDITY_POSITION_KEY_UNAVAILABLE');
  const signature = await mintSigner.sign(parsed.message);
  return bytesToBase64(serializeSignedTransaction([parsed.signatures[0]!, signature], parsed.message));
}
/**
 * KAN-164: a Mayan deposit, wallet first. Phantom asks to be the first signer, so that it can check the transaction and add its own protections; one that
 * another key signed before it may be shown as unsafe. The message account signs in its own slot, over exactly what the wallet returned, and only when that is
 * the reviewed message, or it with verified Lighthouse assertions around the deposit and a fee inside `fee`, the ceiling its Review authorized (KAN-158). Anything else goes back without it: the server refuses it, says what changed, and sends nothing.
 */
export async function signWithMessageAccount(session: SolanaSession, unsignedTransaction: string, reviewedMessage: string, messageAccount: PositionMintSigner, assertCurrent?: () => void, fee: SolanaFeeAuthorization | null = null): Promise<string> {
  const walletSigned = await signWithSolanaWallet(session, unsignedTransaction, 'UNIVERSAL', assertCurrent), parsed = parseTransaction(base64ToBytes(walletSigned));
  if (parsed.signatures.length !== 2 || !reviewedOrGuarded(parsed.message, base64ToBytes(reviewedMessage), fee, 'AROUND')) return walletSigned;
  return bytesToBase64(serializeSignedTransaction([parsed.signatures[0]!, await messageAccount.sign(parsed.message)], parsed.message));
}
