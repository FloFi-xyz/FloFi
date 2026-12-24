// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-AI-ORCHESTRATION-001: whether a request of an open page is for the account its session holds. The session follows the browser, not the page: another tab can sign in to a second account,
 * and what this page then asked for would be read from that one or written to it.
 *
 * `scope` is what the page was given when it was loaded (`server/conversation-scope.ts`), the same digest the conversation history compares. It is compared with the account of the verified session and
 * is never used to find one: a request always acts for the account of its own session, or not at all.
 */
import { conversationScopeKey, conversationScopeOf } from '../server/conversation-scope.ts';

/**
 * Refuses (ACCOUNT_SESSION_CHANGED) a request made for another account than `accountId`, the one of the verified session. `undefined`: the caller named none, and the request is for whichever is signed
 * in, as before. `null`: a page loaded signed out, which is no account's. A digest that cannot be made proves nothing, so it refuses too.
 */
export function assertAccountScope(scope: unknown, tenantId: string, accountId: string, env: Readonly<Record<string, string | undefined>> = process.env): void {
  if (scope === undefined) return;
  let own: string | null;
  try { own = conversationScopeOf(conversationScopeKey(env), tenantId, accountId); } catch { own = null; }
  if (own === null || scope !== own) throw new Error('ACCOUNT_SESSION_CHANGED');
}
