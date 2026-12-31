// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-CLAIM-AND-YIELD-AUTOMATION-001: collected fees sent to Arbitrum as ETH, through the real engine, readers and services on MOCKED chains. The collection of each world is run by its
 * scripted owner, so what step 2 sends is compared with what that collection paid. No network, no real key and no real quote.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { GuardianRecipe } from '../automations/guardian';
import { resetNetworkCatalogs } from '../domain/asset-catalogs';
import { collectionOfWorkflow } from '../domain/collected-fees';
import { financialRunStatus } from '../domain/financial-run-status';
import type { BuildEstimateResult } from '../domain/build-estimate';
import { emptyPreparedWorkflow, isPreparedWorkflow, preparedCopyId } from '../domain/initial-workflow';
import type { GuardianPrepareResult, GuardianPrepareSeams } from './guardian-prepare';
import { codeOf, engineWith, meteoraWorld, onCanvas, orcaWorld, prepare, registerCatalogs, type Change, type PoolWorld, type StoredRun } from './guardian-prepare.test-harness';
import { bridgedAfter, bridgeSpent, readExit, type ExitReceipt } from './position-exit-receipt';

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
    expect(first.limits).toContain('GUARDIAN_LIMIT_SEND_LATER'); expect(figures(first)).toMatchObject({ 'Cost of the bridge': '$0.30 of $4.50 in SOL + $0.30 of $4.00 in USDC' }); expect(Object.values(figures(first)).join(' ')).toMatch(/0\.03 SOL.*4 USDC/);
  });
  it('are then sent for exactly what the collection paid, each token by itself, to native ETH on Arbitrum', async () => {
    const world = await start(), record = await world.run(valueOf(await ask(world)).command), paid = receiptOf(world, record), next = valueOf(await ask(world));
    expect(paid.received).toEqual([30_000_000n, 4_000_000n]); expect(next).toMatchObject({ stage: { step: 2, of: 2 } }); expect(next.steps).toHaveLength(2);
    expect(legs(next)).toEqual([{ amount: '30000000', from: paid.chain, coin: 'NATIVE', to: ARBITRUM, into: 'NATIVE' }, { amount: '4000000', from: paid.chain, coin: paid.token1.address, to: ARBITRUM, into: 'NATIVE' }]);
    // The wallet holds far more of both, and none of that is touched.
    expect(world.balances()[0]).toBeGreaterThan(2_000_000_000n); expect(next.limits).toContain('GUARDIAN_LIMIT_SIGN_EACH'); expect(figures(next)).toMatchObject({ 'The collection paid': '0.03 SOL + 4 USDC', 'Goes to the other network': '0.03 SOL + 4 USDC' });
  });
  it('are not sent twice: one on its way ends the offer, one that is done leaves only the other coin, one that came back whole takes nothing', async () => {
    const world = await start(), paid = receiptOf(world, await world.run(valueOf(await ask(world)).command)), { collection } = valueOf(await ask(world)), after = async (...runs: StoredRun[]) => { world.runs.push(...runs.map(run => ({ ...run, record: { workflow: emptyPreparedWorkflow(collection), ...run.record as object } }))); const read = await ask(world, {}); world.runs.splice(-runs.length);
      return read.ok ? `STEP ${read.value.stage.step}: ${legs(read.value).map(leg => leg.coin === 'NATIVE' ? 'SOL' : 'USDC').join('+')}` : read.code; };
    const amount = paid.received[1].toString(), whole = { chainId: paid.chain, token: paid.token1.address, amount };
    const MOVED = 'GUARDIAN_PREPARE_COLLECT_MOVED', done = { verdict: 'RECONCILED', ...landed(paid) };
    expect(await after(bridge(world, paid))).toBe('GUARDIAN_PREPARE_COLLECT_MOVING'); expect(await after(bridge(world, paid, landed(paid)))).toBe('STEP 2: SOL'); expect(await after(bridge(world, paid, done, 'SOL'))).toBe('STEP 2: USDC');
    expect(await after(bridge(world, paid, done), bridge(world, paid, done, 'SOL'))).toBe(MOVED); expect(await after(bridge(world, paid, done), bridge(world, paid, {}, 'SOL'))).toBe('GUARDIAN_PREPARE_COLLECT_MOVING');
    expect(await after(bridge(world, paid, { verdict: 'REFUNDED', ...landed(paid), refund: whole }))).toBe('STEP 2: SOL+USDC'); expect(await after(bridge(world, paid, { verdict: 'REFUNDED', ...landed(paid), refund: { chainId: ARBITRUM } }))).toBe('STEP 2: SOL');
    const TETHER = 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB';
    // Less than was sent, or in the coin the route had changed it into, is not what was collected: the rest would be the wallet's own.
    for (const refund of [{ ...whole, amount: (paid.received[1] - 1n).toString() }, { ...whole, token: TETHER }, { chainId: paid.chain }, { ...whole, amount: 'x' }]) expect(await after(bridge(world, paid, { verdict: 'REFUNDED', ...landed(paid), refund }))).toBe('STEP 2: SOL');
    for (const token of ['native', '11111111111111111111111111111111', 'So11111111111111111111111111111111111111112']) expect(await after(bridge(world, paid, { verdict: 'REFUNDED', ...landed(paid), refund: { chainId: paid.chain, token, amount: paid.received[0].toString() } }, 'SOL'))).toBe('STEP 2: SOL+USDC');
    // Another bridge of before carried other money, and one nobody signed carried none.
    expect(await after(bridge(world, paid, { verdict: 'RECONCILED', ...landed(paid, -10) }))).toBe('STEP 2: SOL+USDC'); expect(await after(bridge(world, paid, { attempts: [] }))).toBe('STEP 2: SOL+USDC');
  });
  it('name the collection they are of: the bridge of another one, of the same coins, takes nothing from it, and one that names none may be of it', async () => {
    const world = await start(), paid = receiptOf(world, await world.run(valueOf(await ask(world)).command)), first = valueOf(await ask(world)), again = valueOf(await ask(world)), { collection } = first;
    // The same offer read twice (two tabs) is the same collection; it says nothing of what was collected.
    expect(collection).toMatch(/^[0-9a-f]{32}$/); expect(again.collection).toBe(collection);
    const of = (key?: string) => ({ verdict: 'RECONCILED', ...landed(paid), workflow: emptyPreparedWorkflow(key) }), after = async (over: object) => { world.runs.push(bridge(world, paid, over)); const read = valueOf(await ask(world)); world.runs.pop(); return legs(read).length; };
    expect(await after(of('0'.repeat(32)))).toBe(2); expect(await after(of(collection))).toBe(1);
    // One that names none (made by hand, or before this) can have the other coin among its next steps, which nothing would hold: it ends the offer of both.
    for (const nameless of [of(), { ...of(), workflow: undefined }]) { world.runs.push(bridge(world, paid, nameless)); expect(codeOf(await ask(world))).toBe('GUARDIAN_PREPARE_COLLECT_MOVED'); world.runs.pop(); }
    // Also while it is on its way, and wherever the workflow was copied to.
    world.runs.push(bridge(world, paid, { ...of('0'.repeat(32)), verdict: 'PENDING', source: null, attempts: [{ step: 'DEPOSIT', state: 'PENDING' }] })); expect(valueOf(await ask(world)).stage.step).toBe(2); world.runs.pop();
    const { workflowId } = emptyPreparedWorkflow(collection); for (const id of [workflowId, preparedCopyId('workflow-copy-1', workflowId), preparedCopyId(preparedCopyId('workflow-copy-1', workflowId), workflowId)]) { expect(collectionOfWorkflow({ workflowId: id })).toBe(collection); expect(isPreparedWorkflow({ workflowId: id })).toBe(true); expect(id.length).toBeLessThanOrEqual(128); }
    for (const other of [emptyPreparedWorkflow().workflowId, preparedCopyId('workflow-copy-1'), 'workflow-local', `wfr-${collection}`, undefined]) expect(collectionOfWorkflow({ workflowId: other })).toBeNull();
  });
  it('a request the wallet never answered lets go of them once nothing of it can be sent any more, and an unknown result never does', async () => {
    const world = await start(), paid = receiptOf(world, await world.run(valueOf(await ask(world)).command)), expiresAt = world.now().toISOString(), over = (attempt: object) => { const run = bridge(world, paid), record = run.record as { review: object };
      return { ...record, review: { ...record.review, expiresAt }, attempts: [{ step: 'DEPOSIT', ecosystem: 'SOLANA', transactionHash: null, ...attempt }] }; }, at = (minutes: number) => new Date(world.now().getTime() + minutes * 60_000);
    expect(bridgeSpent(over({ state: 'PREPARED' }), at(9))).toBe('PENDING'); expect(bridgeSpent(over({ state: 'PREPARED' }), at(11))).toBeNull();
    for (const attempt of [{ state: 'SUBMITTING' }, { state: 'SUBMISSION_RESULT_UNKNOWN' }, { state: 'PENDING' }, { state: 'PREPARED', ecosystem: 'EVM' }, { state: 'PREPARED', transactionHash: 'sig' }]) expect(bridgeSpent(over(attempt), at(100_000))).toBe('PENDING');
    for (const state of ['CANCELLED', 'NOT_FOUND', 'REVERTED']) expect(bridgeSpent(over({ state }), at(0))).toBeNull();
  });
});
describe('what stops it', () => {
  it('no fees at all, and none collected that are still to be sent', async () => {
    const world = await meteoraWorld({ fees: [0n, 0n] }); expect(codeOf(await ask(world))).toBe('GUARDIAN_PREPARE_NOTHING_TO_COLLECT');
  });
  it('no share of them: what sending costs is shown for each token, before the collection and before the bridges, and its owner decides', async () => {
    const world = await meteoraWorld(), dear = { seams: { bridgeQuote: quotes(3.8) } }, cost = { 'Cost of the bridge': '$3.80 of $4.50 in SOL + $3.80 of $4.00 in USDC' }, first = valueOf(await ask(world, dear)); expect(figures(first)).toMatchObject(cost);
    await world.run(first.command); const next = valueOf(await ask(world, dear)); expect(legs(next)).toHaveLength(2); expect(figures(next)).toMatchObject(cost); expect(next.limits).not.toContain('GUARDIAN_LIMIT_BRIDGE');
    expect(next.figures.find(figure => figure.label.PT === 'Custo da ponte')?.value.PT).toBe('US$ 3,80 de US$ 4,50 em SOL + US$ 3,80 de US$ 4,00 em USDC');
    // What is not known is not said, and never as zero.
    const unpriced = quotes(0.3, () => ({ ok: true, estimate: { expected: '0.001', symbol: 'ETH' } as never })); const blind = valueOf(await ask(world, { seams: { bridgeQuote: unpriced } })); expect(Object.keys(figures(blind))).not.toContain('Cost of the bridge'); expect(blind.limits).toContain('GUARDIAN_LIMIT_BRIDGE');
  });
  it('one token that no bridge takes stays, and the other goes alone; it never holds back the fees earned after', async () => {
    const alone = quotes(0.3, asset => asset === 'USDC' ? { ok: false, code: 'BRIDGE_BELOW_MINIMUM' } : undefined), one = await meteoraWorld({ fees: [40_000_000n, 100_000n] }), first = valueOf(await ask(one, { seams: { bridgeQuote: alone } })); expect(first.limits).toContain('GUARDIAN_LIMIT_PART_STAYS');
    const paid = receiptOf(one, await one.run(first.command)), next = valueOf(await ask(one, { seams: { bridgeQuote: alone } })); expect(legs(next).map(leg => leg.coin)).toEqual(['NATIVE']); expect(figures(next)).toMatchObject({ 'Goes to the other network': '0.04 SOL', 'Cost of the bridge': '$0.30 of $6.00' });
    one.runs.push(bridge(one, paid, { verdict: 'RECONCILED', ...landed(paid, 1), workflow: emptyPreparedWorkflow(next.collection) }, 'SOL')); expect(codeOf(await ask(one, { seams: { bridgeQuote: alone } }))).toBe('GUARDIAN_PREPARE_SEND_NO_ROUTE');
    one.env.advance(50); one.env.earn(one.address, 25_000_000n, 100_000n); expect(valueOf(await ask(one, { seams: { bridgeQuote: alone } })).stage.step).toBe(1);
    // With a bridge that takes it, what is left of the last collection comes first.
    expect(valueOf(await ask(one))).toMatchObject({ stage: { step: 2 }, collection: next.collection });
  });
  it('an amount no route takes, but not a quote that did not come', async () => {
    const world = await meteoraWorld(), none = (code: string) => ({ seams: { bridgeQuote: quotes(0.3, () => ({ ok: false, code })) } }); for (const code of ['BRIDGE_NO_ROUTE', 'BRIDGE_BELOW_MINIMUM', 'BRIDGE_ABOVE_MAXIMUM', 'BRIDGE_INSUFFICIENT_LIQUIDITY']) expect(codeOf(await ask(world, none(code)))).toBe('GUARDIAN_PREPARE_SEND_NO_ROUTE');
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
    const world = await meteoraWorld({ usdc: 1_000_000n }); await world.run(valueOf(await ask(world)).command); world.swap(1, 2_000_000n, 1n);
    const rest = valueOf(await ask(world)); expect(legs(rest)).toMatchObject([{ coin: 'NATIVE', amount: '30000000' }]); expect(rest.limits).toContain('GUARDIAN_LIMIT_REST_USED');
    const single = await meteoraWorld({ fees: [0n, 4_000_000n] }); await single.run(valueOf(await ask(single)).command); const only = valueOf(await ask(single)); expect(legs(only)).toMatchObject([{ amount: '4000000' }]); expect(only.limits).not.toContain('GUARDIAN_LIMIT_REST_USED');
    const dry = await meteoraWorld({ usdc: 1_000_000n, fees: [0n, 4_000_000n] }); await dry.run(valueOf(await ask(dry)).command); dry.swap(1, 2_000_000n, 1n); expect(codeOf(await ask(dry))).toBe('GUARDIAN_PREPARE_COLLECT_SPENT');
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
    const world = await meteoraWorld(), paid = receiptOf(world, await world.run(valueOf(await ask(world)).command)); world.runs.push(bridge(world, paid, { verdict: 'RECONCILED', ...landed(paid, 1) }), bridge(world, paid, { verdict: 'RECONCILED', ...landed(paid, 1) }, 'SOL'));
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
    const world = await meteoraWorld(), paid = receiptOf(world, await world.run(valueOf(await ask(world)).command)), of = (over: object) => bridgedAfter({ ...bridge(world, paid).record as object, ...over }, paid, world.now(), 'a'.repeat(32)), intent = (over: object) => ({ review: { intent: { ...(bridge(world, paid).record as { review: { intent: object } }).review.intent, ...over } } });
    expect(of({})).toBe('PENDING'); for (const other of [{ owner: SOL }, { format: 'x' }, intent({ sourceChain: ARBITRUM }), intent({ inputAsset: { kind: 'TOKEN', address: 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB' } })]) expect(of(other)).toBeNull();
    for (const nothing of [null, 7, [], {}]) expect(bridgedAfter(nothing, paid, world.now(), 'a'.repeat(32))).toBeNull();
  });
});
