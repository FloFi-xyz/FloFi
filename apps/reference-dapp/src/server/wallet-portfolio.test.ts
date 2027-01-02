// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it, vi } from 'vitest';
import { AAVE_V3_MARKETS, BASE_BASE_ASSETS, NORA_BRS, UNISWAP_V3_BASE, toChecksumAddress, type AssetCatalog, type CanonicalAsset } from '@defi-workflow-engine/action-registry';
import { base58Decode, base58Encode, type SolanaRpc } from '@defi-workflow-engine/reference-compiler';
import type { PriceFeedAsset, PriceSource } from '../automations/price-source.ts';
import { clockAccount, interestBearing, metadataPointer, scaledUiAmount, token2022Mint } from '../test-utils/token-2022-fixtures.ts';
import type { SolanaAssetCatalog } from '../domain/solana-asset-catalog.ts';
import type { PortfolioNetworkId } from '../domain/wallet-portfolio.ts';
import type { Rpc } from './public-testnet-service.ts';
import { CATALOG_NETWORKS, type CatalogNetworkId } from './catalog-networks.ts';
import { CANONICAL_STABLECOINS, decodeAggregate3, encodeAggregate3, ETHEREUM_USDT, MULTICALL3, PORTFOLIO_CHUNK, PORTFOLIO_MAX_TOKENS, portfolioAccounts, portfolioGate, readWalletPortfolio,
  type PortfolioCache, type PortfolioMode, type WalletPortfolioSeams } from './wallet-portfolio.ts';
import { whereAvalanche, AVALANCHE_REGISTERED } from '@defi-workflow-engine/workflow-contracts';

// Everything here is a closed, in-process fake: no test reaches a public RPC, token list or price feed.
const OWNER = '0x' + 'ab'.repeat(20), NOW = new Date('2026-11-02T12:00:00.000Z');
const SOL_OWNER = base58Encode(new Uint8Array(32).fill(7)), USDC_MINT = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const WSOL_MINT = 'So11111111111111111111111111111111111111112', UNLISTED_MINT = base58Encode(new Uint8Array(32).fill(9));
const TOKEN_PROGRAM = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA', TOKEN_2022 = 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb';
const MAINNET_GENESIS = '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d';
const address = (n: number) => '0x' + n.toString(16).padStart(40, '0');
const WETH = UNISWAP_V3_BASE.weth.toLowerCase(), USDC = address(0xc1), DAI = address(0xd1), FAKE_WETH = address(0xf1);

function asset(network: CatalogNetworkId, symbol: string, token: string | null, decimals: number, assetClass: CanonicalAsset['assetClass'] = 'TOKEN'): CanonicalAsset {
  const { chain, chainId, name } = CATALOG_NETWORKS[network];
  return { id: token ? `${chain}/erc20:${token}` : `${chain}/slip44:60`, chain, chainId, network: name, kind: token ? 'ERC20' : 'NATIVE',
    assetClass: token ? assetClass : 'NATIVE', symbol, name: `${symbol} token`, address: token, decimals, logoUrl: null,
    source: { provider: 'test', url: 'test', officialId: null }, stock: null };
}
function catalog(network: CatalogNetworkId, tokens: readonly CanonicalAsset[]): AssetCatalog {
  const { chain, chainId, name } = CATALOG_NETWORKS[network];
  return { format: 'flofi.asset-catalog.v1', chain, chainId, network: name, assets: [asset(network, 'ETH', null, 18), ...tokens], featured: [], provenance: [] };
}
const defaultTokens = (network: CatalogNetworkId) => [asset(network, 'WETH', WETH, 18, 'WRAPPED_NATIVE'), asset(network, 'USDC', USDC, 6, 'STABLECOIN'),
  asset(network, 'DAI', DAI, 18, 'STABLECOIN')];

/** An independent ABI reader of the request (so the module's encoder is checked, not reused). */
function readAggregate3Request(data: string): { target: string; callData: string }[] {
  expect(data.slice(0, 10)).toBe('0x82ad56cb');
  const body = data.slice(10), at = (byte: number) => Number(BigInt('0x' + body.slice(byte * 2, byte * 2 + 64)));
  const array = at(0), count = at(array), base = array + 32;
  return Array.from({ length: count }, (_, i) => {
    const tuple = base + at(base + i * 32), bytes = tuple + at(tuple + 64), length = at(bytes);
    expect(at(tuple + 32)).toBe(1); // allowFailure
    return { target: '0x' + body.slice(tuple * 2 + 24, tuple * 2 + 64), callData: '0x' + body.slice((bytes + 32) * 2, (bytes + 32) * 2 + length * 2) };
  });
}
const word = (value: bigint) => value.toString(16).padStart(64, '0');
function aggregate3Response(results: readonly ({ ok: boolean; data: string })[]): string {
  const tuples = results.map(r => { const bytes = r.data.slice(2); return word(r.ok ? 1n : 0n) + word(0x40n) + word(BigInt(bytes.length / 2)) + bytes.padEnd(Math.ceil(bytes.length / 64) * 64, '0'); });
  let offset = tuples.length * 32;
  const offsets = tuples.map(t => { const o = offset; offset += t.length / 2; return word(BigInt(o)); });
  return '0x' + word(0x20n) + word(BigInt(results.length)) + offsets.join('') + tuples.join('');
}

type EvmChain = { chainId: number; native: bigint; balances: Record<string, bigint | 'revert'>; multicall?: boolean; failOn?: string; never?: boolean };
function evmRpc(chain: EvmChain, log: { method: string; params: readonly unknown[] }[] = []): Rpc {
  return async (method, params) => {
    log.push({ method, params });
    if (chain.never) return new Promise(() => undefined);
    if (method === chain.failOn) throw new Error('PUBLIC_RPC_UNAVAILABLE');
    if (method === 'eth_chainId') return '0x' + chain.chainId.toString(16);
    if (method === 'eth_blockNumber') return '0x1234';
    if (method === 'eth_getCode') { expect(params).toEqual([MULTICALL3, '0x1234']); return chain.multicall === false ? '0x' : '0x6080604052'; }
    if (method === 'eth_getBalance') { expect(params).toEqual([OWNER, '0x1234']); return '0x' + chain.native.toString(16); }
    if (method === 'eth_call') {
      const [call, block] = params as [{ to: string; data: string }, string];
      expect(call.to).toBe(MULTICALL3); expect(block).toBe('0x1234');
      return aggregate3Response(readAggregate3Request(call.data).map(({ target, callData }) => {
        if (callData === '0x4d2301cc' + OWNER.slice(2).padStart(64, '0')) { expect(target).toBe(MULTICALL3); return { ok: true, data: '0x' + word(chain.native) }; }
        expect(callData).toBe('0x70a08231' + OWNER.slice(2).padStart(64, '0'));
        const balance = chain.balances[target];
        return balance === 'revert' ? { ok: false, data: '0x' } : { ok: true, data: '0x' + word(balance ?? 0n) };
      }));
    }
    throw new Error('PUBLIC_RPC_METHOD_DENIED');
  };
}
function prices(values: Partial<Record<PriceFeedAsset, string>>, id: 'fixture' | 'chainlink' = 'fixture',
  assets: readonly PriceFeedAsset[] = ['ETH', 'BTC', 'SOL', 'USDC', 'USDT']): PriceSource & { observed: string[] } {
  const observed: string[] = [];
  return { id, maxAgeMs: 60_000, assets, observed, observe: async asset => {
    observed.push(asset);
    const priceUsd = values[asset];
    return priceUsd ? { ok: true, observation: { asset, priceUsd, observedAt: '2026-11-02T11:59:00.000Z', receivedAt: NOW.toISOString(),
      source: id === 'fixture' ? 'FIXTURE' : 'CHAINLINK', evidence: id === 'fixture' ? 'MOCKED' : 'PUBLIC_READ_ONLY', provenance: {} } } : { ok: false, code: 'PRICE_STALE' };
  } };
}
function seams(options: { modes?: Partial<Record<PortfolioNetworkId, PortfolioMode>>; chains?: Partial<Record<CatalogNetworkId, EvmChain>>;
  catalogs?: Partial<Record<CatalogNetworkId, AssetCatalog | Error>>; solana?: SolanaRpc; solanaCatalog?: SolanaAssetCatalog | Error;
  prices?: PriceSource | null; log?: { method: string; params: readonly unknown[] }[]; budgetMs?: number; cache?: PortfolioCache; gates?: boolean }): WalletPortfolioSeams {
  return { ...options.gates ? {} : { mode: async (id: PortfolioNetworkId) => options.modes?.[id] ?? 'off' }, now: () => NOW, prices: options.prices ?? null, budgetMs: options.budgetMs ?? 5_000, cache: options.cache ?? null,
    evmRpc: id => evmRpc(options.chains?.[id] ?? { chainId: CATALOG_NETWORKS[id].chainId, native: 0n, balances: {} }, options.log),
    evmCatalog: async id => { const value = options.catalogs?.[id] ?? catalog(id, defaultTokens(id)); if (value instanceof Error) throw value; return value; },
    solanaRpc: () => options.solana ?? (async () => { throw new Error('SOLANA_RPC_UNAVAILABLE'); }),
    solanaCatalog: async () => { const value = options.solanaCatalog ?? solanaCatalog(); if (value instanceof Error) throw value; return value; } };
}
const base = (balances: EvmChain['balances'], native = 0n, extra: Partial<EvmChain> = {}): EvmChain => ({ chainId: 8453, native, balances, ...extra });

describe('wallet portfolio: EVM reads through one Multicall3 aggregate', () => {
  it('keeps registered Aave receipt and debt tokens out of liquid holdings by chain and address', async () => {
    const reserve = AAVE_V3_MARKETS.find(market => market.chain === 'eip155:8453')!.primary;
    const receipt = asset('base', 'aUSDC', reserve.aToken, 6), debt = asset('base', 'debtUSDC', reserve.variableDebtToken, 6);
    const ordinary = asset('base', 'aUSDC', DAI, 18);
    const portfolio = await readWalletPortfolio({ evm: OWNER, solana: null }, {}, seams({
      modes: { base: 'live' }, catalogs: { base: catalog('base', [receipt, debt, ordinary]) },
      chains: { base: base({ [receipt.address!]: 2_000_000n, [debt.address!]: 500_000n, [DAI]: 3n }) },
    }));
    expect(portfolio.holdings.map(holding => holding.address)).toEqual([DAI]);
  });
  it('reads native and listed balances at one block, omits zero balances and values only ETH/WETH at the verified price', async () => {
    const log: { method: string; params: readonly unknown[] }[] = [];
    const portfolio = await readWalletPortfolio({ evm: OWNER.toUpperCase().replace('0X', '0x'), solana: null }, {}, seams({ modes: { base: 'live' }, log,
      chains: { base: base({ [WETH]: 5n * 10n ** 17n, [USDC]: 100_000_000n, [DAI]: 0n }, 15n * 10n ** 17n) }, prices: prices({ ETH: '3000.5' }, 'chainlink') }));
    expect(portfolio.accounts).toEqual([{ ecosystem: 'evm', address: OWNER }]);
    expect(log.map(entry => entry.method)).toEqual(['eth_chainId', 'eth_blockNumber', 'eth_getCode', 'eth_call']);
    const baseNetwork = portfolio.networks.find(network => network.id === 'base')!;
    expect(baseNetwork).toMatchObject({ status: 'READ', provenance: 'PUBLIC_MAINNET', block: '4660', tokens: 'ALL', uncheckedTokens: 0, code: null, chainId: 8453 });
    expect(portfolio.networks.filter(network => network.id !== 'base').map(network => [network.id, network.status]))
      .toEqual([['ethereum', 'NOT_ENABLED'], ['arbitrum-one', 'NOT_ENABLED'], ['robinhood', 'NOT_ENABLED'], ...whereAvalanche(['avalanche', 'NOT_ENABLED'])]);
    expect(portfolio.holdings.map(h => [h.symbol, h.units, h.valueUsd])).toEqual([['ETH', '1500000000000000000', '4500.75'],
      ['WETH', '500000000000000000', '1500.25'], ['USDC', '100000000', null]]);
    expect(portfolio.holdings.find(h => h.symbol === 'USDC')!.price).toBeNull();
    expect(portfolio.holdings[0]!.price).toEqual({ usd: '3000.5', source: 'CHAINLINK', observedAt: '2026-11-02T11:59:00.000Z' });
    expect(portfolio).toMatchObject({ pricedTotalUsd: '6001.00', unpricedCount: 1, unlisted: 0, priceSource: 'CHAINLINK', mocked: false });
    expect(log.every(entry => ['eth_chainId', 'eth_blockNumber', 'eth_getCode', 'eth_call', 'eth_getBalance'].includes(entry.method))).toBe(true);
  });
  it('shows a Stock Token in underlying shares (its official ERC-8056 multiplier), never priced', async () => {
    const STOCK = address(0xa1);
    const stock = { ...asset('base', 'AAPL', STOCK, 18), stock: { multiplierWad: '2000000000000000000' } as unknown as CanonicalAsset['stock'] };
    const portfolio = await readWalletPortfolio({ evm: OWNER, solana: null }, {}, seams({ modes: { base: 'live' }, catalogs: { base: catalog('base', [stock]) },
      chains: { base: base({ [STOCK]: 3n * 10n ** 18n }) }, prices: prices({ ETH: '3000' }) }));
    // The raw token balance stays canonical; the shown balance is the underlying shares.
    expect(portfolio.holdings.map(h => [h.symbol, h.units, h.displayUnits, h.displayBasis, h.price])).toEqual([['AAPL', '3000000000000000000', '6000000000000000000', 'STOCK_MULTIPLIER', null]]);
  });
  it('counts each listed contract once and verifies the wrapped native contract even if the asset class is wrong', async () => {
    const tokens = [asset('base', 'WETH', FAKE_WETH, 18, 'WRAPPED_NATIVE'), ...Array.from({ length: 2 }, () => asset('base', 'WETH', WETH, 18, 'WRAPPED_NATIVE'))];
    const read = await readWalletPortfolio({ evm: OWNER, solana: null }, {}, seams({ modes: { base: 'live' }, catalogs: { base: catalog('base', tokens) },
      chains: { base: base({ [WETH]: 10n ** 18n, [FAKE_WETH]: 10n ** 18n }) }, prices: prices({ ETH: '3000' }) }));
    expect(read.holdings).toHaveLength(2);
    expect(read.pricedTotalUsd).toBe('3000.00');
    expect(read.holdings.find(h => h.address === FAKE_WETH)?.valueUsd).toBeNull();
  });
  it('never prices a non-canonical stablecoin, or a token that only shares the WETH symbol, and shows no total without a price source', async () => {
    const tokens = [asset('base', 'USDC', USDC, 6, 'STABLECOIN'), asset('base', 'WETH', FAKE_WETH, 18, 'TOKEN')];
    const priced = await readWalletPortfolio({ evm: OWNER, solana: null }, {}, seams({ modes: { base: 'live' }, catalogs: { base: catalog('base', tokens) },
      chains: { base: base({ [USDC]: 5_000_000n, [FAKE_WETH]: 10n ** 18n }) }, prices: prices({ ETH: '3000', USDC: '1.0001' }) }));
    expect(priced.holdings.map(h => [h.symbol, h.valueUsd, h.price])).toEqual([['USDC', null, null], ['WETH', null, null]]);
    expect(priced).toMatchObject({ pricedTotalUsd: null, unpricedCount: 2, priceSource: 'FIXTURE', mocked: false });
    const none = await readWalletPortfolio({ evm: OWNER, solana: null }, {}, seams({ modes: { base: 'live' }, chains: { base: base({ [WETH]: 10n ** 18n }, 10n ** 18n) } }));
    expect(none).toMatchObject({ pricedTotalUsd: null, priceSource: null, unpricedCount: 2, mocked: false });
    expect(none.holdings.every(h => h.price === null && h.valueUsd === null)).toBe(true);
  });
  it('keeps verified values when a different price feed times out', async () => {
    const coin = '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913';
    const source = prices({ USDC: '1' });
    const read = await readWalletPortfolio({ evm: OWNER, solana: null }, {}, seams({ modes: { base: 'live' }, budgetMs: 40,
      catalogs: { base: catalog('base', [asset('base', 'USDC', coin, 6, 'STABLECOIN')]) },
      chains: { base: base({ [coin]: 4_000_000n }, 10n ** 18n) },
      prices: { ...source, observe: (asset, now) => asset === 'ETH' ? new Promise<never>(() => {}) : source.observe(asset, now) } }));
    expect(read).toMatchObject({ pricedTotalUsd: '4.00', unpricedCount: 1 });
    expect(source.observed).toEqual(['USDC']);
  });
  it('values canonical USDC and USDT only from their own verified feeds, observed only when such a holding exists', async () => {
    const BASE_USDC = '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913', ETH_USDC = '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48', BRIDGED_USDT = address(0xb7);
    const source = prices({ ETH: '3000', USDC: '0.99985', USDT: '1.0002' }, 'chainlink');
    const portfolio = await readWalletPortfolio({ evm: OWNER, solana: null }, {}, seams({ modes: { base: 'live', ethereum: 'live' }, prices: source,
      catalogs: { base: catalog('base', [asset('base', 'USDC', BASE_USDC, 6, 'STABLECOIN'), asset('base', 'USDT', BRIDGED_USDT, 6, 'STABLECOIN')]),
        // A token at the canonical USDC address but with other decimals is not the issuer's token: never valued.
        ethereum: catalog('ethereum', [asset('ethereum', 'USDT', ETHEREUM_USDT, 6, 'STABLECOIN'), asset('ethereum', 'USDC', ETH_USDC, 18, 'STABLECOIN')]) },
      chains: { base: base({ [BASE_USDC]: 100_000_000n, [BRIDGED_USDT]: 50_000_000n }),
        ethereum: { chainId: 1, native: 0n, balances: { [ETHEREUM_USDT]: 2_000_000n, [ETH_USDC]: 10n ** 18n } } } }));
    const valued = Object.fromEntries(portfolio.holdings.map(h => [`${h.network}:${h.symbol}`, [h.valueUsd, h.price?.usd ?? null]]));
    expect(valued).toEqual({ 'Base:USDC': ['99.99', '0.99985'], 'Ethereum:USDT': ['2.00', '1.0002'], 'Base:USDT': [null, null], 'Ethereum:USDC': [null, null] });
    expect(portfolio).toMatchObject({ pricedTotalUsd: '101.99', unpricedCount: 2 });
    expect([...source.observed].sort()).toEqual(['ETH', 'USDC', 'USDT']);
    // No canonical stablecoin holding: its feed is never observed. A deployment without the feed leaves the stablecoin unpriced.
    const quiet = prices({ ETH: '3000', USDC: '1' }, 'chainlink');
    await readWalletPortfolio({ evm: OWNER, solana: null }, {}, seams({ modes: { base: 'live' }, prices: quiet, chains: { base: base({ [WETH]: 1n }, 1n) } }));
    expect(quiet.observed).toEqual(['ETH']);
    const ethOnly = prices({ ETH: '3000' }, 'chainlink', ['ETH', 'SOL']);
    const noFeed = await readWalletPortfolio({ evm: OWNER, solana: null }, {}, seams({ modes: { base: 'live' }, prices: ethOnly,
      catalogs: { base: catalog('base', [asset('base', 'USDC', BASE_USDC, 6, 'STABLECOIN')]) }, chains: { base: base({ [BASE_USDC]: 100_000_000n }) } }));
    expect(noFeed.holdings.map(h => [h.symbol, h.valueUsd, h.price])).toEqual([['USDC', null, null]]);
    expect(ethOnly.observed).toEqual(['ETH']);
  });
  it('knows exactly the issuer-canonical stablecoin contracts and mints', () => {
    expect(toChecksumAddress(ETHEREUM_USDT)).toBe('0xdAC17F958D2ee523a2206206994597C13D831ec7');
    expect([...CANONICAL_STABLECOINS].map(([key, value]) => `${key}=${value.asset}/${value.decimals}`).sort()).toEqual([
      'eip155:1:0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48=USDC/6', 'eip155:1:0xdac17f958d2ee523a2206206994597c13d831ec7=USDT/6',
      'eip155:42161:0xaf88d065e77c8cc2239327c5edb3a432268e5831=USDC/6', 'eip155:8453:0x833589fcd6edb6e08f4c7c32d4f71b54bda02913=USDC/6',
      `solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp:${USDC_MINT}=USDC/6`, 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp:Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB=USDT/6', ...whereAvalanche('eip155:43114:0xb97ef9ef8734c71904d8002f8b6bc66dd9c48a6e=USDC/6')].sort());
  });
  it('labels a fixture price and a loopback harness balance as MOCKED test data', async () => {
    const fixture = await readWalletPortfolio({ evm: OWNER, solana: null }, {}, seams({ modes: { base: 'live' }, chains: { base: base({}, 10n ** 18n) }, prices: prices({ ETH: '2000' }) }));
    expect(fixture).toMatchObject({ priceSource: 'FIXTURE', mocked: true, pricedTotalUsd: '2000.00' });
    expect(fixture.holdings[0]!.price!.source).toBe('FIXTURE');
    const harness = await readWalletPortfolio({ evm: OWNER, solana: null }, {}, seams({ modes: { base: 'harness' }, chains: { base: base({}, 10n ** 18n) } }));
    expect(harness.networks.find(n => n.id === 'base')!.provenance).toBe('MOCKED');
    expect(harness.holdings[0]!.provenance).toBe('MOCKED');
    expect(harness.mocked).toBe(true);
  });
  it('isolates each network: one failure is UNAVAILABLE, the others are still read', async () => {
    const portfolio = await readWalletPortfolio({ evm: OWNER, solana: null }, {}, seams({ modes: { base: 'live', 'arbitrum-one': 'live', ethereum: 'live' },
      chains: { base: base({}, 1n, { failOn: 'eth_blockNumber' }), 'arbitrum-one': { chainId: 42161, native: 2n * 10n ** 18n, balances: {} },
        ethereum: { chainId: 8453, native: 1n, balances: {} } } }));
    const status = Object.fromEntries(portfolio.networks.map(n => [n.id, [n.status, n.code]]));
    expect(status).toEqual({ base: ['UNAVAILABLE', 'PUBLIC_RPC_UNAVAILABLE'], 'arbitrum-one': ['READ', null], ethereum: ['UNAVAILABLE', 'WRONG_PROVIDER_CHAIN'],
      robinhood: ['NOT_ENABLED', 'NETWORK_NOT_ENABLED'], ...AVALANCHE_REGISTERED ? { avalanche: ['NOT_ENABLED', 'NETWORK_NOT_ENABLED'] } : {} });
    expect(portfolio.holdings.map(h => [h.network, h.symbol, h.units])).toEqual([['Arbitrum One', 'ETH', '2000000000000000000']]);
  });
  it('reads the native balance alone where Multicall3 is absent or the catalog is unavailable, and says so', async () => {
    const log: { method: string; params: readonly unknown[] }[] = [];
    const portfolio = await readWalletPortfolio({ evm: OWNER, solana: null }, {}, seams({ modes: { base: 'live', robinhood: 'live' }, log,
      chains: { base: base({ [WETH]: 10n ** 18n }, 3n, { multicall: false }), robinhood: { chainId: 4663, native: 4n, balances: {} } },
      catalogs: { robinhood: new Error('STOCK_REGISTRY_UNAVAILABLE') } }));
    expect(portfolio.networks.find(n => n.id === 'base')).toMatchObject({ status: 'READ', tokens: 'NATIVE_ONLY', uncheckedTokens: 3, code: 'MULTICALL_UNAVAILABLE' });
    expect(portfolio.networks.find(n => n.id === 'robinhood')).toMatchObject({ status: 'READ', tokens: 'NATIVE_ONLY', code: 'STOCK_REGISTRY_UNAVAILABLE' });
    expect(portfolio.holdings.map(h => [h.network, h.symbol, h.units])).toEqual([['Base', 'ETH', '3'], ['Robinhood Chain', 'ETH', '4']]);
    expect(log.filter(entry => entry.method === 'eth_getBalance')).toHaveLength(1);
  });
  it('reports a token whose balance call failed as unchecked, never as zero', async () => {
    const portfolio = await readWalletPortfolio({ evm: OWNER, solana: null }, {}, seams({ modes: { base: 'live' }, chains: { base: base({ [WETH]: 'revert', [USDC]: 7n }) } }));
    expect(portfolio.networks[1]).toMatchObject({ id: 'base', tokens: 'PARTIAL', uncheckedTokens: 1, code: 'PORTFOLIO_TOKEN_UNCHECKED' });
    expect(portfolio.holdings.map(h => h.symbol)).toEqual(['USDC']);
  });
  it('chunks large catalogs and caps the tokens checked per network, counting the rest as unchecked', async () => {
    const many = Array.from({ length: PORTFOLIO_MAX_TOKENS + 5 }, (_, i) => asset('base', `T${i}`, address(0x1000 + i), 18));
    const log: { method: string; params: readonly unknown[] }[] = [];
    const portfolio = await readWalletPortfolio({ evm: OWNER, solana: null }, {}, seams({ modes: { base: 'live' }, log, catalogs: { base: catalog('base', many) },
      chains: { base: base({ [address(0x1000 + 130)]: 9n }) } }));
    expect(log.filter(entry => entry.method === 'eth_call')).toHaveLength(Math.ceil(PORTFOLIO_MAX_TOKENS / PORTFOLIO_CHUNK));
    expect(portfolio.networks[1]).toMatchObject({ tokens: 'PARTIAL', uncheckedTokens: 5, code: 'PORTFOLIO_TOKEN_LIMIT' });
    expect(portfolio.holdings.map(h => [h.symbol, h.units])).toEqual([['T130', '9']]);
  });
  it('bounds the read: a network that does not answer within the budget is UNAVAILABLE', async () => {
    const portfolio = await readWalletPortfolio({ evm: OWNER, solana: null }, {}, { ...seams({ modes: { base: 'live' }, chains: { base: base({}, 1n, { never: true }) }, budgetMs: 30 }),
      now: () => new Date() });
    expect(portfolio.networks[1]).toMatchObject({ id: 'base', status: 'UNAVAILABLE', code: 'PORTFOLIO_READ_TIMEOUT' });
    expect(portfolio.holdings).toEqual([]);
  });
  it('round-trips the aggregate3 ABI and rejects malformed or out-of-bounds responses', () => {
    const calls = [{ target: MULTICALL3, data: '0x4d2301cc' + '0'.repeat(64) }, { target: WETH, data: '0x70a08231' + '1'.repeat(64) }];
    expect(readAggregate3Request(encodeAggregate3(calls))).toEqual(calls.map(c => ({ target: c.target, callData: c.data })));
    const response = aggregate3Response([{ ok: true, data: '0x' + word(5n) }, { ok: false, data: '0x08c379a0' }]);
    expect(decodeAggregate3(response, 2)).toEqual([{ success: true, data: '0x' + word(5n) }, { success: false, data: '0x08c379a0' }]);
    expect(() => decodeAggregate3(response, 3)).toThrow('PORTFOLIO_MULTICALL_INVALID');
    expect(() => decodeAggregate3(response.slice(0, -64), 2)).toThrow('PORTFOLIO_MULTICALL_INVALID');
    expect(() => decodeAggregate3('0x' + word(0x20n) + word(2n) + word(0xffffn) + word(0n), 2)).toThrow('PORTFOLIO_MULTICALL_INVALID');
    expect(() => decodeAggregate3('nope', 0)).toThrow('PORTFOLIO_MULTICALL_INVALID');
  });
});

// ── Solana ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
function tokenAccount(mint: string, owner: string, amount: bigint, state = 1): string {
  const data = new Uint8Array(165);
  data.set(base58Decode(mint), 0); data.set(base58Decode(owner), 32);
  new DataView(data.buffer).setBigUint64(64, amount, true); data[108] = state;
  return Buffer.from(data).toString('base64');
}
const rpcAccount = (program: string, data: string, lamports = 2_039_280) => ({ pubkey: base58Encode(new Uint8Array(32).fill(3)),
  account: { data: [data, 'base64'], executable: false, lamports, owner: program, rentEpoch: 0, space: 165 } });
function solanaCatalog(): SolanaAssetCatalog {
  return { assets: [{ symbol: 'SOL', name: 'Solana', mint: WSOL_MINT, decimals: 9, native: true, logoUrl: null },
    { symbol: 'USDC', name: 'USD Coin', mint: USDC_MINT, decimals: 6, native: false, logoUrl: null }], fetchedAt: NOW.toISOString(), source: 'test', contentSha256: '', excludedRecords: 0 };
}
/** A Token-2022 account (165 bytes, account type 2, then TLV extensions; ImmutableOwner by default, as associated accounts carry). */
function token2022Account(mint: string, owner: string, amount: bigint, extensions: readonly { type: number; value: Uint8Array }[] = [{ type: 7, value: new Uint8Array(0) }]): string {
  const data = new Uint8Array(166 + extensions.reduce((size, extension) => size + 4 + extension.value.length, 0)), view = new DataView(data.buffer);
  data.set(Buffer.from(tokenAccount(mint, owner, amount), 'base64'), 0); data[165] = 2;
  let at = 166;
  for (const { type, value } of extensions) { view.setUint16(at, type, true); view.setUint16(at + 2, value.length, true); data.set(value, at + 4); at += 4 + value.length; }
  return Buffer.from(data).toString('base64');
}
const CLOCK = 'SysvarC1ock11111111111111111111111111111111', CLUSTER_NOW = 1_793_620_000n;
const wire = (account: { lamports: bigint; owner: string; data: Uint8Array }) => ({ data: [Buffer.from(account.data).toString('base64'), 'base64'], executable: false,
  lamports: Number(account.lamports), owner: account.owner, rentEpoch: 0 });
type MintFixture = { readonly data: Uint8Array; readonly owner?: string };
function solanaRpc(options: { genesis?: string; lamports?: number; classic?: unknown[]; token2022?: unknown[] | Error; calls?: string[];
  mints?: Record<string, MintFixture>; clockOwner?: string; mintReads?: string[][]; mintError?: Error }): SolanaRpc {
  return async (method, params) => {
    options.calls?.push(method);
    if (method === 'getGenesisHash') return options.genesis ?? MAINNET_GENESIS;
    if (method === 'getMultipleAccounts' && (params[0] as string[]).includes(CLOCK)) {
      const keys = params[0] as string[];
      options.mintReads?.push(keys);
      if (options.mintError) throw options.mintError;
      return { context: { slot: 400_000_002 }, value: keys.map(key => key === CLOCK ? wire(clockAccount(CLUSTER_NOW, options.clockOwner))
        : options.mints?.[key] ? wire({ lamports: 2_000_000n, owner: options.mints[key]!.owner ?? TOKEN_2022, data: options.mints[key]!.data }) : null) };
    }
    if (method === 'getMultipleAccounts') {
      expect(params[0]).toEqual([SOL_OWNER]);
      return { context: { slot: 400_000_001 }, value: [options.lamports === undefined ? null : { data: ['', 'base64'], executable: false, lamports: options.lamports, owner: '11111111111111111111111111111111', rentEpoch: 0 }] };
    }
    if (method === 'getTokenAccountsByOwner') {
      const program = (params[1] as { programId: string }).programId;
      expect(params[0]).toBe(SOL_OWNER);
      const list = program === TOKEN_PROGRAM ? options.classic ?? [] : options.token2022 ?? [];
      if (list instanceof Error) throw list;
      return { context: { slot: 400_000_001 }, value: list };
    }
    throw new Error('SOLANA_RPC_METHOD_DENIED');
  };
}

describe('wallet portfolio: Solana reads the owner and its token accounts', () => {
  it('shows SOL, verified mints and wrapped SOL, counts unlisted mints, omits zero balances and prices SOL/WSOL only', async () => {
    const calls: string[] = [];
    const rpc = solanaRpc({ calls, lamports: 2_000_000_000, classic: [
      rpcAccount(TOKEN_PROGRAM, tokenAccount(USDC_MINT, SOL_OWNER, 30_000_000n)), rpcAccount(TOKEN_PROGRAM, tokenAccount(USDC_MINT, SOL_OWNER, 20_000_000n)),
      rpcAccount(TOKEN_PROGRAM, tokenAccount(WSOL_MINT, SOL_OWNER, 1_000_000_000n)), rpcAccount(TOKEN_PROGRAM, tokenAccount(UNLISTED_MINT, SOL_OWNER, 5n)),
      rpcAccount(TOKEN_PROGRAM, tokenAccount(base58Encode(new Uint8Array(32).fill(11)), SOL_OWNER, 0n))] });
    const portfolio = await readWalletPortfolio({ evm: null, solana: SOL_OWNER }, {}, seams({ modes: { solana: 'live' }, solana: rpc, prices: prices({ SOL: '150' }, 'chainlink') }));
    expect(calls).toEqual(['getGenesisHash', 'getMultipleAccounts', 'getTokenAccountsByOwner', 'getTokenAccountsByOwner']);
    expect(portfolio.networks).toEqual([{ id: 'solana', name: 'Solana', chain: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp', chainId: null, ecosystem: 'solana', status: 'READ',
      provenance: 'PUBLIC_MAINNET', observedAt: NOW.toISOString(), block: null, slot: 400_000_001, tokens: 'ALL', uncheckedTokens: 0, code: null }]);
    expect(portfolio.holdings.map(h => [h.symbol, h.address, h.units, h.valueUsd])).toEqual([['SOL', null, '2000000000', '300.00'],
      ['USDC', USDC_MINT, '50000000', null], ['WSOL', WSOL_MINT, '1000000000', '150.00']]);
    expect(portfolio).toMatchObject({ unlisted: 1, pricedTotalUsd: '450.00', unpricedCount: 1, priceSource: 'CHAINLINK', mocked: false });
  });
  it('marks what sits in an account its issuer froze: still the person\'s balance, shown and valued, and not movable', async () => {
    const rpc = solanaRpc({ lamports: 0, classic: [rpcAccount(TOKEN_PROGRAM, tokenAccount(USDC_MINT, SOL_OWNER, 30_000_000n, 2)), rpcAccount(TOKEN_PROGRAM, tokenAccount(USDC_MINT, SOL_OWNER, 20_000_000n)), rpcAccount(TOKEN_PROGRAM, tokenAccount(WSOL_MINT, SOL_OWNER, 5n))] });
    const portfolio = await readWalletPortfolio({ evm: null, solana: SOL_OWNER }, {}, seams({ modes: { solana: 'live' }, solana: rpc }));
    expect(portfolio.holdings.map(h => [h.symbol, h.units, h.displayUnits, h.frozenUnits, 'frozenUnits' in h])).toEqual([['USDC', '50000000', '50000000', '30000000', true], ['WSOL', '5', '5', undefined, false]]);
  });
  // BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: a Jupiter Lend Earn share (jlToken) is an Earn deposit, shown only in the DeFi positions scan.
  it('keeps Jupiter Lend Earn share tokens (jlTokens) out of liquid holdings — even when the verified list names them — and never counts them as unlisted', async () => {
    const JL_USDC = '9BEcn9aPEmhSPbPQeFGjidRiEKki46fVQDyPpSQXPA2D', JL_SOL = '2uQsyo1fXXQkDtcpXnLofWy88PxcvnfH2L8FPSE62FVU';
    const listed: SolanaAssetCatalog = { ...solanaCatalog(), assets: [...solanaCatalog().assets, { symbol: 'jlUSDC', name: 'Jupiter Lend USDC', mint: JL_USDC, decimals: 6,
      native: false, logoUrl: null }] };
    const portfolio = await readWalletPortfolio({ evm: null, solana: SOL_OWNER }, {}, seams({ modes: { solana: 'live' }, solanaCatalog: listed, solana: solanaRpc({ lamports: 5,
      classic: [rpcAccount(TOKEN_PROGRAM, tokenAccount(USDC_MINT, SOL_OWNER, 1n)), rpcAccount(TOKEN_PROGRAM, tokenAccount(JL_USDC, SOL_OWNER, 2_000_000n)),
        rpcAccount(TOKEN_PROGRAM, tokenAccount(JL_SOL, SOL_OWNER, 3n))] }) }));
    expect(portfolio.holdings.map(h => h.address)).toEqual([null, USDC_MINT]);
    expect(portfolio.unlisted).toBe(0);
  });
  // BUILD-FLOFI-CHAT-E2E-DASHBOARD-UX-001 (owner decision): a listed Token-2022 mint is shown by its own on-chain rules, read with the
  // cluster clock in one call; the raw amount stays separate; a mint FloFi cannot interpret is listed as unavailable, alone.
  it('shows listed Token-2022 balances — standard, Scaled UI Amount and Interest-Bearing — by their mint rules at the cluster time, raw amounts kept', async () => {
    const STD = base58Encode(new Uint8Array(32).fill(21)), SCALED = base58Encode(new Uint8Array(32).fill(22)), INTEREST = base58Encode(new Uint8Array(32).fill(23));
    const UNLISTED_2022 = base58Encode(new Uint8Array(32).fill(24)), YEAR = 31_556_736n, mintReads: string[][] = [];
    const listed: SolanaAssetCatalog = { ...solanaCatalog(), assets: [...solanaCatalog().assets,
      { symbol: 'PYUSD', name: 'PayPal USD', mint: STD, decimals: 6, native: false, logoUrl: null },
      { symbol: 'xAAPL', name: 'Apple xStock', mint: SCALED, decimals: 8, native: false, logoUrl: null },
      { symbol: 'YLD', name: 'Yield token', mint: INTEREST, decimals: 6, native: false, logoUrl: null }] };
    const portfolio = await readWalletPortfolio({ evm: null, solana: SOL_OWNER }, {}, seams({ modes: { solana: 'live' }, solanaCatalog: listed,
      prices: prices({ SOL: '150', USDC: '1' }, 'chainlink'), solana: solanaRpc({ lamports: 0, mintReads, token2022: [
        rpcAccount(TOKEN_2022, token2022Account(STD, SOL_OWNER, 7_000_000n)), rpcAccount(TOKEN_2022, token2022Account(SCALED, SOL_OWNER, 200_000_000n)),
        rpcAccount(TOKEN_2022, token2022Account(INTEREST, SOL_OWNER, 1_000_000_000n)), rpcAccount(TOKEN_2022, token2022Account(UNLISTED_2022, SOL_OWNER, 9n))],
      mints: { [STD]: { data: token2022Mint(6, [metadataPointer()]) }, [SCALED]: { data: token2022Mint(8, [metadataPointer(), scaledUiAmount(1.5, CLUSTER_NOW + 60n, 3)]) },
        [INTEREST]: { data: token2022Mint(6, [interestBearing(CLUSTER_NOW - YEAR, 0, CLUSTER_NOW - YEAR, 500)]) } } }) }));
    expect(mintReads).toEqual([[STD, SCALED, INTEREST, CLOCK]]); // the unlisted mint is never read
    expect(portfolio.holdings.map(h => [h.symbol, h.units, h.displayUnits, h.displayBasis, h.unavailableCode, h.valueUsd])).toEqual([
      ['PYUSD', '7000000', '7000000', 'RAW', null, null], ['xAAPL', '200000000', '300000000', 'SCALED_UI_AMOUNT', null, null],
      ['YLD', '1000000000', '1051271096', 'INTEREST_BEARING', null, null]]);
    expect(portfolio.networks[0]).toMatchObject({ tokens: 'ALL', uncheckedTokens: 0, code: null });
    expect(portfolio).toMatchObject({ unlisted: 1, pricedTotalUsd: null, unpricedCount: 3 });
  });
  it('lists a Token-2022 balance it cannot interpret as unavailable — never as a raw number — and keeps every other asset', async () => {
    const mint = (n: number) => base58Encode(new Uint8Array(32).fill(n));
    const [NEXT, ODD, NAN, DECIMALS, CONFIDENTIAL, MISSING] = [31, 32, 33, 34, 35, 36].map(mint) as [string, string, string, string, string, string];
    const USDT_MINT = 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB', mintReads: string[][] = [];
    const listed: SolanaAssetCatalog = { ...solanaCatalog(), assets: [...solanaCatalog().assets,
      { symbol: 'USDT', name: 'Tether USD', mint: USDT_MINT, decimals: 6, native: false, logoUrl: null },
      ...[['NEXT', NEXT], ['ODD', ODD], ['NAN', NAN], ['DEC', DECIMALS], ['CONF', CONFIDENTIAL], ['MISS', MISSING]].map(([symbol, address]) =>
        ({ symbol: symbol!, name: symbol!, mint: address!, decimals: 6, native: false, logoUrl: null }))] };
    const account = (address: string, extensions?: { type: number; value: Uint8Array }[]) => rpcAccount(TOKEN_2022, token2022Account(address, SOL_OWNER, 777n, extensions));
    const portfolio = await readWalletPortfolio({ evm: null, solana: SOL_OWNER }, {}, seams({ modes: { solana: 'live' }, solanaCatalog: listed,
      prices: prices({ SOL: '150', USDC: '0.9998', USDT: '1.0001' }, 'chainlink'), solana: solanaRpc({ lamports: 1_000_000_000, mintReads,
        classic: [rpcAccount(TOKEN_PROGRAM, tokenAccount(USDC_MINT, SOL_OWNER, 50_000_000n)), rpcAccount(TOKEN_PROGRAM, tokenAccount(USDT_MINT, SOL_OWNER, 10_000_000n))],
        token2022: [account(NEXT), account(ODD), account(NAN), account(DECIMALS), account(CONFIDENTIAL, [{ type: 7, value: new Uint8Array(0) }, { type: 5, value: new Uint8Array(8) }]),
          account(MISSING)],
        mints: { [NEXT]: { data: token2022Mint(6, [scaledUiAmount(1.5, CLUSTER_NOW, 2)]) }, [ODD]: { data: token2022Mint(6, [{ type: 99, value: new Uint8Array(4) }]) },
          [NAN]: { data: token2022Mint(6, [scaledUiAmount(Number.NaN, CLUSTER_NOW + 1n, 1)]) }, [DECIMALS]: { data: token2022Mint(9) } } }) }));
    expect(mintReads).toEqual([[NEXT, ODD, NAN, DECIMALS, MISSING, CLOCK]]); // a confidential account's mint needs no read
    expect(portfolio.holdings.map(h => [h.symbol, h.units, h.displayUnits, h.unavailableCode, h.valueUsd])).toEqual([
      ['SOL', '1000000000', '1000000000', null, '150.00'], ['USDC', '50000000', '50000000', null, '49.99'], ['USDT', '10000000', '10000000', null, '10.00'],
      ['NEXT', '777', '1554', null, null], ['ODD', '777', null, 'SOLANA_TOKEN_EXTENSION_UNSUPPORTED', null], ['NAN', '777', null, 'SOLANA_TOKEN_EXTENSION_INVALID', null],
      ['DEC', '777', null, 'SOLANA_TOKEN_DECIMALS_MISMATCH', null], ['CONF', '777', null, 'SOLANA_TOKEN_CONFIDENTIAL_BALANCE', null],
      ['MISS', '777', null, 'SOLANA_TOKEN_MINT_UNAVAILABLE', null]]);
    expect(portfolio.networks[0]).toMatchObject({ status: 'READ', tokens: 'ALL', code: null });
    expect(portfolio).toMatchObject({ pricedTotalUsd: '209.99', unpricedCount: 6 });
  });
  it('a failed mint read or a foreign clock makes only the Token-2022 rows unavailable; an undecodable account is counted, never shown', async () => {
    const STD = base58Encode(new Uint8Array(32).fill(41)), malformed = Buffer.from(new Uint8Array(170)).toString('base64');
    const listed: SolanaAssetCatalog = { ...solanaCatalog(), assets: [...solanaCatalog().assets, { symbol: 'STD', name: 'Standard', mint: STD, decimals: 6, native: false, logoUrl: null }] };
    const read = (options: Parameters<typeof solanaRpc>[0]) => readWalletPortfolio({ evm: null, solana: SOL_OWNER }, {}, seams({ modes: { solana: 'live' }, solanaCatalog: listed,
      solana: solanaRpc({ lamports: 5, classic: [rpcAccount(TOKEN_PROGRAM, tokenAccount(USDC_MINT, SOL_OWNER, 1n))],
        token2022: [rpcAccount(TOKEN_2022, token2022Account(STD, SOL_OWNER, 3n))], mints: { [STD]: { data: token2022Mint(6) } }, ...options }) }));
    const failed = await read({ mintError: new Error('SOLANA_RPC_RATE_LIMITED') });
    expect(failed.holdings.map(h => [h.symbol, h.displayUnits, h.unavailableCode])).toEqual([['SOL', '5', null], ['USDC', '1', null], ['STD', null, 'SOLANA_RPC_RATE_LIMITED']]);
    expect(failed.networks[0]).toMatchObject({ status: 'READ', tokens: 'ALL' });
    const foreignClock = await read({ clockOwner: base58Encode(new Uint8Array(32).fill(1)) });
    expect(foreignClock.holdings.find(h => h.symbol === 'STD')).toMatchObject({ displayUnits: null, unavailableCode: 'SOLANA_CLOCK_UNAVAILABLE' });
    const undecodable = await read({ token2022: [rpcAccount(TOKEN_2022, malformed)] });
    expect(undecodable.holdings.map(h => h.symbol)).toEqual(['SOL', 'USDC']);
    expect(undecodable.networks[0]).toMatchObject({ tokens: 'PARTIAL', uncheckedTokens: 1, code: 'SOLANA_TOKEN_ACCOUNT_UNREADABLE' });
  });
  it('keeps SOL when one token program fails, and refuses a response for another owner', async () => {
    const partial = await readWalletPortfolio({ evm: null, solana: SOL_OWNER }, {}, seams({ modes: { solana: 'live' },
      solana: solanaRpc({ lamports: 5, classic: [rpcAccount(TOKEN_PROGRAM, tokenAccount(USDC_MINT, SOL_OWNER, 1n))], token2022: new Error('SOLANA_RPC_RATE_LIMITED') }) }));
    expect(partial.networks[0]).toMatchObject({ status: 'READ', tokens: 'PARTIAL', code: 'SOLANA_RPC_RATE_LIMITED' });
    expect(partial.holdings.map(h => h.symbol)).toEqual(['SOL', 'USDC']);
    const foreign = await readWalletPortfolio({ evm: null, solana: SOL_OWNER }, {}, seams({ modes: { solana: 'live' },
      solana: solanaRpc({ lamports: 5, classic: [rpcAccount(TOKEN_PROGRAM, tokenAccount(USDC_MINT, UNLISTED_MINT, 1n))], token2022: [] }) }));
    expect(foreign.networks[0]).toMatchObject({ tokens: 'PARTIAL', code: 'SOLANA_TOKEN_ACCOUNT_MISMATCH' });
    expect(foreign.holdings.map(h => h.symbol)).toEqual(['SOL']);
  });
  it('never shows a mint it cannot identify when the verified list is unavailable, and refuses another cluster', async () => {
    const portfolio = await readWalletPortfolio({ evm: null, solana: SOL_OWNER }, {}, seams({ modes: { solana: 'live' }, solanaCatalog: new Error('SOLANA_TOKEN_CATALOG_UNAVAILABLE'),
      solana: solanaRpc({ lamports: 5, classic: [rpcAccount(TOKEN_PROGRAM, tokenAccount(USDC_MINT, SOL_OWNER, 1n))] }) }));
    expect(portfolio.networks[0]).toMatchObject({ tokens: 'NATIVE_ONLY', uncheckedTokens: 1, code: 'SOLANA_TOKEN_CATALOG_UNAVAILABLE' });
    expect(portfolio.holdings.map(h => h.symbol)).toEqual(['SOL']);
    expect(portfolio.unlisted).toBe(0);
    const devnet = await readWalletPortfolio({ evm: null, solana: SOL_OWNER }, {}, seams({ modes: { solana: 'live' }, solana: solanaRpc({ genesis: 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG' }) }));
    expect(devnet.networks[0]).toMatchObject({ status: 'UNAVAILABLE', code: 'SOLANA_WRONG_CLUSTER' });
  });
  it('reads both ecosystems side by side, each from its own wallet', async () => {
    const portfolio = await readWalletPortfolio({ evm: OWNER, solana: SOL_OWNER }, {}, seams({ modes: { base: 'live', solana: 'harness' },
      chains: { base: base({}, 10n ** 18n) }, solana: solanaRpc({ lamports: 10 }), prices: prices({ ETH: '3000', SOL: '100' }) }));
    expect(portfolio.accounts.map(a => a.ecosystem)).toEqual(['evm', 'solana']);
    expect(portfolio.holdings.map(h => [h.network, h.symbol, h.provenance, h.valueUsd])).toEqual([['Base', 'ETH', 'PUBLIC_MAINNET', '3000.00'], ['Solana', 'SOL', 'MOCKED', '0.00']]);
    expect(portfolio.mocked).toBe(true);
  });
});

describe('BUILD-NORA-001 wallet portfolio: BRS (a BRL stablecoin) is discovered, never valued at a nominal peg', () => {
  const BRS_EVM = NORA_BRS.evm['eip155:8453']!, BRS_MINT = NORA_BRS.solana.mint;
  it('reads BRS from the pinned Base catalog and leaves it unpriced by the USD feeds (no 1 BRS = 1 USD, no BRL peg)', async () => {
    const feed = prices({ ETH: '3000', USDC: '1.0000', USDT: '1.0000' });
    const portfolio = await readWalletPortfolio({ evm: OWNER, solana: null }, {}, seams({ modes: { base: 'live' }, catalogs: { base: BASE_BASE_ASSETS },
      chains: { base: base({ [BRS_EVM]: 250_000_000n }) }, prices: feed }));
    expect(portfolio.holdings.map(h => [h.symbol, h.address, h.decimals, h.units, h.price, h.valueUsd])).toEqual([['BRS', BRS_EVM, 6, '250000000', null, null]]);
    expect(portfolio).toMatchObject({ pricedTotalUsd: null, unpricedCount: 1 });
    // No USD stablecoin feed stands in for BRS.
    expect(feed.observed.filter(asset => asset === 'USDC' || asset === 'USDT')).toEqual([]);
  });
  it('shows a Solana BRS balance from the verified catalog, at 6 decimals, unpriced by the deployment feeds', async () => {
    const catalog: SolanaAssetCatalog = { ...solanaCatalog(), assets: [...solanaCatalog().assets, { symbol: 'BRS', name: 'Nora BRS', mint: BRS_MINT, decimals: 6, native: false, logoUrl: null }] };
    const rpc = solanaRpc({ lamports: 0, classic: [rpcAccount(TOKEN_PROGRAM, tokenAccount(BRS_MINT, SOL_OWNER, 50_000_000n))] });
    const portfolio = await readWalletPortfolio({ evm: null, solana: SOL_OWNER }, {}, seams({ modes: { solana: 'live' }, solana: rpc, solanaCatalog: catalog,
      prices: prices({ SOL: '150', USDC: '1.0000', USDT: '1.0000' }, 'chainlink') }));
    expect(portfolio.holdings.map(h => [h.symbol, h.address, h.decimals, h.units, h.valueUsd])).toEqual([['BRS', BRS_MINT, 6, '50000000', null]]);
    expect(portfolio).toMatchObject({ unlisted: 0, pricedTotalUsd: null, unpricedCount: 1 });
  });
});

describe('wallet portfolio: input, enablement and cache', () => {
  it('validates addresses strictly and lowercases EVM addresses', () => {
    expect(portfolioAccounts({ evm: '0x' + 'AB'.repeat(20), solana: null })).toEqual([{ ecosystem: 'evm', address: OWNER }]);
    for (const evm of ['0x123', 'ab'.repeat(20), '0x' + 'g'.repeat(40), '0x' + '0'.repeat(40), 42]) expect(() => portfolioAccounts({ evm, solana: null })).toThrow('PORTFOLIO_EVM_ADDRESS_INVALID');
    for (const solana of ['0OIl' + 'a'.repeat(40), 'abc', base58Encode(new Uint8Array(31).fill(5)), '11111111111111111111111111111111'])
      expect(() => portfolioAccounts({ evm: null, solana })).toThrow('PORTFOLIO_SOLANA_ADDRESS_INVALID');
    expect(() => portfolioAccounts({ evm: null, solana: null })).toThrow('PORTFOLIO_NO_ACCOUNT');
    expect(() => portfolioAccounts(null)).toThrow('PORTFOLIO_INPUT_INVALID');
    expect(() => portfolioAccounts([OWNER])).toThrow('PORTFOLIO_INPUT_INVALID');
  });
  it('reads nothing and observes no price where no network is enabled', async () => {
    const log: { method: string; params: readonly unknown[] }[] = [], source = prices({ ETH: '3000', SOL: '100' });
    const portfolio = await readWalletPortfolio({ evm: OWNER, solana: SOL_OWNER }, {}, seams({ log, prices: source }));
    expect(portfolio.networks.every(network => network.status === 'NOT_ENABLED')).toBe(true);
    expect(portfolio).toMatchObject({ holdings: [], pricedTotalUsd: null, unpricedCount: 0 });
    expect(log).toEqual([]); expect(source.observed).toEqual([]);
  });
  it('the default enablement follows the deployment gates and never reads a harness on a hosted deployment', async () => {
    const network = async (env: Record<string, string>) => (await readWalletPortfolio({ evm: OWNER, solana: null }, env,
      seams({ gates: true, chains: { base: base({}, 1n) } }))).networks.find(n => n.id === 'base')!;
    expect(await network({})).toMatchObject({ status: 'NOT_ENABLED' });
    expect(await network({ GRYLOO_BASE_MAINNET_HARNESS: 'MOCKED_LOOPBACK_ONLY' })).toMatchObject({ status: 'READ', provenance: 'MOCKED' });
    expect(await network({ GRYLOO_BASE_MAINNET_HARNESS: 'MOCKED_LOOPBACK_ONLY', FLOFI_DEPLOYMENT: 'hosted', DATABASE_URL: '' })).toMatchObject({ status: 'NOT_ENABLED' });
  });
  it('invalidates overlapping portfolio and chat snapshots on settlement without flushing other wallets', async () => {
    const cache: PortfolioCache = new Map(), solo = { evm: OWNER, solana: null }, both = { evm: OWNER, solana: SOL_OWNER };
    const other = { evm: address(5), solana: null };
    const before = seams({ modes: { base: 'live' }, cache, chains: { base: base({ [USDC]: 100n }) } });
    const after = seams({ modes: { base: 'live' }, cache, chains: { base: base({ [USDC]: 0n }) } });
    const first = await readWalletPortfolio(solo, {}, before);
    expect(first.holdings.some(h => h.address === USDC)).toBe(true);
    await readWalletPortfolio(both, {}, before);
    const unaffected = await readWalletPortfolio(other, {}, before);
    const settled = await readWalletPortfolio(both, {}, { ...after, settled: true });
    expect(settled.holdings.some(h => h.address === USDC)).toBe(false);
    expect(await readWalletPortfolio(both, {}, before)).toBe(settled);
    expect((await readWalletPortfolio(solo, {}, after)).holdings.some(h => h.address === USDC)).toBe(false);
    expect(await readWalletPortfolio(other, {}, after)).toBe(unaffected);
  });
  it('coalesces repeated reads of the same wallet through the cache', async () => {
    const log: { method: string; params: readonly unknown[] }[] = [], cache: PortfolioCache = new Map();
    const options = seams({ modes: { base: 'live' }, log, cache, chains: { base: base({}, 1n) } });
    const [first, second] = await Promise.all([readWalletPortfolio({ evm: OWNER, solana: null }, {}, options), readWalletPortfolio({ evm: OWNER, solana: null }, {}, options)]);
    await readWalletPortfolio({ evm: OWNER, solana: null }, {}, options);
    expect(second).toBe(first);
    expect(log.filter(entry => entry.method === 'eth_chainId')).toHaveLength(1);
    expect([...cache.values()][0]!.ttlMs).toBe(30_000);
  });
});

describe('BUILD-FLOFI-DEFI-INTELLIGENCE-001: one read per wallet, shared by whoever asks', () => {
  const solo = { evm: OWNER, solana: null }, pair = { evm: OWNER, solana: SOL_OWNER }, reads = (log: { method: string }[]) => log.filter(entry => entry.method === 'eth_blockNumber').length;
  it('a pair and a single read of the same wallet share its entry, and the same two reads give the same snapshot', async () => {
    const log: { method: string; params: readonly unknown[] }[] = [], cache: PortfolioCache = new Map(), calls: string[] = [];
    const options = seams({ modes: { base: 'live', solana: 'live' }, log, cache, chains: { base: base({ [USDC]: 5n }, 1n) }, solana: solanaRpc({ calls, lamports: 7 }) });
    const both = await readWalletPortfolio(pair, {}, options), alone = await readWalletPortfolio(solo, {}, options);
    expect(reads(log)).toBe(1);
    expect([...cache.keys()]).toEqual([`evm:${OWNER}`, `solana:${SOL_OWNER}`]);
    expect(both.accounts).toEqual([{ ecosystem: 'evm', address: OWNER }, { ecosystem: 'solana', address: SOL_OWNER }]);
    expect(both.networks.map(network => network.id)).toEqual(['ethereum', 'base', 'arbitrum-one', 'robinhood', ...whereAvalanche('avalanche'), 'solana']);
    expect(both.holdings.map(holding => holding.symbol)).toEqual(['ETH', 'USDC', 'SOL']);
    expect(alone.holdings).toEqual(both.holdings.slice(0, 2));
    // The same object again, so a valuation kept for the snapshot is kept.
    expect(await readWalletPortfolio(pair, {}, options)).toBe(both);
    expect(calls.filter(method => method === 'getGenesisHash')).toHaveLength(1);
  });
  it('joins a read in flight until it settles, however long it takes, and starts the freshness window then', async () => {
    vi.useFakeTimers({ now: NOW });
    try {
      const log: { method: string; params: readonly unknown[] }[] = [], cache: PortfolioCache = new Map();
      const options = seams({ modes: { base: 'live' }, log, cache, budgetMs: 12_000 }), chain = evmRpc(base({}, 1n), log);
      // Nine seconds before the first answer: the old join window was five seconds from the start, so a third caller read everything again.
      const slow: WalletPortfolioSeams = { ...options, evmRpc: () => async (method, params) => { if (method === 'eth_chainId') await new Promise(resolve => setTimeout(resolve, 9_000)); return chain(method, params); } };
      const first = readWalletPortfolio(solo, {}, slow);
      await vi.advanceTimersByTimeAsync(6_000);
      const third = readWalletPortfolio(solo, {}, slow);
      await vi.advanceTimersByTimeAsync(4_000);
      expect(await third).toBe(await first);
      expect(reads(log)).toBe(1);
      await vi.advanceTimersByTimeAsync(28_000);
      await readWalletPortfolio(solo, {}, options);
      expect(reads(log)).toBe(1);
      await vi.advanceTimersByTimeAsync(3_000);
      await readWalletPortfolio(solo, {}, options);
      expect(reads(log)).toBe(2);
    } finally { vi.useRealTimers(); }
  });
  it('keeps only a whole answer for 30 s: a gap in the tokens, the network or a price is asked again after 5 s', async () => {
    const window = async (options: Parameters<typeof seams>[0]) => { const cache: PortfolioCache = new Map(); await readWalletPortfolio(solo, {}, seams({ modes: { base: 'live' }, ...options, cache })); await Promise.resolve(); return [...cache.values()][0]!.ttlMs; };
    const whole = { chains: { base: base({ [WETH]: 1n }, 1n) }, prices: prices({ ETH: '3000' }) };
    expect(await window(whole)).toBe(30_000);
    expect(await window({ ...whole, catalogs: { base: new Error('BASE_TOKEN_LIST_UNAVAILABLE') } })).toBe(5_000); // NATIVE_ONLY
    expect(await window({ ...whole, chains: { base: base({ [WETH]: 'revert' }, 1n) } })).toBe(5_000); // PARTIAL
    expect(await window({ ...whole, prices: prices({}) })).toBe(5_000); // the feed did not answer
    expect(await window({ ...whole, chains: { base: base({}, 1n, { failOn: 'eth_blockNumber' }) } })).toBe(5_000);
    // A deployment without that feed, or a catalog past the per-read cap, answers the same however often it is asked.
    expect(await window({ ...whole, prices: prices({}, 'chainlink', ['SOL']) })).toBe(30_000);
    const large = Array.from({ length: PORTFOLIO_MAX_TOKENS + 1 }, (_, i) => asset('base', `T${i}`, address(0x5000 + i), 18));
    expect(await window({ ...whole, catalogs: { base: catalog('base', large) } })).toBe(30_000);
  });
  it('a settled operation drops both of a pair\'s wallets, and a read that began before it cannot come back', async () => {
    const cache: PortfolioCache = new Map(), gate = Promise.withResolvers<void>(), before = seams({ modes: { base: 'live' }, cache, chains: { base: base({ [USDC]: 100n }) } }), chain = evmRpc(base({ [USDC]: 100n }));
    const stale = readWalletPortfolio(solo, {}, { ...before, evmRpc: () => async (method, params) => { if (method === 'eth_call') await gate.promise; return chain(method, params); } });
    const fresh = await readWalletPortfolio(pair, {}, { ...seams({ modes: { base: 'live' }, cache, chains: { base: base({ [USDC]: 0n }) } }), settled: true });
    gate.resolve();
    expect((await stale).holdings.some(holding => holding.address === USDC)).toBe(true);
    expect((await readWalletPortfolio(solo, {}, before)).holdings).toEqual([]);
    expect(await readWalletPortfolio(pair, {}, before)).toBe(fresh);
  });
  it('stops the calls of a network that ran out of time, and none of another\'s', async () => {
    const signals: Record<string, AbortSignal[]> = { base: [], ethereum: [] };
    const options = seams({ modes: { base: 'live', ethereum: 'live' }, budgetMs: 40 }), chain = evmRpc({ chainId: 1, native: 1n, balances: {} });
    const portfolio = await readWalletPortfolio(solo, {}, { ...options, evmRpc: id => async (method, params, context) => {
      signals[id]!.push(context!.signal!);
      if (id === 'base') return new Promise(() => undefined);
      expect(context!.signal!.aborted).toBe(false);
      return chain(method, params);
    } });
    expect(portfolio.networks.find(network => network.id === 'base')).toMatchObject({ status: 'UNAVAILABLE', code: 'PORTFOLIO_READ_TIMEOUT' });
    expect(portfolio.networks.find(network => network.id === 'ethereum')).toMatchObject({ status: 'READ' });
    // The call left behind carries an aborted signal: a paced client drops it when its turn comes, instead of sending it.
    expect(signals.base).toHaveLength(1);
    expect(signals.base![0]!.aborted).toBe(true);
  });
  it('a gate that could not answer is an outage; only a deployment that says no is NOT_ENABLED', async () => {
    const outage = await readWalletPortfolio(solo, {}, { ...seams({}), mode: async id => { if (id === 'base') throw new Error('CLOUD_API_UNAVAILABLE'); return 'off'; } });
    expect(outage.networks.map(network => [network.id, network.status, network.code])).toEqual([['ethereum', 'NOT_ENABLED', 'NETWORK_NOT_ENABLED'], ['base', 'UNAVAILABLE', 'PORTFOLIO_NETWORK_GATE_UNAVAILABLE'],
      ['arbitrum-one', 'NOT_ENABLED', 'NETWORK_NOT_ENABLED'], ['robinhood', 'NOT_ENABLED', 'NETWORK_NOT_ENABLED'], ...whereAvalanche(['avalanche', 'NOT_ENABLED', 'NETWORK_NOT_ENABLED'])]);
    // Through the deployment's own gate: the API is down, says off, says live, or the runtime was never configured.
    const remote = { API_BASE_URL: 'http://127.0.0.1:9' }, answer = (body: unknown, status = 200) => vi.fn(async () => Response.json(body, { status }));
    try {
      vi.stubGlobal('fetch', answer({ ok: false, code: 'SERVICE_BROKEN' }, 500));
      await expect(portfolioGate('base', remote)).rejects.toThrow('PORTFOLIO_NETWORK_GATE_UNAVAILABLE');
      vi.stubGlobal('fetch', answer({ ok: true, value: 'off' }));
      expect(await portfolioGate('base', remote)).toBe('off');
      vi.stubGlobal('fetch', answer({ ok: true, value: 'live' }));
      expect(await portfolioGate('base', remote)).toBe('live');
      expect(await portfolioGate('base', { FLOFI_DEPLOYMENT: 'hosted' })).toBe('off');
    } finally { vi.unstubAllGlobals(); }
  });
});

it('shares the guarded Portfolio reader on same-origin requests without caching addresses in URLs or responses', async () => {
  const walletPortfolio = vi.fn().mockResolvedValue({ ok: false, code: 'PORTFOLIO_BUSY' });
  vi.doMock('../app/portfolio-action', () => ({ walletPortfolio }));
  try {
    const { GET } = await import('../app/api/dashboard/portfolio/route');
    const url = 'http://localhost/api/dashboard/portfolio';
    expect((await GET(new Request(url, { headers: { 'sec-fetch-site': 'cross-site' } }))).status).toBe(403);
    expect((await GET(new Request(url + '?evm=example'))).status).toBe(400);
    expect(walletPortfolio).not.toHaveBeenCalled();
    const response = await GET(new Request(url, { headers: { 'sec-fetch-site': 'same-origin', 'x-flofi-evm': OWNER, 'x-flofi-solana': SOL_OWNER } }));
    expect(walletPortfolio).toHaveBeenCalledWith({ evm: OWNER, solana: SOL_OWNER });
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    expect(await response.json()).toEqual({ ok: false, code: 'PORTFOLIO_BUSY' });
    await GET(new Request(url, { headers: { 'x-flofi-evm': OWNER, 'x-flofi-refresh': 'settled' } }));
    expect(walletPortfolio).toHaveBeenLastCalledWith({ evm: OWNER, solana: null, settled: true });
  } finally { vi.doUnmock('../app/portfolio-action'); }
});

it('retries unavailable prices and shares successful market enrichment only for the same cached snapshot', async () => {
  const request = { evm: OWNER, solana: null };
  const raw = await readWalletPortfolio(request, {}, seams({ modes: { base: 'live' }, chains: { base: base({ [USDC]: 10n ** 6n }) } }));
  const enriched = { ...raw, pricedTotalUsd: '0.99' };
  const cached = vi.fn().mockReturnValue(Promise.resolve(raw));
  const valueMissing = vi.fn().mockResolvedValueOnce(raw).mockResolvedValueOnce(enriched).mockResolvedValueOnce(raw);
  vi.doMock('./wallet-portfolio', () => ({ cachedWalletPortfolio: cached }));
  vi.doMock('./portfolio-intelligence', () => ({ portfolioIntelligence: { valueMissing } }));
  try {
    const { walletPortfolio } = await import('../app/portfolio-action');
    expect(await walletPortfolio(request)).toEqual({ ok: true, portfolio: raw });
    const [a, b] = await Promise.all([walletPortfolio(request), walletPortfolio(request)]);
    expect(a).toEqual({ ok: true, portfolio: enriched });
    expect(b).toEqual(a);
    expect(await walletPortfolio(request)).toEqual(a);
    expect(valueMissing).toHaveBeenCalledTimes(2);
    cached.mockReturnValueOnce(Promise.resolve({ ...raw }));
    expect(await walletPortfolio(request)).toEqual({ ok: true, portfolio: raw });
    expect(valueMissing).toHaveBeenCalledTimes(3);
  } finally {
    vi.doUnmock('./wallet-portfolio');
    vi.doUnmock('./portfolio-intelligence');
  }
});
