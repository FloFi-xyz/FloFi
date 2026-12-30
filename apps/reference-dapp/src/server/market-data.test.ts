// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it, vi } from 'vitest';
import { SOLANA_MAINNET_CHAIN } from '@defi-workflow-engine/action-registry';
import { SOLANA_TOKEN_PROGRAM_ID } from '@defi-workflow-engine/reference-compiler';
import type { TopHolders } from '../domain/onchain-activity';
import { createPortfolioIntelligence } from './portfolio-intelligence';
import { createCoinGeckoOnchainProvider, type OnchainRead } from './coingecko-onchain';
import { createDexScreener } from './dexscreener';
import { createMarketData } from './market-data';
import { createSolanaHolderReader } from './solana-holders';

const BASE = 'eip155:8453', TOKEN = '0x' + 'a1'.repeat(20), OTHER = '0x' + 'b2'.repeat(20), WETH = '0x4200000000000000000000000000000000000006', NOW = Date.parse('2026-12-30T12:00:00Z');
const pair = (extra: Record<string, unknown> = {}) => ({ chainId: 'base', dexId: 'uniswap', pairAddress: '0x' + 'c3'.repeat(20), baseToken: { address: TOKEN.toUpperCase().replace('0X', '0x'), name: 'Token', symbol: 'TKN' },
  quoteToken: { address: WETH, name: 'Wrapped Ether', symbol: 'WETH' }, priceUsd: '1.25', liquidity: { usd: 50_000, base: 20_000, quote: 7 }, volume: { h24: 900 }, priceChange: { h24: -2.5 },
  txns: { h24: { buys: 3, sells: 4 } }, fdv: 1_000_000, marketCap: 900_000, pairCreatedAt: NOW - 86_400_000, ...extra });
const json = (body: unknown, status = 200, headers: Record<string, string> = {}) => new Response(JSON.stringify(body), { status, headers: { date: new Date(NOW).toUTCString(), ...headers } });
const dex = (respond: (url: string) => Response, env: Record<string, string> = { FLOFI_DEXSCREENER: 'enabled' }) => { const fetcher = vi.fn(async (url: string) => respond(url)); return { fetcher, source: createDexScreener({ env, fetcher, now: () => NOW }) }; };
const gecko = (respond: (url: string) => Response, env: Record<string, string> = { COINGECKO_API_KEY: 'test-key' }) => { const fetcher = vi.fn(async (url: string) => respond(url)); return { fetcher, provider: createCoinGeckoOnchainProvider({ env, fetcher, now: () => NOW }) }; };
const noHolders = vi.fn(async (): Promise<OnchainRead<TopHolders>> => ({ kind: 'UNAVAILABLE', reason: 'NOT_CONFIGURED', status: null, retryAfterMs: null, source: null }));

describe('BUILD-FLOFI-MARKET-DATA-CONTINUITY-001 (P02): DEX Screener', () => {
  it('asks nothing unless it was enabled, and never under the browser tests\' market harness', async () => {
    for (const env of [{}, { FLOFI_DEXSCREENER: '1' }, { FLOFI_DEXSCREENER: 'enabled', FLOFI_COINGECKO_HARNESS: 'MOCKED_LOOPBACK_ONLY' }]) {
      const { fetcher, source } = dex(() => json([]), env as Record<string, string>);
      expect(await source.tokenMarket({ chain: BASE, address: TOKEN })).toMatchObject({ kind: 'UNAVAILABLE', reason: 'NOT_CONFIGURED' }); expect(fetcher).not.toHaveBeenCalled();
    }
  });
  it('normalizes network, contract and time, and states no figure DEX Screener does not', async () => {
    const { source } = dex(() => json([pair(), pair({ chainId: 'ethereum', pairAddress: '0x' + 'd4'.repeat(20) })], 200, { age: '45' }));
    const read = await source.tokenMarket({ chain: BASE, address: TOKEN });
    expect(read).toMatchObject({ kind: 'OK', source: { provider: 'dexscreener' }, retrievedAt: '2026-12-30T11:59:15.000Z', dated: true });
    if (read.kind !== 'OK') throw new Error('unread');
    expect(read.data.token.address).toBe(TOKEN); expect(read.data.priceUsd).toBe(1.25); expect(read.data.topPools).toHaveLength(1);
    // Its market cap is not a verified one, and the pools' total is not stated.
    expect(read.data.marketCapUsd).toBeNull(); expect(read.data.totalReserveUsd).toBeNull(); expect(read.data.topPools[0]!.baseToken!.decimals).toBeNull();
  });
  it('gives no price from a thin pair, nor for the quote side of one', async () => {
    const { source } = dex(() => json([pair({ liquidity: { usd: 9_999, base: 1 } })]));
    expect(await source.tokenPrices({ chain: BASE, addresses: [TOKEN, WETH] })).toMatchObject({ kind: 'OK', data: { prices: [] } });
  });
  it('shares one request, and pauses every read when refused', async () => {
    const good = dex(() => json([pair()]));
    await Promise.all([good.source.tokenPools({ chain: BASE, address: TOKEN }), good.source.tokenPools({ chain: BASE, address: TOKEN })]);
    expect(good.fetcher).toHaveBeenCalledOnce();
    const refused = dex(() => json({}, 429, { 'retry-after': '120' }));
    expect(await refused.source.tokenMarket({ chain: BASE, address: TOKEN })).toMatchObject({ kind: 'UNAVAILABLE', reason: 'RATE_LIMITED' });
    expect(await refused.source.tokenMarket({ chain: BASE, address: OTHER })).toMatchObject({ kind: 'UNAVAILABLE', reason: 'RATE_LIMITED', retryAfterMs: 120_000 });
    expect(refused.fetcher).toHaveBeenCalledOnce();
  });
});

describe('BUILD-FLOFI-MARKET-DATA-CONTINUITY-001 (P03): which source answers', () => {
  it('spares the Demo month: research reads DEX Screener first; a paid plan reads CoinGecko first', async () => {
    const second = dex(() => json([pair()]));
    const demo = gecko(() => json({}, 500)), demoRead = await createMarketData({ coinGecko: demo.provider, dexScreener: second.source, holders: noHolders }).tokenMarket({ chain: BASE, address: TOKEN });
    expect(demoRead).toMatchObject({ kind: 'OK', source: { provider: 'dexscreener' } }); expect(demo.fetcher).not.toHaveBeenCalled();
    const pro = gecko(() => json({}, 500), { COINGECKO_API_KEY: 'test-key', COINGECKO_API_PLAN: 'pro' });
    const proRead = await createMarketData({ coinGecko: pro.provider, dexScreener: second.source, holders: noHolders }).tokenMarket({ chain: BASE, address: TOKEN });
    expect(pro.fetcher).toHaveBeenCalled(); expect(proRead).toMatchObject({ kind: 'OK', source: { provider: 'dexscreener' } });
  });
  it('asks CoinGecko first for prices, and uses DEX Screener only when it does not answer', async () => {
    const second = dex(() => json([pair()])), down = gecko(() => json({}, 503));
    const read = await createMarketData({ coinGecko: down.provider, dexScreener: second.source, holders: noHolders }).tokenPrices({ chain: BASE, addresses: [TOKEN] });
    expect(down.fetcher).toHaveBeenCalled();
    expect(read).toMatchObject({ kind: 'OK', source: { provider: 'dexscreener' }, data: { capsUnread: true, prices: [{ address: TOKEN, priceUsd: '1.25', marketCapUsd: null }] } });
  });
  it('says a token the second source does not price is unread, never "no price", and gives no period move from that source', async () => {
    const thin = '0x' + 'e5'.repeat(20), second = dex(url => json(url.includes('/tokens/') ? [pair()] : [])), down = gecko(() => json({}, 503));
    const prices = createPortfolioIntelligence({ provider: createMarketData({ coinGecko: down.provider, dexScreener: second.source, holders: noHolders }), now: () => NOW });
    const answer = await prices.references([{ chain: BASE, address: TOKEN }, { chain: BASE, address: thin }], async () => true);
    expect(answer({ chain: BASE, address: TOKEN })).toMatchObject({ quote: { priceUsd: '1.25', source: 'DEXSCREENER', change24h: null } });
    expect(answer({ chain: BASE, address: thin })).toEqual({ unvalued: 'PRICES_UNAVAILABLE' });
  });
  it('keeps CoinGecko\'s own refusal when DEX Screener has no such token, and asks CoinGecko when DEX Screener has no price', async () => {
    const limited = gecko(() => json({}, 429)), none = dex(() => json([]));
    expect(await createMarketData({ coinGecko: limited.provider, dexScreener: none.source, holders: noHolders }).tokenMarket({ chain: BASE, address: TOKEN })).toMatchObject({ kind: 'UNAVAILABLE', reason: 'RATE_LIMITED', source: { provider: 'coingecko' } });
    const thin = dex(() => json([pair({ liquidity: { usd: 5, base: 1 } })])), asked = gecko(() => json({}, 500));
    expect(await createMarketData({ coinGecko: asked.provider, dexScreener: thin.source, holders: noHolders }).tokenMarket({ chain: BASE, address: TOKEN })).toMatchObject({ kind: 'OK', data: { priceUsd: null } });
    expect(asked.fetcher).toHaveBeenCalled();
  });
  it('reads CoinGecko\'s first page after DEX Screener\'s only one, and asks CoinGecko when half of the most traded list is missing', async () => {
    const asked = gecko(() => json({}, 500)); let calls = 0;
    const data = createMarketData({ coinGecko: asked.provider, dexScreener: dex(() => (calls += 1) === 1 ? json([pair()]) : json({}, 500)).source, holders: noHolders });
    await data.searchPools({ chain: BASE, query: 'tkn', page: 2 });
    expect(asked.fetcher.mock.calls[0]![0]).toContain('page=1');
    expect(await data.topPools({ chain: BASE })).toMatchObject({ kind: 'UNAVAILABLE', source: { provider: 'coingecko' } });
  });
  it('is exactly the CoinGecko provider while DEX Screener is off', async () => {
    const off = dex(() => json([pair()]), {}), down = gecko(() => json({}, 503)), data = createMarketData({ coinGecko: down.provider, dexScreener: off.source, holders: noHolders });
    expect(await data.tokenPrices({ chain: BASE, addresses: [TOKEN] })).toMatchObject({ kind: 'UNAVAILABLE', source: { provider: 'coingecko' } });
    expect(await data.topPools({ chain: BASE })).toMatchObject({ kind: 'UNAVAILABLE', source: { provider: 'coingecko', endpoint: 'top_pools' } });
    expect(off.fetcher).not.toHaveBeenCalled();
  });
});

describe('BUILD-FLOFI-MARKET-DATA-CONTINUITY-001 (P03): Solana holders from the chain', () => {
  const MINT = 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263', key = (byte: number) => Buffer.alloc(32, byte), encoded = (data: Buffer, owner = SOLANA_TOKEN_PROGRAM_ID) => ({ lamports: 2_039_280, owner, data: [data.toString('base64'), 'base64'] });
  const account = async (owner: Buffer, amount: bigint) => { const { base58Decode } = await import('@defi-workflow-engine/reference-compiler') as unknown as { base58Decode: (text: string) => Uint8Array };
    const data = Buffer.alloc(165); data.set(base58Decode(MINT), 0); data.set(owner, 32); data.writeBigUInt64LE(amount, 64); data[108] = 1; return encoded(data); };
  const mint = () => { const data = Buffer.alloc(82); data.writeBigUInt64LE(1_000_000n, 36); data[44] = 2; data[45] = 1; return encoded(data); };
  const A = 'So11111111111111111111111111111111111111112', B = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', C = 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB';
  it('adds one owner\'s accounts together, takes shares of the supply read with them, and labels nobody', async () => {
    const accounts = [mint(), await account(key(7), 300_000n), await account(key(9), 250_000n), await account(key(7), 100_000n)];
    const rpc = vi.fn(async (method: string) => method === 'getGenesisHash' ? 'genesis' : method === 'getTokenLargestAccounts' ? { context: { slot: 5 }, value: [A, B, C].map(address => ({ address })) } : { context: { slot: 5 }, value: accounts });
    const read = await createSolanaHolderReader(() => rpc as never, { now: () => NOW, genesisHash: 'genesis' })(MINT, 40);
    expect(read).toMatchObject({ kind: 'OK', source: { provider: 'solana-rpc' }, data: { omitted: 0, holders: [{ rank: 1, percentage: 40, amount: 4000, label: null, valueUsd: null }, { rank: 2, percentage: 25 }] } });
  });
  it('reads nothing without an RPC, from another cluster, or from a refusal, and says so', async () => {
    expect(await createSolanaHolderReader(() => null)(MINT, 40)).toMatchObject({ kind: 'UNAVAILABLE', reason: 'NOT_CONFIGURED' });
    expect(await createSolanaHolderReader(() => (async () => 'devnet') as never, { genesisHash: 'genesis' })(MINT, 40)).toMatchObject({ kind: 'UNAVAILABLE', reason: 'UPSTREAM_ERROR' });
  });
  it('is asked only for Solana, and only where the plan has no holders', async () => {
    const holders = vi.fn(async (): Promise<OnchainRead<TopHolders>> => ({ kind: 'NOT_FOUND', source: { provider: 'solana-rpc', api: 'rpc', endpoint: 'top_holders', network: 'solana' } })), data = createMarketData({ coinGecko: gecko(() => json({}, 500)).provider, dexScreener: dex(() => json([])).source, holders });
    expect(await data.topHolders({ chain: BASE, address: TOKEN })).toMatchObject({ kind: 'UNAVAILABLE', reason: 'PLAN_REQUIRED' }); expect(holders).not.toHaveBeenCalled();
    expect(await data.topHolders({ chain: SOLANA_MAINNET_CHAIN, address: MINT })).toMatchObject({ kind: 'NOT_FOUND' });
  });
});
