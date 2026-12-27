// SPDX-License-Identifier: AGPL-3.0-only
/**
 * The accounts are written by Kamino's own published codec (`test/fixtures/kamino-farms-official.json`: synthetic values, no chain data), so the offsets here are checked against theirs
 * and not against a copy of this file, and what is owed is compared with their package's own `calculatePendingRewards`. Their function rounds to the nearest unit and applies one rate to
 * the whole time; the program rounds down and walks its schedule, and the program is what pays.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { decodeKaminoFarm, decodeKaminoFarmsFee, decodeKaminoFarmUser, decodeSolanaClock, kaminoFarmOwed, kaminoRewardFarms, publicKeyBytes, readKaminoObligationRewards, SOLANA_CLOCK_SYSVAR,
  type RawSolanaAccount } from '../src/index.js';

type Sparse = { readonly size: number; readonly runs: readonly (readonly [number, string])[] };
type Case = { readonly now: string; readonly farm: Sparse; readonly user: Sparse; readonly mints: readonly string[]; readonly officialPending: readonly string[] | null };
const official = JSON.parse(readFileSync(new URL('./fixtures/kamino-farms-official.json', import.meta.url), 'utf8')) as { readonly farms: string; readonly owner: string; readonly obligation: string;
  readonly farm: string; readonly config: string; readonly configAccount: Sparse; readonly cases: Readonly<Record<string, Case>> };
const NONE = '11111111111111111111111111111111';
const raw = ({ size, runs }: Sparse, patch?: (data: Uint8Array) => void): RawSolanaAccount => {
  const data = new Uint8Array(size); for (const [at, run] of runs) data.set(Buffer.from(run, 'base64'), at);
  patch?.(data); return { owner: official.farms, lamports: 1n, data };
};
const u64 = (data: Uint8Array, at: number, value: bigint) => new DataView(data.buffer).setBigUint64(at, value, true);
const clockAccount = (unix: bigint, slot = 480_000_000n): RawSolanaAccount => { const data = new Uint8Array(40); u64(data, 0, slot); u64(data, 32, unix); return { owner: 'Sysvar1111111111111111111111111111111111111', lamports: 1n, data }; };
const at = (name: string) => official.cases[name]!, clockOf = (name: string) => ({ unix: BigInt(at(name).now), slot: BigInt(at(name).now) });
const owed = (name: string, fee = 0n) => kaminoFarmOwed(decodeKaminoFarm(raw(at(name).farm)), decodeKaminoFarmUser(raw(at(name).user)), fee, clockOf(name));

describe('Kamino Farms rewards', () => {
  it.each(['steady', 'exhausted', 'constantSlots', 'undelegated'])('agrees with Kamino\'s own package: %s', name => {
    const mine = owed(name), theirs = at(name).officialPending!;
    expect(mine.map(reward => reward.mint)).toEqual(at(name).mints);
    mine.forEach((reward, i) => { const gap = BigInt(theirs[i]!) - reward.units; expect(gap === 0n || gap === 1n, `${reward.units} against ${theirs[i]}`).toBe(true); });
    expect(mine.every(reward => reward.units > 0n)).toBe(true);
  });
  it('walks every point of the schedule since the last issuance, as the program does, and rounds down', () => {
    const now = BigInt(at('schedule').now), share = 31_234_567_890_123_456n + (7_000n * 2_777n + 1_234_567n * 4_000n + 333_333n * 1_000n) / 100n * 10n ** 18n / 8_123_456_789_012n;
    expect(owed('schedule')[0]).toMatchObject({ units: 41_000n + (share * 123_456_789n - 3_800_000_000_000_000_000_000_000n) / 10n ** 18n, atLeast: false, waiting: false });
    // Before the first point of a schedule there is no rate anybody can state.
    const early = raw(at('schedule').farm, data => u64(data, 192 + 488, now - 2_000_000n));
    expect(() => kaminoFarmOwed(decodeKaminoFarm(early), decodeKaminoFarmUser(raw(at('schedule').user)), 0n, clockOf('schedule'))).toThrow('KAMINO_FARMS_FARM_INVALID');
  });
  it('takes the program\'s fee off, and says when the farm still makes the owner wait', () => {
    const fee = decodeKaminoFarmsFee(raw(official.configAccount)), [first, second] = owed('steady', fee), gross = owed('steady');
    expect(fee).toBe(250n);
    expect(first!.fee).toBe(gross[0]!.units * 250n / 10_000n); expect(first!.units + first!.fee).toBe(gross[0]!.units);
    expect([first!.waiting, second!.waiting]).toEqual([false, true]);
  });
  it('states what was already issued as the least it owes when the rate follows a price of Kamino\'s oracle', () => {
    const farm = decodeKaminoFarm(raw(at('steady').farm, data => u64(data, 7_568, 12n))), user = decodeKaminoFarmUser(raw(at('steady').user));
    const [least] = kaminoFarmOwed(farm, user, 0n, clockOf('steady'));
    expect(least).toMatchObject({ atLeast: true, units: 41_000n + (31_234_567_890_123_456n * 123_456_789n - 3_800_000_000_000_000_000_000_000n) / 10n ** 18n });
    expect(least!.units).toBeLessThan(owed('steady')[0]!.units);
  });
  it('refuses accounts that are not what they should be', () => {
    const farm = at('steady').farm, user = at('steady').user;
    expect(() => decodeKaminoFarm(null)).toThrow('KAMINO_FARMS_FARM_INVALID');
    expect(() => decodeKaminoFarm({ ...raw(farm)!, owner: NONE })).toThrow('KAMINO_FARMS_FARM_INVALID');
    expect(() => decodeKaminoFarm(raw(user))).toThrow('KAMINO_FARMS_FARM_INVALID');
    expect(() => decodeKaminoFarm(raw(farm, data => u64(data, 7_232, 11n)))).toThrow('KAMINO_FARMS_FARM_INVALID');
    expect(() => decodeKaminoFarmUser(raw(farm))).toThrow('KAMINO_FARMS_USER_INVALID');
    expect(() => decodeKaminoFarmsFee(raw(official.configAccount, data => u64(data, 40, 10_001n)))).toThrow('KAMINO_FARMS_CONFIG_INVALID');
    expect(() => decodeSolanaClock({ ...clockAccount(5n)!, owner: NONE })).toThrow('KAMINO_FARMS_CLOCK_INVALID');
    // A tally above what the stake can have earned is a corrupt account, never a reward of zero.
    expect(() => kaminoFarmOwed(decodeKaminoFarm(raw(farm)), { ...decodeKaminoFarmUser(raw(user)), tally: Array<bigint>(10).fill(10n ** 30n) }, 0n, clockOf('steady'))).toThrow('KAMINO_FARMS_USER_INVALID');
  });
});

describe('the rewards of an obligation', () => {
  const chain = (more: Readonly<Record<string, RawSolanaAccount>> = {}) => {
    const accounts: Record<string, RawSolanaAccount> = { [SOLANA_CLOCK_SYSVAR]: clockAccount(BigInt(at('steady').now)), [official.farm]: raw(at('steady').farm), [official.config]: raw(official.configAccount), state: raw(at('steady').user), ...more };
    const asked: (readonly string[])[] = [];
    return { asked, read: async (keys: readonly string[]) => { asked.push(keys); return { slot: 480_000_000, accounts: keys.map(key => accounts[key] ?? null) }; } };
  };
  const one = [{ address: official.obligation, farms: [official.farm] }], state = () => 'state';
  it('names each farm once however many reserves share it, and no farm where a reserve has none', () => {
    expect(kaminoRewardFarms([{ farmCollateral: official.farm }, { farmCollateral: official.farm }, { farmCollateral: NONE }], [{ farmDebt: official.farm }])).toEqual([official.farm]);
  });
  it('states them after the fee, at the chain\'s own time, in two requests', async () => {
    const { read, asked } = chain(), rewards = (await readKaminoObligationRewards(read, official.owner, one, state)).get(official.obligation)!, net = owed('steady', 250n);
    expect(rewards).toEqual({ ok: true, slot: 480_000_000, observedAt: new Date(Number(at('steady').now) * 1_000).toISOString(),
      rewards: net.map(({ units, fee, ...reward }) => ({ ...reward, units: units.toString(), feeUnits: fee.toString() })) });
    expect(asked).toHaveLength(2);
  });
  it('says zero only where the chain does: no farm, or a farm that never saw this obligation', async () => {
    expect((await readKaminoObligationRewards(chain().read, official.owner, [{ address: official.obligation, farms: [] }], state)).get(official.obligation)).toMatchObject({ ok: true, rewards: [] });
    const opened = (await readKaminoObligationRewards(chain({ state: null }).read, official.owner, one, state)).get(official.obligation);
    expect(opened).toMatchObject({ ok: true, rewards: [{ units: '0', atLeast: false }, { units: '0', atLeast: false }] });
  });
  it('adds up one token of two farms, except what one of them still makes the owner wait for', async () => {
    const one = at('steady'), second = one.mints[1]!, recent = BigInt(one.now) - 1n, own = (name: string) => (farm: string) => farm === official.farm ? 'state' : name;
    const user = (lastClaim?: bigint) => raw(one.user, data => { data.set(publicKeyBytes(second), 16); if (lastClaim) u64(data, 328, lastClaim); }), slow = raw(one.farm, data => u64(data, 192 + 480, 86_400n));
    const both = async (more: Readonly<Record<string, RawSolanaAccount>>) => (await readKaminoObligationRewards(chain(more).read, official.owner, [{ address: official.obligation, farms: [official.farm, second] }], own('second'))).get(official.obligation);
    const [kmno, jto] = owed('steady', 250n);
    expect(await both({ [second]: raw(one.farm), second: user() })).toMatchObject({ rewards: [{ units: String(kmno!.units * 2n), waiting: false }, { units: String(jto!.units * 2n), waiting: true }] });
    expect(await both({ [second]: slow, second: user(recent) })).toMatchObject({ rewards: [{ units: String(kmno!.units), waiting: false }, { units: String(jto!.units * 2n), waiting: true }, { mint: kmno!.mint, units: String(kmno!.units), waiting: true }] });
  });
  it('is unread, and never zero, for another owner, a farm that cannot be read, a missing clock or a refused request, and only for the obligation it concerns', async () => {
    const read = async (chainRead: ReturnType<typeof chain>['read'], owner = official.owner) => (await readKaminoObligationRewards(chainRead, owner, one, state)).get(official.obligation);
    expect(await read(chain().read, official.obligation)).toEqual({ ok: false, code: 'KAMINO_FARMS_USER_INVALID' });
    expect(await read(chain({ [official.farm]: null }).read)).toEqual({ ok: false, code: 'KAMINO_FARMS_FARM_INVALID' });
    expect(await read(chain({ [official.config]: null }).read)).toEqual({ ok: false, code: 'KAMINO_FARMS_CONFIG_INVALID' });
    expect(await read(chain({ [SOLANA_CLOCK_SYSVAR]: null }).read)).toEqual({ ok: false, code: 'KAMINO_FARMS_CLOCK_INVALID' });
    expect(await read(async () => { throw new Error('KAMINO_LEND_RPC_UNAVAILABLE'); })).toEqual({ ok: false, code: 'KAMINO_LEND_RPC_UNAVAILABLE' });
    const both = await readKaminoObligationRewards(chain().read, official.owner, [...one, { address: 'other', farms: ['gone'] }], state);
    expect([both.get(official.obligation)?.ok, both.get('other')]).toEqual([true, { ok: false, code: 'KAMINO_FARMS_FARM_INVALID' }]);
  });
});
