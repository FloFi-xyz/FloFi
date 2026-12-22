// SPDX-License-Identifier: AGPL-3.0-only
'use client';
/**
 * APPV2 — a card's settings choices (Routing, Fee tier, Range unit, Equity …) drawn as FloFi dropdowns instead of the browser's own menu.
 *
 * Presentation only. Each native `<select>` of a settings panel in the V2 Canvas stays where it is, hidden, as the holder of the value: its
 * options, value and disabled state are read from it, and a choice sets its value and fires its own `change`, so the form's existing handler
 * applies it exactly as a pick in the native menu would. No option is added, renamed or removed here; the values are never changed.
 */
import { useEffect, useId, useLayoutEffect, useReducer, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { Icon, paths } from './icons';
import styles from './settings-select.module.css';

type Host = { readonly select: HTMLSelectElement; readonly mount: HTMLElement; readonly key: string };
const SCOPE = '.action-settings-popover select:not([multiple]):not([size])';
let hostCount = 0;

/** A settings control's name: a field's own (or its label's), a FloFi dropdown its select's (FRONTEND-UX-3). */
function nameOf(element: Element): string | null {
  return element.getAttribute('aria-label') ?? element.closest('label')?.firstChild?.textContent?.trim() ?? null;
}
function settingOf(element: Element): string | null {
  const select = element.closest('[data-v2-select]')?.previousElementSibling;
  const name = select instanceof HTMLSelectElement ? nameOf(select) : nameOf(element);
  return name ? `${select instanceof HTMLSelectElement ? 'SELECT' : element.tagName}:${name}` : null;
}
type Held = { readonly element: Element; readonly panel: HTMLElement; readonly form: string | null; readonly setting: string | null };
/**
 * Final review: a pointer press anywhere but the held control lets it go, so focus a person moves with a pointer (or drops on blank space) is
 * never brought back into a settings field: that would show its caret again, or reopen a phone's keyboard. Keyboard focus is kept as above.
 */
export function heldAfterPointer<T extends { readonly element: { contains(other: Node | null): boolean } }>(held: T | null, target: EventTarget | null): T | null {
  return held && held.element.contains(target as Node | null) ? held : null;
}
/** The control of that name in the panel's settings form of that name: a select by its FloFi dropdown, once that is drawn. */
function sameSetting(held: Held): HTMLElement | null {
  const forms = [...held.panel.querySelectorAll('form')].filter(form => held.form === null || form.getAttribute('aria-label') === held.form);
  for (const scope of forms.length ? forms : [held.panel]) for (const control of scope.querySelectorAll<HTMLElement>('select, input, textarea, button')) {
    if (control.closest('[data-v2-select]') || control.matches(':disabled')) continue;
    const dropdown = control instanceof HTMLSelectElement ? control.nextElementSibling?.matches('[data-v2-select]') ? control.nextElementSibling.querySelector('button') : null : control;
    if (dropdown && settingOf(dropdown) === held.setting && !dropdown.matches(':disabled')) return dropdown;
  }
  return null;
}
/**
 * APPV2 (FRONTEND-UX-3): a setting applied as it changes (a bridge's Routing, its recipient) changes the step, and the step keys its settings
 * form (`settingsKeyOf`): the form is drawn again, and the control focus was on (or moving to) goes with it. Focus then returns to the same
 * control in the new form, or else to the settings panel — only while focus is nowhere (the page's body) and the panel is still shown: focus
 * the person moved elsewhere is never pulled back.
 */
function restoreSetting(held: Held, frames = 8) {
  const active = document.activeElement;
  if (active && active !== document.body && active.isConnected) return;
  if (!held.panel.isConnected || held.panel.hidden) return;
  const same = held.setting ? sameSetting(held) : null;
  if (same) same.focus({ preventScroll: true });
  // A FloFi dropdown is drawn a moment after its select: it is waited for, a few frames at most.
  else if (held.setting && frames > 0) requestAnimationFrame(() => restoreSetting(held, frames - 1));
  else held.panel.focus({ preventScroll: true });
}

/** Enhances every native select of the settings panels inside `root` (and lets go of those that leave it). */
export function SettingsSelects({ root }: { root: RefObject<HTMLElement | null> }) {
  const [hosts, setHosts] = useState<readonly Host[]>([]);
  useEffect(() => {
    const container = root.current;
    if (!container) return;
    const known = new Map<HTMLSelectElement, Host>();
    // The settings control focus is on, or moving to (FRONTEND-UX-3); none once focus leaves the settings panel.
    let held: Held | null = null;
    const hold = (target: EventTarget | null) => {
      const element = target instanceof Element ? target : null, panel = element?.closest<HTMLElement>('.action-settings-popover') ?? null;
      held = element && panel ? { element, panel, form: element.closest('form')?.getAttribute('aria-label') ?? null, setting: settingOf(element) } : null;
    };
    const focused = (event: FocusEvent) => hold(event.target);
    const leaving = (event: FocusEvent) => { if (event.relatedTarget) hold(event.relatedTarget); };
    const pressed = (event: PointerEvent) => { held = heldAfterPointer(held, event.target); };
    const scan = () => {
      let changed = false;
      for (const [select, host] of known) if (!select.isConnected) { host.mount.remove(); known.delete(select); changed = true; }
      for (const select of container.querySelectorAll<HTMLSelectElement>(SCOPE)) {
        if (known.has(select)) continue;
        const mount = document.createElement('span');
        mount.dataset.v2Select = '';
        select.after(mount);
        select.style.display = 'none';
        known.set(select, { select, mount, key: `select-${++hostCount}` });
        changed = true;
      }
      if (changed) setHosts([...known.values()]);
      if (held && !held.element.isConnected) { const gone = held; held = null; requestAnimationFrame(() => restoreSetting(gone)); }
    };
    const observer = new MutationObserver(scan);
    observer.observe(container, { childList: true, subtree: true });
    container.addEventListener('focusin', focused); container.addEventListener('focusout', leaving);
    document.addEventListener('pointerdown', pressed, true);
    scan();
    return () => {
      observer.disconnect();
      container.removeEventListener('focusin', focused); container.removeEventListener('focusout', leaving);
      document.removeEventListener('pointerdown', pressed, true);
      for (const host of known.values()) { host.mount.remove(); host.select.style.display = ''; }
    };
  }, [root]);
  return <>{hosts.map(host => createPortal(<SettingSelect select={host.select}/>, host.mount, host.key))}</>;
}

/** Sets a native select's value through its own setter and fires its `change`, as a pick in the native menu does. */
function choose(select: HTMLSelectElement, value: string) {
  if (select.value === value) return;
  Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')?.set?.call(select, value);
  select.dispatchEvent(new Event('change', { bubbles: true }));
}

export type DropdownOption = { readonly value: string; readonly label: string; readonly title?: string | undefined; readonly disabled?: boolean;
  /** A compact drawing of the option, shown in place of its label: the label is then its accessible name and its tooltip (its text on a touch screen). */
  readonly mark?: ReactNode };
/**
 * FloFi's dropdown: the settings choices below and, controlled, the Automation card's (BUILD-FLOFI-PRODUCT-FIX-008). `fill` takes its field's whole width.
 * The keyboard works as in the native menu it replaces: arrows, Home, End, Enter, Space, Escape, Tab, and typing the start of an option.
 */
export function Dropdown({ options, value, name, disabled = false, fill = false, onChange }: { options: readonly DropdownOption[]; value: string; name?: string | undefined;
  disabled?: boolean; fill?: boolean; onChange(value: string): void }) {
  const [open, setOpen] = useState(false), [active, setActive] = useState(0);
  const root = useRef<HTMLSpanElement>(null), button = useRef<HTMLButtonElement>(null), list = useRef<HTMLUListElement>(null);
  const typed = useRef({ text: '', at: 0 });
  // The trigger's tooltip is let go once used (a choice, Escape), until focus or the pointer comes back.
  const [quiet, setQuiet] = useState(false);
  const listId = useId();
  const selected = Math.max(0, options.findIndex(option => option.value === value));
  const close = (focus: boolean) => { setOpen(false); setQuiet(true); if (focus) button.current?.focus({ preventScroll: true }); };
  useEffect(() => {
    if (!open) return;
    list.current?.querySelector<HTMLElement>(`[data-index="${active}"]`)?.scrollIntoView({ block: 'nearest' });
    const outside = (event: PointerEvent) => { if (!root.current?.contains(event.target as Node)) setOpen(false); };
    // Escape closes this list only (never the settings panel around it): handled before the panel's own listener.
    const escape = (event: globalThis.KeyboardEvent) => { if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(true); } };
    document.addEventListener('pointerdown', outside, true);
    window.addEventListener('keydown', escape, true);
    return () => { document.removeEventListener('pointerdown', outside, true); window.removeEventListener('keydown', escape, true); };
  }, [open, active]);
  // Inside the Canvas, which clips what leaves it, the list opens where there is room for it: above its field near the bottom edge, its descriptions on the other side near the right one.
  useLayoutEffect(() => {
    const shown = list.current, field = button.current;
    if (!open || !shown || !field) return;
    const area = shown.closest('.react-flow')?.getBoundingClientRect() ?? new DOMRect(0, 0, window.innerWidth, window.innerHeight), at = field.getBoundingClientRect();
    if (shown.getBoundingClientRect().bottom > area.bottom && at.top - area.top > area.bottom - at.bottom) shown.dataset.up = '';
    if ([...shown.querySelectorAll('[data-tip]')].some(tip => tip.getBoundingClientRect().right > area.right)) shown.dataset.before = '';
  }, [open]);
  function show() { if (disabled) return; setActive(selected); setOpen(true); }
  function pick(index: number) { const option = options[index]; typed.current = { text: '', at: 0 }; if (!option || option.disabled) return; if (option.value !== value) onChange(option.value); close(true); }
  function move(step: number, from = active) {
    for (let next = from + step, n = 0; n < options.length; next += step, n++) {
      const index = (next + options.length) % options.length;
      if (!options[index]!.disabled) { setActive(index); return; }
    }
  }
  /** Typing goes to the option that starts with what was typed within the last second. */
  function type(key: string) {
    const now = Date.now(), text = (now - typed.current.at < 1000 ? typed.current.text : '') + key.toLocaleLowerCase();
    typed.current = { text, at: now };
    const index = options.findIndex(option => !option.disabled && option.label.toLocaleLowerCase().startsWith(text));
    if (index >= 0) { setActive(index); setOpen(true); }
  }
  function onKey(event: KeyboardEvent<HTMLElement>) {
    event.stopPropagation();
    // A space continues what is being typed ("Price r…"); on its own it opens the list or chooses, as in the native menu.
    const typing = typed.current.text !== '' && Date.now() - typed.current.at < 1000;
    if (event.key === 'Escape') setQuiet(true);
    if (event.key.length === 1 && (event.key !== ' ' || typing) && !event.ctrlKey && !event.metaKey && !event.altKey && !disabled) { event.preventDefault(); type(event.key); return; }
    if (!open) { if (['ArrowDown', 'ArrowUp', 'Enter', ' '].includes(event.key)) { event.preventDefault(); show(); } return; }
    if (event.key === 'ArrowDown') { event.preventDefault(); move(1); }
    else if (event.key === 'ArrowUp') { event.preventDefault(); move(-1); }
    else if (event.key === 'Home') { event.preventDefault(); move(1, -1); }
    else if (event.key === 'End') { event.preventDefault(); move(-1, options.length); }
    else if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); pick(active); }
    else if (event.key === 'Tab') close(false);
  }
  const current = options[selected];
  return <span ref={root} className={styles.root} data-fill={fill || undefined} onBlur={() => setQuiet(false)} onPointerLeave={() => setQuiet(false)}>
    <button ref={button} type="button" role="combobox" className={styles.trigger} aria-haspopup="listbox" aria-expanded={open} aria-controls={open ? listId : undefined}
      aria-activedescendant={open ? `${listId}-${active}` : undefined} data-value={current?.value}
      aria-label={name ? `${name}: ${current?.label ?? ''}` : undefined} title={current?.title} disabled={disabled}
      onClick={() => (open ? close(false) : show())} onKeyDown={onKey}>
      <span className={styles.value}>{current?.mark ?? current?.label ?? ''}</span>
      <span className={styles.chevron} data-open={open || undefined} aria-hidden="true"><Icon size={14} stroke={2}>{paths.down}</Icon></span>
    </button>
    {current?.mark && !open && !quiet && <span className={styles.tip} aria-hidden="true">{current.label}</span>}
    {open && <ul ref={list} id={listId} role="listbox" aria-label={name} className={`${styles.list} nowheel`} data-marks={current?.mark ? '' : undefined}>
      {options.map((option, index) => <li key={option.value} id={`${listId}-${index}`} role="option" data-index={index} aria-selected={index === selected}
        aria-label={option.mark ? option.label : undefined} aria-disabled={option.disabled || undefined} data-active={index === active || undefined} className={styles.option} title={option.title}
        onPointerEnter={() => { if (!option.disabled) setActive(index); }} onPointerDown={event => event.preventDefault()} onClick={() => pick(index)}>
        <span className={styles.optionLabel}>{option.mark ?? option.label}</span>
        {option.mark && <span className={styles.tip} data-tip="" aria-hidden="true">{option.label}</span>}
        {index === selected && <span className={styles.check} aria-hidden="true"><Icon size={14} stroke={2}>{paths.check}</Icon></span>}
      </li>)}
    </ul>}
  </span>;
}

export function SettingSelect({ select }: { select: HTMLSelectElement }) {
  const [, refresh] = useReducer((count: number) => count + 1, 0);
  // The form re-renders around its select when a value is applied (and the select's options or state can change): follow it.
  useEffect(() => {
    const scope = select.closest('form, label, .inspector-body') ?? select.parentElement ?? select;
    const observer = new MutationObserver(() => refresh());
    observer.observe(scope, { childList: true, subtree: true, attributes: true, characterData: true });
    select.addEventListener('change', refresh);
    return () => { observer.disconnect(); select.removeEventListener('change', refresh); };
  }, [select]);
  const options = [...select.options].map(option => ({ value: option.value, label: option.textContent?.trim() ?? '', title: option.title || undefined, disabled: option.disabled }));
  const name = select.getAttribute('aria-label') ?? select.closest('label')?.firstChild?.textContent?.trim() ?? undefined;
  return <Dropdown options={options} value={select.value} name={name} disabled={select.disabled} onChange={value => choose(select, value)}/>;
}
