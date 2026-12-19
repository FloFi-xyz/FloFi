// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-PRODUCT-FIX-002 (P02): the workflow composes up to eight actions, so every position of an eight-step workflow can be named — by the
 * agent's typed target (`COPILOT_ORDINALS`, the model's output schema) and by FloFi's own step grammar — in Portuguese and English. A position the
 * workflow does not have is refused, never moved onto another step.
 */
import { describe, expect, it } from 'vitest';
import { COPILOT_ORDINALS, COPILOT_ORDINAL_INDEX, COPILOT_OUTPUT_SCHEMA_V2 } from './copilot-intent-v2';
import { findStepReference, readStepEdit } from './step-reference';
import { readPositionAnswer } from './copilot-positions';
import { CopilotSession, intent } from './copilot-session.test-harness';
import { workflowSteps } from './workflow-steps';

const EIGHT = Array.from({ length: 8 }, (_, i) => `swap ${i + 1} USDC to WETH on Base slippage 50 bps`);

describe('P02: ordinals through the eighth step', () => {
  it('the typed target (and so the agent output schema) offers every position of the eight-step limit', () => {
    expect(COPILOT_ORDINALS).toEqual(['FIRST', 'SECOND', 'THIRD', 'FOURTH', 'FIFTH', 'SIXTH', 'SEVENTH', 'EIGHTH', 'LAST']);
    expect(Object.values(COPILOT_ORDINAL_INDEX)).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
    expect(JSON.stringify(COPILOT_OUTPUT_SCHEMA_V2)).toContain('"EIGHTH"');
  });

  it('reads the sixth, seventh and eighth step in Portuguese and English, as words, ordinals and numbers', () => {
    expect(readStepEdit('Altere o sexto passo para 2 USDC.')).toEqual({ kind: 'AMOUNT', target: { step: null, ordinal: 'SIXTH' }, amount: '2', asset: 'usdc' });
    expect(readStepEdit('Troque o valor do oitavo passo para 0,1 ETH.')).toEqual({ kind: 'AMOUNT', target: { step: null, ordinal: 'EIGHTH' }, amount: '0.1', asset: 'eth' });
    expect(readStepEdit('Mude a sétima etapa para 3')?.target).toEqual({ step: null, ordinal: 'SEVENTH' });
    expect(readStepEdit('Altere a 7ª etapa para 4')?.target).toEqual({ step: null, ordinal: 'SEVENTH' });
    expect(readStepEdit('Mude o passo 8 para 4')?.target).toEqual({ step: null, ordinal: 'EIGHTH' });
    expect(readStepEdit('Change the sixth step to 2 USDC.')).toEqual({ kind: 'AMOUNT', target: { step: null, ordinal: 'SIXTH' }, amount: '2', asset: 'usdc' });
    expect(readStepEdit('Change the eighth step amount to 0.1 ETH.')).toEqual({ kind: 'AMOUNT', target: { step: null, ordinal: 'EIGHTH' }, amount: '0.1', asset: 'eth' });
    expect(readStepEdit('change step 7 to 5')?.target).toEqual({ step: null, ordinal: 'SEVENTH' });
    expect(readStepEdit('change the 6th swap to 4')?.target).toEqual({ step: 'SWAP', ordinal: 'SIXTH' });
    expect(findStepReference('Remova a sétima ação.')).toEqual({ step: null, ordinal: 'SEVENTH' });
    expect(findStepReference('Remove the seventh action.')).toEqual({ step: null, ordinal: 'SEVENTH' });
    expect(findStepReference('Altere o passo 7.')).toEqual({ step: null, ordinal: 'SEVENTH' });
    expect(findStepReference('Edit step 7.')).toEqual({ step: null, ordinal: 'SEVENTH' });
    // Nine is beyond the workflow limit: never read as a position.
    expect(readStepEdit('change step 9 to 5')).toBeNull();
    expect(readPositionAnswer('a oitava')).toEqual({ kind: 'ORDINAL', ordinal: 'EIGHTH' });
    expect(readPositionAnswer('the sixth one')).toEqual({ kind: 'ORDINAL', ordinal: 'SIXTH' });
  });

  it('edits exactly the named step of an eight-step workflow and leaves the others untouched', () => {
    const session = new CopilotSession(EIGHT);
    const steps = workflowSteps(session.workflow, session.context);
    expect(steps).toHaveLength(8);
    const sixth = session.say('Altere o sexto passo para 2 USDC.', intent.edit({ amount: '2' }, { ordinal: 'SIXTH' }, 'PT'))!;
    expect(sixth).toMatchObject({ kind: 'PROPOSAL', command: { type: 'SET_SWAP_AMOUNT', nodeId: steps[5]!.nodeId, amount: '2' } });
    session.apply();
    const after = workflowSteps(session.workflow, session.context);
    expect(after.map(step => (step.detail as { amount?: string }).amount)).toEqual(['1', '2', '3', '4', '5', '2', '7', '8']);
    const eighth = session.say('Change the eighth step amount to 0.1.', intent.edit({ amount: '0.1' }, { ordinal: 'EIGHTH' }))!;
    expect(eighth).toMatchObject({ kind: 'PROPOSAL', command: { type: 'SET_SWAP_AMOUNT', nodeId: steps[7]!.nodeId, amount: '0.1' } });
  });

  it('removes the seventh action only, and refuses a position the workflow does not have', () => {
    const session = new CopilotSession(EIGHT);
    const steps = workflowSteps(session.workflow, session.context);
    expect(session.say('Remova a sétima ação.', intent.remove({ ordinal: 'SEVENTH' }, 'PT'))).toMatchObject({ kind: 'PROPOSAL', command: { type: 'REMOVE', nodeId: steps[6]!.nodeId } });
    session.dismiss();
    const short = new CopilotSession(EIGHT.slice(0, 3));
    const refused = short.say('Remove the seventh action.', intent.remove({ ordinal: 'SEVENTH' }))!;
    expect(refused.kind).not.toBe('PROPOSAL');
    expect(refused.text).toContain('This workflow has 3 steps');
    expect(short.pending).toBeNull();
  });
});
