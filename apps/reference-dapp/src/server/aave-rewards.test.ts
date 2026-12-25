// SPDX-License-Identifier: AGPL-3.0-only
import { AAVE_V3_MARKETS } from '@defi-workflow-engine/action-registry';
import { describe, expect, it } from 'vitest';
import { aaveRewardReader, decodeUserRewards } from './aave-rewards';

const NOW = new Date('2026-12-25T12:00:00Z'), OWNER = '0x' + 'a1'.repeat(20), CONTROLLER = '0x' + 'c0'.repeat(20), PARTNER = '0x' + 'd7'.repeat(20);
const market = AAVE_V3_MARKETS.find(item => item.chain === 'eip155:8453')!, usdc = market.primary;
const word = (value: string | bigint) => (typeof value === 'string' ? value.slice(2).toLowerCase() : value.toString(16)).padStart(64, '0');
const rewards = (...list: readonly (readonly [string, bigint])[]) => '0x' + word(64n) + word(BigInt(96 + 32 * list.length)) + word(BigInt(list.length)) + list.map(([address]) => word(address)).join('') + word(BigInt(list.length)) + list.map(([, units]) => word(units)).join('');
function chain(answer: string, controller = CONTROLLER) {
  const calls: { readonly to: string; readonly data: string }[] = [];
  const read = aaveRewardReader(async network => network === 'base' ? async (method, params) => {
    expect(method).toBe('eth_call'); const call = params[0] as { to: string; data: string }; calls.push(call);
    return call.data === '0x75d26413' ? '0x' + word(controller) : call.data === '0x313ce567' ? '0x' + word(18n) : answer;
  } : null);
  return { read, calls };
}

describe('what a wallet can claim on an Aave market', () => {
  it('is asked of the contract the market\'s own aToken names, about the reserves the wallet uses and no other', async () => {
    const { read, calls } = chain(rewards([usdc.aToken, 1_500_000n], [PARTNER, 2n * 10n ** 18n], ['0x' + 'e1'.repeat(20), 0n]));
    expect(await read('base', OWNER, [usdc.asset.toLowerCase()], NOW)).toEqual({ ok: true, observedAt: NOW.toISOString(), rewards: [
      // An aToken of the market is worth its reserve, one for one, in its decimals.
      { address: usdc.aToken.toLowerCase(), units: '1500000', decimals: 6, underlying: usdc.asset.toLowerCase() }, { address: PARTNER, units: (2n * 10n ** 18n).toString(), decimals: 18, underlying: null }] });
    expect(calls.map(call => call.to.toLowerCase())).toEqual([usdc.aToken.toLowerCase(), CONTROLLER, PARTNER]);
    expect(calls[1]!.data).toBe('0x4c0369c3' + word(64n) + word(OWNER) + word(2n) + word(usdc.aToken) + word(usdc.variableDebtToken));
  });
  it('says nothing is due only when the contract said so, or when the wallet uses no reserve', async () => {
    expect(await chain(rewards([PARTNER, 0n])).read('base', OWNER, [usdc.asset.toLowerCase()], NOW)).toMatchObject({ ok: true, rewards: [] });
    const none = chain('0x'); expect(await none.read('base', OWNER, [PARTNER], NOW)).toMatchObject({ ok: true, rewards: [] }); expect(none.calls).toEqual([]);
    for (const bad of ['0x', '0x' + word(64n), rewards([PARTNER, 1n]).slice(0, -64), '0x' + word(7n) + word(7n)]) expect(await chain(bad).read('base', OWNER, [usdc.asset.toLowerCase()], NOW)).toEqual({ ok: false, code: 'AAVE_REWARDS_UNAVAILABLE' });
    expect(await chain(rewards(), '0x' + '0'.repeat(40)).read('base', OWNER, [usdc.asset.toLowerCase()], NOW)).toEqual({ ok: false, code: 'AAVE_REWARDS_UNSUPPORTED' });
    expect(await chain(rewards()).read('robinhood', OWNER, [], NOW)).toEqual({ ok: false, code: 'AAVE_REWARDS_UNSUPPORTED' });
    expect(await chain(rewards()).read('arbitrum-one', OWNER, [AAVE_V3_MARKETS.find(item => item.chain === 'eip155:42161')!.primary.asset.toLowerCase()], NOW)).toEqual({ ok: false, code: 'AAVE_REWARDS_NOT_ENABLED' });
    expect(() => decodeUserRewards('0x' + word(64n) + word(96n) + word(1n << 60n))).toThrow();
  });
});
