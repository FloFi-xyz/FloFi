// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-INTEGRATED-FEE-UX-POLISH-001 (WS01): whether the simulated execution's own Review collects the FloFi platform fee. Client-safe and pure.
 * The fee is shown as charged ONLY when the reviewed transaction itself carries the fee leg (its amount, asset and treasury are then in the bytes the
 * wallet signs); never because of a global switch. A feeable Review without the leg is "not charged", with the reason it could not be collected.
 */
import { reviewedFeeLeg, type ReviewedFeeLeg } from '../platform-fee/integrated-leg.ts';

export type ReviewedPlatformFee = { readonly leg: ReviewedFeeLeg | null; readonly notCollected: string | null };
/** The simulated record of a source (every flow store keeps it as `record`), or null before a simulation. */
export function reviewedPlatformFee(source: { readonly state: unknown }): ReviewedPlatformFee | null {
  const state = source.state as { record?: unknown } | null, record = state && typeof state === 'object' ? state.record : null;
  if (!record || typeof record !== 'object') return null;
  const notCollected = (record as { platformFeeNotCollected?: unknown }).platformFeeNotCollected;
  return { leg: reviewedFeeLeg(record), notCollected: typeof notCollected === 'string' && /^[A-Z][A-Z0-9_]{2,80}$/.test(notCollected) ? notCollected : null };
}
/** Whether the current Review charges the fee (its transaction carries the leg). */
export const platformFeeCharged = (source: { readonly state: unknown }): boolean => Boolean(reviewedPlatformFee(source)?.leg);
