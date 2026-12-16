// SPDX-License-Identifier: AGPL-3.0-only
// CG-008: Market Monitoring in the chat. CoinGecko answers are mocked HTTP fixtures (tests only), read through the real CG-001 provider, CG-002
// Market Discovery and CG-003 Token Intelligence; the chat engine and the Automations definition are the real ones. A proposal is an automation the
// owner creates through the existing card: nothing is created, quoted, simulated, signed or sent here.
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { SOLANA_MAINNET_CHAIN } from '@defi-workflow-engine/action-registry';
import { createCoinGeckoOnchainProvider } from '../server/coingecko-onchain';
import { createMarketDiscovery, type DiscoveryRead } from '../server/market-discovery';
import { createTokenIntelligence } from '../server/token-intelligence';
import { validateAutomationInput, type AutomationInput } from '../automations/definition';
import { CopilotSession } from './copilot-session.test-harness';
import { discoveryView, marketAskKey, researchView, type CopilotMarketFacts, type CopilotMarketRead, type MarketDiscoveryView, type MarketResearchView } from './market-intelligence-chat';
import { automationWalletKind } from './copilot-automation';
import { marketMonitorAnswer, marketMonitorAskText, marketMonitorTurn, priceDecimal } from './market-monitoring-chat';
import type { CopilotReply } from './copilot-conversation';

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
  it('a sell is the token into USDC; a swap with no amount is asked, never assumed', () => {
    const s = researched();
    expect(proposal(s, s.say('When this token rises above $0.001, sell 5000 of it')).action).toMatchObject({ side: 'SELL', amount: '5000', token: { mint: BONK } });
    expect(s.say('When this token reaches $0.05, buy it')!.text).toContain('How much should the prepared swap use?');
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
  it('"Notify me when SOL rises above $200" keeps the existing automation path (the deployment\'s verified feeds), even after a list', () => {
    const s = listed();
    expect(() => s.say('Notify me when SOL rises above $200')).toThrow(/unexpected model call/);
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
