// SPDX-License-Identifier: AGPL-3.0-only
// APPV2: the max price difference as one "Automatic | %" control in V2's settings; without V2 the existing value, presets and Auto stay.
import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { ReactElement } from 'react';

const locale = vi.hoisted(() => ({ language: 'EN' }));
vi.mock('../i18n/locale', () => ({ useLocale: () => ({ t: (text: string) => text, language: locale.language }) }));
const { AppliedSlippageControls } = await import('./price-difference-input');
const { CompactOptionsContext } = await import('./compact-options');

const v2 = (element: ReactElement) => renderToStaticMarkup(<CompactOptionsContext.Provider value={true}>{element}</CompactOptionsContext.Provider>);
const controls = (props: Partial<Parameters<typeof AppliedSlippageControls>[0]> = {}) =>
  <AppliedSlippageControls label="Max price difference (%)" maxLength={5} bps="100" maximumBps={500} onCommit={() => null} {...props}/>;

describe('APPV2 max price difference control', () => {
  it('keeps the existing value, presets and Auto outside V2', () => {
    locale.language = 'EN';
    const html = renderToStaticMarkup(controls({ onRequestAuto: () => undefined }));
    expect(html).toContain('applied-slippage');
    expect(html).not.toContain('compact-slippage');
    expect(html).toContain('Auto slippage');
    expect(html).toContain('>1%<');
    expect(html).toContain('>2.5%<');
  });
  it('is one control in V2: the percentage alone where no recommendation exists', () => {
    locale.language = 'EN';
    const html = v2(controls());
    expect(html).toContain('compact-slippage-control');
    expect(html).not.toContain('Automatic');
    expect(html).not.toContain('row');
    expect(html).toMatch(/<input[^>]*value="1"/);
  });
  it('offers Automatic only where the card asks a recommendation, unselected until it applies one', () => {
    locale.language = 'EN';
    const html = v2(controls({ onRequestAuto: () => undefined }));
    expect(html).toMatch(/<button type="button" class="compact-slippage-auto" aria-pressed="false"[^>]*>Automatic<\/button>/);
  });
  it('writes the applied limit in the reader\'s language and keeps the warning above 3%', () => {
    locale.language = 'PT';
    const html = v2(controls({ bps: '450' }));
    expect(html).toMatch(/<input[^>]*value="4,5"/);
    expect(html).toContain('Above 3%, the price can move substantially against you before the operation stops.');
  });
});
