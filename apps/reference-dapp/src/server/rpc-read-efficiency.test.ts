// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-AVALANCHE-RPC-FEE-ALIGNMENT-001 (P02): what the wallet snapshot, token discovery, an Aave Review and a batched Review ask of a node, over the real
 * read clients and a simulated one (60 ms an answer, inside the 6 to 69 ms p95 the production audit read; nothing leaves the process). The same scenarios gave the before and after of the build record:
 * `FLOFI_RPC_MEASURE=1 npx vitest run apps/reference-dapp/src/server/rpc-read-efficiency.test.ts`.
 */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AAVE_V3_BASE, type AaveLendingProfile } from '@defi-workflow-engine/action-registry';
import { createSupplyNode, type SemanticWorkflow } from '@defi-workflow-engine/workflow-contracts';
// @ts-expect-error the Aave chain double is plain JavaScript.
import { createSupplyHarness, mockAllowanceSlot } from '../../e2e/supply-harness.mjs';
import { catalogAssetOf, catalogOf, CHAIN_NOW, EVM_WALLET, evmChain, tokenAt } from '../test-utils/portfolio-chain-fixtures';
import { CATALOG_NETWORKS, type CatalogNetworkId } from './catalog-networks';
import { createCatalogReviewReadRpc, measureQuoteRpc, readPacingFor } from './public-testnet-rpc';
import { createSupplyService } from './supply-service';
import { createCatalogLendingReadRpc } from './supply-rpc';
import { discoverWalletTokens, type TokenIndexer } from './token-discovery';
import { readWalletPortfolio } from './wallet-portfolio';

type Answer = (method: string, params: readonly unknown[]) => Promise<unknown>;
type Item = { readonly id: number; readonly method: string; readonly params: readonly unknown[] };
export type Measured = { readonly requests: number; readonly calls: number; readonly chainId: number; readonly code: number; readonly repeated: number; readonly most: number; /** Summed over the reads. */ readonly waited: number; readonly ms: number };
/** A node that answers every request `latency` ms after it arrives, and what it was asked. */
function node(answer: Answer, latency = 60) {
  let items: Item[] = [], requests = 0, flying = 0, most = 0, began = 0, waited = 0;
  // What the paced clients report of each read: how long it waited for its turn.
  (globalThis as unknown as Record<symbol, unknown>)[Symbol.for('flofi.operation-meter')] = (kind: string, ms: number) => { if (kind === 'rpc_wait') waited += ms; };
  vi.stubGlobal('fetch', async (_url: string, init: { body: string }) => {
    const body = JSON.parse(init.body) as Item | Item[], asked = Array.isArray(body) ? body : [body];
    requests++; flying++; most = Math.max(most, flying); items.push(...asked);
    try {
      await new Promise(resolve => setTimeout(resolve, latency));
      const answers = await Promise.all(asked.map(async ({ id, method, params }) => answer(method, params).then(result => ({ jsonrpc: '2.0', id, result }),
        (cause: unknown) => ({ jsonrpc: '2.0', id, error: { code: 3, message: `execution reverted: ${String((cause as Error).message)}` } }))));
      return new Response(JSON.stringify(Array.isArray(body) ? answers : answers[0]), { status: 200 });
    } finally { flying--; }
  });
  return { start: () => { items = []; requests = 0; most = 0; waited = 0; began = performance.now(); },
    asked: () => items,
    /** `waitedMs`: for a client that reports its own wait apart (Aave's). */
    stop: (waitedMs?: number): Measured => { const of = (method: string) => items.filter(item => item.method === method).length;
      return { requests, calls: items.length, chainId: of('eth_chainId'), code: of('eth_getCode'), repeated: items.length - new Set(items.map(item => JSON.stringify([item.method, item.params]))).size, most, waited: Math.round(waitedMs ?? waited),
        ms: Math.round(performance.now() - began) }; } };
}
const report = (scenario: string, measured: Measured) => { if (process.env.FLOFI_RPC_MEASURE) console.log(`MEASURE ${scenario} ${JSON.stringify(measured)}`); return measured; };
const KEYED: Readonly<Record<CatalogNetworkId, string>> = { ethereum: 'GRYLOO_ETHEREUM_RPC_URL', base: 'GRYLOO_BASE_RPC_URL', 'arbitrum-one': 'GRYLOO_ARBITRUM_RPC_URL', robinhood: 'GRYLOO_ROBINHOOD_RPC_URL', avalanche: 'GRYLOO_AVALANCHE_RPC_URL' };
/** The operator's own endpoint, with the pace production declares for it, or the public one. */
function endpoint(network: CatalogNetworkId, profile: 'dedicated' | 'public', url = `https://${network}.rpc.example/v2/key`) {
  vi.stubEnv(KEYED[network], profile === 'dedicated' ? url : ''); vi.stubEnv('GRYLOO_RPC_READ_PROFILE', profile === 'dedicated' ? 'dedicated' : '');
}
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

/** A wallet on one network whose catalog takes three aggregates, with eight tokens outside it. */
async function snapshot(network: CatalogNetworkId) {
  const listed = Array.from({ length: 300 }, (_, i) => catalogAssetOf(network, `T${i}`, tokenAt(0x1000 + i), 18)), outside = Array.from({ length: 8 }, (_, i) => tokenAt(0x9000 + i));
  const wallet = { mode: async (id: string) => id === network ? 'live' as const : 'off' as const, evmCatalog: async () => catalogOf(network, listed), prices: null, now: () => CHAIN_NOW, cache: null };
  const indexer: TokenIndexer = async () => ({ tokenBalances: outside.map(contractAddress => ({ contractAddress, tokenBalance: '0x1' })) });
  const read = await readWalletPortfolio({ evm: EVM_WALLET, solana: null }, process.env, wallet);
  const found = await discoverWalletTokens(read, process.env, { wallet, indexer, now: () => CHAIN_NOW });
  return { network: read.networks.find(item => item.id === network)!, holdings: read.holdings, found: found.find(item => item.networkId === network)! };
}
const walletNode = (network: CatalogNetworkId, latency?: number) => node(evmChain(network, { native: 7n, balances: { [tokenAt(0x1000)]: 5n, [tokenAt(0x1000 + 299)]: 6n, [tokenAt(0x9000)]: 9n },
  tokens: { [tokenAt(0x9000)]: { decimals: 6, symbol: 'OUT', name: 'Outside' } } }) as Answer, latency);

const OWNER = '0x1111111111111111111111111111111111111111';
const supplyOf = (p: AaveLendingProfile): SemanticWorkflow => ({ schemaVersion: '1.0.0', workflowId: 'read-efficiency', revision: 0, resourceEdges: [],
  nodes: [createSupplyNode('supply', { chain: p.chain, asset: { chainId: p.chain, address: p.asset, decimals: p.decimals }, amount: '1000000', beneficiary: OWNER })] });
async function aaveReview() {
  const dir = await mkdtemp(join(tmpdir(), 'read-efficiency-'));
  const rpc = createCatalogLendingReadRpc(CATALOG_NETWORKS.base, false, process.env);
  const service = createSupplyService({ rpc, rpcs: { [AAVE_V3_BASE.chain]: rpc }, journalDir: dir, provenance: 'MOCKED', idPrefix: 'baave', executionEnabled: true });
  try { return (await service.simulate(supplyOf(AAVE_V3_BASE), OWNER)).review; } finally { await rm(dir, { recursive: true, force: true }); }
}
const aaveNode = () => {
  const model = createSupplyHarness(AAVE_V3_BASE) as { state: object; rpc: Answer };
  Object.assign(model.state, { owner: OWNER, allowanceSlot: mockAllowanceSlot(OWNER, AAVE_V3_BASE) });
  return node(model.rpc);
};

const SEEN = { network: { status: 'READ', block: '4660', tokens: 'ALL', uncheckedTokens: 0, code: null }, units: ['7', '5', '6'], found: ['COMPLETE', ['OUT']] };
const seen = ({ network, holdings, found }: Awaited<ReturnType<typeof snapshot>>) => ({ network: { status: network.status, block: network.block, tokens: network.tokens, uncheckedTokens: network.uncheckedTokens, code: network.code },
  units: holdings.map(holding => holding.units), found: [found.status, found.tokens.map(token => token.symbol)] });

describe('what one visit asks of a node', () => {
  it('a dedicated endpoint: the chain and Multicall3 are asked once for the snapshot and its discovery, and not again on the next visit; the chunks go side by side', async () => {
    endpoint('base', 'dedicated');
    const chain = walletNode('base');
    chain.start(); expect(seen(await snapshot('base'))).toEqual(SEEN);
    expect(report('portfolio+discovery/dedicated/first', chain.stop())).toMatchObject({ calls: 8, chainId: 1, code: 1, most: 3 });
    // The whole catalog at one block: three aggregates of it.
    expect(new Set(chain.asked().filter(item => item.method === 'eth_call').map(item => item.params[1]))).toEqual(new Set(['0x1234']));
    chain.start(); expect(seen(await snapshot('base'))).toEqual(SEEN);
    expect(report('portfolio+discovery/dedicated/next', chain.stop())).toMatchObject({ calls: 6, chainId: 0, code: 0, most: 3 });
    // Every balance and the block they are read at are asked each time.
    expect(chain.asked().map(item => item.method).sort()).toEqual(['eth_blockNumber', 'eth_blockNumber', 'eth_call', 'eth_call', 'eth_call', 'eth_call']);
  });
  it('a public endpoint keeps its pace: one read at a time', async () => {
    endpoint('ethereum', 'public');
    const chain = walletNode('ethereum');
    chain.start(); expect(seen(await snapshot('ethereum'))).toEqual(SEEN); expect(report('portfolio+discovery/public/first', chain.stop())).toMatchObject({ calls: 8, chainId: 1, most: 1 });
    chain.start(); await snapshot('ethereum'); expect(report('portfolio+discovery/public/next', chain.stop())).toMatchObject({ calls: 6, chainId: 0, most: 1 });
  }, 30_000);
  it('another endpoint is verified before its first read, and one that answers for another chain is refused every time', async () => {
    endpoint('arbitrum-one', 'dedicated', 'https://one.rpc.example/v2/key');
    const good = walletNode('arbitrum-one', 1); good.start(); expect((await snapshot('arbitrum-one')).network.status).toBe('READ');
    endpoint('arbitrum-one', 'dedicated', 'https://two.rpc.example/v2/key');
    const wrong = walletNode('base', 1);
    for (let i = 0; i < 2; i++) {
      wrong.start(); expect((await snapshot('arbitrum-one')).network).toMatchObject({ status: 'UNAVAILABLE', code: 'WRONG_PROVIDER_CHAIN' });
      expect(wrong.asked().map(item => item.method)).toEqual(['eth_chainId']);
    }
  });
  it('an Aave supply Review asks a dedicated endpoint the same 30 reads, the independent ones side by side, and a public one in turn', async () => {
    const reviews = [];
    for (const profile of ['dedicated', 'public'] as const) {
      endpoint('base', profile);
      const chain = aaveNode();
      let waited = 0;
      chain.start(); const review = await measureQuoteRpc(aaveReview, metrics => { waited = metrics.paced_ms - metrics.provider_ms; });
      const measured = report(`aave-review/${profile}`, chain.stop(waited));
      // The Review asks the chain itself, and for the code it binds: nothing here answers for it.
      expect(measured).toMatchObject({ calls: 30, chainId: 1, code: 4, repeated: 0 }); expect(measured.most).toBeGreaterThanOrEqual(profile === 'public' ? 1 : 2); if (profile === 'public') expect(measured.most).toBe(1); else expect(measured.most).toBeLessThanOrEqual(6);
      // What the owner would sign, but for the moment it was read.
      const { state, transactions, gasLimits } = review as unknown as { state: Record<string, unknown>; transactions: unknown; gasLimits: unknown };
      reviews.push(JSON.stringify({ state: { ...state, observedAt: null }, transactions, gasLimits }));
    }
    expect(reviews[0]).toBe(reviews[1]);
  }, 30_000);
  it('a batched Review whose reads overlap sends each one once, and gives every one who asked the same answer', async () => {
    const chain = node(async (_method, params) => (params[0] as { to?: string }).to === tokenAt(2) ? Promise.reject(new Error('no')) : '0x1'), call = (n: number, block = '0x10') => ['eth_call', [{ to: tokenAt(n), data: '0x313ce567' }, block]] as const;
    const rpc = createCatalogReviewReadRpc('https://base.rpc.example/v2/key', 8453, readPacingFor({ GRYLOO_RPC_READ_PROFILE: 'dedicated' }, true), ['eth_chainId', 'eth_call', 'eth_getCode']);
    const code = ['eth_getCode', [tokenAt(1), '0x10']] as const;
    chain.start();
    const answers = await Promise.allSettled([call(1), call(2), call(1), code, code, call(2)].map(([method, params]) => rpc(method, params)));
    expect(report('review-envelope/overlapping', chain.stop())).toMatchObject({ requests: 1, calls: 3, repeated: 0 });
    expect(answers.map(answer => answer.status === 'fulfilled' ? answer.value : (answer.reason as Error).message)).toEqual(['0x1', 'PUBLIC_RPC_RESPONSE_INVALID', '0x1', '0x1', '0x1', 'PUBLIC_RPC_RESPONSE_INVALID']);
    // Another block, another caller's signal and another moment are reads of their own.
    chain.start(); await Promise.all([rpc(...call(1)), rpc(...call(1, '0x11')), rpc(...call(1), { signal: new AbortController().signal })]); await rpc(...call(1));
    expect(chain.stop().calls).toBe(4);
  });
});
