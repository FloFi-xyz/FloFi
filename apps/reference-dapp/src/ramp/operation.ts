// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-UNIVERSAL-ONRAMP-001: what becomes of one purchase. Two things are kept apart: what the provider says of the payment, and what the network shows in the wallet.
 *
 *   CREATED           written down before the provider is asked for anything
 *   AWAITING_PAYMENT  the provider opened a session; nobody paid yet, as far as is known
 *   PROCESSING        the provider has the payment and works on it
 *   PAID              the provider says it sent the crypto. Nothing is in the wallet yet, as far as FloFi knows
 *   DELIVERED         FloFi read the transfer on the network: this asset, this network, this wallet. Only the chain leads here
 *   EXPIRED, CANCELLED, FAILED, REFUNDED   how else it ends. A late payment may still move the first three on
 *
 * A provider's status is a hint, whoever brings it: it moves an operation forward and never to DELIVERED. Nothing here is a balance. Pure.
 */
import type { RampFiat } from './providers.ts';

export const RAMP_STATES = ['CREATED', 'AWAITING_PAYMENT', 'PROCESSING', 'PAID', 'DELIVERED', 'EXPIRED', 'CANCELLED', 'FAILED', 'REFUNDED'] as const;
export type RampState = (typeof RAMP_STATES)[number];
/** What a provider may say, in the words every provider is read into. */
export const RAMP_SIGNALS = ['AWAITING_PAYMENT', 'PROCESSING', 'PAID', 'EXPIRED', 'CANCELLED', 'FAILED', 'REFUNDED'] as const;
export type RampSignal = (typeof RAMP_SIGNALS)[number];
export const isRampSignal = (value: unknown): value is RampSignal => (RAMP_SIGNALS as readonly unknown[]).includes(value);

const STEP: Readonly<Partial<Record<RampState, number>>> = { CREATED: 0, AWAITING_PAYMENT: 1, PROCESSING: 2, PAID: 3, DELIVERED: 4 };
/** The state after what a provider said, or null when it changes nothing. An answer that arrives late never takes an operation back. */
export function afterSignal(state: RampState, signal: RampSignal): RampState | null {
  if (state === signal || state === 'DELIVERED' || state === 'REFUNDED') return null;
  const to = STEP[signal], at = STEP[state];
  // It had ended without a payment: only a payment that came after all, or its refund, opens it again.
  if (at === undefined) return signal === 'PROCESSING' || signal === 'PAID' || signal === 'REFUNDED' ? signal : null;
  if (to !== undefined) return to > at ? signal : null;
  // The provider said it sent the crypto: only the network, or a refund, says otherwise. It is never looked for a second time from the start.
  return state === 'PAID' && signal !== 'REFUNDED' ? null : signal;
}

const MINUTE = 60_000, HOUR = 60 * MINUTE;
/** A session that was never opened, one nobody is known to have paid, and one the provider never said the end of: after this they are not waited for. */
export const CREATED_TTL_MS = HOUR, AWAITING_TTL_MS = 24 * HOUR, PROCESSING_TTL_MS = 7 * 24 * HOUR;
const TTL: Readonly<Partial<Record<RampState, number>>> = { CREATED: CREATED_TTL_MS, AWAITING_PAYMENT: AWAITING_TTL_MS, PROCESSING: PROCESSING_TTL_MS };
/** For how long a payment the provider confirmed is looked for on the network. */
export const DELIVERY_WATCH_MS = 24 * HOUR;
/** For how long it goes on when the network did not answer: nothing is given up on a read that failed. */
export const UNREAD_WATCH_MS = 7 * 24 * HOUR;
/** How long a purchase is kept after its last change. */
export const RAMP_KEPT_DAYS = 180;
/** Whether time alone ended it. */
export const lapsed = (state: RampState, updatedAt: Date, now: Date): boolean => now.getTime() - updatedAt.getTime() > (TTL[state] ?? Infinity);
const WAITS = [15_000, 30_000, MINUTE, 2 * MINUTE, 5 * MINUTE, 10 * MINUTE, 20 * MINUTE];
/** When the network is read next for a delivery, after `checks` reads found nothing: soon at first, then every half hour, and never after a day. Null: no more. */
export function nextDeliveryCheck(checks: number, paidAt: Date, now: Date): Date | null {
  const next = now.getTime() + (WAITS[checks - 1] ?? 30 * MINUTE);
  return next - paidAt.getTime() > DELIVERY_WATCH_MS ? null : new Date(next);
}
/** Whether the person still has something to do or to wait for. */
export const openRamp = (state: RampState): boolean => state === 'CREATED' || state === 'AWAITING_PAYMENT' || state === 'PROCESSING' || state === 'PAID';

const FIAT = /^(0|[1-9]\d{0,8})(?:\.(\d{1,2}))?$/;
/** An amount of fiat money in its minor units, from a canonical decimal ("500", "12.5"), or null. */
export function fiatMinor(amount: string): number | null {
  const [, whole, cents = ''] = FIAT.exec(amount) ?? [], minor = whole === undefined ? 0 : Number(whole) * 100 + Number(cents.padEnd(2, '0'));
  return minor > 0 ? minor : null;
}
export const fiatDecimal = (minor: number): string => `${Math.floor(minor / 100)}.${String(minor % 100).padStart(2, '0')}`;
/** What one dollar's worth may have cost in a fiat, with every fee, for a transfer to be taken for a purchase. It is no rate and is shown to nobody: it is wide, and leaves out dust and money that is clearly another's. */
const COST_OF_ONE: Readonly<Record<RampFiat, readonly [least: bigint, most: bigint]>> = { BRL: [250n, 2_500n] };
/** Whether `units` of a dollar stablecoin can be what `minor` of a fiat bought. */
export function plausible(fiat: string, minor: number, units: bigint, decimals: number): boolean {
  const range = Object.hasOwn(COST_OF_ONE, fiat) ? COST_OF_ONE[fiat as RampFiat] : null, paid = BigInt(minor) * 10n ** BigInt(decimals);
  return range !== null && units > 0n && paid >= range[0] * units && paid <= range[1] * units;
}
