// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-CHAT-E2E-001: the workflow runner on the Railway worker. Loaded by `main.ts worker` only when FLOFI_WORKFLOW_RUNS=enabled; otherwise
 * neither this module nor the resolution rule is loaded and the worker is unchanged. It reads step runs through this worker's own backend
 * (owner-scoped, read-only) and never signs or submits; the worker's flow services keep their observe-only transports.
 */
import { createRunQueries, type Database, type Logger } from '@defi-workflow-engine/cloud-runtime';
import type { Backend } from './app.ts';
import { installSourceResolution } from './source-resolution.ts';

type Env = Readonly<Record<string, string | undefined>>;
export async function loadWorkflowRunWorker(env: Env, db: Database, tenantId: string, logger: Logger, backend: Backend) {
  installSourceResolution();
  const [{ workflowRunWorkerParts }, { embeddedMcpRuntime }, { ownerRunReaders }, { strategyCatalogPreparer }] = await Promise.all([import('../src/workflow-runs/worker.ts'),
    import('../src/mcp/runtime.ts'), import('../src/server/flow-runtime.ts'), import('../src/server/authoring-catalogs.ts')]);
  const reads = ownerRunReaders(createRunQueries(db, tenantId));
  // This durable observer has no browser session. Check the persisted run owner and use a read-only service.
  const runtime = embeddedMcpRuntime({ backend, ...reads }, async (flow, runId, owner) => {
    const run = await reads.run(runId, owner);
    if (!run || run.flow !== flow) throw new Error('RUN_NOT_FOUND');
    return backend.service(flow, tenantId, true).load(runId);
  });
  // BUILD-BITCOIN-CROSSCHAIN-004-COMPLETION: a Bitcoin-origin step's bound `btcx-` run, read with the bitcoin-transfer flow's read-only observer service
  // (a btcx run has no wallet owner; the runner accepts only a run id its approval bound whose Review names that approval and matches the step).
  const bitcoinBridgeRecord = async (runId: string) => {
    if (!/^btcx-[a-f0-9]{32}$/.test(runId)) return { ok: false as const, code: 'BITCOIN_BRIDGE_ID_INVALID' };
    try { return { ok: true as const, value: await backend.service('bitcoin-transfer', tenantId, true).load(runId) }; }
    catch (error) { return { ok: false as const, code: error instanceof Error && /^[A-Z][A-Z0-9_]{2,80}$/.test(error.message) ? error.message : 'BITCOIN_TRANSFER_SERVICE_UNAVAILABLE' }; }
  };
  // A run naming a catalog token recomposes with its network's official catalog, loaded on demand (read-only, gated like authoring).
  return workflowRunWorkerParts(env, db, tenantId, logger, { ...runtime, prepareCatalogs: strategyCatalogPreparer(env) }, bitcoinBridgeRecord);
}
