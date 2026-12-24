// SPDX-License-Identifier: AGPL-3.0-only
// BUILD-FLOFI-AI-ORCHESTRATION-001: the chat's cards in the language FloFi was asked to answer in, inside a page that is in another one. The page keeps its own.
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { AppV2Locale } from '../appv2/locale';
import { LocaleProvider, SpokenLanguage, TextReplacements, useLocale, type Language } from '../i18n/locale';

const Label = ({ of }: { of: string }) => { const { t, language } = useLocale(); return <i>{`${language}:${t(of)}`}</i>; };
const drawn = (page: Language, spoken: Language | null) => renderToStaticMarkup(<LocaleProvider initialLanguage={page}><AppV2Locale><Label of="Automation proposal"/><SpokenLanguage language={spoken}><Label of="Automation proposal"/></SpokenLanguage></AppV2Locale></LocaleProvider>);
describe('a card in the language asked for', () => {
  it('is in it, and what is around it is not', () => {
    expect(drawn('PT', 'EN')).toBe('<i>PT:Proposta de automação</i><i>EN:Automation proposal</i>'); expect(drawn('EN', 'PT')).toBe('<i>EN:Automation proposal</i><i>PT:Proposta de automação</i>');
  });
  it('is as the page when nothing was asked, with its shorter wording too', () => {
    expect(drawn('PT', null)).toBe('<i>PT:Proposta de automação</i><i>PT:Proposta de automação</i>');
    expect(renderToStaticMarkup(<LocaleProvider initialLanguage="EN"><TextReplacements replace={{ 'Automation proposal': 'Create automation' }}><SpokenLanguage language="EN"><Label of="Automation proposal"/></SpokenLanguage></TextReplacements></LocaleProvider>)).toBe('<i>EN:Create automation</i>');
  });
});
