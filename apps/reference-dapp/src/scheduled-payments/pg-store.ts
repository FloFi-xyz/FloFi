// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-AUTOMATION-SOLANA-003 (ADR-0014): plans and their payments (migration 0052). Every owner query names the tenant and the owner, so another person's plan is not found. Every change of a plan is a
 * compare-and-set on its version. A payment moves only from the state it was read in, and `signed` leaves with the state that needed it, in the same statement.
 */
import type { Database, Queryable } from '@defi-workflow-engine/cloud-runtime';
import type { PaymentDates } from './calendar.ts';
import type { PaymentWindow } from './payment.ts';

export const KEPT_DAYS = 90;
export type PlanState = 'DRAFT' | 'SIGNING' | 'ACTIVE' | 'PAUSED' | 'CANCELLING' | 'CANCELLED' | 'FINISHED' | 'CLOSED';
export type PaymentState = 'UNSIGNED' | 'WAITING' | 'SENT' | 'PAID' | 'FAILED' | 'MISSED' | 'REVOKED' | 'UNCERTAIN';
/** What the owner's wallet was last asked for: public messages, and until when they are good. */
export type WalletRequest = { readonly kind: 'OPEN' | 'PAY' | 'RETURN'; readonly seal: string; readonly messages: readonly string[]; readonly expiresAt: number; readonly sentAt: number | null; readonly nonces?: readonly string[];
  /** The nonce accounts an OPEN request opens: until they are all there, it may still arrive. */ readonly accounts?: readonly string[]; /** The slot it was made at. Some slots later it cannot arrive any more. */ readonly slot?: number };
export type Payment = { readonly position: number; readonly window: PaymentWindow; readonly nonceAccount: string; readonly nonceValue: string | null; readonly signature: string | null; readonly signed: string | null;
  readonly state: PaymentState; readonly code: string | null };
export type Plan = { readonly planId: string; readonly owner: string; readonly recipient: string; readonly mint: string | null; readonly decimals: number; readonly amount: string; readonly dates: PaymentDates;
  readonly state: PlanState; readonly version: number; readonly seal: string | null; readonly request: WalletRequest | null; /** The last slot in which its deposits were seen. */ readonly seenSlot: number | null; readonly createdAt: string; readonly payments: readonly Payment[] };
export type DuePayment = { readonly plan: Omit<Plan, 'payments' | 'request' | 'dates'>; readonly payment: Payment };
/** The payment's own next step. `next`: when to look again, for one that is not over. */
export type PaymentStep = { readonly state: PaymentState; readonly code: string | null; readonly next: Date | null };

type Row = Record<string, unknown>;
const seconds = (value: unknown) => Math.floor((value as Date).getTime() / 1000), text = (value: unknown) => value === null || value === undefined ? null : String(value);
const paymentOf = (r: Row): Payment => ({ position: Number(r.position), window: { from: seconds(r.not_before), until: seconds(r.not_after) }, nonceAccount: String(r.nonce_account), nonceValue: text(r.nonce_value),
  signature: text(r.signature), signed: text(r.signed), state: r.payment_state as PaymentState, code: text(r.code) });
const planOf = (r: Row) => ({ planId: String(r.plan_id), owner: String(r.owner_account), recipient: String(r.recipient), mint: text(r.mint), decimals: Number(r.decimals), amount: String(r.amount),
  state: r.plan_state as PlanState, version: Number(r.version), seal: text(r.seal), seenSlot: r.seen_slot === null ? null : Number(r.seen_slot), createdAt: (r.created_at as Date).toISOString() });
const PLAN = 'p.plan_id,p.owner_account,p.recipient,p.mint,p.decimals,p.amount::text AS amount,p.dates,p.state AS plan_state,p.version,p.seal,p.request,p.seen_slot,p.created_at';
const PAYMENT = 's.position,s.not_before,s.not_after,s.nonce_account,s.nonce_value,s.signature,s.signed,s.state AS payment_state,s.code';
const OVER = "('PAID','FAILED','MISSED','REVOKED','UNCERTAIN')";

export function createScheduledPaymentStore(db: Database, tenantId: string) {
  const read = async (q: Queryable, where: string, params: readonly unknown[]): Promise<Plan[]> => {
    const { rows } = await q.query<Row>(`SELECT ${PLAN},${PAYMENT} FROM scheduled_payment_plans p JOIN scheduled_payments s USING (tenant_id,plan_id) WHERE p.tenant_id=$1 AND ${where} ORDER BY p.created_at DESC,p.plan_id,s.position`, [tenantId, ...params]);
    const plans = new Map<string, Plan & { payments: Payment[] }>();
    for (const row of rows) { const id = String(row.plan_id), plan = plans.get(id) ?? { ...planOf(row), dates: row.dates as PaymentDates, request: row.request as WalletRequest | null, payments: [] }; plan.payments.push(paymentOf(row)); plans.set(id, plan); }
    return [...plans.values()];
  };
  /** A plan's own change, only from the version it was read at. */
  const move = async (q: Queryable, plan: Pick<Plan, 'planId' | 'owner' | 'version'>, set: { readonly state?: PlanState; readonly request?: WalletRequest | null; readonly seal?: string; readonly seenSlot?: number | null }): Promise<void> => {
    const changed = await q.query(`UPDATE scheduled_payment_plans SET state=COALESCE($5,state), request=CASE WHEN $6 THEN $7::jsonb ELSE request END, seal=COALESCE($8,seal), seen_slot=GREATEST(seen_slot,$9), version=version+1, updated_at=now()
      WHERE tenant_id=$1 AND plan_id=$2 AND owner_account=$3 AND version=$4`, [tenantId, plan.planId, plan.owner, plan.version, set.state ?? null, set.request !== undefined, set.request ? JSON.stringify(set.request) : null, set.seal ?? null, set.seenSlot ?? null]);
    if (changed.rowCount !== 1) throw new Error('SCHEDULED_PAYMENT_CHANGED');
  };
  return {
    // A separate lease for this sweep. Generic queue traffic says nothing about scheduled Solana payments.
    // The database clock bounds a dead process to two missed minute sweeps plus 30 seconds of jitter.
    async advertiseWorker(keyId: string, instance: string) {
      await db.query(`INSERT INTO execution_leases (tenant_id,namespace,lease_key,owner_id,fence,acquired_at,expires_at)
        VALUES ($1,'scheduled-payment-worker',$2,$3,1,now(),now()+interval '150 seconds')
        ON CONFLICT (tenant_id,namespace,lease_key) DO UPDATE SET owner_id=EXCLUDED.owner_id,
          fence=execution_leases.fence+1, acquired_at=now(), expires_at=EXCLUDED.expires_at`, [tenantId, keyId, instance]);
    },
    async withdrawWorker(keyId: string, instance: string) {
      await db.query("UPDATE execution_leases SET expires_at=now() WHERE tenant_id=$1 AND namespace='scheduled-payment-worker' AND lease_key=$2 AND owner_id=$3", [tenantId, keyId, instance]);
    },
    async workerAvailable(keyId: string) {
      return (await db.query("SELECT 1 FROM execution_leases WHERE tenant_id=$1 AND namespace='scheduled-payment-worker' AND lease_key=$2 AND expires_at>now()", [tenantId, keyId])).rows.length === 1;
    },
    async installed(): Promise<boolean> { return (await db.query<{ there: boolean }>("SELECT to_regclass('scheduled_payments') IS NOT NULL AS there")).rows[0]?.there === true; },
    /** Every plan that is not over, whatever its age: what is not listed cannot be paused or cancelled. And the last ones that are. */
    plans: (owner: string): Promise<Plan[]> => read(db, `p.owner_account=$2 AND (p.state NOT IN ('CANCELLED','CLOSED') OR p.plan_id IN (SELECT plan_id FROM scheduled_payment_plans WHERE tenant_id=$1 AND owner_account=$2 AND state IN ('CANCELLED','CLOSED') ORDER BY created_at DESC LIMIT 20))`, [owner]),
    async plan(owner: string, planId: string): Promise<Plan> { const [plan] = await read(db, 'p.owner_account=$2 AND p.plan_id=$3', [owner, planId]); if (!plan) throw new Error('SCHEDULED_PAYMENT_NOT_FOUND'); return plan; },
    async create(plan: Pick<Plan, 'planId' | 'owner' | 'recipient' | 'mint' | 'decimals' | 'amount' | 'dates'>, payments: readonly { readonly window: PaymentWindow; readonly nonceAccount: string }[], mostOpen: number, account: string | null): Promise<void> {
      await db.transaction(async tx => {
        await tx.query("SELECT pg_advisory_xact_lock(hashtextextended('scheduled-payments/' || $1 || '/' || $2,0))", [tenantId, plan.owner]);
        const open = await tx.query<{ n: number }>("SELECT count(*)::int AS n FROM scheduled_payment_plans WHERE tenant_id=$1 AND owner_account=$2 AND state NOT IN ('CANCELLED','CLOSED')", [tenantId, plan.owner]);
        if (open.rows[0]!.n >= mostOpen) throw new Error('SCHEDULED_PAYMENT_PLAN_LIMIT');
        await tx.query("INSERT INTO scheduled_payment_plans (tenant_id,plan_id,owner_account,recipient,mint,decimals,amount,dates,state,account_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'DRAFT',$9)",
          [tenantId, plan.planId, plan.owner, plan.recipient, plan.mint, plan.decimals, plan.amount, JSON.stringify(plan.dates), account]);
        for (const [position, p] of payments.entries()) await tx.query('INSERT INTO scheduled_payments (tenant_id,plan_id,position,not_before,not_after,nonce_account) VALUES ($1,$2,$3,to_timestamp($4),to_timestamp($5),$6)',
          [tenantId, plan.planId, position, p.window.from, p.window.until, p.nonceAccount]);
      });
    },
    move: (plan: Pick<Plan, 'planId' | 'owner' | 'version'>, set: Parameters<typeof move>[2]) => move(db, plan, set),
    /** Every payment of the plan, signed, or none: the plan runs only as a whole. */
    async signed(plan: Plan, seal: string, payments: readonly { readonly position: number; readonly nonceValue: string; readonly signed: string }[]): Promise<void> {
      await db.transaction(async tx => {
        await move(tx, plan, { state: 'ACTIVE', request: null, seal });
        for (const p of payments) {
          const stored = await tx.query("UPDATE scheduled_payments SET nonce_value=$4,signed=$5,state='WAITING',next_at=not_before WHERE tenant_id=$1 AND plan_id=$2 AND position=$3 AND state='UNSIGNED'",
            [tenantId, plan.planId, p.position, p.nonceValue, p.signed]);
          if (stored.rowCount !== 1) throw new Error('SCHEDULED_PAYMENT_CHANGED');
        }
      });
    },
    /** Stops a plan for good: every signed payment it still has is erased with it. One already sent is followed to its end by its signature, and never sent again. `request`: kept while accounts it opens may still arrive. */
    async stop(plan: Plan, request: WalletRequest | null, seenSlot: number | null): Promise<void> {
      await db.transaction(async tx => {
        await move(tx, plan, { state: 'CANCELLING', request, seenSlot });
        await tx.query("UPDATE scheduled_payments SET state='REVOKED',signed=NULL,code='CANCELLED_BY_OWNER',next_at=NULL,over_at=now() WHERE tenant_id=$1 AND plan_id=$2 AND state IN ('UNSIGNED','WAITING')", [tenantId, plan.planId]);
        await tx.query("UPDATE scheduled_payments SET signed=NULL WHERE tenant_id=$1 AND plan_id=$2 AND state='SENT'", [tenantId, plan.planId]);
      });
    },
    /** Payments to look at now, leased so that two workers do not look at the same one. A paused or stopped plan keeps only those already sent. */
    async due(now: Date, limit: number, leaseMs: number): Promise<DuePayment[]> {
      const { rows } = await db.query<Row>(`WITH due AS (SELECT s.plan_id,s.position FROM scheduled_payments s JOIN scheduled_payment_plans p USING (tenant_id,plan_id)
          WHERE s.tenant_id=$1 AND s.next_at <= $2 AND (s.lease_until IS NULL OR s.lease_until <= $2) AND (s.state='SENT' OR s.state='WAITING' AND p.state IN ('ACTIVE','PAUSED') AND (p.state='ACTIVE' OR s.not_after <= $2))
          ORDER BY s.next_at LIMIT $3 FOR UPDATE OF s SKIP LOCKED),
        leased AS (UPDATE scheduled_payments s SET lease_until=$4 FROM due WHERE s.tenant_id=$1 AND s.plan_id=due.plan_id AND s.position=due.position RETURNING s.*)
        SELECT ${PLAN},${PAYMENT} FROM leased s JOIN scheduled_payment_plans p USING (tenant_id,plan_id) ORDER BY s.not_before`, [tenantId, now, limit, new Date(now.getTime() + leaseMs)]);
      return rows.map(row => ({ plan: planOf(row), payment: paymentOf(row) }));
    },
    /** Records that this payment is about to be sent, before it is, the first time and every other: only while its plan is active NOW, whatever it was when it was read. False: it was paused, stopped or taken
     * meanwhile, and nothing is sent. */
    async sending({ plan, payment }: DuePayment, signature: string, next: Date): Promise<boolean> {
      return db.transaction(async tx => {
        // Serialize with stop even on a retry: cancellation keeps SENT for observation but erases its bytes.
        const active = await tx.query("SELECT 1 FROM scheduled_payment_plans WHERE tenant_id=$1 AND plan_id=$2 AND state='ACTIVE' FOR UPDATE", [tenantId, plan.planId]);
        if (!active.rowCount) return false;
        return (await tx.query(`UPDATE scheduled_payments SET state='SENT',signature=$6,code=NULL,sent_at=COALESCE(sent_at,now()),next_at=$4,lease_until=NULL
          WHERE tenant_id=$1 AND plan_id=$2 AND position=$3 AND state=$5 AND signed IS NOT NULL`, [tenantId, plan.planId, payment.position, next, payment.state, signature])).rowCount === 1;
      });
    },
    /** `signature`: of a payment the network has, that was not recorded as sent from here. */
    async step({ plan, payment }: DuePayment, from: PaymentState, step: PaymentStep, signature: string | null = null): Promise<boolean> {
      return db.transaction(async tx => {
        // The plan first, as `stop` does: two payments that end together would each still see the other one open, and neither would finish the plan.
        await tx.query('SELECT 1 FROM scheduled_payment_plans WHERE tenant_id=$1 AND plan_id=$2 FOR UPDATE', [tenantId, plan.planId]);
        const moved = await tx.query(`UPDATE scheduled_payments SET state=$5,code=$6,next_at=$7,lease_until=NULL,signature=COALESCE(signature,$8),signed=CASE WHEN $5 IN ('WAITING','SENT') THEN signed END,over_at=CASE WHEN $5 IN ${OVER} THEN now() END
          WHERE tenant_id=$1 AND plan_id=$2 AND position=$3 AND state=$4`, [tenantId, plan.planId, payment.position, from, step.state, step.code, step.next, signature]);
        if (moved.rowCount !== 1) return false;
        await tx.query(`UPDATE scheduled_payment_plans p SET state='FINISHED',request=NULL,version=version+1,updated_at=now() WHERE tenant_id=$1 AND plan_id=$2 AND state IN ('ACTIVE','PAUSED')
          AND NOT EXISTS (SELECT 1 FROM scheduled_payments s WHERE s.tenant_id=$1 AND s.plan_id=$2 AND s.state NOT IN ${OVER})`, [tenantId, plan.planId]);
        return true;
      });
    },
    /** Plans that are over, with their deposits back, are kept for a while and then deleted, payments and all. */
    async prune(before: Date): Promise<number> { return (await db.query("DELETE FROM scheduled_payment_plans WHERE tenant_id=$1 AND state IN ('CANCELLED','CLOSED') AND updated_at < $2", [tenantId, before])).rowCount; },
  };
}
export type ScheduledPaymentStore = ReturnType<typeof createScheduledPaymentStore>;
