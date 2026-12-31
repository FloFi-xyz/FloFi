// SPDX-License-Identifier: AGPL-3.0-only
// KAN-163: what the owner reads and can do when Phantom sets its own network fee on an Orca position (0.005 SOL and 0.3 USDC), inside and past the authorized ceiling.
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ORCA_WHIRLPOOLS_MAINNET_LIQUIDITY as mainnet, compileMessageV0, createMockedSolanaDevnetOrca, createMockedSolanaWallet, decompileMessageV0, fromBase64, parseMessageV0, parseTransaction, serializeMessageV0,
  serializeSignedTransaction, toBase64, u64Bytes } from '@defi-workflow-engine/reference-compiler';
import type { SemanticWorkflow } from '@defi-workflow-engine/workflow-contracts';
import { portuguese } from '../i18n/pt';
import { createOrcaLiquidityService, type OrcaLiquidityRecord } from '../server/orca-liquidity-service';
import { createPositionMintSigner } from '../wallet/position-mint-signer';
import { projectCanvasAction } from './canvas-lifecycle';
import { initialWorkflow } from './initial-workflow';
import { projectExecutionEvidence } from './execution-evidence';
import { projectExecutionLifecycle, type ExecutionLifecycleSource } from './execution-lifecycle';
import { projectLiveExecutionResult } from './execution-receipt';
import { orcaSource, positionAuthorization, positionContext as context, positionWallet } from './liquidity-position-editor.test-harness';
import { projectSimulation } from './simulation-presentation';
import { createSolanaLiquidityNode } from './solana-liquidity-authoring';

const NOW = Date.parse('2026-10-13T12:00:00.000Z');
const workflow = { ...structuredClone(initialWorkflow()), nodes: [createSolanaLiquidityNode('node-002', { network: 'Solana', maxSol: '0.005', maxDevUsdc: '0.3', rangeUnit: 'TICK', lower: '-39104', upper: '-36992', slippage: '100' })] } as unknown as ReturnType<typeof initialWorkflow>;
/** One OPEN whose wallet replaces the reviewed unit price by `price` before it signs; both keys sign what the wallet returned. */
async function opened(price: bigint | null) {
  const env = createMockedSolanaDevnetOrca({ liquidityProfile: mainnet }), wallet = createMockedSolanaWallet(), key = await createPositionMintSigner();
  env.fund(wallet.owner, 3_000_000_000n, 50_000_000n);
  const journalDir = await mkdtemp(join(tmpdir(), 'flofi-orca-fee-')), sw = workflow as unknown as SemanticWorkflow;
  const service = () => createOrcaLiquidityService({ rpc: env.rpc, journalDir, profile: mainnet, provenance: 'PUBLIC_MAINNET', executionEnabled: true, now: () => NOW });
  const simulated = await service().simulate(sw, wallet.owner, { operation: 'OPEN', positionMint: key.address });
  await service().review(simulated.id, simulated.review.commitment, sw);
  const begin = await service().begin(simulated.id, wallet.owner, sw);
  if (price === null) return { env, simulated, submitted: begin.record, service };
  const parsed = parseMessageV0(parseTransaction(fromBase64(begin.unsignedTransaction, 2048)).message);
  const list = decompileMessageV0(parsed, {}).map(ix => ix.programId === mainnet.programs.computeBudget && ix.data[0] === 3 ? { ...ix, data: Uint8Array.from([3, ...u64Bytes(price)]) } : ix);
  const message = serializeMessageV0(compileMessageV0(wallet.owner, list, parsed.blockhash, {}));
  const owner = parseTransaction(fromBase64(wallet.sign(toBase64(serializeSignedTransaction([null, null], message))), 2048)).signatures[0]!;
  const submitted = await service().submit(simulated.id, toBase64(serializeSignedTransaction([owner, await key.sign(message)], message)));
  return { env, simulated, submitted, service };
}
const shown = (record: OrcaLiquidityRecord) => {
  const source = orcaSource(record) as unknown as ExecutionLifecycleSource, progress = projectExecutionLifecycle(workflow, context, source);
  const evidence = projectExecutionEvidence(source, progress);
  return { source, progress, evidence, result: projectLiveExecutionResult({ ...progress, evidence } as never) };
};

describe('KAN-163: the network fee Phantom sets on an Orca position', () => {
  it('the Review states the estimated fee, the deposits and the ceiling with them', async () => {
    const { simulated } = await opened(null), view = projectSimulation(workflow, context, orcaSource(simulated), NOW);
    const fees = JSON.stringify(view);
    expect(fees).toContain('Estimated network fee');
    expect(fees).toContain('Account deposits');
    expect(fees).toContain('Maximum network fee and account rent');
  });
  it('inside the ceiling: sent once, reconciled, and the receipt has the fee that was really paid, also after a restart', async () => {
    const { env, submitted, simulated, service } = await opened(375_000n);
    expect(submitted.notSubmitted).toBeUndefined();
    expect(env.state.sent).toHaveLength(1);
    // Another process reads the same journal: the recorded fee settings are verified again before anything is believed.
    const observed = await service().observe(simulated.id), fee = submitted.attempt!.walletGuard!.fee!;
    expect(observed.verdict).toBe('RECONCILED');
    expect(observed.observations.at(-1)!.feeLamports).toBe(fee.lamports);
    expect(BigInt(fee.lamports)).toBeGreaterThan(BigInt(simulated.review.estimatedFeeLamports));
    expect(BigInt(fee.lamports)).toBeLessThanOrEqual(BigInt((simulated.review as { maximumFeeLamports: string }).maximumFeeLamports));
    expect(JSON.stringify(observed.evidence)).toContain('375000 micro-lamports');
  });
  it('past the ceiling: nothing is sent, and the reason, the funds and the next step are stated, before and after a reload', async () => {
    const { env, submitted, simulated, service } = await opened(5_000_000n);
    expect(env.state.sent).toHaveLength(0);
    expect(submitted).toMatchObject({ notSubmitted: true, authorization: null, attempt: { state: 'CANCELLED', signature: null }, error: 'ORCA_LIQUIDITY_TRANSACTION_CHANGED' });
    const reloaded = await service().load(simulated.id) as OrcaLiquidityRecord;
    for (const record of [submitted as OrcaLiquidityRecord, reloaded]) {
      const { source, progress, evidence } = shown(record), fact = evidence.operations.transaction!;
      expect(fact.note).toBe('Your wallet raised the network fee to {0}, above the {1} you authorized. Nothing was sent and your funds did not move. Lower the fee in your wallet, then simulate again.');
      expect(fact.noteArgs).toEqual([expect.stringMatching(/^0\.000\d+ SOL$/), '0.00009 SOL']);
      expect(portuguese[fact.note!]).toBeTruthy();
      expect(progress.steps.flatMap(step => step.operations).at(-1)!.state).toBe('not-submitted');
      // The one way on is a new simulation; the refused Review cannot be authorized or sent again.
      const owner = record.review.owner, action = projectCanvasAction({ workflow, context, source: source as never, authorization: positionAuthorization(`${record.id}:${record.review.commitment}`, owner, mainnet.chain, true),
        wallet: positionWallet(owner, mainnet.chain), execution: { ready: false, started: true, start: null, prompt: null, expiresAt: null }, progress } as never,
      { requesting: false, verifying: false, canContinue: false, canCheck: false }, NOW);
      expect(action).toEqual({ kind: 'simulate', label: 'Simulate again', disabled: false });
    }
    await expect(service().begin(simulated.id, simulated.review.owner, workflow as unknown as SemanticWorkflow)).rejects.toThrow('ORCA_LIQUIDITY_REVIEW_REQUIRED');
    await expect(service().submit(simulated.id, simulated.review.unsignedTransaction)).rejects.toThrow('ORCA_LIQUIDITY_WALLET_HANDOFF_NOT_AUTHORIZED');
  });
  it('a request declined in the wallet says so, as every other Solana action does', async () => {
    const { simulated, service } = await opened(null);
    const declined = await service().walletFailure(simulated.id, { stage: 'SIGN', code: 'ORCA_LIQUIDITY_WALLET_REJECTED', error: { message: 'User rejected' } }) as OrcaLiquidityRecord;
    expect(shown(declined).evidence.operations.transaction).toMatchObject({ failure: 'declined', note: 'You rejected this wallet request. Earlier confirmed transactions and costs remain recorded.' });
  });
});
