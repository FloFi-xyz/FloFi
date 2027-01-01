// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-DEVELOPER-001: the committed OpenAPI document (`docs/developer/openapi.json`) is exactly what the server's own schemas generate,
 * describes exactly the routes the server serves (and their scopes), and every reference in it resolves. Regenerate after a contract
 * change with `UPDATE_DEVELOPER_OPENAPI=1 pnpm exec vitest run apps/reference-dapp/src/developer/openapi.test.ts`.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { DOCS } from '../components/site/docs-content';
import { DEVELOPER_ENDPOINTS } from '../components/site/site-copy';
import { DEVELOPER_ROUTE_TABLE } from './http.ts';
import { developerOpenApi } from './openapi.ts';
import { AVALANCHE_REGISTERED } from '@defi-workflow-engine/workflow-contracts';

const file = resolve(dirname(fileURLToPath(import.meta.url)), '../../../../docs/developer/openapi.json');
const distributed = resolve(dirname(fileURLToPath(import.meta.url)), '../../public/docs/api-reference.json');
const generated = JSON.stringify(developerOpenApi(), null, 2) + '\n';
if (process.env.UPDATE_DEVELOPER_OPENAPI === '1') for (const path of [file, distributed]) writeFileSync(path, generated);
/**
 * The documents state the default build. Where the build registers Avalanche its schemas also name it, and nothing else may differ: the network's own entries and its one sentence are taken out, and the
 * rest is compared byte for byte. The pull request that makes the network part of the product regenerates both files.
 */
const ARRIVES_ONLY = / avalanche = Avalanche C-Chain: .*?no bridge starts there\./g;
const ofTheNetwork = (value: unknown) => value === 'avalanche' || (value as { const?: unknown } | null)?.const === 'avalanche';
const withoutAvalanche = (value: unknown): unknown => Array.isArray(value) ? value.filter(item => !ofTheNetwork(item)).map(withoutAvalanche) : value && typeof value === 'object'
  ? Object.fromEntries(Object.entries(value).map(([key, item]) => [key, withoutAvalanche(item)])) : typeof value === 'string' ? value.replace(ARRIVES_ONLY, '') : value;
const published = AVALANCHE_REGISTERED ? JSON.stringify(withoutAvalanche(JSON.parse(generated)), null, 2) + '\n' : generated;
type Doc = { paths: Record<string, Record<string, { security?: unknown; parameters?: { name: string }[] }>>; components: { schemas: Record<string, unknown> } };

describe('BUILD-DEVELOPER-001 OpenAPI document', () => {
  it('is committed exactly as generated from the server schemas', () => {
    expect(generated.includes('avalanche')).toBe(AVALANCHE_REGISTERED); expect(published).not.toMatch(/avalanche/i);
    expect(readFileSync(file, 'utf8')).toBe(published);
    expect(readFileSync(distributed, 'utf8')).toBe(published);
  });
  it('keeps the public page and both localized endpoint tables aligned with the route table', () => {
    const served = DEVELOPER_ROUTE_TABLE.map(r => `${r.method} ${r.template}`).sort();
    for (const [method, path] of DEVELOPER_ENDPOINTS) expect(served).toContain(`${method} ${path}`);
    for (const language of ['EN', 'PT'] as const) {
      const api = DOCS[language].pages.find(page => page.slug === 'developer-api')!;
      const endpoints = api.sections.find(section => section.id === 'endpoints')?.blocks.find(block => block.kind === 'table');
      expect(endpoints?.rows.map(([method, path]) => `${method?.[0]} ${path?.[0]}`).sort()).toEqual(served);
    }
  });
  it('describes exactly the served routes', () => {
    const doc = developerOpenApi() as Doc;
    const documented = Object.entries(doc.paths).flatMap(([path, ops]) => Object.keys(ops).map(method => `${method.toUpperCase()} ${path.replace('{id}', '{id}')}`))
      .filter(route => route !== 'GET /internal/dispatch').sort();
    expect(documented).toEqual(DEVELOPER_ROUTE_TABLE.map(r => `${r.method} ${r.template}`).sort());
    expect(DEVELOPER_ROUTE_TABLE).toHaveLength(11);
    // Creating POSTs document their Idempotency-Key; nothing else does.
    for (const [path, ops] of Object.entries(doc.paths)) for (const [method, op] of Object.entries(ops))
      expect((op.parameters ?? []).some(p => p.name === 'Idempotency-Key'), `${method} ${path}`).toBe(['/strategies', '/approvals', '/webhook-endpoints'].includes(path));
  });
  it('resolves every reference and carries no secret-shaped example', () => {
    const doc = developerOpenApi() as Doc, refs: string[] = [];
    const walk = (value: unknown) => { if (Array.isArray(value)) value.forEach(walk); else if (value && typeof value === 'object') for (const [k, v] of Object.entries(value)) { if (k === '$ref') refs.push(String(v)); walk(v); } };
    walk(doc);
    expect(refs.length).toBeGreaterThan(20);
    for (const ref of refs) expect(doc.components.schemas[ref.replace('#/components/schemas/', '')], ref).toBeDefined();
    expect(generated).not.toMatch(/flofi_sk_test_[A-Za-z0-9_-]{43}|whsec_[A-Za-z0-9+/]{20}|flofi_dhs_[A-Za-z0-9_-]{43}/);
  });
});
