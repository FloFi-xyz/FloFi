// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-AUTOMATION-COMPLETE-001 (P05): the concentrated liquidity positions of one wallet on Raydium, read from the chain and nothing else. Read only: FloFi prepares no Raydium operation, so
 * no position says it can be managed.
 *
 * A position is an NFT in the wallet. Its account is derived from the mint, and the pool and the pool's fee setting are the accounts it names, each checked to belong to the program. The layouts are
 * the program's own public source (github.com/raydium-io/raydium-clmm, states/personal_position.rs, states/pool.rs, states/config.rs); an account of any other size or kind is refused, never guessed.
 * What is not read: a position whose NFT is locked in another program, the fees earned since the position last moved (the recorded ones are) and the rewards a pool pays.
 */
import { SOLANA_MAINNET_TOKENS } from '@defi-workflow-engine/action-registry';
import { base58Encode, decodeSplTokenAccount, findProgramAddress, orcaLiquidityAmounts, publicKeyBytes, readSolanaAccounts, uniswapQuotePriceAtSqrt, uniswapQuotePriceAtTick,
  uniswapRangeState, type SolanaRpc } from '@defi-workflow-engine/reference-compiler';
import type { DefiPosition, PositionScan } from '../domain/defi-positions.ts';
import type { LiquidityPositionToken, LiquidityPositionView } from '../domain/liquidity-positions.ts';
import { positionRange } from '../domain/pool-range.ts';
import { shortAddress } from '../domain/wallet-portfolio.ts';
import type { ValuePositionAsset } from './defi-positions-evm.ts';
import type { PositionCertificates } from './defi-positions-solana.ts';

/** docs.raydium.io/reference/program-addresses (mainnet-beta). */
export const RAYDIUM_CLMM_PROGRAM = 'CAMMCzo5YL8w4VFF8KVHrK22GGUsp5VTaW7grrKgrWqK';
/** NFTs looked at, and positions valued. One RPC call reads 100 accounts. */
export const RAYDIUM_CERTIFICATE_LIMIT = 100, RAYDIUM_POSITION_LIMIT = 25;
const TOKEN_2022 = 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb', TOKEN = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
const invalid = () => new Error('POSITION_SOLANA_RPC_INVALID');

const viewOf = (data: Uint8Array) => new DataView(data.buffer, data.byteOffset, data.byteLength);
const u64 = (data: Uint8Array, at: number) => viewOf(data).getBigUint64(at, true), u128 = (data: Uint8Array, at: number) => u64(data, at) | u64(data, at + 8) << 64n;
const key = (data: Uint8Array, at: number) => base58Encode(data.slice(at, at + 32));
/** The account's own bytes when it is the program's, of this kind (the first eight bytes of sha256("account:<name>")) and of this size. */
function account(raw: { readonly owner: string; readonly data: Uint8Array } | null | undefined, kind: string, size: number): Uint8Array {
  if (!raw || raw.owner !== RAYDIUM_CLMM_PROGRAM || raw.data.length !== size || Buffer.from(raw.data.slice(0, 8)).toString('hex') !== kind) throw invalid();
  return raw.data;
}
export const raydiumPositionAddress = (mint: string): string => findProgramAddress([new TextEncoder().encode('position'), publicKeyBytes(mint)], RAYDIUM_CLMM_PROGRAM);
export function decodeRaydiumPosition(raw: Parameters<typeof account>[0]) {
  const data = account(raw, '466f967ee60f1975', 281);
  return { mint: key(data, 9), pool: key(data, 41), tickLower: viewOf(data).getInt32(73, true), tickUpper: viewOf(data).getInt32(77, true), liquidity: u128(data, 81), owed: [u64(data, 129), u64(data, 137)] as const };
}
export function decodeRaydiumPool(raw: Parameters<typeof account>[0]) {
  const data = account(raw, 'f7ede3f5d7c3de46', 1_544), pool = { config: key(data, 9), mints: [key(data, 73), key(data, 105)] as const, vaults: [key(data, 137), key(data, 169)] as const,
    /** A pool whose fee follows the market states how at the end of its account; an ordinary one has zeros there. */ fixedFee: data.slice(1_096, 1_176).every(byte => byte === 0),
    decimals: [data[233]!, data[234]!] as const, sqrtPrice: u128(data, 253), tick: viewOf(data).getInt32(269, true) };
  if (pool.sqrtPrice <= 0n || pool.mints[0] === pool.mints[1]) throw invalid();
  return pool;
}
/** The trade fee of a pool in hundredths of a basis point, and what the protocol and its fund take of it in millionths, from the setting the pool names. */
function feeOf(raw: Parameters<typeof account>[0]): { readonly tier: number; readonly taken: number } {
  const view = viewOf(account(raw, 'daf42168cbcb2b6f', 117));
  return { tier: view.getUint32(47, true), taken: view.getUint32(43, true) + view.getUint32(53, true) };
}

const CATALOG = new Map(Object.values(SOLANA_MAINNET_TOKENS).map(token => [token.mint, token]));
function tokenOf(mint: string, decimals: number): LiquidityPositionToken {
  const known = CATALOG.get(mint);
  return { symbol: known && known.decimals === decimals ? known.symbol : shortAddress(mint), address: mint, decimals };
}
/** What a pool's own vault holds of its token, or null when it is not what the pool names. */
function held(raw: { readonly owner: string; readonly data: Uint8Array } | null | undefined, mint: string): string | null {
  if (!raw || raw.owner !== TOKEN && raw.owner !== TOKEN_2022) return null;
  try { const vault = decodeSplTokenAccount(raw.data, raw.owner === TOKEN_2022); return vault.mint === mint ? vault.amount.toString() : null; } catch { return null; }
}

export async function raydiumPositions(rpc: SolanaRpc, owner: string, now: Date, value: ValuePositionAsset, certificates: PositionCertificates): Promise<Pick<PositionScan, 'status' | 'positions' | 'observedAt'>> {
  const observedAt = now.toISOString();
  let partial = certificates.partial || certificates.candidates.length > RAYDIUM_CERTIFICATE_LIMIT, slot = certificates.slot;
  const read = async (keys: string[]) => {
    const snapshot = await readSolanaAccounts((method, params) => rpc(method, [params[0], { ...params[1] as object, minContextSlot: slot }]), keys);
    if (snapshot.slot < slot) throw invalid();
    slot = snapshot.slot;
    return snapshot.accounts;
  };
  const done = (positions: readonly DefiPosition[]) => ({ status: partial ? 'PARTIAL' as const : 'COMPLETE' as const, positions, observedAt });
  const looked = certificates.candidates.slice(0, RAYDIUM_CERTIFICATE_LIMIT).map(candidate => ({ ...candidate, address: raydiumPositionAddress(candidate.mint) }));
  if (!looked.length) return done([]);
  // Which of the wallet's NFTs are positions, and the pool of each.
  const first = await read(looked.map(item => item.address)), found = looked.flatMap((item, i) => {
    if (first[i]?.owner !== RAYDIUM_CLMM_PROGRAM) return [];
    try { return [{ ...item, pool: decodeRaydiumPosition(first[i]).pool }]; } catch { partial = true; return []; }
  });
  if (!found.length) return done([]);
  if (found.length > RAYDIUM_POSITION_LIMIT) partial = true;
  // Each position again with the NFT that proves it and its pool, all at one slot: a range is only said of a price read with it.
  const chosen = found.slice(0, RAYDIUM_POSITION_LIMIT), pools = [...new Set(chosen.map(item => item.pool))];
  const second = await read([...pools, ...chosen.flatMap(item => [item.tokenAccount, item.address])]), poolOf = new Map(pools.flatMap((address, i) => {
    try { return [[address, decodeRaydiumPool(second[i])] as const]; } catch { return []; }
  }));
  // The fee and the reserves of each pool. They change nothing about whose the position is or where its range stands.
  const configs = [...new Set([...poolOf.values()].map(pool => pool.config))], vaults = [...poolOf.values()].flatMap(pool => [...pool.vaults]);
  const third = poolOf.size ? await read([...configs, ...vaults]) : [], extra = new Map([...configs, ...vaults].map((address, i) => [address, third[i]]));
  const positions: DefiPosition[] = [];
  for (const [i, item] of chosen.entries()) {
    try {
      const certificate = second[pools.length + i * 2], pool = poolOf.get(item.pool), position = decodeRaydiumPosition(second[pools.length + i * 2 + 1]);
      if (!pool || !certificate || certificate.owner !== item.program || position.mint !== item.mint || position.pool !== item.pool || position.tickLower >= position.tickUpper) throw invalid();
      const token = decodeSplTokenAccount(certificate.data, item.program === TOKEN_2022);
      if (token.mint !== item.mint || token.owner !== owner || token.state === 0 || token.amount !== 1n) throw invalid();
      if (!position.liquidity && !position.owed[0] && !position.owed[1]) continue;
      const amounts = orcaLiquidityAmounts({ tickCurrentIndex: pool.tick, sqrtPrice: pool.sqrtPrice }, position.tickLower, position.tickUpper, position.liquidity, false);
      const [token0, token1] = [tokenOf(pool.mints[0], pool.decimals[0]), tokenOf(pool.mints[1], pool.decimals[1])], [d0, d1] = pool.decimals, sqrt = pool.sqrtPrice << 32n;
      const fee = feeOf(extra.get(pool.config)), recordedOwed = [position.owed[0].toString(), position.owed[1].toString()] as const, manageable = { ok: false, reason: 'READ_ONLY_PROTOCOL' } as const;
      // The orientation of every pool FloFi does not manage, as Uniswap's: token0 for one token1. `positionRange` turns it to how a person reads the pair.
      const view: LiquidityPositionView = { ref: { protocol: 'RAYDIUM', chain: certificates.chain, network: certificates.network, manager: RAYDIUM_CLMM_PROGRAM, pool: item.pool, positionId: item.mint, owner },
        token0, token1, feeTier: fee.tier, tickLower: position.tickLower, tickUpper: position.tickUpper, price: { base: token1.symbol, quote: token0.symbol },
        lowerPrice: uniswapQuotePriceAtTick(position.tickUpper, d0, d1), upperPrice: uniswapQuotePriceAtTick(position.tickLower, d0, d1), currentPrice: uniswapQuotePriceAtSqrt(sqrt, d0, d1),
        rangeState: uniswapRangeState(pool.tick, position.tickLower, position.tickUpper), liquidity: position.liquidity.toString(), principal: [amounts.amount0.toString(), amounts.amount1.toString()],
        recordedOwed, collectable: null, status: position.liquidity > 0n ? 'OPEN' : 'EMPTY', manageable, operations: [], observedAt, observedAtHeight: slot };
      const reserves = pool.vaults.map((vault, side) => held(extra.get(vault), pool.mints[side]!));
      positions.push({ id: item.mint, type: 'LIQUIDITY', liquidity: view, pool: { range: positionRange(view, sqrt), reserves: reserves[0] !== null && reserves[1] !== null ? [reserves[0]!, reserves[1]!] : null,
          ...pool.fixedFee && fee.taken <= 1_000_000 ? { lpFeeBps: 10_000 - Math.ceil(fee.taken / 100) } : {} },
        assets: [token0, token1].map((token, side) => value({ address: token.address, decimals: token.decimals, symbol: token.symbol, units: view.principal[side]!,
          ...recordedOwed[side] !== '0' && { recordedOwedUnits: recordedOwed[side]! } })) });
    } catch { partial = true; }
  }
  return done(positions);
}
