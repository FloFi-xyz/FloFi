// SPDX-License-Identifier: AGPL-3.0-only
// BUILD-FLOFI-AI-ORCHESTRATION-001: which step of a turn means nothing any more when an earlier one was not done, read from the calls alone.
import { describe, expect, it } from 'vitest';
import { account, answer, guardians, guided, journey, portfolio, steps, type AgentCall } from '../test-utils/agent-turn';
import { needsDone, opensPlan, redirects, turnParts, type TurnPart } from './agent-turn-order';
import { agentTurnSteps } from './copilot-conversation';
import { act } from './copilot-session.test-harness';

const parts = (...calls: readonly AgentCall[]): readonly TurnPart[] => { const result = answer(calls); return agentTurnSteps(result).map(step => ({ step, result })); };
const needs = (before: AgentCall, next: AgentCall): boolean => { const [first, second] = parts(before, next); return needsDone(second!, first!); };
const ADDRESS = `0x${'5'.repeat(40)}`, save = account('manage_recipients', { op: 'SAVE', label: 'Maria', address: ADDRESS });
const pay = (fields: Record<string, unknown>) => steps([act.transfer({ network: 'BASE', asset: 'USDC', amount: '10', recipient: null, ...fields } as never)]), swap = steps([act.swap({ network: 'BASE', inputAsset: 'USDC', outputAsset: 'ETH', amount: '10' })]);
const plans = (op: string, more: Record<string, unknown> = {}) => account('manage_plans', { op, ...more });

describe('what needs an earlier step to be done', () => {
  it('a contact that was not saved is nobody to pay, by that name only', () => {
    expect(needs(save, pay({ recipientRef: 'NAMED', recipientName: 'maria' }))).toBe(true); expect(needs(account('manage_recipients', { op: 'RENAME', ref: 'Ana', label: 'Maria' }), pay({ recipientRef: 'NAMED', recipientName: 'Maria' }))).toBe(true);
    expect(needs(save, pay({ recipientRef: 'NAMED', recipientName: 'Ana' }))).toBe(false); expect(needs(save, pay({ recipient: ADDRESS }))).toBe(false); expect(needs(save, swap)).toBe(false); expect(needs(save, portfolio())).toBe(false);
    expect(needs(account('manage_recipients', { op: 'LIST' }), pay({ recipientRef: 'NAMED', recipientName: 'Maria' }))).toBe(false);
  });
  it('a contact whose address is to change is not paid at the old one, however each call names them and whichever comes first', () => {
    const contacts = [{ id: 'r-ana', label: 'Ana' }, { id: 'r-bia', label: 'Bia' }], of = (call: AgentCall) => parts(call)[0]!, change = (ref: Record<string, unknown>) => account('manage_recipients', { op: 'CHANGE_ADDRESS', address: ADDRESS, ...ref });
    const ana = [pay({ recipientRef: '#1' }), pay({ recipientRef: 'NAMED', recipientName: 'ana' }), steps([act.swap({ network: 'BASE', inputAsset: 'USDC', outputAsset: 'ETH', amount: '10' }), act.transfer({ network: 'BASE', asset: 'USDC', amount: '10', recipient: null, recipientRef: '#1' } as never)]), guided({ action: 'BITCOIN_SEND', amount: '0.001', amountUnit: 'BTC', recipientRef: '#1' })];
    // One that can mean anyone may mean her.
    for (const ref of [{ ref: '[#1]' }, { ref: 'Ana' }, { ref: '[saved recipient]' }, { which: 'LAST' }]) for (const payment of ana) { expect(needsDone(of(payment), of(change(ref)), contacts)).toBe(true); expect(redirects(of(change(ref)), of(payment), contacts)).toBe(true); }
    for (const other of [pay({ recipientRef: '#2' }), pay({ recipient: ADDRESS }), pay({ recipientRef: 'SELF' }), swap, portfolio()]) { expect(needsDone(of(other), of(change({ ref: '[#1]' })), contacts)).toBe(false); expect(redirects(of(change({ ref: 'Ana' })), of(other), contacts)).toBe(false); }
    // A name that is another contact's already is not theirs to give: the one who has it is not paid in their place.
    const taken = account('manage_recipients', { op: 'SAVE', label: '[#1]', address: ADDRESS }); expect(needsDone(of(ana[0]!), of(taken), contacts)).toBe(true); expect(redirects(of(taken), of(ana[0]!), contacts)).toBe(true); expect(redirects(of(save), of(ana[0]!), contacts)).toBe(false);
    expect(redirects(of(account('manage_recipients', { op: 'REMOVE', ref: '[#1]' })), of(ana[0]!), contacts)).toBe(false); expect(redirects(of(portfolio()), of(ana[0]!), contacts)).toBe(false);
  });
  it('a plan that was not opened, or a wallet not chosen, is not the one to change', () => {
    for (const before of [plans('OPEN', { ref: 'Monday' }), plans('NEW'), account('manage_wallets', { op: 'SELECT', ref: 'Cold' })]) { expect(needs(before, swap)).toBe(true); expect(needs(before, journey('REVIEW'))).toBe(true); expect(needs(before, guided({ action: 'BITCOIN_BUY', asset: 'USDC', network: 'BASE', amount: '10', amountUnit: 'ASSET' }))).toBe(true); expect(needs(before, portfolio())).toBe(false); expect(needs(before, guardians({ op: 'LIST' }))).toBe(false); }
    expect(needs(plans('OPEN', { ref: 'Monday' }), plans('RENAME', { label: 'Friday' }))).toBe(true); expect(needs(plans('OPEN', { ref: 'Monday' }), plans('LIST'))).toBe(false); expect(needs(plans('LIST'), swap)).toBe(false);
  });
  it('a plan that was not built is not saved, renamed or copied; another one by its name is', () => {
    expect(needs(swap, plans('SAVE', { label: 'Monday' }))).toBe(true); expect(needs(swap, plans('DUPLICATE'))).toBe(true); expect(needs(swap, plans('RENAME', { ref: 'Old', label: 'New' }))).toBe(false); expect(needs(swap, plans('OPEN', { ref: 'Old' }))).toBe(false); expect(needs(journey('STATUS'), plans('SAVE', { label: 'Monday' }))).toBe(false);
  });
});

describe('the order of a turn', () => {
  const asked = (part: TurnPart) => part.step.kind === 'ASK' && part.step.ask.kind === 'ACCOUNT' ? `${part.step.ask.asked.area} ${'op' in part.step.ask.asked ? part.step.ask.asked.op : ''}` : part.step.kind;
  it('a new plan with an operation beside it is that operation in a plan of its own, whichever was named first', () => {
    for (const calls of [[plans('NEW'), swap], [swap, plans('NEW')]]) {
      const [only, ...rest] = turnParts(answer(calls), true); expect(rest).toEqual([]); expect(only!.step.kind).toBe('PLAN'); expect(only!.result.typed?.placement).toBe('NEW');
      // Where the chat keeps no plan apart, nothing is moved.
      expect(turnParts(answer(calls), false).map(asked)).toEqual(calls[0] === swap ? ['PLAN', 'PLANS NEW'] : ['PLANS NEW', 'PLAN']);
    }
  });
  it('a new plan beside anything else comes last: it ends the conversation the rest is answered in', () => {
    expect(turnParts(answer([plans('NEW'), plans('LIST')], 'Slippage is a price move.'), true).map(asked)).toEqual(['WORDS', 'PLANS LIST', 'PLANS NEW']); expect(turnParts(answer([plans('NEW')]), true).map(asked)).toEqual(['PLANS NEW']);
    expect(turnParts(answer([plans('SAVE', { label: 'Monday' }), swap]), true).map(asked)).toEqual(['PLANS SAVE', 'PLAN']);
  });
  it('only a plan that is opened is the one the rest is about', () => { const of = (call: AgentCall) => opensPlan(parts(call)[0]!); expect([of(plans('OPEN', { ref: 'Monday' })), of(plans('PREPARE', { ref: 'Monday' })), of(plans('LIST')), of(swap)]).toEqual([true, false, false, false]); });
});
