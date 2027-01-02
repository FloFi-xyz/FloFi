// SPDX-License-Identifier: AGPL-3.0-only
import { accountState } from '../../../account-action';
import { strategiesPerformance } from '../../../automation-action';
import { deploymentCapabilities } from '../../../capability-action';
import { assistantConnections, connectionsView } from '../../../connections-action';
import { conversationHistoryOpening } from '../../../conversation-action';
import { copilotStatus } from '../../../copilot-action';
import { editorWorkflowExecutionAvailability } from '../../../editor-workflow-execution-action';
import { floFiWalletInfo } from '../../../flofi-wallet-action';
import { learningStatus } from '../../../learning-action';
import type { PageRead } from '../../../page-reads';
import { listSavedRecipients } from '../../../recipient-action';
import { routeSpan } from '../../../../server/route-span';
import { solanaSessionStatus, walletSessionStatus } from '../../../wallet-session-action';

/**
 * MASTER-003 P13: the reads a page makes when it opens, over GET, outside the page's Server Action queue. Next.js dispatches a client's Server Actions
 * one at a time, so on a cold /app these independent reads waited for each other, and the first read of the page the person went to next waited for all.
 *
 * Each name is an existing read-only action without an argument, called here as it is: its own session check on this request's cookies, its own answer.
 * None writes, sets a cookie or grants access. A read that needs an argument, a token or the page's own path (the Chat's initiation reference, the wallet
 * proof of the embedded approval page) is not here. Only a same-origin fetch is answered, never cached; an unknown name or any other query is refused.
 * The saved recipients, the conversations and the strategies may be asked for the account a page was loaded for (`x-flofi-conversation-scope`, the header a conversation is read with): the action compares it with the session, as it does when it is
 * called itself, and another account's are not answered.
 */
export const dynamic = 'force-dynamic';
export const maxDuration = 60;
const NO_STORE = { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' } as const;
const READS = {
  account: () => accountState(), assistants: () => assistantConnections(), capabilities: () => deploymentCapabilities(), connections: () => connectionsView(),
  conversations: () => conversationHistoryOpening(), copilot: () => copilotStatus(), 'editor-execution': () => editorWorkflowExecutionAvailability(),
  'flofi-wallet': () => floFiWalletInfo(), learning: () => learningStatus(), recipients: () => listSavedRecipients(),
  'solana-session': () => solanaSessionStatus(), strategies: () => strategiesPerformance(), 'wallet-session': () => walletSessionStatus(),
} as const satisfies Record<PageRead, () => Promise<unknown>>;

const refuse = (code: string, status: number) => Response.json({ ok: false, code }, { status, headers: NO_STORE });
export async function GET(request: Request) {
  const site = request.headers.get('sec-fetch-site');
  if (site !== null && site !== 'same-origin') return refuse('PAGE_READ_CROSS_ORIGIN_REFUSED', 403);
  const query = new URL(request.url).searchParams, name = query.get('read') ?? '';
  if ([...query.keys()].join() !== 'read' || !Object.hasOwn(READS, name)) return refuse('PAGE_READ_INVALID', 400);
  const scope = name === 'recipients' || name === 'conversations' || name === 'strategies' ? request.headers.get('x-flofi-conversation-scope') : null;
  try {
    if (scope !== null) return Response.json({ ok: true, scoped: true, value: await (name === 'recipients' ? listSavedRecipients(scope) : name === 'strategies' ? strategiesPerformance(scope) : routeSpan('conversation.recents', () => conversationHistoryOpening(scope))) }, { headers: NO_STORE });
    return Response.json({ ok: true, value: await (name === 'conversations' ? routeSpan('conversation.recents', READS.conversations) : READS[name as PageRead]()) }, { headers: NO_STORE });
  } catch { return refuse('PAGE_READ_UNAVAILABLE', 500); }
}
