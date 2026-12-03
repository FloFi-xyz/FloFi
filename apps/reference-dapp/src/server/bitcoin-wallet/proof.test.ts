// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest';
import { verifyBitcoinWalletMessage } from './proof';

// The published UniSat signMessage example and its public key's native SegWit address.
const MESSAGE = 'abcdefghijk123456789';
const PUBKEY = '026887958bcc4cb6f8c04ea49260f0d10e312c41baf485252953b14724db552aac';
const ADDRESS = 'bc1q8h8s4zd9y0lkrx334aqnj4ykqs220ss735a3gh';
const SIGNATURE = 'G+LrYa7T5dUMDgQduAErw+i6ebK4GqTXYVWIDM+snYk7Yc6LdPitmaqM6j+iJOeID1CsMXOJFpVopvPiHBdulkE=';

describe('Bitcoin P2WPKH ownership proof', () => {
  it('accepts the published UniSat compact signature with its legacy recovery header', () => {
    expect(verifyBitcoinWalletMessage(ADDRESS, PUBKEY, MESSAGE, SIGNATURE)).toBe(true);
    expect(verifyBitcoinWalletMessage(ADDRESS.toUpperCase(), PUBKEY.toUpperCase(), MESSAGE, SIGNATURE)).toBe(true);
  });

  it('uses the UTF-8 byte length at the CompactSize boundary', () => {
    const message = '日'.repeat(84) + 'x';
    const address = 'bc1qs929p6rk2se99m6fk9g68vurtwph0na358kx8u';
    const publicKey = '03060fe97af8fb3c3632bf06494edb7ad0615d61f21ee7500e2291b59eaecef0a3';
    const signature = 'H9cf2uWEcKbCCqbBAqcV8uqxCRUpMlhgpVD60Z63jUm4jaXLCKlmd/b83l52BVK09gI6iL+CfHJeIYCPxG9/ELc=';
    expect(verifyBitcoinWalletMessage(address, publicKey, message, signature)).toBe(true);
    expect(verifyBitcoinWalletMessage(address, publicKey, message.slice(0, -1), signature)).toBe(false);
  });

  it('binds the signature to the exact message and the key to the claimed address', () => {
    expect(verifyBitcoinWalletMessage(ADDRESS, PUBKEY, `${MESSAGE} `, SIGNATURE)).toBe(false);
    expect(verifyBitcoinWalletMessage(ADDRESS, `03${PUBKEY.slice(2)}`, MESSAGE, SIGNATURE)).toBe(false);
    expect(verifyBitcoinWalletMessage('bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4', PUBKEY, MESSAGE, SIGNATURE)).toBe(false);
    expect(verifyBitcoinWalletMessage('1BitcoinEaterAddressDontSendf59kuE', PUBKEY, MESSAGE, SIGNATURE)).toBe(false);
  });

  it('refuses oversized or empty messages and malformed address, public key and signature inputs', () => {
    const invalidHeader = Buffer.from(SIGNATURE, 'base64');
    invalidHeader[0] = 43;
    const invalidSignature = Buffer.from(SIGNATURE, 'base64');
    invalidSignature[64] = invalidSignature[64]! ^ 1;
    for (const signature of [undefined, SIGNATURE.slice(0, -1), `${SIGNATURE}\n`, 'A'.repeat(87) + '=', invalidHeader.toString('base64'), invalidSignature.toString('base64')]) {
      expect(verifyBitcoinWalletMessage(ADDRESS, PUBKEY, MESSAGE, signature)).toBe(false);
    }
    expect(verifyBitcoinWalletMessage(null, PUBKEY, MESSAGE, SIGNATURE)).toBe(false);
    expect(verifyBitcoinWalletMessage(ADDRESS, '04' + PUBKEY.slice(2), MESSAGE, SIGNATURE)).toBe(false);
    expect(verifyBitcoinWalletMessage(ADDRESS, PUBKEY, '', SIGNATURE)).toBe(false);
    expect(verifyBitcoinWalletMessage(ADDRESS, PUBKEY, 'é'.repeat(513), SIGNATURE)).toBe(false);
  });
});
