// SPDX-License-Identifier: AGPL-3.0-only
// BUILD-FLOFI-PRODUCT-RELIABILITY-005 P04: a Meteora position whose wallet sets its own network fee, inside and past the authorized ceiling, through the real service. MOCKED loopback.
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { METEORA_DLMM_MAINNET_LIQUIDITY as meteora } from '@defi-workflow-engine/action-registry';
import { compileMessageV0, createMockedMeteoraChain, createMockedSolanaWallet, decompileMessageV0, fromBase64, parseMessageV0, parseTransaction, serializeMessageV0, serializeSignedTransaction, toBase64, u64Bytes } from '@defi-workflow-engine/reference-compiler';
import type { SemanticWorkflow } from '@defi-workflow-engine/workflow-contracts';
import { createOrcaLiquidityService } from '../server/orca-liquidity-service';
import { createPositionMintSigner } from '../wallet/position-mint-signer';
import { initialWorkflow } from './initial-workflow';
import { projectExecutionEvidence } from './execution-evidence';
import { projectExecutionLifecycle, type ExecutionLifecycleSource } from './execution-lifecycle';
import { orcaSource, positionContext as context } from './liquidity-position-editor.test-harness';
import { executionConfirmation, executionEffect } from './execution-confirmation';
import { projectLiveExecutionResult } from './execution-receipt';
import { stepReceipt, visibleReceipt } from './step-receipt';
import { projectSimulation, simulationAmount } from './simulation-presentation';
import { createSolanaLiquidityNode } from './solana-liquidity-authoring';

const NOW = Date.parse('2026-12-31T12:00:00.000Z');
const workflow = { ...structuredClone(initialWorkflow()), nodes: [createSolanaLiquidityNode('node-002', { network: 'Solana', provider: 'Meteora DLMM', maxSol: '0.01', maxDevUsdc: '1', rangeUnit: 'TICK', lower: '-1070', upper: '-1030', slippage: '100' })] } as unknown as ReturnType<typeof initialWorkflow>;
/** The Solana pool runtime serves Orca and Meteora records alike; the harness names only Orca's. */
const poolSource = (record: unknown) => orcaSource(record as Parameters<typeof orcaSource>[0]) as unknown as ExecutionLifecycleSource;
async function opened(price: bigint) {
  const env = createMockedMeteoraChain(), wallet = createMockedSolanaWallet(), key = await createPositionMintSigner(), sw = workflow as unknown as SemanticWorkflow;
  env.fund(wallet.owner, 3_000_000_000n, 50_000_000n);
  const journalDir = await mkdtemp(join(tmpdir(), 'flofi-meteora-fee-')), service = () => createOrcaLiquidityService({ rpc: env.rpc, journalDir, profile: meteora, provenance: 'PUBLIC_MAINNET', executionEnabled: true, now: () => NOW });
  const simulated = await service().simulate(sw, wallet.owner, { operation: 'OPEN', positionMint: key.address });
  await service().review(simulated.id, simulated.review.commitment, sw);
  const begin = await service().begin(simulated.id, wallet.owner, sw), parsed = parseMessageV0(parseTransaction(fromBase64(begin.unsignedTransaction, 2048)).message);
  const list = decompileMessageV0(parsed, {}).map(ix => ix.programId === meteora.programs.computeBudget && ix.data[0] === 3 ? { ...ix, data: Uint8Array.from([3, ...u64Bytes(price)]) } : ix), message = serializeMessageV0(compileMessageV0(wallet.owner, list, parsed.blockhash, {}));
  const owner = parseTransaction(fromBase64(wallet.sign(toBase64(serializeSignedTransaction([null, null], message))), 2048)).signatures[0]!;
  return { env, simulated, service, submitted: await service().submit(simulated.id, toBase64(serializeSignedTransaction([owner, await key.sign(message)], message))) };
}

describe('the network fee a wallet sets on a Meteora position', () => {
  it('inside the ceiling: shown before the signature, sent once, and reconciled at the fee that was paid', async () => {
    const { env, simulated, service, submitted } = await opened(375_000n), shown = JSON.stringify(projectSimulation(workflow, context, poolSource(simulated) as Parameters<typeof projectSimulation>[2], NOW));
    expect(shown).toContain('Estimated network fee'); expect(shown).toContain('Max network fee'); expect(shown).toContain('0.00029');
    expect(env.state.sent).toHaveLength(1);
    const observed = await service().observe(simulated.id);
    expect(observed.verdict).toBe('RECONCILED');
    expect(observed.observations.at(-1)!.feeLamports).toBe(submitted.attempt!.walletGuard!.fee!.lamports);
    // KAN-163: after a reload the same record says which transaction it was and what the network charged, to its own wallet; never for another run or wallet, or one not reconciled.
    const owner = observed.review.owner, of = (record: unknown, runKey = observed.id, wallet = owner) => stepReceipt('solana-pool', record, { nodeId: 'node-002', runKey, owner: wallet }, workflow, context);
    const receipt = of(JSON.parse(JSON.stringify(observed)))!, result = projectLiveExecutionResult(receipt);
    expect(result.transaction?.explorer).toContain(observed.attempt!.signature!);
    expect(result.fees[0]).toEqual({ label: 'Network fee', value: simulationAmount(observed.observations.at(-1)!.feeLamports, 9, 'SOL'), observed: true });
    expect([of(observed, 'another'), of(observed, observed.id, 'another'), of(submitted)]).toEqual([null, null, null]);
    expect([visibleReceipt({ receipt }, [null, owner]), visibleReceipt({ receipt }, ['another', null])]).toEqual([receipt, null]);
    expect(executionConfirmation(receipt, 'EN')).toMatch(/^Liquidity added\. You deposited [\d.]+ SOL and [\d.]+ USDC on Solana\.$/);
    expect(executionConfirmation(receipt, 'PT')).toMatch(/^Liquidez adicionada\. Você depositou [\d,]+ SOL e [\d,]+ USDC na rede Solana\.$/);
    expect(executionEffect(receipt, 'PT')).toMatch(/^Você depositou [\d,]+ SOL e /);
    // An exit, a withdrawal or a collection records a deposit of zero, and is never said as one.
    const values = [1, 2].map(n => ({ label: `Actual liquidity deposited · Token ${n}`, value: n === 1 ? '0 SOL' : '0 USDC' }));
    expect(executionConfirmation({ ...receipt, evidence: { ...receipt.evidence!, operations: { transaction: { ...receipt.evidence!.operations.transaction!, values } } } }, 'EN')).toBeNull();
    expect(executionConfirmation({ ...receipt, state: 'active' }, 'EN')).toBeNull();
  });
  it('past the ceiling: nothing is sent and the reason names both fees', async () => {
    const { env, simulated, submitted } = await opened(5_000_000n), source = poolSource(submitted);
    expect(env.state.sent).toHaveLength(0);
    expect(submitted).toMatchObject({ notSubmitted: true, attempt: { state: 'CANCELLED', signature: null } });
    const fact = projectExecutionEvidence(source, projectExecutionLifecycle(workflow, context, source)).operations.transaction!;
    expect(fact.note).toMatch(/^Your wallet raised the network fee to \{0\}, above the \{1\} you authorized\./);
    expect(fact.noteArgs![1]).toBe('0.00029 SOL');
    expect(simulated.review.maximumFeeLamports).toBe('290000');
  });
});
