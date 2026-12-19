// SPDX-License-Identifier: AGPL-3.0-only
/**
 * The operator's execution pause at the actual Railway/embedded backend boundary, on the public product (kept from the retired closed-beta
 * backend suite by BUILD-POST-LAUNCH-CLEANUP-001): a paused, cached backend refuses a replayed begin at the HTTP route before its idempotent
 * replay and refuses submit, while status, observe and reconciliation of an existing submission keep working. Real disposable loopback
 * PostgreSQL and HTTP; the chain and wallet are in-process MOCKED fixtures and never contact a public provider. No public execution evidence.
 */
import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createHttpServer, createLogger, type WorkHandler } from '@defi-workflow-engine/cloud-runtime';
import { createMockedSolanaJupiter, createMockedSolanaWallet } from '@defi-workflow-engine/reference-compiler';
import type { SemanticWorkflow } from '@defi-workflow-engine/workflow-contracts';
import { createTestDatabase, type TestDatabase } from '../../../packages/cloud-runtime/test/pg-harness.ts';
import { createSolanaSwapNode } from '../src/domain/jupiter-authoring.ts';
import { WALLET_PRINCIPAL_HEADER } from '../src/server/run-ownership.ts';
import type { JupiterBegin, JupiterRecord } from '../src/server/jupiter-service.ts';
import { createBackend, type FlowResult } from './app.ts';

const quiet = createLogger({ service: 'execution-pause-test', sink: () => undefined });
const TOKEN = 'execution pause fixture service token'.padEnd(48, '.');
const hex = (n: number) => randomBytes(n).toString('hex');
let t: TestDatabase;
beforeAll(async () => { t = await createTestDatabase(); });
afterAll(async () => { await t?.drop(); });
const value = <T>(r: FlowResult): T => { if (!r.ok) throw new Error(r.code); return r.value as T; };

describe('execution pause at the backend boundary', () => {
  it('pauses a cached backend before a replayed begin while the existing MOCKED submission still reconciles', async () => {
    const chain = createMockedSolanaJupiter(), wallet = createMockedSolanaWallet();
    chain.fund(wallet.owner, 3_000_000_000n, { USDC: 100_000_000n });
    const env: Record<string, string | undefined> = { GRYLOO_JUPITER_HARNESS: 'MOCKED_LOOPBACK_ONLY' };
    const backend = createBackend({ db: t.db, env, logger: quiet, tenantId: 'default', holderId: `pause-${hex(4)}`, evidenceStore: null,
      http: chain.http, rpc: { 'jupiter-swap': async (method, params) => chain.rpc(method, params) } });
    const workflow: SemanticWorkflow = { schemaVersion: '1.0.0', workflowId: `pause-${hex(4)}`, revision: 1, resourceEdges: [],
      nodes: [createSolanaSwapNode('node-002', { network: 'Solana', from: 'USDC', to: 'SOL', amount: '1', slippage: '100' })] };
    const owner = wallet.owner, callFlow = (method: string, args: unknown[]) => backend.callFlow('jupiter-swap', method, args, undefined, owner);
    const simulated = value<JupiterRecord>(await callFlow('simulate', [workflow, owner]));
    value(await callFlow('review', [simulated.id, simulated.review.commitment, workflow]));

    const server = createHttpServer({ routes: backend.routes, logger: quiet, authToken: TOKEN });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    let begin: JupiterBegin;
    try {
      const args = [simulated.id, owner, workflow], key = `begin-${hex(10)}`;
      const call = async () => {
        const response = await fetch(`${base}/v1/flows/jupiter-swap/begin`, { method: 'POST', body: JSON.stringify({ args }), headers: {
          authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json', 'idempotency-key': key, [WALLET_PRINCIPAL_HEADER]: owner } });
        return { status: response.status, body: await response.json() as unknown };
      };
      const first = await call();
      expect(first.status).toBe(200); begin = value<JupiterBegin>(first.body as FlowResult);
      env.FLOFI_EXECUTION_PAUSED = 'true';
      // The pause is checked before the idempotent replay of the same begin.
      expect(await call()).toEqual({ status: 403, body: { ok: false, code: 'EXECUTION_PAUSED' } });
      expect(await callFlow('submit', [simulated.id, 'never broadcast'])).toEqual({ ok: false, code: 'EXECUTION_PAUSED' });
      expect((await callFlow('status', [simulated.id])).ok).toBe(true);
      env.FLOFI_EXECUTION_PAUSED = 'false';
    } finally { await new Promise<void>((resolve, reject) => server.close(e => e ? reject(e) : resolve())); }

    // An in-process fixture wallet and chain only.
    const submitted = value<JupiterRecord>(await callFlow('submit', [simulated.id, wallet.sign(begin!.unsignedTransaction)]));
    expect(submitted.attempt?.state).toBe('PENDING');
    env.FLOFI_EXECUTION_PAUSED = 'true';
    expect((await callFlow('status', [simulated.id])).ok).toBe(true);
    expect((await callFlow('observe', [simulated.id])).ok).toBe(true);
    expect(await callFlow('begin', [simulated.id, owner, workflow])).toEqual({ ok: false, code: 'EXECUTION_PAUSED' });
    const settle = vi.fn(async () => true);
    await backend.handlers.reconcile!({ tenantId: 'default', runId: simulated.id, payload: { namespace: 'jupiter-swap', runId: simulated.id },
      deliveries: 1 } as unknown as Parameters<WorkHandler>[0], settle, quiet);
    expect(settle).toHaveBeenCalledWith({ outcome: 'DONE' });
    expect(await backend.service('jupiter-swap', 'default', true).load(simulated.id)).toMatchObject({ verdict: 'RECONCILED', attempt: { reconciled: true } });
    expect(chain.state.sent).toHaveLength(1);
  });
});
