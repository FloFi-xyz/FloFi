// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-CLOUD-PARITY-001: `GET /api/flofi/readiness[?probe=networks]` — the deployment's non-secret readiness (see
 * `src/server/readiness.ts`). 200 when its runtime is usable, 503 otherwise. No URL, key or upstream message is ever returned.
 *
 * BUILD-FLOFI-SECURITY-HARDENING-001: without credentials the answer is the minimal health contract (`service`, `ok`, `checkedAt`,
 * `deployment.commit`). The full report (`?detail=1`, or any request with the token) and the outbound network probe (`?probe=networks`) need
 * `Authorization: Bearer <FLOFI_READINESS_TOKEN>`; asking for them without it is a 401 before anything is probed.
 */
import { cachedPublicReadiness, cachedReadiness, readinessDetailAuthorized } from '../../../../server/readiness';

export const dynamic = 'force-dynamic';
// Bounded: each EVM probe makes at most three sequential 5-second requests (chain id, block, and the `eth_simulateV1` support probe of the
// Base, Ethereum and Arbitrum One mainnet endpoints and of every user-funded EVM endpoint); Solana makes two; all networks run concurrently.
export const maxDuration = 60;
const headers = { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' };

export async function GET(request: Request): Promise<Response> {
  const query = new URL(request.url).searchParams, networks = query.get('probe') === 'networks';
  const detail = networks || query.get('detail') === '1', authorized = readinessDetailAuthorized(request.headers.get('authorization'), process.env);
  if (detail && !authorized) return Response.json({ service: 'flofi-web', ok: false, code: 'READINESS_DETAIL_UNAUTHORIZED' },
    { status: 401, headers: { ...headers, 'www-authenticate': 'Bearer realm="flofi-readiness"' } });
  try {
    const report = authorized ? await cachedReadiness(networks) : await cachedPublicReadiness();
    return Response.json(report, { status: report.ok ? 200 : 503, headers });
  } catch {
    return Response.json({ service: 'flofi-web', ok: false, code: 'READINESS_UNAVAILABLE' }, { status: 503, headers });
  }
}
