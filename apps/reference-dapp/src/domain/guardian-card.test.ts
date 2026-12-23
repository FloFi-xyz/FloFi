// SPDX-License-Identifier: AGPL-3.0-only
// BUILD-FLOFI-POSITION-GUARDIAN-001 (P09): the values of a Guardian card and what of a card a stored conversation gives back.
import { describe, expect, it } from 'vitest';
import { GUARDIAN_TYPES, guardianPreset, type GuardianExpression } from '../automations/guardian';
import { EVM_A, guardianId, SOL_A } from '../test-utils/guardian-fixture';
import type { ChatMessage } from './chat-message';
import { openGuardianCards } from './chat-message';
import { storedMessage } from './conversation-persistence';
import { checkedSettings, guardianFields, keptCards, recipesOffered, withGuardianField, withGuardianMode, type GuardianCard, type GuardianCardRecord } from './guardian-card';
import type { GuardianSettings } from './guardian-view';

const settings = (type: GuardianSettings['type'] = 'LENDING', over: Partial<GuardianSettings> = {}): GuardianSettings => ({ name: 'Mine', type, mode: 'NOTIFY', scope: { kind: 'WALLET', networks: [], protocols: [], assets: [] }, ...guardianPreset(type), recipe: null, timezone: 'UTC', telegram: true, ...over });
const change = (now: GuardianSettings, id: string, raw: string, scale?: number) => withGuardianField(now, { id, ...scale ? { scale } : {} }, raw);

describe('the values', () => {
  it('of every kind\'s starting point can be changed, and each one left as it is gives the same Guardian', () => {
    for (const type of GUARDIAN_TYPES) for (const language of ['EN', 'PT'] as const) for (const { id, scale, value } of guardianFields(settings(type), language)) expect(change(settings(type), id, value, scale), `${type} ${id}`).toEqual(checkedSettings(settings(type)));
  });
  it('are read in both decimal marks, in the unit shown, and refused when they are none', () => {
    const now = settings('STABLECOIN'), held = guardianFields(now, 'PT').find(field => field.id.startsWith('for:'))!;
    expect(held).toMatchObject({ label: 'Por pelo menos', value: '10', after: 'min', scale: 1 });
    expect(change(now, 'is:c1', '0,75')!.expression.root).toMatchObject({ node: { value: '0.75' } });
    expect(change(now, held.id, '30', 1)!.expression.root).toMatchObject({ minutes: 30 });
    expect(change(settings('YIELD'), guardianFields(settings('YIELD'), 'EN').find(field => field.id.startsWith('for:'))!.id, '2', 1_440)!.expression.root).toMatchObject({ minutes: 2_880 });
    for (const [id, raw] of [['is:c1', '-1'], ['is:c1', '1e5'], ['is:c1', '0'], [held.id, '1.5'], ['every', '0'], ['cooldown', '99999999'], ['nothing', '1']]) expect(change(now, id!, raw!), `${id} ${raw}`).toBeNull();
  });
  it('a fall is said by its size and keeps its sign', () => {
    const fell: GuardianExpression = { version: 1, checkEveryMinutes: 60, root: { op: 'IS', id: 'c1', metric: 'BORROW_APY', comparison: 'LTE', value: '-2', change: true } }, now = settings('LENDING', { expression: fell });
    expect(guardianFields(now, 'EN')[0]).toMatchObject({ label: 'Borrow rate fell by', value: '2', after: 'points' });
    expect(change(now, 'is:c1', '3')!.expression.root).toMatchObject({ value: '-3', change: true });
  });
  it('what it prepares has its own, and one it cannot hold is not offered', () => {
    const repay = withGuardianMode(settings('LENDING', guardianPreset('LENDING', { aave: true })), 'PREPARE', 'REPAY');
    expect(repay.recipe).toEqual({ kind: 'REPAY', target: { metric: 'HEALTH_FACTOR', value: '2' } });
    expect(change(repay, 'goal', '2.5')!.recipe).toMatchObject({ target: { value: '2.5' } }); expect(change(repay, 'goal', '1')).toBeNull();
    const pool = withGuardianMode(settings('LIQUIDITY'), 'PREPARE');
    expect(change(pool, 'width', '10')!.recipe).toMatchObject({ range: { kind: 'PERCENT', percent: '10' } }); expect(change(change(pool, 'width', '10')!, 'width', '')!.recipe).toMatchObject({ range: { kind: 'KEEP_WIDTH' } });
    expect(change(pool, 'slippage', '0.5')!.recipe).toMatchObject({ slippageBps: 50 }); expect(change(pool, 'slippage', '0.555')).toBeNull(); expect(change(pool, 'slippage', '9')).toBeNull();
    expect(recipesOffered(settings('STABLECOIN'))).toEqual([]); expect(withGuardianMode(settings('STABLECOIN'), 'PREPARE').mode).toBe('NOTIFY');
    expect(withGuardianMode(pool, 'MONITOR')).toMatchObject({ mode: 'MONITOR', recipe: null });
  });
});

describe('a conversation read back', () => {
  const key = 'k'.repeat(16), place = (id: number) => ({ label: `Pool ${id}`, wallet: EVM_A, scope: { kind: 'POSITION' as const, network: 'base', protocol: 'Uniswap V3', positionId: `eip155:8453:Uniswap V3:${id}`, asset: null } });
  const draft: GuardianCard = { kind: 'DRAFT', settings: settings('LIQUIDITY', { scope: place(1).scope }), wallets: [EVM_A], starts: 'ALL', whole: settings('LIQUIDITY').scope, wholeName: 'All positions', places: [place(1), place(2)] };
  const record = (card: GuardianCard): GuardianCardRecord => ({ proposalId: 'a'.repeat(26), key, card });
  const back = (over: Record<string, unknown>) => storedMessage(JSON.parse(JSON.stringify({ id: 1, role: 'ai', text: 'Check the values and create it.', ...over })));
  it('gives the cards back with the one position they are about, and no choice', () => {
    const kept = keptCards([record(draft), record({ kind: 'PICK', items: [] }), record({ ...draft, choose: true })]);
    expect(kept).toEqual([record({ ...draft, places: [place(1)] })]);
    expect(back({ guardianCards: kept })!.guardianCards).toEqual(kept);
    const change = record({ kind: 'CHANGE', change: 'PAUSE', items: [{ id: guardianId('a'), name: 'Mine', detail: null }], chosen: [guardianId('a')] }), edit = record({ kind: 'EDIT', id: guardianId('a'), settings: settings() });
    expect(back({ guardianCards: [change, edit] })!.guardianCards).toEqual([change, edit]);
  });
  it('drops a card that is not one in every part, and keeps the message', () => {
    for (const broken of [{ ...record(draft), proposalId: 'x' }, { ...record(draft), key: '<b>' }, record({ ...draft, settings: { ...draft.settings, expression: {} as never } }), record({ ...draft, wallets: [{ ...EVM_A, address: 'nobody' }] }), record({ ...draft, settings: { ...draft.settings, name: '' } }),
      record({ kind: 'CHANGE', change: 'EXECUTE' as never, items: [{ id: guardianId('a'), name: 'Mine', detail: null }], chosen: [] }), record({ kind: 'CHANGE', change: 'PAUSE', items: [{ id: 'nobody', name: 'Mine', detail: null }], chosen: [] }), record({ kind: 'PICK', items: [] }), null, 'card'])
      expect(back({ guardianCards: [broken] }), JSON.stringify(broken)?.slice(0, 120)).toMatchObject({ text: 'Check the values and create it.', guardianCards: [] });
    // A person's own message never carries one.
    expect(storedMessage({ id: 1, role: 'you', text: 'hi', guardianCards: [record(draft)], guardians: { ids: [guardianId('a')], key } })).toEqual({ id: 1, role: 'you', text: 'hi' });
  });
  it('checks the list of a message by id, and the second half of a rebalance in every part', () => {
    const reopen = { owner: EVM_A, place: place(1).scope, recipe: { kind: 'REBALANCE', range: { kind: 'KEEP_WIDTH' }, slippageBps: 100 } };
    expect(back({ guardians: { ids: [guardianId('a')], focus: guardianId('a'), types: ['LENDING', 'NOPE'], last: true, key, reopen, name: 'My loan' } })!.guardians).toEqual({ ids: [guardianId('a')], focus: guardianId('a'), types: ['LENDING'], last: true, key, reopen });
    expect(back({ guardians: { ids: ['My loan'], key } })).not.toHaveProperty('guardians');
    for (const broken of [{ ...reopen, owner: { ...SOL_A, address: 'x' } }, { ...reopen, place: { kind: 'POSITION' } }, { ...reopen, recipe: { kind: 'EXIT' } }]) expect(back({ guardians: { ids: [], key, reopen: broken } })!.guardians).toEqual({ ids: [], key });
  });
  it('shows cards again only while the person has said nothing after them', () => {
    const shown: ChatMessage = { id: 1, role: 'ai', text: 'Card', guardianCards: [record(draft)] };
    expect(openGuardianCards([shown])).toEqual([record(draft)]);
    expect(openGuardianCards([shown, { id: 2, role: 'flofi', text: 'Something else' }])).toHaveLength(1);
    expect(openGuardianCards([shown, { id: 2, role: 'you', text: 'hi' }])).toEqual([]);
    expect(openGuardianCards([shown, { id: 2, role: 'ai', text: 'Guardian created.', guardianCards: [] }])).toEqual([]);
  });
});
