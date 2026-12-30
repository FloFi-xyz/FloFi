// SPDX-License-Identifier: AGPL-3.0-only
import type { Page } from '@playwright/test';

/** What does not fit: the page or its main column scrolling sideways, a visible control past the screen's edge (unless a box of its own scrolls it), and text cut with no ellipsis. */
export const misfits = (page: Page) => page.evaluate(() => {
  const found: string[] = [], root = document.documentElement, main = document.querySelector<HTMLElement>('main#workspace, [data-area] main') ?? document.body;
  if (root.scrollWidth > innerWidth) found.push(`page ${root.scrollWidth} > ${innerWidth}`);
  // V2's frame hides what overflows sideways, so its boxes are asked: a hidden overflow is still one.
  for (let at: HTMLElement | null = main; at; at = at.parentElement) if (at.clientWidth && at.scrollWidth > at.clientWidth + 1) found.push(`frame ${at.scrollWidth} > ${at.clientWidth}`);
  const said = (element: Element) => `${element.tagName.toLowerCase()} "${(element.textContent ?? '').trim().slice(0, 50)}"`;
  const scrolled = (element: Element) => { for (let at = element.parentElement; at; at = at.parentElement) if (/auto|scroll/.test(getComputedStyle(at).overflowX) && at.scrollWidth > at.clientWidth) return true; return false; };
  /** Kept for a screen reader only (a phone's table head). */
  const unseen = (element: Element) => { for (let at: Element | null = element; at; at = at.parentElement) { const style = getComputedStyle(at); if (style.position === 'absolute' && style.clip !== 'auto') return true; } return false; };
  for (const element of main.querySelectorAll<HTMLElement>('*')) {
    const box = element.getBoundingClientRect(), style = getComputedStyle(element);
    if (!box.width || !box.height || style.visibility === 'hidden' || element.closest('.sr-only, [inert], [aria-hidden="true"], .react-flow') || box.height <= 1 || box.width <= 1 || unseen(element)) continue;
    const own = [...element.childNodes].some(node => node.nodeType === Node.TEXT_NODE && node.textContent!.trim());
    if ((own || element.matches('a, button, input, select, textarea, img, svg')) && !scrolled(element) && (box.right > innerWidth + 1 || box.left < -1)) found.push(`outside ${said(element)} ${Math.round(box.left)}–${Math.round(box.right)}`);
    const card = element.parentElement!.closest('li, section, p, td')?.getBoundingClientRect();
    if (element.matches('span, strong, small, a, button') && card && !scrolled(element) && box.right > card.right + 1 && style.position !== 'absolute') found.push(`past its box ${said(element)}`);
    if (own && element.scrollWidth > element.clientWidth + 1 && style.display !== 'inline' && /hidden|clip/.test(style.overflowX) && style.textOverflow !== 'ellipsis' && !element.matches('input, select, textarea')) found.push(`cut ${said(element)}`);
  }
  return [...new Set(found)];
});
