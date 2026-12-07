// SPDX-License-Identifier: AGPL-3.0-only
// Final review (CHANNELS-1, DP-5): a kept conversation stays sealed until its owner deletes it, under the channel seal (AES-256-GCM, `iv ‖ tag ‖
// ciphertext`), the conversation key (HKDF-SHA256 of FLOFI_CONVERSATION_SECRET) and the store's own binding of each sealed column (tenant, table,
// account and conversation, a message's place, column: `conversationSeals`). Channel state lives minutes, so a change to any of these made for it
// would pass every channel suite while leaving every kept conversation unreadable (the store reads such a value as absent). Values sealed once,
// with the binding as it is, are pinned here: they must still open, under the same key, for the same row only.
import { describe, expect, it } from 'vitest';
import { conversationSealKey, conversationSeals } from './conversation-store';
import { open, seal } from '../channels/core/crypto';

// Test only: a fixed passphrase (never a FloFi secret), and a title and a message sealed with it once, under the store's bindings below.
const PHRASE = 'flofi conversation seal vector, test only';
const ID = 'cnv_aaaaaaaaaaaaaaaaaaaaaaaaaa', OTHER = 'cnv_bbbbbbbbbbbbbbbbbbbbbbbbbb';
const KEPT_TITLE = '1CO0cMs9/kCzRPSiz2tkNN4vaivo0c180JnBzUn7dRCuyiVzUnMXTjf/2Ovksw==';
const KEPT_MESSAGE = 'tsjAZEZXhc6KfLYXUd3KrHTxvEpOhWsEeH3HorjKOmmRrQ9K09RBLVdsrQCdel7EYIbVIaoc4D+zFrzjJgUT7LFBlpLiUw==';

describe('kept conversations stay readable (final review CHANNELS-1, DP-5)', () => {
  const key = conversationSealKey({ FLOFI_CONVERSATION_SECRET: PHRASE })!;
  it('opens a title and a message sealed by an earlier release, each only for its own row and column', () => {
    expect(open(key, Buffer.from(KEPT_TITLE, 'base64'), conversationSeals.title('tenant-test', 'acct_test', ID))).toBe('Swap 1 USDC to ETH');
    expect(JSON.parse(open(key, Buffer.from(KEPT_MESSAGE, 'base64'), conversationSeals.message('tenant-test', 'acct_test', ID, 1))!))
      .toEqual({ role: 'you', text: 'Swap 1 USDC to ETH' });
    // Another conversation, account, column or place: it does not open.
    expect(open(key, Buffer.from(KEPT_TITLE, 'base64'), conversationSeals.title('tenant-test', 'acct_test', OTHER))).toBeNull();
    expect(open(key, Buffer.from(KEPT_TITLE, 'base64'), conversationSeals.title('tenant-test', 'acct_other', ID))).toBeNull();
    expect(open(key, Buffer.from(KEPT_TITLE, 'base64'), conversationSeals.state('tenant-test', 'acct_test', ID))).toBeNull();
    expect(open(key, Buffer.from(KEPT_MESSAGE, 'base64'), conversationSeals.message('tenant-test', 'acct_test', ID, 2))).toBeNull();
  });
  it('seals in the same layout: a 12-byte IV, a 16-byte tag, then a ciphertext as long as the text', () => {
    const row = conversationSeals.state('tenant-test', 'acct_test', ID), sealed = seal(key, 'abc', row);
    expect(sealed.length).toBe(12 + 16 + 3);
    expect(open(key, sealed, row)).toBe('abc');
  });
});
