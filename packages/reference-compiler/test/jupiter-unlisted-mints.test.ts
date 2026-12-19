// SPDX-License-Identifier: AGPL-3.0-only
// CG-005: Jupiter swaps of a Solana token named only by its exact mint (a token from market data). MOCKED loopback chain and Jupiter /build only:
// nothing here reaches a public network, and nothing is signed except by a disposable in-memory test key.
import { describe, expect, it } from 'vitest';
import { createExactInputSwapNode, type SemanticWorkflow } from '@defi-workflow-engine/workflow-contracts';
import { JUPITER_SOLANA_MAINNET as profile, SOLANA_MAINNET_TOKENS as T } from '@defi-workflow-engine/action-registry';
import { fromBase64, parseTransaction, serializeTransaction, toBase64 } from '../src/solana.js';
import { assertJupiterReview, jupiterIntent, simulateJupiterSwap, verifySignedJupiterTransaction, verifyUnlistedMints } from '../src/jupiter.js';
import { createMockedSolanaJupiter, createMockedSolanaWallet, type MockedMint } from '../src/jupiter-mock.js';

const chain = profile.chain, T0 = Date.parse('2026-12-01T12:00:00.000Z');
const BONK = 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263', WIF = 'EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm';
const PROGRAM_2022 = 'FDrY5i5kuadZ1ik8gPS26qjj9Rw9mpufXMegGC2HNSP7', UNINITIALIZED = '8sLbNZoA1cfnvMJLPfp98ZLAnFSYCFApfJKMbiXNLwxj';
const ABSENT = 'Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE';
const MINTS: MockedMint[] = [{ mint: BONK, decimals: 5, priceMicroUsd: 20n }, { mint: WIF, decimals: 6, priceMicroUsd: 1_500_000n },
  { mint: PROGRAM_2022, decimals: 6, priceMicroUsd: 1_000_000n, program: 'token-2022' }, { mint: UNINITIALIZED, decimals: 6, priceMicroUsd: 1_000_000n, initialized: false }];
type Side = { address: string; decimals: number };
const listed = (symbol: 'SOL' | 'USDC' | 'USDT'): Side => ({ address: T[symbol].mint, decimals: T[symbol].decimals });
const unlisted = (address: string, decimals: number): Side => ({ address, decimals });
function workflow(input: Side, output: Side, amount: string): SemanticWorkflow {
  return { schemaVersion: '1.0.0', workflowId: 'workflow-local', revision: 1, resourceEdges: [], nodes: [createExactInputSwapNode('node-002', { chain,
    input: { chainId: chain, ...input }, output: { chainId: chain, ...output }, amount, slippageBps: 100, protocols: ['jupiter'], maximumAmount: '1000000000000' })] };
}
function setup(options: Parameters<typeof createMockedSolanaJupiter>[0] = {}) {
  const env = createMockedSolanaJupiter({ mints: MINTS, ...options }), wallet = createMockedSolanaWallet();
  env.fund(wallet.owner, 2_000_000_000n, { USDC: 50_000_000n, [BONK]: 1_000_000_000n });
  return { env, wallet };
}

describe('Jupiter swaps of an exact unlisted mint, verified on chain before any route is used', () => {
  it('swaps USDC into an unlisted classic SPL mint: exact mint and decimals through quote, simulation, Review and the signature check', async () => {
    const { env, wallet } = setup(), wf = workflow(listed('USDC'), unlisted(BONK, 5), '10000000');
    const review = await simulateJupiterSwap(wf, wallet.owner, env.http, env.rpc, T0);
    expect(env.state.sent).toEqual([]);
    expect(env.state.queries[0]).toMatchObject({ inputMint: T.USDC.mint, outputMint: BONK, amount: '10000000' });
    expect(review.output).toEqual({ symbol: 'DezX…B263', mint: BONK, decimals: 5 });
    expect(review.simulationResult).toMatchObject({ inputSpent: '10000000', outputReceived: review.quote.outAmount });
    // The existing Review guard and signature boundary, unchanged: only the reviewed bytes signed by the owner pass.
    const now = T0 + 10_000;
    expect(() => assertJupiterReview(review, wf, wallet.owner, env.state.blockHeight, now)).not.toThrow();
    expect(() => assertJupiterReview(review, workflow(listed('USDC'), unlisted(WIF, 6), '10000000'), wallet.owner, env.state.blockHeight, now)).toThrow('JUPITER_SEMANTIC_REVISION_CHANGED');
    const signed = wallet.sign(review.unsignedTransaction);
    expect(() => verifySignedJupiterTransaction(review, signed)).not.toThrow();
    const { signatures, message } = parseTransaction(fromBase64(signed, 2048)), changed = Uint8Array.from(message);
    changed[changed.length - 1] ^= 1;
    expect(() => verifySignedJupiterTransaction(review, toBase64(serializeTransaction(signatures[0]!, changed)))).toThrow('JUPITER_TRANSACTION_CHANGED');
    expect(() => verifySignedJupiterTransaction(review, createMockedSolanaWallet().sign(review.unsignedTransaction))).toThrow('JUPITER_SIGNATURE_INVALID');
  });

  it('swaps native SOL into an unlisted mint with the existing exact wrap, and sells an unlisted mint for USDC', async () => {
    const { env, wallet } = setup();
    const buy = await simulateJupiterSwap(workflow(listed('SOL'), unlisted(WIF, 6), '100000000'), wallet.owner, env.http, env.rpc, T0);
    expect(buy.inspection.wrappedSolAccount).not.toBeNull();
    expect(buy.simulationResult.inputSpent).toBe('100000000');
    expect(buy.output).toMatchObject({ mint: WIF, decimals: 6 });
    const sell = await simulateJupiterSwap(workflow(unlisted(BONK, 5), listed('USDC'), '500000000'), wallet.owner, env.http, env.rpc, T0);
    expect(sell.input).toMatchObject({ mint: BONK, decimals: 5 });
    expect(sell.simulationResult).toMatchObject({ inputSpent: '500000000', outputReceived: sell.quote.outAmount });
  });

  it('swaps between two unlisted mints, each read on chain', async () => {
    const { env, wallet } = setup();
    const reads: string[][] = [];
    const rpc: typeof env.rpc = (method, params) => { if (method === 'getMultipleAccounts') reads.push(params[0] as string[]); return env.rpc(method, params); };
    const review = await simulateJupiterSwap(workflow(unlisted(BONK, 5), unlisted(WIF, 6), '500000000'), wallet.owner, env.http, rpc, T0);
    expect(review.input.mint).toBe(BONK); expect(review.output.mint).toBe(WIF);
    expect(reads[0]).toEqual([BONK, WIF]);
  });

  it('refuses a Token-2022 mint, a mint that does not exist, an uninitialized mint and decimals the chain does not hold, before using any route', async () => {
    const { env, wallet } = setup();
    const refused = (output: Side) => simulateJupiterSwap(workflow(listed('USDC'), output, '10000000'), wallet.owner, env.http, env.rpc, T0);
    await expect(refused(unlisted(PROGRAM_2022, 6))).rejects.toThrow('SOLANA_TOKEN_PROGRAM_UNSUPPORTED');
    await expect(refused(unlisted(ABSENT, 6))).rejects.toThrow('SOLANA_MINT_NOT_FOUND');
    await expect(refused(unlisted(UNINITIALIZED, 6))).rejects.toThrow('SOLANA_MINT_INVALID');
    await expect(refused(unlisted(BONK, 6))).rejects.toThrow('SOLANA_MINT_DECIMALS_MISMATCH');
    // A listed mint written with other decimals is no token at all.
    expect(() => jupiterIntent(workflow(listed('USDC'), unlisted(T.SOL.mint, 6), '10000000'), wallet.owner)).toThrow('SOLANA_MINT_UNSUPPORTED');
    expect(env.state.sent).toEqual([]);
  });

  it('returns Jupiter\'s own answer when it has no route, and an exact balance code for an unlisted input', async () => {
    const { env, wallet } = setup();
    const noRoute: typeof env.http = async () => { throw new Error('JUPITER_NO_ROUTE'); };
    await expect(simulateJupiterSwap(workflow(listed('USDC'), unlisted(BONK, 5), '10000000'), wallet.owner, noRoute, env.rpc, T0)).rejects.toThrow('JUPITER_NO_ROUTE');
    await expect(simulateJupiterSwap(workflow(unlisted(BONK, 5), listed('USDC'), '2000000000'), wallet.owner, env.http, env.rpc, T0)).rejects.toThrow('JUPITER_INSUFFICIENT_TOKEN');
    await expect(simulateJupiterSwap(workflow(listed('USDC'), listed('SOL'), '60000000'), wallet.owner, env.http, env.rpc, T0)).rejects.toThrow('JUPITER_INSUFFICIENT_USDC');
  });

  it('reads nothing more for listed tokens: SOL, USDC and USDT swaps keep their pinned identity', async () => {
    const never: Parameters<typeof verifyUnlistedMints>[0] = async () => { throw new Error('unexpected read'); };
    await expect(verifyUnlistedMints(never, { input: T.USDC, output: T.SOL })).resolves.toBeUndefined();
    await expect(verifyUnlistedMints(never, { input: T.USDT, output: T.USDC })).resolves.toBeUndefined();
    const { env, wallet } = setup();
    const review = await simulateJupiterSwap(workflow(listed('USDC'), listed('USDT'), '1000000'), wallet.owner, env.http, env.rpc, T0);
    expect(review.output).toEqual({ symbol: 'USDT', mint: T.USDT.mint, decimals: 6 });
  });
});

describe('BUILD-NORA-001: the listed BRS mint is still read from the chain before any route (not part of the pinned slot read)', () => {
  const BRS: Side = { address: T.BRS.mint, decimals: 6 };
  const withBrs = (program?: 'token-2022') => setup({ mints: [...MINTS, { mint: T.BRS.mint, decimals: 6, priceMicroUsd: 175_000n, ...program ? { program } : {} }] });
  it('reads the BRS mint (and only it) on chain; SOL, USDC and USDT stay unread', async () => {
    const never: Parameters<typeof verifyUnlistedMints>[0] = async () => { throw new Error('unexpected read'); };
    await expect(verifyUnlistedMints(never, { input: T.USDC, output: T.BRS })).rejects.toThrow('unexpected read');
    await expect(verifyUnlistedMints(never, { input: T.BRS, output: T.SOL })).rejects.toThrow('unexpected read');
  });
  it('swaps USDC into BRS with its exact mint, 6 decimals and listed symbol through quote, simulation and Review', async () => {
    const { env, wallet } = withBrs(), wf = workflow(listed('USDC'), BRS, '10000000');
    const review = await simulateJupiterSwap(wf, wallet.owner, env.http, env.rpc, T0);
    expect(env.state.sent).toEqual([]);
    expect(env.state.queries[0]).toMatchObject({ inputMint: T.USDC.mint, outputMint: T.BRS.mint, amount: '10000000' });
    expect(review.output).toEqual({ symbol: 'BRS', mint: T.BRS.mint, decimals: 6 });
    expect(() => assertJupiterReview(review, wf, wallet.owner, env.state.blockHeight, T0 + 10_000)).not.toThrow();
  });
  it('refuses BRS if the chain ever reports another token program for its mint', async () => {
    const { env, wallet } = withBrs('token-2022');
    await expect(simulateJupiterSwap(workflow(listed('USDC'), BRS, '10000000'), wallet.owner, env.http, env.rpc, T0)).rejects.toThrow('SOLANA_TOKEN_PROGRAM_UNSUPPORTED');
  });
});
