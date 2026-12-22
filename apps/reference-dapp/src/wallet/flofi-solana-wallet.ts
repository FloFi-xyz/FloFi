// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-AUTH-WALLETS-001: FloFi Wallet as a Wallet Standard wallet on the product page (spec §7). One wallet object per managed
 * Solana address ("FloFi Wallet", or "FloFi Wallet <address>" when the account has several), registered directly in `solana-wallet.ts`
 * (no global event), so selection stays explicit by name and identity stays the object.
 *
 * - `standard:connect` (silent included) returns the account's own managed address: connecting shares a public address the account
 *   already holds; nothing is signed.
 * - `solana:signTransaction` needs the reviewed run the store bound right before its single sign call (`bindFloFiSigning`). FloFi Wallet
 *   signs the exact v0 message after its server matched it to that run's PREPARED attempt; the result must be the same message with the
 *   owner's signature in the owner's own slot (slot 0, or slot 1 behind Pimlico's Kora fee payer, ADR-0010) and every other slot unchanged,
 *   or it is refused here. FloFi's own `submit` stays the only broadcaster and verifies it again.
 * - `solana:signMessage`: FloFi's own Sign-In With Solana text only (FloFi Wallet and its relay refuse anything else).
 * - Errors: a cancel before Sign carries code 4001; a failure once FloFi Wallet may have signed never reads as a rejection.
 */
import { classifySigningFailure, FLOFI_WALLET_SOLANA_CHAIN } from './flofi-signing';
import { registerFloFiSigningTarget, takeFloFiSigning, type FloFiWalletRequest } from './flofi-wallet-channel';
import type { SolanaWalletAccount, SolanaWalletChain, StandardWallet } from './solana-wallet';
import type { WalletResult } from '../wallet-app/protocol';

export type FloFiSolanaDeps = { readonly request: (request: FloFiWalletRequest) => Promise<WalletResult>;
  readonly connected?: (address: string, connected: boolean) => void };
export type FloFiSolanaWallet = StandardWallet & { readonly version: '1.0.0'; readonly isFloFiWallet: true; readonly address: string };
/** Solana mainnet only: FloFi Wallet never advertises or signs for Devnet or Testnet (refused as FLOFI_WALLET_NETWORK_UNSUPPORTED). */
export const FLOFI_SOLANA_CHAINS: readonly SolanaWalletChain[] = Object.freeze(['solana:mainnet']);
export const FLOFI_WALLET_NAME = 'FloFi Wallet';
/** Whether a chosen Solana wallet's name is one of FloFi Wallet's entries ("FloFi Wallet", or "FloFi Wallet <address>" when the account has several). */
export const isFloFiSolanaWalletName = (name: string | null | undefined): boolean => name === FLOFI_WALLET_NAME || Boolean(name?.startsWith(`${FLOFI_WALLET_NAME} `));
const SOLANA_ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const FEATURES = ['solana:signTransaction', 'solana:signMessage'] as const;

/** A Wallet Standard error: `code` 4001 only for a cancel before Sign. */
export class FloFiWalletStandardError extends Error {
  readonly code: number | undefined;
  constructor(message: string, code?: number) { super(message); this.name = 'FloFiWalletStandardError'; this.code = code; }
}
function failure(cause: unknown): Error {
  const code = cause instanceof Error ? cause.message : '';
  const kind = classifySigningFailure(code);
  return kind === 'rejected' ? new FloFiWalletStandardError(code, 4001) : new FloFiWalletStandardError(kind === 'refused' ? code : 'FLOFI_WALLET_SIGNATURE_UNKNOWN');
}
const toBase64 = (bytes: Uint8Array) => { let text = ''; for (const byte of bytes) text += String.fromCharCode(byte); return btoa(text); };
function fromBase64(text: unknown): Uint8Array | null {
  if (typeof text !== 'string' || !/^[A-Za-z0-9+/]+={0,2}$/.test(text)) return null;
  try { return Uint8Array.from(atob(text), char => char.charCodeAt(0)); } catch { return null; }
}
const copy = (value: unknown): Uint8Array | null => ArrayBuffer.isView(value) ? new Uint8Array(value.buffer, value.byteOffset, value.byteLength).slice() : null;
/** Signature slots of a wire transaction (compact-u16 count, at most 127 here), or null. */
function slots(wire: Uint8Array): number | null {
  const count = wire[0];
  return count !== undefined && count >= 1 && count <= 0x7f && wire.length > 1 + 64 * count ? count : null;
}
/**
 * Whether `signed` is `unsigned` with a non-zero signature in the owner's slot (`slot`: 0 when the owner pays the fee, 1 behind a foreign fee
 * payer such as Pimlico's Kora, ADR-0010) and every other byte unchanged — every other slot stays exactly as it was (empty), the message too.
 */
export function signedSameTransaction(unsigned: Uint8Array, signed: Uint8Array, slot = 0): boolean {
  const count = slots(unsigned);
  if (count === null || !Number.isInteger(slot) || slot < 0 || slot >= count || signed.length !== unsigned.length || signed[0] !== unsigned[0]) return false;
  const start = 1 + 64 * slot;
  if (signed.subarray(start, start + 64).every(byte => byte === 0)) return false;
  for (let i = 1; i < signed.length; i++) if ((i < start || i >= start + 64) && signed[i] !== unsigned[i]) return false;
  return true;
}
const ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
/** A base58 public key's 32 bytes, or null (browser-safe: no Buffer). */
function keyBytes(address: string): Uint8Array | null {
  let n = 0n;
  for (const char of address) { const digit = ALPHABET.indexOf(char); if (digit < 0) return null; n = n * 58n + BigInt(digit); }
  const out = new Uint8Array(32);
  for (let i = 31; i >= 0; i--) { out[i] = Number(n & 0xffn); n >>= 8n; }
  return n === 0n ? out : null;
}
/**
 * The owner's signature slot in an unsigned v0 wire transaction: its index among the message's required signers (static keys come first in
 * signer order), or null when the owner is not a required signer of this message.
 */
export function ownerSignerSlot(unsigned: Uint8Array, owner: string): number | null {
  const count = slots(unsigned), key = keyBytes(owner);
  if (count === null || !key) return null;
  let at = 1 + 64 * count;
  if (unsigned[at] !== 0x80) return null;
  const required = unsigned[at + 1] ?? 0;
  at += 4;
  let keys = 0;
  for (let shift = 0; shift < 21; shift += 7) { const byte = unsigned[at++]; if (byte === undefined) return null; keys |= (byte & 0x7f) << shift; if (!(byte & 0x80)) break; }
  for (let i = 0; i < Math.min(required, keys, count); i++) {
    const offset = at + 32 * i;
    if (offset + 32 > unsigned.length) return null;
    if (key.every((byte, k) => unsigned[offset + k] === byte)) return i;
  }
  return null;
}

export function createFloFiSolanaWallet(address: string, name: string, deps: FloFiSolanaDeps): FloFiSolanaWallet {
  if (!SOLANA_ADDRESS.test(address)) throw new Error('FLOFI_WALLET_REQUEST_INVALID');
  const account: SolanaWalletAccount = Object.freeze({ address, chains: FLOFI_SOLANA_CHAINS, features: FEATURES });
  let connected = false;
  const listeners = new Set<(event: { accounts?: readonly SolanaWalletAccount[] }) => void>();
  const emit = (event: { accounts?: readonly SolanaWalletAccount[] }) => { for (const listener of [...listeners]) { try { listener(event); } catch { /* never breaks the wallet */ } } };
  const assertAccount = (value: unknown) => {
    if (!connected || !value || typeof value !== 'object' || (value as SolanaWalletAccount).address !== address) throw new FloFiWalletStandardError('FLOFI_WALLET_ACCOUNT_MISMATCH');
  };
  const wallet: FloFiSolanaWallet = {
    version: '1.0.0', name, isFloFiWallet: true, address, chains: FLOFI_SOLANA_CHAINS,
    get accounts() { return connected ? [account] : []; },
    features: {
      'standard:connect': { version: '1.0.0', async connect() {
        if (!connected) { connected = true; deps.connected?.(address, true); emit({ accounts: [account] }); }
        return { accounts: [account] };
      } },
      'standard:disconnect': { version: '1.0.0', async disconnect() {
        if (!connected) return;
        connected = false; deps.connected?.(address, false); emit({ accounts: [] });
      } },
      'standard:events': { version: '1.0.0', on(event: string, listener: (event: { accounts?: readonly SolanaWalletAccount[] }) => void) {
        if (event !== 'change') return () => undefined;
        listeners.add(listener);
        return () => { listeners.delete(listener); };
      } },
      'solana:signTransaction': { version: '1.0.0', supportedTransactionVersions: [0],
        async signTransaction(...inputs: { account: SolanaWalletAccount; transaction: Uint8Array; chain?: string }[]) {
          // One transaction per request, bound to the reviewed run the store named right before this call.
          const signing = takeFloFiSigning(wallet);
          if (inputs.length !== 1) throw new FloFiWalletStandardError('FLOFI_WALLET_REQUEST_INVALID');
          if (!signing) throw new FloFiWalletStandardError('FLOFI_WALLET_FLOW_NOT_SUPPORTED');
          const input = inputs[0]!;
          assertAccount(input.account);
          const chain = input.chain ?? 'solana:mainnet', unsigned = copy(input.transaction);
          // Solana mainnet only: a Devnet or Testnet transaction is refused before FloFi Wallet is asked anything.
          if (chain !== FLOFI_WALLET_SOLANA_CHAIN) throw new FloFiWalletStandardError('FLOFI_WALLET_NETWORK_UNSUPPORTED');
          if (!unsigned || unsigned.length > 1_232 || slots(unsigned) === null) throw new FloFiWalletStandardError('FLOFI_WALLET_REQUEST_INVALID');
          // The owner's own slot: the second behind Pimlico's Kora fee payer (ADR-0010), otherwise the first (the owner pays the fee), as before.
          // FloFi Wallet's server already matched these exact bytes to the run's reviewed message for this owner.
          const slot = ownerSignerSlot(unsigned, address) ?? 0;
          let result: { signedTransaction?: unknown };
          try {
            result = await deps.request({ op: 'solana_sign_transaction', address, chain: FLOFI_WALLET_SOLANA_CHAIN, transaction: toBase64(unsigned), signing }) as typeof result;
          } catch (cause) { throw failure(cause); }
          const signed = fromBase64(result.signedTransaction);
          // Anything but the same transaction with the owner's signature is dropped (FloFi's submit would refuse it anyway).
          if (!signed || !signedSameTransaction(unsigned, signed, slot)) throw new FloFiWalletStandardError('FLOFI_WALLET_SIGNATURE_UNKNOWN');
          return [{ signedTransaction: signed }];
        } },
      'solana:signMessage': { version: '1.0.0',
        async signMessage(...inputs: { account: SolanaWalletAccount; message: Uint8Array }[]) {
          if (inputs.length !== 1) throw new FloFiWalletStandardError('FLOFI_WALLET_REQUEST_INVALID');
          const input = inputs[0]!;
          assertAccount(input.account);
          const bytes = copy(input.message);
          let message: string;
          try { message = new TextDecoder('utf-8', { fatal: true }).decode(bytes ?? undefined); } catch { throw new FloFiWalletStandardError('FLOFI_WALLET_MESSAGE_UNSUPPORTED'); }
          if (!bytes || !message) throw new FloFiWalletStandardError('FLOFI_WALLET_MESSAGE_UNSUPPORTED');
          let result: { signature?: unknown };
          try { result = await deps.request({ op: 'solana_sign_message', address, message }) as typeof result; } catch (cause) { throw failure(cause); }
          const text = typeof result.signature === 'string' ? result.signature.replace(/^0x/i, '') : '';
          const signature = /^[0-9a-fA-F]{128}$/.test(text) ? Uint8Array.from(text.match(/../g)!, byte => parseInt(byte, 16)) : fromBase64(text);
          if (!signature || signature.length !== 64) throw new FloFiWalletStandardError('FLOFI_WALLET_SIGNATURE_UNKNOWN');
          return [{ signedMessage: bytes, signature }];
        } },
    },
  };
  registerFloFiSigningTarget(wallet);
  return wallet;
}
/** Ends this page's use of a wallet whose address left the account (or FloFi Wallet became unavailable). */
export async function retireFloFiSolanaWallet(wallet: FloFiSolanaWallet): Promise<void> {
  const disconnect = wallet.features['standard:disconnect'] as { disconnect(): Promise<void> };
  await disconnect.disconnect().catch(() => undefined);
}
