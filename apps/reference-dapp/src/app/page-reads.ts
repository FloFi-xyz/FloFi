// SPDX-License-Identifier: AGPL-3.0-only
'use client';

/** The reads the route answers (`api/app/reads/route.ts` holds exactly these). Named here, without importing any action: approval-side code imports this module. */
export type PageRead = 'account' | 'assistants' | 'capabilities' | 'connections' | 'conversations' | 'copilot' | 'editor-execution' | 'flofi-wallet' | 'learning' | 'recipients'
  | 'solana-session' | 'wallet-session';
/** The one page whose wallet proof is a cookie of its own path (`server/embedded-approval.ts`): its reads stay its own actions. */
const EMBEDDED_APPROVAL_PATH = '/mcp/approve';

async function overRoute<T>(name: PageRead): Promise<{ readonly value: T } | null> {
  try {
    const response = await fetch(`/api/app/reads?read=${name}`, { method: 'GET', cache: 'no-store', credentials: 'same-origin', signal: AbortSignal.timeout(30_000) });
    const body = await response.json() as { readonly ok?: unknown; readonly value: T };
    return response.ok && body.ok === true ? { value: body.value } : null;
  } catch { return null; }
}
/**
 * MASTER-003 P13: one of a page's opening reads over the GET route `/api/app/reads`, so independent reads run together instead of one after another in the
 * page's Server Action queue. `action` is that same read as a Server Action: asked instead inside the embedded approval page, and whenever the route did
 * not answer, so a caller sees exactly the answers and failures it always did. Nothing is kept or joined here: a read made after a sign-in, a wallet proof
 * or a wallet switch is always a new request.
 */
export function pageRead<T>(name: PageRead, action: () => Promise<T>): Promise<T> {
  if (typeof window === 'undefined' || !window.location || window.location.pathname === EMBEDDED_APPROVAL_PATH) return action();
  return overRoute<T>(name).then(answer => answer ? answer.value : action());
}
