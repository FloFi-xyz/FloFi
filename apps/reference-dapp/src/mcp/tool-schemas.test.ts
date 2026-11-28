// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest';
import { compileSchema } from '../engine/strategy-spec';
import { TOOL_INPUT_SCHEMAS } from './tools';

/**
 * BUILD-FLOFI-PERFORMANCE-001 (flofi-mcp review): tool input validators compile on the tool's first call, so building the MCP server no longer
 * proves every input schema compiles. This does: each one compiles under the facade's strict Ajv and refuses a missing argument object.
 */
describe('MCP tool input schemas', () => {
  it('lists the input schemas of both network scopes and the approval tools', () => { expect(TOOL_INPUT_SCHEMAS.length).toBeGreaterThan(30); });
  it.each(TOOL_INPUT_SCHEMAS.map((schema, index) => [index, schema] as const))('compiles input schema %i strictly and refuses undefined', (_, schema) => {
    const published = JSON.stringify(schema), validator = compileSchema(schema);
    expect(validator.check(undefined)).toBe(false);
    expect(validator.issues(undefined).length).toBeGreaterThan(0);
    // Compiling leaves the schema `tools/list` publishes byte-identical.
    expect(JSON.stringify(schema)).toBe(published);
  });
});
