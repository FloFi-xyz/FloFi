// SPDX-License-Identifier: AGPL-3.0-only
import { expect, it } from 'vitest';
import { parseMessageV0, fromBase64, parseTransaction, publicKeyBytes, serializeSignedTransaction,
  supplyTopic, toBase64 } from '@defi-workflow-engine/reference-compiler';
import { solanaTestWallet } from './universal.test-harness.ts';
import { mayanDirectMessage, mayanDirectFloor, mayanWalletHandoff, verifyMayanBaseSettlement, verifyMayanSourceDebit, verifyMayanWalletReturn } from './mayan-cctp.ts';

it('binds both signatures to the same reviewed bytes and only the message account to the auxiliary slot', async () => {
  const owner = solanaTestWallet(), auxiliary = solanaTestWallet();
  const intent = { owner: owner.publicKey, messageAccount: auxiliary.publicKey, blockhash: solanaTestWallet().publicKey,
    recipient: '0x' + 'ab'.repeat(20), randomKey: 123, amount: 500000n, minimum: 492163n, redeemFee: 2743n, maxFee: 0n };
  const message = mayanDirectMessage(intent);
  const review = { ...intent, message: toBase64(message) };
  const transaction = (first: Uint8Array | null, second: Uint8Array | null) => toBase64(serializeSignedTransaction([first, second], message));
  const sign = (wallet: typeof owner) => parseTransaction(fromBase64(wallet.sign(transaction(null, null)))).signatures[0]!;
  const a = sign(owner), b = sign(auxiliary), partial = transaction(null, b);
  expect(mayanWalletHandoff(review, partial)).toBe(partial);
  expect(verifyMayanWalletReturn(review, partial, transaction(a, b)).transaction).toBe(transaction(a, b));
  const keys = parseMessageV0(message).staticKeys;
  const signed = transaction(a, b);
  const balances = (amount: string) => [{ accountIndex: 2, owner: intent.owner, mint: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', uiTokenAmount: { amount } }];
  const meta = { err: null, fee: 10000, preBalances: keys.map(() => 0), postBalances: keys.map((_, i) => i === 1 ? 1774800 : 0),
    preTokenBalances: balances('500000'), postTokenBalances: balances('0') };
  const rpc = async () => ({ slot: 123, transaction: [signed, 'base64'], meta });
  expect(await verifyMayanSourceDebit(rpc, review, partial, signed)).toMatchObject({ amount: 500000n, slot: 123 });
  meta.postTokenBalances = balances('1');
  await expect(verifyMayanSourceDebit(rpc, review, partial, signed)).rejects.toThrow('MAYAN_SOURCE_DEBIT_INVALID');
  for (const invalid of [transaction(null, null), transaction(null, a), transaction(a, b)])
    expect(() => mayanWalletHandoff(review, invalid)).toThrow('MAYAN_MESSAGE_SIGNATURE_INVALID');
  for (const invalid of [transaction(b, a), transaction(a, null), transaction(b, b)])
    expect(() => verifyMayanWalletReturn(review, partial, invalid)).toThrow('MAYAN_WALLET_SIGNATURE_INVALID');
  for (const patch of [{ amount: 500001n }, { redeemFee: 2744n }, { randomKey: 124 }, { recipient: '0x' + 'cd'.repeat(20) }])
    expect(() => mayanWalletHandoff({ ...review, ...patch }, partial)).toThrow('MAYAN_MESSAGE_ACCOUNT_INVALID');
  expect(() => mayanDirectMessage({ ...intent, messageAccount: '11111111111111111111111111111111' })).toThrow();
  expect(() => mayanDirectMessage({ ...intent, minimum: 492286n })).toThrow();
});

it('bounds redeem by the contract fee cap without imposing a size threshold', () => {
  expect(mayanDirectFloor(500000n, 0n, 2743n)).toBe(492285n);
  expect(mayanDirectFloor(2n, 0n, 1n)).toBe(1n);
  expect(() => mayanDirectFloor(5n, 2n, 3n)).toThrow();
});

it.each([false, true])('requires finalized Base mint, nonce, burn body and recipient payment (refund %s)', async refund => {
  const mayan = '0xc1062b7c5dc8e4b1df9f200fe360cdc0ed6e7741', usdc = '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913';
  const word = (n: number) => n.toString(16).padStart(64, '0'), addr = (a: string) => '0x' + a.slice(2).padStart(64, '0');
  const key = (s: string) => Buffer.from(publicKeyBytes(s)).toString('hex');
  const recipient = '0x' + 'ab'.repeat(20), nonce = '0x' + word(42), messageSender = solanaTestWallet().publicKey;
  const hook = '0x' + (refund ? '03' : '01') + addr(recipient).slice(2) + (refund ? '00'.repeat(56) + '0000000000000005' + '00'.repeat(41) : '00'.repeat(81));
  const burn = { amount: 1000n, minimum: 990n, maxFee: 0n, messageSender, recipient, hook, nonce };
  const body = '00000001' + key('EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v') + addr(mayan).slice(2) + word(1000) +
    key(messageSender) + word(0) + word(0) + word(0) + hook.slice(2);
  const hash = '0x' + word(8), blockHash = '0x' + word(9), blockNumber = '0x10';
  const transfer = supplyTopic('Transfer(address,address,uint256)');
  const log = (address: string, topics: string[], data: string) => ({ address, topics, data: '0x' + data, blockHash, blockNumber, transactionHash: hash });
  const logs = [
    log(usdc, [transfer, '0x' + word(0), addr(mayan)], word(1000)),
    log('0x28b5a0e9c621a5badaa536219b3a228c8168cf5d', [supplyTopic('MintAndWithdraw(address,uint256,address,uint256)'), addr(mayan), addr(usdc)], word(1000) + word(0)),
    log('0x81d40f21f12a8f0e3252bccb954d722d4c464b64', [supplyTopic('MessageReceived(address,uint32,bytes32,bytes32,uint32,bytes)'), addr(mayan), nonce, '0x' + word(2000)],
      word(5) + key('CCTPV2vPZJS2u2BBsUoscuikbYjnpFmbFsvVuJdgUMQe') + word(96) + word(body.length / 2) + body.padEnd(Math.ceil(body.length / 64) * 64, '0')),
    log(usdc, [transfer, addr(mayan), addr(recipient)], word(995)),
  ];
  if (refund) logs.push(log(usdc, [transfer, addr(mayan), addr('0x' + 'cd'.repeat(20))], word(5)), log(mayan, [supplyTopic('OrderRefunded(uint32,bytes32,uint256)')], word(5) + word(42) + word(1000)));
  const rpc = async (method: string) => method === 'eth_chainId' ? '0x2105' : method === 'eth_getBlockByNumber'
    ? { number: blockNumber, hash: blockHash, timestamp: '0x123', transactions: [hash] }
    : { status: '0x1', blockHash, blockNumber, transactionHash: hash, to: mayan, logs };
  expect(await verifyMayanBaseSettlement(rpc, burn, hash)).toEqual({ kind: refund ? 'REFUNDED' : 'DELIVERED', amount: 995n, hash });
  for (const patch of [{ nonce: hash }, { recipient: usdc }, { amount: 999n }, { messageSender: solanaTestWallet().publicKey }])
    await expect(verifyMayanBaseSettlement(rpc, { ...burn, ...patch }, hash)).rejects.toThrow();
  for (const entry of [...logs]) {
    const index = logs.indexOf(entry);
    logs.splice(index, 1);
    await expect(verifyMayanBaseSettlement(rpc, burn, hash)).rejects.toThrow();
    logs.splice(index, 0, entry);
  }
});
