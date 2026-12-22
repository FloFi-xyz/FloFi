// SPDX-License-Identifier: AGPL-3.0-only
// BUILD-FLOFI-PRODUCT-FIX-008 (P01, P03): FloFi's own dropdown, controlled. Its open list and keyboard are proven in the browser (`e2e/automations.spec.ts`).
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { Dropdown } from './settings-select';

const html = (props: Partial<Parameters<typeof Dropdown>[0]> = {}) => renderToStaticMarkup(createElement(Dropdown, { name: 'Frequency', value: 'DAILY', onChange: vi.fn(),
  options: [{ value: 'WEEKLY', label: 'Weekly' }, { value: 'DAILY', label: 'Daily' }], ...props }));
describe('FloFi dropdown', () => {
  it('shows the current option, names the field with it, and is a combobox of its own list, never a native select', () => {
    const shown = html();
    expect(shown).toContain('role="combobox"'); expect(shown).toContain('aria-label="Frequency: Daily"'); expect(shown).toContain('>Daily<'); expect(shown).not.toContain('<select');
    expect(html({ disabled: true })).toContain('disabled=""');
  });
  it('an option drawn as a mark keeps its whole description as its name and tooltip', () => {
    const shown = html({ name: 'Condition', value: 'UP', options: [{ value: 'UP', label: 'Price rises above', mark: createElement('b', null, '$') }] });
    expect(shown).toContain('aria-label="Condition: Price rises above"'); expect(shown).toContain('<b>$</b>'); expect(shown).toMatch(/aria-hidden="true">Price rises above</);
  });
});
