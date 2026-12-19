// SPDX-License-Identifier: AGPL-3.0-only
'use server';
import { executionRefusal } from '../server/execution-guard';
import { currentPrivacyScope } from '../privacy/session';

/**
 * BUILD-PRIVACY-009: asked before every Cloak operation records anything or opens a wallet prompt. Staging only, signed-in only, and
 * refused while the operator's emergency pause (`FLOFI_EXECUTION_PAUSED`) is on. It receives nothing about the operation and grants no
 * authority: the person's wallet approval is still required for every signature.
 */
export async function cloakExecutionGate(): Promise<{ ok: true } | { ok: false; code: string }> {
  if (!await currentPrivacyScope()) return { ok: false, code: 'CLOAK_UNAVAILABLE' };
  const paused = executionRefusal();
  return paused ? { ok: false, code: paused } : { ok: true };
}
