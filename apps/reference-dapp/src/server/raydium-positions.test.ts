// SPDX-License-Identifier: AGPL-3.0-only
/** BUILD-FLOFI-AUTOMATION-COMPLETE-001 (P05): the Raydium reader over accounts written byte by byte as the program's own source lays them out. MOCKED: no endpoint is asked. */
import { ORCA_WHIRLPOOLS_MAINNET_LIQUIDITY as SOLANA, SOLANA_MAINNET_TOKENS } from '@defi-workflow-engine/action-registry';
import { base58Encode, orcaSqrtPriceAtTick, publicKeyBytes, type SolanaRpc } from '@defi-workflow-engine/reference-compiler';
import { describe, expect, it } from 'vitest';
import { liquidityPositionChoiceValid, liquidityPositionRefValid } from '../domain/liquidity-positions';
import { liquidityPositionActions } from '../domain/liquidity-position-choice';
import { liquidityViewValid, positionScanFacts } from '../domain/copilot-positions';
import type { ValuePositionAsset } from './defi-positions-evm';
import { positionCertificates } from './defi-positions-solana';
import { RAYDIUM_CLMM_PROGRAM, raydiumPositionAddress, raydiumPositions } from './raydium-positions';

const { SOL, USDC } = SOLANA_MAINNET_TOKENS, TOKEN = SOLANA.programs.token, TOKEN_2022 = SOLANA.programs.token2022;
const key = (seed: number) => base58Encode(Uint8Array.from({ length: 32 }, (_, i) => (seed * 31 + i * 7) % 256));
const OWNER = key(1), POOL = key(2), CONFIG = key(3), VAULTS = [key(4), key(5)] as const;
const NOW = new Date('2026-12-25T12:00:00Z');
type Raw = { readonly owner: string; readonly data: Uint8Array };
function bytes(size: number, kind: string, write: (view: DataView, put: (at: number, address: string) => void) => void): Uint8Array {
  const data = new Uint8Array(size); data.set(Buffer.from(kind, 'hex'));
  write(new DataView(data.buffer), (at, address) => data.set(publicKeyBytes(address), at));
  return data;
}
const wide = (view: DataView, at: number, value: bigint) => { view.setBigUint64(at, value & 0xffff_ffff_ffff_ffffn, true); view.setBigUint64(at + 8, value >> 64n, true); };
const token = (mint: string, owner: string, amount: bigint): Uint8Array => { const data = new Uint8Array(165); data.set(publicKeyBytes(mint)); data.set(publicKeyBytes(owner), 32); new DataView(data.buffer).setBigUint64(64, amount, true); data[108] = 1; return data; };
const pool = (tick: number, patch: { readonly owner?: string; readonly size?: number } = {}): Raw => ({ owner: patch.owner ?? RAYDIUM_CLMM_PROGRAM, data: bytes(patch.size ?? 1_544, 'f7ede3f5d7c3de46', (view, put) => {
  put(9, CONFIG); put(73, SOL.mint); put(105, USDC.mint); put(137, VAULTS[0]); put(169, VAULTS[1]); view.setUint8(233, 9); view.setUint8(234, 6); view.setUint16(235, 1, true);
  wide(view, 253, orcaSqrtPriceAtTick(tick)); view.setInt32(269, tick, true); }) });
const position = (mint: string, lower: number, upper: number, liquidity: bigint, owed: readonly [bigint, bigint] = [0n, 0n]): Raw => ({ owner: RAYDIUM_CLMM_PROGRAM, data: bytes(281, '466f967ee60f1975', (view, put) => {
  put(9, mint); put(41, POOL); view.setInt32(73, lower, true); view.setInt32(77, upper, true); wide(view, 81, liquidity); view.setBigUint64(129, owed[0], true); view.setBigUint64(137, owed[1], true); }) });
const config = (fee: number): Raw => ({ owner: RAYDIUM_CLMM_PROGRAM, data: bytes(117, 'daf42168cbcb2b6f', view => { view.setUint32(47, fee, true); }) });

/** A wallet that holds one NFT of each `mint`, in the program given, beside whatever accounts there are. */
function chain(nfts: readonly { readonly mint: string; readonly program?: string; readonly amount?: bigint }[], accounts: Readonly<Record<string, Raw>>) {
  const calls: string[] = [], held = nfts.map(({ mint, program = TOKEN, amount = 1n }, i) => ({ mint, program, address: key(100 + i), data: token(mint, OWNER, amount) }));
  const all: Record<string, Raw> = { ...accounts, ...Object.fromEntries(held.map(item => [item.address, { owner: item.program, data: item.data }])) };
  const encoded = ({ owner, data }: Raw) => ({ owner, lamports: 1, executable: false, rentEpoch: 0, data: [Buffer.from(data).toString('base64'), 'base64'] });
  const rpc: SolanaRpc = async (method, params) => {
    calls.push(method);
    if (method === 'getGenesisHash') return SOLANA.genesisHash;
    if (method === 'getTokenAccountsByOwner') { const { programId } = params[1] as { programId: string };
      return { context: { slot: 10 }, value: held.filter(item => item.program === programId).map(item => ({ pubkey: item.address, account: encoded({ owner: item.program, data: item.data }) })) }; }
    if (method === 'getMultipleAccounts') return { context: { slot: 11 }, value: (params[0] as string[]).map(address => all[address] ? encoded(all[address]) : null) };
    throw new Error(`unexpected ${method}`);
  };
  return { rpc, calls };
}
const unvalued: ValuePositionAsset = asset => ({ ...asset, valuation: null });
const read = async ({ rpc }: Pick<ReturnType<typeof chain>, 'rpc'>) => raydiumPositions(rpc, OWNER, NOW, unvalued, await positionCertificates(rpc, OWNER));
const MINT = key(50), WORLD = (tick: number, own: Raw) => ({ [POOL]: pool(tick), [CONFIG]: config(2_500), [raydiumPositionAddress(MINT)]: own, [VAULTS[0]]: { owner: TOKEN, data: token(SOL.mint, POOL, 5_000_000_000n) },
  [VAULTS[1]]: { owner: TOKEN, data: token(USDC.mint, POOL, 900_000_000n) } });
// SOL at about $150: a tick of the raw price 0.15 (USDC has six decimals, SOL nine).
const AT = Math.floor(Math.log(0.15) / Math.log(1.0001));

describe('a Raydium position of a wallet', () => {
  it('states its range as a person reads it, what is in it, what was recorded as owed and what the pool holds; and offers nothing to prepare', async () => {
    const scan = await read(chain([{ mint: MINT }], WORLD(AT, position(MINT, AT - 1_000, AT + 1_000, 10n ** 10n, [7n, 9n])))), [found] = scan.positions, view = found!.liquidity!;
    expect(scan).toMatchObject({ status: 'COMPLETE', observedAt: NOW.toISOString() }); expect(scan.positions).toHaveLength(1);
    expect(view).toMatchObject({ ref: { protocol: 'RAYDIUM', network: 'Solana', manager: RAYDIUM_CLMM_PROGRAM, pool: POOL, positionId: MINT, owner: OWNER }, feeTier: 2_500, rangeState: 'IN_RANGE', status: 'OPEN',
      token0: { symbol: 'SOL' }, token1: { symbol: 'USDC' }, recordedOwed: ['7', '9'], collectable: null, manageable: { ok: false, reason: 'READ_ONLY_PROTOCOL' }, operations: [] });
    const { range, reserves } = found!.pool!;
    expect(range).toMatchObject({ base: 'SOL', quote: 'USDC', full: false }); expect(Number(range.current)).toBeCloseTo(150, 0); expect(Number(range.lower)).toBeLessThan(150); expect(Number(range.upper)).toBeGreaterThan(150);
    expect(reserves).toEqual(['5000000000', '900000000']); expect(found!.assets.map(asset => asset.recordedOwedUnits)).toEqual(['7', '9']); expect(found!.assets.every(asset => BigInt(asset.units!) > 0n)).toBe(true);
    // Every surface that reads positions takes it, and none can turn it into an operation.
    expect(liquidityViewValid(view)).toBe(true); expect(liquidityPositionRefValid(view.ref)).toBe(true); expect(liquidityPositionActions(view)).toEqual([]);
    expect(liquidityPositionChoiceValid({ position: view.ref, operation: 'EXIT', partBps: null, close: true })).toBe(false);
    expect(positionScanFacts({ namespace: 'solana', address: OWNER }, [{ protocol: 'Raydium CLMM', ...scan }]).positions).toEqual([view]);
  });
  it('says on which side of its range the price is, by the pool\'s own rule', async () => {
    const at = async (tick: number) => (await read(chain([{ mint: MINT }], WORLD(tick, position(MINT, AT - 10, AT + 10, 10n ** 10n))))).positions[0]!.liquidity!.rangeState;
    expect([await at(AT - 11), await at(AT - 10), await at(AT + 9), await at(AT + 10)]).toEqual(['BELOW_RANGE', 'IN_RANGE', 'IN_RANGE', 'ABOVE_RANGE']);
  });
  it('is found by its NFT alone, in either token program, and one that holds nothing any more is not listed', async () => {
    const other = key(51), world = { ...WORLD(AT, position(MINT, AT - 10, AT + 10, 1_000n)), [raydiumPositionAddress(other)]: position(other, AT - 10, AT + 10, 0n) };
    expect((await read(chain([{ mint: key(60) }, { mint: MINT, program: TOKEN_2022 }, { mint: other }], world)))).toMatchObject({ status: 'COMPLETE', positions: [{ id: MINT }] });
    // Two units of a mint are no certificate, and a wallet without any asks for no account at all.
    const none = chain([{ mint: MINT, amount: 2n }], world);
    expect(await read(none)).toMatchObject({ status: 'COMPLETE', positions: [] }); expect(none.calls).not.toContain('getMultipleAccounts');
  });
  it('refuses an account that is not the program\'s, or not of its size, and never says the wallet has no position then', async () => {
    const mine = position(MINT, AT - 10, AT + 10, 1_000n);
    for (const world of [{ ...WORLD(AT, mine), [POOL]: pool(AT, { owner: TOKEN }) }, { ...WORLD(AT, mine), [POOL]: pool(AT, { size: 1_545 }) }, { ...WORLD(AT, mine), [CONFIG]: config(2_500) && { owner: TOKEN, data: new Uint8Array(117) } },
      WORLD(AT, { ...mine, data: mine.data.slice(0, 280) }), WORLD(AT, position(key(52), AT - 10, AT + 10, 1_000n))]) expect(await read(chain([{ mint: MINT }], world))).toMatchObject({ status: 'PARTIAL', positions: [] });
    // A vault that is not the pool's costs the reserves alone.
    expect((await read(chain([{ mint: MINT }], { ...WORLD(AT, mine), [VAULTS[1]]: { owner: TOKEN, data: token(SOL.mint, POOL, 1n) } }))).positions[0]!.pool!.reserves).toBeNull();
  });
});
