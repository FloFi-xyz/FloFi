// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-AUTH-WALLETS-001 / BUILD-FLOFI-PRIVY-UX-001: the request-scoped account context for server actions and route handlers.
 *
 * Accounts live in the deployment's PostgreSQL platform state (no filesystem or in-memory fallback): a deployment without
 * `DATABASE_URL` offers no account sign-in and says so, while `/app` keeps working without an account. The current account is
 * the sealed HttpOnly cookie *and* an unrevoked, unexpired server-side session record — never browser state.
 */
import { cookies } from 'next/headers';
import { platformStateHost } from '../server/platform-state-host.ts';
import { requestOrigin } from '../server/session-principal.ts';
import { sessionCookieName } from '../server/session-cookie.ts';
import { ACCOUNT_MOVE_COOKIE, ACCOUNT_SESSION_COOKIE, ACCOUNT_SESSION_TTL_SECONDS, readAccountSession, readMoveIntent, safeReturnPath, sealAccountSession,
  sealMoveIntent, type AccountIntent, type AccountSessionToken, type SealedMoveIntent } from './account-session.ts';
import { createAccountStore, type AccountStore } from './account-store.ts';
import { createAccountService, type AccountService, type SignInOutcome } from './account-service.ts';
import { createPrivyServer, privyConfig, type PrivyBrowserConfig } from './privy-server.ts';
import { turnkeyConfig } from './turnkey-server.ts';
import { walletOrigin } from './wallet-origin.ts';

type Env = Readonly<Record<string, string | undefined>>;
export type AccountHost = { readonly store: AccountStore; readonly service: AccountService; readonly privy: PrivyBrowserConfig | null };
/**
 * What this deployment offers. Nothing is shown as available unless it can actually run. BUILD-FLOFI-PRIVY-UX-001: Google, email and Web3
 * wallet sign-in and the FloFi wallets (create, import, sign) all run through Privy; Apple only once the owner enabled it in Privy and here.
 * `legacyWallets`: the export of wallets created in FloFi Wallet (Turnkey) before Privy, on FloFi Wallet's own origin.
 */
export type AccountAvailability = { readonly accounts: boolean; readonly google: boolean; readonly apple: boolean; readonly email: boolean;
  readonly wallet: boolean; readonly managedWallets: boolean; readonly legacyWallets: boolean };

export async function accountHost(env: Env = process.env): Promise<AccountHost | null> {
  if (!env.DATABASE_URL) return null;
  const { db, tenantId } = await platformStateHost(env);
  const config = privyConfig(env), privy = config ? createPrivyServer(config) : null;
  const store = createAccountStore(db, tenantId);
  return { store, service: createAccountService({ store, privy }), privy: privy?.browser() ?? null };
}
export function accountAvailability(env: Env, host: AccountHost | null): AccountAvailability {
  const accounts = host !== null, privy = accounts && host.privy !== null;
  return { accounts, google: privy, apple: privy && host!.privy!.apple, email: privy, wallet: privy, managedWallets: privy,
    legacyWallets: accounts && turnkeyConfig(env) !== null && walletOrigin(env) !== null };
}

/** HttpOnly, host-only, Path=/ for the HTTPS __Host- name. Lax for provider redirects; server actions also check Origin. */
export const accountCookieOptions = (secure: boolean, maxAge: number) => ({ httpOnly: true, sameSite: 'lax' as const, secure, path: '/', maxAge });
/** Apple returns with a cross-site form POST, which only carries a `SameSite=None; Secure` cookie (Lax on a loopback test server). */
export const flowCookieOptions = (secure: boolean, maxAge: number) => ({ httpOnly: true, sameSite: secure ? 'none' as const : 'lax' as const, secure, path: '/', maxAge });

export async function setAccountCookie(session: AccountSessionToken, env: Env = process.env): Promise<void> {
  const origin = await requestOrigin();
  (await cookies()).set(sessionCookieName(ACCOUNT_SESSION_COOKIE, origin.secure), sealAccountSession(env, session, origin.domain, new Date()),
    accountCookieOptions(origin.secure, Math.max(0, Math.min(ACCOUNT_SESSION_TTL_SECONDS, session.expiresAt - Math.floor(Date.now() / 1000)))));
}
export async function clearAccountCookie(): Promise<void> {
  const origin = await requestOrigin(), jar = await cookies(), name = sessionCookieName(ACCOUNT_SESSION_COOKIE, origin.secure);
  jar.set(name, '', accountCookieOptions(origin.secure, 0));
  // Cleanup only: an HTTPS request never authenticates with the legacy name, including before it has a new cookie.
  if (name !== ACCOUNT_SESSION_COOKIE) jar.set(ACCOUNT_SESSION_COOKIE, '', accountCookieOptions(origin.secure, 0));
}
/**
 * BUILD-FLOFI-IDENTITY-RECOVERY-UX-001: the duplicate-account move intent, as an HttpOnly, host-only, SameSite=Strict cookie (only FloFi's own
 * pages and server actions ever carry it) that lives as long as the intent.
 */
export async function setMoveCookie(intent: SealedMoveIntent, env: Env = process.env): Promise<void> {
  const origin = await requestOrigin();
  (await cookies()).set(sessionCookieName(ACCOUNT_MOVE_COOKIE, origin.secure), sealMoveIntent(env, intent, origin.domain),
    { httpOnly: true, sameSite: 'strict', secure: origin.secure, path: '/', maxAge: Math.max(0, intent.expiresAt - Math.floor(Date.now() / 1000)) });
}
export async function clearMoveCookie(): Promise<void> {
  const origin = await requestOrigin(), jar = await cookies(), name = sessionCookieName(ACCOUNT_MOVE_COOKIE, origin.secure);
  if (jar.get(name)) jar.set(name, '', { httpOnly: true, sameSite: 'strict', secure: origin.secure, path: '/', maxAge: 0 });
}
/** This browser's verified move intent, or null. */
export async function currentMoveIntent(env: Env = process.env): Promise<SealedMoveIntent | null> {
  const origin = await requestOrigin();
  return readMoveIntent(env, (await cookies()).get(sessionCookieName(ACCOUNT_MOVE_COOKIE, origin.secure))?.value, new Date(), origin.domain);
}
/**
 * The verified account session of this request, or null (no cookie, tampered, expired, revoked, another host or no database). `unread: 'throw'`: a session
 * whose record could not be read is told apart (it throws), for a caller that says "signed out" to the person or keys something to it.
 */
export async function currentAccountSession(host: AccountHost | null, env: Env = process.env, unread: 'null' | 'throw' = 'null'): Promise<AccountSessionToken | null> {
  if (!host) return null;
  const origin = await requestOrigin(), token = readAccountSession(env,
    (await cookies()).get(sessionCookieName(ACCOUNT_SESSION_COOKIE, origin.secure))?.value, new Date(), origin.domain);
  if (!token) return null;
  try { return await host.store.verifySession(token) ? token : null; } catch (cause) { if (unread === 'throw') throw cause; return null; }
}

/** Where a successful sign-in continues: an account that has not finished onboarding adds its wallets first; everyone else returns. */
export function nextPath(outcome: Pick<SignInOutcome, 'onboarding' | 'session' | 'walletOnboarding'>, intent: AccountIntent, returnTo: string): string {
  const destination = safeReturnPath(returnTo);
  if (intent === 'link' || destination.split('?')[0] === '/developers/console') return destination;
  // BUILD-FLOFI-WALLET-UX-EXECUTION-FIX-001 (P1-05): onboarding only when the account has no usable wallet yet.
  return (outcome.walletOnboarding ?? outcome.onboarding === 'pending') ? '/onboarding/wallets' : safeReturnPath(returnTo);
}
/** A new sign-in in this browser supersedes the previous one: its server-side record is revoked (linking keeps the same session). */
export async function supersede(host: AccountHost, previous: AccountSessionToken | null, next: AccountSessionToken): Promise<boolean> {
  if (!previous || previous.sessionId === next.sessionId) return false;
  return host.store.revokeSession(previous).then(() => true, () => false);
}
