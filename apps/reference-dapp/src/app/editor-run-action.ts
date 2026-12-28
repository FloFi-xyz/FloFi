// SPDX-License-Identifier: AGPL-3.0-only
'use server';
/**
 * BUILD-FLOFI-UNIVERSAL-SINGLE-AUTH-MAINNET-001: the Editor's "Run workflow" — a multi-step workflow the owner built and simulated on the Canvas
 * starts the SAME workflow run chats, MCP clients and channels start, without rebuilding it elsewhere (`src/editor/approval.ts`).
 *
 * The requester is the verified FloFi account session of this request (sealed HttpOnly cookie + unrevoked server-side record), never an argument;
 * without one nothing is created (ACCOUNT_SESSION_REQUIRED). The Canvas workflow is only the canonical IR the owner authored: the server re-reads
 * it into the canonical strategy, requires every composed step to reproduce its Canvas node exactly, re-composes it in the shared approval
 * service, re-evaluates every step's gates and review blockers and rate-limits it. The result is ONE pending approval (authority NONE) whose link
 * the browser opens: `/approve`, where the owner proves the wallet and chooses "Confirm each step" or "Authorize once". Nothing here claims,
 * simulates, signs or submits anything.
 */
import { headers } from 'next/headers';
import { accountHost, currentAccountSession } from '../accounts/account-host';
import { endedBefore, mayRunAgain, readEditorRunConfig, startEditorRun, type EditorReview, type EditorRunStarted } from '../editor/approval';
import { createPgHandoffStore, createPgWorkflowRunStore, deploymentEngineRuntime, fixedWindow } from '../platform/index';
import { EMBEDDED_APPROVAL_PATH } from '../server/embedded-approval';
import type { NetworkFeeFacts } from '../domain/network-fees';
import { prepareCatalogs } from '../server/editor-catalogs';
import { networkFeeFacts } from '../server/network-fee-facts';
import { platformStateHost } from '../server/platform-state-host';

type Result<T> = { ok: true; value: T } | { ok: false; code: string; step?: number };
const CODE = /^[A-Z][A-Z0-9_]{2,80}$/;
const failure = (cause: unknown, fallback = 'EDITOR_RUN_FAILED'): { ok: false; code: string } =>
  ({ ok: false, code: cause instanceof Error && CODE.test(cause.message) ? cause.message : fallback });

/** Whether this deployment lets the Editor start workflow runs (no account needed: it reveals nothing about anyone). */
export async function editorWorkflowRunAvailability(): Promise<{ readonly enabled: boolean }> {
  return { enabled: readEditorRunConfig(process.env).enabled };
}

/** BUILD-FLOFI-UFA-005: how network fees can be paid in this deployment, and the gas prices now (no account needed: it reveals nothing about anyone). Null: not known now. */
export async function editorNetworkFeeFacts(): Promise<NetworkFeeFacts | null> {
  return networkFeeFacts().catch(() => null);
}

/** BUILD-FLOFI-UFA-004: whether the plan started with this approval may be offered again (`mayRunAgain`), for the account it belongs to. Null: nobody can tell now. It changes nothing. */
export async function editorWorkflowMayRunAgain(approvalId: string): Promise<boolean | null> {
  try {
    const env = process.env, accounts = await accountHost(env).catch(() => null), session = await currentAccountSession(accounts, env);
    if (!session || typeof approvalId !== 'string') return null;
    const host = await platformStateHost(env);
    return await mayRunAgain(createPgWorkflowRunStore(host.db, host.tenantId), session.accountId, approvalId);
  } catch { return null; }
}

/**
 * Starts the workflow run of this account's own multi-step Canvas workflow and returns its approval link (authority NONE). Refusals are closed
 * codes: EDITOR_RUNS_NOT_ENABLED, ACCOUNT_SESSION_REQUIRED, EDITOR_WORKFLOW_* (with the 0-based `step` that could not be represented exactly),
 * the composition's and gates' own codes, REVIEW_BLOCKED, HANDOFF_RATE_LIMITED, HANDOFF_PENDING_LIMIT.
 */
export async function startEditorWorkflowRun(workflow: unknown, /** BUILD-FLOFI-UFA-004: the approval this plan was started with before. Refused with EDITOR_RUN_ALREADY_STARTED unless nothing of it was done. */ before: string | null = null,
  /** BUILD-FLOFI-UFA-006: what the page showed and its owner agreed to by starting it. The server builds it again and refuses anything else (AUTHORIZATION_REVIEW_CHANGED). */ review: EditorReview | null = null): Promise<Result<EditorRunStarted>> {
  try {
    const env = process.env, config = readEditorRunConfig(env);
    if (!config.enabled) return { ok: false, code: 'EDITOR_RUNS_NOT_ENABLED' };
    // The embedded approval route's wallet authority stays isolated from the account (as for history principals).
    if ((await headers()).get('x-flofi-pathname') === EMBEDDED_APPROVAL_PATH) return { ok: false, code: 'EDITOR_RUNS_NOT_ENABLED' };
    const accounts = await accountHost(env).catch(() => null), session = await currentAccountSession(accounts, env);
    if (!session) return { ok: false, code: 'ACCOUNT_SESSION_REQUIRED' };
    await prepareCatalogs(workflow);
    const host = await platformStateHost(env), handoffs = createPgHandoffStore(host.db, host.tenantId);
    if (before !== null && !await endedBefore(createPgWorkflowRunStore(host.db, host.tenantId), handoffs, session.accountId, before, new Date())) return { ok: false, code: 'EDITOR_RUN_ALREADY_STARTED' };
    return await startEditorRun({ config, origin: config.origin, handoffs, allow: fixedWindow(host.db, host.tenantId).allow,
      runtime: deploymentEngineRuntime(env), now: new Date() }, session.accountId, workflow, review ? { review } : {});
  } catch (cause) { return failure(cause); }
}
