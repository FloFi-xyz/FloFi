// SPDX-License-Identifier: AGPL-3.0-only
import { createHash } from 'node:crypto';
import { ed25519 } from '@noble/curves/ed25519.js';
import { createConcentratedLiquidityNode, markConcentratedLiquidityManagement, type SemanticWorkflow } from '@defi-workflow-engine/workflow-contracts';
import { METEORA_DLMM_MAINNET_LIQUIDITY as profile, solanaLiquidityProfile } from '@defi-workflow-engine/action-registry';
import { describe, expect, it } from 'vitest';
import { assertMeteoraLiquidityReview, base58Encode, createMockedMeteoraChain, createMockedSolanaWallet, decodeMeteoraPosition, inspectMeteoraPosition, meteoraAlignPriceRange, meteoraBinAtPrice, meteoraPositionAmounts,
  meteoraPriceOfBin, readMeteoraLiquidityPrice, readMeteoraPositions, simulateMeteoraLiquidity, simulateSolanaLiquidity, solanaSwapHash, type MeteoraLiquidityReview, type MockedMeteoraOptions } from '../src/index.js';

/** BUILD-FLOFI-CLAIM-AND-YIELD-AUTOMATION-001: the Meteora DLMM engine on a MOCKED loopback of the registered SOL/USDC pool. Nothing here is public or mainnet evidence. */
const NOW = Date.parse('2026-12-31T12:00:00.000Z'), ACTIVE = -1_050;
const workflow = (over: { sol?: string; usdc?: string; lower?: number; upper?: number; slippageBps?: number } = {}): SemanticWorkflow => ({ schemaVersion: '1.0.0', workflowId: 'w', revision: 1, resourceEdges: [],
  nodes: [createConcentratedLiquidityNode('node-002', { chain: profile.chain, token0: { chainId: profile.chain, address: profile.token0.mint, decimals: 9 }, token1: { chainId: profile.chain, address: profile.token1.mint, decimals: 6 },
    amount0Max: over.sol ?? '50000000', amount1Max: over.usdc ?? '5000000', amount0Min: '0', amount1Min: '0', tickLower: over.lower ?? ACTIVE - 20, tickUpper: over.upper ?? ACTIVE + 20, feeTier: profile.feeTier, slippageBps: over.slippageBps ?? 100,
    protocols: ['meteora-dlmm'], recipient: null, positionAsset: { chainId: profile.chain, address: profile.programs.dlmm, decimals: 0 } })] });
const fresh = () => base58Encode(ed25519.getPublicKey(ed25519.utils.randomSecretKey()));
function setup(options: MockedMeteoraOptions = {}, usdc = 50_000_000n) {
  const env = createMockedMeteoraChain(options), wallet = createMockedSolanaWallet(); env.fund(wallet.owner, 3_000_000_000n, usdc);
  return { env, wallet, open: (flow = workflow(), address = fresh()) => simulateMeteoraLiquidity(flow, wallet.owner, { operation: 'OPEN', positionMint: address }, env.rpc, NOW),
    manage: (operation: 'COLLECT' | 'EXIT' | 'DECREASE_PARTIAL', address: string, partBps?: number, flow = workflow()) => simulateMeteoraLiquidity(flow, wallet.owner, { operation, positionMint: address, ...partBps ? { partBps } : {} }, env.rpc, NOW) };
}
const code = (work: Promise<unknown>) => work.then(() => 'OK', (error: Error) => error.message);

describe('what is pinned of the program', () => {
  it('is Anchor’s own rule for every instruction, event and account, recomputed here', () => {
    const anchor = (space: string, name: string) => createHash('sha256').update(`${space}:${name}`).digest('hex').slice(0, 16), snake = (name: string) => name.replace(/[A-Z]/g, letter => '_' + letter.toLowerCase());
    for (const [name, pinned] of Object.entries(profile.instructions)) expect([name, pinned]).toEqual([name, anchor('global', snake(name))]);
    const events = { positionCreate: 'PositionCreate', positionClose: 'PositionClose', addLiquidity: 'AddLiquidity', removeLiquidity: 'RemoveLiquidity', claimFee: 'ClaimFee', claimFee2: 'ClaimFee2', compositionFee: 'CompositionFee' };
    for (const [key, name] of Object.entries(events)) expect([name, profile.events[key as keyof typeof events]]).toEqual([name, anchor('event', name)]);
    expect([profile.poolDiscriminator, profile.positionDiscriminator, profile.binArrayDiscriminator]).toEqual(['LbPair', 'PositionV2', 'BinArray'].map(name => anchor('account', name)));
  });
  it('is chosen by the chain and the protocol, and by neither alone', () => {
    expect(solanaLiquidityProfile(profile.chain, 'meteora-dlmm')).toBe(profile); expect(solanaLiquidityProfile(profile.chain, 'orca-whirlpools')?.protocol).toBe('orca-whirlpools');
    for (const [chain, protocol] of [['solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1', 'meteora-dlmm'], [profile.chain, 'raydium-clmm'], [profile.chain, null]] as const) expect(solanaLiquidityProfile(chain, protocol)).toBeNull();
  });
});
describe('prices', () => {
  it('turns bins into prices and back, exactly at the edge of each', () => {
    for (const bin of [-1_300, -1_050, -1, 0, 1, 700]) { const price = meteoraPriceOfBin(bin, profile, 12); expect([bin, bin - 1]).toContain(meteoraBinAtPrice(price)); }
    expect(meteoraPriceOfBin(0)).toBe('1000.000000'); expect(Number(meteoraPriceOfBin(1))).toBeCloseTo(1002, 5); expect(meteoraPriceOfBin(ACTIVE)).toMatch(/^122\.7/);
  });
  it('contains the range that was asked for and never narrows one that is too wide', () => {
    const range = meteoraAlignPriceRange('118', '128'); expect(Number(meteoraPriceOfBin(range.tickLower))).toBeLessThanOrEqual(118); expect(Number(meteoraPriceOfBin(range.tickUpper))).toBeGreaterThanOrEqual(128);
    expect(() => meteoraAlignPriceRange('80', '200')).toThrow('METEORA_PRICE_RANGE_TOO_WIDE'); expect(() => meteoraAlignPriceRange('128', '118')).toThrow('METEORA_PRICE_RANGE_INVALID'); expect(() => meteoraAlignPriceRange('0', '118')).toThrow('METEORA_PRICE_INVALID');
  });
  it('offers a band one position can hold', async () => {
    const { env } = setup(), read = await readMeteoraLiquidityPrice(env.rpc, profile);
    expect(read).toMatchObject({ tickCurrentIndex: ACTIVE, price: meteoraPriceOfBin(ACTIVE) }); expect(read.tickUpper - read.tickLower + 1).toBeLessThanOrEqual(70);
  });
});
describe('a deposit', () => {
  it('states what enters, the rent that comes back and both signers, and never spends more than was declared', async () => {
    const { env, wallet, open } = setup(), address = fresh(), review = await open(workflow(), address);
    expect(review).toMatchObject({ format: 'flofi.meteora-liquidity-review.v1', provider: 'Meteora DLMM', operation: 'OPEN', signers: [wallet.owner, address], range: { state: 'IN_RANGE' }, estimatedRentLamports: env.positionRent.toString() });
    expect(BigInt(review.expected.amountA)).toBeLessThanOrEqual(50_000_000n); expect(BigInt(review.expected.amountB)).toBeLessThanOrEqual(5_000_000n); expect(BigInt(review.expected.amountA)).toBeGreaterThan(49_000_000n);
    expect(review.instructionSummary.map(item => item.name)).toEqual(['set_compute_unit_limit', 'set_compute_unit_price', 'create_idempotent', 'transfer', 'sync_native', 'create_idempotent', 'initialize_position2', 'add_liquidity_by_strategy2', 'close_account']);
    expect(env.state.sent).toEqual([]);
  });
  it('asks for one token only where the range takes one', async () => {
    const { open } = setup(), below = await open(workflow({ lower: ACTIVE - 40, upper: ACTIVE - 5 })), above = await open(workflow({ lower: ACTIVE + 5, upper: ACTIVE + 40 }));
    expect([below.expected.amountA, below.range.state, below.operationPlan.wrapLamports]).toEqual(['0', 'ABOVE_RANGE', '0']); expect([above.expected.amountB, above.range.state]).toEqual(['0', 'BELOW_RANGE']);
  });
  it.each([['a wrapped SOL account that is there already', 'ORCA_LIQUIDITY_WRAPPED_SOL_ACCOUNT_PRESENT', {}, (s: ReturnType<typeof setup>) => { s.env.state.world.tokens.set(s.env.ata(s.wallet.owner, profile.token0.mint), { mint: profile.token0.mint, owner: s.wallet.owner, amount: 0n }); }],
    ['a paused pool', 'METEORA_POOL_DISABLED', { poolStatus: 1 }, null], ['a pool that began to pay rewards', 'METEORA_POOL_REWARDS_UNSUPPORTED', { rewardMint: profile.token1.mint }, null],
    ['another cluster', 'SOLANA_WRONG_CLUSTER', { cluster: 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG' }, null], ['a price that moved further than was allowed', 'METEORA_PRICE_MOVED', { failProgram: 6_004 }, null]] as const)('refuses %s', async (_, expected, options, before) => {
    const s = setup(options as MockedMeteoraOptions); before?.(s); expect(await code(s.open())).toBe(expected);
  });
  it('refuses what the wallet does not have, and an amount that would enter as nothing', async () => {
    expect(await code(setup({}, 1_000_000n).open())).toBe('ORCA_LIQUIDITY_INSUFFICIENT_USDC'); expect(await code(setup().open(workflow({ sol: '2990000000' })))).toBe('ORCA_LIQUIDITY_INSUFFICIENT_SOL');
    expect(await code(setup().open(workflow({ sol: '10', usdc: '10' })))).toBe('METEORA_AMOUNT_TOO_SMALL_FOR_RANGE');
  });
});
describe('a position of the wallet', () => {
  const held = (options: MockedMeteoraOptions = {}, fees: readonly [bigint, bigint] = [1_500_000n, 210_000n]) => {
    const s = setup(options), address = s.env.seedPosition({ owner: s.wallet.owner, tickLower: ACTIVE - 20, tickUpper: ACTIVE + 20, amountX: 400_000_000n, amountY: 42_000_000n, feeX: fees[0], feeY: fees[1] });
    return { ...s, address };
  };
  it('has its principal and its fees apart, and is found by its owner alone', async () => {
    const { env, wallet, address } = held(), read = await readMeteoraPositions(env.rpc, wallet.owner, profile), [only] = read.positions;
    expect(read.positions).toHaveLength(1); expect(only).toMatchObject({ position: { address, owner: wallet.owner }, refusal: null, state: 'IN_RANGE', amounts: { feeX: 1_500_000n, feeY: 210_000n } });
    expect([only!.amounts.amountX > 399_000_000n, only!.amounts.amountX <= 400_000_000n, only!.amounts.amountY <= 42_000_000n]).toEqual([true, true, true]);
    expect((await readMeteoraPositions(env.rpc, createMockedSolanaWallet().owner, profile)).positions).toEqual([]);
  });
  it('COLLECT pays the fees and moves no liquidity', async () => {
    const { address, manage } = held(), review = await manage('COLLECT', address);
    expect(review.simulationResult).toMatchObject({ collectedFeesA: '1500000', collectedFeesB: '210000', withdrawnPrincipalA: '0', withdrawnPrincipalB: '0', closedAccounts: [] });
    expect(review.simulationResult.post.position!.liquidity).toBe(review.simulationResult.pre.position!.liquidity); expect(review.instructionSummary.some(item => /liquidity|close_position/.test(item.name))).toBe(false);
  });
  it('COLLECT of nothing is refused', async () => { const { address, manage } = held({}, [0n, 0n]); expect(await code(manage('COLLECT', address))).toBe('ORCA_POSITION_NOTHING_TO_COLLECT'); });
  it('a part leaves the rest, and an exit pays everything and gives the rent back', async () => {
    const { env, address, manage } = held(), part = await manage('DECREASE_PARTIAL', address, 2_500), all = await manage('EXIT', address);
    expect(Number(part.expected.amountA) / Number(all.expected.amountA)).toBeCloseTo(0.25, 4); expect(part.simulationResult.collectedFeesA).toBe('1500000');
    expect(all.simulationResult).toMatchObject({ collectedFeesA: '1500000', rentRefundedLamports: env.positionRent.toString(), closedAccounts: [address], post: { position: null } });
  });
  it('an exit after the price left the range pays one token', async () => {
    const { env, address, manage } = held(); env.moveTo(ACTIVE + 30);
    const review = await manage('EXIT', address); expect(review.range.state).toBe('ABOVE_RANGE'); expect(review.expected.amountA).toBe('0'); expect(BigInt(review.expected.amountB)).toBeGreaterThan(42_000_000n);
  });
  it('of another wallet, operated or paid to another address, or locked, is not touched', async () => {
    const s = setup(), other = createMockedSolanaWallet().owner, seed = (over: object) => s.env.seedPosition({ owner: s.wallet.owner, tickLower: ACTIVE - 20, tickUpper: ACTIVE + 20, amountY: 5_000_000n, feeY: 10n, ...over });
    for (const [over, expected] of [[{ owner: other }, 'ORCA_POSITION_AUTHORITY_MISMATCH'], [{ operator: other }, 'ORCA_POSITION_AUTHORITY_MISMATCH'], [{ feeOwner: other }, 'ORCA_POSITION_AUTHORITY_MISMATCH'], [{ lockReleasePoint: 9n }, 'METEORA_POSITION_LOCKED']] as const)
      expect(await code(s.manage('COLLECT', seed(over)))).toBe(expected);
    expect(await code(s.manage('COLLECT', fresh()))).toBe('ORCA_POSITION_NOT_FOUND');
  });
  it('money that leaves the pool beside its events is a mismatch', async () => { const { address, manage } = held({ extraVaultOutflowB: 1n }); expect(await code(manage('COLLECT', address))).toBe('ORCA_LIQUIDITY_BALANCE_MISMATCH'); });
  it('a trade of somebody else between the read and the simulation is read again, and is no mismatch', async () => {
    const { env, wallet, address } = held(); let trades = 2; const busy: typeof env.rpc = async (method, params) => { const answer = await env.rpc(method, params); if (method === 'getMultipleAccounts' && trades-- > 0) env.state.world.tokens.get(profile.pool.tokenVaultB)!.amount += 7n; return answer; };
    expect((await simulateMeteoraLiquidity(workflow(), wallet.owner, { operation: 'COLLECT', positionMint: address }, busy, NOW)).simulationResult.collectedFeesB).toBe('210000'); trades = 9; expect(await code(simulateMeteoraLiquidity(workflow(), wallet.owner, { operation: 'COLLECT', positionMint: address }, busy, NOW))).toBe('ORCA_LIQUIDITY_BALANCE_MISMATCH');
  });
  it('a workflow made for one position runs on no other, and for no other operation', async () => {
    const { env, wallet, address } = held(), flow = workflow(), node = markConcentratedLiquidityManagement(flow.nodes[0]!, { operation: 'COLLECT', positionId: address, partBps: null, close: false }), bound = { ...flow, nodes: [node] };
    const ask = (operation: 'COLLECT' | 'EXIT', positionMint: string) => code(simulateSolanaLiquidity(profile, bound, wallet.owner, { operation, positionMint }, env.rpc, NOW));
    expect(await ask('COLLECT', address)).toBe('OK'); expect(await ask('EXIT', address)).toBe('ORCA_POSITION_REQUEST_MISMATCH'); expect(await ask('COLLECT', fresh())).toBe('ORCA_POSITION_REQUEST_MISMATCH');
  });
  it('is inspected in the form of every position, and one that is gone is gone', async () => {
    const { env, wallet, address } = held(); expect(await inspectMeteoraPosition(env.rpc, wallet.owner, address, profile)).toMatchObject({ exists: true, position: { feeOwedA: '1500000', feeOwedB: '210000' } });
    expect(await inspectMeteoraPosition(env.rpc, wallet.owner, fresh(), profile)).toMatchObject({ exists: false, position: null });
  });
});
describe('the program’s own integers', () => {
  it('takes bins that are behind the position for an old read, never for a fee, and asks for none older', async () => {
    const { env, wallet } = setup(), address = env.seedPosition({ owner: wallet.owner, tickLower: ACTIVE - 20, tickUpper: ACTIVE + 20, amountX: 400_000_000n, amountY: 42_000_000n }), slots: unknown[] = [], rpc: typeof env.rpc = async (method, params) => { if (method === 'getMultipleAccounts') slots.push((params[1] as { minContextSlot?: number }).minContextSlot ?? null); return env.rpc(method, params); };
    await inspectMeteoraPosition(rpc, wallet.owner, address, profile); expect(slots).toEqual([null, env.state.slot]);
    const own = { bin: 10, share: 1_000n << 64n, feeX: 9n << 64n, feeY: 0n, pendingX: 7n, pendingY: 0n }, bin = { amountX: 900n, amountY: 30n, supply: 3_000n << 64n, feeX: 9n << 64n, feeY: 0n }, of = (feeX: bigint) => meteoraPositionAmounts({ bins: [own] } as never, new Map([[10, { ...bin, feeX }]]));
    expect(of(9n << 64n).feeX).toBe(7n); expect(of(10n << 64n).feeX).toBe(1_007n); expect(() => of((9n << 64n) - 1n)).toThrow('SOLANA_RPC_INVALID');
  });
  it('adds the growth of a bin since the last checkpoint to what was stored', () => {
    const data = new Uint8Array(8_120), view = new DataView(data.buffer), pool = profile.pool.address; data.set(Buffer.from(profile.positionDiscriminator, 'hex'));
    view.setInt32(7_912, 10, true); view.setInt32(7_916, 10, true); view.setBigUint64(72 + 8, 1_000n, true); view.setBigUint64(4_552 + 32, 7n, true);
    const position = decodeMeteoraPosition(pool, data), amounts = meteoraPositionAmounts(position, new Map([[10, { amountX: 900n, amountY: 30n, supply: 3_000n << 64n, feeX: 5n << 63n, feeY: 0n }]]));
    expect(amounts).toEqual({ amountX: 300n, amountY: 10n, feeX: 2_507n, feeY: 0n });
  });
});
describe('Review before a signature', () => {
  it('stands for exactly what was simulated, for its owner, until it expires', async () => {
    const { wallet, open } = setup(), flow = workflow(), review = await open(flow), height = review.lastValidBlockHeight - 100, check = (value: MeteoraLiquidityReview, over: { flow?: SemanticWorkflow; owner?: string; at?: number; height?: number } = {}) => {
      try { assertMeteoraLiquidityReview(value, over.flow ?? flow, over.owner ?? wallet.owner, over.height ?? height, over.at ?? NOW + 1_000); return 'OK'; } catch (error) { return (error as Error).message; } };
    const forged = (change: Partial<MeteoraLiquidityReview>) => { const { commitment: _commitment, ...content } = { ...review, ...change }; void _commitment; return { ...content, commitment: solanaSwapHash(content) } as MeteoraLiquidityReview; };
    expect(check(review)).toBe('OK'); expect(check({ ...review, partBps: 1 })).toBe('ORCA_LIQUIDITY_AUTHORIZATION_INVALID'); expect(check(review, { owner: createMockedSolanaWallet().owner })).toBe('ORCA_LIQUIDITY_WRONG_OWNER');
    expect(check(review, { at: NOW + 61_000 })).toBe('ORCA_LIQUIDITY_REVIEW_STALE'); expect(check(review, { height: review.lastValidBlockHeight })).toBe('ORCA_LIQUIDITY_REVIEW_STALE'); expect(check(review, { flow: workflow({ usdc: '6000000' }) })).toBe('ORCA_LIQUIDITY_SEMANTIC_REVISION_CHANGED');
    // Recommitted by whoever changed it, a Review still has to be the message its own plan builds.
    expect(check(forged({ operationPlan: { ...review.operationPlan, tokenB: '9000000' } }))).toBe('ORCA_LIQUIDITY_TRANSACTION_CHANGED'); expect(check(forged({ accounts: { ...review.accounts, ownerTokenB: fresh() } }))).toBe('ORCA_LIQUIDITY_TRANSACTION_CHANGED');
  });
});
