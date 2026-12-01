// SPDX-License-Identifier: AGPL-3.0-only
import { parseJsonBytes } from '@defi-workflow-engine/workflow-contracts';
import { quoteFailure } from '../../../server/quote-failure';
import { readBuildEstimate, readDisplayPrices } from '../../../server/build-estimate';
import { randomUUID } from 'node:crypto';
import { createLogger, parseTraceparent, withSpan } from '@defi-workflow-engine/cloud-runtime';
import { requireFlightProductAccess } from '../../../server/flight-access';
import { withBetaIdentity } from '../../../flight/beta-context';
import { BUILD_ESTIMATE_STREAM } from '../../../domain/build-estimate';
import type { UsdEstimate } from '../../../domain/usd-estimate';
import { BUILD_ESTIMATE_LIMIT, publicRequestAllowed } from '../../../server/public-request-limit';
import { platformStateHost } from '../../../server/platform-state-host';
export const maxDuration = 45;
export async function GET() {
  const headers = { 'cache-control': 'no-store' };
  try {
    const identity = await requireFlightProductAccess();
    return await withBetaIdentity(identity, async () => Response.json(await readDisplayPrices().catch(() => ({})), { headers }));
  } catch { return Response.json({}, { status: 403, headers }); }
}
export async function POST(request: Request) {
  try { return await withBetaIdentity(await requireFlightProductAccess(), () => estimate(request)); }
  catch (error) { return Response.json({ ok: false, code: error instanceof Error && /^BETA_[A-Z_]+$/.test(error.message)
    ? error.message : 'BETA_ACCESS_UNAVAILABLE' }, { status: 403, headers: { 'cache-control': 'no-store' } }); }
}
async function estimate(request: Request) {
  const supplied = request.headers.get('x-quote-correlation-id');
  const correlationId = supplied && /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(supplied) ? supplied : randomUUID();
  const reply = (result: Awaited<ReturnType<typeof readBuildEstimate>>, status = 200) => Response.json(result.ok ? {
    ...result, estimate: { ...result.estimate, correlationId } } : { ...result, correlationId }, { status, headers: { 'cache-control': 'no-store', 'x-quote-correlation-id': correlationId } });
  // BUILD-FLOFI-SECURITY-HARDENING-001: public rollout makes this endpoint public; a distributed per-client and global limit bounds what anyone can
  // make FloFi spend on previews, quotes and RPC reads (before the body is even read).
  if (!await publicRequestAllowed(request, BUILD_ESTIMATE_LIMIT, process.env, { host: async () => process.env.DATABASE_URL ? platformStateHost(process.env) : null }))
    return Response.json({ ...quoteFailure(new Error('ESTIMATE_RATE_LIMITED'), correlationId) },
      { status: 429, headers: { 'cache-control': 'no-store', 'retry-after': '60', 'x-quote-correlation-id': correlationId } });
  const bytes = await request.arrayBuffer();
  if (bytes.byteLength > 262_144) return reply(quoteFailure(new Error('ESTIMATE_INVALID'), correlationId), 413);
  try {
    const logger = createLogger({ service: 'flofi-quotes' });
    const streaming = request.headers.get('accept') === BUILD_ESTIMATE_STREAM;
    let usd: Promise<UsdEstimate | null> | undefined;
    // The span sees the estimate itself (not the HTTP response), so a refused quote is logged `refused` with its code (telemetry.ts).
    const result = await withSpan(logger, 'quote.endpoint', { correlation_id: correlationId }, async () => {
      // P0 catalog reliability: a browser that cancels (a newer edit superseded this estimate) cancels the API preview behind it too.
      const started = performance.now();
      const estimate = await readBuildEstimate(parseJsonBytes(new Uint8Array(bytes)), process.env, { correlationId, signal: request.signal,
        ...(streaming ? { onUsd: pending => { usd = pending; } } : {}) });
      logger.info('quote.response', { correlation_id: correlationId, status: estimate.ok ? 'QUOTE_AVAILABLE' : estimate.code,
        outcome: estimate.ok ? 'ok' : request.signal.aborted ? 'cancelled' : 'refused', duration_ms: Math.round(performance.now() - started),
        ...estimate.ok ? { provider: estimate.estimate.provider, chain: estimate.estimate.chain } : {} });
      return estimate;
    }, parseTraceparent(`00-${correlationId.replaceAll('-', '')}-0000000000000001-01`));
    if (result.ok && usd) {
      const pendingUsd = usd, encoder = new TextEncoder();
      let cancelled = false;
      return new Response(new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(encoder.encode(JSON.stringify({ ...result, estimate: { ...result.estimate, correlationId } }) + '\n'));
          // The optional USD line never holds the stream open: a failed USD read (or a client that already left) still ends it.
          const finish = (value: UsdEstimate | null) => {
            if (cancelled) return;
            try {
              if (value && !request.signal.aborted) controller.enqueue(encoder.encode(JSON.stringify(value) + '\n'));
              controller.close();
            } catch { /* the client already closed the stream */ }
          };
          void pendingUsd.then(finish, () => finish(null));
        },
        cancel() { cancelled = true; },
      }), { headers: { 'content-type': BUILD_ESTIMATE_STREAM, 'cache-control': 'no-store', 'x-quote-correlation-id': correlationId } });
    }
    return reply(result);
  } catch { return reply(quoteFailure(new Error('ESTIMATE_INVALID'), correlationId), 400); }
}
