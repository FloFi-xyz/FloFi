// SPDX-License-Identifier: AGPL-3.0-only
import type { ConditionPreviewView } from '../../../../automations/views';
import { automationOperation } from '../../../../server/automation-operation';

/**
 * BUILD-FLOFI-DEFI-INTELLIGENCE-001 (C05): what every comparison of a condition is worth now, before it is saved. The engine's own `preview` operation (it stores
 * nothing and has its own hourly limit per owner), behind the same boundary as every other owner operation: `automationOperation` re-verifies that this browser proved the wallet or
 * that its signed-in account holds it; the header is only a selection hint.
 *
 * A route and not a Server Action: reading a wallet can take half a minute, and Next.js runs a page's Server Actions one at a time, so "Create automation" would wait
 * behind it. A same-origin JSON request of the page only. The answer can hold the owner's own figures: it is never cached and goes to this browser alone.
 */
export const dynamic = 'force-dynamic';
export const maxDuration = 60;
const NO_STORE = { 'cache-control': 'private, no-store', 'x-content-type-options': 'nosniff' } as const;
const EVM = /^0x[0-9a-fA-F]{40}$/, SOLANA = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
/** More than the largest input the engine accepts (an expression is stored in at most 8 KB). */
const MAX_BODY = 16_384;
const refuse = (code: string, status: number) => Response.json({ ok: false, code }, { status, headers: NO_STORE });
export type ConditionPreviewResult = { readonly ok: true; readonly value: ConditionPreviewView } | { readonly ok: false; readonly code: string };

export async function POST(request: Request) {
  const site = request.headers.get('sec-fetch-site'), account = request.headers.get('x-flofi-account');
  if (site !== null && site !== 'same-origin') return refuse('AUTOMATION_CROSS_ORIGIN_REFUSED', 403);
  if (!/^application\/json\b/i.test(request.headers.get('content-type') ?? '') || account === null || !EVM.test(account) && !SOLANA.test(account)) return refuse('AUTOMATION_REQUEST_INVALID', 400);
  let input: unknown;
  try {
    const text = await request.text(), body = text.length <= MAX_BODY ? JSON.parse(text) as Record<string, unknown> | null : null;
    if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).join() !== 'input') return refuse('AUTOMATION_REQUEST_INVALID', 400);
    input = body.input;
  } catch { return refuse('AUTOMATION_REQUEST_INVALID', 400); }
  const owner = EVM.test(account) ? { namespace: 'eip155' as const, address: account.toLowerCase() } : { namespace: 'solana' as const, address: account };
  try { return Response.json(await automationOperation<ConditionPreviewView>('preview', [input], owner) satisfies ConditionPreviewResult, { headers: NO_STORE }); }
  catch { return refuse('AUTOMATION_UNAVAILABLE', 500); }
}
