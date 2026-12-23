// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-DEFI-INTELLIGENCE-001 (A02): the same wallet is worth the same everywhere. The recon found three totals for 100 USDC and 50 DAI: $150.50 on the
 * Dashboard (feed first), $149.50 in the chat's analysis (CoinGecko first) and $100.00 in Telegram and MCP (no CoinGecko at all). This runs the deployment's
 * own entry points over one closed chain and one mocked CoinGecko: only the chain clients and the HTTP answer are fakes.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SnapshotWallet } from '../domain/portfolio-snapshot';
import { BASE_USDC, CHAIN_NOW, catalogAssetOf, EVM_OTHER, EVM_WALLET, feeds, tokenAt, worldSeams, type RpcCall } from '../test-utils/portfolio-chain-fixtures';
import type { PortfolioCache, WalletPortfolioSeams } from './wallet-portfolio';

const DAI = tokenAt(0xd1), CBBTC = tokenAt(0xd2), BASE = 'eip155:8453';
const fakes = vi.hoisted(() => ({ asked: [] as string[], refuse: false, admitted: [] as number[] }));
const state: { seams: WalletPortfolioSeams; log: RpcCall[] } = { seams: {}, log: [] };
vi.mock('next/headers', () => ({ headers: async () => new Headers() }));
vi.mock('./public-request-limit', async original => ({ ...await original<object>(), publicRequestAllowed: async (_headers: unknown, _limit: unknown, _env: unknown, _deps: unknown, cost: number) => { fakes.admitted.push(cost); return !fakes.refuse; } }));
vi.mock('./wallet-portfolio', async original => {
  const actual = await original<typeof import('./wallet-portfolio')>();
  return { ...actual, cachedWalletPortfolio: () => null,
    readWalletPortfolio: (input: Parameters<typeof actual.readWalletPortfolio>[0], _env?: unknown, own: WalletPortfolioSeams = {}) => actual.readWalletPortfolio(input, {}, { ...state.seams, ...own }) };
});
vi.mock('./coingecko-onchain', async original => {
  const actual = await original<typeof import('./coingecko-onchain')>();
  // CoinGecko prices them all: $0.99 for the USDC the verified feed already values, $1.01 for the DAI and $90,000 for the cbBTC no feed serves.
  const fetcher = async (url: string) => {
    fakes.asked.push(url);
    const asked = /\/token_price\/([^?]+)/.exec(url)?.[1]?.split(',') ?? [], quotes: Record<string, string> = { '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913': '0.99', ['0x' + 'd1'.padStart(40, '0')]: '1.01', ['0x' + 'd2'.padStart(40, '0')]: '90000' };
    return Response.json({ data: { attributes: { token_prices: Object.fromEntries(asked.filter(address => quotes[address]).map(address => [address, quotes[address]])) } } });
  };
  return { ...actual, coinGeckoOnchain: actual.createCoinGeckoOnchainProvider({ env: { COINGECKO_API_KEY: 'fixture-key' }, fetcher }) };
});

/** The entry points in a process of their own (nothing read, priced or held yet). */
async function load() {
  vi.resetModules();
  const [{ walletPortfolio }, { analyzePortfolioAction }, { createPortfolioIntelligence }, { deploymentPortfolioPort }] = await Promise.all([import('../app/portfolio-action'), import('../app/portfolio-intelligence-action'),
    import('./portfolio-intelligence'), import('./portfolio-reads')]);
  return { walletPortfolio, analyzePortfolioAction, createPortfolioIntelligence, deploymentPortfolioPort };
}

const input = { evm: EVM_WALLET, solana: null }, owner = { namespace: 'eip155' as const, address: EVM_WALLET };
beforeEach(() => {
  fakes.asked.length = 0; fakes.admitted.length = 0; fakes.refuse = false; state.log = [];
  const cache: PortfolioCache = new Map();
  state.seams = { ...worldSeams({ log: state.log, cache, prices: feeds({ ETH: '3000', USDC: '1' }), catalogs: { base: [catalogAssetOf('base', 'USDC', BASE_USDC, 6, 'STABLECOIN'), catalogAssetOf('base', 'DAI', DAI, 18, 'STABLECOIN')] },
    evm: { base: { balances: { [BASE_USDC]: 100_000_000n, [DAI]: 50n * 10n ** 18n } } } }), now: () => CHAIN_NOW };
});

describe('one wallet, one total', () => {
  const totals = async ({ walletPortfolio, analyzePortfolioAction, createPortfolioIntelligence, deploymentPortfolioPort }: Awaited<ReturnType<typeof load>>) => {
    const port = deploymentPortfolioPort({}), dashboard = await walletPortfolio(input), chat = await analyzePortfolioAction({ owner: EVM_WALLET, days: 1, scope: { chains: [BASE] } });
    if (!dashboard.ok || !chat.ok) throw new Error('read failed');
    const channel = await port.balances(owner), mcp = await createPortfolioIntelligence({ wallet: () => port.balances(owner) }).analyze({ owner: EVM_WALLET, scope: { chains: [BASE] } }, { admit: async () => !fakes.refuse });
    const wallets: readonly SnapshotWallet[] = [{ ...owner, verified: false, origin: 'CONNECTED' }], snapshot = await port.snapshot!(wallets);
    if (!('analysis' in mcp) || !snapshot.ok) throw new Error('read failed');
    return { dashboard: dashboard.portfolio.pricedTotalUsd, chat: chat.value.analysis.valuation.totalUsd, channel: channel.pricedTotalUsd, mcp: mcp.analysis.valuation.totalUsd, snapshot: snapshot.snapshot.totals.walletUsd,
      sources: [dashboard.portfolio.holdings.map(holding => holding.price?.source), chat.value.analysis.assets.map(item => item.valueSource), snapshot.snapshot.rows.map(row => row.price?.source)] };
  };

  it('the Dashboard, the chat\'s analysis, the channel port, MCP\'s analysis and the snapshot agree: the feed\'s USDC, CoinGecko\'s DAI', async () => {
    expect(await totals(await load())).toEqual({ dashboard: '150.50', chat: '150.50', channel: '150.50', mcp: '150.50', snapshot: '150.50', sources: Array(3).fill(['CHAINLINK', 'COINGECKO']) });
    // The chain was read once for all five, and one held quote served them: only the chat's analysis asked CoinGecko about USDC too (its 24h change).
    expect(state.log.filter(call => call.method === 'eth_blockNumber')).toHaveLength(1);
    expect(fakes.asked.filter(url => url.includes(DAI))).toHaveLength(1);
    for (const url of fakes.asked.filter(item => !item.includes('/pnl'))) expect(url).not.toContain(EVM_WALLET);
  });

  it('they agree when the market budget refuses too: the balances stay, worth what the verified feed says', async () => {
    fakes.refuse = true;
    const surfaces = await load();
    expect(await totals(surfaces)).toMatchObject({ dashboard: '100.00', chat: '100.00', channel: '100.00', mcp: '100.00', snapshot: '100.00' });
    expect(await surfaces.analyzePortfolioAction({ owner: EVM_WALLET, days: 1, scope: { chains: [BASE] } })).toMatchObject({ ok: true, value: { kind: 'PARTIAL', analysis: { assets: [{ symbol: 'USDC', valueUsd: '100.00' },
      { symbol: 'DAI', amount: String(50n * 10n ** 18n), valueUsd: null, unvalued: 'PRICES_UNAVAILABLE', unvaluedCode: 'MARKET_REQUEST_LIMITED' }] } } });
    expect(fakes.asked).toEqual([]);
  });

  it('one caller\'s refused budget never sets another surface\'s total, even when a held quote valued part of the wallet for it', async () => {
    const { deploymentPortfolioPort } = await load(), port = (admit: () => Promise<boolean>) => deploymentPortfolioPort({}, { admit });
    const world = (balances: Readonly<Record<string, bigint>>) => ({ ...worldSeams({ log: state.log, cache: new Map(), catalogs: { base: [catalogAssetOf('base', 'DAI', DAI, 18), catalogAssetOf('base', 'cbBTC', CBBTC, 8)] }, evm: { base: { balances } } }), now: () => CHAIN_NOW });
    // Somebody else's wallet put DAI's price among the held quotes.
    state.seams = world({ [DAI]: 10n ** 18n });
    expect((await port(async () => true).balances({ namespace: 'eip155', address: EVM_OTHER })).pricedTotalUsd).toBe('1.01');
    state.seams = world({ [DAI]: 10n ** 18n, [CBBTC]: 10n ** 8n });
    const refused = await port(async () => false).balances(owner), admit = vi.fn(async () => true);
    expect([refused.pricedTotalUsd, refused.unpricedCount]).toEqual(['1.01', 1]);
    // The same read of the wallet, a caller with a budget: it asks for itself, also when it arrives while the refused one is still being valued.
    state.seams = world({ [DAI]: 10n ** 18n, [CBBTC]: 10n ** 8n });
    const [first, second] = await Promise.all([port(async () => false).balances(owner), port(admit).balances(owner)]);
    expect([first.pricedTotalUsd, second.pricedTotalUsd]).toEqual(['1.01', '90001.01']);
    expect(admit).toHaveBeenCalledExactlyOnceWith(1);
    // A whole valuation is shared: the refused caller now gets it too, and nothing is asked again.
    const asked = fakes.asked.length;
    expect((await port(async () => false).balances(owner)).pricedTotalUsd).toBe('90001.01');
    expect(fakes.asked).toHaveLength(asked);
    expect(state.log.filter(call => call.method === 'eth_blockNumber')).toHaveLength(3);
  });

  it('charges the deployment\'s market budget for what a channel prices, unless the surface brings its own', async () => {
    await (await load()).deploymentPortfolioPort({}).balances(owner);
    expect(fakes.admitted).toEqual([1]);
    const admit = vi.fn(async () => false);
    state.seams = { ...state.seams, cache: new Map() };
    expect((await (await load()).deploymentPortfolioPort({}, { admit }).balances(owner)).pricedTotalUsd).toBe('100.00');
    expect(admit).toHaveBeenCalledExactlyOnceWith(1);
    expect(fakes.admitted).toEqual([1]);
  });
});
