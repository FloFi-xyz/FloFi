// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-BITCOIN-WALLET-005 (P07): what one Bitcoin wallet of a portfolio snapshot holds, beyond the confirmed balance its row values. The confirmed balance
 * is the only part any total, share or value counts. The rest says what of it can be used, and what the mempool would change: never a second amount.
 *
 *   confirmed = spendable + reserved + held back          pending: signed, not in any of them until it confirms
 */
export type BitcoinHoldings = {
  /** Index into the snapshot's `wallets`. */ readonly wallet: number;
  readonly confirmedSats: string; /** The mempool's net effect on the wallet, signed. */ readonly pendingSats: string;
  /** Verified plain bitcoin no transfer holds. Null: not read here, `code` says why. */ readonly spendableSats: string | null;
  /** Verified plain bitcoin held by the account's own transfers in progress. */ readonly reservedSats: string | null;
  /** The rest of the confirmed balance: coins that carry inscriptions, Runes or another asset, or that FloFi could not tell are plain bitcoin, or that a transaction is already spending. FloFi never spends them. */
  readonly protectedSats: string | null;
  readonly observedAt: string; readonly code: string | null };

const SATS = /^(?:0|[1-9][0-9]{0,15})$/;
/** The same holdings with what is usable of them. A read that does not fit the confirmed balance (the chain moved between the two) states nothing. */
export function withSpendable(holdings: BitcoinHoldings, read: { readonly spendableSats: string; readonly reservedSats: string } | { readonly code: string }): BitcoinHoldings {
  const none = (code: string): BitcoinHoldings => ({ ...holdings, spendableSats: null, reservedSats: null, protectedSats: null, code });
  if ('code' in read) return none(read.code);
  if (!SATS.test(read.spendableSats) || !SATS.test(read.reservedSats)) return none('BITCOIN_TRANSFER_SERVICE_UNAVAILABLE');
  const rest = BigInt(holdings.confirmedSats) - BigInt(read.spendableSats) - BigInt(read.reservedSats);
  return rest < 0n ? none('BITCOIN_TRANSFER_INPUTS_CHANGED_SIMULATE_AGAIN') : { ...holdings, spendableSats: read.spendableSats, reservedSats: read.reservedSats, protectedSats: rest.toString(), code: null };
}
/** One figure over several wallets, or null when one of them was not read. */
export const holdingsTotal = (list: readonly BitcoinHoldings[], part: 'confirmedSats' | 'pendingSats' | 'spendableSats' | 'reservedSats' | 'protectedSats'): bigint | null =>
  list.reduce<bigint | null>((sum, item) => sum === null || item[part] === null ? null : sum + BigInt(item[part]), 0n);
