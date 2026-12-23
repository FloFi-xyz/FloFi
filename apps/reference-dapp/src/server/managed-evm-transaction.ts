// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-PRODUCT-FIX-006 (P05): the transaction FloFi Wallet signs, and the reader of its signed bytes. Apart from `managed-signing.ts`, which
 * binds a signature to a reviewed run and needs the workflow engine: the backend's broadcaster (`managed-wallet-evm.ts`) needs only this, and plain
 * Node loads it. Explicit `.ts` imports, no TypeScript-only runtime syntax.
 */
import { erc4337, erc7710 } from '@defi-workflow-engine/reference-compiler';

/**
 * A fully populated EIP-1559 transaction as FloFi Wallet would sign it. MASTER-003 (P02): with the owner's signed `authorization` it is a type-4 transaction that
 * carries exactly it (the first batch of an address, `user-funded/own-batch.ts`).
 */
export type ManagedEvmTransaction = { readonly from: string; readonly to: string; readonly value: bigint; readonly data: string; readonly chainId: bigint;
  readonly nonce: bigint; readonly gas: bigint; readonly maxFeePerGas: bigint; readonly maxPriorityFeePerGas: bigint;
  readonly authorization?: erc4337.SignedEip7702Authorization };
/** Whether two transactions carry the same authorization, signature included (or none, both). */
export const sameAuthorization = (a: erc4337.SignedEip7702Authorization | undefined, b: erc4337.SignedEip7702Authorization | undefined): boolean => a === undefined || b === undefined ? a === b
  : a.chainId === b.chainId && a.address.toLowerCase() === b.address.toLowerCase() && a.nonce === b.nonce && a.yParity === b.yParity && BigInt(a.r) === BigInt(b.r) && BigInt(a.s) === BigInt(b.s);
/** A signed EIP-1559 or one-authorization EIP-7702 transaction's fields and recovered sender (canonical encoding and signature checked by the codec). */
export function decodeSignedEip1559(raw: string): { readonly tx: ManagedEvmTransaction; readonly hash: string } | null {
  if (typeof raw !== 'string' || !/^0x0[24](?:[0-9a-fA-F]{2}){1,131072}$/.test(raw)) return null;
  try {
    const upgrade = raw.startsWith('0x04') ? erc4337.decodeSignedEip7702Transaction(raw.toLowerCase()) : null, decoded = upgrade ?? erc7710.decodeSignedEip1559(raw.toLowerCase()), t = decoded.tx;
    return { hash: decoded.hash.toLowerCase(), tx: { from: decoded.from.toLowerCase(), to: t.to.toLowerCase(), value: t.value, data: t.data.toLowerCase(), chainId: t.chainId,
      nonce: t.nonce, gas: t.gasLimit, maxFeePerGas: t.maxFeePerGas, maxPriorityFeePerGas: t.maxPriorityFeePerGas,
      ...upgrade ? { authorization: upgrade.tx.authorization } : {} } };
  } catch { return null; }
}
