// SPDX-License-Identifier: AGPL-3.0-only
/**
 * P05: the EIP-1559 form of a reviewed Aave request for FloFi Wallet. The Aave services review a legacy gas price; FloFi Wallet signs type 2
 * transactions only, so its request carries the same call, nonce and gas with a fee cap that is exactly the reviewed gas price.
 *
 * The lending reconcilers accept this form today: a cap of at most the reviewed price, an effective price of at most the reviewed price and, on
 * Arbitrum, no priority fee (the chain takes none). Elsewhere the priority fee equals the cap, so the transaction pays the reviewed price, as a legacy
 * transaction would, and never more.
 *
 * Shared by the store that builds the request and the server that re-derives it before a signature (`server/managed-signing.ts`, which plain Node
 * loads): nothing may be imported here.
 */
export type LendingLegacyTransaction = { readonly from: string; readonly to: string; readonly data: string; readonly value: string; readonly chainId: string;
  readonly nonce: string; readonly gas: string; readonly gasPrice: string };
export type LendingEip1559Transaction = Omit<LendingLegacyTransaction, 'gasPrice'> & { readonly maxFeePerGas: string; readonly maxPriorityFeePerGas: string };
const ARBITRUM_ONE = 42161n;
const quantity = (value: unknown): bigint => {
  if (typeof value !== 'string' || !/^(?:0x(?:0|[1-9a-f][0-9a-f]{0,63})|0|[1-9][0-9]{0,77})$/i.test(value)) throw new Error('SUPPLY_WALLET_QUANTITY_INVALID');
  return BigInt(value);
};
const hex = (value: bigint) => `0x${value.toString(16)}`;

/** Every field is required (decimal or hex quantities in, hex out); a missing or malformed one throws, so nothing partial is ever sent or matched. */
export function lendingEip1559Transaction(reviewed: LendingLegacyTransaction): LendingEip1559Transaction {
  const chainId = quantity(reviewed.chainId), price = quantity(reviewed.gasPrice), gas = quantity(reviewed.gas);
  if (price <= 0n || gas <= 0n || chainId <= 0n) throw new Error('SUPPLY_WALLET_QUANTITY_INVALID');
  return { from: reviewed.from, to: reviewed.to, data: reviewed.data, value: hex(quantity(reviewed.value)), chainId: hex(chainId), nonce: hex(quantity(reviewed.nonce)),
    gas: hex(gas), maxFeePerGas: hex(price), maxPriorityFeePerGas: hex(chainId === ARBITRUM_ONE ? 0n : price) };
}
