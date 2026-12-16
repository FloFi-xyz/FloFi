// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-MULTICHAIN-COVERAGE-001 (P01/P02): Mayan FAST_MCTP from an EVM source to Solana, and its order mode (auction) with a source swap,
 * against recorded mainnet transactions (read-only): Base USDC → Solana USDC (redeemed on Solana by a version-1 transaction) and Ethereum ETH →
 * Base ETH (native swap into USDC through Mayan's Forwarder, an auction order fulfilled on Base). Both were made by other integrators (with their
 * referrer), so the referral is passed to the low-level encoders; FloFi's own construction has none.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { SOLANA_MAINNET } from '@defi-workflow-engine/workflow-contracts';
import { assertMayanEvmSourceEffects, mayanEvmAttestation, mayanEvmDepositData, mayanEvmDepositValue, verifyMayanEvmDelivery, type MayanEvmIntent } from './mayan-evm.ts';
import { verifyMayanSolanaRedemption } from './mayan-solana-destination.ts';
import { mayanDirectFloor } from './mayan-cctp.ts';
import { mayanFractional, mayanSlippageBound } from './mayan-provider.ts';
import type * as Cctp from './mayan-cctp.ts';

const pins = vi.hoisted(() => ({ evm: vi.fn(async () => undefined), solana: vi.fn(async () => undefined) }));
vi.mock('./mayan-cctp.ts', async importOriginal => ({ ...await importOriginal<typeof Cctp>(), assertMayanEvmPins: pins.evm, assertMayanSolanaPins: pins.solana }));

const load = (name: string) => JSON.parse(readFileSync(new URL(`../testdata/universal/${name}`, import.meta.url), 'utf8'));
function recordedRpc(chainId: string, txs: Record<string, unknown>[], receipts: Record<string, unknown>[]) {
  return async (method: string, params: readonly unknown[]) => {
    if (method === 'eth_chainId') return chainId;
    if (method === 'eth_getTransactionReceipt') return receipts.find(r => r.transactionHash === params[0]) ?? null;
    if (method === 'eth_getTransactionByHash') return txs.find(t => t.hash === params[0]) ?? null;
    if (method === 'eth_getBlockByNumber') {
      if (params[0] === 'finalized') return { number: '0xffffffff', hash: '0x' + '1'.repeat(64) };
      const r = receipts.find(x => x.blockNumber === params[0])!;
      return { number: r.blockNumber, hash: r.blockHash, timestamp: '0x6750ab00', transactions: Array.from({ length: Number(r.transactionIndex) + 1 },
        (_, i) => i === Number(r.transactionIndex) ? r.transactionHash : '0x' + '0'.repeat(64)) };
    }
    throw new Error('UNEXPECTED_READ_' + method);
  };
}
const circleOf = (iris: unknown) => ({ get: async () => iris });

describe('EVM → Solana (P01): Base USDC → Solana USDC, recorded', () => {
  const E = load('mayan-evm-base-sol-evidence.json'), recipient = 'D8cJRpXaCWVK8c3doDq7Ymoz2XE4WyhFhbgNytWwqptA';
  const referral = { referrer: 'b43f392119b8247e388b9a357e9507f219126d70e59e4ab0705fed08fbc10ef3', bps: 0 };
  const intent: MayanEvmIntent = { source: 'eip155:8453', destination: SOLANA_MAINNET, owner: E.sourceTx.from, recipient, amount: 46_186_574_718n, redeemFee: 0n,
    circleMaxFee: 0n, minFinality: 1, minimum: mayanDirectFloor(46_186_574_718n, 0n, 0n) };
  const solana = async (method: string, params: readonly unknown[]) => method === 'getTransaction' && params[0] === E.redemption.transaction.signatures[0] ? E.redemption : null;
  it('reproduces the official construction and proves the burn to the pinned Solana vault and caller', () => {
    // That integrator paid with an EIP-2612 permit; FloFi always approves first and passes the zero permit. Every other byte is the official construction.
    const zeroPermit = (data: string) => data.slice(0, 10 + 2 * 64) + '0'.repeat(5 * 64) + data.slice(10 + 7 * 64);
    expect(mayanEvmDepositData(intent, referral)).toBe(zeroPermit(E.sourceTx.input));
    expect(assertMayanEvmSourceEffects(intent, E.sourceReceipt.logs, referral)).toMatchObject({ ownerDebit: 46_186_574_718n, burned: 46_186_574_718n });
    expect(mayanEvmAttestation(E.iris, E.sourceTx.hash, intent, referral)).toMatchObject({ sourceDomain: 6, finality: 2000 });
    // Another Solana recipient is another burn.
    expect(() => assertMayanEvmSourceEffects({ ...intent, recipient: '8qYH55TzU67FbMFGT13gZd5pmfwS6jn1WXbqM67UjYMs' }, E.sourceReceipt.logs, referral)).toThrow();
  });
  it('settles on the Solana (version-1) redemption of exactly this message and attestation, with the recipient\'s own USDC credit', async () => {
    const [m] = E.iris.messages, sig = E.redemption.transaction.signatures[0];
    expect(await verifyMayanSolanaRedemption(solana, sig, { message: m.message, attestation: m.attestation, recipient, mint: intent.destination === SOLANA_MAINNET
      ? 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v' : null, minimum: intent.minimum })).toMatchObject({ kind: 'DELIVERED', amount: 46_172_718_746n });
    const source = recordedRpc('0x2105', [E.sourceTx], [E.sourceReceipt]);
    const found = await verifyMayanEvmDelivery({ source, destination: null, solana, circle: circleOf(E.iris) }, intent, E.sourceTx.hash, sig, referral);
    expect(found).toMatchObject({ kind: 'DELIVERED', delivery: { amount: 46_172_718_746n, blockHash: null } });
    expect(pins.solana).toHaveBeenCalled();
    // Another message, attestation or recipient is not this redemption; a minimum above the credit is not a delivery.
    await expect(verifyMayanSolanaRedemption(solana, sig, { message: m.message, attestation: m.attestation.slice(0, -2) + '00', recipient, mint: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
      minimum: 1n })).rejects.toThrow('MAYAN_ATTESTATION_MISMATCH');
    await expect(verifyMayanSolanaRedemption(solana, sig, { message: m.message, attestation: m.attestation, recipient: '8qYH55TzU67FbMFGT13gZd5pmfwS6jn1WXbqM67UjYMs',
      mint: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', minimum: 1n })).rejects.toThrow('MAYAN_MINT_MISMATCH');
    await expect(verifyMayanSolanaRedemption(solana, sig, { message: m.message, attestation: m.attestation, recipient, mint: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
      minimum: 46_172_718_747n })).rejects.toThrow('MAYAN_MINT_MISMATCH');
    expect(await verifyMayanSolanaRedemption(async () => null, sig, { message: m.message, attestation: m.attestation, recipient, mint: null, minimum: 1n })).toBeNull();
  });
});

describe('order mode (P02): Ethereum ETH → Base ETH, native source swap and auction order, recorded', () => {
  const E = load('mayan-evm-eth-base-order-evidence.json'), owner = E.sourceTx.from, input: string = E.sourceTx.input.slice(10);
  const word = (k: number) => input.slice(k * 64, (k + 1) * 64), swapAt = Number(BigInt('0x' + word(2))) * 2;
  const calldata = '0x' + input.slice(swapAt + 64, swapAt + 64 + Number(BigInt('0x' + input.slice(swapAt, swapAt + 64))) * 2);
  const referral = { referrer: '0000000000000000000000009899f62ecf16b70bffc88677023026c47e48c218', bps: 25 };
  const intent: MayanEvmIntent = { source: 'eip155:1', destination: 'eip155:8453', owner, recipient: owner, amount: 3_127_060_000_000_000n, redeemFee: 8262n, circleMaxFee: 479n,
    minFinality: 1, minimum: 3_080_460_000_000_000n, swap: { token: null, router: '0x0000000000001ff3684f28c67538d4d072c22734', calldata, middleMin: 4_345_421n },
    order: { tokenOut: '0'.repeat(64), amountOutMin: 308_046n, refundFee: 2405n, deadline: 1_797_339_475n } };
  it('reproduces swapAndForwardEth(…, createOrder(…)) byte for byte, with the swap input as the call value', () => {
    expect(mayanEvmDepositData(intent, referral)).toBe(E.sourceTx.input);
    expect(mayanEvmDepositValue(intent)).toBe(BigInt(E.sourceTx.value));
  });
  it('proves the source effects: no token debit (native value), at least the swap minimum handed to FastMCTP, one burn of exactly that', () => {
    const effects = assertMayanEvmSourceEffects(intent, E.sourceReceipt.logs, referral);
    expect(effects.burned).toBeGreaterThanOrEqual(4_345_421n);
    expect(mayanEvmAttestation(E.iris, E.sourceTx.hash, intent, referral, effects.burned)).toMatchObject({ finality: 1000 });
    for (const patch of [{ swap: { ...intent.swap!, middleMin: effects.burned + 1n } }, { order: { ...intent.order!, amountOutMin: 308_047n } }, { redeemFee: 8263n }])
      expect(() => assertMayanEvmSourceEffects({ ...intent, ...patch }, E.sourceReceipt.logs, referral)).toThrow();
  });
  it('settles on the fulfilment of exactly this message: the pinned FastMCTP\'s OrderFulfilled for its (domain, nonce) at or above the order minimum', async () => {
    const source = recordedRpc('0x1', [E.sourceTx], [E.sourceReceipt]), destination = recordedRpc('0x2105', [E.destinationTx], [E.destinationReceipt]);
    const found = await verifyMayanEvmDelivery({ source, destination, circle: circleOf(E.iris) }, intent, E.sourceTx.hash, E.destinationTx.hash, referral);
    expect(found).toMatchObject({ kind: 'DELIVERED', delivery: { amount: 3_110_862_381_653_758n, token: 'native' } });
    // A minimum above what was delivered is never a delivery.
    await expect(verifyMayanEvmDelivery({ source, destination, circle: circleOf(E.iris) }, { ...intent, minimum: 3_110_862_381_653_759n }, E.sourceTx.hash,
      E.destinationTx.hash, referral)).rejects.toThrow('MAYAN_FULFILL_MISMATCH');
  });
  it('reads Mayan\'s decimal amounts as the SDK does (at most 8 decimals) and bounds slippage at the order\'s precision', () => {
    expect(mayanFractional('0.0030804600001', 8)).toBe(308_046n);
    expect(mayanFractional(19.148013, 6)).toBe(19_148_013n);
    expect(mayanSlippageBound(3_175_340_000_000_009n, 300, true, 18)).toBe(3_080_070_000_000_000n);
    expect(mayanSlippageBound(20_000_000n, 100, false, 6)).toBe(19_800_000n);
  });
});

describe('Solana FAST_MCTP orders with separate registration and settlement', () => {
  const recorded = load('mayan-solana-orders.json');
  for (const kind of ['delivery', 'refund'] as const) {
    it('binds the ' + kind + ' to the attested registration, order account, vault and recipient', async () => {
      const { registration, payment, message, attestation } = recorded[kind];
      const signature = payment.transaction.signatures[0], registered = registration.transaction.signatures[0];
      const rpc = async (method: string, params: readonly unknown[]) => method !== 'getTransaction' ? null :
        params[0] === signature ? payment : params[0] === registered ? registration : null;
      const terms = { message, attestation, minimum: 12_000_000n, order: { registration: registered, refundAmount: 197_918_956n },
        recipient: kind === 'delivery' ? '4qSehdAdn7BB8wvKQEbw1HeKrMv1rxf2hnEE7h97mZRe' : 'H6c7TqAUbBKDAmf2EwBsxXYXZSQyqvrBfxy2Q41dd4vo',
        mint: kind === 'delivery' ? null : '9PjVeywZNMR8prDYZy29eDxeQdEcsP52dwXyKi6LEZMc' };
      expect(await verifyMayanSolanaRedemption(rpc, signature, terms)).toMatchObject(kind === 'delivery'
        ? { kind: 'DELIVERED', amount: 12_781_162n } : { kind: 'REFUNDED', amount: 197_918_956n });
      await expect(verifyMayanSolanaRedemption(rpc, signature, { ...terms, message: message + '00' })).rejects.toThrow('MAYAN_ATTESTATION_MISMATCH');
      await expect(verifyMayanSolanaRedemption(rpc, signature, { ...terms, recipient: 'wrong' })).rejects.toThrow();
      if (kind === 'refund') await expect(verifyMayanSolanaRedemption(rpc, signature, { ...terms, order: { ...terms.order, refundAmount: 1n } }))
        .rejects.toThrow('MAYAN_REFUND_MISMATCH');
      const changed = structuredClone(payment);
      changed.transaction.message.instructions.at(-1).accounts[0] = terms.recipient;
      await expect(verifyMayanSolanaRedemption(async (method, params) => params[0] === signature ? changed : rpc(method, params), signature, terms)).rejects.toThrow();
    });
  }
});
