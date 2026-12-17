// SPDX-License-Identifier: AGPL-3.0-only
import { APPROVAL_PAGE_EVIDENCE, originContextOf, recordExecutionOrigin, revenueOriginsActive, WEB_SURFACE_ORIGINS, type OriginContext } from '../src/workflow-runs/execution-origins.ts';
import { approvalPageOrigin } from '../src/workflow-runs/approval-page-origin.ts';
import { reportUniversalFailure } from '../src/server/universal-router/failure.ts';
import { routeRefusalsFor } from '../src/domain/route-refusals.ts';
/**
 * BUILD-CLOUD-001 backend composition: the stateless API routes and the worker handlers, both built on the
 * same flow services and the same PostgreSQL-backed storage. No request or worker keeps execution state in
 * memory; every instance can serve every request and every work item.
 */
import { archiveEvidence, backoffMs, createIdempotencyStore, createPostgresLeaseStore, createPostgresLogStore, createRunQueries, HttpError,
  readVerifiedEvidence, requestHash, withSpan, type Database, type EvidenceStore, type HttpRequest, type HttpResponse, type Logger, type Route,
  type WorkHandler } from '@defi-workflow-engine/cloud-runtime';
import { createHash } from 'node:crypto';
import { UNIVERSAL_QUOTE_SUBJECTS, type SemanticWorkflow } from '@defi-workflow-engine/workflow-contracts';
import type { ExecutionStorage } from '@defi-workflow-engine/reference-executor';
import type { JupiterHttp } from '@defi-workflow-engine/reference-compiler';
import { BITCOIN_TRANSFER_ACCOUNT_ARGUMENT, disabledCode, flowMode, FLOWS, isFlowName, type FlowDeps, type FlowName, type FlowService, type Rpc } from './flows.ts';
import { jupiterQuotePreview, jupiterSlippagePreview, PREVIEW_METHODS, previewStorage, type PreviewPurpose } from './preview.ts';
import { measureQuoteRpc } from '../src/server/public-testnet-rpc.ts';
import { assertRunOwnership, normalizePrincipal, WALLET_PRINCIPAL_HEADER } from '../src/server/run-ownership.ts';
import type { UniversalRecord } from '../src/server/universal-router/service.ts';
import { testNetworkFlowRefusal, testNetworkPreviewRefusal } from '../src/server/test-network-flows.ts';
import { betaAccessMode, createBetaAccessStore, type BetaPrincipal } from '../src/flight/beta-access.ts';
import { BETA_ACCOUNT_HEADER, BETA_SESSION_HEADER, betaIdentityFrom, type BetaRequestIdentity } from '../src/flight/beta-context.ts';
import { APPROVAL_PRINCIPALS_HEADER } from '../src/automations/api-headers.ts';
import { flightCalendarFrom } from '../src/flight/campaign.ts';
import { executionRefusal, isNewExecutionMethod } from '../src/server/execution-guard.ts';
import { DEVELOPER_LIVE_HEADER, externalWalletRequestRefusal, isExternalStepWorkflow, issuesWalletRequest, loadedOwnerStepDeliveryRefusal } from '../src/workflow-runs/external-step.ts';
import { installSourceResolution } from './source-resolution.ts';
import { isFlightRecoveryMethod } from '../src/server/flight-access.ts';
import { orcaLiquidityResponse } from '../src/server/orca-liquidity-response.ts';

import { createSavedWorkflowStore, EXECUTED_WORKFLOW_RUN, validWorkflowId } from '../src/server/saved-workflow-store.ts';
import { validateSavedWorkflow, workflowOwner, WORKFLOW_OWNER_HEADER, type WorkflowOwner } from '../src/domain/saved-workflow.ts';
import { releaseResolvedArchiveAttention } from '../src/admin/support/attention-release.ts';
import { createOwnerHistory, MAX_AGE_MS, MAX_DELIVERIES, savedWorkflowDeleted, type HistoryDisposition, type HistoryKind } from '@defi-workflow-engine/cloud-runtime';
import { investigateNonceConflict, NONCE_CONFLICT_CODE, nonceConflictPacing, nonceConflictSubject, STABLE_ESCALATION_CODE,
  type NonceConflictPacing } from '../src/server/nonce-conflict.ts';
import { loadNonceConflict, markNonceConflictEscalated, peerAttempts, peersByTransaction, previousScan, recordNonceConflict } from '../src/server/nonce-conflict-store.ts';
import { reconcileDelayMs } from './reconcile-pacing.ts';
import { createPlatformFeeApi, executionRefOf } from './platform-fee-api.ts';

/** Methods that could put a transaction on any network. Observer (worker) transports reject them unconditionally. */
const SUBMISSION_METHODS = new Set(['sendTransaction', 'eth_sendRawTransaction', 'eth_sendTransaction',
  // BUILD-BITCOIN-WALLET-003: the broadcast of an owner-signed Bitcoin transaction (the `bitcoin-transfer` flow's only write).
  'bitcoin_sendRawTransaction']);
export function observeOnly(rpc: Rpc): Rpc {
  return (method, params, context) => SUBMISSION_METHODS.has(method) ? Promise.reject(new Error('WORKER_SUBMISSION_FORBIDDEN')) : rpc(method, params, context);
}

/**
 * BUILD-FLOFI-E2E-RELIABILITY-001 (MCP review): once a preview's deadline passes, the abandoned preview may not start another read on the
 * flow's shared, paced transport — so a preview nobody waits for cannot keep starving the reads of executions (begin, status, observe).
 * Reads already in flight finish on their own; nothing here can submit (the preview transport is observe-only as well).
 */
export function untilAborted(rpc: Rpc, signal: AbortSignal): Rpc {
  // P0 catalog reliability: the preview's signal also travels with each read, so a read already queued on the shared paced transport is dropped
  // when its turn comes (and stops retrying) once the preview is abandoned — not only reads started after the abort.
  // BUILD-FLOFI-PERFORMANCE-AND-ENGINEERING-OPTIMIZATION-002: one joined signal per caller signal (not one per read), so the reads of one
  // operation that carry their own cancellation still share an envelope on a coalescing transport (it groups reads by their signal).
  const joined = new WeakMap<AbortSignal, AbortSignal>();
  const join = (caller: AbortSignal): AbortSignal => {
    let both = joined.get(caller);
    if (!both) { both = AbortSignal.any([signal, caller]); joined.set(caller, both); }
    return both;
  };
  return (method, params, context) => signal.aborted ? Promise.reject(new Error('CLOUD_PREVIEW_TIMEOUT'))
    : rpc(method, params, { signal: context?.signal ? join(context.signal) : signal });
}
export function previewTransport(deps: FlowDeps, signal: AbortSignal): FlowDeps {
  const http = deps.http;
  const router = deps.router ? { router: { ...deps.router, destinationRpc: untilAborted(deps.router.destinationRpc, signal) } } : {};
  const universal = deps.universal ? { universal: { ...deps.universal, solanaRpc: untilAborted(deps.universal.solanaRpc, signal),
    evmRpcs: Object.fromEntries(Object.entries(deps.universal.evmRpcs).map(([chain, rpc]) => [chain, untilAborted(rpc, signal)])) } } : {};
  // Per-chain read clients (Aave supply, transfers, catalog liquidity) share the same paced transports (follow-up review).
  const chains = deps.chains ? { chains: { ...deps.chains, rpcs: Object.fromEntries(Object.entries(deps.chains.rpcs).map(([chain, rpc]) => [chain, untilAborted(rpc, signal)])) } } : {};
  // BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: the Jupiter Lend API builder starts no request for an abandoned preview either.
  const lendApi = deps.solanaLendingPorts?.jupiterLendApi;
  const lending = lendApi ? { solanaLendingPorts: { ...deps.solanaLendingPorts, jupiterLendApi: async (path: string, body: Readonly<Record<string, unknown>>) => {
    if (signal.aborted) throw new Error('CLOUD_PREVIEW_TIMEOUT');
    return lendApi(path, body);
  } } } : {};
  const lendingReads = { ...deps.solanaLendingReadRpc ? { solanaLendingReadRpc: untilAborted(deps.solanaLendingReadRpc, signal) } : {},
    ...deps.solanaLendingMarketsRpc ? { solanaLendingMarketsRpc: untilAborted(deps.solanaLendingMarketsRpc, signal) } : {} };
  return { ...deps, ...router, ...universal, ...chains, ...lending, ...lendingReads, rpc: untilAborted(deps.rpc, signal),
    ...http ? { http: async query => {
      if (signal.aborted) throw new Error('CLOUD_PREVIEW_TIMEOUT');
      return http(query, signal);
    } } : {},
    ...deps.quoteRpc ? { quoteRpc: untilAborted(observeOnly(deps.quoteRpc), signal) } : {} };
}

export type FlowResult = { ok: true; value: unknown } | { ok: false; code: string; correlationId?: string };
function flowResponse<T>(flow: FlowName, response: T): T {
  if (flow !== 'orca-liquidity' && flow !== 'orca-liquidity-mainnet' && flow !== 'solana-devnet-composition') return response;
  if (!response || typeof response !== 'object' || !('value' in response)) return response;
  return { ...response, value: orcaLiquidityResponse(response.value) };
}
export type BackendOptions = {
  readonly db: Database; readonly env: Readonly<Record<string, string | undefined>>; readonly logger: Logger; readonly tenantId: string;
  readonly holderId: string; readonly evidenceStore: EvidenceStore | null;
  /** Test seam: loopback MOCKED chains replace the network clients. Never used by the deployed entry point. */
  readonly rpc?: Partial<Record<FlowName, Rpc>>; readonly http?: JupiterHttp; readonly leaseTtlMs?: number; readonly busyRetries?: number;
  /**
   * BUILD-FLOFI-E2E-RELIABILITY-001: a read-only preview's total deadline (default 80 s). The developer API sets no preview cap of its own and
   * relies on it; MCP (45 s) and channels (≤ 60 s) stop waiting earlier. After it, the abandoned preview starts no further read.
   */
  readonly previewTimeoutMs?: number;
  /** Test seam (BUILD-ROUTER-001): the MOCKED destination chain and providers used with `rpc['crosschain-router']`. */
  readonly router?: FlowDeps['router'];
  /** Test seam (BUILD-JOURNEY-001): per-flow MOCKED destination chains when both Router networks run in one test. */
  readonly routers?: Partial<Record<FlowName, FlowDeps['router']>>;
  /** Test seam (BUILD-RH-002): the official asset catalog served from a committed fixture with `rpc[flow]`. */
  readonly catalog?: FlowDeps['catalog'];
  /** Test seam (BUILD-CROSSCHAIN-UNIVERSAL-001): the MOCKED in-process chains (five networks) and provider transport of `crosschain-universal`. */
  readonly universal?: FlowDeps['universal'];
  /** Test seam (BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001): the MOCKED Jupiter Lend API port used with `rpc['jupiter-lend']`. */
  readonly solanaLendingPorts?: Partial<Record<FlowName, NonNullable<FlowDeps['solanaLendingPorts']>>>;
};
const CODE = /^[A-Z][A-Z0-9_]{2,80}$/;
const requestIdentity = (request: HttpRequest) => betaIdentityFrom({
  [BETA_ACCOUNT_HEADER]: typeof request.headers[BETA_ACCOUNT_HEADER] === 'string' ? request.headers[BETA_ACCOUNT_HEADER] : undefined,
  [BETA_SESSION_HEADER]: typeof request.headers[BETA_SESSION_HEADER] === 'string' ? request.headers[BETA_SESSION_HEADER] : undefined,
});
/**
 * P0 catalog reliability: the preview caller's remaining budget in milliseconds (100–999999). The API stops the preview at the smaller of this
 * and its own limit, so it answers with a classified CLOUD_PREVIEW_TIMEOUT while the caller still waits instead of working for nobody.
 */
export const PREVIEW_DEADLINE_HEADER = 'x-flofi-deadline-ms';

export function createBackend(options: BackendOptions) {
  const { db, env, logger } = options;
  const betaPrincipal = (address: string): BetaPrincipal => ({ namespace: address.startsWith('0x') ? 'eip155' : 'solana', address });
  /** The service bearer authenticates the BFF, never its end user. Every private operation rechecks that user's durable authority. */
  async function betaRefusal(tenantId: string, identity: BetaRequestIdentity | null | undefined, address?: string | null): Promise<string | null> {
    const mode = betaAccessMode(env);
    if (mode === 'open') return null;
    if (mode !== 'beta') return 'BETA_ACCESS_CLOSED';
    if (!identity) return 'BETA_SESSION_REQUIRED';
    const { calendar } = flightCalendarFrom(env);
    if (!calendar) return 'BETA_CONFIGURATION_INVALID';
    const decision = await createBetaAccessStore({ db, tenantId }, calendar, env).require({ ...identity,
      ...address ? { principal: betaPrincipal(address) } : {}, now: Date.now() });
    return decision.ok ? null : decision.code;
  }
  /**
   * Live account session only. Used for observation/report/cancel of already-owned work so a revoked grant cannot orphan
   * a submitted transaction. Never grants new product or financial authority by itself.
   */
  async function betaSessionRefusal(tenantId: string, identity: BetaRequestIdentity | null | undefined): Promise<string | null> {
    const mode = betaAccessMode(env);
    if (mode === 'open') return null;
    if (!identity) return 'BETA_SESSION_REQUIRED';
    const live = await db.query(`SELECT 1 FROM flofi_account_sessions WHERE tenant_id = $1 AND session_id = $2 AND account_id = $3
      AND revoked_at IS NULL AND expires_at > now()`, [tenantId, identity.sessionId, identity.accountId]);
    return live.rowCount === 1 ? null : 'BETA_SESSION_REQUIRED';
  }
  async function betaMethodRefusal(tenantId: string, method: string, identity: BetaRequestIdentity | null | undefined,
    address?: string | null): Promise<string | null> {
    return isFlightRecoveryMethod(method) ? betaSessionRefusal(tenantId, identity) : betaRefusal(tenantId, identity, address);
  }
  /** Proven account wallets only — used after grant revocation so recovery cannot be borrowed by another signed-in account. */
  async function accountOwnsAddress(tenantId: string, accountId: string, address: string): Promise<boolean> {
    const principal = normalizePrincipal(address);
    if (!principal) return false;
    const namespace = principal.startsWith('0x') ? 'eip155' : 'solana';
    const owned = await db.query(`SELECT 1 WHERE EXISTS (
      SELECT 1 FROM flofi_account_wallets w WHERE w.tenant_id = $1 AND w.account_id = $2
        AND w.address = $4 AND w.ecosystem = CASE WHEN $3 = 'eip155' THEN 'EVM' ELSE 'SOLANA' END
      UNION ALL SELECT 1 FROM flofi_account_identities i WHERE i.tenant_id = $1 AND i.account_id = $2
        AND i.subject = $4 AND i.kind = CASE WHEN $3 = 'eip155' THEN 'EIP155' ELSE 'SOLANA' END)`,
    [tenantId, accountId, namespace, principal]);
    return owned.rowCount === 1;
  }
  async function betaFlowOwnerRefusal(flow: FlowName, method: string, args: readonly unknown[], tenantId: string,
    principal: string | null, betaIdentity?: BetaRequestIdentity | null): Promise<string | null> {
    const mode = betaAccessMode(env);
    // Open mode has no Flight identity. Closed and beta both re-bind recovery to the session account's proven wallets.
    if (mode === 'open') return null;
    const recovery = isFlightRecoveryMethod(method);
    if (mode === 'closed' && !recovery) return 'BETA_ACCESS_CLOSED';
    // The original flows do not all have a run-ownership policy. Bind both newly named owners and historical run owners to this same
    // account. This check also runs before an idempotent response can be replayed, even when a legacy BFF did not send a wallet header.
    const ownerArgument = ['simulate', 'begin', 'beginSwap', 'beginLiquidity', 'beginGasless', 'prepare', 'pendingNonce'].includes(method) ? args[1]
      : ['positions', 'inspect'].includes(method) ? args[0]
        : method === 'broadcast' && args[2] && typeof args[2] === 'object' ? (args[2] as { from?: unknown }).from : undefined;
    if (typeof ownerArgument === 'string' && normalizePrincipal(ownerArgument)) {
      if (recovery) {
        const session = await betaSessionRefusal(tenantId, betaIdentity);
        if (session) return session;
        if (!betaIdentity || !(await accountOwnsAddress(tenantId, betaIdentity.accountId, ownerArgument))) return 'BETA_WALLET_NOT_LINKED';
      } else {
        const refused = await betaRefusal(tenantId, betaIdentity, ownerArgument);
        if (refused) return refused;
      }
    }
    const runId = typeof args[0] === 'string' && FLOWS[flow].runId.test(args[0]) ? args[0] : null;
    if (runId) {
      const owner = (await createRunQueries(db, tenantId).getRun(runId))?.ownerAccount;
      if (owner) {
        if (principal && principal !== owner) return 'RUN_OWNER_MISMATCH';
        if (recovery) {
          const session = await betaSessionRefusal(tenantId, betaIdentity);
          if (session) return session;
          if (!betaIdentity || !(await accountOwnsAddress(tenantId, betaIdentity.accountId, owner))) return 'BETA_WALLET_NOT_LINKED';
          return null;
        }
        return betaRefusal(tenantId, betaIdentity, owner);
      }
    }
    return null;
  }
  // BUILD-FLOFI-MAINNET-PRODUCT-001: the deployment's network scope (the entry point passes `process.env` itself; a hosted one is always Mainnet-only).
  const scopeEnv = { ...process.env, ...env };
  const transports = new Map<FlowName, Omit<FlowDeps, 'mode' | 'env'>>(), services = new Map<string, FlowService>();
  /** One shared, paced transport per flow and process; tests substitute MOCKED chains. */
  const depsFor = (flow: FlowName, readOnly: boolean): FlowDeps => {
    const mode = flowMode(flow, env) === 'harness' ? 'harness' : 'live';
    let transport = transports.get(flow);
    if (!transport) {
      const override = options.rpc?.[flow];
      const router = options.routers?.[flow] ?? options.router;
      transport = flow === 'crosschain-universal' && options.universal ? { rpc: options.universal.evmRpcs['eip155:8453']!, universal: options.universal }
        : override ? { rpc: override, ...options.http ? { http: options.http } : {}, ...router ? { router } : {},
          ...options.catalog ? { catalog: options.catalog } : {}, ...options.solanaLendingPorts?.[flow] ? { solanaLendingPorts: options.solanaLendingPorts[flow] } : {} }
          : FLOWS[flow].transport(mode, env);
      transports.set(flow, transport);
    }
    const router = transport.router && readOnly ? { router: { ...transport.router, destinationRpc: observeOnly(transport.router.destinationRpc) } } : {};
    // BUILD-CROSSCHAIN-UNIVERSAL-001: every chain client of the universal router (five networks, Solana included) is observe-only in a worker.
    const universal = transport.universal && readOnly ? { universal: { ...transport.universal, solanaRpc: observeOnly(transport.universal.solanaRpc),
      evmRpcs: Object.fromEntries(Object.entries(transport.universal.evmRpcs).map(([chain, rpc]) => [chain, observeOnly(rpc)])) } } : {};
    // BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: a lending flow's separate discovery transport is observe-only in a worker as well.
    const lendingReads = readOnly ? { ...transport.solanaLendingReadRpc ? { solanaLendingReadRpc: observeOnly(transport.solanaLendingReadRpc) } : {},
      ...transport.solanaLendingMarketsRpc ? { solanaLendingMarketsRpc: observeOnly(transport.solanaLendingMarketsRpc) } : {} } : {};
    // BUILD-FLOFI-JUPITER-PERPS-HACKATHON-001: a worker's Perps API port can never reach the execute endpoint (the only call that submits).
    const perpsHttp = transport.jupiterPerpsHttp, perps = perpsHttp && readOnly ? { jupiterPerpsHttp: ((request: Parameters<typeof perpsHttp>[0]) =>
      request.path === '/transaction/execute' ? Promise.reject(new Error('JUPITER_PERPS_API_PATH_DENIED')) : perpsHttp(request)) } : {};
    return { ...transport, ...router, ...universal, ...lendingReads, ...perps, mode, env, rpc: readOnly ? observeOnly(transport.rpc) : transport.rpc };
  };
  function storage(flow: FlowName, tenantId: string): ExecutionStorage {
    const definition = FLOWS[flow], namespace = definition.namespace ?? flow;
    return { log: createPostgresLogStore({ db, tenantId, namespace, projector: definition.projector }),
      leases: createPostgresLeaseStore({ db, tenantId, namespace, busyCode: definition.busyCode, holderId: options.holderId,
        ...options.leaseTtlMs ? { ttlMs: options.leaseTtlMs } : {} }) };
  }
  /** `observer` services (workers) get a transport that cannot submit anything, whatever a handler does. */
  function service(flow: FlowName, tenantId: string, observer = false): FlowService {
    const key = `${tenantId}\0${flow}\0${observer}`;
    let value = services.get(key);
    if (!value) {
      // A composed flow receives exactly the storage of the flows it declares, in the same tenant (never another tenant or flow).
      const related = Object.fromEntries((FLOWS[flow].uses ?? []).map(name => [name, storage(name, tenantId)]));
      // BUILD-FLOFI-INTEGRATED-FEE-UX-POLISH-001: a step the owner runs through this flow for an open workflow run of this tenant is never charged on
      // its own (its workflow decides); a failed read answers "a step" (never charged).
      const workflowStep = (workflowHash: string) => options.db.transaction(async tx => {
        // Bounded: a slow answer is a refusal (the caller then treats it as a step: never charged).
        await tx.query("SET LOCAL statement_timeout = '2000'");
        return (await tx.query(`SELECT 1 FROM workflow_run_steps s JOIN workflow_runs w ON w.tenant_id = s.tenant_id AND w.run_id = s.run_id
          WHERE s.tenant_id = $1 AND s.flow = $2 AND s.workflow_hash = $3 AND s.state IN ('READY', 'AWAITING_OWNER', 'UNCERTAIN') AND w.state IN ('RUNNING', 'ATTENTION')
          LIMIT 1`, [tenantId, flow, workflowHash])).rowCount !== 0;
      });
      value = FLOWS[flow].create(storage(flow, tenantId), { ...depsFor(flow, observer), workflowStep }, related);
      services.set(key, value);
    }
    return value;
  }

  async function walletRequestRefusal(flow: FlowName, method: string, args: readonly unknown[], tenantId: string, principal: string | null, live: boolean,
    snapshot?: UniversalRecord) {
    const id = args[0];
    const issues = issuesWalletRequest(method);
    if ((!issues && method !== 'submitGasless') || typeof id !== 'string' || !FLOWS[flow].runId.test(id)) return null;
    const { rows: [run] } = await db.query<{ workflow_id: string; owner_account: string | null; created_at: Date }>(
      'SELECT workflow_id, owner_account, created_at FROM execution_runs WHERE tenant_id = $1 AND run_id = $2 AND flow = $3', [tenantId, id, flow]);
    if (!run) return null;
    const load = () => snapshot ? Promise.resolve(snapshot) : service(flow, tenantId).load(id);
    if (issues && isExternalStepWorkflow(run.workflow_id)) {
      if (principal && ((run.owner_account && run.owner_account !== principal) || (method !== 'handoff' && normalizePrincipal(args[1]) !== principal)))
        return 'RUN_OWNER_MISMATCH';
      const refusal = await externalWalletRequestRefusal(db, { tenantId, flow, executionId: id, workflowId: run.workflow_id, principal, live, record: await load() });
      if (refusal) return refusal;
    }
    // Some catalog reviews bind their wallet on the first begin. Apply the guard before that begin can return a request.
    const claimed = issues && method !== 'handoff' && typeof args[1] === 'string' ? normalizePrincipal(args[1].toLowerCase()) : null;
    const owner = run.owner_account ?? claimed;
    if (!owner || !owner.startsWith('0x') && flow !== 'crosschain-universal') return null;
    installSourceResolution();
    return loadedOwnerStepDeliveryRefusal(db, { tenantId, flow, owner,
      workflowId: run.workflow_id, createdAt: run.created_at, load });
  }

  /**
   * The server-action contract over HTTP. A BUSY run (another request or a worker observing it) is retried briefly.
   * BUILD-JOURNEY-001: `principal` is the wallet session the BFF verified; flows with an ownership policy refuse any call whose
   * principal is not the durable run's owner (or claims another owner) before the service is touched.
   */
  /**
   * BUILD-FLOFI-PRODUCT-RELIABILITY-REVENUE-001 (KAN-25): where the run a server action just created (`simulate`/`prepare`) started, from the
   * server-derived context only: the app page's Web Chat (a verified initiation reference) or Web Editor, or the approval page's own approval
   * (`approval-page-origin.ts`: exact reviewed workflow hash, the request's proven wallet is the run's owner and the approval's claimant), whatever
   * the owner's sharing choice. First record wins (`execution-origins.ts`); a failure is logged with a closed code and never changes the call's result.
   */
  async function recordCreatedOrigin(flow: FlowName, method: string, value: unknown, tenantId: string, context: OriginContext | null): Promise<void> {
    if (!context || (method !== 'simulate' && method !== 'prepare')) return;
    const runId = typeof value === 'object' && value !== null && typeof (value as { id?: unknown }).id === 'string' ? (value as { id: string }).id : null;
    if (!runId || !FLOWS[flow].runId.test(runId)) return;
    try {
      // Checked on the pool first (remembered once active); the write itself is bounded so it can never hold the financial response for long.
      if (!await revenueOriginsActive(options.db)) return;
      let created: { readonly origin: Parameters<typeof recordExecutionOrigin>[3]; readonly evidence: string } | null;
      if (context.surface === 'APPROVAL_PAGE') {
        const record = await service(flow, tenantId, true).load(runId);
        const stored = (await options.db.query<{ owner_account: string | null }>('SELECT owner_account FROM execution_runs WHERE tenant_id = $1 AND run_id = $2',
          [tenantId, runId])).rows[0]?.owner_account ?? null;
        const recordOwner = FLOWS[flow].ownership?.ownerOf(record) ?? (record as { review?: { account?: unknown } } | null)?.review?.account;
        installSourceResolution();
        const origin = await approvalPageOrigin(options.db, tenantId, { flow, runId, wallets: context.wallets ?? [], record, now: new Date(),
          owner: stored ?? (typeof recordOwner === 'string' ? recordOwner : null) });
        created = origin ? { origin, evidence: APPROVAL_PAGE_EVIDENCE } : null;
      } else created = WEB_SURFACE_ORIGINS[context.surface];
      if (!created) return;
      const { origin, evidence } = created;
      await options.db.transaction(async tx => { await tx.query("SET LOCAL statement_timeout = '2000'");
        await recordExecutionOrigin(tx, tenantId, { runId }, origin, 'CREATION', evidence); });
    } catch { logger.warn('execution_origin.not_recorded', { flow, action: method, code: 'EXECUTION_ORIGIN_NOT_RECORDED' }); }
  }

  // BUILD-FLOFI-PRODUCT-RELIABILITY-REVENUE-001 (completion): the platform fee's authorized basis, owner status, collection start and worker pass.
  const platformFees = createPlatformFeeApi({ db: options.db, env, tenantId: options.tenantId, logger,
    callFlow: (flow, method, args, principal, identity) => isFlowName(flow) ? callFlow(flow, method, args, options.tenantId, principal, identity as BetaRequestIdentity | null,
      false, null, true)
      : Promise.resolve({ ok: false, code: 'FLOW_NOT_FOUND' }),
    load: (flow, runId) => isFlowName(flow) ? service(flow, options.tenantId, true).load(runId) : Promise.reject(new Error('FLOW_NOT_FOUND')),
    invalidate: (flow, runId) => isFlowName(flow) ? service(flow, options.tenantId).call('invalidate', [runId]).then(value => ({ ok: true as const, value }),
      (error: unknown) => ({ ok: false as const, code: error instanceof Error && CODE.test(error.message) ? error.message : 'PLATFORM_FEE_SETTLEMENT_INVALIDATION_FAILED' }))
      : Promise.resolve({ ok: false as const, code: 'FLOW_NOT_FOUND' }),
    observe: (flow, runId) => isFlowName(flow) ? service(flow, options.tenantId, true).observe(runId).then(value => ({ ok: true as const, value }),
      () => ({ ok: false as const, code: 'PLATFORM_FEE_SETTLEMENT_OBSERVATION_FAILED' })) : Promise.resolve({ ok: false as const, code: 'FLOW_NOT_FOUND' }) });

  async function callFlow(flow: FlowName, method: string, args: readonly unknown[], tenantId = options.tenantId, principal: string | null = null,
    betaIdentity?: BetaRequestIdentity | null, developerLive = false, surface: OriginContext | null = null, feeCollector = false): Promise<FlowResult> {
    const refused = await betaMethodRefusal(tenantId, method, betaIdentity, principal);
    if (refused) return { ok: false, code: refused };
    const paused = isNewExecutionMethod(method) ? executionRefusal(env) : null;
    if (paused) return { ok: false, code: paused };
    const definition = FLOWS[flow], mode = flowMode(flow, env);
    if (method === 'mode') return { ok: true, value: mode };
    const spec = Object.hasOwn(definition.methods, method) ? definition.methods[method] : undefined;
    if (!spec || !spec.validate(args)) throw new HttpError(400, 'ARGUMENTS_INVALID');
    if (mode === 'off') return { ok: false, code: disabledCode(flow) };
    // BUILD-FLOFI-MAINNET-PRODUCT-001: a live test network keeps its history readable but starts nothing new in the public product. The MOCKED
    // loopback harness (never on a hosted deployment) is the isolated test fixture of the same engines.
    const refusal = mode === 'live' ? testNetworkFlowRefusal(flow, method, scopeEnv) : null;
    if (refusal) return { ok: false, code: refusal };
    const runId = typeof args[0] === 'string' && definition.runId.test(args[0]) ? args[0] : undefined;
    const ownerRefusal = await betaFlowOwnerRefusal(flow, method, args, tenantId, principal, betaIdentity);
    if (ownerRefusal) return { ok: false, code: ownerRefusal };
    // BUILD-BITCOIN-WALLET-003: a Bitcoin transfer run belongs to a FloFi account, never to a wallet principal. When the BFF forwards the verified
    // Flight identity, the account the call names must be that identity's account (the service then refuses any other account's run).
    const accountIndex = flow === 'bitcoin-transfer' ? BITCOIN_TRANSFER_ACCOUNT_ARGUMENT[method] : undefined;
    if (accountIndex !== undefined && betaIdentity && args[accountIndex] !== betaIdentity.accountId) return { ok: false, code: 'ACCOUNT_SESSION_MISMATCH' };
    // BUILD-FLOFI-PRODUCT-RELIABILITY-REVENUE-001 (completion): a fee settlement transfer moves only inside the attempt the ledger opened.
    if (/-mainnet-transfer$|^solana-transfer$/.test(flow)) {
      const settlementCode = await platformFees.settlementRefusal(method, args, feeCollector);
      if (settlementCode) return { ok: false, code: settlementCode };
    }
    const ownership = definition.ownership;
    if (ownership) {
      try { await assertRunOwnership(ownership.policy, method, args, principal, async id => ownership.ownerOf(await service(flow, tenantId).load(id))); }
      catch (error) {
        const code = error instanceof Error && CODE.test(error.message) ? error.message : definition.unavailableCode;
        if (code === 'RUN_OWNER_MISMATCH') logger.warn('flow.ownership_refused', { flow, action: method, run_id: runId });
        if (flow === 'crosschain-universal') return reportUniversalFailure(error, method, fields => logger.warn('bridge.operation_failed', fields));
        return { ok: false, code };
      }
    }
    return withSpan(logger, 'flow.call', { tenant_id: tenantId, flow, action: method, run_id: runId }, async () => {
      for (let attempt = 0; ; attempt++) {
        try {
          // The recipient guard and the service's locked begin must evaluate the same Review.
          const snapshot = flow === 'crosschain-universal' && method === 'begin' && runId
            ? await service(flow, tenantId).load(runId) as UniversalRecord : undefined;
          if (snapshot && args[3] !== undefined && args[3] !== snapshot.review.commitment) return { ok: false, code: 'UNIVERSAL_REVIEW_CHANGED' } as const;
          const walletRefusal = await walletRequestRefusal(flow, method, args, tenantId, principal, developerLive, snapshot);
          if (walletRefusal) return { ok: false, code: walletRefusal } as const;
          const boundArgs = snapshot && args.length === 3 ? [...args, snapshot.review.commitment] : args;
          const value = await service(flow, tenantId).call(method, boundArgs);
          await recordCreatedOrigin(flow, method, value, tenantId, surface);
          await platformFees.recordReviewedFee(flow, method, args, value, tenantId);
          return { ok: true, value } as const;
        }
        catch (error) {
          const code = error instanceof Error && CODE.test(error.message) ? error.message : definition.unavailableCode;
          if (code === definition.busyCode && attempt < (options.busyRetries ?? 12)) { await new Promise(resolve => setTimeout(resolve, Math.min(1_000, 100 * 2 ** attempt))); continue; }
          if (!(error instanceof Error && CODE.test(error.message))) logger.warn('flow.unclassified_error', { flow, action: method, run_id: runId });
          if (flow === 'crosschain-universal') return reportUniversalFailure(error, method, fields => logger.warn('bridge.operation_failed', fields));
          // BUILD-FLOFI-E2E-RELIABILITY-001: a refusal is an HTTP 200 with `{ ok: false, code }`, so `flow.call` alone logged it as "ok" and the
          // 2026-11-01 Base swap refusals were invisible in production logs. The classified code only (never arguments, accounts or amounts).
          logger.info('flow.refused', { flow, action: method, run_id: runId, code });
          return { ok: false, code } as const;
        }
      }
    });
  }

  /**
   * BUILD-MCP-001: the flow's unchanged simulation on an observe-only transport and a per-call run log (`preview.ts`). It writes
   * nothing durable and binds nothing to the account argument, so no ownership policy applies: there is no run to own.
   *
   * P0 catalog reliability (2026-11-07, Arbitrum WETH → USDC): five identical-flow previews started within 12 s each waited 39–48 s on the
   * flow's one shared, paced read transport (a lone preview takes 3–4 s warm, ~11 s cold), long after the BFF (30 s) had stopped waiting.
   * Three rules now keep a preview nobody waits for from delaying the one somebody does:
   * - identical concurrent previews (same flow, purpose and arguments) share ONE computation (a preview persists nothing, so sharing is safe);
   * - a computation is abandoned as soon as every caller has gone (`options.signal`: the HTTP caller disconnected), and its queued reads are
   *   dropped by the paced transport instead of being sent;
   * - its deadline is the caller's own (`options.deadlineMs`), never longer than the process limit (`previewTimeoutMs`, default 80 s).
   */
  const inflightPreviews = new Map<string, { readonly result: Promise<FlowResult>; waiters: number; settled: boolean; readonly abandon: (code: string) => void }>();
  async function previewFlow(flow: FlowName, args: readonly unknown[], purpose: PreviewPurpose = 'SIMULATION',
    callOptions: { readonly signal?: AbortSignal; readonly deadlineMs?: number; readonly betaIdentity?: BetaRequestIdentity | null } = {}): Promise<FlowResult> {
    const refused = await betaRefusal(options.tenantId, callOptions.betaIdentity);
    if (refused) return { ok: false, code: refused };
    return computePreview(flow, args, purpose, callOptions);
  }
  async function computePreview(flow: FlowName, args: readonly unknown[], purpose: PreviewPurpose = 'SIMULATION',
    callOptions: { readonly signal?: AbortSignal; readonly deadlineMs?: number; readonly betaIdentity?: BetaRequestIdentity | null } = {}): Promise<FlowResult> {
    if (purpose !== 'SIMULATION' && purpose !== 'QUOTE' && purpose !== 'SLIPPAGE') return { ok: false, code: 'ARGUMENTS_INVALID' };
    if (purpose === 'SLIPPAGE' && flow !== 'jupiter-swap') return { ok: false, code: 'PREVIEW_SLIPPAGE_NOT_AVAILABLE' };
    const definition = FLOWS[flow], method = PREVIEW_METHODS[flow];
    if (purpose === 'QUOTE' && flow !== 'jupiter-swap' && !definition.quote) return { ok: false, code: 'PREVIEW_QUOTE_NOT_AVAILABLE' };
    if (!method) return { ok: false, code: 'PREVIEW_NOT_AVAILABLE' };
    const jupiterMarket = purpose !== 'SIMULATION' && flow === 'jupiter-swap';
    const validate = definition.methods[method]!.validate;
    const valid = jupiterMarket
      ? (args.length === 1 || purpose === 'QUOTE' && args.length === 2 && normalizePrincipal(args[1]) !== null) && validate([args[0], UNIVERSAL_QUOTE_SUBJECTS.SOLANA])
      : validate(args) && (purpose !== 'QUOTE' || !definition.quote || args.length === 1);
    if (!valid) throw new HttpError(400, 'ARGUMENTS_INVALID');
    // BUILD-BITCOIN-CROSSCHAIN-004-COMPLETION (P03): a Bitcoin-origin preview is computed for a FloFi account (argument 0, as `callFlow` reads it): with a
    // verified Flight identity it must be that identity's account.
    if (flow === 'bitcoin-transfer' && callOptions.betaIdentity && args[BITCOIN_TRANSFER_ACCOUNT_ARGUMENT[method]!] !== callOptions.betaIdentity.accountId)
      return { ok: false, code: 'ACCOUNT_SESSION_MISMATCH' };
    const mode = flowMode(flow, env);
    if (mode === 'off') return { ok: false, code: disabledCode(flow) };
    const refusal = mode === 'live' ? testNetworkPreviewRefusal(flow, scopeEnv) : null;
    if (refusal) return { ok: false, code: refusal };
    if (callOptions.signal?.aborted) return { ok: false, code: 'CLOUD_PREVIEW_ABANDONED' };
    const limit = options.previewTimeoutMs ?? 80_000;
    const deadlineMs = callOptions.deadlineMs === undefined ? limit : Math.max(1, Math.min(limit, callOptions.deadlineMs));
    // Keep accepting the deployed Jupiter preview shape during independent rollouts. Its market computation uses
    // only the workflow, so the legacy address does not affect quote coalescing or reach the provider.
    const previewArgs = jupiterMarket ? args.slice(0, 1) : args;
    let key: string | null;
    try { key = `${flow}\0${purpose}\0${createHash('sha256').update(JSON.stringify(previewArgs)).digest('hex')}`; } catch { key = null; }
    let shared = key ? inflightPreviews.get(key) : undefined;
    if (shared) logger.info('flow.preview_coalesced', { flow, action: method, purpose });
    else {
      const abandoned = new AbortController();
      // Why the computation stopped before answering: every caller left (ABANDONED) or the last one's own deadline passed (TIMEOUT).
      let stopCode = 'CLOUD_PREVIEW_ABANDONED';
      // The computation runs at most to the process limit; each caller stops waiting at its own deadline, and the computation is abandoned
      // as soon as no caller waits any more (whatever the reason), so a caller that joins later never inherits an earlier caller's deadline.
      const result = withSpan(logger, 'flow.preview', { flow, action: method, purpose }, async (): Promise<FlowResult> => {
        // BUILD-FLOFI-E2E-RELIABILITY-001: a preview reads only (its storage is per call and discarded), so a deadline that stops waiting is safe.
        // Paced public RPC reads with retries could otherwise hold one preview for minutes, past every caller's own deadline (/api/mcp hit 300 s).
        let timer: ReturnType<typeof setTimeout> | undefined;
        const deadline = new Promise<FlowResult>(resolve => { timer = setTimeout(() => {
          // Resolved before the abort below, so the race reports the timeout (not the abandonment the abort also signals).
          resolve({ ok: false, code: 'CLOUD_PREVIEW_TIMEOUT' });
          abandoned.abort();
          logger.warn('flow.preview_timeout', { flow, action: method, deadline_ms: limit });
        }, limit); });
        const gone = new Promise<FlowResult>(resolve => abandoned.signal.addEventListener('abort', () => resolve({ ok: false, code: stopCode }), { once: true }));
        try {
          // Inside the try: a transport that cannot be built (e.g. an invalid RPC URL) is this preview's classified refusal, never a rejection.
          const deps = previewTransport(depsFor(flow, true), abandoned.signal);
          const compute = async (): Promise<FlowResult> => {
            if (purpose === 'SIMULATION') return { ok: true, value: await definition.create(previewStorage(), deps, {}).call(method, args) };
            if (purpose === 'SLIPPAGE') return { ok: true, value: await jupiterSlippagePreview(args[0], deps.http) };
            const quote = definition.quote;
            if (quote) return { ok: true, value: await measureQuoteRpc(() => quote(args[0] as SemanticWorkflow, deps),
              metrics => logger.info('flow.quote_rpc', { flow, ...metrics })) };
            return { ok: true, value: await jupiterQuotePreview(args[0], deps) };
          };
          return await Promise.race([deadline, gone, compute()]);
        }
        catch (error) {
          if (abandoned.signal.aborted) return { ok: false, code: stopCode };
          if (!(error instanceof Error && CODE.test(error.message))) logger.warn('flow.unclassified_error', { flow, action: method });
          if (flow === 'crosschain-universal') return reportUniversalFailure(error, method, fields => logger.warn('bridge.operation_failed', fields));
          // BUILD-FLOFI-POST-257-HOTFIX-001: a Router no-route keeps its code and carries the providers' closed refusal codes.
          const failed = error instanceof Error && CODE.test(error.message) ? error.message : definition.unavailableCode, refusals = routeRefusalsFor(failed, error);
          return { ok: false, code: failed, ...refusals ? { refusals } : {} } as const;
        }
        finally { clearTimeout(timer); }
      });
      const entry = { result, waiters: 0, settled: false, abandon: (code: string) => {
        // Removed at once, so no later caller joins a computation that is being abandoned.
        if (key && inflightPreviews.get(key) === entry) inflightPreviews.delete(key);
        stopCode = code;
        abandoned.abort();
      } };
      shared = entry;
      if (key) inflightPreviews.set(key, entry);
      const settle = () => { entry.settled = true; if (key && inflightPreviews.get(key) === entry) inflightPreviews.delete(key); };
      // Both outcomes handled: this bookkeeping can never become an unhandled rejection.
      result.then(settle, settle);
    }
    const entry = shared;
    entry.waiters++;
    return new Promise<FlowResult>(resolve => {
      let left = false;
      // Each caller stops waiting at its own deadline (the timer fires only after `leave` exists).
      const timer = setTimeout(() => {
        logger.warn('flow.preview_timeout', { flow, action: method, deadline_ms: deadlineMs });
        leave({ ok: false, code: 'CLOUD_PREVIEW_TIMEOUT' });
      }, deadlineMs);
      const leave = (answer: FlowResult | null) => {
        if (left) return;
        left = true; clearTimeout(timer); callOptions.signal?.removeEventListener('abort', onAbort);
        entry.waiters--;
        if (entry.waiters === 0 && !entry.settled) {
          const timedOut = answer?.ok === false && answer.code === 'CLOUD_PREVIEW_TIMEOUT';
          if (!timedOut) logger.info('flow.preview_abandoned', { flow, action: method });
          entry.abandon(timedOut ? 'CLOUD_PREVIEW_TIMEOUT' : 'CLOUD_PREVIEW_ABANDONED');
        }
        resolve(answer ?? { ok: false, code: 'CLOUD_PREVIEW_ABANDONED' });
      };
      const onAbort = () => leave(null);
      callOptions.signal?.addEventListener('abort', onAbort, { once: true });
      // Every caller gets its own copy; a result that cannot be copied is never shared by reference.
      entry.result.then(value => { let copy: FlowResult; try { copy = structuredClone(value); } catch { copy = { ok: false, code: definition.unavailableCode }; } leave(copy); },
        () => leave({ ok: false, code: definition.unavailableCode }));
    });
  }

  const idempotency = (tenantId: string) => createIdempotencyStore({ db, tenantId });
  const queries = (tenantId: string) => createRunQueries(db, tenantId);
  const runIdOf = (value: string | undefined) => { if (!value || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(value)) throw new HttpError(400, 'RUN_ID_INVALID'); return value; };
  /** BUILD-JOURNEY-001: the wallet session principal the BFF verified (absent for operator calls made with the bearer token alone). */
  const principalOf = (request: HttpRequest) => {
    const raw = request.headers[WALLET_PRINCIPAL_HEADER];
    if (raw === undefined) return null;
    const principal = normalizePrincipal(raw);
    if (!principal) throw new HttpError(400, 'WALLET_PRINCIPAL_INVALID');
    return principal;
  };
  const indexPrincipal = (request: HttpRequest) => {
    const raw = request.headers[WORKFLOW_OWNER_HEADER];
    if (raw === undefined) return principalOf(request);
    const owner = workflowOwner(raw);
    if (!owner) throw new HttpError(400, 'WALLET_PRINCIPAL_INVALID');
    return owner.address;
  };
  /** A run is visible to a principal only when it is that wallet's run; operator calls (no principal) see the tenant. */
  const visibleRun = async (request: HttpRequest, runId: string) => {
    const run = await queries(options.tenantId).getRun(runId), principal = indexPrincipal(request);
    if (!run || principal !== null && run.ownerAccount !== principal) throw new HttpError(404, 'RUN_NOT_FOUND');
    return run;
  };
  const integerParam = (value: string | null) => value === null ? null : /^-?\d{1,9}$/.test(value) ? Number(value) : NaN;
  const wrap = (handler: (request: HttpRequest, match: RegExpExecArray) => Promise<HttpResponse>) => async (request: HttpRequest, match: RegExpExecArray) => {
    try {
      const principal = indexPrincipal(request), identity = requestIdentity(request);
      const flowMatch = request.path.match(/^\/v1\/flows\/[a-z-]{1,40}\/([A-Za-z]{1,40})$/);
      // An owner's read of a fee (and of an open collection) stays available like any run read.
      const recoveryPath = (flowMatch !== null && isFlightRecoveryMethod(flowMatch[1]!)) || request.path.startsWith('/v1/runs') || request.path === '/v1/platform-fees/status';
      // Recovery surfaces need a live session only. Every other private route still rechecks the Flight grant.
      const checkAccess = () => recoveryPath
        ? betaSessionRefusal(options.tenantId, identity)
        : betaRefusal(options.tenantId, identity, principal);
      const refused = request.path.startsWith('/v1/previews/') ? await withSpan(logger, 'flow.preview_access', {}, async () => {
        const code = await checkAccess();
        return code ? { ok: false as const, code } : { ok: true as const, code: null };
      }).then(decision => decision.code) : await checkAccess();
      if (refused) return { status: 403, body: { ok: false, code: refused } };
      // Tenant-wide operator reads remain available in open mode. During beta/closed the API bearer alone cannot enumerate any wallet's data.
      if (betaAccessMode(env) !== 'open' && request.path.startsWith('/v1/runs')) {
        if (!principal) return { status: 403, body: { ok: false, code: 'BETA_WALLET_REQUIRED' } };
        if (!identity || !(await accountOwnsAddress(options.tenantId, identity.accountId, principal)))
          return { status: 403, body: { ok: false, code: 'BETA_WALLET_NOT_LINKED' } };
      }
      const selected = request.headers[APPROVAL_PRINCIPALS_HEADER];
      if (betaAccessMode(env) === 'beta' && selected) {
        if (typeof selected !== 'string') throw new HttpError(400, 'WALLET_PRINCIPAL_INVALID');
        const wallets = selected.split(',').map(value => workflowOwner(value.trim()));
        if (wallets.length > 2 || wallets.some(wallet => !wallet)) throw new HttpError(400, 'WALLET_PRINCIPAL_INVALID');
        for (const wallet of wallets) {
          const denied = recoveryPath
            ? await betaSessionRefusal(options.tenantId, identity)
            : await betaRefusal(options.tenantId, identity, wallet!.address);
          if (denied) return { status: 403, body: { ok: false, code: denied } };
        }
      }
      return await handler(request, match);
    }
    catch (error) {
      if (error instanceof HttpError) throw error;
      if (error instanceof Error && /^(CURSOR_INVALID|LIMIT_INVALID)$/.test(error.message)) throw new HttpError(400, error.message);
      throw error;
    }
  };

  async function executedWorkflow(id: string, owner: WorkflowOwner, tenantId: string) {
    const runs = await db.query<{ run_id: string; flow: string }>(`SELECT run_id,flow FROM execution_runs er
      WHERE tenant_id=$1 AND owner_account=$2 AND workflow_id=$3 AND ${EXECUTED_WORKFLOW_RUN}
      ORDER BY updated_at DESC,run_id DESC LIMIT 100`, [tenantId, owner.address, id]);
    for (const row of runs.rows) {
      if (!isFlowName(row.flow)) continue;
      try {
        const raw = await service(row.flow, tenantId, true).load(row.run_id) as { workflow?: unknown; review?: { workflow?: unknown; account?: string }; prepared?: { workflow?: unknown }; reviews?: { workflow?: unknown }[] };
        const recordOwner = FLOWS[row.flow].ownership?.ownerOf(raw) ?? raw.review?.account;
        if (typeof recordOwner !== 'string' || (owner.namespace === 'eip155' ? recordOwner.toLowerCase() : recordOwner) !== owner.address) continue;
        const workflow = validateSavedWorkflow(raw.workflow ?? raw.review?.workflow ?? raw.prepared?.workflow ?? raw.reviews?.[0]?.workflow);
        if (workflow.workflowId === id) return { workflowId: id, name: null, workflow, version: null };
      } catch { /* Historical records without valid canonical IR cannot be offered for reopening. */ }
    }
    return null;
  }

  async function callWorkflows(method: string, args: readonly unknown[], owner: WorkflowOwner | null, tenantId = options.tenantId,
    betaIdentity?: BetaRequestIdentity | null): Promise<FlowResult> {
    const refused = await betaRefusal(tenantId, betaIdentity, owner?.address);
    if (refused) return { ok: false, code: refused };
    if (!owner || !workflowOwner(`${owner.namespace}:${owner.address}`)) return { ok: false, code: 'WALLET_SESSION_REQUIRED' };
    const store = createSavedWorkflowStore(db, tenantId, owner);
    try {
      if (method === 'list' && args.length === 0) {
        const list = await store.list(), items = [];
        for (const item of list.items) if (item.saved || await executedWorkflow(item.workflowId, owner, tenantId)) items.push(item);
        return { ok: true, value: { ...list, items } };
      }
      if (method === 'save' && args.length === 1) return { ok: true, value: await store.save(args[0]) };
      if (method === 'get' && args.length === 1 && validWorkflowId(args[0])) {
        const saved = await store.get(args[0]);
        if (saved) return { ok: true, value: saved };
        const document = await executedWorkflow(args[0], owner, tenantId);
        return document ? { ok: true, value: document } : { ok: false, code: 'WORKFLOW_NOT_FOUND' };
      }
      return { ok: false, code: 'WORKFLOW_INVALID' };
    } catch (error) { return { ok: false, code: error instanceof Error && CODE.test(error.message) ? error.message : 'WORKFLOW_UNAVAILABLE' }; }
  }

  async function callHistory(method: 'change' | 'disposition', args: readonly unknown[], owner: WorkflowOwner | null,
    betaIdentity?: BetaRequestIdentity | null): Promise<HistoryDisposition> {
    const refused = await betaRefusal(options.tenantId, betaIdentity, owner?.address);
    if (refused) throw new Error(refused);
    if (!owner || !workflowOwner(`${owner.namespace}:${owner.address}`)) return { ok: false, code: 'RUN_NOT_FOUND' };
    const [kind, id, action] = args;
    if (!['EXECUTION_RUN','WORKFLOW_RUN','SAVED_WORKFLOW'].includes(kind as string) || typeof id !== 'string' ||
      method === 'disposition' && args.length !== 2 || method === 'change' && (args.length !== 3 || !['DELETE','ARCHIVE'].includes(action as string)))
      return { ok: false, code: 'HISTORY_INVALID' };
    if (method === 'change' && env.FLOFI_OWNER_HISTORY === 'read-only') return { ok: false, code: 'HISTORY_READ_ONLY' };
    const history = createOwnerHistory(db, options.tenantId);
    return method === 'disposition' ? history.disposition(owner.address, kind as HistoryKind, id) : history.change(owner.address, kind as HistoryKind, id, action as 'DELETE' | 'ARCHIVE');
  }
  const routes: Route[] = [
    { method: 'POST', name: 'owner-history', pattern: /^\/v1\/owner-history\/(change|disposition)$/, handler: wrap(async (request, match) => {
      const owner = workflowOwner(request.headers[WORKFLOW_OWNER_HEADER]);
      if (!owner) throw new HttpError(401, 'WALLET_SESSION_REQUIRED');
      const body = request.body as { args?: unknown } | null;
      if (!body || !Array.isArray(body.args) || Object.keys(body).length !== 1) throw new HttpError(400, 'HISTORY_INVALID');
      return { status: 200, body: await callHistory(match[1] as 'change' | 'disposition', body.args, owner, requestIdentity(request)) };
    }) },
    { method: 'POST', name: 'workflows', pattern: /^\/v1\/workflows\/(list|get|save)$/, handler: wrap(async (request, match) => {
      const owner = workflowOwner(request.headers[WORKFLOW_OWNER_HEADER]);
      if (!owner) throw new HttpError(401, 'WALLET_SESSION_REQUIRED');
      const body = request.body as { args?: unknown } | null;
      if (!body || !Array.isArray(body.args) || Object.keys(body).length !== 1) throw new HttpError(400, 'WORKFLOW_INVALID');
      const method = match[1]!, args = body.args;
      if (method !== 'save') return { status: 200, body: await callWorkflows(method, args, owner, options.tenantId, requestIdentity(request)) };
      const key = request.headers['idempotency-key'];
      if (typeof key !== 'string') throw new HttpError(400, 'IDEMPOTENCY_KEY_REQUIRED');
      const scope = 'workflows/save', hash = requestHash(scope, [owner, ...args]), store = idempotency(options.tenantId);
      const claim = await store.begin(scope, key, hash);
      if (claim.kind === 'REPLAY') {
        const id = (claim.response as { value?: { workflowId?: unknown } } | null)?.value?.workflowId;
        if (validWorkflowId(id) && await savedWorkflowDeleted(db, options.tenantId, owner.address, id))
          return { status: 200, body: { ok: false, code: 'WORKFLOW_NOT_FOUND' } };
        return { status: 200, body: claim.response };
      }
      if (claim.kind === 'CONFLICT') throw new HttpError(409, 'IDEMPOTENCY_KEY_REUSED');
      if (claim.kind === 'IN_PROGRESS') throw new HttpError(409, 'IDEMPOTENCY_IN_PROGRESS');
      const result = await callWorkflows(method, args, owner, options.tenantId, requestIdentity(request));
      if (result.ok) await store.complete(scope, key, hash, result); else await store.release(scope, key, hash);
      return { status: 200, body: result };
    }) },
    { method: 'POST', name: 'flow', pattern: /^\/v1\/flows\/([a-z-]{1,40})\/([A-Za-z]{1,40})$/, handler: wrap(async (request, match) => {
      const flow = match[1]!, method = match[2]!;
      if (!isFlowName(flow)) throw new HttpError(404, 'FLOW_NOT_FOUND');
      const body = request.body as { args?: unknown } | null;
      if (!body || typeof body !== 'object' || !Array.isArray(body.args) || Object.keys(body).length !== 1) throw new HttpError(400, 'ARGUMENTS_INVALID');
      const args = body.args, tenantId = options.tenantId, key = request.headers['idempotency-key'], principal = principalOf(request);
      const mutates = method !== 'mode' && FLOWS[flow].methods[method]?.mutates === true;
      const identity = requestIdentity(request), paused = isNewExecutionMethod(method) ? executionRefusal(env) : null;
      if (paused) return { status: 403, body: { ok: false, code: paused } };
      const ownerRefusal = await betaFlowOwnerRefusal(flow, method, args, tenantId, principal, identity);
      if (ownerRefusal) return { status: 403, body: { ok: false, code: ownerRefusal } };
      const developerLive = request.headers[DEVELOPER_LIVE_HEADER] === 'enabled';
      // BUILD-FLOFI-PRODUCT-RELIABILITY-REVENUE-001: set only by FloFi's own server (this API requires its bearer token), from server-held facts.
      const surface = originContextOf(request.headers);
      if (typeof key !== 'string' || !mutates) return { status: 200, body: flowResponse(flow, await callFlow(flow, method, args, tenantId, principal, identity, developerLive, surface)) };
      // The principal is part of the request identity: a key replayed under another wallet session is a conflict, never a replay.
      const scope = `flows/${flow}/${method.toLowerCase()}`, hash = requestHash(scope, principal === null ? args : [{ principal }, ...args]), store = idempotency(tenantId);
      let claim;
      try { claim = await store.begin(scope, key, hash); } catch (error) { if ((error as Error).message === 'IDEMPOTENCY_KEY_INVALID') throw new HttpError(400, 'IDEMPOTENCY_KEY_INVALID'); throw error; }
      if (claim.kind === 'REPLAY') {
        const code = await walletRequestRefusal(flow, method, args, tenantId, principal, developerLive);
        return { status: 200, body: code ? { ok: false, code } : flowResponse(flow, claim.response) };
      }
      if (claim.kind === 'CONFLICT') throw new HttpError(409, 'IDEMPOTENCY_KEY_REUSED');
      if (claim.kind === 'IN_PROGRESS') throw new HttpError(409, 'IDEMPOTENCY_IN_PROGRESS');
      let result: FlowResult;
      try { result = await callFlow(flow, method, args, tenantId, principal, identity, developerLive, surface); } catch (error) { await store.release(scope, key, hash).catch(() => undefined); throw error; }
      const response = flowResponse(flow, result);
      if (response.ok) await store.complete(scope, key, hash, response); else await store.release(scope, key, hash);
      return { status: 200, body: response };
    }) },
    // BUILD-FLOFI-PRODUCT-RELIABILITY-REVENUE-001 (completion): one execution's platform fee for its own wallet, and the start of its collection.
    { method: 'POST', name: 'platform-fee.status', pattern: /^\/v1\/platform-fees\/status$/, handler: wrap(async request => {
      const ref = executionRefOf((request.body as { execution?: unknown } | null)?.execution), principal = principalOf(request);
      if (!ref) throw new HttpError(400, 'ARGUMENTS_INVALID');
      if (!principal) throw new HttpError(401, 'WALLET_PRINCIPAL_REQUIRED');
      return { status: 200, body: await platformFees.status(ref, principal) };
    }) },
    { method: 'POST', name: 'platform-fee.settle', pattern: /^\/v1\/platform-fees\/settle$/, handler: wrap(async request => {
      const ref = executionRefOf((request.body as { execution?: unknown } | null)?.execution), principal = principalOf(request);
      if (!ref) throw new HttpError(400, 'ARGUMENTS_INVALID');
      if (!principal) throw new HttpError(401, 'WALLET_PRINCIPAL_REQUIRED');
      const paused = executionRefusal(env);
      if (paused) return { status: 403, body: { ok: false, code: paused } };
      // BUILD-FLOFI-INTEGRATED-FEE-UX-POLISH-001: the separate payment is retired; the route answers its closed refusal (it opens nothing).
      return { status: 200, body: await platformFees.settle(ref, principal) };
    }) },
    // BUILD-MCP-001: read-only simulation previews (no run, no idempotency record: nothing durable happens).
    { method: 'POST', name: 'preview', pattern: /^\/v1\/previews\/([a-z-]{1,40})$/, handler: wrap(async (request, match) => {
      const flow = match[1]!;
      if (!isFlowName(flow)) throw new HttpError(404, 'FLOW_NOT_FOUND');
      const body = request.body as { args?: unknown; purpose?: unknown } | null;
      if (!body || typeof body !== 'object' || !Array.isArray(body.args) || Object.keys(body).some(key => !['args', 'purpose'].includes(key)) ||
        body.purpose !== undefined && body.purpose !== 'SIMULATION' && body.purpose !== 'QUOTE' && body.purpose !== 'SLIPPAGE') throw new HttpError(400, 'ARGUMENTS_INVALID');
      // P0 catalog reliability: the caller's remaining budget (the BFF sends its own attempt timeout) bounds the preview; a disconnect abandons it.
      const budget = request.headers[PREVIEW_DEADLINE_HEADER];
      const deadlineMs = typeof budget === 'string' && /^[1-9][0-9]{2,5}$/.test(budget) ? Number(budget) : undefined;
      const availability = { ...(request.signal ? { signal: request.signal } : {}), ...(deadlineMs === undefined ? {} : { deadlineMs }) };
      // The HTTP wrapper already checked a principal-free request. A principal-bound request keeps both existing checks.
      const purpose = body.purpose as PreviewPurpose | undefined;
      // The identity also binds a Bitcoin-origin preview to its account (`computePreview`).
      const result = indexPrincipal(request) ? await previewFlow(flow, body.args, purpose, { ...availability, betaIdentity: requestIdentity(request) })
        : await computePreview(flow, body.args, purpose, { ...availability, betaIdentity: requestIdentity(request) });
      return { status: 200, body: result };
    }) },
    { method: 'GET', name: 'runs', pattern: /^\/v1\/runs$/, handler: wrap(async request => {
      const limit = integerParam(request.query.get('limit')), flow = request.query.get('flow');
      if (flow !== null && !isFlowName(flow)) throw new HttpError(400, 'FLOW_INVALID');
      // A wallet session sees only its own runs.
      // Flow-scoped readers also drive composition reconciliation; archiving only hides the main history, never those operational reads.
      // V2-QA-016: the Dashboard's Execution History asks for execution activity only (`history=submitted`); every other reader is unchanged.
      const submittedOnly = flow === null && request.query.get('history') === 'submitted';
      return { status: 200, body: { ok: true, value: await queries(options.tenantId).listRuns(request.query.get('cursor'), limit, { owner: indexPrincipal(request), flow,
        includeArchived: flow !== null, submittedOnly }) } };
    }) },
    { method: 'GET', name: 'run', pattern: /^\/v1\/runs\/([^/]+)$/, handler: wrap(async (request, match) => {
      const runId = runIdOf(match[1]);
      const principal = indexPrincipal(request);
      // KAN-31 (FIX-02): only the owner's History asks for its single-card run summaries (`view=history`). Every other caller of this route
      // (MCP and Developer execution reads through `findOwnedRun`) keeps execution records only, exactly as before.
      const history = request.query.get('view') === 'history';
      const value = principal && history && runId.startsWith('wfr_') ? await queries(options.tenantId).getOwnerWorkflowAttempt(runId, principal)
        : await visibleRun(request, runId);
      if (!value) throw new HttpError(404, 'RUN_NOT_FOUND');
      return { status: 200, body: { ok: true, value } };
    }) },
    { method: 'GET', name: 'run.record', pattern: /^\/v1\/runs\/([^/]+)\/record$/, handler: wrap(async (request, match) => {
      const run = await visibleRun(request, runIdOf(match[1]));
      if (!isFlowName(run.flow)) throw new HttpError(404, 'FLOW_NOT_FOUND');
      return { status: 200, body: flowResponse(run.flow, { ok: true, value: await service(run.flow, options.tenantId, true).load(run.runId) }) };
    }) },
    { method: 'GET', name: 'run.journal', pattern: /^\/v1\/runs\/([^/]+)\/journal$/, handler: wrap(async (request, match) => {
      const runId = runIdOf(match[1]), q = queries(options.tenantId);
      await visibleRun(request, runId);
      return { status: 200, body: { ok: true, value: await q.journal(runId, integerParam(request.query.get('after')), integerParam(request.query.get('limit'))) } };
    }) },
    { method: 'GET', name: 'run.evidence', pattern: /^\/v1\/runs\/([^/]+)\/evidence$/, handler: wrap(async (request, match) => {
      const runId = runIdOf(match[1]), q = queries(options.tenantId);
      await visibleRun(request, runId);
      const items = await q.evidence(runId), store = options.evidenceStore;
      const value = await Promise.all(items.map(async item => {
        if (!store || store.id !== item.storeId) return { ...item, verified: false, content: null };
        const bytes = await readVerifiedEvidence(store, item);
        return { ...item, verified: true, content: JSON.parse(new TextDecoder().decode(bytes)) as unknown };
      }));
      return { status: 200, body: { ok: true, value } };
    }) },
  ];

  const payload = (item: Parameters<WorkHandler>[0]) => {
    const flow = item.payload.namespace, runId = item.payload.runId;
    if (typeof flow !== 'string' || !isFlowName(flow) || typeof runId !== 'string' || !FLOWS[flow].runId.test(runId) || item.runId !== runId) return null;
    return { flow, runId, definition: FLOWS[flow] };
  };
  const failure = (error: unknown) => error instanceof Error && CODE.test(error.message) ? error.message : 'WORK_HANDLER_FAILED';

  /**
   * BUILD-FLOFI-RECONCILIATION-PRIVACY-UX-001 (P0): the read client a nonce-conflict investigation uses for `chainId` — the flow's own
   * observe-only transport (no submission method can pass `observeOnly`). The investigation checks `eth_chainId` itself.
   */
  const investigationRpc = (flow: FlowName, chainId: string): Rpc | null => {
    const deps = depsFor(flow, true), client = deps.universal?.evmRpcs[`eip155:${chainId}`] ?? deps.chains?.rpcs[`eip155:${chainId}`] ?? deps.rpc;
    return client ? observeOnly(client) : null; // per-chain clients are not wrapped by depsFor: wrap whichever is used
  };
  /**
   * Investigates the run's conflicted attempt (read-only: chain reads and tenant-scoped database reads, one diagnostic row written) and returns
   * how the worker should pace the next check. Null when the record has no investigable conflict or the investigation itself failed — the
   * caller then keeps the worker's ordinary backoff. It never changes the run, its attempts or its outcome.
   */
  async function investigateConflict(flow: FlowName, tenantId: string, record: unknown, log: Parameters<WorkHandler>[2]): Promise<NonceConflictPacing | null> {
    const subject = nonceConflictSubject(flow, record);
    const rpc = subject ? investigationRpc(flow, subject.chainId) : null;
    if (!subject || !rpc) return null;
    try {
      const at = new Date(), [stored, peers] = await Promise.all([loadNonceConflict(db, tenantId, subject.runId, subject.attemptId), peerAttempts(db, tenantId, subject)]);
      const report = await investigateNonceConflict({ rpc: (method, params) => rpc(method, params), subject, peers, previousScan: previousScan(stored),
        candidatePeers: hashes => peersByTransaction(db, tenantId, subject, hashes) });
      const tracked = await recordNonceConflict(db, tenantId, subject, report, at);
      // A failed read keeps the stored report, but paces like the failure it was (the worker's normal backoff).
      const effective = report.classification === 'INSUFFICIENT_CHAIN_EVIDENCE' ? report : tracked.report;
      const pacing = nonceConflictPacing({ ...effective, ownHashRecorded: subject.ownHashRecorded === true }, { stableObservations: tracked.stableObservations,
        firstObservedAt: tracked.firstObservedAt, classification: tracked.classification }, at);
      log.info('reconcile.nonce_conflict', { flow, run_id: subject.runId, attempt_id: subject.attemptId, classification: report.classification,
        stored_classification: tracked.classification, proof_complete: tracked.report.proofComplete, stable_observations: tracked.stableObservations,
        evidence_fingerprint: tracked.report.evidenceFingerprint.slice(0, 16), next_delay_ms: pacing.delayMs, escalate: pacing.escalate });
      return pacing;
    } catch (error) {
      log.warn('reconcile.nonce_conflict_failed', { flow, run_id: subject.runId, error_code: failure(error) });
      return null;
    }
  }

  /** Read-only observation of an attempt that may have reached the network. Never submits; never touches PREPARED. */
  const reconcile: WorkHandler = async (item, complete, log) => {
    // All retry paths, including a disabled flow and transient failures, must leave unresolved BTC runs sweepable.
    const settle: typeof complete = decision => {
      if (item.payload.namespace === 'bitcoin-transfer' && decision.outcome === 'RETRY' &&
          (item.deliveries >= MAX_DELIVERIES - 1 || Date.now() + decision.delayMs - item.createdAt.getTime() >= MAX_AGE_MS)) {
        log.info('reconcile.renewed', { flow: 'bitcoin-transfer', run_id: item.runId, delivery: item.deliveries });
        return complete({ outcome: 'DONE' });
      }
      return complete(decision);
    };
    const target = payload(item);
    if (!target) { await settle({ outcome: 'DEAD', reason: 'WORK_PAYLOAD_INVALID' }); return; }
    const { flow, runId, definition } = target;
    if (flowMode(flow, env) === 'off') { await settle({ outcome: 'RETRY', delayMs: 300_000, reason: disabledCode(flow) }); return; }
    const leases = storage(flow, item.tenantId).leases, svc = service(flow, item.tenantId, true);
    let conflict: { record: unknown; reason: string } | null = null;
    try {
      await leases.hold(runId, async () => {
        // Re-checked under the run lease: a stale item cannot act on an attempt created after it was queued.
        const record = await svc.load(runId);
        if (!definition.needsObservation(record)) { await settle({ outcome: 'DONE' }); return; }
        const next = await svc.observe(runId) as { error?: string | null; verdict?: string; phase?: string; source?: { confirmedAt?: string } | null;
          observation?: { outcome: string; reason: string }; progress?: { status?: string } | null };
        const pending = definition.needsObservation(next);
        log.info('reconcile.observed', { flow, run_id: runId, reconciliation_state: next.verdict ?? null, error_code: next.error ?? null,
          observation_outcome: next.observation?.outcome ?? null, observation_reason: next.observation?.reason ?? null, still_pending: pending });
        const reason = next.observation?.reason ?? next.error ?? 'OBSERVATION_PENDING';
        // P0: a nonce conflict is investigated after the run lease is released (its reads can take a while and change nothing in the run).
        if (pending && NONCE_CONFLICT_CODE.test(next.error ?? '')) { conflict = { record: next, reason }; return; }
        // A run that only waits for the chains (a confirming transaction, a bridge in flight, a delivery awaiting finality) is observed at the
        // settlement cadence, so it reconciles within seconds of its evidence becoming final instead of after a backoff of up to ten minutes.
        const delayMs = reconcileDelayMs({ outcome: next.observation?.outcome, phase: next.phase, settlingSince: next.source?.confirmedAt,
          deliveries: item.deliveries, createdAt: item.createdAt, now: Date.now(),
          // BUILD-BITCOIN-WALLET-003: a Bitcoin transfer already in a block is observed at the Bitcoin confirmation cadence until final; one not yet
          // in a block (mempool, not visible, unknown outcome; possibly for days at a low fee rate) the first day at the backoff, then hourly.
          reason: flow === 'bitcoin-transfer' && pending ? next.progress?.status === 'CONFIRMED' ? 'BITCOIN_TRANSFER_AWAITING_CONFIRMATIONS' : 'BITCOIN_TRANSFER_UNCONFIRMED'
            : next.error });
        // BUILD-BITCOIN-WALLET-003: an unresolved Bitcoin transfer outlives any one work item's budget (a dropped transaction stays unresolved until a
        // conflicting spend is final). Before the item would be dead-lettered, it ends DONE and the sweeper re-creates a fresh reconcile item from the
        // run's durable `needs_observation`: observation continues with the browser closed. Nothing is rebroadcast; only the owner can resend.
        await settle(pending ? { outcome: 'RETRY', delayMs, reason } : { outcome: 'DONE' });
      });
      if (conflict) {
        const { record, reason } = conflict as { record: unknown; reason: string };
        const pacing = await investigateConflict(flow, item.tenantId, record, log);
        // Settled back under the run lease, as every other observation is: if the run changed while it was investigated (an API observation, a
        // wallet report, a later attempt), the decision is stale and the run is simply checked again at the normal cadence. Escalation only
        // flags the run for an operator (outcome stays UNKNOWN); a resumed check observes it again and, with unchanged evidence (the stability
        // count is kept), stops again after that one check.
        await leases.hold(runId, async () => {
          const unchanged = JSON.stringify(nonceConflictSubject(flow, await svc.load(runId))) === JSON.stringify(nonceConflictSubject(flow, record));
          if (!unchanged) { await settle({ outcome: 'RETRY', delayMs: backoffMs(item.deliveries), reason }); return; }
          if (pacing?.escalate) {
            const subject = nonceConflictSubject(flow, record)!;
            if (await settle({ outcome: 'DEAD', reason: STABLE_ESCALATION_CODE })) await markNonceConflictEscalated(db, item.tenantId, subject.runId, subject.attemptId, new Date());
            return;
          }
          await settle({ outcome: 'RETRY', delayMs: pacing?.delayMs ?? backoffMs(item.deliveries), reason });
        });
      }
    } catch (error) {
      const code = failure(error);
      if (code === definition.busyCode || code === 'EXECUTION_LEASE_LOST') { await settle({ outcome: 'RETRY', delayMs: 2_000, reason: code }); return; }
      // Stored state that fails validation is never acted on; it needs an operator.
      if (/CORRUPT/.test(code)) { log.error('reconcile.state_corrupt', { flow, run_id: runId, error_code: code }); await settle({ outcome: 'DEAD', reason: code }); return; }
      if (flow === 'bitcoin-transfer') { await settle({ outcome: 'RETRY', delayMs: backoffMs(item.deliveries), reason: code }); return; }
      throw error;
    }
  };
  /** Copies the reconciled Evidence Bundle export to the EvidenceStore and records its integrity metadata. */
  const archive: WorkHandler = async (item, settle, log) => {
    const target = payload(item);
    if (!target) { await settle({ outcome: 'DEAD', reason: 'WORK_PAYLOAD_INVALID' }); return; }
    const store = options.evidenceStore;
    if (!store) { await settle({ outcome: 'RETRY', delayMs: 600_000, reason: 'EVIDENCE_STORE_NOT_CONFIGURED' }); return; }
    const record = await service(target.flow, item.tenantId, true).load(target.runId), evidence = target.definition.evidence(record);
    if (!evidence) { await settle({ outcome: 'DONE' }); return; }
    const stored = await archiveEvidence(store, evidence.bytes);
    await queries(item.tenantId).recordEvidence(target.runId, { ...stored, bundleHash: evidence.bundleHash, storeId: store.id,
      environment: evidence.environment, outcome: evidence.outcome });
    log.info('evidence.archived', { flow: target.flow, run_id: target.runId, evidence_sha256: stored.sha256, byte_length: stored.byteLength });
    // BUILD-FLOFI-EXECUTION-RECONCILIATION-002: a flag that only stopped archive tasks set is released once the bundle is archived (audited, narrow).
    // Advisory: a failed release never fails the archive; the historical repair (`release-attention`) applies the same predicate later.
    try { if (await releaseResolvedArchiveAttention(db, item.tenantId, target.runId, item.id)) log.info('evidence.attention_released', { run_id: target.runId, basis: 'EVIDENCE_ARCHIVED_AFTER_ARCHIVE_STOP' }); }
    catch { log.warn('evidence.attention_release_failed', { run_id: target.runId }); }
    await settle({ outcome: 'DONE' });
  };

  /** Shared with the optional API route families; service authentication stays in the HTTP server, user authorization stays here. */
  const protectRoutes = (extra: readonly Route[]): Route[] => extra.map(route => ({ ...route, handler: wrap(route.handler) }));
  const authorizeBeta = (identity: BetaRequestIdentity | null | undefined, principal?: string | null) => betaRefusal(options.tenantId, identity, principal);
  return { routes, protectRoutes, authorizeBeta, callFlow, callWorkflows, callHistory, previewFlow, service, storage, platformFees,
    handlers: { reconcile, 'evidence.archive': archive } as Record<string, WorkHandler> };
}
export type Backend = ReturnType<typeof createBackend>;
