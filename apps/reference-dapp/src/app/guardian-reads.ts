// SPDX-License-Identifier: AGPL-3.0-only
'use client';
import type { GuardiansAnswer } from './api/guardians/route';
import type { ConditionPreviewResult } from './api/automations/preview/route';
import type { GuardiansView } from '../automations/views';
import { guardianAutomationIn, UNSAVED_GUARDIAN, walletKey, type GuardianSettings } from '../domain/guardian-view';
import type { WorkflowOwner } from '../domain/saved-workflow';
import { previewCondition } from './automation-reads';

/**
 * BUILD-FLOFI-POSITION-GUARDIAN-001: the browser's reads of Guardians (`/api/guardians`), outside the page's Server Action queue. Callers at the same moment share one request; any failure
 * rejects with a closed code, and callers keep what they already show. Nothing is remembered here (`state/guardians.ts` does).
 */
const CODE = /^[A-Z][A-Z0-9_]{2,80}$/;
const inflight = new Map<string, Promise<GuardiansView>>();
/** `shown`: the wallet the page is about, read first when the account has more of them than one answer covers. `scope`: the account the page was loaded for; another one's are not answered (ACCOUNT_SESSION_CHANGED). */
export function guardiansSnapshot(signal?: AbortSignal, shown: WorkflowOwner | null = null, scope?: string): Promise<GuardiansView> {
  const key = `${shown ? walletKey(shown) : ''}${scope === undefined ? '' : `|${scope}`}`;
  // A caller managing a session-specific read must never join a request started under previous credentials.
  const shared = signal ? undefined : inflight.get(key);
  if (shared) return shared;
  // Bounded: a stalled read ends (the route's own budget is 60 s) instead of keeping the page waiting for ever.
  const timeout = AbortSignal.timeout(65_000);
  const request = fetch('/api/guardians', { method: 'GET', cache: 'no-store', credentials: 'same-origin', signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    headers: { ...shown ? { 'x-flofi-account': shown.address } : {}, ...scope === undefined ? {} : { 'x-flofi-conversation-scope': scope } } })
    .then(async response => {
      const body = await response.json().catch(() => null) as Partial<Extract<GuardiansAnswer, { ok: true }>> & { code?: unknown } | null;
      if (!response.ok || body?.ok !== true || !Array.isArray(body.value?.rules)) throw new Error(typeof body?.code === 'string' && CODE.test(body.code) ? body.code : 'AUTOMATION_UNAVAILABLE');
      return body.value;
    })
    .finally(() => { if (inflight.get(key) === request) inflight.delete(key); });
  if (!signal) inflight.set(key, request);
  return request;
}

/**
 * What a Guardian would watch in one wallet now, for a form that asks again as its owner changes it. The same read as the `previewGuardian` action, through the route conditions already use:
 * reading a wallet can take half a minute, and "Create" must not wait behind it. It saves nothing, and nothing of it is kept.
 */
export async function previewGuardianNow(settings: GuardianSettings, wallet: WorkflowOwner, signal: AbortSignal): Promise<ConditionPreviewResult> {
  const input = guardianAutomationIn(wallet, settings, UNSAVED_GUARDIAN);
  return input ? previewCondition(wallet, input, signal) : { ok: false, code: 'CONDITION_WALLET_NETWORK_MISMATCH' };
}
