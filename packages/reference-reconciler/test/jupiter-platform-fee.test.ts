// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-INTEGRATED-FEE-UX-POLISH-001 (WS01): the FloFi platform fee deducted from a Jupiter swap's gross amount inside the owner's one
 * transaction, on the MOCKED Jupiter cluster (nothing reaches a public network). 100 USDC → fee 0.80 USDC to the treasury, the swap spends 99.20
 * USDC, the wallet's total debit is exactly the 100 USDC the owner entered; the reconciled observation is the only proof of collection.
 */
import { describe, expect, it } from 'vitest';
import { createExactInputSwapNode, type SemanticWorkflow } from '@defi-workflow-engine/workflow-contracts';
import { JUPITER_SOLANA_MAINNET as profile, SOLANA_MAINNET_TOKENS as T, createMockedSolanaJupiter, createMockedSolanaWallet, simulateJupiterSwap,
  SolanaPlatformFeeRefusal, verifySignedJupiterTransaction, type SolanaTokenSymbol } from '@defi-workflow-engine/reference-compiler';
import { reconcileJupiterAttempt } from '../src/jupiter.js';

const POLICY = 'flofi-platform-fee/v3-80bps-integrated';
const workflow = (from: SolanaTokenSymbol, to: SolanaTokenSymbol, amount: string): SemanticWorkflow => ({ schemaVersion: '1.0.0', workflowId: 'w', revision: 1, resourceEdges: [],
  nodes: [createExactInputSwapNode('node-002', { chain: profile.chain, input: { chainId: profile.chain, address: T[from].mint, decimals: T[from].decimals },
    output: { chainId: profile.chain, address: T[to].mint, decimals: T[to].decimals }, amount, slippageBps: 50, protocols: ['jupiter'], maximumAmount: T[from].maximumAmount })] });
function setup() {
  const env = createMockedSolanaJupiter(), wallet = createMockedSolanaWallet(), treasury = createMockedSolanaWallet().owner;
  env.fund(wallet.owner, 3_000_000_000n, { USDC: 150_000_000n });
  env.fund(treasury, 1_000_000_000n, { USDC: 7n });
  return { env, wallet, treasury };
}

describe('Jupiter swap with the integrated FloFi platform fee (gross budget)', () => {
  it('USDC → SOL: Jupiter swaps the net amount, the treasury receives the fee, the wallet\'s total input debit is the gross amount', async () => {
    const { env, wallet, treasury } = setup();
    const review = await simulateJupiterSwap(workflow('USDC', 'SOL', '100000000'), wallet.owner, env.http, env.rpc, Date.now(),
      { platformFee: { treasury, amount: '800000', policyId: POLICY } });
    // The provider was asked for the net amount, with a smaller account budget (room for the leg).
    expect(env.state.queries.at(-1)).toMatchObject({ amount: '99200000', maxAccounts: '56' });
    expect(review).toMatchObject({ amount: '100000000', quote: { inAmount: '99200000' }, platformFee: { policyId: POLICY, treasury, amount: '800000',
      asset: { mint: T.USDC.mint, decimals: 6, program: 'spl-token' }, treasuryAccount: env.ata(treasury, T.USDC.mint), treasuryBalanceBefore: '7' } });
    expect(review.manifest.feeBudgets).toEqual([{ asset: expect.objectContaining({ address: T.USDC.mint }), maximumAmount: '800000' }]);
    expect(review.policy.allowlists.recipients).toContainEqual({ chainId: profile.chain, address: treasury });
    const attempt = verifySignedJupiterTransaction(review, wallet.sign(review.unsignedTransaction));
    await env.rpc('sendTransaction', [attempt.transaction, { encoding: 'base64' }]);
    expect(env.state.tokens.get(env.ata(treasury, T.USDC.mint))!.amount).toBe(800_007n);
    expect(env.state.tokens.get(env.ata(wallet.owner, T.USDC.mint))!.amount).toBe(50_000_000n);
    const observed = await reconcileJupiterAttempt(review, attempt, env.rpc);
    expect(observed).toMatchObject({ verdict: 'RECONCILED', inputSpent: '100000000', platformFee: { treasury, amount: '800000', signature: attempt.signature, verified: true } });
  });

  it('SOL → USDC: the fee is a System transfer of SOL to the treasury wallet', async () => {
    const { env, wallet, treasury } = setup();
    const review = await simulateJupiterSwap(workflow('SOL', 'USDC', '1000000000'), wallet.owner, env.http, env.rpc, Date.now(),
      { platformFee: { treasury, amount: '8000000', policyId: POLICY } });
    expect(review).toMatchObject({ quote: { inAmount: '992000000' }, platformFee: { asset: { mint: null, program: 'native' }, treasuryAccount: null } });
    const attempt = verifySignedJupiterTransaction(review, wallet.sign(review.unsignedTransaction));
    await env.rpc('sendTransaction', [attempt.transaction, { encoding: 'base64' }]);
    expect(env.state.lamports.get(treasury)).toBe(1_008_000_000n);
    expect(await reconcileJupiterAttempt(review, attempt, env.rpc)).toMatchObject({ verdict: 'RECONCILED', inputSpent: '1000000000',
      platformFee: { amount: '8000000', asset: { program: 'native' } } });
  });

  it('refuses a leg it cannot collect exactly: no treasury token account, a fee not below the amount', async () => {
    const { env, wallet } = setup();
    const empty = createMockedSolanaWallet().owner;
    env.fund(empty, 1_000_000_000n);
    await expect(simulateJupiterSwap(workflow('USDC', 'SOL', '100000000'), wallet.owner, env.http, env.rpc, Date.now(), { platformFee: { treasury: empty, amount: '800000',
      policyId: POLICY } })).rejects.toBeInstanceOf(SolanaPlatformFeeRefusal);
    await expect(simulateJupiterSwap(workflow('USDC', 'SOL', '100'), wallet.owner, env.http, env.rpc, Date.now(), { platformFee: { treasury: empty, amount: '100',
      policyId: POLICY } })).rejects.toThrow('PLATFORM_FEE_AMOUNT_INVALID');
    await expect(simulateJupiterSwap(workflow('USDC', 'SOL', '100000000'), wallet.owner, env.http, env.rpc, Date.now(), { platformFee: { treasury: wallet.owner, amount: '800000',
      policyId: POLICY } })).rejects.toThrow('PLATFORM_FEE_TREASURY_IS_PARTY');
  });

  it('a Review whose leg does not match what landed never reconciles as collected', async () => {
    const { env, wallet, treasury } = setup();
    const review = await simulateJupiterSwap(workflow('USDC', 'SOL', '100000000'), wallet.owner, env.http, env.rpc, Date.now(),
      { platformFee: { treasury, amount: '800000', policyId: POLICY } });
    const attempt = verifySignedJupiterTransaction(review, wallet.sign(review.unsignedTransaction));
    await env.rpc('sendTransaction', [attempt.transaction, { encoding: 'base64' }]);
    const tampered = { ...review, platformFee: { ...review.platformFee!, amount: '700000' } };
    const observed = await reconcileJupiterAttempt(tampered, attempt, env.rpc);
    expect(observed.verdict).toBe('DIVERGENT');
    expect(observed.platformFee).toBeUndefined();
  });
});
