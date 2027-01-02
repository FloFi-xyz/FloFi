// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-AUTOMATION-001: the BFF boundary of the Automations workspace and of automation approval links — the saved-workflow pattern
 * (`workflow-persistence.ts`):
 *
 *   - the owner the browser names is only a selection hint: it must be proven in this browser or held by this request's verified,
 *     unexpired and unrevoked FloFi account session. These operations manage proposals, never financial authorization;
 *   - embedded runtime: the operation runs here, on this deployment's PostgreSQL (`automations/operations.ts`);
 *   - remote runtime (production: Vercel → Railway API): it is forwarded to `POST /v1/automations/:method` with the API bearer and the
 *     verified owner in `x-flofi-workflow-owner`; an automation approval link (and PR #72's recovery of an applied proposal by its id) to
 *     `POST /v1/approvals/:method` with the proven wallets in `x-flofi-wallet-principals`. Both headers are server-to-server: the browser
 *     never reaches the API;
 *   - anything else fails closed.
 */
import { betaIdentityHeaders, currentBetaIdentity } from '../flight/beta-context.ts';
import { randomUUID } from 'node:crypto';
import { cloudApiBaseUrl, type FlowResult } from './cloud-api-client.ts';
import { flowRuntimeKind } from './flow-runtime.ts';
import { currentWalletPrincipals, type WalletPrincipal } from './session-principal.ts';
import { historyPrincipals } from './history-principals.ts';
import { headers } from 'next/headers';
import { accountHost, currentAccountSession } from '../accounts/account-host.ts';
import { EMBEDDED_APPROVAL_PATH } from './embedded-approval.ts';
import { NOTIFICATION_ACCOUNT_HEADER } from '../automations/api-headers.ts';
import { ACCOUNT_ID } from '../automations/subscriptions.ts';
import { workflowOwner, WORKFLOW_OWNER_HEADER, type WorkflowOwner } from '../domain/saved-workflow.ts';
import { APPROVAL_PRINCIPALS_HEADER, SEQUENCES_HEADER } from '../automations/api-headers.ts';
import { NETWORKS } from '../engine/strategy-engine';
import type { NetworkId } from '../engine/strategy-spec';
import type { HandoffPolicy } from '../platform/index.ts';
import { sequencesHeader } from '../workflow-runs/remote-facts.ts';
import { readAutomationConfig } from '../automations/config.ts';
import { AUTOMATION_LINK_PREFIX } from '../automations/link-format.ts';
import { automationLogger, automationRouteLogger } from '../automations/log.ts';
import { IDEMPOTENT_OPERATIONS, isAutomationOperation, ownerAutomationService, runAutomationOperation, type AutomationOperation } from '../automations/operations.ts';
import { shownTo } from '../automations/portfolio-shown.ts';
import { automationHost } from '../automations/runtime.ts';
import { PreparationRefused } from '../automations/service.ts';
import { started } from '../platform/bounded-reads.ts';
import type { GuardianPrepareDetail } from '../automations/views.ts';

type Env = Readonly<Record<string, string | undefined>>;
type Seams = { readonly principals?: () => Promise<readonly WalletPrincipal[]>; readonly transport?: typeof fetch; readonly env?: Env;
  /** P06: the verified FloFi account session's id (tests inject it). */ readonly account?: () => Promise<string | null> };
/** BUILD-FLOFI-TOKEN-SELECTOR-WORKSPACE-001 (P06): the operations that read or change the account-level Telegram link, or act on several wallets of one account. */
const ACCOUNT_OPERATIONS: ReadonlySet<string> = new Set(['overview', 'create', 'reuse', 'edit', 'editSchedule', 'preview', 'open', 'prepareWatch', 'guardianPrepare', 'telegramLinkCode', 'telegramUnlink', 'telegramPortfolio']);
/**
 * The FloFi account of this request's verified session (sealed HttpOnly cookie + unrevoked server record), or null: never an argument, never a
 * wallet, and never inside the embedded approval route, whose wallet authority stays isolated from the account.
 */
export async function notificationAccount(): Promise<string | null> {
  try {
    if ((await headers()).get('x-flofi-pathname') === EMBEDDED_APPROVAL_PATH) return null;
    const session = await currentAccountSession(await accountHost());
    return session && ACCOUNT_ID.test(session.accountId) ? session.accountId : null;
  } catch { return null; }
}
const CODE = /^[A-Z][A-Z0-9_]{2,80}$/;
const failure = (cause: unknown, fallback = 'AUTOMATION_UNAVAILABLE') => ({ ok: false as const, code: cause instanceof Error && CODE.test(cause.message) ? cause.message : fallback,
  ...cause instanceof PreparationRefused && Object.keys(cause.detail).length ? { detail: cause.detail } : {} });
/** What the API says a refused preparation lacks or offers, and nothing else of its answer. */
const detailOf = (value: unknown): { detail?: GuardianPrepareDetail } => {
  const { figures, choices, step } = (value ?? {}) as { figures?: unknown; choices?: unknown; step?: unknown };
  if (Number.isInteger(step) && Number(step) >= 0 && Number(step) < 8) return { detail: { step: Number(step) } };
  return Array.isArray(figures) || Array.isArray(choices) ? { detail: { ...Array.isArray(figures) ? { figures } : {}, ...Array.isArray(choices) ? { choices } : {} } as GuardianPrepareDetail } : {};
};

/** One forwarded call to the API; a well-formed `{ ok, value | code }` body or a closed code. A 404 is an API without automations. */
async function forward<T>(env: Env, transport: typeof fetch, path: string, headers: Record<string, string>, args: readonly unknown[], unavailable: string): Promise<FlowResult<T>> {
  const base = cloudApiBaseUrl(env)!;
  const response = await transport(new URL(path, base.href.endsWith('/') ? base : new URL(base.href + '/')), { method: 'POST', cache: 'no-store', redirect: 'error',
    signal: AbortSignal.timeout(30_000), headers: { 'content-type': 'application/json', ...betaIdentityHeaders(currentBetaIdentity()), ...env.API_AUTH_TOKEN ? { authorization: `Bearer ${env.API_AUTH_TOKEN}` } : {},
      // What this server can run for the owner's wallets: the API plans a recurring operation with it.
      ...path.endsWith('/availability') ? {} : { [SEQUENCES_HEADER]: sequencesHeader((await import('../workflow-runs/facts.ts')).sequenceFacts(env)) }, ...headers },
    body: JSON.stringify({ args }) });
  const body = await response.json().catch(() => null) as { ok?: unknown; value?: unknown; code?: unknown; detail?: unknown } | null;
  // An API with automations and from before this operation: it is being updated, and the automations are there.
  if (response.status === 404) return { ok: false, code: body?.code === 'AUTOMATION_OPERATION_UNKNOWN' ? unavailable : 'AUTOMATIONS_NOT_ENABLED' };
  if (body?.ok === true && 'value' in body) return { ok: true, value: body.value as T };
  if (body?.ok === false && typeof body.code === 'string' && CODE.test(body.code)) return { ok: false, code: body.code, ...detailOf(body.detail) };
  return { ok: false, code: unavailable };
}

/** Manage proposals for a verified wallet. Approvals and delegation keep their separate cryptographic proof boundaries. */
export async function automationOperation<T>(method: AutomationOperation, args: readonly unknown[], expected: WorkflowOwner, seams: Seams = {}): Promise<FlowResult<T>> {
  try {
    if (!isAutomationOperation(method) || !expected || !workflowOwner(`${expected.namespace}:${expected.address}`)) return { ok: false, code: 'WALLET_SESSION_REQUIRED' };
    // P06: the verified FloFi account session of this request, only for the operations that read or change the Telegram link. Read beside the proven wallets, and
    // used only after they name the owner; it never fails (no session is null).
    const session = ACCOUNT_OPERATIONS.has(method) ? started((seams.account ?? notificationAccount)()) : null;
    const principals = await (seams.principals ?? historyPrincipals)(), principal = principals.find(p => p.namespace === expected.namespace && p.address === expected.address);
    if (!principal) return { ok: false, code: 'WALLET_SESSION_REQUIRED' };
    const owner = { namespace: principal.namespace, address: principal.address }, env = seams.env ?? process.env, kind = flowRuntimeKind(env);
    const account = session ? await session() : null, shown = (result: FlowResult<T>): FlowResult<T> => result.ok ? { ok: true, value: shownTo(result.value, principals) } : result;
    if (kind === 'remote') return shown(await forward<T>(env, seams.transport ?? fetch, `v1/automations/${method}`, { [WORKFLOW_OWNER_HEADER]: `${owner.namespace}:${owner.address}`,
      ...account ? { [NOTIFICATION_ACCOUNT_HEADER]: account } : {},
      ...IDEMPOTENT_OPERATIONS.has(method) ? { 'idempotency-key': randomUUID() } : {} }, args, 'AUTOMATION_UNAVAILABLE'));
    const config = readAutomationConfig(env);
    if (!config.enabled) return { ok: false, code: config.code };
    const host = await automationHost(env, config);
    if ('code' in host) return { ok: false, code: host.code };
    const log = automationLogger(await automationRouteLogger()), now = () => new Date();
    return shown({ ok: true, value: await runAutomationOperation(ownerAutomationService(env, config, host, log, now), owner, method, args, account) as T });
  } catch (cause) { return failure(cause); }
}

/** Whether this deployment serves automations (it names nobody). On the remote runtime the API, which holds their configuration, answers. */
export async function automationAvailability(seams: Pick<Seams, 'transport' | 'env'> = {}): Promise<{ readonly enabled: boolean; readonly code: string | null }> {
  const env = seams.env ?? process.env;
  try {
    if (flowRuntimeKind(env) === 'remote') {
      const result = await forward<{ enabled: boolean; code: string | null }>(env, seams.transport ?? fetch, 'v1/automations/availability', {}, [], 'AUTOMATION_UNAVAILABLE');
      return result.ok && typeof result.value?.enabled === 'boolean' ? { enabled: result.value.enabled, code: result.value.code ?? null } : { enabled: false, code: result.ok ? 'AUTOMATION_UNAVAILABLE' : result.code };
    }
    const config = readAutomationConfig(env);
    return config.enabled ? { enabled: true, code: null } : { enabled: false, code: config.code };
  } catch (cause) { return { enabled: false, code: failure(cause).code }; }
}

/**
 * BUILD-FLOFI-AUTOMATION-COMPLETE-001: the handoff policy of the API's automations, which gates every step of a run this server operates for one of their occurrences. Anything missing or
 * malformed is no policy at all (null): the run then goes no further here.
 */
export async function remoteAutomationPolicy(seams: Pick<Seams, 'transport' | 'env'> = {}): Promise<Extract<HandoffPolicy, { ok: true }> | null> {
  const env = seams.env ?? process.env;
  try {
    const result = await forward<{ enabled?: unknown; policy?: { testFunds?: unknown; mainnetNetworks?: unknown; destinationOnly?: unknown } }>(env, seams.transport ?? fetch, 'v1/automations/availability', {}, [], 'AUTOMATION_UNAVAILABLE');
    const policy = result.ok && result.value?.enabled === true ? result.value.policy : null;
    if (!policy || typeof policy.testFunds !== 'boolean' || !Array.isArray(policy.mainnetNetworks) || !policy.mainnetNetworks.every((n): n is NetworkId => typeof n === 'string' && Object.hasOwn(NETWORKS, n) && NETWORKS[n as NetworkId].class === 'MAINNET')) return null;
    if (policy.destinationOnly !== undefined && !(Array.isArray(policy.destinationOnly) && policy.destinationOnly.every(n => n === 'bitcoin'))) return null;
    return { ok: true, testFunds: policy.testFunds, mainnetNetworks: policy.mainnetNetworks, ...policy.destinationOnly ? { destinationOnly: policy.destinationOnly as readonly 'bitcoin'[] } : {} };
  } catch { return null; }
}

/**
 * Whether this runtime answers `automationAvailability()` from its own configuration (no request): a reader can then learn it first and skip the
 * owner's overview on a deployment that serves no automations, at no cost to an enabled one. On the remote runtime the API answers.
 */
export const automationAvailabilityIsLocal = (env: Env = process.env) => flowRuntimeKind(env) !== 'remote';

/** Whether `/approve` must forward this approval secret to the API: an automation link on the remote runtime (other kinds are unchanged). */
export const remoteAutomationApproval = (secret: unknown, env: Env = process.env) =>
  flowRuntimeKind(env) === 'remote' && typeof secret === 'string' && secret.startsWith(AUTOMATION_LINK_PREFIX);

/**
 * Whether `/approve` may ask the API to recover an applied proposal by its id (PR #72's `resumeApproval`): on the remote runtime only. An
 * id names no requester kind, so this is a fallback after this deployment's own surface; the API resolves only automation proposals.
 */
export const remoteAutomationRecovery = (env: Env = process.env) => flowRuntimeKind(env) === 'remote';

/** `/approve` for an automation link on the remote runtime. Throws the API's closed code, exactly as the in-process surface would. */
export async function remoteApproval<T>(method: 'view' | 'claim' | 'apply' | 'share' | 'resume', args: readonly unknown[], seams: Seams = {}): Promise<T> {
  const env = seams.env ?? process.env, wallets = await (seams.principals ?? currentWalletPrincipals)();
  let result: FlowResult<T>;
  try {
    result = await forward<T>(env, seams.transport ?? fetch, `v1/approvals/${method}`,
      wallets.length ? { [APPROVAL_PRINCIPALS_HEADER]: wallets.map(w => `${w.namespace}:${w.address}`).join(',') } : {}, args, 'APPROVAL_STORE_UNAVAILABLE');
  } catch { throw new Error('APPROVAL_STORE_UNAVAILABLE'); }
  if (!result.ok) throw new Error(result.code === 'AUTOMATIONS_NOT_ENABLED' ? 'APPROVALS_NOT_ENABLED' : result.code);
  return result.value;
}

const BOUND_RUNS = 16;
type Db = Pick<import('@defi-workflow-engine/cloud-runtime').Database, 'query' | 'transaction'>;
/** A run of this owner whose reviewed workflow is exactly the approval's, with its latest record; null when there is none by that name. */
async function reviewedRun(tx: Pick<Db, 'query'>, tenantId: string, runId: string, owner: string, flow: string | null | undefined, since: Date | null) {
  const row = (await tx.query<{ record: string }>(`SELECT split_part(convert_from(s.bytes,'UTF8'), E'\\n', 1) AS record
    FROM execution_runs r JOIN LATERAL (SELECT bytes FROM execution_log_segments WHERE tenant_id=r.tenant_id AND namespace=r.namespace
      AND name=r.log_name ORDER BY seq DESC LIMIT 1) s ON true
    WHERE r.tenant_id=$1 AND r.run_id=$2 AND r.owner_account=$3 AND r.flow=$4 AND r.created_at >= $5 FOR UPDATE OF r`, [tenantId, runId, owner, flow, since])).rows[0];
  return row ? JSON.parse(row.record) as unknown : null;
}
/**
 * KAN-114: binds a reviewed Aave deposit to the approval of its occurrence, BEFORE its wallet is asked for anything. One approval is one deposit: another run is bound only while no deposit of
 * the runs before it was made or may still land. The execution service still verifies the Review, the wallet and the workflow at Begin.
 */
export async function bindDepositRun(db: Db, tenantId: string, principal: { readonly namespace: 'eip155' | 'solana' | 'bip122'; readonly address: string }, approvalId: string, runId: string, now = Date.now()): Promise<void> {
  const [{ bindsItsRuns }, { createPgHandoffStore }, { reviewedWorkflows }, { hashArtifactBytes }, { supplyAttemptStanding }] = await Promise.all([import('../platform/approvals.ts'), import('../platform/handoff-store.ts'), import('../workflow-runs/approval-page-origin.ts'),
    import('@defi-workflow-engine/workflow-contracts'), import('./supply-service.ts')]);
  const h = await createPgHandoffStore(db as never, tenantId).forClaimant(approvalId, principal as never);
  if (!h || !bindsItsRuns(h)) throw new Error('HANDOFF_WORKFLOW_MISMATCH');
  await db.transaction(async tx => {
    const held = (await tx.query<{ run_ids: string[] | null }>(`SELECT run_ids FROM mcp_handoffs WHERE tenant_id=$1 AND handoff_id=$2 AND status='APPLIED' FOR UPDATE`, [tenantId, approvalId])).rows[0];
    const bound = held?.run_ids ?? [];
    if (!held) throw new Error('AUTOMATION_OCCURRENCE_CHANGED');
    if (bound.includes(runId)) return;
    // An applied approval never expires by itself. A deposit is begun only while its slot is open and its rule is active; one that was begun can still finish.
    const slot = (await tx.query<{ expires_at: Date; state: string }>(`SELECT o.expires_at, r.state FROM automation_occurrences o JOIN automation_rules r ON r.tenant_id=o.tenant_id AND r.rule_id=o.rule_id
      WHERE o.tenant_id=$1 AND o.occurrence_id=$2 AND o.rule_id=$3 AND o.handoff_id=$4`, [tenantId, String(h.requesterContext.occurrenceId), h.requesterRef, approvalId])).rows[0];
    if (!slot || slot.expires_at.getTime() <= now) throw new Error('AUTOMATION_OCCURRENCE_NOT_OPEN');
    if (slot.state !== 'ACTIVE') throw new Error(`AUTOMATION_${slot.state}`);
    const record = await reviewedRun(tx, tenantId, runId, principal.address, h.plan.flow, h.claimedAt);
    if (!record || !reviewedWorkflows(record).some(w => hashArtifactBytes('semantic-workflow', new TextEncoder().encode(JSON.stringify(w))) === h.workflowHash)) throw new Error('HANDOFF_WORKFLOW_MISMATCH');
    for (const id of bound) {
      const run = await reviewedRun(tx, tenantId, id, principal.address, h.plan.flow, h.claimedAt) as import('./supply-service.ts').SupplyRecord | null;
      const standings = run ? run.attempts.flatMap(attempt => attempt.step === 'SUPPLY' ? [supplyAttemptStanding(run, attempt, now)] : []) : ['OPEN'];
      if (standings.includes('COMPLETE')) throw new Error('AUTOMATION_DEPOSIT_ALREADY_MADE');
      if (standings.includes('OPEN')) throw new Error('AUTOMATION_DEPOSIT_NOT_FINAL');
    }
    const result = await tx.query(`UPDATE mcp_handoffs SET run_ids=run_ids || $3::text WHERE tenant_id=$1 AND handoff_id=$2 AND status='APPLIED' AND cardinality(run_ids) < $4
      AND NOT EXISTS (SELECT 1 FROM mcp_handoffs WHERE tenant_id=$1 AND handoff_id<>$2 AND requester_kind='AUTOMATION_RULE' AND $3=ANY(run_ids))`, [tenantId, approvalId, runId, BOUND_RUNS]);
    if (result.rowCount !== 1) throw new Error('AUTOMATION_OCCURRENCE_CHANGED');
  });
}
/** Whether this request's session proved this EVM wallet. */
export const provesWallet = async (address: string): Promise<boolean> => (await currentWalletPrincipals().catch(() => [])).some(w => w.namespace === 'eip155' && w.address === address.toLowerCase());
/** The same for the wallet this request proved. */
export async function bindAutomationDeposit(approvalId: string, runId: string, address: string): Promise<{ readonly ok: true } | { readonly ok: false; readonly code: string }> {
  try {
    const principal = (await currentWalletPrincipals()).find(w => w.namespace === 'eip155' && w.address === address.toLowerCase());
    if (!principal) return { ok: false, code: 'WALLET_SESSION_REQUIRED' };
    const { platformStateHost } = await import('./platform-state-host.ts'), { db, tenantId } = await platformStateHost();
    await bindDepositRun(db, tenantId, principal, approvalId, runId);
    return { ok: true };
  } catch (cause) { return { ok: false, code: failure(cause).code }; }
}

/** Only the proven claimant can associate a reviewed run with an applied occurrence. The
 * execution service still verifies the commitment, freshness, wallet and workflow at Begin.
 * Serialize on the durable run so identical recurring proposals cannot share a receipt. */
export async function bindAutomationRun(approvalId: string, runId: string, address: string, flow: 'jupiter-swap' | 'crosschain-universal') {
  const principal = (await currentWalletPrincipals()).find(w => w.address === address);
  if (!principal) throw new Error('WALLET_SESSION_REQUIRED');
  const { platformStateHost } = await import('./platform-state-host.ts');
  const { createPgHandoffStore } = await import('../platform/handoff-store.ts');
  const { db, tenantId } = await platformStateHost();
  const handoffs = createPgHandoffStore(db, tenantId);
  const h = await handoffs.forClaimant(approvalId, principal);
  if (!h || h.requesterKind !== 'AUTOMATION_RULE' || h.plan.flow !== flow) throw new Error('HANDOFF_WORKFLOW_MISMATCH');
  if (h.requesterContext.tracksSettlement !== true) return;
  const { automationClaimPolicy } = await import('../automations/approval.ts');
  const { createPgAutomationStore } = await import('../automations/pg-store.ts');
  const permission = await automationClaimPolicy(createPgAutomationStore(db, tenantId))(h, principal);
  if (!permission.ok) throw new Error(permission.code);
  const { reviewedWorkflows } = await import('../workflow-runs/approval-page-origin.ts');
  const { hashArtifactBytes } = await import('@defi-workflow-engine/workflow-contracts');
  await db.transaction(async tx => {
    const run = (await tx.query<{ record: string }>(`SELECT split_part(convert_from(s.bytes,'UTF8'), E'\\n', 1) AS record
      FROM execution_runs r JOIN LATERAL (SELECT bytes FROM execution_log_segments WHERE tenant_id=r.tenant_id AND namespace=r.namespace
        AND name=r.log_name ORDER BY seq DESC LIMIT 1) s ON true
      WHERE r.tenant_id=$1 AND r.run_id=$2 AND r.owner_account=$3 AND r.flow=$4 AND r.created_at >= $5 FOR UPDATE OF r`,
    [tenantId, runId, address, flow, h.claimedAt])).rows[0];
    if (!run || !reviewedWorkflows(JSON.parse(run.record)).some(w =>
      hashArtifactBytes('semantic-workflow', new TextEncoder().encode(JSON.stringify(w))) === h.workflowHash)) throw new Error('HANDOFF_WORKFLOW_MISMATCH');
    const result = await tx.query(`UPDATE mcp_handoffs SET run_ids=ARRAY[$3::text] WHERE tenant_id=$1 AND handoff_id=$2 AND status='APPLIED'
      AND (cardinality(run_ids)=0 OR run_ids=ARRAY[$3::text])
      AND NOT EXISTS (SELECT 1 FROM mcp_handoffs WHERE tenant_id=$1 AND handoff_id<>$2 AND $3=ANY(run_ids))`, [tenantId, approvalId, runId]);
    if (result.rowCount !== 1) throw new Error('AUTOMATION_OCCURRENCE_CHANGED');
  });
}
