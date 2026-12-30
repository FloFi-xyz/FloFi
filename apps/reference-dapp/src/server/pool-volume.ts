// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-AUTOMATION-COMPLETE-001 (P05): what was traded in one exact pool in the last 24 hours, for the fee rate of the pool a position is in. Read-only, from the CoinGecko reads FloFi already has
 * (`coingecko-onchain.ts`: its key, cache, limits and refusals). The pool is matched by its whole address on its own network: a name, a pair or a pool of the same tokens at another fee is another pool.
 */
import type { createCoinGeckoOnchainProvider } from './coingecko-onchain.ts';

export type PoolVolume = { readonly ok: true; readonly volumeUsd: number; readonly observedAt: string; readonly source: 'COINGECKO'; readonly mocked: boolean } | { readonly ok: false; readonly code: string };
/** `chain`: CAIP-2. Never throws. */
export type PoolVolumeReader = (chain: string, pool: string) => Promise<PoolVolume>;
type Provider = Pick<ReturnType<typeof createCoinGeckoOnchainProvider>, 'searchPools'> & { readonly mocked?: () => boolean };
const same = (a: string, b: string) => a.startsWith('0x') ? a.toLowerCase() === b.toLowerCase() : a === b;
export const poolVolumeReader = (provider: Provider): PoolVolumeReader => async (chain, pool) => {
  const read = await provider.searchPools({ chain, query: pool, essential: true }).catch(() => null);
  if (!read || read.kind === 'UNAVAILABLE') return { ok: false, code: 'POOL_VOLUME_UNAVAILABLE' };
  if (read.kind !== 'OK') return { ok: false, code: 'POOL_VOLUME_NOT_STATED' };
  if (read.stale) return { ok: false, code: 'POOL_VOLUME_STALE' };
  const volume = read.data.pools.find(item => same(item.address, pool))?.volumeUsd.h24 ?? null;
  return volume === null || !Number.isFinite(volume) || volume < 0 ? { ok: false, code: 'POOL_VOLUME_NOT_STATED' } : { ok: true, volumeUsd: volume, observedAt: read.retrievedAt, source: 'COINGECKO', mocked: provider.mocked?.() === true };
};
