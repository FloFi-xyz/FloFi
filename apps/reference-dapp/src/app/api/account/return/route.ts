// SPDX-License-Identifier: AGPL-3.0-only
import { accountHost, currentAccountSession } from '../../../../accounts/account-host';
import { assertAccountScope } from '../../../../accounts/account-scope';
import { platformStateHost } from '../../../../server/platform-state-host';
import type { SolanaWalletSession, WalletSession } from '../../../../server/wallet-session';
import { solanaSessionStatus, walletSessionStatus } from '../../../wallet-session-action';

/**
 * FLOFI-PRODUCT-FIX-013 (P02): what a page asks when the person comes back to it: the wallet sessions this browser holds (exactly the `wallet-session` and
 * `solana-session` reads) and whether its FloFi session is still of the account the page was loaded for. The page names that account by the opaque scope it was
 * given (`x-flofi-conversation-scope`, or `signed-out`); the answer says only whether it is the same, never which one it is. An account that could not be read
 * is UNKNOWN and never the same; the wallet sessions, read from their own sealed cookies, are answered all the same. A same-origin fetch only, never cached.
 */
export const dynamic = 'force-dynamic';
export type ReturnedIdentity = { readonly account: 'SAME' | 'OTHER' | 'UNKNOWN'; readonly wallet: WalletSession | null; readonly solana: SolanaWalletSession | null };
const NO_STORE = { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' } as const;
const refuse = (code: string, status: number) => Response.json({ ok: false, code }, { status, headers: NO_STORE });

async function accountOf(scope: string | null): Promise<ReturnedIdentity['account']> {
  if (scope === null) return 'UNKNOWN';
  try {
    const host = await accountHost(), session = await currentAccountSession(host, process.env, 'throw');
    if (!session || scope === 'signed-out') return !session && scope === 'signed-out' ? 'SAME' : 'OTHER';
    const { tenantId } = await platformStateHost();
    try { assertAccountScope(scope, tenantId, session.accountId); return 'SAME'; } catch { return 'OTHER'; }
  } catch { return 'UNKNOWN'; }
}
export async function GET(request: Request) {
  const site = request.headers.get('sec-fetch-site');
  if (site !== null && site !== 'same-origin') return refuse('ACCOUNT_CROSS_ORIGIN_REFUSED', 403);
  if (new URL(request.url).search) return refuse('ACCOUNT_REQUEST_INVALID', 400);
  const [account, wallet, solana] = await Promise.all([accountOf(request.headers.get('x-flofi-conversation-scope')), walletSessionStatus(), solanaSessionStatus()]);
  return Response.json({ ok: true, value: { account, wallet, solana } satisfies ReturnedIdentity }, { headers: NO_STORE });
}
