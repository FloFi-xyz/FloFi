// SPDX-License-Identifier: AGPL-3.0-only
'use client';

/** The reads the route answers (`api/app/reads/route.ts` holds exactly these). Named here, without importing any action: approval-side code imports this module. */
export type PageRead = 'account' | 'assistants' | 'capabilities' | 'connections' | 'conversations' | 'copilot' | 'editor-execution' | 'flofi-wallet' | 'learning' | 'recipients'
  | 'solana-session' | 'strategies' | 'wallet-session';
/** The one page whose wallet proof is a cookie of its own path (`server/embedded-approval.ts`): its reads stay its own actions. */
const EMBEDDED_APPROVAL_PATH = '/mcp/approve';

async function overRoute<T>(name: PageRead, scope?: string): Promise<{ readonly value: T } | null> {
  try {
    const response = await fetch(`/api/app/reads?read=${name}`, { method: 'GET', cache: 'no-store', credentials: 'same-origin', signal: AbortSignal.timeout(30_000), ...scope === undefined ? {} : { headers: { 'x-flofi-conversation-scope': scope } } });
    const body = await response.json() as { readonly ok?: unknown; readonly scoped?: unknown; readonly value: T };
    // An answer that does not say it was compared with the account named is none: the action is asked, which compares it.
    return response.ok && body.ok === true && (scope === undefined || body.scoped === true) ? { value: body.value } : null;
  } catch { return null; }
}
/**
 * MASTER-003 P13: one of a page's opening reads over the GET route `/api/app/reads`, so independent reads run together instead of one after another in the
 * page's Server Action queue. `action` is that same read as a Server Action: asked instead inside the embedded approval page, and whenever the route did
 * not answer, so a caller sees exactly the answers and failures it always did. Nothing is kept or joined here: a read made after a sign-in, a wallet proof
 * or a wallet switch is always a new request. `scope`: the account the page was loaded for (`accounts/account-scope.ts`), which `action`
 * names too; only `recipients`, `conversations` and `strategies` take one.
 */
export function pageRead<T>(name: PageRead, action: () => Promise<T>, scope?: string): Promise<T> {
  if (typeof window === 'undefined' || !window.location || window.location.pathname === EMBEDDED_APPROVAL_PATH) return action();
  return overRoute<T>(name, scope).then(answer => answer ? answer.value : action());
}
