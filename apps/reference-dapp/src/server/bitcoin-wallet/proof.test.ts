// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest';
import { fixtureBitcoinSigner } from '../../test-utils/bitcoin-chain-fixture';
import { provenBitcoinOwner, verifyBitcoinWalletMessage } from './proof';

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

describe('BIP-322 and the other payment scripts (BUILD-BITCOIN-WALLET-005)', () => {
  // The published BIP-322 vectors: one key, its Native SegWit address and its Taproot address.
  const PUBKEY_322 = '02c7f12003196442943d8588e01aee840423cc54fc1521526a3b85c2b0cbd58872', SEGWIT = 'bc1q9vza2e8x573nczrlzms0wvx3gsqjx7vavgkx0l';
  const TAPROOT = 'bc1ppv609nr0vr25u07u95waq5lucwfm6tde4nydujnu8npg4q75mr5sxq8lt3';
  const HELLO = 'AkcwRAIgZRfIY3p7/DoVTty6YZbWS71bc5Vct9p9Fia83eRmw2QCICK/ENGfwLtptFluMGs2KsqoNSk89pO7F29zJLUx9a/sASECx/EgAxlkQpQ9hYjgGu6EBCPMVPwVIVJqO4XCsMvViHI=';
  const HELLO_TAPROOT = 'AUHd69PrJQEv+oKTfZ8l+WROBHuy9HKrbFCJu7U1iK2iiEy1vMU5EfMtjc+VSHM7aU0SDbak5IUZRVno2P5mjSafAQ==';

  it('accepts the published signatures and binds them to their message, address and key', () => {
    expect(verifyBitcoinWalletMessage(SEGWIT, PUBKEY_322, 'Hello World', HELLO)).toBe(true);
    expect(provenBitcoinOwner(TAPROOT, PUBKEY_322, 'Hello World', HELLO_TAPROOT)).toMatchObject({ kind: 'P2TR', publicKey: PUBKEY_322.slice(2) });
    expect(verifyBitcoinWalletMessage(TAPROOT, PUBKEY_322.slice(2), 'Hello World', HELLO_TAPROOT)).toBe(true);
    for (const [address, message, signature] of [[SEGWIT, 'Hello World!', HELLO], [TAPROOT, 'Hello world', HELLO_TAPROOT], [SEGWIT, 'Hello World', HELLO_TAPROOT], [TAPROOT, 'Hello World', HELLO]] as const)
      expect(verifyBitcoinWalletMessage(address, PUBKEY_322, message, signature)).toBe(false);
    const bytes = Buffer.from(HELLO, 'base64');
    for (const broken of [bytes.subarray(0, -1), Buffer.concat([bytes, Buffer.of(0)]), Buffer.concat([Buffer.of(3), bytes.subarray(1)]), Buffer.alloc(0), Buffer.of(0)])
      expect(verifyBitcoinWalletMessage(SEGWIT, PUBKEY_322, 'Hello World', broken.toString('base64'))).toBe(false);
  });
  it('proves a 3… and a bc1p… address with the compact message of the key behind them, and with no other key', () => {
    for (const kind of ['P2SH_P2WPKH', 'P2TR'] as const) {
      const signer = fixtureBitcoinSigner(kind), other = fixtureBitcoinSigner(kind);
      expect(provenBitcoinOwner(signer.owner, signer.publicKey, 'prove', signer.signMessage('prove'))).toMatchObject({ kind, address: signer.owner });
      expect(verifyBitcoinWalletMessage(signer.owner, other.publicKey, 'prove', other.signMessage('prove'))).toBe(false);
      expect(verifyBitcoinWalletMessage(signer.owner, signer.publicKey, 'prove', other.signMessage('prove'))).toBe(false);
    }
  });
  it('refuses an address whose script the key does not rebuild: multisig behind 3…, a Taproot script tree, P2WSH and P2PKH', () => {
    const { publicKey, signMessage } = fixtureBitcoinSigner();
    for (const address of ['3J98t1WpEZ73CNmQviecrnyiWrnqRhWNLy', 'bc1p5d7rjq7g6rdk2yhzks9smlaqtedr4dekq08ge8ztwac72sfr9rusxg3297', 'bc1qrp33g0q5c5txsp9arysrx4k6zdkfs4nce4xj0gdcccefvpysxf3qccfmv3', '1BvBMSEYstWetqTFn5Au4m4GFg7xJaNVN2'])
      expect(verifyBitcoinWalletMessage(address, publicKey, 'prove', signMessage('prove'))).toBe(false);
  });
});
