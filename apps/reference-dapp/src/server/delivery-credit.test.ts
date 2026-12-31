// SPDX-License-Identifier: AGPL-3.0-only
/** BUILD-FLOFI-WORKFLOW-FAST-CONTINUATION-001: the chain reads behind a credit, on an in-process chain double. Nothing reaches a network. */
import { describe, expect, it } from 'vitest';
import type { DeliveryCredit } from '../domain/delivery-credit.ts';
import { evmDeepEnough, evmDeliveryCredit, newestAsSafe } from './delivery-credit.ts';

const ARB = 'eip155:42161', BASE = 'eip155:8453', ETH = 'eip155:1', OWNER = '0x' + '1'.repeat(40), TOKEN = '0x' + '2'.repeat(40), HASH = '0x' + 'a'.repeat(64), OTHER = '0x' + 'b'.repeat(64);
const NOW = new Date('2026-12-31T12:00:00.000Z'), hex = (n: number | bigint) => `0x${n.toString(16)}`;
/** A chain at `head` whose block 100 holds the delivery of 10; `balances` by block, the latest at or below the one asked for. */
function chain(options: { head?: number; safe?: number; hash?: string; l1?: number; balances?: Record<number, number>; fail?: string; /** Seconds since its block. */ age?: number } = {}) {
  const o = { age: 60, head: 101, safe: 50, hash: HASH, l1: 0, balances: { 0: 0, 100: 10 } as Record<number, number>, ...options }, asked: string[] = [];
  const rpc = async (method: string, params: readonly unknown[]): Promise<unknown> => {
    const to = method === 'eth_call' ? (params[0] as { to: string }).to : '', kind = to === TOKEN ? 'balance' : to ? 'l1' : method === 'eth_getBlockByNumber' ? params[0] === 'safe' ? 'safe' : 'block' : method;
    asked.push(kind);
    if (o.fail === kind) throw new Error('RPC_DOWN');
    if (kind === 'eth_blockNumber') return hex(o.head);
    if (kind === 'l1') return hex(o.l1);
    if (kind === 'safe') return { number: hex(o.safe) };
    if (kind === 'block') return { hash: o.hash, timestamp: hex(Math.floor(NOW.getTime() / 1000) - o.age) };
    const at = Number(params[1]), known = Object.keys(o.balances).map(Number).filter(n => n <= at).at(-1)!;
    return hex(o.balances[known]!);
  };
  return { rpc, asked };
}
const delivery = (network = ARB, token: string | null = TOKEN) => ({ chain: network, recipient: OWNER, token, amount: '10', blockNumber: 100, blockHash: HASH });
const read = (options: Parameters<typeof chain>[0], prior: DeliveryCredit | null = null, final = false, d = delivery()) => evmDeliveryCredit(chain(options).rpc, d, prior, final, NOW);
const at = NOW.toISOString();

describe('the credit of a verified EVM delivery', () => {
  it('starts at the depth FloFi asks of its own transactions on that network', async () => {
    expect(await read({ head: 100 })).toBeNull();
    expect(await read({ head: 101 })).toEqual({ level: 'CONFIRMED', others: '0', at });
    expect(await read({ head: 101 }, null, false, delivery(ETH))).toBeNull();
    expect(await read({ head: 102 }, null, false, delivery(ETH))).toMatchObject({ level: 'CONFIRMED' });
    expect(await evmDeepEnough(chain({ head: 100 }).rpc, BASE, 100)).toBe(false);
    expect(await evmDeepEnough(chain({ head: 101 }).rpc, BASE, 100)).toBe(true);
  });
  it('counts what the wallet held now, just before the delivery and at the safe block, whichever is most', async () => {
    expect(await read({ balances: { 0: 0, 100: 13 } })).toMatchObject({ others: '3' });
    expect(await read({ balances: { 0: 0, 99: 7, 100: 10 } })).toMatchObject({ others: '7' });
    // 9 left the wallet between the safe block and the delivery: they would be there again if the network went back.
    expect(await read({ balances: { 0: 9, 60: 0, 100: 10 } })).toMatchObject({ others: '9' });
  });
  it('knows nothing from a balance that does not hold the delivery, and never lowers what it knew', async () => {
    expect(await read({ balances: { 0: 0 } })).toEqual({ level: 'CONFIRMED', others: null, at });
    const prior = { level: 'CONFIRMED' as const, others: '3', at };
    expect(await read({ balances: { 0: 0 } }, prior)).toBe(prior);
    expect(await read({ balances: { 0: 0, 101: 25 } }, prior)).toMatchObject({ others: '15' });
  });
  it('says nothing of the network\'s own coin until the block is posted or safe', async () => {
    expect(await read({}, null, false, delivery(ARB, null))).toEqual({ level: 'CONFIRMED', others: null, at });
    expect(await read({ l1: 3 }, null, false, delivery(ARB, null))).toEqual({ level: 'POSTED', others: null, at });
  });
  it('is posted once Ethereum confirmed the batch, on Arbitrum chains only', async () => {
    expect(await read({ l1: 2 })).toMatchObject({ level: 'CONFIRMED' });
    expect(await read({ l1: 3 })).toMatchObject({ level: 'POSTED' });
    const base = chain({ l1: 99 });
    expect(await evmDeliveryCredit(base.rpc, delivery(BASE), null, false, NOW)).toMatchObject({ level: 'CONFIRMED' });
    expect(base.asked).not.toContain('l1');
  });
  it('is lost for good when another block stands in its place', async () => {
    const prior = { level: 'POSTED' as const, others: '0', at };
    const lost = await read({ hash: OTHER, l1: 3 }, prior);
    expect(lost).toEqual({ level: 'LOST', others: '0', at });
    expect(await read({ l1: 3 }, lost, true)).toBe(lost);
    // Nothing was counted on yet: nothing to lose, and nothing given.
    expect(await read({ hash: OTHER })).toBeNull();
  });
  it('a read that fails never gives more than there was', async () => {
    await expect(read({ fail: 'eth_blockNumber' })).rejects.toThrow('RPC_DOWN');
    await expect(read({ fail: 'block' })).rejects.toThrow('RPC_DOWN');
    expect(await read({ fail: 'balance' })).toMatchObject({ level: 'CONFIRMED', others: null });
    expect(await read({ fail: 'safe' })).toMatchObject({ level: 'CONFIRMED', others: null });
    expect(await read({ fail: 'l1', l1: 9 })).toMatchObject({ level: 'CONFIRMED' });
  });
  it('is read again for what the wallet holds; a look that could not read it leaves the time it was last known', async () => {
    const old = new Date(NOW.getTime() - 60_000).toISOString(), prior = { level: 'CONFIRMED' as const, others: '0', at: old }, recent = { ...prior, at: new Date(NOW.getTime() - 20_000).toISOString() };
    expect(await read({}, prior)).toEqual({ ...prior, at });
    expect(await read({}, recent)).toBe(recent);
    // Half an hour without the block becoming safe: the record stops growing, and the step waits for the next level.
    expect(await read({ age: 1_801 }, prior)).toBe(prior);
    expect(await read({ fail: 'balance' }, prior)).toBe(prior);
    // Posted meanwhile, whatever became of the balance: nothing about the wallet matters any more.
    expect(await read({ fail: 'balance', l1: 3 }, prior)).toEqual({ level: 'POSTED', others: '0', at });
  });
  it('is final when its bridge found the block safe, without another read', async () => {
    const c = chain();
    expect(await evmDeliveryCredit(c.rpc, delivery(), null, true, NOW)).toEqual({ level: 'FINAL', others: null, at });
    expect(c.asked).toEqual([]);
  });
});
it('a verifier that asks for the safe block is given the newest one, and every other read as it is', async () => {
  const asked: unknown[] = [], rpc = newestAsSafe(async (method, params) => { asked.push([method, ...params]); return null; });
  await rpc('eth_getBlockByNumber', ['safe', false]); await rpc('eth_getBlockByNumber', ['0x1', false]); await rpc('eth_call', [{}, 'safe']);
  expect(asked).toEqual([['eth_getBlockByNumber', 'latest', false], ['eth_getBlockByNumber', '0x1', false], ['eth_call', {}, 'safe']]);
});
