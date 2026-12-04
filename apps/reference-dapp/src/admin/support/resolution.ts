// SPDX-License-Identifier: AGPL-3.0-only
import { createHash } from 'node:crypto';
import type { Database, Queryable } from '@defi-workflow-engine/cloud-runtime';
import { NONCE_CONFLICT_CODE, STABLE_ESCALATION_CODE, type NonceConflictReport } from '../../server/nonce-conflict.ts';
import { UNCERTAIN_STATUSES } from '../analytics/classify.ts';
import { recordAudit } from '../store.ts';
import { readSupportTexts, writeSupportText } from './privacy.ts';
import { RecoveryRefusal } from './recovery.ts';

export const INCIDENT_RESOLUTION_AUDIT_KIND = 'SUPPORT_INCIDENT_LIFECYCLE';
export const RESOLUTION_EVENT_ID = /^[1-9][0-9]{0,18}$/;
export const RESOLUTION_PROOF = /^[0-9a-f]{64}$/;
const CLOSED_LIMIT = 100, HISTORY_LIMIT = 50;

export type ResolutionTransition = 'CLOSED' | 'REOPENED';
export type ResolutionEvent = {
  readonly eventId: string; readonly state: ResolutionTransition; readonly at: string; readonly actor: string;
};
type StoredEvent = ResolutionEvent & { readonly runId: string; readonly reasonRef: string | null; readonly reviewToken: string | null };
export type ResolutionEntry = ResolutionEvent & { readonly rationale: string | null };
export type ResolutionReview = { readonly activeWork: boolean; readonly token: string | null;
  readonly logVersion: string; readonly evidenceFingerprint: string | null };
type Host = { readonly db: Database; readonly tenantId: string };
type EventRow = { event_id: string; at: Date; actor: string; detail: { state: ResolutionTransition; runId: string; reasonRef: string; reviewToken?: string } };
const eventOf = (row: EventRow): StoredEvent => ({
  eventId: row.event_id, at: row.at.toISOString(), actor: row.actor, state: row.detail.state, runId: row.detail.runId,
  reasonRef: row.detail.reasonRef ?? null, reviewToken: row.detail.reviewToken ?? null,
});
const EVENTS = `SELECT event_id::text, at, actor, detail FROM admin_audit_events WHERE tenant_id = $1 AND kind = $2 AND outcome = 'OK'`;
const loadEvents = async (db: Queryable, tenantId: string, runId: string, limit: number) =>
  (await db.query<EventRow>(`${EVENTS} AND detail->>'runId' = $3 ORDER BY admin_audit_events.event_id DESC LIMIT $4`,
    [tenantId, INCIDENT_RESOLUTION_AUDIT_KIND, runId, limit])).rows.map(eventOf);

/** Drive the historical view from the audit trail so aging out of the attention feed cannot hide a retained closed run. */
export function resolutionPageCursor(value: string | undefined): string | null {
  return value && RESOLUTION_EVENT_ID.test(value) && BigInt(value) <= 9_223_372_036_854_775_807n ? value : null;
}

export async function closedIncidentEvents(host: Host, visibleIds: readonly string[], before: string | null) {
  const { rows } = await host.db.query<EventRow & { page_rank: number | null }>(`WITH latest AS (
      SELECT DISTINCT ON (detail->>'runId') admin_audit_events.event_id AS sequence, event_id::text, at, actor, detail
      FROM admin_audit_events WHERE tenant_id = $1 AND kind = $2 AND outcome = 'OK'
      ORDER BY detail->>'runId', admin_audit_events.event_id DESC
    ), closed AS (
      SELECT sequence, event_id, at, actor, detail FROM latest
      JOIN execution_runs r ON r.tenant_id = $1 AND r.run_id = latest.detail->>'runId'
      WHERE latest.detail->>'state' = 'CLOSED'
    ), page AS (
      SELECT sequence, row_number() OVER (ORDER BY sequence DESC)::int AS page_rank FROM closed
      WHERE ($3::bigint IS NULL OR sequence < $3) ORDER BY sequence DESC LIMIT $4
    )
    SELECT c.event_id, c.at, c.actor, c.detail, page.page_rank FROM closed c LEFT JOIN page USING (sequence)
    WHERE page.page_rank IS NOT NULL OR c.detail->>'runId' = ANY($5::text[]) ORDER BY c.sequence DESC`,
  [host.tenantId, INCIDENT_RESOLUTION_AUDIT_KIND, before, CLOSED_LIMIT + 1, visibleIds]);
  const page = rows.filter(row => row.page_rank !== null && row.page_rank <= CLOSED_LIMIT);
  const visible = new Set(visibleIds);
  const next = rows.some(row => row.page_rank !== null && row.page_rank > CLOSED_LIMIT) ? page.at(-1)?.event_id ?? null : null;
  return { events: rows.filter(row => row.page_rank !== null && row.page_rank <= CLOSED_LIMIT || visible.has(row.detail.runId)).map(eventOf),
    pageRunIds: new Set(page.map(row => row.detail.runId)), next };
}

type ReviewRow = {
  run_id: string; status: string; log_version: string; needs_observation: boolean; attention_required: boolean; active_work: boolean;
  work_state: string | null; work_error: string | null;
  attempt_id: string | null; evidence_fingerprint: string | null; report: NonceConflictReport | null; final_evidence_available: boolean;
};
function reviewOf(row: ReviewRow): ResolutionReview {
  const { report } = row;
  // The stable stop also covers persistent RPC failures. Only the complete, final, conflicting case is eligible for closure.
  const eligible = !row.active_work && row.needs_observation && row.attention_required && UNCERTAIN_STATUSES.has(row.status)
    && row.work_state === 'DEAD' && row.work_error === STABLE_ESCALATION_CODE && row.final_evidence_available
    && report?.classification === 'CONFLICTING_TRANSACTION_IDENTIFIED' && report.proofComplete && !report.retryable && report.conflict?.final
    && report.alternateNonce.complete && !report.alternateNonce.truncated && report.alternateNonce.candidates.every(candidate => !candidate.amountMatches)
    && report.laterAttempts.every(attempt => !attempt.hashRecorded && attempt.state === 'CANCELLED');
  return { activeWork: row.active_work, logVersion: row.log_version, evidenceFingerprint: row.evidence_fingerprint, token: eligible
    ? createHash('sha256').update(JSON.stringify([row.run_id, row.log_version, row.attempt_id, row.evidence_fingerprint])).digest('hex') : null };
}

export async function resolutionReviews(db: Queryable, tenantId: string, runIds: readonly string[]): Promise<Map<string, ResolutionReview>> {
  if (!runIds.length) return new Map();
  const { rows } = await db.query<ReviewRow>(`SELECT r.run_id, r.status, r.log_version::text, r.needs_observation, r.attention_required,
      EXISTS (SELECT 1 FROM work_items w WHERE w.tenant_id = r.tenant_id AND w.run_id = r.run_id AND w.state IN ('READY', 'LEASED')) AS active_work,
      stopped.state AS work_state, stopped.last_error AS work_error, investigation.attempt_id, investigation.evidence_fingerprint, investigation.report,
      (investigation.last_verified_at IS NOT NULL AND investigation.last_check_code IS NULL) AS final_evidence_available
    FROM execution_runs r
    LEFT JOIN LATERAL (
      SELECT w.state, w.last_error FROM work_items w WHERE w.tenant_id = r.tenant_id AND w.run_id = r.run_id AND w.kind = 'reconcile'
      ORDER BY w.id DESC LIMIT 1
    ) stopped ON true
    LEFT JOIN LATERAL (
      SELECT c.attempt_id, c.evidence_fingerprint, c.report, c.last_verified_at, c.last_check_code
      FROM execution_nonce_conflicts c JOIN execution_attempts a USING (tenant_id, run_id, attempt_id)
      WHERE r.error_code ~ $3 AND c.tenant_id = r.tenant_id AND c.run_id = r.run_id
        AND a.state = 'SUBMISSION_RESULT_UNKNOWN' AND a.transaction_hash IS NULL
        AND NOT EXISTS (SELECT 1 FROM execution_attempts later WHERE later.tenant_id = a.tenant_id AND later.run_id = a.run_id
          AND (later.created_at, later.attempt_id) > (a.created_at, a.attempt_id) AND (later.state <> 'CANCELLED' OR later.transaction_hash IS NOT NULL))
      ORDER BY c.last_checked_at DESC, c.attempt_id LIMIT 1
    ) investigation ON true
    WHERE r.tenant_id = $1 AND r.run_id = ANY($2::text[])`, [tenantId, runIds, NONCE_CONFLICT_CODE.source]);
  return new Map(rows.map(row => [row.run_id, reviewOf(row)]));
}

export const resolutionMatches = (event: StoredEvent, review: ResolutionReview | undefined): boolean =>
  !!event.reviewToken && review?.token === event.reviewToken;

export async function incidentResolutionDetail(host: Host, runId: string) {
  const [events, reviews] = await Promise.all([
    loadEvents(host.db, host.tenantId, runId, HISTORY_LIMIT + 1),
    resolutionReviews(host.db, host.tenantId, [runId]),
  ]);
  const shown = events.slice(0, HISTORY_LIMIT);
  const reasons = await readSupportTexts(host.db, host.tenantId, shown.flatMap(event => event.reasonRef ? [event.reasonRef] : []));
  const history: ResolutionEntry[] = shown.map(({ eventId, at, actor, state, reasonRef }) => ({
    eventId, at, actor, state, rationale: reasonRef ? reasons.get(reasonRef) ?? null : null,
  }));
  return { latest: shown[0] ?? null, review: reviews.get(runId), history, truncated: events.length > HISTORY_LIMIT };
}

type ResolutionRequest = { readonly runId: string; readonly state: ResolutionTransition; readonly expectedEventId: string | null;
  readonly reviewToken: string | null; readonly rationale: string };
export async function changeIncidentResolution(host: Host, actor: string, request: ResolutionRequest, now: Date, retentionDays: number): Promise<void> {
  await host.db.transaction(async tx => {
    const { runId, state } = request;
    // Same run-row lock as Support recovery. Read fresh facts after taking it. Closure owns no queue rows and no worker reads this audit state.
    const locked = await tx.query(`SELECT 1 FROM execution_runs WHERE tenant_id = $1 AND run_id = $2 FOR UPDATE`, [host.tenantId, runId]);
    if (!locked.rowCount) throw new RecoveryRefusal('SUPPORT_RUN_NOT_FOUND', 404);
    const [prior] = await loadEvents(tx, host.tenantId, runId, 1);
    if ((prior?.eventId ?? null) !== request.expectedEventId) throw new RecoveryRefusal('SUPPORT_RESOLUTION_STALE', 409);
    if ((prior?.state === 'CLOSED') !== (state === 'REOPENED')) throw new RecoveryRefusal('SUPPORT_RESOLUTION_TRANSITION_INVALID', 409);
    let closedReview: ResolutionReview | undefined;
    if (state === 'CLOSED') {
      const review = (await resolutionReviews(tx, host.tenantId, [runId])).get(runId);
      if (review?.activeWork) throw new RecoveryRefusal('SUPPORT_RESOLUTION_OBSERVATION_ACTIVE', 409);
      if (!review?.token) throw new RecoveryRefusal('SUPPORT_RESOLUTION_INVESTIGATION_INCOMPLETE', 409);
      if (review.token !== request.reviewToken) throw new RecoveryRefusal('SUPPORT_RESOLUTION_STALE', 409);
      closedReview = review;
    }
    const incidentId = `run:${runId}`;
    const stored = await writeSupportText(tx, host.tenantId, { purpose: 'RECOVERY_REASON', body: request.rationale, runId, incidentId, actor, now, retentionDays });
    await recordAudit(tx, host.tenantId, { actor, kind: INCIDENT_RESOLUTION_AUDIT_KIND, outcome: 'OK', target: incidentId.slice(0, 120),
      detail: { runId, state, priorEventId: prior?.eventId ?? null, reviewToken: request.reviewToken,
        ...closedReview ? { logVersion: closedReview.logVersion, evidenceFingerprint: closedReview.evidenceFingerprint } : {},
        reasonRef: stored.textRef, reasonDigest: stored.textDigest } });
  });
}
