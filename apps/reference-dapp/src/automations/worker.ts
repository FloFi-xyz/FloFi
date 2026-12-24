// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-AUTOMATION-001: automations hosted by the Railway worker (`backend/main.ts worker`, via `backend/automation-worker.ts`).
 *
 *   discovery   the worker's sweep (every 60 s) runs `sweepAutomations`: expire, enqueue due rules, sync approvals, retention — the
 *               scheduler heartbeat, with no cron, no plan upgrade and no new service
 *   processing  the worker's own claim loop runs `automation.evaluate` (and `automation.notify` when Telegram is configured on this
 *               process); the same fenced leases, deduplication and retries as every other work item
 *
 * It needs no FLOFI_AUTOMATION_SECRET (`readAutomationWorkerConfig`) and no engine runtime: nothing here can run a flow, mint an approval,
 * sign or submit. The protected `/api/automations/dispatch` endpoint stays available for deployments without a worker (Previews), and
 * both may run at once: every step is idempotent.
 */
import type { Database, Logger, WorkHandler } from '@defi-workflow-engine/cloud-runtime';
import { readAutomationWorkerConfig } from './config.ts';
import { DISPATCH_LIMITS, sweepAutomations } from './dispatch.ts';
import { automationLogger } from './log.ts';
import { automationHandlers, automationWorkRuntime, channelNotifierUnavailable, linkedAddressProbe, type AutomationSeams } from './runtime.ts';

type Env = Readonly<Record<string, string | undefined>>;
/** `telegramUnavailable` (P04-B): the channel configuration's refusal code when this worker cannot deliver Telegram notifications. */
export type AutomationWorkerParts = { readonly handlers: Readonly<Record<string, WorkHandler>>; readonly sweep: () => Promise<unknown>; readonly telegram: boolean;
  readonly telegramUnavailable: { readonly code: string; readonly reason: string | null } | null;
  /** P01 (BUILD-FLOFI-PRODUCT-FIX-002): counts of linked chats whose stored address this worker can / cannot open; null without a notifier. */
  readonly addressProbe: () => Promise<{ readonly checked: number; readonly unreadable: number } | null> };
/** Retention only deletes what is weeks or months old: the worker's minute sweep applies it this often. */
const RETENTION_EVERY_MS = 10 * 60_000;
/** `seams` are the tests' clock, price source and Bot API double; production passes none. */
export function automationWorkerParts(env: Env, db: Database, tenantId: string, logger: Logger,
  seams: AutomationSeams & { readonly now?: () => Date } = {}): AutomationWorkerParts | { readonly disabled: string; readonly reason: string | null } {
  const config = readAutomationWorkerConfig(env);
  if (!config.enabled) return { disabled: config.code, reason: 'reason' in config ? config.reason ?? null : null };
  if (config.tenantId !== tenantId) return { disabled: 'AUTOMATION_TENANT_MISMATCH', reason: null };
  const rt = automationWorkRuntime(env, config, { db, tenantId }, automationLogger(logger), seams.now ?? (() => new Date()), seams);
  const all = automationHandlers(rt);
  // Telegram delivery needs the Channels configuration on this process; without it, notification items are left (unclaimed) to the
  // web deployment's dispatch instead of being recorded as undeliverable here.
  const handlers: Readonly<Record<string, WorkHandler>> = rt.notifier ? all : { 'automation.evaluate': all['automation.evaluate'] };
  let prunedAt: number | null = null;
  const sweep = () => {
    const at = rt.now().getTime(), prune = prunedAt === null || Math.abs(at - prunedAt) >= RETENTION_EVERY_MS;
    // Counted from a pass that ended: one that failed deleted nothing for certain, so the next sweep prunes again.
    return sweepAutomations(rt, DISPATCH_LIMITS, Date.now() + DISPATCH_LIMITS.budgetMs, prune).then(result => { if (prune) prunedAt = at; return result; });
  };
  return { handlers, sweep, telegram: rt.notifier !== null,
    telegramUnavailable: rt.notifier ? null : channelNotifierUnavailable(env, { tenantId }) ?? { code: 'TELEGRAM_ADAPTER_UNAVAILABLE', reason: null },
    addressProbe: () => rt.notifier ? linkedAddressProbe(env, { db, tenantId }) : Promise.resolve(null) };
}
