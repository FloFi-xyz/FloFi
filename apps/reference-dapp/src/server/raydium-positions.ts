// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-AUTOMATION-COMPLETE-001 (P05): the concentrated liquidity positions of one wallet on Raydium, read from the chain and nothing else. Read only: FloFi prepares no Raydium operation, so
 * no position says it can be managed.
 *
 * A position is an NFT in the wallet. Its account is derived from the mint, and the pool and the pool's fee setting are the accounts it names, each checked to belong to the program. The layouts are
 * the program's own public source (github.com/raydium-io/raydium-clmm, states/personal_position.rs, states/pool.rs, states/tick_array.rs, states/config.rs); an account of any other size or kind is
 * refused, never guessed.
 *
 * BUILD-FLOFI-AUTOMATION-SOLANA-DEFI-002 (P02):
 *   owed      the fees and the pool's rewards up to now are worked out from the pool, the position, its two ticks and the clock, all read at one slot (`raydium-owed.ts`). When those cannot be read, what
 *             the position recorded the last time it moved is stated as the least it is owed, as before
 *   locked    a position locked in Raydium's own locking program (Burn & Earn) leaves the wallet another NFT, which collects its fees and can never take its liquidity out. It is shown only when the
 *             whole chain of proof holds: the wallet's NFT names the lock, the lock names the position, and the locking program itself holds the position's NFT
 */
import { SOLANA_MAINNET_TOKENS } from '@defi-workflow-engine/action-registry';
import { base58Encode, decodeSplTokenAccount, findProgramAddress, orcaLiquidityAmounts, publicKeyBytes, readSolanaAccounts, uniswapQuotePriceAtSqrt, uniswapQuotePriceAtTick,
  uniswapRangeState, type SolanaRpc } from '@defi-workflow-engine/reference-compiler';
import type { DefiPosition, PositionReward, PositionRewards, PositionScan } from '../domain/defi-positions.ts';
import type { LiquidityPositionToken, LiquidityPositionView } from '../domain/liquidity-positions.ts';
import { positionRange } from '../domain/pool-range.ts';
import { shortAddress } from '../domain/wallet-portfolio.ts';
import type { ValuePositionAsset } from './defi-positions-evm.ts';
import type { PositionCertificates } from './defi-positions-solana.ts';
import { raydiumArrayStart, raydiumOwed, RAYDIUM_TICKS_PER_ARRAY, type RaydiumPoolReward, type RaydiumTick } from './raydium-owed.ts';

/** docs.raydium.io/reference/program-addresses (mainnet-beta). */
export const RAYDIUM_CLMM_PROGRAM = 'CAMMCzo5YL8w4VFF8KVHrK22GGUsp5VTaW7grrKgrWqK';
/** The locking program and the account that holds what is locked in it (`CLMM_LOCK_PROGRAM_ID`, `CLMM_LOCK_AUTH_ID` of @raydium-io/raydium-sdk-v2). */
export const RAYDIUM_LOCK_PROGRAM = 'LockrWmn6K5twhz3y9w1dQERbmgSaRkfnTeTKbpofwE', RAYDIUM_LOCK_AUTHORITY = 'kN1kEznaF5Xbd8LYuqtEFcxzWSBk5Fv6ygX6SqEGJVy';
/** "account:LockedClmmPositionState", as every lock of a concentrated position on mainnet begins (read on 2026-12-27). */
const LOCKED = '34170507aa5a6cd5';
/** NFTs looked at, and positions valued. One RPC call reads 100 accounts. */
export const RAYDIUM_CERTIFICATE_LIMIT = 100, RAYDIUM_POSITION_LIMIT = 25;
const RPC_ACCOUNTS = 100, CLOCK = 'SysvarC1ock11111111111111111111111111111111', NONE = '11111111111111111111111111111111';
/** Positions whose ticks are read in one request: each tick array is 10 KB. */
const OWED_BATCH = 10, REWARDS = [0, 1, 2] as const, MINT_BYTES = 82;
/** The most each extra read may take, what is kept of the scan's time after them, and the time a scan has when its caller names no end. */
const OPTIONAL_MS = 3_000, KEPT_MS = 1_500, SCAN_MS = 10_000;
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
  return { mint: key(data, 9), pool: key(data, 41), tickLower: viewOf(data).getInt32(73, true), tickUpper: viewOf(data).getInt32(77, true), liquidity: u128(data, 81),
    feeGrowthLast: [u128(data, 97), u128(data, 113)] as const, owed: [u64(data, 129), u64(data, 137)] as const, rewards: REWARDS.map(i => ({ last: u128(data, 145 + 24 * i), owed: u64(data, 161 + 24 * i) })) };
}
export const raydiumLockAddress = (mint: string): string => findProgramAddress([new TextEncoder().encode('locked_position'), publicKeyBytes(mint)], RAYDIUM_LOCK_PROGRAM);
/** Which position the lock of the fee NFT `mint` holds, and in which token account its own NFT is (`LockClPositionLayoutV2`). */
export function decodeRaydiumLock(raw: Parameters<typeof account>[0], mint: string) {
  if (!raw || raw.owner !== RAYDIUM_LOCK_PROGRAM || raw.data.length !== 241 || Buffer.from(raw.data.slice(0, 8)).toString('hex') !== LOCKED || key(raw.data, 137) !== mint) throw invalid();
  return { pool: key(raw.data, 41), position: key(raw.data, 73), certificate: key(raw.data, 105) };
}
export const raydiumTickArrayAddress = (pool: string, start: number): string => {
  const index = new Uint8Array(4); new DataView(index.buffer).setInt32(0, start, false);
  return findProgramAddress([new TextEncoder().encode('tick_array'), publicKeyBytes(pool), index], RAYDIUM_CLMM_PROGRAM);
};
/** One tick of a pool's array. One nobody opened, or an array of another pool, is refused. */
export function decodeRaydiumTick(raw: Parameters<typeof account>[0], pool: string, tick: number, spacing: number): RaydiumTick {
  const data = account(raw, 'c09b55cd31f9812a', 10_240), start = raydiumArrayStart(tick, spacing), index = (tick - start) / spacing, at = 44 + 168 * index;
  if (key(data, 8) !== pool || viewOf(data).getInt32(40, true) !== start || !Number.isInteger(index) || index >= RAYDIUM_TICKS_PER_ARRAY || viewOf(data).getInt32(at, true) !== tick || u128(data, at + 20) === 0n) throw invalid();
  return { tick, fees: [u128(data, at + 36), u128(data, at + 52)], rewards: REWARDS.map(i => u128(data, at + 68 + 16 * i)) };
}
export function decodeRaydiumPool(raw: Parameters<typeof account>[0]) {
  const data = account(raw, 'f7ede3f5d7c3de46', 1_544), pool = { config: key(data, 9), mints: [key(data, 73), key(data, 105)] as const, vaults: [key(data, 137), key(data, 169)] as const,
    /** A pool whose fee follows the market states how at the end of its account; an ordinary one has zeros there. */ fixedFee: data.slice(1_096, 1_176).every(byte => byte === 0),
    decimals: [data[233]!, data[234]!] as const, spacing: viewOf(data).getUint16(235, true), liquidity: u128(data, 237), sqrtPrice: u128(data, 253), tick: viewOf(data).getInt32(269, true),
    feeGrowth: [u128(data, 277), u128(data, 293)] as const, rewards: REWARDS.map((i): RaydiumPoolReward | null => { const at = 397 + 169 * i, mint = key(data, at + 57);
      return mint === NONE ? null : { mint, vault: key(data, at + 89), open: u64(data, at + 1), end: u64(data, at + 9), updated: u64(data, at + 17), perSecond: u128(data, at + 25), emitted: u64(data, at + 41), growth: u128(data, at + 153) }; }) };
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
/** The decimals of a reward's token, or null when the account is no mint. */
function decimalsOf(raw: { readonly owner: string; readonly data: Uint8Array } | null | undefined): number | null {
  return raw && (raw.owner === TOKEN || raw.owner === TOKEN_2022) && raw.data.length === MINT_BYTES && raw.data[45] === 1 && raw.data[44]! <= 18 ? raw.data[44]! : null;
}
type Pool = ReturnType<typeof decodeRaydiumPool>;
type Chosen = { readonly mint: string; readonly tokenAccount: string; readonly program: string; readonly address: string; readonly pool: string; /** Its lock, when the wallet holds the fee NFT and not the position's own. */ readonly lock?: { readonly address: string; readonly certificate: string } };
type Owed = ReturnType<typeof raydiumOwed>;

export async function raydiumPositions(rpc: SolanaRpc, owner: string, now: Date, value: ValuePositionAsset, certificates: PositionCertificates, until: number = Date.now() + SCAN_MS): Promise<Pick<PositionScan, 'status' | 'positions' | 'observedAt'>> {
  const observedAt = now.toISOString();
  let partial = certificates.partial || certificates.candidates.length > RAYDIUM_CERTIFICATE_LIMIT, slot = certificates.slot;
  const read = async (keys: string[], more: object = {}) => {
    const snapshot = await readSolanaAccounts((method, params) => rpc(method, [params[0], { ...params[1] as object, ...more, minContextSlot: slot }]), keys);
    if (snapshot.slot < slot) throw invalid();
    slot = snapshot.slot;
    return snapshot.accounts;
  };
  const done = (positions: readonly DefiPosition[]) => ({ status: partial ? 'PARTIAL' as const : 'COMPLETE' as const, positions, observedAt });
  /** More accounts than one request takes, where they need not be of one slot. */
  const readMany = async (keys: readonly string[], more: object = {}) => { const found = new Map<string, Awaited<ReturnType<typeof read>>[number]>();
    for (let i = 0; i < keys.length; i += RPC_ACCOUNTS) { const part = keys.slice(i, i + RPC_ACCOUNTS), accounts = await read(part, more); part.forEach((address, j) => found.set(address, accounts[j]!)); }
    return found; };
  const looked = certificates.candidates.slice(0, RAYDIUM_CERTIFICATE_LIMIT).map(candidate => ({ ...candidate, address: raydiumPositionAddress(candidate.mint), lock: raydiumLockAddress(candidate.mint) }));
  if (!looked.length) return done([]);
  // Which of the wallet's NFTs are positions, or collect for a locked one, and the pool of each.
  const first = await readMany([...looked.map(item => item.address), ...looked.map(item => item.lock)]), found = looked.flatMap(({ lock, ...item }): Chosen[] => {
    const own = first.get(item.address), held = first.get(lock);
    try {
      if (own?.owner === RAYDIUM_CLMM_PROGRAM) return [{ ...item, pool: decodeRaydiumPosition(own).pool }];
      if (held?.owner === RAYDIUM_LOCK_PROGRAM && held.data.length === 241) { const { pool, position, certificate } = decodeRaydiumLock(held, item.mint); return [{ ...item, address: position, pool, lock: { address: lock, certificate } }]; }
    } catch { partial = true; }
    return [];
  });
  if (!found.length) return done([]);
  // The wallet's own positions before the locked ones: anyone can send a lock's NFT, and it takes more of a request.
  found.sort((a, b) => Number(Boolean(a.lock)) - Number(Boolean(b.lock)));
  // Each position again with the NFT that proves it and its pool, all at one slot: a range is only said of a price read with it. What does not fit one request is said to be missing.
  const chosen: Chosen[] = [], asked = new Set<string>();
  for (const item of found) {
    const keys = [item.pool, item.tokenAccount, item.address, ...item.lock ? [item.lock.address, item.lock.certificate] : []].filter(address => !asked.has(address));
    if (chosen.length >= RAYDIUM_POSITION_LIMIT || asked.size + keys.length > RPC_ACCOUNTS) { partial = true; break; }
    keys.forEach(address => asked.add(address)); chosen.push(item);
  }
  const together = [...asked], second = await read(together), at = new Map(together.map((address, i) => [address, second[i]])), pools = [...new Set(chosen.map(item => item.pool))], poolOf = new Map(pools.flatMap(address => {
    try { return [[address, decodeRaydiumPool(at.get(address))] as const]; } catch { return []; }
  }));
  // The fee and the reserves of each pool. They change nothing about whose the position is or where its range stands.
  const configs = [...new Set([...poolOf.values()].map(pool => pool.config))], vaults = [...poolOf.values()].flatMap(pool => [...pool.vaults]);
  const extra = poolOf.size ? await readMany([...new Set([...configs, ...vaults])]) : new Map<string, never>(), paid = [...poolOf.values()].flatMap(pool => pool.rewards.flatMap(reward => reward ?? []));
  // What a pool pays beside its fees, and what was earned up to now, are extra: neither may fail the positions, nor take the time they have. Of a mint only its first bytes are asked, because whoever makes a token
  // decides how long its account is.
  // One that did not answer in time still holds the endpoint's queue, so nothing extra is asked after it.
  let stuck = false;
  const optional = async <T,>(work: () => Promise<T>, none: T): Promise<T> => {
    const patience = Math.min(OPTIONAL_MS, until - KEPT_MS - Date.now()); let timer: ReturnType<typeof setTimeout> | undefined;
    if (patience <= 0 || stuck) return none;
    try { return await Promise.race([work(), new Promise<T>(resolve => { timer = setTimeout(() => { stuck = true; resolve(none); }, patience); })]); } catch { return none; } finally { clearTimeout(timer); }
  };
  const owedOf = await optional(() => owedNow(chosen, poolOf, at, read), new Map<string, Owed>());
  const bonus = paid.length ? await optional(async () => new Map([...await readMany([...new Set(paid.map(reward => reward.vault))]), ...await readMany([...new Set(paid.map(reward => reward.mint))], { dataSlice: { offset: 0, length: MINT_BYTES } })]), new Map<string, Raw>()) : new Map<string, Raw>();
  const positions: DefiPosition[] = [];
  for (const item of chosen) {
    try {
      const pool = poolOf.get(item.pool), position = decodeRaydiumPosition(at.get(item.address));
      if (!pool || position.pool !== item.pool || position.tickLower >= position.tickUpper) throw invalid();
      holds(at.get(item.tokenAccount), item.program, item.mint, owner);
      if (item.lock) {
        const lock = decodeRaydiumLock(at.get(item.lock.address), item.mint), certificate = at.get(lock.certificate);
        if (lock.position !== item.address || lock.pool !== item.pool || lock.certificate !== item.lock.certificate || !certificate || certificate.owner !== TOKEN && certificate.owner !== TOKEN_2022) throw invalid();
        holds(certificate, certificate.owner, position.mint, RAYDIUM_LOCK_AUTHORITY);
      } else if (position.mint !== item.mint) throw invalid();
      if (!position.liquidity && !position.owed[0] && !position.owed[1] && position.rewards.every(reward => !reward.owed)) continue;
      const amounts = orcaLiquidityAmounts({ tickCurrentIndex: pool.tick, sqrtPrice: pool.sqrtPrice }, position.tickLower, position.tickUpper, position.liquidity, false);
      const [token0, token1] = [tokenOf(pool.mints[0], pool.decimals[0]), tokenOf(pool.mints[1], pool.decimals[1])], [d0, d1] = pool.decimals, sqrt = pool.sqrtPrice << 32n;
      const fee = feeOf(extra.get(pool.config)), recordedOwed = [position.owed[0].toString(), position.owed[1].toString()] as const, manageable = { ok: false, reason: item.lock ? 'LIQUIDITY_LOCKED' : 'READ_ONLY_PROTOCOL' } as const;
      // Without liquidity nothing grows: what was recorded is all there is.
      const owed = position.liquidity ? owedOf.get(item.address) ?? null : { fees: position.owed, rewards: position.rewards.map(reward => reward.owed) };
      // The orientation of every pool FloFi does not manage, as Uniswap's: token0 for one token1. `positionRange` turns it to how a person reads the pair.
      const view: LiquidityPositionView = { ref: { protocol: 'RAYDIUM', chain: certificates.chain, network: certificates.network, manager: RAYDIUM_CLMM_PROGRAM, pool: item.pool, positionId: position.mint, owner },
        token0, token1, feeTier: fee.tier, tickLower: position.tickLower, tickUpper: position.tickUpper, price: { base: token1.symbol, quote: token0.symbol },
        lowerPrice: uniswapQuotePriceAtTick(position.tickUpper, d0, d1), upperPrice: uniswapQuotePriceAtTick(position.tickLower, d0, d1), currentPrice: uniswapQuotePriceAtSqrt(sqrt, d0, d1),
        rangeState: uniswapRangeState(pool.tick, position.tickLower, position.tickUpper), liquidity: position.liquidity.toString(), principal: [amounts.amount0.toString(), amounts.amount1.toString()],
        recordedOwed, collectable: owed && [owed.fees[0].toString(), owed.fees[1].toString()], status: position.liquidity > 0n ? 'OPEN' : 'EMPTY', manageable, operations: [], observedAt, observedAtHeight: slot };
      const reserves = pool.vaults.map((vault, side) => held(extra.get(vault), pool.mints[side]!));
      positions.push({ id: position.mint, type: 'LIQUIDITY', liquidity: view, rewards: rewardsOf(pool, position, owed, bonus, observedAt), ...item.lock ? { locked: true as const } : {}, pool: { range: positionRange(view, sqrt), reserves: reserves[0] !== null && reserves[1] !== null ? [reserves[0]!, reserves[1]!] : null,
          ...pool.fixedFee && fee.taken <= 1_000_000 ? { lpFeeBps: 10_000 - Math.ceil(fee.taken / 100) } : {} },
        assets: [token0, token1].map((token, side) => value({ address: token.address, decimals: token.decimals, symbol: token.symbol, units: view.principal[side]!,
          ...recordedOwed[side] !== '0' && { recordedOwedUnits: recordedOwed[side]! } })) });
    } catch { partial = true; }
  }
  return done(positions);
}

type Raw = { readonly owner: string; readonly data: Uint8Array } | null | undefined;
/** That `owner` holds the one NFT of `mint` in this token account. */
function holds(raw: Raw, program: string, mint: string, owner: string): void {
  if (!raw || raw.owner !== program) throw invalid();
  const token = decodeSplTokenAccount(raw.data, program === TOKEN_2022);
  if (token.mint !== mint || token.owner !== owner || token.state === 0 || token.amount !== 1n) throw invalid();
}
/**
 * What each position with liquidity is owed now, by its account. The pool, the position, both ticks and the clock come from one request, so they are of one slot. Whatever cannot be read leaves that
 * position out, and what it had recorded stands.
 */
async function owedNow(chosen: readonly Chosen[], pools: ReadonlyMap<string, Pool>, at: ReadonlyMap<string, Raw>, read: (keys: string[]) => Promise<readonly Raw[]>): Promise<Map<string, Owed>> {
  const wanted = chosen.flatMap(item => {
    try {
      const pool = pools.get(item.pool), { liquidity, tickLower, tickUpper } = decodeRaydiumPosition(at.get(item.address));
      return !pool || !liquidity || !pool.spacing ? [] : [{ ...item, arrays: [tickLower, tickUpper].map(tick => raydiumTickArrayAddress(item.pool, raydiumArrayStart(tick, pool.spacing))) }];
    } catch { return []; }
  }), owed = new Map<string, Owed>();
  for (let i = 0; i < wanted.length; i += OWED_BATCH) {
    const batch = wanted.slice(i, i + OWED_BATCH), keys = [...new Set([CLOCK, ...batch.flatMap(item => [item.pool, item.address, ...item.arrays])])];
    let accounts: readonly Raw[], now: bigint;
    try { accounts = await read(keys); const clock = accounts[0]; if (!clock || clock.owner !== 'Sysvar1111111111111111111111111111111111111' || clock.data.length !== 40) continue; now = u64(clock.data, 32); } catch { continue; }
    const of = new Map(keys.map((address, j) => [address, accounts[j]]));
    for (const item of batch) try {
      const pool = decodeRaydiumPool(of.get(item.pool)), position = decodeRaydiumPosition(of.get(item.address));
      const [lower, upper] = [position.tickLower, position.tickUpper].map((tick, side) => decodeRaydiumTick(of.get(item.arrays[side]!), item.pool, tick, pool.spacing));
      owed.set(item.address, raydiumOwed(pool, position, lower!, upper!, now));
    } catch { /* what it had recorded stands */ }
  }
  return owed;
}
/** The pool's rewards for one position. The program pays no more than the reward's vault holds, so neither does this say more. */
function rewardsOf(pool: Pool, position: ReturnType<typeof decodeRaydiumPosition>, owed: Owed | { readonly rewards: readonly bigint[] } | null, extra: ReadonlyMap<string, Raw>, observedAt: string): PositionRewards {
  const items: PositionReward[] = [];
  for (const [i, reward] of pool.rewards.entries()) {
    if (!reward) continue;
    const decimals = decimalsOf(extra.get(reward.mint)), vault = held(extra.get(reward.vault), reward.mint), units = owed ? owed.rewards[i]! : position.rewards[i]!.owed;
    if (decimals === null || vault === null) return { state: 'UNREAD', code: 'RAYDIUM_REWARDS_UNAVAILABLE' };
    const token = tokenOf(reward.mint, decimals);
    items.push({ address: token.address, symbol: token.symbol, decimals, units: (units < BigInt(vault) ? units : BigInt(vault)).toString(), ...owed ? {} : { recorded: true as const } });
  }
  return { state: 'READ', items, observedAt };
}
