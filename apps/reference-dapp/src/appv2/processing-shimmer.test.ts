// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-PRODUCT-FIX-003 (P02): the chat's processing line ("Understanding your request and preparing the workflow…") carries a moving
 * highlight while — and only while — the agent is processing. The contract, on the shipped stylesheets and components:
 *   - pure CSS: only `background-position` is animated (no layout property, no JavaScript timer, no dependency, no request);
 *   - the base colour stays the theme's muted text and the highlight is the theme's ink (light and dark come from the tokens);
 *   - `prefers-reduced-motion` and forced colours keep the static text;
 *   - the text, its element and its place are unchanged: the class is added to the existing `busy` status line, nothing else is rendered.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');
const SURFACES = [
  { css: './start.module.css', tsx: './start.tsx', muted: '--v2-muted', ink: '--v2-ink' },
  { css: '../components/build-entry.module.css', tsx: '../components/build-entry.tsx', muted: '--muted', ink: '--ink' },
];

describe('P02 processing text shimmer', () => {
  it.each(SURFACES)('$css animates only the highlight position and stays static under reduced motion', ({ css, muted, ink }) => {
    const sheet = read(css);
    const keyframes = sheet.match(/@keyframes [\w-]*shimmer\s*\{([\s\S]*?\})\s*\}/)?.[1] ?? '';
    expect(keyframes).toMatch(/background-position/);
    // Nothing that moves layout is animated.
    expect(keyframes.replace(/background-position\s*:[^;}]*/g, '')).not.toMatch(/(width|height|margin|padding|top|left|transform|font|letter-spacing)\s*:/);
    const rule = sheet.match(/\.processing\s*\{([^}]*)\}/)?.[1] ?? '';
    expect(rule).toContain(`var(${muted})`);
    expect(rule).toContain(`var(${ink})`);
    expect(rule).toMatch(/background-clip:\s*text/);
    expect(rule).toMatch(/animation:[^;]*infinite/);
    const reduced = sheet.match(/@media \(prefers-reduced-motion:\s*reduce\),\s*\(forced-colors:\s*active\)\s*\{\s*\.processing\s*\{([^}]*)\}/)?.[1] ?? '';
    expect(reduced).toMatch(/animation:\s*none/);
    expect(reduced).toContain(`var(${muted})`);
  });

  it.each(SURFACES)('$tsx adds the shimmer to the existing busy status line only', ({ tsx }) => {
    const source = read(tsx);
    const lines = source.split('\n').filter(line => line.includes('styles.processing'));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/\{busy && <p className=\{`\$\{styles\.status\} \$\{styles\.processing\}`\} role="status" data-processing="true">\{tr\('Understanding your request and preparing the workflow…'\)\}<\/p>\}/);
    // No animation dependency is imported for the indicator.
    expect(source).not.toMatch(/from ['"](framer-motion|motion|react-spring)/);
  });
});
