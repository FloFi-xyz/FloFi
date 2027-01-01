// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-MCP-001: the gateway's view of the deployment's runtime (BUILD-CLOUD-PARITY-001 `flow-runtime.ts`), never a second one.
 *
 *   remote        previews and reads go to the Flofi API (bearer `API_AUTH_TOKEN`, server-to-server only)
 *   embedded      the same backend composition inside this function, on PostgreSQL
 *   local         development: previews, status and evidence fail closed (MCP_CLOUD_RUNTIME_REQUIRED) — local services keep
 *                 file journals, which the gateway must not read or write; use FLOFI_RUNTIME=embedded with a database
 *   unconfigured  hosted without a runtime: CLOUD_RUNTIME_NOT_CONFIGURED
 *
 * Reads are always made AS the owning wallet (`owner`), which comes from the operator's grant for the credential, never from
 * a tool argument; the runtime answers `null` for any run that wallet does not own.
 */
import type { FlowName } from '../../backend/flows.ts';
import type { PreviewPurpose } from '../../backend/preview.ts';
import type { DelegationFacts } from '../workflow-runs/authorization-plan.ts';
import type { UserFundedFacts } from '../workflow-runs/execution-groups.ts';
import { currentBetaIdentity } from '../flight/beta-context.ts';
import { CLOUD_API_DEADLINE_EXCEEDED, listCloudRuns, listOwnerRuns, type CloudRunSummary, type OwnerRunSummary } from '../server/cloud-api-client.ts';
import { cloudFlow, cloudFlowMode, cloudPreview, cloudRun, cloudRunJournal, cloudRuns, flowRuntimeKind, type CloudJournalPage, type CloudRun, type EmbeddedRuntime,
  type FlowRuntimeKind, type FlowRuntimeMode } from '../server/flow-runtime.ts';
import { budgetTransport, DeadlineError, isDeadlineError, MCP_UPSTREAM_TIMEOUTS, withinBudget, type RequestBudget } from './deadline.ts';

type Env = Readonly<Record<string, string | undefined>>;
export type Result<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly code: string };
export type EvidenceRecord = { readonly bundleHash: string; readonly environment: string; readonly outcome: string; readonly content: unknown };
export type ClosedDestinations = { readonly review: readonly string[]; readonly sign: readonly string[] };
export type McpRuntime = {
  readonly kind: FlowRuntimeKind;
  /**
   * BUILD-FLOFI-MARKET-INTELLIGENCE-MULTICHAIN-001: registers the official catalogs a stored strategy names before it is recomposed
   * (`verifyHandoff`), so a catalog token's proposal made on another instance reproduces here. Absent: only what this process registered.
   */
  readonly prepareCatalogs?: (strategy: unknown) => Promise<boolean | void>;
  /** The flow's enablement on this deployment; `null` when it cannot be known here (local). */
  readonly mode: (flow: FlowName) => Promise<FlowRuntimeMode | null>;
  /**
   * BUILD-MCP-002: the flow's own owner-execution switch (`info.executionEnabled`, e.g. a mainnet flow whose Simulate/Review are on
   * but whose owner execution needs a separate opt-in). Only called for flows that expose `info`; `null` when unknown.
   * BUILD-BITCOIN-CROSSCHAIN-004-COMPLETION: `bitcoinOriginBridge` (the `bitcoin-transfer` flow only) is the deployment's Bitcoin-origin activation
   * switch (`GRYLOO_BITCOIN_ORIGIN_BRIDGE`), read, never set, here.
   */
  readonly info?: (flow: FlowName) => Promise<{ readonly executionEnabled: boolean; readonly networks?: readonly string[]; readonly bitcoinOriginBridge?: boolean; /** BUILD-FLOFI-AVALANCHE-001 (`crosschain-universal`): networks a bridge may not be reviewed, or signed, towards on this deployment. */ readonly closedDestinations?: ClosedDestinations } | null>;
  readonly preview: (flow: FlowName, args: readonly unknown[], purpose?: PreviewPurpose, signal?: AbortSignal) => Promise<Result<unknown>>;
  readonly run: (runId: string, owner: string) => Promise<Result<CloudRun | null>>;
  readonly journal: (runId: string, owner: string, after: number | null, limit: number) => Promise<Result<CloudJournalPage | null>>;
  /** The evidence the flow derives from its durable record (`FLOWS[flow].evidence`), read with the owner's read-only `status`. */
  readonly evidence: (flow: FlowName, runId: string, owner: string) => Promise<Result<EvidenceRecord | null>>;
  /**
   * BUILD-FLOFI-PERFORMANCE-AND-ENGINEERING-OPTIMIZATION-002: the evidence `evidence` would return for a run whose durable record (`record`'s
   * value) this request has just read as its owner: derived from that record, with no second read of it. Present only where `record` and
   * `evidence` read the same durable record (the flow's read-only `status`), so the answer is the one `evidence` gives for that same record.
   * Nothing is kept: it is a pure derivation, never a cache. A runtime that changes what `record` or `evidence` reads must not offer it; where it
   * is absent the caller reads `evidence` as before.
   */
  readonly evidenceOfRecord?: (flow: FlowName, record: unknown) => Promise<Result<EvidenceRecord | null>>;
  /** BUILD-MCP-002: one wallet's most recent runs of one flow (owner-scoped). */
  readonly runs?: (flow: FlowName, owner: string) => Promise<Result<readonly CloudRunSummary[]>>;
  /**
   * BUILD-FLOFI-UNIVERSAL-CHANNELS-001: one page of a wallet's runs across every flow (owner-scoped, the Dashboard history read). Absent
   * where the deployment has no cross-flow history read (a local or embedded runtime): history is then reported unavailable, never empty.
   */
  readonly history?: (owner: string, cursor: string | null) => Promise<Result<OwnerRunPage>>;
  /**
   * BUILD-MCP-002: the flow's durable record of one run, read as its owner, for SERVER-SIDE checks only (the reviewed workflow's hash).
   * It contains executable material and is never returned to an MCP client.
   */
  readonly record?: (flow: FlowName, runId: string, owner: string) => Promise<Result<unknown>>;
  /**
   * BUILD-CHAT-E2E-001: whether this deployment runs multi-step workflows (`FLOFI_WORKFLOW_RUNS=enabled`) and its delegated-execution facts
   * (null: delegation not enabled; otherwise its capability mode and why it cannot sign here, e.g. DELEGATED_SIGNER_UNAVAILABLE). Absent:
   * sequences are not enabled.
   */
  readonly sequences?: () => Promise<SequenceFacts>;
};
export type OwnerRunPage = { readonly items: readonly OwnerRunSummary[]; readonly next: string | null };
/** BUILD-FLOFI-UNIVERSAL-WORKFLOW-002: `userFunded` — the deployment's user-funded execution facts (null where not described). */
export type SequenceFacts = { readonly enabled: boolean; readonly delegation: DelegationFacts; readonly userFunded?: UserFundedFacts | null };

const REQUIRED: Result<never> = { ok: false, code: 'MCP_CLOUD_RUNTIME_REQUIRED' };
async function evidenceOf(flow: FlowName, record: Result<unknown> | null): Promise<Result<EvidenceRecord | null>> {
  if (!record) return REQUIRED;
  if (!record.ok) return record;
  const { FLOWS } = await import('../../backend/flows.ts');
  const evidence = FLOWS[flow].evidence(record.value);
  if (!evidence) return { ok: true, value: null };
  return { ok: true, value: { bundleHash: evidence.bundleHash, environment: evidence.environment, outcome: evidence.outcome,
    content: JSON.parse(new TextDecoder().decode(evidence.bytes)) as unknown } };
}

const names = (value: unknown): value is readonly string[] => Array.isArray(value) && value.every(item => typeof item === 'string');
const closedOf = (value: unknown): value is ClosedDestinations => Boolean(value) && typeof value === 'object' && names((value as ClosedDestinations).review) && names((value as ClosedDestinations).sign);
const infoOf = (flow: FlowName, result: { ok: boolean; value?: unknown } | null) => {
  const value = result?.ok ? result.value as { executionEnabled?: unknown; classifierConfigured?: unknown; networks?: unknown; bitcoinOriginBridge?: unknown; closedDestinations?: unknown } | null : null;
  return value && typeof value.executionEnabled === 'boolean' ? { executionEnabled: value.executionEnabled && (flow !== 'bitcoin-transfer' || value.classifierConfigured === true),
    ...(Array.isArray(value.networks) && value.networks.every(n => typeof n === 'string') ? { networks: value.networks as string[] } : {}),
    ...flow === 'crosschain-universal' && closedOf(value.closedDestinations) ? { closedDestinations: value.closedDestinations } : {},
    ...flow === 'bitcoin-transfer' ? { bitcoinOriginBridge: value.bitcoinOriginBridge === true } : {} } : null;
};

/**
 * The deployment's runtime through the existing selection (`flow-runtime.ts`). With a request `budget` (the MCP gateway always passes
 * one) every remote call carries the budget's signal and bounded attempts, and the whole runtime is wrapped in `boundedRuntime`;
 * without one the behaviour is unchanged for the other surfaces that share this runtime.
 */
export function deploymentRuntime(env: Env = process.env, budget?: RequestBudget): McpRuntime {
  if (budget) return boundedRuntime(budgetedDeploymentRuntime(env, budget), budget);
  return {
    kind: flowRuntimeKind(env),
    mode: flow => cloudFlowMode(flow, env),
    info: async flow => infoOf(flow, await cloudFlow<unknown>(flow, 'info', [], { env })),
    preview: async (flow, args, purpose, signal) => await cloudPreview(flow, args, { env, ...(purpose ? { purpose } : {}),
      ...(signal ? { signal } : {}) }) ?? REQUIRED,
    run: async (runId, owner) => await cloudRun(runId, owner, { env }) ?? REQUIRED,
    journal: async (runId, owner, after, limit) => await cloudRunJournal(runId, owner, after, limit, { env }) ?? REQUIRED,
    evidence: async (flow, runId, owner) => evidenceOf(flow, await cloudFlow(flow, 'status', [runId], { env, principal: owner })),
    evidenceOfRecord: (flow, record) => evidenceOf(flow, { ok: true, value: record }),
    runs: async (flow, owner) => await cloudRuns(flow, owner, env) ?? REQUIRED,
    ...flowRuntimeKind(env) === 'remote' ? { history: (owner: string, cursor: string | null) => listOwnerRuns(owner, { env, cursor }) } : {},
    record: async (flow, runId, owner) => await cloudFlow<unknown>(flow, 'status', [runId], { env, principal: owner }) ?? REQUIRED,
    sequences: async () => (await import('../workflow-runs/facts.ts')).sequenceFacts(env),
  };
}

/**
 * MCP: the remote runtime's calls with the request's deadline. Reads (deployment facts, status, owner-scoped runs) get one short attempt
 * cap and at most two attempts; a preview gets one attempt (a second attempt after a slow preview could only end past the budget).
 * The remote client stops retrying once the budget ends, and every fetch is aborted with it (`budgetTransport`).
 */
function budgetedDeploymentRuntime(env: Env, budget: RequestBudget): McpRuntime {
  const transport = budgetTransport(budget), kind = flowRuntimeKind(env);
  const cap = (ms: number) => Math.max(1, Math.min(ms, budget.remaining()));
  const read = () => ({ env, transport, timeoutMs: cap(MCP_UPSTREAM_TIMEOUTS.read), maxAttempts: 2 });
  const ended = () => new DeadlineError(budget.ended() === 'CLIENT_CLOSED' ? 'MCP_REQUEST_CANCELLED' : 'MCP_REQUEST_TIMEOUT');
  /** The remote client's deadline answer, as the gateway's code (never a domain failure such as "not found" or "off"). */
  const checked = <T>(result: Result<T>): Result<T> => !result.ok && result.code === CLOUD_API_DEADLINE_EXCEEDED ? { ok: false, code: ended().code } : result;
  const fact = <T>(result: Result<T> | null): Result<T> | null => { if (result && !result.ok && result.code === CLOUD_API_DEADLINE_EXCEEDED) throw ended(); return result; };
  return {
    kind,
    // Same fail-closed reading as `cloudFlowMode` (any runtime failure is `off`), except that a deadline is never read as `off`.
    mode: async flow => {
      const result = fact(await cloudFlow<unknown>(flow, 'mode', [], read()));
      return result === null ? null : result.ok && (result.value === 'live' || result.value === 'harness') ? result.value : 'off';
    },
    info: async flow => infoOf(flow, fact(await cloudFlow<unknown>(flow, 'info', [], read()))),
    preview: async (flow, args, purpose, signal) => checked<unknown>(await cloudPreview(flow, args, { env, transport,
      ...(purpose ? { purpose } : {}), ...(signal ? { signal } : {}), timeoutMs: cap(MCP_UPSTREAM_TIMEOUTS.preview), maxAttempts: 1 }) ?? REQUIRED),
    // The same per-read cap as every other upstream read (never the client's 30 s default, which outlived the tool's own cap).
    run: async (runId, owner) => checked<CloudRun | null>(await cloudRun(runId, owner, { env, transport, timeoutMs: cap(MCP_UPSTREAM_TIMEOUTS.read) }) ?? REQUIRED),
    journal: async (runId, owner, after, limit) => checked<CloudJournalPage | null>(await cloudRunJournal(runId, owner, after, limit,
      { env, transport, timeoutMs: cap(MCP_UPSTREAM_TIMEOUTS.read) }) ?? REQUIRED),
    evidence: async (flow, runId, owner) => checked(await evidenceOf(flow, await cloudFlow(flow, 'status', [runId], { ...read(), principal: owner }))),
    // The same derivation over the record `record` already read with the request's deadline (an answered record is never a deadline answer).
    evidenceOfRecord: (flow, record) => evidenceOf(flow, { ok: true, value: record }),
    // `cloudRuns` takes no transport: the remote read is made here with the same client, so it carries the deadline too.
    runs: async (flow, owner) => checked<readonly CloudRunSummary[]>(kind === 'remote' ? await listCloudRuns(flow, owner, { env, transport, timeoutMs: cap(MCP_UPSTREAM_TIMEOUTS.read), signal: budget.signal })
      : await cloudRuns(flow, owner, env) ?? REQUIRED),
    ...kind === 'remote' ? { history: async (owner: string, cursor: string | null) => checked<OwnerRunPage>(await listOwnerRuns(owner,
      { env, transport, cursor, timeoutMs: cap(MCP_UPSTREAM_TIMEOUTS.read), signal: budget.signal })) } : {},
    record: async (flow, runId, owner) => checked<unknown>(await cloudFlow<unknown>(flow, 'status', [runId], { ...read(), principal: owner }) ?? REQUIRED),
    sequences: async () => (await import('../workflow-runs/facts.ts')).sequenceFacts(env),
  };
}

/** The classified code of a runtime call the budget cut short. */
const timedOut = (error: unknown): Result<never> => ({ ok: false, code: isDeadlineError(error) ? error.code : 'MCP_UPSTREAM_TIMEOUT' });
/**
 * Any runtime (remote, embedded, a test's) with every call bounded by the request budget and its per-operation cap. An embedded call
 * cannot be cancelled: the wrapper stops WAITING for it (its result, if any, is discarded); embedded previews and reads are read-only
 * and observe-only, so nothing durable depends on that late result. A `Result` method that times out returns the classified code; a
 * deployment fact (`mode`, `info`, `sequences`) throws it, so no caller can read a timeout as "off" or "not enabled".
 */
export function boundedRuntime(runtime: McpRuntime, budget: RequestBudget): McpRuntime {
  const { read, preview } = MCP_UPSTREAM_TIMEOUTS;
  const bounded = <T>(capMs: number, call: () => Promise<Result<T>>): Promise<Result<T>> => withinBudget(budget, capMs, call).catch(error => {
    if (isDeadlineError(error)) return timedOut(error);
    throw error;
  });
  // The official catalog preparation keeps its own loader timeouts (and recomposition refuses as temporary when it does not finish).
  return {
    ...runtime.prepareCatalogs ? { prepareCatalogs: runtime.prepareCatalogs } : {},
    kind: runtime.kind,
    mode: flow => withinBudget(budget, read, () => runtime.mode(flow)),
    ...runtime.info ? { info: (flow: FlowName) => withinBudget(budget, read, () => runtime.info!(flow)) } : {},
    preview: (flow, args, purpose, signal) => bounded(preview, () => runtime.preview(flow, args, purpose, signal)),
    run: (runId, owner) => bounded(read, () => runtime.run(runId, owner)),
    journal: (runId, owner, after, limit) => bounded(read, () => runtime.journal(runId, owner, after, limit)),
    evidence: (flow, runId, owner) => bounded(read, () => runtime.evidence(flow, runId, owner)),
    // A derivation from a record this request already holds: no upstream call to bound.
    ...runtime.evidenceOfRecord ? { evidenceOfRecord: (flow: FlowName, record: unknown) => runtime.evidenceOfRecord!(flow, record) } : {},
    ...runtime.runs ? { runs: (flow: FlowName, owner: string) => bounded(read, () => runtime.runs!(flow, owner)) } : {},
    ...runtime.history ? { history: (owner: string, cursor: string | null) => bounded(read, () => runtime.history!(owner, cursor)) } : {},
    ...runtime.record ? { record: (flow: FlowName, runId: string, owner: string) => bounded(read, () => runtime.record!(flow, runId, owner)) } : {},
    ...runtime.sequences ? { sequences: () => withinBudget(budget, read, () => runtime.sequences!()) } : {},
  };
}

/**
 * BUILD-FLOFI-PERFORMANCE-AND-ENGINEERING-OPTIMIZATION-002: the same runtime for ONE request, reading each deployment fact (a flow's mode, its
 * info, the sequence facts) at most once. One tool call asks for the same fact several times (the catalog and the review both read a flow's
 * mode; every step of a workflow reads its flow's mode and info), and each ask was its own remote read.
 *
 * Only facts that take no principal are remembered, and only inside the object this call returns: the gateway builds one per request, so
 * nothing is shared between requests, principals or wallets, and a fact the operator changes is seen by the next request. Owner-scoped reads
 * (runs, records, evidence, journals, history, previews) are never remembered. A read that fails is forgotten at once, so the next ask reads
 * again as it did before; asks that overlap share the one read in flight, and its outcome. A flow read as `off`, or a fact read as unknown, is
 * not kept either: that is also how a failed read answers, so the next ask reads again.
 */
export function requestFacts(runtime: McpRuntime): McpRuntime {
  const memo = new Map<string, Promise<unknown>>();
  // `definite`: only an answer that states the fact is kept. `off` and `null` are also what a failed read looks like here (the runtimes read
  // any upstream failure as `off`), so they are forgotten: the next ask reads again, exactly as it did before this memo existed.
  const once = <T>(key: string, read: () => Promise<T>, definite: (value: T) => boolean): Promise<T> => {
    const held = memo.get(key) as Promise<T> | undefined;
    if (held) return held;
    const reading = (async () => read())(), forget = () => { if (memo.get(key) === reading) memo.delete(key); };
    memo.set(key, reading);
    reading.then(value => { if (!definite(value)) forget(); }, forget);
    return reading;
  };
  return { ...runtime,
    mode: flow => once(`mode:${flow}`, () => runtime.mode(flow), mode => mode === 'live' || mode === 'harness'),
    ...runtime.info ? { info: (flow: FlowName) => once(`info:${flow}`, () => runtime.info!(flow), info => info !== null) } : {},
    ...runtime.sequences ? { sequences: () => once('sequences', () => runtime.sequences!(), facts => facts !== null && facts !== undefined) } : {} };
}

/**
 * The same runtime, remembering the first failed owner-scoped read (`runs`, `run`, `record`). A status view built from it can then say
 * that its run list is INCOMPLETE instead of presenting a read failure (a timeout above all) as "no runs".
 */
export function observeRuntime(runtime: McpRuntime): { readonly runtime: McpRuntime; readonly failure: () => string | null } {
  let failure: string | null = null;
  const seen = <T>(result: Result<T>): Result<T> => { if (!result.ok) failure ??= result.code; return result; };
  return { failure: () => failure, runtime: { ...runtime,
    run: async (runId, owner) => seen(await runtime.run(runId, owner)),
    ...runtime.runs ? { runs: async (flow: FlowName, owner: string) => seen(await runtime.runs!(flow, owner)) } : {},
    ...runtime.record ? { record: async (flow: FlowName, runId: string, owner: string) => seen(await runtime.record!(flow, runId, owner)) } : {} } };
}

/** An embedded runtime instance, e.g. one built with MOCKED seams in tests: the same calls `flow-runtime.ts` makes in embedded mode. */
export function embeddedMcpRuntime(runtime: Pick<EmbeddedRuntime, 'backend' | 'run' | 'journal'> & Partial<Pick<EmbeddedRuntime, 'runs'>>,
  observeRecord?: (flow: FlowName, runId: string, owner: string) => Promise<unknown>): McpRuntime {
  const guard = async <T>(action: () => Promise<T>): Promise<Result<T>> => {
    try { return { ok: true, value: await action() }; }
    catch (error) { return { ok: false, code: error instanceof Error && /^[A-Z][A-Z0-9_]{2,80}$/.test(error.message) ? error.message : 'CLOUD_RUNTIME_UNAVAILABLE' }; }
  };
  const record = async (flow: FlowName, runId: string, owner: string): Promise<Result<unknown>> => {
    if (observeRecord) return guard(() => observeRecord(flow, runId, owner));
    const result = await guard(() => runtime.backend.callFlow(flow, 'status', [runId], undefined, owner, currentBetaIdentity()));
    return result.ok ? result.value : result;
  };
  return {
    kind: 'embedded',
    mode: async flow => { const r = await runtime.backend.callFlow(flow, 'mode', [], undefined, null, currentBetaIdentity()); return r.ok && (r.value === 'live' || r.value === 'harness') ? r.value : 'off'; },
    info: async flow => infoOf(flow, await runtime.backend.callFlow(flow, 'info', [], undefined, null, currentBetaIdentity()).catch(() => null)),
    preview: async (flow, args, purpose, signal) => { const r = await guard(() => runtime.backend.previewFlow(flow, args, purpose,
      { betaIdentity: currentBetaIdentity(), ...(signal ? { signal } : {}) })); return r.ok ? r.value : r; },
    run: (runId, owner) => guard(() => runtime.run(runId, owner)),
    journal: (runId, owner, after, limit) => guard(() => runtime.journal(runId, owner, after, limit)),
    evidence: async (flow, runId, owner) => evidenceOf(flow, await record(flow, runId, owner)),
    evidenceOfRecord: (flow, value) => evidenceOf(flow, { ok: true, value }),
    ...runtime.runs ? { runs: (flow: FlowName, owner: string) => guard(async () => (await runtime.runs!(flow, owner)).filter(r => r.ownerAccount === owner && r.flow === flow)) } : {},
    record,
  };
}
