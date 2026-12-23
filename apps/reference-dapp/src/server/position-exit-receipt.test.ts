// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-POSITION-GUARDIAN-001 (P03): what the exit of a position delivered, read from records the real services wrote on the MOCKED chains, and compared with what the wallet's own balances
 * did. Every other record is one of those with a single fact changed.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import type { GuardianPrepareTarget } from './guardian-prepare';
import { orcaWorld, prepare, registerCatalogs, uniswapWorld, type PoolWorld } from './guardian-prepare.test-harness';
import { readExit, reopenedAfter, type ExitedPosition, type ExitReceipt } from './position-exit-receipt';

type Json = Record<string, unknown>;
const NOW = new Date('2026-12-23T12:00:00.000Z');
const positionOf = ({ owner, target }: { readonly owner: PoolWorld['owner']; readonly target: GuardianPrepareTarget }): ExitedPosition => {
  const [chain, positionId] = [target.positionId!.slice(0, target.positionId!.indexOf(`:${target.protocol}:`)), target.positionId!.split(':').at(-1)!];
  return { protocol: target.protocol === 'Orca Whirlpools' ? 'ORCA' : 'UNISWAP_V3', chain, positionId, owner: owner.address };
};
/** The same record with one part changed: a path of keys, and its new value. */
function changed(record: unknown, path: readonly (string | number)[], value: unknown): unknown {
  const copy = structuredClone(record) as Json, last = path.at(-1)!;
  let at: Json = copy;
  for (const key of path.slice(0, -1)) at = at[key] as Json;
  at[last] = value;
  return copy;
}
async function exited(world: PoolWorld, until?: 'SIMULATED' | 'SENT') {
  const prepared = await prepare(world, { kind: 'EXIT' });
  if (!prepared.ok) throw new Error(prepared.code);
  const before = world.balances(), record = await world.run(prepared.value.command, until), after = world.balances();
  return { record, moved: [after[0] - before[0], after[1] - before[1]] as const };
}
const receiptOf = (record: unknown, position: ExitedPosition): ExitReceipt => { const read = readExit(record, position, NOW); if (read?.state !== 'DELIVERED') throw new Error(String(read?.state)); return read.receipt; };
beforeAll(registerCatalogs);

describe('a Uniswap v3 exit', () => {
  it.each(['base', 'ethereum', 'arbitrum-one'] as const)('delivers principal and fees, exactly what the wallet received on %s', async network => {
    const world = await uniswapWorld(network, { owed: [5n, 7n], fees: [1_000_003n, 2_000_001n] }), { record, moved } = await exited(world), position = positionOf(world);
    const receipt = receiptOf(record, position);
    expect(receipt.received).toEqual(moved);
    expect(receipt.received.every(amount => amount > 1_000_000n)).toBe(true);
    const { result, review } = record as { result: { principal0: string; blockNumber: number }; review: { position: { tickLower: number; tickUpper: number }; contracts: { pool: string } } };
    expect(receipt.received[0]).toBeGreaterThan(BigInt(result.principal0));
    expect(receipt).toMatchObject({ ...position, pool: review.contracts.pool, feeTier: 500, at: result.blockNumber, mocked: true, range: { tickLower: review.position.tickLower, tickUpper: review.position.tickUpper } });
    expect([receipt.token0.symbol, receipt.token1.symbol].sort()).toEqual(['USDC', 'WETH']);
  });
  it('is nobody else\'s, and no other position\'s, network\'s or operation\'s', async () => {
    const world = await uniswapWorld('base'), { record } = await exited(world), position = positionOf(world);
    expect(readExit(record, { ...position, owner: `0x${'7'.repeat(40)}` }, NOW)).toBeNull();
    // An address is one address however it is written.
    expect(readExit(record, { ...position, owner: position.owner.toUpperCase().replace('0X', '0x') }, NOW)?.state).toBe('DELIVERED');
    expect(readExit(record, { ...position, positionId: '9002' }, NOW)).toBeNull();
    expect(readExit(record, { ...position, chain: 'eip155:42161' }, NOW)).toBeNull();
    expect(readExit(changed(record, ['request', 'operation'], 'DECREASE'), position, NOW)).toBeNull();
    expect(readExit(changed(record, ['format'], 'flofi.uniswap-liquidity-run.v1'), position, NOW)).toBeNull();
    for (const nothing of [null, undefined, 'x', 7, [], {}]) expect(readExit(nothing, position, NOW)).toBeNull();
  });
  it('is pending once it was sent, and nothing before', async () => {
    const world = await uniswapWorld('base'), position = positionOf(world);
    expect(readExit((await exited(world, 'SIMULATED')).record, position, NOW)).toEqual({ state: 'OPEN' });
    const { record } = await exited(world, 'SENT');
    expect(readExit(record, position, NOW)).toEqual({ state: 'PENDING' });
    for (const state of ['SUBMITTING', 'SUBMISSION_RESULT_UNKNOWN']) expect(readExit(changed(record, ['attempts', 0, 'state'], state), position, NOW)).toEqual({ state: 'PENDING' });
    for (const state of ['PREPARED', 'CANCELLED', 'NOT_FOUND', 'REVERTED']) expect(readExit(changed(record, ['attempts', 0, 'state'], state), position, NOW)).toEqual({ state: 'OPEN' });
  });
  it('lets go of a request whose nonce another transaction used only after its own deadline', async () => {
    const world = await uniswapWorld('base'), position = positionOf(world), { record } = await exited(world, 'SENT'), deadline = Number((record as { review: { deadline: string } }).review.deadline);
    const lost = changed(changed(record, ['attempts', 0, 'state'], 'SUBMISSION_RESULT_UNKNOWN'), ['attempts', 0, 'conflictingTransactionHash'], `0x${'a'.repeat(64)}`);
    const at = (seconds: number) => new Date((deadline + seconds) * 1_000);
    expect(readExit(lost, position, at(-1))).toEqual({ state: 'PENDING' });
    expect(readExit(lost, position, at(600))).toEqual({ state: 'PENDING' });
    expect(readExit(lost, position, at(601))).toEqual({ state: 'OPEN' });
    // Without the proof that the nonce is gone, time alone settles nothing.
    expect(readExit(record, position, at(86_400))).toEqual({ state: 'PENDING' });
  });
  it('proves nothing when any part of the proof is missing', async () => {
    const world = await uniswapWorld('base'), position = positionOf(world), { record } = await exited(world), since = (record as { review: { block: { number: number } } }).review.block.number;
    const parts: readonly (readonly [readonly (string | number)[], unknown])[] = [[['verdict'], 'DIVERGENT'], [['error'], 'UNISWAP_X'], [['result'], null], [['result', 'collected0'], '1.5'], [['result', 'collected1'], -1], [['result', 'collected0'], null],
      [['result', 'tokenId'], '9002'], [['result', 'operation'], 'DECREASE'], [['result', 'blockNumber'], 0], [['evidence'], null], [['evidence', 'reconciliation'], 'PENDING'], [['evidence', 'owner'], `0x${'7'.repeat(40)}`], [['provenance'], 'PUBLIC_TESTNET'],
      [['review', 'token0', 'address'], null], [['review', 'token1', 'decimals'], 99], [['review', 'pool', 'fee'], '500'], [['review', 'contracts', 'pool'], null], [['review', 'position', 'tickLower'], 1.5], [['review', 'position', 'tickUpper'], -900_000]];
    for (const [path, value] of parts) expect(readExit(changed(record, path, value), position, NOW), path.join('.')).toEqual({ state: 'UNPROVEN', since });
    expect(readExit(changed(record, ['review', 'block'], null), position, NOW)?.state).toBe('DELIVERED');
    expect(readExit(changed(changed(record, ['review', 'block'], null), ['verdict'], 'DIVERGENT'), position, NOW)).toEqual({ state: 'UNPROVEN', since: null });
    expect(receiptOf(changed(record, ['provenance'], 'PUBLIC_MAINNET'), position).mocked).toBe(false);
  });
});

describe('an Orca exit', () => {
  it('delivers principal and fees, and neither the network fee nor the rent that came back', async () => {
    const world = await orcaWorld({ owed: [1_234n, 5_678n], accrue: { a: '4321', b: '99' } }), { record, moved } = await exited(world), position = positionOf(world), receipt = receiptOf(record, position);
    const { effects, slot } = (record as { observations: { effects: Json; slot: number }[] }).observations.at(-1)!;
    expect(receipt.received[1]).toBe(moved[1]);
    expect(receipt.received[0]).toBe(moved[0] + BigInt(effects.feeLamports as string) - BigInt(effects.rentRefundedLamports as string));
    expect(receipt.received[0]).toBe(BigInt(effects.withdrawnPrincipalA as string) + 1_234n + 4_321n);
    expect(receipt).toMatchObject({ ...position, feeTier: null, at: slot, mocked: true, range: { tickLower: -39_104, tickUpper: -36_992 }, token0: { symbol: 'SOL', decimals: 9 }, token1: { symbol: 'USDC', decimals: 6 } });
  });
  it('is nobody else\'s, waits for finality, and a failed transaction is no exit', async () => {
    const world = await orcaWorld(), position = positionOf(world), other = (await orcaWorld()).owner.address;
    expect(readExit((await exited(world, 'SIMULATED')).record, position, NOW)).toEqual({ state: 'OPEN' });
    expect(readExit((await exited(world, 'SENT')).record, position, NOW)).toEqual({ state: 'PENDING' });
    const settled = await orcaWorld(), { record } = await exited(settled), own = positionOf(settled);
    expect(readExit(record, { ...own, owner: other }, NOW)).toBeNull();
    // A base58 address in another case is another address.
    expect(readExit(record, { ...own, owner: own.owner.toLowerCase() }, NOW)).toBeNull();
    expect(readExit(record, { ...own, positionId: other }, NOW)).toBeNull();
    const failed = changed(changed(record, ['verdict'], 'DIVERGENT'), ['observations', 0, 'transactionFailed'], true);
    expect(readExit(failed, own, NOW)).toEqual({ state: 'OPEN' });
    expect(readExit(changed(record, ['verdict'], 'NOT_EXECUTED'), own, NOW)).toEqual({ state: 'OPEN' });
  });
  it('proves nothing when any part of the proof is missing', async () => {
    const world = await orcaWorld(), position = positionOf(world), { record } = await exited(world), last = (record as { observations: unknown[] }).observations.length - 1;
    const parts: readonly (readonly [readonly (string | number)[], unknown])[] = [[['verdict'], 'DIVERGENT'], [['error'], 'ORCA_X'], [['evidence'], null], [['observations'], []], [['observations', last, 'verdict'], 'INCONCLUSIVE'], [['observations', last, 'effects'], null],
      [['observations', last, 'effects', 'collectedFeesA'], 10], [['observations', last, 'effects', 'withdrawnPrincipalB'], null], [['observations', last, 'slot'], null], [['review', 'range'], null], [['review', 'token0', 'mint'], 7], [['provenance'], 'PUBLIC_DEVNET']];
    for (const [path, value] of parts) expect(readExit(changed(record, path, value), position, NOW)?.state, path.join('.')).toBe('UNPROVEN');
  });
});

describe('whether the coins of an exit were already used for another position', () => {
  const amounts = (world: PoolWorld) => world.target.network === 'solana' ? { SOL: '0.05', USDC: '1' } : { WETH: '0.001', USDC: '3' };
  const opening = (world: PoolWorld, range: { readonly lower: string; readonly upper: string }) => ({ version: 1, action: 'add_liquidity', network: world.target.network, maxAmounts: amounts(world), range: { unit: 'tick', ...range }, ...world.target.network === 'solana' ? {} : { feeTier: 500 }, slippageBps: 100 });
  it.each(['Uniswap', 'Orca'] as const)('sees one opened after it on %s, and not one opened before', async name => {
    const world = name === 'Uniswap' ? await uniswapWorld('base') : await orcaWorld(), range = name === 'Uniswap' ? { lower: '-197000', upper: '-195500' } : { lower: '-39104', upper: '-36992' };
    const before = await world.open(opening(world, range)), { record } = await exited(world), receipt = receiptOf(record, positionOf(world)), after = await world.open(opening(world, range));
    expect([(before as Json).verdict, (after as Json).verdict]).toEqual(['RECONCILED', 'RECONCILED']);
    expect(reopenedAfter(before, receipt, NOW)).toBeNull();
    expect(reopenedAfter(after, receipt, NOW)).toBe('OPENED');
    // One that ended without a proof may hold the coins as well.
    expect(reopenedAfter(changed(after, ['verdict'], 'DIVERGENT'), receipt, NOW)).toBe('OPENED');
    // The exit itself, and what another wallet or another pool did, say nothing.
    expect(reopenedAfter(record, receipt, NOW)).toBeNull();
    expect(reopenedAfter(after, { ...receipt, owner: (await orcaWorld()).owner.address }, NOW)).toBeNull();
    expect(reopenedAfter(after, { ...receipt, pool: `0x${'9'.repeat(40)}` }, NOW)).toBeNull();
    const sent = await world.open(opening(world, range), 'SENT');
    expect(reopenedAfter(sent, receipt, NOW)).toBe('PENDING');
    expect(reopenedAfter(changed(changed(after, ['verdict'], 'DIVERGENT'), ['observations'], [{ transactionFailed: true, slot: receipt.at + 9 }]), receipt, NOW)).toBeNull();
    for (const nothing of [null, 'x', {}]) expect(reopenedAfter(nothing, receipt, NOW)).toBeNull();
  });
});
