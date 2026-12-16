// SPDX-License-Identifier: AGPL-3.0-only
/**
 * CG-006 test fixtures (tests only): a Solana wallet read by FloFi's own `readWalletPortfolio` over a closed in-process RPC fake and a fixture token
 * list, and CoinGecko's documented answers as mocked HTTP read through the real CG-001 provider. Nothing here reaches a public network.
 */
import { expect, vi } from 'vitest';
import { base58Decode, base58Encode, type SolanaRpc } from '@defi-workflow-engine/reference-compiler';
import type { PriceFeedAsset, PriceSource } from '../automations/price-source';
import type { SolanaAssetCatalog } from '../domain/solana-asset-catalog';
import { createCoinGeckoOnchainProvider } from '../server/coingecko-onchain';
import { createPortfolioIntelligence } from '../server/portfolio-intelligence';
import { readWalletPortfolio } from '../server/wallet-portfolio';

export const NOW = Date.parse('2026-12-10T12:00:00.000Z'), DAY = 86_400;
export const OWNER = base58Encode(new Uint8Array(32).fill(7)), OTHER = base58Encode(new Uint8Array(32).fill(8));
export const WSOL = 'So11111111111111111111111111111111111111112', USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
export const BONK = 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263', WIF = 'EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm';
/** Another mint whose symbol is also "USDC", a listed mint CoinGecko has no price for, and a mint outside the token list. */
export const OTHER_USDC = base58Encode(new Uint8Array(32).fill(21)), NO_PRICE = base58Encode(new Uint8Array(32).fill(22));
export const UNLISTED = base58Encode(new Uint8Array(32).fill(9));
const TOKEN_PROGRAM = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA', GENESIS = '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d';

// ── The wallet read (FloFi's own) ──────────────────────────────────────────────────────────────────────────────────────────────
const CATALOG: SolanaAssetCatalog = { assets: [{ symbol: 'SOL', name: 'Solana', mint: WSOL, decimals: 9, native: true, logoUrl: null },
  { symbol: 'USDC', name: 'USD Coin', mint: USDC, decimals: 6, native: false, logoUrl: null }, { symbol: 'Bonk', name: 'Bonk', mint: BONK, decimals: 5, native: false, logoUrl: null },
  { symbol: 'WIF', name: 'dogwifhat', mint: WIF, decimals: 6, native: false, logoUrl: null },
  { symbol: 'USDC', name: 'Wormhole USDC', mint: OTHER_USDC, decimals: 6, native: false, logoUrl: null },
  { symbol: 'NOPE', name: 'No Price', mint: NO_PRICE, decimals: 6, native: false, logoUrl: null }],
fetchedAt: new Date(NOW).toISOString(), source: 'test', contentSha256: '', excludedRecords: 0 };
function tokenAccount(mint: string, owner: string, amount: bigint): string {
  const data = new Uint8Array(165);
  data.set(base58Decode(mint), 0); data.set(base58Decode(owner), 32);
  new DataView(data.buffer).setBigUint64(64, amount, true); data[108] = 1;
  return Buffer.from(data).toString('base64');
}
function solanaRpc(owner: string, lamports: bigint, tokens: Readonly<Record<string, bigint>>): SolanaRpc {
  return async (method, params) => {
    if (method === 'getGenesisHash') return GENESIS;
    if (method === 'getMultipleAccounts') {
      expect(params[0]).toEqual([owner]);
      return { context: { slot: 400_000_001 }, value: [{ data: ['', 'base64'], executable: false, lamports: Number(lamports), owner: '11111111111111111111111111111111', rentEpoch: 0 }] };
    }
    if (method === 'getTokenAccountsByOwner') {
      expect(params[0]).toBe(owner);
      const classic = (params[1] as { programId: string }).programId === TOKEN_PROGRAM;
      return { context: { slot: 400_000_001 }, value: classic ? Object.entries(tokens).map(([mint, amount]) => ({ pubkey: base58Encode(new Uint8Array(32).fill(3)),
        account: { data: [tokenAccount(mint, owner, amount), 'base64'], executable: false, lamports: 2_039_280, owner: TOKEN_PROGRAM, rentEpoch: 0, space: 165 } })) : [] };
    }
    throw new Error('SOLANA_RPC_METHOD_DENIED');
  };
}
/** The deployment's verified feed (Chainlink on Base), for SOL and the canonical USDC only, as the Dashboard reads it. */
export const chainlink = (values: Partial<Record<PriceFeedAsset, string>>): PriceSource => ({ id: 'chainlink', maxAgeMs: 60_000, assets: ['SOL', 'USDC', 'USDT'],
  observe: async asset => values[asset] ? { ok: true, observation: { asset, priceUsd: values[asset]!, observedAt: '2026-12-10T11:59:00.000Z', receivedAt: '2026-12-10T12:00:00.000Z',
    source: 'CHAINLINK', evidence: 'PUBLIC_READ_ONLY', provenance: {} } } : { ok: false, code: 'PRICE_STALE' } });
/** 2 SOL, 500 USDC, 10,000,000 BONK, 100 WIF, 50 of the other "USDC", 1,000 NOPE and 5 base units of an unlisted mint. */
export const HOLDINGS: Readonly<Record<string, bigint>> = { [USDC]: 500_000_000n, [BONK]: 1_000_000_000_000n, [WIF]: 100_000_000n, [OTHER_USDC]: 50_000_000n,
  [NO_PRICE]: 1_000_000_000n, [UNLISTED]: 5n };
export function walletReader(lamports = 2_000_000_000n, tokens = HOLDINGS, prices: PriceSource | null = null) {
  return (input: { readonly evm: string | null; readonly solana: string | null }) => readWalletPortfolio(input, {}, { mode: async id => id === 'solana' ? 'live' : 'off',
    now: () => new Date(NOW), prices, cache: null, budgetMs: 5_000, solanaRpc: () => solanaRpc(input.solana!, lamports, tokens), solanaCatalog: async () => CATALOG });
}

// ── CoinGecko (mocked HTTP, documented shapes) ─────────────────────────────────────────────────────────────────────────────────
const PRICES: Readonly<Record<string, { readonly price: string; readonly change: string | null; readonly start: number }>> = {
  [WSOL]: { price: '150.5', change: '5', start: 140 }, [USDC]: { price: '0.9999', change: '0.01', start: 1 },
  [BONK]: { price: '0.00002134567891', change: '-10', start: 0.00002 }, [WIF]: { price: '2.5', change: '0', start: 2.5 }, [OTHER_USDC]: { price: '0.5', change: null, start: 0.5 } };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
export const poolOf = (mint: string) => base58Encode(new Uint8Array(32).fill(40 + Object.keys(PRICES).indexOf(mint)));
const token = (address: string) => ({ id: `solana_${address}`, type: 'token', attributes: { address, name: 'x', symbol: 'x', decimals: 6 } });
function pools(mint: string) {
  const quote = mint === USDC ? WSOL : USDC;
  return { data: [{ id: `solana_${poolOf(mint)}`, type: 'pool', attributes: { address: poolOf(mint), name: 'pool', base_token_price_usd: '1', quote_token_price_usd: '1',
    reserve_in_usd: '100000', fdv_usd: null, market_cap_usd: null, pool_created_at: '2025-01-01T00:00:00Z', price_change_percentage: { h24: '1' }, volume_usd: { h24: '10' },
    transactions: { h24: { buys: 1, sells: 1, buyers: 1, sellers: 1 } } },
  relationships: { base_token: { data: { id: `solana_${mint}`, type: 'token' } }, quote_token: { data: { id: `solana_${quote}`, type: 'token' } }, dex: { data: { id: 'raydium', type: 'dex' } } } }],
  included: [token(mint), token(quote), { id: 'raydium', type: 'dex', attributes: { name: 'Raydium' } }] };
}
/** Ten daily candles to today; the one that closed at the start of a 7-day period (8 days before today's) closes at the start price. */
function ohlcv(mint: string) {
  const today = Math.floor(NOW / 1000 / DAY) * DAY, now = Number(PRICES[mint]!.price);
  return { data: { id: 'x', type: 'ohlcv_request_response', attributes: { ohlcv_list: Array.from({ length: 10 }, (_, i) => {
    const time = today - (9 - i) * DAY, close = time === today - 8 * DAY ? PRICES[mint]!.start : now;
    return [time, close, close, close, close, 1000];
  }) } }, meta: { base: { address: mint }, quote: { address: USDC } } };
}
const stat = (address: string, realized: string, unrealized: string | null) => ({ network: 'solana', address, name: 'x', symbol: 'x', decimals: address === WSOL ? 9 : address === BONK ? 5 : 6, realized_pnl_usd: realized,
  unrealized_pnl_usd: unrealized, average_buy_price_usd: '1', average_sell_price_usd: '1', total_buy_count: 2, total_sell_count: 1, total_buy_token_amount: '1',
  total_sell_token_amount: '1', total_buy_usd: '10', total_sell_usd: '5' });
const pnl = (wallet: string) => ({ data: { id: wallet, type: 'wallet_pnl', attributes: { wallet_address: wallet, total_realized_pnl_usd: '120.5', total_unrealized_pnl_usd: '-30.25',
  total_tokens: 3, networks: [{ network: 'solana', realized_pnl_usd: '120.5', unrealized_pnl_usd: '-30.25', tokens: 3 }],
  token_stats: [stat(BONK, '100', '13.4'), stat(WSOL, '20.5', '-43.65'), stat(UNLISTED, '0', null), { ...stat(WIF, '1', '1'), network: 'eth' }] } } });
export type Fixture = { readonly pnlWallet?: string; readonly pnlStatus?: number; readonly prices?: number };
function route(url: string, fixture: Fixture): Response {
  const prices = /\/simple\/networks\/solana\/token_price\/([^?]+)/.exec(url);
  if (prices) {
    if (fixture.prices) return json({}, fixture.prices);
    const asked = prices[1]!.split(','), known = asked.filter(address => PRICES[address]);
    const map = (value: (address: string) => unknown) => Object.fromEntries([...known, UNLISTED].map(address => [address, value(address)]));
    return json({ data: { id: 'x', type: 'simple_token_price', attributes: { token_prices: map(address => PRICES[address]?.price ?? '9'),
      h24_price_change_percentage: map(address => PRICES[address]?.change ?? null), market_cap_usd: map(() => null), h24_volume_usd: map(() => '1000'),
      total_reserve_in_usd: map(() => '5000'), last_trade_timestamp: map(() => String(NOW / 1000 - 60)) } } });
  }
  const wallet = /\/onchain\/wallets\/([^/]+)\/pnl/.exec(url);
  if (wallet) return fixture.pnlStatus ? json({ status: { error_code: 10005 } }, fixture.pnlStatus) : json(pnl(fixture.pnlWallet ?? wallet[1]!));
  const chart = /\/(?:tokens|pools)\/([^/]+)\/ohlcv\/day\?.*?(?:&token=([^&]+))?$/.exec(url);
  if (chart) return json(ohlcv(chart[2] ?? chart[1]!));
  const tokenPools = /\/tokens\/([^/]+)\/pools\?/.exec(url);
  if (tokenPools) return json(pools(tokenPools[1]!));
  return json({ errors: [{ status: '404' }] }, 404);
}
/** The CoinGecko provider over these fixtures, with the test's own environment (its key and plan; the tests name them, never this module). */
export function provider(env: Record<string, string>, fixture: Fixture = {}) {
  const fetcher = vi.fn(async (url: string) => route(url, fixture));
  return { fetcher, provider: createCoinGeckoOnchainProvider({ env, fetcher, sleep: async () => {}, now: () => NOW }) };
}
export const intelligence = (options: { env: Record<string, string>; fixture?: Fixture; wallet?: ReturnType<typeof walletReader> }) => {
  const cg = provider(options.env, options.fixture);
  return { ...cg, service: createPortfolioIntelligence({ wallet: options.wallet ?? walletReader(), provider: cg.provider, now: () => NOW }) };
};
