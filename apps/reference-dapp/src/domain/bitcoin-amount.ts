// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-BITCOIN-WALLET-003 (P03): exact native BTC amounts. One BTC is 100,000,000 satoshis; every amount is an integer number of satoshis carried
 * as a decimal string, so no binary floating point ever touches a balance, an amount or a fee. Shared by the browser (input and display), the chat
 * reader and the transfer coordinator (which re-validates everything it receives).
 */
export const SATS_PER_BTC = 100_000_000n;
/** Bitcoin's supply ceiling (21,000,000 BTC), the largest amount any output or sum can carry. */
export const MAX_BITCOIN_SATS = 21_000_000n * SATS_PER_BTC;

/** What the owner asked to send: an exact number of satoshis, or a share of the spendable balance (100 = everything spendable, net of the fee). */
export type BitcoinTransferAmount =
  | { readonly kind: 'SATS'; readonly sats: string }
  | { readonly kind: 'PERCENT'; readonly percent: number };

export function isBitcoinTransferAmount(value: unknown): value is BitcoinTransferAmount {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const amount = value as Record<string, unknown>;
  if (amount.kind === 'SATS') return Object.keys(amount).length === 2 && satsOf(amount.sats) !== null && BigInt(amount.sats as string) > 0n;
  if (amount.kind === 'PERCENT') return Object.keys(amount).length === 2 && typeof amount.percent === 'number' && Number.isInteger(amount.percent) &&
    amount.percent >= 1 && amount.percent <= 100;
  return false;
}

/** A canonical non-negative satoshi string within supply, or null. */
export function satsOf(value: unknown): string | null {
  if (typeof value !== 'string' || !/^(?:0|[1-9][0-9]{0,15})$/.test(value)) return null;
  return BigInt(value) <= MAX_BITCOIN_SATS ? value : null;
}

/**
 * Parses an amount written in BTC ("0.001", "0,001", "1.5") or satoshis ("10000 sats", "10.000 satoshis", "10,000 sat"). Thousands separators are
 * accepted only for satoshis (which are integers): in a BTC amount a single comma is the decimal separator, as written in Portuguese.
 * Returns satoshis, or null when the text is not an exact amount (more than 8 decimals, zero, beyond supply, or ambiguous).
 */
export function parseBitcoinAmount(text: string, unit: 'BTC' | 'SATS'): string | null {
  const value = text.trim();
  if (unit === 'SATS') {
    const grouped = /^[1-9][0-9]{0,2}(?:([.,\s])[0-9]{3})(?:\1[0-9]{3})*$/.test(value) ? value.replace(/[.,\s]/g, '') : value;
    if (!/^[1-9][0-9]{0,15}$/.test(grouped)) return null;
    return satsOf(grouped);
  }
  const match = /^([0-9]{1,8})(?:[.,]([0-9]{1,8}))?$/.exec(value);
  if (!match) return null;
  const sats = BigInt(match[1]!) * SATS_PER_BTC + BigInt((match[2] ?? '').padEnd(8, '0') || '0');
  return sats > 0n && sats <= MAX_BITCOIN_SATS ? sats.toString() : null;
}

/** "0.00123456" (trailing zeros trimmed, at least one decimal place kept off: "1", "0.5"). */
export function formatBtc(sats: string | bigint): string {
  const value = typeof sats === 'bigint' ? sats : BigInt(sats);
  const negative = value < 0n, abs = negative ? -value : value;
  const whole = abs / SATS_PER_BTC, fraction = (abs % SATS_PER_BTC).toString().padStart(8, '0').replace(/0+$/, '');
  return `${negative ? '-' : ''}${whole}${fraction ? '.' + fraction : ''}`;
}

/** "12,345" sats with thousands grouping (locale-independent, for exact display). */
export function formatSats(sats: string | bigint): string {
  const value = (typeof sats === 'bigint' ? sats : BigInt(sats)).toString();
  return value.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

/** The requested share of a spendable balance, rounded down to whole satoshis (100 is handled as "maximum sendable" by the planner). */
export function percentOfSats(spendable: string, percent: number): string {
  if (!Number.isInteger(percent) || percent < 1 || percent > 100) throw new Error('BITCOIN_TRANSFER_AMOUNT_INVALID');
  return ((BigInt(spendable) * BigInt(percent)) / 100n).toString();
}

/** USD value of an amount at a quoted BTC price (display only; never an input to a transaction). */
export function btcUsdValue(sats: string, priceUsd: number | null): number | null {
  if (priceUsd === null || !Number.isFinite(priceUsd) || priceUsd <= 0) return null;
  return (Number(BigInt(sats)) / 1e8) * priceUsd;
}
