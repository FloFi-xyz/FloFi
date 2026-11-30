// SPDX-License-Identifier: AGPL-3.0-only
/**
 * The FloFi platform fee status of a completed execution, read-only (BUILD-FLOFI-INTEGRATED-FEE-UX-POLISH-001: the fee is collected inside the
 * execution; there is no separate payment). The server action is scripted (offline): the hook reads, follows the ledger a bounded number of times
 * until it records the execution, and never settles, signs or sends anything.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { HookHarness } from '../test-utils/hook-harness';
import * as hook from './platform-fee-settlement';
import { usePlatformFeeSettlement } from './platform-fee-settlement';

vi.mock('react', async original => ({ ...await original<typeof import('react')>(), ...(await import('../test-utils/hook-harness')).hookMocks }));
const f = vi.hoisted(() => ({ statuses: [] as unknown[], reads: 0, namespaces: [] as unknown[] }));
vi.mock('../app/platform-fee-action', () => ({
  platformFeeStatus: vi.fn(async (_execution: unknown, namespace?: unknown) => { f.reads++; f.namespaces.push(namespace);
    const next = f.statuses.length > 1 ? f.statuses.shift() : f.statuses[0]; return next as never; }),
}));
const line = { chainId: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp', address: 'mint', decimals: 6, principal: '100', fee: '1' };
const status = (state: string | null) => ({ ok: true, value: { policyId: 'p', rateBps: 80, collection: { active: true, code: null },
  authorized: { status: 'FEEABLE', lines: [line], basisSha256: 'x' }, ledger: state ? { state, lines: [line], transfers: [], transactions: [], code: null, attention: false } : null } });
beforeEach(() => { f.statuses = []; f.reads = 0; f.namespaces = []; });

describe('usePlatformFeeSettlement (read-only)', () => {
  it('exposes no payment: only the status', () => {
    expect(Object.keys(hook).sort()).toEqual(['usePlatformFeeSettlement']);
  });
  it('follows the ledger until it records the execution, then stops', async () => {
    f.statuses = [status(null), status('DUE'), status('COLLECTED')];
    const host = new HookHarness(), read = () => host.render(() => usePlatformFeeSettlement({ runId: 'run-1' }, { pollMs: 1, maxPolls: 10 }));
    read();
    await vi.waitFor(() => expect(read().status?.ledger?.state).toBe('COLLECTED'));
    const reads = f.reads; await new Promise(resolve => setTimeout(resolve, 20));
    expect(f.reads).toBe(reads);
    expect(Object.keys(read())).toEqual(['status']);
    host.unmount();
  });
  it('reads a Solana execution as the Solana session when the EVM one does not own it', async () => {
    f.statuses = [{ ok: false, code: 'PLATFORM_FEE_EXECUTION_NOT_FOUND' }, status('COLLECTED')];
    const host = new HookHarness(), read = () => host.render(() => usePlatformFeeSettlement({ runId: 'run-1' }, { pollMs: 1, maxPolls: 1 }));
    read();
    await vi.waitFor(() => expect(read().status).not.toBeNull());
    expect(f.namespaces).toEqual([undefined, 'solana']);
    host.unmount();
  });
});
