// SPDX-License-Identifier: AGPL-3.0-only
// Final review (SWAP-2, SWAP-3): V2's "Automatic | %" control. Escape in the field discards the draft and hands the applied value back to its owner,
// so a refusal the owner shows (the swap's) goes with it, as Escape does without V2. A request for a recommendation refused at once (never
// pending) does not leave Automatic shown as chosen.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { HookHarness } from '../test-utils/hook-harness';

vi.mock('react', async original => ({ ...await original<typeof import('react')>(), ...(await import('../test-utils/hook-harness')).hookMocks, useId: () => 'cs' }));
vi.mock('../i18n/locale', () => ({ useLocale: () => ({ t: (text: string) => text, language: 'EN' }) }));
const { CompactSlippage } = await import('./price-difference-input');
const { bpsToPercent } = await import('../domain/slippage-policy');

const listeners = new Map<string, (event: unknown) => void>();
afterEach(() => { listeners.clear(); vi.unstubAllGlobals(); });
type Props = Parameters<typeof CompactSlippage>[0];
const render = (host: HookHarness, props: Partial<Props>) =>
  host.render(() => CompactSlippage({ applied: '100', maximumBps: 500, maxLength: 6, commit: () => null, ...props } as Props));
const pressed = (element: unknown): boolean | undefined => {
  const find = (node: unknown): boolean | undefined => {
    if (!node || typeof node !== 'object') return undefined;
    if (Array.isArray(node)) { for (const child of node) { const found = find(child); if (found !== undefined) return found; } return undefined; }
    const props = (node as { props?: Record<string, unknown> }).props;
    if (props?.className === 'compact-slippage-auto') return props['aria-pressed'] as boolean;
    return find(props?.children);
  };
  return find(element);
};

describe('APPV2 max price difference control (final review)', () => {
  it('SWAP-2: Escape in the field hands the applied value back to its owner, which clears the refusal it shows', () => {
    vi.stubGlobal('window', { addEventListener: (type: string, listener: (event: unknown) => void) => listeners.set(type, listener), removeEventListener: () => undefined });
    const onDraft = vi.fn();
    render(new HookHarness(), { error: 'Use a max price difference with up to two decimals.', onDraft });
    // The field is the event's target (no page here: the field's ref holds nothing, as the target does).
    listeners.get('keydown')!({ key: 'Escape', target: null });
    expect(onDraft).toHaveBeenCalledOnce();
    expect(onDraft).toHaveBeenCalledWith(bpsToPercent('100'));
    listeners.get('keydown')!({ key: 'Enter', target: null });
    expect(onDraft).toHaveBeenCalledOnce();
  });

  it('SWAP-3: Automatic pressed and refused at once (never pending) is not shown chosen', () => {
    const host = new HookHarness();
    let notice: string | null = null;
    const onRequestAuto = vi.fn(() => { notice = 'Choose two different tokens and enter a valid amount to check Auto slippage.'; });
    let element = render(host, { onRequestAuto, notice });
    const press = (node: unknown): (() => void) | undefined => {
      if (!node || typeof node !== 'object') return undefined;
      if (Array.isArray(node)) { for (const child of node) { const found = press(child); if (found) return found; } return undefined; }
      const props = (node as { props?: Record<string, unknown> }).props;
      if (props?.className === 'compact-slippage-auto') return props.onClick as () => void;
      return press(props?.children);
    };
    expect(pressed(element)).toBe(false);
    press(element)!();
    element = render(host, { onRequestAuto, notice });
    expect(onRequestAuto).toHaveBeenCalledOnce();
    expect(pressed(element)).toBe(false);
  });

  it('SWAP-3: Automatic pressed while its request is pending stays chosen until the answer', () => {
    const host = new HookHarness();
    const onRequestAuto = vi.fn();
    let element = render(host, { onRequestAuto, notice: null });
    const press = (node: unknown): (() => void) | undefined => {
      if (!node || typeof node !== 'object') return undefined;
      if (Array.isArray(node)) { for (const child of node) { const found = press(child); if (found) return found; } return undefined; }
      const props = (node as { props?: Record<string, unknown> }).props;
      if (props?.className === 'compact-slippage-auto') return props.onClick as () => void;
      return press(props?.children);
    };
    press(element)!();
    element = render(host, { onRequestAuto, notice: null, autoPending: true });
    expect(pressed(element)).toBe(true);
  });
});
