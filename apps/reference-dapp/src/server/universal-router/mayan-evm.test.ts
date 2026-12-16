// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-MULTICHAIN-COVERAGE-001 (P01/P02): Mayan's direct FAST_MCTP from an EVM source, against a recorded mainnet transaction (Ethereum USDC →
 * Base USDC, read-only: the source transaction and receipt, Circle's Iris message and attestation, and the Base redemption). That transaction was
 * made by another integrator with a 25 bps referrer, so these tests pass its referral to the low-level encoders; FloFi's own construction has none.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { assertMayanEvmSourceEffects, mayanEvmAttestation, mayanEvmChains, mayanEvmDepositData, mayanEvmHook, mayanEvmSentMessage, mayanEvmOrderId, verifyMayanEvmDelivery,
  MAYAN_FORWARDER, type MayanEvmIntent } from './mayan-evm.ts';
import { mayanDirectFloor, verifyMayanBaseSettlement } from './mayan-cctp.ts';
import { supplyTopic } from '@defi-workflow-engine/reference-compiler';
import type * as Cctp from './mayan-cctp.ts';

/** The deployment pins are proven against live mainnet (mayan-cctp.ts); the recorded chain here holds no bytecode, so their verdict is given. */
const pins = vi.hoisted(() => ({ check: vi.fn<(at: string, chain: string) => Promise<void>>() }));
vi.mock('./mayan-cctp.ts', async importOriginal => {
  const real = await importOriginal<typeof Cctp>();
  return { ...real, assertMayanEvmPins: async (_rpc: unknown, at: string, d: { chain: string }) => pins.check(at, d.chain) };
});

type Evidence = { sourceTx: Record<string, string> & { input: string; hash: string; to: string }; sourceReceipt: Record<string, unknown> & { logs: unknown[] }; iris: { sourceTxHash: string; messages: Record<string, unknown>[] };
  destinationTx: Record<string, string> & { input: string; hash: string; blockNumber: string }; destinationReceipt: Record<string, unknown> & { logs: unknown[] } };
const E = JSON.parse(readFileSync(new URL('../testdata/universal/mayan-evm-eth-base-evidence.json', import.meta.url), 'utf8')) as Evidence;
const OWNER = '0x01a62a74358c31dbe90f7a80b755ff5f45abf536';
const REFERRAL = { referrer: '0000000000000000000000009899f62ecf16b70bffc88677023026c47e48c218', bps: 25 };
const SOURCE = E.sourceTx.hash!, REDEEM = E.destinationTx.hash!;
const intent: MayanEvmIntent = { source: 'eip155:1', destination: 'eip155:8453', owner: OWNER, recipient: OWNER, amount: 5_000_000n, redeemFee: 2583n, circleMaxFee: 550n,
  minFinality: 1, minimum: mayanDirectFloor(5_000_000n, 550n, 2583n) };

/** A read-only RPC over the recorded evidence: receipts and transactions by hash, the recorded blocks as final, and pinned code. */
function recordedRpc(chainId: string, tx: Record<string, string>, receipt: Record<string, unknown>) {
  return async (method: string, params: readonly unknown[]) => {
    if (method === 'eth_chainId') return chainId;
    if (method === 'eth_getTransactionReceipt') return params[0] === tx.hash ? receipt : null;
    if (method === 'eth_getTransactionByHash') return params[0] === tx.hash ? tx : null;
    if (method === 'eth_getBlockByNumber') return params[0] === 'finalized' ? { number: '0xffffffff', hash: '0x' + '1'.repeat(64) }
      : { number: receipt.blockNumber, hash: receipt.blockHash, timestamp: '0x6750ab00', transactions: Array.from({ length: Number(receipt.transactionIndex) + 1 },
        (_, i) => i === Number(receipt.transactionIndex) ? tx.hash : '0x' + '0'.repeat(64)) };
    throw new Error('UNEXPECTED_READ_' + method);
  };
}

describe('Mayan EVM-source FAST_MCTP (recorded mainnet evidence)', () => {
  it('reproduces the official SDK calldata byte for byte: Forwarder.forwardERC20(USDC, amount, zero permit, FastMCTP, bridge(...))', () => {
    expect(E.sourceTx.to).toBe(MAYAN_FORWARDER);
    expect(mayanEvmDepositData(intent, REFERRAL)).toBe(E.sourceTx.input);
    // FloFi's own construction differs only in the referral (none): same selector, same contracts, same amounts.
    const own = mayanEvmDepositData(intent);
    expect(own.slice(0, 10)).toBe(E.sourceTx.input.slice(0, 10));
    expect(own.length).toBe(E.sourceTx.input.length);
    expect(own).not.toBe(E.sourceTx.input);
  });
  it('proves the source effects from the receipt: the owner\'s exact debit to the Forwarder, one burn and one message, every field rebuilt', () => {
    const effects = assertMayanEvmSourceEffects(intent, E.sourceReceipt.logs, REFERRAL);
    expect(effects.ownerDebit).toBe(5_000_000n);
    expect(effects.message).toBe(mayanEvmSentMessage(intent, REFERRAL));
    for (const patch of [{ amount: 5_000_001n }, { redeemFee: 2584n }, { recipient: '0x' + 'ab'.repeat(20) }, { circleMaxFee: 551n }, { minFinality: 2000 },
      { destination: 'eip155:42161' }, { owner: '0x' + 'cd'.repeat(20) }])
      expect(() => assertMayanEvmSourceEffects({ ...intent, ...patch }, E.sourceReceipt.logs, REFERRAL)).toThrow();
    // FloFi's own (no referrer) burn is not this one: its hook differs.
    expect(() => assertMayanEvmSourceEffects(intent, E.sourceReceipt.logs)).toThrow('MAYAN_EVM_BURN_INVALID');
    // A missing or duplicated burn event is refused.
    const logs = E.sourceReceipt.logs as Record<string, unknown>[];
    const burn = logs.findIndex(l => (l.address as string) === '0x28b5a0e9c621a5badaa536219b3a228c8168cf5d');
    expect(() => assertMayanEvmSourceEffects(intent, logs.filter((_, i) => i !== burn), REFERRAL)).toThrow();
    expect(() => assertMayanEvmSourceEffects(intent, [...logs, logs[burn]], REFERRAL)).toThrow();
  });
  it('accepts Circle\'s attested message only as FloFi\'s rebuild with Circle\'s own fields (nonce, executed finality and fee, expiration)', () => {
    const proof = mayanEvmAttestation(E.iris, SOURCE, intent, REFERRAL)!;
    expect(proof).toMatchObject({ nonce: E.iris.messages[0]!.eventNonce, finality: 1000, fee: 500n, sourceDomain: 0 });
    const m = E.iris.messages[0]!, msg = m.message as string;
    expect(mayanEvmAttestation({ ...E.iris, messages: [{ ...m, status: 'pending_confirmations' }] }, SOURCE, intent, REFERRAL)).toBeNull();
    for (const bad of [
      { ...E.iris, sourceTxHash: '0x' + '9'.repeat(64) }, { ...E.iris, messages: [m, m] }, { ...E.iris, messages: [{ ...m, cctpVersion: 1 }] },
      { ...E.iris, messages: [{ ...m, eventNonce: '0x' + '42'.repeat(32) }] },
      // Another destination domain, recipient, or an executed fee above the reviewed maximum.
      { ...E.iris, messages: [{ ...m, message: msg.slice(0, 18) + '00000003' + msg.slice(26) }] },
      { ...E.iris, messages: [{ ...m, message: msg.replace('01a62a74358c31dbe90f7a80b755ff5f45abf536', 'ab'.repeat(20)) }] },
      { ...E.iris, messages: [{ ...m, message: msg.slice(0, 2 + 624) + (551).toString(16).padStart(64, '0') + msg.slice(2 + 688) }] },
    ]) expect(() => mayanEvmAttestation(bad, SOURCE, intent, REFERRAL)).toThrow('MAYAN_MESSAGE_MISMATCH');
  });
  it('settles only on the destination redemption of exactly that message and attestation, with the recipient\'s net credit at or above the floor', async () => {
    const source = recordedRpc('0x1', E.sourceTx, E.sourceReceipt), destination = recordedRpc('0x2105', E.destinationTx, E.destinationReceipt);
    const circle = { get: async (url: string) => {
      expect(url.startsWith('https://iris-api.circle.com/v2/messages/0?')).toBe(true);
      return E.iris;
    } };
    // An unexpected destination deployment at the redemption block refuses the delivery.
    pins.check.mockRejectedValueOnce(new Error('UNIVERSAL_UNEXPECTED_CONTRACT'));
    await expect(verifyMayanEvmDelivery({ source, destination, circle }, intent, SOURCE, REDEEM, REFERRAL)).rejects.toThrow('UNIVERSAL_UNEXPECTED_CONTRACT');
    pins.check.mockResolvedValue(undefined);
    // The recorded redemption is exactly this message and attestation, by the pinned FastMCTP, on Base; it is refused only at the last guard:
    // that integrator's 25 bps referrer. FloFi's direct route has none, so a redemption paying a referrer is never one of FloFi's deliveries.
    await expect(verifyMayanEvmDelivery({ source, destination, circle }, intent, SOURCE, REDEEM, REFERRAL)).rejects.toThrow('MAYAN_MINT_MISMATCH');
    expect(pins.check).toHaveBeenLastCalledWith(E.destinationTx.blockNumber, 'eip155:8453');
    expect(await verifyMayanEvmDelivery({ source, destination, circle }, intent, SOURCE, null, REFERRAL)).toMatchObject({ kind: 'ATTESTED', nonce: E.iris.messages[0]!.eventNonce });
    expect(await verifyMayanEvmDelivery({ source, destination, circle: { get: async () => ({ __httpStatus: 404 }) } }, intent, SOURCE, null, REFERRAL))
      .toEqual({ kind: 'ATTESTATION_PENDING' });
    expect(await verifyMayanEvmDelivery({ source: async () => null, destination, circle }, intent, SOURCE, null, REFERRAL)).toEqual({ kind: 'SOURCE_PENDING' });
    // A candidate that does not redeem this message (another transaction) is not a delivery.
    const input = E.destinationTx.input, at = 2 + 8 + 64 * 3 + 40;
    const other = { ...E.destinationTx, input: input.slice(0, at) + (input[at] === '0' ? '1' : '0') + input.slice(at + 1) };
    await expect(verifyMayanEvmDelivery({ source, destination: recordedRpc('0x2105', other, E.destinationReceipt), circle }, intent, SOURCE, REDEEM, REFERRAL))
      .rejects.toThrow('MAYAN_ATTESTATION_MISMATCH');
  });
  it('bounds every intent: pinned distinct chains, no protocol address as recipient, fees below the input, a provable minimum', () => {
    expect(mayanEvmChains(intent).source.domain).toBe(0);
    for (const patch of [{ destination: 'eip155:1' }, { source: 'eip155:4663' }, { recipient: MAYAN_FORWARDER }, { recipient: '0xc1062b7c5dc8e4b1df9f200fe360cdc0ed6e7741' },
      { recipient: '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913' }, { circleMaxFee: 5_000_000n }, { minimum: intent.minimum + 1n }, { minimum: 0n }, { minFinality: 0 },
      { amount: 1n << 64n }]) expect(() => mayanEvmChains({ ...intent, ...patch })).toThrow();
    expect(mayanEvmHook(intent)).toHaveLength(2 + 228);
    const id = mayanEvmOrderId('0x' + '1'.repeat(64), OWNER, new Uint8Array(32).fill(7));
    expect(id).toMatch(/^0x[0-9a-f]{64}$/);
    expect(mayanEvmOrderId('0x' + '1'.repeat(64), OWNER, new Uint8Array(32).fill(8))).not.toBe(id);
  });
});

describe('EVM-origin settlement (FloFi\'s own, referrer-free message)', () => {
  it.each([['eip155:1', 0, '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48', 'eip155:42161', 42161n, '0xaf88d065e77c8cc2239327c5edb3a432268e5831'],
    ['eip155:42161', 3, '0xaf88d065e77c8cc2239327c5edb3a432268e5831', 'eip155:8453', 8453n, '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913']] as const)(
    '%s → %s: Circle\'s receipt names the EVM origin, the executed fee and finality; the recipient\'s net credit meets the floor', async (src, domain, srcUsdc, dst, chainId, usdc) => {
      const mayan = '0xc1062b7c5dc8e4b1df9f200fe360cdc0ed6e7741', messenger = '0x28b5a0e9c621a5badaa536219b3a228c8168cf5d';
      const word = (n: bigint | number) => BigInt(n).toString(16).padStart(64, '0'), addr = (a: string) => a.slice(2).padStart(64, '0');
      const own: MayanEvmIntent = { ...intent, source: src, destination: dst, recipient: '0x' + 'ab'.repeat(20) };
      const hook = mayanEvmHook(own), nonce = '0x' + word(77), fee = 500n, minted = own.amount - fee;
      const body = '00000001' + addr(srcUsdc) + addr(mayan) + word(own.amount) + addr(mayan) + word(own.circleMaxFee) + word(fee) + word(123) + hook.slice(2);
      const hash = '0x' + word(8), blockHash = '0x' + word(9), blockNumber = '0x10', transfer = supplyTopic('Transfer(address,address,uint256)');
      const log = (address: string, topics: string[], data: string) => ({ address, topics, data: '0x' + data, blockHash, blockNumber, transactionHash: hash });
      const paid = minted - own.redeemFee - (minted - own.redeemFee) / 1000n;
      const logs = [
        log(usdc, [transfer, '0x' + word(0), '0x' + addr(mayan)], word(minted)),
        log(messenger, [supplyTopic('MintAndWithdraw(address,uint256,address,uint256)'), '0x' + addr(mayan), '0x' + addr(usdc)], word(minted) + word(fee)),
        log('0x81d40f21f12a8f0e3252bccb954d722d4c464b64', [supplyTopic('MessageReceived(address,uint32,bytes32,bytes32,uint32,bytes)'), '0x' + addr(mayan), nonce, '0x' + word(1000)],
          word(domain) + addr(messenger) + word(96) + word(body.length / 2) + body.padEnd(Math.ceil(body.length / 64) * 64, '0')),
        log(usdc, [transfer, '0x' + addr(mayan), '0x' + addr(own.recipient)], word(paid)),
      ];
      const rpc = async (method: string) => method === 'eth_chainId' ? '0x' + chainId.toString(16) : method === 'eth_getBlockByNumber'
        ? { number: blockNumber, hash: blockHash, timestamp: '0x123', transactions: [hash] } : { status: '0x1', blockHash, blockNumber, transactionHash: hash, to: mayan, logs };
      const burn = { nonce, messageSender: '', amount: own.amount, recipient: own.recipient, minimum: own.minimum, maxFee: own.circleMaxFee, hook, destination: dst,
        origin: { domain, sender: addr(messenger), burnToken: addr(srcUsdc), messageSender: addr(mayan), finality: 1000 } };
      expect(await verifyMayanBaseSettlement(rpc, burn, hash)).toEqual({ kind: 'DELIVERED', amount: paid, hash });
      // The same redemption read as a Solana-origin message, with another source domain or another executed finality is refused.
      for (const origin of [undefined, { ...burn.origin, domain: 5 }, { ...burn.origin, finality: 2000 }, { ...burn.origin, burnToken: addr(usdc) }])
        await expect(verifyMayanBaseSettlement(rpc, origin ? { ...burn, origin } : { ...burn, origin: undefined as never, messageSender: '11111111111111111111111111111111' }, hash))
          .rejects.toThrow();
    });
});
