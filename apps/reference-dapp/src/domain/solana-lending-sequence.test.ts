// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: Kamino Lend / Jupiter Lend steps run as reviewed sequence steps, each through its own runtime
 * (`solana-lending`), simulated, reviewed and executed alone. Borrow and Withdraw deliver an exact amount that funds a later Swap or Bridge; a Swap or
 * Bridge funds a later Supply or Repay by exact mint identity; Supply → Borrow is ordering only. The amount a funded step spends is min(authored
 * cap, what the reconciled record proves was delivered). Pure planning over the real authoring constructors and linter; nothing reaches a network.
 */
import { describe, expect, it } from 'vitest';
import { baseAssetRegistry, referenceRegistry, SOLANA_MAINNET_TOKENS } from '@defi-workflow-engine/action-registry';
import { createReviewContext, lintWorkflow } from '@defi-workflow-engine/reference-linter';
import { composeStrategy } from '../engine/strategy-engine';
import { createCryptoActionNode, type CryptoSelection } from './crypto-action-picker';
import { initialEditor } from './editor';
import type { Workflow } from './initial-workflow';
import { selectOwnerRuntime, type HeldRun, type OwnerRuntimeSignals } from './runtime-selection';
import { solanaLendingDetails, solanaLendingMarketOption, solanaLendingProtocolOfWorkflow } from './solana-lending-authoring';
import { boundAmount, deliveredByRecord, DELIVERY_READABLE, SEQUENCE_RUNTIMES, stepRuntimeWorkflow, workflowSequence, type CompletedStep } from './workflow-sequence';
import { completedByRecord, ownerByRecord, RESTORABLE_RUNTIMES } from './sequence-restore';

const context = createReviewContext({ registryId: referenceRegistry.registryId, capabilityId: referenceRegistry.capabilities[0]!.id, actionId: referenceRegistry.actions[0]!.id,
  assets: baseAssetRegistry });
const lint = (workflow: Workflow) => lintWorkflow(workflow, context);
const CHAIN = 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp', USDC = SOLANA_MAINNET_TOKENS.USDC.mint, SOL = SOLANA_MAINNET_TOKENS.SOL.mint;
const OWNER = '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU';
const none: HeldRun = { recovered: false, workflow: null };
const quiet: OwnerRuntimeSignals = { recoveryShell: false, solanaTransfer: none, transfer: none, lending: none, uniswapLiquidity: none, router: none, solanaComposition: none,
  solanaLiquidity: none, jupiter: none, supply: { ...none, operation: null }, solanaLending: none, publicSwap: { recoveryOnly: false, workflow: null, continuedApproval: false },
  baseReferenceServed: false };
const lend = (id: string, action: 'supply' | 'borrow' | 'repay' | 'withdraw', market: string, amount: string) => {
  const option = solanaLendingMarketOption(market, action)!;
  const selection: CryptoSelection = { action, network: 'Solana', from: option.asset.symbol, protocol: option.protocol, market };
  return createCryptoActionNode(id, { selection, amount, slippage: '50' });
};
const swap = (id: string, from: string, to: string, amount: string) => createCryptoActionNode(id, { selection: { action: 'swap', network: 'Solana', from, to }, amount, slippage: '50' });
function bridge(id: string, spec: { sourceNetwork: string; destinationNetwork: string; amount: string }) {
  const composed = composeStrategy({ action: 'bridge', asset: 'USDC', routing: 'best', ...spec } as Parameters<typeof composeStrategy>[0]);
  if (!composed.ok) throw new Error(composed.code);
  const node = composed.workflow.nodes.find(n => !n.actionType.startsWith('mock-'))!;
  return { ...node, nodeId: id } as Workflow['nodes'][number];
}
const workflowOf = (...nodes: Workflow['nodes'][number][]): Workflow => ({ ...initialEditor().workflow, nodes } as Workflow);
const kinds = (workflow: Workflow) => workflowSequence(workflow, lint)!.steps.map(step => selectOwnerRuntime(step.projection, quiet).kind);
const done = (nodeId: string, received: string | null): CompletedStep => ({ nodeId, node: '', received, runKey: 'kamino-' + 'a'.repeat(32), kind: 'solana-lending' });
/** A reconciled lending record, shaped like the server's (only the fields the sequence reads). */
const reconciled = (operation: 'borrow' | 'withdraw' | 'supply', mint: string, decimals: number, amount: string, workflow: Workflow, nodeId = 'node-001') => ({
  format: 'gryloo.solana-lending-run.v1', id: 'kamino-' + 'b'.repeat(32), verdict: 'RECONCILED', workflow, operation,
  review: { chain: CHAIN, owner: OWNER, operation, asset: { mint, decimals, symbol: 'X', program: 'spl-token', native: mint === SOL }, workflow },
  receivedAmounts: operation === 'supply' ? [] : [{ asset: `${CHAIN}/token:${mint}`, amount }], spentAmounts: operation === 'supply' ? [{ asset: `${CHAIN}/token:${mint}`, amount }] : [],
  observations: [], nodeId });

describe('Solana lending steps in a reviewed sequence', () => {
  it('serves every Solana lending step with its own runtime, accepted by the sequence and its restore', () => {
    expect(SEQUENCE_RUNTIMES).toContain('solana-lending');
    expect(DELIVERY_READABLE).toContain('solana-lending');
    expect(RESTORABLE_RUNTIMES).toContain('solana-lending');
    const flow = workflowOf(lend('node-001', 'supply', 'kamino-main-sol', '2'), lend('node-002', 'borrow', 'kamino-main-usdc', '50'), swap('node-003', 'USDC', 'SOL', '50'));
    expect(kinds(flow)).toEqual(['solana-lending', 'solana-lending', 'solana-swap']);
  });

  it('Supply → Borrow: ordering only — the Borrow spends nothing from the wallet and is never funded by the Supply', () => {
    const sequence = workflowSequence(workflowOf(lend('node-001', 'supply', 'kamino-main-sol', '2'), lend('node-002', 'borrow', 'kamino-main-usdc', '50')), lint)!;
    expect(sequence.steps.map(step => [step.nodeId, step.fundedBy])).toEqual([['node-001', null], ['node-002', null]]);
    expect(sequence.steps[0]!.input).toMatchObject({ chainId: CHAIN, address: null, decimals: 9, amount: '2000000000' });
    expect(sequence.steps[1]!).toMatchObject({ input: null, output: { chainId: CHAIN, address: USDC, decimals: 6 }, ownerReceives: true });
    // Each step's projection is the step alone (same workflow identity), and its runtime is Solana lending.
    for (const step of sequence.steps) expect(step.projection.nodes.map(node => node.nodeId)).toEqual([step.nodeId]);
  });

  it('Borrow → Swap: the swap spends min(authored 50 USDC, what the reconciled borrow delivered)', () => {
    const flow = workflowOf(lend('node-001', 'borrow', 'kamino-main-usdc', '50'), swap('node-002', 'USDC', 'SOL', '50'));
    const sequence = workflowSequence(flow, lint)!, swapStep = sequence.steps[1]!;
    expect(swapStep.fundedBy).toBe(0);
    expect(swapStep.input).toMatchObject({ chainId: CHAIN, address: USDC, decimals: 6, amount: '50000000' });
    expect(boundAmount(swapStep, [done('node-001', '49000000')])).toBe('49000000');
    expect(boundAmount(swapStep, [done('node-001', '60000000')])).toBe('50000000');
    expect(boundAmount(swapStep, [done('node-001', null)])).toBeNull();
    // The delivered amount is read only from the reconciled record's own receivedAmounts, for exactly the step's output identity.
    const record = reconciled('borrow', USDC, 6, '49000000', flow);
    expect(deliveredByRecord('solana-lending', record, sequence.steps[0]!.output)).toBe('49000000');
    expect(deliveredByRecord('solana-lending', { ...record, verdict: 'PENDING' }, sequence.steps[0]!.output)).toBeNull();
    expect(deliveredByRecord('solana-lending', record, { chainId: CHAIN, address: SOLANA_MAINNET_TOKENS.USDT.mint, decimals: 6 })).toBeNull();
    expect(deliveredByRecord('solana-lending', { ...record, receivedAmounts: [...record.receivedAmounts, ...record.receivedAmounts] }, sequence.steps[0]!.output)).toBeNull();
    expect(completedByRecord('solana-lending', record, flow.workflowId, 'node-001')).toBe(true);
    expect(completedByRecord('solana-lending', { ...record, format: 'gryloo.solana-transfer-run.v1' }, flow.workflowId, 'node-001')).toBe(false);
    expect(ownerByRecord('solana-lending', record)).toBe(OWNER);
  });

  it('Withdraw (SOL) → Swap: native SOL delivered by the withdraw is identified by the wSOL mint convention', () => {
    const flow = workflowOf(lend('node-001', 'withdraw', 'kamino-main-sol', '1'), swap('node-002', 'SOL', 'USDC', '1'));
    const sequence = workflowSequence(flow, lint)!;
    expect(sequence.steps[0]!.output).toEqual({ chainId: CHAIN, address: null, decimals: 9 });
    expect(sequence.steps[1]!.fundedBy).toBe(0);
    expect(deliveredByRecord('solana-lending', reconciled('withdraw', SOL, 9, '999000000', flow), sequence.steps[0]!.output)).toBe('999000000');
  });

  it('Swap → Supply: the supply is re-authored to what the swap delivered, through the card\'s own amount command', () => {
    const flow = workflowOf(swap('node-001', 'SOL', 'USDC', '1'), lend('node-002', 'supply', 'kamino-main-usdc', '150'));
    const sequence = workflowSequence(flow, lint)!, supply = sequence.steps[1]!;
    expect(supply.fundedBy).toBe(0);
    expect(supply.input).toMatchObject({ chainId: CHAIN, address: USDC, decimals: 6, amount: '150000000' });
    const before = [{ nodeId: 'node-001', node: '', received: '142500000', runKey: 'jupiter-' + 'c'.repeat(32), kind: 'solana-swap' }];
    const bound = stepRuntimeWorkflow(supply, before, context);
    expect(bound.bound).toBe('142500000');
    const node = bound.workflow!.nodes[0]!, details = solanaLendingDetails(node)!;
    // Same protocol, market and asset identity; only the amount changed (min(cap, delivered)).
    expect(details).toMatchObject({ protocol: 'kamino-lend', marketId: 'kamino-main-usdc', units: '142500000', mode: 'EXACT' });
    expect(selectOwnerRuntime(bound.workflow!, quiet).kind).toBe('solana-lending');
    // Nothing delivered: the step cannot run (never spends unrelated wallet balance).
    expect(stepRuntimeWorkflow(supply, [{ ...before[0]!, received: '0' }], context).workflow).toBeNull();
  });

  it('each lending step names its own protocol (the availability gate asks exactly that flow before step 1 runs)', () => {
    const flow = workflowOf(swap('node-001', 'SOL', 'USDC', '1'), lend('node-002', 'supply', 'kamino-main-usdc', '50'), lend('node-003', 'supply', 'jupiter-lend-earn-usdc', '5'));
    const sequence = workflowSequence(flow, lint)!;
    expect(sequence.steps.map(step => solanaLendingProtocolOfWorkflow(step.projection as never))).toEqual([null, 'kamino-lend', 'jupiter-lend']);
    expect(solanaLendingProtocolOfWorkflow(flow as never)).toBeNull();
  });

  it('Swap → Repay and Supply → Borrow → Swap keep their own steps and funding', () => {
    const repay = workflowSequence(workflowOf(swap('node-001', 'SOL', 'USDC', '1'), lend('node-002', 'repay', 'jupiter-lend-vault-1', '20')), lint)!;
    expect(repay.steps.map(step => step.fundedBy)).toEqual([null, 0]);
    const three = workflowOf(lend('node-001', 'supply', 'jupiter-lend-vault-1', '2'), lend('node-002', 'borrow', 'jupiter-lend-vault-1', '100'), swap('node-003', 'USDC', 'SOL', '100'));
    const sequence = workflowSequence(three, lint)!;
    expect(sequence.steps.map(step => step.fundedBy)).toEqual([null, null, 1]);
    expect(kinds(three)).toEqual(['solana-lending', 'solana-lending', 'solana-swap']);
  });

  it('Withdraw → Bridge and Bridge → Supply: the universal bridge is funded by (and funds) the exact Solana USDC', () => {
    const out = workflowOf(lend('node-001', 'withdraw', 'kamino-main-usdc', '25'), bridge('node-002', { sourceNetwork: 'solana', destinationNetwork: 'base', amount: '25' }));
    const sequence = workflowSequence(out, lint)!;
    expect(kinds(out)).toEqual(['solana-lending', 'universal']);
    expect(sequence.steps[1]!).toMatchObject({ fundedBy: 0, input: { chainId: CHAIN, address: USDC, decimals: 6, amount: '25000000' } });
    expect(boundAmount(sequence.steps[1]!, [done('node-001', '24990000')])).toBe('24990000');
    const into = workflowOf(bridge('node-001', { sourceNetwork: 'base', destinationNetwork: 'solana', amount: '10' }), lend('node-002', 'supply', 'jupiter-lend-earn-usdc', '10'));
    const inbound = workflowSequence(into, lint)!;
    expect(kinds(into)).toEqual(['universal', 'solana-lending']);
    expect(inbound.steps[1]!).toMatchObject({ fundedBy: 0, input: { chainId: CHAIN, address: USDC, decimals: 6 } });
  });

  it('Repay → Withdraw: two independent lending steps (a repay delivers nothing to the wallet)', () => {
    const sequence = workflowSequence(workflowOf(lend('node-001', 'repay', 'kamino-main-usdc', '10'), lend('node-002', 'withdraw', 'kamino-main-sol', '1')), lint)!;
    expect(sequence.steps.map(step => [step.fundedBy, step.output?.address ?? null])).toEqual([[null, null], [null, null]]);
    expect(sequence.steps[0]!.input).toMatchObject({ address: USDC, amount: '10000000' });
    expect(sequence.steps[1]!.output).toEqual({ chainId: CHAIN, address: null, decimals: 9 });
    expect(deliveredByRecord('solana-lending', reconciled('supply', USDC, 6, '10000000', workflowOf()), { chainId: CHAIN, address: USDC, decimals: 6 })).toBeNull();
  });
});
