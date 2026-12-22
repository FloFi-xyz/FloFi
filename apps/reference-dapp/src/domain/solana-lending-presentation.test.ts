// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: the shared presentations of a Kamino Lend / Jupiter Lend run — Simulate, the whole-workflow Review lines,
 * the Review limits, the execution lifecycle and evidence, closed-code refusals and the Dashboard's run mapping — from the real coordinator's
 * Review on a MOCKED closed-replay chain. Protocol-native words only: never an Aave health factor, never "Aave" for a Solana step, and a MOCKED
 * run is never presented as a result.
 */
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { baseAssetRegistry, KAMINO_LEND_MAINNET, referenceRegistry, SOLANA_MAINNET_TOKENS } from '@defi-workflow-engine/action-registry';
import { createMockedKaminoChain, createMockedSolanaWallet } from '@defi-workflow-engine/reference-compiler';
import { createReviewContext } from '@defi-workflow-engine/reference-linter';
import type { SemanticWorkflow } from '@defi-workflow-engine/workflow-contracts';
import { createSolanaLendingWorkflowNode } from './solana-lending-authoring';
import { createSolanaLendingService, type SolanaLendingRecord } from '../server/solana-lending-service';
import { projectSimulation, simulationError, simulationProvider, type SimulationSource } from './simulation-presentation';
import { projectReview, type ReviewAuthorization } from './review-presentation';
import { reviewBlockView } from './review-block';
import { swapBridgeReview } from './review-block-test-harness';
import { projectExecutionLifecycle, type ExecutionLifecycleSource } from './execution-lifecycle';
import { projectExecutionEvidence } from './execution-evidence';
import { projectExecutionRecovery } from './execution-recovery';
import type { Workflow } from './initial-workflow';
import { dashboardRunTitle } from '../lib/dashboard/run-mapping';
import { projectDashboardRecord } from '../lib/dashboard/record-projection';
import type { DashboardRun } from '../lib/dashboard/types';

const context = createReviewContext({ registryId: referenceRegistry.registryId, capabilityId: referenceRegistry.capabilities[0]!.id, actionId: referenceRegistry.actions[0]!.id,
  assets: baseAssetRegistry });
const NOW = Date.parse('2026-11-29T04:00:00.000Z'), USDC = SOLANA_MAINNET_TOKENS.USDC.mint;
const workflow: SemanticWorkflow = { schemaVersion: '1.0.0', workflowId: 'workflow-lending-presentation', revision: 1, resourceEdges: [],
  nodes: [createSolanaLendingWorkflowNode('node-001', { protocol: 'kamino-lend', action: 'supply', marketId: 'kamino-main-usdc', amount: '10' })] };
let record: SolanaLendingRecord;
beforeAll(async () => {
  const chain = createMockedKaminoChain(), wallet = createMockedSolanaWallet();
  chain.fundWallet(wallet.owner, 5_000_000_000n); chain.fundToken(wallet.owner, USDC, 100_000_000n);
  const service = createSolanaLendingService({ profile: KAMINO_LEND_MAINNET, rpc: chain.rpc, journalDir: await mkdtemp(join(tmpdir(), 'flofi-lending-presentation-')),
    provenance: 'MOCKED', executionEnabled: true, now: () => NOW });
  record = await service.simulate(workflow, wallet.owner);
});
const source = (value: SolanaLendingRecord, over: Record<string, unknown> = {}) =>
  ({ kind: 'solana-lending', state: { record: value, busy: false, error: null, retired: false, recovered: false, signing: false, ...over } }) as unknown as SimulationSource & ExecutionLifecycleSource;
const FORBIDDEN = /health factor|\bAave\b|\bsafe\b|guarantee/i;

describe('Simulate presentation of a Solana lending step', () => {
  it('a public Review shows the exact operation, Kamino Lend, the market, protocol-native risk and the SOL fee ceiling', () => {
    // The MOCKED record presented as a public mainnet Review (presentation only), so the projection's live-provenance rule lets it through.
    const view = projectSimulation(workflow as unknown as Workflow, context, source({ ...record, provenance: 'PUBLIC_MAINNET' }), NOW + 1_000);
    expect(view.status).not.toBe('blocked');
    expect(view.steps[0]).toMatchObject({ provider: 'Kamino Lend', result: 'Supply 10 USDC', resultLabel: 'Expected action' });
    expect(view.steps[0]!.details).toEqual(expect.arrayContaining([{ label: 'Market', value: 'Kamino Main Market · USDC' }, { label: 'Spends at most', value: '10 USDC', amount: 'up' }]));
    expect(view.steps[0]!.details.map(d => d.label)).toEqual(expect.arrayContaining(['LTV after', 'Max LTV', 'Liquidation LTV']));
    expect(view.fees.map(fee => [fee.label, fee.treatment])).toEqual(expect.arrayContaining([['Estimated network fee', 'ADDITIONAL'], ['Maximum network fee and account rent', 'CEILING'], ['Account deposits', 'ADDITIONAL']]));
    expect(view.fees.every(fee => fee.value.endsWith(' SOL'))).toBe(true);
    expect(JSON.stringify(view)).not.toMatch(FORBIDDEN);
  });
  it('a MOCKED run is never presented as a result, and a changed workflow retires it', () => {
    const mocked = projectSimulation(workflow as unknown as Workflow, context, source(record), NOW + 1_000);
    expect(mocked.steps[0]!.result).toBeNull(); expect(mocked.fees).toEqual([]); expect(mocked.status).not.toBe('ready');
    const edited = { ...workflow, revision: 2 } as unknown as Workflow;
    expect(projectSimulation(edited, context, source({ ...record, provenance: 'PUBLIC_MAINNET' }), NOW + 1_000).message).toBe('The workflow has changed. Simulate again before continuing.');
  });
  it('names the lending adapters by their own labels (never plain "Jupiter", the swap aggregator)', () => {
    expect(simulationProvider('kamino.klend')).toBe('Kamino Lend'); expect(simulationProvider('jupiter.lend')).toBe('Jupiter Lend');
    expect(simulationProvider('jupiter-lend')).toBe('Jupiter Lend');
  });
});

describe('closed-code refusals in protocol-native words', () => {
  it.each([
    ['KAMINO_LEND_RISK_LIMIT_EXCEEDED', /half of the protocol’s liquidation limit/],
    ['JUPITER_LEND_RISK_LIMIT_EXCEEDED', /half of the protocol’s liquidation limit/],
    ['KAMINO_LEND_POSITION_AMBIGUOUS', /more than one position/],
    ['KAMINO_LEND_REPAY_CEILING_BELOW_DEBT', /most you authorized for Repay all/],
    ['JUPITER_LEND_REPAY_CEILING_INSUFFICIENT', /most you authorized for Repay all/],
    ['KAMINO_LEND_FULL_WITHDRAW_WITH_DEBT', /Withdraw all is only possible/],
    ['KAMINO_LEND_OBLIGATION_UNSUPPORTED', /read-only/],
    ['JUPITER_LEND_PROVIDER_UNAVAILABLE', /Jupiter Lend API did not answer/],
    ['JUPITER_LEND_PROVIDER_ACCOUNT_FOREIGN', /could not verify/],
    // The Lend API port's own closed codes keep a provider sentence (no usable answer / an answer FloFi could not use).
    ['JUPITER_LEND_API_RATE_LIMITED', /Jupiter Lend API did not answer/],
    ['JUPITER_LEND_API_TIMEOUT', /Jupiter Lend API did not answer/],
    ['JUPITER_LEND_API_REFUSED', /Jupiter Lend API did not answer/],
    ['JUPITER_LEND_API_RESPONSE_TOO_LARGE', /could not verify/],
    ['JUPITER_LEND_POSITION_DISCOVERY_UNAVAILABLE', /could not list your positions/],
    ['KAMINO_LEND_WRAPPED_SOL_ACCOUNT_PRESENT', /Unwrap it/],
    // Closed codes of the core fix: choose a position explicitly; still confirming (observe again); RPC unavailability (never a wrong cluster).
    ['KAMINO_LEND_POSITION_DISCOVERY_UNAVAILABLE', /Choose the position explicitly/],
    ['KAMINO_LEND_ABSENCE_PROOF_UNAVAILABLE', /^Still confirming: .*Observe again shortly; nothing is resent\.$/],
    ['JUPITER_LEND_ABSENCE_PROOF_UNAVAILABLE', /^Still confirming: .*Observe again shortly; nothing is resent\.$/],
    ['KAMINO_LEND_INNER_INSTRUCTIONS_UNAVAILABLE', /^Still confirming: .*Observe again shortly; nothing is resent\.$/],
    ['JUPITER_LEND_INNER_INSTRUCTIONS_UNAVAILABLE', /^Still confirming: .*Observe again shortly; nothing is resent\.$/],
    ['KAMINO_LEND_RPC_UNAVAILABLE', /could not reach the Solana network.*never resent/],
    ['JUPITER_LEND_RPC_UNAVAILABLE', /could not reach the Solana network.*never resent/],
    ['KAMINO_LEND_AMOUNT_EXCEEDS_DEPOSIT', /larger than what you supplied/],
    ['JUPITER_LEND_AMOUNT_TOO_SMALL', /too small for the protocol to process/],
    ['JUPITER_LEND_REPAY_CEILING_INSUFFICIENT', /interest that can accrue before the transaction lands/],
    ['KAMINO_LEND_BORROW_FEE_UNSUPPORTED', /borrow fee that FloFi does not include/],
  ])('%s', (code, expected) => {
    const message = simulationError(code, 'solana-lending');
    expect(message).toMatch(expected); expect(message).not.toMatch(FORBIDDEN);
  });
  it('codes without a lending sentence keep the general rules (an off flow, a stale Review, a rejected wallet)', () => {
    expect(simulationError('KAMINO_LENDING_PUBLIC_MAINNET_NOT_ENABLED')).toBe('This action is not available on this FloFi server right now. Nothing was simulated or sent.');
    expect(simulationError('JUPITER_LEND_MAINNET_EXECUTION_NOT_ENABLED')).toBe('This action is not available on this FloFi server right now. Nothing was simulated or sent.');
    expect(simulationError('KAMINO_LEND_WALLET_REJECTED')).toBe('The wallet request was cancelled. Try again when ready.');
    // An Aave code keeps its Aave wording.
    expect(simulationError('BORROW_UNSAFE_HEALTH_FACTOR')).toBe('This action would leave the lending position below its required safety limit.');
  });
});

describe('the whole-workflow Review names the Solana lending protocol; Aave lines are unchanged', () => {
  const amount = (units: string, decimals: number, symbol: string, text: string) => ({ asset: `solana:x/token:${symbol}`, units, decimals, symbol, text });
  const step = (action: string, provider: string | null, value: ReturnType<typeof amount>) => ({ index: 0, action, network: 'Solana', chain: 'solana:x', provider, basis: 'EXACT' as const,
    boundTo: null, recipient: null, spend: ['supply', 'repay'].includes(action) ? value : null, expected: ['borrow', 'withdraw'].includes(action) ? value : null, minimum: null });
  it.each([['supply', 'Kamino Lend', 'Supply {0} to Kamino Lend · {1}'], ['repay', 'Jupiter Lend', 'Repay {0} to Jupiter Lend · {1}'],
    ['borrow', 'Kamino Lend', 'Borrow {0} from Kamino Lend · {1}'], ['withdraw', 'Jupiter Lend', 'Withdraw {0} from Jupiter Lend · {1}']])('%s on %s', (action, provider, key) => {
    const view = reviewBlockView(swapBridgeReview({ steps: [step(action, provider, amount('10000000', 6, 'USDC', '10 USDC'))], groups: [] }));
    expect(view.steps[0]).toEqual({ key, parameters: ['10 USDC', 'Solana'], full: null });
  });
  it('an Aave step (provider Aave V3 or none) keeps its Aave sentence', () => {
    const view = reviewBlockView(swapBridgeReview({ steps: [{ ...step('supply', 'Aave V3', amount('1000000', 6, 'USDC', '1 USDC')), network: 'Base' }], groups: [] }));
    expect(view.steps[0]).toEqual({ key: 'Supply {0} to Aave · {1}', parameters: ['1 USDC', 'Base'], full: null });
  });
});

describe('Review limits: FloFi’s policy in protocol-native terms, never a health factor', () => {
  it('states the account risk rule of a Solana lending policy as FloFi’s limit (half of the liquidation limit)', () => {
    const policy = { ...record.review.policy, accountRiskRules: [{ account: { chainId: record.review.chain, address: record.review.owner }, minimumHealthFactorNumerator: '2',
      minimumHealthFactorDenominator: '1', maximumLtvBps: 4_250, maximumExposure: [], oracleId: 'kamino-lend-oracle', checkpointId: 'kamino-kamino-ltv' }] };
    const authorization: ReviewAuthorization = { key: record.review.commitment, manifest: record.review.manifest, policy, owner: record.review.owner, chain: record.review.chain,
      ready: true, accepted: false, approve: () => undefined, approvals: [], tokens: [{ address: USDC, chain: record.review.chain, symbol: 'USDC', decimals: 6 }], limits: [], technical: null };
    const review = projectReview(workflow as unknown as Workflow, context, source({ ...record, provenance: 'PUBLIC_MAINNET' }), authorization,
      { account: record.review.owner, chain: record.review.chain, environment: 'mainnet', changed: false }, NOW + 1_000);
    expect(review.limits).toContainEqual({ label: 'FloFi limit (half of the liquidation limit)', value: '42.50%' });
    expect(review.limits.map(l => l.label)).not.toContain('Minimum health factor');
    expect(review.limits).toContainEqual({ label: 'Allowed providers', value: 'Kamino Lend' });
    expect(review.limits).toContainEqual({ label: 'Max spend', value: '10 USDC', note: 'Solana' });
    expect(review.preview.join('\n')).not.toMatch(/health factor/i);
  });
});

describe('execution lifecycle, recovery, evidence and Dashboard mapping of a lending run', () => {
  const settled = (repayOutcome: string | null): SolanaLendingRecord => ({ ...record, authorization: record.review.commitment, verdict: 'RECONCILED', evidenceClass: 'MOCKED',
    review: { ...record.review, operation: repayOutcome ? 'repay' : 'supply' },
    attempt: { state: 'CONFIRMED', preparedAtBlockHeight: 1, messageHash: record.review.messageHash, signature: '5'.repeat(88), transaction: 'AA==', reconciled: true },
    observations: [{ verdict: 'RECONCILED', reason: 'OK', found: true, signature: '5'.repeat(88), slot: 42, feeLamports: '5000', assetMoved: '9999999', accountCreationLamports: '0',
      ...repayOutcome ? { repayOutcome, residualDebt: repayOutcome === 'RESIDUAL_DEBT' ? '1000000' : '0' } : {} }] as unknown as SolanaLendingRecord['observations'] });
  it('a submit whose answer never arrived reads as uncertain (observed, never resent), not as a request being prepared', () => {
    const prepared = { ...record, authorization: record.review.commitment,
      attempt: { state: 'PREPARED', preparedAtBlockHeight: 1, messageHash: record.review.messageHash, signature: null, transaction: null, reconciled: false } } as unknown as SolanaLendingRecord;
    const plain = projectExecutionLifecycle(workflow as unknown as Workflow, context, source(prepared)).steps[0]!.operations[0]!;
    expect(plain.state).toBe('preparing');
    const attempted = projectExecutionLifecycle(workflow as unknown as Workflow, context, source(prepared, { submitAttempted: true })).steps[0]!.operations[0]!;
    expect(attempted.state).toBe('uncertain');
  });

  it('one wallet transaction titled by its operation; pending is observed, never resent', () => {
    const pending = { ...record, authorization: record.review.commitment,
      attempt: { state: 'PENDING', preparedAtBlockHeight: 1, messageHash: record.review.messageHash, signature: '5'.repeat(88), transaction: 'AA==', reconciled: false } } as SolanaLendingRecord;
    const progress = projectExecutionLifecycle(workflow as unknown as Workflow, context, source(pending));
    expect(progress.steps[0]!.operations).toEqual([expect.objectContaining({ id: 'transaction', title: 'Supply', state: 'pending', chain: record.review.chain, wallet: true })]);
    expect(progress.runKey).toBe(record.id); expect(progress.local).toBe(true);
    const recovery = projectExecutionRecovery(source(pending), progress, { account: record.review.owner, chain: record.review.chain, environment: 'mainnet', changed: false });
    expect(recovery.action).toBe('observe');
    expect(projectExecutionLifecycle(workflow as unknown as Workflow, context, source(settled(null))).steps[0]!.operations[0]!.state).toBe('confirmed');
  });
  it('evidence: what the wallet actually spent against the simulated amount, and a repay outcome only as proven', () => {
    const supply = projectExecutionEvidence(source(settled(null)), projectExecutionLifecycle(workflow as unknown as Workflow, context, source(settled(null))));
    expect(supply.operations.transaction!.values).toContainEqual({ label: 'Actually spent', value: '9.999999 USDC' });
    expect(supply.operations.transaction!.comparisons).toContainEqual({ label: 'Actually spent', planned: '10 USDC', actual: '9.999999 USDC' });
    expect(supply.details).toContainEqual({ label: 'Protocol', value: 'Kamino Lend', copy: false });
    expect(supply.details).toContainEqual({ label: 'Market', value: 'Kamino Main Market · USDC', copy: false });
    const residual = settled('RESIDUAL_DEBT');
    const repay = projectExecutionEvidence(source(residual), projectExecutionLifecycle(residual.review.workflow as unknown as Workflow, context, source(residual)));
    expect(repay.operations.transaction).toMatchObject({ note: 'Not fully repaid: {0} {1} still owed', noteArgs: ['1', 'USDC'] });
    expect(repay.attention).toContain('Debt is still owed after this repayment. Check the position before preparing another repayment.');
    const full = settled('FULLY_REPAID');
    expect(projectExecutionEvidence(source(full), projectExecutionLifecycle(workflow as unknown as Workflow, context, source(full))).operations.transaction!.note).toBe('Repaid in full');
  });
  it('the Dashboard titles kamino- / jlend- runs by protocol and projects their records through the same lifecycle', () => {
    expect(dashboardRunTitle({ flow: 'kamino-lending' })).toBe('Kamino Lend workflow');
    expect(dashboardRunTitle({ flow: 'jupiter-lend' })).toBe('Jupiter Lend workflow');
    const value = settled(null);
    const run: DashboardRun = { runId: value.id, workflowId: workflow.workflowId, flow: 'kamino-lending', status: 'RECONCILED', provenance: 'MOCKED', ownerAccount: value.review.owner,
      errorCode: null, needsObservation: false, attentionRequired: false, hasEvidence: false, createdAt: null, updatedAt: null };
    const projected = projectDashboardRecord({ run, attempts: [], evidence: [], record: value, evidenceUnavailable: false, recordUnavailable: false }, context);
    expect(projected).toMatchObject({ runKey: value.id, local: true });
    expect(projected!.steps[0]!.operations[0]).toMatchObject({ title: 'Supply', state: 'confirmed' });
    // Another owner's record is never projected for this account.
    expect(projectDashboardRecord({ run: { ...run, ownerAccount: createMockedSolanaWallet().owner }, attempts: [], evidence: [], record: value, evidenceUnavailable: false,
      recordUnavailable: false }, context)).toBeNull();
  });
});
