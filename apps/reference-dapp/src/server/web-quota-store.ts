// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-MARKET-DATA-CONTINUITY-001: the hosted web's side of the CoinGecko month's count, for the routes that read CoinGecko without opening the state host
 * themselves (every other one does, which registers it there). Nothing is opened here: the first counted read does.
 */
import { pgQuotaStore, useCoinGeckoQuotaStore } from './coingecko-quota';

export function shareCoinGeckoQuota(env: Readonly<Record<string, string | undefined>> = process.env): void {
  if (env.VERCEL === '1' && env.DATABASE_URL) useCoinGeckoQuotaStore(pgQuotaStore(async () => (await import('./platform-state-host')).platformStateHost(env)));
}
