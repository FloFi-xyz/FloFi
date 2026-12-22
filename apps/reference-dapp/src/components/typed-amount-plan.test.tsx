// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-PRODUCT-FIX-006 (P03, flofi-frontend-ux review): which card edits apply by themselves. A number the owner typed always does, once the
 * card is complete; a change nobody typed a number into waits for Simulate and says so. No card asks for Enter.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactElement, ReactNode } from 'react';
import { HookHarness } from '../test-utils/hook-harness';
import { LiveFieldsContext, type HeldField } from '../state/live-field';
import { renderToStaticMarkup } from 'react-dom/server';
import { PoolCustomRange, typedAmountPlan } from './composer-card';

vi.mock('react', async original => ({ ...await original<typeof import('react')>(), ...(await import('../test-utils/hook-harness')).hookMocks }));
type Card = Parameters<typeof typedAmountPlan>[0];
const editor = (patch: object = {}) => ({ value: '5', changed: true, canApply: false, onChange: () => undefined, onReview: () => null, onApply: () => undefined, onCommit: () => null, ...patch });
const card = (patch: object = {}, own: object = {}) => ({ amountEditor: editor(patch), ...own }) as unknown as Card;
const plan = (value: Card, typedHere: boolean, directCommit = true) => typedAmountPlan(value, { typedHere, directCommit });
const WAITS = { autoValue: null, simulateHint: true }, HELD = { autoValue: null, simulateHint: false }, APPLIES = { autoValue: '5', simulateHint: false };

describe('P03: a typed number applies on every card; nothing asks for Enter', () => {
  it('an ordinary amount applies; an unfinished one waits for the rest of it', () => {
    expect(plan(card(), true)).toEqual(APPLIES);
    for (const value of ['', '0.', '1,234', 'abc']) expect(plan(card({ value }), true), value).toEqual(HELD);
    expect(plan(card({ changed: false }), false)).toEqual(HELD);
    expect(plan(card(), true, false)).toEqual(HELD); // a waiting proposal keeps its own Review
  });
  it.each([
    ['an exchanged swap or another stock', card({ autoApply: false })],
    ['a valid destination wallet', card({}, { destination: { changed: true, status: 'valid' } })],
    ['another asset than the step before delivers', card({}, { funding: { changed: true } })],
    ['another protocol', card({}, { funding: { protocolChanged: 'Solana' } })],
  ])('%s: waits for Simulate until a number is typed on the card', (_name, value) => {
    expect(plan(value, false)).toEqual(WAITS);
    expect(plan(value, true)).toEqual(APPLIES);
  });
  it('never says that Simulate applies a change while Simulate cannot', () => {
    expect(plan(card({ autoApply: false, value: '' }), false)).toEqual(HELD); // another stock: its amount is asked again
    expect(plan(card({ autoApply: false, value: '0' }), false)).toEqual(HELD);
    expect(plan(card({ autoApply: false, simulates: false }), false)).toEqual(HELD); // something else holds it
  });
  it('an address that is not valid yet holds the typed amount', () => {
    expect(plan(card({}, { destination: { changed: true, status: 'wrong-ecosystem' } }), true)).toEqual(HELD);
    expect(plan(card({}, { recipient: { changed: true, status: 'invalid' } }), true)).toEqual(HELD);
    expect(plan(card({}, { recipient: { changed: true, status: 'valid' } }), true)).toEqual(APPLIES);
  });
  it('a new card is added by Simulate; while more drafted cards wait behind it, a complete one applies by itself so the next one opens', () => {
    expect(plan(card({ newStep: true, autoApply: false }), true)).toEqual(HELD);
    const queued = { newStep: true, autoApply: false, queued: true };
    expect(plan(card(queued), true)).toEqual(APPLIES);
    expect(plan(card(queued), false)).toEqual(APPLIES); // an amount the person already gave in the chat
    expect(plan(card({ ...queued, blocked: 'Choose matching networks.' }), false)).toEqual(HELD);
    expect(plan(card(queued, { recipient: { status: 'required' } }), true)).toEqual(HELD);
    expect(plan(card(queued, { destination: { status: 'choose' } }), true)).toEqual(HELD);
  });
});

describe('P03: a custom pool range', () => {
  let host: HookHarness, held: HeldField | null, percent: number, tree: ReactNode = null;
  const fields = { hold: (_key: string, field: HeldField | null) => { held = field; }, typed: (_key: string, _pause: boolean, commit: () => boolean) => commit(), revision: 1 };
  const Range = () => tree = PoolCustomRange({ card: 'node-1', value: percent, onChange: next => { percent = next; } });
  const render = () => { for (let pass = 0; pass < 2; pass++) host.render(() => renderToStaticMarkup(<LiveFieldsContext.Provider value={fields}><Range/></LiveFieldsContext.Provider>)); };
  const input = (item: ReactNode = tree): ReactElement<{ value: string; onChange(event: unknown): void; onBlur(): void }> => {
    const walk = (node: ReactNode): ReactElement | null => Array.isArray(node) ? node.map(child => walk(child as ReactNode)).find(Boolean) ?? null
      : node && typeof node === 'object' && 'props' in node ? node.type === 'input' ? node : walk((node.props as { children?: ReactNode }).children) : null;
    return walk(item) as ReturnType<typeof input>;
  };
  const type = (value: string) => { input().props.onChange({ target: { value } }); render(); };
  beforeEach(() => { vi.useFakeTimers(); host = new HookHarness(); held = null; percent = 10; render(); });
  afterEach(() => { host.unmount(); vi.useRealTimers(); });
  it('follows every usable number; cleared or zero, it holds Simulate instead of leaving the range before it in use', () => {
    expect(held).toBeNull();
    for (const text of ['', '0', '0.0']) { type(text); expect(held, text).toMatchObject({ card: 'node-1', valid: false }); expect(input().props.value).toBe(text); expect(percent).toBe(10); }
    type('12.5'); expect(percent).toBe(12.5); expect(held).toBeNull();
    type(''); expect(held).not.toBeNull();
    input().props.onBlur(); render(); // leaving the field shows the range in use again
    expect(input().props.value).toBe('12.5'); expect(held).toBeNull();
  });
});
