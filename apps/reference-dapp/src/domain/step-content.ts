// SPDX-License-Identifier: AGPL-3.0-only
/**
 * JSON with every object's keys in one order: the same content gives the same text, whatever order its keys came in. A workflow restored from
 * PostgreSQL (a saved plan's jsonb column, which reorders object keys) is the same workflow all the same, so step comparisons read content
 * through this, never raw `JSON.stringify` (final review BRIDGE-3; V2-QA-014). Array order is kept: it is meaningful.
 */
export const canonicalContent = (value: unknown): string => JSON.stringify(value, (_key, item: unknown) => item && typeof item === 'object' && !Array.isArray(item)
  ? Object.fromEntries(Object.keys(item).sort().map(key => [key, (item as Record<string, unknown>)[key]])) : item);
