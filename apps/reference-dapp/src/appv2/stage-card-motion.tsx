// SPDX-License-Identifier: AGPL-3.0-only
'use client';
import { useEffect, type RefObject } from 'react';

/** The stage cards: the Simulate/Execute panel floating on the Canvas, and Execute's panel where no Canvas is drawn. */
const CARD = '.simulate-canvas-body > .canvas-review-dock, .execute-workspace > .execution-status-panel';
const GHOST = 'data-stage-ghost';

/**
 * APPV2 (owner request of 2026-12-06): the stage card's leaving motion. When Simulate or Execute is left, the existing stage unmounts at once; this
 * puts that stage's removed section back for a moment as a still picture of its card — absolutely over the same place, inert, hidden from
 * assistive technology, without ids, nothing but the card visible — and fades the card out (120 ms) just before the next stage's card rises in
 * (CSS, 100 ms later). It is removed after the fade. Presentation only: nothing of it can be reached, read or pressed, and no stage, panel or
 * action changes. With reduced motion, nothing is drawn.
 */
export function StageCardMotion({ root }: { root: RefObject<HTMLElement | null> }) {
  useEffect(() => {
    const host = root.current;
    if (!host || typeof MutationObserver === 'undefined' || typeof Element.prototype.animate !== 'function') return;
    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)');
    const ghosts = new Set<HTMLElement>();
    const observer = new MutationObserver(records => {
      if (reduced?.matches) return;
      for (const record of records) for (const node of record.removedNodes) {
        if (!(node instanceof HTMLElement) || node.hasAttribute(GHOST) || !(record.target instanceof HTMLElement) || !record.target.isConnected) continue;
        const cards = [...node.querySelectorAll<HTMLElement>(CARD)];
        if (!cards.length) continue;
        leave(node, cards, record.target, record.nextSibling);
      }
    });
    function leave(section: HTMLElement, cards: HTMLElement[], parent: HTMLElement, next: Node | null) {
      section.setAttribute(GHOST, ''); section.setAttribute('aria-hidden', 'true'); section.inert = true;
      for (const element of section.querySelectorAll('[id]')) element.removeAttribute('id');
      Object.assign(section.style, { position: 'absolute', inset: '0', zIndex: '7', pointerEvents: 'none', visibility: 'hidden' });
      for (const card of cards) Object.assign(card.style, { visibility: 'visible', animation: 'none' });
      const positioned = getComputedStyle(parent).position !== 'static';
      if (!positioned) parent.style.position = 'relative';
      parent.insertBefore(section, next?.parentNode === parent ? next : null);
      ghosts.add(section);
      const fades = cards.map(card => card.animate([{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'translateY(8px) scale(.985)' }],
        { duration: 120, easing: 'cubic-bezier(.4, 0, 1, 1)', fill: 'forwards' }).finished);
      void Promise.allSettled(fades).then(() => {
        section.remove(); ghosts.delete(section);
        if (!positioned && ![...ghosts].some(ghost => ghost.parentElement === parent)) parent.style.removeProperty('position');
      });
    }
    observer.observe(host, { childList: true, subtree: true });
    return () => { observer.disconnect(); for (const ghost of ghosts) ghost.remove(); ghosts.clear(); };
  }, [root]);
  return null;
}
