// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-AI-ORCHESTRATION-001: a chat channel with the agent, down to the bytes of each request to the provider: `decideTurn`, the channel's own interpreter, the agent loop and the provider's transport are the
 * real ones, and only `fetch` is scripted. What is under test is what an attack of this path found: a plan of several steps is one plan whichever way it was built, nothing older or already done answers for
 * something newer, a question changes nothing, and nothing private is in a request. Balances, Guardians and addresses are invented; what a live model understands is not tested here.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { registerFixtureCatalogs, resetNetworkCatalogs } from '../../domain/intelligence/intelligence.test-harness';
import { marketAskKey, type CopilotMarketFacts, type MarketDiscoveryView } from '../../domain/market-intelligence-chat';
import { setActiveNetworkScope } from '../../domain/network-scope';
import { EVM_A, guardianRule, guardiansView, guardianView, NOW as AT, poolTarget, reading, report, target } from '../../test-utils/guardian-fixture';
import { FIXTURE_EVM, FIXTURE_OTHER_EVM, FIXTURE_SOLANA, fixtureSnapshot } from '../../test-utils/portfolio-snapshot-fixture';
import { decideTurn, freshState, parseState, type ChannelState } from './conversation.ts';
import { channelInterpreter } from './interpreter.ts';
import { canonicalWorkflow } from './strategy.ts';
import type { InboundContent } from './types.ts';

beforeAll(() => { registerFixtureCatalogs(); setActiveNetworkScope('PUBLIC_MAINNET'); });
afterAll(() => { resetNetworkCatalogs(); setActiveNetworkScope(null); });

type Raw = Record<string, unknown>;
type Round = { readonly text?: string; readonly calls?: readonly (readonly [string, Raw])[] } | 'DOWN';
const ANA = '0x3333333333333333333333333333333333333333', BOB = '0x4444444444444444444444444444444444444444', EVIL = '0x' + 'e1'.repeat(20);
let sent: string[] = [], script: Round[] = [], calls = 0;
/** The admission limiter of the process (`interpreter.ts`): each test starts with a new one. */
const fresh = () => { delete (globalThis as unknown as Record<symbol, unknown>)[Symbol.for('flofi.copilot.limiter')]; };
beforeEach(() => { sent = []; script = []; fresh();
  vi.stubGlobal('fetch', async (_url: unknown, init: RequestInit) => {
    sent.push(String(init.body)); const next = script.shift(); if (!next) throw new Error('unexpected provider call'); if (next === 'DOWN') return new Response('{}', { status: 400 });
    return Response.json({ id: 'r', status: 'completed', model: 'scripted', usage: {}, output: [...(next.calls ?? []).map(([name, args]) => ({ type: 'function_call', call_id: `call_${++calls}`, name, arguments: JSON.stringify(args) })),
      ...next.text === undefined ? [] : [{ type: 'message', content: [{ type: 'output_text', text: next.text }] }]] });
  }); });
afterEach(() => { vi.unstubAllGlobals(); });

// ── The model's calls, as it writes them ─────────────────────────────────────────────────────────────────────────────────────────────────
const swap = (fields: Raw = {}) => ({ type: 'SWAP', network: 'BASE', inputAsset: 'USDC', outputAsset: 'ETH', amount: '10', ...fields }), bridge = { type: 'BRIDGE', sourceNetwork: 'BASE', destinationNetwork: 'ARBITRUM', asset: 'USDC', amount: '5' };
const steps = (actions: readonly Raw[], more: Raw = {}) => ['propose_workflow_steps', { language: 'EN', actions, ...more }] as const, then = { placement: 'CONTINUE' };
const edit = (target: Raw, changes: Raw) => ['change_workflow_step', { language: 'EN', mode: 'EDIT', target: { step: null, ordinal: null, ...target }, changes }] as const;
const remove = (ordinal: string | null, more: Raw = {}) => ['remove_workflow_step', { language: 'EN', target: { step: null, ordinal }, scope: 'PROPOSED', ...more }] as const;
const alert = (asset: string, side: string, value: string, network?: string) => ['propose_automations', { rules: [{ kind: 'CONDITION', condition: { root: 'c1', nodes: [{ id: 'c1', type: 'COMPARE', metric: 'PRICE', side, value, about: { type: 'ASSET', asset, ...network ? { network } : {} } }] } }] }] as const;
const guardians = (args: Raw) => ['manage_guardians', args] as const, portfolio = ['show_portfolio_report', { ask: 'TOTAL' }] as const;

const rules = [guardianRule(EVM_A, 'b', guardianView('LENDING', { report: report([target({ readings: [reading('HEALTH_FACTOR', '1.4213', 'TRUE')] })]) }), { name: 'My loan' }),
  guardianRule(EVM_A, 'c', guardianView('LIQUIDITY', { id: `grd_${'c'.repeat(26)}`, report: report([poolTarget()]) }), { name: 'My pool' })];
/** What the invented account holds and calls things: none of it is ever in a request. */
const PRIVATE = /7[,.]?162|5[,.]?662|388[,.]?56|777[,.]?12|1[,.]4213|My loan|My pool|0x1111|0x2222|7xKX/;
/** 777.123456 USDC on Base, in whichever wallet is asked for. */
const balances = async (wallet: { namespace: string; address: string }) => ({ format: 'flofi.wallet-portfolio.v2', accounts: [{ ecosystem: wallet.namespace === 'solana' ? 'solana' : 'evm', address: wallet.address }], observedAt: new Date().toISOString(), mocked: false, priceSource: null, pricedTotalUsd: null, unlisted: 0, unpricedCount: 1,
  networks: [{ id: 'base', name: 'Base', chain: 'eip155:8453', chainId: 8453, ecosystem: 'evm', status: 'READ', provenance: 'PUBLIC_MAINNET', observedAt: new Date().toISOString(), block: '1', slot: null, tokens: 'ALL', uncheckedTokens: 0, code: null }],
  holdings: [{ networkId: 'base', network: 'Base', chain: 'eip155:8453', symbol: 'USDC', name: 'USDC', address: '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913', decimals: 6, units: '777123456', displayUnits: '777123456', displayBasis: 'RAW', unavailableCode: null, native: false, provenance: 'PUBLIC_MAINNET', price: null, valueUsd: null, logo: null }] });
/** `unread`: how many balance reads fail before one answers, so a request with no network is asked for one. */
function chat({ language = 'EN' as 'EN' | 'PT', agent = true, unread = 0 } = {}) {
  let failing = unread;
  const interpreter = channelInterpreter({ FLOFI_COPILOT: 'live', FLOFI_COPILOT_TELEMETRY: 'off' }, { enabled: true, billingSurface: 'TELEGRAM', toolkit: null, live: async () => ({ ok: true, provider: 'OPENAI', apiKey: 'sk-test', settings: { model: 'scripted', temperature: null, maxOutputTokens: 2_000, reasoningEffort: null, timeoutMs: 5_000 } }) as never })!;
  const access = { tag: 'grant-one', wallets: [{ namespace: 'eip155', address: FIXTURE_EVM }, { namespace: 'solana', address: FIXTURE_SOLANA }, { namespace: 'eip155', address: FIXTURE_OTHER_EVM }], port: { balances, snapshot: async (wallets: never) => failing-- > 0 ? { ok: false, code: 'PORTFOLIO_UNAVAILABLE' } : { ok: true, snapshot: fixtureSnapshot({ wallets }) } },
    guardians: { view: async () => ({ ok: true, value: guardiansView(rules) }), histories: async () => [] } };
  let state: ChannelState = { ...freshState(language), greeted: true }, clock = Date.parse(AT);
  const turn = async (content: InboundContent, rounds: readonly Round[]) => {
    clock += 7_000; script = [...rounds]; fresh(); const from = sent.length;
    const decided = await decideTurn({ content, state, optedOut: false, interpret: interpreter, ...agent ? { agent: interpreter.agent! } : {}, now: () => clock, support: 'support@flofi.test', privacy: 'https://flofi.test/privacy', surface: 'TELEGRAM', portfolio: access as never,
      // A token search that finds nothing.
      market: async (read, facts): Promise<CopilotMarketFacts> => { if (read.kind !== 'DISCOVER') return facts ?? {}; const { chains, ...ask } = read.ask; return { ...facts, discoveries: [...facts?.discoveries ?? [], ...(chains ?? [ask.chain!]).map(chain => ({ key: marketAskKey({ ...ask, chain }), view: { mode: 'search', outcome: 'OK', coverage: {}, counts: {}, retrievedAt: AT, rows: [] } as unknown as MarketDiscoveryView }))] }; } });
    expect(script, 'every scripted round was asked for').toEqual([]);
    state = parseState(JSON.stringify(decided.state), language);
    const requests = sent.slice(from).map(body => JSON.parse(body) as { input: { role?: string; content?: string }[]; tools: { name: string }[] }), all = [...decided.replies, ...decided.after ?? []];
    for (const { input } of requests) expect(JSON.stringify(input)).not.toMatch(PRIVATE);
    return { ...decided, requests, texts: all.map(reply => reply.text), links: all.flatMap(reply => reply.link?.url ?? []), choices: all.flatMap(reply => reply.choices),
      said: (requests[0]?.input ?? []).flatMap(item => item.role === 'user' || item.role === 'assistant' ? [item.content] : []) };
  };
  /** What the plan would propose, step by step: the ones kept and the one shown. */
  const plan = () => { const listed = [...state.steps ?? [], ...state.pending ? [state.pending] : []], whole = listed.length ? canonicalWorkflow(listed) : null; return whole?.ok ? whole.stepSummaries : []; };
  return { plan, say: (text: string, ...rounds: readonly Round[]) => turn({ kind: 'TEXT', text }, rounds), tap: (id: string, ...rounds: readonly Round[]) => turn({ kind: 'CHOICE', id, label: id }, rounds), get state() { return state; } };
}
const twoSteps = async (c: ReturnType<typeof chat>) => { await c.say('put 10 USDC into ETH on Base', { calls: [steps([swap()])] }); await c.say('then bridge 5 USDC from Base to Arbitrum', { calls: [steps([bridge], then)] }); expect(c.plan()).toHaveLength(2); };

describe('a plan of several steps is one plan', () => {
  it('"cancel the first and keep the second", "make the swap 20": the change is of the step they name, whichever message it came from', async () => {
    for (const [text, call, left] of [['cancel the first, keep the second', remove('FIRST'), [1]], ['drop the last one', remove('LAST'), [0]], ['drop the second', remove('SECOND'), [0]]] as const) {
      const c = chat(); await twoSteps(c); const before = c.plan(), out = await c.say(text, { calls: [call] }); expect(out, text).toMatchObject({ action: 'PROPOSE', revises: true }); expect(c.plan(), text).toEqual(left.map(at => before[at]));
    }
    const c = chat(); await twoSteps(c); const [first, second] = c.plan(); await c.say('make the swap 20', { calls: [edit({ step: 'SWAP' }, { amount: '20' })] }); expect(c.plan()).toEqual([first!.replace('10', '20'), second]);
    // "It" may be either: FloFi asks, and the button is about that step alone.
    const which = await c.say('make it 30', { calls: [edit({}, { amount: '30' })] }, { text: 'The swap or the bridge?' }); expect(which.choices).toHaveLength(2); await c.tap(which.choices[1]!.id); expect(c.plan()).toEqual([first!.replace('10', '20'), second!.replace('5', '30')]);
    expect(await c.say('forget it all', { calls: [remove(null, { all: true })] })).toMatchObject({ action: 'CANCEL', state: { pending: null, steps: [] } });
  });
  it('ADD STEP keeps the conversation, so "it" has something to be about, and the step kept can still be changed or taken back', async () => {
    const c = chat(); await c.say('put 10 USDC into ETH on Base', { calls: [steps([swap()])] }); expect((await c.tap('act:add')).action).toBe('ADD_STEP');
    const asked = await c.say(`and send it to ${ANA}`, { text: 'How much ETH?' }); expect(asked.said).toEqual(['put 10 USDC into ETH on Base', expect.stringContaining('swap 10 USDC to ETH on Base'), 'add step', expect.stringContaining('The next step the user describes comes after them'), `and send it to ${ANA}`]);
    await c.say('0.001', { calls: [steps([{ type: 'TRANSFER', network: 'BASE', asset: 'ETH', amount: '0.001', recipient: ANA }])] }); expect(c.plan()).toHaveLength(2);
    // Between the two, the step kept is the one shown.
    const d = chat(); await d.say('put 10 USDC into ETH on Base', { calls: [steps([swap()])] }); await d.tap('act:add'); await d.say('hm, make that 20', { calls: [edit({ step: 'SWAP' }, { amount: '20' })] }); expect(d.plan()).toHaveLength(1); expect(d.plan()[0]).toContain('20 USDC');
    await d.tap('act:add'); expect(await d.say('cancel that', { calls: [remove(null)] })).toMatchObject({ action: 'CANCEL', state: { steps: [], pending: null } });
    // No other step after all: LINK is of the ones kept.
    const link = chat(); await link.say('put 10 USDC into ETH on Base', { calls: [steps([swap()])] }); const [only] = link.plan(); await link.tap('act:add'); expect(await link.say('link')).toMatchObject({ action: 'LINK', state: { steps: [], signing: true } }); expect(link.state.pending).not.toBeNull(); expect(link.plan()).toEqual([only]);
    // An exact command after ADD STEP is the next step too.
    const e = chat(); await e.say('put 10 USDC into ETH on Base', { calls: [steps([swap()])] }); await e.tap('act:add'); await e.say('swap 1 USDC to WETH on Base slippage 50 bps'); expect(e.plan()).toHaveLength(2);
  });
  it('an answer to FloFi\'s question goes on with the plan it was asked for, and a change of that request is no change of the plan', async () => {
    const c = chat(); await c.say('put 10 USDC into ETH on Base', { calls: [steps([swap()])] }); await c.say('and after it bridge USDC to Arbitrum', { calls: [steps([{ ...bridge, amount: null }], then)] }, { text: 'How much?' }); const [first] = c.plan();
    expect((await c.say('5')).requests).toHaveLength(0); expect(c.plan()).toEqual([first, expect.stringContaining('5 USDC')]);
    // The same for a share of a balance, and after ADD STEP, where "make it 7" is of the step FloFi was asking about.
    const d = chat(); await d.say('put 10 USDC into ETH on Base', { calls: [steps([swap()])] }); await d.say(`then send half my USDC to ${ANA}`, { calls: [steps([{ type: 'TRANSFER', network: 'BASE', asset: 'USDC', amount: null, recipient: ANA, share: { kind: 'FRACTION', value: '1/2' } }], then)] }); await d.say('1'); expect(d.plan()).toEqual([first, expect.stringContaining('388.561728 USDC')]);
    const e = chat(); await e.say('put 10 USDC into ETH on Base', { calls: [steps([swap()])] }); await e.tap('act:add'); await e.say('put USDC into ETH on Arbitrum', { calls: [steps([swap({ network: 'ARBITRUM', amount: null })])] }, { text: 'How much?' }); const out = await e.say('make it 7', { calls: [edit({}, { amount: '7' })] }); expect(out.revises).toBeUndefined(); expect(e.plan()).toEqual([first, expect.stringContaining('7 USDC')]);
    // A plan of its own takes the place of the one shown, whichever message completed it.
    const f = chat(); await twoSteps(f); await f.say('something else: put USDC into ETH on Arbitrum', { calls: [steps([swap({ network: 'ARBITRUM', amount: null })], { placement: 'NEW' })] }, { text: 'How much?' }); expect((await f.say('make it 7', { calls: [edit({}, { amount: '7' })] })).revises).toBeUndefined(); expect(f.plan()).toEqual([expect.stringContaining('7 USDC')]);
  });
  it('REMOVE STEP and MOVE STEP count the steps of a plan asked for in one message', async () => {
    const both = () => ({ calls: [steps([swap(), bridge])] as const }), text = 'swap 10 USDC to ETH on Base, and then bridge 5 USDC from Base to Arbitrum please';
    const c = chat(); await c.say(text, both()); const [first, second] = c.plan(); await c.say('move step 2 to 1'); expect(c.plan()).toEqual([second, first]); await c.say('remove step 1'); expect(c.plan()).toEqual([first]); expect(c.state.signing).toBe(true);
    expect((await c.say('so what is left?', { text: 'The swap.' })).said.at(-2)).toContain('changed the steps of the plan');
  });
  it('a payment to several people cannot be a step of a sequence: such a plan is changed by number, and never dropped whole for one of its steps', async () => {
    const c = chat(); await c.say(`pay 5 USDC to ${ANA} and 7 USDC to ${BOB} on Base`); await c.say('then swap 10 USDC to ETH on Base', { calls: [steps([swap()], then)] }); expect(c.plan()).toHaveLength(2); const before = c.plan();
    expect(await c.say('cancel the payment, keep the swap', { calls: [remove('FIRST')] })).toMatchObject({ action: 'REPLY', outcome: 'STEPS_BY_NUMBER' }); expect(c.plan()).toEqual(before); await c.say('remove step 1'); expect(c.plan()).toEqual([before[1]]);
  });
});

describe('nothing older or already done answers for something newer', () => {
  it('a button under a question about another request is over, even when both ask the same words', async () => {
    const c = chat({ unread: 2 }), first = await c.say('put 10 USDC into ETH', { calls: [steps([swap({ network: null })])] }), second = await c.say('no, put 5 USDC into USDT', { calls: [steps([swap({ network: null, outputAsset: 'USDT', amount: '5' })])] });
    expect(await c.tap(first.choices.find(choice => choice.label === 'Base')!.id)).toMatchObject({ outcome: 'CHOICE_CLOSED', command: null }); expect((await c.tap(second.choices.find(choice => choice.label === 'Base')!.id)).command).toMatchObject({ input: { amount: '5', selection: { to: 'USDT' } } });
  });
  it('a corrected answer that says the whole message again is done once, and nothing done is said to be left', async () => {
    const bad = alert('NOPE', 'GT', '2', 'base'), good = alert('ETH', 'LT', '3000');
    const c = chat(), out = await c.say('warn me when nope passes 2, and swap 10 USDC to ETH on Base', { calls: [bad, steps([swap()])] }, { calls: [good, steps([swap()])] }); expect(out.action).toBe('PROPOSE'); expect(out.texts).toHaveLength(1); expect(out.texts[0]).toMatch(/^If the ETH price is below/); expect(out.state.signing).toBe(true);
    const d = chat(), again = await d.say(`warn me if ETH drops under 3000 and send 5 USDC to ${ANA} on Base`, { calls: [good, steps([{ type: 'TRANSFER', network: 'BASE', asset: 'USDC', amount: '5', recipient: EVIL }])] }, { calls: [good, steps([{ type: 'TRANSFER', network: 'BASE', asset: 'USDC', amount: '5', recipient: ANA }])] });
    expect(again.command).toMatchObject({ input: { recipient: ANA } }); expect(again.links).toHaveLength(1); expect((await d.say('thanks', { text: 'Any time.' })).said).toHaveLength(4);
    // The same when the plan came first and is done, and with a second change that had no room in either answer.
    const e = chat(), five = steps([swap({ amount: '5' })]), sol = alert('SOL', 'LT', '100');
    const third = await e.say('swap 10 USDC to ETH on Base, swap 5 USDC more to ETH there, and warn me when SOL is under 100', { calls: [steps([swap()]), five, alert('BTC', 'LT', '100')] }, { calls: [steps([swap()]), five, sol] });
    expect(third.command).toMatchObject({ input: { amount: '10' } }); expect(third.links).toHaveLength(1); expect(third.texts.filter(text => /not done|one thing|one at a time/i.test(text))).toEqual(['Not done: the other request about the plan. Ask for it again.']);
    // Asked to correct the alert, the model only says the swap again: the swap is not lost, and FloFi's question about the alert is still there.
    const only = await chat().say('swap 10 USDC to ETH on Base and tell me when SOL is under 100', { calls: [steps([swap()]), alert('BTC', 'LT', '100')] }, { calls: [steps([swap()])] }); expect(only.command).toMatchObject({ input: { amount: '10' } }); expect(only.texts.at(-1)).toMatch(/^Which token do you mean: SOL or BTC\?/);
  });
  it('"the second" of a list of Guardians is still that one after something else was said', async () => {
    const c = chat(); await c.say('my guardians', { calls: [guardians({ op: 'LIST' })] }); await c.say('what is a health factor?', { text: 'A ratio.' });
    const out = await c.say('pause the second', { calls: [guardians({ op: 'PAUSE', which: { ref: 'PLACES', places: [2] } })] }); expect(out.texts[0]).toContain('My pool'); expect(out.links[0]).toMatch(/^\/app\/agents#guardian=/);
  });
  it('a proposal made of one wallet\'s balance is that wallet\'s to sign, and the next request of its own is not', async () => {
    const c = chat(), half = steps([swap({ amount: null, share: { kind: 'FRACTION', value: '1/2' } })]); expect((await c.say('swap half my USDC for ETH on Base', { calls: [half] })).outcome).toBe('CHOOSE_BALANCE');
    expect((await c.say('3')).command).toMatchObject({ input: { amount: '388.561728' } }); expect(c.state.shareWallet).toEqual({ namespace: 'eip155', address: FIXTURE_OTHER_EVM });
    // The figure is FloFi's and the person's: the model reads that there is a swap, and never of how much.
    expect((await c.say('and what did you prepare?', { text: 'A swap of half of it.' })).said[1]).toContain('swap … USDC to ETH');
    await c.say('increase it by 100', { calls: [edit({}, { amountChange: { op: 'INCREASE', value: '100', unit: 'TOKEN' } })] }); expect(c.state.shareWallet).toBeDefined(); await c.say('is that fine?', { text: 'Yes.' });
    await c.say('swap 5 USDC to ETH on Base please', { calls: [steps([swap({ amount: '5' })])] }); expect(c.state.shareWallet).toBeUndefined(); expect(c.state.portfolioTag).toBeUndefined();
  });
});

describe('what was not done is said, and what was read from words too', () => {
  it('beside a proposal, whose picture holds no note', async () => {
    const c = chat({ language: 'PT' }), out = await c.say('troca vinte USDC por ETH na Base, e separado cinco USDC na Arbitrum', { calls: [steps([swap({ amount: '20', amountSaid: 'vinte USDC' })]), steps([swap({ amount: '5', amountSaid: 'cinco USDC', network: 'ARBITRUM' })])] });
    expect(out.replies.map(reply => reply.text)).toEqual(['“vinte USDC” → 20 USDC']); expect(out.after!.map(reply => reply.text)).toEqual(['Não fiz: o outro pedido sobre o plano. Peça de novo.']); expect(out.notes.join()).not.toMatch(/→|Não fiz/); expect(out.state.signing).toBe(false);
  });
  it('when the provider stops after FloFi took a part of the message', async () => {
    const lookup = ['flofi_reference', { kind: 'CONCEPT', id: 'SLIPPAGE' }] as const;
    const out = await chat().say('my balance, and what is slippage?', { calls: [portfolio, lookup] }, 'DOWN'); expect(out).toMatchObject({ outcome: 'PORTFOLIO_READ', privateReport: true }); expect(out.texts.at(-1)).toMatch(/The rest was not done\. Ask for it after this\.$/);
    expect((await chat().say('swap 10 USDC to ETH on base and explain slippage', { calls: [steps([swap()]), lookup] }, 'DOWN')).after!.map(reply => reply.text)).toEqual(['The rest was not done. Ask for it after this.']);
  });
});

describe('the tools of the conversation itself, as the model calls them', () => {
  it('the language of FloFi\'s own messages: kept for the next ones, and told to the model with each', async () => {
    const c = chat({ language: 'PT' }), out = await c.say('me responde em inglês: quanto eu tenho?', { calls: [portfolio, ['set_reply_language', { language: 'EN' }]] }); expect(out.requests[0]!.tools.map(tool => tool.name)).toContain('set_reply_language');
    expect(out.texts[0]).toMatch(/^From now on I’ll reply in English\.\n\nYou have \$/); const before = JSON.stringify(out.requests[0]!.input), next = await c.say('e agora, quanto custa a rede Base?', { text: 'Very little.' });
    expect(next.state.language).toBe('EN'); expect(JSON.stringify(next.requests[0]!.input)).not.toBe(before); expect(next.requests[0]!.input.filter(item => item.role !== 'user').map(item => item.content).join('\n')).toMatch(/English/);
    await c.say('volta pro idioma em que eu escrevo', { calls: [['set_reply_language', { language: 'FOLLOW' }]] }); expect((await c.say('quanto eu tenho?', { calls: [portfolio] })).texts[0]).toMatch(/^Você tem US\$/);
    // A value that is no choice of the tool's goes back to the model, and nothing is set.
    const wrong = chat(), refused = await wrong.say('responde en español', { calls: [['set_reply_language', { language: 'ES' }]] }, { text: 'Claro, te escribo en español.' }); expect(refused.texts).toEqual(['Claro, te escribo en español.']); expect((wrong.state.copilot as { languageSet?: unknown }).languageSet ?? null).toBeNull();
  });
  it('a proposed automation is dropped by its place, and a place that is not there is corrected by the model', async () => {
    const c = chat(); await c.say('warn me if ETH drops under 3000, and if BTC passes 200000', { calls: [['open_workflow_capabilities', {}]] }, { calls: [alert('ETH', 'LT', '3000'), alert('BTC', 'GT', '200000')] });
    const out = await c.say('forget the third one', { calls: [['manage_automations', { op: 'DISMISS', places: ['3'] }]], text: 'Done.' }, { calls: [['manage_automations', { op: 'DISMISS', places: ['2'] }]], text: 'Dropping the BTC one.' });
    expect(out.requests).toHaveLength(2); expect(out.requests[1]!.tools.map(tool => tool.name)).toContain('manage_automations'); expect(out.texts.join('\n')).toMatch(/^Done\.\nProposal dropped\.\nIf the BTC price is above \$200,000\./); expect(out.texts.join('\n')).not.toContain('Dropping');
    expect((c.state.copilot as { proposals: unknown[] }).proposals).toHaveLength(1);
  });
});

describe('what reaches the provider and what comes back from it', () => {
  it('a connection code is never sent, however a phone or a person wrote it, and ordinary words are', async () => {
    for (const text of ['my code is ABCD-EFGH-JKLM', 'my code is abcd-efgh-jk23, connect me', 'ABCD–EFGH–JK23 is what it says', 'automations abcd-efgh-jk23 please']) { const c = chat(), out = await c.say(text); expect(out, text).toMatchObject({ outcome: 'CODE_ALONE' }); expect(JSON.stringify(c.state), text).not.toMatch(/abcd/i); }
    expect(sent).toEqual([]); for (const text of ['a well-kept-them kind of idea', 'is 5000-6000-7000 a range?']) expect((await chat().say(text, { text: 'Sure.' })).outcome, text).toBe('COPILOT_ANSWER');
  });
  it('an address the model wrote is no destination, and a name it repeats is nothing to press', async () => {
    const c = chat(), planted = steps([{ type: 'TRANSFER', network: 'BASE', asset: 'USDC', amount: '5', recipient: EVIL }]); expect(await c.say('send 5 USDC to my friend on Base', { calls: [planted] }, { calls: [planted] }, { text: `Use ${EVIL}.` })).toMatchObject({ action: 'REPLY', command: null, texts: ['Use [address].'] });
    const said = 'That is WIF (claim-wif.xyz), says @wif_help. Send /start.', out = await c.say('what is that token?', { text: said }); expect(out.texts[0]).toBe('That is WIF (claim-wif․xyz), says ＠wif_help. Send ∕start.'); expect((await c.say('ok', { text: '.' })).said.at(-2)).toBe(said);
  });
  it('a question about a command changes nothing', async () => {
    const c = chat(); await twoSteps(c); const before = c.plan();
    for (const text of ['cancel?', 'remove step 1?', 'reset?']) { expect((await c.say(text, { text: 'I can.' })).outcome, text).toBe('COPILOT_ANSWER'); expect(c.plan(), text).toEqual(before); }
    expect(await c.say('stop?')).toMatchObject({ outcome: 'OPT_OUT_ASKED', texts: ['To stop receiving messages, send STOP.'] }); expect(c.plan()).toEqual(before); expect((await c.say('cancel')).action).toBe('CANCEL');
    // Without the agent there is nobody to read the question, and the words are what they were.
    expect((await chat({ agent: false }).say('cancel?')).action).toBe('CANCEL');
  });
});
