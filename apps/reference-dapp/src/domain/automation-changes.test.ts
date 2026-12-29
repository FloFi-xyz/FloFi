// SPDX-License-Identifier: AGPL-3.0-only
// BUILD-FLOFI-AI-ORCHESTRATION-001: a change to a saved automation, in closed fields. What nobody named stays as it was saved, ids included; "by" and "to" are different steps; and where two parts or two
// automations fit, the person chooses.
import { describe, expect, it } from 'vitest';
import { validateAutomationInput, type AutomationInput } from '../automations/definition';
import type { Expression } from '../automations/expression';
import type { RuleView } from '../automations/views';
import { fixtureSnapshot, FIXTURE_EVM } from '../test-utils/portfolio-snapshot-fixture';
import { askedRecall, AUTOMATION_RECALL, changeRule, onlySchedule, replaceRule, ruleDifferences, ruleRef, scheduleAfter, targetRules, type ChangeOutcome, type ChangePick, type OwnedRule } from './automation-changes';
import { editableRule, inputOfRule } from './automation-form';
import { ANY_RULE, readAutomationCall, type ChangeCall, type RuleContext, type RuleTarget } from './automation-rules';
import { conditionSentence } from './condition-authoring';
import { expressionOfInput } from './condition-edit';
import type { WorkflowOwner } from './saved-workflow';

const NOW = Date.parse('2026-12-23T12:00:00Z'), evm: WorkflowOwner = { namespace: 'eip155', address: FIXTURE_EVM }, solana: WorkflowOwner = { namespace: 'solana', address: '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU' };
const context = (over: Partial<RuleContext> = {}): RuleContext => ({ language: 'EN', timezone: 'America/Sao_Paulo', now: NOW, reads: { markets: true, portfolio: true, tokens: true }, owners: [evm], market: null, said: [], ...over });
const LIMITS = { maxAmountPerExecution: null, maxAmountPerPeriod: null, maxOccurrencesPerPeriod: null, cooldownMinutes: 0, maxSlippageBps: null };
const is = (id: string, asset: string, comparison: 'LT' | 'GT', value: string) => ({ op: 'IS' as const, id, metric: 'PRICE' as const, comparison, value, subject: { asset: asset as 'ETH' } });
const WEEKEND = { op: 'NOT' as const, id: 'n7', node: { op: 'DURING' as const, id: 'w4', weekdays: [6, 7], from: '00:00', to: '24:00' } };
const trigger = (root: Expression['root'], more: Partial<AutomationInput> = {}): AutomationInput => ({ version: 1, kind: 'PRICE_TRIGGER', name: 'My alert', timezone: 'Europe/Lisbon', expression: { version: 1, checkEveryMinutes: 15, root }, action: null, limits: LIMITS, expiresAt: null, ...more }) as AutomationInput;
const ALERT = trigger({ op: 'AND', id: 'g3', nodes: [{ op: 'SUSTAINED', id: 's9', minutes: 60, node: is('c5', 'ETH', 'LT', '3000') }, is('c2', 'BTC', 'LT', '90000'), WEEKEND] });
const buy = { kind: 'ROUTE' as const, asset: 'ETH' as const, side: 'BUY' as const, network: 'base' as const, amount: '10', slippageBps: 100 };
const DCA: AutomationInput = { version: 1, kind: 'SCHEDULED_DCA', name: 'ETH Recurring buy', schedule: { frequency: 'WEEKLY', weekday: 1, time: '09:00', timezone: 'America/Sao_Paulo' }, action: buy, limits: { ...LIMITS, maxAmountPerExecution: '10' }, expiresAt: null };
const TRADE: AutomationInput = { version: 1, kind: 'PRICE_TRIGGER', name: 'ETH Price trigger', timezone: 'America/Sao_Paulo', condition: { type: 'PRICE_BELOW', asset: 'ETH', threshold: '3000', checkEveryMinutes: 15 }, action: buy, limits: { ...LIMITS, maxAmountPerExecution: '10' }, expiresAt: null };
const changes = (...items: readonly Record<string, unknown>[]) => { const read = readAutomationCall({ op: 'CHANGE', changes: items }, NOW); if (!read.ok) throw new Error(`${read.code} ${read.field}: ${read.detail}`); return (read.call as ChangeCall).changes; };
const change = (input: AutomationInput, items: readonly Record<string, unknown>[], ctx = context(), picks: readonly ChangePick[] = []) => changeRule(input, changes(...items), ctx, picks);
const after = (outcome: ChangeOutcome): AutomationInput => { if (outcome.kind !== 'CHANGED') throw new Error(JSON.stringify(outcome)); expect(validateAutomationInput(outcome.input, NOW).ok).toBe(true); return outcome.input; };
const sentence = (input: AutomationInput) => input.kind === 'PRICE_TRIGGER' ? conditionSentence(expressionOfInput(input), 'EN', input.timezone) : '';
const root = (input: AutomationInput) => (input as Extract<AutomationInput, { expression: unknown }>).expression!.root;

describe('what a change spends and watches was said by the person', () => {
  const amount = (value: string, said: readonly string[], op = 'SET') => change(DCA, [{ type: 'AMOUNT', op, value }], context({ said }));
  it('an amount to spend nobody said is asked for, and nothing is changed', () => {
    for (const said of ['only on Fridays now', 'make it bigger', 'muda pra sexta', 'mejor los viernes']) expect(amount('500', [said]), said).toMatchObject({ kind: 'REFUSED', text: expect.stringContaining('USDC') });
    for (const [value, said, op, becomes] of [['50', 'make it 50', 'SET', '50'], ['50', 'agora cinquenta', 'SET', '50'], ['50', 'que sean cincuenta', 'SET', '50'], ['5', 'add 5 to it', 'INCREASE', '15'], ['10', 'dobra o valor', 'INCREASE', '20']] as const) expect(after(amount(value, [said], op)), said).toMatchObject({ action: { amount: becomes } });
  });
  it('a part that is added is of the token they named', () => {
    const eth = trigger(is('c1', 'ETH', 'LT', '3000')), add = (asset: string, said: string) => change(eth, [{ type: 'ADD', join: 'ANY', condition: { root: 'a', nodes: [{ id: 'a', type: 'COMPARE', metric: 'PRICE', side: 'GT', value: '200', about: { type: 'ASSET', asset } }] } }], context({ said: [said] }));
    expect(add('SOL', 'in the ETH alert, also when SOL is over 200').kind).toBe('CHANGED'); expect(add('SOL', 'no alerta do ETH, e também a solana acima de 200').kind).toBe('CHANGED');
    expect(add('BTC', 'also when SOL is over 200')).toMatchObject({ kind: 'REFUSED', text: expect.stringMatching(/SOL/) });
  });
});
describe('one value changes and nothing else does', () => {
  it('"raise ETH by 100" and "make it 100" are different numbers, and every other part is the same, ids included', () => {
    const before = JSON.stringify(ALERT), by = after(change(ALERT, [{ type: 'VALUE', about: { asset: 'ETH' }, op: 'INCREASE', value: '100', unit: 'USD' }])), to = after(change(ALERT, [{ type: 'VALUE', about: { asset: 'ETH' }, op: 'SET', value: '100' }]));
    expect(by).toEqual(JSON.parse(before.replace('"value":"3000"', '"value":"3100"'))); expect(to).toEqual(JSON.parse(before.replace('"value":"3000"', '"value":"100"'))); expect(JSON.stringify(ALERT)).toBe(before);
  });
  it('a percentage of a price is exact and never rounded up', () => {
    expect(root(after(change(trigger(is('c1', 'ETH', 'LT', '3000')), [{ type: 'VALUE', op: 'INCREASE', value: '10', unit: 'PERCENT' }])))).toMatchObject({ value: '3300' }); expect(root(after(change(trigger(is('c1', 'ETH', 'LT', '0.12345678')), [{ type: 'VALUE', op: 'DECREASE', value: '33', unit: 'PERCENT' }])))).toMatchObject({ value: '0.08271604' });
  });
  it('a percentage of a percentage, and a step on a fall, are two numbers the person chooses between', () => {
    const apy = trigger({ op: 'IS', id: 'c1', metric: 'APY', comparison: 'GT', value: '6', subject: { kind: 'BEST_EXECUTABLE', asset: 'USDC', networks: [], except: null } }), items = [{ type: 'VALUE', op: 'INCREASE', value: '1', unit: 'PERCENT' }], open = change(apy, items);
    if (open.kind !== 'ASK') throw new Error(open.kind); expect(open.options.map(option => option.label)).toEqual(['7%', '6.06%']); expect(root(after(change(apy, items, context(), [open.options[1]!.pick])))).toMatchObject({ value: '6.06' }); expect(root(after(change(apy, [{ ...items[0], unit: 'POINTS' }])))).toMatchObject({ value: '7' });
    const fall = trigger({ op: 'IS', id: 'c1', metric: 'PRICE_CHANGE', comparison: 'LTE', value: '-5', reference: '3000', subject: { asset: 'ETH' } }), more = change(fall, [{ type: 'VALUE', op: 'INCREASE', value: '2', unit: 'POINTS' }]); if (more.kind !== 'ASK') throw new Error(more.kind); expect(more.options.map(option => option.label)).toEqual(['7%', '3%']);
    // "Make it 10%" of a fall is a fall of 10%.
    expect(root(after(change(fall, [{ type: 'VALUE', op: 'SET', value: '10', unit: 'PERCENT' }])))).toMatchObject({ value: '-10', comparison: 'LTE' }); expect(root(after(change(fall, [{ type: 'REFERENCE', op: 'SET', value: '2800' }])))).toMatchObject({ value: '-5', reference: '2800' });
  });
  it('which comparison, when several fit, is a button; an answer completes the same change', () => {
    const open = change(ALERT, [{ type: 'VALUE', op: 'SET', value: '100' }]); if (open.kind !== 'ASK') throw new Error(open.kind); expect(open).toMatchObject({ text: 'Which part should change?' }); expect(open.options.map(option => option.label)).toEqual(['the ETH price is below $3,000', 'the BTC price is below $90,000']);
    expect(sentence(after(change(ALERT, [{ type: 'VALUE', op: 'SET', value: '100' }], context(), [open.options[1]!.pick])))).toContain('BTC price is below $100');
  });
  it('"raise the value by 100" of a purchase that waits for a price can be the price or the amount', () => {
    const items = [{ type: 'VALUE', op: 'INCREASE', value: '100', unit: 'USD' }], open = change(TRADE, items); if (open.kind !== 'ASK') throw new Error(open.kind); expect(open.options.map(option => option.label)).toEqual(['The condition: the ETH price is below $3,000', 'The amount: 10 USDC']);
    expect(after(change(TRADE, items, context(), [open.options[0]!.pick]))).toEqual({ ...TRADE, condition: { ...(TRADE as { condition: object }).condition, threshold: '3100' } }); expect(after(change(TRADE, items, context(), [open.options[1]!.pick]))).toEqual({ ...TRADE, action: { ...buy, amount: '110' }, limits: { ...LIMITS, maxAmountPerExecution: '110' } });
    expect(after(change(DCA, items))).toMatchObject({ action: { amount: '110' }, limits: { maxAmountPerExecution: '110' } }); expect(after(change(DCA, [{ type: 'AMOUNT', op: 'DECREASE', value: '50', unit: 'PERCENT' }]))).toMatchObject({ action: { amount: '5' } });
  });
  it('a side alone, and the "not" it leaves behind', () => {
    expect(root(after(change(trigger(is('c1', 'ETH', 'LT', '3000')), [{ type: 'VALUE', side: 'GT' }])))).toMatchObject({ comparison: 'GT', value: '3000' }); const denied = trigger({ op: 'NOT', id: 'n1', node: is('c1', 'ETH', 'GT', '4000') }); expect(root(after(change(denied, [{ type: 'VALUE', side: 'LT', value: '3500' }])))).toEqual(is('c1', 'ETH', 'LT', '3500'));
    expect(root(after(change(denied, [{ type: 'VALUE', value: '4100' }])))).toEqual({ op: 'NOT', id: 'n1', node: is('c1', 'ETH', 'GT', '4100') });
  });
});
describe('the shape of a condition', () => {
  it('adds a part with ids of its own beside the ones there are, so no clock is inherited', () => {
    const next = after(change(ALERT, [{ type: 'ADD', join: 'ALL', condition: { root: 'x', nodes: [{ id: 'c5', type: 'COMPARE', metric: 'PRICE', side: 'GT', value: '100', about: { type: 'ASSET', asset: 'SOL' } }, { id: 'x', type: 'HOLDS', of: ['c5'], minutes: '120' }] } }]));
    const before = root(ALERT) as unknown as { nodes: unknown[] }; expect(root(next)).toEqual({ ...before, nodes: [...before.nodes, { op: 'SUSTAINED', id: 's1', minutes: 120, node: is('c1', 'SOL', 'GT', '100') }] });
  });
  it('one comparison and another: together or either is asked, and a window never is', () => {
    const one = trigger(is('c1', 'ETH', 'LT', '3000')), add = (join: string | null) => [{ type: 'ADD', join, condition: { root: 'a', nodes: [{ id: 'a', type: 'COMPARE', metric: 'PRICE', side: 'LT', value: '90000', about: { type: 'ASSET', asset: 'BTC' } }] } }], open = change(one, add(null)); if (open.kind !== 'ASK') throw new Error(open.kind);
    expect(open.options.map(option => option.label)).toEqual(['All of them (and)', 'Any of them (or)']); expect(sentence(after(change(one, add(null), context(), [open.options[1]!.pick])))).toBe('If the ETH price is below $3,000 or the BTC price is below $90,000.'); expect(sentence(after(change(one, add('ALL'))))).toContain(' and ');
    expect(sentence(after(change(trigger({ op: 'OR', id: 'g1', nodes: [is('c1', 'ETH', 'LT', '3000'), is('c2', 'BTC', 'LT', '90000')] }), [{ type: 'TIME', weekdays: ['SAT', 'SUN'], outside: true }])))).toBe('If (the ETH price is below $3,000 or the BTC price is below $90,000) and not (the day is Sat, Sun (Europe/Lisbon)).');
  });
  it('days and hours: the exception that is there changes, another kind of time is one more part', () => {
    expect(root(after(change(ALERT, [{ type: 'TIME', weekdays: ['FRI', 'SAT', 'SUN'], outside: true }])))).toMatchObject({ nodes: [{}, {}, { op: 'NOT', id: 'n7', node: { id: 'w4', weekdays: [5, 6, 7], from: '00:00', to: '24:00' } }] }); expect((root(after(change(ALERT, [{ type: 'TIME', from: '09:00', to: '18:00' }]))) as unknown as { nodes: unknown[] }).nodes).toHaveLength(4);
    expect(root(after(change(ALERT, [{ type: 'TIME', to: '12:00', outside: true }])))).toMatchObject({ nodes: [{}, {}, { node: { weekdays: [6, 7], from: '00:00', to: '12:00' } }] });
  });
  it('days inside a "not" of more than them are never turned round: that is changed on the page', () => {
    const inside = trigger({ op: 'AND', id: 'g1', nodes: [is('c1', 'BTC', 'LT', '90000'), { op: 'NOT', id: 'n1', node: { op: 'OR', id: 'g2', nodes: [{ op: 'DURING', id: 'w1', weekdays: [6, 7], from: '00:00', to: '24:00' }, is('c2', 'ETH', 'GT', '5000')] } }] });
    for (const item of [{ type: 'TIME', weekdays: ['MON', 'TUE', 'WED', 'THU', 'FRI'] }, { type: 'TIME', weekdays: ['SAT', 'SUN', 'FRI'], outside: true }]) expect(change(inside, [item])).toMatchObject({ kind: 'REFUSED', text: expect.stringContaining('Automations page') });
    // One that stands alone beside it is still the one that changes.
    const beside = trigger({ op: 'AND', id: 'g1', nodes: [...(root(inside) as unknown as { nodes: Expression['root'][] }).nodes, { op: 'DURING', id: 'w9', weekdays: [1], from: '00:00', to: '24:00' }] }); expect(root(after(change(beside, [{ type: 'TIME', weekdays: ['TUE'] }])))).toMatchObject({ nodes: [{}, { node: { nodes: [{ weekdays: [6, 7] }, {}] } }, { id: 'w9', weekdays: [2] }] });
  });
  it('the days that take the place of others say which ones leave', () => {
    const notes = (input: AutomationInput, item: Record<string, unknown>, language: 'EN' | 'PT' = 'EN') => { const outcome = change(input, [item], context({ language })); return outcome.kind === 'CHANGED' ? outcome.notes : outcome; }, week = trigger({ op: 'AND', id: 'g', nodes: [is('c1', 'ETH', 'LT', '3000'), { op: 'DURING', id: 'w1', weekdays: [1, 2, 3, 4, 5], from: '09:00', to: '18:00' }] });
    expect(notes(ALERT, { type: 'TIME', weekdays: ['FRI'], outside: true })).toEqual(['These days leave the exception: Sat, Sun.']); expect(notes(ALERT, { type: 'TIME', weekdays: ['FRI'], outside: true }, 'PT')).toEqual(['Estes dias saem da exceção: sáb, dom.']);
    expect(notes(week, { type: 'TIME', weekdays: ['MON', 'SAT'] })).toEqual(['These days leave: Tue, Wed, Thu, Fri.']); expect(notes(week, { type: 'TIME', weekdays: ['MON', 'SAT'] }, 'PT')).toEqual(['Estes dias saem: ter, qua, qui, sex.']);
    for (const item of [{ type: 'TIME', weekdays: ['FRI', 'SAT', 'SUN'], outside: true }, { type: 'TIME', to: '12:00', outside: true }]) expect(notes(ALERT, item)).toEqual([]);
  });
  it('how long it has to hold: longer, gone, or new for the whole', () => {
    expect(root(after(change(ALERT, [{ type: 'HOLD', minutes: '120' }])))).toMatchObject({ nodes: [{ id: 's9', minutes: 120 }, {}, {}] }); expect(root(after(change(ALERT, [{ type: 'HOLD', minutes: '0' }])))).toMatchObject({ nodes: [{ op: 'IS', id: 'c5' }, {}, {}] }); expect(root(after(change(ALERT, [{ type: 'REMOVE', about: { part: 'HOLD' } }])))).toMatchObject({ nodes: [{ op: 'IS', id: 'c5' }, {}, {}] });
    expect(after(change(trigger(is('c1', 'ETH', 'LT', '3000')), [{ type: 'HOLD', minutes: '10' }]))).toMatchObject({ expression: { checkEveryMinutes: 10, root: { op: 'SUSTAINED', minutes: 10, node: { id: 'c1' } } } });
  });
  it('removes a part, never the last one, and joins the rest the other way with the window apart', () => {
    expect(sentence(after(change(ALERT, [{ type: 'REMOVE', about: { asset: 'BTC' } }])))).toBe('If (the ETH price is below $3,000 at every check for 1 hour) and not (the day is Sat, Sun (Europe/Lisbon)).'); expect(sentence(after(change(ALERT, [{ type: 'REMOVE', about: { part: 'TIME' } }])))).not.toContain('Sat');
    expect(change(trigger(is('c1', 'ETH', 'LT', '3000')), [{ type: 'REMOVE', about: { asset: 'ETH' } }])).toMatchObject({ kind: 'REFUSED', text: expect.stringContaining('only condition') }); expect(change(trigger({ op: 'AND', id: 'g', nodes: [is('c1', 'ETH', 'LT', '3000'), WEEKEND] }), [{ type: 'REMOVE', about: { asset: 'ETH' } }])).toMatchObject({ kind: 'REFUSED' });
    const joined = after(change(ALERT, [{ type: 'JOIN', join: 'ANY' }])); expect(root(joined)).toMatchObject({ op: 'AND', id: 'g1', nodes: [{ op: 'OR', id: 'g3', nodes: [{ id: 's9' }, { id: 'c2' }] }, { id: 'n7' }] });
  });
  it('several changes of one request are one edit', () => {
    const next = after(change(ALERT, [{ type: 'VALUE', about: { asset: 'ETH' }, op: 'SET', value: '2800' }, { type: 'INTERVAL', minutes: '30' }, { type: 'TIMEZONE', timezone: 'UTC' }, { type: 'RENAME', name: 'Dip' }])); expect(next).toMatchObject({ name: 'Dip', timezone: 'UTC', expression: { checkEveryMinutes: 30, root: { nodes: [{ node: { value: '2800' } }, {}, {}] } } });
  });
});
describe('schedules, trades and what cannot change', () => {
  it('a day keeps the hour, an hour keeps the day, and a daily one asks for its day', () => {
    expect(after(change(DCA, [{ type: 'SCHEDULE', weekday: 'FRI' }]))).toEqual({ ...DCA, schedule: { ...(DCA as { schedule: object }).schedule, weekday: 5 } }); expect(after(change(DCA, [{ type: 'SCHEDULE', time: '18:30' }]))).toMatchObject({ schedule: { weekday: 1, time: '18:30' } });
    // BUILD-FLOFI-AUTOMATION-COMPLETE-001: another day of every two weeks is still every two weeks; two days, or several times, are a question and never the first of them.
    const fortnight = { ...DCA, schedule: { frequency: 'BIWEEKLY', weekday: 1, time: '09:00', from: '2027-01-04', timezone: 'America/Sao_Paulo' } } as AutomationInput, twice = { ...DCA, schedule: { frequency: 'CUSTOM', weekday: null, time: '09:00', times: ['09:00', '18:00'], weekdays: [1, 3], timezone: 'America/Sao_Paulo' } } as AutomationInput;
    expect(after(change(fortnight, [{ type: 'SCHEDULE', weekday: 'TUE' }]))).toMatchObject({ schedule: { frequency: 'BIWEEKLY', weekday: 2, time: '09:00' } }); expect(after(change(fortnight, [{ type: 'SCHEDULE', weekdays: ['TUE'] }]))).toMatchObject({ schedule: { frequency: 'BIWEEKLY', weekday: 2 } });
    expect(change(fortnight, [{ type: 'SCHEDULE', weekdays: ['TUE', 'THU'] }]).kind).not.toBe('CHANGED'); expect(change(twice, [{ type: 'SCHEDULE', frequency: 'BIWEEKLY' }]).kind).not.toBe('CHANGED');
    const daily = after(change(DCA, [{ type: 'SCHEDULE', frequency: 'DAILY' }])); expect(daily).toMatchObject({ schedule: { frequency: 'DAILY', weekday: null } }); const open = change(daily, [{ type: 'SCHEDULE', frequency: 'WEEKLY' }]); if (open.kind !== 'ASK') throw new Error(open.kind); expect(open.options).toHaveLength(7); expect(after(change(daily, [{ type: 'SCHEDULE', frequency: 'WEEKLY' }], context(), [open.options[2]!.pick]))).toMatchObject({ schedule: { weekday: 3 } });
    expect(onlySchedule(changes({ type: 'SCHEDULE', time: '10:00' }))).toBe(true); expect(scheduleAfter({ frequency: 'WEEKLY', weekday: 1, time: '09:00' }, changes({ type: 'SCHEDULE', weekday: 'SUN' }), 'UTC')).toEqual({ frequency: 'WEEKLY', weekday: 7, time: '09:00' }); expect(scheduleAfter({ frequency: 'DAILY', weekday: null, time: '09:00' }, changes({ type: 'SCHEDULE', frequency: 'WEEKLY' }), 'UTC')).toBeNull();
  });
  it('another network is the same trade there, and one it has no route on is refused', () => {
    expect(after(change(DCA, [{ type: 'NETWORK', network: 'arbitrum-one' }]))).toMatchObject({ action: { ...buy, network: 'arbitrum-one' } }); expect(change(DCA, [{ type: 'NETWORK', network: 'solana' }])).toMatchObject({ kind: 'REFUSED' }); expect(change(ALERT, [{ type: 'NETWORK', network: 'base' }])).toMatchObject({ kind: 'REFUSED', text: expect.stringContaining('only notifies you') });
    const token = { ...DCA, action: { ...buy, asset: 'TOKEN', network: 'solana', token: { network: 'solana', mint: 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263', decimals: 5, symbol: 'BONK' } } } as AutomationInput; expect(change(token, [{ type: 'NETWORK', network: 'base' }])).toMatchObject({ kind: 'REFUSED', text: expect.stringContaining('own network') });
  });
  it('a limit set apart from the amount stays, and passing it is said', () => { const capped = { ...DCA, limits: { ...LIMITS, maxAmountPerExecution: '50', maxSlippageBps: 100 } } as AutomationInput; expect(after(change(capped, [{ type: 'AMOUNT', value: '20' }]))).toMatchObject({ action: { amount: '20' }, limits: { maxAmountPerExecution: '50' } }); expect(change(capped, [{ type: 'AMOUNT', value: '60' }])).toMatchObject({ kind: 'REFUSED', text: 'The amount is above your maximum per execution.' }); expect(change(capped, [{ type: 'SLIPPAGE', value: '200' }])).toMatchObject({ kind: 'REFUSED' }); });
  it.each<[string, AutomationInput, Record<string, unknown>, RegExp]>([['a schedule of a condition', ALERT, { type: 'SCHEDULE', time: '10:00' }, /not a schedule/], ['a condition of a schedule', DCA, { type: 'HOLD', minutes: '60' }, /not a condition/], ['an asset it does not have', ALERT, { type: 'VALUE', about: { asset: 'SOL' }, value: '100' }, /Nothing in this automation fits/], ['the value it has', ALERT, { type: 'VALUE', about: { asset: 'ETH' }, value: '3000' }, /already like that/],
    ['an amount of nothing', DCA, { type: 'AMOUNT', op: 'DECREASE', value: '10' }, /above zero/], ['the amount of a plan', { ...DCA, action: { kind: 'SAVED_WORKFLOW', workflowId: 'wf-1' } } as AutomationInput, { type: 'AMOUNT', value: '20' }, /saved plan/], ['a level nobody can reach', ALERT, { type: 'VALUE', about: { asset: 'ETH' }, op: 'DECREASE', value: '3000' }, /Check the numbers/]])('%s is said, not saved', (_name, input, item, words) => { const outcome = change(input, [item]); expect(outcome.kind).toBe('REFUSED'); expect(outcome.kind === 'REFUSED' && outcome.text).toMatch(words); });
  it('a name FloFi gave follows the automation and one the person gave stays', () => {
    expect(after(change({ ...ALERT, name: 'Alert: ETH, BTC' } as AutomationInput, [{ type: 'REMOVE', about: { asset: 'BTC' } }])).name).toBe('Alert: ETH'); expect(after(change({ ...ALERT, name: 'Alerta: ETH, BTC' } as AutomationInput, [{ type: 'REMOVE', about: { asset: 'BTC' } }])).name).toBe('Alerta: ETH'); expect(after(change(ALERT, [{ type: 'REMOVE', about: { asset: 'BTC' } }])).name).toBe('My alert');
  });
  it('a part about the wallet is looked for in the wallet that owns the automation', () => {
    const add = [{ type: 'ADD', join: 'ANY', condition: { root: 'a', nodes: [{ id: 'a', type: 'COMPARE', metric: 'HEALTH_FACTOR', side: 'LT', value: '1.5', about: { type: 'MY_POSITION' } }] } }]; expect(change(ALERT, add)).toMatchObject({ kind: 'READ', conditionRead: { portfolio: true } });
    expect(sentence(after(change(ALERT, add, context({ facts: { portfolio: { ok: true, snapshot: fixtureSnapshot() } } }))))).toContain('the health factor of your Aave V3 position on Base is below 1.5');
  });
  it('an automation said again whole: the same condition keeps its ids, another one never takes an old id, and the end and a given name stay', () => {
    const again = { ...ALERT, name: 'Alert: ETH, BTC', expression: { version: 1, checkEveryMinutes: 15, root: { op: 'AND', id: 'g1', nodes: [{ op: 'SUSTAINED', id: 's1', minutes: 60, node: is('c1', 'ETH', 'LT', '3000') }, is('c2', 'BTC', 'LT', '90000'), { op: 'NOT', id: 'n1', node: { op: 'DURING', id: 'w1', weekdays: [6, 7], from: '00:00', to: '24:00' } }] } } } as AutomationInput;
    expect(replaceRule(ALERT, again, 'EN')).toEqual({ kind: 'REFUSED', text: 'It is already like that.' }); const other = trigger({ op: 'SUSTAINED', id: 's9', minutes: 60, node: is('c5', 'SOL', 'LT', '100') }), next = replaceRule({ ...ALERT, expiresAt: '2027-01-31T00:00:00Z' } as AutomationInput, other, 'EN', { now: NOW });
    expect(after(next)).toMatchObject({ name: 'My alert', expiresAt: '2027-01-31T00:00:00Z', expression: { root: { id: 's1', node: { id: 'c1' } } } }); expect(after(replaceRule(TRADE, { ...TRADE, condition: { ...(TRADE as { condition: object }).condition, threshold: '2800' } } as AutomationInput, 'EN'))).toMatchObject({ condition: { threshold: '2800' } }); expect(replaceRule(DCA, ALERT, 'EN').kind).toBe('REFUSED');
  });
  it('shows only what is different, and a number that is not in the words', () => {
    const next = change(DCA, [{ type: 'AMOUNT', value: '20' }, { type: 'SCHEDULE', weekday: 'FRI' }], context({ said: ['make it twenty and on fridays'] })); expect(next).toMatchObject({ notes: [] }); expect(ruleDifferences(DCA, after(next), 'EN')).toEqual([{ label: 'Schedule', from: 'Every Monday at 09:00 (America/Sao_Paulo)', to: 'Every Friday at 09:00 (America/Sao_Paulo)' }, { label: 'Amount', from: '10 USDC', to: '20 USDC' }]);
    expect(ruleDifferences(TRADE, { ...TRADE, timezone: 'UTC' } as AutomationInput, 'PT')).toEqual([{ label: 'Fuso horário', from: 'America/Sao_Paulo', to: 'UTC' }]); for (const recall of Object.values(AUTOMATION_RECALL)) expect(recall).not.toMatch(/\d|\$/); expect(askedRecall({ op: 'PAUSE', target: ANY_RULE })).toBe('Flofi showed the user a card to pause a saved automation. Nothing changed yet: it waits for their button.'); expect(askedRecall({ op: 'LIST', target: ANY_RULE })).toBe(AUTOMATION_RECALL.LIST);
  });
});

// Found by running changes a model can plausibly send, and each one fixed.
describe('what a wrong change never does', () => {
  const SALE = { ...DCA, name: 'Mine', action: { ...buy, side: 'SELL', amount: '1' }, limits: { ...LIMITS, maxAmountPerExecution: '1' } } as AutomationInput, fall = trigger({ op: 'IS', id: 'c1', metric: 'PRICE_CHANGE', comparison: 'LTE', value: '-5', reference: '3000', subject: { asset: 'ETH' } }), rise = trigger({ op: 'IS', id: 'c1', metric: 'PRICE_CHANGE', comparison: 'GTE', value: '5', reference: '3000', subject: { asset: 'ETH' } });
  it.each(['aumenta em 100 dolares', 'a hundred dollars more', 'súbelo 100 dólares'])('dollars are never added to an amount of ether: "%s"', words => {
    for (const type of ['AMOUNT', 'VALUE']) for (const op of ['INCREASE', 'SET']) expect(change(SALE, [{ type, op, value: '100', unit: 'USD' }], context({ said: [words] }))).toEqual({ kind: 'REFUSED', text: 'The amount of this automation is in ETH. Say how much ETH.' });
    expect(after(change(SALE, [{ type: 'AMOUNT', op: 'INCREASE', value: '0.5', unit: 'ASSET', spend: 'ether' }]))).toMatchObject({ action: { amount: '1.5' } });
  });
  it('an amount of an asset is not cents of a purchase: which asset is said, and has to be the one it spends', () => {
    expect(readAutomationCall({ op: 'CHANGE', changes: [{ type: 'AMOUNT', op: 'INCREASE', value: '0.1', unit: 'ASSET' }] })).toMatchObject({ ok: false, field: 'changes[0].spend' }); expect(readAutomationCall({ op: 'CHANGE', changes: [{ type: 'VALUE', op: 'INCREASE', value: '0.1', unit: 'ASSET' }] })).toMatchObject({ ok: false, field: 'changes[0].spend' });
    expect(change(DCA, [{ type: 'AMOUNT', op: 'INCREASE', value: '0.1', unit: 'ASSET', spend: 'ETH' }])).toMatchObject({ kind: 'REFUSED', text: expect.stringContaining('in USDC') }); expect(after(change(DCA, [{ type: 'VALUE', op: 'SET', value: '100', unit: 'ASSET', spend: 'usdc' }]))).toMatchObject({ action: { amount: '100' } });
  });
  it('how long it has to hold is asked when it is not said, and only "0" takes it away', () => {
    const held = trigger({ op: 'SUSTAINED', id: 's1', minutes: 60, node: is('c1', 'ETH', 'LT', '3000') }); expect(readAutomationCall({ op: 'CHANGE', changes: [{ type: 'HOLD' }] })).toMatchObject({ ok: false, code: 'VALUE_MISSING', field: 'changes[0].minutes' });
    expect(changes({ type: 'HOLD', minutes: 0 })).toMatchObject([{ type: 'REMOVE', about: { part: 'HOLD' } }]); const again = readAutomationCall({ op: 'CHANGE', changes: [{ type: 'HOLD', minutes: '0' }] }); expect(again.ok && readAutomationCall(JSON.parse(JSON.stringify(again.call)))).toEqual(again); expect(root(after(change(held, [{ type: 'HOLD', minutes: '0' }])))).toEqual(is('c1', 'ETH', 'LT', '3000'));
  });
  it('a fall stays a fall whatever way its new size is sent, and a rise becomes one with its side', () => {
    for (const value of ['10', '-10']) expect(root(after(change(fall, [{ type: 'VALUE', op: 'SET', value, side: 'LTE' }])))).toMatchObject({ value: '-10', comparison: 'LTE' }); expect(root(after(change(fall, [{ type: 'VALUE', op: 'SET', value: '10', side: 'GTE' }])))).toMatchObject({ value: '10', comparison: 'GTE' });
    expect(root(after(change(rise, [{ type: 'VALUE', op: 'SET', value: '-10' }])))).toMatchObject({ value: '-10', comparison: 'LTE' }); expect(change(fall, [{ type: 'VALUE', op: 'DECREASE', value: '7', unit: 'POINTS' }]).kind).toBe('REFUSED'); expect(change(rise, [{ type: 'VALUE', op: 'DECREASE', value: '7', unit: 'POINTS' }]).kind).toBe('REFUSED');
  });
  it('every number of a change that is not in the words is marked: of a part, a time and an interval too', () => {
    const notes = (input: AutomationInput, item: Record<string, unknown>, ...said: string[]) => { const outcome = change(input, [item], context({ said })); return outcome.kind === 'CHANGED' ? outcome.notes : outcome; };
    const add = { type: 'ADD', join: 'ALL', condition: { root: 'a', nodes: [{ id: 'a', type: 'COMPARE', metric: 'PRICE', side: 'LT', value: '90000', about: { type: 'ASSET', asset: 'BTC' } }] } }, one = trigger(is('c1', 'ETH', 'LT', '3000'));
    expect(notes(one, add, 'and when bitcoin is under ninety grand')).toEqual(['Check these numbers: $90,000.']); expect(notes(one, add, 'and BTC under 90000')).toEqual([]); expect(notes(DCA, { type: 'SCHEDULE', time: '07:00' }, 'bem cedinho')).toEqual(['Check these numbers: 07:00.']); expect(notes(DCA, { type: 'SCHEDULE', time: '07:00' }, 'às 7h')).toEqual([]);
    expect(notes(one, { type: 'INTERVAL', minutes: '30' }, 'check it twice an hour')).toEqual(['Check these numbers: 30 minutes.']); expect(notes(one, { type: 'TIME', from: '09:00', to: '18:00' }, 'only in office hours')).toEqual(['Check these numbers: 09:00, 18:00.']);
  });
  it('an amount above the cap of the period is refused, because it would never propose anything', () => { const capped = { ...DCA, limits: { ...LIMITS, maxAmountPerExecution: '10', maxAmountPerPeriod: { amount: '40', period: 'MONTH' } } } as AutomationInput; expect(change(capped, [{ type: 'AMOUNT', value: '60' }])).toEqual({ kind: 'REFUSED', text: 'This would exceed your maximum amount for the period.' }); expect(after(change(capped, [{ type: 'AMOUNT', value: '40' }]))).toMatchObject({ action: { amount: '40' } }); });
  it('an asset is found by its own name', () => { expect(root(after(change(trigger(is('c1', 'BTC', 'LT', '3000')), [{ type: 'VALUE', about: { asset: 'Bitcoin' }, value: '2000' }])))).toMatchObject({ value: '2000' }); });
});
describe('an automation said again whole keeps what was set on its page', () => {
  const own = { ...DCA, name: 'Mine', schedule: { ...(DCA as { schedule: object }).schedule, timezone: 'Europe/Lisbon' }, action: { ...buy, slippageBps: 50 }, limits: { ...LIMITS, maxAmountPerExecution: '10', maxAmountPerPeriod: { amount: '40', period: 'MONTH' }, maxSlippageBps: 100 }, expiresAt: '2027-05-01T00:00:00Z' } as AutomationInput;
  const again = (action: object, more: object = {}) => ({ ...DCA, action: { ...buy, ...action }, limits: { ...LIMITS, maxAmountPerExecution: (action as { amount?: string }).amount ?? '10' }, ...more }) as AutomationInput, replace = (before: AutomationInput, next: AutomationInput) => replaceRule(before, next, 'EN', { timezone: 'America/Sao_Paulo', now: NOW });
  it('a cap, a tighter price difference and its clock stay, and only what was said is different', () => {
    const next = after(replace(own, again({ amount: '25' }))); expect(next).toEqual({ ...own, action: { ...buy, slippageBps: 50, amount: '25' }, limits: { ...(own as { limits: object }).limits, maxAmountPerExecution: '25' } }); expect(ruleDifferences(own, next, 'EN')).toEqual([{ label: 'Amount', from: '10 USDC', to: '25 USDC' }]);
    // The usual value alone is what they asked for; two of them are not one request.
    const usual = { ...own, action: { ...buy, slippageBps: 50 }, schedule: (DCA as { schedule: object }).schedule } as AutomationInput; expect(after(replace(usual, again({})))).toMatchObject({ action: { slippageBps: 100 } }); expect(replace(own, again({}))).toEqual({ kind: 'REFUSED', text: 'It is already like that.' });
  });
  it('a name the person gives now is the new one; one FloFi made never takes the place of theirs', () => {
    expect(after(replace(own, again({}, { name: 'Dip' })))).toMatchObject({ name: 'Dip', action: { amount: '10' } }); expect(after(replace(own, again({ amount: '25' }, { name: 'Dip' })))).toMatchObject({ name: 'Dip', action: { amount: '25' } }); expect(ruleDifferences(own, after(replace(own, again({}, { name: 'Dip' }))), 'EN')).toEqual([{ label: 'Name', from: 'Mine', to: 'Dip' }]);
    expect(after(replace(own, again({ amount: '25' })))).toMatchObject({ name: 'Mine' }); expect(after(replace(own, again({ side: 'SELL', amount: '1' }, { name: 'ETH Recurring sale' })))).toMatchObject({ name: 'Mine' });
  });
  it('another asset, side, recipient, trade or limit is never saved without being shown', () => {
    const rows = (before: AutomationInput, next: AutomationInput) => ruleDifferences(before, after(replace(before, next)), 'EN').map(({ label, from, to }) => `${label}: ${from} > ${to}`), to = 'bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq', bitcoin = (recipient: string) => again({ asset: 'BTC', quote: 'USDC', recipient }, { name: 'Mine' });
    expect(rows(own, again({ asset: 'WETH' }))).toEqual(['Action: Buy ETH > Buy WETH']); expect(rows(own, again({ side: 'SELL', amount: '1' }))).toEqual(['Action: Buy ETH > Sell ETH', 'Amount: 10 USDC > 1 ETH', 'Max amount per period: 40 USDC / month > None']);
    expect(rows(bitcoin(to), bitcoin('bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4'))).toEqual([`Recipient: ${to} > bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4`]); const told = trigger(is('c1', 'ETH', 'LT', '3000')); expect(rows(told, trigger(is('c1', 'ETH', 'LT', '3000'), { timezone: 'Europe/Lisbon', action: buy, limits: { ...LIMITS, maxAmountPerExecution: '10' } } as never))).toEqual(['Action: Notify me only > Buy ETH · 10 USDC · Base']);
    const report = (assets: string[]) => ({ version: 1, kind: 'DAILY_WATCH', name: 'Morning', schedule: { frequency: 'DAILY', weekday: null, time: '08:00', timezone: 'UTC' }, watch: { assets }, expiresAt: null }) as AutomationInput; expect(rows(report(['ETH']), report(['ETH', 'SOL']))).toEqual(['Asset: ETH > ETH, SOL']);
  });
  it('a price of another asset than the one it trades stays a condition of its own, and its end cannot move', () => {
    const next = after(replace(TRADE, trigger(is('c1', 'BTC', 'LT', '90000'), { name: 'x', timezone: 'America/Sao_Paulo', action: buy, limits: { ...LIMITS, maxAmountPerExecution: '10' } } as never))); expect(next).toMatchObject({ expression: { root: { subject: { asset: 'BTC' } } }, action: { asset: 'ETH' } }); expect((next as { condition?: unknown }).condition).toBeUndefined();
    expect(replace(own, again({}, { expiresAt: '2027-09-01T00:00:00Z' }))).toMatchObject({ kind: 'REFUSED', text: expect.stringContaining('end date') });
  });
});
describe('which automation, when the words are about none or about another', () => {
  const owned = (letter: string, state: RuleView['state'], input: AutomationInput = DCA): OwnedRule => ({ owner: evm, rule: saved(`aut_${letter}`, input, { state }) }), [a, b, c] = [owned('a', 'PAUSED'), owned('b', 'ACTIVE'), owned('c', 'ACTIVE', ALERT)] as const, target = (more: Partial<RuleTarget>): RuleTarget => ({ ...ANY_RULE, ...more });
  it('"pause it" of one that is paused is not the pause of another', () => { expect(targetRules(ANY_RULE, 'PAUSE', [a, b], { places: [], last: ruleRef(a) })).toEqual({ kind: 'NONE', other: [b] }); expect(targetRules(ANY_RULE, 'PAUSE', [a, b])).toEqual({ kind: 'ONE', rule: b }); expect(targetRules(ANY_RULE, 'PAUSE', [a, b, c], { places: [], last: ruleRef(c) })).toEqual({ kind: 'ONE', rule: c }); });
  it('a number without a list, or of one that is not what else was said, is a choice', () => { expect(targetRules(target({ place: 2 }), 'ARCHIVE', [a, b, c])).toEqual({ kind: 'MANY', rules: [a, b, c], all: false }); const listed = { places: [a, b, c].map(ruleRef), last: null }; expect(targetRules(target({ place: 3 }), 'ARCHIVE', [a, b, c], listed)).toEqual({ kind: 'ONE', rule: c }); expect(targetRules(target({ place: 3, kind: 'RECURRING_TRADE' }), 'ARCHIVE', [a, b, c], listed)).toEqual({ kind: 'MANY', rules: [a, b], all: false }); });
  it('all of them at once is for what one press can do to several', () => { expect(targetRules(target({ all: true }), 'PAUSE', [a, b, c])).toMatchObject({ kind: 'MANY', all: true }); expect(targetRules(target({ all: true }), 'STATUS', [a, b, c])).toMatchObject({ kind: 'MANY', all: false }); expect(targetRules(target({ all: true }), 'CHANGE', [a, b, c])).toMatchObject({ kind: 'MANY', all: false }); expect(targetRules(target({ all: true, asset: 'Bitcoin' }), 'PAUSE', [a, b, c])).toEqual({ kind: 'ONE', rule: c }); });
});

/** The view the server gives of a rule saved with this input (`automations/service.ts` ruleView). */
function saved(ruleId: string, input: AutomationInput, more: Partial<RuleView> = {}): RuleView {
  const valid = validateAutomationInput(input, NOW); if (!valid.ok) throw new Error(valid.code); const { definition: d, action } = valid.value, c = d.condition as Record<string, string> & { checkEveryMinutes: number; token?: never } | null;
  return { telegramEnabled: true, ...action?.kind === 'ROUTE' ? { editRoute: action } : {}, ruleId, name: input.name, kind: input.kind, state: 'ACTIVE', executionMode: 'CONFIRM_EACH_TIME', authorizationId: null, version: 1, timezone: valid.value.timezone, schedule: d.schedule && { frequency: d.schedule.frequency, weekday: d.schedule.weekday, time: d.schedule.time },
    condition: c && { type: c.type!, asset: c.asset!, threshold: c.threshold ?? null, reference: c.reference ?? null, percent: c.percent ?? null, effectiveThreshold: '0', checkEveryMinutes: c.checkEveryMinutes, ...c.token ? { token: c.token } : {} }, ...d.expression ? { expression: d.expression } : {}, watch: d.watch, limits: d.limits,
    action: action?.kind === 'ROUTE' ? { network: action.network, networkLabel: action.network, inputAsset: action.side === 'BUY' ? 'USDC' : action.asset, outputAsset: action.side === 'BUY' ? action.asset : 'USDC', amount: action.amount, slippageBps: action.slippageBps, side: action.side, fundsClass: 'REAL_FUNDS' } : null, source: null, nextEvaluationAt: null, lastEvaluationAt: null, lastOutcome: null,
    lastObservation: null, armed: null, attention: null, expiresAt: input.expiresAt, createdAt: '2026-12-01T00:00:00.000Z', pending: 0, ...more };
}
describe('a saved rule and the input that saves it again', () => {
  const canonical = (value: unknown): unknown => Array.isArray(value) ? value.map(canonical) : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a < b ? -1 : 1).map(([key, item]) => [key, canonical(item)])) : value;
  const definition = (input: AutomationInput) => { const valid = validateAutomationInput(input, NOW); if (!valid.ok) throw new Error(valid.code); return canonical({ ...valid.value.definition, action: valid.value.action, name: valid.value.name, timezone: valid.value.timezone, expiresAt: valid.value.expiresAt?.toISOString() }); };
  it.each<[string, AutomationInput]>([['a condition of several parts', ALERT], ['one price with a trade', TRADE], ['a schedule', DCA], ['an end that is not midnight, a cap and a cooldown', { ...DCA, expiresAt: '2027-01-31T18:45:00.000Z', limits: { maxAmountPerExecution: '25', maxAmountPerPeriod: { amount: '80', period: 'MONTH' }, maxOccurrencesPerPeriod: { count: 3, period: 'WEEK' }, cooldownMinutes: 30, maxSlippageBps: 300 } } as AutomationInput],
    ['no limit at all', { ...TRADE, limits: LIMITS } as AutomationInput], ['a report', { version: 1, kind: 'DAILY_WATCH', name: 'Morning', schedule: { frequency: 'DAILY', weekday: null, time: '08:00', timezone: 'UTC' }, watch: { assets: ['ETH'], tokens: [{ network: 'solana', mint: 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263', decimals: 5, symbol: 'BONK' }] }, expiresAt: null }]])('%s comes back exactly', (_name, input) => { expect(definition(inputOfRule(saved('aut_1', input))!)).toEqual(definition(input)); });
  it('a plan stays bound to its plan, and what FloFi cannot write whole is not written', () => {
    expect(inputOfRule(saved('aut_1', DCA, { source: { workflowId: 'wf-1', version: 2 } }))).toMatchObject({ action: { kind: 'SAVED_WORKFLOW', workflowId: 'wf-1' } });
    for (const more of [{ guardian: null }, { expression: null, condition: null }, { executionMode: 'DELEGATED_WITH_LIMITS' as const }, { state: 'EXPIRED' as const }, { attention: 'WORKFLOW_CHANGED' as const }] satisfies Partial<RuleView>[]) { expect(inputOfRule(saved('aut_1', DCA, more)), JSON.stringify(more)).toBeNull(); expect(editableRule(saved('aut_1', DCA, more))).toBe(false); }
  });
});
describe('which saved automation', () => {
  const eth: OwnedRule = { owner: evm, rule: saved('aut_eth', DCA) }, alert: OwnedRule = { owner: evm, rule: saved('aut_alert', ALERT) }, sol: OwnedRule = { owner: solana, rule: saved('aut_sol', { ...DCA, name: 'Compra do SOL', action: { ...buy, asset: 'SOL', network: 'solana' } } as AutomationInput, { state: 'PAUSED' }) };
  const guardian: OwnedRule = { owner: evm, rule: saved('aut_guard', trigger(is('c1', 'ETH', 'LT', '1')), { guardian: null }) }, archived: OwnedRule = { owner: evm, rule: saved('aut_old', DCA, { state: 'ARCHIVED' }) }, all = [eth, alert, sol, guardian, archived], target = (more: Partial<RuleTarget>): RuleTarget => ({ ...ANY_RULE, ...more });
  const ids = (found: ReturnType<typeof targetRules>) => found.kind === 'ONE' ? [found.rule.rule.ruleId] : found.kind === 'MANY' ? found.rules.map(({ rule }) => rule.ruleId) : [];
  it('never a Guardian nor an archived one, across every wallet the page holds', () => { expect(ids(targetRules(target({}), 'LIST', all))).toEqual(['aut_eth', 'aut_alert', 'aut_sol']); expect(ids(targetRules(target({}), 'PAUSE', [eth, guardian]))).toEqual(['aut_eth']); expect(targetRules(target({}), 'PAUSE', [guardian])).toEqual({ kind: 'NONE', other: [] }); });
  it('by asset, kind, state, name and place', () => {
    expect(ids(targetRules(target({ asset: 'sol' }), 'RESUME', all))).toEqual(['aut_sol']); expect(ids(targetRules(target({ asset: 'BTC' }), 'STATUS', all))).toEqual(['aut_alert']); expect(ids(targetRules(target({ kind: 'RECURRING_TRADE', state: 'ACTIVE' }), 'STATUS', all))).toEqual(['aut_eth']); expect(ids(targetRules(target({ name: 'compra do sol' }), 'STATUS', all))).toEqual(['aut_sol']); expect(ids(targetRules(target({ name: 'alert' }), 'STATUS', all))).toEqual(['aut_alert']);
    const memory = { places: [ruleRef(sol), ruleRef(eth)], last: ruleRef(alert) }; expect(ids(targetRules(target({ place: 1 }), 'STATUS', all, memory))).toEqual(['aut_sol']); expect(targetRules(target({ place: 3 }), 'STATUS', all, memory)).toMatchObject({ kind: 'NONE' }); expect(ids(targetRules(target({}), 'CHANGE', all, memory))).toEqual(['aut_alert']); expect(ids(targetRules(target({}), 'LIST', all, memory))).toHaveLength(3);
  });
  it('two that fit are a choice, "all" is all of them, and none says what else there is', () => { expect(targetRules(target({ asset: 'ETH' }), 'PAUSE', all)).toMatchObject({ kind: 'MANY', all: false }); expect(targetRules(target({ all: true }), 'PAUSE', all)).toMatchObject({ kind: 'MANY', all: true, rules: [eth, alert] }); expect(targetRules(target({ asset: 'LINK' }), 'PAUSE', all)).toEqual({ kind: 'NONE', other: [eth, alert] }); });
});
