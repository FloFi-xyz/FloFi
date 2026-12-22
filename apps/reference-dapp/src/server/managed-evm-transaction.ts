// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-PRODUCT-FIX-006 (P05): the transaction FloFi Wallet signs, and the reader of its signed bytes. Apart from `managed-signing.ts`, which
 * binds a signature to a reviewed run and needs the workflow engine: the backend's broadcaster (`managed-wallet-evm.ts`) needs only this, and plain
 * Node loads it. Explicit `.ts` imports, no TypeScript-only runtime syntax.
 */
import { erc7710 } from '@defi-workflow-engine/reference-compiler';

/** A fully populated EIP-1559 transaction as FloFi Wallet would sign it. */
export type ManagedEvmTransaction = { readonly from: string; readonly to: string; readonly value: bigint; readonly data: string; readonly chainId: bigint;
  readonly nonce: bigint; readonly gas: bigint; readonly maxFeePerGas: bigint; readonly maxPriorityFeePerGas: bigint };
/** A signed EIP-1559 transaction's fields and recovered sender (canonical encoding and signature checked by the codec). */
export function decodeSignedEip1559(raw: string): { readonly tx: ManagedEvmTransaction; readonly hash: string } | null {
  if (typeof raw !== 'string' || !/^0x02(?:[0-9a-fA-F]{2}){1,131072}$/.test(raw)) return null;
  try {
    const decoded = erc7710.decodeSignedEip1559(raw.toLowerCase()), t = decoded.tx;
    return { hash: decoded.hash.toLowerCase(), tx: { from: decoded.from.toLowerCase(), to: t.to.toLowerCase(), value: t.value, data: t.data.toLowerCase(), chainId: t.chainId,
      nonce: t.nonce, gas: t.gasLimit, maxFeePerGas: t.maxFeePerGas, maxPriorityFeePerGas: t.maxPriorityFeePerGas } };
  } catch { return null; }
}
