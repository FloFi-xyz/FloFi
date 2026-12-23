// SPDX-License-Identifier: AGPL-3.0-only
// CG-006: Portfolio Intelligence. The wallet read is FloFi's own (`readWalletPortfolio`, the Dashboard's) over a closed in-process Solana RPC fake and a
// fixture token list; CoinGecko answers are mocked HTTP fixtures read through the real CG-001 provider. Nothing here reaches a public network.
import { describe, expect, it, vi } from 'vitest';
import { portfolioAnswerText, portfolioList } from '../domain/portfolio-intelligence-chat';
import { createCoinGeckoOnchainProvider } from './coingecko-onchain';
import type { WalletPortfolio } from '../domain/wallet-portfolio';
import { decimalText, perMilleShares, valueCents } from '../domain/portfolio-intelligence';
import { NOW, BONK, chainlink, HOLDINGS, intelligence, NO_PRICE, OTHER, OTHER_USDC, OWNER, poolOf, provider, USDC, walletReader, WIF, WSOL } from '../test-utils/portfolio-fixtures';
import { createPortfolioIntelligence } from './portfolio-intelligence';

const KEY = 'CG-portfolio-test-key-0123456789', DEMO = { COINGECKO_API_KEY: KEY }, PRO = { COINGECKO_API_KEY: KEY, COINGECKO_API_PLAN: 'pro' };

describe('Portfolio Intelligence: the wallet read, valued by exact mint', () => {
  it('values the real wallet read at CoinGecko reference prices: allocation, concentration, duplicate symbols, a missing price and partial coverage', async () => {
    const { service, fetcher } = intelligence({ env: DEMO }), outcome = await service.analyze({ owner: OWNER });
    expect(outcome.kind).toBe('PARTIAL');
    if (!('analysis' in outcome)) throw new Error(outcome.code);
    const { analysis } = outcome;
    // One price request for every held mint (native SOL at the wrapped SOL mint); the mint outside the token list is never asked about.
    const priceCalls = fetcher.mock.calls.map(([url]) => url).filter(url => url.includes('/token_price/'));
    expect(priceCalls).toHaveLength(1);
    expect(priceCalls[0]).toContain(`/token_price/${[WSOL, USDC, BONK, WIF, OTHER_USDC, NO_PRICE].sort().join(',')}?`);
    expect(analysis.assets.map(asset => [asset.position, asset.symbol, asset.mint, asset.valueUsd, asset.valueSource, asset.unvalued])).toEqual([
      [1, 'USDC', USDC, '499.95', 'COINGECKO', null], [2, 'SOL', null, '301.00', 'COINGECKO', null], [3, 'WIF', WIF, '250.00', 'COINGECKO', null],
      // 10,000,000 BONK at $0.00002134567891 (more digits than a cent rule would keep).
      [4, 'Bonk', BONK, '213.46', 'COINGECKO', null],
      // The same symbol, another mint: its own price, never the canonical USDC's.
      [5, 'USDC', OTHER_USDC, '25.00', 'COINGECKO', null], [6, 'NOPE', NO_PRICE, null, null, 'NO_PRICE']]);
    expect(analysis.assets[1]).toMatchObject({ native: true, priceMint: WSOL, amount: '2000000000', change24h: 5 });
    expect(analysis.valuation).toEqual({ totalUsd: '1289.41', valued: 5, unvalued: 1, complete: false });
    expect(analysis.assets.reduce((sum, asset) => sum + (asset.perMille ?? 0), 0)).toBe(1000);
    expect(analysis.concentration).toEqual({ largestPerMille: analysis.assets[0]!.perMille, valued: 5,
      top3PerMille: analysis.assets[0]!.perMille! + analysis.assets[1]!.perMille! + analysis.assets[2]!.perMille! });
    expect(analysis.assets[0]!.perMille).toBe(388);
    expect(analysis.coverage).toEqual({ tokens: 'ALL', unlisted: 1, unchecked: 0, code: null });
    expect(analysis).toMatchObject({ owner: OWNER, slot: 400_000_001, provenance: 'PUBLIC_MAINNET', mocked: false, prices: { stale: false, unavailable: null } });
    // Demo plan: CoinGecko's wallet PnL is an Analyst capability, so it is not asked and says why.
    expect(analysis.pnl).toEqual({ status: 'UNAVAILABLE', reason: 'PLAN_REQUIRED' });
    expect(fetcher.mock.calls.some(([url]) => url.includes('/wallets/'))).toBe(false);
  });

  it('measures 24h moves from CoinGecko\'s change, and 7 days from daily charts (pool charts on Demo; no Analyst endpoint asked), as a price effect on current balances', async () => {
    const day = await intelligence({ env: DEMO }).service.analyze({ owner: OWNER, days: 1 });
    if (!('analysis' in day)) throw new Error(day.code);
    const sol = day.analysis.assets.find(asset => asset.native)!;
    // 2 SOL at $150.50 after +5%: the start price is 150.5 / 1.05; the effect is on the current balance only.
    expect(sol.period).toMatchObject({ days: 1, source: 'token_price', changePercentage: 5, estimatedChangeUsd: '14.33', unavailable: null });
    expect(day.analysis.assets.find(asset => asset.mint === OTHER_USDC)!.period).toMatchObject({ unavailable: 'NO_CHANGE_STATED', estimatedChangeUsd: null });
    expect(day.analysis.performance).toMatchObject({ days: 1, measured: 4, asked: 5 });

    const { service, fetcher } = intelligence({ env: DEMO }), week = await service.analyze({ owner: OWNER, days: 7 });
    if (!('analysis' in week)) throw new Error(week.code);
    const urls = fetcher.mock.calls.map(([url]) => url);
    expect(urls.filter(url => /\/tokens\/[^/]+\/ohlcv\//.test(url))).toEqual([]);
    expect(urls.filter(url => /\/pools\/[^/]+\/ohlcv\/day\?aggregate=1&limit=10&currency=usd&token=/.test(url))).toHaveLength(5);
    const moves = Object.fromEntries(week.analysis.assets.map(asset => [asset.mint ?? 'SOL', asset.period && [asset.period.changePercentage, asset.period.estimatedChangeUsd, asset.period.source]]));
    expect(moves).toEqual({ SOL: [7.5, '21.00', 'pool_ohlcv'], [USDC]: [-0.01, '-0.05', 'pool_ohlcv'], [WIF]: [0, '0.00', 'pool_ohlcv'],
      [BONK]: [6.73, '13.46', 'pool_ohlcv'], [OTHER_USDC]: [0, '0.00', 'pool_ohlcv'], [NO_PRICE]: null });
    expect(week.analysis.assets.find(asset => asset.native)!.period).toMatchObject({ startPriceUsd: 140, startAt: '2026-12-03T00:00:00.000Z', pool: poolOf(WSOL) });
    expect(week.analysis.performance).toEqual({ days: 7, estimatedChangeUsd: '34.41', coveredValueUsd: '1289.41', measured: 5, asked: 5 });
  });

  it('never reads a deposit as profit: one more SOL changes the value, while the estimate stays a price effect on what is held now', async () => {
    const before = await intelligence({ env: DEMO }).service.analyze({ owner: OWNER, days: 1 });
    const after = await intelligence({ env: DEMO, wallet: walletReader(3_000_000_000n) }).service.analyze({ owner: OWNER, days: 1 });
    if (!('analysis' in before) || !('analysis' in after)) throw new Error('unread');
    const sol = (outcome: typeof before) => 'analysis' in outcome ? outcome.analysis.assets.find(asset => asset.native)! : null;
    expect([sol(before)!.valueUsd, sol(after)!.valueUsd]).toEqual(['301.00', '451.50']);
    // The $150.50 deposit appears nowhere as a change: the estimate is 3 SOL × the 24h price move, the PnL is CoinGecko's own (not computed here).
    expect(sol(after)!.period!.estimatedChangeUsd).toBe('21.50');
    expect(after.analysis.performance.estimatedChangeUsd).toBe(centsPlus(before.analysis.performance.estimatedChangeUsd!, '7.17'));
    expect(JSON.stringify(after.analysis)).not.toMatch(/previous|deposit|profit/i);
  });

  it('Analyst plan: the token\'s own charts and CoinGecko\'s PnL of this wallet only, each held mint given its statistics once', async () => {
    const { service, fetcher } = intelligence({ env: PRO }), outcome = await service.analyze({ owner: OWNER, days: 7 });
    if (!('analysis' in outcome)) throw new Error(outcome.code);
    const urls = fetcher.mock.calls.map(([url]) => url);
    expect(urls).toContain(`https://pro-api.coingecko.com/api/v3/onchain/wallets/${OWNER}/pnl?networks=solana&per_page=300&page=1`);
    expect(urls.filter(url => url.includes('/pools?'))).toEqual([]);
    expect(outcome.analysis.assets.find(asset => asset.native)!.period).toMatchObject({ source: 'token_ohlcv', pool: null, changePercentage: 7.5 });
    expect(outcome.analysis.pnl).toMatchObject({ status: 'OK', realizedUsd: 120.5, unrealizedUsd: -30.25, tokensTraded: 3, heldMatched: 2, morePages: false, stale: false });
    expect(outcome.analysis.assets.filter(asset => asset.pnl).map(asset => [asset.mint, asset.pnl])).toEqual([
      [null, { realizedUsd: 20.5, unrealizedUsd: -43.65, buys: 2, sells: 1 }], [BONK, { realizedUsd: 100, unrealizedUsd: 13.4, buys: 2, sells: 1 }]]);
    for (const language of ['EN', 'PT'] as const) {
      expect(portfolioAnswerText('PNL', outcome, language)).toContain('PnL: CoinGecko');
      expect(portfolioAnswerText('VALUE', outcome, language)).not.toContain('PnL: CoinGecko');
    }
    // Another network's entry for a held mint (WIF on eth) is not this wallet's Solana PnL.
    expect(outcome.analysis.assets.find(asset => asset.mint === WIF)!.pnl).toBeNull();

    // An answer about another wallet is refused, never shown as this one's.
    const foreign = await intelligence({ env: PRO, fixture: { pnlWallet: OTHER } }).service.analyze({ owner: OWNER });
    expect('analysis' in foreign && foreign.analysis.pnl).toEqual({ status: 'UNAVAILABLE', reason: 'INVALID_RESPONSE' });
    // A paid plan below Analyst: CoinGecko answers "paid plan required"; nothing is estimated in its place.
    const lower = await intelligence({ env: PRO, fixture: { pnlStatus: 400 } }).service.analyze({ owner: OWNER });
    expect('analysis' in lower && lower.analysis.pnl).toEqual({ status: 'UNAVAILABLE', reason: 'PLAN_REQUIRED' });
  });

  it('without CoinGecko, SOL and the canonical USDC keep the verified feed\'s value and the rest say why; nothing is analyzed without the wallet\'s own balances', async () => {
    const feed = chainlink({ SOL: '150', USDC: '1' });
    const down = await intelligence({ env: {}, wallet: walletReader(2_000_000_000n, HOLDINGS, feed) }).service.analyze({ owner: OWNER });
    if (!('analysis' in down)) throw new Error(down.code);
    expect(down.analysis.assets.map(asset => [asset.symbol, asset.mint, asset.valueUsd, asset.valueSource, asset.unvalued, asset.unvaluedCode])).toEqual([
      ['USDC', USDC, '500.00', 'CHAINLINK', null, null], ['SOL', null, '300.00', 'CHAINLINK', null, null],
      ['Bonk', BONK, null, null, 'PRICES_UNAVAILABLE', 'NOT_CONFIGURED'], ['WIF', WIF, null, null, 'PRICES_UNAVAILABLE', 'NOT_CONFIGURED'],
      // The other "USDC" never takes the canonical USDC's feed.
      ['USDC', OTHER_USDC, null, null, 'PRICES_UNAVAILABLE', 'NOT_CONFIGURED'], ['NOPE', NO_PRICE, null, null, 'PRICES_UNAVAILABLE', 'NOT_CONFIGURED']]);
    expect(down.analysis.prices).toEqual({ retrievedAt: null, stale: false, unavailable: 'NOT_CONFIGURED' });
    expect(down.analysis.pnl).toEqual({ status: 'UNAVAILABLE', reason: 'NOT_CONFIGURED' });

    const unreadable = createPortfolioIntelligence({ wallet: async () => { throw new Error('PORTFOLIO_SOLANA_ADDRESS_INVALID'); }, provider: provider(DEMO).provider });
    expect(await unreadable.analyze({ owner: 'nope' })).toEqual({ kind: 'INVALID', code: 'PORTFOLIO_SOLANA_ADDRESS_INVALID' });
    expect(await intelligence({ env: DEMO }).service.analyze({ owner: OWNER, days: 31 })).toEqual({ kind: 'INVALID', code: 'PORTFOLIO_REQUEST_INVALID' });
    const offline = createPortfolioIntelligence({ provider: provider(DEMO).provider, wallet: async input => ({ ...(await walletReader()(input)),
      networks: [{ ...(await walletReader()(input)).networks[0]!, status: 'UNAVAILABLE', code: 'SOLANA_RPC_UNAVAILABLE' }] }) });
    expect(await offline.analyze({ owner: OWNER })).toEqual({ kind: 'UNAVAILABLE', code: 'PORTFOLIO_BALANCES_UNAVAILABLE' });
    // A read that is not this wallet's is never analyzed as if it were.
    const foreign = createPortfolioIntelligence({ provider: provider(DEMO).provider, wallet: async () => walletReader()({ evm: null, solana: OTHER }) as Promise<WalletPortfolio> });
    expect(await foreign.analyze({ owner: OWNER })).toEqual({ kind: 'UNAVAILABLE', code: 'PORTFOLIO_WALLET_MISMATCH' });
  });
});

describe('Portfolio Intelligence: exact arithmetic', () => {
  it('values long decimal prices exactly (half-up to the cent), keeps shares at 1000 per mille and writes derived prices as plain decimals', () => {
    expect(valueCents('1000000000000', 5, '0.00002134567891')).toBe(21346n);
    expect(valueCents('1', 0, '0.004')).toBe(0n);
    expect(valueCents('1', 0, '0.005')).toBe(1n);
    expect(valueCents('1', 0, '1e-7')).toBeNull();
    expect(perMilleShares([1n, 1n, 1n])).toEqual([334, 333, 333]);
    expect(perMilleShares([0n, 0n])).toEqual([0, 0]);
    expect(decimalText(150.5 / 1.05)).toMatch(/^143\.33333333333/);
    expect(decimalText(0.0000000123)).toBe('0.0000000123');
    expect(decimalText(-1)).toBeNull();
  });
});

function centsPlus(a: string, b: string): string {
  const cents = Math.round(Number(a) * 100) + Math.round(Number(b) * 100);
  return `${cents < 0 ? '-' : ''}${Math.floor(Math.abs(cents) / 100)}.${String(Math.abs(cents) % 100).padStart(2, '0')}`;
}

describe('connected EVM portfolios', () => {
  const owner = '0x1111111111111111111111111111111111111111', token = '0x2222222222222222222222222222222222222222';
  const base = 'eip155:8453', eth = 'eip155:1', robinhood = 'eip155:4663', arb = 'eip155:42161';
  const chains = [base, eth, robinhood, arb];
  async function snapshot(): Promise<WalletPortfolio> {
    const sol = await walletReader()({ evm: null, solana: OWNER });
    const networks = ([['base', base], ['ethereum', eth], ['robinhood', robinhood], ['arbitrum-one', arb]] as const).map(([id, chain]) =>
      ({ ...sol.networks[0]!, id, name: id, chain, slot: null, ecosystem: 'evm' as const, chainId: Number(chain.slice(7)), block: '101',
        status: id === 'arbitrum-one' ? 'UNAVAILABLE' as const : 'READ' as const }));
    const contracts = networks.map(n => ({ ...sol.holdings[0]!, networkId: n.id, network: n.name, chain: n.chain, native: false,
      symbol: 'SAME', name: 'Token', address: token, decimals: 18, displayUnits: n.id === 'robinhood' ? '2000000000000000000' : '1000000000000000000',
      units: '1000000000000000000', displayBasis: n.id === 'robinhood' ? 'STOCK_MULTIPLIER' as const : 'RAW' as const }));
    const native = { ...contracts[0]!, native: true, symbol: 'ETH', name: 'Ether', address: null };
    return { ...sol, accounts: [{ ecosystem: 'evm', address: owner }], networks, holdings: [...contracts, native], unlisted: 0 };
  }
  it('fills only missing values by exact network and contract, with distinct decimals and no PnL calls', async () => {
    const read = await snapshot();
    const [baseToken, ethToken, , arbToken, ether] = read.holdings;
    const usdcBase = '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913', usdcArb = '0xaf88d065e77c8cc2239327c5edb3a432268e5831';
    const eigen = '0xec53bf9167f50cdeb3ae105f56099aaab9061f83', virtual = '0x0b3e328455c4059eeb9e3f84b5543f74e24e7e1b';
    const coin = (h: typeof read.holdings[number], address: string) => ({ ...h, address, symbol: 'USDC', units: '100000000', displayUnits: '100000000', decimals: 6 });
    const holdings = [coin(baseToken!, usdcBase), coin(arbToken!, usdcArb),
      { ...ethToken!, address: eigen, symbol: 'EIGEN' }, { ...baseToken!, address: virtual, symbol: 'VIRTUAL' },
      { ...ethToken!, symbol: 'WBTC', address: '0x2260fac5e5542a773aa44fbcfedf7c193bc2c599', units: '10000', displayUnits: '10000', decimals: 8 },
      { ...ether!, price: { usd: '3000', source: 'CHAINLINK' as const, observedAt: read.observedAt }, valueUsd: '3000.00' },
      { ...coin(ethToken!, '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48'), decimals: 18 }];
    const input = { ...read, networks: read.networks.map(n => ({ ...n, status: 'READ' as const })), holdings };
    const fetcher = vi.fn(async (url: string) => {
      const network = /networks\/([^/]+)\//.exec(url)?.[1];
      const prices = network === 'base' ? { [usdcBase]: '0.999', [virtual]: '2' } : network === 'arbitrum'
        ? { [usdcArb]: '1.001' } : { [eigen]: '5', [holdings[4]!.address!]: '48000', [holdings[6]!.address!]: '1.01' };
      return Response.json({ data: { attributes: { token_prices: prices } } });
    });
    const now = () => NOW, provider = createCoinGeckoOnchainProvider({ env: PRO, fetcher, now });
    const service = createPortfolioIntelligence({ provider, now });
    expect(await service.valueMissing(input, async () => false)).toBe(input);
    expect(await service.valueMissing({ ...input, mocked: true }, async () => true)).toMatchObject({ mocked: true });
    expect(fetcher).not.toHaveBeenCalled();
    const result = await service.valueMissing(input, async cost => cost === 3);
    expect(result.holdings.map(h => h.valueUsd)).toEqual(['99.90', '100.10', '5.00', '2.00', '4.80', '3000.00', null]);
    expect(result).toMatchObject({ pricedTotalUsd: '3211.80', unpricedCount: 1, priceSource: 'MIXED' });
    expect(result.holdings[5]).toBe(holdings[5]);
    expect(fetcher).toHaveBeenCalledTimes(3);
    for (const [url] of fetcher.mock.calls) {
      expect(url).toContain('/token_price/');
      expect(url).not.toContain(owner);
      expect(url).not.toContain(holdings[6]!.address);
    }
  });
  it('isolates failed batches and rejects stale prices and native values with no update time', async () => {
    const read = await snapshot(), now = () => NOW;
    const fetcher = async (url: string) => Response.json({ data: { attributes: { token_prices: { [token]: '3' } } } },
      { headers: { date: new Date(url.includes('/eth/') ? NOW - 3_600_000 : NOW).toUTCString() } });
    const cg = createCoinGeckoOnchainProvider({ env: PRO, fetcher, now });
    const service = createPortfolioIntelligence({ now, provider: { ...cg, tokenPrices: async input => {
      if (input.chain === base) throw Error('failed batch');
      return cg.tokenPrices(input);
    } }, native: async () => ({ kind: 'FOUND', asset: { id: 'ethereum', slug: 'ethereum', usd: 3000, change24h: null,
      volume24hUsd: null, marketCapUsd: null, history: null } }) });
    const unanswered = vi.fn(), result = await service.valueMissing(read, async () => true, unanswered);
    expect(result.holdings.map(h => h.valueUsd)).toEqual([null, null, '3.00', null, null]);
    // Part of the wallet was valued and part was not answered: the caller is told, so it keeps no such result for anyone else.
    expect(unanswered).toHaveBeenCalled();
    expect(result.pricedTotalUsd).toBe('3.00');
  });
  it('uses the exact Solana mint, keeps Chainlink SOL and leaves unquoted holdings unavailable', async () => {
    const read = await walletReader(undefined, HOLDINGS, chainlink({ SOL: '150' }))({ evm: null, solana: OWNER });
    const { service, fetcher } = intelligence({ env: PRO });
    const unanswered = vi.fn(), result = await service.valueMissing(read, async cost => cost === 1, unanswered);
    // CoinGecko stating no price is an answer.
    expect(unanswered).not.toHaveBeenCalled();
    expect(result.holdings.filter(h => h.symbol === 'USDC').map(h => h.valueUsd)).toEqual(['499.95', '25.00']);
    expect(result.holdings.find(h => h.native)?.price?.source).toBe('CHAINLINK');
    expect(result).toMatchObject({ priceSource: 'MIXED', pricedTotalUsd: '1288.41', unpricedCount: 1 });
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(fetcher.mock.calls[0]![0]).not.toContain(WSOL);
  });
  it('keeps prices, historical moves, and PnL scoped by chain, including repeated addresses and a stock multiplier', async () => {
    const now = () => Date.parse('2026-12-10T12:00:00Z');
    const fetcher = vi.fn(async (url: string) => {
      const network = /networks\/([^/]+)\//.exec(url)?.[1] ?? new URL(url).searchParams.get('networks');
      const price = network === 'base' ? 5 : network === 'eth' ? 20 : 100;
      if (url.includes('/token_price/')) return Response.json({ data: { attributes: { token_prices: { [token]: String(price) } } } });
      if (url.includes('/pnl?')) return Response.json({ data: { attributes: { wallet_address: owner,
        networks: [{ network, realized_pnl_usd: String(price) }], token_stats: [{ network, address: token, decimals: 18, realized_pnl_usd: String(price) }] } } });
      const p = price / 2;
      return Response.json({ data: { attributes: { ohlcv_list: [[Date.parse('2026-12-02T00:00:00Z') / 1000, p, p, p, p, 50]] } }, meta: { base: { address: token } } });
    });
    const provider = createCoinGeckoOnchainProvider({ env: PRO, fetcher, now });
    const wallet = vi.fn(snapshot);
    const service = createPortfolioIntelligence({ wallet, provider, now, native: async () => ({ kind: 'FOUND',
      asset: { id: 'ethereum', slug: 'ethereum', usd: 3000, change24h: 2, volume24hUsd: null, marketCapUsd: null, history: null, updatedAt: '2026-12-10T11:59:00.000Z' } }) });
    const result = await service.analyze({ owner, scope: { chains }, days: 7 });
    expect(wallet).toHaveBeenCalledWith({ evm: owner, solana: null });
    if (!('analysis' in result)) throw new Error(result.code);
    const { analysis } = result;
    expect(analysis.valuation).toEqual({ complete: false, totalUsd: '3125.00', valued: 4, unvalued: 0 });
    expect(analysis.assets.map(a => [a.chain, a.priceMint, a.valueUsd, a.pnl?.realizedUsd, a.period?.estimatedChangeUsd])).toEqual([
      [base, 'native', '3000.00', undefined, null], [robinhood, token, '100.00', 100, '50.00'], [eth, token, '20.00', 20, '10.00'], [base, token, '5.00', 5, '2.50'],
    ]);
    expect(analysis.assets.reduce((sum, a) => sum + a.perMille!, 0)).toBe(1000);
    expect(portfolioList(analysis).map(a => [a.chain, a.address])).toEqual([[base, 'native'], [robinhood, token], [eth, token], [base, token]]);
    const text = portfolioAnswerText('OVERVIEW', { kind: result.kind, analysis }, 'EN');
    expect(text).toContain('2 SAME underlying shares · 1 on-chain tokens');
    expect(text).toContain('arbitrum-one balances missing');
    expect(fetcher.mock.calls.filter(([url]) => url.includes('/token_price/'))).toHaveLength(3);
    const single = await service.analyze({ owner, scope: { chains: [eth] } });
    expect(single).toMatchObject({ kind: 'OK', analysis: { chain: eth, valuation: { totalUsd: '20.00' }, pnl: { realizedUsd: 20 } } });
  });

  it('charges a metered caller before reading CoinGecko: refused, nothing is read; history refused, the moves say so', async () => {
    const now = () => Date.parse('2026-12-10T12:00:00Z');
    const fetcher = vi.fn(async (url: string) => url.includes('/token_price/')
      ? Response.json({ data: { attributes: { token_prices: { [token]: '5' } } } }) : Response.json({ data: { attributes: {} } }));
    const native = vi.fn(async () => ({ kind: 'FOUND' as const,
      asset: { id: 'ethereum', slug: 'ethereum', usd: 3000, change24h: 2, volume24hUsd: null, marketCapUsd: null, history: null, updatedAt: '2026-12-10T11:59:00.000Z' } }));
    // Ether on Base already has the verified feed's value (the Dashboard shows it), which no market budget decides.
    const wallet = async () => { const read = await snapshot(); return { ...read, holdings: read.holdings.map(h => h.native
      ? { ...h, price: { usd: '2999', source: 'CHAINLINK' as const, observedAt: read.observedAt }, valueUsd: '2999.00' } : h) }; };
    const service = createPortfolioIntelligence({ wallet, provider: createCoinGeckoOnchainProvider({ env: PRO, fetcher, now }), now, native });
    // Base, Ethereum and Robinhood Chain are read (Arbitrum One is unavailable): a price batch and wallet PnL each, and Ether's coin price once
    // (its price and 24h chart, shared by every EVM network).
    const refused = vi.fn(async () => false);
    const limited = await service.analyze({ owner, scope: { chains }, days: 7 }, { admit: refused });
    // BUILD-FLOFI-DEFI-INTELLIGENCE-001 (intentional change of this pin): a refused budget used to drop the whole analysis. The balances were read, so
    // they stay (PARTIAL), with the feed's value and the reason for every other one; nothing upstream is asked and no PnL is invented.
    if (!('analysis' in limited)) throw new Error(limited.code);
    expect(limited.kind).toBe('PARTIAL');
    expect(limited.analysis.assets.map(asset => [asset.native, asset.amount, asset.valueUsd, asset.valueSource, asset.unvalued, asset.unvaluedCode])).toEqual([
      [true, '1000000000000000000', '2999.00', 'CHAINLINK', null, null], ...['1000000000000000000', '1000000000000000000', '2000000000000000000'].map(amount =>
        [false, amount, null, null, 'PRICES_UNAVAILABLE', 'MARKET_REQUEST_LIMITED'])]);
    expect(limited.analysis).toMatchObject({ valuation: { totalUsd: '2999.00', valued: 1, unvalued: 3, complete: false }, prices: { unavailable: 'MARKET_REQUEST_LIMITED' } });
    expect(limited.analysis.networks!.find(n => n.chain === base)!.pnl).toEqual({ status: 'UNAVAILABLE', reason: 'MARKET_REQUEST_LIMITED' });
    expect(refused).toHaveBeenCalledExactlyOnceWith(8);
    expect(fetcher).not.toHaveBeenCalled();
    expect(native).not.toHaveBeenCalled();
    // The prices are admitted, the history (three tokens, at most three requests each) is not: no chart is read and each move says why.
    const admit = vi.fn(async (cost: number) => cost !== 9);
    const result = await service.analyze({ owner, scope: { chains }, days: 7 }, { admit });
    if (!('analysis' in result)) throw new Error(result.code);
    expect(admit.mock.calls).toEqual([[8], [9]]);
    expect(fetcher.mock.calls.some(([url]) => url.includes('/ohlcv/') || url.includes('/pools'))).toBe(false);
    expect(result.analysis.assets.filter(asset => !asset.native).map(asset => asset.period?.unavailable)).toEqual(['MARKET_REQUEST_LIMITED', 'MARKET_REQUEST_LIMITED',
      'MARKET_REQUEST_LIMITED']);
  });

  it('reads Ether\'s coin price once for every EVM network, and reports its own update time and staleness', async () => {
    const now = () => Date.parse('2026-12-10T12:00:00Z');
    const fetcher = vi.fn(async (url: string) => url.includes('/token_price/')
      ? Response.json({ data: { attributes: { token_prices: { [token]: '5' } } } }) : Response.json({ data: { attributes: {} } }));
    const native = vi.fn(async () => ({ kind: 'FOUND' as const, asset: { id: 'ethereum', slug: 'ethereum', usd: 3000, change24h: 2, volume24hUsd: null, marketCapUsd: null,
      history: null, updatedAt: '2026-12-10T11:30:00.000Z' } }));
    // Native ETH held on Base and on Ethereum: one coin read, its 30-minute-old update time is the prices' oldest, and they are stale. A stale price
    // values nothing (BUILD-FLOFI-DEFI-INTELLIGENCE-001, intentional change of this pin: the Dashboard already refused it, so the two totals differed).
    const wallet = async () => { const read = await snapshot(); const base = read.holdings.find(h => h.native)!;
      return { ...read, holdings: [...read.holdings, { ...base, networkId: 'ethereum' as const, network: 'ethereum', chain: eth }] }; };
    const service = createPortfolioIntelligence({ wallet, provider: createCoinGeckoOnchainProvider({ env: PRO, fetcher, now }), now, native });
    const result = await service.analyze({ owner, scope: { chains } });
    if (!('analysis' in result)) throw new Error(result.code);
    expect(native).toHaveBeenCalledTimes(1);
    expect(result.analysis.assets.filter(asset => asset.native).map(asset => [asset.chain, asset.valueUsd, asset.unvalued, asset.unvaluedCode]))
      .toEqual([[base, null, 'PRICES_UNAVAILABLE', 'PRICE_STALE'], [eth, null, 'PRICES_UNAVAILABLE', 'PRICE_STALE']]);
    expect(result.analysis.prices).toMatchObject({ retrievedAt: '2026-12-10T11:30:00.000Z', stale: true });
  });

  it('rejects a foreign EVM wallet or a missing secondary Solana account before market calls', async () => {
    const { provider: cg, fetcher } = provider(DEMO);
    const service = createPortfolioIntelligence({ wallet: snapshot, provider: cg });
    const sol = await walletReader()({ evm: null, solana: OWNER });
    for (const request of [{ owner: token, scope: { chains } }, { owner, scope: { chains: [base, sol.networks[0]!.chain], solana: OWNER } }]) {
      expect(await service.analyze(request)).toEqual({ kind: 'UNAVAILABLE', code: 'PORTFOLIO_WALLET_MISMATCH' });
    }
    expect(fetcher).not.toHaveBeenCalled();
  });
});
