// SPDX-License-Identifier: AGPL-3.0-only
// Owner request of 2026-12-23: a page never shows one text while it loads and another when it is done. The words of a wait are read aloud at once and drawn only when it is long.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { HookHarness } from '../test-utils/hook-harness';
import { SLOW_MS, Waiting, WaitingLine } from './waiting';

vi.mock('react', async original => ({ ...await original<typeof import('react')>(), ...(await import('../test-utils/hook-harness')).hookMocks }));

let host: HookHarness;
beforeEach(() => { vi.useFakeTimers(); host = new HookHarness(); });
afterEach(() => { host.unmount(); vi.useRealTimers(); });
const text = 'Loading your saved plans…', drawn = (html: string) => html.replace(/<(span|p)[^>]*srOnly[^>]*>.*?<\/\1>/g, '').replace(/<[^>]+>/g, '');

describe('a wait', () => {
  it('in a box that stays keeps its line empty, then says it when the wait is long', () => {
    const page = () => host.render(() => renderToStaticMarkup(<p><Waiting>{text}</Waiting></p>));
    expect(page()).toContain(text); expect(drawn(page())).toBe('\u00a0');
    vi.advanceTimersByTime(SLOW_MS - 1); expect(drawn(page())).toBe('\u00a0');
    vi.advanceTimersByTime(1); expect(drawn(page())).toBe(text);
  });
  it('for an answer of a known length keeps as much room as it takes, before and after its own words are drawn, and says none of it', () => {
    const page = () => host.render(() => renderToStaticMarkup(<p><Waiting like="Route available now: about 0.000000 USDC.">{text}</Waiting></p>)), room = '<span class="_room_', like = 'data-room="Route available now: about 0.000000 USDC." aria-hidden="true"></span>';
    for (const shown of ['', text]) { const html = page(); expect(html).toContain(room); expect(html).toContain(like); expect(html).toContain(text); expect(drawn(html)).toBe(shown); vi.advanceTimersByTime(SLOW_MS); }
  });
  it('without a box draws nothing until then, and is a status from the start', () => {
    const page = () => host.render(() => renderToStaticMarkup(<WaitingLine className="strip">{text}</WaitingLine>));
    expect(page()).toMatch(/^<p class="[^"]*srOnly[^"]*" role="status">Loading your saved plans…<\/p>$/);
    vi.advanceTimersByTime(SLOW_MS); expect(page()).toBe(`<p class="strip" role="status">${text}</p>`);
  });
});
