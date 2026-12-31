// SPDX-License-Identifier: AGPL-3.0-only
import { createHash } from 'node:crypto';
import { ORCA_WHIRLPOOLS_MAINNET_LIQUIDITY as profile } from '@defi-workflow-engine/action-registry';
import { describe, expect, it } from 'vitest';
import { decodeOrcaTick, orcaPositionFees, publicKeyBytes } from '../src/index.js';

/**
 * BUILD-FLOFI-CLAIM-AND-YIELD-AUTOMATION-001: the fees a Whirlpool position earned since its last checkpoint. The same function was compared with the program itself on mainnet-beta, read-only
 * (`docs/builds/evidence/ORCA-ACCRUED-FEES-2026-12-31.json`); these cases are synthetic.
 */
const POOL = profile.pool.address, SPACING = 64, ONE = 1n << 64n, MAX = (1n << 128n) - 1n, START = -5_632;
const put = (view: DataView, at: number, value: bigint) => { view.setBigUint64(at, value & ONE - 1n, true); view.setBigUint64(at + 8, value >> 64n, true); };
const bytes = (size: number, discriminator: string) => { const data = new Uint8Array(size); data.set(Buffer.from(discriminator, 'hex')); return { data, view: new DataView(data.buffer) }; };
const pool = (tick: number, a: bigint, b: bigint) => { const { data, view } = bytes(653, '3f95d10ce1806309'); view.setInt32(81, tick, true); put(view, 165, a); put(view, 245, b); return data; };
const position = (over: { liquidity?: bigint; lower?: number; upper?: number; checkpoint?: readonly [bigint, bigint]; owed?: readonly [bigint, bigint] } = {}) => { const { data, view } = bytes(216, profile.positionDiscriminator);
  data.set(publicKeyBytes(POOL), 8); put(view, 72, over.liquidity ?? 1_000n); view.setInt32(88, over.lower ?? -640, true); view.setInt32(92, over.upper ?? 640, true); put(view, 96, over.checkpoint?.[0] ?? 0n); view.setBigUint64(112, over.owed?.[0] ?? 0n, true); put(view, 120, over.checkpoint?.[1] ?? 0n); view.setBigUint64(136, over.owed?.[1] ?? 0n, true); return data; };
type Ticks = Readonly<Record<number, readonly [bigint, bigint]>>;
const fixed = (start: number, ticks: Ticks, of = POOL) => { const { data, view } = bytes(9_988, profile.tickArrayDiscriminator); view.setInt32(8, start, true); data.set(publicKeyBytes(of), 9_956);
  for (const [tick, [a, b]] of Object.entries(ticks)) { const at = 12 + (Number(tick) - start) / SPACING * 113; data[at] = 1; put(view, at + 33, a); put(view, at + 49, b); } return data; };
const DYNAMIC = createHash('sha256').update('account:DynamicTickArray').digest('hex').slice(0, 16);
const dynamic = (start: number, ticks: Ticks) => { const known = new Map(Object.entries(ticks).map(([tick, value]) => [(Number(tick) - start) / SPACING, value])), { data, view } = bytes(60 + 88 + known.size * 112, DYNAMIC); view.setInt32(8, start, true); data.set(publicKeyBytes(POOL), 12);
  let at = 60; for (let i = 0; i < 88; i++) { const value = known.get(i); if (value) { data[at] = 1; put(view, at + 33, value[0]); put(view, at + 49, value[1]); at += 113; } else at += 1; } return data; };
const fees = (tick: number, global: readonly [bigint, bigint], low: readonly [bigint, bigint], high: readonly [bigint, bigint], held = position(), kind: typeof fixed | typeof dynamic = fixed) => orcaPositionFees(pool(tick, ...global), held, kind(START, { [-640]: low }), kind(0, { 640: high }), SPACING);

describe('fees of a Whirlpool position that nobody touched', () => {
  it.each([['fixed', fixed], ['dynamic', dynamic]] as const)('are the growth inside its range, with %s tick arrays', (_, kind) => {
    // In range: everything but what grew below and above it.
    expect(fees(0, [10n * ONE, 6n * ONE], [2n * ONE, ONE], [3n * ONE, ONE], position(), kind)).toEqual([5_000n, 4_000n]);
    // Below its range, and above it: what grew while the price was inside.
    expect(fees(-900, [10n * ONE, 0n], [7n * ONE, 0n], [3n * ONE, 0n], position(), kind)).toEqual([4_000n, 0n]); expect(fees(900, [10n * ONE, 0n], [2n * ONE, 0n], [9n * ONE, 0n], position(), kind)).toEqual([7_000n, 0n]);
  });
  it('are added to what was recorded, from the checkpoint on', () => { expect(fees(0, [10n * ONE, 0n], [0n, 0n], [0n, 0n], position({ checkpoint: [4n * ONE, 0n], owed: [11n, 22n] }))).toEqual([6_011n, 22n]); });
  it('wrap as the program’s counters do, and round down', () => {
    expect(fees(0, [5n, 0n], [MAX - 4n, 0n], [0n, 0n], position({ liquidity: ONE }))).toEqual([10n, 0n]); expect(fees(0, [ONE / 2n, 0n], [0n, 0n], [0n, 0n], position({ liquidity: 3n }))).toEqual([1n, 0n]);
    // A product the program cannot hold credits nothing there, so it is not said to be due.
    expect(fees(0, [MAX, 0n], [0n, 0n], [0n, 0n], position({ liquidity: ONE, owed: [9n, 0n] }))).toEqual([9n, 0n]);
  });
  it('are not guessed from an account that is not the right one', () => {
    const held = position(), at = pool(0, ONE, 0n), high = fixed(0, { 640: [0n, 0n] }); for (const wrong of [new Uint8Array(16), fixed(0, {}), fixed(START, {}, profile.token0.mint), fixed(START, {}).slice(0, 5_000)]) expect(() => orcaPositionFees(at, held, wrong, high, SPACING)).toThrow('ORCA_TICK_ARRAY_INVALID');
    expect(() => orcaPositionFees(at, new Uint8Array(216), fixed(START, {}), high, SPACING)).toThrow('ORCA_POSITION_INVALID'); expect(() => decodeOrcaTick(fixed(START, {}), POOL, -639, SPACING)).toThrow('ORCA_TICK_ARRAY_INVALID');
  });
});
