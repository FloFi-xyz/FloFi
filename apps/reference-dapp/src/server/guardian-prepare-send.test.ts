// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-CLAIM-AND-YIELD-AUTOMATION-001: collected fees sent to Arbitrum as ETH, through the real engine, readers and services on MOCKED chains. The collection of each world is run by its
 * scripted owner, so what step 2 sends is compared with what that collection paid. No network, no real key and no real quote.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { GuardianRecipe } from '../automations/guardian';
import { resetNetworkCatalogs } from '../domain/asset-catalogs';
import { financialRunStatus } from '../domain/financial-run-status';
import type { BuildEstimateResult } from '../domain/build-estimate';
import type { GuardianPrepareResult, GuardianPrepareSeams } from './guardian-prepare';
import { codeOf, engineWith, meteoraWorld, onCanvas, orcaWorld, prepare, registerCatalogs, type Change, type PoolWorld, type StoredRun } from './guardian-prepare.test-harness';
import { bridgedAfter, readExit, type ExitReceipt } from './position-exit-receipt';

const RECIPE = { kind: 'COLLECT_BRIDGE', to: 'arbitrum-one:native' } as const satisfies GuardianRecipe, HOUR = 3_600_000;
const SOL = 'So11111111111111111111111111111111111111112', ARBITRUM = 'eip155:42161';
/** A quote that takes `fee` dollars whatever is sent, with SOL at $150 and ETH at $3,000. */
const quotes = (fee = 0.3, over: (asset: string) => BuildEstimateResult | undefined = () => undefined): NonNullable<GuardianPrepareSeams['bridgeQuote']> => async (workflow, nodeId) => {
  const node = workflow.nodes.find(item => item.nodeId === nodeId)!, paid = node.inputs.find(item => item.kind === 'QUANTITY')!; if (paid.kind !== 'QUANTITY') throw new Error('NOT_A_BRIDGE');
  const native = paid.value.asset.decimals === 9, usd = Number(paid.value.amount) / (native ? 1e9 : 1e6) * (native ? 150 : 1), left = Math.max(0, usd - fee);
  return over(native ? 'SOL' : 'USDC') ?? { ok: true, estimate: { workflowHash: 'h', nodeId, chain: node.chainId, provider: 'Relay', expected: (left / 3_000).toFixed(18), minimum: null, symbol: 'ETH', slippageBps: 100, expiresAt: '2026-12-23T12:01:00.000Z', usd: { input: usd.toFixed(6), output: left.toFixed(6) } as never } };
};
type Prepared = Extract<GuardianPrepareResult, { ok: true }>['value'];
const valueOf = (result: GuardianPrepareResult): Prepared => { if (!result.ok) throw new Error(result.code); return result.value; };
const ask = (world: PoolWorld, { seams, ...change }: Change = {}) => prepare(world, RECIPE, { ...change, seams: { bridgeQuote: quotes(), ...seams } });
const figures = (value: Prepared) => Object.fromEntries(value.figures.map(figure => [figure.label.EN, figure.value.EN]));
const coinOf = (asset: object): string => 'address' in asset ? String(asset.address) : 'NATIVE';
/** What each step of the strategy pays, from where and into what. */
const legs = (value: Prepared) => onCanvas(value.command).nodes.filter(node => node.actionType === 'asset.bridge').map(node => { const paid = node.inputs.find(input => input.kind === 'QUANTITY')!, into = node.inputs.find(input => input.name === 'asset-out')!;
  if (paid.kind !== 'QUANTITY' || into.kind !== 'ASSET') throw new Error('NOT_A_BRIDGE'); return { amount: paid.value.amount, from: paid.value.asset.chainId, coin: coinOf(paid.value.asset), to: into.value.chainId, into: coinOf(into.value) }; });
const receiptOf = (world: PoolWorld, record: unknown): ExitReceipt => { const [chain, positionId] = world.target.positionId!.split(`:${world.target.protocol}:`) as [string, string], read = readExit(record, { protocol: world.target.protocol === 'Orca Whirlpools' ? 'ORCA' : 'METEORA', chain, positionId, owner: world.owner.address }, world.now(), 'COLLECT');
  if (read?.state !== 'DELIVERED') throw new Error(String(read?.state)); return read.receipt; };
/** A run of the bridge as its flow keeps it, of one of the coins a collection paid. */
const bridge = (world: PoolWorld, paid: ExitReceipt, over: object = {}, coin: 'SOL' | 'USDC' = 'USDC'): StoredRun => {
  const record = { format: 'flofi.universal-bridge-run.v1', owner: world.owner.address, verdict: 'PENDING', phase: 'source' in over ? 'DELIVERY_PENDING' : 'AUTHORIZED', authorization: 'a', review: { intent: { amount: paid.received[coin === 'SOL' ? 0 : 1].toString(), sourceChain: paid.chain, destinationChain: ARBITRUM,
    inputAsset: coin === 'SOL' ? { kind: 'NATIVE' } : { kind: 'TOKEN', address: paid.token1.address } } }, attempts: [{ step: 'DEPOSIT', state: 'PENDING' }], source: null, ...over };
  // Listed as the flow lists it, because a run that sent nothing is not read at all.
  return { flow: 'crosschain-universal', runId: `ub-${Math.random()}`, owner: world.owner.address, record, status: financialRunStatus(record as never) };
};
const landed = (paid: ExitReceipt, later = 10) => ({ source: { position: { height: paid.at + later } }, attempts: [{ step: 'DEPOSIT', state: 'CONFIRMED' }] });
beforeAll(registerCatalogs); afterAll(resetNetworkCatalogs);

describe.each([['Meteora', () => meteoraWorld()], ['Orca', () => orcaWorld({ owed: [30_000_000n, 4_000_000n] })]] as const)('fees of a %s position', (name, start) => {
  it('are collected first, with what sending them would bring and cost, and nothing of the principal', async () => {
    const world = await start(), first = valueOf(await ask(world));
    expect(first).toMatchObject({ recipe: 'COLLECT_BRIDGE', stage: { step: 1, of: 2 }, command: { type: 'MANAGE_LIQUIDITY_POSITION', choice: { operation: 'COLLECT', partBps: null, close: false } } });
    expect(first.limits).toContain('GUARDIAN_LIMIT_SEND_LATER'); expect(figures(first)).toMatchObject({ 'Cost of the bridge': '$0.60' }); expect(Object.values(figures(first)).join(' ')).toMatch(/0\.03 SOL.*4 USDC/);
  });
  it('are then sent for exactly what the collection paid, each token by itself, to native ETH on Arbitrum', async () => {
    const world = await start(), record = await world.run(valueOf(await ask(world)).command), paid = receiptOf(world, record), next = valueOf(await ask(world));
    expect(paid.received).toEqual([30_000_000n, 4_000_000n]); expect(next).toMatchObject({ stage: { step: 2, of: 2 } }); expect(next.steps).toHaveLength(2);
    expect(legs(next)).toEqual([{ amount: '30000000', from: paid.chain, coin: 'NATIVE', to: ARBITRUM, into: 'NATIVE' }, { amount: '4000000', from: paid.chain, coin: paid.token1.address, to: ARBITRUM, into: 'NATIVE' }]);
    // The wallet holds far more of both, and none of that is touched.
    expect(world.balances()[0]).toBeGreaterThan(2_000_000_000n); expect(next.limits).toContain('GUARDIAN_LIMIT_SIGN_EACH'); expect(figures(next)).toMatchObject({ 'The collection paid': '0.03 SOL + 4 USDC', 'Goes to the other network': '0.03 SOL + 4 USDC' });
  });
  it('are not sent twice: one on its way or done ends the offer, one that came back whole does not', async () => {
    const world = await start(), paid = receiptOf(world, await world.run(valueOf(await ask(world)).command)), after = async (run: StoredRun) => { world.runs.push(run); const read = await ask(world, {}); world.runs.pop(); return read.ok ? `STEP ${read.value.stage.step}` : read.code; };
    const amount = paid.received[1].toString(), whole = { chainId: paid.chain, token: paid.token1.address, amount };
    expect(await after(bridge(world, paid))).toBe('GUARDIAN_PREPARE_COLLECT_MOVING'); expect(await after(bridge(world, paid, { ...landed(paid) }))).toBe('GUARDIAN_PREPARE_COLLECT_MOVED'); expect(await after(bridge(world, paid, { verdict: 'RECONCILED', ...landed(paid) }, 'SOL'))).toBe('GUARDIAN_PREPARE_COLLECT_MOVED');
    expect(await after(bridge(world, paid, { verdict: 'REFUNDED', ...landed(paid), refund: whole }))).toBe('STEP 2'); expect(await after(bridge(world, paid, { verdict: 'REFUNDED', ...landed(paid), refund: { chainId: ARBITRUM } }))).toBe('GUARDIAN_PREPARE_COLLECT_MOVED');
    const TETHER = 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB';
    // Less than was sent, or in the coin the route had changed it into, is not what was collected: the rest would be the wallet's own.
    for (const refund of [{ ...whole, amount: (paid.received[1] - 1n).toString() }, { ...whole, token: TETHER }, { chainId: paid.chain }, { ...whole, amount: 'x' }]) expect(await after(bridge(world, paid, { verdict: 'REFUNDED', ...landed(paid), refund }))).toBe('GUARDIAN_PREPARE_COLLECT_MOVED');
    for (const token of ['11111111111111111111111111111111', 'So11111111111111111111111111111111111111112']) expect(await after(bridge(world, paid, { verdict: 'REFUNDED', ...landed(paid), refund: { chainId: paid.chain, token, amount: paid.received[0].toString() } }, 'SOL'))).toBe('STEP 2');
    // Another bridge of before carried other money, and one nobody signed carried none.
    expect(await after(bridge(world, paid, { verdict: 'RECONCILED', ...landed(paid, -10) }))).toBe('STEP 2'); expect(await after(bridge(world, paid, { attempts: [] }))).toBe('STEP 2');
  });
});
describe('what stops it', () => {
  it('no fees at all, and none collected that are still to be sent', async () => {
    const world = await meteoraWorld({ fees: [0n, 0n] }); expect(codeOf(await ask(world))).toBe('GUARDIAN_PREPARE_NOTHING_TO_COLLECT');
  });
  it('a bridge that would cost more than half of them, before anything is signed; the token that is worth it goes alone', async () => {
    const world = await meteoraWorld(); expect(codeOf(await ask(world, { seams: { bridgeQuote: quotes(5) } }))).toBe('GUARDIAN_PREPARE_COSTS_TOO_HIGH'); expect(world.runs).toEqual([]);
    const one = await meteoraWorld({ fees: [40_000_000n, 100_000n] }), first = valueOf(await ask(one)); expect(first.limits).toContain('GUARDIAN_LIMIT_PART_STAYS');
    await one.run(first.command); const next = valueOf(await ask(one)); expect(legs(next).map(leg => leg.coin)).toEqual(['NATIVE']); expect(figures(next)).toMatchObject({ 'Goes to the other network': '0.04 SOL' });
  });
  it('an amount no route takes, but not a quote that did not come', async () => {
    const world = await meteoraWorld(), none = (code: string) => ({ seams: { bridgeQuote: quotes(0.3, () => ({ ok: false, code })) } }); for (const code of ['BRIDGE_NO_ROUTE', 'BRIDGE_BELOW_MINIMUM', 'BRIDGE_ABOVE_MAXIMUM', 'BRIDGE_INSUFFICIENT_LIQUIDITY']) expect(codeOf(await ask(world, none(code)))).toBe('GUARDIAN_PREPARE_COSTS_TOO_HIGH');
    const unknown = valueOf(await ask(world, none('BUILD_ESTIMATE_UNAVAILABLE'))); expect(unknown.stage).toEqual({ step: 1, of: 2 }); expect(Object.keys(figures(unknown))).not.toContain('Arrives');
  });
  it('a collection whose result is not known yet, or is not proven', async () => {
    const world = await meteoraWorld(), { command } = valueOf(await ask(world)), sent = await world.run(command, 'SENT'); expect(sent).toBeTruthy(); expect(codeOf(await ask(world))).toBe('GUARDIAN_PREPARE_COLLECT_PENDING');
    const done = await meteoraWorld(), record = structuredClone(await done.run(valueOf(await ask(done)).command)) as { verdict: string }; record.verdict = 'DIVERGENT'; done.runs[0] = { ...done.runs[0]!, record }; expect(codeOf(await ask(done))).toBe('GUARDIAN_PREPARE_COLLECT_UNPROVEN');
  });
  it('no old collection that was never proven, once a later one was, however long ago', async () => {
    const world = await meteoraWorld(), record = structuredClone(await world.run(valueOf(await ask(world)).command)) as { verdict: string }; record.verdict = 'DIVERGENT'; world.runs[0] = { ...world.runs[0]!, record };
    world.env.advance(50); world.env.earn(world.address, 25_000_000n, 3_000_000n); await world.run(valueOf(await prepare(world, { kind: 'COLLECT' })).command); expect(valueOf(await ask(world)).stage.step).toBe(2);
    world.env.advance(50); world.env.earn(world.address, 25_000_000n, 3_000_000n); expect(valueOf(await ask({ ...world, now: () => new Date(world.now().getTime() + 100 * HOUR) })).stage.step).toBe(1);
  });
  it('the money being gone from the wallet: the rest of the balance never stands in for it', async () => {
    const world = await meteoraWorld({ usdc: 1_000_000n }); await world.run(valueOf(await ask(world)).command); world.swap(1, 2_000_000n, 1n); expect(codeOf(await ask(world))).toBe('GUARDIAN_PREPARE_COLLECT_SPENT');
  });
  it('a swap of one of the coins since, whatever ran it', async () => {
    const world = await meteoraWorld(); await world.run(valueOf(await ask(world)).command); expect(codeOf(await ask(world, { seams: { soldInRuns: async () => true } }))).toBe('GUARDIAN_PREPARE_COLLECT_MOVED');
  });
  it('time: what was collected more than 72 hours ago was collected for something else', async () => {
    const world = await meteoraWorld(); await world.run(valueOf(await ask(world)).command); expect(valueOf(await ask({ ...world, now: () => new Date(world.now().getTime() + 71 * HOUR) })).stage.step).toBe(2);
    expect(codeOf(await ask({ ...world, now: () => new Date(world.now().getTime() + 73 * HOUR) }))).toBe('GUARDIAN_PREPARE_NOTHING_TO_COLLECT');
  });
  it('a deployment without the bridge, before the collection is signed', async () => {
    const world = await meteoraWorld(); expect(codeOf(await ask(world, { seams: { engine: engineWith(() => world.runs, { off: ['crosschain-universal'] }) } }))).toBe('GUARDIAN_PREPARE_STEP_NOT_ENABLED');
  });
  it('fees that came after are collected again, and only those are sent then', async () => {
    const world = await meteoraWorld(), paid = receiptOf(world, await world.run(valueOf(await ask(world)).command)); world.runs.push(bridge(world, paid, { verdict: 'RECONCILED', ...landed(paid, 1) }));
    world.env.advance(50); world.env.earn(world.address, 25_000_000n, 3_000_000n); expect(valueOf(await ask(world)).stage.step).toBe(1);
    await world.run(valueOf(await ask(world)).command); expect(legs(valueOf(await ask(world))).map(leg => leg.amount)).toEqual(['25000000', '3000000']);
  });
});
describe('the pool’s other steps on Meteora', () => {
  it('collects and exits, and says that it plans no new range there', async () => {
    const world = await meteoraWorld(), exit = valueOf(await prepare(world, { kind: 'EXIT' })), collect = valueOf(await prepare(world, { kind: 'COLLECT' })); expect(exit.command).toMatchObject({ choice: { operation: 'EXIT', close: true } }); expect(figures(collect)).toMatchObject({}); expect(collect.figures[0]!.kind).toBe('EXACT');
    expect((await prepare(world, { kind: 'REBALANCE', range: { kind: 'KEEP_WIDTH' }, slippageBps: 50 })).ok).toBe(false); expect(await world.run(exit.command)).toMatchObject({ verdict: 'RECONCILED' });
  });
});
describe('a bridge run against what a collection paid', () => {
  it('counts only this owner’s, of one of its coins, from its network', async () => {
    const world = await meteoraWorld(), paid = receiptOf(world, await world.run(valueOf(await ask(world)).command)), of = (over: object) => bridgedAfter({ ...bridge(world, paid).record as object, ...over }, paid), intent = (over: object) => ({ review: { intent: { ...(bridge(world, paid).record as { review: { intent: object } }).review.intent, ...over } } });
    expect(of({})).toBe('PENDING'); for (const other of [{ owner: SOL }, { format: 'x' }, intent({ sourceChain: ARBITRUM }), intent({ inputAsset: { kind: 'TOKEN', address: 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB' } })]) expect(of(other)).toBeNull();
    for (const nothing of [null, 7, [], {}]) expect(bridgedAfter(nothing, paid)).toBeNull();
  });
});
