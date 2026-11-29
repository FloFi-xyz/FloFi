// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001 (BUILD §9 / §11): Telegram answers "Compare Kamino and Jupiter Lend for depositing USDC" and "Show my lending
 * positions on Solana" exactly as FloFi's web chat does — from read-only reads FloFi asks for (here a closed in-memory reader over MOCKED market and
 * position facts; production uses the shared `server/solana-lending-reads.ts`) — positions only for the Solana wallet linked to the conversation.
 * Every state is persisted as JSON and read back. Nothing is signed, sent or read live, and no model is asked for these questions.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { compareSolanaLendingMarkets, type SolanaLendingMarketsRead, type SolanaLendingMarketView } from '@defi-workflow-engine/reference-compiler';
import { SOLANA_LENDING_ASSETS } from '@defi-workflow-engine/action-registry';
import { act, intent } from '../../domain/copilot-session.test-harness';
import type { CopilotRequestV2 } from '../../domain/copilot-conversation';
import { setActiveNetworkScope } from '../../domain/network-scope';
import { registerFixtureCatalogs, resetNetworkCatalogs } from '../../domain/intelligence/intelligence.test-harness';
import { solanaLendingMarketOption } from '../../domain/solana-lending-authoring';
import { lendingQueryKey, type CopilotLendingFacts, type CopilotLendingRead, type LendingComparison, type LendingPositionsRead } from '../../domain/solana-lending-copilot';
import { decideTurn, freshState, parseState, type ChannelInterpreter, type ChannelLendingReads, type ChannelState, type TurnDecision } from './conversation.ts';

beforeAll(registerFixtureCatalogs);
afterAll(() => { resetNetworkCatalogs(); setActiveNetworkScope(null); });
beforeEach(() => setActiveNetworkScope('PUBLIC_MAINNET'));

const OWNER = '9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin', OBLIGATION = 'CtV2foUoy5uJaK5Wybz8Nf1xmC6TgDv93itdja7n9yvH';
const NOW = Date.parse('2026-11-29T12:00:00.000Z');
const asset = (symbol: string) => SOLANA_LENDING_ASSETS.find(item => item.symbol === symbol)!;
const token = (symbol: string, amount: string) => ({ mint: asset(symbol).mint, symbol, decimals: asset(symbol).decimals, amount });
function view(marketId: string, fields: Partial<SolanaLendingMarketView>): SolanaLendingMarketView {
  const option = solanaLendingMarketOption(marketId, 'supply') ?? solanaLendingMarketOption(marketId, 'borrow')!;
  return { protocol: option.protocol, providerLabel: option.providerLabel as never, product: option.product, marketId, market: option.market, label: option.label, status: 'ACTIVE',
    asset: token(option.asset.symbol, '0'), debt: null, operations: option.product === 'JUPITER_EARN' ? ['supply', 'withdraw'] : ['supply', 'borrow', 'repay', 'withdraw'],
    supplyAprBps: null, borrowAprBps: null, rewardsAprBps: null, incentives: option.protocol === 'kamino-lend' ? 'NOT_INCLUDED' : 'NONE', utilizationBps: 8000, totalSupply: '1000000000000',
    totalBorrow: '800000000000', availableLiquidity: '200000000000', depositCapRemaining: null, borrowCapRemaining: null, maxLtvBps: option.collateralEligible ? 7500 : null,
    liquidationThresholdBps: option.collateralEligible ? 8000 : null, liquidationMaxLimitBps: null, borrowFactorPct: null, liquidationPenaltyBps: null, collateralEligible: option.collateralEligible,
    price: null, priceQuote: null, slot: 470_000_000, observedAt: new Date(NOW - 12_000).toISOString(), provenance: 'PUBLIC_READ_ONLY', notes: [], ...fields };
}
const MARKETS: SolanaLendingMarketsRead = { markets: [view('kamino-main-usdc', { supplyAprBps: 512, borrowAprBps: 710 }),
  view('jupiter-lend-earn-usdc', { supplyAprBps: 455, rewardsAprBps: 120, incentives: 'INCLUDED_SEPARATELY' })], unavailable: [] };
const POSITIONS: LendingPositionsRead = { complete: true, notices: [], provenance: { 'kamino-lend': 'MOCKED', 'jupiter-lend': 'MOCKED' },
  positions: [{ protocol: 'kamino-lend', marketId: null, manageable: true, view: { model: 'KAMINO_OBLIGATION', obligation: OBLIGATION, exists: true, elevationGroup: 0, ltvBps: 3210,
    maxLtvBps: 7500, liquidationLtvBps: 8000, slot: 470_000_000, deposits: [{ ...token('SOL', '3000000000'), reserve: solanaLendingMarketOption('kamino-main-sol', 'supply')!.market }],
    borrows: [{ ...token('USDC', '100000001'), reserve: solanaLendingMarketOption('kamino-main-usdc', 'borrow')!.market }] } }] };

/** The conversation's lending reads: the linked owner, and a closed reader that records what FloFi asked for. */
function reads(owner: string | null) {
  const asked: CopilotLendingRead[] = [], owners: (string | null)[] = [];
  const port: ChannelLendingReads = { owner: async () => owner, read: async (request, readOwner, previous) => {
    asked.push(request); owners.push(readOwner);
    const base: CopilotLendingFacts = previous ?? { owner: readOwner };
    if (request.kind === 'POSITIONS') return { ...base, positions: readOwner ? POSITIONS : { unavailable: 'SOLANA_LENDING_OWNER_REQUIRED' } };
    return { ...base, comparisons: request.queries.map(query => ({ key: lendingQueryKey(query), comparison: JSON.parse(JSON.stringify(compareSolanaLendingMarkets(MARKETS,
      { ...query, now: NOW }), (_key, value: unknown) => typeof value === 'bigint' ? value.toString() : value)) as LendingComparison })) };
  } };
  return { port, asked, owners };
}
function chat(lending: ChannelLendingReads | null, script: Record<string, unknown>[] = []) {
  const requests: CopilotRequestV2[] = [], queue = [...script];
  const interpret: ChannelInterpreter = async request => { requests.push(request); const next = queue.shift(); if (!next) throw new Error('unexpected model call'); return { ok: true, intent: next as never }; };
  let state: ChannelState = { ...freshState('EN'), greeted: true };
  const say = async (text: string): Promise<TurnDecision> => {
    const decided = await decideTurn({ content: { kind: 'TEXT', text }, state, optedOut: false, interpret, support: 'support@flofi.test', privacy: 'https://flofi.test/privacy',
      surface: 'TELEGRAM', ...lending ? { lending } : {} });
    state = parseState(JSON.stringify(decided.state), 'EN');
    return decided;
  };
  return { say, requests, get state() { return state; } };
}
const body = (decision: TurnDecision) => decision.replies.map(reply => reply.text).join('\n');

describe('Telegram lending reads (Kamino Lend, Jupiter Lend)', () => {
  it('"Compare Kamino and Jupiter Lend for depositing USDC" is FloFi\'s deterministic comparison, read on request, with no model and no wallet', async () => {
    const r = reads(null), c = chat(r.port);
    const decision = await c.say('Compare Kamino and Jupiter Lend for depositing USDC');
    expect(decision).toMatchObject({ action: 'REPLY', outcome: 'COPILOT_ANSWER', command: null });
    expect(r.asked).toEqual([{ kind: 'COMPARE', queries: [{ operation: 'supply', mint: asset('USDC').mint }] }]);
    const text = body(decision);
    expect(text).toContain('Supplying USDC on Solana, ranked by the highest base supply APR:');
    expect(text.indexOf('Kamino')).toBeLessThan(text.indexOf('Jupiter Lend Earn'));
    expect(text).not.toMatch(/\b(?:safe|guaranteed)\b/i);
    expect(c.requests).toHaveLength(0);
  });
  it('"Show my lending positions on Solana" reads the linked Solana wallet\'s positions only, protocol-native, never a health factor', async () => {
    const r = reads(OWNER), c = chat(r.port);
    const decision = await c.say('Show my lending positions on Solana');
    expect(decision).toMatchObject({ action: 'REPLY', outcome: 'COPILOT_ANSWER' });
    expect(r.asked).toEqual([{ kind: 'POSITIONS' }]);
    expect(r.owners).toEqual([OWNER]);
    expect(body(decision)).toContain('Kamino Lend obligation CtV2…9yvH: supplied 3 SOL; borrowed 100.000001 USDC; LTV 32.10% (max LTV 75.00%, liquidation LTV 80.00%)');
    expect(body(decision)).toContain('MOCKED data (loopback harness), not a mainnet read.');
    expect(body(decision)).not.toMatch(/health factor\s+\d/i);
    // The linked address is re-read from its link every turn: it is never kept in the conversation state.
    expect(JSON.stringify(c.state)).not.toContain(OWNER);
    expect(c.requests).toHaveLength(0);
  });
  it('without a linked Solana wallet FloFi says how to see them (no read is made); without lending reads it says it cannot read them here', async () => {
    const r = reads(null), linked = await chat(r.port).say('Show my lending positions on Solana');
    expect(body(linked)).toContain('This chat is not linked to a Solana wallet, so FloFi cannot read your Kamino Lend and Jupiter Lend positions here.');
    expect(r.asked).toEqual([]);
    const none = await chat(null).say('Show my lending positions on Solana');
    expect(body(none)).toContain('FloFi cannot read Kamino Lend or Jupiter Lend data here.');
  });
  it('an authoring request that needs the position ("Repay half of my Kamino loan") reads it and proposes exactly half of the debt, rounded down', async () => {
    const r = reads(OWNER), c = chat(r.port, [intent.action(act.lending('REPAY', { protocol: 'KAMINO_LEND' }))]);
    const decision = await c.say('Repay half of my Kamino loan');
    expect(r.asked).toEqual([{ kind: 'POSITIONS' }]);
    expect(c.requests).toHaveLength(1);
    expect(decision).toMatchObject({ action: 'PROPOSE', command: { type: 'ADD_CRYPTO_ACTION', input: { amount: '50', position: OBLIGATION,
      selection: { action: 'repay', protocol: 'kamino-lend', market: 'kamino-main-usdc' } } } });
  });
});
