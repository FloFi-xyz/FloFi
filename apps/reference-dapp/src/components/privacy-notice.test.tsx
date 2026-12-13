// SPDX-License-Identifier: AGPL-3.0-only
// P01 (BUILD-FLOFI-COINGECKO-NOTIFICATIONS-PORTFOLIO-001): the first-access Privacy & Memory notice is drawn at its final size. The deployment's
// learning tier comes with the page (bootstrap.learningTier), so the OFF / SESSION copy is present on the first render instead of being inserted
// (and the dialog re-centred) when the learning read answers; ENABLED still waits for its basis.
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
vi.mock('../app/learning-action', () => ({ learningNotice: vi.fn(() => new Promise(() => undefined)), learningAgree: vi.fn() }));
const { PrivacyNotice } = await import('./privacy-notice');
const { LocaleProvider } = await import('../i18n/locale');
const { ProductBootstrapProvider } = await import('../state/product-bootstrap');

const render = (learningTier: 'OFF' | 'SESSION' | 'ENABLED' | undefined) => renderToStaticMarkup(<LocaleProvider initialLanguage="EN">
  <ProductBootstrapProvider value={{ walletHint: null, copilotMode: 'off', learningTier } as never}><PrivacyNotice initial="UNANSWERED"/></ProductBootstrapProvider></LocaleProvider>);

describe('Privacy & Memory notice: first render', () => {
  it('states the OFF and SESSION tiers from the page bootstrap at once', () => {
    expect(render('OFF')).toContain('Copilot learning is not enabled on this FloFi deployment');
    expect(render('SESSION')).toContain('the Copilot adapts to your words within a conversation only');
  });
  it('waits for the basis when learning is ENABLED or the tier is unknown (nothing guessed)', () => {
    for (const tier of ['ENABLED', undefined] as const) {
      const html = render(tier);
      expect(html).not.toContain('Copilot learning is not enabled');
      expect(html).not.toContain('within a conversation only');
    }
  });
});
