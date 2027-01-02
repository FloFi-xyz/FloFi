// SPDX-License-Identifier: AGPL-3.0-only
import { expect, it } from 'vitest';
import { base58Encode, compileMessageV0, decompileMessageV0, findProgramAddress, mockedPhantomGuardInstructions, parseMessageV0, fromBase64, parseTransaction, publicKeyBytes, serializeMessageV0, serializeSignedTransaction,
  supplyTopic, toBase64, type SolanaInstruction } from '@defi-workflow-engine/reference-compiler';
import { solanaTestWallet } from './universal.test-harness.ts';
import { anchor, verifyMayanDirectDelivery, mayanDirectAttestation, assertMayanDeployments, mayanDirectMessage, mayanDirectFloor, mayanWalletHandoff, verifyMayanBaseSettlement, verifyMayanSourceDebit, verifyMayanWalletReturn } from './mayan-cctp.ts';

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
  const pending = { get: async (url: string) => {
    expect(url).toBe('https://iris-api.circle.com/v2/messages/5?transactionHash=' + base58Encode(a));
    return { sourceTxHash: base58Encode(a), messages: [{ status: 'pending_confirmations', cctpVersion: 2 }] };
  } };
  const never = async () => { throw new Error('UNEXPECTED_DESTINATION_READ'); };
  expect(await verifyMayanDirectDelivery(async () => null, never, pending, review, partial, signed, null)).toEqual({ kind: 'SOURCE_PENDING' });
  expect(await verifyMayanDirectDelivery(rpc, never, pending, review, partial, signed, null)).toMatchObject({ kind: 'ATTESTATION_PENDING', debit: { amount: 500000n, slot: 123 } });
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

it('KAN-164: with the message account signing last, the wallet gets two empty slots and its own verified protections survive', async () => {
  const owner = solanaTestWallet(), auxiliary = solanaTestWallet();
  const intent = { owner: owner.publicKey, messageAccount: auxiliary.publicKey, blockhash: solanaTestWallet().publicKey, recipient: '0x' + 'ab'.repeat(20), randomKey: 123, amount: 500000n, minimum: 492163n,
    redeemFee: 2743n, maxFee: 0n, computeUnitLimit: 200_000, computeUnitPrice: '50000', destination: 'eip155:42161' };
  const message = mayanDirectMessage(intent), review = { ...intent, message: toBase64(message), signsAfterWallet: true as const };
  const wire = (list: (Uint8Array | null)[], m = message) => toBase64(serializeSignedTransaction(list, m));
  const sign = (wallet: typeof owner, m = message) => parseTransaction(fromBase64(wallet.sign(wire([null, null], m)))).signatures[0]!;
  const a = sign(owner), b = sign(auxiliary), empty = wire([null, null]);
  expect(mayanWalletHandoff(review, empty)).toBe(empty);
  expect(() => mayanWalletHandoff(review, wire([null, b]))).toThrow('MAYAN_MESSAGE_SIGNATURE_INVALID');
  expect(verifyMayanWalletReturn(review, empty, wire([a, b]))).toEqual({ signature: base58Encode(a), transaction: wire([a, b]) });
  for (const invalid of [wire([a, null]), wire([null, b]), wire([b, a]), wire([a, a])]) expect(() => verifyMayanWalletReturn(review, empty, invalid)).toThrow('MAYAN_WALLET_SIGNATURE_INVALID');
  // Phantom's own Lighthouse checks, appended: both keys sign what the wallet returned, it fits in a transaction, and the finalized debit is still proven.
  const edited = (edit: (list: SolanaInstruction[]) => SolanaInstruction[]) => { const parsed = parseMessageV0(message); return serializeMessageV0(compileMessageV0(intent.owner, edit(decompileMessageV0(parsed, {})), parsed.blockhash, {})); };
  const guarded = edited(list => [...list, ...mockedPhantomGuardInstructions(intent.owner, { lamportsAtLeast: 1n })]), signed = wire([sign(owner, guarded), sign(auxiliary, guarded)], guarded);
  expect(fromBase64(signed).length).toBeLessThanOrEqual(1232);
  expect(verifyMayanWalletReturn(review, empty, signed).walletGuard?.instructions.length).toBeGreaterThan(0);
  const keys = parseMessageV0(guarded).staticKeys, balances = (amount: string) => [{ accountIndex: 2, owner: intent.owner, mint: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', uiTokenAmount: { amount } }];
  const rpc = async () => ({ slot: 123, transaction: [signed, 'base64'], meta: { err: null, fee: 10000, preBalances: keys.map(() => 0), postBalances: keys.map((_, i) => i === 1 ? 1774800 : 0), preTokenBalances: balances('500000'), postTokenBalances: balances('0') } });
  expect(await verifyMayanSourceDebit(rpc, review, empty, signed)).toMatchObject({ amount: 500000n, slot: 123 });
  // The order (auction) message is the longest one: with the two checks Phantom was seen to add it still fits.
  const order = mayanDirectMessage({ ...intent, minimum: 1n, order: { tokenOut: 'ab'.repeat(20).padStart(64, '0'), amountOutMin: 490000n, refundFee: 10n, deadline: 1_900_000_000n } }), list = parseMessageV0(order);
  const longest = serializeMessageV0(compileMessageV0(intent.owner, [...decompileMessageV0(list, {}), ...mockedPhantomGuardInstructions(intent.owner, { lamportsAtLeast: 1n, tokenAccount: list.staticKeys[2]!, tokenAmountAtLeast: 1n })], list.blockhash, {}));
  expect(serializeSignedTransaction([null, null], longest).length).toBeLessThanOrEqual(1232);
  // Anything else the message could say is refused, also when both keys signed it, and so is the guard where the account had signed at Review.
  const stranger = solanaTestWallet().publicKey;
  const cases = [edited(list => list.slice(0, -1)), edited(list => [...list, list[2]!]), edited(list => list.map((ix, i) => i === 3 ? { ...ix, data: Uint8Array.from([3, 1, 0, 0, 0, 0, 0, 0, 0]) } : ix)),
    edited(list => list.map((ix, i) => i === 3 ? { ...ix, accounts: ix.accounts.map((account, n) => n === 1 ? { ...account, pubkey: stranger } : account) } : ix))];
  for (const changed of cases) expect(() => verifyMayanWalletReturn(review, empty, wire([sign(owner, changed), sign(auxiliary, changed)], changed))).toThrow('MAYAN_WALLET_SIGNATURE_INVALID');
  const { signsAfterWallet: _last, ...first } = review; void _last;
  expect(() => verifyMayanWalletReturn(first, wire([null, b]), signed)).toThrow('MAYAN_WALLET_SIGNATURE_INVALID');
});

it('bounds redeem by the contract fee cap without imposing a size threshold', () => {
  expect(mayanDirectFloor(500000n, 0n, 2743n)).toBe(492285n);
  expect(mayanDirectFloor(2n, 0n, 1n)).toBe(1n);
  expect(() => mayanDirectFloor(5n, 2n, 3n)).toThrow();
});

it.each([false, true])('requires a final (safe) Base mint, nonce, burn body and recipient payment (refund %s)', async refund => {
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
  // BUILD-FLOFI-PRODUCT-FIX-005 (P02): final is the destination's safe head (as every other bridge settlement), whatever the finalized head says;
  // a redemption above the safe head is still not final.
  const heads = (safe: string) => async (method: string, params?: readonly unknown[]) => method === 'eth_getBlockByNumber' && params?.[0] === 'finalized'
    ? { number: '0x1', hash: '0x' + word(1) } : method === 'eth_getBlockByNumber' && params?.[0] === 'safe' ? { number: safe, hash: '0x' + word(2) } : rpc(method);
  expect(await verifyMayanBaseSettlement(heads('0x10'), burn, hash)).toEqual({ kind: refund ? 'REFUNDED' : 'DELIVERED', amount: 995n, hash });
  await expect(verifyMayanBaseSettlement(heads('0xf'), burn, hash)).rejects.toThrow('MAYAN_DESTINATION_NOT_FINAL');
});

it('rejects unknown Base code before reading any burn or authorizing a route', async () => {
  await expect(assertMayanDeployments(async () => null, async method => method === 'eth_chainId' ? '0x2105' : '0x01', '0x123', 123))
    .rejects.toThrow('UNIVERSAL_UNEXPECTED_CONTRACT');
});

it('KAN-158: the delivery of a deposit with the wallet\'s checks before it is proven by the burn of that transaction, wherever the deposit stands in it', async () => {
  const owner = solanaTestWallet(), auxiliary = solanaTestWallet(), key = (s: string) => Buffer.from(publicKeyBytes(s)).toString('hex');
  const intent = { owner: owner.publicKey, messageAccount: auxiliary.publicKey, blockhash: solanaTestWallet().publicKey, recipient: '0x' + 'ab'.repeat(20), randomKey: 123, amount: 1000n, minimum: 990n, redeemFee: 0n, maxFee: 0n,
    computeUnitLimit: 200_000, computeUnitPrice: '50000' };
  const message = mayanDirectMessage(intent), parsed = parseMessageV0(message), list = decompileMessageV0(parsed, {}), bridge = list.at(-1)!, [ledger, vault] = bridge.accounts.map(a => a.pubkey) as [string, string], [core, messenger, spl] = bridge.accounts.slice(-4, -1).map(a => a.pubkey) as [string, string, string];
  const review = { ...intent, message: toBase64(message), signsAfterWallet: true as const, authorizedFee: { maximumFeeLamports: '40000', baseFeeLamports: '5000' } }, empty = toBase64(serializeSignedTransaction([null, null], message));
  const mint = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', mayan = '0'.repeat(24) + 'c1062b7c5dc8e4b1df9f200fe360cdc0ed6e7741', evmMessenger = '0'.repeat(24) + '28b5a0e9c621a5badaa536219b3a228c8168cf5d';
  const body = '00000001' + key(mint) + mayan + '3e8'.padStart(64, '0') + key(ledger) + '0'.repeat(192) + '01' + '0'.repeat(24) + intent.recipient.slice(2) + '00'.repeat(81), nonce = '42'.repeat(32);
  const attested = '0x000000010000000500000006' + nonce + key('CCTPV2vPZJS2u2BBsUoscuikbYjnpFmbFsvVuJdgUMQe') + evmMessenger + mayan + '000007d0000007d0' + body, little = (n: number) => { const out = Buffer.alloc(4); out.writeUInt32LE(n); return out.toString('hex'); };
  const check = { programId: 'L2TExMFKdjpN9kozasaurPirfHy9P8sbXoAN1qA3S95', accounts: [{ pubkey: intent.owner, isSigner: false, isWritable: false }], data: Uint8Array.from([5, 4, 0, 1, 0, 0, 0, 0, 0, 0, 0, 4]) };
  for (const before of [0, 1, 2]) {
    const landed = serializeMessageV0(compileMessageV0(intent.owner, [...list.slice(0, 2), ...Array.from({ length: before }, () => check), ...list.slice(2), check], parsed.blockhash, {})), keys = parseMessageV0(landed).staticKeys, at = (k: string) => keys.indexOf(k);
    const sign = (wallet: typeof owner) => parseTransaction(fromBase64(wallet.sign(toBase64(serializeSignedTransaction([null, null], landed))))).signatures[0]!, signature = sign(owner), signed = toBase64(serializeSignedTransaction([signature, sign(auxiliary)], landed));
    const burn = [{ programIdIndex: at(spl), accounts: [at(vault), at(mint), at(ledger)], data: base58Encode(Uint8Array.from([8, 0xe8, 3, 0, 0, 0, 0, 0, 0])) },
      { programIdIndex: at(core), accounts: [0, 0, 0, at(intent.messageAccount), at(messenger)], data: base58Encode(Buffer.concat([anchor('send_message'), Buffer.from(little(6) + evmMessenger + mayan + 'd0070000' + little(body.length / 2) + body, 'hex')])) }];
    const balances = (amount: string) => [{ accountIndex: keys.indexOf(list[3]!.accounts[0]!.pubkey), owner: intent.owner, mint, uiTokenAmount: { amount } }];
    const source = (index: number) => async () => ({ slot: 123, transaction: [signed, 'base64'], meta: { err: null, fee: 10000, preBalances: keys.map(() => 0), postBalances: keys.map((_, i) => i === 1 ? 1774800 : 0), preTokenBalances: balances('1000'), postTokenBalances: balances('0'),
      // Another instruction of the same transaction, which creates accounts, has inner instructions of its own.
      innerInstructions: [{ index: 2 + before, instructions: [{ programIdIndex: 0, accounts: [0], data: '1' }] }, { index, instructions: burn }] } });
    const circle = { get: async () => ({ sourceTxHash: base58Encode(signature), messages: [{ status: 'complete', cctpVersion: 2, message: attested, eventNonce: '0x' + nonce, attestation: '0x' + 'ab'.repeat(130) }] }) }, never = async () => { throw new Error('UNEXPECTED_DESTINATION_READ'); };
    expect(await verifyMayanDirectDelivery(source(5 + before), never, circle, review, empty, signed, null), String(before)).toMatchObject({ kind: 'ATTESTED', nonce: '0x' + nonce, debit: { amount: 1000n } });
    // A burn that is not of the deposit itself proves nothing, here as before.
    await expect(verifyMayanDirectDelivery(source(6 + before), never, circle, review, empty, signed, null)).rejects.toThrow('MAYAN_');
  }
});

it('checks the exact V2 message header, ledger, USDC, domain, nonce and direct hook returned for the finalized signature', () => {
  const owner = solanaTestWallet().publicKey;
  const intent = { owner, messageAccount: solanaTestWallet().publicKey, blockhash: solanaTestWallet().publicKey, recipient: '0x' + 'ab'.repeat(20),
    amount: 1000n, minimum: 990n, redeemFee: 0n, maxFee: 0n, randomKey: 123 };
  const key = (s: string) => Buffer.from(publicKeyBytes(s)).toString('hex');
  const ledger = findProgramAddress([Buffer.from('LEDGER_BRIDGE'), publicKeyBytes(owner), Uint8Array.of(123, 0)], 'Gx9rivpS3YR8pBFwMuP6omYqVxunpLvLkNn7ubNyuZZ5');
  const nonce = '42'.repeat(32), mayan = '0'.repeat(24) + 'c1062b7c5dc8e4b1df9f200fe360cdc0ed6e7741';
  const message = '0x000000010000000500000006' + nonce + key('CCTPV2vPZJS2u2BBsUoscuikbYjnpFmbFsvVuJdgUMQe') +
    '0'.repeat(24) + '28b5a0e9c621a5badaa536219b3a228c8168cf5d' + mayan + '000007d0000007d000000001' +
    key('EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v') + mayan + '3e8'.padStart(64, '0') + key(ledger) + '0'.repeat(192) +
    '01' + '0'.repeat(24) + intent.recipient.slice(2) + '00'.repeat(81);
  const row = { status: 'complete', cctpVersion: 2, message, eventNonce: '0x' + nonce, attestation: '0x' + 'ab'.repeat(130) };
  const read = (patch: object, sourceTxHash = 'source') => mayanDirectAttestation({ sourceTxHash, messages: [{ ...row, ...patch }] }, 'source', intent);
  expect(read({})?.burn).toMatchObject({ messageSender: ledger, recipient: intent.recipient, nonce: row.eventNonce });
  expect(read({ status: 'pending_confirmations' })).toBeNull();
  expect(() => read({}, 'unrelated')).toThrow();
  for (const patch of [{ cctpVersion: 1 }, { eventNonce: '0x' + '99'.repeat(32) }, { message: message.replace('00000006', '00000007') },
    { message: message.replace(intent.recipient.slice(2), 'cd'.repeat(20)) }, { message: message.replace(key(ledger), key(owner)) }])
    expect(() => read(patch)).toThrow();
  // BUILD-FLOFI-MAYAN-INTEGRATION-001: the reviewed transaction burns once, so Circle must name exactly one message for it, equal to FloFi's
  // rebuild. Several messages are never disambiguated by guessing: an unattested one is waited for; any extra or duplicate one is refused.
  const other = { ...row, eventNonce: '0x' + '43'.repeat(32), message: message.replace(nonce, '43'.repeat(32)).replace(key(ledger), key(owner)) };
  const many = (rows: object[]) => mayanDirectAttestation({ sourceTxHash: 'source', messages: rows }, 'source', intent);
  expect(many([row, { ...other, status: 'pending_confirmations' }])).toBeNull();
  for (const rows of [[other, row], [row, row], [other], []]) expect(() => many(rows)).toThrow();
});
