// SPDX-License-Identifier: AGPL-3.0-only
'use server';
import { cloakExecutionRefusal } from '../server/execution-guard';
import { currentPrivacyScope, currentPrivacyWallet } from '../privacy/session';

/**
 * BUILD-PRIVACY-009: asked before every Cloak operation records anything or opens a wallet prompt. Signed-in only, and
 * refused while the operator's emergency pause (`FLOFI_EXECUTION_PAUSED`) is on. Only a public deposit supplies its funding wallet. The gate grants no
 * authority: the person's wallet approval is still required for every signature.
 */
export async function cloakExecutionGate(accountId: string, depositor?: string): Promise<{ ok: true } | { ok: false; code: string }> {
  const scope = await currentPrivacyScope();
  if (!scope) return { ok: false, code: 'CLOAK_UNAVAILABLE' };
  if (scope !== accountId) return { ok: false, code: 'CLOAK_SESSION_CHANGED' };
  if (depositor !== undefined) {
    const linked = await currentPrivacyWallet(depositor).catch(() => null);
    if (linked === null) return { ok: false, code: 'CLOAK_UNAVAILABLE' };
    if (!linked) return { ok: false, code: 'CLOAK_WALLET_NOT_LINKED' };
  }
  const paused = cloakExecutionRefusal();
  return paused ? { ok: false, code: paused } : { ok: true };
}

// Only public deposit details leave the browser. This action never signs, returns a reusable credential or submits.
export async function cloakExternalDepositGate(accountId: string, review: import('../server/cloak-deposit').ManagedDeposit,
  wire: string, lookup: boolean): Promise<boolean> {
  try {
    if (typeof review.wallet !== 'string' || !(await cloakExecutionGate(accountId, review.wallet)).ok) return false;
    const { presignCloakTransaction, withinBudget } = await import('../server/cloak-rpc');
    return withinBudget('external-deposit/' + accountId) && await presignCloakTransaction(wire, review, lookup) &&
      review.expiresAt > Date.now() && !cloakExecutionRefusal();
  } catch { return false; }
}
