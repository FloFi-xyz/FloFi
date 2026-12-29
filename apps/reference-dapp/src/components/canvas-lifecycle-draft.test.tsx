// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-PRODUCT-FIX-006 (P03): the lifecycle control while a card has a complete, valid draft. One press of Simulate applies the draft and
 * simulates it: the control is available although the workflow without the draft is not (or is still empty), and pressing it leaves the field alone,
 * so the press is never lost to the card applying itself.
 */
import { describe, expect, it, vi } from 'vitest';
import type { ComponentProps } from 'react';
import { HookHarness } from '../test-utils/hook-harness';

vi.mock('react', async original => ({ ...await original<typeof import('react')>(), ...(await import('../test-utils/hook-harness')).hookMocks }));
vi.mock('../i18n/locale', () => ({ useLocale: () => ({ t: (text: string) => text, language: 'EN' }) }));
vi.mock('../accounts/privy-context', () => ({ useFloFiPrivy: () => null, floFiPrivyWalletIssue: () => null }));
const projected = vi.hoisted(() => ({ action: { kind: 'simulate', label: 'Simulate again', disabled: true } as { kind: string; label: string; disabled: boolean } }));
vi.mock('../domain/canvas-lifecycle', async original => ({ ...await original<typeof import('../domain/canvas-lifecycle')>(), projectCanvasAction: () => projected.action }));
const { CanvasLifecycleAction } = await import('./canvas-lifecycle-action');
// The Canvas and the footer draw this same control; what it is given decides both.
const { WorkflowButton } = await import('./canvas-step-action');

type Props = ComponentProps<typeof CanvasLifecycleAction>;
type Button = { disabled: boolean; children: string; onClick(): void; onMouseDown?: (event: { preventDefault(): void }) => void };
const nodes = (...types: string[]) => ({ nodes: types.map((actionType, index) => ({ nodeId: `node-${index}`, actionType })) });
function button(props: object): Button {
  const element = new HookHarness().render(() => CanvasLifecycleAction({ controls: { current: {}, view: { canExecute: false } }, wallet: { account: null }, workflow: nodes(), ...props } as unknown as Props));
  const find = (node: unknown): Button | undefined => {
    if (!node || typeof node !== 'object') return undefined;
    if (Array.isArray(node)) { for (const child of node) { const found = find(child); if (found) return found; } return undefined; }
    const { type, props: own } = node as { type?: unknown; props?: Record<string, unknown> };
    return type === 'button' || type === WorkflowButton ? own as Button : find(own?.children);
  };
  return find(element)!;
}

describe('P03: Simulate with a typed draft', () => {
  it('is available on an empty Canvas whose first card is ready, and one press applies the draft', () => {
    const draft = vi.fn(), simulate = vi.fn(), control = button({ draft, simulate, simulationDisabled: true });
    expect(control.disabled).toBe(false);
    expect(control.children).toBe('Simulate workflow');
    const preventDefault = vi.fn();
    control.onMouseDown!({ preventDefault });
    expect(preventDefault).toHaveBeenCalledOnce();
    control.onClick();
    expect(draft).toHaveBeenCalledOnce(); expect(simulate).not.toHaveBeenCalled();
  });
  it('keeps the workflow\'s own wording once it has steps, and its own gates when there is no ready draft', () => {
    expect(button({ draft: vi.fn(), workflow: nodes('asset.swap.exact-input') }).children).toBe('Simulate again');
    const held = button({ simulate: vi.fn(), simulationDisabled: true, workflow: nodes('asset.swap.exact-input') });
    expect(held.disabled).toBe(true); expect(held.onMouseDown).toBeUndefined();
  });
  it('a press waiting for the network check shows as simulating, once, and gives way to whatever the workflow does next', () => {
    const waiting = button({ simulate: vi.fn(), starting: true, simulationDisabled: true, simulationReason: 'Checking', workflow: nodes('asset.swap.exact-input') });
    expect(waiting).toMatchObject({ disabled: true, 'data-lifecycle-action': 'processing' });
    expect(JSON.stringify(waiting.children)).toContain('Simulating workflow…');
    projected.action = { kind: 'approve', label: 'Authorize in wallet', disabled: false };
    expect(button({ starting: true, workflow: nodes('asset.swap.exact-input') })).toMatchObject({ children: 'Authorize in wallet', 'data-lifecycle-action': 'approve' });
    projected.action = { kind: 'simulate', label: 'Simulate again', disabled: true };
  });
  it('a Review made before the draft is never authorized: Simulate takes its place; an open Review and a run to follow keep their own control', () => {
    const draft = vi.fn(), show = (action: typeof projected.action) => { projected.action = action; return button({ draft, workflow: nodes('asset.swap.exact-input') }); };
    const closed = show({ kind: 'approve', label: 'Authorize in wallet', disabled: true });
    expect(closed).toMatchObject({ children: 'Simulate workflow', disabled: false, 'data-lifecycle-action': 'simulate' });
    closed.onClick(); expect(draft).toHaveBeenCalledOnce();
    for (const action of [{ kind: 'approve', label: 'Authorize in wallet', disabled: false }, { kind: 'recover', label: 'Check status', disabled: false }])
      expect(show(action)).toMatchObject({ children: action.label, 'data-lifecycle-action': action.kind });
    projected.action = { kind: 'simulate', label: 'Simulate again', disabled: true };
  });
  it('a completed run is the result until something new is drafted: then a button simulates the draft; a run in progress keeps its own state', () => {
    const draft = vi.fn(), status = { kind: 'status', label: 'Execution completed', disabled: true }, workflow = nodes('asset.swap.exact-input');
    projected.action = status;
    expect(button({ workflow, progress: { state: 'complete' } })).toBeUndefined();
    const simulate = button({ draft, workflow, progress: { state: 'complete' } });
    expect(simulate).toMatchObject({ children: 'Simulate workflow', disabled: false, 'data-lifecycle-action': 'simulate' });
    simulate.onClick(); expect(draft).toHaveBeenCalledOnce();
    expect(button({ draft, workflow, progress: { state: 'active' } })).toBeUndefined();
    projected.action = { kind: 'simulate', label: 'Simulate again', disabled: true };
  });
});
