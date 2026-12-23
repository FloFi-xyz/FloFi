// SPDX-License-Identifier: AGPL-3.0-only
// CG-008: Market Monitoring in the chat. CoinGecko answers are mocked HTTP fixtures (tests only), read through the real CG-001 provider, CG-002
// Market Discovery and CG-003 Token Intelligence; the chat engine and the Automations definition are the real ones. A proposal is an automation the
// owner creates through the existing card: nothing is created, quoted, simulated, signed or sent here.
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { SOLANA_MAINNET_CHAIN } from '@defi-workflow-engine/action-registry';
import { createCoinGeckoOnchainProvider } from '../server/coingecko-onchain';
import { createMarketDiscovery, type DiscoveryRead } from '../server/market-discovery';
import { createTokenIntelligence } from '../server/token-intelligence';
import { validateAutomationInput, type AutomationInput } from '../automations/definition';
import { CopilotSession } from './copilot-session.test-harness';
import { discoveryView, MARKET_READS_PER_TURN, marketAskKey, researchView, type CopilotMarketFacts, type CopilotMarketRead, type MarketDiscoveryView, type MarketResearchView } from './market-intelligence-chat';
import { automationWalletKind } from './copilot-automation';
import { alertRequest, marketMonitorAnswer, marketMonitorAskText, marketMonitorTurn, priceDecimal } from './market-monitoring-chat';
import { registerNetworkCatalog, resetNetworkCatalogs } from './asset-catalogs';
import { TOKEN_SALE_UNAVAILABLE } from './automation-token';
import { baseCatalog } from '../server/base-mainnet.test-harness';
import { automationCreated, type CopilotReply } from './copilot-conversation';

const KEY = 'CG-monitor-test-key-0123456789';
const WSOL = 'So11111111111111111111111111111111111111112', USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const WOJAK = '8J69rbLTzWWgUJziFY8jeu5tDwEPBwUz4pKBMr5rpump', WOJAK2 = 'Wojak2222222222222222222222222222222222pump';
const BONK = 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263', WIF = 'EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm';
const P = ['FDrY5i5kuadZ1ik8gPS26qjj9Rw9mpufXMegGC2HNSP7', '8sLbNZoA1cfnvMJLPfp98ZLAnFSYCFApfJKMbiXNLwxj', 'Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE',
  '58oQChx4yWmvKdwLLZzBi4ChoCc2fqCUWBkwMihLYQo2'];
const tokenResource = (address: string, name: string, symbol: string, decimals: number | null = 6) =>
  ({ id: `solana_${address}`, type: 'token', attributes: { address, name, symbol, decimals } });
const INCLUDED = [tokenResource(WOJAK, 'Wojak', 'WOJAK'), tokenResource(WOJAK2, 'Wojak Two', 'WOJAK'), tokenResource(BONK, 'Bonk', 'BONK', 5),
  tokenResource(WIF, 'dogwifhat', 'WIF'), tokenResource(WSOL, 'Wrapped SOL', 'SOL', 9), tokenResource(USDC, 'USDC', 'USDC'), { id: 'raydium', type: 'dex', attributes: { name: 'Raydium' } }];
const pool = (address: string, base: string, quote: string) => ({
  id: `solana_${address}`, type: 'pool',
  attributes: { address, name: 'pool', base_token_price_usd: '0.00217', quote_token_price_usd: '119.5', reserve_in_usd: '300000', fdv_usd: '2100000', market_cap_usd: null,
    pool_created_at: new Date(Date.now() - 36_000_000).toISOString(), price_change_percentage: { h24: '-12.5' }, volume_usd: { h24: '900000' },
    transactions: { h24: { buys: 10, sells: 5, buyers: 8, sellers: 4 } } },
  relationships: { base_token: { data: { id: `solana_${base}`, type: 'token' } }, quote_token: { data: { id: `solana_${quote}`, type: 'token' } },
    dex: { data: { id: 'raydium', type: 'dex' } } },
});
const POOLS = { data: [pool(P[0]!, WOJAK, WSOL), pool(P[1]!, USDC, BONK), pool(P[2]!, WIF, WSOL), pool(P[3]!, WOJAK2, WSOL)], included: INCLUDED };
const SYMBOLS: Record<string, string> = { [WOJAK]: 'WOJAK', [BONK]: 'BONK', [WIF]: 'WIF' };
// BONK's reference price is far below a cent (a low-priced token); WIF's is above a dollar.
const PRICES: Record<string, string> = { [WOJAK]: '0.00217', [BONK]: '0.0000123456789', [WIF]: '1.84' };
const tokenAnswer = (address: string) => ({
  data: { id: `solana_${address}`, type: 'token', attributes: { address, name: SYMBOLS[address], symbol: SYMBOLS[address], decimals: address === BONK ? 5 : 6,
    price_usd: PRICES[address], fdv_usd: '2100000', total_reserve_in_usd: '210000', volume_usd: { h24: '0' }, market_cap_usd: null }, relationships: { top_pools: { data: [] } } } });
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
function route(url: string): Response {
  if (/trending_pools|search\/pools|new_pools/.test(url)) return json(POOLS);
  const mint = [WOJAK, BONK, WIF].find(address => url.includes(`/tokens/${address}`));
  if (!mint) return json({ errors: [{ status: '404' }] }, 404);
  if (url.endsWith('/info')) return json({}, 503);
  if (url.includes('/pools?')) return json({ data: POOLS.data.filter(item => JSON.stringify(item).includes(mint)), included: INCLUDED });
  if (url.includes('/ohlcv/') || url.includes('/trades')) return json({ data: [] });
  return json(tokenAnswer(mint));
}
const VIEWS: Partial<Record<string, MarketDiscoveryView>> = {};
const RESEARCH: Record<string, { view: MarketResearchView }> = {};
beforeAll(async () => {
  const provider = createCoinGeckoOnchainProvider({ env: { COINGECKO_API_KEY: KEY }, fetcher: vi.fn(async (url: string) => route(url)), sleep: async () => {} });
  const discovery = createMarketDiscovery({ provider }), intelligence = createTokenIntelligence({ provider });
  const ok = (read: DiscoveryRead) => { if (read.kind !== 'OK' && read.kind !== 'EMPTY') throw new Error(read.kind); return discoveryView(read.result, read.kind); };
  VIEWS.trending = ok(await discovery.trending({ chain: SOLANA_MAINNET_CHAIN, limit: 20 }));
  for (const mint of [WOJAK, BONK, WIF]) {
    const outcome = await intelligence.research({ chain: SOLANA_MAINNET_CHAIN, address: mint });
    if (outcome.kind !== 'OK' && outcome.kind !== 'PARTIAL') throw new Error(outcome.kind);
    RESEARCH[mint] = { view: researchView(outcome.kind, outcome.research) };
  }
});
/** The web chat's market read path, closed (reads answered from the views above); `down` makes every read fail with that code. */
function session(down: string | null = null) {
  const s = new CopilotSession([], null);
  s.marketReader = (read: CopilotMarketRead): CopilotMarketFacts => read.kind === 'DISCOVER'
    ? { discoveries: [down ? { key: marketAskKey(read.ask), unavailable: down } : { key: marketAskKey(read.ask), view: VIEWS.trending! }] }
    : read.kind === 'RESEARCH' ? { research: read.addresses.map(address => down ? { address, unavailable: down } : { address, ...RESEARCH[address] }) } : {};
  return s;
}
const listed = () => { const s = session(); s.say('Show me trending tokens on Solana'); return s; };
const researched = () => { const s = listed(); s.say('Research the second token'); return s; };
/** The automation a monitoring proposal carries: valid under the Automations definition, and nothing applied to the workflow. */
function proposal(s: CopilotSession, reply: CopilotReply | null): AutomationInput & Readonly<Record<string, unknown>> {
  expect(reply?.kind).toBe('AUTOMATION_PROPOSAL');
  expect(reply?.command).toBeUndefined();
  expect(s.pending).toBeNull();
  // Answered by FloFi itself: no model call.
  expect(s.turns.at(-1)).toMatchObject({ local: 'ENGINE', request: null });
  const input = reply!.automation!;
  expect(validateAutomationInput(input, Date.now()).ok).toBe(true);
  expect(s.state.automation).toEqual({ input, created: false });
  return input as AutomationInput & Readonly<Record<string, unknown>>;
}
const tokenRef = (mint: string, decimals: number, symbol: string) => ({ network: 'solana', mint, decimals, symbol });

describe('price conditions on a token of this conversation, by its exact mint', () => {
  it('"Notify me when the second token reaches $0.05": the exact BONK mint, its direction from CoinGecko\'s current reference price, checked every 15 minutes', () => {
    const s = listed();
    const reply = s.say('Notify me when the second token reaches $0.05');
    const input = proposal(s, reply);
    expect(input).toMatchObject({ kind: 'PRICE_TRIGGER', action: null, condition: { type: 'PRICE_ABOVE', asset: 'TOKEN', token: tokenRef(BONK, 5, 'BONK'), threshold: '0.05',
      checkEveryMinutes: 15 } });
    // "Reaches" needed the current price: one research read on that exact mint.
    expect(s.marketRequests.at(-1)).toEqual({ kind: 'RESEARCH', addresses: [BONK] });
    const text = reply!.text;
    expect(text).toContain(`mint ${BONK}`);
    expect(text).toContain('every 15 minutes');
    expect(text).toContain('not in real time');
    expect(text).toContain('never a quote');
    expect(text).toContain('"Reaches" is read from the current price');
    // The transcript (what a model may later read) keeps what FloFi did, never the token's mint, symbol or figures.
    const said = s.state.transcript.at(-1)!.text;
    expect(said).not.toContain(BONK);
    expect(said).not.toContain('BONK');
    expect(said).not.toContain('0.05');
  });
  it('reads Portuguese, with a decimal comma: "Avise-me quando o segundo token atingir $0,05."', () => {
    const s = listed();
    const reply = s.say('Avise-me quando o segundo token atingir $0,05.');
    expect(proposal(s, reply).condition).toMatchObject({ type: 'PRICE_ABOVE', token: { mint: BONK }, threshold: '0.05' });
    expect(reply!.text).toContain('Verificado periodicamente, não em tempo real');
    expect(reply!.text).toContain('receber notificações');
    expect(reply!.text).not.toMatch(/execução|assinatura|swap|simulação/i);
  });
  it('keeps a price far below a cent exactly as written, and a stated direction without a read', () => {
    const s = listed();
    const reads = s.marketRequests.length;
    const input = proposal(s, s.say('Alert me when the second token falls below $0.0000001234'));
    expect(input.condition).toMatchObject({ type: 'PRICE_BELOW', token: { mint: BONK, decimals: 5 }, threshold: '0.0000001234' });
    // The list stated BONK's decimals and the direction was written: nothing else was read.
    expect(s.marketRequests.length).toBe(reads);
  });
  it('"Tell me when this token drops 10% from its current price": the current reference price is read and stated, never rounded to zero', () => {
    const s = researched();
    const reply = s.say('Tell me when this token drops 10% from its current price');
    const input = proposal(s, reply);
    expect(input.condition).toMatchObject({ type: 'PERCENT_DROP', asset: 'TOKEN', token: { mint: BONK }, reference: '0.0000123456789', percent: '10' });
    expect(reply!.text).toContain('when it falls 10% from $0.0000123456789');
    expect(reply!.text).toContain('receiving notifications');
    expect(reply!.text).not.toMatch(/execution|signature|manifest|simulation|swap/i);
  });
  it('asks for the reference of a percentage when none is written, and measures from a stated price', () => {
    const s = researched();
    expect(s.say('Notify me when this token rises 25%')!.text).toContain('From which price should the percentage be measured');
    expect(s.state.automation ?? null).toBeNull();
    expect(proposal(s, s.say('Notify me when this token rises 25% from $0.00002')).condition).toMatchObject({ type: 'PERCENT_RISE', reference: '0.00002', percent: '25' });
  });
  it('monitors a pasted mint with no list in the conversation (its decimals from CoinGecko)', () => {
    const s = session();
    const input = proposal(s, s.say(`Notify me when ${WIF} rises above $2`));
    expect(input.condition).toMatchObject({ type: 'PRICE_ABOVE', token: tokenRef(WIF, 6, 'WIF'), threshold: '2' });
    expect(s.marketRequests).toEqual([{ kind: 'RESEARCH', addresses: [WIF] }]);
  });
  it('a second request replaces the proposal FloFi showed (the automation FAQ does not take it)', () => {
    const s = listed();
    proposal(s, s.say('Notify me when the second token reaches $0.05'));
    const input = proposal(s, s.say('Notify me when the third token falls below $1.5'));
    expect(input.condition).toMatchObject({ type: 'PRICE_BELOW', token: { mint: WIF }, threshold: '1.5' });
  });
});

describe('a prepared swap only when the person asks for one', () => {
  it('"When this token reaches $0.05, prepare a swap of 10 USDC into it": a Jupiter swap USDC into the exact mint, prepared at the crossing for Review and signing', () => {
    const s = researched();
    const reply = s.say('When this token reaches $0.05, prepare a swap of 10 USDC into it.');
    const input = proposal(s, reply);
    expect(input).toMatchObject({ kind: 'PRICE_TRIGGER', action: { kind: 'ROUTE', asset: 'TOKEN', token: tokenRef(BONK, 5, 'BONK'), side: 'BUY', network: 'solana', amount: '10' },
      limits: { maxAmountPerExecution: '10' } });
    expect(reply!.text).toContain('Jupiter swap of 10 USDC into BONK on Solana');
    expect(reply!.text).toContain('for you to review and sign');
    expect(reply!.text).toContain('Nothing is authorized, spent or sent');
  });
  it('a sale no automation can prepare is refused with the reason its card gives, never proposed; a swap with no amount is asked, never assumed', () => {
    const s = researched();
    // A Solana token is spent by its mint, which a proposal cannot record: such a rule failed unseen at every crossing.
    for (const text of ['When this token rises above $0.001, sell 5000 of it', 'When this token rises above $0.001, sell 25% of it', 'Sell 1000 of this token every Monday at 9am']) {
      const refused = s.say(text);
      expect(refused?.kind, text).toBe('UNSUPPORTED'); expect(refused?.automation, text).toBeUndefined();
      expect(refused!.text, text).toBe(`${TOKEN_SALE_UNAVAILABLE} A price alert is still possible.`);
    }
    const asked = s.say('When this token reaches $0.05, buy it')!.text;
    expect(asked).toContain('How much should the prepared swap use?'); expect(asked).not.toContain('sell');
  });
  it('a scheduled report never prepares a trade', () => {
    const s = researched();
    const reply = s.say('Monitor this token daily at 9h and buy 10 USDC of it');
    expect(reply?.kind).toBe('UNSUPPORTED');
    expect(reply?.automation).toBeUndefined();
  });
});

describe('scheduled price reports', () => {
  it('"Monitore esse token diariamente": FloFi asks the time, and the next message completes the existing daily watch with the exact token', () => {
    const s = researched();
    const asked = s.say('Monitore esse token diariamente.');
    expect(asked?.kind).toBe('ANSWER');
    expect(asked!.text).toContain('Em que horário');
    const input = proposal(s, s.say('às 9h'));
    expect(input).toMatchObject({ kind: 'DAILY_WATCH', schedule: { frequency: 'DAILY', weekday: null, time: '09:00', timezone: 'UTC' }, watch: { assets: [], tokens: [tokenRef(BONK, 5, 'BONK')] } });
  });
  it('"Monitor the token we just researched" asks how; a weekly report keeps its weekday', () => {
    const s = researched();
    expect(s.say('Monitor the token we just researched')!.text).toContain('How should FloFi monitor BONK?');
    expect(proposal(s, s.say('every Monday at 18:30')).schedule).toEqual({ frequency: 'WEEKLY', weekday: 1, time: '18:30', timezone: 'UTC' });
  });
  it('FloFi\'s question serves the next message only', () => {
    const s = researched();
    s.say('Monitore esse token diariamente.');
    s.say('Show me trending tokens on Solana');
    expect(s.state.marketMonitor ?? null).toBeNull();
  });
});

describe('identity, ambiguity and the existing paths', () => {
  it('never picks a token by a symbol two listed mints share', () => {
    const s = listed();
    const reply = s.say('Notify me when WOJAK reaches $0.01');
    expect(reply?.kind).toBe('ANSWER');
    expect(reply!.text).toContain(WOJAK);
    expect(reply!.text).toContain(WOJAK2);
    expect(reply?.automation).toBeUndefined();
  });
  it('"Notify me when SOL rises above $200" is an alert on the deployment\'s verified feed, whole and with no model, even after a list', () => {
    const s = listed();
    // C04: every draft used to need a side, so this reached the model and was asked for a trade. FloFi reads it itself now; the token list still has no part in it.
    expect(s.say('Notify me when SOL rises above $200')).toMatchObject({ kind: 'AUTOMATION_PROPOSAL', automation: { kind: 'PRICE_TRIGGER', action: null,
      expression: { root: { op: 'IS', metric: 'PRICE', subject: { asset: 'SOL' }, comparison: 'GT', value: '200' } } } });
    expect(marketMonitorTurn('Notify me when SOL rises above $200', s.state.market ?? null)).toBeNull();
    expect(marketMonitorTurn(`Notify me when ${WSOL} rises above $200`, null)).toBeNull();
  });
  it('says when a position is not in the list, or no list exists', () => {
    expect(listed().say('Notify me when the ninth token reaches $1')!.text).toContain('That position is not in the list');
    expect(session().say('Notify me when the second token reaches $1')!.text).toContain('no list in this conversation');
  });
  it('a failed or rate-limited read proposes nothing (no price, no guess)', () => {
    const s = listed();
    s.marketReader = read => read.kind === 'RESEARCH' ? { research: read.addresses.map(address => ({ address, unavailable: 'MARKET_DATA_RATE_LIMITED' })) } : {};
    const reply = s.say('Notify me when the second token reaches $0.05');
    expect(reply?.kind).toBe('ANSWER');
    expect(reply!.text).toContain('CoinGecko is limiting requests');
    expect(reply?.automation).toBeUndefined();
    expect(s.state.automation ?? null).toBeNull();
  });
  it('a question about a price is not a request to monitor', () => {
    const s = researched();
    expect(marketMonitorTurn('What happens when this token drops 10%?', s.state.market ?? null)).toBeNull();
  });
});

describe('price precision', () => {
  it('writes a reference price as its shortest exact decimal, never rounded to zero or written with binary noise', () => {
    expect(priceDecimal(0.05)).toBe('0.05');
    expect(priceDecimal(1.23e-7)).toBe('0.000000123');
    expect(priceDecimal(0.0000123456789)).toBe('0.0000123456789');
    expect(priceDecimal(123.456)).toBe('123.456');
    expect(priceDecimal(1e-19)).toBeNull();
    expect(priceDecimal(0)).toBeNull();
    expect(priceDecimal(Number.NaN)).toBeNull();
  });
});

describe('one price condition, or nothing of it (C04)', () => {
  const wif = { address: WIF, symbol: 'WIF', name: 'dogwifhat', decimals: 6 }, context = { list: [wif], ask: null, focus: [wif] };
  it.each(["Notify me when this token isn't above $2", 'Me avise quando este token deixar de estar acima de $2', "Notify me when this token's market cap rises above $2 million", 'Notify me when WIF fails to rise above $2', 'Notify me when this token rises above $2 today', 'Notify me when $2 is above this token',
    "Buy 10 USDC of this token when it doesn't drop below $2", 'Buy 10 USDC of WIF when it drops below $2 for 2 hours', 'Buy 10 USDC of WIF when it drops below $2 and not on weekends', 'Buy 10 USDC of WIF when it drops below $2 and send it to my other wallet', 'Me avise quando este token cair abaixo de $2 na segunda'])('%s is not read as less than it says', text => expect(marketMonitorTurn(text, context)).toBeNull());
  it('the slippage limit of the swap is not a move of the price', () => {
    const turn = marketMonitorTurn('Buy 10 USDC of this token when it drops below $2 with 5% slippage', context);
    expect(turn).toMatchObject({ kind: 'PROPOSE', plan: { type: 'PRICE', direction: 'BELOW', threshold: '2', action: { side: 'BUY', amount: '10', slippageBps: 500 } } });
    if (turn?.kind === 'PROPOSE') expect(marketMonitorAnswer(turn, undefined, false, 'UTC', Date.now(), 'EN').automation).toMatchObject({ action: { slippageBps: 500 } });
  });
  it('a “not” is kept by the reader of whole conditions', () => {
    const s = researched(), reply = s.say("Notify me when this token isn't above $2");
    expect(reply?.automation).toMatchObject({ action: null, expression: { root: { op: 'NOT', node: { metric: 'PRICE', comparison: 'GT', value: '2', subject: { asset: 'TOKEN' } } } } });
  });
});
describe('market monitoring of EVM references', () => {
  const base = { chain: 'eip155:8453', address: '0x4200000000000000000000000000000000000006', name: null, symbol: 'WETH', decimals: 18 };
  const rh = { ...base, chain: 'eip155:4663', symbol: 'TSLA' };
  const context = { list: [base, rh], ask: null, focus: [base] };
  const answer = (text: string, focus = base) => {
    const turn = marketMonitorTurn(text, { ...context, focus: [focus] });
    if (turn?.kind !== 'PROPOSE') throw new Error(JSON.stringify(turn));
    return marketMonitorAnswer(turn, undefined, false, 'Europe/Lisbon', Date.now(), 'EN');
  };
  it('reads the price on the network shown, including for a pasted address, and rejects ambiguity', () => {
    const read = { kind: 'RESEARCH', addresses: [base.address], chains: [base.chain] };
    expect(answer('Notify me when this Base token reaches $0.50').read).toEqual(read);
    expect(answer(`Alert me when ${base.address} on Base reaches $0.50`).read).toEqual(read);
    for (const text of [`Alert me when ${base.address} reaches $0.50`, 'Monitor this Ethereum token daily', 'Monitor the first token on Robinhood daily'])
      expect(marketMonitorTurn(text, context)).toMatchObject({ kind: 'UNSUPPORTED', reason: 'IDENTITY' });
    expect(marketMonitorTurn('Alert me when ETH drops below $2,500', context)).toBeNull();
    expect(marketMonitorTurn('Monitor WETH every day', context)).toBeNull();
  });
  it('rejects conflicting networks, symbols, ordinals and pending schedules before a proposal', () => {
    const native = { ...base, address: 'native', symbol: 'ETH' };
    const exact = { ...context, list: [base, native] };
    for (const text of ['If this token on Polygon drops below $2000, sell 1 of it for USDC',
      'Notify me if the first token on Sui reaches $5', 'Monitor this token on Base and Solana daily at 9am',
      `Notify me when the second token on Base ${base.address} crosses above $100`])
      expect(marketMonitorTurn(text, exact), text).toMatchObject({ kind: 'UNSUPPORTED', reason: 'IDENTITY' });
    expect(marketMonitorTurn(`Notify me when the first token on Base ${base.address} crosses above $100`, exact))
      .toMatchObject({ kind: 'PROPOSE', token: base });
    for (const ticker of ['eth', 'EtH', 'btc', 'sol', 'weth'])
      expect(marketMonitorTurn(`If ${ticker} drops below $100, buy 10 USDC of the first token`, exact)).toBeNull();
    const wrong = { ...base, symbol: 'TSLA' };
    expect(marketMonitorTurn('If TSLA drops below $100, buy 10 USDC of it', { ...context, list: [wrong], focus: [wrong] }))
      .toMatchObject({ kind: 'UNSUPPORTED', reason: 'IDENTITY' });
    expect(answer('When this token on Base rises above $2500, buy 10 USDC of it', wrong).automation)
      .toMatchObject({ action: { token: { symbol: 'WETH', mint: base.address } } });
    expect(marketMonitorTurn('If USDC falls below $1, buy 10 USDC of the first token', exact)).toMatchObject({ kind: 'UNSUPPORTED' });
    expect(marketMonitorTurn(`Alert me when the first token on Base ${base.address}abcd crosses $2`, exact)).toMatchObject({ kind: 'UNSUPPORTED' });
    const monitor = { token: base, frequency: 'DAILY' as const, weekday: null, time: null };
    for (const text of ['at 9 am on Polygon', 'the second token at 9 am'])
      expect(marketMonitorTurn(text, { ...exact, monitor })).toMatchObject({ kind: 'UNSUPPORTED', reason: 'IDENTITY' });
  });
  it('does not convert percentage or conflicting output amounts into an exact input', () => {
    for (const sale of ['sell 50 percent of it', 'sell 10 of it for 20 USDC', 'sell 20 USDC of it'])
      expect(marketMonitorTurn(`If this token on Base drops below $2000, ${sale}`, context)).toMatchObject({ kind: 'ASK', reason: 'AMOUNT' });
    expect(answer('If this token on Base drops below $2000, sell 1 of it for USDC').automation)
      .toMatchObject({ action: { side: 'SELL', network: 'base', token: { mint: base.address }, amount: '1' } });
  });
  it('prepares only catalog swaps and selects EVM wallets, with watch schedules stored on the correct network', () => {
    const automation = answer('Buy 10 USDC of this token when it rises above $2500').automation;
    expect(automation).toMatchObject({ condition: { asset: 'TOKEN', token: { network: 'base', mint: base.address } },
      action: { side: 'BUY', network: 'base', amount: '10', token: { mint: base.address, network: 'base' } } });
    expect(automationWalletKind(automation)).toBe('eip155');
    expect(answer('Monitor this Robinhood stock token every day at 9am', rh).automation).toMatchObject({
      kind: 'DAILY_WATCH', schedule: { timezone: 'Europe/Lisbon', time: '09:00' }, watch: { tokens: [{ network: 'robinhood', mint: rh.address }] } });
    expect(answer('Buy 10 USDG of this token when it rises above $1', rh).automation).toBeUndefined();
    const wrongQuote = marketMonitorTurn('When this token on Robinhood rises above $1, buy 10 USDC of it', { ...context, focus: [rh] });
    if (wrongQuote?.kind !== 'ASK') throw new Error('Expected the Robinhood quote clarification');
    for (const language of ['EN', 'PT'] as const) expect(marketMonitorAskText(wrongQuote, language)).toContain('10 USDG');
    expect(marketMonitorTurn('Buy 10 USDC of this token when it reaches my target price', context)).toMatchObject({ kind: 'ASK', reason: 'THRESHOLD' });
  });
});

describe('requests that are not market monitoring keep their routing', () => {
  it('an ETH price trigger on a test network goes to the existing automation authoring, never a market refusal', () => {
    for (const text of ['If ETH falls below $3000, prepare a buy of 50 USDC of WETH on Base Sepolia.', 'If ETH rises above $5000, prepare a sell of 0.1 WETH on Base Sepolia.',
      'If ETH drops 5% from $3000, buy 50 USDC of WETH on Base Sepolia automatically, max 200 USDC/week.'])
      expect(marketMonitorTurn(text, null), text).toBeNull();
  });
});

// ---------------------------------------------------------------------------------------------------------------- any token, by name or symbol
const BASE = 'eip155:8453', ETHEREUM = 'eip155:1', CBBTC = '0xcbb7c0000ab88b473b1f5afd9ef808440eed33bf', FAKE_BTC = '0x' + 'fa'.repeat(20);
type Listed = { readonly program?: 'SPL_TOKEN' | 'TOKEN_2022'; readonly chain?: string; readonly address: string; readonly symbol: string; readonly name: string; readonly decimals: number; readonly liquidityUsd?: number };
const BONK_ROW: Listed = { address: BONK, symbol: 'BONK', name: 'Bonk', decimals: 5 }, WIF_ROW: Listed = { address: WIF, symbol: 'WIF', name: 'dogwifhat', decimals: 6 };
const CBBTC_ROW: Listed = { chain: BASE, address: CBBTC, symbol: 'cbBTC', name: 'Coinbase Wrapped BTC', decimals: 8 };
/** A closed market: searches answer from `tokens` by network, `down` networks fail, and a research answers each token's price on its own network. */
function market(tokens: readonly Listed[], down: readonly string[] = []) {
  const s = new CopilotSession([], null), template = VIEWS.trending!, at = (token: Listed) => token.chain ?? SOLANA_MAINNET_CHAIN;
  s.marketReader = read => {
    if (read.kind === 'DISCOVER') return { ...s.market, discoveries: (read.ask.chains ?? [read.ask.chain!]).map(chain => {
      const ask = Object.fromEntries(Object.entries(read.ask).filter(([name]) => name !== 'chains')) as Omit<typeof read.ask, 'chains'>, key = marketAskKey({ ...ask, chain });
      if (down.includes(chain)) return { key, unavailable: 'MARKET_DATA_TIMEOUT' };
      const rows = tokens.filter(token => at(token) === chain).map(({ liquidityUsd = 1, ...token }) => ({ ...template.rows[0]!, token, liquidityUsd }));
      return { key, view: { ...template, mode: 'search' as const, outcome: rows.length ? 'OK' as const : 'EMPTY' as const, rows } };
    }) };
    if (read.kind !== 'RESEARCH') return s.market ?? {};
    return { ...s.market, research: read.addresses.map((address, index) => {
      const chain = read.chains?.[index] ?? SOLANA_MAINNET_CHAIN, token = tokens.find(item => item.address === address && at(item) === chain), view = RESEARCH[BONK]!.view;
      const ref = { address, ...chain !== SOLANA_MAINNET_CHAIN ? { chain } : {} };
      return token ? { ...ref, view: { ...view, research: { ...view.research, identity: { ...view.research.identity, chain, address }, token: { ...view.research.token!, chain, address, symbol: token.symbol, name: token.name, decimals: token.decimals } } } as MarketResearchView }
        : { ...ref, unavailable: 'MARKET_DATA_NOT_FOUND' };
    }) };
  };
  return s;
}
const baseRef = { network: 'base', mint: CBBTC, decimals: 8, symbol: 'cbBTC' };

describe('a token named by its name, symbol, address or mint, with no list in the conversation', () => {
  afterEach(() => resetNetworkCatalogs());
  it('searches the name on every supported network, then reads the one exact token: no wallet and no model are needed', () => {
    for (const [text, language] of [['Notify me when BONK rises above $0.05', 'EN'], ['Alert me when bonk goes above $0.05', 'EN'], ['Me avise quando o BONK passar de $0,05', 'PT']] as const) {
      const s = market([BONK_ROW]), input = proposal(s, s.say(text));
      expect(input, text).toMatchObject({ kind: 'PRICE_TRIGGER', condition: { type: 'PRICE_ABOVE', asset: 'TOKEN', token: tokenRef(BONK, 5, 'BONK'), threshold: '0.05' }, action: null });
      expect(s.marketRequests[0]).toMatchObject({ kind: 'DISCOVER', ask: { mode: 'search', chains: [SOLANA_MAINNET_CHAIN, BASE, ETHEREUM, 'eip155:42161', 'eip155:4663'] } });
      // A condition on the current price needs a second read, of that exact token; this one does not.
      expect(s.marketRequests, text).toHaveLength(1);
      expect(s.state.language, text).toBe(language);
    }
  });
  it('a condition on the current price reads the exact token after the search, within the reads one message may make', () => {
    const s = market([BONK_ROW]), input = proposal(s, s.say('Notify me when BONK drops 10% from now'));
    expect(input).toMatchObject({ condition: { type: 'PERCENT_DROP', token: tokenRef(BONK, 5, 'BONK'), reference: PRICES[BONK], percent: '10' } });
    expect(s.marketRequests.map(read => read.kind)).toEqual(['DISCOVER', 'RESEARCH']);
    expect(s.marketRequests[1]).toMatchObject({ addresses: [BONK] });
    expect(s.marketRequests).toHaveLength(MARKET_READS_PER_TURN);
  });
  it('searches only the network named, and reads a whole name', () => {
    const s = market([WIF_ROW]);
    expect(proposal(s, s.say('Monitor dogwifhat on Solana every day at 9am'))).toMatchObject({ kind: 'DAILY_WATCH', watch: { assets: [], tokens: [tokenRef(WIF, 6, 'WIF')] } });
    expect(s.marketRequests[0]).toMatchObject({ ask: { query: 'dogwifhat', chains: [SOLANA_MAINNET_CHAIN] } });
  });
  it('takes one EVM token only when the official catalog lists that contract under its symbol; otherwise it shows the address and asks', () => {
    registerNetworkCatalog(baseCatalog());
    const listed = market([CBBTC_ROW]);
    expect(proposal(listed, listed.say('Notify me when cbBTC reaches $100000'))).toMatchObject({ condition: { asset: 'TOKEN', token: baseRef } });
    const s = market([{ ...CBBTC_ROW, address: FAKE_BTC }]), asked = s.say('Notify me when cbBTC reaches $100000');
    expect(asked?.automation).toBeUndefined();
    expect(asked!.text).toContain(`cbBTC`); expect(asked!.text).toContain(`Base · ${FAKE_BTC}`); expect(asked!.text).toContain('Is this the one?');
    expect(proposal(s, s.say('yes'))).toMatchObject({ condition: { token: { network: 'base', mint: FAKE_BTC } } });
  });
  it('a pasted address or mint is exact: nothing is searched, and an EVM address needs its network', () => {
    const s = market([CBBTC_ROW, BONK_ROW]);
    expect(proposal(s, s.say(`Alert me when ${CBBTC} on Base falls below $50000`))).toMatchObject({ condition: { type: 'PRICE_BELOW', token: baseRef } });
    expect(proposal(s, s.say(`Alert me when ${BONK} falls below $0.01`))).toMatchObject({ condition: { token: tokenRef(BONK, 5, 'BONK') } });
    expect(s.marketRequests.every(read => read.kind === 'RESEARCH')).toBe(true);
    expect(s.say(`Alert me when ${CBBTC} falls below $50000`)?.automation).toBeUndefined();
  });
  it('a name several tokens share is asked with each network and address, and the pick answers the same request', () => {
    const shared = [{ ...BONK_ROW, liquidityUsd: 9 }, { ...BONK_ROW, chain: BASE, address: FAKE_BTC, decimals: 18 }, { ...BONK_ROW, address: WOJAK2, liquidityUsd: 3 }];
    for (const [pick, token] of [['the 2nd', { network: 'solana', mint: WOJAK2 }], ['3', { network: 'base', mint: FAKE_BTC }], ['the one on Base', { network: 'base', mint: FAKE_BTC }],
      ['a primeira', { network: 'solana', mint: BONK }], [BONK, { network: 'solana', mint: BONK }]] as const) {
      const s = market(shared), asked = s.say('Notify me when BONK rises above $0.05');
      expect(asked?.kind).toBe('ANSWER'); expect(asked?.automation).toBeUndefined();
      for (const part of [`Solana · ${BONK}`, `Solana · ${WOJAK2}`, `Base · ${FAKE_BTC}`]) expect(asked!.text).toContain(part);
      expect(proposal(s, s.say(pick)), pick).toMatchObject({ kind: 'PRICE_TRIGGER', condition: { type: 'PRICE_ABOVE', token, threshold: '0.05' } });
    }
    // A network two of them are on does not identify one, and another request is not a pick.
    const s = market(shared); s.say('Notify me when BONK rises above $0.05');
    expect(() => s.say('the one on Solana')).toThrow(/unexpected model call/);
    const other = market(shared); other.say('Notify me when BONK rises above $0.05');
    expect(other.say('Research the 2nd')?.automation).toBeUndefined();
  });
  it('a network that did not answer is said, and a single match elsewhere is confirmed instead of assumed', () => {
    const s = market([BONK_ROW], [BASE]), asked = s.say('Notify me when BONK rises above $0.05');
    expect(asked?.automation).toBeUndefined();
    expect(asked!.text).toContain('FloFi could not search Base right now.'); expect(asked!.text).toContain(BONK);
    const down = market([BONK_ROW], [SOLANA_MAINNET_CHAIN]), failed = down.say('Notify me when BONK rises above $0.05 on Solana');
    expect(failed?.automation).toBeUndefined(); expect(failed!.text).not.toContain('found no token');
  });
  it('says when no token has that name, lists close ones, and refuses an unsupported network', () => {
    const none = market([]).say('Notify me when ZZTOP reaches $1');
    expect(none!.text).toContain('FloFi found no token called ZZTOP'); expect(none?.automation).toBeUndefined();
    const close = market([{ ...BONK_ROW, symbol: 'BONKY', name: 'Bonky' }]).say('Notify me when BONK reaches $1');
    expect(close!.text).toContain('These are the closest'); expect(close!.text).toContain(BONK);
    const s = market([BONK_ROW]), refused = s.say('Notify me when BONK on Polygon reaches $1');
    expect(refused?.kind).toBe('UNSUPPORTED'); expect(refused!.text).toContain('Robinhood Chain'); expect(s.marketRequests).toHaveLength(0);
  });
  it('messages that name no token keep their routing', () => {
    for (const text of ['Monitor my wallet every day at 9am', 'Alert me when my health factor falls below 1.2', 'Notify me when gas drops below $1', 'Monitor my portfolio weekly', 'Notify me when ETH rises above $5000',
      'Alert me when SOL falls 10%', 'Every Monday buy 20 USDC of ETH on Base', 'DCA 10 USDC into SOL daily at 9am', 'How do I buy BONK every week?', 'Buy 25 USDC of BONK', 'Buy 25 USDC of BONK on Monday',
      'Cancel my weekly BONK purchase', 'Swap 10 USDC to BONK then send it to the same address every day'])
      expect(marketMonitorTurn(text, null), text).toBeNull();
  });
});

describe('recurring purchases of any token (DCA)', () => {
  afterEach(() => resetNetworkCatalogs());
  const action = (token: object, network = 'solana', amount = '10') => ({ kind: 'ROUTE', asset: 'TOKEN', token, side: 'BUY', network, amount });
  it('proposes the existing scheduled purchase, in English and Portuguese, that only the owner can authorize', () => {
    for (const [text, schedule] of [['Buy 10 USDC of BONK every Monday at 9am', { frequency: 'WEEKLY', weekday: 1, time: '09:00' }], ['DCA 10 USDC into BONK daily at 18:30', { frequency: 'DAILY', weekday: null, time: '18:30' }],
      ['Every day at 9:00 buy 10 USDC of Bonk on Solana', { frequency: 'DAILY', weekday: null, time: '09:00' }], ['Compre 10 USDC de BONK toda segunda às 9h', { frequency: 'WEEKLY', weekday: 1, time: '09:00' }],
      ['Compra recorrente de 10 USDC em BONK todo dia às 9h', { frequency: 'DAILY', weekday: null, time: '09:00' }], ['Purchase 10 USDC of BONK on Fridays at 9am', { frequency: 'WEEKLY', weekday: 5, time: '09:00' }]] as const) {
      const s = market([BONK_ROW]), reply = s.say(text), input = proposal(s, reply);
      expect(input, text).toMatchObject({ kind: 'SCHEDULED_DCA', schedule: { ...schedule, timezone: 'UTC' }, action: action(tokenRef(BONK, 5, 'BONK')), expiresAt: null,
        limits: { maxAmountPerExecution: '10', maxAmountPerPeriod: null, maxOccurrencesPerPeriod: null, cooldownMinutes: 0 } });
      expect(automationWalletKind(input)).toBe('solana');
      expect(reply!.text, text).toMatch(/sign with your wallet|assin/);
    }
  });
  it('asks for what is missing, one thing at a time, and a next message changes only the value it names', () => {
    const s = market([BONK_ROW]);
    expect(s.say('Buy BONK every week')!.text).toContain('How much USDC should each purchase of BONK spend?');
    expect(s.say('10 USDC')!.text).toContain('On which days');
    expect(s.say('every Monday')!.text).toContain('At what time');
    expect(proposal(s, s.say('at 9:00'))).toMatchObject({ schedule: { frequency: 'WEEKLY', weekday: 1, time: '09:00' }, action: action(tokenRef(BONK, 5, 'BONK')) });
    expect(proposal(s, s.say('make it 20 USDC'))).toMatchObject({ schedule: { frequency: 'WEEKLY', weekday: 1, time: '09:00' }, action: { amount: '20' }, limits: { maxAmountPerExecution: '20' } });
    expect(proposal(s, s.say('daily at 18h instead'))).toMatchObject({ schedule: { frequency: 'DAILY', weekday: null, time: '18:00' }, action: { amount: '20' } });
    // One search named the token; the rest of the conversation kept its exact mint.
    expect(s.marketRequests.filter(read => read.kind === 'DISCOVER')).toHaveLength(1);
  });
  it('never narrows a rhythm it does not run, and never reads another asset as the amount', () => {
    for (const text of ['Buy 10 USDC of BONK every two weeks at 9am', 'Buy 10 USDC of BONK monthly at 9am', 'Buy 10 USDC of BONK every Monday and Friday at 9am'])
      expect(market([BONK_ROW]).say(text)!.text, text).toContain('On which days');
    for (const text of ['Buy 0.1 SOL of BONK every day at 9am', 'Buy 1000 BONK every day at 9am', 'Buy 10 USDG of BONK every day at 9am'])
      expect(market([BONK_ROW]).say(text)!.text, text).toContain('How much USDC');
  });
  it('a shared name asks first, and the pick keeps the amount and the schedule', () => {
    const s = market([{ ...BONK_ROW, liquidityUsd: 9 }, { ...BONK_ROW, address: WOJAK2 }]);
    expect(s.say('Buy 10 USDC of BONK every Monday at 9am')?.automation).toBeUndefined();
    expect(proposal(s, s.say('the first'))).toMatchObject({ kind: 'SCHEDULED_DCA', schedule: { weekday: 1, time: '09:00' }, action: action(tokenRef(BONK, 5, 'BONK')) });
  });
  it('an EVM purchase needs the exact contract in the official catalog; without a route it says so and an alert is still possible', () => {
    const cold = market([CBBTC_ROW]);
    cold.say('Buy 10 USDC of cbBTC on Base every Monday at 9am');
    const unread = cold.say('yes');
    expect(unread?.automation).toBeUndefined(); expect(unread!.text).toContain('could not read the Base swap catalog');
    registerNetworkCatalog(baseCatalog());
    const s = market([CBBTC_ROW]), input = proposal(s, s.say('Buy 10 USDC of cbBTC on Base every Monday at 9am'));
    expect(input).toMatchObject({ kind: 'SCHEDULED_DCA', action: action(baseRef, 'base') }); expect(automationWalletKind(input)).toBe('eip155');
    const fake = market([{ ...CBBTC_ROW, address: FAKE_BTC }]); fake.say('Buy 10 USDC of cbBTC on Base every Monday at 9am');
    const refused = fake.say('yes');
    expect(refused?.automation).toBeUndefined(); expect(refused!.text).toContain('cannot verify a swap for this exact contract'); expect(refused!.text).toContain('A price alert is still possible');
    expect(proposal(fake, fake.say(`Notify me when ${FAKE_BTC} on Base reaches $1`))).toMatchObject({ kind: 'PRICE_TRIGGER', action: null });
  });
  it('a Token-2022 mint gets an alert, never an order FloFi cannot prepare', () => {
    const s = market([{ ...BONK_ROW, program: 'TOKEN_2022' }]), refused = s.say('Buy 10 USDC of BONK every Monday at 9am');
    expect(refused?.automation).toBeUndefined(); expect(refused!.text).toContain('cannot swap Token-2022'); expect(refused!.text).toContain('A price alert is still possible.');
    expect(proposal(s, s.say('Notify me when BONK rises above $0.05'))).toMatchObject({ kind: 'PRICE_TRIGGER', action: null });
  });
  it('the alert FloFi offers when a swap has no route is the same token and condition, in both languages, for any wallet', () => {
    const limits = { maxAmountPerExecution: '10', maxAmountPerPeriod: null, maxOccurrencesPerPeriod: null, cooldownMinutes: 0, maxSlippageBps: null };
    const buy = { kind: 'ROUTE' as const, asset: 'TOKEN' as const, token: { ...baseRef, network: 'base' as const }, side: 'BUY' as const, network: 'base' as const, amount: '10', slippageBps: 50 };
    const token = { asset: 'TOKEN' as const, token: buy.token, checkEveryMinutes: 15 as const };
    for (const condition of [{ type: 'PRICE_BELOW' as const, ...token, threshold: '50000.5' }, { type: 'PRICE_ABOVE' as const, ...token, threshold: '0.00000123' }, { type: 'PERCENT_DROP' as const, ...token, reference: '0.04', percent: '10' },
      { type: 'PERCENT_RISE' as const, ...token, reference: '70000', percent: '2.5' }]) for (const language of ['EN', 'PT'] as const) {
      const input: AutomationInput = { version: 1, kind: 'PRICE_TRIGGER', name: 'x', timezone: 'UTC', condition, action: buy, limits, expiresAt: null };
      const s = market([CBBTC_ROW]), alert = proposal(s, s.say(alertRequest(input, language)!));
      expect(alert, `${language} ${condition.type}`).toMatchObject({ kind: 'PRICE_TRIGGER', action: null, condition: { ...condition, token: { network: 'base', mint: CBBTC, decimals: 8 } } });
      expect(automationWalletKind(alert)).toBeNull();
    }
    const dca: AutomationInput = { version: 1, kind: 'SCHEDULED_DCA', name: 'x', schedule: { frequency: 'DAILY', weekday: null, time: '09:00', timezone: 'UTC' }, action: buy, limits, expiresAt: null };
    for (const [language, answer] of [['EN', 'when it rises above $90000'], ['PT', 'quando passar de $90000']] as const) {
      const s = market([CBBTC_ROW]);
      expect(s.say(alertRequest(dca, language)!)!.text).toMatch(/How should FloFi monitor|Como a FloFi deve monitorar/);
      expect(proposal(s, s.say(answer))).toMatchObject({ kind: 'PRICE_TRIGGER', action: null, condition: { type: 'PRICE_ABOVE', threshold: '90000', token: { mint: CBBTC } } });
    }
    expect(alertRequest({ ...dca, action: { ...buy, asset: 'WETH' } } as unknown as AutomationInput, 'EN')).toBeNull();
  });
  it('repeats purchases only: a recurring sale is refused, never turned into another order', () => {
    registerNetworkCatalog(baseCatalog());
    const reply = market([CBBTC_ROW]).say('Sell 1 cbBTC every Monday at 9am');
    expect(reply?.kind).toBe('UNSUPPORTED'); expect(reply!.text).toContain('repeats purchases of a token, not sales');
    // Nothing suggests selling a token whose sale no automation can prepare.
    const bonk = market([BONK_ROW]).say('Sell 1000 BONK every Monday at 9am');
    expect(bonk?.kind).toBe('UNSUPPORTED'); expect(bonk!.text).toContain(TOKEN_SALE_UNAVAILABLE); expect(bonk!.text).not.toContain('sell 1000');
  });
  it('the token found is the one "it" means next, and who pays is not part of its name', () => {
    const s = market([BONK_ROW]);
    expect(proposal(s, s.say('Buy 10 USDC of BONK every Monday at 9am with my Solana wallet'))).toMatchObject({ kind: 'SCHEDULED_DCA', action: action(tokenRef(BONK, 5, 'BONK')) });
    expect(proposal(s, s.say('Notify me when it drops below $0.00001'))).toMatchObject({ kind: 'PRICE_TRIGGER', condition: { type: 'PRICE_BELOW', token: tokenRef(BONK, 5, 'BONK') } });
    expect(s.marketRequests.filter(read => read.kind === 'DISCOVER')).toHaveLength(1);
  });
  it('once the owner created it, a new amount is a new request, never a second purchase', () => {
    const s = market([BONK_ROW]); s.say('Buy 10 USDC of BONK every Monday at 9am');
    s.state = automationCreated(s.state);
    expect(() => s.say('make it 20 USDC')).toThrow(/unexpected model call/);
  });
  it('a listed or researched token needs no search', () => {
    const s = researched();
    expect(proposal(s, s.say('Buy 10 USDC of it every day at 9am'))).toMatchObject({ kind: 'SCHEDULED_DCA', action: action(tokenRef(BONK, 5, 'BONK')) });
    expect(s.marketRequests.filter(read => read.kind === 'DISCOVER')).toHaveLength(1);
  });
});

describe('a message is completed only with the token it is about', () => {
  const bought = () => { const s = market([BONK_ROW, WIF_ROW]); s.say('Buy 10 USDC of BONK every Monday at 9am'); return s; };
  const PENDING = { list: [], ask: null, focus: [], monitor: { token: { address: BONK, symbol: 'BONK', name: 'Bonk', decimals: 5 }, frequency: 'WEEKLY' as const, weekday: 1, time: '09:00', purchase: { amount: '10', slippageBps: 100, proposed: true as const } } };
  it('another asset, a wallet or gas is never read as the token FloFi asked about or just proposed', () => {
    for (const text of ['Notify me when gas drops below $1', 'Notify me when Solana drops below $100', 'Notify me when bitcoin drops below $100000', 'Me avise quando o bitcoin cair abaixo de $90000', 'Monitor my wallet every day at 9am',
      'Buy 20 USDC of bitcoin every Monday at 9am', 'Buy 20 USDC of Solana every Monday at 9am', '20 USDC of Solana', 'Compre 20 USDC de ethereum toda segunda às 9h'])
      expect(marketMonitorTurn(text, PENDING), text).toBeNull();
    // Its network, or its own name, still means it.
    for (const text of ['Buy 20 USDC on Solana every Friday at 9am', 'Notify me when BONK drops below $1', 'Notify me when the price drops below $1 on Solana', 'make it 20 USDC on Solana'])
      expect(marketMonitorTurn(text, PENDING), text).toMatchObject({ kind: 'PROPOSE', token: { address: BONK } });
  });
  it('"tell me about", "repeat the last swap" and "explain DCA" ask for no monitoring; a condition or a schedule beside "tell me" does', () => {
    for (const text of ['Tell me about BONK', 'Me fale sobre BONK', 'Tell me about MEV', 'Tell me the price of BONK', 'Repeat the last swap', 'Repeat the second swap', 'Repetir a última troca', 'Explain DCA', 'Explique DCA em BONK'])
      expect(marketMonitorTurn(text, null), text).toBeNull();
    expect(marketMonitorTurn('Tell me when BONK drops below $0.00001', null)).toMatchObject({ kind: 'SEARCH', name: 'BONK' });
    expect(marketMonitorTurn('Me diga o preço de BONK todo dia às 9h', null)).toMatchObject({ kind: 'SEARCH', name: 'BONK' });
    expect(marketMonitorTurn('DCA into BONK', null)).toMatchObject({ kind: 'SEARCH', name: 'BONK' });
  });
  it('a "$" in a symbol names the same token as without it, and a match with less liquidity than a close one is confirmed, never assumed', () => {
    const real: Listed = { ...WIF_ROW, symbol: '$WIF', liquidityUsd: 9 }, clone: Listed = { address: WOJAK2, symbol: 'WIF', name: 'WIF', decimals: 6 };
    for (const text of ['Buy 10 USDC of WIF every Monday at 9am', 'Buy 10 USDC of $WIF every Monday at 9am']) {
      const s = market([clone, real]), asked = s.say(text);
      expect(asked?.automation, text).toBeUndefined(); expect(asked!.text).toContain('More than one token is called WIF');
      expect(asked!.text.indexOf(WIF)).toBeLessThan(asked!.text.indexOf(WOJAK2));
      expect(proposal(s, s.say('1'))).toMatchObject({ action: { token: { mint: WIF } } });
    }
    const s = market([{ ...BONK_ROW, symbol: 'BONKSOL', name: 'BONKSOL', liquidityUsd: 9 }, { ...clone, symbol: 'BONK', name: 'BONK' }]), asked = s.say('Buy 10 USDC of BONK every Monday at 9am');
    expect(asked?.automation).toBeUndefined(); expect(asked!.text).toContain('Is this the one?');
  });
  it('"it" is the token of the last turn, however it was named', () => {
    const s = researched();
    s.say('Notify me when the third token falls below $1.5');
    expect(proposal(s, s.say('Buy 10 USDC of it every day at 9am'))).toMatchObject({ kind: 'SCHEDULED_DCA', action: { token: { mint: WIF } } });
  });
  it('reads the usual ways of saying daily and weekly, and asks about a rhythm that is only part of one', () => {
    for (const [text, frequency] of [['Compra semanal de 10 USDC de BONK', 'WEEKLY'], ['Buy 10 USDC of BONK once a week', 'WEEKLY'], ['Compre 10 USDC de BONK por semana', 'WEEKLY'], ['Buy 10 USDC of BONK once a day', 'DAILY'], ['Compra diária de 10 USDC de BONK', 'DAILY']] as const)
      expect(marketMonitorTurn(text, { ...PENDING, monitor: null, focus: [PENDING.monitor.token], list: [PENDING.monitor.token] }), text).toMatchObject({ kind: 'ASK', pending: { frequency, purchase: { amount: '10' } } });
    for (const text of ['Compre 10 USDC de BONK todo dia 5 às 9h', 'Compre 10 USDC de BONK todo dia útil às 9h', 'Buy 10 USDC of BONK every day except weekends at 9am', 'Buy 10 USDC of BONK every weekday at 9am', 'Buy 10 USDC of BONK twice a day at 9am', 'Compre 10 USDC de BONK três vezes por semana às 9h'])
      expect(market([BONK_ROW]).say(text)!.text, text).toMatch(/On which days|Em quais dias/);
    const nine = market([BONK_ROW]); expect(proposal(nine, nine.say('Compre 10 USDC de BONK todo dia 9h'))).toMatchObject({ schedule: { frequency: 'DAILY', time: '09:00' } });
  });
  it('an amount or a Portuguese price that reads two ways is asked, never chosen', () => {
    expect(market([BONK_ROW]).say('Compre 1.000 USDC de BONK toda segunda às 9h')?.automation).toBeUndefined();
    expect(market([BONK_ROW]).say('Me avise quando BONK passar de $120.000')?.automation).toBeUndefined();
    const s = market([BONK_ROW]); expect(proposal(s, s.say('Notify me when BONK rises above $1.234'))).toMatchObject({ condition: { threshold: '1.234' } });
  });
  it('the answer to FloFi\'s question completes the same request', () => {
    registerNetworkCatalog(baseCatalog());
    const priced = market([BONK_ROW]);
    expect(priced.say('When BONK reaches $0.05, buy it')!.text).toContain('How much should the prepared swap use?');
    expect(proposal(priced, priced.say('10 USDC'))).toMatchObject({ kind: 'PRICE_TRIGGER', condition: { threshold: '0.05', token: { mint: BONK } }, action: { side: 'BUY', amount: '10' } });
    const alert = market([BONK_ROW]); alert.say('Notify me when BONK drops 10%');
    expect(proposal(alert, alert.say('from $0.04'))).toMatchObject({ condition: { type: 'PERCENT_DROP', percent: '10', reference: '0.04' } });
    const current = market([BONK_ROW]); current.say('Notify me when BONK drops 10%');
    expect(proposal(current, current.say('from its current price'))).toMatchObject({ condition: { type: 'PERCENT_DROP', percent: '10' } });
    const range = market([BONK_ROW]); expect(range.say('Notify me when BONK is between $1 and $2')!.text).toContain('At what USD price');
    expect(proposal(range, range.say('above $2'))).toMatchObject({ condition: { type: 'PRICE_ABOVE', threshold: '2' } });
    const bare = market([BONK_ROW]); bare.say('Buy BONK every Monday');
    expect(bare.say('$10')!.text).toContain('At what time');
    expect(proposal(bare, bare.say('9'))).toMatchObject({ schedule: { weekday: 1, time: '09:00' }, action: { amount: '10' } });
    resetNetworkCatalogs();
  });
  it('a price or decimals FloFi could not read is said as such, never as "not stated"', () => {
    const turn = { kind: 'PROPOSE' as const, token: { address: BONK, symbol: 'BONK', name: 'Bonk' }, plan: { type: 'PRICE' as const, direction: 'REACH' as const, threshold: '0.05', action: null } }, view = RESEARCH[BONK]!.view!;
    const failed = { ...view.research, token: null, market: null, sections: [{ section: 'market' as const, endpoint: 'token', outcome: 'UNAVAILABLE' as const, reason: 'RATE_LIMITED', status: 429, retrievedAt: null, stale: false }] };
    const facts = { research: [{ address: BONK, view: { ...view, research: failed } }] };
    for (const token of [turn.token, { ...turn.token, decimals: 5 }]) {
      const said = marketMonitorAnswer({ ...turn, token }, facts, true, 'UTC', Date.now(), 'EN');
      expect(said.automation).toBeUndefined(); expect(said.text).toContain('CoinGecko is limiting requests right now');
    }
  });
  it('a number outside the list keeps the question open', () => {
    const s = market([{ ...BONK_ROW, liquidityUsd: 9 }, { ...BONK_ROW, address: WOJAK2 }]);
    s.say('Buy 10 USDC of BONK every Monday at 9am');
    expect(s.say('the 5th')?.automation).toBeUndefined();
    expect(proposal(s, s.say('the 2nd'))).toMatchObject({ action: { token: { mint: WOJAK2 } } });
  });
  it('uses the time zone written beside the time, and keeps it while the rest is asked', () => {
    const s = bought(); expect(proposal(s, s.say('Buy 10 USDC of WIF every Monday at 9am BRT'))).toMatchObject({ schedule: { time: '09:00', timezone: 'America/Sao_Paulo' } });
    const asked = market([BONK_ROW]); asked.say('Buy BONK every Monday at 9am BRT');
    expect(proposal(asked, asked.say('10 USDC'))).toMatchObject({ schedule: { weekday: 1, time: '09:00', timezone: 'America/Sao_Paulo' }, action: { amount: '10' } });
  });
});
