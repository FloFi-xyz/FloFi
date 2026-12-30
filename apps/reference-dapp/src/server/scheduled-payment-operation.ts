// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-AUTOMATION-SOLANA-003 (ADR-0014): the web server's boundary of scheduled Solana payments (the pattern of `delegation-operation.ts`). The owner the browser names is only a hint: it must be the Solana
 * wallet THIS request proved with its HttpOnly session. Remote runtime: forwarded to the API, which alone has the key signed payments are stored under. Embedded: only where this is not a hosted deployment, which
 * has no worker of its own to send what is due.
 */
import { randomUUID } from 'node:crypto';
import { betaIdentityHeaders, currentBetaIdentity } from '../flight/beta-context.ts';
import { workflowOwner, WORKFLOW_OWNER_HEADER, type WorkflowOwner } from '../domain/saved-workflow.ts';
import { NOTIFICATION_ACCOUNT_HEADER } from '../automations/api-headers.ts';
import { readAutomationConfig } from '../automations/config.ts';
import { automationHost } from '../automations/runtime.ts';
import { readScheduledPaymentsConfig, recoveryNetwork } from '../scheduled-payments/config.ts';
import { isScheduledPaymentOperation, scheduledPaymentAnswer, paymentAvailability, type ScheduledPaymentOperation } from '../scheduled-payments/operations.ts';
import { notificationAccount } from './automation-operation.ts';
import { cloudApiBaseUrl, type FlowResult } from './cloud-api-client.ts';
import { isHostedDeployment } from './deployment.ts';
import { flowRuntimeKind } from './flow-runtime.ts';
import { currentSolanaSession } from './session-principal.ts';

type Env = Readonly<Record<string, string | undefined>>;
type Seams = { readonly session?: () => Promise<{ readonly account: string } | null>; readonly account?: () => Promise<string | null>; readonly transport?: typeof fetch; readonly env?: Env };
const CODE = /^[A-Z][A-Z0-9_]{2,80}$/, off = { ok: false as const, code: 'SCHEDULED_PAYMENTS_NOT_ENABLED' };
/** What may already have been applied when its answer is lost. */
const CHANGES: ReadonlySet<ScheduledPaymentOperation> = new Set(['create', 'submit', 'pause', 'resume', 'stop']);

async function remote(env: Env, transport: typeof fetch, method: string, args: readonly unknown[], owner: WorkflowOwner | null, account: string | null = null) {
  const base = cloudApiBaseUrl(env)!;
  const response = await transport(new URL(`v1/scheduled-payments/${method}`, base.href.endsWith('/') ? base : new URL(base.href + '/')), { method: 'POST', cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(30_000),
    headers: { 'content-type': 'application/json', 'x-request-id': randomUUID(), ...betaIdentityHeaders(currentBetaIdentity()), ...env.API_AUTH_TOKEN ? { authorization: `Bearer ${env.API_AUTH_TOKEN}` } : {},
      ...owner ? { [WORKFLOW_OWNER_HEADER]: `${owner.namespace}:${owner.address}` } : {}, ...account ? { [NOTIFICATION_ACCOUNT_HEADER]: account } : {} }, body: JSON.stringify({ args }) });
  return response.status === 404 ? off : await response.json().catch(() => null) as { ok?: unknown; value?: unknown; code?: unknown } | null;
}
async function embedded(env: Env) {
  const config = readScheduledPaymentsConfig(env), automations = readAutomationConfig(env);
  if (!automations.enabled || isHostedDeployment(env)) return null;
  const host = await automationHost(env, automations);
  return 'code' in host ? null : { config, host };
}
export async function scheduledPaymentOperation<T>(method: ScheduledPaymentOperation, args: readonly unknown[], expected: WorkflowOwner, seams: Seams = {}): Promise<FlowResult<T>> {
  const env = seams.env ?? process.env;
  try {
    if (!isScheduledPaymentOperation(method) || expected?.namespace !== 'solana' || !workflowOwner(`${expected.namespace}:${expected.address}`)) return { ok: false, code: 'WALLET_SESSION_REQUIRED' };
    const session = await (seams.session ?? currentSolanaSession)();
    if (session?.account !== expected.address) return { ok: false, code: 'WALLET_SESSION_REQUIRED' };
    const owner: WorkflowOwner = { namespace: 'solana', address: session.account };
    // Only a new plan is tied to the account it is made in.
    const account = method === 'create' ? await (seams.account ?? notificationAccount)() : null;
    if (flowRuntimeKind(env) !== 'remote') {
      const here = await embedded(env);
      return here ? await scheduledPaymentAnswer(here.config, here.host.db, here.host.tenantId, owner, method, args, account, {}, recoveryNetwork(env)) as FlowResult<T> : off;
    }
    const body = await remote(env, seams.transport ?? fetch, method, args, owner, account).catch(() => null);
    if (body?.ok === true && 'value' in body) return { ok: true, value: body.value as T };
    if (body?.ok === false && typeof body.code === 'string' && CODE.test(body.code)) return { ok: false, code: body.code };
    return { ok: false, code: CHANGES.has(method) ? 'SCHEDULED_PAYMENTS_OUTCOME_UNKNOWN' : 'SCHEDULED_PAYMENTS_UNAVAILABLE' };
  } catch (cause) { return { ok: false, code: cause instanceof Error && CODE.test(cause.message) ? cause.message : 'SCHEDULED_PAYMENTS_UNAVAILABLE' }; }
}
/** Whether this deployment can show the plans and recovery section (names nobody). */
export async function scheduledPaymentsAvailable(seams: Pick<Seams, 'transport' | 'env'> = {}): Promise<boolean> {
  const env = seams.env ?? process.env;
  try {
    if (flowRuntimeKind(env) === 'remote') { const body = await remote(env, seams.transport ?? fetch, 'availability', [], null); return body?.ok === true && 'value' in body && (body.value as { recovery?: unknown } | null)?.recovery === true; }
    const here = await embedded(env);
    return here !== null && (await paymentAvailability(here.config, here.host.db, here.host.tenantId)).recovery;
  } catch { return false; }
}
