// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest';
import { baseAssetRegistry, referenceRegistry } from '@defi-workflow-engine/action-registry';
import { createReviewContext, lintWorkflow } from '@defi-workflow-engine/reference-linter';
import { parseLocalCommand } from './commands';
import { editorReducer, initialEditor, type EditorState } from './editor';
import type { Workflow } from './initial-workflow';
import { presentSequence, sequenceSimulationSteps, sequenceFundingMessage } from './sequence-presentation';
import { workflowSequence } from './workflow-sequence';
import { workflowProgressView } from './workflow-progress';
import type { SequenceView } from '../state/workflow-store';

const context = createReviewContext({ registryId: referenceRegistry.registryId, capabilityId: referenceRegistry.capabilities[0]!.id, actionId: referenceRegistry.actions[0]!.id,
  assets: baseAssetRegistry });
const OWNER = '0x1111111111111111111111111111111111111111';
function author(...sentences: string[]): Workflow {
  let state: EditorState = initialEditor();
  for (const sentence of sentences) {
    state = editorReducer(state, parseLocalCommand(sentence, state.workflow, context, OWNER), context);
    expect(state.error).toBeNull();
  }
  return state.workflow;
}
// The dependent step is built by the production sequence constructor: step 0 delivers WETH to the owner's own wallet (ownerReceives) and
// step 1 spends that delivery, so `fundedBy`, `funding[].input` and `ownerReceives` carry their real semantics rather than a cast fixture.
const WORKFLOW = author('swap 10 USDC to WETH on Base slippage 100 bps', 'swap 0.004 WETH to USDC on Base slippage 100 bps');
const sequence = workflowSequence(WORKFLOW,
  workflow => lintWorkflow(workflow, context))!;
const [producer, funded] = sequence.steps;

function view(fundingIssue: SequenceView['fundingIssue']): SequenceView {
  return { steps: sequence.steps, cursor: 1, current: funded!, completed: [], bound: null, fundingIssue, finished: false };
}

describe('BUILD-FLOFI-MAINNET-BRIDGE-RECONCILIATION-003 sequence funding gates', () => {
  it('builds a dependent step funded by an owner-receiving producer', () => {
    expect(producer).toMatchObject({ ownerReceives: true, fundedBy: null });
    expect(funded).toMatchObject({ index: 1, fundedBy: 0, funding: [{ fundedBy: 0 }] });
  });

  it('explains why a dependent step is blocked when the producer delivery is not independently proven (the store test guards the blocking)', () => {
    expect(sequenceFundingMessage(view('DELIVERY_NOT_PROVEN'))).toMatch(/not independently proven/);
    expect(sequenceFundingMessage(view('DELIVERY_NOT_PROVEN'), 'PT')).toMatch(/comprovou essa entrega/);
  });

  it('keeps the existing zero-delivery and bound-refusal messages', () => {
    expect(sequenceFundingMessage(view('NOTHING_DELIVERED'))).toMatch(/delivered none/);
    expect(sequenceFundingMessage(view('BOUND_REFUSED'))).toMatch(/refuses that amount/);
    expect(sequenceFundingMessage(view(null))).toBeNull();
  });

  it('never blocks an independent step', () => {
    expect(sequenceFundingMessage({ ...view('DELIVERY_NOT_PROVEN'), cursor: 0, current: producer! })).toBeNull();
  });
});

describe('BUILD-FLOFI-EXECUTION-CONTINUITY-FIX-001 (P04): what a step-by-step simulation covers', () => {
  const states = (cursor: number, simulated: boolean | 'QUOTED') => {
    const at: SequenceView = { ...view(null), cursor, current: sequence.steps[cursor]!, completed: cursor ? [{ runKey: 'run-0001', received: null } as unknown as SequenceView['completed'][number]] : [] };
    return sequenceSimulationSteps(presentSequence(WORKFLOW, context, at), simulated).map(step => [step.state, step.text.key, ...step.text.args]);
  };
  it('only the current step is simulated; a step that spends an earlier delivery says which one it waits for', () => {
    expect(states(0, true)).toEqual([['SIMULATED', 'Simulated'], ['WAITS', 'Simulated after step {0}', '1']]);
    expect(states(0, false)[0]).toEqual(['PENDING', 'Not simulated yet']);
    expect(states(0, 'QUOTED')[0]).toEqual(['PENDING', 'Price quoted']);
    expect(states(1, true)).toEqual([['COMPLETED', 'Completed'], ['SIMULATED', 'Simulated']]);
  });
});

it('BUILD-FLOFI-WORKFLOW-FAST-CONTINUATION-001: a bridge that delivered and still settles is not a completed step, in the list and in the count', () => {
  const done = { nodeId: producer!.nodeId, node: '', received: '4000000000000000', runKey: 'run' }, shown = (completed: SequenceView['completed']) => presentSequence(WORKFLOW, context, { ...view(null), completed });
  const settling = shown([{ ...done, settling: { level: 'CONFIRMED', others: '0', at: '2026-12-31T12:00:00.000Z' } }]);
  expect(settling.steps.map(step => step.state)).toEqual(['SETTLING', 'CURRENT']);
  expect(settling.steps[0]!.delivered).toBe('0.004 WETH');
  expect(sequenceSimulationSteps(settling, true).map(step => step.text.key)).toEqual(['Delivered · awaiting final confirmation', 'Simulated']);
  expect(workflowProgressView({ sequence: settling, live: null })).toMatchObject({ completed: 0, total: 2, finished: false, steps: [{ phase: 'DELIVERED_SETTLING', text: { key: 'Delivered · awaiting final confirmation' } }, {}] });
  expect(shown([done]).steps[0]!.state).toBe('COMPLETED');
});
it('KAN-158: a step whose producer delivered less than it was asked to spend says so; one that got enough, and one that asked for a share, do not', () => {
  const done = (received: string) => ({ nodeId: producer!.nodeId, node: '', received, runKey: 'run' }), funding = (received: string, steps = sequence.steps) => presentSequence(WORKFLOW, context, { ...view(null), steps, completed: [done(received)] }).steps[1]!.funding;
  expect(funding('3000000000000000')).toEqual({ from: 1, cap: '0.004 WETH', bound: '0.003 WETH', reduced: true });
  expect(funding('4000000000000000')).toEqual({ from: 1, cap: '0.004 WETH', bound: '0.004 WETH' });
  // Another step already took part of the same delivery: only what is left is said, and spent.
  const taken = { ...done('5000000000000000'), allocations: [{ fundedBy: 0, input: funded!.input!, used: '3000000000000000' }] };
  expect(presentSequence(WORKFLOW, context, { ...view(null), completed: [taken] }).steps[1]!.funding).toEqual({ from: 1, cap: '0.004 WETH', bound: '0.002 WETH', reduced: true });
  expect(funding('3000000000000000', sequence.steps.map((step, i) => i ? { ...step, share: 5_000 } : step))).not.toHaveProperty('reduced');
});
