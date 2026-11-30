// SPDX-License-Identifier: AGPL-3.0-only
/** BUILD-FLOFI-INTEGRATED-FEE-UX-POLISH-001: whether the current Review charges the FloFi fee, and why not (pure). */
import { describe, expect, it } from 'vitest';
import { platformFeeCharged, platformFeeNotChargedReason, reviewedPlatformFee } from './platform-fee-review';
import { portugueseIntegratedFee } from '../i18n/pt-integrated-fee';

const LEG = { policyId: 'flofi-platform-fee/v3-80bps-integrated', treasury: '0x52908400098527886e0f7030069857d2e4169ee7', amount: '8000' };

describe('the Review\'s FloFi fee', () => {
  it('is charged only when the reviewed transaction carries the leg: flow records (`record`) and EVM catalog swap runs (`run.quote`)', () => {
    expect(platformFeeCharged({ state: { record: { review: { platformFee: LEG } } } })).toBe(true);
    expect(platformFeeCharged({ state: { run: { quote: { platformFee: LEG } } } })).toBe(true);
    expect(platformFeeCharged({ state: { run: { quote: {} }, record: null } })).toBe(false);
    expect(platformFeeCharged({ state: null })).toBe(false);
    expect(reviewedPlatformFee({ state: { run: { quote: {}, platformFeeNotCollected: 'PLATFORM_FEE_ROUTER_NOT_VERIFIED' } } }))
      .toEqual({ leg: null, notCollected: 'PLATFORM_FEE_ROUTER_NOT_VERIFIED' });
  });
  it('a feeable Review that is not charged says why, in English and Portuguese; nothing is said without a stored code', () => {
    const codes = ['PLATFORM_FEE_NOT_ONE_TRANSACTION', 'PLATFORM_FEE_BRIDGE_NOT_INTEGRATED', 'PLATFORM_FEE_CONVERSION_NOT_COLLECTED', 'PLATFORM_FEE_GAS_MODE_UNSUPPORTED',
      'PLATFORM_FEE_TRANSACTION_TOO_LARGE', 'PLATFORM_FEE_ROUTER_NOT_VERIFIED', 'PLATFORM_FEE_TREASURY_ACCOUNT_UNAVAILABLE'];
    for (const code of codes) {
      const reason = platformFeeNotChargedReason(code);
      expect(reason).toMatch(/^[a-z]/);
      expect(portugueseIntegratedFee[reason!]).toMatch(/\S/);
    }
    expect(platformFeeNotChargedReason('PLATFORM_FEE_BRIDGE_NOT_INTEGRATED')).toBe('bridges are not included');
    expect(platformFeeNotChargedReason(null)).toBeNull();
  });
});
