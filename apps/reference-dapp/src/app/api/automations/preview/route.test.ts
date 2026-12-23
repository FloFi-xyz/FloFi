// SPDX-License-Identifier: AGPL-3.0-only
/** BUILD-FLOFI-DEFI-INTELLIGENCE-001 (C05): a condition read before it is saved goes through the same owner boundary as every other automation operation. */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const operation = vi.hoisted(() => vi.fn());
vi.mock('../../../../server/automation-operation', () => ({ automationOperation: operation }));
const { POST } = await import('./route');
const EVM = '0x' + 'A'.repeat(40), SOLANA = 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263';
const post = (body: unknown = { input: { version: 1 } }, headers: Record<string, string> = {}) => POST(new Request('https://flofi.test/api/automations/preview', { method: 'POST', body: typeof body === 'string' ? body : JSON.stringify(body),
  headers: { 'sec-fetch-site': 'same-origin', 'content-type': 'application/json', 'x-flofi-account': EVM, ...headers } }));
beforeEach(() => { operation.mockReset().mockResolvedValue({ ok: true, value: { report: null } }); });

describe('POST /api/automations/preview', () => {
  it('asks the engine’s preview for the wallet named (the boundary verifies it), and keeps the answer in this browser', async () => {
    const response = await post(); expect(response.status).toBe(200); expect(response.headers.get('cache-control')).toBe('private, no-store');
    expect(operation).toHaveBeenCalledExactlyOnceWith('preview', [{ version: 1 }], { namespace: 'eip155', address: EVM.toLowerCase() }); expect(await response.json()).toEqual({ ok: true, value: { report: null } });
    await post(undefined, { 'x-flofi-account': SOLANA }); expect(operation).toHaveBeenLastCalledWith('preview', [{ version: 1 }], { namespace: 'solana', address: SOLANA });
  });
  it('passes on a refusal as its closed code, and says nothing of a failure', async () => {
    operation.mockResolvedValueOnce({ ok: false, code: 'WALLET_SESSION_REQUIRED' }); expect(await (await post()).json()).toEqual({ ok: false, code: 'WALLET_SESSION_REQUIRED' });
    operation.mockRejectedValueOnce(new Error('postgres://secret')); const failed = await post(); expect(failed.status).toBe(500); expect(await failed.json()).toEqual({ ok: false, code: 'AUTOMATION_UNAVAILABLE' });
  });
  it.each([['another site', undefined, { 'sec-fetch-site': 'cross-site' }, 403], ['a sibling origin', undefined, { 'sec-fetch-site': 'same-site' }, 403], ['a form post', undefined, { 'content-type': 'text/plain' }, 400],
    ['no wallet', undefined, { 'x-flofi-account': 'nobody' }, 400], ['not JSON', '{', {}, 400], ['another field', { input: {}, owner: EVM }, {}, 400], ['a list', [], {}, 400], ['nothing', 'null', {}, 400], ['too much', { input: 'x'.repeat(17_000) }, {}, 400]] as const)(
    'refuses %s before anything is read', async (_name, body, headers, status) => {
      const response = await post(body, headers as Record<string, string>); expect(response.status).toBe(status); expect(operation).not.toHaveBeenCalled();
    });
});
