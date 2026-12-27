// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-AUTOMATION-SOLANA-DEFI-002 (P02): what the Kamino Farms program owes an obligation now, read-only. FloFi prepares no claim.
 *
 * A Kamino Lend reserve can name one farm for its deposits and one for its debts. The program keeps, per farm and obligation, what was issued and not claimed and a tally of
 * what the stake already received; everything since then is worked out from the farm. This file does the program's own arithmetic, in its order and with its rounding
 * (`refresh_global_reward`, `user_refresh_reward`, `harvest` of `Kamino-Finance/kfarms`, programs/kfarms/src/farm_operations.rs):
 *
 *   issued        reward rate x time since the farm's last issuance, over the points of its schedule, no more than what the farm still holds
 *   owed          (reward per share x stake - tally) / 1e18, added to what was already issued to the obligation
 *   paid          that, less the program's own fee on a claim (`GlobalConfig.treasury_fee_bps`)
 *
 * Time is the chain's (the Clock account read in the same request), never this computer's. A farm whose rate follows a price of Kamino's oracle is not worked out here: what it already
 * issued is stated as the least it owes. An account that is not what it should be is a closed code, never zero.
 */
import { KAMINO_LEND_PROGRAM } from '@defi-workflow-engine/action-registry';
import { base58Encode, readU64 } from './solana.js';
import type { RawSolanaAccount } from './solana-swap.js';

const K = KAMINO_LEND_PROGRAM, WAD = 10n ** 18n, U64_MAX = (1n << 64n) - 1n, BPS = 10_000n, MAX_REWARDS = 10, CURVE_POINTS = 20;
const NONE = '11111111111111111111111111111111';
export const SOLANA_CLOCK_SYSVAR = 'SysvarC1ock11111111111111111111111111111111';
/** Sizes with the 8-byte discriminator (`SIZE_*` of the program) and Anchor's account discriminators. */
export const KAMINO_FARMS_ACCOUNTS = Object.freeze({ farm: Object.freeze({ size: 8_336, discriminator: 'c666d84a3f42a3be' as string }),
  user: Object.freeze({ size: K.farmUserStateSize, discriminator: '48b155f94ca7ba7e' as string }), config: Object.freeze({ size: 2_136, discriminator: '95089ccaa0fcb0d9' as string }) });
const REWARD_AT = 192, REWARD_SIZE = 704;

const fail = (code: string): never => { throw new Error(`KAMINO_FARMS_${code}`); };
const u8 = (d: Uint8Array, at: number) => d[at]!;
const u128 = (d: Uint8Array, at: number) => readU64(d, at) + (readU64(d, at + 8) << 64n);
const key = (d: Uint8Array, at: number) => base58Encode(d.subarray(at, at + 32));
function account(raw: RawSolanaAccount | undefined, { size, discriminator }: { readonly size: number; readonly discriminator: string }, code: string): Uint8Array {
  if (!raw || raw.owner !== K.farms || raw.data.length !== size || Buffer.from(raw.data.subarray(0, 8)).toString('hex') !== discriminator) return fail(code);
  return raw.data;
}

export type KaminoFarmRewardInfo = { readonly mint: string; readonly decimals: number; readonly tokenProgram: string; readonly available: bigint;
  readonly schedule: readonly { readonly start: bigint; readonly perUnit: bigint }[]; readonly minimumClaimInterval: bigint; readonly lastIssuance: bigint; readonly perShare: bigint;
  /** 0: a rate for the whole farm. 1: a rate for each unit staked. */ readonly type: 0 | 1; readonly rateDecimals: number };
export type DecodedKaminoFarm = { readonly globalConfig: string; readonly delegated: boolean; readonly slots: boolean; readonly staked: bigint; readonly activeStake: bigint;
  /** Its rate is multiplied by a price of Kamino's oracle. */ readonly priced: boolean; readonly rewards: readonly KaminoFarmRewardInfo[] };
export function decodeKaminoFarm(raw: RawSolanaAccount | undefined): DecodedKaminoFarm {
  const d = account(raw, KAMINO_FARMS_ACCOUNTS.farm, 'FARM_INVALID'), count = Number(readU64(d, 7_232)), unit = u8(d, 7_360);
  if (count > MAX_REWARDS || unit > 1) fail('FARM_INVALID');
  const rewards = Array.from({ length: count }, (_, i): KaminoFarmRewardInfo => {
    const at = REWARD_AT + REWARD_SIZE * i, type = u8(d, at + 536), rateDecimals = u8(d, at + 537), decimals = Number(readU64(d, at + 32));
    if (type > 1 || rateDecimals > 19 || decimals > 18) fail('FARM_INVALID');
    return { mint: key(d, at), decimals, tokenProgram: key(d, at + 40), available: readU64(d, at + 152),
      schedule: Array.from({ length: CURVE_POINTS }, (_point, p) => ({ start: readU64(d, at + 160 + 16 * p), perUnit: readU64(d, at + 168 + 16 * p) })),
      minimumClaimInterval: readU64(d, at + 480), lastIssuance: readU64(d, at + 488), perShare: u128(d, at + 512), type: type as 0 | 1, rateDecimals };
  });
  return { globalConfig: key(d, 40), delegated: u8(d, 7_362) !== 0, slots: unit === 1, staked: readU64(d, 7_248), activeStake: u128(d, 7_408), priced: readU64(d, 7_568) !== U64_MAX, rewards };
}
export type DecodedKaminoFarmUser = { readonly farm: string; readonly owner: string; readonly delegatee: string; readonly stake: bigint;
  readonly tally: readonly bigint[]; readonly unclaimed: readonly bigint[]; readonly lastClaim: readonly bigint[] };
export function decodeKaminoFarmUser(raw: RawSolanaAccount | undefined): DecodedKaminoFarmUser {
  const d = account(raw, KAMINO_FARMS_ACCOUNTS.user, 'USER_INVALID'), each = <T>(read: (i: number) => T) => Array.from({ length: MAX_REWARDS }, (_, i) => read(i));
  return { farm: key(d, 16), owner: key(d, 48), delegatee: key(d, 480), stake: u128(d, 408), tally: each(i => u128(d, 88 + 16 * i)), unclaimed: each(i => readU64(d, 248 + 8 * i)),
    lastClaim: each(i => readU64(d, 328 + 8 * i)) };
}
/** The program's fee on a claim, in basis points. */
export function decodeKaminoFarmsFee(raw: RawSolanaAccount | undefined): bigint {
  const fee = readU64(account(raw, KAMINO_FARMS_ACCOUNTS.config, 'CONFIG_INVALID'), 40);
  return fee > BPS ? fail('CONFIG_INVALID') : fee;
}
export type SolanaClock = { readonly slot: bigint; readonly unix: bigint };
export function decodeSolanaClock(raw: RawSolanaAccount | undefined): SolanaClock {
  if (!raw || raw.owner !== 'Sysvar1111111111111111111111111111111111111' || raw.data.length !== 40) return fail('CLOCK_INVALID');
  const clock = { slot: readU64(raw.data, 0), unix: readU64(raw.data, 32) };
  return clock.slot === 0n || clock.unix === 0n || clock.unix > 1n << 40n ? fail('CLOCK_INVALID') : clock;
}

/** `get_cumulative_amount_issued_since_last_ts`: rate x time over every point of the schedule between the two times. */
function issuedBetween(schedule: KaminoFarmRewardInfo['schedule'], last: bigint, now: bigint): bigint {
  if (last > now) return fail('CLOCK_INVALID');
  const next = schedule.findIndex(point => point.start > last), first = next < 0 ? schedule.length - 1 : next - 1;
  if (first < 0) return fail('FARM_INVALID');
  let total = 0n;
  for (let i = first; i < schedule.length && schedule[i]!.start < now; i++) {
    const { start, perUnit } = schedule[i]!, end = schedule[i + 1] && schedule[i + 1]!.start < now ? schedule[i + 1]!.start : now;
    total += perUnit * (end - (start > last ? start : last));
  }
  return total;
}
export type KaminoFarmOwed = { readonly mint: string; readonly decimals: number;
  /** What a claim would pay the owner now, after the program's fee. */ readonly units: bigint; readonly fee: bigint;
  /** More was issued since than this can state: the farm's rate follows a price of Kamino's oracle. */ readonly atLeast: boolean;
  /** The farm still makes the owner wait between two claims: it is owed, and it cannot be claimed yet. */ readonly waiting: boolean };
/** Every reward of one farm for one stake, at the chain's own time. A token the farm pays and the stake is owed nothing of is stated with zero. */
export function kaminoFarmOwed(farm: DecodedKaminoFarm, user: DecodedKaminoFarmUser, feeBps: bigint, clock: SolanaClock): readonly KaminoFarmOwed[] {
  const now = farm.slots ? clock.slot : clock.unix;
  return farm.rewards.map((reward, i) => {
    let perShare = reward.perShare, atLeast = false;
    if (now !== reward.lastIssuance && farm.activeStake > 0n) {
      const rate = issuedBetween(reward.schedule, reward.lastIssuance, now), amount = (reward.type === 1 ? rate * farm.staked : rate) / 10n ** BigInt(reward.rateDecimals);
      if (farm.priced) atLeast = amount > 0n && reward.available > 0n;
      else {
        const issued = (amount < reward.available ? amount : reward.available) * WAD;
        perShare += farm.delegated ? issued / farm.activeStake : issued * WAD / farm.activeStake;
      }
    }
    const tally = farm.delegated ? perShare * user.stake : perShare * user.stake / WAD, since = tally - user.tally[i]!;
    if (since < 0n) fail('USER_INVALID');
    const gross = user.unclaimed[i]! + since / WAD, fee = gross * feeBps / BPS;
    if (gross > U64_MAX) fail('USER_INVALID');
    return { mint: reward.mint, decimals: reward.decimals, units: gross - fee, fee, atLeast, waiting: gross > 0n && now - user.lastClaim[i]! < reward.minimumClaimInterval };
  });
}

/** One reward token of an obligation, over every farm it was asked about: what can be claimed now and what cannot yet are two rewards. JSON-safe. */
export type KaminoObligationReward = { readonly mint: string; readonly decimals: number; readonly units: string; readonly feeUnits: string; readonly atLeast: boolean; readonly waiting: boolean };
export type KaminoObligationRewards = { readonly ok: true; readonly rewards: readonly KaminoObligationReward[]; readonly slot: number; /** The chain's own time of the read. */ readonly observedAt: string }
  | { readonly ok: false; readonly code: string };
/** The farms of one obligation's reserves, each once: two reserves can name the same one, and it owes the obligation once. */
export const kaminoRewardFarms = (deposits: readonly { readonly farmCollateral: string }[], borrows: readonly { readonly farmDebt: string }[]): readonly string[] =>
  [...new Set([...deposits.map(reserve => reserve.farmCollateral), ...borrows.map(reserve => reserve.farmDebt)])].filter(farm => farm !== NONE).sort();

type Accounts = (keys: readonly string[], minContextSlot?: number) => Promise<{ readonly slot: number; readonly accounts: readonly RawSolanaAccount[] }>;
/**
 * What every obligation can claim, by its address. One request for the farms, the stakes and the clock, one more for the program's fee. A farm that cannot be read leaves unread
 * only the obligations that use it. Never throws.
 */
export async function readKaminoObligationRewards(read: Accounts, owner: string, obligations: readonly { readonly address: string; readonly farms: readonly string[] }[],
  userStateOf: (farm: string, obligation: string) => string): Promise<ReadonlyMap<string, KaminoObligationRewards>> {
  const farms = [...new Set(obligations.flatMap(item => item.farms))], users = obligations.flatMap(({ address, farms: own }) => own.map(farm => ({ address, farm, state: userStateOf(farm, address) })));
  const failed = (cause: unknown): KaminoObligationRewards => ({ ok: false, code: cause instanceof Error && /^KAMINO_(?:FARMS|LEND)_[A-Z_]{3,60}$/.test(cause.message) ? cause.message : 'KAMINO_FARMS_UNAVAILABLE' });
  try {
    const keys = [SOLANA_CLOCK_SYSVAR, ...farms, ...users.map(user => user.state)], first = await read(keys), clock = decodeSolanaClock(first.accounts[0]);
    const observedAt = new Date(Number(clock.unix) * 1_000).toISOString(), at = new Map(keys.map((address, i) => [address, first.accounts[i]] as const));
    const decoded = new Map<string, DecodedKaminoFarm | Error>(farms.map(farm => { try { return [farm, decodeKaminoFarm(at.get(farm))] as const; } catch (error) { return [farm, error as Error] as const; } }));
    const configs = [...new Set([...decoded.values()].flatMap(farm => farm instanceof Error ? [] : [farm.globalConfig]))], second = configs.length ? await read(configs, first.slot) : null;
    const owed = ({ address, farm: name, state }: typeof users[number]): readonly KaminoFarmOwed[] => {
      const farm = decoded.get(name)!, raw = at.get(state);
      if (farm instanceof Error) throw farm;
      // The program opens it with the first action after the reserve got its farm: until then the farm knows no stake of this obligation, and owes it nothing.
      if (!raw || raw.owner === NONE && raw.data.length === 0) return farm.rewards.map(({ mint, decimals }) => ({ mint, decimals, units: 0n, fee: 0n, atLeast: false, waiting: false }));
      const user = decodeKaminoFarmUser(raw);
      if (user.farm !== name || user.owner !== owner || user.delegatee !== address) return fail('USER_INVALID');
      return kaminoFarmOwed(farm, user, decodeKaminoFarmsFee(second!.accounts[configs.indexOf(farm.globalConfig)]), clock);
    };
    return new Map(obligations.map(({ address }): readonly [string, KaminoObligationRewards] => {
      try {
        // One token of two farms is one reward, except where one of them can be claimed now and the other cannot.
        const all = users.filter(user => user.address === address).flatMap(owed), merged = new Map<string, KaminoFarmOwed>();
        for (const item of all) {
          const key = `${item.mint}:${item.waiting}`, known = merged.get(key);
          if (all.some(other => other.mint === item.mint && other.decimals !== item.decimals)) fail('FARM_INVALID');
          merged.set(key, known ? { ...known, units: known.units + item.units, fee: known.fee + item.fee, atLeast: known.atLeast || item.atLeast } : item);
        }
        return [address, { ok: true, slot: first.slot, observedAt, rewards: [...merged.values()].map(({ units, fee, ...item }) => ({ ...item, units: units.toString(), feeUnits: fee.toString() })) }];
      } catch (error) { return [address, failed(error)]; }
    }));
  } catch (error) { return new Map(obligations.map(({ address }) => [address, failed(error)])); }
}
