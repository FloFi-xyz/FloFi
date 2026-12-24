// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest';
import { GUIDED_ACTIONS, GUIDED_CHANNEL_ACTIONS } from '../domain/guided-flows';
import { toolEntry } from '../platform/tool-catalogue';
import { guidedCall, guidedInstruction, guidedTool, GUIDED_TOOL_NAME } from './copilot-guided-tools';

type Definition = { readonly name: string; readonly strict: boolean; readonly description: string; readonly parameters: { readonly additionalProperties: boolean; readonly required: readonly string[];
  readonly properties: Readonly<Record<string, { readonly enum?: readonly string[]; readonly description?: string }>> } };
const web = guidedTool('WEB') as unknown as Definition, telegram = guidedTool('TELEGRAM') as unknown as Definition;

describe('start_guided_flow: the definition a surface sends', () => {
  it('is one closed, non-strict tool; only the action is required', () => {
    for (const tool of [web, telegram]) {
      expect(tool).toMatchObject({ type: 'function', name: GUIDED_TOOL_NAME, strict: false, parameters: { type: 'object', additionalProperties: false, required: ['action'] } });
      expect(tool.name).toMatch(/^[a-z_]{1,64}$/);
      // Sent on every turn of every conversation.
      expect(Buffer.byteLength(JSON.stringify(tool), 'utf8')).toBeLessThan(5_000);
    }
    expect(web.parameters.properties.action!.enum).toEqual([...GUIDED_ACTIONS]);
    expect(toolEntry(GUIDED_TOOL_NAME)).toMatchObject({ risk: 'FINANCIAL', confirmation: 'OWNER_REVIEW', returns: 'SURFACE', privacy: 'SHOWN_BY_FLOFI', surfaces: { WEB: 'TURN', TELEGRAM: 'TURN' } });
  });
  it('offers a chat channel the Bitcoin flows alone, with no Perps field', () => {
    expect(telegram.parameters.properties.action!.enum).toEqual([...GUIDED_CHANNEL_ACTIONS]);
    for (const field of ['market', 'side', 'collateral', 'leverage', 'leverageSaid', 'portion', 'topic', 'changeBy']) { expect(telegram.parameters.properties, field).not.toHaveProperty(field); expect(web.parameters.properties, field).toHaveProperty(field); }
    expect(telegram.description).not.toMatch(/Perps/);
  });
  it('names no operation that signs or executes', () => { for (const tool of [web, telegram]) expect(JSON.stringify(tool)).not.toMatch(/"(?:EXECUTE|CONFIRM|SIGN|SUBMIT)"/); });
  it('the instruction names the tool, sends nothing of the model\'s own and says what does not exist', () => {
    for (const surface of ['WEB', 'TELEGRAM'] as const) { expect(guidedInstruction(surface)).toContain(GUIDED_TOOL_NAME); expect(guidedInstruction(surface)).toMatch(/Never pick a direction, a leverage, an amount or an address/); }
    expect(guidedInstruction('WEB')).toMatch(/no limit order, stop loss, take profit, partial close/);
    expect(guidedInstruction('TELEGRAM')).toMatch(/Jupiter Perps is in the FloFi web app only/);
  });
});

describe('a call as the model wrote it', () => {
  it('gives the checked request, from fields and values the model was sent', () => {
    const calls = [{ action: 'PERPS_OPEN', market: 'SOL', side: 'LONG', collateral: '20', amountSaid: 'vinte' }, { action: 'PERPS_CHANGE', changeBy: { field: 'LEVERAGE', op: 'MULTIPLY', value: '2' }, leverageSaid: 'o dobro' },
      { action: 'PERPS_CLOSE', portion: 'ALL', market: 'BTC' }, { action: 'BITCOIN_BUY', asset: 'USDC', network: 'BASE', share: { kind: 'ALL' }, amountSaid: 'todo', recipientRef: 'SELF' },
      { action: 'BITCOIN_CONVERT', asset: 'SOL', amount: '0.01', amountUnit: 'BTC', slippage: '100' }, { action: 'BITCOIN_STATUS', about: 'FEE' }];
    for (const value of calls) {
      for (const [field, given] of Object.entries(value)) {
        const property = web.parameters.properties[field];
        expect(property, field).toBeDefined();
        if (property!.enum) expect(property!.enum, field).toContain(given);
      }
      const read = guidedCall(JSON.stringify(value), 'WEB');
      expect(read.ok, JSON.stringify(value)).toBe(true);
      if (read.ok) expect(read.asked.action).toBe(value.action);
    }
  });
  it('answers a wrong call with a code and the field, so the model corrects it, and never throws', () => {
    for (const raw of ['', 'not json', '[]', '"PERPS_OPEN"', 'null']) expect(guidedCall(raw, 'WEB'), raw).toMatchObject({ ok: false, output: { ok: false, code: 'GUIDED_ARGUMENTS_INVALID', detail: 'arguments: expected one JSON object' } });
    expect(guidedCall('{"action":"PERPS_CLOSE","market":"SOL"}', 'WEB')).toMatchObject({ ok: false, output: { code: 'GUIDED_FIELD_REQUIRED', detail: 'arguments.portion: missing', hint: expect.stringMatching(/Nothing was started/) } });
    // "Close 10 USDC of it": the model hears that this does not exist, and tells the person.
    expect(guidedCall('{"action":"PERPS_CLOSE","portion":"ALL","collateral":"10"}', 'WEB')).toMatchObject({ ok: false, output: { code: 'GUIDED_FIELD_NOT_FOR_ACTION', detail: expect.stringMatching(/^arguments\.collateral: this action has no such field/) } });
    // A key of the model's own comes back bounded, whatever it holds.
    const unknown = guidedCall(JSON.stringify({ action: 'BITCOIN_SEND', ['x'.repeat(3_000)]: '1' }), 'WEB');
    expect(unknown).toMatchObject({ ok: false, output: { code: 'GUIDED_FIELD_UNKNOWN' } }); expect(JSON.stringify(unknown).length).toBeLessThan(300);
    expect(guidedCall('{"action":"PERPS_OPEN"}', 'TELEGRAM')).toMatchObject({ ok: false, output: { code: 'GUIDED_ACTION_NOT_HERE', detail: expect.stringMatching(/FloFi web app/) } });
  });
});
