// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-EXECUTION-RECONCILIATION-002: production reverted three swaps ("Transaction too old") that landed 45, 55 and 58 seconds after their
 * on-chain deadline, which was their Review's expiry. The deadline now leaves the transaction already handed to the wallet a bounded window.
 */
import { describe, expect, it } from 'vitest';
import { onchainSwapDeadline, SWAP_ONCHAIN_DEADLINE_GRACE_SECONDS } from './public-testnet-service';

describe('swap on-chain deadline', () => {
  const expiresAt = '2026-12-03T13:07:16.000Z', expirySeconds = Date.parse(expiresAt) / 1000;
  it('is the Review expiry plus a bounded execution margin', () => {
    expect(onchainSwapDeadline(expiresAt)).toBe(expirySeconds + SWAP_ONCHAIN_DEADLINE_GRACE_SECONDS);
    expect(SWAP_ONCHAIN_DEADLINE_GRACE_SECONDS).toBeGreaterThanOrEqual(5 * 60);
    expect(SWAP_ONCHAIN_DEADLINE_GRACE_SECONDS).toBeLessThanOrEqual(30 * 60);
  });
  it('covers the inclusion delays that reverted production swaps (prepared with the minimum signing margin left)', () => {
    // A request is prepared while at least 15 s of the Review remain; inclusion came 45–58 s after that expiry.
    for (const lateBySeconds of [45, 55, 58]) expect(expirySeconds + lateBySeconds).toBeLessThan(onchainSwapDeadline(expiresAt));
  });
  it('is deterministic: the Review, the owner preflight and the prepared transaction derive the same deadline', () => {
    expect(onchainSwapDeadline(expiresAt)).toBe(onchainSwapDeadline(new Date(Date.parse(expiresAt)).toISOString()));
    expect(onchainSwapDeadline('2026-12-03T13:07:16.999Z')).toBe(onchainSwapDeadline(expiresAt));
  });
});
