// SPDX-License-Identifier: AGPL-3.0-only
/** BUILD-FLOFI-UFA-006 (P04): what is asked when a step became worse: the new bound, the one that was agreed, both answers, and the limit it can go past. */
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { TermChange } from '../domain/authorization-terms';
import { LocaleProvider } from '../i18n/locale';
import { AuthorizationChanges } from './authorization-changes';

const USDC = { asset: 'base:0x833589fcd6edb6e08f4c7c32d4f71b54bda02913', symbol: 'USDC', decimals: 6 }, least: TermChange = { step: 0, through: 0, kind: 'MINIMUM', agreed: '202400000', now: '201000000', ...USDC }, fee: TermChange = { step: 1, through: 1, kind: 'FEE', agreed: null, now: '3500000', ...USDC };
const html = (element: React.ReactElement, language: 'EN' | 'PT' = 'EN') => renderToStaticMarkup(<LocaleProvider initialLanguage={language}>{element}</LocaleProvider>), words = (text: string) => text.replace(/<[^>]+>/g, '|').replace(/\|+/g, '|');
describe('what became worse', () => {
  it('is the new bound beside the one that was agreed, with both answers', () => {
    const shown = words(html(<AuthorizationChanges changes={[least, fee]} onAnswer={() => undefined}/>)); expect(shown).toContain('Step 1, you receive at least|201 USDC|was 202.4 USDC'); expect(shown).toContain('Step 2, network fee at most|3.5 USDC|was —'); expect(shown).toContain('|Accept and continue|Not now|'); expect(shown).not.toContain('limit');
  });
  it('says that the limit may be exceeded, whichever of the two it is, in both languages', () => {
    const limit = { ...USDC, units: '500000000', most: '499000000' }; for (const change of [least, fee]) expect(words(html(<AuthorizationChanges changes={[change]} limit={limit} onAnswer={() => undefined}/>))).toContain('Your limit, fees included|500 USDC · may be exceeded');
    expect(words(html(<AuthorizationChanges changes={[least]} limit={limit} onAnswer={() => undefined}/>, 'PT'))).toContain('Seu limite, com as taxas|500 USDC · pode ser ultrapassado');
  });
});
