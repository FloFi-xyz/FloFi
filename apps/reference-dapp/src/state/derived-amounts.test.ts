// SPDX-License-Identifier: AGPL-3.0-only
// BUILD-FLOFI-AI-ORCHESTRATION-001: the amounts of a plan FloFi took from a balance stay with the plan in this tab, and leave with the sign-out.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { isPreparedWorkflow } from '../domain/initial-workflow';
import { conversationStorage, DERIVED_AMOUNTS_STORAGE_KEY, forgetConversations } from '../domain/conversation-persistence';
import { copyIdFor, derivedAmountsOf, keepDerivedAmounts } from './derived-amounts';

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
