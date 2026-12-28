// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-UNIVERSAL-SINGLE-AUTH-MAINNET-001: the FloFi Editor on the ONE approval model (`src/platform`, migrations 0006, 0015 and 0022). A
 * multi-step workflow the owner built and simulated on the Canvas starts the SAME workflow run a chat, an MCP client or a channel starts: one
 * approval handoff with a SEQUENTIAL plan, claimed on `/approve`, where the existing run panel offers "Confirm each step" or "Authorize once".
 * The Editor is a first-class `EDITOR_SESSION` requester — never an owner, never authority — that brings only what the shared model asks:
 *
 *   requester     `{ kind: EDITOR_SESSION, ref: <account id>, context: {} }`: the verified FloFi account session of the request (sealed HttpOnly
 *                 cookie and an unrevoked server-side record), never an argument or an unauthenticated caller
 *   link scheme   `flofi_edhs_` + 256 bits, digested with the Editor's own key (HKDF of the deployment's session secret under its own label, the way
 *                 account sessions derive theirs); only the digest is stored and the secret travels only in the /approve URL fragment
 *   rules         15-minute window, at most 3 open requests and 20 per hour per account; a newer request for the same workflow supersedes the older
 *   policy        the Editor handoff policy (FLOFI_EDITOR_HANDOFF_*, the same rules and defaults as MCP's: on the public product every mainnet,
 *                 never a test network), re-checked at view, claim and every step of the run
 *   claim policy  only a wallet the requesting account holds may claim (its saved and sign-in wallets, read from the account store at the claim)
 *   /approve      the browser's own account session is the viewer requester, so status sharing defaults on for the owner who started it
 *
 * Enabled where workflow runs are (FLOFI_WORKFLOW_RUNS=enabled) unless FLOFI_EDITOR_WORKFLOW_RUNS=disabled; any malformed value disables it (fail
 * closed). Nothing here signs, submits or authorizes: the owner still proves the wallet, runs each step's fresh simulation and Strategy Manifest
 * Review, and signs with their own wallet (or authorizes once with their own passkey where this deployment offers it).
 */
import { hkdfSync } from 'node:crypto';
import { ACCOUNT_ID } from '../accounts/account-model.ts';
import { createAccountStore } from '../accounts/account-store.ts';
import { authorizationTerms, limitHolds, shownLimit, shownPlan, termsText, type AuthorizationTerms, type TermWallets } from '../domain/authorization-terms.ts';
import type { Workflow } from '../domain/initial-workflow.ts';
import { composeWorkflowBound } from '../engine/strategy-engine.ts';
import { readHandoffPolicy } from '../mcp/execution.ts';
import { approvalLinkScheme, HANDOFF_SECONDS, requestApproval, type ApprovalContributor, type ApprovalDeps, type ApprovalLinkScheme, type ApprovalRequester, type ClaimPolicy,
  type HandoffPolicy, type HandoffRules, type RequesterScope, type WalletRef } from '../platform/index.ts';
import { publicOrigin } from '../server/deployment.ts';
import { walletSessionKey } from '../server/wallet-session.ts';
import type { GroupRecord, RunRecord, RunStepRecord } from '../workflow-runs/pg-store.ts';
import { AUTHORIZATION_CODES, keptTerms, termsFit } from '../workflow-runs/run-authorization.ts';
import { workflowRunsEnabled } from '../workflow-runs/service.ts';
import { WALLET_BATCH_NOT_EXECUTED, WALLET_BATCH_OUTCOME_UNKNOWN, WALLET_REQUEST_REJECTED } from '../workflow-runs/state-machine.ts';
import { EDITOR_LINK_PREFIX } from './link-format.ts';
import { editorWorkflowStrategy } from './workflow-strategy.ts';

type Env = Readonly<Record<string, string | undefined>>;
export { EDITOR_LINK_PREFIX };
export const EDITOR_CLIENT_ID = 'flofi-editor';
export const EDITOR_DISPLAY_NAME = 'FloFi Editor';
export const EDITOR_HANDOFF_RULES: HandoffRules = Object.freeze({ handoffSeconds: HANDOFF_SECONDS, maxPending: 3, rate: Object.freeze([20, 3_600] as const),
  supersedeSameWorkflow: true });

export type EditorRunConfig = { readonly enabled: true; readonly origin: string; readonly key: Buffer; readonly policy: Extract<HandoffPolicy, { ok: true }> }
  | { readonly enabled: false; readonly code: 'EDITOR_RUNS_NOT_ENABLED' | 'EDITOR_RUNS_CONFIGURATION_INVALID'; readonly reason?: string };
const invalid = (reason: string) => ({ enabled: false, code: 'EDITOR_RUNS_CONFIGURATION_INVALID', reason } as const);
/** The Editor's approval-link key: its own HKDF label of the deployment's session secret (never the session or account key itself). */
export const editorApprovalKey = (env: Env): Buffer => Buffer.from(hkdfSync('sha256', walletSessionKey(env), 'flofi', 'flofi/editor/approval-link/v1', 32));
/** The Editor handoff policy: MCP's rules and defaults under the Editor's own variables (the public product: every mainnet, no test network). */
export const editorHandoffPolicy = (env: Env): HandoffPolicy =>
  readHandoffPolicy({ ...env, FLOFI_MCP_HANDOFF_TEST_FUNDS: env.FLOFI_EDITOR_HANDOFF_TEST_FUNDS, FLOFI_MCP_HANDOFF_MAINNET_NETWORKS: env.FLOFI_EDITOR_HANDOFF_MAINNET_NETWORKS });

/** Whether, and how, this deployment lets the Editor start workflow runs. */
export function readEditorRunConfig(env: Env): EditorRunConfig {
  const value = env.FLOFI_EDITOR_WORKFLOW_RUNS === undefined || env.FLOFI_EDITOR_WORKFLOW_RUNS === '' ? 'enabled' : env.FLOFI_EDITOR_WORKFLOW_RUNS;
  if (value !== 'enabled' && value !== 'disabled') return invalid('FLOFI_EDITOR_WORKFLOW_RUNS');
  if (value === 'disabled' || !workflowRunsEnabled(env)) return { enabled: false, code: 'EDITOR_RUNS_NOT_ENABLED' };
  // The requester is a FloFi account, which lives only in the deployment's PostgreSQL platform state.
  if (!env.DATABASE_URL) return { enabled: false, code: 'EDITOR_RUNS_NOT_ENABLED' };
  const origin = publicOrigin(env);
  if (!origin) return invalid('FLOFI_PUBLIC_ORIGIN');
  let key: Buffer;
  try { key = editorApprovalKey(env); } catch { return invalid('FLOFI_SESSION_SECRET'); }
  const policy = editorHandoffPolicy(env);
  if (!policy.ok) return invalid('FLOFI_EDITOR_HANDOFF_POLICY');
  return Object.freeze({ enabled: true, origin, key, policy });
}

export const editorApprovalScheme = (key: Buffer): ApprovalLinkScheme => approvalLinkScheme(EDITOR_LINK_PREFIX, key, ['EDITOR_SESSION']);
export const editorScope = (accountId: string): RequesterScope => ({ kind: 'EDITOR_SESSION', ref: accountId });
/** The requester of a run the signed-in account starts from its own Editor. */
export function editorRequester(accountId: string, context: Readonly<Record<string, unknown>> = {}): ApprovalRequester {
  if (!ACCOUNT_ID.test(accountId)) throw new Error('ACCOUNT_SESSION_REQUIRED');
  return { kind: 'EDITOR_SESSION', ref: accountId, clientId: EDITOR_CLIENT_ID, displayName: EDITOR_DISPLAY_NAME, context };
}
/** BUILD-FLOFI-UFA-006: what the page showed its owner before they started the plan. The form of all of it is checked, and `terms` has to be the exact text of the document the server builds from it (`reviewedTerms`). */
export type EditorReview = { readonly terms: string; readonly wallets: TermWallets; readonly shown: unknown; readonly limit: unknown };
/**
 * The terms of this workflow, built again here and found to be exactly the ones that were shown. The figures of the plan (quotes, fees) are the ones the page had: they can only bind its own owner's plan, and
 * every one of them is compared with what is prepared later. Refused: a review of something else, and a limit that does not hold what the page worked out, or whose fees nobody knows.
 */
function reviewedTerms(workflow: unknown, steps: number, review: EditorReview): AuthorizationTerms | { readonly code: string } {
  const { wallets } = review, changed = { code: AUTHORIZATION_CODES.changed }, text = (value: unknown) => value === null || typeof value === 'string' && value.length <= 64;
  if (typeof review.terms !== 'string' || !wallets || !text(wallets.evm) || !text(wallets.solana)) return changed;
  const limit = shownLimit(review.limit), shown = shownPlan(review.shown, steps);
  if (review.limit != null && !limit || review.shown != null && !shown) return changed;
  let terms: AuthorizationTerms | null = null;
  try { terms = authorizationTerms(workflow as Workflow, wallets, shown, limit); } catch { /* not a workflow these terms can say */ }
  if (!terms || termsText(terms) !== review.terms) return changed;
  return !limitHolds(terms) ? { code: 'AUTHORIZATION_LIMIT_UNPROVEN' } : !termsFit(terms) ? { code: 'AUTHORIZATION_TOO_LARGE' } : terms;
}
const sameWallet = (a: WalletRef, b: WalletRef) => a.namespace === b.namespace
  && (a.namespace === 'eip155' ? a.address.toLowerCase() === b.address.toLowerCase() : a.address === b.address);
/**
 * The Editor's claim rule: only a wallet the requesting account holds (read now, never cached) may claim its handoff. Any read failure refuses.
 */
export function editorClaimPolicy(walletsOf: (accountId: string) => Promise<readonly WalletRef[]>): ClaimPolicy {
  return async (handoff, wallet) => {
    if (handoff.requesterKind !== 'EDITOR_SESSION' || !ACCOUNT_ID.test(handoff.requesterRef)) return { ok: false, code: 'EDITOR_ACCOUNT_INVALID' };
    let held: readonly WalletRef[];
    try { held = await walletsOf(handoff.requesterRef); } catch { return { ok: false, code: 'ACCOUNTS_UNAVAILABLE' }; }
    return held.some(candidate => sameWallet(candidate, wallet)) ? { ok: true } : { ok: false, code: 'EDITOR_WALLET_NOT_IN_ACCOUNT' };
  };
}
/** The verified FloFi account of this request (its session cookie and server-side record), or null. Next.js request scope only. */
async function requestAccount(env: Env): Promise<string | null> {
  const { accountHost, currentAccountSession } = await import('../accounts/account-host.ts');
  const host = await accountHost(env).catch(() => null);
  return (await currentAccountSession(host, env))?.accountId ?? null;
}
export type EditorContributorSeams = { readonly config?: EditorRunConfig; readonly account?: () => Promise<string | null> };
/** The Editor's contribution to /approve, or null while Editor runs are not enabled on this deployment. */
export function editorApprovalContributor(env: Env, seams: EditorContributorSeams = {}): ApprovalContributor | null {
  const config = seams.config ?? readEditorRunConfig(env);
  if (!config.enabled) return null;
  const account = seams.account ?? (() => requestAccount(env));
  return host => {
    const store = createAccountStore(host.db, host.tenantId);
    return { scheme: editorApprovalScheme(config.key), profiles: { EDITOR_SESSION: { policy: config.policy,
      claimPolicy: editorClaimPolicy(accountId => store.walletAddresses(accountId)),
      viewerRequester: async () => { const accountId = await account().catch(() => null); return accountId ? editorScope(accountId) : null; } } } };
  };
}

/**
 * BUILD-FLOFI-SINGLE-CARD-ONE-CONFIRMATION-001 (final security review): a failed in-place Authorize withdraws the account's own Editor handoff only
 * while NO workflow run exists for it (a refused claim, a run row the database refused). A run, live or ended, keeps its handoff as its record and
 * its count against the pending limit (one that could not be ended is left to its run and its expiry). The requester scope is this account's own:
 * another account's or another requester kind's handoff is never touched. Returns whether it was withdrawn.
 */
export async function withdrawUnstartedHandoff(deps: { readonly handoffs: Pick<ApprovalDeps['handoffs'], 'revokeForRequester'>;
  readonly runFor: (handoffId: string) => Promise<unknown> }, accountId: string, approvalId: string, now: Date): Promise<boolean> {
  if (!ACCOUNT_ID.test(accountId) || await deps.runFor(approvalId) !== null) return false;
  return (await deps.handoffs.revokeForRequester(approvalId, editorScope(accountId), now))?.status === 'REVOKED';
}
/**
 * BUILD-FLOFI-UFA-004: whether the plan of an earlier approval may run as if it had never been started. It may while no run of it exists, or when its run ended and nothing of it was done nor may have been.
 * Any doubt is a no: a payment nobody can tell from an unpaid one is never offered a second time. An approval whose run belongs to somebody else answers no as well.
 */
export async function mayRunAgain(runs: { readonly byHandoff: (id: string) => Promise<RunRecord | null>; readonly steps: (runId: string) => Promise<readonly RunStepRecord[]>; readonly groups: (runId: string) => Promise<readonly GroupRecord[]> },
  accountId: string, approvalId: string): Promise<boolean> {
  if (!ACCOUNT_ID.test(accountId) || !/^apr_[a-z2-7]{26}$/.test(approvalId)) return false;
  const run = await runs.byHandoff(approvalId), scope = editorScope(accountId);
  if (!run) return true;
  if (run.requester.kind !== scope.kind || run.requester.ref !== scope.ref || !['FAILED', 'CANCELLED', 'EXPIRED'].includes(run.state)) return false;
  const [steps, groups] = await Promise.all([runs.steps(run.runId), runs.groups(run.runId)]);
  return steps.every(step => ['PENDING', 'SKIPPED', 'BLOCKED', 'FAILED'].includes(step.state) && step.code !== WALLET_BATCH_OUTCOME_UNKNOWN)
    // A request that reached the wallet counts unless its refusal or its failure is recorded.
    && groups.every(group => !group.prepared || group.neverRan || group.state === 'FAILED' || group.code === WALLET_REQUEST_REJECTED || group.code === WALLET_BATCH_NOT_EXECUTED);
}
/**
 * The same, at the moment the plan is started anew. An earlier approval without a run is ended first, so its link can never make one beside the new one. False: a run of it exists after all, and is not one
 * that ended with nothing done.
 */
export async function endedBefore(runs: Parameters<typeof mayRunAgain>[0], handoffs: Pick<ApprovalDeps['handoffs'], 'revokeForRequester'>, accountId: string, approvalId: string, now: Date): Promise<boolean> {
  if (!await mayRunAgain(runs, accountId, approvalId)) return false;
  // The row's own lock decides between this and a claim of it: `unstarted` leaves an approval that has a run as it is.
  const status = (await handoffs.revokeForRequester(approvalId, editorScope(accountId), now, { unstarted: true }))?.status;
  return status !== 'PENDING' && status !== 'CLAIMED' || await runs.byHandoff(approvalId) !== null && mayRunAgain(runs, accountId, approvalId);
}
export type EditorRunStarted = { readonly approvalId: string; readonly approvalUrl: string; readonly expiresAt: string; readonly stepCount: number;
  readonly walletNamespaces: readonly string[]; readonly authority: 'NONE' };
export type EditorRunResult = { readonly ok: true; readonly value: EditorRunStarted } | { readonly ok: false; readonly code: string; readonly step?: number };
/**
 * Starts the workflow run of the account's own Canvas workflow: the workflow is re-read into the canonical multi-step strategy server-side
 * (`editorWorkflowStrategy`: nothing the browser says about amounts or steps is trusted beyond the exact canonical IR it sent), then the shared
 * approval service re-composes it, re-evaluates every step's gates and review blockers, rate-limits and stores ONE PENDING handoff with the
 * SEQUENTIAL plan. Returns the approval link (authority NONE) for the owner's own browser to open; nothing is claimed, signed or submitted.
 */
export async function startEditorRun(deps: Omit<ApprovalDeps, 'policy' | 'rules' | 'scheme'> & { readonly config: Extract<EditorRunConfig, { enabled: true }> },
  accountId: string, workflow: unknown, options: {
    /**
     * BUILD-FLOFI-SINGLE-CARD-ONE-CONFIRMATION-001: the Editor's in-place single-card run — ONE financial card handed off as a workflow run of that
     * one step (a SEQUENTIAL plan of one step), so it executes as a user-funded execution group. Only the in-place Authorize sets it, and only
     * once the deployment's database accepts one-step runs (migration 0032; checked by the caller). Never the "Run workflow" hand-off.
     */
    readonly singleStepRun?: boolean;
    /** BUILD-FLOFI-UFA-006: what its owner was shown and agreed to. The approval carries the server's own copy of it, and the run is held to it. */ readonly review?: EditorReview | undefined } = {}): Promise<EditorRunResult> {
  if (!ACCOUNT_ID.test(accountId)) return { ok: false, code: 'ACCOUNT_SESSION_REQUIRED' };
  const single = options.singleStepRun === true;
  const converted = editorWorkflowStrategy(workflow, { singleStep: single });
  if (!converted.ok) return converted;
  // Only a multi-step workflow is handed to a run (a SEQUENTIAL plan needs at least two steps), or exactly one step for the single-card run. Checked
  // before anything is stored, so a refusal never leaves a PENDING approval counting against the account's pending and hourly limits.
  const composed = composeWorkflowBound(converted.strategy, converted.workflowHash);
  if (composed.ok && (single ? composed.steps.length !== 1 : composed.steps.length < 2)) return { ok: false, code: 'EDITOR_WORKFLOW_NOT_SEQUENCE' };
  const terms = options.review && !single ? reviewedTerms(workflow, converted.stepCount, options.review) : null;
  if (terms && 'code' in terms) return { ok: false, code: terms.code };
  // A plan that several balances pay for never starts unseen: a page from before this has no review to send, and is asked to show it.
  if (converted.funding && !terms) return { ok: false, code: AUTHORIZATION_CODES.changed };
  // Written by the server, and immutable from then on: the claim reserves what the plan takes (UFA-004) and holds the run to what was agreed, or there is no run.
  const context = { ...converted.funding ? { funding: true } : {}, ...terms ? { authorization: keptTerms(terms) } : {} };
  const result = await requestApproval({ ...deps, origin: deps.config.origin, scheme: editorApprovalScheme(deps.config.key), policy: deps.config.policy,
    rules: EDITOR_HANDOFF_RULES }, editorRequester(accountId, context), converted.strategy, converted.workflowHash, single ? { singleStepRun: true } : {});
  if (!result.ok) return { ok: false, code: result.code };
  const value = result.value;
  // Only a run plan is handed to the run (2..8 steps, or the single-card run's one step); any other plan keeps its own per-flow path (not reached).
  if (value.executionPlan !== 'SEQUENTIAL') {
    await deps.handoffs.revokeForRequester(value.approvalId, editorScope(accountId), deps.now).catch(() => null);
    return { ok: false, code: 'EDITOR_WORKFLOW_NOT_SEQUENCE' };
  }
  return { ok: true, value: { approvalId: value.approvalId, approvalUrl: value.approvalUrl, expiresAt: value.expiresAt, stepCount: value.steps.length,
    walletNamespaces: value.walletNamespaces, authority: value.authority } };
}
