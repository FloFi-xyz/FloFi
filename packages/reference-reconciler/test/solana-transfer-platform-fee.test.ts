// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-INTEGRATED-FEE-UX-POLISH-001 (WS01): the FloFi platform fee inside the owner's one Solana transfer transaction, end to end on the
 * deterministic MOCKED cluster (nothing reaches a public network): simulate with the leg → the owner's one signature → one landing → independent
 * reconciliation. The recipient receives exactly the amount, the treasury exactly the fee, the owner pays both plus the network fee, and the
 * reconciled observation is the only place a collected fee is proven.
 */
import { describe, expect, it } from 'vitest';
import { createSolanaTransferNode, type SemanticWorkflow, type SolanaTransferToken } from '@defi-workflow-engine/workflow-contracts';
import { SOLANA_MAINNET_TRANSFER, SOLANA_MAINNET_TOKENS } from '@defi-workflow-engine/action-registry';
import { createMockedSolanaTransferChain, createMockedSolanaWallet, decompileMessageV0, fromBase64, parseMessageV0, parseTransaction, simulateSolanaTransfer,
  SolanaPlatformFeeRefusal, verifySignedSolanaTransfer, type SolanaTransferReview } from '@defi-workflow-engine/reference-compiler';
import { reconcileSolanaTransferAttempt } from '../src/solana-transfer.js';

const P = SOLANA_MAINNET_TRANSFER.programs, USDC = SOLANA_MAINNET_TOKENS.USDC, CHAIN = SOLANA_MAINNET_TRANSFER.chain;
const NOW = Date.parse('2026-11-29T12:00:00.000Z');
const POLICY = 'flofi-platform-fee/v3-80bps-integrated';
const usdc: SolanaTransferToken = { mint: USDC.mint, decimals: 6, program: 'spl-token' };
const workflow = (recipient: string, amount: string, token: SolanaTransferToken | null = null): SemanticWorkflow =>
  ({ schemaVersion: '1.0.0', workflowId: 'workflow-transfer', revision: 1, resourceEdges: [], nodes: [createSolanaTransferNode('node-002', { chain: CHAIN, amount, recipient, token })] });
function setup() {
  const chain = createMockedSolanaTransferChain({}), owner = createMockedSolanaWallet(), recipient = createMockedSolanaWallet().owner, treasury = createMockedSolanaWallet().owner;
  chain.fundWallet(owner.owner, 2_000_000_000n); chain.fundWallet(recipient, 5_000_000n); chain.fundWallet(treasury, 1_000_000_000n);
  chain.createMint(USDC.mint, { decimals: 6 });
  return { chain, owner, recipient, treasury };
}
const instructionsOf = (review: SolanaTransferReview) => decompileMessageV0(parseMessageV0(parseTransaction(fromBase64(review.unsignedTransaction, 2048)).message), {});
async function land(chain: ReturnType<typeof setup>['chain'], review: SolanaTransferReview, sign: (b: string) => string) {
  const signed = verifySignedSolanaTransfer(review, sign(review.unsignedTransaction));
  const signature = await chain.rpc('sendTransaction', [signed.transaction, { encoding: 'base64' }]) as string;
  return { signature, transaction: signed.transaction };
}
const balance = async (chain: ReturnType<typeof setup>['chain'], account: string) =>
  BigInt(((await chain.rpc('getMultipleAccounts', [[account], { encoding: 'base64' }])) as { value: ({ lamports: number } | null)[] }).value[0]?.lamports ?? 0);

describe('Solana transfer with the integrated FloFi platform fee', () => {
  it('SOL: one System transfer to the recipient, one to the treasury, one signature; the reconciled observation proves the fee', async () => {
    const { chain, owner, recipient, treasury } = setup();
    const review = await simulateSolanaTransfer(workflow(recipient, '100000000'), owner.owner, chain.rpc, NOW, { platformFee: { treasury, amount: '800000', policyId: POLICY } });
    expect(review.platformFee).toEqual({ policyId: POLICY, treasury, amount: '800000', asset: { mint: null, decimals: 9, program: 'native' }, treasuryAccount: null,
      tokenProgramId: null, treasuryBalanceBefore: '1000000000' });
    const ixs = instructionsOf(review);
    expect(ixs.map(ix => ix.programId)).toEqual([P.computeBudget, P.computeBudget, P.system, P.system]);
    expect(ixs[3]!.accounts.map(a => a.pubkey)).toEqual([owner.owner, treasury]);
    expect(Buffer.from(ixs[3]!.data).toString('hex')).toBe('02000000' + '00350c0000000000');
    // The fee is an allowlisted recipient and a reviewed fee budget; the owner's spend limit is the amount plus the fee (never more).
    expect(review.policy.allowlists.recipients).toEqual([{ chainId: CHAIN, address: recipient }, { chainId: CHAIN, address: treasury }]);
    expect(review.manifest.feeBudgets).toEqual([{ asset: { chainId: CHAIN, nativeId: 'SOL', decimals: 9 }, maximumAmount: '800000' }]);
    expect(review.manifest.spendLimits[0]).toMatchObject({ maximumAmount: '100800000' });
    const ownerBefore = await balance(chain, owner.owner), recipientBefore = await balance(chain, recipient);
    const { signature, transaction } = await land(chain, review, b => owner.sign(b));
    expect(await balance(chain, recipient) - recipientBefore).toBe(100_000_000n);
    expect(await balance(chain, treasury)).toBe(1_000_800_000n);
    expect(ownerBefore - await balance(chain, owner.owner)).toBe(100_800_000n + BigInt(review.estimatedFeeLamports));
    const observed = await reconcileSolanaTransferAttempt(review, { signature, transaction }, chain.rpc);
    expect(observed).toMatchObject({ verdict: 'RECONCILED', amountSent: '100000000', amountReceived: '100000000',
      platformFee: { policyId: POLICY, treasury, treasuryAccount: null, amount: '800000', signature, verified: true } });
  });

  it('USDC: TransferChecked to the recipient and to the treasury\'s existing token account from the same source', async () => {
    const { chain, owner, recipient, treasury } = setup();
    const source = chain.fundToken(owner.owner, USDC.mint, 200_000_000n), treasuryAccount = chain.fundToken(treasury, USDC.mint, 5n);
    const review = await simulateSolanaTransfer(workflow(recipient, '100000000', usdc), owner.owner, chain.rpc, NOW, { platformFee: { treasury, amount: '800000', policyId: POLICY } });
    expect(review.platformFee).toMatchObject({ treasuryAccount, tokenProgramId: P.token, asset: { mint: USDC.mint, decimals: 6, program: 'spl-token' }, treasuryBalanceBefore: '5' });
    const ixs = instructionsOf(review);
    expect(ixs.map(ix => ix.programId)).toEqual([P.computeBudget, P.computeBudget, P.associatedToken, P.token, P.token]);
    expect(ixs[4]!.accounts.map(a => a.pubkey)).toEqual([source, USDC.mint, treasuryAccount, owner.owner]);
    const { signature, transaction } = await land(chain, review, b => owner.sign(b));
    const observed = await reconcileSolanaTransferAttempt(review, { signature, transaction }, chain.rpc);
    expect(observed).toMatchObject({ verdict: 'RECONCILED', amountSent: '100000000', amountReceived: '100000000', token: { sourceBefore: '200000000', sourceAfter: '99200000' },
      platformFee: { treasuryAccount, amount: '800000', asset: { mint: USDC.mint }, verified: true } });
  });

  it('refuses a leg it cannot collect exactly: a treasury that is a party, a missing treasury account, or a source that covers only the amount', async () => {
    const { chain, owner, recipient, treasury } = setup();
    const fee = (to: string) => ({ platformFee: { treasury: to, amount: '800000', policyId: POLICY } });
    await expect(simulateSolanaTransfer(workflow(recipient, '100000000'), owner.owner, chain.rpc, NOW, fee(recipient))).rejects.toThrow('PLATFORM_FEE_TREASURY_IS_PARTY');
    await expect(simulateSolanaTransfer(workflow(recipient, '100000000'), owner.owner, chain.rpc, NOW, fee(owner.owner))).rejects.toThrow('PLATFORM_FEE_TREASURY_IS_PARTY');
    const absent = createMockedSolanaWallet().owner;
    await expect(simulateSolanaTransfer(workflow(recipient, '100000000'), owner.owner, chain.rpc, NOW, fee(absent))).rejects.toBeInstanceOf(SolanaPlatformFeeRefusal);
    chain.fundToken(owner.owner, USDC.mint, 100_000_000n);
    // The treasury holds no USDC account: never created at the owner's expense.
    await expect(simulateSolanaTransfer(workflow(recipient, '100000000', usdc), owner.owner, chain.rpc, NOW, fee(treasury))).rejects.toThrow(/PLATFORM_FEE_TREASURY_ACCOUNT_UNAVAILABLE|INSUFFICIENT_TOKEN_BALANCE/);
    chain.fundToken(treasury, USDC.mint, 0n);
    // Exactly the amount, not the amount plus the fee: the transfer is never silently reduced.
    await expect(simulateSolanaTransfer(workflow(recipient, '100000000', usdc), owner.owner, chain.rpc, NOW, fee(treasury))).rejects.toThrow('SOLANA_TRANSFER_INSUFFICIENT_TOKEN_BALANCE');
    await expect(simulateSolanaTransfer(workflow(recipient, '100000000'), owner.owner, chain.rpc, NOW, { platformFee: { treasury, amount: '0', policyId: POLICY } }))
      .rejects.toThrow('PLATFORM_FEE_AMOUNT_INVALID');
  });

  it('a landed transaction whose treasury credit differs from the Review never reconciles as collected', async () => {
    const { chain, owner, recipient, treasury } = setup();
    const review = await simulateSolanaTransfer(workflow(recipient, '100000000'), owner.owner, chain.rpc, NOW, { platformFee: { treasury, amount: '800000', policyId: POLICY } });
    const { signature, transaction } = await land(chain, review, b => owner.sign(b));
    // The same landed bytes, reconciled against a Review that claims a larger fee: the treasury delta does not match (fails closed, DIVERGENT).
    const tampered = { ...review, platformFee: { ...review.platformFee!, amount: '900000' } };
    const observed = await reconcileSolanaTransferAttempt(tampered, { signature, transaction }, chain.rpc);
    expect(observed.verdict).toBe('DIVERGENT');
    expect(observed.platformFee).toBeUndefined();
  });
});
