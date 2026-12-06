// SPDX-License-Identifier: AGPL-3.0-only
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { portuguese } from '../i18n/pt';
import { portugueseAppV2 } from '../i18n/pt-appv2';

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

describe('APPV2 locale contract', () => {
  it('has a Portuguese entry for every message of the V2 presentation', () => {
    const found = messages();
    expect(found.length).toBeGreaterThan(8);
    expect(found.filter(([key]) => !Object.hasOwn(portuguese, key)).map(([key, file]) => `${file}: ${key}`)).toEqual([]);
  });
  it('adds new keys only: no V2 entry stands where another catalog already translates the same message differently', () => {
    for (const [key, value] of Object.entries(portugueseAppV2)) expect(portuguese[key], key).toBe(value);
  });
});
