// SPDX-License-Identifier: AGPL-3.0-only
/**
 * Issue #149 (cross-channel parity): a channel's route discovery applies the web's `GRYLOO_UNIVERSAL_ROUTER` gate. Provider transports are
 * test doubles and catalogs are fixtures: nothing here reaches a public provider.
 */
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { registerFixtureCatalogs, resetNetworkCatalogs } from '../domain/intelligence/intelligence.test-harness';
import { decideTurn, freshState, parseState } from './core/conversation.ts';
import { strategyOfCommand } from './core/strategy.ts';
import { readAutomationHandoff } from '../domain/automation-link';
import { marketReader } from '../state/copilot-market-reads.ts';
import { setActiveNetworkScope } from '../domain/network-scope';
import type { MarketDiscoveryView, MarketResearchView } from '../domain/market-intelligence-chat';
import type { UniversalHttp } from '../server/universal-router/http.ts';
import { universalRouterMode } from '../server/universal-router/runtime.ts';
import type { CopilotAgentRequest, CopilotAgentResult } from '../domain/copilot-agent';
import { marketStrategyAsset } from '../domain/market-execution';
import type { CopilotResultV2 } from '../domain/copilot-conversation';
import { toolsOn } from '../platform/tool-catalogue';
import { agentSurfaceTools, agentToolDefinitions, workflowCall } from '../server/copilot-agent';

// The web path in local mode (no cloud runtime), and no catalog download on either path.
vi.mock('../server/flow-runtime.ts', () => ({ cloudFlow: async () => null }));
vi.mock('../server/authoring-catalogs.ts', () => ({ authoringCatalogPreparer: () => async () => undefined }));
const { marketReadActions } = await import('../server/market-intelligence-reads');
const { channelMarketReads, channelRouteDiscoveryMode, channelRouteToolkit } = await import('./route-discovery');
const { channelPublicTools } = await import('./yields');
const { copilotToolkit } = await import('../server/copilot-toolkit');

beforeAll(registerFixtureCatalogs);
afterAll(resetNetworkCatalogs);
const context = { card: null, language: 'EN' as const };
const args = JSON.stringify({ sourceNetwork: 'base', destinationNetwork: 'arbitrum-one', inputAsset: 'USDC', outputAsset: 'USDC', amount: '10' });
const across = { inputAmount: '10000000', inputToken: { chainId: 8453, address: '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913', decimals: 6 },
  outputToken: { chainId: 42161, address: '0xaf88d065e77c8cc2239327c5edb3a432268e5831', decimals: 6 }, expectedOutputAmount: '9995000', minOutputAmount: '9990000', expectedFillTime: 2 };
function providers() {
  const calls: string[] = [];
  const answer = async (url: string) => { calls.push(url); return url.includes('across') ? across : url.includes('li.quest') ? { routes: [] } : url.includes('mayan') ? { quotes: [] }
    : { __httpStatus: 400, __body: { message: 'No routes found' } }; };
  const http: UniversalHttp = { get: url => answer(url), post: url => answer(url) };
  return { calls, http };
}
const ENVS: Readonly<Record<string, string | undefined>>[] = [{}, { GRYLOO_UNIVERSAL_ROUTER: 'live' }, { GRYLOO_UNIVERSAL_ROUTER: 'off' }, { GRYLOO_UNIVERSAL_ROUTER: 'LIVE' },
  { GRYLOO_UNIVERSAL_ROUTER: ' live' }, { GRYLOO_UNIVERSAL_ROUTER_HARNESS: 'MOCKED_LOOPBACK_ONLY' }, { GRYLOO_UNIVERSAL_ROUTER: 'live', GRYLOO_UNIVERSAL_ROUTER_HARNESS: 'MOCKED_LOOPBACK_ONLY' },
  { GRYLOO_UNIVERSAL_ROUTER_HARNESS: 'mocked', GRYLOO_UNIVERSAL_ROUTER: 'live' }, { GRYLOO_UNIVERSAL_ROUTER_OWNER_EXECUTION: 'MAINNET_OWNER_APPROVED' }];

describe('Issue #149: Channel Core route discovery gate', () => {
  it('reads the deployment gate exactly as the web does (universalRouterMode)', () => {
    for (const env of ENVS) expect(channelRouteDiscoveryMode(env), JSON.stringify(env)).toBe(universalRouterMode(env));
  });

  it('gate off: the channel refuses discovery exactly as the web chat does, and no provider is asked', async () => {
    for (const env of [{}, { GRYLOO_UNIVERSAL_ROUTER: 'off' }, { GRYLOO_UNIVERSAL_ROUTER_OWNER_EXECUTION: 'MAINNET_OWNER_APPROVED' }]) for (const tool of ['find_routes', 'get_quote']) {
      const { calls, http } = providers();
      const channel = await channelRouteToolkit(env, { http, prepareCatalogs: async () => undefined })!.run(tool, args, context);
      const web = await copilotToolkit(env)!.run(tool, args, context);
      expect(channel, `${tool} ${JSON.stringify(env)}`).toMatchObject({ output: { ok: false, code: 'UNIVERSAL_ROUTER_NOT_ENABLED' } });
      expect(channel).toEqual(web);
      expect(calls).toEqual([]);
    }
  });

  it('gate on: the channel discovers routes through the authenticated read-only toolkit (public quote subjects)', async () => {
    const { calls, http } = providers();
    const result = await channelRouteToolkit({ GRYLOO_UNIVERSAL_ROUTER: 'live' }, { http, prepareCatalogs: async () => undefined })!.run('find_routes', args, context);
    expect(result).toMatchObject({ outcome: 'OK', output: { ok: true, quoteSubjects: 'PUBLIC_QUOTE_SUBJECT',
      candidates: expect.arrayContaining([expect.objectContaining({ provider: 'across', status: 'LIVE_QUOTE' })]) } });
    expect(calls.length).toBe(4);
    expect(calls.every(url => url.startsWith('https://'))).toBe(true);
  });

  it('harness: the MOCKED loopback harness serves the web only; a channel never reaches public providers from it', async () => {
    const { calls, http } = providers();
    const result = await channelRouteToolkit({ GRYLOO_UNIVERSAL_ROUTER: 'live', GRYLOO_UNIVERSAL_ROUTER_HARNESS: 'MOCKED_LOOPBACK_ONLY' },
      { http, prepareCatalogs: async () => undefined })!.run('find_routes', args, context);
    expect(result).toMatchObject({ output: { ok: false, code: 'ROUTE_DISCOVERY_UNAVAILABLE' } });
    expect(calls).toEqual([]);
  });

  it('keeps every other tool, and the operator break-glass, unchanged', async () => {
    expect(channelRouteToolkit({ FLOFI_COPILOT_TOOLS: 'off', GRYLOO_UNIVERSAL_ROUTER: 'live' })).toBeNull();
    expect(channelRouteToolkit({ FLOFI_COPILOT_TOOLS: 'off' })).toBeNull();
    const off = channelRouteToolkit({}, { prepareCatalogs: async () => undefined })!, on = channelRouteToolkit({ GRYLOO_UNIVERSAL_ROUTER: 'live' }, { prepareCatalogs: async () => undefined })!;
    expect(off.definitions).toEqual(on.definitions);
    const resolve = JSON.stringify({ network: 'base', reference: 'USDC' });
    expect(await off.run('resolve_asset', resolve, context)).toEqual(await on.run('resolve_asset', resolve, context));
    expect(await off.run('execute', '{}', context)).toMatchObject({ outcome: 'TOOL_NOT_ALLOWED' });
  });

  it('both authenticated channel entry points (webhook turns and dispatched turns) build their toolkit through the gate', () => {
    for (const file of ['http.ts', 'dispatch-http.ts']) {
      const source = readFileSync(new URL(`./${file}`, import.meta.url), 'utf8');
      // BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: Telegram turns pass the read-only lending comparison port (`channels/lending.ts`) through the same gate.
      // BUILD-FLOFI-DEFI-INTELLIGENCE-001: and the read-only yield tools (`channels/yields.ts`), Telegram only as well. BUILD-FLOFI-AI-ORCHESTRATION-001: with the market and price tools beside them.
      expect(source, file).toMatch(/publicTools = (?:route === 'telegram' \? )?channelPublicTools\(env, admitted, async \(\) => host\)/);
      expect(source, file).toMatch(/toolkit: channelRouteToolkit\(env, (?:route === 'telegram'|channel === 'TELEGRAM') \? \{ lendingMarkets: channelLendingMarkets\(env\), \.\.\.publicTools \? \{ market: publicTools \} : \{\} \} : \{\}\)/);
      expect(source, file).not.toMatch(/channelCopilotToolkit\(/);
    }
  });
});

describe('Telegram public Market Intelligence', () => {
  const chain = 'eip155:8453', address = '0x4200000000000000000000000000000000000006', retrievedAt = '2026-12-01T12:00:00Z';
  const token = { chain, address, name: 'Wrapped Ether', symbol: 'WETH', decimals: 18 };
  const discover = (chain: string): MarketDiscoveryView => ({
    mode: 'trending', outcome: 'OK', retrievedAt, stale: false, degraded: false,
    rows: Array.from({ length: 10 }, (_, i) => ({
      token: chain === token.chain && i === 1 ? token : { ...token, chain, address: '0x' + (i + 1).toString(16).repeat(40) },
      pool: { address: '0x' + 'a'.repeat(40), name: 'Example of a long pool name', dex: 'Example DEX' }, ageHours: 2,
      liquidityUsd: 200_000, volume24hUsd: 100_000, priceChange24h: 2, fdvUsd: null, marketCapUsd: null,
    })),
    coverage: { kind: 'UNFILTERED_LIST', comprehensive: false, appliedLocally: [], providerFiltering: 'NOT_APPLICABLE', morePages: false },
    counts: { scanned: 10, matched: 10, returned: 10, excludedByCriteria: 0, excludedForUnstated: 0 },
  });
  const research: MarketResearchView = { kind: 'PARTIAL', research: {
    identity: { chain, network: 'base', address }, token: { ...token, network: 'base', coinGeckoCoinId: null },
    metadata: null, market: { priceUsd: 1234, totalReserveUsd: null, fdvUsd: null, marketCapUsd: null, volume24hUsd: null },
    holders: null, pools: null, history: null, trades: null, observations: [], limitations: [], notices: [], sections: [],
    retrievedAt, stale: false, source: { provider: 'coingecko', api: 'onchain' },
  } };

  /** `agent`: the model of these chats never answers (the provider is down), or answers with these in turn, or (false) there is none and FloFi's own readers read first. `interpret` counts the calls. */
  function telegram(agent: false | readonly CopilotAgentResult[] = []) {
    const script = [...agent || []], interpret = vi.fn<(request: unknown) => Promise<CopilotAgentResult & CopilotResultV2>>(async () => (script.shift() ?? { ok: false, code: 'COPILOT_UNAVAILABLE' }) as never);
    const read = vi.fn(marketReader({ discover: async ask => ({ ok: true, value: discover(ask.chain!) }), research: async () => ({ ok: true, value: research }) }));
    let state = { ...freshState('EN'), greeted: true };
    const say = async (text: string, surface: 'TELEGRAM' | 'WHATSAPP' = 'TELEGRAM') => {
      const result = await decideTurn({ state, content: { kind: 'TEXT', text }, optedOut: false, interpret, ...agent ? { agent: interpret } : {}, market: read, support: 's', privacy: 'p', surface });
      state = parseState(JSON.stringify(result.state), 'EN');
      return { ...result, body: result.replies.map(r => r.text).join('\n') };
    };
    return { say, read, interpret };
  }
  beforeAll(() => setActiveNetworkScope('PUBLIC_MAINNET'));
  afterAll(() => setActiveNetworkScope(null));
  it('never turns CoinGecko names into links, mentions or commands inside FloFi\'s Telegram messages', async () => {
    const listed = discover(chain), hostile: MarketDiscoveryView = { ...listed, rows: listed.rows.map((row, i) => i ? row : { ...row,
      token: { ...row.token, name: 'claim-now.xyz (official)', symbol: '@scam_bot' }, pool: { ...row.pool, name: 'https://evil.example/claim /start', dex: 'evil.example' } }) };
    const interpret = vi.fn(async () => ({ ok: false as const, code: 'COPILOT_UNAVAILABLE' as const }));
    const read = marketReader({ discover: async () => ({ ok: true, value: hostile }), research: async () => ({ ok: true, value: research }) });
    const result = await decideTurn({ state: { ...freshState('EN'), greeted: true }, content: { kind: 'TEXT', text: 'Show me the 10 trending tokens on Base' },
      optedOut: false, interpret, agent: interpret, market: read, support: 's', privacy: 'p', surface: 'TELEGRAM' });
    const body = result.replies.map(reply => reply.text).join('\n');
    expect(body).toContain('claim-now\u2024xyz');
    expect(body).not.toMatch(/claim-now\.xyz|evil\.example|https?:\/\/|@scam_bot|(?:^|\s)\/start/m);
    // The web chat's Markdown escapes are not Telegram's: none is shown literally.
    expect(body).not.toMatch(/\\[-()_.!]/);
    expect(result.replies.every(reply => reply.text.trim().length > 0)).toBe(true);
  });
  it('retains the exact contract through discovery, JSON persistence, research and proposal without making a model call', async () => {
    const c = telegram(false), listed = await c.say('Show me the 10 trending tokens on Base');
    expect(listed.body).toContain('Base');
    expect(listed.command).toBeNull();
    const found = await c.say('Research the second token');
    expect(c.read.mock.calls[1]?.[0]).toMatchObject({ kind: 'RESEARCH', addresses: [address], chains: [chain] });
    expect(found.body).toContain(address);
    expect(found.body).toContain('CoinGecko');
    const order = await c.say('Swap 10 USDC into this token on Base');
    expect(order.action).toBe('PROPOSE');
    expect(strategyOfCommand(order.command!)).toMatchObject({ action: 'swap', network: 'base', inputAsset: 'USDC', outputAsset: 'WETH', amount: '10' });
    expect(order.notes.join(' ')).toContain(address);
    expect(order.state.approvalId).toBeNull();
    expect(c.interpret).not.toHaveBeenCalled();
  });
  it('delivers every referenced row of a cross-network answer in order and leaves WhatsApp unchanged', async () => {
    const c = telegram(), listed = await c.say('Compare trending opportunities across Base and Ethereum');
    expect(listed.replies.length).toBeGreaterThan(1);
    expect(listed.replies.every(r => r.text.length <= 4096)).toBe(true);
    expect(listed.body).toMatch(/Base[\s\S]*Ethereum[\s\S]*\| 20 \|/);
    await c.say('What is trending on Arbitrum?', 'WHATSAPP');
    expect(c.read).toHaveBeenCalledTimes(1);
  });
  it('never infers a portfolio owner from the chat or reads their wallet', async () => {
    const c = telegram(false), result = await c.say('Analyze my portfolio on Base');
    // BUILD-FLOFI-DEFI-INTELLIGENCE-001 (intentional): a chat has no wallet to connect; without a portfolio grant on this deployment it says where the portfolio is.
    expect(result.body).toContain('This chat cannot read your portfolio.');
    expect(result.replies.at(-1)?.link?.url).toBe('/app/dashboard');
    expect(c.read).not.toHaveBeenCalled();
    expect(c.interpret).not.toHaveBeenCalled();
    // The same answer stands in for a model that is down.
    const down = telegram(), said = await down.say('Analyze my portfolio on Base');
    expect(said.body).toContain('This chat cannot read your portfolio.'); expect(down.read).not.toHaveBeenCalled(); expect(down.interpret).toHaveBeenCalledTimes(1);
  });
  it('a market question typed to a provider that is down is still answered, once, and an order or an alert is never guessed', async () => {
    const c = telegram(), listed = await c.say('Show me the 10 trending tokens on Base');
    expect(listed).toMatchObject({ outcome: 'COPILOT_ANSWER', command: null }); expect(listed.body).toContain('CoinGecko'); expect(c.interpret).toHaveBeenCalledTimes(1);
    // What the list was of is remembered as after any other: "the second token" is one of it, in Portuguese too.
    expect((await c.say('pesquise o segundo token')).body).toContain(address);
    for (const order of ['Swap 10 USDC into this token on Base', 'Notify me when this Base token reaches $0.50', 'compre 5 USDC do segundo token']) {
      const failed = await c.say(order); expect(failed, order).toMatchObject({ action: 'REPLY', outcome: 'COPILOT_FAILED', command: null }); expect(failed.state.pending, order).toBeNull(); expect(failed.replies.at(-1)!.link, order).toBeNull();
    }
  });
  it('the model that answers names a token of its own list, and FloFi resolves that exact contract', async () => {
    const shown = { ok: true, text: 'Here are two on Base.', intent: null, lifecycle: null, tools: ['discover_tokens'], market: { list: [{ ...token, address: '0x' + '1'.repeat(40), symbol: 'ONE', name: 'One' }, token] } } as unknown as CopilotAgentResult;
    const order = workflowCall('propose_workflow_steps', JSON.stringify({ language: 'EN', actions: [{ type: 'SWAP', network: 'BASE', inputAsset: 'USDC', outputAsset: marketStrategyAsset(token, false), amount: '10', slippageBps: null }], placement: null }), null);
    if (!order?.ok || order.terminal.kind !== 'INTENT') throw new Error(JSON.stringify(order));
    const c = telegram([shown, { ok: true, text: '', intent: order.terminal.intent, lifecycle: null, ...order.terminal.typed ? { typed: order.terminal.typed } : {} }]);
    expect((await c.say('qué hay de nuevo en Base?')).body).toBe('Here are two on Base.');
    // Their words name no network: that it is the one of the list is said before the approval, whose picture has no room for it.
    const proposed = await c.say('mete 10 USDC en el segundo'); expect([proposed.action, proposed.body]).toEqual(['PROPOSE', 'A rede é a leitura que a FloFi fez da conversa, não uma rede citada no seu último pedido. Confira antes de aplicar.']);
    // What it wrote is the exact asset FloFi gave it for the second of the list.
    expect((c.interpret.mock.calls[1]![0] as CopilotAgentRequest).market!.list[1]).toMatchObject({ position: 2, address, asset: marketStrategyAsset(token, false) });
    expect(strategyOfCommand(proposed.command!)).toMatchObject({ action: 'swap', network: 'base', inputAsset: 'USDC', outputAsset: 'WETH', amount: '10' });
    // The reader of market sentences was not asked: the model has tools of its own for them.
    expect(c.read).not.toHaveBeenCalled(); expect(c.interpret).toHaveBeenCalledTimes(2);
  });
  it('resolves a price alert for the researched contract, leaves creation in FloFi and clears references on cancel', async () => {
    const c = telegram(false);
    await c.say('Show me the 10 trending tokens on Base');
    await c.say('Research the second token');
    const alert = await c.say('Notify me when this Base token reaches $0.50');
    expect(alert).toMatchObject({ command: null, action: 'REPLY', outcome: 'COPILOT_AUTOMATION_PROPOSAL' });
    expect(alert.state.copilot).toMatchObject({ automation: { created: false, input: { condition: { token: { network: 'base', mint: address } } } } });
    // C07: the link opens the Automations form filled in with exactly this alert; it creates nothing.
    expect(readAutomationHandoff(alert.replies.at(-1)!.link!.url.slice('/app/automations'.length))).toMatchObject({ complete: true, input: { kind: 'PRICE_TRIGGER', action: null, condition: { type: 'PRICE_BELOW', threshold: '0.50', token: { network: 'base', mint: address } } } });
    expect((await c.say('cancel')).state.copilot).toBeNull();
    expect(c.interpret).not.toHaveBeenCalled();
  });
  it('finds a token named by its symbol, loads its network catalog, reads its price, and proposes the exact token on Telegram too', async () => {
    const cbbtc = { chain, address: '0xcbb7c0000ab88b473b1f5afd9ef808440eed33bf', name: 'Coinbase Wrapped BTC', symbol: 'cbBTC', decimals: 8 };
    const discovery = vi.fn(async (ask: { chain?: string }) => ({ ok: true as const, value: { ...discover(chain), mode: 'search', rows: ask.chain === chain ? [{ ...discover(chain).rows[0]!, token: cbbtc }] : [] } }));
    const research = vi.fn(async (at: string) => ({ ok: true as const, value: { kind: 'PARTIAL', research: { identity: { chain, network: 'base', address: at }, token: { ...cbbtc, network: 'base', coinGeckoCoinId: null },
      metadata: null, market: { priceUsd: 60000, totalReserveUsd: null, fdvUsd: null, marketCapUsd: null, volume24hUsd: null }, holders: null, pools: null, history: null, trades: null,
      observations: [], limitations: [], notices: [], sections: [], retrievedAt, stale: false, source: { provider: 'coingecko', api: 'onchain' } } } }));
    const interpret = vi.fn(async () => ({ ok: false as const, code: 'COPILOT_UNAVAILABLE' as const })), catalogs = vi.fn(async () => undefined);
    const say = (text: string) => decideTurn({ state: { ...freshState('EN'), greeted: true }, content: { kind: 'TEXT', text }, optedOut: false, interpret, catalogs,
      market: marketReader({ discover: discovery, research }), support: 's', privacy: 'p', surface: 'TELEGRAM' });
    const alert = await say('Notify me when cbBTC drops 10% from now');
    expect(alert).toMatchObject({ outcome: 'COPILOT_AUTOMATION_PROPOSAL', command: null });
    expect(alert.state.copilot).toMatchObject({ automation: { input: { kind: 'PRICE_TRIGGER', action: null, condition: { type: 'PERCENT_DROP', reference: '60000', token: { network: 'base', mint: cbbtc.address, decimals: 8 } } } } });
    expect(catalogs).toHaveBeenCalledWith('Base'); expect(discovery).toHaveBeenCalledTimes(5); expect(research).toHaveBeenCalledTimes(1);
    const purchase = await say('Buy 10 USDC of cbBTC on Base every Monday at 9am');
    expect(purchase.state.copilot).toMatchObject({ automation: { created: false, input: { kind: 'SCHEDULED_DCA', action: { side: 'BUY', network: 'base', amount: '10', token: { mint: cbbtc.address } } } } });
    expect(purchase.state.approvalId).toBeNull(); expect(interpret).not.toHaveBeenCalled();
  });
  it('gives Telegram\'s agent every tool the catalogue lists there, charged to the chat\'s admission, and none of the market tools to WhatsApp', async () => {
    const admitted = vi.fn<(conversation?: string, cost?: number) => Promise<boolean>>(async () => false), nobody = async (): Promise<never> => { throw new Error('no database'); }, tools = channelPublicTools({ FLOFI_KNOWLEDGE: 'enabled' }, admitted, nobody)!;
    const names = (surface: 'TELEGRAM' | 'WHATSAPP') => [...new Set([...channelRouteToolkit({}, surface === 'TELEGRAM' ? { market: tools } : {})!.definitions, ...agentSurfaceTools(surface), ...agentToolDefinitions({ surface, workflow: true }), ...agentToolDefinitions({ surface, workflow: true, open: [] })].map(tool => String(tool.name)))];
    // `flofi_reference` and the opener are the agent's own on every surface.
    for (const surface of ['TELEGRAM', 'WHATSAPP'] as const) for (const name of toolsOn(surface).filter(name => name !== 'flofi_reference')) expect(names(surface), `${name} on ${surface}`).toContain(name);
    // FloFi's documents are there only where the deployment turned them on.
    expect(channelPublicTools({}, admitted, nobody)!.definitions.map(tool => tool.name)).not.toContain('search_documents'); expect((await tools.run('search_documents', '{"queries":["fee"]}', context)).output).toEqual({ ok: false, code: 'DOCUMENTS_UNAVAILABLE' });
    for (const name of ['discover_tokens', 'research_token', 'compare_tokens', 'get_market_price', 'discover_yield_markets', 'search_documents']) { expect(names('TELEGRAM')).toContain(name); expect(names('WHATSAPP')).not.toContain(name); }
    const refused = await tools.run('discover_tokens', JSON.stringify({ mode: 'trending', network: 'base' }), context); expect(JSON.stringify(refused.output)).toMatch(/"ok":false|LIMIT/);
    for (const [conversation] of admitted.mock.calls) expect(conversation).toBeUndefined();
    // A chat's reads are charged to that chat, the tools of a turn of its model included: each by the most CoinGecko requests it can make.
    for (const [name, args] of [['discover_tokens', { mode: 'trending', network: 'base' }], ['compare_tokens', { tokens: [{ network: 'base', address: '0x' + '1'.repeat(40) }, { network: 'base', address }] }], ['discover_yield_markets', { assets: ['USDC'] }]] as const) {
      for (const chat of ['chat-1', 'chat-2']) { admitted.mockClear(); expect((await channelRouteToolkit({}, { market: tools })!.forTurn!(chat).run(name, JSON.stringify(args), context)).output).toMatchObject({ ok: false, code: expect.stringContaining('LIMITED') }); expect(admitted.mock.calls.map(([conversation]) => conversation), name).toEqual([chat]); }
    }
    expect(channelPublicTools({ FLOFI_COPILOT_TOOLS: 'off' }, admitted)).toBeNull();
  });
  it('charges the conversation before provider access and honors the operator switch', async () => {
    const allow = vi.fn(async () => false), host = { tenantId: 'test', db: {} as never }, now = () => new Date(retrievedAt);
    expect(channelMarketReads({ FLOFI_COPILOT_TOOLS: 'off' }, host, { allow }, now)).toBeNull();
    const read = channelMarketReads({}, host, { allow }, now)!('test-sender');
    expect(await read({ kind: 'RESEARCH', chains: [chain], addresses: [address] })).toMatchObject({ research: [{ address, chain, unavailable: 'MARKET_REQUEST_LIMITED' }] });
    expect(allow).toHaveBeenCalledWith('channel:market:test-sender', 96, 60, now(), expect.any(Number));
    // Telegram together keeps at most half of the deployment's market budget (24 a minute on the Demo plan): a conversation within its own
    // allowance is still refused once that share is used.
    const shared = vi.fn(async (bucket: string) => bucket !== 'channel:market:all');
    const limited = channelMarketReads({}, host, { allow: shared }, now)!('other-sender');
    expect(await limited({ kind: 'RESEARCH', chains: [chain], addresses: [address] })).toMatchObject({ research: [{ unavailable: 'MARKET_REQUEST_LIMITED' }] });
    expect(shared).toHaveBeenCalledWith('channel:market:all', 12, 60, now(), expect.any(Number));
    // The channel's reads are public market facts only: no portfolio read exists to pass on.
    expect(Object.keys(marketReadActions(async () => true)).sort()).toEqual(['discover', 'research']);
  });
});
