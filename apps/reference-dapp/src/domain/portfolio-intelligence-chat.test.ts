// SPDX-License-Identifier: AGPL-3.0-only
// CG-006: Portfolio Intelligence in the V2 chat. The analyses are built by the real service from FloFi's own wallet read (closed in-process RPC fake)
// and CoinGecko fixtures (mocked HTTP, real CG-001 provider); the chat engine, its reading and its answers are the real ones. Read only throughout.
import { SOLANA_MAINNET_CHAIN } from '@defi-workflow-engine/action-registry';
import { beforeAll, describe, expect, it } from 'vitest';
import { marketReader } from '../state/copilot-market-reads';
import { BONK, intelligence, NO_PRICE, OTHER, OTHER_USDC, OWNER, USDC, walletReader, WSOL } from '../test-utils/portfolio-fixtures';
import { answerAgentAsk, startTurn, type CopilotEnvironment, type CopilotReply, type CopilotVerified } from './copilot-conversation';
import { CopilotSession } from './copilot-session.test-harness';
import type { CopilotMarketFacts, CopilotMarketRead } from './market-intelligence-chat';
import { periodWritten, portfolioKey, portfolioLocalTurn, portfolioOwnerMatches, type PortfolioFact, type PortfolioView } from './portfolio-intelligence-chat';
import { shortAddress } from './wallet-portfolio';
import { parseVisual, type Visual } from './copilot-visuals';

const views = new Map<string, PortfolioView>();
beforeAll(async () => {
  const env = { COINGECKO_API_KEY: 'CG-portfolio-test-key-0123456789' };
  const own = intelligence({ env }).service, other = intelligence({ env, wallet: walletReader(1_000_000_000n, {}) }).service;
  for (const [service, owner, days] of [[own, OWNER, 1], [own, OWNER, 7], [own, OWNER, 30], [other, OTHER, 1]] as const) {
    const outcome = await service.analyze({ owner, days });
    if (!('analysis' in outcome)) throw new Error(outcome.code);
    views.set(portfolioKey(owner, days), { kind: outcome.kind, analysis: outcome.analysis });
  }
});
const verified = (owner: string | null): CopilotVerified => ({ orcaPrice: null, solanaOwner: null, lendingOwner: owner, orcaPositions: null, remaining: [] });
const served = (owner: string, days: number): PortfolioFact => {
  const view = views.get(portfolioKey(owner, days));
  return view ? { key: portfolioKey(owner, days), owner, days, view } : { key: portfolioKey(owner, days), owner, days, unavailable: 'PORTFOLIO_BALANCES_UNAVAILABLE' };
};
/** The web chat's read path, closed: portfolio reads from the analyses above; research reads answer "not configured" (CG-004's own path). */
function session(owner: string | null = OWNER, serve: (owner: string, days: number) => PortfolioFact = served) {
  const s = new CopilotSession([], null);
  s.verified = verified(owner);
  s.marketReader = (read: CopilotMarketRead): CopilotMarketFacts => read.kind === 'PORTFOLIO' ? { portfolio: [serve(read.owner, read.days)] }
    : read.kind === 'RESEARCH' ? { research: read.addresses.map(address => ({ address, unavailable: 'MARKET_DATA_NOT_CONFIGURED' })) } : {};
  return s;
}
const readOnly = (s: CopilotSession, reply: CopilotReply | null, workflow: unknown) => {
  expect(reply?.kind).toBe('ANSWER');
  expect(reply?.command).toBeUndefined();
  expect(s.pending).toBeNull();
  expect(s.workflow).toBe(workflow);
};

describe('price moves, performance and PnL an agent asked for', () => {
  it('say in one sentence what they cannot do, and are about the whole and the period that was asked', () => {
    const ask = (asked: object, replyLanguage: 'EN' | 'PT' = 'EN') => { const s = session(), text = 'how did it go this week, leaving stablecoins aside?', facts = { portfolio: [served(OWNER, 7)] }, env = { ...s.env(), agent: true, surface: 'WEB', portfolioReads: true, marketReads: true, replyLanguage } as CopilotEnvironment, start = startTurn(s.state, text, env);
      if (start.kind !== 'REMOTE') throw new Error('read without the model'); const answered = answerAgentAsk(start.turn, start.turn.before, { kind: 'PORTFOLIO', asked: asked as never }, { ...env, marketFacts: facts }, { first: true, result: { ok: true, text: '', intent: null, lifecycle: null } }); if (answered.kind !== 'REPLY') throw new Error(answered.kind); return answered.reply.text; };
    const plain = ask({ ask: 'MOVERS', days: 7 }); expect(plain.length).toBeGreaterThan(50);
    expect(ask({ ask: 'MOVERS', days: 7, unserved: 'EXCLUDED' })).toBe(`FloFi cannot leave a part out here, so this is about everything you have.\n\n${plain}`); expect(ask({ ask: 'MOVERS', days: 7, unserved: 'CONVERTED' })).toBe(`FloFi shows values in US dollars only.\n\n${plain}`);
    expect(ask({ ask: 'MOVERS', days: 7, unserved: 'EXCLUDED' }, 'PT')).toMatch(/^A FloFi não consegue deixar uma parte fora aqui, então isto é sobre tudo o que você tem\./);
  });
});

describe('portfolio questions in English and Portuguese, answered from the connected wallet\'s read', () => {
  it('"Analyze my Solana portfolio": every holding by exact mint, its value, share and 24h move, concentration, PnL availability and coverage, nothing proposed', () => {
    const s = session(), before = s.workflow, reply = s.say('Analyze my Solana portfolio.');
    expect(s.marketRequests).toEqual([{ kind: 'PORTFOLIO', owner: OWNER, days: 1 }]);
    readOnly(s, reply, before);
    const text = reply!.text;
    expect(text).toContain(`Solana wallet ${shortAddress(OWNER)}: ≈ $1,289.41 across the 5 holdings FloFi could value (a partial total).`);
    expect(text).toContain(`1. USDC (USD Coin) · mint ${USDC} · 500 USDC · ≈ $499.95 · 38.8% of the valued total · 24h price +0.01%`);
    expect(text).toContain('2. SOL (Solana) · native SOL · 2 SOL · ≈ $301.00');
    // Two holdings share the symbol USDC: each keeps its own mint and its own value.
    expect(text).toContain(`5. USDC (Wormhole USDC) · mint ${OTHER_USDC} · 50 USDC · ≈ $25.00`);
    expect(text).toContain(`6. NOPE (No Price) · mint ${NO_PRICE} · 1,000 NOPE · not valued: CoinGecko states no price for this mint`);
    expect(text).toContain('Concentration: the largest holding is 38.8% of the valued total; the three largest together');
    expect(text).toContain('CoinGecko\'s wallet PnL: needs a paid CoinGecko plan (Analyst or above). FloFi does not estimate it.');
    expect(text).toContain('Holdings without a value here: 1 (each line says why), so the total is partial.');
    expect(text).toContain('Tokens held outside the verified token list: 1, not identified or valued here.');
    expect(text).toContain('Wallet balances only: DeFi positions (lending deposits, liquidity) are not included.');
    expect(text).toContain('Balances: read on chain from Solana at');
    expect(text).toContain('Prices: CoinGecko onchain reference prices (GeckoTerminal), retrieved');
    expect(text).toContain('Read only: nothing was proposed, signed or sent.');
    // The list the next message refers to is these exact mints; the transcript keeps what FloFi did, never holdings or figures.
    expect(s.state.market?.list.map(token => token.address)).toEqual([USDC, WSOL, 'EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm', BONK, OTHER_USDC, NO_PRICE]);
    expect(s.state.transcript.at(-1)!.text).not.toMatch(/USDC|Bonk|NOPE|\$|\d/);
  });

  it('answers what the portfolio is worth, what makes up most of it, which holdings rose today and its 7-day performance, each kept to what was asked', () => {
    const value = session().say('What is my portfolio worth?')!;
    expect(value.text).toContain('≈ $1,289.41');
    expect(value.text).not.toContain('Concentration');
    expect(value.text).not.toContain('24h price');

    const allocation = session().say('Which assets represent most of my portfolio?')!;
    expect(allocation.text).toContain('Concentration: the largest holding is 38.8% of the valued total');

    const s = session(), movers = s.say('Which of my holdings increased in price today?')!;
    expect(s.marketRequests).toEqual([{ kind: 'PORTFOLIO', owner: OWNER, days: 1 }]);
    expect(movers.text).toContain('Up in price (the past 24 hours):\n2. SOL (Solana): +5%\n1. USDC (USD Coin): +0.01%');
    expect(movers.text).toContain('Down:\n4. Bonk: -10%');
    expect(movers.text).toContain('Unchanged: WIF (dogwifhat)');
    expect(movers.text).toContain('Not measured: USDC (Wormhole USDC) (CoinGecko states no 24h change); NOPE (No Price) (CoinGecko states no price for this mint)');
    expect(movers.text).toContain('These are price moves of the tokens (CoinGecko), not your profit or loss.');
    expect(movers.text).toContain('CoinGecko states a rolling 24-hour change, not a calendar day.');

    const w = session(), week = w.say('What was my portfolio performance over the last seven days?')!;
    expect(w.marketRequests).toEqual([{ kind: 'PORTFOLIO', owner: OWNER, days: 7 }]);
    expect(week.text).toContain('Period: the past 7 days (largest holdings first):');
    expect(week.text).toContain('2. SOL (Solana): price +7.5% · +$21.00 on the current balance');
    expect(week.text).toContain('Estimated value change from price moves on your current balances: +$34.41 (covers 5 of 5 valued holdings, ≈ $1,289.41 of value).');
    expect(week.text).toContain('It is not profit: deposits, withdrawals, transfers and trades in the period are not counted.');
    expect(week.text).toContain('FloFi cannot state your actual return over this period');
    expect(week.text).toContain('Start prices are daily closes from CoinGecko\'s charts');
  });

  it('answers in Portuguese: "Analise minha carteira Solana", "Quais ativos representam a maior parte da minha carteira?", "Qual foi o desempenho dos meus ativos hoje?"', () => {
    const s = session(), overview = s.say('Analise minha carteira Solana.')!;
    expect(s.marketRequests).toEqual([{ kind: 'PORTFOLIO', owner: OWNER, days: 1 }]);
    expect(overview.text).toContain(`Carteira Solana ${shortAddress(OWNER)}: ≈ US$ 1.289,41 nos 5 ativos que a FloFi conseguiu avaliar (total parcial).`);
    expect(overview.text).toContain(`1. USDC (USD Coin) · mint ${USDC} · 500 USDC · ≈ US$ 499,95 · 38,8% do total avaliado · preço 24h +0,01%`);
    expect(overview.text).toContain('2. SOL (Solana) · SOL nativo · 2 SOL');
    expect(overview.text).toContain('Somente saldos da carteira');
    expect(overview.text).toContain('Somente leitura: nada foi proposto, assinado ou enviado.');

    const allocation = session().say('Quais ativos representam a maior parte da minha carteira?')!;
    expect(allocation.text).toContain('Concentração: o maior ativo é 38,8% do total avaliado; os três maiores juntos');

    const t = session(), today = t.say('Qual foi o desempenho dos meus ativos hoje?')!;
    expect(t.marketRequests).toEqual([{ kind: 'PORTFOLIO', owner: OWNER, days: 1 }]);
    expect(today.text).toContain('Período: últimas 24 horas (maiores ativos primeiro):');
    expect(today.text).toContain('2. SOL (Solana): preço +5% · +US$ 14,33 no saldo atual');
    expect(today.text).toContain('Não é lucro: depósitos, saques, transferências e negociações no período não são contados.');
    expect(today.text).toContain('A FloFi não consegue informar o seu retorno real neste período');
  });
});

describe('follow-ups keep the exact holdings, for the wallet they were read for', () => {
  it('another period, research on a numbered holding, and an explicit swap into one go through the existing paths with the exact mint', () => {
    const s = session();
    s.say('Analyze my Solana portfolio.');
    const month = s.say('and over the last 30 days?')!;
    expect(s.marketRequests.at(-1)).toEqual({ kind: 'PORTFOLIO', owner: OWNER, days: 30 });
    expect(month.text).toContain('Period: the past 30 days (largest holdings first):');

    s.say('research the 2nd');
    expect(s.marketRequests.at(-1)).toEqual({ kind: 'RESEARCH', addresses: [WSOL] });

    // Analysis proposed nothing; an explicit request afterwards is CG-005's native Jupiter swap, into BONK by its exact mint and decimals.
    const swap = s.say('Swap 10 USDC into the 4th token')!;
    expect(swap.command?.type).toBe('ADD_SOLANA_SWAP');
    expect((swap.command as unknown as { input: Record<string, string> }).input).toMatchObject({ network: 'Solana', from: 'USDC', to: `${BONK}@5`, amount: '10' });

    const pt = session();
    pt.say('Analise minha carteira Solana.');
    const week = pt.say('e nos últimos 7 dias?')!;
    expect(pt.marketRequests.at(-1)).toEqual({ kind: 'PORTFOLIO', owner: OWNER, days: 7 });
    expect(week.text).toContain('Período: últimos 7 dias (maiores ativos primeiro):');
  });

  it('never picks one of two holdings by a shared symbol: FloFi asks which mint', () => {
    const s = session();
    s.say('Analyze my Solana portfolio.');
    const reply = s.say('research USDC')!;
    expect(reply.text).toContain('Several tokens in the list are called USDC');
    expect(reply.text).toContain(`1. USDC (USD Coin) · mint ${USDC}`);
    expect(reply.text).toContain(`5. USDC (Wormhole USDC) · mint ${OTHER_USDC}`);
  });
});

describe('wallet identity and isolation', () => {
  it('asks for a Solana wallet when none is connected, and reads nothing', () => {
    const s = session(null), reply = s.say('What is my portfolio worth?')!;
    expect(reply.text).toBe('Connect your Solana wallet to analyze its portfolio. FloFi reads its public balances; no signature is needed.');
    expect(s.marketRequests).toEqual([]);
  });

  it('drops one wallet\'s holdings when another connects, and never shows one owner\'s analysis to another', () => {
    const s = session();
    s.say('Analyze my Solana portfolio.');
    expect(s.state.market?.portfolio?.owner).toBe(OWNER);
    s.verified = verified(OTHER);
    const reply = s.say('research the 2nd')!;
    expect(reply.text).toContain('There is no list in this conversation to refer to yet.');
    expect(s.state.market ?? null).toBeNull();
    const other = s.say('Analyze my Solana portfolio.')!;
    expect(s.marketRequests.at(-1)).toEqual({ kind: 'PORTFOLIO', owner: OTHER, days: 1 });
    expect(other.text).toContain(`Solana wallet ${shortAddress(OTHER)}: ≈ $150.50 across 1 holdings.`);
    expect(other.text).not.toContain(shortAddress(OWNER));

    // A read answered for another owner than the one connected is not used.
    const crossed = session(OTHER, (_, days) => served(OWNER, days)), refused = crossed.say('What is my portfolio worth?')!;
    expect(refused.text).toContain('Your portfolio could not be analyzed right now (PORTFOLIO_UNAVAILABLE)');
    expect(refused.text).not.toContain('1,289.41');
  });

  it('the surface\'s reader keeps only an analysis of the owner and period asked, and closed codes otherwise', async () => {
    const view = views.get(portfolioKey(OWNER, 1))!;
    const reader = marketReader({ discover: async () => ({ ok: false, code: 'X' }), research: async () => ({ ok: false, code: 'X' }),
      portfolio: async ({ owner }) => owner === OWNER ? { ok: true, value: view } : owner === OTHER ? { ok: true, value: view } : { ok: false, code: 'PORTFOLIO_BUSY' } });
    expect((await reader({ kind: 'PORTFOLIO', owner: OWNER, days: 1 })).portfolio).toEqual([{ key: portfolioKey(OWNER, 1), owner: OWNER, days: 1, view }]);
    expect((await reader({ kind: 'PORTFOLIO', owner: OTHER, days: 1 })).portfolio).toEqual([{ key: portfolioKey(OTHER, 1), owner: OTHER, days: 1, unavailable: 'PORTFOLIO_INVALID_RESPONSE' }]);
    expect((await reader({ kind: 'PORTFOLIO', owner: OWNER, days: 7 })).portfolio?.[0]?.unavailable).toBe('PORTFOLIO_INVALID_RESPONSE');
    expect((await reader({ kind: 'PORTFOLIO', owner: WSOL, days: 1 })).portfolio?.[0]?.unavailable).toBe('PORTFOLIO_BUSY');
    const none = marketReader({ discover: async () => ({ ok: false, code: 'X' }), research: async () => ({ ok: false, code: 'X' }) });
    expect((await none({ kind: 'PORTFOLIO', owner: OWNER, days: 1 })).portfolio?.[0]?.unavailable).toBe('PORTFOLIO_UNAVAILABLE');
  });
});

describe('what portfolio intelligence does not read, and what keeps its routing', () => {
  it('says what it cannot answer: another network, a period past 30 days', () => {
    const s = session();
    expect(s.say('Analyze my Ethereum portfolio')!.text).toBe('Connect the wallet for each selected network to analyze your portfolio.');
    expect(s.say('Analyze my Polygon portfolio')!.text).toContain('Portfolio Intelligence covers Solana, Base');
    expect(s.say('How did my portfolio perform this year?')!.text).toContain('FloFi measures price moves over up to 30 days');
    expect(s.marketRequests).toEqual([]);
  });

  it('reads periods as written, and leaves requests to act, lending, market discovery and price questions to their routing', () => {
    expect(['the last seven days', 'últimos 7 dias', 'and over the last 30 days', 'two weeks', 'this month', 'today', 'hoje', '24h', 'and then', '90 days', 'this year']
      .map(periodWritten)).toEqual([7, 7, 30, 14, 30, 1, 1, 1, null, 'TOO_LONG', 'TOO_LONG']);
    for (const text of ['Sell my BONK', 'swap 10 USDC to SOL', 'send 5 USDC to my wallet', 'Troque todo o meu USDC por SOL', 'show my Kamino positions',
      'compare Kamino and Jupiter Lend USDC rates', 'trending solana tokens', 'What is the price of SOL?', 'research the 2nd', 'connect my wallet', 'is my wallet connected?'])
      expect(portfolioLocalTurn(text, null), text).toBeNull();
    // After a portfolio answer, other short questions keep their routing: a price question, a token's supply.
    const after = { list: [], ask: null, focus: [], portfolio: { owner: OWNER, ask: 'OVERVIEW' as const, days: 1 } };
    for (const text of ['What is the price of SOL today?', 'What is the total supply of BONK?', 'trending tokens today'])
      expect(portfolioLocalTurn(text, after), text).toBeNull();
    expect(portfolioLocalTurn('and which of them went up this week?', after)).toEqual({ kind: 'ANALYZE', ask: 'MOVERS', days: 7, chains: [SOLANA_MAINNET_CHAIN] });
    // Without a market-reading surface (a chat channel), FloFi never answers from here: the message keeps its routing (the model, unscripted here).
    const channel = new CopilotSession([], null);
    channel.verified = verified(OWNER);
    expect(() => channel.say('Analyze my Solana portfolio.')).toThrow('unexpected model call');
    expect(channel.marketRequests).toEqual([]);
  });
});

describe('mainnet portfolio scope and owner continuity', () => {
  const evm = '0x1111111111111111111111111111111111111111';
  it('drops pending orders and watches before resolving follow-ups for another EVM wallet', () => {
    for (const [first, next] of [['Swap 5 USDC into the first token', 'Use 25 USDC instead'], ['Monitor the first token daily', 'at 9 am']] as const) {
      const s = session(), chain = 'eip155:8453';
      s.wallet = evm;
      s.state = { ...s.state, market: { portfolio: { owner: evm, scope: { chains: [chain] }, ask: 'OVERVIEW', days: 1 }, ask: null, focus: [],
        list: [{ chain, address: '0x4200000000000000000000000000000000000006', decimals: 18, symbol: 'WETH', name: null }] } };
      s.say(first);
      expect(s.state.marketOrder ?? s.state.marketMonitor).toBeTruthy();
      s.wallet = '0x2222222222222222222222222222222222222222';
      expect(['PROPOSAL', 'AUTOMATION_PROPOSAL']).not.toContain(s.say(next, { failure: 'COPILOT_UNAVAILABLE' })?.kind);
      expect(s.state.market).toBeNull();
    }
  });
  it('selects only the requested networks and never substitutes another connected owner', () => {
    const s = session();
    s.wallet = evm;
    for (const [name, chain] of [['Ethereum', 'eip155:1'], ['Base', 'eip155:8453'], ['Arbitrum One', 'eip155:42161'], ['Robinhood Chain', 'eip155:4663']]) {
      s.say(`Analyze my ${name} portfolio`);
      expect(s.marketRequests.at(-1)).toEqual({ kind: 'PORTFOLIO', owner: evm, days: 1, scope: { chains: [chain] } });
    }
    s.say('Analyze my multichain portfolio');
    expect(s.marketRequests.at(-1)).toEqual({ kind: 'PORTFOLIO', owner: evm, days: 1, scope: { solana: OWNER,
      chains: expect.arrayContaining(['eip155:8453', 'eip155:1', 'eip155:42161', 'eip155:4663', SOLANA_MAINNET_CHAIN]) } });
    s.say('Analise minha carteira na Base e Solana');
    const scope = { chains: ['eip155:8453', SOLANA_MAINNET_CHAIN], solana: OWNER };
    expect(s.marketRequests.at(-1)).toEqual({ kind: 'PORTFOLIO', owner: evm, days: 1, scope });
    const portfolio = { owner: evm, scope, ask: 'OVERVIEW' as const, days: 1 };
    expect(portfolioOwnerMatches(portfolio, OWNER, evm)).toBe(true);
    expect(portfolioOwnerMatches(portfolio, OWNER, null)).toBe(false);
    expect(portfolioOwnerMatches(portfolio, OTHER, evm)).toBe(false);
    expect(portfolioKey(evm, 7, scope)).not.toBe(portfolioKey(evm, 7, { ...scope, solana: OTHER }));
    expect(portfolioLocalTurn('and over the last 7 days?', { portfolio, list: [], ask: null, focus: [] }))
      .toEqual({ kind: 'ANALYZE', ask: 'PERFORMANCE', days: 7, chains: scope.chains });
  });
});

// BUILD-FLOFI-COINGECKO-NOTIFICATIONS-PORTFOLIO-001 (P10): on the web the same analysis is FloFi's metrics, allocation chart and holdings table, with
// coverage and sources kept; balances' slot and per-holding full mints are left to the list and research. A chat channel keeps the lines above.
const blocks = (text: string): Visual[] => [...text.matchAll(/```flofi\n([\s\S]*?)\n```/g)].map(match => parseVisual(match[1]!)!).filter(Boolean);
describe('P10: the web chat\'s portfolio cards', () => {
  const web = () => { const s = session(); s.surface = 'WEB'; return s; };
  it('"Analyze my Solana portfolio" and "How is my wallet doing?": metrics, allocation by actual weights, holdings, coverage and one sources line', () => {
    for (const ask of ['Analyze my Solana portfolio.', 'How is my wallet doing?']) {
      const s = web(), reply = s.say(ask)!;
      expect(s.marketRequests).toEqual([{ kind: 'PORTFOLIO', owner: OWNER, days: 1 }]);
      expect(reply.markdown).toBe(true);
      const [metrics, allocation] = blocks(reply.text);
      expect(metrics).toMatchObject({ type: 'metrics', items: expect.arrayContaining([{ label: 'Total value (partial)', value: 1289.41, format: 'usd' },
        { label: 'Valued holdings', value: 5, format: 'number' }, { label: 'Largest holding', value: 38.8, format: 'percent' }]) });
      expect(allocation).toMatchObject({ type: 'bar', format: 'percent', items: expect.arrayContaining([{ label: 'USDC (USD Coin)', value: 38.8, asset: { symbol: 'USDC', mint: USDC } }]) });
      expect(reply.text).toContain('| # | Token | Balance | Value | Weight | 24h price |');
      expect(reply.text).toContain('| 1 | USDC \\(USD Coin\\) | 500 USDC | ≈ $499.95 | 38.8% | \\+0.01% |'.replace('≈ ', ''));
      expect(reply.text).toContain('NOPE \\(No Price\\): not valued: CoinGecko states no price for this mint');
      // Native SOL says so (wrapped SOL is a token row of its own); no Network column on a single network.
      expect(reply.text).toContain('| 2 | native SOL | 2 SOL |');
      expect(reply.text).toContain('Holdings without a value here: 1');
      expect(reply.text).toContain('Wallet balances only: DeFi positions');
      expect(reply.text).toContain('Balances read on chain');
      expect(reply.text).not.toContain('slot');
      expect(reply.text.replace(/```flofi\n[\s\S]*?\n```/g, '')).not.toContain(USDC);
      expect(s.state.market?.list.map(token => token.address)).toEqual([USDC, WSOL, 'EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm', BONK, OTHER_USDC, NO_PRICE]);
      expect(s.state.transcript.at(-1)!.text).not.toMatch(/USDC|Bonk|NOPE|\$|\d/);
    }
  });

  it('movers as a chart of the measured price changes, performance as an estimate with what it is not, and Portuguese', () => {
    const movers = web().say('Which of my holdings increased in price today?')!;
    expect(blocks(movers.text)[0]).toMatchObject({ type: 'bar', format: 'percent', items: expect.arrayContaining([{ label: 'SOL', value: 5, asset: { symbol: 'SOL', mint: WSOL } },
      { label: 'Bonk', value: -10, asset: expect.anything() }]) });
    expect(movers.text).toContain('Not measured: USDC \\(Wormhole USDC\\) \\(CoinGecko states no 24h change\\)');
    const week = web().say('What was my portfolio performance over the last seven days?')!;
    expect(blocks(week.text)[0]).toMatchObject({ type: 'metrics', items: expect.arrayContaining([{ label: 'Estimated change (the past 7 days)', value: 34.41, format: 'usd' }]) });
    expect(week.text).toContain('| SOL | \\+7.5% | \\+$21.00 |');
    expect(week.text).toContain('not your actual return');
    const pt = web(), overview = pt.say('Analise minha carteira Solana.')!;
    expect(blocks(overview.text)[0]).toMatchObject({ type: 'metrics', items: expect.arrayContaining([{ label: 'Valor total (parcial)', value: 1289.41, format: 'usd' }]) });
    expect(overview.text).toContain('| # | Token | Saldo | Valor | Peso | Preço 24h |');
    expect(overview.text).toContain('Somente leitura: nada foi proposto, assinado ou enviado.');
  });

  it('a chat channel keeps the plain lines (no blocks, no Markdown flag)', () => {
    const s = session();
    s.surface = 'TELEGRAM';
    const reply = s.say('Analyze my Solana portfolio.')!;
    expect(reply.markdown).toBeUndefined();
    expect(reply.text).not.toContain('```flofi');
    expect(reply.text).toContain(`1. USDC (USD Coin) · mint ${USDC} · 500 USDC`);
  });
});
