// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest';
import { base58Decode, createMockedSolanaWallet, fromBase64, parseTransaction, serializeSignedTransaction, toBase64, verifyEd25519, compileMessageV0, serializeMessageV0 } from '@defi-workflow-engine/reference-compiler';
import { createOneUseSigner, createPositionMintSigner, signOrcaLiquidityTransaction, signWithMessageAccount } from './position-mint-signer';
import type { SolanaSession, StandardWallet } from './solana-wallet';
import { registeredSolanaSession } from '../test-utils/registered-solana-session';

const message = Uint8Array.from([0x80, 2, 0, 0, ...new Array<number>(40).fill(7)]);
function session(sign: (unsigned: string) => string): SolanaSession {
  const account = { address: 'owner', chains: ['solana:devnet'], features: ['solana:signTransaction'] };
  const wallet: StandardWallet = { name: 'Mock', chains: ['solana:devnet'], accounts: [account], features: { 'standard:connect': {}, 'solana:signTransaction': {
    signTransaction: async ({ transaction }: { transaction: Uint8Array }) => [{ signedTransaction: fromBase64(sign(toBase64(transaction)), 4096) }] } } };
  return registeredSolanaSession({ wallet, account, chain: 'solana:devnet' });
}
describe('client-side position-mint key (non-extractable WebCrypto Ed25519)', () => {
  it('cannot be exported, signs exactly once, and its public key is the mint address', async () => {
    const key = await createPositionMintSigner();
    expect(base58Decode(key.address)).toHaveLength(32);
    const signature = await key.sign(message);
    expect(verifyEd25519(signature, message, key.address)).toBe(true);
    await expect(key.sign(message)).rejects.toThrow('ORCA_LIQUIDITY_POSITION_KEY_ALREADY_USED');
    const pair = await crypto.subtle.generateKey({ name: 'Ed25519' }, false, ['sign', 'verify']) as CryptoKeyPair;
    await expect(crypto.subtle.exportKey('pkcs8', pair.privateKey)).rejects.toThrow();
  });
  it('lets the wallet sign first and adds the mint signature only to the byte-identical reviewed message', async () => {
    const wallet = createMockedSolanaWallet(), key = await createPositionMintSigner();
    const unsigned = toBase64(serializeSignedTransaction([null, null], message));
    const signed = await signOrcaLiquidityTransaction(session(wallet.sign), unsigned, toBase64(message), [wallet.owner, key.address], key);
    const parsed = parseTransaction(fromBase64(signed, 4096));
    expect(verifyEd25519(parsed.signatures[0]!, message, wallet.owner)).toBe(true);
    expect(verifyEd25519(parsed.signatures[1]!, message, key.address)).toBe(true);
  });
  it('fails closed before the mint key signs if the wallet returns different bytes', async () => {
    const wallet = createMockedSolanaWallet(), key = await createPositionMintSigner();
    const unsigned = toBase64(serializeSignedTransaction([null, null], message));
    const changing = session(u => { const b = fromBase64(u, 4096); b[b.length - 1] = 9; return wallet.sign(toBase64(b)); });
    await expect(signOrcaLiquidityTransaction(changing, unsigned, toBase64(message), [wallet.owner, key.address], key)).rejects.toThrow('ORCA_LIQUIDITY_TRANSACTION_CHANGED');
    // The key was never used, so a mismatch never produced a position-mint signature.
    expect(verifyEd25519(await key.sign(message), message, key.address)).toBe(true);
    await expect(signOrcaLiquidityTransaction(session(wallet.sign), unsigned, toBase64(message), [wallet.owner, key.address], null)).rejects.toThrow('ORCA_LIQUIDITY_POSITION_KEY_UNAVAILABLE');
  });
  it('KAN-164: a Mayan deposit reaches the wallet unsigned; the message account signs only the reviewed message, after it', async () => {
    const wallet = createMockedSolanaWallet(), key = await createOneUseSigner('UNIVERSAL_MESSAGE'), unsigned = toBase64(serializeSignedTransaction([null, null], message)), seen: string[] = [];
    const changing = session(u => { const b = fromBase64(u, 4096); b[b.length - 1] = 9; return wallet.sign(toBase64(b)); });
    const refused = parseTransaction(fromBase64(await signWithMessageAccount(changing, unsigned, toBase64(message), key), 4096));
    expect(refused.signatures[1]!.every(byte => byte === 0)).toBe(true);
    const signed = parseTransaction(fromBase64(await signWithMessageAccount(session(u => { seen.push(u); return wallet.sign(u); }), unsigned, toBase64(message), key), 4096));
    expect(seen).toEqual([unsigned]);
    expect([verifyEd25519(signed.signatures[0]!, message, wallet.owner), verifyEd25519(signed.signatures[1]!, message, key.address)]).toEqual([true, true]);
    await expect(key.sign(message)).rejects.toThrow('UNIVERSAL_MESSAGE_KEY_ALREADY_USED');
  });
  it('KAN-158: the message account also signs what Phantom returned with its checks around the deposit and a fee under the Review\'s maximum, and nothing past it', async () => {
    const wallet = createMockedSolanaWallet(), budget = 'ComputeBudget111111111111111111111111111111', limit = (units: number) => ({ programId: budget, accounts: [], data: Uint8Array.from([2, ...new Uint8Array(new Uint32Array([units]).buffer)]) });
    const price = { programId: budget, accounts: [], data: Uint8Array.from([3, 0x50, 0xc3, 0, 0, 0, 0, 0, 0]) }, check = { programId: 'L2TExMFKdjpN9kozasaurPirfHy9P8sbXoAN1qA3S95', accounts: [{ pubkey: wallet.owner, isSigner: false, isWritable: false }], data: Uint8Array.from([5, 4, 0, 1, 0, 0, 0, 0, 0, 0, 0, 4]) };
    for (const [units, fee, signs] of [[42_000, { maximumFeeLamports: '40000', baseFeeLamports: '5000' }, true], [600_001, { maximumFeeLamports: '40000', baseFeeLamports: '5000' }, false], [42_000, null, false]] as const) {
      const key = await createOneUseSigner('UNIVERSAL_MESSAGE'), deposit = { programId: '11111111111111111111111111111111', accounts: [{ pubkey: wallet.owner, isSigner: true, isWritable: true }, { pubkey: key.address, isSigner: true, isWritable: true }], data: Uint8Array.from([2, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0]) };
      const compiled = (list: Parameters<typeof compileMessageV0>[1]) => serializeMessageV0(compileMessageV0(wallet.owner, list, '11111111111111111111111111111112', {})), reviewed = compiled([limit(30_000), price, deposit]), returned = compiled([limit(units), price, check, deposit, check]);
      const empty = (bytes: Uint8Array) => toBase64(serializeSignedTransaction([null, null], bytes)), { signatures } = parseTransaction(fromBase64(await signWithMessageAccount(session(() => wallet.sign(empty(returned))), empty(reviewed), toBase64(reviewed), key, undefined, fee), 4096));
      expect(verifyEd25519(signatures[0]!, returned, wallet.owner)).toBe(true); expect(signatures[1]!.some(byte => byte !== 0), String(units)).toBe(signs);
      if (signs) expect(verifyEd25519(signatures[1]!, returned, key.address)).toBe(true);
    }
  });
});
