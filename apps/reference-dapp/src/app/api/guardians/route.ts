// SPDX-License-Identifier: AGPL-3.0-only
import type { GuardiansView } from '../../../automations/views';
import { guardiansOf } from '../../../server/guardian-operation';
import { pageAccountRefusal } from '../../page-account';

/**
 * BUILD-FLOFI-POSITION-GUARDIAN-001: every Guardian of this session's wallets, for the Agents page, the Portfolio and the chat. One GET outside the page's Server Action queue, as
 * `/api/automations/overview` is, over the same owner-verified reads: the wallets come from the session, never from the request.
 *
 * `x-flofi-account` only says which wallet the page is showing, so that an account with more wallets than one answer covers has that one in it. A wallet that is not this session's is not read,
 * and the answer does not mention it. It holds the owner's own figures: for this browser alone, never cached.
 *
 * `x-flofi-conversation-scope` (the header the conversations and contacts are read with) names the account the page was loaded for: with another one signed in, nothing is read.
 */
export const dynamic = 'force-dynamic';
export const maxDuration = 60;
const NO_STORE = { 'cache-control': 'private, no-store', 'x-content-type-options': 'nosniff' } as const;
const EVM = /^0x[0-9a-fA-F]{40}$/, SOLANA = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
export type GuardiansAnswer = { readonly ok: true; readonly value: GuardiansView } | { readonly ok: false; readonly code: string };
const answer = (body: GuardiansAnswer, status = 200) => Response.json(body, { status, headers: NO_STORE });

export async function GET(request: Request) {
  const site = request.headers.get('sec-fetch-site'), account = request.headers.get('x-flofi-account');
  if (site !== null && site !== 'same-origin') return answer({ ok: false, code: 'AUTOMATION_CROSS_ORIGIN_REFUSED' }, 403);
  if (new URL(request.url).search || account !== null && !EVM.test(account) && !SOLANA.test(account)) return answer({ ok: false, code: 'AUTOMATION_REQUEST_INVALID' }, 400);
  const shown = account === null ? null : EVM.test(account) ? { namespace: 'eip155' as const, address: account.toLowerCase() } : { namespace: 'solana' as const, address: account };
  try {
    const refusal = await pageAccountRefusal(request.headers.get('x-flofi-conversation-scope') ?? undefined);
    if (refusal) return answer({ ok: false, code: refusal.code });
    const read = await guardiansOf(shown);
    return answer(read.ok ? { ok: true, value: read.value } : { ok: false, code: read.code });
  } catch { return answer({ ok: false, code: 'AUTOMATION_UNAVAILABLE' }, 500); }
}
