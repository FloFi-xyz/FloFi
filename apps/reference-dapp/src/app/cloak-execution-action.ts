// SPDX-License-Identifier: AGPL-3.0-only
'use server';
import { currentAccountBootstrap } from '../server/conversation-scope';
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

/**
 * BUILD-CLOAK-AUTHORIZATION-HOTFIX-001 (P01): whether the unlocked wallet may fund a public deposit for this account, asked before a
 * deposit is simulated so Review never offers an authorization the gate will refuse. Three states are kept apart: a wallet connected in the
 * browser or one that unlocked the Cloak account is not, by either fact, linked to the FloFi account. `LINKED`: the account store holds the
 * wallet (the same predicate as the gate). `VERIFY`: it does not, and this session may link a wallet once the wallet proves ownership.
 * `CONFIRM_ACCOUNT`: it does not, and linking first needs a recent sign-in (the account's existing step-up rule). Whether another account
 * holds the wallet is never said here, only after that wallet's own proof. Read only: this records, links and authorizes nothing.
 * BUILD-FLOFI-PRODUCT-FIX-009 (P05): `SIGNED_OUT` (the FloFi session ended after the page loaded: signing in again is the step) is told apart from
 * `UNAVAILABLE` (private mode itself is not served now), so the person is never asked to retry something a retry cannot change.
 */
export type CloakDepositWallet = 'LINKED' | 'VERIFY' | 'CONFIRM_ACCOUNT' | 'SESSION_CHANGED' | 'SIGNED_OUT' | 'UNAVAILABLE';
export async function cloakDepositWalletStatus(accountId: string, depositor: string): Promise<CloakDepositWallet> {
  try {
    const scope = await currentPrivacyScope();
    if (!scope) {
      const { accountPresence } = await currentAccountBootstrap();
      return accountPresence?.accounts && !accountPresence.signedIn ? 'SIGNED_OUT' : 'UNAVAILABLE';
    }
    if (scope !== accountId) return 'SESSION_CHANGED';
    if (await currentPrivacyWallet(depositor)) return 'LINKED';
    if (typeof depositor !== 'string' || !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(depositor)) return 'UNAVAILABLE';
    const [{ accountHost, currentAccountSession }, { freshlyAuthenticated }] = await Promise.all([import('../accounts/account-host'), import('../accounts/account-session')]);
    const host = await accountHost(), session = host && await currentAccountSession(host);
    // The scope above is this same session's (opaque) conversation scope: a session gone since is a changed session.
    if (!session) return 'SESSION_CHANGED';
    return freshlyAuthenticated(session, new Date()) ? 'VERIFY' : 'CONFIRM_ACCOUNT';
  } catch { return 'UNAVAILABLE'; }
}

// Only public deposit details leave the browser. This action never signs, returns a reusable credential or submits.
export async function cloakExternalDepositGate(accountId: string, review: import('../server/cloak-deposit').ManagedDeposit,
  wire: string, lookup: boolean): Promise<boolean | 'CLOAK_SIMULATION_FAILED' | 'CLOAK_RPC_UNAVAILABLE'> {
  try {
    if (typeof review.wallet !== 'string' || !(await cloakExecutionGate(accountId, review.wallet)).ok) return false;
    const { presignCloakTransaction, withinBudget } = await import('../server/cloak-rpc');
    let failure: false | 'CLOAK_SIMULATION_FAILED' | 'CLOAK_RPC_UNAVAILABLE' = false;
    const allowed = withinBudget('external-deposit/' + accountId) && await presignCloakTransaction(wire, review, lookup, code => { failure = code; });
    return allowed && review.expiresAt > Date.now() && !cloakExecutionRefusal() || failure;
  } catch { return false; }
}
