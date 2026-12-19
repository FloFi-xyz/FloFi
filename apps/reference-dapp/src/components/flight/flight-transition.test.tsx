// SPDX-License-Identifier: AGPL-3.0-only
/**
 * P0 hotfix (Flight transition): FloFi's branded full-screen states, as the server renders them (first paint). The checking state replaces
 * the board (which stays mounted but hidden).
 */
import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { BoardFrame } from './board-frame';
import { FlightTransition } from './flight-transition';

// React hoists a preload of the logo ahead of the markup; the screens themselves follow it.
const render = (node: Parameters<typeof renderToStaticMarkup>[0]) => renderToStaticMarkup(node).replace(/^(<link rel="preload"[^>]*\/>)+/, '');

describe('Flight transition screens', () => {
  it('shows the checking state from the first paint and keeps the board hidden underneath', () => {
    const html = render(<BoardFrame checking message="Checking your boarding…"><main id="board-content">Say where you’re going.</main></BoardFrame>);
    expect(html).toMatch(/^<div[^>]*role="status"[^>]*aria-busy="true"[^>]*data-flight-transition=""/);
    expect(html).toContain('Checking your boarding…');
    expect(html).toContain('src="/brand/flight/flofi-logo-on-blue.svg" alt="FloFi"');
    expect(html).toMatch(/<div hidden="" data-flight-board-content=""><main id="board-content">/);
  });
  it('shows the board alone when nothing is being checked', () => {
    const html = render(<BoardFrame checking={false} message="Checking your boarding…"><main id="board-content">Say where you’re going.</main></BoardFrame>);
    expect(html).toBe('<div data-flight-board-content=""><main id="board-content">Say where you’re going.</main></div>');
  });
  it('renders any message in the same branded frame', () => {
    expect(render(<FlightTransition message="Conferindo seu embarque…"/>)).toContain('<p class="');
  });
});
