// SPDX-License-Identifier: AGPL-3.0-only
import { ed25519 } from '@noble/curves/ed25519.js';
import { METEORA_DLMM_MAINNET_LIQUIDITY as profile } from '@defi-workflow-engine/action-registry';
import { createConcentratedLiquidityNode, type SemanticWorkflow } from '@defi-workflow-engine/workflow-contracts';
import { describe, expect, it } from 'vitest';
import { base58Encode, fromBase64, parseTransaction, serializeSignedTransaction, toBase64 } from '../../reference-compiler/src/solana.js';
import { createMockedSolanaWallet } from '../../reference-compiler/src/jupiter-mock.js';
import { createMockedMeteoraChain, type MockedMeteoraOptions } from '../../reference-compiler/src/meteora-mock.js';
import { simulateMeteoraLiquidity } from '../../reference-compiler/src/meteora-dlmm.js';
import { createOrcaLiquidityRun, prepareOrcaLiquidityAttempt, recordOrcaLiquiditySignature, validateOrcaLiquidityRun } from '../../reference-executor/src/orca-liquidity.js';
import { buildOrcaLiquidityEvidence, reconcileOrcaLiquidityAttempt } from '../src/index.js';

/** BUILD-FLOFI-CLAIM-AND-YIELD-AUTOMATION-001: what a Meteora transaction really did, read from the finalized one, on a MOCKED loopback. */
const NOW = Date.parse('2026-12-31T12:00:00.000Z'), ACTIVE = -1_050, ID = 'dlmmlp-' + 'b'.repeat(32);
const workflow: SemanticWorkflow = { schemaVersion: '1.0.0', workflowId: 'w', revision: 1, resourceEdges: [], nodes: [createConcentratedLiquidityNode('node-002', { chain: profile.chain,
  token0: { chainId: profile.chain, address: profile.token0.mint, decimals: 9 }, token1: { chainId: profile.chain, address: profile.token1.mint, decimals: 6 }, amount0Max: '50000000', amount1Max: '5000000', amount0Min: '0', amount1Min: '0',
  tickLower: ACTIVE - 20, tickUpper: ACTIVE + 20, feeTier: profile.feeTier, slippageBps: 100, protocols: ['meteora-dlmm'], recipient: null, positionAsset: { chainId: profile.chain, address: profile.programs.dlmm, decimals: 0 } })] };
async function landed(operation: 'OPEN' | 'COLLECT' | 'EXIT', options: MockedMeteoraOptions = {}, between: (env: ReturnType<typeof createMockedMeteoraChain>, address: string) => void = () => undefined) {
  const env = createMockedMeteoraChain(options), wallet = createMockedSolanaWallet(); env.fund(wallet.owner, 3_000_000_000n, 50_000_000n);
  const secret = ed25519.utils.randomSecretKey(), address = operation === 'OPEN' ? base58Encode(ed25519.getPublicKey(secret)) : env.seedPosition({ owner: wallet.owner, tickLower: ACTIVE - 20, tickUpper: ACTIVE + 20, amountX: 400_000_000n, amountY: 42_000_000n, feeX: 1_500_000n, feeY: 210_000n });
  const review = await simulateMeteoraLiquidity(workflow, wallet.owner, { operation, positionMint: address }, env.rpc, NOW);
  between(env, address);
  const { signatures, message } = parseTransaction(fromBase64(wallet.sign(review.unsignedTransaction), 2_048)), transaction = toBase64(serializeSignedTransaction(operation === 'OPEN' ? [signatures[0]!, ed25519.sign(message, secret)] : [signatures[0]!], message));
  const signature = await env.rpc('sendTransaction', [transaction, {}]) as string, attempt = { signature, transaction };
  return { env, wallet, address, review, attempt, seen: () => reconcileOrcaLiquidityAttempt(review, attempt, env.rpc) };
}
describe('a Meteora position on Solana mainnet-beta (MOCKED loopback)', () => {
  it('a deposit that landed is read as what entered, with its evidence', async () => {
    const s = await landed('OPEN'), observation = await s.seen();
    expect(observation).toMatchObject({ verdict: 'RECONCILED', explorer: profile.explorerTx(s.attempt.signature) });
    const run = prepareOrcaLiquidityAttempt({ ...createOrcaLiquidityRun(ID, s.review, 'PUBLIC_MAINNET'), authorization: s.review.commitment }, 1);
    validateOrcaLiquidityRun(run); expect(() => createOrcaLiquidityRun('orcalp-' + 'b'.repeat(32), s.review, 'PUBLIC_MAINNET')).toThrow('ORCA_LIQUIDITY_ID_INVALID');
    expect(() => prepareOrcaLiquidityAttempt(recordOrcaLiquiditySignature(run, s.attempt), 1)).toThrow('ORCA_LIQUIDITY_EXISTING_ATTEMPT_OBSERVE_ONLY');
    const evidence = buildOrcaLiquidityEvidence({ id: run.id, review: s.review, journal: run.journal, provenance: 'MOCKED', ownerInitiated: true, observation, lifecycle: null });
    expect([evidence.evidenceClass, evidence.publicExecution.realFunds]).toEqual(['MOCKED', false]);
  });
  it('a collection is worth what it really paid, also when more was earned after the Review', async () => {
    const s = await landed('COLLECT', {}, (env, address) => env.earn(address, 500_000n, 40_000n)), observation = await s.seen();
    expect(observation.verdict).toBe('RECONCILED'); expect(observation.effects).toMatchObject({ collectedFeesA: '2000000', collectedFeesB: '250000', withdrawnPrincipalA: '0', withdrawnPrincipalB: '0' });
  });
  it('an exit at another price is what it paid then, and the position is gone', async () => {
    const s = await landed('EXIT', {}, env => env.moveTo(ACTIVE + 3)), observation = await s.seen();
    expect(observation.verdict).toBe('RECONCILED'); expect(BigInt(observation.effects!.withdrawnPrincipalA)).toBeLessThan(BigInt(s.review.expected.amountA)); expect(BigInt(observation.effects!.withdrawnPrincipalB)).toBeGreaterThan(BigInt(s.review.expected.amountB));
  });
  it('waits for finality, and a transaction that failed on chain is a failure that moved nothing', async () => {
    const waiting = await landed('COLLECT', { confirmationDelay: 5 }); expect((await waiting.seen()).verdict).toBe('INCONCLUSIVE'); waiting.env.advance(6); expect((await waiting.seen()).verdict).toBe('RECONCILED');
    // Another transaction of the owner's closed the position first.
    const failed = await landed('COLLECT', {}, (env, address) => { env.state.world.positions.delete(address); }), observation = await failed.seen();
    expect([observation.verdict, observation.transactionFailed]).toEqual(['DIVERGENT', true]); expect(observation.effects ?? null).toBeNull();
  });
  it('a node that kept no record of the inner instructions says nothing about it, and the next one that did settles it', async () => {
    const s = await landed('COLLECT'), blind: typeof s.env.rpc = (async (method: string, params: readonly unknown[]) => { const value = await s.env.rpc(method, params) as { meta?: object } | null; return method === 'getTransaction' && value?.meta ? { ...value, meta: { ...value.meta, innerInstructions: null } } : value; }) as never;
    expect(await reconcileOrcaLiquidityAttempt(s.review, s.attempt, blind)).toMatchObject({ verdict: 'INCONCLUSIVE', reason: 'SOLANA_RPC_INVALID' }); expect((await s.seen()).verdict).toBe('RECONCILED');
  });
  it('an event nobody knows is final, and never waited for', async () => {
    const s = await landed('COLLECT'), odd: typeof s.env.rpc = (async (method: string, params: readonly unknown[]) => { const value = await s.env.rpc(method, params) as { meta?: { innerInstructions?: { instructions: { data: string }[] }[] } } | null;
      if (method !== 'getTransaction' || !value?.meta?.innerInstructions) return value; const copy = structuredClone(value); for (const group of copy.meta!.innerInstructions!) for (const ix of group.instructions) if (ix.data) ix.data = base58Encode(new Uint8Array(24).fill(7)); return copy; }) as never;
    expect(await reconcileOrcaLiquidityAttempt(s.review, s.attempt, odd)).toMatchObject({ verdict: 'DIVERGENT', reason: 'METEORA_EVENT_INVALID' });
  });
  it('money that leaves the pool beside its events is never called done', async () => {
    const options: MockedMeteoraOptions = {}, s = await landed('COLLECT', options, () => { options.extraVaultOutflowB = 1n; }); expect((await s.seen()).verdict).toBe('DIVERGENT');
  });
});
