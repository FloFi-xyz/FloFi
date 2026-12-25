// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-DEFI-INTELLIGENCE-001: conditions on the owner's wallet through the real snapshot composer (`server/portfolio-service.ts`) and the real evaluator, on a
 * closed fixture chain, indexer and price provider (no network, no database; every balance and price is invented). What a wallet looks like to a rule while a source
 * fails, when a debt is repaid and when a stranger sends it something.
 */
import { AAVE_V3_MARKETS } from '@defi-workflow-engine/action-registry';
import { describe, expect, it } from 'vitest';
import type { PositionScan } from '../domain/defi-positions.ts';
import { createCoinGeckoOnchainProvider } from '../server/coingecko-onchain.ts';
import { createPortfolioIntelligence } from '../server/portfolio-intelligence.ts';
import { readPortfolioSnapshot, type PortfolioSnapshotSeams } from '../server/portfolio-service.ts';
import { BASE_USDC, catalogAssetOf, CHAIN_NOW, EVM_WALLET, feeds, tokenAt, worldSeams } from '../test-utils/portfolio-chain-fixtures.ts';
import { createConditionObserver, type PortfolioReader } from './condition-observer.ts';
import { evaluateRule } from './evaluator.ts';
import type { ConditionNode, Predicate } from './expression.ts';
import { expression } from './expression.test-harness.ts';
import { automationLogger } from './log.ts';
import type { PriceSource } from './price-source.ts';
import type { AutomationStore, NewOccurrence, RuleRecord } from './store.ts';
import { INITIAL_TRIGGER_STATE } from './trigger.ts';

const BASE = 'eip155:8453', MIN = 60_000, owner = { namespace: 'eip155', address: EVM_WALLET } as const;
const noPrices: PriceSource = { id: 'off', maxAgeMs: 1, assets: [], observe: async () => ({ ok: false, code: 'PRICE_SOURCE_OFF' }) };
type Quote = string | { readonly price: string; readonly reserve: string; /** Null: CoinGecko did not verify the token. */ readonly cap?: string | null };
/** CoinGecko's own client on a scripted answer: an address that is not here has no price. */
function market(prices: Readonly<Record<string, Quote>>) {
  const fetcher = (async (url: string) => {
    const asked = (/\/token_price\/([^?]+)/.exec(String(url))?.[1]?.split(',') ?? []).filter(address => prices[address]), of = (pick: (quote: Quote) => string | null) => Object.fromEntries(asked.map(address => [address, pick(prices[address]!)]));
    return Response.json({ data: { attributes: { token_prices: of(q => typeof q === 'string' ? q : q.price), total_reserve_in_usd: of(q => typeof q === 'string' ? '5000000' : q.reserve), market_cap_usd: of(q => typeof q === 'string' || q.cap === undefined ? '90000000' : q.cap) } } });
  }) as typeof fetch, now = () => CHAIN_NOW.getTime();
  return createPortfolioIntelligence({ provider: createCoinGeckoOnchainProvider({ env: { COINGECKO_API_KEY: 'fixture-key' }, fetcher, now, sleep: async () => {} }), native: async () => ({ kind: 'UNAVAILABLE' }) as never, now });
}
const asset = (address: string, symbol: string, decimals: number, units: string | null) => ({ address, symbol, decimals, units, valuation: null });
const scan = (protocol: 'Aave V3' | 'Uniswap V3', patch: Partial<PositionScan> = {}): PositionScan => ({ protocol, network: 'Base', chain: BASE, status: 'COMPLETE', observedAt: CHAIN_NOW.toISOString(), provenance: 'PUBLIC_MAINNET', positions: [], ...patch });
type World = { readonly balances?: Readonly<Record<string, bigint>>; readonly tokens?: Readonly<Record<string, object>>; readonly listed?: readonly (readonly [string, string, number])[] };
/** The wallet as `readPortfolioSnapshot` composes it from this chain; `seams`: what its sources answer now. */
const wallet = ({ balances = {}, tokens = {}, listed = [] }: World, seams: PortfolioSnapshotSeams = {}): PortfolioReader => account => readPortfolioSnapshot({ wallets: [{ ...account, verified: true, origin: 'ACCOUNT' }], env: {}, seams: {
  limiter: null, now: () => CHAIN_NOW, positions: async () => [scan('Aave V3'), scan('Uniswap V3')], prices: market({}), discovery: { indexer: null }, ...seams, wallet: worldSeams({ prices: feeds({ ETH: '3000', USDC: '1' }),
    catalogs: { base: [catalogAssetOf('base', 'USDC', BASE_USDC, 6, 'STABLECOIN'), ...listed.map(([symbol, address, decimals]) => catalogAssetOf('base', symbol, address, decimals))] }, evm: { base: { balances, tokens } } } as never) } });
const ask = async (portfolio: PortfolioReader, predicate: object) => {
  const reading = (await createConditionObserver({ price: noPrices, tokens: null, portfolio }).observe({ owner, predicates: [{ op: 'IS', id: 'a', comparison: 'GT', value: '1', ...predicate } as Predicate], now: CHAIN_NOW })).get('a')!;
  return reading.ok ? reading.unbounded ?? reading.value : reading.code;
};
const OWNER = { wallet: 'OWNER' } as const, usdc = { network: 'base', address: BASE_USDC, symbol: 'USDC', decimals: 6 }, aave = { protocol: 'Aave V3', network: 'base', positionId: null } as const;
const totals = (portfolio: PortfolioReader) => Promise.all([ask(portfolio, { metric: 'IDLE_USD', subject: OWNER }), ask(portfolio, { metric: 'DEFI_USD', subject: OWNER }), ask(portfolio, { metric: 'NET_USD', subject: OWNER }), ask(portfolio, { metric: 'ASSET_ALLOCATION', subject: usdc })]);
/** One rule checked every fifteen minutes, on what the wallet is at each check: its outcomes and the proposals it made. */
async function watch(root: ConditionNode, checks: readonly PortfolioReader[]) {
  let now = CHAIN_NOW, rule = { ruleId: 'aut_x', owner, kind: 'PRICE_TRIGGER', state: 'ACTIVE', name: 'r', version: 1, timezone: 'UTC', executionMode: 'CONFIRM_EACH_TIME', binding: null, triggerState: INITIAL_TRIGGER_STATE, nextEvaluationAt: now, lastOutcome: null, lastObservation: null,
    createdAt: now, scheduleCursor: null, definition: { schedule: null, condition: null, watch: null, expression: expression(root), limits: { maxAmountPerExecution: null, maxAmountPerPeriod: null, maxOccurrencesPerPeriod: null, cooldownMinutes: 0, maxSlippageBps: null } } } as unknown as RuleRecord;
  const outcomes: string[] = [], proposals: NewOccurrence[] = [];
  const store = { ruleById: async () => rule, evaluate: async (_id: string, _at: Date, decide: Parameters<AutomationStore['evaluate']>[2]) => {
    const commit = await decide(rule, { usage: async () => ({ count: 0, amount: null, last: null, lastAt: null }) as never, source: async () => null });
    rule = { ...rule, nextEvaluationAt: commit.nextEvaluationAt, triggerState: commit.triggerState ?? rule.triggerState, lastOutcome: commit.lastOutcome };
    if (commit.occurrence) proposals.push(commit.occurrence);
    return { kind: 'COMMITTED', rule, occurrence: null, duplicate: false } as const;
  } } as unknown as AutomationStore;
  for (const [i, portfolio] of checks.entries()) {
    now = new Date(CHAIN_NOW.getTime() + i * 15 * MIN);
    // The composer's clock is the fixture's: each snapshot is dated by the check that read it.
    const conditions = createConditionObserver({ price: noPrices, tokens: null, portfolio: async account => { const result = await portfolio(account); return result.ok ? { ok: true, snapshot: { ...result.snapshot, observedAt: now.toISOString() } } : result; } });
    await evaluateRule({ store, price: noPrices, log: automationLogger(null), now: () => now, newId: () => `occ_${i}`, conditions }, 'aut_x');
    outcomes.push(rule.lastOutcome!);
  }
  return { outcomes, proposals: proposals.length };
}

describe('a source of the wallet that fails', () => {
  const FOUND = tokenAt(0xe1), world: World = { balances: { [BASE_USDC]: 2_000_000_000n, [FOUND]: 4_000n * 10n ** 18n }, tokens: { [FOUND]: { decimals: 18, symbol: 'FOUND', name: 'Found' } } };
  const found = wallet(world, { prices: market({ [FOUND]: '2' }), discovery: { indexer: async () => ({ tokenBalances: [{ contractAddress: FOUND, tokenBalance: '0x1' }] }) } });
  const down = wallet(world, { prices: market({ [FOUND]: '2' }), discovery: { indexer: async () => { throw new Error('DISCOVERY_PROVIDER_RATE_LIMITED'); } } });
  it('an indexer outage never makes a proposal: the money it did not list is unknown, not gone', async () => {
    expect([await totals(found), await totals(down)]).toEqual([['10000.00', '0.00', '10000.00', '20'], ['PORTFOLIO_PARTIAL', '0.00', 'PORTFOLIO_PARTIAL', 'PORTFOLIO_PARTIAL']]);
    expect(await watch({ op: 'IS', id: 'a', metric: 'IDLE_USD', subject: OWNER, comparison: 'LT', value: '5000' }, [found, found, down, down, found])).toEqual({ outcomes: ['ARMED', 'CONDITION_NOT_MET', 'CONDITION_UNKNOWN', 'CONDITION_UNKNOWN', 'CONDITION_NOT_MET'], proposals: 0 });
  });
  // BUILD-FLOFI-FINANCIAL-RELIABILITY-001 (P04): anybody can send a token with a price and reserves they wrote. It neither adds to what a rule reads nor stops the rule from reading the rest.
  it('a token nobody verified is no money of a rule, whatever price and reserves its deployer gave it, and freezes none', async () => {
    const planted = wallet(world, { prices: market({ [FOUND]: { price: '2', reserve: '61000000', cap: null } }), discovery: { indexer: async () => ({ tokenBalances: [{ contractAddress: FOUND, tokenBalance: '0x1' }] }) } });
    expect(await totals(planted)).toEqual(await totals(wallet({ balances: { [BASE_USDC]: 2_000_000_000n } }))); expect((await totals(planted))[0]).toBe('2000.00');
  });
  it('a listed asset the price source answers without a price leaves the total unknown', async () => {
    const DAI = tokenAt(0xd1), held: World = { balances: { [BASE_USDC]: 2_000_000_000n, [DAI]: 8_000n * 10n ** 18n }, listed: [['DAI', DAI, 18]] };
    expect([(await totals(wallet(held, { prices: market({ [DAI]: '1' }) })))[0], (await totals(wallet(held)))[0]]).toEqual(['10000.00', 'PORTFOLIO_PARTIAL']);
  });
});

describe('a lending position', () => {
  const supply = { id: 'a', type: 'SUPPLIED' as const, apyPercent: '4', assets: [asset(BASE_USDC, 'USDC', 6, '1000000000')] }, debt = { id: 'b', type: 'VARIABLE_DEBT' as const, apyPercent: '6', assets: [asset(BASE_USDC, 'USDC', 6, '750000000')] };
  const at = (healthFactor: string, ltvBps: number) => wallet({}, { positions: async () => [scan('Aave V3', { risk: { healthFactor, liquidationThresholdBps: '7800', ltvBps }, positions: [supply, debt] }), scan('Uniswap V3')] });
  const safe = at('2000000000000000000', 3_900), danger = at('1040000000000000000', 7_500), repaid = wallet({}, { positions: async () => [scan('Aave V3', { positions: [supply] }), scan('Uniswap V3')] });
  it('is safe once its debt is repaid, so the next dangerous debt is told again', async () => {
    const figures = (portfolio: PortfolioReader) => Promise.all((['HEALTH_FACTOR', 'LTV', 'LIQUIDATION_DISTANCE', 'POSITION_USD'] as const).map(metric => ask(portfolio, { metric, subject: aave })));
    expect([await figures(danger), await figures(repaid)]).toEqual([['1.0400', '75', '3.846153841', '1000'], ['POSITION_NO_DEBT', '0', '100', '1000']]);
    for (const p of [{ metric: 'HEALTH_FACTOR', comparison: 'LT', value: '1.2' }, { metric: 'LTV', comparison: 'GTE', value: '70' }, { metric: 'LIQUIDATION_DISTANCE', comparison: 'LT', value: '10' }])
      expect(await watch({ op: 'IS', id: 'a', subject: aave, ...p } as Predicate, [safe, danger, repaid, repaid, danger]), p.metric).toEqual({ outcomes: ['ARMED', 'TRIGGERED', 'REARMED', 'CONDITION_NOT_MET', 'TRIGGERED'], proposals: 2 });
  });
  it('is not read through its receipt token, which the balance read leaves out on purpose', async () => {
    const aToken = AAVE_V3_MARKETS.find(item => item.chain === BASE)!.reserves.find(reserve => reserve.asset === BASE_USDC)!.aToken.toLowerCase();
    const holder = wallet({ balances: { [aToken]: 5_000_000_000n }, tokens: { [aToken]: { decimals: 6, symbol: 'aBasUSDC' } } }, { discovery: { indexer: async () => ({ tokenBalances: [{ contractAddress: aToken, tokenBalance: '0x12a05f200' }] }) } });
    expect(await ask(holder, { metric: 'BALANCE', subject: { network: 'base', address: aToken, symbol: 'aBasUSDC', decimals: 6 } })).toBe('HOLDING_IS_POSITION');
  });
});

describe('BUILD-FLOFI-POSITION-GUARDIAN-001: a pool position', () => {
  const WETH = '0x4200000000000000000000000000000000000006', uniswap = { protocol: 'Uniswap V3', network: 'base', positionId: `${BASE}:Uniswap V3:7` };
  /** What the pool and its collect say at one check: base units of USDC to collect (null: the collect could not be read), and where the price is. */
  const at = (usdc: string | null, rangeState: 'IN_RANGE' | 'ABOVE_RANGE' = 'IN_RANGE') => {
    const position = { id: '7', type: 'LIQUIDITY', assets: [asset(WETH, 'WETH', 18, String(10n ** 18n)), asset(BASE_USDC, 'USDC', 6, '5000000')],
      liquidity: { manageable: { ok: true }, collectable: usdc === null ? null : ['0', usdc], rangeState } } as unknown as PositionScan['positions'][number];
    return wallet({}, { positions: async () => [scan('Aave V3'), scan('Uniswap V3', { positions: [position] })] });
  };
  it('fees that were collected are zero, so the next ones are told again; fees nobody could read change nothing', async () => {
    const fees: ConditionNode = { op: 'IS', id: 'a', metric: 'COLLECTABLE_FEES_USD', subject: uniswap, comparison: 'GT', value: '20' };
    expect(await ask(at('0'), { metric: 'COLLECTABLE_FEES_USD', subject: uniswap })).toBe('0');
    expect(await watch(fees, [at('5000000'), at('25000000'), at(null), at('0'), at('31000000')])).toEqual({ outcomes: ['ARMED', 'TRIGGERED', 'CONDITION_UNKNOWN', 'REARMED', 'TRIGGERED'], proposals: 2 });
  });
  it('is told when it leaves its range, and again after it came back', async () => {
    const out: ConditionNode = { op: 'IS', id: 'a', metric: 'IN_RANGE', subject: uniswap, comparison: 'LT', value: '1' };
    expect(await watch(out, [at('0'), at('0', 'ABOVE_RANGE'), at('0', 'ABOVE_RANGE'), at('0'), at('0', 'ABOVE_RANGE')])).toEqual({ outcomes: ['ARMED', 'TRIGGERED', 'CONDITION_STILL_MET', 'REARMED', 'TRIGGERED'], proposals: 2 });
  });
});

describe('what a stranger sends', () => {
  const odd = tokenAt(0xf3), world: World = { balances: { [BASE_USDC]: 1_000_000_000n } };
  const pool = { id: '8', type: 'LIQUIDITY', assets: [asset(odd, 'odd', 18, String(10n ** 18n)), asset(BASE_USDC, 'USDC', 6, '0')], liquidity: { manageable: { ok: false, reason: 'POOL_NOT_VERIFIED' }, collectable: null } } as unknown as PositionScan['positions'][number];
  it('a pool position in a token nobody prices, or whose market is tiny, leaves every total as it was', async () => {
    const before = await totals(wallet(world));
    expect(before).toEqual(['1000.00', '0.00', '1000.00', '100']);
    for (const prices of [{ [odd]: { price: '9999', reserve: '50' } }, {}] as Readonly<Record<string, Quote>>[]) {
      const after = await totals(wallet(world, { prices: market(prices), positions: async () => [scan('Aave V3'), scan('Uniswap V3', { positions: [pool] })] }));
      expect(after.map(Number), JSON.stringify(prices)).toEqual(before.map(Number));
    }
  });
});
