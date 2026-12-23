// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001 (BUILD §9 / §11): Telegram answers "Compare Kamino and Jupiter Lend for depositing USDC" exactly as FloFi's web
 * chat does — from the read-only comparison FloFi asks for (here a closed in-memory reader over MOCKED market facts; production uses the shared
 * `server/solana-lending-reads.ts`). A chat knows no owner wallet: "Show my lending positions on Solana" is never read here (FloFi says where they
 * are), and an authoring request that would need a position asks for the exact amount. Every state is persisted as JSON and read back. Nothing is
 * signed, sent or read live, and no model is asked for these questions.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { compareSolanaLendingMarkets, type SolanaLendingMarketsRead, type SolanaLendingMarketView } from '@defi-workflow-engine/reference-compiler';
import { SOLANA_LENDING_ASSETS } from '@defi-workflow-engine/action-registry';
import { act, intent } from '../../domain/copilot-session.test-harness';
import type { CopilotRequestV2 } from '../../domain/copilot-conversation';
import { setActiveNetworkScope } from '../../domain/network-scope';
import { registerFixtureCatalogs, resetNetworkCatalogs } from '../../domain/intelligence/intelligence.test-harness';
import { solanaLendingMarketOption } from '../../domain/solana-lending-authoring';
import { lendingQueryKey, type CopilotLendingFacts, type CopilotLendingRead, type LendingComparison } from '../../domain/solana-lending-copilot';
import { decideTurn, freshState, parseState, type ChannelInterpreter, type ChannelLendingReads, type ChannelState, type TurnDecision } from './conversation.ts';

beforeAll(registerFixtureCatalogs);
afterAll(() => { resetNetworkCatalogs(); setActiveNetworkScope(null); });
beforeEach(() => setActiveNetworkScope('PUBLIC_MAINNET'));

const OBLIGATION = 'CtV2foUoy5uJaK5Wybz8Nf1xmC6TgDv93itdja7n9yvH';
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
/** The conversation's lending reads: a closed public-market reader that records what FloFi asked for (it holds no owner). */
function reads() {
  const asked: CopilotLendingRead[] = [];
  const port: ChannelLendingReads = { read: async (request, previous) => {
    asked.push(request);
    const base: CopilotLendingFacts = previous ?? { owner: null };
    if (request.kind === 'POSITIONS') return { ...base, positions: { unavailable: 'SOLANA_LENDING_OWNER_REQUIRED' } };
    return { ...base, comparisons: request.queries.map(query => ({ key: lendingQueryKey(query), comparison: JSON.parse(JSON.stringify(compareSolanaLendingMarkets(MARKETS,
      { ...query, now: NOW }), (_key, value: unknown) => typeof value === 'bigint' ? value.toString() : value)) as LendingComparison })) };
  } };
  return { port, asked };
}
function chat(lending: ChannelLendingReads | null, script: Record<string, unknown>[] = [], language: 'EN' | 'PT' = 'EN') {
  const requests: CopilotRequestV2[] = [], queue = [...script];
  const interpret: ChannelInterpreter = async request => { requests.push(request); const next = queue.shift(); if (!next) throw new Error('unexpected model call'); return { ok: true, intent: next as never }; };
  let state: ChannelState = { ...freshState(language), greeted: true };
  const say = async (text: string): Promise<TurnDecision> => {
    const decided = await decideTurn({ content: { kind: 'TEXT', text }, state, optedOut: false, interpret, support: 'support@flofi.test', privacy: 'https://flofi.test/privacy',
      surface: 'TELEGRAM', ...lending ? { lending } : {} });
    state = parseState(JSON.stringify(decided.state), language);
    return decided;
  };
  return { say, requests, get state() { return state; } };
}
const body = (decision: TurnDecision) => decision.replies.map(reply => reply.text).join('\n');

describe('Telegram lending reads (Kamino Lend, Jupiter Lend)', () => {
  it('"Compare Kamino and Jupiter Lend for depositing USDC" is FloFi\'s deterministic comparison, read on request, with no model and no wallet', async () => {
    const r = reads(), c = chat(r.port);
    const decision = await c.say('Compare Kamino and Jupiter Lend for depositing USDC');
    expect(decision).toMatchObject({ action: 'REPLY', outcome: 'COPILOT_ANSWER', command: null });
    expect(r.asked).toEqual([{ kind: 'COMPARE', queries: [{ operation: 'supply', mint: asset('USDC').mint }] }]);
    const text = body(decision);
    expect(text).toContain('Supplying USDC on Solana, ranked by the highest base supply APR:');
    expect(text.indexOf('Kamino')).toBeLessThan(text.indexOf('Jupiter Lend Earn'));
    expect(text).not.toMatch(/\b(?:safe|guaranteed)\b/i);
    expect(c.requests).toHaveLength(0);
  });
  it.each([['Show my lending positions on Solana', 'EN', 'FloFi does not read your Kamino Lend or Jupiter Lend positions in this chat. See them in Portfolio → DeFi positions, or in FloFi\'s web chat with your Solana wallet connected.'],
    ['Mostre minhas posições de empréstimo na Solana', 'PT', 'A FloFi não lê suas posições no Kamino Lend ou no Jupiter Lend neste chat. Veja-as em Portfólio → Posições DeFi, ou no chat web da FloFi com a sua carteira Solana conectada.']] as const)(
    '"%s": a chat never reads positions — FloFi says where they are (no read, no model, no link)', async (text, language, expected) => {
      const r = reads(), c = chat(r.port, [], language);
      const decision = await c.say(text);
      expect(decision).toMatchObject({ action: 'REPLY', outcome: 'COPILOT_ANSWER' });
      expect(body(decision)).toContain(expected);
      expect(body(decision)).not.toMatch(/Automations|Automações|linked|vinculad/);
      expect(r.asked).toEqual([]);
      expect(c.requests).toHaveLength(0);
      // Without lending reads (WhatsApp, or reads not wired) the answer is the same: positions are on the Dashboard and in the web chat.
      expect(body(await chat(null).say('Show my lending positions on Solana'))).toContain('FloFi does not read your Kamino Lend or Jupiter Lend positions in this chat.');
    });
  it('an authoring request that would need the position ("Repay half of my Kamino loan") reads nothing and asks for the exact amount', async () => {
    const r = reads(), c = chat(r.port, [intent.action(act.lending('REPAY', { protocol: 'KAMINO_LEND' }))]);
    const decision = await c.say('Repay half of my Kamino loan');
    expect(r.asked).toEqual([]);
    expect(c.requests).toHaveLength(1);
    expect(decision.command).toBeNull();
    expect(body(decision)).toContain('This chat does not read your lending positions (see them in Portfolio → DeFi positions). Tell me the exact amount.');
    expect(JSON.stringify(c.state)).not.toContain(OBLIGATION);
  });
  it('one message makes at most two lending reads in all (a port that never answers what was asked is not read a third time)', async () => {
    let calls = 0;
    const stubborn: ChannelLendingReads = { read: async (_request, previous) => { calls += 1; return previous ?? { owner: null }; } };
    const c = chat(stubborn);
    await c.say('Compare Kamino and Jupiter Lend for depositing USDC');
    expect(calls).toBe(2);
    expect(c.requests).toHaveLength(0);
  });
  it('an exact lending sentence carries the real-funds notice; WhatsApp authors it exactly as it authors a Solana transfer (no lending reads there)', async () => {
    for (const surface of ['TELEGRAM', 'WHATSAPP'] as const) {
      const exact = await decideTurn({ content: { kind: 'TEXT', text: 'supply 100 USDC to Kamino Lend on Solana' }, state: { ...freshState('EN'), greeted: true }, optedOut: false,
        interpret: null, support: 's', privacy: 'p', surface });
      expect(exact).toMatchObject({ action: 'PROPOSE', outcome: 'PROPOSED_EXACT', command: { type: 'ADD_CRYPTO_ACTION', input: { selection: { protocol: 'kamino-lend', market: 'kamino-main-usdc' } } },
        notes: ['Your wallet signs every transaction on Solana after your Review; Flofi never signs.'] });
      const transfer = await decideTurn({ content: { kind: 'TEXT', text: 'send 1 USDC to 9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin on Solana' },
        state: { ...freshState('EN'), greeted: true }, optedOut: false, interpret: null, support: 's', privacy: 'p', surface });
      expect(transfer).toMatchObject({ action: 'PROPOSE', outcome: 'PROPOSED_EXACT', command: { type: 'ADD_RH_TRANSFER' }, notes: [] });
    }
  });
  it('the exact chat grammar\'s closed lending code is said in its own words (EN and PT), never handed to a model', async () => {
    const c = chat(reads().port);
    const decision = await c.say('supply 100 USDC to Jupiter Lend as collateral');
    expect(decision).toMatchObject({ action: 'REPLY', outcome: 'SOLANA_LENDING_EARN_NOT_COLLATERAL' });
    expect(body(decision)).toContain('A Jupiter Lend Earn deposit is never collateral.');
    const pt = chat(reads().port);
    expect(body(await pt.say('deposite 100 USDC na Jupiter Lend como colateral'))).toContain('Um depósito no Jupiter Lend Earn nunca é garantia.');
    expect(c.requests).toHaveLength(0);
  });
});
