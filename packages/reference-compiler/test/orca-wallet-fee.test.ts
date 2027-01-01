// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest';
import { ed25519 } from '@noble/curves/ed25519.js';
import { createConcentratedLiquidityNode, type SemanticWorkflow } from '@defi-workflow-engine/workflow-contracts';
import { ORCA_WHIRLPOOLS_MAINNET_LIQUIDITY as mainnet, SOLANA_MAINNET_TRANSFER } from '@defi-workflow-engine/action-registry';
import { assertOrcaLiquidityReview, base58Encode, compileMessageV0, createMockedSolanaDevnetOrca, createMockedSolanaWallet, decompileMessageV0, fromBase64, orcaLiquidityFee, parseMessageV0, parseTransaction,
  serializeMessageV0, serializeSignedTransaction, simulateOrcaLiquidity, toBase64, u32Bytes, u64Bytes, verifySignedOrcaLiquidityTransaction, type OrcaLiquidityReview, type SolanaInstruction } from '../src/index.js';
import { applyMockedPhantomPriorityFee } from '../src/jupiter-mock.js';
import { mockedPhantomGuardInstructions } from '../src/lighthouse-mock.js';
import { verifySolanaWalletGuard } from '../src/solana-wallet-guard.js';

/**
 * KAN-163: Phantom on an Orca Whirlpools OPEN on mainnet (0.005 SOL and 0.3 USDC). MOCKED loopback of the verified pool: nothing here is mainnet evidence.
 * The reported change was a price of 375,000 micro-lamports per compute unit on a transaction that carried none.
 */
const NOW = Date.parse('2026-10-13T12:00:00.000Z'), BUDGET = 'ComputeBudget111111111111111111111111111111';
const workflow: SemanticWorkflow = { schemaVersion: '1.0.0', workflowId: 'w', revision: 1, resourceEdges: [], nodes: [createConcentratedLiquidityNode('node-002', { chain: mainnet.chain,
  token0: { chainId: mainnet.chain, address: mainnet.token0.mint, decimals: 9 }, token1: { chainId: mainnet.chain, address: mainnet.token1.mint, decimals: 6 }, amount0Max: '5000000', amount1Max: '300000',
  amount0Min: '0', amount1Min: '0', tickLower: -39104, tickUpper: -36992, feeTier: mainnet.feeTier, slippageBps: 100, protocols: ['orca-whirlpools'], recipient: null,
  positionAsset: { chainId: mainnet.chain, address: mainnet.programs.whirlpool, decimals: 0 } })] };
async function open(lamports = 3_000_000_000n) {
  const env = createMockedSolanaDevnetOrca({ liquidityProfile: mainnet }), wallet = createMockedSolanaWallet(), secret = ed25519.utils.randomSecretKey();
  env.fund(wallet.owner, lamports, 50_000_000n);
  const review = await simulateOrcaLiquidity(workflow, wallet.owner, { operation: 'OPEN', positionMint: base58Encode(ed25519.getPublicKey(secret)) }, env.rpc, NOW);
  const signed = (message: Uint8Array) => { const owner = parseTransaction(fromBase64(wallet.sign(toBase64(serializeSignedTransaction([null, null], message))), 2048)).signatures[0]!;
    return toBase64(serializeSignedTransaction([owner, ed25519.sign(message, secret)], message)); };
  return { env, wallet, review, signed };
}
const limit = (units: number): SolanaInstruction => ({ programId: BUDGET, accounts: [], data: Uint8Array.from([2, ...u32Bytes(units)]) });
const price = (value: bigint): SolanaInstruction => ({ programId: BUDGET, accounts: [], data: Uint8Array.from([3, ...u64Bytes(value)]) });
/** The reviewed message with its instructions rewritten, as a wallet returns it. */
function rewritten(review: OrcaLiquidityReview, edit: (list: SolanaInstruction[]) => SolanaInstruction[]): Uint8Array {
  const parsed = parseMessageV0(fromBase64(review.message));
  return serializeMessageV0(compileMessageV0(review.owner, edit(decompileMessageV0(parsed, {})), parsed.blockhash, {}));
}

describe('KAN-163: the network fee of an Orca position on Solana mainnet', () => {
  it('carries the reviewed price of FloFi’s other mainnet actions, so the captured Phantom behaviour changes nothing', async () => {
    const { review, signed } = await open();
    expect(mainnet.computeUnitPriceMicroLamports).toBe(SOLANA_MAINNET_TRANSFER.computeUnitPriceMicroLamports);
    expect(review.instructionSummary.slice(0, 2)).toEqual([expect.objectContaining({ name: 'set_compute_unit_limit' }), expect.objectContaining({ name: 'set_compute_unit_price', args: { microLamports: '200000' } })]);
    expect(applyMockedPhantomPriorityFee(review.unsignedTransaction)).toBe(review.unsignedTransaction);
    const accepted = verifySignedOrcaLiquidityTransaction(review, signed(fromBase64(review.message)));
    expect(accepted.walletGuard).toBeUndefined();
    assertOrcaLiquidityReview(review, workflow, review.owner, 380_000_000, NOW);
  });
  it('states the fee it estimates and the ceiling it authorizes, which the authorization policy binds with the deposits', async () => {
    const { review } = await open();
    expect(review.estimatedFeeLamports).toBe(orcaLiquidityFee(2, review.computeUnitLimit, '200000'));
    expect(review.maximumFeeLamports).toBe(orcaLiquidityFee(2, mainnet.maximumComputeUnits, '200000'));
    expect(review.maximumFeeLamports).toBe('90000');
    expect(review.policy.gasBudgets[0]!.maximumAmount).toBe((90_000n + BigInt(review.estimatedRentLamports)).toString());
    expect(() => assertOrcaLiquidityReview({ ...review, maximumFeeLamports: '900000' }, workflow, review.owner, 380_000_000, NOW)).toThrow('ORCA_LIQUIDITY_AUTHORIZATION_INVALID');
  });
  it('refuses the simulation when the wallet cannot pay the ceiling, before any Review exists', async () => {
    const { review } = await open(), residual = BigInt(review.simulationResult.pre.ownerLamports) - BigInt(review.simulationResult.post.ownerLamports);
    // Enough for the estimated fee and everything else at the end, not for the fee at its ceiling while the temporary account is open.
    await expect(open(residual)).rejects.toThrow('ORCA_LIQUIDITY_SIMULATION_FAILED');
  });
  it('accepts the fee a wallet sets inside the ceiling, at its real cost, with Lighthouse checks too', async () => {
    const { review, signed } = await open(), units = review.computeUnitLimit;
    const raised = verifySignedOrcaLiquidityTransaction(review, signed(rewritten(review, ([, , ...rest]) => [limit(units), price(375_000n), ...rest])));
    expect(raised.walletGuard).toMatchObject({ instructions: [], fee: { unitLimit: units, unitPrice: '375000', lamports: orcaLiquidityFee(2, units, '375000') } });
    const guarded = verifySignedOrcaLiquidityTransaction(review, signed(rewritten(review, ([, , ...rest]) => [limit(units + 5_000), price(375_000n), ...rest, ...mockedPhantomGuardInstructions(review.owner, { lamportsAtLeast: 1n })])));
    expect(guarded.walletGuard?.fee).toEqual({ unitLimit: units + 5_000, unitPrice: '375000', lamports: orcaLiquidityFee(2, units + 5_000, '375000') });
    expect(guarded.walletGuard?.instructions.length).toBeGreaterThan(0);
  });
  it('accepts the ceiling to the lamport and refuses one step past it', async () => {
    const { review, signed } = await open(), units = review.computeUnitLimit, most = 80_000n * 1_000_000n / BigInt(units);
    const at = (value: bigint) => verifySignedOrcaLiquidityTransaction(review, signed(rewritten(review, ([, , ...rest]) => [limit(units), price(value), ...rest])));
    expect(BigInt(at(most).walletGuard!.fee!.lamports)).toBeLessThanOrEqual(90_000n);
    expect(() => at(most + 20n)).toThrow('ORCA_LIQUIDITY_TRANSACTION_CHANGED');
    expect(() => at((1n << 64n) - 1n)).toThrow('ORCA_LIQUIDITY_TRANSACTION_CHANGED');
  });
  it('refuses every other change, whatever the fee', async () => {
    const { review, signed } = await open(), units = review.computeUnitLimit, fee = [limit(units), price(375_000n)], stranger = createMockedSolanaWallet().owner;
    const cases: Record<string, (list: SolanaInstruction[]) => SolanaInstruction[]> = {
      'more SOL in': ([, , ata, transfer, ...rest]) => [...fee, ata!, { ...transfer!, data: Uint8Array.from([...u32Bytes(2), ...u64Bytes(6_000_000n)]) }, ...rest],
      'another recipient': ([, , ata, transfer, ...rest]) => [...fee, ata!, { ...transfer!, accounts: [transfer!.accounts[0]!, { ...transfer!.accounts[1]!, pubkey: stranger }] }, ...rest],
      'an instruction removed': ([, , ...rest]) => [...fee, ...rest.slice(0, -1)],
      'a transfer added': ([, , ...rest]) => [...fee, ...rest, { programId: mainnet.programs.system, accounts: [{ pubkey: review.owner, isSigner: true, isWritable: true }, { pubkey: stranger, isSigner: false, isWritable: true }], data: Uint8Array.from([...u32Bytes(2), ...u64Bytes(1n)]) }],
      'a second price': ([, , ...rest]) => [...fee, price(1n), ...rest],
      'a lower limit': ([, , ...rest]) => [limit(units - 1), price(200_000n), ...rest],
      'the price removed': ([, , ...rest]) => [limit(units), ...rest],
      'the settings swapped': ([, , ...rest]) => [price(375_000n), limit(units), ...rest],
      'the settings moved': ([, , first, ...rest]) => [first!, ...fee, ...rest],
    };
    for (const [name, edit] of Object.entries(cases)) expect(() => verifySignedOrcaLiquidityTransaction(review, signed(rewritten(review, edit))), name).toThrow('ORCA_LIQUIDITY_TRANSACTION_CHANGED');
    // A signature over other bytes than the ones returned is no authorization of the fee either.
    const changed = rewritten(review, ([, , ...rest]) => [...fee, ...rest]), other = parseTransaction(fromBase64(signed(fromBase64(review.message)), 2048)).signatures;
    expect(() => verifySignedOrcaLiquidityTransaction(review, toBase64(serializeSignedTransaction(other, changed)))).toThrow('ORCA_LIQUIDITY_SIGNATURE_INVALID');
  });
  it('a Review without a ceiling, and every flow that states none, still accepts only its own fee', async () => {
    const { review, signed } = await open(), message = rewritten(review, ([, , ...rest]) => [limit(review.computeUnitLimit), price(375_000n), ...rest]);
    const { maximumFeeLamports: _ceiling, ...older } = review; void _ceiling;
    expect(() => verifySignedOrcaLiquidityTransaction(older, signed(message))).toThrow('ORCA_LIQUIDITY_TRANSACTION_CHANGED');
    expect(() => verifySolanaWalletGuard(fromBase64(review.message), message, {})).toThrow('SOLANA_WALLET_GUARD_INSTRUCTIONS_CHANGED');
  });
});
