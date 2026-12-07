// SPDX-License-Identifier: AGPL-3.0-only
import { afterEach, describe, expect, it, vi } from 'vitest';
import { workflowOperation } from './workflow-persistence';
import { embeddedRuntime } from './flow-runtime';
import { historyPrincipals } from './history-principals';
import type { WorkflowOwner } from '../domain/saved-workflow';
vi.mock('./flow-runtime', async original => ({ ...await original<typeof import('./flow-runtime')>(), embeddedRuntime: vi.fn() }));
const evm: WorkflowOwner = { namespace: 'eip155', address: '0x' + 'a'.repeat(40) };
const solana: WorkflowOwner = { namespace: 'solana', address: 'So11111111111111111111111111111111111111112' };
afterEach(() => vi.resetAllMocks());
describe('saved-workflow signed-session boundary', () => {
  it.each([evm, solana])('refuses an unproven owner %j before any runtime/transport', async owner => {
    const transport = vi.fn();
    expect(await workflowOperation('list', [], owner, { principals: async () => [], env: { API_BASE_URL: 'https://cloud.example/' }, transport })).toEqual({ ok: false, code: 'WALLET_SESSION_REQUIRED' });
    expect(transport).not.toHaveBeenCalled(); expect(embeddedRuntime).not.toHaveBeenCalled();
  });
  it.each([evm, solana])('forwards the verified namespace to embedded persistence %j', async owner => {
    const callWorkflows = vi.fn().mockResolvedValue({ ok: true, value: { items: [], hasMore: false } });
    vi.mocked(embeddedRuntime).mockResolvedValue({ backend: { callWorkflows } } as unknown as Awaited<ReturnType<typeof embeddedRuntime>>);
    const env = { FLOFI_RUNTIME: 'embedded', DATABASE_URL: 'postgres://test-only' };
    expect((await workflowOperation('list', [], owner, { principals: async () => [owner], env })).ok).toBe(true);
    expect(callWorkflows).toHaveBeenCalledExactlyOnceWith('list', [], owner, undefined, null); expect(embeddedRuntime).toHaveBeenCalledExactlyOnceWith(env);
  });
  it.each([evm, solana])('uses cloud persistence, owner headers and idempotency for %j', async owner => {
    const transport = vi.fn().mockResolvedValue(Response.json({ ok: true, value: { version: 1 } }));
    await workflowOperation('save', [{ expectedVersion: 0 }], owner, { principals: async () => [owner], env: { API_BASE_URL: 'https://cloud.example/api/', API_AUTH_TOKEN: 'test-token' }, transport });
    expect(transport.mock.calls[0]![0].href).toBe('https://cloud.example/api/v1/workflows/save');
    expect(transport.mock.calls[0]![1]).toMatchObject({ method: 'POST', headers: { authorization: 'Bearer test-token', 'x-flofi-workflow-owner': `${owner.namespace}:${owner.address}`, 'idempotency-key': expect.any(String) } });
    expect(embeddedRuntime).not.toHaveBeenCalled();
  });
  it('fails closed when durable persistence is unconfigured', async () => {
    expect(await workflowOperation('list', [], evm, { principals: async () => [evm], env: {} })).toEqual({ ok: false, code: 'CLOUD_RUNTIME_NOT_CONFIGURED' });
  });
  it('reports failed transport without fabricating saved documents', async () => {
    expect(await workflowOperation('get', ['wf'], evm, { principals: async () => [evm], env: { API_BASE_URL: 'https://cloud.example/' }, transport: vi.fn().mockRejectedValue(Error('offline')) })).toEqual({ ok: false, code: 'WORKFLOW_UNAVAILABLE' });
  });
});

/**
 * V2-QA-013 (Staging acceptance): with a Solflare wallet connected, Saved Plans asked "Connect Solana wallet and prove ownership". The Staging
 * account held only its EVM sign-in wallet (no Solana identity, no linked wallet) and the browser had no valid Solana sign-in, so the server's
 * refusal was the ownership boundary working: a connected wallet is never treated as proven. These pin that boundary through the real principal
 * merge (`historyPrincipals`) and the exact-match guard, with each principal source stubbed: an account-held or already proven wallet lists its
 * plans with no new proof, any other wallet never. What feeds the sources is pinned in their own suites: the session's MAC and expiry
 * (wallet-session.test.ts), account-session revocation and the one-account-per-wallet exclusion (account-store.pg.test.ts), the embedded
 * approval route (history-principals.test.ts). In closed beta the library also passes `withFlightAccess`, which these do not cover.
 */
describe('V2-QA-013 Saved Plans ownership: reuse every valid proof, never infer one', () => {
  const runtime = () => {
    const callWorkflows = vi.fn().mockResolvedValue({ ok: true, value: { items: [], hasMore: false } });
    vi.mocked(embeddedRuntime).mockResolvedValue({ backend: { callWorkflows } } as unknown as Awaited<ReturnType<typeof embeddedRuntime>>);
    return callWorkflows;
  };
  const env = { FLOFI_RUNTIME: 'embedded', DATABASE_URL: 'postgres://test-only' };
  const list = (owner: WorkflowOwner, proven: readonly WorkflowOwner[], account: readonly WorkflowOwner[]) =>
    workflowOperation('list', [], owner, { env, principals: () => historyPrincipals({ proven: async () => proven, account: async () => account }) });
  const otherSolana: WorkflowOwner = { namespace: 'solana', address: '9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin' };

  it.each([evm, solana])('a wallet held by the signed-in account lists its plans with no wallet proof %j', async owner => {
    const callWorkflows = runtime();
    expect((await list(owner, [], [owner])).ok).toBe(true);
    expect(callWorkflows).toHaveBeenCalledExactlyOnceWith('list', [], owner, undefined, null);
  });
  it.each([evm, solana])('a wallet proven in this browser (a restored, unexpired session) lists its plans with no new proof %j', async owner => {
    runtime();
    expect((await list(owner, [owner], [])).ok).toBe(true);
  });
  it('the Staging case: an account holding only its EVM wallet does not prove a connected Solana wallet', async () => {
    runtime();
    expect(await list(solana, [], [evm])).toEqual({ ok: false, code: 'WALLET_SESSION_REQUIRED' });
    expect(embeddedRuntime).not.toHaveBeenCalled();
    // Once that wallet signs the sign-in message (its own session), the same plans open (open beta; see withFlightAccess above).
    expect((await list(solana, [solana], [evm])).ok).toBe(true);
  });
  it('another wallet\'s proof or account never opens these plans, whichever namespace it is in', async () => {
    runtime();
    expect(await list(solana, [otherSolana, evm], [otherSolana])).toEqual({ ok: false, code: 'WALLET_SESSION_REQUIRED' });
    expect(await list(evm, [solana], [solana])).toEqual({ ok: false, code: 'WALLET_SESSION_REQUIRED' });
    expect(embeddedRuntime).not.toHaveBeenCalled();
  });
  it('a wallet no principal source lists (never proven, or its session expired or revoked) is refused', async () => {
    runtime();
    expect(await list(solana, [], [])).toEqual({ ok: false, code: 'WALLET_SESSION_REQUIRED' });
  });
});
