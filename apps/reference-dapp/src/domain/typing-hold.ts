// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-PRODUCT-FIX-006 (P03): a drafted card applied by a typing pause is drawn again as a step, so for a few frames its amount field does not
 * exist. Keys pressed meanwhile are kept, in order, and typed into the step's own field: "1", a pause, ".5" is 1.5, never 15, and a Backspace edits the
 * number instead of deleting the selected card.
 */
export type TypingHold = {
  /** Types what was held at the end of `field` (already focused) and stops holding. */ readonly release: (field: HTMLInputElement) => void;
  /** Stops holding and forgets the keys: the owner went elsewhere, or no field came back. */ readonly drop: () => void };

/** The text after `keys` are typed at its end. */
export const typedAfter = (text: string, keys: readonly string[]): string => keys.reduce((value, key) => key === 'Backspace' ? value.slice(0, -1) : value + key, text);

/** The step's field is there within a few frames; past this, keys are the page's again whatever happened. */
const LONGEST_HOLD_MS = 1_000;
/** Holds number keys from now on, wherever the page would take them, while `gone()` says the owner's field is still missing. */
export function holdTyping(gone: () => boolean): TypingHold {
  const keys: string[] = [];
  const onKey = (event: KeyboardEvent) => {
    if (event.ctrlKey || event.metaKey || event.altKey || event.isComposing || !/^(?:[0-9.,]|Backspace)$/.test(event.key) || !gone()) return;
    event.preventDefault(); event.stopImmediatePropagation();
    keys.push(event.key);
  };
  window.addEventListener('keydown', onKey, true);
  const drop = () => { clearTimeout(expiry); window.removeEventListener('keydown', onKey, true); keys.length = 0; }, expiry = setTimeout(() => drop(), LONGEST_HOLD_MS);
  return { drop, release: field => {
    const held = [...keys]; drop();
    if (!held.length) return;
    // As the browser types it: the field's own value, then the event React reads.
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, typedAfter(field.value, held));
    field.dispatchEvent(new Event('input', { bubbles: true }));
  } };
}
