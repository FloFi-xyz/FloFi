// SPDX-License-Identifier: AGPL-3.0-only
// What an automation's token field reads: one debounced search per settled query, exact identities only, and a live route for exactly the action asked.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { hashArtifactBytes, type SemanticWorkflow } from '@defi-workflow-engine/workflow-contracts';
import type { RouteAction } from '../automations/assets';
import { registerNetworkCatalog, resetNetworkCatalogs } from '../domain/asset-catalogs';
import type { AutomationToken, TokenNetwork } from '../domain/automation-token';
import { baseCatalog } from '../server/base-mainnet.test-harness';
import { HookHarness } from '../test-utils/hook-harness';
import { TOKEN_ROUTE_DEBOUNCE_MS, TOKEN_SEARCH_DEBOUNCE_MS, checkTokenRoute, resetAutomationTokens, useTokenRoute, useTokenSearch } from './automation-tokens';

const f = vi.hoisted(() => ({ discover: vi.fn(), research: vi.fn(), catalog: vi.fn(), estimate: vi.fn() }));
vi.mock('react', async original => ({ ...await original<typeof import('react')>(), ...(await import('../test-utils/hook-harness')).hookMocks }));
vi.mock('../app/market-intelligence-action', () => ({ discoverMarketAction: f.discover, researchTokenAction: f.research }));
vi.mock('./asset-catalog-store', () => ({ ensureNetworkCatalog: f.catalog }));

const SOLANA = 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp', BONK = 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263', WIF = 'EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm', CBBTC = '0xcbb7c0000ab88b473b1f5afd9ef808440eed33bf';
const UNKNOWN_MINT = 'CzLSujWBLFsSjncfkh59rUFqvafWcY5tzedWJSuypump';
type TokenAction = Extract<RouteAction, { readonly asset: 'TOKEN' }>;
const buy = (token: AutomationToken, amount = '10'): TokenAction => ({ asset: 'TOKEN', token, side: 'BUY', network: token.network, amount, slippageBps: 50 });
const bonk: AutomationToken = { network: 'solana', mint: BONK, decimals: 5, symbol: 'Bonk' }, cbbtc: AutomationToken = { network: 'base', mint: CBBTC, decimals: 8, symbol: 'cbBTC' };
const row = (address: string, symbol: string, extra: object = {}) => ({ token: { address, symbol, name: `${symbol} coin`, decimals: 5, ...extra }, liquidityUsd: 1000 });
const researched = (address: string, chain: string, token: { symbol: string; decimals: number }, program?: string) => ({ ok: true, value: { kind: 'SOLANA', ...program ? { program } : {},
  research: { identity: { chain, address }, token: { ...token, name: token.symbol }, market: { priceUsd: 0.0000123 }, stale: false, retrievedAt: '2026-12-01T00:00:00.000Z' } } });
/** The quote service's own answer for whatever exact snapshot the page posts. */
const quote = (patch: object = {}) => async (_url: string, init: { body: string }) => {
  const { workflow, nodeId } = JSON.parse(init.body) as { workflow: SemanticWorkflow; nodeId: string }, node = workflow.nodes[0]!;
  const symbol = JSON.stringify(node).includes(CBBTC) ? 'cbBTC' : `${BONK}@5`;
  return Response.json({ ok: true, estimate: { workflowHash: hashArtifactBytes('semantic-workflow', new TextEncoder().encode(JSON.stringify(workflow))), nodeId, chain: node.chainId, provider: 'test', expected: '0.5', minimum: '0.4975',
    symbol, slippageBps: 50, expiresAt: '2026-12-01T00:00:00.000Z', ...patch } });
};
const flush = async () => { for (let i = 0; i < 30; i++) await Promise.resolve(); };
let host: HookHarness;
beforeEach(() => {
  vi.clearAllMocks(); vi.useFakeTimers({ now: Date.UTC(2026, 11, 1) }); host = new HookHarness(); resetAutomationTokens(); resetNetworkCatalogs();
  f.catalog.mockResolvedValue(undefined); f.discover.mockResolvedValue({ ok: true, value: { rows: [] } }); f.research.mockResolvedValue({ ok: false, code: 'MARKET_TOKEN_NOT_FOUND' });
  f.estimate.mockImplementation(quote()); vi.stubGlobal('fetch', f.estimate);
});
afterEach(() => { host.unmount(); vi.useRealTimers(); vi.unstubAllGlobals(); resetNetworkCatalogs(); });

describe('token search', () => {
  const search = (network: TokenNetwork, query: string) => host.render(() => useTokenSearch(network, query));
  const settled = async (network: TokenNetwork, query: string) => { search(network, query); await vi.advanceTimersByTimeAsync(TOKEN_SEARCH_DEBOUNCE_MS); await flush(); return search(network, query); };
  it('asks once per settled query, not once per letter, and once more only when the answer is a minute old', async () => {
    for (const typed of ['b', 'bo', 'bon', 'bonk']) { search('solana', typed); await vi.advanceTimersByTimeAsync(100); }
    expect(f.discover).not.toHaveBeenCalled();
    f.discover.mockResolvedValue({ ok: true, value: { rows: [row(BONK, 'Bonk', { program: 'SPL_TOKEN' }), row(WIF, 'Bonk')] } });
    const found = await settled('solana', 'bonk');
    expect(f.discover).toHaveBeenCalledExactlyOnceWith({ chain: SOLANA, mode: 'search', query: 'bonk' });
    // Two tokens with one symbol are both listed by their exact mint; neither is chosen.
    expect(found.status).toBe('ready'); expect(found.matches.map(m => m.token)).toEqual([{ ...bonk }, { network: 'solana', mint: WIF, decimals: 5, symbol: 'Bonk' }]);
    await settled('solana', 'BONK '); expect(f.discover).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(61_000); await settled('solana', 'wif'); await settled('solana', 'bonk'); expect(f.discover).toHaveBeenCalledTimes(3);
  });
  it('leaves out a row of another network, without decimals or without a usable address', async () => {
    f.discover.mockResolvedValue({ ok: true, value: { rows: [row(BONK, 'Bonk', { chain: 'eip155:8453' }), row(BONK, 'Bonk', { decimals: null }), row('not-a-mint', 'Bonk')] } });
    expect((await settled('solana', 'bonk'))).toMatchObject({ status: 'ready', matches: [] });
  });
  it('reads a pasted address as that one token, on its own network, and never by a name search', async () => {
    f.research.mockResolvedValue(researched(CBBTC, 'eip155:8453', { symbol: 'cbBTC', decimals: 8 }));
    expect((await settled('base', '0xCBB7C0000aB88B473b1f5aFd9ef808440eed33Bf')).matches.map(m => m.token)).toEqual([cbbtc]);
    expect(f.research).toHaveBeenCalledExactlyOnceWith(CBBTC, 'eip155:8453'); expect(f.discover).not.toHaveBeenCalled();
    // An EVM address does not say its network: nothing is asked while Solana is the network chosen.
    expect((await settled('solana', CBBTC)).status).toBe('idle'); expect(f.research).toHaveBeenCalledOnce();
  });
  it('a token whose own reads failed while its pools answered is a failed read, never "no such token", and is asked again', async () => {
    const partial = researched(CBBTC, 'eip155:8453', { symbol: 'cbBTC', decimals: 8 }), research = { ...partial.value.research, token: null, market: null,
      sections: [{ section: 'market', outcome: 'UNAVAILABLE', reason: 'RATE_LIMITED' }, { section: 'metadata', outcome: 'UNAVAILABLE', reason: 'TIMEOUT' }, { section: 'pools', outcome: 'OK', reason: null }] };
    f.research.mockResolvedValueOnce({ ok: true, value: { kind: 'PARTIAL', research } });
    expect(await settled('base', CBBTC)).toMatchObject({ status: 'unavailable', matches: [], code: 'MARKET_DATA_RATE_LIMITED' });
    f.research.mockResolvedValue(partial);
    search('base', CBBTC).retry(); search('base', CBBTC);
    expect(await settled('base', CBBTC)).toMatchObject({ status: 'ready', matches: [{ token: cbbtc }] });
  });
  it('tells "no such token" from a failed read, and asks again on retry', async () => {
    expect(await settled('solana', UNKNOWN_MINT)).toMatchObject({ status: 'ready', matches: [] });
    f.discover.mockResolvedValue({ ok: false, code: 'MARKET_REQUEST_LIMITED' });
    const failed = await settled('solana', 'bonk'); expect(failed).toMatchObject({ status: 'unavailable', code: 'MARKET_REQUEST_LIMITED', matches: [] });
    f.discover.mockResolvedValue({ ok: true, value: { rows: [row(BONK, 'Bonk')] } });
    failed.retry(); expect((await settled('solana', 'bonk')).matches).toHaveLength(1);
  });
});

describe('the live route of a token action', () => {
  // The server read BONK's mint on chain: a classic SPL token. Any other mint is unknown until a test says otherwise.
  beforeEach(() => { f.research.mockImplementation(async (address: string) => address === BONK ? researched(BONK, SOLANA, { symbol: 'Bonk', decimals: 5 }, 'SPL_TOKEN') : { ok: false, code: 'MARKET_TOKEN_NOT_FOUND' }); });
  const check = (action: TokenAction) => checkTokenRoute(action, new AbortController().signal);
  it('quotes the engine’s own swap of the exact token through /api/build-estimate', async () => {
    registerNetworkCatalog(baseCatalog());
    expect(await check(buy(cbbtc))).toEqual({ status: 'ready', expected: '0.5', symbol: 'cbBTC (0xcb…33bf)' });
    const [url, init] = f.estimate.mock.calls[0]!; expect(url).toBe('/api/build-estimate');
    expect(JSON.parse(init.body).workflow.nodes).toEqual([expect.objectContaining({ actionType: 'asset.swap.exact-input', chainId: 'eip155:8453' })]);
    expect(init.body).toContain(CBBTC); expect(init.headers).toEqual({ 'content-type': 'application/json' });
  });
  it('loads the network’s official catalog first, and says a contract it does not list cannot be swapped without asking for a quote', async () => {
    f.catalog.mockImplementation(async () => { registerNetworkCatalog(baseCatalog()); });
    expect(await check(buy(cbbtc))).toMatchObject({ status: 'ready' });
    for (const token of [{ ...cbbtc, mint: '0x' + 'ab'.repeat(20) }, { ...cbbtc, decimals: 18 }]) expect(await check(buy(token))).toMatchObject({ status: 'unavailable', temporary: false, text: expect.stringContaining('does not list it') });
    expect(f.estimate).toHaveBeenCalledOnce();
  });
  it('calls an unread catalog temporary, never "not listed"', async () => {
    expect(await check(buy(cbbtc))).toMatchObject({ status: 'unavailable', code: 'ASSET_CATALOG_UNAVAILABLE', temporary: true }); expect(f.estimate).not.toHaveBeenCalled();
  });
  it('swaps a Solana token only when its mint is a classic SPL token', async () => {
    expect(await check(buy(bonk))).toMatchObject({ status: 'ready', symbol: 'Bonk (DezX…B263)' });
    const other: AutomationToken = { network: 'solana', mint: UNKNOWN_MINT, decimals: 6, symbol: null };
    expect(await check(buy(other))).toMatchObject({ status: 'unavailable', code: 'MINT_PROGRAM_UNAVAILABLE', temporary: true });
    // CoinGecko answered and Solana did not: trying again reads again instead of repeating that answer.
    f.research.mockResolvedValue(researched(UNKNOWN_MINT, SOLANA, { symbol: 'NEW', decimals: 6 }));
    expect(await check(buy(other))).toMatchObject({ code: 'MINT_PROGRAM_UNAVAILABLE', temporary: true });
    f.research.mockResolvedValue(researched(UNKNOWN_MINT, SOLANA, { symbol: 'NEW', decimals: 6 }, 'TOKEN_2022'));
    expect(await check(buy(other))).toMatchObject({ status: 'unavailable', temporary: false, text: expect.stringContaining('Token-2022') }); expect(f.estimate).toHaveBeenCalledOnce();
  });
  it('separates "no route" from a quote that could not be asked, and refuses an answer for another swap', async () => {
    const answer = (code: string) => f.estimate.mockResolvedValue(Response.json({ ok: false, code }));
    answer('JUPITER_NO_ROUTE'); expect(await check(buy(bonk))).toMatchObject({ status: 'unavailable', temporary: false, text: 'No liquid pool is available for this pair and amount.' });
    answer('JUPITER_RATE_LIMITED'); expect(await check(buy(bonk))).toMatchObject({ status: 'unavailable', temporary: true });
    f.estimate.mockRejectedValue(new Error('offline')); expect(await check(buy(bonk))).toMatchObject({ code: 'ESTIMATE_REQUEST_FAILED', temporary: true });
    for (const patch of [{ workflowHash: 'other' }, { chain: 'eip155:1' }, { slippageBps: 100 }, { expected: '0' }]) {
      f.estimate.mockImplementation(quote(patch)); expect(await check(buy(bonk))).toMatchObject({ status: 'unavailable', code: 'ESTIMATE_RESPONSE_MISMATCH' });
    }
  });
  it('asks nothing before there is an amount, once per settled amount, and never shows an older amount’s route', async () => {
    const route = (amount: string) => host.render(() => useTokenRoute(buy(bonk, amount)));
    for (const amount of ['', '0', '-1', 'abc']) expect(route(amount).status).toBe('idle');
    for (const amount of ['1', '12', '123']) { expect(route(amount).status).toBe('checking'); await vi.advanceTimersByTimeAsync(100); }
    await vi.advanceTimersByTimeAsync(TOKEN_ROUTE_DEBOUNCE_MS); await flush();
    expect(route('123').status).toBe('ready'); expect(f.estimate).toHaveBeenCalledOnce(); expect(route('124').status).toBe('checking');
  });
});
