// SPDX-License-Identifier: AGPL-3.0-only
import { expect, it } from 'vitest';
import { teamExclusions } from './users.ts';

it('requires explicit complete lists and only case-folds EVM addresses', () => {
  const account = 'acct_' + 'b'.repeat(32), evm = '0x' + 'Ab'.repeat(20), solana = 'Sm'.repeat(20);
  const env = { FLOFI_ANALYTICS_TEAM_ACCOUNT_IDS: account, FLOFI_ANALYTICS_TEAM_WALLETS: evm + ', ' + solana };
  expect(teamExclusions({})).toBeNull();
  expect(teamExclusions({ FLOFI_ANALYTICS_TEAM_ACCOUNT_IDS: account })).toBeNull();
  expect(teamExclusions({ ...env, FLOFI_ANALYTICS_TEAM_WALLETS: evm + ',' })).toBeNull();
  expect(teamExclusions({ ...env, FLOFI_ANALYTICS_TEAM_ACCOUNT_IDS: 'invalid' })).toBeNull();
  expect(teamExclusions(env)).toEqual({ accounts: [account], addresses: [evm.toLowerCase(), solana] });
});
