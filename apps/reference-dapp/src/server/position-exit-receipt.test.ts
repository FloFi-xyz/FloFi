// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-POSITION-GUARDIAN-001 (P03): what the exit of a position delivered, read from records the real services wrote on the MOCKED chains, and compared with what the wallet's own balances
 * did. Every other record is one of those with a single fact changed.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import type { GuardianPrepareTarget } from './guardian-prepare';
import { baseSwap, jupiterSwap, orcaWorld, prepare, registerCatalogs, uniswapWorld, type PoolWorld } from './guardian-prepare.test-harness';
import { readExit, reopenedAfter, soldAfter, type ExitedPosition, type ExitReceipt } from './position-exit-receipt';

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
    const parts: readonly (readonly [readonly (string | number)[], unknown])[] = [[['verdict'], 'DIVERGENT'], [['id'], null], [['error'], 'UNISWAP_X'], [['result'], null], [['result', 'collected0'], '1.5'], [['result', 'collected1'], -1], [['result', 'collected0'], null],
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
    const parts: readonly (readonly [readonly (string | number)[], unknown])[] = [[['verdict'], 'DIVERGENT'], [['id'], null], [['error'], 'ORCA_X'], [['evidence'], null], [['observations'], []], [['observations', last, 'verdict'], 'INCONCLUSIVE'], [['observations', last, 'effects'], null],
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

describe('whether a swap sold what an exit delivered', () => {
  it('counts an EVM request until its outcome is known, and says apart the one that nobody answered', async () => {
    const world = await uniswapWorld('base'), receipt = receiptOf((await exited(world)).record, positionOf(world)), exitedAt = Date.parse(receipt.reviewedAt!), later = (ms: number) => new Date(exitedAt + ms);
    const { ASKED: { record: asked }, SENT: { record: sent }, DONE: { record: done } } = await baseSwap('USDC', receipt.at + 5, later(0)), { attempts, quote } = asked as { attempts: Json[]; quote: { expiresAt: string } }, last = attempts.length - 1;
    const over = Date.parse(quote.expiresAt) + 1_200_000 - exitedAt, state = (record: unknown, value: string) => changed(record, ['attempts', last, 'state'], value);
    // Nobody looks for its transaction on this network, so its time settles nothing: the wallet may have sent it and its answer been lost.
    for (const record of [asked, state(asked, 'UNKNOWN')]) expect([over, over + 1, over + 400 * 86_400_000].map(ms => soldAfter(record, receipt, later(ms)))).toEqual(['UNKNOWN', 'UNKNOWN', 'UNKNOWN']);
    for (const record of [sent, state(sent, 'PENDING')]) expect(soldAfter(record, receipt, later(over + 1))).toBe(true);
    // Asked before the exit, it is not the swap of a second step: it counts for as long as it can land. A date that is missing is not "before".
    const earlier = changed(asked, ['attempts', last, 'createdAt'], new Date(exitedAt - 1).toISOString());
    expect([soldAfter(earlier, receipt, later(over)), soldAfter(earlier, receipt, later(over + 1))]).toEqual([true, false]);
    expect([soldAfter(changed(earlier, ['attempts', last, 'createdAt'], null), receipt, later(over + 1)), soldAfter(earlier, { ...receipt, reviewedAt: null }, later(over + 1))]).toEqual(['UNKNOWN', 'UNKNOWN']);
    // FloFi looks for the transaction of a request bound to its owner's nonce: one that it did not find by then never landed.
    const bound = changed(asked, ['quote', 'ownerReview'], { account: receipt.owner });
    expect([soldAfter(bound, receipt, later(over)), soldAfter(bound, receipt, later(over + 1))]).toEqual(['UNKNOWN', false]);
    // Found in a shape that FloFi does not reconcile, it executed all the same.
    expect(soldAfter(changed(bound, ['divergence'], 'RELAYED_EXECUTION_UNSUPPORTED_SHAPE'), receipt, later(over + 1))).toBe(true);
    // One that could only have landed before the exit was reviewed is not of its coins, and neither is one that ended with nothing sold.
    const old = (record: unknown) => changed(record, ['quote', 'expiresAt'], new Date(exitedAt - 1_200_001).toISOString());
    expect([soldAfter(old(state(asked, 'UNKNOWN')), receipt, later(0)), soldAfter(changed(old(state(asked, 'UNKNOWN')), ['quote', 'conversion'], 'UNWRAP'), receipt, later(0))]).toEqual([false, 'UNKNOWN']);
    for (const nothing of ['REJECTED', 'REVERTED']) expect(soldAfter(state(asked, nothing), receipt, later(0)), nothing).toBe(false);
    // The wallet said that it was rejected, and the network that it was executed.
    const executed = changed(state(asked, 'REJECTED'), ['divergence'], 'REJECTED_ATTEMPT_EXECUTED');
    expect([soldAfter(executed, receipt, later(over + 1)), soldAfter(old(executed), receipt, later(0)), soldAfter(changed(executed, ['attempts', last, 'state'], 'REVERTED'), receipt, later(0))]).toEqual([true, false, false]);
    expect(soldAfter(changed(sent, ['divergence'], 'NONCE_CONSUMED_BY_DIFFERENT_TRANSACTION'), receipt, later(0))).toBe(false);
    expect(soldAfter(changed(sent, ['divergence'], 'TRANSACTION_MISMATCH'), receipt, later(0))).toBe(true);
    // What landed is dated by its own block, and one that reverted sold nothing.
    const block = (value: number) => changed(done, ['attempts', last, 'receipt', 'blockNumber'], value);
    expect([soldAfter(done, receipt, NOW), soldAfter(block(receipt.at), receipt, NOW), soldAfter(block(receipt.at - 1), receipt, NOW), soldAfter(changed(done, ['attempts', last, 'receipt', 'status'], 0), receipt, NOW)]).toEqual([true, true, false, false]);
    // On Robinhood Chain the wallet may only sign, and the request is sent for it.
    const gasless = (value: Json) => changed(changed(asked, ['attempts'], []), ['gasless'], [{ account: receipt.owner, final: false, receipt: null, ...value }]);
    expect(['SIGNING', 'REFUSED', 'SUBMITTED', 'FAILED'].map(value => soldAfter(gasless({ state: value }), receipt, later(0)))).toEqual([false, false, true, true]);
    expect(soldAfter(gasless({ state: 'FAILED', final: true }), receipt, later(0))).toBe(false);
    // Another network's swap is not this one's; what is not a swap record is not read as "nothing".
    expect(soldAfter(changed(done, ['quote', 'chainId'], 1), receipt, NOW)).toBe(false);
    for (const unknown of [null, 'x', {}, changed(done, ['attempts'], null)]) expect(soldAfter(unknown, receipt, NOW)).toBeNull();
  });
  it('dates an unwrap by when it was asked, because it has no deadline', async () => {
    const world = await uniswapWorld('base'), receipt = receiptOf((await exited(world)).record, positionOf(world)), exitedAt = Date.parse(receipt.reviewedAt!), day = 86_400_000;
    const { ASKED: { record: asked }, SENT: { record: sent } } = await baseSwap('WETH', receipt.at + 5, new Date(exitedAt)), last = (asked as { attempts: Json[] }).attempts.length - 1;
    const unwrap = (record: unknown, before: number, state?: string) => { const dated = changed(changed(record, ['quote', 'conversion'], 'UNWRAP'), ['attempts', last, 'createdAt'], new Date(exitedAt - before).toISOString()); return state ? changed(dated, ['attempts', last, 'state'], state) : dated; };
    // Left without an answer weeks before the exit, in either form, it never holds back what the exit paid.
    for (const state of ['PREPARED', 'UNKNOWN']) expect([60 * day, day, day - 1].map(before => soldAfter(unwrap(asked, before, state), receipt, new Date(exitedAt + 365 * day))), state).toEqual([false, false, true]);
    // Asked after it, nobody can say. With a hash it was sent, and may land at any time.
    expect([soldAfter(unwrap(asked, -5_000), receipt, new Date(exitedAt + 365 * day)), soldAfter(unwrap(sent, 60 * day), receipt, new Date(exitedAt))]).toEqual(['UNKNOWN', true]);
  });
  it('counts a Solana swap from when it is sent until the chain says that it did not land', async () => {
    const world = await orcaWorld(), receipt = receiptOf((await exited(world)).record, positionOf(world)), { SENT: { record: sent }, DONE: { record: done } } = await jupiterSwap('SOL', receipt.at + 5, NOW, receipt.owner);
    const state = (value: string) => soldAfter(changed(sent, ['attempt', 'state'], value), receipt, NOW), slot = (value: unknown) => soldAfter(changed(done, ['observations', 0, 'slot'], value), receipt, NOW);
    expect(['SUBMITTING', 'SUBMISSION_RESULT_UNKNOWN', 'PENDING'].map(state)).toEqual([true, true, true]);
    expect(['PREPARED', 'CANCELLED', 'REVERTED', 'NOT_FOUND', 'EXPIRED'].map(state)).toEqual([false, false, false, false, false]);
    expect([slot(receipt.at + 5), slot(receipt.at), slot(receipt.at - 1), slot(null)]).toEqual([true, true, false, true]);
    expect(soldAfter(changed(done, ['review', 'owner'], 'x'), receipt, NOW)).toBe(false);
    for (const unknown of [null, {}, changed(done, ['format'], 'gryloo.orca-devnet-run.v1')]) expect(soldAfter(unknown, receipt, NOW)).toBeNull();
  });
});
