// SPDX-License-Identifier: AGPL-3.0-only
/**
 * Flofi backend entry point (BUILD-CLOUD-001), run directly by Node 24's TypeScript support:
 *
 *   node apps/reference-dapp/backend/main.ts migrate          apply pending schema migrations (deploy step)
 *   node apps/reference-dapp/backend/main.ts check-schema     check compatibility using the service credential
 *   node apps/reference-dapp/backend/main.ts api              stateless HTTP API (N replicas)
 *   node apps/reference-dapp/backend/main.ts worker           reconciliation/evidence worker (N replicas)
 *   node apps/reference-dapp/backend/main.ts import-journal <flow> <absolute journal dir> <run id>
 *                                                            copy one validated local run log into PostgreSQL
 *
 * Configuration is environment-only (see docs/deploy/CLOUD.md). The backend holds no key, signs nothing and creates no
 * transaction: its only submission path is the workflow-run worker relaying bytes an owner's wallet already signed (USER_FUNDED groups,
 * src/workflow-runs/worker.ts). API and worker refuse to start against an unmigrated schema, and serve a newer one only
 * under this build's forward-compatibility certificate (BUILD-DB-COMPAT-001, docs/deploy/SCHEMA-COMPATIBILITY.md).
 */
import { readFile } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { assertSchemaCompatible, createDatabase, createHttpServer, createLogger, createPostgresWorkQueue, createWorker, migrate,
  readEvidenceStore, readRuntimeConfig, sweep, type SchemaCompatibility, type WorkHandler } from '@defi-workflow-engine/cloud-runtime';
import { createFileLogStore, utf8 } from '@defi-workflow-engine/reference-executor';
import { createRobinhoodTransferService } from '../src/server/robinhood-transfer-service.ts';
import { declaredStage, deploymentEnvironment, deploymentTenant, isHostedDeployment } from '../src/server/deployment.ts';
import { createSupplyService } from '../src/server/supply-service.ts';
import { validatePublicRunLog } from '../src/server/public-testnet-service.ts';
import type { WorkflowRunWorkerParts } from '../src/workflow-runs/worker.ts';
import { createBackend } from './app.ts';
import { flowMode, FLOWS, isFlowName, type FlowName } from './flows.ts';
import { loadFailureFields, type LoadFailureFields } from './load-failure.ts';
import { assertDedicatedPreviewDatabase } from './preview-migration.ts';

const [command, ...rest] = process.argv.slice(2);
const logger = createLogger({ service: `flofi-${command ?? 'backend'}` });
// Startup stage reported by `backend.failed`: a fixed label, never configuration or exception text.
let stage = 'command';
// BUILD-DB-COMPAT-001: the database's schema version, plus this build's and the certified newer migrations when the database is ahead.
const schemaFields = (schema: SchemaCompatibility) => ({ schema_version: schema.version, ...schema.forward.length
  ? { application_schema_version: schema.application, forward_migrations: schema.forward.map(m => `${m.version}_${m.name}`).join(',') } : {} });
// An opt-in subsystem that throws while loading is disabled with its fixed code plus the cause's closed fields (`load-failure.ts`): never the
// exception text. Its own configuration refusals keep their `reason` (a variable name).
type Disabled = { readonly disabled: string; readonly reason: string | null; readonly failure?: LoadFailureFields };
const loadFailed = (code: string) => (error: unknown): Disabled => ({ disabled: code, reason: null, failure: loadFailureFields(error) });
const disabledFields = (parts: Disabled) => ({ error_code: parts.disabled, reason: parts.reason ?? undefined, ...parts.failure });

async function main(): Promise<void> {
  if (command === 'migrate' || command === 'check-schema') {
    stage = 'config';
    const applying = command === 'migrate';
    const environment = deploymentEnvironment(process.env);
    if (applying && isHostedDeployment(process.env) && environment !== 'preview' && !process.env.DATABASE_MIGRATION_URL) {
      throw new Error('DATABASE_MIGRATION_URL_REQUIRED');
    }
    const config = readRuntimeConfig(process.env, applying ? 'migrate' : 'worker');
    stage = applying ? 'migrate' : 'schema';
    const db = createDatabase({ connectionString: config.databaseUrl, maxConnections: 1, applicationName: applying ? 'flofi-migrate' : 'flofi-schema-check' });
    try {
      // BUILD-ADMIN-001: a Vercel Preview build never migrates a database that a non-Preview deployment (Production) writes to.
      if (applying && environment === 'preview') { stage = 'preview_database'; await assertDedicatedPreviewDatabase(db); stage = 'migrate'; }
      // A database ahead of this build is never changed: certified, nothing is applied and the check below reports it; otherwise both fail closed.
      const versions = applying ? await migrate(db) : [];
      logger.info(applying ? 'migrate.applied' : 'schema.compatible', { versions: versions.join(',') || 'none', ...schemaFields(await assertSchemaCompatible(db)) });
    } finally { await db.close(); }
    return;
  }
  if (command === 'import-journal') {
    const [flow, directory, runId] = rest;
    if (!flow || !isFlowName(flow) || !directory || !isAbsolute(directory) || !runId || !FLOWS[flow].runId.test(runId)) throw new Error('IMPORT_ARGUMENTS_INVALID');
    const config = readRuntimeConfig(process.env, 'worker');
    if (declaredStage(process.env) !== null && deploymentTenant(process.env) !== config.tenantId) throw new Error('STAGING_TENANT_MISMATCH');
    // The full flow validator (append-only history rules, provenance) checks the local data before anything is copied.
    const provenance = flowMode(flow, process.env) === 'harness' ? 'MOCKED' : 'PUBLIC_TESTNET';
    const offline = () => Promise.reject(new Error('IMPORT_OFFLINE'));
    let bytes: Uint8Array | null;
    if (flow === 'base-sepolia-swap') {
      // The local swap journal keeps one overwritten snapshot (`<id>.json`): it becomes the first line of the durable log.
      const snapshot = await readFile(join(directory, runId + '.json'), 'utf8');
      bytes = new TextEncoder().encode(JSON.stringify(JSON.parse(snapshot)) + '\n');
      validatePublicRunLog(bytes);
    } else {
      await (flow === 'robinhood-transfer' ? createRobinhoodTransferService({ journalDir: directory, provenance, rpc: offline })
        : createSupplyService({ journalDir: directory, provenance, rpc: offline })).load(runId);
      bytes = await createFileLogStore(directory).read(runId + '.jsonl');
    }
    if (!bytes) throw new Error('IMPORT_SOURCE_MISSING');
    const source: Uint8Array = bytes;
    const db = createDatabase({ connectionString: config.databaseUrl, maxConnections: 2, applicationName: 'flofi-import' });
    try {
      await assertSchemaCompatible(db);
      const backend = createBackend({ db, env: process.env, logger, tenantId: config.tenantId, holderId: config.workerId, evidenceStore: null });
      const { log } = backend.storage(flow, config.tenantId);
      // Byte-identical copy; projections and required work are derived in the same transaction.
      await log.extend(runId + '.jsonl', source, () => undefined);
      logger.info('import.completed', { flow, run_id: runId, byte_length: source.length, lines: utf8(source).trimEnd().split('\n').length });
    } finally { await db.close(); }
    return;
  }
  if (command !== 'api' && command !== 'worker') throw new Error('COMMAND_INVALID');
  stage = 'config';
  const config = readRuntimeConfig(process.env, command);
  // V2-QA-017: a Staging declaration must hold for the whole process, not only for the subsystems that read `deploymentTenant`: a declared
  // (or misdeclared) Railway Staging without its own valid tenant never starts (DEPLOYMENT_ENVIRONMENT_INVALID, STAGING_TENANT_REQUIRED), so
  // it can never run reconciliation, relays or the queue under `default`. Without the declaration (Railway production) nothing changes.
  if (declaredStage(process.env) !== null && deploymentTenant(process.env) !== config.tenantId) throw new Error('STAGING_TENANT_MISMATCH');
  stage = 'database';
  const db = createDatabase({ connectionString: config.databaseUrl, maxConnections: config.databasePoolMax, applicationName: `flofi-${command}` });
  stage = 'schema';
  const schema = await assertSchemaCompatible(db);
  stage = 'evidence_store';
  const evidenceStore = readEvidenceStore(process.env);
  stage = 'backend';
  // The Demo key's month is counted with the web server and the other processes of this deployment (`coingecko-quota.ts`).
  const { pgQuotaStore, useCoinGeckoQuotaStore } = await import('../src/server/coingecko-quota.ts');
  useCoinGeckoQuotaStore(pgQuotaStore(async () => ({ db, tenantId: config.tenantId })));
  const backend = createBackend({ db, env: process.env, logger, tenantId: config.tenantId, holderId: config.workerId, evidenceStore });
  stage = 'flow_modes';
  const modes = Object.fromEntries((Object.keys(FLOWS) as FlowName[]).map(flow => [flow, flowMode(flow, process.env)]));
  // The worker handles SIGTERM/SIGINT from before it reports `worker.starting`: a stop that arrives while it is still assembling its
  // queue is the same clean shutdown (exit 0), never a kill by the default signal action (seen on a loaded CI runner, where the stop
  // landed between this log line and the handler that used to be registered after the queue was built).
  let scheduledPayments: { readonly sweep: () => Promise<unknown>; readonly stop: () => Promise<void> } | null = null;
  let workerLoop: { stop(): Promise<void> } | null = null, financialSync: { stop(): Promise<void> } | null = null, workerStopRequested = false;
  if (command === 'worker') {
    const shutdown = () => {
      if (workerStopRequested) return;
      workerStopRequested = true;
      logger.info('worker.stopping');
      Promise.allSettled([workerLoop?.stop(), financialSync?.stop(), scheduledPayments?.stop()]).finally(() => db.close().finally(() => process.exit(0)));
      setTimeout(() => process.exit(1), 120_000).unref();
    };
    // Kept, not `once`: a repeated signal is one drain (`workerStopRequested`), never Node's default kill in the middle of it.
    process.on('SIGTERM', shutdown); process.on('SIGINT', shutdown);
  }
  logger.info(`${command}.starting`, { ...schemaFields(schema), tenant_id: config.tenantId, worker_id: config.workerId,
    evidence_store: evidenceStore?.id ?? 'none', flows: JSON.stringify(modes) });
  stage = command;

  if (command === 'api') {
    // BUILD-AUTOMATION-001: with FLOFI_AUTOMATIONS=enabled the API also serves the Automations workspace and automation approval links
    // (owner CRUD/state, no-authority handoffs). Off by default; a load failure leaves every existing route serving.
    let routes = backend.routes;
    if (process.env.FLOFI_AUTOMATIONS === 'enabled') {
      const extra = await import('./automation-api.ts').then(m => m.loadAutomationApi(process.env, { db, tenantId: config.tenantId, backend, logger }))
        .catch(loadFailed('AUTOMATION_API_LOAD_FAILED'));
      if ('routes' in extra) {
        // V2-QA-017: registered routes are not working automations. `automation.api_enabled` only when the configuration is valid; otherwise
        // the routes still answer (availability and every operation with the closed code) and the start says why, as the worker does.
        routes = [...routes, ...backend.protectRoutes(extra.routes)];
        const names = extra.routes.map(r => r.name).join(','), availability = extra.availability;
        if (availability.enabled) logger.info('automation.api_enabled', { routes: names });
        else logger.error('automation.api_unavailable', { routes: names, error_code: availability.code, reason: availability.reason ?? undefined });
      } else logger.error('automation.api_disabled', disabledFields(extra));
      // BUILD-AUTOMATION-002: owner operations of delegated execution (passkeys, Credentials, authorizations). Off by default; they never
      // sign or submit (no executor on the API).
      if (process.env.FLOFI_DELEGATION === 'enabled') {
        const delegation = await import('./delegation-api.ts').then(m => m.loadDelegationApi(process.env, { db, tenantId: config.tenantId, logger }))
          .catch(loadFailed('DELEGATION_API_LOAD_FAILED'));
        if (Array.isArray(delegation)) {
          routes = [...routes, ...backend.protectRoutes(delegation)]; logger.info('delegation.api_enabled', { routes: delegation.map(r => r.name).join(',') });
        } else logger.error('delegation.api_disabled', disabledFields(delegation));
      }
    }
    // Recovery is independent of new scheduling. The protected routes check optional migration 0052.
    {
      const scheduled = await import('./scheduled-payments.ts').then(m => m.loadScheduledPaymentsApi(process.env, { db, tenantId: config.tenantId })).catch(loadFailed('SCHEDULED_PAYMENTS_API_LOAD_FAILED'));
      if (Array.isArray(scheduled)) { routes = [...routes, ...backend.protectRoutes(scheduled)]; logger.info('scheduled_payment.api_loaded', {}); } else logger.error('scheduled_payment.api_disabled', disabledFields(scheduled));
    }
    const server = createHttpServer({ routes, logger, authToken: config.apiAuthToken,
      ready: async () => { await db.query('SELECT 1'); return true; } });
    server.keepAliveTimeout = 65_000;
    server.listen(config.port, config.host, () => logger.info('api.listening', { port: config.port }));
    // Draining closes every connection after its answer (http.ts), so the server closes once in-flight requests end; the pool closes only after
    // every handler ended too (one whose caller disconnected keeps running). The 25 s cap stays below Railway's drainingSeconds (30) and is
    // logged when reached: whatever was still running is cut and fails closed (its idempotency claim and run lease expire).
    let stopping = false;
    const shutdown = () => {
      if (stopping) return;                     // a repeated SIGTERM or SIGINT: one drain, never a second close or the default kill
      stopping = true;
      logger.info('api.stopping');
      // Armed first: the exit is always bounded. active_handlers 0 means only idle connections were left (nothing was cut).
      setTimeout(() => { logger.warn('api.stop_timeout', { active_handlers: server.activeHandlers() }); process.exit(0); }, 25_000).unref();
      server.close(() => { server.drained().then(() => db.close()).finally(() => process.exit(0)); });
    };
    process.on('SIGTERM', shutdown); process.on('SIGINT', shutdown);
    return;
  }
  if (!evidenceStore) throw new Error('EVIDENCE_STORE_REQUIRED');
  // BUILD-AUTOMATION-001: with FLOFI_AUTOMATIONS=enabled this worker also evaluates automations (proposals for owners, never execution)
  // and its sweep is their scheduler heartbeat. Off by default: without it nothing below changes. A misconfiguration disables
  // automations only (logged), never the worker's reconciliation.
  let automations: { readonly handlers: Readonly<Record<string, WorkHandler>>; readonly sweep: () => Promise<unknown> } | null = null;
  if (process.env.FLOFI_AUTOMATIONS === 'enabled') {
    const parts = await import('./automation-worker.ts').then(m => m.loadAutomationWorker(process.env, db, config.tenantId, logger))
      .catch(loadFailed('AUTOMATION_WORKER_LOAD_FAILED'));
    if ('disabled' in parts) logger.error('automation.worker_disabled', disabledFields(parts));
    else {
      automations = parts; logger.info('automation.worker_enabled', { kinds: Object.keys(parts.handlers).join(','), telegram: parts.telegram });
      // BUILD-FLOFI-RELIABILITY-FIX-001 (P04-B): without the Channels configuration here, Telegram automation notifications are never delivered in
      // the standard topology (no scheduler calls the web dispatch). Logged as an error with the configuration's own code, never silent.
      if (parts.telegramUnavailable) logger.error('automation.telegram_notifications_undeliverable', { error_code: parts.telegramUnavailable.code,
        reason: parts.telegramUnavailable.reason ?? undefined });
      // BUILD-FLOFI-PRODUCT-FIX-002 (P01): linked chats whose stored address this worker cannot open mean its FLOFI_CHANNEL_SECRET differs from the
      // webhook deployment's (production recorded these sends as NO_ADDRESS). Counts only; a failed probe changes nothing.
      else void parts.addressProbe().then(probe => {
        if (probe && probe.unreadable > 0) logger.error('automation.telegram_notifications_undeliverable', { error_code: 'CHANNEL_SECRET_MISMATCH',
          checked: probe.checked, unreadable: probe.unreadable });
      }).catch(() => undefined);
    }
  }
  // BUILD-AUTOMATION-002: the delegated executor, opt-in (FLOFI_DELEGATED_EXECUTION=enabled) and only with a signer provider — which a hosted
  // deployment cannot configure, so in standard production it stays disabled (logged) and nothing below changes.
  let delegation: { readonly handlers: Readonly<Record<string, WorkHandler>>; readonly sweep: () => Promise<unknown> } | null = null;
  if (process.env.FLOFI_DELEGATED_EXECUTION === 'enabled') {
    const parts = await import('./delegation-worker.ts').then(m => m.loadDelegationWorker(process.env, db, config.tenantId, logger))
      .catch(loadFailed('DELEGATION_WORKER_LOAD_FAILED'));
    if ('disabled' in parts) logger.error('delegation.worker_disabled', disabledFields(parts));
    else { delegation = parts; logger.info('delegation.worker_enabled', { kinds: Object.keys(parts.handlers).join(',') }); }
  }
  // BUILD-CHAT-E2E-001: multi-step workflow runs, opt-in (FLOFI_WORKFLOW_RUNS=enabled): observes owner-signed steps through this worker's own
  // flow services (read-only) and mirrors delegated executions; it never signs. For USER_FUNDED runs it relays only what the owner's wallet
  // signed (same bytes on any resend; src/workflow-runs/worker.ts, src/user-funded/groups.ts). Off: nothing below changes.
  let workflowRuns: WorkflowRunWorkerParts | null = null;
  if (process.env.FLOFI_WORKFLOW_RUNS === 'enabled') {
    const parts = await import('./workflow-run-worker.ts').then(m => m.loadWorkflowRunWorker(process.env, db, config.tenantId, logger, backend))
      .catch(loadFailed('WORKFLOW_RUN_WORKER_LOAD_FAILED'));
    if ('disabled' in parts) logger.error('workflow_run.worker_disabled', disabledFields(parts));
    else {
      workflowRuns = parts;
      // `user_funded`: `enabled`, or the closed code that leaves USER_FUNDED runs waiting; `delegation`: whether delegated runs are mirrored.
      logger.info('workflow_run.worker_enabled', { kinds: Object.keys(parts.handlers).join(','), user_funded: parts.capabilities.userFunded,
        delegation: parts.capabilities.delegation });
    }
  }
  // BUILD-FLOFI-FLIGHT-LAUNCH-001: Flight FloFi campaign email (Resend), opt-in (FLOFI_FLIGHT_EMAIL=enabled). Its own cycle beside the queue;
  // a missing setting disables only it (logged with a fixed code). It never touches workflows, wallets or execution. Off: nothing changes.
  if (process.env.FLOFI_FLIGHT_EMAIL === 'enabled') {
    const parts = await import('./flight-email-worker.ts').then(m => m.loadFlightEmailWorker(process.env, db, config.tenantId, logger))
      .catch(loadFailed('FLIGHT_EMAIL_WORKER_LOAD_FAILED'));
    if ('disabled' in parts) logger.error('flight.email.worker_disabled', disabledFields({ reason: null, ...parts }));
    else {
      parts.start();
      process.once('SIGTERM', () => { void parts.stop(); }); process.once('SIGINT', () => { void parts.stop(); });
      logger.info('flight.email.worker_enabled', {});
    }
  }
  // BUILD-FLOFI-AGENTIC-RAG-001: published documentation for the assistant, opt-in (FLOFI_KNOWLEDGE=enabled) with optional migration 0050. Its own cycle beside the queue, public text only. Off: nothing changes.
  if (process.env.FLOFI_KNOWLEDGE?.trim() === 'enabled') {
    const parts = await import('./knowledge-worker.ts').then(m => m.loadKnowledgeWorker(db, logger)).catch(loadFailed('KNOWLEDGE_WORKER_LOAD_FAILED'));
    if ('disabled' in parts) logger.error('knowledge.worker_disabled', disabledFields(parts));
    else if (!workerStopRequested) { parts.start(); process.once('SIGTERM', () => { void parts.stop(); }); process.once('SIGINT', () => { void parts.stop(); }); logger.info('knowledge.worker_enabled', {}); }
  }
  // BUILD-FLOFI-AUTOMATION-SOLANA-003 (ADR-0014): sends the Solana payments their owners signed in advance, opt-in (FLOFI_SCHEDULED_PAYMENTS=enabled) with optional migration 0052. Off: nothing changes.
  if (process.env.FLOFI_SCHEDULED_PAYMENTS?.trim() === 'enabled') {
    const parts = await import('./scheduled-payments.ts').then(m => m.loadScheduledPaymentsWorker(process.env, db, config.tenantId, logger)).catch(loadFailed('SCHEDULED_PAYMENTS_WORKER_LOAD_FAILED'));
    if ('disabled' in parts) logger.error('scheduled_payment.worker_disabled', disabledFields(parts)); else { scheduledPayments = parts; logger.info('scheduled_payment.worker_enabled', {}); }
  }
  // BUILD-FLOFI-UNIVERSAL-ONRAMP-001: looks on the network for purchases a provider confirmed, opt-in with a provider's own flag and optional migration 0053. It pays and signs nothing. Off: nothing changes.
  let ramp: { readonly sweep: () => Promise<unknown> } | null = null;
  if (Object.keys(process.env).some(name => name.startsWith('FLOFI_RAMP_'))) {
    const parts = await import('./ramp.ts').then(m => m.loadRampWorker(process.env, db, config.tenantId, logger)).catch(loadFailed('RAMP_WORKER_LOAD_FAILED'));
    if ('disabled' in parts) logger.warn('ramp.worker_disabled', disabledFields(parts)); else { ramp = parts; logger.info('ramp.worker_enabled', { messages: parts.messages, ...parts.blind ? { no_rpc_for: parts.blind } : {} }); }
  }
  const handlers = { ...automations?.handlers, ...delegation?.handlers, ...workflowRuns?.handlers, ...backend.handlers };
  // BUILD-CLOUD-PARITY-001: a worker serves only its deployment's tenant, so a shared database never mixes deployments' runs.
  // BUILD-AUTOMATION-001: and it claims only the work kinds it has handlers for: another service's items are left to that service
  // instead of being dead-lettered here.
  const tenantQueue = createPostgresWorkQueue({ db, ownerId: config.workerId, tenantId: config.tenantId });
  const queue = { ...tenantQueue, claim: (limit: number) => tenantQueue.claim(limit, Object.keys(handlers)) };
  // BUILD-FLOFI-PERFORMANCE-CORE-001: retention runs every ten minutes, not with every minute's sweep: it only deletes rows nothing reads any more.
  const RETENTION_EVERY_MS = 10 * 60_000;
  let prunedAt: number | null = null;
  const worker = createWorker({ queue, handlers, logger, workerId: config.workerId, concurrency: config.workerConcurrency,
    sweep: async () => {
      const startedAt = Date.now(), prune = prunedAt === null || startedAt - prunedAt >= RETENTION_EVERY_MS;
      // Every subsystem sweeps even when another fails, and none waits for another one's (a fee reconciliation reads chains). A failure of the
      // reconciliation sweep or the automation sweep still fails `work.sweep`; the delegation and workflow-run sweeps log their own closed cause.
      // On its own: a slow Solana node must not hold the other sweeps, and one pass at a time is its own rule. Stopping in the middle loses nothing (`scheduled-payments/runner.ts`).
      void scheduledPayments?.sweep().catch((error: unknown) => logger.warn('scheduled_payment.sweep_failed', loadFailureFields(error)));
      // On its own too: it reads chains and is one pass at a time.
      void ramp?.sweep().catch((error: unknown) => logger.warn('ramp.sweep_failed', loadFailureFields(error)));
      const settled = (pass: Promise<unknown> | undefined) => pass?.then(() => null, (error: unknown) => ({ error })) ?? null;
      const [reconciliation, automation] = await Promise.all([
        // A pass that failed deleted nothing for certain: the next sweep prunes again.
        settled(sweep(db, { tenantId: config.tenantId, prune }).then(({ resumed }) => {
          if (prune) prunedAt = startedAt;
          if (resumed) logger.info('reconcile.resumed', { resumed });
        })),
        settled(automations?.sweep()),
        prune && !scheduledPayments && import('./scheduled-payments.ts').then(m => m.pruneStoppedPayments(db, config.tenantId, startedAt))
          .catch((error: unknown) => logger.warn('scheduled_payment.prune_failed', loadFailureFields(error))),
        prune && import('./ramp.ts').then(m => m.pruneRamps(db, config.tenantId, startedAt)).catch((error: unknown) => logger.warn('ramp.prune_failed', loadFailureFields(error))),
        delegation?.sweep().catch((error: unknown) => logger.warn('delegation.sweep_failed', loadFailureFields(error))),
        // BUILD-FLOFI-PRODUCT-RELIABILITY-REVENUE-001 (completion): fee accrual (only while collection is active) and collection reconciliation.
        // Its own once-a-minute gate counts from the start of the sweep: counted from after its first query, an exact minute could read as a little less.
        backend.platformFees.sweep(startedAt).catch((error: unknown) => logger.warn('platform_fee.sweep_failed', loadFailureFields(error))),
        workflowRuns?.sweep().then(
          ({ expired, rearmed }) => { if (expired || rearmed) logger.info('workflow_run.swept', { expired, rearmed }); },
          (error: unknown) => logger.warn('workflow_run.sweep_failed', loadFailureFields(error))),
      ]);
      const failure = reconciliation ?? automation;
      if (failure) throw failure.error;
    } });
  workerLoop = worker;
  // Billing uses a separate one-connection pool and single-item loop. Neither
  // a provider call nor FinOps setup is awaited by execution reconciliation.
  if (process.env.FLOFI_FINOPS_SYNC === 'enabled' && !workerStopRequested) {
    void import('./finops-worker.ts')
      .then(async ({ loadFinancialSync }) => {
        if (workerStopRequested) return;
        const databaseUrl = process.env.DATABASE_FINOPS_WORKER_URL || (isHostedDeployment(process.env) ? '' : config.databaseUrl);
        if (!/^postgres(ql)?:\/\//.test(databaseUrl)) throw new Error('DATABASE_FINOPS_WORKER_URL_REQUIRED');
        const loop = await loadFinancialSync(process.env, { databaseUrl, tenantId: config.tenantId, logger });
        if (loop && workerStopRequested) await loop.stop();
        else financialSync = loop;
      })
      .catch((error: unknown) => logger.warn('finops.worker_disabled', disabledFields(loadFailed('FINOPS_WORKER_LOAD_FAILED')(error))));
  }
  // A stop requested while the queue was being assembled is already closing the database: the loop never starts.
  if (!workerStopRequested) await worker.start();
}

main().catch(error => {
  // Only classified codes are logged: driver messages can embed connection details.
  const sqlState = (error as { code?: unknown; cause?: { code?: unknown } }).code ?? (error as { cause?: { code?: unknown } }).cause?.code;
  logger.error('backend.failed', { command, stage, error_code: error instanceof Error && /^[A-Z][A-Z0-9_]{2,80}$/.test(error.message) ? error.message : 'UNCLASSIFIED_ERROR',
    sql_state: typeof sqlState === 'string' && /^[0-9A-Z]{5}$/.test(sqlState) ? sqlState : undefined,
    system_error: typeof sqlState === 'string' && /^E[A-Z]{2,20}$/.test(sqlState) ? sqlState : undefined,
    node_error: typeof sqlState === 'string' && /^ERR_[A-Z0-9_]{1,60}$/.test(sqlState) ? sqlState : undefined,
    error_type: error instanceof Error && /^[A-Za-z]{1,40}Error$/.test(error.name) ? error.name : undefined });
  process.exit(1);
});
