// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-ONBOARDING-RESPONSIVE-001 (P01): whether the signed-in FloFi account may be offered the first-access product tour.
 *
 * A NEW account only: one created since the tour was introduced and within its first weeks. Accounts that existed before are established and are
 * never interrupted by it. Read from the server-verified account session (tenant and account id, never a wallet address or a browser value), with
 * one primary-key read of the account's own row. Presentation only: it grants, opens, signs and executes nothing. Any failure answers false, so
 * the application is never held back by the tour.
 *
 * Whether the person already completed or skipped the tour is recorded per account by the browser (`appv2/tour-state.ts`), under the account's
 * opaque scope, so it is never tied to a wallet. No schema change is needed for this.
 */
import type { Queryable } from '@defi-workflow-engine/cloud-runtime';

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
