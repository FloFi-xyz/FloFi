// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-AUTOMATION-SOLANA-003 (ADR-0014): scheduled payments on Railway. The API answers `POST /v1/scheduled-payments/:method` behind its bearer token, for the owner in the server-to-server header the web
 * server sets from the verified wallet session. The worker's sweep sends what is due. Only recovery stays available with scheduling off.
 */
import { randomUUID } from 'node:crypto';
import { executionRefusal } from '../server/execution-guard.ts';
import { noncesNow, onMainnet } from './network.ts';
import { HttpError, type Database, type Logger, type Route } from '@defi-workflow-engine/cloud-runtime';
import { NOTIFICATION_ACCOUNT_HEADER } from '../automations/api-headers.ts';
import { ACCOUNT_ID } from '../automations/subscriptions.ts';
import { workflowOwner, WORKFLOW_OWNER_HEADER } from '../domain/saved-workflow.ts';
import { readScheduledPaymentsConfig, recoveryNetwork } from './config.ts';
import { paymentAvailability, workerKey, isScheduledPaymentOperation, scheduledPaymentAnswer, scheduledPaymentParts, type ScheduledPaymentSeams } from './operations.ts';
import { createScheduledPaymentRunner } from './runner.ts';

type Env = Readonly<Record<string, string | undefined>>;
export function scheduledPaymentRoutes(env: Env, { db, tenantId }: { readonly db: Database; readonly tenantId: string }, seams: ScheduledPaymentSeams = {}): Route[] {
  const config = readScheduledPaymentsConfig(env);
  return [{ method: 'POST', name: 'scheduled-payments', pattern: /^\/v1\/scheduled-payments\/([A-Za-z]{1,40})$/, handler: async (request, match) => {
    const method = match[1]!, body = request.body as { args?: unknown } | null;
    if (!body || typeof body !== 'object' || !Array.isArray(body.args) || Object.keys(body).length !== 1) throw new HttpError(400, 'SCHEDULED_PAYMENT_INPUT_INVALID');
    if (method === 'availability') return { status: 200, body: { ok: true, value: await paymentAvailability(config, db, tenantId) } };
    if (!isScheduledPaymentOperation(method)) throw new HttpError(404, 'SCHEDULED_PAYMENT_OPERATION_UNKNOWN');
    const owner = workflowOwner(request.headers[WORKFLOW_OWNER_HEADER]);
    if (!owner) throw new HttpError(401, 'WALLET_SESSION_REQUIRED');
    // The FloFi account of the same request, verified by the web server like the owner. Absent: none.
    const account = request.headers[NOTIFICATION_ACCOUNT_HEADER];
    if (account !== undefined && (typeof account !== 'string' || !ACCOUNT_ID.test(account))) throw new HttpError(400, 'SCHEDULED_PAYMENT_INPUT_INVALID');
    return { status: 200, body: await scheduledPaymentAnswer(config, db, tenantId, owner, method, body.args, account ?? null, seams, recoveryNetwork(env)) };
  } }];
}
/** The worker's part, or why it is off. */
export async function scheduledPaymentSweep(env: Env, db: Database, tenantId: string, logger: Pick<Logger, 'info'>, seams: ScheduledPaymentSeams = {}): Promise<{ readonly sweep: () => Promise<unknown>; readonly stop: () => Promise<void> } | { readonly disabled: string; readonly reason: string | null }> {
  const config = readScheduledPaymentsConfig(env);
  if (!config.enabled) return { disabled: config.code, reason: config.reason };
  const parts = scheduledPaymentParts(config, db, tenantId, seams);
  if (!await parts.store.installed()) return { disabled: 'SCHEDULED_PAYMENTS_SCHEMA_REQUIRED', reason: null };
  const id = randomUUID(), key = workerKey(config, tenantId);
  let running: Promise<unknown> | null = null, stopping = false;
  const withdraw = () => parts.store.withdrawWorker(key, id);
  async function pass() {
    try {
      // A runner can recover an unanswered send or simulation per item. Such a pass cannot certify availability.
      // An ordinary simulation refusal is an RPC response and only affects that payment.
      let rpcFailed = false;
      const runner = createScheduledPaymentRunner({ ...parts, log: (event, fields) => logger.info(event, fields),
        rpc: async (method, params) => {
          try { return await parts.rpc(method, params); }
          catch (cause) { rpcFailed = true; throw cause; }
        },
      });
      const result = await runner.run();
      if (stopping || rpcFailed || executionRefusal(env)) await withdraw();
      else {
        await onMainnet(parts.rpc);
        await noncesNow(parts.rpc, []);
        if (!stopping) await parts.store.advertiseWorker(key, id);
      }
      return result;
    } catch (error) { await withdraw(); throw error; }
  }
  return {
    sweep: () => stopping ? Promise.resolve() : running ??= pass().finally(() => { running = null; }),
    async stop() { stopping = true; await withdraw(); await running?.catch(() => undefined); await withdraw(); },
  };
}
