// SPDX-License-Identifier: AGPL-3.0-only
// BUILD-FLOFI-PRIVY-UX-001 (restored from BUILD-FLOFI-AUTH-WALLETS-001): the local EVM codec equals the engine's byte for byte and the
// signed answer from Privy is accepted only as the exact approved nine fields with a well-formed signature.
import { describe, expect, it } from 'vitest';
import { erc4337, erc7710 } from '@defi-workflow-engine/reference-compiler';
import { evmWallet } from '../delegation/delegation.test-harness.ts';
import type { EvmTransaction } from '../wallet-app/protocol';
import { bytesToHex, hexToBytes, rlpDecode, rlpEncode, unsignedEip1559, verifySignedEip1559 } from './evm-signed-transaction';

const FROM = '0x' + '1'.repeat(40), TOKEN = '0x' + 'a'.repeat(40), SPENDER = '0x' + 'b'.repeat(40);
const word = (hex: string) => hex.replace(/^0x/, '').padStart(64, '0');
const tx = (patch: Partial<EvmTransaction> = {}): EvmTransaction => ({ from: FROM, to: TOKEN, value: '0x0', data: '0x', chainId: '0x2105', nonce: '0x7',
  gas: '0x5208', maxFeePerGas: '0x3b9aca00', maxPriorityFeePerGas: '0x0', ...patch });
const engine = (t: EvmTransaction): erc7710.Eip1559 => ({ chainId: BigInt(t.chainId), nonce: BigInt(t.nonce), maxPriorityFeePerGas: BigInt(t.maxPriorityFeePerGas),
  maxFeePerGas: BigInt(t.maxFeePerGas), gasLimit: BigInt(t.gas), to: t.to, value: BigInt(t.value), data: t.data });

describe('unsigned EIP-1559 envelope', () => {
  const cases: EvmTransaction[] = [
    tx(),
    tx({ chainId: '0x1', nonce: '0x0', value: '0xde0b6b3a7640000', maxPriorityFeePerGas: '0x77359400', maxFeePerGas: '0x174876e800', gas: '0x30d40' }),
    tx({ chainId: '0xa4b1', data: `0x095ea7b3${word(SPENDER)}${'f'.repeat(64)}` }),
    tx({ chainId: '0x1237', nonce: '0x7f', gas: '0x80', data: '0x' + 'ab'.repeat(300) }),
    tx({ nonce: '0xffffffffffffffff', value: '0x' + 'f'.repeat(64), data: '0x00' }),
  ];
  it.each(cases.map((value, i) => [i, value] as const))('case %i equals the engine’s unsignedEip1559', (_i, value) => {
    expect(bytesToHex(unsignedEip1559(value))).toBe(bytesToHex(erc7710.unsignedEip1559(engine(value))));
  });
  it('round-trips through the strict decoder and refuses non-canonical RLP', () => {
    const body = unsignedEip1559(cases[3]!).subarray(1);
    expect(bytesToHex(rlpEncode(rlpDecode(body)))).toBe(bytesToHex(body));
    expect(() => rlpDecode(hexToBytes('8105'))).toThrow('FLOFI_WALLET_TRANSACTION_INVALID'); // single byte below 0x80 wrapped
    expect(() => rlpDecode(hexToBytes('b80100'))).toThrow('FLOFI_WALLET_TRANSACTION_INVALID'); // long form for a short string
    expect(() => rlpDecode(hexToBytes('c0c0'))).toThrow('FLOFI_WALLET_TRANSACTION_INVALID'); // trailing bytes
    expect(() => rlpDecode(hexToBytes('83aabb'))).toThrow('FLOFI_WALLET_TRANSACTION_INVALID'); // truncated
    expect(() => rlpDecode(hexToBytes('c4c1820102'))).toThrow('FLOFI_WALLET_TRANSACTION_INVALID'); // an item running past its list's end
  });
});

describe('the provider’s signed answer', () => {
  const value = tx({ data: `0xa9059cbb${word(SPENDER)}${word('0x3e8')}` });
  const signed = (t: EvmTransaction, y: 0 | 1 = 1) => erc7710.signedEip1559(engine(t), y, 0x1234n, 0x5678n).raw;
  it('is accepted only as the same nine fields with a well-formed signature', () => {
    expect(verifySignedEip1559(value, signed(value).slice(2))).toBe(signed(value));
    expect(verifySignedEip1559(value, signed(value, 0))).toBe(signed(value, 0));
  });
  it('is discarded when any approved field changed', () => {
    for (const patch of [{ to: SPENDER }, { value: '0x1' }, { nonce: '0x8' }, { gas: '0x5209' }, { maxFeePerGas: '0x1' }, { chainId: '0x1' },
      { data: `0xa9059cbb${word(SPENDER)}${word('0x3e9')}` }] satisfies Partial<EvmTransaction>[])
      expect(() => verifySignedEip1559(value, signed({ ...value, ...patch }))).toThrow('FLOFI_WALLET_SIGNED_TRANSACTION_MISMATCH');
  });
  it('is discarded when it is not a well-formed signed type-2 transaction', () => {
    const unsigned = bytesToHex(unsignedEip1559(value));
    expect(() => verifySignedEip1559(value, unsigned)).toThrow('FLOFI_WALLET_SIGNED_TRANSACTION_MISMATCH');
    expect(() => verifySignedEip1559(value, '01' + unsigned.slice(2))).toThrow('FLOFI_WALLET_SIGNED_TRANSACTION_MISMATCH');
    const fields = rlpDecode(hexToBytes(signed(value)).subarray(1)) as Uint8Array[];
    const reencode = (items: readonly (Uint8Array | readonly never[])[]) => '02' + bytesToHex(rlpEncode(items));
    expect(() => verifySignedEip1559(value, reencode([...fields.slice(0, 9), Uint8Array.of(2), fields[10]!, fields[11]!]))).toThrow('MISMATCH');
    expect(() => verifySignedEip1559(value, reencode([...fields.slice(0, 10), new Uint8Array(0), fields[11]!]))).toThrow('MISMATCH');
    expect(() => verifySignedEip1559(value, reencode([...fields.slice(0, 11), new Uint8Array(33).fill(1)]))).toThrow('MISMATCH');
    expect(() => verifySignedEip1559(value, signed(value) + '00')).toThrow('MISMATCH');
  });
});

describe('MASTER-003 P02: a type-4 transaction that carries the owner’s authorization', () => {
  const sign = async (patch: { chainId?: number; nonce?: bigint; address?: string } = {}) => {
    const owner = await evmWallet(), from = owner.address.toLowerCase(), tuple = { chainId: 8453, address: erc4337.SIMPLE_7702_ACCOUNT_V0_8, nonce: 8n, ...patch };
    const authorization = erc4337.signedEip7702Authorization(tuple, await owner.signDigest(erc4337.eip7702AuthorizationHash(tuple)), from);
    const signature = '0x' + authorization.r.slice(2) + authorization.s.slice(2) + (authorization.yParity + 27).toString(16), approved = tx({ from, to: from, data: '0x34fcd5be00' });
    return { owner, authorization, plain: approved, approved: { ...approved, authorization: { contractAddress: tuple.address, nonce: '0x' + tuple.nonce.toString(16), signature } } satisfies EvmTransaction };
  };
  it('is accepted only as the approved fields and the approved authorization, as the engine encodes them', async () => {
    const { owner, authorization, approved, plain } = await sign(), { raw } = await owner.signTransaction({ ...engine(plain), authorization });
    expect(raw.startsWith('0x04')).toBe(true); expect(verifySignedEip1559(approved, raw)).toBe(raw);
    // A transaction without it, or one where it was not approved, is not the approved one.
    for (const [value, bytes] of [[approved, (await owner.signTransaction(engine(plain))).raw], [plain, raw], [{ ...approved, gas: '0x5209' }, raw], [{ ...approved, to: SPENDER }, raw]] as const)
      expect(() => verifySignedEip1559(value, bytes)).toThrow('FLOFI_WALLET_SIGNED_TRANSACTION_MISMATCH');
  });
  it('is discarded when the authorization names another contract, number or signature, is repeated or is missing', async () => {
    const { owner, authorization, approved, plain } = await sign(), { raw } = await owner.signTransaction({ ...engine(plain), authorization }), a = approved.authorization;
    for (const patch of [{ contractAddress: SPENDER }, { nonce: '0x9' }, { signature: a.signature.slice(0, -2) + (a.signature.endsWith('1b') ? '1c' : '1b') }, { signature: a.signature.slice(0, 10) + (a.signature[10] === 'a' ? 'b' : 'a') + a.signature.slice(11) }])
      expect(() => verifySignedEip1559({ ...approved, authorization: { ...a, ...patch } }, raw), JSON.stringify(patch).slice(0, 60)).toThrow('FLOFI_WALLET_SIGNED_TRANSACTION_MISMATCH');
    const items = rlpDecode(hexToBytes(raw).subarray(1)) as unknown as (Uint8Array | readonly unknown[])[], list = items[9] as readonly unknown[];
    for (const changed of [[...list, ...list], []]) expect(() => verifySignedEip1559(approved, '04' + bytesToHex(rlpEncode([...items.slice(0, 9), changed, ...items.slice(10)] as never)))).toThrow('MISMATCH');
  });
});
