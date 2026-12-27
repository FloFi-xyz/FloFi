// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-AUTOMATION-DELEGATED-EXECUTION-001 (ADR-0012): the one place FloFi's authorization key asks Privy to sign with an automation wallet. Imported by the
 * executor's wiring alone, so only the worker that runs it needs the key; web and API processes never read it.
 *
 * It asks for a signature (`eth_signTransaction`), never for a broadcast: the exact bytes are stored before they leave (`pg-store.prepareSubmission`), and asking
 * twice moves nothing. Privy's enclave checks the wallet's policy first and refuses whatever the policy does not allow; what comes back is decoded and
 * compared field by field here, so a transaction that is not the one asked for is never used.
 */
import { base58Encode, erc7710, fromBase64, parseTransaction, toBase64, unsignedTransactionBytes, verifyEd25519 } from '@defi-workflow-engine/reference-compiler';
import { privySdk, statusOf, WALLET_PROVIDER_UNAVAILABLE, type PrivyApp } from './privy-wallet-admin.ts';

const D = erc7710;
export interface AutomationWalletSigner {
  /** The signed bytes and hash of exactly `tx`, from exactly `wallet`. */
  readonly signAutomationTransaction: (wallet: { readonly walletId: string; readonly address: string }, tx: erc7710.Eip1559, requestId: string) => Promise<{ readonly raw: string; readonly hash: string }>;
  /** The same on Solana: exactly `message`, signed by exactly `wallet`. `raw` is base64, `hash` the signature that names the transaction. */
  readonly signAutomationMessage: (wallet: { readonly walletId: string; readonly address: string }, message: Uint8Array, requestId: string) => Promise<{ readonly raw: string; readonly hash: string }>;
}
/** The key's shape only; its value is never logged, returned or stored. */
export const AUTHORIZATION_KEY = /^(?:wallet-auth:)?[A-Za-z0-9+/]{100,400}={0,2}$/;
const hex = (v: bigint): `0x${string}` => `0x${v.toString(16)}`;

export function privyWalletSigner(app: PrivyApp, key: () => string, transport?: typeof fetch): AutomationWalletSigner {
  const sdk = privySdk(app, transport);
  return {
    async signAutomationTransaction(wallet, tx, requestId) {
      const secret = key();
      if (!AUTHORIZATION_KEY.test(secret)) throw new Error('AUTOMATION_WALLET_KEY_MISSING');
      let raw: string;
      try {
        const answer = await (await sdk()).wallets().ethereum().signTransaction(wallet.walletId, { idempotency_key: requestId,
          params: { transaction: { type: 2, chain_id: hex(tx.chainId), nonce: hex(tx.nonce), to: tx.to, value: hex(tx.value), data: tx.data as `0x${string}`, gas_limit: hex(tx.gasLimit),
            max_fee_per_gas: hex(tx.maxFeePerGas), max_priority_fee_per_gas: hex(tx.maxPriorityFeePerGas) } },
          authorization_context: { authorization_private_keys: [secret.replace(/^wallet-auth:/, '')] } });
        raw = answer.signed_transaction;
      } catch (cause) { throw refusal(cause); }
      return exactly(raw, wallet.address, tx);
    },
    async signAutomationMessage(wallet, message, requestId) {
      const secret = key();
      if (!AUTHORIZATION_KEY.test(secret)) throw new Error('AUTOMATION_WALLET_KEY_MISSING');
      let raw: string;
      try {
        const answer = await (await sdk()).wallets().solana().signTransaction(wallet.walletId, { idempotency_key: requestId, transaction: toBase64(unsignedTransactionBytes(message)),
          authorization_context: { authorization_private_keys: [secret.replace(/^wallet-auth:/, '')] } });
        raw = answer.signed_transaction;
      } catch (cause) { throw refusal(cause); }
      return exactlyMessage(raw, wallet.address, message);
    },
  };
}
/** A refusal is an answer: the policy, the key or the wallet says no. Anything else is no answer, and nothing was signed that anyone holds. */
function refusal(cause: unknown): Error {
  const status = statusOf(cause);
  return new Error(status !== null && status >= 400 && status < 500 && status !== 408 && status !== 409 && status !== 429 ? 'AUTOMATION_WALLET_SIGNATURE_REFUSED' : WALLET_PROVIDER_UNAVAILABLE, { cause });
}
/** `raw` is `message` with one signature, the wallet's own over those bytes, and nothing else. */
export function exactlyMessage(raw: unknown, address: string, message: Uint8Array): { readonly raw: string; readonly hash: string } {
  try {
    const bytes = fromBase64(raw, 2_048), wire = parseTransaction(bytes), [signature] = wire.signatures;
    if (wire.signatures.length !== 1 || !signature || Buffer.compare(Buffer.from(wire.message), Buffer.from(message)) !== 0 || !verifyEd25519(signature, message, address)) throw new Error('MISMATCH');
    return { raw: toBase64(bytes), hash: base58Encode(signature) };
  } catch { throw new Error('AUTOMATION_WALLET_SIGNATURE_MISMATCH'); }
}
/** `raw` is `tx`, signed by `address`, and nothing else. */
export function exactly(raw: unknown, address: string, tx: erc7710.Eip1559): { readonly raw: string; readonly hash: string } {
  let signed: ReturnType<typeof D.decodeSignedEip1559>;
  try { signed = D.decodeSignedEip1559(String(raw)); } catch { throw new Error('AUTOMATION_WALLET_SIGNATURE_MISMATCH'); }
  if (signed.from !== address || D.eip1559SigningHash(signed.tx) !== D.eip1559SigningHash(tx)) throw new Error('AUTOMATION_WALLET_SIGNATURE_MISMATCH');
  return { raw: String(raw).toLowerCase(), hash: signed.hash };
}
