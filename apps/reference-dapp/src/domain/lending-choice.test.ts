// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-UFA-008 (P03, P04): a loan, a repayment, a withdrawal and a pool that did not say where. Invented positions, added up by the real snapshot builder, and the calls a provider would send: what is proven is which
 * position FloFi takes, when it asks, and that nothing else is touched.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { workflowCall } from '../server/copilot-agent';
import { dappReviewContext } from '../engine/strategy-engine';
import { decimalOf } from '../engine/workflow-bindings';
import type { SemanticWorkflow } from '@defi-workflow-engine/workflow-contracts';
import { FIXTURE_SOLANA, FIXTURE_USDC, fixtureInput, fixtureRow, fixtureSnapshot } from '../test-utils/portfolio-snapshot-fixture';
import { resetNetworkCatalogs } from './asset-catalogs';
import { answerLoan, answerPool, finishAgentTurn, loanAsked, optionChosen, poolAsked, proposeFunding, startTurn, type AgentTurnResult, type CopilotEnvironment } from './copilot-conversation';
import { CopilotSession } from './copilot-session.test-harness';
import { fundSpend, type FeeContext, type FundingReader } from './funding-plan';
import { registerFixtureCatalogs } from './intelligence/intelligence.test-harness';
import type { CopilotLendingFacts } from './solana-lending-copilot';
import { chooseLoan, loanMarketIds, loanNotes, loanOptions, loanPlaces, loanRefusal, type LoanAsk } from './lending-choice';
import { setActiveNetworkScope } from './network-scope';
import { poolNetworks } from './pool-choice';
import type { PortfolioSnapshot, SnapshotInput, SnapshotRowInput } from './portfolio-snapshot';
import { stepAssets } from './workflow-sequence';
import { aaveYieldId, solanaLendingYieldId, type YieldMarket } from './yield-market';

beforeAll(() => { registerFixtureCatalogs(); setActiveNetworkScope('PUBLIC_MAINNET'); });
afterAll(() => { resetNetworkCatalogs(); setActiveNetworkScope(null); });
const context = dappReviewContext(), ARBITRUM_USDC = '0xaf88d065e77c8cc2239327c5edb3a432268e5831', SOLANA_USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', WETH = '0x4200000000000000000000000000000000000006', ARBITRUM_WETH = '0x82af49447d8a07e3bd95bd0d56f35241523fbab1';
const CHAINS: Readonly<Record<string, string>> = { base: 'eip155:8453', 'arbitrum-one': 'eip155:42161', solana: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp' }, DOLLARS: Readonly<Record<string, string>> = { base: FIXTURE_USDC, 'arbitrum-one': ARBITRUM_USDC, solana: SOLANA_USDC };
const row = (more: Record<string, unknown>) => fixtureRow({ wallet: more.network === 'solana' ? 1 : 0, network: 'base', decimals: 6, usd: '1', ...more } as never);
const usdc = (network: string, units: string, more: Record<string, unknown> = {}) => row({ network, symbol: 'USDC', address: DOLLARS[network], units, group: 'USDC', ...more });
const aave = (network: string) => ({ protocol: 'Aave V3', positionId: `${CHAINS[network]}:Aave V3` }), OBLIGATION = 'GrDMoeqMLFjeXQ24H56S1RLgT4R76jsuWCd6SvXyGPQ5', kamino = { protocol: 'Kamino Lend', positionId: `${CHAINS.solana}:kamino-lend:KAMINO_OBLIGATION:${OBLIGATION}` };
const VAULT = '7YttLkHDoNj9wyDur5pM1ejNaAvT9X4eqaYcHQqtj2G5', vault = { protocol: 'Jupiter Lend', positionId: `${CHAINS.solana}:jupiter-lend:JUPITER_VAULT:${VAULT}` }, EARN = { protocol: 'Jupiter Lend', positionId: `${CHAINS.solana}:jupiter-lend:JUPITER_EARN:9BEcn9aPEmhSPbPQeFGjidRiEKki46fVQDyPpSQXPA2D` };
const weth = (network: string, units: string, more: Record<string, unknown> = {}) => row({ network, symbol: 'WETH', address: network === 'base' ? WETH : ARBITRUM_WETH, decimals: 18, units, usd: '4000', group: 'WETH', ...more }), sol = (units: string, more: Record<string, unknown> = {}) => row({ network: 'solana', symbol: 'SOL', address: null, decimals: 9, units, usd: '200', group: 'SOL', ...more });
const COINS = [...['base', 'arbitrum-one'].map(network => row({ network, symbol: 'ETH', address: null, decimals: 18, units: '100000000000000000', usd: '4000', group: 'ETH' })), sol('1000000000')];
const risk = (network: string, positionId: string, protocol: string, ltvBps: number, liquidationLtvBps: number) => ({ wallet: network === 'solana' ? 1 : 0, network, protocol, positionId, healthFactor: null, ltvBps, liquidationLtvBps });
function world(rows: readonly SnapshotRowInput[], more: Partial<SnapshotInput> = {}): PortfolioSnapshot {
  const base = fixtureInput(), at = base.observedAt, on = (wallet: number, network: string) => ({ wallet, network, status: 'COMPLETE' as const, discovery: 'COMPLETE' as const, observedAt: at, code: null });
  return fixtureSnapshot({ wallets: [{ ...base.wallets[0]! }, { namespace: 'solana', address: FIXTURE_SOLANA, verified: true, origin: 'CONNECTED' }], rows, networks: [...['ethereum', 'base', 'arbitrum-one', 'robinhood'].map(network => on(0, network)), on(1, 'solana')], protocols: [], risk: [], holds: [0, 1].map(wallet => ({ wallet, code: null, held: [], inTransit: [] })), ...more } as never);
}
const signers = (s: PortfolioSnapshot) => ({ evm: s.wallets[0]!.address, solana: FIXTURE_SOLANA });
const FEES: FeeContext = { facts: { gasPrice: { 'eip155:8453': '10000000', 'eip155:42161': '10000000', 'eip155:1': '2000000000' }, circle: [], kora: [], gasless: [], bridges: [] }, prices: { ETH: '4000', SOL: '200' }, requireCoverage: true };
const rate = (id: string, borrowApy: string | null, availableUsd = '9000000', closed: string | null = null): YieldMarket => ({ id, borrowApy, availableUsd, execution: closed ? { kind: 'CLOSED_NOW', reason: closed } : { kind: 'EXECUTABLE' } } as YieldMarket), BASE = aaveYieldId('base', FIXTURE_USDC), ARBITRUM = aaveYieldId('arbitrum-one', ARBITRUM_USDC), KAMINO = solanaLendingYieldId('kamino-main-usdc');
const ask = (action: LoanAsk['action'], more: Partial<LoanAsk> = {}): LoanAsk => ({ action, asset: 'USDC', amount: '100', network: null, protocol: null, profile: 'BALANCED', ...more });
const choose = (asked: LoanAsk, snapshot: PortfolioSnapshot, markets: readonly YieldMarket[] = []) => chooseLoan(asked, loanPlaces(asked, snapshot, signers(snapshot)), markets, snapshot, signers(snapshot), FEES);

describe('which debt is repaid', () => {
  it('the only one of that asset, with its market and its own address; a debt in another token, or of another wallet, is not one', () => {
    const snapshot = world([usdc('solana', '120500000', { kind: 'DEBT', ...kamino }), sol('9000000000', { kind: 'SUPPLIED', ...kamino }), weth('base', '1000000000000000000', { kind: 'DEBT', ...aave('base') }), ...COINS]);
    expect(choose(ask('REPAY'), snapshot)).toMatchObject({ kind: 'ONE', place: { network: 'solana', protocol: 'kamino-lend', marketId: 'kamino-main-usdc', position: OBLIGATION, units: 120_500_000n } });
    expect(choose(ask('REPAY', { asset: 'USDT' }), snapshot)).toEqual({ kind: 'NONE', why: 'NO_DEBT' }); expect(chooseLoan(ask('REPAY'), loanPlaces(ask('REPAY'), snapshot, { evm: null, solana: null }), [], snapshot, { evm: null, solana: null }, FEES)).toEqual({ kind: 'NONE', why: 'NO_DEBT' });
  });
  it('several are asked about, a network or a protocol that was said leaves one, and a vault is known by its debt', () => {
    const snapshot = world([usdc('solana', '120000000', { kind: 'DEBT', ...vault }), sol('9000000000', { kind: 'SUPPLIED', ...vault }), usdc('base', '300000000', { kind: 'DEBT', ...aave('base') }), usdc('arbitrum-one', '40000000', { kind: 'DEBT', ...aave('arbitrum-one') }), ...COINS]);
    expect(choose(ask('REPAY', { amount: '30' }), snapshot)).toMatchObject({ kind: 'SEVERAL', places: [{ protocol: 'jupiter-lend' }, { network: 'base' }, { network: 'arbitrum-one' }] });
    // More than one of them owes is not of that one.
    expect(choose(ask('REPAY'), snapshot)).toMatchObject({ kind: 'SEVERAL', places: [{ protocol: 'jupiter-lend' }, { network: 'base' }] }); expect(choose(ask('REPAY', { network: 'base' }), snapshot)).toMatchObject({ kind: 'ONE', place: { network: 'base', protocol: 'aave-v3', marketId: null, position: null } });
    expect(choose(ask('REPAY', { protocol: 'JUPITER_LEND' }), snapshot)).toMatchObject({ kind: 'ONE', place: { marketId: 'jupiter-lend-vault-1', position: VAULT } });
  });
  it('a protocol nobody read is never "no debt"', () => {
    const gap = { protocols: [{ wallet: 0, network: 'base', protocol: 'Aave V3', status: 'UNAVAILABLE', observedAt: null, lending: true, gap: 'MISSING' }] as never }; expect(choose(ask('REPAY'), world([...COINS], gap))).toBeNull();
    expect(choose(ask('REPAY'), world([usdc('solana', '120000000', { kind: 'DEBT', ...kamino }), ...COINS], gap))).toMatchObject({ kind: 'ONE', partial: true });
  });
});
describe('which deposit is withdrawn', () => {
  it('the one that holds the asset, with what the market can give now and the debt it backs; nothing of a wallet is one', () => {
    const snapshot = world([usdc('base', '900000000', { kind: 'SUPPLIED', ...aave('base') }), weth('base', '10000000000000000', { kind: 'DEBT', ...aave('base') }), usdc('base', '5000000000'), ...COINS]), asked = ask('WITHDRAW');
    expect(loanMarketIds(asked, loanPlaces(asked, snapshot, signers(snapshot)))).toEqual([BASE]); expect(choose(asked, snapshot, [rate(BASE, null, '40.00')])).toMatchObject({ kind: 'ONE', short: '40.00', place: { network: 'base', backsDebt: true, units: 900_000_000n } }); expect(choose(asked, world([usdc('base', '5000000000'), ...COINS]))).toEqual({ kind: 'NONE', why: 'NO_DEPOSIT' });
  });
  it('a deposit of Earn and the collateral of a loan of the same token are two answers', () => {
    const snapshot = world([usdc('solana', '50000000', { kind: 'SUPPLIED', collateral: false, ...EARN }), usdc('solana', '70000000', { kind: 'SUPPLIED', ...kamino }), ...COINS]); expect(choose(ask('WITHDRAW', { amount: '20' }), snapshot)).toMatchObject({ kind: 'SEVERAL', places: [{ marketId: 'jupiter-lend-earn-usdc', position: null }, { marketId: 'kamino-main-usdc', position: OBLIGATION }] });
  });
});
describe('what a position on its own says', () => {
  const borrow = ask('BORROW'), deposit = (network: string, units = '1000000000000000000') => weth(network, units, { kind: 'SUPPLIED', ...aave(network) });
  it('the limit of another wallet of the account is not this one\'s, and one that was not read is said and never compared', () => {
    const base = world([deposit('base'), ...COINS]), third = { namespace: 'eip155', address: '0x9999999999999999999999999999999999999999', verified: true, origin: 'LINKED' } as never;
    const both = { ...base, wallets: [...base.wallets, third], risk: [{ ...risk('base', aave('base').positionId, 'Aave V3', 3_000, 9_500), wallet: 2 }] as never } as PortfolioSnapshot;
    expect(choose(ask('BORROW', { amount: '1900' }), both, [rate(BASE, '5')])).toMatchObject({ kind: 'ONE', place: { use: null, floor: 4_750 } });
    expect(loanNotes(choose(borrow, base, [rate(BASE, '5')]) as never, 'BORROW', 'PT')).toContain('Não deu para comparar com o limite de liquidação agora: a simulação confere antes de você assinar.');
    // Half of all it is worth can never be passed, whatever its limit is.
    expect(choose(ask('BORROW', { amount: '2001' }), base, [rate(BASE, '5')])).toEqual({ kind: 'NONE', why: 'COLLATERAL_SHORT' });
    expect(choose(borrow, world([deposit('base'), deposit('arbitrum-one'), ...COINS]), [rate(BASE, '7'), rate(ARBITRUM, '4')])).toMatchObject({ kind: 'SEVERAL' });
  });
  it('a vault that owes nothing still is the vault it is', () => {
    const second = world([sol('9000000000', { kind: 'SUPPLIED', ...vault }), row({ network: 'solana', symbol: 'USDT', address: 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB', units: '0', group: 'USDT', kind: 'DEBT', ...vault }), ...COINS]);
    expect(choose(borrow, second)).toEqual({ kind: 'NONE', why: 'NO_COLLATERAL' }); expect(choose(ask('BORROW', { asset: 'USDT' }), second)).toMatchObject({ kind: 'ONE', place: { marketId: 'jupiter-lend-vault-2', position: VAULT } }); expect(choose(ask('WITHDRAW', { asset: 'SOL', amount: '1' }), second)).toMatchObject({ kind: 'ONE', place: { marketId: 'jupiter-lend-vault-2' } });
  });
  it('one FloFi only shows is not acted on, and is not nothing either; one that was liquidated is not nothing', () => {
    const shown = world([usdc('solana', '120000000', { kind: 'DEBT', readOnly: true, ...kamino }), ...COINS]); expect(choose(ask('REPAY'), shown)).toBeNull();
    expect(choose(ask('REPAY'), world([...COINS], { liquidated: [{ wallet: 1, network: 'solana', protocol: 'Jupiter Lend', positionId: vault.positionId }] }))).toBeNull();
    expect(choose(ask('REPAY'), world([...COINS], { protocols: [{ wallet: 1, network: 'solana', protocol: 'Jupiter Lend', status: 'UNSUPPORTED', observedAt: null, lending: true, gap: 'MISSING' }] as never }))).toBeNull();
  });
  it('more than is owed is said before anything is brought: Aave is repaid only in part, and Solana up to the debt', () => {
    const snapshot = world([usdc('base', '100000000', { kind: 'DEBT', ...aave('base') }), ...COINS]), over = choose(ask('REPAY'), snapshot)!; expect(over).toMatchObject({ kind: 'NONE', why: 'OVER', over: { network: 'base' } }); expect(choose(ask('REPAY', { amount: '99.999999' }), snapshot)).toMatchObject({ kind: 'ONE' });
    expect(loanRefusal(over as never, 'REPAY', 'USDC', 'PT')).toBe('Sua dívida é de 100 USDC: Aave V3 · Base. Ali o FloFi paga só uma parte, então o valor precisa ser menor que ela. Quanto quer pagar?');
    expect(choose(ask('REPAY'), world([usdc('solana', '100000000', { kind: 'DEBT', ...kamino }), ...COINS]))).toMatchObject({ kind: 'ONE' });
  });
  it('a market that lends nothing now is never the cheapest, a cap on deposits says nothing of a loan, and what was not read is not said to be short', () => {
    const snapshot = world([deposit('base'), deposit('arbitrum-one'), ...COINS], { risk: ['base', 'arbitrum-one'].map(network => risk(network, aave(network).positionId, 'Aave V3', 100, 8_000)) as never });
    expect(choose(borrow, snapshot, [rate(BASE, '3', undefined, 'RESERVE_FROZEN'), rate(ARBITRUM, '5')])).toMatchObject({ kind: 'ONE', place: { network: 'arbitrum-one' } }); expect(choose(borrow, snapshot, [rate(BASE, '3', undefined, 'SUPPLY_CAP_REACHED'), rate(ARBITRUM, '5')])).toMatchObject({ kind: 'ONE', compared: 2, place: { network: 'base' } });
    expect(choose(ask('BORROW', { amount: '3000' }), world([deposit('base'), ...COINS], { protocols: [{ wallet: 0, network: 'arbitrum-one', protocol: 'Aave V3', status: 'UNAVAILABLE', observedAt: null, lending: true, gap: 'MISSING' }] as never }), [rate(BASE, '5')])).toBeNull();
  });
  it('two positions with the same words are two answers, and neither says to a model where the collateral is', () => {
    const other = { protocol: 'Kamino Lend', positionId: `${CHAINS.solana}:kamino-lend:KAMINO_OBLIGATION:${VAULT}` }, choice = choose(borrow, world([sol('9000000000', { kind: 'SUPPLIED', ...kamino }), sol('8000000000', { kind: 'SUPPLIED', ...other }), ...COINS]), [rate(KAMINO, '6')]); if (choice?.kind !== 'SEVERAL') throw new Error('One');
    const labels = loanOptions(choice.places, 'BORROW', 'PT'); expect(labels).toEqual([`Garantia: Kamino Lend · Solana · …${OBLIGATION.slice(-4)} · 6% ao ano`, `Garantia: Kamino Lend · Solana · …${VAULT.slice(-4)} · 6% ao ano`]); for (const label of [...labels, ...loanOptions(choice.places, 'BORROW', 'EN')]) expect(optionChosen(label)).toBe('[chose one of the positions FloFi listed]');
  });
});
describe('what backs a loan', () => {
  const two = (base = '1000000000000000000', arbitrum = '1000000000000000000') => world([weth('base', base, { kind: 'SUPPLIED', ...aave('base') }), weth('arbitrum-one', arbitrum, { kind: 'SUPPLIED', ...aave('arbitrum-one') }), ...COINS], { risk: [risk('base', aave('base').positionId, 'Aave V3', 0, 8_000), risk('arbitrum-one', aave('arbitrum-one').positionId, 'Aave V3', 0, 8_000)] as never });
  it('only collateral that is there, and never past half of what liquidates it', () => {
    // 4,000 dollars that liquidate at 80%: 1,600 can be owed, and not a dollar more.
    const snapshot = two('1000000000000000000', '0'); expect(choose(ask('BORROW', { amount: '1600' }), snapshot, [rate(BASE, '5')])).toMatchObject({ kind: 'ONE', place: { network: 'base', use: 5_000 } }); expect(choose(ask('BORROW', { amount: '1601' }), snapshot, [rate(BASE, '5')])).toEqual({ kind: 'NONE', why: 'COLLATERAL_SHORT' });
    expect(choose(ask('BORROW'), world([usdc('base', '9000000000'), usdc('solana', '9000000000', { kind: 'SUPPLIED', collateral: false, ...EARN }), ...COINS]))).toEqual({ kind: 'NONE', why: 'NO_COLLATERAL' }); expect(choose(ask('BORROW'), world([weth('base', '1000000000000000000', { kind: 'SUPPLIED', collateral: false, ...aave('base') }), ...COINS]))).toEqual({ kind: 'NONE', why: 'NO_COLLATERAL' });
  });
  it('of several that fit, the one whose loan costs less at every length; a market without the money is not one', () => {
    expect(choose(ask('BORROW', { amount: '1000' }), two(), [rate(BASE, '7'), rate(ARBITRUM, '4')])).toMatchObject({ kind: 'ONE', compared: 2, rate: '4', place: { network: 'arbitrum-one' } }); expect(choose(ask('BORROW', { amount: '1000' }), two(), [rate(BASE, '7'), rate(ARBITRUM, '4', '500.00')])).toMatchObject({ kind: 'ONE', compared: 1, place: { network: 'base' } });
  });
  it('without a rate or a limit to compare, it is asked and never guessed; the only position is used, and the simulation has its limit', () => {
    expect(choose(ask('BORROW', { amount: '1000' }), two(), [rate(BASE, '7')])).toMatchObject({ kind: 'SEVERAL', places: [{ rate: '7' }, { rate: null }] }); const snapshot = world([sol('9000000000', { kind: 'SUPPLIED', ...kamino }), ...COINS]);
    expect(choose(ask('BORROW'), snapshot, [rate(KAMINO, '6')])).toMatchObject({ kind: 'ONE', place: { marketId: 'kamino-main-usdc', position: OBLIGATION, use: null } });
  });
});

/** What the web chat does: the model's call, FloFi's question, and the position, the network or the balances that answer it. */
class Chat {
  readonly s = new CopilotSession(); constructor(readonly snapshot: PortfolioSnapshot, readonly markets: readonly YieldMarket[] = [], held?: CopilotLendingFacts) { if (held) { this.s.lending = held; this.s.verified = { orcaPrice: null, solanaOwner: FIXTURE_SOLANA, lendingOwner: FIXTURE_SOLANA, orcaPositions: null, remaining: [] }; } this.s.walletChainId = 'eip155:8453'; }
  env(): CopilotEnvironment { return { ...this.s.env(), agent: true, surface: 'WEB', sourceReads: true, balanceAnswer: false, interfaceLanguage: undefined as never }; }
  say(text: string, action: Record<string, unknown>) {
    const call = workflowCall('propose_workflow_steps', JSON.stringify({ language: 'PT', actions: [action] }), null); if (!call?.ok || call.terminal.kind !== 'INTENT') throw new Error(JSON.stringify(call));
    const start = startTurn(this.s.state, text, this.env()); if (start.kind !== 'REMOTE') throw new Error(start.reply.text); const { intent, typed } = call.terminal; return this.settle(finishAgentTurn(start.turn, { ok: true, text: '', intent, lifecycle: null, ...typed ? { typed } : {} }, this.env()));
  }
  pick(text: string) { const start = startTurn(this.s.state, text, this.env()); if (start.kind !== 'LOCAL') throw new Error(`left to the model: ${text}`); return this.settle(start); }
  async settle(given: AgentTurnResult) {
    let out = given; const who = signers(this.snapshot), clarifies = out.reply.kind === 'CLARIFICATION', loan = clarifies ? loanAsked(out.next, this.env()) : null, pool = clarifies ? poolAsked(out.next, this.env()) : null, choice = loan && choose(loan, this.snapshot, this.markets);
    if (choice) out = answerLoan(out.next, this.env(), choice) ?? out;
    if (pool) out = answerPool(out.next, this.env(), poolNetworks(pool, this.snapshot, who, FEES)) ?? out;
    if (out.reply.command) { const done = await fundSpend(out.reply.command, context, this.snapshot, who, bridge, FEES); if (done?.kind === 'PLAN') out = proposeFunding(out, this.env(), done.plan) ?? out; }
    this.s.state = out.next; return out.reply;
  }
}
const bridge: FundingReader = async workflow => { const node = (workflow as SemanticWorkflow).nodes[0]!, { input, output } = stepAssets(node as never), expected = BigInt(input!.amount) * 9_990n / 10_000n;
  return { workflowHash: '', nodeId: node.nodeId, chain: node.chainId, provider: 'relay', expected: decimalOf(expected, output!.decimals), minimum: decimalOf(expected * 9_990n / 10_000n, output!.decimals), symbol: '', slippageBps: 100, expiresAt: '2030-01-01T00:00:00.000Z', bridge: { discovery: {} as never, selected: 0, execution: 'SIMULATION_AND_REVIEW_REQUIRED' } }; };
const lending = (type: string, more: Record<string, unknown> = {}) => ({ type, protocol: null, network: null, asset: 'USDC', amount: '100', beneficiary: null, ...more });
describe('in the chat', () => {
  it('"Pague 100 USDC da minha dívida": the debt it is, and only what the wallet lacks brought to it', async () => {
    const reply = await new Chat(world([usdc('base', '300000000', { kind: 'DEBT', ...aave('base') }), usdc('base', '40000000'), usdc('arbitrum-one', '900000000'), ...COINS])).say('Pague 100 USDC da minha dívida', lending('REPAY'));
    expect(reply).toMatchObject({ kind: 'PROPOSAL', command: { type: 'ADD_SEQUENCE', exactLast: true, steps: [{ type: 'ADD_ROUTER_BRIDGE' }, { type: 'ADD_REPAY', input: { network: 'Base', amount: '100' } }] } }); expect(reply.notes[0]).toMatch(/^Sai de:|^Dívida: 300 USDC · Aave V3 · Base$/); expect(reply.notes).toContain('Dívida: 300 USDC · Aave V3 · Base');
    const brought = Number((reply.command as unknown as { steps: { input: { amount: string } }[] }).steps[0]!.input.amount); expect(brought).toBeGreaterThanOrEqual(60); expect(brought).toBeLessThan(62);
  });
  it('two debts are a question whose answer is never kept with what is owed, and the answer is that debt', async () => {
    const chat = new Chat(world([usdc('base', '300000000', { kind: 'DEBT', ...aave('base') }), usdc('solana', '120500000', { kind: 'DEBT', ...kamino }), usdc('solana', '900000000'), ...COINS])), asked = await chat.say('Pague 100 USDC da minha dívida', lending('REPAY'));
    expect(asked).toMatchObject({ kind: 'CLARIFICATION', text: 'Qual dívida você quer pagar?', options: ['300 USDC devidos em Base (Aave V3)', '120.5 USDC devidos em Solana (Kamino Lend)'] }); expect(optionChosen(asked.options[1]!)).toBe('[chose one of the positions FloFi listed]');
    const reply = await chat.pick(asked.options[1]!); expect(reply).toMatchObject({ kind: 'PROPOSAL', command: { type: 'ADD_CRYPTO_ACTION', input: { selection: { action: 'repay', protocol: 'kamino-lend', market: 'kamino-main-usdc' }, amount: '100', position: OBLIGATION } } }); expect(JSON.stringify(chat.s.state.transcript)).not.toMatch(/120|300/);
  });
  it('"Pague toda a minha dívida": no model is told the ceiling, which is the debt, nor the amount brought for it', async () => {
    const debts = [usdc('solana', '120500000', { kind: 'DEBT', ...kamino })], all = { ...lending('REPAY', { amount: null }), share: { kind: 'ALL', value: null } };
    const read: CopilotLendingFacts = { owner: FIXTURE_SOLANA, positions: { complete: true, notices: [], positions: [{ protocol: 'kamino-lend', manageable: true, marketId: null, view: { model: 'KAMINO_OBLIGATION', obligation: OBLIGATION, exists: true, elevationGroup: 0, ltvBps: 3_000, maxLtvBps: 7_500, liquidationLtvBps: 8_000, slot: 1,
      deposits: [], borrows: [{ reserve: 'D6q6wuQSrifJKZYpR1M8R4YawnLDtDsMmWM1NbBmgJ59', symbol: 'USDC', decimals: 6, amount: '120500000' }] } }] } } as never;
    const chat = new Chat(world([...debts, usdc('solana', '40000000'), usdc('base', '900000000'), ...COINS]), [], read), reply = await chat.say('Pague toda a minha dívida de USDC', all); expect(reply).toMatchObject({ kind: 'PROPOSAL', command: { type: 'ADD_SEQUENCE', steps: [{}, { input: { amountMode: 'FULL' } }] } });
    expect(JSON.stringify(chat.s.state.transcript)).not.toMatch(/120|80[.,]|81[.,]/);
  });
  it('a withdrawal comes from the position that has it and brings nothing to it', async () => {
    const reply = await new Chat(world([usdc('solana', '900000000', { kind: 'SUPPLIED', ...kamino }), ...COINS])).say('Saque 100 USDC do que está rendendo', lending('WITHDRAW')); expect(reply).toMatchObject({ kind: 'PROPOSAL', command: { type: 'ADD_CRYPTO_ACTION', input: { selection: { action: 'withdraw', market: 'kamino-main-usdc' }, position: OBLIGATION } } }); expect(reply.notes[0]).toBe('Depositado: 900 USDC · Kamino Lend · Solana');
  });
  it('a loan goes to the collateral that fits it, says how close to its limit it gets, and moves no collateral', async () => {
    const snapshot = world([weth('base', '1000000000000000000', { kind: 'SUPPLIED', ...aave('base') }), ...COINS], { risk: [risk('base', aave('base').positionId, 'Aave V3', 0, 8_000)] as never }), reply = await new Chat(snapshot, [rate(BASE, '5.2')]).say('Pegue 800 USDC emprestado', lending('BORROW', { amount: '800' }));
    expect(reply).toMatchObject({ kind: 'PROPOSAL', command: { type: 'ADD_BORROW', input: { network: 'Base', amount: '800' } } }); expect(reply.notes.slice(0, 2)).toEqual(['Garantia: Aave V3 · Base · 5,2% ao ano hoje, variável', 'Dívida depois: ≈ 25% do limite de liquidação']);
    const refused = await new Chat(snapshot, [rate(BASE, '5.2')]).say('Pegue 3000 USDC emprestado', lending('BORROW', { amount: '3000' })); expect(refused).toMatchObject({ kind: 'ANSWER' }); expect(refused.command).toBeUndefined(); expect(refused.text).toMatch(/metade do limite de liquidação/);
  });
  it('a pool keeps its pair and its range, and goes where its owner has both tokens; a deposit to earn is never one', async () => {
    const pair = { type: 'LIQUIDITY', protocol: null, network: null, deposits: [{ asset: 'WETH', maxAmount: '0.1' }, { asset: 'USDC', maxAmount: '400' }], rangeUnit: 'FULL', lower: null, upper: null, slippageBps: null, feeTier: null }, said = 'Adicione liquidez de 0.1 WETH e 400 USDC, faixa completa';
    const reply = await new Chat(world([weth('arbitrum-one', '200000000000000000'), usdc('arbitrum-one', '500000000'), usdc('base', '900000000'), ...COINS])).say(said, pair); expect(reply).toMatchObject({ kind: 'PROPOSAL', command: { type: 'ADD_CRYPTO_ACTION', input: { selection: { action: 'pool', network: 'Arbitrum One', from: 'WETH', to: 'USDC' }, amount: '0.1', secondAmount: '400' } } }); expect(reply.notes[0]).toBe('Onde: Arbitrum One, onde você tem os dois tokens');
    const both = await new Chat(world([weth('arbitrum-one', '200000000000000000'), usdc('arbitrum-one', '500000000'), weth('base', '200000000000000000'), usdc('base', '900000000'), ...COINS])).say(said, pair); expect(both).toMatchObject({ kind: 'CLARIFICATION', text: 'Você tem os dois tokens em mais de uma rede. Qual delas?' }); expect(both.options).toHaveLength(2);
    expect(await new Chat(world([usdc('base', '900000000'), ...COINS])).say(said, pair)).toMatchObject({ kind: 'CLARIFICATION' });
  });
});
