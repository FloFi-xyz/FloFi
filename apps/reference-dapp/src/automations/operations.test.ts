// SPDX-License-Identifier: AGPL-3.0-only
/** The closed operation contract (`operations.ts`): `replace` takes exactly a rule id, a version and `{ schedule: { frequency, weekday, time } }`. */
import { describe, expect, it, vi } from 'vitest';
import { AUTOMATION_OPERATIONS, IDEMPOTENT_OPERATIONS, isAutomationOperation, runAutomationOperation, type AutomationService } from './operations';
import type { Owner } from './store';

const OWNER: Owner = { namespace: 'eip155', address: '0x' + 'a1'.repeat(20) };
const RULE = 'aut_aaaaaaaaaaaaaaaaaaaaaaaaaa';
const service = () => {
  const replace = vi.fn(async () => ({ created: {}, archived: {} }));
  return { replace, service: { replace } as unknown as AutomationService };
};

describe('automation operations: replace', () => {
  it('is a closed, idempotency-keyed operation', () => {
    expect(AUTOMATION_OPERATIONS).toContain('replace');
    expect(isAutomationOperation('replace')).toBe(true);
    expect(isAutomationOperation('update')).toBe(false);
    expect([...IDEMPOTENT_OPERATIONS].sort()).toEqual(['create', 'replace', 'reuse']);
  });

  it('passes exactly the verified owner, the id, the version and the schedule patch', async () => {
    const s = service();
    await runAutomationOperation(s.service, OWNER, 'replace', [RULE, 3, { schedule: { frequency: 'WEEKLY', weekday: 5, time: '09:30' } }]);
    await runAutomationOperation(s.service, OWNER, 'replace', [RULE, 1, { schedule: { time: '07:00', weekday: null, frequency: 'DAILY' } }]);
    expect(s.replace.mock.calls).toEqual([[OWNER, RULE, 3, { schedule: { frequency: 'WEEKLY', weekday: 5, time: '09:30' } }],
      [OWNER, RULE, 1, { schedule: { frequency: 'DAILY', weekday: null, time: '07:00' } }]]);
  });

  it.each<[string, readonly unknown[]]>([
    ['no patch', [RULE, 1]],
    ['an extra argument', [RULE, 1, { schedule: { frequency: 'DAILY', weekday: null, time: '07:00' } }, 'x']],
    ['a long id', ['a'.repeat(65), 1, { schedule: { frequency: 'DAILY', weekday: null, time: '07:00' } }]],
    ['version 0', [RULE, 0, { schedule: { frequency: 'DAILY', weekday: null, time: '07:00' } }]],
    ['a string version', [RULE, '1', { schedule: { frequency: 'DAILY', weekday: null, time: '07:00' } }]],
    ['a null patch', [RULE, 1, null]],
    ['a patch with another field', [RULE, 1, { schedule: { frequency: 'DAILY', weekday: null, time: '07:00' }, limits: {} }]],
    ['a patch without schedule', [RULE, 1, {}]],
    ['a schedule with a time zone', [RULE, 1, { schedule: { frequency: 'DAILY', weekday: null, time: '07:00', timezone: 'UTC' } }]],
    ['a schedule without weekday', [RULE, 1, { schedule: { frequency: 'DAILY', time: '07:00' } }]],
    ['a monthly frequency', [RULE, 1, { schedule: { frequency: 'MONTHLY', weekday: null, time: '07:00' } }]],
    ['weekday 0', [RULE, 1, { schedule: { frequency: 'WEEKLY', weekday: 0, time: '07:00' } }]],
    ['weekday 8', [RULE, 1, { schedule: { frequency: 'WEEKLY', weekday: 8, time: '07:00' } }]],
    ['a fractional weekday', [RULE, 1, { schedule: { frequency: 'WEEKLY', weekday: 1.5, time: '07:00' } }]],
    ['an unpadded time', [RULE, 1, { schedule: { frequency: 'DAILY', weekday: null, time: '7:00' } }]],
    ['24:00', [RULE, 1, { schedule: { frequency: 'DAILY', weekday: null, time: '24:00' } }]],
    ['an array schedule', [RULE, 1, { schedule: ['DAILY', null, '07:00'] }]],
  ])('refuses %s with AUTOMATION_INPUT_INVALID before the service sees it', async (_, args) => {
    const s = service();
    await expect(runAutomationOperation(s.service, OWNER, 'replace', args)).rejects.toThrow('AUTOMATION_INPUT_INVALID');
    expect(s.replace).not.toHaveBeenCalled();
  });
});

describe('automation operations: preview', () => {
  it('takes exactly one input, creates nothing and is not idempotency-keyed', async () => {
    const preview = vi.fn(async () => ({})), create = vi.fn(), reading = { preview, create } as unknown as AutomationService;
    expect(isAutomationOperation('preview')).toBe(true);
    expect(IDEMPOTENT_OPERATIONS.has('preview')).toBe(false);
    await runAutomationOperation(reading, OWNER, 'preview', [{ version: 1 }], 'acc');
    expect(preview.mock.calls).toEqual([[OWNER, { version: 1 }, 'acc']]);
    for (const args of [[], [{}, 'x']]) await expect(runAutomationOperation(reading, OWNER, 'preview', args)).rejects.toThrow('AUTOMATION_INPUT_INVALID');
    expect(create).not.toHaveBeenCalled();
  });
});

describe('automation operations: guardianPrepare', () => {
  const mark = '1a2b3c4d', OCC = 'occ_aaaaaaaaaaaaaaaaaaaaaaaaaa', position = { from: 'POSITION', network: 'base', protocol: 'Aave V3', positionId: 'eip155:8453:Aave V3', asset: null, recipe: { kind: 'WITHDRAW' } };
  const run = async (...args: unknown[]) => { const guardianPrepare = vi.fn<(...asked: unknown[]) => Promise<object>>(async () => ({})); await runAutomationOperation({ guardianPrepare } as unknown as AutomationService, OWNER, 'guardianPrepare', args, 'acc'); return guardianPrepare.mock.calls; };
  it('can be repeated without a key, and passes on exactly what it checked, for the verified owner alone', async () => {
    expect(isAutomationOperation('guardianPrepare')).toBe(true);
    expect(IDEMPOTENT_OPERATIONS.has('guardianPrepare')).toBe(false);
    for (const request of [{ from: 'OCCURRENCE', occurrenceId: OCC, target: null }, { from: 'OCCURRENCE', occurrenceId: OCC, target: mark }, { from: 'RULE', ruleId: RULE, target: mark }, position,
      { from: 'RULE', ruleId: RULE, target: mark, choice: { asset: 'base:native', market: null } }, { from: 'RULE', ruleId: RULE, target: mark, choice: { asset: null, market: 'solana-lending:jupiter-earn-usdc' } }]) expect(await run(request)).toEqual([[OWNER, request, 'acc']]);
    // A deposit is named with its asset, and a recipe is what its own reader makes of it.
    expect(await run({ ...position, asset: 'base:0x833589fcd6edb6e08f4c7c32d4f71b54bda02913', recipe: { kind: 'REPAY', target: { value: '01.80', metric: 'LTV' } } }).catch((e: Error) => e.message)).toBe('AUTOMATION_INPUT_INVALID');
  });
  it('takes one request and nothing beside it', async () => {
    for (const args of [[], [position, null], [undefined], [[position]], [{ ...position, from: 'position' }], [{ ...position, note: 'x' }], [{ from: 'RULE', ruleId: 'a'.repeat(65), target: mark }], [{ from: 'RULE', ruleId: RULE, target: null }], [{ from: 'RULE', ruleId: RULE, target: mark.toUpperCase() }]])
      await expect(run(...args), JSON.stringify(args)).rejects.toThrow('AUTOMATION_INPUT_INVALID');
  });
});
