// SPDX-License-Identifier: AGPL-3.0-only
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { portuguese } from './pt';
import { portugueseGuardianAuthoring } from './pt-guardian-authoring';
import { translate } from './translate';

const source = readFileSync(new URL('../domain/guardian-question.ts', import.meta.url), 'utf8');
/** Every sentence and label the source hands to the catalog, directly or from one of its tables of texts. */
const said = [...new Set([...[...source.matchAll(/\bt\('((?:[^'\\]|\\.)*)'/g), ...source.matchAll(/\bt\([^()']*(?:\([^()]*\))?[^()']*\?\s*'((?:[^'\\]|\\.)*)'\s*:\s*'((?:[^'\\]|\\.)*)'/g), ...source.matchAll(/(?:[A-Z_]+|\?|:)[:?]?\s'([A-Z{][^']*[.?]|\{0\}[^']*)'/g)].flatMap(match => match.slice(1).filter((text): text is string => Boolean(text)))])];
describe('the questions about a Guardian in Portuguese', () => {
  it('every sentence and label has its Portuguese, and no key is left without a use', () => {
    expect(said.length).toBeGreaterThan(40);
    for (const key of said) expect(Object.hasOwn(portuguese, key), key).toBe(true);
    for (const key of Object.keys(portugueseGuardianAuthoring)) expect(source.includes(`'${key}'`), key).toBe(true);
  });
  it('keeps every parameter, and no text is left in English', () => {
    const holes = (text: string) => [...new Set(text.match(/\{\d\}/g) ?? [])].sort().join();
    for (const [key, value] of Object.entries(portugueseGuardianAuthoring)) { expect(holes(value), key).toBe(holes(key)); expect(value, key).not.toBe(key); expect(`${key}${value}`, key).not.toMatch(/—|[!]/); expect(portuguese[key], key).toBe(value); }
  });
  it('a question reads whole', () => { expect(translate('PT', 'Up or down by {0}?', '20%')).toBe('Subir ou cair 20%?'); expect(translate('PT', 'Which number for {0}?', 'LTV')).toBe('Qual número para LTV?'); });
});
