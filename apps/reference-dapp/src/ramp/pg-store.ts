// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-UNIVERSAL-ONRAMP-001: an account's ramp operations (migration 0053). Every statement of a person names the tenant and the verified account, so another account's operation is one that does
 * not exist. A state changes only from the one it was read in. A delivery is written with its transfer, and the same transfer never twice: a second operation that finds it is left as it was.
 */
import { isUniqueViolation, type Database } from '@defi-workflow-engine/cloud-runtime';
import { typedId } from '../platform/ids.ts';
import type { Delivery } from './delivery.ts';
import type { RampDirection, RampEnvironment } from './providers.ts';
import type { RampState } from './operation.ts';

/** What one account may have open at once. */
const MOST_OPEN = 5;
export type RampOperation = { readonly operationId: string; readonly accountId: string; readonly direction: RampDirection; readonly provider: string; readonly environment: RampEnvironment;
  readonly fiat: string; readonly fiatMinor: number; readonly method: string; readonly network: string; readonly asset: string; readonly wallet: string; readonly fromPosition: number | null; readonly scannedPosition: number | null;
  readonly state: RampState; readonly code: string | null; readonly providerRef: string | null; readonly providerTx: string | null; readonly delivery: Omit<Delivery, 'position'> | null;
  readonly paidAt: Date | null; readonly checks: number; readonly nextCheckAt: Date | null; readonly noticeAt: Date | null; readonly createdAt: Date; readonly updatedAt: Date };
export type NewRamp = Pick<RampOperation, 'direction' | 'provider' | 'environment' | 'fiat' | 'fiatMinor' | 'method' | 'network' | 'asset' | 'wallet' | 'fromPosition'>;
type Row = Record<string, unknown>;
const text = (value: unknown) => value === null || value === undefined ? null : String(value), number = (value: unknown) => value === null || value === undefined ? null : Number(value);
const COLUMNS = `operation_id,account_id,direction,provider,environment,fiat_currency,fiat_minor,payment_method,network,asset,wallet,from_position,scanned_position,state,code,provider_ref,provider_tx,
  delivered_tx,delivered_index,delivered_amount::text AS delivered_amount,paid_at,checks,next_check_at,notice_at,created_at,updated_at`;
const operationOf = (r: Row): RampOperation => ({ operationId: String(r.operation_id), accountId: String(r.account_id), direction: r.direction as RampDirection, provider: String(r.provider), environment: r.environment as RampEnvironment,
  fiat: String(r.fiat_currency), fiatMinor: Number(r.fiat_minor), method: String(r.payment_method), network: String(r.network), asset: String(r.asset), wallet: String(r.wallet), fromPosition: number(r.from_position), scannedPosition: number(r.scanned_position),
  state: r.state as RampState, code: text(r.code), providerRef: text(r.provider_ref), providerTx: text(r.provider_tx),
  delivery: r.delivered_tx === null ? null : { tx: String(r.delivered_tx), index: Number(r.delivered_index), amount: String(r.delivered_amount) },
  paidAt: r.paid_at as Date | null, checks: Number(r.checks), nextCheckAt: r.next_check_at as Date | null, noticeAt: r.notice_at as Date | null, createdAt: r.created_at as Date, updatedAt: r.updated_at as Date });
/** Not over: a payment that may still be made, or one that is being looked for on the network. A confirmed one that is no longer looked for (also every test payment) is over, and stands in nobody's way. */
const OPEN = "(state IN ('CREATED','AWAITING_PAYMENT','PROCESSING') OR state='PAID' AND next_check_at IS NOT NULL)";

export function createRampStore(db: Database, tenantId: string) {
  return {
    async installed(): Promise<boolean> { return (await db.query<{ there: boolean }>("SELECT to_regclass('ramp_operations') IS NOT NULL AS there")).rows[0]?.there === true; },
    /** The one operation of a press: a repeated request key finds it, and is refused when it asks for something else. */
    async create(accountId: string, requestKey: string, asked: NewRamp, now: Date): Promise<{ readonly operation: RampOperation; readonly created: boolean }> {
      return db.transaction(async tx => {
        await tx.query("SELECT pg_advisory_xact_lock(hashtextextended('ramp/' || $1 || '/' || $2,0))", [tenantId, accountId]);
        const held = (await tx.query<Row>(`SELECT ${COLUMNS} FROM ramp_operations WHERE tenant_id=$1 AND account_id=$2 AND request_key=$3`, [tenantId, accountId, requestKey])).rows[0];
        if (held) {
          const operation = operationOf(held);
          if ((['direction', 'provider', 'environment', 'fiat', 'fiatMinor', 'method', 'network', 'asset', 'wallet'] as const).some(field => operation[field] !== asked[field])) throw new Error('RAMP_REQUEST_KEY_REUSED');
          return { operation, created: false };
        }
        // One purchase at a time into the same asset of the same wallet: two that are under way could not be told apart when one arrives. One that never reached the provider gives way.
        const same = [tenantId, accountId, asked.network, asked.asset, asked.wallet], SAME = 'tenant_id=$1 AND account_id=$2 AND network=$3 AND asset=$4 AND wallet=$5';
        await tx.query(`UPDATE ramp_operations SET state='CANCELLED', code='RAMP_REPLACED', updated_at=$6 WHERE ${SAME} AND state='CREATED'`, [...same, now]);
        if ((await tx.query(`SELECT 1 FROM ramp_operations WHERE ${SAME} AND ${OPEN}`, same)).rowCount) throw new Error('RAMP_ALREADY_OPEN');
        const open = await tx.query<{ n: number }>(`SELECT count(*)::int AS n FROM ramp_operations WHERE tenant_id=$1 AND account_id=$2 AND ${OPEN}`, [tenantId, accountId]);
        if (open.rows[0]!.n >= MOST_OPEN) throw new Error('RAMP_TOO_MANY_OPEN');
        const row = (await tx.query<Row>(`INSERT INTO ramp_operations (tenant_id,operation_id,account_id,request_key,direction,provider,environment,fiat_currency,fiat_minor,payment_method,network,asset,wallet,from_position,created_at,updated_at)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$15) RETURNING ${COLUMNS}`, [tenantId, typedId('ramp'), accountId, requestKey, asked.direction, asked.provider, asked.environment, asked.fiat,
          asked.fiatMinor, asked.method, asked.network, asked.asset, asked.wallet, asked.fromPosition, now])).rows[0]!;
        return { operation: operationOf(row), created: true };
      });
    },
    async find(accountId: string, operationId: string): Promise<RampOperation> {
      const row = (await db.query<Row>(`SELECT ${COLUMNS} FROM ramp_operations WHERE tenant_id=$1 AND account_id=$2 AND operation_id=$3`, [tenantId, accountId, operationId])).rows[0];
      if (!row) throw new Error('RAMP_OPERATION_NOT_FOUND');
      return operationOf(row);
    },
    /** Everything still open, and the last ones that are over. */
    async list(accountId: string, over: number): Promise<readonly RampOperation[]> {
      return (await db.query<Row>(`SELECT ${COLUMNS} FROM ramp_operations WHERE tenant_id=$1 AND account_id=$2 AND (${OPEN} OR operation_id IN
        (SELECT operation_id FROM ramp_operations WHERE tenant_id=$1 AND account_id=$2 AND NOT ${OPEN} ORDER BY created_at DESC LIMIT $3)) ORDER BY created_at DESC, operation_id`, [tenantId, accountId, over])).rows.map(operationOf);
    },
    /** The provider's own reference, once. The same one again changes nothing, and another is refused: an operation is one payment. */
    async bind(accountId: string, operationId: string, providerRef: string, now: Date): Promise<RampOperation> {
      const bound = await db.query<Row>(`UPDATE ramp_operations SET provider_ref=$4, state=CASE WHEN state='CREATED' THEN 'AWAITING_PAYMENT' ELSE state END, updated_at=$5
        WHERE tenant_id=$1 AND account_id=$2 AND operation_id=$3 AND (provider_ref=$4 OR provider_ref IS NULL AND state='CREATED') RETURNING ${COLUMNS}`, [tenantId, accountId, operationId, providerRef, now])
        .catch((cause: unknown) => { throw isUniqueViolation(cause) ? new Error('RAMP_REFERENCE_TAKEN') : cause; });
      if (!bound.rows[0]) throw new Error('RAMP_OPERATION_CHANGED');
      return operationOf(bound.rows[0]);
    },
    /**
     * The next state, only from the one that was read. A payment the provider confirmed is looked for on the network from now on. False: it changed meanwhile, or it had ended and the account has as
     * many open already as it may have: nothing a browser says makes more work than that.
     */
    async move(operation: RampOperation, to: RampState, now: Date, { code = null, providerTx = null }: { readonly code?: string | null; readonly providerTx?: string | null } = {}): Promise<boolean> {
      const watched = to === 'PAID' && operation.environment === 'production';
      return (await db.query(`UPDATE ramp_operations SET state=$4, code=$5, provider_tx=COALESCE($6,provider_tx), paid_at=CASE WHEN $4='PAID' THEN COALESCE(paid_at,$7) ELSE paid_at END,
        next_check_at=CASE WHEN $8 THEN $7::timestamptz END, checks=CASE WHEN $8 THEN 0 ELSE checks END, lease_until=NULL, updated_at=$7 WHERE tenant_id=$1 AND operation_id=$2 AND state=$3
          AND (state NOT IN ('EXPIRED','CANCELLED','FAILED') OR $4='REFUNDED' OR (SELECT count(*) FROM ramp_operations own WHERE own.tenant_id=$1 AND own.account_id=$9 AND ${OPEN.replaceAll(/state|next_check_at/g, 'own.$&')}) < ${MOST_OPEN})`,
      [tenantId, operation.operationId, operation.state, to, code, providerTx, now, watched, operation.accountId])).rowCount === 1;
    },
    /** Takes what is due to be looked for on the network, for one reader at a time. `of`: only this account's. `except`: not on these networks. */
    async due(now: Date, limit: number, leaseMs: number, of: string | null = null, except: readonly string[] = []): Promise<readonly RampOperation[]> {
      return (await db.query<Row>(`WITH due AS (SELECT operation_id FROM ramp_operations WHERE tenant_id=$1 AND next_check_at <= $2 AND (lease_until IS NULL OR lease_until <= $2) AND ($5::text IS NULL OR account_id=$5) AND network <> ALL($6::text[])
          ORDER BY next_check_at LIMIT $3 FOR UPDATE SKIP LOCKED)
        UPDATE ramp_operations o SET lease_until=$4 FROM due WHERE o.tenant_id=$1 AND o.operation_id=due.operation_id RETURNING ${COLUMNS.split(',').map(column => `o.${column.trim()}`).join(',')}`,
      [tenantId, now, limit, new Date(now.getTime() + leaseMs), of, except])).rows.map(operationOf);
    },
    /** Transfers of a transaction that already are the delivery of an operation. */
    async claimed(network: string, txs: readonly string[]): Promise<ReadonlySet<string>> {
      const { rows } = await db.query<{ delivered_tx: string; delivered_index: number }>('SELECT delivered_tx, delivered_index FROM ramp_operations WHERE tenant_id=$1 AND network=$2 AND delivered_tx = ANY($3)', [tenantId, network, txs]);
      return new Set(rows.map(row => `${row.delivered_tx}:${row.delivered_index}`));
    },
    /** The other confirmed payments into the same wallet and asset that may be the one a transfer at `position` is of: it still waits, or it was left undecided over that very transfer. */
    async rivals(operation: RampOperation, position: number): Promise<readonly RampOperation[]> {
      return (await db.query<Row>(`SELECT ${COLUMNS} FROM ramp_operations WHERE tenant_id=$1 AND operation_id<>$2 AND network=$3 AND asset=$4 AND wallet=$5 AND state='PAID' AND from_position <= $6
        AND (next_check_at IS NOT NULL OR code='RAMP_DELIVERY_AMBIGUOUS' AND scanned_position >= $6)`, [tenantId, operation.operationId, operation.network, operation.asset, operation.wallet, position])).rows.map(operationOf);
    },
    /** False: it changed meanwhile, or the transfer is the delivery of another operation. */
    async deliver(operation: RampOperation, delivery: Delivery, now: Date): Promise<boolean> {
      return db.query(`UPDATE ramp_operations SET state='DELIVERED', code=NULL, delivered_tx=$3, delivered_index=$4, delivered_amount=$5, next_check_at=NULL, lease_until=NULL, updated_at=$6
        WHERE tenant_id=$1 AND operation_id=$2 AND state='PAID'`, [tenantId, operation.operationId, delivery.tx, delivery.index, delivery.amount, now]).then(({ rowCount }) => rowCount === 1, (cause: unknown) => { if (isUniqueViolation(cause)) return false; throw cause; });
    },
    /** Nothing was found yet, or nothing that can be told apart. `next` null: it is not looked for any more. */
    async wait(operation: RampOperation, step: { readonly next: Date | null; readonly through: number | null; readonly code: string | null; readonly counted: boolean }): Promise<void> {
      await db.query(`UPDATE ramp_operations SET next_check_at=$3, scanned_position=GREATEST(scanned_position,$4::bigint), code=$5, checks=LEAST(checks+$6,32000), lease_until=NULL WHERE tenant_id=$1 AND operation_id=$2 AND state='PAID'`,
        [tenantId, operation.operationId, step.next, step.through !== null && step.through >= (operation.fromPosition ?? 0) ? step.through : null, step.code, step.counted ? 1 : 0]);
    },
    /** What time alone ended, and the deliveries nobody was told of yet. */
    async lapse(now: Date, createdBefore: Date, awaitingBefore: Date, processingBefore: Date): Promise<number> {
      return (await db.query(`UPDATE ramp_operations SET state='EXPIRED', code=CASE WHEN state='PROCESSING' THEN 'RAMP_NOT_CONFIRMED' ELSE 'RAMP_NO_PAYMENT_SEEN' END, updated_at=$2 WHERE tenant_id=$1 AND (state='CREATED' AND updated_at < $3 OR state='AWAITING_PAYMENT' AND updated_at < $4 OR state='PROCESSING' AND updated_at < $5)`, [tenantId, now, createdBefore, awaitingBefore, processingBefore])).rowCount ?? 0;
    },
    async untold(since: Date, limit: number): Promise<readonly RampOperation[]> {
      return (await db.query<Row>(`SELECT ${COLUMNS} FROM ramp_operations WHERE tenant_id=$1 AND state='DELIVERED' AND notice_at IS NULL AND updated_at >= $2 ORDER BY updated_at LIMIT $3`, [tenantId, since, limit])).rows.map(operationOf);
    },
    async told(operationId: string, now: Date): Promise<void> { await db.query('UPDATE ramp_operations SET notice_at=$3 WHERE tenant_id=$1 AND operation_id=$2 AND notice_at IS NULL', [tenantId, operationId, now]); },
    /** Whatever its state: none is followed for longer than days, so one nobody touched for this long is over, also when its owner never came back. */
    async prune(before: Date): Promise<number> { return (await db.query(`DELETE FROM ramp_operations WHERE tenant_id=$1 AND updated_at < $2`, [tenantId, before])).rowCount ?? 0; },
  };
}
export type RampStore = ReturnType<typeof createRampStore>;
