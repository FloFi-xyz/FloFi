// SPDX-License-Identifier: AGPL-3.0-only
// BUILD-FLOFI-AI-ORCHESTRATION-001: the account tools a model is offered: small, closed, and with nothing of the person's in them.
import { describe, expect, it } from 'vitest';
import { ACCOUNT_PAGES, ACCOUNT_TOOL_NAMES, isAccountTool, readAccountCall, type AccountToolName } from '../domain/account-actions';
import { ACCOUNT_INSTRUCTION, ACCOUNT_TOOLS } from './copilot-account-tools';

type Tool = { readonly name: AccountToolName; readonly strict: boolean; readonly description: string; readonly parameters: { readonly required: readonly string[]; readonly additionalProperties: boolean; readonly properties: Readonly<Record<string, { readonly type: string; readonly enum?: readonly string[] }>> } };
const tools = ACCOUNT_TOOLS as readonly Tool[];
describe('the account tools', () => {
  it('are few and small, and have names every provider takes', () => {
    expect(tools.map(tool => tool.name)).toEqual([...ACCOUNT_TOOL_NAMES]);
    for (const { name, strict, parameters } of tools) { expect(name).toMatch(/^[a-z_]{1,64}$/); expect(strict).toBe(false); expect(parameters.additionalProperties).toBe(false); expect(isAccountTool(name)).toBe(true); for (const field of parameters.required) expect(parameters.properties).toHaveProperty(field); }
    expect(Buffer.byteLength(JSON.stringify(ACCOUNT_TOOLS))).toBeLessThan(5_000); expect(ACCOUNT_INSTRUCTION.length).toBeLessThan(620); expect(isAccountTool('manage_guardians')).toBe(false);
  });
  it('name only operations, pages and values that the reader knows', () => {
    for (const { name, parameters } of tools) for (const [field, choices] of [['op', parameters.properties.op?.enum], ['page', parameters.properties.page?.enum]] as const) for (const choice of choices ?? []) {
      const value = { [field]: choice, ...choice === 'LANGUAGE' ? { value: 'PT' } : choice === 'THEME' ? { value: 'DARK' } : {} }; expect(readAccountCall(name, value), `${name} ${choice}`).toMatchObject({ ok: true });
    }
  });
  it('offer nothing that signs, moves funds or reveals a key: that is a page', () => {
    const operations = tools.flatMap(tool => tool.parameters.properties.op?.enum ?? []); expect(operations.join(' ')).not.toMatch(/SIGN|SEND|EXECUTE|EXPORT|DELETE_ACCOUNT|KEY/); expect(ACCOUNT_PAGES).toContain('EXPORT_KEY');
    expect(ACCOUNT_INSTRUCTION).toContain('never say it was done');
  });
});
