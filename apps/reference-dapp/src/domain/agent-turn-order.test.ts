// SPDX-License-Identifier: AGPL-3.0-only
// BUILD-FLOFI-AI-ORCHESTRATION-001: which step of a turn means nothing any more when an earlier one was not done, read from the calls alone.
import { describe, expect, it } from 'vitest';
import { account, alert, answer, guardians, guided, journey, portfolio, propose, steps, type AgentCall } from '../test-utils/agent-turn';
import { afterCorrection, needsDone, opensPlan, redirects, stepKey, turnParts, type TurnPart } from './agent-turn-order';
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
  it('a purchase with money that could not be made stops the step that says no amount, and nothing that stands by itself', () => {
    const funds = (op: string) => account('add_funds', { op, currency: 'BRL' }), supply = (amount: string | null) => steps([act.lending('SUPPLY', { network: 'BASE', asset: 'USDC', amount })]);
    expect(needs(funds('ADD'), supply(null))).toBe(true); expect(needs(funds('ADD'), steps([act.swap({ network: 'BASE', inputAsset: 'USDC', outputAsset: 'ETH', amount: null } as never)]))).toBe(true); expect(needs(funds('ADD'), guided({ action: 'PERPS_OPEN', market: 'BTC', side: 'LONG' }))).toBe(true);
    for (const next of [supply('50'), swap, journey('STATUS'), journey('REVIEW'), portfolio(), plans('LIST')]) expect(needs(funds('ADD'), next)).toBe(false);
    expect(needs(funds('WITHDRAW'), supply(null))).toBe(false);
    // Half of another token, or a value they said, is of what they have.
    const swapOf = (fields: Record<string, unknown>) => steps([act.swap({ network: 'BASE', inputAsset: 'ETH', outputAsset: 'USDC', amount: null, ...fields } as never)]);
    expect(needs(funds('ADD'), swapOf({ share: { kind: 'PERCENT', value: '50' } }))).toBe(false); expect(needs(funds('ADD'), swapOf({ inputAsset: 'USDC', outputAsset: 'ETH', share: { kind: 'USD', value: '20' } }))).toBe(false); expect(needs(funds('ADD'), swapOf({ inputAsset: 'USDC', outputAsset: 'ETH', share: { kind: 'ALL' } }))).toBe(true);
    const bitcoin = account('add_funds', { op: 'ADD', currency: 'BRL', asset: 'BTC' }); expect(needs(bitcoin, steps([act.lending('SUPPLY', { network: 'BASE', asset: 'cbBTC', share: { kind: 'ALL' } })]))).toBe(true); expect(needs(bitcoin, steps([act.lending('SUPPLY', { network: 'BASE', asset: 'USDC', share: { kind: 'ALL' } })]))).toBe(false);
    // What is taken out of a deposit or lent, and what an earlier step pays for, needs no purchase. A pool that waits for its USDC does.
    const pool = (deposits: readonly Record<string, unknown>[]) => steps([act.catalogLiquidity({ network: 'BASE', deposits, rangeUnit: 'FULL' } as never)]), eth = { asset: 'ETH', maxAmount: '0.1' };
    for (const type of ['WITHDRAW', 'BORROW']) expect(needs(funds('ADD'), steps([act.lending(type, { network: 'BASE', asset: 'USDC' })]))).toBe(false);
    expect(needs(funds('ADD'), steps([act.swap({ network: 'BASE', inputAsset: 'ETH', outputAsset: 'USDC', amount: '1' }), act.lending('SUPPLY', { network: 'BASE', asset: 'USDC' })]))).toBe(false);
    expect(needs(funds('ADD'), pool([eth]))).toBe(true); expect(needs(funds('ADD'), pool([eth, { asset: 'USDC', maxAmount: '50' }]))).toBe(false);
  });
  it('a conversion of Bitcoin to their own wallet waits for the wallet that was not chosen; one to an address or a contact does not', () => {
    const wallet = account('manage_wallets', { op: 'SELECT', ref: 'Cold' }), convert = (to: Record<string, unknown> = {}) => guided({ action: 'BITCOIN_CONVERT', asset: 'USDC', network: 'BASE', amount: '0.01', amountUnit: 'BTC', ...to });
    expect(needs(wallet, convert())).toBe(true); expect(needs(wallet, convert({ recipientRef: 'SELF' }))).toBe(true); expect(needs(wallet, convert({ recipient: ADDRESS }))).toBe(false); expect(needs(wallet, convert({ recipientRef: '#1' }))).toBe(false);
    // It puts nothing on the Canvas, so nothing that is saved from there waits for it.
    expect(needs(convert(), plans('SAVE', { label: 'Monday' }))).toBe(false); expect(needs(plans('OPEN', { ref: 'Monday' }), convert())).toBe(false);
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

describe('what is left of a turn after the model corrected a call of it', () => {
  type Given = { readonly calls: readonly AgentCall[]; readonly notRunKinds?: readonly string[]; readonly notRun?: number };
  const of = ({ calls, notRunKinds, notRun = notRunKinds?.length ?? 0 }: Given) => answer(calls, '', { notRun: notRun || undefined, notRunKinds }), told = ({ step, result }: TurnPart) => step.kind === 'ASK' ? step.ask.kind : step.kind === 'PLAN' && result.intent === null && !result.lifecycle ? 'SAID' : step.kind;
  /** The parts after the one at `at` was corrected with `again`, once those before it were done, and what is said not to have run. */
  const left = (first: Given, at: number, again: Given) => { const parts = turnParts(of(first), false), next = afterCorrection(parts[at]!, of(again), parts.slice(at + 1), new Set(parts.slice(0, at).flatMap(part => stepKey(part) ?? [])))!;
    return [next.map(told), next.flatMap(({ step, result }) => step.kind === 'PLAN' && result.notRun ? [[result.notRun, result.notRunKinds ?? []]] : [])]; };
  const eth = propose([alert('ETH', 'LT', '3000')]), wrong = propose([alert('BTC', 'LT', '3000')]), other = steps([act.swap({ network: 'BASE', inputAsset: 'USDC', outputAsset: 'WETH', amount: '10' })]);
  it('nothing the correction says again is done twice, whichever of the two was stopped', () => {
    expect(left({ calls: [wrong, swap] }, 0, { calls: [eth, swap] })).toEqual([['AUTOMATIONS', 'PLAN'], []]);
    expect(left({ calls: [swap, wrong] }, 1, { calls: [swap, eth] })).toEqual([['AUTOMATIONS'], []]);
    expect(left({ calls: [other, eth, portfolio()] }, 0, { calls: [swap, eth] })).toEqual([['PLAN', 'AUTOMATIONS', 'PORTFOLIO'], []]);
    expect(left({ calls: [wrong, swap] }, 0, { calls: [eth] })).toEqual([['AUTOMATIONS', 'PLAN'], []]);
    // Its own reading of the plan is the one that is done.
    const [, plan] = afterCorrection(...((parts: readonly TurnPart[]) => [parts[0]!, of({ calls: [eth, swap] }), parts.slice(1), new Set<string>()] as const)(turnParts(of({ calls: [wrong, other] }), false)))!; expect(plan!.result.intent).toEqual(of({ calls: [swap] }).intent);
  });
  it('nor is what was put in a new plan, which the correction cannot say again', () => {
    const parts = turnParts(of({ calls: [plans('NEW'), swap, wrong] }), true), done = new Set([stepKey(parts[0]!)!]); expect(parts[0]!.result.typed?.placement).toBe('NEW');
    expect(afterCorrection(parts[1]!, of({ calls: [swap, eth] }), [], done, true)!.map(told)).toEqual(['AUTOMATIONS']); expect(afterCorrection(parts[1]!, of({ calls: [other, eth] }), [], done, true)!.map(told)).toEqual(['PLAN', 'AUTOMATIONS']);
  });
  it('an answer that asks for nothing but what is done corrects nothing', () => {
    const parts = turnParts(of({ calls: [swap, wrong] }), false), done = new Set([stepKey(parts[0]!)!]); expect(afterCorrection(parts[1]!, of({ calls: [swap] }), [], done)).toBeNull(); expect(afterCorrection(parts[1]!, of({ calls: [swap], notRunKinds: ['PLAN'] }), [], done)).toBeNull();
    expect(afterCorrection(parts[1]!, of({ calls: [swap, eth] }), [], done)).toHaveLength(1);
  });
  it('and what had no room is one thing left, whether one of them says it or both', () => {
    const PLAN = { notRunKinds: ['PLAN'] };
    for (const again of [{ calls: [swap], ...PLAN }, { calls: [swap] }]) expect(left({ calls: [other], ...PLAN }, 0, again)).toEqual([['PLAN'], [[1, ['PLAN']]]]);
    for (const again of [{ calls: [eth, swap], ...PLAN }, { calls: [eth] }, { calls: [eth, swap] }]) expect(left({ calls: [wrong, swap], ...PLAN }, 0, again)).toEqual([['AUTOMATIONS', 'PLAN'], [[1, ['PLAN']]]]);
    // It was said with the plan that is done.
    for (const again of [{ calls: [swap, eth], ...PLAN }, { calls: [eth] }]) expect(left({ calls: [swap, wrong], ...PLAN }, 1, again)).toEqual([['AUTOMATIONS'], []]);
    expect(left({ calls: [swap, wrong] }, 1, { calls: [swap, eth], ...PLAN })).toEqual([['AUTOMATIONS', 'SAID'], [[1, ['PLAN']]]]);
    // Two things are two, and one that has its room now is done.
    expect(left({ calls: [other], notRunKinds: ['ACCOUNT'] }, 0, { calls: [swap], ...PLAN })).toEqual([['PLAN'], [[2, ['ACCOUNT', 'PLAN']]]]);
    expect(left({ calls: [other], notRunKinds: ['AUTOMATIONS'] }, 0, { calls: [swap, eth] })).toEqual([['PLAN', 'AUTOMATIONS'], []]);
    expect(left({ calls: [wrong, other], notRunKinds: ['AUTOMATIONS'] }, 0, { calls: [eth, swap] })).toEqual([['AUTOMATIONS', 'PLAN'], [[1, ['AUTOMATIONS']]]]);
    expect(left({ calls: [other], notRun: 2, notRunKinds: ['PLAN'] }, 0, { calls: [swap], notRun: 1 })).toEqual([['PLAN'], [[2, ['PLAN']]]]);
  });
});
