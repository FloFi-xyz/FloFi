// SPDX-License-Identifier: AGPL-3.0-only
// CG-009: natural-language variations of the Market Intelligence requests (EN/PT), beyond the phrases the builds were written with. Each message is
// read by FloFi's own deterministic parsers (no model, no network): what it reads, which exact mint it names, and what must keep its existing routing.
import { SOLANA_MAINNET_CHAIN } from '@defi-workflow-engine/action-registry';
import { describe, expect, it } from 'vitest';
import { marketExecutionRead } from './market-execution';
import { marketLocalTurn, marketSortWritten, type MarketContext, type MarketLocalTurn } from './market-intelligence-chat';
import { marketMonitorTurn, type MarketMonitorTurn } from './market-monitoring-chat';
import { portfolioLocalTurn } from './portfolio-intelligence-chat';

const WOJAK = '8J69rbLTzWWgUJziFY8jeu5tDwEPBwUz4pKBMr5rpump', BONK = 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263';
const WIF = 'EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm', WOJAK_TWO = 'Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE';
// A list of three tokens (WOJAK, Bonk, WIF); Bonk was researched last.
const LIST: MarketContext = { list: [{ address: WOJAK, symbol: 'WOJAK', name: 'Wojak', decimals: 6 }, { address: BONK, symbol: 'Bonk', name: 'Bonk', decimals: 5 },
  { address: WIF, symbol: 'WIF', name: 'dogwifhat', decimals: 6 }], ask: { mode: 'trending' }, focus: [{ address: BONK, symbol: 'Bonk', name: 'Bonk', decimals: 5 }] };
const DUPLICATES: MarketContext = { ...LIST, list: [...LIST.list, { address: WOJAK_TWO, symbol: 'WOJAK', name: 'Wojak Two', decimals: 6 }] };
const discovery = (text: string, context: MarketContext | null = LIST) => { const turn = marketLocalTurn(text, context); return turn?.kind === 'DISCOVER' ? turn.ask : turn; };
const mints = (turn: MarketLocalTurn | null) => turn?.kind === 'RESEARCH' ? [turn.token.address] : turn?.kind === 'COMPARE' ? turn.tokens.map(token => token.address) : turn;
const proposal = (turn: MarketMonitorTurn | null) => turn?.kind === 'PROPOSE' ? { mint: turn.token.address, ...turn.plan } : turn;
const order = (text: string, context: MarketContext = LIST) => { const read = marketExecutionRead(text, context);
  return read?.kind === 'ORDER' ? { ...read.order, mints: read.tokens.map(token => token.address) } : read; };

describe('discovery, search and filters', () => {
  it('reads trending and new-token questions however they name the subject', () => {
    for (const text of ['What is trending on Solana right now?', 'Show me the top trending memecoins', 'Quais tokens estão em alta na Solana?', 'Me mostra as moedas em alta'])
      expect(discovery(text), text).toEqual({ mode: 'trending' });
    for (const text of ['Any new tokens launched today?', 'Mostre os tokens novos na Solana']) expect(discovery(text), text).toEqual({ mode: 'new' });
  });
  it('searches by the name written after the search word, with or without "token"', () => {
    for (const text of ['Search for wojak on Solana', 'Procure o token wojak', 'Busque wojak na Solana', 'search wojak on solana'])
      expect(discovery(text), text).toEqual({ mode: 'search', query: 'wojak' });
    expect(discovery('Look up WIF pools')).toEqual({ mode: 'search', query: 'WIF' });
  });
  it('reads written criteria as a screen, asked for or not, and "at least" as a bound (never an order)', () => {
    const criteria = { liquidityUsd: { min: 500_000 }, volumeUsd: { min: 1_000_000 } };
    expect(discovery('Show Solana tokens with at least $500k liquidity and 24h volume over $1M')).toEqual({ mode: 'screen', criteria });
    expect(marketSortWritten('tokens with at least $500k liquidity')).toBeUndefined();
    expect(marketSortWritten('tokens with the least liquidity first')).toMatchObject({ by: 'liquidityUsd', direction: 'asc' });
    expect(discovery('Tokens com liquidez acima de 1 milhão e volume acima de 500 mil')).toEqual({ mode: 'screen', criteria: { liquidityUsd: { min: 1_000_000 }, volumeUsd: { min: 500_000 } } });
    // A refinement keeps the list it refines.
    expect(discovery('only those with volume above 500k')).toEqual({ mode: 'trending', criteria: { volumeUsd: { min: 500_000 } } });
    expect(discovery('só os com liquidez acima de 1M')).toEqual({ mode: 'trending', criteria: { liquidityUsd: { min: 1_000_000 } } });
  });
});

describe('research and comparison by exact mint', () => {
  it('researches the token a position, "it" or a price question names', () => {
    for (const [text, mint] of [['Research the second one', BONK], ['Tell me more about the third token', WIF], ['Analise o segundo', BONK], ['Fale mais sobre o primeiro token', WOJAK],
      ['What is the price of the second token?', BONK], ['Qual o preço do terceiro token?', WIF], ['Research WIF', WIF], [`research ${WIF}`, WIF], [WIF, WIF]] as const)
      expect(mints(marketLocalTurn(text, LIST)), text).toEqual([mint]);
  });
  it('compares positions, "them" and listed symbols, and asks when a symbol names two listed mints', () => {
    expect(mints(marketLocalTurn('Compare the first and the third', LIST))).toEqual([WOJAK, WIF]);
    expect(mints(marketLocalTurn('Compare o primeiro com o terceiro', LIST))).toEqual([WOJAK, WIF]);
    expect(mints(marketLocalTurn('How does the first compare with the second?', LIST))).toEqual([WOJAK, BONK]);
    expect(mints(marketLocalTurn('Compare them', LIST))).toEqual([WOJAK, BONK, WIF]);
    expect(mints(marketLocalTurn('Compare Bonk and WIF', LIST))).toEqual([BONK, WIF]);
    expect(mints(marketLocalTurn('compare wif vs bonk', LIST))).toEqual([WIF, BONK]);
    const shared = marketLocalTurn('Compare WOJAK and WIF', DUPLICATES);
    expect(shared).toMatchObject({ kind: 'AMBIGUOUS', name: 'WOJAK' });
    expect(shared?.kind === 'AMBIGUOUS' && shared.candidates.map(candidate => candidate.token.address)).toEqual([WOJAK, WOJAK_TWO]);
  });
  it('leaves requests to act and unrelated questions to their routing', () => {
    for (const text of ['Swap 10 USDC to SOL', 'What is a liquidity pool?', 'Find my last transfer', 'Search my history on Solana', 'Bridge 5 USDC to Base'])
      expect(marketLocalTurn(text, LIST), text).toBeNull();
  });
});

describe('monitoring: the token, the condition and the swap a person wrote', () => {
  it('reads price conditions in other words, with the exact mint of the position, of "it" or of a listed symbol in any case', () => {
    expect(proposal(marketMonitorTurn('Alert me if the second token goes above $0.05', LIST))).toEqual({ mint: BONK, type: 'PRICE', direction: 'ABOVE', threshold: '0.05', action: null });
    expect(proposal(marketMonitorTurn('Let me know when Bonk hits $0.00002', LIST))).toEqual({ mint: BONK, type: 'PRICE', direction: 'REACH', threshold: '0.00002', action: null });
    expect(proposal(marketMonitorTurn('Create a price alert for bonk at $0.00002', LIST))).toMatchObject({ mint: BONK, threshold: '0.00002' });
    expect(proposal(marketMonitorTurn('Notifique-me quando o Bonk subir acima de $0,00002', LIST))).toMatchObject({ mint: BONK, direction: 'ABOVE', threshold: '0.00002' });
    expect(proposal(marketMonitorTurn('Watch the third token and tell me if it falls below $1.50', LIST))).toMatchObject({ mint: WIF, direction: 'BELOW', threshold: '1.50' });
    expect(proposal(marketMonitorTurn('Me avise se o segundo token passar de $0,05', LIST))).toMatchObject({ mint: BONK, direction: 'ABOVE', threshold: '0.05' });
    expect(proposal(marketMonitorTurn('Ping me when it drops 15% from here', LIST))).toMatchObject({ mint: BONK, type: 'PERCENT', direction: 'DROP', percent: '15', reference: 'CURRENT' });
    expect(proposal(marketMonitorTurn('Quero ser avisado quando esse token cair 10% do preço atual', LIST))).toMatchObject({ mint: BONK, type: 'PERCENT', percent: '10', reference: 'CURRENT' });
    // A symbol two listed mints share is asked about; a symbol that is a word of the request never names a token.
    expect(marketMonitorTurn('Notify me when WOJAK reaches $1', DUPLICATES)).toMatchObject({ kind: 'AMBIGUOUS', name: 'WOJAK' });
    const drop: MarketContext = { ...LIST, list: [{ address: WIF, symbol: 'DROPS', name: 'Drops', decimals: 6 }, ...LIST.list], focus: [] };
    expect(marketMonitorTurn('Notify me when the price drops 10%', drop)).toBeNull();
  });
  it('reads schedules, and a Portuguese weekday is never a position ("toda segunda" is Monday, not the second token)', () => {
    expect(proposal(marketMonitorTurn('Monitore o terceiro token toda segunda às 18h', LIST))).toEqual({ mint: WIF, type: 'WATCH', frequency: 'WEEKLY', weekday: 1, time: '18:00' });
    expect(proposal(marketMonitorTurn('Monitore o segundo token toda sexta-feira às 9h', LIST))).toEqual({ mint: BONK, type: 'WATCH', frequency: 'WEEKLY', weekday: 5, time: '09:00' });
    expect(proposal(marketMonitorTurn('Monitore esse token toda quinta às 10h30', LIST))).toEqual({ mint: BONK, type: 'WATCH', frequency: 'WEEKLY', weekday: 4, time: '10:30' });
    expect(proposal(marketMonitorTurn('Keep an eye on this token every day at 9am', LIST))).toEqual({ mint: BONK, type: 'WATCH', frequency: 'DAILY', weekday: null, time: '09:00' });
    expect(proposal(marketMonitorTurn('Track WIF weekly on Monday at 18:00', LIST))).toEqual({ mint: WIF, type: 'WATCH', frequency: 'WEEKLY', weekday: 1, time: '18:00' });
    expect(proposal(marketMonitorTurn('Acompanhe esse token todo dia às 9h', LIST))).toMatchObject({ mint: BONK, type: 'WATCH', frequency: 'DAILY', time: '09:00' });
  });
  it('a swap written with a price condition is a conditional proposal, never an order to prepare now', () => {
    const conditional = ['If this token reaches $0.05, buy 25 USDC of it', 'Buy 25 USDC of it if it reaches $0.05', 'Quando esse token atingir $0,05, compre 25 USDC dele',
      'When the second token reaches $0.05 swap 25 USDC into it'];
    for (const text of conditional) {
      expect(proposal(marketMonitorTurn(text, LIST)), text).toMatchObject({ mint: BONK, type: 'PRICE', threshold: '0.05', action: { side: 'BUY', amount: '25' } });
      // The immediate order path (CG-005) never takes a request that carries a price condition.
      expect(marketExecutionRead(text, LIST), text).toBeNull();
    }
    // A sale of a Solana token is no order either: no automation can record it yet, so it is refused with that reason (BUILD-FLOFI-PRODUCT-FIX-006, P04).
    expect(marketMonitorTurn('Sell 1000000 of it once it rises above $0.00003', LIST)).toEqual({ kind: 'UNSUPPORTED', reason: 'SALE' });
    expect(marketExecutionRead('Se esse token cair 10%, venda 1000 dele', LIST)).toBeNull();
    expect(marketMonitorTurn('Se esse token cair 10%, venda 1000 dele', LIST)).toEqual({ kind: 'UNSUPPORTED', reason: 'SALE' });
    expect(marketMonitorTurn('Se esse token cair 10%, compre 25 USDC dele', LIST)).toMatchObject({ kind: 'ASK', reason: 'REFERENCE' });
    // An order with no condition is still an order (CG-005), and never a monitoring request.
    expect(marketExecutionRead('Buy 25 USDC of the second token', LIST)).toMatchObject({ kind: 'ORDER', order: { direction: 'BUY', amount: '25' } });
    expect(marketMonitorTurn('Buy 25 USDC of the second token', LIST)).toBeNull();
  });
  it('keeps SOL, ETH and BTC requests and questions on their existing paths', () => {
    for (const text of ['Notify me when ETH drops below $3000', 'Avise-me quando o SOL passar de $200', 'What happens when this token drops 10%?', 'What if it reaches $1?'])
      expect(marketMonitorTurn(text, LIST), text).toBeNull();
  });
});

describe('orders on a market token: what is spent and what is received', () => {
  // A portfolio answer's holdings (USDC, SOL, Bonk), as CG-006 lists them.
  const HOLDINGS: MarketContext = { list: [{ address: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', symbol: 'USDC', name: 'USD Coin', decimals: 6 },
    { address: 'So11111111111111111111111111111111111111112', symbol: 'SOL', name: 'Solana', decimals: 9 }, { address: BONK, symbol: 'Bonk', name: 'Bonk', decimals: 5 }], ask: null, focus: [] };
  it('an amount of the token itself is a sale, whatever the verb; an amount of another asset buys the token', () => {
    for (const text of ['Swap 1000 of the second token to USDC', 'Convert 1000 of the second token to USDC', 'Troque 1000 do segundo token por USDC', 'Swap 1000 Bonk to USDC', 'Sell 1000 Bonk for USDC'])
      expect(order(text), text).toMatchObject({ direction: 'SELL', amount: '1000', asset: 'USDC', mints: [BONK] });
    expect(order('Swap 1000 of the second token into SOL')).toMatchObject({ direction: 'SELL', amount: '1000', asset: 'SOL', mints: [BONK] });
    for (const text of ['Swap 10 USDC into the second token', 'Buy 10 USDC of the second token', 'Compre 10 USDC do segundo token', 'Swap 10 USDC to Bonk', 'Swap 10 USDC into this token'])
      expect(order(text), text).toMatchObject({ direction: 'BUY', amount: '10', asset: 'USDC', mints: [BONK] });
    expect(order('Swap 0.1 SOL into WIF')).toMatchObject({ direction: 'BUY', amount: '0.1', asset: 'SOL', mints: [WIF] });
    expect(order('Swap 1000 of the second token into the third token')).toMatchObject({ direction: 'PAIR', amount: '1000', mints: [BONK, WIF] });
    // "Buy 1000 of ..." names no asset to spend: the amount is asked for, never read as a sale.
    expect(order('Buy 1000 of the second token')).toMatchObject({ direction: 'BUY', amount: null });
  });
  it('reads a holding of a portfolio answer by its position, as it reads a listed token', () => {
    expect(order('Swap 5 of the first holding into SOL', HOLDINGS)).toMatchObject({ direction: 'SELL', amount: '5', asset: 'SOL', mints: [HOLDINGS.list[0]!.address] });
    expect(order('Sell 1000 of the third holding for USDC', HOLDINGS)).toMatchObject({ direction: 'SELL', amount: '1000', asset: 'USDC', mints: [BONK] });
    expect(order('Venda 1000 do terceiro ativo por USDC', HOLDINGS)).toMatchObject({ direction: 'SELL', amount: '1000', asset: 'USDC', mints: [BONK] });
    expect(order('Swap 1 SOL into the third holding', HOLDINGS)).toMatchObject({ direction: 'BUY', amount: '1', asset: 'SOL', mints: [BONK] });
  });
});

describe('portfolio questions', () => {
  it('reads the same questions in English and Portuguese', () => {
    for (const text of ['Analyze my Solana portfolio', 'How is my wallet doing?', 'What do I hold?', 'Analise minha carteira Solana', 'Como está minha carteira?'])
      expect(portfolioLocalTurn(text, null), text).toEqual({ kind: 'ANALYZE', ask: 'OVERVIEW', days: 1, .../solana/i.test(text) ? { chains: [SOLANA_MAINNET_CHAIN] } : {} });
    expect(portfolioLocalTurn('How did my portfolio perform over the last 30 days?', null)).toEqual({ kind: 'ANALYZE', ask: 'PERFORMANCE', days: 30 });
    expect(portfolioLocalTurn('Qual o desempenho da minha carteira nos últimos 7 dias?', null)).toEqual({ kind: 'ANALYZE', ask: 'PERFORMANCE', days: 7 });
    expect(portfolioLocalTurn('Quanto vale meu portfólio?', null)).toEqual({ kind: 'ANALYZE', ask: 'VALUE', days: 1 });
    // Lending positions and requests to act keep their routing.
    for (const text of ['show my Kamino positions', 'Sell half of my holdings']) expect(portfolioLocalTurn(text, null), text).toBeNull();
  });
});

// Sentences an independent review found misread by the first CG-009 wording changes: each keeps the reading it had before (or a safer one).
describe('what the broader wording must not capture', () => {
  // The chat's order for one message: monitoring, portfolio, market questions, then orders.
  const route = (text: string) => marketMonitorTurn(text, LIST) ?? portfolioLocalTurn(text, LIST) ?? marketLocalTurn(text, LIST) ?? marketExecutionRead(text, LIST);
  it('spending another asset is a purchase, never a sale of the token', () => {
    for (const text of ['Swap 50 of my USDC into the second token', 'Troque 50 do meu USDC pelo segundo token', 'Convert 10 of my USDC to the third token'])
      expect(order(text), text).toMatchObject({ direction: 'BUY', asset: 'USDC' });
    expect(order('Trade 2 SOL for 1000 Bonk')).toMatchObject({ direction: 'BUY', amount: '2', asset: 'SOL', mints: [BONK] });
  });
  it('a price or cost question about another asset, a network or a transaction is not research on a token', () => {
    for (const text of ['Notify me when the price of Ethereum drops below $3000', 'Me avise quando o preço do Ethereum cair abaixo de $3000',
      'Alert me when the price of ETH on Arbitrum goes above $4000', 'Quanto custa a ponte para a Arbitrum?', 'Quanto custa o gás na Base?', 'What is the price of gas on Base?',
      'Quanto custa essa transação?', 'What is the price of SOL?']) expect(route(text), text).toBeNull();
    expect(mints(marketLocalTurn('Quanto vale esse token?', LIST))).toEqual([BONK]);
    expect(mints(marketLocalTurn('What is the price of it?', LIST))).toEqual([BONK]);
  });
  it('a search word followed by what is searched keeps its list; activity, routes and liquidity requests are not market questions', () => {
    expect(discovery('Find new tokens on Solana')).toEqual({ mode: 'new' });
    expect(discovery('Find trending memecoins on Solana')).toEqual({ mode: 'trending' });
    expect(discovery('Encontre moedas em alta')).toEqual({ mode: 'trending' });
    expect(discovery('Find coins named wojak')).toEqual({ mode: 'search', query: 'wojak' });
    expect(discovery('Find memecoins with liquidity above 100k')).toEqual({ mode: 'screen', criteria: { liquidityUsd: { min: 100_000 } } });
    expect(discovery('Tokens com liquidez maior que 1 milhão e volume acima de 500 mil')).toEqual({ mode: 'screen', criteria: { liquidityUsd: { min: 1_000_000 }, volumeUsd: { min: 500_000 } } });
    for (const text of ['Find my USDC transfers on Solana', 'Busque minhas transações de USDC na Solana', 'Find the best route for USDC on Solana', 'Busque novos tokens',
      'Provide liquidity between 150 and 200 in the SOL/USDC pool', 'Adicione liquidez entre 150 e 200 no pool SOL/USDC', 'Remove liquidity from the SOL/USDC pool when TVL is below $1M'])
      expect(route(text), text).toBeNull();
  });
  it('a condition is never prepared as an order for now, and one written on SOL is never moved to the token named', () => {
    for (const text of ['If SOL drops below $100, buy 25 USDC of the second token', 'When SOL drops below $100, buy 25 USDC of the second token',
      'When Bonk hits 0.00003, buy 25 USDC of it', 'Buy 25 USDC of the second token when it dips']) expect(route(text), text).toBeNull();
    // An order for now that only mentions a percentage or "if possible" stays an order.
    expect(order('Swap 10 USDC into the 1st token with 1% slippage if possible')).toMatchObject({ direction: 'BUY', amount: '10', asset: 'USDC', mints: [WOJAK] });
    expect(marketMonitorTurn('Swap 10 USDC into it with 1% slippage if possible', LIST)).toBeNull();
    expect(order('Troque 20 dólares pelo token que se chama Bonk')).toMatchObject({ direction: 'BUY', amount: '20', mints: [BONK] });
  });
  it('asks instead of guessing an amount, a direction or a thousands separator in a condition', () => {
    for (const text of ['When it reaches $0.05, buy it', 'When it reaches $0.05, buy 1,000 USDC of it'])
      expect(marketMonitorTurn(text, LIST), text).toMatchObject({ kind: 'ASK', reason: 'AMOUNT' });
    expect(marketMonitorTurn('When it reaches $0.05, sell 25% of it', LIST)).toEqual({ kind: 'UNSUPPORTED', reason: 'SALE' });
    expect(marketMonitorTurn('Notify me when it goes above $0.05, it is under that now', LIST)).toMatchObject({ kind: 'ASK', reason: 'THRESHOLD' });
    expect(proposal(marketMonitorTurn('Let me know when Bonk goes above 0.00002 USD', LIST))).toMatchObject({ mint: BONK, direction: 'ABOVE', threshold: '0.00002' });
  });
  it('reads a Portuguese ordinal as a position and a weekday as the schedule', () => {
    expect(proposal(marketMonitorTurn('Monitore a segunda moeda toda sexta às 9h', LIST))).toMatchObject({ mint: BONK, type: 'WATCH', frequency: 'WEEKLY', weekday: 5, time: '09:00' });
    expect(marketMonitorTurn('Monitore a segunda moeda às 9h', LIST)).toMatchObject({ kind: 'ASK', reason: 'SCHEDULE', token: { address: BONK } });
    expect(proposal(marketMonitorTurn('Monitore a moeda na segunda posição diariamente às 9h', LIST))).toMatchObject({ mint: BONK, type: 'WATCH', frequency: 'DAILY' });
    expect(proposal(marketMonitorTurn('Monitore esse token semanalmente, sexta às 9h', LIST))).toMatchObject({ mint: BONK, type: 'WATCH', frequency: 'WEEKLY', weekday: 5 });
  });
  it('a question about the wallet itself or a lending protocol is not a portfolio analysis', () => {
    for (const text of ['What is FloFi doing with my wallet?', 'How is my wallet secured?', 'What do I hold on Aave?']) expect(portfolioLocalTurn(text, null), text).toBeNull();
  });
});
