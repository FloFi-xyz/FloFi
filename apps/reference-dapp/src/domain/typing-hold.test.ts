// SPDX-License-Identifier: AGPL-3.0-only
/** BUILD-FLOFI-PRODUCT-FIX-006 (P03): keys pressed while a drafted card becomes a step reach that step's amount, in order, and nothing else. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { holdTyping, typedAfter } from './typing-hold';

class Field { text = '1'; get value() { return this.text; } set value(next: string) { this.text = next; } readonly dispatchEvent = vi.fn(); }
let listeners: ((event: KeyboardEvent) => void)[] = [];
const press = (key: string, more: object = {}) => {
  const event = { key, ctrlKey: false, metaKey: false, altKey: false, isComposing: false, preventDefault: vi.fn(), stopImmediatePropagation: vi.fn(), ...more };
  for (const listener of [...listeners]) listener(event as unknown as KeyboardEvent);
  return event;
};
beforeEach(() => {
  vi.useFakeTimers(); listeners = [];
  vi.stubGlobal('window', { addEventListener: (_: string, listener: never, capture: boolean) => { expect(capture).toBe(true); listeners.push(listener); }, removeEventListener: (_: string, listener: never) => { listeners = listeners.filter(item => item !== listener); } });
  vi.stubGlobal('HTMLInputElement', Field);
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('typing over a card that becomes a step', () => {
  it('"1", then ".5" before the field is back, is 1.5: held keys are typed at the end, once, and the page never sees them', () => {
    const hold = holdTyping(() => true), field = new Field();
    for (const key of ['.', '5']) expect(press(key).preventDefault).toHaveBeenCalledOnce();
    hold.release(field as unknown as HTMLInputElement);
    expect(field.value).toBe('1.5'); expect(field.dispatchEvent).toHaveBeenCalledOnce();
    expect(press('7').preventDefault).not.toHaveBeenCalled(); expect(field.value).toBe('1.5');
  });
  it('Backspace edits the number (the Canvas would delete the selected card); shortcuts, letters and keys typed elsewhere are left alone', () => {
    expect(typedAfter('15', ['Backspace', '.', '2'])).toBe('1.2');
    let gone = true; const hold = holdTyping(() => gone), backspace = press('Backspace');
    expect(backspace.stopImmediatePropagation).toHaveBeenCalledOnce();
    for (const event of [press('z', { ctrlKey: true }), press('a'), press('Escape'), press('5', { metaKey: true })]) expect(event.preventDefault).not.toHaveBeenCalled();
    gone = false; expect(press('5').preventDefault).not.toHaveBeenCalled();
    hold.drop(); expect(listeners).toHaveLength(0);
  });
  it('nothing held leaves the field untouched, and a field that never comes back gives the keys back to the page', () => {
    const field = new Field(); holdTyping(() => true).release(field as unknown as HTMLInputElement);
    expect(field.dispatchEvent).not.toHaveBeenCalled();
    holdTyping(() => true); press('5'); vi.advanceTimersByTime(1_000);
    expect(listeners).toHaveLength(0);
  });
});
