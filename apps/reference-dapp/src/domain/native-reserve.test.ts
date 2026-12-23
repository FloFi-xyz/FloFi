// SPDX-License-Identifier: AGPL-3.0-only
import { expect, it } from 'vitest';
import * as shortcuts from './amount-shortcuts';
import { NATIVE_FEE_RESERVE, nativeReserveOf } from './native-reserve';

it('keeps one table of native reserves for the amount shortcuts and for what a Guardian calls free', () => {
  expect(shortcuts.NATIVE_FEE_RESERVE).toBe(NATIVE_FEE_RESERVE);
  expect(['ethereum', 'base', 'arbitrum-one', 'robinhood', 'solana'].map(nativeReserveOf)).toEqual([10_000_000_000_000_000n, 500_000_000_000_000n, 500_000_000_000_000n, 500_000_000_000_000n, 10_000_000n]);
  // No stated reserve is not a reserve of zero.
  expect([nativeReserveOf('bitcoin'), nativeReserveOf('nowhere')]).toEqual([null, null]);
});
