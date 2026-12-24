// SPDX-License-Identifier: AGPL-3.0-only
import { readConversationRecord } from '../../../conversation-action';
import { CONVERSATION_ID } from '../../../../domain/conversation-history';
import { routeSpan } from '../../../../server/route-span';

/**
 * BUILD-FLOFI-TOKEN-SELECTOR-WORKSPACE-001 (P05, production feedback "opening a conversation from Recents takes almost a minute"): reopening a
 * kept conversation read its pages through a Server Action, and Next.js dispatches a page's Server Actions one at a time, so the read waited for
 * every action already queued on the page (a chat turn, market, portfolio or automation reads, each allowed up to a minute) before it even
 * started. This GET Route Handler reads the same page outside that queue (the pattern of `/api/automations/overview` and
 * `/api/dashboard/history`).
 *
 * The same boundary as the action it replaces for reading: `readConversationRecord` (the request's verified FloFi account session, never an
 * argument; the page's account `scope` must be the session's; the account's read allowance; sealed content opened by the store). A same-origin
 * browser fetch only; never cached. Nothing here writes, simulates, reviews, signs or re-interprets anything.
 */
export const dynamic = 'force-dynamic';
const NO_STORE = { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' } as const;
const SCOPE = /^[A-Za-z0-9_-]{32}$/, AFTER = /^(0|[1-9][0-9]{0,9})$/;
const refuse = (code: string, status: number) => Response.json({ ok: false, code }, { status, headers: NO_STORE });

export async function GET(request: Request) {
  const site = request.headers.get('sec-fetch-site');
  if (site !== null && site !== 'same-origin') return refuse('CONVERSATION_CROSS_ORIGIN_REFUSED', 403);
  const query = new URL(request.url).searchParams, id = query.get('id') ?? '', after = query.get('after') ?? '0';
  const scope = request.headers.get('x-flofi-conversation-scope');
  if ([...query.keys()].some(key => key !== 'id' && key !== 'after') || !CONVERSATION_ID.test(id) || !AFTER.test(after) || (scope !== null && !SCOPE.test(scope)))
    return refuse('CONVERSATION_INVALID', 400);
  const result = await routeSpan('conversation.read', () => readConversationRecord(id, Number(after), scope));
  return Response.json(result, { headers: NO_STORE });
}
