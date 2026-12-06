// SPDX-License-Identifier: AGPL-3.0-only
// Final review (CHANNELS-1): a kept conversation stays sealed until its owner deletes it, under the channel seal (AES-256-GCM, `iv ‖ tag ‖ ciphertext`,
// bound to its row) and the conversation key (HKDF-SHA256 of FLOFI_CONVERSATION_SECRET). Channel state lives minutes, so a change to either made for
// it would pass every channel suite while leaving every kept conversation unreadable (the store reads such a value as absent). A value sealed by an
// earlier release is pinned here: it must still open, under the same key, in the same layout.
import { describe, expect, it } from 'vitest';
import { conversationSealKey } from './conversation-store';
import { open, seal, sealContext } from '../channels/core/crypto';

// Test only: a fixed passphrase (never a FloFi secret) and a title sealed with it once, by the layout below.
const PHRASE = 'flofi conversation seal vector, test only';
const KEPT = 'pPaFnVpFBTpYFMbOEWQ65Tg1SqpDWADu23s4vRpechToZzEs8LBZSGAONZ1PyA==';
const ROW = sealContext('tenant-test', 'flofi_account_conversations', 'cnv_aaaaaaaaaaaaaaaaaaaaaaaaaa', 'title_sealed');

describe('kept conversations stay readable (final review CHANNELS-1)', () => {
  const key = conversationSealKey({ FLOFI_CONVERSATION_SECRET: PHRASE })!;
  it('opens a title sealed by an earlier release, and only for its own row', () => {
    expect(open(key, Buffer.from(KEPT, 'base64'), ROW)).toBe('Swap 1 USDC to ETH');
    expect(open(key, Buffer.from(KEPT, 'base64'), sealContext('tenant-test', 'flofi_account_conversations', 'cnv_bbbbbbbbbbbbbbbbbbbbbbbbbb', 'title_sealed'))).toBeNull();
  });
  it('seals in the same layout: a 12-byte IV, a 16-byte tag, then a ciphertext as long as the text', () => {
    const sealed = seal(key, 'abc', ROW);
    expect(sealed.length).toBe(12 + 16 + 3);
    expect(open(key, sealed, ROW)).toBe('abc');
  });
});
