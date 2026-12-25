// SPDX-License-Identifier: AGPL-3.0-only
/** KAN-114: what the server says of the owner before a deposit is begun. The runtime and the session are doubles; nothing is prepared or signed. */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const f = vi.hoisted(() => ({ calls: [] as unknown[][], proven: [] as string[], bound: { ok: true } as { ok: boolean; code?: string } }));
vi.mock('./cloud-flow', () => ({ cloudFlow: async (flow: string, method: string, args: unknown[]) => { f.calls.push([method, ...args.slice(0, 2)]); return { ok: true, value: { flow } }; } }));
vi.mock('../server/automation-operation', () => ({ provesWallet: async (address: string) => f.proven.includes(address), bindAutomationDeposit: async (approval: string, id: string) => { f.calls.push(['bind', approval, id]); return f.bound; } }));
const { supplyBegin } = await import('./supply-action');

const RUN = 'baave-' + '1'.repeat(32), OWNER = '0x' + 'a'.repeat(40), STRANGER = '0x' + 'b'.repeat(40), workflow = (actionType = 'supply') => ({ nodes: [{ actionType, chainId: 'eip155:8453' }] }) as never;
beforeEach(() => { f.calls = []; f.proven = []; f.bound = { ok: true }; });

describe('beginning an Aave deposit', () => {
  it('says that the owner is proven only of the wallet this session proved, and the service holds it against the run', async () => {
    f.proven = [STRANGER]; await supplyBegin(RUN, STRANGER, workflow()); expect(f.calls).toEqual([['proveOwner', RUN, STRANGER], ['begin', RUN, STRANGER]]);
    f.calls = []; await supplyBegin(RUN, OWNER, workflow()); expect(f.calls).toEqual([['begin', RUN, OWNER]]);
  });
  it('binds the deposit of an approval first, and begins nothing when that is refused', async () => {
    f.proven = [OWNER]; await supplyBegin(RUN, OWNER, workflow(), 'apr_1'); expect(f.calls).toEqual([['bind', 'apr_1', RUN], ['proveOwner', RUN, OWNER], ['begin', RUN, OWNER]]);
    f.calls = []; f.bound = { ok: false, code: 'AUTOMATION_DEPOSIT_ALREADY_MADE' }; expect(await supplyBegin(RUN, OWNER, workflow(), 'apr_1')).toEqual(f.bound); expect(f.calls).toEqual([['bind', 'apr_1', RUN]]);
  });
  it('says the same of a borrow, a repayment or a withdrawal, and never on the word of an approval that bound nothing', async () => {
    for (const action of ['borrow', 'repay', 'withdraw']) {
      f.proven = [OWNER]; f.calls = []; await supplyBegin(RUN, OWNER, workflow(action)); expect(f.calls).toEqual([['proveOwner', RUN, OWNER], ['begin', RUN, OWNER]]);
      f.proven = []; f.calls = []; await supplyBegin(RUN, OWNER, workflow(action), 'x'); expect(f.calls).toEqual([['begin', RUN, OWNER]]);
    }
  });
});
