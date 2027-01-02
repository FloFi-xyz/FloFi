// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest';
import { AUTOMATION_INSTRUCTION, AUTOMATION_TOOLS, automationToolCall, isAutomationTool } from './copilot-automation-tools';

type Schema = { readonly type?: string; readonly properties?: Record<string, Schema>; readonly items?: Schema; readonly required?: readonly string[]; readonly enum?: readonly string[]; readonly additionalProperties?: boolean; readonly anyOf?: unknown; readonly $ref?: unknown };
const every = (schema: Schema): readonly Schema[] => [schema, ...Object.values(schema.properties ?? {}).flatMap(every), ...schema.items ? every(schema.items) : []];
const NOW = Date.parse('2026-12-23T12:00:00Z');
describe('the automation tools of the agent', () => {
  it('are three, small, closed and described with what every provider takes', () => {
    expect(AUTOMATION_TOOLS.map(tool => tool.name)).toEqual(['propose_automations', 'change_automation', 'manage_automations']); expect(JSON.stringify(AUTOMATION_TOOLS).length).toBeLessThan(13_800);
    for (const tool of AUTOMATION_TOOLS) { expect(tool).toMatchObject({ type: 'function', strict: false }); expect(String(tool.name)).toMatch(/^[a-z_]{1,64}$/);
      for (const schema of every(tool.parameters as Schema)) { expect(schema.anyOf ?? schema.$ref).toBeUndefined(); expect(['object', 'array', 'string', 'boolean']).toContain(schema.type); if (schema.properties) { expect(schema.additionalProperties).toBe(false); for (const key of schema.required ?? []) expect(Object.hasOwn(schema.properties, key)).toBe(true); } } }
    // KAN-114: one set of fields for a trade and a deposit, and each says so.
    const { trade } = (AUTOMATION_TOOLS[0]!.parameters as Schema).properties!.rules!.items!.properties!; expect((trade!.properties!.asset as { description?: string }).description).toMatch(/^Bought, sold or deposited: symbol or address\./);
    expect(isAutomationTool('propose_automations')).toBe(true); expect(isAutomationTool('propose_automation')).toBe(false); expect(AUTOMATION_INSTRUCTION).not.toMatch(/\n/);
  });
  it('a call is read as one closed request, with everything it left out as "not said"', () => {
    expect(automationToolCall('manage_automations', '{"op":"PAUSE","target":{"asset":"ETH"}}', NOW)).toEqual({ ok: true, call: { op: 'PAUSE', target: { place: null, name: null, asset: 'ETH', kind: null, state: null, all: false } } }); expect(automationToolCall('manage_automations', '{"op":"PENDING"}', NOW)).toMatchObject({ ok: true, call: { op: 'PENDING' } });
    expect(automationToolCall('manage_automations', '{"op":"PERFORMANCE","target":{"all":true}}', NOW)).toMatchObject({ ok: true, call: { op: 'PERFORMANCE', target: { all: true } } });
    expect(automationToolCall('change_automation', '{"target":{"place":"2"},"changes":[{"type":"VALUE","op":"INCREASE","value":"100","unit":"USD"}]}', NOW)).toMatchObject({ ok: true, call: { op: 'CHANGE', target: { place: 2 }, changes: [{ type: 'VALUE', about: null, op: 'INCREASE', value: '100', unit: 'USD', side: null }] } });
    expect(automationToolCall('propose_automations', '{"rules":[{"kind":"PRICE_REPORT","schedule":{"frequency":"DAILY","time":"08:00"},"report":[{"asset":"ETH"}]}]}', NOW)).toMatchObject({ ok: true, call: { op: 'PROPOSE', replaces: false, rules: [{ kind: 'PRICE_REPORT' }] } });
  });
  it('a tool never does another\'s work, and what is wrong is said where it is', () => {
    expect(automationToolCall('manage_guardians', '{}', NOW)).toBeNull(); expect(automationToolCall('manage_automations', '{"op":"CHANGE","changes":[{"type":"RENAME","name":"x"}]}', NOW)).toMatchObject({ ok: false, code: 'NOT_THIS_TOOL' }); expect(automationToolCall('manage_automations', 'x', NOW)).toMatchObject({ ok: false, code: 'ARGUMENTS_INVALID', detail: 'not valid JSON' }); expect(automationToolCall('manage_automations', '[]', NOW)).toMatchObject({ ok: false });
    expect(automationToolCall('manage_automations', '{"op":"PAUSE","target":{"ruleId":"aut_x"}}', NOW)).toMatchObject({ ok: false, field: 'target.ruleId' }); expect(automationToolCall('change_automation', '{"changes":[{"type":"AMOUNT","op":"INCREASE"}]}', NOW)).toMatchObject({ ok: false, code: 'VALUE_MISSING', field: 'changes[0].value', detail: expect.stringContaining('Ask them') });
  });
});
