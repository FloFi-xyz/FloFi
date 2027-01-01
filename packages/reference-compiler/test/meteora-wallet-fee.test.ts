// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest';
import { ed25519 } from '@noble/curves/ed25519.js';
import { createConcentratedLiquidityNode, type SemanticWorkflow } from '@defi-workflow-engine/workflow-contracts';
import { METEORA_DLMM_MAINNET_LIQUIDITY as profile, SOLANA_MAINNET_TRANSFER } from '@defi-workflow-engine/action-registry';
import { assertMeteoraLiquidityReview, base58Encode, compileMessageV0, createMockedMeteoraChain, createMockedSolanaWallet, decompileMessageV0, fromBase64, orcaLiquidityFee, parseMessageV0, parseTransaction,
  serializeMessageV0, serializeSignedTransaction, simulateMeteoraLiquidity, solanaSwapHash, toBase64, u32Bytes, u64Bytes, verifySignedOrcaLiquidityTransaction, type MeteoraLiquidityReview, type SolanaInstruction } from '../src/index.js';
import { applyMockedPhantomPriorityFee } from '../src/jupiter-mock.js';
import { mockedPhantomGuardInstructions } from '../src/lighthouse-mock.js';

/**
 * BUILD-FLOFI-PRODUCT-RELIABILITY-005 P04: the defect of KAN-163 on Meteora DLMM. Without a reviewed price Phantom inserts its own, and the transaction is no longer the
 * reviewed one. MOCKED loopback of the registered pool: nothing here is mainnet evidence.
 */
const NOW = Date.parse('2027-01-01T12:00:00.000Z'), ACTIVE = -1_050, HEIGHT = 408_000_000, MAXIMUM = { OPEN: '290000', COLLECT: '285000' } as const;
const workflow: SemanticWorkflow = { schemaVersion: '1.0.0', workflowId: 'w', revision: 1, resourceEdges: [], nodes: [createConcentratedLiquidityNode('node-002', { chain: profile.chain,
  token0: { chainId: profile.chain, address: profile.token0.mint, decimals: 9 }, token1: { chainId: profile.chain, address: profile.token1.mint, decimals: 6 }, amount0Max: '5000000', amount1Max: '300000', amount0Min: '0', amount1Min: '0',
  tickLower: ACTIVE - 20, tickUpper: ACTIVE + 20, feeTier: profile.feeTier, slippageBps: 100, protocols: ['meteora-dlmm'], recipient: null, positionAsset: { chainId: profile.chain, address: profile.programs.dlmm, decimals: 0 } })] };
async function reviewed(operation: 'OPEN' | 'COLLECT' = 'OPEN', lamports = 3_000_000_000n) {
  const env = createMockedMeteoraChain(), wallet = createMockedSolanaWallet(), secret = ed25519.utils.randomSecretKey(), open = operation === 'OPEN';
  env.fund(wallet.owner, lamports, 50_000_000n);
  const address = open ? base58Encode(ed25519.getPublicKey(secret)) : env.seedPosition({ owner: wallet.owner, tickLower: ACTIVE - 20, tickUpper: ACTIVE + 20, amountX: 400_000_000n, amountY: 42_000_000n, feeX: 1_500_000n, feeY: 210_000n });
  const review = await simulateMeteoraLiquidity(workflow, wallet.owner, { operation, positionMint: address }, env.rpc, NOW);
  const signed = (message: Uint8Array) => { const owner = parseTransaction(fromBase64(wallet.sign(toBase64(serializeSignedTransaction(open ? [null, null] : [null], message))), 2048)).signatures[0]!;
    return toBase64(serializeSignedTransaction(open ? [owner, ed25519.sign(message, secret)] : [owner], message)); };
  return { env, review, signed };
}
const limit = (units: number): SolanaInstruction => ({ programId: profile.programs.computeBudget, accounts: [], data: Uint8Array.from([2, ...u32Bytes(units)]) });
const price = (value: bigint): SolanaInstruction => ({ programId: profile.programs.computeBudget, accounts: [], data: Uint8Array.from([3, ...u64Bytes(value)]) });
function rewritten(review: MeteoraLiquidityReview, edit: (list: SolanaInstruction[]) => SolanaInstruction[]): Uint8Array {
  const parsed = parseMessageV0(fromBase64(review.message));
  return serializeMessageV0(compileMessageV0(review.owner, edit(decompileMessageV0(parsed, {})), parsed.blockhash, {}));
}

describe('the network fee of a Meteora position on Solana mainnet', () => {
  it('without a reviewed price, as before this build, what Phantom returns is refused every time', async () => {
    const { review, signed } = await reviewed(), message = rewritten(review, ([units, , ...rest]) => [units!, ...rest]);
    const { maximumFeeLamports: _ceiling, ...rest } = review; void _ceiling;
    const older = { ...rest, message: toBase64(message) }, unsigned = toBase64(serializeSignedTransaction([null, null], message)), changed = applyMockedPhantomPriorityFee(unsigned);
    expect(changed).not.toBe(unsigned);
    expect(() => verifySignedOrcaLiquidityTransaction(older, signed(parseTransaction(fromBase64(changed, 2048)).message))).toThrow('ORCA_LIQUIDITY_TRANSACTION_CHANGED');
  });
  it.each(['OPEN', 'COLLECT'] as const)('%s carries the reviewed price, so Phantom changes nothing, and states its ceiling', async operation => {
    const { review, signed } = await reviewed(operation), signers = review.signers.length;
    expect(review.instructionSummary.slice(0, 2)).toEqual([expect.objectContaining({ name: 'set_compute_unit_limit' }), expect.objectContaining({ name: 'set_compute_unit_price' })]);
    expect(profile.computeUnitPriceMicroLamports).toBe(SOLANA_MAINNET_TRANSFER.computeUnitPriceMicroLamports);
    expect(applyMockedPhantomPriorityFee(review.unsignedTransaction)).toBe(review.unsignedTransaction);
    expect(verifySignedOrcaLiquidityTransaction(review, signed(fromBase64(review.message))).walletGuard).toBeUndefined();
    expect(review.estimatedFeeLamports).toBe(orcaLiquidityFee(signers, review.computeUnitLimit, profile.computeUnitPriceMicroLamports));
    expect(review.maximumFeeLamports).toBe(MAXIMUM[operation]);
    expect(review.policy.gasBudgets[0]!.maximumAmount).toBe((BigInt(MAXIMUM[operation]) + BigInt(review.estimatedRentLamports)).toString());
    expect(() => assertMeteoraLiquidityReview(review, workflow, review.owner, HEIGHT, NOW)).not.toThrow();
    const { commitment: _commitment, ...content } = { ...review, maximumFeeLamports: '2900000' }; void _commitment;
    expect(() => assertMeteoraLiquidityReview({ ...content, commitment: solanaSwapHash(content) } as MeteoraLiquidityReview, workflow, review.owner, HEIGHT, NOW)).toThrow('ORCA_LIQUIDITY_AUTHORIZATION_INVALID');
  });
  it('names the missing SOL when the wallet cannot pay the ceiling, before any Review exists', async () => {
    const { env } = await reviewed(), exact = 5_000_000n + env.positionRent + env.tokenRent + 290_000n;
    await expect(reviewed('OPEN', exact)).resolves.toBeTruthy();
    await expect(reviewed('OPEN', exact - 1n)).rejects.toThrow('ORCA_LIQUIDITY_INSUFFICIENT_SOL');
  });
  it('accepts the fee a wallet sets up to the ceiling, with Lighthouse checks too, and refuses one step past it', async () => {
    const { review, signed } = await reviewed(), units = review.computeUnitLimit, most = 280_000n * 1_000_000n / BigInt(units);
    const at = (value: bigint, extra: SolanaInstruction[] = []) => verifySignedOrcaLiquidityTransaction(review, signed(rewritten(review, ([, , ...rest]) => [limit(units), price(value), ...rest, ...extra]))).walletGuard!;
    expect(at(375_000n).fee).toEqual({ unitLimit: units, unitPrice: '375000', lamports: orcaLiquidityFee(2, units, '375000') });
    expect(at(375_000n, mockedPhantomGuardInstructions(review.owner, { lamportsAtLeast: 1n })).instructions.length).toBeGreaterThan(0);
    expect(BigInt(at(most).fee!.lamports)).toBeLessThanOrEqual(290_000n);
    expect(() => at(most + 20n)).toThrow('ORCA_LIQUIDITY_TRANSACTION_CHANGED');
  });
  it('refuses every other change, whatever the fee', async () => {
    const { review, signed } = await reviewed(), units = review.computeUnitLimit, fee = [limit(units), price(375_000n)], stranger = createMockedSolanaWallet().owner;
    const cases: Record<string, (list: SolanaInstruction[]) => SolanaInstruction[]> = {
      'more SOL in': ([, , ata, transfer, ...rest]) => [...fee, ata!, { ...transfer!, data: Uint8Array.from([...u32Bytes(2), ...u64Bytes(6_000_000n)]) }, ...rest],
      'another deposit': ([, , ...rest]) => [...fee, ...rest.map(ix => ix.programId === profile.programs.dlmm && ix.data.length > 60 ? { ...ix, data: ix.data.map((byte, i) => i === 16 ? byte ^ 1 : byte) } : ix)],
      'an instruction removed': ([, , ...rest]) => [...fee, ...rest.slice(0, -1)],
      'a transfer added': ([, , ...rest]) => [...fee, ...rest, { programId: profile.programs.system, accounts: [{ pubkey: review.owner, isSigner: true, isWritable: true }, { pubkey: stranger, isSigner: false, isWritable: true }], data: Uint8Array.from([...u32Bytes(2), ...u64Bytes(1n)]) }],
      'a lower limit': ([, , ...rest]) => [limit(units - 1), price(200_000n), ...rest],
      'the price removed': ([, , ...rest]) => [limit(units), ...rest],
    };
    for (const [name, edit] of Object.entries(cases)) expect(() => verifySignedOrcaLiquidityTransaction(review, signed(rewritten(review, edit))), name).toThrow('ORCA_LIQUIDITY_TRANSACTION_CHANGED');
  });
});
