// SPDX-License-Identifier: AGPL-3.0-only
'use client';
import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { translate, type Translator } from './translate';
import { LANGUAGE_KEY, cookieLanguage, documentLanguage, languageCookie, type Language } from './language';
export type { Language } from './language';
export { DEFAULT_LANGUAGE, LANGUAGE_COOKIE, LANGUAGE_KEY, parseLanguage } from './language';
// The catalog lookup lives in `translate.ts` (no client boundary), so domain and server code share the exact same function.
export { translate } from './translate';
/** The person's choice, written synchronously to the authoritative cookie and to its storage mirror (before any refresh reads it). */
export function rememberLanguage(language: Language) {
  try { document.cookie = languageCookie(language, window.location.protocol === 'https:'); } catch { /* Still applies this visit. */ }
  try { localStorage.setItem(LANGUAGE_KEY, language); } catch { /* Optional mirror. */ }
}
/**
 * On load the cookie wins (locale contract, `language.ts`): storage that differs from a cookie the person set is aligned to it, never the
 * reverse, so a stale stored value can never flip the page. With no cookie at all nothing is written (the default is nobody's preference);
 * a legacy stored value was already migrated before the first paint by the root layout's script.
 */
export function alignStoredLanguage() {
  let chosen: Language | null;
  try { chosen = cookieLanguage(document.cookie); } catch { return; }
  if (!chosen) return;
  try { if (localStorage.getItem(LANGUAGE_KEY) !== chosen) localStorage.setItem(LANGUAGE_KEY, chosen); } catch { /* Optional mirror. */ }
}
const defaults = { language: 'EN' as Language, setLanguage: (_value: Language) => { void _value; }, t: <T,>(value: T, ...parameters: readonly (string | number)[]) => translate('EN', value, ...parameters) };
const Context = createContext<typeof defaults & { /** The catalog lookup of the subtree (`LocaleExtension`); absent: the product's. */ readonly lookup?: Translator }>(defaults);
/** One language per document: every provider on the page (the root layout's and a route group's) follows the person's choice at once. */
const LANGUAGE_EVENT = 'flofi:language';
/** Presentation preference only: no dependency on workflow, wallet, quote, authorization or execution stores. */
export function LocaleProvider({ children, initialLanguage = 'EN' }: { children: ReactNode; initialLanguage?: Language }) {
  const [language, setLanguageState] = useState<Language>(initialLanguage);
  // P0 hotfix (locale contract): the server already rendered the cookie's language; storage never flips it (it is aligned to the cookie).
  useEffect(() => { alignStoredLanguage(); }, []);
  useEffect(() => {
    const follow = (event: Event) => { const next = (event as CustomEvent<unknown>).detail; if (next === 'EN' || next === 'PT') setLanguageState(next); };
    window.addEventListener(LANGUAGE_EVENT, follow);
    return () => window.removeEventListener(LANGUAGE_EVENT, follow);
  }, []);
  useEffect(() => { document.documentElement.lang = documentLanguage(language); }, [language]);
  const value = useMemo(() => ({ language, setLanguage: (next: Language) => {
    // Cookie and storage first, synchronously, so a refresh the caller starts next already renders the new language on the server. Only the
    // person's own choice reaches here: no server response or stored value calls it.
    rememberLanguage(next); setLanguageState(next);
    try { window.dispatchEvent(new CustomEvent(LANGUAGE_EVENT, { detail: next })); } catch { /* This provider already follows. */ }
  }, t: <T,>(input: T, ...parameters: readonly (string | number)[]) => translate(language, input, ...parameters) }), [language]);
  return <Context.Provider value={value}>{children}</Context.Provider>;
}
export const useLocale = () => useContext(Context);
/**
 * APPV2: a subtree that translates with another catalog lookup (`translateWith`, built by `catalogTranslator`): the V2 surfaces use the
 * product catalog plus V2's own labels (`appv2/locale.tsx`), so those labels never reach another page. The language and its switch stay the
 * enclosing provider's. Used only by V2; every other page is unaffected.
 */
export function LocaleExtension({ translateWith, children }: { translateWith: Translator; children: ReactNode }) {
  const parent = useContext(Context);
  const value = useMemo(() => ({ ...parent, lookup: translateWith, t: <T,>(input: T, ...parameters: readonly (string | number)[]) => translateWith(parent.language, input, ...parameters) }),
    [parent, translateWith]);
  return <Context.Provider value={value}>{children}</Context.Provider>;
}
/**
 * BUILD-FLOFI-AI-ORCHESTRATION-001: a subtree in the language a person asked the chat for ("answer in English"), whatever the page around it is in: the chat's own cards. Null (nothing was asked): as the page.
 * The person's choice for the page, its cookie and its switch are not touched.
 */
export function SpokenLanguage({ language, children }: { language: Language | null; children: ReactNode }) {
  const parent = useContext(Context);
  const value = useMemo(() => language === null || language === parent.language ? parent
    : { ...parent, language, t: <T,>(input: T, ...parameters: readonly (string | number)[]) => (parent.lookup ?? translate)(language, input, ...parameters) }, [parent, language]);
  return <Context.Provider value={value}>{children}</Context.Provider>;
}
/**
 * APPV2 (owner request of 2026-12-06): an optional, shorter wording of some catalog messages for the components under this provider. A message
 * named in `replace` (by its catalog key, or on a Portuguese page by that key's Portuguese text when it arrives already translated) is shown as its replacement key,
 * translated as any other, with the same parameters. Nothing else changes: language, every other message and what each message stands for.
 * Absent (every existing page), every message reads as before.
 */
export function TextReplacements({ replace, children }: { replace: Readonly<Record<string, string>>; children: ReactNode }) {
  const parent = useContext(Context);
  const lookup = useMemo(() => new Map(Object.entries(replace).flatMap(([key, value]) =>
    // A message already in Portuguese is matched only on a Portuguese page: an answer given in that language on an English page stays as it is.
    [[key, value], ...parent.language === 'PT' ? [[translate('PT', key), value]] : []] as [string, string][])), [replace, parent.language]);
  const value = useMemo(() => ({ ...parent, t: <T,>(input: T, ...parameters: readonly (string | number)[]) => {
    const replaced = typeof input === 'string' ? lookup.get(input.trim()) : undefined;
    return parent.t((replaced ?? input) as T, ...parameters);
  } }), [parent, lookup]);
  return <Context.Provider value={value}>{children}</Context.Provider>;
}
