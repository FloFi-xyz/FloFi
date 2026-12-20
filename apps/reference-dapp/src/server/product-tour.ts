// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-ONBOARDING-RESPONSIVE-001 (P01): whether the signed-in FloFi account may be offered the first-access product tour.
 *
 * A NEW account only: one created since the tour was introduced and within its first weeks. Accounts that existed before are established and are
 * never interrupted by it. Read from the server-verified account session (tenant and account id, never a wallet address or a browser value), with
 * one primary-key read of the account's own row. Presentation only: it grants, opens, signs and executes nothing. Any failure answers false, so
 * the application is never held back by the tour.
 *
 * Whether the person already completed or skipped the tour is recorded per account in the browser (`appv2/tour-state.ts`), under this file's own
 * opaque key: a keyed digest of tenant and account for this purpose only (its own HKDF label), so the record can be linked neither to the
 * chat's scope nor to any other identifier, and it is sent only while the account may be offered the tour. Never tied to a wallet. No schema
 * change is needed for this.
 */
import { createHmac, hkdfSync } from 'node:crypto';
import type { Queryable } from '@defi-workflow-engine/cloud-runtime';
import { walletSessionKey } from './wallet-session.ts';

type Env = Readonly<Record<string, string | undefined>>;
/** The tour key's digest key: derived from the deployment's session secret, for this purpose only. */
export const productTourKey = (env: Env): Buffer => Buffer.from(hkdfSync('sha256', walletSessionKey(env), 'flofi', 'flofi/product-tour/v1', 32));
/** Same key, tenant and account → same tour key; any other tenant, account, deployment key or purpose → another. */
export function productTourScopeOf(key: Uint8Array, tenantId: string, accountId: string): string {
  return createHmac('sha256', key).update(`flofi.product-tour.v1\0${tenantId}\0${accountId}`).digest('base64url').slice(0, 32);
}

/** The release of the tour (UTC). Accounts created before it are established. */
export const PRODUCT_TOUR_INTRODUCED = Date.parse('2026-12-20T00:00:00.000Z');
/** How long a new account may still be offered the tour automatically. */
export const PRODUCT_TOUR_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;

export function productTourEligible(createdAt: Date | string | null | undefined, now: Date = new Date()): boolean {
  if (createdAt === null || createdAt === undefined) return false;
  const created = createdAt instanceof Date ? createdAt.getTime() : Date.parse(createdAt);
  if (!Number.isFinite(created)) return false;
  const age = now.getTime() - created;
  return created >= PRODUCT_TOUR_INTRODUCED && age >= -60_000 && age <= PRODUCT_TOUR_WINDOW_MS;
}

/** The account's own creation time, tenant- and account-scoped; null when absent or unreadable. */
export async function accountProductTour(db: Queryable, tenantId: string, accountId: string, now: Date = new Date()): Promise<boolean> {
  try {
    const row = (await db.query<{ created_at: Date | string }>('SELECT created_at FROM flofi_accounts WHERE tenant_id=$1 AND account_id=$2', [tenantId, accountId])).rows[0];
    return productTourEligible(row?.created_at ?? null, now);
  } catch { return false; }
}
