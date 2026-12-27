// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-AUTOMATION-SOLANA-DEFI-002 (P02): what a Raydium position is owed. The accounts are written with the layouts of Raydium's own SDK and the amounts come from its own functions
 * (`testdata/raydium-owed-official.json`: synthetic values, no chain data), so neither the offsets nor the arithmetic are checked against a copy of the code under test. MOCKED: no endpoint is asked.
 */
import { readFileSync } from 'node:fs';
import { ORCA_WHIRLPOOLS_MAINNET_LIQUIDITY as SOLANA, SOLANA_MAINNET_TOKENS } from '@defi-workflow-engine/action-registry';
import { base58Encode, publicKeyBytes, type SolanaRpc } from '@defi-workflow-engine/reference-compiler';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { liquidityViewValid } from '../domain/copilot-positions';
import type { LiquidityPositionView } from '../domain/liquidity-positions';
import type { ValuePositionAsset } from './defi-positions-evm';
import { positionCertificates } from './defi-positions-solana';
import { raydiumArrayStart, raydiumOwed } from './raydium-owed';
import { decodeRaydiumPool, decodeRaydiumPosition, decodeRaydiumTick, RAYDIUM_CLMM_PROGRAM, RAYDIUM_LOCK_AUTHORITY, RAYDIUM_LOCK_PROGRAM, raydiumLockAddress, raydiumPositionAddress, raydiumPositions,
  raydiumTickArrayAddress } from './raydium-positions';

type Sparse = { readonly size: number; readonly runs: readonly (readonly [number, string])[] };
type Case = { readonly pool: string; readonly nft: string; readonly poolAccount: Sparse; readonly positionAccount: Sparse; readonly arrays: readonly { readonly start: number; readonly data: Sparse }[];
  readonly fees: readonly [string, string]; readonly rewards: readonly string[]; readonly mints: readonly string[]; readonly vaults: readonly string[] };
const official = JSON.parse(readFileSync(new URL('./testdata/raydium-owed-official.json', import.meta.url), 'utf8')) as { readonly now: string; readonly cases: Readonly<Record<string, Case>> };
type Raw = { readonly owner: string; readonly data: Uint8Array };
const raw = ({ size, runs }: Sparse, patch?: (data: Uint8Array) => void): Raw => { const data = new Uint8Array(size); for (const [at, run] of runs) data.set(Buffer.from(run, 'base64'), at); patch?.(data); return { owner: RAYDIUM_CLMM_PROGRAM, data }; };
const now = BigInt(official.now), of = (name: string) => official.cases[name]!;
const ticksOf = (item: Case) => { const position = decodeRaydiumPosition(raw(item.positionAccount)), { spacing } = decodeRaydiumPool(raw(item.poolAccount));
  return [position.tickLower, position.tickUpper].map(tick => decodeRaydiumTick(raw(item.arrays.find(array => array.start === raydiumArrayStart(tick, spacing))!.data), item.pool, tick, spacing)) as [ReturnType<typeof decodeRaydiumTick>, ReturnType<typeof decodeRaydiumTick>]; };

describe('what a Raydium position is owed', () => {
  it.each(Object.keys(official.cases))('agrees with Raydium\'s own SDK, fees and rewards: %s', name => {
    const item = of(name), owed = raydiumOwed(decodeRaydiumPool(raw(item.poolAccount)), decodeRaydiumPosition(raw(item.positionAccount)), ...ticksOf(item), now);
    expect(owed.fees.map(String)).toEqual(item.fees); expect(owed.rewards.slice(0, item.rewards.length).map(String)).toEqual(item.rewards);
    // A reward the pool does not have is owed to nobody.
    expect(owed.rewards.slice(item.rewards.length).every(units => units === 0n)).toBe(true);
  });
  it('finds the array of a tick as the program does, below zero too', () => {
    expect([[120, 3], [1_002, 30], [-120, 3], [-1_002, 30], [-20, 10], [-1_002, 10], [-600, 10]].map(([tick, spacing]) => raydiumArrayStart(tick!, spacing!))).toEqual([0, 0, -180, -1_800, -600, -1_200, -600]);
  });
  it('grows a reward with time only while the pool pays it, and with the liquidity in range', () => {
    const item = of('inRange'), pool = decodeRaydiumPool(raw(item.poolAccount)), position = decodeRaydiumPosition(raw(item.positionAccount)), ticks = ticksOf(item), at = (when: bigint, liquidity = pool.liquidity) => raydiumOwed({ ...pool, liquidity }, position, ...ticks, when);
    const [paying, over] = [0, 1].map(i => pool.rewards[i]!), before = at(paying!.updated), after = at(paying!.updated + 100n);
    expect(after.rewards[0]!).toBeGreaterThan(before.rewards[0]!); expect(after.fees).toEqual(before.fees);
    expect(at(over!.end + 1n).rewards[1]).toBe(at(over!.end + 1_000_000n).rewards[1]);
    expect(at(paying!.updated + 100n, 0n).rewards[0]).toBe(before.rewards[0]);
  });
  it('refuses a tick nobody opened, and an array of another pool or of another place', () => {
    const item = of('inRange'), { spacing } = decodeRaydiumPool(raw(item.poolAccount)), [array] = item.arrays, tick = decodeRaydiumPosition(raw(item.positionAccount)).tickLower;
    expect(() => decodeRaydiumTick(raw(array!.data), item.pool, tick + spacing, spacing)).toThrow(); expect(() => decodeRaydiumTick(raw(array!.data), item.nft, tick, spacing)).toThrow();
    expect(() => decodeRaydiumTick(raw(item.arrays[1]!.data), item.pool, tick, spacing)).toThrow(); expect(() => decodeRaydiumTick(null, item.pool, tick, spacing)).toThrow();
  });
});

const TOKEN = SOLANA.programs.token, key = (seed: number) => base58Encode(Uint8Array.from({ length: 32 }, (_, i) => (seed * 31 + i * 7) % 256)), OWNER = key(1), FEE_NFT = key(9), HELD = key(10);
const token = (mint: string, owner: string, amount: bigint): Raw => { const data = new Uint8Array(165); data.set(publicKeyBytes(mint)); data.set(publicKeyBytes(owner), 32); new DataView(data.buffer).setBigUint64(64, amount, true); data[108] = 1; return { owner: TOKEN, data }; };
const mintOf = (decimals: number): Raw => { const data = new Uint8Array(82); data[44] = decimals; data[45] = 1; return { owner: TOKEN, data }; };
const clock = (): Raw => { const data = new Uint8Array(40); new DataView(data.buffer).setBigUint64(0, 11n, true); new DataView(data.buffer).setBigUint64(32, now, true); return { owner: 'Sysvar1111111111111111111111111111111111111', data }; };
const CLOCK = 'SysvarC1ock11111111111111111111111111111111';
function world(item: Case, more: Readonly<Record<string, Raw | null>> = {}): Record<string, Raw | null> {
  const pool = decodeRaydiumPool(raw(item.poolAccount)), config = new Uint8Array(117); config.set(Buffer.from('daf42168cbcb2b6f', 'hex')); new DataView(config.buffer).setUint32(47, 2_500, true);
  return { [item.pool]: raw(item.poolAccount), [raydiumPositionAddress(item.nft)]: raw(item.positionAccount), [pool.config]: { owner: RAYDIUM_CLMM_PROGRAM, data: config }, [CLOCK]: clock(),
    [pool.vaults[0]]: token(pool.mints[0], item.pool, 5n), [pool.vaults[1]]: token(pool.mints[1], item.pool, 6n), ...Object.fromEntries(item.arrays.map(({ start, data }) => [raydiumTickArrayAddress(item.pool, start), raw(data)])),
    ...Object.fromEntries(item.mints.flatMap((mint, i) => [[mint, mintOf(6)], [item.vaults[i]!, token(mint, item.pool, 2n ** 64n - 1n)]])), ...more };
}
const lock = (item: Case, patch: { readonly mint?: string; readonly certificate?: string; readonly kind?: string } = {}): Raw => { const data = new Uint8Array(241); data.set(Buffer.from(patch.kind ?? '34170507aa5a6cd5', 'hex')); [[9, OWNER], [41, item.pool], [73, raydiumPositionAddress(item.nft)], [105, patch.certificate ?? HELD], [137, patch.mint ?? FEE_NFT]].forEach(([at, address]) => data.set(publicKeyBytes(address as string), at as number)); return { owner: RAYDIUM_LOCK_PROGRAM, data }; };
/** The tokens of these accounts are no real ones, so they have no symbol a surface takes. */
const named = (view: LiquidityPositionView) => ({ ...view, token0: { ...view.token0, symbol: 'AAA' }, token1: { ...view.token1, symbol: 'BBB' } });
const unvalued: ValuePositionAsset = asset => ({ ...asset, valuation: null });
/** `refused`: any request that names this account fails, or with `until` never answers a scan that must end by then. */
async function read(nft: string, accounts: Readonly<Record<string, Raw | null>>, refused?: string, until?: number) {
  const own = key(100), all: Record<string, Raw | null> = { ...accounts, [own]: token(nft, OWNER, 1n) }, asked: (readonly string[])[] = [], encoded = (item: Raw) => ({ owner: item.owner, lamports: 1, executable: false, rentEpoch: 0, data: [Buffer.from(item.data).toString('base64'), 'base64'] });
  const rpc: SolanaRpc = async (method, params) => {
    if (method === 'getGenesisHash') return SOLANA.genesisHash;
    if (method === 'getTokenAccountsByOwner') return { context: { slot: 10 }, value: (params[1] as { programId: string }).programId === TOKEN ? [{ pubkey: own, account: encoded(all[own]!) }] : [] };
    asked.push(params[0] as string[]); if (refused && (params[0] as string[]).includes(refused)) { if (until !== undefined) await new Promise(() => undefined); throw new Error('refused'); }
    const { dataSlice } = params[1] as { dataSlice?: { offset: number; length: number } }, value = (params[0] as string[]).map(address => { const held = all[address]; return held ? encoded(dataSlice ? { ...held, data: held.data.slice(dataSlice.offset, dataSlice.offset + dataSlice.length) } : held) : null; });
    // A node answers no more than the client takes.
    if (value.some(account => account && account.data[0]!.length > 1_000_000)) throw new Error('too large');
    return { context: { slot: 11 }, value };
  };
  return { scan: await raydiumPositions(rpc, OWNER, new Date('2026-12-27T12:00:00Z'), unvalued, await positionCertificates(rpc, OWNER), until), asked };
}

afterEach(() => { vi.useRealTimers(); });
describe('the fees and rewards of a position in a wallet', () => {
  const item = of('inRange');
  it('are what they are now, from the pool, both ticks and the clock of one request', async () => {
    const { scan, asked } = await read(item.nft, world(item)), [found] = scan.positions;
    expect(scan.status).toBe('COMPLETE'); expect(found!.liquidity!.collectable).toEqual(item.fees); expect(liquidityViewValid(named(found!.liquidity!))).toBe(true);
    expect(found!.rewards).toEqual({ state: 'READ', observedAt: '2026-12-27T12:00:00.000Z', items: item.mints.map((address, i) => ({ address, symbol: expect.any(String), decimals: 6, units: item.rewards[i] })) });
    const together = asked.find(keys => keys.includes(CLOCK))!;
    expect(together).toEqual(expect.arrayContaining([item.pool, raydiumPositionAddress(item.nft), ...item.arrays.map(array => raydiumTickArrayAddress(item.pool, array.start))]));
    expect(found!.locked).toBeUndefined();
  });
  it('fall back to what was recorded, marked as the least, when a tick or the clock cannot be read; the position stands', async () => {
    const position = decodeRaydiumPosition(raw(item.positionAccount));
    for (const gone of [raydiumTickArrayAddress(item.pool, item.arrays[0]!.start), CLOCK]) {
      const { scan } = await read(item.nft, world(item, { [gone]: null })), [found] = scan.positions;
      expect(found!.liquidity).toMatchObject({ collectable: null, recordedOwed: position.owed.map(String) });
      expect(found!.rewards).toMatchObject({ state: 'READ', items: item.mints.map((_, i) => ({ units: position.rewards[i]!.owed.toString(), recorded: true })) });
    }
  });
  it('say no more than the reward\'s vault can pay, and are unread, never zero, when its token or its vault is not what the pool names', async () => {
    expect((await read(item.nft, world(item, { [item.vaults[0]!]: token(item.mints[0]!, item.pool, 77n) }))).scan.positions[0]!.rewards).toMatchObject({ items: [{ units: '77' }, { units: item.rewards[1] }] });
    for (const wrong of [{ [item.vaults[0]!]: token(SOLANA_MAINNET_TOKENS.USDC.mint, item.pool, 77n) }, { [item.mints[1]!]: null }])
      expect((await read(item.nft, world(item, wrong))).scan.positions[0]!.rewards).toEqual({ state: 'UNREAD', code: 'RAYDIUM_REWARDS_UNAVAILABLE' });
  });
  it('never cost the position: a token whose account is made huge, or a node that does not answer about rewards or ticks, leaves them unread and the position there', async () => {
    const huge: Raw = { owner: SOLANA.programs.token2022, data: (() => { const data = new Uint8Array(900_000); data[44] = 6; data[45] = 1; return data; })() };
    const found = (await read(item.nft, world(item, { [item.mints[0]!]: huge }))).scan; expect(found.status).toBe('COMPLETE'); expect(found.positions[0]!.rewards).toMatchObject({ state: 'READ', items: [{ units: item.rewards[0] }, {}] });
    for (const about of [item.vaults[0]!, CLOCK]) { const { scan } = await read(item.nft, world(item), about); expect(scan).toMatchObject({ status: 'COMPLETE', positions: [{ id: item.nft }] }); }
    expect((await read(item.nft, world(item), item.vaults[0]!)).scan.positions[0]!.rewards).toEqual({ state: 'UNREAD', code: 'RAYDIUM_REWARDS_UNAVAILABLE' }); expect((await read(item.nft, world(item), CLOCK)).scan.positions[0]!.liquidity!.collectable).toBeNull();
  });
  it('take no more time than the scan has: a node that does not answer is not asked for more, and with no time left nothing extra is asked', async () => {
    vi.useFakeTimers({ now: Date.parse('2026-12-27T12:00:00Z') });
    const start = Date.now(), reading = read(item.nft, world(item), CLOCK, start + 4_000); await vi.advanceTimersByTimeAsync(2_499); let ended = false; void reading.then(() => { ended = true; }); await vi.advanceTimersByTimeAsync(0); expect(ended).toBe(false);
    await vi.advanceTimersByTimeAsync(1); const { scan, asked } = await reading; expect(asked.some(keys => keys.includes(CLOCK))).toBe(true);
    expect(scan).toMatchObject({ status: 'COMPLETE', positions: [{ id: item.nft, rewards: { state: 'UNREAD' }, liquidity: { collectable: null } }] }); expect(asked.some(keys => keys.includes(item.vaults[0]!))).toBe(false);
    const late = await read(item.nft, world(item), undefined, Date.now()); vi.useRealTimers(); expect(late.scan.status).toBe('COMPLETE'); expect(late.asked.some(keys => keys.includes(CLOCK) || keys.includes(item.vaults[0]!))).toBe(false);
  });
  it('of a pool that pays no reward are none, which is a fact', async () => {
    expect((await read(of('sameArray').nft, world(of('sameArray')))).scan.positions[0]!.rewards).toMatchObject({ state: 'READ', items: [] });
  });
});

describe('a position locked in Raydium\'s own program', () => {
  const item = of('inRange'), locked = (patch?: Parameters<typeof lock>[1], more: Readonly<Record<string, Raw | null>> = {}) => read(FEE_NFT, world(item, { [raydiumLockAddress(FEE_NFT)]: lock(item, patch), [HELD]: token(item.nft, RAYDIUM_LOCK_AUTHORITY, 1n), ...more }));
  it('is found by the NFT the lock left in the wallet, says that it is locked and what it is owed, and offers nothing to prepare', async () => {
    const { scan } = await locked(), [found] = scan.positions;
    expect(scan).toMatchObject({ status: 'COMPLETE' }); expect(found).toMatchObject({ id: item.nft, locked: true, liquidity: { ref: { positionId: item.nft, owner: OWNER }, collectable: item.fees, manageable: { ok: false, reason: 'LIQUIDITY_LOCKED' }, operations: [] } });
    expect(liquidityViewValid(named(found!.liquidity!))).toBe(true); expect(found!.rewards).toMatchObject({ state: 'READ' });
  });
  it('is refused when any link of the proof is missing: another lock, an NFT the program does not hold, or one that is somebody else\'s', async () => {
    for (const { scan } of [await locked({ mint: key(77) }), await locked({ kind: '0000000000000000' }), await locked({}, { [HELD]: token(item.nft, OWNER, 1n) }), await locked({}, { [HELD]: token(key(78), RAYDIUM_LOCK_AUTHORITY, 1n) }), await locked({}, { [HELD]: null })])
      expect(scan).toMatchObject({ status: 'PARTIAL', positions: [] });
  });
});
