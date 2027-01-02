// SPDX-License-Identifier: AGPL-3.0-only
/** BUILD-FLOFI-STRATEGY-RISK-INTELLIGENCE-001: the next step of a step-by-step workflow is authorized here, so the risks of its own Review are said here too, before the action and never in its way. */
import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { PRICE_IMPACT_WARNING, SLIPPAGE_WARNING } from '../domain/simulation-presentation';
import { LocaleProvider, type Language } from '../i18n/locale';
import { SequenceContinuationPanel, type SequenceContinuation } from './workflow-progress-panel';

const STEP: SequenceContinuation = { current: 2, total: 2, action: 'Swap', network: 'Solana', spends: '100 USDC', receives: '0.5 SOL', previous: { number: 1, delivered: '100 USDC' }, status: 'READY', reason: null };
const shown = (more: Partial<SequenceContinuation> = {}, language: Language = 'EN') => renderToStaticMarkup(<LocaleProvider initialLanguage={language}><SequenceContinuationPanel continuation={{ ...STEP, ...more }} action={<button type="button">Authorize</button>}/></LocaleProvider>);

describe('the next step of a workflow', () => {
  it('says the risks of its own Review, with the figure, above the action', () => {
    const html = shown({ priceImpact: '6.00%', cautions: [PRICE_IMPACT_WARNING, SLIPPAGE_WARNING] }); for (const text of ['<dt>Price impact</dt><dd>6.00%</dd>', PRICE_IMPACT_WARNING, SLIPPAGE_WARNING]) { expect(html).toContain(text); expect(html.indexOf(text)).toBeLessThan(html.indexOf('Authorize</button>')); }
    expect(html).not.toContain('disabled'); expect(shown({ cautions: [PRICE_IMPACT_WARNING, SLIPPAGE_WARNING] }, 'PT')).toMatch(/A cotação indica impacto no preço acima de 3%.*Sua diferença máxima de preço está acima de 3%/);
  });
  it('KAN-158: says that it spends less than was asked because the step before it delivered less, before the action, in EN and PT', () => {
    const reduced = { from: 1, bound: '0.30112 USDC', cap: '0.5 USDC' }, html = shown({ spends: '0.30112 USDC', reduced }), words = 'You asked for 0.5 USDC. Step 1 left 0.30112 USDC, so this step uses 0.30112 USDC.';
    expect(html).toContain(words); expect(html.indexOf(words)).toBeLessThan(html.indexOf('Authorize'));
    expect(shown({ reduced }, 'PT')).toContain('Você pediu 0.5 USDC. A etapa 1 deixou 0.30112 USDC, então esta etapa usa 0.30112 USDC.'); expect(shown({ reduced: null })).toBe(shown());
  });
  it('is what it was without one', () => { expect(shown({ priceImpact: null, cautions: [] })).toBe(shown()); expect(shown()).not.toContain('review-panel-warning'); });
});
