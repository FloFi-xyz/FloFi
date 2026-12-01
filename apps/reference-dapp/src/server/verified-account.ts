// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-SECURITY-HARDENING-001: the verified FloFi account of the current request, independent of the Flight rollout gate.
 *
 * `withFlightAccess` and its relatives are rollout controls: with `FLOFI_BETA_ACCESS=open` (public rollout) they deliberately authenticate
 * nothing. Paid resources and privileged operations must not depend on that switch, so they ask here: the sealed HttpOnly account cookie AND
 * its unrevoked, unexpired server-side session record (`currentAccountSession`). A connected or remembered wallet, a wallet proof cookie or a
 * Privy session in the browser is not an account session. Read-only: it creates nothing. Any failure (no database, unreadable cookie, store
 * error) is "not signed in" (fail closed).
 */
import { accountHost, currentAccountSession } from '../accounts/account-host.ts';

type Env = Readonly<Record<string, string | undefined>>;
export type VerifiedAccount = { readonly accountId: string; readonly sessionId: string };

export async function verifiedAccount(env: Env = process.env): Promise<VerifiedAccount | null> {
  try {
    const session = await currentAccountSession(await accountHost(env), env);
    return session ? { accountId: session.accountId, sessionId: session.sessionId } : null;
  } catch { return null; }
}
