// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-UNIVERSAL-ONRAMP-001: the worker's part of purchases with fiat money, opt-in with a provider's own flag (`src/ramp/config.ts`) and optional migration 0053. It looks on the network for the
 * payments a provider confirmed while their owner may have left the page, and tells the account's linked Telegram chat once. It pays, signs and decides nothing, and asks no provider anything: only the
 * person's own session can.
 */
import type { Database, Logger } from '@defi-workflow-engine/cloud-runtime';
import { installSourceResolution } from './source-resolution.ts';

type Env = Readonly<Record<string, string | undefined>>;
export async function loadRampWorker(env: Env, db: Database, tenantId: string, logger: Pick<Logger, 'info' | 'warn'>): Promise<{ readonly sweep: () => Promise<unknown>; readonly messages: string; readonly blind: string } | { readonly disabled: string; readonly reason: string | null }> {
  installSourceResolution();
  return (await import('../src/ramp/host.ts')).rampSweep(env, db, tenantId, logger);
}
export async function pruneRamps(db: Database, tenantId: string, now: number): Promise<number> {
  installSourceResolution();
  const [{ createRampStore }, { RAMP_KEPT_DAYS }] = await Promise.all([import('../src/ramp/pg-store.ts'), import('../src/ramp/operation.ts')]), store = createRampStore(db, tenantId);
  return await store.installed() ? store.prune(new Date(now - RAMP_KEPT_DAYS * 86_400_000)) : 0;
}
