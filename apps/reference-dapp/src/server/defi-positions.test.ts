// SPDX-License-Identifier: AGPL-3.0-only

import { createHash } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { catalogPoolOn, ORCA_WHIRLPOOLS_MAINNET_LIQUIDITY as ORCA, type AssetCatalog } from '@defi-workflow-engine/action-registry';
import { base58Encode, createMockedSolanaDevnetOrca, createMockedSolanaWallet, encodeMockedWhirlpool, encodeUniswapCollect, orcaLiquidityTickArray, orcaPositionAddress, orcaPositionTokenAccount, publicKeyBytes, supplyCall, supplyWord,
  UNISWAP_MAX_UINT128, UNISWAP_Q96, type AaveMarketCatalog, type AaveReserveStatus, type SolanaRpc } from '@defi-workflow-engine/reference-compiler';
import { liquidityPositionKey, liquidityPositionRefValid, type LiquidityPositionView } from '../domain/liquidity-positions';
import { positionRange } from '../domain/pool-range';
import type { PriceObservation } from '../automations/price-source';
import { readWalletPositions, solanaPositionSource, valuePositionAmounts } from './defi-positions';
import { ORCA_MAINNET_HARNESS_RPC } from './orca-mainnet-harness';
import { positionScanCache } from './defi-positions-cache';
import { aavePositions, uniswapPositions, UNISWAP_POSITION_DEPLOYMENTS, type ValuePositionAsset } from './defi-positions-evm';
import { orcaPositions } from './defi-positions-solana';
import type { Rpc } from './public-testnet-service';

const OWNER = '0x' + '1'.repeat(40), OTHER = '0x' + '2'.repeat(40), HASH = '0x' + '4'.repeat(64);
const NOW = new Date('2026-11-18T12:00:00Z');
const unvalued: ValuePositionAsset = input => ({ ...input, valuation: null });
const reserve = { asset: '0x' + '5'.repeat(40), aToken: '0x' + '6'.repeat(40), variableDebtToken: '0x' + '8'.repeat(40),
  symbol: 'USDC', decimals: 6, listed: true, verified: true, wallet: { balance: '1000000', supplied: '2000000', debt: '3000000', collateralEnabled: true } } as AaveReserveStatus;
function market(reserves: readonly AaveReserveStatus[], unlisted: readonly string[] = []): AaveMarketCatalog {
  return { chain: 'eip155:8453', network: 'Base', block: 100, blockHash: HASH, observedAt: NOW.toISOString(), pool: OWNER,
    account: { collateralBase: '200000000', debtBase: '300000000', healthFactor: '1100000000000000000', liquidationThresholdBps: '8500',
      eMode: '0', availableBorrowBase: '0', ltvBps: '8000' }, reserves, unlisted };
}

describe('read-only DeFi positions', () => {
  it('reports Aave underlying supply and variable debt separately, without adding the receipt token or liquid balance', () => {
    const result = aavePositions(market([reserve]), unvalued);
    expect(result).toMatchObject({ status: 'COMPLETE', risk: { healthFactor: '1100000000000000000', liquidationThresholdBps: '8500' } });
    expect(result.positions.map(p => [p.type, p.assets[0]!.address, p.assets[0]!.units])).toEqual([
      ['SUPPLIED', reserve.asset, '2000000'], ['VARIABLE_DEBT', reserve.asset, '3000000'],
    ]);
    expect(result.positions[0]!.collateralEnabled).toBe(true);
    expect(JSON.stringify(result)).not.toContain(reserve.aToken);
  });

  it('BUILD-FLOFI-UFA-008: an account in E-mode is read whole and marked as one FloFi only shows, because its steps refuse it', () => {
    const plain = market([reserve]), marked = aavePositions({ ...plain, account: { ...plain.account!, eMode: '1' } }, unvalued).positions; expect(marked.map(position => position.readOnly)).toEqual([true, true]);
    for (const position of aavePositions({ ...plain, account: { ...plain.account!, eMode: '0' } }, unvalued).positions) expect(position).not.toHaveProperty('readOnly');
  });
  it('states each Aave row\'s own APY in percent, the oracle\'s price beside it and the account\'s loan-to-value, and none of them when they were not read', () => {
    const rated = { ...reserve, price: '99985000', supplyApyPercent: 4.1234, borrowApyPercent: 0.0001, complete: true };
    const [supply, debt] = aavePositions(market([rated]), unvalued).positions;
    expect([supply!.apyPercent, debt!.apyPercent]).toEqual(['4.1234', '0.0001']);
    expect([supply!.assets[0]!.oraclePriceUsd, debt!.assets[0]!.oraclePriceUsd]).toEqual(['0.99985', '0.99985']);
    // Debt 3 over collateral 2, as the pool counts them: 150%, rounded up.
    expect(aavePositions(market([rated]), unvalued).risk).toEqual({ healthFactor: '1100000000000000000', liquidationThresholdBps: '8500', ltvBps: 15_000 });
    expect(aavePositions(market([{ ...rated, price: '2500000000000' }]), unvalued).positions[0]!.assets[0]!.oraclePriceUsd).toBe('25000');
    // A failed reserve read leaves zeros that are neither a rate nor a price; a real zero rate is one.
    const unread = aavePositions(market([{ ...rated, price: '0', supplyApyPercent: 0, complete: false }]), unvalued).positions[0]!;
    expect(unread.apyPercent).toBeNull();
    expect(unread.assets[0]).not.toHaveProperty('oraclePriceUsd');
    expect(aavePositions(market([{ ...rated, supplyApyPercent: 0 }]), unvalued).positions[0]!.apyPercent).toBe('0');
  });

  it('reports missing and mismatched reserve data as partial or unavailable, rather than empty', () => {
    const unknown = { ...reserve, verified: false };
    expect(aavePositions(market([reserve], [OTHER]), unvalued).status).toBe('PARTIAL');
    // V2-QA-007: an unlisted reserve (Ethereum's cirBTC) the account provably holds nothing in no longer makes the scan partial; one it holds,
    // or one not proven empty, still does.
    expect(aavePositions({ ...market([reserve], [OTHER]), unlistedEmpty: [OTHER] }, unvalued).status).toBe('COMPLETE');
    expect(aavePositions({ ...market([reserve], [OTHER, '0x' + '9'.repeat(40)]), unlistedEmpty: [OTHER] }, unvalued).status).toBe('PARTIAL');
    expect(aavePositions({ ...market([reserve], [OTHER]), unlistedEmpty: [] }, unvalued).status).toBe('PARTIAL');
    expect(aavePositions(market([reserve, unknown]), unvalued)).toMatchObject({ status: 'PARTIAL', positions: [{ type: 'SUPPLIED' }, { type: 'VARIABLE_DEBT' }] });
    expect(aavePositions(market([unknown]), unvalued)).toMatchObject({ status: 'UNAVAILABLE', positions: [], observedAt: null });
    expect(aavePositions(market([{ ...reserve, wallet: { balance: '0', supplied: '0', debt: '0', collateralEnabled: false } }]), unvalued).status).toBe('PARTIAL');
  });

  it('uses exact cents from a fresh verified observation and rejects stale, absent and fixture prices', () => {
    const asset = { address: reserve.asset, symbol: 'USDC', decimals: 6, units: '2000000' };
    const observation: PriceObservation = { asset: 'USDC', priceUsd: '1.001', source: 'CHAINLINK', evidence: 'PUBLIC_READ_ONLY',
      observedAt: '2026-11-18T11:59:59.000Z', receivedAt: NOW.toISOString(), provenance: {} };
    // P03 (BUILD-FLOFI-PRODUCT-FIX-002): a stablecoin feed is fresh for its 24-hour heartbeat plus an hour, whatever shorter age is configured.
    expect(valuePositionAmounts(asset, observation, 60_000, NOW).valuation).toEqual({
      usd: '2.00', observedAt: observation.observedAt, expiresAt: '2026-11-19T12:59:59.000Z',
    });
    expect(valuePositionAmounts(asset, { ...observation, observedAt: '2026-11-17T10:59:59.000Z' }, 60_000, NOW).valuation).toBeNull();
    const weth = { ...asset, symbol: 'WETH', decimals: 18, units: '2000000000000000000' }, eth = { ...observation, asset: 'ETH' as const, priceUsd: '3000' };
    expect(valuePositionAmounts(weth, eth, 60_000, NOW).valuation).toEqual({ usd: '6000.00', observedAt: observation.observedAt, expiresAt: '2026-11-18T12:00:59.000Z' });
    expect(valuePositionAmounts(weth, eth, 500, NOW).valuation).toBeNull();
    expect(valuePositionAmounts(asset, undefined, 60_000, NOW).valuation).toBeNull();
    expect(valuePositionAmounts(asset, { ...observation, source: 'FIXTURE', evidence: 'MOCKED' }, 60_000, NOW).valuation).toBeNull();
  });
});

const positionCode = '6001', factoryCode = '6002';
const digest = (code: string) => createHash('sha256').update(Buffer.from(code, 'hex')).digest('hex');
const uniswap = { ...UNISWAP_POSITION_DEPLOYMENTS.base, codeSha256: { positionManager: digest(positionCode), factory: digest(factoryCode) } };
const TOKEN0 = '0x' + 'a'.repeat(40), TOKEN1 = '0x' + 'b'.repeat(40), POOL = '0x' + 'c'.repeat(40);
const words = (...values: (string | bigint)[]) => '0x' + values.map(supplyWord).join('');
const int = (value: bigint) => value & ((1n << 256n) - 1n);
const nft = words(0n, 0n, TOKEN0, TOKEN1, 3000n, int(-60n), 60n, 1_000_000_000n, 0n, 0n, 123n, 0n);
const VERIFIED_POOL = catalogPoolOn('eip155:8453', { symbol: 'AAA', address: TOKEN0, decimals: 6 }, { symbol: 'BBB', address: TOKEN1, decimals: 6 }, 3000).pool;
const catalogOf = (assets: readonly [string, string][]): AssetCatalog => ({ chain: 'eip155:8453', assets: assets.map(([symbol, address]) =>
  ({ kind: 'ERC20', symbol, address, decimals: 6 })) } as unknown as AssetCatalog);
function uniswapFixture(options: { owner?: string; count?: bigint; reorg?: boolean; badPool?: boolean; badCode?: boolean; pool?: string; collect?: 'OK' | 'FAIL' } = {}): Rpc {
  return async (method, params) => {
    const at = '0x64';
    if (method === 'eth_chainId') return '0x2105';
    if (method === 'eth_getBlockByNumber') return { number: at, hash: options.reorg && params[0] === at ? '0x' + '9'.repeat(64) : HASH };
    if (method === 'eth_getCode') {
      if (params[0] === uniswap.positionManager) return options.badCode ? '0x6003' : '0x' + positionCode;
      if (params[0] === uniswap.factory) return '0x' + factoryCode;
      return '0x';
    }
    if (method === 'eth_call') {
      expect(params[1]).toBe(at);
      const query = params[0] as { to: string; data: string; from?: string };
      // The owner's static collect: owed tokens (123) plus fees not yet checkpointed (77) of token0, 9 of token1.
      if (query.to === uniswap.positionManager && query.data === encodeUniswapCollect({ tokenId: 7n, recipient: OWNER, amount0Max: UNISWAP_MAX_UINT128,
        amount1Max: UNISWAP_MAX_UINT128 })) {
        if (options.collect !== 'OK' || query.from !== OWNER) throw new Error('FIXTURE_REVERT');
        return words(200n, 9n);
      }
      if (query.to === uniswap.positionManager) {
        if (query.data === supplyCall('factory()')) return words(uniswap.factory);
        if (query.data === supplyCall('balanceOf(address)', OWNER)) return words(options.count ?? 1n);
        if (query.data === supplyCall('tokenOfOwnerByIndex(address,uint256)', OWNER, 0n)) return words(7n);
        if (query.data === supplyCall('ownerOf(uint256)', 7n)) return words(options.owner ?? OWNER);
        if (query.data === supplyCall('positions(uint256)', 7n)) return nft;
      }
      if (query.to === uniswap.factory && query.data === supplyCall('getPool(address,address,uint24)', TOKEN0, TOKEN1, 3000n))
        return words(options.badPool ? 0n : options.pool ?? POOL);
      if ([TOKEN0, TOKEN1].includes(query.to) && query.data === supplyCall('decimals()')) return words(6n);
      if ([POOL, VERIFIED_POOL].includes(query.to) && query.data === supplyCall('slot0()')) return words(UNISWAP_Q96, 0n, 0n, 1n, 1n, 0n, 1n);
    }
    throw new Error('FIXTURE_READ_UNAVAILABLE');
  };
}

describe('BUILD-FLOFI-LIQUIDITY-LIFECYCLE-001 position management view (Uniswap)', () => {
  const scan = (rpc: Rpc, catalog: AssetCatalog | null) => uniswapPositions(rpc, uniswap, OWNER, NOW, [], unvalued, true, { network: 'Base', catalog });
  it('binds network, manager, verified pool, token id and owner, and reports exactly what collect would pay (owed tokens apart from fresh fees)', async () => {
    const result = await scan(uniswapFixture({ pool: VERIFIED_POOL, collect: 'OK' }), catalogOf([['AAA', TOKEN0], ['BBB', TOKEN1]]));
    const view = result.positions[0]!.liquidity!;
    expect(view.ref).toEqual({ protocol: 'UNISWAP_V3', chain: 'eip155:8453', network: 'Base', manager: uniswap.positionManager, pool: VERIFIED_POOL, positionId: '7', owner: OWNER });
    expect(liquidityPositionRefValid(view.ref)).toBe(true);
    expect(view).toMatchObject({ token0: { symbol: 'AAA', decimals: 6 }, token1: { symbol: 'BBB' }, feeTier: 3000, tickLower: -60, tickUpper: 60,
      liquidity: '1000000000', principal: ['2995354', '2995354'], recordedOwed: ['123', '0'], collectable: ['200', '9'], status: 'OPEN', rangeState: 'IN_RANGE',
      manageable: { ok: true }, operations: ['COLLECT', 'DECREASE', 'EXIT'], observedAtHeight: 100, price: { base: 'BBB', quote: 'AAA' } });
    expect(view.currentPrice).not.toBeNull();
  });
  it('shows a position it cannot manage, but offers nothing for it: a pool it cannot verify, or a catalog it could not read now', async () => {
    const unverified = await scan(uniswapFixture({ collect: 'OK' }), catalogOf([['AAA', TOKEN0], ['BBB', TOKEN1]]));
    expect(unverified.positions[0]!.liquidity).toMatchObject({ manageable: { ok: false, reason: 'POOL_NOT_VERIFIED' }, operations: [] });
    const noCatalog = await scan(uniswapFixture({ pool: VERIFIED_POOL, collect: 'OK' }), null);
    expect(noCatalog.positions[0]!.liquidity).toMatchObject({ manageable: { ok: false, reason: 'POOL_NOT_VERIFIED' }, operations: [] });
    const notListed = await scan(uniswapFixture({ pool: VERIFIED_POOL, collect: 'OK' }), catalogOf([['AAA', TOKEN0]]));
    expect(notListed.positions[0]!.liquidity!.manageable).toEqual({ ok: false, reason: 'POOL_NOT_VERIFIED' });
  });
  it('reports collectable amounts as unavailable (null), never zero, when the static collect cannot be read', async () => {
    const result = await scan(uniswapFixture({ pool: VERIFIED_POOL, collect: 'FAIL' }), catalogOf([['AAA', TOKEN0], ['BBB', TOKEN1]]));
    expect(result.positions[0]!.liquidity).toMatchObject({ collectable: null, recordedOwed: ['123', '0'], operations: ['COLLECT', 'DECREASE', 'EXIT'] });
  });
  it('keys a position by chain and manager: the same token id on two networks is two positions', () => {
    const base = { protocol: 'UNISWAP_V3' as const, network: 'Base', manager: uniswap.positionManager, pool: VERIFIED_POOL, positionId: '7', owner: OWNER, chain: 'eip155:8453' };
    const arbitrum = { ...base, network: 'Arbitrum One', chain: 'eip155:42161', manager: UNISWAP_POSITION_DEPLOYMENTS['arbitrum-one'].positionManager };
    expect(liquidityPositionKey(base)).not.toBe(liquidityPositionKey(arbitrum));
    expect(liquidityPositionRefValid({ ...base, positionId: '07' })).toBe(false);
    expect(liquidityPositionRefValid({ ...base, extra: true })).toBe(false);
  });
});

describe('BUILD-FLOFI-POSITION-GUARDIAN-001: the pool of a position', () => {
  const WETH = '0x4200000000000000000000000000000000000006', USDC = '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913', NFTS = [7n, 8n];
  /** Two WETH/USDC positions of Base behind Multicall3, with every request and what each held inside. `hostile`: a token whose `balanceOf` burns the gas of the whole request. */
  function chain(options: { readonly hostile?: boolean; readonly tick?: number } = {}) {
    const requests: string[][] = [], tick = options.tick ?? -195_000, word = (value: string | bigint) => supplyWord(value), sqrt = BigInt(Math.floor(Math.sqrt(1.0001 ** tick) * 2 ** 48)) << 48n;
    const answer = (to: string, data: string): string | null => {
      if (to === uniswap.positionManager) {
        if (data === supplyCall('factory()')) return words(uniswap.factory);
        if (data === supplyCall('balanceOf(address)', OWNER)) return words(BigInt(NFTS.length));
        for (const [i, id] of NFTS.entries()) {
          if (data === supplyCall('tokenOfOwnerByIndex(address,uint256)', OWNER, BigInt(i))) return words(id);
          if (data === supplyCall('ownerOf(uint256)', id)) return words(OWNER);
          if (data === supplyCall('positions(uint256)', id)) return words(0n, 0n, WETH, USDC, 500n, int(-196_000n), int(-194_000n), 1_000_000_000_000_000n, 0n, 0n, 0n, 0n);
        }
      }
      if (to === uniswap.factory) return words(VERIFIED_POOL);
      if (data === supplyCall('decimals()')) return words(to === WETH ? 18n : 6n);
      if (data === supplyCall('balanceOf(address)', VERIFIED_POOL)) return words(to === WETH ? 4_000n * 10n ** 18n : 9_000_000_000_000n);
      if (to === VERIFIED_POOL && data === supplyCall('slot0()')) return words(sqrt, int(BigInt(tick)), 0n, 1n, 1n, 0n, 1n);
      return null;
    };
    const rpc: Rpc = async (method, params) => {
      if (method === 'eth_chainId') return '0x2105';
      if (method === 'eth_getBlockByNumber') return { number: '0x64', hash: HASH };
      if (method === 'eth_getCode') return params[0] === uniswap.positionManager ? '0x' + positionCode : params[0] === uniswap.factory ? '0x' + factoryCode : '0x6080';
      const query = params[0] as { to: string; data: string; from?: string };
      if (query.from) throw new Error('FIXTURE_REVERT');
      const body = query.data.slice(10), at = (byte: number) => Number(BigInt('0x' + body.slice(byte * 2, byte * 2 + 64))), base = at(0) + 32;
      const calls = Array.from({ length: at(at(0)) }, (_, i) => { const tuple = base + at(base + i * 32), bytes = tuple + at(tuple + 64); return { to: '0x' + body.slice(tuple * 2 + 24, tuple * 2 + 64), data: '0x' + body.slice((bytes + 32) * 2, (bytes + 32 + at(bytes)) * 2) }; });
      requests.push(calls.map(call => call.data.slice(0, 10)));
      if (options.hostile && calls.some(call => call.data === supplyCall('balanceOf(address)', VERIFIED_POOL))) throw new Error('PUBLIC_RPC_OUT_OF_GAS');
      const tuples = calls.map(call => { const hex = (answer(call.to, call.data) ?? '0x').slice(2); return word(answer(call.to, call.data) === null ? 0n : 1n) + word(0x40n) + word(BigInt(hex.length / 2)) + hex.padEnd(Math.ceil(hex.length / 64) * 64, '0'); });
      let offset = tuples.length * 32;
      return '0x' + word(0x20n) + word(BigInt(calls.length)) + tuples.map(tuple => { const start = offset; offset += tuple.length / 2; return word(BigInt(start)); }).join('') + tuples.join('');
    };
    return { rpc, requests };
  }
  const listed = { chain: 'eip155:8453', assets: [{ kind: 'ERC20', symbol: 'WETH', address: WETH, decimals: 18 }, { kind: 'ERC20', symbol: 'USDC', address: USDC, decimals: 6 }] } as unknown as AssetCatalog;
  const read = async (options: Parameters<typeof chain>[0] = {}) => { const { rpc, requests } = chain(options); return { requests, result: await uniswapPositions(rpc, uniswap, OWNER, NOW, [], unvalued, true, { network: 'Base', catalog: listed }) }; };
  it('states the range in the direction a person reads the price, while the pool keeps its own', async () => {
    const { result } = await read(), { liquidity, pool } = result.positions[0]!;
    // The view is WETH per USDC, as Review shows this pool; the range is the USDC per WETH a person knows.
    expect(liquidity).toMatchObject({ price: { base: 'USDC', quote: 'WETH' }, rangeState: 'IN_RANGE' });
    expect(pool!.range).toMatchObject({ base: 'WETH', quote: 'USDC', full: false });
    const { lower, upper, current } = pool!.range;
    // 1.0001^tick × 10^12 at −196,000, −195,000 and −194,000.
    expect([Math.round(Number(lower)), Math.round(Number(current)), Math.round(Number(upper))]).toEqual([3078, 3402, 3759]);
    expect(Number(lower) * Number(liquidity!.upperPrice)).toBeCloseTo(1, 6);
    // Out of range on the pool's lower side is a price below the person's range here, and above it in the pool's own order.
    const below = (await read({ tick: -196_001 })).result.positions[0]!;
    expect(below.liquidity!.rangeState).toBe('BELOW_RANGE');
    expect([Number(below.pool!.range.current) < Number(below.pool!.range.lower), Number(below.liquidity!.currentPrice) > Number(below.liquidity!.upperPrice)]).toEqual([true, true]);
  });
  it('a pool that already reads in that direction, one of two coins and one whose price was not read stay as they are', () => {
    const view = { ref: { protocol: 'UNISWAP_V3' }, feeTier: 500, tickLower: 194_000, tickUpper: 196_000, token0: { symbol: 'USDC', address: USDC, decimals: 6 }, token1: { symbol: 'WETH', address: WETH, decimals: 18 }, price: { base: 'WETH', quote: 'USDC' },
      lowerPrice: '3074.1', upperPrice: '3755.2', currentPrice: '3398.3' } as LiquidityPositionView;
    expect(positionRange(view, 1n)).toEqual({ lower: '3074.1', upper: '3755.2', current: '3398.3', base: 'WETH', quote: 'USDC', full: false });
    // Two dollar coins have no side a person expects: the pool's own order.
    expect(positionRange({ ...view, token1: { ...view.token1, symbol: 'USDT' }, price: { base: 'USDT', quote: 'USDC' } }, 1n)).toMatchObject({ base: 'USDT', quote: 'USDC', lower: '3074.1' });
    expect(positionRange({ ...view, token0: view.token1, token1: view.token0, tickLower: -196_000, tickUpper: -194_000 }, null)).toMatchObject({ base: 'WETH', quote: 'USDC', current: null });
    expect(positionRange({ ...view, tickLower: -887_270, tickUpper: 887_270 }, 1n).full).toBe(true);
  });
  it('reads what the pool holds in the request that reads its price, however many positions there are', async () => {
    const { result, requests } = await read();
    expect(result).toMatchObject({ status: 'COMPLETE', positions: [{ id: '7', pool: { reserves: [String(4_000n * 10n ** 18n), '9000000000000'] } }, { id: '8', pool: { reserves: [String(4_000n * 10n ** 18n), '9000000000000'] } }] });
    const [slot0, balanceOf] = [supplyCall('slot0()'), supplyCall('balanceOf(address)', VERIFIED_POOL).slice(0, 10)];
    expect(requests.filter(calls => calls.includes(slot0))).toEqual([[slot0, balanceOf, balanceOf]]);
    expect(requests).toHaveLength(6);
  });
  it('a token that burns the gas of that request costs what the pool holds, and no position', async () => {
    const { result } = await read({ hostile: true });
    expect(result).toMatchObject({ status: 'COMPLETE', positions: [{ id: '7', liquidity: { rangeState: 'IN_RANGE' }, pool: { reserves: null } }, { id: '8' }] });
  });
});

describe('Uniswap wallet-held positions', () => {
  const scan = (rpc: Rpc) => uniswapPositions(rpc, uniswap, OWNER, NOW, [], unvalued);
  it('enumerates a directly held NFT at one block and separates pool principal from checkpointed owed tokens', async () => {
    const result = await scan(uniswapFixture());
    expect(result).toMatchObject({ status: 'COMPLETE', positions: [{ id: '7', type: 'LIQUIDITY',
      assets: [{ address: TOKEN0, decimals: 6, units: '2995354', recordedOwedUnits: '123' }, { address: TOKEN1, decimals: 6, units: '2995354' }] }] });
  });
  it('distinguishes truly empty wallets, partial enumeration and unreadable pool data', async () => {
    expect(await scan(uniswapFixture({ count: 0n }))).toMatchObject({ status: 'COMPLETE', positions: [] });
    expect(await scan(uniswapFixture({ count: 100n }))).toMatchObject({ status: 'PARTIAL', positions: [{ id: '7' }] });
    expect(await scan(uniswapFixture({ badPool: true }))).toMatchObject({ status: 'PARTIAL', positions: [{ assets: [{ units: null }, { units: null }] }] });
  });
  it('BUILD-FLOFI-POSITION-GUARDIAN-001: says when only an amount is missing, so a position that is not listed is known to be gone', async () => {
    expect(await scan(uniswapFixture({ badPool: true }))).toHaveProperty('accounted', true);
    // More NFTs than it reads, and nothing missing at all.
    expect(await scan(uniswapFixture({ count: 100n }))).not.toHaveProperty('accounted');
    expect(await scan(uniswapFixture())).not.toHaveProperty('accounted');
  });
  it('rejects a different owner, a changed deployment or a reorg', async () => {
    await expect(scan(uniswapFixture({ owner: OTHER }))).rejects.toThrow('POSITION_DATA_UNAVAILABLE');
    await expect(scan(uniswapFixture({ badCode: true }))).rejects.toThrow('POSITION_DEPLOYMENT_CHANGED');
    await expect(scan(uniswapFixture({ reorg: true }))).rejects.toThrow('POSITION_BLOCK_CHANGED');
  });
});

const solanaKey = (n: number) => base58Encode(new Uint8Array(32).fill(n));
const SOL_OWNER = solanaKey(1), MINT = solanaKey(2), LEGACY_ATA = solanaKey(3), SOL_OTHER = solanaKey(4);
const raw = (owner: string, data: Uint8Array) => ({ owner, lamports: 1, data: [Buffer.from(data).toString('base64'), 'base64'] });
function tokenAccount(owner: string, delegate = false) {
  const data = new Uint8Array(165);
  if (delegate) { new DataView(data.buffer).setUint32(72, 1, true); data.set(publicKeyBytes(solanaKey(9)), 76); }
  data.set(publicKeyBytes(MINT), 0);
  data.set(publicKeyBytes(owner), 32);
  new DataView(data.buffer).setBigUint64(64, 1n, true);
  data[108] = 1;
  return raw(ORCA.programs.token2022, data);
}
function vault(mint: string, amount: bigint) {
  const data = new Uint8Array(165);
  data.set(publicKeyBytes(mint), 0); data.set(publicKeyBytes(ORCA.pool.address), 32); data[108] = 1;
  new DataView(data.buffer).setBigUint64(64, amount, true);
  return raw(ORCA.programs.token, data);
}
function orcaFixture(options: { fail?: 'all' | 'one'; empty?: boolean; transferred?: boolean; oldSlot?: boolean; ata?: string; delegate?: boolean;
  /** The position is in another Whirlpool, with or without anything left in it. */ otherPool?: 'held' | 'emptied'; /** What stands where the pool's vaults are: nothing, or accounts of another token. */ vaults?: 'missing' | 'of another token' } = {}): SolanaRpc {
  const ATA = options.ata ?? LEGACY_ATA;
  return async (method, params) => {
    if (method === 'getGenesisHash') return ORCA.genesisHash;
    if (method === 'getTokenAccountsByOwner') {
      const program = (params[1] as { programId: string }).programId;
      if (options.fail === 'all' || options.fail === 'one' && program === ORCA.programs.token) throw new Error('RPC_UNAVAILABLE');
      return { context: { slot: 10 }, value: options.empty || program === ORCA.programs.token ? [] : [{ pubkey: ATA, account: tokenAccount(SOL_OWNER, options.delegate) }] };
    }
    if (method === 'getMultipleAccounts') {
      // One request holds the pool, each certificate with its position, and the pool's own two vaults.
      expect(params).toEqual([[ORCA.pool.address, ATA, orcaPositionAddress(MINT), ORCA.pool.tokenVaultA, ORCA.pool.tokenVaultB], { encoding: 'base64', commitment: 'confirmed', minContextSlot: 10 }]);
      const data = new Uint8Array(216), view = new DataView(data.buffer);
      data.set(Buffer.from(ORCA.positionDiscriminator, 'hex'), 0);
      data.set(publicKeyBytes(options.otherPool ? solanaKey(8) : ORCA.pool.address), 8);
      data.set(publicKeyBytes(MINT), 40);
      view.setBigUint64(72, options.otherPool === 'emptied' ? 0n : 1_000_000_000n, true);
      view.setInt32(88, -39104, true);
      view.setInt32(92, -36992, true);
      view.setBigUint64(112, options.otherPool === 'emptied' ? 0n : 123n, true);
      return { context: { slot: options.oldSlot ? 9 : 11 }, value: [
        raw(ORCA.programs.whirlpool, encodeMockedWhirlpool(ORCA.whirlpoolsConfig, { pool: ORCA.pool, feeRate: ORCA.feeTier })),
        tokenAccount(options.transferred ? SOL_OTHER : SOL_OWNER, options.delegate), raw(ORCA.programs.whirlpool, data),
        ...options.vaults === 'missing' ? [null, null] : options.vaults ? [vault(ORCA.pool.tokenMintB, 1n), vault(ORCA.pool.tokenMintA, 2n)] : [vault(ORCA.pool.tokenMintA, 1_500_000_000_000n), vault(ORCA.pool.tokenMintB, 200_000_000_000n)],
      ] };
    }
    throw new Error('FIXTURE_METHOD_DENIED');
  };
}

describe('Orca direct standalone position discovery', () => {
  const scan = (rpc: SolanaRpc) => orcaPositions(rpc, SOL_OWNER, NOW, unvalued);
  it('BUILD-FLOFI-LIQUIDITY-LIFECYCLE-001: offers management only for the owner\'s own Token-2022 position account with no delegate', async () => {
    const own = orcaPositionTokenAccount(SOL_OWNER, MINT);
    const managed = (await scan(orcaFixture({ ata: own }))).positions[0]!.liquidity!;
    expect(managed).toMatchObject({ ref: { protocol: 'ORCA', chain: ORCA.chain, network: ORCA.network, manager: ORCA.programs.whirlpool, pool: ORCA.pool.address,
      positionId: MINT, owner: SOL_OWNER }, manageable: { ok: true }, recordedOwed: ['123', '0'], collectable: null, status: 'OPEN',
      operations: ['COLLECT', 'DECREASE', 'EXIT'], tickLower: -39104, tickUpper: -36992, price: { base: 'SOL', quote: 'USDC' }, observedAtHeight: 11 });
    expect(liquidityPositionRefValid(managed.ref)).toBe(true);
    expect((await scan(orcaFixture())).positions[0]!.liquidity).toMatchObject({ manageable: { ok: false, reason: 'LEGACY_POSITION_TOKEN' }, operations: [] });
    expect((await scan(orcaFixture({ ata: own, delegate: true }))).positions[0]!.liquidity).toMatchObject({ manageable: { ok: false, reason: 'DELEGATED_POSITION_TOKEN' } });
  });
  it('checks ownership and the registered pool at one confirmed slot, returning principal and recorded fees separately', async () => {
    const result = await scan(orcaFixture());
    expect(result).toMatchObject({ status: 'COMPLETE', positions: [{ type: 'LIQUIDITY', id: MINT, assets: [
      { address: ORCA.token0.mint, recordedOwedUnits: '123' }, { address: ORCA.token1.mint },
    ] }] });
    expect(result.positions[0]!.assets.every(asset => asset.units !== null && BigInt(asset.units) > 0n)).toBe(true);
  });
  it('BUILD-FLOFI-POSITION-GUARDIAN-001: carries its range in USDC per SOL and what the pool\'s vaults hold, which it can do without', async () => {
    const position = (await scan(orcaFixture())).positions[0]!, { liquidity, pool } = position;
    expect(pool).toEqual({ range: { lower: liquidity!.lowerPrice, upper: liquidity!.upperPrice, current: liquidity!.currentPrice, base: 'SOL', quote: 'USDC', full: false }, reserves: ['1500000000000', '200000000000'],
      // Of each fee the protocol keeps 3%, and the rest goes to the liquidity.
      lpFeeBps: 9_700 });
    for (const vaults of ['missing', 'of another token'] as const) expect(await scan(orcaFixture({ vaults })), vaults).toMatchObject({ status: 'COMPLETE', positions: [{ id: MINT, pool: { reserves: null } }] });
  });
  it('BUILD-FLOFI-DEFI-INTELLIGENCE-001: a position in a Whirlpool this scan does not value makes it PARTIAL, never complete without it', async () => {
    expect(await scan(orcaFixture({ otherPool: 'held' }))).toMatchObject({ status: 'PARTIAL', positions: [], otherPools: true });
    // One with nothing left in it is not a gap.
    expect(await scan(orcaFixture({ otherPool: 'emptied' }))).toMatchObject({ status: 'COMPLETE', positions: [] });
  });
  it('distinguishes empty, partial, and unavailable and never shows a position transferred to someone else', async () => {
    expect(await scan(orcaFixture({ empty: true }))).toMatchObject({ status: 'COMPLETE', positions: [] });
    expect(await scan(orcaFixture({ empty: true, fail: 'one' }))).toMatchObject({ status: 'PARTIAL', positions: [] });
    expect(await scan(orcaFixture({ transferred: true }))).toMatchObject({ status: 'PARTIAL', positions: [] });
    // A certificate that was not read may be of any pool: nothing is proved gone then.
    for (const fixture of [{ empty: true, fail: 'one' }, { transferred: true }] as const) expect(await scan(orcaFixture(fixture)), JSON.stringify(fixture)).not.toHaveProperty('otherPools');
    await expect(scan(orcaFixture({ fail: 'all' }))).rejects.toThrow('POSITION_SOLANA_RPC_INVALID');
    await expect(scan(orcaFixture({ oldSlot: true }))).rejects.toThrow('POSITION_SOLANA_RPC_INVALID');
  });
});

/**
 * BUILD-FLOFI-LIQUIDITY-LIFECYCLE-001: the Dashboard's Orca scan on the MOCKED loopback copy of the mainnet-beta pool (the browser suite's harness,
 * `e2e/solana-devnet-harness.mjs` `/mainnet-rpc`): positions opened outside FloFi, read as MOCKED and never from a public endpoint.
 */
describe('Orca positions on the MOCKED mainnet loopback harness', () => {
  const seeded = () => {
    const env = createMockedSolanaDevnetOrca({ liquidityProfile: ORCA }), owner = createMockedSolanaWallet().owner;
    env.fund(owner, 3_000_000_000n, 50_000_000n);
    const managed = env.seedPosition({ owner, liquidity: 40_000_000n, tickLower: -39104, tickUpper: -36992, feeOwedA: 1_234n, feeOwedB: 56n });
    const delegated = env.seedPosition({ owner, liquidity: 10_000_000n, tickLower: -39104, tickUpper: -36992, delegate: createMockedSolanaWallet().owner });
    return { env, owner, managed, delegated };
  };
  afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });
  it('reads only the loopback harness, as MOCKED, on a local server running it; never on a hosted deployment or without the switch', () => {
    const harness = { endpoint: ORCA_MAINNET_HARNESS_RPC, loopback: true, provenance: 'MOCKED' };
    expect(solanaPositionSource({ GRYLOO_ORCA_MAINNET_HARNESS: 'MOCKED_LOOPBACK_ONLY' }, null)).toEqual(harness);
    // The harness wins over a local live switch (the app's Orca mainnet runtime does the same), so a MOCKED server never reads a public endpoint.
    expect(solanaPositionSource({ GRYLOO_ORCA_MAINNET_HARNESS: 'MOCKED_LOOPBACK_ONLY', GRYLOO_ORCA_MAINNET: 'live', GRYLOO_SOLANA_RPC_URL: 'https://rpc.example/key' }, null)).toEqual(harness);
    for (const hosted of [{ VERCEL: '1' }, { FLOFI_DEPLOYMENT: 'hosted' }, { RAILWAY_PROJECT_ID: 'p' }])
      expect(solanaPositionSource({ GRYLOO_ORCA_MAINNET_HARNESS: 'MOCKED_LOOPBACK_ONLY', ...hosted }, null)).toBeNull();
    expect(solanaPositionSource({ GRYLOO_ORCA_MAINNET_HARNESS: 'MOCKED' }, null)).toBeNull();
    expect(solanaPositionSource({}, null)).toBeNull();
    expect(solanaPositionSource({ GRYLOO_ORCA_MAINNET: 'live' }, null)).toEqual({ endpoint: ORCA.rpc, loopback: false, provenance: 'PUBLIC_MAINNET' });
    expect(solanaPositionSource({ GRYLOO_ORCA_MAINNET: 'live', GRYLOO_SOLANA_RPC_URL: 'https://rpc.example/key' }, null)).toMatchObject({ endpoint: 'https://rpc.example/key' });
    expect(() => solanaPositionSource({ GRYLOO_ORCA_MAINNET: 'live', GRYLOO_SOLANA_RPC_URL: 'http://rpc.example' }, null)).toThrow('POSITION_SOLANA_RPC_CONFIGURATION_INVALID');
    // A deployment's own flow mode decides there; only its live mode reads positions.
    expect(solanaPositionSource({}, 'live')).toEqual({ endpoint: ORCA.rpc, loopback: false, provenance: 'PUBLIC_MAINNET' });
    for (const mode of ['off', 'harness']) expect(solanaPositionSource({ GRYLOO_ORCA_MAINNET: 'live' }, mode)).toBeNull();
  });
  it('lists positions opened outside FloFi: a manageable one with its recorded fees (collectable unavailable, never 0), a delegated one with its reason', async () => {
    const { env, owner, managed, delegated } = seeded();
    const result = await orcaPositions(env.rpc, owner, NOW, unvalued);
    expect(result.status).toBe('COMPLETE');
    const views = new Map(result.positions.map(position => [position.id, position.liquidity!]));
    expect(views.get(managed)).toMatchObject({ ref: { protocol: 'ORCA', positionId: managed, owner, pool: ORCA.pool.address }, manageable: { ok: true }, status: 'OPEN',
      rangeState: 'IN_RANGE', liquidity: '40000000', recordedOwed: ['1234', '56'], collectable: null, operations: ['COLLECT', 'DECREASE', 'EXIT'], observedAtHeight: env.state.slot });
    expect(views.get(managed)!.principal.every(units => units !== null && BigInt(units) > 0n)).toBe(true);
    expect(views.get(delegated)).toMatchObject({ manageable: { ok: false, reason: 'DELEGATED_POSITION_TOKEN' }, operations: [], recordedOwed: ['0', '0'] });
  });
  it('the Dashboard reads a proven Solana wallet\'s positions from the loopback harness only, as MOCKED test data', async () => {
    const { env, owner, managed, delegated } = seeded();
    for (const key of ['API_BASE_URL', 'FLOFI_RUNTIME', 'DATABASE_URL', 'VERCEL', 'RAILWAY_PROJECT_ID', 'RAILWAY_ENVIRONMENT_ID', 'FLOFI_DEPLOYMENT', 'GRYLOO_ORCA_MAINNET',
      'GRYLOO_SOLANA_RPC_URL', 'GRYLOO_KAMINO_LENDING', 'GRYLOO_KAMINO_LENDING_HARNESS', 'GRYLOO_JUPITER_LEND', 'GRYLOO_JUPITER_LEND_HARNESS']) vi.stubEnv(key, undefined);
    vi.stubEnv('GRYLOO_ORCA_MAINNET_HARNESS', 'MOCKED_LOOPBACK_ONLY');
    const urls = new Set<string>();
    vi.stubGlobal('fetch', async (url: string, init: { body: string }) => {
      urls.add(String(url));
      const call = JSON.parse(init.body) as { id: number; method: string; params: unknown[] };
      return new Response(JSON.stringify({ jsonrpc: '2.0', id: call.id, result: await env.rpc(call.method, call.params) }, (_, v) => typeof v === 'bigint' ? v.toString() : v));
    });
    const scans = await readWalletPositions({ namespace: 'solana', address: owner });
    // BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001 (intentional change of this pin): the Kamino Lend and Jupiter Lend scans follow Orca; their flows are
    // off here, so they read nothing (the loopback Orca harness stays the only address contacted).
    // BUILD-FLOFI-AUTOMATION-COMPLETE-001: Raydium is read after Orca, from the same endpoint and the same list of NFTs.
    expect(scans).toMatchObject([{ protocol: 'Orca Whirlpools', network: 'Solana', provenance: 'MOCKED', status: 'COMPLETE' }, { protocol: 'Raydium CLMM', provenance: 'MOCKED', status: 'COMPLETE', positions: [] },
      { protocol: 'Kamino Lend', status: 'NETWORK_UNAVAILABLE', positions: [] }, { protocol: 'Jupiter Lend', status: 'NETWORK_UNAVAILABLE', positions: [] }]);
    expect(scans[0]!.positions.map(position => position.id).sort()).toEqual([managed, delegated].sort());
    // Test data is never valued with a price feed.
    expect(scans[0]!.positions.flatMap(position => position.assets).every(asset => asset.valuation === null)).toBe(true);
    expect([...urls]).toEqual([ORCA_MAINNET_HARNESS_RPC]);
    // A lending flow switched off by the deployment is configuration, not a failed read: the complete Orca scan keeps its 30 s cache.
    expect(positionScanCache.get(`solana:${owner}`)!.expires - Date.now()).toBeGreaterThan(20_000);
  });
});

describe('BUILD-FLOFI-DEFI-INTELLIGENCE-001: a deployment gate that could not answer', () => {
  afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });
  const scans = async (address: string, answer: unknown, status = 200) => {
    for (const key of ['FLOFI_RUNTIME', 'DATABASE_URL', 'VERCEL', 'RAILWAY_PROJECT_ID', 'RAILWAY_ENVIRONMENT_ID', 'FLOFI_DEPLOYMENT', 'GRYLOO_ORCA_MAINNET_HARNESS']) vi.stubEnv(key, undefined);
    vi.stubEnv('API_BASE_URL', 'http://127.0.0.1:9');
    vi.stubGlobal('fetch', vi.fn(async () => Response.json(answer, { status })));
    return (await readWalletPositions(address.startsWith('0x') ? { namespace: 'eip155', address } : { namespace: 'solana', address }))
      .filter(scan => scan.protocol === 'Uniswap V3' || scan.protocol === 'Orca Whirlpools').map(scan => scan.status);
  };
  it('is an unavailable scan, never a protocol this deployment switched off', async () => {
    const down = [{ ok: false, code: 'SERVICE_BROKEN' }, 500] as const;
    expect(await scans('0x' + 'a1'.repeat(20), ...down)).toEqual(Array(4).fill('UNAVAILABLE'));
    expect(await scans(solanaKey(31), ...down)).toEqual(['UNAVAILABLE']);
    expect(await scans('0x' + 'a2'.repeat(20), { ok: true, value: 'off' })).toEqual(Array(4).fill('NETWORK_UNAVAILABLE'));
    expect(await scans(solanaKey(32), { ok: true, value: 'off' })).toEqual(['NETWORK_UNAVAILABLE']);
  });
  it('one protocol that hangs costs a caller with less time only itself, in a scan it started or in one it joined, and a scan it started gives its slot back', async () => {
    for (const key of ['FLOFI_RUNTIME', 'DATABASE_URL', 'VERCEL', 'RAILWAY_PROJECT_ID', 'RAILWAY_ENVIRONMENT_ID', 'FLOFI_DEPLOYMENT']) vi.stubEnv(key, undefined);
    vi.stubEnv('API_BASE_URL', 'http://127.0.0.1:9');
    // Ethereum's gate never answers until told to; the other networks say at once that they are off.
    const waiting: ((response: Response) => void)[] = [], off = () => Response.json({ ok: true, value: 'off' });
    vi.stubGlobal('fetch', vi.fn((url: string | URL) => String(url).includes('/ethereum-') ? new Promise<Response>(resolve => { waiting.push(resolve); }) : Promise.resolve(off())));
    const wallet = (digit: string) => ({ namespace: 'eip155' as const, address: '0x' + digit.repeat(40) }), uniswap = async (read: ReturnType<typeof readWalletPositions>) =>
      (await read).filter(scan => scan.protocol === 'Uniswap V3').map(scan => [scan.network, scan.status]);
    const answered = ['Base', 'Arbitrum One', 'Robinhood Chain'].map(network => [network, 'NETWORK_UNAVAILABLE']), cut = [['Ethereum', 'UNAVAILABLE'], ...answered];
    // Three scans, two slots: the third would be refused if a scan kept its slot past the time it was given.
    for (const digit of ['b', 'c', 'd']) expect(await uniswap(readWalletPositions(wallet(digit), { budgetMs: 150 }))).toEqual(cut);
    const whole = readWalletPositions(wallet('e'));
    expect(await uniswap(readWalletPositions(wallet('e'), { budgetMs: 150 }))).toEqual(cut);
    // The scan it joined went on for the surface that started it.
    for (const answer of waiting) answer(off());
    expect(await uniswap(whole)).toEqual([['Ethereum', 'NETWORK_UNAVAILABLE'], ...answered]);
  });

  // BUILD-FLOFI-CLAIM-AND-YIELD-AUTOMATION-001: the program records fees only when a position is touched, so what it recorded is often nothing while fees wait.
  it('states what an Orca position nobody touched earned, by the ticks of its range, and only what was recorded where they cannot be read', async () => {
    const env = createMockedSolanaDevnetOrca({ liquidityProfile: ORCA }), owner = createMockedSolanaWallet().owner; env.fund(owner, 1_000_000_000n);
    const mint = env.seedPosition({ owner, liquidity: 4_000_000_000n, tickLower: -39_104, tickUpper: -36_992, feeOwedA: 5n }), address = orcaPositionAddress(mint), arrays = [-39_104, -36_992].map(tick => orcaLiquidityTickArray(ORCA.pool.address, tick, ORCA.pool.tickSpacing));
    const put = (data: Uint8Array, at: number, value: bigint) => { const view = new DataView(data.buffer); view.setBigUint64(at, value & (1n << 64n) - 1n, true); view.setBigUint64(at + 8, value >> 64n, true); };
    // The pool grew by a quarter of a token unit for each unit of liquidity while the price was inside the range.
    const grown: SolanaRpc = async (method, params) => { const answer = await env.rpc(method, params) as { value: ({ data: [string, string]; space: number } | null)[] }; if (method !== 'getMultipleAccounts') return answer;
      return { ...answer, value: answer.value.map((account, i) => { const key = (params[0] as string[])[i]!, at = arrays.indexOf(key); if (!account || key !== ORCA.pool.address && at < 0) return account;
        const data = at < 0 ? Uint8Array.from(Buffer.from(account.data[0], 'base64')) : new Uint8Array(9_988); if (at < 0) { put(data, 165, 1n << 62n); put(data, 245, 1n << 61n); }
        else { const tick = [-39_104, -36_992][at]!, start = Math.floor(tick / 5_632) * 5_632; data.set(Buffer.from(ORCA.tickArrayDiscriminator, 'hex')); new DataView(data.buffer).setInt32(8, start, true); data.set(publicKeyBytes(ORCA.pool.address), 9_956); data[12 + (tick - start) / 64 * 113] = 1; }
        return { ...account, data: [Buffer.from(data).toString('base64'), 'base64'], space: data.length }; }) }; };
    const [exact] = (await orcaPositions(grown, owner, NOW, unvalued)).positions, [recorded] = (await orcaPositions(env.rpc, owner, NOW, unvalued)).positions;
    expect(exact!.liquidity).toMatchObject({ ref: { positionId: mint }, recordedOwed: ['5', '0'], collectable: ['1000000005', '500000000'] }); expect(recorded!.liquidity).toMatchObject({ recordedOwed: ['5', '0'], collectable: null }); expect(address).not.toBe(mint);
  });
});
