// SPDX-License-Identifier: AGPL-3.0-only
// APPV2: V2's short operational statuses replace existing catalog messages only under `TextReplacements`, in both languages.
import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { LocaleProvider, TextReplacements, translate, useLocale } from '../i18n/locale';
import { CONCISE_TEXT } from './concise-text';
import { AppV2Locale, translateV2 } from './locale';

function Message({ text, values = [] }: { text: string; values?: readonly string[] }) { const { t } = useLocale(); return <p>{t(text, ...values)}</p>; }
const KEY = 'Required: a wallet that can receive on {0} ({1} address). Connect one or enter its public address.';

describe('APPV2 concise statuses', () => {
  it('replaces only existing catalog messages, each with a Portuguese replacement', () => {
    for (const [key, short] of Object.entries(CONCISE_TEXT)) {
      expect(translate('PT', key), key).not.toBe(key);
      expect(translateV2('PT', short), short).not.toBe(short);
      expect(short.length).toBeLessThan(key.length);
    }
  });
  it('shows the short line, with its parameters, only under the provider', () => {
    const plain = renderToStaticMarkup(<LocaleProvider initialLanguage="EN"><Message text={KEY} values={['Solana', 'Solana']}/></LocaleProvider>);
    expect(plain).toContain('Connect one or enter its public address.');
    const v2 = renderToStaticMarkup(<LocaleProvider initialLanguage="PT"><AppV2Locale><TextReplacements replace={CONCISE_TEXT}><Message text={KEY} values={['Solana', 'Solana']}/>
      <Message text={translate('PT', 'The simulation provider is temporarily unavailable. Try checking again shortly.')}/></TextReplacements></AppV2Locale></LocaleProvider>);
    expect(v2).toContain('Obrigatório: uma carteira em Solana. Conecte uma ou informe um endereço.');
    expect(v2).toContain('Provedor de simulação indisponível. Tente novamente em instantes.');
  });
});
