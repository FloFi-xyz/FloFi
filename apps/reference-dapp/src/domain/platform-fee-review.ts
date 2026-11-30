// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-INTEGRATED-FEE-UX-POLISH-001 (WS01): whether the simulated execution's own Review collects the FloFi platform fee. Client-safe and pure.
 * The fee is shown as charged ONLY when the reviewed transaction itself carries the fee leg (its amount, asset and treasury are then in the bytes the
 * wallet signs); never because of a global switch. A feeable Review without the leg is "not charged", with the reason it could not be collected.
 */
import { reviewedFeeLeg, type ReviewedFeeLeg } from '../platform-fee/integrated-leg.ts';

export type ReviewedPlatformFee = { readonly leg: ReviewedFeeLeg | null; readonly notCollected: string | null };
/**
 * The simulated record of a source, or null before a simulation: the flow stores keep it as `record`; the EVM catalog swap store keeps its run as
 * `run` (the leg on `run.quote.platformFee`).
 */
export function reviewedPlatformFee(source: { readonly state: unknown }): ReviewedPlatformFee | null {
  const state = source.state as { record?: unknown; run?: unknown } | null;
  const record = state && typeof state === 'object' ? state.record ?? state.run ?? null : null;
  if (!record || typeof record !== 'object') return null;
  const notCollected = (record as { platformFeeNotCollected?: unknown }).platformFeeNotCollected;
  return { leg: reviewedFeeLeg(record), notCollected: typeof notCollected === 'string' && /^[A-Z][A-Z0-9_]{2,80}$/.test(notCollected) ? notCollected : null };
}
/**
 * Why a feeable Review is not charged, in words (EN source; PT in `i18n/pt-integrated-fee.ts`), from the closed code the server stored. Null when
 * nothing was stored (collection not active, nothing feeable).
 */
export function platformFeeNotChargedReason(code: string | null | undefined): string | null {
  if (!code) return null;
  switch (code) {
    case 'PLATFORM_FEE_NOT_ONE_TRANSACTION': return 'it is not one transaction';
    case 'PLATFORM_FEE_BRIDGE_NOT_INTEGRATED': return 'bridges are not included';
    case 'PLATFORM_FEE_CONVERSION_NOT_COLLECTED': return 'wrapping and unwrapping are not included';
    case 'PLATFORM_FEE_GAS_MODE_UNSUPPORTED': return 'not available with this way of paying the network fee';
    case 'PLATFORM_FEE_TRANSACTION_TOO_LARGE': return 'the transaction has no room for it';
    case 'PLATFORM_FEE_ROUTER_NOT_VERIFIED': case 'PLATFORM_FEE_NETWORK_NOT_COLLECTABLE': return 'not available on this network';
    default: return 'not available for this operation';
  }
}
/** Whether the current Review charges the fee (its transaction carries the leg). */
export const platformFeeCharged = (source: { readonly state: unknown }): boolean => Boolean(reviewedPlatformFee(source)?.leg);
