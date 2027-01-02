// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-PRODUCT-FIX-002 (P06): failed, expired, partial and unresolved executions say what happened, whether funds moved and the safe next step,
 * and the footers never say "No warnings" beside an execution that needs attention. Production example: a Jupiter swap (0.1 SOL → USDC) whose
 * transaction expired showed only "Transaction expired" and "Execution needs attention".
 */
import { describe, expect, it } from 'vitest';
import { EXECUTION_EXPLANATIONS, executionOutcome } from './execution-explanation';
import { projectExecutionResult } from './execution-result';
import type { ExecutionLifecycle, LifecycleOperation, LifecycleState } from './execution-lifecycle';
import { canvasFootLine } from '../components/workflow-canvas';

const SOLANA = 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp', BASE = 'eip155:8453';
const op = (state: LifecycleState, patch: Partial<LifecycleOperation> = {}): LifecycleOperation => ({ id: `op-${state}-${patch.hash ?? 'x'}`, nodeId: 'node-002', title: 'Swap',
  state, label: state, hash: null, chain: SOLANA, explorer: null, fee: null, approval: false, intent: false, wallet: true, ...patch });
const run = (operations: LifecycleOperation[], state: ExecutionLifecycle['state'] = 'attention'): ExecutionLifecycle => ({ started: true, restored: false, local: false, planUnavailable: false,
  steps: operations.map((o, i) => ({ id: `s${i}`, number: i + 1, action: 'Swap', input: '0.1 SOL', pair: null, network: 'Solana', provider: 'Jupiter', tokens: [], state: o.state,
    label: o.label, operations: [o] })), active: null, completed: operations.filter(o => o.state === 'confirmed').length, label: '', message: '', state, runKey: 'run-expired-swap',
  fingerprint: '', busy: false } as unknown as ExecutionLifecycle);
const tr = (value: string, ...parameters: (string | number)[]) => parameters.reduce<string>((text, p, i) => text.replace(`{${i}}`, String(p)), value);

describe('P06: the three answers for each ending', () => {
  it('the expired Jupiter swap: what happened, no funds moved and no fee (it can no longer land), refresh the quote', () => {
    const result = projectExecutionResult(run([op('expired', { hash: '5'.repeat(88), label: 'Transaction expired' })]))!;
    expect(result.label).toBe('Transaction expired');
    expect(result.message).toBe(EXECUTION_EXPLANATIONS.EXPIRED);
    expect(result.message).toMatch(/moved no funds/);
    expect(result.message).toMatch(/Refresh the quote/);
  });
  it('distinguishes not submitted, declined, reverted (fee charged), unresolved (never repeat) and partial completion', () => {
    expect(executionOutcome([op('not-submitted')])).toBe('NOT_SUBMITTED');
    expect(executionOutcome([op('failed', { label: 'Wallet request declined' })])).toBe('DECLINED');
    expect(executionOutcome([op('failed', { hash: '0x' + 'a'.repeat(64), chain: BASE })])).toBe('REVERTED');
    expect(EXECUTION_EXPLANATIONS.REVERTED).toMatch(/fee for the attempt was still charged/);
    expect(executionOutcome([op('uncertain', { hash: '0x' + 'b'.repeat(64), chain: BASE })])).toBe('UNRESOLVED');
    expect(EXECUTION_EXPLANATIONS.UNRESOLVED).toMatch(/Do not sign it again/);
    expect(executionOutcome([op('confirmed', { hash: '0x1' }), op('failed', { hash: '0x2', chain: BASE })])).toBe('PARTIAL');
    // An EVM transaction with a hash that "expired" is not claimed fee-free or non-executed.
    expect(executionOutcome([op('expired', { hash: '0x' + 'c'.repeat(64), chain: BASE })])).toBe('INCOMPLETE');
    // Settlement still running is not a failure.
    expect(executionOutcome([op('pending', { hash: '0x3' })])).toBeNull();
    expect(executionOutcome([op('settling', { hash: '0x4' })])).toBeNull();
  });
  it('never says funds did not move when a step is confirmed, and never recommends signing an unresolved request again', () => {
    const partial = projectExecutionResult(run([op('confirmed', { hash: '0x1', chain: BASE }), op('expired', { hash: '5'.repeat(88) })]))!;
    expect(partial.label).toBe('Execution partially completed');
    expect(partial.message).toBe(EXECUTION_EXPLANATIONS.PARTIAL);
    expect(partial.message).not.toMatch(/no funds moved|moved no funds/);
    const unresolved = projectExecutionResult(run([op('uncertain', { hash: '0x1', chain: BASE })], 'uncertain'))!;
    expect(unresolved.message).toBe(EXECUTION_EXPLANATIONS.UNRESOLVED);
    expect(unresolved.message).not.toMatch(/sign again/i);
  });
  it('the Canvas footer says the execution needs attention, never "No warnings", while the authoring review is clean', () => {
    expect(canvasFootLine(1, { attention: [], invalid: false, execution: 'attention' }, tr)).toBe('1 step · Execution needs attention');
    expect(canvasFootLine(1, { attention: [], invalid: false, execution: 'uncertain' }, tr)).toBe('1 step · Execution status uncertain');
    expect(canvasFootLine(1, { attention: [], invalid: false }, tr)).toBe('1 step · No warnings');
  });
});
