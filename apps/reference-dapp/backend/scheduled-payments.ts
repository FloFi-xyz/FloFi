// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-AUTOMATION-SOLANA-003 (ADR-0014): scheduled Solana payments on the Railway API and worker, with the worker opt-in and owner recovery always registered. Neither has a key that can sign a payment:
 * the owner's wallet signed each one in advance, and the worker sends those bytes or nothing (docs/deploy/SCHEDULED-PAYMENTS.md).
 */
import type { Database, Logger, Route } from '@defi-workflow-engine/cloud-runtime';
import { installSourceResolution } from './source-resolution.ts';

type Env = Readonly<Record<string, string | undefined>>;
export async function loadScheduledPaymentsApi(env: Env, deps: { readonly db: Database; readonly tenantId: string }): Promise<Route[]> {
  installSourceResolution();
  return (await import('../src/scheduled-payments/host.ts')).scheduledPaymentRoutes(env, deps);
}
export async function pruneStoppedPayments(db: Database, tenantId: string, now: number) {
  const { createScheduledPaymentStore, KEPT_DAYS } = await import('../src/scheduled-payments/pg-store.ts');
  const store = createScheduledPaymentStore(db, tenantId);
  if (!await store.installed()) return 0;
  return store.prune(new Date(now - KEPT_DAYS * 86_400_000));
}
export async function loadScheduledPaymentsWorker(env: Env, db: Database, tenantId: string, logger: Logger) {
  installSourceResolution();
  return (await import('../src/scheduled-payments/host.ts')).scheduledPaymentSweep(env, db, tenantId, logger);
}
