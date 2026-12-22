// SPDX-License-Identifier: AGPL-3.0-only
// Final review (SWAP-2, SWAP-3): V2's "Automatic | %" control. Escape in the field discards the draft and hands the applied value back to its owner,
// so a refusal the owner shows (the swap's) goes with it, as Escape does without V2. A request for a recommendation refused at once (never
// pending) does not leave Automatic shown as chosen.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { HookHarness } from '../test-utils/hook-harness';
import type { SettingsCard } from '../state/live-field';

vi.mock('react', async original => ({ ...await original<typeof import('react')>(), ...(await import('../test-utils/hook-harness')).hookMocks, useId: () => 'cs' }));
vi.mock('../i18n/locale', () => ({ useLocale: () => ({ t: (text: string) => text, language: 'EN' }) }));
const { CompactSlippage, LivePriceDifference } = await import('./price-difference-input');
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

describe('BUILD-FLOFI-PRODUCT-FIX-006 (P03): a typed max price difference applies by itself', () => {
  type Live = Parameters<typeof LivePriceDifference>[0];
  const live = (open = true): SettingsCard => ({ card: 'node-1', open, auto: true, accepts: bps => /^[1-9][0-9]*$/.test(bps) && Number(bps) <= 500 });
  const find = (node: unknown, match: (element: { type: unknown; props: Record<string, unknown> }) => boolean): { type: unknown; props: Record<string, unknown> } | undefined => {
    if (!node || typeof node !== 'object') return undefined;
    if (Array.isArray(node)) { for (const child of node) { const found = find(child, match); if (found) return found; } return undefined; }
    const element = node as { type: unknown; props?: Record<string, unknown> };
    return element.props ? match(element as never) ? element as never : find(element.props.children, match) : undefined;
  };
  const input = (element: unknown) => find(element, item => item.type === 'input')!.props as { value: string; onChange(event: unknown): void };
  const field = (element: unknown) => LivePriceDifference(find(element, item => item.type === LivePriceDifference)!.props as Live)?.props as
    { card: string; draft: string | null; valid: boolean; auto: boolean; open: boolean; commit(pause: boolean): boolean; discard(): void } | undefined;
  it('is held from the first keystroke, applies as the exact limit, and the text stays as typed until the owner leaves', () => {
    const host = new HookHarness(), commit = vi.fn(() => null);
    let applied = '100';
    const show = () => render(host, { applied, commit, live: live() });
    let element = show();
    expect(field(element)!.draft).toBeNull();
    input(element).onChange({ target: { value: '2.50' } }); element = show();
    expect(field(element)).toMatchObject({ card: 'node-1', draft: '2.50', valid: true, auto: true, open: true });
    expect(commit).not.toHaveBeenCalled();
    field(element)!.commit(true);
    expect(commit).toHaveBeenCalledExactlyOnceWith('2.50');
    applied = '250'; element = show();
    expect(input(element).value).toBe('2.50');
    expect(field(element)!.draft).toBeNull(); // the workflow has it: Simulate is free
  });
  it.each(['', '0.', '0.125', 'abc', '6'])('an unfinished or refused value (%j) is held, never valid, and closing the settings restores the applied limit', text => {
    const host = new HookHarness(), commit = vi.fn(() => null);
    let element = render(host, { commit, live: live() });
    input(element).onChange({ target: { value: text } }); element = render(host, { commit, live: live(false) });
    expect(field(element)).toMatchObject({ draft: text, valid: false, open: false });
    field(element)!.discard(); element = render(host, { commit, live: live(false) });
    expect(input(element).value).toBe('1'); expect(field(element)!.draft).toBeNull();
    expect(commit).not.toHaveBeenCalled();
  });
  it('without a card (the form on its own) nothing is held and nothing applies by itself', () => {
    const host = new HookHarness();
    const element = render(host, {});
    expect(LivePriceDifference(find(element, item => item.type === LivePriceDifference)!.props as Live)).toBeNull();
  });
});
