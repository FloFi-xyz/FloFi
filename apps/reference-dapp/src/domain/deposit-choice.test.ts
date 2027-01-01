// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-UFA-008 (P01, P02): "put 100 USDC to earn" with no network and no protocol. The markets, the portfolio and the quotes are scripted, and the calls are the ones a provider would send, so nothing here says what a
 * live model understands, what a market pays or what a bridge costs today. Everything between them is the engine: the registry, the planner, the policy, the conversation and the workflow it becomes.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { SemanticWorkflow } from '@defi-workflow-engine/workflow-contracts';
import { workflowCall } from '../server/copilot-agent';
import { dappReviewContext } from '../engine/strategy-engine';
import { decimalOf } from '../engine/workflow-bindings';
import { editorWorkflowStrategy } from '../editor/workflow-strategy';
import { FIXTURE_SOLANA, FIXTURE_USDC, fixtureInput, fixtureRow, fixtureSnapshot } from '../test-utils/portfolio-snapshot-fixture';
import { resetNetworkCatalogs } from './asset-catalogs';
import { placeAsked, answerDeposit, depositAsked, finishAgentTurn, proposeFunding, startTurn, type AgentTurnResult, type CopilotEnvironment } from './copilot-conversation';
import { CopilotSession } from './copilot-session.test-harness';
import { depositQuestion, chooseDeposit, depositMarketIds, depositNotes, type DepositAsk, type DepositChoice } from './deposit-choice';
import { editorReducer } from './editor';
import type { FeeContext, FundingReader } from './funding-plan';
import { initialWorkflow } from './initial-workflow';
import { registerFixtureCatalogs } from './intelligence/intelligence.test-harness';
import { setActiveNetworkScope } from './network-scope';
import type { PortfolioSnapshot, SnapshotInput, SnapshotRowInput } from './portfolio-snapshot';
import { stepAssets } from './workflow-sequence';
import { aaveSupplyExecution, solanaSupplyExecution } from './yield-execution';
import { aaveYieldId, solanaLendingYieldId, type YieldMarket } from './yield-market';

beforeAll(() => { registerFixtureCatalogs(); setActiveNetworkScope('PUBLIC_MAINNET'); });
afterAll(() => { resetNetworkCatalogs(); setActiveNetworkScope(null); });
const context = dappReviewContext(), ARBITRUM_USDC = '0xaf88d065e77c8cc2239327c5edb3a432268e5831', ETHEREUM_USDC = '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48', SOLANA_USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const usdc = (units: string, more: Partial<SnapshotRowInput> = {}) => fixtureRow({ wallet: 0, network: 'base', symbol: 'USDC', address: FIXTURE_USDC, decimals: 6, units, usd: '1', group: 'USDC', ...more } as never);
const eth = (units: string, network = 'base') => fixtureRow({ wallet: 0, network, symbol: 'ETH', address: null, decimals: 18, units, usd: '4000', group: 'ETH' } as never);
const sol = (units: string) => fixtureRow({ wallet: 1, network: 'solana', symbol: 'SOL', address: null, decimals: 9, units, usd: '200', group: 'SOL' } as never);
const ON = { base: usdc, arbitrum: (units: string) => usdc(units, { network: 'arbitrum-one', address: ARBITRUM_USDC } as never), solana: (units: string) => usdc(units, { wallet: 1, network: 'solana', address: SOLANA_USDC } as never) };
/** Coins for the fees of every network, so a test is about the markets unless it takes them away. */
const COINS = [eth('100000000000000000'), eth('100000000000000000', 'arbitrum-one'), eth('100000000000000000', 'ethereum'), sol('1000000000')];
function world(rows: readonly SnapshotRowInput[], more: Partial<SnapshotInput> = {}): PortfolioSnapshot {
  const base = fixtureInput(), at = base.observedAt, on = (wallet: number, network: string) => ({ wallet, network, status: 'COMPLETE' as const, discovery: 'COMPLETE' as const, observedAt: at, code: null });
  return fixtureSnapshot({ wallets: [{ ...base.wallets[0]! }, { namespace: 'solana', address: FIXTURE_SOLANA, verified: true, origin: 'CONNECTED' }], rows, networks: [...['ethereum', 'base', 'arbitrum-one', 'robinhood'].map(network => on(0, network)), on(1, 'solana')], protocols: [], risk: [],
    holds: [0, 1].map(wallet => ({ wallet, code: null, held: [], inTransit: [] })), ...more } as never);
}
const signers = (s: PortfolioSnapshot) => ({ evm: s.wallets[0]!.address, solana: FIXTURE_SOLANA });
const market = (id: string, protocol: string, protocolName: string, network: string, address: string, execution: YieldMarket['execution'], apy: string, more: Partial<YieldMarket> = {}): YieldMarket => ({ id, source: 'FLOFI_ONCHAIN', providerId: null, protocol, protocolName, network, symbol: 'USDC', tokens: [{ address, symbol: 'USDC', verified: true }], address: null,
  category: 'LENDING', note: null, apy, apyBase: apy, apyReward: null, borrowApy: null, apyMean30d: null, tvlUsd: '90000000', tvlBasis: 'SUPPLIED', availableUsd: '20000000', stablecoin: true, outlier: false, observedAt: new Date().toISOString(), retrievedAt: new Date().toISOString(), execution, ...more });
const aave = (network: string, address: string, apy: string, more?: Partial<YieldMarket>) => market(aaveYieldId(network, address), 'aave-v3', 'Aave V3', network, address, aaveSupplyExecution(network, address), apy, more);
const lend = (id: string, protocol: string, name: string, apy: string, more?: Partial<YieldMarket>) => market(solanaLendingYieldId(id), protocol, name, 'solana', SOLANA_USDC, solanaSupplyExecution(id), apy, more);
const BASE = (apy: string, more?: Partial<YieldMarket>) => aave('base', FIXTURE_USDC, apy, more), ARBITRUM = (apy: string, more?: Partial<YieldMarket>) => aave('arbitrum-one', ARBITRUM_USDC, apy, more), ETHEREUM = (apy: string, more?: Partial<YieldMarket>) => aave('ethereum', ETHEREUM_USDC, apy, more);
const KAMINO = (apy: string, more?: Partial<YieldMarket>) => lend('kamino-main-usdc', 'kamino-lend', 'Kamino Lend', apy, more), JUPITER = (apy: string, more?: Partial<YieldMarket>) => lend('jupiter-lend-earn-usdc', 'jupiter-lend', 'Jupiter Lend', apy, more);
/** The wallet deposits in both Solana markets already, so nothing has to be opened there. */
const DEPOSITED = [['kamino-lend', 'KAMINO_OBLIGATION', 'Kamino Lend', 'ObL1gation1111111111111111111111111111111111'], ['jupiter-lend', 'JUPITER_EARN', 'Jupiter Lend', '9BEcn9aPEmhSPbPQeFGjidRiEKki46fVQDyPpSQXPA2D']].map(([slug, kind, protocol, id]) =>
  usdc('5000000', { wallet: 1, network: 'solana', address: SOLANA_USDC, kind: 'SUPPLIED', protocol, positionId: `solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp:${slug}:${kind}:${id}` } as never));
let quotes: string[] = [];
beforeEach(() => { quotes = []; });
/** A provider that keeps `keep` of every 10,000 and says how long it takes. */
const reader = ({ keep = 9_990n, seconds = 20, expiresAt = '2030-01-01T00:00:00.000Z' }: { readonly keep?: bigint; readonly seconds?: number; readonly expiresAt?: string } = {}): FundingReader => async workflow => {
  const node = (workflow as SemanticWorkflow).nodes[0]!, { input, output } = stepAssets(node as never); quotes.push(JSON.stringify(workflow));
  const expected = BigInt(input!.amount) * keep / 10_000n;
  return { workflowHash: '', nodeId: node.nodeId, chain: node.chainId, provider: 'relay', expected: decimalOf(expected, output!.decimals), minimum: decimalOf(expected * 9_990n / 10_000n, output!.decimals), symbol: '', slippageBps: 100, expiresAt,
    bridge: { discovery: { candidates: [{ estimatedDurationSeconds: seconds, fees: [] }] } as never, selected: 0, execution: 'SIMULATION_AND_REVIEW_REQUIRED' } };
};
const FEES: FeeContext = { facts: { gasPrice: { 'eip155:8453': '10000000', 'eip155:42161': '10000000', 'eip155:1': '2000000000' }, circle: [], kora: [], gasless: [], bridges: [] }, prices: { ETH: '4000', SOL: '200' }, requireCoverage: true };
const ask = (more: Partial<DepositAsk> = {}): DepositAsk => ({ asset: 'USDC', amount: { kind: 'TOKEN', value: '100' }, network: null, protocol: null, from: null, days: 90, profile: 'BALANCED', ...more });
const choose = (snapshot: PortfolioSnapshot, markets: readonly YieldMarket[], more: Partial<DepositAsk> = {}, read = reader(), fees = FEES) => chooseDeposit(ask(more), markets, context, snapshot, signers(snapshot), read, fees);
const chosen = (choice: DepositChoice | null) => { if (choice?.kind !== 'CHOSEN') throw new Error(JSON.stringify(choice, (_key, value) => typeof value === 'bigint' ? `${value}` : value)); return choice; };

describe('the markets a deposit can go to', () => {
  it('are the registered ones of that exact asset, by its contract on each network, and only where it was said', () => {
    const all = depositMarketIds({ asset: 'USDC', network: null, protocol: null });
    expect(all.toSorted()).toEqual([BASE('1'), ARBITRUM('1'), ETHEREUM('1'), KAMINO('1'), JUPITER('1')].map(item => item.id).toSorted());
    expect(depositMarketIds({ asset: 'USDC', network: 'solana', protocol: null })).toEqual([KAMINO('1').id, JUPITER('1').id]); expect(depositMarketIds({ asset: 'USDC', network: null, protocol: 'AAVE_V3' })).toHaveLength(3); expect(depositMarketIds({ asset: 'USDC', network: 'base', protocol: 'KAMINO_LEND' })).toEqual([]);
    // USDC.e is another token, and native ether is lent by nobody here.
    expect(depositMarketIds({ asset: 'USDC.e', network: null, protocol: null })).not.toContain(ARBITRUM('1').id); expect(depositMarketIds({ asset: 'ETH', network: null, protocol: null })).toEqual([]);
  });
  it('never include research, a closed market, an unusual or old rate, a full cap, or one that could not pay the deposit back', async () => {
    const snapshot = world([ON.base('500000000'), ...COINS]), good = BASE('3');
    for (const bad of [BASE('9', { execution: { kind: 'RESEARCH_ONLY', reason: 'IDENTITY_UNPROVEN' } }), BASE('9', { execution: { kind: 'CLOSED_NOW', reason: 'RESERVE_FROZEN' } }), BASE('90', { outlier: true }), BASE('9', { observedAt: '2026-01-01T00:00:00.000Z' }), BASE('9', { depositRoom: '99999999' }), BASE('9', { availableUsd: '40.00' }), BASE('9', { mocked: true }), BASE('9', { apy: null })])
      expect(await choose(snapshot, [bad]), JSON.stringify(bad.execution)).toBeNull();
    expect(chosen(await choose(snapshot, [good, { ...KAMINO('50'), id: 'defillama:00000000-0000-0000-0000-000000000000' }])).pick.market.id).toBe(good.id); expect(quotes).toEqual([]);
  });
});

describe('what decides between them', () => {
  it('a higher rate elsewhere does not win while getting there costs more than it earns in the time given, and wins when it does not', async () => {
    const snapshot = world([ON.base('500000000'), ...COINS]), markets = [BASE('4'), ARBITRUM('6')], short = chosen(await choose(snapshot, markets, { days: 7, amount: { kind: 'TOKEN', value: '100' } }, reader({ keep: 9_950n })));
    expect(short.pick.market.network).toBe('base'); expect(short.higher?.market.network).toBe('arbitrum-one'); expect(short.higher!.cost - short.pick.cost).toBeGreaterThan(400_000n);
    expect(depositNotes(short, 'PT').at(-1)).toMatch(/^Aave V3 · Arbitrum One paga 6%, mas custa ≈ US\$\s0,\d+ a mais e só compensa depois de ≈ \d+ dias\.$/);
    // The same markets, a real sum and a year: the difference is 20 dollars for each thousand.
    const large = world([ON.base('60000000000'), ...COINS]), long = chosen(await choose(large, markets, { days: 365, amount: { kind: 'TOKEN', value: '50000' } })); expect(long.pick.market.network).toBe('arbitrum-one'); expect(long.pick.plan!.steps.map(step => step.type)).toEqual(['ADD_ROUTER_BRIDGE', 'ADD_SUPPLY']); expect(long.higher).toBeNull();
  });
  it('the highest rate is not the rule, and neither is the network the money is on: each profile answers its own question', async () => {
    const snapshot = world([ON.base('60000000000'), ...COINS]), markets = [BASE('4'), ARBITRUM('4.6')], of = async (profile: DepositAsk['profile']) => chosen(await choose(snapshot, markets, { days: 365, amount: { kind: 'TOKEN', value: '50000' }, profile })).pick.market.network;
    expect([await of('MAXIMUM_RECEIVED'), await of('LOWEST_COST'), await of('FASTEST'), await of('FEWEST_SIGNATURES'), await of('RELIABILITY_FIRST')]).toEqual(['arbitrum-one', 'base', 'base', 'base', 'base']);
  });
  it('a dearer network costs its gas: the same money on Ethereum and on Base goes to Base at almost the same rate', async () => {
    const snapshot = world([ON.base('500000000'), usdc('500000000', { network: 'ethereum', address: ETHEREUM_USDC } as never), ...COINS]), { pick, compared } = chosen(await choose(snapshot, [ETHEREUM('4.2'), BASE('4')]));
    expect([pick.market.network, compared]).toEqual(['base', 2]); expect(quotes).toEqual([]);
  });
  it('the accounts a first deposit opens on Solana are part of its cost, and nothing once they are there', async () => {
    const markets = [KAMINO('5'), JUPITER('4.9')], first = chosen(await choose(world([ON.solana('500000000'), ...COINS]), markets)), later = chosen(await choose(world([ON.solana('500000000'), ...DEPOSITED, ...COINS]), markets));
    expect(first.pick.market.protocol).toBe('jupiter-lend'); expect(first.higher?.market.protocol).toBe('kamino-lend'); expect(first.higher!.cost).toBeGreaterThan(7_000_000n);
    expect(later.pick.market.protocol).toBe('kamino-lend'); // Eighty cents of FloFi's own fee are in every market of a hundred dollars.
    expect(later.pick.cost).toBeGreaterThan(800_000n); expect(later.pick.cost).toBeLessThan(900_000n);
  });
  it('rewards inside a rate count for what it says and are left out of the careful side', async () => {
    const snapshot = world([ON.solana('50000000000'), ...DEPOSITED, ...COINS]), markets = [KAMINO('5'), JUPITER('5.05', { apyBase: '2' })]; expect(chosen(await choose(snapshot, markets, { amount: { kind: 'TOKEN', value: '40000' }, days: 365 })).pick.market.protocol).toBe('kamino-lend');
  });
});

describe('what was said is kept', () => {
  it('a network, a protocol and where the money is narrow the options, whatever pays more', async () => {
    const snapshot = world([ON.base('500000000'), ON.solana('500000000'), ...DEPOSITED, ...COINS]), markets = [BASE('3'), ARBITRUM('9'), KAMINO('12'), JUPITER('4')];
    expect(chosen(await choose(snapshot, markets, { protocol: 'AAVE_V3', days: 30 })).pick.market.protocol).toBe('aave-v3'); expect(chosen(await choose(snapshot, markets, { network: 'solana' })).pick.market.protocol).toBe('kamino-lend');
    // The money on Base alone: Solana's own balance pays for nothing.
    const from = chosen(await choose(snapshot, [KAMINO('30')], { from: 'base' })); expect(from.pick.plan!.legs.map(leg => leg.from.network)).toEqual(['Base']); expect(from.pick.plan!.direct).toBeNull();
  });
  it('money that is reserved, a coin that is missing, no route and an expired quote leave nothing to choose', async () => {
    const held = { holds: [0, 1].map(wallet => ({ wallet, code: null, held: wallet === 0 ? [{ asset: `base:${FIXTURE_USDC}`, units: '450000000', sent: '0', operations: 1 }] : [], inTransit: [] })) };
    expect(await choose(world([ON.base('500000000'), ...COINS], held), [BASE('4')])).toBeNull(); expect(await choose(world([ON.base('500000000')]), [BASE('4')])).toBeNull();
    expect(await choose(world([ON.base('500000000'), ...COINS]), [KAMINO('40')], {}, async () => null)).toBeNull(); expect(await choose(world([ON.base('500000000'), ...COINS]), [KAMINO('40')], {}, reader({ expiresAt: '2020-01-01T00:00:00.000Z' }))).toBeNull();
    // Without the fees nobody can say that it pays off.
    expect(await choose(world([ON.base('500000000'), ...COINS]), [BASE('4')], {}, reader(), { facts: null, prices: {} })).toBeNull();
  });
});

describe('a deposit on Solana from several balances (P02)', () => {
  it('brings only what is missing, keeps the deposit exact, and is a run that holds the balances', async () => {
    const snapshot = world([ON.solana('40000000'), ON.base('300000000'), ...COINS]), { pick } = chosen(await choose(snapshot, [KAMINO('5')], { days: 365 })), plan = pick.plan!;
    expect(plan.steps.map(step => step.type)).toEqual(['ADD_UNIVERSAL_BRIDGE', 'ADD_CRYPTO_ACTION']); expect(plan.direct).toMatchObject({ units: 40_000_000n, network: 'Solana' }); expect(plan.legs[0]!.minimum).toBeGreaterThanOrEqual(60_000_000n); expect(plan.legs[0]!.from.units).toBeLessThan(63_000_000n);
    expect(plan.ways.at(-1)).toMatchObject({ kind: 'NATIVE', sure: true, coin: 'SOL' }); expect(plan.ways.at(-1)!.asks).toBeGreaterThan(30_000_000n);
    const made = editorReducer({ workflow: initialWorkflow(), error: null }, { type: 'ADD_SEQUENCE', steps: plan.steps, source: 'CHAT', baseRevision: 0, exactLast: true }, context); expect(made.error).toBeNull(); expect(editorWorkflowStrategy(made.workflow)).toMatchObject({ ok: true, funding: true, stepCount: 2 });
  });
  it('is not proposed to a wallet without the SOL its accounts and fee take', async () => { expect(await choose(world([ON.solana('500000000'), ...COINS.slice(0, 3), sol('20000000')]), [KAMINO('5')])).toBeNull(); expect(await choose(world([ON.solana('500000000'), ...DEPOSITED, ...COINS.slice(0, 3), sol('20000000')]), [KAMINO('5')])).not.toBeNull(); });
});

it('asks for few quotes: none where the balance is, none of a market that pays less than it, and each distinct one once', async () => {
  const many = world([ON.base('60000000000'), ON.arbitrum('100000000'), ON.solana('100000000'), ...DEPOSITED, ...COINS]); expect(chosen(await choose(many, [BASE('5'), ARBITRUM('4'), KAMINO('4.5'), JUPITER('5')], { amount: { kind: 'TOKEN', value: '50000' } })).pick.market.network).toBe('base'); expect(quotes).toEqual([]);
  const { pick, compared, partial } = chosen(await choose(many, [BASE('5'), ARBITRUM('6'), KAMINO('9'), JUPITER('8'), ETHEREUM('7')], { amount: { kind: 'TOKEN', value: '50000' }, days: 365 })); expect(pick.market.protocol).toBe('kamino-lend'); expect(new Set(quotes).size).toBe(quotes.length); expect(quotes.length).toBeLessThanOrEqual(24); expect(compared).toBeLessThanOrEqual(4); expect(partial).toBe(true);
});

/** What the web chat does with a message: the model's call, FloFi's question about where, and the market it chose for it. */
class Chat {
  readonly s = new CopilotSession(); constructor(readonly snapshot: PortfolioSnapshot, readonly markets: readonly YieldMarket[], readonly read = reader()) { this.s.walletChainId = 'eip155:8453'; }
  env(): CopilotEnvironment { return { ...this.s.env(), agent: true, surface: 'WEB', sourceReads: true, balanceAnswer: false, interfaceLanguage: undefined as never }; }
  say(text: string, tool: string, args: Record<string, unknown>) {
    const call = workflowCall(tool, JSON.stringify(args), null); if (!call?.ok || call.terminal.kind !== 'INTENT') throw new Error(JSON.stringify(call));
    const start = startTurn(this.s.state, text, this.env()); if (start.kind !== 'REMOTE') throw new Error(start.reply.text); const { intent, typed } = call.terminal;
    return this.settle(finishAgentTurn(start.turn, { ok: true, text: '', intent, lifecycle: null, ...typed ? { typed } : {} }, this.env()));
  }
  deposit(text: string, action: Record<string, unknown> = {}, more: Record<string, unknown> = {}) { return this.say(text, 'propose_workflow_steps', { language: 'PT', actions: [{ type: 'SUPPLY', protocol: null, network: null, asset: 'USDC', amount: '100', beneficiary: null, ...action }], ...more }); }
  pick(text: string) { const start = startTurn(this.s.state, text, this.env()); if (start.kind !== 'LOCAL') throw new Error(`left to the model: ${text}`); return this.settle(start); }
  async settle(given: AgentTurnResult) {
    let out = given; const asked = out.reply.kind === 'CLARIFICATION' ? depositAsked(out.next, this.env()) : null, choice = asked && await chooseDeposit(asked, this.markets, context, this.snapshot, signers(this.snapshot), this.read, FEES);
    if (choice) { out = answerDeposit(out.next, this.env(), choice) ?? out; if (choice.kind === 'CHOSEN' && choice.pick.plan && out.reply.command) out = proposeFunding(out, this.env(), choice.pick.plan) ?? out; }
    this.s.state = out.next; return out.reply;
  }
}
describe('in the chat', () => {
  const markets = [BASE('4.83'), ARBITRUM('5.1'), KAMINO('5.4'), JUPITER('5.2')];
  it('"Coloque 100 USDC para render por 90 dias": one proposal, with where, the rate, what it costs and why', async () => {
    const reply = await new Chat(world([ON.base('500000000'), ...COINS]), markets).deposit('Coloque 100 USDC para render por 90 dias', {}, { horizonDays: 90 });
    expect(reply).toMatchObject({ kind: 'PROPOSAL', command: { type: 'ADD_SUPPLY', input: { amount: '100', network: 'Base' } } }); expect(reply.notes.slice(0, 3)).toEqual(['Onde: Aave V3 · Base · 4,83% ao ano hoje, variável', expect.stringMatching(/^Em 90 dias: rende ≈ US\$\s1,18, com ≈ US\$\s0,8\d de custos para entrar e sair, já com a taxa FloFi$/), expect.stringMatching(/^(?:Kamino Lend · Solana) paga 5,4%, mas .+\.$/)]);
  });
  it('the plan that pays for it takes the place of the deposit, whole, and the exact amount stays', async () => {
    const chat = new Chat(world([ON.base('60000000000'), ...DEPOSITED, ...COINS]), [KAMINO('9'), BASE('3')]), reply = await chat.deposit('Coloque 50000 USDC para render por um ano', { amount: '50000' }, { horizonDays: 365 });
    expect(reply).toMatchObject({ kind: 'PROPOSAL', command: { type: 'ADD_SEQUENCE', exactLast: true, steps: [{ type: 'ADD_UNIVERSAL_BRIDGE' }, { type: 'ADD_CRYPTO_ACTION', input: { amount: '50000', selection: { action: 'supply', protocol: 'kamino-lend', market: 'kamino-main-usdc' } } }] } });
    expect(reply.notes[0]).toBe('Onde: Kamino Lend · Solana · 9% ao ano hoje, variável'); expect(reply.notes).toEqual(expect.arrayContaining(['Assinaturas: pelo menos 2'])); expect(reply.notes.join('\n')).not.toMatch(/undefined|NaN|garanti/i);
  });
  it('no time said, and the answer does not depend on it: taken, with when it has paid for itself', async () => {
    const reply = await new Chat(world([ON.base('500000000'), ...COINS]), [BASE('4.83'), ARBITRUM('4.9')]).deposit('Coloque 100 USDC para render'); expect(reply).toMatchObject({ kind: 'PROPOSAL', command: { type: 'ADD_SUPPLY' } }); expect(reply.notes[1]).toMatch(/^Custos para entrar e sair, já com a taxa FloFi: ≈ US\$\s0,8\d, pagos em ≈ \d+ dias? de rendimento$/);
  });
  it('no time said, and it does: that alone is asked, and each answer leads to its own market', async () => {
    const snapshot = world([ON.base('60000000000'), ...COINS]), both = [BASE('4'), ARBITRUM('6')], first = new Chat(snapshot, both), asked = await first.deposit('Coloque 1000 USDC para render', { amount: '1000' });
    expect(asked).toMatchObject({ kind: 'CLARIFICATION', text: expect.stringMatching(/^Por quanto tempo você quer deixar\? Por menos de ≈ \d+ dias, compensa mais Aave V3 · Base\. Por mais tempo, Aave V3 · Arbitrum One\.$/) }); expect(asked.options).toContain('1 ano'); expect(JSON.stringify(first.s.state.transcript)).not.toMatch(/Arbitrum One\./);
    // Only the person can answer it: nothing is read or quoted again for the same question.
    expect(placeAsked(first.s.state)).toBe(true); expect(await first.pick('1 ano')).toMatchObject({ kind: 'PROPOSAL', command: { type: 'ADD_SEQUENCE', steps: [{ type: 'ADD_ROUTER_BRIDGE' }, { type: 'ADD_SUPPLY', input: { network: 'Arbitrum One' } }] } });
    const second = new Chat(snapshot, both); const [soon] = (await second.deposit('Coloque 1000 USDC para render', { amount: '1000' })).options; expect(await second.pick(soon!)).toMatchObject({ kind: 'PROPOSAL', command: { type: 'ADD_SUPPLY', input: { network: 'Base' } } });
  });
  it('a goal in words takes the same path, and what was named is not chosen again', async () => {
    const chat = new Chat(world([ON.base('500000000'), ...COINS]), markets), goal = (more: Record<string, unknown> = {}) => ({ language: 'PT', goal: { source: { network: null, asset: 'USDC', amount: '100' }, target: { network: null, asset: null, use: 'SUPPLY' }, preference: null, cap: null, recipient: null, liquidity: null, protocol: null, ...more } });
    expect(await chat.say('põe meus 100 USDC para trabalhar', 'plan_workflow_for_goal', goal())).toMatchObject({ kind: 'PROPOSAL', command: { type: 'ADD_SUPPLY', input: { network: 'Base' } } });
    const named = await new Chat(world([ON.base('500000000'), ...COINS]), markets).deposit('Deposite 100 USDC na Aave na Arbitrum', { protocol: 'AAVE_V3', network: 'ARBITRUM' }); expect(named).toMatchObject({ kind: 'PROPOSAL', command: { type: 'ADD_SUPPLY', input: { network: 'Arbitrum One' } } }); expect(named.notes.join()).not.toMatch(/^Onde:/);
  });
  it('says it has the highest rate without saying that it pays when it does not, and names each market of a time that has three', async () => {
    const reply = await new Chat(world([ON.base('500000000'), ON.arbitrum('500000000'), ...COINS]), [BASE('4'), ARBITRUM('3.9')]).deposit('Coloque 1 USDC para render por uma semana', { amount: '1' }, { horizonDays: 7 });
    expect(reply.notes).toEqual(expect.arrayContaining(['Nesse prazo, o rendimento não paga os custos.', 'Entre 2 mercados comparados, tem a maior taxa.']));
    const [short, long, last] = [BASE('4'), ARBITRUM('6'), KAMINO('8')].map(item => ({ market: item }) as never); expect(depositQuestion({ kind: 'HORIZON', at: 55, short: short!, long: long!, last: last!, principal: 1n }, 'PT').text).toBe('Por quanto tempo você quer deixar? Por menos de ≈ 55 dias, compensa mais Aave V3 · Base. Depois disso, Aave V3 · Arbitrum One e, em prazos ainda maiores, Kamino Lend · Solana.');
  });
  it('a wallet whose Kamino account FloFi cannot tell or cannot use is never sent there', async () => {
    const other = usdc('7000000', { wallet: 1, network: 'solana', address: SOLANA_USDC, kind: 'SUPPLIED', protocol: 'Kamino Lend', positionId: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp:kamino-lend:KAMINO_OBLIGATION:Multiply111111111111111111111111111111111111' } as never), rows = [ON.solana('500000000'), ...DEPOSITED, ...COINS];
    expect(chosen(await choose(world(rows), [KAMINO('9'), JUPITER('4')])).pick.market.protocol).toBe('kamino-lend');
    // An empty second account is in no row: only the read of the protocol has it.
    const listed = (accounts: readonly { id: string; usable: boolean }[], status: 'COMPLETE' | 'PARTIAL' = 'COMPLETE') => { const all = world(rows); return { ...all, coverage: { ...all.coverage, protocols: [{ wallet: 1, network: 'solana', protocol: 'Kamino Lend', status, observedAt: null, kamino: { accounts, complete: status === 'COMPLETE', opens: true } }] } }; }, one = { id: 'A', usable: true };
    for (const [snapshot, market] of [[listed([]), 'kamino-lend'], [listed([one]), 'kamino-lend'], [listed([one, { id: 'B', usable: true }]), 'jupiter-lend'], [listed([{ id: 'A', usable: false }]), 'jupiter-lend'], [listed([one], 'PARTIAL'), 'jupiter-lend']] as const) expect(chosen(await choose(snapshot, [KAMINO('9'), JUPITER('4')])).pick.market.protocol).toBe(market);
    for (const more of [other, { ...other, readOnly: true as const }]) expect(chosen(await choose(world([...rows, more]), [KAMINO('9'), JUPITER('4')])).pick.market.protocol).toBe('jupiter-lend');
  });
  it('without a market to choose, the question stands as it was', async () => { expect(await new Chat(world([ON.base('500000000'), ...COINS]), []).deposit('Coloque 100 USDC para render')).toMatchObject({ kind: 'CLARIFICATION' }); });
});
