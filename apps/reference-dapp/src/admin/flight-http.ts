// SPDX-License-Identifier: AGPL-3.0-only
import { createHmac, randomBytes } from 'node:crypto';
import { recordAudit } from './store.ts';
/** Flight Admin reads use the existing session boundary; PII reads/exports additionally require OPERATOR, same-origin POST and CSRF. */
import { authenticateAdmin, adminSessionToken } from './guard.ts';
import { adminMutation, adminRequest, json, readJsonObject, type AdminHttpOptions } from './http.ts';
import { FLIGHT_EXPORT_MAX, createFlightAdminStore, flightAdminFilters, flightCsv } from './flight.ts';
import { flightCalendarFrom } from '../flight/campaign.ts';
import { emailLimitsFrom, maskAddress } from '../flight/email/outbox.ts';

function privateHeaders(response: Response): Response {
  response.headers.set('cache-control', 'no-store');
  response.headers.set('x-robots-tag', 'noindex, nofollow');
  response.headers.set('referrer-policy', 'no-referrer');
  response.headers.set('x-content-type-options', 'nosniff');
  response.headers.set('vary', 'Cookie');
  return response;
}
function store(host: Parameters<typeof createFlightAdminStore>[0], options: AdminHttpOptions) {
  const env = options.env ?? process.env, { calendar } = flightCalendarFrom(env);
  if (!calendar) throw new Error('ADMIN_FLIGHT_CALENDAR_UNAVAILABLE');
  return createFlightAdminStore(host, calendar, emailLimitsFrom(env));
}
/** GET /admin/api/flight: aggregates only. No recipient, token, code or account identity is included. */
export async function handleFlightSummary(request: Request, options: AdminHttpOptions = {}): Promise<Response> {
  if (request.method !== 'GET') return privateHeaders(json(405, { ok: false, code: 'METHOD_NOT_ALLOWED' }));
  const base = await adminRequest(request, options);
  if (base instanceof Response) return privateHeaders(base);
  const context = await authenticateAdmin({ key: base.key, store: base.store, token: adminSessionToken(request), domain: base.origin.domain, now: base.now });
  if (!context) return privateHeaders(json(401, { ok: false, code: 'ADMIN_SESSION_REQUIRED' }));
  try { return privateHeaders(json(200, { ok: true, summary: await store(base.host, options).summary(base.now.getTime()) })); }
  catch { return privateHeaders(json(503, { ok: false, code: 'ADMIN_FLIGHT_UNAVAILABLE' })); }
}

/** Body filters keep email searches out of request URLs, audit detail and application logs. Success auditing fails closed. */
export async function handleFlightEntries(request: Request, options: AdminHttpOptions = {}, csv = false): Promise<Response> {
  const allowed = await adminMutation(request, options, 'write');
  if (allowed instanceof Response) return privateHeaders(allowed);
  const { context, request: base } = allowed;
  const kind = csv ? 'ADMIN_FLIGHT_EXPORTED' : 'ADMIN_FLIGHT_VIEWED';
  let filters;
  try { filters = flightAdminFilters(await readJsonObject(request)); }
  catch { return privateHeaders(json(400, { ok: false, code: 'ADMIN_FLIGHT_FILTER_INVALID' })); }
  try {
    const projection = store(base.host, options);
    const data = csv ? await projection.exportEntries(filters, base.now.getTime()) : await projection.entries(filters, base.now.getTime());
    // Never record search strings, addresses, individual record ids or access material in the audit trail.
    await base.store.audit({ actor: context.principal.principalId, kind, outcome: 'OK', target: 'flight:entries', detail: {
      rows: Array.isArray(data) ? data.length : (data as Awaited<ReturnType<typeof projection.entries>>).rows.length,
      searched: filters.search.length > 0, flight: filters.flight, language: filters.language, group: filters.group,
      from: filters.from, to: filters.to, status: filters.status, page: csv ? null : filters.page, pageSize: csv ? null : filters.pageSize } });
    if (csv) return privateHeaders(new Response(flightCsv(data as Awaited<ReturnType<typeof projection.exportEntries>>), { status: 200, headers: {
      'content-type': 'text/csv; charset=utf-8', 'content-disposition': 'attachment; filename="flofi-flight.csv"' } }));
    return privateHeaders(json(200, { ok: true, entries: data }));
  } catch (error) {
    const code = error instanceof Error && error.message === 'ADMIN_FLIGHT_EXPORT_TOO_LARGE' ? 'ADMIN_FLIGHT_EXPORT_TOO_LARGE' : 'ADMIN_FLIGHT_UNAVAILABLE';
    await base.store.audit({ actor: context.principal.principalId, kind, outcome: 'FAILED', code, target: 'flight:entries' }).catch(() => undefined);
    return privateHeaders(json(code === 'ADMIN_FLIGHT_EXPORT_TOO_LARGE' ? 413 : 503, { ok: false, code }));
  }
}

export async function handleFollowups(request: Request, options: AdminHttpOptions = {}): Promise<Response> {
  const allowed = await adminMutation(request, options, 'write');
  if (allowed instanceof Response) return privateHeaders(allowed);
  const { context, request: base } = allowed;
  const { db, tenantId } = base.host;
  const actor = context.principal.principalId;
  const fail = (status: number, code: string) => privateHeaders(json(status, { ok: false, code }));
  const body = await readJsonObject(request);
  if (!body) return fail(400, 'INVALID_MESSAGE');
  const { action, entryId, subject, message } = body;
  try {
    if (action === 'history') {
      const page = body.page;
      if (typeof page !== 'number' || !Number.isSafeInteger(page) || page < 1 || page > 100000) return fail(400, 'INVALID_PAGE');
      const history = await db.query(`SELECT e.email, f.subject, f.created_at, f.batch_key, coalesce(m.state,'QUEUED') AS state,
        m.status_reason, m.attempts, m.sent_at FROM flight_followups f
        JOIN flight_list_entries e USING (tenant_id, entry_id)
        LEFT JOIN flight_emails m ON m.tenant_id = f.tenant_id AND m.email_id = f.email_id
        WHERE f.tenant_id = $1 ORDER BY f.created_at DESC, f.batch_key, f.entry_id LIMIT 26 OFFSET $2`, [tenantId, (page - 1) * 25]);
      await base.store.audit({ actor, kind: 'ADMIN_FOLLOWUP_HISTORY', outcome: 'OK', detail: { page } });
      // Operator history views mask recipients, as the outbox views do.
      const rows = history.rows.slice(0, 25).map(row => ({ ...row, email: maskAddress(String(row.email)) }));
      return privateHeaders(json(200, { ok: true, rows, more: history.rowCount > 25 }));
    }
    if ((action !== 'preview' && action !== 'send') ||
      (entryId !== null && (typeof entryId !== 'string' || !/^fle_[a-f0-9]{32}$/.test(entryId))) ||
      typeof subject !== 'string' || !subject.trim() || subject.length > 160 || /[\p{Cc}\p{Cs}\p{Zl}\p{Zp}]/u.test(subject) ||
      typeof message !== 'string' || !message.trim() || message.length > 4000 || /[\p{Cc}\p{Cs}]/u.test(message.replace(/[\n\t]/g,'')))
      return fail(400, 'INVALID_MESSAGE');
    let filters;
    try { filters = flightAdminFilters(body.filters); } catch { return fail(400, 'ADMIN_FLIGHT_FILTER_INVALID'); }
    const now = base.now.getTime(), expires = action === 'preview' ? now + 300000 : body.expires;
    if (typeof expires !== 'number' || expires <= now || expires > now + 300000) return fail(409, 'REVIEW_AGAIN');
    const projection = store(base.host, options);
    return await db.transaction(async tx => {
      await tx.query("SET LOCAL statement_timeout = '5000'");
      // Serialize confirmations, including overlapping individual and filtered selections.
      if (action === 'send') await tx.query('SELECT pg_advisory_xact_lock(734003223, hashtext($1))', [tenantId]);
      const { rows } = await projection.audience(tx, filters, now, entryId, subject.trim(), message.trim());
      const count = rows.length;
      if (count > FLIGHT_EXPORT_MAX) return fail(413, 'NARROW_FILTERS');
      const confirmation = createHmac('sha256', base.key).update(JSON.stringify(['flight-followup', tenantId, context.sessionId,
        expires, filters, entryId, subject, message, rows])).digest('hex');
      if (action === 'preview') {
        await recordAudit(tx, tenantId, { actor, kind: 'ADMIN_FOLLOWUP_PREVIEW', outcome: 'OK', detail: { count } });
        return privateHeaders(json(200, { ok: true, count, confirmation, expires }));
      }
      if (!count || body.confirmation !== confirmation) return fail(409, 'REVIEW_AGAIN');
      const batch = 'follow-' + randomBytes(16).toString('hex');
      await tx.query(`INSERT INTO flight_followups (tenant_id, entry_id, batch_key, subject, message)
        SELECT $1, id, $2, $3, $4 FROM unnest($5::text[]) id`, [tenantId, batch, subject.trim(), message.trim(), rows.map(r => r.entry_id)]);
      await recordAudit(tx, tenantId, { actor, kind: 'ADMIN_FOLLOWUP_QUEUED', outcome: 'OK', target: batch, detail: { count } });
      return privateHeaders(json(202, { ok: true, count, batch }));
    });
  } catch {
    await base.store.audit({ actor, kind: 'ADMIN_FOLLOWUP', outcome: 'FAILED' }).catch(() => undefined);
    return fail(503, 'FOLLOWUPS_UNAVAILABLE');
  }
}
