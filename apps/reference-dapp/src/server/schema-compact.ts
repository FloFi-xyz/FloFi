// SPDX-License-Identifier: AGPL-3.0-only
/** V2-QA-003: JSON Schema compaction shared by the OpenAI request (`copilot-service.ts`) and the Anthropic adapter (`copilot-providers.ts`). */
const record = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
/**
 * A schema with every repeated subtree of at least `minBytes` moved into `$defs` (largest first): the same constraints, a fraction of the tokens.
 * Used for Anthropic's PROMPTED output contract and (V2-QA-003) OpenAI's strict output schema, which supports `$defs`/`$ref`. Idempotent: a schema
 * that already has `$defs` is returned as it is (its names are never reused). The V2 contract repeats its action shapes and descriptions many
 * times (67 KB → 28 KB).
 */
export function compactSchema(schema: unknown, minBytes = 240): Record<string, unknown> {
  if (record(schema) && record(schema.$defs)) return schema;
  const defs: Record<string, unknown> = {};
  let root: unknown = schema;
  for (let round = 0; round < 64; round += 1) {
    const counts = new Map<string, { node: unknown; count: number }>();
    const visit = (node: unknown, top: boolean): void => {
      if (Array.isArray(node)) { node.forEach(child => visit(child, false)); return; }
      if (!record(node)) return;
      if (!top && typeof node.$ref !== 'string') {
        const key = JSON.stringify(node);
        if (key.length >= minBytes) { const seen = counts.get(key); counts.set(key, { node, count: (seen?.count ?? 0) + 1 }); }
      }
      for (const [key, value] of Object.entries(node)) {
        if (key === 'properties' && record(value)) Object.values(value).forEach(child => visit(child, false));
        else if (key !== 'enum' && typeof value === 'object') visit(value, false);
      }
    };
    visit(root, true);
    Object.values(defs).forEach(def => visit(def, true));
    const best = [...counts.entries()].filter(([, seen]) => seen.count > 1).sort(([a], [b]) => b.length - a.length)[0];
    if (!best) break;
    const [key] = best, name = `d${Object.keys(defs).length + 1}`, ref = { $ref: `#/$defs/${name}` };
    const replace = (node: unknown): unknown => {
      if (Array.isArray(node)) return node.map(replace);
      if (!record(node)) return node;
      if (JSON.stringify(node) === key) return ref;
      return Object.fromEntries(Object.entries(node).map(([k, v]) => [k, k === 'enum' ? v : replace(v)]));
    };
    const definition = JSON.parse(key) as unknown;
    root = replace(root);
    for (const [existing, value] of Object.entries(defs)) defs[existing] = replace(value);
    defs[name] = definition;
  }
  return { ...(root as Record<string, unknown>), ...Object.keys(defs).length ? { $defs: defs } : {} };
}
