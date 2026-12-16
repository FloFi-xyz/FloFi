// SPDX-License-Identifier: AGPL-3.0-only
import type { Database } from '@defi-workflow-engine/cloud-runtime';

/**
 * BUILD-PRIVACY-008 (P03/P07): an account's Cloak journal on the server (migration 0045). Every name and value arrives already HMAC-named and
 * AES-GCM-sealed by the person's browser under keys from their own wallet signature: this store never sees a key, amount, asset, counterparty,
 * note or state. It adds what one browser cannot: the same records on every device, and claims that only one device can win.
 */
export const RECORD_KEY = /^[A-Za-z0-9_-]{43}:(op|claim|input):[A-Za-z0-9_-]{43}$/;
export const RECORD_PREFIX = /^[A-Za-z0-9_-]{43}:((op|claim|input):)?$/;
export const SEALED = /^[A-Za-z0-9+/]+={0,2}$/;
/** Records per account: far above any person's history, low enough that the table cannot be used as free storage. */
export const ACCOUNT_RECORD_LIMIT = 20_000;
const fail = (code: string): never => { throw new Error(code); };
const key = (value: unknown) => typeof value === 'string' && RECORD_KEY.test(value) ? value : fail('CLOAK_JOURNAL_RECORD_INVALID');
const sealed = (value: unknown) => typeof value === 'string' && value.length >= 40 && value.length <= 8192 && SEALED.test(value) ? value : fail('CLOAK_JOURNAL_RECORD_INVALID');

export function createPrivacyJournalStore(db: Database, tenantId: string) {
  async function room(accountId: string) {
    const { rows } = await db.query<{ count: number }>(`SELECT count(*)::int AS count FROM flofi_account_privacy_records WHERE tenant_id = $1 AND account_id = $2`, [tenantId, accountId]);
    if ((rows[0]?.count ?? 0) >= ACCOUNT_RECORD_LIMIT) fail('CLOAK_JOURNAL_FULL');
  }
  return Object.freeze({
    /** Schema 45 is present (the owner applied 0045 on this database); otherwise every caller keeps its browser-local journal. */
    async available(): Promise<boolean> {
      const { rows } = await db.query<{ present: boolean }>(`SELECT to_regclass('flofi_account_privacy_records') IS NOT NULL AS present`);
      return rows[0]?.present === true;
    },
    async get(accountId: string, name: unknown): Promise<string | null> {
      const { rows } = await db.query<{ sealed: string }>(`SELECT sealed FROM flofi_account_privacy_records WHERE tenant_id = $1 AND account_id = $2 AND record_key = $3`,
        [tenantId, accountId, key(name)]);
      return rows[0]?.sealed ?? null;
    },
    // Compare ciphertext, so a concurrent reconciliation cannot overwrite a newer signature or terminal state.
    async replace(accountId: string, name: string, previous: string, value: string) {
      const result = await db.query(`UPDATE flofi_account_privacy_records SET sealed=$5, updated_at=now()
        WHERE tenant_id=$1 AND account_id=$2 AND record_key=$3 AND sealed=$4 RETURNING 1`,
        [tenantId, accountId, key(name), sealed(previous), sealed(value)]);
      return result.rows.length === 1;
    },
    async reserve(accountId: string, entries: [string, string][]) {
      if (!Array.isArray(entries) || entries.length < 2 || entries.length > 5) fail('CLOAK_JOURNAL_RECORD_INVALID');
      await room(accountId);
      await db.transaction(async tx => {
        for (const [name,value] of entries) {
          const result = await tx.query(`INSERT INTO flofi_account_privacy_records (tenant_id, account_id, record_key, sealed, created_at, updated_at)
            VALUES ($1,$2,$3,$4,now(),now()) ON CONFLICT DO NOTHING RETURNING 1`,[tenantId,accountId,key(name),sealed(value)]);
          if (!result.rows.length) fail('CLOAK_JOURNAL_EXISTS');
        }
      });
    },
    /** Exclusive: false when the name exists, on any device of this account. */
    async add(accountId: string, name: unknown, value: unknown): Promise<boolean> {
      const k = key(name), v = sealed(value);
      await room(accountId);
      const { rows } = await db.query(`INSERT INTO flofi_account_privacy_records (tenant_id, account_id, record_key, sealed, created_at, updated_at)
        VALUES ($1, $2, $3, $4, now(), now()) ON CONFLICT (tenant_id, account_id, record_key) DO NOTHING RETURNING 1`, [tenantId, accountId, k, v]);
      return rows.length === 1;
    },
    async put(accountId: string, name: unknown, value: unknown): Promise<void> {
      const k = key(name), v = sealed(value);
      await room(accountId);
      await db.query(`INSERT INTO flofi_account_privacy_records (tenant_id, account_id, record_key, sealed, created_at, updated_at)
        VALUES ($1, $2, $3, $4, now(), now()) ON CONFLICT (tenant_id, account_id, record_key) DO UPDATE SET sealed = excluded.sealed, updated_at = now()`, [tenantId, accountId, k, v]);
    },
    async delete(accountId: string, names: unknown): Promise<void> {
      if (!Array.isArray(names) || names.length > 1_000) fail('CLOAK_JOURNAL_RECORD_INVALID');
      const keys = (names as unknown[]).map(key);
      if (keys.length) await db.query(`DELETE FROM flofi_account_privacy_records WHERE tenant_id = $1 AND account_id = $2 AND record_key = ANY($3::text[])`, [tenantId, accountId, keys]);
    },
    async keys(accountId: string, prefix: unknown): Promise<string[]> {
      if (typeof prefix !== 'string' || !RECORD_PREFIX.test(prefix)) fail('CLOAK_JOURNAL_RECORD_INVALID');
      const { rows } = await db.query<{ record_key: string }>(`SELECT record_key FROM flofi_account_privacy_records WHERE tenant_id = $1 AND account_id = $2
        AND left(record_key, $4) = $3 ORDER BY record_key LIMIT $5`, [tenantId, accountId, prefix, (prefix as string).length, ACCOUNT_RECORD_LIMIT]);
      return rows.map(row => row.record_key);
    },
  });
}
export type PrivacyJournalStore = ReturnType<typeof createPrivacyJournalStore>;
