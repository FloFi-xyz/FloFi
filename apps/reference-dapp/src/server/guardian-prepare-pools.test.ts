// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-POSITION-GUARDIAN-001 (P03, P07): what a Guardian prepares for a position in a pool, on every network FloFi has one, through the real engine, editor and services
 * on MOCKED chains. Each prepared command is run by the scripted owner wallet, so what it says is compared with what it did. No network and no real key.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { sqrtRatioAtTick } from '@defi-workflow-engine/reference-compiler';
import { ORCA_WHIRLPOOLS_MAINNET_LIQUIDITY as ORCA } from '@defi-workflow-engine/action-registry';
import type { GuardianRecipe } from '../automations/guardian';
import { resetNetworkCatalogs } from '../domain/asset-catalogs';
import { positionsWalletKey, type PositionScan } from '../domain/defi-positions';
import { amountsWords } from '../domain/guardian-prepare-text';
import { liquidityPositionChoiceFor, liquidityPositionPoolOf } from '../domain/liquidity-position-choice';
import { PLATFORM_FEE_BPS } from '../platform-fee/policy';
import { assetOf, baseSwap, codeOf, dollarOf, drawnSteps, engineWith, figureOf, jupiterSwap, orcaWorld, portfolioOf, prepare, registerCatalogs, TICK_OF_3000, uniswapWorld, type Change, type PoolWorld, type StoredRun } from './guardian-prepare.test-harness';
import { positionScanCache } from './defi-positions-cache';
import { prepareGuardianWorkflow, type GuardianPrepareResult, type GuardianPrepareSeams } from './guardian-prepare';
import { readExit } from './position-exit-receipt';

type Prepared = Extract<GuardianPrepareResult, { ok: true }>['value'];
const valueOf = (result: GuardianPrepareResult): Prepared => { if (!result.ok) throw new Error(result.code); return result.value; };
const REBALANCE = { kind: 'REBALANCE', range: { kind: 'KEEP_WIDTH' }, slippageBps: 50 } as const satisfies GuardianRecipe;
const percent = (value: string): GuardianRecipe => ({ kind: 'REBALANCE', range: { kind: 'PERCENT', percent: value }, slippageBps: 75 });
const NETWORKS = ['base', 'ethereum', 'arbitrum-one', 'robinhood', 'solana'] as const;
const pairOn = (network: string) => `${network === 'solana' ? 'SOL' : 'WETH'}/${dollarOf(network)}`;
type Seed = { readonly liquidity?: bigint; readonly fees?: boolean };
/** The same wallet and position on whichever network: in range, with or without fees to collect. */
const worldOn = (network: (typeof NETWORKS)[number], { liquidity, fees = true }: Seed = {}): Promise<PoolWorld> => network === 'solana' ? orcaWorld({ ...liquidity ? { liquidity } : {}, ...fees ? { owed: [12_345n, 6_789n] } : { owed: [0n, 0n] } })
  : uniswapWorld(network, { ...liquidity ? { liquidity } : {}, ...fees ? { fees: network === 'ethereum' ? [6_500_000n, 2_100_000_000_000_000n] : [2_100_000_000_000_000n, 6_500_000n] } : {} });
type ReviewToken = { readonly symbol: string; readonly decimals: number; readonly address?: string; readonly mint?: string };
const tokensOf = (record: unknown) => {
  const { review: { token0, token1 } } = record as { review: { token0: ReviewToken; token1: ReviewToken } };
  return [token0, token1].map(({ symbol, decimals, address, mint }) => ({ symbol, decimals, address: address ?? mint! }));
};
function receiptOf({ target: { network, protocol, positionId }, owner, now }: PoolWorld, record: unknown) {
  const [chain, id] = positionId!.split(`:${protocol}:`) as [string, string], read = readExit(record, { protocol: network === 'solana' ? 'ORCA' : 'UNISWAP_V3', chain, positionId: id, owner: owner.address }, now());
  if (read?.state !== 'DELIVERED') throw new Error(String(read?.state));
  return read.receipt;
}
beforeAll(registerCatalogs);
beforeEach(registerCatalogs);
afterEach(() => { vi.unstubAllGlobals(); });
afterAll(resetNetworkCatalogs);

describe('collecting and leaving a position', () => {
  it.each(NETWORKS)('prepares the position\'s own command on %s, which then does what it said', async network => {
    const world = await worldOn(network), collect = valueOf(await prepare(world, { kind: 'COLLECT' })), orca = network === 'solana';
    const view = (await world.seams.positions!(world.owner))[0]!.positions[0]!.liquidity!;
    // The very command the Portfolio builds from the same view: an exit that keeps the Uniswap NFT, and one that closes the Orca position.
    const same = (command: Prepared['command'], action: 'COLLECT' | 'REMOVE' | 'CLOSE') => expect(command).toEqual({ type: 'MANAGE_LIQUIDITY_POSITION', source: 'CHAT', baseRevision: 0, choice: liquidityPositionChoiceFor(view, action, 10_000), pool: liquidityPositionPoolOf(view) });
    same(collect.command, 'COLLECT');
    same(valueOf(await prepare(world, { kind: 'EXIT' })).command, orca ? 'CLOSE' : 'REMOVE');
    expect(collect).toMatchObject({ recipe: 'COLLECT', owner: world.owner, network, stage: { step: 1, of: 1 }, command: { type: 'MANAGE_LIQUIDITY_POSITION', baseRevision: 0, choice: { operation: 'COLLECT', partBps: null, close: false } } });
    expect(collect.steps).toEqual([{ EN: `Collect the fees of ${pairOn(network)}`, PT: `Coletar as taxas de ${pairOn(network)}` }]);
    // Uniswap answers what a collection pays; Orca only says what it recorded.
    expect([collect.figures.map(item => item.kind), collect.limits]).toEqual(orca ? [['ESTIMATE'], ['GUARDIAN_LIMIT_FEES_MAY_BE_MORE', 'GUARDIAN_LIMIT_COSTS_AT_SIMULATE']] : [['EXACT'], ['GUARDIAN_LIMIT_COSTS_AT_SIMULATE']]);
    const before = world.balances(), record = await world.run(collect.command), after = world.balances();
    expect(record).toMatchObject({ verdict: 'RECONCILED' });
    const tokens = tokensOf(record), moved = amountsWords([{ units: orca ? 12_345n : after[0] - before[0], token: tokens[0]! }, { units: after[1] - before[1], token: tokens[1]! }]);
    expect(collect.figures[0]!.value).toEqual(moved);

    const exit = valueOf(await prepare(world, { kind: 'EXIT' }));
    expect(exit).toMatchObject({ recipe: 'EXIT', stage: { step: 1, of: 1 }, command: { type: 'MANAGE_LIQUIDITY_POSITION', choice: { operation: 'EXIT', close: orca } } });
    expect(exit.steps[0]!.EN).toBe(orca ? 'Close SOL/USDC and collect the fees' : `Remove all liquidity from ${pairOn(network)} and collect the fees`);
    expect(exit.limits.includes('GUARDIAN_LIMIT_EMPTY_NFT')).toBe(!orca);
    const left = await world.run(exit.command), { received } = receiptOf(world, left);
    expect(figureOf({ ok: true, value: exit }, 'You get back')).toEqual({ label: { EN: 'You get back', PT: 'Você recebe de volta' }, kind: 'ESTIMATE', value: amountsWords(tokens.map((token, i) => ({ units: received[i]!, token }))) });
    // The emptied Uniswap NFT is not a position any more, and neither is the closed Orca one.
    expect(codeOf(await prepare(world, { kind: 'EXIT' }))).toBe('GUARDIAN_PREPARE_POSITION_NOT_FOUND');
  });
  it('says when there is nothing to collect', async () => {
    for (const network of ['base', 'solana'] as const) { const world = await worldOn(network, { fees: false }); expect(codeOf(await prepare(world, { kind: 'COLLECT' })), network).toBe(network === 'solana' ? 'OK' : 'GUARDIAN_PREPARE_NOTHING_TO_COLLECT'); }
  });
  it.each(['base', 'solana'] as const)('refuses what is not this wallet\'s, was not read, or cannot run here (%s)', async network => {
    const world = await worldOn(network), scans = await world.seams.positions!(world.owner), [scan] = scans, other = network === 'solana' ? 'Uniswap V3' : 'Orca Whirlpools', { chain, protocol } = scan!;
    const from = (change: object) => ({ seams: { positions: async () => [{ ...scan!, ...change }] } }), view = scan!.positions[0]!.liquidity!;
    const asked = async (change: Change) => codeOf(await prepare(world, { kind: 'EXIT' }, change));
    expect(await asked({ target: { positionId: `${chain}:${protocol}:77` } })).toBe('GUARDIAN_PREPARE_POSITION_NOT_FOUND');
    expect(await asked(from({ status: 'PARTIAL', positions: [] }))).toBe('GUARDIAN_PREPARE_POSITION_UNREADABLE');
    expect(await asked(from({ status: 'UNAVAILABLE', positions: [] }))).toBe('GUARDIAN_PREPARE_POSITION_UNREADABLE');
    expect(await asked(from({ status: 'NETWORK_UNAVAILABLE', positions: [] }))).toBe('GUARDIAN_PREPARE_STEP_NOT_ENABLED');
    expect(await asked(from({ positions: [{ ...scan!.positions[0]!, liquidity: undefined }] }))).toBe('GUARDIAN_PREPARE_POSITION_UNREADABLE');
    expect(await asked(from({ positions: [{ ...scan!.positions[0]!, liquidity: { ...view, manageable: { ok: false, reason: 'POOL_NOT_VERIFIED' }, operations: [] } }] }))).toBe('GUARDIAN_PREPARE_POSITION_READ_ONLY');
    // A view of another owner's position is never acted on, whoever put it in the scan.
    expect(await asked(from({ positions: [{ ...scan!.positions[0]!, liquidity: { ...view, ref: { ...view.ref, owner: network === 'solana' ? view.ref.pool : `0x${'7'.repeat(40)}` } } }] }))).toBe('GUARDIAN_PREPARE_POSITION_READ_ONLY');
    for (const target of [{ protocol: other }, { protocol: 'Aave V3' }, { positionId: null }, { positionId: '77' }, { network: network === 'solana' ? 'base' : 'solana' }, { network: 'nowhere' }]) expect(await asked({ target }), JSON.stringify(target)).toBe('GUARDIAN_PREPARE_TARGET_INVALID');
    expect(await asked({ seams: { positions: async () => { throw new Error('POSITION_SCAN_BUSY'); } } })).toBe('GUARDIAN_PREPARE_BUSY');
    expect(await asked({ seams: { positions: async () => { throw new Error('a provider said something'); } } })).toBe('GUARDIAN_PREPARE_POSITION_UNREADABLE');
    const flow = network === 'solana' ? 'orca-liquidity-mainnet' : 'base-liquidity';
    expect(await asked({ seams: { engine: engineWith(() => world.runs, { off: [flow] }) } })).toBe('GUARDIAN_PREPARE_STEP_NOT_ENABLED');
    // Simulate can be on while an owner's wallet may not execute yet.
    expect(await asked({ seams: { engine: engineWith(() => world.runs, { execution: false }) } })).toBe('GUARDIAN_PREPARE_STEP_NOT_ENABLED');
  });
});

describe('a rebalance, step 1 of 2', () => {
  const RANGES = [['KEEP_WIDTH', REBALANCE], ['5%', percent('5')], ['12.5%', percent('12.5')]] as const;
  it.each(NETWORKS.flatMap(network => RANGES.map(([name, recipe]) => [network, name, recipe] as const)))('is only the exit, with the new range beside it (%s, %s)', async (network, _name, recipe) => {
    const world = await worldOn(network), { slippageBps } = recipe as typeof REBALANCE, orca = network === 'solana';
    world.movePrice(3_008);
    const first = valueOf(await prepare(world, recipe));
    expect(first).toMatchObject({ recipe: 'REBALANCE', stage: { step: 1, of: 2 }, network, command: { type: 'MANAGE_LIQUIDITY_POSITION', choice: { operation: 'EXIT', close: orca }, pool: { slippageBps } } });
    expect(first.steps).toHaveLength(1);
    expect(first.limits).toEqual(['GUARDIAN_LIMIT_STEP_2_LATER', ...orca ? [] : ['GUARDIAN_LIMIT_EMPTY_NFT'], 'GUARDIAN_LIMIT_COSTS_AT_SIMULATE']);
    expect(first.figures.map(item => [item.label.EN, item.kind])).toEqual([['Price now', 'EXACT'], ['Current range', 'EXACT'], ['New range', 'ESTIMATE'], ['You get back', 'ESTIMATE'], ['Max price difference', 'EXACT']]);
    // The price is outside the old range and inside the new one, in the direction a person reads it.
    const [price, old, wanted] = first.figures.map(item => item.value.EN.match(/[0-9]+(?:\.[0-9]+)?/g)!.map(Number)) as [number[], number[], number[]];
    expect(price[0]! < old[0]! || price[0]! > old[1]!).toBe(true);
    expect(price[0]! > wanted[0]! && price[0]! < wanted[1]!).toBe(true);
    expect(first.figures[0]!.value).toMatchObject({ EN: expect.stringMatching(/ USD[CG] per (?:WETH|SOL)$/), PT: expect.stringMatching(/ USD[CG] por (?:WETH|SOL)$/) });
  });
  it('is refused, before anything is offered, when any part of step 2 is missing', async () => {
    const world = await worldOn('base'), asked = async (change: Change, recipe: GuardianRecipe = REBALANCE) => codeOf(await prepare(world, recipe, change));
    // Around the price already: moving it would close and open the same range.
    expect(await asked({})).toBe('GUARDIAN_PREPARE_RANGE_UNCHANGED');
    world.movePrice(3_000);
    expect(await asked({})).toBe('OK');
    expect(await asked({ seams: { engine: engineWith(() => world.runs, { off: ['base-swap'] }) } })).toBe('GUARDIAN_PREPARE_STEP_NOT_ENABLED');
    expect(await asked({ seams: { engine: engineWith(() => world.runs, { off: ['base-liquidity'] }) } })).toBe('GUARDIAN_PREPARE_STEP_NOT_ENABLED');
    const without = { ...engineWith(() => world.runs) } as { runs?: unknown };
    delete without.runs;
    expect(await asked({ seams: { engine: without as ReturnType<typeof engineWith> } })).toBe('GUARDIAN_PREPARE_RUNS_UNREADABLE');
    expect(await asked({ seams: { engine: { ...engineWith(() => world.runs), runs: async () => ({ ok: false, code: 'CLOUD_API_UNAVAILABLE' }) } } })).toBe('GUARDIAN_PREPARE_RUNS_UNREADABLE');
    expect(await asked({ seams: { pool: async () => { throw new Error('rpc'); } } })).toBe('GUARDIAN_PREPARE_POOL_UNREADABLE');
    expect(await asked({ seams: { pool: async () => ({ sqrtPrice: 0n, tick: 0 }) } })).toBe('GUARDIAN_PREPARE_POOL_UNREADABLE');
    expect(await asked({ seams: { pool: async () => ({ sqrtPrice: sqrtRatioAtTick(887_000), tick: 887_000 }) } })).toBe('GUARDIAN_PREPARE_RANGE_OUT_OF_BOUNDS');
    const [scan] = await world.seams.positions!(world.owner), position = scan!.positions[0]!, view = position.liquidity!;
    const seen = (liquidity: object) => ({ seams: { positions: async () => [{ ...scan!, positions: [{ ...position, liquidity: { ...view, ...liquidity } }] }] } });
    expect(await asked(seen({ principal: [null, null] }))).toBe('GUARDIAN_PREPARE_POSITION_UNREADABLE');
    // A pool that is not the one its own tokens and fee make: the editor itself does not take the position.
    expect(await asked(seen({ feeTier: 3_000 }))).toBe('GUARDIAN_PREPARE_STEP_UNSUPPORTED');
    expect(await asked(seen({ token1: { ...view.token1, address: `0x${'9'.repeat(40)}` } }))).toBe('GUARDIAN_PREPARE_STEP_UNSUPPORTED');
  });
  it('says that the token list could not be read, and not that the pool is unknown', async () => {
    const world = await uniswapWorld('base', { pair: 'cbBTC' });
    world.movePrice(3_000);
    expect(codeOf(await prepare(world, REBALANCE))).toBe('OK');
    const [scan] = await world.seams.positions!(world.owner), offline = { seams: { positions: async () => [scan!], prepareCatalogs: async () => false } };
    resetNetworkCatalogs();
    expect(codeOf(await prepare(world, REBALANCE, offline))).toBe('GUARDIAN_PREPARE_CATALOG_UNAVAILABLE');
    // Leaving a position needs no list: the position itself says which tokens it holds.
    expect(codeOf(await prepare(world, { kind: 'EXIT' }, offline))).toBe('OK');
  });
  it('is refused for a Stock Token, which can still be collected and left', async () => {
    const world = await uniswapWorld('robinhood', { pair: 'TSLA', fees: [1_000n, 1_000n] }), { address } = assetOf('robinhood', 'TSLA');
    world.movePrice(3_000);
    expect(codeOf(await prepare(world, REBALANCE))).toBe('GUARDIAN_PREPARE_ASSET_UNSUPPORTED');
    for (const kind of ['COLLECT', 'EXIT'] as const) { const { command } = valueOf(await prepare(world, { kind })); expect(command.type === 'MANAGE_LIQUIDITY_POSITION' && [command.pool.token0.address, command.pool.token1.address], kind).toContain(address); }
  });
  it('is refused for the full range, and for amounts too small to make a position', async () => {
    const full = await uniswapWorld('base', { full: true });
    expect(codeOf(await prepare(full, REBALANCE))).toBe('GUARDIAN_PREPARE_RANGE_FULL');
    expect(codeOf(await prepare(full, percent('10')))).toBe('GUARDIAN_PREPARE_RANGE_FULL');
    const crumb = await uniswapWorld('base', { liquidity: 1n });
    crumb.movePrice(3_000);
    expect(codeOf(await prepare(crumb, REBALANCE))).toBe('GUARDIAN_PREPARE_AMOUNT_TOO_SMALL');
  });
  it('is refused on Orca when the pool never opened the new range, or the wallet cannot pay for a position\'s accounts', async () => {
    const far = await orcaWorld();
    far.movePrice(20_032);
    expect(codeOf(await prepare(far, REBALANCE))).toBe('GUARDIAN_PREPARE_RANGE_NOT_OPEN');
    // Above its range the position is all USDC, so the SOL that opens the next one has to be the wallet's.
    const poor = await orcaWorld({ lamports: 4_000_000n });
    poor.movePrice(3_008);
    const refused = await prepare(poor, REBALANCE);
    expect(codeOf(refused)).toBe('GUARDIAN_PREPARE_WALLET_SHORT');
    expect(['Needed', 'In the wallet', 'Missing'].map(label => figureOf(refused, label)!.value.EN)).toEqual(['0.01 SOL', '0.00400001 SOL', '0.00599999 SOL']);
  });
  it('is not offered twice: while its own exit is on the way, step 2 has to wait', async () => {
    for (const network of ['base', 'solana'] as const) {
      const world = await worldOn(network);
      world.movePrice(3_008);
      const first = valueOf(await prepare(world, REBALANCE));
      // A run that was only simulated moved nothing.
      await world.run(first.command, 'SIMULATED');
      expect(codeOf(await prepare(world, REBALANCE)), network).toBe('OK');
      await world.run(first.command, 'SENT');
      expect(codeOf(await prepare(world, REBALANCE)), network).toBe('GUARDIAN_PREPARE_EXIT_PENDING');
    }
  });
});

/** Runs step 1 for real and gives its record. */
async function closed(world: PoolWorld, recipe: GuardianRecipe = REBALANCE, ticks = 3_008) {
  world.movePrice(ticks);
  const record = await world.run(valueOf(await prepare(world, recipe)).command);
  return { record, receipt: receiptOf(world, record) };
}
describe('a rebalance, step 2 of 2', () => {
  it.each(NETWORKS.flatMap(network => [[network, 'above', 3_008], [network, 'below', -3_008]] as const))('is a swap and a new position from exactly what the exit delivered, and opens as it says (%s, %s its range)', async (network, _side, ticks) => {
    const world = await worldOn(network), { receipt } = await closed(world, REBALANCE, ticks), { received } = receipt, result = await prepare(world, REBALANCE);
    const second = valueOf(result), orca = network === 'solana';
    expect(second).toMatchObject({ recipe: 'REBALANCE', stage: { step: 2, of: 2 }, owner: world.owner, network, command: { type: 'ADD_SEQUENCE', baseRevision: 0 } });
    expect(second.limits).toEqual(['GUARDIAN_LIMIT_SWAP_AT_SIMULATE', 'GUARDIAN_LIMIT_LEFTOVERS', 'GUARDIAN_LIMIT_COSTS_AT_SIMULATE']);
    const { steps: [swap, open], steps, paidBy } = drawnSteps(second.command), addresses = [receipt.token0.address, receipt.token1.address] as const;
    const sells = addresses[0] in swap!.takes ? 0 : 1, buys = sells === 0 ? 1 : 0;
    expect(steps.map(step => step.chain)).toEqual([receipt.chain, receipt.chain]);
    expect([swap!.protocols, open!.protocols]).toEqual(orca ? [['jupiter'], ['orca-whirlpools']] : [['uniswap'], ['uniswap-v3']]);
    // The position takes the bought coin from the swap, and only the coin that was kept from the wallet.
    expect(paidBy).toEqual([[1, 0]]);
    expect(Object.keys(open!.takes).sort()).toEqual([...addresses].sort());
    // Out of the wallet: what is sold and what is kept are together no more than what the exit paid in that coin, and the wallet holds more than that.
    const spent = swap!.takes[addresses[sells]]! + open!.takes[addresses[sells]]!;
    expect(spent).toBeLessThanOrEqual(received[sells]);
    expect(world.balances()[sells]).toBeGreaterThan(received[sells]);
    expect(received[sells] - spent).toBeLessThan(orca && sells === 0 ? 20_000_001n : 3n);
    // The range keeps its width around the price; the owner's slippage is in both steps.
    const width = receipt.range.tickUpper - receipt.range.tickLower, { tickLower, tickUpper, slippageBps } = open!.pool!;
    const { tick } = await world.seams.pool!({ chain: receipt.chain, address: receipt.pool });
    expect([tickUpper - tickLower, slippageBps, tickLower <= tick && tick < tickUpper]).toEqual([width, 50, true]);
    expect(Math.abs(tickLower + tickUpper - 2 * tick)).toBeLessThanOrEqual(orca ? 65 : 11);

    // The swap is not part of these doubles: its estimate is put in the wallet, and the position is then opened for real with it and what was kept.
    const bought = (open!.takes[addresses[buys]]! * 10_000n) / 10_050n, tokens = [receipt.token0, receipt.token1];
    const strategy = (units: readonly [bigint, bigint]) => ({ version: 1, action: 'add_liquidity', network, slippageBps, range: { unit: 'tick', lower: String(tickLower), upper: String(tickUpper) },
      ...orca ? {} : { feeTier: 500 }, maxAmounts: Object.fromEntries(tokens.map((token, i) => { const text = units[i]!.toString().padStart(token.decimals + 1, '0'); return [token.symbol, `${text.slice(0, -token.decimals)}.${text.slice(-token.decimals)}`.replace(/0+$/, '').replace(/\.$/, '')]; })) });
    world.swap(sells, swap!.takes[addresses[sells]]!, bought);
    const most = sells === 0 ? [open!.takes[addresses[0]]!, bought] as const : [bought, open!.takes[addresses[1]]!] as const;
    const opened = await world.open(strategy(most)) as { verdict: string; position?: { amount0: string; amount1: string }; observations?: { effects: { depositedA: string; depositedB: string } }[] };
    expect(opened.verdict).toBe('RECONCILED');
    const effects = opened.observations?.at(-1)?.effects, deposit = (effects ? [effects.depositedA, effects.depositedB] : [opened.position!.amount0, opened.position!.amount1]).map(BigInt);
    // Nearly all of both coins goes in: that is what the split is for.
    for (const coin of [0, 1] as const) expect(deposit[coin]! * 1_000n, `${coin}`).toBeGreaterThan(most[coin] * 998n);
    expect(figureOf(result, 'Goes into the position')!.kind).toBe('ESTIMATE');
    expect(codeOf(await prepare(world, REBALANCE))).toBe('GUARDIAN_PREPARE_REOPENED');
  });
  it('says every figure it is made of, the exact ones as exact', async () => {
    const world = await worldOn('base'), { receipt } = await closed(world), result = await prepare(world, REBALANCE), second = valueOf(result), { steps: [swap] } = drawnSteps(second.command);
    expect(second.figures.map(item => [item.label.EN, item.kind])).toEqual([['The exit delivered', 'EXACT'], ['Price now', 'EXACT'], ['New range', 'EXACT'], ['Swapped', 'EXACT'], ['Received from the swap', 'ESTIMATE'], ['Goes into the position', 'ESTIMATE'], ['Stays in the wallet', 'ESTIMATE'], ['Max price difference', 'EXACT']]);
    expect(figureOf(result, 'The exit delivered')!.value).toEqual(amountsWords([{ units: receipt.received[0], token: receipt.token0 }, { units: receipt.received[1], token: receipt.token1 }]));
    expect(figureOf(result, 'Swapped')!.value).toEqual(amountsWords([{ units: swap!.takes[receipt.token1.address]!, token: receipt.token1 }]));
    expect(second.steps[0]!.EN).toMatch(/^Swap ≈ [0-9,.]+ USDC for WETH$/);
    expect(second.steps[1]).toMatchObject({ EN: expect.stringMatching(/^Open WETH\/USDC from [0-9.]+ to [0-9.]+ USDC per WETH$/), PT: expect.stringMatching(/^Abrir WETH\/USDC de [0-9,]+ a [0-9,]+ USDC por WETH$/) });
  });
  it('needs no swap when the exit paid both coins, and then is one step', async () => {
    for (const network of NETWORKS) {
      const world = await worldOn(network), { receipt } = await closed(world, percent('4'), 256), second = valueOf(await prepare(world, percent('4'))), { steps, paidBy } = drawnSteps(second.command);
      expect(second.command.type, network).not.toBe('ADD_SEQUENCE');
      expect([steps.length, paidBy, second.steps.length, second.stage]).toEqual([1, [], 1, { step: 2, of: 2 }]);
      const takes = [steps[0]!.takes[receipt.token0.address]!, steps[0]!.takes[receipt.token1.address]!];
      expect(takes.every((amount, i) => amount <= receipt.received[i]!)).toBe(true);
      expect(second.limits).toEqual(['GUARDIAN_LIMIT_LEFTOVERS', 'GUARDIAN_LIMIT_COSTS_AT_SIMULATE']);
    }
  });
  it('takes FloFi\'s fee into the split, and says it, only while it is collected', async () => {
    const world = await worldOn('base'), { receipt } = await closed(world), free = valueOf(await prepare(world, REBALANCE));
    const result = await prepare(world, REBALANCE, { seams: { feeCollected: true } }), paid = valueOf(result);
    const [without, withFee] = [free, paid].map(item => drawnSteps(item.command).steps), sold = withFee![0]!.takes[receipt.token1.address]!;
    expect(figureOf({ ok: true, value: free }, 'FloFi fee')).toBeNull();
    expect(figureOf(result, 'FloFi fee')).toMatchObject({ kind: 'EXACT', value: amountsWords([{ units: sold * BigInt(PLATFORM_FEE_BPS) / 10_000n, token: receipt.token1 }]) });
    // Part of what is swapped does not reach the other side, so more is sold for the same balance of the two.
    expect(sold).toBeGreaterThan(without![0]!.takes[receipt.token1.address]!);
    expect(withFee![1]!.takes[receipt.token0.address]!).toBeLessThan(without![1]!.takes[receipt.token0.address]!);
  });
  it('is never built from another owner\'s exit, or before this wallet\'s own is reconciled', async () => {
    for (const network of ['base', 'solana'] as const) {
      const world = await worldOn(network), { record } = await closed(world), [run] = world.runs, stranger = network === 'solana' ? ORCA.token1.mint : `0x${'7'.repeat(40)}`;
      const seen = async (change: (copy: Record<string, unknown> & { review: Record<string, unknown> }) => void) => {
        const copy = structuredClone(record) as Parameters<typeof change>[0];
        change(copy);
        return codeOf(await prepare(world, REBALANCE, { seams: { engine: engineWith(() => [{ ...run!, record: copy }]) } }));
      };
      expect(await seen(() => {}), network).toBe('OK');
      // The flows answer whoever knows a run's id: a record that names another wallet is not this one's, whatever listed it.
      expect(await seen(copy => { copy.owner = stranger; copy.review.owner = stranger; }), network).toBe('GUARDIAN_PREPARE_EXIT_NOT_FOUND');
      expect(await seen(copy => { copy.verdict = 'DIVERGENT'; }), network).toBe('GUARDIAN_PREPARE_EXIT_UNPROVEN');
      // An exit from a pool FloFi does not open positions in has no second step here.
      expect(await seen(copy => { const place = (network === 'solana' ? copy.review.pool : copy.review.contracts) as Record<string, unknown>; place[network === 'solana' ? 'address' : 'pool'] = stranger; }), network).toBe('GUARDIAN_PREPARE_POOL_UNSUPPORTED');
      expect(await seen(copy => { copy.verdict = 'PENDING'; const attempt = { state: 'PENDING' }; copy.attempts = [attempt]; copy.attempt = attempt; }), network).toBe('GUARDIAN_PREPARE_EXIT_PENDING');
      expect(codeOf(await prepare(world, REBALANCE, { seams: { engine: engineWith(() => []) } })), network).toBe('GUARDIAN_PREPARE_EXIT_NOT_FOUND');
      expect(codeOf(await prepare(world, REBALANCE, { seams: { engine: engineWith(() => world.runs, { unreadable: true }) } })), network).toBe('GUARDIAN_PREPARE_RUNS_UNREADABLE');
    }
  });
  it('is not built when the last exit proved nothing, even if an earlier one did', async () => {
    const world = await worldOn('base'), { record, receipt } = await closed(world), later = structuredClone(record) as { verdict: string; review: { block: { number: number } } }, [run] = world.runs;
    later.verdict = 'DIVERGENT';
    const both = (block: number) => { later.review.block.number = block; return { seams: { engine: engineWith(() => [run!, { ...run!, runId: 'balp-2', record: structuredClone(later) }]) } }; };
    expect(codeOf(await prepare(world, REBALANCE, both(receipt.at + 5)))).toBe('GUARDIAN_PREPARE_EXIT_UNPROVEN');
    // One that failed before the exit that worked is only the past.
    expect(codeOf(await prepare(world, REBALANCE, both(receipt.at - 1)))).toBe('OK');
  });
  it('is refused when what the exit paid was spent, or the wallet was not read, and says how much is there', async () => {
    const world = await worldOn('base'), { receipt } = await closed(world), { token0, token1, received } = receipt;
    const holding = (first: bigint, second: bigint, partial: readonly string[] = []) => ({ seams: { balances: async () => portfolioOf(world.owner, { base: [{ ...token0, units: first }, { ...token1, units: second }] }, partial) } });
    expect(codeOf(await prepare(world, REBALANCE, holding(received[0], received[1])))).toBe('OK');
    const spent = await prepare(world, REBALANCE, holding(received[0], received[1] - 1n));
    expect(codeOf(spent)).toBe('GUARDIAN_PREPARE_EXIT_SPENT');
    expect([figureOf(spent, 'The exit delivered')?.kind, figureOf(spent, 'In the wallet')?.kind]).toEqual(['EXACT', 'EXACT']);
    // A token that a partial read does not list was not read as zero.
    expect(codeOf(await prepare(world, REBALANCE, holding(0n, received[1], ['base'])))).toBe('GUARDIAN_PREPARE_BALANCE_UNREADABLE');
    expect(codeOf(await prepare(world, REBALANCE, { seams: { balances: async () => { throw new Error('rpc'); } } }))).toBe('GUARDIAN_PREPARE_BALANCE_UNREADABLE');
  });
  /** The rebalance with more runs in the wallet's records than the exit's own. */
  const after = (world: PoolWorld, runs: readonly StoredRun[], seams: GuardianPrepareSeams = {}) => prepare(world, REBALANCE, { seams: { engine: engineWith(() => [...world.runs, ...runs]), ...seams } });
  it.each(['base', 'solana'] as const)('is not built twice: once its swap started, what is in the wallet is not the exit\'s any more (%s)', async network => {
    const world = await worldOn(network), { receipt } = await closed(world), orca = network === 'solana', dollar = orca ? 1 : receipt.token0.symbol === 'USDC' ? 0 : 1, now = world.now();
    const run = (at: number, sells: 'coin' | 'dollar' = 'dollar') => orca ? jupiterSwap(sells === 'dollar' ? 'USDC' : 'SOL', at, now, world.owner.address) : baseSwap(sells === 'dollar' ? 'USDC' : 'WETH', at, now), { SIMULATED, ASKED, SENT, DONE } = await run(receipt.at + 5);
    // The wallet had money of its own before the exit, so what it holds hides what was sold.
    expect(world.balances()[dollar]).toBeGreaterThan(receipt.received[dollar]);
    expect([SIMULATED.status, SENT.status, DONE.status]).toEqual(['SIMULATED', orca ? 'PENDING' : 'HASH', 'RECONCILED']);
    expect(codeOf(await after(world, [SIMULATED]))).toBe('OK');
    // An EVM wallet sends what it was asked itself. FloFi sends a Solana transaction, so an unsigned one never left.
    expect(codeOf(await after(world, [ASKED]))).toBe(orca ? 'OK' : 'GUARDIAN_PREPARE_EXIT_SWAP_UNKNOWN');
    expect(codeOf(await after(world, [SENT]))).toBe('GUARDIAN_PREPARE_EXIT_SWAPPED');
    const refused = await after(world, [DONE]);
    expect([codeOf(refused), figureOf(refused, 'The exit delivered')?.value]).toEqual(['GUARDIAN_PREPARE_EXIT_SWAPPED', amountsWords([{ units: receipt.received[0], token: receipt.token0 }, { units: receipt.received[1], token: receipt.token1 }])]);
    // Either coin of the exit is one too many; one that landed before the exit is only the past.
    expect(codeOf(await after(world, [(await run(receipt.at + 5, 'coin')).DONE]))).toBe('GUARDIAN_PREPARE_EXIT_SWAPPED');
    expect(codeOf(await after(world, [(await run(receipt.at - 1)).DONE]))).toBe('OK');
  });
  it('is not built again a year after its swap was asked and the wallet\'s answer was lost, and says that the result is not known', async () => {
    const world = await worldOn('base'), { receipt } = await closed(world), { ASKED, DONE } = await baseSwap('USDC', receipt.at + 5, world.now()), later = { ...world, now: () => new Date(world.now().getTime() + 365 * 86_400_000) };
    const refused = await after(later, [ASKED]);
    expect([codeOf(refused), figureOf(refused, 'The exit delivered')?.kind]).toEqual(['GUARDIAN_PREPARE_EXIT_SWAP_UNKNOWN', 'EXACT']);
    // One that is known to have sold is said first, and a request that its owner rejected holds nothing back.
    expect(codeOf(await after(later, [ASKED, { ...DONE, runId: 'bas-another' }]))).toBe('GUARDIAN_PREPARE_EXIT_SWAPPED');
    const rejected = structuredClone(ASKED) as unknown as { record: { attempts: { state: string }[] } };
    rejected.record.attempts.at(-1)!.state = 'REJECTED';
    expect(codeOf(await after(later, [rejected as unknown as StoredRun]))).toBe('OK');
    // The same for a swap that has no run of a flow.
    expect(codeOf(await after(later, [], { soldInRuns: async () => 'UNKNOWN' }))).toBe('GUARDIAN_PREPARE_EXIT_SWAP_UNKNOWN');
    expect(codeOf(await after(later, [ASKED], { soldInRuns: async () => true }))).toBe('GUARDIAN_PREPARE_EXIT_SWAPPED');
  });
  it('is not held back by a swap of other coins or of another wallet, and is refused when a swap cannot be read', async () => {
    const world = await worldOn('base'), { receipt } = await closed(world), other = await baseSwap('cbBTC', receipt.at + 5, world.now()), { DONE } = await baseSwap('USDC', receipt.at + 5, world.now());
    for (const run of [other.ASKED, other.SENT, other.DONE]) expect(codeOf(await after(world, [run])), run.status).toBe('OK');
    const stranger = structuredClone(DONE) as unknown as { record: { attempts: { account: string }[] } };
    for (const attempt of stranger.record.attempts) attempt.account = `0x${'7'.repeat(40)}`;
    expect(codeOf(await after(world, [stranger as unknown as StoredRun]))).toBe('OK');
    expect(codeOf(await after(world, [{ ...DONE, record: { format: 'something new' } }]))).toBe('GUARDIAN_PREPARE_RUNS_UNREADABLE');
  });
  it('asks this deployment\'s records for the swaps that have no run of a flow, and does not guess without them', async () => {
    for (const network of ['base', 'solana'] as const) {
      const world = await worldOn(network), { receipt, record } = await closed(world), soldInRuns = vi.fn(async () => true), { observedAt } = (record as { review: { observedAt: string } }).review;
      expect(codeOf(await after(world, [], { soldInRuns })), network).toBe('GUARDIAN_PREPARE_EXIT_SWAPPED');
      expect(soldInRuns.mock.calls).toEqual([[{ owner: world.owner, chain: receipt.chain, coins: [receipt.token0.address, receipt.token1.address], since: new Date(observedAt) }, world.now(), expect.any(Function)]]);
      expect(codeOf(await after(world, [], { soldInRuns: async () => { throw new Error('db'); } })), network).toBe('GUARDIAN_PREPARE_RUNS_UNREADABLE');
      expect(codeOf(await prepareGuardianWorkflow({ owner: world.owner, recipe: REBALANCE, target: world.target, now: world.now(), env: {} }, Object.fromEntries(Object.entries(world.seams).filter(([key]) => key !== 'soldInRuns')))), network).toBe('GUARDIAN_PREPARE_RUNS_UNREADABLE');
    }
  });
  it('finds the exit behind any number of later simulations, and never says that it was not made here when not every run was read', async () => {
    const world = await worldOn('base'), first = valueOf(await prepare(world, { kind: 'COLLECT' }));
    await world.run(first.command, 'SIMULATED');
    const [simulated] = world.runs;
    await closed(world);
    const later = Array.from({ length: 25 }, (_, i): StoredRun => ({ ...simulated!, runId: `balp-later-${i}` })), sentRuns = vi.fn(async ({ flow }: { readonly flow: string }) => ({ all: true, runIds: world.runs.filter(run => run.flow === flow && run !== simulated).map(run => run.runId) }));
    // The engine's own list is the latest 25 of any kind.
    expect(codeOf(await after(world, later))).toBe('GUARDIAN_PREPARE_RUNS_UNREADABLE');
    expect(codeOf(await after(world, later, { sentRuns }))).toBe('OK');
    expect(sentRuns.mock.calls.map(([query]) => query)).toEqual([{ flow: 'base-liquidity', owner: world.owner.address, unsent: ['SIMULATED', 'AUTHORIZED', 'PREPARED'], since: null }, { flow: 'base-swap', owner: world.owner.address, unsent: ['SIMULATED', 'AUTHORIZED'], since: expect.any(Date) }]);
    expect(codeOf(await after(world, later, { sentRuns: async () => ({ runIds: [], all: true }) }))).toBe('GUARDIAN_PREPARE_EXIT_NOT_FOUND');
    // More swaps since the exit than were read: one of them may be the one.
    expect(codeOf(await after(world, [], { sentRuns: async query => ({ ...await sentRuns(query), all: query.flow !== 'base-swap' }) }))).toBe('GUARDIAN_PREPARE_RUNS_UNREADABLE');
  });
  it('waits for a new position that is on its way', async () => {
    for (const network of ['base', 'solana'] as const) {
      const world = await worldOn(network);
      await closed(world);
      const { steps: [, open] } = drawnSteps(valueOf(await prepare(world, REBALANCE)).command), { tickLower, tickUpper } = open!.pool!;
      await world.open({ version: 1, action: 'add_liquidity', network, maxAmounts: network === 'solana' ? { SOL: '0.05', USDC: '1' } : { WETH: '0.001', USDC: '4' }, range: { unit: 'tick', lower: String(tickLower), upper: String(tickUpper) }, ...network === 'solana' ? {} : { feeTier: 500 }, slippageBps: 100 }, 'SENT');
      expect(codeOf(await prepare(world, REBALANCE)), network).toBe('GUARDIAN_PREPARE_REOPEN_PENDING');
    }
  });
  it('keeps out of the position the SOL its own opening costs', async () => {
    // Below its range the position is all SOL, and nearly all the SOL this wallet has came from it.
    const world = await orcaWorld({ lamports: 12_000_000n }), { receipt } = await closed(world, REBALANCE, -3_008), [balance] = world.balances();
    const { steps } = drawnSteps(valueOf(await prepare(world, REBALANCE)).command), sol = ORCA.token0.mint;
    const out = steps.reduce((sum, step) => sum + (step.takes[sol] ?? 0n), 0n);
    expect(balance - receipt.received[0]).toBeLessThan(20_000_000n);
    expect([out < receipt.received[0], balance - out >= 20_000_000n, balance - out < 20_000_010n]).toEqual([true, true, true]);
  });
  it('starts again from step 1 when liquidity went back into the position, and takes in what was left owed elsewhere', async () => {
    const world = await uniswapWorld('base'), id = world.target.positionId!.split(':').at(-1)!;
    await closed(world);
    world.chain.snapshot.positions[id] = { ...world.chain.snapshot.positions[id]!, liquidity: 2_000_000_000_000_000n, tickLower: -TICK_OF_3000 - 1_004, tickUpper: -TICK_OF_3000 + 996 };
    expect(valueOf(await prepare(world, REBALANCE)).stage).toEqual({ step: 1, of: 2 });
    // Emptied in another interface, and not collected: its exit is a receipt of everything it still owed.
    const emptied = await uniswapWorld('base'), own = emptied.target.positionId!.split(':').at(-1)!, held = emptied.chain.snapshot.positions[own]!;
    emptied.chain.snapshot.positions[own] = { ...held, liquidity: 0n, owed0: 10n ** 18n, owed1: 3_000_000_000n };
    emptied.movePrice(3_000);
    const first = valueOf(await prepare(emptied, REBALANCE));
    expect([first.stage, figureOf({ ok: true, value: first }, 'You get back')!.value.EN]).toEqual([{ step: 1, of: 2 }, '1 WETH + 3,000 USDC']);
    expect(receiptOf(emptied, await emptied.run(first.command)).received).toEqual([10n ** 18n, 3_000_000_000n]);
    expect(valueOf(await prepare(emptied, REBALANCE)).stage).toEqual({ step: 2, of: 2 });
  });
});

describe('the wallet as it is now', () => {
  it('is scanned again: what was read before the owner asked is dropped, and what was read since is used', async () => {
    const world = await uniswapWorld('base'), scans = await world.seams.positions!(world.owner), now = world.now(), key = positionsWalletKey(world.owner), seams = { ...world.seams } as Record<string, unknown>;
    delete seams.positions;
    const cached = (startedAt: number) => { positionScanCache.set(key, { read: Promise.resolve(scans as readonly PositionScan[]), soFar: () => scans, startedAt, expires: Date.now() + 30_000 });
      return prepareGuardianWorkflow({ owner: world.owner, recipe: { kind: 'EXIT' }, target: world.target, now, env: {} }, seams); };
    // Every network of this process is off, so a scan made now finds none of them on.
    expect(codeOf(await cached(now.getTime() - 1))).toBe('GUARDIAN_PREPARE_STEP_NOT_ENABLED');
    expect(codeOf(await cached(now.getTime()))).toBe('OK');
    positionScanCache.delete(key);
  });
});

describe('the pool as it is now, read by the deployment itself', () => {
  type Call = { readonly id: unknown; readonly method: string; readonly params: readonly unknown[] };
  /** The network, answered by the double: nothing leaves the process. */
  function network(rpc: (method: string, params: readonly unknown[]) => Promise<unknown>) {
    const asked: string[] = [], answer = async ({ id, method, params }: Call) => { asked.push(method); return { jsonrpc: '2.0', id, result: await rpc(method, params) }; };
    vi.stubGlobal('fetch', async (_url: unknown, init: { readonly body: string }) => { const body = JSON.parse(init.body) as Call | readonly Call[];
      return new Response(JSON.stringify(Array.isArray(body) ? await Promise.all((body as readonly Call[]).map(answer)) : await answer(body as Call)), { headers: { 'content-type': 'application/json' } }); });
    return asked;
  }
  const ask = (world: PoolWorld, env: Readonly<Record<string, string>>) => { const seams = { ...world.seams } as Record<string, unknown>; delete seams.pool; delete seams.rangeOpen;
    return prepareGuardianWorkflow({ owner: world.owner, recipe: REBALANCE, target: world.target, now: world.now(), env: { NODE_ENV: 'development', ...env } }, seams); };
  it('comes through the network\'s own read client, where that network is on', async () => {
    const world = await uniswapWorld('base');
    world.movePrice(3_000);
    const asked = network((method, params) => world.chain.rpc(method, params)), result = await ask(world, { GRYLOO_BASE_MAINNET: 'live' });
    expect(result).toEqual(await prepare(world, REBALANCE));
    expect(asked).toContain('eth_call');
    expect(codeOf(await ask(world, {}))).toBe('GUARDIAN_PREPARE_STEP_NOT_ENABLED');
    // An address with no pool behind it answers with nothing.
    network(async (method, params) => method === 'eth_call' ? '0x' : world.chain.rpc(method, params));
    expect(codeOf(await ask(world, { GRYLOO_BASE_MAINNET: 'live' }))).toBe('GUARDIAN_PREPARE_POOL_UNREADABLE');
  });
  it('is the registered Whirlpool with the accounts of the new range, on Solana', async () => {
    const world = await orcaWorld();
    world.movePrice(3_008);
    const asked = network((method, params) => world.env.rpc(method, [...params])), result = await ask(world, { GRYLOO_ORCA_MAINNET: 'live' });
    expect(result).toEqual(await prepare(world, REBALANCE));
    expect(new Set(asked)).toEqual(new Set(['getMultipleAccounts']));
    expect(codeOf(await ask(world, {}))).toBe('GUARDIAN_PREPARE_STEP_NOT_ENABLED');
    world.movePrice(20_032);
    expect(codeOf(await ask(world, { GRYLOO_ORCA_MAINNET: 'live' }))).toBe('GUARDIAN_PREPARE_RANGE_NOT_OPEN');
  });
});
