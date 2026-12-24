// SPDX-License-Identifier: AGPL-3.0-only
/** The scrolling of a conversation, apart from the Copilot's hook (`copilot-ai.tsx`), which only proposes or dismisses. */
import { useCallback, useEffect, useRef } from 'react';

/** How far from its end a conversation is still read at the end. */
const AT_END_PX = 24;
/**
 * Keeps the newest message in view while the Copilot is enabled (off mode keeps its existing scrolling). BUILD-FLOFI-AI-ORCHESTRATION-001: and what grows after it was drawn, such as a card whose values
 * arrive later, so the button of the last one is on screen once it is whole. Never against the person: whoever scrolled up, or is using something in the conversation, keeps what they are looking at
 * until the next message or until they come back to the end.
 */
export function useFollowLatest(enabled: boolean, messages: number, busy: boolean) {
  const ref = useRef<HTMLDivElement>(null), following = useRef(true), top = useRef(0);
  const toEnd = useCallback((log: HTMLElement) => { log.scrollTop = log.scrollHeight; top.current = log.scrollTop; }, []);
  useEffect(() => { if (enabled && ref.current) { following.current = true; toEnd(ref.current); } }, [enabled, messages, busy, toEnd]);
  useEffect(() => {
    const log = ref.current;
    if (!enabled || !log || typeof ResizeObserver === 'undefined' || typeof MutationObserver === 'undefined') return;
    const sizes = new ResizeObserver(() => { if (following.current) toEnd(log); });
    const parts = new MutationObserver(records => { for (const { addedNodes, removedNodes } of records) { for (const node of removedNodes) if (node instanceof Element) sizes.unobserve(node); for (const node of addedNodes) if (node instanceof Element) sizes.observe(node); } });
    // Only a person moves it up: what grows below leaves it where it is.
    const scrolled = () => { if (log.scrollHeight - log.clientHeight - log.scrollTop <= AT_END_PX) following.current = true; else if (log.scrollTop < top.current) following.current = false; top.current = log.scrollTop; };
    const used = () => { following.current = false; };
    sizes.observe(log); for (const child of log.children) sizes.observe(child);
    parts.observe(log, { childList: true });
    log.addEventListener('scroll', scrolled, { passive: true }); log.addEventListener('pointerdown', used); log.addEventListener('keydown', used);
    return () => { sizes.disconnect(); parts.disconnect(); log.removeEventListener('scroll', scrolled); log.removeEventListener('pointerdown', used); log.removeEventListener('keydown', used); };
  }, [enabled, toEnd]);
  return ref;
}
