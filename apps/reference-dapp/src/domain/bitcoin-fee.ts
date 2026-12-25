// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-BITCOIN-WALLET-005 (P05): the network fee the owner chooses for a Bitcoin transaction. Shared by the browser (choice and wording) and the
 * transfer coordinator, which reads the live rates itself and re-validates the choice. A window is what the indexers expect today, never a promise.
 */
export const BITCOIN_FEE_LEVELS = ['ECONOMY', 'STANDARD', 'PRIORITY'] as const;
export type BitcoinFeeLevel = typeof BITCOIN_FEE_LEVELS[number];
/** Blocks within which the indexers expect a transaction at each level's rate to confirm. STANDARD is the rate FloFi always used. */
export const BITCOIN_FEE_TARGETS: Readonly<Record<BitcoinFeeLevel, number>> = Object.freeze({ ECONOMY: 24, STANDARD: 3, PRIORITY: 1 });
export type BitcoinFeeRates = Readonly<Record<BitcoinFeeLevel, number>>;
export type BitcoinFeeChoice = { readonly kind: 'LEVEL'; readonly level: BitcoinFeeLevel } | { readonly kind: 'CUSTOM'; readonly satPerVbyte: number };
export const STANDARD_FEE: BitcoinFeeChoice = Object.freeze({ kind: 'LEVEL', level: 'STANDARD' });
/** The relay floor every node accepts, and Bitcoin Core's own guard against a mistyped fee (`-maxfeerate`, 0.1 BTC per 1,000 vB). Neither limits an amount. */
export const MIN_BITCOIN_FEE_RATE = 1;
export const MAX_BITCOIN_FEE_RATE = 10_000;

const isRate = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value >= MIN_BITCOIN_FEE_RATE && value <= MAX_BITCOIN_FEE_RATE
  && Math.abs(value * 1_000 - Math.round(value * 1_000)) < 1e-6;
export function isBitcoinFeeChoice(value: unknown): value is BitcoinFeeChoice {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).length !== 2) return false;
  const choice = value as Record<string, unknown>;
  return choice.kind === 'LEVEL' ? (BITCOIN_FEE_LEVELS as readonly unknown[]).includes(choice.level) : choice.kind === 'CUSTOM' && isRate(choice.satPerVbyte);
}
/** A rate as a person types it ("4", "4.5", "4,5"), or null: under 1 sat/vB, over the guard, or with three decimals ("1,500" may be a thousand and a half). */
export function parseBitcoinFeeRate(text: string): number | null {
  const match = /^([0-9]{1,5})(?:[.,]([0-9]{1,2}))?$/.exec(text.trim()), rate = match ? Number(`${match[1]}.${match[2] ?? '0'}`) : null;
  return isRate(rate) ? rate : null;
}
export const bitcoinRateOf = (choice: BitcoinFeeChoice, rates: BitcoinFeeRates): number => choice.kind === 'CUSTOM' ? choice.satPerVbyte : rates[choice.level];
/** The blocks today's estimates give a rate, or null when it is under the slowest one: it may take days, or never confirm. */
export function bitcoinFeeTarget(rate: number, rates: BitcoinFeeRates): number | null {
  const level = (['PRIORITY', 'STANDARD', 'ECONOMY'] as const).find(name => rate >= rates[name]);
  return level ? BITCOIN_FEE_TARGETS[level] : null;
}
/** The owner-facing window (an English catalog key and its values). A block takes about ten minutes on average. */
export function bitcoinFeeWindow(target: number | null): { readonly text: string; readonly values: readonly number[] } {
  if (target === null) return { text: 'Below today’s estimates: it may take days, or not confirm', values: [] };
  return target <= 1 ? { text: 'Usually the next blocks, about 10 to 20 minutes', values: [] }
    : target <= 6 ? { text: 'Usually about {0} minutes', values: [target * 10] } : { text: 'Usually within about {0} hours', values: [Math.round(target / 6)] };
}
