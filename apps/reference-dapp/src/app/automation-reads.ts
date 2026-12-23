// SPDX-License-Identifier: AGPL-3.0-only
'use client';
import type { AutomationSnapshot } from './api/automations/overview/route';
import type { ConditionMarkets } from './api/automations/markets/route';
import type { ConditionPreviewResult } from './api/automations/preview/route';
import type { AutomationInput, GuardianAutomationInput } from '../automations/definition';
import type { WorkflowOwner } from '../domain/saved-workflow';

/**
 * BUILD-FLOFI-LIVE-CANVAS-WALLET-ACTIVITY-001: the Automations reads over the GET route `/api/automations/overview` (availability and the owner's
 * overview in parallel, outside the page's Server Action queue). Concurrent readers of the same owner and scope share one request (the
 * workspace's first load, the proposals notice, a focus refresh). Any failure rejects with a closed code; callers keep what they already show.
 */
export type { AutomationSnapshot };
/** Codes after which this deployment genuinely does not serve automations ("Coming soon"); any other refusal is temporary. */
export const AUTOMATIONS_OFF: ReadonlySet<string> = new Set(['AUTOMATIONS_NOT_ENABLED', 'AUTOMATION_CONFIGURATION_INVALID']);
const inflight = new Map<string, Promise<AutomationSnapshot>>();
export function automationSnapshot(owner: WorkflowOwner | null, scope: 'all' | 'overview' | 'availability' = 'all', signal?: AbortSignal): Promise<AutomationSnapshot> {
  // Availability names nobody: no wallet is sent with it.
  const reader = scope === 'availability' ? null : owner;
  const key = `${scope}|${reader ? `${reader.namespace}:${reader.address}` : ''}`;
  // A caller managing a session-specific read must never join a request started under previous credentials.
  const shared = signal ? undefined : inflight.get(key);
  if (shared) return shared;
  // Bounded: a stalled read ends (the route's own budget is 60 s), so the page shows Retry instead of loading forever.
  const timeout = AbortSignal.timeout(65_000);
  const request = fetch(`/api/automations/overview${scope === 'all' ? '' : `?scope=${scope}`}`, { method: 'GET', cache: 'no-store', credentials: 'same-origin',
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    headers: reader ? { 'x-flofi-account': reader.address } : {} })
    .then(async response => {
      const body = await response.json().catch(() => ({})) as { ok?: unknown; value?: unknown; code?: unknown };
      if (!response.ok || body.ok !== true) throw new Error(typeof body.code === 'string' && /^[A-Z][A-Z0-9_]{2,80}$/.test(body.code) ? body.code : 'AUTOMATION_UNAVAILABLE');
      return body.value as AutomationSnapshot;
    })
    .finally(() => { if (inflight.get(key) === request) inflight.delete(key); });
  if (!signal) inflight.set(key, request);
  return request;
}

export type { ConditionMarket, ConditionMarkets } from './api/automations/markets/route';
const CODE = /^[A-Z][A-Z0-9_]{2,80}$/;
const codeOf = (value: unknown, fallback: string) => typeof value === 'string' && CODE.test(value) ? value : fallback;
/**
 * BUILD-FLOFI-DEFI-INTELLIGENCE-001 (C05): what each comparison of a condition is worth now (`/api/automations/preview`). It saves nothing. Never shared or kept: the
 * answer can hold the owner's own figures. An aborted read rejects with nothing to say; every other failure is a closed code.
 */
export async function previewCondition(owner: WorkflowOwner, input: AutomationInput | GuardianAutomationInput, signal: AbortSignal): Promise<ConditionPreviewResult> {
  try {
    const response = await fetch('/api/automations/preview', { method: 'POST', cache: 'no-store', credentials: 'same-origin', signal: AbortSignal.any([signal, AbortSignal.timeout(65_000)]),
      headers: { 'content-type': 'application/json', 'x-flofi-account': owner.address }, body: JSON.stringify({ input }) });
    const body = await response.json().catch(() => ({})) as { ok?: unknown; value?: unknown; code?: unknown };
    return body.ok === true && body.value && typeof body.value === 'object' ? { ok: true, value: body.value as Extract<ConditionPreviewResult, { ok: true }>['value'] } : { ok: false, code: codeOf(body.code, 'AUTOMATION_UNAVAILABLE') };
  } catch (cause) {
    if (signal.aborted) throw cause;
    return { ok: false, code: 'AUTOMATION_UNAVAILABLE' };
  }
}
/** The yield markets a condition can name on a network (`/api/automations/markets`): public market data, no wallet. Rejects with a closed code. */
export async function conditionMarkets(network: string, search: string, signal: AbortSignal): Promise<ConditionMarkets> {
  const query = new URLSearchParams({ network, ...search ? { search } : {} });
  const response = await fetch(`/api/automations/markets?${query}`, { method: 'GET', credentials: 'same-origin', signal: AbortSignal.any([signal, AbortSignal.timeout(35_000)]) });
  const body = await response.json().catch(() => ({})) as { ok?: unknown; value?: unknown; code?: unknown };
  if (body.ok !== true) throw new Error(codeOf(body.code, 'MARKET_DATA_UNAVAILABLE'));
  return body.value as ConditionMarkets;
}
