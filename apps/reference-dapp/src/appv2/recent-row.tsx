// SPDX-License-Identifier: AGPL-3.0-only
'use client';
import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import { useLocale } from '../i18n/locale';
import { Icon, paths } from './icons';
import { pinRecent, renameRecent } from './conversation-sync';
import type { RecentConversation } from './recents';
import styles from './shell.module.css';

/**
 * APPV2 — one conversation of Recentes: its title (opens it), a pin mark when it is pinned, and the ··· menu with exactly three actions —
 * rename (in place), pin or unpin, delete (after a confirmation). Presentation only: the three actions change the list of conversations
 * (`recents.ts`) and nothing of a message, a plan, a saved plan, an execution or its records.
 *
 * The menu and the confirmation are drawn at the V2 root (`portal`), outside the list that scrolls, so the sidebar never clips them.
 */
const MENU_WIDTH = 208;

export function RecentRow({ item, current, portal, open, remove, opening = false }: { item: RecentConversation; current: boolean; portal: HTMLElement | null;
  /** P05: this conversation is being read back after a click (the row says so at once). */
  opening?: boolean;
  /** Opens the conversation (the row's own action), and deletes it once the person confirmed. */
  open(): void; remove(): void }) {
  const { t: tr } = useLocale();
  const [menu, setMenu] = useState<{ readonly top: number; readonly left: number } | null>(null);
  const [editing, setEditing] = useState(false), [draft, setDraft] = useState(item.title), [confirming, setConfirming] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null), list = useRef<HTMLDivElement>(null), field = useRef<HTMLInputElement>(null), cancel = useRef<HTMLButtonElement>(null);
  const cancelled = useRef(false);
  const menuId = useId(), confirmId = useId();
  // APPV2 (FRONTEND-UX-12, -6b): whether the menu, or the confirmation, is used from the keyboard (a click made by a key counts no clicks:
  // `detail` 0). Only then does focus move when they close on their own: moved after a pointer action, focus would reveal a row's ···.
  const keyed = useRef(false), handoff = useRef(false), row = useRef<HTMLLIElement>(null);

  const closeMenu = (returnFocus: boolean) => { setMenu(null); if (returnFocus) trigger.current?.focus({ preventScroll: true }); };
  function openMenu() {
    const box = trigger.current?.getBoundingClientRect();
    if (!box) return;
    // Under the dots, inside the window: to the left when there is no room at the right, above when there is none below.
    const left = Math.max(8, Math.min(box.left, window.innerWidth - MENU_WIDTH - 8)), below = box.bottom + 6;
    setMenu({ left, top: below + 148 > window.innerHeight ? Math.max(8, box.top - 148 - 6) : below });
  }
  useEffect(() => {
    if (!menu) return;
    list.current?.querySelector<HTMLButtonElement>('[role="menuitem"]')?.focus({ preventScroll: true });
    const outside = (event: PointerEvent) => { if (event.target instanceof Node && !list.current?.contains(event.target) && !trigger.current?.contains(event.target)) setMenu(null); };
    // A scroll anywhere (the conversation following FloFi's reply, for one) or a resize closes the menu; used from the keyboard, focus returns
    // to its ··· (FRONTEND-UX-12).
    const away = () => { const back = keyed.current && list.current?.contains(document.activeElement); setMenu(null); if (back) trigger.current?.focus({ preventScroll: true }); };
    document.addEventListener('pointerdown', outside, true); window.addEventListener('resize', away); window.addEventListener('scroll', away, true);
    return () => { document.removeEventListener('pointerdown', outside, true); window.removeEventListener('resize', away); window.removeEventListener('scroll', away, true); };
  }, [menu]);
  function onMenuKey(event: KeyboardEvent<HTMLDivElement>) {
    keyed.current = true;
    const items = [...list.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]') ?? []], at = items.indexOf(document.activeElement as HTMLButtonElement);
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); closeMenu(true); }
    // APPV2 (FRONTEND-UX-13): the menu is drawn at the end of the V2 root; Tab closes it and goes on from its ··· (the browser moves focus on
    // from there; nothing is prevented), never past the end of the page.
    else if (event.key === 'Tab') closeMenu(true);
    else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') { event.preventDefault(); items[(at + (event.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length]?.focus(); }
    else if (event.key === 'Home' || event.key === 'End') { event.preventDefault(); items[event.key === 'Home' ? 0 : items.length - 1]?.focus(); }
  }

  // Rename, in place: Enter or leaving the field saves, Escape cancels; the title shown is the field's starting text.
  useLayoutEffect(() => { if (editing) { field.current?.focus(); field.current?.select(); } }, [editing]);
  const startRename = () => { closeMenu(false); cancelled.current = false; setDraft(item.title); setEditing(true); };
  function endRename(save: boolean) {
    if (save && !cancelled.current && draft.trim() && draft.trim() !== item.title) void renameRecent(item, draft);
    setEditing(false);
    requestAnimationFrame(() => trigger.current?.focus({ preventScroll: true }));
  }

  // The confirmation is a small modal layer: focus starts on Cancel, stays inside it, and Escape cancels.
  useEffect(() => { if (confirming) cancel.current?.focus({ preventScroll: true }); }, [confirming]);
  const endConfirm = (confirmed: boolean, keyboard = false) => {
    setConfirming(false);
    if (!confirmed) { requestAnimationFrame(() => trigger.current?.focus({ preventScroll: true })); return; }
    // APPV2 (FRONTEND-UX-6b): deleted from the keyboard, focus waits on the row's ··· (it stays there if the deletion is refused) and, once the
    // row leaves Recents, goes on to the next conversation, the one before it, or the sidebar's first control.
    if (keyboard) { handoff.current = true; trigger.current?.focus({ preventScroll: true }); }
    remove();
  };
  useLayoutEffect(() => {
    const element = row.current;
    // Runs as the row leaves, before it is taken out of the page.
    return () => {
      if (!handoff.current || !element?.contains(document.activeElement)) return;
      const next = (element.nextElementSibling ?? element.previousElementSibling)?.querySelector<HTMLElement>('button')
        ?? element.closest('aside')?.querySelector<HTMLElement>('nav button, nav a[href]');
      next?.focus({ preventScroll: true });
    };
  }, []);
  function onConfirmKey(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); endConfirm(false); return; }
    if (event.key !== 'Tab') return;
    const buttons = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('button')], at = buttons.indexOf(document.activeElement as HTMLButtonElement);
    event.preventDefault();
    buttons[(at + (event.shiftKey ? buttons.length - 1 : 1)) % buttons.length]?.focus();
  }

  return <li ref={row} className={styles.recentRow} data-current={current || undefined} data-pinned={item.pinned || undefined} data-menu={menu ? '' : undefined}>
    {editing
      ? <input ref={field} className={styles.recentField} aria-label={tr('Conversation title')} value={draft} maxLength={80} onChange={event => setDraft(event.target.value)}
        onBlur={() => endRename(true)}
        onKeyDown={event => {
          if (event.nativeEvent.isComposing) return;
          if (event.key === 'Enter') { event.preventDefault(); endRename(true); }
          else if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); cancelled.current = true; endRename(false); }
        }}/>
      : <>
        <button type="button" className={styles.recent} aria-current={current ? 'true' : undefined} title={item.title} onClick={open}
          aria-busy={opening || undefined} data-opening={opening || undefined}>
          {item.pinned && <span className={styles.recentPin} role="img" aria-label={tr('Pinned')}><Icon size={13}>{paths.pin}</Icon></span>}
          <span>{item.title}</span>
        </button>
        <button ref={trigger} type="button" className={styles.recentMore} aria-label={tr('Conversation options: {0}', item.title)} title={tr('Conversation options')}
          aria-haspopup="menu" aria-expanded={Boolean(menu)} aria-controls={menu ? menuId : undefined}
          onClick={event => { keyed.current = event.detail === 0; if (menu) closeMenu(false); else openMenu(); }}><Icon size={16}>{paths.more}</Icon></button>
      </>}
    {menu && portal && createPortal(<div ref={list} id={menuId} role="menu" aria-label={tr('Conversation options')} className={styles.recentMenu}
      style={{ top: menu.top, left: menu.left, width: MENU_WIDTH }} onKeyDown={onMenuKey} onPointerDown={() => { keyed.current = false; }}>
      <button type="button" role="menuitem" tabIndex={-1} onClick={startRename}><Icon size={16}>{paths.pencil}</Icon>{tr('Rename')}</button>
      <button type="button" role="menuitem" tabIndex={-1} onClick={() => { closeMenu(true); void pinRecent(item, !item.pinned); }}><Icon size={16}>{paths.pin}</Icon>{tr(item.pinned ? 'Unpin' : 'Pin')}</button>
      <button type="button" role="menuitem" tabIndex={-1} data-danger="" onClick={() => { closeMenu(false); setConfirming(true); }}><Icon size={16}>{paths.trash}</Icon>{tr('Delete conversation')}</button>
    </div>, portal)}
    {confirming && portal && createPortal(<div className={styles.confirmLayer} onPointerDown={event => { if (event.target === event.currentTarget) endConfirm(false); }}>
      <div role="alertdialog" aria-modal="true" aria-labelledby={`${confirmId}-title`} aria-describedby={`${confirmId}-text`} className={styles.confirm} onKeyDown={onConfirmKey}>
        <h2 id={`${confirmId}-title`}>{tr('Delete this conversation?')}</h2>
        <p id={`${confirmId}-text`}><strong>{item.title}</strong> {tr('will be removed from Recents. Saved plans, execution records and operations in progress are not affected.')}</p>
        <div className={styles.confirmActions}>
          <button ref={cancel} type="button" className={styles.confirmCancel} onClick={() => endConfirm(false)}>{tr('Cancel')}</button>
          <button type="button" className={styles.confirmDelete} onClick={event => endConfirm(true, event.detail === 0)}>{tr('Delete conversation')}</button>
        </div>
      </div>
    </div>, portal)}
  </li>;
}
