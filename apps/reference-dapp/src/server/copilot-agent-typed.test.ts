// SPDX-License-Identifier: AGPL-3.0-only
/** BUILD-FLOFI-AI-ORCHESTRATION-001: the agent's typed arguments at the server's boundary: what a call may state beside the interpreter's shapes, what comes out, and what is told to the model. */
import { describe, expect, it } from 'vitest';
import { act } from '../domain/copilot-session.test-harness';
import { COPILOT_OUTPUT_SCHEMA_V2 } from '../domain/copilot-intent-v2';
import { agentToolDefinitions, workflowCall } from './copilot-agent';

const call = (name: string, args: Record<string, unknown>) => workflowCall(name, JSON.stringify({ language: 'EN', ...args }), null)!;
const read = (name: string, args: Record<string, unknown>) => { const out = call(name, args); if (!out.ok || out.terminal.kind !== 'INTENT') throw new Error(JSON.stringify(out)); return out.terminal; };
const refused = (name: string, args: Record<string, unknown>) => { const out = call(name, args); if (out.ok) throw new Error(JSON.stringify(out)); return out.output as { ok: false; code: string; detail: string }; };
const swap = (fields: Record<string, unknown> = {}) => act.swap({ network: 'BASE', inputAsset: 'USDC', outputAsset: 'ETH', ...fields });
const OTHER_ADDRESS = `0x${'2'.repeat(40)}`;
const send = (fields: Record<string, unknown> = {}) => act.transfer({ network: 'BASE', asset: 'USDC', amount: '5', ...fields });

describe('what a call states beside the intent', () => {
  it('leaves the intent exactly the interpreter\'s shape, and is absent when nothing is stated', () => {
    const plain = read('propose_workflow_steps', { actions: [swap({ amount: '5' })] });
    expect(plain).toEqual({ kind: 'INTENT', intent: expect.objectContaining({ kind: 'ACTION', action: swap({ amount: '5' }) }) });
    const typed = read('propose_workflow_steps', { actions: [{ ...swap(), share: { kind: 'ALL', value: null }, amountSaid: null }], placement: 'NEW' });
    expect(typed.intent).toMatchObject({ action: swap() }); expect(Object.keys((typed.intent as unknown as { action: object }).action)).not.toContain('share');
    expect(typed.typed).toEqual({ steps: [{ share: { kind: 'ALL' } }], placement: 'NEW' });
  });
  it('keeps each step\'s own fields in the order of the steps', () => {
    const { intent, typed } = read('propose_workflow_steps', { actions: [{ ...swap({ amount: '1000' }), amountSaid: 'mil' }, { ...send(), recipientRef: 'NAMED', recipientName: 'Ana' }] });
    expect(intent.kind).toBe('COMPOSITION'); expect(typed).toEqual({ steps: [{ amountSaid: 'mil' }, { recipientRef: 'NAMED', recipientName: 'Ana' }] });
  });
  it.each([['[#2]', { recipientRef: '#2' }], ['#2', { recipientRef: '#2' }], ['SELF', { recipientRef: 'SELF' }], ['CONNECTED_OWNER', { recipientRef: 'SELF' }]])('reads %s in the place of an address as whose wallet it is', (recipient, step) => {
    const { intent, typed } = read('propose_workflow_steps', { actions: [send({ recipient })] });
    expect(intent).toMatchObject({ action: { recipient: null } }); expect(typed).toEqual({ steps: [step] });
  });
  it('the mask of a contact with no number is the name FloFi hid, and two destinations for one payment go back to the model: neither is paid', () => {
    const detail = (name: string, args: Record<string, unknown>) => refused(name, args).detail;
    const bridge = act.bridge({ sourceNetwork: 'BASE', destinationNetwork: 'ARBITRUM', asset: 'USDC', amount: '10' });
    for (const step of [send({ recipient: '[saved recipient]' }), { ...bridge, recipient: '[saved recipient]' }]) expect(read('propose_workflow_steps', { actions: [step] }))
      .toMatchObject({ intent: { action: { recipient: null } }, typed: { steps: [{ recipientRef: 'NAMED', recipientName: '[saved recipient]' }] } });
    expect(detail('propose_workflow_steps', { actions: [{ ...send({ recipient: '[#1]' }), recipientRef: '#2' }] })).toContain('never two');
    for (const recipientRef of ['#1', 'SELF']) {
      expect(detail('propose_workflow_steps', { actions: [{ ...send({ recipient: OTHER_ADDRESS }), recipientRef }] })).toContain('never two');
      expect(detail('change_workflow_step', { mode: 'EDIT', target: {}, changes: { recipient: OTHER_ADDRESS, recipientRef } })).toContain('never two');
      expect(detail('plan_workflow_for_goal', { goal: { source: { network: 'BASE', asset: 'USDC', amount: '5' }, target: { network: 'ARBITRUM', asset: 'USDC', use: 'HOLD' }, recipient: OTHER_ADDRESS, recipientRef } })).toContain('never two');
    }
    // The same one said twice is one.
    expect(read('propose_workflow_steps', { actions: [{ ...send({ recipient: '[#1]' }), recipientRef: '#1' }] }).typed).toEqual({ steps: [{ recipientRef: '#1' }] });
    expect(read('propose_workflow_steps', { actions: [{ ...send({ recipient: '[saved recipient]' }), recipientRef: '#1' }] }).typed).toEqual({ steps: [{ recipientRef: '#1' }] });
  });
  it('reads a change of only a typed field, one payment of a batch, the scope and "all of them"', () => {
    expect(read('change_workflow_step', { mode: 'EDIT', target: { step: null, ordinal: null }, scope: 'PROPOSED', changes: { amountChange: { op: 'INCREASE', value: '10', unit: 'PERCENT' } } }))
      .toMatchObject({ intent: { kind: 'EDIT', changes: { amount: null } }, typed: { scope: 'PROPOSED', change: { amountChange: { op: 'INCREASE', value: '10', unit: 'PERCENT' } } } });
    expect(read('change_workflow_step', { mode: 'EDIT', target: {}, changes: { recipientRef: '#2' }, payment: { op: 'CHANGE', ref: '#1' } }).typed).toEqual({ change: { recipientRef: '#2', payment: { op: 'CHANGE', ref: '#1' } } });
    expect(read('remove_workflow_step', { target: { step: 'SWAP', ordinal: null }, all: true }).typed).toEqual({ all: true });
    expect(read('remove_workflow_step', { target: { step: 'SWAP', ordinal: null }, all: false }).typed).toBeUndefined();
  });
  it('a goal states its protocol, and one that has none is not given Aave', () => {
    const goal = { source: { network: 'SOLANA', asset: 'USDC', amount: '100' }, target: { network: null, asset: null, use: 'SUPPLY' } };
    expect(read('plan_workflow_for_goal', { goal: { ...goal, protocol: 'JUPITER_LEND' } }).typed).toEqual({ goal: { protocol: 'JUPITER_LEND' } });
    expect(read('plan_workflow_for_goal', { goal }).typed).toBeUndefined();
  });
});

describe('what a model is told so it corrects its call', () => {
  it.each([
    ['propose_workflow_steps', { actions: [{ ...swap({ amount: '5' }), share: { kind: 'ALL' } }] }, 'arguments.actions[0]: give one of amount, share'],
    ['change_workflow_step', { mode: 'EDIT', target: {}, changes: { amount: '5', amountChange: { op: 'INCREASE', value: '1', unit: 'TOKEN' } } }, 'arguments.changes: give one of amount, amountChange'],
    ['plan_workflow_for_goal', { goal: { source: { network: 'BASE', asset: 'USDC', amount: '5' }, target: { network: 'BASE', asset: 'ETH', use: 'HOLD' }, share: { kind: 'ALL' } } }, 'arguments.goal: give one of source.amount, share'],
    ['propose_workflow_steps', { actions: [{ ...swap(), share: { kind: 'PERCENT', value: '150' } }] }, 'arguments.actions[0].share.value'],
    ['propose_workflow_steps', { actions: [swap({ amount: '5' }), { ...send(), recipientRef: 'my brother' }] }, 'arguments.actions[1].recipientRef'],
    ['propose_workflow_steps', { actions: [swap({ amount: '5' })], insert: { position: 'BEFORE', anchor: { step: 'SWAP', ordinal: null } } }, 'arguments.insert'],
  ])('%s %j', (name, args, detail) => { const out = refused(name, args); expect(out.code).toBe('ARGUMENTS_INVALID'); expect(out.detail).toContain(detail); });
  it('never repeats what a private-looking value was', () => {
    expect(refused('propose_workflow_steps', { actions: [{ ...send(), recipientRef: '0x3333333333333333333333333333333333333333' }] }).detail).not.toContain('0x3333');
  });
});

describe('the tools a model sees', () => {
  const tools = agentToolDefinitions({ surface: 'WEB', workflow: true } as never) as readonly { name: string; description: string; parameters: unknown }[], of = (name: string) => JSON.stringify(tools.find(tool => tool.name === name));
  it('offer the typed fields and no place in the middle of the plan', () => {
    for (const field of ['share', 'amountSaid', 'recipientRef', 'recipientName', 'placement']) expect(of('propose_workflow_steps'), field).toContain(`"${field}"`);
    for (const field of ['amountChange', 'payment', 'scope', 'protocol']) expect(of('change_workflow_step'), field).toContain(`"${field}"`);
    expect(of('propose_workflow_steps')).not.toContain('"insert"'); expect(of('plan_workflow_for_goal')).toContain('KAMINO_LEND'); expect(of('plan_workflow_for_goal')).not.toContain('supply it on Aave');
  });
  it('and the interpreter\'s schema has none of them', () => { for (const field of ['"share"', '"amountSaid"', '"recipientRef"', '"amountChange"', '"placement"']) expect(JSON.stringify(COPILOT_OUTPUT_SCHEMA_V2)).not.toContain(field); });
});
