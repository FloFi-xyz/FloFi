// SPDX-License-Identifier: AGPL-3.0-only
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { portuguese } from './pt';
import { portugueseConditionAuthoring } from './pt-condition-authoring';
import { translate } from './translate';

const SOURCES = ['../domain/condition-authoring.ts', '../domain/condition-edit.ts', '../domain/condition-chat.ts'];
const source = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');
/** Every sentence a source hands to the catalog, directly or from one of its tables of texts. */
const sentences = (text: string) => [...text.matchAll(/(?:\bt\(|translate\([\w.]+, |\?\s|:\s)'((?:[^'\\]|\\.)*)'/g)].map(match => match[1]!.replace(/\\'/g, "'")).filter(said => /^[A-Zwo{““a-z].* .*[.:?”)]$|\{\d\}/.test(said) && said.length > 20);
describe('conditions in Portuguese', () => {
  it.each(SOURCES)('every sentence of %s has its Portuguese', path => {
    const said = sentences(source(path)); expect(said.length).toBeGreaterThan(3);
    for (const key of said) expect(Object.hasOwn(portuguese, key), key).toBe(true);
  });
  it('keeps every parameter, and no text is left in English', () => {
    const holes = (text: string) => [...new Set(text.match(/\{\d\}/g) ?? [])].sort().join();
    for (const [key, value] of Object.entries(portugueseConditionAuthoring)) { expect(holes(value), key).toBe(holes(key)); expect(value, key).not.toBe(key); expect(`${key}${value}`, key).not.toMatch(/—/); }
  });
  it('a question reads whole', () => expect(translate('PT', 'which {0} market of {1} on {2} you mean', 'USDC', 'Aave V3', 'Base')).toBe('qual mercado de USDC da Aave V3 na Base'));
});
