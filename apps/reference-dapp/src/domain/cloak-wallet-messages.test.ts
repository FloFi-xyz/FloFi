// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest';
import * as sdk from '@cloak.dev/sdk';
import { CLOAK_ACCOUNT_MESSAGE_TEXT, isCloakRelayAuthMessage, isCloakWalletMessage } from './cloak-wallet-messages';

describe('BUILD-PRIVACY-008 P06 FloFi Wallet Cloak messages', () => {
  const now = Math.floor(Date.now() / 1000), owner = 'EZcZ7mFpYvAo2dN3cZ5x8Kq1R4u9T6wB2hJ5sL8yP3n';
  const text = (path: string) => new TextDecoder().decode(sdk.buildRelayAuthPreimage(path, sdk.CLOAK_PROGRAM_ID, { retry_request_id: 'r' }, sdk.toAddress(owner)).message);

  it('pins exactly the SDK account message and program', () => {
    expect(CLOAK_ACCOUNT_MESSAGE_TEXT).toBe(sdk.CLOAK_ACCOUNT_MESSAGE);
    expect(isCloakWalletMessage(sdk.CLOAK_ACCOUNT_MESSAGE)).toBe(true);
    expect(isCloakWalletMessage(sdk.CLOAK_ACCOUNT_MESSAGE + ' ')).toBe(false);
  });

  it('accepts only current private-spend relay requests for Cloak', () => {
    for (const path of ['/transact', '/transact_swap']) expect(isCloakRelayAuthMessage(text(path), now)).toBe(true);
    const lines = text('/transact').split('\n');
    const variant = (index: number, value: string) => lines.map((line, i) => i === index ? value : line).join('\n');
    for (const bad of [variant(1, '/viewing-key/register'), variant(2, '11111111111111111111111111111111'), variant(4, String(now - 600)),
      variant(4, String(now + 600)), variant(5, 'z'.repeat(64)), variant(0, 'SIGN_IN'), lines.join('\n') + '\nextra'])
      expect(isCloakRelayAuthMessage(bad, now)).toBe(false);
    expect(isCloakWalletMessage('Sign in to FloFi')).toBe(false);
  });
});
