// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-CLOUD-PARITY-001: the one place that decides where a cloud-capable server action runs.
 *
 *  - `remote`       `API_BASE_URL` is set: forward the identical contract to the Flofi API (BUILD-CLOUD-001, unchanged).
 *  - `embedded`     `DATABASE_URL` on a hosted deployment (or locally with `FLOFI_RUNTIME=embedded`): run the SAME backend
 *                   composition (`backend/app.ts`: flow registry, strict argument validation, ownership policy, PostgreSQL
 *                   log and lease stores) inside this server function. Any request may reach any instance; all state is in
 *                   PostgreSQL, so a Vercel Preview is a complete, isolated runtime at its own commit.
 *  - `unconfigured` a hosted deployment with neither: every cloud flow fails closed with `CLOUD_RUNTIME_NOT_CONFIGURED`.
 *                   It never falls back to a local journal, `/tmp` or process memory.
 *  - `local`        development and the deterministic test suites: the caller keeps its existing local service.
 *
 * Nothing here signs, holds a key or submits a transaction: the flows are the same read/simulate/review/record services the API
 * runs, and every wallet request still needs the owner's Review, Execute click and wallet signature.
 */
import type { OriginContext } from '../workflow-runs/execution-origins.ts';
import { randomBytes } from 'node:crypto';
import type { Database } from '@defi-workflow-engine/cloud-runtime';
import type { Backend, BackendOptions } from '../../backend/app.ts';
import type { FlowName } from '../../backend/flows.ts';
import type { PreviewPurpose } from '../../backend/preview.ts';
import { callCloudFlow, listCloudRuns, previewCloudFlow, readCloudRun, type CloudRunSummary, type FlowResult } from './cloud-api-client.ts';
import { isHostedDeployment } from './deployment.ts';
import { notifySimulation } from './simulation-observer.ts';
import { serverlessPostgresConfig } from './postgres-config.ts';
import { testNetworkFlowRefusal, testNetworkPreviewRefusal } from './test-network-flows.ts';
import { currentBetaIdentity, type BetaRequestIdentity } from '../flight/beta-context.ts';

type Env = Readonly<Record<string, string | undefined>>;
export type FlowRuntimeKind = 'remote' | 'embedded' | 'local' | 'unconfigured';
export type FlowRuntimeMode = 'live' | 'harness' | 'off';
const CODE = /^[A-Z][A-Z0-9_]{2,80}$/;
const classified = (error: unknown, fallback: string) => error instanceof Error && CODE.test(error.message) ? error.message : fallback;

// Join only simultaneous public reads. No result survives completion, including failures.
// Identity objects are request-local. Never join different identities, transports or runtime configurations.
const publicReads = new WeakMap<Env, Map<string, {
  started: number; transport: typeof fetch; identity: BetaRequestIdentity | null; base: string | undefined; token: string | undefined;
  result: Promise<FlowResult<unknown>>;
}>>();

export function flowRuntimeKind(env: Env): FlowRuntimeKind {
  if (env.API_BASE_URL) return 'remote';
  const embedded = env.FLOFI_RUNTIME === 'embedded';
  if (env.DATABASE_URL && (embedded || isHostedDeployment(env))) return 'embedded';
  return embedded || isHostedDeployment(env) ? 'unconfigured' : 'local';
}

/** BUILD-MCP-001: one durable run as the read model projects it (status, owner, attempts). */
export type CloudRun = { runId: string; workflowId: string; flow: string; status: string; provenance: string; ownerAccount: string | null; errorCode: string | null;
  needsObservation: boolean; attentionRequired: boolean; hasEvidence: boolean; createdAt: string; updatedAt: string; attempts: unknown[] };
export type CloudJournalPage = { items: Record<string, unknown>[]; next: string | null };
export type EmbeddedRuntime = { readonly backend: Backend; readonly tenantId: string;
  readonly runs: (flow: FlowName, owner: string) => Promise<CloudRunSummary[]>; readonly schemaVersion: number;
  readonly ping: () => Promise<void>;
  /** BUILD-MCP-001: one run of `owner` in this deployment's tenant; `null` when absent or owned by anyone else. */
  readonly run: (runId: string, owner: string) => Promise<CloudRun | null>;
  readonly journal: (runId: string, owner: string, after: number | null, limit: number) => Promise<CloudJournalPage | null>;
  /** BUILD-MCP-002: the same pool, for the MCP OAuth, handoff and wallet-link stores (tenant-scoped by their own queries). */
  readonly db: Database };
/** Test seams of the backend (MOCKED in-process chains). The deployed path never passes any. */
export type EmbeddedSeams = Pick<BackendOptions, 'rpc' | 'http' | 'router' | 'routers' | 'busyRetries'>;
/** A new runtime instance (one serverless instance's worth of state). Callers normally use the cached `embeddedRuntime`. */
export async function createEmbeddedRuntime(env: Env, seams: EmbeddedSeams = {}): Promise<EmbeddedRuntime & { readonly close: () => Promise<void> }> {
  const { databaseUrl, tenantId, maxConnections } = serverlessPostgresConfig(env);
  // Evidence lives in the durable run log; an optional export store must itself be durable (never a function's disk).
  if (isHostedDeployment(env) && env.EVIDENCE_DIRECTORY && !env.OBJECT_STORE_ENDPOINT && !env.OBJECT_STORE_BUCKET) throw new Error('EVIDENCE_STORE_FILESYSTEM_FORBIDDEN');
  // Loaded only when this runtime is selected, so local development never loads the database driver.
  const runtime = await import('@defi-workflow-engine/cloud-runtime');
  const { createBackend } = await import('../../backend/app.ts');
  const db = runtime.createDatabase({ connectionString: databaseUrl, maxConnections, applicationName: 'flofi-web' });
  let schemaVersion: number;
  try {
    // The database's version: this build's, or newer under its forward-compatibility certificate (BUILD-DB-COMPAT-001).
    schemaVersion = (await runtime.assertSchemaCompatible(db, runtime.SHIPPED_MIGRATIONS)).version;
    await runtime.ensureTenant(db, tenantId);
  } catch (error) { await db.close().catch(() => undefined); throw error; }
  const instance = (env.VERCEL_DEPLOYMENT_ID ?? 'local').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 40) || 'local';
  const backend = createBackend({ db, env, logger: runtime.createLogger({ service: 'flofi-web' }), tenantId, holderId: `web-${instance}-${randomBytes(4).toString('hex')}`,
    evidenceStore: env.OBJECT_STORE_ENDPOINT || env.OBJECT_STORE_BUCKET ? runtime.readEvidenceStore(env) : null, ...seams });
  return { backend, tenantId, schemaVersion, db, ping: async () => { await db.query('SELECT 1'); }, close: () => db.close(),
    ...ownerRunReaders(runtime.createRunQueries(db, tenantId)) };
}
/**
 * The owner-scoped run readers of one tenant: a run (or its journal) is returned only to its owner. Shared by this embedded runtime and
 * by the Railway API's automation routes (BUILD-AUTOMATION-001), which build the same engine runtime from the API's own backend.
 */
export function ownerRunReaders(queries: ReturnType<typeof import('@defi-workflow-engine/cloud-runtime').createRunQueries>): Pick<EmbeddedRuntime, 'runs' | 'run' | 'journal'> {
  const owned = async (runId: string, owner: string) => { const run = await queries.getRun(runId); return run && run.ownerAccount === owner ? run : null; };
  return {
    runs: async (flow, owner) => (await queries.listRuns(null, 25, { owner, flow, includeArchived: true })).items.map(r => ({ runId: r.runId, flow: r.flow, status: r.status,
      ownerAccount: r.ownerAccount, hasEvidence: r.hasEvidence, updatedAt: r.updatedAt })),
    run: owned,
    journal: async (runId, owner, after, limit) => await owned(runId, owner) ? queries.journal(runId, after, limit) : null };
}
/**
 * One pool and one service map per function instance and configuration: a performance cache only; correctness never depends on
 * it surviving. A failed start (database unreachable, schema behind) is not cached: the next request tries again.
 */
const HOSTS = Symbol.for('flofi.embedded-runtime');
export function embeddedRuntime(env: Env = process.env): Promise<EmbeddedRuntime> {
  const { databaseUrl, tenantId, maxConnections } = serverlessPostgresConfig(env);
  const holder = globalThis as unknown as Record<symbol, Map<string, Promise<EmbeddedRuntime>> | undefined>;
  const hosts = holder[HOSTS] ??= new Map(), key = `${databaseUrl}\0${tenantId}\0${maxConnections}`;
  let host = hosts.get(key);
  if (!host) {
    host = createEmbeddedRuntime(env).catch(error => { hosts.delete(key); throw error; });
    hosts.set(key, host);
  }
  return host;
}

/**
 * Runs one flow method on the deployment's cloud runtime. Resolves `null` only in `local` mode, where the caller keeps using
 * its in-process development service. `principal` is the verified wallet session (Router ownership), never browser input.
 */
export async function cloudFlow<T>(flow: FlowName, method: string, args: readonly unknown[],
  options: { readonly principal?: string | null; readonly env?: Env; readonly transport?: typeof fetch; readonly betaIdentity?: BetaRequestIdentity | null;
    readonly timeoutMs?: number; readonly maxAttempts?: number; readonly correlationId?: string; readonly developerLive?: boolean;
    /** BUILD-FLOFI-PRODUCT-RELIABILITY-REVENUE-001: the server-derived origin context of a creating call, recorded as a new run's origin. */
    readonly surface?: OriginContext | null;
    /** P0 catalog reliability: the caller stopped waiting (read-only calls only; a mutating call's outcome is then UNKNOWN, see callCloudFlow). */
    readonly signal?: AbortSignal } = {}):
  Promise<FlowResult<T> | null> {
  const env = options.env ?? process.env, kind = flowRuntimeKind(env), principal = options.principal ?? null;
  options = { ...options, betaIdentity: options.betaIdentity ?? currentBetaIdentity() };
  // BUILD-FLOFI-MAINNET-PRODUCT-001: every server action passes here first, whichever runtime then serves it (local services included).
  const refusal = testNetworkFlowRefusal(flow, method, { ...process.env, ...env });
  if (refusal) return { ok: false, code: refusal };
  if (kind === 'local') return null;
  if (kind === 'unconfigured') return { ok: false, code: 'CLOUD_RUNTIME_NOT_CONFIGURED' };
  let result: FlowResult<T>;
  if (kind === 'remote') {
    const read = () => callCloudFlow<T>(flow, method, args, { ...options, env, principal });
    const share = (method === 'mode' && !args.length || method === 'reserves' && flow.endsWith('-aave') && args.length === 1
      && typeof args[0] === 'string' && /^eip155:[0-9]{1,16}$/.test(args[0]))
      && !principal && !options.signal && !options.developerLive && !options.surface && !options.correlationId
      && options.maxAttempts === undefined && options.timeoutMs === undefined;
    if (!share) result = await read();
    else {
      const key = JSON.stringify([flow, method, args]), transport = options.transport ?? fetch, identity = options.betaIdentity ?? null;
      let pending = publicReads.get(env);
      if (!pending) { pending = new Map(); publicReads.set(env, pending); }
      // Join one burst only. A stalled transport or retry may outlive the snapshot itself.
      const hit = pending.get(key), started = performance.now();
      if (hit && started - hit.started < 100 && hit.identity === identity && hit.transport === transport && hit.base === env.API_BASE_URL && hit.token === env.API_AUTH_TOKEN)
        return structuredClone(await hit.result) as FlowResult<T>;
      if (hit || pending.size >= 128) return read();
      const request = read();
      pending.set(key, { started, transport, identity, base: env.API_BASE_URL, token: env.API_AUTH_TOKEN, result: request });
      try { return await request; } finally { pending.delete(key); }
    }
  } else {
    try { result = await (await embeddedRuntime(env)).backend.callFlow(flow, method, args, undefined, principal, options.betaIdentity, options.developerLive,
      options.surface ?? null) as FlowResult<T>; }
    catch (error) { return { ok: false, code: classified(error, 'CLOUD_RUNTIME_UNAVAILABLE') }; }
  }
  // BUILD-FLOFI-FLIGHT-001: a successful simulation is shown to the simulation observer (`simulation-observer.ts`), which cannot change it.
  if ((method === 'simulate' || method === 'prepare') && result.ok) await notifySimulation({ flow, method, args, value: result.value }, env);
  return result;
}

/** The deployment's enablement of one flow (`null` in local mode). Any runtime failure reads as `off`: fail closed. */
export async function cloudFlowMode(flow: FlowName, env: Env = process.env, transport?: typeof fetch): Promise<FlowRuntimeMode | null> {
  const result = await cloudFlow<unknown>(flow, 'mode', [], { env, ...transport ? { transport } : {} });
  if (result === null) return null;
  return result.ok && (result.value === 'live' || result.value === 'harness') ? result.value : 'off';
}
/**
 * BUILD-MCP-001: a read-only simulation preview (`backend/preview.ts`) on the deployment's cloud runtime — the flow's
 * unchanged simulation with nothing persisted. Resolves `null` in local mode: the local services keep file journals, so a
 * local caller must not preview through them (use `FLOFI_RUNTIME=embedded` with a database instead).
 */
export async function cloudPreview<T>(flow: FlowName, args: readonly unknown[], options: { readonly env?: Env; readonly transport?: typeof fetch;
  readonly betaIdentity?: BetaRequestIdentity | null;
  readonly purpose?: PreviewPurpose; readonly timeoutMs?: number; readonly maxAttempts?: number;
  /** P0 catalog reliability: the caller stopped waiting (e.g. the browser cancelled its quote): the API abandons the preview. */
  readonly signal?: AbortSignal } = {}): Promise<FlowResult<T> | null> {
  const env = options.env ?? process.env, kind = flowRuntimeKind(env);
  options = { ...options, betaIdentity: options.betaIdentity ?? currentBetaIdentity() };
  const refusal = testNetworkPreviewRefusal(flow, { ...process.env, ...env });
  if (refusal) return { ok: false, code: refusal };
  if (kind === 'local') return null;
  if (kind === 'unconfigured') return { ok: false, code: 'CLOUD_RUNTIME_NOT_CONFIGURED' };
  // P0 catalog reliability: when this caller stops waiting (its own timeout below, or its caller's signal), the preview it started is cancelled
  // too, so the API abandons it instead of finishing work nobody will read.
  const stop = new AbortController();
  const signal = options.signal ? AbortSignal.any([stop.signal, options.signal]) : stop.signal;
  const read = async (): Promise<FlowResult<T>> => {
    if (kind === 'remote') return previewCloudFlow<T>(flow, args, { env, betaIdentity: options.betaIdentity ?? null, ...options.transport ? { transport: options.transport } : {},
      ...options.purpose ? { purpose: options.purpose } : {}, ...options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs },
      ...options.maxAttempts === undefined ? {} : { maxAttempts: options.maxAttempts }, signal });
    try { return await (await embeddedRuntime(env)).backend.previewFlow(flow, args, options.purpose, { signal, betaIdentity: options.betaIdentity ?? null,
      ...options.timeoutMs === undefined ? {} : { deadlineMs: options.timeoutMs } }) as FlowResult<T>; }
    catch (error) { return { ok: false, code: classified(error, 'CLOUD_RUNTIME_UNAVAILABLE') }; }
  };
  if (options.timeoutMs === undefined) return read();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try { return await Promise.race([read(), new Promise<FlowResult<T>>(resolve => {
    timer = setTimeout(() => { stop.abort(); resolve({ ok: false, code: 'CLOUD_PREVIEW_TIMEOUT' }); }, options.timeoutMs);
  })]); } finally { clearTimeout(timer); }
}

/**
 * BUILD-MCP-001: one durable run, or one page of its journal, read as `owner`: `null` when the run is absent or belongs to
 * anyone else (never distinguishable). `null` result in local mode, where runs are not durable.
 */
export async function cloudRun(runId: string, owner: string, options: { readonly env?: Env; readonly transport?: typeof fetch; readonly timeoutMs?: number } = {}):
  Promise<FlowResult<CloudRun | null> | null> {
  const env = options.env ?? process.env, kind = flowRuntimeKind(env);
  if (kind === 'local') return null;
  if (kind === 'unconfigured') return { ok: false, code: 'CLOUD_RUNTIME_NOT_CONFIGURED' };
  if (kind === 'remote') return readCloudRun<CloudRun>(runId, owner, { env, ...options.transport ? { transport: options.transport } : {},
    ...options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs } });
  try { const runtime = await embeddedRuntime(env);
    return { ok: true, value: await runtime.run(runId, owner) }; }
  catch (error) { return { ok: false, code: classified(error, 'CLOUD_RUNTIME_UNAVAILABLE') }; }
}
export async function cloudRunJournal(runId: string, owner: string, after: number | null, limit: number, options: { readonly env?: Env; readonly transport?: typeof fetch; readonly timeoutMs?: number } = {}):
  Promise<FlowResult<CloudJournalPage | null> | null> {
  const env = options.env ?? process.env, kind = flowRuntimeKind(env);
  if (kind === 'local') return null;
  if (kind === 'unconfigured') return { ok: false, code: 'CLOUD_RUNTIME_NOT_CONFIGURED' };
  if (kind === 'remote') return readCloudRun<CloudJournalPage>(runId, owner, { env, journal: { after, limit }, ...options.transport ? { transport: options.transport } : {},
    ...options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs } });
  try { const runtime = await embeddedRuntime(env);
    return { ok: true, value: await runtime.journal(runId, owner, after, limit) }; }
  catch (error) { return { ok: false, code: classified(error, 'CLOUD_RUNTIME_UNAVAILABLE') }; }
}
/** The signed-in wallet's most recent runs of one flow (`null` in local mode). */
export async function cloudRuns(flow: FlowName, principal: string, env: Env = process.env): Promise<FlowResult<CloudRunSummary[]> | null> {
  const kind = flowRuntimeKind(env);
  if (kind === 'local') return null;
  if (kind === 'unconfigured') return { ok: false, code: 'CLOUD_RUNTIME_NOT_CONFIGURED' };
  if (kind === 'remote') return listCloudRuns(flow, principal, { env });
  try { const runtime = await embeddedRuntime(env);
    return { ok: true, value: (await runtime.runs(flow, principal)).filter(r => r.ownerAccount === principal && r.flow === flow) }; }
  catch (error) { return { ok: false, code: classified(error, 'CLOUD_RUNTIME_UNAVAILABLE') }; }
}
export { observeSimulations, type SimulationCall, type SimulationObserver } from './simulation-observer.ts';
