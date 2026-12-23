// SPDX-License-Identifier: AGPL-3.0-only
/** BUILD-FLOFI-POSITION-GUARDIAN-001: a server action is a public endpoint. Each one hands the operation its declared arguments and nothing more, so a browser can never supply the operation's own seams (who holds a wallet, where the API is). */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const operation = vi.hoisted(() => ({ createGuardian: vi.fn(), editGuardian: vi.fn(), changeGuardian: vi.fn(), guardianHistory: vi.fn(), previewGuardian: vi.fn(), prepareGuardian: vi.fn(), guardiansOf: vi.fn() }));
vi.mock('../server/guardian-operation', () => operation);
const actions = await import('./guardian-action');
beforeEach(() => { for (const fn of Object.values(operation)) fn.mockReset().mockResolvedValue({ ok: true, value: 'done' }); });

describe('Guardian server actions', () => {
  it.each([['createGuardian', 3], ['editGuardian', 2], ['changeGuardian', 2], ['guardianHistory', 1], ['previewGuardian', 2], ['prepareGuardian', 2]] as const)('%s passes its %i arguments and drops any other', async (name, count) => {
    const args = Array.from({ length: count }, (_, i) => ({ argument: i })), forged = { principals: async () => [{ namespace: 'eip155', address: '0x' + 'f'.repeat(40) }], env: { API_BASE_URL: 'https://elsewhere.example' } };
    const call = actions[name] as unknown as (...values: unknown[]) => Promise<unknown>;
    expect(await call(...args, forged)).toEqual({ ok: true, value: 'done' });
    expect(operation[name].mock.calls).toEqual([args]);
  });
  it('offers no action that reads the list: it has its own route, which waits behind nothing', () => {
    expect(Object.keys(actions).sort()).toEqual(['changeGuardian', 'createGuardian', 'editGuardian', 'guardianHistory', 'prepareGuardian', 'previewGuardian']);
  });
});
