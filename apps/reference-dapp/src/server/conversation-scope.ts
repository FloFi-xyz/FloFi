// SPDX-License-Identifier: AGPL-3.0-only
/**
 * HOTFIX-P1-FLIGHT-ACCESS-AND-CHAT-RECOVERY-001: the scope under which this browser tab keeps the FloFi chat (`domain/conversation-persistence.ts`):
 * a keyed digest (HMAC, a key derived from the deployment's session secret) of the tenant and the signed-in FloFi account, read from the
 * server-verified account session — never from a wallet address, a browser value or a Privy identifier. Without the server's key it cannot be
 * linked to an account; it identifies nothing outside this purpose and authorizes nothing. Null (no account session, no accounts on this
 * deployment, or any failure) keeps the chat in memory only, as before.
 */
import { createHmac, hkdfSync } from 'node:crypto';
import { walletSessionKey } from './wallet-session.ts';
import type { AccountState } from '../app/account-action';
import type { PublishedStudioIntegration } from '../platform/studio-catalog.ts';
import type { WalletHintEcosystem } from '../wallet/wallet-hint.ts';

type Env = Readonly<Record<string, string | undefined>>;
/** The digest key: derived from the same deployment secret as the account session cookie, for this purpose only. */
export const conversationScopeKey = (env: Env): Buffer => Buffer.from(hkdfSync('sha256', walletSessionKey(env), 'flofi', 'flofi/conversation-scope/v1', 32));
/** Same key, tenant and account → same scope; any other tenant, account or deployment key → another scope. */
export function conversationScopeOf(key: Uint8Array, tenantId: string, accountId: string): string {
  return createHmac('sha256', key).update(`flofi.conversation-scope.v1\0${tenantId}\0${accountId}`).digest('base64url').slice(0, 32);
}
export async function currentConversationScope(env: Env = process.env): Promise<string | null> {
  return (await currentAccountBootstrap(env)).conversationScope;
}
/**
 * BUILD-FLOFI-LIVE-CANVAS-WALLET-ACTIVITY-001 (My Account): the SAME verified-session read also tells the page whether this deployment offers
 * accounts and whether this browser holds a valid FloFi session — what the Settings menu's `accountPresence()` asks — so My Account is known
 * with the page's first HTML instead of after a request queued behind the page's Server Actions. `accountPresence` null: not known (a failed
 * read), and the menu reads it itself as before. On the product page, a wallet sign-in also names the exact public wallet for the header.
 */
export async function currentAccountBootstrap(env: Env = process.env, includeStudio = false, includeCredentials = false, includeTour = false): Promise<{ readonly credentialsAccount?: AccountState; readonly conversationScope: string | null;
  /**
   * BUILD-FLOFI-ONBOARDING-RESPONSIVE-001 (P01): present only while this new account may be offered the first-access tour (`product-tour.ts`):
   * the tour's own opaque key for this account, under which the browser keeps its outcome. Absent: not offered.
   */
  readonly productTour?: string;
  readonly accountPresence: { readonly accounts: boolean; readonly signedIn: boolean } | null;
  readonly loginWallet?: { readonly ecosystem: WalletHintEcosystem; readonly address?: string };
  readonly publishedIntegrations?: readonly PublishedStudioIntegration[] }> {
  try {
    if (!env.DATABASE_URL) return { conversationScope: null, accountPresence: { accounts: false, signedIn: false } };
    const [{ accountHost, currentAccountSession }, { platformStateHost }] = await Promise.all([import('../accounts/account-host.ts'), import('./platform-state-host.ts')]);
    const host = await accountHost(env);
    // BUILD-FLOFI-PRODUCT-FIX-009: a session that could not be read now leaves the presence unknown (below), never "signed out".
    const session = host ? await currentAccountSession(host, env, 'throw') : null;
    // Only Credentials needs the public account view. Use this request's verified session, in parallel with the studio read.
    const credentials = includeCredentials && host && session ? host.service.view(session).catch(() => null) : null;
    const state = session || includeStudio ? await platformStateHost(env).catch(() => null) : null;
    // BUILD-FLOFI-STUDIO-UNIVERSAL-002: PUBLIC Studio metadata does not depend on accounts; PRIVATE entries need the verified account session.
    const publishedIntegrations = includeStudio && state ? await import('../platform/studio-catalog.ts')
      .then(({ listPublishedStudioIntegrations }) => listPublishedStudioIntegrations(state.db, state.tenantId, session ? { accountId: session.accountId } : {}))
      .catch(() => []) : undefined;
    const studio = publishedIntegrations?.length ? { publishedIntegrations } : {};
    if (!host) return { conversationScope: null, accountPresence: { accounts: false, signedIn: false }, ...studio };
    if (!session) return { conversationScope: null, accountPresence: { accounts: true, signedIn: false }, ...studio };
    // The chat scope needs the deployment's key; a key that cannot be derived keeps the chat in memory only, without hiding the verified session.
    let conversationScope: string | null = null;
    try { if (state) conversationScope = conversationScopeOf(conversationScopeKey(env), state.tenantId, session.accountId); } catch { conversationScope = null; }
    const ecosystem = session.method === 'solana' ? 'solana' : session.method === 'eip155' ? 'evm' : null;
    const loginWallet = ecosystem ? { ecosystem, ...session.loginWallet ? { address: session.loginWallet } : {} } as const : null;
    // P01: one primary-key read of this session's own account row, beside the others; any failure is "not offered".
    const tour = includeTour && state ? import('./product-tour.ts').then(async ({ accountProductTour, productTourKey, productTourScopeOf }) =>
      await accountProductTour(state.db, state.tenantId, session.accountId) ? productTourScopeOf(productTourKey(env), state.tenantId, session.accountId) : null).catch(() => null) : null;
    const [account, productTour] = await Promise.all([credentials, tour]);
    const credentialsAccount = account ? { account, availability: (await import('../accounts/account-host.ts')).accountAvailability(env, host), privy: host.privy } : null;
    return { conversationScope, ...credentialsAccount ? { credentialsAccount } : {}, ...productTour && conversationScope ? { productTour } : {}, accountPresence: { accounts: true, signedIn: true }, ...loginWallet ? { loginWallet } : {}, ...studio };
  } catch { return { conversationScope: null, accountPresence: null }; }
}
