// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-AUTOMATION-COMPLETE-001 (P05): the rewards one wallet can claim on an Aave V3 market now, from the market's own rewards contract. Read-only `eth_call`s and nothing else: FloFi prepares no claim.
 *
 *   the contract   is the one the market's pinned aToken names (`getIncentivesController`), so no address of it is written here and no other contract can answer in its place
 *   the amount     is that contract's own answer for this owner over the aTokens and debt tokens of the reserves they use (`getAllUserRewards`), accrued to the block it was asked at
 *   what is left   out: rewards a partner pays outside the protocol (Merkl, points) are in no contract of Aave's, and none is claimed to be there
 *
 * A figure that could not be read is a closed code, never zero. Zero is said only when the contract said so.
 */
import { AAVE_V3_MARKETS } from '@defi-workflow-engine/action-registry';
import { networkIdentity } from '../domain/network-registry.ts';
import { CATALOG_NETWORKS } from './catalog-networks.ts';
import { portfolioGate } from './wallet-portfolio.ts';

export type AaveReward = { readonly address: string; readonly units: string; readonly decimals: number;
  /** The asset it is worth one for one: an aToken of this market stands for its own reserve. Null: it is itself. */ readonly underlying: string | null };
export type AaveRewards = { readonly ok: true; readonly rewards: readonly AaveReward[]; readonly observedAt: string } | { readonly ok: false; readonly code: string };
/** `network`: a registry key. `assets`: the reserves the wallet supplies or owes, by their underlying address. Never throws. */
export type AaveRewardReader = (network: string, owner: string, assets: readonly string[], now: Date) => Promise<AaveRewards>;
/** `null`: this deployment does not read that network now. */
export type RewardRpc = (network: string) => Promise<((method: string, params: readonly unknown[]) => Promise<unknown>) | null>;

const SELECTOR = Object.freeze({ controller: '0x75d26413', rewards: '0x4c0369c3', decimals: '0x313ce567' });
const ADDRESS = /^0x[0-9a-f]{40}$/, MAX_REWARDS = 32;
const word = (value: string | number | bigint) => (typeof value === 'string' ? value.slice(2) : value.toString(16)).padStart(64, '0');
const words = (hex: unknown): readonly bigint[] => {
  if (typeof hex !== 'string' || !/^0x(?:[0-9a-fA-F]{64})+$/.test(hex) || hex.length > 2 + 64 * 200) throw new Error('AAVE_REWARDS_INVALID');
  return Array.from({ length: (hex.length - 2) / 64 }, (_, i) => BigInt('0x' + hex.slice(2 + i * 64, 66 + i * 64)));
};
const addressOf = (value: bigint): string => { const hex = value.toString(16).padStart(40, '0'); if (hex.length > 40) throw new Error('AAVE_REWARDS_INVALID'); return `0x${hex}`; };
/** `(address[] rewards, uint256[] amounts)`, both lists of one length. */
export function decodeUserRewards(hex: unknown): readonly { readonly address: string; readonly units: bigint }[] {
  const all = words(hex), listAt = (slot: number): readonly bigint[] => {
    const offset = all[slot];
    if (offset === undefined || offset % 32n !== 0n || offset / 32n >= BigInt(all.length)) throw new Error('AAVE_REWARDS_INVALID');
    const at = Number(offset / 32n), length = Number(all[at]);
    if (length > MAX_REWARDS || at + 1 + length > all.length) throw new Error('AAVE_REWARDS_INVALID');
    return all.slice(at + 1, at + 1 + length);
  };
  const [rewards, amounts] = [listAt(0), listAt(1)];
  if (rewards.length !== amounts.length) throw new Error('AAVE_REWARDS_INVALID');
  return rewards.map((reward, i) => ({ address: addressOf(reward), units: amounts[i]! }));
}

export function aaveRewardReader(open: RewardRpc): AaveRewardReader {
  const controllers = new Map<string, string>();
  return async (network, owner, assets, now) => {
    const chain = networkIdentity(network)?.chain, market = AAVE_V3_MARKETS.find(item => item.chain === chain);
    if (!market || !ADDRESS.test(owner)) return { ok: false, code: 'AAVE_REWARDS_UNSUPPORTED' };
    const used = market.reserves.filter(reserve => assets.includes(reserve.asset.toLowerCase()));
    // Nothing is supplied or owed: there is nothing a reward could have come from that this reads.
    if (!used.length) return { ok: true, rewards: [], observedAt: now.toISOString() };
    try {
      const rpc = await open(network);
      if (!rpc) return { ok: false, code: 'AAVE_REWARDS_NOT_ENABLED' };
      const call = (to: string, data: string) => rpc('eth_call', [{ to, data }, 'latest']);
      let controller = controllers.get(network);
      if (!controller) {
        const [named] = words(await call(market.primary.aToken, SELECTOR.controller));
        controller = addressOf(named!);
        if (/^0x0+$/.test(controller)) return { ok: false, code: 'AAVE_REWARDS_UNSUPPORTED' };
        controllers.set(network, controller);
      }
      const tokens = [...new Set(used.flatMap(reserve => [reserve.aToken.toLowerCase(), reserve.variableDebtToken.toLowerCase()]))];
      const answer = decodeUserRewards(await call(controller, SELECTOR.rewards + word(64) + word(owner) + word(tokens.length) + tokens.map(word).join('')));
      const due = answer.filter(reward => reward.units > 0n), rewards = await Promise.all(due.map(async ({ address, units }): Promise<AaveReward> => {
        const reserve = market.reserves.find(item => item.aToken.toLowerCase() === address || item.asset.toLowerCase() === address);
        const decimals = reserve ? reserve.decimals : Number(words(await call(address, SELECTOR.decimals))[0]);
        if (!Number.isInteger(decimals) || decimals < 0 || decimals > 36) throw new Error('AAVE_REWARDS_INVALID');
        return { address, units: units.toString(), decimals, underlying: reserve && reserve.asset.toLowerCase() !== address ? reserve.asset.toLowerCase() : null };
      }));
      return { ok: true, rewards, observedAt: now.toISOString() };
    } catch { return { ok: false, code: 'AAVE_REWARDS_UNAVAILABLE' }; }
  };
}
/** Over the networks and endpoints the wallet's own positions are read from: a network that is off here is not asked. */
export const deploymentAaveRewards = (env: Readonly<Record<string, string | undefined>>): AaveRewardReader => aaveRewardReader(async network => {
  if (!Object.hasOwn(CATALOG_NETWORKS, network)) return null;
  const id = network as keyof typeof CATALOG_NETWORKS, mode = await portfolioGate(id, env), rpc = mode === 'off' ? null : CATALOG_NETWORKS[id].rpc(mode, env, ['eth_call']);
  return rpc && ((method, params) => rpc(method, params));
});
