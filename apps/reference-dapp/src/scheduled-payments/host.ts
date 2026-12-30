// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-AUTOMATION-SOLANA-003 (ADR-0014): scheduled payments on Railway. The API answers `POST /v1/scheduled-payments/:method` behind its bearer token, for the owner in the server-to-server header the web
 * server sets from the verified wallet session. The worker's sweep sends what is due. Both are off without FLOFI_SCHEDULED_PAYMENTS=enabled (`config.ts`).
 */
import { HttpError, type Database, type Logger, type Route } from '@defi-workflow-engine/cloud-runtime';
import { NOTIFICATION_ACCOUNT_HEADER } from '../automations/api-headers.ts';
import { ACCOUNT_ID } from '../automations/subscriptions.ts';
import { workflowOwner, WORKFLOW_OWNER_HEADER } from '../domain/saved-workflow.ts';
import { readScheduledPaymentsConfig } from './config.ts';
import { isScheduledPaymentOperation, scheduledPaymentAnswer, scheduledPaymentParts, type ScheduledPaymentSeams } from './operations.ts';
import { createScheduledPaymentRunner } from './runner.ts';

type Env = Readonly<Record<string, string | undefined>>;
export function scheduledPaymentRoutes(env: Env, { db, tenantId }: { readonly db: Database; readonly tenantId: string }, seams: ScheduledPaymentSeams = {}): Route[] {
  const config = readScheduledPaymentsConfig(env);
  return [{ method: 'POST', name: 'scheduled-payments', pattern: /^\/v1\/scheduled-payments\/([A-Za-z]{1,40})$/, handler: async (request, match) => {
    const method = match[1]!, body = request.body as { args?: unknown } | null;
    if (!body || typeof body !== 'object' || !Array.isArray(body.args) || Object.keys(body).length !== 1) throw new HttpError(400, 'SCHEDULED_PAYMENT_INPUT_INVALID');
    if (method === 'availability') return { status: 200, body: { ok: true, value: { enabled: config.enabled && await scheduledPaymentParts(config, db, tenantId, seams).store.installed() } } };
    if (!isScheduledPaymentOperation(method)) throw new HttpError(404, 'SCHEDULED_PAYMENT_OPERATION_UNKNOWN');
    const owner = workflowOwner(request.headers[WORKFLOW_OWNER_HEADER]);
    if (!owner) throw new HttpError(401, 'WALLET_SESSION_REQUIRED');
    // The FloFi account of the same request, verified by the web server like the owner. Absent: none.
    const account = request.headers[NOTIFICATION_ACCOUNT_HEADER];
    if (account !== undefined && (typeof account !== 'string' || !ACCOUNT_ID.test(account))) throw new HttpError(400, 'SCHEDULED_PAYMENT_INPUT_INVALID');
    return { status: 200, body: await scheduledPaymentAnswer(config, db, tenantId, owner, method, body.args, account ?? null, seams) };
  } }];
}
/** The worker's part, or why it is off. */
export async function scheduledPaymentSweep(env: Env, db: Database, tenantId: string, logger: Pick<Logger, 'info'>, seams: ScheduledPaymentSeams = {}): Promise<{ readonly sweep: () => Promise<unknown> } | { readonly disabled: string; readonly reason: string | null }> {
  const config = readScheduledPaymentsConfig(env);
  if (!config.enabled) return { disabled: config.code, reason: config.reason };
  const parts = scheduledPaymentParts(config, db, tenantId, seams);
  if (!await parts.store.installed()) return { disabled: 'SCHEDULED_PAYMENTS_SCHEMA_REQUIRED', reason: null };
  const runner = createScheduledPaymentRunner({ ...parts, log: (event, fields) => logger.info(event, fields) });
  let running: Promise<unknown> | null = null;
  return { sweep: () => running ??= runner.run().finally(() => { running = null; }) };
}
