// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-PERFORMANCE-AND-ENGINEERING-OPTIMIZATION-002 (WS04): the catalogs a strategy or a message names are loaded together (at most
 * three at a time) and registered exactly as before: Solana first, then each catalog network in registry order, a failed source registering
 * nothing (Solana: cleared). Time is virtual (every source costs 100 ms of a fake clock); nothing here measures a real duration.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const registered = vi.hoisted(() => ({ log: [] as string[], refuse: new Set<string>() }));
vi.mock('../domain/asset-catalogs', () => ({ registerNetworkCatalog: (catalog: { network: string }) => {
  if (registered.refuse.has(catalog.network)) throw new Error('ASSET_CATALOG_INVALID');
  registered.log.push(`register:${catalog.network}`);
} }));
vi.mock('../domain/solana-asset-catalog', () => ({ registerSolanaDisplayCatalog: () => { registered.log.push('register:solana'); },
  clearSolanaDisplayCatalog: () => { registered.log.push('clear:solana'); } }));

import { CATALOG_NETWORK_IDENTITIES } from '../domain/network-registry';
import { prepareCatalogsForText, prepareNetworkCatalogs } from './catalogs';
import { whereAvalanche } from '@defi-workflow-engine/workflow-contracts';

const NETWORKS = CATALOG_NETWORK_IDENTITIES.map(identity => identity.key), ALL = ['solana', ...NETWORKS];
const strategy = { version: 2, steps: ALL.map(network => ({ network })) };
/** Loaders whose sources each cost 100 virtual ms, recording when each starts and how many are in flight. */
function sources(failing: readonly string[] = []) {
  const startedOrder: string[] = [];
  let inFlight = 0, peak = 0;
  const load = (network: string) => async () => {
    startedOrder.push(network); inFlight += 1; peak = Math.max(peak, inFlight);
    try { await new Promise<void>(resolve => { setTimeout(resolve, 100); }); if (failing.includes(network)) throw new Error('SOURCE_UNAVAILABLE'); return { network, chain: CATALOG_NETWORK_IDENTITIES.find(n => n.key === network)?.chain } as never; }
    finally { inFlight -= 1; }
  };
  return { loaders: Object.fromEntries(ALL.map(network => [network, load(network)])), startedOrder, peak: () => peak };
}
async function virtual(work: () => Promise<unknown>): Promise<number> {
  const from = Date.now();
  let ms = -1;
  const done = work().then(() => { ms = Date.now() - from; });
  await vi.runAllTimersAsync(); await done;
  return ms;
}

beforeEach(() => { vi.useFakeTimers(); registered.log.length = 0; registered.refuse.clear(); });
afterEach(() => { vi.useRealTimers(); });

describe('prepareNetworkCatalogs', () => {
  it('the registry has the four catalog networks this test loads', () => { expect([...NETWORKS].sort()).toEqual(['arbitrum-one', ...whereAvalanche('avalanche'), 'base', 'ethereum', 'robinhood']); });

  it('loads the five named catalogs three at a time and registers them in the original order (before: one after another)', async () => {
    const s = sources(), ms = await virtual(() => prepareNetworkCatalogs(strategy, s.loaders));
    expect(s.startedOrder).toEqual(ALL);
    expect(s.peak()).toBe(3);
    expect(ms).toBe(200);
    expect(registered.log).toEqual(ALL.map(network => `register:${network}`));
  });

  it('a source that fails registers nothing for its network and stops no other; a failed Solana source clears its catalog', async () => {
    const s = sources(['solana', NETWORKS[1]!]);
    let all: boolean | null = null;
    await virtual(async () => { all = await prepareNetworkCatalogs(strategy, s.loaders); });
    // It says so: an approval or a run then refuses as temporary instead of stale (recomposeWithCatalogs).
    expect(all).toBe(false);
    expect(s.startedOrder).toEqual(ALL);
    expect(registered.log).toEqual(['clear:solana', ...NETWORKS.filter(network => network !== NETWORKS[1]).map(network => `register:${network}`)]);
  });

  it('a catalog its registry refuses is dropped like a failed source, and a loader that throws at once is a failed source', async () => {
    registered.refuse.add(NETWORKS[0]!);
    const s = sources();
    await virtual(() => prepareNetworkCatalogs(strategy, { ...s.loaders, [NETWORKS[2]!]: () => { throw new Error('LOADER_THREW'); } }));
    expect(registered.log).toEqual(['register:solana', ...NETWORKS.filter(network => network !== NETWORKS[0] && network !== NETWORKS[2]).map(network => `register:${network}`)]);
  });

  it('loads only what the strategy names and has a loader for', async () => {
    const s = sources(), withoutSolana = Object.fromEntries(Object.entries(s.loaders).filter(([network]) => network !== 'solana'));
    await virtual(() => prepareNetworkCatalogs({ network: 'base' }, s.loaders));
    await virtual(() => prepareNetworkCatalogs({ version: 2, steps: [{ network: 'solana' }, { sourceNetwork: 'robinhood', destinationNetwork: 'base' }] }, withoutSolana));
    expect(s.startedOrder).toEqual(['base', ...NETWORKS.filter(network => network === 'robinhood' || network === 'base')]);
    await virtual(() => prepareNetworkCatalogs({ network: 'ethereum-sepolia' }, s.loaders));
    expect(s.startedOrder).toHaveLength(3);
  });
});

describe('prepareCatalogsForText', () => {
  it('loads the catalogs a message names together and registers them in the original order (before: one after another)', async () => {
    const s = sources(), ms = await virtual(() => prepareCatalogsForText('swap on solana', s.loaders, { steps: CATALOG_NETWORK_IDENTITIES.map(identity => ({ network: identity.copilot })) }));
    expect(s.startedOrder[0]).toBe('solana');
    expect([...s.startedOrder].sort()).toEqual([...ALL].sort());
    expect(s.peak()).toBe(3);
    expect(ms).toBe(200);
    expect(registered.log).toEqual(s.startedOrder.map(network => `register:${network}`));
  });

  it('a message that names no catalog network loads nothing', async () => {
    const s = sources();
    await virtual(() => prepareCatalogsForText('what can you do?', s.loaders));
    expect(s.startedOrder).toEqual([]);
    expect(registered.log).toEqual([]);
  });
});
