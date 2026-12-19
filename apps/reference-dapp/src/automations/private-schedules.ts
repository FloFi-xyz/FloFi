// SPDX-License-Identifier: AGPL-3.0-only
import { cloakHandoffUrl } from '../domain/cloak-intent.ts';
import { createHash } from 'node:crypto';
import type { Database } from '@defi-workflow-engine/cloud-runtime';
import { addDays, localToInstant, nextSlotAfter, validTime, validTimeZone, zonedParts, periodStart } from './schedule.ts';
import { accountTargetOf } from './subscriptions.ts';
import type { AutomationWorkRuntime } from './runtime.ts';

export type PrivateSchedule = { frequency: 'DAILY' | 'WEEKLY' | 'MONTHLY'; weekday: number | null; monthday: number | null; local_time: string; timezone: string };
export type PrivateRow = PrivateSchedule & { history: { due: string; state: string }[]; schedule_id: string; sealed: string; state: string; next_due_at: Date | null; due_at: Date | null; occurrence: string | null };
export type PrivateCommand = { op: 'list' } | { op: 'create'; id: string; cadence: PrivateSchedule; sealed: string }
  | { op: 'reschedule'; id: string; cadence: PrivateSchedule }
  | { op: 'pause' | 'resume' | 'cancel' | 'delete'; id: string } | { op: 'authorize' | 'dismiss'; id: string; due: string } | { op: 'release'; id: string; due: string; attempt: string };

export function nextPrivateSlot(c: PrivateSchedule, after: Date) {
  if (c.frequency !== 'MONTHLY') {
    if (c.monthday !== null) throw new Error('AUTOMATION_SCHEDULE_INVALID');
    return new Date(nextSlotAfter({ frequency: c.frequency, weekday: c.weekday, time: c.local_time, timezone: c.timezone }, after.getTime()).at);
  }
  if (!validTime(c.local_time) || !validTimeZone(c.timezone) || c.weekday !== null || !Number.isInteger(c.monthday) || c.monthday! < 1 || c.monthday! > 28)
    throw new Error('AUTOMATION_SCHEDULE_INVALID');
  const start = zonedParts(after.getTime(), c.timezone);
  for (let d = 0; d <= 32; d++) {
    const date = addDays(start, d);
    if (date.day !== c.monthday) continue;
    const at = localToInstant(date, Number(c.local_time.slice(0, 2)), Number(c.local_time.slice(3)), c.timezone);
    if (at > after.getTime()) return new Date(at);
  }
  throw new Error('AUTOMATION_SCHEDULE_INVALID');
}

const rules = 'flofi_account_private_schedules', runs = 'flofi_account_private_occurrences';
const scope = 'tenant_id=$1 AND account_id=$2 AND schedule_id=$3';
export async function privateCommand(db: Database, tenant: string, account: string, cmd: PrivateCommand, now: Date) {
  // Only what the browser shows: the tenant and account identifiers of a row never leave the server.
  if (cmd.op === 'list') return (await db.query<PrivateRow>(`SELECT s.schedule_id, s.sealed, s.state, s.frequency, s.weekday, s.monthday, s.local_time, s.timezone, s.next_due_at, o.due_at, o.state AS occurrence,
    (SELECT coalesce(json_agg(json_build_object('due',h.due_at,'state',CASE WHEN h.state='PENDING' AND h.expires_at <= $3 THEN 'EXPIRED' ELSE h.state END)
        ORDER BY h.due_at DESC),'[]'::json) FROM ${runs} h
      WHERE h.tenant_id=s.tenant_id AND h.account_id=s.account_id AND h.schedule_id=s.schedule_id) AS history FROM ${rules} s
    LEFT JOIN LATERAL (SELECT due_at, CASE WHEN state='PENDING' AND expires_at <= $3 THEN 'EXPIRED' ELSE state END AS state FROM ${runs}
      WHERE tenant_id=s.tenant_id AND account_id=s.account_id AND schedule_id=s.schedule_id ORDER BY due_at DESC LIMIT 1) o ON true
    WHERE s.tenant_id=$1 AND s.account_id=$2 ORDER BY s.created_at DESC`, [tenant, account, now])).rows;
  if (!/^pvs_[a-z2-7]{26}$/.test(cmd.id)) throw new Error('INVALID_SCHEDULE');
  const args = [tenant, account, cmd.id, now];
  if (cmd.op === 'delete') return (await db.query(`DELETE FROM ${rules} WHERE ${scope} AND state='CANCELLED' RETURNING 1`,args.slice(0,3))).rows.length === 1;
  if (cmd.op === 'create') {
    const c = cmd.cadence;
    if (typeof cmd.sealed !== 'string' || !/^[A-Za-z0-9+/]{40,8190}={0,2}$/.test(cmd.sealed)) throw new Error('INVALID_SCHEDULE');
    await db.query(`INSERT INTO ${rules} (tenant_id, account_id, schedule_id, created_at, updated_at, frequency, weekday, monthday, local_time, timezone, state, sealed, next_due_at)
      VALUES ($1,$2,$3,$4,$4,$5,$6,$7,$8,$9,'ACTIVE',$10,$11)`, [...args,c.frequency,c.weekday,c.monthday,c.local_time,c.timezone,cmd.sealed,nextPrivateSlot(c,now)]);
    return true;
  }
  return db.transaction(async tx => {
    const rule = (await tx.query<PrivateRow>(`SELECT * FROM ${rules} WHERE ${scope} AND state IN ('ACTIVE','PAUSED') FOR UPDATE`, args.slice(0,3))).rows[0];
    if (!rule) return false;
    // The browser authorizes a run before it records the payment. When that payment then provably sent nothing (the journal's "Not
    // executed"), the run is offered again inside its window instead of being counted as paid.
    if (cmd.op === 'release') return typeof cmd.attempt === 'string' && rule.state === 'ACTIVE' && (await tx.query(
      `UPDATE ${runs} SET state='PENDING', updated_at=greatest(updated_at,$4) WHERE ${scope} AND due_at=$5 AND state='AUTHORIZED' AND updated_at=$6 AND expires_at>$4 RETURNING 1`, [...args, cmd.due,cmd.attempt])).rows.length === 1;
    if (cmd.op === 'authorize' || cmd.op === 'dismiss') {
      if (rule.state !== 'ACTIVE') return false;
      // A late duplicate release cannot reopen a newer authorization, even in the same millisecond.
      const result = await tx.query<{ updated_at: Date }>(`UPDATE ${runs} SET state=$6, updated_at=greatest($4,updated_at + interval '1 millisecond')
        WHERE ${scope} AND due_at=$5 AND state='PENDING' AND expires_at>$4 RETURNING updated_at`,
        [...args,cmd.due,cmd.op === 'authorize' ? 'AUTHORIZED' : 'DISMISSED']);
      return cmd.op === 'authorize' ? result.rows[0]?.updated_at.toISOString() ?? false : result.rows.length === 1;
    }
    // A period the person already signed for is not offered again because the schedule was edited or resumed: the cadence continues in the next one.
    const upcoming = async (c: PrivateSchedule) => {
      const next = nextPrivateSlot(c, now);
      const paid = (await tx.query<{ due_at: Date }>(`SELECT due_at FROM ${runs} WHERE ${scope} AND state='AUTHORIZED' ORDER BY due_at DESC LIMIT 1`, args.slice(0, 3))).rows[0];
      const period = c.frequency === 'DAILY' ? 'DAY' : c.frequency === 'WEEKLY' ? 'WEEK' : 'MONTH';
      return paid && periodStart(period, paid.due_at.getTime(), c.timezone) === periodStart(period, next.getTime(), c.timezone) ? nextPrivateSlot(c, next) : next;
    };
    if (cmd.op === 'reschedule') {
      const c = cmd.cadence;
      const next = await upcoming(c);
      await tx.query(`UPDATE ${rules} SET updated_at=$4, frequency=$5, weekday=$6, monthday=$7, local_time=$8, timezone=$9, next_due_at=$10 WHERE ${scope}`,
        [...args,c.frequency,c.weekday,c.monthday,c.local_time,c.timezone,rule.state === 'ACTIVE' ? next : null]);
      // A run already past its window is the sweep's to mark expired, not this edit's to call dismissed.
      await tx.query(`UPDATE ${runs} SET state='DISMISSED',updated_at=$4 WHERE ${scope} AND state='PENDING' AND expires_at>$4`, args);
      return true;
    }
    if (!['pause','cancel','resume'].includes(cmd.op) || (cmd.op === 'resume' && rule.state !== 'PAUSED')) return false;
    await tx.query(`UPDATE ${rules} SET state=$5, updated_at=$4, next_due_at=$6 WHERE ${scope}`,
      [...args,cmd.op === 'resume' ? 'ACTIVE' : cmd.op === 'cancel' ? 'CANCELLED' : 'PAUSED',cmd.op === 'resume' ? await upcoming(rule) : null]);
    await tx.query(`UPDATE ${runs} SET state='DISMISSED',updated_at=$4 WHERE ${scope} AND state='PENDING' AND expires_at>$4`, args);
    return true;
  });
}

// No key or transaction payload on the worker. The occurrence is a single-use invitation to a new Review.
export async function sweepPrivateSchedules(rt: AutomationWorkRuntime, now: Date, limit: number) {
  const { db, tenantId } = rt.host;
  if (!(await db.query<{ ready: boolean }>(`SELECT to_regclass('${rules}') IS NOT NULL AS ready`)).rows[0]?.ready) return;
  const cutoff = new Date(now.getTime() - 90 * 86400000);
  await db.query(`DELETE FROM ${runs} WHERE tenant_id=$1 AND state<>'PENDING' AND updated_at<$2`,[tenantId,cutoff]);
  await db.query(`DELETE FROM ${rules} WHERE tenant_id=$1 AND state='CANCELLED' AND updated_at<$2`,[tenantId,cutoff]);
  await db.query(`UPDATE ${runs} SET state='EXPIRED', updated_at=$2 WHERE tenant_id=$1 AND state='PENDING' AND expires_at <= $2`, [tenantId, now]);
  await db.transaction(async tx => {
    const due = await tx.query<PrivateSchedule & { account_id: string; schedule_id: string; next_due_at: Date }>(
      `SELECT account_id,schedule_id,frequency,weekday,monthday,local_time,timezone,next_due_at FROM ${rules}
       WHERE tenant_id=$1 AND state='ACTIVE' AND next_due_at <= $2 ORDER BY next_due_at LIMIT $3 FOR UPDATE SKIP LOCKED`, [tenantId,now,limit]);
    for (const c of due.rows) {
      const args = [tenantId,c.account_id,c.schedule_id,now];
      const expiry = new Date(c.next_due_at.getTime() + 6 * 3600000);
      await tx.query(`INSERT INTO ${runs} (tenant_id,account_id,schedule_id,created_at,updated_at,due_at,expires_at,state)
        VALUES ($1,$2,$3,$4,$4,$5,$6,$7) ON CONFLICT DO NOTHING`, [...args,c.next_due_at,expiry,expiry > now ? 'PENDING' : 'EXPIRED']);
      await tx.query(`UPDATE ${rules} SET next_due_at=$5,updated_at=$4 WHERE ${scope}`, [...args,nextPrivateSlot(c,now)]);
    }
  });
  if (!rt.notifier) return;
  const pending = await db.query<{ account_id: string; schedule_id: string; due_at: Date }>(
    `SELECT account_id,schedule_id,due_at FROM ${runs} r WHERE tenant_id=$1 AND state='PENDING' AND notified_at IS NULL
      AND EXISTS (SELECT 1 FROM automation_account_notification_targets t JOIN channel_conversations c USING (tenant_id,conversation_id)
        WHERE t.tenant_id=r.tenant_id AND t.account_id=r.account_id AND t.channel='TELEGRAM' AND t.expires_at>$3 AND c.status='ACTIVE')
      ORDER BY due_at LIMIT $2`, [tenantId,limit,now]);
  for (const row of pending.rows) {
    const target = await accountTargetOf(db, tenantId, row.account_id, 'TELEGRAM', now);
    if (!target) continue;
    const key = createHash('sha256').update(JSON.stringify([tenantId,row.account_id,row.schedule_id,row.due_at])).digest('hex');
    const result = await rt.notifier.send(target.conversationId, 'automation:' + key, language => ({
      text: language === 'PT' ? 'Há uma revisão pendente no FloFi. Autorize apenas na carteira.' : 'A review is pending in FloFi. Authorize only in your wallet.',
      choices: [], link: { label: language === 'PT' ? 'Abrir no FloFi' : 'Open in FloFi', url: cloakHandoffUrl(rt.origin, { kind: 'status' }) },
    }));
    if (result.queued || result.code === 'SUBSCRIBER_DUPLICATE') await db.query(`UPDATE ${runs} SET notified_at=$4 WHERE ${scope} AND due_at=$5`,
      [tenantId,row.account_id,row.schedule_id,now,row.due_at]);
  }
}
