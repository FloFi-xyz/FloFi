// SPDX-License-Identifier: AGPL-3.0-only
import { portuguese } from './pt';
import { portugueseUxRefinementParameterized } from './pt-ux-refinement';
import type { Language } from './language';
import { etherWordings } from '../domain/coin-words';

/** Messages only ever called with parameters: looked up exactly, never used as fallback patterns (BUILD-FLOFI-UX-REFINEMENT-HISTORY-001). */
const parameterOnlyKeys: ReadonlySet<string> = new Set(Object.keys(portugueseUxRefinementParameterized));

/**
 * The catalog lookup shared by the interface (`useLocale().t`), the chat's deterministic copy and domain presentation code. Kept free of
 * `'use client'` (P0 hotfix, locale contract) so a domain or server module calls exactly the function the components call. Moved unchanged
 * from `locale.tsx`, which re-exports it.
 */
export type Translator = <T>(language: Language, input: T, ...parameters: readonly (string | number)[]) => T;
/**
 * A translator over one catalog: its exact entries, then its fallback templates in catalog order. APPV2: the product translates with its own
 * catalog (`translate`); the V2 surfaces translate with a catalog that adds V2's labels (`appv2/locale.tsx`), so a V2 label or template never
 * reaches another page.
 */
export function catalogTranslator(catalog: Readonly<Record<string, string>>): Translator {
  const templates = Object.entries(catalog).filter(([key]) => key.includes('{0}') && !parameterOnlyKeys.has(key)).map(([key, value]) => ({
    pattern: new RegExp('^' + key.split(/(\{\d+\})/).map(part => /^\{\d+\}$/.test(part) ? '(.+?)' : part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('') + '$'), value,
  }));
  /** Translate only catalog messages. Unlisted symbols, addresses, hashes, IDs and user names pass through unchanged. */
  return function translateWith<T>(language: Language, input: T, ...parameters: readonly (string | number)[]): T {
    if (typeof input !== 'string') return input;
    const text = input.trim();
    let value = language === 'PT' && Object.hasOwn(catalog, text) ? catalog[text] : undefined;
    // BUILD-FLOFI-AVALANCHE-001: a sentence of the catalog said in another network's coin (`inCoinOf`) is translated as the catalog has it, in that coin.
    if (language === 'PT' && value === undefined) { const said = etherWordings(text).find(wording => Object.hasOwn(catalog, wording.text)); if (said) value = said.back(catalog[said.text]!); }
    if (parameters.length) {
      const message = (value ?? text).replace(/\{(\d+)\}/g, (placeholder, i: string) => String(parameters[Number(i)] ?? placeholder));
      return input.replace(text, () => message) as T;
    }
    if (language !== 'PT') return input;
    if (!value) for (const template of templates) { const match = template.pattern.exec(text); if (match) { value = template.value.replace(/\{(\d+)\}/g, (_, i: string) => match[Number(i) + 1] ?? ''); break; } }
    return (value === undefined ? input : input.replace(text, () => value!)) as T;
  };
}
/** The product's catalog lookup (every page outside V2). */
export const translate: Translator = catalogTranslator(portuguese);
