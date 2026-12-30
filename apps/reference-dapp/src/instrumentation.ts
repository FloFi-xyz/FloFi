// SPDX-License-Identifier: AGPL-3.0-only
/**
 * Runs once when a web server instance starts. BUILD-FLOFI-MARKET-DATA-CONTINUITY-001: tells the CoinGecko month's count which database the hosted web shares with the
 * API and the worker. Nothing is opened here: the first counted read opens the state host every server route already uses.
 */
export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME !== 'nodejs' || process.env.VERCEL !== '1' || !process.env.DATABASE_URL) return;
  const { pgQuotaStore, useCoinGeckoQuotaStore } = await import('./server/coingecko-quota');
  useCoinGeckoQuotaStore(pgQuotaStore(async () => (await import('./server/platform-state-host')).platformStateHost(process.env)));
}
