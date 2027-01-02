// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-DEFI-INTELLIGENCE-001 (A02, A03): the canonical portfolio snapshot over closed in-process chains, fake position scans, a fake indexer and mocked
 * CoinGecko HTTP read through the real provider. Every figure is invented; no test reaches a network.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AAVE_V3_MARKETS, JUPITER_LEND_MAINNET } from '@defi-workflow-engine/action-registry';
import { BITCOIN_MAINNET, whereAvalanche } from '@defi-workflow-engine/workflow-contracts';
import type { PositionAsset, PositionScan, PositionWallet } from '../domain/defi-positions';
import type { LendingPositionView } from '../domain/solana-lending-positions';
import type { SnapshotRow, SnapshotWallet } from '../domain/portfolio-snapshot';
import { collectableGaps, collectablePart, rowsTotal, snapshotGroups } from '../domain/portfolio-snapshot-text';
import { BASE_USDC, CHAIN_NOW, catalogAssetOf, ETHEREUM_USDC, EVM_OTHER, EVM_WALLET, feeds, mintAt, PRICED_AT, SOLANA_USDC, SOLANA_WALLET, tokenAt, wordOf, worldSeams, type FakeWorld } from '../test-utils/portfolio-chain-fixtures';
import { createAdmissionLimiter } from './admission-limiter';
import { createCoinGeckoOnchainProvider } from './coingecko-onchain';
import './defi-positions';
import { createPortfolioIntelligence } from './portfolio-intelligence';
import { readPortfolioSnapshot, SNAPSHOT_MAX_WALLETS, type PortfolioSnapshotSeams } from './portfolio-service';
import type { LandedMove } from './wallet-holds';
import type { WalletPortfolioSeams } from './wallet-portfolio';

/** The Aave market reads of the real position scan, where a test gives them. */
const aave = vi.hoisted(() => ({ read: null as null | ((chain: string) => Promise<unknown>) }));
vi.mock('./aave-market-reads', async original => {
  const actual = await original<typeof import('./aave-market-reads')>();
  return { ...actual, aaveMarketReserves: (...input: Parameters<typeof actual.aaveMarketReserves>) => aave.read ? aave.read(input[0]) : actual.aaveMarketReserves(...input) };
});

const BASE = 'eip155:8453', ETHEREUM = 'eip155:1', SOLANA = 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp';
const DAI = tokenAt(0xd1), CBBTC = tokenAt(0xd2), FOUND = tokenAt(0xe1), THIN = tokenAt(0xe2), LURE = tokenAt(0xe3), FAKE = tokenAt(0xe4);
const evm = (address = EVM_WALLET, input: Partial<SnapshotWallet> = {}): SnapshotWallet => ({ namespace: 'eip155', address, verified: true, origin: 'CONNECTED', ...input });
const solana = (input: Partial<SnapshotWallet> = {}): SnapshotWallet => ({ namespace: 'solana', address: SOLANA_WALLET, verified: true, origin: 'ACCOUNT', ...input });

type Quote = string | { readonly price: string; readonly reserve: string | null; /** Null: CoinGecko did not verify the token. */ readonly cap?: string | null };
/** CoinGecko over mocked HTTP: every asked address has the price written here (reserves of $5M and a verified market cap unless stated), or none. */
function market(prices: Readonly<Record<string, Quote>>, options: { readonly native?: number | null; readonly status?: number; readonly noCaps?: boolean } = {}) {
  const urls: string[] = [];
  const fetcher = async (url: string) => {
    urls.push(url);
    if (options.status) return Response.json({}, { status: options.status });
    const asked = /\/token_price\/([^?]+)/.exec(url)?.[1]?.split(',') ?? [], known = asked.filter(address => prices[address]);
    const of = (value: (quote: Quote) => unknown) => Object.fromEntries(known.map(address => [address, value(prices[address]!)]));
    return Response.json({ data: { attributes: { token_prices: of(quote => typeof quote === 'string' ? quote : quote.price), total_reserve_in_usd: of(quote => typeof quote === 'string' ? '5000000' : quote.reserve),
      ...options.noCaps ? {} : { market_cap_usd: of(quote => typeof quote === 'string' || quote.cap === undefined ? '90000000' : quote.cap) } } } });
  };
  const now = () => CHAIN_NOW.getTime();
  const native = vi.fn(async () => options.native === null || options.native === undefined ? { kind: 'UNAVAILABLE' as const }
    : { kind: 'FOUND' as const, asset: { id: 'ethereum', slug: 'ethereum', usd: options.native, change24h: null, volume24hUsd: null, marketCapUsd: null, history: null, updatedAt: PRICED_AT } });
  const provider = createCoinGeckoOnchainProvider({ env: { COINGECKO_API_KEY: 'fixture-key' }, fetcher, now, sleep: async () => {} });
  return { urls, native, prices: createPortfolioIntelligence({ provider, native, now }) };
}
const asset = (address: string, symbol: string, decimals: number, units: string | null, extra: Partial<PositionAsset> = {}): PositionAsset => ({ address, symbol, decimals, units, valuation: null, ...extra });
const scan = (input: Partial<PositionScan> & Pick<PositionScan, 'protocol' | 'chain' | 'network'>): PositionScan => ({ status: 'COMPLETE', observedAt: CHAIN_NOW.toISOString(), provenance: 'PUBLIC_MAINNET', positions: [], ...input });
const AAVE = { protocol: 'Aave V3', network: 'Base', chain: BASE } as const, UNISWAP = { protocol: 'Uniswap V3', network: 'Base', chain: BASE } as const;
const KAMINO = { protocol: 'Kamino Lend', network: 'Solana', chain: SOLANA } as const;
async function snapshot(wallets: readonly SnapshotWallet[], world: FakeWorld, seams: Omit<PortfolioSnapshotSeams, 'wallet'> = {}, admit?: (cost: number) => Promise<boolean>) {
  const result = await readPortfolioSnapshot({ wallets, env: {}, seams: { limiter: null, now: () => CHAIN_NOW, positions: async () => [], prices: market({}).prices, discovery: { indexer: null }, ...seams, wallet: worldSeams(world) }, ...seams.rewards ? { claims: true } : {}, ...admit ? { admit } : {} });
  if (!result.ok) throw new Error(result.code);
  return result.snapshot;
}
const brief = (value: Awaited<ReturnType<typeof snapshot>>) => value.rows.map(row => [row.kind, row.asset.symbol, row.valueUsd, row.price?.source ?? row.unpriced]);

/** `count` wallets of one namespace no other test reads (the position scans of the process are cached by wallet). */
const evmWallets = (count: number, from: number) => Array.from({ length: count }, (_, i) => evm(tokenAt(from + i)));

describe('one pricing pass over wallets, discovered tokens and positions', () => {
  it('BUILD-FLOFI-MARKET-DATA-CONTINUITY-001: takes no price from DEX Screener, since a rebalance or an amount in dollars is sized with it', async () => {
    const world: FakeWorld = { prices: feeds({ ETH: '3000' }), catalogs: { base: [catalogAssetOf('base', 'DAI', DAI, 18)] }, evm: { base: { balances: { [DAI]: 10n ** 18n } } } };
    const prices = { references: async () => () => ({ quote: { priceUsd: '1.25', change24h: null, freshAt: CHAIN_NOW.toISOString(), reserveUsd: 1e6, marketCapUsd: null, source: 'DEXSCREENER' as const } }) };
    const row = (await snapshot([evm()], world, { prices })).rows.find(item => item.asset.symbol === 'DAI');
    expect(row).toMatchObject({ units: '1000000000000000000', price: null, valueUsd: null, unpriced: 'PRICES_UNAVAILABLE' });
  });
  it('prices by the one policy: verified feed first, CoinGecko by exact address, the protocol oracle only where neither can', async () => {
    const cg = market({ [DAI]: '1.01', [CBBTC]: '90000', [BASE_USDC]: '0.90' });
    const world: FakeWorld = { prices: feeds({ ETH: '3000', USDC: '1' }), catalogs: { base: [catalogAssetOf('base', 'USDC', BASE_USDC, 6, 'STABLECOIN'), catalogAssetOf('base', 'DAI', DAI, 18), catalogAssetOf('base', 'cbBTC', CBBTC, 8)] },
      evm: { base: { native: 10n ** 18n, balances: { [BASE_USDC]: 100_000_000n, [DAI]: 50n * 10n ** 18n } } } };
    const positions = async (): Promise<readonly PositionScan[]> => [scan({ ...AAVE, risk: { healthFactor: '1804299999999999999', liquidationThresholdBps: '7800', ltvBps: 4321 }, positions: [
      { id: 'a', type: 'SUPPLIED', apyPercent: '0.02', assets: [asset(CBBTC, 'cbBTC', 8, '1000000', { oraclePriceUsd: '80000' })] },
      { id: 'b', type: 'SUPPLIED', apyPercent: '4.5', assets: [asset(tokenAt(0xf1), 'wrsETH', 18, String(10n ** 18n), { oraclePriceUsd: '3100.5' })] },
      { id: 'c', type: 'VARIABLE_DEBT', apyPercent: '6.1', assets: [asset(BASE_USDC, 'USDC', 6, '200000000', { oraclePriceUsd: '2' })] }] }), scan(UNISWAP)];
    const value = await snapshot([evm()], world, { positions, prices: cg.prices });
    expect(brief(value)).toEqual([['LIQUID', 'ETH', '3000.00', 'CHAINLINK'], ['LIQUID', 'USDC', '100.00', 'CHAINLINK'], ['LIQUID', 'DAI', '50.50', 'COINGECKO'], ['SUPPLIED', 'cbBTC', '900.00', 'COINGECKO'],
      ['SUPPLIED', 'wrsETH', '3100.50', 'PROTOCOL_ORACLE'], ['DEBT', 'USDC', '200.00', 'CHAINLINK']]);
    expect(value.totals).toEqual({ walletUsd: '3150.50', defiUsd: '4000.50', grossUsd: '7151.00', debtUsd: '200.00', netUsd: '6951.00', complete: true });
    expect(value.rows.map(row => row.apyPercent)).toEqual([null, null, null, '0.02', '4.5', '6.1']);
    // Every row of the Aave account is one position; the health factor is Aave's, rounded down.
    expect(new Set(value.rows.slice(3).map(row => row.positionId))).toEqual(new Set([`${BASE}:Aave V3`]));
    expect(value.risk).toEqual([{ wallet: 0, network: 'base', protocol: 'Aave V3', positionId: `${BASE}:Aave V3`, healthFactor: '1.8042', ltvBps: 4321, liquidationLtvBps: 7800 }]);
    // One request for the assets no feed serves, by contract; the wallet's address and its PnL are never part of it.
    expect(cg.urls).toHaveLength(1);
    expect(cg.urls[0]).toContain(`/token_price/${[CBBTC, DAI, tokenAt(0xf1)].sort().join(',')}?`);
    for (const url of cg.urls) { expect(url).not.toContain(EVM_WALLET); expect(url).not.toContain('pnl'); expect(url).not.toContain(BASE_USDC); }
    expect(cg.native).not.toHaveBeenCalled();
    expect(value.mocked).toBe(false);
  });

  it('groups an issuer\'s asset across networks and wallets, asks each price once, and never by symbol', async () => {
    const impostor = tokenAt(0xf2), cg = market({ [impostor]: '0.25' }), source = feeds({ USDC: '1', SOL: '150' });
    const world: FakeWorld = { prices: source, evm: { base: { balances: { [BASE_USDC]: 10_000_000n, [impostor]: 4_000_000n } }, ethereum: { balances: { [ETHEREUM_USDC]: 20_000_000n } } },
      catalogs: { base: [catalogAssetOf('base', 'USDC', BASE_USDC, 6), catalogAssetOf('base', 'USDC', impostor, 6)], ethereum: [catalogAssetOf('ethereum', 'USDC', ETHEREUM_USDC, 6)] },
      solana: { lamports: 2_000_000_000n, mints: { [SOLANA_USDC]: { amount: 30_000_000n, decimals: 6 } } } };
    const value = await snapshot([evm(), evm(EVM_OTHER), solana()], world, { prices: cg.prices });
    expect(value.allocation.byAsset.map(share => [share.key, share.label, share.valueUsd])).toEqual([['SOL', 'SOL', '300.00'], ['USDC', 'USDC', '90.00'], [`base:${impostor}`, 'USDC', '2.00']]);
    expect(value.allocation.byWallet.map(share => share.valueUsd)).toEqual(['330.00', '31.00', '31.00']);
    expect(cg.urls).toHaveLength(1);
    expect(value.wallets).toEqual([evm(), evm(EVM_OTHER), solana()]);
    expect(value.rows.map(row => row.wallet)).toEqual([0, 0, 0, 1, 1, 1, 2, 2]);
  });

  it('lists discovered tokens apart: counted with a liquid price, marked without one, and never spending what known assets need', async () => {
    const cg = market({ [DAI]: '1', [FOUND]: '2', [THIN]: { price: '1000', reserve: '900' } }), costs: number[] = [];
    const world: FakeWorld = { prices: feeds({ ETH: '3000' }), catalogs: { base: [catalogAssetOf('base', 'DAI', DAI, 18)] }, evm: { base: { balances: { [DAI]: 10n ** 18n, [FOUND]: 5_000n, [THIN]: 5_000n, [LURE]: 1n, [FAKE]: 9n },
      tokens: { [FOUND]: { decimals: 3, symbol: 'FOUND', name: 'Found\u202e Token' }, [THIN]: { decimals: 3, symbol: 'THIN' }, [LURE]: { decimals: 0, symbol: 'claim-now.xyz' }, [FAKE]: { decimals: 0, symbol: 'ODD' } } } } };
    const discovery = { indexer: async () => ({ tokenBalances: [FOUND, THIN, LURE, FAKE].map(contractAddress => ({ contractAddress, tokenBalance: '0x1' })) }) };
    const value = await snapshot([evm()], world, { prices: cg.prices, discovery }, async cost => { costs.push(cost); return true; });
    expect(brief(value)).toEqual([['LIQUID', 'DAI', '1.00', 'COINGECKO'], ['LIQUID', 'FOUND', '10.00', 'COINGECKO'], ['LIQUID', 'THIN', null, 'LOW_LIQUIDITY'], ['LIQUID', 'claim-now.xyz', null, 'SUSPECTED_SPAM'], ['LIQUID', 'ODD', null, 'NO_PRICE']]);
    expect(value.rows[1]).toMatchObject({ discovery: 'INDEXER', catalog: false, asset: { key: `base:${FOUND}`, group: `base:${FOUND}`, name: 'Found Token' } });
    expect(value.totals).toMatchObject({ walletUsd: '11.00', complete: false });
    expect(value.coverage).toMatchObject({ unpricedCount: 1, suspectedSpamCount: 2 });
    expect(value.coverage.networks.find(network => network.network === 'base')).toMatchObject({ status: 'COMPLETE', discovery: 'COMPLETE' });
    // Known assets first, on their own charge; a refusal of the second leaves the first priced and calls nothing spam.
    expect(costs).toEqual([1, 1]);
    const limited = await snapshot([evm()], world, { prices: market({ [DAI]: '1', [FOUND]: '2' }).prices, discovery }, (() => { let calls = 0; return async () => ++calls === 1; })());
    expect(brief(limited).map(row => row[3])).toEqual(['COINGECKO', ...Array(4).fill('PRICES_UNAVAILABLE')]);
  });

  // BUILD-FLOFI-FINANCIAL-RELIABILITY-001 (P04). KNOWN before it: these airdrops were in the total, thousands of dollars that nobody could be paid, and in no list of the page.
  it('adds nothing for an airdrop whose price and reserves its deployer wrote, whatever it is called, and keeps a verified token outside the list', async () => {
    const world: FakeWorld = { prices: feeds({ ETH: '3000', USDC: '1' }), catalogs: { base: [catalogAssetOf('base', 'USDC', BASE_USDC, 6, 'STABLECOIN')] }, evm: { base: { native: 10n ** 15n, balances: { [BASE_USDC]: 4_790_000n, [FOUND]: 5_000n, [FAKE]: 2_500_000n, [LURE]: 900n },
      tokens: { [FOUND]: { decimals: 3, symbol: 'FOUND', name: 'Found Token' }, [FAKE]: { decimals: 3, symbol: 'NICE', name: 'Nice Coin' }, [LURE]: { decimals: 0, symbol: 'USDC', name: 'USD Coin' } } } } };
    const cg = market({ [FOUND]: '2', [FAKE]: { price: '1.45', reserve: '61000000', cap: null }, [LURE]: { price: '1', reserve: '250000', cap: null } });
    const value = await snapshot([evm()], world, { prices: cg.prices, discovery: { indexer: async () => ({ tokenBalances: [FOUND, FAKE, LURE].map(contractAddress => ({ contractAddress, tokenBalance: '0x1' })) }) } });
    expect(brief(value)).toEqual([['LIQUID', 'ETH', '3.00', 'CHAINLINK'], ['LIQUID', 'USDC', '4.79', 'CHAINLINK'], ['LIQUID', 'FOUND', '10.00', 'COINGECKO'], ['LIQUID', 'NICE', null, 'NO_PRICE'], ['LIQUID', 'USDC', null, 'NO_PRICE']]);
    // What a deployer wrote is said to be unknown, never zero and never money: the figure is partial.
    expect(value.totals).toMatchObject({ walletUsd: '17.79', grossUsd: '17.79', complete: false }); expect(value.coverage).toMatchObject({ unpricedCount: 2, suspectedSpamCount: 0 });
    // An answer without the field says nothing about which token is verified: it is a price that was not read whole, never a token that lost its value. FloFi's own list asks nothing of it.
    const unread = await snapshot([evm()], world, { prices: market({ [FOUND]: '2', [FAKE]: '1' }, { noCaps: true }).prices, discovery: { indexer: async () => ({ tokenBalances: [FOUND, FAKE].map(contractAddress => ({ contractAddress, tokenBalance: '0x1' })) }) } });
    expect(brief(unread).slice(2)).toEqual([['LIQUID', 'FOUND', null, 'PRICES_UNAVAILABLE'], ['LIQUID', 'NICE', null, 'PRICES_UNAVAILABLE']]);
    expect(rowsTotal(snapshotGroups(value).assets)).toBe(value.totals.walletUsd); expect(snapshotGroups(value).assets.map(row => row.asset.key)).toEqual([`base:${FOUND}`, `base:${BASE_USDC}`, 'base:native']);
  });

  it('lists a vault share as money in no total, whatever its own market looks like, and asks about its price only when its text looks like a lure', async () => {
    const share = tokenAt(0xe5), vault = { '0x38d52e0f': wordOf(BASE_USDC), '0x07a2d13a': '0x' + '1'.padStart(64, '0') };
    const read = async (symbol: string, prices: Readonly<Record<string, Quote>>) => {
      const cg = market(prices), value = await snapshot([evm()], { prices: feeds({ USDC: '1' }), catalogs: { base: [catalogAssetOf('base', 'USDC', BASE_USDC, 6)] },
        evm: { base: { balances: { [BASE_USDC]: 1_000_000n, [share]: 50_000n * 10n ** 18n }, tokens: { [share]: { decimals: 18, symbol, answers: vault } } } } },
      { prices: cg.prices, discovery: { indexer: async () => ({ tokenBalances: [{ contractAddress: share, tokenBalance: '0x1' }] }) } });
      return { row: value.rows[1]!, totals: value.totals, coverage: value.coverage, asked: cg.urls.length };
    };
    const thin = { [share]: { price: '1.02', reserve: '3000' } };
    // The deposit behind it is in no total: the snapshot is not complete, and a small pool of the share does not make it so.
    for (const prices of [{}, thin, { [share]: '1.02' }]) expect(await read('gtUSDC', prices)).toMatchObject({ row: { kind: 'RECEIPT', units: String(50_000n * 10n ** 18n), price: null, valueUsd: null, unpriced: 'NO_PRICE' },
      totals: { grossUsd: '1.00', netUsd: '1.00', complete: false }, coverage: { unpricedCount: 0, suspectedSpamCount: 0 }, asked: 0 });
    // A name like "Curve.fi" reads as a link: a market of its own tells a real share from spam, which anyone can make answer like a vault.
    expect(await read('crv.finance', thin)).toMatchObject({ row: { valueUsd: null, unpriced: 'NO_PRICE' }, totals: { complete: false }, asked: 1 });
    expect(await read('crv.finance', {})).toMatchObject({ row: { valueUsd: null, unpriced: 'SUSPECTED_SPAM' }, totals: { complete: true }, coverage: { suspectedSpamCount: 1 } });
  });

  it('keeps every balance when the market budget refuses, unpriced with the reason, and asks nothing', async () => {
    const cg = market({ [DAI]: '1' }, { native: 3000 }), admit = vi.fn(async () => false);
    const value = await snapshot([evm()], { catalogs: { base: [catalogAssetOf('base', 'DAI', DAI, 18)] }, evm: { base: { native: 5n, balances: { [DAI]: 10n ** 18n } } } },
      { prices: cg.prices, positions: async () => [scan({ ...AAVE, positions: [{ id: 'd', type: 'VARIABLE_DEBT', assets: [asset(DAI, 'DAI', 18, String(10n ** 18n), { oraclePriceUsd: '1.02' })] }] })] }, admit);
    // The debt still has the protocol's own price: better than withholding net for a budget.
    expect(brief(value)).toEqual([['LIQUID', 'ETH', null, 'PRICES_UNAVAILABLE'], ['LIQUID', 'DAI', null, 'PRICES_UNAVAILABLE'], ['DEBT', 'DAI', '1.02', 'PROTOCOL_ORACLE']]);
    expect(value.rows.map(row => row.units)).toEqual(['5', String(10n ** 18n), String(10n ** 18n)]);
    expect(value.totals).toMatchObject({ walletUsd: null, grossUsd: null, debtUsd: '1.02', netUsd: null, complete: false });
    expect(admit).toHaveBeenCalled();
    expect(cg.urls).toEqual([]);
    expect(cg.native).not.toHaveBeenCalled();
  });
});

describe('positions', () => {
  it('values liquidity principal, lists collectable fees apart from gross, and holds an unknown token to the liquidity floor', async () => {
    const odd = tokenAt(0xf3), cg = market({ [DAI]: '1', [odd]: { price: '9999', reserve: '50' } });
    const lp = (id: string, assets: readonly PositionAsset[], collectable: readonly [string, string] | null) => ({ id, type: 'LIQUIDITY' as const, assets, liquidity: { manageable: { ok: false, reason: 'POOL_NOT_VERIFIED' }, collectable } }) as unknown as PositionScan['positions'][number];
    const world: FakeWorld = { prices: feeds({ ETH: '3000', USDC: '1' }), catalogs: { base: [catalogAssetOf('base', 'USDC', BASE_USDC, 6), catalogAssetOf('base', 'DAI', DAI, 18)] }, evm: { base: { balances: { [BASE_USDC]: 1_000_000n } } } };
    const positions = async () => [scan(AAVE), scan({ ...UNISWAP, positions: [lp('7', [asset(DAI, '0xd1', 18, String(20n * 10n ** 18n)), asset(BASE_USDC, 'USDC', 6, '0')], ['0', '2500000']),
      // Anyone can send a position NFT: this one holds a token nobody trades, at an absurd price.
      lp('8', [asset(odd, 'odd', 18, String(10n ** 18n), { recordedOwedUnits: '5' }), asset(BASE_USDC, 'USDC', 6, '1000000')], null)] })];
    const value = await snapshot([evm()], world, { positions, prices: cg.prices });
    // The collect of the first was read: nothing in DAI is an answer. The second one's was not, so only what the protocol recorded is here, and it says so.
    expect(brief(value)).toEqual([['LIQUID', 'USDC', '1.00', 'CHAINLINK'], ['LIQUIDITY', 'DAI', '20.00', 'COINGECKO'], ['LIQUIDITY', 'USDC', '0.00', null], ['COLLECTABLE_FEE', 'DAI', '0.00', null], ['COLLECTABLE_FEE', 'USDC', '2.50', 'CHAINLINK'],
      ['LIQUIDITY', 'odd', null, 'LOW_LIQUIDITY'], ['LIQUIDITY', 'USDC', '1.00', 'CHAINLINK'], ['COLLECTABLE_FEE', 'odd', null, 'LOW_LIQUIDITY']]);
    expect(value.totals).toMatchObject({ walletUsd: '1.00', defiUsd: '21.00', grossUsd: '22.00', netUsd: '22.00' });
    expect(value.rows.filter(row => row.positionId === `${BASE}:Uniswap V3:7`)).toHaveLength(4);
    expect(value.rows.filter(row => row.kind === 'COLLECTABLE_FEE').map(row => row.recorded ?? false)).toEqual([false, false, true]);
  });

  it('shows a Solana lending position with FloFi\'s derived APY and the protocol\'s own ratios, and only its oracle where no market prices the asset', async () => {
    const mint = mintAt(60), ref = { protocol: 'kamino-lend', chain: SOLANA, kind: 'KAMINO_OBLIGATION', positionId: mintAt(61), owner: SOLANA_WALLET } as const;
    const amounts = (aprBps: number | null, address: string) => [{ mint: address, aprBps, units: '1' }];
    const lending = { ref, supplied: amounts(500, mint), borrowed: amounts(-25, SOLANA_USDC), risk: { model: 'KAMINO_LTV', ltvBps: 3000, maxLtvBps: 7000, liquidationLtvBps: 7500 } } as unknown as LendingPositionView;
    const positions = async () => [scan({ ...KAMINO, status: 'PARTIAL', notices: [{ code: 'KAMINO_LEND_DISCOVERY_VANILLA_IDS_ONLY', position: null }], positions: [
      { id: 's', type: 'SUPPLIED', lending, assets: [asset(mint, 'JitoSOL', 9, '1000000000', { oraclePriceUsd: '180.25' })] }, { id: 'd', type: 'VARIABLE_DEBT', lending, assets: [asset(SOLANA_USDC, 'USDC', 6, '50000000')] }] })];
    const value = await snapshot([solana()], { prices: feeds({ SOL: '150', USDC: '1' }), solana: { lamports: 0n } }, { positions });
    expect(brief(value)).toEqual([['SUPPLIED', 'JitoSOL', '180.25', 'PROTOCOL_ORACLE'], ['DEBT', 'USDC', '50.00', 'CHAINLINK']]);
    expect(value.rows.map(row => row.apyPercent)).toEqual(['5.12', '-0.24']);
    // BUILD-FLOFI-UFA-008: a position FloFi only shows says so in each of its rows, and one it can act on says nothing.
    expect(value.rows.some(row => 'readOnly' in row)).toBe(false); const shown = { ...lending, manageable: false } as LendingPositionView, only = async () => [scan({ ...KAMINO, positions: [{ id: 'd', type: 'VARIABLE_DEBT', lending: shown, assets: [asset(SOLANA_USDC, 'USDC', 6, '50000000')] }] })];
    expect((await snapshot([solana()], { prices: feeds({ SOL: '150', USDC: '1' }), solana: { lamports: 0n } }, { positions: only })).rows).toMatchObject([{ kind: 'DEBT', readOnly: true }]);
    expect(value.risk).toEqual([expect.objectContaining({ protocol: 'Kamino Lend', healthFactor: null, ltvBps: 3000, liquidationLtvBps: 7500 })]);
    expect(value.totals).toEqual({ walletUsd: '0.00', defiUsd: '180.25', grossUsd: '180.25', debtUsd: '50.00', netUsd: '130.25', complete: false });
  });

  it('lists what a protocol\'s own program owes a position apart from every total, each token once, and says of each position whether that was read', async () => {
    const [mint, one, two] = [mintAt(63), mintAt(64), mintAt(65)], cg = market({ [mint]: '0.05' });
    const obligation = (positionId: string, rewards: object | undefined) => { const lending = { ref: { protocol: 'kamino-lend', chain: SOLANA, kind: 'KAMINO_OBLIGATION', positionId, owner: SOLANA_WALLET }, supplied: [], borrowed: [], risk: { model: 'NONE' } } as unknown as LendingPositionView;
      return [{ id: `${positionId}:s`, type: 'SUPPLIED' as const, lending, assets: [asset(SOLANA_USDC, 'USDC', 6, '1000000')], ...rewards ? { rewards: rewards as never } : {} }, { id: `${positionId}:d`, type: 'VARIABLE_DEBT' as const, lending, assets: [asset(SOLANA_USDC, 'USDC', 6, '500000')] }]; };
    const items = [{ address: mint, symbol: 'KMNO', decimals: 6, units: '40000000', recorded: true, waiting: true }, { address: SOLANA_USDC, symbol: 'USDC', decimals: 6, units: '0' }];
    const value = await snapshot([solana()], { prices: feeds({ SOL: '150', USDC: '1' }), solana: { lamports: 0n } }, { prices: cg.prices, positions: async () => [scan({ ...KAMINO, positions: [...obligation(one, { state: 'READ', items, observedAt: CHAIN_NOW.toISOString() }), ...obligation(two, undefined)] })] });
    expect(value.rows.filter(row => row.kind === 'REWARD').map(row => [row.asset.symbol, row.units, row.valueUsd, row.recorded ?? false, row.waiting ?? false])).toEqual([['KMNO', '40000000', '2.00', true, true], ['USDC', '0', '0.00', false, false]]);
    expect(value.totals).toMatchObject({ defiUsd: '2.00', grossUsd: '2.00', debtUsd: '1.00', netUsd: '1.00' });
    // The second one came from an API that says nothing of rewards: that is not zero.
    expect(value.rewards?.map(item => [item.positionId.split(':').at(-1), item.code])).toEqual([[one, null], [two, 'REWARDS_NOT_READ']]);
    expect(collectablePart(value)).toEqual({ usd: '2.00', complete: false });
    // Nothing recorded so far, and a pool that says nothing of its fees, are not "nothing to collect".
    const bare = (rows: SnapshotRow[]) => collectablePart({ ...value, rows, rewards: [] }), of = value.rows.find(row => row.kind === 'REWARD')!, { recorded: _left, ...whole } = of, fee = { ...whole, kind: 'COLLECTABLE_FEE' as const, units: '0', valueUsd: '0.00' };
    void _left;
    expect(bare([{ ...of, units: '0', recorded: true }])).toEqual({ usd: null, complete: false }); expect(bare([{ ...whole, units: '0' }])).toEqual({ usd: null, complete: true });
    expect(collectableGaps({ ...value, rows: [{ ...of, units: '0', recorded: true }], rewards: [] }).map(gap => gap.text)).toContain('These positions may have more to collect than FloFi could read: {0}.');
    expect([bare([{ ...of, kind: 'LIQUIDITY' }]).complete, bare([{ ...of, kind: 'LIQUIDITY' }, fee]).complete]).toEqual([false, true]);
  });

  it('asks an Aave market what the account can claim only where it has a position, prices an aToken as its reserve, and never takes a failed read for nothing', async () => {
    const aUsdc = tokenAt(0xf7), asked: unknown[] = [], positions = async () => [scan({ ...AAVE, positions: [{ id: 'a', type: 'SUPPLIED', assets: [asset(BASE_USDC, 'USDC', 6, '1000000')] }] }), scan({ ...AAVE, chain: ETHEREUM, network: 'Ethereum' })];
    const claims = async (rewards: PortfolioSnapshotSeams['rewards']) => snapshot([evm()], { prices: feeds({ ETH: '3000', USDC: '1' }) }, { positions, rewards: rewards! });
    const value = await claims(async (network, owner) => { asked.push([network, owner]); return { ok: true, observedAt: CHAIN_NOW.toISOString(), rewards: [{ address: aUsdc, units: '2500000', decimals: 6, underlying: BASE_USDC }] }; });
    expect(asked).toEqual([['base', EVM_WALLET]]); expect(value.rows.filter(row => row.kind === 'REWARD')).toMatchObject([{ protocol: 'Aave V3', positionId: `${BASE}:Aave V3`, valueUsd: '2.50', asset: { address: aUsdc, symbol: 'aUSDC' }, price: { source: 'CHAINLINK' } }]);
    expect(value.totals.defiUsd).toBe('1.00'); expect(collectablePart(value)).toEqual({ usd: '2.50', complete: true });
    const failed = await claims(async () => { throw new Error('down'); });
    expect(failed.rewards).toEqual([expect.objectContaining({ protocol: 'Aave V3', code: 'AAVE_REWARDS_UNAVAILABLE' })]); expect(collectablePart(failed)).toEqual({ usd: null, complete: false });
    // A market without a rewards contract leaves nothing to miss, and a caller that gave no reader is not one that asked.
    expect((await claims(async () => ({ ok: false, code: 'AAVE_REWARDS_UNSUPPORTED' }))).rewards).toBeUndefined();
  });

  it('takes no market\'s word for a token a pool pays: anyone can open one, pay a token of theirs and send the position', async () => {
    const lure = mintAt(68), cg = market({ [lure]: { price: '900', reserve: '40' } }), position = { id: mintAt(69), type: 'LIQUIDITY', assets: [asset(SOLANA_USDC, 'USDC', 6, '1000000'), asset(mintAt(67), 'odd', 6, '0')], liquidity: { manageable: { ok: false, reason: 'READ_ONLY_PROTOCOL' }, collectable: ['0', '0'] },
      rewards: { state: 'READ', items: [{ address: lure, symbol: 'RICH', decimals: 6, units: '5000000000' }], observedAt: CHAIN_NOW.toISOString() } } as unknown as PositionScan['positions'][number];
    const value = await snapshot([solana()], { prices: feeds({ SOL: '150', USDC: '1' }), solana: { lamports: 0n } }, { prices: cg.prices, positions: async () => [scan({ protocol: 'Raydium CLMM', network: 'Solana', chain: SOLANA, positions: [position] })] });
    expect(value.rows.find(row => row.kind === 'REWARD')).toMatchObject({ unpriced: 'LOW_LIQUIDITY', valueUsd: null }); expect(snapshotGroups(value).collectable).toEqual([]);
  });

  it('BUILD-FLOFI-UFA-002: asks what is held of the proven wallets alone, beside the balances, and a record that does not answer in time is unknown and costs nothing else', async () => {
    const asked: string[] = [], holds = async (owner: { readonly address: string }) => { asked.push(owner.address); return { code: null, held: [{ asset: `base:${BASE_USDC}`, units: '5', sent: '0', operations: 1 }], landed }; };
    let landed: readonly LandedMove[] = [];
    const read = async (more: object) => { const result = await readPortfolioSnapshot({ wallets: [evm(), evm(EVM_OTHER, { verified: false })], env: {}, seams: { limiter: null, now: () => CHAIN_NOW, positions: async () => [], prices: market({}).prices, discovery: { indexer: null }, wallet: { ...worldSeams({ prices: feeds({ USDC: '1' }), catalogs: { base: [catalogAssetOf('base', 'USDC', BASE_USDC, 6, 'STABLECOIN')] }, evm: { base: { balances: { [BASE_USDC]: 9n } } } }), now: () => CHAIN_NOW } }, ...more }); if (!result.ok) throw new Error(result.code); return result.snapshot; };
    // Money that left after the balance was read is still in it, so it is held as maybe gone; what left before is in the balance already, and a bridge's is on its way.
    const at = (ms: number) => new Date(CHAIN_NOW.getTime() + ms).toISOString(), move = (ms: number, more: object = {}) => ({ asset: `base:${BASE_USDC}`, network: 'base', units: '3', at: at(ms), ...more }); landed = [move(5_000), move(-60_000), move(-60_000, { to: 'solana' }), move(5_000, { to: 'solana' })];
    expect((await read({ holds })).holds).toEqual([{ wallet: 0, code: null, held: [{ asset: `base:${BASE_USDC}`, units: '11', sent: '6', operations: 3 }], inTransit: [{ asset: `base:${BASE_USDC}`, units: '3', from: 'base', to: 'solana' }] }]); landed = []; asked.length = 0;
    // An address nobody proved says nothing of what its owner is doing, and neither does a caller who did not ask.
    expect((await read({ holds })).holds).toEqual([{ wallet: 0, code: null, held: [{ asset: `base:${BASE_USDC}`, units: '5', sent: '0', operations: 1 }], inTransit: [] }]); expect(asked).toEqual([EVM_WALLET]);
    expect(await read({})).not.toHaveProperty('holds'); expect(asked).toHaveLength(1); expect((await read({ holds: () => Promise.reject(new Error('down')) })).holds).toEqual([{ wallet: 0, code: 'HOLDS_UNAVAILABLE', held: [], inTransit: [] }]);
  });

  it('values liquidity that was locked for good and counts it in no total; its fees and rewards are the owner\'s', async () => {
    const position = { id: mintAt(66), type: 'LIQUIDITY', locked: true, assets: [asset(SOLANA_USDC, 'USDC', 6, '9000000'), asset(mintAt(67), 'odd', 6, '0')], liquidity: { manageable: { ok: false, reason: 'LIQUIDITY_LOCKED' }, collectable: ['3000000', '0'] }, rewards: { state: 'READ', items: [], observedAt: CHAIN_NOW.toISOString() } } as unknown as PositionScan['positions'][number];
    const value = await snapshot([solana()], { prices: feeds({ SOL: '150', USDC: '1' }), solana: { lamports: 0n } }, { positions: async () => [scan({ protocol: 'Raydium CLMM', network: 'Solana', chain: SOLANA, positions: [position] })] });
    expect(value.rows.find(row => row.kind === 'LIQUIDITY')).toMatchObject({ locked: true, valueUsd: '9.00' }); expect(value.totals).toMatchObject({ defiUsd: '0.00', grossUsd: '0.00' }); expect(value.allocation.byProtocol).toEqual([]);
    expect(collectablePart(value)).toEqual({ usd: '3.00', complete: true });
  });

  it('states the whole rate of a deposit paid rewards into itself (Jupiter Lend Earn) beside its base rate, and adds nothing where there is none', async () => {
    const earn = (rewardsAprBps: number | null) => [scan({ ...KAMINO, protocol: 'Jupiter Lend', positions: [{ id: 'e', type: 'SUPPLIED', assets: [asset(SOLANA_USDC, 'USDC', 6, '5000000')],
      lending: { ref: { protocol: 'jupiter-lend', chain: SOLANA, kind: 'JUPITER_EARN', positionId: mintAt(62), owner: SOLANA_WALLET }, supplied: [{ mint: SOLANA_USDC, aprBps: 300, units: '1', ...rewardsAprBps === null ? {} : { rewardsAprBps } }], borrowed: [], risk: { model: 'NONE' } } as unknown as LendingPositionView }] })];
    const row = async (rewards: number | null) => (await snapshot([solana()], { prices: feeds({ SOL: '150', USDC: '1' }), solana: { lamports: 0n } }, { positions: async () => earn(rewards) })).rows.find(item => item.kind === 'SUPPLIED')!;
    // The figures of the yield market of the same deposit (`yield-service.ts`): 3.00% APR alone, and with 2.00% of rewards.
    expect(await row(200)).toMatchObject({ apyPercent: '3.04', apyRewardedPercent: '5.12' }); for (const none of [0, null]) { const plain = await row(none); expect(plain.apyPercent).toBe('3.04'); expect(plain).not.toHaveProperty('apyRewardedPercent'); }
  });

  it('never prices or asks a market about MOCKED positions, except with a test price', async () => {
    const world = (id: 'chainlink' | 'fixture'): FakeWorld => ({ prices: feeds({ ETH: '3000', USDC: '1' }, id), modes: { base: 'harness' }, evm: { base: { native: 10n ** 18n } } }), cg = market({ [DAI]: '1' }, { native: 1 });
    const positions = async () => [scan({ ...AAVE, provenance: 'MOCKED', positions: [{ id: 'a', type: 'SUPPLIED', assets: [asset(BASE_USDC, 'USDC', 6, '5000000'), asset(DAI, 'DAI', 18, '5')] }] })];
    const live = await snapshot([evm()], world('chainlink'), { positions, prices: cg.prices });
    expect(brief(live).slice(1)).toEqual([['SUPPLIED', 'USDC', null, 'NO_PRICE'], ['SUPPLIED', 'DAI', null, 'NO_PRICE']]);
    const fixture = await snapshot([evm()], world('fixture'), { positions, prices: cg.prices });
    expect(brief(fixture)[1]).toEqual(['SUPPLIED', 'USDC', '5.00', 'FIXTURE']);
    expect([live.mocked, fixture.mocked]).toEqual([true, true]);
    expect(cg.urls).toEqual([]);
  });
});

describe('BUILD-FLOFI-POSITION-GUARDIAN-001: what a watch of the positions needs of them', () => {
  const RANGE = { lower: '2000', upper: '4000', current: '3000', base: 'WETH', quote: 'USDC', full: false }, WETH = '0x4200000000000000000000000000000000000006', ODD = tokenAt(0xf4);
  type Pool = NonNullable<PositionScan['positions'][number]['pool']>;
  const lp = (id: string, assets: readonly PositionAsset[], reserves: Pool['reserves'], input: { readonly collectable?: readonly [string, string] | null; readonly rangeState?: 'IN_RANGE' | 'BELOW_RANGE' } = {}) => ({
    id, type: 'LIQUIDITY' as const, assets, pool: { range: RANGE, reserves },
    liquidity: { manageable: { ok: true }, collectable: null, rangeState: 'IN_RANGE', ...input } }) as unknown as PositionScan['positions'][number];
  const weth = (units: string) => asset(WETH, 'WETH', 18, units), usdc = (units: string) => asset(BASE_USDC, 'USDC', 6, units), ONE = 10n ** 18n;
  const world: FakeWorld = { prices: feeds({ ETH: '3000', USDC: '1' }), evm: { base: { native: ONE, balances: { [BASE_USDC]: 50_000_000n } } },
    catalogs: { base: [catalogAssetOf('base', 'USDC', BASE_USDC, 6, 'STABLECOIN'), catalogAssetOf('base', 'WETH', WETH, 18), catalogAssetOf('base', 'ODD', ODD, 18)] } };

  it('values a pool by what it holds at the prices of the same snapshot, whatever is left on each side of the position, and never counts it as the wallet\'s', async () => {
    const cg = market({ [ODD]: '2' }), positions = async () => [scan(AAVE), scan({ ...UNISWAP, positions: [
      lp('7', [weth(String(ONE)), usdc('0')], [String(1_000n * ONE), '4000000000000'], { rangeState: 'BELOW_RANGE' }), lp('8', [weth('5'), usdc('5')], null),
      lp('9', [asset(ODD, 'ODD', 18, '0'), usdc('1000000')], [String(500n * ONE), '7000000']), lp('10', [asset(tokenAt(0xf5), 'NONE', 18, '0'), usdc('1000000')], ['1', '7000000'])] })];
    const value = await snapshot([evm()], world, { positions, prices: cg.prices }), of = (id: string) => value.rows.filter(row => row.positionId === `${BASE}:Uniswap V3:${id}`);
    // 1,000 WETH at $3,000 and $4,000,000; the empty side of the position is priced for the pool it is in.
    expect(of('7').map(row => [row.kind, row.poolTvlUsd, row.rangeState, row.range])).toEqual(Array(2).fill(['LIQUIDITY', '7000000.00', 'BELOW_RANGE', RANGE]));
    // FloFi verified the pool: anyone can send a position in one it did not.
    expect(of('7').every(row => row.poolVerified === true)).toBe(true);
    expect([of('8'), of('9'), of('10')].map(rows => rows.map(row => row.poolTvlUsd))).toEqual([[null, null], ['1007.00', '1007.00'], [null, null]]);
    expect(value.totals).toMatchObject({ walletUsd: '3050.00', defiUsd: '3002.00', grossUsd: '6052.00' });
    expect(value.rows.filter(row => row.kind === 'LIQUIDITY')).toHaveLength(8);
    // One request, for the two tokens no feed serves.
    expect(cg.urls).toHaveLength(1);
  });

  it('says which deposits back no debt, and keeps silent where one does', async () => {
    const deposit = (id: string, collateralEnabled: boolean | null | undefined) => ({ id, type: 'SUPPLIED' as const, apyPercent: '4', ...collateralEnabled === undefined ? {} : { collateralEnabled },
      assets: [asset(BASE_USDC, 'USDC', 6, '1000000')] });
    const value = await snapshot([evm()], world, { positions: async () => [scan({ ...AAVE, positions: [deposit('a', true), deposit('b', false), deposit('c', null), deposit('d', undefined)] })] });
    expect(value.rows.filter(row => row.kind === 'SUPPLIED').map(row => 'collateral' in row ? row.collateral : 'BACKS')).toEqual(['BACKS', false, null, 'BACKS']);
  });

  it('carries a liquidated position and an old price beside the totals they leave incomplete', async () => {
    const JUPITER = { protocol: 'Jupiter Lend', network: 'Solana', chain: SOLANA } as const, address = mintAt(63), key = `${SOLANA}:jupiter-lend:JUPITER_VAULT:${address}`, notice = { code: 'JUPITER_LEND_POSITION_LIQUIDATED', position: address };
    const lending = { ref: { protocol: 'kamino-lend', chain: SOLANA, kind: 'KAMINO_OBLIGATION', positionId: mintAt(61), owner: SOLANA_WALLET },
      supplied: [{ mint: SOLANA_USDC, aprBps: 1, units: '1' }], borrowed: [{ mint: SOLANA_USDC, aprBps: 1, units: '1' }],
      risk: { model: 'KAMINO_LTV', ltvBps: null, maxLtvBps: null, liquidationLtvBps: null, unread: 'KAMINO_PRICES_STALE' } } as unknown as LendingPositionView;
    const kamino = scan({ ...KAMINO, positions: [{ id: 'd', type: 'VARIABLE_DEBT', lending, assets: [asset(SOLANA_USDC, 'USDC', 6, '1')] }] });
    const read = (jupiter: Partial<PositionScan>) => snapshot([solana()], { prices: feeds({ SOL: '150', USDC: '1' }), solana: { lamports: 0n } },
      { positions: async () => [kamino, scan({ ...JUPITER, status: 'PARTIAL', ...jupiter })] });
    const value = await read({ notices: [notice, { code: 'SOLANA_LENDING_RATES_UNAVAILABLE', position: null }], liquidated: [key] }), of = (from: typeof value) => from.coverage.protocols.find(item => item.protocol === 'Jupiter Lend')!;
    expect(value.liquidated).toEqual([{ wallet: 0, network: 'solana', protocol: 'Jupiter Lend', positionId: key }]);
    expect(value.risk).toEqual([expect.objectContaining({ protocol: 'Kamino Lend', ltvBps: null, liquidationLtvBps: null, unread: 'KAMINO_PRICES_STALE' })]);
    // Every position it found is said, and what is left of the liquidated one is in no total.
    expect(of(value)).toEqual({ wallet: 0, network: 'solana', protocol: 'Jupiter Lend', status: 'PARTIAL', observedAt: CHAIN_NOW.toISOString(), debtUnknown: true, accounted: true });
    expect(value.totals).toMatchObject({ debtUsd: null, netUsd: null, complete: false });
    // Anything else it left out may be a position: another vault, an address nobody carried, a class that was not searched.
    const others: Partial<PositionScan>[] = [{ notices: [notice, { code: 'JUPITER_LEND_VAULT_NOT_SUPPORTED', position: mintAt(64) }], liquidated: [key] }, { notices: [notice] },
      { notices: [{ code: 'KAMINO_LEND_DISCOVERY_VANILLA_IDS_ONLY', position: null }] }, {}];
    for (const other of others) expect(of(await read(other)), JSON.stringify(other)).not.toHaveProperty('accounted');
    expect(await read({ status: 'COMPLETE' })).not.toHaveProperty('liquidated');
    // A pool scan has no notices: it says itself what it accounted for.
    const pools = async (patch: Partial<PositionScan>) => (await snapshot([solana()], { prices: feeds({ SOL: '150', USDC: '1' }), solana: { lamports: 0n } },
      { positions: async () => [scan({ protocol: 'Orca Whirlpools', network: 'Solana', chain: SOLANA, status: 'PARTIAL', ...patch })] })).coverage.protocols.find(item => item.protocol === 'Orca Whirlpools')!;
    expect(await pools({ accounted: true })).toMatchObject({ status: 'PARTIAL', accounted: true });
    expect(await pools({ otherPools: true })).toEqual(expect.objectContaining({ status: 'PARTIAL', otherPools: true }));
    expect(await pools({ otherPools: true })).not.toHaveProperty('accounted');
    expect(await pools({})).not.toHaveProperty('accounted');
  });

  describe('the positions alone', () => {
    const debt = { id: 'c', type: 'VARIABLE_DEBT' as const, apyPercent: '6.1', assets: [asset(DAI, 'DAI', 18, String(200n * ONE), { oraclePriceUsd: '1.01' })] };
    const own = async (): Promise<readonly PositionScan[]> => [scan({ ...AAVE, risk: { healthFactor: '1804299999999999999', liquidationThresholdBps: '7800', ltvBps: 4321 },
        positions: [{ id: 'a', type: 'SUPPLIED', apyPercent: '1.5', assets: [weth(String(ONE))] }, debt] }),
      scan({ ...UNISWAP, positions: [lp('7', [weth(String(ONE)), usdc('1000000')], [String(ONE), '1000000'], { collectable: ['0', '2500000'] }), lp('9', [asset(ODD, 'ODD', 18, String(ONE)), usdc('0')], [String(ONE), '1'])] })];
    const alone = async (wallets: readonly SnapshotWallet[], seams: PortfolioSnapshotSeams, options: { readonly admit?: () => Promise<boolean> } = {}) =>
      readPortfolioSnapshot({ wallets, env: {}, parts: 'POSITIONS', seams: { now: () => CHAIN_NOW, ...seams }, ...options });
    it('reads no balance, asks no indexer and no market, takes no slot of the balances, and values what a feed or a protocol prices', async () => {
      const log: NonNullable<FakeWorld['log']> = [], cg = market({ [ODD]: '2', [DAI]: '9' }), indexer = vi.fn(async () => ({ tokenBalances: [] })), admit = vi.fn(async () => true);
      const limiter = createAdmissionLimiter({ windowMs: 60_000, maxConcurrent: 1, maxPerWindow: 60 });
      const taken = limiter.acquire()!, result = await alone([evm()], { limiter, slotWaitMs: 0, wallet: worldSeams({ ...world, log }), positions: own, prices: cg.prices, discovery: { indexer } }, { admit });
      taken();
      if (!result.ok) throw new Error(result.code);
      const { snapshot: value } = result;
      expect([log, cg.urls, indexer.mock.calls, admit.mock.calls]).toEqual([[], [], [], []]);
      expect(brief(value)).toEqual([['SUPPLIED', 'WETH', '3000.00', 'CHAINLINK'], ['DEBT', 'DAI', '202.00', 'PROTOCOL_ORACLE'], ['LIQUIDITY', 'WETH', '3000.00', 'CHAINLINK'],
        ['LIQUIDITY', 'USDC', '1.00', 'CHAINLINK'], ['COLLECTABLE_FEE', 'WETH', '0.00', null], ['COLLECTABLE_FEE', 'USDC', '2.50', 'CHAINLINK'],
        ['LIQUIDITY', 'ODD', null, 'PRICES_UNAVAILABLE'], ['LIQUIDITY', 'USDC', '0.00', null]]);
      expect(value.rows.map(row => row.poolTvlUsd)).toEqual([undefined, undefined, '3001.00', '3001.00', undefined, undefined, null, null]);
      expect(value.risk).toMatchObject([{ healthFactor: '1.8042', ltvBps: 4321 }]);
      // It says nothing of the wallet around them, so it states no gross, no net and no share.
      expect(value).toMatchObject({ parts: 'POSITIONS', totals: { walletUsd: null, grossUsd: null, netUsd: null, debtUsd: '202.00', complete: false },
        allocation: { byNetwork: [], byAsset: [], byProtocol: [], byWallet: [] }, coverage: { networks: [], protocols: [{ protocol: 'Aave V3', status: 'COMPLETE' }, { protocol: 'Uniswap V3' }] } });
    });
    it('says what a side without a price is worth in its own pool, only where FloFi verified the pool and never more than the pool could pay', async () => {
      const cb = (units: string) => asset(CBBTC, 'cbBTC', 8, units), deep: Pool['reserves'] = [String(1_000n * ONE), '3000000000'], thin: Pool['reserves'] = [String(ONE / 1_000n), '3000000000'];
      const side = (id: string, assets: readonly PositionAsset[], reserves: Pool['reserves'], currentPrice: string | null, input: object = {}) => { const position = lp(id, assets, reserves); return { ...position, liquidity: { ...position.liquidity, currentPrice, ...input } } as typeof position; };
      const pools = [side('1', [weth('0'), cb('10000000')], deep, '30', { collectable: ['0', '1000000'] }), side('2', [cb('10000000'), weth('0')], [deep[1], deep[0]], '0.033333333'), side('3', [weth('0'), cb('3')], deep, '30'),
        // Anyone can open the pool of two listed tokens that nobody uses, at any price: what is in it is all it could pay.
        side('4', [weth('0'), cb('1')], thin, '900000000'), side('5', [weth('0'), cb('10000000')], deep, '30', { manageable: { ok: false, reason: 'POOL_NOT_VERIFIED' } }),
        side('6', [weth('0'), cb('10000000')], null, '30'), side('7', [weth('0'), cb('10000000')], deep, null), side('8', [weth(String(ONE)), usdc('5')], [String(ONE), '1'], '0.0003')];
      const of = async (wallet: SnapshotWallet, scans: readonly PositionScan[], prices: ReturnType<typeof feeds>) => {
        const result = await alone([wallet], { wallet: worldSeams({ ...world, prices }), positions: async () => scans, prices: market({}).prices });
        if (!result.ok) throw new Error(result.code);
        return result.snapshot;
      };
      const value = await of(evm(), [scan({ ...UNISWAP, positions: pools })], feeds({ ETH: '3000', USDC: '1' })), cbBTC = value.rows.filter(row => row.asset.symbol === 'cbBTC');
      // 0.1 at 30 WETH each, in both orders of a pool; its fee; dust; what the thin pool holds of WETH; and nothing where the pool is not verified or was not read.
      expect(cbBTC.map(row => [row.positionId!.split(':').at(-1), row.kind, row.poolValueUsd ?? null])).toEqual([['1', 'LIQUIDITY', '9000.00'], ['1', 'COLLECTABLE_FEE', '900.00'], ['2', 'LIQUIDITY', '9000.00'], ['3', 'LIQUIDITY', '0.00'],
        ['4', 'LIQUIDITY', '3.00'], ['5', 'LIQUIDITY', null], ['6', 'LIQUIDITY', null], ['7', 'LIQUIDITY', null]]);
      // It is no price: the row still has none, no total counts it, and a side with a price says nothing of the kind.
      expect(cbBTC.every(row => row.valueUsd === null && row.price === null && row.unpriced === 'PRICES_UNAVAILABLE')).toBe(true);
      expect(value.totals.defiUsd).toBe('3000.00');
      expect(value.rows.filter(row => row.asset.symbol !== 'cbBTC').some(row => 'poolValueUsd' in row)).toBe(false);
      // Orca states USDC per SOL. The feed of USDC did not answer.
      const orca = scan({ protocol: 'Orca Whirlpools', network: 'Solana', chain: SOLANA, positions: [side('9', [asset('So11111111111111111111111111111111111111112', 'SOL', 9, '0'), asset(SOLANA_USDC, 'USDC', 6, '50000000')], ['9000000000', '1'], '150')] });
      expect((await of(solana(), [orca], feeds({ SOL: '150' }))).rows.map(row => [row.asset.symbol, row.valueUsd, row.poolValueUsd ?? null])).toEqual([['SOL', '0.00', null], ['USDC', null, '50.00']]);
    });
    it('counts a registered dollar coin as one dollar there, and does not call small what only the pool’s own size limits', async () => {
      const USDG = '0x5fc5360d0400a0fd4f2af552add042d716f1d168', STOCK = '0x7777777777777777777777777777777777777777', chain = 'eip155:4663', stock = (units: string) => asset(STOCK, 'TSLA', 18, units), usdg = (units: string) => asset(USDG, 'USDG', 6, units);
      const side = (id: string, assets: readonly PositionAsset[], reserves: Pool['reserves'], currentPrice: string) => { const position = lp(id, assets, reserves); return { ...position, id: `${chain}:uniswap-v3:${id}`, liquidity: { ...position.liquidity, currentPrice } } as typeof position; };
      const of = async (positions: readonly ReturnType<typeof side>[], on: { readonly network: string; readonly chain: string }) => { const result = await alone([evm()], { wallet: worldSeams(world), positions: async () => [scan({ ...UNISWAP, ...on, positions })], prices: market({}).prices }); if (!result.ok) throw new Error(result.code); return result.snapshot; };
      // Uniswap states the price as token0 for one token1: 400 USDG for one share, in a pool that holds 100,000 USDG.
      const value = await of([side('1', [usdg('25000000'), stock(String(ONE / 2n))], ['100000000000', String(250n * ONE)], '400'), side('2', [usdg('0'), stock(String(ONE))], ['100000000000', String(250n * ONE)], '400')], { network: 'Robinhood Chain', chain });
      expect(value.rows.map(row => [row.asset.symbol, row.valueUsd, row.poolValueUsd ?? null])).toEqual([['USDG', null, '25.00'], ['TSLA', null, '200.00'], ['USDG', '0.00', null], ['TSLA', null, '400.00']]);
      // It is no price: no total counts it, and what the pool holds has no value either.
      expect(value.rows.every(row => row.price === null && row.poolTvlUsd !== undefined && row.poolTvlUsd === null)).toBe(true); expect(value.totals.defiUsd).not.toBe('625.00');
      // 0.1 cbBTC at 30 WETH each in a pool that holds 0.0001 WETH: nobody knows what it is worth. 3 units of it are small whatever the pool holds.
      const thin = await of([side('4', [weth('0'), asset(CBBTC, 'cbBTC', 8, '10000000')], [String(ONE / 10_000n), '3000000000'], '30'), side('5', [weth('0'), asset(CBBTC, 'cbBTC', 8, '3')], [String(ONE / 10_000n), '3000000000'], '30')], { network: 'Base', chain: UNISWAP.chain });
      expect(thin.rows.filter(row => row.asset.symbol === 'cbBTC').map(row => row.poolValueUsd ?? null)).toEqual([null, '0.00']);
    });
    it('is as quiet on Solana, where the scan reads the token accounts it needs by itself', async () => {
      const log: NonNullable<FakeWorld['log']> = [], cg = market({}), indexer = vi.fn(async () => ({}));
      const kamino = scan({ ...KAMINO, positions: [{ id: mintAt(61), type: 'SUPPLIED', apyPercent: '4', assets: [asset(SOLANA_USDC, 'USDC', 6, '5000000')] }] });
      const wallet = worldSeams({ prices: feeds({ SOL: '150', USDC: '1' }), solana: { lamports: 7n }, log });
      const result = await alone([solana()], { wallet, positions: async () => [kamino], prices: cg.prices, discovery: { indexer } });
      expect(result).toMatchObject({ ok: true, snapshot: { parts: 'POSITIONS', rows: [{ kind: 'SUPPLIED', network: 'solana', valueUsd: '5.00', price: { source: 'CHAINLINK' } }],
        coverage: { networks: [], protocols: [{ protocol: 'Kamino Lend', status: 'COMPLETE' }] } } });
      expect([log, cg.urls, indexer.mock.calls]).toEqual([[], [], []]);
    });
    it('finds the same positions and risks as the whole read', async () => {
      const whole = await snapshot([evm()], world, { positions: own, prices: market({ [ODD]: '2' }).prices }), part = await alone([evm()], { wallet: worldSeams(world), positions: own, prices: market({}).prices });
      if (!part.ok) throw new Error(part.code);
      const identity = (rows: typeof whole.rows) => rows.filter(row => row.positionId !== null).map(row => [row.kind, row.network, row.positionId, row.asset.key, row.units, row.apyPercent, row.rangeState]);
      expect(identity(part.snapshot.rows)).toEqual(identity(whole.rows));
      expect([part.snapshot.risk, part.snapshot.coverage.protocols]).toEqual([whole.risk, whole.coverage.protocols]);
      expect(whole).not.toHaveProperty('parts');
    });
    it('keeps an unproven wallet\'s positions unread, and asks the same gate as the balances whether a network that did not answer is served', async () => {
      const positions = vi.fn(own), unproven = await alone([evm(EVM_WALLET, { verified: false })], { wallet: worldSeams(world), positions });
      expect(positions).not.toHaveBeenCalled();
      expect(unproven).toMatchObject({ ok: true, snapshot: { rows: [], coverage: { protocols: [{ network: 'base', protocol: 'Aave V3', status: 'WALLET_UNVERIFIED' }, { network: 'base', protocol: 'Uniswap V3', status: 'WALLET_UNVERIFIED' }] } } });
      const off = { status: 'NETWORK_UNAVAILABLE' as const, observedAt: null, provenance: null };
      const scans = [scan({ ...AAVE, ...off }), scan({ ...AAVE, network: 'Ethereum', chain: ETHEREUM, ...off }), scan({ ...AAVE, network: 'Arbitrum One', chain: 'eip155:42161', ...off })];
      const served = await alone([evm()], { wallet: worldSeams({ ...world, modes: { 'arbitrum-one': 'fail' } }), positions: async () => scans });
      // Base is served, so its protocol is a gap; Ethereum is off; the gate of Arbitrum did not answer, so it may be served.
      expect(served.ok && served.snapshot.coverage.protocols.map(item => [item.network, item.status, item.notServed ?? false])).toEqual([['base', 'UNSUPPORTED', true], ['ethereum', 'UNSUPPORTED', false], ['arbitrum-one', 'UNSUPPORTED', true]]);
    });
    it('waits for a slot of the scans as long as it is told, without giving up the time to read, and then says that it is busy', async () => {
      const waiting: (() => void)[] = [];
      aave.read = async () => { await new Promise<void>(resolve => { waiting.push(resolve); }); return { ok: false, code: 'ETHEREUM_MAINNET_NOT_ENABLED' }; };
      try {
        const [a, b, c, d] = evmWallets(4, 0xd100), seams = { wallet: worldSeams(world) }, first = [alone([a!], seams), alone([b!], seams)];
        await vi.waitFor(() => { expect(waiting.length).toBeGreaterThanOrEqual(6); });
        // Both slots of the process are taken.
        expect(await alone([c!], { ...seams, slotWaitMs: 0 })).toEqual({ ok: false, code: 'PORTFOLIO_BUSY' });
        const patient = alone([d!], { ...seams, slotWaitMs: 5_000, budgetMs: 3_000 });
        await new Promise(resolve => { setTimeout(resolve, 300); });
        const release = setInterval(() => { for (const resolve of waiting.splice(0)) resolve(); }, 20);
        try { expect((await Promise.all([...first, patient])).map(result => result.ok)).toEqual([true, true, true]); } finally { clearInterval(release); }
      } finally { aave.read = null; }
    });
  });
});

describe('authorization, isolation and coverage', () => {
  it('reads an unproven wallet\'s balances only: no position read, WALLET_UNVERIFIED for each protocol, net withheld', async () => {
    const positions = vi.fn(async () => []);
    const value = await snapshot([evm(EVM_WALLET, { verified: false })], { prices: feeds({ ETH: '3000' }), evm: { base: { native: 10n ** 18n } } }, { positions });
    expect(positions).not.toHaveBeenCalled();
    // Only the networks this deployment enables are listed.
    expect(value.coverage.protocols).toEqual([{ wallet: 0, network: 'base', protocol: 'Aave V3', status: 'WALLET_UNVERIFIED', observedAt: null, debtUnknown: true },
      { wallet: 0, network: 'base', protocol: 'Uniswap V3', status: 'WALLET_UNVERIFIED', observedAt: null }]);
    expect(value.totals).toEqual({ walletUsd: '3000.00', defiUsd: null, grossUsd: '3000.00', debtUsd: null, netUsd: null, complete: false });
  });

  it('isolates a failed network, a gate that could not answer and a failed position read; a network that is off is none of them', async () => {
    const positions = async (wallet: PositionWallet): Promise<readonly PositionScan[]> => { if (wallet.address === EVM_OTHER) throw new Error('POSITION_SCAN_BROKEN'); return [scan(AAVE), scan({ ...AAVE, network: 'Ethereum', chain: ETHEREUM, status: 'NETWORK_UNAVAILABLE', observedAt: null, provenance: null })]; };
    const value = await snapshot([evm(), evm(EVM_OTHER)], { prices: feeds({ ETH: '3000' }), modes: { 'arbitrum-one': 'fail' }, evm: { base: { native: 10n ** 18n }, ethereum: { fail: true } } }, { positions });
    expect(value.coverage.networks.filter(network => network.wallet === 0).map(network => [network.network, network.status, network.code])).toEqual([['ethereum', 'UNAVAILABLE', 'PUBLIC_RPC_UNAVAILABLE'], ['base', 'COMPLETE', 'DISCOVERY_NOT_CONFIGURED'],
      ['arbitrum-one', 'UNAVAILABLE', 'PORTFOLIO_NETWORK_GATE_UNAVAILABLE'], ['robinhood', 'NOT_ENABLED', 'NETWORK_NOT_ENABLED'], ...whereAvalanche(['avalanche', 'NOT_ENABLED', 'NETWORK_NOT_ENABLED'])]);
    expect(value.coverage.protocols.filter(protocol => protocol.wallet === 0).map(protocol => [protocol.network, protocol.status])).toEqual([['base', 'COMPLETE'], ['ethereum', 'UNSUPPORTED']]);
    expect(new Set(value.coverage.protocols.filter(protocol => protocol.wallet === 1).map(protocol => protocol.status))).toEqual(new Set(['UNAVAILABLE']));
    expect(value.totals).toMatchObject({ walletUsd: '6000.00', netUsd: null, complete: false });
  });

  it('BUILD-FLOFI-AVALANCHE-001: a network its reader does not serve leaves no row, total, risk or gap, even when it fails', async () => {
    const positions = async (): Promise<readonly PositionScan[]> => [scan(AAVE), scan({ ...AAVE, network: 'Ethereum', chain: ETHEREUM, status: 'UNAVAILABLE', observedAt: null, positions: [] })];
    const world: FakeWorld = { prices: feeds({ ETH: '3000' }), evm: { base: { native: 10n ** 18n }, ethereum: { native: 2n * 10n ** 18n } } }, read = (without?: readonly string[]) => readPortfolioSnapshot({ wallets: [evm()], env: {}, ...without ? { without } : {},
      seams: { limiter: null, now: () => CHAIN_NOW, positions, prices: market({}).prices, discovery: { indexer: null }, wallet: worldSeams(world) } });
    const all = await read(), some = await read(['ethereum']); if (!all.ok || !some.ok) throw new Error('read');
    expect(all.snapshot.totals).toMatchObject({ walletUsd: '9000.00', complete: false }); expect(some.snapshot.totals).toMatchObject({ walletUsd: '3000.00', complete: true });
    expect(JSON.stringify([some.snapshot.rows, some.snapshot.coverage, some.snapshot.risk, some.snapshot.allocation])).not.toContain('ethereum'); expect((await read([]))).toEqual(all);
  });

  it('a network that did not answer in time costs every wallet that network only, however many wallets there are', async () => {
    const wallets = [...evmWallets(5, 0xa100), solana()];
    const value = await snapshot(wallets, { prices: feeds({ ETH: '3000', SOL: '150' }), evm: { ethereum: { never: true }, base: { native: 10n ** 18n } }, solana: { lamports: 10n ** 9n }, budgetMs: 60_000 }, { budgetMs: 400 });
    const statuses = (network: string) => value.coverage.networks.filter(item => item.network === network).map(item => [item.status, item.code]);
    expect(statuses('ethereum')).toEqual(Array(5).fill(['UNAVAILABLE', 'PORTFOLIO_READ_TIMEOUT']));
    expect(statuses('base')).toEqual(Array(5).fill(['COMPLETE', 'DISCOVERY_NOT_CONFIGURED']));
    // The networks this deployment does not enable said so at once: an outage beside them does not make them one.
    expect(statuses('robinhood')).toEqual(Array(5).fill(['NOT_ENABLED', 'NETWORK_NOT_ENABLED']));
    expect(statuses('solana')).toEqual([['COMPLETE', null]]);
    expect(value.totals).toMatchObject({ walletUsd: '15150.00', complete: false });
  });

  describe('the real position scans', () => {
    afterEach(() => { aave.read = null; });
    const supplied = (chain: string) => ({ ok: true, value: { chain, provenance: 'PUBLIC_MAINNET', observedAt: CHAIN_NOW.toISOString(), unlisted: [], unlistedEmpty: [],
      account: { collateralBase: '100000000000', debtBase: '0', healthFactor: '0', liquidationThresholdBps: '0' }, reserves: [{ asset: BASE_USDC, symbol: 'USDC', decimals: 6, listed: true, verified: true, complete: true, price: '100000000',
        supplyApyPercent: 4.1, borrowApyPercent: 5, wallet: { balance: '0', supplied: '1000000000', debt: '0', collateralEnabled: true } }] } });
    const real = async (wallets: readonly SnapshotWallet[], world: FakeWorld, seams: Omit<PortfolioSnapshotSeams, 'wallet'> = {}) => {
      const result = await readPortfolioSnapshot({ wallets, env: {}, seams: { limiter: null, now: () => CHAIN_NOW, prices: market({}).prices, discovery: { indexer: null }, ...seams, wallet: worldSeams(world) } });
      if (!result.ok) throw new Error(result.code);
      return result.snapshot;
    };

    it('a protocol that hangs costs every wallet that protocol only: six wallets take turns on two scan slots', async () => {
      aave.read = async chain => chain === ETHEREUM ? new Promise(() => undefined) : chain === BASE ? supplied(chain) : { ok: false, code: 'ARBITRUM_MAINNET_NOT_ENABLED' };
      const value = await real(evmWallets(6, 0xb100), { prices: feeds({ ETH: '3000', USDC: '1' }), evm: { base: { native: 0n }, ethereum: { native: 0n } } }, { budgetMs: 900 });
      const lending = (network: string) => value.coverage.protocols.filter(item => item.protocol === 'Aave V3' && item.network === network).map(item => item.status);
      expect(lending('ethereum')).toEqual(Array(6).fill('UNAVAILABLE'));
      expect(lending('base')).toEqual(Array(6).fill('COMPLETE'));
      expect(value.totals).toMatchObject({ defiUsd: '6000.00', grossUsd: '6000.00', debtUsd: null, netUsd: null, complete: false });
    });

    it('a lending protocol this deployment switched off, on a network it reads, withholds the debt and the net: the wallet\'s debt and deposit tokens are in no row', async () => {
      const reserve = AAVE_V3_MARKETS.find(item => item.chain === BASE)!.reserves.find(item => item.asset === BASE_USDC)!, balances = { [BASE_USDC]: 1_000_000_000n, [reserve.variableDebtToken]: 900_000_000n };
      const world: FakeWorld = { prices: feeds({ USDC: '1', SOL: '150' }), catalogs: { base: [catalogAssetOf('base', 'USDC', BASE_USDC, 6)] }, evm: { base: { balances } },
        solana: { lamports: 10n ** 9n, mints: Object.fromEntries(JUPITER_LEND_MAINNET.markets.flatMap(item => item.product === 'JUPITER_EARN' ? [[item.fTokenMint, { amount: 10_000_000_000n, decimals: 6 }]] : []).slice(0, 1)) } };
      const discovery = { indexer: async () => ({ tokenBalances: Object.keys(balances).map(contractAddress => ({ contractAddress, tokenBalance: '0x1' })) }) };
      const borrower = await real(evmWallets(1, 0xc100), world, { discovery });
      expect(brief(borrower)).toEqual([['LIQUID', 'USDC', '1000.00', 'CHAINLINK']]);
      expect(borrower.totals).toEqual({ walletUsd: '1000.00', defiUsd: null, grossUsd: '1000.00', debtUsd: null, netUsd: null, complete: false });
      const coverage = (value: typeof borrower) => value.coverage.protocols.filter(item => item.notServed).map(item => [item.network, item.protocol, item.status, item.debtUnknown ?? false]);
      // Only on the network whose balances were read: on one that is off altogether, or without an Aave market, nothing was left out.
      expect(coverage(borrower)).toEqual([['base', 'Aave V3', 'UNSUPPORTED', true], ['base', 'Uniswap V3', 'UNSUPPORTED', false]]);
      const depositor = await real([solana()], world);
      expect(brief(depositor)).toEqual([['LIQUID', 'SOL', '150.00', 'CHAINLINK']]);
      expect(depositor.totals).toEqual({ walletUsd: '150.00', defiUsd: null, grossUsd: '150.00', debtUsd: null, netUsd: null, complete: false });
      expect(coverage(depositor)).toEqual([['solana', 'Orca Whirlpools', 'UNSUPPORTED', false], ['solana', 'Raydium CLMM', 'UNSUPPORTED', false], ['solana', 'Kamino Lend', 'UNSUPPORTED', true], ['solana', 'Jupiter Lend', 'UNSUPPORTED', true]]);
    });
  });

  it('never calls a wallet worth zero when the tokens outside the catalog could not be looked for or named', async () => {
    const withheld = { walletUsd: null, grossUsd: null, netUsd: null, complete: false };
    const indexer = async () => { throw new Error('DISCOVERY_PROVIDER_UNAVAILABLE'); };
    const outage = await snapshot([evm()], { evm: { base: { balances: { [FOUND]: 10n ** 24n } } } }, { positions: async () => [scan(AAVE)], discovery: { indexer } });
    expect(outage.totals).toMatchObject(withheld);
    expect(outage.coverage.networks.find(network => network.network === 'base')).toMatchObject({ status: 'COMPLETE', discovery: 'UNAVAILABLE', code: 'DISCOVERY_PROVIDER_UNAVAILABLE' });
    // Solana: the chain already said that the wallet holds two mints outside the list, and only their identification failed.
    const world: FakeWorld = { solana: { lamports: 0n, mints: { [mintAt(30)]: { amount: 5_000_000n, decimals: 6 }, [mintAt(31)]: { amount: 9n, decimals: 6 } } } }, closed = worldSeams(world), rpc = closed.solanaRpc!('live');
    const wallet: WalletPortfolioSeams = { ...closed, solanaRpc: () => async (method, params) => { if (method === 'getMultipleAccounts' && (params[0] as string[]).includes(mintAt(30))) throw new Error('SOLANA_RPC_UNAVAILABLE'); return rpc(method, params); } };
    const unnamed = await readPortfolioSnapshot({ wallets: [solana()], env: {}, seams: { limiter: null, now: () => CHAIN_NOW, positions: async () => [scan(KAMINO)], prices: market({}).prices, wallet } });
    expect(unnamed).toMatchObject({ ok: true, snapshot: { totals: withheld, coverage: { networks: [{ network: 'solana', status: 'COMPLETE', discovery: 'UNAVAILABLE' }] } } });
  });

  it('says which part of a balance its issuer froze, for a listed coin and for one only the chain knows', async () => {
    const world: FakeWorld = { solana: { lamports: 0n, mints: { [SOLANA_USDC]: { amount: 5_000_000n, decimals: 6 }, [mintAt(30)]: { amount: 7n, decimals: 6 }, [mintAt(31)]: { amount: 9n, decimals: 6 } } } }, closed = worldSeams(world), rpc = closed.solanaRpc!('live');
    // The state of an SPL token account is its byte 108: 1 initialized, 2 frozen. Every account but the last is frozen here.
    type Entry = { account: { data: [string, string] } };
    const freeze = (entry: Entry, index: number, all: readonly Entry[]): Entry => { if (index === all.length - 1) return entry; const data = Buffer.from(entry.account.data[0], 'base64'); data[108] = 2; return { ...entry, account: { ...entry.account, data: [data.toString('base64'), 'base64'] } }; };
    const wallet: WalletPortfolioSeams = { ...closed, solanaRpc: () => async (method, params) => { const read = await rpc(method, params); return method === 'getTokenAccountsByOwner' ? { ...read as object, value: (read as { value: Entry[] }).value.map(freeze) } : read; } };
    const result = await readPortfolioSnapshot({ wallets: [solana()], env: {}, seams: { limiter: null, now: () => CHAIN_NOW, positions: async () => [], prices: market({}).prices, wallet } });
    expect(result.ok && result.snapshot.rows.map(row => [row.asset.address, row.units, row.frozenUnits, row.catalog])).toEqual([[SOLANA_USDC, '5000000', '5000000', true], [mintAt(30), '7', '7', false], [mintAt(31), '9', undefined, false]]);
  });
  it('reads a proven Bitcoin address with the BTC feed, and never an unproven one', async () => {
    const address = 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4', stats = (funded: number) => ({ funded_txo_sum: funded, spent_txo_sum: 0 });
    const get = vi.fn(async (path: string) => path.endsWith('/txs') ? '[]' : JSON.stringify({ address, chain_stats: stats(150_000_000), mempool_stats: stats(5) }));
    const bitcoin = { indexers: [{ name: 'fixture', get }] }, wallet = (verified: boolean): SnapshotWallet => ({ namespace: 'bip122', address, verified, origin: 'ACCOUNT' });
    const value = await snapshot([wallet(true)], { prices: feeds({ BTC: '90000' }) }, { bitcoin });
    expect(value.rows).toEqual([expect.objectContaining({ network: 'bitcoin', kind: 'LIQUID', units: '150000000', valueUsd: '135000.00', price: { usd: '90000', source: 'CHAINLINK', observedAt: PRICED_AT }, asset: expect.objectContaining({ group: 'BTC', decimals: 8 }) })]);
    expect(value.totals).toMatchObject({ grossUsd: '135000.00', netUsd: '135000.00', complete: true });
    // BUILD-BITCOIN-WALLET-005 (P07): the mempool's part is stated beside it, in no figure; what can be spent is not read here.
    expect(value.bitcoin).toEqual([{ wallet: 0, confirmedSats: '150000000', pendingSats: '5', spendableSats: null, reservedSats: null, protectedSats: null, observedAt: expect.any(String), code: 'BITCOIN_SPENDABLE_NOT_READ' }]);
    get.mockClear();
    const unproven = await snapshot([wallet(false)], { prices: feeds({ BTC: '90000' }) }, { bitcoin });
    expect(get).not.toHaveBeenCalled();
    expect(unproven).toMatchObject({ rows: [], totals: { walletUsd: null, grossUsd: null, complete: false }, coverage: { networks: [{ network: 'bitcoin', status: 'UNAVAILABLE', code: 'WALLET_UNVERIFIED' }], protocols: [] } });
    // Without a BTC feed the balance is there and has no value: no other source stands in for it.
    expect((await snapshot([wallet(true)], { prices: feeds({ ETH: '1' }) }, { bitcoin })).rows[0]).toMatchObject({ units: '150000000', valueUsd: null, unpriced: 'NO_PRICE' });
    expect(BITCOIN_MAINNET).toMatch(/^bip122:/);
  });

  it('reads a Bitcoin balance again once an operation of its address settled', async () => {
    const address = 'bc1qrp33g0q5c5txsp9arysrx4k6zdkfs4nce4xj0gdcccefvpysxf3qccfmv3';
    let funded = 150_000_000, asked = 0;
    // The deployment's own reader: the balance is held for this process, so only `settled` may ask again within its 30 s.
    vi.stubGlobal('fetch', async (url: string | URL) => { asked++; return new Response(String(url).endsWith('/txs') ? '[]' : JSON.stringify({ address, chain_stats: { funded_txo_sum: funded, spent_txo_sum: 0 },
      mempool_stats: { funded_txo_sum: 0, spent_txo_sum: 0 } }), { headers: { 'content-type': 'application/json' } }); });
    try {
      const units = async (settled: boolean) => { const result = await readPortfolioSnapshot({ wallets: [{ namespace: 'bip122', address, verified: true, origin: 'ACCOUNT' }], settled }); return result.ok ? result.snapshot.rows.map(row => row.units) : result.code; };
      expect(await units(false)).toEqual(['150000000']);
      funded = 50_000_000;
      const before = asked;
      expect(await units(false)).toEqual(['150000000']);
      expect(asked).toBe(before);
      expect(await units(true)).toEqual(['50000000']);
      expect(await units(false)).toEqual(['50000000']);
    } finally { vi.unstubAllGlobals(); }
  });

  it('accepts one to six distinct, valid wallets and echoes them normalized', async () => {
    const code = async (wallets: unknown) => { const result = await readPortfolioSnapshot({ wallets: wallets as SnapshotWallet[], env: {}, seams: { limiter: null } }); return result.ok ? 'OK' : result.code; };
    expect(await code([])).toBe('PORTFOLIO_NO_ACCOUNT');
    expect(await code(null)).toBe('PORTFOLIO_NO_ACCOUNT');
    expect(await code([evm('0x12')])).toBe('PORTFOLIO_EVM_ADDRESS_INVALID');
    expect(await code([evm('0x' + '0'.repeat(40))])).toBe('PORTFOLIO_EVM_ADDRESS_INVALID');
    expect(await code([solana({ address: EVM_WALLET })])).toBe('PORTFOLIO_SOLANA_ADDRESS_INVALID');
    expect(await code([solana({ namespace: 'bip122' })])).toBe('PORTFOLIO_BITCOIN_ADDRESS_INVALID');
    expect(await code([{ namespace: 'cosmos', address: 'x' }])).toBe('PORTFOLIO_INPUT_INVALID');
    expect(await code(Array.from({ length: SNAPSHOT_MAX_WALLETS + 1 }, (_, i) => evm(tokenAt(i + 1))))).toBe('PORTFOLIO_TOO_MANY_WALLETS');
    // The same wallet twice is one wallet: its balance is never counted again, and a proof in either copy counts.
    const value = await snapshot([evm(EVM_WALLET, { verified: false, origin: 'ACCOUNT' }), evm(EVM_WALLET.toUpperCase().replace('0X', '0x'))], { prices: feeds({ ETH: '3000' }), evm: { base: { native: 10n ** 18n } } });
    expect(value.wallets).toEqual([evm()]);
    expect(value.totals.walletUsd).toBe('3000.00');
  });

  it('waits a moment for the process\'s read slot, then says it is busy without reading', async () => {
    const limiter = createAdmissionLimiter({ windowMs: 60_000, maxConcurrent: 1, maxPerWindow: 60 }), release = limiter.acquire()!, wallet: WalletPortfolioSeams = worldSeams({ evm: { base: { native: 1n } } });
    const seams: PortfolioSnapshotSeams = { limiter, wallet, positions: async () => [], prices: market({}).prices, discovery: { indexer: null } };
    expect(await readPortfolioSnapshot({ wallets: [evm()], env: {}, seams: { ...seams, slotWaitMs: 0 } })).toEqual({ ok: false, code: 'PORTFOLIO_BUSY' });
    const waiting = readPortfolioSnapshot({ wallets: [evm()], env: {}, seams: { ...seams, slotWaitMs: 2_000 } });
    release();
    expect((await waiting).ok).toBe(true);
    // The slot is given back.
    expect(limiter.acquire()).not.toBeNull();
  });

  it('gives the read slot back once the balances are read, however long the positions take', async () => {
    const limiter = createAdmissionLimiter({ windowMs: 60_000, maxConcurrent: 1, maxPerWindow: 60 });
    let finish: (scans: readonly PositionScan[]) => void = () => undefined;
    const positions = () => new Promise<readonly PositionScan[]>(resolve => { finish = resolve; });
    const pending = readPortfolioSnapshot({ wallets: [evm()], env: {}, seams: { limiter, wallet: worldSeams({ evm: { base: { native: 1n } } }), positions, prices: market({}).prices, discovery: { indexer: null } } });
    // Another surface's balance read is admitted while the scan is still running.
    await vi.waitFor(() => { const slot = limiter.acquire(); expect(slot).not.toBeNull(); slot!(); });
    finish([scan(AAVE)]);
    expect(await pending).toMatchObject({ ok: true, snapshot: { coverage: { protocols: [{ protocol: 'Aave V3', status: 'COMPLETE' }] } } });
  });
});
