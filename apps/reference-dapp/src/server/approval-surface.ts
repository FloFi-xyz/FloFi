// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-DEVELOPER-001: the approval surface (`/approve`) this deployment serves — which requester kinds, how their approval links
 * resolve, and the shared handoff store and runtime behind them. Every FloFi surface that hands proposals to their owners registers
 * one contributor below: MCP (while its OAuth server is enabled), the Developer API (while it is enabled) and the conversational
 * channels (BUILD-CHANNELS-001, while a channel is enabled), automations (BUILD-AUTOMATION-001, while they are enabled) and the Editor
 * (BUILD-FLOFI-UNIVERSAL-SINGLE-AUTH-MAINNET-001, the signed-in account's own multi-step Canvas workflow, while workflow runs are enabled);
 * none adds a second approval page, store, secret format or claim path. With no contributor enabled, /approve answers
 * APPROVALS_NOT_ENABLED; without durable PostgreSQL state it answers APPROVAL_STORE_UNAVAILABLE (never memory, a file or /tmp).
 */
import { automationApprovalContributor } from '../automations/approval.ts';
import { channelApprovalContributor } from '../channels/approval-profile.ts';
import { mcpApprovalContributor } from '../mcp/approval-profile.ts';
import { developerApprovalContributor } from '../developer/approval-profile.ts';
import { editorApprovalContributor } from '../editor/approval.ts';
import { assembleApprovalSurface, createPgHandoffStore, deploymentEngineRuntime, type ApprovalContributor, type ApprovalHost, type ApprovalSurface, type CookieReader,
  type EngineRuntime } from '../platform/index.ts';
import { strategyCatalogPreparer } from './authoring-catalogs.ts';
import { platformStateHost } from './platform-state-host.ts';
import { workflowRunSurface } from './workflow-run-surface.ts';
import { remoteAutomationPolicy } from './automation-operation.ts';
import { flowRuntimeKind } from './flow-runtime.ts';

type Env = Readonly<Record<string, string | undefined>>;
/** The enabled contributors, in registration order. */
export function approvalContributors(env: Env): readonly ApprovalContributor[] {
  return [mcpApprovalContributor(env), developerApprovalContributor(env), channelApprovalContributor(env), automationApprovalContributor(env), editorApprovalContributor(env)]
    .filter((c): c is ApprovalContributor => c !== null);
}
async function approvalHost(env: Env): Promise<ApprovalHost> {
  try { return await platformStateHost(env); }
  catch { throw new Error('APPROVAL_STORE_UNAVAILABLE'); }
}
/** This request's approval surface. `cookie` reads this request's cookies; `options` are test seams (a host and runtime). */
export async function approvalSurface(env: Env, cookie: CookieReader, options: { readonly host?: ApprovalHost; readonly runtime?: EngineRuntime } = {}): Promise<ApprovalSurface> {
  const contributors = approvalContributors(env);
  if (!contributors.length) throw new Error('APPROVALS_NOT_ENABLED');
  const host = options.host ?? await approvalHost(env);
  // A proposal made on another instance recomposes here with the official catalogs it names (a test seam's runtime is used as given).
  const contributions = contributors.map(contribute => contribute(host, cookie)),
    runtime = options.runtime ?? { ...deploymentEngineRuntime(env), prepareCatalogs: strategyCatalogPreparer(env) };
  // BUILD-CHAT-E2E-001: multi-step workflows' runs, where this deployment enables them (each step re-gated with its requester kind's policy).
  const profiles = Object.assign({}, ...contributions.map(c => c.profiles)) as Parameters<typeof workflowRunSurface>[3];
  const surface = assembleApprovalSurface(contributions, createPgHandoffStore(host.db, host.tenantId), runtime, await workflowRunSurface(env, host, runtime, profiles));
  // BUILD-FLOFI-AUTOMATION-COMPLETE-001: on the remote runtime an automation's link is the API's, and its workflow run is operated here with the policy the API answers.
  if (flowRuntimeKind(env) !== 'remote' || surface.profiles.AUTOMATION_RULE) return surface;
  return { ...surface, runProfile: async kind => { const policy = kind === 'AUTOMATION_RULE' ? await remoteAutomationPolicy({ env }) : null; return policy && { policy }; } };
}
