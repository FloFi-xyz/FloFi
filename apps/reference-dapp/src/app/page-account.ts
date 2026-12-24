// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-AI-ORCHESTRATION-001: the account a page was loaded for, for what the chat asks of automations and Guardians. Those are a wallet's, and the wallet is proven on every call as it always was. But
 * what they tell and whom they notify is also the signed-in account's, and the session follows the browser: another tab can sign in to a second account while this page still shows the first.
 *
 * `scope` is what the page was given when it was loaded (`accounts/account-scope.ts`). It is only compared, never used to find an account. A caller that names none is answered as before.
 */
import { accountHost, currentAccountSession } from '../accounts/account-host';
import { assertAccountScope } from '../accounts/account-scope';
import { platformStateHost } from '../server/platform-state-host';

/** Why nothing is read or changed: the browser is signed in to another account than the page's (ACCOUNT_SESSION_CHANGED), or that could not be told. Null: it is the same one, nobody is signed in any more, or the caller named none. */
export async function pageAccountRefusal(scope?: unknown): Promise<{ readonly ok: false; readonly code: 'ACCOUNT_SESSION_CHANGED' | 'AUTOMATION_UNAVAILABLE' } | null> {
  if (scope === undefined) return null;
  try {
    const session = await currentAccountSession(await accountHost(), process.env, 'throw');
    if (session) assertAccountScope(scope, (await platformStateHost()).tenantId, session.accountId);
    return null;
  } catch (cause) { return { ok: false, code: cause instanceof Error && cause.message === 'ACCOUNT_SESSION_CHANGED' ? 'ACCOUNT_SESSION_CHANGED' : 'AUTOMATION_UNAVAILABLE' }; }
}
/** `work` for the page's account, or the refusal. Nothing of it runs before the account is known to be the same one. */
export async function forPageAccount<T>(scope: unknown, work: () => Promise<T>): Promise<T | { ok: false; code: string }> { return await pageAccountRefusal(scope) ?? await work(); }
