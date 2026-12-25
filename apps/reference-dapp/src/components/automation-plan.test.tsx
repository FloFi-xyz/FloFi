// SPDX-License-Identifier: AGPL-3.0-only
/** BUILD-FLOFI-AUTOMATION-COMPLETE-001 (P02, P03): choosing the saved workflow an automation repeats. */
import type { ReactElement, ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HookHarness, deferred } from '../test-utils/hook-harness';
import { PlanChoice } from './automation-plan';

const f = vi.hoisted(() => ({ list: vi.fn(), plan: vi.fn() }));
vi.mock('react', async original => ({ ...await original<typeof import('react')>(), ...(await import('../test-utils/hook-harness')).hookMocks }));
vi.mock('../app/workflow-action', () => ({ listWorkflows: f.list }));
vi.mock('../app/automation-action', () => ({ savedWorkflowPlan: f.plan }));
vi.mock('../i18n/locale', () => ({ useLocale: () => ({ language: 'EN', t: (text: string) => text }) }));

const owner = { namespace: 'eip155' as const, address: '0x' + 'a'.repeat(40) }, saved = { ok: true, value: { items: [{ workflowId: 'w1', name: 'Rent', saved: true }, { workflowId: 'w2', name: 'Other', saved: true }] } };
const pay = { version: 1, action: 'transfer', network: 'base', asset: 'USDC', amount: '25', recipient: '0x' + 'd4'.repeat(20) };
const all = (node: ReactNode): ReactElement<Record<string, unknown>>[] => Array.isArray(node) ? node.flatMap(all) : node && typeof node === 'object' && 'props' in node ? [node as ReactElement<Record<string, unknown>>, ...all((node as ReactElement<{ children?: ReactNode }>).props.children)] : [];
const text = (node: ReactNode): string => Array.isArray(node) ? node.map(text).join('') : node && typeof node === 'object' && 'props' in node ? text((node as ReactElement<{ children?: ReactNode }>).props.children) : typeof node === 'string' ? node : '';
const flush = async () => { for (let i = 0; i < 8; i++) await Promise.resolve(); };
let host: HookHarness, onChange: ReturnType<typeof vi.fn>;
const draw = () => host.render(() => PlanChoice({ owner, plan: null, disabled: false, onChange: onChange as never }));
const choose = (id: string) => (all(draw()).find(e => e.type === 'select')!.props.onChange as (event: unknown) => void)({ currentTarget: { value: id } });
beforeEach(() => { vi.clearAllMocks(); host = new HookHarness(); onChange = vi.fn(); f.list.mockResolvedValue(saved); });
afterEach(() => host.unmount());

describe('the saved workflow an automation repeats', () => {
  it('answers with the workflow and its name, for the form to use as it is by then', async () => {
    f.plan.mockResolvedValue({ ok: true, value: { strategy: pay } }); draw(); await flush(); choose('w1'); await flush();
    expect(onChange.mock.calls).toEqual([[null, ''], [pay, 'Rent']]);
  });
  it('a choice that was left behind changes nothing when its answer comes', async () => {
    const first = deferred<unknown>(); f.plan.mockReturnValueOnce(first.promise).mockResolvedValue({ ok: true, value: { strategy: pay } }); draw(); await flush();
    choose('w1'); choose('w2'); await flush(); first.resolve({ ok: true, value: { strategy: { ...pay, amount: '1' } } }); await flush(); expect(onChange.mock.calls.filter(([plan]) => plan)).toEqual([[pay, 'Other']]);
  });
  it('a list that did not come is not an empty one, and is asked for again', async () => {
    f.list.mockRejectedValueOnce(new Error('down')); draw(); await flush(); const failed = draw(); expect(text(failed)).toContain('Your saved workflows could not be loaded.'); expect(text(failed)).not.toContain('Build the operation on the Canvas');
    (all(failed).find(e => e.type === 'button')!.props.onClick as () => void)(); draw(); await flush(); expect(f.list).toHaveBeenCalledTimes(2); expect(text(draw())).toContain('Rent');
  });
  it('one that cannot repeat is said by its step and can be chosen again', async () => {
    f.plan.mockResolvedValue({ ok: false, code: 'AUTOMATION_UNAVAILABLE' }); draw(); await flush(); choose('w1'); await flush(); const tree = draw(); expect(text(tree)).toContain('Try again'); expect(all(tree).find(e => e.type === 'select')!.props.value).toBe('');
  });
});
