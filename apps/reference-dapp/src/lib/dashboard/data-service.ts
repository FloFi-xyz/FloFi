// SPDX-License-Identifier: AGPL-3.0-only
// Selectively adapted from the delivery's server read adapter. No submission or observation calls.
import { cloudApiBaseUrl, callCloudFlow } from '../../server/cloud-api-client';
import { historyPrincipals } from '../../server/history-principals';
import { WALLET_PRINCIPAL_HEADER, normalizePrincipal } from '../../server/run-ownership';
import { embeddedRuntime, flowRuntimeKind } from '../../server/flow-runtime';
import { workflowOwner, WORKFLOW_OWNER_HEADER } from '../../domain/saved-workflow';
import { betaIdentityHeaders, currentBetaIdentity } from '../../flight/beta-context';
import { bitcoinBridgeRunId, dashboardRunId, object, optionalText, textValue, toDashboardAttempts, toDashboardRun, workflowRunId } from './run-mapping';
import { accountBitcoinBridgeReads, bitcoinBridgeEvidence, bitcoinBridgeHistory, toBitcoinBridgeRun, type BitcoinBridgeReads } from './bitcoin-bridge-runs';
import { attemptDependentStatus } from '../../domain/landed-attempts';
import { settledWithEvidence } from '../../domain/canonical-execution-status';
import { orcaLiquidityResponse } from '../../server/orca-liquidity-response';
import type { DashboardDetailResponse, DashboardRun, DashboardLastSwap, DashboardSnapshot } from './types';

async function connection(expectedAccount: string): Promise<{ connection: DashboardSnapshot['connection']; account: string | null; base: URL | null }> {
  const evm = /^0x[0-9a-f]{40}$/i.test(expectedAccount);
  const expected = evm ? normalizePrincipal(expectedAccount.toLowerCase()) : workflowOwner(`solana:${expectedAccount}`)?.address;
  if (!expected) return { connection: 'SIGN_IN_REQUIRED', account: null, base: null };
  // BUILD-FLOFI-CHAT-E2E-DASHBOARD-UX-001: a wallet proven in this browser or held by the signed-in FloFi account (`historyPrincipals`).
  const principal = (await historyPrincipals().catch(() => [])).find(p => p.namespace === (evm ? 'eip155' : 'solana') && p.address === expected)?.address;
  if (!principal || principal !== expected) return { connection: 'SIGN_IN_REQUIRED', account: null, base: null };
  try {
    const base = flowRuntimeKind(process.env) === 'embedded' ? new URL('http://127.0.0.1/') : cloudApiBaseUrl();
    return { connection: base ? 'CONNECTED' : 'NOT_CONFIGURED', account: principal, base };
  } catch { return { connection: 'UNAVAILABLE', account: principal, base: null }; }
}
async function cloudGet(base: URL, path: string, account: string, signal?: AbortSignal): Promise<unknown> {
  // HOTFIX-FLOFI-PRODUCTION-RECOVERY-001: the API rechecks the signed-in account's live session and its wallet link on every `/v1/runs` read
  // (`backend/app.ts`). The identity is the one the Flight boundary (`withFlightAccess`) resolved for this request; without it every read was
  // HTTP 403 BETA_SESSION_REQUIRED. Nothing here creates or widens an identity: none resolved (open rollout) sends none.
  const principalHeader = { ...betaIdentityHeaders(currentBetaIdentity()),
    .../^0x/.test(account) ? { [WALLET_PRINCIPAL_HEADER]: account } : { [WORKFLOW_OWNER_HEADER]: `solana:${account}` } };
  if (flowRuntimeKind(process.env) === 'embedded') {
    const { backend } = await embeddedRuntime();
    const url = new URL(path, base);
    const route = backend.routes.find(r => r.method === 'GET' && r.pattern.test(url.pathname));
    if (!route) throw Error('RUN_NOT_FOUND');
    try {
      const response = await route.handler({ method: 'GET', path: url.pathname, query: url.searchParams, headers: principalHeader, body: null, requestId: 'dashboard' }, route.pattern.exec(url.pathname)!);
      return (response.body as { value: unknown }).value;
    } catch (error) { if ((error as { status?: number }).status === 404) throw Error('RUN_NOT_FOUND', { cause: error }); throw error; }
  }
  const target = new URL(path, base.href.endsWith('/') ? base : new URL(base.href + '/'));
  const response = await fetch(target, { method: 'GET', cache: 'no-store', redirect: 'error', signal: signal ? AbortSignal.any([AbortSignal.timeout(30_000), signal]) : AbortSignal.timeout(30_000),
    headers: { ...process.env.API_AUTH_TOKEN ? { authorization: `Bearer ${process.env.API_AUTH_TOKEN}` } : {}, ...principalHeader } });
  if (response.status === 404) throw new Error('RUN_NOT_FOUND');
  const body: unknown = await response.json();
  if (!response.ok || !object(body) || body.ok !== true) throw new Error('CLOUD_API_UNAVAILABLE');
  return body.value;
}
/**
 * Issue #149: a run summary does not carry its attempts, so a status that looks not started, declined, failed or confirmed cannot say
 * whether an approval (or an earlier step) already landed onchain. Those runs' own owner-scoped records are read (a few at a time) and their
 * recorded attempts attached; the projection then follows the canonical lifecycle. A read that fails marks the run, so it never reads
 * "nothing was sent". Runs whose summary already carries attempts are not read again.
 */
async function withAttempts(base: URL, account: string, runs: readonly DashboardRun[], budgetMs = 10_000): Promise<DashboardRun[]> {
  // BUILD-FLOFI-E2E-RELIABILITY-001 (workflow review): a run that verified evidence already settled needs no read, and all reads share one
  // total budget — a hung API marks the rest as unreadable (never "nothing was sent") instead of holding the whole Dashboard.
  // BUILD-FLOFI-SINGLE-CARD-ONE-CONFIRMATION-001: a single-card attempt (`wfr_`) has no execution record to read; its summary is its own truth.
  const out = [...runs], pending = out.map((run, index) => ({ run, index }))
    .filter(({ run }) => !workflowRunId(run.runId) && !run.attempts && attemptDependentStatus(run.status) && !(settledWithEvidence(run) && !run.needsObservation));
  const budget = AbortSignal.timeout(budgetMs);
  const expired = new Promise<never>((_, reject) => { budget.addEventListener('abort', () => reject(new Error('DASHBOARD_ATTEMPT_BUDGET')), { once: true }); });
  expired.catch(() => undefined);
  for (let i = 0; i < pending.length; i += 5) await Promise.all(pending.slice(i, i + 5).map(async ({ run, index }) => {
    try {
      if (budget.aborted) throw new Error('DASHBOARD_ATTEMPT_BUDGET');
      const raw = await Promise.race([cloudGet(base, `v1/runs/${encodeURIComponent(run.runId)}`, account, budget), expired]);
      // The same owner-scoped record, or nothing: a record of another run or owner never lends its attempts.
      const own = toDashboardRun(raw, account);
      out[index] = own?.runId === run.runId && own.attempts ? { ...run, attempts: own.attempts } : { ...run, attemptsUnavailable: true };
    } catch { out[index] = { ...run, attemptsUnavailable: true }; }
  }));
  return out;
}
/** The most recent update first (a run without a time keeps its place after the dated ones). */
const recency = (run: DashboardRun) => Date.parse(run.updatedAt ?? run.createdAt ?? '') || 0;
/**
 * BUILD-BITCOIN-CROSSCHAIN-004-COMPLETION (P07): the signed-in account's Bitcoin-origin runs, read through its own account-scoped Bitcoin flow. A
 * deployment without the Bitcoin-origin switch, or a request without an account session, has none to show (never another account's).
 */
async function accountBitcoinRuns(reads: (() => Promise<BitcoinBridgeReads>) | undefined, account: string, budgetMs = 10_000): Promise<DashboardRun[]> {
  const read = (async () => {
    try {
      const listed = await (await (reads ?? accountBitcoinBridgeReads)()).list();
      return listed.ok ? bitcoinBridgeHistory(listed.value, account) : [];
    } catch { return []; }
  })();
  // Bounded: a slow Bitcoin read never holds the wallet's history page.
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<DashboardRun[]>(resolve => { timer = setTimeout(() => resolve([]), budgetMs); });
  try { return await Promise.race([read, late]); } finally { clearTimeout(timer); }
}
export async function loadDashboardSnapshot(expectedAccount: string, cursor: string | null = null, options: { readonly attemptBudgetMs?: number;
  /** BUILD-BITCOIN-CROSSCHAIN-004-COMPLETION: the account-scoped Bitcoin-origin reads (default: the signed-in account's own Bitcoin flow). */
  readonly bitcoinBridges?: () => Promise<BitcoinBridgeReads> } = {}): Promise<DashboardSnapshot> {
  const scope = await connection(expectedAccount);
  const empty: DashboardSnapshot = { connection: scope.connection, account: scope.account, runs: [], hasMore: false };
  if (!scope.base || !scope.account) return empty;
  try {
    if (cursor !== null && !/^[A-Za-z0-9_-]{1,400}$/.test(cursor)) throw Error('CURSOR_INVALID');
    // The first page also lists the signed-in account's Bitcoin-origin runs (an account's runs, never in the wallet-owned `/v1/runs` read); read
    // alongside it, and never failing the page (it settles to none).
    const bitcoinRead = cursor === null ? accountBitcoinRuns(options.bitcoinBridges, scope.account) : Promise.resolve([]);
    // V2-QA-016: the history lists execution activity only (submitted, pending, failed, reconciled…), never a simulation or a pre-submission cancellation.
    const query = new URLSearchParams({ limit: '25', history: 'submitted', ...cursor ? { cursor } : {} });
    const value = await cloudGet(scope.base, `v1/runs?${query}`, scope.account);
    if (!object(value) || !Array.isArray(value.items)) throw new Error('CLOUD_API_UNAVAILABLE');
    const runs = value.items.flatMap(item => { const run = toDashboardRun(item, scope.account!); return run ? [run] : []; });
    const [read, bitcoin] = await Promise.all([withAttempts(scope.base, scope.account, runs, options.attemptBudgetMs), bitcoinRead]);
    const listed = [...read, ...bitcoin.filter(run => !runs.some(other => other.runId === run.runId))];
    return { ...empty, runs: bitcoin.length ? listed.sort((a, b) => recency(b) - recency(a)) : listed, hasMore: Boolean(optionalText(value.next)), next: optionalText(value.next) };
  } catch { return { ...empty, connection: 'UNAVAILABLE' }; }
}

/** P10 (BUILD-FLOFI-PRODUCT-FIX-010): the last swap of this wallet's workflow runs, by the same proven owner as the history. An answer of another shape (an API that does not know the question) is no answer. */
export async function loadLastWorkflowSwap(expectedAccount: string): Promise<DashboardLastSwap> {
  const scope = await connection(expectedAccount), empty: DashboardLastSwap = { connection: scope.connection, account: scope.account, swap: null };
  if (!scope.base || !scope.account) return empty;
  try {
    const value = await cloudGet(scope.base, 'v1/runs?view=last-swap', scope.account);
    if (!object(value) || !('lastSwap' in value)) throw new Error('CLOUD_API_UNAVAILABLE');
    const { lastSwap } = value;
    if (lastSwap === null) return empty;
    if (!object(lastSwap) || typeof lastSwap.at !== 'string' || !object(lastSwap.node)) throw new Error('CLOUD_API_UNAVAILABLE');
    return { ...empty, swap: { at: lastSwap.at, node: lastSwap.node } };
  } catch { return { ...empty, connection: 'UNAVAILABLE' }; }
}

/** KAN-158: what was sent of one saved workflow by this wallet, archived or not. Null: it could not be told, whole: another wallet's session, an answer cut short, or an API that does not know the question. */
export async function loadWorkflowRuns(expectedAccount: string, workflowId: string): Promise<readonly DashboardRun[] | null> {
  const scope = await connection(expectedAccount);
  if (!scope.base || !scope.account) return null;
  try {
    const value = await cloudGet(scope.base, `v1/runs?${new URLSearchParams({ view: 'workflow', workflow: workflowId })}`, scope.account);
    if (!object(value) || !Array.isArray(value.workflowRuns) || value.more !== false) return null;
    const runs = value.workflowRuns.map(item => toDashboardRun(item, scope.account!));
    return runs.every(run => run !== null) ? runs as DashboardRun[] : null;
  } catch { return null; }
}

/** Details are resolved only after the owned index record is checked. Unknown IDs never become example runs. */
export async function loadDashboardRunDetail(expectedAccount: string, runId: string, options: {
  /** BUILD-BITCOIN-CROSSCHAIN-004-COMPLETION: the account-scoped Bitcoin-origin reads (default: the signed-in account's own Bitcoin flow). */
  readonly bitcoinBridges?: () => Promise<BitcoinBridgeReads> } = {}): Promise<DashboardDetailResponse> {
  const scope = await connection(expectedAccount);
  const empty: DashboardDetailResponse = { connection: scope.connection, account: scope.account, detail: null };
  if (!scope.base || !scope.account) return empty;
  if (!dashboardRunId(runId)) return { ...empty, connection: 'NOT_FOUND' };
  // BUILD-BITCOIN-CROSSCHAIN-004-COMPLETION (P07): a Bitcoin-origin run is the signed-in account's own (another account's is not found). Its receipt
  // is built from the public facts of its durable record; the record itself (route, provider payloads) never leaves the server.
  if (bitcoinBridgeRunId(runId)) {
    try {
      const read = await (await (options.bitcoinBridges ?? accountBitcoinBridgeReads)()).status(runId);
      if (!read.ok) return { ...empty, connection: /NOT_FOUND|ACCOUNT_SESSION|NOT_ENABLED|ID_INVALID/.test(read.code) ? 'NOT_FOUND' : 'UNAVAILABLE' };
      const run = toBitcoinBridgeRun(read.value, scope.account);
      if (!run || run.runId !== runId) return { ...empty, connection: 'NOT_FOUND' };
      return { ...empty, detail: { run, record: null, attempts: [], evidence: bitcoinBridgeEvidence(run), recordUnavailable: false, evidenceUnavailable: false } };
    } catch { return { ...empty, connection: 'UNAVAILABLE' }; }
  }
  try {
    // KAN-31: a single-card run's summary is answered for the History view only (`view=history`).
    const raw = await cloudGet(scope.base, `v1/runs/${encodeURIComponent(runId)}${workflowRunId(runId) ? '?view=history' : ''}`, scope.account);
    const run = toDashboardRun(raw, scope.account);
    if (!run || run.runId !== runId || !object(raw)) return { ...empty, connection: 'NOT_FOUND' };
    if (workflowRunId(runId)) return { ...empty, detail: { run, record: null, attempts: [], evidence: [], recordUnavailable: false, evidenceUnavailable: false } };
    const [evidence, record] = await Promise.allSettled([
      cloudGet(scope.base, `v1/runs/${encodeURIComponent(runId)}/evidence`, scope.account),
      // Existing status is a read-only load. Never call observe, begin, recover, handoff or report.
      flowRuntimeKind(process.env) === 'embedded' || !/^0x/.test(scope.account)
        ? cloudGet(scope.base, `v1/runs/${encodeURIComponent(runId)}/record`, scope.account).then(value => ({ ok: true as const, value }))
        : callCloudFlow<unknown>(run.flow, 'status', [runId], { principal: scope.account }),
    ]);
    const evidenceRaw = evidence.status === 'fulfilled' && Array.isArray(evidence.value) ? evidence.value : null;
    const recordRaw = record.status === 'fulfilled' && record.value.ok ? orcaLiquidityResponse(record.value.value) : null;
    return { ...empty, detail: { run, record: recordRaw, recordUnavailable: recordRaw === null, evidenceUnavailable: evidenceRaw === null,
      attempts: toDashboardAttempts(raw.attempts),
      evidence: (evidenceRaw ?? []).filter(object).filter(item => optionalText(item.bundleHash)).map(item => ({ bundleHash: textValue(item.bundleHash), environment: textValue(item.environment),
        outcome: textValue(item.outcome), verified: item.verified === true, createdAt: optionalText(item.createdAt) })) } };
  } catch (cause) { return { ...empty, connection: cause instanceof Error && cause.message === 'RUN_NOT_FOUND' ? 'NOT_FOUND' : 'UNAVAILABLE' }; }
}
