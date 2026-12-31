// SPDX-License-Identifier: AGPL-3.0-only
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { portuguese } from '../i18n/pt';
import { portugueseAppV2 } from '../i18n/pt-appv2';
import { translate } from '../i18n/translate';
import { appV2Catalog, translateV2 } from './locale';

/**
 * APPV2 (owner decision 5): the locale contract of `i18n/catalog.test.ts`, for the V2 presentation's own folder (that test scans the existing
 * folders only). Every literal message V2 hands to `tr(...)`, and every label of its navigation table, has a Portuguese entry.
 */
const root = fileURLToPath(new URL('./', import.meta.url));
function messages() {
  const keys = new Map<string, string>();
  for (const file of readdirSync(root) as string[]) {
    if (!/\.tsx?$/.test(file) || /\.test\.tsx?$/.test(file)) continue;
    const src = ts.createSourceFile(file, readFileSync(join(root, file), 'utf8'), ts.ScriptTarget.Latest, true, file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
    const literal = (node: ts.Node) => {
      if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) { if (node.text.trim()) keys.set(node.text.trim(), file); }
      else if (ts.isConditionalExpression(node)) { literal(node.whenTrue); literal(node.whenFalse); }
      else if (ts.isParenthesizedExpression(node)) literal(node.expression);
    };
    const scan = (node: ts.Node) => {
      if (ts.isCallExpression(node) && /^(tr|t)$/.test(node.expression.getText(src)) && node.arguments[0]) literal(node.arguments[0]);
      // `label: '…'` in the navigation table is translated where the row is drawn (`tr(item.label)`).
      if (ts.isPropertyAssignment(node) && node.name.getText(src) === 'label') literal(node.initializer);
      ts.forEachChild(node, scan);
    };
    scan(src);
  }
  return [...keys];
}

/**
 * Final review (FRONTEND-UX-9): V2's label tables that reach `tr(...)` through a variable (`tr(TAB_LABEL[tab])`, `tr(NAMES[action])`, …). Their
 * string values must have a Portuguese entry too. A value without one is listed in KNOWN_UNTRANSLATED: it renders in English in Portuguese
 * today, and adding its Portuguese is a visible text change left for the owner (reported, not made).
 */
const TABLES: Readonly<Record<string, readonly string[]>> = { 'settings.tsx': ['TAB_LABEL'], 'editor.tsx': ['MENU', 'NAMES', 'PHASE_PILL'],
  'portfolio.tsx': ['RANGE'], 'agents.tsx': ['DESCRIPTION'], 'guardian-form.tsx': ['COMPARISON', 'RANGES', 'MODE', 'RECIPE'] };
const TONES: ReadonlySet<string> = new Set(['success', 'attention', 'neutral', 'danger', 'info', 'progress', 'warning']);
function tableValues() {
  const values: [string, string][] = [];
  for (const [file, names] of Object.entries(TABLES)) {
    const src = ts.createSourceFile(file, readFileSync(join(root, file), 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    const collect = (node: ts.Node) => {
      // The Add-step menu's `rows` hold action identifiers (shown through NAMES), not labels.
      if (ts.isPropertyAssignment(node) && node.name.getText(src) === 'rows') return;
      if (ts.isPropertyAssignment(node) && (ts.isStringLiteral(node.initializer) || ts.isNoSubstitutionTemplateLiteral(node.initializer))) values.push([node.initializer.text.trim(), `${file}`]);
      if (ts.isArrayLiteralExpression(node)) for (const element of node.elements)
        if ((ts.isStringLiteral(element) || ts.isNoSubstitutionTemplateLiteral(element)) && !TONES.has(element.text)) values.push([element.text.trim(), file]);
      ts.forEachChild(node, collect);
    };
    const visit = (node: ts.Node) => {
      if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && names.includes(node.name.text) && node.initializer) collect(node.initializer);
      ts.forEachChild(node, visit);
    };
    visit(src);
  }
  return values.filter(([value]) => value.length > 0);
}
/** Reported to the owner (final review, 2026-12-06): English in Portuguese today; adding Portuguese is a visible text change. */
const KNOWN_UNTRANSLATED: ReadonlySet<string> = new Set([]);

describe('APPV2 locale contract', () => {
  it('has a Portuguese entry for every value of the V2 label tables translated through a variable, or names it as a known gap', () => {
    const values = tableValues();
    expect(values.length).toBeGreaterThan(20);
    expect(values.filter(([value]) => !Object.hasOwn(appV2Catalog, value) && !KNOWN_UNTRANSLATED.has(value)).map(([value, file]) => `${file}: ${value}`)).toEqual([]);
    // The asset picker's fixed-network mark names its network through a template (`tr(\`${plain} network\`)`).
    for (const network of ['Base', 'Solana', 'Arbitrum', 'Ethereum', 'Robinhood Chain']) expect(translateV2('PT', `${network} network`), network).not.toBe(`${network} network`);
  });
  it('has a Portuguese entry for every message of the V2 presentation', () => {
    const found = messages();
    expect(found.length).toBeGreaterThan(8);
    expect(found.filter(([key]) => !Object.hasOwn(appV2Catalog, key)).map(([key, file]) => `${file}: ${key}`)).toEqual([]);
  });
  it('adds new keys only: within V2, every existing translation of the same message still wins', () => {
    for (const [key, value] of Object.entries(portugueseAppV2)) expect(appV2Catalog[key], key).toBe(Object.hasOwn(portuguese, key) ? portuguese[key] : value);
  });
  it('keeps every value of a message in both languages', () => {
    const slots = (text: string) => [...new Set(text.match(/\{\d+\}/g))].sort();
    for (const [key, value] of Object.entries(portugueseAppV2)) expect(slots(value), key).toEqual(slots(key));
  });
  it('keeps V2 labels and templates out of every other page: the product catalog holds none of them (final review)', () => {
    const own = Object.keys(portugueseAppV2).filter(key => portuguese[key] !== portugueseAppV2[key]);
    expect(own.length).toBeGreaterThan(100);
    for (const key of own) expect(Object.hasOwn(portuguese, key), key).toBe(false);
    // /connections' loading line reads as before V2 outside it, and in Portuguese inside V2 (Agents shows the same line).
    const checking = 'Checking your assistant connection…';
    expect(translate('PT', checking)).toBe(checking);
    expect(translateV2('PT', checking)).toBe(portugueseAppV2[checking]);
    // A V2 template ('{0} networks') never rewrites another page's message: outside V2 the product's own entries and templates apply as before.
    expect(translateV2('PT', '3 networks')).toBe('3 redes');
    expect(translate('PT', '3 networks')).not.toBe('3 redes');
  });
});
