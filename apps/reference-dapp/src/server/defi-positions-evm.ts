// SPDX-License-Identifier: AGPL-3.0-only

import { createHash } from 'node:crypto';
import { catalogAsset, catalogPoolOn, UNISWAP_V3_ARBITRUM_LIQUIDITY, UNISWAP_V3_BASE_LIQUIDITY, UNISWAP_V3_ETHEREUM_LIQUIDITY, UNISWAP_V3_ROBINHOOD_CATALOG,
  type AssetCatalog, type CanonicalAsset, type UniswapCatalogLiquidity } from '@defi-workflow-engine/action-registry';
import { decodeUniswapAmounts, decodeUniswapPosition, encodeUniswapCollect, rpcHash, rpcHex, rpcRecord, sqrtRatioAtTick, supplyCall, UNISWAP_MAX_UINT128,
  UNISWAP_Q96, uniswapQuotePriceAtSqrt, uniswapQuotePriceAtTick, uniswapRangeState, type AaveMarketCatalog } from '@defi-workflow-engine/reference-compiler';
import { liquidityPositionOperations, type LiquidityPositionView } from '../domain/liquidity-positions.ts';
import { positionRange } from '../domain/pool-range.ts';
import { type DefiPosition, type PositionAsset, type PositionScan } from '../domain/defi-positions.ts';
import { shortAddress } from '../domain/wallet-portfolio.ts';
import { type CatalogNetworkId } from './catalog-networks.ts';
import { type Rpc } from './public-testnet-service.ts';
import { decodeAggregate3, encodeAggregate3, MULTICALL3 } from './wallet-portfolio.ts';

export const POSITION_EVM_METHODS = ['eth_chainId', 'eth_getBlockByNumber', 'eth_getCode', 'eth_call'] as const;
export const UNISWAP_POSITION_LIMIT = 20;
/** Avalanche C-Chain has none: its liquidity is not certified, so no position is read or offered there. */
export const UNISWAP_POSITION_DEPLOYMENTS: Readonly<Record<Exclude<CatalogNetworkId, 'avalanche'>, UniswapCatalogLiquidity>> = {
  ethereum: UNISWAP_V3_ETHEREUM_LIQUIDITY,
  base: UNISWAP_V3_BASE_LIQUIDITY,
  'arbitrum-one': UNISWAP_V3_ARBITRUM_LIQUIDITY,
  robinhood: UNISWAP_V3_ROBINHOOD_CATALOG,
};
type ScanData = Pick<PositionScan, 'status' | 'positions' | 'observedAt' | 'risk' | 'accounted'>;
type AssetInput = Omit<PositionAsset, 'valuation'>;
export type ValuePositionAsset = (asset: AssetInput) => PositionAsset;
const BIGNUM = /^(0|[1-9][0-9]{0,77})$/;
const isPositive = (value: string | undefined): value is string => value !== undefined && BIGNUM.test(value) && BigInt(value) > 0n;

/** AaveOracle's 8-decimal USD price as a plain decimal, or undefined when the oracle did not answer (Aave reads it as 0). */
function oraclePrice(price: string): { readonly oraclePriceUsd?: string } {
  if (!isPositive(price)) return {};
  const units = price.padStart(9, '0'), fraction = units.slice(-8).replace(/0+$/, '');
  return { oraclePriceUsd: `${units.slice(0, -8)}${fraction ? `.${fraction}` : ''}` };
}
/** A rate is shown only when the reserve was read in full: a failed read leaves zeros that are not a rate. */
const apyPercent = (complete: boolean | undefined, percent: number) => complete !== false && Number.isFinite(percent) && percent >= 0 && percent < 1e6 ? String(percent) : null;

export function aavePositions(catalog: AaveMarketCatalog, value: ValuePositionAsset): ScanData {
  const positions: DefiPosition[] = [];
  // V2-QA-007: a reserve the market lists but FloFi does not register keeps the scan PARTIAL unless the account provably holds nothing in it.
  let read = 0, incomplete = catalog.unlisted.some(asset => !catalog.unlistedEmpty?.includes(asset)) || !catalog.account;
  for (const reserve of catalog.reserves) {
    // A dropped or mismatched reserve cannot be established as an empty balance.
    if (!reserve.listed || !reserve.verified || !reserve.wallet ||
        !BIGNUM.test(reserve.wallet.supplied) || !BIGNUM.test(reserve.wallet.debt)) {
      incomplete = true;
      continue;
    }
    read++;
    const { symbol, decimals } = reserve;
    if (isPositive(reserve.wallet.supplied)) positions.push({
      id: `${reserve.asset}:supply`, type: 'SUPPLIED', collateralEnabled: reserve.wallet.collateralEnabled,
      apyPercent: apyPercent(reserve.complete, reserve.supplyApyPercent),
      assets: [value({ address: reserve.asset, symbol, decimals, units: reserve.wallet.supplied, ...oraclePrice(reserve.price) })],
    });
    if (isPositive(reserve.wallet.debt)) positions.push({
      id: `${reserve.asset}:debt`, type: 'VARIABLE_DEBT',
      apyPercent: apyPercent(reserve.complete, reserve.borrowApyPercent),
      assets: [value({ address: reserve.asset, symbol, decimals, units: reserve.wallet.debt, ...oraclePrice(reserve.price) })],
    });
  }
  const summary = catalog.account;
  if (summary && isPositive(summary.debtBase) && !positions.some(position => position.type === 'VARIABLE_DEBT')) incomplete = true;
  const risk = summary && isPositive(summary.debtBase) && BIGNUM.test(summary.healthFactor) && /^[0-9]{1,5}$/.test(summary.liquidationThresholdBps)
    ? { healthFactor: summary.healthFactor, liquidationThresholdBps: summary.liquidationThresholdBps,
      ...isPositive(summary.collateralBase) ? { ltvBps: Number((BigInt(summary.debtBase) * 10_000n + BigInt(summary.collateralBase) - 1n) / BigInt(summary.collateralBase)) } : {} } : undefined;
  // An account in E-mode is read, and every borrow, repayment and withdrawal of FloFi refuses it.
  const shown = summary !== undefined && summary.eMode !== '0' ? positions.map(position => ({ ...position, readOnly: true as const })) : positions;
  return { status: read ? incomplete ? 'PARTIAL' : 'COMPLETE' : 'UNAVAILABLE',
    observedAt: read ? catalog.observedAt : null, positions: shown, ...risk && { risk } };
}

const WORD = /^[0-9a-f]{64}$/;
const rawWord = (hex: unknown) => {
  const raw = rpcHex(hex).slice(2);
  if (!WORD.test(raw)) throw new Error('POSITION_RPC_INVALID');
  return raw;
};
const uint = (hex: unknown) => BigInt(`0x${rawWord(hex)}`);
function address(hex: unknown): string {
  const raw = rawWord(hex);
  if (!raw.startsWith('0'.repeat(24))) throw new Error('POSITION_RPC_INVALID');
  return `0x${raw.slice(24)}`;
}
const emptyAddress = `0x${'0'.repeat(40)}`;
type ContractCall = { readonly target: string; readonly data: string };
const call = (target: string, signature: string, ...args: (string | bigint)[]): ContractCall => ({ target, data: supplyCall(signature, ...args) });

async function callsAt(rpc: Rpc, entries: readonly ContractCall[], at: string, batched: boolean): Promise<(string | null)[]> {
  if (batched) {
    const packed = await rpc('eth_call', [{ to: MULTICALL3, data: encodeAggregate3(entries) }, at]);
    return decodeAggregate3(packed, entries.length).map(result => result.success ? result.data.toLowerCase() : null);
  }
  const result: (string | null)[] = [];
  for (let i = 0; i < entries.length; i += 4) {
    result.push(...await Promise.all(entries.slice(i, i + 4).map(entry =>
      rpc('eth_call', [{ to: entry.target, data: entry.data }, at]).then(rpcHex).catch(() => null))));
  }
  return result;
}

function codeMatches(code: unknown, digest: string) {
  return createHash('sha256').update(Buffer.from(rpcHex(code).slice(2), 'hex')).digest('hex') === digest;
}

function uniswapAmounts(slot0: unknown, lower: number, upper: number, liquidity: bigint): [bigint, bigint] {
  const raw = rpcHex(slot0).slice(2);
  if (raw.length !== 7 * 64 || lower >= upper || liquidity >= 1n << 128n) throw new Error('POSITION_POOL_INVALID');
  const spot = BigInt(`0x${raw.slice(0, 64)}`);
  if (spot < sqrtRatioAtTick(-887_272) || spot >= sqrtRatioAtTick(887_272)) throw new Error('POSITION_POOL_INVALID');
  const lo = sqrtRatioAtTick(lower), hi = sqrtRatioAtTick(upper);
  const between = spot <= lo ? lo : spot >= hi ? hi : spot;
  return [liquidity * UNISWAP_Q96 * (hi - between) / hi / between, liquidity * (between - lo) / UNISWAP_Q96];
}

/**
 * BUILD-FLOFI-LIQUIDITY-LIFECYCLE-001: what discovery adds for position management. `network` names the position's network; `catalog` is the
 * network's validated asset catalog (a pool is manageable only when both tokens are catalog ERC-20s, the same rule the runtime applies; null
 * means it could not be verified now, so no operation is offered).
 */
export type UniswapManagementScan = { readonly network: string; readonly catalog: AssetCatalog | null };
/** Directly held NFTs on a pinned position manager. Factory, ownership and pool state are read at one canonical block. */
export async function uniswapPositions(rpc: Rpc, profile: UniswapCatalogLiquidity, owner: string, now: Date,
  catalogAssets: readonly CanonicalAsset[], value: ValuePositionAsset, verifyCode = true, management?: UniswapManagementScan): Promise<ScanData> {
  const { chainId, factory, positionManager: manager } = profile;
  if (BigInt(rpcHex(await rpc('eth_chainId', []))) !== BigInt(chainId)) throw new Error('POSITION_CHAIN_INVALID');
  const block = rpcRecord(await rpc('eth_getBlockByNumber', ['latest', false])), at = rpcHex(block.number), hash = rpcHash(block.hash);
  const canonical = async () => {
    const current = rpcRecord(await rpc('eth_getBlockByNumber', [at, false]));
    if (rpcHash(current.hash) !== hash) throw new Error('POSITION_BLOCK_CHANGED');
  };
  const [managerCode, factoryCode, multicall] = await Promise.all([manager, factory, MULTICALL3].map(to => rpc('eth_getCode', [to, at])));
  if (verifyCode && (!codeMatches(managerCode, profile.codeSha256.positionManager) || !codeMatches(factoryCode, profile.codeSha256.factory)))
    throw new Error('POSITION_DEPLOYMENT_CHANGED');
  const batched = typeof multicall === 'string' && /^0x(?:[0-9a-f]{2})+$/i.test(multicall);
  const read = (entries: readonly ContractCall[]) => callsAt(rpc, entries, at, batched);
  const [managerFactory, balance] = await read([call(manager, 'factory()'), call(manager, 'balanceOf(address)', owner)]);
  if (address(managerFactory) !== factory) throw new Error('POSITION_FACTORY_MISMATCH');
  const count = uint(balance);
  const size = Number(count > BigInt(UNISWAP_POSITION_LIMIT) ? BigInt(UNISWAP_POSITION_LIMIT) : count);
  if (size === 0) {
    await canonical();
    return { status: 'COMPLETE', positions: [], observedAt: now.toISOString() };
  }
  let incomplete = BigInt(size) < count;
  const ids = new Set<bigint>();
  for (const encoded of await read(Array.from({ length: size }, (_, i) => call(manager, 'tokenOfOwnerByIndex(address,uint256)', owner, BigInt(i))))) {
    try {
      const id = uint(encoded);
      if (!id || ids.has(id)) incomplete = true;
      else ids.add(id);
    } catch { incomplete = true; }
  }
  if (!ids.size) throw new Error('POSITION_ENUMERATION_UNAVAILABLE');
  const results = await read([...ids].flatMap(id => [call(manager, 'ownerOf(uint256)', id), call(manager, 'positions(uint256)', id)]));
  const owned = [...ids].flatMap((id, i) => {
    try {
      if (address(results[2 * i]) !== owner) throw new Error('POSITION_OWNER_MISMATCH');
      const position = decodeUniswapPosition(rpcHex(results[2 * i + 1]));
      if (position.token0 === emptyAddress || position.token1 === emptyAddress || position.token0 >= position.token1 ||
          !Number.isSafeInteger(position.fee) || position.fee < 0 || position.fee >= 1_000_000 || position.tickLower >= position.tickUpper ||
          position.liquidity >= (1n << 128n) || position.tokensOwed0 >= (1n << 128n) || position.tokensOwed1 >= (1n << 128n))
        throw new Error('POSITION_DATA_INVALID');
      return [{ id, ...position }];
    } catch {
      incomplete = true;
      return [];
    }
  });
  if (!owned.length) throw new Error('POSITION_DATA_UNAVAILABLE');
  const positions = owned.filter(position => position.liquidity > 0n || position.tokensOwed0 > 0n || position.tokensOwed1 > 0n);
  if (!positions.length) {
    await canonical();
    return { status: incomplete ? 'PARTIAL' : 'COMPLETE', positions: [], observedAt: now.toISOString() };
  }
  const tokens = [...new Set(positions.flatMap(position => [position.token0, position.token1]))];
  const [pools, sizes] = await Promise.all([
    read(positions.map(position => call(factory, 'getPool(address,address,uint24)', position.token0, position.token1, BigInt(position.fee)))),
    read(tokens.map(token => call(token, 'decimals()'))),
  ]);
  const decimals = new Map(tokens.flatMap((token, i) => {
    try {
      const n = uint(sizes[i]);
      return n <= 36n ? [[token, Number(n)] as const] : [];
    } catch { return []; }
  }));
  const poolReads = pools.map(encoded => {
    try {
      const pool = address(encoded);
      return pool === emptyAddress ? null : pool;
    } catch { return null; }
  });
  const uniquePools = [...new Set(poolReads.filter((pool): pool is string => pool !== null))];
  // What each pool holds of its two tokens goes in the same batch as its price, so it costs no request. Without the batch it is not asked. A token that burns all the gas makes a
  // whole batch fail: then the prices are read again without the holdings, which are the part that a position can do without.
  const prices = uniquePools.map(pool => call(pool, 'slot0()'));
  const holdings = !batched ? [] : uniquePools.flatMap(pool => {
    const { token0, token1 } = positions[poolReads.indexOf(pool)]!;
    return [token0, token1].map(token => call(token, 'balanceOf(address)', pool));
  });
  const poolValues = !prices.length ? [] : await read([...prices, ...holdings]).catch((error: unknown) => { if (holdings.length) return read(prices); throw error; });
  const slots = new Map(uniquePools.map((pool, i) => [pool, poolValues[i]]));
  const reserves = new Map(uniquePools.map((pool, i) => {
    try { const held = [0, 1].map(side => uint(poolValues[prices.length + 2 * i + side]).toString()); return [pool, [held[0]!, held[1]!] as const] as const; } catch { return [pool, null] as const; }
  }));
  const metadata = new Map(catalogAssets.map(asset => [asset.address, asset] as const));
  // Exactly what collect would pay now: a static call of the manager's own collect from the owner (it pokes the pool first, so fees accrued since
  // the last checkpoint are included). It cannot go through Multicall3 (the caller must be the owner); a failed read is "unavailable", never zero.
  const collectable = management ? await Promise.all(positions.map(position => rpc('eth_call', [{ from: owner, to: manager,
    data: encodeUniswapCollect({ tokenId: position.id, recipient: owner, amount0Max: UNISWAP_MAX_UINT128, amount1Max: UNISWAP_MAX_UINT128 }) }, at])
    .then(result => { const amounts = decodeUniswapAmounts(rpcHex(result)); return [amounts.amount0.toString(), amounts.amount1.toString()] as const; })
    .catch(() => null))) : [];
  // From here on every NFT was found and read: what can still be missing is an amount of one that is listed.
  const counted = !incomplete;
  const entries = positions.map((position, i): DefiPosition => {
    let amounts: [bigint, bigint] | null = null;
    try {
      const pool = poolReads[i];
      if (!pool) throw new Error('POSITION_POOL_INVALID');
      amounts = uniswapAmounts(slots.get(pool), position.tickLower, position.tickUpper, position.liquidity);
    } catch { incomplete = true; }
    const assets = [position.token0, position.token1].map((token, j) => {
      const scale = decimals.get(token);
      if (scale === undefined) incomplete = true;
      const known = metadata.get(token);
      const symbol = known && known.decimals === scale ? known.symbol : shortAddress(token);
      const owed = j === 0 ? position.tokensOwed0 : position.tokensOwed1;
      return value({ address: token, symbol, decimals: scale ?? 0, units: scale === undefined || !amounts ? null : amounts[j]!.toString(),
        ...scale !== undefined && owed > 0n && { recordedOwedUnits: owed.toString() } });
    });
    const liquidity = management ? uniswapView(profile, owner, management, position, poolReads[i] ?? null, slots.get(poolReads[i] ?? ''), decimals, amounts,
      collectable[i] ?? null, Number(BigInt(at)), now) : null;
    const pool = liquidity && { range: positionRange(liquidity, sqrtPriceOf(slots.get(liquidity.ref.pool))), reserves: reserves.get(liquidity.ref.pool) ?? null, ...lpFeeOf(slots.get(liquidity.ref.pool)) };
    return { id: position.id.toString(), type: 'LIQUIDITY', assets, ...liquidity && pool ? { liquidity, pool } : {} };
  });
  await canonical();
  return { status: incomplete ? 'PARTIAL' : 'COMPLETE', positions: entries, observedAt: now.toISOString(), ...incomplete && counted ? { accounted: true } : {} };
}

/**
 * The part of the fee that goes to the liquidity, from the pool's own `feeProtocol` (slot0's sixth word: four bits for each token, 0 for none, else one part in that many). The two sides are set
 * alike by governance; where they are not, no one figure is true of the pool.
 */
function lpFeeOf(slot0: string | null | undefined): { readonly lpFeeBps?: number } {
  try {
    const word = BigInt(`0x${rpcHex(slot0).slice(2 + 5 * 64, 2 + 6 * 64)}`), [first, second] = [Number(word & 15n), Number(word >> 4n)];
    return first !== second || first !== 0 && (first < 4 || first > 10) ? {} : { lpFeeBps: first === 0 ? 10_000 : 10_000 - Math.ceil(10_000 / first) };
  } catch { return {}; }
}
/** The pool's Q96 square-root price from its slot0, or null when that was not read. */
function sqrtPriceOf(slot0: string | null | undefined): bigint | null {
  try { const sqrt = BigInt(`0x${rpcHex(slot0).slice(2, 66)}`); return sqrt > 0n ? sqrt : null; } catch { return null; }
}
function uniswapView(profile: UniswapCatalogLiquidity, owner: string, management: UniswapManagementScan,
  position: { id: bigint; token0: string; token1: string; fee: number; tickLower: number; tickUpper: number; liquidity: bigint; tokensOwed0: bigint; tokensOwed1: bigint },
  pool: string | null, slot0: string | null | undefined, decimals: ReadonlyMap<string, number>, amounts: [bigint, bigint] | null,
  collectable: readonly [string, string] | null, height: number, now: Date): LiquidityPositionView | null {
  const d0 = decimals.get(position.token0), d1 = decimals.get(position.token1);
  if (!pool || d0 === undefined || d1 === undefined) return null;
  const asset = (address: string, scale: number) => {
    const known = management.catalog ? catalogAsset(management.catalog, { address }) : null;
    return known && known.kind === 'ERC20' && known.decimals === scale ? { symbol: known.symbol, address, decimals: scale } : null;
  };
  const t0 = asset(position.token0, d0), t1 = asset(position.token1, d1);
  // Manageable only on the verified CREATE2 pool of two catalog tokens at a standard tier (the runtime refuses anything else again at Review).
  let verified = false;
  if (t0 && t1) try { verified = catalogPoolOn(profile.chainId, t0, t1, position.fee).pool === pool; } catch { verified = false; }
  let spot: { sqrt: bigint; tick: number } | null;
  try {
    const raw = rpcHex(slot0).slice(2);
    const tickWord = BigInt(`0x${raw.slice(64, 128)}`) & 0xffffffn;
    spot = { sqrt: BigInt(`0x${raw.slice(0, 64)}`), tick: Number(tickWord >= 0x800000n ? tickWord - 0x1000000n : tickWord) };
  } catch { spot = null; }
  const recordedOwed = [position.tokensOwed0.toString(), position.tokensOwed1.toString()] as const;
  const manageable = verified ? { ok: true } as const : { ok: false, reason: 'POOL_NOT_VERIFIED' } as const;
  const view = { manageable, liquidity: position.liquidity.toString(), recordedOwed, collectable };
  return { ref: { protocol: 'UNISWAP_V3', chain: `eip155:${profile.chainId}`, network: management.network, manager: profile.positionManager, pool,
      positionId: position.id.toString(), owner },
    token0: t0 ?? { symbol: shortAddress(position.token0), address: position.token0, decimals: d0 },
    token1: t1 ?? { symbol: shortAddress(position.token1), address: position.token1, decimals: d1 },
    feeTier: position.fee, tickLower: position.tickLower, tickUpper: position.tickUpper,
    // The pool's quote orientation used by Review: token0 per one token1 (a higher tick is a lower quote price).
    price: { base: t1?.symbol ?? shortAddress(position.token1), quote: t0?.symbol ?? shortAddress(position.token0) },
    lowerPrice: uniswapQuotePriceAtTick(position.tickUpper, d0, d1), upperPrice: uniswapQuotePriceAtTick(position.tickLower, d0, d1),
    currentPrice: spot ? uniswapQuotePriceAtSqrt(spot.sqrt, d0, d1) : null,
    rangeState: spot ? uniswapRangeState(spot.tick, position.tickLower, position.tickUpper) : null,
    liquidity: position.liquidity.toString(), principal: amounts ? [amounts[0].toString(), amounts[1].toString()] : [null, null], recordedOwed, collectable,
    status: position.liquidity > 0n ? 'OPEN' : 'EMPTY', manageable, operations: liquidityPositionOperations(view), observedAt: now.toISOString(), observedAtHeight: height };
}
