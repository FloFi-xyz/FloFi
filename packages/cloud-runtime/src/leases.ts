// SPDX-License-Identifier: AGPL-3.0-only
/**
 * Durable fenced leases in PostgreSQL, implementing the executor's LeaseStore port for N processes on N hosts.
 * Acquisition succeeds only when the key is free or its holder's lease has expired by the DATABASE clock, and
 * increments a per-key fence that never decreases (rows are never deleted). The held (key, fence) pairs travel
 * in AsyncLocalStorage, and every durable write made inside the section re-verifies them in its own
 * transaction (`assertHeldLeases`), so a paused or partitioned holder cannot write after takeover.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { assertLogName, type LeaseStore } from '@defi-workflow-engine/reference-executor';
import type { Database, Queryable } from './db.js';
import { createLogger } from './telemetry.js';

export type HeldLease = { readonly tenantId: string; readonly namespace: string; readonly key: string;
  readonly ownerId: string; readonly fence: string; lost: boolean };
const held = new AsyncLocalStorage<readonly HeldLease[]>();
export const currentLeases = (): readonly HeldLease[] => held.getStore() ?? [];

/** Fails closed with EXECUTION_LEASE_LOST unless every lease held for `tenantId` is still owned and unexpired. */
export async function assertHeldLeases(tx: Queryable, tenantId: string): Promise<void> {
  const leases = currentLeases().filter(lease => lease.tenantId === tenantId);
  if (!leases.length) return;
  if (leases.some(lease => lease.lost)) throw new Error('EXECUTION_LEASE_LOST');
  // FOR SHARE blocks a concurrent takeover until this write commits; takeover requires expiry anyway.
  const { rows } = await tx.query(`SELECT 1 FROM execution_leases
    WHERE tenant_id = $1 AND (namespace, lease_key, owner_id, fence) IN
      (SELECT * FROM unnest($2::text[], $3::text[], $4::text[], $5::bigint[]))
      AND expires_at > now() FOR SHARE`,
  [tenantId, leases.map(l => l.namespace), leases.map(l => l.key), leases.map(l => l.ownerId), leases.map(l => l.fence)]);
  if (rows.length !== leases.length) throw new Error('EXECUTION_LEASE_LOST');
}

export type LeaseOptions = { readonly db: Database; readonly tenantId: string; readonly namespace: string; readonly busyCode: string;
  readonly holderId: string; readonly ttlMs?: number; readonly heartbeatMs?: number; readonly onLost?: (lease: HeldLease) => void };
const log = createLogger({ service: 'cloud-runtime' });

function logExpiryFailure(operation: 'renew' | 'release', error: unknown) {
  const code = (error as { code?: unknown } | null)?.code;
  log.warn('execution.lease_expiry_update_failed', {
    operation, sqlstate: typeof code === 'string' && /^[0-9A-Z]{5}$/.test(code) ? code : undefined,
  });
}

export function createPostgresLeaseStore(options: LeaseOptions): LeaseStore {
  const ttl = options.ttlMs ?? 30_000, heartbeat = options.heartbeatMs ?? Math.floor(ttl / 3);
  if (!Number.isSafeInteger(ttl) || ttl < 1_000 || heartbeat < 100 || heartbeat >= ttl) throw new Error('LEASE_CONFIGURATION_INVALID');

  function updateExpiry(lease: HeldLease, ttlMs: number) {
    return options.db.transaction(async tx => {
      // Migration 0016's purge guard locks referenced runs before INSERT can lock the lease row.
      // A direct UPDATE locks the row before its trigger runs, which can deadlock with an
      // acquisition or a journal writer. Take the same advisory locks first, in guard order.
      // Exact matches cover the JSON fields that can equal a run id. Owner ids contain a colon,
      // timestamps contain spaces, and the fence is a JSON number.
      await tx.query(`SELECT pg_advisory_xact_lock(hashtextextended(tenant_id || ':' || namespace || ':' || log_name, 0))
        FROM execution_runs WHERE tenant_id = $1 AND
          (run_id IN ($1, $2, $3) OR (namespace = $2 AND strpos($3, run_id) > 0))
        ORDER BY namespace, log_name`, [lease.tenantId, lease.namespace, lease.key]);
      return tx.query(`UPDATE execution_leases
        SET expires_at = clock_timestamp() + make_interval(secs => $6::double precision / 1000)
        WHERE tenant_id = $1 AND namespace = $2 AND lease_key = $3 AND owner_id = $4
          AND fence = $5 AND expires_at > clock_timestamp() RETURNING 1`,
      [lease.tenantId, lease.namespace, lease.key, lease.ownerId, lease.fence, ttlMs]);
    });
  }

  return {
    async hold<T>(key: string, action: () => Promise<T>): Promise<T> {
      assertLogName(key);
      const current = currentLeases();
      if (current.some(l => l.tenantId === options.tenantId && l.namespace === options.namespace && l.key === key)) return action();
      const ownerId = `${options.holderId}:${randomUUID()}`;
      const { rows } = await options.db.query<{ fence: string }>(`INSERT INTO execution_leases
          (tenant_id, namespace, lease_key, owner_id, fence, acquired_at, expires_at)
        VALUES ($1, $2, $3, $4, 1, now(), now() + make_interval(secs => $5::double precision / 1000))
        ON CONFLICT (tenant_id, namespace, lease_key) DO UPDATE
          SET owner_id = EXCLUDED.owner_id, fence = execution_leases.fence + 1, acquired_at = now(), expires_at = EXCLUDED.expires_at
          WHERE execution_leases.expires_at <= now()
        RETURNING fence::text AS fence`, [options.tenantId, options.namespace, key, ownerId, ttl]).catch((error: unknown) => {
        // The purge guard's advisory lock can deadlock with a concurrent journal write. PostgreSQL
        // aborts this entire acquisition statement: no lease or action exists to resume. Report contention
        // through the existing BUSY boundary; never retry an execution callback or mask other storage errors.
        if ((error as { code?: string } | null)?.code === '40P01') throw new Error(options.busyCode, { cause: error });
        throw error;
      });
      if (!rows[0]) throw new Error(options.busyCode);
      const lease: HeldLease = { tenantId: options.tenantId, namespace: options.namespace, key, ownerId, fence: rows[0].fence, lost: false };
      let renewal: Promise<void> | undefined;
      const timer = setInterval(() => {
        if (renewal) return;
        renewal = updateExpiry(lease, ttl).then(result => {
          if (!result.rows.length) { lease.lost = true; clearInterval(timer); options.onLost?.(lease); }
        }).catch(error => logExpiryFailure('renew', error)).finally(() => { renewal = undefined; });
      }, heartbeat);
      timer.unref();
      try { return await held.run([...current, lease], action); }
      finally {
        clearInterval(timer);
        await renewal;
        // Expire rather than delete: the fence of this key keeps increasing across holders.
        // A release error must not replace the outcome of an action that may already be durable.
        await updateExpiry(lease, 0).catch(error => logExpiryFailure('release', error));
      }
    },
  };
}
