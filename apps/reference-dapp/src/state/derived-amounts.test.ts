// SPDX-License-Identifier: AGPL-3.0-only
// BUILD-FLOFI-AI-ORCHESTRATION-001: the amounts of a plan FloFi took from a balance stay with the plan in this tab, and leave with the sign-out.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parseLocalCommand } from '../domain/commands';
import { contextFor } from '../domain/copilot-test-fixtures';
import { editorReducer } from '../domain/editor';
import { emptyWorkflow, isPreparedWorkflow, type Workflow } from '../domain/initial-workflow';
import { conversationStorage, DERIVED_AMOUNTS_STORAGE_KEY, forgetConversations } from '../domain/conversation-persistence';
import { takenFromBalance } from './balance-picks';
import { copyIdFor, derivedAmountsOf, keepDerivedAmounts, planChanged, planOfPosition, privateAmountsOf, takenFromPlan } from './derived-amounts';

let map: Map<string, string>;
beforeEach(() => {
  map = new Map();
  vi.stubGlobal('window', { sessionStorage: { get length() { return map.size; }, key: (index: number) => [...map.keys()][index] ?? null, getItem: (key: string) => map.get(key) ?? null, setItem: (key: string, value: string) => { map.set(key, value); }, removeItem: (key: string) => { map.delete(key); } } });
});
afterEach(() => { vi.unstubAllGlobals(); });

describe('the amounts of a plan that came from a balance', () => {
  it('are kept by plan and added to, and only what reads as an amount is', () => {
    keepDerivedAmounts('plan-a', ['12.5', 'half', '-1']); keepDerivedAmounts('plan-a', ['12.5', '3']); keepDerivedAmounts('plan-b', ['7']);
    expect(derivedAmountsOf('plan-a')).toEqual(['12.5', '3']); expect(derivedAmountsOf('plan-b')).toEqual(['7']); expect(derivedAmountsOf('plan-c')).toEqual([]);
  });
  it('a broken or foreign value is none, and many plans never grow without a bound', () => {
    for (const value of ['{', '{"a":1}', '[["plan-a","1"]]', '[[1,["1"]]]']) { map.set(DERIVED_AMOUNTS_STORAGE_KEY, value); expect(derivedAmountsOf('plan-a')).toEqual([]); }
    for (let i = 0; i < 40; i++) keepDerivedAmounts(`plan-${i}`, [String(i)]); expect(JSON.parse(map.get(DERIVED_AMOUNTS_STORAGE_KEY)!)).toHaveLength(24); expect(derivedAmountsOf('plan-39')).toEqual(['39']);
  });
  it('go with a copy of the plan, wherever it is opened', () => {
    keepDerivedAmounts('plan-a', ['12.5']); const copy = copyIdFor('plan-a', 'workflow-copy'); expect(copy).toBe('workflow-prepared-copy'); expect(copyIdFor('plan-a', 'workflow-copy')).toBe(copy); expect(derivedAmountsOf(copy)).toEqual(['12.5']); expect(derivedAmountsOf('plan-a')).toEqual(['12.5']);
    // What says it on another device, where these amounts are not known, is the identity alone. A copy of a plan FloFi prepared has it too.
    expect(isPreparedWorkflow({ workflowId: copy })).toBe(true); expect(copyIdFor('workflow-prepared-x', 'workflow-copy')).toBe('workflow-prepared-copy'); expect(copyIdFor('plan-none', 'workflow-copy')).toBe('workflow-copy');
  });
  it('are forgotten with the conversations on sign-out', () => { keepDerivedAmounts('plan-a', ['12.5']); forgetConversations(conversationStorage()); expect(map.has(DERIVED_AMOUNTS_STORAGE_KEY)).toBe(false); });
  it('stay for the page where the tab keeps nothing', () => { vi.stubGlobal('window', {}); keepDerivedAmounts('plan-z', ['1.5']); expect(derivedAmountsOf('plan-z')).toEqual(['1.5']); });
});

describe('the amounts of a plan no model is told', () => {
  const OWNER = '0x1111111111111111111111111111111111111111', TWO = '0x2222222222222222222222222222222222222222', THREE = '0x3333333333333333333333333333333333333333';
  let serial = 0;
  /** A plan with these steps, under an id no other test used. */
  const plan = (steps: readonly string[], id = `workflow-${++serial}`): Workflow => steps.reduce<Workflow>((workflow, text) => { const next = editorReducer({ workflow, error: null }, parseLocalCommand(text, workflow, contextFor(workflow), OWNER), contextFor(workflow)); if (next.error) throw new Error(next.error); return next.workflow; }, emptyWorkflow(id));
  const at = (workflow: Workflow) => ({ workflow, context: contextFor(workflow) }), told = (workflow: Workflow) => privateAmountsOf(at(workflow)), swap = (amount: string) => `swap ${amount} USDC to WETH on Base Sepolia slippage 100 bps`, supply = (amount: string) => `supply ${amount} USDC to Aave on Base Sepolia`;
  /** Opened, or changed by the chat after what the person wrote, or by hand on the Canvas. */
  const opened = (workflow: Workflow) => planChanged(at(workflow), null, [], null), byHand = (before: Workflow, workflow: Workflow) => planChanged(at(workflow), before, [], null);
  const byChat = (before: Workflow, workflow: Workflow, said: readonly string[], derived: readonly string[] = []) => planChanged(at(workflow), before, derived, amount => said.includes(amount));
  it('are all of them, where nothing is known of the plan: before and after it is seen, and again once it is forgotten', () => {
    const saved = plan([swap('1.5'), supply('2.5')]); expect(told(saved)).toEqual(['1.5', '2.5']); opened(saved); expect(told(saved)).toEqual(['1.5', '2.5']); expect(told(emptyWorkflow('workflow-none'))).toEqual([]);
    const id = `workflow-${++serial}`, mine = plan([swap('3.5')], id); byChat(emptyWorkflow(id), mine, ['3.5']); expect(told(mine)).toEqual([]);
    // 24 other plans later, this tab knows this one no more.
    for (let i = 0; i < 24; i++) keepDerivedAmounts(`workflow-other-${i}`, ['1']); expect(told(mine)).toEqual(['3.5']);
  });
  it('are none of what the person put there: by a message, on the Canvas, and in a plan that was opened', () => {
    const id = `workflow-${++serial}`, first = plan([swap('4.25')], id), both = plan([swap('4.25'), supply('5.25')], id), changed = plan([swap('6.25'), supply('5.25')], id); byChat(emptyWorkflow(id), first, []); byHand(first, both); byHand(both, changed); expect(told(changed)).toEqual([]);
    const saved = plan([swap('7.75'), supply('8.75')]), edited = plan([swap('9.75'), supply('8.75')], saved.workflowId); opened(saved); byHand(saved, edited); expect(told(edited)).toEqual(['8.75']);
    // Undone, the figure it came with is no more known than it was; changed by a message to that very figure, it is what the person wrote.
    byHand(edited, saved); expect(told(saved)).toEqual(['7.75', '8.75']); byChat(edited, saved, ['7.75']); expect(told(saved)).toEqual(['8.75']);
  });
  it('are what FloFi took from the balance, in the chat or on a card, and what it works out from an amount that is kept', () => {
    const id = `workflow-${++serial}`, half = plan([swap('10.125')], id); byChat(emptyWorkflow(id), half, [], ['10.125']); expect(told(half)).toEqual(['10.125']); const then = plan([swap('10.125'), supply('10.024')], id); byChat(half, then, []); expect(told(then)).toEqual(['10.125', '10.024']);
    const other = `workflow-${++serial}`, typed = plan([swap('11.5')], other), most = plan([swap('11.5'), supply('12.625')], other); byChat(emptyWorkflow(other), typed, ['11.5']); takenFromBalance('12.625'); byHand(typed, most); expect(told(most)).toEqual(['12.625']);
    // What a step delivers is as private as what it spends, and only then.
    takenFromPlan(at(typed), '13.375'); const follows = plan([swap('11.5'), supply('13.375')], other); byHand(typed, follows); expect(told(follows)).toEqual(['12.625']); takenFromPlan(at(most), '14.375'); byHand(follows, plan([swap('11.5'), supply('14.375')], other)); expect(told(plan([swap('11.5'), supply('14.375')], other))).toContain('14.375');
    // Of a position the person holds, every figure is.
    const closing = plan([supply('15.5')]); planOfPosition(at(closing)); byHand(emptyWorkflow(closing.workflowId), closing); expect(told(closing)).toEqual(['15.5']);
  });
  it('stay that in another plan the same amount goes into, unless the person wrote it', () => {
    opened(plan([swap('16.0625')])); const id = `workflow-${++serial}`, same = plan([supply('16.0625')], id); byChat(emptyWorkflow(id), same, []); expect(told(same)).toEqual(['16.0625']); const again = `workflow-${++serial}`, wrote = plan([supply('16.0625')], again); byChat(emptyWorkflow(again), wrote, ['16.0625']); expect(told(wrote)).toEqual([]);
  });
  it('are the total of a payment too, while one part of it is', () => {
    const pay = (first: string, id?: string) => plan([`pay ${first} USDC to ${TWO} and 30.5 USDC to ${THREE} on Base`], id), saved = pay('20.5'), edited = pay('25.5', saved.workflowId); opened(saved); byHand(saved, edited); expect(told(edited)).toEqual(['30.5', '56']);
    byChat(edited, plan([`pay 25.5 USDC to ${TWO} and 31.5 USDC to ${THREE} on Base`], saved.workflowId), ['31.5']); expect(told(plan([`pay 25.5 USDC to ${TWO} and 31.5 USDC to ${THREE} on Base`], saved.workflowId))).toEqual(['57']);
  });
  it('go with a copy as they are: the person\'s own are theirs in it, and it is marked only for one of the others', () => {
    const id = `workflow-${++serial}`, mine = plan([swap('17.5')], id); byChat(emptyWorkflow(id), mine, ['17.5']); const copy = copyIdFor(id, 'workflow-copy-a'); expect(copy).toBe('workflow-copy-a'); expect(told(plan([swap('17.5')], copy))).toEqual([]); expect(told(plan([swap('17.5'), supply('18.5')], copy))).toEqual(['18.5']);
    expect(copyIdFor(plan([swap('19.5')]).workflowId, 'workflow-copy-b')).toBe('workflow-copy-b'); expect(told(plan([swap('19.5')], 'workflow-copy-b'))).toEqual(['19.5']);
  });
  it('a card typed in with pauses keeps what the plan states, whatever was on it on the way', () => {
    const id = `workflow-${++serial}`; let now = plan([swap('21.5'), supply('1')], id); byChat(emptyWorkflow(id), now, ['21.5', '1']); for (let i = 0; i < 80; i++) { const next = plan([swap('21.5'), supply(`${i + 100}`)], id); byHand(now, next); now = next; } expect(told(now)).toEqual([]);
  });
});
