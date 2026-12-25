// SPDX-License-Identifier: AGPL-3.0-only
// CG-005: Intelligence to Execution. CoinGecko answers are mocked HTTP fixtures (tests only), read through the real CG-001 provider, CG-002 Market
// Discovery and CG-003 Token Intelligence; the chat engine, FloFi's workflow authoring, its commands and the editor are the real ones. No
// transaction is simulated, signed or sent here: a proposal is a command the person applies, then Simulate, Review and the wallet decide.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { amountShortcuts, amountSource } from './amount-shortcuts';
import { awaitingAmount } from './copilot-conversation';
import { parseEthereumTokenList, SOLANA_MAINNET_CHAIN } from '@defi-workflow-engine/action-registry';
import { createCoinGeckoOnchainProvider } from '../server/coingecko-onchain';
import { createMarketDiscovery, type DiscoveryRead } from '../server/market-discovery';
import { createTokenIntelligence } from '../server/token-intelligence';
import { CopilotSession, act, intent } from './copilot-session.test-harness';
import { discoveryView, marketAskKey, researchView, type CopilotMarketFacts, type CopilotMarketRead, type MarketContext, type MarketDiscoveryView,
  type MarketResearchView } from './market-intelligence-chat';
import { registerNetworkCatalog, resetNetworkCatalogs, resolveNetworkAsset } from './asset-catalogs';
import { officialCatalog } from '../server/robinhood-mainnet.test-harness';
import { marketExecutionRead, marketStrategyAsset } from './market-execution';
import type { CopilotReply } from './copilot-conversation';

const KEY = 'CG-exec-example-key-0123456789';
const WSOL = 'So11111111111111111111111111111111111111112', USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const WOJAK = '8J69rbLTzWWgUJziFY8jeu5tDwEPBwUz4pKBMr5rpump', WOJAK2 = 'Wojak2222222222222222222222222222222222pump';
const BONK = 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263', WIF = 'EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm';
const NODEC = 'NoDec1111111111111111111111111111111111pump';
const P = ['FDrY5i5kuadZ1ik8gPS26qjj9Rw9mpufXMegGC2HNSP7', '8sLbNZoA1cfnvMJLPfp98ZLAnFSYCFApfJKMbiXNLwxj', 'Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE',
  '58oQChx4yWmvKdwLLZzBi4ChoCc2fqCUWBkwMihLYQo2', 'BxKjNPzTXg2Sc1Uq1H5QgZHfp3PHo6Prtw4uwPBWdEJr'];

// Shaped as CoinGecko's documented answers. The second WOJAK is another mint with the same symbol; NODEC's decimals are not stated.
const tokenResource = (address: string, name: string, symbol: string, decimals: number | null = 6) =>
  ({ id: `solana_${address}`, type: 'token', attributes: { address, name, symbol, decimals } });
const INCLUDED = [tokenResource(WOJAK, 'Wojak', 'WOJAK'), tokenResource(WOJAK2, 'Wojak Two', 'WOJAK'), tokenResource(BONK, 'Bonk', 'BONK', 5),
  tokenResource(WIF, 'dogwifhat', 'WIF'), tokenResource(NODEC, 'No Decimals', 'NODEC', null), tokenResource(WSOL, 'Wrapped SOL', 'SOL', 9),
  tokenResource(USDC, 'USDC', 'USDC'), { id: 'raydium', type: 'dex', attributes: { name: 'Raydium' } }];
const pool = (address: string, base: string, quote: string) => ({
  id: `solana_${address}`, type: 'pool',
  attributes: { address, name: 'pool', base_token_price_usd: '0.00217', quote_token_price_usd: '119.5', reserve_in_usd: '300000', fdv_usd: '2100000', market_cap_usd: null,
    pool_created_at: new Date(Date.now() - 36_000_000).toISOString(), price_change_percentage: { h24: '-12.5' }, volume_usd: { h24: '900000' },
    transactions: { h24: { buys: 10, sells: 5, buyers: 8, sellers: 4 } } },
  relationships: { base_token: { data: { id: `solana_${base}`, type: 'token' } }, quote_token: { data: { id: `solana_${quote}`, type: 'token' } },
    dex: { data: { id: 'raydium', type: 'dex' } } },
});
const POOLS = { data: [pool(P[0]!, WOJAK, WSOL), pool(P[1]!, USDC, BONK), pool(P[2]!, WIF, WSOL), pool(P[3]!, WOJAK2, WSOL), pool(P[4]!, NODEC, WSOL)], included: INCLUDED };
const NEW_POOLS = { data: [pool(P[2]!, WIF, WSOL), pool(P[0]!, WOJAK, WSOL)], included: INCLUDED };
const SYMBOLS: Record<string, string> = { [WOJAK]: 'WOJAK', [WOJAK2]: 'WOJAK', [BONK]: 'BONK', [WIF]: 'WIF' };
const tokenAnswer = (address: string) => ({
  data: { id: `solana_${address}`, type: 'token', attributes: { address, name: SYMBOLS[address], symbol: SYMBOLS[address], decimals: address === BONK ? 5 : 6,
    price_usd: '0.00217', fdv_usd: '2100000', total_reserve_in_usd: '210000', volume_usd: { h24: '0' }, market_cap_usd: null }, relationships: { top_pools: { data: [] } } } });
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
function route(url: string): Response {
  if (/new_pools/.test(url)) return json(NEW_POOLS);
  if (/trending_pools|search\/pools/.test(url)) return json(POOLS);
  const mint = [WOJAK, WOJAK2, BONK, WIF].find(address => url.includes(`/tokens/${address}`));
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
  VIEWS.new = ok(await discovery.newPools({ chain: SOLANA_MAINNET_CHAIN, limit: 20 }));
  for (const mint of [WOJAK, WOJAK2, BONK, WIF]) {
    const outcome = await intelligence.research({ chain: SOLANA_MAINNET_CHAIN, address: mint });
    if (outcome.kind !== 'OK' && outcome.kind !== 'PARTIAL') throw new Error(outcome.kind);
    RESEARCH[mint] = { view: researchView(outcome.kind, outcome.research) };
  }
});
/** The web chat's market read path, closed (reads answered from the views above); `down` makes every read fail. */
function session(down: string | null = null) {
  const s = new CopilotSession([], null);
  s.marketReader = (read: CopilotMarketRead): CopilotMarketFacts => read.kind === 'DISCOVER'
    ? { discoveries: [down ? { key: marketAskKey(read.ask), unavailable: down } : { key: marketAskKey(read.ask), view: VIEWS[read.ask.mode] ?? VIEWS.trending! }] }
    : read.kind === 'RESEARCH' ? { research: read.addresses.map(address => down ? { address, unavailable: down } : { address, ...RESEARCH[address] }) } : {};
  return s;
}
const listed = () => { const s = session(); s.say('Show me trending tokens on Solana'); return s; };
type Universal = { source: string; destination: string; inputAsset: string; outputAsset: string; amount: string; recipient: string };
const universal = (reply: CopilotReply | null) => (reply?.command as unknown as { type: string; input: Universal }).input;
type SolanaSwap = { network: string; from: string; to: string; amount: string; slippage: string };
/** A native Solana swap proposal (Jupiter): the existing ADD_SOLANA_SWAP command, each side a listed symbol or an exact mint@decimals. */
const jupiter = (reply: CopilotReply | null) => { expect(reply?.command?.type).toBe('ADD_SOLANA_SWAP'); return (reply?.command as unknown as { input: SolanaSwap }).input; };
const noProposal = (s: CopilotSession, reply: CopilotReply | null) => { expect(reply?.command).toBeUndefined(); expect(s.pending).toBeNull(); };

describe('discovery, research and comparison followed by a financial request', () => {
  it('reads the list FloFi showed: "swap 10 USDC from Base into the second token" is the exact BONK mint, through the existing universal bridge', () => {
    const s = listed();
    expect(s.state.market?.list.map(token => token.address)).toEqual([WOJAK, BONK, WIF, WOJAK2, NODEC]);
    const workflow = s.workflow;
    const reply = s.say('Swap 10 USDC from Base into the second token')!;
    expect(reply.kind).toBe('PROPOSAL');
    expect(reply.command?.type).toBe('ADD_UNIVERSAL_BRIDGE');
    // Exact network and mint, with the decimals CoinGecko stated for that mint (5), checked again on chain at Simulate.
    expect(universal(reply)).toMatchObject({ source: 'base', destination: 'solana', inputAsset: 'USDC', outputAsset: `${BONK}@5`, amount: '10', recipient: '' });
    expect(reply.notes.join(' ')).toContain(`BONK · mint ${BONK}`);
    expect(reply.notes.join(' ')).toContain('5 decimals as CoinGecko states them, checked on chain at Simulate');
    // Answered by FloFi itself (no model), and nothing changes until the person applies it.
    expect(s.turns.at(-1)).toMatchObject({ local: 'ENGINE', request: null });
    expect(s.workflow).toBe(workflow);
  });

  it('reads the token researched last: "bridge 20 USDC from Base to Solana and swap it into the token we just analyzed"', () => {
    const s = listed();
    s.say(`Research ${WIF}`);
    expect(s.state.market?.focus.map(token => token.address)).toEqual([WIF]);
    const reply = s.say('Bridge 20 USDC from Base to Solana and swap it into the token we just analyzed')!;
    expect(universal(reply)).toMatchObject({ source: 'base', destination: 'solana', inputAsset: 'USDC', outputAsset: `${WIF}@6`, amount: '20' });
    // The listed tokens stay for the next question: research and requests continue without losing the token identity.
    expect(s.state.market?.list.map(token => token.address)).toContain(WIF);
    expect(s.say('Research the third token')).toMatchObject({ kind: 'ANSWER', topic: 'MARKET_DATA' });
  });

  it('selects a token after a comparison by its symbol or as "the second one we compared", and asks when "the second one" fits two tokens', () => {
    const s = listed();
    s.say('compare 1 and 3');
    expect(s.state.market?.focus.map(token => token.address)).toEqual([WOJAK, WIF]);
    const ambiguous = s.say('Swap 10 USDC from Base into the second one')!;
    expect(ambiguous.kind).toBe('CLARIFICATION');
    expect(ambiguous.text).toContain(`mint ${BONK}`); expect(ambiguous.text).toContain(`mint ${WIF}`);
    noProposal(s, ambiguous);
    expect(universal(s.say('Swap 10 USDC from Base into the second one we compared'))).toMatchObject({ outputAsset: `${WIF}@6` });
    s.dismiss();
    expect(universal(s.say('Buy 15 USDC worth of WIF from Base'))).toMatchObject({ outputAsset: `${WIF}@6`, amount: '15' });
  });

  it('prepares several listed tokens as one existing sequence workflow, in Portuguese', () => {
    const s = listed();
    const reply = s.say('Compre 5 USDC na Base de cada um dos três primeiros tokens')!;
    expect(reply.kind).toBe('PROPOSAL');
    expect(reply.command?.type).toBe('ADD_SEQUENCE');
    const steps = (reply.command as unknown as { steps: { type: string; input: Universal }[] }).steps;
    expect(steps.map(step => step.type)).toEqual(['ADD_UNIVERSAL_BRIDGE', 'ADD_UNIVERSAL_BRIDGE', 'ADD_UNIVERSAL_BRIDGE']);
    expect(steps.map(step => step.input.outputAsset)).toEqual([`${WOJAK}@6`, `${BONK}@5`, `${WIF}@6`]);
    expect(steps.every(step => step.input.amount === '5' && step.input.inputAsset === 'USDC' && step.input.source === 'base')).toBe(true);
    expect(reply.notes.join(' ')).toContain('dados de referência, não uma cotação');
  });

  it('refers to the latest list when several discoveries happened in the conversation', () => {
    const s = listed();
    s.say('Show me new pools on Solana');
    expect(s.state.market?.list.map(token => token.address)).toEqual([WIF, WOJAK]);
    expect(universal(s.say('Swap 10 USDC from Base into the second token'))).toMatchObject({ outputAsset: `${WOJAK}@6` });
  });
});

describe('identity: exact mints, duplicate symbols and ambiguity', () => {
  it('never picks a token by a symbol two listed mints share, and takes the one the person pastes', () => {
    const s = listed();
    const asked = s.say('Swap 10 USDC from Base into WOJAK')!;
    expect(asked.kind).toBe('CLARIFICATION');
    expect(asked.text).toContain(`mint ${WOJAK}`); expect(asked.text).toContain(`mint ${WOJAK2}`);
    noProposal(s, asked);
    expect(JSON.stringify(s.state.transcript)).not.toMatch(/Wojak Two/);
    expect(universal(s.say(`Swap 10 USDC from Base into ${WOJAK2}`))).toMatchObject({ outputAsset: `${WOJAK2}@6` });
  });

  it('keeps an explicit mint@decimals, an unknown mint and a request with no market reference on their existing routing', () => {
    const s = listed();
    const context = s.state.market as MarketContext;
    expect(marketExecutionRead(`bridge 1 USDC from Base to Solana receiving ${WOJAK}@6`, context)).toBeNull();
    expect(marketExecutionRead('swap 10 USDC from Base into GsWtMd3S5133XPhnfeR1CvPLcLxBSknhVhmaW7fHevBq', context)).toBeNull();
    expect(marketExecutionRead('swap 10 USDC to ETH on Base', context)).toBeNull();
    expect(marketExecutionRead('send 5 USDC to my second wallet', context)).toBeNull();
    // No market answer in the conversation: nothing here refers to one.
    expect(marketExecutionRead('Swap 10 USDC into the second token', null)).toBeNull();
    // The model still interprets an ordinary request in a conversation that listed tokens (same routing as before).
    const reply = s.say('please swap 10 USDC to ETH on Base', intent.action(act.swap({ network: 'BASE', inputAsset: 'USDC', outputAsset: 'ETH', amount: '10' })))!;
    expect(s.turns.at(-1)?.request).not.toBeNull();
    expect(reply.kind).toBe('PROPOSAL');
  });

  it('says when a position is not in the list, when no list could be read, and when no token was researched', () => {
    const s = listed();
    expect(s.say('Swap 10 USDC from Base into the ninth token')!.text).toContain('That position is not in the list');
    expect(s.say('Bridge 20 USDC from Base and swap it into the token we just analyzed')!.text).toContain('No token has been researched');
    const down = session('MARKET_DATA_RATE_LIMITED');
    expect(down.say('Show me trending tokens on Solana')!.text).toContain('limiting requests');
    const none = down.say('Swap 10 USDC from Base into the second token')!;
    expect(none.text).toContain('There is no token list in this conversation');
    noProposal(down, none);
  });

  it('says when CoinGecko did not state the decimals an exact reference needs (nothing guessed)', () => {
    const s = listed();
    const reply = s.say('Swap 10 USDC from Base into the fifth token')!;
    expect(reply.kind).toBe('UNSUPPORTED');
    expect(reply.text).toContain(`mint ${NODEC}`); expect(reply.text).toContain('did not state the decimals');
    noProposal(s, reply);
  });
});

describe('native Solana swaps (Jupiter) of discovered tokens, by exact mint', () => {
  it('swaps USDC or SOL into a discovered token on Solana itself, by its exact mint, and uses no other token in its place (EN/PT)', () => {
    const s = listed(), workflow = s.workflow;
    const reply = s.say('Swap 10 USDC into the second token')!;
    expect(reply.kind).toBe('PROPOSAL');
    expect(jupiter(reply)).toEqual({ network: 'Solana', from: 'USDC', to: `${BONK}@5`, amount: '10', slippage: '100' });
    expect(reply.notes.join(' ')).toContain(`BONK · mint ${BONK}`);
    expect(reply.notes.join(' ')).toContain('5 decimals as CoinGecko states them, checked on chain at Simulate');
    expect(s.turns.at(-1)).toMatchObject({ local: 'ENGINE', request: null });
    expect(s.workflow).toBe(workflow);
    // CoinGecko's names are shown, never kept in the transcript a model reads.
    expect(JSON.stringify(s.state.transcript)).not.toMatch(/Bonk/);
    const researched = listed();
    researched.say(`Research ${WIF}`);
    expect(jupiter(researched.say('Swap 2 SOL into the token we just analyzed'))).toMatchObject({ from: 'SOL', to: `${WIF}@6`, amount: '2' });
    const pt = listed().say('Troque 10 USDC pelo segundo token')!;
    expect(jupiter(pt)).toMatchObject({ from: 'USDC', to: `${BONK}@5`, amount: '10' });
    // BUILD-FLOFI-PRODUCT-POLISH-006 (P01, intentional): a swap's answer keeps the token's identity line and drops the general market-data note.
    expect(pt.notes.join(' ')).not.toContain('dados de referência, não uma cotação');
    expect(pt.notes.join(' ')).toContain(BONK);
  });

  it('composes several discovered tokens as one existing sequence of Solana swaps (EN/PT)', () => {
    for (const text of ['Compre 5 USDC de cada um dos três primeiros tokens', 'Swap 5 USDC into each of the first three tokens']) {
      const s = listed(), reply = s.say(text)!;
      expect(reply.command?.type).toBe('ADD_SEQUENCE');
      const steps = (reply.command as unknown as { steps: { type: string; input: SolanaSwap }[] }).steps;
      expect(steps.map(step => step.type)).toEqual(['ADD_SOLANA_SWAP', 'ADD_SOLANA_SWAP', 'ADD_SOLANA_SWAP']);
      expect(steps.map(step => step.input.to)).toEqual([`${WOJAK}@6`, `${BONK}@5`, `${WIF}@6`]);
      expect(steps.every(step => step.input.from === 'USDC' && step.input.amount === '5' && step.input.network === 'Solana')).toBe(true);
      // Applied through the existing editor: three independent swap steps, each simulated, reviewed and signed on its own.
      const before = s.workflow.nodes.length;
      s.apply();
      expect(s.workflow.nodes.length - before).toBe(3);
    }
    // "into the second token and the third token" is two purchases, never a swap between them.
    const two = listed().say('Swap 5 USDC into the second token and the third token')!;
    expect((two.command as unknown as { steps: { input: SolanaSwap }[] }).steps.map(step => step.input.to)).toEqual([`${BONK}@5`, `${WIF}@6`]);
  });

  it('sells a discovered token for USDC on Solana, and swaps between two discovered tokens in the direction written', () => {
    expect(jupiter(listed().say('Sell 1000 of the second token for USDC'))).toMatchObject({ from: `${BONK}@5`, to: 'USDC', amount: '1000' });
    expect(jupiter(listed().say('Swap 1000 of the second token into the third token'))).toMatchObject({ from: `${BONK}@5`, to: `${WIF}@6`, amount: '1000' });
    expect(jupiter(listed().say('Buy the third token with 1000 of the second token'))).toMatchObject({ from: `${BONK}@5`, to: `${WIF}@6`, amount: '1000' });
    // KAN-127f: an amount of the token received ("buy 1000 WIF using BONK") is exact-out; FloFi's swap path is exact-in.
    const exactOut = listed(), reply = exactOut.say('Buy 1000 WIF using BONK')!;
    expect(marketExecutionRead('Buy 1000 WIF using BONK', exactOut.state.market!)).toMatchObject({ kind: 'UNSUPPORTED', reason: 'EXACT_OUT' });
    expect(marketExecutionRead('comprar exatamente 1000 WIF usando BONK', exactOut.state.market!)).toMatchObject({ kind: 'UNSUPPORTED', reason: 'EXACT_OUT' });
    noProposal(exactOut, reply);
    expect(reply.text).toMatch(/how much of the token you spend/);
    expect(jupiter(listed().say('Swap 1000 BONK for WIF'))).toMatchObject({ from: `${BONK}@5`, to: `${WIF}@6`, amount: '1000' });
    expect(jupiter(listed().say('Swap 250 WIF for BONK'))).toMatchObject({ from: `${WIF}@6`, to: `${BONK}@5`, amount: '250' });
    expect(jupiter(listed().say('Troque 1000 do segundo token pelo terceiro token'))).toMatchObject({ from: `${BONK}@5`, to: `${WIF}@6`, amount: '1000' });
    // A dollar figure is not an amount of the token spent: asked, never converted with market prices.
    const s = listed(), asked = s.say('Swap $20 of the second token into the third token')!;
    expect(asked.kind).toBe('CLARIFICATION');
    noProposal(s, asked);
    // After it, "make it the first token instead" keeps the token spent and the amount, and receives the newly named one.
    const pair = listed();
    pair.say('Swap 1000 of the second token into the third token');
    expect(jupiter(pair.say('Make it the first token instead'))).toMatchObject({ from: `${BONK}@5`, to: `${WOJAK}@6`, amount: '1000' });
  });

  it('reads pasted mints and slippage as what they are, never as an output amount, and never keeps a sale amount for another token', () => {
    // "into <mint>" names the token received (a mint can start with a digit), not an amount.
    expect(jupiter(listed().say(`Swap 1000 ${BONK} into ${WOJAK}`))).toMatchObject({ from: `${BONK}@5`, to: `${WOJAK}@6`, amount: '1000' });
    // A slippage tolerance beside a sale leaves its token amount as written (as before multichain); an output amount is still refused.
    const market = listed().state.market!;
    expect(marketExecutionRead('Sell 1000 of the second token for USDC with 1% slippage', market)).toMatchObject({ kind: 'ORDER', order: { direction: 'SELL', amount: '1000', asset: 'USDC' } });
    expect(marketExecutionRead('Troque 1000 do segundo token por SOL com 1% de slippage', market)).toMatchObject({ kind: 'ORDER', order: { direction: 'SELL', amount: '1000' } });
    expect(marketExecutionRead('Sell 1000 of the second token for 10 USDC', market)).toMatchObject({ kind: 'UNSUPPORTED', reason: 'UNITS' });
    // A sale amount is in the spent token's units: "the third token instead" asks for a new amount; the same token keeps it.
    const previous = { direction: 'SELL', crossChain: false, amount: '1000', asset: 'USDC', network: null, tokens: [market.list[1]!] } as const;
    expect(marketExecutionRead('The third token instead', market, previous)).toMatchObject({ kind: 'ORDER', order: { direction: 'SELL', amount: null, asset: 'USDC' },
      tokens: [{ address: WIF }] });
    expect(marketExecutionRead('Use USDT instead', market, previous)).toMatchObject({ kind: 'ORDER', order: { amount: '1000', asset: 'USDT' }, kept: ['amount'] });
  });

  it('reads a pasted mint after "token" as the token, and "token da Base" as the token\'s own network, never a funding network', () => {
    const market = listed().state.market!;
    expect(marketExecutionRead(`Compre 10 USDC do token ${WOJAK}`, market)).toMatchObject({ kind: 'ORDER', order: { direction: 'BUY' }, tokens: [{ address: WOJAK }] });
    expect(marketExecutionRead('Compre 10 USDC do segundo token da Base', market)).toMatchObject({ kind: 'UNSUPPORTED', reason: 'NETWORK_CONFLICT' });
    expect(marketExecutionRead('Compre o segundo token com 10 USDC da Base', market)).toMatchObject({ kind: 'ORDER', order: { network: 'BASE', crossChain: true } });
    // A sale to another network names the asset that arrives there: never defaulted by a symbol on the destination.
    const s = listed(), sold = s.say('Sell 1000 of the second token to Base')!;
    noProposal(s, sold);
    expect(sold.text).toContain('Say which asset should arrive on the other network');
  });

  it('applies as an ordinary Jupiter swap step: the exact mints and decimals in the canonical swap, its route and quote only at Simulate', () => {
    const s = listed(), before = s.workflow;
    s.say('Swap 1000 of the second token into the third token');
    expect(s.workflow).toBe(before);
    s.apply();
    const swap = s.workflow.nodes.at(-1)!;
    expect(swap.chainId).toBe(SOLANA_MAINNET_CHAIN);
    expect(JSON.stringify(swap)).toContain(`{"asset":{"chainId":"${SOLANA_MAINNET_CHAIN}","address":"${BONK}","decimals":5},"amount":"100000000"}`);
    expect(JSON.stringify(swap)).toContain(`"value":{"chainId":"${SOLANA_MAINNET_CHAIN}","address":"${WIF}","decimals":6}`);
    expect(JSON.stringify(swap)).toContain('"jupiter"');
    expect(JSON.stringify(s.workflow)).not.toMatch(/signature|txHash|executed/i);
  });
});

describe('cross-chain routes and changes to a request', () => {
  it('sells a listed token for an asset on another network through the existing cross-chain route', () => {
    const s = listed();
    expect(universal(s.say('Sell 1000 of the second token for USDC on Base'))).toMatchObject({ source: 'solana', destination: 'base', inputAsset: `${BONK}@5`,
      outputAsset: 'USDC', amount: '1000' });
    expect(listed().say('Sell 1000 of the second token by bridge')!.text).toContain('say which network receives it');
  });

  it('keeps what an "instead" does not restate, and a model edit of the proposal keeps the exact mint', () => {
    const s = listed();
    expect(jupiter(s.say('Swap 10 USDC into the second token'))).toMatchObject({ to: `${BONK}@5` });
    // Right after: "from Base instead" keeps the token, the amount and the asset.
    const from = s.say('Do it from Base instead')!;
    expect(universal(from)).toMatchObject({ source: 'base', outputAsset: `${BONK}@5`, amount: '10', inputAsset: 'USDC' });
    expect(from.notes.join(' ')).toContain('Kept from your previous request: the amount, the asset.');
    const more = s.say('Use 25 USDC instead')!;
    expect(universal(more)).toMatchObject({ source: 'base', outputAsset: `${BONK}@5`, amount: '25' });
    const third = s.say('Make it the third token instead')!;
    expect(universal(third)).toMatchObject({ source: 'base', outputAsset: `${WIF}@6`, amount: '25', inputAsset: 'USDC' });
    // An amount change the model reads as an edit of the visible proposal: the existing edit path, the exact mint carried.
    const edited = s.say('change the amount to 30', intent.edit({ amount: '30' }))!;
    expect(universal(edited)).toMatchObject({ outputAsset: `${WIF}@6`, amount: '30' });
    // Any other turn ends the "instead" memory: a later "instead" with its own verb and no market token keeps its routing.
    expect(marketExecutionRead('swap 1 ETH to USDC on Base instead', s.state.market ?? null, s.state.marketOrder ?? null)).toBeNull();
  });

  it('asks for what is missing through the existing clarification, keeping the exact mint', () => {
    const s = listed();
    s.say(`Research ${WOJAK}`);
    const asked = s.say('Buy $20 of the token we just analyzed, bridged from Base')!;
    expect(asked.kind).toBe('CLARIFICATION');
    noProposal(s, asked);
    const done = s.say('USDC')!;
    expect(universal(done)).toMatchObject({ source: 'base', inputAsset: 'USDC', outputAsset: `${WOJAK}@6`, amount: '20' });
  });
});

describe('market data stays separate from execution, and informational requests never initiate anything', () => {
  it('puts no CoinGecko price in a proposal and says its figures are not a quote', () => {
    const s = listed();
    const listedText = s.turns.at(-1)!.reply!.text;
    expect(listedText).toContain('Information only');
    const reply = s.say('Swap 10 USDC from Base into the second token')!;
    const shown = JSON.stringify({ text: reply.text, notes: reply.notes, command: reply.command });
    expect(shown).not.toMatch(/0\.00217|119\.5|300,000|\$300K|2\.1M/);
    expect(reply.notes.join(' ')).toContain('are reference data, not a quote: what this route delivers is set by its quote at Simulate and confirmed only by the executed result');
    // CoinGecko's names never reach the transcript a model reads; the proposal names the exact mint only.
    expect(JSON.stringify(s.state.transcript)).not.toMatch(/Bonk|Wojak|dogwifhat/);
  });

  it('keeps Review, signing and execution where they are: a proposal changes nothing until applied, and applying only adds the step', () => {
    const s = listed();
    const before = s.workflow;
    const reply = s.say('Swap 10 USDC from Base into the second token')!;
    expect(reply).not.toHaveProperty('execute'); expect(reply).not.toHaveProperty('sign');
    expect(s.workflow).toBe(before);
    s.apply();
    expect(s.workflow).not.toBe(before);
    // The step holds the exact Solana mint and decimals; its route, quote and minimum output are only set at Simulate and Review.
    expect(JSON.stringify(s.workflow)).toContain(`"name":"asset-out","kind":"ASSET","value":{"chainId":"solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp","address":"${BONK}","decimals":5}`);
    expect(JSON.stringify(s.workflow)).toContain('"minimumAmount":"0"');
    expect(JSON.stringify(s.workflow)).not.toMatch(/signature|txHash|executed/i);
  });

  it('answers discovery, research and comparison without any command or proposal', () => {
    const s = session();
    for (const text of ['Show me trending tokens on Solana', 'research the second token', 'compare 1 and 3', 'tell me more about the first token']) {
      const reply = s.say(text)!;
      expect(reply.kind).toBe('ANSWER');
      noProposal(s, reply);
    }
  });
});

describe('Market Intelligence handoff to existing EVM authoring', () => {
  beforeAll(() => registerNetworkCatalog(officialCatalog()));
  afterAll(resetNetworkCatalogs);
  const known = (chain: string, symbol: string) => {
    const asset = resolveNetworkAsset(chain, { symbol })!;
    return { chain, address: asset.address ?? 'native', decimals: asset.decimals, symbol, name: null };
  };
  const selected = (token: MarketContext['list'][number]) => {
    const s = session();
    s.state = { ...s.state, market: { list: [{ address: BONK, symbol: 'BONK', name: null, decimals: 5 }, token], focus: [token], ask: null } };
    return s;
  };
  const base = known('eip155:8453', 'WETH');
  it('keeps the selected PEPE contract and asks for the actual USDC balance on the chosen funding chain', () => {
    const list = JSON.parse(readFileSync(new URL('../../../../packages/action-registry/test/fixtures/ethereum-token-list-fixture.json', import.meta.url), 'utf8'));
    const address = '0x' + '7'.repeat(40);
    list.tokens.push({ chainId: 1, symbol: 'PEPE', name: 'Pepe', decimals: 18, address });
    registerNetworkCatalog(parseEthereumTokenList(JSON.stringify(list), '2026-10-11T21:36:16.041Z'));
    for (const [key, amount] of [['25', '0.625'], ['50', '1.25'], ['75', '1.8750'], ['MAX', '2.5']] as const) {
      const literal = session();
      expect(literal.say('Swap USDC to PEPE on Ethereum')?.kind).toBe('CLARIFICATION');
      expect(awaitingAmount(literal.state)).toMatchObject({ network: 'ETHEREUM', asset: 'USDC', canBridge: true });
      const source = amountSource(awaitingAmount(literal.state)!)!;
      const answer = amountShortcuts(2_500_000n, source).find(item => item.key === key)!.amount!;
      expect(answer).toBe(amount);
      expect(literal.say(answer)?.command).toMatchObject({ type: 'ADD_CRYPTO_ACTION', input: {
        selection: { network: 'Ethereum', from: 'USDC', to: 'PEPE' }, amount: String(Number(amount)) } });
    }
    const s = selected(known('eip155:1', 'PEPE'));
    expect(s.say('Swap USDC into the second token')?.kind).toBe('CLARIFICATION');
    expect(awaitingAmount(s.state)).toMatchObject({ action: 'SWAP', network: 'ETHEREUM', asset: 'USDC' });
    expect(s.say('tudo')?.kind).toBe('CLARIFICATION');
    expect(awaitingAmount(s.state)?.relative).toEqual({ kind: 'ALL' });
    expect(s.say('Use USDC from Base')?.kind).toBe('CLARIFICATION');
    expect(awaitingAmount(s.state)).toMatchObject({ action: 'BRIDGE', network: 'BASE', asset: 'USDC' });
    const edited = selected(known('eip155:1', 'PEPE'));
    edited.state = s.state;
    expect(edited.say('Use 5 USDC instead')?.command).toMatchObject({ type: 'ADD_UNIVERSAL_BRIDGE',
      input: { source: 'base', destination: 'ethereum', outputAsset: address + '@18', amount: '5' } });
    expect(s.say('50%')?.kind).toBe('CLARIFICATION');
    expect(awaitingAmount(s.state)?.relative).toEqual({ kind: 'PERCENT', percent: '50' });
    expect(s.say('1.234567')?.command).toMatchObject({ type: 'ADD_UNIVERSAL_BRIDGE',
      input: { source: 'base', destination: 'ethereum', inputAsset: 'USDC', outputAsset: address + '@18', amount: '1.234567' } });
  });
  it('uses the exact Base contract despite a spoofed label and preserves native ETH separately', () => {
    const s = selected({ ...base, symbol: 'ETH' });
    const answer = s.say('Swap 10 USDC into the second token on Base')!;
    expect(answer.command).toMatchObject({ type: 'ADD_SWAP', direction: 'USDC_TO_WETH', amount: '10' });
    expect(answer.notes.join(' ')).toContain(base.address);
    expect(s.turns.at(-1)?.request).toBeNull();
    s.apply();
    expect(JSON.stringify(s.workflow.nodes.at(-1))).toContain(base.address);
    expect(selected(known(base.chain, 'ETH')).say('Swap 10 USDC into the second token on Base')!.command)
      .toMatchObject({ type: 'ADD_CRYPTO_ACTION', input: { selection: { network: 'Base', from: 'USDC', to: 'ETH' } } });
  });
  it('cannot turn output amounts, percentages or untrusted labels into exact input orders', () => {
    for (const text of ['Sell the second token for 10 USDC on Base', 'Sell 2 of the second token for 10 USDC on Base',
      'Sell 50 percent of the second token for USDC on Base'])
      expect(marketExecutionRead(text, selected(base).state.market!)).toMatchObject({ kind: 'UNSUPPORTED', reason: 'UNITS' });
    // A slippage tolerance is never the amount: the order has none, so FloFi asks how much to sell.
    expect(marketExecutionRead('Sell the second token with 50 bps slippage', selected(base).state.market!)).toMatchObject({ kind: 'ORDER', order: { amount: null } });
    for (const symbol of ['INTO', '10', 'trade', 'please', 'TSLA']) {
      const text = symbol === 'TSLA' ? 'Swap 5 USDC into TSLA on Base' : 'Please trade 10 USDC into ETH on Base with my balance';
      expect(marketExecutionRead(text, selected({ ...base, symbol }).state.market!)?.kind).not.toBe('ORDER');
    }
  });
  it('keeps known assets and unverified labels out of exact orders, and never treats a pair as a bridge leg', () => {
    // cbBTC and DAI are known assets: a request naming them keeps its own routing, even with such a token in the market context.
    for (const symbol of ['cbBTC', 'DAI']) {
      const token = { chain: base.chain, address: '0x' + '5'.repeat(40), decimals: 8, symbol, name: null };
      expect(marketExecutionRead(`Swap 0.01 ${symbol} to USDC on Base`, selected(token).state.market!)).toBeNull();
    }
    // An uncatalogued token's CoinGecko label beside an amount is asked about, never read as an asset of another network.
    const unlisted = { chain: base.chain, address: '0x' + '7'.repeat(40), decimals: 18, symbol: 'PEPE', name: null };
    expect(marketExecutionRead('Swap 1000 PEPE, the second token, to USDC on Ethereum', selected(unlisted).state.market!))
      .toMatchObject({ kind: 'UNSUPPORTED', reason: 'LABEL' });
    // "Cross-chain" written on an "instead" after a swap between two tokens keeps it a same-network swap: an uncatalogued contract never enters it.
    const market = { list: [base, unlisted], focus: [], ask: null }, previous = { direction: 'PAIR', crossChain: false, amount: '1', asset: null, network: null,
      tokens: [base, known(base.chain, 'USDC')] } as const;
    expect(marketExecutionRead('The second token cross-chain instead', market, previous)).toMatchObject({ kind: 'ORDER', order: { direction: 'PAIR', crossChain: true } });
    const s = session();
    s.state = { ...s.state, market, marketOrder: previous };
    const pair = s.say('The second token cross-chain instead')!;
    noProposal(s, pair);
    expect(pair.text).toContain('swap catalog');
  });
  it('asks about uncatalogued labels, drops a kept network that is the token\'s own, caps decimals and marks uncatalogued bridge assets', () => {
    const unlisted = { chain: base.chain, address: '0x' + '7'.repeat(40), decimals: 18, symbol: 'PEPE', name: null };
    expect(marketExecutionRead('Buy 10 USDC of PEPE on Base', selected(unlisted).state.market!)).toMatchObject({ kind: 'UNSUPPORTED', reason: 'LABEL' });
    // A clone labelled with a well-known symbol is no exception: "100 USDT" is never read as real USDT for it.
    const clone = { ...unlisted, address: '0x' + '6'.repeat(40), symbol: 'USDT' };
    expect(marketExecutionRead('Swap 100 USDT, the second token, to USDC on Ethereum', selected(clone).state.market!)).toMatchObject({ kind: 'UNSUPPORTED', reason: 'LABEL' });
    // An amount and asset kept by "instead" never cross to a token of another network (the same symbol may be another asset there).
    const solanaBuy = { direction: 'BUY', crossChain: false, amount: '2', asset: 'SOL', network: null, tokens: [selected(base).state.market!.list[0]!] } as const;
    expect(marketExecutionRead('The second token instead', selected(base).state.market!, solanaBuy)).toMatchObject({ kind: 'ORDER', order: { amount: null, asset: null } });
    const market = selected(base).state.market!, previous = { direction: 'BUY', crossChain: true, amount: '10', asset: 'USDC', network: 'BASE',
      tokens: [market.list[0]!] } as const;
    const moved = marketExecutionRead('The second token instead', market, previous);
    expect(moved).toMatchObject({ kind: 'ORDER', order: { network: null, crossChain: false, amount: '10', asset: 'USDC' } });
    expect(moved && 'kept' in moved ? moved.kept : []).not.toContain('network');
    expect(marketStrategyAsset({ ...unlisted, decimals: 37 }, true)).toBeNull();
    expect(marketStrategyAsset(unlisted, true)).toBe(`${unlisted.address}@18`);
    const s = selected(unlisted), bridged = s.say('Swap 10 USDC from Ethereum into the second token')!;
    expect(bridged.command?.type).toBe('ADD_UNIVERSAL_BRIDGE');
    expect(bridged.notes.join(' ')).toContain('outside FloFi\'s official swap catalog');
  });
  it('preserves Ethereum native funding and Arbitrum sale direction in token units', () => {
    const s = selected(known('eip155:1', 'USDC'));
    expect(s.say('Buy this token using ETH on Ethereum')!.kind).toBe('CLARIFICATION');
    expect(s.say('0.2')!.command).toMatchObject({ type: 'ADD_CRYPTO_ACTION', input: { selection: { network: 'Ethereum', from: 'ETH', to: 'USDC' }, amount: '0.2' } });
    const a = selected(known('eip155:42161', 'WETH'));
    const dollars = a.say('Sell 20 dollars of this token on Arbitrum')!;
    noProposal(a, dollars);
    expect(dollars.text).toContain('token units');
    expect(a.say('Sell 1 of this token for USDC on Arbitrum')!.command)
      .toMatchObject({ type: 'ADD_CRYPTO_ACTION', input: { selection: { network: 'Arbitrum One', from: 'WETH', to: 'USDC' }, amount: '1' } });
  });
  it('resolves a stock token through the official Robinhood catalog with its USDG denomination', () => {
    const stock = known('eip155:4663', 'TSLA'), s = selected(stock);
    expect(s.say('Buy the tokenized stock we just researched on Robinhood Chain')!.kind).toBe('CLARIFICATION');
    expect(s.say('10 USDG')!.command)
      .toMatchObject({ type: 'ADD_CRYPTO_ACTION', input: { selection: { network: 'Robinhood Chain', from: 'USDG', to: 'TSLA' }, amount: '10' } });
    s.apply();
    expect(JSON.stringify(s.workflow.nodes.at(-1))).toContain(stock.address);
  });
  it('refuses substituted networks, conflicting decimals and unlisted contracts even when the symbol matches', () => {
    for (const token of [{ ...base, chain: 'eip155:42161' }, { ...base, decimals: 6 }, { ...base, address: '0x' + '1'.repeat(40) }]) {
      const s = selected(token);
      const reply = s.say('Swap 10 USDC into the second token on Base')!;
      expect(reply.kind).toBe('UNSUPPORTED');
      noProposal(s, reply);
    }
    const a = { ...base, symbol: 'FOO' }, b = { ...a, chain: 'eip155:1' };
    const market = { list: [a, b], ask: null, focus: [b, a] };
    for (const text of ['Buy 10 USDC of FOO', 'Swap 10 USDC into the second token', 'Swap 10 USDC into ' + a.address])
      expect(marketExecutionRead(text, market)).toMatchObject({ kind: 'AMBIGUOUS' });
    expect(marketExecutionRead('Swap 10 USDC into FOO on Base', market)).toMatchObject({ kind: 'UNSUPPORTED' });
    for (const reference of [a.address]) {
      expect(marketExecutionRead('Swap 10 USDC into ' + reference + ' on Base', market))
        .toMatchObject({ kind: 'ORDER', tokens: [a], order: { crossChain: false } });
    }
    expect(marketExecutionRead('Buy 10 USDC of the first token on Polygon', { ...market, focus: [] })).toMatchObject({ kind: 'UNSUPPORTED' });
    expect(marketExecutionRead('Buy 10 USDC of the second token ' + BONK, selected(base).state.market!)).toMatchObject({ kind: 'UNSUPPORTED' });
  });
  it('preserves exact contract and decimals in a universal bridge, subject to route availability at Simulate', () => {
    const token = { ...base, address: '0x' + '1'.repeat(40), symbol: 'ALT' };
    expect(marketStrategyAsset(token)).toBeNull();
    const s = selected(token);
    const answer = s.say('Bridge 10 USDC from Ethereum to Base and swap it into the second token')!;
    expect(answer.command).toMatchObject({ type: 'ADD_UNIVERSAL_BRIDGE',
      input: { source: 'ethereum', destination: 'base', inputAsset: 'USDC', outputAsset: token.address + '@18', amount: '10', recipient: '' } });
  });
});
