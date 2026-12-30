// SPDX-License-Identifier: AGPL-3.0-only
import { teamMembership } from '../../../admin/analytics/users';
import { cookies } from 'next/headers';
import { accountHost, currentAccountSession } from '../../../accounts/account-host';
import { cookieChoiceFromCookies, grantName } from '../../../domain/cookie-choice';
import { platformStateHost } from '../../../server/platform-state-host';
import { ingestion, campaignOf, collect, internalMark, isInternalMark, linkTeamVisits } from '../../../server/product-analytics';
import { originFromHeaders } from '../../../server/session-principal';
import { sessionCookieName } from '../../../server/session-cookie';
import { publicRequestAllowed } from '../../../server/public-request-limit';

const empty = () => new Response(null, { status: 204, headers: { 'cache-control': 'no-store' } });
export async function POST(request: Request) {
  try {
    const { headers } = request;
    const { secure, uri } = originFromHeaders(headers);
    if (headers.get('origin') !== uri || headers.get('sec-fetch-site') !== 'same-origin' || Number(headers.get('content-length')) !== 0) return empty();
    const jar = await cookies();
    const key = sessionCookieName('flofi_measure_state', secure);
    const proofs = sessionCookieName('flofi_measure_runs', secure);
    const internal = sessionCookieName('flofi_measure_internal', secure);
    const options = { httpOnly: true, secure, sameSite: 'strict' as const, path: '/' };
    if (request.method === 'DELETE') {
      jar.set(internal, '', { ...options, maxAge: 0 });
      jar.set(proofs, '', { ...options, maxAge: 0 });
      jar.set(key, '', { ...options, maxAge: 0 });
      return empty();
    }
    const config = ingestion(process.env);
    const grant = jar.get(grantName(secure))?.value;
    if (!config || cookieChoiceFromCookies(headers.get('cookie')) !== 'ACCEPTED' ||
        !grant || !/^[0-9a-f-]{36}$/.test(grant)) return empty();
    if (!await publicRequestAllowed(async () => headers, { scope: 'analytics', perMinute: 60 }, process.env, { host: platformStateHost })) return empty();
    const host = await platformStateHost();
    const session = await currentAccountSession(await accountHost(), process.env, 'throw');
    const membership = await teamMembership(host, session?.accountId ?? null, process.env);
    // KAN-155: a browser a team account signed in from stays out while nobody is signed in there too.
    const marked = isInternalMark(config.secret, host.tenantId, grant, jar.get(internal)?.value);
    // Team lists that cannot be read decide nothing: nothing is sent and nothing kept is dropped.
    if (membership === 'UNKNOWN' || marked && !session) return empty();
    if (membership === 'TEAM' && session) {
      jar.set(internal, internalMark(config.secret, host.tenantId, grant), { ...options, maxAge: 31536000 });
      jar.set(proofs, '', { ...options, maxAge: 0 });
      // A link that could not be sent keeps the cursor, for the next time a team account is signed in here.
      if (await linkTeamVisits(config, host.tenantId, session.accountId, grant, jar.get(key)?.value, Date.now()).catch(() => false)) jar.set(key, '', { ...options, maxAge: 0 });
      return empty();
    }
    const next = await collect(config, host, session, grant, jar.get(key)?.value, campaignOf(headers.get('x-flofi-acquisition')), Date.now(), fetch, headers.get('x-flofi-visit') === '1', jar.get(proofs)?.value, marked);
    if (next) {
      jar.set(key, next.cursor, { ...options, maxAge: 31536000 });
      if (next.proof) jar.set(proofs, next.proof, { ...options, maxAge: 43200 });
    }
  } catch { /* Optional, fail closed. No payload, identifier, or provider error logging. */ }
  return empty();
}
export const DELETE = POST;
